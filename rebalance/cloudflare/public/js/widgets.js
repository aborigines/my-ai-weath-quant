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
import { buildShareUrl, applyShareLink } from './share.js';
import { loadHoldings, saveHoldings, resolvePrice, computeTickets, ticketsHtml, ticketsText, holdingsInputsHtml } from './tickets.js';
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
let holdTimer = null;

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

function ticketRows(ctx) {
  const response = deps.getResponse();
  const market = deps.getMarket();
  if (!response || !market) return [];
  const holdings = loadHoldings(market.id);
  const codes = [...new Set([...(response.targets || []).map((x) => x.code), ...Object.keys(holdings)])];
  return computeTickets({
    response,
    market,
    settings: deps.getSettings(),
    holdings,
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
  const holdings = loadHoldings(market.id);
  return `
  <div class="card card-border bg-base-100 shadow-sm p-4">
    <div class="grid lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] gap-4 items-start">
      ${holdingsInputsHtml(market, holdings, ctx)}
      <div id="rq-tickets-table" class="min-w-0">${ticketsHtml(ticketRows(ctx), ctx)}</div>
    </div>
  </div>`;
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
  if (active && extrasHost.contains(active) && active.matches('input')) return; // typing
  const ctx = baseCtx();
  const wasSweepOpen = document.getElementById('rq-sweep-modal')?.open === true;
  extrasHost.innerHTML = [
    shareExportCard(ctx),
    ticketsCard(ctx, market, response),
    riskCard(ctx, response, market),
    scenariosCard(ctx, market),
    sweepModal(ctx)
  ].join('');
  paintDrawdown(ctx, response, market);
  if (compareOpen) paintScenarioOverlay();
  if (wasSweepOpen) {
    document.getElementById('rq-sweep-modal')?.showModal();
    paintSweepHeatmap();
  }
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
      if (await copyText(buildShareUrl(market.id, settings))) flashButton(btn, ctx.t('share.copied'));
    } else if (btn.id === 'rq-copy-summary') {
      if (await copyText(buildSummaryText(response, market, ctx))) flashButton(btn, ctx.t('share.copied'));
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
    } else if (btn.dataset.ticketCopy) {
      if (await copyText(ticketsText(ticketRows(ctx), ctx))) flashButton(btn, ctx.t('share.copied'));
    }
  });

  extrasHost.addEventListener('input', (e) => {
    if (!e.target.closest('[data-ticket-holdings]')) return;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      const market = deps.getMarket();
      const response = deps.getResponse();
      if (!market || !response) return;
      const map = {};
      extrasHost.querySelectorAll('[data-ticket-holdings]').forEach((inp) => {
        const code = inp.dataset.holdCode;
        const v = Number(inp.value);
        if (code && Number.isFinite(v) && v > 0) map[code] = v;
      });
      saveHoldings(market.id, map);
      if (typeof deps.refreshHoldings === 'function') deps.refreshHoldings();
      const box = document.getElementById('rq-tickets-table');
      if (box) box.innerHTML = ticketsHtml(ticketRows(baseCtx()), baseCtx());
    }, 300);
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
