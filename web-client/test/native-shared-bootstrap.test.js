// Real Classic gateway and JS bootstrap, generated cfgs and a fresh stub
// module per start. No sockets, WASM, browser, game data, GL or disk profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeApp } from '../lib/native-app.js';
import { boot } from '../public/native/boot.mjs';

const local = '127.0.0.1:8787';
const entry = 'stub-shared.mjs';
const client = '.include "login.cfg"\n[Station]\nsessionId="fixture-identity"\nstationId=999\n' +
  '[ClientGame]\nloginClientID="fixture-user" & loginServerPort0=44453\n' +
  'loginClientPassword="fixture&password;#body" & skipIntro=1\n' +
  'autoConnectToLoginServer=true & autoConnectToCentralServer=true\n';
const login = '[Station]\nsession\u0000ID=fixture-other\n[ClientGame]\nloginServerAddress0=127.0.0.1\n';
const sensitive = /fixture|loginClient|sessionId|stationId|autoConnect|password/i;

function gateway(t, sharedGpu, selectedServer) {
  const root = mkdtempSync(join(tmpdir(), 'classic-gpu-unit-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const folder = join(root, 'game');
  mkdirSync(folder);
  writeFileSync(join(root, entry), 'export default async opts => globalThis.__sharedStub(opts);\n');
  writeFileSync(join(folder, 'client.cfg'), client);
  writeFileSync(join(folder, 'login.cfg'), login);
  const game = { status:async () => ({ ready:true, folder, edition:'source' }) };
  const route = createNativeApp({ appDir:root, game, entry, present:'draw', followGame:true, sharedGpu, selectedServer });
  t.after(() => route.close());
  async function get(url, headers = {}) {
    const req = {
      method:'GET', url, rawHeaders:[], complete:true,
      headers:{ host:local, 'sec-fetch-site':'same-origin', ...Object.fromEntries(new Headers(headers)) },
      socket:{ localPort:8787, remoteAddress:'127.0.0.1', localAddress:'127.0.0.1' },
    };
    let init, result;
    const res = {
      writeHead(status, headers) { init = { status, headers }; },
      end(data) { result = new Response(data, init); },
    };
    assert.equal(await route(req,res), true);
    assert.ok(result);
    return result;
  }
  return { folder, get, route, stub:readFileSync(join(root,entry),'utf8') };
}

test('manual sign-in strips both Source cfgs only in shared mode and survives a server change', async t => {
  let selection;
  for (const shared of [false, true]) {
    const {get, route, folder} = gateway(t, shared, () => selection);
    const cfg = await (await get('/native/config.json')).json();
    assert.equal(Boolean(cfg.sharedGpu), shared);
    assert.equal(cfg.edition, 'source');
    assert.ok(cfg.cfgs.includes('login.cfg'));
    const headers = { 'X-SWG-Boot':cfg.bootId };
    const read = async (path,h) => {
      const r = await get('/native/cfg/' + path,h);
      assert.equal(r.status, 200);
      return r.text();
    };
    const one = await read('client.cfg',headers);
    const two = await read('login.cfg',headers);
    if (shared) {
      assert.doesNotMatch(one + two, sensitive);
      assert.match(one, /loginServerPort0=44453/);
      assert.match(one, /skipIntro=1/);
      selection = { host:'127.0.0.1', ip:'127.0.0.1', port:44455 };
      route.invalidateSelection();
      const changed = await (await get('/native/config.json')).json();
      assert.notEqual(changed.bootId, cfg.bootId);
      assert.equal((await get('/native/cfg/login.cfg',headers)).status, 409);
      const updated = await read('login.cfg',{'X-SWG-Boot':changed.bootId});
      assert.match(updated, /loginServerPort0=44455/);
      assert.doesNotMatch(updated, sensitive);
    } else {
      assert.match(one, /fixture-user/);
      assert.match(two, /fixture-other/);
    }
    assert.equal(readFileSync(join(folder,'client.cfg'),'utf8'), client);
    assert.equal(readFileSync(join(folder,'login.cfg'),'utf8'), login);
  }
});

test('shared bootstrap binds the current gateway and frame, never an account or stale GL session', async t => {
  const { get, stub } = gateway(t,true);
  const keys = ['top','parent','location','document','frameElement','crossOriginIsolated',
    'SWG_TEST_BOOT_WITHOUT_ARCHIVES','addEventListener','removeEventListener','__sharedStub',
    '__swgBootTelemetry','__swgScreenSnapshot'];
  const previous = keys.map(k => [k,Object.getOwnPropertyDescriptor(globalThis,k)]);
  t.after(() => {
    for (const [k,d] of previous) {
      if (d) Object.defineProperty(globalThis,k,d);
      else delete globalThis[k];
    }
  });
  const location = new URL('http://' + local + '/native/?sharedGpu=1');
  const host = { location:new URL('/native/multi.html',location), document:{} };
  const gl = {}, attrs = { depth:true }, ctx2d = {}, planets = [];
  function original(kind) { assert.equal(this,draw); assert.equal(kind,'2d'); return ctx2d; }
  const draw = Object.create({ getContext:original });
  const elements = { canvas:{focus() {}}, draw, status:{classList:{toggle(){}}} };
  const doc = { getElementById:id=>elements[id] };
  draw.ownerDocument = doc;
  const frame = { isConnected:true, contentWindow:globalThis, contentDocument:doc, ownerDocument:host.document };
  const events = new EventTarget();
  Object.assign(globalThis, {
    location, top:host, parent:host, document:doc, frameElement:frame,
    addEventListener:events.addEventListener.bind(events), removeEventListener:events.removeEventListener.bind(events),
    crossOriginIsolated:true, SWG_TEST_BOOT_WITHOUT_ARCHIVES:true,
  });
  let variant = {}, abi = 1, beforeAcquire, afterAcquire;
  const sessions = [], starts = [], unexpected = [];
  let scriptTag;
  function deny() { unexpected.push('persistent profile'); throw Error('Persistent profile reached'); }
  host.SWGClassicHost = {
    acquire(child, canvas, attributes) {
      assert.equal(child, globalThis);
      assert.equal(canvas, draw);
      assert.equal(attributes, attrs);
      assert.equal(draw.getContext('2d'), ctx2d);
      const session = {
        context:gl, active:true, disposed:0,
        setPlanet(id) { planets.push(id); return true; },
        present() { return this.active; },
        stats() { return { active:this.active }; },
        dispose() { ++this.disposed; this.active = false; },
      };
      sessions.push(session);
      return session;
    },
  };
  t.mock.method(globalThis, 'fetch', async (path,init) => {
    if (path !== '/native/config.json' && !path.startsWith('/native/cfg/')) {
      unexpected.push(path);
      throw Error('Unexpected request');
    }
    const response = await get(path,init.headers);
    assert.equal(response.status, 200);
    if (path !== '/native/config.json') {
      assert.equal(init.credentials, 'omit');
      assert.ok(new Headers(init.headers).has('X-SWG-Boot'));
      return response;
    }
    const cfg = await response.json();
    assert.equal(cfg.sharedGpu, true);
    assert.equal(cfg.udp, 'ws://' + local + '/udp');
    // Disable only the game archive catalogue for the synthetic module.
    if (!new Headers(init.headers).has('X-SWG-Boot')) {
      scriptTag = response.headers.get('X-SWG-Entry-Tag');
      assert.match(scriptTag, /^[\w-]{43}$/);
      return Response.json({ ...cfg, archives:false, ...variant }, { headers:{ 'X-SWG-Entry-Tag':scriptTag } });
    }
    return Response.json({ ...cfg, archives:false, ...variant });
  });
  let imports = 0;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith('/native/' + entry)) return next(specifier,context);
      assert.equal(specifier,'/native/' + entry + '?v=' + scriptTag);
      return { shortCircuit:true, url:'data:text/javascript,' + encodeURIComponent(stub) + '#' + (++imports) };
    },
  });
  t.after(() => hooks.deregister());
  globalThis.__sharedStub = async opts => {
    const bridge = opts.SWG_SHARED_GPU;
    if (bridge) {
      assert.equal(opts.canvas, draw);
      assert.notEqual(draw.getContext, original);
      assert.equal(Object.getPrototypeOf(draw).getContext, original);
      bridge.setPlanet('corellia');
      bridge.setPlanet('rori');
      await beforeAcquire?.();
      const n = sessions.length;
      assert.equal(draw.getContext('webgl2',attrs),gl);
      assert.equal(draw.getContext('webgl2',attrs),gl);
      assert.equal(sessions.length,n+1);
      assert.equal(bridge.context,gl);
      assert.equal(bridge.stats().active,true);
      await afterAcquire?.();
    }
    const files = new Map();
    return {
      ...opts, files, ...(abi !== null && {_swg_shared_gpu_abi:()=>abi}),
      FS:{ mkdir(){}, chdir(){}, mount:deny, syncfs:deny,
        writeFile(path,bytes){ files.set(path,Buffer.from(bytes).toString()); } },
      IDBFS:{}, SWGUSERFS:{attach:deny,flush:deny},
      callMain(args) {
        assert.deepEqual(args,['--']);
        assert.doesNotMatch([...files.values()].join('\n'),sensitive);
        assert.match(files.get('/swg/client.cfg'),/skipIntro=1/);
        assert.match(files.get('/swg/login.cfg'),/loginServerAddress0=127\.0\.0\.1/);
        starts.push(files);
      },
    };
  };
  const reject = async pattern => {
    await assert.rejects(boot(doc), pattern);
    assert.equal(draw.getContext,original);
    assert.equal(Object.hasOwn(draw,'getContext'),false);
    assert.ok(sessions.every(s=>s.disposed === 1));
  };
  location.search = '?sharedGpu=1&slot=2';
  await reject(/shared Classic/);
  location.search = '?sharedGpu=1';
  location.hash = '#sign-in';
  await reject(/shared Classic/);
  location.hash = '';
  host.location.pathname = '/native/';
  await reject(/host is unavailable/);
  host.location.pathname = '/native/multi.html';
  variant = { udp:'ws://127.0.0.1:8788/udp' };
  await reject(/shared Classic/);
  variant = { sharedGpu:false };
  await reject(/shared Classic/);
  location.search = '';
  assert.equal(imports,0);
  await reject(/graphics mode/); // Shared binary refused in an ordinary page.
  location.search = '?sharedGpu=1';
  variant = {};
  frame.isConnected = false;
  await reject(/host is unavailable/);
  frame.isConnected = true;
  beforeAcquire = () => { frame.contentDocument = {}; };
  await reject(/host is unavailable/);
  frame.contentDocument = doc;
  beforeAcquire = () => { draw.ownerDocument = {}; };
  await reject(/active host/);
  draw.ownerDocument = doc;
  const originalHost = host.SWGClassicHost;
  beforeAcquire = () => { host.SWGClassicHost = { ...originalHost }; };
  await reject(/active host/);
  host.SWGClassicHost = originalHost;
  beforeAcquire = null;
  assert.equal(sessions.length,0);
  abi = null;
  await reject(/graphics mode/);
  abi = 2;
  await reject(/graphics mode/);
  abi = 1;
  afterAcquire = () => { throw Error('stub failed after allocation'); };
  await reject(/stub failed after allocation/);
  afterAcquire = () => events.dispatchEvent(new Event('pagehide'));
  assert.equal(await boot(doc),null);
  assert.equal(draw.getContext,original);
  assert.equal(starts.length,0);

  // A sign-in fragment added during the download must not consume an account.
  afterAcquire = () => { location.hash = '#sign-in'; };
  const first = await boot(doc);
  assert.equal(globalThis.__swgBootTelemetry.profileMode,'memory');
  location.hash = '';
  afterAcquire = null;
  first.files.set('/profile/private','first-only');
  assert.equal(first.SWG_SHARED_GPU.setPlanet('talus'),true);
  assert.equal(first.SWG_SHARED_GPU.present(),true);
  first.onExit(0);
  assert.equal(first.SWG_SHARED_GPU.present(),false);
  assert.equal(draw.getContext,original);
  const second = await boot(doc);
  assert.equal(starts.length,2);
  assert.notEqual(first.SWG_SHARED_GPU,second.SWG_SHARED_GPU);
  assert.notEqual(first.files,second.files);
  assert.equal(second.files.has('/profile/private'),false);
  first.SWG_SHARED_GPU.dispose();
  assert.equal(second.SWG_SHARED_GPU.context,gl);
  assert.equal(second.SWG_SHARED_GPU.present(),true);
  assert.deepEqual(planets.slice(-3), ['rori','talus','rori']);
  events.dispatchEvent(new Event('pagehide'));
  assert.equal(second.SWG_SHARED_GPU.context,null);
  assert.equal(draw.getContext,original);
  assert.ok(sessions.every(s=>s.disposed === 1));
  assert.deepEqual(unexpected,[]);
});
