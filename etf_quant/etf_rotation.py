#!/usr/bin/env python3
"""US ETF Monthly Dual Momentum Rotation (Top-K + VTI SMA200 Filter + SGOV Cash Hurdle)."""

from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime

from duckdb_store import load_prices_map_duckdb
from fetch_yahoo import DEFAULT_SYMBOLS, fetch_yahoo_daily

DEFAULT_LOOKBACKS = (21, 63, 126)  # ~1M, 3M, 6M trading days


def compute_sma(values: list[float], period: int) -> list[float | None]:
    n = len(values)
    sma: list[float | None] = [None] * n
    if n < period:
        return sma
    running = sum(values[:period])
    sma[period - 1] = running / period
    for i in range(period, n):
        running += values[i] - values[i - period]
        sma[i] = running / period
    return sma


def calc_momentum_scores(
    adj_maps: dict[str, dict[str, float]],
    symbols: list[str],
    dates: list[str],
    idx: int,
    lookbacks: tuple[int, ...],
) -> tuple[dict[str, float], dict[str, dict[int, float]]]:
    """Return ({symbol: ensemble_return}, {symbol: {lookback_days: return}}) skipping newer ETFs during warmup."""
    scores: dict[str, float] = {}
    details: dict[str, dict[int, float]] = {}
    d_now = dates[idx]
    for s in symbols:
        mp = adj_maps.get(s, {})
        if d_now not in mp:
            continue
        per_lb: dict[int, float] = {}
        ok = True
        for lb in lookbacks:
            d_prev = dates[idx - lb]
            if d_prev not in mp:
                ok = False
                break
            per_lb[lb] = (mp[d_now] / mp[d_prev]) - 1.0
        if not ok:
            continue
        details[s] = per_lb
        scores[s] = sum(per_lb.values()) / len(per_lb)
    return scores, details


def select_target_weights(
    scores: dict[str, float],
    regime_bull: bool,
    top_k: int,
    cash_asset: str,
    defensive_assets: set[str],
) -> dict[str, float]:
    """Select target weights across Top-K qualifiers; unfilled slots park in cash_asset (SGOV)."""
    hurdle = scores.get(cash_asset, 0.0)
    candidates = [
        (s, sc)
        for s, sc in sorted(scores.items(), key=lambda x: x[1], reverse=True)
        if s != cash_asset and sc > hurdle and sc > 0.0
    ]
    if not regime_bull:
        candidates = [(s, sc) for s, sc in candidates if s in defensive_assets]

    chosen = [s for s, _ in candidates[:top_k]]
    weights: dict[str, float] = {}
    slot_w = 1.0 / max(1, top_k)
    for s in chosen:
        weights[s] = slot_w
    rem = 1.0 - sum(weights.values())
    if rem > 1e-6:
        weights[cash_asset] = rem
    return weights


def _eval_buy_and_hold(
    adj_maps: dict[str, dict[str, float]],
    symbol: str,
    eval_dates: list[str],
    capital: float,
    fee: float,
) -> dict[str, object] | None:
    sub = [d for d in eval_dates if d in adj_maps.get(symbol, {})]
    if len(sub) < 2:
        return None
    d0 = sub[0]
    qty = (capital * (1.0 - fee)) / adj_maps[symbol][d0]
    peak = capital
    mdd = 0.0
    final_eq = capital
    for d in sub:
        eq = qty * adj_maps[symbol][d]
        peak = max(peak, eq)
        mdd = max(mdd, (peak - eq) / peak * 100.0)
        final_eq = eq
    days = max(1.0, (datetime.strptime(sub[-1], "%Y-%m-%d") - datetime.strptime(d0, "%Y-%m-%d")).days)
    roi = (final_eq - capital) / capital * 100.0
    cagr = (((final_eq / capital) ** (365.25 / days)) - 1.0) * 100.0
    return {"final": final_eq, "roi": roi, "cagr": cagr, "mdd": mdd, "start": d0}


