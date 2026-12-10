# Wealth Rebalance — Technical Specification

> **Project:** `wealth-rebalance-dashboard` (`rebalance/`, Spec-Driven & AI-Coded)  
> **Boundary:** Dashboard Only — Manual Execution, **100% Spot-Only**  
> **Stack:** `config/markets.json` -> `quant.sqlite` (`schema_version = 2`) -> Rust WASM (`rebalance-quant-wasm`) -> Cloudflare JS Worker (`src/index.js`) -> Vanilla ESM + Tailwind v4 + DaisyUI v5 + Apache ECharts  
> **Runbook:** [README.md](./README.md) · **History:** [CHANGELOG.md](./CHANGELOG.md)

---

## 1. Hard Invariants (NEVER Violate)

| Area | MUST | MUST NOT |
|---|---|---|
| **Scope** | Dashboard-only rebalance signals, target allocations & simulations; 100% 1x Spot | No auto-trading, no leverage/margin/borrow APR/liquidation, no RMF/alt-code mode |
| **Config** | Drive markets, assets, fees & FX from `config/markets.json` (kept byte-identical to `cloudflare/public/config/markets.json`) | Never hardcode markets, tickers, or fees in Rust, Worker, or JS |
| **Dependencies** | Python stdlib only (`prep-data/`); dependency-free JS Worker (`cloudflare/`); browser ESM + SRI-pinned CDNs (`sql-wasm.js`, `echarts`) | No `pandas`/`pyarrow`, no npm packages or Rust in `cloudflare/`, no frontend bundler |
| **UI & Styling** | DaisyUI v5 default classes/tokens; Apache ECharts (token-themed); Flowbite outline SVG icons; mobile-first (`<lg` stacked, >=40px coarse touch targets incl. tabs/summaries/sort buttons, >=12px text incl. table cells, badge glyphs exempt); multi-part info copy as intro + bullets | No hardcoded hex/`rgb()`/palette colors, no v4 `*-bordered` classes (v5 borders by default), no custom CSS over DaisyUI colors, no hand-drawn SVG charts/icons, no inline `onclick=`, no hover-only actions, no run-on-paragraph info modals |
| **Encoding & i18n** | UTF-8 (no BOM), Unix `LF`, `kebab-case` filenames; strict 1:1 `en.json` / `th.json`; Rust emits `[[@@key|k=v]]` tokens; Thai uses `ค่าธรรมเนียม` | No BOM/CRLF/mojibake, no hardcoded Thai in Rust/Worker/JS, never write `ฟี` for fee |

---

## 2. System Map (By Agent Domain)

| Layer | Path | Owner Agent | Responsibility |
|---|---|---|---|
| **Config** | `rebalance/config/markets.json` (+ mirror `cloudflare/public/config/markets.json`) | `data-pipeline` | Single source of truth for markets, assets, fees, FX, regime & lookbacks |
| **Data & Gates** | `rebalance/prep-data/` (`sync-sqlite.py`, `sync-r2.{ps1,sh}`, `compute-signals.py`, `compute-signals-runner.mjs`, `verify-sqlite-to-wasm.py`, `verify-wasm-runner.mjs`, `check-ui-i18n.py`) | `data-pipeline` | Build local `prep-data/data/quant.sqlite` + signal snapshots, upload to R2 (gated), run parity & UI/i18n gates (incl. byte-identical `markets.json` mirror + zero v4 `*-bordered`) |
| **WASM Engine** | `rebalance/engine-wasm/` (`lib.rs`, `common.rs`, `config.rs`, `engine-daily.rs`, `engine-crypto.rs`, `wasm-api.rs`, `tests/`) | `engine-rust` | Rust WASM Spot rotation engines compiled to `cloudflare/public/quant-wasm.wasm` |
| **Worker** | `rebalance/cloudflare/src/index.js`, `wrangler.toml` | `engine-rust` | Dependency-free JS Worker: R2 `/api/db`, live `/api/live`, read-only `/api/signal`, optional HMAC auth, `ASSETS`; no cron / `scheduled` handler |
| **Frontend** | `rebalance/cloudflare/public/` (`index.html`, `wasm-bridge.js`, `i18n/*.json`, `js/*.js`) | `frontend-ui` | Unified `Rebalance` workspace + `SQLite Search` SPA |

---

## 3. Config & Data Contract (`data-pipeline`)

