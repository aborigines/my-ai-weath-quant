# Wealth Rebalance (`rebalance/`)

> Part of **`wealth-rebalance-dashboard`** — a spec-driven, AI-coded multi-market **Dual Momentum Rebalance Dashboard** for Thai mutual funds, US ETFs, and crypto (**Dashboard Only / Manual Execution**, 100% Spot-Only).

For the compact technical specification and hard invariants, see [SPEC.md](./SPEC.md). For full phase history, see [CHANGELOG.md](./CHANGELOG.md).

---

## Architecture

| Layer | Path | Notes |
|---|---|---|
| **Config (Single Source of Truth)** | `config/markets.json` (+ mirror `cloudflare/public/config/markets.json`) | Markets, assets, fees, FX, regime & lookbacks. Adding a market = edit config + i18n keys + sync data. |
| **Data Pipeline** | `prep-data/` | `scripts/sync-sqlite.py` (Python stdlib only) builds deduplicated `quant.sqlite` (`schema_version = 2`, shared tickers stored once) from Yahoo daily bars, **official fund NAV** (Talis, ONEAM, SCBAM, KTAM — `nav_source`/`nav_code`, Phases 97–98) and Binance 4h klines. `sync-data.{ps1,sh}` wraps sync + signal-snapshot computation (`compute-signals.py`, same WASM parity path) and copies both into `cloudflare/public/data/` so the static site can serve them. |
| **Rust WASM Engine** | `engine-wasm/` | Crate `rebalance-quant-wasm`: unified config-driven `engine-daily.rs` (TH Fund + US ETF) and spot-only `engine-crypto.rs` (4H). Raw-buffer ABI: `runDaily` / `runCrypto`. |
| **Frontend SPA** | `cloudflare/public/` | Vanilla ESM (`js/*.js`), Tailwind v4 + DaisyUI v5, Apache ECharts (SRI-pinned, token-themed), Flowbite outline SVG icons, 1:1 EN/TH i18n. Unified `Rebalance` workspace + `SQLite Search`, Offline-First: `data/quant.sqlite` is a static file, cached in IndexedDB (no server, no API). Feature pack: drawdown & risk KPIs in a collapsible analysis group, browser-built Excel (xlsx) export, native share / copy-link button, per-month DCA plan, signal-change banner (local baseline + the static `data/signals/latest.json` snapshot), parameter sweep heatmap, saved scenario compare. |

---

## Quickstart (Windows PowerShell)

```powershell
cd rebalance

# 1. Build quant.sqlite + signal snapshots and publish them into cloudflare/public/data/
.\prep-data\sync-data.ps1          # add -Fresh to re-download, -NoNet for cache-only

# 2. Build the Rust WASM engine -> cloudflare/public/quant-wasm.wasm
.\engine-wasm\build-wasm.ps1

# 3. Run parity & UI/i18n gates (Node.js required for WASM & JS syntax checks)
python .\prep-data\scripts\verify-sqlite-to-wasm.py
python .\prep-data\scripts\check-ui-i18n.py

# 4. Serve the static site (no worker, no API) at http://127.0.0.1:8787/
python -m http.server 8787 --directory cloudflare\public

# 5. Build the deployable folder (adds .nojekyll)
python .\prep-data\scripts\build-static.py
```

