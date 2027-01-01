// Verify SHA-256 parity across block/chunk boundaries and multi-file scratch buffer reuse
// in public/native/opfs-import.mjs alongside partial writes and RT-08-05 cleanup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { importArchives } from '../public/native/opfs-import.mjs';

const RANGE = 524288;

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeFakeOpfs({ writeStep = Infinity, readStep = Infinity } = {}) {
  const files = new Map();
  const makeHandle = (name) => ({
    name,
    async move(target) {
      files.set(target, files.get(name));
      files.delete(name);
    },
    async getFile() {
      const data = files.get(name);
      return { size: data ? data.length : 0 };
    },
    async createSyncAccessHandle() {
      if (!files.has(name)) files.set(name, new Uint8Array(0));
      return {
        getSize: () => (files.get(name)?.length ?? 0),
        read(buf, { at }) {
          const data = files.get(name);
          const avail = Math.max(0, data.length - at);
          const n = Math.min(buf.length, avail, readStep);
          buf.set(data.subarray(at, at + n), 0);
          return n;
        },
        write(buf, { at }) {
          const cur = files.get(name);
          const n = Math.min(buf.length, writeStep);
          const end = at + n;
          let next = cur;
          if (end > cur.length) {
            next = new Uint8Array(end);
            next.set(cur);
            files.set(name, next);
          }
          next.set(buf.subarray(0, n), at);
          return n;
        },
        truncate(len) {
          const cur = files.get(name);
          const next = new Uint8Array(len);
          next.set(cur.subarray(0, Math.min(cur.length, len)));
          files.set(name, next);
        },
        flush() {},
        close() {},
      };
    },
  });
  const dir = {
    async getFileHandle(name, opts) {
      if (!files.has(name)) {
        if (!opts?.create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
        files.set(name, new Uint8Array(0));
      }
      return makeHandle(name);
    },
    async removeEntry(name) { files.delete(name); },
    async move(a, b) {
      files.set(b, files.get(a));
      files.delete(a);
    },
  };
  return {
    files,
    storage: {
      async getDirectory() { return { async getDirectoryHandle() { return dir; } }; },
      async estimate() { return { quota: 1e9, usage: 0 }; },
    },
  };
}

function makePattern(bytes, seed) {
  const buf = Buffer.allocUnsafe(bytes);
  for (let i = 0; i < bytes; i++) buf[i] = (i * 131 + seed * 17 + (i >>> 8)) & 0xff;
  return buf;
}

test('opfs-import: SHA-256 and scratch buffer reuse match Node crypto across block and chunk boundaries', async () => {
  const payloads = [
    makePattern(36, 1),
    makePattern(63, 2),
    makePattern(64, 3),
    makePattern(65, 4),
    makePattern(RANGE, 5),
    makePattern(RANGE * 2 + 137, 6),
  ];
  const byId = new Map();
  const rows = payloads.map((buf, i) => {
    const id = String(i + 1).padStart(32, '0');
    byId.set(id, buf);
    return { name: `archive_${i}.tre`, id, bytes: buf.length, sha256: sha256(buf) };
  });

  const { files, storage } = makeFakeOpfs({ writeStep: 12345, readStep: 54321 });
  const request = async (url, init) => {
    const id = url.slice('/native/archive/'.length);
    const buf = byId.get(id);
    const m = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    const start = Number(m[1]), end = Number(m[2]) + 1;
    const slice = buf.subarray(start, end);
    return new Response(new Uint8Array(slice), {
      status: 206,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end - 1}/${buf.length}`,
        'Content-Length': String(slice.length),
      },
    });
  };

  const ready = await importArchives(rows, storage, request);
  assert.equal(ready, rows.length);
  for (const row of rows) {
    const stored = files.get('v1-' + row.sha256);
    assert.ok(stored, `missing stored ${row.name}`);
    assert.equal(stored.length, row.bytes);
    assert.equal(sha256(stored), row.sha256, `digest mismatch for ${row.name}`);
  }
});
