# Quant Rotation Desk (`quant_app` — Cloudflare `workers-rs` + Rust WASM)

A full-stack **Cloudflare Workers (`workers-rs`) + WebAssembly** Dual Momentum dashboard built with **Tailwind CSS v4 + DaisyUI v5** (`35` official themes, default `light`) and full **EN/TH i18n** (default `en`, persisted via cookies). All backtests, signals, and SQLite queries execute client-side in the browser via Rust WASM (`quant_wasm.wasm`) and `sql.js`, while Cloudflare Worker (`workers-rs`) handles auth, R2 `quant.sqlite` streaming, and Workers Static Assets (`public/`).

---

## Project Structure

```text
quant_app/
├── engine-wasm/   # Rust WebAssembly backtest engine (Cargo.toml, src/, build_wasm.ps1, build_wasm.sh)
├── prep-data/     # Market data syncer, SQLite builder & parity tests (data/, scripts/, sync_r2.ps1, sync_r2.sh)
├── cloudflare/    # Cloudflare workers-rs edge router (src/lib.rs, wrangler.toml) + static assets (public/, public/i18n/)
├── README.md
└── MANUAL.md
```

---

## Supported Markets & Verified Parity

| Tab | Assets | Default Settings | Verified Parity (`quant.sqlite`) |
|---|---|---|---|
| **Crypto 6-Coin (4H)** | `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT` (`PAXG / XAUT`) | `$1,000`, `Top-2`, `7`-day rebalance, `Spot 1.0x` | `$8,484.34` (`330` switches) |
| **WealthX Thai Funds** | `TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE` (`SHLD`), `SCBSEMI(A)` (`SMH`), cash park `TLUSGOV` / `TLMMF-A` | `35,000 THB`, `Top-1`, `TLUSGOV` | `88,003.74 THB` (`ROI +151.4%`, `CAGR +20.6%/yr`) |
| **US ETF** | `VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV` | `$1,000`, `Top-2` | `$2,736.31` (`ROI +173.6%`, `CAGR +22.7%/yr`, `149` switches) |

---

## Key Features

- **Tailwind CSS v4 + DaisyUI v5 (`35` Themes):** Clean responsive workspace with light/dark theme selector (`quant_theme` 30-day cookie, default `light`).
- **Bilingual EN / TH (`257` 1:1 I18N Keys, Ready for 20+ Languages):** Defaults to English (`en`) and lazy-loads locale JSONs (`public/i18n/locales.json`, `en.json`, `th.json`), decoding `[[@@key|...]]` tokens from Rust WASM with zero regexes and persisting selection in `quant_lang` (`30` days).
- **Zero-Drift `USD` / `THB` Currency Switcher:** Defaults to `USD` (`quant_currency` cookie) with live/custom `USD/THB` rate (`quant_fx` cookie); converts display values without mutating native engine inputs.
- **Full Cookie Persistence (`quant_sim_v1`):** Automatically saves Strategy Presets, Top-K Basket selection & order (including empty `[]`), `order_mode`, Core Settings (`capital`, `top_k`, `target_daily`, `leverage`, `cash_fund`), Advanced Drawer settings (`rebal_days`, `buy_fee`, `sell_fee`, `rmf`), and simulation Period / Monthly DCA / Scheduled Deposit rounds.
- **Reorderable Top-K Basket & Execution Order Modes:**
  - Drag-and-drop pills or click `◀` / `▶` to set `#1`, `#2`, ... priority; includes **Select All** / **Unselect all**.
  - Choose how basket order drives backtesting:
    - **`Start #1`** (default): enters `#1` first on initial rebalance, then rotates via Momentum.
    - **`Cycle #1→#2`**: rotates sequentially through the basket (`#1 → #2 → ...`) every rebalance cycle.
    - **`Momentum`**: pure Momentum ranking from day 1.
  - **Lead Asset (`#1`) Chart Overlay:** Plots normalized `#1` asset performance directly on the Equity Curve chart.
  - **Momentum Scores:** Displays only user-selected basket assets with **By Score / By Basket** sorting and removes fixed `(Rec)` labels on Top-K.
- **Monthly Rotation Timeline:** Tracks month-end holdings, **`Transfer (From → To)`** fund/asset diffs, and **MoM Return %** (including initial month return relative to starting NAV `1.0`), filterable by **Switches Only** or **All Months**.
- **SQLite Search Tab:** Interactive read-only market bar explorer & custom `SELECT` SQL console running in `sql.js`.

---

## Quick Start (Build, Sync & Cloudflare `workers-rs`)

### 1. Build Rust WASM Engine
```powershell
.\engine-wasm\build_wasm.ps1
```
Compiles `engine-wasm/` (`--target wasm32-unknown-unknown --release`) and copies the bundle to `cloudflare/public/quant_wasm.wasm`.

### 2. Prepare / Sync `quant.sqlite` & Verify Parity
```powershell
# Update prices from Binance/Yahoo Finance & compact SQLite (and optionally upload to remote R2 with -Upload)
.\prep-data\sync_r2.ps1 -Seed

# Verify cent-for-cent WASM parity against quant.sqlite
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

> Full User & Operations Manual: [MANUAL.md](MANUAL.md)
