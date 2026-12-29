// LOST-CARD-01: the browser takes the graphics card away while the game runs. The player gets a plain message and one button, the
// client's threads end (that closes the relay connection, which says goodbye to the server), and nothing starts by itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';

globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;
const entry = 'lost-card-fixture.mjs';
const source = `
  export const state = { ended: 0, args: null, options: null };
  export default options => {
    state.options = options;
    const files = new Map();
    return {
      FS: { mkdir() {}, chdir() {}, readdir() { return [...files.keys()]; }, readFile(p) { return files.get(p.slice(5)); }, writeFile(p, b) { files.set(p.slice(5), b); } },
      SWGUSERFS: { async attach() {} },
      PThread: { terminateAllThreads() { state.ended++; } },
      callMain(args) { state.args = args; }
    };
  };`;
registerHooks({ resolve(specifier, context, next) {
  return specifier === '/native/' + entry ? { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) } : next(specifier, context);
} });
const { state } = await import('/native/' + entry);

function element(id) {
  const on = new Map(), classes = new Set();
  return { id, textContent: '', hidden: false, disabled: false, children: [], attributes: {}, style: {},
    classList: { toggle(n, f) { f ? classes.add(n) : classes.delete(n); }, contains: n => classes.has(n) },
    setAttribute(k, v) { this.attributes[k] = v; }, focus() { element.focused = id; }, append(...c) { this.children.push(...c); },
    addEventListener(t, f) { on.set(t, [...on.get(t) ?? [], f]); }, removeEventListener(t, f) { on.set(t, (on.get(t) ?? []).filter(x => x !== f)); },
    fire(t, detail) { for (const f of on.get(t) ?? []) f(detail ? new CustomEvent(t, { detail }) : new Event(t)); }, heard: t => (on.get(t) ?? []).length };
}
async function start(t, { edition = 'historical', hash = '', store = new Map(), signIn = null } = {}) {
  state.ended = 0; state.args = null; state.options = null;
  const names = ['crossOriginIsolated', 'sessionStorage', 'location', 'history', '__swgBootTelemetry', '__swgScreenSnapshot', 'swgEdition'];
  const saved = names.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  t.after(() => { for (const [k, d] of saved) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]; });
  const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const went = [], posts = [], addresses = [];
  put('crossOriginIsolated', true);
  put('sessionStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); } });
  put('location', { pathname: '/native/', search: '?x=1', hash, href: 'http://localhost/native/', reload() { went.push('reload'); }, assign(u) { went.push(u); } });
  put('history', { replaceState(a, b, u) { addresses.push(u); } });
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/api/native-sign-in') {
      const body = JSON.parse(init.body); posts.push(body);
      if (body.take) return Response.json(signIn ?? {});
      return Response.json({ ok: true });
    }
    if (url === '/native/config.json') return Response.json({ ready: true, edition, entry, present: 'canvas', profileNamespace: 'swg-v1-' + (edition) + '-123456789abc',
      cfgs: edition === 'source' ? ['client.cfg', 'custom.cfg'] : ['client.cfg'], args: ['--'], bootId: '1'.repeat(32) });
    return new Response('[Client]');
  });
  const els = { status: element('status'), canvas: element('canvas'), draw: element('draw'), stage: element('stage') };
  const buttons = [];
  const doc = { title: '', getElementById: id => els[id] ?? null, createElement(tag) { const e = element(tag); buttons.push(e); return e; }, addEventListener() {}, removeEventListener() {} };
  await boot(doc);
  return { els, buttons, went, posts, addresses, store };
}
const settle = () => new Promise(r => setTimeout(r, 20));

test('a lost card: message, one button, the client is ended once, no restart by itself', async t => {
  const g = await start(t);
  assert.ok(state.args, 'the client runs');
  g.els.canvas.fire('webglcontextlost');
  assert.equal(state.ended, 1, 'the threads and with them the connection end');
  assert.match(g.els.status.textContent, /lost the graphics card/);
  assert.match(g.els.status.textContent, /connection to the server was closed\. As after any lost connection, your character may stay in the world for a few minutes\./);
  assert.doesNotMatch(g.els.status.textContent, /stay behind|logged out/, 'the server decides that, not the page');
  assert.match(g.els.status.textContent, /you sign in again and choose your character/);
  assert.equal(g.els.status.hidden, false);
  assert.equal(g.els.status.attributes.role, 'alert');
  assert.equal(g.buttons.length, 1);
  assert.equal(g.buttons[0].textContent, 'Restart the game');
  const text = g.els.status.textContent;
  // whatever comes after it changes nothing
  g.els.canvas.fire('webglcontextlost'); g.els.draw.fire('webglcontextlost'); g.els.canvas.fire('webglcontextrestored');
  state.options.onAbort('late'); state.options.onExit(1);
  await settle();
  assert.equal(state.ended, 1); assert.equal(g.buttons.length, 1); assert.equal(g.els.status.textContent, text);
  assert.deepEqual(g.went, [], 'the player decides');
  g.buttons[0].fire('click'); g.buttons[0].fire('click');
  await settle();
  assert.deepEqual(g.went, ['reload']);
  assert.deepEqual(g.posts, []);
});

