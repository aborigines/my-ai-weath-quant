// Wealth Rebalance - bootstrap, tabs, header controls, run pipeline, dev auto-reload.

import {
  THEMES, DEFAULT_FX, getCookie, setCookie, getTheme, applyTheme, getLang,
  getFx, getDisplayCurrency, getDataMode, loadSim, saveSim, depositsToQueryString, sanitizeSettings
} from './state.js';
import { loadLocales, loadLocale, t, decodeTokens, applyI18n, localeTag, getLang as uiLang } from './i18n.js';
import {
  ensureSqlDb, exportDailyCsv, exportCryptoCsv, listSymbols,
  searchBars, runReadonlySql, fetchLiveQuotes, appendLiveDaily, appendLiveCrypto, getPriceSeries
} from './db.js';
import { loadWasmFromUrl, getEngine } from '../wasm-bridge.js';
import { renderControls } from './controls.js';
import { renderResults } from './charts.js';
import { renderSearch } from './search.js';
import { encodeSetup, parseHash } from './share.js';
import { init as initWidgets, render as renderWidgets, onRunDone as widgetsRunDone, tryApplyShareLink } from './widgets.js';

let markets = [];
let marketsById = {};
let sim = null;
let currentTab = 'rebalance';
let lastResponse = null;
let lastMarketId = null;
let lastTriggerMode = 'signal';
let engineReady = false;
let searchRendered = false;
let lastRunData = null;
let runSeq = 0; // generation guard: a superseded async run must not overwrite newer state

const el = (id) => document.getElementById(id);
const controlsEl = () => el('controls-root');
const resultsEl = () => el('results-view');
const searchEl = () => el('search-view');

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fxRate() {
  const raw = parseFloat(el('nav-fx')?.value || '');
  return Number.isFinite(raw) && raw > 0 ? raw : getFx();
}

function displayCurrency() {
  const v = el('nav-currency')?.value;
  return v === 'THB' || v === 'USD' ? v : getDisplayCurrency();
}

// --- live URL sync (Phase 100.4) --------------------------------------------
// The address bar mirrors the active market's settings (`#s=base64url(JSON)`,
// including the display currency), so every state is shareable without a click.
// A change pushes one history entry (debounced + deduplicated); Back/Forward
// re-applies the link; the first load normalises with replaceState so Back still
// leaves the page instead of walking through the initial render.
let urlTimer = null;
let urlReady = false;
let urlSyncPaused = false;
let refreshDisplay = () => {};

function currentShareHash() {
  if (!sim) return '';
  const market = activeMarket();
  if (!market) return '';
  return encodeSetup(market.id, sim.markets[market.id] || {}, displayCurrency());
}

function pushUrlNow() {
  if (!urlReady || urlSyncPaused) return;
  const next = currentShareHash();
  if (!next || location.hash === next) return;
  try { history.pushState(null, '', next); } catch (_) { /* never break the UI */ }
}

function scheduleUrlSync() {
  if (!urlReady || urlSyncPaused) return;
  clearTimeout(urlTimer);
  urlTimer = setTimeout(pushUrlNow, 400);
}

// Persist + mirror into the URL. Used by every settings mutation so the hash can
// never drift from `rq_sim_v3`.
function persistSim() {
  if (!sim) return;
  saveSim(sim);
  scheduleUrlSync();
}

function dataMode() {
  return getCookie('rq2_mode') === 'online' ? 'online' : 'offline';
}

function convertAmount(value, nativeCurrency) {
  const v = Number(value) || 0;
  const disp = displayCurrency();
  if (!nativeCurrency || nativeCurrency === disp) return v;
  const fx = fxRate();
  if (nativeCurrency === 'USD' && disp === 'THB') return v * fx;
  if (nativeCurrency === 'THB' && disp === 'USD') return fx > 0 ? v / fx : v;
  return v;
}

