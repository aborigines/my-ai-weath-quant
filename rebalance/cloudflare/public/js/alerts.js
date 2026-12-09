// Wealth Rebalance - regime signal change alerts (Slice C).
// Pure functions + HTML-string builders; no DOM writes, no listeners.
// All labels go through ctx.t(key), all colors via DaisyUI classes.

const SIGNAL_KEY = (marketId) => `rq_signal_${marketId}`;

function readSignal(marketId) {
  try {
    const raw = localStorage.getItem(SIGNAL_KEY(String(marketId || '')));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const ts = Number(parsed.ts);
    if (!Number.isFinite(ts)) return null;
    return {
      ts,
      bull: parsed.bull === true,
      head: typeof parsed.head === 'string' ? parsed.head : '',
      dismissed: parsed.dismissed === true
    };
  } catch {
    return null;
  }
}

function writeSignal(marketId, record) {
  try {
    localStorage.setItem(SIGNAL_KEY(String(marketId || '')), JSON.stringify(record));
  } catch {
    // Quota / privacy-mode failures must never break the UI.
  }
}

function snapshotOf(response) {
  if (!response || typeof response !== 'object') return null;
  const head = String(response.action_summary || response.regime_text || '');
  return { bull: response.regime_bull === true, head };
}

// Recommendation amounts (`amt=…` in the action token) follow the portfolio
// value, so they change on every sync/DCA edit without any signal change.
// Compare the token with the amounts stripped; the raw head is still stored so
// the banner can display it.
function signalSignature(head) {
  return String(head || '').replace(/\|?amt=[^|\]]*/g, '');
}

// Persist the latest signal baseline: { ts, bull: regime_bull, head: action_summary||regime_text }.
// Raw (undecoded) token strings are stored so comparisons stay locale-independent.
// A `dismissed` marker survives re-records of the SAME state (dismissing once
// keeps a repeated identical run quiet) and is cleared once the state changes.
export function recordSignal(marketId, response) {
  const snap = snapshotOf(response);
  if (!snap) return;
  const stored = readSignal(marketId);
  const unchanged = stored && stored.bull === snap.bull && signalSignature(stored.head) === signalSignature(snap.head);
  writeSignal(marketId, {
    ts: Date.now(),
    bull: snap.bull,
    head: snap.head,
    ...(unchanged && stored.dismissed ? { dismissed: true } : {})
  });
}

// Compare the incoming response against the stored baseline.
// -> { changed, prevTs, from, to } | null (no stored baseline / suppressed).
export function checkSignal(marketId, response) {
  const stored = readSignal(marketId);
  const snap = snapshotOf(response);
  if (!stored || !snap) return null;
  const changed = stored.bull !== snap.bull || signalSignature(stored.head) !== signalSignature(snap.head);
  if (!changed && stored.dismissed) return null; // user closed the banner; stay quiet until it changes again
  return { changed, prevTs: stored.ts, from: stored.head, to: snap.head };
}

// Dismiss the current banner: mark the stored baseline as seen so an
// unchanged signal stops alerting (a real change still alerts).
export function dismissSignal(marketId) {
  const stored = readSignal(marketId);
  if (!stored) return;
  writeSignal(marketId, { ts: stored.ts, bull: stored.bull, head: stored.head, dismissed: true });
}

// --- Phase 96C: server snapshot path (manual-sync signals/latest.json) -------
// The seen-marker stores the snapshot `ts` string: one alert per server-side
// change per browser; dismissing persists until a NEWER snapshot ts appears.
// Local Phase 95 baseline above stays the offline fallback, untouched.

const SERVER_KEY = (marketId) => `rq_signal_srv_${marketId}`;

function readServerSeen(marketId) {
  try {
    return localStorage.getItem(SERVER_KEY(String(marketId || ''))) || '';
  } catch {
    return '';
  }
}

export function dismissServerSignal(marketId, ts) {
  try {
    localStorage.setItem(SERVER_KEY(String(marketId || '')), String(ts || ''));
  } catch {
    // Quota / privacy-mode failures must never break the UI.
  }
}

