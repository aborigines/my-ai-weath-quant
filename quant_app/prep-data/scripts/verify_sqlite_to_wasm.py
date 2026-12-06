#!/usr/bin/env python3
"""
End-to-end verification:
  quant.sqlite -> SQL Search checks + CSV export queries -> quant_wasm.wasm (Node.js)
Asserts cent-for-cent parity across all 5 cases.
"""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

PREP_ROOT = Path(__file__).resolve().parents[1]
APP_ROOT = PREP_ROOT.parent
DB_PATH = PREP_ROOT / "data" / "quant.sqlite"
WASM_PATH = APP_ROOT / "engine-wasm" / "target" / "wasm32-unknown-unknown" / "release" / "quant_wasm.wasm"
BRIDGE_PATH = APP_ROOT / "cloudflare" / "public" / "wasm_bridge.js"


def export_csvs(conn: sqlite3.Connection) -> tuple[str, str, str]:
    c_rows = conn.execute(
        "SELECT symbol, ts_ms, dt_utc, open, high, low, close, volume "
        "FROM crypto_bars ORDER BY ts_ms, symbol"
    ).fetchall()
    crypto_lines = ["symbol,timestamp_ms,datetime_utc,open,high,low,close,volume"]
    crypto_lines.extend(",".join(str(x) for x in r) for r in c_rows)

    def dump_daily(lake: str) -> str:
        d_rows = conn.execute(
            "SELECT symbol, date_utc, open, high, low, close, adj_close, volume "
            "FROM daily_bars WHERE lake = ? ORDER BY date_utc, symbol",
            (lake,),
        ).fetchall()
        lines = ["symbol,date_utc,open,high,low,close,adj_close,volume"]
        lines.extend(",".join(str(x) for x in r) for r in d_rows)
        return "\n".join(lines)

    return "\n".join(crypto_lines), dump_daily("wealthx"), dump_daily("etf")


def check_sql_search(conn: sqlite3.Connection) -> None:
    meta = dict(conn.execute("SELECT key, value FROM sync_meta").fetchall())
    assert meta["crypto_rows"] == "52596", f"Unexpected crypto_rows: {meta}"
    assert int(meta["wealthx_rows"]) == 11279, f"Unexpected wealthx_rows: {meta}"
    assert meta["etf_rows"] == "9738", f"Unexpected etf_rows: {meta}"
    print(
        f"PASS | SQLite meta: crypto={meta['crypto_rows']} | "
        f"wealthx={meta['wealthx_rows']} | etf={meta['etf_rows']} | "
        f"usd_thb={meta['usd_thb']} ({meta['usd_thb_date']})"
    )

    ytd_rows = conn.execute(
        """
        WITH bounds AS (
          SELECT symbol, MIN(ts_ms) AS t0, MAX(ts_ms) AS t1
          FROM crypto_bars WHERE dt_utc >= '2026-01-01' GROUP BY symbol
        )
        SELECT b.symbol, ROUND(s.close, 4), ROUND(e.close, 4),
               ROUND((e.close / s.close - 1.0) * 100.0, 2) AS ytd_pct
        FROM bounds b
        JOIN crypto_bars s ON s.symbol = b.symbol AND s.ts_ms = b.t0
        JOIN crypto_bars e ON e.symbol = b.symbol AND e.ts_ms = b.t1
        ORDER BY ytd_pct DESC
        """
    ).fetchall()
    ytd_map = {sym: pct for sym, _, _, pct in ytd_rows}
    assert "XRPUSDT" in ytd_map and "SOLUSDT" in ytd_map
    assert ytd_map["SOLUSDT"] > ytd_map["XRPUSDT"]
    print(
        f"PASS | SQL Search 2026 YTD: SOL={ytd_map['SOLUSDT']}% vs XRP={ytd_map['XRPUSDT']}%"
    )


