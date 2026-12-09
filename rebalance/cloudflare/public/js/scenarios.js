// Wealth Rebalance - saved scenario slots (localStorage) + equity-curve overlay chart.
// Pure module: no imports, no DOM outside passed ctx helpers, no hardcoded strings/colors.

const KEY_PREFIX = 'rq_scenarios_';
const MAX_SCENARIOS = 12;

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtPct(v) {
  return `${Number(v).toFixed(2)}%`;
}

function key(marketId) {
  return `${KEY_PREFIX}${String(marketId || '')}`;
}

// Corrupt-safe read: shape-validate entries, tolerate JSON/LS failures.
function readList(marketId) {
  try {
    const raw = localStorage.getItem(key(marketId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (s) => s && typeof s === 'object' && (s.id || s.name) && s.settings && typeof s.settings === 'object'
    );
  } catch (_) {
    return [];
  }
}

function writeList(marketId, list) {
  try {
    localStorage.setItem(key(marketId), JSON.stringify(list));
  } catch (_) {
    // Quota exceeded: scenarios simply will not persist.
  }
}

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    try { return crypto.randomUUID(); } catch (_) { /* fall through */ }
  }
  return `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * List saved scenarios for a market (corrupt-safe, always an array).
 * @param {string} marketId
 * @returns {Array<{id: string, name: string, saved_at: number, settings: object, kpis: object}>}
 */
export function listScenarios(marketId) {
  return readList(marketId);
}

/**
 * Save a scenario. Caps at 12 (oldest dropped). Returns the stored entry.
 * @param {string} marketId
 * @param {{name: string, settings: object, kpis?: object, query?: object}} scenario
 * @returns {{id: string, name: string, saved_at: number, settings: object, kpis: object}}
 */
export function addScenario(marketId, scenario) {
  const name = String(scenario?.name || '').trim().slice(0, 80);
  const entry = {
    id: newId(),
    name: name || '-',
    saved_at: Date.now(),
    settings: { ...(scenario?.settings || {}) },
    kpis: { ...(scenario?.kpis || {}) },
    ...(scenario?.query && typeof scenario.query === 'object' ? { query: { ...scenario.query } } : {})
  };
  const list = [...readList(marketId), entry];
  writeList(marketId, list.slice(-MAX_SCENARIOS));
  return entry;
}

/**
 * Delete a scenario by id (no-op when missing).
 * @param {string} marketId
 * @param {string} id
 */
export function removeScenario(marketId, id) {
  writeList(marketId, readList(marketId).filter((s) => s.id !== id));
}

/**
 * HTML rows for the saved-scenarios panel.
 * Buttons carry data-scenario-load / data-scenario-del + data-scenario-id
 * (the orchestrator attaches delegated listeners).
 * @param {Array} list - listScenarios() output.
 * @param {object} ctx - { t, localeTag, escapeHtml? }.
 * @returns {string} HTML ('' handled by caller showing scenarios.empty).
 */
export function scenariosHtml(list, ctx) {
  const t = ctx?.t || ((k) => String(k));
  const esc = ctx?.escapeHtml || escapeHtml;
  const tag = ctx?.localeTag || (() => 'en-US');

  const rows = (list || []).map((s) => {
    const k = s.kpis || {};
    const cagr = Number(k.cagr_pct);
    const dd = Number(k.max_dd_pct);
    const date = s.saved_at
      ? new Intl.DateTimeFormat(tag(), { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(s.saved_at))
      : '—';
    return `<tr>
      <td class="font-semibold">${esc(s.name || '-')}</td>
      <td class="text-base-content/70">${esc(date)}</td>
      <td class="whitespace-nowrap">
        <span class="badge badge-sm badge-soft ${Number.isFinite(cagr) ? (cagr >= 0 ? 'badge-success' : 'badge-error') : 'badge-ghost'} mono-num font-bold">${Number.isFinite(cagr) ? esc(fmtPct(cagr)) : '—'}</span>
        <span class="badge badge-sm badge-soft badge-error mono-num font-bold">${Number.isFinite(dd) ? esc(fmtPct(dd)) : '—'}</span>
      </td>
      <td class="text-right whitespace-nowrap">
        <button type="button" data-scenario-load="${esc(s.id)}" data-scenario-id="${esc(s.id)}" class="btn btn-sm btn-ghost" aria-label="${esc(t('scenarios.title'))}">${esc(t('scenarios.load'))}</button>
        <button type="button" data-scenario-del="${esc(s.id)}" data-scenario-id="${esc(s.id)}" class="btn btn-sm btn-ghost text-error" aria-label="${esc(t('scenarios.delete'))}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-3.5 shrink-0" aria-hidden="true"><path d="M4 7h16m-2 0-.86 12.1a2 2 0 0 1-1.99 1.9H8.85a2 2 0 0 1-1.99-1.9L6 7m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3m-6 4v6m4-6v6"/></svg>
        </button>
      </td>
    </tr>`;
  }).join('');

  return `<div class="rq-scroll5"><table class="table table-xs text-xs table-pin-rows w-full min-w-[26rem]">
    <thead><tr>
      <th>${esc(t('scenarios.name'))}</th>
      <th>${esc(t('scenarios.saved'))}</th>
      <th>${esc(t('data.kpiCagr'))} / ${esc(t('data.kpiMaxDd'))}</th>
      <th class="text-right">${esc(t('scenarios.compare'))}</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

