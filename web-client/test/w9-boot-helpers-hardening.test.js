import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { filterStockConfig } from '../public/native/stock.mjs';
import { importArchives } from '../public/native/opfs-import.mjs';
import { createHapticsController } from '../public/native/haptics.mjs';

function makeBytes(length, seed = 1) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + seed * 17) & 0xff;
  return out;
}

function makeArchiveSource(payload, name = 'test_w9.tre', idSeed = 'a') {
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const row = { id: idSeed.repeat(32), name, bytes: payload.length, sha256 };
  const key = 'v1-' + sha256;
  const request = async (_url, opts) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || '');
    const start = Number(m[1]);
    const end = Number(m[2]) + 1;
    const slice = payload.subarray(start, end);
    return {
      status: 206,
      headers: new Map([
        ['Content-Range', `bytes ${start}-${end - 1}/${payload.length}`],
        ['Content-Length', String(slice.length)],
      ]),
      arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
      body: { cancel: async () => {} },
    };
  };
  return { row, key, request };
}

function makeMemoryStore({ estimate, hasMove = true } = {}) {
  const files = new Map();
  const createdParts = [];
  const removed = [];
  const dir = {
    async getFileHandle(name, opts) {
      if (!files.has(name)) {
        if (!opts?.create) {
          throw Object.assign(Error('not found'), { name: 'NotFoundError' });
        }
        files.set(name, new Uint8Array(0));
        if (name.endsWith('.part')) createdParts.push(name);
      }
      const handle = {
        async createSyncAccessHandle() {
          return {
            getSize: () => (files.get(name) || new Uint8Array(0)).length,
            truncate: n => {
              const cur = files.get(name) || new Uint8Array(0);
              files.set(name, n <= 0 ? new Uint8Array(0) : cur.slice(0, n));
            },
            read: (buf, { at = 0 } = {}) => {
              const cur = files.get(name) || new Uint8Array(0);
              const n = Math.min(buf.length, Math.max(0, cur.length - at));
              buf.set(cur.subarray(at, at + n), 0);
              return n;
            },
            write: (buf, { at = 0 } = {}) => {
              const cur = files.get(name) || new Uint8Array(0);
              const next = new Uint8Array(Math.max(cur.length, at + buf.length));
              next.set(cur, 0);
              next.set(buf, at);
              files.set(name, next);
              return buf.length;
            },
            flush: () => {},
            close: () => {},
          };
        },
      };
      if (hasMove) {
        handle.move = async target => {
          files.set(target, files.get(name));
          files.delete(name);
        };
      }
      return handle;
    },
    async removeEntry(name) {
      removed.push(name);
      files.delete(name);
    },
  };
  const storage = {
    async getDirectory() {
      return {
        async getDirectoryHandle() {
          return dir;
        },
      };
    },
    ...(estimate ? { estimate } : {}),
  };
  return { storage, files, createdParts, removed };
}

function makePad({ id } = {}) {
  const calls = [];
  const pad = {
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect(effect, params) {
        calls.push({ op: 'playEffect', effect, params });
        return Promise.resolve('complete');
      },
      reset() {
        calls.push({ op: 'reset' });
        return Promise.resolve('complete');
      },
    },
  };
  if (id !== undefined) pad.id = id;
  return { pad, calls };
}

