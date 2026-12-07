# Rebalance Quant (v2) — Project Specification

> **Project Name:** `Rebalance Quant` (`rebalance/`)  
> **Status:** Implemented v2, Phases 1-54 complete on branch `feat/rebalance-build` (not yet merged to `main`). Coexists alongside v1 `quant_app/` on `main`; legacy Python DuckDB CLIs `crypto_quant/`, `etf_quant/`, `wealthx_quant/` are omitted from v2.  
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
│       └── wasm-api.rs              # wasm-bindgen entrypoints: runDaily & runCrypto
├── prep-data/
│   ├── sync-r2.ps1
│   ├── sync-r2.sh
│   ├── data/                        # Gitignored local cache (`quant.sqlite`)
│   └── scripts/
│       ├── sync-sqlite.py           # Zero-dep Python stdlib builder reading config/markets.json
│       ├── check-ui-i18n.py         # UI & i18n gate (JS syntax, locale parity, encoding hygiene)
│       └── verify-sqlite-to-wasm.py # End-to-end SQLite -> WASM verification across all markets & modes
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
            ├── controls.js          # Market selector, presets, draggable Top-K basket, trigger/DCA inputs
            ├── charts.js            # Interactive SVG equity curve, lead-asset overlay, KPIs & tables
            ├── search.js            # SQLite Search explorer & read-only SQL console
            └── main.js              # Bootstrap, Online/Offline switch, localhost dev auto-reload
