# Wealth Rebalance — Execution Plan: Phase 97 (Talis Official NAV Source for TL Funds)

> **Status:** **DONE — executed 2026-12-10 (local-only).** Direction approved by user ("tl ทาลิส ต้องเอา data จากนี้" + **pure NAV, accept short history**).  
> **Revision 3 (review round):** D1 benchmark-curve anchoring fixed (pseudo 1.0 price → anchor at the first priced date), D2 engine unit tests added (as-of boundaries, FX-skip, anchor regression), docs/i18n nits resolved — `spec-reviewer` returned OK-TO-COMMIT.  
> **Source of truth:** `https://www.talisam.co.th/nav/` → iframe `https://nav.talisam.co.th/index_NAV_Sum_Table.jsp?p_fund_code=<code>&p_lang=TH&start_fund=start_fund` (GET verified working; full since-inception history).  
> **Boundary:** data-pipeline + config + minimal engine FX rule + worker live quotes. **No automatic R2 writes; local-only verification.**  
> **Numbering:** Portfolio Overview draft becomes **Phase 98 candidate** (`PLAN-portfolio-overview.md`).

## Verified Source Facts (probed 2026-12-10)

| Asset id | talis_code | NAV since | rows |
|---|---|---|---|
| TLMMF-A | 40006 | 2016-12-09 | 2429 |
| TLUSNDQ-UH-X | 40030 | 2025-02-13 | 420 |
| TLUS500-UH-X | 40033 | 2025-03-12 | 402 |
| TLUSGOV | 42033 | 2026-01-05 | 216 |
| TLWORLD-X | 42030 | 2026-01-05 | 216 |
| TLUSHD-UH | 40063 | 2026-04-29 | 142 |
| TLDEFENSE | 40076 | 2026-07-22 | 89 |

- Table columns: `วันที่ (d/m/Y) | มูลค่าหน่วยลงทุน | มูลค่าทรัพย์สินสุทธิ | ราคาขาย | ราคาซื้อคืน | เปลี่ยนแปลง`; parse col 1+2 of `tbody tr`.
- Range buttons are POST names but the JSP accepts them as GET query params (`start_fund=start_fund` = since inception) — verified.
- Engine today: `nav = price * fx * (1-drag)^years` for ALL assets/cash-with-symbol (`engine-daily.rs` ~453-495). THB NAV fed raw would double-convert → needs per-asset currency skip.
- Engine `calc_scores` skips symbols lacking prices at now/lookback dates → pre-inception dates simply rank only available assets (TLMMF-A early, cash on bear). Curve start stays 2022 via Yahoo regime/hurdle/FX alignment. **Accepted consequence:** TL risk assets participate only from their inception.

## Scope & Decisions

