# Wealth Rebalance — Next Execution Plan (Phases 86–92)

> **Target App:** `rebalance/` (`wealth-rebalance-dashboard`)  
> **Intended Executor:** OpenCode `orchestrator` delegating to `data-pipeline`, `frontend-ui`, and `spec-reviewer`  
> **Reference Contracts:** Read [SPEC.md](./SPEC.md), [../AGENTS.md](../AGENTS.md), [../GEMINI.md](../GEMINI.md), and [../.agents/skills/rebalance-quant/SKILL.md](../.agents/skills/rebalance-quant/SKILL.md) before starting.

## Ready-to-Paste Prompt for OpenCode

```text
Read rebalance/PLAN.md and execute Phases 86–92 sequentially via your domain subagents. Run all 4 repo-root verification gates and finish with spec-reviewer (OK-TO-COMMIT).
```

---

## Execution Rules for All Phases

1. Execute phases **in order** (`Phase 86` -> `Phase 92`), running at most **1–2 subagents concurrently**.
2. Keep every touched file **UTF-8 (no BOM)** with **Unix `LF`** line endings and `kebab-case` filenames.
3. Preserve all Hard Invariants in [SPEC.md](./SPEC.md) §1 (DaisyUI v5 defaults only, zero hardcoded colors, no v4 `*-bordered` classes, Flowbite outline SVGs, Apache ECharts, zero inline `onclick=`, 1:1 `en.json`/`th.json`, Thai uses `ค่าธรรมเนียม`).

---

## Phase Breakdown

### Phase 86 — Fix Empty-Basket `ReferenceError: toNative is not defined` (P0 Bug)
- **Owner:** `frontend-ui`
- **File:** `rebalance/cloudflare/public/js/main.js`
- **Problem:** `toNative` is declared locally inside `buildQuery(market, settings)` (lines 136–145), but `runActive()` calls `toNative(settings.monthly_dca || 0)` on line 254 when `!settings.assets?.length`. Deselecting the last basket chip throws an uncaught `ReferenceError` and leaves stale results mounted.
- **Required Change:**
  1. Extract a module-level helper `toNativeAmount(amount, market)` above `buildQuery()` using `displayCurrency()`, `market.currency`, and `fxRate()`.
  2. Reuse `toNativeAmount(...)` inside `buildQuery()` for `capital` and `monthly_dca`, AND inside `runActive()`'s empty-basket `lastResponse` for both `capital: toNativeAmount(settings.capital, market)` and `monthly_dca: toNativeAmount(settings.monthly_dca || 0, market)`.
- **Acceptance:** Deselecting all basket chips renders the zeroed layout cleanly with zero console errors; re-selecting a chip restores normal simulation results.

---

### Phase 87 — Rescale `Initial Capital` & `Monthly DCA` on Display-Currency Switch (P0 Bug)
- **Owner:** `frontend-ui`
- **File:** `rebalance/cloudflare/public/js/main.js`
- **Problem:** `settings.capital` and `settings.monthly_dca` are stored in the active **display currency** (`USD` or `THB`). In `wireHeader()` (lines 422–431), changing `#nav-currency` (`USD` <-> `THB`) currently only updates the cookie and `#rq-capital-label` text without converting stored `capital` / `monthly_dca` values — causing a ~34x value jump on the next edit/re-run (e.g., `$1,034.89` silently becomes `฿1,034.89` instead of `฿35,000`).
- **Required Change:**
  1. Track `let prevCur = displayCurrency();` in `wireHeader()`.
  2. When `#nav-currency` changes to `nextCur` (`nextCur !== prevCur`):
     - Compute multiplier `factor = (prevCur === 'USD' && nextCur === 'THB') ? fxRate() : (1 / fxRate())` (guard `fxRate() > 0`).
     - For every market `m` in `sim.markets`, rescale `m.capital = Math.max(10, m.capital * factor)` and `m.monthly_dca = m.monthly_dca > 0 ? m.monthly_dca * factor : 0`.
     - Update `prevCur = nextCur`, set cookie `rq2_cur`, call `saveSim(sim)`, call `renderControlsNow()` (which renders 2-decimal rounded inputs and the updated `($)`/`(฿)` label), and call `refreshDisplay()`.
- **Acceptance:** Switching `USD` -> `THB` -> `USD` rescales `Initial Capital` and `Monthly DCA` inputs smoothly (e.g., `$1,034.89` <-> `฿35,000`) while keeping simulation results consistent.

---

### Phase 88 — Mobile Settings Modal Auto-Close on Tab Switch & Controls Spec Polish (P1 UX)
- **Owner:** `frontend-ui`
- **Files:** `rebalance/cloudflare/public/js/main.js`, `rebalance/cloudflare/public/js/controls.js`
- **Required Changes:**
  1. **Auto-close Settings Modal on Tab Switch (`js/main.js`):** Inside the `[data-tab]` click listener (lines 485–497), close `#settings-modal` if it is open (`if (settingsModal?.open) settingsModal.close();`) so tapping `Rebalance` or `SQLite Search` on mobile immediately reveals the chosen view.
  2. **Pill Basket Chips (`js/controls.js`):** Change `CHIP_BASE` (line 80) and `basketPreview` spans (line 105) from `rounded-box` to `rounded-full` to match `SPEC.md` §5 / `AGENTS.md` single-line pill chips.
  3. **Readable Info `(i)` Icons (`js/controls.js`):** Update `infoBtn` (line 115) from `text-base-content/60` to `text-base-content` so inline `(i)` icons match label contrast across all 35 DaisyUI themes per `SPEC.md` §5.
