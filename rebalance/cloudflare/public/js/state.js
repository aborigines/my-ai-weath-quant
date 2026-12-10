// Wealth Rebalance - localStorage-backed UI state (rq_sim_v3) and defaults.
// Per-market simulation settings left the cookie jar (4 KB ceiling) in
// Phase 100.0; `rq_v2_sim` is now a read-once migration source only.

export const THEMES = [
  'light', 'dark', 'cupcake', 'bumblebee', 'emerald', 'corporate',
  'synthwave', 'retro', 'cyberpunk', 'valentine', 'halloween', 'garden',
  'forest', 'aqua', 'lofi', 'pastel', 'fantasy', 'wireframe',
  'black', 'luxury', 'dracula', 'cmyk', 'autumn', 'business',
  'acid', 'lemonade', 'night', 'coffee', 'winter', 'dim',
  'nord', 'sunset', 'caramellatte', 'abyss', 'silk'
];

export const DEFAULT_FX = 33.82;
const MAX_AGE = 60 * 60 * 24 * 365;
// Per-month DCA plan (Phase 100.3): [['YYYY-MM', amount], ...] in the display
// currency. Shipped to the engine as `dca_plan` (custom mode) or as `deposits`
// (base_plus mode); capped so a cookie-era payload can never balloon.
const DCA_PLAN_MAX_ROWS = 120;
const DCA_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
// Per-market simulation settings live in localStorage (no 4 KB cookie ceiling).
const SIM_STORAGE_KEY = 'rq_sim_v3';
// Cookies written before Phase 100.0: read once for migration, then deleted.
const LEGACY_SIM_COOKIE = 'rq_v2_sim';

export function getCookie(name) {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export function setCookie(name, value) {
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${MAX_AGE}; Path=/; SameSite=Lax`;
}

// localStorage can throw (privacy mode, disabled or full storage): every access
// is guarded and reports failure through its return value, never an exception.
function readSimStorage() {
  try {
    return localStorage.getItem(SIM_STORAGE_KEY);
  } catch (_) {
    return null;
  }
}

function writeSimStorage(value) {
  try {
    localStorage.setItem(SIM_STORAGE_KEY, value);
    return true;
  } catch (_) {
    return false;
  }
}

function deleteLegacySimCookie() {
  try {
    document.cookie = `${LEGACY_SIM_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
  } catch (_) {
    // Best effort: a surviving cookie only means the (idempotent) migration can
    // run again, which writes the same settings back to localStorage.
  }
}

export function getTheme() {
  const raw = (getCookie('rq2_theme') || 'light').toLowerCase();
  return THEMES.includes(raw) ? raw : 'light';
}

export function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  setCookie('rq2_theme', theme);
}

export function getLang() {
  const raw = (getCookie('rq2_lang') || 'en').toLowerCase();
  return /^[a-z]{2}$/.test(raw) ? raw : 'en';
}

export function getFx() {
  const raw = parseFloat(getCookie('rq2_fx') || '');
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_FX;
}

export function getDisplayCurrency() {
  return getCookie('rq2_cur') === 'THB' ? 'THB' : 'USD';
}

export function getDataMode() {
  return getCookie('rq2_mode') === 'online' ? 'online' : 'offline';
}

// Analysis panel fold state (charts.js): default open, remembered per browser.
export function getAnalysisOpen() {
  return getCookie('rq2_analysis') !== 'closed';
}

export function setAnalysisOpen(open) {
  setCookie('rq2_analysis', open ? 'open' : 'closed');
}

export function defaultSettingsForMarket(market) {
  // Market defaults are denominated in the market's native currency;
  // the UI field works in the DISPLAY currency, so convert on default.
  const disp = getDisplayCurrency();
  const fx = getFx();
  const fromNative = (v) => {
    const native = market.currency;
    if (!native || disp === native) return v;
    if (native === 'THB' && disp === 'USD') return fx > 0 ? v / fx : v;
    if (native === 'USD' && disp === 'THB') return v * fx;
    return v;
  };
  return {
    capital: fromNative(market.default_capital ?? 1000),
    top_k: market.default_top_k ?? 1,
    rebal_days: market.default_rebal_days ?? 30,
    trigger_mode: market.default_trigger_mode ?? 'signal',
    signal_buffer_pct: market.default_signal_buffer_pct ?? 3.0,
    cash_fund: market.cash_options?.[0]?.id ?? null,
    buy_fee: market.default_buy_fee ?? 0,
    sell_fee: market.default_sell_fee ?? 0,
    mgmt_fee_yr: market.default_mgmt_fee_yr ?? 0,
    start_ym: '',
    end_ym: '',
    monthly_dca: 0,
    dca_mode: 'equal',
    dca_plan: [],
    deposits: [],
    basket_open: true,
    assets: (market.assets || []).map((a) => a.id)
  };
}

const EMPTY_SIM = {
  activeMarket: { rebalance: null },
  markets: {}
};

