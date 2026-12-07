# Rebalance Quant (v2)

Data-driven multi-market **Rebalance Dashboard with Quant**: generates rebalance
recommendations, momentum signals, target allocations, and fee-adjusted simulations
for Thai funds, US ETFs, and crypto — **dashboard only (manual execution)**, 100% spot.

The legacy Python DuckDB CLI (`wealthx_quant/`) is not part of v2.

## Architecture

| Layer | Path | Notes |
|---|---|---|
| Config (single source of truth) | `config/markets.json` | Markets, assets, cash options, fees, FX, presets. Adding a market = entry here + i18n keys + data sync. |
| Data pipeline | `prep-data/` | `scripts/sync-sqlite.py` (stdlib only) builds a deduplicated `quant.sqlite` (`schema_version = 2`, no `lake` column). `sync-r2.ps1` / `.sh` wrap the build and optional R2 upload. |
| Rust WASM engine | `engine-wasm/` | Unified config-driven `engine-daily.rs` (TH fund + US ETF) and spot-only `engine-crypto.rs` (4H, no leverage/liquidation). Raw-buffer ABI: `runDaily` / `runCrypto`. |
| Worker | `cloudflare/` | dependency-free JavaScript (`src/index.js`): `/api/db` (R2 stream + ETag), `/api/live?market=<id>` (config-driven Binance/Yahoo quotes), optional HMAC cookie auth, static assets. |
| Frontend | `cloudflare/public/` | Vanilla ESM modules (`js/`), Tailwind v4 + DaisyUI v5, EN/TH i18n (1:1 keys). One unified `Rebalance` workspace covering all `daily_markets[]` + `crypto_markets[]`, plus `SQLite Search`. No RMF/alt-code mode. Offline-first (IndexedDB-cached DB), Online live overlay on demand. |

Currency symbols are stored once: shared tickers (`SGOV`, `SHLD`, `XLE`, `THB=X`, …)
live in a single `daily_bars` table and are reused by every market.

## Quickstart (Windows)

```powershell
cd rebalance

# 1. Build + seed the local SQLite lake (Yahoo daily + Binance 4H)
.\prep-data\sync-r2.ps1            # add -Fresh to re-download, -NoNet for cache-only

# 2. Build the WASM engine -> cloudflare/public/quant-wasm.wasm
.\engine-wasm\build-wasm.ps1

# 3. Verify everything (Node.js required for the WASM step)
python .\prep-data\scripts\verify-sqlite-to-wasm.py
python .\prep-data\scripts\check-ui-i18n.py

# 4. Local worker dev (first time: seed local R2 with the built DB)
cd cloudflare
npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local
npx wrangler dev
```

Notes:

- The dashboard boots in **Offline** mode from the IndexedDB-cached `quant.sqlite`;
  switch to **Online** to overlay Binance/Yahoo quotes via `/api/live`.
- `verify-sqlite-to-wasm.py` covers every market in `markets.json` in both
  Calendar and Signal modes. It prints a clear `BLOCKED` message (and still runs
  the SQLite structural checks) when Node.js is not on PATH.
- On Windows, `node` may only exist via fnm
  (`%APPDATA%\fnm\node-versions\*\installation\node.exe`); prepend it to `PATH`
  or use `check-ui-i18n.py`'s built-in fnm detection.
- Localhost dev auto-reloads when `index.html`, `js/*.js`, `i18n/*.json`,
  `config/markets.json`, or `quant-wasm.wasm` change.

## Deploy

```powershell
cd rebalance\cloudflare
npx wrangler r2 bucket create quant-rotation-data   # once
..\prep-data\sync-r2.ps1 -Upload -Bucket quant-rotation-data
npx wrangler deploy
```

Optional private mode: set a `QUANT_PASS` (or `AUTH_SECRET`) secret; `/api/*`
and static assets then require the `quant_auth` HMAC cookie.

## Data notes

- `daily_bars` history starts 2021-01-01; crypto 4H history spans ~4 years.
- `SHLD` only lists from 2023-09-14 (ETF inception); the engine warmup/alignment
  tolerates short histories.
- `sync-r2.ps1 -Upload` needs `wrangler` authenticated (`npx wrangler login`).

## Verification gates (before any commit)

```powershell
cd rebalance\engine-wasm
cargo check --target wasm32-unknown-unknown
cargo test
node --check ..\cloudflare\src\index.js
cd ..
.\engine-wasm\build-wasm.ps1
python .\prep-data\scripts\verify-sqlite-to-wasm.py   # ends with ALL SQLITE -> WASM MARKET CHECKS PASSED!
python .\prep-data\scripts\check-ui-i18n.py           # ends with ALL UI & I18N CHECKS PASSED
```

See [SPEC.md](./SPEC.md) for the authoritative specification and [CHANGELOG.md](./CHANGELOG.md) for full phase history.
