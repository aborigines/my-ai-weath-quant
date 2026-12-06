#!/usr/bin/env python3
"""Realistic Spot Grid Bot backtester (Static & Trailing Geometric Grid, 0.1% spot fee)."""

from __future__ import annotations

import argparse
from pathlib import Path

from fetch_binance import fetch_klines, load_candles


def _build_geometric_grid(
    center_price: float,
    range_pct: float,
    grids: int,
    total_equity: float,
    fee: float,
) -> tuple[float, float, list[float], list[float], list[float], float]:
    """Build geometric grid levels and allocate cash/coin slots around center_price."""
    lower = center_price * (1.0 - range_pct)
    upper = center_price * (1.0 + range_pct)
    ratio = (upper / lower) ** (1.0 / grids)
    levels = [lower * (ratio ** i) for i in range(grids + 1)]

    # Each grid interval [levels[i], levels[i+1]] gets an equal USDT budget.
    # Intervals whose upper boundary is above center_price hold coin bought at center_price;
    # intervals below hold USDT ready to buy when price drops to levels[i].
    slot_usdt = total_equity / grids
    cash = 0.0
    slot_coins = [0.0] * grids
    slot_cash = [0.0] * grids

    for i in range(grids):
        if levels[i + 1] > center_price:
            slot_coins[i] = (slot_usdt * (1.0 - fee)) / center_price
        else:
            slot_cash[i] = slot_usdt
            cash += slot_usdt

    return lower, upper, levels, slot_cash, slot_coins, cash