def main() -> int:
    conn = sqlite3.connect(str(DB_PATH))
    try:
        check_sql_search(conn)
        crypto_csv, wealthx_csv, etf_csv = export_csvs(conn)
    finally:
        conn.close()

    with tempfile.TemporaryDirectory() as tmp:
        tdir = Path(tmp)
        (tdir / "crypto.csv").write_text(crypto_csv, encoding="utf-8")
        (tdir / "wealthx.csv").write_text(wealthx_csv, encoding="utf-8")
        (tdir / "etf.csv").write_text(etf_csv, encoding="utf-8")

        runner = tdir / "run_parity.mjs"
        runner.write_text(
            f"""
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {{ pathToFileURL }} from 'node:url';

const {{ loadQuantWasm }} = await import({json.dumps(BRIDGE_PATH.as_uri())});
const wasmBytes = fs.readFileSync({json.dumps(str(WASM_PATH))});
const engine = await loadQuantWasm(wasmBytes);

const cryptoCsv = fs.readFileSync({json.dumps(str(tdir / 'crypto.csv'))}, 'utf8');
const wealthxCsv = fs.readFileSync({json.dumps(str(tdir / 'wealthx.csv'))}, 'utf8');
const etfCsv = fs.readFileSync({json.dumps(str(tdir / 'etf.csv'))}, 'utf8');

const c1 = engine.runCrypto(cryptoCsv, {{ capital: 1000, top_k: 2, rebal_days: 7, leverage: 1.0 }});
assert.equal(c1.final_equity.toFixed(2), '8484.34');
assert.equal(c1.switches, 330);
console.log(`PASS | SQLite->WASM Crypto Top-2 | End=$${{c1.final_equity.toFixed(2)}} | Sw=${{c1.switches}}`);

const w1 = engine.runWealthx(wealthxCsv, {{ capital: 35000, top_k: 1, cash_fund: 'TLUSGOV' }});
assert.equal(w1.final_equity_thb.toFixed(2), '88003.74');
assert.equal(w1.roi_pct.toFixed(1), '151.4');
assert.equal(w1.cagr_pct.toFixed(1), '20.6');
assert.ok(w1.action_summary.includes('TLDEFENSE'));
console.log(`PASS | SQLite->WASM WealthX TLUSGOV | End=${{w1.final_equity_thb.toFixed(2)}} THB | ROI=${{w1.roi_pct.toFixed(1)}}% | CAGR=${{w1.cagr_pct.toFixed(1)}}%`);

const w2 = engine.runWealthx(wealthxCsv, {{ capital: 35000, top_k: 1, cash_fund: 'TLMMF-A' }});
assert.equal(w2.final_equity_thb.toFixed(2), '87470.41');
assert.equal(w2.roi_pct.toFixed(1), '149.9');
assert.equal(w2.cagr_pct.toFixed(1), '20.5');
console.log(`PASS | SQLite->WASM WealthX TLMMF-A | End=${{w2.final_equity_thb.toFixed(2)}} THB | ROI=${{w2.roi_pct.toFixed(1)}}% | CAGR=${{w2.cagr_pct.toFixed(1)}}%`);

const e2 = engine.runEtf(etfCsv, {{ capital: 1000, top_k: 2 }});
assert.equal(e2.final_equity.toFixed(2), '2736.31');
assert.equal(e2.roi_pct.toFixed(1), '173.6');
assert.equal(e2.cagr_pct.toFixed(1), '22.7');
assert.equal(e2.switches, 149);
console.log(`PASS | SQLite->WASM ETF Top-2 | End=$${{e2.final_equity.toFixed(2)}} | ROI=${{e2.roi_pct.toFixed(1)}}% | Sw=${{e2.switches}}`);

const e1 = engine.runEtf(etfCsv, {{ capital: 1000, top_k: 1 }});
assert.equal(e1.final_equity.toFixed(2), '2434.57');
assert.equal(e1.roi_pct.toFixed(1), '143.5');
assert.equal(e1.cagr_pct.toFixed(1), '19.8');
assert.equal(e1.switches, 43);
console.log(`PASS | SQLite->WASM ETF Top-1 | End=$${{e1.final_equity.toFixed(2)}} | ROI=${{e1.roi_pct.toFixed(1)}}% | Sw=${{e1.switches}}`);

console.log('ALL SQLITE -> WASM PARITY CHECKS PASSED!');
""",
            encoding="utf-8",
        )
        subprocess.run(["node", str(runner)], check=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
