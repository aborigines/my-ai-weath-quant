use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::NaiveDate;
use serde::Deserialize;

use crate::common::{
    build_daily_rebal_dates, calc_cagr, calc_yearly_rows_cf,
    collect_held_assets, compute_ema, compute_sma, downsample_curve,
    effective_dca, finalize_monthly_switches, finite_or, i18n, normalize_ym,
    parse_dca_plan, parse_deposit_events, parse_trigger_mode,
    should_signal_switch_map, sum_deposit_cash,
    BenchmarkRow, CurvePoint, DailyBar, DepositAction, EngineResponse,
    ScoreRow, TargetAllocation, TriggerMode,
};
use crate::config::{AssetConfig, CashOptionConfig, DailyMarketConfig};

pub type DailyResponse = EngineResponse;
type PriceMap = HashMap<String, f64>;
type PriceMaps = HashMap<String, PriceMap>;

#[derive(Debug, Deserialize)]
pub struct DailyQuery {
    pub capital: Option<f64>,
    pub top_k: Option<usize>,
    pub buy_fee: Option<f64>,
    pub sell_fee: Option<f64>,
    pub mgmt_fee_yr: Option<f64>,
    pub cash_fund: Option<String>,
    pub start_date: Option<String>,
    pub start_ym: Option<String>,
    pub end_ym: Option<String>,
    pub monthly_dca: Option<f64>,
    pub dca_plan: Option<String>,
    pub deposits: Option<String>,
    pub assets: Option<String>,
    pub trigger_mode: Option<String>,
    pub signal_buffer_pct: Option<f64>,
    pub rebal_days: Option<usize>,
}

#[derive(Debug)]
struct BuyHoldMetrics {
    final_eq: f64,
    roi_pct: f64,
    cagr_pct: f64,
    max_dd_pct: f64,
    start_date: String,
}

fn nonnegative(value: Option<f64>, fallback: f64) -> f64 {
    value.filter(|v| v.is_finite()).unwrap_or(fallback).max(0.0)
}

/// FX multiplier applied to a fetched price series. A series already
/// denominated in the market currency (`price_currency`, e.g. the official
/// THB NAV of a Talis fund) must not be converted a second time.
fn series_fx(price_currency: Option<&str>, market_currency: &str, fx: f64) -> f64 {
    match price_currency {
        Some(currency) if currency.trim().eq_ignore_ascii_case(market_currency.trim()) => 1.0,
        _ => fx,
    }
}

fn active_asset_codes(cfg: &DailyMarketConfig, raw: Option<&str>) -> Vec<String> {
    let all: Vec<String> = cfg.assets.iter().map(|asset| asset.id.clone()).collect();
    let Some(text) = raw.map(str::trim).filter(|text| !text.is_empty()) else {
        return all;
    };
    let mut selected = Vec::new();
    for token in text.split([',', ';']) {
        let Some(code) = cfg.canonical_code(token) else {
            continue;
        };
        if cfg.asset(&code).is_some() && !selected.contains(&code) {
            selected.push(code);
        }
    }
    if selected.is_empty() {
        all
    } else {
        selected
    }
}

/// Sorted, price-only view of a scoring symbol's fetched series, built once per
/// engine run so score lookups are cheap and calendar-agnostic.
struct AsOfSeries {
    dates: Vec<String>,
    prices: Vec<f64>,
}

type AsOfMaps = HashMap<String, AsOfSeries>;

/// Staleness guard for as-of score lookups, counted in engine (`dates`) days.
/// Talis NAVs follow the Thai calendar while the engine timeline is the US
/// trading calendar, so a fund legitimately has no bar on Thai holidays. We
/// therefore score from the latest bar on or before the target date instead of
/// demanding an exact bar, but reject a series that has gone quiet for more than
/// this many evaluation days (dead/closed symbol) rather than scoring it forever.
const SCORE_STALE_EVAL_DATES: usize = 10;

/// Collect the score symbols (every `asset.data_symbol` plus the hurdle) from the
/// same `master_maps` the scoring itself uses.
fn build_asof_maps(cfg: &DailyMarketConfig, maps: &PriceMaps) -> AsOfMaps {
    let mut symbols: Vec<&str> = cfg.assets.iter().map(|asset| asset.data_symbol.as_str()).collect();
    if let Some(hurdle) = &cfg.hurdle_symbol {
        symbols.push(hurdle);
    }
    symbols.sort_unstable();
    symbols.dedup();

    symbols
        .into_iter()
        .filter_map(|symbol| {
            let map = maps.get(symbol)?;
            let mut rows: Vec<(String, f64)> = map
                .iter()
                .filter(|(_, price)| price.is_finite() && **price > 0.0)
                .map(|(date, price)| (date.clone(), *price))
                .collect();
            if rows.is_empty() {
                return None;
            }
            rows.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            Some((
                symbol.to_string(),
                AsOfSeries {
                    dates: rows.iter().map(|(date, _)| date.clone()).collect(),
                    prices: rows.iter().map(|(_, price)| *price).collect(),
                },
            ))
        })
        .collect()
}

/// Price of `symbol` as of `date`: the latest bar dated on or before it.
/// A bar exactly on `date` behaves exactly like an exact-map lookup; an older bar
/// is only accepted while at most `SCORE_STALE_EVAL_DATES` engine dates lie
/// strictly between that bar and `date`. No bar at or before `date` (pre-inception)
/// yields nothing, so there is never any look-ahead.
fn asof_price(asof: &AsOfMaps, dates: &[String], symbol: &str, date: &str) -> Option<f64> {
    let series = asof.get(symbol)?;
    let position = series.dates.partition_point(|candidate| candidate.as_str() <= date);
    if position == 0 {
        return None;
    }
    let bar_index = position - 1;
    let bar_date = series.dates[bar_index].as_str();
    if bar_date != date {
        let from = dates.partition_point(|candidate| candidate.as_str() <= bar_date);
        let to = dates.partition_point(|candidate| candidate.as_str() < date);
        if to.saturating_sub(from) > SCORE_STALE_EVAL_DATES {
            return None;
        }
    }
    Some(series.prices[bar_index])
}

fn calc_scores(
    cfg: &DailyMarketConfig,
    asof: &AsOfMaps,
    dates: &[String],
    idx: usize,
) -> (HashMap<String, f64>, HashMap<String, Vec<f64>>) {
    let mut symbols: Vec<&str> = cfg.assets.iter().map(|asset| asset.data_symbol.as_str()).collect();
    if let Some(hurdle) = &cfg.hurdle_symbol {
        symbols.push(hurdle);
    }
    symbols.sort_unstable();
    symbols.dedup();

    let mut scores = HashMap::new();
    let mut details = HashMap::new();
    let d_now = &dates[idx];
    for symbol in symbols {
        // As-of (forward-filled) prices for the current date and every lookback
        // date: see `asof_price` for the exact-bar / 10-evaluation-date rule.
        let Some(p_now) = asof_price(asof, dates, symbol, d_now) else {
            continue;
        };
        let mut returns = Vec::with_capacity(cfg.lookbacks_days.len());
        let mut valid = true;
        for &lookback in &cfg.lookbacks_days {
            if lookback == 0 || idx < lookback {
                valid = false;
                break;
            }
            let Some(p_prev) = asof_price(asof, dates, symbol, &dates[idx - lookback]) else {
                valid = false;
                break;
            };
            returns.push(p_now / p_prev - 1.0);
        }
        if valid && !returns.is_empty() && returns.iter().all(|value| value.is_finite()) {
            scores.insert(symbol.to_string(), returns.iter().sum::<f64>() / returns.len() as f64);
            details.insert(symbol.to_string(), returns);
        }
    }
    (scores, details)
}

