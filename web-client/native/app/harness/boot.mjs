// Page side of the SwgClient boot trial (win32 worker).
// Lays out the game directory as the native launcher sees it (/swg,
// the loose cfgs only; TRE archives are not mounted at this stage), mounts the per-account
// profile (/profile, IDBFS: registry hive), makes /swg the current directory and runs
// the launcher's command line: SwgClient_r.exe --
import SwgClient from '/SwgClient.mjs';
import {bindArchives, hasArchiveExports} from '/native-boot.mjs';

export async function start(options) {
  const lines = [];
  const log = (kind, t) => { lines.push(kind + ' ' + t); (kind === 'err' ? console.error : console.log)(t); };
  let finish;
  const done = new Promise(r => finish = r);
  const Module = await SwgClient({
    canvas: document.getElementById('draw'),   // Codex: renderer worker draws to hidden #draw
    print: t => log('out', t),
    printErr: t => log('err', t),
    onExit: code => finish({how: 'exit', code}),
    onAbort: what => finish({how: 'abort', what: String(what)}),
    SWG_KEYBOARD_LAYOUT: options.layout || '00000409',
    SWG_CANVAS: '#canvas',
    thisProgram: '/swg/SwgClient_r.exe',
    locateFile: f => '/' + f,
    mainScriptUrlOrBlob: '/SwgClient.mjs'
  });
  const FS = Module.FS;
  FS.mkdir('/swg');
  for (const name of options.cfgs) {
    const r = await fetch('/native/cfg/' + name, {headers: {'X-SWG-Boot': options.bootId}});
    if (!r.ok) throw Error('cfg ' + name + ' ' + r.status);
    FS.writeFile('/swg/' + name, new Uint8Array(await r.arrayBuffer()));
  }
  FS.mkdir('/profile');
  FS.mount(Module.IDBFS, {}, '/profile');
  await new Promise((ok, bad) => FS.syncfs(true, e => e ? bad(e) : ok()));
  // Bind the sealed archive catalog before callMain, as the gateway page does.
  // The native cfgs' own searchTOC/searchTree keys name these archives.
  const r = await fetch('/native/archive/manifest', {mode: 'same-origin', credentials: 'omit', cache: 'no-store', headers: {'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': options.bootId}});
  if (!r.ok) throw Error('archive manifest ' + r.status);
  const catalog = await r.json();
  if (!hasArchiveExports(Module)) throw Error('build has no archive exports');
  const mounts = bindArchives(Module, catalog);
  log('out', '[harness] bound ' + catalog.files.length + ' archives (' + catalog.edition + '), ' + mounts.length + ' with a priority');
  FS.chdir('/swg');
  // 1 Hz heartbeat: the user32 pump words (shared memory, read directly) and the
  // display bridge's page-side counters (Module.swgScreen, Codex's renderer).
  const diag = Module._swg_win32_pump_diag ? Math.trunc(Number(Module._swg_win32_pump_diag()) / 4) : 0;
  const heartbeat = [];
  const t0 = performance.now();
  const beat = setInterval(() => {
    const h = new Int32Array(Module.HEAPU8.buffer), sc = Module.swgScreen;
    const hbEntry = ({s: Math.round((performance.now() - t0) / 1000), peek: diag ? Atomics.load(h, diag) : null, get: diag ? Atomics.load(h, diag + 1) : null,
      lastMsg: diag ? '0x' + (Atomics.load(h, diag + 2) >>> 0).toString(16) : null, screen: sc ? {active: sc.active, shown: sc.shown, failed: sc.failed, w: sc.width, h: sc.height} : null, heapMB: Math.round(Module.HEAPU8.buffer.byteLength / 1048576)});
    heartbeat.push(hbEntry); console.log('[hb] ' + JSON.stringify(hbEntry));
  }, 1000);
  const stackAt = setTimeout(() => { if (diag) Atomics.store(new Int32Array(Module.HEAPU8.buffer), diag + 4, 1); }, Math.max(0, (options.deadline || 30000) - 5000));
  const callMainAt = Date.now();
  Module.callMain(options.args);
  const timeout = new Promise(r => setTimeout(() => r({how: 'deadline'}), options.deadline || 30000));
  const result = await Promise.race([done, timeout]);
  clearInterval(beat); clearTimeout(stackAt);
  result.heartbeat = heartbeat; result.callMainAt = callMainAt;
  result.stackRequest = diag ? Atomics.load(new Int32Array(Module.HEAPU8.buffer), diag + 4) : null;
  result.ms = Math.round(performance.now() - t0);
  result.lines = lines;
  result.mounts = mounts.length;
  try { result.registry = FS.readdir('/profile'); } catch (e) { result.registry = String(e); }
  return result;
}