// Convert an oklch/token color to rgba via a 1px canvas probe (same trick as charts.js toRgba).
function toRgba(color, alpha) {
  try {
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    const pctx = probe.getContext('2d', { willReadFrequently: true });
    pctx.fillStyle = color;
    pctx.fillRect(0, 0, 1, 1);
    const px = pctx.getImageData(0, 0, 1, 1).data;
    return `rgba(${px[0]}, ${px[1]}, ${px[2]}, ${alpha})`;
  } catch (_) {
    return color;
  }
}

function readToken(ctx, name) {
  if (typeof ctx.token === 'function') return String(ctx.token(name) || '').trim();
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  } catch (_) {
    return '';
  }
}

/**
 * ECharts line-chart option overlaying saved scenario equity curves.
 * Curves are aligned to the UNION of their labels (sorted); a curve without a
 * label gets a null gap. Colors cycle through DaisyUI tokens converted to rgba
 * via the canvas probe pattern from charts.js.
 *
 * @param {Array<{name: string, points: Array<{label: string, strategy: number}>}>} curves
 * @param {object} ctx - { t, escapeHtml?, fmtAxis?, token? }.
 * @returns {object} ECharts option (one 'line' series per curve).
 */
export function overlayOption(curves, ctx) {
  const t = ctx?.t || ((k) => String(k));
  const esc = ctx?.escapeHtml || escapeHtml;
  const fmtAxis = ctx?.fmtAxis;
  const list = (curves || []).filter(
    (c) => c && Array.isArray(c.points) && c.points.length >= 2
  );

  // Union of labels, chronological by string sort (labels are 'YYYY-MM-DD').
  const labelSet = new Set();
  for (const c of list) {
    for (const p of c.points) labelSet.add(p && p.label != null ? String(p.label) : '');
  }
  const labels = [...labelSet].sort();

  const tok = (name) => readToken(ctx, name);
  const tokenColors = [
    '--color-success',
    '--color-primary',
    '--color-warning',
    '--color-info',
    '--color-error',
    '--color-secondary'
  ].map((name) => toRgba(tok(name), 1)).filter(Boolean);
  const axisColor = `color-mix(in srgb, ${tok('--color-base-content')} 62%, transparent)`;
  const gridColor = `color-mix(in srgb, ${tok('--color-base-content')} 14%, transparent)`;
  const invColor = tok('--color-primary');

  const series = list.map((c, i) => {
    const byLabel = new Map();
    for (const p of c.points) {
      if (p && p.label != null) byLabel.set(String(p.label), Number(p.strategy));
    }
    const color = tokenColors.length ? tokenColors[i % tokenColors.length] : '';
    return {
      name: c.name || `#${i + 1}`,
      type: 'line',
      data: labels.map((lb) => {
        const v = byLabel.get(lb);
        return Number.isFinite(v) ? v : null;
      }),
      connectNulls: false,
      showSymbol: false,
      lineStyle: { color, width: 2 },
      color,
      z: 3 + i
    };
  });

  return {
    animation: false,
    legend: {
      bottom: 0,
      textStyle: { color: axisColor, fontSize: 12 },
      itemWidth: 14,
      itemHeight: 8
    },
    grid: { left: 58, right: 16, top: 14, bottom: 34, containLabel: false },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: invColor, width: 1.2, opacity: 0.7 } },
      formatter: (params) => {
        const arr = Array.isArray(params) ? params : [params];
        if (!arr.length) return '';
        const lines = arr
          .filter((pr) => pr && pr.value != null && Number.isFinite(Number(pr.value)))
          .map((pr) => `${pr.marker || ''}${esc(pr.seriesName)}: <span class="mono-num font-bold">${esc(String(pr.value))}</span>`);
        if (!lines.length) return '';
        return `${esc(arr[0].axisValueLabel || arr[0].name || '')}<br/>${lines.join('<br/>')}`;
      }
    },
    xAxis: {
      type: 'category',
      data: labels,
      boundaryGap: false,
      axisLine: { lineStyle: { color: gridColor } },
      axisTick: { show: false },
      axisLabel: {
        color: axisColor,
        fontSize: 12,
        fontFamily: 'JetBrains Mono, monospace',
        interval: (i) => i === 0 || i === labels.length - 1 || i === Math.floor(labels.length / 2)
      }
    },
    yAxis: {
      type: 'value',
      scale: true,
      splitLine: { lineStyle: { color: gridColor } },
      axisLabel: {
        color: axisColor,
        fontSize: 12,
        fontFamily: 'JetBrains Mono, monospace',
        formatter: (v) => (fmtAxis ? fmtAxis(v) : String(v))
      }
    },
    series
  };
}