fn select_weights(
    cfg: &DailyMarketConfig,
    scores: &HashMap<String, f64>,
    bull: bool,
    top_k: usize,
    allowed: &HashSet<&str>,
    cash_fund: &str,
) -> HashMap<String, f64> {
    let hurdle = cfg
        .hurdle_symbol
        .as_ref()
        .and_then(|symbol| scores.get(symbol))
        .copied()
        .unwrap_or(0.0);
    let mut candidates: Vec<(&str, f64)> = cfg
        .assets
        .iter()
        .filter_map(|asset| {
            if !allowed.contains(asset.id.as_str()) {
                return None;
            }
            let score = *scores.get(&asset.data_symbol)?;
            if score > hurdle && score > 0.0 && (bull || asset.defensive) {
                Some((asset.id.as_str(), score))
            } else {
                None
            }
        })
        .collect();
    candidates.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let mut weights = HashMap::new();
    let slot_weight = 1.0 / top_k.max(1) as f64;
    for (code, _) in candidates.into_iter().take(top_k) {
        weights.insert(code.to_string(), slot_weight);
    }
    let remainder = 1.0 - weights.values().sum::<f64>();
    if remainder > 1e-9 || weights.is_empty() {
        weights.insert(cash_fund.to_string(), remainder.max(0.0));
    }
    weights
}

fn eval_buy_hold(
    nav_map: &PriceMap,
    eval_dates: &[String],
    capital: f64,
    buy_fee: f64,
    monthly_dca: f64,
    dca_plan: &BTreeMap<String, f64>,
    extra_deposits: &BTreeMap<String, f64>,
) -> Option<BuyHoldMetrics> {
    let dates: Vec<&String> = eval_dates.iter().filter(|date| nav_map.contains_key(*date)).collect();
    if dates.len() < 2 {
        return None;
    }
    let first = dates[0];
    let first_price = *nav_map.get(first)?;
    if !first_price.is_finite() || first_price <= 0.0 {
        return None;
    }
    let mut units = capital * (1.0 - buy_fee) / first_price;
    let mut invested = capital;
    let mut twr_shares = capital;
    let mut peak_nav = 1.0_f64;
    let mut max_dd = 0.0_f64;
    let mut final_eq = capital;
    let mut final_nav = 1.0_f64;
    let mut last_ym = String::new();

    for &date in &dates {
        let price = *nav_map.get(date)?;
        let ym = &date[..7];
        if ym != last_ym {
            let is_first = last_ym.is_empty();
            last_ym = ym.to_string();
            let mut injection = effective_dca(dca_plan, ym, monthly_dca, is_first);
            injection += extra_deposits.get(ym).copied().unwrap_or(0.0);
            if injection > 0.0 {
                let value_before = units * price;
                let nav_before = if twr_shares > 0.0 {
                    value_before / twr_shares
                } else {
                    1.0
                };
                twr_shares += injection / nav_before.max(1e-9);
                invested += injection;
                units += injection * (1.0 - buy_fee) / price;
            }
        }
        let equity = units * price;
        let nav = if twr_shares > 0.0 {
            equity / twr_shares
        } else {
            1.0
        };
        peak_nav = peak_nav.max(nav);
        if peak_nav > 0.0 {
            max_dd = max_dd.max((peak_nav - nav) / peak_nav * 100.0);
        }
        final_eq = equity;
        final_nav = nav;
    }
    let first_dt = NaiveDate::parse_from_str(first, "%Y-%m-%d").ok()?;
    let last_dt = NaiveDate::parse_from_str(dates.last().unwrap(), "%Y-%m-%d").ok()?;
    let days = (last_dt - first_dt).num_days().max(1) as f64;
    Some(BuyHoldMetrics {
        final_eq,
        roi_pct: (final_eq - invested) / invested.max(1e-9) * 100.0,
        cagr_pct: calc_cagr(final_nav, 1.0, days),
        max_dd_pct: max_dd,
        start_date: first.clone(),
    })
}

fn asset_buy_fee(asset: Option<&AssetConfig>, default_fee: f64) -> f64 {
    asset
        .and_then(|asset| asset.buy_fee)
        .filter(|fee| fee.is_finite())
        .unwrap_or(default_fee)
        .max(0.0)
}

fn asset_sell_fee(asset: Option<&AssetConfig>, default_fee: f64) -> f64 {
    asset
        .and_then(|asset| asset.sell_fee)
        .filter(|fee| fee.is_finite())
        .unwrap_or(default_fee)
        .max(0.0)
}

fn cash_note(cash: &CashOptionConfig) -> String {
    i18n(&cash.note_key, &[])
}

fn asset_note(asset: &AssetConfig) -> String {
    asset
        .note_key
        .as_deref()
        .map(|key| i18n(key, &[]))
        .unwrap_or_else(|| i18n("eng.daily.noteSpot", &[]))
}

