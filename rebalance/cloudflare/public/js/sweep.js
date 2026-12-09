// Wealth Rebalance - parameter sweep: grid of {top_k, rebal_days | signal_buffer_pct}
// runs against the WASM engine, rendered as a token-themed ECharts heatmap.
// Pure module: no imports, no DOM outside passed ctx helpers, no hardcoded strings/colors.

// Buffer % steps for signal-driven sweeps.
export const SWEEP_SIGNAL_XS = [0, 0.5, 1, 2, 3, 5];

// Rebalance-day steps for calendar sweeps.
export const SWEEP_CALENDAR_XS = [7, 14, 21, 30, 60, 90];

const MAX_Y = 5;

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

/**
 * Build the sweep grid axes.
 * @param {object} baseQuery - the current buildQuery() output (object, NOT a JSON string;
 *   wasm-bridge stringifies it inside invoke()).
 * @param {'calendar'|'signal'} mode - which x-axis to sweep.
 * @param {number} maxTopK - basket size cap; ys = 1..min(maxTopK, 5).
 * @returns {{ mode: string, xs: number[], ys: number[] }}
 */
export function sweepGrid(baseQuery, mode, maxTopK) {
  const xs = mode === 'calendar' ? SWEEP_CALENDAR_XS : SWEEP_SIGNAL_XS;
  const cap = Math.max(1, Math.min(Number(maxTopK) || 1, MAX_Y));
  const ys = Array.from({ length: cap }, (_v, i) => i + 1);
  return { mode, xs: [...xs], ys };
}

/**
 * Run every cell of the sweep grid through the engine.
 *
 * Engine stub signature (usable for tests without WASM):
 *   engine.runCrypto(csvText, marketConfig, query) -> EngineResponse | throws
 *   engine.runDaily(csvText, marketConfig, query) -> EngineResponse | throws
 * (exactly what wasm-bridge getEngine() returns; the query object is passed as-is —
 * wasm-bridge JSON.stringify's it inside invoke()).
 *
 * @param {object} opts
 * @param {object} opts.engine - getEngine() result (or stub with runCrypto/runDaily).
 * @param {boolean} opts.isCrypto - market.type === 'crypto'.
 * @param {string} opts.csv - CSV text for the active market (same string main.js passes).
 * @param {object} opts.market - market config object (same object main.js passes).
 * @param {object} opts.baseQuery - buildQuery() output; cloned per cell.
 * @param {'calendar'|'signal'} opts.mode - x-axis parameter.
 * @param {function(number, number): void} [opts.onProgress] - called after each cell
 *   with (doneCount, totalCount).
 * @param {{ aborted: boolean }} [opts.signal] - cooperative abort flag; checked before
 *   each cell.
 * @returns {Promise<{ cells: Array, aborted: boolean }>} each cell is
 *   { x, y, cagr_pct, max_dd_pct, roi_pct, final_equity } or { x, y, error: true, message }.
 */