```

---

## 3. Single Source of Truth (`config/markets.json`)

Every consumer (`sync-sqlite.py`, `cloudflare/src/lib.rs` via `include_str!`, `engine-daily.rs`, and frontend `js/controls.js`) reads the same market definitions from `rebalance/config/markets.json`.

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
        { "id": "USDT", "label_key": "ctrl.cashUsdt", "note_key": "eng.crypto.noteUsdt" }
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
        { "id": "TLUSGOV", "data_symbol": "SGOV", "drag_yr": 0.0015, "fixed_yield_yr": null, "label_key": "ctrl.cashUsgov", "note_key": "eng.daily.noteUsgov" },
        { "id": "TLMMF-A", "data_symbol": null, "drag_yr": 0.0, "fixed_yield_yr": 0.018, "label_key": "ctrl.cashMmf", "note_key": "eng.daily.noteMmf" },
        { "id": "THB", "data_symbol": null, "drag_yr": 0.0, "fixed_yield_yr": 0.0, "label_key": "ctrl.cashThb", "note_key": "eng.daily.noteThb" }
      ],
      "assets": [
        { "id": "TLUS500-UH-X", "data_symbol": "IVV", "role_key": "eng.wx.roleSp500", "buy_fee": null, "sell_fee": null, "drag_yr": null, "defensive": false, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "TLUSNDQ-UH-X", "data_symbol": "QQQM", "role_key": "eng.wx.roleNdx", "buy_fee": null, "sell_fee": null, "drag_yr": null, "defensive": false, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "TLWORLD-X", "data_symbol": "VT", "role_key": "eng.wx.roleWorld", "buy_fee": null, "sell_fee": null, "drag_yr": null, "defensive": false, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "ONE-GOLD-X-UH", "data_symbol": "GLDM", "role_key": "eng.wx.roleGold", "buy_fee": null, "sell_fee": null, "drag_yr": null, "defensive": true, "note_key": "eng.wx.noteOneam" },
        { "id": "TLDEFENSE", "data_symbol": "SHLD", "role_key": "eng.wx.roleDefense", "buy_fee": 0.005, "sell_fee": 0.0, "drag_yr": 0.005, "defensive": true, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "SCBSEMI(A)", "data_symbol": "SMH", "role_key": "eng.wx.roleSemi", "buy_fee": 0.0107, "sell_fee": 0.0, "drag_yr": 0.0116, "defensive": false, "note_key": "eng.wx.noteScbam" },
        { "id": "TLUSHD", "data_symbol": "SCHD", "role_key": "eng.wx.roleHighDiv", "buy_fee": 0.01, "sell_fee": 0.0, "drag_yr": 0.0148, "defensive": false, "note_key": "eng.daily.noteSwitchFund" },
        { "id": "TUSTREASURY", "data_symbol": "GOVT", "role_key": "eng.wx.roleTreasury", "buy_fee": 0.005, "sell_fee": 0.0, "drag_yr": 0.005, "defensive": true, "note_key": "eng.wx.noteTisco" },
        { "id": "KT-ENERGY", "data_symbol": "XLE", "role_key": "eng.wx.roleEnergy", "buy_fee": 0.015, "sell_fee": 0.0, "drag_yr": 0.0156, "defensive": true, "note_key": "eng.wx.noteKtam" }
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
        { "id": "SGOV", "data_symbol": "SGOV", "drag_yr": 0.0, "fixed_yield_yr": null, "label_key": "ctrl.cashSgov", "note_key": "eng.etf.noteSgov" },
        { "id": "USD", "data_symbol": null, "drag_yr": 0.0, "fixed_yield_yr": 0.0, "label_key": "ctrl.cashUsd", "note_key": "eng.etf.noteUsd" }
      ],
      "assets": [
        { "id": "VTI", "data_symbol": "VTI", "role_key": "eng.etf.roleVti", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": false, "note_key": "eng.etf.noteRot" },
        { "id": "QQQ", "data_symbol": "QQQ", "role_key": "eng.etf.roleQqq", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": false, "note_key": "eng.etf.noteRot" },
        { "id": "GLD", "data_symbol": "GLD", "role_key": "eng.etf.roleGld", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteRot" },
        { "id": "TLT", "data_symbol": "TLT", "role_key": "eng.etf.roleTlt", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteRot" },
        { "id": "SHLD", "data_symbol": "SHLD", "role_key": "eng.etf.roleShld", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteRot" },
        { "id": "XLE", "data_symbol": "XLE", "role_key": "eng.etf.roleXle", "buy_fee": null, "sell_fee": null, "drag_yr": 0.0, "defensive": true, "note_key": "eng.etf.noteRot" }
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
     `capital`, `top_k`, `buy_fee`, `sell_fee`, `mgmt_fee_yr`, `cash_fund`, `start_ym`, `end_ym`, `monthly_dca`, `deposits`, `assets`, `trigger_mode`, `signal_buffer_pct`, `rebal_days`.
- **Execution Behavior:**
  - Converts prices to market currency (`price * fx` if `fx_symbol` is set, else `price`) and applies annualized drag `(1.0 - drag_yr).powf(yrs)`.
  - Aligns calendar dates on `core_alignment_symbols`; assets with shorter histories (`SHLD`, newer funds) join cleanly once their warmup lookback completes.
  - Supports **`TriggerMode::Signal`** (daily check, instant exit on regime/hurdle failure, `signal_buffer_pct` hysteresis on risk-to-risk rotation) and **`TriggerMode::Calendar`** (`rebal_days` 1–365).
  - Momentum selection only: the first rebalance always buys basket[0] at 100%; later rebalances follow dual-momentum scores (no Order Mode).
  - Produces unified `DailyResponse` (equity curve, KPIs, yearly table, benchmark buy-and-hold rows, live momentum scores, target allocations, monthly timeline) using `[[@@key|k=v]]` i18n tokens.

### `engine-crypto.rs` (Spot-Only)
- Keeps 4H bar handling, USD Spot valuation, and fee accounting using `CryptoMarketConfig` JSON from `config/markets.json` and `cash_options` (`USDT`), supporting the same `TriggerMode`, `Monthly DCA`, and `Extra Rounds` as `engine-daily.rs`.
- **Removed in v2:** No `leverage`, `borrow_apr`, `total_interest`, `liq_count`, `liq_dates`, or `low_maps` liquidation — outputs align symmetrically with `DailyResponse` KPIs (`Switches / Fees`).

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
   - All markets share the exact same UI pipeline and Core Settings layout: **Type / Region / Market Selector** → **Strategy Presets** → **Top-K Basket (Draggable)** → **Trigger Mode (`Signal-Driven` + `Switch Buffer %` or `Calendar` + `Rebalance Days`)** → **`Initial Capital`, `Top-K`, `Cash Park`**, plus Advanced **Period / DCA / Fee Overrides** (no Margin/Leverage dropdown, no RMF/alt-code toggle).
   - Regions and markets (`TH`, `US`, `Global`, etc.) are grouped and labeled dynamically from `config/markets.json` (`region_key`, `name_key`, `desc_key`) via `i18n/{en,th}.json` — switching `EN ↔ TH` immediately updates all region and market names (e.g., `TH • Thai Fund`, `US • US ETF`, `Global • Crypto 4H`, localized via `name_key` / `region_key`).
   - Persists one active market ID (`activeMarket.rebalance`) and per-market settings inside the `rq_v2_sim` cookie (`markets[marketId]`); old `activeMarket.fund`/`.crypto` cookies are migrated to `activeMarket.rebalance`.
3. **Decision & Analytics Panels:**
   - Decision Banner with badges (`Regime`, `Signal-Driven` / `Calendar {d}d`, `Offline • DB` / `Online • Live`, `Dashboard Only (Manual)`), allocation progress cards, unified Spot KPIs (including `Switches / Fees`), interactive SVG Equity Curve with Lead Asset (`#1`) toggle/overlay, Sortable Momentum Scores (`By Score` / `By Basket`), Year-by-Year Returns, Benchmark Comparison, and Monthly Rotation Timeline (Benchmarks/Scores/Yearly tables and the timeline scroll with a 5-row viewport and sticky headers; all months newest-first, `From → To` transfers + MoM return %).
