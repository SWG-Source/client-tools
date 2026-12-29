// SwgClient boot trial (win32 worker). Headless chromium-automation (software GL),
// COOP/COEP, loopback-only server, every other origin blocked. Writes boot-log.txt
// and result.json next to this file.
//   node trial.mjs [deadline-ms]
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {readFileSync, writeFileSync} from 'node:fs';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createNativeApp} from '../../../lib/native-app.js';

// Both launchers share the same Classic gateway. Keep each trial's output beside its entry point.
const here = new URL('.', pathToFileURL(process.argv[1]));
const local = s => new URL(s, here);
const save = (k, v) => writeFileSync(local(k), typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');
const health = () => JSON.parse(execFileSync(join(process.env.HOME, '.local/bin/system-safety-status'), {encoding: 'utf8'}));
if (!process.env.SWG_INSTALL) throw Error('Set SWG_INSTALL to a Classic game folder');
const folder = resolve(process.env.SWG_INSTALL);
const appDir = resolve(process.env.SWG_NATIVE_APP || fileURLToPath(new URL('../../../native-app/', import.meta.url)));
const game = {status: async () => ({ready: true, folder})};
const route = createNativeApp({appDir, game, followGame: true});
const sha = b => createHash('sha256').update(b).digest('hex');
const trace = {install: folder, cfgs: {}};
const offer = new Map([
  ['/native-boot.mjs', [readFileSync(local('../../../public/native/boot.mjs')), 'text/javascript']],
  ['/boot.mjs', [readFileSync(local('boot.mjs')), 'text/javascript']],
  ['/SwgClient.mjs', [readFileSync(join(appDir, 'SwgClient.mjs')), 'text/javascript']],
  ['/SwgClient.wasm', [readFileSync(join(appDir, 'SwgClient.wasm')), 'application/wasm']],
]);
const headers = {'Cache-Control': 'no-store', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff'};
const guard = health(); save('guard-start.log', guard);
if (!(guard.healthy && !guard.fault && guard.ready_for_guarded_browser)) throw Error('preflight guard: not ready');
const report = {started: new Date().toISOString(), unexpected: 0, blocked: 0, viewport: process.env.SWG_VIEWPORT || '800x600'};
const archiveTimes = [];
const srv = createServer((req, res) => {
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  if (req.socket.remoteAddress !== '127.0.0.1' || req.method !== 'GET') { report.unexpected++; res.writeHead(403); res.end(); return; }
  if (req.url.startsWith('/native/archive/')) archiveTimes.push(Date.now());
  if (req.url.startsWith('/native/archive/') || req.url.startsWith('/native/cfg/') || req.url === '/native/config.json') {
    if (req.url.startsWith('/native/archive/')) report.archive = (report.archive || 0) + 1;
    route(req, res).catch(error => res.destroy(error));
    return;
  }
  if (req.url === '/') { res.writeHead(200, {'Content-Type': 'text/html;charset=utf-8'}); res.end('<!doctype html><meta charset=utf-8><title>SwgClient</title><canvas id="canvas" width="640" height="480"></canvas><canvas id="draw" width="640" height="480" hidden></canvas>'); return; }
  const o = offer.get(req.url);
  if (o) { res.writeHead(200, {'Content-Type': o[1]}); res.end(o[0]); return; }
  report.unexpected++; res.writeHead(404); res.end();
});
let browser;
// SWG_VIEWPORT=WxH (default 800x600)
const [VW, VH] = (process.env.SWG_VIEWPORT || '800x600').split('x').map(Number);
const VIEWPORT = {width: VW, height: VH};
// Hard memory cap (coordinator, 2026-12-21): the browser's memory is polled every
// second (its systemd scope's memory.current when the browser runs in its own
// cgroup, else the summed PSS of every descendant process); at 6 GiB the run is
// ended cleanly and recorded as "memcap".
import {readdirSync} from 'node:fs';
const MEMCAP = 6 * 1024 ** 3;
const ownCgroup = readFileSync('/proc/self/cgroup', 'utf8').trim().split('::')[1];
function descendants(root) {
  const kids = new Map();
  for (const p of readdirSync('/proc')) if (/^\d+$/.test(p)) try {
    const st = readFileSync(`/proc/${p}/stat`, 'utf8');
    const ppid = +st.slice(st.lastIndexOf(')') + 2).split(' ')[1];
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(+p);
  } catch {}
  const out = [], q = [root];
  while (q.length) for (const c of kids.get(q.pop()) || []) { out.push(c); q.push(c); }
  return out;
}
function browserMemory() {
  const pids = descendants(process.pid);
  for (const p of pids) try {
    const cg = readFileSync(`/proc/${p}/cgroup`, 'utf8').trim().split('::')[1];
    if (cg && cg !== ownCgroup) return {method: 'cgroup ' + cg, bytes: +readFileSync('/sys/fs/cgroup' + cg + '/memory.current', 'utf8')};
  } catch {}
  let bytes = 0;
  for (const p of pids) try { const m = /Pss:\s+(\d+)/.exec(readFileSync(`/proc/${p}/smaps_rollup`, 'utf8')); if (m) bytes += +m[1] * 1024; } catch {}
  return {method: 'pss of ' + pids.length + ' processes', bytes};
}
let memcapHit = null, memPeak = 0, memMethod = null;
const memTimer = setInterval(() => {
  if (!browser) return;
  const m = browserMemory();
  memMethod = m.method; memPeak = Math.max(memPeak, m.bytes);
  if (m.bytes >= MEMCAP && !memcapHit) {
    memcapHit = {bytes: m.bytes, at: new Date().toISOString()};
    console.error('memcap: browser memory ' + (m.bytes / 1024 ** 3).toFixed(2) + ' GiB >= 6 GiB, ending the run');
    browser.close().catch(() => {});
  }
}, 1000);
async function workerStacks(ctx, page) {
  const cdp = await ctx.newCDPSession(page);
  const workers = new Map(), stacks = {}, waits = new Map();
  let next = 1;
  cdp.on('Target.attachedToTarget', e => workers.set(e.sessionId, e.targetInfo.url + ' ' + e.targetInfo.title));
  cdp.on('Target.receivedMessageFromTarget', e => {
    const m = JSON.parse(e.message);
    if (m.id && waits.has(e.sessionId + ':' + m.id)) { waits.get(e.sessionId + ':' + m.id)(m); waits.delete(e.sessionId + ':' + m.id); }
    if (m.method === 'Debugger.paused')
      stacks[e.sessionId] = m.params.callFrames.slice(0, 40).map(f => (f.functionName || '(anonymous)') + ' @' + (f.url || '').split('/').pop() + ':' + f.location.lineNumber);
  });
  const send = (sessionId, method, params = {}) => new Promise(ok => {
    const id = next++;
    waits.set(sessionId + ':' + id, ok);
    cdp.send('Target.sendMessageToTarget', {sessionId, message: JSON.stringify({id, method, params})}).catch(e => ok({error: String(e)}));
    setTimeout(() => ok({timeout: true}), 3000);
  });
  await cdp.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: false});
  await new Promise(d => setTimeout(d, 1000));
  for (const id of workers.keys()) { await send(id, 'Debugger.enable'); await send(id, 'Debugger.pause'); }
  await new Promise(d => setTimeout(d, 3000));
  const out = {workers: workers.size, paused: Object.keys(stacks).length, threads: []};
  for (const [id, name] of workers) out.threads.push({worker: name.trim(), stack: stacks[id] || null});
  for (const id of workers.keys()) await send(id, 'Debugger.resume');
  return out;
}
try {
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const get = async (path, headers = {}) => {
    const response = await fetch(origin + '/native/' + path, {headers});
    if (!response.ok) throw Error(path + ' ' + response.status);
    return response;
  };
  const launch = await (await get('config.json')).json();
  if (!launch.ready) throw Error('The Classic gateway could not open this game folder');
  const boot = {'X-SWG-Boot': launch.bootId};
  const catalog = await (await get('archive/manifest', {...boot, 'X-SWG-Archive': 'range-v1'})).json();
  const rows = catalog.files.map(f => [f.name, f.bytes, f.priority]).sort();
  trace.catalog = {entries: rows.length, mounts: rows.filter(r => r[2] !== null).length, sha256: sha(JSON.stringify(rows))};
  trace.edition = launch.edition;
  const names = new Set(rows.map(r => r[0])), mounted = [];
  for (const cfg of launch.cfgs) {
    const bytes = Buffer.from(await (await get('cfg/' + cfg, boot)).arrayBuffer());
    trace.cfgs[cfg] = {sha256: sha(bytes)};
    for (const line of bytes.toString('latin1').split(/\r?\n/)) {
      const m = /^\s*(searchTree|searchTOC)_\d+_(\d+)\s*=\s*(\S+)/.exec(line);
      if (m) mounted.push({cfg, priority: +m[2], name: m[3], inCatalog: names.has(m[3])});
    }
  }
  trace.cfgMounts = mounted.length;
  trace.missingFromCatalog = mounted.filter(m => !m.inCatalog);
  archiveTimes.length = 0;
  report.archive = 0;
  browser = await chromium.launch({headless: true, executablePath: join(process.env.HOME, '.local/bin/chromium-automation'),
    env: {...process.env, CHROMIUM_AUTOMATION_GPU: '0'},
    args: ['--mute-audio', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-background-networking',
      '--disable-extensions', '--disable-sync', '--no-first-run', '--no-default-browser-check', '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1']});
  report.version = browser.version();
  const ctx = await browser.newContext({serviceWorkers: 'block', viewport: VIEWPORT});
  await ctx.route('**/*', r => { if (new URL(r.request().url()).origin !== origin) { report.blocked++; return r.abort(); } return r.continue(); });
  const page = await ctx.newPage();
  const consoleLines = [];
  page.on('console', m => consoleLines.push(m.type() + ' ' + m.text()));
  page.on('pageerror', e => consoleLines.push('pageerror ' + e.message));
  page.on('dialog', d => { consoleLines.push('dialog ' + d.type() + ' ' + d.message()); d.accept(); });
  await page.goto(origin + '/', {timeout: 10000});
  await page.focus('#canvas').catch(() => {});
  const deadline = Number(process.argv[2] || 30000);
  let crashed = false;
  page.on('crash', () => { crashed = true; consoleLines.push('page crash ' + new Date().toISOString()); });
  const result = await page.evaluate(o => import('/boot.mjs').then(m => m.start(o)),
    {cfgs: launch.cfgs, args: launch.args, bootId: launch.bootId, deadline}).catch(e => ({how: crashed ? 'page-crash' : 'evaluate-error', what: String(e.message || e).slice(0, 300), lines: [], heartbeat: consoleLines.filter(l => l.includes('[hb] ')).map(l => l.slice(l.indexOf('[hb] ') + 5)), callMainAt: Date.now() - deadline}));
  if (crashed) report.crashed = true;
  if (memcapHit) { result.how = 'memcap'; }
  // stacks of every worker (pthread) at the deadline, through the page's CDP
  // session: auto-attach to the dedicated workers, Debugger.pause each one.
  report.stacks = (crashed || memcapHit) ? {error: 'page crashed'} : await workerStacks(ctx, page).catch(e => ({error: String(e)}));
  // what the visible HWND shows at the end (no input is ever typed)
  await page.locator('#canvas').screenshot({path: new URL('canvas.png', here).pathname, timeout: 5000}).catch(e => consoleLines.push('screenshot ' + e.message));
  const t0 = result.callMainAt;
  report.archiveReads = {count: archiveTimes.length, firstMs: archiveTimes.length ? archiveTimes[0] - t0 : null,
    lastMs: archiveTimes.length ? archiveTimes[archiveTimes.length - 1] - t0 : null,
    per10s: archiveTimes.reduce((a, t) => { const k = Math.floor((t - t0) / 10000) * 10; a[k] = (a[k] || 0) + 1; return a; }, {})};
  report.heartbeat = result.heartbeat;
  Object.assign(report, {trace, mounts: result.mounts, how: result.how, code: result.code, what: result.what, ms: result.ms, registry: result.registry});
  if (!memcapHit) await page.locator('#canvas').count().catch(() => 0);
  save('boot-log.txt', result.lines.join('\n') + '\n\n--- console ---\n' + consoleLines.join('\n') + '\n');
  await ctx.close().catch(() => {});
} finally {
  clearInterval(memTimer);
  report.memory = {method: memMethod, peakGiB: +(memPeak / 1024 ** 3).toFixed(2), capGiB: 6, memcap: memcapHit};
  if (memcapHit) report.how = 'memcap';
  await browser?.close().catch(() => {});
  if (srv.listening) { srv.closeAllConnections(); await new Promise(d => srv.close(d)); }
  await route.close();
  await new Promise(d => setTimeout(d, 2300));
  const end = health(); save('guard-end.log', end);
  report.healthy = end.healthy && !end.fault;
  report.ended = new Date().toISOString();
  save('result.json', report);
  console.log(JSON.stringify(report));
}
