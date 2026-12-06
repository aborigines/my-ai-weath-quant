---
name: crypto-momentum-rotation
description: >-
  Runbook, CLI reference, and weekly trading guide for the Crypto Spot
  Momentum Rotation suite (crypto_quant/rotation_signal.py and companion
  backtesters) on Binance Spot 4h data (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT,
  XRPUSDT, PAXGUSDT). Use when the user asks to generate weekly crypto signals, backtest or
  compare crypto strategies, tune rotation parameters, or troubleshoot
  scripts in crypto_quant/.
---

# Crypto Spot Momentum Rotation Skill Guide

Reference implementation & user manual:
- Main engine & signal generator: [rotation_signal.py](../../../crypto_quant/rotation_signal.py)
- Comprehensive Thai user manual: [MANUAL.md](../../../crypto_quant/MANUAL.md)
- DuckDB + Hive CSV storage engine: [duckdb_store.py](../../../crypto_quant/duckdb_store.py)
- Binance OHLCV downloader: [fetch_binance.py](../../../crypto_quant/fetch_binance.py)
- Multi-strategy benchmark: [run_compare.py](../../../crypto_quant/run_compare.py)
- Spot Grid backtester: [backtest_grid.py](../../../crypto_quant/backtest_grid.py)
- DualRegime Crypto port: [backtest_trend.py](../../../crypto_quant/backtest_trend.py)
- Material Design 3 Desktop/Web GUI (Rust): [MANUAL.md](../../../quant_app/MANUAL.md) (see `quant-rotation-desk` skill)

---

## 1. Strategy Architecture

