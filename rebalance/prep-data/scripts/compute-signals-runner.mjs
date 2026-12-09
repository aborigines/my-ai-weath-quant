// Compute per-market signal snapshots with the SAME quant-wasm.wasm engine
// used by the SPA and the parity gate (Phase 96A, manual-sync design).
// Raw-buffer ABI copied verbatim from verify-wasm-runner.mjs — do not fork.
// Prints ONE JSON object to stdout: { markets: { <marketId>: snapshot } }.
// Python (compute-signals.py) owns ts/changed/prev_* comparison and file writes.
import fs from 'node:fs';
import assert from 'node:assert/strict';

const [wasmPath, configPath, dailyPath, cryptoPath] = process.argv.slice(2);
assert.ok(wasmPath && configPath && dailyPath && cryptoPath,
  'usage: node compute-signals-runner.mjs <wasm> <markets.json> <daily.csv> <crypto.csv>');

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

// Default-settings query in the market's NATIVE currency (config defaults are
// native; no display-currency conversion happens server-side). Mirrors
// state.js defaultSettingsForMarket() + main.js buildQuery(): explicit config
// default fees (the engine's omitted-fee fallbacks differ from config), all
// basket assets in config order, signal trigger mode, no DCA/deposits/window.
function defaultQuery(market) {
  return {
    capital: market.default_capital,
    top_k: market.default_top_k,
    rebal_days: market.default_rebal_days,
    trigger_mode: market.default_trigger_mode ?? 'signal',
    signal_buffer_pct: market.default_signal_buffer_pct,
    cash_fund: market.cash_options[0].id,
    buy_fee: market.default_buy_fee ?? 0,
    sell_fee: market.default_sell_fee ?? 0,
    mgmt_fee_yr: market.default_mgmt_fee_yr ?? 0,
    monthly_dca: 0,
    assets: (market.assets || []).map((a) => a.id).join(',')
  };
}

function snapshot(response, marketId) {
  assert.equal(response.market_id, marketId);
  assert.ok(Array.isArray(response.targets), `${marketId}: targets must be an array`);
  return {
    market_id: marketId,
    regime_bull: Boolean(response.regime_bull),
    action_summary: String(response.action_summary ?? ''),
    top_k: response.top_k,
    set: response.targets.map((t) => t.code),
    currency: response.currency
  };
}

const markets = {};
for (const market of config.daily_markets) {
  const response = invoke(exp.runDaily, dailyCsv, market, defaultQuery(market));
  markets[market.id] = snapshot(response, market.id);
}
for (const market of config.crypto_markets) {
  const response = invoke(exp.runCrypto, cryptoCsv, market, defaultQuery(market));
  markets[market.id] = snapshot(response, market.id);
}
process.stdout.write(`${JSON.stringify({ markets })}\n`);
