# Rebalance Quant (v2) — Project Specification

> **Project Name:** `Rebalance Quant` (`rebalance/`)  
> **Status:** Implemented v2, Phases 1-77 complete on branch `feat/rebalance-build` (not yet merged to `main`); the v1 `quant_app/` dashboard and legacy `crypto_quant/`/`etf_quant/` CLIs have been removed from the repo. The `wealthx_quant/` CLI is omitted from v2.  
> **Boundary:** **Dashboard Only (Manual Execution)** — generates rebalance recommendations, Quant signals, target allocations, and fee-adjusted simulations without automated order execution.

---

## 1. Product Vision & Goals

`Rebalance Quant` v2 evolves the v1 multi-tab backtester into a **data-driven, multi-market Rebalance Dashboard with Quant**:

1. **Brand & Domain Neutrality:** Rename from `WealthX / Quant Desk` to **`Rebalance Quant`**, unbinding Thai mutual funds from any single broker/app name (`WealthX`) so any Thai Fund / SCB E-Class / US ETF / future regional market works uniformly.
2. **100% Spot-Only (No Margin / Leverage):** Remove all crypto leverage, borrow APR, interest drag, and intra-bar liquidation logic from v2. Both `Crypto` and `Fund` operate strictly on **1x Spot** allocations.
3. **One Unified Multi-Market Workspace:** Replace separate hardcoded tabs with a single **`Rebalance`** workspace plus **`SQLite Search`**. The workspace selects any market from `daily_markets[]` **or** `crypto_markets[]` through one localized Type / Region / Market selector (`Fund`/`TH`, `Fund`/`US`, `Crypto`/`Global`, etc.) driven completely by `config/markets.json` + `i18n/{en,th}.json`; Fund markets run `engine-daily.rs`, crypto markets run `engine-crypto.rs`, behind identical Core Settings, KPI cards, and charts. No RMF / alt-code mode exists in v2.
4. **One Unified Daily Quant Engine:** Merge v1's duplicated `engine_wealthx.rs` and `engine_etf.rs` into a single **data-driven `engine-daily.rs`** parameterized by market configuration and SQLite price series, alongside `engine-crypto.rs` (4H Spot rotation).
5. **Single Source of Truth (`config/markets.json`):** Adding a new fund, ETF, coin, region, or market requires **editing `markets.json` + `i18n/*.json` + syncing data only** — zero Rust recompilation or multi-file manual plumbing.
6. **Deduplicated SQLite Lake:** Drop the redundant `lake` partition column from `daily_bars` so shared tickers (`SGOV`, `SHLD`, `XLE`, `IVV`, `THB=X`, etc.) are stored once and reusable by any market.
7. **Offline-First + On-Demand Live Overlay:** Always boot in **`Offline`** mode from IndexedDB-cached `quant.sqlite`; switch to **`Online`** on demand to overlay real-time Binance/Yahoo quotes via `/api/live`.
8. **Modular Frontend (`public/js/*.js`):** Split the monolithic v1 `index.html` script (~2,500 lines) into focused vanilla ESM modules under `cloudflare/public/js/` without introducing a Node build step/bundler.

---

## 2. Target Directory Structure (`rebalance/`)

