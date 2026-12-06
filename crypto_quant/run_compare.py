#!/usr/bin/env python3
"""Compare Buy & Hold vs Spot Grid vs Quant Trend Breakout across Crypto assets on Binance 4h data."""

from __future__ import annotations

import argparse

from backtest_grid import run_spot_grid
from backtest_trend import run_trend_backtest
from fetch_binance import DEFAULT_SYMBOLS, fetch_klines, load_candles


def calc_buy_and_hold(candles: list[dict[str, object]], capital: float, fee: float = 0.001) -> dict[str, object]:
    p0 = float(candles[0]["close"])
    qty = (capital * (1.0 - fee)) / p0
    peak = capital
    max_dd_pct = 0.0
    timestamps: list[int] = []
    equities: list[float] = []
    for c in candles:
        eq = qty * float(c["close"])
        peak = max(peak, eq)
        max_dd_pct = max(max_dd_pct, (peak - eq) / peak * 100.0)
        timestamps.append(int(c["ts"]))
        equities.append(eq)

    days = max(1.0, (timestamps[-1] - timestamps[0]) / (1000.0 * 86400.0))
    final_eq = equities[-1]
    net = final_eq - capital
    return {
        "final_equity": final_eq,
        "net_profit": net,
        "roi_pct": net / capital * 100.0,
        "cagr_pct": (((final_eq / capital) ** (365.25 / days)) - 1.0) * 100.0,
        "avg_per_day": net / days,
        "max_dd_pct": max_dd_pct,
        "days": days,
        "timestamps": timestamps,
        "equities": equities,
    }


def aggregate_portfolio(results: list[dict[str, object]], capital: float) -> dict[str, object]:
    """Combine equal-weight asset equity curves over common timestamps."""
    maps = [dict(zip(r["timestamps"], r["equities"])) for r in results]
    common_ts = sorted(set.intersection(*(set(m.keys()) for m in maps)))
    n = len(results)
    port_eq = [sum(m[ts] for m in maps) / n for ts in common_ts]

    peak = capital
    max_dd_pct = 0.0
    for eq in port_eq:
        peak = max(peak, eq)
        max_dd_pct = max(max_dd_pct, (peak - eq) / peak * 100.0)

    days = max(1.0, (common_ts[-1] - common_ts[0]) / (1000.0 * 86400.0))
    final_eq = port_eq[-1]
    net = final_eq - capital
    return {
        "final_equity": final_eq,
        "net_profit": net,
        "roi_pct": net / capital * 100.0,
        "cagr_pct": (((final_eq / capital) ** (365.25 / days)) - 1.0) * 100.0,
        "avg_per_day": net / days,
        "max_dd_pct": max_dd_pct,
        "days": days,
    }


