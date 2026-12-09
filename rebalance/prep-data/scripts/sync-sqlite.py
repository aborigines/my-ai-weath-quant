#!/usr/bin/env python3
"""Build the Rebalance Quant v2 data lake (``quant.sqlite``, schema v2).

Reads ``config/markets.json``, downloads/caches Yahoo Finance daily bars,
official Thai fund NAV history (assets carrying ``nav_source``/``nav_code``:
``talis``, ``ktam``, ``scbam``, ``oneam``) and Binance 4h klines under
``prep-data/data/`` (Hive-style monthly CSV layout, one copy per ticker), then
rebuilds ``prep-data/data/quant.sqlite`` with deduplicated ``daily_bars``
(no ``lake`` column) and ``schema_version = "2"``.

Zero third-party dependencies (Python standard library only).
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import math
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

USER_AGENT = "Mozilla/5.0 (compatible; RebalanceQuant/2.0)"
# Fund-manager sites intermittently reject the plain bot UA / bare requests.
BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
BROWSER_ACCEPT = "application/json, text/html;q=0.9, */*;q=0.8"

YAHOO_CHART_URL = (
    "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    "?period1={p1}&period2={p2}&interval=1d&events=div%2Csplits"
)
BINANCE_MONTHLY_ZIP_URL = (
    "https://data.binance.vision/data/spot/monthly/klines/{symbol}/4h/{symbol}-4h-{ym}.zip"
)
BINANCE_KLINES_URL = (
    "https://data-api.binance.vision/api/v3/klines"
    "?symbol={symbol}&interval=4h&startTime={start_ms}&endTime={end_ms}&limit=1000"
)
# Phase 97: official Talis NAV history (since inception via start_fund button
# name accepted as a GET param). Columns: date d/m/Y | NAV | net assets | ...
TALIS_NAV_TABLE_URL = (
    "https://nav.talisam.co.th/index_NAV_Sum_Table.jsp"
    "?p_fund_code={code}&p_lang=TH&start_fund=start_fund"
)
# Phase 98: remaining Thai fund managers (see PLAN-thai-nav.md).
# KTAM: HTML page with an inline ``const navDataAll = [["YYYY-MM-DD", nav, ...]]``.
KTAM_NAV_PAGE_URL = "https://www.ktam.co.th/page/th/nav-list-table/fifetf-fund-information/{code}"
# SCBAM: JSON ``[{"AsOfDate": "/Date(<ms>)/", "NAV_U": <float>}, ...]``; the ms
# value is Bangkok midnight, so the date must be read in +07:00 (not UTC).
SCBAM_NAV_JSON_URL = "https://www.scbam.com/funddata/navinc/NAVINC_{code}.json"
# ONEAM: POST JSON API, ~4-month rolling window only (no inception history).
ONEAM_NAV_HISTORY_URL = "https://api.one-asset.com/api/Fund/GetNAVHistory"

BANGKOK_TZ = dt.timezone(dt.timedelta(hours=7))
NAV_SOURCES = ("talis", "ktam", "scbam", "oneam")
SCBAM_RETRY_PAUSE_SEC = 2.0

DAILY_START = dt.date(2021, 1, 1)
DAILY_OVERLAP_DAYS = 7
CRYPTO_YEARS = 4.0
REQUEST_PAUSE_SEC = 0.08

DAILY_COLUMNS = ("symbol", "date_utc", "open", "high", "low", "close", "adj_close", "volume")
CRYPTO_COLUMNS = ("symbol", "timestamp_ms", "datetime_utc", "open", "high", "low", "close", "volume")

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
    symbol TEXT NOT NULL,
    date_utc TEXT NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    adj_close REAL NOT NULL,
    volume REAL NOT NULL,
    PRIMARY KEY (symbol, date_utc)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_daily_date ON daily_bars (date_utc);

CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


class FetchError(RuntimeError):
    """Raised when a remote provider cannot be reached or returns bad data."""


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------
def http_get(url: str, timeout: int = 30, headers: dict[str, str] | None = None) -> bytes:
    merged = {"User-Agent": USER_AGENT}
    if headers:
        merged.update(headers)
    request = urllib.request.Request(url, headers=merged)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def http_post_json(
    url: str,
    payload: dict,
    timeout: int = 30,
    headers: dict[str, str] | None = None,
) -> bytes:
    merged = {"User-Agent": USER_AGENT, "Content-Type": "application/json"}
    if headers:
        merged.update(headers)
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=body, headers=merged, method="POST")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def fmt_dt_utc(ts_ms: int) -> str:
    moment = dt.datetime.fromtimestamp(ts_ms / 1000.0, tz=dt.timezone.utc)
    return moment.strftime("%Y-%m-%d %H:%M")


def normalize_ts_ms(value: int) -> int:
    """Normalize Binance timestamps (some datasets switched to microseconds)."""
    while value > 10**14:
        value //= 1000
    return value


def month_start_ms(year: int, month: int) -> int:
    moment = dt.datetime(year, month, 1, tzinfo=dt.timezone.utc)
    return int(moment.timestamp() * 1000)


def add_month(year: int, month: int) -> tuple[int, int]:
    return (year + 1, 1) if month == 12 else (year, month + 1)


def month_range(start: tuple[int, int], end: tuple[int, int]) -> list[tuple[int, int]]:
    months: list[tuple[int, int]] = []
    year, month = start
    while (year, month) <= end:
        months.append((year, month))
        year, month = add_month(year, month)
    return months


# ---------------------------------------------------------------------------
# Config -> symbol union (single source of truth)
# ---------------------------------------------------------------------------
def load_config(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as handle:
        config = json.load(handle)
    if not isinstance(config, dict):
        raise SystemExit(f"[error] {path}: config root must be a JSON object")
    return config


def collect_symbols(config: dict) -> tuple[list[str], list[str]]:
    """Return the sorted union of (daily Yahoo symbols, crypto Binance symbols).

    Official-NAV assets (any entry carrying ``nav_source``) are fetched from
    their manager's NAV feed by ``collect_nav_assets``/``fetch_nav`` instead, so
    they are excluded here. Core alignment symbols stay in the Yahoo union even
    when no asset proxies them anymore (the engine requires them for date
    alignment).
    """
    daily: set[str] = set()
    for market in config.get("daily_markets") or []:
        for asset in market.get("assets") or []:
            if asset.get("fixed_yield_yr") is not None:
                continue  # synthetic fixed-yield asset: generated in-engine, not fetched
            if asset.get("nav_source"):
                continue  # official NAV source (Phase 97/98)
            symbol = asset.get("data_symbol")
            if symbol:
                daily.add(str(symbol))
        for symbol in market.get("core_alignment_symbols") or []:
            if symbol:
                daily.add(str(symbol))
        regime = market.get("regime") or {}
        if regime.get("symbol"):
            daily.add(str(regime["symbol"]))
        for key in ("hurdle_symbol", "fx_symbol"):
            if market.get(key):
                daily.add(str(market[key]))
        for cash in market.get("cash_options") or []:
            if cash.get("nav_source"):
                continue
            symbol = cash.get("data_symbol")
            if symbol:
                daily.add(str(symbol))

    crypto: set[str] = set()
    for market in config.get("crypto_markets") or []:
        for asset in market.get("assets") or []:
            symbol = asset.get("data_symbol")
            if symbol:
                crypto.add(str(symbol))
        regime = market.get("regime") or {}
        if regime.get("symbol"):
            crypto.add(str(regime["symbol"]))

    return sorted(daily), sorted(crypto)


def collect_nav_assets(config: dict) -> list[tuple[str, str, str]]:
    """Return sorted (symbol id, nav_source, nav_code) triples for official-NAV entries."""
    triples: list[tuple[str, str, str]] = []
    for market in config.get("daily_markets") or []:
        for entry in (market.get("assets") or []) + (market.get("cash_options") or []):
            source = entry.get("nav_source")
            if not source:
                continue
            if source not in NAV_SOURCES:
                raise SystemExit(
                    f"[error] entry {entry.get('id')!r}: unknown nav_source {source!r} "
                    f"(expected one of {', '.join(NAV_SOURCES)})"
                )
            code = entry.get("nav_code")
            if not code:
                raise SystemExit(
                    f"[error] entry {entry.get('id')!r}: nav_source without nav_code in config"
                )
            symbol = entry.get("data_symbol") or entry.get("id")
            if not symbol:
                raise SystemExit(f"[error] NAV entry {code!r}: no data_symbol/id in config")
            triples.append((str(symbol), str(source), str(code)))
    return sorted(triples)


# ---------------------------------------------------------------------------
# Hive cache layout (same monthly partitions as v1, lake column dropped)
# ---------------------------------------------------------------------------
def daily_dir(cache_root: Path) -> Path:
    return cache_root / "daily" / "interval=1d"


def daily_month_path(cache_root: Path, year: int, month: int) -> Path:
    return (
        daily_dir(cache_root)
        / f"year={year:04d}"
        / f"month={month:02d}"
        / f"prices_{year:04d}-{month:02d}.csv"
    )


def crypto_dir(cache_root: Path) -> Path:
    return cache_root / "crypto" / "interval=4h"


def crypto_month_path(cache_root: Path, year: int, month: int) -> Path:
    return (
        crypto_dir(cache_root)
        / f"year={year:04d}"
        / f"month={month:02d}"
        / f"klines_{year:04d}-{month:02d}.csv"
    )


def daily_row(values: dict[str, str]) -> tuple:
    return (
        values["symbol"],
        values["date_utc"],
        float(values["open"]),
        float(values["high"]),
        float(values["low"]),
        float(values["close"]),
        float(values["adj_close"]),
        float(values["volume"]),
    )


def crypto_row(values: dict[str, str]) -> tuple:
    return (
        values["symbol"],
        int(values["timestamp_ms"]),
        values["datetime_utc"],
        float(values["open"]),
        float(values["high"]),
        float(values["low"]),
        float(values["close"]),
        float(values["volume"]),
    )


def load_daily_cache(cache_root: Path) -> dict[str, dict[str, tuple]]:
    cache: dict[str, dict[str, tuple]] = {}
    for path in sorted(daily_dir(cache_root).rglob("*.csv")):
        with path.open("r", encoding="utf-8", newline="") as handle:
            for values in csv.DictReader(handle):
                row = daily_row(values)
                cache.setdefault(row[0], {})[row[1]] = row
    return cache


def load_crypto_cache(cache_root: Path) -> dict[str, dict[int, tuple]]:
    cache: dict[str, dict[int, tuple]] = {}
    for path in sorted(crypto_dir(cache_root).rglob("*.csv")):
        with path.open("r", encoding="utf-8", newline="") as handle:
            for values in csv.DictReader(handle):
                row = crypto_row(values)
                cache.setdefault(row[0], {})[row[1]] = row
    return cache


def read_crypto_month(path: Path, symbol: str) -> dict[int, tuple]:
    rows: dict[int, tuple] = {}
    if not path.exists():
        return rows
    with path.open("r", encoding="utf-8", newline="") as handle:
        for values in csv.DictReader(handle):
            if values["symbol"] != symbol:
                continue
            row = crypto_row(values)
            rows[row[1]] = row
    return rows


def write_daily_month(cache_root: Path, year: int, month: int, symbol: str, rows: dict[str, tuple]) -> None:
    """Merge one symbol's rows into a monthly partition, keeping other symbols."""
    path = daily_month_path(cache_root, year, month)
    merged: dict[tuple[str, str], tuple] = {}
    if path.exists():
        with path.open("r", encoding="utf-8", newline="") as handle:
            for values in csv.DictReader(handle):
                if values["symbol"] == symbol:
                    continue
                row = daily_row(values)
                merged[(row[0], row[1])] = row
    for row in rows.values():
        merged[(row[0], row[1])] = row

    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(DAILY_COLUMNS)
        for key in sorted(merged):
            writer.writerow(merged[key])


