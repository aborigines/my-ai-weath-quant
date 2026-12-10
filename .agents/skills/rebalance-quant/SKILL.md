---
name: rebalance-quant
description: >-
  Runbook, architecture guide, build/verify commands, and UI/UX ground rules for
  Wealth Rebalance (wealth-rebalance-dashboard / rebalance/ — spec-driven,
  AI-coded multi-market Dual Momentum dashboard on Cloudflare Workers JS + R2
  quant.sqlite + Rust WASM + sql.js + DaisyUI v5 + Apache ECharts). Use when
  working on rebalance/, adding or tuning markets/assets in config/markets.json,
  modifying the Rust WASM engines, syncing quant.sqlite/R2, or updating the
  Cloudflare Worker or frontend SPA.
---

# Wealth Rebalance Skill Guide (`wealth-rebalance-dashboard`)

Authoritative references:
- Product & technical specification: [SPEC.md](../../../rebalance/SPEC.md)
- Quickstart & deploy guide: [README.md](../../../rebalance/README.md)
- Phase history: [CHANGELOG.md](../../../rebalance/CHANGELOG.md)
- Single source of truth config: [markets.json](../../../rebalance/config/markets.json)
- Repo rules & Thai terminology: [AGENTS.md](../../../AGENTS.md) · [GEMINI.md](../../../GEMINI.md)

---

## 1. Architecture & Boundary

- **Boundary:** **Dashboard Only (Manual Execution)** — 100% **Spot-Only** (no leverage, borrow APR, liquidation, or RMF/alt-code mode).
- **Single Source of Truth (`rebalance/config/markets.json`):** Consumed by `prep-data/scripts/sync-sqlite.py`, `cloudflare/src/index.js`, `engine-wasm/`, and `cloudflare/public/js/`. Also copied identically to `rebalance/cloudflare/public/config/markets.json`.
- **Active Markets (`schema_version = 2`):**
  - `crypto_global_4h` (Crypto / Global, 4H Binance, USD, `BTCUSDT > EMA200`, 6 Spot coins, fiat cash `USDT`)
  - `th_fund` (Fund / TH, Daily Yahoo + `THB=X` FX, THB, `IVV > SMA200`, `SGOV` hurdle, 11 Thai funds incl. `TLUSHD-UH`, `TLUSGOV`, `TLMMF-A`, fiat cash `THB`)
  - `us_etf` (Fund / US, Daily Yahoo, USD, `VTI > SMA200`, `SGOV` hurdle, 7 ETFs incl. `SGOV`, fiat cash `USD`)
- **Database (`rebalance/prep-data/data/quant.sqlite`, gitignored):** Deduplicated `daily_bars` (no `lake` column — shared tickers stored once), `crypto_bars`, `sync_meta` (`schema_version = "2"`). Every sync also recomputes **signal snapshots** `prep-data/data/signals/<marketId>.json` + `latest.json` (Phase 96) via `scripts/compute-signals.py` + `scripts/compute-signals-runner.mjs` — same parity path (imported `export_csvs()`, same `quant-wasm.wasm`, verbatim raw ABI), default-settings signal query; `changed` = order-insensitive Top-K set diff. `-Upload` puts them under the R2 `signals/` prefix (gated). No cron / automatic R2 writes by design. **Official NAV sources (Phases 97–98):** assets/cash with `nav_source` + `nav_code` fetch daily NAV from the manager (Talis JSP, KTAM inline `navDataAll`, SCBAM `NAVINC_*.json` — date in +07:00, ONEAM `Fund/GetNAVHistory` with a ~4-month rolling window), stored under their own `data_symbol` with `price_currency: "THB"` + `drag_yr: 0.0`; pure NAV, no proxy splice, per-fund inception (TLMMF-A 2016-12-09, KT-ENERGY 2011-05-04, SCBSEMI(A) 2021-06-15, …). TUSTREASURY keeps the `GOVT` proxy (no public TISCO history).
- **Rust WASM Engine (`rebalance/engine-wasm/`, crate `rebalance-quant-wasm`):**
  - `engine-daily.rs` (unified config-driven daily engine for all `daily_markets[]`; currency-aware `price_currency` FX skip and **as-of scoring** — latest bar ≤ target date, exact bar preferred, rejected when >10 engine evaluation dates behind, no look-ahead — so Thai-calendar Talis NAVs stay scoreable on the US-calendar timeline; **target/action amounts are sized to the last-bar equity** (they sum to the Final Equity), not the initial capital)
  - `engine-crypto.rs` (Spot-only 4H engine)
  - `common.rs` (`TriggerMode::Signal` daily hysteresis & `TriggerMode::Calendar` N-day rebalance, Momentum-only with first buy = `basket[0]` at 100%, `EngineResponse` with `[[@@key|k=v]]` i18n tokens)
  - **DCA inputs (Phase 100.1):** `monthly_dca` (flat, native currency) lands on every calendar-month change **except the run's anchor month**; optional `dca_plan` (`YYYY-MM:amount`, `,`/`;` separated, same CSV style as `deposits`) overrides single months — `0` = "no contribution this month", and a plan entry for the anchor month makes it contribute. `deposits` stay additive on top of the effective amount in every month (anchor included); malformed/non-finite/negative plan entries are ignored. `common.rs::parse_dca_plan` + `effective_dca(plan, ym, monthly_dca, is_first)` are the **only** source of the amount: the daily strategy month block, the benchmark curve, every `eval_buy_hold` benchmark and the crypto "spread the monthly DCA across current positions" branch all call it, and TWR/`total_invested` bookkeeping counts exactly the injected cash. An absent/empty `dca_plan` is identical to pre-100.1 behavior; the frontend sends it only in `custom` mode (`base_plus` reuses additive `deposits`, `equal` sends no plan and only forwards the legacy `deposits` field — `main.js` `buildQuery`).
  - `wasm-api.rs` (raw-buffer ABI `runDaily` / `runCrypto`, no `wasm-bindgen`)
