// save_checkpoint_test page side (node). IndexedDB is a mock kept in $SWG_IDB_FILE; a transaction lands when commit()
// is called on it (what a browser guarantees once the page dies), so process.exit right after an event handler is a
// tab that went away.
if (typeof ENVIRONMENT_IS_PTHREAD === 'undefined' || !ENVIRONMENT_IS_PTHREAD) {
  const fs = require('fs'), v8 = require('v8'), file = process.env.SWG_IDB_FILE;
  const store = fs.existsSync(file) ? v8.deserialize(fs.readFileSync(file)) : new Map();
  const idb = globalThis.__idb = { commits: 0, puts: [] };
  const db = { transaction() {
    const pending = []; let landed = false;
    const land = () => { if (landed) return; landed = true;
      for (const [k, v] of pending) if (v === undefined) store.delete(k); else store.set(k, v);
      if (pending.length) { fs.writeFileSync(file, v8.serialize(store)); ++idb.commits; idb.puts.push(...pending.filter(p => p[1]).map(p => [p[0], p[1].size ?? p[1].contents?.length])); } };
    const tx = { error: null, commit: land, objectStore: () => ({ put: (v, k) => pending.push([k, structuredClone(v)]), delete: k => pending.push([k]),
      getAll() { const r = {}; setTimeout(() => { r.result = [...store.values()]; r.onsuccess(); }); return r; } }) };
    setTimeout(() => { land(); tx.oncomplete?.(); }, 3);
    return tx;
  } };
  globalThis.indexedDB = { open() { const r = { result: db }; setTimeout(() => r.onsuccess()); return r; } };
  Module.preRun = [() => {
    addRunDependency('userfs');
    Module.SWGUSERFS.attach({ mountpoint: '/swg', namespace: 'save-test' }).then(() => { FS.chdir('/swg'); removeRunDependency('userfs'); });
  }];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  Module.onRuntimeInitialized = () => { if (process.argv[2] === 'play') setTimeout(async () => {
    let checks = 0, fails = 0;
    const check = (ok, what) => { ++checks; if (!ok) ++fails; console.log((ok ? 'ok   ' : 'FAIL ') + what); };
    const has = f => { const e = store.get('\0checkpoint')?.files.find(e => e.path === f); return e?.contents ? e.contents[4] - 97 : -1; };   // what the next start gets
    const inSession = f => FS.analyzePath('/swg/' + f).exists;
    const chat = 'profiles/p/g/1.cht', hide = v => { document.visibilityState = v; document.dispatchEvent(new Event('visibilitychange')); };
    while (_swgt_frames() < 5) await sleep(5);
    // Leave prompt, player stays: saved before the prompt can open, in one transaction, and nothing closes.
    _swgt_state(1);
    let c = idb.commits;
    check(swgT.unload() === 1, 'beforeunload asks the player');
    check(_swgt_runs() === 1 && has(chat) === 1 && idb.commits === c + 1, `saved before the prompt (runs ${_swgt_runs()}, commits ${idb.commits - c}, chain ${_swgt_micros()} us)`);
    await sleep(60);
    const f = _swgt_frames(); await sleep(60);
    check(_swgt_closes() === 0 && _swgt_frames() > f, 'Stay: no close message, the game runs on');
    // Again without a change: nothing is stored twice.
    c = idb.commits; swgT.unload(); await sleep(60);
    check(idb.commits === c, `unchanged state is not saved again (commits ${idb.commits - c})`);
    // Hidden: saved; the unchanged .ca is not rewritten.
    c = idb.commits; idb.puts.length = 0; _swgt_state(2); hide('hidden'); await sleep(60);
    check(has(chat) === 2 && idb.commits === c + 1, `hidden page saved (commits ${idb.commits - c})`);
    check(!inSession(chat) && !inSession('local_machine_options.iff'), 'the session does not see the checkpoint (native writes these at exit only)');
    hide('visible'); await sleep(30);
    // The game thread is loading: the event returns at once, and all requests made meanwhile share one save later.
    _swgt_busy(1500); await sleep(700);
    let runs = _swgt_runs(), t = performance.now();
    _swgt_state(3); swgT.unload(); swgT.unload(); hide('hidden'); hide('visible');
    t = performance.now() - t;
    check(_swgt_runs() === runs && t < 100, `loading game thread is not waited for (${t.toFixed(0)} ms)`);
    await sleep(1100);
    check(_swgt_runs() === runs + 1 && has(chat) === 3, `one save for all of them (${_swgt_runs() - runs})`);
    // A save in progress is never stored half-way, even when the page flushes meanwhile.
    c = idb.commits; _swgt_slow(40); _swgt_state(4); idb.puts.length = 0;
    globalThis._swg_win32_input_save?.() ?? (typeof _swg_win32_input_save !== 'undefined' && _swg_win32_input_save());
    await sleep(90); const mid = has(chat); Module.SWGUSERFS.flush();
    check(idb.commits === c && mid === 3, 'nothing stored in the middle of a chain');
    await sleep(300); _swgt_slow(0);
    check(idb.commits === c + 1 && has(chat) === 4, `the chain is one transaction (${idb.commits - c})`);
    check(_swgt_osfile_bad() === 0, `OsFile sees the chain's files during it only (${_swgt_osfile_bad()} wrong)`);
    console.log(`save_checkpoint_test(play): ${checks} checks, ${fails} failures`);
    // The tab goes away: only what is committed when the handlers return survives.
    _swgt_state(7);
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
    process.exit(fails ? 1 : 0);
  }, 50); };
}
