# My AI Wealth Quant Suite

A cross-asset **Dual Momentum Rotation** suite featuring the **Rebalance Dashboard (`quant_app/`)** powered by **Cloudflare Workers (`workers-rs`) + R2 (`quant.sqlite`) + Rust WebAssembly (`quant_wasm.wasm`) + SQLite WASM (`sql.js`)**, alongside standalone **Python DuckDB CLIs** backed by Monthly Hive CSV storage (zero `pandas` or `pyarrow` dependencies required).

---

## Project Structure

| Directory / File | Description | Docs |
|---|---|---|
| `quant_app/` | Client-side **Rebalance Dashboard** (`Dashboard Only / Manual Execution`): 3-module layout (`engine-wasm/`, `prep-data/`, `cloudflare/` `workers-rs` + Tailwind CSS v4 + DaisyUI v5 + EN/TH i18n, **Offline-First** default + `/api/live` **Online** mode, **Signal-Driven** & **Calendar** modes). Covers Crypto 4H, 9 Thai Funds (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE`, `SCBSEMI(A)`, `TLUSHD`, `TUSTREASURY`, `KT-ENERGY`, cash `TLUSGOV`/`TLMMF-A`), and US ETFs | [README](quant_app/README.md) · [SPEC](quant_app/SPEC.md) · [MANUAL](quant_app/MANUAL.md) |
| `crypto_quant/` | 6-coin Crypto Spot Momentum Rotation (`BTC`, `ETH`, `SOL`, `BNB`, `XRP`, `PAXG`) on Binance 4H candles + Cross Margin `1.5x` mode (Python/DuckDB CLI) | [crypto_quant/MANUAL.md](crypto_quant/MANUAL.md) |
| `wealthx_quant/` | Thai mutual fund WealthX CLI (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE`, `SCBSEMI(A)`, cash park `TLUSGOV`/`TLMMF-A`) modeled in THB with real fund fees and `THB=X` FX | [wealthx_quant/MANUAL.md](wealthx_quant/MANUAL.md) |
| `etf_quant/` | US ETF Dual Momentum CLI (`VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV`) using Total Return (`adj_close`) | [etf_quant/MANUAL.md](etf_quant/MANUAL.md) |
| `.agents/skills/` | Agent Skills across modules | — |
| `AGENTS.md` | Repository map, build/verify commands, and project gotchas | [AGENTS.md](AGENTS.md) |
| `GEMINI.md` | Thai financial terminology rules | [GEMINI.md](GEMINI.md) |

---

## Quickstart

### 1. Build, Sync & Run the Rebalance Dashboard (`quant_app/`)
```powershell
cd quant_app

# 1) Build Rust WebAssembly engine -> cloudflare/public/quant_wasm.wasm
.\engine-wasm\build_wasm.ps1

# 2) Sync market data into prep-data/data/quant.sqlite (add -Upload -Bucket quant-rotation-data to push R2)
.\prep-data\sync_r2.ps1 -Seed

# 3) Verify SQLite -> WASM parity (Calendar & Signal modes)
python .\prep-data\scripts\verify_sqlite_to_wasm.py
```

```powershell
cd quant_app\cloudflare

# Seed local R2 emulator (first-time local dev)
npx wrangler r2 object put quant-rotation-data/quant.sqlite --file ..\prep-data\data\quant.sqlite --local

# Run locally (auto-reloads Rust Worker src/ and localhost HTML/i18n/WASM)
npx wrangler dev

# Deploy worker + static assets to Cloudflare
npx wrangler deploy
```
*(Lock down private access with **Cloudflare Zero Trust Access** or set a password secret via `QUANT_PASS` / `AUTH_SECRET` for the `workers-rs` HMAC cookie gate in `quant_app/cloudflare/src/lib.rs`.)*

### 2. Run via Python CLI (requires `duckdb`: `python -m pip install duckdb`)
```powershell
python crypto_quant/rotation_signal.py --fresh --capital 1000
python wealthx_quant/wealthx_signal.py --fresh --capital 35000 --cash-fund TLUSGOV
python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 2
```

---

## License
Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE).
