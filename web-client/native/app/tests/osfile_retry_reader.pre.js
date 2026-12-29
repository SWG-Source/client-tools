// osfile_retry_test offline archive reader (every thread). Archive k (last 4 hex of the row ID) is a deterministic
// pattern. Fault plan per archive: k=1 fails its first 3 attempts (throw, null = non-206, short body), then serves;
// k=2 always throws (a gateway that never returns); k=3 serves (control). Every attempt is counted in wasm memory
// ([0] attempts, [1] attempts on k=1, [2] attempts on k=2). A fast retry schedule keeps the test short.
globalThis.__swgArchiveRetryWaits = [1, 1, 2, 2, 4, 4, 8, 8, 16];
globalThis.__swgQaWorkerRead = (id, a, b, total) => {
  const k = parseInt(id.slice(-4), 16) >>> 0, n = b - a + 1;
  const c = new Int32Array(wasmMemory.buffer, Number(wasmExports['osfile_retry_counter']()), 3);
  Atomics.add(c, 0, 1);
  if (k === 1) { const i = Atomics.add(c, 1, 1); if (i === 0) throw new Error('net::ERR_CONNECTION_RESET'); if (i === 1) return null; if (i === 2) return new Uint8Array(n - 1); }
  if (k === 2) { Atomics.add(c, 2, 1); throw new Error('net::ERR_CONNECTION_REFUSED'); }
  if (a < 0 || b >= total || n < 1 || n > 524288) return null;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; ++i) {
    const o = (a + i) >>> 0;
    const v = (Math.imul((o ^ (o >>> 13)) >>> 0, 0x5bd1e995) + Math.imul(k, 131)) >>> 0;
    out[i] = (v >>> 16) & 255;
  }
  return out;
};
