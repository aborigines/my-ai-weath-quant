use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CryptoBar {
    pub symbol: String,
    pub ts_ms: i64,
    pub dt_utc: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DailyBar {
    pub symbol: String,
    pub date_utc: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub adj_close: f64,
    pub volume: f64,
}

pub fn parse_crypto_csv(csv_text: &str) -> Vec<CryptoBar> {
    let mut out = Vec::new();
    for line in csv_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("symbol,") {
            continue;
        }
        let cols: Vec<&str> = trimmed.split(',').collect();
        if cols.len() < 8 {
            continue;
        }
        let Ok(ts_ms) = cols[1].parse::<i64>() else {
            continue;
        };
        let Ok(open) = cols[3].parse::<f64>() else {
            continue;
        };
        let Ok(high) = cols[4].parse::<f64>() else {
            continue;
        };
        let Ok(low) = cols[5].parse::<f64>() else {
            continue;
        };
        let Ok(close) = cols[6].parse::<f64>() else {
            continue;
        };
        let Ok(volume) = cols[7].parse::<f64>() else {
            continue;
        };
        out.push(CryptoBar {
            symbol: cols[0].to_string(),
            ts_ms,
            dt_utc: cols[2].to_string(),
            open,
            high,
            low,
            close,
            volume,
        });
    }
    out
}

pub fn parse_daily_csv(csv_text: &str) -> Vec<DailyBar> {
    let mut out = Vec::new();
    for line in csv_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("symbol,") {
            continue;
        }
        let cols: Vec<&str> = trimmed.split(',').collect();
        if cols.len() < 8 {
            continue;
        }
        let Ok(open) = cols[2].parse::<f64>() else {
            continue;
        };
        let Ok(high) = cols[3].parse::<f64>() else {
            continue;
        };
        let Ok(low) = cols[4].parse::<f64>() else {
            continue;
        };
        let Ok(close) = cols[5].parse::<f64>() else {
            continue;
        };
        let Ok(adj_close) = cols[6].parse::<f64>() else {
            continue;
        };
        let Ok(volume) = cols[7].parse::<f64>() else {
            continue;
        };
        out.push(DailyBar {
            symbol: cols[0].to_string(),
            date_utc: cols[1].to_string(),
            open,
            high,
            low,
            close,
            adj_close,
            volume,
        });
    }
    out
}

