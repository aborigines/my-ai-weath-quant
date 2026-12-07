# Rebalance Dashboard (`quant_app`) — Product & Technical Specification

> Authoritative specification for the client-side **Rebalance Dashboard** (`quant_app`), covering the Rust/WASM Quant engine, SQLite data pipeline, Cloudflare `workers-rs` backend, and Tailwind + DaisyUI SPA.

---

## 1. Product Overview & Scope

- **Product Positioning:** **Quant Signal & Rebalance Dashboard** for multi-asset momentum rotation across Crypto 4H, Thai Mutual Funds (`WealthX` / Thai Fund), and US ETFs.
- **Execution Boundary:** **Dashboard Only (Manual Execution)**. The application generates target allocations, switch signals, and fee-adjusted backtests for human execution; it **must never** place automated live trades or store brokerage/exchange API keys.
- **Core Design Principles:**
  1. **Offline-First:** Starts in `Offline` mode by default using a compacted `quant.sqlite` database cached in browser IndexedDB. Zero external price API calls on page load.
  2. **On-Demand Realtime:** Switching to `Online` overlays live quotes from `/api/live` in memory without mutating `quant.sqlite`.
  3. **Client-Side Compute:** Runs SQLite queries (`sql.js` WASM) and strategy simulation (`quant_wasm.wasm`) directly in the browser.

---

## 2. System Architecture (3 Modules)

| Module | Location | Stack | Responsibility |
|---|---|---|---|
| **Quant Engine** | `quant_app/engine-wasm/` | Rust → `wasm32-unknown-unknown` | Momentum scoring, regime filters, signal-driven hysteresis, calendar rebalancing, fee/margin/FX simulation (`common.rs`, `engine_crypto.rs`, `engine_wealthx.rs`, `engine_etf.rs`, `wasm_api.rs`). Built via `build_wasm.ps1` / `build_wasm.sh` into `cloudflare/public/quant_wasm.wasm`. |
| **Data Pipeline** | `quant_app/prep-data/` | Python 3 (stdlib only) | Fetches OHLCV / FX bars from Binance Vision & Yahoo Finance into `prep-data/data/quant.sqlite`, compacts via `VACUUM`, uploads to R2 (`sync_sqlite.py`, `sync_r2.ps1`), and verifies SQLite → WASM parity (`verify_sqlite_to_wasm.py`). |
| **Edge & SPA** | `quant_app/cloudflare/` | Cloudflare `workers-rs` (`worker = "0.9"`) + Static Assets + R2 | Serves static SPA (`public/index.html`, `wasm_bridge.js`, `i18n/{locales,en,th}.json`), `GET/HEAD /api/db` (R2 stream + `If-None-Match` ETag), `GET /api/live` (live Binance/Yahoo quotes), and optional HMAC cookie auth (`src/lib.rs`). |

---

## 3. Functional Requirements

### FR-1: Supported Markets & Asset Universes

| Market Tab | Engine Key | Risk Universe (`UNIVERSE`) | Cash Park / Hurdle | Regime Filter | Momentum Lookbacks |
|---|---|---|---|---|---|
| **Crypto 4H** | `crypto` | `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT` *(Defensive)* | `USDT` (Cash) | `BTCUSDT > EMA200` (4H bars) | `20d / 30d / 45d` |
| **WealthX Thai** *(Thai Fund)* | `wealthx` | `TLUS500-UH-X` (`IVV`), `TLUSNDQ-UH-X` (`QQQM`), `TLWORLD-X` (`VT`), `ONE-GOLD-X-UH` (`GLDM`, Def), `TLDEFENSE` (`SHLD`, Def), `SCBSEMI(A)` (`SMH`), `TLUSHD` (`SCHD`), `TUSTREASURY` (`GOVT`, Def), `KT-ENERGY` (`XLE`, Def) | `TLUSGOV` (`SGOV`) or `TLMMF-A` (`1.8%/yr`); Hurdle: `SGOV` | `IVV > SMA200` (Daily) | `21d / 63d / 126d` |
| **US ETF** | `etf` | `VTI`, `QQQ`, `GLD` *(Def)*, `TLT` *(Def)*, `SHLD` *(Def)*, `XLE` *(Def)* | `SGOV` (Cash & Hurdle) | `VTI > SMA200` (Daily) | `21d / 63d / 126d` |

> Note: `CORE_MASTERS` in `engine_wealthx.rs` (`IVV`, `QQQM`, `VT`, `GLDM`, `SMH`, `SGOV`) defines the common trading-day spine so newer ETFs (`SHLD`, `SCHD`, `GOVT`, `XLE` when synced from 2021) join cleanly without truncating backtest history.

