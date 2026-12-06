use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

pub use crate::common::{CryptoBar, DailyBar};

pub fn crypto_lake_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("crypto").join("interval=4h")
}

pub fn daily_lake_dir(data_dir: &Path, lake_name: &str) -> PathBuf {
    data_dir.join(lake_name).join("interval=1d")
}

fn collect_csv_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(years) = fs::read_dir(dir) else {
        return out;
    };
    for yr_ent in years.flatten() {
        let yr_path = yr_ent.path();
        if !yr_path.is_dir() {
            continue;
        }
        let Ok(months) = fs::read_dir(&yr_path) else {
            continue;
        };
        for mo_ent in months.flatten() {
            let mo_path = mo_ent.path();
            if !mo_path.is_dir() {
                continue;
            }
            let Ok(files) = fs::read_dir(&mo_path) else {
                continue;
            };
            for f_ent in files.flatten() {
                let fp = f_ent.path();
                if fp.is_file() && fp.extension().and_then(|e| e.to_str()) == Some("csv") {
                    out.push(fp);
                }
            }
        }
    }
    out.sort();
    out
}

pub fn count_partitions(data_dir: &Path) -> (usize, usize, usize) {
    (
        collect_csv_files(&crypto_lake_dir(data_dir)).len(),
        collect_csv_files(&daily_lake_dir(data_dir, "wealthx")).len(),
        collect_csv_files(&daily_lake_dir(data_dir, "etf")).len(),
    )
}

