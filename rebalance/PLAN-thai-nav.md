# Wealth Rebalance — Execution Plan: Phase 98 (Official NAV for the Remaining Thai Funds)

> **Status:** **DONE — executed 2026-12-10 (local-only).** Direction approved by user ("ทำ NAV จริงทุกกองไทยที่เหลือ"). Follows Phase 97 (Talis); **Portfolio Overview resequenced Phase 98 → Phase 99** (this phase took 98). Deviation: TISCO has no public history → `TUSTREASURY` keeps the `GOVT` proxy; browser verification also fixed `db.js sqlInList()` so ids with parentheses (`SCBSEMI(A)`) survive the SPA's CSV export.  
> **Boundary:** config + pipeline + worker guard + fixture/docs. Engine logic unchanged (Phase 97's `price_currency` + as-of scoring already cover Thai-calendar NAVs). Local-only.

## Verified sources (probed 2026-12-10)

| Fund (asset id) | Manager | Source | History | Notes |
|---|---|---|---|---|
| ONE-GOLD-X-UH | ONEAM | `POST https://api.one-asset.com/api/Fund/GetNAVHistory` `{fundCode}` → `Result[].{FundPriceDate, NavPublish}` | **~4 months rolling** (82 rows, 2026-08-10→12-08; `startDate/endDate/page` ignored) | Fund facts (user): **IPO 4–9 Jun 2026, registered 9–10 Jun 2026** → official NAV starts ~2026-06-10, but the API window misses 2026-06-10…08-09 (~2 months). With full history the fund becomes scoreable ~Dec 2026; with the API window only, ~Feb 2027. History accumulates forward in our cache from first sync. |
| SCBSEMI(A) | SCBAM | `GET https://www.scbam.com/funddata/navinc/NAVINC_<code>.json` → `[{AsOfDate:"/Date(ms)/", NAV_U}]` | **full since inception** (2021-06-15→) | `/Date(ms)/` is Bangkok midnight → convert with **+07:00** before taking the date (UTC would shift one day early; +07:00 yields zero weekend dates). |
| KT-ENERGY | KTAM | `GET https://www.ktam.co.th/page/th/nav-list-table/fifetf-fund-information/KT-ENERGY-A` → inline `const navDataAll = [["YYYY-MM-DD", nav, …], …]` | **full since inception** (3,411 rows, 2011-05-04→) | KTAM code is `KT-ENERGY-A` (Class A), asset id stays `KT-ENERGY`. |
| TUSTREASURY | TISCO | ❌ no public history (SPA API needs an auth token; the public list posts `inquiry-fund-info-cms` and returns latest NAV only) | — | **Keep the `GOVT` proxy** (iShares US Treasury = the fund's actual master fund), documented; follow-up row in `PLAN-backlog.md`. |

## Design

- **Config (both copies, byte-identical):** generalize Phase 97's `talis_code` → **`nav_source` + `nav_code`** on every official-NAV asset (Talis entries become `nav_source: "talis"` + their codes). ONE-GOLD-X-UH (`oneam`), SCBSEMI(A) (`scbam`), KT-ENERGY (`ktam`): `data_symbol` = own id, `nav_source`/`nav_code` as tabled, `price_currency: "THB"`, `drag_yr: 0.0` (official NAV is net of management fees; buy/sell fees unchanged). TUSTREASURY untouched. `core_alignment_symbols` (GLDM/SMH/…) stay in the Yahoo union; `XLE`/`GLD`/`SGOV`/`GOVT` remain via `us_etf`/TISCO.
- **Pipeline (`sync-sqlite.py`):** `collect_nav_assets()` returns `(symbol, source, code)`; `fetch_nav(source, symbol, code)` dispatches to per-source fetchers (`talis`, `ktam`, `scbam`, `oneam`), all stdlib; same monthly-partition cache, `--no-net`, and cache-failure fallback as Phase 97. SCBAM requests send browser-like `User-Agent`/`Accept` (site intermittently 406s bare requests).
- **Worker:** `/api/live` skips any config entry carrying `nav_source` (rename from `talis_code`).
- **Fixture (`engine-wasm/tests/daily-fixture.csv`):** add deterministic rows for the three new `data_symbol`s (360 dates each, like the Talis blocks) so `cargo test` stays green with unchanged assertions.
- **Docs:** SPEC §3 (sources table, fields, ONEAM window + TISCO fallback), §4 (worker rename), SKILL §1/§2/§3, READMEs, CHANGELOG Phase 98 row, Phase 97 mentions updated `talis_code` → `nav_source`/`nav_code`, backlog row for TISCO.

## Acceptance

- Sync stores all three series with the row counts/inceptions above (KTAM ≈3,411 from 2011-05-04; SCBAM from 2021-06-15; ONEAM ≈82 from 2026-08-10) and `--no-net` works from cache.
- `cargo test` 7/7; parity ALL PASSED with the four us_etf/crypto lines byte-identical; th_fund changes (its basket changed).
- Browser (8787, desktop + 375px): th_fund ranks the new funds with scores (KT-ENERGY/SCBSEMI(A) immediately — full history; ONE-GOLD-X-UH only after 126 days), online mode quotes exclude `nav_source` symbols, no console errors.
- `spec-reviewer` OK-TO-COMMIT, then one commit.

## Out of scope

TISCO history scraping (documented fallback), market-currency scoring (backlog), any engine-logic change, production writes.