- **Cloudflare Worker (`rebalance/cloudflare/src/index.js`):** Dependency-free JavaScript (`wrangler.toml` `main = "src/index.js"`). Serves `/api/db` (R2 `QUANT_R2` stream + ETag `304`), `/api/live?market=<id>` (config-driven Binance/Yahoo quotes — entries with `nav_source` are skipped, Phases 97–98: official NAV is not intraday and has no Yahoo ticker, `Cache-Control: no-store`), `/api/signal` (read-only R2 `signals/latest.json` stream, `no-store`, 404 when absent — worker never computes signals; no `scheduled` handler / `[triggers]`), optional `QUANT_PASS`/`AUTH_SECRET` HMAC cookie auth, and `ASSETS`.
- **Frontend SPA (`rebalance/cloudflare/public/`):** Vanilla ES modules (`js/{state,db,i18n,controls,charts,search,main}.js` core + Phase 95 feature pack `js/{risk,export,share,tickets,alerts,sweep,scenarios,widgets}.js` — `tickets.js` supplies the target rows for the workbook `Summary` sheet (`computeTargets`); the Target Allocation card and its `targetsText` clipboard copy were removed in Phase 101/101.5, Tailwind v4 + DaisyUI v5, Apache ECharts (SRI-pinned, two-series equity curve: Strategy + Benchmark), Flowbite outline SVG icons, strict 1:1 `i18n/{en,th}.json`, Offline-First (IndexedDB-cached `quant.sqlite`) + on-demand Online live overlay. Feature state lives in localStorage: `rq_sim_v3` (per-market simulation settings + active market, Phase 100.0 — the legacy `rq_v2_sim` cookie is read once on boot, written to localStorage, then deleted; `saveSim` writes the cookie only as a restricted-mode fallback), `rq_signal_<marketId>`, `rq_signal_srv_<marketId>` (seen server-snapshot ts, Phase 96), `rq_scenarios_<marketId>` (Phase 100.2 removed the holdings-units feature and Phase 101 removed the Target Allocation card — only the export helpers remain and stale `rq_holdings_<marketId>` keys are never read); share links ride `#s=<base64url>` (15-key subset since Phase 100.3, including `dca_mode`/`dca_plan`) and are applied through `sanitizeSettings` at boot. The results column is Hero → KPI strip → collapsible **Analysis** group (equity curve, scores/benchmark, yearly/monthly, drawdown; fold state in the `rq2_analysis` cookie) and the navbar carries **Export to Excel** (single button; icon-only on phones) which builds a real `.xlsx` in the browser (four sheets: Summary/Timeline/Yearly/Switches) with no third-party library, plus **Share** (native share sheet, clipboard fallback). Both sit in `#header-actions` outside the settings modal. Theme / lang / FX / display-currency / data-mode preferences persist in `rq2_*` cookies (`state.js` getters); `main.js` `displayCurrency()` reads the live `#nav-currency` select, so boot code must seed that select from `getDisplayCurrency()` before anything formats money or the saved currency is ignored.

---

## 2. Core Commands (Windows PowerShell)

> **Windows Sandbox Note:** `python` (Microsoft Store `WindowsApps`) and `node` (`fnm`) may fail inside the sandbox; run Python/Node commands outside the sandbox when needed.

```powershell
cd rebalance

# 1) Sync Yahoo/Binance bars + official fund NAV into local quant.sqlite
#    (Talis / KTAM / SCBAM / ONEAM; add -Fresh to re-download, -NoNet for cache-only)
#    Phase 96: every sync also recomputes local signal snapshots (prep-data/data/signals/)
.\prep-data\sync-r2.ps1
# Optional R2 upload:
# .\prep-data\sync-r2.ps1 -Upload -Bucket quant-rotation-data

# 2) Build Rust WASM -> cloudflare/public/quant-wasm.wasm
.\engine-wasm\build-wasm.ps1

# 3) Local dev server (seed local R2 once before first run)
cd cloudflare
npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local
npx wrangler r2 object put quant-rotation-data/signals/latest.json --file ..\prep-data\data\signals\latest.json --local
npx wrangler dev          # serves http://127.0.0.1:8787/
# npx wrangler deploy     # deploy worker + static assets (GATED — explicit user approval required)
```

> **Production gate:** `-Upload`, `wrangler deploy`, and any `wrangler r2 object put` **without** `--local` are production writes — run them only after the user explicitly approves that deploy/upload in the current conversation. Default data/dev work stays local (`sync-r2.ps1` without `-Upload`, `--local` R2 seed, `wrangler dev`).

---

## 3. Required Verification Gates (Before Any Commit)

Run all gates from the **repo root** whenever engine, config, worker, or UI files change (steps 3–4 need Python stdlib + Node):

```powershell
# 1) Rust WASM + Worker syntax check (cargo test covers the engine fixtures,
#    incl. the Talis-NAV rows, plus the Phase 97 as-of/FX/benchmark-anchor unit
#    tests and the Phase 100.1 dca_plan/effective_dca unit tests)
cargo check --target wasm32-unknown-unknown --manifest-path rebalance/engine-wasm/Cargo.toml
cargo test --manifest-path rebalance/engine-wasm/Cargo.toml
node --check rebalance/cloudflare/src/index.js

# 2) Rebuild WASM artifact (whenever engine-wasm/ changes)
cd rebalance; .\engine-wasm\build-wasm.ps1; cd ..

# 3) SQLite -> WASM parity across all markets (Calendar & Signal modes)
#    + per-daily-market DCA deltas (Phase 100.1): planned non-anchor month,
#    a `0` month against `monthly_dca`, additive `deposits`, anchor-month plan,
#    malformed/empty `dca_plan`, and non-decreasing `curve.invested`
python rebalance\prep-data\scripts\verify-sqlite-to-wasm.py

# 3b) Signal snapshot smoke (Phase 96): recompute against the seeded SQLite;
#     two identical runs must report changed=false for every market; hand-editing
#     a stored set then recomputing must report changed=true exactly once.
python rebalance\prep-data\scripts\compute-signals.py

# 4) UI, JS syntax, i18n 1:1 parity, DaisyUI color gate, SRI & encoding hygiene
python rebalance\prep-data\scripts\check-ui-i18n.py
```

Both Python gates must end cleanly (`ALL SQLITE -> WASM MARKET CHECKS PASSED!` and `ALL UI & I18N CHECKS PASSED`). The UI gate runs **12 checks**, including a byte-identical `config/markets.json` ↔ `cloudflare/public/config/markets.json` mirror check, a zero dead v4 `*-bordered` class check, and a coarse-pointer coverage check that requires every interactive widget family (`.btn-sm`, `.select-sm`, `.input-sm`, `.tab`, `summary`, `#rq-sort-score`, `#rq-sort-basket`, `#rq-sweep-metric-cagr`, `#rq-sweep-metric-maxdd`, `[data-scenario-load]`, `[data-scenario-del]`, `[data-ticket-copy]`, `[data-alert-dismiss]`, basket chips, chip-move and info buttons) to appear in a `min-height: 2.5rem` rule of the `@media (pointer: coarse)` block — all are blocking failures, not warnings. If `verify-sqlite-to-wasm.py` prints `BLOCKED: node not found`, prepend the fnm node install dir (`$env:APPDATA\fnm\node-versions\<ver>\installation`) to `PATH` (the UI gate auto-detects fnm itself).

---

## 4. Non-Negotiable Ground Rules

1. **Naming (`kebab-case`):** All files, scripts, Cargo package names, and Rust source files under `rebalance/` use `kebab-case` (`engine-daily.rs`, mapped via `#[path = "..."]` in `lib.rs`).
2. **Encoding & i18n:** UTF-8 (no BOM) and Unix `LF` everywhere; zero hardcoded Thai in Rust/worker/JS; 1:1 keys in `en.json` and `th.json`; in Thai text always use **`ค่าธรรมเนียม`** (never transliterate `fee` as `ฟี`).
3. **DaisyUI First & Zero Hardcoded Colors:** Use DaisyUI v5 default components/classes/theme tokens (`--color-*`, `bg-base-*`, `text-primary-content`, etc.). Custom CSS is layout-only. Zero hex/`rgb()`/Tailwind palette colors in `rebalance/cloudflare/` (enforced by `check-ui-i18n.py`). v5 facts: `input`/`select`/`textarea` ship their border by default (there are no `*-bordered` classes — drop them on sight); for labeled/icon inputs use the official `<label class="input">` wrapper pattern instead of hand-rolled bordered boxes.
4. **Apache ECharts Only:** All charts use SRI-pinned Apache ECharts themed from live DaisyUI CSS tokens (`getComputedStyle`); no hand-rolled SVG/canvas charts.
5. **Flowbite Icons & Info-on-Demand:** Inline SVG copies from Flowbite Icons (outline set, `currentColor`) only. Every labeled control group places a proportional `(i)` info button immediately beside its label opening the shared DaisyUI modal; multi-part explanations use one-line intro + `<ul>` bullets, never a run-on paragraph.
6. **Responsive & Mobile-First:** `#sidebar-toggle` hamburger stays fixed left of the brand logo; below `lg`, a far-right gear button (Flowbite cog) opens a DaisyUI settings modal holding the tabs + header controls stacked vertically (same nodes moved via `matchMedia`, close button + backdrop/Esc), and controls stack full-width above results. Zero horizontal page overflow at any width; **>=40px touch targets on coarse pointers for every widget family** (`.btn-sm`, `.select-sm`, `.input-sm`, `.tab`, `summary`, `#rq-sort-score`, `#rq-sort-basket`, the sweep metric buttons, and the `[data-scenario-load]`/`[data-scenario-del]`/`[data-ticket-copy]`/`[data-alert-dismiss]` action buttons — the `pointer: coarse` block in `index.html` is gate-enforced; feature-pack toolbar buttons use the `btn-sm` family so the media rule covers them); **>=12px text everywhere** (table cells included via `.rq-scroll5 :where(th, td)`; badge glyphs exempt); nothing hover-only. Verify UI edits on `http://127.0.0.1:8787/` (hard-reload) at mobile and desktop widths — measure, do not assume.
7. **State & Config Parity:**
   - **Trigger Mode ↔ Advanced:** Switching to `Calendar` auto-opens Advanced and switching to `Signal-Driven` folds it only when the mode actually changes (`modeChanged`).
   - **FX & Display-Currency Ordering (`main.js`):** `displayCurrency()` trusts the `#nav-currency` select value for both `THB`/`USD` (cookie fallback otherwise), the switcher writes the `rq2_cur` cookie before `renderControlsNow()`, and an FX-pill edit calls `runActive()` on non-search tabs when `displayCurrency() !== market.currency` (engine inputs go through `toNativeAmount()`/`fxRate()`); identical-currency FX edits only refresh the display.
   - **Basket Fold State:** The Basket `<details>` open/folded state persists per market in the `rq_sim_v3` localStorage key (`basket_open`, default `true`) via a recompute-free `onBasketToggle` path (`sim` + `saveSim` only, no engine re-run).
   - **DCA Plan card (`widgets.js`, Phase 100.3):** `dca_mode` (`equal` / `custom` / `base_plus`) and `dca_plan` (`[['YYYY-MM', amount], …]`, display currency) live in `rq_sim_v3`; `custom` ships the plan as engine `dca_plan`, `base_plus` ships it as additive `deposits`, `equal` ships neither. Edits apply on `change` (never per keystroke), set `extrasDirty` so the typing guard cannot leave a stale card, re-run the engine, then restore the caret by month + column; the anchor month receives cash only when the plan names it.
   - **Live URL Sync (`main.js`, Phase 100.4):** every settings mutation goes through `persistSim()` (save + debounced `pushState`, deduped by string compare); `popstate` re-applies `#s=` (settings + `cur`, no rescale) and re-runs; boot applies the hash first, then `replaceState`-normalises so Back leaves the page. Never strip the hash, bypass `persistSim`, or write `saveSim` directly when adding a settings mutation.
   - **Asset-id Renames:** Update both `rebalance/config/markets.json` and `rebalance/cloudflare/public/config/markets.json` together, and add a legacy alias in `sanitizeSettings()` (`js/state.js`).
   - **Security:** Zero inline `onclick=`; preserve `sql-wasm.js` and `echarts` SRI `integrity="sha384-..."` hashes.
8. **Doc Sync (Mandatory Before Commit):** Whenever behavior, UI controls, state/cookies, markets, engine/worker, commands, or gates change, update `rebalance/CHANGELOG.md` (append Phase row), `rebalance/SPEC.md`, this `SKILL.md`, and `rebalance/README.md` / root `README.md` as applicable.
9. **Production Is Gated (default local-only):** Never run `npx wrangler deploy`, `sync-r2.ps1 -Upload`, or any production R2 write (`wrangler r2 object put` without `--local`) unless the user explicitly approves that deploy/upload in the current conversation. Verify on `wrangler dev --local` / `http://127.0.0.1:8787/`; a plan listing production prerequisites is not approval to perform them.
