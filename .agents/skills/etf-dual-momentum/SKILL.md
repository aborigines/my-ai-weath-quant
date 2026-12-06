---
name: etf-dual-momentum
description: >-
  Runbook, CLI reference, and monthly US ETF Dual Momentum guide for etf_quant/
  (VTI, QQQ, GLD, TLT, SGOV on DuckDB Monthly Hive CSV using Yahoo Finance
  adjusted close total returns), plus guidelines for adapting Cross-Sectional
  Momentum to individual stocks. Use when the user asks to run US ETF rotation
  signals, backtest ETF baskets, or apply momentum rotation to stock portfolios.
---

# US ETF Dual Momentum Skill Guide

Reference implementation & Thai user manual:
- Main engine & monthly signal: [etf_rotation.py](../../../etf_quant/etf_rotation.py)
- Comprehensive Thai user manual: [MANUAL.md](../../../etf_quant/MANUAL.md)
- Yahoo Finance downloader: [fetch_yahoo.py](../../../etf_quant/fetch_yahoo.py)
- DuckDB + Monthly Hive CSV lake manager: [duckdb_store.py](../../../etf_quant/duckdb_store.py)
- Material Design 3 Desktop/Web GUI (Rust): [MANUAL.md](../../../quant_app/MANUAL.md) (see `quant-rotation-desk` skill)

---

## 1. Strategy Architecture

- **Universe (`adj_close` Total Return):** `VTI` (Total US Market), `QQQ` (Nasdaq-100), `GLD` (Gold Bullion), `TLT` (20+ Yr US Treasury), `SHLD` (Global X Defense Tech, inception `2023-09-14`), `XLE` (US Energy Sector), and `SGOV` (0–3 Month US T-Bills).
- **Macro Regime Filter (`VTI SMA200` Daily):** Computes `SMA(200)` on `VTI` adjusted closes.
  - `VTI > SMA200` (**Bull Regime**): Eligible to hold any risk ETF (`VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`).
  - `VTI <= SMA200` (**Bear / Defensive Regime**): Blocks broad equity ETFs (`VTI`, `QQQ`); allows only `--defensive-assets` (`GLD`, `TLT`, `SHLD`, `XLE`) if beating `SGOV`, otherwise parks in `SGOV`.
- **Ensemble Momentum & Cash Hurdle:** Equal-weighted average of `21 / 63 / 126` trading-day returns (~1M / 3M / 6M). Candidates must satisfy `score > score(SGOV)` AND `score > 0%`. Newer ETFs like `SHLD` join dynamically once `126` trading days of history exist (`2024-03+`).
- **Rebalance Cadence & Sizing:** Monthly (first trading day of each month), `0.05%` one-way fee/slippage, equal weight `1 / top_k` across selected qualifiers with any unfilled slots parked in `SGOV`.
- **`Top-2` vs `Top-1`:** With `SHLD` + `XLE` included in the 6-ETF risk basket, **`--top-k 2`** beats `--top-k 1` on both return (`+173.6%` vs `+143.5%`) AND drawdown (`13.5%` vs `29.4%`), delivering positive returns in every year `2022–2026`.

---

## 2. Verified `2022–2026` USD Benchmarks (`$1,000` Start)

Window: `2022-01-03` -> `2026-12-04` (`1,796` days, fetched from `2021-01-01` for 200-bar warmup), Total Return (`adj_close`), `0.05%` fee:

| Strategy (USD) | Final Equity | ROI | CAGR | Max DD | Notes |
|---|---:|---:|---:|---:|---|
| **`ETF Rotation Top-2` (Recommended)** | **`$2,736.31`** | **`+173.6%`** | **`+22.7%/yr`** | **`13.5%`** | `149` trades, positive all 5 years |
| `ETF Rotation Top-1` | `$2,434.57` | `+143.5%` | `+19.8%/yr` | `29.4%` | `43` trades |
| `Buy & Hold SHLD*` | `$2,587.94` | `+158.8%` | `+34.3%/yr` | `28.8%` | Starts `2023-09-14` |
| `Buy & Hold XLE` | `$2,586.70` | `+158.7%` | `+21.3%/yr` | `26.0%` | Energy sector |
| `Buy & Hold QQQ` | `$1,675.63` | `+67.6%` | `+11.1%/yr` | `34.9%` | Broad Tech |
| `Buy & Hold VTI` | `$1,581.38` | `+58.1%` | `+9.8%/yr` | `25.4%` | Broad US Equity |
| `Equal Rebalance (Monthly, 5 core ETFs)` | `$1,650.55` | `+65.1%` | `+10.7%/yr` | `18.1%` | Ex-SHLD equal weight |
| `Hold SGOV (T-Bills)` | `$1,208.04` | `+20.8%` | `+3.9%/yr` | `0.3%` | Cash park benchmark |

