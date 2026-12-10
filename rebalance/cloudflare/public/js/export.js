// Wealth Rebalance - workbook export (xlsx) and shareable summary text.
// Pure builders + one browser download helper: no DOM listeners, no globals.
// The .xlsx is written by hand (ZIP + SpreadsheetML) so the app stays
// dependency-free and offline; deflate comes from CompressionStream when the
// browser has it, otherwise entries are stored uncompressed (still valid).

// --- Monthly timeline derivation -------------------------------------------
// Single source of truth for the isFirst / outList / inList monthly
// derivation; js/charts.js imports this function.
export function monthlyEnriched(response) {
  const monthlyRaw = Array.isArray(response?.monthly_switches) ? response.monthly_switches : [];
  return monthlyRaw.map((r, idx) => {
    const isFirst = idx === 0;
    const prev = idx > 0 ? monthlyRaw[idx - 1].holdings || [] : [];
    const curr = r.holdings || [];
    return {
      ...r,
      isFirst,
      outList: isFirst ? [] : prev.filter((h) => !curr.includes(h)),
      inList: isFirst ? curr : curr.filter((h) => !prev.includes(h))
    };
  });
}

// --- Sheet builders (one source per sheet; used by the xlsx writer) ---------

function timelineEvent(r) {
  if (r.isFirst) return 'START';
  if (!r.changed) return 'HOLD';
  const outs = (r.outList || []).join('|');
  const ins = (r.inList || []).join('|');
  if (outs && ins) return `${outs}->${ins}`;
  if (ins) return `+${ins}`;
  if (outs) return `-${outs}`;
  return 'HOLD';
}

export function timelineSheet(response, ctx) {
  const t = ctx?.t || ((k) => k);
  return {
    name: 'Timeline',
    widths: [11, 30, 42, 12],
    header: [t('monthly.month'), t('monthly.transfer'), t('monthly.holdings'), t('monthly.ret')],
    rows: monthlyEnriched(response).map((r) => [
      r.ym, timelineEvent(r), (r.holdings || []).join(' '), toNum(r.month_ret_pct)
    ])
  };
}

export function yearlySheet(response) {
  const rows = (Array.isArray(response?.yearly) ? response.yearly : []).map((y) => [
    y.year, toNum(y.start_eq), toNum(y.end_eq), toNum(y.ret_pct), toNum(y.max_dd_pct)
  ]);
  return {
    name: 'Yearly',
    widths: [8, 14, 14, 12, 12],
    header: ['year', 'start_eq', 'end_eq', 'ret_pct', 'max_dd_pct'],
    rows
  };
}

export function switchesSheet(response) {
  const rows = monthlyEnriched(response)
    .filter((r) => !r.isFirst && r.changed && ((r.outList || []).length > 0 || (r.inList || []).length > 0))
    .map((r) => [r.ym, (r.outList || []).join('|'), (r.inList || []).join('|')]);
  return { name: 'Switches', widths: [11, 32, 32], header: ['ym', 'out', 'in'], rows };
}

// Summary: engine KPIs + the settings that produced them + one row per target
// (the Target Allocation card was removed from the UI in Phase 101; the data
// lives here and in `targetsText`).
export function summarySheet(response, market, ctx, opts = {}) {
  const t = ctx?.t || ((k) => k);
  const { decodeTokens, fmtMoney } = ctx || {};
  const cur = response?.currency;
  const money = (v) => (typeof fmtMoney === 'function' ? fmtMoney(v, cur) : toNum(v));
  const pct = (v) => `${Number(v ?? 0).toFixed(2)}%`;
  const settings = opts.settings || {};
  const rows = [];
  const push = (label, value) => rows.push([label, value]);

  push('strategy', typeof decodeTokens === 'function' ? decodeTokens(response?.strategy_name || '') : response?.strategy_name || '');
  push('market', market?.id || '');
  push('currency', cur || '');
  push('start_date', response?.start_date || '');
  push('end_date', response?.end_date || '');
  push('final_equity', money(response?.final_equity));
  push('roi_pct', pct(response?.roi_pct));
  push('cagr_pct', pct(response?.cagr_pct));
  push('max_dd_pct', pct(response?.max_dd_pct));
  push('total_invested', money(response?.total_invested));
  push('net_profit', money(response?.net_profit));
  push('total_fees', money(response?.total_fees));
  push('switches', toNum(response?.switches));
  push('trigger_mode', response?.trigger_mode === 'calendar'
    ? `calendar ${response?.rebal_days ?? ''}`.trim()
    : 'signal');
  push('top_k', toNum(response?.top_k));
  push('capital', money(response?.capital));
  push('monthly_dca', money(response?.monthly_dca));
  if (settings.dca_mode && settings.dca_mode !== 'equal') {
    push('dca_mode', String(settings.dca_mode));
    push('dca_plan_months', Array.isArray(settings.dca_plan) ? settings.dca_plan.length : 0);
  }
  for (const line of (Array.isArray(opts.extraLines) ? opts.extraLines : [])) {
    if (line == null) continue;
    const idx = String(line).indexOf(':');
    if (idx > 0) push(String(line).slice(0, idx).trim(), String(line).slice(idx + 1).trim());
    else push(String(line), '');
  }
  const targets = Array.isArray(opts.targets) ? opts.targets : [];
  if (targets.length) {
    push('', '');
    push(t('export.targets'), t('export.targetAmount'));
    for (const row of targets) {
      push(`${row.code} (${Number(row.target_pct || 0).toFixed(2)}%)`, money(row.target_native));
    }
  }
  return {
    name: 'Summary',
    widths: [26, 42],
    header: [t('export.field'), t('export.value')],
    rows
  };
}

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : '';
}