- **Acceptance:** On 375px mobile width, switching tabs inside the gear modal closes the modal automatically; basket chips and folded preview chips render as `rounded-full` pills; `(i)` icons are crisp in light and dark themes.

---

### Phase 89 — Move Default Fee Overrides into `config/markets.json` (P1 Config Parity)
- **Owners:** `data-pipeline` (config) -> `frontend-ui` (`js/state.js`)
- **Files:** `rebalance/config/markets.json`, `rebalance/cloudflare/public/config/markets.json`, `rebalance/cloudflare/public/js/state.js`
- **Problem:** `defaultSettingsForMarket()` in `js/state.js` (lines 53–75) hardcodes `const isThFund = market.id === 'th_fund'` to pick default `buy_fee`, `sell_fee`, and `mgmt_fee_yr`, violating Single Source of Truth when new markets are added.
- **Required Changes:**
  1. Add explicit default fee fields to each market in `rebalance/config/markets.json` AND mirror byte-identically to `rebalance/cloudflare/public/config/markets.json`:
     - `crypto_global_4h`: `"default_buy_fee": 0.001, "default_sell_fee": 0.001, "default_mgmt_fee_yr": 0.0`
     - `th_fund`: `"default_buy_fee": 0.001, "default_sell_fee": 0.003, "default_mgmt_fee_yr": 0.0015`
     - `us_etf`: `"default_buy_fee": 0.0005, "default_sell_fee": 0.0005, "default_mgmt_fee_yr": 0.0`
  2. In `js/state.js` (`defaultSettingsForMarket`), replace the hardcoded `isThFund` / `isCrypto` branches with `market.default_buy_fee ?? 0`, `market.default_sell_fee ?? 0`, and `market.default_mgmt_fee_yr ?? 0`.
- **Acceptance:** Both `markets.json` files remain byte-identical; default fees for all 3 markets are unchanged (`verify-sqlite-to-wasm.py` outputs identical numbers).

---

### Phase 90 — Remove Dead SVG/Status Leftovers & Surface Bootstrap Errors (P2 Hygiene)
- **Owner:** `frontend-ui`
- **Files:** `rebalance/cloudflare/public/index.html`, `rebalance/cloudflare/public/js/main.js`
- **Required Changes:**
  1. In `index.html`, delete the unused `svg.eq-svg` CSS block (lines 76–85, left over from pre-ECharts).
  2. In `js/main.js`, remove the dead `setStatus()` and `setSysInfo()` helpers and calls (`#run-status` and `#sys-info` were removed in Phase 53).
  3. In `bootstrap().catch(...)` at the bottom of `js/main.js`, render a visible DaisyUI error alert (`<div class="alert alert-error alert-soft text-sm">...</div>`) into `#results-view` (with `escapeHtml`) so fatal boot failures are visible to the user.
- **Acceptance:** Clean CSS/JS with zero dead DOM lookups; simulated boot error renders visibly in `#results-view`.

---

### Phase 91 — Harden `check-ui-i18n.py` Automated Gate (P2 Gate)
- **Owner:** `data-pipeline`
- **File:** `rebalance/prep-data/scripts/check-ui-i18n.py`
- **Required Changes:**
  1. Add a check verifying `config/markets.json` and `cloudflare/public/config/markets.json` are **byte-identical** (`read_bytes() == read_bytes()`).
  2. Add a check verifying **zero dead DaisyUI v4 `*-bordered` classes** (`\b(?:input|select|textarea|file-input)-bordered\b`) across `cloudflare/public/**/*.{html,js}` and `cloudflare/src/index.js`.
  3. Clean up the stale `ROOT / "cloudflare" / "src"` `.rs` loop (Worker is pure JS).
- **Acceptance:** `python rebalance\prep-data\scripts\check-ui-i18n.py` runs from repo root and passes all checks including the 2 new gates.

---

### Phase 92 — Doc Sync, Full Gate Verification & `spec-reviewer` Sign-Off
- **Owner:** `orchestrator` -> `spec-reviewer`
- **Files:** `rebalance/CHANGELOG.md`, `rebalance/SPEC.md`, `.agents/skills/rebalance-quant/SKILL.md`, `rebalance/PLAN.md`
- **Required Changes:**
  1. Append Phases 86–91 rows to `rebalance/CHANGELOG.md`.
  2. Update `rebalance/SPEC.md` (§3 config fee defaults, §6 gate description if needed) and `.agents/skills/rebalance-quant/SKILL.md` to reflect the new config fields and gate checks.
  3. Run all 4 repo-root verification gates:
     ```powershell
     cargo check --target wasm32-unknown-unknown --manifest-path rebalance/engine-wasm/Cargo.toml
     node --check rebalance/cloudflare/src/index.js
     python rebalance\prep-data\scripts\verify-sqlite-to-wasm.py
     python rebalance\prep-data\scripts\check-ui-i18n.py
     ```
  4. Verify on `http://127.0.0.1:8787/` (mobile 375px + desktop): empty-basket toggle, `USD` <-> `THB` capital rescaling, mobile gear modal tab switch auto-close, pill chips.
  5. Delete `rebalance/PLAN.md` once all phases are verified (or mark all phases completed if the user prefers keeping it), and run **`spec-reviewer`** until it returns **`OK-TO-COMMIT`**.
