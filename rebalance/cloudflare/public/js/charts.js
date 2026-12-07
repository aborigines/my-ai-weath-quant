// Rebalance Quant v2 - decision banner, KPIs, SVG curve, tables, monthly timeline.

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function pctClass(v) {
  return v >= 0 ? 'text-success' : 'text-error';
}

function curveSvg(curve, t, lead, fmtAxis, nativeCurrency) {
  if (!curve || curve.length < 2) return '';
  const showInvested = curve.some((p) => p.invested && Math.abs(p.invested - curve[0].invested) > 0.01);
  const W = 720;
  const H = 242;
  const PL = 58;
  const PR = 16;
  const PT = 14;
  const PB = 22;
  const allVals = curve.flatMap((p, i) => {
    const arr = [p.strategy, p.benchmark];
    if (showInvested) arr.push(p.invested);
    if (lead) arr.push(lead.values[i]);
    return arr;
  });
  const minV = Math.min(...allVals) * 0.96;
  const maxV = Math.max(...allVals) * 1.04;
  const span = Math.max(1e-6, maxV - minV);
  const sx = (i) => PL + (i / (curve.length - 1)) * (W - PL - PR);
  const sy = (v) => (H - PB) - ((v - minV) / span) * (H - PT - PB);
  const path = (vals) => vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join(' ');
  const pathStrat = path(curve.map((p) => p.strategy));
  const areaStrat = `${pathStrat} L${sx(curve.length - 1).toFixed(1)},${H - PB} L${sx(0).toFixed(1)},${H - PB} Z`;
  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const y = PT + f * (H - PT - PB);
    const val = maxV - f * span;
    return `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" style="stroke:color-mix(in srgb, var(--color-base-content) 14%, transparent)" stroke-width="1"/><text x="${PL - 7}" y="${(y + 4).toFixed(1)}" style="fill:color-mix(in srgb, var(--color-base-content) 62%, transparent)" font-size="10" font-family="JetBrains Mono, monospace" text-anchor="end">${fmtAxis ? escapeHtml(fmtAxis(val, nativeCurrency)) : val.toFixed(0)}</text>`;
  }).join('');
  return `<svg class="eq-svg" viewBox="0 0 ${W} ${H}" id="eq-svg">
    <defs>
      <linearGradient id="eq-area-grad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" style="stop-color:var(--color-success)" stop-opacity="0.28"/>
        <stop offset="100%" style="stop-color:var(--color-success)" stop-opacity="0.02"/>
      </linearGradient>
    </defs>
    ${grid}
    <path d="${areaStrat}" fill="url(#eq-area-grad)"/>
    ${showInvested ? `<path d="${path(curve.map((p) => p.invested))}" fill="none" style="stroke:var(--color-primary)" stroke-width="1.6" stroke-dasharray="3,3" opacity="0.85"/>` : ''}
    <path d="${path(curve.map((p) => p.benchmark))}" fill="none" style="stroke:color-mix(in srgb, var(--color-base-content) 45%, transparent)" stroke-width="1.7" stroke-dasharray="5,4"/>
    ${lead ? `<path d="${path(lead.values)}" fill="none" style="stroke:var(--color-warning)" stroke-width="2" stroke-dasharray="6,3" opacity="0.92"/>` : ''}
    <path d="${pathStrat}" fill="none" style="stroke:var(--color-success)" stroke-width="2.5" stroke-linecap="round"/>
    <line id="hover-line" x1="0" y1="${PT}" x2="0" y2="${H - PB}" style="stroke:var(--color-primary)" stroke-width="1.2" opacity="0.7" visibility="hidden"/>
    <circle id="hover-dot" cx="0" cy="0" r="4.2" style="fill:var(--color-success); stroke:var(--color-base-100)" stroke-width="2" visibility="hidden"/>
  </svg>
  <div class="mono-num flex justify-between text-xs text-base-content/60" style="padding-left:8%">
    <span>${escapeHtml(curve[0].label || '')}</span><span>${escapeHtml(curve[Math.floor(curve.length / 2)].label || '')}</span><span>${escapeHtml(curve[curve.length - 1].label || '')}</span>
  </div>`;
}

