# Wealth Rebalance — Execution Plan: Phase 96 (Manual-Sync Signal Snapshots + In-App Banner)

> **Status: DONE — executed 2026-12-10 (local-only).** Kept as the phase record; see the Phase 96 row in `CHANGELOG.md`. Groomed decisions for other ideas: [`PLAN-backlog.md`](./PLAN-backlog.md).

> **Target App:** `rebalance/` (`wealth-rebalance-dashboard`)  
> **Source of truth:** [SPEC.md](./SPEC.md) §1 invariants · the Scope & Decisions below  
> **Revision 2 (2026-12-10):** replaced the worker-cron design with **manual-sync computation** per user security decision — R2 updates stay 100% manual + gated, the worker gains only a read-only route, and no paid Workers CPU plan is required. Revision 1 (worker cron, approved 2026-12-09) is superseded.  
> **Boundary:** dashboard + data-pipeline only. **No cron, no `scheduled` handler, no WASM in the worker, no automatic R2 writes.** Engine, config, and parity outputs stay identical. **No Web Push.**  
> **Local-only (hard rule):** no `wrangler deploy`, no `sync-r2.ps1 -Upload`, no production R2 writes. Verification is `wrangler dev --local` on `http://127.0.0.1:8787/`. Production deploy/upload is **out of scope** until the user explicitly approves it.  
> **Groomed decisions & backlog:** [`PLAN-backlog.md`](./PLAN-backlog.md) — settled statuses for all other ideas (do not re-open them).

## Ready-to-Paste Prompt

```text
Read rebalance/PLAN.md and execute Phase 96 (Revision 2, manual-sync): compute-signals.py + a Node runner reuse the parity path (quant.sqlite -> CSV -> same quant-wasm.wasm) to write signals/<marketId>.json + signals/latest.json locally during sync-r2; -Upload uploads them alongside quant.sqlite (gated, never run here). Worker gains only read-only GET /api/signal (auth-gated like /api/db). Upgrade the Phase 95 banner to compare against the server snapshot with silent local fallback. Run all gates, verify with wrangler dev --local + browser (desktop + 375px), sync docs, commit. LOCAL ONLY — no wrangler deploy and no production R2 upload without explicit user approval.
```

---

## Security Model (why this revision)

| Surface | Exposure |
|---|---|
| Signal computation | Runs **only on the owner's machine** inside `sync-r2.ps1` (Python + Node, unbounded CPU). No server-side compute exists to abuse. |
| R2 writes | **Manual only** — `signals/*.json` upload rides the existing gated `-Upload` switch, exactly like `quant.sqlite`. Nothing writes to R2 automatically, ever. |
| `GET /api/signal` | Read-only stream of one small JSON object; auth-gated like `/api/db` when `QUANT_PASS`/`AUTH_SECRET` are set; 404 when absent. Abuse ceiling = cheap R2 reads, same exposure class as the existing `/api/db`. |
| Cron / `scheduled` | **Removed from the design.** No HTTP-triggerable compute, no `wrangler.toml` triggers, no Workers CPU-plan requirement. |
| Data integrity | Snapshots live under the `signals/` prefix only; `quant.sqlite` and market data are untouched by this phase. Worst-case bad snapshot → banner falls back to the Phase 95 local baseline silently. |

## Prerequisites

1. **Local verification works today** (`wrangler dev --local` + local R2 seed). No blocking prerequisites for this revision.
2. Production freshness (user-side, gated, out of scope here): R2 must be enabled in the Cloudflare Dashboard (currently `403 code 10042`) before any future approved `-Upload`; snapshots are only as fresh as the owner's last manual sync.

## Scope & Decisions

- **Change = Top-K holding SET change** (set-based; rank permutations do not alert), computed with the market's default buffer hysteresis.
- **Cadence = manual sync cadence.** `sync-r2.ps1` always recomputes snapshots locally after building `quant.sqlite`; upload happens only with the gated `-Upload`.
- **Computation:** the **same `quant-wasm.wasm`** via the existing parity mechanism (Python exports CSV from SQLite → Node runner instantiates WASM, raw-buffer ABI identical to `verify-wasm-runner.mjs` / `wasm-bridge.js`). Parity-safe by construction.
- **Query:** per-market **default settings** from `markets.json` (`default_capital`, `default_top_k`, signal trigger mode, config default fees, all basket assets) — same query shape the parity runner builds.
- **Storage:** local `prep-data/data/signals/<marketId>.json` + `signals/latest.json`; on approved upload, same keys under the existing `QUANT_R2` bucket (no new binding).
- **Banner:** best-effort same-origin `GET /api/signal`; Phase 95 localStorage baseline remains the offline fallback.
- **Out:** Web Push, email/SMS, alert inbox, opt-in controls, worker cron, worker WASM, R2 CSV artifacts (no longer needed — the worker never computes).

## Hard Boundaries

- NEVER edit `engine-wasm/` or `config/markets.json` (both copies) in this phase. `verify-sqlite-to-wasm.py` must stay green **unchanged** (do not modify the parity runner; the signal runner is a separate file).
- Worker stays **dependency-free JS** (no npm, no Cargo) and gains **only** the read route — no `scheduled` export, no `[triggers]`, no WASM import.
- No auto-trading surface; no automatic R2 writes of any kind.
- UTF-8 no BOM, LF, kebab-case files; 1:1 `en.json`/`th.json`; Thai uses `ค่าธรรมเนียม`.
- `GET /api/signal` is auth-gated exactly like `/api/db` when `QUANT_PASS`/`AUTH_SECRET` are set.

## Phase Breakdown

