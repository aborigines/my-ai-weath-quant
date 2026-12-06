# Quant Rotation Desk (`quant_app` — Rust Windows & Linux)

A **Material Design 3** web/desktop application compiled into a **single Rust binary** (`rustls`, with zero OpenSSL or Python runtime dependencies). It unifies all three rotation strategies with a **`USD ($)` / `THB (฿)`** currency switcher (default `USD`, persisted via the 30-day `quant_currency` cookie) and automatic **Monthly Hive CSV** price caching.

- **Crypto 6-Coin (4H):** `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT`
- **WealthX Thai Mutual Funds:** `TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE` (`SHLD`), `SCBSEMI(A)` (`SMH`), with cash park options `TLUSGOV` / `TLMMF-A`
- **US ETF:** `VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV` (default `Top-2`)

> Full User Manual: [MANUAL.md](MANUAL.md)

---

## Key Features
- **Material Design 3 Dashboard (`http://127.0.0.1:8787`):** Single-command launch that opens your browser automatically, featuring a live `1 USD = XX.XX THB` FX chip powered by Yahoo Finance (`THB=X`).
- **`USD` / `THB` Currency Switcher + 30-Day Cookie:** Defaults to `USD` and instantly converts display values, capital inputs, and daily profit targets across the entire UI while preserving native base-currency parameters with zero rounding drift.
- **One-Click Price Sync:** Click **"Sync Latest Prices"** (or the sync control) to fetch fresh Binance 4H candles and Yahoo Finance daily bars + `THB=X` FX rates into `data/` partitioned by month (`klines_YYYY-MM.csv` / `prices_YYYY-MM.csv`).
- **Instant Backtest & Live Signals:** Computes 4–5 year performance metrics, Equity Curves, yearly return breakdowns, Buy & Hold benchmarks, target capital sizing, and current buy/sell/switch signals in milliseconds.

---

## Build and Run on Windows
1. Install Rust (`rustup`) and open PowerShell inside `quant_app`:
```powershell
cargo build --release
.\target\release\quant_app.exe
```
Or run the helper script (automatically verifies Cargo and builds the release binary if missing):
```powershell
.\run_windows.ps1
```

---

## Build and Run on Linux (Desktop or VPS)
Uses Pure Rust (`rustls-tls`) — no `openssl-dev` or `pkg-config` system packages required:
```bash
# 1. Build (install rustup from https://rustup.rs if not installed)
cargo build --release

# 2. Run on Desktop (opens default browser automatically)
./target/release/quant_app

# 3. Run on a Linux VPS / headless server (no browser, accessible via LAN/Reverse Proxy)
./target/release/quant_app --host 0.0.0.0 --port 8787 --no-browser --data-dir /opt/quant_app/data
```
Or launch via `./run_linux.sh`.

### Example `systemd` Service (24/7 Linux Server Deployment)
```ini
[Unit]
Description=Quant Rotation Desk (Rust)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/quant_app
ExecStart=/opt/quant_app/quant_app --host 0.0.0.0 --port 8787 --no-browser --data-dir /opt/quant_app/data
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

---

## API Endpoints
- `GET /` — Serves the Material Design 3 HTML Dashboard (embedded in the binary)
- `GET /api/health` — Returns OS/Arch metadata, Hive CSV partition counts, and the latest `usd_thb` / `usd_thb_date`
- `GET /api/fx?fresh=false` — Returns the latest `USD/THB` rate (`THB=X`) from Yahoo Finance or Hive CSV
- `GET /api/crypto?capital=1000&top_k=2&rebal_days=7&leverage=1.0&fresh=false` — Runs Crypto 6-Coin (4H) backtest & signal
- `GET /api/wealthx?capital=35000&top_k=1&cash_fund=TLUSGOV&rmf=false&fresh=false` — Runs WealthX Thai mutual fund backtest & signal
- `GET /api/etf?capital=1000&top_k=2&fresh=false` — Runs US ETF backtest & signal

---

## WebAssembly + Cloudflare Pages + Read-Only `quant.sqlite` on R2 (Code/Data Separation)
For free, private cloud hosting (reads `quant.sqlite` from Cloudflare R2 with `ETag`/`304`, supports SQLite WASM search, and runs backtests client-side via Rust WASM `quant_wasm.wasm`):

```powershell
# 1. Build Rust WASM (~526 KB) into cloudflare/public/quant_wasm.wasm
.\build_wasm.ps1

# 2. Seed/update quant.sqlite (~2.12 MB gzipped) and upload to Cloudflare R2
npx wrangler r2 bucket create quant-rotation-data
.\sync_r2.ps1 -Seed -Upload -Bucket quant-rotation-data

# 3. Deploy static assets + Functions to Cloudflare Pages
cd cloudflare
npx wrangler pages deploy public
```

- Restrict to single-user private access via **Cloudflare Zero Trust Access (Email OTP)** or by setting the `QUANT_PASSWORD` secret (`cloudflare/functions/_middleware.js`).
