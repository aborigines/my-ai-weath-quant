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
  // Basket order = chip order filtered to selected chips.
  const ordered = [];
  container.querySelectorAll('[data-basket-chip][data-selected="1"]').forEach((chip) => {
    ordered.push(chip.dataset.basketChip);
  });
  if (ordered.length > 0 || container.querySelector('[data-basket-chip]')) next.assets = ordered;
  next.top_k = Math.min(Math.max(1, next.top_k), Math.max(1, ordered.length));
  return next;
}


export function renderControls(container, ctx) {
  const { t, markets, activeMarketId, settings, onChange, onMarketChange, onBasketToggle } = ctx;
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
  const assetIds = (market.assets || []).map((a) => a.id);
  const selected = new Set(settings.assets || []);
  const orderedChips = [
    ...(settings.assets || []).filter((id) => assetIds.includes(id)),
    ...assetIds.filter((id) => !selected.has(id))
  ];
  const assetById = new Map((market.assets || []).map((a) => [a.id, a]));
  const trig = settings.trigger_mode === 'calendar' ? 'calendar' : 'signal';
  container.dataset.triggerMode = trig;


  const CHIP_BASE = 'inline-flex items-center gap-1 cursor-grab select-none rounded-box border px-2.5 py-1 text-xs font-semibold';
  const CHIP_ON = 'border-primary bg-primary text-primary-content';
  const CHIP_OFF = 'border-base-300 bg-base-200 text-base-content';
  const totalSelected = assetIds.filter((id) => selected.has(id)).length;
  let selSeq = 0;
  const chips = orderedChips
    .map((id) => {
      const asset = assetById.get(id) || {};
      const isSel = selected.has(id);
      if (isSel) selSeq += 1;
      const seq = selSeq;
      const role = asset.role_key ? t(asset.role_key) : '';
      return `<div draggable="true" data-basket-chip="${escapeHtml(id)}" data-selected="${isSel ? 1 : 0}" title="${escapeHtml(role)}"
        class="${CHIP_BASE} ${isSel ? CHIP_ON : CHIP_OFF}">
        <span data-chip-num class="rq-seq bg-base-100 text-base-content ${isSel ? '' : 'hidden'}">${seq}</span>
        <span>${escapeHtml(id)}</span>
        <span data-chip-moves class="inline-flex items-center -mr-1 ${isSel ? '' : 'hidden'}"><button type="button" data-chip-move="-1" class="btn btn-xs btn-ghost btn-circle p-0" aria-label="Move left" ${isSel && seq > 1 ? '' : 'disabled'}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-3 shrink-0" aria-hidden="true"><path d="m14 8l-4 4l4 4"/></svg></button><button type="button" data-chip-move="1" class="btn btn-xs btn-ghost btn-circle p-0" aria-label="Move right" ${isSel && seq < totalSelected ? '' : 'disabled'}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-3 shrink-0" aria-hidden="true"><path d="m10 16l4-4l-4-4"/></svg></button></span>
      </div>`;
    })
    .join('');

  // Collapsed-state preview: first 3 chips (non-interactive spans, shown in
  // the summary only while folded; the real chips in the body stay unique).
  const basketPreview = orderedChips
    .slice(0, 3)
    .map((id) => `<span class="inline-flex items-center rounded-box border px-2 py-0.5 text-xs font-semibold ${selected.has(id) ? CHIP_ON : CHIP_OFF}">${escapeHtml(id)}</span>`)
    .join('');

  const maxTopK = Math.max(1, (settings.assets || []).filter((id) => assetIds.includes(id)).length);
  const clampedTopK = Math.min(Math.max(1, settings.top_k || 1), maxTopK);
  const topKOptions = Array.from({ length: maxTopK }, (_v, i) => i + 1)
    .map((n) => `<option value="${n}" ${clampedTopK === n ? 'selected' : ''}>${n === 1 ? 'Top-1' : `Top-${n}`}</option>`)
    .join('');

  const INFO_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-3.5 shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>';
  const infoBtn = (topic) => `<button type="button" data-info-topic="${topic}" class="btn btn-circle btn-ghost p-0 w-5 h-5 min-h-5 shrink-0 text-base-content/60" aria-label="${escapeHtml(t('ctrl.infoAria'))}">${INFO_ICON}</button>`;

  container.innerHTML = `
    <div class="flex flex-col gap-3">
      <label class="flex flex-col gap-1 min-w-0">
        <div class="flex items-center gap-1"><span class="text-xs font-bold uppercase tracking-wider text-base-content/70 truncate">${escapeHtml(t('ctrl.market'))}</span>${infoBtn('market')}</div>
        <select id="rq-market" class="select select-sm w-full font-semibold">${marketOptions}</select>
      </label>

      <div class="border-t border-base-300 pt-3">
        <details id="rq-basket-details"${settings.basket_open === false ? '' : ' open'}>
          <summary class="text-xs font-bold uppercase tracking-wider text-base-content/70 cursor-pointer select-none flex flex-wrap items-center gap-1"><span class="truncate">${escapeHtml(t('ctrl.basket'))}</span>${infoBtn('basket')}<span class="rq-basket-chevron btn btn-sm btn-circle btn-ghost p-0 ml-auto shrink-0 pointer-events-none" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="size-4 shrink-0" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span><span class="rq-basket-preview inline-flex flex-wrap items-center gap-1 min-w-0">${basketPreview}</span></summary>
          <div class="flex flex-col gap-1.5 mt-1.5">
            <div id="rq-basket" class="flex flex-wrap gap-1.5">${chips}</div>
          </div>
        </details>
      </div>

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
            <input id="rq-start" type="month" value="${escapeHtml(settings.start_ym || '')}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.endYm'))}</span>
            <input id="rq-end" type="month" value="${escapeHtml(settings.end_ym || '')}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.monthlyDca'))}</span>
            <input id="rq-dca" type="number" step="any" min="0" value="${Math.round(Number(settings.monthly_dca) * 100) / 100}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          ${market.allow_fee_override === false ? '' : `
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.buyFee'))}</span>
            <input id="rq-buyfee" type="number" step="0.0005" min="0" value="${settings.buy_fee}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.sellFee'))}</span>
            <input id="rq-sellfee" type="number" step="0.0005" min="0" value="${settings.sell_fee}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-xs font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.mgmtFee'))}</span>
            <input id="rq-mgmtfee" type="number" step="0.0005" min="0" value="${settings.mgmt_fee_yr}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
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

    // Basket fold/unfold persists per market without triggering an engine
    // recompute or a controls re-render (folding changes no inputs). The
    // lastOpen guard also skips the synthetic toggle some browsers queue
    // when the open attribute is present at parse time.
    const basketDetails = container.querySelector('#rq-basket-details');
    let basketOpen = settings.basket_open !== false;
    basketDetails?.addEventListener('toggle', (e) => {
      if (e.target.open === basketOpen) return;
      basketOpen = e.target.open;
      onBasketToggle?.(market.id, e.target.open);
    });

    const infoTopics = {
      market: () => ({ title: t('ctrl.market'), html: `<p>${escapeHtml(t(market.desc_key))} (${escapeHtml(market.currency)})</p><p>${escapeHtml(t('ctrl.marketHint'))}</p>` }),
      basket: () => ({ title: t('ctrl.basket'), html: `<p>${escapeHtml(t('ctrl.basketInfo'))}</p><ul class="list-disc pl-5 flex flex-col gap-1"><li>${escapeHtml(t('ctrl.basketInfoSelect'))}</li><li>${escapeHtml(t('ctrl.basketInfoOrder'))}</li><li>${escapeHtml(t('ctrl.basketInfoReorder'))}</li><li>${escapeHtml(t('ctrl.basketInfoFold'))}</li></ul>` }),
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

    // Basket: click toggles selection; drag reorders chips.
    // Sequence numbers are renumbered in place (no full
    // controls rebuild) so toggling/reordering never flashes the panel.
    const basket = container.querySelector('#rq-basket');
    const renumberBasket = () => {
      const allChips = [...(basket?.querySelectorAll('[data-basket-chip]') || [])];
      const totalSelectedNow = allChips.filter((c) => c.dataset.selected === '1').length;
      let n = 0;
      allChips.forEach((chip) => {
        const isSel = chip.dataset.selected === '1';
        if (isSel) n += 1;
        const numEl = chip.querySelector('[data-chip-num]');
        if (numEl) {
          numEl.textContent = `${n}`;
          numEl.classList.toggle('hidden', !isSel);
        }
        const moves = chip.querySelector('[data-chip-moves]');
        if (moves) {
          moves.classList.toggle('hidden', !isSel);
          const [leftBtn, rightBtn] = moves.querySelectorAll('[data-chip-move]');
          if (leftBtn) leftBtn.disabled = !(isSel && n > 1);
          if (rightBtn) rightBtn.disabled = !(isSel && n < totalSelectedNow);
        }
      });
      const topkSel = container.querySelector('#rq-topk');
      if (topkSel) {
        const maxK = Math.max(1, n);
        const cur = Math.min(Math.max(1, parseInt(topkSel.value || '1', 10)), maxK);
        topkSel.innerHTML = Array.from({ length: maxK }, (_v, i) => i + 1)
          .map((k) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${k === 1 ? 'Top-1' : `Top-${k}`}</option>`)
          .join('');
      }
    };
    let dragId = null;
    basket?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-chip-move]');
      if (!btn || btn.disabled) return;
      const chip = btn.closest('[data-basket-chip]');
      if (!chip || !basket.contains(chip)) return;
      const dir = Number(btn.dataset.chipMove);
      const chips = [...basket.querySelectorAll('[data-basket-chip]')];
      const idx = chips.indexOf(chip);
      let target = null;
      if (dir < 0) {
        for (let i = idx - 1; i >= 0; i--) { if (chips[i].dataset.selected === '1') { target = chips[i]; break; } }
      } else {
        for (let i = idx + 1; i < chips.length; i++) { if (chips[i].dataset.selected === '1') { target = chips[i]; break; } }
      }
      if (!target) return;
      if (dir < 0) basket.insertBefore(chip, target);
      else basket.insertBefore(chip, target.nextSibling);
      renumberBasket();
      fireChange();
    });
    basket?.querySelectorAll('[data-basket-chip]').forEach((chip) => {
      chip.addEventListener('click', (e) => {
        if (e.target.closest('[data-chip-move]')) return;
        chip.dataset.selected = chip.dataset.selected === '1' ? '0' : '1';
        chip.className = `${CHIP_BASE} ${chip.dataset.selected === '1' ? CHIP_ON : CHIP_OFF}`;
        renumberBasket();
        fireChange();
      });
      chip.addEventListener('dragstart', (e) => {
        dragId = chip.dataset.basketChip;
        chip.classList.add('opacity-50');
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });
      chip.addEventListener('dragend', () => chip.classList.remove('opacity-50'));
      chip.addEventListener('dragover', (e) => {
        if (!dragId || dragId === chip.dataset.basketChip) return;
        e.preventDefault();
        chip.classList.add('ring-2', 'ring-primary');
      });
      chip.addEventListener('dragleave', () => chip.classList.remove('ring-2', 'ring-primary'));
      chip.addEventListener('drop', (e) => {
        e.preventDefault();
        chip.classList.remove('ring-2', 'ring-primary');
        if (!dragId || dragId === chip.dataset.basketChip) return;
        const from = basket.querySelector(`[data-basket-chip="${CSS.escape(dragId)}"]`);
        if (!from) return;
        if (from.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING) {
          basket.insertBefore(from, chip.nextSibling);
        } else {
          basket.insertBefore(from, chip);
        }
        dragId = null;
        renumberBasket();
        fireChange();
      });
    });

    return market;
  }
