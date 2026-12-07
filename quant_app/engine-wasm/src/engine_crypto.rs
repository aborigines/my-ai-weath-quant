use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Datelike};
use serde::{Deserialize, Serialize};

use crate::common::{
    calc_cagr, calc_capital_plan, calc_yearly_rows_cf, collect_held_assets, compute_ema,
    downsample_curve, finalize_monthly_switches, i18n, normalize_ym, parse_asset_filter,
    parse_deposit_events, parse_order_mode, parse_trigger_mode, pick_ordered_targets,
    should_signal_switch_map, sum_deposit_cash, BenchmarkRow, CapitalCalc, CryptoBar, CurvePoint,
    DepositAction, MonthlySwitchRow, OrderMode, TargetAllocation, TriggerMode, YearlyRow,
};

pub const CRYPTO_SYMBOLS: [&str; 6] = [
    "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "PAXGUSDT",
];
const BARS_PER_DAY_4H: usize = 6;
const LOOKBACKS_DAYS: [usize; 3] = [20, 30, 45];
const SAFE_ASSET: &str = "PAXGUSDT";

#[derive(Debug, Deserialize)]
pub struct CryptoQuery {
    pub capital: Option<f64>,
    pub top_k: Option<usize>,
    pub rebal_days: Option<usize>,
    pub leverage: Option<f64>,
    pub borrow_apr: Option<f64>,
    pub target_daily: Option<f64>,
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
pub struct CryptoScoreRow {
    pub symbol: String,
    pub price: f64,
    pub ret_20d: f64,
    pub ret_30d: f64,
    pub ret_45d: f64,
    pub avg_score: f64,
    pub selected: bool,
    pub enabled: bool,
}

#[derive(Debug, Serialize)]
pub struct CryptoResponse {
    pub strategy_name: String,
    pub capital: f64,
    pub total_invested: f64,
    pub net_profit: f64,
    pub contrib_count: usize,
    pub monthly_dca: f64,
    pub active_assets: Vec<String>,
    pub top_k: usize,
    pub rebal_days: usize,
    pub leverage: f64,
    pub borrow_apr: f64,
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
    pub total_interest: f64,
    pub liq_count: usize,
    pub liq_dates: Vec<String>,
    pub warning: Option<String>,
    pub bh_final: f64,
    pub bh_roi_pct: f64,
    pub bh_cagr_pct: f64,
    pub bh_max_dd_pct: f64,
    pub benchmarks: Vec<BenchmarkRow>,
    pub yearly: Vec<YearlyRow>,
    pub curve: Vec<CurvePoint>,
    pub capital_calc: CapitalCalc,
    pub last_updated: String,
    pub btc_price: f64,
    pub btc_ema200: f64,
    pub btc_bull: bool,
    pub regime_text: String,
    pub action_summary: String,
    pub scores: Vec<CryptoScoreRow>,
    pub targets: Vec<TargetAllocation>,
    pub monthly_switches: Vec<MonthlySwitchRow>,
}

fn calc_scores(
    maps: &HashMap<String, HashMap<i64, f64>>,
    timestamps: &[i64],
    idx: usize,
) -> (HashMap<String, f64>, HashMap<String, [f64; 3]>) {
    let mut avg_map = HashMap::new();
    let mut detail_map = HashMap::new();
    let t_now = timestamps[idx];
    for &sym in &CRYPTO_SYMBOLS {
        let m = &maps[sym];
        let p_now = m[&t_now];
        let mut rets = [0.0; 3];
        for (j, &d) in LOOKBACKS_DAYS.iter().enumerate() {
            let t_prev = timestamps[idx - d * BARS_PER_DAY_4H];
            rets[j] = (p_now / m[&t_prev]) - 1.0;
        }
        avg_map.insert(sym.to_string(), (rets[0] + rets[1] + rets[2]) / 3.0);
        detail_map.insert(sym.to_string(), rets);
    }
    (avg_map, detail_map)
}

fn select_targets(
    scores: &HashMap<String, f64>,
    btc_bull: bool,
    top_k: usize,
    allowed_set: &HashSet<&str>,
) -> Vec<String> {
    let mut ranked: Vec<(&String, f64)> = scores
        .iter()
        .filter(|(s, &sc)| sc > 0.0 && allowed_set.contains(s.as_str()))
        .filter(|(s, _)| btc_bull || s.as_str() == SAFE_ASSET)
        .map(|(s, &sc)| (s, sc))
        .collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    ranked.into_iter().take(top_k).map(|(s, _)| s.clone()).collect()
}

pub fn run_crypto_bars(all_bars: Vec<CryptoBar>, q: &CryptoQuery) -> Result<CryptoResponse, String> {
    let capital = q.capital.unwrap_or(1000.0).max(10.0);
    let active_assets = parse_asset_filter(q.assets.as_deref(), &CRYPTO_SYMBOLS);
    let allowed_set: HashSet<&str> = active_assets.iter().map(|s| s.as_str()).collect();
    let top_k = q.top_k.unwrap_or(2).clamp(1, active_assets.len().max(1));
    let rebal_days = q.rebal_days.unwrap_or(7).clamp(1, 365);
    let leverage = q.leverage.unwrap_or(1.0).max(1.0);
    let borrow_apr = q.borrow_apr.unwrap_or(12.0).max(0.0);
    let target_daily = q.target_daily.unwrap_or(30.0).max(1.0);
    let start_ym = normalize_ym(q.start_ym.as_deref());
    let end_ym = normalize_ym(q.end_ym.as_deref());
    let monthly_dca = q.monthly_dca.unwrap_or(0.0).max(0.0);
    let deposit_events = parse_deposit_events(q.deposits.as_deref());
    let extra_deposits = sum_deposit_cash(&deposit_events);
    let mut close_maps: HashMap<String, HashMap<i64, f64>> = HashMap::new();
    let mut low_maps: HashMap<String, HashMap<i64, f64>> = HashMap::new();
    for &s in &CRYPTO_SYMBOLS {
        close_maps.insert(s.to_string(), HashMap::new());
        low_maps.insert(s.to_string(), HashMap::new());
    }
    let mut ts_counts: BTreeMap<i64, usize> = BTreeMap::new();
    for b in all_bars {
        if let Some(cm) = close_maps.get_mut(&b.symbol) {
            if cm.insert(b.ts_ms, b.close).is_none() {
                *ts_counts.entry(b.ts_ms).or_insert(0) += 1;
            }
            if let Some(lm) = low_maps.get_mut(&b.symbol) {
                lm.insert(b.ts_ms, b.low);
            }
        }
    }

    let timestamps: Vec<i64> = ts_counts
        .into_iter()
        .filter(|&(_, cnt)| cnt == CRYPTO_SYMBOLS.len())
        .map(|(t, _)| t)
        .collect();

    let warmup = (LOOKBACKS_DAYS[2] * BARS_PER_DAY_4H).max(200);
    if timestamps.len() <= warmup + 10 {
        return Err("Insufficient aligned 4H crypto bars in data lake".to_string());
    }

    let btc_closes: Vec<f64> = timestamps
        .iter()
        .map(|t| close_maps["BTCUSDT"][t])
        .collect();
    let btc_ema = compute_ema(&btc_closes, 200);

    let ts_to_ym = |ts: i64| -> String {
        DateTime::from_timestamp_millis(ts)
            .map(|d| d.format("%Y-%m").to_string())
            .unwrap_or_default()
    };
    let available_start_ym = ts_to_ym(timestamps[warmup]);
    let available_end_ym = ts_to_ym(*timestamps.last().unwrap());

    let eval_indices: Vec<usize> = (warmup..timestamps.len())
        .filter(|&i| {
            let ym = ts_to_ym(timestamps[i]);
            start_ym.as_ref().map_or(true, |s| ym >= *s)
                && end_ym.as_ref().map_or(true, |e| ym <= *e)
        })
        .collect();
    if eval_indices.len() < 2 {
        return Err(i18n("eng.crypto.errNoData", &[]));
    }
    let first_eval_idx = eval_indices[0];
    let last_eval_idx = *eval_indices.last().unwrap();

    let rebal_bars = rebal_days * BARS_PER_DAY_4H;
    let fee = 0.001_f64;
    let bar_rate = (borrow_apr / 100.0) / (365.25 * BARS_PER_DAY_4H as f64);

    let mut cash = capital;
    let mut debt = 0.0_f64;
    let mut pos: HashMap<String, f64> = HashMap::new();
    let mut manual_pos: HashMap<String, f64> = HashMap::new();
    let mut manual_cash = 0.0_f64;
    let mut active_override: Option<String> = None;
    let mut total_invested = capital;
    let mut contrib_count = 0_usize;
    let mut twr_shares = capital;
    let mut peak_nav = 1.0_f64;
    let mut max_dd_pct = 0.0_f64;
    let mut switches = 0_usize;
    let mut total_interest = 0.0_f64;
    let mut liq_count = 0_usize;
    let mut liq_dates = Vec::new();
    let mut last_seen_ym = String::new();

    let canonical_crypto = |raw: &str| -> Option<String> {
        let up = raw.trim().to_ascii_uppercase();
        if up == "USDT" {
            return Some("USDT".to_string());
        }
        if up == "PAXG" || up == "XAUT" || up == "XAUTUSDT" {
            return Some(SAFE_ASSET.to_string());
        }
        CRYPTO_SYMBOLS
            .iter()
            .find(|&&s| s.eq_ignore_ascii_case(&up))
            .map(|&s| s.to_string())
    };

    let mut eq_series: Vec<(i64, f64, f64, f64)> = Vec::with_capacity(eval_indices.len());
    let mut monthly_map: BTreeMap<String, (Vec<String>, f64)> = BTreeMap::new();
    let order_mode = parse_order_mode(q.order_mode.as_deref());
    let trigger_mode = parse_trigger_mode(q.trigger_mode.as_deref());
    let signal_buf = q.signal_buffer_pct.unwrap_or(3.0).clamp(0.0, 25.0) / 100.0;
    let mut rebal_step: usize = 0;

    for &i in &eval_indices {
        let t = timestamps[i];
        let ym = ts_to_ym(t);

        if debt > 0.0 {
            let interest = debt * bar_rate;
            debt += interest;
            total_interest += interest;
            let worst_val = cash
                + pos
                    .iter()
                    .map(|(s, &qty)| qty * low_maps[s][&t])
                    .sum::<f64>();
            if worst_val / debt <= 1.10 {
                liq_count += 1;
                if let Some(dt) = DateTime::from_timestamp_millis(t) {
                    liq_dates.push(dt.format("%Y-%m-%d").to_string());
                }
                cash = (worst_val * 0.98 - debt).max(0.0);
                debt = 0.0;
                pos.clear();
            }
        }

        let manual_val = |ts: i64, mp: &HashMap<String, f64>, mc: f64| -> f64 {
            mc + mp
                .iter()
                .map(|(s, &qty)| qty * close_maps[s][&ts])
                .sum::<f64>()
        };
        let auto_val = |ts: i64, c: f64, p: &HashMap<String, f64>, d_amt: f64| -> f64 {
            (c + p
                .iter()
                .map(|(s, &qty)| qty * close_maps[s][&ts])
                .sum::<f64>()
                - d_amt)
                .max(0.0)
        };

        let mut cur_eq = auto_val(t, cash, &pos, debt) + manual_val(t, &manual_pos, manual_cash);
        let mut force_rebal = false;

        if ym != last_seen_ym {
            let is_first_month = last_seen_ym.is_empty();
            last_seen_ym = ym.clone();

            if !is_first_month && monthly_dca > 0.0 {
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

                if (i - first_eval_idx) % rebal_bars != 0
                    && !pos.is_empty()
                    && (leverage - 1.0).abs() < 1e-9
                {
                    let n_pos = pos.len() as f64;
                    let buy_each = monthly_dca / n_pos;
                    let held_syms: Vec<String> = pos.keys().cloned().collect();
                    for s in held_syms {
                        let px = close_maps[&s][&t];
                        *pos.entry(s).or_insert(0.0) += (buy_each * (1.0 - fee)) / px;
                        cash -= buy_each;
                    }
                    cur_eq = auto_val(t, cash, &pos, debt) + manual_val(t, &manual_pos, manual_cash);
                }
            }

            if let Some(ev_list) = deposit_events.get(&ym) {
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
                            if (i - first_eval_idx) % rebal_bars != 0
                                && !pos.is_empty()
                                && (leverage - 1.0).abs() < 1e-9
                            {
                                let n_pos = pos.len() as f64;
                                let buy_each = ev.amount / n_pos;
                                let held_syms: Vec<String> = pos.keys().cloned().collect();
                                for s in held_syms {
                                    let px = close_maps[&s][&t];
                                    *pos.entry(s).or_insert(0.0) += (buy_each * (1.0 - fee)) / px;
                                    cash -= buy_each;
                                }
                            }
                        }
                        DepositAction::BuyAsset => {
                            let target_sym = ev.asset.as_deref().and_then(canonical_crypto);
                            match target_sym.as_deref() {
                                Some("USDT") => {
                                    manual_cash += ev.amount;
                                }
                                Some(sym) => {
                                    let px = close_maps[sym][&t];
                                    *manual_pos.entry(sym.to_string()).or_insert(0.0) +=
                                        (ev.amount * (1.0 - fee)) / px;
                                    switches += 1;
                                }
                                None => {
                                    cash += ev.amount;
                                }
                            }
                        }
                        DepositAction::SwitchTo => {
                            cash += ev.amount;
                            if manual_cash > 0.0 {
                                cash += manual_cash;
                                manual_cash = 0.0;
                            }
                            let man_keys: Vec<String> = manual_pos.keys().cloned().collect();
                            for ms in man_keys {
                                let mq = manual_pos.remove(&ms).unwrap_or(0.0);
                                if mq > 0.0 {
                                    cash += mq * close_maps[&ms][&t] * (1.0 - fee);
                                    switches += 1;
                                }
                            }
                            if let Some(raw_t) = ev.asset.as_deref() {
                                if raw_t.trim().eq_ignore_ascii_case("AUTO") {
                                    active_override = None;
                                } else if let Some(canon) = canonical_crypto(raw_t) {
                                    active_override = Some(canon);
                                }
                            }
                            force_rebal = true;
                        }
                    }
                    cur_eq = auto_val(t, cash, &pos, debt) + manual_val(t, &manual_pos, manual_cash);
                }
            }
        }

        let scheduled_rebal = (i - first_eval_idx) % rebal_bars == 0;
        let use_signal = trigger_mode == TriggerMode::Signal
            && order_mode != OrderMode::Sequence
            && active_override.is_none();
        let signal_check = use_signal && (i - first_eval_idx) % BARS_PER_DAY_4H == 0;
        let auto_eq_now = auto_val(t, cash, &pos, debt);
        let chosen_targets: Option<Vec<String>> =
            if (scheduled_rebal || signal_check || force_rebal) && auto_eq_now > 10.0 {
                if let Some(ref locked) = active_override {
                    if locked == "USDT" {
                        Some(Vec::new())
                    } else {
                        Some(vec![locked.clone()])
                    }
                } else {
                    let use_ordered = order_mode == OrderMode::Sequence
                        || (order_mode == OrderMode::StartFirst && rebal_step == 0);
                    let mut do_switch = true;
                    let chosen = if use_ordered {
                        pick_ordered_targets(&active_assets, top_k, rebal_step)
                            .into_iter()
                            .filter(|s| close_maps.get(s).and_then(|m| m.get(&t)).is_some())
                            .collect()
                    } else {
                        let (scores, _) = calc_scores(&close_maps, &timestamps, i);
                        let btc_bull = close_maps["BTCUSDT"][&t] > btc_ema[i].unwrap_or(f64::MAX);
                        let desired = select_targets(&scores, btc_bull, top_k, &allowed_set);
                        if use_signal && i != first_eval_idx && !force_rebal {
                            let eligible_scores: HashMap<String, f64> = scores
                                .iter()
                                .filter(|(s, &sc)| sc > 0.0 && allowed_set.contains(s.as_str()))
                                .filter(|(s, _)| btc_bull || s.as_str() == SAFE_ASSET)
                                .map(|(s, &sc)| (s.clone(), sc))
                                .collect();
                            let desired_map: HashMap<String, f64> = desired
                                .iter()
                                .map(|s| (s.clone(), 1.0 / desired.len().max(1) as f64))
                                .collect();
                            let cur_held: HashSet<String> = pos
                                .iter()
                                .filter(|(_, &q)| q > 1e-9)
                                .map(|(s, _)| s.clone())
                                .collect();
                            do_switch = should_signal_switch_map(
                                &cur_held,
                                &desired_map,
                                &eligible_scores,
                                &["USDT"],
                                signal_buf,
                            );
                        }
                        desired
                    };
                    if do_switch && (scheduled_rebal || use_signal || rebal_step == 0) {
                        rebal_step += 1;
                    }
                    if do_switch { Some(chosen) } else { None }
                }
            } else {
                None
            };

        if let Some(targets) = chosen_targets {

            let held_keys: Vec<String> = pos.keys().cloned().collect();
            for s in held_keys {
                if !targets.contains(&s) {
                    let qty = pos.remove(&s).unwrap_or(0.0);
                    cash += qty * close_maps[&s][&t] * (1.0 - fee);
                    switches += 1;
                }
            }

            if targets.is_empty() {
                if debt > 0.0 && cash > 0.0 {
                    let repay = cash.min(debt);
                    cash -= repay;
                    debt -= repay;
                }
            } else {
                let mut auto_eq = auto_val(t, cash, &pos, debt);
                let mut per_slot = (auto_eq * leverage) / targets.len() as f64;

                for s in &targets {
                    let px = close_maps[s][&t];
                    let have_val = pos.get(s).copied().unwrap_or(0.0) * px;
                    let diff = per_slot - have_val;
                    if diff < -1.0 {
                        let sq = (-diff) / px;
                        *pos.entry(s.clone()).or_insert(0.0) -= sq;
                        cash += sq * px * (1.0 - fee);
                        switches += 1;
                    }
                }

                if leverage > 1.0 && debt > 0.0 && cash > 0.0 {
                    let repay = cash.min(debt);
                    cash -= repay;
                    debt -= repay;
                }

                auto_eq = auto_val(t, cash, &pos, debt);
                per_slot = (auto_eq * leverage) / targets.len() as f64;

                for s in &targets {
                    let px = close_maps[s][&t];
                    let have_val = pos.get(s).copied().unwrap_or(0.0) * px;
                    let diff = per_slot - have_val;
                    if diff > 1.0 {
                        if (leverage - 1.0).abs() < 1e-9 {
                            if cash > 1.0 {
                                let buy_amt = cash.min(diff);
                                *pos.entry(s.clone()).or_insert(0.0) += (buy_amt * (1.0 - fee)) / px;
                                cash -= buy_amt;
                                switches += 1;
                            }
                        } else {
                            if cash < diff {
                                let need = diff - cash;
                                debt += need;
                                cash += need;
                            }
                            *pos.entry(s.clone()).or_insert(0.0) += (diff * (1.0 - fee)) / px;
                            cash -= diff;
                            switches += 1;
                        }
                    }
                }
            }

            cur_eq = auto_val(t, cash, &pos, debt) + manual_val(t, &manual_pos, manual_cash);
        }

        let nav = if twr_shares > 0.0 { cur_eq / twr_shares } else { 0.0 };
        peak_nav = peak_nav.max(nav);
        let dd_pct = if peak_nav > 0.0 {
            (peak_nav - nav) / peak_nav * 100.0
        } else {
            100.0
        };
        max_dd_pct = max_dd_pct.max(dd_pct);
        eq_series.push((t, cur_eq, nav, total_invested));
        if let Some(ym) = DateTime::from_timestamp_millis(t).map(|d| d.format("%Y-%m").to_string()) {
            monthly_map.insert(ym, (collect_held_assets(&pos, &manual_pos, "USDT"), nav));
        }
    }

    let first_t = timestamps[first_eval_idx];
    let last_t = timestamps[last_eval_idx];
    let days = ((last_t - first_t) as f64 / 86_400_000.0).max(1.0);
    let final_eq = eq_series.last().map(|x| x.1).unwrap_or(capital);
    let final_nav = eq_series.last().map(|x| x.2).unwrap_or(1.0);
    let net_profit = final_eq - total_invested;
    let roi_pct = (final_eq - total_invested) / total_invested * 100.0;
    let cagr_pct = calc_cagr(final_nav, 1.0, days);

    // Equal-weight 6-coin Buy & Hold benchmark over identical window & cash flows
    let per_bh = (capital / CRYPTO_SYMBOLS.len() as f64) * (1.0 - fee);
    let mut bh_qty: Vec<(&str, f64)> = CRYPTO_SYMBOLS
        .iter()
        .map(|&s| (s, per_bh / close_maps[s][&first_t]))
        .collect();
    let mut bh_invested = capital;
    let mut bh_shares = capital;
    let mut bh_peak_nav = 1.0_f64;
    let mut bh_mdd = 0.0_f64;
    let mut bh_last_ym = String::new();
    let mut bh_vals = Vec::with_capacity(eq_series.len());
    for &(t, _, _, _) in &eq_series {
        let ym = ts_to_ym(t);
        if ym != bh_last_ym {
            let is_first = bh_last_ym.is_empty();
            bh_last_ym = ym.clone();
            let mut inject = 0.0_f64;
            if !is_first && monthly_dca > 0.0 {
                inject += monthly_dca;
            }
            if let Some(&extra) = extra_deposits.get(&ym) {
                inject += extra;
            }
            if inject > 0.0 {
                let v_before: f64 = bh_qty
                    .iter()
                    .map(|&(s, qty)| qty * close_maps[s][&t])
                    .sum();
                let nav_before = if bh_shares > 0.0 { v_before / bh_shares } else { 1.0 };
                bh_shares += inject / nav_before.max(1e-6);
                bh_invested += inject;
                let per_inj = (inject / CRYPTO_SYMBOLS.len() as f64) * (1.0 - fee);
                for (s, qty) in &mut bh_qty {
                    *qty += per_inj / close_maps[*s][&t];
                }
            }
        }
        let v: f64 = bh_qty
            .iter()
            .map(|&(s, qty)| qty * close_maps[s][&t])
            .sum();
        let b_nav = if bh_shares > 0.0 { v / bh_shares } else { 1.0 };
        bh_peak_nav = bh_peak_nav.max(b_nav);
        bh_mdd = bh_mdd.max((bh_peak_nav - b_nav) / bh_peak_nav * 100.0);
        bh_vals.push((v, b_nav));
    }
    let (bh_final, bh_final_nav) = bh_vals.last().copied().unwrap_or((capital, 1.0));
    let bh_roi_pct = (bh_final - bh_invested) / bh_invested * 100.0;
    let bh_cagr_pct = calc_cagr(bh_final_nav, 1.0, days);

    let yearly_input: Vec<(i32, f64, f64)> = eq_series
        .iter()
        .map(|&(t, eq, nav, _)| {
            let yr = DateTime::from_timestamp_millis(t)
                .map(|d| d.year())
                .unwrap_or(2026);
            (yr, eq, nav)
        })
        .collect();
    let yearly = calc_yearly_rows_cf(&yearly_input, capital);

    let raw_curve: Vec<CurvePoint> = eq_series
        .iter()
        .zip(bh_vals.iter())
        .map(|(&(t, s_eq, _, inv), &(b_eq, _))| {
            let lbl = DateTime::from_timestamp_millis(t)
                .map(|d| d.format("%Y-%m-%d").to_string())
                .unwrap_or_default();
            CurvePoint {
                label: lbl,
                strategy: (s_eq * 100.0).round() / 100.0,
                benchmark: (b_eq * 100.0).round() / 100.0,
                invested: (inv * 100.0).round() / 100.0,
            }
        })
        .collect();
    let curve = downsample_curve(raw_curve, 180);

    let start_date = DateTime::from_timestamp_millis(first_t)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default();
    let end_date = DateTime::from_timestamp_millis(last_t)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default();

    // Live signal at latest bar in selected window (latest bar overall when end_ym is blank)
    let last_updated = DateTime::from_timestamp_millis(last_t)
        .map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_default();
    let btc_price = close_maps["BTCUSDT"][&last_t];
    let btc_ema200 = btc_ema[last_eval_idx].unwrap_or(0.0);
    let btc_bull = btc_price > btc_ema200;
    let (live_scores, live_details) = calc_scores(&close_maps, &timestamps, last_eval_idx);
    let live_targets = select_targets(&live_scores, btc_bull, top_k, &allowed_set);

    let mut score_rows: Vec<CryptoScoreRow> = CRYPTO_SYMBOLS
        .iter()
        .map(|&s| {
            let d = live_details[s];
            CryptoScoreRow {
                symbol: s.to_string(),
                price: close_maps[s][&last_t],
                ret_20d: d[0] * 100.0,
                ret_30d: d[1] * 100.0,
                ret_45d: d[2] * 100.0,
                avg_score: live_scores[s] * 100.0,
                selected: live_targets.iter().any(|t| t == s),
                enabled: allowed_set.contains(s),
            }
        })
        .collect();
    score_rows.sort_by(|a, b| {
        b.avg_score
            .partial_cmp(&a.avg_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut target_allocs = Vec::new();
    let action_summary = if live_targets.is_empty() {
        target_allocs.push(TargetAllocation {
            code: i18n("eng.crypto.usdtCash", &[]),
            pct: 100.0,
            amount: capital,
            qty: None,
            note: if leverage > 1.0 {
                i18n("eng.crypto.noteRepay", &[])
            } else {
                i18n("eng.crypto.noteNoPos", &[])
            },
        });
        if leverage > 1.0 {
            i18n("eng.crypto.sumRepay", &[])
        } else {
            i18n("eng.crypto.sumCash", &[])
        }
    } else {
        let pct = 100.0 / live_targets.len() as f64;
        let gross = capital * leverage;
        let per_slot = gross / live_targets.len() as f64;
        for s in &live_targets {
            let px = close_maps[s][&last_t];
            target_allocs.push(TargetAllocation {
                code: s.clone(),
                pct,
                amount: per_slot,
                qty: Some(per_slot / px),
                note: if leverage > 1.0 {
                    let b = format!("{:.0}", capital * (leverage - 1.0));
                    let g = format!("{gross:.0}");
                    if s == SAFE_ASSET {
                        i18n("eng.crypto.noteBorrowGold", &[("borrow", b), ("gross", g)])
                    } else {
                        i18n("eng.crypto.noteBorrow", &[("borrow", b), ("gross", g)])
                    }
                } else if s == SAFE_ASSET {
                    i18n("eng.crypto.noteSpotGold", &[])
                } else {
                    "Spot 1x".to_string()
                },
            });
        }
        i18n(
            "eng.crypto.sumHold",
            &[
                ("assets", live_targets.join(" + ")),
                ("pct", format!("{pct:.0}")),
            ],
        )
    };

    let warning = if liq_count > 0 || leverage > 1.5 {
        Some(i18n(
            "eng.crypto.warnLev",
            &[("lev", format!("{leverage:.1}"))],
        ))
    } else {
        None
    };

    let benchmarks = vec![
        BenchmarkRow {
            name: format!("Crypto Rotation Top-{top_k} ({:.1}x)", leverage),
            final_eq,
            roi_pct,
            cagr_pct,
            max_dd_pct,
            note: i18n("eng.crypto.bhNoteSwitches", &[("n", switches.to_string())]),
        },
        BenchmarkRow {
            name: i18n("eng.crypto.bhEqualName", &[]),
            final_eq: bh_final,
            roi_pct: bh_roi_pct,
            cagr_pct: bh_cagr_pct,
            max_dd_pct: bh_mdd,
            note: i18n("eng.crypto.bhEqualNote", &[]),
        },
    ];

    let regime_text = if btc_bull {
        i18n("eng.crypto.regimeBull", &[("k", top_k.to_string())])
    } else {
        i18n("eng.crypto.regimeBear", &[])
    };

    Ok(CryptoResponse {
        strategy_name: i18n(
            "eng.crypto.stratName",
            &[
                ("k", top_k.to_string()),
                ("lev", format!("{leverage:.1}")),
                ("days", rebal_days.to_string()),
            ],
        ),
        capital,
        total_invested,
        net_profit,
        contrib_count,
        monthly_dca,
        active_assets,
        top_k,
        rebal_days,
        leverage,
        borrow_apr,
        start_date,
        end_date,
        available_start_ym,
        available_end_ym,
        days,
        final_equity: final_eq,
        roi_pct,
        cagr_pct,
        max_dd_pct,
        switches,
        total_interest,
        liq_count,
        liq_dates,
        warning,
        bh_final,
        bh_roi_pct,
        bh_cagr_pct,
        bh_max_dd_pct: bh_mdd,
        benchmarks,
        yearly,
        curve,
        capital_calc: calc_capital_plan(cagr_pct, target_daily),
        last_updated,
        btc_price,
        btc_ema200,
        btc_bull,
        regime_text,
        action_summary,
        scores: score_rows,
        targets: target_allocs,
        monthly_switches: finalize_monthly_switches(monthly_map),
    })
}
