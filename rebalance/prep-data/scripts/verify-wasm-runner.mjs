import fs from 'node:fs';
import assert from 'node:assert/strict';

const [wasmPath, configPath, dailyPath, cryptoPath] = process.argv.slice(2);
assert.ok(wasmPath && configPath && dailyPath && cryptoPath,
  'usage: node verify-wasm-runner.mjs <wasm> <markets.json> <daily.csv> <crypto.csv>');

const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
assert.equal(config.schema_version, 2);
const dailyCsv = fs.readFileSync(dailyPath, 'utf8');
const cryptoCsv = fs.readFileSync(cryptoPath, 'utf8');
const wasmBytes = fs.readFileSync(wasmPath);
const { instance } = await WebAssembly.instantiate(wasmBytes, {});
const exp = instance.exports;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function invoke(fn, csvText, marketConfig, query) {
  const inputs = [csvText, JSON.stringify(marketConfig), JSON.stringify(query)].map((text) => encoder.encode(text));
  const pointers = inputs.map((bytes) => exp.wasm_alloc(bytes.length));
  try {
    inputs.forEach((bytes, index) => {
      if (bytes.length > 0) {
        assert.notEqual(pointers[index], 0, 'WASM allocation failed');
        new Uint8Array(exp.memory.buffer, pointers[index], bytes.length).set(bytes);
      }
    });
    const rc = fn(...pointers.flatMap((pointer, index) => [pointer, inputs[index].length]));
    const outputPointer = exp.wasm_last_ptr();
    const outputLength = exp.wasm_last_len();
    const output = decoder.decode(new Uint8Array(exp.memory.buffer, outputPointer, outputLength));
    const parsed = JSON.parse(output);
    if (rc !== 0) throw new Error(parsed.error || `WASM execution error (${rc})`);
    return parsed;
  } finally {
    pointers.forEach((pointer, index) => exp.wasm_dealloc(pointer, inputs[index].length));
  }
}

function assertResponse(response, marketId, mode) {
  assert.equal(response.schema_version, 2);
  assert.equal(response.market_id, marketId);
  for (const key of ['final_equity', 'roi_pct', 'cagr_pct', 'max_dd_pct', 'total_fees', 'total_invested']) {
    assert.ok(Number.isFinite(response[key]), `${marketId}/${mode}: ${key} must be finite`);
  }
  assert.ok(response.total_invested > 0, `${marketId}/${mode}: total_invested must be positive`);
  assert.ok(response.final_equity > 0, `${marketId}/${mode}: final_equity must be positive`);
  assert.ok(response.final_equity < Math.max(1e12, response.total_invested * 1e9),
    `${marketId}/${mode}: final_equity is implausibly large`);
  assert.ok(response.max_dd_pct >= 0 && response.max_dd_pct <= 100.000001,
    `${marketId}/${mode}: max_dd_pct outside sane range`);
  assert.ok(response.total_fees >= 0, `${marketId}/${mode}: total_fees must be non-negative`);
  assert.ok(Array.isArray(response.curve) && response.curve.length > 0,
    `${marketId}/${mode}: curve must not be empty`);
  assert.ok(response.curve.every((point) =>
    Number.isFinite(point.strategy) && Number.isFinite(point.benchmark) && Number.isFinite(point.invested)),
  `${marketId}/${mode}: curve contains a non-finite value`);
  // Contributions only ever add cash, so the invested line can never go down.
  let previousInvested = Number.NEGATIVE_INFINITY;
  for (const point of response.curve) {
    assert.ok(point.invested >= previousInvested - 1e-9,
      `${marketId}/${mode}: curve.invested must be non-decreasing (${previousInvested} -> ${point.invested})`);
    previousInvested = point.invested;
  }
  assert.ok(Array.isArray(response.benchmarks) && response.benchmarks.length > 0,
    `${marketId}/${mode}: benchmarks must not be empty`);
  assert.ok(Array.isArray(response.yearly) && response.yearly.length > 0,
    `${marketId}/${mode}: yearly rows must not be empty`);
  const encoded = JSON.stringify(response);
  for (const forbidden of ['leverage', 'borrow_apr', 'total_interest', 'liq_count', 'liq_dates', 'low_maps']) {
    assert.ok(!encoded.includes(forbidden), `${marketId}/${mode}: forbidden field ${forbidden}`);
  }
}

