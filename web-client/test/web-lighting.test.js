// Exercise both real startup scripts with an in-memory page and a stub native module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';

const key = 'swgWebLighting';
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const lighting = html.match(/<details id="lighting" hidden>(.*?)<\/details>/s)?.[1] ?? '';
const labels = [...lighting.matchAll(/<label><input type="checkbox" value="(\d+)">([^<]+)<\/label>/g)];

test('lighting starts closed and hidden with five labelled, unchecked controls outside the sign-in payload', () => {
  assert.match(lighting, /<summary>.*?>Lighting<.*?<\/summary>/s);
  assert.doesNotMatch(lighting, /\b(?:checked|name)=?/);
  assert.deepEqual(labels.map(([, bit, label]) => [Number(bit), label]), [
    [1, 'Cascaded shadows'], [2, 'Ambient occlusion'], [4, 'Indoor reflections'],
    [8, 'Atmospheric haze'], [16, 'Water highlights'],
  ]);
});

function globals(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}

const script = code => 'data:text/javascript,' + encodeURIComponent(code);
function modules(t, replacements) {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    const url = replacements[specifier];
    return url ? { shortCircuit: true, url } : next(specifier, context);
  } });
  t.after(() => hooks.deregister());
}

let page = 0;
async function launcher(t, preset, saved = null, cachedPage = false) {
  const boxes = labels.map(([, value]) => ({ value, checked: false }));
  const nodes = new Map(), events = {}, requests = [], writes = [];
  function get(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', hidden: true, textContent: '', classList: { toggle() {}, remove() {} },
      focus() {}, setCustomValidity() {}, setAttribute() {}, querySelector() { return {}; },
    });
    return nodes.get(id);
  }
  const effects = get('lighting-effects');
  effects.querySelectorAll = () => boxes;
  const storage = {
    getItem: name => name === key ? saved : null,
    setItem(name, value) { writes.push([name, value]); saved = value; },
  };
  const window = {
    get localStorage() {
      if (saved === undefined || saved === 'blocked') throw Error('blocked');
      return storage;
    },
    addEventListener(name, fn) { events[name] = fn; },
  };
  globals(t, { window, document: {
    getElementById: id => cachedPage && id.startsWith('lighting') ? null : get(id),
  } });
  modules(t, { './world.js': script('export function enterWorld() {}'), './splash.js': script('export function signInArt() {}') });
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    if (url === '/api/target') return Response.json({ host: '', port: '', ...preset });
    if (url === '/api/select-server') return Response.json({ selected: null });
    if (url === '/api/game-files') return Response.json({ ready: true });
    throw Error('Unexpected launcher request');
  });
  await import('../public/client.js?lighting=' + ++page);
  assert.equal(get('submit').disabled, false);
  return { boxes, effects, get, storage, events, requests, writes };
}

test('a cached page without lighting controls can still sign in', async t => {
  const { get, writes } = await launcher(t, { native: '/native/' }, '1', true);
  const targets = [];
  window.location = { assign(url) {
    targets.push(url);
    throw Error('Navigation cancelled');
  } };
  await get('credentials').onsubmit({ preventDefault() {} });
  assert.deepEqual(targets, ['/native/']);
  assert.equal(get('submit').disabled, false);
  assert.equal(get('account').readOnly, false);
  assert.deepEqual(writes, []);
});

test('the JavaScript-only launcher leaves lighting hidden and does not attach a change handler', async t => {
  const { get, effects, writes } = await launcher(t, {}, '31');
  assert.equal(get('lighting').hidden, true);
  assert.equal(effects.onchange, undefined);
  assert.deepEqual(writes, []);
});

test('only opted-in bits persist, including explicit all-off, without credentials or extra requests', async t => {
  const { boxes, effects, get, requests, writes } = await launcher(t, { native: '/native/' });
  assert.equal(get('lighting').hidden, false);
  assert.ok(boxes.every(box => !box.checked));
  assert.deepEqual(writes, []);
  get('account').value = 'Pilot';
  get('password').value = 'fixture-password';
  for (let mask = 31; mask >= 0; mask--) {
    boxes.forEach((box, i) => { box.checked = Boolean(mask & (1 << i)); });
    effects.onchange();
    assert.deepEqual(writes.at(-1), [key, String(mask)]);
    assert.equal(get('lighting-count').textContent, mask ? boxes.filter(b => b.checked).length + ' of 5' : 'Off');
  }
  assert.equal(writes.length, 32);
  assert.deepEqual(requests, ['/api/target', '/api/select-server', '/api/game-files']);
});

