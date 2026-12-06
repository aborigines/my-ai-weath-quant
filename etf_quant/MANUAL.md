# US ETF Dual Momentum Manual (`etf_quant`)

User manual for the **US ETF Monthly Dual Momentum Rotation** portfolio system (`VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV`), powered by dividend-adjusted **Total Return (`adj_close`)** data from Yahoo Finance stored in **DuckDB + Monthly Hive CSV** (`2021–2026`) and backtested across **`2022–2026`**.

---

## 1. System Overview & 5-Year Backtest (`2022–2026`)

### How It Works
1. **7-ETF Universe (`adj_close` Total Return + Crisis/Geopolitical Hedges):**
   - **`QQQ`** (Nasdaq-100), **`VTI`** (Total US Stock Market), **`GLD`** (Physical Gold), **`TLT`** (20+ Year US Treasuries)
   - **`SHLD`** (Global X Defense Tech — Aerospace & Defense, inception `2023-09-14`), **`XLE`** (US Energy Sector)
   - **`SGOV`** (0–3 Month US T-Bills — serves as both the **minimum hurdle rate** and the **~4%/yr cash park** during downturns)
2. **Market Regime Filter (`VTI SMA200` Daily):**
   - If **`VTI > SMA200`** (Uptrend) -> Eligible to hold any ETF outperforming `SGOV`.
   - If **`VTI <= SMA200`** (Downtrend / Defensive) -> Broad equities (`VTI`, `QQQ`) are banned; only **`GLD`, `TLT`, `SHLD`, `XLE` whose score beats `SGOV`** may be held. If none qualify, park **`100%` in `SGOV`**.
3. **Ensemble Momentum (`21 / 63 / 126` trading days ≈ 1 / 3 / 6 months):**
   - Requires **`Average Score > SGOV`** and **`> 0%`** to qualify. Rebalanced **once per month (first trading day of each month)**.

### Full 5-Year Backtest (`2022-01-03` to `2026-12-04`, `$1,000` Capital, `0.05%` Fee/Side)

| Strategy | Ending Value | Total ROI | CAGR | Max DD | Trades |
|---|---:|---:|---:|---:|---:|
| **`ETF Rotation Top-2` (Recommended with SHLD+XLE)** | **`$2,736.31`** | **`+173.6%`** | **`+22.7%/yr`** | **`13.5%`** | 149 |
| `ETF Rotation Top-1` | `$2,434.57` | `+143.5%` | `+19.8%/yr` | 29.4% | **43** |
| `Buy & Hold SHLD*` (since `2023-09-14`) | `$2,587.94` | `+158.8%` | `+34.3%/yr` | 28.8% | — |
| `Buy & Hold XLE` (US Energy) | `$2,586.70` | `+158.7%` | `+21.3%/yr` | 26.0% | — |
| `Buy & Hold QQQ` (Nasdaq-100) | `$1,675.63` | `+67.6%` | `+11.1%/yr` | 34.9% | — |
| `Buy & Hold VTI` (US Total Market) | `$1,581.38` | `+58.1%` | `+9.8%/yr` | 25.4% | — |
| `Equal Rebalance` (Equal weight monthly) | `$1,650.55` | `+65.1%` | `+10.7%/yr` | 18.1% | — |
| `Hold SGOV` (Cash T-Bills only) | `$1,208.04` | `+20.8%` | `+3.9%/yr` | 0.3% | — |

#### Yearly Performance of `ETF Rotation Top-2` (`$1,000 -> $2,736.31` — Positive Every Year!)
- **2022 (Bear Market):** **`+6.4%`** (MaxDD `13.5%` — captured the `XLE` energy rally while equities fell)
- **2023:** `+12.9%` (MaxDD `8.8%`)
- **2024:** `+17.2%` (MaxDD `7.9%`)
- **2025:** **`+67.0%`** (MaxDD `6.5%`)
- **2026:** **`+16.3%`** (MaxDD `9.4%`)

> **Why does `--top-k 2` beat `Top-1` once `SHLD` and `XLE` are added?**
> With 6 non-cash assets moving on uncorrelated cycles (broad equities, tech, gold, long bonds, energy, defense), splitting **`Top-2`** (`50% / 50%`) avoids single-sector commodity whipsaws, cutting `MaxDD` from `29.4%` down to **`13.5%`** while finishing positive in every single calendar year.

---

## 2. File Structure & DuckDB Monthly Hive CSV Database

| File / Directory | Role |
|---|---|
| `etf_rotation.py` | **Main script:** Runs backtest, target capital calculator, and **monthly portfolio rotation signals** |
| `fetch_yahoo.py` | Fetches daily Close & `adj_close` bars from Yahoo Finance (`2021-01-01` onward) |
| `duckdb_store.py` | Monthly Hive CSV storage & SQL query engine (`--info`, `--sql`) |
| `data/prices/` | Monthly partitioned files: `interval=1d/year=YYYY/month=MM/prices_YYYY-MM.csv` (all ETFs combined per month) |
| `MANUAL.md` | This user manual |