for (const market of config.daily_markets) {
  for (const mode of ['calendar', 'signal']) {
    const query = {
      capital: market.default_capital,
      top_k: market.default_top_k,
      rebal_days: market.default_rebal_days,
      trigger_mode: mode,
      signal_buffer_pct: market.default_signal_buffer_pct,
      cash_fund: market.cash_options[0].id,
    };
    const response = invoke(exp.runDaily, dailyCsv, market, query);
    assertResponse(response, market.id, mode);
    console.log(`PASS | SQLite->WASM ${market.id} ${mode} | End=${response.final_equity.toFixed(2)} ${response.currency} | ROI=${response.roi_pct.toFixed(2)}% | CAGR=${response.cagr_pct.toFixed(2)}% | Sw=${response.switches} | Fees=${response.total_fees.toFixed(2)}`);
  }
}

// ---------------------------------------------------------------------------
// DCA coverage (Phase 100.1). The two-mode runs above never send `monthly_dca`,
// `dca_plan` or `deposits`, so contributions used to have zero coverage. These
// cases assert exact deltas (not month counts) so a broken per-month override is
// caught regardless of how many months the market spans.
// `A` baseline, `B` one planned month, `C` a planned `0` month, `D` additive
// `deposits`, `E` a planned anchor month, plus malformed-CSV and empty-plan
// guards that must fall back to the plain `monthly_dca` path byte for byte.
// ---------------------------------------------------------------------------
const DCA_TOLERANCE = 1e-6;

function assertDelta(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) <= DCA_TOLERANCE,
    `${label}: expected ${expected}, got ${actual} (delta ${actual - expected})`);
}

