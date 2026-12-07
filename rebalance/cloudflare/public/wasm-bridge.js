// Rebalance Quant v2 - raw-buffer WASM loader for quant-wasm.wasm (runDaily/runCrypto).

let instance = null;
let exportsCache = null;

export async function loadWasm(bytes) {
  if (instance) return instance;
  const source = bytes instanceof ArrayBuffer ? bytes : await bytes.arrayBuffer();
  ({ instance } = await WebAssembly.instantiate(source, {}));
  exportsCache = instance.exports;
  return instance;
}

export async function loadWasmFromUrl(url = 'quant-wasm.wasm') {
  if (instance) return instance;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`quant-wasm.wasm HTTP ${resp.status}`);
  const bytes = await resp.arrayBuffer();
  return loadWasm(bytes);
}

function invoke(fn, csvText, marketConfig, query) {
  if (!exportsCache) throw new Error('WASM engine not loaded');
  const exp = exportsCache;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const inputs = [csvText, JSON.stringify(marketConfig), JSON.stringify(query)].map((text) =>
    encoder.encode(text)
  );
  const pointers = inputs.map((bytes) => exp.wasm_alloc(bytes.length));
  try {
    inputs.forEach((bytes, index) => {
      if (bytes.length > 0) {
        if (!pointers[index]) throw new Error('WASM allocation failed');
        new Uint8Array(exp.memory.buffer, pointers[index], bytes.length).set(bytes);
      }
    });
    const rc = fn(...pointers.flatMap((pointer, index) => [pointer, inputs[index].length]));
    const outPtr = exp.wasm_last_ptr();
    const outLen = exp.wasm_last_len();
    const output = decoder.decode(new Uint8Array(exp.memory.buffer, outPtr, outLen));
    const parsed = JSON.parse(output);
    if (rc !== 0) throw new Error(parsed.error || `WASM execution error (${rc})`);
    return parsed;
  } finally {
    pointers.forEach((pointer, index) => {
      if (pointer) exp.wasm_dealloc(pointer, inputs[index].length);
    });
  }
}

export function getEngine() {
  if (!exportsCache) throw new Error('WASM engine not loaded');
  const exp = exportsCache;
  return {
    runDaily: (csvText, marketConfig, query) => invoke(exp.runDaily, csvText, marketConfig, query),
    runCrypto: (csvText, marketConfig, query) => invoke(exp.runCrypto, csvText, marketConfig, query)
  };
}
