// osfile_opfs_test pre-js (every thread). (1) The offline Range reader of osfile_cache_test: archive k (last 4 hex of
if (typeof process === "object" && process.env.SWG_OPFS_DEBUG) globalThis.__swgOpfsDebug = (i, name, size, e) => console.error("opfs open failed", i, size, String(e));
// the row id) is a deterministic pattern; every pull is counted in wasm memory. (2) A mock OPFS root for the reader
// pthread: files from $SWG_OPFS_MOCK_DIR (written by the runner with the same pattern), FileSystemSyncAccessHandle
// shape (getSize, read(view,{at}), close). A copy with a <name>.poison marker throws on reads at or past 1 MiB.
globalThis.__swgQaWorkerRead = (id, a, b, total) => {
  const k = parseInt(id.slice(-4), 16) >>> 0, n = b - a + 1;
  if (a < 0 || b >= total || n < 1 || n > 524288) return null;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; ++i) {
    const o = (a + i) >>> 0;
    const v = (Math.imul((o ^ (o >>> 13)) >>> 0, 0x5bd1e995) + Math.imul(k, 131)) >>> 0;
    out[i] = (v >>> 16) & 255;
  }
  const c = new Int32Array(wasmMemory.buffer, Number(wasmExports['osfile_opfs_counter']()), 2);
  Atomics.add(c, 0, 1); Atomics.add(c, 1, Math.ceil(n / 1024));
  return out;
};
if (typeof process === 'object' && process.env.SWG_OPFS_MOCK_DIR) {
  const fs = require('fs'), path = require('path'), dir = process.env.SWG_OPFS_MOCK_DIR;
  globalThis.__swgOpfsRoot = async () => ({
    async getFileHandle(name) {
      const file = path.join(dir, name);
      if (name.includes('/') || !fs.existsSync(file)) { const e = new Error('NotFoundError'); e.name = 'NotFoundError'; throw e; }
      return {
        async createSyncAccessHandle(options) {
          if (options?.mode !== 'read-only') throw Error('reader must ask for read-only');
          const fd = fs.openSync(file, 'r'), poison = fs.existsSync(file + '.poison');
          return {
            getSize: () => fs.fstatSync(fd).size,
            read(view, { at }) {
              if (poison && at >= 1048576) throw Error('InvalidStateError');
              return fs.readSync(fd, view, 0, view.byteLength, at);
            },
            close: () => fs.closeSync(fd),
          };
        },
      };
    },
  });
}
