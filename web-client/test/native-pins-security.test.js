import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCatalog, createNativeApp, parsePins } from '../lib/native-app.js';

const sha = data => createHash('sha256').update(data).digest('hex');

const INT_MAX = 2147483647;
const MAX_HEAD = 16 * 1024 * 1024;
const MAX_INDEX = 8 * 1024 * 1024;
const SIDECAR_MAX = 524288;
const VALID_SHA = 'a'.repeat(64);
const ALT_SHA = '0123456789abcdef'.repeat(4);

function pinRow(overrides = {}) {
  return {
    name: 'sku0_client.tre',
    role: 'stock',
    priority: 0,
    bytes: 64,
    head: 36,
    sha256: VALID_SHA,
    ...overrides,
  };
}

function makeTempDir(t, prefix = 'native-pins-sec-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTre({
  size = 128,
  indexOffset = 36,
  fileCountBytes = 24,
  nameBytes = 16,
} = {}) {
  const buf = Buffer.alloc(size, 0x33);
  buf.write('EERT5000', 0, 'ascii');
  buf.writeUInt32LE(indexOffset, 12);
  buf.writeUInt32LE(fileCountBytes, 20);
  buf.writeUInt32LE(nameBytes, 28);
  return buf;
}

function makeNativeFixture(t, { withIndices = true, treData } = {}) {
  const root = makeTempDir(t);
  const app = join(root, 'app');
  const game = join(root, 'game');
  const external = join(root, 'external');
  mkdirSync(app);
  mkdirSync(game);
  mkdirSync(external);

  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  const tre = treData ?? makeTre();
  writeFileSync(join(game, 'sku0_client.tre'), tre);
  writeFileSync(join(game, 'client.cfg'), '[Client]\nmaxFps=60\n');
  writeFileSync(join(game, 'custom.cfg'), '[SharedFile]\nsearchTree_00_0=sku0_client.tre\n');

  const pins = [
    {
      name: 'sku0_client.tre',
      role: 'stock',
      priority: 0,
      bytes: tre.length,
      head: 36,
      sha256: sha(tre.subarray(0, 36)),
    },
  ];
  const pinsText = JSON.stringify(pins);
  if (withIndices) writeFileSync(join(app, 'indices.json'), pinsText);

  return { root, app, game, external, tre, pins, pinsText };
}

function invokeRoute(route, {
  url = '/native/archive/manifest',
  method = 'GET',
  port = 8787,
  headers = {},
} = {}) {
  return new Promise(resolve => {
    let status = 0;
    let resHeaders = {};
    const chunks = [];
    const req = {
      url,
      method,
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: port },
      headers: { host: `127.0.0.1:${port}`, ...headers },
    };
    const res = {
      writeHead(code, h = {}) {
        status = code;
        resHeaders = Object.fromEntries(
          Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)]),
        );
      },
      end(data) {
        if (data !== undefined) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
        const body = Buffer.concat(chunks);
        resolve({
          status,
          headers: resHeaders,
          body,
          text: () => body.toString('utf8'),
          json: () => JSON.parse(body.toString('utf8')),
        });
      },
      destroy() {
        resolve({ status, headers: resHeaders, body: Buffer.concat(chunks), destroyed: true });
      },
    };
    Promise.resolve(route(req, res)).catch(err => resolve({ status: 0, error: err }));
  });
}

