#!/usr/bin/env python3
"""WealthX (Talis TL Series -X / RMF + Wartime UH Funds) Monthly Dual Momentum Backtest (THB) & Live Signal."""

from __future__ import annotations

import argparse
from bisect import bisect_right
from collections import defaultdict
from datetime import datetime

from duckdb_store import load_fx_series_duckdb, load_prices_map_duckdb
from fetch_wealthx_data import DEFAULT_TICKERS, fetch_yahoo_daily

DEFAULT_LOOKBACKS = (21, 63, 126)  # ~1M, 3M, 6M trading days

# Mapping from WealthX / Thai mutual fund codes -> Master ETF proxy ticker
WEALTHX_FUNDS: dict[str, dict[str, object]] = {
    "TLUS500-UH-X": {"master": "IVV", "rmf": "TLUS500RMF", "role": "หุ้นใหญ่สหรัฐฯ (S&P 500)", "tier": "x", "defensive": False},
    "TLUSNDQ-UH-X": {"master": "QQQM", "rmf": "TLUSNDQRMF", "role": "หุ้นเทคสหรัฐฯ (Nasdaq-100)", "tier": "x", "defensive": False},
    "TLWORLD-X": {"master": "VT", "rmf": "TLWORLDRMF", "role": "หุ้นโลก (Total World)", "tier": "x", "defensive": False},
    "ONE-GOLD-X-UH": {"master": "GLDM", "rmf": "ONE-GOLD-X-UH", "role": "ทองคำแท่ง 100% (GLDM)", "tier": "x", "defensive": True},
    "TLDEFENSE": {"master": "SHLD", "rmf": "TLDEFENSERMF", "role": "อาวุธ/กลาโหมโลก UH (SHLD)", "tier": "war", "defensive": True},
    "SCBSEMI(A)": {"master": "SMH", "rmf": "SCBSEMI(RMF)", "role": "หุ้นชิป/เซมิคอนดักเตอร์ (SMH)", "tier": "semi", "defensive": False},
    "TLUSGOV": {"master": "SGOV", "rmf": "TLUSGOV", "role": "พันธบัตร US สั้น UH (ดอลลาร์)", "tier": "gov", "defensive": False},
    "TLMMF-A": {"master": "THB_MMF", "rmf": "TLMMRMF", "role": "ตลาดเงินไทย (บาทนิ่ง)", "tier": "mmf", "defensive": False},
}
RISK_FUNDS = ("TLUS500-UH-X", "TLUSNDQ-UH-X", "TLWORLD-X", "ONE-GOLD-X-UH", "TLDEFENSE", "SCBSEMI(A)")
CORE_MASTERS = ("IVV", "QQQM", "VT", "GLDM", "SMH", "SGOV")
ALL_MASTERS = ("IVV", "QQQM", "VT", "GLDM", "SHLD", "SMH", "SGOV")
REGIME_MASTER = "IVV"
HURDLE_MASTER = "SGOV"
DEFENSIVE_FUNDS = {"ONE-GOLD-X-UH", "TLDEFENSE"}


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


def build_aligned_fx(dates: list[str], fx_raw: dict[str, float]) -> dict[str, float]:
    """Forward-fill USD/THB rates onto US trading dates."""
    fx_dates = sorted(fx_raw.keys())
    if not fx_dates:
        raise SystemExit("FX series THB=X is empty")
    aligned: dict[str, float] = {}
    for d in dates:
        idx = bisect_right(fx_dates, d) - 1
        if idx < 0:
            idx = 0
        aligned[d] = fx_raw[fx_dates[idx]]
    return aligned


def build_thb_nav_maps(
    dates: list[str],
    adj_maps: dict[str, dict[str, float]],
    fx_map: dict[str, float],
    mgmt_fee_yr: float,
    mmf_yield_yr: float,
) -> dict[str, dict[str, float]]:
    """Build daily THB NAV indices for each WealthX fund (accounting for USD/THB + Thai mgmt fee)."""
    d0 = datetime.strptime(dates[0], "%Y-%m-%d")
    nav: dict[str, dict[str, float]] = {code: {} for code in WEALTHX_FUNDS}
    for d in dates:
        yrs = max(0.0, (datetime.strptime(d, "%Y-%m-%d") - d0).days / 365.25)
        fx = fx_map[d]
        for code, meta in WEALTHX_FUNDS.items():
            master = str(meta["master"])
            tier = str(meta["tier"])
            if master == "THB_MMF":
                nav[code][d] = 10.0 * ((1.0 + mmf_yield_yr) ** yrs)
            elif d in adj_maps.get(master, {}):
                if tier == "x":
                    drag_yr = mgmt_fee_yr
                elif tier == "war":
                    drag_yr = 0.005
                elif tier == "semi":
                    drag_yr = 0.0116
                else:
                    drag_yr = 0.0015
                nav[code][d] = adj_maps[master][d] * fx * ((1.0 - drag_yr) ** yrs)
    return nav


