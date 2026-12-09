# Wealth Rebalance — Plan: Phase 99 Candidate (Portfolio Overview, Frontend-Only)

> **Status:** SELECTED in the 2026-12-10 grooming (see [`PLAN-backlog.md`](./PLAN-backlog.md)) — plan drafted, awaiting an execution slot. Independent of Phase 96 (`PLAN.md`); can run before or after it.  
> **Target App:** `rebalance/` (`wealth-rebalance-dashboard`)  
> **Boundary:** **frontend-only** (`cloudflare/public/`). Zero changes to `engine-wasm/`, `config/markets.json` (both copies), worker (`src/index.js`), or the data pipeline. Parity gates stay green unchanged.  
> **Local-only (hard rule):** verify on `wrangler dev --local` at `http://127.0.0.1:8787/`. No deploy, no production R2 writes.

## Ready-to-Paste Prompt

```text
Read rebalance/PLAN-portfolio-overview.md and execute the Portfolio Overview phase: new Overview tab aggregating every market's saved-settings engine run into portfolio KPIs, an allocation donut, rebased equity curves, and a per-market table (all in display currency). Frontend-only — no engine/worker/config/data changes. Run all gates, verify at 8787 desktop + 375px, sync docs, commit. LOCAL ONLY.
```

---

## Goal

One screen answering "ภาพรวมพอร์ตทุก market เป็นอย่างไร" — total equity, invested, fees, portfolio CAGR/MaxDD, allocation split, and per-market comparison — without opening each market one by one.

## Scope & Decisions (proposed)

