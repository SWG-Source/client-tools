import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { destination } from '../lib/destination.js';
import { createNativeApp, parsePins, readConfinedFile } from '../lib/native-app.js';
import { coverageCLI } from '../lib/native-coverage.js';
import { controller } from '../tools/native-browser.mjs';
import { smallGame } from './fixtures/small-game.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PINS_TOOL = join(REPO_ROOT, 'tools/generate-native-pins.mjs');

function makeTempDir(t, prefix = 'f5-459-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFifo(path) {
  execFileSync('mkfifo', [path]);
}

function rawHttp(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { Host: `127.0.0.1:${port}`, ...headers },
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('destination() rejects arrays, non-objects, and prototype-inherited host/port', () => {
  const defaults = { host: '127.0.0.1', port: 44453, gamePort: 44463 };
  assert.equal(destination(defaults, undefined), defaults);
  assert.equal(destination(defaults, { host: '127.0.0.1', port: 44453 }), defaults);
  assert.deepEqual(destination(defaults, { host: '192.0.2.10', port: 44453 }), {
    host: '192.0.2.10',
    port: 44453,
  });

  const arrTarget = [];
  arrTarget.host = '127.0.0.1';
  arrTarget.port = 44453;

  const inheritedAll = Object.create({ host: '192.0.2.10', port: 44453 });
  const inheritedPort = Object.create({ port: 44453 });
  inheritedPort.host = '192.0.2.10';
  const inheritedHost = Object.create({ host: '192.0.2.10' });
  inheritedHost.port = 44453;

  const fnTarget = () => {};
  fnTarget.host = '192.0.2.10';
  fnTarget.port = 44453;

  for (const bad of [
    null,
    '127.0.0.1:44453',
    12345,
    true,
    arrTarget,
    inheritedAll,
    inheritedPort,
    inheritedHost,
    fnTarget,
    { host: '192.0.2.10', port: 44453, extra: 1 },
    JSON.parse('{"host":"192.0.2.10","port":44453,"__proto__":{"polluted":true}}'),
  ]) {
    assert.throws(() => destination(defaults, bad), { code: 'invalidServer' });
  }
  assert.equal(({}).polluted, undefined);
});

test('server.js rejects invalid UTF-8 JSON bodies and uses byteLength for /api/visual', async t => {
  const viewBacking = new Uint8Array([99, 98, 97, 65, 66, 67, 68, 90]);
  const view = new Uint8Array(viewBacking.buffer, 3, 4); // "ABCD"
  const game = {
    status: async () => ({ ready: false }),
    requireAssets: async () => ({ edition: 'historical' }),
    assets: {
      resource: async key =>
        key === 'view' ? { type: 'application/octet-stream', bytes: view } : null,
    },
  };
  const server = gateway({ host: '', port: '' }, game);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (server.listening) await once(server, 'close');
  });
  const port = server.address().port;
  const baseHeaders = {
    Origin: `http://127.0.0.1:${port}`,
    'Content-Type': 'application/json',
  };

  const invalidUtf8 = Buffer.from('{"action":"\xff"}', 'latin1');
  const badRes = await rawHttp(port, '/api/game-files', {
    method: 'POST',
    headers: { ...baseHeaders, 'Content-Length': String(invalidUtf8.length) },
    body: invalidUtf8,
  });
  assert.equal(badRes.status, 400);
  assert.deepEqual(JSON.parse(badRes.body.toString('utf8')), { error: 'invalid' });

  const visualRes = await rawHttp(port, '/api/visual', {
    method: 'POST',
    headers: baseHeaders,
    body: JSON.stringify({ key: 'view' }),
  });
  assert.equal(visualRes.status, 200);
  assert.equal(visualRes.headers['content-length'], '4');
  assert.deepEqual(visualRes.body, Buffer.from('ABCD'));
});

