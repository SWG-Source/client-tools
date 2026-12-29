import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createNativeApp } from '../lib/native-app.js';
import { importsSharedMemory64, WIDTH_PREFIX } from '../lib/native-width.js';
import { boot, sameLaunch } from '../public/native/boot.mjs';

const header = [0, 97, 115, 109, 1, 0, 0, 0];
const item = (flags = 7, min = 1, max = 8) => [3, ...Buffer.from('env'), 6, ...Buffer.from('memory'), 2, flags, min, max];
const table = (...items) => [2, items.flat().length + 1, items.length, ...items.flat()];
const binary = (...sections) => Uint8Array.from([...header, ...sections.flat()]);
const shared = binary(table(item()));
const memory32 = binary(table(item(3)));

test('only a bounded, unambiguous shared Memory64 import supplies a width hint', () => {
  assert.equal(importsSharedMemory64(shared), true);
  assert.equal(importsSharedMemory64(binary([0, 1, 0], table(item()), [7, 1, 0])), true);
  const entries = [[1, 97, 1, 98, 0, 0], [1, 97, 1, 99, 3, 127, 0], [1, 97, 1, 100, 4, 0, 0]];
  assert.equal(importsSharedMemory64(binary(table(...entries, item()))), true);
  for (const flags of [0, 1, 2, 3, 4, 5, 6, 8, 15, 127])
    assert.equal(importsSharedMemory64(binary(table(item(flags)))), false);
  for (let i = 0; i < shared.length; i++)
    assert.equal(importsSharedMemory64(shared.subarray(0, i)), false);
  const wrong = item();
  wrong[1] = 88;
  for (const bytes of [
    undefined, [], new Uint8Array(), Uint8Array.from([1, ...shared]), memory32,
    binary(table(wrong)), binary(table(item(7, 9, 8))), binary(table(item(), item())),
    binary(table(item()), [5, 3, 1, 0, 1]), binary(table(item()), table(item())),
    binary([0, shared.length, ...shared]), binary([2, 255, 255, 255, 255, 31]),
    binary([2, 1, 1], table(item())), binary(table(item()), [3, 5, 0]),
    binary([2, 2, 0, 0]), binary(table(item(), [0, 0, 17])),
  ]) assert.equal(importsSharedMemory64(bytes), false);
  const late = Buffer.concat([Buffer.from(header), Buffer.from([0, 128, 128, 8]),
    Buffer.alloc(WIDTH_PREFIX), Buffer.from(table(item()))]);
  assert.equal(importsSharedMemory64(late), false);
});

test('the gateway binds the hint to the current standard launcher and companion file', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'native-width-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'SwgClient.wasm');
  for (const name of ['SwgClient.mjs', 'custom.mjs']) writeFileSync(join(folder, name), '');
  writeFileSync(file, shared);
  const game = { status: async () => ({ ready: true, edition: 'historical', folder }) };
  const route = createNativeApp({ appDir: folder, game });
  const get = async (handler = route, name = 'config.json') => {
    let data;
    const req = { method: 'GET', url: '/native/' + name, headers: { host: '127.0.0.1:41121' },
      socket: { localPort: 41121, remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' } };
    await handler(req, { writeHead(status) { assert.equal(status, 200); }, end(bytes) { data = JSON.parse(bytes); } });
    return data;
  };
  const first = await get();
  assert.equal(first.memory64, true);
  assert.equal(sameLaunch(first, await get()), true);
  assert.equal(sameLaunch(first, { ...first, memory64: 'true' }), false);
  assert.equal('memory64' in await get(route, 'status.json'), false);
  assert.equal('memory64' in await get(createNativeApp({ appDir: folder, game, entry: 'custom.mjs' })), false);
  rmSync(file);
  writeFileSync(file, memory32);
  const second = await get();
  assert.equal('memory64' in second, false);
  assert.notEqual(first.bootId, second.bootId);
  rmSync(file);
  assert.equal('memory64' in await get(), false);
});

test('a Number-returning allocator cannot erase a confirmed 64-bit launch or change its JS ABI', async t => {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  t.after(() => { for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } });
  globalThis.crossOriginIsolated = true;
  const source = `
    export default () => ({
      FS: { mkdir() {}, chdir() {} }, callMain() {},
      HEAPU8: new Uint8Array(512),
      _malloc: () => 128, _free(p) { if (p !== 128) throw Error('changed allocator type'); },
      _swg_archive_count: () => 0, _swg_archive_seal: () => 1,
      _swg_archive_add(p, id) { return p === 128 && id === 224 ? 1 : 0; }
    });
  `;
  const hook = registerHooks({
    resolve(s, context, next) {
      if (s !== '/native/width-fixture.mjs') return next(s, context);
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hook.deregister());
  const config = { ready: true, edition: 'historical', bootId: 'e'.repeat(32), entry: 'width-fixture.mjs',
    profileNamespace: 'swg-v1-historical-0123456789ab', cfgs: [], args: ['--'],
    archives: true, present: 'canvas', udp: 'ws://127.0.0.1:41121/udp' };
  const manifest = { version: 1, edition: 'historical', files: [
    { name: 'sku0_client.toc', id: 'a'.repeat(32), bytes: 128, priority: 0 },
  ] };
  t.mock.method(globalThis, 'fetch', async url => Response.json(String(url).endsWith('/config.json') ? config : manifest));
  const status = { classList: { toggle() {} } };
  for (const memory64 of [true, false, 'yes']) {
    config.memory64 = memory64;
    await boot({ getElementById: id => id === 'status' ? status : { focus() {} } });
    assert.equal(globalThis.__swgBootTelemetry.memory64, memory64 === true);
    assert.equal(globalThis.__swgBootTelemetry.archiveCount, 1);
  }
});