def _eval_equal_rebalance(
    adj_maps: dict[str, dict[str, float]],
    symbols: list[str],
    eval_dates: list[str],
    rebal_date_set: set[str],
    capital: float,
    fee: float,
) -> dict[str, float]:
    cash = capital
    pos: dict[str, float] = {}
    peak = capital
    mdd = 0.0
    w = 1.0 / len(symbols)
    cur_eq = capital

    for d in eval_dates:
        cur_eq = cash + sum(q * adj_maps[s][d] for s, q in pos.items())
        if d in rebal_date_set:
            for s in symbols:
                have = pos.get(s, 0.0) * adj_maps[s][d]
                diff = cur_eq * w - have
                if diff < -1.0:
                    sq = (-diff) / adj_maps[s][d]
                    pos[s] -= sq
                    cash += sq * adj_maps[s][d] * (1.0 - fee)
            cur_eq = cash + sum(q * adj_maps[s][d] for s, q in pos.items())
            for s in symbols:
                have = pos.get(s, 0.0) * adj_maps[s][d]
                diff = cur_eq * w - have
                if diff > 1.0 and cash > 1.0:
                    ba = min(cash, diff)
                    pos[s] = pos.get(s, 0.0) + (ba * (1.0 - fee)) / adj_maps[s][d]
                    cash -= ba
            cur_eq = cash + sum(q * adj_maps[s][d] for s, q in pos.items())
        peak = max(peak, cur_eq)
        mdd = max(mdd, (peak - cur_eq) / peak * 100.0)

    days = max(1.0, (datetime.strptime(eval_dates[-1], "%Y-%m-%d") - datetime.strptime(eval_dates[0], "%Y-%m-%d")).days)
    roi = (cur_eq - capital) / capital * 100.0
    cagr = (((cur_eq / capital) ** (365.25 / days)) - 1.0) * 100.0
    return {"final": cur_eq, "roi": roi, "cagr": cagr, "mdd": mdd}


