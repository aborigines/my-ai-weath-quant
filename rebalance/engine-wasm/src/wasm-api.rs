use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;

use crate::common::{parse_crypto_csv, parse_daily_csv};
use crate::config::{CryptoMarketConfig, DailyMarketConfig};
use crate::engine_crypto::{run_crypto_bars, CryptoQuery};
use crate::engine_daily::{run_daily_bars, DailyQuery};

thread_local! {
    static LAST_OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn store_output(bytes: Vec<u8>) {
    LAST_OUT.with(|cell| {
        *cell.borrow_mut() = bytes;
    });
}

fn read_str(ptr: *const u8, len: usize) -> Result<String, String> {
    if len == 0 {
        return Ok(String::new());
    }
    if ptr.is_null() {
        return Err("null pointer".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(slice)
        .map(|text| text.to_string())
        .map_err(|error| format!("invalid utf-8: {error}"))
}

fn parse_query<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, String> {
    if text.trim().is_empty() {
        serde_json::from_str("{}").map_err(|error| format!("query json: {error}"))
    } else {
        serde_json::from_str(text).map_err(|error| format!("query json: {error}"))
    }
}

fn execute_daily(csv: &str, config: &str, query: &str) -> Result<String, String> {
    let cfg: DailyMarketConfig =
        serde_json::from_str(config).map_err(|error| format!("daily market config json: {error}"))?;
    let query: DailyQuery = parse_query(query)?;
    let bars = parse_daily_csv(csv);
    let response = run_daily_bars(bars, &cfg, &query)?;
    serde_json::to_string(&response).map_err(|error| format!("json encode: {error}"))
}

fn execute_crypto(csv: &str, config: &str, query: &str) -> Result<String, String> {
    let cfg: CryptoMarketConfig =
        serde_json::from_str(config).map_err(|error| format!("crypto market config json: {error}"))?;
    let query: CryptoQuery = parse_query(query)?;
    let bars = parse_crypto_csv(csv);
    let response = run_crypto_bars(bars, &cfg, &query)?;
    serde_json::to_string(&response).map_err(|error| format!("json encode: {error}"))
}

fn finish_result(result: Result<String, String>) -> i32 {
    match result {
        Ok(json) => {
            store_output(json.into_bytes());
            0
        }
        Err(error) => {
            let payload = serde_json::json!({ "error": error }).to_string();
            store_output(payload.into_bytes());
            1
        }
    }
}

#[no_mangle]
pub extern "C" fn wasm_alloc(len: usize) -> *mut u8 {
    let size = len.max(1);
    let Ok(layout) = Layout::from_size_align(size, 1) else {
        return std::ptr::null_mut();
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    let size = len.max(1);
    if let Ok(layout) = Layout::from_size_align(size, 1) {
        unsafe { dealloc(ptr, layout) };
    }
}

#[no_mangle]
pub extern "C" fn wasm_last_ptr() -> *const u8 {
    LAST_OUT.with(|cell| cell.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn wasm_last_len() -> usize {
    LAST_OUT.with(|cell| cell.borrow().len())
}

/// Raw-buffer entrypoint preserving v1's dependency-free WebAssembly loading convention.
/// The output buffer contains a UTF-8 JSON string; errors use `{ "error": "..." }`.
#[no_mangle]
#[allow(non_snake_case)]
pub extern "C" fn runDaily(
    csv_ptr: *const u8,
    csv_len: usize,
    config_ptr: *const u8,
    config_len: usize,
    query_ptr: *const u8,
    query_len: usize,
) -> i32 {
    let result = (|| {
        let csv = read_str(csv_ptr, csv_len)?;
        let config = read_str(config_ptr, config_len)?;
        let query = read_str(query_ptr, query_len)?;
        execute_daily(&csv, &config, &query)
    })();
    finish_result(result)
}

/// Raw-buffer entrypoint for config-driven 4H spot crypto rotation.
#[no_mangle]
#[allow(non_snake_case)]
pub extern "C" fn runCrypto(
    csv_ptr: *const u8,
    csv_len: usize,
    config_ptr: *const u8,
    config_len: usize,
    query_ptr: *const u8,
    query_len: usize,
) -> i32 {
    let result = (|| {
        let csv = read_str(csv_ptr, csv_len)?;
        let config = read_str(config_ptr, config_len)?;
        let query = read_str(query_ptr, query_len)?;
        execute_crypto(&csv, &config, &query)
    })();
    finish_result(result)
}
