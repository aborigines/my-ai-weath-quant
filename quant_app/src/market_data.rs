use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, Utc};
use reqwest::Client;
use serde_json::Value;

use crate::hive_csv::{
    has_crypto_symbol, has_daily_symbol, upsert_crypto_bars, upsert_daily_bars, CryptoBar, DailyBar,
};

fn val_to_f64(v: &Value) -> Option<f64> {
    if let Some(n) = v.as_f64() {
        Some(n)
    } else if let Some(s) = v.as_str() {
        s.parse::<f64>().ok()
    } else {
        None
    }
}

pub async fn ensure_crypto_data(
    client: &Client,
    data_dir: &Path,
    symbols: &[&str],
    years: f64,
    force: bool,
) -> Result<(), String> {
    let now_ms = Utc::now().timestamp_millis();
    let lookback_ms = (years * 365.25 * 86_400_000.0).round() as i64;
    let start_ms = now_ms - lookback_ms;

    for &raw_sym in symbols {
        let sym = raw_sym.to_uppercase();
        if !force && has_crypto_symbol(data_dir, &sym) {
            continue;
        }

        let mut cursor_ms = start_ms;
        let mut by_ts: BTreeMap<i64, CryptoBar> = BTreeMap::new();

        while cursor_ms < now_ms {
            let url = format!(
                "https://data-api.binance.vision/api/v3/klines?symbol={}&interval=4h&startTime={}&endTime={}&limit=1000",
                sym, cursor_ms, now_ms
            );
            let resp = client
                .get(&url)
                .send()
                .await
                .map_err(|e| format!("Binance HTTP error for {sym}: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Binance API {} for {sym}", resp.status()));
            }
            let rows: Vec<Vec<Value>> = resp
                .json()
                .await
                .map_err(|e| format!("Binance JSON parse error for {sym}: {e}"))?;

            if rows.is_empty() {
                break;
            }

            let mut last_ts = cursor_ms;
            for k in &rows {
                if k.len() < 6 {
                    continue;
                }
                let Some(ts_ms) = k[0].as_i64() else {
                    continue;
                };
                let (Some(o), Some(h), Some(l), Some(c), Some(v)) = (
                    val_to_f64(&k[1]),
                    val_to_f64(&k[2]),
                    val_to_f64(&k[3]),
                    val_to_f64(&k[4]),
                    val_to_f64(&k[5]),
                ) else {
                    continue;
                };
                let Some(dt) = DateTime::from_timestamp_millis(ts_ms) else {
                    continue;
                };
                let dt_utc = dt.format("%Y-%m-%d %H:%M").to_string();
                by_ts.insert(
                    ts_ms,
                    CryptoBar {
                        symbol: sym.clone(),
                        ts_ms,
                        dt_utc,
                        open: o,
                        high: h,
                        low: l,
                        close: c,
                        volume: v,
                    },
                );
                if ts_ms > last_ts {
                    last_ts = ts_ms;
                }
            }

            if rows.len() < 1000 {
                break;
            }
            cursor_ms = last_ts + 1;
            tokio::time::sleep(Duration::from_millis(60)).await;
        }

        if by_ts.is_empty() {
            return Err(format!("No Binance candles returned for {sym}"));
        }
        let sorted_bars: Vec<CryptoBar> = by_ts.into_values().collect();
        upsert_crypto_bars(data_dir, &sym, &sorted_bars)?;
    }

    Ok(())
}

pub async fn ensure_yahoo_data(
    client: &Client,
    data_dir: &Path,
    lake_name: &str,
    symbols: &[&str],
    start_date: &str,
    force: bool,
) -> Result<(), String> {
    let start_naive = NaiveDate::parse_from_str(start_date, "%Y-%m-%d")
        .map_err(|e| format!("Invalid start_date {start_date}: {e}"))?;
    let p1 = start_naive
        .and_hms_opt(0, 0, 0)
        .ok_or_else(|| "Invalid hms".to_string())?
        .and_utc()
        .timestamp();
    let p2 = Utc::now().timestamp();

    for &raw_sym in symbols {
        let sym = raw_sym.to_uppercase();
        if !force && has_daily_symbol(data_dir, lake_name, &sym) {
            continue;
        }

        let encoded = sym.replace('=', "%3D");
        let url = format!(
            "https://query1.finance.yahoo.com/v8/finance/chart/{}?period1={}&period2={}&interval=1d&events=div,splits",
            encoded, p1, p2
        );
        let resp = client
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Yahoo HTTP error for {sym}: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Yahoo API {} for {sym}", resp.status()));
        }
        let payload: Value = resp
            .json()
            .await
            .map_err(|e| format!("Yahoo JSON error for {sym}: {e}"))?;

        let result0 = payload
            .pointer("/chart/result/0")
            .ok_or_else(|| format!("Empty Yahoo chart result for {sym}"))?;

        let timestamps = result0
            .get("timestamp")
            .and_then(|v| v.as_array())
            .ok_or_else(|| format!("Missing timestamps for {sym}"))?;
        let quote0 = result0
            .pointer("/indicators/quote/0")
            .ok_or_else(|| format!("Missing quote block for {sym}"))?;

        let opens = quote0.get("open").and_then(|v| v.as_array());
        let highs = quote0.get("high").and_then(|v| v.as_array());
        let lows = quote0.get("low").and_then(|v| v.as_array());
        let closes = quote0
            .get("close")
            .and_then(|v| v.as_array())
            .ok_or_else(|| format!("Missing closes for {sym}"))?;
        let volumes = quote0.get("volume").and_then(|v| v.as_array());
        let adjcloses = result0
            .pointer("/indicators/adjclose/0/adjclose")
            .and_then(|v| v.as_array());

        let mut by_date: BTreeMap<String, DailyBar> = BTreeMap::new();
        for (i, ts_val) in timestamps.iter().enumerate() {
            let Some(ts) = ts_val.as_i64() else {
                continue;
            };
            let Some(c_val) = closes.get(i).and_then(val_to_f64) else {
                continue;
            };
            let adj_val = adjcloses
                .and_then(|a| a.get(i))
                .and_then(val_to_f64)
                .unwrap_or(c_val);
            let o_val = opens.and_then(|a| a.get(i)).and_then(val_to_f64).unwrap_or(c_val);
            let h_val = highs.and_then(|a| a.get(i)).and_then(val_to_f64).unwrap_or(c_val);
            let l_val = lows.and_then(|a| a.get(i)).and_then(val_to_f64).unwrap_or(c_val);
            let v_val = volumes.and_then(|a| a.get(i)).and_then(val_to_f64).unwrap_or(0.0);

            let Some(dt) = DateTime::from_timestamp(ts, 0) else {
                continue;
            };
            let date_utc = dt.format("%Y-%m-%d").to_string();
            by_date.insert(
                date_utc.clone(),
                DailyBar {
                    symbol: sym.clone(),
                    date_utc,
                    open: o_val,
                    high: h_val,
                    low: l_val,
                    close: c_val,
                    adj_close: adj_val,
                    volume: v_val,
                },
            );
        }

        if by_date.is_empty() {
            return Err(format!("No valid Yahoo daily bars for {sym}"));
        }
        let sorted_bars: Vec<DailyBar> = by_date.into_values().collect();
        upsert_daily_bars(data_dir, lake_name, &sym, &sorted_bars)?;
        tokio::time::sleep(Duration::from_millis(80)).await;
    }

    Ok(())
}
