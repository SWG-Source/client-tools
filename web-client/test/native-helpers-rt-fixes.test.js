import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { filterStockConfig, mapStockRestore } from '../public/native/stock.mjs';
import { projectAabbToScreenRect, mat4Create, mat4OrthoGL } from '../public/native/frustum-hiz-cull.mjs';
import { importArchives } from '../public/native/opfs-import.mjs';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

test('RT-16-01: filterStockConfig and mapStockRestore block U+206A..U+206F format controls', () => {
  for (let cp = 0x206a; cp <= 0x206f; cp++) {
    const ch = String.fromCharCode(cp);
    const input = `[SharedFile]\n${ch}searchTree_00_1=evil.tre\nkeep=1\n`;
    assert.equal(filterStockConfig('client.cfg', input), '[SharedFile]\nkeep=1\n');

    // Latin-1-decoded UTF-8 sequence \xe2\x81[\xaa-\xaf]
    const utf8Latin1 = Buffer.from(`\xe2\x81${String.fromCharCode(0xaa + (cp - 0x206a))}`, 'latin1').toString('latin1');
    const rawInput = `[SharedFile]\n${utf8Latin1}searchTree_00_1=evil.tre\nkeep=1\n`;
    assert.equal(filterStockConfig('client.cfg', rawInput), '[SharedFile]\nkeep=1\n');

    // mapStockRestore path-level stripping and content filtering
    const rawBytes = Buffer.from(rawInput, 'latin1');
    const restored = mapStockRestore(`${ch}client.cfg`, rawBytes);
    assert.equal(Buffer.from(restored).toString('latin1'), '[SharedFile]\nkeep=1\n');
  }
});

test('RT-16-07: filterStockConfig rejects unquoted trailing // comments carrying = or &', () => {
  // Trailing // with = (no &) must be rejected
  assert.equal(filterStockConfig('client.cfg', 'foo=bar // a=1'), '');
  assert.equal(filterStockConfig('client.cfg', 'foo="bar" // a=1'), '');
  assert.equal(filterStockConfig('client.cfg', 'foo="a&b" // a=1'), '');
  assert.equal(filterStockConfig('client.cfg', 'foo=bar // a & b'), '');
  assert.equal(filterStockConfig('client.cfg', 'foo="a\\"b" // x=1'), '');
  // Bidi-obfuscated /\u206a/ trailer carrying =
  assert.equal(filterStockConfig('client.cfg', 'foo=bar /\u206a/ a=1'), '');

  // Safe lines must remain untouched
  const safeCases = [
    'foo=bar // plain note',
    'foo="bar" // plain note',
    'foo="a&b" // plain note',
    'foo="http://example.com?a=1"',
    'foo=bar # a=1',
    'foo=bar ; a=1',
    'foo=bar # http://example.com?a=1',
    'foo="a&b"',
  ];
  for (const line of safeCases) {
    assert.equal(filterStockConfig('client.cfg', line), line, `should preserve: ${line}`);
  }
});

test('RT-16-02: projectAabbToScreenRect checks ndcZ > 1.0 as near plane in reversedZ mode', () => {
  // Reversed-Z ortho matrix: x,y in [-10,10], near (z=0) -> ndcZ=+1, far (z=-10) -> ndcZ=-1
  // Row-major mat4OrthoGL maps [near, far] -> [-1, +1]; swap Z sign/range for reversed-Z.
  const ortho = mat4Create();
  mat4OrthoGL(ortho, -10, 10, -10, 10, 1, 21);
  // Negate row 2 (column-major indices 2,6,10,14) to flip ndcZ so near -> +1, far -> -1.
  ortho[2] = -ortho[2];
  ortho[6] = -ortho[6];
  ortho[10] = -ortho[10];
  ortho[14] = -ortho[14];

  // Box in front of reversed-Z near plane (ndcZ > +1) -> behindNear: true
  const nearClip = projectAabbToScreenRect(ortho, -1, -1, 0, 1, 1, 1, { reversedZ: true });
  assert.equal(nearClip.valid, false);
  assert.equal(nearClip.behindNear, true);

  // Box straddling near plane (partly > +1, partly inside) -> behindNear: true
  const straddleNear = projectAabbToScreenRect(ortho, -1, -1, -3, 1, 1, 0, { reversedZ: true });
  assert.equal(straddleNear.valid, false);
  assert.equal(straddleNear.behindNear, true);

  // Box strictly inside frustum -> valid, depth in [0, 1], nearest > farthest
  const inside = projectAabbToScreenRect(ortho, -1, -1, -15, 1, 1, -5, { reversedZ: true });
  assert.equal(inside.valid, true);
  assert.equal(inside.behindNear, false);
  assert.ok(inside.nearestDepth > inside.farthestDepth);

  // Box beyond far plane (ndcZ < -1) must NOT report behindNear in reversedZ mode
  const beyondFar = projectAabbToScreenRect(ortho, -1, -1, -30, 1, 1, -25, { reversedZ: true });
  assert.equal(beyondFar.behindNear, false);
  assert.equal(beyondFar.valid, true);
  assert.equal(beyondFar.nearestDepth, 0);
  assert.equal(beyondFar.farthestDepth, 0);

  // Standard Z still treats ndcZ < -1 as behindNear
  const stdOrtho = mat4Create();
  mat4OrthoGL(stdOrtho, -10, 10, -10, 10, 1, 21);
  const stdNearClip = projectAabbToScreenRect(stdOrtho, -1, -1, 0, 1, 1, 1, { reversedZ: false });
  assert.equal(stdNearClip.behindNear, true);
  const stdFar = projectAabbToScreenRect(stdOrtho, -1, -1, -30, 1, 1, -25, { reversedZ: false });
  assert.equal(stdFar.behindNear, false);
  assert.equal(stdFar.nearestDepth, 1);
});

