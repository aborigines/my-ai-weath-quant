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

pub const WEALTHX_TICKERS: [&str; 11] = [
    "IVV", "QQQM", "VT", "GLDM", "SHLD", "SMH", "SCHD", "GOVT", "XLE", "SGOV", "THB=X",
];
const CORE_MASTERS: [&str; 6] = ["IVV", "QQQM", "VT", "GLDM", "SMH", "SGOV"];
const ALL_MASTERS: [&str; 10] = [
    "IVV", "QQQM", "VT", "GLDM", "SHLD", "SMH", "SCHD", "GOVT", "XLE", "SGOV",
];
const LOOKBACKS: [usize; 3] = [21, 63, 126];

#[derive(Copy, Clone, Eq, PartialEq)]
enum FundTier {
    SeriesX,
    WarTheme,
    Semi,
    HighDiv,
    Treasury,
    Energy,
    Gov,
    Mmf,
}

struct FundMeta {
    code: &'static str,
    rmf: &'static str,
    master: &'static str,
    role: &'static str,
    tier: FundTier,
    defensive: bool,
}

pub const WEALTHX_UNIVERSE: [&str; 9] = [
    "TLUS500-UH-X",
    "TLUSNDQ-UH-X",
    "TLWORLD-X",
    "ONE-GOLD-X-UH",
    "TLDEFENSE",
    "SCBSEMI(A)",
    "TLUSHD",
    "TUSTREASURY",
    "KT-ENERGY",
];

const RISK_FUNDS: [FundMeta; 9] = [
    FundMeta {
        code: "TLUS500-UH-X",
        rmf: "TLUS500RMF",
        master: "IVV",
        role: "[[@@eng.wx.roleSp500]]",
        tier: FundTier::SeriesX,
        defensive: false,
    },
    FundMeta {
        code: "TLUSNDQ-UH-X",
        rmf: "TLUSNDQRMF",
        master: "QQQM",
        role: "[[@@eng.wx.roleNdx]]",
        tier: FundTier::SeriesX,
        defensive: false,
    },
    FundMeta {
        code: "TLWORLD-X",
        rmf: "TLWORLDRMF",
        master: "VT",
        role: "[[@@eng.wx.roleWorld]]",
        tier: FundTier::SeriesX,
        defensive: false,
    },
    FundMeta {
        code: "ONE-GOLD-X-UH",
        rmf: "ONE-GOLD-X-UH",
        master: "GLDM",
        role: "[[@@eng.wx.roleGold]]",
        tier: FundTier::SeriesX,
        defensive: true,
    },
    FundMeta {
        code: "TLDEFENSE",
        rmf: "TLDEFENSERMF",
        master: "SHLD",
        role: "[[@@eng.wx.roleDefense]]",
        tier: FundTier::WarTheme,
        defensive: true,
    },
    FundMeta {
        code: "SCBSEMI(A)",
        rmf: "SCBSEMI(RMF)",
        master: "SMH",
        role: "[[@@eng.wx.roleSemi]]",
        tier: FundTier::Semi,
        defensive: false,
    },
    FundMeta {
        code: "TLUSHD",
        rmf: "TLUSHD",
        master: "SCHD",
        role: "[[@@eng.wx.roleHighDiv]]",
        tier: FundTier::HighDiv,
        defensive: false,
    },
    FundMeta {
        code: "TUSTREASURY",
        rmf: "TUSTREASURY",
        master: "GOVT",
        role: "[[@@eng.wx.roleTreasury]]",
        tier: FundTier::Treasury,
        defensive: true,
    },
    FundMeta {
        code: "KT-ENERGY",
        rmf: "KT-ENERGY",
        master: "XLE",
        role: "[[@@eng.wx.roleEnergy]]",
        tier: FundTier::Energy,
        defensive: true,
    },
];

fn find_fund(code: &str) -> Option<&'static FundMeta> {
    RISK_FUNDS.iter().find(|f| f.code == code)
}