// --- XLSX writer ------------------------------------------------------------

function xmlEscape(value) {
  const s = String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
  // XML 1.0 forbids most control characters; strip them instead of failing.
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function columnName(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sheetName(name, fallback) {
  const cleaned = String(name || fallback || 'Sheet').replace(/[:\\/?*[\]]/g, ' ').trim();
  return (cleaned || fallback || 'Sheet').slice(0, 31);
}

function cellXml(value, bold) {
  const style = bold ? ' s="1"' : '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c${style}><v>${value}</v></c>`;
  }
  const text = xmlEscape(value);
  return `<c${style} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

function sheetXml(sheet) {
  const rows = [sheet.header || [], ...(sheet.rows || [])];
  const cols = (sheet.widths || [])
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Number(w) || 12}" customWidth="1"/>`)
    .join('');
  const body = rows.map((row, r) => {
    const cells = (row || []).map((cell) => cellXml(cell, r === 0)).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + (cols ? `<cols>${cols}</cols>` : '')
    + `<sheetData>${body}</sheetData></worksheet>`;
}

function stylesXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="2">'
    + '<font><sz val="11"/><name val="Calibri"/></font>'
    + '<font><b/><sz val="11"/><name val="Calibri"/></font>'
    + '</fonts>'
    + '<fills count="2">'
    + '<fill><patternFill patternType="none"/></fill>'
    + '<fill><patternFill patternType="gray125"/></fill>'
    + '</fills>'
    + '<borders count="1"><border/></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="2">'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
    + '</cellXfs>'
    + '</styleSheet>';
}

function workbookXml(sheets) {
  const items = sheets
    .map((s, i) => `<sheet name="${xmlEscape(sheetName(s.name, `Sheet${i + 1}`))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets>${items}</sheets></workbook>`;
}

function workbookRelsXml(sheets) {
  const parts = sheets.map((_s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`);
  parts.push(`<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + parts.join('') + '</Relationships>';
}

function contentTypesXml(sheets) {
  const overrides = sheets
    .map((_s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + overrides
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + '</Types>';
}

const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
  + '</Relationships>';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch (_) {
    return null; // store-only fallback keeps the file valid
  }
}

function u16(view, offset, value) {
  view.setUint16(offset, value, true);
}

function u32(view, offset, value) {
  view.setUint32(offset, value >>> 0, true);
}

// ZIP writer: method 8 (deflate) when it actually shrinks the entry, else 0.
async function zipEntries(entries) {
  const encoder = new TextEncoder();
  const prepared = [];
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    const crc = crc32(data);
    const deflated = await deflateRaw(data);
    const useDeflate = deflated && deflated.length < data.length;
    prepared.push({
      nameBytes,
      payload: useDeflate ? deflated : data,
      method: useDeflate ? 8 : 0,
      crc,
      size: data.length
    });
  }

  const parts = [];
  let offset = 0;
  for (const entry of prepared) {
    const header = new Uint8Array(30 + entry.nameBytes.length);
    const view = new DataView(header.buffer);
    u32(view, 0, 0x04034b50);
    u16(view, 4, 20);
    u16(view, 6, 0);
    u16(view, 8, entry.method);
    u16(view, 10, 0); // time
    u16(view, 12, 0x21); // date: 1980-01-01, deterministic
    u32(view, 14, entry.crc);
    u32(view, 18, entry.payload.length);
    u32(view, 22, entry.size);
    u16(view, 26, entry.nameBytes.length);
    u16(view, 28, 0);
    header.set(entry.nameBytes, 30);
    parts.push(header, entry.payload);
    entry.localOffset = offset;
    offset += header.length + entry.payload.length;
  }

  const central = [];
  let centralSize = 0;
  for (const entry of prepared) {
    const header = new Uint8Array(46 + entry.nameBytes.length);
    const view = new DataView(header.buffer);
    u32(view, 0, 0x02014b50);
    u16(view, 4, 20);
    u16(view, 6, 20);
    u16(view, 8, 0);
    u16(view, 10, entry.method);
    u16(view, 12, 0);
    u16(view, 14, 0x21);
    u32(view, 16, entry.crc);
    u32(view, 20, entry.payload.length);
    u32(view, 24, entry.size);
    u16(view, 28, entry.nameBytes.length);
    u16(view, 30, 0);
    u16(view, 32, 0);
    u16(view, 34, 0);
    u16(view, 36, 0);
    u32(view, 38, 0);
    u32(view, 42, entry.localOffset);
    header.set(entry.nameBytes, 46);
    central.push(header);
    centralSize += header.length;
  }

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  u32(endView, 0, 0x06054b50);
  u16(endView, 4, 0);
  u16(endView, 6, 0);
  u16(endView, 8, prepared.length);
  u16(endView, 10, prepared.length);
  u32(endView, 12, centralSize);
  u32(endView, 16, offset);

  const total = parts.length
    ? parts.reduce((sum, p) => sum + p.length, 0)
    : 0;
  const out = new Uint8Array(total + centralSize + end.length);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const header of central) {
    out.set(header, cursor);
    cursor += header.length;
  }
  out.set(end, cursor);
  return out;
}

// Public: build a real .xlsx (4 sheets) from the response + settings.
export async function buildXlsx(sheets) {
  const list = (Array.isArray(sheets) ? sheets : []).filter(Boolean);
  if (!list.length) return null;
  const entries = [
    { name: '[Content_Types].xml', data: contentTypesXml(list) },
    { name: '_rels/.rels', data: ROOT_RELS },
    { name: 'xl/workbook.xml', data: workbookXml(list) },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml(list) },
    { name: 'xl/styles.xml', data: stylesXml() }
  ];
  list.forEach((sheet, i) => {
    entries.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(sheet) });
  });
  return zipEntries(entries);
}

