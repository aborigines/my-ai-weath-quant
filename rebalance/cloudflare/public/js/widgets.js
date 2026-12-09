// Wealth Rebalance - Phase 95 feature-pack integration host (orchestrator-owned).
// Renders share/export, tickets, risk, alerts banner, sweep modal, and scenarios
// into stable hosts OUTSIDE the charts.js re-rendered container. Delegated
// listeners attach once; module renderers are pure HTML/ECharts-option builders.
// No inline onclick, no hardcoded colors, every label via t(key).

import { computeRisk, drawdownOption, riskKpiHtml } from './risk.js';
import {
  buildTimelineCsv, buildYearlyCsv, buildSwitchesCsv, buildSummaryText,
  downloadCsv, copyText
} from './export.js';
import { applyShareLink } from './share.js';
import { resolvePrice, computeTargets, targetsHtml, targetsText } from './tickets.js';
import { recordSignal, checkSignal, dismissSignal, bannerHtml, checkServerSignal, dismissServerSignal, serverBannerHtml } from './alerts.js';
import { runSweep, sweepGrid, heatmapOption } from './sweep.js';
import { listScenarios, addScenario, removeScenario, scenariosHtml, overlayOption } from './scenarios.js';

let deps = null;               // injected by main.js via init()
let wired = false;             // delegated listeners installed once
let alertsHost = null;
let extrasHost = null;
const bannerCache = new Map(); // marketId -> banner HTML for this page load
let serverSignals = null;      // Phase 96C: markets map from GET api/signal (null = unavailable)
let serverFetchDone = false;   // one best-effort fetch per page load
let sweepState = null;         // { cells, aborted, grid, running, controller }
let sweepMetric = 'cagr_pct';
let compareOpen = false;
let dcaFocus = null;           // { ym, field } to restore after a forced re-render
let extrasDirty = false;       // a DCA edit must repaint even while a field is focused

const esc = (s) => deps.escapeHtml(s);

function baseCtx() {
  const response = deps.getResponse();
  return {
    t: deps.t,
    decodeTokens: deps.decodeTokens,
    localeTag: deps.localeTag,
    escapeHtml: deps.escapeHtml,
    fmtMoney: deps.fmtMoney,
    fmtAxis: deps.fmtAxis,
    token: deps.token,
    getPriceSeries: deps.getPriceSeries,
    marketCurrency: response?.currency || deps.activeMarket()?.currency || 'USD',
    triggerMode: deps.triggerMode(),
    displayCurrency: deps.displayCurrency()
  };
}