### FR-2: Quant Engine, Trigger Modes & Basket Ordering
- **Trigger Mode (`trigger_mode`, supported across all 3 markets):**
  - **`Signal-Driven (Quant)` (`signal`, default):** Evaluates momentum daily (`eval_indices` daily in WealthX/ETF; every 6 bars / 24h in Crypto). Exits immediately when an asset fails the market regime gate or drops below hurdle (`SGOV` / `0%`). When rotating between eligible risk assets, switches only if the top challenger beats the weakest dropped incumbent by at least `signal_buffer_pct` (default `3.0%`, range `0–25%`, step `0.5%`) to avoid churn and excess fees.
  - **`Calendar Rebalance` (`calendar`):** Rebalances strictly on a fixed interval `rebal_days` (`1–365` days; presets `1, 3, 7, 14, 30, 60, 90`). When `rebal_days == 30` on WealthX/ETF, aligns to the first trading day of each month.
- **Top-K Basket & Order Mode:**
  - Users can toggle individual assets on/off and drag-and-drop or step-reorder (`#1`, `#2`, ...).
  - `order_mode`: **`momentum`** (default — pure dual-momentum ranking), `start_first` (step 0 holds basket `#1`, then switches to momentum), or `sequence` (cycles basket order periodically; automatically falls back to calendar cadence so it never churns daily).