test('W9 stock.mjs: strips trailing delimiter suffixes from sectionKey for section-scoped rules', () => {
  const cases = [
    ['[SharedFile//note]\nTOCTreePath=alt\nuseFileCaching=1\n', '[SharedFile//note]\nuseFileCaching=1\n'],
    ['[SharedFile&x]\nTOCTreePath=alt\nuseFileCaching=1\n', '[SharedFile&x]\nuseFileCaching=1\n'],
    ['[SharedFile=x]\nTOCTreePath=alt\nuseFileCaching=1\n', '[SharedFile=x]\nuseFileCaching=1\n'],
    ['[SharedFile\\sub]\nTOCTreePath=alt\nuseFileCaching=1\n', '[SharedFile\\sub]\nuseFileCaching=1\n'],
    ['[ClientGraphics # note]\nsquarePixelWorldCamera=1\nscreenWidth=1280\n', '[ClientGraphics # note]\nscreenWidth=1280\n'],
    ['[ClientTerrain;note]\nterrainHexBlend=1\nradialFlora=1\n', '[ClientTerrain;note]\nradialFlora=1\n'],
    ['[ClientAudio/sub]\nuploadBudget=999\nhost=bad\nmusic=1\n', '[ClientAudio/sub]\nmusic=1\n'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(filterStockConfig('user.cfg', input), expected, `failed for ${JSON.stringify(input)}`);
  }

  // overridden() still receives the unstripped section name.
  const seen = [];
  filterStockConfig('user.cfg', '[SharedFile//note]\nuseFileCaching=1\n', (sec, key) => {
    seen.push([sec, key]);
    return false;
  });
  assert.deepEqual(seen, [['SharedFile//note', 'useFileCaching']]);
});

test('W9 stock.mjs: blockedSection blocks backslash terminator after PostProcessing without blocking PostProcessingEffectsManager', () => {
  const input = [
    '[ClientGraphics\\PostProcessing]',
    'enableHdr=1',
    '[ClientGraphics\\PostProcessing\\sub]',
    'bloom=2',
    '[ClientGraphics/PostProcessing\\sub]',
    'tone=3',
    '[ClientGraphics/PostProcessingEffectsManager]',
    'enabled=1',
    '',
  ].join('\n');
  assert.equal(
    filterStockConfig('user.cfg', input),
    '[ClientGraphics/PostProcessingEffectsManager]\nenabled=1\n',
  );
});

test('W9 opfs-import.mjs: checkRoom enforces bigint usage and Infinity usage while allowing Infinity/Infinity', async () => {
  const payload = makeBytes(120, 7);
  const src = makeArchiveSource(payload);

  const rejectEstimates = [
    ['finite quota with bigint usage over limit', { quota: 120, usage: 1n }],
    ['finite MAX_SAFE_INTEGER quota with exact-boundary bigint usage', { quota: Number.MAX_SAFE_INTEGER, usage: BigInt(Number.MAX_SAFE_INTEGER) - 119n }],
    ['finite quota with Infinity usage', { quota: 1_000_000, usage: Infinity }],
    ['bigint quota with Infinity usage', { quota: 1_000_000n, usage: Infinity }],
  ];
  for (const [label, est] of rejectEstimates) {
    const s = makeMemoryStore({ estimate: async () => est });
    await assert.rejects(
      importArchives([src.row], s.storage, assert.fail),
      { name: 'QuotaExceededError' },
      label,
    );
    assert.deepEqual(s.createdParts, [], `${label} must not create .part`);

    const sFit = makeMemoryStore({ estimate: async () => est });
    assert.equal(await importArchives([src.row], sFit.storage, assert.fail, undefined, { fit: true }), 0, `${label} (fit)`);
    assert.deepEqual(sFit.createdParts, [], `${label} (fit) must not create .part`);
  }

  const allowEstimates = [
    ['finite quota with fitting bigint usage', { quota: 120, usage: 0n }],
    ['finite MAX_SAFE_INTEGER quota with fitting bigint usage', { quota: Number.MAX_SAFE_INTEGER, usage: BigInt(Number.MAX_SAFE_INTEGER) - 120n }],
    ['finite quota with negative bigint usage clamped', { quota: 120, usage: -50n }],
    ['Infinity quota and Infinity usage', { quota: Infinity, usage: Infinity }],
  ];
  for (const [label, est] of allowEstimates) {
    const s = makeMemoryStore({ estimate: async () => est });
    assert.equal(await importArchives([src.row], s.storage, src.request), 1, label);
    assert.deepEqual(s.files.get(src.key), payload, label);
  }
});

test('W9 opfs-import.mjs: removes newly created .part when part.move is unavailable, preserves pre-existing .part', async () => {
  const payload = makeBytes(64, 3);
  const src = makeArchiveSource(payload, 'move_missing.tre', 'b');

  // Newly created .part is removed before throwing.
  const fresh = makeMemoryStore({ hasMove: false });
  await assert.rejects(
    importArchives([src.row], fresh.storage, assert.fail),
    /Atomic archive rename unavailable/,
  );
  assert.deepEqual(fresh.createdParts, [src.key + '.part']);
  assert.deepEqual(fresh.removed, [src.key + '.part']);
  assert.equal(fresh.files.has(src.key + '.part'), false);

  // Pre-existing .part is left intact.
  const existing = makeMemoryStore({ hasMove: false });
  existing.files.set(src.key + '.part', makeBytes(16, 9));
  await assert.rejects(
    importArchives([src.row], existing.storage, assert.fail),
    /Atomic archive rename unavailable/,
  );
  assert.deepEqual(existing.createdParts, []);
  assert.deepEqual(existing.removed, []);
  assert.equal(existing.files.has(src.key + '.part'), true);
});

test('W9 haptics.mjs: readNow clock domain prevents cross-domain expiry pruning', () => {
  const savedPerf = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const savedDateNow = Date.now;
  try {
    let mono = 1000;
    let wall = 1_700_000_000_000;
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: { now: () => mono },
    });
    Date.now = () => wall;

    const p0 = makePad({ id: 'pad-0' });
    const p1 = makePad({ id: 'pad-1' });
    const haptics = createHapticsController({ getGamepads: () => [p0.pad, p1.pad] });

    // Track pad 0 under 'perf' clock domain (expiresAt: 1500, domain: 'perf').
    assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 500), { ok: true, reason: 'ok' });

    // Switch to 'date' clock domain with a far-larger timestamp: must NOT prune 'perf' entry.
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: undefined });
    assert.deepEqual(haptics.rumble(1, 0.5, 0.5, 500), { ok: true, reason: 'ok' });
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 2 });
    assert.equal(p0.calls.at(-1).op, 'reset');
    assert.equal(p1.calls.at(-1).op, 'reset');

    // Same-domain expiry still prunes in both 'date' and 'perf' domains.
    assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 100), { ok: true, reason: 'ok' });
    wall += 150;
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });

    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: { now: () => mono },
    });
    assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 100), { ok: true, reason: 'ok' });
    mono += 150;
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  } finally {
    Date.now = savedDateNow;
    if (savedPerf) Object.defineProperty(globalThis, 'performance', savedPerf);
    else delete globalThis.performance;
  }
});

