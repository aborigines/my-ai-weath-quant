import { monthlyEnriched as monthlyEnrichedRows } from './export.js';
import { computeRisk, drawdownOption, riskKpiHtml } from './risk.js';
import { getAnalysisOpen, setAnalysisOpen } from './state.js';

// Wealth Rebalance - decision banner, KPIs, Apache ECharts curve, tables, monthly timeline.

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Tokens are read at paint time so a theme switch recolors every chart.
function readToken(name) {
  if (typeof document === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function pctClass(v) {
  return v >= 0 ? 'text-success' : 'text-error';
}

export function renderResults(container, response, ctx) {
  const { t, decodeTokens, fmtMoney, fmtAxis, market, triggerMode, dataMode, runMs, periodLabel } = ctx;
  if (!response) {
    container.innerHTML = `<div class="card bg-base-100 border border-base-300 shadow-sm p-4"><p class="text-sm text-base-content/70">${escapeHtml(t('data.noData'))}</p></div>`;
    return;
  }
  const cashLabel = (code) => {
    const opt = (market.cash_options || []).find((c) => c.id === code);
    return opt ? t(opt.label_key) : code;
  };
  const fmtPct = (v) => `${Number(v || 0).toFixed(2)}%`;
  const feeOverrides = {
    'eng.daily.bhNoteFees': { fees: fmtMoney(response.total_fees, response.currency) },
    'eng.crypto.bhNoteFees': { fees: fmtMoney(response.total_fees, response.currency) }
  };
  const trigLabel = triggerMode === 'calendar'
    ? `${t('ctrl.trigCalendar')} ${response.rebal_days}d`
    : t('ctrl.trigSignal');
  const modeLabel = dataMode === 'online' ? t('status.liveOverlay') : t('status.dbReady');
  const regimeText = decodeTokens(response.regime_text || '');

  // One strip instead of eight cards: label above, value below, hairline
  // dividers only (Phase 101.1).
  const kpiCell = (label, value, cls = '') =>
    `<div class="min-w-0 px-3 py-2">
       <div class="text-xs font-semibold uppercase tracking-wide text-base-content/60 truncate">${escapeHtml(label)}</div>
       <div class="kpi-val mono-num text-sm sm:text-base font-extrabold mt-0.5 ${cls} truncate">${escapeHtml(value)}</div>
     </div>`;

  const targets = (response.targets || [])
    .map((tg) => {
      const label = tg.code === response.cash_fund ? cashLabel(tg.code) : tg.code;
      const note = decodeTokens(tg.note || '');
      const pctVal = Math.max(0, Math.min(100, Number(tg.pct) || 0));
      return `<div class="card card-border bg-base-200 p-3 text-xs flex flex-col gap-1.5">
        <div class="flex justify-between items-baseline gap-2">
          <strong class="text-primary text-sm truncate">${escapeHtml(label)}</strong>
          <span class="mono-num font-bold shrink-0">${fmtPct(tg.pct)}</span>
        </div>
        <progress class="progress progress-primary w-full" value="${pctVal.toFixed(0)}" max="100"></progress>
        <div class="mono-num font-bold text-sm">${escapeHtml(fmtMoney(tg.amount, response.currency))}</div>
        ${note ? `<div class="text-base-content/70 text-xs leading-snug break-words">${escapeHtml(note)}</div>` : ''}
      </div>`;
    })
    .join('');

  const lookbacks = market.lookbacks_days || [];
  const analysisOpen = getAnalysisOpen();
  const hasRisk = Array.isArray(response.curve) && response.curve.length >= 2;
  const basketIndex = new Map((market.assets || []).map((a, i) => [a.id, i]));
  let scoreSort = 'score';
  const scoresBody = () => {
    // The strategy only trades the selected basket; the engine also scores the
    // rest of the market, but ranking funds the user cannot hold read as a
    // mismatch. The hurdle row is always kept (enabled=true) as the baseline.
    const rows = [...(response.scores || [])].filter((s) => s.enabled !== false);
    if (scoreSort === 'score') rows.sort((a, b) => (b.avg_score || 0) - (a.avg_score || 0));
    else rows.sort((a, b) => (basketIndex.get(a.code) ?? 999) - (basketIndex.get(b.code) ?? 999));
    return rows
      .map((s) => {
        const rets = (s.returns_pct || []).map((v) => `<td class="mono-num text-right ${pctClass(v)}">${fmtPct(v)}</td>`).join('');
        return `<tr class="${s.selected ? 'font-bold' : ''}">
          <td class="font-bold">${escapeHtml(decodeTokens(s.code || ''))}${s.selected ? ` <span class="badge badge-xs badge-success">Top-${response.top_k}</span>` : ''}</td>
          <td>${escapeHtml(decodeTokens(s.role || ''))}</td>
          <td class="mono-num text-right">${escapeHtml(fmtMoney(s.price, response.currency))}</td>
          ${rets}
          <td class="mono-num text-right ${pctClass(s.avg_score)}">${fmtPct(s.avg_score)}</td>
        </tr>`;
      })
      .join('');
  };

  const yearlyRows = [...(response.yearly || [])]
    .map((y) => `<tr><td class="font-bold">${y.year}</td><td class="mono-num text-right">${escapeHtml(fmtMoney(y.start_eq, response.currency))}</td><td class="mono-num text-right">${escapeHtml(fmtMoney(y.end_eq, response.currency))}</td><td class="mono-num text-right ${pctClass(y.ret_pct)}">${fmtPct(y.ret_pct)}</td><td class="mono-num text-right text-error">${fmtPct(y.max_dd_pct)}</td></tr>`)
    .join('');

  const benchRows = [...(response.benchmarks || [])]
    .map((b) => `<tr><td class="font-semibold">${escapeHtml(decodeTokens(b.name))}<span class="block text-xs font-normal text-base-content/60">${escapeHtml(decodeTokens(b.note, feeOverrides))}</span></td><td class="mono-num text-right">${escapeHtml(fmtMoney(b.final_eq, response.currency))}</td><td class="mono-num text-right ${pctClass(b.roi_pct)}">${fmtPct(b.roi_pct)}</td><td class="mono-num text-right">${fmtPct(b.cagr_pct)}</td><td class="mono-num text-right text-error">${fmtPct(b.max_dd_pct)}</td></tr>`)
    .join('');

  const fmtAssetBadges = (list, cls) =>
    (list || []).map((h) => `<span class="badge badge-xs ${cls}">${escapeHtml(h)}</span>`).join('');
  const monthlyEnriched = monthlyEnrichedRows(response);
  const monthlyRows = monthlyEnriched.slice().reverse();
  const monthlyHtml = monthlyRows.length === 0
    ? `<p class="text-xs text-base-content/60">${escapeHtml(t('monthly.empty'))}</p>`
    : `<div class="rq-scroll5"><table class="table table-xs text-xs table-pin-rows w-full min-w-[34rem]">
        <thead><tr><th class="text-left">${escapeHtml(t('monthly.month'))}</th><th class="text-left">${escapeHtml(t('monthly.transfer'))}</th><th class="text-left">${escapeHtml(t('monthly.holdings'))}</th><th class="text-right">${escapeHtml(t('monthly.ret'))}</th></tr></thead>
        <tbody>${monthlyRows.map((r) => {
          let transferHtml = `<span class="badge badge-xs badge-ghost">${escapeHtml(t('monthly.hold'))}</span>`;
          if (r.isFirst) {
            const firstBuy = response.active_assets?.[0] || r.inList[0] || '';
            transferHtml = `<span class="inline-flex flex-wrap items-center gap-1"><span class="badge badge-xs badge-info badge-soft font-bold">${escapeHtml(t('monthly.start'))}</span><span class="mono-num font-bold">${escapeHtml(fmtMoney(response.capital, response.currency))}</span>${firstBuy ? `<span>→</span>${fmtAssetBadges([firstBuy], 'badge-success badge-soft font-bold')}` : ''}</span>`;
          } else if (r.changed) {
            if (r.outList.length > 0 && r.inList.length > 0) {
              transferHtml = `<span class="inline-flex flex-wrap items-center gap-1">${fmtAssetBadges(r.outList, 'badge-error badge-soft font-semibold')}<span class="text-base-content/60 font-bold">→</span>${fmtAssetBadges(r.inList, 'badge-success badge-soft font-bold')}</span>`;
            } else if (r.inList.length > 0) {
              transferHtml = `<span class="inline-flex flex-wrap items-center gap-1"><span class="text-success font-bold">+</span>${fmtAssetBadges(r.inList, 'badge-success badge-soft font-bold')}</span>`;
            } else if (r.outList.length > 0) {
              transferHtml = `<span class="inline-flex flex-wrap items-center gap-1"><span class="text-error font-bold">-</span>${fmtAssetBadges(r.outList, 'badge-error badge-soft font-semibold')}</span>`;
            }
          }
          const badges = fmtAssetBadges(r.holdings, `${r.changed ? 'badge-primary badge-soft font-bold' : 'badge-ghost'} mr-1`);
          return `<tr class="${r.changed ? 'bg-warning/5' : ''} hover">
            <td class="text-left mono-num font-semibold whitespace-nowrap">${escapeHtml(r.ym)}</td>
            <td class="text-left">${transferHtml}</td>
            <td class="text-left">${badges}</td>
            <td class="text-right mono-num font-semibold ${r.month_ret_pct >= 0 ? 'text-success' : 'text-error'}">${fmtPct(r.month_ret_pct)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`;

  const legendHtml = () => `
        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-success inline-block"></span>${escapeHtml(t('chart.strategy'))}</span>
        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-base-content/45 inline-block"></span>${escapeHtml(t('chart.benchmark'))}</span>`;

  container.innerHTML = `
    <div class="card card-border bg-base-100 shadow-sm p-4 flex flex-col gap-2.5">
      <div class="flex flex-wrap justify-between items-center gap-2">
        <div class="flex flex-wrap items-center gap-1.5">
          <h2 class="text-sm sm:text-base font-extrabold mr-1">${escapeHtml(decodeTokens(response.strategy_name))}</h2>
          <span class="badge badge-sm ${response.regime_bull ? 'badge-success' : 'badge-warning'} font-bold">${escapeHtml(regimeText)}</span>
          <span class="badge badge-sm badge-primary badge-soft font-bold">${escapeHtml(trigLabel)}</span>
          <span class="badge badge-sm ${dataMode === 'online' ? 'badge-success badge-soft' : 'badge-ghost'} font-bold">${escapeHtml(modeLabel)}</span>
          <span class="badge badge-sm badge-outline">${escapeHtml(t('data.manual'))}</span>
        </div>
        <span class="mono-num text-xs text-base-content/70 font-semibold">${escapeHtml(periodLabel || '')} · ${escapeHtml(response.start_date)} → ${escapeHtml(response.end_date)}</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">${targets || `<p class="text-xs text-base-content/60">${escapeHtml(t('data.noData'))}</p>`}</div>
    </div>

    <div class="card card-border bg-base-100 shadow-sm p-0 overflow-hidden">
      <div class="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 [&>*]:border-b [&>*]:border-base-300 md:[&>*]:border-b-0 [&>*]:border-r [&>*]:border-base-300 [&>*:last-child]:border-r-0">
        ${kpiCell(t('data.kpiFinal'), fmtMoney(response.final_equity, response.currency))}
        ${kpiCell(t('data.kpiRoi'), fmtPct(response.roi_pct), pctClass(response.roi_pct))}
        ${kpiCell(t('data.kpiCagr'), `${fmtPct(response.cagr_pct)}/yr`, pctClass(response.cagr_pct))}
        ${kpiCell(t('data.kpiMaxDd'), fmtPct(response.max_dd_pct), 'text-error')}
        ${kpiCell(t('data.kpiSwitches'), t('data.times', { n: response.switches }))}
        ${kpiCell(t('data.kpiFees'), fmtMoney(response.total_fees, response.currency))}
        ${kpiCell(t('data.kpiInvested'), fmtMoney(response.total_invested, response.currency))}
        ${kpiCell(t('data.kpiProfit'), fmtMoney(response.net_profit, response.currency), pctClass(response.net_profit))}
      </div>
    </div>

    <div class="card card-border bg-base-100 shadow-sm p-4" id="rq-analysis">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-sm font-extrabold mr-1">${escapeHtml(t('analysis.title'))}</h3>
        <button type="button" data-sweep-open class="btn btn-sm btn-outline">${escapeHtml(t('sweep.title'))}</button>
        <button type="button" data-analysis-toggle class="btn btn-sm btn-ghost ml-auto" aria-expanded="${analysisOpen ? 'true' : 'false'}" aria-controls="rq-analysis-body">
          <span data-analysis-label>${escapeHtml(analysisOpen ? t('analysis.hide') : t('analysis.show'))}</span>
          <svg data-analysis-chevron viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-3.5 shrink-0 transition-transform ${analysisOpen ? 'rotate-180' : ''}" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
      </div>
      <div id="rq-analysis-body" class="flex flex-col gap-3 mt-2.5"${analysisOpen ? '' : ' hidden'}>

    <div class="card card-border bg-base-200/40 shadow-sm p-4">
      <div class="flex items-center justify-between gap-2 mb-1">
        <h3 class="text-sm font-extrabold">${escapeHtml(t('chart.strategy'))} <span class="badge badge-xs badge-ghost mono-num ml-1">${escapeHtml(response.currency)}</span></h3>
      </div>
      <div id="rq-legend" class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-base-content/70 mb-1.5">${legendHtml()}</div>
      <div id="rq-curve" class="w-full h-[245px]"></div>
    </div>

    <div class="grid lg:grid-cols-2 gap-3 items-start">
      <div class="card card-border bg-base-100 shadow-sm p-4 overflow-x-auto">
        <div class="flex items-center justify-between gap-2 mb-2">
          <h3 class="text-sm font-extrabold">${escapeHtml(t('data.scores'))}</h3>
          <div class="join" role="group">
            <button type="button" id="rq-sort-score" class="btn btn-xs text-xs join-item btn-primary">${escapeHtml(t('data.scoresByScore'))}</button>
            <button type="button" id="rq-sort-basket" class="btn btn-xs text-xs join-item btn-outline">${escapeHtml(t('data.scoresByBasket'))}</button>
          </div>
        </div>
        <div class="rq-scroll5"><table class="table table-xs text-xs table-pin-rows w-full min-w-[34rem]">
          <thead><tr>
            <th>${escapeHtml(t('search.symbol'))}</th><th>Role</th><th class="text-right">Price</th>
            ${lookbacks.map((d) => `<th class="text-right">${d}d</th>`).join('')}
            <th class="text-right">Avg</th>
          </tr></thead>
          <tbody id="rq-scores-body">${scoresBody()}</tbody>
        </table></div>
      </div>
      <div class="card card-border bg-base-100 shadow-sm p-4 overflow-x-auto">
        <h3 class="text-sm font-extrabold mb-2">${escapeHtml(t('data.benchmarks'))}</h3>
        <div class="rq-scroll5"><table class="table table-xs text-xs table-pin-rows w-full min-w-[34rem]">
          <thead><tr><th>Name</th><th class="text-right">Final</th><th class="text-right">ROI</th><th class="text-right">CAGR</th><th class="text-right">MaxDD</th></tr></thead>
          <tbody>${benchRows}</tbody>
        </table></div>
      </div>
    </div>

    <div class="grid lg:grid-cols-2 gap-3 items-start">
      <div class="card card-border bg-base-100 shadow-sm p-4 overflow-x-auto">
        <h3 class="text-sm font-extrabold mb-2">${escapeHtml(t('data.yearly'))}</h3>
        <div class="rq-scroll5"><table class="table table-xs text-xs table-pin-rows w-full min-w-[34rem]">
          <thead><tr><th>Year</th><th class="text-right">Start</th><th class="text-right">End</th><th class="text-right">Return</th><th class="text-right">MaxDD</th></tr></thead>
          <tbody>${yearlyRows}</tbody>
        </table></div>
      </div>
      <div class="card card-border bg-base-100 shadow-sm p-4 overflow-x-auto">
        <h3 class="text-sm font-extrabold mb-2">${escapeHtml(t('data.monthly'))}</h3>
        ${monthlyHtml}
      </div>
    </div>

    ${hasRisk ? `<div class="card card-border bg-base-200/40 shadow-sm p-4">
      <div class="flex items-center justify-between gap-2 mb-1">
        <h3 class="text-sm font-extrabold">${escapeHtml(t('risk.chartTitle'))} <span class="badge badge-xs badge-ghost mono-num ml-1">${escapeHtml(response.currency)}</span></h3>
      </div>
      <div id="rq-drawdown" class="w-full h-[180px]"></div>
      <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 mt-2">
        ${riskKpiHtml(computeRisk(response, market), { ...ctx, token: readToken, escapeHtml: (s) => escapeHtml(s) })}
      </div>
    </div>` : ''}

      </div>
    </div>
  `;

  const renderChart = () => {
    const el = container.querySelector('#rq-curve');
    if (!el || typeof window.echarts === 'undefined') return;
    let chart = echarts.getInstanceByDom(el);
    if (!chart) chart = echarts.init(el);
    if (!response.curve?.length || response.curve.length < 2) {
      chart.clear();
      return;
    }
    const cs = getComputedStyle(document.documentElement);
    const tok = (name) => cs.getPropertyValue(name).trim();
    const stratColor = tok('--color-success');
    const toRgba = (color, alpha) => {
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
    };
    const benchColor = `color-mix(in srgb, ${tok('--color-base-content')} 45%, transparent)`;
    const pointerColor = tok('--color-primary');
    const axisColor = `color-mix(in srgb, ${tok('--color-base-content')} 62%, transparent)`;
    const gridColor = `color-mix(in srgb, ${tok('--color-base-content')} 14%, transparent)`;
    const dates = response.curve.map((p) => p.label || '');
    const series = [];
    series.push({
      name: t('chart.strategy'),
      type: 'line',
      data: response.curve.map((p) => p.strategy),
      showSymbol: false,
      lineStyle: { color: stratColor, width: 2.5 },
      color: stratColor,
      areaStyle: {
        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: toRgba(stratColor, 0.28) },
          { offset: 1, color: toRgba(stratColor, 0.02) }
        ])
      },
      z: 4
    });
    series.push({ name: t('chart.benchmark'), type: 'line', data: response.curve.map((p) => p.benchmark), showSymbol: false, lineStyle: { color: benchColor, width: 1.7, type: [5, 4] }, color: benchColor, z: 2 });
    try { chart.setOption({
      animation: false,
      grid: { left: 58, right: 16, top: 14, bottom: 22, containLabel: false },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: pointerColor, width: 1.2, opacity: 0.7 } },
        formatter: (params) => {
          // Series can carry gaps (the benchmark before its first priced date);
          // skip those instead of printing 0.
          const list = (Array.isArray(params) ? params : [params]).filter((pr) => {
            const v = Array.isArray(pr.value) ? pr.value[1] : pr.value;
            return v != null;
          });
          if (!list.length) return '';
          const lines = list.map((pr) => {
            const marker = pr.marker || '';
            const val = Array.isArray(pr.value) ? pr.value[1] : pr.value;
            return `${marker}${escapeHtml(pr.seriesName)}: <span class="mono-num font-bold">${escapeHtml(fmtMoney(val, response.currency))}</span>`;
          });
          return `${escapeHtml(list[0].axisValueLabel || list[0].name || '')}<br/>${lines.join('<br/>')}`;
        }
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: gridColor } },
        axisTick: { show: false },
        axisLabel: {
          color: axisColor,
          fontSize: 12,
          fontFamily: 'JetBrains Mono, monospace',
          interval: (i) => i === 0 || i === dates.length - 1 || i === Math.floor(dates.length / 2)
        }
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: gridColor } },
        axisLabel: {
          color: axisColor,
          fontSize: 12,
          fontFamily: 'JetBrains Mono, monospace',
          formatter: (v) => (fmtAxis ? fmtAxis(v, response.currency) : String(v))
        }
      },
      series
    }, { notMerge: true }); } catch (_) { /* chart failed to paint; KPIs/tables below still render */ }
    if (el._rqRo) el._rqRo.disconnect();
    el._rqRo = new ResizeObserver(() => chart.resize());
    el._rqRo.observe(el);
  };

  // Drawdown lives inside the collapsible analysis group now; paint it lazily so
  // a closed group never initialises ECharts in a zero-width container. The
  // height can still be 0 on the first frame (runtime Tailwind has not injected
  // `h-[180px]` yet), and ECharts bakes that size into its canvas - so repaint
  // once on the next frame and keep a ResizeObserver, exactly like the equity
  // curve (Phase 101.6: the chart went missing in THB for this reason).
  const paintDrawdown = () => {
    const el = container.querySelector('#rq-drawdown');
    if (!el || el.clientWidth === 0 || typeof window.echarts === 'undefined') return;
    let chart = echarts.getInstanceByDom(el);
    if (!chart) chart = echarts.init(el);
    const draw = () => {
      try {
        chart.setOption(drawdownOption(computeRisk(response, market), {
          ...ctx, token: readToken, escapeHtml: (s) => escapeHtml(s)
        }), { notMerge: true });
        chart.resize();
      } catch (_) { /* chart failed to paint; the KPI cards still render */ }
    };
    draw();
    requestAnimationFrame(draw);
    if (el._rqRo) el._rqRo.disconnect();
    el._rqRo = new ResizeObserver(() => chart.resize());
    el._rqRo.observe(el);
  };

  const analysisBody = container.querySelector('#rq-analysis-body');
  const paintAnalysis = () => {
    if (!analysisBody || analysisBody.hidden) return;
    renderChart();
    paintDrawdown();
  };
  container.querySelector('[data-analysis-toggle]')?.addEventListener('click', () => {
    const open = analysisBody.hidden;
    setAnalysisOpen(open);
    analysisBody.hidden = !open;
    const btn = container.querySelector('[data-analysis-toggle]');
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    const label = container.querySelector('[data-analysis-label]');
    if (label) label.textContent = open ? t('analysis.hide') : t('analysis.show');
    container.querySelector('[data-analysis-chevron]')?.classList.toggle('rotate-180', open);
    if (open) requestAnimationFrame(paintAnalysis);
  });
  paintAnalysis();
  const setSort = (mode) => {
    scoreSort = mode;
    const body = container.querySelector('#rq-scores-body');
    if (body) body.innerHTML = scoresBody();
    const a = container.querySelector('#rq-sort-score');
    const b = container.querySelector('#rq-sort-basket');
    a?.classList.toggle('btn-primary', mode === 'score');
    a?.classList.toggle('btn-outline', mode !== 'score');
    b?.classList.toggle('btn-primary', mode === 'basket');
    b?.classList.toggle('btn-outline', mode !== 'basket');
  };
  container.querySelector('#rq-sort-score')?.addEventListener('click', () => setSort('score'));
  container.querySelector('#rq-sort-basket')?.addEventListener('click', () => setSort('basket'));
}
