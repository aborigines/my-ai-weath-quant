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
}

#[derive(Clone, Debug, Serialize)]
pub struct CapitalCalc {
    pub target_daily: f64,
    pub cagr_raw_pct: f64,
    pub cagr_cons_pct: f64,
    pub cap_raw_365: f64,
    pub cap_cons_250: f64,
    pub cap_cons_365: f64,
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

pub fn calc_yearly_rows(series: &[(i32, f64)], initial_capital: f64) -> Vec<YearlyRow> {
    let mut by_year: BTreeMap<i32, Vec<f64>> = BTreeMap::new();
    for &(yr, eq) in series {
        by_year.entry(yr).or_default().push(eq);
    }
    let mut out = Vec::new();
    let mut prev_end = initial_capital;
    for (yr, vals) in by_year {
        let start_v = prev_end;
        let end_v = *vals.last().unwrap_or(&start_v);
        let ret_pct = if start_v > 0.0 {
            (end_v / start_v - 1.0) * 100.0
        } else {
            0.0
        };
        let mut peak = start_v;
        let mut dd = 0.0_f64;
        for &v in &vals {
            peak = peak.max(v);
            if peak > 0.0 {
                dd = dd.max((peak - v) / peak * 100.0);
            }
        }
        out.push(YearlyRow {
            year: yr,
            start_eq: start_v,
            end_eq: end_v,
            ret_pct,
            max_dd_pct: dd,
        });
        prev_end = end_v;
    }
    out
}

pub fn calc_capital_plan(cagr_pct: f64, target_daily: f64) -> CapitalCalc {
    let cagr = cagr_pct / 100.0;
    let cons_cagr = cagr * 0.70;
    let annual_365 = target_daily * 365.0;
    let annual_250 = target_daily * 250.0;
    let (cap_raw_365, cap_cons_250, cap_cons_365) = if cagr > 0.0 && cons_cagr > 0.0 {
        (
            annual_365 / cagr,
            annual_250 / cons_cagr,
            annual_365 / cons_cagr,
        )
    } else {
        (0.0, 0.0, 0.0)
    };
    CapitalCalc {
        target_daily,
        cagr_raw_pct: cagr_pct,
        cagr_cons_pct: cons_cagr * 100.0,
        cap_raw_365,
        cap_cons_250,
        cap_cons_365,
    }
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
