# Rebalance Dashboard (`quant_app` — Cloudflare `workers-rs` + Rust WASM)

A full-stack **Cloudflare Workers (`workers-rs`) + WebAssembly** Dual Momentum **Rebalance Dashboard** (`Dashboard Only / Manual Execution` — no automated trading) built with **Tailwind CSS v4 + DaisyUI v5** (`35` official themes, default `light`) and full **EN/TH i18n** (default `en`, persisted via cookies). All backtests, signals, and SQLite queries execute client-side in the browser via Rust WASM (`quant_wasm.wasm`) and `sql.js`, while the Cloudflare Worker (`workers-rs`) handles auth, R2 `quant.sqlite` streaming (`/api/db`), on-demand live quotes (`/api/live`), and Workers Static Assets (`public/`).

---

## Project Structure

```text
quant_app/
├── engine-wasm/   # Rust WebAssembly engine (Cargo.toml, src/, build_wasm.ps1, build_wasm.sh)
├── prep-data/     # Market data syncer, SQLite builder & parity tests (data/, scripts/, sync_r2.ps1, sync_r2.sh)
├── cloudflare/    # Cloudflare workers-rs edge router (src/lib.rs, wrangler.toml) + static SPA (public/, public/i18n/)
├── README.md
├── SPEC.md        # Authoritative product & technical specification
└── MANUAL.md
```

---

## Supported Markets & Verified Results (`quant.sqlite`)

| Tab | Assets | Default Settings | Verified Calendar (`quant.sqlite`) | Verified Signal (`buffer=3%`) |
|---|---|---|---|---|
| **Crypto 4H** | `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT` *(Def)* | `$1,000`, `Top-2`, `Signal-Driven`, `Spot 1.0x` | `$8,484.34` (`330` sw, `7d`) | `$9,814.24` (`481` sw) |
| **WealthX Thai Funds** | `TLUS500-UH-X` (`IVV`), `TLUSNDQ-UH-X` (`QQQM`), `TLWORLD-X` (`VT`), `ONE-GOLD-X-UH` (`GLDM`, Def), `TLDEFENSE` (`SHLD`, Def), `SCBSEMI(A)` (`SMH`), `TLUSHD` (`SCHD`), `TUSTREASURY` (`GOVT`, Def), `KT-ENERGY` (`XLE`, Def), cash `TLUSGOV` / `TLMMF-A` | `35,000 THB`, `Top-1`, `Signal-Driven`, `TLUSGOV` | `96,029.39 THB` (`ROI +174.4%`, `CAGR +22.8%/yr`) | `47,856.24 THB` (`119` sw) |
| **US ETF** | `VTI`, `QQQ`, `GLD` *(Def)*, `TLT` *(Def)*, `SHLD` *(Def)*, `XLE` *(Def)*, cash `SGOV` | `$1,000`, `Top-2`, `Signal-Driven` | `$2,736.31` (`ROI +173.6%`, `CAGR +22.7%/yr`, `149` sw) | `$2,415.43` (`252` sw) |

---

## Key Features

- **Offline-First + On-Demand `Online` Live Mode:** Always boots in **`Offline`** mode reading `quant.sqlite` from IndexedDB / `/api/db` (zero external price requests on startup). Switching to **`Online`** fetches current prices via `GET /api/live` (Binance Vision / Yahoo Finance, `Cache-Control: no-store`), overlays a synthetic latest bar in memory (updating `THB=X`), and gracefully falls back to `Offline` DB if unreachable.
- **Trigger Modes Across All 3 Markets:**
  - **`Signal-Driven (Quant)` (default):** Evaluates daily (or every 24h in Crypto 4H), exits immediately on regime/hurdle failure, and uses a configurable **`Switch Buffer (%)`** (`0–25%`, default `3.0%`) to suppress noisy risk-to-risk churn.
  - **`Calendar Rebalance`:** Fixed interval **`1–365` days** (`rebal_days`, with presets `1, 3, 7, 14, 30, 60, 90`) across Crypto, WealthX, and US ETF.
- **Tailwind CSS v4 + DaisyUI v5 (`35` Themes):** Clean responsive workspace with light/dark theme selector (`quant_theme` 30-day cookie, default `light`).
- **Scalable Bilingual EN / TH (`284` 1:1 I18N Keys):** Defaults to English (`en`) and lazy-loads locale JSONs (`public/i18n/locales.json`, `en.json`, `th.json`), decoding `[[@@key|...]]` tokens emitted by Rust WASM with zero hardcoded Thai in Rust/JS.
- **Zero-Drift `USD` / `THB` Currency Switcher:** Defaults to `USD` (`quant_currency` cookie) with live/custom `USD/THB` rate (`quant_fx` cookie); converts display values without mutating native engine inputs.
- **Full Cookie Persistence (`quant_sim_v1`):** Saves Strategy Presets, Top-K Basket selection & order (including empty `[]`), `trigger_mode`, `signal_buffer_pct`, `rebal_days`, `order_mode`, Core Settings, Advanced fees/RMF mode, and Period / Monthly DCA / Scheduled Deposit rounds.
- **Reorderable Top-K Basket & Order Modes:**
  - Drag-and-drop pills or click `◀` / `▶` to set `#1`, `#2`, ... priority; includes **Select All** / **Unselect all**.
  - `order_mode`: **`Momentum`** (default — pure momentum ranking), **`Start #1`** (enters `#1` at step 0 then uses Momentum), and **`Cycle #1→#2`** (rotates sequentially on calendar cadence).
  - **Lead Asset (`#1`) Chart Overlay** & **By Score / By Basket** table sorting.
- **Monthly Rotation Timeline & SQLite Search:** Tracks all months newest-first (`YYYY-MM`, `From → To` transfers, MoM Return %), plus an interactive read-only SQLite Search tab & custom `SELECT` SQL console running in `sql.js`.
- **Fast Local Dev Auto-Reload:** `wrangler.toml` watches `src/` for `workers-rs` rebuilds (`watch_dir = "src"`), and `startDevAutoReload()` in `index.html` (active only on `localhost` / `127.0.0.1`) auto-reloads when `index.html`, `i18n/*.json`, or `quant_wasm.wasm` changes.

---

## Quick Start (Build, Sync & Cloudflare `workers-rs`)

### 1. Build Rust WASM Engine
```powershell
.\engine-wasm\build_wasm.ps1
```
Compiles `engine-wasm/` (`--target wasm32-unknown-unknown --release`) and copies the bundle to `cloudflare/public/quant_wasm.wasm`.

### 2. Prepare / Sync `quant.sqlite` & Verify Parity
```powershell
# Update prices from Binance/Yahoo Finance & compact SQLite (add -Upload -Bucket quant-rotation-data to push R2)
.\prep-data\sync_r2.ps1 -Seed

# Verify Calendar & Signal WASM parity against quant.sqlite
python .\prep-data\scripts\verify_sqlite_to_wasm.py
```

### 3. Run Locally or Deploy on Cloudflare Workers (`workers-rs`)
```powershell
cd cloudflare

# Seed local R2 emulator from prep-data/data/quant.sqlite (first-time local dev)
npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local

# Install worker-build once if needed, then run local dev server
cargo install -q worker-build
npx wrangler dev

# Deploy worker + static assets to Cloudflare
npx wrangler deploy
```

> Specification: [SPEC.md](SPEC.md) · Full User & Operations Manual: [MANUAL.md](MANUAL.md)
