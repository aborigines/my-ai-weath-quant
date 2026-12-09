# Wealth Rebalance — Groomed Backlog (Decisions Recorded, Unplanned Items)

> **Purpose:** single record of the 2026-12-10 grooming session. Every item below is **already decided** — do NOT re-open these questions in future sessions; pick items up from here when scheduling a new phase.  
> **Statuses:** `SELECTED` = chosen, plan drafted, awaiting execution slot · `UNPLANNED` = groomed and kept in backlog, no phase assigned · `GATED` = happens only on explicit user approval + prerequisites · `REJECTED` = cut, do not re-propose unless the stated policy changes.  
> **Standing policy (settled, do not re-litigate):** R2 updates are **manual + gated** (`sync-r2.ps1 -Upload` with explicit user approval). No automatic R2 writes, no worker cron, no server-side compute. Production deploy is always gated. See `PLAN.md` Revision 2.

## Decision Table

| Item | Status | Record |
|---|---|---|
| Phase 96 — Manual-Sync Signal Snapshots + Banner | **DONE** (executed 2026-12-10, local-only) | Full plan: [`PLAN.md`](./PLAN.md) (Revision 2, marked done). Cron design rejected for security/policy reasons — never re-propose worker cron or automatic R2 writes. |
| Portfolio Overview tab (cross-market aggregate) | **SELECTED** (Phase 99 candidate, draft ready; Phases 97–98 = official-NAV work) | Full draft: [`PLAN-portfolio-overview.md`](./PLAN-portfolio-overview.md). Frontend-only; independent of 96/97/98. Aggregation semantics (overlap-window daily grid, render-time FX) are settled in the draft. |
| Talis official NAV source for TL funds | **DONE** (Phase 97, executed 2026-12-10, local-only) | Full plan + Revision 2/3 findings: [`PLAN-talis-nav.md`](./PLAN-talis-nav.md). Pure NAV from nav.talisam.co.th, no splice; engine gained `price_currency` FX skip and as-of scoring (10-eval-date guard). |
| Official NAV for the remaining Thai funds | **DONE** (Phase 98, executed 2026-12-10, local-only) | Plan: [`PLAN-thai-nav.md`](./PLAN-thai-nav.md). KTAM (full 2011→), SCBAM (full 2021-06-15→), ONEAM (~4-month rolling window; fund inception 2026-06-09/10 per user, so 2026-06-10…08-09 is missing — scoreable ~Feb 2027); TISCO has no public history → keeps the `GOVT` proxy (row below). `talis_code` generalized to `nav_source`/`nav_code`. |
| Phase 100.0 — Settings storage split (`rq_v2_sim` cookie → `rq_sim_v3` localStorage) | **DONE** (executed 2026-12-10, local-only) | Same JSON shape and `sanitizeSettings` validation; boot migrates the legacy cookie once (write localStorage, delete cookie, never resurrect); `saveSim` falls back to the cookie only when localStorage throws. Frees the 4 KB cookie ceiling ahead of per-market settings growth. Groundwork only — no DCA-plan fields, no share-link changes, no engine edits in this phase. |
| TISCO (TUSTREASURY) official NAV | **UNPLANNED** | TISCO's SPA API requires an auth token and the public fund list returns latest NAV only; no public history endpoint found. Master fund is iShares US Treasury (`GOVT` proxy, currently used). Revisit only if TISCO exposes an open history feed. |
| Signal history / alert inbox | **REJECTED** | Cut by user decision 2026-12-10 (grooming follow-up). Do not re-propose. The Phase 95 local baseline + Phase 96 server banner are the accepted alerting scope. |
| Production cutover (R2 enable → upload → deploy) | **REJECTED** | Cut by user decision 2026-12-10 (grooming follow-up). Do not re-propose. The app stays **local-only indefinitely** (`wrangler dev --local` + local R2 seed); no production deploy or R2 upload is planned. The production gate in AGENTS.md/PLAN.md remains as a safety rule, not as a roadmap step. |
| PWA / offline-installable app | **REJECTED** | Cut by user decision 2026-12-10 (grooming follow-up). Do not re-propose. The SPA stays an ordinary web app; offline data needs are served by the existing Offline mode + cached `quant.sqlite`. |
| Additional locales (ja/zh/…) | **UNPLANNED** | i18n framework already supports it; work = translation JSON + 1:1 key gate. Low risk, requires accurate financial terminology per locale (GEMINI.md rules apply to Thai). |
| Market-currency scoring for `th_fund` | **UNPLANNED** | Phases 97–98 consequence: the ranking mixes THB NAV returns (the `nav_source` funds) with USD proxy returns (`TUSTREASURY`'s `GOVT` and the `SGOV` hurdle), because `calc_scores` reads the raw series. Candidate: convert every scoring series to the market currency (proxies × as-of FX) so all funds are ranked in THB — engine change with full re-verification; not part of Phases 97–98. |
| Engine test hardening | **UNPLANNED** | Reviewer follow-ups (non-blocking): assert the anchor-month DCA branch (run the anchor fixture with `monthly_dca: 500`), and add an `asof_price` case where the bar date is not an engine date (weekend NAV — the production reality for Thai funds). |
| Remove the Basket selector (all market assets active) | **REVERTED** (Phase 99.3, user correction 2026-12-10) | The Phase 99 removal was a misread of the instruction; the Basket is restored (chips/numbering/fold, settings cookie + 13-key share links, Top-K capped to the basket, score table filtered to the basket). Kept from that round: the three-series chart (Strategy/Benchmark/Your Holdings), Your Holdings, equity-sized recommendations. Do not re-propose removal without explicit confirmation. |
| Web Push / email / SMS alerts | **REJECTED** | Cut twice (96 scope, grooming). Requires server-side subscription storage = automatic writes → conflicts with the manual-only R2 policy. Do not re-propose unless the user explicitly changes that policy. |

## Scheduling Notes (agreed)

1. ~~Execute **Phase 96** (`PLAN.md`) first — local-only, all gates.~~ **Done 2026-12-10.**
2. **Portfolio Overview** is the next selected feature (independent of 96; plan ready in `PLAN-portfolio-overview.md`).
3. Remaining UNPLANNED items (additional locales, market-currency scoring, engine test hardening) are picked up only when the user asks for a new phase — propose from this table, not from scratch.
4. Any new idea that implies automatic R2 writes, worker cron, or server-side compute is **out by default** under the standing policy.
