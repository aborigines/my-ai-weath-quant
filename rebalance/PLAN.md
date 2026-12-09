# Wealth Rebalance — Execution Plan: Phase 96 (Server-Signal Snapshots + In-App Banner)

> **Target App:** `rebalance/` (`wealth-rebalance-dashboard`)  
> **Source of truth:** [SPEC.md](./SPEC.md) §1 invariants · the Scope & Decisions below (approved 2026-12-09)  
> **Boundary:** dashboard-only / manual execution. Worker gains a cron + one read route; engine, config, and data-pipeline outputs stay parity-identical. **No Web Push** (cut as too risky).  
> **Local-only (hard rule):** no `wrangler deploy`, no `sync-r2.ps1 -Upload`, no production R2 writes. Verification is `wrangler dev --local` + `--test-scheduled` on `http://127.0.0.1:8787/`. Production deploy/upload is **out of scope** until the user explicitly approves it.

## Ready-to-Paste Prompt

```text
Read rebalance/PLAN.md and execute Phase 96: worker cron computes the latest signal (Top-K set) per market from R2 CSV + the existing quant-wasm.wasm, stores JSON snapshots in R2, exposes GET /api/signal, and upgrades the Phase 95 banner to compare against the server snapshot. Run all gates, verify with wrangler dev --local --test-scheduled + browser, sync docs, commit. LOCAL ONLY — no wrangler deploy and no production R2 upload without explicit user approval.
```

---

## Prerequisites (blocking, user-side)

