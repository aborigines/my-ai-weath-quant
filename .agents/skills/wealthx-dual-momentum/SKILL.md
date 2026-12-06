---
name: wealthx-dual-momentum
description: >-
  Runbook, CLI reference, and monthly WealthX mutual fund switching guide for
  wealthx_quant/ (Talis TL Series -X & RMF + ONE-GOLD-X-UH on DuckDB Monthly
  Hive CSV with real THB Unhedged FX and Thai fund fees). Use when the user
  asks to generate monthly WealthX signals, evaluate Thai feeder funds (TL*,
  ONE-GOLD-X-UH), backtest THB returns, or update wealthx_quant/.
---

# WealthX `TL` Dual Momentum Skill Guide

Reference implementation & Thai user manual:
- Main THB engine & monthly signal: [wealthx_signal.py](../../../wealthx_quant/wealthx_signal.py)
- Comprehensive Thai user manual: [MANUAL.md](../../../wealthx_quant/MANUAL.md)
- Yahoo Finance downloader (Master ETFs + `THB=X`): [fetch_wealthx_data.py](../../../wealthx_quant/fetch_wealthx_data.py)
- DuckDB + Monthly Hive CSV lake manager: [duckdb_store.py](../../../wealthx_quant/duckdb_store.py)
- Material Design 3 Desktop/Web GUI (Rust): [MANUAL.md](../../../quant_app/MANUAL.md) (see `quant-rotation-desk` skill)

---

## 1. Strategy Architecture & WealthX Fund Mapping

| WealthX Code | RMF Code (`--rmf`) | Master / Proxy | Role | Modeled Fees |
|---|---|---|---|---|
| `TLUS500-UH-X` | `TLUS500RMF` | `IVV` (S&P 500, Unhedged) | Core US Equity & `SMA200` Filter | `0.10%` buy / `0.30%` sell / `0.10%/yr` mgmt |
| `TLUSNDQ-UH-X` | `TLUSNDQRMF` | `QQQM` (Nasdaq-100, Unhedged) | US Tech Growth | `0.10%` buy / `0.30%` sell / `0.10%/yr` mgmt |
| `TLWORLD-X` | `TLWORLDRMF` | `VT` (Total World, Unhedged) | Global Equity | `0.10%` buy / `0.30%` sell / `0.10%/yr` mgmt |
| `ONE-GOLD-X-UH` | `ONE-GOLD-X-UH` | `GLDM` (SPDR Gold MiniShares, บลจ.วรรณ) | Physical Gold Defensive | `0.10%` buy / `0.30%` sell / `0.10%/yr` mgmt |
| `TLDEFENSE` | `TLDEFENSERMF` | `SHLD` (Global X Defense Tech, บลจ.ทาลิส, UH) | Wartime Defense (`2023-09+`) | `0.50%` buy / `0.00%` sell / `0.50%/yr` mgmt |
| `SCBSEMI(A)` | `SCBSEMI(RMF)` | `SMH` (VanEck Semiconductor, บลจ.ไทยพาณิชย์) | Semiconductors / AI Chips | `1.07%` buy / `0.00%` sell / `1.16%/yr` mgmt |
| `TLUSGOV` | `TLUSGOV` | `SGOV` (iShares 0-3M Treasury, บลจ.ทาลิส, UH) | USD T-Bill Cash Park | `0.00%` buy / `0.00%` sell / `0.15%/yr` mgmt |
| `TLMMF-A` | `TLMMRMF` | Thai MMF (`1.8%/yr` THB) | THB Bear-Market Cash Park | `0.00%` buy / `0.00%` sell |
| *(Hurdle / FX)* | — | `SGOV` / `THB=X` | Absolute Hurdle & Unhedged FX | — |

