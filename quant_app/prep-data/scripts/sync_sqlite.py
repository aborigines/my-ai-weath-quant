#!/usr/bin/env python3
"""
Build and incrementally sync a single compacted `quant.sqlite` database
from Monthly Hive CSVs and/or live Binance + Yahoo Finance APIs, with optional
upload to Cloudflare R2.

Zero third-party Python dependencies (uses Python stdlib only).
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import io
import json
import os
import sqlite3
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

CRYPTO_SYMBOLS = ("BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "PAXGUSDT")
WEALTHX_SYMBOLS = ("IVV", "QQQM", "VT", "GLDM", "SHLD", "SMH", "SCHD", "GOVT", "XLE", "SGOV", "THB=X")
ETF_SYMBOLS = ("VTI", "QQQ", "GLD", "TLT", "SHLD", "XLE", "SGOV")

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS crypto_bars (
    symbol TEXT NOT NULL,
    ts_ms INTEGER NOT NULL,
    dt_utc TEXT NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL NOT NULL,
    PRIMARY KEY (symbol, ts_ms)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_crypto_dt ON crypto_bars (dt_utc);

CREATE TABLE IF NOT EXISTS daily_bars (
    lake TEXT NOT NULL,
    symbol TEXT NOT NULL,
    date_utc TEXT NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    adj_close REAL NOT NULL,
    volume REAL NOT NULL,
    PRIMARY KEY (lake, symbol, date_utc)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_daily_date ON daily_bars (lake, date_utc);

CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA_SQL)
    conn.commit()


def seed_from_hive(conn: sqlite3.Connection, seed_dir: Path) -> None:
    crypto_dir = seed_dir / "crypto" / "interval=4h"
    if crypto_dir.exists():
        crypto_files = sorted(crypto_dir.rglob("*.csv"))
        rows: list[tuple[str, int, str, float, float, float, float, float]] = []
        for fp in crypto_files:
            with fp.open("r", encoding="utf-8", newline="") as f:
                reader = csv.reader(f)
                for idx, cols in enumerate(reader):
                    if idx == 0 or len(cols) < 8:
                        continue
                    try:
                        rows.append(
                            (
                                cols[0].strip(),
                                int(cols[1]),
                                cols[2].strip(),
                                float(cols[3]),
                                float(cols[4]),
                                float(cols[5]),
                                float(cols[6]),
                                float(cols[7]),
                            )
                        )
                    except ValueError:
                        continue
        with conn:
            conn.executemany(
                "INSERT OR REPLACE INTO crypto_bars "
                "(symbol, ts_ms, dt_utc, open, high, low, close, volume) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                rows,
            )
        print(f"[seed] crypto_bars: imported {len(rows)} rows from {len(crypto_files)} CSV files")

    for lake, allowed in (("wealthx", set(WEALTHX_SYMBOLS)), ("etf", set(ETF_SYMBOLS))):
        daily_dir = seed_dir / lake / "interval=1d"
        if not daily_dir.exists():
            continue
        daily_files = sorted(daily_dir.rglob("*.csv"))
        rows_d: list[tuple[str, str, str, float, float, float, float, float, float]] = []
        for fp in daily_files:
            with fp.open("r", encoding="utf-8", newline="") as f:
                reader = csv.reader(f)
                for idx, cols in enumerate(reader):
                    if idx == 0 or len(cols) < 8:
                        continue
                    sym = cols[0].strip()
                    if sym not in allowed:
                        continue
                    try:
                        rows_d.append(
                            (
                                lake,
                                sym,
                                cols[1].strip(),
                                float(cols[2]),
                                float(cols[3]),
                                float(cols[4]),
                                float(cols[5]),
                                float(cols[6]),
                                float(cols[7]),
                            )
                        )
                    except ValueError:
                        continue
        with conn:
            conn.executemany(
                "INSERT OR REPLACE INTO daily_bars "
                "(lake, symbol, date_utc, open, high, low, close, adj_close, volume) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                rows_d,
            )
        print(f"[seed] daily_bars ({lake}): imported {len(rows_d)} rows from {len(daily_files)} CSV files")


def http_get_json(url: str) -> object:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "Mozilla/5.0 (compatible; QuantRotationDesk/1.0)"},
    )
    with urllib.request.urlopen(req, timeout=25) as resp:
        return json.loads(resp.read().decode("utf-8"))


def sync_crypto_incremental(conn: sqlite3.Connection) -> None:
    now_ms = int(time.time() * 1000)
    default_start_ms = now_ms - int(4.0 * 365.25 * 86_400_000)

    for sym in CRYPTO_SYMBOLS:
        row = conn.execute(
            "SELECT MAX(ts_ms) FROM crypto_bars WHERE symbol = ?", (sym,)
        ).fetchone()
        max_ts = row[0] if row and row[0] is not None else None
        # Re-fetch slightly from latest bar so in-progress bar gets finalized cleanly
        cursor_ms = max_ts if max_ts is not None else default_start_ms
        fetched = []

        while cursor_ms < now_ms:
            url = (
                f"https://data-api.binance.vision/api/v3/klines"
                f"?symbol={sym}&interval=4h&startTime={cursor_ms}&endTime={now_ms}&limit=1000"
            )
            klines = http_get_json(url)
            if not isinstance(klines, list) or not klines:
                break

            last_ts = cursor_ms
            for k in klines:
                if not isinstance(k, list) or len(k) < 6:
                    continue
                ts_ms = int(k[0])
                dt_utc = dt.datetime.fromtimestamp(ts_ms / 1000.0, tz=dt.timezone.utc).strftime(
                    "%Y-%m-%d %H:%M"
                )
                fetched.append(
                    (
                        sym,
                        ts_ms,
                        dt_utc,
                        float(k[1]),
                        float(k[2]),
                        float(k[3]),
                        float(k[4]),
                        float(k[5]),
                    )
                )
                if ts_ms > last_ts:
                    last_ts = ts_ms

            if len(klines) < 1000:
                break
            cursor_ms = last_ts + 1
            time.sleep(0.06)

        if fetched:
            with conn:
                conn.executemany(
                    "INSERT OR REPLACE INTO crypto_bars "
                    "(symbol, ts_ms, dt_utc, open, high, low, close, volume) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    fetched,
                )
        print(f"[sync] crypto {sym}: upserted {len(fetched)} bars")


def sync_yahoo_incremental(conn: sqlite3.Connection, lake: str, symbols: tuple[str, ...]) -> None:
    now_sec = int(time.time())
    default_start = dt.date(2021, 1, 1)

    for sym in symbols:
        row = conn.execute(
            "SELECT MAX(date_utc) FROM daily_bars WHERE lake = ? AND symbol = ?",
            (lake, sym),
        ).fetchone()
        max_date_str = row[0] if row and row[0] else None
        if max_date_str:
            # Overlap by 7 days so Yahoo dividend / split adj_close updates cleanly
            start_d = dt.date.fromisoformat(max_date_str) - dt.timedelta(days=7)
        else:
            start_d = default_start

        p1 = int(
            dt.datetime.combine(start_d, dt.time(0, 0), tzinfo=dt.timezone.utc).timestamp()
        )
        encoded = urllib.parse.quote(sym, safe="")
        url = (
            f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}"
            f"?period1={p1}&period2={now_sec}&interval=1d&events=div%2Csplits"
        )
        payload = http_get_json(url)
        res0 = ((payload or {}).get("chart") or {}).get("result") or []
        if not res0:
            print(f"[sync] {lake} {sym}: empty chart result, skipped")
            continue

        chart0 = res0[0]
        timestamps = chart0.get("timestamp") or []
        quote0 = ((chart0.get("indicators") or {}).get("quote") or [{}])[0]
        adj_list = (
            ((chart0.get("indicators") or {}).get("adjclose") or [{}])[0].get("adjclose")
            or []
        )

        opens = quote0.get("open") or []
        highs = quote0.get("high") or []
        lows = quote0.get("low") or []
        closes = quote0.get("close") or []
        volumes = quote0.get("volume") or []

        by_date: dict[str, tuple[str, str, str, float, float, float, float, float, float]] = {}
        for i, ts in enumerate(timestamps):
            if ts is None or i >= len(closes) or closes[i] is None:
                continue
            c_val = float(closes[i])
            adj_val = float(adj_list[i]) if i < len(adj_list) and adj_list[i] is not None else c_val
            o_val = float(opens[i]) if i < len(opens) and opens[i] is not None else c_val
            h_val = float(highs[i]) if i < len(highs) and highs[i] is not None else c_val
            l_val = float(lows[i]) if i < len(lows) and lows[i] is not None else c_val
            v_val = float(volumes[i]) if i < len(volumes) and volumes[i] is not None else 0.0
            d_str = dt.datetime.fromtimestamp(int(ts), tz=dt.timezone.utc).strftime("%Y-%m-%d")
            by_date[d_str] = (lake, sym, d_str, o_val, h_val, l_val, c_val, adj_val, v_val)

        if by_date:
            with conn:
                conn.executemany(
                    "INSERT OR REPLACE INTO daily_bars "
                    "(lake, symbol, date_utc, open, high, low, close, adj_close, volume) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    list(by_date.values()),
                )
        print(f"[sync] {lake} {sym}: upserted {len(by_date)} bars (from {start_d.isoformat()})")
        time.sleep(0.08)


def refresh_meta(conn: sqlite3.Connection) -> dict[str, str]:
    crypto_cnt = conn.execute("SELECT COUNT(*) FROM crypto_bars").fetchone()[0]
    wealthx_cnt = conn.execute(
        "SELECT COUNT(*) FROM daily_bars WHERE lake = 'wealthx'"
    ).fetchone()[0]
    etf_cnt = conn.execute(
        "SELECT COUNT(*) FROM daily_bars WHERE lake = 'etf'"
    ).fetchone()[0]
    fx_row = conn.execute(
        "SELECT date_utc, close FROM daily_bars "
        "WHERE lake = 'wealthx' AND symbol = 'THB=X' "
        "ORDER BY date_utc DESC LIMIT 1"
    ).fetchone()

    usd_thb = f"{fx_row[1]:.6f}" if fx_row else "34.500000"
    usd_thb_date = str(fx_row[0]) if fx_row else ""
    built_at = dt.datetime.now(tz=dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")

    meta = {
        "schema_version": "1",
        "built_at_utc": built_at,
        "crypto_rows": str(crypto_cnt),
        "wealthx_rows": str(wealthx_cnt),
        "etf_rows": str(etf_cnt),
        "usd_thb": usd_thb,
        "usd_thb_date": usd_thb_date,
    }
    with conn:
        conn.executemany(
            "INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)",
            list(meta.items()),
        )
    return meta


def print_summary(db_path: Path, meta: dict[str, str]) -> None:
    raw_bytes = db_path.read_bytes()
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", compresslevel=9) as gz:
        gz.write(raw_bytes)
    gz_len = len(buf.getvalue())

    print(
        f"[db] {db_path} | raw={len(raw_bytes) / (1024 * 1024):.2f} MB "
        f"| gzip={gz_len / (1024 * 1024):.2f} MB "
        f"| crypto={meta['crypto_rows']} | wealthx={meta['wealthx_rows']} | etf={meta['etf_rows']} "
        f"| usd_thb={meta['usd_thb']} ({meta['usd_thb_date']})"
    )


def upload_to_r2(db_path: Path, bucket: str) -> None:
    npx = "npx.cmd" if os.name == "nt" else "npx"
    cmd = [
        npx,
        "wrangler",
        "r2",
        "object",
        "put",
        f"{bucket}/quant.sqlite",
        "--file",
        str(db_path),
        "--content-type",
        "application/vnd.sqlite3",
        "--remote",
    ]
    print("[r2] Running:", " ".join(cmd))
    subprocess.run(cmd, check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Build & sync quant.sqlite for Cloudflare R2 + SQLite WASM")
    parser.add_argument(
        "--db",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "data" / "quant.sqlite",
        help="Path to output SQLite file",
    )
    parser.add_argument(
        "--seed-dir",
        type=Path,
        default=None,
        help="Optional Hive CSV root directory (e.g. quant_app/data) to import first",
    )
    parser.add_argument(
        "--sync",
        action="store_true",
        help="Fetch incremental live bars from Binance Vision & Yahoo Finance",
    )
    parser.add_argument(
        "--vacuum",
        action="store_true",
        help="Run ANALYZE and VACUUM to compact quant.sqlite",
    )
    parser.add_argument(
        "--upload-r2",
        type=str,
        default=None,
        help="Upload compacted quant.sqlite to the specified Cloudflare R2 bucket via wrangler",
    )
    args = parser.parse_args()

    args.db.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(args.db))
    try:
        init_db(conn)
        if args.seed_dir is not None:
            seed_from_hive(conn, args.seed_dir)
        if args.sync:
            sync_crypto_incremental(conn)
            sync_yahoo_incremental(conn, "wealthx", WEALTHX_SYMBOLS)
            sync_yahoo_incremental(conn, "etf", ETF_SYMBOLS)

        meta = refresh_meta(conn)
        if args.vacuum:
            conn.execute("ANALYZE")
            conn.execute("VACUUM")
            conn.commit()
    finally:
        conn.close()

    print_summary(args.db, meta)
    if args.upload_r2:
        upload_to_r2(args.db, args.upload_r2)
    return 0


if __name__ == "__main__":
    sys.exit(main())