4. **Local Development DX:**
   - `wrangler dev` watches `src/index.js` and reloads automatically (no build step).
   - Keep `startDevAutoReload()` in `js/main.js` (active strictly on `localhost` / `127.0.0.1`) polling `index.html`, `js/*.js`, `i18n/*.json`, `config/markets.json`, and `quant-wasm.wasm`.

---

## 8. Non-Functional Requirements & Verification Gates

- **Zero Extra Dependencies:** `sync-sqlite.py` uses Python stdlib only; `cloudflare/` is dependency-free JavaScript (no npm or Rust dependencies); frontend uses native browser ES modules + Tailwind/DaisyUI/sql.js CDN (`sql-wasm.js` pinned with SRI `integrity="sha384-..."`).
- **Naming Convention (`kebab-case`):** Use **`kebab-case` (`-`)** instead of `snake_case` (`_`) for **all** files and directories — including scripts (`.ps1`, `.sh`, `.py`), JS/web/WASM assets, Cargo package names, and Rust source files (`engine-daily.rs`, `engine-crypto.rs`, `wasm-api.rs` mapped in `lib.rs` via `#[path = "..."]`). Keep `snake_case` inside Rust only for module/symbol identifiers (`mod engine_daily;`) or existing legacy v1 paths.
- **Hygiene, Encoding & Security:** Unix `LF` line endings and **UTF-8 (no BOM)** across all text files (using `Intl` formatters for 20+ locales); zero inline `onclick=`, zero hardcoded Thai in Rust or JS, 1:1 key parity across `en.json` and `th.json`, and proper Thai terminology (**`ค่าธรรมเนียม`**) per `GEMINI.md`. **DaisyUI-first styling:** always use DaisyUI default components/classes/theme tokens first; custom CSS is layout-only and must never override DaisyUI colors or component styles (zero hardcoded hex/`rgb()`/palette colors in `cloudflare/`, enforced by `check-ui-i18n.py`). **Icons:** inline SVG from Flowbite Icons (outline set, `currentColor`) only — no text-glyph icons or hand-drawn paths. **Info-on-demand:** every labeled control group carries an info button that opens a DaisyUI modal with its explanation (copy from i18n keys, never hardcoded text). **Responsive/mobile-first:** below `lg` controls stack above results full-width; no horizontal page overflow at any width (wide content scrolls in-card); touch targets at least 40px on coarse pointers; text at least 12px (fixed-size badge glyphs exempt); no hover-only actions — everything must work by tap/click; verify at mobile width and desktop.
- **Required Verification Gates Before Any Commit:**
  1. `cd rebalance/cloudflare; cargo check --target wasm32-unknown-unknown` → `0` errors.
  2. `cd rebalance; .\engine-wasm\build-wasm.ps1` → builds `cloudflare/public/quant-wasm.wasm`.
  3. `cd rebalance; python .\prep-data\scripts\verify-sqlite-to-wasm.py` → verifies `schema_version = 2` SQLite counts + Calendar & Signal WASM parity for every market in `config/markets.json`.
  4. `cd rebalance; python .\prep-data\scripts\check-ui-i18n.py` → verifies valid JS syntax across `public/js/*.js`, `LF` endings, zero BOM, zero mojibake, SRI hash, zero `onclick=`, 1:1 `en.json`/`th.json` keys, and zero Thai in Rust/EN outputs.

