# Crypto Quant & Spot Momentum Rotation Manual (`crypto_quant`)

Complete guide for operating the CLI scripts and executing weekly live trades using **Spot Momentum Rotation (`Top-2` + `BTC EMA200` Filter)** on **Spot 1x** (no mandatory leverage or futures exposure).

---

## 1. Strategy Overview

### How It Works
1. **6-Coin Universe (`Spot 1x`):** `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT` (Tokenized Physical Gold)
2. **Market Regime Filter (`BTC EMA200` on 4H timeframe):**
   - If **`BTC > EMA200`** (Bull / Risk-On) -> Eligible to hold top-ranked crypto assets normally.
   - If **`BTC <= EMA200`** (Bear / Defensive) -> **Risk altcoins and BTC are blocked.** Capital rotates into tokenized gold (`PAXGUSDT`) only if gold momentum is positive, or sits **`100%` in cash (`USDT`)**.
3. **Asset Selection (Ensemble Momentum `20 / 30 / 45` Days):**
   - Computes trailing `20-day`, `30-day`, and `45-day` returns and averages them (`Average Score`).
   - Only assets with **`Average Score > 0%`** qualify (downtrending coins are excluded).
   - Selects the **strongest `Top-2`** split evenly **`50% / 50%`** (if only 1 asset qualifies, hold it `100%`; if none qualify, hold `USDT 100%`).
4. **Rebalance Schedule:** Check signals and rebalance **once per week (every 7 days)**.

### Why It Looks Like Rebalancing—Yet Delivers Vastly Different Returns
Operational execution feels similar (one 5-minute check per week on Spot 1x without staring at charts), **but the underlying mechanics are polar opposites:**
- **Standard Rebalance:** Sells winners to **average down into losers**, staying exposed throughout brutal crypto bear markets.
- **Momentum Rotation:** **Cuts weak coins immediately, holds only the `Top-2` leaders**, and retreats to `USDT` whenever `BTC <= EMA200`.

#### 4-Year Backtest on Real Binance 4H Data (6 Coins, `1,416` Days, `$1,000` Capital, `0.1%` Fee/Side)

| Strategy | 4-Yr Ending Value | Total ROI | CAGR | Max DD | Bear 2026 Return |
|---|---:|---:|---:|---:|---:|
| **Momentum Rotation (`Top-2` + `EMA200`)** | **`$7,675.27`** | **`+667.5%`** | **`+69.2%/yr`** | **`46.4%`** | **`+3.5%`** |
| Momentum Rotation (`Top-3` + `EMA200`) | `$7,614.63` | `+661.5%` | `+68.8%/yr` | `43.9%` | `+4.4%` |
| Equal Rebalance (6 coins always held) | `$2,348.81` | `+134.9%` | `+24.6%/yr` | `63.3%` | `-46.2%` |
| Buy & Hold (6 coins equal initial) | `$1,874.66` | `+87.5%` | `+17.6%/yr` | `68.0%` | — |
| 50/50 Rebalance (6 coins / USDT) | `$1,679.70` | `+68.0%` | `+14.3%/yr` | `37.6%` | `-24.8%` |
| 50/50 Rebalance (BTC / USDT) | `$1,616.59` | `+61.7%` | `+13.2%/yr` | `38.8%` | `-26.6%` |

#### Yearly Returns of Momentum Rotation (`Top-2`, `$1,000 -> $7,675.27`)
- **2023:** `$1,000.00 -> $2,255.99` (`+125.6%`, Max DD `24.8%`)
- **2024:** `$2,255.99 -> $4,874.62` (`+116.1%`, Max DD `46.4%`)
- **2025:** `$4,874.62 -> $7,412.35` (`+52.1%`, Max DD `28.8%`)
- **2026:** `$7,412.35 -> $7,675.27` (`+3.5%`, Max DD `17.6%`) — *Survived the bear market positive in every calendar year (improving on the earlier 4-coin universe at `$7,328.91`).*

