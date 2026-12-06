#!/usr/bin/env python3
"""Quant Trend Breakout backtester (Python port of XAU_Quant_DualRegime v2.00 Trend Engine)."""

from __future__ import annotations

import argparse
from fetch_binance import fetch_klines, load_candles


def _compute_indicators(
    candles: list[dict[str, object]],
    ema_period: int = 200,
    atr_period: int = 14,
    er_period: int = 20,
) -> tuple[list[float | None], list[float | None], list[float | None]]:
    """Pre-compute EMA, Wilder ATR, and Kaufman Efficiency Ratio for closed bars."""
    n = len(candles)
    closes = [float(c["close"]) for c in candles]
    highs = [float(c["high"]) for c in candles]
    lows = [float(c["low"]) for c in candles]

    ema: list[float | None] = [None] * n
    k = 2.0 / (ema_period + 1)
    if n >= ema_period:
        ema[ema_period - 1] = sum(closes[:ema_period]) / ema_period
        for i in range(ema_period, n):
            ema[i] = closes[i] * k + float(ema[i - 1]) * (1.0 - k)

    tr = [0.0] * n
    tr[0] = highs[0] - lows[0]
    for i in range(1, n):
        tr[i] = max(
            highs[i] - lows[i],
            abs(highs[i] - closes[i - 1]),
            abs(lows[i] - closes[i - 1]),
        )

    atr: list[float | None] = [None] * n
    if n >= atr_period:
        atr[atr_period - 1] = sum(tr[:atr_period]) / atr_period
        for i in range(atr_period, n):
            atr[i] = (float(atr[i - 1]) * (atr_period - 1) + tr[i]) / atr_period

    er: list[float | None] = [None] * n
    for i in range(er_period, n):
        net_chg = abs(closes[i] - closes[i - er_period])
        sum_moves = sum(abs(closes[j] - closes[j - 1]) for j in range(i - er_period + 1, i + 1))
        er[i] = (net_chg / sum_moves) if sum_moves > 1e-12 else 0.0

    return ema, atr, er