- **Universe & Execution Mode:** `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT` (6 coins) on **Spot 1x** (zero leverage/futures, `0.1%` Spot taker fee per trade side).
- **Macro Regime Filter (`BTC EMA200` on 4H):** Computes `EMA(200)` (`~33.3 days`) on `BTCUSDT` 4H closes (`calc_momentum_scores` + `compute_ema`).
  - `BTC > EMA200` (**Bull Regime**): Eligible to hold risk assets (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT`).
  - `BTC <= EMA200` (**Bear / Defensive Regime**): Blocks crypto risk assets; allows only `--safe-asset` (`PAXGUSDT`) if its momentum is positive, otherwise moves **100% to USDT cash**.
- **Ensemble Momentum Score:** Equal-weighted average of `20d`, `30d`, and `45d` price returns (`120`, `180`, and `270` 4H bars, using `6` bars/day).
- **Selection & Sizing (`Top-K`, default `K = 2`):**
  - Filter to assets with `score > 0%` (strictly positive trend).
  - Rank descending by ensemble score and take up to `Top-2`.
  - Equal-weight allocation (`50% / 50%` if 2 qualify, `100%` if 1 qualifies, `100% USDT` if 0 qualify).
- **Rebalance Cadence:** Every `7` days (`42` 4H bars). Delta trades `< $1` are skipped to prevent fee churn.
- **Why it outperforms Fixed-Weight Rebalancing:** Standard fixed-weight Rebalancing (`25/25/25/25` or `50/50`) sells winners to average down into laggards and holds through bear markets (`-22%` to `-42%` in 2026). Momentum Rotation does the opposite—concentrating in `Top-2` leaders and escaping to `PAXG`/`USDT` during bear markets—while keeping the exact same relaxed **once-a-week Spot** workflow.

---

## 2. Verified 4-Year Benchmarks (Binance 4H, 0.1% Spot Fee)

Window: `1,416` days post-warmup (`~2022-12` to `2026-12`), `$1,000` starting capital, `42`-bar (`7`-day) rebalance cadence:

| Strategy | Final Equity | ROI | CAGR | Max DD | 2026 Bear Yr | Notes |
|---|---:|---:|---:|---:|---:|---|
| **Momentum Rotation (Top-2 + BTC EMA200, 6 coins)** | **`$7,675.27`** | **`+667.5%`** | **`+69.2%/yr`** | **`46.4%`** | **`+3.5%`** | `325` switches (`4`-coin baseline was `$7,328.91`) |
| Momentum Rotation (Top-3 + BTC EMA200, 6 coins) | `$7,614.63` | `+661.5%` | `+68.8%/yr` | `43.9%` | `+4.4%` | `441` switches (slightly lower DD) |
| Rebalance Equal (6 coins weekly) | `$2,348.81` | `+134.9%` | `+24.6%/yr` | `63.3%` | `-46.2%` | Buys laggards all the way down |
| Buy & Hold (6 coins equal) | `$1,874.66` | `+87.5%` | `+17.6%/yr` | `68.0%` | — | Passive hold over same post-warmup window |
| Rebalance 50/50 (6 coins / USDT) | `$1,679.70` | `+68.0%` | `+14.3%/yr` | `37.6%` | `-24.8%` | Lower DD, low return |
| Rebalance 50/50 (BTC / USDT) | `$1,616.59` | `+61.7%` | `+13.2%/yr` | `38.8%` | `-26.6%` | Drags down in bear years |

### Rotation Year-by-Year Breakdown (6 Coins, `Top-2`, `$1,000` Start)
- `2023`: `$1,000.00 -> $2,255.99` (`+125.6%`, MaxDD `24.8%`)
- `2024`: `$2,255.99 -> $4,874.62` (`+116.1%`, MaxDD `46.4%`)
- `2025`: `$4,874.62 -> $7,412.35` (`+52.1%`, MaxDD `28.8%`)
- `2026`: `$7,412.35 -> $7,675.27` (`+3.5%`, MaxDD `17.6%`)

### Proven Dead-Ends (Do Not Re-Recommend Blindly)
- **Spot Grid Trailing (`±30%`, `30` grids) in trending/volatile alts:** Misleading `GridProfit` counters mask severe inventory loss on downtrends (`SOLUSDT` showed `GridProfit=$3,559` / `6,371` fills while ending at `$821.70`, `-17.8%` net; `ETHUSDT` showed `GridProfit=$1,385` / `3,281` fills while ending at `$778.05`, `-22.2%` net; `BNBUSDT` showed `$912.02`, `-8.8%`).
- **4H `BTC -> ETH` Lead-Lag & `ETH/BTC` Pairs StatArb:** No actionable 4H lead-lag edge; `ETH/BTC` trended steadily downward over 4 years (`ETH` Buy & Hold `+8.5%` vs `BTC` `+157.3%`).
- **Standalone Trend Breakout across 6 coins (`run_compare.py`):** Positive on `BTC`/`ETH` (`+29%`/`+25%` Spot) with tiny DD (`6.9%`–`7.5%`), but weak as a 6-coin portfolio (`+9.5%` Spot 1x / `+17.5%` Futures 3x over 4 years) compared to Rotation.

---

## 3. CLI Reference & Operational Notes

All scripts use **`duckdb` (`pip install duckdb`, zero `pandas`/`pyarrow` required) + Python stdlib** and store Binance Spot klines (`https://data-api.binance.vision/api/v3/klines`, no API key needed) as a **monthly time-partitioned Hive CSV data lake** (all symbols in each month's CSV, no `symbol=` folder and no `data_0.csv`) at:
`crypto_quant/data/klines/interval={interval}/year={year}/month={month}/klines_{year}-{month}.csv`

> **Windows Sandbox Note:** On this workstation, `python.exe` is Microsoft Store Python (`WindowsApps`), which fails inside the AppContainer sandbox. Agent runs of `python` must pass `BypassSandbox: true`.

### Primary Commands (from workspace root `<workspace-root>`)
- **Weekly Live Signal + Backtest Refresh:**
  ```powershell
  python crypto_quant/rotation_signal.py --fresh --capital 1000
  ```
- **Custom Capital & Daily Income Target Calculator:**
  ```powershell
  python crypto_quant/rotation_signal.py --fresh --capital 5000 --target-daily 30
  ```
- **Simulate / Generate Borrow & Repay Sizing with Binance Cross Margin (`1.5x`):**
  ```powershell
  python crypto_quant/rotation_signal.py --fresh --capital 1000 --leverage 1.5 --borrow-apr 12
  ```
- **Force Refresh Hive CSV Cache Only:**
  ```powershell
  python crypto_quant/fetch_binance.py --force
  ```
- **Inspect Hive Partitions or Query Data Lake with DuckDB SQL:**
  ```powershell
  python crypto_quant/duckdb_store.py --info
  python crypto_quant/duckdb_store.py --sql "SELECT symbol, COUNT(*) AS bars, ROUND(MIN(low), 2) AS min_low, ROUND(MAX(high), 2) AS max_high FROM klines WHERE interval = '4h' GROUP BY symbol ORDER BY symbol"
  ```
- **Run 5-Strategy Grid vs Trend vs Buy & Hold Comparison:**
  ```powershell
  python crypto_quant/run_compare.py --capital 1000
  ```

### `rotation_signal.py` Flags
| Flag | Default | Description |
|---|---|---|
| `--symbols` | `BTCUSDT ETHUSDT SOLUSDT BNBUSDT XRPUSDT PAXGUSDT` | Universe of Binance Spot symbols (`BTCUSDT` is required) |
| `--safe-asset` | `PAXGUSDT` | Defensive asset allowed when `BTC <= EMA200` (if its score `> 0%`) |
| `--top-k` | `2` | Maximum number of top-ranked positive coins to hold simultaneously |
| `--rebal-days` | `7` | Rebalance interval in days (`7` days = `42` 4H bars) |
| `--lookback` | `None` (Ensemble `20/30/45`d) | Optional single lookback in days (overrides Ensemble) |
| `--years` | `4.0` | Years of 4H history to load/fetch |
| `--capital` | `1000.0` | Portfolio equity in USD used for backtest & live sizing output |
| `--target-daily` | `30.0` | Target average daily profit (USD) for capital requirement calculator |
| `--leverage` | `1.0` | Effective leverage (`1.0` = Spot, `1.5` = Cross Margin `1.5x`) |
| `--borrow-apr` | `12.0` | Annual USDT borrow interest `%` assumed when `--leverage > 1.0` |
| `--fresh` | `False` | Re-download latest Binance candles instead of reading cached CSVs |

### Binance Cross Margin Leverage Analysis (`1.0x–3.0x`)

Simulated on the exact same 4-year `4h` window (`$1,000` start, `12%` APR borrow interest accrued every 4h, intrabar `low` Margin Level liquidation threshold `<= 1.10`, `2%` liquidation clearance fee):

| Leverage | Final Equity | ROI | CAGR | Max DD | Total Interest | Liquidations |
|---|---:|---:|---:|---:|---:|---|
| **`1.0x` (Spot)** | **`$7,675.27`** | `+667.5%` | `+69.2%/yr` | `46.4%` | `$0.00` | `0` |
| **`1.5x` (Cross Margin)** | **`$13,153.93`** | **`+1,215.4%`** | **`+94.4%/yr`** | `64.2%` | `$1,250.08` | **`0`** |
| `2.0x` (Cross Margin) | `$18,642.50` | `+1,764.2%` | `+112.7%/yr` | `78.0%` | `$3,573.23` | `0` (extreme stress) |
| `2.5x` (Cross Margin) | `$3,744.75` | `+274.5%` | `+40.6%/yr` | `95.8%` | `$2,391.09` | `1` (`2025-02-03`) |
| **`3.0x` (Cross Margin)** | **`$0.00`** | **`-100.0%`** | `-100.0%/yr` | **`100.0%`** | `$1,216.75` | **`2` (`2024-08-05`, `2025-02-03`)** |

- **Why `2.5x–3.0x` fail:** Weekly rotation cannot protect against sudden intrabar crashes (`2024-08-05`, `2025-02-03`), triggering `ML <= 1.10` liquidation (`3.0x` wipes completely to `$0.00`).
- **Why Cross Margin `1.5x` beats Perp Futures `1.5x`:** Binance Cross Margin charges borrow interest **only on the borrowed `0.5x` debt (`$500`)**—your own `$1,000` equity pays zero carry—whereas Perpetual Futures charge 8-hour Funding Rates on the **entire `1.5x` notional (`$1,500`)** during hot bull runs (`3×` the base cost).
- **Guardrail:** Keep `Spot 1.0x` as default. Never exceed **`1.5x` Cross Margin**, only use it if you tolerate `~65%` MaxDD, and always **sell & `Repay` debt to 0** immediately whenever the signal moves to `USDT 100%`.

---

## 4. Validation & Risk Guardrails

1. **`BTCUSDT` Mandatory:** Never omit `BTCUSDT` from `--symbols`; the script exits immediately because the `BTC EMA200` filter depends on it.
2. **Always Use `--fresh` for Live Trading:** Running `rotation_signal.py` without `--fresh` reads cached Hive CSV partitions in `crypto_quant/data/klines/`.
3. **Avoid Overfitting Parameters:** Never tune `--lookback`, `--top-k`, or `--rebal-days` on a single year (e.g., 2023 or 2026 alone); validate across all 4+ years with `0.1%` Spot fees included.
4. **Honest Capital Math for Daily Targets (`$30/day`):**
   - Spot Rotation yields come in **bull-market waves**, not flat daily payouts.
   - Using a **30% conservative haircut** (`48.4%/yr` vs historical `69.2%/yr` on 6 coins): averaging `$30/day` requires **`~$15,489`** (250 workdays = `$7,500/yr`) or **`~$22,614`** (365 days = `$10,950/yr`).
5. **Lower-Drawdown `70/30` Mode:** Because bull-market pullbacks produced a `46.4%` MaxDD at 100% allocation, risk-averse traders can run `--capital` at `70%` of total portfolio and hold `30%` permanently in `USDT`/`PAXG` (~`32%` estimated MaxDD).
