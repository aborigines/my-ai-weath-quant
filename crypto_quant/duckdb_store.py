#!/usr/bin/env python3
"""DuckDB + Monthly Hive-Partitioned CSV storage and query engine for crypto_quant."""

from __future__ import annotations

import argparse
import csv
from pathlib import Path
import re
import tempfile

import duckdb

DATA_DIR = Path(__file__).with_name("data")
LAKE_DIR = DATA_DIR / "klines"


def interval_dir(interval: str = "4h") -> Path:
    """Return Hive interval partition directory (contains year=YYYY/month=MM/)."""
    return LAKE_DIR / f"interval={interval}"


def lake_glob() -> str:
    """Return POSIX glob string matching all Hive monthly CSV files under data/klines/."""
    return (LAKE_DIR / "**" / "*.csv").as_posix()


def connect_lake() -> duckdb.DuckDBPyConnection:
    """Open an in-memory DuckDB connection and expose the Hive monthly CSV lake as view `klines`."""
    con = duckdb.connect(":memory:")
    if LAKE_DIR.exists() and any(LAKE_DIR.rglob("*.csv")):
        con.execute(
            f"CREATE OR REPLACE VIEW klines AS "
            f"SELECT * FROM read_csv('{lake_glob()}', header = true, hive_partitioning = true, "
            f"types = {{'symbol': 'VARCHAR', 'datetime_utc': 'VARCHAR'}});"
        )
    return con


def has_symbol_data(symbol: str, interval: str = "4h") -> bool:
    """Return True if at least one row exists for (symbol, interval) in the Hive CSV lake."""
    iv_dir = interval_dir(interval)
    if not iv_dir.exists() or not any(iv_dir.rglob("*.csv")):
        return False
    con = connect_lake()
    try:
        row = con.execute(
            "SELECT 1 FROM klines WHERE interval = ? AND symbol = ? LIMIT 1",
            [interval, symbol.upper().strip()],
        ).fetchone()
        return row is not None
    finally:
        con.close()


def _rename_partition_csvs(iv_dir: Path) -> None:
    """Rename DuckDB default `data_0.csv` files into `klines_YYYY-MM.csv` inside each month folder."""
    for src in sorted(iv_dir.glob("year=*/month=*/data_*.csv")):
        month_dir = src.parent
        year_dir = month_dir.parent
        yr = year_dir.name.split("=", 1)[1]
        mo = month_dir.name.split("=", 1)[1]
        if src.name == "data_0.csv":
            dst = month_dir / f"klines_{yr}-{mo}.csv"
        else:
            part = src.stem.replace("data_", "")
            dst = month_dir / f"klines_{yr}-{mo}_part{part}.csv"
        if dst.exists():
            dst.unlink()
        src.rename(dst)


def _write_table_monthly_hive(con: duckdb.DuckDBPyConnection, table_name: str, interval: str) -> int:
    """Write materialized DuckDB table into interval=X/year=YYYY/month=MM/klines_YYYY-MM.csv."""
    iv_dir = interval_dir(interval)
    iv_dir.parent.mkdir(parents=True, exist_ok=True)
    iv_posix = iv_dir.as_posix()
    con.execute(
        f"""
        COPY (
            SELECT
                CAST(symbol AS VARCHAR) AS symbol,
                CAST(timestamp_ms AS BIGINT) AS timestamp_ms,
                strftime(CAST(datetime_utc AS TIMESTAMP), '%Y-%m-%d %H:%M') AS datetime_utc,
                CAST(open AS DOUBLE) AS open,
                CAST(high AS DOUBLE) AS high,
                CAST(low AS DOUBLE) AS low,
                CAST(close AS DOUBLE) AS close,
                CAST(volume AS DOUBLE) AS volume,
                CAST(year(CAST(datetime_utc AS TIMESTAMP)) AS INTEGER) AS year,
                strftime(CAST(datetime_utc AS TIMESTAMP), '%m') AS month
            FROM {table_name}
            ORDER BY timestamp_ms, symbol
        ) TO '{iv_posix}' (FORMAT CSV, HEADER 1, PARTITION_BY (year, month), OVERWRITE 1);
        """
    )
    _rename_partition_csvs(iv_dir)
    row = con.execute(
        f"SELECT COUNT(*) FROM read_csv('{(iv_dir / '**' / '*.csv').as_posix()}', "
        f"header = true, hive_partitioning = true, types = {{'symbol': 'VARCHAR', 'datetime_utc': 'VARCHAR'}})"
    ).fetchone()
    return int(row[0]) if row else 0


