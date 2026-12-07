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

function curveSvg(curve, t, leadOn, fmtAxis, nativeCurrency) {
  if (!curve?.length) return '';
  const W = 820;
  const H = 260;
  const padL = 8;
  const padR = 8;
  const padT = 14;
  const padB = 22;
  let min = Infinity;
  let max = -Infinity;
  for (const p of curve) {
    for (const v of [p.strategy, p.benchmark, p.invested]) {
      if (Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    min = 0;
    max = 1;
  }
  const span = (max - min) * 1.06 || 1;
  min -= (max - min) * 0.03;
  const x = (i) => padL + (curve.length === 1 ? (W - padL - padR) / 2 : (i * (W - padL - padR)) / (curve.length - 1));
  const y = (v) => padT + ((max - v) * (H - padT - padB)) / span;
  const line = (key) => curve.map((p, i) => `${x(i).toFixed(1)},${y(Number(p[key]) || 0).toFixed(1)}`).join(' ');
  const grid = [0, 1, 2, 3, 4]
    .map((g) => {
      const v = min + (span * g) / 4;
      const yy = y(v).toFixed(1);
      return `<line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" stroke="currentColor" stroke-opacity="0.12" stroke-width="1"/><text x="${padL + 2}" y="${Number(yy) - 3}" font-size="9" fill="currentColor" opacity="0.55">${fmtAxis ? escapeHtml(fmtAxis(v, nativeCurrency)) : (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0))}</text>`;
    })
    .join('');
  const first = escapeHtml(curve[0].label || '');
  const last = escapeHtml(curve[curve.length - 1].label || '');
  return `<svg class="eq-svg w-full ${leadOn ? 'lead-on' : ''}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img">
    ${grid}
    <polyline class="curve-invested" fill="none" style="stroke:color-mix(in srgb, var(--color-base-content) 40%, transparent)" stroke-width="1.5" stroke-dasharray="5 4" points="${line('invested')}" />
    <polyline class="curve-benchmark" fill="none" style="stroke:var(--color-warning)" stroke-width="2" stroke-dasharray="7 4" points="${line('benchmark')}" />
    <polyline class="curve-strategy" fill="none" style="stroke:var(--color-primary)" stroke-width="2.5" points="${line('strategy')}" />
    <text x="${padL}" y="${H - 6}" font-size="10" fill="currentColor" opacity="0.6">${first}</text>
    <text x="${W - padR}" y="${H - 6}" font-size="10" fill="currentColor" opacity="0.6" text-anchor="end">${last}</text>
  </svg>
  <div class="flex flex-wrap gap-3 text-[11px] text-base-content/70 mt-1">
    <span><span class="inline-block w-3 h-[3px] align-middle" style="background:var(--color-primary)"></span> ${escapeHtml(t('chart.strategy'))}</span>
    <span><span class="inline-block w-3 h-[3px] align-middle" style="background:var(--color-warning)"></span> ${escapeHtml(t('chart.benchmark'))}</span>
    <span><span class="inline-block w-3 h-[3px] align-middle" style="background:color-mix(in srgb, var(--color-base-content) 40%, transparent)"></span> ${escapeHtml(t('chart.invested'))}</span>
  </div>`;
}

export function renderResults(container, response, ctx) {
  const { t, decodeTokens, fmtMoney, fmtAxis, fmtOther, market, triggerMode, dataMode, runMs, periodLabel } = ctx;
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
    `<div class="card bg-base-100 border border-base-300 shadow-sm p-3">
       <div class="text-[11px] font-semibold text-base-content/60 truncate">${escapeHtml(label)}</div>
       <div class="kpi-val text-xl font-extrabold mt-0.5 ${cls} truncate">${escapeHtml(value)}</div>
       ${sub ? `<div class="mono-num text-[11px] text-base-content/50 truncate">= ${escapeHtml(sub)}</div>` : ''}
     </div>`;

  const targets = (response.targets || [])
    .map((tg) => {
      const label = tg.code === response.cash_fund ? `${tg.code} — ${cashLabel(tg.code)}` : tg.code;
      const note = decodeTokens(tg.note || '');
      return `<div class="flex flex-col gap-1">
        <div class="flex items-baseline justify-between gap-2 text-xs">
          <span class="font-bold truncate">${escapeHtml(label)}${note ? `<span class="font-normal text-base-content/60"> · ${escapeHtml(note)}</span>` : ''}</span>
          <span class="mono-num font-bold">${fmtPct(tg.pct)} · ${escapeHtml(fmtMoney(tg.amount, response.currency))}</span>
        </div>
        <div class="h-2.5 rounded-full bg-base-300 overflow-hidden"><div class="h-full bg-primary" style="width:${Math.max(0, Math.min(100, Number(tg.pct) || 0)).toFixed(2)}%"></div></div>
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
          <td class="font-bold">${escapeHtml(s.code)}${s.selected ? ' <span class="badge badge-xs badge-success">Top-${response.top_k}</span>' : ''}</td>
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
    .map((b) => `<tr><td class="font-semibold">${escapeHtml(decodeTokens(b.name))}<span class="block text-[11px] font-normal text-base-content/60">${escapeHtml(decodeTokens(b.note, feeOverrides))}</span></td><td class="mono-num text-right">${escapeHtml(fmtMoney(b.final_eq, response.currency))}</td><td class="mono-num text-right ${pctClass(b.roi_pct)}">${fmtPct(b.roi_pct)}</td><td class="mono-num text-right">${fmtPct(b.cagr_pct)}</td><td class="mono-num text-right text-error">${fmtPct(b.max_dd_pct)}</td></tr>`)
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
    : `<div class="rq-scroll5"><table class="table table-xs table-pin-rows w-full">
        <thead><tr><th class="text-left">${escapeHtml(t('monthly.month'))}</th><th class="text-left">${escapeHtml(t('monthly.transfer'))}</th><th class="text-left">${escapeHtml(t('monthly.holdings'))}</th><th class="text-right">${escapeHtml(t('monthly.ret'))}</th></tr></thead>
        <tbody>${monthlyRows.map((r) => {
          let transferHtml = `<span class="badge badge-xs badge-ghost">${escapeHtml(t('monthly.hold'))}</span>`;
          if (r.isFirst) {
            transferHtml = `<span class="inline-flex flex-wrap items-center gap-1"><span class="badge badge-xs badge-info badge-soft font-bold">${escapeHtml(t('monthly.start'))}</span><span>→</span>${fmtAssetBadges(r.inList, 'badge-success badge-soft font-bold')}</span>`;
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

  container.innerHTML = `
    <div class="card bg-base-100 border border-base-300 shadow-sm p-4 flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="text-base font-extrabold">${escapeHtml(decodeTokens(response.strategy_name))}</h2>
        <span class="badge badge-sm ${response.regime_bull ? 'badge-success' : 'badge-warning'} badge-soft font-bold">${escapeHtml(regimeText)}</span>
        <span class="badge badge-sm badge-neutral badge-soft font-bold">${escapeHtml(trigLabel)}</span>
        <span class="badge badge-sm badge-ghost font-bold">${escapeHtml(modeLabel)}</span>
        <span class="badge badge-sm badge-outline font-bold">${escapeHtml(t('data.manual'))}</span>
      </div>
      <div class="text-[11px] text-base-content/60">${escapeHtml(periodLabel || '')} · ${escapeHtml(response.start_date)} → ${escapeHtml(response.end_date)}</div>
      ${response.action_summary ? `<div class="text-xs font-semibold">${escapeHtml(decodeAction(response.action_summary))}</div>` : ''}
    </div>

    <div class="grid grid-cols-2 lg:grid-cols-4 gap-2">
      ${kpiCard(t('data.kpiFinal'), fmtMoney(response.final_equity, response.currency), '', fmtOther ? fmtOther(response.final_equity, response.currency) : '')}
      ${kpiCard(t('data.kpiRoi'), fmtPct(response.roi_pct), pctClass(response.roi_pct))}
      ${kpiCard(t('data.kpiCagr'), `${fmtPct(response.cagr_pct)}/yr`, pctClass(response.cagr_pct))}
      ${kpiCard(t('data.kpiMaxDd'), fmtPct(response.max_dd_pct), 'text-error')}
      ${kpiCard(t('data.kpiSwitches'), t('data.times', { n: response.switches }))}
      ${kpiCard(t('data.kpiFees'), fmtMoney(response.total_fees, response.currency))}
      ${kpiCard(t('data.kpiInvested'), fmtMoney(response.total_invested, response.currency))}
      ${kpiCard(t('data.kpiProfit'), fmtMoney(response.net_profit, response.currency), pctClass(response.net_profit))}
    </div>

    <div class="card bg-base-100 border border-base-300 shadow-sm p-4">
      <h3 class="text-sm font-extrabold mb-2">${escapeHtml(t('data.allocation'))} <span class="badge badge-xs badge-outline">${escapeHtml(cashLabel(response.cash_fund))}</span></h3>
      <div class="flex flex-col gap-2">${targets || `<p class="text-xs text-base-content/60">${escapeHtml(t('data.noData'))}</p>`}</div>
    </div>

    <div class="card bg-base-100 border border-base-300 shadow-sm p-4">
      <div class="flex items-center justify-between gap-2 mb-1">
        <h3 class="text-sm font-extrabold">${escapeHtml(t('chart.strategy'))} ${escapeHtml(response.currency)}</h3>
        <label class="flex items-center gap-1.5 text-xs font-semibold cursor-pointer">
          <input id="rq-lead" type="checkbox" class="toggle toggle-xs toggle-primary" />
          ${escapeHtml(t('chart.leadToggle'))}
        </label>
      </div>
      <div id="rq-curve">${curveSvg(response.curve, t, false, fmtAxis, response.currency)}</div>
    </div>

    <div class="card bg-base-100 border border-base-300 shadow-sm p-4 overflow-x-auto">
      <div class="flex items-center justify-between gap-2 mb-2">
        <h3 class="text-sm font-extrabold">${escapeHtml(t('data.scores'))}</h3>
        <div class="join" role="group">
          <button type="button" id="rq-sort-score" class="btn btn-xs join-item btn-primary">${escapeHtml(t('data.scoresByScore'))}</button>
          <button type="button" id="rq-sort-basket" class="btn btn-xs join-item btn-outline">${escapeHtml(t('data.scoresByBasket'))}</button>
        </div>
      </div>
      <div class="rq-scroll5"><table class="table table-xs table-pin-rows w-full">
        <thead><tr>
          <th>${escapeHtml(t('search.symbol'))}</th><th>Role</th><th class="text-right">Price</th>
          ${lookbacks.map((d) => `<th class="text-right">${d}d</th>`).join('')}
          <th class="text-right">Avg</th>
        </tr></thead>
        <tbody id="rq-scores-body">${scoresBody()}</tbody>
      </table></div>
    </div>

    <div class="grid lg:grid-cols-2 gap-2">
      <div class="card bg-base-100 border border-base-300 shadow-sm p-4 overflow-x-auto">
        <h3 class="text-sm font-extrabold mb-2">${escapeHtml(t('data.yearly'))}</h3>
        <div class="rq-scroll5"><table class="table table-xs table-pin-rows w-full">
          <thead><tr><th>Year</th><th class="text-right">Start</th><th class="text-right">End</th><th class="text-right">Return</th><th class="text-right">MaxDD</th></tr></thead>
          <tbody>${yearlyRows}</tbody>
        </table></div>
      </div>
      <div class="card bg-base-100 border border-base-300 shadow-sm p-4 overflow-x-auto">
        <h3 class="text-sm font-extrabold mb-2">${escapeHtml(t('data.benchmarks'))}</h3>
        <div class="rq-scroll5"><table class="table table-xs table-pin-rows w-full">
          <thead><tr><th>Name</th><th class="text-right">Final</th><th class="text-right">ROI</th><th class="text-right">CAGR</th><th class="text-right">MaxDD</th></tr></thead>
          <tbody>${benchRows}</tbody>
        </table></div>
      </div>
    </div>

    <div class="card bg-base-100 border border-base-300 shadow-sm p-4 overflow-x-auto">
      <h3 class="text-sm font-extrabold mb-1">${escapeHtml(t('data.monthly'))}</h3>
      ${monthlyHtml}
    </div>
  `;

  const curveBox = container.querySelector('#rq-curve');
  container.querySelector('#rq-lead')?.addEventListener('change', (e) => {
    if (curveBox) curveBox.innerHTML = curveSvg(response.curve, t, e.target.checked, fmtAxis, response.currency);
  });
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
