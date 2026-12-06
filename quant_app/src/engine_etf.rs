use std::collections::{BTreeMap, HashMap};
#[cfg(not(target_arch = "wasm32"))]
use std::path::Path;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use crate::common::{
    calc_cagr, calc_capital_plan, calc_yearly_rows, compute_sma, downsample_curve, BenchmarkRow,
    CapitalCalc, CurvePoint, DailyBar, TargetAllocation, YearlyRow,
};
#[cfg(not(target_arch = "wasm32"))]
use crate::hive_csv::load_daily_bars;

pub const ETF_SYMBOLS: [&str; 7] = ["VTI", "QQQ", "GLD", "TLT", "SHLD", "XLE", "SGOV"];
const CORE_ETFS: [&str; 6] = ["VTI", "QQQ", "GLD", "TLT", "XLE", "SGOV"];
const RISK_ETFS: [&str; 6] = ["VTI", "QQQ", "GLD", "TLT", "SHLD", "XLE"];
const DEFENSIVE_ETFS: [&str; 4] = ["GLD", "TLT", "SHLD", "XLE"];
const LOOKBACKS: [usize; 3] = [21, 63, 126];

#[derive(Debug, Deserialize)]
pub struct EtfQuery {
    pub capital: Option<f64>,
    pub top_k: Option<usize>,
    pub fee: Option<f64>,
    pub target_daily: Option<f64>,
    pub start_date: Option<String>,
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
}

