import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { importArchives } from '../public/native/opfs-import.mjs';
import { createScreenshotExporter } from '../public/native/screenshots.mjs';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeBytes(size, seed = 1) {
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i++) out[i] = (seed * 31 + i * 17 + (i >> 8)) & 0xff;
  return out;
}

function makeSource(bytes, { idSeed = 'c', name = 'rt7_arc.tre' } = {}) {
  const row = {
    id: idSeed.repeat(32),
    name,
    bytes: bytes.length,
    sha256: sha256(bytes),
  };
  const key = 'v1-' + row.sha256;
  const calls = [];
  const request = async (_url, init) => {
    calls.push(init.headers.Range);
    const match = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    const from = Number(match[1]);
    const to = Number(match[2]);
    const slice = bytes.subarray(from, to + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Length': String(slice.length),
        'Content-Range': `bytes ${from}-${to}/${bytes.length}`,
      },
    });
  };
  return { row, key, calls, request };
}

function makeStore({
  onRead,
  onWrite,
  onClose,
  onMove,
  writeStep = 32,
  readStep = 32,
} = {}) {
  const files = new Map();
  const active = new Set();
  const truncated = [];
  const removed = [];
  const moveCalls = [];

  const dir = {
    async removeEntry(name) {
      assert.equal(active.has(name), false, `removeEntry called while handle open on ${name}`);
      removed.push(name);
      if (!files.delete(name)) {
        throw Object.assign(Error('missing'), { name: 'NotFoundError' });
      }
    },
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name) && !create) {
        throw Object.assign(Error('missing'), { name: 'NotFoundError' });
      }
      if (!files.has(name)) files.set(name, Buffer.alloc(0));
      return {
        async createSyncAccessHandle({ mode } = {}) {
          assert.equal(active.has(name), false, `concurrent handle opened on ${name}`);
          active.add(name);
          return {
            read(out, { at }) {
              if (onRead) return onRead({ name, mode, out, at, files });
              const buf = files.get(name);
              const count = Math.min(readStep, out.length, Math.max(0, buf.length - at));
              return buf.copy(out, 0, at, at + count);
            },
            write(data, { at }) {
              const cur = files.get(name);
              if (onWrite) {
                const res = onWrite({ name, data, at, cur, files });
                if (res !== undefined) return res;
              }
              const slice = data.subarray(0, writeStep);
              assert.equal(at, cur.length);
              files.set(name, Buffer.concat([cur, slice]));
              return slice.length;
            },
            getSize() {
              return files.get(name).length;
            },
            truncate(n) {
              truncated.push([name, n]);
              files.set(name, files.get(name).subarray(0, n));
            },
            flush() {},
            close() {
              active.delete(name);
              if (onClose) return onClose({ name, mode });
            },
          };
        },
        async move(target) {
          assert.equal(active.has(name), false, 'move called while handle still open');
          moveCalls.push({ from: name, to: target });
          if (onMove) return onMove({ from: name, to: target, files });
          files.set(target, files.get(name));
          files.delete(name);
        },
      };
    },
  };

  const storage = {
    estimate: async () => ({ quota: 1_000_000, usage: 0 }),
    getDirectory: async () => ({
      getDirectoryHandle: async () => dir,
    }),
  };

  return { storage, files, active, truncated, removed, moveCalls };
}

function trackUnhandledRejections() {
  const seen = [];
  const handler = reason => { seen.push(reason); };
  process.on('unhandledRejection', handler);
  return { seen, stop: () => process.off('unhandledRejection', handler) };
}

