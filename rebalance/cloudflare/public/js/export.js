// Wealth Rebalance - CSV exports and shareable summary text (Slice B).
// Pure functions: no DOM listeners, no global state. Orchestrator wires these
// into the results view. All user-visible strings flow through ctx.t.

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

// --- CSV helpers ------------------------------------------------------------

// RFC 4180: wrap fields containing comma, quote, CR or LF in double quotes
// (doubling inner quotes). Rows are CRLF-terminated.
function csvField(value) {
  const s = value == null ? '' : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

function csvRow(fields) {
  return fields.map(csvField).join(',');
}

function csvText(header, rows) {
  const lines = [header.join(',')];
  for (const row of rows) lines.push(csvRow(row));
  return `${lines.join('\r\n')}\r\n`;
}

// --- CSV builders -----------------------------------------------------------

// Timeline: one row per month with the transfer event and holdings snapshot.
export function buildTimelineCsv(response, ctx) {
  const t = ctx?.t || ((k) => k);
  const rows = monthlyEnriched(response).map((r) => {
    let event = 'HOLD';
    if (r.isFirst) event = 'START';
    else if (r.changed) {
      const outs = (r.outList || []).join('|');
      const ins = (r.inList || []).join('|');
      if (outs && ins) event = `${outs}->${ins}`;
      else if (ins) event = `+${ins}`;
      else if (outs) event = `-${outs}`;
      else event = 'HOLD';
    }
    return [r.ym, event, (r.holdings || []).join(' '), r.month_ret_pct];
  });
  return csvText(
    [t('monthly.month'), t('monthly.transfer'), t('monthly.holdings'), t('monthly.ret')],
    rows
  );
}

export function buildYearlyCsv(response) {
  const rows = (Array.isArray(response?.yearly) ? response.yearly : []).map((y) => [
    y.year, y.start_eq, y.end_eq, y.ret_pct, y.max_dd_pct
  ]);
  return csvText(
    ['year', 'start_eq', 'end_eq', 'ret_pct', 'max_dd_pct'],
    rows
  );
}

export function buildSwitchesCsv(response) {
  const rows = monthlyEnriched(response)
    .filter((r) => !r.isFirst && r.changed && ((r.outList || []).length > 0 || (r.inList || []).length > 0))
    .map((r) => [r.ym, (r.outList || []).join('|'), (r.inList || []).join('|')]);
  return csvText(['ym', 'out', 'in'], rows);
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

// \uFEFF BOM keeps Excel happy with UTF-8 (Thai asset names).
export function downloadCsv(filename, csvText) {
  const blob = new Blob([`\uFEFF${csvText}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'export.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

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