def print_row(name: str, r: dict[str, object], extra: str = "") -> None:
    print(
        f"  {name:<32} | ${r['final_equity']:>8,.2f} | "
        f"{r['roi_pct']:>+7.1f}% | {r['cagr_pct']:>+6.1f}%/yr | "
        f"${r['avg_per_day']:>+6.2f}/วัน | DD {r['max_dd_pct']:>5.1f}% | {extra}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare Crypto Quant Strategies on real Binance 4h data")
    parser.add_argument("--symbols", nargs="+", default=list(DEFAULT_SYMBOLS))
    parser.add_argument("--interval", default="4h")
    parser.add_argument("--years", type=float, default=4.0)
    parser.add_argument("--capital", type=float, default=1000.0)
    parser.add_argument("--force", action="store_true", help="Force re-download from Binance")
    args = parser.parse_args()

    cap = args.capital
    bh_list: list[dict[str, object]] = []
    grid_static_list: list[dict[str, object]] = []
    grid_trail_list: list[dict[str, object]] = []
    trend_spot_list: list[dict[str, object]] = []
    trend_fut_list: list[dict[str, object]] = []

    print(f"=== Crypto Quant Backtest (Binance {args.interval} | ~{args.years:g} ปี | ทุนเริ่มต้น ${cap:,.0f}) ===")

    for sym in args.symbols:
        fetch_klines(sym, interval=args.interval, years=args.years, force=args.force)
        candles = load_candles(sym, interval=args.interval)

        bh = calc_buy_and_hold(candles, cap)
        g_stat = run_spot_grid(candles, capital=cap, range_pct=0.35, grids=30, fee=0.001, trailing=False)
        g_trail = run_spot_grid(candles, capital=cap, range_pct=0.30, grids=30, fee=0.001, trailing=True)
        t_spot = run_trend_backtest(candles, capital=cap, allow_short=False, risk_pct=1.0, max_leverage=1.0, fee=0.001)
        t_fut = run_trend_backtest(candles, capital=cap, allow_short=True, risk_pct=1.5, max_leverage=3.0, fee=0.0005)

        bh_list.append(bh)
        grid_static_list.append(g_stat)
        grid_trail_list.append(g_trail)
        trend_spot_list.append(t_spot)
        trend_fut_list.append(t_fut)

        print(f"\n[{sym.upper()}] {candles[0]['dt']} -> {candles[-1]['dt']} ({len(candles):,} แท่ง / {bh['days']:.0f} วัน)")
        print("  กลยุทธ์                           | เงินจบ     | ROI รวม  | เฉลี่ย/ปี   | เฉลี่ย/วัน  | MaxDD   | รายละเอียด")
        print("  " + "-" * 108)
        print_row("1. Buy & Hold (ถือยาว)", bh, "ถือ Spot 100%")
        print_row("2. Spot Grid (นิ่ง ±35%, 30 กริด)", g_stat, f"Fills={g_stat['fills']:,} | หลุดกรอบ {g_stat['out_of_range_pct']:.0f}%")
        print_row("3. Spot Grid (เลื่อนตาม ±30%)", g_trail, f"Fills={g_trail['fills']:,} | GridProfit=${g_trail['realized_grid_profit']:,.0f}")
        print_row("4. Trend Breakout (Spot 1x)", t_spot, f"{t_spot['trades']} ไม้ | Win {t_spot['win_rate']:.0f}% | PF {t_spot['profit_factor']:.2f}")
        print_row("5. Trend Breakout (Futures 3x)", t_fut, f"{t_fut['trades']} ไม้ | Win {t_fut['win_rate']:.0f}% | PF {t_fut['profit_factor']:.2f}")

    if len(args.symbols) > 1:
        n_sym = len(args.symbols)
        print(f"\n=== พอร์ตกระจายความเสี่ยง {n_sym} เหรียญเท่ากัน (รวมทุน ${cap:,.0f} แบ่งลงเหรียญละ ${cap/n_sym:,.0f}) ===")
        print("  พอร์ต                             | เงินจบ     | ROI รวม  | เฉลี่ย/ปี   | เฉลี่ย/วัน  | MaxDD   | หมายเหตุ")
        print("  " + "-" * 108)
        for label, lst, note in [
            (f"Buy & Hold ({n_sym} เหรียญ)", bh_list, f"ถือกระจาย {n_sym} ตัว"),
            (f"Spot Grid นิ่ง ±35% ({n_sym} เหรียญ)", grid_static_list, "Spot 100% ไม่ล้างพอร์ต"),
            ("Spot Grid Trailing ±30%", grid_trail_list, "Spot 100% เลื่อนกรอบตาม"),
            ("Trend Breakout Spot 1x", trend_spot_list, "Long-only ไม่มี Leverage"),
            ("Trend Breakout Futures 3x", trend_fut_list, "Long+Short Risk 1.5%/ไม้"),
        ]:
            agg = aggregate_portfolio(lst, cap)
            print_row(label, agg, note)


if __name__ == "__main__":
    main()
