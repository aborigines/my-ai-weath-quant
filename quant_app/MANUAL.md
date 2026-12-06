# Quant Rotation Desk User Manual (`quant_app` — Rust + Material Design 3)

Complete user guide for **Quant Rotation Desk**, a unified Dual Momentum calculator and backtest suite across all three asset classes packaged into a **single Rust binary** for **Windows** and **Linux** (built with `rustls`; no Python or OpenSSL runtime installation required).

---

## 1. System Overview & Verified Results

Calculations match the Python reference scripts down to every metric, with market data persisted in `quant_app/data/` using **Monthly Hive CSV** partitioning:

| App Tab | Supported Assets | Default Settings | Verified Backtest Result | Latest Signal (`2026-12-04`) |
|---|---|---|---|---|
| **Crypto 6-Coin (4H)** | `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT` | `$1,000`, `Top-2`, `7`-day rebalance, `Spot 1.0x` | `$8,484.34` (`ROI +748.4%`, `330` switches) | Hold cash `USDT 100%` (`BTC <= EMA200`) |
| **WealthX Thai Funds** | `TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE` (`SHLD`), `SCBSEMI(A)` (`SMH`) | `35,000 THB`, `Top-1`, cash park `TLUSGOV` | `88,003.74 THB` (`ROI +151.4%`, `CAGR +20.6%/yr`) | **`TLDEFENSE 100%`** (`SHLD +1.7%`) |
| **US ETF** | `VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV` | `$1,000`, `Top-2` | `$2,736.31` (`ROI +173.6%`, `CAGR +22.7%/yr`) | **`XLE 50% + SHLD 50%`** |

---

## 2. Material Design 3 UI & `USD` / `THB` Currency System

### Top App Bar Components (M3 Top App Bar)
1. **FX Assist Chip (`1 USD = XX.XX THB`):** Displays the live `USD/THB` exchange rate from the latest `THB=X` data (served via `/api/health` and `/api/fx`).
2. **Currency Switcher (`USD ($)` | `THB (฿)` — M3 Segmented Button):**
   - **Default:** **`USD`** on first visit or when no cookie is present.
   - **Cookie Persistence:** Stored in the browser under **`quant_currency`** with a **`30-day`** lifetime (`max-age=2592000`, `SameSite=Lax`), automatically renewed for another 30 days on every toggle.
   - **Instant Conversion (Zero-Drift):** Switching `USD ↔ THB` converts every display value across the interface immediately—including `Portfolio Capital` and `Daily Profit Target` inputs, action signal banners, KPI cards, the Equity Curve chart, Momentum table price columns, Yearly Return tables, Benchmarks, and the Capital Sizing calculator.
   - **Numerical Precision:** Base inputs are preserved internally in each engine's native currency (`Crypto`/`US ETF` = `USD`, `WealthX` = `THB`) and are only overwritten when the user manually edits a number field. Toggling `USD ↔ THB` repeatedly will never introduce rounding drift.
3. **`Sync Latest Prices` Button (M3 Tonal Sync Button):** Fetches fresh Binance (`4h`) candles and Yahoo Finance (`1d` plus `THB=X` when on the Crypto/ETF tabs) into the Hive CSV cache and re-runs calculations immediately.

### Strategy Navigation Tabs (M3 Primary Tabs)
- Switch seamlessly between **Crypto 6-Coin (4H)**, **WealthX Thai Funds**, and **US ETF** from the primary tab bar at the top (highlighted by a Material primary active indicator).

---

## 3. Installation, Build, and Launch

### Windows
The easiest way is to launch via the PowerShell helper script in `quant_app`:
```powershell
cd quant_app
.\run_windows.ps1
```
*(The script prepends `%USERPROFILE%\.cargo\bin` to `PATH`, runs `cargo build --release` automatically if `quant_app.exe` does not exist yet, and opens `http://127.0.0.1:8787`.)*

Or execute the compiled binary directly:
```powershell
.\target\release\quant_app.exe
```

### Linux (Desktop & VPS)
Compiled with Pure Rust (`rustls-tls`), requiring zero `openssl-dev` or `pkg-config` system dependencies:
```bash
cd quant_app
./run_linux.sh
```
For a **Linux VPS / Headless Server** (disables browser auto-open and binds to all interfaces behind a firewall/reverse proxy):
```bash
./target/release/quant_app --host 0.0.0.0 --port 8787 --no-browser --data-dir /opt/quant_app/data
```

