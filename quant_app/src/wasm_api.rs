use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;

use crate::common::{parse_crypto_csv, parse_daily_csv};
use crate::engine_crypto::{run_crypto_bars, CryptoQuery};
use crate::engine_etf::{run_etf_bars, EtfQuery};
use crate::engine_wealthx::{run_wealthx_bars, WealthxQuery};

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
        .map(|s| s.to_string())
        .map_err(|e| format!("invalid utf-8: {e}"))
}

fn finish_result<T: serde::Serialize>(res: Result<T, String>) -> i32 {
    match res.and_then(|val| serde_json::to_vec(&val).map_err(|e| format!("json encode: {e}"))) {
        Ok(bytes) => {
            store_output(bytes);
            0
        }
        Err(err) => {
            let payload = serde_json::json!({ "error": err }).to_string();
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

#[no_mangle]
pub extern "C" fn wasm_run_crypto(
    csv_ptr: *const u8,
    csv_len: usize,
    query_ptr: *const u8,
    query_len: usize,
) -> i32 {
    let res = (|| {
        let csv = read_str(csv_ptr, csv_len)?;
        let q_str = read_str(query_ptr, query_len)?;
        let q: CryptoQuery = if q_str.trim().is_empty() {
            serde_json::from_str("{}").map_err(|e| e.to_string())?
        } else {
            serde_json::from_str(&q_str).map_err(|e| format!("query json: {e}"))?
        };
        let bars = parse_crypto_csv(&csv);
        run_crypto_bars(bars, &q)
    })();
    finish_result(res)
}

#[no_mangle]
pub extern "C" fn wasm_run_wealthx(
    csv_ptr: *const u8,
    csv_len: usize,
    query_ptr: *const u8,
    query_len: usize,
) -> i32 {
    let res = (|| {
        let csv = read_str(csv_ptr, csv_len)?;
        let q_str = read_str(query_ptr, query_len)?;
        let q: WealthxQuery = if q_str.trim().is_empty() {
            serde_json::from_str("{}").map_err(|e| e.to_string())?
        } else {
            serde_json::from_str(&q_str).map_err(|e| format!("query json: {e}"))?
        };
        let bars = parse_daily_csv(&csv);
        run_wealthx_bars(bars, &q)
    })();
    finish_result(res)
}

#[no_mangle]
pub extern "C" fn wasm_run_etf(
    csv_ptr: *const u8,
    csv_len: usize,
    query_ptr: *const u8,
    query_len: usize,
) -> i32 {
    let res = (|| {
        let csv = read_str(csv_ptr, csv_len)?;
        let q_str = read_str(query_ptr, query_len)?;
        let q: EtfQuery = if q_str.trim().is_empty() {
            serde_json::from_str("{}").map_err(|e| e.to_string())?
        } else {
            serde_json::from_str(&q_str).map_err(|e| format!("query json: {e}"))?
        };
        let bars = parse_daily_csv(&csv);
        run_etf_bars(bars, &q)
    })();
    finish_result(res)
}
