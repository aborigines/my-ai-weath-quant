// Rebalance Quant v2 - symmetric Fund/Crypto controls driven by config/markets.json.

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

export function marketsForType(markets, type) {
  return markets.filter((m) => m.type === type);
}

export function regionsForMarkets(markets) {
  const seen = [];
  for (const m of markets) if (m.region && !seen.includes(m.region)) seen.push(m.region);
  return seen;
}

export function collectSettings(container, market, settings) {
  const get = (id) => container.querySelector(`#${id}`);
  const next = { ...settings };
  next.capital = Math.max(10, numValue(get('rq-capital'), next.capital));
  next.top_k = Math.max(1, Math.round(numValue(get('rq-topk'), next.top_k)));
  next.target_daily = Math.max(1, numValue(get('rq-target'), next.target_daily));
  next.rebal_days = Math.min(365, Math.max(1, Math.round(numValue(get('rq-rebal'), next.rebal_days))));
  next.signal_buffer_pct = Math.min(25, Math.max(0, numValue(get('rq-buffer'), next.signal_buffer_pct)));
  const cashEl = get('rq-cash');
  if (cashEl?.value) next.cash_fund = cashEl.value;
  const orderEl = get('rq-order');
  if (orderEl?.value) next.order_mode = orderEl.value;
  const altEl = get('rq-alt');
  if (altEl) next.use_alt_codes = altEl.checked;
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
  return next;
}

function applyPreset(settings, preset) {
  const cfg = preset.cfg || preset.settings || preset.config || {};
  return { ...settings, ...cfg };
}