#[derive(Debug, Deserialize)]
pub struct WealthxQuery {
    pub capital: Option<f64>,
    pub top_k: Option<usize>,
    pub rebal_days: Option<usize>,
    pub buy_fee: Option<f64>,
    pub sell_fee: Option<f64>,
    pub mgmt_fee_yr: Option<f64>,
    pub mmf_yield_yr: Option<f64>,
    pub target_daily: Option<f64>,
    pub cash_fund: Option<String>,
    pub rmf: Option<bool>,
    pub start_date: Option<String>,
    pub start_ym: Option<String>,
    pub end_ym: Option<String>,
    pub monthly_dca: Option<f64>,
    pub deposits: Option<String>,
    pub assets: Option<String>,
    pub order_mode: Option<String>,
    pub trigger_mode: Option<String>,
    pub signal_buffer_pct: Option<f64>,
    pub fresh: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
pub struct WealthxScoreRow {
    pub code: String,
    pub raw_code: String,
    pub master: String,
    pub role: String,
    pub ret_21d: f64,
    pub ret_63d: f64,
    pub ret_126d: f64,
    pub avg_score: f64,
    pub selected: bool,
    pub enabled: bool,
}

#[derive(Debug, Serialize)]
pub struct WealthxResponse {
    pub strategy_name: String,
    pub capital_thb: f64,
    pub total_invested: f64,
    pub net_profit: f64,
    pub contrib_count: usize,
    pub monthly_dca: f64,
    pub active_assets: Vec<String>,
    pub top_k: usize,
    pub cash_fund: String,
    pub rmf_mode: bool,
    pub start_date: String,
    pub end_date: String,
    pub available_start_ym: String,
    pub available_end_ym: String,
    pub days: f64,
    pub final_equity_thb: f64,
    pub roi_pct: f64,
    pub cagr_pct: f64,
    pub max_dd_pct: f64,
    pub switches: usize,
    pub total_fees_thb: f64,
    pub benchmarks: Vec<BenchmarkRow>,
    pub yearly: Vec<YearlyRow>,
    pub curve: Vec<CurvePoint>,
    pub capital_calc: CapitalCalc,
    pub last_updated: String,
    pub usd_thb: f64,
    pub ivv_price: f64,
    pub ivv_sma200: f64,
    pub ivv_bull: bool,
    pub regime_text: String,
    pub action_summary: String,
    pub scores: Vec<WealthxScoreRow>,
    pub targets: Vec<TargetAllocation>,
    pub monthly_switches: Vec<MonthlySwitchRow>,
}

fn calc_master_scores(
    adj_maps: &HashMap<String, HashMap<String, f64>>,
    dates: &[String],
    idx: usize,
) -> (HashMap<String, f64>, HashMap<String, [f64; 3]>) {
    let mut scores = HashMap::new();
    let mut details = HashMap::new();
    let d_now = &dates[idx];
    for &m in &ALL_MASTERS {
        let Some(mp) = adj_maps.get(m) else {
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
        scores.insert(m.to_string(), (rets[0] + rets[1] + rets[2]) / 3.0);
        details.insert(m.to_string(), rets);
    }
    (scores, details)
}

fn select_weights(
    scores: &HashMap<String, f64>,
    bull: bool,
    top_k: usize,
    cash_fund: &str,
    allowed_set: &HashSet<&str>,
) -> HashMap<String, f64> {
    let hurdle = scores.get("SGOV").copied().unwrap_or(0.0);
    let mut cands: Vec<(&str, f64)> = RISK_FUNDS
        .iter()
        .filter_map(|f| {
            if !allowed_set.contains(f.code) {
                return None;
            }
            let sc = *scores.get(f.master)?;
            if sc > hurdle && sc > 0.0 && (bull || f.defensive) {
                Some((f.code, sc))
            } else {
                None
            }
        })
        .collect();
    cands.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let mut weights = HashMap::new();
    let slot_w = 1.0 / top_k.max(1) as f64;
    for (code, _) in cands.into_iter().take(top_k) {
        weights.insert(code.to_string(), slot_w);
    }
    let rem = 1.0 - weights.values().sum::<f64>();
    if rem > 1e-6 {
        weights.insert(cash_fund.to_string(), rem);
    }
    weights
}

fn eval_thb_bh(
    nav_map: &HashMap<String, f64>,
    eval_dates: &[String],
    capital: f64,
    buy_fee: f64,
    monthly_dca: f64,
    extra_deposits: &BTreeMap<String, f64>,
) -> Option<(f64, f64, f64, f64, String)> {
    let sub: Vec<&String> = eval_dates.iter().filter(|d| nav_map.contains_key(*d)).collect();
    if sub.len() < 2 {
        return None;
    }
    let d0 = sub[0];
    let mut u = (capital * (1.0 - buy_fee)) / nav_map[d0];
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
                let v_before = u * nav_map[d];
                let nav_before = if shares > 0.0 { v_before / shares } else { 1.0 };
                shares += inject / nav_before.max(1e-6);
                invested += inject;
                u += (inject * (1.0 - buy_fee)) / nav_map[d];
            }
        }
        let eq = u * nav_map[d];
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

pub fn run_wealthx_bars(bars: Vec<DailyBar>, q: &WealthxQuery) -> Result<WealthxResponse, String> {
    let capital = q.capital.unwrap_or(35000.0).max(100.0);
    let active_assets = parse_asset_filter(q.assets.as_deref(), &WEALTHX_UNIVERSE);
    let allowed_set: HashSet<&str> = active_assets.iter().map(|s| s.as_str()).collect();
    let top_k = q.top_k.unwrap_or(1).clamp(1, active_assets.len().max(1));
    let buy_fee = q.buy_fee.unwrap_or(0.001).max(0.0);
    let sell_fee = q.sell_fee.unwrap_or(0.003).max(0.0);
    let mgmt_fee_yr = q.mgmt_fee_yr.unwrap_or(0.001).max(0.0);
    let mmf_yield_yr = q.mmf_yield_yr.unwrap_or(0.018).max(0.0);
    let target_daily = q.target_daily.unwrap_or(1000.0).max(1.0);
    let rmf_mode = q.rmf.unwrap_or(false);
    let cash_fund = match q.cash_fund.as_deref() {
        Some("TLMMF-A") => "TLMMF-A".to_string(),
        _ => "TLUSGOV".to_string(),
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
    for &m in &ALL_MASTERS {
        adj_maps.insert(m.to_string(), HashMap::new());
    }
    let mut core_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut fx_raw: BTreeMap<String, f64> = BTreeMap::new();

    for b in bars {
        if b.symbol == "THB=X" {
            fx_raw.insert(b.date_utc, b.close);
        } else if let Some(mp) = adj_maps.get_mut(&b.symbol) {
            if mp.insert(b.date_utc.clone(), b.adj_close).is_none()
                && CORE_MASTERS.contains(&b.symbol.as_str())
            {
                *core_counts.entry(b.date_utc).or_insert(0) += 1;
            }
        }
    }

    let dates: Vec<String> = core_counts
        .into_iter()
        .filter(|&(_, c)| c == CORE_MASTERS.len())
        .map(|(d, _)| d)
        .collect();
    if fx_raw.is_empty() || dates.len() <= 210 {
        return Err("Insufficient WealthX data in data lake".to_string());
    }

    let fx_keys: Vec<String> = fx_raw.keys().cloned().collect();
    let mut fx_map: HashMap<String, f64> = HashMap::new();
    for d in &dates {
        let pos = fx_keys.partition_point(|k| k <= d);
        let chosen = if pos == 0 { &fx_keys[0] } else { &fx_keys[pos - 1] };
        fx_map.insert(d.clone(), fx_raw[chosen]);
    }

    let d0 = NaiveDate::parse_from_str(&dates[0], "%Y-%m-%d")
        .map_err(|e| format!("date parse: {e}"))?;
    let mut thb_nav: HashMap<String, HashMap<String, f64>> = HashMap::new();
    for f in &RISK_FUNDS {
        thb_nav.insert(f.code.to_string(), HashMap::new());
    }
    thb_nav.insert("TLUSGOV".to_string(), HashMap::new());
    thb_nav.insert("TLMMF-A".to_string(), HashMap::new());

    for d in &dates {
        let dt = NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap_or(d0);
        let yrs = ((dt - d0).num_days().max(0) as f64) / 365.25;
        let fx = fx_map[d];
        for f in &RISK_FUNDS {
            if let Some(&px) = adj_maps[f.master].get(d) {
                let drag_yr = match f.tier {
                    FundTier::SeriesX => mgmt_fee_yr,
                    FundTier::WarTheme => 0.005,
                    FundTier::Semi => 0.0116,
                    FundTier::HighDiv => 0.0148,
                    FundTier::Treasury => 0.005,
                    FundTier::Energy => 0.0156,
                    FundTier::Gov | FundTier::Mmf => 0.0015,
                };
                let v = px * fx * (1.0 - drag_yr).powf(yrs);
                thb_nav.get_mut(f.code).unwrap().insert(d.clone(), v);
            }
        }
        let usgov_v = adj_maps["SGOV"][d] * fx * (1.0 - 0.0015_f64).powf(yrs);
        thb_nav.get_mut("TLUSGOV").unwrap().insert(d.clone(), usgov_v);
        thb_nav
            .get_mut("TLMMF-A")
            .unwrap()
            .insert(d.clone(), 10.0 * (1.0 + mmf_yield_yr).powf(yrs));
    }

    let ivv_series: Vec<f64> = dates.iter().map(|d| adj_maps["IVV"][d]).collect();
    let regime_sma = compute_sma(&ivv_series, 200);
    let warmup = LOOKBACKS[2].max(200);
    if dates.len() <= warmup + 2 {
        return Err("Insufficient WealthX data after warmup".to_string());
    }
    let available_start_ym = dates[warmup][..7].to_string();
    let available_end_ym = dates.last().unwrap()[..7].to_string();

    let eval_indices: Vec<usize> = (warmup..dates.len())
        .filter(|&i| {
            dates[i] >= start_date
                && end_date_limit.as_ref().map_or(true, |e| &dates[i] <= e)
        })
        .collect();
    if eval_indices.len() < 2 {
        return Err(i18n("eng.wx.errNoData", &[("start", start_date)]));
    }
    let last_eval_idx = *eval_indices.last().unwrap();

    let eval_dates: Vec<String> = eval_indices.iter().map(|&i| dates[i].clone()).collect();
    let rebal_dates = build_daily_rebal_dates(&eval_dates, q.rebal_days);

    let mut cash = capital;
    let mut units: HashMap<String, f64> = HashMap::new();
    let mut manual_units: HashMap<String, f64> = HashMap::new();
    let mut active_override: Option<String> = None;
    let mut total_invested = capital;
    let mut contrib_count = 0_usize;
    let mut twr_shares = capital;
    let mut peak_nav = 1.0_f64;
    let mut max_dd_pct = 0.0_f64;
    let mut switches = 0_usize;
    let mut total_fees_thb = 0.0_f64;
    let mut last_seen_ym = String::new();
    let mut eq_series: Vec<(String, f64, f64, f64)> = Vec::with_capacity(eval_indices.len());
    let mut monthly_map: BTreeMap<String, (Vec<String>, f64)> = BTreeMap::new();
    let order_mode = parse_order_mode(q.order_mode.as_deref());
    let trigger_mode = parse_trigger_mode(q.trigger_mode.as_deref());
    let signal_buf = q.signal_buffer_pct.unwrap_or(3.0).clamp(0.0, 25.0) / 100.0;
    let first_eval_idx = eval_indices[0];
    let mut rebal_step: usize = 0;

    let canonical_wealthx = |raw: &str| -> Option<String> {
        let t = raw.trim();
        if t.eq_ignore_ascii_case("TLUSGOV") {
            return Some("TLUSGOV".to_string());
        }
        if t.eq_ignore_ascii_case("TLMMF-A") || t.eq_ignore_ascii_case("TLMMRMF") {
            return Some("TLMMF-A".to_string());
        }
        RISK_FUNDS
            .iter()
            .find(|f| f.code.eq_ignore_ascii_case(t) || f.rmf.eq_ignore_ascii_case(t))
            .map(|f| f.code.to_string())
    };

    let tier_of = |code: &str| {
        if code == "TLMMF-A" {
            FundTier::Mmf
        } else if code == "TLUSGOV" {
            FundTier::Gov
        } else {
            find_fund(code).map(|f| f.tier).unwrap_or(FundTier::SeriesX)
        }
    };
    let f_buy = |code: &str| match tier_of(code) {
        FundTier::Mmf | FundTier::Gov => 0.0,
        FundTier::WarTheme | FundTier::Treasury => 0.005,
        FundTier::Semi => 0.0107,
        FundTier::HighDiv => 0.01,
        FundTier::Energy => 0.015,
        FundTier::SeriesX => buy_fee,
    };
    let f_sell = |code: &str| match tier_of(code) {
        FundTier::Mmf
        | FundTier::Gov
        | FundTier::WarTheme
        | FundTier::Semi
        | FundTier::HighDiv
        | FundTier::Treasury
        | FundTier::Energy => 0.0,
        FundTier::SeriesX => sell_fee,
    };

    for &i in &eval_indices {
        let d = &dates[i];
        let nav_sum = |map: &HashMap<String, f64>| -> f64 {
            map.iter()
                .map(|(c, &u)| u * thb_nav.get(c).and_then(|m| m.get(d)).copied().unwrap_or(0.0))
                .sum::<f64>()
        };
        let mut cur_eq = cash + nav_sum(&units) + nav_sum(&manual_units);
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
                            if let Some(sym) = ev.asset.as_deref().and_then(canonical_wealthx) {
                                if let Some(&nav_px) = thb_nav.get(&sym).and_then(|m| m.get(d)) {
                                    let fee_amt = ev.amount * f_buy(&sym);
                                    *manual_units.entry(sym).or_insert(0.0) +=
                                        (ev.amount - fee_amt) / nav_px;
                                    total_fees_thb += fee_amt;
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
                            let man_keys: Vec<String> = manual_units.keys().cloned().collect();
                            for mc in man_keys {
                                let mu = manual_units.remove(&mc).unwrap_or(0.0);
                                if mu > 0.0 {
                                    if let Some(&nav_px) = thb_nav.get(&mc).and_then(|m| m.get(d)) {
                                        let gross = mu * nav_px;
                                        let fee_amt = gross * f_sell(&mc);
                                        cash += gross - fee_amt;
                                        total_fees_thb += fee_amt;
                                        switches += 1;
                                    }
                                }
                            }
                            if let Some(raw_t) = ev.asset.as_deref() {
                                if raw_t.trim().eq_ignore_ascii_case("AUTO") {
                                    active_override = None;
                                } else if let Some(canon) = canonical_wealthx(raw_t) {
                                    active_override = Some(canon);
                                }
                            }
                            force_rebal = true;
                        }
                    }
                    cur_eq = cash + nav_sum(&units) + nav_sum(&manual_units);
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
                if thb_nav.get(locked).and_then(|m| m.get(d)).is_some() {
                    w.insert(locked.clone(), 1.0);
                } else {
                    w.insert(cash_fund.clone(), 1.0);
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
                        |code| thb_nav.get(code).and_then(|m| m.get(d)).is_some(),
                        &cash_fund,
                    )
                } else {
                    let (scores, _) = calc_master_scores(&adj_maps, &dates, i);
                    let bull = adj_maps["IVV"][d] > regime_sma[i].unwrap_or(f64::MAX);
                    let desired = select_weights(&scores, bull, top_k, &cash_fund, &allowed_set);
                    if use_signal && i != first_eval_idx && !force_rebal {
                        let hurdle = scores.get("SGOV").copied().unwrap_or(0.0);
                        let eligible_scores: HashMap<String, f64> = RISK_FUNDS
                            .iter()
                            .filter_map(|f| {
                                if !allowed_set.contains(f.code) {
                                    return None;
                                }
                                let sc = *scores.get(f.master)?;
                                if sc > hurdle && sc > 0.0 && (bull || f.defensive) {
                                    Some((f.code.to_string(), sc))
                                } else {
                                    None
                                }
                            })
                            .collect();
                        let cur_held: HashSet<String> = units
                            .iter()
                            .filter(|(_, &u)| u > 1e-9)
                            .map(|(c, _)| c.clone())
                            .collect();
                        do_switch = should_signal_switch_map(
                            &cur_held,
                            &desired,
                            &eligible_scores,
                            &["TLUSGOV", "TLMMF-A"],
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

            let held: Vec<String> = units.keys().cloned().collect();
            for code in held {
                if !weights.contains_key(&code) {
                    let u = units.remove(&code).unwrap_or(0.0);
                    let gross = u * thb_nav.get(&code).and_then(|m| m.get(d)).copied().unwrap_or(0.0);
                    let fee_amt = gross * f_sell(&code);
                    cash += gross - fee_amt;
                    total_fees_thb += fee_amt;
                    switches += 1;
                }
            }

            let mut auto_eq = cash + nav_sum(&units);
            for (code, &w) in &weights {
                let Some(&nav_px) = thb_nav.get(code).and_then(|m| m.get(d)) else {
                    continue;
                };
                let have = units.get(code).copied().unwrap_or(0.0) * nav_px;
                let diff = auto_eq * w - have;
                if diff < -50.0 {
                    let su = (-diff) / nav_px;
                    let gross = su * nav_px;
                    let fee_amt = gross * f_sell(code);
                    *units.entry(code.clone()).or_insert(0.0) -= su;
                    cash += gross - fee_amt;
                    total_fees_thb += fee_amt;
                    switches += 1;
                }
            }

            auto_eq = cash + nav_sum(&units);
            for (code, &w) in &weights {
                let Some(&nav_px) = thb_nav.get(code).and_then(|m| m.get(d)) else {
                    continue;
                };
                let have = units.get(code).copied().unwrap_or(0.0) * nav_px;
                let diff = auto_eq * w - have;
                if diff > 50.0 && cash > 50.0 {
                    let buy_gross = cash.min(diff);
                    let fee_amt = buy_gross * f_buy(code);
                    *units.entry(code.clone()).or_insert(0.0) += (buy_gross - fee_amt) / nav_px;
                    cash -= buy_gross;
                    total_fees_thb += fee_amt;
                    switches += 1;
                }
            }

            cur_eq = cash + nav_sum(&units) + nav_sum(&manual_units);
        }

        let nav = if twr_shares > 0.0 { cur_eq / twr_shares } else { 0.0 };
        peak_nav = peak_nav.max(nav);
        max_dd_pct = max_dd_pct.max((peak_nav - nav) / peak_nav * 100.0);
        eq_series.push((d.clone(), cur_eq, nav, total_invested));
        if d.len() >= 7 {
            monthly_map.insert(
                d[..7].to_string(),
                (collect_held_assets(&units, &manual_units, &cash_fund), nav),
            );
        }
    }

    let first_dt = NaiveDate::parse_from_str(&eval_dates[0], "%Y-%m-%d").unwrap_or(d0);
    let last_dt = NaiveDate::parse_from_str(eval_dates.last().unwrap(), "%Y-%m-%d").unwrap_or(d0);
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

    let mut ivv_u = (capital * (1.0 - buy_fee)) / thb_nav["TLUS500-UH-X"][&eval_dates[0]];
    let mut ivv_last_ym = String::new();
    let raw_curve: Vec<CurvePoint> = eq_series
        .iter()
        .map(|(d, eq, _, inv)| {
            let ym = &d[..7];
            if ym != ivv_last_ym {
                let is_first = ivv_last_ym.is_empty();
                ivv_last_ym = ym.to_string();
                let mut inject = 0.0_f64;
                if !is_first && monthly_dca > 0.0 {
                    inject += monthly_dca;
                }
                if let Some(&extra) = extra_deposits.get(ym) {
                    inject += extra;
                }
                if inject > 0.0 {
                    ivv_u += (inject * (1.0 - buy_fee)) / thb_nav["TLUS500-UH-X"][d];
                }
            }
            CurvePoint {
                label: d.clone(),
                strategy: (*eq * 100.0).round() / 100.0,
                benchmark: (ivv_u * thb_nav["TLUS500-UH-X"][d] * 100.0).round() / 100.0,
                invested: (*inv * 100.0).round() / 100.0,
            }
        })
        .collect();
    let curve = downsample_curve(raw_curve, 180);

    let mut benchmarks = vec![BenchmarkRow {
        name: format!("WealthX Rotation Top-{top_k} ({cash_fund})"),
        final_eq,
        roi_pct,
        cagr_pct,
        max_dd_pct,
        note: i18n(
            "eng.wx.bhNoteFees",
            &[
                ("n", switches.to_string()),
                ("fees", format!("{total_fees_thb:.0}")),
            ],
        ),
    }];
    for (name, key, bf, note) in [
        ("Hold SCBSEMI(A) (SMH)".to_string(), "SCBSEMI(A)", 0.0107, i18n("eng.wx.bhSemi", &[])),
        ("Hold ONE-GOLD-X-UH (GLDM)".to_string(), "ONE-GOLD-X-UH", buy_fee, i18n("eng.wx.bhGold", &[])),
        ("Hold TLUSNDQ-UH-X (QQQM)".to_string(), "TLUSNDQ-UH-X", buy_fee, "Nasdaq-100 Unhedged".to_string()),
        ("Hold TLUS500-UH-X (IVV)".to_string(), "TLUS500-UH-X", buy_fee, "S&P 500 Unhedged".to_string()),
        ("Hold TLWORLD-X (VT)".to_string(), "TLWORLD-X", buy_fee, i18n("eng.wx.bhWorld", &[])),
        ("Hold TLDEFENSE (SHLD*)".to_string(), "TLDEFENSE", 0.005, i18n("eng.wx.bhDefense", &[])),
        ("Hold TLUSHD (SCHD)".to_string(), "TLUSHD", 0.01, i18n("eng.wx.bhHighDiv", &[])),
        ("Hold TUSTREASURY (GOVT)".to_string(), "TUSTREASURY", 0.005, i18n("eng.wx.bhTreasury", &[])),
        ("Hold KT-ENERGY (XLE)".to_string(), "KT-ENERGY", 0.015, i18n("eng.wx.bhEnergy", &[])),
        ("Hold TLUSGOV (SGOV UH)".to_string(), "TLUSGOV", 0.0, i18n("eng.wx.bhUsgov", &[])),
        (i18n("eng.wx.bhMmfName", &[]), "TLMMF-A", 0.0, i18n("eng.wx.bhMmfNote", &[])),
    ] {
        if let Some((fe, r, c, m, st_d)) = eval_thb_bh(
            &thb_nav[key],
            &eval_dates,
            capital,
            bf,
            monthly_dca,
            &extra_deposits,
        ) {
            let full_note = if st_d != eval_dates[0] {
                format!("{note} ({})", i18n("eng.common.since", &[("dt", st_d)]))
            } else {
                note
            };
            benchmarks.push(BenchmarkRow {
                name,
                final_eq: fe,
                roi_pct: r,
                cagr_pct: c,
                max_dd_pct: m,
                note: full_note,
            });
        }
    }

    let last_d = &dates[last_eval_idx];
    let usd_thb = fx_map[last_d];
    let ivv_price = adj_maps["IVV"][last_d];
    let ivv_sma200 = regime_sma[last_eval_idx].unwrap_or(0.0);
    let ivv_bull = ivv_price > ivv_sma200;
    let (live_scores, live_details) = calc_master_scores(&adj_maps, &dates, last_eval_idx);
    let live_weights = select_weights(&live_scores, ivv_bull, top_k, &cash_fund, &allowed_set);

    let mut score_rows: Vec<WealthxScoreRow> = RISK_FUNDS
        .iter()
        .filter_map(|f| {
            let d = live_details.get(f.master)?;
            let avg = *live_scores.get(f.master)?;
            let display_code = if rmf_mode { f.rmf } else { f.code };
            Some(WealthxScoreRow {
                code: display_code.to_string(),
                raw_code: f.code.to_string(),
                master: f.master.to_string(),
                role: f.role.to_string(),
                ret_21d: d[0] * 100.0,
                ret_63d: d[1] * 100.0,
                ret_126d: d[2] * 100.0,
                avg_score: avg * 100.0,
                selected: live_weights.contains_key(f.code),
                enabled: allowed_set.contains(f.code),
            })
        })
        .collect();
    score_rows.sort_by(|a, b| {
        b.avg_score
            .partial_cmp(&a.avg_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let sgov_d = live_details["SGOV"];
    score_rows.push(WealthxScoreRow {
        code: i18n("eng.wx.sgovHurdle", &[]),
        raw_code: "SGOV".to_string(),
        master: "SGOV".to_string(),
        role: i18n("eng.wx.sgovRole", &[]),
        ret_21d: sgov_d[0] * 100.0,
        ret_63d: sgov_d[1] * 100.0,
        ret_126d: sgov_d[2] * 100.0,
        avg_score: live_scores["SGOV"] * 100.0,
        selected: false,
        enabled: true,
    });

    let mut target_allocs: Vec<TargetAllocation> = live_weights
        .iter()
        .map(|(code, &w)| {
            let show_code = if rmf_mode {
                find_fund(code)
                    .map(|f| f.rmf)
                    .unwrap_or(if code == "TLMMF-A" { "TLMMRMF" } else { code })
            } else {
                code.as_str()
            };
            let note = if code == "TLMMF-A" {
                i18n("eng.wx.noteMmf", &[])
            } else if code == "TLUSGOV" {
                i18n("eng.wx.noteUsgov", &[])
            } else if code == "ONE-GOLD-X-UH" {
                i18n("eng.wx.noteOneam", &[])
            } else if code == "SCBSEMI(A)" {
                i18n("eng.wx.noteScbam", &[])
            } else if code == "TUSTREASURY" {
                i18n("eng.wx.noteTisco", &[])
            } else if code == "KT-ENERGY" {
                i18n("eng.wx.noteKtam", &[])
            } else {
                i18n("eng.wx.noteSwitch", &[])
            };
            TargetAllocation {
                code: show_code.to_string(),
                pct: w * 100.0,
                amount: capital * w,
                qty: None,
                note,
            }
        })
        .collect();
    target_allocs.sort_by(|a, b| b.pct.partial_cmp(&a.pct).unwrap_or(std::cmp::Ordering::Equal));

    let action_summary = target_allocs
        .iter()
        .map(|t| {
            i18n(
                "eng.wx.actionItem",
                &[
                    ("code", t.code.clone()),
                    ("pct", format!("{:.0}", t.pct)),
                    ("amt", format!("{:.0}", t.amount)),
                ],
            )
        })
        .collect::<Vec<_>>()
        .join(" + ");

    let regime_text = if ivv_bull {
        i18n("eng.wx.regimeBull", &[("k", top_k.to_string())])
    } else {
        i18n("eng.wx.regimeBear", &[("cash", cash_fund.clone())])
    };

    Ok(WealthxResponse {
        strategy_name: format!("WealthX + Wartime UH Top-{top_k} ({cash_fund})"),
        capital_thb: capital,
        total_invested,
        net_profit,
        contrib_count,
        monthly_dca,
        active_assets,
        top_k,
        cash_fund,
        rmf_mode,
        start_date: eval_dates[0].clone(),
        end_date: eval_dates.last().unwrap().clone(),
        available_start_ym,
        available_end_ym,
        days,
        final_equity_thb: final_eq,
        roi_pct,
        cagr_pct,
        max_dd_pct,
        switches,
        total_fees_thb,
        benchmarks,
        yearly,
        curve,
        capital_calc: calc_capital_plan(cagr_pct, target_daily),
        last_updated: last_d.clone(),
        usd_thb,
        ivv_price,
        ivv_sma200,
        ivv_bull,
        regime_text,
        action_summary,
        scores: score_rows,
        targets: target_allocs,
        monthly_switches: finalize_monthly_switches(monthly_map),
    })
}