---

## 2. File Structure in `crypto_quant/`

| File / Directory | Role |
|---|---|
| `rotation_signal.py` | **Primary production script:** Runs backtest, calculates target capital, and **outputs this week's live signal** |
| `duckdb_store.py` | **Storage & Query Engine:** Manages Monthly Hive CSVs in `DuckDB` and runs SQL (`--info`, `--sql`) |
| `fetch_binance.py` | Downloads real `4h` OHLCV bars from Binance Public API (`data-api.binance.vision`) into Hive CSV |
| `run_compare.py` | Compares 5 strategies (Buy & Hold, Static Grid, Trailing Grid, Trend Spot 1x, Trend Futures 3x) |
| `backtest_grid.py` | Spot Grid simulator (Static & Trailing) with `0.1%` fees and drawdown tracking |
| `backtest_trend.py` | `DualRegime` Trend Breakout strategy testbed (Spot 1x / Futures 3x) |
| `data/klines/` | **Monthly Hive CSV Data Lake** (`interval=4h/year=YYYY/month=MM/klines_YYYY-MM.csv`, all coins combined per month) |
| `MANUAL.md` | This user manual |

---

## 3. Script Usage & Commands

> **Important:** Run commands from the **repository root** (one-time setup: `python -m pip install duckdb`; no `pandas` or `pyarrow` required).

### Weekly Production Commands

1. **Fetch latest Binance candles + generate this week's signal (`$1,000` portfolio):**
   ```powershell
   python crypto_quant/rotation_signal.py --fresh --capital 1000
   ```
   *(Important: Always pass `--fresh` when checking live signals; otherwise the script reads the cached Hive CSV files in `crypto_quant/data/klines/`.)*

2. **Specify your live portfolio size + calculate capital needed for `$30/day`:**
   ```powershell
   python crypto_quant/rotation_signal.py --fresh --capital 5000 --target-daily 30
   ```

3. **Simulate borrow/repay figures for Binance Cross Margin (e.g., `1.5x`):**
   ```powershell
   python crypto_quant/rotation_signal.py --fresh --capital 1000 --leverage 1.5 --borrow-apr 12
   ```

4. **Experiment with lookbacks, Top-K holdings, and rebalance intervals:**
   ```powershell
   python crypto_quant/rotation_signal.py --fresh --top-k 1 --rebal-days 14
   python crypto_quant/rotation_signal.py --fresh --lookback 30
   python crypto_quant/rotation_signal.py --fresh --symbols BTCUSDT ETHUSDT SOLUSDT BNBUSDT XRPUSDT PAXGUSDT
   ```

5. **Sync Hive CSVs / run DuckDB SQL queries / compare Grid vs Trend strategies:**
   ```powershell
   python crypto_quant/fetch_binance.py --force
   python crypto_quant/duckdb_store.py --info
   python crypto_quant/duckdb_store.py --sql "SELECT symbol, COUNT(*) AS bars, ROUND(MIN(low), 2) AS min_low, ROUND(MAX(high), 2) AS max_high FROM klines WHERE interval = '4h' GROUP BY symbol ORDER BY symbol"
   python crypto_quant/run_compare.py --capital 1000
   ```

### Complete `rotation_signal.py` Flag Reference

