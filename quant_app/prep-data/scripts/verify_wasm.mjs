import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { loadQuantWasm } from '../../cloudflare/public/wasm_bridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const prepRoot = path.resolve(__dirname, '..');
const appRoot = path.resolve(prepRoot, '..');

function collectCsvText(dir) {
  const files = [];
  function walk(cur) {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const p = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && ent.name.endsWith('.csv')) files.push(p);
    }
  }
  walk(dir);
  files.sort();
  return files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
}

const wasmPath = path.join(appRoot, 'engine-wasm', 'target', 'wasm32-unknown-unknown', 'release', 'quant_wasm.wasm');
const wasmBytes = fs.readFileSync(wasmPath);
console.log(`WASM Binary: ${wasmPath} (${(wasmBytes.length / 1024).toFixed(2)} KB)`);

const engine = await loadQuantWasm(wasmBytes);

const cryptoCsv = collectCsvText(path.join(prepRoot, 'data', 'crypto', 'interval=4h'));
const wealthxCsv = collectCsvText(path.join(prepRoot, 'data', 'wealthx', 'interval=1d'));
const etfCsv = collectCsvText(path.join(prepRoot, 'data', 'etf', 'interval=1d'));

function timed(label, fn) {
  const t0 = performance.now();
  const res = fn();
  const ms = (performance.now() - t0).toFixed(2);
  return { res, ms, label };
}

// 1. Crypto Top-2 Spot
const c1 = timed('Crypto Top-2', () =>
  engine.runCrypto(cryptoCsv, { capital: 1000, top_k: 2, rebal_days: 7, leverage: 1.0 })
);
assert.equal(c1.res.final_equity.toFixed(2), '8484.34');
assert.equal(c1.res.switches, 330);
console.log(`PASS | ${c1.label} (${c1.ms} ms) | End=$${c1.res.final_equity.toFixed(2)} | ROI=${c1.res.roi_pct.toFixed(1)}% | Sw=${c1.res.switches}`);

// 2. WealthX TLUSGOV
const w1 = timed('WealthX TLUSGOV', () =>
  engine.runWealthx(wealthxCsv, { capital: 35000, top_k: 1, cash_fund: 'TLUSGOV' })
);
assert.equal(w1.res.final_equity_thb.toFixed(2), '88003.74');
assert.equal(w1.res.roi_pct.toFixed(1), '151.4');
assert.equal(w1.res.cagr_pct.toFixed(1), '20.6');
assert.ok(w1.res.action_summary.includes('TLDEFENSE'));
console.log(`PASS | ${w1.label} (${w1.ms} ms) | End=${w1.res.final_equity_thb.toFixed(2)} THB | ROI=${w1.res.roi_pct.toFixed(1)}% | CAGR=${w1.res.cagr_pct.toFixed(1)}% | Action=${w1.res.action_summary}`);

// 3. WealthX TLMMF-A
const w2 = timed('WealthX TLMMF-A', () =>
  engine.runWealthx(wealthxCsv, { capital: 35000, top_k: 1, cash_fund: 'TLMMF-A' })
);
assert.equal(w2.res.final_equity_thb.toFixed(2), '87470.41');
assert.equal(w2.res.roi_pct.toFixed(1), '149.9');
assert.equal(w2.res.cagr_pct.toFixed(1), '20.5');
console.log(`PASS | ${w2.label} (${w2.ms} ms) | End=${w2.res.final_equity_thb.toFixed(2)} THB | ROI=${w2.res.roi_pct.toFixed(1)}% | CAGR=${w2.res.cagr_pct.toFixed(1)}%`);

// 4. ETF Top-2
const e2 = timed('ETF Top-2', () =>
  engine.runEtf(etfCsv, { capital: 1000, top_k: 2 })
);
assert.equal(e2.res.final_equity.toFixed(2), '2736.31');
assert.equal(e2.res.roi_pct.toFixed(1), '173.6');
assert.equal(e2.res.cagr_pct.toFixed(1), '22.7');
assert.equal(e2.res.switches, 149);
console.log(`PASS | ${e2.label} (${e2.ms} ms) | End=$${e2.res.final_equity.toFixed(2)} | ROI=${e2.res.roi_pct.toFixed(1)}% | CAGR=${e2.res.cagr_pct.toFixed(1)}% | Sw=${e2.res.switches} | Action=${e2.res.action_summary}`);

// 5. ETF Top-1
const e1 = timed('ETF Top-1', () =>
  engine.runEtf(etfCsv, { capital: 1000, top_k: 1 })
);
assert.equal(e1.res.final_equity.toFixed(2), '2434.57');
assert.equal(e1.res.roi_pct.toFixed(1), '143.5');
assert.equal(e1.res.cagr_pct.toFixed(1), '19.8');
assert.equal(e1.res.switches, 43);
console.log(`PASS | ${e1.label} (${e1.ms} ms) | End=$${e1.res.final_equity.toFixed(2)} | ROI=${e1.res.roi_pct.toFixed(1)}% | CAGR=${e1.res.cagr_pct.toFixed(1)}% | Sw=${e1.res.switches} | Action=${e1.res.action_summary}`);

console.log('ALL 5 WASM PARITY CHECKS PASSED!');