def run_etf_rotation(
    adj_maps: dict[str, dict[str, float]],
    symbols: list[str],
    dates: list[str],
    regime_sma: list[float | None],
    regime_symbol: str = "VTI",
    cash_asset: str = "SGOV",
    defensive_assets: set[str] | None = None,
    start_date: str = "2022-01-01",
    capital: float = 1000.0,
    top_k: int = 2,
    lookbacks: tuple[int, ...] = DEFAULT_LOOKBACKS,
    fee: float = 0.0005,
) -> dict[str, object]:
    def_set = defensive_assets if defensive_assets is not None else {"GLD", "TLT"}
    warmup = max(max(lookbacks), 200)

    eval_indices = [i for i in range(warmup, len(dates)) if dates[i] >= start_date]
    if not eval_indices:
        raise SystemExit(f"No trading dates >= {start_date} after {warmup}-bar warmup")

    eval_dates = [dates[i] for i in eval_indices]
    rebal_date_set: set[str] = set()
    prev_ym = ""
    for d in eval_dates:
        ym = d[:7]
        if ym != prev_ym:
            rebal_date_set.add(d)
            prev_ym = ym

    cash = capital
    pos: dict[str, float] = {}
    peak = capital
    max_dd_pct = 0.0
    switches = 0
    eq_dates: list[str] = []
    eq_vals: list[float] = []

    for i in eval_indices:
        d = dates[i]
        cur_eq = cash + sum(q * adj_maps[s][d] for s, q in pos.items())

        if d in rebal_date_set:
            scores, _ = calc_momentum_scores(adj_maps, symbols, dates, i, lookbacks)
            sma_val = regime_sma[i]
            regime_bull = adj_maps[regime_symbol][d] > float(sma_val) if sma_val is not None else False
            weights = select_target_weights(scores, regime_bull, top_k, cash_asset, def_set)

            for s in list(pos.keys()):
                if s not in weights:
                    cash += pos[s] * adj_maps[s][d] * (1.0 - fee)
                    del pos[s]
                    switches += 1

            cur_eq = cash + sum(q * adj_maps[s][d] for s, q in pos.items())
            for s, w in weights.items():
                have = pos.get(s, 0.0) * adj_maps[s][d]
                diff = cur_eq * w - have
                if diff < -1.0:
                    sq = (-diff) / adj_maps[s][d]
                    pos[s] -= sq
                    cash += sq * adj_maps[s][d] * (1.0 - fee)
                    switches += 1

            cur_eq = cash + sum(q * adj_maps[s][d] for s, q in pos.items())
            for s, w in weights.items():
                have = pos.get(s, 0.0) * adj_maps[s][d]
                diff = cur_eq * w - have
                if diff > 1.0 and cash > 1.0:
                    ba = min(cash, diff)
                    pos[s] = pos.get(s, 0.0) + (ba * (1.0 - fee)) / adj_maps[s][d]
                    cash -= ba
                    switches += 1

            cur_eq = cash + sum(q * adj_maps[s][d] for s, q in pos.items())

        peak = max(peak, cur_eq)
        max_dd_pct = max(max_dd_pct, (peak - cur_eq) / peak * 100.0)
        eq_dates.append(d)
        eq_vals.append(cur_eq)

    days = max(1.0, (datetime.strptime(eq_dates[-1], "%Y-%m-%d") - datetime.strptime(eq_dates[0], "%Y-%m-%d")).days)
    final_eq = eq_vals[-1]
    net = final_eq - capital
    roi_pct = net / capital * 100.0
    cagr_pct = (((final_eq / capital) ** (365.25 / days)) - 1.0) * 100.0

    by_year: dict[int, list[float]] = defaultdict(list)
    for d, v in zip(eq_dates, eq_vals):
        by_year[int(d[:4])].append(v)

    yearly_rows: list[dict[str, object]] = []
    prev_end = capital
    for yr in sorted(by_year):
        vals = by_year[yr]
        start_v = prev_end
        end_v = vals[-1]
        yr_ret = (end_v / start_v - 1.0) * 100.0
        yr_peak = start_v
        yr_dd = 0.0
        for v in vals:
            yr_peak = max(yr_peak, v)
            yr_dd = max(yr_dd, (yr_peak - v) / yr_peak * 100.0)
        yearly_rows.append(
            {"year": yr, "start_eq": start_v, "end_eq": end_v, "ret_pct": yr_ret, "max_dd_pct": yr_dd}
        )
        prev_end = end_v

    risk_syms = [s for s in symbols if s != cash_asset and len(adj_maps.get(s, {})) >= len(dates)]
    benchmarks = {
        "SHLD": _eval_buy_and_hold(adj_maps, "SHLD", eval_dates, capital, fee) if "SHLD" in adj_maps else None,
        "XLE": _eval_buy_and_hold(adj_maps, "XLE", eval_dates, capital, fee) if "XLE" in adj_maps else None,
        "QQQ": _eval_buy_and_hold(adj_maps, "QQQ", eval_dates, capital, fee) if "QQQ" in adj_maps else None,
        "VTI": _eval_buy_and_hold(adj_maps, "VTI", eval_dates, capital, fee) if "VTI" in adj_maps else None,
        "SGOV": _eval_buy_and_hold(adj_maps, cash_asset, eval_dates, capital, fee) if cash_asset in adj_maps else None,
        "EQUAL_REBAL": _eval_equal_rebalance(adj_maps, risk_syms, eval_dates, rebal_date_set, capital, fee)
        if risk_syms
        else None,
    }

    return {
        "start_date": eq_dates[0],
        "end_date": eq_dates[-1],
        "days": days,
        "final_equity": final_eq,
        "roi_pct": roi_pct,
        "cagr_pct": cagr_pct,
        "max_dd_pct": max_dd_pct,
        "switches": switches,
        "yearly": yearly_rows,
        "benchmarks": benchmarks,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="US ETF Monthly Dual Momentum Rotation Backtest & Live Signal")
    parser.add_argument("--symbols", nargs="+", default=list(DEFAULT_SYMBOLS))
    parser.add_argument("--regime-symbol", default="VTI", help="Equity index ETF for SMA200 regime filter")
    parser.add_argument("--cash-asset", default="SGOV", help="T-bill ETF used as safe-haven & hurdle")
    parser.add_argument("--defensive-assets", nargs="+", default=["GLD", "TLT", "SHLD", "XLE"], help="Allowed when VTI <= SMA200")
    parser.add_argument("--top-k", type=int, default=2, help="Max top qualifiers to hold (default 2)")
    parser.add_argument("--start-date", default="2022-01-01", help="Backtest evaluation start date (default 2022-01-01)")
    parser.add_argument("--lookback", type=int, default=None, help="Single lookback trading days (default: Ensemble 21/63/126)")
    parser.add_argument("--capital", type=float, default=1000.0)
    parser.add_argument("--target-daily", type=float, default=30.0)
    parser.add_argument("--fee", type=float, default=0.0005, help="One-way ETF fee/slippage (default 0.0005 = 0.05%%)")
    parser.add_argument("--fresh", action="store_true", help="Re-download latest Yahoo Finance bars")
    args = parser.parse_args()

    symbols = [s.upper().strip() for s in args.symbols]
    regime_sym = args.regime_symbol.upper().strip()
    cash_asset = args.cash_asset.upper().strip()
    def_set = {s.upper().strip() for s in args.defensive_assets}
    if regime_sym not in symbols or cash_asset not in symbols:
        raise SystemExit(f"{regime_sym} and {cash_asset} must be included in --symbols")

    lookbacks = (args.lookback,) if args.lookback else DEFAULT_LOOKBACKS
    for sym in symbols:
        fetch_yahoo_daily(sym, start_date="2021-01-01", force=args.fresh)

    core_syms = [s for s in symbols if s != "SHLD"]
    dates, adj_maps, close_maps = load_prices_map_duckdb(symbols, core_syms, interval="1d")
    regime_closes = [adj_maps[regime_sym][d] for d in dates]
    regime_sma = compute_sma(regime_closes, period=200)

    res = run_etf_rotation(
        adj_maps=adj_maps,
        symbols=symbols,
        dates=dates,
        regime_sma=regime_sma,
        regime_symbol=regime_sym,
        cash_asset=cash_asset,
        defensive_assets=def_set,
        start_date=args.start_date,
        capital=args.capital,
        top_k=args.top_k,
        lookbacks=lookbacks,
        fee=args.fee,
    )

    lb_label = f"{args.lookback} วันทำการ" if args.lookback else "Ensemble 21/63/126 วัน (~1/3/6 เดือน)"
    print(f"=== US ETF Dual Momentum (Top-{args.top_k} + {regime_sym} SMA200 | {lb_label} | ปรับพอร์ตรายเดือน) ===")
    print(
        f"ช่วงทดสอบ: {res['start_date']} -> {res['end_date']} ({res['days']:.0f} วัน) | "
        f"ทุนเริ่มต้น: ${args.capital:,.2f} | Total Return (Adj Close)"
    )
    print("-" * 92)
    print(
        f"ETF Rotation Top-{args.top_k} | เงินจบ ${res['final_equity']:>9,.2f} | "
        f"ROI {res['roi_pct']:>+7.1f}% | CAGR {res['cagr_pct']:>+5.1f}%/ปี | "
        f"MaxDD {res['max_dd_pct']:>4.1f}% | ปรับ {res['switches']} ครั้ง"
    )
    bm = res["benchmarks"]
    for label, key in [
        ("Buy & Hold SHLD*  ", "SHLD"),
        ("Buy & Hold XLE    ", "XLE"),
        ("Buy & Hold QQQ    ", "QQQ"),
        ("Buy & Hold VTI    ", "VTI"),
        ("Equal Rebal (5ตัว)", "EQUAL_REBAL"),
        (f"Hold {cash_asset} (T-Bill)", "SGOV"),
    ]:
        row = bm.get(key)
        if row:
            extra = f" (เริ่ม {row['start']})" if row.get("start") and row["start"] != res["start_date"] else ""
            print(
                f"{label:<18} | เงินจบ ${row['final']:>9,.2f} | "
                f"ROI {row['roi']:>+7.1f}% | CAGR {row['cagr']:>+5.1f}%/ปี | MaxDD {row['mdd']:>4.1f}%{extra}"
            )

    print("\n--- ผลตอบแทนรายปี (Year-by-Year) ---")
    print("  ปี    | ทุนต้นปี     | เงินปลายปี    | กำไรปีนั้น   | Max DD ปีนั้น")
    print("  " + "-" * 65)
    for row in res["yearly"]:
        print(
            f"  {row['year']}  | ${row['start_eq']:>10,.2f} | ${row['end_eq']:>10,.2f} | "
            f"{row['ret_pct']:>+8.1f}%   | {row['max_dd_pct']:>6.1f}%"
        )

    cagr = float(res["cagr_pct"]) / 100.0
    cons_cagr = cagr * 0.70
    annual_365 = args.target_daily * 365.0
    annual_250 = args.target_daily * 250.0
    print(f"\n--- คำนวณเงินต้นที่ต้องใช้สำหรับเป้าหมายเฉลี่ย ${args.target_daily:,.0f}/วัน ---")
    if cagr > 0:
        cap_bt_365 = annual_365 / cagr
        cap_cons_250 = annual_250 / cons_cagr
        cap_cons_365 = annual_365 / cons_cagr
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

    last_idx = len(dates) - 1
    last_d = dates[last_idx]
    vti_adj = adj_maps[regime_sym][last_d]
    vti_raw = close_maps[regime_sym][last_d]
    sma_val = float(regime_sma[last_idx])
    bull = vti_adj > sma_val
    scores, details = calc_momentum_scores(adj_maps, symbols, dates, last_idx, lookbacks)
    weights = select_target_weights(scores, bull, args.top_k, cash_asset, def_set)

    print(f"\n=== สัญญาณเดือนนี้ (อัปเดตล่าสุด {last_d}) ===")
    regime_txt = (
        f"ขาขึ้น ({regime_sym} > SMA200 -> ถือ Top-{args.top_k} ที่ชนะ {cash_asset})"
        if bull
        else f"ขาลง/ป้องกันตัว ({regime_sym} <= SMA200 -> ถือได้เฉพาะ {'/'.join(sorted(def_set))} ที่ชนะ {cash_asset} หรือพักใน {cash_asset})"
    )
    print(f"สภาวะตลาด {regime_sym} : Close ${vti_raw:,.2f} (Adj ${vti_adj:,.2f} vs SMA200 ${sma_val:,.2f}) -> {regime_txt}")
    print("\n  ETF    | ราคาตลาด  |   21 วัน |   63 วัน |  126 วัน | คะแนนเฉลี่ย")
    print("  " + "-" * 68)
    for s in sorted([sym for sym in symbols if sym in scores], key=lambda x: scores[x], reverse=True):
        d_sc = details[s]
        if len(lookbacks) == 1:
            k = lookbacks[0]
            print(f"  {s:<6} | ${close_maps[s][last_d]:>8,.2f} | {d_sc[k]*100:>+6.1f}% |      --  |      --  | {scores[s]*100:>+7.1f}%")
        else:
            print(
                f"  {s:<6} | ${close_maps[s][last_d]:>8,.2f} | "
                f"{d_sc[21]*100:>+6.1f}% | {d_sc[63]*100:>+6.1f}% | {d_sc[126]*100:>+6.1f}% | {scores[s]*100:>+7.1f}%"
            )

    print("\n  ==> คำแนะนำจัดพอร์ตเดือนนี้:")
    for s, w in sorted(weights.items(), key=lambda x: x[1], reverse=True):
        amt = args.capital * w
        shares = amt / close_maps[s][last_d]
        tag = " (พักเงินกินดอก T-Bill)" if s == cash_asset else ""
        print(f"      • {s:<6}: {w*100:>5.1f}% (${amt:,.2f} ≈ {shares:.4f} หุ้น){tag}")


if __name__ == "__main__":
    main()