| Flag | Default | Description |
|---|---|---|
| `--symbols` | `BTCUSDT ETHUSDT SOLUSDT BNBUSDT XRPUSDT PAXGUSDT` | Coin universe (`BTCUSDT` must always be included) |
| `--safe-asset` | `PAXGUSDT` | Defensive asset allowed when `BTC <= EMA200` (if score `> 0%`) |
| `--top-k` | `2` | Number of top-ranked coins held simultaneously (`2` = `50% / 50%`) |
| `--rebal-days` | `7` | Rebalance interval in days (recommended: `7`) |
| `--lookback` | `None` (Ensemble `20/30/45`d) | Override with a single lookback window in days (e.g., `30`) |
| `--years` | `4.0` | Lookback history in years for the backtest |
| `--capital` | `1000.0` | Current portfolio value (USD) for position sizing |
| `--target-daily` | `30.0` | Average daily profit target (USD) for the capital sizing calculator |
| `--leverage` | `1.0` | Portfolio multiplier (`1.0` = Spot 1x, `1.5` = Cross Margin `1.5x`; do not exceed `1.5`) |
| `--borrow-apr` | `12.0` | Annualized USDT borrow APR (`%`) when simulating `--leverage > 1` |
| `--fresh` | `False` | Force download latest candles from Binance |

### Reading the Terminal Output

After running `python crypto_quant/rotation_signal.py --fresh --capital 1000`, inspect the bottom signal section:

1. **BTC Market Regime Line:**
   - **Bull (`BTC > EMA200 -> Hold Top-2 positive coins`):** Risk-on; crypto momentum rotation active.
   - **Bear / Defensive (`BTC <= EMA200 -> Rotate to PAXGUSDT or USDT`):** Risk-off; only `PAXGUSDT` (if positive) or `USDT` cash allowed.
2. **Score Table (`20d` / `30d` / `45d` / `Avg Score`):**
   - Check **`Avg Score`**: only coins with a **`+` (positive)** average score qualify.
3. **Weekly Allocation Summary:**
   - Lists the exact target symbols, percentage weights, USD amounts, and approximate coin quantities.

---

## 4. Weekly Spot Playbook

### One-Time Setup
1. **Choose a reputable Spot exchange** listing all 6 pairs (`BTC/USDT`, `ETH/USDT`, `SOL/USDT`, `BNB/USDT`, `XRP/USDT`, `PAXG/USDT`), such as Binance, OKX, or Bybit.
2. **Fund your Spot Wallet with `USDT`** (e.g., `$1,000`) — **keep Futures / Margin disabled**. Spot 1x guarantees zero liquidation risk.
3. **Lock in a fixed weekly check time:** For example, **every Sunday 19:00–20:00 ICT** or **Monday 07:05 ICT** (just after the `00:00 UTC` 4H candle close). Execution takes 5–10 minutes per week.

### 4-Step Weekly Routine

#### Step 1: Generate the Latest Signal
From the **repository root**, pass your actual live exchange balance (coins + USDT combined) to `--capital`:
```powershell
python crypto_quant/rotation_signal.py --fresh --capital 1000
```

