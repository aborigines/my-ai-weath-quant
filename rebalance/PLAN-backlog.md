# Wealth Rebalance — Groomed Backlog (Decisions Recorded, Unplanned Items)

> **Purpose:** single record of the 2026-12-10 grooming session. Every item below is **already decided** — do NOT re-open these questions in future sessions; pick items up from here when scheduling a new phase.  
> **Statuses:** `SELECTED` = chosen, plan drafted, awaiting execution slot · `UNPLANNED` = groomed and kept in backlog, no phase assigned · `GATED` = happens only on explicit user approval + prerequisites · `REJECTED` = cut, do not re-propose unless the stated policy changes.  
> **Standing policy (settled, do not re-litigate):** R2 updates are **manual + gated** (`sync-r2.ps1 -Upload` with explicit user approval). No automatic R2 writes, no worker cron, no server-side compute. Production deploy is always gated. See `PLAN.md` Revision 2.

## Decision Table

| Item | Status | Record |
|---|---|---|
| Phase 96 — Manual-Sync Signal Snapshots + Banner | **DONE** (executed 2026-12-10, local-only) | Full plan: [`PLAN.md`](./PLAN.md) (Revision 2, marked done). Cron design rejected for security/policy reasons — never re-propose worker cron or automatic R2 writes. |
| Portfolio Overview tab (cross-market aggregate) | **SELECTED** (Phase 97 candidate, draft ready) | Full draft: [`PLAN-portfolio-overview.md`](./PLAN-portfolio-overview.md). Frontend-only; independent of 96 (before or after). Aggregation semantics (overlap-window daily grid, render-time FX) are settled in the draft. |
| Signal history / alert inbox | **REJECTED** | Cut by user decision 2026-12-10 (grooming follow-up). Do not re-propose. The Phase 95 local baseline + Phase 96 server banner are the accepted alerting scope. |
| Production cutover (R2 enable → upload → deploy) | **REJECTED** | Cut by user decision 2026-12-10 (grooming follow-up). Do not re-propose. The app stays **local-only indefinitely** (`wrangler dev --local` + local R2 seed); no production deploy or R2 upload is planned. The production gate in AGENTS.md/PLAN.md remains as a safety rule, not as a roadmap step. |
| PWA / offline-installable app | **REJECTED** | Cut by user decision 2026-12-10 (grooming follow-up). Do not re-propose. The SPA stays an ordinary web app; offline data needs are served by the existing Offline mode + cached `quant.sqlite`. |
| Additional locales (ja/zh/…) | **UNPLANNED** | i18n framework already supports it; work = translation JSON + 1:1 key gate. Low risk, requires accurate financial terminology per locale (GEMINI.md rules apply to Thai). |
| Web Push / email / SMS alerts | **REJECTED** | Cut twice (96 scope, grooming). Requires server-side subscription storage = automatic writes → conflicts with the manual-only R2 policy. Do not re-propose unless the user explicitly changes that policy. |

## Scheduling Notes (agreed)

1. ~~Execute **Phase 96** (`PLAN.md`) first — local-only, all gates.~~ **Done 2026-12-10.**
2. **Portfolio Overview** is the next selected feature (independent of 96; plan ready in `PLAN-portfolio-overview.md`).
3. The only remaining UNPLANNED item is **additional locales**; it is picked up only when the user asks for a new phase — propose from this table, not from scratch.
4. Any new idea that implies automatic R2 writes, worker cron, or server-side compute is **out by default** under the standing policy.