export function renderResults(container, response, ctx) {
  const { t, decodeTokens, fmtMoney, fmtAxis, fmtOther, getPriceSeries, market, triggerMode, dataMode, runMs, periodLabel } = ctx;
  if (!response) {
    container.innerHTML = `<div class="card bg-base-100 border border-base-300 shadow-sm p-4"><p class="text-sm text-base-content/70">${escapeHtml(t('data.noData'))}</p></div>`;
    return;
  }
  const cashLabel = (code) => {
    const opt = (market.cash_options || []).find((c) => c.id === code);
    return opt ? t(opt.label_key) : code;
  };
  const fmtPct = (v) => `${Number(v || 0).toFixed(2)}%`;
  const targetAmtByCode = new Map((response.targets || []).map((x) => [x.code, x.amount]));
  const decodeAction = (text) => {
    if (!text) return '';
    const pre = String(text).replace(/\[\[@@(eng\.(?:daily|crypto)\.actionItem)\|([^\]]*)\]\]/g, (_m, key, raw) => {
      const params = {};
      for (const pair of raw.split(/[|,]/)) {
        const eq = pair.indexOf('=');
        if (eq > 0) params[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
      const amt = targetAmtByCode.get(params.code);
      if (amt != null) params.amt = fmtMoney(amt, response.currency);
      return t(key, params);
    });
    return decodeTokens(pre);
  };
  const feeOverrides = {
    'eng.daily.bhNoteFees': { fees: fmtMoney(response.total_fees, response.currency) },
    'eng.crypto.bhNoteFees': { fees: fmtMoney(response.total_fees, response.currency) }
  };
  const trigLabel = triggerMode === 'calendar'
    ? `${t('ctrl.trigCalendar')} ${response.rebal_days}d`
    : t('ctrl.trigSignal');
  const modeLabel = dataMode === 'online' ? t('status.liveOverlay') : t('status.dbReady');
  const regimeText = decodeTokens(response.regime_text || '');

  const kpiCard = (label, value, cls = '', sub = '') =>
    `<div class="card card-border bg-base-100 shadow-sm p-3.5">
       <div class="text-xs font-semibold uppercase tracking-wide text-base-content/70 truncate">${escapeHtml(label)}</div>
       <div class="kpi-val mono-num text-lg sm:text-xl font-extrabold mt-1 ${cls} truncate">${escapeHtml(value)}</div>
       ${sub ? `<div class="mono-num text-xs text-base-content/60 truncate mt-0.5">= ${escapeHtml(sub)}</div>` : ''}
     </div>`;

  const targets = (response.targets || [])
    .map((tg) => {
      const label = tg.code === response.cash_fund ? `${tg.code} — ${cashLabel(tg.code)}` : tg.code;
      const note = decodeTokens(tg.note || '');
      const pctVal = Math.max(0, Math.min(100, Number(tg.pct) || 0));
      return `<div class="card card-border bg-base-200 p-3 text-xs flex flex-col gap-1.5">
        <div class="flex justify-between items-baseline gap-2">
          <strong class="text-primary text-sm truncate">${escapeHtml(label)}</strong>
          <span class="mono-num font-bold shrink-0">${fmtPct(tg.pct)}</span>
        </div>
        <progress class="progress progress-primary w-full" value="${pctVal.toFixed(0)}" max="100"></progress>
        <div class="mono-num font-bold text-sm">${escapeHtml(fmtMoney(tg.amount, response.currency))}</div>
        ${note ? `<div class="text-base-content/70 text-xs leading-snug truncate" title="${escapeHtml(note)}">${escapeHtml(note)}</div>` : ''}
      </div>`;
    })
    .join('');

  const lookbacks = market.lookbacks_days || [];
  const basketIndex = new Map((market.assets || []).map((a, i) => [a.id, i]));
  let scoreSort = 'score';
  const scoresBody = () => {
    const rows = [...(response.scores || [])];
    if (scoreSort === 'score') rows.sort((a, b) => (b.avg_score || 0) - (a.avg_score || 0));
    else rows.sort((a, b) => (basketIndex.get(a.code) ?? 999) - (basketIndex.get(b.code) ?? 999));
    return rows
      .map((s) => {
        const rets = (s.returns_pct || []).map((v) => `<td class="mono-num text-right ${pctClass(v)}">${fmtPct(v)}</td>`).join('');
        return `<tr class="${s.selected ? 'font-bold' : ''}">
          <td class="font-bold">${escapeHtml(decodeTokens(s.code || ''))}${s.selected ? ' <span class="badge badge-xs badge-success">Top-${response.top_k}</span>' : ''}</td>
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

  const monthlyRaw = Array.isArray(response.monthly_switches) ? response.monthly_switches : [];
  const fmtAssetBadges = (list, cls) =>
    (list || []).map((h) => `<span class="badge badge-xs ${cls}">${escapeHtml(h)}</span>`).join('');
  const monthlyEnriched = monthlyRaw.map((r, idx) => {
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
  const monthlyRows = monthlyEnriched.slice().reverse();
  const monthlyHtml = monthlyRows.length === 0
    ? `<p class="text-xs text-base-content/60">${escapeHtml(t('monthly.empty'))}</p>`
    : `<div class="rq-scroll5"><table class="table table-xs table-pin-rows w-full min-w-[34rem]">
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

  const showInvested = (response.curve || []).some((p) => p.invested && Math.abs(p.invested - response.curve[0].invested) > 0.01);
  const leadAssetId = response.active_assets?.[0] || '';
  const leadMaster = leadAssetId
    ? (response.scores || []).find((s) => s.code === leadAssetId || s.raw_code === leadAssetId)?.master || leadAssetId
    : '';
  let lead = null;
  if (leadMaster && getPriceSeries && response.curve?.length >= 2) {
    const series = getPriceSeries(leadMaster);
    if (series?.length >= 2) {
      let j = 0;
      const rawPrices = [];
      for (const pt of response.curve) {
        const lbl = pt.label || '';
        while (j + 1 < series.length && series[j + 1][0] <= lbl) j++;
        rawPrices.push(series[j][0] > lbl ? series[0][1] : series[j][1]);
      }
      const p0 = rawPrices[0];
      if (p0 > 0) {
        const baseEq = response.curve[0].strategy > 0 ? response.curve[0].strategy : 1;
        lead = {
          label: leadAssetId,
          values: rawPrices.map((p) => baseEq * (p / p0)),
          retPct: (rawPrices[rawPrices.length - 1] / p0 - 1) * 100
        };
      }
    }
  }
  const legendHtml = (leadVisible) => `
        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-success inline-block"></span>${escapeHtml(t('chart.strategy'))}</span>
        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-base-content/45 inline-block"></span>${escapeHtml(t('chart.benchmark'))}</span>
        ${leadVisible && lead ? `<span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-warning inline-block"></span>#1 ${escapeHtml(lead.label)} (${fmtPct(lead.retPct)})</span>` : ''}
        ${showInvested ? `<span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-primary inline-block"></span>${escapeHtml(t('chart.invested'))}</span>` : ''}`;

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
      ${response.action_summary ? `<div class="text-base sm:text-lg font-extrabold tracking-tight ${response.regime_bull ? 'text-success' : 'text-warning'}">${escapeHtml(decodeAction(response.action_summary))}</div>` : ''}
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">${targets || `<p class="text-xs text-base-content/60">${escapeHtml(t('data.noData'))}</p>`}</div>
    </div>

    <div class="grid grid-cols-2 md:grid-cols-4 gap-2.5">
      ${kpiCard(t('data.kpiFinal'), fmtMoney(response.final_equity, response.currency), '', fmtOther ? fmtOther(response.final_equity, response.currency) : '')}
      ${kpiCard(t('data.kpiRoi'), fmtPct(response.roi_pct), pctClass(response.roi_pct))}
      ${kpiCard(t('data.kpiCagr'), `${fmtPct(response.cagr_pct)}/yr`, pctClass(response.cagr_pct))}
      ${kpiCard(t('data.kpiMaxDd'), fmtPct(response.max_dd_pct), 'text-error')}
      ${kpiCard(t('data.kpiSwitches'), t('data.times', { n: response.switches }))}
      ${kpiCard(t('data.kpiFees'), fmtMoney(response.total_fees, response.currency))}
      ${kpiCard(t('data.kpiInvested'), fmtMoney(response.total_invested, response.currency))}
      ${kpiCard(t('data.kpiProfit'), fmtMoney(response.net_profit, response.currency), pctClass(response.net_profit))}
    </div>

    <div class="card card-border bg-base-100 shadow-sm p-4">
      <div class="flex items-center justify-between gap-2 mb-1">
        <h3 class="text-sm font-extrabold">${escapeHtml(t('chart.strategy'))} <span class="badge badge-xs badge-ghost mono-num ml-1">${escapeHtml(response.currency)}</span></h3>
        <label class="flex items-center gap-1.5 text-xs font-semibold cursor-pointer">
          <input id="rq-lead" type="checkbox" class="toggle toggle-xs toggle-primary" ${lead ? 'checked' : 'disabled'} />
          ${escapeHtml(t('chart.leadToggle'))}
        </label>
      </div>
      <div id="rq-legend" class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-base-content/70 mb-1.5">${legendHtml(true)}</div>
      <div id="rq-curve">${curveSvg(response.curve, t, lead, fmtAxis, response.currency)}</div>
      <div id="hover-readout" class="mono-num text-xs text-base-content/60 h-4 mt-1">${escapeHtml(t('chart.hoverHint'))}</div>
    </div>

    <div class="grid lg:grid-cols-2 gap-3 items-start">
      <div class="card card-border bg-base-100 shadow-sm p-4 overflow-x-auto">
        <div class="flex items-center justify-between gap-2 mb-2">
          <h3 class="text-sm font-extrabold">${escapeHtml(t('data.scores'))}</h3>
          <div class="join" role="group">
            <button type="button" id="rq-sort-score" class="btn btn-xs join-item btn-primary">${escapeHtml(t('data.scoresByScore'))}</button>
            <button type="button" id="rq-sort-basket" class="btn btn-xs join-item btn-outline">${escapeHtml(t('data.scoresByBasket'))}</button>
          </div>
        </div>
        <div class="rq-scroll5"><table class="table table-xs table-pin-rows w-full min-w-[34rem]">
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
        <div class="rq-scroll5"><table class="table table-xs table-pin-rows w-full min-w-[34rem]">
          <thead><tr><th>Name</th><th class="text-right">Final</th><th class="text-right">ROI</th><th class="text-right">CAGR</th><th class="text-right">MaxDD</th></tr></thead>
          <tbody>${benchRows}</tbody>
        </table></div>
      </div>
    </div>

    <div class="grid lg:grid-cols-2 gap-3 items-start">
      <div class="card card-border bg-base-100 shadow-sm p-4 overflow-x-auto">
        <h3 class="text-sm font-extrabold mb-2">${escapeHtml(t('data.yearly'))}</h3>
        <div class="rq-scroll5"><table class="table table-xs table-pin-rows w-full min-w-[34rem]">
          <thead><tr><th>Year</th><th class="text-right">Start</th><th class="text-right">End</th><th class="text-right">Return</th><th class="text-right">MaxDD</th></tr></thead>
          <tbody>${yearlyRows}</tbody>
        </table></div>
      </div>
      <div class="card card-border bg-base-100 shadow-sm p-4 overflow-x-auto">
        <h3 class="text-sm font-extrabold mb-2">${escapeHtml(t('data.monthly'))}</h3>
        ${monthlyHtml}
      </div>
    </div>
  `;

  const curveBox = container.querySelector('#rq-curve');
  const legendBox = container.querySelector('#rq-legend');
  const attachHover = (leadVisible) => {
    const svg = container.querySelector('#eq-svg');
    const hLine = container.querySelector('#hover-line');
    const hDot = container.querySelector('#hover-dot');
    const ro = container.querySelector('#hover-readout');
    if (!svg || !hLine || !hDot || !ro || !response.curve?.length) return;
    const W = 720;
    const PL = 58;
    const PR = 16;
    const PT = 14;
    const PB = 22;
    const H = 242;
    const allVals = response.curve.flatMap((p, i) => {
      const arr = [p.strategy, p.benchmark];
      if (showInvested) arr.push(p.invested);
      if (leadVisible && lead) arr.push(lead.values[i]);
      return arr;
    });
    const minV = Math.min(...allVals) * 0.96;
    const maxV = Math.max(...allVals) * 1.04;
    const span = Math.max(1e-6, maxV - minV);
    const sy = (v) => (H - PB) - ((v - minV) / span) * (H - PT - PB);
    svg.addEventListener('mousemove', (e) => {
      const rect = svg.getBoundingClientRect();
      const xNorm = ((e.clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (xNorm - PL) / (W - PL - PR)));
      const idx = Math.round(frac * (response.curve.length - 1));
      const pt = response.curve[idx];
      const cx = PL + (idx / (response.curve.length - 1)) * (W - PL - PR);
      const cy = sy(pt.strategy);
      hLine.setAttribute('x1', cx);
      hLine.setAttribute('x2', cx);
      hLine.setAttribute('visibility', 'visible');
      hDot.setAttribute('cx', cx);
      hDot.setAttribute('cy', cy);
      hDot.setAttribute('visibility', 'visible');
      ro.textContent = `${pt.label} · ${fmtMoney(pt.strategy, response.currency)} · ${fmtMoney(pt.benchmark, response.currency)}${showInvested ? ' · ' + fmtMoney(pt.invested, response.currency) : ''}${leadVisible && lead ? ' | #1 ' + lead.label + ': ' + fmtMoney(lead.values[idx], response.currency) : ''}`;
    });
    svg.addEventListener('mouseleave', () => {
      hLine.setAttribute('visibility', 'hidden');
      hDot.setAttribute('visibility', 'hidden');
      ro.textContent = t('chart.hoverHint');
    });
  };
  const drawCurve = (leadVisible) => {
    if (curveBox) curveBox.innerHTML = curveSvg(response.curve, t, leadVisible ? lead : null, fmtAxis, response.currency);
    if (legendBox) legendBox.innerHTML = legendHtml(leadVisible);
    attachHover(leadVisible);
  };
  container.querySelector('#rq-lead')?.addEventListener('change', (e) => drawCurve(e.target.checked));
  attachHover(true);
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
