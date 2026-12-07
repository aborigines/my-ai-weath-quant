use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use crate::common::{
    build_daily_rebal_dates, build_ordered_weights, calc_cagr, calc_capital_plan,
    calc_yearly_rows_cf, collect_held_assets, compute_sma, downsample_curve,
    finalize_monthly_switches, i18n, normalize_ym, parse_asset_filter, parse_deposit_events,
    parse_order_mode, parse_trigger_mode, should_signal_switch_map, sum_deposit_cash,
    BenchmarkRow, CapitalCalc, CurvePoint, DailyBar, DepositAction, MonthlySwitchRow, OrderMode,
    TargetAllocation, TriggerMode, YearlyRow,
};

pub const ETF_SYMBOLS: [&str; 7] = ["VTI", "QQQ", "GLD", "TLT", "SHLD", "XLE", "SGOV"];
const CORE_ETFS: [&str; 6] = ["VTI", "QQQ", "GLD", "TLT", "XLE", "SGOV"];
const RISK_ETFS: [&str; 6] = ["VTI", "QQQ", "GLD", "TLT", "SHLD", "XLE"];
const DEFENSIVE_ETFS: [&str; 4] = ["GLD", "TLT", "SHLD", "XLE"];
const LOOKBACKS: [usize; 3] = [21, 63, 126];