for (const market of config.daily_markets) {
  const baseQuery = {
    capital: market.default_capital,
    top_k: market.default_top_k,
    rebal_days: market.default_rebal_days,
    trigger_mode: 'calendar',
    signal_buffer_pct: market.default_signal_buffer_pct,
    cash_fund: market.cash_options[0].id,
  };
  const runCase = (label, extra) => {
    const response = invoke(exp.runDaily, dailyCsv, market, { ...baseQuery, ...extra });
    assertResponse(response, market.id, label);
    return response;
  };

  const baselineResponse = runCase('dca-none', {});
  const baseline = baselineResponse.total_invested;
  const anchorYm = baselineResponse.start_date.slice(0, 7);
  const lastYm = baselineResponse.end_date.slice(0, 7);
  assert.notEqual(anchorYm, lastYm,
    `${market.id}: DCA cases need a run spanning more than one calendar month`);
  console.log(`PASS | DCA ${market.id} | baseline invested=${baseline.toFixed(2)} | anchor=${anchorYm} | last=${lastYm}`);

  // `B`: a single planned month outside the anchor contributes exactly its amount.
  const plannedMonth = runCase('dca-plan-one-month', { dca_plan: `${lastYm}:1000` });
  assertDelta(plannedMonth.total_invested - baseline, 1000,
    `${market.id}: dca_plan ${lastYm}:1000 must add exactly 1000 to total_invested`);
  console.log(`PASS | DCA ${market.id} | dca_plan ${lastYm}:1000 | invested delta=${(plannedMonth.total_invested - baseline).toFixed(2)}`);

  // `C`: `0` is an explicit "no contribution this month" — it removes exactly one
  // `monthly_dca` contribution, and nothing else.
  const dca100 = runCase('dca-monthly-100', { monthly_dca: 100 });
  const dca100ZeroMonth = runCase('dca-monthly-100-zeroed', { monthly_dca: 100, dca_plan: `${lastYm}:0` });
  assertDelta(dca100ZeroMonth.total_invested, dca100.total_invested - 100,
    `${market.id}: dca_plan ${lastYm}:0 must remove exactly one 100 monthly contribution`);
  console.log(`PASS | DCA ${market.id} | monthly_dca=100 with dca_plan ${lastYm}:0 | invested ${dca100ZeroMonth.total_invested.toFixed(2)} = ${dca100.total_invested.toFixed(2)} - 100`);

  // `D`: `deposits` stay additive on top of the effective monthly amount.
  const deposited = runCase('dca-monthly-100-deposit-500', { monthly_dca: 100, deposits: `${lastYm}:500` });
  assertDelta(deposited.total_invested - dca100.total_invested, 500,
    `${market.id}: deposits ${lastYm}:500 must add exactly 500 on top of monthly_dca`);
  console.log(`PASS | DCA ${market.id} | deposits ${lastYm}:500 + monthly_dca=100 | invested delta=${(deposited.total_invested - dca100.total_invested).toFixed(2)}`);

  // `E`: the anchor month contributes only when the plan says so.
  const anchorPlanned = runCase('dca-anchor-month', { dca_plan: `${anchorYm}:700` });
  assertDelta(anchorPlanned.total_invested - baseline, 700,
    `${market.id}: dca_plan ${anchorYm}:700 must contribute 700 in the anchor month`);
  console.log(`PASS | DCA ${market.id} | dca_plan anchor month ${anchorYm}:700 | invested delta=${(anchorPlanned.total_invested - baseline).toFixed(2)}`);

  // Malformed entries are ignored: the month keeps its `monthly_dca`.
  const malformed = runCase('dca-malformed', {
    monthly_dca: 100,
    dca_plan: `${lastYm}:oops;not-a-month:1,2026-13:9,${lastYm}-x:9`,
  });
  assertDelta(malformed.total_invested, dca100.total_invested,
    `${market.id}: malformed dca_plan entries must be ignored (monthly_dca still applies)`);
  console.log(`PASS | DCA ${market.id} | malformed dca_plan ignored | invested ${malformed.total_invested.toFixed(2)} = monthly_dca baseline`);

  // An empty plan must behave exactly like an absent one (same binary): the
  // headline figures must match to the last bit — the "absent field changes
  // nothing" guard.
  const emptyPlan = runCase('dca-empty-plan', { dca_plan: '' });
  assert.equal(emptyPlan.total_invested, baseline,
    `${market.id}: an empty dca_plan must not change total_invested`);
  assert.equal(emptyPlan.final_equity, baselineResponse.final_equity,
    `${market.id}: an empty dca_plan must not change final_equity`);
  console.log(`PASS | DCA ${market.id} | empty dca_plan == absent | invested ${emptyPlan.total_invested.toFixed(2)}`);
}

for (const market of config.crypto_markets) {
  for (const mode of ['calendar', 'signal']) {
    const query = {
      capital: market.default_capital,
      top_k: market.default_top_k,
      rebal_days: market.default_rebal_days,
      trigger_mode: mode,
      signal_buffer_pct: market.default_signal_buffer_pct,
      cash_fund: market.cash_options[0].id,
    };
    const response = invoke(exp.runCrypto, cryptoCsv, market, query);
    assertResponse(response, market.id, mode);
    console.log(`PASS | SQLite->WASM ${market.id} ${mode} | End=${response.final_equity.toFixed(2)} ${response.currency} | ROI=${response.roi_pct.toFixed(2)}% | CAGR=${response.cagr_pct.toFixed(2)}% | Sw=${response.switches} | Fees=${response.total_fees.toFixed(2)}`);
  }
}

console.log('ALL SQLITE -> WASM MARKET CHECKS PASSED!');
