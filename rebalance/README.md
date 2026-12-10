# Wealth Rebalance (`rebalance/`)

> Part of **`wealth-rebalance-dashboard`** — a spec-driven, AI-coded multi-market **Dual Momentum Rebalance Dashboard** for Thai mutual funds, US ETFs, and crypto (**Dashboard Only / Manual Execution**, 100% Spot-Only).

For the compact technical specification and hard invariants, see [SPEC.md](./SPEC.md). For full phase history, see [CHANGELOG.md](./CHANGELOG.md).

---

## Architecture

| Layer | Path | Notes |
|---|---|---|
| **Config (Single Source of Truth)** | `config/markets.json` (+ mirror `cloudflare/public/config/markets.json`) | Markets, assets, fees, FX, regime & lookbacks. Adding a market = edit config + i18n keys + sync data. |
| **Data Pipeline** | `prep-data/` | `scripts/sync-sqlite.py` (Python stdlib only) builds deduplicated `quant.sqlite` (`schema_version = 2`, shared tickers stored once) from Yahoo daily bars, **official fund NAV** (Talis, ONEAM, SCBAM, KTAM — `nav_source`/`nav_code`, Phases 97–98) and Binance 4h klines. `sync-r2.{ps1,sh}` wraps sync + signal-snapshot computation (`compute-signals.py`, same WASM parity path) + optional gated R2 upload (`quant.sqlite` + `signals/*.json`). |
| **Rust WASM Engine** | `engine-wasm/` | Crate `rebalance-quant-wasm`: unified config-driven `engine-daily.rs` (TH Fund + US ETF) and spot-only `engine-crypto.rs` (4H). Raw-buffer ABI: `runDaily` / `runCrypto`. |
| **Cloudflare Worker** | `cloudflare/src/index.js` | Dependency-free JavaScript Worker: `/api/db` (R2 stream + ETag `304`), `/api/live?market=<id>` (config-driven Binance/Yahoo quotes; official-NAV funds (`nav_source`) are skipped — NAV is not intraday), `/api/signal` (read-only manual-sync snapshot aggregate, `no-store`, 404 fallback), optional HMAC cookie auth, static `ASSETS`. No cron / server-side computation. |
| **Frontend SPA** | `cloudflare/public/` | Vanilla ESM (`js/*.js`), Tailwind v4 + DaisyUI v5, Apache ECharts (SRI-pinned, token-themed), Flowbite outline SVG icons, 1:1 EN/TH i18n. Unified `Rebalance` workspace + `SQLite Search`, Offline-First (IndexedDB) + on-demand Online live overlay. Feature pack: drawdown & risk KPIs in a collapsible analysis group, browser-built Excel (xlsx) export plus clipboard summary/targets, share links, target allocation card (Asset / Price / Target), per-month DCA plan, signal-change banner (local baseline + manual-sync server snapshot via `/api/signal`), parameter sweep heatmap, saved scenario compare. |

---

## Quickstart (Windows PowerShell)

```powershell
cd rebalance

# 1. Build + seed the local SQLite lake (Yahoo daily + official fund NAV (Talis/KTAM/SCBAM/ONEAM) + Binance 4H)
.\prep-data\sync-r2.ps1            # add -Fresh to re-download, -NoNet for cache-only; also recomputes data/signals/

# 2. Build the Rust WASM engine -> cloudflare/public/quant-wasm.wasm
.\engine-wasm\build-wasm.ps1

# 3. Run parity & UI/i18n gates (Node.js required for WASM & JS syntax checks)
python .\prep-data\scripts\verify-sqlite-to-wasm.py
python .\prep-data\scripts\check-ui-i18n.py

# 4. Local dev server at http://127.0.0.1:8787/ (first time: seed local R2)
cd cloudflare
npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local
npx wrangler r2 object put quant-rotation-data/signals/latest.json --file ..\prep-data\data\signals\latest.json --local
npx wrangler dev
```

