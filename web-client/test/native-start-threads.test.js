// A start must not stay black for good when one helper thread of the client never gets its script (seen once on a slow line).
// The pool code is that of the generated loader; SWG_TEST_LOADER=<path of a built SwgClient.mjs> tests the loader's own text instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { boot } from '../public/native/boot.mjs';

const { guardClientStart, START_LIMITS } = boot;

const PAGE = 'http://127.0.0.1:8787/native/SwgClient.mjs', THREADS = 23, TAG = 'A'.repeat(43);
const FAILED = 'The game did not finish starting. Reload the page to try again.', LOADING = 'The game is still loading.';
const POOL = `var PThread={unusedWorkers:[],pthreads:{},initMainThread(){var pthreadPoolSize=23;while(pthreadPoolSize--)PThread.allocateUnusedWorker();
addOnPreRun(async()=>{var pthreadPoolReady=PThread.loadWasmModuleToAllWorkers();addRunDependency();await pthreadPoolReady;removeRunDependency()})},
terminateAllThreads:()=>{for(var worker of Object.values(PThread.pthreads))terminateWorker(worker);for(var worker of PThread.unusedWorkers)terminateWorker(worker);PThread.unusedWorkers=[];PThread.pthreads={}},
loadWasmModuleToWorker:worker=>new Promise(onFinishedLoading=>{worker.onmessage=({data:d})=>{var cmd=d.cmd;switch(cmd){case 3:onFinishedLoading(worker);break;case 9:Module[d.handler](...d.args);break;default:if(cmd)err("unknown command "+cmd)}};
worker.onerror=e=>{err("worker sent an error! "+e.message);throw e};var handlers=[];for(var handler of["onExit","onAbort","print","printErr"])if(Module.propertyIsEnumerable(handler))handlers.push(handler);worker.postMessage({cmd:1,handlers,wasmMemory,wasmModule})}),
async loadWasmModuleToAllWorkers(){let pthreadPoolReady=Promise.all(PThread.unusedWorkers.map(PThread.loadWasmModuleToWorker));return pthreadPoolReady},
allocateUnusedWorker(){var worker;worker=new Worker(new URL("SwgClient.mjs",import.meta.url),{type:"module",name:"em-pthread"});PThread.unusedWorkers.push(worker);return worker},
getNewWorker(){if(PThread.unusedWorkers.length==0){var newWorker=PThread.allocateUnusedWorker();PThread.loadWasmModuleToWorker(newWorker)}return PThread.unusedWorkers.pop()}};`;
function poolText() {
  if (!process.env.SWG_TEST_LOADER) return POOL;
  const s = readFileSync(process.env.SWG_TEST_LOADER, 'utf8'), from = s.indexOf('var PThread={'), to = s.indexOf('};const STACK_ALIGN', from);
  assert.ok(from > 0 && to > from, 'the pool of this loader was not found');
  assert.ok(s.includes('startWorker=()=>{postMessage({cmd:3})'), 'a thread of this loader reports in another way: threadReports() in boot.mjs must follow');
  return s.slice(from, to + 2);
}
// The client's start as the loader does it: 23 threads at once, then the program, then every thread is given it and waited for.
const client = new Function('Module', 'program', 'scriptURL', `
  const ENVIRONMENT_IS_PTHREAD=false,ENVIRONMENT_IS_WASM_WORKER=false,CMD_CHECK_MAILBOX=4,CMD_SPAWN_THREAD=5,CMD_CLEANUP_THREAD=6;
  const _pthread_self=()=>1,wasmMemory={},wasmModule={},err=t=>Module.printErr?.(t),pre=[],addOnPreRun=f=>pre.push(f),addRunDependency=()=>{},removeRunDependency=()=>{};
  var terminateWorker=worker=>{worker.terminate();worker.onmessage=()=>{}};
  ${poolText().replaceAll('import.meta.url', 'scriptURL').replaceAll('"SwgClient.mjs"', 'scriptURL')}
  return (async()=>{PThread.initMainThread();await program();for(const f of pre)await f();Module.PThread=PThread;return Module})();`);