### 96A — Data pipeline: compute snapshots during sync (`data-pipeline`)
- **New files:** `rebalance/prep-data/scripts/compute-signals.py` (stdlib only) + `rebalance/prep-data/scripts/compute-signals-runner.mjs`.
- **Change:**
  - `compute-signals.py`: read `quant.sqlite`, reuse the exact CSV export from `verify-sqlite-to-wasm.py` (`export_csvs()` — import it; do not fork the column lists), write temp CSVs, invoke the Node runner with `quant-wasm.wasm` + `markets.json` (same subprocess pattern as the parity script).
  - `compute-signals-runner.mjs`: copy the `invoke()` raw-ABI logic from `verify-wasm-runner.mjs` verbatim; per market build the default-settings query, run `runDaily`/`runCrypto`, extract `{ market_id, regime_bull, action_summary, top_k, set: targets.map(t => t.code), currency, ts }` (`ts` = computation time, ISO UTC).
  - Compare each result with the previous local `prep-data/data/signals/<marketId>.json`: `changed = set differs` (order-insensitive); carry `prev_set`/`prev_ts`; write per-market snapshots + `signals/latest.json` aggregate (`{ schema_version, generated_at, markets: { ... } }`).
  - `sync-r2.ps1` **and** `sync-r2.sh`: after a successful sync, always run `compute-signals.py`; `-Upload` additionally puts `signals/<marketId>.json` + `signals/latest.json` to the bucket (same gated switch as `quant.sqlite` — **never run `-Upload` as part of this phase**).
- **Acceptance:** snapshots for all three markets generated locally from the seeded `quant.sqlite`; the signal-mode default query output matches the parity script's corresponding run (same `top_k`/targets); two identical runs → `changed=false` everywhere; hand-editing a stored `set` then recomputing → `changed=true` once.

### 96B — Worker read-only route (`engine-rust` owner, worker only)
- **Files:** `cloudflare/src/index.js` only (no `wrangler.toml` change).
- **Change:** add `GET /api/signal` → stream `signals/latest.json` from `QUANT_R2` with `Cache-Control: no-store`, mirroring the `/api/db` streaming + auth-gate code path; object missing → 404 JSON; auth failure → same 401 behavior as `/api/db`.
- **Acceptance:** with local R2 seeded (`wrangler r2 object put quant-rotation-data/signals/latest.json --file ... --local`), `curl http://127.0.0.1:8787/api/signal` returns the aggregate; unseeded → 404; with `QUANT_PASS` set, unauthenticated → 401; `node --check` passes; no `scheduled`/`[triggers]` anywhere.

### 96C — Frontend banner upgrade (`frontend-ui`)
- **Files:** `public/js/widgets.js` (alert path only), `public/js/alerts.js` if needed, `public/i18n/{en,th}.json`.
- **Change:** on render, best-effort `fetch('api/signal', { cache: 'no-store' })` (relative, so both `/` and sub-paths work); when a market snapshot has `changed=true` and the client has not seen its `ts` (new localStorage `rq_signal_srv_<marketId>`), show the existing banner style with the decoded "from → to" text + "server" semantics (include the snapshot `ts` so staleness is visible); dismiss stores the seen `ts`; failures/timeouts/404 fall back to the Phase 95 local baseline with zero UI change.
- **i18n:** new keys (`alerts.serverSince`, `alerts.serverChanged` or similar) added 1:1; Thai follows GEMINI.md terminology.
- **Acceptance:** with a manipulated local `signals/latest.json` (changed=true, fresh ts) the banner appears on first open and stays dismissed thereafter; with the endpoint 404/offline the Phase 95 behavior is unchanged; verified at 375px and desktop.

### 96D — Docs, gates, verification, commit
- **Docs:** CHANGELOG Phase 96 row (note Revision 2 manual-sync design); SPEC §4 worker routes (`/api/signal`, read-only) and §5 banner source; SKILL §1 (signal artifacts in sync flow) and §3 (new gate step); READMEs. Mark this PLAN.md done rather than deleting it.
- **Gates:** `node --check` worker + public JS; `check-ui-i18n.py` ALL PASSED; `verify-sqlite-to-wasm.py` ALL PASSED **unchanged**; new snapshot smoke (96A acceptance) via the sync script on local data.
- **Browser verification:** `wrangler dev --local` at `http://127.0.0.1:8787/` (hard-reload), desktop + 375px, including the offline/404 fallback path.
- **Commit:** `feat(rebalance): Phase 96 - manual-sync signal snapshots + in-app banner`.

## Risks & Fallbacks

| Risk | Mitigation |
|---|---|
| Snapshot staleness between manual syncs | Banner shows the snapshot `ts` ("as of" semantics); Phase 95 client-side baseline keeps alerting between syncs; server banner is additive, never replaces the local path. |
| Signal-runner query drift from parity/frontend defaults | Build the query with the same config-default shape as `verify-wasm-runner.mjs`; acceptance compares signal-mode output against the parity run; parity runner itself stays untouched. |
| CSV column drift | Import `export_csvs()` from the parity script — single source, no forked column lists. |
| Auth on `/api/signal` | Mirror the `/api/db` gate; 401/404 → frontend ignores silently. |
| Local R2 seed confusion (`signals/` keys) | Seed commands documented in SKILL; 404 path is a first-class accepted state, not an error. |

## Out of Scope (this phase)

Worker cron / `scheduled` handler, worker-side WASM, R2 CSV artifacts, Web Push, email/SMS, subscription management, opt-in UI, alert inbox, per-user server settings, custom rules, engine/config changes, any production deploy or R2 upload.
