// Wealth Rebalance - risk analytics: contribution-adjusted per-step returns,
// annualized Sharpe/Sortino/volatility, win rate, drawdown curve + recovery days.
// Pure module: no imports, no DOM outside passed ctx helpers, no hardcoded strings/colors.

const DAY_MS = 86400000;

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function daysBetween(labelA, labelB) {
  const a = Date.parse(String(labelA || ''));
  const b = Date.parse(String(labelB || ''));
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  const d = Math.round((b - a) / DAY_MS);
  return d > 0 ? d : null;
}

function fmtPct(v) {
  return `${Number(v).toFixed(2)}%`;
}

function fmtNum(v) {
  return Number(v).toFixed(2);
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
 * Compute risk metrics from an EngineResponse.
 * Per-step returns are contribution-adjusted (deposits/withdrawals stripped):
 *   r_i = (strategy_i - strategy_{i-1} - (invested_i - invested_{i-1})) / strategy_{i-1}
 * Steps with strategy_{i-1} <= 0 are skipped (index carried flat).
 * Annualization: crypto 2190 steps/yr, daily markets 252 (mean x sqrt(N), excess over 0).
 * Drawdown index compounds r (invariant to cash injections); recovery = calendar days
 * from a running peak to the label where the index regains that peak.
 */
export function computeRisk(response, market) {
  const curve = Array.isArray(response && response.curve) ? response.curve : [];
  const stepsPerYear = market && market.type === 'crypto' ? 2190 : 252;

  const rets = [];
  const retByStep = new Array(Math.max(curve.length - 1, 0)).fill(null);
  for (let i = 1; i < curve.length; i++) {
    const prev = toNum(curve[i - 1].strategy);
    const cur = toNum(curve[i].strategy);
    const prevInv = toNum(curve[i - 1].invested);
    const curInv = toNum(curve[i].invested);
    if (prev === null || cur === null || prev <= 0) continue;
    const r = (cur - prev - ((curInv ?? 0) - (prevInv ?? 0))) / prev;
    if (Number.isFinite(r)) {
      rets.push(r);
      retByStep[i - 1] = r;
    }
  }

  const n = rets.length;
  let mean = null;
  let vol = null;
  let sharpe = null;
  let sortino = null;
  let winRate = null;
  if (n > 0) {
    mean = rets.reduce((a, b) => a + b, 0) / n;
    const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
    vol = Math.sqrt(variance);
    // Degenerate variance (constant returns) amplifies mean/sd to absurd values;
    // treat anything below float noise as zero volatility.
    if (variance > 1e-18) sharpe = (mean / vol) * Math.sqrt(stepsPerYear);
    const downDev = Math.sqrt(rets.reduce((a, b) => a + (b < 0 ? b * b : 0), 0) / n);
    if (downDev > 1e-9) sortino = (mean / downDev) * Math.sqrt(stepsPerYear);
    winRate = (rets.filter((r) => r > 0).length / n) * 100;
  }

  // Drawdown series over the full curve, indexed 1 at the first point.
  const index = new Array(curve.length).fill(1);
  for (let i = 1; i < curve.length; i++) {
    const r = retByStep[i - 1];
    index[i] = r === null ? index[i - 1] : index[i - 1] * (1 + r);
  }
  const series = [];
  let peak = 1;
  let peakLabel = curve.length ? curve[0].label : null;
  let peakIdx = 0;
  let maxDd = 0;
  let maxDdLabel = null;
  let longestRecovery = null;
  for (let i = 0; i < curve.length; i++) {
    const label = curve[i].label;
    if (index[i] >= peak) {
      // New (or regained) peak: a completed underwater spell ends here.
      if (peakIdx < i && peakLabel != null) {
        const days = daysBetween(peakLabel, label);
        if (days !== null && (longestRecovery === null || days > longestRecovery)) {
          longestRecovery = days;
        }
      }
      peak = index[i];
      peakLabel = label;
      peakIdx = i;
      series.push({ label, dd_pct: 0 });
    } else {
      const dd = (index[i] / peak - 1) * 100;
      if (dd < maxDd) {
        maxDd = dd;
        maxDdLabel = label;
      }
      series.push({ label, dd_pct: Number(dd.toFixed(4)) });
    }
  }

  return {
    series,
    index,
    max_dd_pct: curve.length >= 2 && maxDd < 0 ? Number(maxDd.toFixed(2)) : null,
    current_dd_pct: curve.length >= 2 && series.length ? series[series.length - 1].dd_pct : null,
    max_dd_label: maxDdLabel,
    sharpe: sharpe !== null && Number.isFinite(sharpe) ? Number(sharpe.toFixed(2)) : null,
    sortino: sortino !== null && Number.isFinite(sortino) ? Number(sortino.toFixed(2)) : null,
    vol_pct: vol !== null ? Number((vol * Math.sqrt(stepsPerYear) * 100).toFixed(2)) : null,
    win_rate_pct: winRate !== null ? Number(winRate.toFixed(1)) : null,
    longest_recovery_days: longestRecovery,
    steps_per_year: stepsPerYear,
    steps: n
  };
}

/**
 * ECharts option for the underwater (drawdown) chart.
 * Category x-axis from curve labels, dd% as a negative line with area fill,
 * colors read from DaisyUI tokens at option-build time.
 */
export function drawdownOption(risk, ctx) {
  const t = ctx.t;
  const series = Array.isArray(risk && risk.series) ? risk.series : [];
  const labels = series.map((p) => (p && p.label) || '');
  const data = series.map((p) => (p && Number.isFinite(p.dd_pct) ? p.dd_pct : 0));

  const tok = (name) => readToken(ctx, name);
  const ddColor = tok('--color-error');
  const invColor = tok('--color-primary');
  const axisColor = `color-mix(in srgb, ${tok('--color-base-content')} 62%, transparent)`;
  const gridColor = `color-mix(in srgb, ${tok('--color-base-content')} 14%, transparent)`;

  let areaStyle;
  if (typeof window !== 'undefined' && window.echarts && window.echarts.graphic) {
    areaStyle = {
      color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
        { offset: 0, color: toRgba(ddColor, 0.02) },
        { offset: 1, color: toRgba(ddColor, 0.28) }
      ])
    };
  } else {
    areaStyle = { color: toRgba(ddColor, 0.15) };
  }

  return {
    animation: false,
    grid: { left: 52, right: 16, top: 14, bottom: 22, containLabel: false },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: invColor, width: 1.2, opacity: 0.7 } },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params];
        if (!list.length) return '';
        const val = Array.isArray(list[0].value) ? list[0].value[1] : list[0].value;
        const esc = ctx.escapeHtml || ((s) => String(s ?? ''));
        return `${esc(list[0].axisValueLabel || list[0].name || '')}<br/>${esc(t('risk.chartTitle'))}: <span class="mono-num font-bold text-error">${fmtPct(val)}</span>`;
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
      max: 0,
      splitLine: { lineStyle: { color: gridColor } },
      axisLabel: {
        color: axisColor,
        fontSize: 12,
        fontFamily: 'JetBrains Mono, monospace',
        formatter: (v) => `${Number(v).toFixed(0)}%`
      }
    },
    series: [
      {
        name: t('risk.chartTitle'),
        type: 'line',
        data,
        showSymbol: false,
        lineStyle: { color: ddColor, width: 2 },
        color: ddColor,
        areaStyle,
        z: 4
      }
    ]
  };
}

