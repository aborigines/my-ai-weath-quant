#!/usr/bin/env python3
"""Download and cache Master ETF + USD/THB daily series for WealthX TL funds into Monthly Hive CSV."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import time
import urllib.parse
import urllib.request

from duckdb_store import (
    DATA_DIR,
    has_symbol_data,
    interval_dir,
    load_prices_duckdb,
    write_prices_hive,
)

BASE_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
DEFAULT_TICKERS = ("IVV", "QQQM", "VT", "GLDM", "SHLD", "SMH", "SGOV", "THB=X")
HEADERS = {"User-Agent": "Mozilla/5.0"}


def fetch_yahoo_daily(
    symbol: str,
    start_date: str = "2021-01-01",
    force: bool = False,
) -> Path:
    """Download daily prices/adj_close from Yahoo Finance into wealthx_quant/data/prices/."""
    sym = symbol.upper().strip()
    if has_symbol_data(sym, "1d") and not force:
        return interval_dir("1d")

    start_dt = datetime.strptime(start_date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    period1 = int(start_dt.timestamp())
    period2 = int(datetime.now(timezone.utc).timestamp())

    params = urllib.parse.urlencode(
        {
            "period1": period1,
            "period2": period2,
            "interval": "1d",
            "events": "div,splits",
        }
    )
    encoded_sym = urllib.parse.quote(sym, safe="")
    url = f"{BASE_URL.format(symbol=encoded_sym)}?{params}"
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    results = payload.get("chart", {}).get("result") or []
    if not results:
        raise RuntimeError(f"No Yahoo Finance data returned for {sym}: {payload.get('chart', {}).get('error')}")

    res0 = results[0]
    timestamps = res0.get("timestamp") or []
    quote = (res0.get("indicators", {}).get("quote") or [{}])[0]
    adj_blocks = res0.get("indicators", {}).get("adjclose") or []
    adj_list = adj_blocks[0].get("adjclose") if adj_blocks else None

    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    by_date: dict[str, tuple[float, float, float, float, float, float]] = {}
    for idx, ts in enumerate(timestamps):
        if ts is None or idx >= len(closes):
            continue
        c_val = closes[idx]
        if c_val is None:
            continue
        adj_val = adj_list[idx] if (adj_list is not None and idx < len(adj_list) and adj_list[idx] is not None) else c_val
        o_val = opens[idx] if idx < len(opens) and opens[idx] is not None else c_val
        h_val = highs[idx] if idx < len(highs) and highs[idx] is not None else c_val
        l_val = lows[idx] if idx < len(lows) and lows[idx] is not None else c_val
        v_val = volumes[idx] if idx < len(volumes) and volumes[idx] is not None else 0.0

        dt_str = datetime.fromtimestamp(int(ts), tz=timezone.utc).strftime("%Y-%m-%d")
        by_date[dt_str] = (
            float(o_val),
            float(h_val),
            float(l_val),
            float(c_val),
            float(adj_val),
            float(v_val),
        )

    if not by_date:
        raise RuntimeError(f"No valid daily bars parsed for {sym}")

    rows = [(d, *by_date[d]) for d in sorted(by_date)]
    time.sleep(0.15)
    return write_prices_hive(sym, "1d", rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch Master ETF + USD/THB data for WealthX into Monthly Hive CSV")
    parser.add_argument("--symbols", nargs="+", default=list(DEFAULT_TICKERS))
    parser.add_argument("--start", default="2021-01-01", help="Start date YYYY-MM-DD (default 2021-01-01)")
    parser.add_argument("--force", action="store_true", help="Re-download latest Yahoo Finance bars")
    args = parser.parse_args()

    for sym in args.symbols:
        path = fetch_yahoo_daily(sym, start_date=args.start, force=args.force)
        bars = load_prices_duckdb(sym, "1d")
        rel_dir = path.relative_to(DATA_DIR.parent).as_posix()
        print(
            f"{sym.upper():<6} | {len(bars):>5} bars | "
            f"{bars[0]['date']} -> {bars[-1]['date']} | Hive Monthly CSV ({rel_dir}/year=*/month=*)"
        )


if __name__ == "__main__":
    main()