// One clock for everything; behave(n, url) says what the n-th thread does: { script: seconds } it arrives then (Infinity: never),
// { refuse: true } 404, { throws: true } the script arrives and fails on the program.
function machine(t, behave = () => ({})) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const made = [], before = globalThis.Worker, warned = [];
  t.mock.method(console, 'warn', (...a) => warned.push(a.join(' ')));
  class Browser {
    constructor(url, options) {
      Object.assign(this, { url: String(url), options, n: made.length + 1, inbox: [], here: false, dead: false, onmessage: null, onerror: null, heard: [] });
      made.push(this);
      this.plan = behave(this.n, this.url) ?? {};
      if (this.plan.refuse) setTimeout(() => this.fail('404'), 10);
      else if (this.plan.script !== Infinity) setTimeout(() => { this.here = true; for (const m of this.inbox.splice(0)) this.take(m); }, (this.plan.script ?? 0.05) * 1000);
    }
    fail(message) { if (!this.dead) this.onerror?.({ message, preventDefault() {} }); }
    say(data) { if (!this.dead) this.onmessage?.({ data }); }
    take(m) {
      if (this.dead) return;
      this.heard.push(m);
      if (m.cmd !== 1) return;
      if (this.plan.throws) { this.say({ cmd: 9, handler: 'printErr', args: ['worker: onmessage() captured an uncaught exception'] }); this.say({ cmd: 9, handler: 'onAbort', args: ['no memory'] }); this.fail('no memory'); }
      else setTimeout(() => this.say({ cmd: 3 }), 20);
    }
    postMessage(m) { if (this.here) this.take(m); else this.inbox.push(m); }
    terminate() { this.dead = true; }
    addEventListener() {} removeEventListener() {}
  }
  globalThis.Worker = Browser;
  t.after(() => { globalThis.Worker = before; });
  const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  const pass = async seconds => { for (let i = 0; i < seconds * 10; i++) { t.mock.timers.tick(100); await settle(); } };
  return { made, warned, pass, settle, Browser, wait: s => new Promise(ok => setTimeout(ok, s * 1000)) };
}
function run(t, behave, { program = 1, version = '?v=' + TAG, guarded = true } = {}) {
  const m = machine(t, behave), said = [], out = { m, said, module: null, error: null, aborted: 0 };
  const guard = guarded ? guardClientStart({ entry: PAGE, version, onLoading: () => said.push('loading'), onSilent: () => said.push('silent'), onMoving: () => said.push('moving') }) : null;
  const module = { onAbort() { out.aborted++; }, print() {}, printErr() {} };
  client(module, () => m.wait(program), PAGE).then(x => { guard?.finish(x); out.module = x; }, e => { guard?.finish(); out.error = e; });
  return out;
}

test('without the guard one lost script keeps the start waiting for ever', async t => {
  const s = run(t, n => n === 7 ? { script: Infinity } : {}, { guarded: false });
  await s.m.pass(600);
  assert.equal(s.module, null);
  assert.equal(s.m.made.length, THREADS);
});

test('a normal start: 23 threads, all from the address the page has loaded, nothing said, the browser\'s own workers afterwards', async t => {
  const s = run(t);
  await s.m.pass(3);
  assert.ok(s.module);
  assert.equal(s.m.made.length, THREADS);
  assert.ok(s.m.made.every(w => w.url === PAGE + '?v=' + TAG && w.options.name === 'em-pthread' && w.options.type === 'module' && w.heard.length === 1));
  assert.deepEqual(s.said, []);
  assert.equal(globalThis.Worker, s.m.Browser);
  assert.ok(s.module.PThread.unusedWorkers.every(w => w instanceof s.m.Browser && !w.dead));
  await s.m.pass(300);
  assert.deepEqual(s.said, []);
  assert.equal(s.m.made.length, THREADS);
});

test('one script held back for good: a second thread takes its place after 20 s, once, and the player sees nothing', async t => {
  const s = run(t, n => n === 7 ? { script: Infinity } : {});
  await s.m.pass(START_LIMITS.again);
  assert.equal(s.module, null);
  await s.m.pass(5);
  assert.ok(s.module);
  assert.equal(s.m.made.length, THREADS + 1);
  assert.equal(s.m.made[23].url, PAGE + '?again', 'the second one does not wait for the first one\'s request');
  assert.equal(s.m.made[6].dead, true);
  assert.equal(s.m.made.filter(w => !w.dead).length, THREADS);
  assert.ok(s.module.PThread.unusedWorkers.includes(s.m.made[23]));
  assert.deepEqual(s.said, []);
});

test('one script held back 30 s, the second as well: the first that comes is used, nothing is cut off', async t => {
  const s = run(t, n => n === 7 ? { script: 30 } : n === 24 ? { script: 30 } : {});
  await s.m.pass(32);
  assert.ok(s.module);
  assert.equal(s.m.made[6].dead, false);
  assert.equal(s.m.made[23].dead, true);
  assert.deepEqual(s.said, []);
});

test('one script refused once: asked for again after a second', async t => {
  for (const program of [0, 40]) await t.test('program after ' + program + ' s', async t => {
    const s = run(t, n => n === 7 ? { refuse: true } : {}, { program });
    await s.m.pass(program + 3);
    assert.ok(s.module);
    assert.equal(s.m.made.length, THREADS + 1);
    assert.deepEqual(s.said, []);
  });
});

