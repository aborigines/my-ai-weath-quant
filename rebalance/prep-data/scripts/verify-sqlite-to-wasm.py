#!/usr/bin/env python3
"""Verify Rebalance Quant schema-v2 SQLite data and every market in WASM.

SQLite structural checks always run first. The Node.js WASM checks are never
reported as successful when the runtime or WASM artifact is unavailable.
"""

from __future__ import annotations

import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

PREP_ROOT = Path(__file__).resolve().parents[1]
APP_ROOT = PREP_ROOT.parent
DB_PATH = PREP_ROOT / "data" / "quant.sqlite"
CONFIG_PATH = APP_ROOT / "config" / "markets.json"
WASM_PATH = (
    APP_ROOT
    / "engine-wasm"
    / "target"
    / "wasm32-unknown-unknown"
    / "release"
    / "rebalance_quant_wasm.wasm"
)
RUNNER_PATH = Path(__file__).resolve().with_name("verify-wasm-runner.mjs")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def expected_symbols(config: dict) -> tuple[set[str], set[str]]:
    daily: set[str] = set()
    for market in config.get("daily_markets") or []:
        daily.update(market.get("core_alignment_symbols") or [])
        for asset in market.get("assets") or []:
            if asset.get("fixed_yield_yr") is not None:
                continue  # synthetic fixed-yield asset (e.g. TLMMF-A): generated in-engine, not stored
            if asset.get("data_symbol"):
                daily.add(str(asset["data_symbol"]))
        regime = market.get("regime") or {}
        if regime.get("symbol"):
            daily.add(str(regime["symbol"]))
        for key in ("hurdle_symbol", "fx_symbol"):
            if market.get(key):
                daily.add(str(market[key]))
        for cash in market.get("cash_options") or []:
            if cash.get("data_symbol"):
                daily.add(str(cash["data_symbol"]))

    crypto: set[str] = set()
    for market in config.get("crypto_markets") or []:
        for asset in market.get("assets") or []:
            if asset.get("data_symbol"):
                crypto.add(str(asset["data_symbol"]))
        regime = market.get("regime") or {}
        if regime.get("symbol"):
            crypto.add(str(regime["symbol"]))
    return daily, crypto


def check_sqlite(conn: sqlite3.Connection, config: dict) -> None:
    require(config.get("schema_version") == 2, "markets.json schema_version is not 2")
    tables = {
        row[0]
        for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    }
    require({"daily_bars", "crypto_bars", "sync_meta"} <= tables, f"missing tables: {tables}")
    daily_columns = [row[1] for row in conn.execute("PRAGMA table_info(daily_bars)").fetchall()]
    crypto_columns = [row[1] for row in conn.execute("PRAGMA table_info(crypto_bars)").fetchall()]
    require(
        daily_columns
        == ["symbol", "date_utc", "open", "high", "low", "close", "adj_close", "volume"],
        f"unexpected daily_bars columns: {daily_columns}",
    )
    require("lake" not in daily_columns, "daily_bars still contains the redundant lake column")
    require(
        crypto_columns
        == ["symbol", "ts_ms", "dt_utc", "open", "high", "low", "close", "volume"],
        f"unexpected crypto_bars columns: {crypto_columns}",
    )
    meta = dict(conn.execute("SELECT key, value FROM sync_meta").fetchall())
    require(meta.get("schema_version") == "2", f"SQLite schema_version is not 2: {meta}")
    print("PASS | SQLite schema_version=2 | daily_bars has no lake column")

    daily_count, daily_symbol_count, daily_min, daily_max = conn.execute(
        "SELECT COUNT(*), COUNT(DISTINCT symbol), MIN(date_utc), MAX(date_utc) FROM daily_bars"
    ).fetchone()
    crypto_count, crypto_symbol_count, crypto_min, crypto_max = conn.execute(
        "SELECT COUNT(*), COUNT(DISTINCT symbol), MIN(dt_utc), MAX(dt_utc) FROM crypto_bars"
    ).fetchone()
    require(daily_count > 0 and crypto_count > 0, "daily_bars/crypto_bars must not be empty")
    require(
        int(meta.get("daily_rows", -1)) == daily_count,
        f"daily_rows metadata mismatch: {meta.get('daily_rows')} != {daily_count}",
    )
    require(
        int(meta.get("crypto_rows", -1)) == crypto_count,
        f"crypto_rows metadata mismatch: {meta.get('crypto_rows')} != {crypto_count}",
    )
    require(
        int(meta.get("daily_symbols", -1)) == daily_symbol_count,
        f"daily_symbols metadata mismatch: {meta.get('daily_symbols')} != {daily_symbol_count}",
    )
    require(
        int(meta.get("crypto_symbols", -1)) == crypto_symbol_count,
        f"crypto_symbols metadata mismatch: {meta.get('crypto_symbols')} != {crypto_symbol_count}",
    )
    print(
        f"PASS | SQLite row counts | daily={daily_count} rows/{daily_symbol_count} symbols "
        f"({daily_min}..{daily_max}) | crypto={crypto_count} rows/{crypto_symbol_count} symbols "
        f"({crypto_min}..{crypto_max})"
    )

    actual_daily = {row[0] for row in conn.execute("SELECT DISTINCT symbol FROM daily_bars")}
    actual_crypto = {row[0] for row in conn.execute("SELECT DISTINCT symbol FROM crypto_bars")}
    expected_daily, expected_crypto = expected_symbols(config)
    require(actual_daily == expected_daily, f"daily symbol mismatch: {actual_daily ^ expected_daily}")
    require(actual_crypto == expected_crypto, f"crypto symbol mismatch: {actual_crypto ^ expected_crypto}")
    shld_count, shld_start = conn.execute(
        "SELECT COUNT(*), MIN(date_utc) FROM daily_bars WHERE symbol='SHLD'"
    ).fetchone()
    require(shld_count > 0 and shld_start > daily_min, "SHLD short-history fixture is missing")
    print(
        f"PASS | SQLite config symbol coverage | daily={len(actual_daily)} | crypto={len(actual_crypto)} "
        f"| SHLD={shld_count} rows from {shld_start}"
    )


