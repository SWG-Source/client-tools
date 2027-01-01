// Offline archive reader for osfile_ahead_test: a byte pattern, a fixed delay per request (a request to the player's own
// web server takes about 1.5 ms), counters in wasm memory, and planted failures that hit the helper threads only.
globalThis.__swgArchiveRetryWaits = [];
globalThis.__swgQaWorkerRead = (id, a, b, total) => {
  const k = parseInt(id.slice(-4), 16) >>> 0, n = b - a + 1;
  if (a < 0 || b >= total || n < 1 || n > 524288) return null;
  const c = new Int32Array(wasmMemory.buffer, Number(wasmExports['ahead_shared']()), 6);
  Atomics.add(c, 0, 1); Atomics.add(c, 1, Math.ceil(n / 1024));
  if (a < Atomics.load(c, 4) || b >= Atomics.load(c, 5)) Atomics.add(c, 3, 1);
  const wait = c[2] & 255; if (wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
  if ((c[2] & 256) && !wasmExports['ahead_is_reader']()) return null;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; ++i) { const o = (a + i) >>> 0; out[i] = ((Math.imul((o ^ (o >>> 13)) >>> 0, 0x5bd1e995) + Math.imul(k, 131)) >>> 16) & 255; }
  return out;
};
