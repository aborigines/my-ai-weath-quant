// Wealth Rebalance - unified multi-market controls driven by config/markets.json.

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function numValue(el, fallback) {
  const v = parseFloat(el?.value);
  return Number.isFinite(v) ? v : fallback;
}

export function collectSettings(container, market, settings) {
  const get = (id) => container.querySelector(`#${id}`);
  const next = { ...settings };
  next.capital = Math.max(10, numValue(get('rq-capital'), next.capital));
  next.top_k = Math.max(1, Math.round(numValue(get('rq-topk'), next.top_k)));
  next.rebal_days = Math.min(365, Math.max(1, Math.round(numValue(get('rq-rebal'), next.rebal_days))));
  next.signal_buffer_pct = Math.min(25, Math.max(0, numValue(get('rq-buffer'), next.signal_buffer_pct)));
  next.start_ym = get('rq-start')?.value?.trim() || '';
  next.end_ym = get('rq-end')?.value?.trim() || '';
  next.monthly_dca = Math.max(0, numValue(get('rq-dca'), next.monthly_dca));
  if (market.allow_fee_override !== false) {
    next.buy_fee = Math.max(0, numValue(get('rq-buyfee'), next.buy_fee));
    next.sell_fee = Math.max(0, numValue(get('rq-sellfee'), next.sell_fee));
    next.mgmt_fee_yr = Math.max(0, numValue(get('rq-mgmtfee'), next.mgmt_fee_yr));
  }
  const trig = container.dataset.triggerMode || next.trigger_mode;
  if (trig === 'signal' || trig === 'calendar') next.trigger_mode = trig;
  // Phase 99: the basket selector is gone — every asset in the market is active,
  // so Top-K is capped by the market's asset count.
  next.top_k = Math.min(Math.max(1, next.top_k), Math.max(1, (market.assets || []).length));
  return next;
}