```text
rebalance/
├── SPEC.md                          # Authoritative v2 project specification (this document)
├── README.md                        # v2 build, sync, dev & deployment guide
├── CHANGELOG.md                     # Phase-by-phase implementation history
├── config/
│   └── markets.json                 # Single source of truth for markets, assets, fees, FX & presets
├── engine-wasm/
│   ├── Cargo.toml                   # crate: rebalance-quant-wasm (`lib.rs` maps kebab-case files via `#[path = "..."]`)
│   ├── build-wasm.ps1
│   ├── build-wasm.sh
│   └── src/
│       ├── lib.rs
│       ├── common.rs                # Shared stats, TriggerMode, hysteresis, DCA, curves, i18n tokens
│       ├── config.rs                # Serde structs deserializing MarketConfig passed from JS/JSON
│       ├── engine-daily.rs          # Unified daily Spot rotation engine (TH Fund, US ETF, any future region/market)
│       ├── engine-crypto.rs         # 4H Spot crypto rotation engine (1x Spot only; no leverage/liquidation)
│       └── wasm-api.rs              # Raw-buffer entrypoints (runDaily & runCrypto), no wasm-bindgen
├── prep-data/
│   ├── sync-r2.ps1
│   ├── sync-r2.sh
│   ├── data/                        # Gitignored local cache (`quant.sqlite`)
│   └── scripts/
│       ├── sync-sqlite.py           # Zero-dep Python stdlib builder reading config/markets.json
│       ├── check-ui-i18n.py         # UI & i18n gate (JS syntax, locale parity, encoding hygiene)
│       ├── verify-sqlite-to-wasm.py # End-to-end SQLite -> WASM verification across all markets & modes
│       └── verify-wasm-runner.mjs   # Node runner invoked by verify-sqlite-to-wasm.py
└── cloudflare/
    ├── package.json                 # Dependency-free JS worker (wrangler dev/deploy scripts only)
    ├── wrangler.toml                # R2 QUANT_R2, ASSETS binding (run_worker_first), main = src/index.js
    ├── src/
    │   └── index.js                 # JavaScript worker: auth gate, /api/db (R2 + ETag), /api/live (config-driven quotes)
    └── public/
        ├── index.html               # Clean Tailwind v4 + DaisyUI v5 HTML shell (zero inline onclick)
        ├── quant-wasm.wasm          # Built output from engine-wasm/
        ├── wasm-bridge.js           # WASM loader & JSON boundary
        ├── config/
        │   └── markets.json          # Distribution copy of ../../config/markets.json (served to the browser)
        ├── i18n/
        │   ├── locales.json
        │   ├── en.json              # Strict 1:1 keys with th.json
        │   └── th.json
        └── js/
            ├── state.js             # Cookie persistence (rq_v2_sim, theme, lang, fx, cur), defaults
            ├── db.js                # sql.js WASM, IndexedDB ETag cache, /api/live overlay & CSV export
            ├── i18n.js              # Lazy locale loader & [[@@key|k=v]] token decoder
            ├── controls.js          # Market selector, draggable Top-K basket, trigger/DCA inputs
            ├── charts.js            # Apache ECharts equity curve (DaisyUI-token themed), lead-asset overlay, KPIs & tables
            ├── search.js            # SQLite Search explorer & read-only SQL console
            └── main.js              # Bootstrap, Online/Offline switch, localhost dev auto-reload