test('the name and password of the start page are not kept for the restart', async t => {
  const secret = 'pw-' + Math.random().toString(36).slice(2);
  const logs = []; for (const k of ['log', 'info', 'error']) t.mock.method(console, k, (...a) => logs.push(a.join(' ')));
  const g = await start(t, { hash: '#sign-in', signIn: { username: 'Pilot', password: secret } });
  assert.deepEqual(g.posts, [{ take: true }]);
  g.addresses.length = 0;
  g.els.canvas.fire('webglcontextlost');
  assert.match(g.els.status.textContent, /you sign in again/);
  g.buttons[0].fire('click');
  await settle();
  assert.deepEqual(g.posts, [{ take: true }], 'nothing is handed to the gateway again');
  assert.deepEqual(g.addresses, [], 'nor put into the address');
  assert.deepEqual(g.went, ['reload']);
  for (const [where, what] of [['storage', JSON.stringify([...g.store])], ['message', g.els.status.textContent], ['log', logs.join('\n')]])
    assert.ok(!what.includes(secret) && !what.includes('Pilot'), where);
});

for (const edition of ['source', 'historical'])
  test('a second loss within minutes: advice, no restart (' + edition + ')', async t => {
    const store = new Map();
    const first = await start(t, { edition, store });
    first.els.canvas.fire('webglcontextlost');
    assert.equal(first.buttons[0].textContent, 'Restart the game');
    const g = await start(t, { edition, store });
    g.els.canvas.fire('webglcontextlost');
    assert.equal(state.ended, 1);
    assert.match(g.els.status.textContent, /again within a few minutes/);
    assert.match(g.els.status.textContent, /then play in a smaller window\.(?!.*Classic)/);
    assert.deepEqual(g.buttons.map(b => b.textContent), ['Go to the start page']);
    assert.doesNotMatch(g.els.status.textContent, /Classic on the start page/);
    g.buttons[0].fire('click'); await settle();
    assert.deepEqual(g.went, ['/']); assert.deepEqual(g.posts, []);
  });

test('a loss an hour later counts as the first; a browser without storage still gets the message', async t => {
  const g = await start(t, { store: new Map([['swgCardLost', String(Date.now() - 3600e3)]]) });
  g.els.canvas.fire('webglcontextlost');
  assert.equal(g.buttons[0].textContent, 'Restart the game');
  const h = await start(t);
  Object.defineProperty(globalThis, 'sessionStorage', { get() { throw Error('blocked'); }, configurable: true });
  h.els.canvas.fire('webglcontextlost');
  assert.equal(h.buttons[0].textContent, 'Restart the game');
});

test('after the client has ended by itself a lost card says nothing', async t => {
  const g = await start(t);
  state.options.onExit(0);
  const text = g.els.status.textContent, offered = g.buttons.length;   // the ways on after an exit
  g.els.canvas.fire('webglcontextlost');
  assert.equal(g.els.status.textContent, text); assert.equal(g.buttons.length, offered);
});

test('the client waits for the card: a message, and it goes when the card is back', async t => {
  const g = await start(t), { status, canvas } = g.els;
  const before = [status.hidden, status.textContent];
  canvas.fire('webglcontextlost', { wait: true });
  assert.match(status.textContent, /waits for it/);
  assert.equal(status.hidden, false);
  assert.equal(state.ended, 0, 'the game keeps running');
  assert.equal(g.buttons.length, 0);
  canvas.fire('webglcontextrestored');
  assert.deepEqual([status.hidden, status.textContent], before);
  // Another message that came meanwhile stays.
  canvas.fire('webglcontextlost', { wait: true });
  status.textContent = 'something else';
  canvas.fire('webglcontextrestored');
  assert.equal(status.textContent, 'something else');
  // lost again soon after: the client says so and the page ends the game with the advice
  canvas.fire('webglcontextlost', { again: true });
  assert.equal(state.ended, 1);
  assert.match(status.textContent, /again within a few minutes/);
  assert.equal(g.buttons[0].textContent, 'Go to the start page');
});

test('the client gives up waiting, or cannot say so any more: the game is ended with the restart button', async t => {
  const g = await start(t), { status, canvas } = g.els;
  canvas.fire('webglcontextlost', { wait: true });
  canvas.fire('webglcontextlost', { wait: false });
  assert.equal(state.ended, 1);
  assert.match(status.textContent, /the game had to stop/);
  assert.equal(g.buttons[0].textContent, 'Restart the game');
  canvas.fire('webglcontextrestored');
  assert.match(status.textContent, /the game had to stop/, 'too late');
  const h = await start(t, { store: new Map() });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  h.els.canvas.fire('webglcontextlost', { wait: true });
  t.mock.timers.tick(59000); assert.equal(state.ended, 0);
  t.mock.timers.tick(2000); assert.equal(state.ended, 1);
  assert.equal(h.buttons[0].textContent, 'Restart the game');
});

for (const [name, graphics, off] of [
  ['the browser gives no graphics any more', () => null, true],
  ['the browser still has graphics', () => ({}), false],
  ['the browser cannot be asked', () => { throw Error('unknown'); }, false]])
  test('the client ends by itself with 0: ' + name, async t => {
    const g = await start(t), had = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    t.after(() => { had ? Object.defineProperty(globalThis, 'OffscreenCanvas', had) : delete globalThis.OffscreenCanvas; });
    globalThis.OffscreenCanvas = class { getContext(kind) { return graphics(kind); } };
    state.options.onExit(0);
    const text = g.els.status.textContent, buttons = g.els.status.children.map(b => b.textContent).filter(Boolean);
    if (off) {
      assert.match(text, /^The browser has switched off its graphics/);
      assert.match(text, /Close the browser completely, with all its windows, and start it again\./);
      assert.doesNotMatch(text, /exited/);
      assert.equal(g.els.status.attributes.role, 'alert');
      assert.deepEqual(buttons, ['Start page'], 'loading the page again would not help');
    } else {
      assert.match(text, /^The native client exited \(0\)\./);
      assert.ok(buttons.includes('Reload the page'));
    }
    assert.deepEqual(g.went, [], 'the player decides');
  });
