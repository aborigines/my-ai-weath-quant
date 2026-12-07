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
      target_daily: market.default_target_daily,
      rebal_days: market.default_rebal_days,
      trigger_mode: mode,
      signal_buffer_pct: market.default_signal_buffer_pct,
      order_mode: market.default_order_mode,
      cash_fund: market.cash_options[0].id,
    };
    const response = invoke(exp.runDaily, dailyCsv, market, query);
    assertResponse(response, market.id, mode);
    console.log(`PASS | SQLite->WASM ${market.id} ${mode} | End=${response.final_equity.toFixed(2)} ${response.currency} | ROI=${response.roi_pct.toFixed(2)}% | CAGR=${response.cagr_pct.toFixed(2)}% | Sw=${response.switches} | Fees=${response.total_fees.toFixed(2)}`);
  }
}

for (const market of config.crypto_markets) {
  for (const mode of ['calendar', 'signal']) {
    const query = {
      capital: market.default_capital,
      top_k: market.default_top_k,
      target_daily: market.default_target_daily,
      rebal_days: market.default_rebal_days,
      trigger_mode: mode,
      signal_buffer_pct: market.default_signal_buffer_pct,
      order_mode: market.default_order_mode,
      cash_fund: market.cash_options[0].id,
    };
    const response = invoke(exp.runCrypto, cryptoCsv, market, query);
    assertResponse(response, market.id, mode);
    console.log(`PASS | SQLite->WASM ${market.id} ${mode} | End=${response.final_equity.toFixed(2)} ${response.currency} | ROI=${response.roi_pct.toFixed(2)}% | CAGR=${response.cagr_pct.toFixed(2)}% | Sw=${response.switches} | Fees=${response.total_fees.toFixed(2)}`);
  }
}

console.log('ALL SQLITE -> WASM MARKET CHECKS PASSED!');
