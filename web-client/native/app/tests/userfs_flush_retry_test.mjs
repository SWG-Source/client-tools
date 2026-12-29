// userfs_flush_retry_test: SWGUSERFS.queue()/flushState() of the tree's
// library_swg_userfs.js (argv[2]) with a fake IndexedDB. queue() starts no timer while a flush runs (the flush's
// completion picks the new ops up); when that flush FAILED, the ops queued meanwhile were stranded until some later
// unrelated write. Now the failure schedules their own flush. Also: success chains as before, and a timer-started
// failure leaves no unhandled rejection.
// FILES-12: a failed batch is no longer dropped (the engine already saw its writes
// succeed; native WriteFile either lands or fails to the caller). It is kept at the head of the queue with the keys
// its deletes removed, and replayed after a doubling backoff (no tight loop); an explicit flush() retries at once.
// Exit 0 = pass.
import { readFileSync } from 'node:fs';
const src = readFileSync(process.argv[2], 'utf8');
const method = name => {
  const m = src.match(new RegExp('\\n    ' + name + '\\(([^)]*)\\) \\{\\n([\\s\\S]*?)\\n    \\},'));
  return m ? { args: m[1], body: m[2] } : null;
};
let checks = 0, fails = 0;
const check = (ok, what) => { ++checks; if (!ok) { ++fails; console.log('FAIL ' + what); } else console.log('ok   ' + what); };
const unhandled = [];
process.on('unhandledRejection', e => unhandled.push(String(e)));

const logged = [];
function makeLib() {
  const Module = {};  // schedule() registers a hidden-page tick on the Emscripten module.
  const lib = { mounts: [], STORE: 'files', RETRY_MS: 20 };
  for (const name of ['supersede', 'queue', 'schedule', 'flushState', 'retryDelay']) {
    const m = method(name);
    if (!m) continue;
    lib[name] = new Function('SWGUSERFS', 'Module', 'FS', 'MEMFS', 'err', `return function(${m.args}) {\n${m.body}\n};`)(lib, Module, {}, {}, s => logged.push(s));
  }
  return lib;
}
// Fake IDB: each transaction completes or fails (per the plan) on a later macrotask; deletes land only on success.
function makeDb(plan) {
  const db = { txCount: 0, persistedDeletes: [] };
  db.transaction = () => {
    const outcome = plan[db.txCount] ?? 'ok';
    ++db.txCount;
    const pending = [];
    const tx = { error: null, objectStore: () => ({ delete: k => pending.push(k), put: () => {} }), commit() { db.commits = (db.commits || 0) + 1; } };
    setTimeout(() => {
      if (outcome === 'ok') { db.persistedDeletes.push(...pending); tx.oncomplete(); }
      else { tx.error = new Error('quota'); tx.onerror(); }
    }, 5);
    return tx;
  };
  return db;
}
const newState = (db) => ({ db, ops: [], timer: 0, flushing: null, keys: new Set(['a.cfg', 'b.cfg', 'c.cfg']), inputs: new Map(),
  tracking: true, checkpoint: new Map(), kept: new Map(), cpGen: 0, cpStored: 0, namespace: 'test', mountpoint: '/swg', failures: 0, stats: { flushes: 0, puts: 0, deletes: 0, failed: 0 } });
const settle = (ms = 60) => new Promise(r => setTimeout(r, ms));

// 1. success path: a write during an in-flight flush is chained after it
{
  const lib = makeLib(), db = makeDb(['ok', 'ok']), st = newState(db);
  lib.queue(st, 'del', 'a.cfg');
  await settle(1);
  check(!!st.flushing, 'first flush in flight');
  lib.queue(st, 'del', 'b.cfg');
  await settle();
  check(db.txCount === 2 && st.ops.length === 0 && db.persistedDeletes.includes('b.cfg'), `success chains the queued op (tx=${db.txCount}, ops=${st.ops.length})`);
}
// 2. E5-497 claim 5: the in-flight flush fails; the op queued meanwhile still gets flushed
{
  const lib = makeLib(), db = makeDb(['fail', 'ok']), st = newState(db);
  lib.queue(st, 'del', 'a.cfg');
  await settle(1);
  lib.queue(st, 'del', 'b.cfg');
  await settle(10);
  check(db.txCount === 1 && st.ops.length === 2 && st.ops[0][1] === 'a.cfg' && !!st.timer, `failed batch kept ahead of the queued op, retry pending (ops=${st.ops.length})`);
  check(st.keys.has('a.cfg'), 'the failed delete\'s key is restored for the replay');
  await settle(80);
  check(db.txCount === 2, `the retry flushes both (tx=${db.txCount})`);
  check(st.ops.length === 0 && !st.timer && !st.flushing, `nothing stranded (ops=${st.ops.length} timer=${!!st.timer})`);
  check(db.persistedDeletes.includes('b.cfg') && db.persistedDeletes.includes('a.cfg'), 'FILES-12: a.cfg (failed batch) and b.cfg both persisted');
  check(st.failures === 0 && st.stats.failed === 1, 'failure count reset after success');
  check(logged.some(s => s.includes('quota')), 'the failure is still logged');
}
// 3. a persistently failing flush backs off (doubling delay) instead of spinning, and keeps its batch
{
  const lib = makeLib(), db = makeDb(['fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail']), st = newState(db);
  lib.queue(st, 'del', 'c.cfg');
  await settle(200);   // attempts at ~0, +20, +40, +80 ms -> 4; a tight loop would make hundreds
  check(db.txCount >= 3 && db.txCount <= 5, `backoff, no tight loop (tx=${db.txCount})`);
  check(st.ops.length === 1 && st.ops[0][1] === 'c.cfg' && !!st.timer && st.keys.has('c.cfg'), 'batch still kept with a retry pending');
  check(typeof lib.retryDelay === 'function' && lib.retryDelay(1) === 20 && lib.retryDelay(2) === 40 && lib.retryDelay(30) === 30000, 'doubling delay capped at 30 s');
  clearTimeout(st.timer); st.timer = 0;
}
// 4. an explicit flush() (pagehide / page) retries at once and reports success; the transaction is committed early
{
  const lib = makeLib(), db = makeDb(['fail', 'ok']), st = newState(db);
  lib.queue(st, 'del', 'a.cfg');
  await settle(10);
  check(db.txCount === 1 && !!st.timer, 'first attempt failed, retry pending');
  let ok = false; await lib.flushState(st).then(() => { ok = true; }, () => {});
  check(ok && db.txCount === 2 && db.persistedDeletes.includes('a.cfg') && !st.timer, `explicit flush retried at once (tx=${db.txCount})`);
  check(db.commits === 2, `tx.commit() called per batch (${db.commits})`);
}
await settle(20);
check(unhandled.length === 0, `no unhandled rejection from timer-started flushes (${unhandled.length})`);
console.log(`userfs_flush_retry_test: ${checks} checks, ${fails} failures`);
process.exit(fails ? 1 : 0);