test('one script refused twice: the message at once, not after a minute, and it stays', async t => {
  const s = run(t, n => n === 7 || n === 24 ? { refuse: true } : {}, { program: 5 });
  await s.m.pass(3);
  assert.deepEqual(s.said, ['silent']);
  await s.m.pass(300);
  assert.deepEqual(s.said, ['silent']);
  assert.equal(s.m.made.length, THREADS + 1);
  assert.equal(s.module, null);
});

test('one thread that throws on the program: replaced, its end is not taken for the client\'s; twice: the message', async t => {
  await t.test('once', async t => {
    const s = run(t, n => n === 7 ? { throws: true } : {});
    await s.m.pass(4);
    assert.ok(s.module);
    assert.equal(s.aborted, 0);
    assert.deepEqual(s.said, []);
  });
  await t.test('twice', async t => {
    const s = run(t, n => n === 7 || n === 24 ? { throws: true } : {});
    await s.m.pass(4);
    assert.deepEqual(s.said, ['silent']);
    assert.equal(s.aborted, 0);
  });
});

test('held back for good, the second as well: the message 60 s after the last progress', async t => {
  const s = run(t, n => n === 7 || n === 24 ? { script: Infinity } : {}, { program: 30 });
  await s.m.pass(30 + 58);
  assert.deepEqual(s.said, []);
  await s.m.pass(4);
  assert.deepEqual(s.said, ['silent']);
  await s.m.pass(600);
  assert.deepEqual(s.said, ['silent']);
  assert.equal(s.m.made.length, THREADS + 1);
});

test('it came after all: the message goes and the start ends as usual', async t => {
  const s = run(t, n => n === 7 ? { script: 90 } : n === 24 ? { script: Infinity } : {});
  await s.m.pass(70);
  assert.deepEqual(s.said, ['silent']);
  await s.m.pass(25);
  assert.ok(s.module);
  assert.deepEqual(s.said, ['silent', 'moving']);
});

test('slow, but it moves: threads that come one every 15 s for almost six minutes get no message and no second thread', async t => {
  const s = run(t, n => ({ script: 15 * n }));
  await s.m.pass(15 * THREADS + 2);
  assert.ok(s.module);
  assert.equal(s.m.made.length, THREADS);
  assert.deepEqual(s.said, []);
});

test('a slow line: ten minutes for the program are "still loading", never "did not finish"', async t => {
  const s = run(t, () => ({}), { program: 600 });
  await s.m.pass(599);
  assert.deepEqual(s.said, ['loading']);
  await s.m.pass(3);
  assert.ok(s.module);
  assert.deepEqual(s.said, ['loading', 'moving']);
  assert.equal(s.m.made.length, THREADS);
});

test('a computer on which every thread is late gets one second thread a second, not 23 at once', async t => {
  const s = run(t, n => ({ script: n <= THREADS ? 25 : Infinity }));
  await s.m.pass(27);
  assert.ok(s.module);
  assert.ok(s.m.made.length > THREADS && s.m.made.length <= THREADS + 6, String(s.m.made.length));
  assert.equal(s.m.made.filter(w => !w.dead).length, THREADS);
  assert.deepEqual(s.said, []);
});

test('a loader whose threads report in another way still starts: nothing is replaced or ended', async t => {
  const m = machine(t), guard = guardClientStart({ entry: PAGE });
  const w = new Worker(new URL(PAGE), { type: 'module', name: 'em-pthread' }), got = [];
  w.onmessage = e => got.push(e.data);
  w.postMessage({ cmd: 'load' });
  m.made[0].say({ cmd: 'loaded', extra: 1 });
  assert.deepEqual(got, [{ cmd: 'loaded', extra: 1 }]);
  guard.finish({ PThread: { unusedWorkers: [w] } });
  w.postMessage({ cmd: 'run' });
  assert.equal(m.made.length, 1);
  assert.equal(m.made[0].dead, false);
  await m.pass(1);
  assert.deepEqual(m.made[0].heard.map(x => x.cmd), ['load', 'run']);
});

test('other workers of the page are the browser\'s own, and a thread that was given work is never replaced', async t => {
  const m = machine(t, n => n === 2 ? { script: Infinity } : {}), guard = guardClientStart({ entry: PAGE });
  assert.ok(new Worker('http://127.0.0.1:8787/x.js', { name: 'other' }) instanceof m.Browser);
  const w = new Worker(PAGE, { name: 'em-pthread' });
  w.postMessage({ cmd: 1 }); w.postMessage({ cmd: 2 }, [{}]);
  await m.pass(100);
  assert.equal(m.made.length, 2);
  w.terminate();
  assert.equal(m.made[1].dead, true);
  guard.finish();
});

