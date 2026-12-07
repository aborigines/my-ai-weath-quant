# My AI Wealth Quant Suite

A cross-asset **Dual Momentum Rotation** suite featuring the **Rebalance Dashboard (`rebalance/`)** powered by **Cloudflare Workers (JavaScript) + R2 (`quant.sqlite`) + Rust WebAssembly (`quant-wasm.wasm`) + SQLite WASM (`sql.js`)**, alongside standalone **Python DuckDB CLIs** backed by Monthly Hive CSV storage (zero `pandas` or `pyarrow` dependencies required).

---

## Project Structure

| Directory / File | Description | Docs |
|---|---|---|
| `rebalance/` | Client-side **Rebalance Dashboard v2** (`Dashboard Only / Manual Execution`): config-driven `config/markets.json` + 3-module layout (`engine-wasm/`, `prep-data/`, `cloudflare/` dependency-free JS worker + Tailwind CSS v4 + DaisyUI v5 + EN/TH i18n, **Offline-First** default + `/api/live` **Online** mode, **Signal-Driven** & **Calendar** modes). Covers Crypto 4H, Thai Funds (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE`, `SCBSEMI(A)`, `TLUSHD-UH`, `TUSTREASURY`, `KT-ENERGY`, `TLUSGOV`, `TLMMF-A`), and US ETFs | [README](rebalance/README.md) · [SPEC](rebalance/SPEC.md) |
| `wealthx_quant/` | Thai mutual fund WealthX CLI (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE`, `SCBSEMI(A)`, cash park `TLUSGOV`/`TLMMF-A`) modeled in THB with real fund fees and `THB=X` FX | [wealthx_quant/MANUAL.md](wealthx_quant/MANUAL.md) |
| `.agents/skills/` | Agent Skills across modules | — |
| `AGENTS.md` | Repository map, build/verify commands, and project gotchas | [AGENTS.md](AGENTS.md) |
| `GEMINI.md` | Thai financial terminology rules | [GEMINI.md](GEMINI.md) |

---

## Quickstart

### 1. Build, Sync & Run the Rebalance Dashboard (`rebalance/`)
```powershell
cd rebalance

# 1) Build + seed the local SQLite lake (Yahoo daily + Binance 4H)
.\prep-data\sync-r2.ps1            # add -Fresh to re-download, -NoNet for cache-only

# 2) Build the WASM engine -> cloudflare/public/quant-wasm.wasm
.\engine-wasm\build-wasm.ps1

# 3) Verify everything (Node.js required for the WASM step)
python .\prep-data\scripts\verify-sqlite-to-wasm.py
python .\prep-data\scripts\check-ui-i18n.py

# 4) Local worker dev (first time: seed local R2 with the built DB)
cd cloudflare
npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local
npx wrangler dev

# Deploy worker + static assets to Cloudflare
npx wrangler deploy
```
*(Optional private mode: set a `QUANT_PASS` / `AUTH_SECRET` secret — `/api/*` and static assets then require the `quant_auth` HMAC cookie in `rebalance/cloudflare/src/index.js`.)*

### 2. Run via Python CLI (requires `duckdb`: `python -m pip install duckdb`)
```powershell
python wealthx_quant/wealthx_signal.py --fresh --capital 35000 --cash-fund TLUSGOV
```

---

## License
Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE).