#### Step 2: Identify Which of the 3 Cases Applies
- **Case 1 — Bear Market & All Scores Negative:**
  - Signal: `Hold 100% USDT Cash`
  - Action: Sell any remaining coin holdings into `USDT` and wait. (You may place `USDT` in a flexible yield account, but never lock it in fixed-term products that prevent next week's deployment.)
- **Case 2 — Bear Market (`BTC <= EMA200`) & Gold `PAXGUSDT` Positive:**
  - Signal: `PAXGUSDT: 100%`
  - Action: Sell other coins into `USDT` and buy `PAXG/USDT` (`100%`).
- **Case 3 — Bull Market (`BTC > EMA200`):**
  - Signal: Hold **`Top-2` positive coins at `50% / 50%`** (e.g., `SOLUSDT 50%` + `BTCUSDT 50%`; if only 1 coin is positive, hold it `100%`).

#### Step 3: Order Placement Sequence (Minimize Fees & Slippage)
1. **Check if any change is needed:** If this week's `Top-2` matches your current holdings and weights are still roughly balanced (e.g., `45%–55%` each), **place zero trades** and close the app.
2. **Always Sell before Buying when rotating:**
   - Sell dropped coins (or trim overweight positions above `50%`) back into `USDT` first.
   - Then deploy `USDT` into the new target coins to restore `50% / 50%` weights.
3. **Order types:**
   - For `BTC`, `ETH`, `SOL` (`$500–$5,000` orders), tight `Limit` or `Market` orders have minimal spread.
   - For `PAXG`, order books are slightly thinner — prefer **`Limit Orders`** near the current best bid/ask.

#### Step 4: Log Your Weekly Check
Maintain a simple spreadsheet/note to enforce discipline: `Date | Total Portfolio (USDT) | Holdings | BTC Regime`.

---

## 5. Risk Management & Capital Sizing (`$30/day`)

### The Reality of Targeting `$30/day`
- Spot Trend/Rotation **does not pay `$30` smoothly every day like a paycheck**. Sideways periods lasting 3–6 months may hover flat or draw down, while strong bull legs deliver concentrated yearly gains (`+52%` to `+126%`+ per year).
- Starting from the 6-coin backtest **`CAGR +69.2%/yr`** and applying a **30% safety haircut -> `48.4%/yr`**:

| Average Target | Required Annual Profit | Required Capital (`@ 48.4%/yr`) | Additional Funding Beyond `$1,000` |
|---|---:|---:|---:|
| **`$30/day`** (250 trading days) | `$7,500 / yr` | **`~$15,489`** | **`+$14,489`** |
| **`$30/day`** (365 calendar days) | `$10,950 / yr` | **`~$22,614`** | **`+$21,614`** |

- **If starting with `$1,000`:** Trade `$1,000` live for 3–6 months first to build execution discipline (and DCA additional savings once comfortable). Never force `$1,000` into high-leverage Futures chasing `$30/day`—that ends in liquidation.

### Lower-Drawdown Mode (`70 / 30` Core Buffer)
- Full-allocation rotation experienced a **`46.4%` Max DD** during 2024 bull-market pullbacks.
- If you want smoother equity swings: keep **`30%` permanently parked in `USDT` / `PAXG`** and pass only **`70%`** to `--capital` (cutting Max DD to around `~32%` while capturing most of the upside)—or use `--top-k 3` to diversify across 3 coins (`43.9%` Max DD).

### 3 Iron Rules
1. **Never fight a Bear Signal:** When `rotation_signal.py` calls for `100% USDT`, never catch falling knives mid-week on news or bounces.
2. **Never abandon the rules during chop:** Trend/Rotation strategies endure dull 2–4 month sideways ranges before catching the next major trend leg.
3. **Never add excessive leverage:** Spot `1x` guarantees **zero liquidation** and always lets you exit to `USDT`.

---

## 6. Reference: Leverage on Binance Cross Margin vs Futures (`1.0x–3.0x`)

> **Important Warning:** This section is provided strictly for **risk education**. Beginners should always run **`Spot 1.0x`**.

### 1) Why `3x` Fails on This Strategy (4-Year Cross Margin Backtest)
Simulated on real `4h` candles over 4 years (`$1,000`, checking intra-bar 4H wicks, forced liquidation at `Margin Level <= 1.10`, `2%` liquidation fee, `12%` APR USDT borrow interest):

| Leverage | 4-Yr Ending Value | Total ROI | CAGR | Max DD | Interest Paid | Liquidations |
|---|---:|---:|---:|---:|---:|---|
| **`1.0x` (Standard Spot)** | **`$7,675.27`** | `+667.5%` | `+69.2%/yr` | **`46.4%`** | `$0.00` | **`0`** |
| **`1.5x` (Cross Margin)** | **`$13,153.93`** | `+1,215.4%` | `+94.4%/yr` | `64.2%` | `$1,250.08` | **`0`** |
| `2.0x` (Cross Margin) | `$18,642.50` | `+1,764.2%` | `+112.7%/yr` | `78.0%` | `$3,573.23` | `0` *(near-death)* |
| `2.5x` (Cross Margin) | `$3,744.75` | `+274.5%` | `+40.6%/yr` | `95.8%` | `$2,391.09` | **`1 (2025-02-03)`** |
| **`3.0x` (Cross Margin)** | **`$0.00`** | **`-100.0%`** | `-100.0%/yr` | **`100.0%`** | `$1,216.75` | **`2 (2024-08-05, 2025-02-03)`** |

- **Why `2.5x–3.0x` blows up:** Sharp mid-week flash wicks (such as `2024-08-05` and `2025-02-03`) push `3x` below `Margin Level <= 1.10`, wiping the account to **`$0.00`**.
- **Hard survival ceiling:** **At most `1.5x`**—and even then, you must stomach a **`~64.2%` Max DD**.

### 2) How to Construct True `1.5x` on a Binance `3x`/`5x` Cross Margin Account
Binance labels accounts `3x` or `5x` as maximum credit limits, not fixed multipliers. To size **`1.5x`** on `$1,000` equity:
1. Transfer `$1,000 USDT` into your **Cross Margin** wallet.
2. Manually **Borrow** only **`$500 USDT`** (`0.5x` equity).
3. Buy **`$1,500 USDT`** total of target coins (`$750` each for `Top-2`) — starting **Margin Level = `3.00`**, requiring a >`60%` crash to approach liquidation.
4. **Critical rule:** Whenever the signal flips to **`USDT 100%`**, sell all coins and immediately click **`Repay`** to clear the `$500` debt (+ accrued interest) back to `0`, eliminating hourly interest during bear markets.

### 3) Carry Cost Comparison: Cross Margin `1.5x` vs Perpetual Futures `1.5x`
During **strong bull runs** (precisely when this momentum system holds coins), **Cross Margin `1.5x` costs ~3x less carry than Perpetual Futures**:

| Venue (`$1,500` exposure on `$1,000` equity) | Interest / Funding Base | Normal Bull (~11%/yr) | Overheated Bull (~30%/yr) |
|---|---|---|---|
| **Spot `1.0x`** (`$1,000` held) | Zero borrowing | **`$0 / yr`** | **`$0 / yr`** |
| **Cross Margin `1.5x`** (Borrow `$500`) | Charged **only on borrowed `$500`** *(own `$1,000` is free)* | ~$55 / yr (`5.5%` of equity) | ~$150 / yr (`15%` of equity) |
| **Perp Futures `1.5x`** (Long `$1,500`) | Funding rate charged on **full `$1,500` notional** | ~$165 / yr (`16.5%` of equity) | **~$450 / yr (`45%` of equity!)** |

---

## 7. Troubleshooting / FAQ

- **Q: Why does the latest date stay unchanged when I run the script?**
  - **A:** You omitted `--fresh`. Without `--fresh`, the script reads local cached Hive CSVs in `crypto_quant/data/klines/` for fast testing. Run `python crypto_quant/rotation_signal.py --fresh`.
- **Q: What if my exchange doesn't list `PAXGUSDT`?**
  - **A:** Hold **`USDT` cash** whenever the signal selects `PAXGUSDT` (slightly safer, simply without gold upside), or pass `--safe-asset USDT`. Do not substitute risky altcoins while `BTC <= EMA200`.
- **Q: Can I remove `BTCUSDT` from `--symbols`?**
  - **A:** No. The script requires `BTCUSDT` to compute the market-wide `BTC EMA200` regime gate—even when `BTCUSDT` is not ranked in the `Top-2` holdings.
- **Q: Leftover dust (`$1–$5`) fails Binance's minimum order size?**
  - **A:** Most Spot pairs enforce a `$5–$10` `Min Notional`. Small residual amounts or tiny drift (`48% / 52%`) can safely be left alone or swept using the exchange's *Convert Small Balance to BNB/USDT* tool.
- **Q: Does rebalancing one day early or late break the strategy?**
  - **A:** No. Shifting between Saturday evening, Sunday, or Monday morning makes negligible long-term difference—just stay consistent **once per week** and always run with `--fresh` right before placing orders.