### FR-3: Portfolio Simulation & Realistic Cost Modeling
- **Shared Controls:** Initial capital, `Top-K` (`1–4` capped at active basket size), daily profit target (capital sizing calculator), optional `start_ym` / `end_ym`, `monthly_dca`, and scheduled `Extra Rounds` (`auto` cash injection, `buy` specific asset, `switch` portfolio override).
- **WealthX Thai Fund Cost Tiers (simulated in THB Unhedged via daily `THB=X`):**
  - `FundTier::SeriesX` (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`): user-configurable `buy_fee` (`0.10%`), `sell_fee` (`0.30%`), `mgmt_fee_yr` (`0.10%/yr`).
  - `FundTier::WarTheme` (`TLDEFENSE`): `0.50%` buy, `0.00%` sell, `0.50%/yr` drag.
  - `FundTier::Semi` (`SCBSEMI(A)`): `1.07%` buy, `0.00%` sell, `1.16%/yr` drag.
  - `FundTier::HighDiv` (`TLUSHD`): `1.00%` buy, `0.00%` sell, `1.48%/yr` drag.
  - `FundTier::Treasury` (`TUSTREASURY`): `0.50%` buy, `0.00%` sell, `0.50%/yr` drag.
  - `FundTier::Energy` (`KT-ENERGY`): `1.50%` buy, `0.00%` sell, `1.56%/yr` drag.
  - `FundTier::Gov` (`TLUSGOV`) & `FundTier::Mmf` (`TLMMF-A`): `0%` buy/sell, `0.15%/yr` drag (`TLUSGOV`), `1.8%/yr` yield (`TLMMF-A`).
  - Supports `RMF Mode` code display and emits cross-AMC execution notes (`ONEAM`, `SCBAM`, `TISCO`, `KTAM`).
- **Crypto 4H:** Supports `leverage` (`1.0x`, `1.5x`, `2.0x`, `3.0x`), `borrow_apr`, `0.10%` trading fee, and intra-bar liquidation tracking via 4H `low`.
- **US ETF:** Supports configurable trading fee (`0%` default) in USD.

### FR-4: Offline-First & Online Live Data Mode
- **Navbar Toggle (`#mode-offline` / `#mode-online`):**
  - Always initializes in **`Offline`** mode on page load.
  - **`Offline`:** Loads `quant.sqlite` from browser IndexedDB, revalidating with `GET /api/db` (`If-None-Match` ETag → `304 Not Modified` when unchanged).
  - **`Online`:** Calls `GET /api/live?market=<tab>` to fetch current prices, caches in memory (`liveOverlay[tab]`), updates `USD/THB` display rate if `THB=X` is returned (unless custom FX is locked), and appends a synthetic latest bar to the exported CSV passed to WASM (preserving symbol alignment). If `/api/live` fails, displays a warning alert and gracefully falls back to `Offline` DB data.

### FR-5: Dashboard Analytics & SQLite Explorer
- **Decision Banner:** Regime badge, engine trigger badge (`Signal-Driven` / `Calendar {d}d`), data mode badge (`Online • Live` / `Offline • DB`), `Dashboard Only (Manual)` badge, and target allocation cards (`%`, currency amount, units, execution note).
- **Analytics Panels:** KPI summary cards, interactive SVG Equity Curve (hover readout + Strategy / Buy & Hold / Invested / #1 Asset overlay), Momentum Scores table (sortable `By Score` / `By Basket`), Year-by-Year table, Benchmark Comparison + Capital Sizing calculator, and Monthly Rotation Timeline (`YYYY-MM`, `From → To` transitions, MoM return `%`, all months newest-first).
- **SQLite Search Tab:** Read-only filtering across `crypto`, `wealthx`, `etf` tables plus custom `SELECT`/`WITH`/`PRAGMA` SQL console executing client-side in < 1 ms.

### FR-6: Scalable i18n, Display Currency & Themes
- Lazy-loaded locale manifest (`public/i18n/locales.json`) and dictionaries (`en.json`, `th.json`), strict **1:1 key parity** (`283` keys currently).
- Rust engines emit language-neutral `[[@@key|k=v]]` tokens decoded client-side by `trEngine()`. Zero hardcoded Thai text in Rust or JS.
- Instant `USD / THB` display currency toggle + editable `USD/THB` rate, plus 35 DaisyUI v5 themes.

### FR-7: State Persistence & Security
- Persists user settings across tabs via cookies: `quant_sim_v1` (basket order, `trigger_mode`, `signal_buffer_pct`, `rebal_days`, `order_mode`, capital, fees, DCA/rounds), `quant_theme`, `quant_lang`, `quant_fx`, and `quant_cur`.
- Optional Worker password protection (`QUANT_PASS` / `AUTH_SECRET`) using HMAC-SHA256 signed `HttpOnly` cookie (`quant_auth`) guarding both static assets and `/api/*`.
- Enforces SRI `integrity="sha384-..."` on `sql-wasm.js` and forbids inline `onclick=` handlers.

---

## 4. API & Data Contracts

### SQLite Schema (`quant.sqlite`)
- `crypto_bars(symbol, ts_ms, dt_utc, open, high, low, close, volume)` — `PRIMARY KEY (symbol, ts_ms) WITHOUT ROWID`
- `daily_bars(lake, symbol, date_utc, open, high, low, close, adj_close, volume)` — `PRIMARY KEY (lake, symbol, date_utc) WITHOUT ROWID` (`lake` in `'wealthx' | 'etf'`)
- `sync_meta(key, value)` — row counts, `built_at_utc`, latest `usd_thb`, `usd_thb_date`

### Worker Endpoints (`quant_app/cloudflare/src/lib.rs`)
- `GET | HEAD /api/db`: Streams `quant.sqlite` from R2 `QUANT_R2` (`Cache-Control: private, no-cache`), stripping `W/` and quotes from `If-None-Match` for Wrangler R2 compatibility.
- `GET /api/live?market=crypto|wealthx|etf`: Fetches live spot quotes (`data-api.binance.vision` for `crypto`; Yahoo Finance `v8/finance/chart` for `wealthx`/`etf`) and returns `{ market, fetched_at_utc, ts_ms, date_utc, quotes: [{ symbol, price }] }` with `Cache-Control: no-store` (`502` JSON error if upstream returns 0 quotes).

### WASM Bridge (`quant_app/cloudflare/public/wasm_bridge.js`)
- `runCrypto(csvText, queryObj)` / `runWealthx(csvText, queryObj)` / `runEtf(csvText, queryObj)` returning typed JSON responses decoded through `trEngine()`.

---

## 5. Non-Functional Requirements & Verification Gates

- **Zero Bloat Dependencies:** `sync_sqlite.py` uses Python stdlib only; `quant_app/cloudflare/Cargo.toml` requires no extra HTTP/date crates for `/api/live`.
- **Line Endings & Thai Terminology:** Enforce Unix `LF` (`.gitattributes`). In all Thai UI/docs, always use **`ค่าธรรมเนียม`** (never transliterate English "fee" into Thai characters per `GEMINI.md`).
- **Release Verification Commands:**
  1. `cd quant_app/cloudflare; cargo check --target wasm32-unknown-unknown` → `0` errors.
  2. `cd quant_app; .\engine-wasm\build_wasm.ps1` → builds `cloudflare/public/quant_wasm.wasm`.
  3. `cd quant_app; python .\prep-data\scripts\verify_sqlite_to_wasm.py` → verifies `quant.sqlite` row counts + WASM parity for both `calendar` and `signal` modes across Crypto, WealthX (incl. `TLUSHD`, `TUSTREASURY`, `KT-ENERGY`), and US ETF.
  4. UI & i18n verification → verifies valid JS syntax, `LF` line endings, SRI hash, zero `onclick=`, 1:1 `en.json`/`th.json` key parity, and zero Thai leaks in Rust/EN output.

---

## 6. Backlog / Pending Decisions

1. **Uncommitted Workspace Changes:** Pending commit for `TUSTREASURY` (`GOVT`) & `KT-ENERGY` (`XLE`) integration + `quant_app/SPEC.md`.
2. **Rebrand `WealthX` → `Thai Fund` / `Fund`:** Decide between UI/i18n-only label rename vs full internal rename (`engine_wealthx` / `lake='wealthx'` / `/api/live?market=fund` + cookie migration).
3. **Additional Low-Fee E-Class / Regional Funds (Optional):** Evaluate adding `SCBSEMI(E)` (`SMH`), `SCBNK225(E)` (`EWJ`/Nikkei), `SCBINDIA(E)` (`INDA`), and `KKP US500-UH-E`.
4. **Production Release Steps:** Upload updated `quant.sqlite` via `npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --remote`, run `npx wrangler deploy`, and push commits to `origin/main`.
