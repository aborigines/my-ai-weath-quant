# WealthX `TL` Dual Momentum Manual (`wealthx_quant`)

Portfolio allocation and monthly switching system for Thai mutual funds in the **`TL` series (Talis Asset Management)** and partner funds on the **WealthX** app using **Monthly Dual Momentum Rotation**. All returns are simulated in **real Thai Baht (`THB Unhedged`)**, accounting for real subscription/switch-in fees (`0.10%`–`1.07%`), redemption/switch-out fees (`0.30%`), annual management fees (`0.10%`–`1.16%`), live `USD/THB` exchange rates, and **0% Capital Gains Tax** under Thai mutual fund regulations.

---

## 1. WealthX Fund Mapping (`TL` `-X` Series & `RMF`)

| Standard Fund Code | Tax-Saving (`RMF`) Code | Master Fund / Proxy | Portfolio Role | Buy / Switch-In Fee | Sell / Switch-Out Fee |
|---|---|---|---|---:|---:|
| **`TLUS500-UH-X`** | `TLUS500RMF` | `IVV` (S&P 500, Unhedged) | US Large-Cap Equities + `SMA200` Regime Gate | `0.10%` *(0% if >= 2M THB)* | `0.30%` |
| **`TLUSNDQ-UH-X`** | `TLUSNDQRMF` | `QQQM` (Nasdaq-100, Unhedged) | US Tech / Growth Leader | `0.10%` | `0.30%` |
| **`TLWORLD-X`** | `TLWORLDRMF` | `VT` (Total World, Unhedged) | Global Equities (10,000+ stocks) | `0.10%` | `0.30%` |
| **`ONE-GOLD-X-UH`** | — | `GLDM` (SPDR Gold MiniShares, One AM) | 100% Physical Gold Unhedged (`Master ER 0.10%`, `TER ~0.35%`) | `0.10%` | `0.30%` |
| **`TLDEFENSE`** | `TLDEFENSERMF` | `SHLD` (Global X Defense Tech, Talis AM) | Global Aerospace & Defense UH *(since 2023-09)* | `0.50%` | `0.00%` |
| **`SCBSEMI(A)`** | `SCBSEMI(RMF)` | `SMH` (VanEck Semiconductor, SCB AM) | Global Semiconductors *(TER `~1.16%/yr`)* | `1.07%` | `0.00%` |
| **`TLUSGOV`** | — | `SGOV` (iShares 0-3M Treasury, Talis AM) | Short-Term US T-Bills **UH** *(USD Cash Park)* | **`0.00%`** | **`0.00%`** |
| **`TLMMF-A`** | `TLMMRMF` | Thai Money Market (~1.8%/yr) | Safe THB Cash Park | **`0.00%`** | **`0.00%`** |

*(Note: **`SGOV` (US T-Bill)** acts as the minimum `Hurdle` rate — risk funds must outperform `SGOV` on momentum to be selected over cash.)*

---

## 2. 5-Year Real-THB Backtest (`2022-01-03` to `2026-12-04`)

Simulated with **`35,000 THB`** starting capital, monthly rebalancing, fund-specific fees (`TL...-X` `0.10%` in / `0.30%` out / `0.10%/yr`, `TLDEFENSE` `0.50%` in / `0.50%/yr`, `SCBSEMI(A)` `1.07%` in / `1.16%/yr`), and actual `USD/THB` FX movements:

| Strategy (THB) | Ending Value | Total ROI | CAGR | Max DD | Notes |
|---|---:|---:|---:|---:|---|
| **`WealthX Top-1` (incl. `SCBSEMI(A)`, cash `TLUSGOV`)** | **`88,003.76 THB`** | **`+151.4%`** | **`+20.6%/yr`** | `25.2%` | 35 switches (5,088 THB fees) |
| `WealthX Top-1` (incl. `SCBSEMI(A)`, cash `TLMMF-A`) | `87,470.41 THB` | `+149.9%` | `+20.5%/yr` | `25.5%` | 35 switches (5,072 THB fees) |
| `Hold SCBSEMI(A) (SMH)` | `95,613.24 THB` | `+173.2%` | `+22.7%/yr` | `39.7%` | Buy & Hold Semiconductors (high volatility) |
| `Hold TLDEFENSE (SHLD*)` | `83,850.10 THB` | `+139.6%` | `+31.1%/yr` | `24.5%` | Inception `2023-09-14` |
| `Hold ONE-GOLD-X-UH (GLDM)` | `74,309.79 THB` | `+112.3%` | `+16.5%/yr` | `28.8%` | 100% Physical Gold |
| `Hold TLUSNDQ-UH-X (QQQM)` | `59,758.68 THB` | `+70.7%` | `+11.5%/yr` | `32.9%` | Buy & Hold Nasdaq-100 |
| `Hold TLUS500-UH-X (IVV)` | `57,876.15 THB` | `+65.4%` | `+10.8%/yr` | `19.0%` | Buy & Hold S&P 500 |
| `Hold TLWORLD-X (VT)` | `54,378.46 THB` | `+55.4%` | `+9.4%/yr` | `18.1%` | Buy & Hold Total World |
| `Hold TLUSGOV (SGOV UH)` | `42,883.16 THB` | `+22.5%` | `+4.2%/yr` | `13.8%` | USD T-Bill hedge against THB weakness |
| `Hold TLMMF-A (1.8%/yr)` | `38,208.96 THB` | `+9.2%` | `+1.8%/yr` | `0.0%` | Thai Money Market |