export function downloadXlsx(filename, bytes) {
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'export.xlsx';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// --- Plain-text summary (clipboard/share) ----------------------------------

export function buildSummaryText(response, market, ctx, extraLines = []) {
  if (!response) return '';
  const { t, decodeTokens, fmtMoney } = ctx;
  const cur = response.currency;
  const fmt = (label, value) => `${t(label)}: ${value}`;
  const pct = (v) => `${Number(v ?? 0).toFixed(2)}%`;
  const lines = [
    decodeTokens(response.strategy_name || ''),
    '',
    fmt('data.kpiFinal', fmtMoney(response.final_equity, cur)),
    fmt('data.kpiRoi', pct(response.roi_pct)),
    fmt('data.kpiCagr', pct(response.cagr_pct)),
    fmt('data.kpiMaxDd', pct(response.max_dd_pct)),
    fmt('data.kpiProfit', fmtMoney(response.net_profit, cur)),
    fmt('data.kpiInvested', fmtMoney(response.total_invested, cur)),
    fmt('data.kpiFees', fmtMoney(response.total_fees, cur)),
    fmt('data.kpiSwitches', String(response.switches ?? 0)),
    '',
    fmt('ctrl.triggerMode', response.trigger_mode === 'calendar'
      ? `${t('ctrl.trigCalendar')} ${response.rebal_days}d`
      : t('ctrl.trigSignal')),
    `${t('ctrl.capital')}: ${fmtMoney(response.capital, cur)}`,
    response.monthly_dca > 0
      ? `${t('ctrl.monthlyDca')}: ${fmtMoney(response.monthly_dca, cur)}` : null,
    ...(Array.isArray(extraLines) ? extraLines : []),
    `${response.start_date} → ${response.end_date}`,
    '',
    decodeTokens(response.regime_text || ''),
    decodeTokens(response.action_summary || '')
  ].filter((x) => x !== null);
  return lines.join('\n');
}

// --- Browser actions --------------------------------------------------------

export async function copyText(text) {
  const s = String(text ?? '');
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(s);
      return true;
    }
  } catch (_) { /* fall through to legacy path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) {
    return false;
  }
}