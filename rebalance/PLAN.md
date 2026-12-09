# Wealth Rebalance — Next Execution Plan (Phase 95: Frontend Feature Pack)

> **Target App:** `rebalance/` (`wealth-rebalance-dashboard`)  
> **Intended Executor:** `orchestrator` delegating 4 disjoint module slices to `frontend-ui` agents, then integrating shared files itself  
> **Reference Contracts:** Read [SPEC.md](./SPEC.md), [../AGENTS.md](../AGENTS.md), [../GEMINI.md](../GEMINI.md), and [../.agents/skills/rebalance-quant/SKILL.md](../.agents/skills/rebalance-quant/SKILL.md) before starting.  
> **Baseline:** working tree clean at Phase 94. A previous Phase 95 attempt left no committed or stashed artifacts — start fresh from this plan.

## Ready-to-Paste Prompt

```text
Read rebalance/PLAN.md and execute Phase 95: write the module contract, fan out the 4 disjoint module slices, integrate shared files, run all repo-root verification gates, verify at http://127.0.0.1:8787/ (375px + desktop), sync docs, and commit.
```

---

## Scope & Hard Boundaries

Seven user-selected features, **frontend-only**. NEVER touch `engine-wasm/`, `cloudflare/src/index.js`, `config/markets.json` (either copy), or `prep-data/` — SQLite→WASM parity must pass unchanged.

1. **Drawdown + Risk KPIs** — underwater chart under the equity curve; Sharpe/Sortino, win rate per switch, longest recovery.
2. **Export** — CSV of monthly timeline / yearly returns / switches + copyable summary text.
3. **Share link** — encode the current setup into the URL; opening it restores the setup.
4. **Manual trade tickets** — real holdings vs target allocations at live prices → sell/buy ticket list with fees, copyable.
5. **Signal-change banner** — compare the latest signal against the last seen one stored locally; banner on change. (Worker cron + Web Push are deferred to Phase 96.)
6. **Parameter sweep heatmap** — Top-K × Buffer% (Signal) or Rebalance Days (Calendar), repeated WASM runs in-browser, CAGR/MaxDD heatmap.
7. **Named scenarios** — save multiple named setups per market; overlay equity curves on one ECharts instance.

## Execution Rules (All Slices)

1. Every touched file **UTF-8 (no BOM)**, **Unix `LF`**, `kebab-case` filenames.
2. Preserve SPEC §1 invariants: DaisyUI v5 defaults only, zero hardcoded hex/`rgb()`/palette colors (gate-enforced), Flowbite outline SVG icons, Apache ECharts (SRI-pinned CDN) themed from `--color-*` tokens at render time, zero inline `onclick=`, 1:1 `en.json`/`th.json`, Thai uses `ค่าธรรมเนียม` (never `ฟี`).
3. Mobile-first: >=40px coarse-pointer touch targets, >=12px text, no page overflow at 375px; new widget families must be added to the gate's coarse-pointer coverage list.
4. Event delegation on persistent containers — no per-render listener accumulation.
5. Module agents create **only their own new files**; the orchestrator owns ALL shared files (`index.html`, `js/main.js`, `js/charts.js`, `js/controls.js`, `js/state.js`, `i18n/{en,th}.json`).
6. Verify at `http://127.0.0.1:8787/` via `npx wrangler dev` (seed local R2 first if empty: `npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local`). No ad-hoc test servers.

---

## Step 0 — Module Contract (orchestrator)

Write `local://phase95-contract.md` before fanning out. It must pin:
- `EngineResponse` shape (equity curve labels/values, KPIs, yearly returns, benchmarks, momentum scores, target allocations, monthly timeline) as actually emitted by the current WASM — read `js/charts.js` consumers, not assumptions.
- Settings shape (`rq_v2_sim`), market config fields (`buy_fee`/`sell_fee`/`drag_yr` null-fallback rules, `default_*` fees), and the fee model: `units = amount × (1 − buy_fee) / price`.
- ctx helpers passed to every module: `labelKey`, locale decoder, `fmt`/`mono-num` formatting, `fxRate()`, `displayCurrency()`, `toNativeAmount()`.
- Exact export signatures per slice below, styling/i18n rules, and the hard boundaries.

## Step 1 — Fan Out 4 Module Slices (parallel, disjoint files)

### Slice A — `js/risk.js` (Drawdown + Risk KPIs)
- **Exports:** `computeRisk(response, market)`, `drawdownOption(risk, ctx)`, `riskKpiHtml(risk, ctx)`.
- **Required:** drawdown series from the existing equity curve (no Rust changes); Sharpe/Sortino with annualization factors crypto = 2190 (4h bars), daily = 252; win rate per switch; longest recovery in days from curve labels. ECharts option themed from DaisyUI tokens; KPI cards match existing `.mono-num` card markup.
- **Acceptance:** Equity/Drawdown toggle renders both charts with correct theme colors on every theme switch; KPIs finite for flat curves and single-point curves (no NaN/Infinity).

### Slice B — `js/export.js` + `js/share.js`
- **export.js exports:** `buildTimelineCsv`, `buildYearlyCsv`, `buildSwitchesCsv`, `buildSummaryText(response, ctx)`, `downloadCsv(filename, csv)`, `copyText(text)`.
  - Timeline out/in derivation MUST match `monthlyEnriched` logic in `charts.js` (read it). Standard CSV quoting (quote fields containing `,` `"` newline; double embedded quotes). Summary text localized via ctx, amounts in display currency.