### Yearly Performance of `WealthX Top-1` (`SCBSEMI(A)` + `TLUSGOV`, `35,000 THB -> 88,004 THB`)
- **2022:** `-22.8%` | **2023:** `+39.7%` | **2024:** `+37.5%` | **2025:** **`+65.9%`** | **2026:** `+2.2%`

### Capital Sizing for `1,000 THB/day` (`~$30/day`)
Applying a **30% conservative haircut** to `CAGR +20.6%/yr` -> **`14.4%/yr`** (tax-free capital gains for Thai mutual funds):
- Across `250` trading days (`250,000 THB/yr`) -> Required portfolio **`~1,732,000 THB`**
- Across `365` calendar days (`365,000 THB/yr`) -> Required portfolio **`~2,528,000 THB`**

---

## 3. CLI Commands (Run from the Repository Root)

```powershell
# 1. Fetch fresh data + generate WealthX signal (choose TLUSGOV or TLMMF-A as cash park)
python wealthx_quant/wealthx_signal.py --fresh --capital 35000 --cash-fund TLUSGOV
python wealthx_quant/wealthx_signal.py --fresh --capital 35000 --cash-fund TLMMF-A

# 2. RMF mode (displays TLUS500RMF / TLUSNDQRMF / TLWORLDRMF / TLDEFENSERMF / SCBSEMI(RMF) / TLMMRMF)
python wealthx_quant/wealthx_signal.py --fresh --capital 100000 --rmf

# 3. Top-2 diversified mode (--top-k 2)
python wealthx_quant/wealthx_signal.py --fresh --capital 100000 --top-k 2

# 4. High-net-worth >= 2M THB tier (0% front-end fee)
python wealthx_quant/wealthx_signal.py --fresh --capital 2100000 --buy-fee 0 --target-daily 1000

# 5. Inspect Monthly Hive CSV coverage in DuckDB
python wealthx_quant/duckdb_store.py --info
```

---

## 4. Monthly Execution Playbook in the WealthX App

1. **Check once per month (at the start of the month / first business day):** Run `python wealthx_quant/wealthx_signal.py --fresh --capital <actual_thb_capital>`
2. **Read the selected allocation under the WealthX switch action section:**
   - **If it matches the fund you already hold:** **Do nothing** and close the app (saves `0.30% + 0.10%` switching fees).
   - **If rotating to a new fund:** Submit a **Switch** order inside the WealthX app **before the `15:30` ICT cut-off** to lock in that day's closing NAV (unit settlement typically completes in `T+2` to `T+4` business days).
3. **`TL`-Series Operational Notes:**
   - **Switch-out fees (`~0.30%`):** Never overtrade mid-month. In `Top-1` mode, the strategy rotates infrequently (~6–7 adjustments per year on average).
   - **Cross-AMC Switches (`TL*` ↔ `ONE-GOLD-X-UH` ↔ `SCBSEMI(A)`):** `TL*` funds (Talis AM) can be switched directly within Talis AM, whereas `ONE-GOLD-X-UH` (One AM) and `SCBSEMI(A)` (SCB AM) belong to different asset managers. Cross-AMC moves require a **Redeem** order followed by a **Buy** order once settlement proceeds arrive (`T+3` to `T+4` business days).
   - **FX Exposure (Unhedged `-UH`):** These funds do not hedge `USD/THB` currency risk. Rapid THB appreciation creates short-term NAV headwinds, while THB depreciation boosts THB-denominated returns.
   - **Why `ONE-GOLD-X-UH`:** Its master fund (`GLDM`) holds 100% physical gold bullion with a low `0.10%/yr` expense ratio and no double-charged Thai management fee (`~0.35%/yr` total TER), tracking spot gold far more cleanly than gold-miner equity funds.

---

## 5. Screened-Out Funds & Portfolio Separation (`Core` vs `Quant`)

### Funds Evaluated & Excluded from Monthly Rotation
| Fund Code | Master Fund | Reason Excluded |
|---|---|---|
| **`TLUSHD-UH`** | `SCHD` (US Dividend Equity) | Not part of the `-X` ultra-low-fee class (`1.00%` front-end fee + `~1.48%/yr` TER; 5-yr test ends at `51,854 THB` vs `56,194 THB` unburdened `SCHD`). Keep existing holdings in a separate long-term Core bucket rather than rotating them. |
| **`TLUSHG-UH-X`** | `SCHG` (US Large Growth) | Higher fee than the `-X` Ultra lineup (`~0.79%`), underperformed **`TLUSNDQ-UH-X`** (`57,261 THB` vs `59,759 THB` even under equal fees), and overlaps heavily with Nasdaq-100 tech stocks. |
| **`KT-OIL`** | `DBO` (Crude Oil Futures) | Extreme volatility (`MaxDD 43.2%`) that spikes portfolio drawdown without improving risk-adjusted returns (`SCBSEMI(A)` replaced it cleanly). |

### Golden Rule: Always Separate Long-Term Holdings from Your Quant Rotation Sleeve
1. **Create separate plans/accounts in WealthX:** Keep long-term buy-and-hold or tax-deduction holdings (such as `TLUSHD-UH` or individual equities) separated from your rotation sleeve (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE`, `SCBSEMI(A)`, `TLUSGOV` / `TLMMF-A`) so defensive switches into cash never interfere with your long-term Core.
2. **Recommended Split:** Allocate **`30–50%` Core Buy & Hold** + **`50–70%` Quant Rotation** (if applying momentum rotation to individual equities, diversify across **`Top-5` to `Top-10`** large-cap liquid stocks rather than `Top-1` like mutual funds).
