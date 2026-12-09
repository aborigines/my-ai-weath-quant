// Wealth Rebalance - sql.js loading, IndexedDB ETag cache, CSV export, live overlay.

const IDB_NAME = 'rq_v2_sqlite_cache';
const IDB_STORE = 'blobs';
const IDB_KEY = 'quant';
const SQL_JS_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/';

let sqlDb = null;
let dbMeta = { etag: '', loadedFromCache: false, loadedAtMs: 0, bytes: 0 };
let SQLRuntime = null;

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet() {
  try {
    const db = await idbOpen();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

async function idbPut(value) {
  try {
    const db = await idbOpen();
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (_) {
    // Cache is best-effort.
  }
}

async function fetchDbBytes() {
  const cached = await idbGet();
  const headers = {};
  if (cached?.etag) headers['If-None-Match'] = cached.etag;
  try {
    const resp = await fetch('/api/db', { headers, cache: 'no-store' });
    if (resp.status === 304 && cached?.bytes) {
      dbMeta = { etag: cached.etag || '', loadedFromCache: true, loadedAtMs: Date.now(), bytes: cached.bytes.byteLength };
      return cached.bytes;
    }
    if (!resp.ok) throw new Error(`/api/db HTTP ${resp.status}`);
    const bytes = await resp.arrayBuffer();
    const etag = resp.headers.get('ETag') || '';
    dbMeta = { etag, loadedFromCache: false, loadedAtMs: Date.now(), bytes: bytes.byteLength };
    await idbPut({ bytes, etag, savedAt: Date.now() });
    return bytes;
  } catch (err) {
    if (cached?.bytes) {
      dbMeta = { etag: cached.etag || '', loadedFromCache: true, loadedAtMs: Date.now(), bytes: cached.bytes.byteLength };
      return cached.bytes;
    }
    throw err;
  }
}

export async function ensureSqlDb(force = false) {
  if (sqlDb && !force) return sqlDb;
  const t0 = performance.now();
  const bytes = await fetchDbBytes();
  if (!SQLRuntime) {
    if (typeof window.initSqlJs !== 'function') {
      throw new Error('sql.js failed to load from CDN');
    }
    SQLRuntime = await window.initSqlJs({
      locateFile: (file) => `${SQL_JS_BASE}${file}`
    });
  }
  if (sqlDb) sqlDb.close();
  sqlDb = new SQLRuntime.Database(new Uint8Array(bytes));
  dbMeta.loadMs = Math.round(performance.now() - t0);
  return sqlDb;
}

export function getDbMeta() {
  return dbMeta;
}

export function getDb() {
  return sqlDb;
}

function sqlInList(symbols) {
  // Asset ids may contain parentheses (e.g. SCBSEMI(A)); the value is still
  // single-quoted and escaped below, so keep the allow-list tight otherwise.
  return symbols
    .filter((s) => /^[A-Za-z0-9.^=_()-]+$/.test(s))
    .map((s) => `'${s.replaceAll("'", "''")}'`)
    .join(',');
}

function rowsToCsv(header, rows) {
  const lines = [header];
  for (const r of rows) lines.push(r.join(','));
  return lines.join('\n');
}

export function exportDailyCsv(symbols) {
  if (!sqlDb || symbols.length === 0) return '';
  const res = sqlDb.exec(
    `SELECT symbol,date_utc,open,high,low,close,adj_close,volume FROM daily_bars WHERE symbol IN (${sqlInList(symbols)}) ORDER BY symbol,date_utc`
  );
  const rows = res[0]?.values || [];
  return rowsToCsv('symbol,date_utc,open,high,low,close,adj_close,volume', rows);
}

export function exportCryptoCsv(symbols) {
  if (!sqlDb || symbols.length === 0) return '';
  const res = sqlDb.exec(
    `SELECT symbol,ts_ms,dt_utc,open,high,low,close,volume FROM crypto_bars WHERE symbol IN (${sqlInList(symbols)}) ORDER BY symbol,ts_ms`
  );
  const rows = res[0]?.values || [];
  return rowsToCsv('symbol,ts_ms,dt_utc,open,high,low,close,volume', rows);
}

export function listSymbols() {
  if (!sqlDb) return { daily: [], crypto: [] };
  const daily = (sqlDb.exec('SELECT DISTINCT symbol FROM daily_bars ORDER BY symbol')[0]?.values || []).map((r) => r[0]);
  const crypto = (sqlDb.exec('SELECT DISTINCT symbol FROM crypto_bars ORDER BY symbol')[0]?.values || []).map((r) => r[0]);
  return { daily, crypto };
}

export function searchBars(symbol, fromDate, toDate, limit) {
  if (!sqlDb) return { kind: 'daily', columns: [], rows: [] };
  const kinds = listSymbols();
  const isCrypto = kinds.crypto.includes(symbol);
  const safeLimit = Math.min(1000, Math.max(1, parseInt(limit, 10) || 100));
  const from = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(fromDate || '') ? fromDate : '1900-01-01';
  const to = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(toDate || '') ? toDate : '2999-12-31';
  const sym = `'${String(symbol).replaceAll("'", "''")}'`;
  const sql = isCrypto
    ? `SELECT dt_utc,open,high,low,close,volume FROM crypto_bars WHERE symbol=${sym} AND date(dt_utc) BETWEEN '${from}' AND '${to}' ORDER BY ts_ms DESC LIMIT ${safeLimit}`
    : `SELECT date_utc,open,high,low,close,adj_close,volume FROM daily_bars WHERE symbol=${sym} AND date_utc BETWEEN '${from}' AND '${to}' ORDER BY date_utc DESC LIMIT ${safeLimit}`;
  const res = sqlDb.exec(sql);
  return {
    kind: isCrypto ? 'crypto' : 'daily',
    columns: res[0]?.columns || [],
    rows: res[0]?.values || []
  };
}

export function runReadonlySql(sqlText) {
  if (!sqlDb) throw new Error('Database not loaded');
  const sql = String(sqlText || '').trim().replace(/;+\s*$/, '');
  if (!/^(SELECT|WITH)\b/i.test(sql)) throw new Error('Only SELECT / WITH queries are allowed');
  if (sql.includes(';')) throw new Error('Only a single statement is allowed');
  const res = sqlDb.exec(sql);
  return { columns: res[0]?.columns || [], rows: res[0]?.values || [] };
}

export function getPriceSeries(symbol) {
  if (!sqlDb || !symbol) return [];
  const sym = `'${String(symbol).replaceAll("'", "''")}'`;
  const daily = sqlDb.exec(`SELECT date_utc, adj_close FROM daily_bars WHERE symbol=${sym} ORDER BY date_utc`);
  const dailyRows = (daily[0]?.values || []).filter((r) => Number(r[1]) > 0);
  if (dailyRows.length > 1) return dailyRows.map((r) => [String(r[0]), Number(r[1])]);
  const res = sqlDb.exec(`SELECT dt_utc, close FROM crypto_bars WHERE symbol=${sym} ORDER BY ts_ms`);
  const byDay = new Map();
  for (const r of res[0]?.values || []) {
    const px = Number(r[1]);
    if (px > 0) byDay.set(String(r[0]).slice(0, 10), px);
  }
  return [...byDay.entries()];
}

export async function fetchLiveQuotes(marketId) {
  const resp = await fetch(`/api/live?market=${encodeURIComponent(marketId)}`, { cache: 'no-store' });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `/api/live HTTP ${resp.status}`);
  return data;
}

function lastKeyBySymbol(csvText, keyIndex) {
  const last = new Map();
  for (const line of csvText.split('\n')) {
    if (!line || line.startsWith('symbol,')) continue;
    const cols = line.split(',');
    if (cols.length < 3) continue;
    const prev = last.get(cols[0]);
    if (prev === undefined || cols[keyIndex] > prev) last.set(cols[0], cols[keyIndex]);
  }
  return last;
}

export function appendLiveDaily(csvText, quotes, dateUtc) {
  if (!csvText || !quotes?.length || !dateUtc) return { csv: csvText, applied: 0 };
  const lastDate = lastKeyBySymbol(csvText, 1);
  const extra = [];
  for (const q of quotes) {
    const price = Number(q.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const seen = lastDate.get(q.symbol);
    if (seen !== undefined && seen >= dateUtc) continue;
    extra.push(`${q.symbol},${dateUtc},${price},${price},${price},${price},${price},0`);
  }
  if (extra.length === 0) return { csv: csvText, applied: 0 };
  return { csv: `${csvText}\n${extra.join('\n')}`, applied: extra.length };
}

export function appendLiveCrypto(csvText, quotes, tsMs, dtUtc) {
  if (!csvText || !quotes?.length || !tsMs) return { csv: csvText, applied: 0 };
  const lastTs = lastKeyBySymbol(csvText, 1);
  const extra = [];
  for (const q of quotes) {
    const price = Number(q.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const seen = Number(lastTs.get(q.symbol) || 0);
    if (seen >= tsMs) continue;
    extra.push(`${q.symbol},${tsMs},${dtUtc},${price},${price},${price},${price},0`);
  }
  if (extra.length === 0) return { csv: csvText, applied: 0 };
  return { csv: `${csvText}\n${extra.join('\n')}`, applied: extra.length };
}