function fmtMoneyIn(value, nativeCurrency, targetCurrency) {
  const v = Number(value) || 0;
  const fx = fxRate();
  let converted = v;
  if (nativeCurrency !== targetCurrency) {
    if (nativeCurrency === 'USD' && targetCurrency === 'THB') converted = v * fx;
    else if (nativeCurrency === 'THB' && targetCurrency === 'USD') converted = fx > 0 ? v / fx : v;
  }
  const num = new Intl.NumberFormat(localeTag(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(converted);
  return targetCurrency === 'THB' ? `฿${num}` : `$${num}`;
}

function fmtMoney(value, nativeCurrency) {
  return fmtMoneyIn(value, nativeCurrency, displayCurrency());
}

function fmtAxis(value, nativeCurrency) {
  const v = convertAmount(value, nativeCurrency);
  const disp = displayCurrency();
  const sym = disp === 'THB' ? '฿' : '$';
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sym}${(v / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sym}${(v / 1_000).toFixed(1)}k`;
  return `${sym}${v.toFixed(0)}`;
}

function fmtPrice(value, symbol) {
  const native = symbol === 'THB=X' ? 'THB' : 'USD';
  return fmtMoney(value, native);
}

function dailySymbolsFor(market) {
  const out = [];
  const push = (s) => {
    if (s && !out.includes(s)) out.push(s);
  };
  // Phase 97: the engine aligns its timeline on every core-alignment symbol, so
  // the export must include them even when no asset proxies them any more
  // (Talis funds now carry their own NAV series instead of IVV/QQQM/VT).
  for (const s of market.core_alignment_symbols || []) push(s);
  for (const a of market.assets || []) push(a.data_symbol);
  push(market.regime?.symbol);
  push(market.hurdle_symbol);
  push(market.fx_symbol);
  for (const c of market.cash_options || []) push(c.data_symbol);
  return out;
}

function cryptoSymbolsFor(market) {
  const out = [];
  const push = (s) => {
    if (s && !out.includes(s)) out.push(s);
  };
  for (const a of market.assets || []) push(a.data_symbol || a.id);
  push(market.regime?.symbol);
  return out;
}

// Capital/DCA are entered in the DISPLAY currency; convert to the
// market's native currency for the engine (USD display + THB market:
// x FX rate; THB display + USD market: / FX rate).
function toNativeAmount(amount, market) {
  const disp = displayCurrency();
  const native = market?.currency;
  const v = Number(amount) || 0;
  if (!native || disp === native) return v;
  const fx = fxRate();
  if (disp === 'USD' && native === 'THB') return v * fx;
  if (disp === 'THB' && native === 'USD') return fx > 0 ? v / fx : v;
  return v;
}

// Per-month DCA plan -> `YYYY-MM:amount` CSV (the shape the engine parses).
function dcaPlanToQueryString(plan) {
  if (!Array.isArray(plan)) return '';
  return plan
    .filter((entry) => Array.isArray(entry) && entry.length === 2)
    .map(([ym, amount]) => [String(ym || ''), Number(amount)])
    .filter(([ym, amount]) => /^\d{4}-(0[1-9]|1[0-2])$/.test(ym) && Number.isFinite(amount) && amount >= 0)
    .map(([ym, amount]) => `${ym}:${amount}`)
    .join(',');
}

function buildQuery(market, settings) {
  const q = {
    capital: toNativeAmount(settings.capital, market),
    top_k: settings.top_k,
    rebal_days: settings.rebal_days,
    trigger_mode: settings.trigger_mode,
    signal_buffer_pct: settings.signal_buffer_pct,
    cash_fund: settings.cash_fund || undefined,
    buy_fee: settings.buy_fee,
    sell_fee: settings.sell_fee,
    mgmt_fee_yr: settings.mgmt_fee_yr,
    monthly_dca: toNativeAmount(settings.monthly_dca || 0, market),
    assets: (settings.assets || []).join(',')
  };
  if (settings.start_ym) q.start_ym = settings.start_ym;
  if (settings.end_ym) q.end_ym = settings.end_ym;
  // DCA modes (Phase 100.3): `custom` overrides single months through
  // `dca_plan`; `base_plus` keeps the flat monthly amount and sends the plan as
  // additive `deposits`; `equal` sends neither. Plan amounts are stored in the
  // display currency and converted to the market currency here.
  const dcaMode = settings.dca_mode === 'custom' || settings.dca_mode === 'base_plus'
    ? settings.dca_mode : 'equal';
  const plan = (Array.isArray(settings.dca_plan) ? settings.dca_plan : [])
    .map(([ym, amount]) => [ym, toNativeAmount(amount, market)]);
  if (dcaMode === 'custom') {
    const csv = dcaPlanToQueryString(plan);
    if (csv) q.dca_plan = csv;
  }
  const extraDeposits = dcaMode === 'base_plus'
    ? depositsToQueryString(plan.map(([ym, amount]) => ({ ym, amount })))
    : '';
  const mergedDeposits = [depositsToQueryString(settings.deposits), extraDeposits].filter(Boolean).join(',');
  if (mergedDeposits) q.deposits = mergedDeposits;
  return q;
}

function activeMarket() {
  const id = sim?.activeMarket?.rebalance;
  return marketsById[id] || markets[0] || null;
}

function renderControlsNow() {
  const market = activeMarket();
  if (!market || !controlsEl()) return;
  const aside = el('controls-bar');
  const asideScroll = aside?.scrollTop || 0;
  const activeId = document.activeElement?.id || '';
  renderControls(controlsEl(), {
    t,
    displayCurrency: displayCurrency(),
    markets,
    activeMarketId: market.id,
    settings: sim.markets[market.id],
    onChange: (marketId, next, opts) => {
      sim.markets[marketId] = next;
      persistSim();
      if (opts?.rerender) renderControlsNow();
      runActive();
    },
    onMarketChange: (_type, marketId) => {
      sim.activeMarket.rebalance = marketId;
      persistSim();
      renderControlsNow();
      runActive();
    },
    // Fold state is pure UI: update sim + cookie only. No runActive()
    // (no inputs changed) and no renderControlsNow() (nothing to rebuild).
    onBasketToggle: (marketId, open) => {
      const s = sim.markets[marketId];
      if (!s || s.basket_open === open) return;
      s.basket_open = open;
      persistSim();
    }
  });
  if (aside) aside.scrollTop = asideScroll;
  if (activeId) document.getElementById(activeId)?.focus({ preventScroll: true });
}

function renderLastResults(runMs = 0) {
  if (!lastResponse || !lastMarketId) return;
  const market = marketsById[lastMarketId];
  renderResults(resultsEl(), lastResponse, {
    t,
    decodeTokens,
    fmtMoney,
    fmtAxis,
    getPriceSeries,
    market,
    triggerMode: lastTriggerMode,
    settings: sim.markets[lastMarketId],
    dataMode: dataMode(),
    runMs,
    periodLabel: t('status.period', {
      start: lastResponse.start_date,
      end: lastResponse.end_date,
      dt: lastResponse.last_updated,
      ms: runMs
    })
  });
  renderWidgets({ alertsHost: el('rq-alerts-host'), extrasHost: el('rq-extras') });
}

async function runActive() {
  const seq = ++runSeq;
  if (currentTab === 'search') {
    await ensureSqlDb(false).catch(() => {});
    renderSearch(searchEl(), { t, listSymbols, searchBars, runReadonlySql, fmtPrice });
    searchRendered = true;
    return;
  }
  const market = activeMarket();
  if (!market) return;
  const settings = sim.markets[market.id];
  if (!settings.assets?.length) {
    // Keep the exact same results layout mounted, with every value zeroed,
    // instead of collapsing to a lone message card.
    lastResponse = {
      schema_version: 2,
      market_id: market.id,
      strategy_name: t(market.name_key),
      currency: market.currency,
      capital: toNativeAmount(settings.capital, market),
      total_invested: 0,
      net_profit: 0,
      contrib_count: 0,
      monthly_dca: toNativeAmount(settings.monthly_dca || 0, market),
      active_assets: [],
      top_k: settings.top_k,
      rebal_days: settings.rebal_days,
      cash_fund: settings.cash_fund || '',
      start_date: '—',
      end_date: '—',
      available_start_ym: '',
      available_end_ym: '',
      days: 0,
      final_equity: 0,
      roi_pct: 0,
      cagr_pct: 0,
      max_dd_pct: 0,
      switches: 0,
      total_fees: 0,
      benchmarks: [],
      yearly: [],
      curve: [],
      last_updated: '—',
      regime_symbol: market.regime?.symbol || '',
      regime_price: 0,
      regime_ma: 0,
      regime_bull: false,
      regime_text: '[[@@ctrl.emptyBasket]]',
      action_summary: '',
      scores: [],
      targets: [],
      monthly_switches: []
    };
    lastMarketId = market.id;
    lastTriggerMode = settings.trigger_mode;
    lastRunData = null;
    renderLastResults(0);
    return;
  }
  const syncBtn = el('sync-btn');
  if (syncBtn) syncBtn.disabled = true;
  const resEl = resultsEl();
  if (resEl) {
    // Keep the previous layout mounted (dimmed) instead of blanking it,
    // so recomputes do not collapse/flash the whole results column.
    resEl.classList.add('opacity-50', 'pointer-events-none');
    resEl.setAttribute('aria-busy', 'true');
  }
  const t0 = performance.now();
  try {
    await ensureSqlDb(false);
    if (!engineReady) {
      await loadWasmFromUrl('quant-wasm.wasm');
      engineReady = true;
    }
    const engine = getEngine();
    const isCrypto = market.type === 'crypto';
    let csv = isCrypto ? exportCryptoCsv(cryptoSymbolsFor(market)) : exportDailyCsv(dailySymbolsFor(market));
    if (dataMode() === 'online') {
      try {
        const live = await fetchLiveQuotes(market.id);
        if (isCrypto) {
          const dtUtc = String(live.fetched_at_utc || '').replace(' UTC', '');
          csv = appendLiveCrypto(csv, live.quotes, live.ts_ms, dtUtc).csv;
        } else {
          csv = appendLiveDaily(csv, live.quotes, live.date_utc).csv;
        }
      } catch (_) {
        // Live overlay is best-effort; offline DB data still runs.
      }
    }
    const query = buildQuery(market, settings);
    const response = isCrypto
      ? engine.runCrypto(csv, market, query)
      : engine.runDaily(csv, market, query);
    const ms = Math.round(performance.now() - t0);
    if (seq !== runSeq) return; // newer run superseded this one mid-await
    const pageScroll = window.scrollY;
    lastResponse = response;
    lastMarketId = market.id;
    lastTriggerMode = settings.trigger_mode;
    lastRunData = { engine, isCrypto, csv, query, market, response };
    renderLastResults(ms);
    widgetsRunDone();
    window.scrollTo(0, pageScroll);
  } catch (err) {
    const msg = err?.message || String(err);
    if (seq !== runSeq) return;
    if (resultsEl()) {
      resultsEl().innerHTML = `<div class="alert alert-error alert-soft text-sm">${escapeHtml(decodeTokens(msg))}</div>`;
    }
  } finally {
    if (seq === runSeq) {
      if (syncBtn) syncBtn.disabled = false;
      if (resEl) {
        resEl.classList.remove('opacity-50', 'pointer-events-none');
        resEl.removeAttribute('aria-busy');
      }
    }
  }
}

function updateModeButtons() {
  const online = dataMode() === 'online';
  const off = el('nav-mode-offline');
  const on = el('nav-mode-online');
  off?.classList.toggle('btn-primary', !online);
  off?.classList.toggle('btn-outline', online);
  on?.classList.toggle('btn-primary', online);
  on?.classList.toggle('btn-outline', !online);
  const sync = el('sync-btn');
  if (sync) sync.textContent = online ? t('nav.refreshLive') : t('nav.syncDb');
}

function updateTabButtons() {
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    const active = btn.dataset.tab === currentTab;
    btn.classList.toggle('tab-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  const isSearch = currentTab === 'search';
  el('backtest-view')?.classList.toggle('hidden', isSearch);
  el('search-view')?.classList.toggle('hidden', !isSearch);
  el('search-view')?.classList.toggle('flex', isSearch);
}

async function setLanguage(lang) {
  setCookie('rq2_lang', lang);
  await loadLocale(lang);
  applyI18n(document);
  updateModeButtons();
  renderControlsNow();
  renderLastResults(0);
  if (currentTab === 'search' && searchRendered) {
    renderSearch(searchEl(), { t, listSymbols, searchBars, runReadonlySql, fmtPrice });
  }
}

// Applies a display-currency change. `rescale` follows the historical
// behaviour (capital / DCA / plan amounts are stored in the display currency);
// a share link that already carries values in its own currency applies with
// rescale:false so the numbers never move.
function applyDisplayCurrency(next, { rescale = true, persist = true } = {}) {
  const target = next === 'THB' ? 'THB' : 'USD';
  const prev = getDisplayCurrency();
  setCookie('rq2_cur', target);
  const sel = el('nav-currency');
  if (sel) sel.value = target;
  if (rescale && prev !== target) {
    const fx = fxRate();
    if (fx > 0) {
      const factor = (prev === 'USD' && target === 'THB') ? fx : 1 / fx;
      for (const m of Object.values(sim?.markets || {})) {
        m.capital = Math.max(10, (Number(m.capital) || 0) * factor);
        m.monthly_dca = (Number(m.monthly_dca) || 0) > 0 ? m.monthly_dca * factor : 0;
        // The DCA plan is stored in the display currency too, so it has to
        // follow the same factor or every planned month would shift ~34x.
        if (Array.isArray(m.dca_plan)) {
          m.dca_plan = m.dca_plan.map(([ym, amount]) => [ym, (Number(amount) || 0) * factor]);
        }
      }
    }
  }
  const capLabel = document.getElementById('rq-capital-label');
  if (capLabel) capLabel.textContent = `${t('ctrl.capital')} (${target === 'THB' ? '฿' : '$'})`;
  if (persist) persistSim();
  return target;
}

// Back/Forward: re-apply the link without pushing a new history entry.
async function applyUrlState(parsed) {
  const market = marketsById[parsed.marketId];
  if (!market || !sim) return;
  urlSyncPaused = true;
  try {
    if (parsed.cur) applyDisplayCurrency(parsed.cur, { rescale: false, persist: false });
    sim.activeMarket.rebalance = parsed.marketId;
    sim.markets[parsed.marketId] = sanitizeSettings(market, parsed.settings);
    saveSim(sim);
    if (currentTab !== 'rebalance') {
      currentTab = 'rebalance';
      updateTabButtons();
    }
    renderControlsNow();
    refreshDisplay();
    await runActive();
  } finally {
    urlSyncPaused = false;
  }
}

function wireHeader() {
  const themeSel = el('nav-theme');
  if (themeSel) {
    themeSel.innerHTML = THEMES.map((name) => `<option value="${name}" ${name === getTheme() ? 'selected' : ''}>${name}</option>`).join('');
    themeSel.addEventListener('change', () => { applyTheme(themeSel.value); renderLastResults(0); });
  }
  const langSel = el('nav-lang');
  if (langSel) {
    langSel.value = uiLang();
    langSel.addEventListener('change', () => setLanguage(langSel.value));
  }
  refreshDisplay = () => {
    if (currentTab === 'search' && searchRendered) {
      renderSearch(searchEl(), { t, listSymbols, searchBars, runReadonlySql, fmtPrice });
    } else {
      renderLastResults(0);
    }
  };
  const fxInput = el('nav-fx');
  if (fxInput) {
    fxInput.value = getFx();
    let fxTimer = null;
    const applyFx = () => {
      const v = parseFloat(fxInput.value);
      if (Number.isFinite(v) && v > 0) {
        setCookie('rq2_fx', String(v));
        refreshDisplay();
        // The engine receives capital/monthly_dca converted via toNativeAmount()
        // (uses fxRate() when display currency != market currency), so a rate
        // change silently alters engine inputs — re-run in that case.
        if (currentTab !== 'search' && displayCurrency() !== activeMarket()?.currency) {
          runActive();
        }
      }
    };
    fxInput.addEventListener('input', () => {
      clearTimeout(fxTimer);
      fxTimer = setTimeout(applyFx, 250);
    });
    fxInput.addEventListener('change', applyFx);
  }
  const curSel = el('nav-currency');
  if (curSel) {
    // Seed from the PERSISTED currency: displayCurrency() reads curSel.value,
    // which still holds the first <option> (USD) until we set it, so using it
    // here would silently ignore a saved THB preference on every reload.
    curSel.value = getDisplayCurrency();
    // Initial Capital / Monthly DCA are stored in the active DISPLAY
    // currency; rescale them when the user switches USD <-> THB so the
    // values don't silently jump by the FX factor (~34x).
    let prevCur = curSel.value;
    curSel.addEventListener('change', () => {
      if (curSel.value !== prevCur) {
        // Rescales capital / DCA / plan amounts and persists (also pushes the
        // URL) in one place; the cookie is written before any re-render so
        // displayCurrency() never resolves to the stale value.
        applyDisplayCurrency(curSel.value, { rescale: true, persist: true });
        prevCur = curSel.value;
        renderControlsNow();
      } else {
        setCookie('rq2_cur', curSel.value);
      }
      refreshDisplay();
    });
  }
  el('nav-mode-offline')?.addEventListener('click', () => {
    setCookie('rq2_mode', 'offline');
    updateModeButtons();
    runActive();
  });
  el('nav-mode-online')?.addEventListener('click', () => {
    setCookie('rq2_mode', 'online');
    updateModeButtons();
    runActive();
  });
  el('sync-btn')?.addEventListener('click', async () => {
    try {
      await ensureSqlDb(true);
    } catch (_) {
      // runActive surfaces the error state.
    }
    searchRendered = false;
    runActive();
  });
  el('sidebar-toggle')?.addEventListener('click', () => {
    el('backtest-view')?.classList.toggle('sidebar-collapsed');
  });
  // Mobile settings modal: the tabs + scrollable header-controls row live inside
  // the modal below lg and back in the header on desktop (same nodes, so all
  // listeners keep working). The gear button only shows below lg.
  const modalBody = el('settings-modal-body');
  const settingsModal = el('settings-modal');
  const movable = ['header-tabs', 'header-controls-row']
    .map((id) => {
      const node = el(id);
      return node ? { node, home: node.parentElement, next: node.nextElementSibling } : null;
    })
    .filter(Boolean);
  const placeControls = () => {
    if (!modalBody || movable.length === 0) return;
    if (window.matchMedia('(max-width: 1023.98px)').matches) {
      for (const m of movable) {
        if (m.node.parentElement !== modalBody) modalBody.appendChild(m.node);
      }
    } else {
      for (const m of movable) {
        if (m.node.parentElement !== m.home) m.home.insertBefore(m.node, m.next);
      }
      if (settingsModal?.open) settingsModal.close();
    }
  };
  placeControls();
  window.matchMedia('(max-width: 1023.98px)').addEventListener('change', placeControls);
  el('settings-gear')?.addEventListener('click', () => {
    placeControls();
    settingsModal?.showModal();
  });
  el('settings-close')?.addEventListener('click', () => settingsModal?.close());
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentTab = btn.dataset.tab;
      updateTabButtons();
      // Phase 88: on mobile the tabs live inside #settings-modal; closing it
      // immediately reveals the newly selected view.
      if (settingsModal?.open) settingsModal.close();
      if (currentTab === 'search') {
        runActive();
      } else {
        renderControlsNow();
        if (lastResponse) renderLastResults(0);
        else runActive();
      }
    });
  });
}

function startDevAutoReload() {
  const host = location.hostname;
  if (host !== 'localhost' && host !== '127.0.0.1') return;
  const files = [
    'index.html', 'config/markets.json', 'quant-wasm.wasm',
    'i18n/locales.json', 'i18n/en.json', 'i18n/th.json',
    'wasm-bridge.js',
    'js/state.js', 'js/db.js', 'js/i18n.js', 'js/controls.js',
    'js/charts.js', 'js/search.js', 'js/main.js',
    'js/risk.js', 'js/export.js', 'js/share.js', 'js/tickets.js',
    'js/alerts.js', 'js/sweep.js', 'js/scenarios.js', 'js/widgets.js'
  ];
  const hash = async (url) => {
    try {
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) return '';
      const buf = await resp.arrayBuffer();
      let h = 0;
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 4096) h = (h * 31 + bytes[i]) >>> 0;
      return `${bytes.length}:${h}`;
    } catch (_) {
      return '';
    }
  };
  (async () => {
    const snapshot = new Map();
    for (const f of files) snapshot.set(f, await hash(f));
    setInterval(async () => {
      for (const f of files) {
        const next = await hash(f);
        if (next && snapshot.get(f) && next !== snapshot.get(f)) {
          location.reload();
          return;
        }
        if (next) snapshot.set(f, next);
      }
    }, 2500);
  })();
}

async function bootstrap() {
  applyTheme(getTheme());
  const locales = await loadLocales();
  const wanted = getLang();
  const lang = (locales.locales || []).includes(wanted) ? wanted : (locales.default_locale || 'en');
  await loadLocale(lang);
  applyI18n(document);

  const resp = await fetch('config/markets.json', { cache: 'no-store' });
  if (!resp.ok) throw new Error(`config/markets.json HTTP ${resp.status}`);
  const cfg = await resp.json();
  markets = [...(cfg.daily_markets || []), ...(cfg.crypto_markets || [])];
  marketsById = Object.fromEntries(markets.map((m) => [m.id, m]));

  sim = loadSim(marketsById);
  const shareResult = tryApplyShareLink(marketsById, sim, sanitizeSettings);
  const hadShareHash = location.hash.startsWith('#s=');
  // Hash wins at boot: a link's display currency must apply before anything
  // formats money. The URL is normalised (replaceState) once the state is
  // settled, so later changes can push history entries.
  if (shareResult?.ok && shareResult.cur) setCookie('rq2_cur', shareResult.cur);
  if (!marketsById[sim.activeMarket.rebalance]) {
    sim.activeMarket.rebalance = markets[0]?.id || null;
  }
  saveSim(sim);

  initWidgets({
    t, decodeTokens, localeTag, escapeHtml, fmtMoney, fmtAxis,
    token: (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim(),
    getPriceSeries, displayCurrency,
    getResponse: () => lastResponse,
    getMarket: () => (lastMarketId ? marketsById[lastMarketId] : null),
    activeMarket,
    getSettings: () => sim.markets[activeMarket()?.id] || {},
    triggerMode: () => lastTriggerMode,
    getLastRun: () => lastRunData,
    buildQuery,
    onApplySettings: (marketId, settings) => {
      sim.markets[marketId] = sanitizeSettings(marketsById[marketId], settings);
      persistSim();
      renderControlsNow();
      runActive();
    }
  });

  wireHeader();
  updateModeButtons();
  updateTabButtons();
  // Normalise the URL for the settled state (replaceState = no extra history
  // entry, so Back still leaves the page), then every mutation pushes.
  urlReady = true;
  const bootHash = currentShareHash();
  if (bootHash && location.hash !== bootHash) {
    try { history.replaceState(null, '', bootHash); } catch (_) { /* ignore */ }
  }
  window.addEventListener('popstate', () => {
    const parsed = parseHash(location.hash);
    if (parsed) applyUrlState(parsed);
  });
  renderControlsNow();
  await runActive();
  if (hadShareHash && (!shareResult || !shareResult.ok)) {
    el('rq-alerts-host')?.insertAdjacentHTML('afterbegin', `<div role="alert" class="alert alert-warning text-sm">${escapeHtml(t('share.invalid'))}</div>`);
  }
  startDevAutoReload();
}

bootstrap().catch((err) => {
  const msg = err?.message || String(err);
  const view = resultsEl();
  if (view) {
    view.innerHTML = `<div class="alert alert-error alert-soft text-sm" role="alert">${escapeHtml(decodeTokens(msg))}</div>`;
  }
});
