// Wealth Rebalance - shareable setup links (Slice B).
// Setup is encoded as base64url(JSON) after '#s='. Settings are converted to a
// plain JSON subset (capital / monthly_dca stay DISPLAY-currency numbers, as
// stored in sim) before encoding. Pure functions; never throw.

export const SHARE_PREFIX = 's=';

const SETTINGS_KEYS = [
  'assets', 'top_k', 'trigger_mode', 'rebal_days', 'signal_buffer_pct',
  'capital', 'monthly_dca', 'dca_mode', 'dca_plan', 'start_ym', 'end_ym',
  'buy_fee', 'sell_fee', 'mgmt_fee_yr', 'cash_fund'
];

function toBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  // btoa is ASCII-safe per 0xFF byte; strip padding, make URL-safe.
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(part) {
  let b64 = part.replaceAll('-', '+').replaceAll('_', '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function isPlain(v) {
  return v === null
    || typeof v === 'string'
    || typeof v === 'number'
    || typeof v === 'boolean'
    || (Array.isArray(v) && v.every(isPlain));
}

// Subset + plain-JSON coercion: strips deposits/basket_open and any
// non-serializable or exotic value so the hash stays small and predictable.
function pickSettings(settings) {
  const raw = settings && typeof settings === 'object' ? settings : {};
  const out = {};
  for (const key of SETTINGS_KEYS) {
    if (!(key in raw)) continue;
    const v = raw[key];
    if (isPlain(v)) out[key] = v;
  }
  return out;
}

export function encodeSetup(marketId, settings, cur) {
  const payload = { marketId: String(marketId ?? ''), settings: pickSettings(settings) };
  // The settings numbers are stored in the DISPLAY currency, so the payload has
  // to carry it; without it a THB share link opens 34x too large on a USD view.
  if (cur === 'THB' || cur === 'USD') payload.cur = cur;
  return `#${SHARE_PREFIX}${toBase64Url(JSON.stringify(payload))}`;
}

export function parseHash(hash) {
  try {
    const h = String(hash || '');
    const idx = h.indexOf(`#${SHARE_PREFIX}`);
    if (idx === -1) return null;
    const part = h.slice(idx + 1 + SHARE_PREFIX.length);
    if (!part || part.includes('#')) return null;
    const parsed = JSON.parse(fromBase64Url(part));
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.marketId !== 'string' || !parsed.marketId) return null;
    if (!parsed.settings || typeof parsed.settings !== 'object' || Array.isArray(parsed.settings)) return null;
    const cur = parsed.cur === 'THB' || parsed.cur === 'USD' ? parsed.cur : null;
    return { marketId: parsed.marketId, settings: parsed.settings, cur };
  } catch (_) {
    return null;
  }
}

export function buildShareUrl(marketId, settings, cur) {
  const base = typeof location !== 'undefined'
    ? `${location.origin}${location.pathname}`
    : '';
  return `${base}${encodeSetup(marketId, settings, cur)}`;
}

// sanitize: injected (market, raw) => settings function (state.js sanitizeSettings);
// without it the link cannot be applied safely, so applyShareLink reports not-ok.
export function applyShareLink(marketsById, sim, sanitize) {
  try {
    const parsed = parseHash(typeof location !== 'undefined' ? location.hash : '');
    if (!parsed || !marketsById || !sim) return null;
    const market = marketsById[parsed.marketId];
    if (!market) return { ok: false, marketId: parsed.marketId };
    if (typeof sanitize !== 'function') return { ok: false, marketId: parsed.marketId };
    const settings = sanitize(market, parsed.settings);
    return { ok: true, marketId: parsed.marketId, settings, cur: parsed.cur };
  } catch (_) {
    return null;
  }
}

