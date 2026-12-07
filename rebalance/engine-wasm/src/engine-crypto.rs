use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Datelike};
use serde::Deserialize;

use crate::common::{
    build_ordered_weights, calc_cagr, calc_yearly_rows_cf, collect_held_assets,
    compute_ema, compute_sma, downsample_curve, finalize_monthly_switches,
    finite_or, i18n, normalize_ym, parse_deposit_events, parse_order_mode, parse_trigger_mode,
    should_signal_switch_map, sum_deposit_cash, BenchmarkRow, CryptoBar, CurvePoint, DepositAction,
    EngineResponse, OrderMode, ScoreRow, TargetAllocation, TriggerMode,
};
use crate::config::{AssetConfig, CashOptionConfig, CryptoMarketConfig};

pub type CryptoResponse = EngineResponse;
type PriceMap = HashMap<i64, f64>;
type PriceMaps = HashMap<String, PriceMap>;

#[derive(Debug, Deserialize)]
pub struct CryptoQuery {
    pub capital: Option<f64>,
    pub top_k: Option<usize>,
    pub buy_fee: Option<f64>,
    pub sell_fee: Option<f64>,
    pub cash_fund: Option<String>,
    pub start_ym: Option<String>,
    pub end_ym: Option<String>,
    pub monthly_dca: Option<f64>,
    pub deposits: Option<String>,
    pub assets: Option<String>,
    pub order_mode: Option<String>,
    pub trigger_mode: Option<String>,
    pub signal_buffer_pct: Option<f64>,
    pub rebal_days: Option<usize>,
}

#[derive(Debug)]
struct CryptoBuyHold {
    values: Vec<(f64, f64)>,
    final_eq: f64,
    roi_pct: f64,
    cagr_pct: f64,
    max_dd_pct: f64,
}

fn nonnegative(value: Option<f64>, fallback: f64) -> f64 {
    value.filter(|value| value.is_finite()).unwrap_or(fallback).max(0.0)
}