// Re-decodes eng.*.actionItem amounts from the current `targets`, so alert
// banner text shows display-currency amounts instead of raw engine numbers
// (e.g. "35000.00").
function actionDecoder() {
  const response = deps.getResponse();
  const byCode = new Map((response?.targets || []).map((x) => [x.code, x.amount]));
  return (text, overrides = {}) => {
    const pre = String(text ?? '').replace(/\[\[@@(eng\.(?:daily|crypto)\.actionItem)\|([^\]]*)\]\]/g, (_m, key, raw) => {
      const params = {};
      for (const pair of raw.split(/[|,]/)) {
        const eq = pair.indexOf('=');
        if (eq > 0) params[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
      const amt = byCode.get(params.code);
      if (amt != null) params.amt = deps.fmtMoney(amt, response.currency);
      return deps.t(key, params);
    });
    return deps.decodeTokens(pre, overrides);
  };
}

function targetRows() {
  const response = deps.getResponse();
  const market = deps.getMarket();
  if (!response || !market) return [];
  const codes = (response.targets || []).map((x) => x && x.code).filter(Boolean);
  return computeTargets({
    response,
    market,
    priceMap: Object.fromEntries(
      codes.map((c) => [c, resolvePrice(c, response, market)]).filter(([, p]) => Number.isFinite(p))
    )
  });
}

// --- card builders ----------------------------------------------------------

function shareExportCard(ctx) {
  return `
  <div class="card card-border bg-base-100 shadow-sm p-4 flex flex-col gap-2">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="text-sm font-extrabold">${esc(ctx.t('extras.title'))}</h3>
      <div class="flex flex-wrap items-center gap-1.5">
        <button type="button" id="rq-share-copy" class="btn btn-sm btn-outline">${esc(ctx.t('share.copyLink'))}</button>
        <button type="button" id="rq-copy-summary" class="btn btn-sm btn-outline">${esc(ctx.t('extras.copySummary'))}</button>
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-1.5">
      <button type="button" id="rq-csv-timeline" class="btn btn-sm btn-soft">${esc(ctx.t('extras.csvTimeline'))}</button>
      <button type="button" id="rq-csv-yearly" class="btn btn-sm btn-soft">${esc(ctx.t('extras.csvYearly'))}</button>
      <button type="button" id="rq-csv-switches" class="btn btn-sm btn-soft">${esc(ctx.t('extras.csvSwitches'))}</button>
      <button type="button" id="rq-sweep-open" class="btn btn-sm btn-primary">${esc(ctx.t('sweep.title'))}</button>
    </div>
  </div>`;
}

function ticketsCard(ctx, market, response) {
  if (!response || !market || !response.targets?.length) return '';
  return `
  <div class="card card-border bg-base-100 shadow-sm p-4">
    ${targetsHtml(targetRows(), ctx)}
  </div>`;
}

// --- DCA plan card (Phase 100.3) ---------------------------------------------

const DCA_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DCA_TRASH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-3.5 shrink-0" aria-hidden="true"><path d="M5 7h14m-9 3v8m4-8v8M10 3h4a1 1 0 0 1 1 1v3H9V4a1 1 0 0 1 1-1Z"/></svg>';
const DCA_INFO_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-3.5 shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>';

function dcaModeOf(settings) {
  const mode = settings && settings.dca_mode;
  return mode === 'custom' || mode === 'base_plus' ? mode : 'equal';
}

// Normalised plan: [[ym, amount], ...] in the DISPLAY currency.
function dcaPlanOf(settings) {
  const raw = settings && Array.isArray(settings.dca_plan) ? settings.dca_plan : [];
  return raw.filter((entry) => Array.isArray(entry)
    && DCA_YM_RE.test(String(entry[0] || ''))
    && Number.isFinite(Number(entry[1])));
}

function dcaYmNow() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function dcaShiftYm(ym, months) {
  const base = DCA_YM_RE.test(String(ym || '')) ? ym : dcaYmNow();
  const [year, month] = base.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function dcaMonthRange(startYm, endYm, cap = 120) {
  let ym = DCA_YM_RE.test(String(startYm || '')) ? startYm : dcaYmNow();
  const end = DCA_YM_RE.test(String(endYm || '')) ? endYm : dcaShiftYm(ym, cap - 1);
  const out = [];
  while (ym <= end && out.length < cap) {
    out.push(ym);
    ym = dcaShiftYm(ym, 1);
  }
  return out;
}

function dcaPlanCard(ctx, market, settings) {
  const mode = dcaModeOf(settings);
  const plan = dcaPlanOf(settings);
  const disp = deps.displayCurrency();
  const money = (v) => deps.fmtMoney(Number(v) || 0, disp);
  const total = plan.reduce((sum, entry) => sum + (Number(entry[1]) || 0), 0);
  const base = Number(settings && settings.monthly_dca) || 0;
  const modeBtn = (value, key) => `<button type="button" data-dca-mode="${value}" class="btn btn-sm join-item flex-1 ${mode === value ? 'btn-primary' : 'btn-outline'}">${esc(ctx.t(key))}</button>`;
  const row = (entry) => {
    const ym = String(entry[0]);
    return `
      <tr data-dca-row data-plan-ym="${esc(ym)}">
        <td class="p-1"><input type="month" class="input input-sm w-full min-w-0" data-dca-field="ym" value="${esc(ym)}" aria-label="${esc(ctx.t('dca.month'))}" /></td>
        <td class="p-1"><input type="number" min="0" step="any" inputmode="decimal" class="input input-sm w-full min-w-0 text-right mono-num" data-dca-field="amount" value="${esc(String(entry[1]))}" aria-label="${esc(ctx.t('dca.amount'))}" /></td>
        <td class="p-1 text-right"><button type="button" data-dca-del="${esc(ym)}" class="btn btn-sm btn-ghost btn-circle p-0" aria-label="${esc(ctx.t('dca.remove'))}">${DCA_TRASH_ICON}</button></td>
      </tr>`;
  };
  const planBody = plan.length
    ? `<div class="rq-scroll5"><table class="table table-xs text-xs table-pin-rows w-full">
         <thead><tr><th>${esc(ctx.t('dca.month'))}</th><th class="text-right">${esc(ctx.t('dca.amount'))}</th><th></th></tr></thead>
         <tbody>${plan.map(row).join('')}</tbody>
       </table></div>`
    : `<p class="text-xs text-base-content/60">${esc(ctx.t('dca.empty'))}</p>`;
  return `
  <div class="card card-border bg-base-100 shadow-sm p-4 flex flex-col gap-2" id="rq-dca-card">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1 min-w-0">
        <h3 class="text-sm font-extrabold truncate">${esc(ctx.t('dca.title'))}</h3>
        <button type="button" data-dca-info class="btn btn-circle btn-ghost p-0 w-5 h-5 min-h-5 shrink-0 text-base-content" aria-label="${esc(ctx.t('ctrl.infoAria'))}">${DCA_INFO_ICON}</button>
      </div>
      <span class="badge badge-sm badge-ghost mono-num shrink-0">${esc(money(base))}</span>
    </div>
    <div class="join w-full" role="group">${modeBtn('equal', 'dca.modeEqual')}${modeBtn('custom', 'dca.modeCustom')}${modeBtn('base_plus', 'dca.modePlus')}</div>
    ${mode === 'equal'
      ? `<p class="text-xs text-base-content/70">${esc(ctx.t('dca.equalNote'))}</p>`
      : `${planBody}
    <div class="flex flex-wrap items-center gap-1.5">
      <button type="button" data-dca-add class="btn btn-sm btn-outline">+ ${esc(ctx.t('dca.add'))}</button>
      <button type="button" data-dca-gen class="btn btn-sm btn-soft">${esc(ctx.t('dca.generate'))}</button>
    </div>
    <p class="text-xs text-base-content/70 mono-num">${esc(ctx.t('dca.total', { n: plan.length, amount: money(total) }))}</p>`}
    <dialog id="rq-dca-info" class="modal">
      <div class="modal-box max-w-md">
        <h3 class="font-bold text-base mb-2">${esc(ctx.t('dca.title'))}</h3>
        <p class="text-xs text-base-content/80 mb-2">${esc(ctx.t('dca.infoIntro'))}</p>
        <ul class="list-disc pl-5 flex flex-col gap-1 text-xs text-base-content/80">
          <li>${esc(ctx.t('dca.infoBase'))}</li>
          <li>${esc(ctx.t('dca.infoCustom'))}</li>
          <li>${esc(ctx.t('dca.infoPlus'))}</li>
          <li>${esc(ctx.t('dca.infoAnchor'))}</li>
        </ul>
        <div class="modal-action"><form method="dialog"><button class="btn btn-sm">${esc(ctx.t('dca.close'))}</button></form></div>
      </div>
      <form method="dialog" class="modal-backdrop"><button aria-label="${esc(ctx.t('dca.close'))}">${esc(ctx.t('dca.close'))}</button></form>
    </dialog>
  </div>`;
}

function dcaSummaryLine(ctx, settings) {
  if (dcaModeOf(settings) === 'equal') return null;
  const plan = dcaPlanOf(settings);
  if (!plan.length) return null;
  const total = plan.reduce((sum, entry) => sum + (Number(entry[1]) || 0), 0);
  return `${ctx.t('dca.title')}: ${ctx.t('dca.total', { n: plan.length, amount: deps.fmtMoney(total, deps.displayCurrency()) })}`;
}

function riskCard(ctx, response, market) {
  if (!response?.curve || response.curve.length < 2) return '';
  return `
  <div class="card card-border bg-base-100 shadow-sm p-4">
    <div class="flex items-center justify-between gap-2 mb-1">
      <h3 class="text-sm font-extrabold">${esc(ctx.t('risk.chartTitle'))} <span class="badge badge-sm badge-ghost mono-num ml-1">${esc(response.currency)}</span></h3>
    </div>
    <div id="rq-drawdown" class="w-full h-[180px]"></div>
    <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 mt-2">
      ${riskKpiHtml(computeRisk(response, market), ctx)}
    </div>
  </div>`;
}

function scenariosCard(ctx, market) {
  if (!market) return '';
  const list = listScenarios(market.id);
  return `
  <div class="card card-border bg-base-100 shadow-sm p-4 flex flex-col gap-2">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="text-sm font-extrabold">${esc(ctx.t('scenarios.title'))}</h3>
      <button type="button" id="rq-sc-compare" class="btn btn-sm ${compareOpen ? 'btn-primary' : 'btn-outline'}">${esc(ctx.t('scenarios.compare'))}</button>
    </div>
    <div class="flex flex-wrap items-center gap-1.5">
      <label class="input input-sm w-44">
        <input id="rq-sc-name" type="text" maxlength="80" class="grow" placeholder="${esc(ctx.t('scenarios.name'))}" />
      </label>
      <button type="button" id="rq-sc-save" class="btn btn-sm btn-primary">${esc(ctx.t('scenarios.save'))}</button>
    </div>
    ${list.length === 0
      ? `<p class="text-xs text-base-content/60">${esc(ctx.t('scenarios.empty'))}</p>`
      : scenariosHtml(list, ctx)}
    ${compareOpen ? '<div id="rq-sc-overlay" class="w-full h-[260px] mt-1"></div>' : ''}
  </div>`;
}

function sweepModal(ctx) {
  return `
  <dialog id="rq-sweep-modal" class="modal">
    <div class="modal-box max-w-3xl">
      <h3 class="font-bold text-base mb-2">${esc(ctx.t('sweep.title'))}</h3>
      <p class="text-xs text-base-content/70 mb-3">${esc(ctx.t('sweep.info'))}</p>
      <div class="flex flex-wrap items-center gap-1.5 mb-2">
        <button type="button" id="rq-sweep-run" class="btn btn-sm btn-primary">${esc(ctx.t('sweep.run'))}</button>
        <button type="button" id="rq-sweep-abort" class="btn btn-sm btn-outline">${esc(ctx.t('sweep.abort'))}</button>
        <div class="join" role="group">
          <button type="button" id="rq-sweep-metric-cagr" class="btn btn-sm join-item ${sweepMetric === 'cagr_pct' ? 'btn-primary' : 'btn-outline'}">${esc(ctx.t('sweep.metricCagr'))}</button>
          <button type="button" id="rq-sweep-metric-maxdd" class="btn btn-sm join-item ${sweepMetric === 'max_dd_pct' ? 'btn-primary' : 'btn-outline'}">${esc(ctx.t('sweep.metricMaxdd'))}</button>
        </div>
        <span id="rq-sweep-progress" class="mono-num text-xs text-base-content/70"></span>
      </div>
      <div id="rq-sweep-chart" class="w-full h-[320px]"></div>
      <div class="modal-action">
        <form method="dialog"><button class="btn btn-sm">OK</button></form>
      </div>
    </div>
    <form method="dialog" class="modal-backdrop"><button aria-label="close">close</button></form>
  </dialog>`;
}

// --- chart painters (module-owned containers) --------------------------------

function mountChart(el, option) {
  if (!el || typeof window.echarts === 'undefined') return null;
  let chart = window.echarts.getInstanceByDom(el);
  if (!chart) chart = window.echarts.init(el);
  chart.setOption(option, { notMerge: true });
  chart.resize();
  if (el._rqRo) el._rqRo.disconnect();
  el._rqRo = new ResizeObserver(() => chart.resize());
  el._rqRo.observe(el);
  return chart;
}

function paintDrawdown(ctx, response, market) {
  mountChart(document.getElementById('rq-drawdown'), drawdownOption(computeRisk(response, market), ctx));
}

function paintSweepHeatmap() {
  if (!sweepState?.cells?.length || !sweepState.grid) return;
  const { xs, ys } = sweepState.grid;
  mountChart(document.getElementById('rq-sweep-chart'), heatmapOption(sweepState.cells, xs, ys, sweepMetric, baseCtx()));
}

function paintScenarioOverlay() {
  const el = document.getElementById('rq-sc-overlay');
  const data = deps.getLastRun();
  if (!el || !data) return;
  const curves = [{ name: deps.t('chart.strategy'), points: data.response.curve || [] }];
  for (const sc of listScenarios(data.market.id)) {
    if (!sc.query || typeof sc.query !== 'object') continue;
    try {
      const res = data.isCrypto
        ? data.engine.runCrypto(data.csv, data.market, sc.query)
        : data.engine.runDaily(data.csv, data.market, sc.query);
      if (res?.curve?.length >= 2) curves.push({ name: sc.name, points: res.curve });
    } catch (_) { /* stale scenario query: skip its curve */ }
  }
  mountChart(el, overlayOption(curves, baseCtx()));
}

// --- sweep lifecycle ---------------------------------------------------------

async function startSweep(ctx) {
  const data = deps.getLastRun();
  if (!data || sweepState?.running) return;
  const mode = deps.getSettings().trigger_mode === 'calendar' ? 'calendar' : 'signal';
  const basketSize = (deps.getSettings().assets || []).length || 1;
  // Widen top_k cap so the grid sweeps 1..min(basket,5), not just the current K.
  const baseQuery = { ...data.query, top_k: basketSize };
  const grid = sweepGrid(baseQuery, mode, basketSize);
  const controller = { aborted: false };
  sweepState = { running: true, controller, cells: [], grid };
  setSweepProgress(ctx.t('sweep.running'));
  const res = await runSweep({
    engine: data.engine, isCrypto: data.isCrypto, csv: data.csv, market: data.market,
    baseQuery, mode, signal: controller,
    onProgress: (done, total) => setSweepProgress(`${done}/${total}`)
  });
  sweepState = { running: false, controller: null, cells: res.cells, aborted: res.aborted, grid };
  setSweepProgress(res.aborted ? ctx.t('sweep.aborted') : '');
  paintSweepHeatmap();
}

function setSweepProgress(text) {
  const p = document.getElementById('rq-sweep-progress');
  if (p) p.textContent = text || '';
}

function flashButton(btn, text) {
  if (!btn) return;
  const prev = btn.textContent;
  btn.textContent = text;
  btn.classList.add('btn-success', 'text-success-content');
  setTimeout(() => {
    btn.classList.remove('btn-success', 'text-success-content');
    // Restore the original label unless the host re-rendered meanwhile.
    if (prev && btn.textContent === text) btn.textContent = prev;
  }, 1200);
}

// --- render ------------------------------------------------------------------

// Phase 96C: one best-effort same-origin fetch per page load. Relative URL so
// both '/' and sub-paths work. Any failure/timeout/404 leaves serverSignals
// null and the Phase 95 local baseline banner path runs unchanged.
function fetchServerSignals() {
  if (serverFetchDone) return;
  serverFetchDone = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  fetch('api/signal', { cache: 'no-store', signal: controller.signal })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const markets = data?.markets;
      if (markets && typeof markets === 'object') {
        serverSignals = markets;
        renderAlerts();
      }
    })
    .catch(() => { /* offline / 404 / timeout: silent local fallback */ })
    .finally(() => clearTimeout(timer));
}

