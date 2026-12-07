// Rebalance Quant v2 - SQLite Search explorer and read-only SQL console.

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const state = { symbol: '', from: '', to: '', limit: 100, sql: 'SELECT symbol, date_utc, close FROM daily_bars ORDER BY date_utc DESC LIMIT 20' };

function fmtCell(v) {
  if (v === null || v === undefined) return '-';
  if (typeof v === 'number') return Number.isFinite(v) ? v.toLocaleString(undefined, { maximumFractionDigits: 4 }) : '-';
  return String(v);
}

function tableHtml(columns, rows, t, formatCell) {
  if (!columns.length) return `<p class="text-xs text-base-content/60">${escapeHtml(t('data.noData'))}</p>`;
  const shown = rows.slice(0, 200);
  const head = columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
  const body = shown
    .map((r) => `<tr>${r.map((c, ci) => `<td class="mono-num">${escapeHtml(formatCell ? formatCell(columns[ci], c) : fmtCell(c))}</td>`).join('')}</tr>`)
    .join('');
  return `<div class="text-[11px] text-base-content/60 mb-1">${escapeHtml(t('sql.showFirst', { n: shown.length }))}</div>
    <div class="rq-scroll5 overflow-auto"><table class="table table-xs table-pin-rows w-full"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

export function renderSearch(container, ctx) {
  const { t, listSymbols, searchBars, runReadonlySql, fmtPrice } = ctx;
  let syms;
  try {
    syms = listSymbols();
  } catch (_) {
    syms = { daily: [], crypto: [] };
  }
  if (!state.symbol) state.symbol = syms.daily[0] || syms.crypto[0] || '';
  const optgroup = (label, list) =>
    list.length ? `<optgroup label="${escapeHtml(label)}">${list.map((s) => `<option value="${escapeHtml(s)}" ${s === state.symbol ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}</optgroup>` : '';
  const options = `${optgroup('daily_bars', syms.daily)}${optgroup('crypto_bars', syms.crypto)}`;

  container.innerHTML = `
    <div class="card bg-base-100 border border-base-300 shadow-sm p-4 flex flex-col gap-3">
      <h3 class="text-sm font-extrabold">${escapeHtml(t('search.title'))}</h3>
      <div class="grid grid-cols-2 lg:grid-cols-5 gap-2 items-end">
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70">${escapeHtml(t('search.symbol'))}</span>
          <select id="sq-symbol" class="select select-sm select-bordered w-full bg-base-200/70 font-semibold">${options}</select>
        </label>
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70">${escapeHtml(t('search.from'))}</span>
          <input id="sq-from" type="date" value="${escapeHtml(state.from)}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
        </label>
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70">${escapeHtml(t('search.to'))}</span>
          <input id="sq-to" type="date" value="${escapeHtml(state.to)}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
        </label>
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70">${escapeHtml(t('search.limit'))}</span>
          <select id="sq-limit" class="select select-sm select-bordered w-full bg-base-200/70 font-semibold">
            ${[50, 100, 200, 500].map((n) => `<option value="${n}" ${state.limit === n ? 'selected' : ''}>${n}</option>`).join('')}
          </select>
        </label>
        <button id="sq-run" type="button" class="btn btn-sm btn-primary">${escapeHtml(t('search.run'))}</button>
      </div>
      <div id="sq-kpis" class="grid grid-cols-2 lg:grid-cols-3 gap-2"></div>
      <div id="sq-result"><p class="text-xs text-base-content/60">${escapeHtml(t('data.noData'))}</p></div>
    </div>
    <div class="card bg-base-100 border border-base-300 shadow-sm p-4 flex flex-col gap-2">
      <h3 class="text-sm font-extrabold">${escapeHtml(t('search.sqlTitle'))} <span class="badge badge-xs badge-outline">${escapeHtml(t('search.sqlHint'))}</span></h3>
      <textarea id="sq-sql" rows="3" spellcheck="false" class="textarea textarea-bordered w-full bg-base-100 font-mono text-xs">${escapeHtml(state.sql)}</textarea>
      <div><button id="sq-sql-run" type="button" class="btn btn-sm btn-outline">${escapeHtml(t('search.sqlRun'))}</button></div>
      <div id="sq-sql-result"></div>
    </div>
  `;

  const runSearch = () => {
    state.symbol = container.querySelector('#sq-symbol')?.value || state.symbol;
    state.from = container.querySelector('#sq-from')?.value || '';
    state.to = container.querySelector('#sq-to')?.value || '';
    state.limit = parseInt(container.querySelector('#sq-limit')?.value || '100', 10);
    const out = container.querySelector('#sq-result');
    const kpis = container.querySelector('#sq-kpis');
    try {
      const res = searchBars(state.symbol, state.from, state.to, state.limit);
      const closeIdx = res.columns.indexOf('close');
      const dateIdx = 0;
      let changeHtml = '-';
      let latestHtml = '-';
      let rangeHtml = '-';
      if (res.rows.length && closeIdx >= 0) {
        const latest = res.rows[0];
        const oldest = res.rows[res.rows.length - 1];
        const lc = Number(latest[closeIdx]);
        const oc = Number(oldest[closeIdx]);
        if (Number.isFinite(lc) && Number.isFinite(oc) && oc !== 0) {
          const ch = ((lc / oc - 1) * 100).toFixed(2);
          changeHtml = `${Number(ch) >= 0 ? '+' : ''}${ch}%`;
        }
        latestHtml = `${fmtPrice ? fmtPrice(latest[closeIdx], state.symbol) : fmtCell(latest[closeIdx])} @ ${fmtCell(latest[dateIdx])}`;
        rangeHtml = `${fmtCell(oldest[dateIdx])} → ${fmtCell(latest[dateIdx])}`;
      }
      const card = (label, value) =>
        `<div class="card bg-base-100 border border-base-300 shadow-sm p-3"><div class="text-[11px] font-semibold text-base-content/60 truncate">${escapeHtml(label)}</div><div class="kpi-val text-lg font-extrabold mt-0.5 truncate">${escapeHtml(value)}</div></div>`;
      if (kpis) {
        const symType = res.kind === 'crypto' ? 'crypto_bars' : 'daily_bars';
        kpis.innerHTML = card(t('search.symbol'), `${state.symbol} (${symType})`) + card(t('search.rangeChange'), changeHtml) + card(t('search.latest'), latestHtml);
      }
      const priceColumns = new Set(['open', 'high', 'low', 'close', 'adj_close']);
      const formatCell = fmtPrice ? (col, val) => (priceColumns.has(col) && Number.isFinite(Number(val)) ? fmtPrice(val, state.symbol) : fmtCell(val)) : null;
      if (out) out.innerHTML = tableHtml(res.columns, res.rows, t, formatCell) + (rangeHtml !== '-' ? `<div class="text-[11px] text-base-content/60 mt-1">${escapeHtml(t('sql.kpiRange'))}: ${escapeHtml(rangeHtml)}</div>` : '');
    } catch (err) {
      if (out) out.innerHTML = `<div class="alert alert-error alert-soft text-xs">${escapeHtml(err.message || String(err))}</div>`;
    }
  };

  container.querySelector('#sq-run')?.addEventListener('click', runSearch);
  container.querySelector('#sq-sql-run')?.addEventListener('click', () => {
    const out = container.querySelector('#sq-sql-result');
    state.sql = container.querySelector('#sq-sql')?.value || '';
    try {
      const res = runReadonlySql(state.sql);
      if (out) out.innerHTML = tableHtml(res.columns, res.rows, t);
    } catch (err) {
      if (out) out.innerHTML = `<div class="alert alert-error alert-soft text-xs">${escapeHtml(err.message || String(err))}</div>`;
    }
  });
  runSearch();
}