- **Pure NAV, no splice, no proxy** for the 7 Talis assets (incl. TLMMF-A and the TLUSGOV/TLMMF-A cash options). Yahoo keeps: regime `IVV`, hurdle `SGOV`, FX `THB=X`, all `us_etf` symbols, `TUSTREASURY`→`GOVT` (Tisco, not Talis).
- **Config (both copies, byte-identical):** per Talis asset set `data_symbol` = own id, add `talis_code` (string) and `price_currency: "THB"`, set `drag_yr: 0.0` (official NAV is already net of management fees; buy/sell fees unchanged). TLMMF-A: **remove `fixed_yield_yr`** (real NAV replaces synthetic); same fields on its cash-option entry.
- **Engine (`engine-rust`, minimal):** optional `price_currency` on asset + cash config; when it equals `cfg.currency`, use fx multiplier 1.0 for that series (asset path AND cash path). Nothing else changes. Rebuild WASM; parity gate must stay green (SQLite→WASM consistency); verified outputs change intentionally post-inception.
- **Pipeline (`data-pipeline`):** `sync-sqlite.py` gains `fetch_talis_nav(asset)` (stdlib `urllib` + `html.parser`/regex, UTF-8), per-symbol cache under the existing cache root (`--no-net` and fetch-failure fallback exactly like Yahoo), stores `daily_bars` with `open=high=low=close=adj_close=NAV`, `volume=0`, symbol = asset id. Talis ids excluded from the Yahoo fetch list; `sync_meta` counts adapt automatically.
- **Worker live (`engine-rust`):** `/api/live?market=th_fund` must not query Yahoo for Talis ids. Fetch `index_NAV_Sum.jsp` once, parse abbrev+NAV+date rows for the needed Talis codes, merge with Yahoo quotes for the remaining symbols; on Talis fetch failure fall back to Yahoo-less quotes for those symbols (best-effort, same as today's per-symbol failures).
- **Frontend:** no functional change expected (`dailySymbolsFor`/Search/CSV read `data_symbol` from config/DB). Verify rendering + shorter eligible history at 8787.
- **Phase 96 signals:** `compute-signals.py` reads SQLite → picks up new data automatically; re-run smoke after sync.
- **Out:** splicing, proxy fallback pre-inception, new markets/assets, UI features, production writes.

## Hard Boundaries

- No automatic R2 writes / deploy; verify `wrangler dev --local` + local seed only.
- kebab-case, UTF-8 no BOM LF; Python stdlib only; worker dependency-free JS.
- `verify-sqlite-to-wasm.py` / `verify-wasm-runner.mjs` / `check-ui-i18n.py` stay UNMODIFIED (they adapt via config).
- Thai terminology per GEMINI.md; i18n keys unchanged (no new UI strings expected).

## Phase Breakdown

### 97A — Config + pipeline (`data-pipeline`)
- Edit both `markets.json` copies (7 assets + 2 cash entries), add `fetch_talis_nav` + cache + routing in `sync-sqlite.py`.
- **Acceptance:** sync (net) stores all 7 Talis series with inception dates/row counts matching the probe table (+new days); Yahoo list no longer contains Talis ids; `--no-net` re-sync works from cache; `daily_bars` NAV spot-checks equal site values.

### 97B — Engine currency rule (`engine-rust`)
- `price_currency` skip-FX in `engine-daily.rs` (asset + cash), `cargo check`, `build-wasm.ps1`, parity gate green.
- **Acceptance:** for a Talis asset, engine NAV series equals stored SQLite NAV exactly (no FX/drag applied); us_etf/crypto outputs byte-identical to pre-change parity values.

### 97C — Worker live Talis quotes (`engine-rust`)
- `/api/live` th_fund merges Talis summary-page quotes; other markets unchanged.
- **Acceptance:** local dev returns Talis prices for TL ids (no Yahoo 404 noise), Yahoo quotes for IVV/SGOV/THB=X/GOVT; failure path degrades silently.

### 97D — Docs, gates, verification, commit (orchestrator + `spec-reviewer`)
- CHANGELOG Phase 97 row; SPEC §3 (source, schema fields, FX rule, inception table); SKILL §1/§2/§3; READMEs; renumber Portfolio Overview to Phase 98 in its plan + backlog.
- Gates: cargo check, node --check worker+public JS, parity ALL PASSED, UI/i18n ALL PASSED, compute-signals smoke; browser th_fund offline+online at desktop+375px (curve, KPIs, Search shows TL symbols, tickets/risk render).
- Commit: `feat(rebalance): Phase 97 - Talis official NAV source for TL funds`; then `spec-reviewer` gate.

## Revision 2 findings (2026-12-10, during 97B verification)

**Defect in the Revision 1 design:** the engine timeline is the US trading calendar (`dates` = days where every `core_alignment_symbols` entry has a bar) and `calc_scores` demands an exact raw bar on `dates[idx]` and on every `dates[idx - L]` (L = 21/63/126) — `master_maps` has no forward-fill. Official Talis NAVs follow the **Thai** calendar, so a Talis fund had **no score on ~26–33% of evaluation dates** (Thai holidays that are US trading days + every date whose lookback lands on one), and signal mode treats a held fund without a score as a required switch (`should_signal_switch_map` returns true for a dropped holding with no eligible score).

**Measured on real data (before fix):** one-fund baskets, signal mode, 2025-09..2026-12 — TLUS500-UH-X **187 switches / 5,814 THB fees**, TLUSNDQ-UH-X **159 / 5,218**; Yahoo-proxy controls ONE-GOLD-X-UH 23 / 999 and KT-ENERGY 33 / 4,902. On 2026-12-09 six of seven Talis funds had no score at all. Revision 1's claim that pre-inception dates "just rank available assets" was true, but it did not cover *holiday-day / lookback-day scoring gaps after inception*.

**Fix (implemented, uncommitted):** `calc_scores` in `engine-daily.rs` gains **as-of price lookups** — precomputed sorted `(date, price)` series per scoring symbol; for a target date use the latest bar at or before it (exact-date behavior unchanged), and accept an older bar only when at most **10 evaluation dates** separate it from the target (staleness guard against dead/closed series); no bar at/before the target (pre-inception) still yields no score (no look-ahead). Confined to the daily engine (`engine-crypto.rs` untouched). Acceptance: us_etf all/top-3 signal+calendar, th_fund proxy-only baskets and single proxy funds byte-identical before/after; us_etf/crypto parity lines unchanged; TL single-fund switch counts collapse to the control's order of magnitude; Talis funds with >=126 NAV days appear on the latest date.

**97C revision:** merging the Talis summary page into `/api/live` as Revision 1 planned would stamp one batch `date_utc` onto NAVs that carry their own end-of-day date — fabricating bars on days with no NAV, weekends included (`appendLiveDaily` only guards against overwriting older bars, not against stamping a stale NAV with today). Instead: **Talis symbols are excluded from Yahoo live fetching** (no 404 noise, no phantom bars); their latest published NAV from the DB is authoritative, and as-of scoring keeps them rankable in Online mode. No Talis scraping in the worker.

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| JSP HTML layout changes / bot protection | Cache fallback + loud sync error; probe showed plain UA works; parser tolerant (regex on td sequence), unit-smoke in acceptance |
| Pre-inception emptiness surprises user | Documented inception table in SPEC + info-modal note? (no UI change: SPEC/README only); engine ranks available assets only |
| Double FX / double fees | `price_currency` skip + `drag_yr: 0.0`; acceptance asserts engine NAV == stored NAV |
| us_etf/crypto regression | Acceptance requires their parity values unchanged |
| Rate limits on sync | 7 GETs per sync + cache; incremental refetch only recent window like Yahoo (full refetch acceptable at this size) |