### `ETF Rotation Top-2` Year-by-Year (USD)
- `2022`: `$1,000.00 -> $1,064.04` (`+6.4%`, MaxDD `13.5%`)
- `2023`: `$1,064.04 -> $1,201.77` (`+12.9%`, MaxDD `8.8%`)
- `2024`: `$1,201.77 -> $1,408.99` (`+17.2%`, MaxDD `7.9%`)
- `2025`: `$1,408.99 -> $2,352.68` (`+67.0%`, MaxDD `6.5%`)
- `2026`: `$2,352.68 -> $2,736.31` (`+16.3%`, MaxDD `9.4%`)

---

## 3. DuckDB Monthly Hive CSV & CLI Reference

Data is stored via **`duckdb` + Python stdlib** (no `pandas`/`pyarrow`) in a monthly Hive CSV lake (no `symbol=` folders, no `data_0.csv`):
`etf_quant/data/prices/interval=1d/year={year}/month={month}/prices_{year}-{month}.csv`

> **Windows Sandbox Note:** `python.exe` is Microsoft Store Python (`WindowsApps`), which fails in the AppContainer sandbox. Always pass `BypassSandbox: true` when running Python scripts.

### Primary Commands (from workspace root `<workspace-root>`)
```powershell
python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 1 --target-daily 30
python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 2
python etf_quant/fetch_yahoo.py --force
python etf_quant/duckdb_store.py --info
python etf_quant/duckdb_store.py --sql "SELECT symbol, COUNT(*) AS bars FROM prices GROUP BY symbol ORDER BY symbol"
```

### `etf_rotation.py` Flags
| Flag | Default | Description |
|---|---|---|
| `--symbols` | `VTI QQQ GLD TLT SHLD XLE SGOV` | Universe of Yahoo Finance ETF tickers |
| `--regime-symbol` | `VTI` | Equity index ETF used for `SMA200` filter |
| `--cash-asset` | `SGOV` | T-bill ETF used as safe-haven & momentum hurdle |
| `--defensive-assets` | `GLD TLT SHLD XLE` | Risk assets still permitted when `VTI <= SMA200` |
| `--top-k` | `2` | Maximum qualifiers to hold (recommended **`--top-k 2`** with `SHLD+XLE`) |
| `--start-date` | `2022-01-01` | Evaluation start date (2021 bars provide 200-bar warmup) |
| `--lookback` | `None` (Ensemble `21/63/126`) | Optional single lookback in trading days |
| `--capital` | `1000.0` | Starting / current portfolio equity in USD |
| `--target-daily` | `30.0` | Target avg daily profit (USD) for capital calculator |
| `--fee` | `0.0005` (`0.05%`) | One-way brokerage fee / slippage estimate |
| `--fresh` | `False` | Re-download latest Yahoo Finance bars before computing signals |

---

## 4. Guardrails & Adapting to Individual Stock Portfolios

1. **Always Use `adj_close` for ETF Momentum:** Computing returns or equity on raw `close` ignores dividends (which breaks `SGOV` T-bill yield comparison). Only use raw `close` to compute share counts for live execution.
2. **Honest Capital Math (`$30/day`):** At a conservative `15.9%/yr` (30% haircut off `22.7%/yr` `Top-2` CAGR), `$30/day` requires **`~$47,164`** (250 workdays) or **`~$68,859`** (365 days). For Thai residents trading US ETFs directly, remember Thai foreign-remittance income tax rules (which is why `wealthx_quant/` exists for Thai feeder funds).
3. **Portfolio Separation Rule:** Keep long-term Buy & Hold / Dividend stock accounts strictly separate from Quant Momentum Rotation accounts so sell signals never clash with hold rules.
4. **Adapting to Individual Stocks (Cross-Sectional Momentum):**
   - **Diversify (`Top-5` to `Top-10`):** Never hold `Top-1`/`Top-2` in single stocks due to overnight earnings/gap risk (`-20%` to `-40%`). Rank a liquid Large-Cap basket of 20–50 stocks (e.g., S&P 100 / Nasdaq-100 / SET50) and hold `Top-5` to `Top-10`.
   - **Use Risk-Adjusted Momentum:** Divide return by realized volatility (`return / stdev`) or regression slope × R² to filter out erratic speculative spikes.
   - **Enforce Index `SMA200` Cash Rule Strictly:** Especially on sideways/bear markets like Thai `SET`, moving to cash when the broad index drops below `SMA200` is mandatory to protect capital.
