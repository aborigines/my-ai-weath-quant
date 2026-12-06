#!/usr/bin/env python3
"""Spot Momentum Rotation (Top-K + BTC EMA200 Regime Filter) Backtester & Weekly Signal Generator."""

from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timezone

from duckdb_store import load_aligned_ohlc_duckdb
from fetch_binance import DEFAULT_SYMBOLS, fetch_klines

BARS_PER_DAY_4H = 6
DEFAULT_LOOKBACKS = (20, 30, 45)


def compute_ema(closes: list[float], period: int) -> list[float | None]:
    n = len(closes)
    ema: list[float | None] = [None] * n
    if n < period:
        return ema
    k = 2.0 / (period + 1)
    ema[period - 1] = sum(closes[:period]) / period
    for i in range(period, n):
        ema[i] = closes[i] * k + float(ema[i - 1]) * (1.0 - k)
    return ema


def calc_momentum_scores(
    maps: dict[str, dict[int, float]],
    symbols: list[str],
    timestamps: list[int],
    idx: int,
    lookbacks_days: tuple[int, ...],
) -> tuple[dict[str, float], dict[str, dict[int, float]]]:
    """Return ({symbol: ensemble_score}, {symbol: {lb_days: return}})."""
    scores: dict[str, float] = {}
    details: dict[str, dict[int, float]] = {}
    t_now = timestamps[idx]
    for s in symbols:
        per_lb: dict[int, float] = {}
        for d in lookbacks_days:
            t_prev = timestamps[idx - d * BARS_PER_DAY_4H]
            per_lb[d] = (maps[s][t_now] / maps[s][t_prev]) - 1.0
        details[s] = per_lb
        scores[s] = sum(per_lb.values()) / len(per_lb)
    return scores, details


def select_targets(
    scores: dict[str, float],
    btc_bull: bool,
    top_k: int,
    safe_asset: str,
) -> list[str]:
    ranked = [s for s, sc in sorted(scores.items(), key=lambda x: x[1], reverse=True) if sc > 0.0]
    if not btc_bull:
        ranked = [s for s in ranked if s == safe_asset]
    return ranked[:top_k]


