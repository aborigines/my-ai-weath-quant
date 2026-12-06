const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Load the compiled Rust WebAssembly module (`quant_wasm.wasm`).
 * Accepts either a URL string (Browser / HTTP) or raw bytes (ArrayBuffer / Uint8Array / Node Buffer).
 */
export async function loadQuantWasm(source = './quant_wasm.wasm') {
  let instance;
  if (typeof source === 'string') {
    const resp = await fetch(source);
    if (!resp.ok) {
      throw new Error(`Failed to fetch WASM (${resp.status}): ${source}`);
    }
    const ct = resp.headers.get('content-type') || '';
    if (WebAssembly.instantiateStreaming && ct.includes('application/wasm')) {
      ({ instance } = await WebAssembly.instantiateStreaming(resp, {}));
    } else {
      const bytes = await resp.arrayBuffer();
      ({ instance } = await WebAssembly.instantiate(bytes, {}));
    }
  } else {
    ({ instance } = await WebAssembly.instantiate(source, {}));
  }

  const exp = instance.exports;

  function invoke(fn, csvText, queryObj = {}) {
    const csvBytes = enc.encode(csvText);
    const qBytes = enc.encode(JSON.stringify(queryObj));

    // Allocate both buffers before obtaining TypedArray views so memory.grow cannot invalidate views.
    const csvPtr = exp.wasm_alloc(csvBytes.length);
    const qPtr = exp.wasm_alloc(qBytes.length);
    try {
      if (csvBytes.length > 0) {
        new Uint8Array(exp.memory.buffer, csvPtr, csvBytes.length).set(csvBytes);
      }
      if (qBytes.length > 0) {
        new Uint8Array(exp.memory.buffer, qPtr, qBytes.length).set(qBytes);
      }

      const rc = fn(csvPtr, csvBytes.length, qPtr, qBytes.length);
      const outPtr = exp.wasm_last_ptr();
      const outLen = exp.wasm_last_len();
      const outJson = dec.decode(new Uint8Array(exp.memory.buffer, outPtr, outLen));
      const parsed = JSON.parse(outJson);
      if (rc !== 0) {
        throw new Error(parsed.error || `WASM execution error (${rc})`);
      }
      return parsed;
    } finally {
      exp.wasm_dealloc(csvPtr, csvBytes.length);
      exp.wasm_dealloc(qPtr, qBytes.length);
    }
  }

  return {
    runCrypto: (csvText, query) => invoke(exp.wasm_run_crypto, csvText, query),
    runWealthx: (csvText, query) => invoke(exp.wasm_run_wealthx, csvText, query),
    runEtf: (csvText, query) => invoke(exp.wasm_run_etf, csvText, query),
  };
}