---

## 3. CLI Usage & Flag Reference

> Open a terminal at the **repository root** (requires `duckdb`: `python -m pip install duckdb`).

```powershell
# 1. Fetch fresh data + run backtest and monthly signal (Top-1 concentrated mode)
python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 1

# 2. Calculate capital required for a $30/day average profit target
python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 1 --target-daily 30

# 3. Run the recommended Top-2 diversified mode (--top-k 2, MaxDD 13.5%)
python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 2

# 4. Inspect data inside the DuckDB Hive CSV lake
python etf_quant/duckdb_store.py --info
python etf_quant/duckdb_store.py --sql "SELECT symbol, COUNT(*) AS bars, MIN(date_utc) AS s, MAX(date_utc) AS e FROM prices GROUP BY symbol ORDER BY symbol"
```

### Complete `etf_rotation.py` Flag Reference
| Flag | Default | Description |
|---|---|---|
| `--symbols` | `VTI QQQ GLD TLT SHLD XLE SGOV` | ETF symbols in the investable universe |
| `--regime-symbol` | `VTI` | Benchmark ticker used to compute `SMA200` |
| `--cash-asset` | `SGOV` | Short-term Treasury ETF used as cash park and minimum return hurdle |
| `--defensive-assets` | `GLD TLT SHLD XLE` | Assets eligible when `VTI <= SMA200` (if momentum beats `SGOV`) |
| `--top-k` | `2` | Number of top ETFs held (`--top-k 2` recommended with SHLD + XLE) |
| `--start-date` | `2022-01-01` | Backtest start date (2021 data is fetched automatically for warmup) |
| `--lookback` | `None` (Ensemble `21/63/126`) | Override with a single lookback window in trading days |
| `--capital` | `1000.0` | Portfolio capital (USD) used to calculate share quantities |
| `--target-daily` | `30.0` | Average daily profit target (USD) for capital sizing |
| `--fee` | `0.0005` (`0.05%`) | Estimated commission/spread per side |
| `--fresh` | `False` | Force download of latest prices from Yahoo Finance |

---

## 4. Strategy Comparison: `ETF (USD)` vs `WealthX (THB)` vs `Crypto`

| Comparison | `etf_quant` (Direct US ETFs) | `wealthx_quant` (Thai Funds `TL*` / `SCBSEMI(A)` / `ONE-GOLD-X-UH`) | `crypto_quant` (Binance Spot 1x) |
|---|---|---|---|
| **Backtest CAGR** | `+22.7%/yr` (`Top-2`, SHLD+XLE) | `+20.6%/yr` (`Top-1`, THB `TLUSGOV`) | **`+69.2%/yr`** (`Top-2`, 4 years) |
| **Max DD** | **13.5%** | `25.2%` | `46.4%` |
| **Capital for `~$30/day` (30% haircut)** | `$47,164 – $68,859` | **`~1.73M – 2.53M THB`** | **`$15,489 – $22,614`** |
| **Rebalance Frequency** | Once per month | Once per month (before `15:30` ICT) | Once per week |
| **Thai Capital Gains Tax** | Foreign-remitted income rules may apply if repatriated | **0% Tax Exempt** | Subject to crypto income rules |

> For Thai investors who prefer avoiding international wire transfers and foreign capital-gain tax complexity, **`wealthx_quant/`** provides a tax-exempt THB mutual fund equivalent.

---

## 5. Portfolio Separation & Adapting Momentum to Individual Stocks

### 1) Should You Separate Long-Term Dividend/Core Holdings from Quant Rotation?
**Keep them 100% separate** (separate sub-accounts or brokerage sleeves) because:
- **Long-term / DCA Core:** Buys dips and holds through downturns without panic selling.
- **Quant Rotation:** Exits equities `100%` into `SGOV` whenever the regime falls below `SMA200`.
- Mixing the two creates discretionary hesitation that breaks both rulebooks. A practical starting split is **`30–50%` Core Buy & Hold** + **`50–70%` Quant Rotation**.

### 2) Adapting This Momentum Model to Individual Stocks
The same **Cross-Sectional Momentum** principle works on individual equities, with **3 essential modifications** to control single-stock idiosyncratic risk:
1. **Expand concentration from `Top-1` to `Top-5` through `Top-10`:** Individual stocks can gap down `-20%` to `-40%` overnight on earnings or news, so never concentrate in just one stock.
2. **Restrict the universe to 20–50 large-cap liquid stocks:** E.g., S&P 100 / Nasdaq-100 leaders (or Thai SET50 large caps), avoiding illiquid small caps with wide spreads, and consider scoring by **Return ÷ Volatility** to favor smooth trenders.
3. **Strictly enforce the broad index `SMA200` cash filter:** Especially in range-bound or prolonged downtrend markets, moving to cash below `SMA200` is essential for capital preservation.
