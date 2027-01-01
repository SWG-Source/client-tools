// userfs_persist_test page side (node): an in-memory IndexedDB (one Map per database, transactions applied on a later
// macrotask, bytes of every put counted), then the writable folder attached at /swg as the page does. The test (worker)
// reads the counters and stored rows through MAIN_THREAD_EM_ASM and can attach a second mount (/swg2) of the same
// namespace to check what a reload restores.
if (typeof ENVIRONMENT_IS_PTHREAD === 'undefined' || !ENVIRONMENT_IS_PTHREAD) {
  const dbs = new Map();
  const size = v => (v?.contents?.length || 0) + (v?.bytes?.length || 0);
  globalThis.__mockIdb = { dbs, bytes: 0, txs: 0 };
  globalThis.indexedDB = {
    open(name) {
      const req = {};
      setTimeout(() => {
        const created = !dbs.has(name);
        if (created) dbs.set(name, new Map());
        const store = dbs.get(name);
        req.result = { createObjectStore() {},
          transaction() {
            const pending = [];
            const tx = { error: null, commit() {},
              objectStore: () => ({ put: (v, k) => pending.push(['put', k, v]), delete: k => pending.push(['del', k]),
                getAll() { const r = {}; setTimeout(() => { r.result = [...store.values()]; r.onsuccess?.(); }, 0); return r; } }) };
            setTimeout(() => {
              ++globalThis.__mockIdb.txs;
              for (const [op, k, v] of pending) {
                if (op === 'put') { store.set(k, structuredClone(v)); globalThis.__mockIdb.bytes += size(v); } else store.delete(k);
              }
              tx.oncomplete?.();
            }, 0);
            return tx;
          },
        };
        if (created) req.onupgradeneeded?.();
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
  // Bytes stored for a file row (whole or chunked), -1 if none. Codes: 1 long.log, 2 chat.txt.
  globalThis.__storedSize = code => {
    const key = ['', 'long.log', 'chat.txt'][code], store = dbs.get('swg-userfs:persist-test');
    const row = store?.get(key);
    if (!row) return -1;
    if (row.contents) return row.contents.length;
    let n = 0; for (let i = 0; i < row.chunks; i++) n += store.get(key + '\0' + i)?.bytes?.length ?? -1e9;
    return n;
  };
  globalThis.__reattach = () => {
    globalThis.__reattached = 0;
    Module.SWGUSERFS.attach({ mountpoint: '/swg2', namespace: 'persist-test' })
      .then(() => { globalThis.__reattached = 1; }, e => { console.error('reattach failed', e); globalThis.__reattached = -1; });
  };
  Module.preRun = (Module.preRun || []).concat([() => {
    addRunDependency('userfs');
    Module.SWGUSERFS.attach({ mountpoint: '/swg', namespace: 'persist-test' })
      .then(r => { FS.chdir('/swg'); console.log('[userfs] attached ' + JSON.stringify(r)); removeRunDependency('userfs'); },
            e => { console.error('[userfs] attach failed', e); throw e; });
  }]);
}
