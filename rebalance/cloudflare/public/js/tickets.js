// Wealth Rebalance - target allocation card (Phase 100.2).
// Pure functions + HTML-string builders; no DOM writes, no listeners.
// All labels go through ctx.t(key), all colors via DaisyUI classes.
//
// Phase 100.2 removed the holdings-units feature by user decision: this module
// no longer reads/writes `rq_holdings_<marketId>`, computes buy/sell tickets,
// or applies a deadband. It only states the engine's target allocation
// (asset / native price / target amount / target %). Stale `rq_holdings_*`
// keys may still sit in localStorage - they are simply ignored.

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

// Target rows straight from `response.targets`, in engine order:
//   { code, price, target_native, target_pct }
// The cash slot is priced 1; every other slot uses the pre-resolved priceMap.
// A slot whose price cannot be resolved is skipped - never thrown - because the
// table has no meaningful price/amount to print for it.
export function computeTargets({ response, market, priceMap }) {
  const rows = [];
  if (!response) return rows;

  const cashIds = new Set((market?.cash_options || []).map((c) => c && c.id).filter(Boolean));
  if (response.cash_fund) cashIds.add(response.cash_fund);

  for (const tg of (response.targets || [])) {
    if (!tg || typeof tg.code !== 'string' || !tg.code) continue;
    const price = cashIds.has(tg.code) ? 1 : Number(priceMap?.[tg.code]);
    if (!Number.isFinite(price) || price <= 0) continue;
    const amount = Number(tg.amount);
    const pct = Number(tg.pct);
    rows.push({
      code: tg.code,
      price,
      target_native: Number.isFinite(amount) ? amount : 0,
      target_pct: Number.isFinite(pct) ? pct : 0
    });
  }
  return rows;
}

function pctText(v) {
  const n = Number(v);
  return `${(Number.isFinite(n) ? n : 0).toFixed(2)}%`;
}

function money(ctx, value) {
  if (typeof ctx?.fmtMoney === 'function') return ctx.fmtMoney(value, ctx.marketCurrency);
  return (Number(value) || 0).toFixed(2);
}

function esc(ctx, s) {
  return typeof ctx?.escapeHtml === 'function' ? ctx.escapeHtml(s) : String(s ?? '');
}

// Target Allocation table: Asset | Price | Target (amount + %).
// No action/current/delta/fee columns and no buy/sell labels - this card is a
// statement of the destination weights, not a trade list.
export function targetsHtml(rows, ctx) {
  const t = ctx?.t || ((k) => k);
  const list = Array.isArray(rows) ? rows : [];
  const head = `
  <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
    <h3 class="text-sm font-extrabold">${esc(ctx, t('tickets.title'))}</h3>
    <button type="button" data-ticket-copy="1" class="btn btn-sm btn-soft" aria-label="${esc(ctx, t('tickets.copy'))}">${esc(ctx, t('tickets.copy'))}</button>
  </div>`;

  if (list.length === 0) {
    return `${head}<p class="text-xs text-base-content/60">${esc(ctx, t('data.noData'))}</p>`;
  }

  const body = list.map((r) => `
    <tr data-ticket-code="${esc(ctx, r.code)}">
      <td class="font-bold">${esc(ctx, r.code)}</td>
      <td class="mono-num text-right">${esc(ctx, money(ctx, r.price))}</td>
      <td class="mono-num text-right font-bold">${esc(ctx, money(ctx, r.target_native))} <span class="font-normal text-base-content/70">${esc(ctx, pctText(r.target_pct))}</span></td>
    </tr>`).join('');

  return `${head}
  <div class="rq-scroll5">
    <table class="table table-xs text-xs table-pin-rows w-full">
      <thead><tr>
        <th>${esc(ctx, t('tickets.code'))}</th>
        <th class="text-right">${esc(ctx, t('tickets.price'))}</th>
        <th class="text-right">${esc(ctx, t('tickets.target'))}</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>`;
}

// Plain-text copy of the table, one line per target (same three columns).
export function targetsText(rows, ctx) {
  const t = ctx?.t || ((k) => k);
  const list = Array.isArray(rows) ? rows : [];
  const lines = list.map((r) => `${r.code} | ${money(ctx, r.price)} | ${money(ctx, r.target_native)} (${pctText(r.target_pct)})`);
  return [t('tickets.title'), ...lines].join('\n');
}