#[derive(Clone, Debug, Serialize)]
pub struct YearlyRow {
    pub year: i32,
    pub start_eq: f64,
    pub end_eq: f64,
    pub ret_pct: f64,
    pub max_dd_pct: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct CurvePoint {
    pub label: String,
    pub strategy: f64,
    pub benchmark: f64,
    pub invested: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct BenchmarkRow {
    pub name: String,
    pub final_eq: f64,
    pub roi_pct: f64,
    pub cagr_pct: f64,
    pub max_dd_pct: f64,
    pub note: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct TargetAllocation {
    pub code: String,
    pub pct: f64,
    pub amount: f64,
    pub qty: Option<f64>,
    pub note: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct MonthlySwitchRow {
    pub ym: String,
    pub holdings: Vec<String>,
    pub changed: bool,
    pub month_ret_pct: f64,
}

pub fn compute_ema(closes: &[f64], period: usize) -> Vec<Option<f64>> {
    let n = closes.len();
    let mut ema = vec![None; n];
    if n < period || period == 0 {
        return ema;
    }
    let k = 2.0 / (period as f64 + 1.0);
    let init = closes[..period].iter().sum::<f64>() / period as f64;
    ema[period - 1] = Some(init);
    for i in period..n {
        let prev = ema[i - 1].unwrap_or(init);
        ema[i] = Some(closes[i] * k + prev * (1.0 - k));
    }
    ema
}

pub fn compute_sma(values: &[f64], period: usize) -> Vec<Option<f64>> {
    let n = values.len();
    let mut sma = vec![None; n];
    if n < period || period == 0 {
        return sma;
    }
    let mut running: f64 = values[..period].iter().sum();
    sma[period - 1] = Some(running / period as f64);
    for i in period..n {
        running += values[i] - values[i - period];
        sma[i] = Some(running / period as f64);
    }
    sma
}

pub fn calc_cagr(final_eq: f64, capital: f64, days: f64) -> f64 {
    if capital <= 0.0 || final_eq <= 0.0 || days <= 0.0 {
        return -100.0;
    }
    ((final_eq / capital).powf(365.25 / days) - 1.0) * 100.0
}

pub fn normalize_ym(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.len() != 7 || s.as_bytes()[4] != b'-' {
        return None;
    }
    if !s[..4].chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let m: u32 = s[5..7].parse().ok()?;
    if !(1..=12).contains(&m) {
        return None;
    }
    Some(s.to_string())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DepositAction {
    Auto,
    BuyAsset,
    SwitchTo,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DepositEvent {
    pub ym: String,
    pub amount: f64,
    pub action: DepositAction,
    pub asset: Option<String>,
}

pub fn parse_deposit_events(raw: Option<&str>) -> BTreeMap<String, Vec<DepositEvent>> {
    let mut map: BTreeMap<String, Vec<DepositEvent>> = BTreeMap::new();
    let Some(text) = raw else {
        return map;
    };
    for part in text.split([',', ';']) {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cols: Vec<&str> = trimmed.split(':').collect();
        if cols.len() < 2 {
            continue;
        }
        let Some(ym) = normalize_ym(Some(cols[0])) else {
            continue;
        };
        let Ok(amt) = cols[1].trim().parse::<f64>() else {
            continue;
        };
        if !amt.is_finite() || amt < 0.0 {
            continue;
        }
        let mode_raw = cols.get(2).map(|s| s.trim().to_ascii_lowercase()).unwrap_or_else(|| "auto".to_string());
        let asset_raw = cols
            .get(3)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());

        let (action, asset) = match mode_raw.as_str() {
            "buy" => {
                if amt <= 0.0 || asset_raw.is_none() {
                    continue;
                }
                (DepositAction::BuyAsset, asset_raw)
            }
            "switch" => {
                if asset_raw.is_none() {
                    continue;
                }
                (DepositAction::SwitchTo, asset_raw)
            }
            _ => {
                if amt <= 0.0 {
                    continue;
                }
                (DepositAction::Auto, None)
            }
        };

        map.entry(ym.clone()).or_default().push(DepositEvent {
            ym,
            amount: amt,
            action,
            asset,
        });
    }
    map
}

pub fn sum_deposit_cash(events: &BTreeMap<String, Vec<DepositEvent>>) -> BTreeMap<String, f64> {
    let mut sums = BTreeMap::new();
    for (ym, list) in events {
        let tot: f64 = list.iter().filter(|e| e.amount > 0.0).map(|e| e.amount).sum();
        if tot > 0.0 {
            sums.insert(ym.clone(), tot);
        }
    }
    sums
}

/// Per-month DCA override schedule (`YYYY-MM:amount`, `,` or `;` separated),
/// same CSV style as `deposits`. Amounts are native market currency.
/// Malformed keys, non-finite values and negatives are ignored; `0` is kept as
/// an explicit "no contribution this month".
pub fn parse_dca_plan(raw: Option<&str>) -> BTreeMap<String, f64> {
    let mut plan = BTreeMap::new();
    let Some(text) = raw else {
        return plan;
    };
    for part in text.split([',', ';']) {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((key, value)) = trimmed.split_once(':') else {
            continue;
        };
        let Some(ym) = normalize_ym(Some(key)) else {
            continue;
        };
        let Ok(amount) = value.trim().parse::<f64>() else {
            continue;
        };
        if !amount.is_finite() || amount < 0.0 {
            continue;
        }
        plan.insert(ym, amount);
    }
    plan
}

/// Cash contributed by the monthly DCA on month `ym`.
///
/// A `dca_plan` entry always wins (even `0`, which suppresses the contribution);
/// otherwise the flat `monthly_dca` applies, except in the anchor month
/// (`is_first`), which stays `0.0` as before. Extra `deposits` are additive on
/// top of this amount at every call site, anchor month included.
pub fn effective_dca(plan: &BTreeMap<String, f64>, ym: &str, monthly_dca: f64, is_first: bool) -> f64 {
    if let Some(amount) = plan.get(ym) {
        return (*amount).max(0.0);
    }
    if is_first {
        0.0
    } else {
        monthly_dca.max(0.0)
    }
}

pub fn parse_asset_filter(raw: Option<&str>, allowed_universe: &[&str]) -> Vec<String> {
    let all = || -> Vec<String> { allowed_universe.iter().map(|s| (*s).to_string()).collect() };
    let Some(text) = raw else {
        return all();
    };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return all();
    }
    let mut selected = Vec::new();
    for token in trimmed.split([',', ';']) {
        let tok = token.trim();
        if tok.is_empty() {
            continue;
        }
        if let Some(&canonical) = allowed_universe
            .iter()
            .find(|&&u| u.eq_ignore_ascii_case(tok))
        {
            if !selected.iter().any(|s: &String| s == canonical) {
                selected.push(canonical.to_string());
            }
        }
    }
    if selected.is_empty() {
        all()
    } else {
        selected
    }
}

pub fn calc_yearly_rows(series: &[(i32, f64)], initial_capital: f64) -> Vec<YearlyRow> {
    let base = if initial_capital > 0.0 {
        initial_capital
    } else {
        1.0
    };
    let cf_series: Vec<(i32, f64, f64)> = series
        .iter()
        .map(|&(yr, eq)| (yr, eq, eq / base))
        .collect();
    calc_yearly_rows_cf(&cf_series, initial_capital)
}

pub fn calc_yearly_rows_cf(series: &[(i32, f64, f64)], initial_capital: f64) -> Vec<YearlyRow> {
    let mut by_year: BTreeMap<i32, Vec<(f64, f64)>> = BTreeMap::new();
    for &(yr, eq, nav) in series {
        by_year.entry(yr).or_default().push((eq, nav));
    }
    let mut out = Vec::new();
    let mut prev_end_eq = initial_capital;
    let mut prev_end_nav = 1.0_f64;
    for (yr, vals) in by_year {
        let start_eq = prev_end_eq;
        let &(end_eq, end_nav) = vals.last().unwrap_or(&(start_eq, prev_end_nav));
        let ret_pct = if prev_end_nav > 0.0 {
            (end_nav / prev_end_nav - 1.0) * 100.0
        } else {
            0.0
        };
        let mut peak_nav = prev_end_nav;
        let mut dd = 0.0_f64;
        for &(_, nav) in &vals {
            peak_nav = peak_nav.max(nav);
            if peak_nav > 0.0 {
                dd = dd.max((peak_nav - nav) / peak_nav * 100.0);
            }
        }
        out.push(YearlyRow {
            year: yr,
            start_eq,
            end_eq,
            ret_pct,
            max_dd_pct: dd,
        });
        prev_end_eq = end_eq;
        prev_end_nav = end_nav;
    }
    out
}

pub fn downsample_curve(points: Vec<CurvePoint>, max_points: usize) -> Vec<CurvePoint> {
    let n = points.len();
    if n <= max_points || max_points < 2 {
        return points;
    }
    let mut out = Vec::with_capacity(max_points);
    for i in 0..max_points {
        let idx = (i * (n - 1)) / (max_points - 1);
        out.push(points[idx].clone());
    }
    out
}

pub fn i18n(key: &str, params: &[(&str, String)]) -> String {
    if params.is_empty() {
        return format!("[[@@{key}]]");
    }
    let mut out = format!("[[@@{key}");
    for (k, v) in params {
        let safe = v.replace('|', "/").replace("]]", ")");
        out.push('|');
        out.push_str(k);
        out.push('=');
        out.push_str(&safe);
    }
    out.push_str("]]");
    out
}

pub fn build_daily_rebal_dates(
    eval_dates: &[String],
    rebal_days: Option<usize>,
) -> std::collections::HashMap<String, ()> {
    let mut rebal_dates = std::collections::HashMap::new();
    match rebal_days {
        None | Some(30) => {
            let mut prev_ym = String::new();
            for d in eval_dates {
                let ym = &d[..7];
                if ym != prev_ym {
                    rebal_dates.insert(d.clone(), ());
                    prev_ym = ym.to_string();
                }
            }
        }
        Some(raw_days) => {
            let step = raw_days.clamp(1, 365) as i64;
            let mut last_dt: Option<chrono::NaiveDate> = None;
            for d in eval_dates {
                let Ok(cur) = chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d") else {
                    continue;
                };
                let hit = match last_dt {
                    None => true,
                    Some(prev) => (cur - prev).num_days() >= step,
                };
                if hit {
                    rebal_dates.insert(d.clone(), ());
                    last_dt = Some(cur);
                }
            }
        }
    }
    rebal_dates
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum TriggerMode {
    Calendar,
    Signal,
}

pub fn parse_trigger_mode(raw: Option<&str>) -> TriggerMode {
    match raw.map(str::trim).unwrap_or("") {
        "signal" => TriggerMode::Signal,
        _ => TriggerMode::Calendar,
    }
}

pub fn should_signal_switch_map(
    current_held: &std::collections::HashSet<String>,
    desired_targets: &std::collections::HashMap<String, f64>,
    eligible_scores: &std::collections::HashMap<String, f64>,
    cash_codes: &[&str],
    buffer: f64,
) -> bool {
    let cur_risk: std::collections::HashSet<&str> = current_held
        .iter()
        .map(String::as_str)
        .filter(|s| !cash_codes.contains(s))
        .collect();
    let des_risk: std::collections::HashSet<&str> = desired_targets
        .iter()
        .filter(|(s, &w)| w > 1e-6 && !cash_codes.contains(&s.as_str()))
        .map(|(s, _)| s.as_str())
        .collect();

    if cur_risk == des_risk {
        return false;
    }
    if des_risk.is_empty() || cur_risk.is_empty() {
        return true;
    }

    let dropped: Vec<&str> = cur_risk.difference(&des_risk).copied().collect();
    if dropped.is_empty() {
        return true;
    }

    let mut min_dropped = f64::INFINITY;
    for h in &dropped {
        let Some(&sc) = eligible_scores.get(*h) else {
            return true;
        };
        if sc <= 0.0 {
            return true;
        }
        if sc < min_dropped {
            min_dropped = sc;
        }
    }

    let challengers: Vec<&str> = des_risk.difference(&cur_risk).copied().collect();
    if challengers.is_empty() {
        return true;
    }
    let max_challenger = challengers
        .iter()
        .filter_map(|c| eligible_scores.get(*c).copied())
        .fold(f64::NEG_INFINITY, f64::max);

    max_challenger >= min_dropped + buffer
}

pub fn collect_held_assets(
    a: &std::collections::HashMap<String, f64>,
    b: &std::collections::HashMap<String, f64>,
    fallback: &str,
) -> Vec<String> {
    let mut set = std::collections::BTreeSet::new();
    for (k, &q) in a.iter().chain(b.iter()) {
        if q > 1e-9 {
            set.insert(k.clone());
        }
    }
    if set.is_empty() {
        vec![fallback.to_string()]
    } else {
        set.into_iter().collect()
    }
}

pub fn finalize_monthly_switches(
    monthly_map: BTreeMap<String, (Vec<String>, f64)>,
) -> Vec<MonthlySwitchRow> {
    let mut out = Vec::with_capacity(monthly_map.len());
    let mut prev_holdings: Option<Vec<String>> = None;
    let mut prev_nav = 1.0_f64;
    for (ym, (holdings, nav)) in monthly_map {
        let changed = prev_holdings
            .as_ref()
            .map(|p| p != &holdings)
            .unwrap_or(true);
        let month_ret_pct = if prev_nav > 0.0 {
            ((nav / prev_nav - 1.0) * 10000.0).round() / 100.0
        } else {
            0.0
        };
        prev_holdings = Some(holdings.clone());
        prev_nav = nav;
        out.push(MonthlySwitchRow {
            ym,
            holdings,
            changed,
            month_ret_pct,
        });
    }
    out
}

#[derive(Clone, Debug, Serialize)]
pub struct ScoreRow {
    pub code: String,
    pub raw_code: String,
    pub master: String,
    pub role: String,
    pub price: f64,
    pub returns_pct: Vec<f64>,
    pub avg_score: f64,
    pub selected: bool,
    pub enabled: bool,
}

/// Unified spot-only response shared by daily markets and 4H crypto.
#[derive(Clone, Debug, Serialize)]
pub struct EngineResponse {
    pub schema_version: u32,
    pub market_id: String,
    pub strategy_name: String,
    pub currency: String,
    pub capital: f64,
    pub total_invested: f64,
    pub net_profit: f64,
    pub contrib_count: usize,
    pub monthly_dca: f64,
    pub active_assets: Vec<String>,
    pub top_k: usize,
    pub rebal_days: usize,
    pub cash_fund: String,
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
    pub total_fees: f64,
    pub benchmarks: Vec<BenchmarkRow>,
    pub yearly: Vec<YearlyRow>,
    pub curve: Vec<CurvePoint>,
    pub last_updated: String,
    pub regime_symbol: String,
    pub regime_price: f64,
    pub regime_ma: f64,
    pub regime_bull: bool,
    pub regime_text: String,
    pub action_summary: String,
    pub scores: Vec<ScoreRow>,
    pub targets: Vec<TargetAllocation>,
    pub monthly_switches: Vec<MonthlySwitchRow>,
}

pub fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

#[cfg(test)]
mod dca_plan_tests {
    use super::{effective_dca, parse_dca_plan};

    #[test]
    fn parse_dca_plan_keeps_valid_months_and_zero() {
        let plan = parse_dca_plan(Some("2024-01:1000; 2024-02:0, 2024-03:250.5"));
        assert_eq!(plan.get("2024-01").copied(), Some(1000.0));
        assert_eq!(plan.get("2024-02").copied(), Some(0.0));
        assert_eq!(plan.get("2024-03").copied(), Some(250.5));
        assert_eq!(plan.len(), 3);
    }

    #[test]
    fn parse_dca_plan_ignores_malformed_negative_and_non_finite_entries() {
        let plan = parse_dca_plan(Some(
            "2024-01:abc,2024-13:100,2024-1:100,no-month:5,2024-02:-100,2024-03:NaN,2024-04:inf,:50,2024-05",
        ));
        assert!(plan.is_empty(), "unexpected entries: {plan:?}");
        assert!(parse_dca_plan(None).is_empty());
        assert!(parse_dca_plan(Some("   ")).is_empty());
    }

    #[test]
    fn effective_dca_prefers_the_plan_then_falls_back_to_monthly() {
        let plan = parse_dca_plan(Some("2024-01:1000,2024-02:0"));
        // Plan hit, including an explicit `0` ("no contribution this month").
        assert_eq!(effective_dca(&plan, "2024-01", 100.0, false), 1000.0);
        assert_eq!(effective_dca(&plan, "2024-02", 100.0, false), 0.0);
        // Fallback: the flat monthly amount, but never in the anchor month.
        assert_eq!(effective_dca(&plan, "2024-03", 100.0, false), 100.0);
        assert_eq!(effective_dca(&plan, "2024-03", 100.0, true), 0.0);
        // ...unless the plan names the anchor month.
        assert_eq!(effective_dca(&plan, "2024-01", 0.0, true), 1000.0);
        assert_eq!(effective_dca(&plan, "2024-02", 0.0, true), 0.0);
    }
}
