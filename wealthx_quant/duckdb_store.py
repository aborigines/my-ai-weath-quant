#!/usr/bin/env python3
"""DuckDB + Monthly Hive-Partitioned CSV storage and query engine for wealthx_quant."""

from __future__ import annotations

import argparse
import csv
from pathlib import Path
import tempfile

import duckdb

DATA_DIR = Path(__file__).with_name("data")
LAKE_DIR = DATA_DIR / "prices"


def interval_dir(interval: str = "1d") -> Path:
    """Return Hive interval partition directory (contains year=YYYY/month=MM/)."""
    return LAKE_DIR / f"interval={interval}"


def lake_glob() -> str:
    """Return POSIX glob string matching all Hive monthly CSV files under data/prices/."""
    return (LAKE_DIR / "**" / "*.csv").as_posix()


def connect_lake() -> duckdb.DuckDBPyConnection:
    """Open an in-memory DuckDB connection and expose the Hive monthly CSV lake as view `prices`."""
    con = duckdb.connect(":memory:")
    if LAKE_DIR.exists() and any(LAKE_DIR.rglob("*.csv")):
        con.execute(
            f"CREATE OR REPLACE VIEW prices AS "
            f"SELECT * FROM read_csv('{lake_glob()}', header = true, hive_partitioning = true, "
            f"types = {{'symbol': 'VARCHAR', 'date_utc': 'VARCHAR'}});"
        )
    return con


def has_symbol_data(symbol: str, interval: str = "1d") -> bool:
    """Return True if at least one row exists for (symbol, interval) in the Hive CSV lake."""
    iv_dir = interval_dir(interval)
    if not iv_dir.exists() or not any(iv_dir.rglob("*.csv")):
        return False
    con = connect_lake()
    try:
        row = con.execute(
            "SELECT 1 FROM prices WHERE interval = ? AND symbol = ? LIMIT 1",
            [interval, symbol.upper().strip()],
        ).fetchone()
        return row is not None
    finally:
        con.close()


def _rename_partition_csvs(iv_dir: Path) -> None:
    """Rename DuckDB default `data_0.csv` files into `prices_YYYY-MM.csv` inside each month folder."""
    for src in sorted(iv_dir.glob("year=*/month=*/data_*.csv")):
        month_dir = src.parent
        year_dir = month_dir.parent
        yr = year_dir.name.split("=", 1)[1]
        mo = month_dir.name.split("=", 1)[1]
        if src.name == "data_0.csv":
            dst = month_dir / f"prices_{yr}-{mo}.csv"
        else:
            part = src.stem.replace("data_", "")
            dst = month_dir / f"prices_{yr}-{mo}_part{part}.csv"
        if dst.exists():
            dst.unlink()
        src.rename(dst)


def _write_table_monthly_hive(con: duckdb.DuckDBPyConnection, table_name: str, interval: str) -> int:
    """Write materialized DuckDB table into interval=X/year=YYYY/month=MM/prices_YYYY-MM.csv."""
    iv_dir = interval_dir(interval)
    iv_dir.parent.mkdir(parents=True, exist_ok=True)
    iv_posix = iv_dir.as_posix()
    con.execute(
        f"""
        COPY (
            SELECT
                CAST(symbol AS VARCHAR) AS symbol,
                CAST(date_utc AS VARCHAR) AS date_utc,
                CAST(open AS DOUBLE) AS open,
                CAST(high AS DOUBLE) AS high,
                CAST(low AS DOUBLE) AS low,
                CAST(close AS DOUBLE) AS close,
                CAST(adj_close AS DOUBLE) AS adj_close,
                CAST(volume AS DOUBLE) AS volume,
                CAST(substr(date_utc, 1, 4) AS INTEGER) AS year,
                substr(date_utc, 6, 2) AS month
            FROM {table_name}
            ORDER BY date_utc, symbol
        ) TO '{iv_posix}' (FORMAT CSV, HEADER 1, PARTITION_BY (year, month), OVERWRITE 1);
        """
    )
    _rename_partition_csvs(iv_dir)
    row = con.execute(
        f"SELECT COUNT(*) FROM read_csv('{(iv_dir / '**' / '*.csv').as_posix()}', "
        f"header = true, hive_partitioning = true, types = {{'symbol': 'VARCHAR', 'date_utc': 'VARCHAR'}})"
    ).fetchone()
    return int(row[0]) if row else 0