def run_rotation_backtest(
    maps: dict[str, dict[int, float]],
    symbols: list[str],
    timestamps: list[int],
    btc_ema: list[float | None],
    capital: float = 1000.0,
    top_k: int = 2,
    rebal_days: int = 7,
    lookbacks_days: tuple[int, ...] = DEFAULT_LOOKBACKS,
    safe_asset: str = "PAXGUSDT",
    fee: float = 0.001,
    low_maps: dict[str, dict[int, float]] | None = None,
    leverage: float = 1.0,
    borrow_apr: float = 12.0,
) -> dict[str, object]:
    max_lb_bars = max(lookbacks_days) * BARS_PER_DAY_4H
    warmup = max(max_lb_bars, 200)
    rebal_bars = rebal_days * BARS_PER_DAY_4H
    bar_rate = (borrow_apr / 100.0) / (365.25 * BARS_PER_DAY_4H)

    cash = capital
    debt = 0.0
    pos: dict[str, float] = {}
    peak = capital
    max_dd_pct = 0.0
    switches = 0
    total_interest = 0.0
    liq_count = 0
    liq_dates: list[str] = []

    eq_ts: list[int] = []
    eq_vals: list[float] = []

    for i in range(warmup, len(timestamps)):
        t = timestamps[i]

        if debt > 0.0:
            interest = debt * bar_rate
            debt += interest
            total_interest += interest
            price_src = low_maps if low_maps is not None else maps
            worst_val = cash + sum(q * price_src[s][t] for s, q in pos.items())
            if worst_val / debt <= 1.10:
                liq_count += 1
                liq_dates.append(datetime.fromtimestamp(t / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d"))
                cash = max(0.0, worst_val * 0.98 - debt)
                debt = 0.0
                pos.clear()

        cur_eq = max(0.0, cash + sum(q * maps[s][t] for s, q in pos.items()) - debt)

        if (i - warmup) % rebal_bars == 0 and cur_eq > 10.0:
            scores, _ = calc_momentum_scores(maps, symbols, timestamps, i, lookbacks_days)
            btc_bull = maps["BTCUSDT"][t] > float(btc_ema[i])
            targets = select_targets(scores, btc_bull, top_k, safe_asset)

            # Sell holdings not in targets
            for s in list(pos.keys()):
                if s not in targets:
                    cash += pos[s] * maps[s][t] * (1.0 - fee)
                    del pos[s]
                    switches += 1

            if not targets:
                if debt > 0.0 and cash > 0.0:
                    repay = min(cash, debt)
                    cash -= repay
                    debt -= repay
            else:
                # Rebalance target positions (only trade delta > $1)
                cur_eq = max(0.0, cash + sum(q * maps[s][t] for s, q in pos.items()) - debt)
                per_slot = (cur_eq * leverage) / len(targets)
                # First trim overweight slots to free cash
                for s in targets:
                    have_val = pos.get(s, 0.0) * maps[s][t]
                    diff = per_slot - have_val
                    if diff < -1.0:
                        sell_q = (-diff) / maps[s][t]
                        pos[s] -= sell_q
                        cash += sell_q * maps[s][t] * (1.0 - fee)
                        switches += 1
                # Repay excess cash toward debt before borrowing/buying in Margin mode
                if leverage > 1.0 and debt > 0.0 and cash > 0.0:
                    repay = min(cash, debt)
                    cash -= repay
                    debt -= repay
                # Recompute per_slot slightly after trim fee and buy underweight slots
                cur_eq = max(0.0, cash + sum(q * maps[s][t] for s, q in pos.items()) - debt)
                per_slot = (cur_eq * leverage) / len(targets)
                for s in targets:
                    have_val = pos.get(s, 0.0) * maps[s][t]
                    diff = per_slot - have_val
                    if diff > 1.0:
                        if leverage == 1.0:
                            if cash > 1.0:
                                buy_amt = min(cash, diff)
                                pos[s] = pos.get(s, 0.0) + (buy_amt * (1.0 - fee)) / maps[s][t]
                                cash -= buy_amt
                                switches += 1
                        else:
                            if cash < diff:
                                need = diff - cash
                                debt += need
                                cash += need
                            pos[s] = pos.get(s, 0.0) + (diff * (1.0 - fee)) / maps[s][t]
                            cash -= diff
                            switches += 1

            cur_eq = max(0.0, cash + sum(q * maps[s][t] for s, q in pos.items()) - debt)

        peak = max(peak, cur_eq)
        dd_pct = ((peak - cur_eq) / peak * 100.0) if peak > 0 else 100.0
        max_dd_pct = max(max_dd_pct, dd_pct)
        eq_ts.append(t)
        eq_vals.append(cur_eq)

    days = max(1.0, (eq_ts[-1] - eq_ts[0]) / (1000.0 * 86400.0))
    final_eq = eq_vals[-1]
    net = final_eq - capital
    roi_pct = net / capital * 100.0
    cagr_pct = (((final_eq / capital) ** (365.25 / days)) - 1.0) * 100.0 if final_eq > 0 else -100.0

    # Compute 4-coin Buy & Hold benchmark over exact same window [warmup..end]
    bh_start_t = timestamps[warmup]
    bh_per = (capital / len(symbols)) * (1.0 - fee)
    bh_qty = {s: bh_per / maps[s][bh_start_t] for s in symbols}
    bh_vals = [sum(bh_qty[s] * maps[s][t] for s in symbols) for t in eq_ts]
    bh_peak = capital
    bh_mdd = 0.0
    for v in bh_vals:
        bh_peak = max(bh_peak, v)
        bh_mdd = max(bh_mdd, (bh_peak - v) / bh_peak * 100.0)
    bh_final = bh_vals[-1]
    bh_cagr = (((bh_final / capital) ** (365.25 / days)) - 1.0) * 100.0

    # Yearly breakdown
    by_year: dict[int, list[float]] = defaultdict(list)
    for t, v in zip(eq_ts, eq_vals):
        yr = datetime.fromtimestamp(t / 1000.0, tz=timezone.utc).year
        by_year[yr].append(v)

    yearly_rows: list[dict[str, object]] = []
    prev_end = capital
    for yr in sorted(by_year):
        vals = by_year[yr]
        start_v = prev_end
        end_v = vals[-1]
        yr_ret = ((end_v / start_v - 1.0) * 100.0) if start_v > 0 else 0.0
        yr_peak = start_v
        yr_dd = 0.0
        for v in vals:
            yr_peak = max(yr_peak, v)
            if yr_peak > 0:
                yr_dd = max(yr_dd, (yr_peak - v) / yr_peak * 100.0)
        yearly_rows.append(
            {
                "year": yr,
                "start_eq": start_v,
                "end_eq": end_v,
                "ret_pct": yr_ret,
                "max_dd_pct": yr_dd,
            }
        )
        prev_end = end_v

    return {
        "final_equity": final_eq,
        "net_profit": net,
        "roi_pct": roi_pct,
        "cagr_pct": cagr_pct,
        "avg_per_day_365": net / days,
        "avg_per_workday_250": (final_eq - capital) / (days / 365.25 * 250.0),
        "max_dd_pct": max_dd_pct,
        "switches": switches,
        "days": days,
        "yearly": yearly_rows,
        "bh_final": bh_final,
        "bh_roi_pct": (bh_final - capital) / capital * 100.0,
        "bh_cagr_pct": bh_cagr,
        "bh_max_dd_pct": bh_mdd,
        "leverage": leverage,
        "borrow_apr": borrow_apr,
        "total_interest": total_interest,
        "liq_count": liq_count,
        "liq_dates": liq_dates,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Crypto Spot Momentum Rotation (Top-K + BTC Filter) Backtest & Live Signal"
    )
    parser.add_argument("--symbols", nargs="+", default=list(DEFAULT_SYMBOLS))
    parser.add_argument("--safe-asset", default="PAXGUSDT", help="Safe-haven coin when BTC < EMA200")
    parser.add_argument("--top-k", type=int, default=2, help="Number of top coins to hold (default 2)")
    parser.add_argument("--rebal-days", type=int, default=7, help="Rebalance interval in days (default 7)")
    parser.add_argument(
        "--lookback",
        type=int,
        default=None,
        help="Optional single lookback days (default: Ensemble 20/30/45 days)",
    )
    parser.add_argument("--years", type=float, default=4.0)
    parser.add_argument("--capital", type=float, default=1000.0)
    parser.add_argument("--target-daily", type=float, default=30.0, help="Target daily profit in USD")
    parser.add_argument(
        "--leverage",
        type=float,
        default=1.0,
        help="Effective leverage: 1.0=Spot, e.g. 1.5=Cross Margin 1.5x",
    )
    parser.add_argument(
        "--borrow-apr",
        type=float,
        default=12.0,
        help="Annual USDT borrow interest %% for Cross Margin when --leverage > 1 (default 12.0)",
    )
    parser.add_argument("--fresh", action="store_true", help="Re-download latest Binance candles")
    args = parser.parse_args()

    if args.leverage < 1.0:
        raise SystemExit("--leverage must be >= 1.0")
    if args.borrow_apr < 0.0:
        raise SystemExit("--borrow-apr must be >= 0.0")

    symbols = [s.upper().strip() for s in args.symbols]
    if "BTCUSDT" not in symbols:
        raise SystemExit("BTCUSDT must be included in --symbols for the BTC regime filter")
    safe_asset = args.safe_asset.upper().strip()
    lookbacks = (args.lookback,) if args.lookback else DEFAULT_LOOKBACKS

    for sym in symbols:
        fetch_klines(sym, interval="4h", years=args.years, force=args.fresh)

    timestamps, maps, low_maps = load_aligned_ohlc_duckdb(symbols, interval="4h")
    btc_closes = [maps["BTCUSDT"][t] for t in timestamps]
    btc_ema = compute_ema(btc_closes, period=200)

    res = run_rotation_backtest(
        maps,
        symbols,
        timestamps,
        btc_ema,
        capital=args.capital,
        top_k=args.top_k,
        rebal_days=args.rebal_days,
        lookbacks_days=lookbacks,
        safe_asset=safe_asset,
        low_maps=low_maps,
        leverage=args.leverage,
        borrow_apr=args.borrow_apr,
    )

    lb_label = f"{args.lookback} วัน" if args.lookback else "Ensemble 20/30/45 วัน"
    mode_label = (
        "Spot 1x"
        if args.leverage == 1.0
        else f"Cross Margin {args.leverage:g}x | ดอก {args.borrow_apr:g}%/ปี"
    )
    print(
        f"=== Spot Momentum Rotation (Top-{args.top_k} + BTC EMA200 | {mode_label} | "
        f"{lb_label} | ปรับพอร์ตทุก {args.rebal_days} วัน) ==="
    )
    print(f"ช่วงทดสอบ: {res['days']:.0f} วัน | ทุนเริ่มต้น: ${args.capital:,.2f} | ค่าธรรมเนียม Spot: 0.1%/ข้าง")
    print("-" * 92)
    print(
        f"Rotation Top-{args.top_k} | เงินจบ ${res['final_equity']:>9,.2f} | "
        f"ROI {res['roi_pct']:>+7.1f}% | CAGR {res['cagr_pct']:>+5.1f}%/ปี | "
        f"MaxDD {res['max_dd_pct']:>4.1f}% | สลับ {res['switches']} ครั้ง"
    )
    bh_label = f"Buy & Hold {len(symbols)}ตัว"
    print(
        f"{bh_label:<14} | เงินจบ ${res['bh_final']:>9,.2f} | "
        f"ROI {res['bh_roi_pct']:>+7.1f}% | CAGR {res['bh_cagr_pct']:>+5.1f}%/ปี | "
        f"MaxDD {res['bh_max_dd_pct']:>4.1f}%"
    )
    if args.leverage > 1.0:
        liq_txt = f"{res['liq_count']} ครั้ง ({', '.join(res['liq_dates'])})" if res["liq_count"] else "0 ครั้ง"
        print(
            f"Margin Stats   | ดอกเบี้ยรวม ${res['total_interest']:>8,.2f} | "
            f"โดน Liquidate (ML<=1.10): {liq_txt}"
        )
        if res["liq_count"] or args.leverage > 1.5:
            print(
                f"  [คำเตือน] ใช้ Leverage {args.leverage:g}x เสี่ยงสูงเกินไป "
                "(เพดานแนะนำสำหรับ Cross Margin Rotation คือไม่เกิน 1.5x)"
            )

    print("\n--- ผลตอบแทนรายปี (Year-by-Year) ---")
    print("  ปี    | ทุนต้นปี     | เงินปลายปี    | กำไรปีนั้น   | Max DD ปีนั้น")
    print("  " + "-" * 65)
    for row in res["yearly"]:
        print(
            f"  {row['year']}  | ${row['start_eq']:>10,.2f} | ${row['end_eq']:>10,.2f} | "
            f"{row['ret_pct']:>+8.1f}%   | {row['max_dd_pct']:>6.1f}%"
        )

    # Capital Math for target daily profit
    cagr = float(res["cagr_pct"]) / 100.0
    cons_cagr = cagr * 0.70  # 30% safety haircut
    annual_365 = args.target_daily * 365.0
    annual_250 = args.target_daily * 250.0

    print(f"\n--- คำนวณเงินต้นที่ต้องใช้สำหรับเป้าหมายเฉลี่ย ${args.target_daily:,.0f}/วัน ---")
    if cagr > 0:
        cap_bt_365 = annual_365 / cagr
        cap_cons_365 = annual_365 / cons_cagr
        cap_cons_250 = annual_250 / cons_cagr
        print(f"  1) อ้างอิงผล Backtest จริง (CAGR {res['cagr_pct']:.1f}%/ปี):")
        print(
            f"     • เฉลี่ยทุกวัน (${annual_365:,.0f}/ปี) -> ต้องใช้พอร์ต ${cap_bt_365:,.0f} "
            f"(เพิ่มจาก ${args.capital:,.0f} อีก ${max(0.0, cap_bt_365 - args.capital):,.0f})"
        )
        print(f"  2) แบบเผื่อปลอดภัย ลดความคาดหวังลง 30% (คิดที่ {cons_cagr*100:.1f}%/ปี — แนะนำยึดตัวนี้):")
        print(
            f"     • เฉลี่ยวันทำการ 250 วัน (${annual_250:,.0f}/ปี) -> ต้องใช้พอร์ต ${cap_cons_250:,.0f} "
            f"(เพิ่มจาก ${args.capital:,.0f} อีก ${max(0.0, cap_cons_250 - args.capital):,.0f})"
        )
        print(
            f"     • เฉลี่ยทุกวัน 365 วัน   (${annual_365:,.0f}/ปี) -> ต้องใช้พอร์ต ${cap_cons_365:,.0f} "
            f"(เพิ่มจาก ${args.capital:,.0f} อีก ${max(0.0, cap_cons_365 - args.capital):,.0f})"
        )

    # Live Signal for THIS week
    last_idx = len(timestamps) - 1
    last_t = timestamps[last_idx]
    last_dt = datetime.fromtimestamp(last_t / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    btc_px = maps["BTCUSDT"][last_t]
    btc_ema_val = float(btc_ema[last_idx])
    btc_bull = btc_px > btc_ema_val

    scores, details = calc_momentum_scores(maps, symbols, timestamps, last_idx, lookbacks)
    targets = select_targets(scores, btc_bull, args.top_k, safe_asset)

    print(f"\n=== สัญญาณสัปดาห์นี้ (อัปเดตล่าสุด {last_dt}) ===")
    regime_txt = "ขาขึ้น (BTC > EMA200 -> ถือ Top-2 เหรียญบวก)" if btc_bull else f"ขาลง/ป้องกันตัว (BTC <= EMA200 -> หนีเข้า {safe_asset} หรือ USDT)"
    print(f"สภาวะตลาด BTC : ${btc_px:,.2f} vs EMA200 ${btc_ema_val:,.2f} -> {regime_txt}")
    print("\n  เหรียญ     | ราคาปัจจุบัน   |   20 วัน |   30 วัน |   45 วัน |  คะแนนเฉลี่ย")
    print("  " + "-" * 72)
    for s in sorted(symbols, key=lambda x: scores[x], reverse=True):
        d = details[s]
        if len(lookbacks) == 1:
            lb_k = lookbacks[0]
            print(f"  {s:<10} | ${maps[s][last_t]:>11,.2f} | {d[lb_k]*100:>+6.1f}% |      --  |      --  | {scores[s]*100:>+7.1f}%")
        else:
            print(
                f"  {s:<10} | ${maps[s][last_t]:>11,.2f} | "
                f"{d[20]*100:>+6.1f}% | {d[30]*100:>+6.1f}% | {d[45]*100:>+6.1f}% | {scores[s]*100:>+7.1f}%"
            )

    print("\n  ==> คำแนะนำจัดพอร์ตสัปดาห์นี้:")
    if not targets:
        if args.leverage > 1.0:
            print(
                f"      ขายเหรียญทั้งหมด + กด Repay คืนหนี้ USDT ให้เป็น 0 แล้วถือเงินสด USDT 100% "
                f"(${args.capital:,.2f}) — ยังไม่มีตัวไหนโมเมนตัมเป็นบวก (หยุดดอกเบี้ย)"
            )
        else:
            print(f"      ถือเงินสด USDT 100% (${args.capital:,.2f}) — ยังไม่มีตัวไหนโมเมนตัมเป็นบวก")
    else:
        pct = 100.0 / len(targets)
        gross_amt = args.capital * args.leverage
        if args.leverage > 1.0:
            borrow_amt = args.capital * (args.leverage - 1.0)
            init_ml = args.leverage / (args.leverage - 1.0)
            print(
                f"      [Cross Margin {args.leverage:g}x] ทุนจริง ${args.capital:,.2f} | "
                f"Borrow เพิ่ม ${borrow_amt:,.2f} | ยอดซื้อรวม ${gross_amt:,.2f} | "
                f"Margin Level เริ่มต้น {init_ml:.2f}"
            )
        amt = gross_amt / len(targets)
        for s in targets:
            qty = amt / maps[s][last_t]
            print(f"      • {s:<10}: {pct:.0f}% (${amt:,.2f} ≈ {qty:.6f} {s.replace('USDT', '')})")


if __name__ == "__main__":
    main()