export function sanitizeSettings(market, raw) {
  const base = defaultSettingsForMarket(market);
  if (!raw || typeof raw !== 'object') return base;
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const validIds = new Set((market.assets || []).map((a) => a.id));
  base.capital = Math.max(10, num(raw.capital, base.capital));
  base.top_k = Math.min(Math.max(1, Math.round(num(raw.top_k, base.top_k))), Math.max(1, validIds.size));
  base.rebal_days = Math.min(365, Math.max(1, Math.round(num(raw.rebal_days, base.rebal_days))));
  if (raw.trigger_mode === 'signal' || raw.trigger_mode === 'calendar') base.trigger_mode = raw.trigger_mode;
  base.signal_buffer_pct = Math.min(25, Math.max(0, num(raw.signal_buffer_pct, base.signal_buffer_pct)));
  const cashIds = new Set((market.cash_options || []).map((c) => c.id));
  if (cashIds.has(raw.cash_fund)) base.cash_fund = raw.cash_fund;
  base.buy_fee = Math.max(0, num(raw.buy_fee, base.buy_fee));
  base.sell_fee = Math.max(0, num(raw.sell_fee, base.sell_fee));
  base.mgmt_fee_yr = Math.max(0, num(raw.mgmt_fee_yr, base.mgmt_fee_yr));
  base.start_ym = typeof raw.start_ym === 'string' ? raw.start_ym : '';
  base.end_ym = typeof raw.end_ym === 'string' ? raw.end_ym : '';
  base.monthly_dca = Math.max(0, num(raw.monthly_dca, 0));
  // DCA plan (Phase 100.3): `custom` replaces the monthly amount per month,
  // `base_plus` adds it on top. `equal` (default) ignores the plan entirely.
  if (raw.dca_mode === 'custom' || raw.dca_mode === 'base_plus') base.dca_mode = raw.dca_mode;
  if (Array.isArray(raw.dca_plan)) {
    // Canonical shape is a [ym, amount] pair; an {ym, amount} object is accepted
    // too so hand-written share links survive. Keep the last value per month,
    // sort chronologically and cap the row count.
    const byMonth = new Map();
    for (const entry of raw.dca_plan) {
      const ymRaw = Array.isArray(entry) ? entry[0] : entry && entry.ym;
      const amountRaw = Array.isArray(entry) ? entry[1] : entry && entry.amount;
      const ym = String(ymRaw ?? '').trim();
      const amount = Number(amountRaw);
      if (!DCA_YM_RE.test(ym) || !Number.isFinite(amount) || amount < 0) continue;
      byMonth.set(ym, amount);
    }
    base.dca_plan = [...byMonth.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(0, DCA_PLAN_MAX_ROWS);
  }
  // Basket fold state: accept only real booleans (default true = expanded,
  // matching the pre-persist always-open behavior).
  if (typeof raw.basket_open === 'boolean') base.basket_open = raw.basket_open;
  if (Array.isArray(raw.assets)) {
    // TLUSHD was renamed to its full fund code TLUSHD-UH; migrate saved baskets.
    const LEGACY_ASSET_ALIASES = { TLUSHD: 'TLUSHD-UH' };
    const picked = [...new Set(raw.assets.map((id) => LEGACY_ASSET_ALIASES[id] || id).filter((id) => validIds.has(id)))];
    base.assets = picked;
  }
  if (Array.isArray(raw.deposits)) {
    base.deposits = raw.deposits
      .filter((d) => d && typeof d.ym === 'string' && Number.isFinite(Number(d.amount)) && Number(d.amount) > 0)
      .map((d) => ({ ym: d.ym, amount: Number(d.amount) }));
  }
  return base;
}

// Reads the persisted sim JSON: localStorage is authoritative, and the legacy
// `rq_v2_sim` cookie is read exactly once (migration) or when localStorage is
// unavailable (restricted mode) so persistence keeps working either way.
function readRawSim() {
  const stored = readSimStorage();
  if (stored) {
    // Storage is authoritative. Drop a leftover legacy cookie once we have
    // proven storage is writable (a failing setItem means the cookie may be
    // the newer copy, so it must survive).
    if (getCookie(LEGACY_SIM_COOKIE) && writeSimStorage(stored)) deleteLegacySimCookie();
    return stored;
  }
  let legacy = null;
  try {
    legacy = getCookie(LEGACY_SIM_COOKIE);
  } catch (_) {
    return null;
  }
  if (!legacy) return null;
  // One-time migration: persist to localStorage first, then delete the cookie
  // so a later boot can never resurrect stale cookie settings.
  if (writeSimStorage(legacy)) deleteLegacySimCookie();
  return legacy;
}

export function loadSim(marketsById) {
  let parsed = EMPTY_SIM;
  try {
    const raw = readRawSim();
    if (raw) parsed = { ...EMPTY_SIM, ...JSON.parse(raw) };
  } catch (_) {
    parsed = EMPTY_SIM;
  }
  const sim = {
    activeMarket: {
      // Migrate pre-v2 cookies that stored separate Fund/Crypto tabs.
      rebalance: parsed.activeMarket?.rebalance || parsed.activeMarket?.fund || parsed.activeMarket?.crypto || null
    },
    markets: {}
  };
  for (const [id, market] of Object.entries(marketsById)) {
    sim.markets[id] = sanitizeSettings(market, parsed.markets?.[id]);
  }
  return sim;
}

export function saveSim(sim) {
  let json = null;
  try {
    json = JSON.stringify(sim);
  } catch (_) {
    return; // Non-serializable state: nothing to persist, never break the UI.
  }
  if (writeSimStorage(json)) return;
  // localStorage unavailable (privacy mode): fall back to the legacy cookie so
  // settings still persist; the next boot with working storage migrates it.
  try {
    setCookie(LEGACY_SIM_COOKIE, json);
  } catch (_) {
    // Cookie quota exceeded too: settings simply will not persist.
  }
}

export function depositsToQueryString(deposits) {
  if (!Array.isArray(deposits) || deposits.length === 0) return '';
  return deposits.map((d) => `${d.ym}:${d.amount}`).join(',');
}