test('lib/native-app.js parsePins rejects arrays, loadPins rejects invalid UTF-8, nativeRoute handles missing url, and app stream rejects FIFO without hanging', async t => {
  const root = makeTempDir(t, 'f5-459-native-');
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  const validRow = {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: 0,
    bytes: 64,
    head: 64,
    sha256: 'a'.repeat(64),
  };
  assert.equal(parsePins(JSON.stringify([validRow])).length, 1);

  assert.throws(() => parsePins('[[]]'), /invalid archive pin/);

  // Invalid UTF-8 in indices.json fails cleanly.
  const badUtf8App = join(root, 'bad-utf8-app');
  mkdirSync(badUtf8App);
  writeFileSync(join(badUtf8App, 'SwgClient.mjs'), 'export default 1;\n');
  writeFileSync(join(badUtf8App, 'indices.json'), Buffer.from([0x5b, 0xff, 0x5d]));
  assert.throws(
    () => createNativeApp({ appDir: badUtf8App, game: { status: async () => ({ ready: false }) } }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
  );

  // Regular file, zero-byte file, symlink, and FIFO under appDir.
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export const ok = true;\n');
  writeFileSync(join(appDir, 'empty.js'), '');
  writeFileSync(join(appDir, 'real.js'), 'export const r = 1;\n');
  writeFileSync(join(appDir, 'outside.txt'), 'secret');
  const linkTarget = join(root, 'secret.js');
  writeFileSync(linkTarget, 'secret');
  symlinkSync(linkTarget, join(appDir, 'link.js'));
  const fifoPath = join(appDir, 'fifo.js');
  makeFifo(fifoPath);

  const game = {
    status: async () => ({ ready: true, folder: gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
  };
  const route = createNativeApp({ appDir, game });

  // Missing req.url returns false without throwing.
  assert.equal(await route({ url: undefined }, {}), false);

  // readConfinedFile rejects FIFO and symlink without hanging.
  await assert.rejects(() => readConfinedFile(appDir, 'fifo.js'), /not a regular file/);
  await assert.rejects(() => readConfinedFile(appDir, 'link.js'), /not a regular file/);

  const server = gateway({ host: '', port: '' }, game, { native: { appDir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (server.listening) await once(server, 'close');
  });
  const port = server.address().port;

  const emptyRes = await rawHttp(port, '/native/empty.js');
  assert.equal(emptyRes.status, 200);
  assert.equal(emptyRes.headers['content-length'], '0');
  assert.equal(emptyRes.body.length, 0);

  const realRes = await rawHttp(port, '/native/real.js');
  assert.equal(realRes.status, 200);
  assert.equal(realRes.body.toString('utf8'), 'export const r = 1;\n');

  assert.equal((await rawHttp(port, '/native/link.js')).status, 404);
  assert.equal((await rawHttp(port, '/native/fifo.js')).status, 404);
});

test('lib/native-coverage.js coverageCLI rejects symlinks, invalid UTF-8, and FIFOs without hanging', t => {
  const root = makeTempDir(t, 'f5-459-cov-');
  const realWatch = join(root, 'watch.json');
  writeFileSync(realWatch, JSON.stringify(['appearance/test.msh']));

  const linkWatch = join(root, 'link.json');
  symlinkSync(realWatch, linkWatch);
  assert.throws(
    () => coverageCLI(linkWatch),
    /--native-coverage requires a local JSON watch list/,
  );

  const badUtf8Watch = join(root, 'bad-utf8.json');
  writeFileSync(badUtf8Watch, Buffer.from([0x5b, 0xff, 0x5d]));
  assert.throws(
    () => coverageCLI(badUtf8Watch),
    /--native-coverage requires a local JSON watch list/,
  );

  const fifoWatch = join(root, 'fifo.json');
  makeFifo(fifoWatch);
  assert.throws(
    () => coverageCLI(fifoWatch),
    /--native-coverage requires a local JSON watch list/,
  );
});

test('tools/native-browser.mjs controller handles malformed JSON, null/array frames, and oversized buffers safely', async () => {
  function makeMockChild() {
    const child = new EventEmitter();
    child.exitCode = null;
    const inPipe = new PassThrough();
    const outPipe = new PassThrough();
    child.stdio = [null, null, null, inPipe, outPipe];
    return { child, inPipe, outPipe };
  }

  // 1. Invalid JSON rejects pending request cleanly.
  {
    const { child, outPipe } = makeMockChild();
    const send = controller(child);
    const p = send('Browser.getVersion');
    outPipe.write('{not-json\0');
    await assert.rejects(p, /Browser\.getVersion:/);
  }

  // 2. Null / array JSON frame rejects pending request cleanly.
  for (const frame of ['null\0', '[]\0', '42\0']) {
    const { child, outPipe } = makeMockChild();
    const send = controller(child);
    const p = send('Browser.getVersion');
    outPipe.write(frame);
    await assert.rejects(p, /Malformed Chromium control message/);
  }

  // 3. Unbounded buffer without NUL delimiter is rejected.
  {
    const { child, outPipe } = makeMockChild();
    const send = controller(child);
    const p = send('Browser.getVersion');
    outPipe.write('a'.repeat(16 * 1024 * 1024 + 1));
    await assert.rejects(p, /exceeded limit/);
  }

  // 4. Valid reply resolves cleanly.
  {
    const { child, inPipe, outPipe } = makeMockChild();
    const send = controller(child);
    const sent = new Promise(resolve => inPipe.once('data', d => resolve(JSON.parse(d.toString('utf8').slice(0, -1)))));
    const p = send('Browser.getVersion');
    const req = await sent;
    outPipe.write(JSON.stringify({ id: req.id, result: { product: 'Headless' } }) + '\0');
    assert.deepEqual(await p, { product: 'Headless' });
  }
});

test('tools/generate-native-pins.mjs rejects non-regular FIFO inputs cleanly', t => {
  const root = makeTempDir(t, 'f5-459-pins-');
  const game = smallGame(join(root, 'game'), { 'swgsource_3.0.tre': null });
  makeFifo(join(game, 'swgsource_3.0.tre'));
  const res = spawnSync(
    process.execPath,
    [PINS_TOOL, '--stock-dir', game, '--out-indices', join(root, 'indices.json')],
    { encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Not a regular file: swgsource_3\.0\.tre/);
});

test('Classic documentation matches the browser boot module and gateway routes', () => {
  const arch = readFileSync(join(REPO_ROOT, 'docs/ARCHITECTURE-64BIT.md'), 'utf8');
  const api = readFileSync(join(REPO_ROOT, 'docs/NATIVE-HTTP-API.md'), 'utf8');
  const boot = 'public/native/boot.mjs';
  const route = '/native/native-boot.mjs';
  const row = arch.split('\n').find(line => line.includes(boot) && line.includes(route));
  assert.ok(row, 'expected the boot module and its route in the architecture table');
  const size = row.match(/\|\s*([\d,]+)\s*B\s*\|/);
  assert.ok(size, 'expected a documented byte count for the boot module');
  assert.equal(size[1], readFileSync(join(REPO_ROOT, boot)).byteLength.toLocaleString('en-US'));
  assert.ok(api.split('\n').some(line => line.includes(route) && line.includes(boot) && line.includes('text/javascript')));

  for (const endpoint of ['config.json', 'cfg/<name>', 'archive/manifest', 'archive/<id>']) {
    assert.ok(arch.includes('/native/' + endpoint), endpoint);
    assert.ok(api.includes('GET /native/' + endpoint), endpoint);
  }
  const benchDoc = readFileSync(join(REPO_ROOT, 'docs/TESTING-AND-BENCH.md'), 'utf8');
  const { scripts } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.ok(benchDoc.includes(scripts.test), 'documented test command should match npm test');
});