test('WASM-RT7 opfs-import: close() sync throw or rejected promise never masks original read/write error', async () => {
  const payload = makeBytes(128, 11);
  const src = makeSource(payload);
  const tracker = trackUnhandledRejections();
  try {
    // 1. reader.close() throwing synchronously must NOT mask verify() read error.
    {
      const s = makeStore({
        onRead() { throw new Error('original read boom'); },
        onClose() { throw new Error('reader close boom'); },
      });
      s.files.set(src.key, Buffer.from(payload));
      await assert.rejects(importArchives([src.row], s.storage, assert.fail), /original read boom/);
      assert.equal(s.active.size, 0);
    }

    // 2. reader.close() returning a rejected promise must NOT cause unhandledRejection.
    {
      const s = makeStore({
        onRead() { throw new Error('original read async-close'); },
        onClose() { return Promise.reject(new Error('reader async close boom')); },
      });
      s.files.set(src.key, Buffer.from(payload));
      await assert.rejects(importArchives([src.row], s.storage, assert.fail), /original read async-close/);
      await new Promise(r => setImmediate(r));
      assert.equal(s.active.size, 0);
    }

    // 3. writer.close() throwing synchronously must NOT mask write error.
    {
      const s = makeStore({
        onWrite() { throw new Error('original write boom'); },
        onClose() { throw new Error('writer close boom'); },
      });
      await assert.rejects(importArchives([src.row], s.storage, src.request), /original write boom/);
      assert.equal(s.active.size, 0);
    }

    // 4. writer.close() returning a rejected promise must NOT mask QuotaExceededError or reject unhandled.
    {
      const s = makeStore({
        onWrite() { throw Object.assign(new Error('disk full'), { name: 'QuotaExceededError' }); },
        onClose() { return Promise.reject(new Error('writer async close boom')); },
      });
      await assert.rejects(importArchives([src.row], s.storage, src.request), { name: 'QuotaExceededError' });
      await new Promise(r => setImmediate(r));
      assert.equal(s.active.size, 0);
      assert.equal(s.files.has(src.key + '.part'), false);
    }

    // 5. writer.close() throwing when write/verify succeeded surfaces and does NOT call part.move().
    {
      const s = makeStore({
        onClose() { throw new Error('clean-path close boom'); },
      });
      await assert.rejects(importArchives([src.row], s.storage, src.request), /clean-path close boom/);
      assert.deepEqual(s.moveCalls, []);
      assert.equal(s.files.has(src.key), false);
      assert.equal(s.files.get(src.key + '.part').length, payload.length);
    }

    assert.deepEqual(tracker.seen, []);
  } finally {
    tracker.stop();
  }
});

test('WASM-RT7 opfs-import: failed part.move() removes orphaned .part file and preserves error', async () => {
  const payload = makeBytes(96, 19);
  const src = makeSource(payload, { idSeed: 'd', name: 'rt7_move.tre' });

  // Non-quota move error removes orphaned .part and rethrows original error.
  {
    const s = makeStore({
      onMove() { throw new Error('rename forbidden'); },
    });
    await assert.rejects(importArchives([src.row], s.storage, src.request), /rename forbidden/);
    assert.equal(s.moveCalls.length, 1);
    assert.deepEqual(s.removed, [src.key + '.part']);
    assert.equal(s.files.has(src.key), false);
    assert.equal(s.files.has(src.key + '.part'), false);
    assert.equal(s.active.size, 0);
  }

  // QuotaExceededError during move in fit mode removes orphaned .part and skips cleanly.
  {
    const s = makeStore({
      onMove() { throw Object.assign(new Error('quota on move'), { name: 'QuotaExceededError' }); },
    });
    assert.equal(await importArchives([src.row], s.storage, src.request, undefined, { fit: true }), 0);
    assert.deepEqual(s.removed, [src.key + '.part']);
    assert.equal(s.files.has(src.key), false);
    assert.equal(s.files.has(src.key + '.part'), false);
    assert.equal(s.active.size, 0);
  }
});

test('WASM-RT7 opfs-import: transient non-quota write error preserves resumable .part progress while quota error discards it', async () => {
  const payload = makeBytes(160, 23);
  const src = makeSource(payload, { idSeed: 'e', name: 'rt7_resume.tre' });

  // First attempt fails transiently after writing 64 bytes; .part stays intact at length 64.
  let failOnce = true;
  const s = makeStore({
    writeStep: 32,
    onWrite({ cur }) {
      if (failOnce && cur.length >= 64) {
        failOnce = false;
        throw Object.assign(new Error('transient io stall'), { name: 'InvalidStateError' });
      }
    },
  });
  await assert.rejects(importArchives([src.row], s.storage, src.request), /transient io stall/);
  assert.deepEqual(s.truncated, []);
  assert.deepEqual(s.removed, []);
  assert.equal(s.files.get(src.key + '.part').length, 64);
  assert.deepEqual(s.files.get(src.key + '.part'), payload.subarray(0, 64));

  // Retry resumes from byte 64 and completes cleanly.
  src.calls.length = 0;
  assert.equal(await importArchives([src.row], s.storage, src.request), 1);
  assert.deepEqual(src.calls, ['bytes=64-159']);
  assert.deepEqual(s.files.get(src.key), payload);
  assert.equal(s.files.has(src.key + '.part'), false);
});