function renderAlerts() {
  if (!alertsHost || !deps) return;
  const response = deps.getResponse();
  const market = deps.getMarket();
  if (!response || !market) { alertsHost.innerHTML = ''; return; }
  // Server snapshot takes precedence when it reports an unseen change;
  // dismissing it stores the seen ts, after which the local path applies.
  const serverDiff = checkServerSignal(market.id, serverSignals?.[market.id]);
  if (serverDiff) {
    alertsHost.innerHTML = serverBannerHtml(serverDiff, baseCtx());
    return;
  }
  if (!bannerCache.has(market.id)) {
    const ctx = { ...baseCtx(), decodeTokens: actionDecoder() };
    bannerCache.set(market.id, bannerHtml(checkSignal(market.id, response), ctx) || '');
  }
  alertsHost.innerHTML = bannerCache.get(market.id);
}

function renderExtras() {
  if (!extrasHost || !deps) return;
  const response = deps.getResponse();
  const market = deps.getMarket();
  if (!response || !market) { extrasHost.innerHTML = ''; return; }
  if (sweepState?.running) return;                       // never disturb a running sweep
  const active = document.activeElement;
  if (!extrasDirty && active && extrasHost.contains(active) && active.matches('input')) return; // typing
  const ctx = baseCtx();
  const settings = deps.getSettings();
  const wasSweepOpen = document.getElementById('rq-sweep-modal')?.open === true;
  const targets = ticketsCard(ctx, market, response);
  const dcaCard = dcaPlanCard(ctx, market, settings);
  // Phase 100.3: the DCA plan control takes the left column the removed
  // holdings-units block used to occupy; the target card keeps the right one.
  const decisionRow = targets
    ? `<div class="grid gap-4 items-start lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">${dcaCard}${targets}</div>`
    : dcaCard;
  extrasHost.innerHTML = [
    shareExportCard(ctx),
    decisionRow,
    riskCard(ctx, response, market),
    scenariosCard(ctx, market),
    sweepModal(ctx)
  ].join('');
  // A DCA edit re-runs the engine and rebuilds this host, so the focused field
  // is restored by month + column instead of losing the caret.
  if (dcaFocus) {
    const field = extrasHost.querySelector(`[data-dca-row][data-plan-ym="${CSS.escape(dcaFocus.ym)}"] [data-dca-field="${dcaFocus.field}"]`);
    if (field) {
      field.focus();
      const end = String(field.value || '').length;
      try { field.setSelectionRange?.(end, end); } catch (_) { /* number inputs */ }
    }
    dcaFocus = null;
  }
  extrasDirty = false;
  paintDrawdown(ctx, response, market);
  if (compareOpen) paintScenarioOverlay();
  if (wasSweepOpen) {
    document.getElementById('rq-sweep-modal')?.showModal();
    paintSweepHeatmap();
  }
}