#[derive(Debug, Serialize)]
pub struct EtfResponse {
    pub strategy_name: String,
    pub capital: f64,
    pub top_k: usize,
    pub start_date: String,
    pub end_date: String,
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

fn select_etf_weights(scores: &HashMap<String, f64>, bull: bool, top_k: usize) -> HashMap<String, f64> {
    let hurdle = scores.get("SGOV").copied().unwrap_or(0.0);
    let mut cands: Vec<(&str, f64)> = RISK_ETFS
        .iter()
        .filter_map(|&s| {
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
    if rem > 1e-6 {
        weights.insert("SGOV".to_string(), rem);
    }
    weights
}

fn eval_bh(
    adj_map: &HashMap<String, f64>,
    eval_dates: &[String],
    capital: f64,
    fee: f64,
) -> Option<(f64, f64, f64, f64, String)> {
    let sub: Vec<&String> = eval_dates.iter().filter(|d| adj_map.contains_key(*d)).collect();
    if sub.len() < 2 {
        return None;
    }
    let d0 = sub[0];
    let qty = (capital * (1.0 - fee)) / adj_map[d0];
    let mut peak = capital;
    let mut mdd = 0.0_f64;
    let mut final_eq = capital;
    for &d in &sub {
        let eq = qty * adj_map[d];
        peak = peak.max(eq);
        mdd = mdd.max((peak - eq) / peak * 100.0);
        final_eq = eq;
    }
    let first_dt = NaiveDate::parse_from_str(d0, "%Y-%m-%d").ok()?;
    let last_dt = NaiveDate::parse_from_str(sub.last().unwrap(), "%Y-%m-%d").ok()?;
    let days = ((last_dt - first_dt).num_days().max(1)) as f64;
    Some((
        final_eq,
        (final_eq - capital) / capital * 100.0,
        calc_cagr(final_eq, capital, days),
        mdd,
        d0.clone(),
    ))
}

#[cfg(not(target_arch = "wasm32"))]
pub fn run_etf(data_dir: &Path, q: &EtfQuery) -> Result<EtfResponse, String> {
    let bars = load_daily_bars(data_dir, "etf")?;
    run_etf_bars(bars, q)
}

pub fn run_etf_bars(bars: Vec<DailyBar>, q: &EtfQuery) -> Result<EtfResponse, String> {
    let capital = q.capital.unwrap_or(1000.0).max(10.0);
    let top_k = q.top_k.unwrap_or(2).clamp(1, RISK_ETFS.len());
    let fee = q.fee.unwrap_or(0.0005).max(0.0);
    let target_daily = q.target_daily.unwrap_or(30.0).max(1.0);
    let start_date = q.start_date.clone().unwrap_or_else(|| "2022-01-01".to_string());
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

    let eval_indices: Vec<usize> = (warmup..dates.len())
        .filter(|&i| dates[i] >= start_date)
        .collect();
    if eval_indices.is_empty() {
        return Err(format!("No dates >= {start_date} after warmup"));
    }
    let eval_dates: Vec<String> = eval_indices.iter().map(|&i| dates[i].clone()).collect();

    let mut rebal_dates = HashMap::new();
    let mut prev_ym = String::new();
    for d in &eval_dates {
        let ym = &d[..7];
        if ym != prev_ym {
            rebal_dates.insert(d.clone(), ());
            prev_ym = ym.to_string();
        }
    }

    let mut cash = capital;
    let mut pos: HashMap<String, f64> = HashMap::new();
    let mut peak = capital;
    let mut max_dd_pct = 0.0_f64;
    let mut switches = 0_usize;
    let mut eq_series: Vec<(String, f64)> = Vec::with_capacity(eval_indices.len());

    for &i in &eval_indices {
        let d = &dates[i];
        let mut cur_eq = cash
            + pos
                .iter()
                .map(|(s, &u)| u * adj_maps[s][d])
                .sum::<f64>();

        if rebal_dates.contains_key(d) {
            let (scores, _) = calc_etf_scores(&adj_maps, &dates, i);
            let bull = adj_maps["VTI"][d] > regime_sma[i].unwrap_or(f64::MAX);
            let weights = select_etf_weights(&scores, bull, top_k);

            let held: Vec<String> = pos.keys().cloned().collect();
            for s in held {
                if !weights.contains_key(&s) {
                    let u = pos.remove(&s).unwrap_or(0.0);
                    cash += u * adj_maps[&s][d] * (1.0 - fee);
                    switches += 1;
                }
            }

            cur_eq = cash
                + pos
                    .iter()
                    .map(|(s, &u)| u * adj_maps[s][d])
                    .sum::<f64>();
            for (s, &w) in &weights {
                let px = adj_maps[s][d];
                let have = pos.get(s).copied().unwrap_or(0.0) * px;
                let diff = cur_eq * w - have;
                if diff < -1.0 {
                    let su = (-diff) / px;
                    *pos.entry(s.clone()).or_insert(0.0) -= su;
                    cash += su * px * (1.0 - fee);
                    switches += 1;
                }
            }

            cur_eq = cash
                + pos
                    .iter()
                    .map(|(s, &u)| u * adj_maps[s][d])
                    .sum::<f64>();
            for (s, &w) in &weights {
                let px = adj_maps[s][d];
                let have = pos.get(s).copied().unwrap_or(0.0) * px;
                let diff = cur_eq * w - have;
                if diff > 1.0 && cash > 1.0 {
                    let ba = cash.min(diff);
                    *pos.entry(s.clone()).or_insert(0.0) += (ba * (1.0 - fee)) / px;
                    cash -= ba;
                    switches += 1;
                }
            }

            cur_eq = cash
                + pos
                    .iter()
                    .map(|(s, &u)| u * adj_maps[s][d])
                    .sum::<f64>();
        }

        peak = peak.max(cur_eq);
        max_dd_pct = max_dd_pct.max((peak - cur_eq) / peak * 100.0);
        eq_series.push((d.clone(), cur_eq));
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
    let roi_pct = (final_eq - capital) / capital * 100.0;
    let cagr_pct = calc_cagr(final_eq, capital, days);

    let yearly_input: Vec<(i32, f64)> = eq_series
        .iter()
        .map(|(d, eq)| (d[..4].parse::<i32>().unwrap_or(2026), *eq))
        .collect();
    let yearly = calc_yearly_rows(&yearly_input, capital);

    let vti_q = (capital * (1.0 - fee)) / adj_maps["VTI"][&eval_dates[0]];
    let raw_curve: Vec<CurvePoint> = eq_series
        .iter()
        .map(|(d, eq)| CurvePoint {
            label: d.clone(),
            strategy: (*eq * 100.0).round() / 100.0,
            benchmark: (vti_q * adj_maps["VTI"][d] * 100.0).round() / 100.0,
        })
        .collect();
    let curve = downsample_curve(raw_curve, 180);

    let mut benchmarks = vec![BenchmarkRow {
        name: format!("ETF Rotation Top-{top_k}"),
        final_eq,
        roi_pct,
        cagr_pct,
        max_dd_pct,
        note: format!("ปรับ {switches} ครั้ง"),
    }];
    for (name, sym, note) in [
        ("Buy & Hold SHLD*", "SHLD", "Global X Defense Tech"),
        ("Buy & Hold XLE", "XLE", "US Energy Sector"),
        ("Buy & Hold QQQ", "QQQ", "Nasdaq-100 Total Return"),
        ("Buy & Hold VTI", "VTI", "Total US Market"),
        ("Hold SGOV (T-Bill)", "SGOV", "พันธบัตรสหรัฐฯ ระยะสั้น"),
    ] {
        if let Some((fe, r, c, m, st_d)) = eval_bh(&adj_maps[sym], &eval_dates, capital, fee) {
            let full_note = if st_d != eval_dates[0] {
                format!("{note} (เริ่ม {st_d})")
            } else {
                note.to_string()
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

    let last_idx = dates.len() - 1;
    let last_d = &dates[last_idx];
    let vti_close = close_maps["VTI"][last_d];
    let vti_adj = adj_maps["VTI"][last_d];
    let vti_sma200 = regime_sma[last_idx].unwrap_or(0.0);
    let vti_bull = vti_adj > vti_sma200;
    let (live_scores, live_details) = calc_etf_scores(&adj_maps, &dates, last_idx);
    let live_weights = select_etf_weights(&live_scores, vti_bull, top_k);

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
                    "พักเงินกินดอก T-Bill".to_string()
                } else {
                    "ถือ ETF เป้าหมายรายเดือน".to_string()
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
        format!("ขาขึ้น (VTI > SMA200 -> ถือ Top-{top_k} ที่ชนะ SGOV)")
    } else {
        "ขาลง/ป้องกันตัว (VTI <= SMA200 -> ถือได้เฉพาะ GLD/SHLD/TLT/XLE ที่ชนะ SGOV หรือพักใน SGOV)"
            .to_string()
    };

    Ok(EtfResponse {
        strategy_name: format!("US ETF + Wartime Rotation Top-{top_k}"),
        capital,
        top_k,
        start_date: eval_dates[0].clone(),
        end_date: eval_dates.last().unwrap().clone(),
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
    })
}