```

---

## 3. Single Source of Truth (`config/markets.json`)

Every consumer (`sync-sqlite.py`, `cloudflare/src/index.js` via static JSON import, `engine-daily.rs`, and frontend `js/controls.js`) reads the same market definitions from `rebalance/config/markets.json`.

### Top-Level Shape

```json
{
  "schema_version": 2,
  "crypto_markets": [
    {
      "id": "crypto_global_4h",
      "type": "crypto",
      "region": "GLOBAL",
      "region_key": "region.global",
      "name_key": "market.cryptoGlobal.name",
      "desc_key": "market.cryptoGlobal.desc",
      "interval": "4h",
      "provider": "binance",
      "currency": "USD",
      "fx_symbol": null,
      "default_capital": 1000,
      "default_top_k": 2,
      "default_rebal_days": 7,
      "default_trigger_mode": "signal",
      "default_signal_buffer_pct": 3.0,
      "allow_fee_override": true,
      "regime": { "symbol": "BTCUSDT", "ma_type": "EMA", "period": 200 },
      "lookbacks_days": [20, 30, 45],
      "cash_options": [
        { "id": "USDT", "label_key": "ctrl.cash", "note_key": "eng.crypto.noteUsdt" }
      ],
      "assets": [
        { "id": "BTCUSDT", "data_symbol": "BTCUSDT", "role_key": "eng.crypto.roleBtc", "buy_fee": 0.001, "sell_fee": 0.001, "defensive": false },
        { "id": "ETHUSDT", "data_symbol": "ETHUSDT", "role_key": "eng.crypto.roleEth", "buy_fee": 0.001, "sell_fee": 0.001, "defensive": false },
        { "id": "SOLUSDT", "data_symbol": "SOLUSDT", "role_key": "eng.crypto.roleSol", "buy_fee": 0.001, "sell_fee": 0.001, "defensive": false },
        { "id": "BNBUSDT", "data_symbol": "BNBUSDT", "role_key": "eng.crypto.roleBnb", "buy_fee": 0.001, "sell_fee": 0.001, "defensive": false },
        { "id": "XRPUSDT", "data_symbol": "XRPUSDT", "role_key": "eng.crypto.roleXrp", "buy_fee": 0.001, "sell_fee": 0.001, "defensive": false },
        { "id": "PAXGUSDT", "data_symbol": "PAXGUSDT", "role_key": "eng.crypto.rolePaxg", "buy_fee": 0.001, "sell_fee": 0.001, "defensive": true }
      ],
      "benchmark_primary_id": "BTCUSDT",
      "presets": []
    }
  ],
  "daily_markets": [
    {
      "id": "th_fund",
      "type": "fund",
      "region": "TH",
      "region_key": "region.th",
      "name_key": "market.thFund.name",
      "desc_key": "market.thFund.desc",
      "currency": "THB",
      "fx_symbol": "THB=X",
      "price_field": "adj_close",
      "default_capital": 35000,
      "default_top_k": 1,
      "default_rebal_days": 30,
      "default_trigger_mode": "signal",
      "default_signal_buffer_pct": 3.0,
      "allow_fee_override": true,
      "regime": { "symbol": "IVV", "ma_type": "SMA", "period": 200 },
      "lookbacks_days": [21, 63, 126],
      "core_alignment_symbols": ["IVV", "QQQM", "VT", "GLDM", "SMH", "SGOV"],
      "hurdle_symbol": "SGOV",
      "cash_options": [
        { "id": "THB", "data_symbol": null, "drag_yr": 0.0, "fixed_yield_yr": 0.0, "label_key": "ctrl.cash", "note_key": "eng.daily.noteThb" }
      ],
      "assets": [
        { "id": "TLUS500-UH-X", "data_symbol": "IVV", "role_key": "eng.wx.roleSp500", "buy_fee": null, "sell_fee": null, "drag_yr": null, "defensive": false, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "TLUSNDQ-UH-X", "data_symbol": "QQQM", "role_key": "eng.wx.roleNdx", "buy_fee": null, "sell_fee": null, "drag_yr": null, "defensive": false, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "TLWORLD-X", "data_symbol": "VT", "role_key": "eng.wx.roleWorld", "buy_fee": null, "sell_fee": null, "drag_yr": null, "defensive": false, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "ONE-GOLD-X-UH", "data_symbol": "GLDM", "role_key": "eng.wx.roleGold", "buy_fee": null, "sell_fee": null, "drag_yr": null, "defensive": true, "note_key": "eng.wx.noteOneam" },
        { "id": "TLDEFENSE", "data_symbol": "SHLD", "role_key": "eng.wx.roleDefense", "buy_fee": 0.005, "sell_fee": 0.0, "drag_yr": 0.005, "defensive": true, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "SCBSEMI(A)", "data_symbol": "SMH", "role_key": "eng.wx.roleSemi", "buy_fee": 0.0107, "sell_fee": 0.0, "drag_yr": 0.0116, "defensive": false, "note_key": "eng.wx.noteScbam" },
        { "id": "TLUSHD-UH", "data_symbol": "SCHD", "role_key": "eng.wx.roleHighDiv", "buy_fee": 0.01, "sell_fee": 0.0, "drag_yr": 0.0148, "defensive": false, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "TUSTREASURY", "data_symbol": "GOVT", "role_key": "eng.wx.roleTreasury", "buy_fee": 0.005, "sell_fee": 0.0, "drag_yr": 0.005, "defensive": true, "note_key": "eng.wx.noteTisco" },
        { "id": "KT-ENERGY", "data_symbol": "XLE", "role_key": "eng.wx.roleEnergy", "buy_fee": 0.015, "sell_fee": 0.0, "drag_yr": 0.0156, "defensive": true, "note_key": "eng.wx.noteKtam" },
        { "id": "TLUSGOV", "data_symbol": "SGOV", "role_key": "eng.daily.hurdleRole", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0015, "defensive": true, "note_key": "eng.daily.noteUsgov" },
        { "id": "TLMMF-A", "data_symbol": "TLMMF-A", "role_key": "eng.wx.roleMmf", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "fixed_yield_yr": 0.018, "defensive": true, "note_key": "eng.daily.noteMmf" }
      ],
      "benchmark_primary_id": "TLUS500-UH-X",
      "presets": []
    },
    {
      "id": "us_etf",
      "type": "fund",
      "region": "US",
      "region_key": "region.us",
      "name_key": "market.usEtf.name",
      "desc_key": "market.usEtf.desc",
      "currency": "USD",
      "fx_symbol": null,
      "price_field": "adj_close",
      "default_capital": 1000,
      "default_top_k": 2,
      "default_rebal_days": 30,
      "default_trigger_mode": "signal",
      "default_signal_buffer_pct": 3.0,
      "allow_fee_override": true,
      "regime": { "symbol": "VTI", "ma_type": "SMA", "period": 200 },
      "lookbacks_days": [21, 63, 126],
      "core_alignment_symbols": ["VTI", "QQQ", "GLD", "TLT", "XLE", "SGOV"],
      "hurdle_symbol": "SGOV",
      "cash_options": [
        { "id": "USD", "data_symbol": null, "drag_yr": 0.0, "fixed_yield_yr": 0.0, "label_key": "ctrl.cash", "note_key": "eng.etf.noteUsd" }
      ],
      "assets": [
        { "id": "VTI", "data_symbol": "VTI", "role_key": "eng.etf.roleVti", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": false, "note_key": "eng.etf.noteRot" },
        { "id": "QQQ", "data_symbol": "QQQ", "role_key": "eng.etf.roleQqq", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": false, "note_key": "eng.etf.noteRot" },
        { "id": "GLD", "data_symbol": "GLD", "role_key": "eng.etf.roleGld", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteRot" },
        { "id": "TLT", "data_symbol": "TLT", "role_key": "eng.etf.roleTlt", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteRot" },
        { "id": "SHLD", "data_symbol": "SHLD", "role_key": "eng.etf.roleShld", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteRot" },
        { "id": "XLE", "data_symbol": "XLE", "role_key": "eng.etf.roleXle", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteRot" },
        { "id": "SGOV", "data_symbol": "SGOV", "role_key": "eng.etf.roleSgov", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteSgov" }
      ],
      "benchmark_primary_id": "VTI",
      "presets": []
    }
  ]
}
```

- Every market entry carries `"type"` (`"fund"` | `"crypto"`), `"region"` (`"TH"` | `"US"` | `"GLOBAL"` | etc.), and i18n keys (`"region_key"`, `"name_key"`, `"desc_key"`) so region/market selectors localize cleanly across `en.json` and `th.json`.
- When an asset specifies `"buy_fee": null`, `"sell_fee": null`, or `"drag_yr": null`, the engine falls back to the market query's user-configurable default (`buy_fee`, `sell_fee`, `mgmt_fee_yr`).
- Adding another market or region (e.g., `th_scb_eclass` under `region: "TH"`, `jp_etf` under `region: "JP"`, or another crypto basket under `crypto_markets[]`) only requires adding an entry in `markets.json`, its tickers (collected automatically by `sync-sqlite.py`), and its i18n keys.

---

## 4. Database Schema v2 (`quant.sqlite`)

```sql
CREATE TABLE IF NOT EXISTS crypto_bars (
    symbol TEXT NOT NULL,
    ts_ms INTEGER NOT NULL,
    dt_utc TEXT NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL NOT NULL,
    PRIMARY KEY (symbol, ts_ms)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_crypto_dt ON crypto_bars (dt_utc);

CREATE TABLE IF NOT EXISTS daily_bars (
    symbol TEXT NOT NULL,
    date_utc TEXT NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    adj_close REAL NOT NULL,
    volume REAL NOT NULL,
    PRIMARY KEY (symbol, date_utc)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_daily_date ON daily_bars (date_utc);

CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
```

- **`schema_version = "2"`** in `sync_meta`.
- `sync-sqlite.py` computes the union of all `data_symbol`, `regime.symbol`, `hurdle_symbol`, `fx_symbol`, and `cash_options[].data_symbol` values across `daily_markets[]`, storing each Yahoo ticker **once** in `daily_bars` (eliminating duplicate `SGOV`, `SHLD`, `XLE`, etc.).

---

## 5. Unified Rust WASM Engine (`engine-wasm/`)

### `engine-daily.rs`
Replaces both `engine_wealthx.rs` and `engine_etf.rs`:
- **Inputs:**
  1. `csv_text: &str` — rows filtered/queried from `daily_bars` for the selected market's required symbols.
  2. `market_cfg_json: &str` — `DailyMarketConfig` from `config/markets.json`.
  3. `query_json: &str` — `DailyQuery`:
     `capital`, `top_k`, `buy_fee`, `sell_fee`, `mgmt_fee_yr`, `cash_fund`, `start_date`, `start_ym`, `end_ym`, `monthly_dca`, `deposits`, `assets`, `trigger_mode`, `signal_buffer_pct`, `rebal_days`.
- **Execution Behavior:**
  - Converts prices to market currency (`price * fx` if `fx_symbol` is set, else `price`) and applies annualized drag `(1.0 - drag_yr).powf(yrs)`.
  - Aligns calendar dates on `core_alignment_symbols`; assets with shorter histories (`SHLD`, newer funds) join cleanly once their warmup lookback completes.
  - Supports **`TriggerMode::Signal`** (daily check, instant exit on regime/hurdle failure, `signal_buffer_pct` hysteresis on risk-to-risk rotation) and **`TriggerMode::Calendar`** (`rebal_days` 1–365).
  - Momentum selection only: the first rebalance always buys basket[0] at 100%; later rebalances follow dual-momentum scores (no Order Mode).
  - Produces the unified `EngineResponse` (common.rs; equity curve, KPIs, yearly table, benchmark buy-and-hold rows, live momentum scores, target allocations, monthly timeline) using `[[@@key|k=v]]` i18n tokens.

### `engine-crypto.rs` (Spot-Only)
- Keeps 4H bar handling, USD Spot valuation, and fee accounting using `CryptoMarketConfig` JSON from `config/markets.json` and `cash_options` (`USDT`), supporting the same `TriggerMode`, `Monthly DCA`, and `Extra Rounds` as `engine-daily.rs`.
- **Removed in v2:** No `leverage`, `borrow_apr`, `total_interest`, `liq_count`, `liq_dates`, or `low_maps` liquidation — outputs align symmetrically with `EngineResponse` KPIs (`Switches / Fees`).

---

## 6. Cloudflare Worker (`cloudflare/src/index.js`, JavaScript)

- **Plain JavaScript, no Rust:** a dependency-free module Worker (`export default { fetch }`); no `worker-build`, no Cargo toolchain, no npm dependencies. `wrangler.toml` sets `main = "src/index.js"` with no `[build]` command.
- Imports `config/markets.json` at bundle time (`import marketsConfig from "../../config/markets.json"`).
- **Routes:**
  - `GET | HEAD /api/db`: Streams `quant.sqlite` from R2 (`QUANT_R2`), stripping `W/` and quotes from `If-None-Match` and passing `etagDoesNotMatch` to the R2 get; matching ETags return `304`.
  - `GET /api/live?market=<id>`: Looks up `<id>` dynamically from the bundled `markets.json` (any entry in `crypto_markets[]` → Binance Vision ticker price endpoint; any entry in `daily_markets[]` → union of its Yahoo Finance chart symbols) and returns `{ market, fetched_at_utc, ts_ms, date_utc, quotes: [{ symbol, price }] }` with `Cache-Control: no-store`.
  - Optional HMAC-SHA256 cookie auth (`quant_auth`, Web Crypto) guarding `/api/*` and static assets when `QUANT_PASS` / `AUTH_SECRET` is set.
  - Static asset serving via `ASSETS` binding (`run_worker_first = true`).

---

## 7. Frontend UX (Unified `Rebalance` Workspace + i18n Regions + `SQLite Search`)

1. **Top Navigation Bar:**
   - Brand: **`Rebalance Quant`** (`WASM` badge).
   - 2 Primary Tabs: **`Rebalance`** (one workspace covering every market type) · **`SQLite Search`**.
   - Global Controls: Sidebar toggle, Language toggle (`EN`/`TH`, default `en`), Theme selector (`35` DaisyUI themes, default `light`), editable `1$=XX.XX฿` FX chip (`fxRate`), `USD`/`THB` display switcher, **`Offline / Online`** toggle (**default `Offline`**), and **`Sync DB` / `Refresh Live`** button.
2. **Unified Controls & Localized Type/Region/Market Selector:**
   - All markets share the exact same UI pipeline and Core Settings layout: **Type / Region / Market Selector** → **Top-K Basket (Draggable & Tap-Reorderable)** → **Trigger Mode (`Signal-Driven` + `Switch Buffer %` or `Calendar` + `Rebalance Days`)** → **`Initial Capital`, `Top-K`**, plus **Advanced (`Period` / `Monthly DCA` / `Fee Overrides`)** (uninvested slots stay in fiat `Cash` automatically; no Cash Park dropdown, no Strategy Presets block, no Margin/Leverage dropdown, no RMF/alt-code toggle, and no status footer under the controls aside).
   - `Initial Capital` and `Monthly DCA` are entered in the active display currency (`$` / `฿`) and converted to the market's native currency using the header FX rate before invoking the WASM engine.
   - Selecting **`Calendar`** trigger mode automatically expands the **Advanced** section (and renders it expanded when loading a saved Calendar configuration); selecting **`Signal-Driven`** folds it. The open/fold only applies on an actual mode switch — re-tapping the already-active mode leaves a manually toggled Advanced section as-is.
   - The **Basket** section is collapsible (native `<details>`, expanded by default); tapping its heading folds/unfolds the chips without affecting the saved basket selection (the usage hint lives in the Basket info modal, which also notes the click-to-show/hide heading). A chevron at the heading's top-right edge (Flowbite `chevron-down`, pointing down while folded and rotating 180° to point up while unfolded, ordered before the preview pills so it stays on the top row) signals that it can be folded. When folded, the heading also shows a non-interactive preview of the first 3 chips; expanded shows all chips.
   - Every labeled control group places a proportional `(i)` info button (`ghost`, `text-base-content`) immediately beside its label (`gap-1`) that opens one shared DaisyUI modal with localized help text from `i18n/{en,th}.json` (including market descriptions and Basket/Top-K usage notes).
   - Regions and markets (`TH`, `US`, `Global`, etc.) are grouped and labeled dynamically from `config/markets.json` (`region_key`, `name_key`; `desc_key` text appears in the Market info modal) via `i18n/{en,th}.json` — switching `EN ↔ TH` immediately updates all region and market names (e.g., `TH • Thai Fund`, `US • US ETF`, `Global • Crypto 4H`, localized via `name_key` / `region_key`).
   - Persists one active market ID (`activeMarket.rebalance`) and per-market settings inside the `rq_v2_sim` cookie (`markets[marketId]`); old `activeMarket.fund`/`.crypto` cookies are migrated to `activeMarket.rebalance`.
   - Below `lg`, header controls form one horizontally scrollable row and controls stack above results at full width.
3. **Decision & Analytics Panels:**
   - Decision Banner with badges (`Regime`, `Signal-Driven` / `Calendar {d}d`, `Offline • DB` / `Online • Live`, `Dashboard Only (Manual)`), unified Spot KPIs (including `Switches / Fees`), allocation progress cards, Apache ECharts equity curve with Lead Asset (`#1`) toggle/overlay, Momentum Scores beside Benchmark Comparison, and Year-by-Year Returns beside Monthly Rotation Timeline (Benchmarks/Scores/Yearly tables and the timeline scroll with a 5-row viewport and sticky headers; all months newest-first, `From → To` transfers + MoM return %).
4. **Local Development DX:**
   - `wrangler dev` watches `src/index.js` and reloads automatically (no build step).
   - Keep `startDevAutoReload()` in `js/main.js` (active strictly on `localhost` / `127.0.0.1`) polling `index.html`, `js/*.js`, `i18n/*.json`, `config/markets.json`, and `quant-wasm.wasm`.
   - Verify UI changes against the dev server at `http://127.0.0.1:8787/` (hard-reload to bypass module cache); do not spin up ad-hoc test servers unless 8787 is unreachable.

---

## 8. Non-Functional Requirements & Verification Gates

- **Zero Extra Dependencies:** `sync-sqlite.py` uses Python stdlib only; `cloudflare/` is dependency-free JavaScript (no npm or Rust dependencies); frontend uses native browser ES modules + Tailwind/DaisyUI/sql.js/ECharts CDNs (`sql-wasm.js` and `echarts` pinned with SRI `integrity="sha384-..."`).
- **Naming Convention (`kebab-case`):** Use **`kebab-case` (`-`)** instead of `snake_case` (`_`) for **all** files and directories — including scripts (`.ps1`, `.sh`, `.py`), JS/web/WASM assets, Cargo package names, and Rust source files (`engine-daily.rs`, `engine-crypto.rs`, `wasm-api.rs` mapped in `lib.rs` via `#[path = "..."]`). Keep `snake_case` inside Rust only for module/symbol identifiers (`mod engine_daily;`).
- **Hygiene, Encoding & i18n:** Unix `LF` line endings and **UTF-8 (no BOM)** across all text files (using `Intl` formatters for 20+ locales); zero inline `onclick=`, zero hardcoded Thai in Rust or JS, 1:1 key parity across `en.json` and `th.json`, and proper Thai terminology (**`ค่าธรรมเนียม`**) per `GEMINI.md`.
- **DaisyUI-First Styling:** Always use DaisyUI default components/classes/theme tokens first; custom CSS is layout-only and must never override DaisyUI colors or component styles (zero hardcoded hex/`rgb()`/palette colors in `cloudflare/`, enforced by `check-ui-i18n.py`). **Charts — Apache ECharts:** every chart uses Apache ECharts (CDN, SRI-pinned), themed from DaisyUI tokens read at render time; no hand-rolled SVG/canvas chart code.
- **Icons & Info-on-Demand:** Inline SVG from Flowbite Icons (outline set, `currentColor`) only — no text-glyph icons or hand-drawn paths. Every labeled control group carries an info button immediately beside its label that opens one shared DaisyUI modal with localized explanation text (copy from i18n keys, never hardcoded text).
- **Responsive & Mobile-First:** Below `lg` controls stack above results full-width and header controls form one horizontally scrollable row; no horizontal page overflow at any width (wide content scrolls in-card); touch targets at least 40px on coarse pointers; text at least 12px (fixed-size badge glyphs exempt); no hover-only actions — everything must work by tap/click; verify at mobile width and desktop.
- **Trigger Mode ↔ Advanced:** Selecting `Calendar` auto-opens the Advanced section and selecting `Signal-Driven` folds it — but only when the trigger mode actually changes; re-tapping the active mode must not fight a manually toggled `<details>`. Initial render derives the open state from the saved trigger mode.
- **Asset-id Renames (`markets.json`):** When renaming an asset `id`, update both identical copies (`config/markets.json` + `cloudflare/public/config/markets.json`) and the SPEC §3 snippet together, and add a legacy alias in `sanitizeSettings()` (`state.js`) so cookie-saved baskets migrate instead of silently dropping the asset. Keep `data_symbol`/fees unchanged unless the rename is meant to change them.
- **Required Verification Gates Before Any Commit:**
  1. `cd rebalance/engine-wasm; cargo check --target wasm32-unknown-unknown` → `0` errors (and `node --check rebalance/cloudflare/src/index.js`).
  2. `cd rebalance; .\engine-wasm\build-wasm.ps1` → builds `cloudflare/public/quant-wasm.wasm`.
  3. `cd rebalance; python .\prep-data\scripts\verify-sqlite-to-wasm.py` → verifies `schema_version = 2` SQLite counts + Calendar & Signal WASM parity for every market in `config/markets.json`.
  4. `cd rebalance; python .\prep-data\scripts\check-ui-i18n.py` → verifies valid JS syntax across `public/js/*.js`, `LF` endings, zero BOM, zero mojibake, SRI hash, zero `onclick=`, 1:1 `en.json`/`th.json` keys, and zero Thai in Rust/worker sources.

---

## 9. Implementation Status & Changelog

Phases 1–77 are implemented on branch `feat/rebalance-build` (Phase 1 committed on `main` as a checkpoint before the branch was cut; Phases 2–77 committed incrementally on `feat/rebalance-build`, not yet pushed or merged to `main`).

- **Current Scope:** Unified `Rebalance` workspace + `SQLite Search`, config-driven `config/markets.json`, deduplicated `quant.sqlite` (`schema_version = 2`), unified Rust WASM `engine-daily.rs` + Spot-only `engine-crypto.rs`, dependency-free JS Cloudflare Worker (`cloudflare/src/index.js`), and DaisyUI v5 / Flowbite / mobile-first frontend UI.
- **Full Phase History (Phases 1–77):** See [CHANGELOG.md](./CHANGELOG.md).