test('WASM-RT7 screenshots: attachToUserFs bridges single-arg onFileWritten(relPath) via readFile without breaking (path, data)', () => {
  const created = [];
  const clicks = [];
  const revoked = [];
  const dom = {
    doc: {
      createElement(tag) {
        const el = {
          tag,
          href: '',
          download: '',
          rel: '',
          hidden: false,
          style: {},
          click() { clicks.push({ download: this.download, href: this.href }); },
        };
        created.push(el);
        return el;
      },
    },
    url: {
      createObjectURL: blob => `blob:rt7/${blob.size}`,
      revokeObjectURL: id => revoked.push(id),
    },
    Blob: class FakeBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts?.type ?? '';
        this.size = parts.reduce((sum, p) => sum + p.byteLength, 0);
      }
    },
  };

  const exporter = createScreenshotExporter({
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    revokeDelayMs: 0,
  });

  const readCalls = [];
  const prevCalls = [];
  const userFs = {
    files: new Map([
      ['screenshots/Shot_01.JPG', new Uint8Array([0xff, 0xd8, 0xff, 0xe0])],
      ['Screenshots/Mixed.TGA', new Uint8Array([1, 2, 3, 4, 5])],
    ]),
    readFile(relPath) {
      readCalls.push(relPath);
      if (relPath === 'screenshots/throw.jpg') throw new Error('fs read boom');
      return this.files.get(relPath);
    },
    onFileWritten(p) {
      prevCalls.push(p);
      return 'persisted';
    },
  };

  const detach = exporter.attachToUserFs(userFs);

  // 1. library_swg_userfs.js single-arg relative path triggers readFile & download.
  assert.equal(userFs.onFileWritten('screenshots/Shot_01.JPG'), 'persisted');
  assert.equal(userFs.onFileWritten('Screenshots/Mixed.TGA'), 'persisted');

  // 2. Non-screenshot and traversal relative paths must NOT invoke readFile.
  assert.equal(userFs.onFileWritten('profiles/options.cfg'), 'persisted');
  assert.equal(userFs.onFileWritten('screenshots/../options.cfg'), 'persisted');
  assert.equal(userFs.onFileWritten('screenshots/evil.html'), 'persisted');

  // 3. Throwing readFile is isolated and never interrupts persistence.
  assert.equal(userFs.onFileWritten('screenshots/throw.jpg'), 'persisted');

  // 4. Absolute /swg/screenshots/... single-arg strips /swg/ when calling readFile.
  assert.equal(userFs.onFileWritten('/swg/screenshots/Shot_01.JPG'), 'persisted');

  // 5. Explicit 2-arg (path, null) does NOT call readFile (FILES-18 treats data === undefined as readFile fallback).
  assert.equal(userFs.onFileWritten('/swg/screenshots/Shot_01.JPG', null), 'persisted');

  // 6. Existing 2-arg (path, data) continues to bypass readFile.
  assert.equal(userFs.onFileWritten('/swg/screenshots/Direct.bmp', new Uint8Array([0x42, 0x4d])), 'persisted');

  assert.deepEqual(readCalls, [
    'screenshots/Shot_01.JPG',
    'Screenshots/Mixed.TGA',
    'screenshots/throw.jpg',
    'screenshots/Shot_01.JPG',
  ]);
  assert.deepEqual(clicks.map(c => c.download), [
    'Shot_01.JPG',
    'Mixed.TGA',
    'Shot_01.JPG',
    'Direct.bmp',
  ]);
  assert.deepEqual(
    exporter.getHistory().map(h => [h.path, h.filename, h.bytes, h.mimeType, h.downloaded]),
    [
      ['screenshots/Shot_01.JPG', 'Shot_01.JPG', 4, 'image/jpeg', true],
      ['Screenshots/Mixed.TGA', 'Mixed.TGA', 5, 'image/x-tga', true],
      ['/swg/screenshots/Shot_01.JPG', 'Shot_01.JPG', 4, 'image/jpeg', true],
      ['/swg/screenshots/Direct.bmp', 'Direct.bmp', 2, 'image/bmp', true],
    ],
  );
  assert.equal(prevCalls.length, 9);
  detach();
});