def run_spot_grid(
    candles: list[dict[str, object]],
    capital: float = 1000.0,
    range_pct: float = 0.35,
    grids: int = 30,
    fee: float = 0.001,
    trailing: bool = False,
) -> dict[str, object]:
    """Simulate a Spot Grid Bot on OHLC candles."""
    if len(candles) < 10:
        raise ValueError("Need at least 10 candles")

    p0 = float(candles[0]["close"])
    lower, upper, levels, slot_cash, slot_coins, cash = _build_geometric_grid(
        p0, range_pct, grids, capital, fee
    )
    coin_qty = sum(slot_coins)

    fills = 0
    realized_grid_profit = 0.0
    out_of_range_bars = 0
    peak_eq = capital
    max_dd_pct = 0.0

    timestamps: list[int] = []
    equities: list[float] = []

    for c in candles:
        o = float(c["open"])
        h = float(c["high"])
        l = float(c["low"])
        cl = float(c["close"])

        # Order of intra-bar path: bullish bar visits low first, bearish visits high first
        segments = [(o, l), (l, h), (h, cl)] if cl >= o else [(o, h), (h, l), (l, cl)]

        for p_start, p_end in segments:
            if p_end < p_start:
                # Price moving down: check buy triggers at levels[i] for slots holding cash
                for i in range(grids - 1, -1, -1):
                    buy_px = levels[i]
                    if slot_cash[i] > 0.0 and p_end <= buy_px <= p_start:
                        usdt_spent = slot_cash[i]
                        bought = (usdt_spent * (1.0 - fee)) / buy_px
                        cash -= usdt_spent
                        coin_qty += bought
                        slot_cash[i] = 0.0
                        slot_coins[i] = bought
                        fills += 1
            elif p_end > p_start:
                # Price moving up: check sell triggers at levels[i+1] for slots holding coin
                for i in range(grids):
                    sell_px = levels[i + 1]
                    if slot_coins[i] > 0.0 and p_start <= sell_px <= p_end:
                        sold_qty = slot_coins[i]
                        usdt_got = sold_qty * sell_px * (1.0 - fee)
                        buy_cost = sold_qty * levels[i] / (1.0 - fee) if levels[i] > 0 else usdt_got
                        realized_grid_profit += max(0.0, usdt_got - buy_cost)
                        coin_qty -= sold_qty
                        cash += usdt_got
                        slot_coins[i] = 0.0
                        slot_cash[i] = usdt_got
                        fills += 1

        if cl < lower or cl > upper:
            out_of_range_bars += 1
            if trailing:
                # Re-center grid around close price with realistic rebalancing fee
                cur_eq_before = cash + coin_qty * cl
                # Estimate target coin weight in new grid (~50% above center)
                _, _, new_levels, new_slot_cash, new_slot_coins, new_cash = _build_geometric_grid(
                    cl, range_pct, grids, cur_eq_before, 0.0
                )
                target_coin = sum(new_slot_coins)
                delta_coin = abs(target_coin - coin_qty)
                rebal_fee = delta_coin * cl * fee
                net_eq = max(0.0, cur_eq_before - rebal_fee)
                lower, upper, levels, slot_cash, slot_coins, cash = _build_geometric_grid(
                    cl, range_pct, grids, net_eq, 0.0
                )
                # Ensure exact accounting after fee deduction
                coin_qty = sum(slot_coins)
                cash = net_eq - coin_qty * cl

        eq = cash + coin_qty * cl
        peak_eq = max(peak_eq, eq)
        dd_pct = ((peak_eq - eq) / peak_eq * 100.0) if peak_eq > 0 else 0.0
        max_dd_pct = max(max_dd_pct, dd_pct)

        timestamps.append(int(c["ts"]))
        equities.append(eq)

    days = max(1.0, (timestamps[-1] - timestamps[0]) / (1000.0 * 86400.0))
    final_eq = equities[-1]
    net_profit = final_eq - capital
    roi_pct = (net_profit / capital) * 100.0
    cagr_pct = (((final_eq / capital) ** (365.25 / days)) - 1.0) * 100.0 if final_eq > 0 else -100.0

    return {
        "final_equity": final_eq,
        "net_profit": net_profit,
        "roi_pct": roi_pct,
        "cagr_pct": cagr_pct,
        "avg_per_day": net_profit / days,
        "max_dd_pct": max_dd_pct,
        "fills": fills,
        "realized_grid_profit": realized_grid_profit,
        "out_of_range_pct": out_of_range_bars / len(candles) * 100.0,
        "days": days,
        "timestamps": timestamps,
        "equities": equities,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Backtest Spot Grid Bot on Binance 4h candles")
    parser.add_argument("--symbol", default="BTCUSDT")
    parser.add_argument("--interval", default="4h")
    parser.add_argument("--years", type=float, default=4.0)
    parser.add_argument("--capital", type=float, default=1000.0)
    parser.add_argument("--range-pct", type=float, default=0.35, help="Grid range ±%% (e.g. 0.35 = ±35%%)")
    parser.add_argument("--grids", type=int, default=30)
    parser.add_argument("--trailing", action="store_true", help="Re-center grid when price exits range")
    args = parser.parse_args()

    fetch_klines(args.symbol, interval=args.interval, years=args.years)
    candles = load_candles(args.symbol, interval=args.interval)
    res = run_spot_grid(
        candles,
        capital=args.capital,
        range_pct=args.range_pct,
        grids=args.grids,
        trailing=args.trailing,
    )
    mode = f"Trailing ±{args.range_pct*100:.0f}%" if args.trailing else f"Static ±{args.range_pct*100:.0f}%"
    print(f"=== Spot Grid ({args.symbol.upper()} | {mode}, {args.grids} grids | {res['days']:.0f} days) ===")
    print(
        f"Capital: ${args.capital:,.0f} -> Final: ${res['final_equity']:,.2f} | "
        f"Net: {res['net_profit']:+,.2f} ({res['roi_pct']:+.1f}%) | "
        f"CAGR: {res['cagr_pct']:+.1f}% | Avg/day: ${res['avg_per_day']:+.2f} | "
        f"MaxDD: {res['max_dd_pct']:.1f}% | Fills: {res['fills']:,}"
    )


if __name__ == "__main__":
    main()