/**
 * Six KPI cards reusing the exact kpiCard markup shape from charts.js.
 * `—` when a metric is not finite.
 */
export function riskKpiHtml(risk, ctx) {
  const t = ctx.t;
  const esc = ctx.escapeHtml || ((s) => String(s ?? ''));
  const r = risk || {};

  const kpiCard = (label, value, cls = '', sub = '') =>
    `<div class="card card-border bg-base-100 shadow-sm p-3.5">
       <div class="text-xs font-semibold uppercase tracking-wide text-base-content/70 truncate">${esc(label)}</div>
       <div class="kpi-val mono-num text-lg sm:text-xl font-extrabold mt-1 ${cls} truncate">${esc(value)}</div>
       ${sub ? `<div class="mono-num text-xs text-base-content/60 truncate mt-0.5">= ${esc(sub)}</div>` : ''}
     </div>`;

  const dash = '—';
  const curDd = Number.isFinite(r.current_dd_pct) && r.current_dd_pct !== null ? fmtPct(r.current_dd_pct) : dash;
  const maxDd = Number.isFinite(r.max_dd_pct) && r.max_dd_pct !== null ? fmtPct(r.max_dd_pct) : dash;
  const recovery = r.longest_recovery_days !== null && Number.isFinite(r.longest_recovery_days)
    ? t('risk.times', { n: r.longest_recovery_days })
    : dash;

  return [
    kpiCard(t('risk.kpiMaxDd'), maxDd, 'text-error', `${t('risk.kpiCurrentDd')}: ${curDd}`),
    kpiCard(t('risk.kpiSharpe'), r.sharpe !== null && Number.isFinite(r.sharpe) ? fmtNum(r.sharpe) : dash,
      r.sharpe !== null && Number.isFinite(r.sharpe) ? (r.sharpe >= 0 ? 'text-success' : 'text-error') : ''),
    kpiCard(t('risk.kpiSortino'), r.sortino !== null && Number.isFinite(r.sortino) ? fmtNum(r.sortino) : dash,
      r.sortino !== null && Number.isFinite(r.sortino) ? (r.sortino >= 0 ? 'text-success' : 'text-error') : ''),
    kpiCard(t('risk.kpiVol'), r.vol_pct !== null && Number.isFinite(r.vol_pct) ? fmtPct(r.vol_pct) : dash),
    kpiCard(t('risk.kpiWin'), r.win_rate_pct !== null && Number.isFinite(r.win_rate_pct) ? fmtPct(r.win_rate_pct) : dash),
    kpiCard(t('risk.kpiRecovery'), recovery)
  ].join('');
}
