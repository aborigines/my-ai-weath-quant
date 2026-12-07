// Wealth Rebalance - cookie-backed UI state (rq_v2_sim) and defaults.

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

export function getCookie(name) {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export function setCookie(name, value) {
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${MAX_AGE}; Path=/; SameSite=Lax`;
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

export function defaultSettingsForMarket(market) {
  const isCrypto = market.type === 'crypto';
  const isThFund = market.id === 'th_fund';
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
    buy_fee: isThFund ? 0.001 : isCrypto ? 0.001 : 0.0005,
    sell_fee: isThFund ? 0.003 : isCrypto ? 0.001 : 0.0005,
    mgmt_fee_yr: isThFund ? 0.0015 : 0,
    start_ym: '',
    end_ym: '',
    monthly_dca: 0,
    deposits: [],
    basket_open: true,
    assets: (market.assets || []).map((a) => a.id)
  };
}

const EMPTY_SIM = {
  activeMarket: { rebalance: null },
  markets: {}
};

function sanitizeSettings(market, raw) {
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

export function loadSim(marketsById) {
  let parsed = EMPTY_SIM;
  try {
    const raw = getCookie('rq_v2_sim');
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
  try {
    setCookie('rq_v2_sim', JSON.stringify(sim));
  } catch (_) {
    // Cookie quota exceeded: settings simply will not persist.
  }
}

export function depositsToQueryString(deposits) {
  if (!Array.isArray(deposits) || deposits.length === 0) return '';
  return deposits.map((d) => `${d.ym}:${d.amount}`).join(',');
}
