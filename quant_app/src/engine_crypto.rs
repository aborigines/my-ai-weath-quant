use std::collections::{BTreeMap, HashMap};
#[cfg(not(target_arch = "wasm32"))]
use std::path::Path;

use chrono::{DateTime, Datelike};
use serde::{Deserialize, Serialize};

use crate::common::{
    calc_cagr, calc_capital_plan, calc_yearly_rows, compute_ema, downsample_curve, BenchmarkRow,
    CapitalCalc, CryptoBar, CurvePoint, TargetAllocation, YearlyRow,
};
#[cfg(not(target_arch = "wasm32"))]
use crate::hive_csv::load_crypto_bars;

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
}

#[derive(Debug, Serialize)]
pub struct CryptoResponse {
    pub strategy_name: String,
    pub capital: f64,
    pub top_k: usize,
    pub rebal_days: usize,
    pub leverage: f64,
    pub borrow_apr: f64,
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

fn select_targets(scores: &HashMap<String, f64>, btc_bull: bool, top_k: usize) -> Vec<String> {
    let mut ranked: Vec<(&String, f64)> = scores
        .iter()
        .filter(|(_, &sc)| sc > 0.0)
        .filter(|(s, _)| btc_bull || s.as_str() == SAFE_ASSET)
        .map(|(s, &sc)| (s, sc))
        .collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    ranked.into_iter().take(top_k).map(|(s, _)| s.clone()).collect()
}

#[cfg(not(target_arch = "wasm32"))]
pub fn run_crypto(data_dir: &Path, q: &CryptoQuery) -> Result<CryptoResponse, String> {
    let all_bars = load_crypto_bars(data_dir)?;
    run_crypto_bars(all_bars, q)
}

pub fn run_crypto_bars(all_bars: Vec<CryptoBar>, q: &CryptoQuery) -> Result<CryptoResponse, String> {
    let capital = q.capital.unwrap_or(1000.0).max(10.0);
    let top_k = q.top_k.unwrap_or(2).clamp(1, CRYPTO_SYMBOLS.len());
    let rebal_days = q.rebal_days.unwrap_or(7).clamp(1, 90);
    let leverage = q.leverage.unwrap_or(1.0).max(1.0);
    let borrow_apr = q.borrow_apr.unwrap_or(12.0).max(0.0);
    let target_daily = q.target_daily.unwrap_or(30.0).max(1.0);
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

    let rebal_bars = rebal_days * BARS_PER_DAY_4H;
    let fee = 0.001_f64;
    let bar_rate = (borrow_apr / 100.0) / (365.25 * BARS_PER_DAY_4H as f64);

    let mut cash = capital;
    let mut debt = 0.0_f64;
    let mut pos: HashMap<String, f64> = HashMap::new();
    let mut peak = capital;
    let mut max_dd_pct = 0.0_f64;
    let mut switches = 0_usize;
    let mut total_interest = 0.0_f64;
    let mut liq_count = 0_usize;
    let mut liq_dates = Vec::new();

    let mut eq_series: Vec<(i64, f64)> = Vec::with_capacity(timestamps.len() - warmup);

    for i in warmup..timestamps.len() {
        let t = timestamps[i];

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

        let mut cur_eq = (cash
            + pos
                .iter()
                .map(|(s, &qty)| qty * close_maps[s][&t])
                .sum::<f64>()
            - debt)
            .max(0.0);

        if (i - warmup) % rebal_bars == 0 && cur_eq > 10.0 {
            let (scores, _) = calc_scores(&close_maps, &timestamps, i);
            let btc_bull = close_maps["BTCUSDT"][&t] > btc_ema[i].unwrap_or(f64::MAX);
            let targets = select_targets(&scores, btc_bull, top_k);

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
                cur_eq = (cash
                    + pos
                        .iter()
                        .map(|(s, &qty)| qty * close_maps[s][&t])
                        .sum::<f64>()
                    - debt)
                    .max(0.0);
                let mut per_slot = (cur_eq * leverage) / targets.len() as f64;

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

                cur_eq = (cash
                    + pos
                        .iter()
                        .map(|(s, &qty)| qty * close_maps[s][&t])
                        .sum::<f64>()
                    - debt)
                    .max(0.0);
                per_slot = (cur_eq * leverage) / targets.len() as f64;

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

            cur_eq = (cash
                + pos
                    .iter()
                    .map(|(s, &qty)| qty * close_maps[s][&t])
                    .sum::<f64>()
                - debt)
                .max(0.0);
        }

        peak = peak.max(cur_eq);
        let dd_pct = if peak > 0.0 {
            (peak - cur_eq) / peak * 100.0
        } else {
            100.0
        };
        max_dd_pct = max_dd_pct.max(dd_pct);
        eq_series.push((t, cur_eq));
    }

    let days = ((timestamps.last().unwrap() - timestamps[warmup]) as f64 / 86_400_000.0).max(1.0);
    let final_eq = eq_series.last().map(|x| x.1).unwrap_or(capital);
    let roi_pct = (final_eq - capital) / capital * 100.0;
    let cagr_pct = calc_cagr(final_eq, capital, days);

    // Equal-weight 6-coin Buy & Hold benchmark over identical window
    let t0 = timestamps[warmup];
    let per_bh = (capital / CRYPTO_SYMBOLS.len() as f64) * (1.0 - fee);
    let bh_qty: Vec<(&str, f64)> = CRYPTO_SYMBOLS
        .iter()
        .map(|&s| (s, per_bh / close_maps[s][&t0]))
        .collect();
    let mut bh_peak = capital;
    let mut bh_mdd = 0.0_f64;
    let mut bh_vals = Vec::with_capacity(eq_series.len());
    for &(t, _) in &eq_series {
        let v: f64 = bh_qty
            .iter()
            .map(|&(s, qty)| qty * close_maps[s][&t])
            .sum();
        bh_peak = bh_peak.max(v);
        bh_mdd = bh_mdd.max((bh_peak - v) / bh_peak * 100.0);
        bh_vals.push(v);
    }
    let bh_final = *bh_vals.last().unwrap_or(&capital);
    let bh_roi_pct = (bh_final - capital) / capital * 100.0;
    let bh_cagr_pct = calc_cagr(bh_final, capital, days);

    let yearly_input: Vec<(i32, f64)> = eq_series
        .iter()
        .map(|&(t, eq)| {
            let yr = DateTime::from_timestamp_millis(t)
                .map(|d| d.year())
                .unwrap_or(2026);
            (yr, eq)
        })
        .collect();
    let yearly = calc_yearly_rows(&yearly_input, capital);

    let raw_curve: Vec<CurvePoint> = eq_series
        .iter()
        .zip(bh_vals.iter())
        .map(|(&(t, s_eq), &b_eq)| {
            let lbl = DateTime::from_timestamp_millis(t)
                .map(|d| d.format("%Y-%m-%d").to_string())
                .unwrap_or_default();
            CurvePoint {
                label: lbl,
                strategy: (s_eq * 100.0).round() / 100.0,
                benchmark: (b_eq * 100.0).round() / 100.0,
            }
        })
        .collect();
    let curve = downsample_curve(raw_curve, 180);

    // Live signal at latest bar
    let last_idx = timestamps.len() - 1;
    let last_t = timestamps[last_idx];
    let last_updated = DateTime::from_timestamp_millis(last_t)
        .map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_default();
    let btc_price = close_maps["BTCUSDT"][&last_t];
    let btc_ema200 = btc_ema[last_idx].unwrap_or(0.0);
    let btc_bull = btc_price > btc_ema200;
    let (live_scores, live_details) = calc_scores(&close_maps, &timestamps, last_idx);
    let live_targets = select_targets(&live_scores, btc_bull, top_k);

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
            code: "USDT (เงินสด)".to_string(),
            pct: 100.0,
            amount: capital,
            qty: None,
            note: if leverage > 1.0 {
                "ขายเหรียญทั้งหมด + กด Repay คืนหนี้ให้เป็น 0 เพื่อหยุดดอกเบี้ย".to_string()
            } else {
                "ยังไม่มีเหรียญใดโมเมนตัมเป็นบวก — พักเงินสด 100%".to_string()
            },
        });
        if leverage > 1.0 {
            "ขายเหรียญทั้งหมด + กด Repay คืนหนี้ USDT เป็น 0 แล้วถือ USDT 100%".to_string()
        } else {
            "ถือเงินสด USDT 100% — รอจังหวะตลาดพลิกกลับ".to_string()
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
                    format!("Borrow เพิ่ม ${:.0} (ซื้อรวม ${:.0})", capital * (leverage - 1.0), gross)
                } else {
                    "Spot 1x".to_string()
                },
            });
        }
        format!("ถือ {} ({:.0}% ต่อตัว)", live_targets.join(" + "), pct)
    };

    let warning = if liq_count > 0 || leverage > 1.5 {
        Some(format!(
            "Leverage {:.1}x เสี่ยงสูงเกินไป (เพดานแนะนำสำหรับ Cross Margin Rotation คือไม่เกิน 1.5x)",
            leverage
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
            note: format!("สลับ {switches} ครั้ง"),
        },
        BenchmarkRow {
            name: "Buy & Hold (6 เหรียญเท่ากัน)".to_string(),
            final_eq: bh_final,
            roi_pct: bh_roi_pct,
            cagr_pct: bh_cagr_pct,
            max_dd_pct: bh_mdd,
            note: "ถือ Spot กระจาย 6 ตัว".to_string(),
        },
    ];

    let regime_text = if btc_bull {
        format!("ขาขึ้น (BTC > EMA200 -> ถือ Top-{top_k} เหรียญบวก)")
    } else {
        format!("ขาลง/ป้องกันตัว (BTC <= EMA200 -> หนีเข้า {SAFE_ASSET} หรือ USDT)")
    };

    Ok(CryptoResponse {
        strategy_name: format!(
            "Crypto Momentum Rotation Top-{top_k} ({:.1}x | ทุก {rebal_days} วัน)",
            leverage
        ),
        capital,
        top_k,
        rebal_days,
        leverage,
        borrow_apr,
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
    })
}