def write_prices_hive(
    symbol: str,
    interval: str,
    rows: list[tuple[str, float, float, float, float, float, float]],
) -> Path:
    """Upsert one symbol's (date_utc, open, high, low, close, adj_close, volume) rows into Hive CSV."""
    sym = symbol.upper().strip()
    iv_dir = interval_dir(interval)

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_csv = Path(tmp_dir) / "prices.csv"
        with tmp_csv.open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["symbol", "date_utc", "open", "high", "low", "close", "adj_close", "volume"])
            for r in rows:
                writer.writerow([sym, *r])

        con = duckdb.connect(":memory:")
        try:
            tmp_posix = tmp_csv.as_posix()
            if iv_dir.exists() and any(iv_dir.rglob("*.csv")):
                iv_glob = (iv_dir / "**" / "*.csv").as_posix()
                con.execute(
                    f"""
                    CREATE TEMP TABLE merged_prices AS
                    SELECT
                        CAST(symbol AS VARCHAR) AS symbol,
                        CAST(date_utc AS VARCHAR) AS date_utc,
                        CAST(open AS DOUBLE) AS open,
                        CAST(high AS DOUBLE) AS high,
                        CAST(low AS DOUBLE) AS low,
                        CAST(close AS DOUBLE) AS close,
                        CAST(adj_close AS DOUBLE) AS adj_close,
                        CAST(volume AS DOUBLE) AS volume
                    FROM read_csv('{iv_glob}', header = true, hive_partitioning = true,
                                  types = {{'symbol': 'VARCHAR', 'date_utc': 'VARCHAR'}})
                    WHERE symbol != ?
                    UNION ALL
                    SELECT
                        CAST(symbol AS VARCHAR) AS symbol,
                        CAST(date_utc AS VARCHAR) AS date_utc,
                        CAST(open AS DOUBLE) AS open,
                        CAST(high AS DOUBLE) AS high,
                        CAST(low AS DOUBLE) AS low,
                        CAST(close AS DOUBLE) AS close,
                        CAST(adj_close AS DOUBLE) AS adj_close,
                        CAST(volume AS DOUBLE) AS volume
                    FROM read_csv('{tmp_posix}', header = true,
                                  types = {{'symbol': 'VARCHAR', 'date_utc': 'VARCHAR'}});
                    """,
                    [sym],
                )
            else:
                con.execute(
                    f"""
                    CREATE TEMP TABLE merged_prices AS
                    SELECT
                        CAST(symbol AS VARCHAR) AS symbol,
                        CAST(date_utc AS VARCHAR) AS date_utc,
                        CAST(open AS DOUBLE) AS open,
                        CAST(high AS DOUBLE) AS high,
                        CAST(low AS DOUBLE) AS low,
                        CAST(close AS DOUBLE) AS close,
                        CAST(adj_close AS DOUBLE) AS adj_close,
                        CAST(volume AS DOUBLE) AS volume
                    FROM read_csv('{tmp_posix}', header = true,
                                  types = {{'symbol': 'VARCHAR', 'date_utc': 'VARCHAR'}});
                    """
                )
            _write_table_monthly_hive(con, "merged_prices", interval)
        finally:
            con.close()

    return iv_dir


def load_prices_duckdb(symbol: str, interval: str = "1d") -> list[dict[str, object]]:
    """Load sorted OHLCV + adj_close bars for one symbol using DuckDB."""
    sym = symbol.upper().strip()
    if not has_symbol_data(sym, interval):
        raise FileNotFoundError(f"No Hive CSV data found for {sym} ({interval}) under {LAKE_DIR}")

    con = connect_lake()
    try:
        rows = con.execute(
            "SELECT date_utc, open, high, low, close, adj_close, volume "
            "FROM prices WHERE interval = ? AND symbol = ? ORDER BY date_utc",
            [interval, sym],
        ).fetchall()
    finally:
        con.close()

    return [
        {
            "date": str(r[0]),
            "open": float(r[1]),
            "high": float(r[2]),
            "low": float(r[3]),
            "close": float(r[4]),
            "adj_close": float(r[5]),
            "volume": float(r[6]),
        }
        for r in rows
    ]


