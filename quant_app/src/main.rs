use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::Html;
use axum::routing::get;
use axum::{Json, Router};
use clap::Parser;
use reqwest::Client;
use serde::Serialize;

use quant_wasm::engine_crypto::{run_crypto, CryptoQuery, CRYPTO_SYMBOLS};
use quant_wasm::engine_etf::{run_etf, EtfQuery, ETF_SYMBOLS};
use quant_wasm::engine_wealthx::{run_wealthx, WealthxQuery, WEALTHX_TICKERS};
use quant_wasm::hive_csv::{count_partitions, latest_daily_close};
use quant_wasm::market_data::{ensure_crypto_data, ensure_yahoo_data};

const INDEX_HTML: &str = include_str!("../static/index.html");

#[derive(Parser, Debug)]
#[command(name = "quant_app", about = "Cross-platform Quant Momentum Desktop/Web App")]
struct Args {
    /// Host address to bind (use 0.0.0.0 on headless Linux VPS)
    #[arg(long, default_value = "127.0.0.1")]
    host: String,

    /// HTTP server port
    #[arg(long, default_value_t = 8787)]
    port: u16,

    /// Do not auto-open the web browser on startup
    #[arg(long)]
    no_browser: bool,

    /// Directory for Monthly Hive CSV storage
    #[arg(long, default_value = "data")]
    data_dir: PathBuf,
}

#[derive(Clone)]
struct AppState {
    data_dir: PathBuf,
    client: Client,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    os: &'static str,
    arch: &'static str,
    data_dir: String,
    crypto_partitions: usize,
    wealthx_partitions: usize,
    etf_partitions: usize,
    usd_thb: f64,
    usd_thb_date: Option<String>,
}

#[derive(serde::Deserialize)]
struct FxQuery {
    fresh: Option<bool>,
}

#[derive(Serialize)]
struct FxResponse {
    usd_thb: f64,
    date: String,
}

fn api_error(msg: String) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": msg })),
    )
}

async fn index_handler() -> Html<&'static str> {
    Html(INDEX_HTML)
}

async fn health_handler(State(st): State<Arc<AppState>>) -> Json<HealthResponse> {
    let (c, w, e) = count_partitions(&st.data_dir);
    let (usd_thb, usd_thb_date) = match latest_daily_close(&st.data_dir, "wealthx", "THB=X") {
        Some((date, rate)) => (rate, Some(date)),
        None => (34.5, None),
    };
    Json(HealthResponse {
        status: "ok",
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        data_dir: st.data_dir.display().to_string(),
        crypto_partitions: c,
        wealthx_partitions: w,
        etf_partitions: e,
        usd_thb,
        usd_thb_date,
    })
}

async fn fx_handler(
    State(st): State<Arc<AppState>>,
    Query(q): Query<FxQuery>,
) -> Result<Json<FxResponse>, (StatusCode, Json<serde_json::Value>)> {
    let fresh = q.fresh.unwrap_or(false);
    ensure_yahoo_data(
        &st.client,
        &st.data_dir,
        "wealthx",
        &["THB=X"],
        "2024-01-01",
        fresh,
    )
    .await
    .map_err(api_error)?;
    let (usd_thb, date) = latest_daily_close(&st.data_dir, "wealthx", "THB=X")
        .map(|(d, r)| (r, d))
        .unwrap_or_else(|| (34.5, "fallback".to_string()));
    Ok(Json(FxResponse { usd_thb, date }))
}

async fn crypto_handler(
    State(st): State<Arc<AppState>>,
    Query(q): Query<CryptoQuery>,
) -> Result<Json<quant_wasm::engine_crypto::CryptoResponse>, (StatusCode, Json<serde_json::Value>)> {
    let fresh = q.fresh.unwrap_or(false);
    ensure_crypto_data(&st.client, &st.data_dir, &CRYPTO_SYMBOLS, 4.0, fresh)
        .await
        .map_err(api_error)?;
    let res = run_crypto(&st.data_dir, &q).map_err(api_error)?;
    Ok(Json(res))
}

async fn wealthx_handler(
    State(st): State<Arc<AppState>>,
    Query(q): Query<WealthxQuery>,
) -> Result<Json<quant_wasm::engine_wealthx::WealthxResponse>, (StatusCode, Json<serde_json::Value>)> {
    let fresh = q.fresh.unwrap_or(false);
    ensure_yahoo_data(
        &st.client,
        &st.data_dir,
        "wealthx",
        &WEALTHX_TICKERS,
        "2021-01-01",
        fresh,
    )
    .await
    .map_err(api_error)?;
    let res = run_wealthx(&st.data_dir, &q).map_err(api_error)?;
    Ok(Json(res))
}

async fn etf_handler(
    State(st): State<Arc<AppState>>,
    Query(q): Query<EtfQuery>,
) -> Result<Json<quant_wasm::engine_etf::EtfResponse>, (StatusCode, Json<serde_json::Value>)> {
    let fresh = q.fresh.unwrap_or(false);
    ensure_yahoo_data(
        &st.client,
        &st.data_dir,
        "etf",
        &ETF_SYMBOLS,
        "2021-01-01",
        fresh,
    )
    .await
    .map_err(api_error)?;
    let res = run_etf(&st.data_dir, &q).map_err(api_error)?;
    Ok(Json(res))
}

#[tokio::main]
async fn main() {
    let args = Args::parse();
    let client = Client::builder()
        .user_agent("Mozilla/5.0 (compatible; QuantRotationDesk/1.0)")
        .timeout(Duration::from_secs(25))
        .build()
        .expect("Failed to build HTTP client");

    let state = Arc::new(AppState {
        data_dir: args.data_dir.clone(),
        client,
    });

    let app = Router::new()
        .route("/", get(index_handler))
        .route("/api/health", get(health_handler))
        .route("/api/fx", get(fx_handler))
        .route("/api/crypto", get(crypto_handler))
        .route("/api/wealthx", get(wealthx_handler))
        .route("/api/etf", get(etf_handler))
        .with_state(state);

    let bind_addr = format!("{}:{}", args.host, args.port);
    let addr: SocketAddr = bind_addr.parse().expect("Invalid host:port");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind TCP port");

    let browser_host = if args.host == "0.0.0.0" {
        "127.0.0.1"
    } else {
        args.host.as_str()
    };
    let url = format!("http://{}:{}", browser_host, args.port);
    println!("Quant Rotation Desk running at {url} (OS: {}, Arch: {})", std::env::consts::OS, std::env::consts::ARCH);
    println!("Hive CSV Data Dir: {}", args.data_dir.display());
    println!("Press Ctrl+C to stop.");

    if !args.no_browser {
        let open_url = url.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(350));
            let _ = open::that(&open_url);
        });
    }

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
            println!("\nShutting down cleanly...");
        })
        .await
        .expect("Server error");
}