def write_candles_hive(
    symbol: str,
    interval: str,
    rows: list[tuple[int, str, float, float, float, float, float]],
) -> Path:
    """Upsert one symbol's candles into the monthly Hive CSV partitions via DuckDB."""
    sym = symbol.upper().strip()
    iv_dir = interval_dir(interval)

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_csv = Path(tmp_dir) / "candles.csv"
        with tmp_csv.open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["symbol", "timestamp_ms", "datetime_utc", "open", "high", "low", "close", "volume"])
            for r in rows:
                writer.writerow([sym, *r])

        con = duckdb.connect(":memory:")
        try:
            tmp_posix = tmp_csv.as_posix()
            if iv_dir.exists() and any(iv_dir.rglob("*.csv")):
                iv_glob = (iv_dir / "**" / "*.csv").as_posix()
                con.execute(
                    f"""
                    CREATE TEMP TABLE merged_klines AS
                    SELECT
                        CAST(symbol AS VARCHAR) AS symbol,
                        CAST(timestamp_ms AS BIGINT) AS timestamp_ms,
                        CAST(datetime_utc AS VARCHAR) AS datetime_utc,
                        CAST(open AS DOUBLE) AS open,
                        CAST(high AS DOUBLE) AS high,
                        CAST(low AS DOUBLE) AS low,
                        CAST(close AS DOUBLE) AS close,
                        CAST(volume AS DOUBLE) AS volume
                    FROM read_csv('{iv_glob}', header = true, hive_partitioning = true,
                                  types = {{'symbol': 'VARCHAR', 'datetime_utc': 'VARCHAR'}})
                    WHERE symbol != ?
                    UNION ALL
                    SELECT
                        CAST(symbol AS VARCHAR) AS symbol,
                        CAST(timestamp_ms AS BIGINT) AS timestamp_ms,
                        CAST(datetime_utc AS VARCHAR) AS datetime_utc,
                        CAST(open AS DOUBLE) AS open,
                        CAST(high AS DOUBLE) AS high,
                        CAST(low AS DOUBLE) AS low,
                        CAST(close AS DOUBLE) AS close,
                        CAST(volume AS DOUBLE) AS volume
                    FROM read_csv('{tmp_posix}', header = true,
                                  types = {{'symbol': 'VARCHAR', 'datetime_utc': 'VARCHAR'}});
                    """,
                    [sym],
                )
            else:
                con.execute(
                    f"""
                    CREATE TEMP TABLE merged_klines AS
                    SELECT
                        CAST(symbol AS VARCHAR) AS symbol,
                        CAST(timestamp_ms AS BIGINT) AS timestamp_ms,
                        CAST(datetime_utc AS VARCHAR) AS datetime_utc,
                        CAST(open AS DOUBLE) AS open,
                        CAST(high AS DOUBLE) AS high,
                        CAST(low AS DOUBLE) AS low,
                        CAST(close AS DOUBLE) AS close,
                        CAST(volume AS DOUBLE) AS volume
                    FROM read_csv('{tmp_posix}', header = true,
                                  types = {{'symbol': 'VARCHAR', 'datetime_utc': 'VARCHAR'}});
                    """
                )
            _write_table_monthly_hive(con, "merged_klines", interval)
        finally:
            con.close()

    return iv_dir