export function renderControls(container, ctx) {
  const { t, markets, tabType, activeMarketId, settings, onChange, onMarketChange } = ctx;
  const typed = marketsForType(markets, tabType);
  const market = typed.find((m) => m.id === activeMarketId) || typed[0];
  if (!market) {
    container.innerHTML = `<p class="text-sm text-error">${escapeHtml(t('ctrl.emptyBasket'))}</p>`;
    return null;
  }
  const regions = regionsForMarkets(typed);
  const inRegion = typed.filter((m) => m.region === market.region);
  const assetIds = (market.assets || []).map((a) => a.id);
  const selected = new Set(settings.assets || []);
  const orderedChips = [
    ...(settings.assets || []).filter((id) => assetIds.includes(id)),
    ...assetIds.filter((id) => !selected.has(id))
  ];
  const assetById = new Map((market.assets || []).map((a) => [a.id, a]));
  const trig = settings.trigger_mode === 'calendar' ? 'calendar' : 'signal';
  container.dataset.triggerMode = trig;

  const presetButtons = (market.presets || []).length
    ? market.presets
        .map((p, i) => {
          const label = p.title_key || p.name_key ? t(p.title_key || p.name_key) : p.id || `#${i + 1}`;
          return `<button type="button" class="btn btn-xs btn-outline" data-preset-idx="${i}">${escapeHtml(label)}</button>`;
        })
        .join('')
    : `<span class="text-xs text-base-content/60">${escapeHtml(t('ctrl.noPresets'))}</span>`;

  const chips = orderedChips
    .map((id) => {
      const asset = assetById.get(id) || {};
      const isSel = selected.has(id);
      const role = asset.role_key ? t(asset.role_key) : '';
      return `<div draggable="true" data-basket-chip="${escapeHtml(id)}" data-selected="${isSel ? 1 : 0}" title="${escapeHtml(role)}"
        class="cursor-grab select-none rounded-lg border px-2 py-1 text-xs font-semibold ${isSel ? 'border-primary bg-primary/15 text-primary-content bg-primary text-white' : 'border-base-300 bg-base-100 text-base-content/60'}">
        ${escapeHtml(id)}${role ? `<span class="block text-[10px] font-normal opacity-80">${escapeHtml(role)}</span>` : ''}
      </div>`;
    })
    .join('');

  const cashOptions = (market.cash_options || [])
    .map((c) => `<option value="${escapeHtml(c.id)}" ${settings.cash_fund === c.id ? 'selected' : ''}>${escapeHtml(t(c.label_key || 'ctrl.cashFund'))}</option>`)
    .join('');

  const topKOptions = Array.from({ length: Math.max(1, assetIds.length) }, (_v, i) => i + 1)
    .map((n) => `<option value="${n}" ${settings.top_k === n ? 'selected' : ''}>${n === 1 ? 'Top-1' : `Top-${n}`}</option>`)
    .join('');

  container.innerHTML = `
    <div class="flex flex-col gap-3">
      <div class="grid grid-cols-2 gap-2">
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.region'))}</span>
          <select id="rq-region" class="select select-sm select-bordered w-full bg-base-200/70 font-semibold">
            ${regions.map((r) => `<option value="${escapeHtml(r)}" ${market.region === r ? 'selected' : ''}>${escapeHtml(t(market.region_key && inRegion.length ? `region.${String(r).toLowerCase()}` : r))}</option>`).join('')}
          </select>
        </label>
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.market'))}</span>
          <select id="rq-market" class="select select-sm select-bordered w-full bg-base-200/70 font-semibold">
            ${inRegion.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === market.id ? 'selected' : ''}>${escapeHtml(t(m.name_key))}</option>`).join('')}
          </select>
        </label>
      </div>
      <p class="text-[11px] text-base-content/60 -mt-1">${escapeHtml(t(market.desc_key))}</p>

      <div class="flex flex-col gap-1">
        <span class="text-[11px] font-semibold text-base-content/70">${escapeHtml(t('ctrl.presets'))}</span>
        <div class="flex flex-wrap gap-1.5">${presetButtons}</div>
      </div>

      <div class="flex flex-col gap-1">
        <span class="text-[11px] font-semibold text-base-content/70">${escapeHtml(t('ctrl.basket'))}</span>
        <div id="rq-basket" class="flex flex-wrap gap-1.5">${chips}</div>
        <span class="text-[10px] text-base-content/50">${escapeHtml(t('ctrl.basketHint'))}</span>
      </div>

      <div class="flex flex-col gap-1">
        <span class="text-[11px] font-semibold text-base-content/70">${escapeHtml(t('ctrl.triggerMode'))}</span>
        <div class="join w-full" role="group">
          <button type="button" data-trig="signal" class="btn btn-sm join-item flex-1 ${trig === 'signal' ? 'btn-primary' : 'btn-outline'}">${escapeHtml(t('ctrl.trigSignal'))}</button>
          <button type="button" data-trig="calendar" class="btn btn-sm join-item flex-1 ${trig === 'calendar' ? 'btn-primary' : 'btn-outline'}">${escapeHtml(t('ctrl.trigCalendar'))}</button>
        </div>
        <div id="rq-trig-signal-fields" class="${trig === 'signal' ? '' : 'hidden'}">
          <label class="flex flex-col gap-1 min-w-0 mt-1">
            <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.signalBuffer'))}</span>
            <input id="rq-buffer" type="number" step="0.5" min="0" max="25" value="${settings.signal_buffer_pct}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
        </div>
        <div id="rq-trig-calendar-fields" class="${trig === 'calendar' ? '' : 'hidden'}">
          <label class="flex flex-col gap-1 min-w-0 mt-1">
            <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.rebalDays'))}</span>
            <input id="rq-rebal" type="number" step="1" min="1" max="365" value="${settings.rebal_days}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.capital'))}</span>
          <input id="rq-capital" type="number" step="any" min="10" value="${settings.capital}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
        </label>
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.topK'))}</span>
          <select id="rq-topk" class="select select-sm select-bordered w-full bg-base-200/70 font-semibold">${topKOptions}</select>
        </label>
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.cashFund'))}</span>
          <select id="rq-cash" class="select select-sm select-bordered w-full bg-base-200/70 font-semibold">${cashOptions}</select>
        </label>
        <label class="flex flex-col gap-1 min-w-0">
          <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.targetDaily'))}</span>
          <input id="rq-target" type="number" step="any" min="1" value="${settings.target_daily}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
        </label>
        <label class="flex flex-col gap-1 min-w-0 col-span-2">
          <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.orderMode'))}</span>
          <select id="rq-order" class="select select-sm select-bordered w-full bg-base-200/70 font-semibold">
            <option value="momentum" ${settings.order_mode === 'momentum' ? 'selected' : ''}>${escapeHtml(t('ctrl.orderMomentum'))}</option>
            <option value="startfirst" ${settings.order_mode === 'startfirst' ? 'selected' : ''}>${escapeHtml(t('ctrl.orderStartFirst'))}</option>
            <option value="sequence" ${settings.order_mode === 'sequence' ? 'selected' : ''}>${escapeHtml(t('ctrl.orderSequence'))}</option>
          </select>
        </label>
      </div>

      ${market.allow_alt_code_toggle ? `
      <label class="flex items-center justify-between gap-2 h-9 px-2.5 rounded-lg border border-base-300 bg-base-100 text-xs font-semibold cursor-pointer">
        <span>${escapeHtml(t(market.alt_code_label_key || 'ctrl.rmfMode'))}</span>
        <input id="rq-alt" type="checkbox" class="toggle toggle-sm toggle-primary" ${settings.use_alt_codes ? 'checked' : ''} />
      </label>` : ''}

      <details class="rounded-lg border border-base-300 bg-base-100 px-2.5 py-2">
        <summary class="text-xs font-semibold cursor-pointer">${escapeHtml(t('ctrl.advanced'))}</summary>
        <div class="grid grid-cols-2 gap-2 mt-2">
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.startYm'))}</span>
            <input id="rq-start" type="text" placeholder="YYYY-MM" value="${escapeHtml(settings.start_ym || '')}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.endYm'))}</span>
            <input id="rq-end" type="text" placeholder="YYYY-MM" value="${escapeHtml(settings.end_ym || '')}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.monthlyDca'))}</span>
            <input id="rq-dca" type="number" step="any" min="0" value="${settings.monthly_dca}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          ${market.allow_fee_override === false ? '' : `
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.buyFee'))}</span>
            <input id="rq-buyfee" type="number" step="0.0005" min="0" value="${settings.buy_fee}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.sellFee'))}</span>
            <input id="rq-sellfee" type="number" step="0.0005" min="0" value="${settings.sell_fee}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>
          <label class="flex flex-col gap-1 min-w-0">
            <span class="text-[11px] font-semibold text-base-content/70 truncate">${escapeHtml(t('ctrl.mgmtFee'))}</span>
            <input id="rq-mgmtfee" type="number" step="0.0005" min="0" value="${settings.mgmt_fee_yr}" class="input input-sm input-bordered w-full bg-base-100 font-semibold" />
          </label>`}
        </div>
      </details>
    `;

    const fireChange = () => onChange(market.id, collectSettings(container, market, settings));

    container.querySelector('#rq-region')?.addEventListener('change', (e) => {
      const first = typed.find((m) => m.region === e.target.value) || typed[0];
      if (first) onMarketChange(tabType, first.id);
    });
    container.querySelector('#rq-market')?.addEventListener('change', (e) => {
      onMarketChange(tabType, e.target.value);
    });

    container.querySelectorAll('[data-trig]').forEach((btn) => {
      btn.addEventListener('click', () => {
        container.dataset.triggerMode = btn.dataset.trig;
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

    container.querySelectorAll('[data-preset-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = (market.presets || [])[Number(btn.dataset.presetIdx)];
        if (!preset) return;
        const merged = applyPreset(settings, preset);
        onChange(market.id, merged, { rerender: true });
      });
    });

    container.addEventListener('change', (e) => {
      if (e.target.closest('#rq-region, #rq-market, [data-trig]')) return;
      fireChange();
    });

    // Basket: click toggles selection; drag reorders chips.
    let dragId = null;
    const basket = container.querySelector('#rq-basket');
    basket?.querySelectorAll('[data-basket-chip]').forEach((chip) => {
      chip.addEventListener('click', () => {
        chip.dataset.selected = chip.dataset.selected === '1' ? '0' : '1';
        chip.className = chip.className.replaceAll('border-primary bg-primary/15 text-primary-content bg-primary text-white', 'border-base-300 bg-base-100 text-base-content/60');
        if (chip.dataset.selected === '1') chip.classList.add('border-primary', 'bg-primary', 'text-white');
        else chip.classList.remove('border-primary', 'bg-primary', 'text-white');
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
        fireChange();
      });
    });

    return market;
  }