pub fn run_daily_bars(
    bars: Vec<DailyBar>,
    cfg: &DailyMarketConfig,
    query: &DailyQuery,
) -> Result<DailyResponse, String> {
    if cfg.assets.is_empty() || cfg.cash_options.is_empty() || cfg.core_alignment_symbols.is_empty() {
        return Err(i18n("eng.daily.errConfig", &[("market", cfg.id.clone())]));
    }
    if cfg.lookbacks_days.is_empty() || cfg.lookbacks_days.iter().any(|days| *days == 0) {
        return Err(i18n("eng.daily.errLookbacks", &[("market", cfg.id.clone())]));
    }

    let th_fund_defaults = cfg.currency == "THB";
    let capital = nonnegative(query.capital, cfg.default_capital)
        .max(if th_fund_defaults { 100.0 } else { 10.0 });
    let default_buy = if th_fund_defaults { 0.001 } else { 0.0005 };
    let default_sell = if th_fund_defaults { 0.003 } else { 0.0005 };
    let default_mgmt = if th_fund_defaults { 0.001 } else { 0.0 };
    let buy_fee = nonnegative(query.buy_fee, default_buy);
    let sell_fee = nonnegative(query.sell_fee, default_sell);
    let mgmt_fee_yr = nonnegative(query.mgmt_fee_yr, default_mgmt);
    let active_assets = active_asset_codes(cfg, query.assets.as_deref());
    if active_assets.is_empty() {
        return Err(i18n("eng.daily.errNoAssets", &[]));
    }
    let allowed: HashSet<&str> = active_assets.iter().map(String::as_str).collect();
    let top_k = query
        .top_k
        .unwrap_or(cfg.default_top_k)
        .clamp(1, active_assets.len());
    let rebal_days = query.rebal_days.unwrap_or(cfg.default_rebal_days).clamp(1, 365);
    let cash_fund = query
        .cash_fund
        .as_deref()
        .and_then(|raw| {
            if raw.trim().eq_ignore_ascii_case("CASH") {
                cfg.cash_options
                    .iter()
                    .find(|cash| cash.data_symbol.is_none() && cash.fixed_yield_yr.unwrap_or(0.0) == 0.0)
                    .map(|cash| cash.id.clone())
            } else {
                cfg.canonical_code(raw).filter(|code| cfg.cash_option(code).is_some())
            }
        })
        .unwrap_or_else(|| cfg.cash_options[0].id.clone());
    let start_ym = normalize_ym(query.start_ym.as_deref());
    let end_ym = normalize_ym(query.end_ym.as_deref());
    let start_date = start_ym
        .as_ref()
        .map(|ym| format!("{ym}-01"))
        .or_else(|| query.start_date.clone())
        .unwrap_or_else(|| "2022-01-01".to_string());
    let end_date_limit = end_ym.as_ref().map(|ym| format!("{ym}-31"));
    let monthly_dca = nonnegative(query.monthly_dca, 0.0);
    let dca_plan = parse_dca_plan(query.dca_plan.as_deref());
    let deposit_events = parse_deposit_events(query.deposits.as_deref());
    let extra_deposits = sum_deposit_cash(&deposit_events);
    let trigger_mode = parse_trigger_mode(
        query
            .trigger_mode
            .as_deref()
            .or(Some(cfg.default_trigger_mode.as_str())),
    );
    let signal_buffer = nonnegative(
        query.signal_buffer_pct,
        cfg.default_signal_buffer_pct,
    )
    .clamp(0.0, 25.0)
        / 100.0;

    let mut required: HashSet<String> = cfg.core_alignment_symbols.iter().cloned().collect();
    required.insert(cfg.regime.symbol.clone());
    if let Some(hurdle) = &cfg.hurdle_symbol {
        required.insert(hurdle.clone());
    }
    if let Some(fx) = &cfg.fx_symbol {
        required.insert(fx.clone());
    }
    for asset in &cfg.assets {
        required.insert(asset.data_symbol.clone());
    }
    for cash in &cfg.cash_options {
        if let Some(symbol) = &cash.data_symbol {
            required.insert(symbol.clone());
        }
    }

    let mut master_maps: PriceMaps = required
        .iter()
        .map(|symbol| (symbol.clone(), HashMap::new()))
        .collect();
    let mut close_maps: PriceMaps = master_maps.clone();
    let core: HashSet<&str> = cfg.core_alignment_symbols.iter().map(String::as_str).collect();
    let mut core_counts: BTreeMap<String, usize> = BTreeMap::new();
    for bar in bars {
        if !required.contains(&bar.symbol)
            || !bar.adj_close.is_finite()
            || !bar.close.is_finite()
            || bar.adj_close <= 0.0
            || bar.close <= 0.0
        {
            continue;
        }
        let selected_price = if cfg.price_field.eq_ignore_ascii_case("close") {
            bar.close
        } else {
            bar.adj_close
        };
        let is_new = master_maps
            .get_mut(&bar.symbol)
            .map(|map| map.insert(bar.date_utc.clone(), selected_price).is_none())
            .unwrap_or(false);
        if is_new && core.contains(bar.symbol.as_str()) {
            *core_counts.entry(bar.date_utc.clone()).or_insert(0) += 1;
        }
        if let Some(map) = close_maps.get_mut(&bar.symbol) {
            map.insert(bar.date_utc, bar.close);
        }
    }

    let dates: Vec<String> = core_counts
        .into_iter()
        .filter(|(_, count)| *count == cfg.core_alignment_symbols.len())
        .map(|(date, _)| date)
        .collect();
    let warmup = cfg
        .lookbacks_days
        .iter()
        .copied()
        .max()
        .unwrap_or(0)
        .max(cfg.regime.period);
    if dates.len() <= warmup + 2 {
        return Err(i18n("eng.daily.errInsufficient", &[("market", cfg.id.clone())]));
    }

    let fx_map: PriceMap = if let Some(fx_symbol) = &cfg.fx_symbol {
        let fx_raw = close_maps
            .get(fx_symbol)
            .filter(|map| !map.is_empty())
            .ok_or_else(|| i18n("eng.daily.errFx", &[("symbol", fx_symbol.clone())]))?;
        let mut fx_dates: Vec<String> = fx_raw.keys().cloned().collect();
        fx_dates.sort();
        let mut converted = HashMap::new();
        for date in &dates {
            let position = fx_dates.partition_point(|candidate| candidate <= date);
            let chosen = if position == 0 {
                &fx_dates[0]
            } else {
                &fx_dates[position - 1]
            };
            converted.insert(date.clone(), fx_raw[chosen]);
        }
        converted
    } else {
        dates.iter().map(|date| (date.clone(), 1.0)).collect()
    };

    let first_dt = NaiveDate::parse_from_str(&dates[0], "%Y-%m-%d")
        .map_err(|error| format!("date parse: {error}"))?;
    // Synthetic fixed-yield assets (e.g. TLMMF-A) have no fetched series:
    // generate a smooth yield series over the core dates so scores work.
    for asset in &cfg.assets {
        if let Some(yld) = asset.fixed_yield_yr {
            let series = master_maps.entry(asset.data_symbol.clone()).or_default();
            if series.is_empty() {
                let y = yld.max(0.0);
                for date in &dates {
                    let dt = NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap_or(first_dt);
                    let yrs = (dt - first_dt).num_days().max(0) as f64 / 365.25;
                    series.insert(date.clone(), 10.0 * (1.0 + y).powf(yrs));
                }
            }
        }
    }
    // Score prices are precomputed once as-of (forward-filled) series: Talis NAVs
    // follow the Thai calendar while `dates` is the US trading calendar, so the
    // old exact-bar requirement silently dropped a fund's score on holidays.
    let score_prices = build_asof_maps(cfg, &master_maps);
    let mut nav_maps: PriceMaps = HashMap::new();
    for asset in &cfg.assets {
        nav_maps.insert(asset.id.clone(), HashMap::new());
    }
    for cash in &cfg.cash_options {
        nav_maps.insert(cash.id.clone(), HashMap::new());
    }
    let mut last_asset_prices: HashMap<String, f64> = HashMap::new();
    let mut last_cash_prices: HashMap<String, f64> = HashMap::new();

    for date in &dates {
        let dt = NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap_or(first_dt);
        let years = (dt - first_dt).num_days().max(0) as f64 / 365.25;
        let fx = fx_map.get(date).copied().unwrap_or(1.0);
        for asset in &cfg.assets {
            if let Some(yld) = asset.fixed_yield_yr {
                // Synthetic fixed-yield asset: NAV grows at the fixed yield
                // with no FX conversion (already denominated in market currency).
                let nav = 10.0 * (1.0 + yld.max(0.0)).powf(years);
                if nav.is_finite() && nav > 0.0 {
                    nav_maps.get_mut(&asset.id).unwrap().insert(date.clone(), nav);
                }
                continue;
            }
            if let Some(price) = master_maps
                .get(&asset.data_symbol)
                .and_then(|map| map.get(date))
                .copied()
            {
                last_asset_prices.insert(asset.id.clone(), price);
            }
            if let Some(price) = last_asset_prices.get(&asset.id) {
                let drag = asset
                    .drag_yr
                    .filter(|value| value.is_finite())
                    .unwrap_or(mgmt_fee_yr)
                    .clamp(0.0, 0.999_999);
                let fx = series_fx(asset.price_currency.as_deref(), &cfg.currency, fx);
                let nav = price * fx * (1.0 - drag).powf(years);
                if nav.is_finite() && nav > 0.0 {
                    nav_maps.get_mut(&asset.id).unwrap().insert(date.clone(), nav);
                }
            }
        }
        for cash in &cfg.cash_options {
            let nav = if let Some(symbol) = &cash.data_symbol {
                if let Some(price) = master_maps.get(symbol).and_then(|map| map.get(date)).copied() {
                    last_cash_prices.insert(cash.id.clone(), price);
                }
                last_cash_prices.get(&cash.id).map(|price| {
                    let drag = cash.drag_yr.unwrap_or(0.0).clamp(0.0, 0.999_999);
                    let fx = series_fx(cash.price_currency.as_deref(), &cfg.currency, fx);
                    price * fx * (1.0 - drag).powf(years)
                })
            } else {
                let fixed_yield = cash.fixed_yield_yr.unwrap_or(0.0).max(0.0);
                Some(10.0 * (1.0 + fixed_yield).powf(years))
            };
            if let Some(nav) = nav.filter(|value| value.is_finite() && *value > 0.0) {
                nav_maps.get_mut(&cash.id).unwrap().insert(date.clone(), nav);
            }
        }
    }

    let regime_series: Vec<f64> = dates
        .iter()
        .map(|date| {
            master_maps
                .get(&cfg.regime.symbol)
                .and_then(|map| map.get(date))
                .copied()
                .unwrap_or(0.0)
        })
        .collect();
    if regime_series.iter().any(|price| *price <= 0.0) {
        return Err(i18n("eng.daily.errRegime", &[("symbol", cfg.regime.symbol.clone())]));
    }
    let regime_ma = if cfg.regime.ma_type.eq_ignore_ascii_case("EMA") {
        compute_ema(&regime_series, cfg.regime.period)
    } else {
        compute_sma(&regime_series, cfg.regime.period)
    };

    let available_start_ym = dates[warmup][..7].to_string();
    let available_end_ym = dates.last().unwrap()[..7].to_string();
    let eval_indices: Vec<usize> = (warmup..dates.len())
        .filter(|index| {
            dates[*index] >= start_date
                && end_date_limit
                    .as_ref()
                    .map_or(true, |end| dates[*index] <= *end)
        })
        .collect();
    if eval_indices.len() < 2 {
        return Err(i18n("eng.daily.errNoData", &[("start", start_date)]));
    }
    let eval_dates: Vec<String> = eval_indices.iter().map(|index| dates[*index].clone()).collect();
    let rebal_dates = build_daily_rebal_dates(&eval_dates, Some(rebal_days));
    let first_eval_idx = eval_indices[0];
    let last_eval_idx = *eval_indices.last().unwrap();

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
    let mut total_fees = 0.0_f64;
    let mut last_seen_ym = String::new();
    let mut eq_series: Vec<(String, f64, f64, f64)> = Vec::with_capacity(eval_indices.len());
    let mut monthly_map: BTreeMap<String, (Vec<String>, f64)> = BTreeMap::new();
    let trade_threshold = if th_fund_defaults { 50.0 } else { 1.0 };
    let cash_codes: Vec<&str> = cfg.cash_options.iter().map(|cash| cash.id.as_str()).collect();

    let buy_fee_for = |code: &str| {
        if cfg.cash_option(code).is_some() {
            0.0
        } else {
            asset_buy_fee(cfg.asset(code), buy_fee)
        }
    };
    let sell_fee_for = |code: &str| {
        if cfg.cash_option(code).is_some() {
            0.0
        } else {
            asset_sell_fee(cfg.asset(code), sell_fee)
        }
    };

    for &index in &eval_indices {
        let date = &dates[index];
        let value_of = |code: &str, quantity: f64| {
            quantity
                * nav_maps
                    .get(code)
                    .and_then(|map| map.get(date))
                    .copied()
                    .unwrap_or(0.0)
        };
        let value_sum = |positions: &HashMap<String, f64>| {
            positions
                .iter()
                .map(|(code, quantity)| value_of(code, *quantity))
                .sum::<f64>()
        };
        let mut current_equity = cash + value_sum(&units) + value_sum(&manual_units);
        let mut force_rebal = false;
        let ym = &date[..7];

        if ym != last_seen_ym {
            let is_first = last_seen_ym.is_empty();
            last_seen_ym = ym.to_string();
            let dca_amount = effective_dca(&dca_plan, ym, monthly_dca, is_first);
            if dca_amount > 0.0 {
                if current_equity > 1e-6 && twr_shares > 1e-6 {
                    twr_shares += dca_amount / (current_equity / twr_shares);
                } else {
                    twr_shares = (current_equity + dca_amount).max(1e-6);
                }
                cash += dca_amount;
                total_invested += dca_amount;
                contrib_count += 1;
                current_equity += dca_amount;
            }

            if let Some(events) = deposit_events.get(ym) {
                for event in events {
                    if event.amount > 0.0 {
                        if current_equity > 1e-6 && twr_shares > 1e-6 {
                            twr_shares += event.amount / (current_equity / twr_shares);
                        } else {
                            twr_shares = (current_equity + event.amount).max(1e-6);
                        }
                        total_invested += event.amount;
                        contrib_count += 1;
                    }
                    match event.action {
                        DepositAction::Auto => cash += event.amount,
                        DepositAction::BuyAsset => {
                            if let Some(code) = event.asset.as_deref().and_then(|raw| cfg.canonical_code(raw)) {
                                if let Some(price) = nav_maps.get(&code).and_then(|map| map.get(date)).copied() {
                                    let fee_amount = event.amount * buy_fee_for(&code);
                                    *manual_units.entry(code).or_insert(0.0) +=
                                        (event.amount - fee_amount) / price;
                                    total_fees += fee_amount;
                                    switches += 1;
                                } else {
                                    cash += event.amount;
                                }
                            } else {
                                cash += event.amount;
                            }
                        }
                        DepositAction::SwitchTo => {
                            cash += event.amount;
                            let manual_codes: Vec<String> = manual_units.keys().cloned().collect();
                            for code in manual_codes {
                                let quantity = manual_units.remove(&code).unwrap_or(0.0);
                                if quantity > 0.0 {
                                    if let Some(price) = nav_maps.get(&code).and_then(|map| map.get(date)).copied() {
                                        let gross = quantity * price;
                                        let fee_amount = gross * sell_fee_for(&code);
                                        cash += gross - fee_amount;
                                        total_fees += fee_amount;
                                        switches += 1;
                                    }
                                }
                            }
                            if let Some(raw) = &event.asset {
                                if raw.trim().eq_ignore_ascii_case("AUTO") {
                                    active_override = None;
                                } else if let Some(code) = cfg.canonical_code(raw) {
                                    active_override = Some(code);
                                }
                            }
                            force_rebal = true;
                        }
                    }
                    current_equity = cash + value_sum(&units) + value_sum(&manual_units);
                }
            }
        }

        let scheduled = rebal_dates.contains_key(date);
        let use_signal = trigger_mode == TriggerMode::Signal
            && active_override.is_none();
        let should_eval = if use_signal {
            true
        } else {
            scheduled || force_rebal
        };

        let chosen_weights: Option<HashMap<String, f64>> = if should_eval {
            if let Some(locked) = &active_override {
                let mut weights = HashMap::new();
                if nav_maps.get(locked).and_then(|map| map.get(date)).is_some() {
                    weights.insert(locked.clone(), 1.0);
                } else {
                    weights.insert(cash_fund.clone(), 1.0);
                }
                Some(weights)
            } else {
                let mut do_switch = true;
                let weights = {
                    let (scores, _) = calc_scores(cfg, &score_prices, &dates, index);
                    let bull = regime_series[index] > regime_ma[index].unwrap_or(f64::MAX);
                    let mut desired = select_weights(cfg, &scores, bull, top_k, &allowed, &cash_fund);
                    if index == first_eval_idx {
                        // First buy is always the first asset in the basket:
                        // starting fiat goes into basket[0] before momentum rules apply.
                        if let Some(code) = active_assets
                            .iter()
                            .find(|code| nav_maps.get(*code).and_then(|map| map.get(date)).is_some())
                        {
                            desired = HashMap::from([(code.clone(), 1.0)]);
                        }
                    }
                    if use_signal && index != first_eval_idx && !force_rebal {
                        let hurdle = cfg
                            .hurdle_symbol
                            .as_ref()
                            .and_then(|symbol| scores.get(symbol))
                            .copied()
                            .unwrap_or(0.0);
                        let eligible: HashMap<String, f64> = cfg
                            .assets
                            .iter()
                            .filter_map(|asset| {
                                if !allowed.contains(asset.id.as_str()) {
                                    return None;
                                }
                                let score = *scores.get(&asset.data_symbol)?;
                                if score > hurdle && score > 0.0 && (bull || asset.defensive) {
                                    Some((asset.id.clone(), score))
                                } else {
                                    None
                                }
                            })
                            .collect();
                        let current: HashSet<String> = units
                            .iter()
                            .filter(|(_, quantity)| **quantity > 1e-9)
                            .map(|(code, _)| code.clone())
                            .collect();
                        do_switch = should_signal_switch_map(
                            &current,
                            &desired,
                            &eligible,
                            &cash_codes,
                            signal_buffer,
                        );
                    }
                    desired
                };
                if do_switch {
                    Some(weights)
                } else {
                    None
                }
            }
        } else {
            None
        };

        if let Some(weights) = chosen_weights {
            let held: Vec<String> = units.keys().cloned().collect();
            for code in held {
                if !weights.contains_key(&code) {
                    let quantity = units.remove(&code).unwrap_or(0.0);
                    let price = nav_maps.get(&code).and_then(|map| map.get(date)).copied().unwrap_or(0.0);
                    let gross = quantity * price;
                    let fee_amount = gross * sell_fee_for(&code);
                    cash += gross - fee_amount;
                    total_fees += fee_amount;
                    switches += 1;
                }
            }

            let mut ordered_weights: Vec<(&String, &f64)> = weights.iter().collect();
            ordered_weights.sort_by(|a, b| a.0.cmp(b.0));
            let mut auto_equity = cash + value_sum(&units);
            for (code, weight) in &ordered_weights {
                let Some(price) = nav_maps.get(*code).and_then(|map| map.get(date)).copied() else {
                    continue;
                };
                let have = units.get(*code).copied().unwrap_or(0.0) * price;
                let difference = auto_equity * **weight - have;
                if difference < -trade_threshold && price > 0.0 {
                    let sell_units = -difference / price;
                    let gross = sell_units * price;
                    let fee_amount = gross * sell_fee_for(code);
                    *units.entry((*code).clone()).or_insert(0.0) -= sell_units;
                    cash += gross - fee_amount;
                    total_fees += fee_amount;
                    switches += 1;
                }
            }

            auto_equity = cash + value_sum(&units);
            for (code, weight) in &ordered_weights {
                let Some(price) = nav_maps.get(*code).and_then(|map| map.get(date)).copied() else {
                    continue;
                };
                let have = units.get(*code).copied().unwrap_or(0.0) * price;
                let difference = auto_equity * **weight - have;
                if difference > trade_threshold && cash > trade_threshold && price > 0.0 {
                    let buy_amount = cash.min(difference);
                    let fee_amount = buy_amount * buy_fee_for(code);
                    *units.entry((*code).clone()).or_insert(0.0) +=
                        (buy_amount - fee_amount) / price;
                    cash -= buy_amount;
                    total_fees += fee_amount;
                    switches += 1;
                }
            }
            current_equity = cash + value_sum(&units) + value_sum(&manual_units);
        }

        let nav = if twr_shares > 0.0 {
            current_equity / twr_shares
        } else {
            0.0
        };
        peak_nav = peak_nav.max(nav);
        if peak_nav > 0.0 {
            max_dd_pct = max_dd_pct.max((peak_nav - nav) / peak_nav * 100.0);
        }
        eq_series.push((date.clone(), current_equity, nav, total_invested));
        monthly_map.insert(
            ym.to_string(),
            (collect_held_assets(&units, &manual_units, &cash_fund), nav),
        );
    }

    let first_eval_dt = NaiveDate::parse_from_str(&eval_dates[0], "%Y-%m-%d")
        .map_err(|error| format!("date parse: {error}"))?;
    let last_eval_dt = NaiveDate::parse_from_str(eval_dates.last().unwrap(), "%Y-%m-%d")
        .map_err(|error| format!("date parse: {error}"))?;
    let days = (last_eval_dt - first_eval_dt).num_days().max(1) as f64;
    let final_equity = finite_or(eq_series.last().map(|row| row.1).unwrap_or(capital), capital);
    let final_nav = finite_or(eq_series.last().map(|row| row.2).unwrap_or(1.0), 1.0);
    let roi_pct = finite_or((final_equity - total_invested) / total_invested * 100.0, 0.0);
    let cagr_pct = finite_or(calc_cagr(final_nav, 1.0, days), -100.0);
    let yearly_input: Vec<(i32, f64, f64)> = eq_series
        .iter()
        .map(|(date, equity, nav, _)| {
            (date[..4].parse::<i32>().unwrap_or(0), *equity, *nav)
        })
        .collect();
    let yearly = calc_yearly_rows_cf(&yearly_input, capital);

    let primary_code = if cfg.asset(&cfg.benchmark_primary_id).is_some() {
        cfg.benchmark_primary_id.clone()
    } else {
        cfg.assets[0].id.clone()
    };
    let primary_nav = nav_maps.get(&primary_code).cloned().unwrap_or_default();
    let primary_fee = buy_fee_for(&primary_code);
    // The benchmark buys at the first evaluation date its series actually prices.
    // A short-history primary (e.g. a Talis fund whose official NAV starts
    // mid-timeline after Phase 97) used to buy at a pseudo price of 1.0, which
    // 10x'd the whole benchmark line once the real NAV kicked in. `nav_maps` is
    // forward-filled once a series starts, so the first priced date is the anchor
    // and there are no prices before it.
    let primary_anchor = eval_dates.iter().find_map(|date| {
        primary_nav
            .get(date)
            .copied()
            .filter(|price| price.is_finite() && *price > 0.0)
            .map(|price| (date.as_str(), price))
    });
    let mut primary_units = primary_anchor
        .map(|(_, price)| capital * (1.0 - primary_fee) / price)
        .unwrap_or(0.0);
    let mut primary_last_ym = String::new();
    let raw_curve: Vec<CurvePoint> = eq_series
        .iter()
        .map(|(date, equity, _, invested)| {
            // Before the anchor the benchmark rides the contribution line. From the
            // anchor on, DCA starts at that month (no monthly contribution in the
            // anchor month, but same-month extra deposits still apply), mirroring
            // `eval_buy_hold`. A date without a price never fabricates one.
            let mut benchmark = *invested;
            if primary_units > 0.0 {
                if let Some(price) = primary_nav
                    .get(date)
                    .copied()
                    .filter(|price| price.is_finite() && *price > 0.0)
                {
                    let ym = &date[..7];
                    if ym != primary_last_ym {
                        let is_first = primary_last_ym.is_empty();
                        primary_last_ym = ym.to_string();
                        let mut injection = effective_dca(&dca_plan, ym, monthly_dca, is_first);
                        injection += extra_deposits.get(ym).copied().unwrap_or(0.0);
                        if injection > 0.0 {
                            primary_units += injection * (1.0 - primary_fee) / price;
                        }
                    }
                    benchmark = primary_units * price;
                }
            }
            CurvePoint {
                label: date.clone(),
                strategy: (equity * 100.0).round() / 100.0,
                benchmark: (benchmark * 100.0).round() / 100.0,
                invested: (invested * 100.0).round() / 100.0,
            }
        })
        .collect();
    let curve = downsample_curve(raw_curve, 180);

    let mut benchmarks = vec![BenchmarkRow {
        name: format!("{} Spot Rotation Top-{top_k} ({cash_fund})", cfg.region),
        final_eq: final_equity,
        roi_pct,
        cagr_pct,
        max_dd_pct: finite_or(max_dd_pct, 0.0),
        note: i18n(
            "eng.daily.bhNoteFees",
            &[("n", switches.to_string()), ("fees", format!("{total_fees:.2}"))],
        ),
    }];
    for asset in &cfg.assets {
        let code = &asset.id;
        if let Some(metrics) = eval_buy_hold(
            &nav_maps[code],
            &eval_dates,
            capital,
            buy_fee_for(code),
            monthly_dca,
            &dca_plan,
            &extra_deposits,
        ) {
            let note = asset_note(asset);
            benchmarks.push(BenchmarkRow {
                name: format!("Buy & Hold {}", code.to_string()),
                final_eq: finite_or(metrics.final_eq, 0.0),
                roi_pct: finite_or(metrics.roi_pct, 0.0),
                cagr_pct: finite_or(metrics.cagr_pct, -100.0),
                max_dd_pct: finite_or(metrics.max_dd_pct, 0.0),
                note: if metrics.start_date != eval_dates[0] {
                    format!("{note} ({})", i18n("eng.common.since", &[("dt", metrics.start_date)]))
                } else {
                    note
                },
            });
        }
    }
    for cash_option in &cfg.cash_options {
        if let Some(metrics) = eval_buy_hold(
            &nav_maps[&cash_option.id],
            &eval_dates,
            capital,
            0.0,
            monthly_dca,
            &dca_plan,
            &extra_deposits,
        ) {
            benchmarks.push(BenchmarkRow {
                name: format!("Buy & Hold {}", cash_option.id.clone()),
                final_eq: finite_or(metrics.final_eq, 0.0),
                roi_pct: finite_or(metrics.roi_pct, 0.0),
                cagr_pct: finite_or(metrics.cagr_pct, -100.0),
                max_dd_pct: finite_or(metrics.max_dd_pct, 0.0),
                note: cash_note(cash_option),
            });
        }
    }

    let last_date = &dates[last_eval_idx];
    let regime_price = regime_series[last_eval_idx];
    let regime_ma_value = regime_ma[last_eval_idx].unwrap_or(0.0);
    let regime_bull = regime_price > regime_ma_value;
    let (live_scores, live_details) = calc_scores(cfg, &score_prices, &dates, last_eval_idx);
    let live_weights = select_weights(
        cfg,
        &live_scores,
        regime_bull,
        top_k,
        &allowed,
        &cash_fund,
    );
    let mut score_rows = Vec::new();
    for asset in &cfg.assets {
        let Some(details) = live_details.get(&asset.data_symbol) else {
            continue;
        };
        let Some(avg_score) = live_scores.get(&asset.data_symbol).copied() else {
            continue;
        };
        score_rows.push(ScoreRow {
            code: asset.id.clone(),
            raw_code: asset.id.clone(),
            master: asset.data_symbol.clone(),
            role: i18n(&asset.role_key, &[]),
            price: nav_maps[&asset.id].get(last_date).copied().unwrap_or(0.0),
            returns_pct: details.iter().map(|value| value * 100.0).collect(),
            avg_score: avg_score * 100.0,
            selected: live_weights.contains_key(&asset.id),
            enabled: allowed.contains(asset.id.as_str()),
        });
    }
    if let Some(hurdle) = &cfg.hurdle_symbol {
        if let Some(details) = live_details.get(hurdle) {
            score_rows.push(ScoreRow {
                code: i18n("eng.daily.hurdleName", &[("symbol", hurdle.clone())]),
                raw_code: hurdle.clone(),
                master: hurdle.clone(),
                role: i18n("eng.daily.hurdleRole", &[]),
                price: master_maps
                    .get(hurdle)
                    .and_then(|map| map.get(last_date))
                    .copied()
                    .unwrap_or(0.0),
                returns_pct: details.iter().map(|value| value * 100.0).collect(),
                avg_score: live_scores.get(hurdle).copied().unwrap_or(0.0) * 100.0,
                selected: false,
                enabled: true,
            });
        }
    }
    score_rows.sort_by(|a, b| {
        b.avg_score
            .partial_cmp(&a.avg_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut targets: Vec<TargetAllocation> = live_weights
        .iter()
        .map(|(code, weight)| {
            // Size the recommendation to the portfolio value at the last bar (it
            // equals the Final Equity KPI) instead of the initial capital, so the
            // action headline and target amounts match what the user holds today.
            let amount = final_equity * weight;
            let note = if let Some(asset) = cfg.asset(code) {
                asset_note(asset)
            } else if let Some(cash_option) = cfg.cash_option(code) {
                cash_note(cash_option)
            } else {
                i18n("eng.daily.noteSpot", &[])
            };
            let qty = if cfg.fx_symbol.is_none() {
                let symbol = cfg
                    .asset(code)
                    .map(|asset| asset.data_symbol.as_str())
                    .or_else(|| cfg.cash_option(code).and_then(|cash| cash.data_symbol.as_deref()));
                symbol
                    .and_then(|symbol| close_maps.get(symbol))
                    .and_then(|map| map.get(last_date))
                    .filter(|price| price.is_finite() && **price > 0.0)
                    .map(|price| amount / price)
            } else {
                None
            };
            TargetAllocation {
                code: code.to_string(),
                pct: weight * 100.0,
                amount,
                qty,
                note,
            }
        })
        .collect();
    targets.sort_by(|a, b| b.pct.partial_cmp(&a.pct).unwrap_or(std::cmp::Ordering::Equal));
    let action_summary = targets
        .iter()
        .map(|target| {
            i18n(
                "eng.daily.actionItem",
                &[
                    ("code", target.code.clone()),
                    ("pct", format!("{:.0}", target.pct)),
                    ("amt", format!("{:.2}", target.amount)),
                ],
            )
        })
        .collect::<Vec<_>>()
        .join(" + ");
    let regime_text = if regime_bull {
        i18n("eng.daily.regimeBull", &[("k", top_k.to_string())])
    } else {
        i18n("eng.daily.regimeBear", &[("cash", cash_fund.clone())])
    };

    Ok(DailyResponse {
        schema_version: 2,
        market_id: cfg.id.clone(),
        strategy_name: format!("{} Spot Rotation Top-{top_k} ({cash_fund})", cfg.region),
        currency: cfg.currency.clone(),
        capital,
        total_invested,
        net_profit: final_equity - total_invested,
        contrib_count,
        monthly_dca,
        active_assets,
        top_k,
        rebal_days,
        cash_fund,
        start_date: eval_dates[0].clone(),
        end_date: eval_dates.last().unwrap().clone(),
        available_start_ym,
        available_end_ym,
        days,
        final_equity,
        roi_pct,
        cagr_pct,
        max_dd_pct: finite_or(max_dd_pct, 0.0),
        switches,
        total_fees: finite_or(total_fees, 0.0),
        benchmarks,
        yearly,
        curve,
        last_updated: last_date.clone(),
        regime_symbol: cfg.regime.symbol.clone(),
        regime_price,
        regime_ma: regime_ma_value,
        regime_bull,
        regime_text,
        action_summary,
        scores: score_rows,
        targets,
        monthly_switches: finalize_monthly_switches(monthly_map),
    })
}

#[cfg(test)]
mod phase97_tests {
    use super::*;
    use crate::common::parse_daily_csv;

    fn market(value: serde_json::Value) -> DailyMarketConfig {
        serde_json::from_value(value).expect("synthetic market config must deserialize")
    }

    fn query(value: serde_json::Value) -> DailyQuery {
        serde_json::from_value(value).expect("synthetic query must deserialize")
    }

    /// Zero-fee, zero-drag calendar query so synthetic NAVs reach the curve untouched.
    fn calendar_query(capital: f64) -> DailyQuery {
        query(serde_json::json!({
            "capital": capital,
            "top_k": 1,
            "buy_fee": 0.0,
            "sell_fee": 0.0,
            "mgmt_fee_yr": 0.0,
            "cash_fund": "CASH",
            "trigger_mode": "calendar",
            "rebal_days": 1,
            "monthly_dca": 0.0
        }))
    }

    fn iso_dates(count: usize, start: NaiveDate) -> Vec<String> {
        (0..count)
            .map(|index| (start + chrono::Days::new(index as u64)).format("%Y-%m-%d").to_string())
            .collect()
    }

    fn daily_csv(rows: &[(String, String, f64)]) -> String {
        let mut text = String::from("symbol,date_utc,open,high,low,close,adj_close,volume\n");
        for (symbol, date, price) in rows {
            text.push_str(&format!(
                "{symbol},{date},{price},{price},{price},{price},{price},0.000000\n"
            ));
        }
        text
    }

    /// One Thai fund plus a cash fallback and a single core/regime symbol.
    fn single_asset_market(price_currency: Option<&str>) -> DailyMarketConfig {
        let mut asset = serde_json::json!({
            "id": "TLX",
            "data_symbol": "TLX",
            "role_key": "eng.wx.roleSp500",
            "buy_fee": 0.0,
            "sell_fee": 0.0,
            "drag_yr": 0.0,
            "defensive": false,
            "note_key": "eng.daily.noteSpot"
        });
        if let Some(currency) = price_currency {
            asset["price_currency"] = serde_json::json!(currency);
        }
        market(serde_json::json!({
            "id": "test_fx",
            "type": "daily",
            "region": "Test",
            "region_key": "region.th",
            "name_key": "market.thFund.name",
            "desc_key": "market.thFund.desc",
            "currency": "THB",
            "fx_symbol": "THB=X",
            "price_field": "adj_close",
            "default_capital": 1000.0,
            "default_top_k": 1,
            "default_rebal_days": 1,
            "default_trigger_mode": "calendar",
            "default_signal_buffer_pct": 0.0,
            "allow_fee_override": true,
            "regime": { "symbol": "TLX", "ma_type": "SMA", "period": 2 },
            "lookbacks_days": [1],
            "core_alignment_symbols": ["TLX"],
            "hurdle_symbol": null,
            "cash_options": [{
                "id": "CASH",
                "data_symbol": null,
                "drag_yr": 0.0,
                "fixed_yield_yr": 0.0,
                "label_key": "ctrl.cash",
                "note_key": "eng.daily.noteThb"
            }],
            "assets": [asset],
            "benchmark_primary_id": "TLX"
        }))
    }

    /// TLX NAV 10.0 -> 14.0 (the first evaluation price is exactly 10.0 and the
    /// last exactly 14.0) with a deliberately varying THB=X series 32.0 -> 40.0.
    fn fx_skip_csv() -> String {
        let dates = iso_dates(19, NaiveDate::from_ymd_opt(2024, 1, 1).unwrap());
        let mut rows = Vec::new();
        for (index, date) in dates.iter().enumerate() {
            let nav = if index < 2 {
                9.0 + 0.5 * index as f64
            } else {
                10.0 + 0.25 * (index - 2) as f64
            };
            rows.push(("TLX".to_string(), date.clone(), nav));
            rows.push(("THB=X".to_string(), date.clone(), 31.0 + 0.5 * index as f64));
        }
        daily_csv(&rows)
    }

    #[test]
    fn asof_price_exact_gap_guard_and_missing_bars() {
        let dates = iso_dates(20, NaiveDate::from_ymd_opt(2024, 1, 1).unwrap());
        let mut asof = AsOfMaps::new();
        asof.insert(
            "A".to_string(),
            AsOfSeries {
                dates: vec!["2024-01-01".to_string(), "2024-01-03".to_string()],
                prices: vec![100.0, 103.0],
            },
        );
        asof.insert(
            "B".to_string(),
            AsOfSeries {
                dates: vec!["2024-01-05".to_string()],
                prices: vec![105.0],
            },
        );

        // Exact bar: behavior is identical to the old exact-map lookup.
        assert_eq!(asof_price(&asof, &dates, "A", "2024-01-03"), Some(103.0));
        assert_eq!(asof_price(&asof, &dates, "B", "2024-01-05"), Some(105.0));
        // No engine date between the bar and the target.
        assert_eq!(asof_price(&asof, &dates, "A", "2024-01-04"), Some(103.0));
        // Exactly 10 engine dates between the bar (01-03) and the target (01-14).
        assert_eq!(asof_price(&asof, &dates, "A", "2024-01-14"), Some(103.0));
        assert_eq!(asof_price(&asof, &dates, "B", "2024-01-16"), Some(105.0));
        // 11 engine dates in between -> the staleness guard rejects the bar.
        assert_eq!(asof_price(&asof, &dates, "A", "2024-01-15"), None);
        assert_eq!(asof_price(&asof, &dates, "B", "2024-01-17"), None);
        // Long-dead series stays unscored no matter the target.
        assert_eq!(asof_price(&asof, &dates, "A", "2024-01-20"), None);
        // Pre-inception: no bar at or before the target, so no look-ahead.
        assert_eq!(asof_price(&asof, &dates, "A", "2023-12-31"), None);
        // Unknown symbol simply has no series.
        assert_eq!(asof_price(&asof, &dates, "MISSING", "2024-01-03"), None);
    }

    #[test]
    fn thb_nav_with_price_currency_is_not_fx_converted_twice() {
        let csv = fx_skip_csv();

        let local = run_daily_bars(
            parse_daily_csv(&csv),
            &single_asset_market(Some("THB")),
            &calendar_query(1000.0),
        )
        .unwrap();
        assert_eq!(
            local.final_equity, 1400.0,
            "official THB NAV must be used as-is (1000 / 10.0 * 14.0)"
        );

        let converted = run_daily_bars(
            parse_daily_csv(&csv),
            &single_asset_market(None),
            &calendar_query(1000.0),
        )
        .unwrap();
        assert_eq!(
            converted.final_equity, 1750.0,
            "without price_currency the series is FX-converted (1000 * 14*40 / (10*32))"
        );
        assert_ne!(local.final_equity, converted.final_equity);
    }

    /// Two assets on a 40-date timeline: FULL has bars everywhere, LATE (the
    /// benchmark primary) only from index 20, so the benchmark must anchor there.
    fn benchmark_anchor_market() -> DailyMarketConfig {
        let asset = |id: &str| {
            serde_json::json!({
                "id": id,
                "data_symbol": id,
                "role_key": "eng.wx.roleSp500",
                "buy_fee": 0.0,
                "sell_fee": 0.0,
                "drag_yr": 0.0,
                "defensive": false,
                "note_key": "eng.daily.noteSpot"
            })
        };
        market(serde_json::json!({
            "id": "test_anchor",
            "type": "daily",
            "region": "Test",
            "region_key": "region.th",
            "name_key": "market.thFund.name",
            "desc_key": "market.thFund.desc",
            "currency": "USD",
            "fx_symbol": null,
            "price_field": "adj_close",
            "default_capital": 1000.0,
            "default_top_k": 1,
            "default_rebal_days": 1,
            "default_trigger_mode": "calendar",
            "default_signal_buffer_pct": 0.0,
            "allow_fee_override": true,
            "regime": { "symbol": "FULL", "ma_type": "SMA", "period": 2 },
            "lookbacks_days": [1],
            "core_alignment_symbols": ["FULL"],
            "hurdle_symbol": null,
            "cash_options": [{
                "id": "CASH",
                "data_symbol": null,
                "drag_yr": 0.0,
                "fixed_yield_yr": 0.0,
                "label_key": "ctrl.cash",
                "note_key": "eng.daily.noteThb"
            }],
            "assets": [asset("FULL"), asset("LATE")],
            "benchmark_primary_id": "LATE"
        }))
    }

    fn benchmark_anchor_csv() -> (Vec<String>, String) {
        let dates = iso_dates(40, NaiveDate::from_ymd_opt(2024, 1, 1).unwrap());
        let mut rows = Vec::new();
        for (index, date) in dates.iter().enumerate() {
            rows.push(("FULL".to_string(), date.clone(), 10.0 + 0.05 * index as f64));
            if index >= 20 {
                rows.push((
                    "LATE".to_string(),
                    date.clone(),
                    10.0 + 0.05 * (index - 20) as f64,
                ));
            }
        }
        (dates, daily_csv(&rows))
    }

    #[test]
    fn benchmark_curve_anchors_at_the_first_priced_date() {
        let (dates, csv) = benchmark_anchor_csv();
        let response =
            run_daily_bars(parse_daily_csv(&csv), &benchmark_anchor_market(), &calendar_query(1000.0))
                .unwrap();
        let curve = &response.curve;
        let anchor_date = dates[20].as_str();

        assert_eq!(
            curve[0].benchmark, curve[0].invested,
            "pre-anchor benchmark must ride the contribution line"
        );
        assert!(
            curve
                .iter()
                .filter(|point| point.label.as_str() < anchor_date)
                .all(|point| point.benchmark == point.invested),
            "every pre-anchor point must report the invested amount"
        );
        assert!(
            curve.iter().all(|point| point.benchmark <= 3.0 * point.invested.max(1.0)),
            "benchmark jumps once the short-history primary starts: {:?}",
            curve
                .iter()
                .map(|point| (point.label.clone(), point.benchmark))
                .collect::<Vec<_>>()
        );

        let anchor = curve
            .iter()
            .find(|point| point.label == anchor_date)
            .expect("the anchor date must be present in the curve");
        assert!(
            (anchor.benchmark - anchor.invested).abs() <= 0.02 * anchor.invested.max(1.0),
            "anchor benchmark {} must match invested {} (buy happens at the anchor price)",
            anchor.benchmark,
            anchor.invested
        );
    }
}