// The page itself: words, button, and that they go again.
let serial = 0;
function pageOf(t, behave, program = 1) {
  const m = machine(t, behave), entry = `Start${++serial}.mjs`, address = PAGE.replace('SwgClient.mjs', entry);
  const make = tag => ({ tag, children: [], text: '', hidden: false, classes: new Set(), attributes: {}, onclick: null,
    get textContent() { return this.text + this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); },
    set textContent(v) { this.text = String(v); this.children = []; },
    get classList() { const c = this.classes; return { toggle: (n, on) => on ? c.add(n) : c.delete(n), add: n => c.add(n), remove: n => c.delete(n) }; },
    append(...a) { this.children.push(...a); }, setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute() {}, focus() {}, addEventListener() {}, removeEventListener() {} });
  const elements = new Map(), doc = { title: '', createElement: make, getElementById: id => { if (!elements.has(id)) elements.set(id, make(id)); return elements.get(id); },
    addEventListener() {}, removeEventListener() {} };
  const imported = [], key = '__swgStart' + serial;
  globalThis[key] = opts => client(opts, () => m.wait(program), address).then(mod => Object.assign(mod, {
    FS: { mkdir() {}, chdir() {}, writeFile() {}, readdir: () => [], readFile: () => new Uint8Array() }, SWGUSERFS: { async attach() {} }, callMain() { doc.played = true; } }));
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!specifier.startsWith('/native/' + entry)) return next(specifier, context);
    imported.push(specifier);
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export default o => globalThis[${JSON.stringify(key)}](o)`) };
  } });
  const isolated = globalThis.crossOriginIsolated, without = globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES;
  globalThis.crossOriginIsolated = true; globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;
  t.after(() => { hooks.deregister(); delete globalThis[key]; globalThis.crossOriginIsolated = isolated; globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = without; });
  const config = { ready: true, edition: 'historical', entry, present: 'canvas', profileNamespace: 'swg-v1-historical-123456789abc', cfgs: ['client.cfg'], args: ['--'], bootId: '1'.repeat(32) };
  t.mock.method(globalThis, 'fetch', async url => url === '/native/config.json' ? Response.json(config, { headers: { 'X-SWG-Entry-Tag': TAG } }) : new Response('[Client]'));
  t.mock.method(console, 'info', () => {}); t.mock.method(console, 'error', () => {});
  const done = boot(doc);
  done.catch(() => {});
  const turns = async until => { for (let i = 0; i < 400 && !until(); i++) await new Promise(ok => setImmediate(ok)); };
  return { m, doc, status: doc.getElementById('status'), done, imported, entry,
    // boot() reads its files over real turns of the event loop
    async played() { await turns(() => doc.played); assert.equal(doc.played, true, 'the game started'); await turns(() => false); },
    async ready() { await turns(() => m.made.length >= THREADS); assert.ok(m.made.length >= THREADS, 'the start got as far as its threads'); } };
}

test('page: both scripts held back: the words, the button, no more', async t => {
  const p = pageOf(t, n => n === 7 || n === 24 ? { script: Infinity } : {});
  await p.ready();
  assert.deepEqual(p.imported, ['/native/' + p.entry + '?v=' + TAG]);
  assert.ok(p.m.made.every(w => w.url.endsWith(p.entry + '?v=' + TAG)));
  await p.m.pass(55);
  assert.equal(p.status.hidden, true);
  await p.m.pass(8);
  assert.equal(p.status.hidden, false);
  assert.ok(p.status.textContent.startsWith(FAILED), p.status.textContent);
  assert.ok(p.status.classes.has('error'));
  const button = p.status.children.find(c => c.tag === 'button' && c.textContent === 'Reload the page');
  assert.equal(typeof button?.onclick, 'function');
  await p.m.pass(200);
  assert.equal(p.status.children.filter(c => c.tag === 'button' && c.textContent === 'Reload the page').length, 1);
});

test('page: one script held back: the game starts, no word', async t => {
  const p = pageOf(t, n => n === 7 ? { script: Infinity } : {}), seen = new Set();
  await p.ready();
  for (let i = 0; i < 26; i++) { await p.m.pass(1); if (!p.status.hidden) seen.add(p.status.textContent); }
  await p.played();
  assert.ok(![...seen].some(x => x.startsWith(FAILED) || x.startsWith(LOADING)), [...seen].join('|'));
});

test('page: a slow start says "still loading", then plays and the line is gone', async t => {
  const p = pageOf(t, () => ({}), 200), seen = new Set();
  await p.ready();
  for (let i = 0; i < 199; i++) { await p.m.pass(1); if (!p.status.hidden) seen.add(p.status.textContent); }
  assert.ok([...seen].length === 1 && [...seen][0].startsWith(LOADING), [...seen].join('|'));
  await p.m.pass(3);
  await p.played();
  assert.ok(!p.status.textContent.includes('loading'));
});