def export_csvs(conn: sqlite3.Connection) -> tuple[str, str]:
    daily_rows = conn.execute(
        "SELECT symbol, date_utc, open, high, low, close, adj_close, volume "
        "FROM daily_bars ORDER BY date_utc, symbol"
    ).fetchall()
    daily_lines = ["symbol,date_utc,open,high,low,close,adj_close,volume"]
    daily_lines.extend(",".join(str(value) for value in row) for row in daily_rows)

    crypto_rows = conn.execute(
        "SELECT symbol, ts_ms, dt_utc, open, high, low, close, volume "
        "FROM crypto_bars ORDER BY ts_ms, symbol"
    ).fetchall()
    crypto_lines = ["symbol,timestamp_ms,datetime_utc,open,high,low,close,volume"]
    crypto_lines.extend(",".join(str(value) for value in row) for row in crypto_rows)
    return "\n".join(daily_lines) + "\n", "\n".join(crypto_lines) + "\n"


def main() -> int:
    try:
        config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        conn = sqlite3.connect(str(DB_PATH))
        try:
            check_sqlite(conn, config)
            daily_csv, crypto_csv = export_csvs(conn)
        finally:
            conn.close()
    except (OSError, sqlite3.Error, json.JSONDecodeError, RuntimeError, ValueError) as error:
        print(f"FAIL | SQLite structural checks: {error}")
        return 1

    node = shutil.which("node")
    if node is None:
        print("BLOCKED: node not found; run on a machine with Node.js")
        return 2
    if not WASM_PATH.is_file():
        print(f"BLOCKED: WASM not found: {WASM_PATH}; run engine-wasm/build-wasm.ps1 first")
        return 2
    if not RUNNER_PATH.is_file():
        print(f"FAIL | Node runner not found: {RUNNER_PATH}")
        return 1

    with tempfile.TemporaryDirectory(prefix="rebalance-verify-") as temporary:
        temp_dir = Path(temporary)
        daily_path = temp_dir / "daily.csv"
        crypto_path = temp_dir / "crypto.csv"
        daily_path.write_text(daily_csv, encoding="utf-8", newline="\n")
        crypto_path.write_text(crypto_csv, encoding="utf-8", newline="\n")
        completed = subprocess.run(
            [
                node,
                str(RUNNER_PATH),
                str(WASM_PATH),
                str(CONFIG_PATH),
                str(daily_path),
                str(crypto_path),
            ],
            check=False,
        )
        if completed.returncode != 0:
            print(f"FAIL | SQLite->WASM Node runner exited with code {completed.returncode}")
            return completed.returncode or 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