---

## 9. Implementation Roadmap (Phases 1–54)

Phases 1-54 are implemented on `feat/rebalance-build` (Phase 1 committed on `main` as a checkpoint before the branch was cut; Phases 2-9 committed per phase on the branch, not yet pushed or merged).

| Phase | Scope | Deliverable |
|---|---|---|
| **Phase 1** | Config & Data Pipeline | `rebalance/config/markets.json`, v2 `sync-sqlite.py` (deduplicated `daily_bars` without `lake`), `sync-r2.{ps1,sh}`, seeded local `quant.sqlite` (`schema_version = 2`). |
| **Phase 2** | Unified Rust WASM Engine | `engine-wasm/` with `config.rs`, unified `engine-daily.rs`, Spot-only `engine-crypto.rs`, `wasm-api.rs` (`runDaily`, `runCrypto`) mapped in `lib.rs` via `#[path = "..."]`, plus `verify-sqlite-to-wasm.py` passing for `th_fund`, `us_etf`, `crypto_global_4h`. |
| **Phase 3** | Data-Driven Worker (superseded by Phase 13) | `rebalance/cloudflare/` (`workers-rs` embedding `config/markets.json` for `/api/live`, R2 `/api/db`, auth gate, `wrangler.toml`). |
| **Phase 4** | Modular Multi-Market UI | Split `public/index.html` + `public/js/*.js` + `public/i18n/{locales,en,th}.json`, featuring the unified `Rebalance` workspace, i18n Type/Region/Market selectors (`Fund`/`TH`, `Fund`/`US`, `Crypto`/`Global`), `Offline/Online` toggle, `Signal-Driven`/`Calendar` modes, and dev auto-reload. |
| **Phase 5** | Docs, Verification & Cutover | `rebalance/README.md`, full verification pass, R2 `--remote` & `wrangler deploy` testing before retiring v1 `quant_app/` and legacy CLIs. |
| **Phase 6** | Unify Workspace & Drop RMF | Single `Rebalance` workspace covering both `daily_markets[]` and `crypto_markets[]`; remove RMF/alt-code (`alt_id`, `use_alt_codes`, `allow_alt_code_toggle`) from `markets.json`, Rust engine, UI and i18n; update this SPEC and re-run all four verification gates. |
| **Phase 7** | Remove Daily Target | Drop `default_target_daily` / `target_daily` and the capital sizing calculator from config, Rust engines, UI, i18n and this SPEC; re-run all four verification gates. |
| **Phase 8** | Remove Benchmark Comparison (superseded by Phase 9) | Drop the `benchmarks` response array and panel. Superseded the same day by Phase 9, which restores them. |
| **Phase 9** | Restore Benchmark Comparison (Scrollable) | Bring back the `benchmarks` response array and Benchmark Comparison panel (reverting Phase 8); long tables (Benchmarks, Scores, Yearly) and the monthly timeline scroll with a 5-row viewport (`.rq-scroll5`, sticky headers). Re-run all four verification gates. |
| **Phase 10** | FX / Display-Currency Refresh Fix | FX chip and display-currency switch live-refresh every converted amount: results panels, equity-curve axis, and SQLite Search prices (USD-native symbols, except `THB=X` quoted in THB). |
| **Phase 11** | FX Refresh for Engine-Built Strings | `action_summary` amounts and benchmark fee notes are re-decoded in JS with display-currency amounts (`decodeAction` + token overrides); add the multiline `eng.*.actionItem` / `eng.*.bhNoteFees` i18n keys and make the UI gate catch multiline engine keys. |
| **Phase 12** | FX Equivalent Line | The Final Equity KPI shows the opposite-currency equivalent converted with the header FX multiplier (`fmtOther`), so editing the FX chip visibly rescales an equivalent amount in every display mode. |
| **Phase 13** | Cloudflare Worker in JavaScript | Replace the Rust `workers-rs` worker with a dependency-free JS worker (`src/index.js`): same `/api/db` (R2 + ETag), config-driven `/api/live`, HMAC cookie auth (`QUANT_PASS`/`AUTH_SECRET`), ASSETS serving; delete `cloudflare/Cargo.*` and `src/lib.rs`; `wrangler.toml` drops the `worker-build` command. Engine WASM stays Rust. Re-run all verification gates. |
| **Phase 14** | Basket Toggle Stability | Basket chips toggle via one canonical class set (no conflicting background/text classes), and page/aside scroll positions are preserved across re-renders so changing the basket does not collapse or jump the layout. |
| **Phase 15** | Empty-Basket State | Deselecting the last basket chip shows the localized empty-basket message (not the generic no-results text) and clears the cached response so FX/display refreshes cannot resurrect stale results. |
| **Phase 16** | Keep Layout Mounted (Less Flicker) | During recomputation the previous results stay mounted (dimmed + `aria-busy`) instead of blanking; the equity-curve container keeps a stable minimum height, and control re-renders preserve aside scroll and keyboard focus. |
| **Phase 17** | Empty Basket Keeps Zeroed Layout | With no asset selected the results column keeps the exact selected-state structure (KPI cards, allocation, curve area, tables) rendered from a zeroed response, instead of collapsing to a lone message card. |
| **Phase 18** | Basket Sequence Numbers | Selected basket chips show their bare sequence number (`1`, `2`, ...) like v1; numbers renumber in place on toggle/reorder without rebuilding the controls panel. |
| **Phase 19** | Basket Numbers Only | Simplify Phase 18: plain `1 2 3` sequence numbers only (no `#` prefix, no START badge, no extra i18n key). |
| **Phase 20** | Monthly Timeline Matches v1 | Monthly Rotation Timeline is a Month/Transfer/Holdings/Return table like v1 (START row, `From -> To` / `+In` / `-Out` transfers, HOLD badge, changed-row highlight), still inside the 5-row scroll viewport. |
| **Phase 21** | Circular Basket Numbers | Basket sequence numbers render as theme-matched circles (base-100 fill, primary ring/number) so `1 2 3` stand out against both the chip and every DaisyUI theme. |
| **Phase 22** | DaisyUI Default Colors Only | Chart series, legend swatches, and lead-overlay stroke use DaisyUI default theme tokens (`--color-primary` / `--color-warning` / `--color-error` / `--color-base-content`) instead of hardcoded hex/Tailwind palette colors; no custom theme colors are introduced anywhere. |
| **Phase 23** | No Custom CSS Over DaisyUI | Remove our color overrides on DaisyUI components (sticky-header background, lead-overlay stroke color, sequence-number colors); remaining custom CSS is layout-only (sizes, scroll viewport, sticky positioning) and colors come solely from DaisyUI defaults/utilities, so themes such as `emerald` render exactly as DaisyUI defines them. |
| **Phase 24** | Selected Chip Uses Primary-Content | Selected basket chips use DaisyUI `text-primary-content` (not hardcoded `text-white`) so chip text stays readable on light primaries such as `emerald`. |
| **Phase 25** | Complete Daisy-Default Color Sweep | No hardcoded colors anywhere in the UI or worker (login page rebuilt with DaisyUI utilities); `check-ui-i18n.py` now fails on hex/rgb()/palette-class colors so custom colors cannot creep back. |
| **Phase 26** | Basket Number Contrasts With Circle | Sequence numbers use DaisyUI `text-base-content` on the `bg-base-100` circle (dark on light themes, light on dark themes) so the digit always contrasts with its circle fill instead of blending via the primary color. |
| **Phase 27** | Equity Chart Rebuilt Like v1 | Gradient area fill under the strategy line, left axis labels, first/middle/last date labels, hover crosshair with readout, and the `#1` lead-asset series (first basket asset from SQLite prices) with legend; colors remain DaisyUI default tokens. |
| **Phase 28** | Top-K Capped to Basket Size | The Holdings (Top-K) selector only offers up to the number of selected basket assets and the value is clamped to match, so Top-3 with a 2-asset basket can no longer silently behave like Top-2. |
| **Phase 29** | Pair Dashboard Panels | Momentum Scores sits beside Benchmark Comparison, and Year-by-Year Returns sits beside Monthly Rotation Timeline (two-column rows, top-aligned). |
| **Phase 30** | Dropdowns Use DaisyUI Defaults | Remove the custom translucent `bg-base-200/70` override from every select (the gray haze was ours, not DaisyUI); selects render with DaisyUI's default solid background, and the FX chip uses solid `bg-base-100` to match. |
| **Phase 31** | DaisyUI-First Ground Rule | Record the standing rule in `AGENTS.md`, this SPEC (§8), and the `frontend-ui` agent guide: DaisyUI defaults first, custom CSS layout-only, no hardcoded colors (gate-enforced). |
| **Phase 32** | Banner/KPI Readability | Solid DaisyUI badges in the decision banner (no washed-out soft variants), larger/darker KPI labels and allocation text, bolder action line, and no duplicated cash badge in the allocation heading. |
| **Phase 33** | Mobile / Responsive Layout | Below `lg` the dashboard stacks controls above results at full width (sticky/scrolling aside only on desktop), tables keep a readable minimum width and scroll horizontally inside their cards, and the equity chart scales by width on small screens. |
| **Phase 34** | Responsive/Mobile Ground Rule | Record the mobile-first ground rule in `AGENTS.md`, this SPEC (§8), and the `frontend-ui` agent guide; compliance sweep: label text raised to >=12px, coarse-pointer touch targets >=40px, and tap-friendly basket reorder buttons (move left/right) so ordering works without drag-and-drop. |
| **Phase 35** | Compact Mobile Header | Below `lg` the header controls form one horizontally scrollable row (theme/language/FX/currency/mode/sync) instead of stacking full-width rows that ate half the first screen; desktop header unchanged. |
| **Phase 36** | Decode Hurdle Score Label | The hurdle row in Momentum Scores renders its engine token through the locale decoder (was showing raw `[[@@eng.daily.hurdleName|symbol=SGOV]]`), and the locale text placeholder now matches the engine param (`{symbol}`). |
| **Phase 37** | Monthly Timeline Starts With Capital | The oldest monthly row opens with the starting capital amount in the display currency (`Start ฿35,000.00 → …` / USD equivalent) before the first holdings, instead of the START badge alone. |
| **Phase 38** | Monthly Start Is Fiat Only | The oldest monthly row opens with the fiat starting amount alone (`Start ฿35,000.00`) — no arrow into a fund badge; the first position bought stays in the Holdings column. |
| **Phase 39** | First Buy Is Basket[0] | The first momentum rebalance always buys the first selected basket asset at 100% (starting fiat goes into basket[0] before hurdle/regime rules apply; Sequence/StartFirst already start there), so the monthly timeline opens `Start <capital> -> basket[0]` (the START row always shows basket[0] as the first buy, even when signal-mode trading changes holdings later in the first month). |
| **Phase 40** | Fiat Cash Park Option (TH Fund) | Thai-fund Cash Park gains a pure fiat THB option (`THB`, no yield) alongside TLUSGOV/TLMMF-A, mirroring the USD cash option already available for US ETF. |
| **Phase 41** | Capital Entered in Display Currency | Initial Capital (and Monthly DCA) are entered in the displayed currency (default USD: entering `100` means $100) and converted to the market's native currency at the FX rate before running the engine; the label shows the active symbol ($/฿). |
| **Phase 42** | Remove Order Mode | Delete the Order Mode dropdown and all `order_mode` plumbing (config, UI state, engine query/branches, i18n): Momentum is the only selection mode, with the Phase 39 first-buy-basket[0] rule. Sequence/StartFirst were redundant (all markets defaulted to Momentum; StartFirst duplicated the first-buy rule). |
| **Phase 43** | Clarify Trigger Modes | Label semantics made explicit in the UI: Signal checks daily with hysteresis (new DCA cash waits for the next switch), Calendar rebalances every N days (30 = first trading day of month) and invests that month's DCA in the same rebalance — engine order already injects DCA before execution. |
| **Phase 44** | Trigger Mode Info Modal | Replace the always-visible hint with an info button beside the Trigger Mode label that opens a DaisyUI modal explaining both modes on demand. |
| **Phase 45** | Info Buttons On Every Control | Generalized the Phase 44 pattern: every labeled control group (Market, Presets, Basket, Trigger, Capital, Top-K, Cash Park, Advanced) gets an info button opening one shared DaisyUI modal with localized explanations (Cash Park lists each option's note from config); icon-only controls use inline SVG (info, chevrons), never text glyphs; recorded as a standing rule in §8. |
| **Phase 46** | Larger Info Buttons | Info buttons use the `btn-sm` circle size with a 20px primary-colored icon (was `btn-xs`/14px in label gray, which read as a faint dot); on coarse pointers the ground-rule media query already raises them to 40px targets. |
| **Phase 47** | Bigger Info Buttons, Neutral Color | Info buttons are 40px circular targets with a 24px icon in neutral `base-content` color (dense-layout sizing per Material icon-button guidance; DaisyUI pattern uses inline SVG at fixed utility sizes) — size was the visibility problem, not color; supersedes the Phase 46 primary-color sizing. |
| **Phase 48** | Remove Unused Market Desc + Presets UI | Drop the market description line under the selector and the always-empty Strategy Presets block (every market has `presets: []`); the market description remains available in the Market info modal. |
| **Phase 49** | Flowbite Icons Ground Rule | All UI icons are inline SVG copies from Flowbite Icons (outline set): info-circle, chevron-left/right, bars, chart-outline replace hand-drawn paths; recorded in `AGENTS.md`, §8, and the `frontend-ui` agent guide. |
| **Phase 50** | Info Buttons Without Circle Disc | Info buttons drop the `btn-circle` modifier (the visible disc was ours, from that DaisyUI modifier) and use ghost square buttons instead; the Flowbite info-circle glyph itself is unchanged. |
| **Phase 51** | Info Icon Matches Label Text | Info icons use full `text-base-content` color and the DaisyUI button-icon stroke (2.5) so the glyph visually matches the semibold label text and theme instead of sitting faint beside it. |
| **Phase 52** | Info Icons Beside Their Labels | Label rows place the info button immediately after the label text (`gap-1`, proportional 20px desktop button with 14px glyph; 40px on coarse pointers) instead of spreading it to the far edge with `justify-between`. |
| **Phase 53** | Remove Aside Status Block | Drop the run-status/sys-info footer under the controls (status text and DB size/ETag line) — the panel ends with the last control group. |
| **Phase 54** | Calendar Auto-Opens Advanced | Selecting Calendar trigger mode always expands the Advanced section (and it renders expanded when a saved Calendar setup loads). |