test('MULTI restores lighting across tabs and back navigation, rolling back failed writes', async t => {
  const { get, boxes, effects, events, storage } = await launcher(t, { native: '/native/multi.html', sharedGpu: true }, '21');
  assert.equal(get('lighting').hidden, false);
  const checked = () => boxes.filter(box => box.checked).map(box => box.value);
  assert.deepEqual(checked(), ['1', '4', '16']);
  storage.setItem(key, '32');
  events.storage({ key });
  assert.deepEqual(checked(), []);
  storage.setItem(key, '10');
  events.pageshow({ persisted: true });
  assert.deepEqual(checked(), ['2', '8']);
  storage.setItem = () => { throw Error('full'); };
  boxes[0].checked = true;
  effects.onchange();
  assert.deepEqual(checked(), ['2', '8']);
  assert.match(get('lighting-note').textContent, /couldn’t save/);
  assert.equal(get('submit').disabled, false);
});

test('blocked storage disables only the optional effects', async t => {
  const { effects, boxes } = await launcher(t, { native: '/native/' }, 'blocked');
  assert.equal(effects.disabled, true);
  assert.ok(boxes.every(box => !box.checked));
});

for (const sharedGpu of [false, true]) {
  test('native boot applies one valid mask before main in ' + (sharedGpu ? 'a MULTI frame' : 'direct launch'), async t => {
    const entry = 'lighting-stub.mjs';
    const url = script('export const stub = {}; export default options => ({ ...options, ...stub });');
    modules(t, { ['/native/' + entry]: url });
    const { stub } = await import(url);
    const location = new URL('http://127.0.0.1:8787/native/' + (sharedGpu ? '?sharedGpu=1' : ''));
    const host = { location: new URL('/native/multi.html', location), SWGClassicHost: { acquire() {} } };
    const nodes = { canvas: { focus() {} }, draw: { getContext() {} }, status: { classList: { toggle() {} } } };
    const doc = { getElementById: id => nodes[id] };
    let saved, calls;
    globals(t, {
      location, top: host, parent: host, crossOriginIsolated: true, SWG_TEST_BOOT_WITHOUT_ARCHIVES: true,
      __swgBootTelemetry: undefined, __swgScreenSnapshot: undefined, __swgLightingSnapshot: undefined,
      localStorage: { getItem(name) { return name === key ? saved : null; } },
    });
    t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'info', () => {});
    t.mock.method(globalThis, 'fetch', async path => {
      assert.equal(path, '/native/config.json');
      return Response.json({ entry, sharedGpu, ready: true, edition: 'source', present: 'draw', bootId: 'b'.repeat(32),
        profileNamespace: 'swg-v1-source-123456789abc', cfgs: [], args: ['--'] });
    });
    Object.assign(stub, {
      FS: { mkdir() {}, chdir() {}, writeFile() { assert.fail('unexpected file write'); } },
      _swg_shared_gpu_abi: sharedGpu ? () => 1 : undefined,
      _swg_web_lighting(mask) { calls.push(mask); },
      _swg_web_lighting_seen() { return 5; },
      callMain(args) { calls.push(args); },
    });
    async function run(raw, expected) {
      saved = raw;
      calls = [];
      await boot(doc);
      assert.deepEqual(calls, [...expected, ['--']], String(raw));
    }
    for (let mask = 0; mask <= 31; mask++) await run(String(mask), [mask]);
    for (const raw of [null, '', ' 3', '01', '-1', '1.5', '1e1', '0x10', '32', '255', 'NaN']) await run(raw, []);
    await run('21', [21]);
    assert.deepEqual(globalThis.__swgLightingSnapshot(), {
      requested: ['shadows', 'reflections', 'water'], seen: ['shadows', 'reflections'],
    });
    delete stub._swg_web_lighting;
    delete stub._swg_web_lighting_seen;
    await run('31', []);
    assert.equal(globalThis.__swgLightingSnapshot(), null);
    stub._swg_web_lighting = mask => calls.push(mask);
    Object.defineProperty(globalThis, 'localStorage', { get() { throw Error('blocked'); }, configurable: true });
    await run(null, []);
  });
}