Notes:
- The app boots from `data/quant.sqlite` (a static file) and caches it in IndexedDB; **Refresh data** re-downloads it with a cache-busting query. There is no live-quote mode any more (Phase 102).
- `verify-sqlite-to-wasm.py` verifies every market in `config/markets.json` in both **Calendar** and **Signal** modes.
- On Windows, if `node` is installed via fnm (`%APPDATA%\fnm\node-versions\*\installation\node.exe`), `check-ui-i18n.py` detects it automatically.
- `sync-data` also recomputes signal snapshots (`data/signals/`) on every run, so it needs Node on PATH just like the parity gate; the SPA reads `data/signals/latest.json` (a 404 simply disables the server banner).
- TL fund rows are the **official NAV** (Phases 97–98: Talis JSP, KTAM inline table, SCBAM `NAVINC_*.json`, ONEAM API) — pure NAV, no proxy splice — so a fund only enters the momentum ranking once it has ~126 NAV days of history; earlier backtest dates simply rank the funds that have data. `KT-ENERGY` (KTAM, 2011→) and `SCBSEMI(A)` (SCBAM, 2021→) have full history; `ONE-GOLD-X-UH` (ONEAM) only has a rolling ~4-month window, so it becomes scoreable around Feb 2027; `TUSTREASURY` (TISCO, no public history feed) keeps its `GOVT` proxy. Scores are computed on the raw fetched series, so the official-NAV funds are ranked on THB NAV returns while the proxies (and the `SGOV` hurdle) are ranked on USD returns — see the Phase 97/98 caveat in [CHANGELOG](CHANGELOG.md).
- Localhost dev auto-reloads when `index.html`, `js/*.js`, `i18n/*.json`, `config/markets.json`, or `quant-wasm.wasm` change.
- Feature state is browser-local (`localStorage`): simulation settings `rq_sim_v3` (per-market setup + active market; Phase 100.0 moved them off the `rq_v2_sim` cookie, which is migrated once then deleted), signal baseline `rq_signal_<marketId>`, seen server-snapshot ts `rq_signal_srv_<marketId>`, scenarios `rq_scenarios_<marketId>`; setups share via `#s=` URL hash — the address bar always mirrors the active setup (settings + display currency), so copying it shares the exact view. Phase 100.2 removed the holdings-units feature, so any leftover `rq_holdings_<marketId>` keys are never read. Theme / lang / FX / currency preferences stay in `rq2_*` cookies.

---

## Deploy (static site)

Phase 102 removed the worker: the app is a plain folder of files.

```powershell
cd rebalance
python .\prep-data\scripts\build-static.py     # -> rebalance\dist (public/ + .nojekyll)
```

* **GitHub Pages** — push to `main`; `.github/workflows/pages.yml` builds and deploys `dist/` (enable *Settings → Pages → Source: GitHub Actions* once).
* **Cloudflare Pages** — create a project from the repo with build command `python rebalance/prep-data/scripts/build-static.py` and output directory `rebalance/dist` (or run `npx wrangler pages deploy rebalance/dist`).
* **Anything else** — upload `dist/` to any static host; all paths are relative, so sub-paths work.

> **Gated:** enabling Pages or running a deploy publishes the dashboard publicly — do it only with explicit approval in the current conversation.

---

## Data Notes

- `daily_bars` history starts `2021-01-01`; crypto 4H history spans ~4 years.
- `SHLD` lists from `2023-09-14` (ETF inception); the engine aligns on `core_alignment_symbols` and lets shorter histories join once warmup completes.
- `TLMMF-A` (and every `nav_source` fund) uses its official NAV; the engine's synthetic fixed-yield series (`fixed_yield_yr`) is unused since Phase 97.

---

## Verification Gates (Before Any Commit)

Run from the **repo root**:

```powershell
cargo check --target wasm32-unknown-unknown --manifest-path rebalance/engine-wasm/Cargo.toml
cd rebalance; .\engine-wasm\build-wasm.ps1; cd ..
python rebalance\prep-data\scripts\verify-sqlite-to-wasm.py   # ends with ALL SQLITE -> WASM MARKET CHECKS PASSED!
python rebalance\prep-data\scripts\check-ui-i18n.py           # ends with ALL UI & I18N CHECKS PASSED (also node --check on every module)
python rebalance\prep-data\scripts\build-static.py            # STATIC SITE READY
```

See [SPEC.md](./SPEC.md) for the authoritative specification and [CHANGELOG.md](./CHANGELOG.md) for full phase history.
