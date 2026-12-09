#!/usr/bin/env python3
"""Compute per-market signal snapshots during manual sync (Phase 96A).

Reuses the parity path: quant.sqlite -> export_csvs() (imported from
verify-sqlite-to-wasm.py, single source of column lists) -> Node runner with
the SAME quant-wasm.wasm the SPA uses -> default-settings signal-mode run.

Writes local snapshots only:
  prep-data/data/signals/<marketId>.json
  prep-data/data/signals/latest.json
Uploads ride the gated sync-r2 -Upload switch; this script never touches R2.
"""

from __future__ import annotations

import importlib.util
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

PREP_ROOT = Path(__file__).resolve().parents[1]
APP_ROOT = PREP_ROOT.parent
DB_PATH = PREP_ROOT / "data" / "quant.sqlite"
CONFIG_PATH = APP_ROOT / "config" / "markets.json"
WASM_PATH = APP_ROOT / "cloudflare" / "public" / "quant-wasm.wasm"
RUNNER_PATH = Path(__file__).resolve().with_name("compute-signals-runner.mjs")
PARITY_PATH = Path(__file__).resolve().with_name("verify-sqlite-to-wasm.py")
SIGNALS_DIR = PREP_ROOT / "data" / "signals"
SNAPSHOT_SCHEMA_VERSION = 1


def load_parity_module():
    # Kebab-case filename cannot be imported normally; load by path so the
    # CSV export stays single-source (no forked column lists).
    spec = importlib.util.spec_from_file_location("verify_sqlite_to_wasm", PARITY_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def read_previous(market_id: str) -> dict | None:
    path = SIGNALS_DIR / f"{market_id}.json"
    if not path.is_file():
        return None
    try:
        previous = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return previous if isinstance(previous, dict) else None


def write_json(path: Path, payload: dict) -> None:
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def main() -> int:
    if not DB_PATH.is_file():
        print(f"BLOCKED: SQLite not found: {DB_PATH}; run sync-r2 first")
        return 2
    if not WASM_PATH.is_file():
        print(f"BLOCKED: WASM not found: {WASM_PATH}; run engine-wasm/build-wasm.ps1 first")
        return 2
    if not RUNNER_PATH.is_file() or not PARITY_PATH.is_file():
        print("FAIL | compute-signals runner or parity script missing")
        return 1
    node = shutil.which("node")
    if node is None:
        print("BLOCKED: node not found; run on a machine with Node.js")
        return 2

    parity = load_parity_module()
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    conn = sqlite3.connect(str(DB_PATH))
    try:
        daily_csv, crypto_csv = parity.export_csvs(conn)
    finally:
        conn.close()

    with tempfile.TemporaryDirectory(prefix="rebalance-signals-") as temporary:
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
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "").strip()
        print(f"FAIL | signal runner exited with code {completed.returncode}: {detail}")
        return completed.returncode or 1
    try:
        results = json.loads(completed.stdout)["markets"]
    except (json.JSONDecodeError, KeyError, TypeError) as error:
        print(f"FAIL | signal runner output is not the expected JSON: {error}")
        return 1

    expected_ids = [m["id"] for m in config.get("daily_markets", [])]
    expected_ids += [m["id"] for m in config.get("crypto_markets", [])]
    if sorted(results) != sorted(expected_ids):
        print(f"FAIL | runner markets mismatch: {sorted(results)} != {sorted(expected_ids)}")
        return 1

    ts = utc_now_iso()
    SIGNALS_DIR.mkdir(parents=True, exist_ok=True)
    aggregate: dict = {
        "schema_version": SNAPSHOT_SCHEMA_VERSION,
        "generated_at": ts,
        "markets": {},
    }
    for market_id in expected_ids:
        result = results[market_id]
        current_set = list(result["set"])
        previous = read_previous(market_id)
        if previous is None:
            changed = False
            prev_set = None
            prev_ts = None
        else:
            prev_set = previous.get("set")
            prev_ts = previous.get("ts")
            changed = sorted(current_set) != sorted(prev_set or [])
        snapshot = {
            "schema_version": SNAPSHOT_SCHEMA_VERSION,
            "market_id": market_id,
            "regime_bull": result["regime_bull"],
            "action_summary": result["action_summary"],
            "top_k": result["top_k"],
            "set": current_set,
            "currency": result["currency"],
            "ts": ts,
            "changed": changed,
            "prev_set": prev_set,
            "prev_ts": prev_ts,
        }
        write_json(SIGNALS_DIR / f"{market_id}.json", snapshot)
        aggregate["markets"][market_id] = snapshot
        state = "CHANGED" if changed else "unchanged"
        print(f"PASS | signal {market_id} | {state} | set={current_set} | ts={ts}")
    write_json(SIGNALS_DIR / "latest.json", aggregate)
    print(f"ALL SIGNAL SNAPSHOTS WRITTEN | {len(expected_ids)} markets -> {SIGNALS_DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