#### Example Linux `systemd` Service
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

### Command-Line Arguments (CLI Flags)
| Flag | Default | Description |
|---|---|---|
| `--host` | `127.0.0.1` | IP address to bind the HTTP server (`0.0.0.0` for VPS/LAN) |
| `--port` | `8787` | HTTP web server port |
| `--no-browser` | `false` | Disable automatic browser launch on startup |
| `--data-dir` | `data` | Directory storing Monthly Hive CSV price partitions |

---

## 4. API Endpoints & Monthly Hive CSV Cache Layout

### `quant_app` HTTP API
- `GET /` — Serves the Material Design 3 HTML page (embedded inside the binary via `include_str!`)
- `GET /api/health` — Returns JSON with `os`, `arch`, Hive partition counts per market, and latest `usd_thb` / `usd_thb_date`
- `GET /api/fx?fresh=false` — Returns `{ "usd_thb": ..., "date": "..." }` from `THB=X` (pass `fresh=true` to fetch live from Yahoo Finance)
- `GET /api/crypto?capital=1000&top_k=2&rebal_days=7&leverage=1.0&fresh=false` — Runs the Crypto 4H strategy
- `GET /api/wealthx?capital=35000&top_k=1&cash_fund=TLUSGOV&rmf=false&fresh=false` — Runs the WealthX Thai mutual fund strategy
- `GET /api/etf?capital=1000&top_k=2&fresh=false` — Runs the US ETF strategy

### `quant_app/data/` Cache Directory Structure
- `quant_app/data/crypto/interval=4h/year=YYYY/month=MM/klines_YYYY-MM.csv`
- `quant_app/data/wealthx/interval=1d/year=YYYY/month=MM/prices_YYYY-MM.csv`
- `quant_app/data/etf/interval=1d/year=YYYY/month=MM/prices_YYYY-MM.csv`

---

## 5. WebAssembly + Cloudflare R2 Mode (`quant.sqlite` Read-Only + SQLite Search)

This architecture **decouples the application code (`cloudflare/public/`) from the price database (`quant.sqlite`)** following a Single Writer / Many Readers design:
- **Cloudflare Pages Client:** Combines `quant_wasm.wasm` (`~526 KB`) + `sql.js` (SQLite WASM) to fetch `quant.sqlite` (`7.79 MB` raw / `~2.12 MB` gzipped) read-only via `GET /api/db` (supporting `ETag` / `304 Not Modified` and local IndexedDB caching).
- **4th Tab — `SQLite Search`:** Filter by market, symbol, and date range, sort by largest price swings, or run custom queries in the Advanced Read-Only `SELECT` Console (with 3 built-in query presets).
- **Privacy:** The R2 bucket exposes no public URL, and both static pages and `/api/db` can be protected with **Cloudflare Access** or a `QUANT_PASSWORD` secret ([_middleware.js](cloudflare/functions/_middleware.js)).

### Building `quant.sqlite`, Syncing, and Deploying to Cloudflare
1. Build the WASM bundle:
   ```powershell
   .\build_wasm.ps1
   ```
2. Convert Hive CSV into `quant.sqlite`, pull new bars, and upload to Cloudflare R2:
   ```powershell
   .\sync_r2.ps1 -Seed -Upload -Bucket quant-rotation-data
   ```
3. Deploy the web app (`cloudflare/public/` + `cloudflare/functions/`) to Cloudflare Pages:
   ```powershell
   cd cloudflare
   npx wrangler pages deploy public
   ```

---

## 6. Troubleshooting

1. **Windows `cargo build --release` fails with a file lock on `quant_app.exe`:**
   - Terminate any running `quant_app.exe` process first (`Stop-Process -Name quant_app -Force`), then re-run `cargo build --release`.
2. **`USD/THB` rate or price charts appear out of date:**
   - **Native Mode:** Click **`Sync Latest Prices`** in the top-right corner to pull both market bars and `THB=X` together.
   - **Cloudflare R2 Mode:** Run `.\sync_r2.ps1 -Upload` (or wait for your scheduled sync job) and click **`Sync Database (R2)`** in the web UI.
3. **Resetting currency back to the default (`USD`):**
   - Click **`USD ($)`** in the top app bar (updates `quant_currency` to `USD` and resets its 30-day expiry), or delete the `quant_currency` cookie in your browser and reload.