function makeOpfsFixture({ failWriteAtBytes = -1, failWriteError = null, estimate = async () => ({ quota: 10000, usage: 0 }) } = {}) {
  const files = new Map();
  const active = new Set();
  const truncated = [];
  const removed = [];
  const closeOrder = [];

  const dir = {
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name) && !create) throw Object.assign(Error('missing'), { name: 'NotFoundError' });
      if (!files.has(name)) files.set(name, Buffer.alloc(0));
      return {
        async createSyncAccessHandle() {
          active.add(name);
          return {
            read(out, { at }) {
              const buf = files.get(name);
              return buf.copy(out, 0, at, Math.min(buf.length, at + out.length));
            },
            write(data, { at }) {
              const cur = files.get(name);
              if (failWriteAtBytes >= 0 && cur.length >= failWriteAtBytes) {
                throw failWriteError ?? Object.assign(Error('disk full'), { name: 'QuotaExceededError' });
              }
              const slice = data.subarray(0, 20);
              files.set(name, Buffer.concat([cur.subarray(0, at), slice]));
              return slice.length;
            },
            getSize() { return files.get(name).length; },
            truncate(n) {
              truncated.push([name, n]);
              files.set(name, files.get(name).subarray(0, n));
            },
            flush() {},
            close() {
              active.delete(name);
              closeOrder.push('close');
            },
          };
        },
        async move(target) {
          files.set(target, files.get(name));
          files.delete(name);
        },
      };
    },
    async removeEntry(name) {
      assert.equal(active.has(name), false, 'handle must be closed before removeEntry');
      closeOrder.push('remove');
      removed.push(name);
      files.delete(name);
    },
  };

  const storage = {
    estimate,
    getDirectory: async () => ({
      getDirectoryHandle: async () => dir,
    }),
  };

  return { storage, files, active, truncated, removed, closeOrder };
}

function makeArchiveRow(payload, name = 'a.tre') {
  const row = { id: 'a'.repeat(32), name, bytes: payload.length, sha256: sha256(payload) };
  const request = async (_url, init) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    const slice = payload.subarray(Number(from), Number(to) + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Length': String(slice.length),
        'Content-Range': `bytes ${from}-${to}/${payload.length}`,
      },
    });
  };
  return { row, key: 'v1-' + row.sha256, request };
}

test('RT-08-05: importArchives truncates and removes .part on QuotaExceededError and write failures', async () => {
  const payload = Buffer.alloc(120, 0x42);
  const { row, key, request } = makeArchiveRow(payload);
  const partName = key + '.part';

  // fit mode: mid-copy QuotaExceededError truncates, closes, then removes .part
  const fitStore = makeOpfsFixture({ failWriteAtBytes: 40 });
  assert.equal(await importArchives([row], fitStore.storage, request, undefined, { fit: true }), 0);
  assert.equal(fitStore.files.has(partName), false);
  assert.deepEqual(fitStore.truncated, [[partName, 0]]);
  assert.deepEqual(fitStore.removed, [partName]);
  assert.deepEqual(fitStore.closeOrder, ['close', 'remove']);
  assert.equal(fitStore.active.size, 0);

  // import mode: mid-copy QuotaExceededError throws and still cleans up .part
  const importStore = makeOpfsFixture({ failWriteAtBytes: 20 });
  await assert.rejects(
    importArchives([row], importStore.storage, request),
    { name: 'QuotaExceededError' },
  );
  assert.equal(importStore.files.has(partName), false);
  assert.deepEqual(importStore.removed, [partName]);

  // non-quota write error also truncates and removes .part
  const ioStore = makeOpfsFixture({ failWriteAtBytes: 20, failWriteError: Error('write io failed') });
  await assert.rejects(
    importArchives([row], ioStore.storage, request),
    /write io failed/,
  );
  assert.equal(ioStore.files.has(partName), false);
  assert.deepEqual(ioStore.truncated, [[partName, 0]]);
  assert.deepEqual(ioStore.removed, [partName]);

  // pre-existing partial that fails remaining-space check is also removed
  const preExistingStore = makeOpfsFixture({ estimate: async () => ({ quota: 50, usage: 0 }) });
  preExistingStore.files.set(partName, Buffer.alloc(40, 1));
  assert.equal(await importArchives([row], preExistingStore.storage, assert.fail, undefined, { fit: true }), 0);
  assert.equal(preExistingStore.files.has(partName), false);
  assert.deepEqual(preExistingStore.removed, [partName]);

  // network fetch error still preserves resumable .part
  const netStore = makeOpfsFixture();
  netStore.files.set(partName, Buffer.alloc(40, 1));
  await assert.rejects(
    importArchives([row], netStore.storage, async () => { throw Error('offline'); }),
    /offline/,
  );
  assert.equal(netStore.files.get(partName).length, 40);
  assert.deepEqual(netStore.removed, []);
});