- **Source of Truth:** Read [config/markets.json](./config/markets.json) directly (never copy-paste market JSON into docs). Keep `config/markets.json` and `cloudflare/public/config/markets.json` byte-identical.
- **Active Markets (`schema_version = 2`):**

| Market ID | Type / Region | Interval / Source | Currency / FX | Regime & Hurdle | Default Cash |
|---|---|---|---|---|---|
| `crypto_global_4h` | `crypto` / `GLOBAL` | `4h` / Binance | `USD` / none | `BTCUSDT > EMA200`, `> 0%` | `USDT` |
| `th_fund` | `fund` / `TH` | `1d` / Yahoo (`adj_close`; `GOVT` proxy for `TUSTREASURY`) + official NAV (Talis / ONEAM / SCBAM / KTAM, `nav_source`) | `THB` / `THB=X` | `IVV > SMA200`, `> SGOV` | `THB` |
| `us_etf` | `fund` / `US` | `1d` / Yahoo (`adj_close`) | `USD` / none | `VTI > SMA200`, `> SGOV` | `USD` |

- **Config Rules:**
  - Adding a market/asset = edit `markets.json` (+ mirror) + `i18n/{en,th}.json` + re-sync SQLite (zero Rust changes).
  - `buy_fee`, `sell_fee`, or `drag_yr` set to `null` falls back to user query defaults (`buy_fee`, `sell_fee`, `mgmt_fee_yr`); per-market UI defaults come from `default_buy_fee`, `default_sell_fee`, `default_mgmt_fee_yr` in the market config (no hardcoded fee branches in `state.js`).
  - Assets with `fixed_yield_yr` are synthesized inside the engine and skipped by network sync (no current market uses this; TLMMF-A moved to its official NAV in Phase 97).
  - Renaming an asset `id`: update both `markets.json` copies and add a migration alias in `sanitizeSettings()` (`js/state.js`).
- **SQLite Schema v2 (`quant.sqlite`, `sync_meta.schema_version = "2"`):**
  - `crypto_bars(symbol, ts_ms, dt_utc, open, high, low, close, volume)` — `PRIMARY KEY (symbol, ts_ms) WITHOUT ROWID`, index on `dt_utc`.
  - `daily_bars(symbol, date_utc, open, high, low, close, adj_close, volume)` — `PRIMARY KEY (symbol, date_utc) WITHOUT ROWID`, index on `date_utc`. No `lake` column; each shared Yahoo ticker (`SGOV`, `SHLD`, `XLE`, `THB=X`, ...) is stored once.
  - `sync_meta(key PRIMARY KEY, value)`.
