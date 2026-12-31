import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createConnection } from 'node:net';
import { copyFileSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GameFiles } from '../lib/game-files.js';
import { nativeAppArgs } from '../tools/launcher.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { stopPath, watchCompanion, win64Fallback } from '../lib/win64-gateway.mjs';

function addGameFolder(local, id) {
  const folder = join(local, 'SWG Native Win64 ' + id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'client.cfg'), '[SharedFile]\n');
  writeFileSync(join(folder, 'BUILD.txt'), id + 'b'.repeat(55) + '\r\n');
  return folder;
}

function install(t) {
  const root = mkdtempSync(join(tmpdir(), 'SWG & Win64 '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const env = { LOCALAPPDATA: join(root, 'Application Data') };
  const client = addGameFolder(env.LOCALAPPDATA, 'a11ce0001');
  const meta = join(root, 'runtime', 'win64.json');
  const bin = join(root, 'native-app');
  mkdirSync(join(root, 'runtime'));
  mkdirSync(bin);
  writeFileSync(meta, JSON.stringify({ build: 'a11ce0001' }));
  for (const file of ['SwgClient.mjs', 'SwgClient.wasm']) writeFileSync(join(bin, file), 'stub');
  return { root, env, client, meta, bin, start: () => win64Fallback(root, nativeAppArgs(root), env) };
}

test('finds the matching default Win64 data folder and respects an explicit fallback', t => {
  const { root, env, client, start } = install(t);
  assert.equal(start(), client);
  assert.equal('SWG_CLIENT' in env, false);
  env.SWG_CLIENT = join(root, 'custom');
  assert.equal(start(), env.SWG_CLIENT);
  assert.equal(readFileSync(join(client, 'client.cfg'), 'utf8'), '[SharedFile]\n');
});
test('a fresh build finds a unique installation without requiring or creating any runtime files', t => {
  const { root, env, client, start } = install(t);
  const runtime = join(root, 'runtime');
  rmSync(runtime, { recursive: true });
  const incomplete = addGameFolder(env.LOCALAPPDATA, 'a11ce0002');
  rmSync(join(incomplete, 'client.cfg'));
  const unrelated = addGameFolder(env.LOCALAPPDATA, 'a11ce0003');
  writeFileSync(join(unrelated, 'BUILD.txt'), '0'.repeat(64));
  addGameFolder(join(env.LOCALAPPDATA, 'nested'), 'a11ce0004');
  assert.equal(start(), client);
  assert.equal(existsSync(runtime), false);
  mkdirSync(runtime);
  assert.equal(start(), client);
  rmSync(client, { recursive: true });
  assert.equal(start(), undefined);
  env.SWG_CLIENT = join(root, 'custom');
  assert.equal(start(), env.SWG_CLIENT);
});

test('ambiguous installations require a choice and an explicit build pin cannot select a different build', t => {
  const { env, client, meta, start } = install(t);
  const second = addGameFolder(env.LOCALAPPDATA, 'a11ce0002');
  assert.equal(start(), client);
  writeFileSync(meta, JSON.stringify({ build: 'a11ce0003' }));
  assert.equal(start(), undefined);
  rmSync(meta);
  assert.equal(start(), undefined);
  env.SWG_CLIENT = second;
  assert.equal(start(), second);
  delete env.SWG_CLIENT;
  rmSync(client, { recursive: true });
  assert.equal(start(), second);
});

test('a partial search never auto-selects a candidate', t => {
  const { env, meta, start } = install(t);
  rmSync(meta);
  for (let i = 0; i < 32; ++i)
    mkdirSync(join(env.LOCALAPPDATA, 'SWG Native Win64 ' + i.toString(16).padStart(9, '0')));
  assert.equal(start(), undefined);
});

test('defers custom locations and wrong, unreadable or incomplete installs to the picker', t => {
  const { env, client, start } = install(t);
  const build = join(client, 'BUILD.txt');
  for (const bad of ['a11ce0001', 'z'.repeat(64), '0'.repeat(64), 'a11ce0001' + '0'.repeat(3000)]) {
    writeFileSync(build, bad);
    assert.equal(start(), undefined);
  }
  rmSync(build);
  assert.equal(start(), undefined);
  writeFileSync(build, 'a11ce0001' + '0'.repeat(55));
  rmSync(join(client, 'client.cfg'));
  assert.equal(start(), undefined);
  env.LOCALAPPDATA = 'relative';
  assert.equal(start(), undefined);
  delete env.LOCALAPPDATA;
  assert.equal(start(), undefined);
});
test('does not auto-select an install through a directory link', t => {
  const { env, client, root, meta, start } = install(t);
  const elsewhere = join(root, 'another');
  mkdirSync(elsewhere);
  symlinkSync(client, join(elsewhere, 'SWG Native Win64 a11ce0001'), 'junction');
  env.LOCALAPPDATA = elsewhere;
  assert.equal(start(), undefined);
  rmSync(meta);
  assert.equal(start(), undefined);
});
test('a damaged companion never falls back to the lightweight client', t => {
  const { meta, bin, start } = install(t);
  for (const bad of ['{', '{}', 'null', '{"build":123456789}', '{"build":"../folder"}']) {
    writeFileSync(meta, bad);
    assert.throws(start, /Win64 package metadata/);
  }
  rmSync(meta);
  rmSync(join(bin, 'SwgClient.wasm'));
  assert.throws(start, /complete browser build/);
});
test('Win64 delegates to the same Windows launcher as the stop shortcut', () => {
  const cmd = readFileSync('Start Win64 Web Client.cmd', 'utf8');
  assert.match(cmd, /set "SWG_WIN64_GATEWAY=1"\s+"%~dp0Start Web Client\.cmd"\s*$/i);
  assert.doesNotMatch(cmd, /powershell|taskkill|SwgClient_r\.exe/i);
  assert.match(cmd, /set "SWG_NATIVE_SHARED_GPU=0"/);
  const multi = readFileSync('Start Win64 Web Multi.cmd', 'utf8');
  assert.equal(multi, cmd.replace('SWG_NATIVE_SHARED_GPU=0', 'SWG_NATIVE_SHARED_GPU=1'));
});
test('the browser uses the discovered data and keeps the player’s saved custom folder', async t => {
  const { root, client, env, meta, start } = install(t);
  rmSync(meta);
  const custom = join(root, 'Custom Game');
  const file = join(root, 'game-folders.json');
  mkdirSync(custom);
  for (const folder of [client, custom]) {
    writeFileSync(join(folder, 'client.cfg'), '[SharedFile]\nsearchTree_00_1=a.tre\n');
    writeFileSync(join(folder, 'a.tre'), Buffer.concat([Buffer.from('EERT5000'), Buffer.alloc(56)]));
  }
  const game = new GameFiles({ file, client: start(), native: true });
  t.after(() => game.close());
  const initial = await game.status();
  assert.equal(initial.ready, true);
  assert.equal(realpathSync(initial.folder), realpathSync(client));
  assert.equal(initial.archives, 1);
  assert.equal((await game.choose(undefined, custom)).ready, true);
  game.close();
  env.SWG_CLIENT = client;
  const next = new GameFiles({ file, client: start(), native: true });
  t.after(() => next.close());
  const state = await next.status();
  assert.equal(state.ready, true);
  assert.equal(realpathSync(state.folder), realpathSync(custom));
});

test('a companion stops itself only on its own local stop request', { timeout: 12000 }, async t => {
  const a = install(t), b = install(t);
  const alpha = 'a'.repeat(32), beta = 'b'.repeat(32);
  const open = async (root, run) => {
    const service = createServer((req, res) => res.end('{}'));
    watchCompanion(service, root, run, () => service.close());
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    t.after(() => service.close());
    return { service, url: 'http://127.0.0.1:' + service.address().port };
  };
  const first = await open(a.root, alpha);
  const second = await open(b.root, beta);
  const probe = async (url, path) => {
    const response = await fetch(url + path, { signal: AbortSignal.timeout(3000) });
    await response.text();
    return response.headers.get('x-swg-instance');
  };
  assert.equal(await probe(first.url, '/api/target'), alpha);
  assert.equal(await probe(second.url, '/api/target'), beta);
  assert.equal(await probe(first.url, '/stop-' + alpha), null);
  assert.throws(() => stopPath(a.root, '..'), /Invalid launcher/);
  // A prior run's request and the same name in a different directory are unrelated.
  writeFileSync(stopPath(a.root, beta), '');
  writeFileSync(stopPath(b.root, alpha), '');
  const stopped = once(first.service, 'close');
  writeFileSync(stopPath(a.root, alpha), '', { flag: 'wx' });
  await stopped;
  assert.equal(await probe(second.url, '/api/target'), beta);
  assert.equal(first.service.listening, false);
  assert.equal(second.service.listening, true);
});

// Use a private folder and loopback service. No desktop, game files or Windows
// programs are needed. A non-existent SystemRoot prevents browser launches.
function launcher(t, source = false) {
  const { root, env } = install(t);
  if (source) rmSync(join(root, 'runtime'), { recursive: true });
  for (const name of ['tools', 'lib']) mkdirSync(join(root, name));
  for (const name of ['package.json', 'tools/launcher.mjs', 'lib/win64-gateway.mjs'])
    copyFileSync(name, join(root, name));
  const state = join(root, 'runtime', 'launcher.json');
  const windows = 'data:text/javascript,' + encodeURIComponent(
    "Object.defineProperty(process, 'platform', { value: 'win32' })");
  const run = (cmd, port, multi = false) => new Promise(resolve => {
    execFile(process.execPath, ['--import', windows, join('tools', 'launcher.mjs'), cmd], {
      cwd: root, timeout: 23000, windowsHide: true,
      env: { ...process.env, ...env, SystemRoot: join(root, 'no-desktop'),
        SWG_WIN64_GATEWAY: source ? '1' : '', SWG_NATIVE_SHARED_GPU: multi ? '1' : '0',
        SWG_CLIENT: '', SWG_WEB_PORT: String(port) }
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
  return { root, env, state, run };
}

test('a missing loader or Wasm file shows the correct local build command before starting anything', async t => {
  const { root, run } = launcher(t, true);
  rmSync(join(root, 'native-app', 'SwgClient.wasm'));
  const solo = await run('start', 8787);
  assert.equal(solo.code, 1);
  assert.match(solo.stderr, /python web-client\/tools\/build_web\.py\s*$/);
  const multi = await run('start', 8787, true);
  assert.equal(multi.code, 1);
  assert.match(multi.stderr, /python web-client\/tools\/build_web\.py --multi\s*$/);
  assert.equal(existsSync(join(root, 'runtime')), false);
});

async function freePort() {
  const reserve = createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const { port } = reserve.address();
  await new Promise(resolve => reserve.close(resolve));
  return port;
}

function sourceGateway(root) {
  writeFileSync(join(root, 'server.js'), [
    "import { createServer } from 'node:http';",
    "import { writeFileSync } from 'node:fs';",
    "import { watchCompanion } from './lib/win64-gateway.mjs';",
    "writeFileSync('runtime/selected.txt', process.env.SWG_CLIENT);",
    "const server = createServer((_, res) => res.end(JSON.stringify({host:'',port:''})));",
    "watchCompanion(server, process.cwd(), process.env.SWG_WIN64_RUN, () => server.close());",
    "server.listen(Number(process.env.SWG_WEB_PORT), '127.0.0.1');",
    "setTimeout(() => server.close(), 22000).unref();",
  ].join('\n'));
}

test('damaged state gives recovery instructions without starting or displacing a gateway', async t => {
  const { root, state, run } = launcher(t);
  const port = await freePort();
  for (const damaged of ['', '{', '{}', JSON.stringify({ pid: 1, port, instance: 'invalid' })]) {
    writeFileSync(state, damaged);
    for (const command of ['start', 'stop']) {
      const result = await run(command, port);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /Close .*move runtime\/launcher\.json aside/);
      assert.equal(readFileSync(state, 'utf8'), damaged);
    }
  }
  assert.equal(existsSync(join(root, 'runtime', 'launcher-errors.log')), false);
});

test('the first source launch starts and stops its own gateway without a runtime package', { timeout: 30000 }, async t => {
  const { root, env, state, run } = launcher(t, true);
  const port = await freePort();
  sourceGateway(root);
  const start = await run('start', port);
  assert.equal(start.code, 0, start.stderr);
  try {
    assert.match(JSON.parse(readFileSync(state, 'utf8')).instance, /^[0-9a-f]{32}$/);
    assert.equal(readFileSync(join(root, 'runtime', 'selected.txt'), 'utf8'),
      join(env.LOCALAPPDATA, 'SWG Native Win64 a11ce0001'));
    assert.equal(existsSync(join(root, 'runtime', 'win64.json')), false);
  } finally {
    const stop = await run('stop', port);
    assert.equal(stop.code, 0, stop.stderr);
  }
  assert.equal(existsSync(state), false);
});

test('simultaneous starts on different ports leave one complete owner record', { timeout: 30000 }, async t => {
  const { root, state, run } = launcher(t, true);
  sourceGateway(root);
  const ports = await Promise.all([freePort(), freePort()]);
  const starts = await Promise.all(ports.map(port => run('start', port)));
  try {
    assert.deepEqual(starts.map(s => s.code).sort(), [0, 1]);
    const owner = JSON.parse(readFileSync(state, 'utf8'));
    assert.equal(owner.port, ports[starts.findIndex(s => s.code === 0)]);
    assert.match(owner.instance, /^[a-f0-9]{32}$/);
    assert.equal(readdirSync(join(root, 'runtime')).some(f => f.endsWith('.tmp')), false);
  } finally {
    const stop = await run('stop', ports[0]);
    assert.equal(stop.code, 0, stop.stderr);
  }
  assert.equal(existsSync(state), false);
});

async function serviceFor(t, root, state, respond) {
  const instance = 'a'.repeat(32);
  const server = createServer(respond);
  watchCompanion(server, root, instance, () => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const port = server.address().port;
  writeFileSync(state, JSON.stringify({ pid: process.pid, port, instance }));
  return { server, port, instance };
}

test('a port override cannot orphan a running companion and Stop follows the recorded port', async t => {
  const { root, state, run } = launcher(t);
  const { server, port } = await serviceFor(t, root, state, (_, res) => res.end('{"host":"","port":""}'));
  const other = port === 8787 ? 8788 : 8787;
  const start = await run('start', other);
  assert.equal(start.code, 1, start.stderr);
  assert.match(start.stderr, /before changing ports/);
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).port, port);
  assert.ok(server.listening);
  const stop = await run('stop', other);
  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(server.listening, false);
  assert.equal(existsSync(state), false);
});

test('the ordinary shortcut cannot displace a Win64 instance on a different port', async t => {
  const { root, state, run } = launcher(t);
  rmSync(join(root, 'runtime', 'win64.json'));
  const { server, port, instance } = await serviceFor(t, root, state, (_, res) => res.end('{"host":"","port":""}'));
  const attempt = await run('start', await freePort());
  assert.equal(attempt.code, 1, attempt.stderr);
  assert.match(attempt.stderr, /before changing ports/);
  assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')), { pid: process.pid, port, instance });
  assert.ok(server.listening);
});

test('Stop uses the recorded instance when the current port setting is invalid', async t => {
  const { root, state, run } = launcher(t);
  const { server } = await serviceFor(t, root, state, (_, res) => res.end('{"host":"","port":""}'));
  const stop = await run('stop', 'invalid');
  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(server.listening, false);
  assert.equal(existsSync(state), false);
});

test('switching modes reports the mode conflict and preserves the current sessions', async t => {
  const { root, state, run } = launcher(t);
  const { server, port, instance } = await serviceFor(t, root, state, (_, res) => res.end(JSON.stringify({
    host: '', port: '', sharedGpu: true, native: '/native/multi.html',
  })));
  const attempt = await run('start', port);
  assert.equal(attempt.code, 1, attempt.stderr);
  assert.match(attempt.stderr, /different client mode.*Stop Web Client/);
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).instance, instance);
  assert.equal(existsSync(stopPath(root, instance)), false);
  assert.ok(server.listening);
});

test('a reset HTTP response cannot be mistaken for a stopped listener', async t => {
  const { root, state, run } = launcher(t);
  const { server, port, instance } = await serviceFor(t, root, state, (req, res) => res.destroy());
  const stop = await run('stop', port);
  assert.equal(stop.code, 1, stop.stderr);
  assert.match(stop.stderr, /unverified/);
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).instance, instance);
  assert.equal(existsSync(stopPath(root, instance)), false);
  assert.ok(server.listening);
});

