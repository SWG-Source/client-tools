// drive.mjs: save_checkpoint_test in a real, headless, software-rendered, muted
// Chromium through the guarded launcher: Stay, then Leave by reload, a tab close, and a reload without any click.
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {readFileSync, writeFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
const D = join(dirname(new URL(import.meta.url).pathname), 'out');
const types = {'.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm'};
const srv = createServer((q, r) => {
  const name = new URL(q.url, 'http://x').pathname.slice(1) || 'index.html';
  try { if (!/^[a-z_]+\.(html|js|wasm)$/.test(name)) throw 0; const body = readFileSync(join(D, name));
    r.writeHead(200, {'Content-Type': types[name.slice(name.lastIndexOf('.'))], 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store'}); r.end(body);
  } catch { r.writeHead(404); r.end(); }
}).listen(0, '127.0.0.1');
await new Promise(ok => srv.once('listening', ok));
const base = `http://127.0.0.1:${srv.address().port}/index.html`, rec = {steps: []};
let browser, last;
try {
  browser = await chromium.launch({headless: true, executablePath: process.env.HOME + '/.local/bin/chromium-automation', env: {...process.env, CHROMIUM_AUTOMATION_GPU: '0'},
    args: ['--mute-audio', '--disable-background-networking', '--disable-extensions', '--disable-sync', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1']});
  rec.browser = browser.version();
  const ctx = await browser.newContext({serviceWorkers: 'block'});
  const open = async (mode, want, click) => {
    const p = last = await ctx.newPage(); p.on('console', m => { if (m.type() === 'error') (rec.console ||= []).push(m.text().slice(0, 300)); }); p.on('pageerror', e => (rec.console ||= []).push(String(e))); p.dialogs = []; p.answer = true;
    p.on('dialog', d => { p.dialogs.push(d.type()); return p.answer ? d.accept() : d.dismiss(); });
    await p.goto(`${base}?mode=${mode}&want=${want}`);
    if (mode === 'play') { await p.waitForFunction(() => Module?._swgt_frames && Module.calledRun !== false && Module._swgt_frames() > 10, null, {timeout: 60000}); if (click) await p.mouse.click(200, 200); }
    return p;
  };
  const read = async (label, want) => {
    const p = await open('read', want); await p.waitForFunction(() => globalThis.__done !== undefined, null, {timeout: 60000});
    const r = await p.evaluate(() => ({rc: __done, out: __out})); await p.close(); rec.steps.push({label, ok: r.rc === 0, out: r.out});
  };
  let p = await open('play', 0, true);
  await p.evaluate(() => Module._swgt_state(1)); p.answer = false;
  await p.reload({timeout: 3000}).catch(() => {});   // Stay
  await p.waitForTimeout(300);
  const f0 = await p.evaluate(() => Module._swgt_frames()); await p.waitForTimeout(300);
  const stay = await p.evaluate(() => ({frames: Module._swgt_frames(), closes: Module._swgt_closes(), runs: Module._swgt_runs(), us: Module._swgt_micros(), stats: Module.SWGUSERFS.mounts[0].stats}));
  rec.steps.push({label: 'Stay: prompt shown, saved, still running, not closed', ok: p.dialogs.length === 1 && stay.frames > f0 && stay.closes === 0 && stay.runs === 1, stay, dialogs: p.dialogs});
  await read('after Stay (second tab)', 1);
  await p.evaluate(() => Module._swgt_state(2)); p.answer = true; await p.mouse.click(210, 210);
  await p.reload(); rec.steps.push({label: 'prompt again on reload', ok: p.dialogs.length === 2}); await p.close();
  await read('reload + Leave', 2);
  p = await open('play', 0, true); await p.evaluate(() => Module._swgt_state(3));
  await p.close({runBeforeUnload: true}); if (!p.isClosed()) await p.waitForEvent('close', {timeout: 10000});
  await read('tab closed', 3);
  p = await open('play', 0, false); await p.evaluate(() => Module._swgt_state(4)); await p.reload(); await p.close();
  await read('reload without a click (no prompt)', 4);
  // Crash and storage full: whatever was stored before must still be there, whole.
  const crash = async p => { const c = await ctx.newCDPSession(p); const gone = p.waitForEvent('crash', {timeout: 10000}); c.send('Page.crash').catch(() => {}); await gone; await p.close().catch(() => {}); };
  const hide = p => p.evaluate(() => { Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true}); document.dispatchEvent(new Event('visibilitychange')); });
  p = await open('play', 0, true); await p.evaluate(() => Module._swgt_state(5)); await p.waitForTimeout(200); await crash(p);
  await read('crash while visible: the last save (4) is whole', 4);
  p = await open('play', 0, true); await p.evaluate(() => Module._swgt_state(6)); await hide(p); await p.waitForTimeout(1500); await crash(p);
  await read('crash after the tab was hidden: saved (6)', 6);
  p = await open('play', 0, true); await p.evaluate(() => Module._swgt_state(7)); hide(p).catch(() => {}); await crash(p);   // no wait: at some point of the save
  { const n = rec.steps.length; await read('crash during the save: old', 6); await read('crash during the save: new', 7);
    const [o, w] = rec.steps.splice(n); rec.steps.push({label: 'crash during the save: all old or all new, never mixed', ok: o.ok !== w.ok, got: o.ok ? 'old' : w.ok ? 'new' : 'MIXED', out: o.ok || w.ok ? [] : [...o.out, ...w.out]}); }
  p = await open('play', 0, true); await p.evaluate(() => Module._swgt_state(8)); await hide(p); await p.waitForTimeout(1500);
  const q = await ctx.newCDPSession(p), origin = new URL(base).origin;
  await q.send('Storage.overrideQuotaForOrigin', {origin, quotaSize: 1});
  await p.waitForTimeout(35000);   // Chromium goes on with the free space it last asked for, for up to half a minute
  const quota = await p.evaluate(() => navigator.storage.estimate());
  await p.evaluate(() => Module._swgt_state(9)); await hide(p); await p.waitForTimeout(1500);
  const full = await p.evaluate(() => ({failed: Module.SWGUSERFS.mounts[0].stats.failed, frames: Module._swgt_frames()}));
  rec.steps.push({label: 'storage full: the write was refused, the client runs on', ok: full.failed > 0 && full.frames > 10, full, quota});
  await read('storage full: the save before it (8) is whole', 8);
  await q.send('Storage.overrideQuotaForOrigin', {origin}); await p.waitForFunction(() => { const m = Module.SWGUSERFS.mounts[0]; return !m.flushing && !m.timer && !m.ops.length; }, null, {timeout: 60000});
  await read('space again: the refused save (9) arrives by itself', 9); await p.close();
  // Two tabs of one game folder: the later save wins; a tab that changed nothing leaves the other's save alone.
  const leave = async (p, state) => { await p.evaluate(s => Module._swgt_state(s), state); await p.close({runBeforeUnload: true}); if (!p.isClosed()) await p.waitForEvent('close', {timeout: 10000}); };
  let a = await open('play', 0, true), b = await open('play', 0, true);
  await leave(a, 10); await leave(b, 11); await read('two tabs: the one closed last wins (11)', 11);
  a = await open('play', 0, true); b = await open('play', 0, true);
  await leave(b, 12); await leave(a, 11); await read('two tabs: B saved 12, A closes with what it had loaded (11): 12 stays', 12);
  rec.ok = rec.steps.every(s => s.ok);
} catch (e) { rec.error = String(e.stack || e); rec.ok = false; rec.page = await last?.evaluate(() => ({out: __out.slice(-20), dep: Module._swgt_frames?.()})).catch(String); }
finally { await browser?.close().catch(() => {}); srv.close(); }
writeFileSync(join(D, '..', 'result.json'), JSON.stringify(rec, null, 1));
console.log(JSON.stringify({ok: rec.ok, full: rec.steps.find(s => s.full), browser: rec.browser, steps: rec.steps.map(s => [s.label, s.ok]), stay: rec.steps[0]?.stay, error: rec.error, page: rec.page, console: rec.console}, null, 1));
process.exit(rec.ok ? 0 : 1);