- **New tab** `Overview` (`data-tab="overview"`) in `#header-tabs` beside `Rebalance` / `SQLite Search`; i18n key `tab.overview` (en/th 1:1).
- **Inputs:** every market in `markets.json` (daily + crypto), each run with its **saved settings** from `loadSim()` (fallback `defaultSettingsForMarket()`), via the same WASM engine the SPA already uses. The Basket selector is live again (restored in Phase 99.3), so a market whose saved basket is empty must be **skipped** from the aggregates and reported as "no assets selected" instead of running the engine on an empty universe.
- **Engine access:** reuse the `sweep.js` / `widgets.js` pattern — `getEngine()` + per-market CSV from `db.js` + query built from state; **no new WASM ABI, no engine edits**. Sequential runs with a generation guard (same `runSeq` idea as `main.js`) so tab switches/FX edits mid-run cannot render stale aggregates.
- **Currency:** engine outputs stay native; convert **at render time** with the existing `fxRate()` / `fmtMoney` helpers (from `main.js` ctx like `widgets.js` receives). FX-pill or display-currency change re-renders conversions **without re-running engines**; settings changes mark the overview stale and re-run on next activation.
- **Aggregation semantics (must be shown in the info modal):**
  - Portfolio curve = sum of per-market strategy curves on a **common daily grid over the overlapping date range only** (crypto resampled to last bar per UTC day; no forward-fill outside a market's own range). No synthetic pre-start data.
  - Portfolio CAGR / MaxDD / Sharpe / Sortino / volatility computed from that aggregated curve via the existing `risk.js` math (252 daily annualization).
  - Total equity / invested / fees = plain sums of per-market finals (each market's full history, converted). Label clearly that sum-KPIs cover full history while curve-based stats cover the overlap window.
- **Panels (v1):**
  1. KPI row: Total Equity, Total Invested, Total Fees, Portfolio ROI, CAGR (overlap), MaxDD (overlap) — `.mono-num`, DaisyUI cards.
  2. Allocation donut: final-equity share per market (ECharts, DaisyUI tokens via the existing `charts.js` theming path).
  3. Rebased curves: each market's strategy curve rebased to 100 on one ECharts (legend = market names), overlap window.
  4. Per-market table: market, trigger/top-K summary, final equity (display ccy), ROI, CAGR, MaxDD, fees; row tap jumps to the Rebalance tab with that market selected. Inside its own scroll container (`.rq-scroll5` pattern), never page overflow.
- **Out (v1):** aggregated-curve CSV export, overview share links, cross-market rebalancing suggestions, weighted-benchmark blending, any server snapshot usage (Phase 96 integration can come later).

## Hard Boundaries

- No edits outside `cloudflare/public/` (plus docs in 97D). `verify-sqlite-to-wasm.py` and `check-ui-i18n.py` must pass **unchanged gates** (new selectors added to the gate's coarse-pointer list only if a new widget family is introduced).
- DaisyUI-first: no hardcoded hex/rgb/palette colors; custom CSS layout-only; Flowbite inline SVG icons; ECharts only for charts; no inline `onclick`.
- Mobile-first: tab row already `overflow-x-auto`; below `lg` panels stack full-width; coarse-pointer targets >=40px; nothing hover-only; verify at 375px and desktop.
- UTF-8 no BOM, LF, kebab-case; `en.json`/`th.json` keys 1:1; Thai terminology per GEMINI.md (`ค่าธรรมเนียม`, natural financial terms).

## Phase Breakdown

### 97A — Overview module (`frontend-ui`)
- **New file:** `public/js/overview.js` (run-all orchestration, aggregation math, render). Reuse: `state.js` (loadSim/defaults/sanitize), `db.js` (CSV + engine), `risk.js` (stats), `charts.js` (ECharts theme helpers), `main.js` ctx (i18n `t`, `decodeTokens`, money formatters, FX).
- **Acceptance:** with default settings, per-market numbers shown in Overview equal the numbers on each market's Rebalance tab (same query, same engine); totals equal the sum of converted per-market finals; superseded runs never paint (guard tested by rapid tab/FX switching).

### 97B — Tab + layout integration (`frontend-ui`)
- **Files:** `public/index.html` (tab button + `#overview-view` section), `public/js/main.js` (tab switch wiring, ctx passing, staleness flag on settings/FX/currency changes), `public/js/controls.js` only if the market jump needs a helper.
- **Acceptance:** tab switching preserves scroll/focus behavior of existing tabs; Rebalance/Search behavior byte-identical when Overview untouched; row tap lands on the right market; mobile settings modal still auto-closes on tab select (Phase 88 rule).

### 97C — i18n + info modal
- **Files:** `public/i18n/{en,th}.json`, info-modal content via the existing shared modal pattern (Phase 45).
- **Keys:** `tab.overview`, `overview.*` (KPI labels, overlap-window explanation, table headers, donut/legend labels). 1:1 en/th; gate must pass.

### 97D — Docs, gates, verification, commit
- **Docs:** CHANGELOG new Phase row; SPEC (UI section: Overview tab + aggregation semantics); SKILL (module map); READMEs if they enumerate tabs.
- **Gates:** `node --check` all public JS; `check-ui-i18n.py` → ALL UI & I18N CHECKS PASSED; `verify-sqlite-to-wasm.py` → ALL PASSED (untouched).
- **Browser:** hard-reload at `http://127.0.0.1:8787/`, desktop + 375px: all-three-market aggregate, FX edit + currency switch live-refresh, theme switch (light + dark, e.g. emerald), offline mode.
- **Commit:** `feat(rebalance): portfolio overview tab (frontend-only)`.

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Aggregation math misread as engine output | Info modal + inline note state the overlap-window/daily-resample semantics; per-market numbers must match Rebalance tab exactly (acceptance). |
| Crypto 4H vs daily grid mismatch | Last-bar-per-UTC-day resample, overlap-only window; unit assertions in the module (same style as Phase 95's 110 assertions). |
| Run-all cost on tab open (3 full-history runs) | Sequential + cached per settings/FX signature; stale-flag instead of eager re-run; `aria-busy` dimmed previous render (Phase 16 pattern). |
| FX semantics drift (Phases 10–12, 41, 87, 94) | Convert only at render time via existing helpers; never rescale saved capital here; acceptance includes FX-edit and currency-switch live refresh. |
| Gate regressions (colors, touch targets, i18n) | Run `check-ui-i18n.py` after each sub-step; reuse covered widget families (`btn-sm`, `.tab`, table scroll). |

## Out of Scope

Engine/strategy changes, config edits, worker routes, R2/Phase 96 signal integration, portfolio-level auto-rebalance advice, export/share of the overview, new locales.