export async function runSweep({ engine, isCrypto, csv, market, baseQuery, mode, onProgress, signal }) {
  const { xs, ys } = sweepGrid(baseQuery, mode, baseQuery?.top_k || MAX_Y);
  const total = xs.length * ys.length;
  const cells = [];
  let done = 0;
  let aborted = false;
  const run = isCrypto ? engine?.runCrypto : engine?.runDaily;
  const xKey = mode === 'calendar' ? 'rebal_days' : 'signal_buffer_pct';

  outer:
  for (const x of xs) {
    for (const y of ys) {
      if (signal?.aborted) { aborted = true; break outer; }
      // Clone per cell: never mutate the caller's baseQuery.
      const query = { ...baseQuery, top_k: y, [xKey]: x };
      try {
        if (typeof run !== 'function') throw new Error('engine run function missing');
        const res = run(csv, market, query);
        cells.push({
          x,
          y,
          cagr_pct: Number(res?.cagr_pct) || 0,
          max_dd_pct: Number(res?.max_dd_pct) || 0,
          roi_pct: Number(res?.roi_pct) || 0,
          final_equity: Number(res?.final_equity) || 0
        });
      } catch (err) {
        cells.push({ x, y, error: true, message: err?.message || String(err) });
      }
      done += 1;
      if (onProgress) onProgress(done, total);
      // Yield to the event loop so progress UI / abort clicks can land.
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  return { cells, aborted };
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

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * ECharts heatmap option for sweep results.
 * Cells that errored (or are missing) are skipped entirely (no rect painted,
 * no tooltip).
 * visualMap colors come ONLY from ctx token reads converted to rgba.
 *
 * @param {Array} cells - runSweep() output cells.
 * @param {number[]} xs - sweep x values (from sweepGrid()).
 * @param {number[]} ys - sweep y values (top_k 1..N).
 * @param {'cagr_pct'|'max_dd_pct'} metric - heat metric.
 * @param {object} ctx - { t, escapeHtml? } (token reads use ctx.token/getComputedStyle).
 * @returns {object} ECharts option (series type 'heatmap').
 */
export function heatmapOption(cells, xs, ys, metric, ctx) {
  const t = ctx?.t || ((k) => String(k));
  const esc = ctx?.escapeHtml || escapeHtml;
  const isCalendar = (xs || []).length > 0 && Number(xs[0]) >= SWEEP_SIGNAL_XS[SWEEP_SIGNAL_XS.length - 1];
  const xLabel = (v) => (isCalendar
    ? `${Number(v)}d`
    : `${Number(v).toFixed(Number.isInteger(Number(v)) ? 0 : 1)}%`);
  const xNames = (xs || []).map((v) => xLabel(v));
  const yNames = (ys || []).map((v) => `Top-${v}`);

  const byKey = new Map();
  for (const c of cells || []) {
    if (c && !c.error) byKey.set(`${c.x}|${c.y}`, c);
  }
  const data = [];
  (xs || []).forEach((x, xi) => {
    (ys || []).forEach((y, yi) => {
      const cell = byKey.get(`${x}|${y}`);
      const v = cell ? num(cell[metric]) : null;
      // Null (error/missing) cells are skipped entirely: no rect is painted.
      if (v !== null) data.push([xi, yi, Number(v.toFixed(2))]);
    });
  });

  const values = data.map((d) => num(d[2])).filter((v) => v !== null);
  let min = values.length ? Math.min(...values) : 0;
  let max = values.length ? Math.max(...values) : 0;
  if (min === max) { min -= 1; max += 1; }

  const tok = (name) => readToken(ctx, name);
  const success = toRgba(tok('--color-success'), 1);
  const warning = toRgba(tok('--color-warning'), 1);
  const danger = toRgba(tok('--color-error'), 1);
  // CAGR high = good; max_dd_pct high = bad. Ramp accordingly.
  const good = metric === 'max_dd_pct' ? danger : success;
  const bad = metric === 'max_dd_pct' ? success : danger;
  const axisColor = `color-mix(in srgb, ${tok('--color-base-content')} 62%, transparent)`;
  const gridColor = `color-mix(in srgb, ${tok('--color-base-content')} 14%, transparent)`;
  const invColor = tok('--color-primary');

  return {
    animation: false,
    grid: { left: 8, right: 8, top: 10, bottom: 48, containLabel: true },
    tooltip: {
      position: 'top',
      formatter: (params) => {
        const v = num(params?.value?.[2]);
        const xName = xNames[params?.value?.[0]] ?? '';
        const yName = yNames[params?.value?.[1]] ?? '';
        const val = v === null ? '—' : `<span class="mono-num font-bold">${esc(fmtPct(v))}</span>`;
        return `${esc(yName)} · ${esc(xName)}<br/>${esc(t(metric === 'max_dd_pct' ? 'sweep.metricMaxdd' : 'sweep.metricCagr'))}: ${val}`;
      }
    },
    xAxis: {
      type: 'category',
      data: xNames,
      splitArea: { show: true },
      axisLine: { lineStyle: { color: gridColor } },
      axisTick: { show: false },
      axisLabel: {
        color: axisColor,
        fontSize: 12,
        fontFamily: 'JetBrains Mono, monospace',
        interval: 0
      }
    },
    yAxis: {
      type: 'category',
      data: yNames,
      splitArea: { show: true },
      axisLine: { lineStyle: { color: gridColor } },
      axisTick: { show: false },
      axisLabel: {
        color: axisColor,
        fontSize: 12,
        fontFamily: 'JetBrains Mono, monospace'
      }
    },
    visualMap: {
      min,
      max,
      calculable: true,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      itemWidth: 12,
      itemHeight: 80,
      textStyle: { color: axisColor, fontSize: 12 },
      inRange: {
        color: [bad, warning, good].filter(Boolean)
      }
    },
    series: [
      {
        name: t(metric === 'max_dd_pct' ? 'sweep.metricMaxdd' : 'sweep.metricCagr'),
        type: 'heatmap',
        data,
        label: { show: false },
        emphasis: {
          itemStyle: {
            shadowBlur: 4,
            shadowColor: toRgba(invColor, 0.4)
          }
        }
      }
    ]
  };
}
