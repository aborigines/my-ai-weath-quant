use rebalance_quant_wasm::common::{parse_crypto_csv, parse_daily_csv, EngineResponse};
use rebalance_quant_wasm::config::MarketsConfig;
use rebalance_quant_wasm::engine_crypto::{run_crypto_bars, CryptoQuery};
use rebalance_quant_wasm::engine_daily::{run_daily_bars, DailyQuery};

const MARKETS_JSON: &str = include_str!("../../config/markets.json");
const DAILY_CSV: &str = include_str!("daily-fixture.csv");
const CRYPTO_CSV: &str = include_str!("crypto-fixture.csv");

fn markets() -> MarketsConfig {
    serde_json::from_str(MARKETS_JSON).expect("committed markets.json must deserialize")
}

fn assert_finite_response(response: &EngineResponse, market_id: &str) {
    assert_eq!(response.schema_version, 2);
    assert_eq!(response.market_id, market_id);
    assert!(response.final_equity.is_finite() && response.final_equity > 0.0);
    assert!(response.roi_pct.is_finite());
    assert!(response.cagr_pct.is_finite());
    assert!(response.max_dd_pct.is_finite() && response.max_dd_pct >= 0.0);
    assert!(response.total_fees.is_finite() && response.total_fees >= 0.0);
    assert!(!response.curve.is_empty());
    assert!(!response.yearly.is_empty());
    assert!(!response.benchmarks.is_empty());
    assert!(response.curve.iter().all(|point| {
        point.strategy.is_finite() && point.benchmark.is_finite() && point.invested.is_finite()
    }));
}

#[test]
fn thai_fund_runs_in_both_trigger_modes() {
    let markets = markets();
    let cfg = markets
        .daily_markets
        .iter()
        .find(|market| market.id == "th_fund")
        .unwrap();
    for trigger_mode in ["calendar", "signal"] {
        let query: DailyQuery = serde_json::from_value(serde_json::json!({
            "capital": 35000.0,
            "top_k": 1,
            "cash_fund": "TLUSGOV",
            "trigger_mode": trigger_mode,
            "rebal_days": 30,
            "monthly_dca": 500.0,
            "deposits": "2024-12:1000:auto"
        }))
        .unwrap();
        let response = run_daily_bars(parse_daily_csv(DAILY_CSV), cfg, &query).unwrap();
        assert_finite_response(&response, "th_fund");
        assert_eq!(response.currency, "THB");
        assert!(response.benchmarks.iter().any(|row| row.name.contains("TLUS500")));
        assert!(response.scores.iter().any(|row| row.raw_code == "TLDEFENSE"));
    }
}

#[test]
fn us_etf_runs_in_both_modes_and_supports_usd_cash() {
    let markets = markets();
    let cfg = markets
        .daily_markets
        .iter()
        .find(|market| market.id == "us_etf")
        .unwrap();
    for trigger_mode in ["calendar", "signal"] {
        let query: DailyQuery = serde_json::from_value(serde_json::json!({
            "capital": 1000.0,
            "top_k": 2,
            "cash_fund": "USD",
            "trigger_mode": trigger_mode,
            "rebal_days": 30
        }))
        .unwrap();
        let response = run_daily_bars(parse_daily_csv(DAILY_CSV), cfg, &query).unwrap();
        assert_finite_response(&response, "us_etf");
        assert_eq!(response.cash_fund, "USD");
        assert_eq!(response.currency, "USD");
        assert!(response.benchmarks.iter().any(|row| row.name.contains("USD")));
        assert!(response.benchmarks.iter().any(|row| row.name.contains("VTI")));
    }
}

#[test]
fn short_history_shld_joins_after_its_own_warmup() {
    let markets = markets();
    let cfg = markets
        .daily_markets
        .iter()
        .find(|market| market.id == "us_etf")
        .unwrap();
    let query: DailyQuery = serde_json::from_value(serde_json::json!({
        "capital": 1000.0,
        "top_k": 2,
        "trigger_mode": "signal",
        "cash_fund": "SGOV"
    }))
    .unwrap();
    let response = run_daily_bars(parse_daily_csv(DAILY_CSV), cfg, &query).unwrap();
    assert_finite_response(&response, "us_etf");
    let shld = response
        .scores
        .iter()
        .find(|row| row.raw_code == "SHLD")
        .expect("SHLD should have a live score after its delayed warmup");
    assert!(shld.selected, "fast-growing late asset should join the live basket");
    assert_eq!(shld.returns_pct.len(), cfg.lookbacks_days.len());
}

#[test]
fn crypto_spot_runs_without_margin_fields() {
    let markets = markets();
    let cfg = markets
        .crypto_markets
        .iter()
        .find(|market| market.id == "crypto_global_4h")
        .unwrap();
    for trigger_mode in ["calendar", "signal"] {
        let query: CryptoQuery = serde_json::from_value(serde_json::json!({
            "capital": 1000.0,
            "top_k": 2,
            "cash_fund": "USDT",
            "trigger_mode": trigger_mode,
            "rebal_days": 7,
            "deposits": "2025-02:100:auto"
        }))
        .unwrap();
        let response = run_crypto_bars(parse_crypto_csv(CRYPTO_CSV), cfg, &query).unwrap();
        assert_finite_response(&response, "crypto_global_4h");
        assert_eq!(response.cash_fund, "USDT");
        assert!(response.total_fees > 0.0);
        let json = serde_json::to_string(&response).unwrap();
        for forbidden in ["leverage", "borrow_apr", "total_interest", "liq_count", "liq_dates"] {
            assert!(!json.contains(forbidden), "spot response unexpectedly contains {forbidden}");
        }
    }
}