def repartition_to_monthly(interval: str = "4h") -> int:
    """Repartition existing symbol-split Hive CSV folders into monthly year=YYYY/month=MM/klines_YYYY-MM.csv."""
    iv_dir = interval_dir(interval)
    if not iv_dir.exists() or not any(iv_dir.rglob("*.csv")):
        print(f"No CSV files found under {iv_dir}")
        return 0

    iv_glob = (iv_dir / "**" / "*.csv").as_posix()
    con = duckdb.connect(":memory:")
    try:
        con.execute(
            f"""
            CREATE TEMP TABLE all_rows AS
            SELECT
                CAST(symbol AS VARCHAR) AS symbol,
                CAST(timestamp_ms AS BIGINT) AS timestamp_ms,
                CAST(datetime_utc AS VARCHAR) AS datetime_utc,
                CAST(open AS DOUBLE) AS open,
                CAST(high AS DOUBLE) AS high,
                CAST(low AS DOUBLE) AS low,
                CAST(close AS DOUBLE) AS close,
                CAST(volume AS DOUBLE) AS volume
            FROM read_csv('{iv_glob}', header = true, hive_partitioning = true,
                          types = {{'datetime_utc': 'VARCHAR'}});
            """
        )
        total = _write_table_monthly_hive(con, "all_rows", interval)
    finally:
        con.close()

    # Remove leftover empty symbol=* directories from the previous layout
    for sym_dir in sorted(iv_dir.glob("symbol=*")):
        if sym_dir.is_dir():
            for child in sorted(sym_dir.rglob("*"), reverse=True):
                if child.is_dir():
                    child.rmdir()
            sym_dir.rmdir()

    print(f"Repartitioned interval={interval} into monthly Hive CSVs ({total:,} rows)")
    return total


def load_candles_duckdb(
    symbol: str,
    interval: str = "4h",
    start_year: int | None = None,
    end_year: int | None = None,
) -> list[dict[str, object]]:
    """Load sorted OHLCV candles for one symbol using DuckDB Hive partition pruning."""
    sym = symbol.upper().strip()
    if not has_symbol_data(sym, interval):
        raise FileNotFoundError(f"No Hive CSV data found for {sym} ({interval}) under {LAKE_DIR}")

    where_clauses = ["interval = ?", "symbol = ?"]
    params: list[object] = [interval, sym]
    if start_year is not None:
        where_clauses.append("year >= ?")
        params.append(int(start_year))
    if end_year is not None:
        where_clauses.append("year <= ?")
        params.append(int(end_year))

    sql = (
        "SELECT timestamp_ms, datetime_utc, open, high, low, close, volume "
        "FROM klines "
        f"WHERE {' AND '.join(where_clauses)} "
        "ORDER BY timestamp_ms"
    )
    con = connect_lake()
    try:
        rows = con.execute(sql, params).fetchall()
    finally:
        con.close()

    return [
        {
            "ts": int(r[0]),
            "dt": str(r[1]),
            "open": float(r[2]),
            "high": float(r[3]),
            "low": float(r[4]),
            "close": float(r[5]),
            "volume": float(r[6]),
        }
        for r in rows
    ]


