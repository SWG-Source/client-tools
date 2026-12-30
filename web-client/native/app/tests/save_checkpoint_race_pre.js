// save_checkpoint_race (R2-FILES-01): the real userfs over an IndexedDB mock whose batches can fail (cases 1 and 2 from the UB
// lane's review). What counts is what the next page load restores: a second attach over the same store.
const store = new Map(); let failNext = 0, commits = 0;
globalThis.indexedDB = { open() { const r = { result: { transaction() {
  const p = [], tx = { error: null, commit() {}, objectStore: () => ({ put: (v, k) => p.push([k, structuredClone(v)]), delete: k => p.push([k]),
    getAll() { const q = {}; setTimeout(() => { q.result = structuredClone([...store.values()]); q.onsuccess(); }); return q; } }) };
  const f = failNext > 0 && failNext--;
  setTimeout(() => { if (f) { tx.error = Error('QuotaExceededError'); tx.onabort(); } else { if (p.length) ++commits; for (const [k, v] of p) v === undefined ? store.delete(k) : store.set(k, v); tx.oncomplete?.(); } }, 20);
  return tx; } } }; setTimeout(() => r.onsuccess()); return r; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
Module.onRuntimeInitialized = async () => {
  const U = Module.SWGUSERFS; let bad = 0, n = 0, mounts = 0;
  const check = (ok, what) => { ++n; if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + what); };
  const text = f => { try { return FS.readFile(f, { encoding: 'utf8' }); } catch (_) { return null; } };
  await U.attach({ mountpoint: '/swg', namespace: 't' });
  const next = async (inputs = []) => { const m = '/next' + ++mounts; await U.attach({ mountpoint: m, namespace: 't', inputs }); const s = U.mounts.pop(); s.tracking = false; s.db = null; return f => text(m + '/' + f); };
  const chain = fn => { U.hold(1); try { fn(); } finally { U.hold(0); } };
  const w = (f, v) => FS.writeFile('/swg/' + f, v);
  // 1. a save is in flight and fails; a checkpoint writes the same bytes meanwhile
  for (const hold of [false, true]) { const f = hold ? 'b.opt' : 'a.opt';
    w(f, 'OLD'); await U.flush(); failNext = 1; w(f, 'NEW'); await sleep(5);
    if (hold) chain(() => w(f, 'NEW')); else w(f, 'NEW');
    await sleep(1500); check((await next())(f) === 'NEW', `failed batch, ${hold ? 'checkpoint' : 'control'}: next start has '${(await next())(f)}'`); }
  // 2. a chain that stalls with a file truncated: never stored half way, whatever is flushed meanwhile
  w('c.uis', 'GOOD'); await U.flush(); U.HOLD_MS = 100; U.hold(1);
  const s = FS.open('/swg/c.uis', 'w'); w('other.txt', 'x'); await sleep(400); await Promise.race([U.flush(), sleep(200)]);
  check((await next())('c.uis') === 'GOOD', `stalled chain: next start has '${(await next())('c.uis')}'`);
  const b = new TextEncoder().encode('DONE'); FS.write(s, b, 0, 4); FS.close(s); U.hold(0); await sleep(100);
  check((await next())('c.uis') === 'DONE', 'the chain that ended late is stored');
  // 3. the session keeps native's view; the next start has the checkpoint's
  check(text('/swg/c.uis') === 'GOOD', `in-session file is the last own save ('${text('/swg/c.uis')}')`);
  chain(() => { w('new.ca', 'CA'); w('c.uis', 'CP2'); }); await sleep(100);
  check(text('/swg/new.ca') === null && text('/swg/NEW.CA') === null, 'a file only the checkpoint wrote is absent in the session');
  let r = await next(); check(r('new.ca') === 'CA' && r('c.uis') === 'CP2', 'next start has both');
  // 4. a later native-style save wins, also with bytes equal to the session's file; the rest of the checkpoint stays
  w('c.uis', 'GOOD'); await U.flush(); r = await next();
  check(r('c.uis') === 'GOOD' && r('new.ca') === 'CA', `own save after a checkpoint wins ('${r('c.uis')}')`);
  // 5. temporary file, delete, rename (Iff and option files may be replaced that way); a delete in the chain
  w('r.iff', 'R1'); w('gone.txt', 'G'); await U.flush();
  chain(() => { w('r.tmp', 'R2'); FS.unlink('/swg/r.iff'); FS.rename('/swg/r.tmp', '/swg/r.iff'); FS.unlink('/swg/gone.txt'); }); await sleep(100);
  check(text('/swg/r.iff') === 'R1' && text('/swg/r.tmp') === null && text('/swg/gone.txt') === 'G', 'replace by rename: session unchanged');
  r = await next(); check(r('r.iff') === 'R2' && r('r.tmp') === null && r('gone.txt') === null, 'replace by rename: next start has the chain');
  // 6. a change still unsaved when the chain starts is not lost, also when its file is replaced in the chain
  w('p.opt', 'P1'); w('q.opt', 'Q1'); chain(() => { w('p.opt', 'P2'); w('q.tmp', 'Q1'); FS.rename('/swg/q.tmp', '/swg/q.opt'); });
  chain(() => {}); await sleep(100); r = await next(); check(r('p.opt') === 'P1' && r('q.opt') === 'Q1', `own unsaved changes survive ('${r('p.opt')}', '${r('q.opt')}')`);
  // 7. the same chain again: nothing stored; storage full: retried until it lands
  chain(() => w('p.opt', 'P3')); await sleep(100); let c = commits; chain(() => w('p.opt', 'P3')); await sleep(100);
  check(commits === c, 'same state twice: stored once');
  failNext = 2; chain(() => w('p.opt', 'P4')); await sleep(60); check((await next())('p.opt') === 'P3', 'storage full: the previous checkpoint stays whole');
  await sleep(1500); check((await next())('p.opt') === 'P4', 'storage full: lands when there is room again');
  // 8. a large file (chunk rows) and appends to a log outside the chain
  const big = 'z'.repeat(70000); w('big.cht', big); await U.flush(); chain(() => w('big.cht', big + '!')); FS.writeFile('/swg/chat.log', 'l1\n'); FS.writeFile('/swg/chat.log', 'l2\n', { flags: 'a' }); await sleep(100);
  r = await next(); check(r('big.cht') === big + '!' && text('/swg/big.cht') === big && r('chat.log') === 'l1\nl2\n', 'large file and log');
  // 9. a restored checkpoint is the next session's own content: it survives later chains that do not touch the file
  const m2 = '/two'; await U.attach({ mountpoint: m2, namespace: 't' }); const two = U.mounts[U.mounts.length - 1];
  U.hold(1); FS.writeFile(m2 + '/x.opt', 'X'); U.hold(0); await sleep(100); r = await next();
  check(text(m2 + '/big.cht') === big + '!' && r('big.cht') === big + '!' && r('x.opt') === 'X', 'second session: earlier checkpoint kept');
  FS.writeFile(m2 + '/big.cht', 'own'); await U.flushState(two); r = await next(); check(r('big.cht') === 'own', 'second session: own save wins');
  // 9b. (UB lane's review) after a reload the session has the checkpoint's version of a chunked file, the ordinary chunk rows the
  // old one: an append must store the whole file, not only its last chunk
  FS.writeFile(m2 + '/log.cht', 'a'.repeat(40000)); await U.flushState(two); U.hold(1); FS.writeFile(m2 + '/log.cht', 'b'.repeat(40000)); U.hold(0); await sleep(100);
  await U.attach({ mountpoint: '/append', namespace: 't' }); const app = U.mounts[U.mounts.length - 1];
  FS.writeFile('/append/log.cht', '+', { flags: 'a' }); await U.flushState(app); r = await next();
  check(r('log.cht') === 'b'.repeat(40000) + '+', `append after a reload keeps one version (${r('log.cht')?.length} bytes, starts '${r('log.cht')?.[0]}')`);
  // 10. (ds9 3528839e, merged) damaged rows do not stop the start; a stale chunked file goes with its chunks, an ignored one stays whole
  await U.flush(); await sleep(50);
  store.set('bad1', { kind: 'file' }); store.set('bad2', null);
  const chunked = (p, base) => { store.set(p, { path: p, kind: 'file', size: 2, chunks: 2, base }); for (const i of [0, 1]) store.set(p + '\0' + i, { path: p, kind: 'chunk', index: i, bytes: new Uint8Array([65]) }); };
  chunked('stale.cfg', 'other'); chunked('keep.cfg', undefined);
  let started = true; try { await U.attach({ mountpoint: '/three', namespace: 't', inputs: [['stale.cfg', new Uint8Array(1)]], ignoredRootNames: ['keep.cfg'] }); } catch (e) { started = false; }
  const three = U.mounts[U.mounts.length - 1]; check(started, 'damaged rows do not stop the start');
  if (started) {
    check(!store.has('stale.cfg') && !store.has('stale.cfg\0' + 0) && !three.chunks.has('stale.cfg'), 'a replaced large file leaves no chunk rows behind');
    check(store.has('keep.cfg') && store.has('keep.cfg\0' + 0) && store.has('keep.cfg\0' + 1), 'an ignored large file keeps its chunk rows');
    FS.writeFile('/three/Constructor', 'c'); let gone = false; try { FS.unlink('/three/constructor'); gone = !Object.hasOwn(FS.lookupPath('/three').node.contents, 'Constructor'); } catch (_) {}
    check(gone, "a file called Constructor can be deleted as 'constructor'");
    let threw = 0; for (const f of ['../x', '/etc/x', '']) try { U.readFile(f, three); } catch (e) { threw += /outside/.test(e.message); } check(threw === 3, 'readFile stays in the folder');
  }
  console.log(`save_checkpoint_race: ${n} checks, ${bad} failures`); process.exit(bad ? 1 : 0);
};