def load_aligned_adjclose_duckdb(
    symbols: list[str],
    interval: str = "1d",
) -> tuple[list[str], dict[str, dict[str, float]], dict[str, dict[str, float]]]:
    """Return aligned (dates, adj_close_maps, raw_close_maps) across all symbols in one DuckDB query."""
    clean_syms = [s.upper().strip() for s in symbols]
    placeholders = ", ".join("?" for _ in clean_syms)
    sql = f"""
        WITH filtered AS (
            SELECT symbol, date_utc, adj_close, close
            FROM prices
            WHERE interval = ? AND symbol IN ({placeholders})
        ),
        common_dates AS (
            SELECT date_utc
            FROM filtered
            GROUP BY date_utc
            HAVING COUNT(DISTINCT symbol) = ?
        )
        SELECT f.symbol, f.date_utc, f.adj_close, f.close
        FROM filtered AS f
        INNER JOIN common_dates AS c ON f.date_utc = c.date_utc
        ORDER BY f.date_utc, f.symbol
    """
    params: list[object] = [interval, *clean_syms, len(set(clean_syms))]
    con = connect_lake()
    try:
        rows = con.execute(sql, params).fetchall()
    finally:
        con.close()

    adj_maps: dict[str, dict[str, float]] = {s: {} for s in clean_syms}
    close_maps: dict[str, dict[str, float]] = {s: {} for s in clean_syms}
    date_set: set[str] = set()
    for sym, dt_str, adj_px, raw_px in rows:
        d = str(dt_str)
        s = str(sym)
        date_set.add(d)
        adj_maps[s][d] = float(adj_px)
        close_maps[s][d] = float(raw_px)

    return sorted(date_set), adj_maps, close_maps


def load_prices_map_duckdb(
    symbols: list[str],
    core_symbols: list[str],
    interval: str = "1d",
) -> tuple[list[str], dict[str, dict[str, float]], dict[str, dict[str, float]]]:
    """Align calendar on `core_symbols` while loading newer ETFs (e.g. SHLD) dynamically from inception."""
    clean_syms = [s.upper().strip() for s in symbols]
    clean_core = [s.upper().strip() for s in core_symbols]
    all_ph = ", ".join("?" for _ in clean_syms)
    core_ph = ", ".join("?" for _ in clean_core)
    sql = f"""
        WITH core_dates AS (
            SELECT date_utc
            FROM prices
            WHERE interval = ? AND symbol IN ({core_ph})
            GROUP BY date_utc
            HAVING COUNT(DISTINCT symbol) = ?
        )
        SELECT p.symbol, p.date_utc, p.adj_close, p.close
        FROM prices AS p
        INNER JOIN core_dates AS c ON p.date_utc = c.date_utc
        WHERE p.interval = ? AND p.symbol IN ({all_ph})
        ORDER BY p.date_utc, p.symbol
    """
    params: list[object] = [interval, *clean_core, len(set(clean_core)), interval, *clean_syms]
    con = connect_lake()
    try:
        rows = con.execute(sql, params).fetchall()
    finally:
        con.close()

    adj_maps: dict[str, dict[str, float]] = {s: {} for s in clean_syms}
    close_maps: dict[str, dict[str, float]] = {s: {} for s in clean_syms}
    date_set: set[str] = set()
    for sym, dt_str, adj_px, raw_px in rows:
        d = str(dt_str)
        s = str(sym)
        date_set.add(d)
        adj_maps[s][d] = float(adj_px)
        close_maps[s][d] = float(raw_px)

    return sorted(date_set), adj_maps, close_maps


def load_fx_series_duckdb(fx_symbol: str = "THB=X", interval: str = "1d") -> dict[str, float]:
    """Load sorted {date_utc: close_fx} map for FX series (e.g., USD/THB)."""
    sym = fx_symbol.upper().strip()
    if not has_symbol_data(sym, interval):
        raise FileNotFoundError(f"No FX Hive CSV data found for {sym} ({interval}) under {LAKE_DIR}")

    con = connect_lake()
    try:
        rows = con.execute(
            "SELECT date_utc, close FROM prices WHERE interval = ? AND symbol = ? ORDER BY date_utc",
            [interval, sym],
        ).fetchall()
    finally:
        con.close()

    return {str(r[0]): float(r[1]) for r in rows}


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
                MIN(date_utc) AS start_date,
                MAX(date_utc) AS end_date
            FROM prices
            GROUP BY interval, year, month
            ORDER BY interval, year, CAST(month AS INTEGER)
            """
        ).fetchall()
        tot = con.execute("SELECT COUNT(*), COUNT(DISTINCT symbol) FROM prices").fetchone()
    finally:
        con.close()

    files = list(LAKE_DIR.rglob("*.csv"))
    print(f"=== DuckDB Monthly WealthX Hive CSV Lake ({LAKE_DIR}) ===")
    print(f"Total rows: {tot[0]:,} | Symbols: {tot[1]} | Monthly CSV partitions: {len(files)}\n")
    _print_table(["interval", "year", "month", "symbols", "bars", "start_date", "end_date"], rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="DuckDB + Monthly Hive CSV Data Lake Manager for wealthx_quant")
    parser.add_argument("--info", action="store_true", help="Show monthly Hive partition inventory summary")
    parser.add_argument("--sql", type=str, default=None, help="Run ad-hoc DuckDB SQL query against view `prices`")
    args = parser.parse_args()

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

    if args.info or not args.sql:
        _print_info()


if __name__ == "__main__":
    main()