// Compare a per-market server snapshot against the seen-ts marker.
// -> { changed, server, ts, prevTs, from, to, head, currency } | null.
export function checkServerSignal(marketId, snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || snapshot.changed !== true) return null;
  const ts = String(snapshot.ts || '');
  if (!ts || readServerSeen(marketId) === ts) return null;
  const set = Array.isArray(snapshot.set) ? snapshot.set.map(String) : [];
  const prev = Array.isArray(snapshot.prev_set) ? snapshot.prev_set.map(String) : [];
  return {
    changed: true,
    server: true,
    ts,
    prevTs: String(snapshot.prev_ts || ''),
    from: prev.join(', ') || '—',
    to: set.join(', ') || '—',
    head: String(snapshot.action_summary || ''),
    currency: String(snapshot.currency || '')
  };
}

const X_CIRCLE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-5 shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/></svg>';
const INFO_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-5 shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>';

export function bannerHtml(diff, ctx) {
  if (!diff || !diff.changed) return '';
  const t = ctx?.t || ((k) => k);
  const esc = (s) => (typeof ctx?.escapeHtml === 'function' ? ctx.escapeHtml(s) : String(s ?? ''));
  const decode = (s) => (typeof ctx?.decodeTokens === 'function' ? ctx.decodeTokens(String(s ?? '')) : String(s ?? ''));
  const from = decode(diff.from);
  const to = decode(diff.to);
  const since = Number.isFinite(Number(diff.prevTs)) && Number(diff.prevTs) > 0
    ? `<div class="text-xs text-base-content/70">${esc(t('alerts.since', { date: new Date(Number(diff.prevTs)).toLocaleDateString(typeof ctx?.localeTag === 'function' ? ctx.localeTag() : undefined) }))}</div>`
    : '';
  return `
  <div role="alert" class="alert alert-info">
    ${INFO_ICON}
    <div class="min-w-0">
      <div class="text-sm font-bold">${esc(t('alerts.changed'))}</div>
      <div class="text-xs break-words">${esc(from)} &rarr; ${esc(to)}</div>
      ${since}
    </div>
    <button type="button" data-alert-dismiss class="btn btn-sm btn-circle btn-ghost self-start" aria-label="${esc(t('alerts.dismiss'))}">${X_CIRCLE_ICON}</button>
  </div>`;
}

// Server-snapshot banner (Phase 96C): same DaisyUI alert style as bannerHtml,
// with a "server" tag, set from -> to, the decoded action line (amounts
// formatted from the SNAPSHOT's native currency via ctx.fmtMoney), and the
// snapshot timestamp so staleness between manual syncs is visible.
export function serverBannerHtml(diff, ctx) {
  if (!diff || !diff.changed) return '';
  const t = ctx?.t || ((k) => k);
  const esc = (s) => (typeof ctx?.escapeHtml === 'function' ? ctx.escapeHtml(s) : String(s ?? ''));
  const decode = (text) => {
    const pre = String(text ?? '').replace(/\[\[@@(eng\.(?:daily|crypto)\.actionItem)\|([^\]]*)\]\]/g, (_m, key, raw) => {
      const params = {};
      for (const pair of raw.split(/[|,]/)) {
        const eq = pair.indexOf('=');
        if (eq > 0) params[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
      if (typeof ctx?.fmtMoney === 'function' && diff.currency) {
        params.amt = ctx.fmtMoney(Number(params.amt), diff.currency);
      }
      return t(key, params);
    });
    return typeof ctx?.decodeTokens === 'function' ? ctx.decodeTokens(pre) : pre;
  };
  const since = diff.ts
    ? `<div class="text-xs text-base-content/70">${esc(t('alerts.serverSince', { date: new Date(diff.ts).toLocaleString(typeof ctx?.localeTag === 'function' ? ctx.localeTag() : undefined) }))}</div>`
    : '';
  return `
  <div role="alert" class="alert alert-info">
    ${INFO_ICON}
    <div class="min-w-0">
      <div class="text-sm font-bold">${esc(t('alerts.serverChanged'))} <span class="badge badge-sm badge-ghost ml-1">${esc(t('alerts.serverTag'))}</span></div>
      <div class="text-xs break-words">${esc(diff.from)} &rarr; ${esc(diff.to)}</div>
      <div class="text-xs break-words">${esc(decode(diff.head))}</div>
      ${since}
    </div>
    <button type="button" data-alert-dismiss="server" data-srv-ts="${esc(diff.ts)}" class="btn btn-sm btn-circle btn-ghost self-start" aria-label="${esc(t('alerts.dismiss'))}">${X_CIRCLE_ICON}</button>
  </div>`;
}
