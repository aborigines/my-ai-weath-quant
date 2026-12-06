# My AI Wealth Quant Suite

A cross-asset **Dual Momentum Rotation** toolkit featuring a single-binary **Rust Desktop/Web App (`quant_app`)**, **WebAssembly (`quant_wasm.wasm`) + SQLite WASM** for **Cloudflare Pages + R2**, and **Python DuckDB CLIs** backed by Monthly Hive CSV storage (zero `pandas` or `pyarrow` dependencies required).

---

## Project Structure

| Directory / File | Description | Manual |
|---|---|---|
| `quant_app/` | Cross-platform Rust app (Windows & Linux) with Material Design 3 UI, `USD`/`THB` switcher (30-day cookie), and WebAssembly + Cloudflare R2 (`quant.sqlite`) stack | [quant_app/MANUAL.md](quant_app/MANUAL.md) |
| `crypto_quant/` | 6-coin Crypto Spot Momentum Rotation (`BTC`, `ETH`, `SOL`, `BNB`, `XRP`, `PAXG`) on Binance 4H candles + Cross Margin `1.5x` mode | [crypto_quant/MANUAL.md](crypto_quant/MANUAL.md) |
| `wealthx_quant/` | Thai mutual fund WealthX strategy (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE`, `SCBSEMI(A)`, cash park `TLUSGOV`/`TLMMF-A`) modeled in actual THB with real fund fees and `THB=X` FX | [wealthx_quant/MANUAL.md](wealthx_quant/MANUAL.md) |
| `etf_quant/` | US ETF Dual Momentum (`VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV`) using Total Return (`adj_close`) | [etf_quant/MANUAL.md](etf_quant/MANUAL.md) |
| `.agents/skills/` | Agent Skills for all 4 modules | — |
| `GEMINI.md` | Thai financial terminology rules | — |

---

## Quickstart

### 1. Run the Rust Desktop/Web App (`quant_app`)
```powershell
# Windows
cd quant_app
.\run_windows.ps1
```
```bash
# Linux Desktop / VPS
cd quant_app
./run_linux.sh
```

### 2. Private Deploy on Cloudflare Pages + R2 (`quant.sqlite` + SQLite WASM + Rust WASM)
```powershell
cd quant_app

# 1) Build Rust WebAssembly (quant_wasm.wasm)
.\build_wasm.ps1

# 2) Create R2 bucket (one-time setup), then seed/sync + upload quant.sqlite
npx wrangler r2 bucket create quant-rotation-data
.\sync_r2.ps1 -Seed -Upload -Bucket quant-rotation-data

# 3) Deploy to Cloudflare Pages
cd cloudflare
npx wrangler pages deploy public
```
*(Lock down private access with **Cloudflare Zero Trust Access** or set a password secret via `QUANT_PASSWORD` in `quant_app/cloudflare/functions/_middleware.js`.)*

### 3. Run via Python CLI (requires `duckdb`: `python -m pip install duckdb`)
```powershell
python crypto_quant/rotation_signal.py --fresh --capital 1000
python wealthx_quant/wealthx_signal.py --fresh --capital 35000 --cash-fund TLUSGOV
python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 2
```

---

## License
Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE).