export function renderControls(container, ctx) {
  const { t, markets, activeMarketId, settings, onChange, onMarketChange } = ctx;
  const market = markets.find((m) => m.id === activeMarketId) || markets[0];
  if (!market) {
    container.innerHTML = `<p class="text-sm text-error">${escapeHtml(t('ctrl.emptyBasket'))}</p>`;
    return null;
  }
  const marketOptions = ['fund', 'crypto']
    .map((type) => {
      const group = t(type === 'crypto' ? 'crypto.group' : 'fund.group');
      const items = markets.filter((m) => m.type === type);
      const regions = [...new Set(items.map((m) => m.region))];
      return regions
        .map((region) => {
          const regionLabel = t(`region.${String(region).toLowerCase()}`);
          const options = items
            .filter((m) => m.region === region)
            .map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === market.id ? 'selected' : ''}>${escapeHtml(t(m.name_key))}</option>`)
            .join('');
          return `<optgroup label="${escapeHtml(group)} / ${escapeHtml(regionLabel)}">${options}</optgroup>`;
        })
        .join('');
    })
    .join('');
  const trig = settings.trigger_mode === 'calendar' ? 'calendar' : 'signal';
  container.dataset.triggerMode = trig;

  const maxTopK = Math.max(1, (market.assets || []).length);
  const clampedTopK = Math.min(Math.max(1, settings.top_k || 1), maxTopK);
  const topKOptions = Array.from({ length: maxTopK }, (_v, i) => i + 1)
    .map((n) => `<option value="${n}" ${clampedTopK === n ? 'selected' : ''}>${n === 1 ? 'Top-1' : `Top-${n}`}</option>`)
    .join('');

  const INFO_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-3.5 shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>';
  const infoBtn = (topic) => `<button type="button" data-info-topic="${topic}" class="btn btn-circle btn-ghost p-0 w-5 h-5 min-h-5 shrink-0 text-base-content" aria-label="${escapeHtml(t('ctrl.infoAria'))}">${INFO_ICON}</button>`;

  container.innerHTML = `
    <div class="flex flex-col gap-3">
      <label class="flex flex-col gap-1 min-w-0">
        <div class="flex items-center gap-1"><span class="text-xs font-bold uppercase tracking-wider text-base-content/70 truncate">${escapeHtml(t('ctrl.market'))}</span>${infoBtn('market')}</div>
        <select id="rq-market" class="select select-sm w-full font-semibold">${marketOptions}</select>
      </label>

      <div class="flex flex-col gap-2 border-t border-base-300 pt-3">
        <div class="flex items-center gap-1">
          <span class="text-xs font-bold uppercase tracking-wider text-base-content/70">${escapeHtml(t('ctrl.triggerMode'))}</span>
          ${infoBtn('trigger')}
        </div>
        <div class="join w-full" role="group">
          <button type="button" data-trig="signal" class="btn btn-sm join-item flex-1 ${trig === 'signal' ? 'btn-primary' : 'btn-outline'}">${escapeHtml(t('ctrl.trigSignal'))}</button>
          <button type="button" data-trig="calendar" class="btn btn-sm join-item flex-1 ${trig === 'calendar' ? 'btn-primary' : 'btn-outline'}">${escapeHtml(t('ctrl.trigCalendar'))}</button>
        </div>
        <div id="rq-trig-signal-fields" class="${trig === 'signal' ? '' : 'hidden'}">
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.signalBuffer'))}</span>
            <input id="rq-buffer" type="number" step="0.5" min="0" max="25" value="${settings.signal_buffer_pct}" class="input input-sm w-full font-semibold mono-num" />
          </label>
        </div>
        <div id="rq-trig-calendar-fields" class="${trig === 'calendar' ? '' : 'hidden'}">
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.rebalDays'))}</span>
            <input id="rq-rebal" type="number" step="1" min="1" max="365" value="${settings.rebal_days}" class="input input-sm w-full font-semibold mono-num" />
          </label>
        </div>
      </div>

      <div class="flex flex-col gap-2.5 border-t border-base-300 pt-3">
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-1 min-w-0">
            <div class="flex items-center gap-1"><span id="rq-capital-label" class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.capital'))} (${ctx.displayCurrency === 'THB' ? '฿' : '$'})</span>${infoBtn('capital')}</div>
            <input id="rq-capital" type="number" step="any" min="10" value="${Math.round(Number(settings.capital) * 100) / 100}" class="input input-sm w-full font-semibold mono-num" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <div class="flex items-center gap-1"><span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.topK'))}</span>${infoBtn('topk')}</div>
            <select id="rq-topk" class="select select-sm w-full font-semibold">${topKOptions}</select>
          </label>
        </div>
      </div>

      <div class="rounded-box border border-base-300 bg-base-200 px-3 py-2">
        <div class="flex items-start gap-1">
          <details id="rq-advanced" class="flex-1 min-w-0"${trig === 'calendar' ? ' open' : ''}>
            <summary class="text-xs font-bold cursor-pointer select-none flex items-center gap-1">${escapeHtml(t('ctrl.advanced'))}${infoBtn('advanced')}</summary>
        <div class="grid grid-cols-2 gap-2 mt-2">
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.startYm'))}</span>
            <input id="rq-start" type="month" value="${escapeHtml(settings.start_ym || '')}" class="input input-sm w-full font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.endYm'))}</span>
            <input id="rq-end" type="month" value="${escapeHtml(settings.end_ym || '')}" class="input input-sm w-full font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.monthlyDca'))}</span>
            <input id="rq-dca" type="number" step="any" min="0" value="${Math.round(Number(settings.monthly_dca) * 100) / 100}" class="input input-sm w-full font-semibold" />
          </label>
          ${market.allow_fee_override === false ? '' : `
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.buyFee'))}</span>
            <input id="rq-buyfee" type="number" step="0.0005" min="0" value="${settings.buy_fee}" class="input input-sm w-full font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.sellFee'))}</span>
            <input id="rq-sellfee" type="number" step="0.0005" min="0" value="${settings.sell_fee}" class="input input-sm w-full font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.mgmtFee'))}</span>
            <input id="rq-mgmtfee" type="number" step="0.0005" min="0" value="${settings.mgmt_fee_yr}" class="input input-sm w-full font-semibold" />
          </label>`}
        </div>
          </details>
        </div>
      </div>
      <dialog id="rq-info-modal" class="modal">
        <div class="modal-box">
          <h3 id="rq-info-title" class="font-bold text-base"></h3>
          <div id="rq-info-body" class="py-2 flex flex-col gap-2 text-sm"></div>
          <div class="modal-action">
            <form method="dialog"><button class="btn btn-sm">OK</button></form>
          </div>
        </div>
        <form method="dialog" class="modal-backdrop"><button aria-label="close">close</button></form>
      </dialog>
    `;

    const fireChange = () => onChange(market.id, collectSettings(container, market, settings));

    container.querySelector('#rq-market')?.addEventListener('change', (e) => {
      const next = markets.find((m) => m.id === e.target.value);
      if (next) onMarketChange(next.type, next.id);
    });

    const infoTopics = {
      market: () => ({ title: t('ctrl.market'), html: `<p>${escapeHtml(t(market.desc_key))} (${escapeHtml(market.currency)})</p><p>${escapeHtml(t('ctrl.marketHint'))}</p>` }),
      trigger: () => ({ title: t('ctrl.triggerMode'), html: `<p><span class="badge badge-primary font-bold mr-1">${escapeHtml(t('ctrl.trigSignal'))}</span>${escapeHtml(t('ctrl.trigSignalHint'))}</p><p><span class="badge badge-secondary font-bold mr-1">${escapeHtml(t('ctrl.trigCalendar'))}</span>${escapeHtml(t('ctrl.trigCalendarHint'))}</p>` }),
      capital: () => ({ title: t('ctrl.capital'), html: `<p>${escapeHtml(t('ctrl.capitalInfo'))}</p>` }),
      topk: () => ({ title: t('ctrl.topK'), html: `<p>${escapeHtml(t('ctrl.topKInfo'))}</p>` }),
      advanced: () => ({ title: t('ctrl.advanced'), html: `<p>${escapeHtml(t('ctrl.advancedInfo'))}</p><ul class="list-disc pl-5 flex flex-col gap-1"><li>${escapeHtml(t('ctrl.advancedInfoRange'))}</li><li>${escapeHtml(t('ctrl.advancedInfoDca'))}</li><li>${escapeHtml(t('ctrl.advancedInfoFees'))}</li></ul>` })
    };
    const showInfo = (topic) => {
      const make = infoTopics[topic];
      const dlg = container.querySelector('#rq-info-modal');
      if (!make || !dlg) return;
      const { title, html } = make();
      const titleEl = dlg.querySelector('#rq-info-title');
      const bodyEl = dlg.querySelector('#rq-info-body');
      if (titleEl) titleEl.textContent = title;
      if (bodyEl) bodyEl.innerHTML = html;
      dlg.showModal();
    };
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-info-topic]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      showInfo(btn.dataset.infoTopic);
    });
    container.querySelectorAll('[data-trig]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modeChanged = container.dataset.triggerMode !== btn.dataset.trig;
        container.dataset.triggerMode = btn.dataset.trig;
        const adv = container.querySelector('#rq-advanced');
        if (adv && modeChanged) adv.open = btn.dataset.trig === 'calendar';
        container.querySelector('#rq-trig-signal-fields')?.classList.toggle('hidden', btn.dataset.trig !== 'signal');
        container.querySelector('#rq-trig-calendar-fields')?.classList.toggle('hidden', btn.dataset.trig !== 'calendar');
        container.querySelectorAll('[data-trig]').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('btn-primary', active);
          b.classList.toggle('btn-outline', !active);
        });
        fireChange();
      });
    });


    container.addEventListener('change', (e) => {
      if (e.target.closest('#rq-market, [data-trig]')) return;
      fireChange();
    });


    return market;
  }