def write_crypto_month(cache_root: Path, year: int, month: int, symbol: str, rows: dict[int, tuple]) -> None:
    """Merge one symbol's rows into a monthly partition, keeping other symbols."""
    path = crypto_month_path(cache_root, year, month)
    merged: dict[tuple[str, int], tuple] = {}
    if path.exists():
        with path.open("r", encoding="utf-8", newline="") as handle:
            for values in csv.DictReader(handle):
                if values["symbol"] == symbol:
                    continue
                row = crypto_row(values)
                merged[(row[0], row[1])] = row
    for row in rows.values():
        merged[(row[0], row[1])] = row

    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(CRYPTO_COLUMNS)
        for key in sorted(merged):
            writer.writerow(merged[key])


# ---------------------------------------------------------------------------
# Yahoo Finance daily bars
# ---------------------------------------------------------------------------
def fetch_yahoo_daily(symbol: str, start_date: dt.date) -> dict[str, tuple]:
    now = dt.datetime.now(tz=dt.timezone.utc)
    p1 = int(dt.datetime.combine(start_date, dt.time(0, 0), tzinfo=dt.timezone.utc).timestamp())
    p2 = int(now.timestamp())
    url = YAHOO_CHART_URL.format(symbol=urllib.parse.quote(symbol, safe=""), p1=p1, p2=p2)

    try:
        payload = json.loads(http_get(url).decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        raise FetchError(str(exc)) from exc

    chart = (payload or {}).get("chart") or {}
    results = chart.get("result") or []
    if not results:
        raise FetchError(f"empty chart result ({chart.get('error')})")

    result = results[0]
    timestamps = result.get("timestamp") or []
    quote = ((result.get("indicators") or {}).get("quote") or [{}])[0]
    adj_close = ((result.get("indicators") or {}).get("adjclose") or [{}])[0].get("adjclose") or []

    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    rows: dict[str, tuple] = {}
    for index, timestamp in enumerate(timestamps):
        if timestamp is None or index >= len(closes) or closes[index] is None:
            continue
        close = float(closes[index])
        adj = float(adj_close[index]) if index < len(adj_close) and adj_close[index] is not None else close
        open_ = float(opens[index]) if index < len(opens) and opens[index] is not None else close
        high = float(highs[index]) if index < len(highs) and highs[index] is not None else close
        low = float(lows[index]) if index < len(lows) and lows[index] is not None else close
        volume = float(volumes[index]) if index < len(volumes) and volumes[index] is not None else 0.0
        date_utc = dt.datetime.fromtimestamp(int(timestamp), tz=dt.timezone.utc).strftime("%Y-%m-%d")
        rows[date_utc] = (symbol, date_utc, open_, high, low, close, adj, volume)
    return rows


def nav_row(symbol: str, date_utc: str, nav: float) -> tuple:
    """Flat NAV bar: open=high=low=close=adj_close=NAV, volume=0."""
    return (symbol, date_utc, nav, nav, nav, nav, nav, 0.0)


def parse_iso_date(value: object) -> str | None:
    """Return ``YYYY-MM-DD`` for an ISO-ish date string, else ``None``."""
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", value[:10])
    if not match:
        return None
    try:
        return dt.date(*(int(part) for part in match.groups())).isoformat()
    except ValueError:
        return None


def parse_nav(value: object) -> float | None:
    """Positive finite NAV as float, else ``None`` (skips blanks/zero quotes)."""
    try:
        nav = float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return None
    if not math.isfinite(nav) or nav <= 0.0:
        return None
    return nav


def fetch_talis_nav(symbol: str, code: str) -> dict[str, tuple]:
    """Full since-inception official NAV history for one Talis fund (THB).

    Stored as flat daily bars (open=high=low=close=adj_close=NAV, volume=0);
    the engine skips FX/drag for these via ``price_currency`` (Phase 97B).
    """
    url = TALIS_NAV_TABLE_URL.format(code=urllib.parse.quote(str(code), safe=""))
    try:
        html = http_get(url).decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise FetchError(str(exc)) from exc

    rows: dict[str, tuple] = {}
    pattern = re.compile(
        r'<td class="center col-xs-1">\s*(\d{1,2}/\d{1,2}/\d{4})\s*</td>\s*'
        r'<td class="center col-xs-1">\s*([\d,]+\.?\d*)\s*</td>'
    )
    for date_raw, nav_raw in pattern.findall(html):
        day, month, year = (int(part) for part in date_raw.split("/"))
        try:
            date_utc = dt.date(year, month, day).isoformat()
        except ValueError:
            continue
        try:
            nav = float(nav_raw.replace(",", ""))
        except ValueError:
            continue
        if not (nav > 0.0 and nav == nav):
            continue
        rows[date_utc] = nav_row(symbol, date_utc, nav)
    if not rows:
        raise FetchError(f"no NAV rows parsed for fund code {code}")
    return rows


def extract_json_array(text: str, marker: str) -> str | None:
    """Return the JSON array literal following ``marker`` (balanced-bracket scan)."""
    marker_at = text.find(marker)
    if marker_at < 0:
        return None
    start = text.find("[", marker_at)
    if start < 0:
        return None
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "[":
            depth += 1
        elif char == "]":
            depth -= 1
            if depth == 0:
                return text[start : index + 1]
    return None


def fetch_ktam_nav(symbol: str, code: str) -> dict[str, tuple]:
    """Full since-inception official NAV history for one KTAM fund (THB).

    The fund page embeds ``const navDataAll = [["YYYY-MM-DD", nav, ...], ...];``
    where the date is already the (Thai local) NAV date.
    """
    url = KTAM_NAV_PAGE_URL.format(code=urllib.parse.quote(str(code), safe=""))
    try:
        html = http_get(
            url,
            headers={"User-Agent": BROWSER_USER_AGENT, "Accept": BROWSER_ACCEPT},
        ).decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise FetchError(str(exc)) from exc

    literal = extract_json_array(html, "navDataAll")
    if literal is None:
        raise FetchError(f"inline navDataAll array not found for KTAM code {code}")
    try:
        table = json.loads(literal)
    except json.JSONDecodeError as exc:
        raise FetchError(f"unparsable navDataAll array for KTAM code {code}: {exc}") from exc
    if not isinstance(table, list) or not table:
        raise FetchError(f"empty navDataAll array for KTAM code {code}")

    rows: dict[str, tuple] = {}
    for entry in table:
        if not isinstance(entry, list) or len(entry) < 2:
            continue
        date_utc = parse_iso_date(entry[0])
        nav = parse_nav(entry[1])
        if date_utc is None or nav is None:
            continue
        rows[date_utc] = nav_row(symbol, date_utc, nav)
    if not rows:
        raise FetchError(f"no NAV rows parsed for KTAM code {code}")
    return rows


def fetch_scbam_nav(symbol: str, code: str) -> dict[str, tuple]:
    """Full since-inception official NAV history for one SCBAM fund (THB).

    ``NAVINC_<code>.json`` returns ``[{"AsOfDate": "/Date(<ms>)/", "NAV_U": ...}]``
    where the epoch ms is *Bangkok midnight*: convert in +07:00 (a UTC conversion
    shifts every date one day early). The site intermittently answers 406 to bare
    requests, so retry once after a short pause.
    """
    url = SCBAM_NAV_JSON_URL.format(code=urllib.parse.quote(str(code), safe=""))
    headers = {
        "User-Agent": BROWSER_USER_AGENT,
        "Accept": BROWSER_ACCEPT,
        "Accept-Language": "th-TH,th;q=0.9,en;q=0.8",
    }
    raw: bytes | None = None
    for attempt in (1, 2):
        try:
            raw = http_get(url, headers=headers)
        except urllib.error.HTTPError as exc:
            if attempt == 1 and exc.code in (406, 429, 503):
                print(f"[warn] SCBAM {code}: HTTP {exc.code}; retrying once")
                time.sleep(SCBAM_RETRY_PAUSE_SEC)
                continue
            raise FetchError(f"HTTP {exc.code} for {url}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise FetchError(str(exc)) from exc
        break
    if raw is None:
        raise FetchError(f"no NAVINC response for SCBAM code {code}")

    try:
        payload = json.loads(raw.decode("utf-8", errors="replace"))
    except json.JSONDecodeError as exc:
        raise FetchError(f"unparsable NAVINC JSON for SCBAM code {code}: {exc}") from exc
    if not isinstance(payload, list) or not payload:
        raise FetchError(f"empty NAVINC JSON for SCBAM code {code}")

    rows: dict[str, tuple] = {}
    for entry in payload:
        if not isinstance(entry, dict):
            continue
        match = re.search(r"/Date\((-?\d+)\)/", str(entry.get("AsOfDate") or ""))
        if not match:
            continue
        moment = dt.datetime.fromtimestamp(int(match.group(1)) / 1000.0, tz=BANGKOK_TZ)
        date_utc = moment.date().isoformat()
        nav = parse_nav(entry.get("NAV_U"))
        if nav is None:
            continue
        rows[date_utc] = nav_row(symbol, date_utc, nav)
    if not rows:
        raise FetchError(f"no NAV rows parsed for SCBAM code {code}")
    return rows


def fetch_oneam_nav(symbol: str, code: str) -> dict[str, tuple]:
    """Official NAV history for one ONEAM fund (THB), ~4-month rolling window.

    ``POST /api/Fund/GetNAVHistory {"fundCode": code}`` → ``{"Result": [...]}``;
    the API ignores date/page filters, so history accumulates forward in our cache.
    """
    try:
        raw = http_post_json(
            ONEAM_NAV_HISTORY_URL,
            {"fundCode": str(code)},
            headers={"Accept": "application/json"},
        )
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise FetchError(str(exc)) from exc

    try:
        payload = json.loads(raw.decode("utf-8", errors="replace"))
    except json.JSONDecodeError as exc:
        raise FetchError(f"unparsable NAV history JSON for ONEAM code {code}: {exc}") from exc
    result = (payload or {}).get("Result") if isinstance(payload, dict) else None
    if not isinstance(result, list) or not result:
        raise FetchError(f"empty NAV history for ONEAM code {code}")

    rows: dict[str, tuple] = {}
    for entry in result:
        if not isinstance(entry, dict):
            continue
        date_utc = parse_iso_date(entry.get("FundPriceDate"))
        nav = parse_nav(entry.get("NavPublish"))
        if date_utc is None or nav is None:
            continue
        rows[date_utc] = nav_row(symbol, date_utc, nav)
    if not rows:
        raise FetchError(f"no NAV rows parsed for ONEAM code {code}")
    return rows


def fetch_nav(source: str, symbol: str, code: str) -> dict[str, tuple]:
    """Dispatch an official-NAV fetch to the fund manager's feed."""
    if source == "talis":
        return fetch_talis_nav(symbol, code)
    if source == "ktam":
        return fetch_ktam_nav(symbol, code)
    if source == "scbam":
        return fetch_scbam_nav(symbol, code)
    if source == "oneam":
        return fetch_oneam_nav(symbol, code)
    raise FetchError(
        f"unknown nav_source {source!r} for {symbol} (expected one of {', '.join(NAV_SOURCES)})"
    )


def sync_daily(
    cache_root: Path,
    symbols: list[str],
    fresh: bool,
    no_net: bool,
    start_date: dt.date = DAILY_START,
    overlap_days: int = DAILY_OVERLAP_DAYS,
    fetcher=None,
    label: str = "Yahoo",
    cache: dict[str, dict[str, tuple]] | None = None,
) -> None:
    if cache is None:
        cache = {} if fresh else load_daily_cache(cache_root)
    for symbol in symbols:
        cached = dict(cache.get(symbol) or {})
        if cached:
            last_date = max(dt.date.fromisoformat(date) for date in cached)
            fetch_start = last_date - dt.timedelta(days=overlap_days)
        else:
            fetch_start = start_date

        fetched: dict[str, tuple] = {}
        if no_net:
            if not cached:
                raise SystemExit(
                    f"[error] --no-net: no cached {label} data for {symbol} under {daily_dir(cache_root)}"
                )
            print(f"[daily] {symbol}: cache-only {len(cached)} bars")
            continue

        try:
            fetched = fetcher(symbol, fetch_start) if fetcher else fetch_yahoo_daily(symbol, fetch_start)
        except FetchError as exc:
            if not cached:
                raise SystemExit(f"[error] {label} {symbol}: {exc} (no cache to fall back on)") from exc
            print(f"[warn] {label} {symbol}: {exc} - keeping {len(cached)} cached bars")
        else:
            merged = dict(cached)
            merged.update(fetched)
            touched = sorted({(int(date[:4]), int(date[5:7])) for date in fetched})
            for year, month in touched:
                prefix = f"{year:04d}-{month:02d}"
                month_rows = {date: row for date, row in merged.items() if date.startswith(prefix)}
                write_daily_month(cache_root, year, month, symbol, month_rows)
            print(
                f"[daily] {symbol}: fetched={len(fetched)} cached={len(cached)} "
                f"total={len(merged)} (from {fetch_start.isoformat()})"
            )
        time.sleep(REQUEST_PAUSE_SEC)


# ---------------------------------------------------------------------------
# Binance 4h klines (monthly zips with REST fallback for unpublished months)
# ---------------------------------------------------------------------------
def fetch_binance_month_zip(symbol: str, year: int, month: int) -> dict[int, tuple] | None:
    ym = f"{year:04d}-{month:02d}"
    url = BINANCE_MONTHLY_ZIP_URL.format(symbol=symbol, ym=ym)
    try:
        raw = http_get(url)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise FetchError(f"HTTP {exc.code} for {url}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise FetchError(str(exc)) from exc

    try:
        archive = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile as exc:
        raise FetchError(f"bad zip payload for {url}") from exc

    members = [name for name in archive.namelist() if name.endswith(".csv")]
    if not members:
        return None

    rows: dict[int, tuple] = {}
    text = archive.read(members[0]).decode("utf-8")
    for cols in csv.reader(io.StringIO(text)):
        if len(cols) < 6:
            continue
        try:
            ts_ms = normalize_ts_ms(int(cols[0]))
            open_, high, low, close, volume = (float(value) for value in cols[1:6])
        except ValueError:
            continue  # header row or malformed line
        rows[ts_ms] = (symbol, ts_ms, fmt_dt_utc(ts_ms), open_, high, low, close, volume)
    return rows


def fetch_binance_rest(symbol: str, start_ms: int, end_ms: int) -> dict[int, tuple]:
    rows: dict[int, tuple] = {}
    cursor = start_ms
    while cursor < end_ms:
        url = BINANCE_KLINES_URL.format(symbol=symbol, start_ms=cursor, end_ms=end_ms)
        try:
            payload = json.loads(http_get(url).decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
            raise FetchError(str(exc)) from exc
        if not isinstance(payload, list) or not payload:
            break

        last_ts = cursor
        for kline in payload:
            if not isinstance(kline, list) or len(kline) < 6:
                continue
            ts_ms = int(kline[0])
            rows[ts_ms] = (
                symbol,
                ts_ms,
                fmt_dt_utc(ts_ms),
                float(kline[1]),
                float(kline[2]),
                float(kline[3]),
                float(kline[4]),
                float(kline[5]),
            )
            last_ts = max(last_ts, ts_ms)

        if len(payload) < 1000:
            break
        cursor = last_ts + 1
        time.sleep(REQUEST_PAUSE_SEC)
    return rows


def sync_crypto(
    cache_root: Path,
    symbols: list[str],
    fresh: bool,
    no_net: bool,
    years: float = CRYPTO_YEARS,
) -> None:
    now = dt.datetime.now(tz=dt.timezone.utc)
    now_ms = int(now.timestamp() * 1000)
    start = now - dt.timedelta(days=int(round(years * 365.25)))
    months = month_range((start.year, start.month), (now.year, now.month))
    current = (now.year, now.month)
    cache = {} if fresh else load_crypto_cache(cache_root)

    for symbol in symbols:
        cached = dict(cache.get(symbol) or {})
        if no_net and not cached:
            raise SystemExit(
                f"[error] --no-net: no cached Binance data for {symbol} under {crypto_dir(cache_root)}"
            )

        for year, month in months:
            path = crypto_month_path(cache_root, year, month)
            month_rows = {} if fresh else read_crypto_month(path, symbol)
            is_current = (year, month) == current
            if no_net or (month_rows and not is_current and not fresh):
                continue

            fetched: dict[int, tuple] = {}
            try:
                if is_current:
                    cursor = max(month_rows) + 1 if month_rows else month_start_ms(year, month)
                    fetched = fetch_binance_rest(symbol, cursor, now_ms)
                else:
                    fetched = fetch_binance_month_zip(symbol, year, month)
                    if fetched is None:
                        print(
                            f"[warn] Binance monthly zip missing for {symbol} {year}-{month:02d}; "
                            "falling back to REST"
                        )
                        fetched = fetch_binance_rest(
                            symbol, month_start_ms(year, month), month_start_ms(*add_month(year, month))
                        )
            except FetchError as exc:
                if not month_rows and not cached:
                    raise SystemExit(
                        f"[error] Binance {symbol} {year}-{month:02d}: {exc} (no cache to fall back on)"
                    ) from exc
                print(f"[warn] Binance {symbol} {year}-{month:02d}: {exc} - keeping cache")
                continue

            if fetched:
                merged_month = dict(month_rows)
                merged_month.update(fetched)
                write_crypto_month(cache_root, year, month, symbol, merged_month)
                cached.update(fetched)
            time.sleep(REQUEST_PAUSE_SEC)

        print(f"[crypto] {symbol}: total={len(cached)} bars")


# ---------------------------------------------------------------------------
# SQLite build
# ---------------------------------------------------------------------------
def build_db(
    out_path: Path,
    cache_root: Path,
    daily_symbols: list[str],
    crypto_symbols: list[str],
) -> dict[str, str]:
    daily_cache = load_daily_cache(cache_root)
    crypto_cache = load_crypto_cache(cache_root)

    daily_rows: list[tuple] = []
    for symbol in daily_symbols:
        daily_rows.extend(daily_cache.get(symbol, {}).values())
    daily_rows.sort(key=lambda row: (row[0], row[1]))

    crypto_rows: list[tuple] = []
    for symbol in crypto_symbols:
        crypto_rows.extend(crypto_cache.get(symbol, {}).values())
    crypto_rows.sort(key=lambda row: (row[0], row[1]))

    missing_daily = [symbol for symbol in daily_symbols if symbol not in daily_cache]
    missing_crypto = [symbol for symbol in crypto_symbols if symbol not in crypto_cache]
    if missing_daily or missing_crypto:
        raise SystemExit(
            "[error] missing cached data for "
            f"daily={missing_daily or 'none'} crypto={missing_crypto or 'none'}"
        )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(out_path))
    try:
        conn.executescript(SCHEMA_SQL)
        with conn:
            conn.execute("DELETE FROM daily_bars")
            conn.execute("DELETE FROM crypto_bars")
            conn.execute("DELETE FROM sync_meta")
            conn.executemany(
                "INSERT OR REPLACE INTO daily_bars "
                "(symbol, date_utc, open, high, low, close, adj_close, volume) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                daily_rows,
            )
            conn.executemany(
                "INSERT OR REPLACE INTO crypto_bars "
                "(symbol, ts_ms, dt_utc, open, high, low, close, volume) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                crypto_rows,
            )

        meta: dict[str, str] = {
            "schema_version": "2",
            "generated_at_utc": dt.datetime.now(tz=dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
            "crypto_rows": str(len(crypto_rows)),
            "daily_rows": str(len(daily_rows)),
            "crypto_symbols": str(len(crypto_symbols)),
            "daily_symbols": str(len(daily_symbols)),
        }
        fx_rows = daily_cache.get("THB=X") or {}
        if fx_rows:
            last_date = max(fx_rows)
            meta["usd_thb"] = f"{fx_rows[last_date][5]:.6f}"
            meta["usd_thb_date"] = last_date

        with conn:
            conn.executemany(
                "INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)",
                list(meta.items()),
            )
        conn.execute("ANALYZE")
        conn.execute("VACUUM")
    finally:
        conn.close()
    return meta


def print_summary(out_path: Path, meta: dict[str, str]) -> None:
    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(
        f"[db] {out_path} | {size_mb:.2f} MB | schema={meta['schema_version']} "
        f"| crypto={meta['crypto_rows']} rows/{meta['crypto_symbols']} symbols "
        f"| daily={meta['daily_rows']} rows/{meta['daily_symbols']} symbols"
        + (f" | usd_thb={meta['usd_thb']} ({meta['usd_thb_date']})" if "usd_thb" in meta else "")
    )


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    prep_data = Path(__file__).resolve().parents[1]
    rebalance = prep_data.parent
    parser = argparse.ArgumentParser(
        description="Build rebalance/prep-data/data/quant.sqlite (schema v2) from config/markets.json"
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=rebalance / "config" / "markets.json",
        help="Path to markets.json (default: rebalance/config/markets.json)",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=prep_data / "data" / "quant.sqlite",
        help="Output SQLite file (default: rebalance/prep-data/data/quant.sqlite)",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=prep_data / "data",
        help="Hive CSV cache root (default: rebalance/prep-data/data)",
    )
    parser.add_argument("--fresh", action="store_true", help="Re-download instead of using the cache")
    parser.add_argument("--no-net", action="store_true", help="Cache only: never touch the network")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.fresh and args.no_net:
        raise SystemExit("[error] --fresh and --no-net are mutually exclusive")

    config_path = args.config.resolve()
    if not config_path.exists():
        raise SystemExit(f"[error] config not found: {config_path}")
    config = load_config(config_path)
    daily_symbols, crypto_symbols = collect_symbols(config)
    nav_assets = collect_nav_assets(config)
    if not daily_symbols and not crypto_symbols and not nav_assets:
        raise SystemExit(f"[error] {config_path}: no symbols found in daily_markets/crypto_markets")

    print(f"[config] {config_path}")
    print(f"[config] daily ({len(daily_symbols)}): {', '.join(daily_symbols)}")
    print(
        f"[config] nav ({len(nav_assets)}): "
        + ", ".join(f"{s}={src}:{code}" for s, src, code in nav_assets)
    )
    print(f"[config] crypto ({len(crypto_symbols)}): {', '.join(crypto_symbols)}")

    cache_root = args.cache_dir.resolve()
    cache_root.mkdir(parents=True, exist_ok=True)

    daily_cache = None if args.fresh else load_daily_cache(cache_root)
    sync_daily(cache_root, daily_symbols, args.fresh, args.no_net, cache=daily_cache)
    if nav_assets:
        # Official NAV: one fetch per fund from its manager's feed, cached in the
        # same monthly partitions as the Yahoo bars (symbol = asset id). Grouped
        # by source so each provider gets its own fetch/label.
        by_source: dict[str, list[tuple[str, str]]] = {}
        for symbol, source, code in nav_assets:
            by_source.setdefault(source, []).append((symbol, code))
        for source in sorted(by_source):
            pairs = by_source[source]
            codes = dict(pairs)
            sync_daily(
                cache_root,
                [symbol for symbol, _code in pairs],
                args.fresh,
                args.no_net,
                fetcher=lambda symbol, _start, codes=codes, source=source: fetch_nav(
                    source, symbol, codes[symbol]
                ),
                label=f"NAV/{source}",
                cache=daily_cache,
            )
    sync_crypto(cache_root, crypto_symbols, args.fresh, args.no_net)

    # Every cached daily symbol (Yahoo + official NAV) must land in daily_bars.
    daily_symbols = sorted(set(daily_symbols) | {symbol for symbol, _source, _code in nav_assets})

    meta = build_db(args.out.resolve(), cache_root, daily_symbols, crypto_symbols)
    print_summary(args.out.resolve(), meta)
    return 0


if __name__ == "__main__":
    sys.exit(main())