def calc_usd_momentum_scores(
    adj_maps: dict[str, dict[str, float]],
    tickers: tuple[str, ...],
    dates: list[str],
    idx: int,
    lookbacks: tuple[int, ...],
) -> tuple[dict[str, float], dict[str, dict[int, float]]]:
    scores: dict[str, float] = {}
    details: dict[str, dict[int, float]] = {}
    d_now = dates[idx]
    for m in tickers:
        mp = adj_maps.get(m, {})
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
        details[m] = per_lb
        scores[m] = sum(per_lb.values()) / len(per_lb)
    return scores, details


def select_wealthx_weights(
    usd_scores: dict[str, float],
    regime_bull: bool,
    top_k: int,
    cash_fund: str = "TLMMF-A",
) -> dict[str, float]:
    """Rank eligible WealthX risk funds by USD Master momentum vs SGOV hurdle; park remainder in cash_fund."""
    hurdle = usd_scores.get(HURDLE_MASTER, 0.0)
    candidates: list[tuple[str, float]] = []
    for code in RISK_FUNDS:
        master = str(WEALTHX_FUNDS[code]["master"])
        if master not in usd_scores:
            continue
        sc = usd_scores[master]
        if sc > hurdle and sc > 0.0:
            if regime_bull or code in DEFENSIVE_FUNDS:
                candidates.append((code, sc))

    candidates.sort(key=lambda x: x[1], reverse=True)
    chosen = [code for code, _ in candidates[:top_k]]
    weights: dict[str, float] = {}
    slot_w = 1.0 / max(1, top_k)
    for code in chosen:
        weights[code] = slot_w
    rem = 1.0 - sum(weights.values())
    if rem > 1e-6:
        weights[cash_fund] = rem
    return weights


def _eval_thb_bh(
    nav_map: dict[str, float],
    eval_dates: list[str],
    capital_thb: float,
    buy_fee: float,
) -> dict[str, object] | None:
    sub_dates = [d for d in eval_dates if d in nav_map]
    if len(sub_dates) < 2:
        return None
    d0 = sub_dates[0]
    units = (capital_thb * (1.0 - buy_fee)) / nav_map[d0]
    peak = capital_thb
    mdd = 0.0
    final_eq = capital_thb
    for d in sub_dates:
        eq = units * nav_map[d]
        peak = max(peak, eq)
        mdd = max(mdd, (peak - eq) / peak * 100.0)
        final_eq = eq
    days = max(1.0, (datetime.strptime(sub_dates[-1], "%Y-%m-%d") - datetime.strptime(d0, "%Y-%m-%d")).days)
    roi = (final_eq - capital_thb) / capital_thb * 100.0
    cagr = (((final_eq / capital_thb) ** (365.25 / days)) - 1.0) * 100.0
    return {"final": final_eq, "roi": roi, "cagr": cagr, "mdd": mdd, "start": d0}