- **Official NAV sources (Phases 97–98):** assets (and cash options) carrying **`nav_source` + `nav_code`** fetch daily NAV directly from the manager, stored as flat daily bars under the asset's own `data_symbol` (open=high=low=close=adj_close=NAV, volume 0), with `price_currency: "THB"` (market currency → the engine applies no FX) and `drag_yr: 0.0` (official NAV is already net of management fees; buy/sell fees unchanged). **Pure NAV — no proxy splice.** Sources:
  - `talis` — `https://nav.talisam.co.th/index_NAV_Sum_Table.jsp?p_fund_code=<code>&p_lang=TH&start_fund=start_fund` (since inception, parsed `date d/m/Y | NAV`).
  - `ktam` — `https://www.ktam.co.th/page/th/nav-list-table/fifetf-fund-information/<code>` (inline `navDataAll` array, ISO dates; `KT-ENERGY` = `KT-ENERGY-A`, since 2011-05-04).
  - `scbam` — `https://www.scbam.com/funddata/navinc/NAVINC_<code>.json` (`[{AsOfDate:"/Date(ms)/", NAV_U}]`; the ms is **Bangkok** midnight, so the date must be taken in +07:00 — a UTC conversion shifts every date a day early; `SCBSEMI(A)` since 2021-06-15).
  - `oneam` — `POST https://api.one-asset.com/api/Fund/GetNAVHistory` `{fundCode}` → `Result[].{FundPriceDate, NavPublish}`. ONEAM exposes only a **~4-month rolling window** (no `startDate`/paging), so old rows are not backfillable — our cache accumulates forward from the first sync. `ONE-GOLD-X-UH` (IPO 4–9 Jun 2026, registered 9–10 Jun 2026) therefore has no official rows before 2026-08-10 and becomes scoreable ~Feb 2027.
  - `TUSTREASURY` (TISCO) has **no public history endpoint** (SPA API needs an auth token) and keeps its `GOVT` Yahoo proxy (iShares US Treasury = the fund's master fund) — tracked in `PLAN-backlog.md`.
  A fund simply has no bars (and no score) before its own first NAV: `TLMMF-A` 2016-12-09, `TLUSNDQ-UH-X` 2025-02-13, `TLUS500-UH-X` 2025-03-12, `TLUSGOV`/`TLWORLD-X` 2026-01-05, `TLUSHD-UH` 2026-04-29, `TLDEFENSE` 2026-07-22, `KT-ENERGY` 2011-05-04, `SCBSEMI(A)` 2021-06-15, `ONE-GOLD-X-UH` 2026-08-10 (API window; real inception 2026-06-09/10). Yahoo keeps the regime/hurdle/FX series, `core_alignment_symbols` (IVV/QQQM/VT/GLDM/SMH/SGOV), the `us_etf` asset list and `TUSTREASURY`; the SPA's SQLite→CSV export (`dailySymbolsFor`) and the worker's `/api/live` symbol list both include `core_alignment_symbols`, because the engine aligns its timeline on them and the old Thai proxies no longer supply QQQM/VT. **Known consequence:** momentum scores are computed on the raw fetched series, so `th_fund` mixes THB NAV returns (official-NAV funds, FX effect included) with USD proxy returns (`TUSTREASURY` and the `SGOV` hurdle); a market-currency scoring pass is a documented follow-up, not part of these phases.
- **Signal snapshots (Phase 96, manual-sync):** every `sync-r2.{ps1,sh}` run recomputes `prep-data/data/signals/<marketId>.json` + `signals/latest.json` via `scripts/compute-signals.py` + `scripts/compute-signals-runner.mjs` — same parity path (SQLite -> `export_csvs()` imported from `verify-sqlite-to-wasm.py` -> same `quant-wasm.wasm`, raw-buffer ABI copied from `verify-wasm-runner.mjs`), default-settings signal-mode query per market (config defaults incl. explicit `default_*_fee`, all market assets, native currency). Snapshot: `{ schema_version: 1, market_id, regime_bull, action_summary, top_k, set, currency, ts, changed, prev_set, prev_ts }`; `changed` = order-insensitive Top-K **set** difference vs the previous stored snapshot. `-Upload` puts them under the R2 `signals/` prefix alongside `quant.sqlite` (same gated switch). **No cron, no worker-side computation, no automatic R2 writes.**

---

## 4. Rust WASM Engine & JS Worker Contract (`engine-rust`)

### Rust WASM (`rebalance/engine-wasm/`, crate `rebalance-quant-wasm`)
- **ABI (`wasm-api.rs`):** Raw-buffer exports `runDaily(csv, marketCfgJson, queryJson)` and `runCrypto(csv, marketCfgJson, queryJson)` (no `wasm-bindgen`). Returns unified `EngineResponse` JSON (equity curve, KPIs, yearly returns, benchmarks, momentum scores, target allocations, monthly timeline) with `[[@@key|k=v]]` i18n tokens.
- **Daily Engine (`engine-daily.rs`):**
  - `DailyQuery`: `capital`, `top_k`, `buy_fee`, `sell_fee`, `mgmt_fee_yr`, `cash_fund`, `start_date`, `start_ym`, `end_ym`, `monthly_dca`, `dca_plan`, `deposits`, `assets`, `trigger_mode`, `signal_buffer_pct`, `rebal_days`.
  - Applies FX (`price * fx` when `fx_symbol` is set) and annual drag `(1 - drag_yr)^yrs`; aligns dates on `core_alignment_symbols` so shorter-history assets (e.g., `SHLD`) join cleanly after warmup.
  - **Currency-aware FX (Phase 97):** a series whose `price_currency` equals the market currency skips the FX multiplier (`series_fx`), so official THB NAVs are never converted twice.
  - **As-of scoring (Phase 97):** `calc_scores` reads the latest bar **on or before** each evaluation/lookback date instead of demanding an exact bar (exact bar preferred, byte-identical to the old behavior). An older bar is accepted only while at most **10 engine evaluation dates** separate it from the target (`SCORE_STALE_EVAL_DATES`, a guard against dead/closed series); no bar at or before the target (pre-inception) still yields no score — never any look-ahead. This is what lets Thai-calendar NAVs keep a score on US-calendar dates; without it a held fund lost its score on every Thai holiday and signal mode force-sold it (measured 187→47 switches on `TLUS500-UH-X`).
  - **Benchmark curve anchoring (Phase 97):** the curve's benchmark (`benchmark_primary_id`) buys at the first evaluation date its series is priced and rides the `invested` line before that (mirroring `eval_buy_hold`); a short-history primary is never bought at a fabricated price. Pre-anchor points therefore report the contribution line, not a fund value; contributions made before the anchor are not part of the benchmark (matching `eval_buy_hold`).
  - **Recommendation sizing (Phase 98.2):** `targets[].amount` and the `action_summary` token amounts are `last_bar_equity × weight` (the value the Final Equity KPI reports), not `capital × weight`, so the action headline/ticket math matches the current portfolio after growth and DCA. `qty` follows the same base.
  - **DCA inputs (Phase 100.1):** contributions are native currency and month-level (never per rebalance):
    - `monthly_dca` (flat) is injected on the change of calendar month, **except in the anchor month** (the first month of the run), which contributes `0`.
    - `dca_plan` (optional, `YYYY-MM:amount` CSV, `,` or `;` separated, same style as `deposits`) is a **per-month override**: a month present in the plan contributes exactly its amount (even `0`, i.e. "no contribution this month"), and a plan entry for the **anchor month** makes the anchor month contribute too. Amounts are native currency; malformed keys, non-finite values and negatives are ignored.
    - `deposits` (`YYYY-MM:amount`, optional action/asset columns) stay **additive on top of** the effective amount in every month, anchor month included.
    - `common.rs` exposes `parse_dca_plan` + `effective_dca(plan, ym, monthly_dca, is_first)` and every site calls that helper — the strategy month block, the benchmark curve and all `eval_buy_hold` benchmarks (plus the crypto "spread the monthly DCA across current positions" branch), so the strategy, its benchmark and the buy-&-hold rows stay consistent. TWR shares and `total_invested`/`contrib_count` bookkeeping use the effective amount (exactly the injected cash, no double counting).
    - An **absent or empty** `dca_plan` reproduces the pre-100.1 behavior (flat `monthly_dca`, no anchor-month contribution). The frontend sends the field only in `custom` mode (`main.js` `buildQuery`); `base_plus` sends the same plan as additive `deposits`, and `equal` sends no plan at all (it only forwards the legacy `deposits` field, which has no UI).
- **Crypto Engine (`engine-crypto.rs`):** 4H USD Spot rotation with the same `TriggerMode`, DCA, and `EngineResponse` KPI shape (`Switches / Fees`).
- **Shared Rotation Rules (`common.rs`):**
  - **Momentum-only:** First rebalance buys `basket[0]` at 100%; subsequent rebalances follow dual-momentum scores. Uninvested slots stay in fiat `Cash`.
  - **`TriggerMode::Signal`:** Checks every bar; instant exit on regime/hurdle failure; `signal_buffer_pct` hysteresis on risk-to-risk switches.
  - **`TriggerMode::Calendar`:** Rebalances every `rebal_days` (1–365; `30` = first trading day of month); monthly DCA injects before rebalance execution.

### Cloudflare Worker (`rebalance/cloudflare/src/index.js`)
- Plain ES module (`export default { fetch }`), `wrangler.toml` sets `main = "src/index.js"`, `ASSETS` (`run_worker_first = true`), R2 binding `QUANT_R2`.
- `GET | HEAD /api/db`: Stream `quant.sqlite` from R2; strip `W/` and quotes on `If-None-Match` (`etagDoesNotMatch` -> `304`).
- `GET /api/live?market=<id>`: Dynamically fetch quotes from Binance Vision (crypto) or Yahoo Finance (daily) using imported `config/markets.json`; return `{ market, fetched_at_utc, ts_ms, date_utc, quotes: [{ symbol, price }] }` with `Cache-Control: no-store`. Config entries carrying `nav_source` are **skipped** (Phases 97–98): official NAV is not an intraday quote and has no Yahoo ticker, so their latest published NAV from `quant.sqlite` stays authoritative; as-of scoring keeps those funds rankable on the live bar.
- `GET /api/signal` (Phase 96): stream `signals/latest.json` from R2 with `Cache-Control: no-store`; object missing -> `404` JSON (frontend falls back silently). Read-only — the worker never computes signals; snapshots come from the manual sync pipeline. Auth-gated by the same `/api/*` gate as `/api/db`. No `[triggers]` / `scheduled` export exists by design (manual-only R2 policy).
- Optional HMAC-SHA256 cookie auth (`quant_auth`) guarding `/api/*` and assets when `QUANT_PASS` / `AUTH_SECRET` is set.

---

## 5. Frontend UX Contract (`frontend-ui`)

- **Modules (`cloudflare/public/js/`):** `state.js` (per-market sim settings in `localStorage['rq_sim_v3']`; the legacy `rq_v2_sim` cookie is migrated once on boot — written to localStorage, then deleted — and is read/written only as the fallback when localStorage throws, so restricted mode still persists; exports `sanitizeSettings`), `db.js` (sql.js + IndexedDB ETag cache + `/api/live`), `i18n.js` (`[[@@key|k=v]]` decoder), `controls.js`, `charts.js` (Apache ECharts), `search.js`, `main.js` (boot + `localhost` auto-reload + `runSeq` generation guard), plus the Phase 95 feature pack: `risk.js` (drawdown/risk analytics), `export.js` (browser xlsx writer + sheet builders + `monthlyEnriched` shared with charts), `share.js` (`#s=` base64url setup links), `tickets.js` (target rows for the workbook `Summary` sheet: `computeTargets`; the card itself was removed in Phase 101), `alerts.js` (signal-change banner), `sweep.js` (parameter sweep), `scenarios.js` (named setups), `widgets.js` (orchestrated integration host for all seven).
- **Navigation & Mode:**
  - 2 tabs: **`Rebalance`** (all markets) and **`SQLite Search`**.
  - **Navbar:** Fixed `#sidebar-toggle` hamburger immediately left of the brand logo (always visible; never inside the settings modal). Desktop shows tabs + header controls (`EN`/`TH` default `en`, 35 DaisyUI themes default `light`, editable FX pill via `<label class="input input-sm">` `1$=XX.XX฿` (saving the rate re-runs the engine on non-search tabs when display currency ≠ market native currency, since `toNativeAmount()` feeds FX-converted capital/DCA into WASM; otherwise only the display refreshes), `USD`/`THB` display switcher — the `rq2_cur` cookie is written before re-rendering (no stale-currency flash), the select is seeded from that cookie at boot (`getDisplayCurrency()`) so a saved currency survives reloads, and switching rescales every market's `capital` and `monthly_dca` by the FX factor, **`Offline`/`Online`** default `Offline`, **`Sync DB`/`Refresh Live`**). Below `lg`, a far-right Flowbite cog button (`#settings-gear`) opens a DaisyUI settings modal holding the moved tabs + header controls stacked vertically (close button + backdrop/Esc); switching a tab auto-closes it. Bootstrap failures render a visible `alert alert-error` in `#results-view` (no silent boot).
- **Controls Sidebar (exact order, no footer status block):**
  1. **Type / Region / Market Selector** (localized via `region_key`, `name_key`; `desc_key` shown in Market info modal).
  2. **Basket (`<details>`, expanded by default; fold state `basket_open` persisted per market in the `rq_sim_v3` localStorage key via recompute-free `onBasketToggle`):** Draggable + tap-reorderable (`←`/`→`) single-line pills with circular sequence numbers (`1 2 3`); top-right Flowbite `chevron-down` rotates 180° when open; folded state previews the first 3 chips. The selected set is the strategy's universe (engine `assets` query).
  3. **Trigger Mode:** `Signal-Driven` (`Switch Buffer %`) or `Calendar` (`Rebalance Days`). Switching to `Calendar` opens **Advanced** and switching to `Signal-Driven` folds it — only when `modeChanged` is true.
  4. **Core Inputs (`grid-cols-2`):** `Initial Capital` (entered in active display currency `$`/`฿`, min `10`, rendered rounded to 2 decimals, converted via FX rate) and `Top-K` (capped to selected basket size). Uninvested slots stay in fiat `Cash` (no Cash Park dropdown).
  5. **Advanced (`<details>`):** Period (`type="month"` Start/End), `Monthly DCA` (display currency, rendered rounded to 2 decimals; this is the **base** amount the DCA Plan card modulates), and Fee Overrides.
  - Every labeled control group places a proportional `(i)` Flowbite info button (`ghost`, `text-base-content`, desktop `w-5 h-5`, mobile >=40px) beside its label (`gap-1`) opening one shared DaisyUI info modal; multi-part explanations use one-line intro + `<ul>` bullets.
- **Results Panel (keep mounted on recompute/empty basket — zero flicker; the extras host below it renders the DCA plan, the saved scenarios and the sweep modal):**
  - **Decision Hero Card:** `border-l-4` Bull/Bear accent, solid badges, target allocation cards (the cash card label comes from `ctrl.cash`: `Cash` / `เงินสด`) — the cards carry code / percentage / amount, so no separate action-headline text line (removed in Phase 98.3).
- **KPI strip (Phase 101.1):** one card, eight cells in a single strip — Final Equity, Total Return (ROI), CAGR, Max Drawdown, Switches, Fees, Invested, Net Profit. Two columns on phones, four at `md`, eight at `xl`, hairline dividers only (no per-KPI cards). Every value is `.mono-num`; Return/CAGR/Profit keep the success/error coloring and Max Drawdown stays `text-error`.
- **Analysis group (Phase 101.2, collapsible):** one card whose header row carries the title, the **Parameter Sweep** button and a Show/Hide toggle; the body holds, in order: **Equity Curve → Momentum Scores | Benchmark Comparison → Year-by-Year | Monthly Rotation Timeline → Drawdown**. Fold state persists per browser in the `rq2_analysis` cookie (default **open**). Charts are created lazily and resized when the group expands — a hidden container has zero width, so painting before expansion would leave a 0px canvas; both charts also carry a `ResizeObserver` because the runtime Tailwind build can apply the chart height a frame after first paint (Phase 101.6 fixed a blank drawdown chart that way).
  - **Equity Curve:** Apache ECharts with exactly two series — **Strategy** and **Benchmark** (no holdings overlay and no invested line since Phase 100.2). The benchmark anchors at the same first-priced date as `eval_buy_hold` (pre-anchor it rides the invested line). Both series use DaisyUI `--color-*` tokens.
  - **Paired 2-Column Tables (`.rq-scroll5` 5-row sticky-header viewports):**
    - Row 1: **Momentum Scores** (`By Score` / `By Basket`; basket assets + the hurdle baseline row — daily markets only, crypto has none) | **Benchmark Comparison**
    - Row 2: **Year-by-Year Returns** | **Monthly Rotation Timeline** (`Start <capital>` oldest row, newest-first, `From → To` transfers + MoM %)
- **Phase 95 Feature Pack (below the core panels, rendered by `widgets.js` into stable `display:contents` hosts `#rq-alerts-host` / `#rq-extras` — the 2-column pairing above is unchanged):**
  - **Signal-change banner:** first render per market per page load compares against the `rq_signal_<marketId>` localStorage baseline; dismiss persists until the signal actually changes again; **the comparison signature strips recommendation amounts (`amt=…`), so equity growth or DCA edits never count as a signal change** (the raw head is still stored for display); amounts re-decoded by `widgets.js` `actionDecoder()`. **Phase 96 server path:** `widgets.js` makes one best-effort same-origin `fetch('api/signal')` per page load (4 s abort); when the active market's snapshot has `changed=true` and its `ts` is unseen (`rq_signal_srv_<marketId>` localStorage), a server banner (`alerts.serverChanged` + `server` tag, set `from -> to`, decoded action line formatted from the snapshot's native currency, snapshot timestamp) takes precedence; dismiss stores the seen `ts` (one alert per server change per browser). 404 / offline / timeout -> the Phase 95 local baseline path runs unchanged.
- **Navbar actions (Phases 101.3/101.5):** `Export to Excel` is a single button (label above `sm`, icon-only below) that builds the four-sheet `.xlsx` described next; **`Share`** opens the native share sheet when `navigator.share` exists and otherwise copies the current URL (`location.href`, which already mirrors the setup since Phase 100.4). Both live in `#header-actions`, a header node outside `#header-controls-row`, so they stay visible on mobile instead of moving into the settings modal. The old Export & Tools card, the dropdown menu (Copy summary/Copy targets) and the three CSV buttons are gone.
- **Browser-built workbook (Phase 101.3):** the `.xlsx` is written in the browser (hand-written ZIP + SpreadsheetML, `CompressionStream('deflate-raw')` when available, store-only fallback) with four sheets — `Summary` (KPIs + settings + target rows), `Timeline`, `Yearly`, `Switches`. No third-party library, no vendor blob, works offline.
  - **DCA Plan card (Phase 100.3, full-width card below the analysis group):** three modes. `Every month` (default) keeps the flat `Monthly DCA` for every month except the run's anchor month. `Custom` lets a listed month contribute its own amount instead (`0` skips that month, unlisted months keep the base amount) and is sent to the engine as `dca_plan`. `Base + extra` keeps the flat amount every month and adds the listed amounts on top, sent as additive `deposits`. Rows are `Month | Amount | delete` with `Add month` and `Fill range` (fills every month between Start/End from the response range, capped at 120 rows, preserving existing values); a total line reports `n months · amount`. Amounts are stored in the **display currency** as `dca_plan: [['YYYY-MM', amount], …]` inside `rq_sim_v3` (sanitised: YM regex, ≥0, deduped last-wins, sorted, capped), converted with `toNativeAmount()` for the engine and rescaled on a USD↔THB switch. Edits apply on `change` (blur/Enter), force one repaint (`extrasDirty`) even while a field is focused, re-run the engine and restore the caret by month + column. The anchor month receives cash only when the plan names it.
- **Target Allocation card:** **removed from the UI in Phase 101** — it duplicated the Decision Hero cards. The data lives on as the target rows in the workbook `Summary` sheet (`computeTargets`); `Copy targets`/`targetsText` were removed in Phase 101.5, so the clipboard no longer carries targets. Stale `rq_holdings_*` keys stay unread.
  - **Drawdown card (inside the analysis group):** underwater ECharts curve + six risk KPI cards (Max/Current DD, Sharpe, Sortino, Volatility/yr, Win Rate, Longest Recovery; annualization 2190 steps crypto / 252 daily; contribution-adjusted returns so DCA never fakes losses).
  - **Saved Scenarios card:** up to 12 named setups per market (`rq_scenarios_<marketId>`), Load restores via `sanitizeSettings` + re-run, Compare overlays each saved query's equity curve re-run client-side on one ECharts instance.
  - **Parameter Sweep modal (button in the analysis group header):** Top-K 1..min(basket,5) × buffer [0,.5,1,2,3,5] (Signal) or rebal days [7,14,21,30,60,90] (Calendar); yields to the event loop between cells, abortable (partial results), CAGR / Max-DD heatmap via ECharts visualMap (token colors only).
  - **Live URL sync + share links (Phase 100.4):** the address bar always mirrors the active market's setup — `#s=<base64url(JSON)>` carrying the 15-key settings subset plus `cur` (the display currency those numbers are stored in; a 60-month plan still keeps the hash near 1.7 KB). A settings mutation writes `rq_sim_v3` and pushes **one** debounced (400 ms) history entry after a string-compare dedupe (`main.js` `persistSim` → `scheduleUrlSync`); `popstate` re-applies the hash (settings + `cur`, never rescaling the stored numbers) and re-runs the engine. The hash wins at boot: applied before the first render through `sanitizeSettings`, then normalised once with `replaceState` so Back leaves the page instead of replaying the first render. An unparsable or unknown-market link keeps the local state, replaces the hash with the current state and shows a localized warning. Two tabs on the same origin share `rq_sim_v3` and the URL (last writer wins) — known and accepted.
- **Dev Verification:** Verify at `http://127.0.0.1:8787/` (hard-reload) on mobile (375px) and desktop.

---

## 6. Verification Gates (Required Before Commit)

```powershell
# Run from the repo root. Steps 3-4 need Python (stdlib) + Node (parity runner + JS syntax check).
# 1) Rust WASM check + JS Worker syntax (cargo test optional when host MSVC/Linux linker is installed)
cargo check --target wasm32-unknown-unknown --manifest-path rebalance/engine-wasm/Cargo.toml
node --check rebalance/cloudflare/src/index.js

# 2) Rebuild WASM artifact (whenever engine-wasm/ changes)
cd rebalance; .\engine-wasm\build-wasm.ps1; cd ..

# 3) SQLite -> WASM parity (all markets, Calendar + Signal)
python rebalance\prep-data\scripts\verify-sqlite-to-wasm.py

# 4) UI, JS syntax, i18n 1:1 parity, DaisyUI color & SRI gate
python rebalance\prep-data\scripts\check-ui-i18n.py
```
