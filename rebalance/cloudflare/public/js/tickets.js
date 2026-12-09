// Wealth Rebalance - rebalance tickets + holdings inputs (Slice C).
// Pure functions + HTML-string builders; no DOM writes, no listeners.
// All labels go through ctx.t(key), all colors via DaisyUI classes.

const HOLDINGS_KEY = (marketId) => `rq_holdings_${marketId}`;

// Holdings map: { code: units } — positive finite numbers only.
function sanitizeHoldings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [code, units] of Object.entries(raw)) {
    const v = Number(units);
    if (typeof code === 'string' && code && Number.isFinite(v) && v > 0) out[code] = v;
  }
  return out;
}

export function loadHoldings(marketId) {
  try {
    const raw = localStorage.getItem(HOLDINGS_KEY(String(marketId || '')));
    if (!raw) return {};
    return sanitizeHoldings(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveHoldings(marketId, map) {
  try {
    localStorage.setItem(HOLDINGS_KEY(String(marketId || '')), JSON.stringify(sanitizeHoldings(map)));
  } catch {
    // Quota / privacy-mode failures must never break the UI.
  }
}

// Native price for one asset code.
//
// FX finding (verified against the engine + charts.js):
// - engine-daily.rs builds score `price` from nav_maps where the Yahoo USD
//   quote was ALREADY multiplied by fx (price * fx, lines ~477/490) when
//   market.fx_symbol is set (th_fund), so the exposed price is THB-native.
// - engine-crypto.rs copies close_maps prices straight out and every crypto
//   market has fx_symbol: null (USD-native).
// - charts.js renders scores[].price via fmtMoney(s.price, response.currency),
//   i.e. it also treats it as native.
// => response prices are already in the market's native currency: NO FX
//    conversion is applied here. Cash ids (THB/USD/USDT) price = 1 native.
export function resolvePrice(code, response, market) {
  if (!code) return null;
  const cashIds = new Set((market?.cash_options || []).map((c) => c && c.id).filter(Boolean));
  if (cashIds.has(code)) return 1;
  const row = (response?.scores || []).find((s) => s && (s.code === code || s.raw_code === code));
  const p = Number(row?.price);
  return Number.isFinite(p) && p > 0 ? p : null;
}

// Fee math (engine-identical, decimal fractions):
//   buy:  spend X native at price P with buy fee f  -> units = X * (1 - f) / P
//     worked example: X = 1000 USD, P = 50, f = 0.001
//       units = 1000 * 0.999 / 50 = 999 / 50 = 19.98 units
//   sell: raise X native at price P with sell fee f -> units = X / (P * (1 - f))
//     worked example: X = 1000 USD, P = 50, f = 0.001
//       units = 1000 / (50 * 0.999) = 1000 / 49.95 = 20.0200... units
// Per-asset overrides: asset.buy_fee ?? settings.buy_fee (markets.json crypto
// assets carry per-asset numbers; th_fund/us_etf assets use null and fall
// back to the settings-level fees, same rule as the engine).
// Cash slots (THB/USD/USDT) transact at price 1 with zero fees.
export function computeTickets({ response, market, settings, holdings, priceMap }) {
  const rows = [];
  if (!response) return rows;

  const targetByCode = new Map();
  for (const tg of (response.targets || [])) {
    if (tg && typeof tg.code === 'string' && Number.isFinite(Number(tg.amount))) {
      targetByCode.set(tg.code, Number(tg.amount));
    }
  }

  const assetById = new Map((market?.assets || []).map((a) => [a.id, a]));
  const cashIds = new Set((market?.cash_options || []).map((c) => c && c.id).filter(Boolean));
  if (response.cash_fund) cashIds.add(response.cash_fund);

  const holdMap = holdings && typeof holdings === 'object' && !Array.isArray(holdings) ? holdings : {};

  // Drive rows off targets (selected assets + cash slot), plus any held code
  // that fell out of the targets (target = 0 -> full exit ticket).
  const codes = [...new Set([...targetByCode.keys(), ...Object.keys(holdMap)])];

  const finalEquity = Number(response.final_equity);
  const deadband = Number.isFinite(finalEquity) && finalEquity > 0 ? 0.005 * finalEquity : 0;

  const feeOf = (code, side) => {
    if (cashIds.has(code)) return 0;
    const asset = assetById.get(code);
    const fromSettings = side === 'buy' ? settings?.buy_fee : settings?.sell_fee;
    const fee = Number(asset && asset[`${side}_fee`] != null ? asset[`${side}_fee`] : fromSettings);
    return Number.isFinite(fee) && fee >= 0 ? Math.min(fee, 0.999999) : 0;
  };

  for (const code of codes) {
    const isCash = cashIds.has(code);
    const target = targetByCode.get(code) ?? 0;
    const price = isCash ? 1 : Number(priceMap && priceMap[code]);
    if (!Number.isFinite(price) || price <= 0) continue; // no price -> no ticket, never throw
    const held = Number(holdMap[code]);
    const unitsHeld = Number.isFinite(held) && held > 0 ? held : 0;
    const current = unitsHeld * price;
    const delta = target - current; // native currency

    // Deadband: |delta| < 0.5% of final_equity -> 'hold' row suppressed entirely.
    if (Math.abs(delta) <= Math.max(deadband, 1e-9)) continue;

    const gap = Math.abs(delta);
    const action = delta < 0 ? 'sell' : 'buy';
    const fee = feeOf(code, action);
    let units;
    if (action === 'sell') {
      // raise `gap` native net of the sell fee
      units = gap / (price * (1 - fee));
    } else {
      // spend `gap` native, fee taken off the top
      units = (gap * (1 - fee)) / price;
    }
    rows.push({
      code,
      action,
      amount_native: gap,
      units,
      price,
      fee_note: `${(fee * 100).toFixed(2)}%`,
      current_native: current,
      target_native: target,
      delta_native: delta
    });
  }

  // Sell tickets first (funding), then buys.
  const rank = { sell: 0, buy: 1, hold: 2 };
  return rows
    .map((r, i) => [r, i])
    .sort((a, b) => (rank[a[0].action] ?? 3) - (rank[b[0].action] ?? 3) || a[1] - b[1])
    .map(([r]) => r);
}

function fmtUnits(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  return String(Number(n.toFixed(6)));
}

function money(ctx, value) {
  if (typeof ctx?.fmtMoney === 'function') return ctx.fmtMoney(value, ctx.marketCurrency);
  return (Number(value) || 0).toFixed(2);
}

function esc(ctx, s) {
  return typeof ctx?.escapeHtml === 'function' ? ctx.escapeHtml(s) : String(s ?? '');
}

export function ticketsHtml(rows, ctx) {
  const t = ctx?.t || ((k) => k);
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) {
    return `<p class="text-xs text-base-content/60">${esc(ctx, t('tickets.empty'))}</p>`;
  }
  const badge = (action) => action === 'sell'
    ? `<span class="badge badge-xs badge-error">${esc(ctx, t('tickets.sell'))}</span>`
    : `<span class="badge badge-xs badge-success">${esc(ctx, t('tickets.buy'))}</span>`;
  const body = list.map((r) => `
    <tr data-ticket-code="${esc(ctx, r.code)}">
      <td class="font-bold">${esc(ctx, r.code)}</td>
      <td>${badge(r.action)}</td>
      <td class="mono-num text-right">${esc(ctx, money(ctx, r.price))}</td>
      <td class="mono-num text-right">${esc(ctx, money(ctx, r.current_native))}</td>
      <td class="mono-num text-right">${esc(ctx, money(ctx, r.target_native))}</td>
      <td class="mono-num text-right ${r.action === 'sell' ? 'text-error' : 'text-success'}">${esc(ctx, money(ctx, r.delta_native))}</td>
      <td class="mono-num text-right font-bold">${fmtUnits(r.units)}</td>
      <td class="mono-num text-right">${esc(ctx, r.fee_note)}</td>
    </tr>`).join('');
  return `
  <div class="flex items-center justify-between gap-2 mb-2">
    <div class="text-xs font-bold uppercase tracking-wider text-base-content/70">${esc(ctx, t('tickets.title'))}</div>
    <button type="button" data-ticket-copy class="btn btn-sm btn-soft" aria-label="${esc(ctx, t('tickets.copy'))}">${esc(ctx, t('tickets.copy'))}</button>
  </div>
  <div class="rq-scroll5">
    <table class="table table-xs text-xs table-pin-rows w-full min-w-[34rem]">
      <thead><tr>
        <th>${esc(ctx, t('tickets.code'))}</th>
        <th>${esc(ctx, t('tickets.action'))}</th>
        <th class="text-right">${esc(ctx, t('tickets.price'))}</th>
        <th class="text-right">${esc(ctx, t('tickets.current'))}</th>
        <th class="text-right">${esc(ctx, t('tickets.target'))}</th>
        <th class="text-right">${esc(ctx, t('tickets.delta'))}</th>
        <th class="text-right">${esc(ctx, t('tickets.units'))}</th>
        <th class="text-right">${esc(ctx, t('tickets.fees'))}</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>`;
}

export function ticketsText(rows, ctx) {
  const t = ctx?.t || ((k) => k);
  const list = Array.isArray(rows) ? rows : [];
  return list.map((r) => {
    const label = r.action === 'sell' ? t('tickets.sell') : t('tickets.buy');
    return `${label} ${r.code}: ${fmtUnits(r.units)} x ${money(ctx, r.price)} = ${money(ctx, r.amount_native)} (${r.fee_note})`;
  }).join('\n');
}

export function holdingsInputsHtml(market, holdings, ctx) {
  const t = ctx?.t || ((k) => k);
  const assets = (market?.assets || []).filter(Boolean);
  if (assets.length === 0) return '';
  const holdMap = holdings && typeof holdings === 'object' && !Array.isArray(holdings) ? holdings : {};
  const rowsHtml = assets.map((a) => {
    const code = String(a.id || '');
    const held = Number(holdMap[code]);
    const value = Number.isFinite(held) && held > 0 ? String(held) : '';
    return `
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-bold truncate">${esc(ctx, code)}</span>
      <label class="input input-sm w-36 shrink-0">
        <input type="number" id="rq-hold-${esc(ctx, code)}" data-ticket-holdings data-hold-code="${esc(ctx, code)}" min="0" step="any" inputmode="decimal" class="grow mono-num" value="${value}" />
        <span class="text-xs text-base-content/60 shrink-0">${esc(ctx, code)}</span>
      </label>
    </div>`;
  }).join('');
  return `
  <div class="flex flex-col gap-1.5">
    <div class="text-xs font-bold uppercase tracking-wider text-base-content/70">${esc(ctx, t('tickets.holdings'))}</div>
    ${rowsHtml}
  </div>`;
}