test('W9 haptics.mjs: stopAll skips reset when a different pad ID occupies the same slot', () => {
  // Distinct pad IDs.
  {
    const a = makePad({ id: 'controller-A' });
    const b = makePad({ id: 'controller-B' });
    let pads = [a.pad];
    const haptics = createHapticsController({ getGamepads: () => pads, now: () => 1000 });
    assert.deepEqual(haptics.rumble(0, 0.4, 0.6, 500), { ok: true, reason: 'ok' });
    pads = [b.pad];
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
    assert.equal(b.calls.length, 0);
  }

  // Identified pad replaced by anonymous pad (or vice versa).
  {
    const a = makePad({ id: 'controller-A' });
    const b = makePad();
    let pads = [a.pad];
    const haptics = createHapticsController({ getGamepads: () => pads, now: () => 1000 });
    assert.deepEqual(haptics.rumble(0, 0.4, 0.6, 500), { ok: true, reason: 'ok' });
    pads = [b.pad];
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
    assert.equal(b.calls.length, 0);

    assert.deepEqual(haptics.rumble(0, 0.4, 0.6, 500), { ok: true, reason: 'ok' });
    pads = [a.pad];
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
    assert.equal(a.calls.some(c => c.op === 'reset'), false);
  }

  // Fresh snapshot object with the same non-empty pad ID still resets.
  {
    const a = makePad({ id: 'controller-A' });
    const aSnap = makePad({ id: 'controller-A' });
    let pads = [a.pad];
    const haptics = createHapticsController({ getGamepads: () => pads, now: () => 1000 });
    assert.deepEqual(haptics.rumble(0, 0.4, 0.6, 500), { ok: true, reason: 'ok' });
    pads = [aSnap.pad];
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
    assert.equal(aSnap.calls.at(-1).op, 'reset');
  }

  // Anonymous id-less replacement preserves locked native-haptics-stress.test.js contract.
  {
    const a = makePad();
    const b = makePad();
    let pads = [a.pad];
    const haptics = createHapticsController({ getGamepads: () => pads, now: () => 1000 });
    assert.deepEqual(haptics.rumble(0, 0.4, 0.6, 500), { ok: true, reason: 'ok' });
    pads = [b.pad];
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
    assert.equal(b.calls.at(-1).op, 'reset');
  }
});