Notes:
- Boots in **Offline** mode from IndexedDB-cached `quant.sqlite`; switch to **Online** to overlay live Binance/Yahoo quotes via `/api/live`.
- `verify-sqlite-to-wasm.py` verifies every market in `config/markets.json` in both **Calendar** and **Signal** modes.
- On Windows, if `node` is installed via fnm (`%APPDATA%\fnm\node-versions\*\installation\node.exe`), `check-ui-i18n.py` detects it automatically.
- `sync-r2` also recomputes signal snapshots (`data/signals/`) on every run, so it needs Node on PATH just like the parity gate; `/api/signal` serves the uploaded aggregate read-only (404 until seeded/uploaded).
- TL fund rows are the **official NAV** (Phases 97–98: Talis JSP, KTAM inline table, SCBAM `NAVINC_*.json`, ONEAM API) — pure NAV, no proxy splice — so a fund only enters the momentum ranking once it has ~126 NAV days of history; earlier backtest dates simply rank the funds that have data. `KT-ENERGY` (KTAM, 2011→) and `SCBSEMI(A)` (SCBAM, 2021→) have full history; `ONE-GOLD-X-UH` (ONEAM) only has a rolling ~4-month window, so it becomes scoreable around Feb 2027; `TUSTREASURY` (TISCO, no public history feed) keeps its `GOVT` proxy. Scores are computed on the raw fetched series, so the official-NAV funds are ranked on THB NAV returns while the proxies (and the `SGOV` hurdle) are ranked on USD returns — see the Phase 97/98 caveat in [CHANGELOG](CHANGELOG.md).
- Localhost dev auto-reloads when `index.html`, `js/*.js`, `i18n/*.json`, `config/markets.json`, or `quant-wasm.wasm` change.
- Feature state is browser-local (`localStorage`): simulation settings `rq_sim_v3` (per-market setup + active market; Phase 100.0 moved them off the `rq_v2_sim` cookie, which is migrated once then deleted), signal baseline `rq_signal_<marketId>`, seen server-snapshot ts `rq_signal_srv_<marketId>`, scenarios `rq_scenarios_<marketId>`; setups share via `#s=` URL hash — the address bar always mirrors the active setup (settings + display currency), so copying it shares the exact view. Phase 100.2 removed the holdings-units feature, so any leftover `rq_holdings_<marketId>` keys are never read. Theme / lang / FX / currency / data-mode preferences stay in `rq2_*` cookies.

---

## Deploy to Cloudflare

```powershell
cd rebalance\cloudflare
npx wrangler r2 bucket create quant-rotation-data   # once
..\prep-data\sync-r2.ps1 -Upload -Bucket quant-rotation-data
npx wrangler deploy
```

> **Gated:** the upload/deploy commands above are production writes — run them only with explicit user approval in the current conversation. Default work stays local (`sync-r2.ps1` without `-Upload`, `--local` R2 seed, `wrangler dev`).

Optional private mode: set a `QUANT_PASS` (or `AUTH_SECRET`) secret; `/api/*` and static assets then require the `quant_auth` HMAC cookie.

---

## Data Notes

- `daily_bars` history starts `2021-01-01`; crypto 4H history spans ~4 years.
- `SHLD` lists from `2023-09-14` (ETF inception); the engine aligns on `core_alignment_symbols` and lets shorter histories join once warmup completes.
- `TLMMF-A` (and every `nav_source` fund) uses its official NAV; the engine's synthetic fixed-yield series (`fixed_yield_yr`) is unused since Phase 97.
- `sync-r2.ps1 -Upload` requires Wrangler authentication (`npx wrangler login`).

---

## Verification Gates (Before Any Commit)

Run from the **repo root**:

```powershell
cargo check --target wasm32-unknown-unknown --manifest-path rebalance/engine-wasm/Cargo.toml
node --check rebalance/cloudflare/src/index.js
cd rebalance; .\engine-wasm\build-wasm.ps1; cd ..
python rebalance\prep-data\scripts\verify-sqlite-to-wasm.py   # ends with ALL SQLITE -> WASM MARKET CHECKS PASSED!
python rebalance\prep-data\scripts\check-ui-i18n.py           # ends with ALL UI & I18N CHECKS PASSED
```

See [SPEC.md](./SPEC.md) for the authoritative specification and [CHANGELOG.md](./CHANGELOG.md) for full phase history.