test('a competing state file keeps the winner and closes only the unrecorded child', { timeout: 30000 }, async t => {
  const { root, state, run } = launcher(t);
  const port = await freePort();
  writeFileSync(join(root, 'server.js'), [
    "import { createServer } from 'node:http';",
    "import { writeFileSync } from 'node:fs';",
    "const server = createServer((_, res) => {",
    "  res.setHeader('X-SWG-Instance', process.env.SWG_WIN64_RUN);",
    "  res.end(JSON.stringify({host:'',port:''}));",
    "});",
    "server.listen(Number(process.env.SWG_WEB_PORT), '127.0.0.1', () => {",
    "  writeFileSync('runtime/launcher.json', 'winner', {flag:'wx'});",
    "  setTimeout(() => server.close(), 22000).unref();",
    "});"
  ].join('\n'));
  const start = await run('start', port);
  assert.equal(start.code, 1, start.stderr);
  assert.match(start.stderr, /EEXIST|already exists/);
  assert.equal(readFileSync(state, 'utf8'), 'winner');
  assert.equal(readdirSync(join(root, 'runtime')).some(f => f.endsWith('.tmp')), false);
  await new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port, timeout: 4500 });
    socket.once('connect', () => { socket.destroy(); reject(Error('Unrecorded gateway still listening')); });
    socket.once('error', e => e.code === 'ECONNREFUSED' ? resolve() : reject(e));
    socket.once('timeout', () => { socket.destroy(); reject(Error('Could not verify listener closure')); });
  });
});