pub fn load_crypto_bars(data_dir: &Path) -> Result<Vec<CryptoBar>, String> {
    let dir = crypto_lake_dir(data_dir);
    let mut out = Vec::new();
    for path in collect_csv_files(&dir) {
        let f = File::open(&path).map_err(|e| format!("open {}: {e}", path.display()))?;
        let reader = BufReader::new(f);
        for (idx, line_res) in reader.lines().enumerate() {
            let line = line_res.map_err(|e| format!("read {}: {e}", path.display()))?;
            if idx == 0 || line.trim().is_empty() {
                continue;
            }
            let cols: Vec<&str> = line.split(',').collect();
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
    }
    Ok(out)
}

pub fn has_crypto_symbol(data_dir: &Path, symbol: &str) -> bool {
    let dir = crypto_lake_dir(data_dir);
    let target = symbol.to_uppercase();
    for path in collect_csv_files(&dir) {
        let Ok(f) = File::open(&path) else {
            continue;
        };
        let reader = BufReader::new(f);
        for (idx, line_res) in reader.lines().enumerate() {
            if idx == 0 {
                continue;
            }
            if let Ok(line) = line_res {
                if let Some(sym) = line.split(',').next() {
                    if sym == target {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub fn upsert_crypto_bars(data_dir: &Path, symbol: &str, new_bars: &[CryptoBar]) -> Result<(), String> {
    let dir = crypto_lake_dir(data_dir);
    let target = symbol.to_uppercase();
    let existing = if dir.exists() {
        load_crypto_bars(data_dir)?
    } else {
        Vec::new()
    };

    let mut by_month: BTreeMap<(String, String), Vec<CryptoBar>> = BTreeMap::new();
    for bar in existing.into_iter().filter(|b| b.symbol != target) {
        if bar.dt_utc.len() >= 7 {
            let yr = bar.dt_utc[0..4].to_string();
            let mo = bar.dt_utc[5..7].to_string();
            by_month.entry((yr, mo)).or_default().push(bar);
        }
    }
    for bar in new_bars {
        if bar.dt_utc.len() >= 7 {
            let yr = bar.dt_utc[0..4].to_string();
            let mo = bar.dt_utc[5..7].to_string();
            by_month.entry((yr, mo)).or_default().push(bar.clone());
        }
    }

    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    for ((yr, mo), mut rows) in by_month {
        rows.sort_by(|a, b| a.ts_ms.cmp(&b.ts_ms).then_with(|| a.symbol.cmp(&b.symbol)));
        let month_dir = dir.join(format!("year={yr}")).join(format!("month={mo}"));
        fs::create_dir_all(&month_dir).map_err(|e| format!("mkdir {}: {e}", month_dir.display()))?;
        let out_path = month_dir.join(format!("klines_{yr}-{mo}.csv"));
        let f = File::create(&out_path).map_err(|e| format!("create {}: {e}", out_path.display()))?;
        let mut w = BufWriter::new(f);
        writeln!(w, "symbol,timestamp_ms,datetime_utc,open,high,low,close,volume")
            .map_err(|e| format!("write header: {e}"))?;
        for r in rows {
            writeln!(
                w,
                "{},{},{},{},{},{},{},{}",
                r.symbol, r.ts_ms, r.dt_utc, r.open, r.high, r.low, r.close, r.volume
            )
            .map_err(|e| format!("write row: {e}"))?;
        }
    }
    Ok(())
}

pub fn load_daily_bars(data_dir: &Path, lake_name: &str) -> Result<Vec<DailyBar>, String> {
    let dir = daily_lake_dir(data_dir, lake_name);
    let mut out = Vec::new();
    for path in collect_csv_files(&dir) {
        let f = File::open(&path).map_err(|e| format!("open {}: {e}", path.display()))?;
        let reader = BufReader::new(f);
        for (idx, line_res) in reader.lines().enumerate() {
            let line = line_res.map_err(|e| format!("read {}: {e}", path.display()))?;
            if idx == 0 || line.trim().is_empty() {
                continue;
            }
            let cols: Vec<&str> = line.split(',').collect();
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
    }
    Ok(out)
}

pub fn has_daily_symbol(data_dir: &Path, lake_name: &str, symbol: &str) -> bool {
    let dir = daily_lake_dir(data_dir, lake_name);
    let target = symbol.to_uppercase();
    for path in collect_csv_files(&dir) {
        let Ok(f) = File::open(&path) else {
            continue;
        };
        let reader = BufReader::new(f);
        for (idx, line_res) in reader.lines().enumerate() {
            if idx == 0 {
                continue;
            }
            if let Ok(line) = line_res {
                if let Some(sym) = line.split(',').next() {
                    if sym == target {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub fn upsert_daily_bars(
    data_dir: &Path,
    lake_name: &str,
    symbol: &str,
    new_bars: &[DailyBar],
) -> Result<(), String> {
    let dir = daily_lake_dir(data_dir, lake_name);
    let target = symbol.to_uppercase();
    let existing = if dir.exists() {
        load_daily_bars(data_dir, lake_name)?
    } else {
        Vec::new()
    };

    let mut by_month: BTreeMap<(String, String), Vec<DailyBar>> = BTreeMap::new();
    for bar in existing.into_iter().filter(|b| b.symbol != target) {
        if bar.date_utc.len() >= 7 {
            let yr = bar.date_utc[0..4].to_string();
            let mo = bar.date_utc[5..7].to_string();
            by_month.entry((yr, mo)).or_default().push(bar);
        }
    }
    for bar in new_bars {
        if bar.date_utc.len() >= 7 {
            let yr = bar.date_utc[0..4].to_string();
            let mo = bar.date_utc[5..7].to_string();
            by_month.entry((yr, mo)).or_default().push(bar.clone());
        }
    }

    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    for ((yr, mo), mut rows) in by_month {
        rows.sort_by(|a, b| {
            a.date_utc
                .cmp(&b.date_utc)
                .then_with(|| a.symbol.cmp(&b.symbol))
        });
        let month_dir = dir.join(format!("year={yr}")).join(format!("month={mo}"));
        fs::create_dir_all(&month_dir).map_err(|e| format!("mkdir {}: {e}", month_dir.display()))?;
        let out_path = month_dir.join(format!("prices_{yr}-{mo}.csv"));
        let f = File::create(&out_path).map_err(|e| format!("create {}: {e}", out_path.display()))?;
        let mut w = BufWriter::new(f);
        writeln!(w, "symbol,date_utc,open,high,low,close,adj_close,volume")
            .map_err(|e| format!("write header: {e}"))?;
        for r in rows {
            writeln!(
                w,
                "{},{},{},{},{},{},{},{}",
                r.symbol, r.date_utc, r.open, r.high, r.low, r.close, r.adj_close, r.volume
            )
            .map_err(|e| format!("write row: {e}"))?;
        }
    }
    Ok(())
}

pub fn latest_daily_close(data_dir: &Path, lake_name: &str, symbol: &str) -> Option<(String, f64)> {
    let dir = daily_lake_dir(data_dir, lake_name);
    let target = symbol.to_uppercase();
    for path in collect_csv_files(&dir).into_iter().rev() {
        let Ok(f) = File::open(&path) else {
            continue;
        };
        let reader = BufReader::new(f);
        let mut best: Option<(String, f64)> = None;
        for (idx, line_res) in reader.lines().enumerate() {
            if idx == 0 {
                continue;
            }
            let Ok(line) = line_res else {
                continue;
            };
            if line.trim().is_empty() {
                continue;
            }
            let cols: Vec<&str> = line.split(',').collect();
            if cols.len() < 6 || cols[0] != target {
                continue;
            }
            let Ok(close) = cols[5].parse::<f64>() else {
                continue;
            };
            if close <= 0.0 {
                continue;
            }
            let date_utc = cols[1].to_string();
            if best.as_ref().is_none_or(|(d, _)| date_utc > *d) {
                best = Some((date_utc, close));
            }
        }
        if best.is_some() {
            return best;
        }
    }
    None
}
