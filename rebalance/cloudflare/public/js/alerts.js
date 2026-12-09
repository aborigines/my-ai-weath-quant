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

// Persist the latest signal baseline: { ts, bull: regime_bull, head: action_summary||regime_text }.
// Raw (undecoded) token strings are stored so comparisons stay locale-independent.
// A `dismissed` marker survives re-records of the SAME state (dismissing once
// keeps a repeated identical run quiet) and is cleared once the state changes.
export function recordSignal(marketId, response) {
  const snap = snapshotOf(response);
  if (!snap) return;
  const stored = readSignal(marketId);
  const unchanged = stored && stored.bull === snap.bull && stored.head === snap.head;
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
  const changed = stored.bull !== snap.bull || stored.head !== snap.head;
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