- **share.js exports:** `encodeSetup(settings, market)`, `applyShareLink()` (or equivalent parse+sanitize entry).
  - Encode basket/mode/capital/DCA/period/fees into the URL hash; on load every value passes through `sanitizeSettings()` (`state.js`); malformed links fall back to the saved setup without throwing.
- **Acceptance:** CSVs open cleanly in a spreadsheet with UTF-8 Thai intact; a share link opened in a fresh profile reproduces the setup; a corrupted hash never breaks boot.

### Slice C — `js/tickets.js` + `js/alerts.js`
- **tickets.js exports:** `loadHoldings`/`saveHoldings` (localStorage `rq_holdings_<marketId>`, corrupt-safe), `computeTickets(response, market, holdings, feeDefaults)`, ticket-list render helper.
  - Values in market-native currency; targets include the cash slot; 0.5% deadband suppresses dust tickets; per-asset fee overrides from market config (never hardcoded); engine-identical fee model `units = amount × (1 − buy_fee) / price`; copyable output.
- **alerts.js exports:** signal snapshot store (localStorage per market) + `signalBanner(response, market, ctx)` comparison.
  - Frontend-only: store the latest decision/regime per market after each run; on next load, if changed, render a localized DaisyUI banner. No worker changes.
- **Acceptance:** entering holdings produces sell/buy tickets whose unit math matches the engine fee model; corrupt localStorage never throws; banner appears exactly when the signal changed since last visit and dismisses persistently.

### Slice D — `js/sweep.js` + `js/scenarios.js`
- **sweep.js exports:** `runSweep({engine, isCrypto, csv, market, baseQuery, mode, onProgress, signal})`, heatmap option builder.
  - Grid: ys = top_k 1..min(basket, 5); xs = Signal buffer [0, 0.5, 1, 2, 3, 5] or Calendar rebal_days [7, 14, 21, 30, 60, 90]. Per-cell try/catch → `{error:true}` (one bad cell never kills the sweep); `setTimeout(0)` yield between cells; AbortSignal → partial results. Heatmap via ECharts `visualMap` with token-derived colors only.
- **scenarios.js exports:** named-setup store (localStorage per market: save/load/delete/list) + multi-equity overlay option builder.
  - Overlay curves on one ECharts instance, series colors from DaisyUI tokens; scenario labels localized where user-facing.
- **Acceptance:** sweep completes without freezing the UI, abort returns partial grid, error cells render distinctly; scenarios persist across reload and overlay correctly after theme/currency switches.

## Step 2 — Integration (orchestrator, shared files only)

- `index.html`: containers/buttons for export, share, tickets card, risk KPIs, Equity/Drawdown toggle, signal banner, sweep modal, scenarios UI.
- `js/main.js`: wire modules into the run/render lifecycle (banner snapshot after each run; share-link apply at boot before first run).
- `js/charts.js`: drawdown toggle + overlay/heatmap mounting; re-render on theme/language/currency change with fresh tokens.
- `js/controls.js` / `js/state.js`: any new control groups follow the info-button pattern (Flowbite info-circle beside label, shared modal, intro + bullets); new persisted keys sanitized in `sanitizeSettings()`.
- `i18n/{en,th}.json`: all new keys 1:1; Thai copy follows GEMINI.md (`ค่าธรรมเนียม`, natural financial terms).
- Extend `check-ui-i18n.py` coarse-pointer coverage ONLY if a new widget family needs it (gate file is shared — orchestrator-owned).

## Step 3 — Gates (repo root, all must pass)

```powershell
node --check rebalance/cloudflare/public/js/*.js   # every new/changed module
python rebalance/prep-data/scripts/check-ui-i18n.py       # must end: ALL UI & I18N CHECKS PASSED
python rebalance/prep-data/scripts/verify-sqlite-to-wasm.py  # unchanged pass (engine untouched)
```

## Step 4 — Browser Verification (8787, hard-reload)

- Desktop + 375px: every feature visible and usable; no page overflow; coarse targets >=40px.
- Edge cases, each actually exercised: empty basket; corrupt holdings localStorage; malformed share hash; sweep abort mid-run; theme/language/display-currency switches re-theme charts and rescale amounts; tickets math spot-checked against one manual engine-fee calculation.

## Step 5 — Docs & Commit

- Append one **Phase 95** row to `CHANGELOG.md`; update SPEC §5 (new modules + UX); sync `.agents/skills/rebalance-quant/SKILL.md` and READMEs if affected.
- Delete this `PLAN.md` after the phase lands (repo convention: plan removed in the executing commit, as in Phases 86–92).
- Single commit: `feat(rebalance): Phase 95 - frontend feature pack (drawdown, export, share, tickets, alerts, sweep, scenarios)`.

---

## Known Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Listener accumulation on re-render | Event delegation on persistent containers |
| Sweep blocks UI | Per-cell yield, AbortSignal, bounded grid (<=30 cells) |
| Heatmap colors fail the gate | Token-derived rgba only; no hex/palette classes |
| Tickets drift from engine math | Engine-identical fee formula + config-driven per-market overrides |
| Share link injects invalid state | Every value through `sanitizeSettings()`; fallback on parse failure |
| i18n gate misses new widgets | Add new widget families to coarse-pointer coverage in the same commit |

## Out of Scope (Phase 96 candidate)

Worker cron signal computation + Web Push notifications (touches `cloudflare/src/index.js` + `wrangler.toml` triggers — separate phase with its own gates).