def run_wealthx_backtest(
    adj_maps: dict[str, dict[str, float]],
    thb_nav: dict[str, dict[str, float]],
    dates: list[str],
    regime_sma: list[float | None],
    start_date: str = "2022-01-01",
    capital_thb: float = 35000.0,
    top_k: int = 1,
    lookbacks: tuple[int, ...] = DEFAULT_LOOKBACKS,
    buy_fee: float = 0.001,
    sell_fee: float = 0.003,
    cash_fund: str = "TLMMF-A",
) -> dict[str, object]:
    warmup = max(max(lookbacks), 200)
    eval_indices = [i for i in range(warmup, len(dates)) if dates[i] >= start_date]
    if not eval_indices:
        raise SystemExit(f"No dates >= {start_date} after warmup")

    eval_dates = [dates[i] for i in eval_indices]
    rebal_date_set: set[str] = set()
    prev_ym = ""
    for d in eval_dates:
        ym = d[:7]
        if ym != prev_ym:
            rebal_date_set.add(d)
            prev_ym = ym

    cash = capital_thb
    units: dict[str, float] = {}
    peak = capital_thb
    max_dd_pct = 0.0
    switches = 0
    total_fees_thb = 0.0
    eq_dates: list[str] = []
    eq_vals: list[float] = []

    def f_buy(code: str) -> float:
        tier = str(WEALTHX_FUNDS[code]["tier"])
        if tier in ("mmf", "gov"):
            return 0.0
        if tier == "war":
            return 0.005
        if tier == "semi":
            return 0.0107
        return buy_fee

    def f_sell(code: str) -> float:
        tier = str(WEALTHX_FUNDS[code]["tier"])
        if tier in ("mmf", "gov", "war", "semi"):
            return 0.0
        return sell_fee

    for i in eval_indices:
        d = dates[i]
        cur_eq = cash + sum(u * thb_nav[code][d] for code, u in units.items())

        if d in rebal_date_set:
            usd_scores, _ = calc_usd_momentum_scores(adj_maps, ALL_MASTERS, dates, i, lookbacks)
            sma_val = regime_sma[i]
            regime_bull = adj_maps[REGIME_MASTER][d] > float(sma_val) if sma_val is not None else False
            weights = select_wealthx_weights(usd_scores, regime_bull, top_k, cash_fund)

            for code in list(units.keys()):
                if code not in weights:
                    gross = units[code] * thb_nav[code][d]
                    fee_amt = gross * f_sell(code)
                    cash += gross - fee_amt
                    total_fees_thb += fee_amt
                    del units[code]
                    switches += 1

            cur_eq = cash + sum(u * thb_nav[code][d] for code, u in units.items())
            for code, w in weights.items():
                have = units.get(code, 0.0) * thb_nav[code][d]
                diff = cur_eq * w - have
                if diff < -50.0:
                    sell_u = (-diff) / thb_nav[code][d]
                    gross = sell_u * thb_nav[code][d]
                    fee_amt = gross * f_sell(code)
                    units[code] -= sell_u
                    cash += gross - fee_amt
                    total_fees_thb += fee_amt
                    switches += 1

            cur_eq = cash + sum(u * thb_nav[code][d] for code, u in units.items())
            for code, w in weights.items():
                have = units.get(code, 0.0) * thb_nav[code][d]
                diff = cur_eq * w - have
                if diff > 50.0 and cash > 50.0:
                    buy_gross = min(cash, diff)
                    fee_amt = buy_gross * f_buy(code)
                    units[code] = units.get(code, 0.0) + (buy_gross - fee_amt) / thb_nav[code][d]
                    cash -= buy_gross
                    total_fees_thb += fee_amt
                    switches += 1

            cur_eq = cash + sum(u * thb_nav[code][d] for code, u in units.items())

        peak = max(peak, cur_eq)
        max_dd_pct = max(max_dd_pct, (peak - cur_eq) / peak * 100.0)
        eq_dates.append(d)
        eq_vals.append(cur_eq)

    days = max(1.0, (datetime.strptime(eq_dates[-1], "%Y-%m-%d") - datetime.strptime(eq_dates[0], "%Y-%m-%d")).days)
    final_eq = eq_vals[-1]
    roi_pct = (final_eq - capital_thb) / capital_thb * 100.0
    cagr_pct = (((final_eq / capital_thb) ** (365.25 / days)) - 1.0) * 100.0

    by_year: dict[int, list[float]] = defaultdict(list)
    for d, v in zip(eq_dates, eq_vals):
        by_year[int(d[:4])].append(v)

    yearly_rows: list[dict[str, object]] = []
    prev_end = capital_thb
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

    benchmarks = {
        "SCBSEMI(A)": _eval_thb_bh(thb_nav["SCBSEMI(A)"], eval_dates, capital_thb, 0.0107),
        "TLDEFENSE": _eval_thb_bh(thb_nav["TLDEFENSE"], eval_dates, capital_thb, 0.005),
        "ONE-GOLD-X-UH": _eval_thb_bh(thb_nav["ONE-GOLD-X-UH"], eval_dates, capital_thb, buy_fee),
        "TLUSNDQ-UH-X": _eval_thb_bh(thb_nav["TLUSNDQ-UH-X"], eval_dates, capital_thb, buy_fee),
        "TLUS500-UH-X": _eval_thb_bh(thb_nav["TLUS500-UH-X"], eval_dates, capital_thb, buy_fee),
        "TLWORLD-X": _eval_thb_bh(thb_nav["TLWORLD-X"], eval_dates, capital_thb, buy_fee),
        "TLUSGOV": _eval_thb_bh(thb_nav["TLUSGOV"], eval_dates, capital_thb, 0.0),
        "TLMMF-A": _eval_thb_bh(thb_nav["TLMMF-A"], eval_dates, capital_thb, 0.0),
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
        "total_fees_thb": total_fees_thb,
        "yearly": yearly_rows,
        "benchmarks": benchmarks,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="WealthX TL Series & Wartime UH Dual Momentum Backtest (THB)")
    parser.add_argument("--capital", type=float, default=35000.0, help="Initial capital in THB (default 35000)")
    parser.add_argument("--target-daily", type=float, default=1000.0, help="Target avg daily profit in THB (default 1000)")
    parser.add_argument("--top-k", type=int, default=1, help="Top-K WealthX funds to hold (default 1)")
    parser.add_argument("--cash-fund", choices=["TLUSGOV", "TLMMF-A"], default="TLUSGOV", help="Safe-haven cash park (default TLUSGOV or TLMMF-A)")
    parser.add_argument("--start-date", default="2022-01-01", help="Evaluation start YYYY-MM-DD (default 2022-01-01)")
    parser.add_argument("--lookback", type=int, default=None, help="Optional single lookback days (default Ensemble 21/63/126)")
    parser.add_argument("--buy-fee", type=float, default=0.001, help="Front-end/Switch-in fee on TL-X funds (default 0.001 = 0.10%%)")
    parser.add_argument("--sell-fee", type=float, default=0.003, help="Back-end/Switch-out fee on TL-X funds (default 0.003 = 0.30%%)")
    parser.add_argument("--mgmt-fee-yr", type=float, default=0.001, help="Annual Thai feeder mgmt fee drag (default 0.001 = 0.10%%)")
    parser.add_argument("--mmf-yield-yr", type=float, default=0.018, help="Annual TLMMF-A yield in THB (default 0.018 = 1.8%%)")
    parser.add_argument("--rmf", action="store_true", help="Display RMF fund codes (TLUS500RMF, TLUSNDQRMF, TLWORLDRMF, TLDEFENSERMF, TLMMRMF)")
    parser.add_argument("--fresh", action="store_true", help="Re-download latest Yahoo Finance bars")
    args = parser.parse_args()

    for sym in DEFAULT_TICKERS:
        fetch_yahoo_daily(sym, start_date="2021-01-01", force=args.fresh)

    dates, adj_maps, _ = load_prices_map_duckdb(list(ALL_MASTERS), list(CORE_MASTERS), interval="1d")
    fx_raw = load_fx_series_duckdb("THB=X", interval="1d")
    fx_map = build_aligned_fx(dates, fx_raw)
    thb_nav = build_thb_nav_maps(dates, adj_maps, fx_map, args.mgmt_fee_yr, args.mmf_yield_yr)

    regime_sma = compute_sma([adj_maps[REGIME_MASTER][d] for d in dates], period=200)
    lookbacks = (args.lookback,) if args.lookback else DEFAULT_LOOKBACKS

    res = run_wealthx_backtest(
        adj_maps=adj_maps,
        thb_nav=thb_nav,
        dates=dates,
        regime_sma=regime_sma,
        start_date=args.start_date,
        capital_thb=args.capital,
        top_k=args.top_k,
        lookbacks=lookbacks,
        buy_fee=args.buy_fee,
        sell_fee=args.sell_fee,
        cash_fund=args.cash_fund,
    )

    lb_label = f"{args.lookback} วันทำการ" if args.lookback else "Ensemble 21/63/126 วัน (~1/3/6 เดือน)"
    print(f"=== WealthX Dual Momentum + Wartime UH (Top-{args.top_k} | พักเงิน: {args.cash_fund} | {lb_label}) ===")
    print(
        f"ช่วงทดสอบ: {res['start_date']} -> {res['end_date']} ({res['days']:.0f} วัน) | "
        f"ทุนเริ่มต้น: {args.capital:,.0f} บาท (สกุล THB Unhedged)"
    )
    print("-" * 102)
    print(
        f"WealthX Rotation Top-{args.top_k} | เงินจบ {res['final_equity']:>10,.2f} บ. | "
        f"ROI {res['roi_pct']:>+7.1f}% | CAGR {res['cagr_pct']:>+5.1f}%/ปี | "
        f"MaxDD {res['max_dd_pct']:>4.1f}% | สลับ {res['switches']} ครั้ง (ค่าธรรมเนียมรวม {res['total_fees_thb']:,.0f} บ.)"
    )
    bm = res["benchmarks"]
    for label, key in [
        ("Hold SCBSEMI(A)   (SMH) ", "SCBSEMI(A)"),
        ("Hold ONE-GOLD-X-UH(GLDM)", "ONE-GOLD-X-UH"),
        ("Hold TLUSNDQ-UH-X (QQQM)", "TLUSNDQ-UH-X"),
        ("Hold TLUS500-UH-X (IVV) ", "TLUS500-UH-X"),
        ("Hold TLWORLD-X    (VT)  ", "TLWORLD-X"),
        ("Hold TLDEFENSE   (SHLD*)", "TLDEFENSE"),
        ("Hold TLUSGOV  (SGOV UH) ", "TLUSGOV"),
        ("Hold TLMMF-A   (1.8%/ปี)", "TLMMF-A"),
    ]:
        row = bm.get(key)
        if not row:
            continue
        extra = f" (เริ่ม {row['start']})" if row["start"] != res["start_date"] else ""
        print(
            f"{label:<24} | เงินจบ {row['final']:>10,.2f} บ. | "
            f"ROI {row['roi']:>+7.1f}% | CAGR {row['cagr']:>+5.1f}%/ปี | MaxDD {row['mdd']:>4.1f}%{extra}"
        )

    print("\n--- ผลตอบแทนรายปีเป็นเงินบาท (Year-by-Year THB) ---")
    print("  ปี    | ทุนต้นปี (บาท)   | เงินปลายปี (บาท)  | กำไรปีนั้น   | Max DD ปีนั้น")
    print("  " + "-" * 72)
    for row in res["yearly"]:
        print(
            f"  {row['year']}  | {row['start_eq']:>14,.2f} | {row['end_eq']:>15,.2f} | "
            f"{row['ret_pct']:>+8.1f}%   | {row['max_dd_pct']:>6.1f}%"
        )

    cagr = float(res["cagr_pct"]) / 100.0
    cons_cagr = cagr * 0.70
    annual_365 = args.target_daily * 365.0
    annual_250 = args.target_daily * 250.0
    print(f"\n--- คำนวณเงินต้นที่ต้องใช้สำหรับเป้าหมายเฉลี่ย {args.target_daily:,.0f} บาท/วัน (ไม่เสียภาษี Capital Gain) ---")
    if cagr > 0:
        cap_bt_365 = annual_365 / cagr
        cap_cons_250 = annual_250 / cons_cagr
        cap_cons_365 = annual_365 / cons_cagr
        print(f"  1) อ้างอิงผล Backtest จริง (CAGR {res['cagr_pct']:.1f}%/ปี):")
        print(f"     • เฉลี่ยทุกวัน ({annual_365:,.0f} บ./ปี) -> ต้องใช้พอร์ต {cap_bt_365:,.0f} บาท")
        print(f"  2) แบบเผื่อปลอดภัย ลดความคาดหวังลง 30% (คิดที่ {cons_cagr*100:.1f}%/ปี — แนะนำยึดตัวนี้):")
        print(f"     • เฉลี่ยวันทำการ 250 วัน ({annual_250:,.0f} บ./ปี) -> ต้องใช้พอร์ต {cap_cons_250:,.0f} บาท")
        print(f"     • เฉลี่ยทุกวัน 365 วัน   ({annual_365:,.0f} บ./ปี) -> ต้องใช้พอร์ต {cap_cons_365:,.0f} บาท")

    # Live Monthly WealthX Action Sheet
    last_idx = len(dates) - 1
    last_d = dates[last_idx]
    fx_now = fx_map[last_d]
    ivv_now = adj_maps[REGIME_MASTER][last_d]
    sma_now = float(regime_sma[last_idx])
    bull = ivv_now > sma_now
    usd_scores, details = calc_usd_momentum_scores(adj_maps, ALL_MASTERS, dates, last_idx, lookbacks)
    weights = select_wealthx_weights(usd_scores, bull, args.top_k, args.cash_fund)

    print(f"\n=== สัญญาณกองทุน WealthX ประจำเดือนนี้ (ข้อมูลล่าสุด {last_d} | USD/THB = {fx_now:.2f} บาท) ===")
    regime_txt = (
        f"ขาขึ้น ({REGIME_MASTER} > SMA200 -> ถือ Top-{args.top_k} ที่ชนะ {HURDLE_MASTER})"
        if bull
        else f"ขาลง/ป้องกันตัว ({REGIME_MASTER} <= SMA200 -> ถือได้เฉพาะ ONE-GOLD-X-UH / TLDEFENSE ที่ชนะ {HURDLE_MASTER} หรือพักใน {args.cash_fund})"
    )
    print(f"สภาวะตลาด S&P500 ({REGIME_MASTER}): ${ivv_now:,.2f} vs SMA200 ${sma_now:,.2f} -> {regime_txt}")
    print("\n  กองทุน WealthX   | Master | 21 วัน  | 63 วัน  | 126 วัน | คะแนนเฉลี่ย | บทบาท")
    print("  " + "-" * 92)
    display_rows = sorted(
        [c for c in RISK_FUNDS if str(WEALTHX_FUNDS[c]["master"]) in usd_scores],
        key=lambda c: usd_scores[str(WEALTHX_FUNDS[c]["master"])],
        reverse=True,
    )
    for code in display_rows:
        meta = WEALTHX_FUNDS[code]
        m = str(meta["master"])
        d_sc = details[m]
        show_code = str(meta["rmf"]) if args.rmf else code
        if len(lookbacks) == 1:
            k = lookbacks[0]
            print(
                f"  {show_code:<16} | {m:<6} | {d_sc[k]*100:>+6.1f}% |    --   |    --   | "
                f"{usd_scores[m]*100:>+9.1f}% | {meta['role']}"
            )
        else:
            print(
                f"  {show_code:<16} | {m:<6} | {d_sc[21]*100:>+6.1f}% | {d_sc[63]*100:>+6.1f}% | "
                f"{d_sc[126]*100:>+6.1f}% | {usd_scores[m]*100:>+9.1f}% | {meta['role']}"
            )
    sgov_d = details[HURDLE_MASTER]
    if len(lookbacks) == 1:
        k = lookbacks[0]
        print(
            f"  {'(เกณฑ์วัด SGOV)':<16} | {HURDLE_MASTER:<6} | {sgov_d[k]*100:>+6.1f}% |    --   |    --   | "
            f"{usd_scores[HURDLE_MASTER]*100:>+9.1f}% | เกณฑ์ขั้นต่ำที่ต้องเอาชนะ"
        )
    else:
        print(
            f"  {'(เกณฑ์วัด SGOV)':<16} | {HURDLE_MASTER:<6} | {sgov_d[21]*100:>+6.1f}% | {sgov_d[63]*100:>+6.1f}% | "
            f"{sgov_d[126]*100:>+6.1f}% | {usd_scores[HURDLE_MASTER]*100:>+9.1f}% | เกณฑ์ขั้นต่ำที่ต้องเอาชนะ"
        )

    print("\n  ==> คำสั่งสับเปลี่ยนในแอป WealthX เดือนนี้ (ทำก่อน 15:30 น.):")
    for code, w in sorted(weights.items(), key=lambda x: x[1], reverse=True):
        show_code = str(WEALTHX_FUNDS[code]["rmf"]) if args.rmf else code
        thb_amt = args.capital * w
        if code == "TLMMF-A":
            note = " (พักเงินบาทนิ่ง ค่าสับ 0%)"
        elif code == "TLUSGOV":
            note = " (พักเป็น USD T-Bill หนีบาทอ่อน ค่าสับ 0%)"
        elif code == "ONE-GOLD-X-UH":
            note = " (บลจ.วรรณ — ข้ามค่ายให้กดขายคืน -> ซื้อใหม่)"
        elif code == "SCBSEMI(A)":
            note = " (บลจ.ไทยพาณิชย์ — ข้ามค่ายให้กดขายคืน -> ซื้อใหม่)"
        else:
            note = " (สับเปลี่ยนในค่ายทาลิสก่อน 15:30 น.)"
        print(f"      • {show_code:<16}: {w*100:>5.1f}% ({thb_amt:>10,.2f} บาท){note}")


if __name__ == "__main__":
    main()
