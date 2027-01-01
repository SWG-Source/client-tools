// userfs_persist_grant_test: native files persist on disk; IndexedDB
// without navigator.storage.persist() is evictable best-effort storage. The library asked once at attach and only
// reported the answer. Browsers grant persist() later, after engagement, so it must ask again: after successful
// saves, rate-limited (PERSIST_MS), until granted, then stop and tell the page (state.persistent, onPersistChange).
// Fake navigator.storage: refuses the first 2 asks, then grants. Uses SWGUSERFS.askPersist + flushState of the
// tree's library (argv[2]). Exit 0 = pass.
import { readFileSync } from 'node:fs';
const src = readFileSync(process.argv[2], 'utf8');
const method = name => {
  const m = src.match(new RegExp('\\n    (?:async )?' + name + '\\(([^)]*)\\) \\{\\n([\\s\\S]*?)\\n    \\},'));
  return m ? { args: m[1], body: m[2], async: /\n    async /.test(src.slice(m.index, m.index + 12)) } : null;
};
let checks = 0, fails = 0;
const check = (ok, what) => { ++checks; if (!ok) { ++fails; console.log('FAIL ' + what); } else console.log('ok   ' + what); };
let asks = 0;
Object.defineProperty(globalThis, 'navigator', { value: { storage: { persist: async () => ++asks > 2 } }, configurable: true });
const changes = [];
const Module = {};  // schedule() registers a hidden-page tick on the Emscripten module.
const lib = { mounts: [], STORE: 'files', RETRY_MS: 20, PERSIST_MS: 30, onPersistChange: g => changes.push(g) };
for (const name of ['supersede', 'queue', 'schedule', 'flushState', 'retryDelay', 'askPersist']) {
  const m = method(name);
  if (!m) continue;
  const AsyncFunction = (async () => {}).constructor;
  lib[name] = new Function('SWGUSERFS', 'Module', 'FS', 'MEMFS', 'err', `return ${m.async ? 'async ' : ''}function(${m.args}) {\n${m.body}\n};`)(lib, Module, {}, {}, () => {});
}
const db = { transaction: () => { const tx = { error: null, commit() {}, objectStore: () => ({ delete() {}, put() {} }) }; setTimeout(() => tx.oncomplete(), 2); return tx; } };
const st = { db, ops: [], timer: 0, flushing: null, keys: new Set(['a.cfg']), inputs: new Map(), tracking: true, checkpoint: new Map(), kept: new Map(), cpGen: 0, cpStored: 0, namespace: 't',
  mountpoint: '/swg', failures: 0, stats: { flushes: 0, puts: 0, deletes: 0, failed: 0 } };
const settle = ms => new Promise(r => setTimeout(r, ms));
check(typeof lib.askPersist === 'function', 'askPersist exists');
if (lib.askPersist) check((await lib.askPersist(st, true)) === false && asks === 1, 'attach asks once: refused');
// Saves keep coming; the library asks again (rate-limited) until the browser grants.
for (let i = 0; i < 12; ++i) { lib.queue(st, 'del', 'a.cfg'); await settle(15); }
await settle(20);
console.log(`asks ${asks}, persistent ${st.persistent}, changes ${JSON.stringify(changes)}`);
check(st.persistent === true && changes.length === 1 && changes[0] === true, 'granted after later saves; page told once');
check(asks >= 3 && asks <= 7, `rate-limited asks (${asks}), not one per save (12)`);
const before = asks;
for (let i = 0; i < 4; ++i) { lib.queue(st, 'del', 'a.cfg'); await settle(40); }
check(asks === before, 'no more asks once granted');
console.log(`userfs_persist_grant_test: ${checks} checks, ${fails} failures`);
process.exit(fails ? 1 : 0);