def run_trend_backtest(
    candles: list[dict[str, object]],
    capital: float = 1000.0,
    allow_short: bool = False,
    risk_pct: float = 1.0,
    max_leverage: float = 1.0,
    fee: float = 0.001,
    donchian_period: int = 20,
    min_er: float = 0.40,
    ema_period: int = 200,
    atr_period: int = 14,
    sl_atr_mult: float = 2.0,
    be_atr_mult: float = 1.5,
    trail_atr_mult: float = 2.2,
    tight_at_atr: float = 3.0,
    tight_trail_atr: float = 1.2,
) -> dict[str, object]:
    """Simulate Donchian(20) Breakout + Kaufman ER(20) + EMA(200) + Breakeven + Step Trailing."""
    ema, atr, er = _compute_indicators(candles, ema_period=ema_period, atr_period=atr_period, er_period=20)
    warmup = max(ema_period, atr_period, donchian_period + 2, 22)

    balance = capital
    peak_eq = capital
    max_dd_pct = 0.0

    pos_dir = 0  # +1 Long, -1 Short, 0 Flat
    qty = 0.0
    entry_px = 0.0
    sl_px = 0.0
    entry_fee = 0.0

    trades = 0
    wins = 0
    gross_profit = 0.0
    gross_loss = 0.0

    timestamps: list[int] = []
    equities: list[float] = []

    for i in range(len(candles)):
        c = candles[i]
        o = float(c["open"])
        h = float(c["high"])
        l = float(c["low"])
        cl = float(c["close"])

        # 1. Manage existing position on current bar
        if pos_dir != 0:
            atr_prev = atr[i - 1]
            # Conservative SL check first
            hit_sl = (pos_dir == 1 and l <= sl_px) or (pos_dir == -1 and h >= sl_px)
            if hit_sl:
                exit_px = sl_px
                exit_fee = qty * exit_px * fee
                raw_pnl = (exit_px - entry_px) * qty if pos_dir == 1 else (entry_px - exit_px) * qty
                net_pnl = raw_pnl - entry_fee - exit_fee
                balance += raw_pnl - exit_fee
                trades += 1
                if net_pnl > 0:
                    wins += 1
                    gross_profit += net_pnl
                else:
                    gross_loss += abs(net_pnl)
                pos_dir = 0
                qty = 0.0
            elif atr_prev is not None and atr_prev > 0.0:
                # Update Breakeven and Step-Tightening Trailing Stop at bar close
                profit_dist = (cl - entry_px) if pos_dir == 1 else (entry_px - cl)
                trail_dist = (
                    atr_prev * tight_trail_atr
                    if (tight_at_atr > 0.0 and profit_dist >= atr_prev * tight_at_atr)
                    else (atr_prev * trail_atr_mult)
                )
                if pos_dir == 1:
                    target_sl = sl_px
                    if be_atr_mult > 0.0 and profit_dist >= atr_prev * be_atr_mult:
                        target_sl = max(target_sl, entry_px * (1.0 + fee * 2.2))
                    if profit_dist >= atr_prev:
                        target_sl = max(target_sl, cl - trail_dist)
                    if target_sl < cl:
                        sl_px = max(sl_px, target_sl)
                else:
                    target_sl = sl_px
                    if be_atr_mult > 0.0 and profit_dist >= atr_prev * be_atr_mult:
                        target_sl = min(target_sl, entry_px * (1.0 - fee * 2.2))
                    if profit_dist >= atr_prev:
                        target_sl = min(target_sl, cl + trail_dist)
                    if target_sl > cl:
                        sl_px = min(sl_px, target_sl)

        # 2. Check new entry on closed bar signal (execute at next bar open -> check signal at i-1, fill at i open)
        if pos_dir == 0 and i >= warmup and balance > 0.0:
            sig_idx = i - 1
            atr_v = atr[sig_idx]
            er_v = er[sig_idx]
            ema_v = ema[sig_idx]
            prev_close = float(candles[sig_idx]["close"])

            if atr_v is not None and er_v is not None and ema_v is not None and atr_v > 0.0 and er_v >= min_er:
                window_start = sig_idx - donchian_period
                d_high = max(float(candles[j]["high"]) for j in range(window_start, sig_idx))
                d_low = min(float(candles[j]["low"]) for j in range(window_start, sig_idx))

                signal = 0
                if prev_close > d_high and prev_close > ema_v:
                    signal = 1
                elif allow_short and prev_close < d_low and prev_close < ema_v:
                    signal = -1

                if signal != 0:
                    sl_dist = atr_v * sl_atr_mult
                    risk_amt = balance * (risk_pct / 100.0)
                    raw_qty = risk_amt / sl_dist
                    max_qty = (balance * max_leverage) / o
                    qty = min(raw_qty, max_qty)
                    if qty * o > 5.0:
                        pos_dir = signal
                        entry_px = o
                        entry_fee = qty * entry_px * fee
                        balance -= entry_fee
                        sl_px = (entry_px - sl_dist) if signal == 1 else (entry_px + sl_dist)

        # Mark-to-market equity
        unrealized = 0.0
        if pos_dir == 1:
            unrealized = (cl - entry_px) * qty
        elif pos_dir == -1:
            unrealized = (entry_px - cl) * qty

        eq = max(0.0, balance + unrealized)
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
    pf = (gross_profit / gross_loss) if gross_loss > 0 else (99.0 if gross_profit > 0 else 0.0)
    win_rate = (wins / trades * 100.0) if trades > 0 else 0.0

    return {
        "final_equity": final_eq,
        "net_profit": net_profit,
        "roi_pct": roi_pct,
        "cagr_pct": cagr_pct,
        "avg_per_day": net_profit / days,
        "max_dd_pct": max_dd_pct,
        "trades": trades,
        "win_rate": win_rate,
        "profit_factor": pf,
        "days": days,
        "timestamps": timestamps,
        "equities": equities,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Backtest Quant Trend Breakout on Binance 4h candles")
    parser.add_argument("--symbol", default="BTCUSDT")
    parser.add_argument("--interval", default="4h")
    parser.add_argument("--years", type=float, default=4.0)
    parser.add_argument("--capital", type=float, default=1000.0)
    parser.add_argument("--futures", action="store_true", help="Enable Short + max 3x leverage + 0.05% fee")
    parser.add_argument("--risk", type=float, default=1.0, help="Risk %% per trade")
    args = parser.parse_args()

    fetch_klines(args.symbol, interval=args.interval, years=args.years)
    candles = load_candles(args.symbol, interval=args.interval)
    res = run_trend_backtest(
        candles,
        capital=args.capital,
        allow_short=args.futures,
        risk_pct=args.risk,
        max_leverage=3.0 if args.futures else 1.0,
        fee=0.0005 if args.futures else 0.001,
    )
    mode = "Futures (L+S, max 3x)" if args.futures else "Spot (Long-Only 1x)"
    print(f"=== Trend Breakout ({args.symbol.upper()} | {mode} | {res['days']:.0f} days) ===")
    print(
        f"Capital: ${args.capital:,.0f} -> Final: ${res['final_equity']:,.2f} | "
        f"Net: {res['net_profit']:+,.2f} ({res['roi_pct']:+.1f}%) | "
        f"CAGR: {res['cagr_pct']:+.1f}% | Avg/day: ${res['avg_per_day']:+.2f} | "
        f"MaxDD: {res['max_dd_pct']:.1f}% | Trades: {res['trades']} | Win: {res['win_rate']:.1f}% | PF: {res['profit_factor']:.2f}"
    )


if __name__ == "__main__":
    main()