- **Signal Logic (USD Total Return):** Uses `adj_close` of the USD Master ETFs to avoid Thai FX noise distorting trend signals:
  - Ensemble Momentum (`21 / 63 / 126` trading days = ~1M/3M/6M).
  - Qualifiers must satisfy `score > score(SGOV)` and `score > 0%`.
  - Macro Regime (`IVV > SMA200`): Bull allows all 6 risk funds (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE`, `SCBSEMI(A)`, `Top-1` default); Bear (`IVV <= SMA200`) permits only defensive assets (`ONE-GOLD-X-UH`, `TLDEFENSE`) if beating `SGOV`, otherwise parks in `--cash-fund` (`TLUSGOV` or `TLMMF-A`).
- **Portfolio Simulation (Real THB Unhedged):** Converts Master USD total returns using forward-filled `THB=X` minus tiered annual fund fee drag (`0.10%/yr` for `-X`, `0.50%/yr` for `TLDEFENSE`, `1.16%/yr` for `SCBSEMI(A)`, `0.15%/yr` for `TLUSGOV`; `TLMMF-A` compounds at `1.8%/yr` THB). Charges tiered transaction fees (`0.10%` buy / `0.30%` sell on `-X` & `ONE-GOLD-X-UH`, `0.50%` buy / `0%` sell on `TLDEFENSE`, `1.07%` buy / `0%` sell on `SCBSEMI(A)`, and `0%` on `TLUSGOV`/`TLMMF-A`). Capital gains on Thai mutual funds are `0%` personal income tax exempt.

---

## 2. Verified `2022–2026` THB Benchmarks (`35,000` THB Start)

Window: `2022-01-03` -> `2026-12-04` (`1,796` days), Monthly rebalance, net of all fees in real THB:

| Strategy (THB) | Final Equity | ROI | CAGR | Max DD | Notes |
|---|---:|---:|---:|---:|---|
| **`WealthX Top-1` (`SCBSEMI(A)` + `TLUSGOV`)** | **`88,003.76 บ.`** | **`+151.4%`** | **`+20.6%/yr`** | `25.2%` | `35` trades, `5,088 บ.` fees |
| `WealthX Top-1` (`SCBSEMI(A)` + `TLMMF-A`) | `87,470.41 บ.` | `+149.9%` | `+20.5%/yr` | `25.5%` | `35` trades, `5,072 บ.` fees |
| `Hold SCBSEMI(A) (SMH)` | `95,613.24 บ.` | `+173.2%` | `+22.7%/yr` | `39.7%` | Semiconductor buy & hold |
| `Hold TLDEFENSE (SHLD*)` | `83,850.10 บ.` | `+139.6%` | `+31.1%/yr` | `24.5%` | Starts `2023-09-14` |
| `Hold ONE-GOLD-X-UH (GLDM)` | `74,309.79 บ.` | `+112.3%` | `+16.5%/yr` | `28.8%` | 100% physical bullion |
| `Hold TLUSNDQ-UH-X (QQQM)` | `59,758.68 บ.` | `+70.7%` | `+11.5%/yr` | `32.9%` | Tech buy & hold |
| `Hold TLUS500-UH-X (IVV)` | `57,876.15 บ.` | `+65.4%` | `+10.8%/yr` | `19.0%` | S&P 500 buy & hold |
| `Hold TLWORLD-X (VT)` | `54,378.46 บ.` | `+55.4%` | `+9.4%/yr` | `18.1%` | World equity buy & hold |
| `Hold TLUSGOV (SGOV UH)` | `42,883.16 บ.` | `+22.5%` | `+4.2%/yr` | `13.8%` | Unhedged USD cash park |
| `Hold TLMMF-A (1.8%/yr)` | `38,208.96 บ.` | `+9.2%` | `+1.8%/yr` | `0.0%` | THB Money Market |

### `WealthX Top-1` (`SCBSEMI(A)` + `TLUSGOV`) Year-by-Year (THB)
- `2022`: `35,000.00 -> 27,020.63 บ.` (`-22.8%`, MaxDD `24.9%`)
- `2023`: `27,020.63 -> 37,736.71 บ.` (`+39.7%`, MaxDD `9.5%`)
- `2024`: `37,736.71 -> 51,891.08 บ.` (`+37.5%`, MaxDD `23.3%`)
- `2025`: `51,891.08 -> 86,096.25 บ.` (`+65.9%`, MaxDD `11.6%`)
- `2026`: `86,096.25 -> 88,003.76 บ.` (`+2.2%`, MaxDD `23.5%`)

### Screened-Out Funds (Do Not Add to Rotation Basket)
- **`TLUSHD-UH` (`SCHD`):** Non-`-X` share class carries **`1.00%` front-end fee + `~1.48%/yr` TER** (`51,854 บ.` vs `56,194 บ.` raw `SCHD` over 2022–2026). Only suitable as a separate long-term hold if already owned.
- **`TLUSHG-UH-X` (`SCHG`):** Higher fee tier (`~0.79%`) and underperformed `TLUSNDQ-UH-X` (`57,261 บ.` / `+63.6%` vs `59,759 บ.` / `+70.7%` even at equal modeled fees) while duplicating mega-cap tech holdings.
- **`KT-OIL` (`DBO`):** Crude oil futures volatility doubled portfolio MaxDD to `34.6%` and reduced net return.

---

## 3. DuckDB Monthly Hive CSV & CLI Reference

All data is stored via **`duckdb` + Python stdlib** (no `pandas`/`pyarrow`) in a monthly Hive CSV lake (all symbols per month, zero `symbol=` folders, zero `data_0.csv`):
`wealthx_quant/data/prices/interval=1d/year={year}/month={month}/prices_{year}-{month}.csv`

> **Windows Sandbox Note:** `python.exe` is Microsoft Store Python (`WindowsApps`), which fails in the AppContainer sandbox. Always pass `BypassSandbox: true` when running Python scripts.

### Primary Commands (from workspace root `<workspace-root>`)
```powershell
python wealthx_quant/wealthx_signal.py --fresh --capital 35000 --target-daily 1000
python wealthx_quant/wealthx_signal.py --fresh --capital 100000 --rmf
python wealthx_quant/wealthx_signal.py --fresh --capital 2100000 --buy-fee 0
python wealthx_quant/duckdb_store.py --info
python wealthx_quant/duckdb_store.py --sql "SELECT symbol, COUNT(*) AS bars FROM prices GROUP BY symbol ORDER BY symbol"
```

### `wealthx_signal.py` Flags
| Flag | Default | Description |
|---|---|---|
| `--capital` | `35000.0` | Initial / current portfolio value in THB |
| `--target-daily` | `1000.0` | Target avg daily profit (THB) for capital requirement calculator |
| `--top-k` | `1` | Number of qualifying WealthX funds to hold (`1` recommended for fee efficiency) |
| `--cash-fund` | `TLUSGOV` | Defensive cash park (`TLUSGOV` USD T-Bill UH or `TLMMF-A` THB MMF) |
| `--start-date` | `2022-01-01` | Evaluation start date (`YYYY-MM-DD`; 2021 data used for warmup) |
| `--lookback` | `None` (Ensemble `21/63/126`) | Optional single lookback trading days |
| `--buy-fee` | `0.001` (`0.10%`) | Front-end / switch-in fee on `TL...-X` & `ONE-GOLD-X-UH` |
| `--sell-fee` | `0.003` (`0.30%`) | Back-end / switch-out fee on `TL...-X` & `ONE-GOLD-X-UH` |
| `--mgmt-fee-yr` | `0.001` (`0.10%/yr`) | Annual Thai feeder management fee drag |
| `--mmf-yield-yr` | `0.018` (`1.8%/yr`) | Annual `TLMMF-A` money market yield in THB |
| `--rmf` | `False` | Display RMF codes (`TLUS500RMF`, `TLUSNDQRMF`, `TLWORLDRMF`, `TLMMRMF`) |
| `--fresh` | `False` | Re-download latest Yahoo Finance bars before computing signals |

---

## 4. Operational Guardrails

1. **Always Use `Top-1` for Thai Mutual Funds:** Minimizes `0.10%` buy / `0.30%` sell drag (`33` trades over 5 years) and beat `Top-2` (`+119.7%` vs `+82.7%`).
2. **Submit Before `15:30` TH Cut-off & Account for `T+3/T+4` Settlement:** Within Talis (`TL*` ↔ `TLMMF-A`), use in-app **Switch** once monthly. Moving between Talis (`TL*`) and One Asset (`ONE-GOLD-X-UH`) requires **Redeem -> Buy**.
3. **Separate Core Long-Term Holdings from Quant Rotation:** Never mix long-term Buy & Hold / Dividend funds (`TLUSHD-UH`, individual stocks) into the Quant Rotation allocation so sell triggers (`IVV <= SMA200`) are executed cleanly without conflict.
4. **Honest Capital Math (`1,000 THB/day`):** Using a `30%` safety haircut (`14.4%/yr` vs historical `20.6%/yr` with `SCBSEMI(A)` + `TLUSGOV`), averaging `1,000 THB/day` requires **`~1,732,000 THB`** (250 workdays) or **`~2,528,000 THB`** (365 days).