fn active_asset_codes(cfg: &CryptoMarketConfig, raw: Option<&str>) -> Vec<String> {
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

fn timestamp_ym(timestamp: i64) -> String {
    DateTime::from_timestamp_millis(timestamp)
        .map(|date| date.format("%Y-%m").to_string())
        .unwrap_or_default()
}

fn timestamp_date(timestamp: i64) -> String {
    DateTime::from_timestamp_millis(timestamp)
        .map(|date| date.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

fn calc_scores(
    cfg: &CryptoMarketConfig,
    maps: &PriceMaps,
    timestamps: &[i64],
    index: usize,
    bars_per_day: usize,
) -> (HashMap<String, f64>, HashMap<String, Vec<f64>>) {
    let mut scores = HashMap::new();
    let mut details = HashMap::new();
    let now = timestamps[index];
    for asset in &cfg.assets {
        let Some(map) = maps.get(&asset.data_symbol) else {
            continue;
        };
        let Some(&price_now) = map.get(&now).filter(|price| price.is_finite() && **price > 0.0) else {
            continue;
        };
        let mut returns = Vec::with_capacity(cfg.lookbacks_days.len());
        let mut valid = true;
        for &lookback_days in &cfg.lookbacks_days {
            let lookback_bars = lookback_days.saturating_mul(bars_per_day);
            if lookback_bars == 0 || index < lookback_bars {
                valid = false;
                break;
            }
            let previous = timestamps[index - lookback_bars];
            let Some(&price_prev) = map.get(&previous).filter(|price| price.is_finite() && **price > 0.0) else {
                valid = false;
                break;
            };
            returns.push(price_now / price_prev - 1.0);
        }
        if valid && !returns.is_empty() && returns.iter().all(|value| value.is_finite()) {
            scores.insert(
                asset.id.clone(),
                returns.iter().sum::<f64>() / returns.len() as f64,
            );
            details.insert(asset.id.clone(), returns);
        }
    }
    (scores, details)
}

fn select_weights(
    cfg: &CryptoMarketConfig,
    scores: &HashMap<String, f64>,
    bull: bool,
    top_k: usize,
    allowed: &HashSet<&str>,
    cash_fund: &str,
) -> HashMap<String, f64> {
    let mut candidates: Vec<(&str, f64)> = cfg
        .assets
        .iter()
        .filter_map(|asset| {
            if !allowed.contains(asset.id.as_str()) {
                return None;
            }
            let score = *scores.get(&asset.id)?;
            if score > 0.0 && (bull || asset.defensive) {
                Some((asset.id.as_str(), score))
            } else {
                None
            }
        })
        .collect();
    candidates.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let selected: Vec<&str> = candidates
        .into_iter()
        .take(top_k)
        .map(|(code, _)| code)
        .collect();
    let mut weights = HashMap::new();
    if selected.is_empty() {
        weights.insert(cash_fund.to_string(), 1.0);
    } else {
        let weight = 1.0 / selected.len() as f64;
        for code in selected {
            weights.insert(code.to_string(), weight);
        }
    }
    weights
}

fn buy_fee(asset: Option<&AssetConfig>, fallback: f64) -> f64 {
    asset
        .and_then(|asset| asset.buy_fee)
        .filter(|fee| fee.is_finite())
        .unwrap_or(fallback)
        .max(0.0)
}

fn sell_fee(asset: Option<&AssetConfig>, fallback: f64) -> f64 {
    asset
        .and_then(|asset| asset.sell_fee)
        .filter(|fee| fee.is_finite())
        .unwrap_or(fallback)
        .max(0.0)
}

fn asset_note(asset: &AssetConfig) -> String {
    asset
        .note_key
        .as_deref()
        .map(|key| i18n(key, &[]))
        .unwrap_or_else(|| i18n("eng.crypto.noteSpot", &[]))
}

fn cash_note(cash: &CashOptionConfig) -> String {
    i18n(&cash.note_key, &[])
}

#[allow(clippy::too_many_arguments)]
fn eval_buy_hold(
    symbols: &[String],
    maps: &PriceMaps,
    eval_timestamps: &[i64],
    capital: f64,
    fees: &HashMap<String, f64>,
    monthly_dca: f64,
    extra_deposits: &BTreeMap<String, f64>,
    days: f64,
) -> Option<CryptoBuyHold> {
    if symbols.is_empty() || eval_timestamps.len() < 2 {
        return None;
    }
    let first = eval_timestamps[0];
    let mut quantities = HashMap::new();
    for symbol in symbols {
        let price = *maps.get(symbol)?.get(&first)?;
        if !price.is_finite() || price <= 0.0 {
            return None;
        }
        let allocation = capital / symbols.len() as f64;
        let fee = fees.get(symbol).copied().unwrap_or(0.0);
        quantities.insert(symbol.clone(), allocation * (1.0 - fee) / price);
    }
    let mut invested = capital;
    let mut twr_shares = capital;
    let mut peak_nav = 1.0_f64;
    let mut max_dd = 0.0_f64;
    let mut last_ym = String::new();
    let mut values = Vec::with_capacity(eval_timestamps.len());

    for &timestamp in eval_timestamps {
        let ym = timestamp_ym(timestamp);
        if ym != last_ym {
            let is_first = last_ym.is_empty();
            last_ym = ym.clone();
            let mut injection = if is_first { 0.0 } else { monthly_dca };
            injection += extra_deposits.get(&ym).copied().unwrap_or(0.0);
            if injection > 0.0 {
                let value_before: f64 = quantities
                    .iter()
                    .map(|(symbol, quantity)| {
                        quantity * maps.get(symbol).and_then(|map| map.get(&timestamp)).copied().unwrap_or(0.0)
                    })
                    .sum();
                let nav_before = if twr_shares > 0.0 {
                    value_before / twr_shares
                } else {
                    1.0
                };
                twr_shares += injection / nav_before.max(1e-9);
                invested += injection;
                for symbol in symbols {
                    let price = *maps.get(symbol)?.get(&timestamp)?;
                    let allocation = injection / symbols.len() as f64;
                    let fee = fees.get(symbol).copied().unwrap_or(0.0);
                    *quantities.entry(symbol.clone()).or_insert(0.0) +=
                        allocation * (1.0 - fee) / price;
                }
            }
        }
        let equity: f64 = quantities
            .iter()
            .map(|(symbol, quantity)| {
                quantity * maps.get(symbol).and_then(|map| map.get(&timestamp)).copied().unwrap_or(0.0)
            })
            .sum();
        let nav = if twr_shares > 0.0 {
            equity / twr_shares
        } else {
            1.0
        };
        peak_nav = peak_nav.max(nav);
        if peak_nav > 0.0 {
            max_dd = max_dd.max((peak_nav - nav) / peak_nav * 100.0);
        }
        values.push((equity, nav));
    }
    let (final_eq, final_nav) = values.last().copied().unwrap_or((capital, 1.0));
    Some(CryptoBuyHold {
        values,
        final_eq,
        roi_pct: (final_eq - invested) / invested.max(1e-9) * 100.0,
        cagr_pct: calc_cagr(final_nav, 1.0, days),
        max_dd_pct: max_dd,
    })
}

pub fn run_crypto_bars(
    all_bars: Vec<CryptoBar>,
    cfg: &CryptoMarketConfig,
    query: &CryptoQuery,
) -> Result<CryptoResponse, String> {
    if cfg.assets.is_empty() || cfg.cash_options.is_empty() || cfg.lookbacks_days.is_empty() {
        return Err(i18n("eng.crypto.errConfig", &[("market", cfg.id.clone())]));
    }
    let bars_per_day = match cfg.interval.as_str() {
        "1h" => 24_usize,
        "2h" => 12_usize,
        "8h" => 3_usize,
        "12h" => 2_usize,
        "1d" => 1_usize,
        _ => 6_usize,
    };
    let capital = nonnegative(query.capital, cfg.default_capital).max(10.0);
    let default_buy = nonnegative(query.buy_fee, 0.001);
    let default_sell = nonnegative(query.sell_fee, 0.001);
    let active_assets = active_asset_codes(cfg, query.assets.as_deref());
    if active_assets.is_empty() {
        return Err(i18n("eng.crypto.errNoAssets", &[]));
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
        .and_then(|raw| cfg.canonical_code(raw))
        .filter(|code| cfg.cash_options.iter().any(|cash| &cash.id == code))
        .unwrap_or_else(|| cfg.cash_options[0].id.clone());
    let start_ym = normalize_ym(query.start_ym.as_deref());
    let end_ym = normalize_ym(query.end_ym.as_deref());
    let monthly_dca = nonnegative(query.monthly_dca, 0.0);
    let deposit_events = parse_deposit_events(query.deposits.as_deref());
    let extra_deposits = sum_deposit_cash(&deposit_events);
    let order_mode = parse_order_mode(
        query
            .order_mode
            .as_deref()
            .or(Some(cfg.default_order_mode.as_str())),
    );
    let trigger_mode = parse_trigger_mode(
        query
            .trigger_mode
            .as_deref()
            .or(Some(cfg.default_trigger_mode.as_str())),
    );
    let signal_buffer = nonnegative(query.signal_buffer_pct, cfg.default_signal_buffer_pct)
        .clamp(0.0, 25.0)
        / 100.0;

    let mut required: HashSet<String> = cfg.assets.iter().map(|asset| asset.data_symbol.clone()).collect();
    required.insert(cfg.regime.symbol.clone());
    let mut close_maps: PriceMaps = required
        .iter()
        .map(|symbol| (symbol.clone(), HashMap::new()))
        .collect();
    let mut timestamp_counts: BTreeMap<i64, usize> = BTreeMap::new();
    for bar in all_bars {
        if !required.contains(&bar.symbol) || !bar.close.is_finite() || bar.close <= 0.0 {
            continue;
        }
        if let Some(map) = close_maps.get_mut(&bar.symbol) {
            if map.insert(bar.ts_ms, bar.close).is_none() {
                *timestamp_counts.entry(bar.ts_ms).or_insert(0) += 1;
            }
        }
    }
    let timestamps: Vec<i64> = timestamp_counts
        .into_iter()
        .filter(|(_, count)| *count == required.len())
        .map(|(timestamp, _)| timestamp)
        .collect();
    let lookback_bars = cfg
        .lookbacks_days
        .iter()
        .copied()
        .max()
        .unwrap_or(0)
        .saturating_mul(bars_per_day);
    let warmup = lookback_bars.max(cfg.regime.period);
    if timestamps.len() <= warmup + 2 {
        return Err(i18n("eng.crypto.errInsufficient", &[]));
    }

    let regime_series: Vec<f64> = timestamps
        .iter()
        .map(|timestamp| {
            close_maps
                .get(&cfg.regime.symbol)
                .and_then(|map| map.get(timestamp))
                .copied()
                .unwrap_or(0.0)
        })
        .collect();
    if regime_series.iter().any(|price| *price <= 0.0) {
        return Err(i18n("eng.crypto.errRegime", &[("symbol", cfg.regime.symbol.clone())]));
    }
    let regime_ma = if cfg.regime.ma_type.eq_ignore_ascii_case("SMA") {
        compute_sma(&regime_series, cfg.regime.period)
    } else {
        compute_ema(&regime_series, cfg.regime.period)
    };
    let available_start_ym = timestamp_ym(timestamps[warmup]);
    let available_end_ym = timestamp_ym(*timestamps.last().unwrap());
    let eval_indices: Vec<usize> = (warmup..timestamps.len())
        .filter(|index| {
            let ym = timestamp_ym(timestamps[*index]);
            start_ym.as_ref().map_or(true, |start| ym >= *start)
                && end_ym.as_ref().map_or(true, |end| ym <= *end)
        })
        .collect();
    if eval_indices.len() < 2 {
        return Err(i18n("eng.crypto.errNoData", &[]));
    }
    let eval_timestamps: Vec<i64> = eval_indices.iter().map(|index| timestamps[*index]).collect();
    let first_eval_idx = eval_indices[0];
    let last_eval_idx = *eval_indices.last().unwrap();
    let rebal_bars = rebal_days.saturating_mul(bars_per_day).max(1);

    let buy_fee_for = |code: &str| {
        if cfg.cash_options.iter().any(|cash| cash.id == code) {
            0.0
        } else {
            buy_fee(cfg.asset(code), default_buy)
        }
    };
    let sell_fee_for = |code: &str| {
        if cfg.cash_options.iter().any(|cash| cash.id == code) {
            0.0
        } else {
            sell_fee(cfg.asset(code), default_sell)
        }
    };
    let benchmark_fees: HashMap<String, f64> = cfg
        .assets
        .iter()
        .map(|asset| (asset.data_symbol.clone(), buy_fee_for(&asset.id)))
        .collect();

    let mut cash = capital;
    let mut positions: HashMap<String, f64> = HashMap::new();
    let mut manual_positions: HashMap<String, f64> = HashMap::new();
    let mut active_override: Option<String> = None;
    let mut total_invested = capital;
    let mut contrib_count = 0_usize;
    let mut twr_shares = capital;
    let mut peak_nav = 1.0_f64;
    let mut max_dd_pct = 0.0_f64;
    let mut switches = 0_usize;
    let mut total_fees = 0.0_f64;
    let mut last_seen_ym = String::new();
    let mut rebal_step = 0_usize;
    let mut eq_series: Vec<(i64, f64, f64, f64)> = Vec::with_capacity(eval_indices.len());
    let mut monthly_map: BTreeMap<String, (Vec<String>, f64)> = BTreeMap::new();
    let cash_codes: Vec<&str> = cfg.cash_options.iter().map(|cash| cash.id.as_str()).collect();

    for &index in &eval_indices {
        let timestamp = timestamps[index];
        let ym = timestamp_ym(timestamp);
        let price_of = |code: &str| {
            if cfg.cash_options.iter().any(|cash| cash.id == code) {
                Some(1.0)
            } else {
                cfg.asset(code)
                    .and_then(|asset| close_maps.get(&asset.data_symbol))
                    .and_then(|map| map.get(&timestamp))
                    .copied()
            }
        };
        let auto_value = |cash_amount: f64, current_positions: &HashMap<String, f64>| {
            cash_amount + current_positions
                .iter()
                .map(|(code, quantity)| quantity * price_of(code).unwrap_or(0.0))
                .sum::<f64>()
        };
        let manual_value = |current_positions: &HashMap<String, f64>| {
            current_positions
                .iter()
                .map(|(code, quantity)| quantity * price_of(code).unwrap_or(0.0))
                .sum::<f64>()
        };
        let mut current_equity = auto_value(cash, &positions) + manual_value(&manual_positions);
        let mut force_rebal = false;

        if ym != last_seen_ym {
            let is_first = last_seen_ym.is_empty();
            last_seen_ym = ym.clone();
            if !is_first && monthly_dca > 0.0 {
                if current_equity > 1e-6 && twr_shares > 1e-6 {
                    twr_shares += monthly_dca / (current_equity / twr_shares);
                } else {
                    twr_shares = (current_equity + monthly_dca).max(1e-6);
                }
                cash += monthly_dca;
                total_invested += monthly_dca;
                contrib_count += 1;
                current_equity += monthly_dca;
                if (index - first_eval_idx) % rebal_bars != 0 && !positions.is_empty() {
                    let each = monthly_dca / positions.len() as f64;
                    let held: Vec<String> = positions.keys().cloned().collect();
                    for code in held {
                        if let Some(price) = price_of(&code) {
                            let fee_amount = each * buy_fee_for(&code);
                            *positions.entry(code).or_insert(0.0) += (each - fee_amount) / price;
                            cash -= each;
                            total_fees += fee_amount;
                        }
                    }
                    current_equity = auto_value(cash, &positions) + manual_value(&manual_positions);
                }
            }

            if let Some(events) = deposit_events.get(&ym) {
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
                        DepositAction::Auto => {
                            cash += event.amount;
                            if (index - first_eval_idx) % rebal_bars != 0 && !positions.is_empty() {
                                let each = event.amount / positions.len() as f64;
                                let held: Vec<String> = positions.keys().cloned().collect();
                                for code in held {
                                    if let Some(price) = price_of(&code) {
                                        let fee_amount = each * buy_fee_for(&code);
                                        *positions.entry(code).or_insert(0.0) += (each - fee_amount) / price;
                                        cash -= each;
                                        total_fees += fee_amount;
                                    }
                                }
                            }
                        }
                        DepositAction::BuyAsset => {
                            if let Some(code) = event.asset.as_deref().and_then(|raw| cfg.canonical_code(raw)) {
                                if let Some(price) = price_of(&code) {
                                    let fee_amount = event.amount * buy_fee_for(&code);
                                    *manual_positions.entry(code).or_insert(0.0) +=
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
                            let manual_codes: Vec<String> = manual_positions.keys().cloned().collect();
                            for code in manual_codes {
                                let quantity = manual_positions.remove(&code).unwrap_or(0.0);
                                if quantity > 0.0 {
                                    if let Some(price) = price_of(&code) {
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
                    current_equity = auto_value(cash, &positions) + manual_value(&manual_positions);
                }
            }
        }

        let scheduled = (index - first_eval_idx) % rebal_bars == 0;
        let use_signal = trigger_mode == TriggerMode::Signal
            && order_mode != OrderMode::Sequence
            && active_override.is_none();
        let signal_check = use_signal && (index - first_eval_idx) % bars_per_day == 0;
        let should_eval = (scheduled || signal_check || force_rebal) && auto_value(cash, &positions) > 10.0;
        let chosen_weights: Option<HashMap<String, f64>> = if should_eval {
            if let Some(locked) = &active_override {
                let mut weights = HashMap::new();
                weights.insert(locked.clone(), 1.0);
                Some(weights)
            } else {
                let ordered = order_mode == OrderMode::Sequence
                    || (order_mode == OrderMode::StartFirst && rebal_step == 0);
                let mut do_switch = true;
                let weights = if ordered {
                    build_ordered_weights(
                        &active_assets,
                        top_k,
                        rebal_step,
                        |code| price_of(code).is_some(),
                        &cash_fund,
                    )
                } else {
                    let (scores, _) = calc_scores(cfg, &close_maps, &timestamps, index, bars_per_day);
                    let bull = regime_series[index] > regime_ma[index].unwrap_or(f64::MAX);
                    let mut desired = select_weights(cfg, &scores, bull, top_k, &allowed, &cash_fund);
                    if index == first_eval_idx {
                        // First buy is always the first asset in the basket.
                        if let Some(code) = active_assets.iter().find(|code| price_of(code).is_some()) {
                            desired = HashMap::from([(code.clone(), 1.0)]);
                        }
                    }
                    if use_signal && index != first_eval_idx && !force_rebal {
                        let eligible: HashMap<String, f64> = cfg
                            .assets
                            .iter()
                            .filter_map(|asset| {
                                if !allowed.contains(asset.id.as_str()) {
                                    return None;
                                }
                                let score = *scores.get(&asset.id)?;
                                if score > 0.0 && (bull || asset.defensive) {
                                    Some((asset.id.clone(), score))
                                } else {
                                    None
                                }
                            })
                            .collect();
                        let current: HashSet<String> = positions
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
                if do_switch && (scheduled || use_signal || rebal_step == 0) {
                    rebal_step += 1;
                }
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
            let held: Vec<String> = positions.keys().cloned().collect();
            for code in held {
                if !weights.contains_key(&code) {
                    let quantity = positions.remove(&code).unwrap_or(0.0);
                    let gross = quantity * price_of(&code).unwrap_or(0.0);
                    let fee_amount = gross * sell_fee_for(&code);
                    cash += gross - fee_amount;
                    total_fees += fee_amount;
                    switches += 1;
                }
            }
            let mut ordered_weights: Vec<(&String, &f64)> = weights.iter().collect();
            ordered_weights.sort_by(|a, b| a.0.cmp(b.0));
            let mut auto_equity = auto_value(cash, &positions);
            for (code, weight) in &ordered_weights {
                if cash_codes.contains(&code.as_str()) {
                    continue;
                }
                let Some(price) = price_of(code).filter(|price| *price > 0.0) else {
                    continue;
                };
                let have = positions.get(*code).copied().unwrap_or(0.0) * price;
                let difference = auto_equity * **weight - have;
                if difference < -1.0 {
                    let sell_quantity = -difference / price;
                    let gross = sell_quantity * price;
                    let fee_amount = gross * sell_fee_for(code);
                    *positions.entry((*code).clone()).or_insert(0.0) -= sell_quantity;
                    cash += gross - fee_amount;
                    total_fees += fee_amount;
                    switches += 1;
                }
            }
            auto_equity = auto_value(cash, &positions);
            for (code, weight) in &ordered_weights {
                if cash_codes.contains(&code.as_str()) {
                    continue;
                }
                let Some(price) = price_of(code).filter(|price| *price > 0.0) else {
                    continue;
                };
                let have = positions.get(*code).copied().unwrap_or(0.0) * price;
                let difference = auto_equity * **weight - have;
                if difference > 1.0 && cash > 1.0 {
                    let buy_amount = cash.min(difference);
                    let fee_amount = buy_amount * buy_fee_for(code);
                    *positions.entry((*code).clone()).or_insert(0.0) +=
                        (buy_amount - fee_amount) / price;
                    cash -= buy_amount;
                    total_fees += fee_amount;
                    switches += 1;
                }
            }
            current_equity = auto_value(cash, &positions) + manual_value(&manual_positions);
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
        eq_series.push((timestamp, current_equity, nav, total_invested));
        monthly_map.insert(
            ym,
            (collect_held_assets(&positions, &manual_positions, &cash_fund), nav),
        );
    }

    let first_timestamp = timestamps[first_eval_idx];
    let last_timestamp = timestamps[last_eval_idx];
    let days = ((last_timestamp - first_timestamp) as f64 / 86_400_000.0).max(1.0);
    let final_equity = finite_or(eq_series.last().map(|row| row.1).unwrap_or(capital), capital);
    let final_nav = finite_or(eq_series.last().map(|row| row.2).unwrap_or(1.0), 1.0);
    let roi_pct = finite_or((final_equity - total_invested) / total_invested * 100.0, 0.0);
    let cagr_pct = finite_or(calc_cagr(final_nav, 1.0, days), -100.0);
    let yearly_input: Vec<(i32, f64, f64)> = eq_series
        .iter()
        .map(|(timestamp, equity, nav, _)| {
            let year = DateTime::from_timestamp_millis(*timestamp)
                .map(|date| date.year())
                .unwrap_or(0);
            (year, *equity, *nav)
        })
        .collect();
    let yearly = calc_yearly_rows_cf(&yearly_input, capital);

    let all_symbols: Vec<String> = cfg.assets.iter().map(|asset| asset.data_symbol.clone()).collect();
    let equal_buy_hold = eval_buy_hold(
        &all_symbols,
        &close_maps,
        &eval_timestamps,
        capital,
        &benchmark_fees,
        monthly_dca,
        &extra_deposits,
        days,
    )
    .ok_or_else(|| i18n("eng.crypto.errBenchmark", &[]))?;
    let primary_asset = cfg
        .asset(&cfg.benchmark_primary_id)
        .or_else(|| cfg.assets.first())
        .unwrap();
    let primary_symbols = vec![primary_asset.data_symbol.clone()];
    let primary_buy_hold = eval_buy_hold(
        &primary_symbols,
        &close_maps,
        &eval_timestamps,
        capital,
        &benchmark_fees,
        monthly_dca,
        &extra_deposits,
        days,
    );

    let raw_curve: Vec<CurvePoint> = eq_series
        .iter()
        .zip(equal_buy_hold.values.iter())
        .map(|((timestamp, equity, _, invested), (benchmark, _))| CurvePoint {
            label: timestamp_date(*timestamp),
            strategy: (equity * 100.0).round() / 100.0,
            benchmark: (benchmark * 100.0).round() / 100.0,
            invested: (invested * 100.0).round() / 100.0,
        })
        .collect();
    let curve = downsample_curve(raw_curve, 180);
    let mut benchmarks = vec![
        BenchmarkRow {
            name: format!("Crypto Spot Rotation Top-{top_k} ({cash_fund})"),
            final_eq: final_equity,
            roi_pct,
            cagr_pct,
            max_dd_pct: finite_or(max_dd_pct, 0.0),
            note: i18n(
                "eng.crypto.bhNoteFees",
                &[("n", switches.to_string()), ("fees", format!("{total_fees:.2}"))],
            ),
        },
        BenchmarkRow {
            name: i18n("eng.crypto.bhEqualName", &[]),
            final_eq: finite_or(equal_buy_hold.final_eq, 0.0),
            roi_pct: finite_or(equal_buy_hold.roi_pct, 0.0),
            cagr_pct: finite_or(equal_buy_hold.cagr_pct, -100.0),
            max_dd_pct: finite_or(equal_buy_hold.max_dd_pct, 0.0),
            note: i18n("eng.crypto.bhEqualNote", &[]),
        },
    ];
    if let Some(primary) = primary_buy_hold {
        benchmarks.push(BenchmarkRow {
            name: format!("Buy & Hold {}", primary_asset.id),
            final_eq: finite_or(primary.final_eq, 0.0),
            roi_pct: finite_or(primary.roi_pct, 0.0),
            cagr_pct: finite_or(primary.cagr_pct, -100.0),
            max_dd_pct: finite_or(primary.max_dd_pct, 0.0),
            note: asset_note(primary_asset),
        });
    }

    let regime_price = regime_series[last_eval_idx];
    let regime_ma_value = regime_ma[last_eval_idx].unwrap_or(0.0);
    let regime_bull = regime_price > regime_ma_value;
    let (live_scores, live_details) = calc_scores(
        cfg,
        &close_maps,
        &timestamps,
        last_eval_idx,
        bars_per_day,
    );
    let live_weights = select_weights(cfg, &live_scores, regime_bull, top_k, &allowed, &cash_fund);
    let mut score_rows: Vec<ScoreRow> = cfg
        .assets
        .iter()
        .filter_map(|asset| {
            let details = live_details.get(&asset.id)?;
            let avg_score = live_scores.get(&asset.id).copied()?;
            Some(ScoreRow {
                code: asset.id.clone(),
                raw_code: asset.id.clone(),
                master: asset.data_symbol.clone(),
                role: i18n(&asset.role_key, &[]),
                price: close_maps
                    .get(&asset.data_symbol)
                    .and_then(|map| map.get(&last_timestamp))
                    .copied()
                    .unwrap_or(0.0),
                returns_pct: details.iter().map(|value| value * 100.0).collect(),
                avg_score: avg_score * 100.0,
                selected: live_weights.contains_key(&asset.id),
                enabled: allowed.contains(asset.id.as_str()),
            })
        })
        .collect();
    score_rows.sort_by(|a, b| {
        b.avg_score
            .partial_cmp(&a.avg_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut targets: Vec<TargetAllocation> = live_weights
        .iter()
        .map(|(code, weight)| {
            let amount = capital * weight;
            if let Some(asset) = cfg.asset(code) {
                let price = close_maps
                    .get(&asset.data_symbol)
                    .and_then(|map| map.get(&last_timestamp))
                    .copied()
                    .unwrap_or(0.0);
                TargetAllocation {
                    code: code.clone(),
                    pct: weight * 100.0,
                    amount,
                    qty: if price > 0.0 { Some(amount / price) } else { None },
                    note: asset_note(asset),
                }
            } else {
                let note = cfg
                    .cash_options
                    .iter()
                    .find(|cash| &cash.id == code)
                    .map(cash_note)
                    .unwrap_or_else(|| i18n("eng.crypto.noteUsdt", &[]));
                TargetAllocation {
                    code: code.clone(),
                    pct: weight * 100.0,
                    amount,
                    qty: None,
                    note,
                }
            }
        })
        .collect();
    targets.sort_by(|a, b| b.pct.partial_cmp(&a.pct).unwrap_or(std::cmp::Ordering::Equal));
    let action_summary = targets
        .iter()
        .map(|target| {
            i18n(
                "eng.crypto.actionItem",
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
        i18n("eng.crypto.regimeBull", &[("k", top_k.to_string())])
    } else {
        i18n("eng.crypto.regimeBear", &[("cash", cash_fund.clone())])
    };
    let last_updated = DateTime::from_timestamp_millis(last_timestamp)
        .map(|date| date.format("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_default();

    Ok(CryptoResponse {
        schema_version: 2,
        market_id: cfg.id.clone(),
        strategy_name: format!("Crypto Spot Rotation Top-{top_k} ({cash_fund})"),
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
        start_date: timestamp_date(first_timestamp),
        end_date: timestamp_date(last_timestamp),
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
        last_updated,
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
