// userfs_reload_test page side (node): a page load. IndexedDB is an in-memory mock whose databases are loaded from and
// saved to $SWG_IDB_FILE (v8 serialization) after every committed transaction, so a second process is a page reload of
// the same origin: a new module instance over the same IndexedDB. The folder is attached at /swg as the fork's
// boot.mjs does. Root configuration files come from this launch only, then chdir('/swg') and run main.
if (typeof ENVIRONMENT_IS_PTHREAD === 'undefined' || !ENVIRONMENT_IS_PTHREAD) {
  const fs = require('fs'), v8 = require('v8'), file = process.env.SWG_IDB_FILE;
  const dbs = file && fs.existsSync(file) ? v8.deserialize(fs.readFileSync(file)) : new Map();
  const save = () => { if (file) fs.writeFileSync(file, v8.serialize(dbs)); };
  globalThis.__idbCommits = 0;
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
                getAll() { const r = {}; setTimeout(() => { r.result = [...store.values()].map(v => structuredClone(v)); r.onsuccess?.(); }, 0); return r; } }) };
            setTimeout(() => {
              for (const [op, k, v] of pending) { if (op === 'put') store.set(k, structuredClone(v)); else store.delete(k); }
              save(); ++globalThis.__idbCommits;
              tx.oncomplete?.();
            }, 0);
            return tx;
          } };
        if (created) req.onupgradeneeded?.();
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
  const inputs = [['client.cfg', new TextEncoder().encode('[SharedFile]\n')]];
  Module.preRun = (Module.preRun || []).concat([() => {
    addRunDependency('userfs');
    Module.SWGUSERFS.attach({ mountpoint: '/swg', namespace: 'swg-v1-source-0123456789ab', inputs, ignoreRootConfigs: true })
      .then(r => { FS.chdir('/swg'); console.log('[userfs] attached ' + JSON.stringify(r)); removeRunDependency('userfs'); },
            e => { console.error('[userfs] attach failed', e); throw e; });
  }]);
}
