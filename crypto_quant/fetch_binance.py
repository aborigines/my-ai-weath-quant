#!/usr/bin/env python3
"""Download and cache historical Binance spot klines (OHLCV) into DuckDB Hive CSV."""

from __future__ import annotations

import argparse
import csv
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import time
import urllib.parse
import urllib.request

from duckdb_store import (
    DATA_DIR,
    has_symbol_data,
    interval_dir,
    load_candles_duckdb,
    write_candles_hive,
)

BASE_URL = "https://data-api.binance.vision/api/v3/klines"
DEFAULT_SYMBOLS = ("BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "PAXGUSDT")
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; CryptoQuantBacktest/1.0)"}


def fetch_klines(
    symbol: str,
    interval: str = "4h",
    years: float = 4.0,
    force: bool = False,
) -> Path:
    """Download klines from Binance public API into monthly Hive CSV crypto_quant/data/klines/."""
    symbol = symbol.upper().strip()
    if has_symbol_data(symbol, interval) and not force:
        return interval_dir(interval)

    now_dt = datetime.now(timezone.utc)
    start_dt = now_dt - timedelta(days=int(round(years * 365.25)))
    cursor_ms = int(start_dt.timestamp() * 1000)
    end_ms = int(now_dt.timestamp() * 1000)

    by_ts: dict[int, tuple[str, float, float, float, float, float]] = {}

    while cursor_ms < end_ms:
        params = urllib.parse.urlencode(
            {
                "symbol": symbol,
                "interval": interval,
                "startTime": cursor_ms,
                "endTime": end_ms,
                "limit": 1000,
            }
        )
        url = f"{BASE_URL}?{params}"
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=20) as resp:
            rows = json.loads(resp.read().decode("utf-8"))

        if not rows:
            break

        last_open_ms = cursor_ms
        for k in rows:
            ts_ms = int(k[0])
            dt_str = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d %H:%M")
            by_ts[ts_ms] = (
                dt_str,
                float(k[1]),
                float(k[2]),
                float(k[3]),
                float(k[4]),
                float(k[5]),
            )
            if ts_ms > last_open_ms:
                last_open_ms = ts_ms

        if len(rows) < 1000:
            break

        cursor_ms = last_open_ms + 1
        time.sleep(0.08)

    if not by_ts:
        raise RuntimeError(f"No candles returned for {symbol} ({interval})")

    sorted_rows = [
        (ts_ms, *by_ts[ts_ms])
        for ts_ms in sorted(by_ts)
    ]
    return write_candles_hive(symbol, interval, sorted_rows)


def load_candles(source: Path | str, interval: str = "4h") -> list[dict[str, object]]:
    """Load cached OHLCV candles via DuckDB (Monthly Hive CSV) or legacy CSV file fallback."""
    if isinstance(source, str):
        return load_candles_duckdb(source, interval)

    candles: list[dict[str, object]] = []
    with source.open("r", encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            candles.append(
                {
                    "ts": int(row["timestamp_ms"]),
                    "dt": row["datetime_utc"],
                    "open": float(row["open"]),
                    "high": float(row["high"]),
                    "low": float(row["low"]),
                    "close": float(row["close"]),
                    "volume": float(row["volume"]),
                }
            )
    return candles


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch Binance historical klines into Hive CSV (DuckDB)")
    parser.add_argument("--symbols", nargs="+", default=list(DEFAULT_SYMBOLS))
    parser.add_argument("--interval", default="4h")
    parser.add_argument("--years", type=float, default=4.0)
    parser.add_argument("--force", action="store_true", help="Re-download even if Hive partition exists")
    args = parser.parse_args()

    for sym in args.symbols:
        path = fetch_klines(sym, interval=args.interval, years=args.years, force=args.force)
        candles = load_candles(sym, interval=args.interval)
        rel_dir = path.relative_to(DATA_DIR.parent).as_posix()
        print(
            f"{sym.upper():<10} | {len(candles):>5} bars | "
            f"{candles[0]['dt']} -> {candles[-1]['dt']} | Hive Monthly CSV ({rel_dir}/year=*/month=*)"
        )


if __name__ == "__main__":
    main()