function createRoute(app, game, edition = 'historical', extra = {}) {
  return createNativeApp({
    appDir: app,
    game: { status: async () => ({ ready: true, folder: game, edition }) },
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// parsePins()
// ---------------------------------------------------------------------------

test('parsePins rejects malformed JSON, non-arrays, empty array, and >512 rows', () => {
  for (const raw of ['', ' ', 'not json', '{"a":1,}', '[', undefined]) {
    assert.throws(() => parsePins(raw), SyntaxError);
  }
  for (const nonArray of ['null', 'true', 'false', '0', '42', '"str"', '{}', '{"0":{}}', '[]']) {
    assert.throws(() => parsePins(nonArray), /invalid archive pins/);
  }
  for (const badRow of ['[null]', '[false]', '[1]', '["x"]', '[[]]']) {
    assert.throws(() => parsePins(badRow), /invalid archive pin/);
  }

  // Exact upper bound: 512 unique valid rows pass; 513 fail.
  const rows512 = Array.from({ length: 512 }, (_, i) =>
    pinRow({ name: `pack_${String(i).padStart(3, '0')}.tre`, priority: i % 100 }),
  );
  assert.equal(parsePins(JSON.stringify(rows512)).length, 512);

  const rows513 = [...rows512, pinRow({ name: 'pack_512.tre', priority: 0 })];
  assert.throws(() => parsePins(JSON.stringify(rows513)), /invalid archive pins/);
});

test('parsePins enforces name regex, traversal, extension, length, and uniqueness', () => {
  const validNames = [
    'a.tre',
    '0.toc',
    '_leading.tre',
    'a.b.c.tre',
    'foo_bar-123.toc',
    `${'a'.repeat(91)}.tre`, // 1 + 90 stem chars = 95 total
    `${'z'.repeat(91)}.toc`,
  ];
  for (const name of validNames) {
    assert.equal(parsePins(JSON.stringify([pinRow({ name })]))[0].name, name, name);
  }

  const invalidNames = [
    '',
    '.tre',
    '.toc',
    '..',
    '../a.tre',
    'a..b.tre',
    'a...tre',
    'dir/a.tre',
    'dir\\a.tre',
    '/a.tre',
    '.hidden.tre',
    '-dash.tre',
    'Upper.tre',
    'a.TRE',
    'a.TOC',
    'a.zip',
    'a.cfg',
    'a.tre.bak',
    'a.tre ',
    ' a.tre',
    'a.tre\n',
    'a\0.tre',
    'a b.tre',
    'a:b.tre',
    'a$b.tre',
    `${'a'.repeat(92)}.tre`, // 92 stem chars = 96 total
    `${'b'.repeat(92)}.toc`,
    123,
    null,
    undefined,
    ['a.tre'],
  ];
  for (const name of invalidNames) {
    assert.throws(
      () => parsePins(JSON.stringify([pinRow({ name })])),
      /invalid archive pin/,
      `expected rejection for name=${JSON.stringify(name)}`,
    );
  }

  // Duplicate names (even with different metadata) are rejected.
  assert.throws(
    () => parsePins(JSON.stringify([
      pinRow({ name: 'dup.tre', role: 'stock', priority: 0, bytes: 40 }),
      pinRow({ name: 'dup.tre', role: 'source', priority: 60, bytes: 80 }),
    ])),
    /invalid archive pin/,
  );
});

test('parsePins enforces role, priority, bytes, head, sha256, and indexHash boundaries', () => {
  // Roles.
  for (const role of ['stock', 'source']) {
    assert.equal(parsePins(JSON.stringify([pinRow({ role })]))[0].role, role);
  }
  for (const role of ['historical', 'base', 'STOCK', 'EXTRA', '', 'extra ', null, undefined, 0]) {
    assert.throws(
      () => parsePins(JSON.stringify([pinRow({ role })])),
      /invalid archive pin/,
      `role=${JSON.stringify(role)}`,
    );
  }

  // Priority: null or integer 0..99.
  for (const priority of [null, 0, 1, 50, 99]) {
    assert.equal(parsePins(JSON.stringify([pinRow({ priority })]))[0].priority, priority);
  }
  for (const priority of [-1, 100, 1.5, -0.1, '0', '99', true, false, undefined, []]) {
    assert.throws(
      () => parsePins(JSON.stringify([pinRow({ priority })])),
      /invalid archive pin/,
      `priority=${JSON.stringify(priority)}`,
    );
  }

  // Bytes: integer 36..INT_MAX.
  for (const bytes of [36, 37, MAX_HEAD, INT_MAX]) {
    assert.equal(parsePins(JSON.stringify([pinRow({ bytes, head: 36 })]))[0].bytes, bytes);
  }
  for (const bytes of [35, 0, -1, -36, 36.5, '64', null, undefined, INT_MAX + 1]) {
    assert.throws(
      () => parsePins(JSON.stringify([pinRow({ bytes, head: 1 })])),
      /invalid archive pin/,
      `bytes=${JSON.stringify(bytes)}`,
    );
  }

  // Head: integer 1..min(bytes, MAX_HEAD).
  assert.equal(parsePins(JSON.stringify([pinRow({ bytes: 36, head: 1 })]))[0].head, 1);
  assert.equal(parsePins(JSON.stringify([pinRow({ bytes: 36, head: 36 })]))[0].head, 36);
  assert.equal(parsePins(JSON.stringify([pinRow({ bytes: MAX_HEAD, head: MAX_HEAD })]))[0].head, MAX_HEAD);
  assert.equal(parsePins(JSON.stringify([pinRow({ bytes: INT_MAX, head: MAX_HEAD })]))[0].head, MAX_HEAD);
  for (const [bytes, head] of [
    [64, 0],
    [64, -1],
    [64, 1.5],
    [64, '36'],
    [64, null],
    [64, undefined],
    [64, 65],
    [MAX_HEAD + 1, MAX_HEAD + 1],
    [INT_MAX, MAX_HEAD + 1],
  ]) {
    assert.throws(
      () => parsePins(JSON.stringify([pinRow({ bytes, head })])),
      /invalid archive pin/,
      `bytes=${bytes}, head=${JSON.stringify(head)}`,
    );
  }

  // sha256: exact lowercase 64-hex string.
  assert.equal(parsePins(JSON.stringify([pinRow({ sha256: ALT_SHA })]))[0].sha256, ALT_SHA);
  for (const badSha of [
    '',
    'A'.repeat(64),
    'a'.repeat(63),
    'a'.repeat(65),
    'g'.repeat(64),
    ` ${VALID_SHA}`,
    `${VALID_SHA}\n`,
    null,
    undefined,
    0,
    true,
  ]) {
    assert.throws(
      () => parsePins(JSON.stringify([pinRow({ sha256: badSha })])),
      /invalid archive pin/,
      `sha256=${JSON.stringify(badSha)}`,
    );
  }

  // indexHash: null, omitted (undefined), or exact lowercase 64-hex string.
  assert.equal(parsePins(JSON.stringify([pinRow({ indexHash: null })]))[0].indexHash, null);
  assert.equal(parsePins(JSON.stringify([pinRow({ indexHash: undefined })]))[0].indexHash, undefined);
  assert.equal(parsePins(JSON.stringify([pinRow({ indexHash: ALT_SHA })]))[0].indexHash, ALT_SHA);
  for (const badIdx of [
    '',
    'A'.repeat(64),
    'a'.repeat(63),
    'a'.repeat(65),
    'z'.repeat(64),
    `${VALID_SHA} `,
    `${VALID_SHA}\n`,
    0,
    false,
    {},
    [],
  ]) {
    assert.throws(
      () => parsePins(JSON.stringify([pinRow({ indexHash: badIdx })])),
      /invalid archive pin/,
      `indexHash=${JSON.stringify(badIdx)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// loadPins() (exercised via createNativeApp)
// ---------------------------------------------------------------------------

test('loadPins handles missing, symlink, empty, oversized, directory, FIFO, and bad JSON', async t => {
  // Missing indices.json -> unconfigured (archives: false).
  const missing = makeNativeFixture(t, { withIndices: false });
  const missingRoute = createRoute(missing.app, missing.game);
  const cfg = await invokeRoute(missingRoute, { url: '/native/config.json' });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json().archives, false);

  // Symlink pointing to valid external indices.json -> rejected.
  const symValid = makeNativeFixture(t, { withIndices: false });
  const extValid = join(symValid.external, 'indices.json');
  writeFileSync(extValid, symValid.pinsText);
  symlinkSync(extValid, join(symValid.app, 'indices.json'));
  assert.throws(() => createRoute(symValid.app, symValid.game), /SWG_NATIVE_APP indices\.json is invalid\./);

  // Symlink pointing to invalid JSON -> rejected.
  const symBad = makeNativeFixture(t, { withIndices: false });
  const extBad = join(symBad.external, 'bad.json');
  writeFileSync(extBad, '{bad');
  symlinkSync(extBad, join(symBad.app, 'indices.json'));
  assert.throws(() => createRoute(symBad.app, symBad.game), /SWG_NATIVE_APP indices\.json is invalid\./);

  // Dangling symlink -> rejected.
  const symDang = makeNativeFixture(t, { withIndices: false });
  symlinkSync(join(symDang.external, 'nonexistent.json'), join(symDang.app, 'indices.json'));
  assert.throws(() => createRoute(symDang.app, symDang.game), /SWG_NATIVE_APP indices\.json is invalid\./);

  // Empty file -> rejected.
  const empty = makeNativeFixture(t, { withIndices: false });
  writeFileSync(join(empty.app, 'indices.json'), '');
  assert.throws(() => createRoute(empty.app, empty.game), /SWG_NATIVE_APP indices\.json is invalid\./);

  // Exact 512 KiB (actual loadPins cap = 524288) -> accepted.
  const exactCap = makeNativeFixture(t, { withIndices: false });
  const padded = exactCap.pinsText + ' '.repeat(SIDECAR_MAX - Buffer.byteLength(exactCap.pinsText));
  assert.equal(Buffer.byteLength(padded), SIDECAR_MAX);
  writeFileSync(join(exactCap.app, 'indices.json'), padded);
  const exactRoute = createRoute(exactCap.app, exactCap.game);
  assert.equal((await invokeRoute(exactRoute, { url: '/native/config.json' })).json().archives, true);

  // Oversized: 512 KiB + 1 (loadPins cap) and MAX_INDEX + 1 (8 MiB + 1) -> rejected.
  const over = makeNativeFixture(t, { withIndices: false });
  writeFileSync(join(over.app, 'indices.json'), exactCap.pinsText + ' '.repeat(SIDECAR_MAX + 1 - Buffer.byteLength(exactCap.pinsText)));
  assert.throws(() => createRoute(over.app, over.game), /SWG_NATIVE_APP indices\.json is invalid\./);
  writeFileSync(join(over.app, 'indices.json'), Buffer.alloc(MAX_INDEX + 1, 0x20));
  assert.throws(() => createRoute(over.app, over.game), /SWG_NATIVE_APP indices\.json is invalid\./);

  // Directory instead of regular file -> rejected.
  const dirCase = makeNativeFixture(t, { withIndices: false });
  mkdirSync(join(dirCase.app, 'indices.json'));
  assert.throws(() => createRoute(dirCase.app, dirCase.game), /SWG_NATIVE_APP indices\.json is invalid\./);

  // FIFO (named pipe) -> rejected immediately without blocking (size === 0n).
  const fifoCase = makeNativeFixture(t, { withIndices: false });
  const fifoPath = join(fifoCase.app, 'indices.json');
  const mk = spawnSync('mkfifo', [fifoPath]);
  if (mk.status === 0) {
    assert.throws(() => createRoute(fifoCase.app, fifoCase.game), /SWG_NATIVE_APP indices\.json is invalid\./);
  }

  // Malformed JSON and valid JSON failing parsePins -> rejected.
  const badJson = makeNativeFixture(t, { withIndices: false });
  for (const content of ['not json', '[]', JSON.stringify([pinRow({ sha256: 'bad' })])]) {
    writeFileSync(join(badJson.app, 'indices.json'), content);
    assert.throws(() => createRoute(badJson.app, badJson.game), /SWG_NATIVE_APP indices\.json is invalid\./);
  }

  // Explicit `pins` parameter bypasses loadPins and propagates raw parsePins errors.
  const directErr = makeNativeFixture(t, { withIndices: false });
  assert.throws(() => createRoute(directErr.app, directErr.game, 'historical', { pins: '[]' }), /invalid archive pins/);
});

test('loadPins valid file round-trip serves manifest and keeps indices.json private', async t => {
  const f = makeNativeFixture(t, { withIndices: true });
  const route = createRoute(f.app, f.game, 'historical');

  const cfg = await invokeRoute(route, { url: '/native/config.json' });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json().archives, true);

  const manifestRes = await invokeRoute(route, {
    url: '/native/archive/manifest',
    headers: { 'x-swg-archive': 'range-v1' },
  });
  assert.equal(manifestRes.status, 200);
  const manifest = manifestRes.json();
  assert.equal(manifest.version, 1);
  assert.equal(manifest.edition, 'historical');
  assert.equal(manifest.files.length, 1);
  assert.equal(manifest.files[0].name, 'sku0_client.tre');
  assert.equal(manifest.files[0].bytes, f.tre.length);
  assert.equal(manifest.files[0].priority, 0);
  assert.match(manifest.files[0].id, /^[0-9a-f]{32}$/);

  const rawSidecar = await invokeRoute(route, { url: '/native/indices.json' });
  assert.equal(rawSidecar.status, 404);
});

// ---------------------------------------------------------------------------
// buildCatalog() pin enforcement boundaries
// ---------------------------------------------------------------------------

test('buildCatalog enforces indexHash head/bounds/MAX_INDEX, and manifest field projection', t => {
  const root = makeTempDir(t);
  const tre = makeTre({ size: 128, indexOffset: 36, fileCountBytes: 24, nameBytes: 16 });
  writeFileSync(join(root, 'a.tre'), tre);

  const basePin = {
    name: 'a.tre',
    role: 'stock',
    priority: 0,
    bytes: tre.length,
    head: 36,
    sha256: sha(tre.subarray(0, 36)),
    indexHash: sha(tre.subarray(36, 76)),
    extraSecret: 'must-not-leak',
  };
  const parsed = parsePins(JSON.stringify([basePin]));
  const cat = buildCatalog(root, 'historical', parsed);
  const manifestObj = JSON.parse(cat.manifest.toString('utf8'));
  assert.deepEqual(Object.keys(manifestObj.files[0]).sort(), ['bytes', 'id', 'name', 'priority']);

  // head < 32 with indexHash fails in buildCatalog.
  assert.throws(
    () => buildCatalog(root, 'historical', parsePins(JSON.stringify([{
      ...basePin,
      head: 31,
      sha256: sha(tre.subarray(0, 31)),
    }]))),
    /required local archive is unavailable or changed/,
  );

  // offset + size > bytes fails.
  const overflowOffset = makeTre({ size: 128, indexOffset: 100, fileCountBytes: 20, nameBytes: 16 });
  writeFileSync(join(root, 'b.tre'), overflowOffset);
  assert.throws(
    () => buildCatalog(root, 'historical', [{
      name: 'b.tre',
      role: 'stock',
      priority: 0,
      bytes: overflowOffset.length,
      head: 36,
      sha256: sha(overflowOffset.subarray(0, 36)),
      indexHash: VALID_SHA,
    }]),
    /required local archive is unavailable or changed/,
  );

  // size > MAX_INDEX fails (sparse file avoids writing 8 MiB to disk while passing size check).
  const hugeIndex = makeTre({ size: 128, indexOffset: 36, fileCountBytes: MAX_INDEX, nameBytes: 1 });
  const hugePath = join(root, 'c.tre');
  const hugeSize = MAX_INDEX + 100;
  writeFileSync(hugePath, hugeIndex);
  truncateSync(hugePath, hugeSize);
  assert.throws(
    () => buildCatalog(root, 'historical', [{
      name: 'c.tre',
      role: 'stock',
      priority: 0,
      bytes: hugeSize,
      head: 36,
      sha256: sha(hugeIndex.subarray(0, 36)),
      indexHash: VALID_SHA,
    }]),
    /required local archive is unavailable or changed/,
  );
});
