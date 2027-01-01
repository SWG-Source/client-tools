// osfile_cache_test offline archive reader (every thread: the pre-js runs in the main module and in each pthread).
// Serves archive k (the last 4 hex digits of the row ID) as a deterministic byte pattern and counts every pull in
// wasm memory, so the count is independent of OsFile. Ranges longer than 512 KiB are refused, as the server does.
globalThis.__swgQaWorkerRead = (id, a, b, total) => {
  const k = parseInt(id.slice(-4), 16) >>> 0;
  const n = b - a + 1;
  if (a < 0 || b >= total || n < 1 || n > 524288) return null;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; ++i) {
    const o = (a + i) >>> 0;
    const v = (Math.imul((o ^ (o >>> 13)) >>> 0, 0x5bd1e995) + Math.imul(k, 131)) >>> 0;
    out[i] = (v >>> 16) & 255;
  }
  const p = Number(wasmExports['osfile_cache_counter']());
  const c = new Int32Array(wasmMemory.buffer, p, 2);
  Atomics.add(c, 0, 1);
  Atomics.add(c, 1, Math.ceil(n / 1024));
  return out;
};