def load_aligned_ohlc_duckdb(
    symbols: list[str],
    interval: str = "4h",
) -> tuple[list[int], dict[str, dict[int, float]], dict[str, dict[int, float]]]:
    """Return aligned (timestamps, close_maps, low_maps) across all symbols in one DuckDB SQL query."""
    clean_syms = [s.upper().strip() for s in symbols]
    placeholders = ", ".join("?" for _ in clean_syms)
    sql = f"""
        WITH filtered AS (
            SELECT symbol, timestamp_ms, close, low
            FROM klines
            WHERE interval = ? AND symbol IN ({placeholders})
        ),
        common_ts AS (
            SELECT timestamp_ms
            FROM filtered
            GROUP BY timestamp_ms
            HAVING COUNT(DISTINCT symbol) = ?
        )
        SELECT f.symbol, f.timestamp_ms, f.close, f.low
        FROM filtered AS f
        INNER JOIN common_ts AS c ON f.timestamp_ms = c.timestamp_ms
        ORDER BY f.timestamp_ms, f.symbol
    """
    params: list[object] = [interval, *clean_syms, len(set(clean_syms))]
    con = connect_lake()
    try:
        rows = con.execute(sql, params).fetchall()
    finally:
        con.close()

    close_maps: dict[str, dict[int, float]] = {s: {} for s in clean_syms}
    low_maps: dict[str, dict[int, float]] = {s: {} for s in clean_syms}
    ts_set: set[int] = set()
    for sym, ts_ms, close_px, low_px in rows:
        t = int(ts_ms)
        s = str(sym)
        ts_set.add(t)
        close_maps[s][t] = float(close_px)
        low_maps[s][t] = float(low_px)

    return sorted(ts_set), close_maps, low_maps


def _print_table(headers: list[str], rows: list[tuple[object, ...]]) -> None:
    str_rows = [[str(v) for v in r] for r in rows]
    widths = [len(h) for h in headers]
    for r in str_rows:
        for idx, cell in enumerate(r):
            widths[idx] = max(widths[idx], len(cell))
    fmt = " | ".join(f"{{:<{w}}}" for w in widths)
    print(fmt.format(*headers))
    print("-+-".join("-" * w for w in widths))
    for r in str_rows:
        print(fmt.format(*r))


def _print_info() -> None:
    if not LAKE_DIR.exists() or not any(LAKE_DIR.rglob("*.csv")):
        print(f"No Hive CSV files found under {LAKE_DIR}")
        return

    con = connect_lake()
    try:
        rows = con.execute(
            """
            SELECT
                interval,
                year,
                printf('%02d', CAST(month AS INTEGER)) AS month,
                COUNT(DISTINCT symbol) AS symbols,
                COUNT(*) AS bars,
                MIN(datetime_utc) AS start_dt,
                MAX(datetime_utc) AS end_dt
            FROM klines
            GROUP BY interval, year, month
            ORDER BY interval, year, CAST(month AS INTEGER)
            """
        ).fetchall()
        tot = con.execute("SELECT COUNT(*), COUNT(DISTINCT symbol) FROM klines").fetchone()
    finally:
        con.close()

    files = list(LAKE_DIR.rglob("*.csv"))
    print(f"=== DuckDB Monthly Hive CSV Lake ({LAKE_DIR}) ===")
    print(f"Total rows: {tot[0]:,} | Symbols: {tot[1]} | Monthly CSV partitions: {len(files)}\n")
    _print_table(["interval", "year", "month", "symbols", "bars", "start_dt", "end_dt"], rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="DuckDB + Monthly Hive CSV Data Lake Manager for crypto_quant")
    parser.add_argument("--info", action="store_true", help="Show monthly Hive partition inventory summary")
    parser.add_argument("--sql", type=str, default=None, help="Run ad-hoc DuckDB SQL query against view `klines`")
    parser.add_argument(
        "--repartition-monthly",
        action="store_true",
        help="Convert existing symbol-split Hive folders into monthly year=YYYY/month=MM/klines_YYYY-MM.csv",
    )
    parser.add_argument("--interval", default="4h", help="Interval to repartition (default 4h)")
    args = parser.parse_args()

    if args.repartition_monthly:
        repartition_to_monthly(args.interval)

    if args.sql:
        con = connect_lake()
        try:
            cur = con.execute(args.sql)
            headers = [d[0] for d in cur.description] if cur.description else []
            rows = cur.fetchall()
        finally:
            con.close()
        if headers:
            _print_table(headers, rows)
        else:
            print("Query executed successfully.")

    if args.info or not (args.repartition_monthly or args.sql):
        _print_info()


if __name__ == "__main__":
    main()