#[derive(Debug, Deserialize)]
pub struct EtfQuery {
    pub capital: Option<f64>,
    pub top_k: Option<usize>,
    pub rebal_days: Option<usize>,
    pub fee: Option<f64>,
    pub target_daily: Option<f64>,
    pub start_date: Option<String>,
    pub start_ym: Option<String>,
    pub end_ym: Option<String>,
    pub monthly_dca: Option<f64>,
    pub deposits: Option<String>,
    pub assets: Option<String>,
    pub order_mode: Option<String>,
    pub trigger_mode: Option<String>,
    pub signal_buffer_pct: Option<f64>,
    pub cash_fund: Option<String>,
    pub fresh: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
pub struct EtfScoreRow {
    pub symbol: String,
    pub price: f64,
    pub ret_21d: f64,
    pub ret_63d: f64,
    pub ret_126d: f64,
    pub avg_score: f64,
    pub selected: bool,
    pub enabled: bool,
}

#[derive(Debug, Serialize)]
pub struct EtfResponse {
    pub strategy_name: String,
    pub capital: f64,
    pub total_invested: f64,
    pub net_profit: f64,
    pub contrib_count: usize,
    pub monthly_dca: f64,
    pub active_assets: Vec<String>,
    pub top_k: usize,
    pub start_date: String,
    pub end_date: String,
    pub available_start_ym: String,
    pub available_end_ym: String,
    pub days: f64,
    pub final_equity: f64,
    pub roi_pct: f64,
    pub cagr_pct: f64,
    pub max_dd_pct: f64,
    pub switches: usize,
    pub benchmarks: Vec<BenchmarkRow>,
    pub yearly: Vec<YearlyRow>,
    pub curve: Vec<CurvePoint>,
    pub capital_calc: CapitalCalc,
    pub last_updated: String,
    pub vti_close: f64,
    pub vti_adj: f64,
    pub vti_sma200: f64,
    pub vti_bull: bool,
    pub regime_text: String,
    pub action_summary: String,
    pub scores: Vec<EtfScoreRow>,
    pub targets: Vec<TargetAllocation>,
    pub monthly_switches: Vec<MonthlySwitchRow>,
}

fn calc_etf_scores(
    adj_maps: &HashMap<String, HashMap<String, f64>>,
    dates: &[String],
    idx: usize,
) -> (HashMap<String, f64>, HashMap<String, [f64; 3]>) {
    let mut scores = HashMap::new();
    let mut details = HashMap::new();
    let d_now = &dates[idx];
    for &s in &ETF_SYMBOLS {
        let Some(mp) = adj_maps.get(s) else {
            continue;
        };
        let Some(&p_now) = mp.get(d_now) else {
            continue;
        };
        let mut rets = [0.0; 3];
        let mut ok = true;
        for (j, &lb) in LOOKBACKS.iter().enumerate() {
            let d_prev = &dates[idx - lb];
            if let Some(&p_prev) = mp.get(d_prev) {
                rets[j] = (p_now / p_prev) - 1.0;
            } else {
                ok = false;
                break;
            }
        }
        if !ok {
            continue;
        }
        scores.insert(s.to_string(), (rets[0] + rets[1] + rets[2]) / 3.0);
        details.insert(s.to_string(), rets);
    }
    (scores, details)
}

fn select_etf_weights(
    scores: &HashMap<String, f64>,
    bull: bool,
    top_k: usize,
    allowed_set: &HashSet<&str>,
    cash_fund: &str,
) -> HashMap<String, f64> {
    let hurdle = scores.get("SGOV").copied().unwrap_or(0.0);
    let mut cands: Vec<(&str, f64)> = RISK_ETFS
        .iter()
        .filter_map(|&s| {
            if !allowed_set.contains(s) {
                return None;
            }
            let sc = *scores.get(s)?;
            if sc > hurdle && sc > 0.0 && (bull || DEFENSIVE_ETFS.contains(&s)) {
                Some((s, sc))
            } else {
                None
            }
        })
        .collect();
    cands.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let mut weights = HashMap::new();
    let slot_w = 1.0 / top_k.max(1) as f64;
    for (s, _) in cands.into_iter().take(top_k) {
        weights.insert(s.to_string(), slot_w);
    }
    let rem = 1.0 - weights.values().sum::<f64>();
    if rem > 1e-6 && cash_fund != "USD" {
        weights.insert(cash_fund.to_string(), rem);
    }
    weights
}

fn eval_bh(
    adj_map: &HashMap<String, f64>,
    eval_dates: &[String],
    capital: f64,
    fee: f64,
    monthly_dca: f64,
    extra_deposits: &BTreeMap<String, f64>,
) -> Option<(f64, f64, f64, f64, String)> {
    let sub: Vec<&String> = eval_dates.iter().filter(|d| adj_map.contains_key(*d)).collect();
    if sub.len() < 2 {
        return None;
    }
    let d0 = sub[0];
    let mut qty = (capital * (1.0 - fee)) / adj_map[d0];
    let mut invested = capital;
    let mut shares = capital;
    let mut peak_nav = 1.0_f64;
    let mut mdd = 0.0_f64;
    let mut final_eq = capital;
    let mut final_nav = 1.0_f64;
    let mut last_ym = String::new();
    for &d in &sub {
        let ym = &d[..7];
        if ym != last_ym {
            let is_first = last_ym.is_empty();
            last_ym = ym.to_string();
            let mut inject = 0.0_f64;
            if !is_first && monthly_dca > 0.0 {
                inject += monthly_dca;
            }
            if let Some(&extra) = extra_deposits.get(ym) {
                inject += extra;
            }
            if inject > 0.0 {
                let v_before = qty * adj_map[d];
                let nav_before = if shares > 0.0 { v_before / shares } else { 1.0 };
                shares += inject / nav_before.max(1e-6);
                invested += inject;
                qty += (inject * (1.0 - fee)) / adj_map[d];
            }
        }
        let eq = qty * adj_map[d];
        let nav = if shares > 0.0 { eq / shares } else { 1.0 };
        peak_nav = peak_nav.max(nav);
        mdd = mdd.max((peak_nav - nav) / peak_nav * 100.0);
        final_eq = eq;
        final_nav = nav;
    }
    let first_dt = NaiveDate::parse_from_str(d0, "%Y-%m-%d").ok()?;
    let last_dt = NaiveDate::parse_from_str(sub.last().unwrap(), "%Y-%m-%d").ok()?;
    let days = ((last_dt - first_dt).num_days().max(1)) as f64;
    Some((
        final_eq,
        (final_eq - invested) / invested * 100.0,
        calc_cagr(final_nav, 1.0, days),
        mdd,
        d0.clone(),
    ))
}

pub fn run_etf_bars(bars: Vec<DailyBar>, q: &EtfQuery) -> Result<EtfResponse, String> {
    let capital = q.capital.unwrap_or(1000.0).max(10.0);
    let active_assets = parse_asset_filter(q.assets.as_deref(), &RISK_ETFS);
    let allowed_set: HashSet<&str> = active_assets.iter().map(|s| s.as_str()).collect();
    let top_k = q.top_k.unwrap_or(2).clamp(1, active_assets.len().max(1));
    let fee = q.fee.unwrap_or(0.0005).max(0.0);
    let target_daily = q.target_daily.unwrap_or(30.0).max(1.0);
    let cash_fund = match q.cash_fund.as_deref() {
        Some("USD") | Some("CASH") => "USD",
        _ => "SGOV",
    };
    let start_ym = normalize_ym(q.start_ym.as_deref());
    let end_ym = normalize_ym(q.end_ym.as_deref());
    let monthly_dca = q.monthly_dca.unwrap_or(0.0).max(0.0);
    let deposit_events = parse_deposit_events(q.deposits.as_deref());
    let extra_deposits = sum_deposit_cash(&deposit_events);
    let start_date = if let Some(ref ym) = start_ym {
        format!("{ym}-01")
    } else {
        q.start_date.clone().unwrap_or_else(|| "2022-01-01".to_string())
    };
    let end_date_limit = end_ym.as_ref().map(|ym| format!("{ym}-31"));
    let mut adj_maps: HashMap<String, HashMap<String, f64>> = HashMap::new();
    let mut close_maps: HashMap<String, HashMap<String, f64>> = HashMap::new();
    for &s in &ETF_SYMBOLS {
        adj_maps.insert(s.to_string(), HashMap::new());
        close_maps.insert(s.to_string(), HashMap::new());
    }
    let mut core_counts: BTreeMap<String, usize> = BTreeMap::new();
    for b in bars {
        if let Some(am) = adj_maps.get_mut(&b.symbol) {
            if am.insert(b.date_utc.clone(), b.adj_close).is_none()
                && CORE_ETFS.contains(&b.symbol.as_str())
            {
                *core_counts.entry(b.date_utc.clone()).or_insert(0) += 1;
            }
            if let Some(cm) = close_maps.get_mut(&b.symbol) {
                cm.insert(b.date_utc, b.close);
            }
        }
    }

    let dates: Vec<String> = core_counts
        .into_iter()
        .filter(|&(_, c)| c == CORE_ETFS.len())
        .map(|(d, _)| d)
        .collect();
    let warmup = LOOKBACKS[2].max(200);
    if dates.len() <= warmup + 10 {
        return Err("Insufficient US ETF data in data lake".to_string());
    }

    let vti_series: Vec<f64> = dates.iter().map(|d| adj_maps["VTI"][d]).collect();
    let regime_sma = compute_sma(&vti_series, 200);

    let available_start_ym = dates[warmup][..7].to_string();
    let available_end_ym = dates.last().unwrap()[..7].to_string();

    let eval_indices: Vec<usize> = (warmup..dates.len())
        .filter(|&i| {
            dates[i] >= start_date
                && end_date_limit.as_ref().map_or(true, |e| &dates[i] <= e)
        })
        .collect();
    if eval_indices.len() < 2 {
        return Err(i18n("eng.etf.errNoData", &[("start", start_date)]));
    }
    let last_eval_idx = *eval_indices.last().unwrap();
    let eval_dates: Vec<String> = eval_indices.iter().map(|&i| dates[i].clone()).collect();
    let rebal_dates = build_daily_rebal_dates(&eval_dates, q.rebal_days);

    let mut cash = capital;
    let mut pos: HashMap<String, f64> = HashMap::new();
    let mut manual_pos: HashMap<String, f64> = HashMap::new();
    let mut active_override: Option<String> = None;
    let mut total_invested = capital;
    let mut contrib_count = 0_usize;
    let mut twr_shares = capital;
    let mut peak_nav = 1.0_f64;
    let mut max_dd_pct = 0.0_f64;
    let mut switches = 0_usize;
    let mut last_seen_ym = String::new();
    let mut eq_series: Vec<(String, f64, f64, f64)> = Vec::with_capacity(eval_indices.len());
    let mut monthly_map: BTreeMap<String, (Vec<String>, f64)> = BTreeMap::new();
    let order_mode = parse_order_mode(q.order_mode.as_deref());
    let trigger_mode = parse_trigger_mode(q.trigger_mode.as_deref());
    let signal_buf = q.signal_buffer_pct.unwrap_or(3.0).clamp(0.0, 25.0) / 100.0;
    let first_eval_idx = eval_indices[0];
    let mut rebal_step: usize = 0;

    let canonical_etf = |raw: &str| -> Option<String> {
        let t = raw.trim();
        ETF_SYMBOLS
            .iter()
            .find(|&&s| s.eq_ignore_ascii_case(t))
            .map(|&s| s.to_string())
    };

    for &i in &eval_indices {
        let d = &dates[i];
        let val_sum = |map: &HashMap<String, f64>| -> f64 {
            map.iter()
                .map(|(s, &u)| u * adj_maps.get(s).and_then(|m| m.get(d)).copied().unwrap_or(0.0))
                .sum::<f64>()
        };
        let mut cur_eq = cash + val_sum(&pos) + val_sum(&manual_pos);
        let mut force_rebal = false;

        let ym = &d[..7];
        if ym != last_seen_ym {
            let is_first = last_seen_ym.is_empty();
            last_seen_ym = ym.to_string();

            if !is_first && monthly_dca > 0.0 {
                if cur_eq > 1e-6 && twr_shares > 1e-6 {
                    let nav_before = cur_eq / twr_shares;
                    twr_shares += monthly_dca / nav_before;
                } else {
                    twr_shares = (cur_eq + monthly_dca).max(1e-6);
                }
                cash += monthly_dca;
                total_invested += monthly_dca;
                contrib_count += 1;
                cur_eq += monthly_dca;
            }

            if let Some(ev_list) = deposit_events.get(ym) {
                for ev in ev_list {
                    if ev.amount > 0.0 {
                        if cur_eq > 1e-6 && twr_shares > 1e-6 {
                            let nav_before = cur_eq / twr_shares;
                            twr_shares += ev.amount / nav_before;
                        } else {
                            twr_shares = (cur_eq + ev.amount).max(1e-6);
                        }
                        total_invested += ev.amount;
                        contrib_count += 1;
                    }
                    match ev.action {
                        DepositAction::Auto => {
                            cash += ev.amount;
                        }
                        DepositAction::BuyAsset => {
                            if let Some(sym) = ev.asset.as_deref().and_then(canonical_etf) {
                                if let Some(&px) = adj_maps.get(&sym).and_then(|m| m.get(d)) {
                                    *manual_pos.entry(sym).or_insert(0.0) +=
                                        (ev.amount * (1.0 - fee)) / px;
                                    switches += 1;
                                } else {
                                    cash += ev.amount;
                                }
                            } else {
                                cash += ev.amount;
                            }
                        }
                        DepositAction::SwitchTo => {
                            cash += ev.amount;
                            let man_keys: Vec<String> = manual_pos.keys().cloned().collect();
                            for ms in man_keys {
                                let mu = manual_pos.remove(&ms).unwrap_or(0.0);
                                if mu > 0.0 {
                                    if let Some(&px) = adj_maps.get(&ms).and_then(|m| m.get(d)) {
                                        cash += mu * px * (1.0 - fee);
                                        switches += 1;
                                    }
                                }
                            }
                            if let Some(raw_t) = ev.asset.as_deref() {
                                if raw_t.trim().eq_ignore_ascii_case("AUTO") {
                                    active_override = None;
                                } else if let Some(canon) = canonical_etf(raw_t) {
                                    active_override = Some(canon);
                                }
                            }
                            force_rebal = true;
                        }
                    }
                    cur_eq = cash + val_sum(&pos) + val_sum(&manual_pos);
                }
            }
        }

        let is_sched = rebal_dates.contains_key(d);
        let use_signal = trigger_mode == TriggerMode::Signal
            && order_mode != OrderMode::Sequence
            && active_override.is_none();
        let should_eval = if use_signal {
            true
        } else {
            is_sched || force_rebal
        };

        let chosen_weights: Option<HashMap<String, f64>> = if should_eval {
            if let Some(ref locked) = active_override {
                let mut w = HashMap::new();
                if adj_maps.get(locked).and_then(|m| m.get(d)).is_some() {
                    w.insert(locked.clone(), 1.0);
                } else {
                    w.insert(cash_fund.to_string(), 1.0);
                }
                Some(w)
            } else {
                let use_ordered = order_mode == OrderMode::Sequence
                    || (order_mode == OrderMode::StartFirst && rebal_step == 0);
                let mut do_switch = true;
                let w = if use_ordered {
                    build_ordered_weights(
                        &active_assets,
                        top_k,
                        rebal_step,
                        |sym| adj_maps.get(sym).and_then(|m| m.get(d)).is_some(),
                        cash_fund,
                    )
                } else {
                    let (scores, _) = calc_etf_scores(&adj_maps, &dates, i);
                    let bull = adj_maps["VTI"][d] > regime_sma[i].unwrap_or(f64::MAX);
                    let desired = select_etf_weights(&scores, bull, top_k, &allowed_set, cash_fund);
                    if use_signal && i != first_eval_idx && !force_rebal {
                        let hurdle = scores.get("SGOV").copied().unwrap_or(0.0);
                        let eligible_scores: HashMap<String, f64> = RISK_ETFS
                            .iter()
                            .filter_map(|&s| {
                                if !allowed_set.contains(s) {
                                    return None;
                                }
                                let sc = *scores.get(s)?;
                                if sc > hurdle && sc > 0.0 && (bull || DEFENSIVE_ETFS.contains(&s)) {
                                    Some((s.to_string(), sc))
                                } else {
                                    None
                                }
                            })
                            .collect();
                        let cur_held: HashSet<String> = pos
                            .iter()
                            .filter(|(_, &u)| u > 1e-9)
                            .map(|(s, _)| s.clone())
                            .collect();
                        do_switch = should_signal_switch_map(
                            &cur_held,
                            &desired,
                            &eligible_scores,
                            &["SGOV"],
                            signal_buf,
                        );
                    }
                    desired
                };
                if do_switch && (is_sched || use_signal || rebal_step == 0) {
                    rebal_step += 1;
                }
                if do_switch { Some(w) } else { None }
            }
        } else {
            None
        };

        if let Some(weights) = chosen_weights {

            let held: Vec<String> = pos.keys().cloned().collect();
            for s in held {
                if !weights.contains_key(&s) {
                    let u = pos.remove(&s).unwrap_or(0.0);
                    cash += u * adj_maps.get(&s).and_then(|m| m.get(d)).copied().unwrap_or(0.0) * (1.0 - fee);
                    switches += 1;
                }
            }

            let mut auto_eq = cash + val_sum(&pos);
            for (s, &w) in &weights {
                let Some(&px) = adj_maps.get(s).and_then(|m| m.get(d)) else {
                    continue;
                };
                let have = pos.get(s).copied().unwrap_or(0.0) * px;
                let diff = auto_eq * w - have;
                if diff < -1.0 {
                    let su = (-diff) / px;
                    *pos.entry(s.clone()).or_insert(0.0) -= su;
                    cash += su * px * (1.0 - fee);
                    switches += 1;
                }
            }

            auto_eq = cash + val_sum(&pos);
            for (s, &w) in &weights {
                let Some(&px) = adj_maps.get(s).and_then(|m| m.get(d)) else {
                    continue;
                };
                let have = pos.get(s).copied().unwrap_or(0.0) * px;
                let diff = auto_eq * w - have;
                if diff > 1.0 && cash > 1.0 {
                    let ba = cash.min(diff);
                    *pos.entry(s.clone()).or_insert(0.0) += (ba * (1.0 - fee)) / px;
                    cash -= ba;
                    switches += 1;
                }
            }

            cur_eq = cash + val_sum(&pos) + val_sum(&manual_pos);
        }

        let nav = if twr_shares > 0.0 { cur_eq / twr_shares } else { 0.0 };
        peak_nav = peak_nav.max(nav);
        max_dd_pct = max_dd_pct.max((peak_nav - nav) / peak_nav * 100.0);
        eq_series.push((d.clone(), cur_eq, nav, total_invested));
        if d.len() >= 7 {
            monthly_map.insert(
                d[..7].to_string(),
                (collect_held_assets(&pos, &manual_pos, cash_fund), nav),
            );
        }
    }

    let first_dt = NaiveDate::parse_from_str(&eval_dates[0], "%Y-%m-%d")
        .map_err(|e| format!("date parse: {e}"))?;
    let last_str = eval_dates
        .last()
        .ok_or_else(|| "empty eval_dates".to_string())?;
    let last_dt = NaiveDate::parse_from_str(last_str, "%Y-%m-%d")
        .map_err(|e| format!("date parse: {e}"))?;
    let days = ((last_dt - first_dt).num_days().max(1)) as f64;
    let final_eq = eq_series.last().map(|x| x.1).unwrap_or(capital);
    let final_nav = eq_series.last().map(|x| x.2).unwrap_or(1.0);
    let net_profit = final_eq - total_invested;
    let roi_pct = (final_eq - total_invested) / total_invested * 100.0;
    let cagr_pct = calc_cagr(final_nav, 1.0, days);

    let yearly_input: Vec<(i32, f64, f64)> = eq_series
        .iter()
        .map(|(d, eq, nav, _)| (d[..4].parse::<i32>().unwrap_or(2026), *eq, *nav))
        .collect();
    let yearly = calc_yearly_rows_cf(&yearly_input, capital);

    let mut vti_q = (capital * (1.0 - fee)) / adj_maps["VTI"][&eval_dates[0]];
    let mut vti_last_ym = String::new();
    let raw_curve: Vec<CurvePoint> = eq_series
        .iter()
        .map(|(d, eq, _, inv)| {
            let ym = &d[..7];
            if ym != vti_last_ym {
                let is_first = vti_last_ym.is_empty();
                vti_last_ym = ym.to_string();
                let mut inject = 0.0_f64;
                if !is_first && monthly_dca > 0.0 {
                    inject += monthly_dca;
                }
                if let Some(&extra) = extra_deposits.get(ym) {
                    inject += extra;
                }
                if inject > 0.0 {
                    vti_q += (inject * (1.0 - fee)) / adj_maps["VTI"][d];
                }
            }
            CurvePoint {
                label: d.clone(),
                strategy: (*eq * 100.0).round() / 100.0,
                benchmark: (vti_q * adj_maps["VTI"][d] * 100.0).round() / 100.0,
                invested: (*inv * 100.0).round() / 100.0,
            }
        })
        .collect();
    let curve = downsample_curve(raw_curve, 180);

    let mut benchmarks = vec![BenchmarkRow {
        name: format!("US ETF Rotation Top-{top_k} ({})", if cash_fund == "USD" { "USD" } else { "SGOV" }),
        final_eq,
        roi_pct,
        cagr_pct,
        max_dd_pct,
        note: i18n("eng.etf.bhNoteSwitches", &[("n", switches.to_string())]),
    }];
    for (name, sym, note) in [
        ("Buy & Hold SHLD*", "SHLD", "Global X Defense Tech".to_string()),
        ("Buy & Hold XLE", "XLE", "US Energy Sector".to_string()),
        ("Buy & Hold QQQ", "QQQ", "Nasdaq-100 Total Return".to_string()),
        ("Buy & Hold VTI", "VTI", "Total US Market".to_string()),
        ("Hold SGOV (T-Bill)", "SGOV", i18n("eng.etf.sgovDesc", &[])),
    ] {
        if let Some((fe, r, c, m, st_d)) = eval_bh(
            &adj_maps[sym],
            &eval_dates,
            capital,
            fee,
            monthly_dca,
            &extra_deposits,
        ) {
            let full_note = if st_d != eval_dates[0] {
                format!("{note} ({})", i18n("eng.common.since", &[("dt", st_d)]))
            } else {
                note
            };
            benchmarks.push(BenchmarkRow {
                name: name.to_string(),
                final_eq: fe,
                roi_pct: r,
                cagr_pct: c,
                max_dd_pct: m,
                note: full_note,
            });
        }
    }

    let last_d = &dates[last_eval_idx];
    let vti_close = close_maps["VTI"][last_d];
    let vti_adj = adj_maps["VTI"][last_d];
    let vti_sma200 = regime_sma[last_eval_idx].unwrap_or(0.0);
    let vti_bull = vti_adj > vti_sma200;
    let (live_scores, live_details) = calc_etf_scores(&adj_maps, &dates, last_eval_idx);
    let live_weights = select_etf_weights(&live_scores, vti_bull, top_k, &allowed_set, cash_fund);

    let mut score_rows: Vec<EtfScoreRow> = ETF_SYMBOLS
        .iter()
        .filter_map(|&s| {
            let d = live_details.get(s)?;
            let avg = *live_scores.get(s)?;
            Some(EtfScoreRow {
                symbol: s.to_string(),
                price: close_maps[s][last_d],
                ret_21d: d[0] * 100.0,
                ret_63d: d[1] * 100.0,
                ret_126d: d[2] * 100.0,
                avg_score: avg * 100.0,
                selected: s != "SGOV" && live_weights.contains_key(s),
                enabled: s == "SGOV" || allowed_set.contains(s),
            })
        })
        .collect();
    score_rows.sort_by(|a, b| {
        b.avg_score
            .partial_cmp(&a.avg_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut target_allocs: Vec<TargetAllocation> = live_weights
        .iter()
        .map(|(s, &w)| {
            let amt = capital * w;
            let px = close_maps[s][last_d];
            TargetAllocation {
                code: s.clone(),
                pct: w * 100.0,
                amount: amt,
                qty: Some(amt / px),
                note: if s == "SGOV" {
                    i18n("eng.etf.noteTbill", &[])
                } else {
                    i18n("eng.etf.noteMonthly", &[])
                },
            }
        })
        .collect();
    target_allocs.sort_by(|a, b| b.pct.partial_cmp(&a.pct).unwrap_or(std::cmp::Ordering::Equal));

    let action_summary = target_allocs
        .iter()
        .map(|t| format!("{} {:.0}% (${:.0})", t.code, t.pct, t.amount))
        .collect::<Vec<_>>()
        .join(" + ");

    let regime_text = if vti_bull {
        i18n("eng.etf.regimeBull", &[("k", top_k.to_string())])
    } else {
        i18n("eng.etf.regimeBear", &[])
    };

    Ok(EtfResponse {
        strategy_name: format!("US ETF + Wartime Rotation Top-{top_k} ({})", if cash_fund == "USD" { "USD" } else { "SGOV" }),
        capital,
        total_invested,
        net_profit,
        contrib_count,
        monthly_dca,
        active_assets,
        top_k,
        start_date: eval_dates[0].clone(),
        end_date: eval_dates.last().unwrap().clone(),
        available_start_ym,
        available_end_ym,
        days,
        final_equity: final_eq,
        roi_pct,
        cagr_pct,
        max_dd_pct,
        switches,
        benchmarks,
        yearly,
        curve,
        capital_calc: calc_capital_plan(cagr_pct, target_daily),
        last_updated: last_d.clone(),
        vti_close,
        vti_adj,
        vti_sma200,
        vti_bull,
        regime_text,
        action_summary,
        scores: score_rows,
        targets: target_allocs,
        monthly_switches: finalize_monthly_switches(monthly_map),
    })
}