1. **Enable R2 in the Cloudflare Dashboard.** The account currently returns `403 code 10042` for every R2 API call, so remote snapshot storage and the fresh-data upload are impossible until it is enabled. Local `wrangler dev` R2 (`--local`) works today.
2. **Workers plan CPU.** A full-history `runDaily` measured ~0.3 s in the browser for `th_fund`; the free plan's 10 ms CPU per invocation cannot run it. The cron requires a paid Workers plan (30 s CPU), or the fallback in §Risks.
3. Fresh data uploaded to R2 — **production write, out of scope until the user approves.** For this phase use the local `wrangler dev --local` R2 seed (`wrangler r2 object put ... --local`); the cron tolerates a stale base CSV because it overlays live quotes at run time (Decision #2).

## Scope & Decisions (approved 2026-12-09)

- **Change = Top-K holding SET change** (set-based; rank permutations do not alert) with the existing buffer hysteresis.
- **Cadence:** `th_fund` + `us_etf` daily; `crypto_global_4h` every 4 hours (two cron entries, one handler branching on `event.cron`).
- **Computation:** the **same `quant-wasm.wasm`** in the worker (parity-safe), raw-buffer ABI exactly as `wasm-bridge.js` invokes it.
- **Storage:** `signals/<marketId>.json` + `signals/latest.json` in the existing `QUANT_R2` binding (no new binding).
- **Banner:** best-effort same-origin `GET /api/signal`; localStorage baseline remains the offline fallback.
- **Out:** Web Push, email/SMS, alert inbox, opt-in controls.

## Hard Boundaries

- NEVER edit `engine-wasm/` or `config/markets.json` (both copies) in this phase. `verify-sqlite-to-wasm.py` must stay green unchanged.
- Worker stays **dependency-free JS** (no npm, no Cargo). WASM is imported as a module/native `WebAssembly` instance; raw ABI only.
- No auto-trading surface: the cron is read-only computation + storage.
- UTF-8 no BOM, LF, kebab-case files; 1:1 `en.json`/`th.json`; Thai uses `ค่าธรรมเนียม`.
- `GET /api/signal` is auth-gated exactly like `/api/db` when `QUANT_PASS`/`AUTH_SECRET` are set.

## Phase Breakdown

### 96A — Data pipeline: per-market CSV to R2 (`data-pipeline`)
- **New file:** `rebalance/prep-data/scripts/export-r2-csv.py` (stdlib only).
- **Change:** read `quant.sqlite` and write the exact CSV columns the frontend exports (`db.js` `exportDailyCsv`/`exportCryptoCsv`) per market to `rebalance/prep-data/data/csv/<marketId>.csv`; `sync-r2.ps1` gains a `-Csv` step (or always runs it after sync) and `-Upload` uploads `csv/*.csv` alongside `quant.sqlite` (production upload stays gated on explicit user approval — never run it as part of this phase).
- **Why:** the worker cannot parse SQLite without sql.js (forbidden); the CSV is the engine's native input and matches the browser's parity path.
- **Acceptance:** exported CSV for `th_fund` fed to the WASM runner reproduces the parity script's output for the same query; files land in **local** R2 under `csv/`.

### 96B — Worker cron + signal snapshots + read route (`engine-rust` owner, worker only)
- **Files:** `cloudflare/src/index.js`, `cloudflare/wrangler.toml`.
- **Change:**
  - `wrangler.toml`: add `[triggers] crons = ["0 12 * * *", "0 */4 * * *"]` (daily for `th_fund`/`us_etf`, 4-hourly for crypto; adjust to the owner's morning cutoff, e.g. `0 1 * * *` Asia/Bangkok = 18:00 UTC previous day).
  - `src/index.js`: add `export default { fetch, scheduled }`; instantiate `quant-wasm.wasm` (import as native WASM module or `WebAssembly.instantiate` of the asset bytes), reuse the `wasm-bridge.js` `invoke()` logic verbatim (alloc → write → call → `wasm_last_ptr/len` → JSON).
  - Per market: fetch `csv/<marketId>.csv` from `QUANT_R2`, overlay `/api/live` quotes (same append logic as the frontend; skipped when offline), build the **default-settings query** from `markets.json` (`default_capital`, `default_top_k`, `default_trigger_mode` = signal, default fees, all basket assets), run `runDaily`/`runCrypto`, extract `{ regime_bull, action_summary, top_k, set: targets.map(t=>t.code), currency, ts }`.
  - Compare with the stored `signals/<marketId>.json`: `changed = set differs` (order-insensitive); keep `prev_set`/`prev_ts`; write the snapshot + `signals/latest.json` aggregate.
  - `GET /api/signal`: stream `signals/latest.json` (`Cache-Control: no-store`), auth-gated like `/api/db`; 404 → frontend falls back silently.
- **Acceptance:** `wrangler dev --local --test-scheduled` then `curl "http://127.0.0.1:8787/__scheduled?cron=0+*/4+*+*+*"` writes all snapshots; two identical runs → `changed=false`; editing a stored set then re-running → `changed=true` once; `/api/signal` serves the aggregate.

### 96C — Frontend banner upgrade (`frontend-ui`)
- **Files:** `public/js/widgets.js` (alert path only), `public/i18n/{en,th}.json`, maybe `public/js/alerts.js`.
- **Change:** on render, best-effort `fetch('api/signal', { cache: 'no-store' })` (relative, so both `/` and sub-paths work); when a market snapshot has `changed=true` and the client has not seen its `ts` (new localStorage `rq_signal_srv_<marketId>`), show the existing banner style with the decoded "from → to" text + "server" semantics; dismiss stores the seen `ts`; failures/timeouts fall back to the Phase 95 local baseline with zero UI change.
- **i18n:** new keys (`alerts.serverSince`, `alerts.serverChanged` or similar) added 1:1.
- **Acceptance:** with a manipulated `signals/latest.json` (changed=true, fresh ts) the banner appears on first open and stays dismissed thereafter; with the endpoint 404/offline the Phase 95 behavior is unchanged.

### 96D — Docs, gates, verification, commit
- **Docs:** CHANGELOG Phase 96 row; SPEC §4 worker routes (`/api/signal` + cron) and §5 banner source; SKILL §1 (worker cron + CSV artifacts) and §3 (new gate step); READMEs.
- **Gates:** `node --check` worker + public JS; `check-ui-i18n.py` ALL PASSED; `verify-sqlite-to-wasm.py` ALL PASSED unchanged; new cron smoke via `--test-scheduled`; browser verification at 8787 (desktop + 375px) including the offline fallback.
- **Commit:** `feat(rebalance): Phase 96 - server signal snapshots + in-app banner` (keep this PLAN.md tracked as the phase record; mark it done rather than deleting it).

## Risks & Fallbacks

| Risk | Mitigation |
|---|---|
| Workers CPU too high for full-history runs | Measure `th_fund`/crypto in `wrangler dev`; if over budget, raise the plan or reduce cron frequency; do NOT shorten the window (breaks parity). Fallback: compute the snapshot in `sync-r2.ps1` (Python, unbounded CPU) and have the worker only serve it. |
| CSV drift from the browser's export columns | Reuse the exact column list from `db.js`; add a gate check comparing header bytes. |
| Live overlay date/ts edge cases | Reuse `appendLiveDaily`/`appendLiveCrypto` logic verbatim; skip overlay on fetch failure, exactly like the SPA. |
| Auth on `/api/signal` | Mirror the `/api/db` gate; 401 → frontend ignores silently. |
| Cron minimum granularity / timezone | Use UTC crons with a comment mapping to Asia/Bangkok; verify with `--test-scheduled`. |

## Out of Scope (this phase)

Web Push, email/SMS, subscription management, opt-in UI, alert inbox, per-user settings on the server, custom rules, engine/config changes.