function applyDcaPatch(patch) {
  if (!deps) return;
  const market = deps.getMarket();
  const settings = deps.getSettings();
  if (!market || !settings) return;
  // onApplySettings sanitises (dca_mode enum, YM regex, dedupe, sort, cap),
  // persists and re-runs the engine.
  extrasDirty = true;
  deps.onApplySettings(market.id, { ...settings, ...patch });
}

// --- one-time delegated wiring ------------------------------------------------

function wireOnce() {
  if (wired) return;
  wired = true;

  extrasHost.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn || !deps) return;
    const ctx = baseCtx();
    const response = deps.getResponse();
    const market = deps.getMarket();
    const settings = deps.getSettings();
    if (!response || !market) return;

    if (btn.id === 'rq-share-copy') {
      if (await copyText(location.href)) flashButton(btn, ctx.t('share.copied'));
    } else if (btn.id === 'rq-copy-summary') {
      if (await copyText(buildSummaryText(response, market, ctx, [dcaSummaryLine(ctx, settings)].filter(Boolean)))) flashButton(btn, ctx.t('share.copied'));
    } else if (btn.id === 'rq-csv-timeline') {
      downloadCsv(`rq-${market.id}-timeline.csv`, buildTimelineCsv(response, ctx));
    } else if (btn.id === 'rq-csv-yearly') {
      downloadCsv(`rq-${market.id}-yearly.csv`, buildYearlyCsv(response));
    } else if (btn.id === 'rq-csv-switches') {
      downloadCsv(`rq-${market.id}-switches.csv`, buildSwitchesCsv(response));
    } else if (btn.id === 'rq-sweep-open') {
      document.getElementById('rq-sweep-modal')?.showModal();
      paintSweepHeatmap();
    } else if (btn.id === 'rq-sweep-run') {
      startSweep(ctx);
    } else if (btn.id === 'rq-sweep-abort') {
      if (sweepState?.controller) sweepState.controller.aborted = true;
    } else if (btn.id === 'rq-sweep-metric-cagr') {
      sweepMetric = 'cagr_pct';
      renderExtras();
    } else if (btn.id === 'rq-sweep-metric-maxdd') {
      sweepMetric = 'max_dd_pct';
      renderExtras();
    } else if (btn.id === 'rq-sc-save') {
      const input = document.getElementById('rq-sc-name');
      const name = String(input?.value || '').trim() || new Date().toLocaleString(ctx.localeTag());
      const data = deps.getLastRun();
      addScenario(market.id, {
        name,
        settings,
        kpis: { cagr_pct: response.cagr_pct, max_dd_pct: response.max_dd_pct },
        query: data?.query ? { ...data.query } : null
      });
      renderExtras();
    } else if (btn.id === 'rq-sc-compare') {
      compareOpen = !compareOpen;
      renderExtras();
    } else if (btn.dataset.scenarioLoad) {
      const sc = listScenarios(market.id).find((x) => x.id === btn.dataset.scenarioLoad);
      if (sc?.settings) deps.onApplySettings(market.id, sc.settings);
    } else if (btn.dataset.scenarioDel) {
      removeScenario(market.id, btn.dataset.scenarioDel);
      renderExtras();
    } else if (btn.dataset.dcaMode) {
      applyDcaPatch({ dca_mode: btn.dataset.dcaMode });
    } else if (btn.hasAttribute('data-dca-add')) {
      const plan = dcaPlanOf(settings);
      const lastYm = plan.length ? plan[plan.length - 1][0] : (settings.start_ym || '');
      applyDcaPatch({ dca_plan: [...plan, [dcaShiftYm(lastYm, 1), Number(settings.monthly_dca) || 0]] });
    } else if (btn.hasAttribute('data-dca-gen')) {
      const existing = new Map(dcaPlanOf(settings));
      const from = settings.start_ym || String(response.start_date || '').slice(0, 7);
      const to = settings.end_ym || String(response.end_date || '').slice(0, 7);
      const filled = dcaMonthRange(from, to)
        .map((ym) => [ym, existing.has(ym) ? existing.get(ym) : (Number(settings.monthly_dca) || 0)]);
      applyDcaPatch({ dca_plan: filled });
    } else if (btn.dataset.dcaDel) {
      applyDcaPatch({
        dca_plan: dcaPlanOf(settings).filter((entry) => String(entry[0]) !== btn.dataset.dcaDel)
      });
    } else if (btn.hasAttribute('data-dca-info')) {
      document.getElementById('rq-dca-info')?.showModal();
    } else if (btn.dataset.ticketCopy) {
      if (await copyText(targetsText(targetRows(), ctx))) flashButton(btn, ctx.t('share.copied'));
    }
  });

  // DCA plan edits re-run the engine, so they apply on `change` (blur / Enter)
  // rather than every keystroke, and the focused field is restored after the
  // forced re-render (see dcaFocus in renderExtras).
  extrasHost.addEventListener('change', (e) => {
    const field = e.target.closest && e.target.closest('[data-dca-field]');
    if (!field || !deps) return;
    const row = field.closest('[data-dca-row]');
    const market = deps.getMarket();
    const settings = deps.getSettings();
    if (!row || !market || !settings) return;
    const oldYm = row.dataset.planYm || '';
    const plan = dcaPlanOf(settings);
    if (!plan.some((entry) => String(entry[0]) === oldYm)) return;
    let nextYm = oldYm;
    if (field.dataset.dcaField === 'ym') {
      nextYm = String(field.value || '');
      if (!DCA_YM_RE.test(nextYm)) { renderExtras(); return; }
    }
    const amount = field.dataset.dcaField === 'amount' ? Math.max(0, Number(field.value) || 0) : null;
    const updated = plan.map((entry) => {
      if (String(entry[0]) !== oldYm) return entry;
      return [nextYm, amount == null ? (Number(entry[1]) || 0) : amount];
    });
    dcaFocus = { ym: nextYm, field: field.dataset.dcaField };
    field.blur();
    applyDcaPatch({ dca_plan: updated });
  });

  // A closed sweep modal drops the stale controller reference only; results
  // survive for reopen.
  document.addEventListener('close', (e) => {
    if (e.target?.id === 'rq-sweep-modal' && sweepState && !sweepState.running) {
      sweepState.controller = null;
    }
  }, true);

  // The signal banner lives in alertsHost (outside the extras tree), so its
  // dismiss button needs its own delegated listener. Server banners carry
  // data-alert-dismiss="server" + the snapshot ts; local banners keep Phase 95.
  alertsHost.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-alert-dismiss]');
    if (!btn) return;
    const market = deps.getMarket();
    if (market) {
      if (btn.dataset.alertDismiss === 'server') {
        dismissServerSignal(market.id, btn.dataset.srvTs || '');
      } else {
        dismissSignal(market.id);
        bannerCache.delete(market.id);
      }
    }
    alertsHost.innerHTML = '';
  });
}

// --- public API --------------------------------------------------------------

export function init(wiredDeps) {
  deps = wiredDeps;
}

// Called from bootstrap BEFORE the first render; consumes '#s=<base64url>'.
// Returns { ok, marketId } | null; main.js re-saves + re-renders when ok.
export function tryApplyShareLink(marketsById, sim, sanitize) {
  const result = applyShareLink(marketsById, sim, sanitize);
  if (result?.ok) {
    sim.activeMarket.rebalance = result.marketId;
    sim.markets[result.marketId] = result.settings;
  }
  return result;
}

export function render(opts = {}) {
  alertsHost = opts.alertsHost || alertsHost;
  extrasHost = opts.extrasHost || extrasHost;
  if (!extrasHost || !deps || !alertsHost) return;
  wireOnce();
  fetchServerSignals();
  renderAlerts();
  renderExtras();
}

export function onRunDone() {
  const response = deps?.getResponse();
  const market = deps?.getMarket();
  if (response && market) recordSignal(market.id, response);
}
