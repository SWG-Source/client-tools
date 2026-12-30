import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import {
  closeSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import {
  DEFAULT_MAX_PATH_DEPTH,
  DEFAULT_MAX_PATH_LEN,
  MAGIC_TRE5,
  MIN_ARCHIVE_BYTES,
  loadArchivesFromCfgs,
} from '../lib/native-archives.js';
import {
  indexLooseOverrides,
} from '../lib/native-loose.js';
import {
  discoverCfgIncludes,
} from '../lib/native-cfg-includes.js';

const require = createRequire(import.meta.url);
const cjsFs = require('node:fs');

const ORIG_OPEN_SYNC = cjsFs.openSync;
const ORIG_CLOSE_SYNC = cjsFs.closeSync;
const ORIG_READ_SYNC = cjsFs.readSync;
const ORIG_FSTAT_SYNC = cjsFs.fstatSync;
const ORIG_LSTAT_SYNC = cjsFs.lstatSync;
const ORIG_REALPATH_NATIVE_DESC = Object.getOwnPropertyDescriptor(realpathSync, 'native');
const ORIG_REALPATH_NATIVE = realpathSync.native;

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG (seeded, reproducible, zero nondeterminism)
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

// ---------------------------------------------------------------------------
// Filesystem helpers
// ---------------------------------------------------------------------------
function makeTempDir(t, prefix) {
  const dir = ORIG_REALPATH_NATIVE(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

function makeTreBuffer(size = MIN_ARCHIVE_BYTES) {
  const buf = Buffer.alloc(size, 0);
  MAGIC_TRE5.copy(buf, 0);
  return buf;
}

function cloneStat(st, overrides = {}) {
  const isFileVal = overrides.isFile ?? st.isFile();
  const isSymVal = overrides.isSymbolicLink ?? st.isSymbolicLink();
  const isDirVal = overrides.isDirectory ?? st.isDirectory();
  const isFifoVal = overrides.isFIFO ?? st.isFIFO();
  return {
    dev: overrides.dev ?? st.dev,
    ino: overrides.ino ?? st.ino,
    size: overrides.size ?? st.size,
    mtimeNs: overrides.mtimeNs ?? st.mtimeNs,
    ctimeNs: overrides.ctimeNs ?? st.ctimeNs,
    nlink: overrides.nlink ?? st.nlink,
    isFile: () => isFileVal,
    isSymbolicLink: () => isSymVal,
    isDirectory: () => isDirVal,
    isFIFO: () => isFifoVal,
  };
}

/**
 * Install deterministic post-read fs hooks around `fn()`. Tracks open/close
 * balance strictly so FD leaks fail immediately.
 *
 * Hook config:
 *   - onRead(fd, path, buf, offset, length, position, readCallIdx)
 *   - fdAfterStat(fd, path, realStat) -> stat-like object
 *   - pathAfterStat(path, realStat) -> stat-like object
 *   - realpathAfter(path, realResult) -> string (or throw)
 *   - extraReadByte: boolean (if true, simulate growth on post-data 1-byte probe)
 */
function withPostReadHooks(hooks, fn) {
  const targetPaths = hooks.targetPaths instanceof Set
    ? hooks.targetPaths
    : new Set(hooks.targetPaths ? [hooks.targetPaths] : []);
  const fdToPath = new Map();
  const readCallsByFd = new Map();
  const pathAfterRead = new Set();
  const realpathCallsByPath = new Map();
  let openCount = 0;
  let closeCount = 0;

  const isTarget = (p) => targetPaths.size === 0 || targetPaths.has(p);

  cjsFs.openSync = function patchedOpenSync(path, flags, mode) {
    const fd = ORIG_OPEN_SYNC.call(this, path, flags, mode);
    if (isTarget(path)) {
      fdToPath.set(fd, path);
      readCallsByFd.set(fd, 0);
      openCount += 1;
    }
    return fd;
  };

  cjsFs.closeSync = function patchedCloseSync(fd) {
    if (fdToPath.has(fd)) {
      fdToPath.delete(fd);
      readCallsByFd.delete(fd);
      closeCount += 1;
    }
    return ORIG_CLOSE_SYNC.call(this, fd);
  };

  cjsFs.readSync = function patchedReadSync(fd, buffer, offset, length, position) {
    const path = fdToPath.get(fd);
    if (path !== undefined) {
      const idx = (readCallsByFd.get(fd) ?? 0) + 1;
      readCallsByFd.set(fd, idx);
      if (hooks.extraReadByte && length === 1 && position > 0) {
        buffer[offset] = 0x58;
        pathAfterRead.add(path);
        return 1;
      }
      const res = ORIG_READ_SYNC.call(this, fd, buffer, offset, length, position);
      pathAfterRead.add(path);
      if (hooks.onRead) hooks.onRead(fd, path, res, idx, position);
      return res;
    }
    return ORIG_READ_SYNC.call(this, fd, buffer, offset, length, position);
  };

  const fstatCallsAfterOpen = new Map();
  cjsFs.fstatSync = function patchedFstatSync(fd, options) {
    const st = ORIG_FSTAT_SYNC.call(this, fd, options);
    const path = fdToPath.get(fd);
    if (path !== undefined) {
      const n = (fstatCallsAfterOpen.get(fd) ?? 0) + 1;
      fstatCallsAfterOpen.set(fd, n);
      // 1st fstatSync(fd) is pre-read check; 2nd+ is post-read check (covers 0-byte files too).
      if (n >= 2 && hooks.fdAfterStat) {
        return hooks.fdAfterStat(fd, path, st);
      }
      // Mark path as ready for post-read lstat/realpath once pre-read fstat passes
      // (so 0-byte files that skip readSync still trigger post-read lstat/realpath hooks).
      if (n === 1) {
        pathAfterRead.add(path);
      }
    }
    return st;
  };

  cjsFs.lstatSync = function patchedLstatSync(path, options) {
    const st = ORIG_LSTAT_SYNC.call(this, path, options);
    if (pathAfterRead.has(path) && hooks.pathAfterStat) {
      return hooks.pathAfterStat(path, st);
    }
    return st;
  };

  Object.defineProperty(realpathSync, 'native', {
    value(path, options) {
      const callIdx = (realpathCallsByPath.get(path) ?? 0) + 1;
      realpathCallsByPath.set(path, callIdx);
      if (pathAfterRead.has(path) && hooks.realpathAfter) {
        const real = ORIG_REALPATH_NATIVE.call(this, path, options);
        return hooks.realpathAfter(path, real, callIdx);
      }
      return ORIG_REALPATH_NATIVE.call(this, path, options);
    },
    configurable: true,
    writable: true,
  });

  syncBuiltinESMExports();
  try {
    const result = fn();
    return { result, openCount, closeCount };
  } finally {
    cjsFs.openSync = ORIG_OPEN_SYNC;
    cjsFs.closeSync = ORIG_CLOSE_SYNC;
    cjsFs.readSync = ORIG_READ_SYNC;
    cjsFs.fstatSync = ORIG_FSTAT_SYNC;
    cjsFs.lstatSync = ORIG_LSTAT_SYNC;
    Object.defineProperty(realpathSync, 'native', ORIG_REALPATH_NATIVE_DESC);
    syncBuiltinESMExports();
    assert.equal(openCount, closeCount, `FD leak detected: opened=${openCount}, closed=${closeCount}`);
  }
}

const STAMP_FIELDS = Object.freeze(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']);

function buildFaultSpec(kind, realSt, targetPath, rootDir) {
  switch (kind) {
    case 'fd_not_file':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { isFile: false }) };
    case 'fd_not_file_fifo':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { isFile: false, isFIFO: true }) };
    case 'fd_nlink_0':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { nlink: 0n }) };
    case 'fd_nlink_2':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { nlink: 2n }) };
    case 'path_symlink':
      return { pathAfterStat: (_p, st) => cloneStat(st, { isFile: true, isSymbolicLink: true }) };
    case 'path_not_file_dir':
      return { pathAfterStat: (_p, st) => cloneStat(st, { isFile: false, isDirectory: true }) };
    case 'path_not_file_fifo':
      return { pathAfterStat: (_p, st) => cloneStat(st, { isFile: false, isFIFO: true }) };
    case 'path_nlink_0':
      return { pathAfterStat: (_p, st) => cloneStat(st, { nlink: 0n }) };
    case 'path_nlink_2':
      return { pathAfterStat: (_p, st) => cloneStat(st, { nlink: 2n }) };
    case 'fd_drift_dev':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { dev: st.dev + 1n }) };
    case 'fd_drift_ino':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { ino: st.ino + 1n }) };
    case 'fd_drift_size':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { size: st.size + 1n }) };
    case 'fd_drift_mtime':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { mtimeNs: st.mtimeNs + 1n }) };
    case 'fd_drift_ctime':
      return { fdAfterStat: (_fd, _p, st) => cloneStat(st, { ctimeNs: st.ctimeNs + 1n }) };
    case 'path_drift_dev':
      return { pathAfterStat: (_p, st) => cloneStat(st, { dev: st.dev + 1n }) };
    case 'path_drift_ino':
      return { pathAfterStat: (_p, st) => cloneStat(st, { ino: st.ino + 1n }) };
    case 'path_drift_size':
      return { pathAfterStat: (_p, st) => cloneStat(st, { size: st.size + 1n }) };
    case 'path_drift_mtime':
      return { pathAfterStat: (_p, st) => cloneStat(st, { mtimeNs: st.mtimeNs + 1n }) };
    case 'path_drift_ctime':
      return { pathAfterStat: (_p, st) => cloneStat(st, { ctimeNs: st.ctimeNs + 1n }) };
    case 'realpath_drift_sibling':
      return { realpathAfter: () => join(rootDir, 'swapped-sibling.cfg') };
    case 'realpath_drift_outside':
      return { realpathAfter: () => '/etc/passwd' };
    case 'realpath_drift_case':
      return { realpathAfter: (_p, r) => r.toUpperCase() };
    case 'realpath_throw_enoent':
      return {
        realpathAfter: () => {
          const e = new Error('ENOENT: synthetic post-read vanish');
          e.code = 'ENOENT';
          throw e;
        },
      };
    default:
      throw new Error(`Unknown fault kind: ${kind}`);
  }
}

const ALL_FAULTS = Object.freeze([
  'fd_not_file',
  'fd_not_file_fifo',
  'fd_nlink_0',
  'fd_nlink_2',
  'path_symlink',
  'path_not_file_dir',
  'path_not_file_fifo',
  'path_nlink_0',
  'path_nlink_2',
  'fd_drift_dev',
  'fd_drift_ino',
  'fd_drift_size',
  'fd_drift_mtime',
  'fd_drift_ctime',
  'path_drift_dev',
  'path_drift_ino',
  'path_drift_size',
  'path_drift_mtime',
  'path_drift_ctime',
  'realpath_drift_sibling',
  'realpath_drift_outside',
  'realpath_drift_case',
  'realpath_throw_enoent',
]);

function makeNestedCfgName(depth, totalLen = null) {
  const dirs = [];
  for (let i = 0; i < depth - 1; i++) dirs.push(`d${i}`);
  let leaf = 'c.cfg';
  let name = [...dirs, leaf].join('/');
  if (totalLen !== null && name.length < totalLen) {
    leaf = `${'x'.repeat(totalLen - name.length)}c.cfg`;
    name = [...dirs, leaf].join('/');
  }
  return name;
}

// ===========================================================================
// 1. lib/native-archives.js: readConfinedCfg path_too_long / path_too_deep
//    and forwarding of opts.maxPathLen / opts.maxPathDepth from loadArchivesFromCfgs
// ===========================================================================
test('W10 fuzz archives: readConfinedCfg maxPathLen & maxPathDepth boundaries + option forwarding', (t) => {
  const root = makeTempDir(t, 'w10-arch-caps-');
  writeRel(root, 'base.tre', makeTreBuffer(MIN_ARCHIVE_BYTES));

  // Default maxPathLen (260): 260 ok (multi-segment under NAME_MAX=255, actually loaded!), 261 rejected as path_too_long.
  const dirPart = 'd'.repeat(120);
  const exactDefaultLen = `${dirPart}/${'a'.repeat(DEFAULT_MAX_PATH_LEN - dirPart.length - 5)}.cfg`;
  const overDefaultLen = `${dirPart}/${'a'.repeat(DEFAULT_MAX_PATH_LEN - dirPart.length - 4)}.cfg`;
  assert.equal(exactDefaultLen.length, DEFAULT_MAX_PATH_LEN);
  assert.equal(overDefaultLen.length, DEFAULT_MAX_PATH_LEN + 1);
  writeRel(root, exactDefaultLen, '[SharedFile]\nsearchTree_00_3=base.tre\n');
  const resDefLen = loadArchivesFromCfgs(root, [exactDefaultLen, overDefaultLen]);
  assert.equal(resDefLen.archives.length, 1);
  assert.equal(resDefLen.archives[0].priority, 3);
  assert.deepEqual(
    resDefLen.rejected.map(r => [r.rawPath, r.reason, r.source]),
    [[overDefaultLen, 'path_too_long', overDefaultLen]],
  );

  // Default maxPathDepth (16): 16 segments ok (and actually loaded!), 17 rejected as path_too_deep.
  const exactDefaultDepth = makeNestedCfgName(DEFAULT_MAX_PATH_DEPTH);
  const overDefaultDepth = makeNestedCfgName(DEFAULT_MAX_PATH_DEPTH + 1);
  writeRel(root, exactDefaultDepth, '[SharedFile]\nsearchTree_00_1=base.tre\n');
  writeRel(root, overDefaultDepth, '[SharedFile]\nsearchTree_00_2=base.tre\n');
  const resDefDepth = loadArchivesFromCfgs(root, [exactDefaultDepth, overDefaultDepth]);
  assert.equal(resDefDepth.archives.length, 1);
  assert.equal(resDefDepth.archives[0].relPath, 'base.tre');
  assert.equal(resDefDepth.archives[0].priority, 1);
  assert.deepEqual(
    resDefDepth.rejected.map(r => [r.rawPath, r.reason, r.source]),
    [[overDefaultDepth, 'path_too_deep', overDefaultDepth]],
  );

  // Custom small maxPathLen & maxPathDepth forwarded through loadArchivesFromCfgs line 757.
  const customLen = 12;
  const exactCustomLen = 'abcdefgh.cfg'; // length 12
  const overCustomLen = 'abcdefghi.cfg'; // length 13
  writeRel(root, exactCustomLen, '[SharedFile]\nsearchTree_00_5=base.tre\n');
  writeRel(root, overCustomLen, '[SharedFile]\nsearchTree_00_9=base.tre\n');
  const resCustomLen = loadArchivesFromCfgs(root, [exactCustomLen, overCustomLen], { maxPathLen: customLen });
  assert.equal(resCustomLen.archives.length, 1);
  assert.equal(resCustomLen.archives[0].priority, 5);
  assert.deepEqual(
    resCustomLen.rejected.map(r => [r.rawPath, r.reason]),
    [[overCustomLen, 'path_too_long']],
  );

  // Custom maxPathDepth=3 with both POSIX and Windows backslash separators.
  const depth3Posix = 'p/q/r.cfg';
  const depth4Posix = 'p/q/r/s.cfg';
  const depth4Win = 'p\\q\\r\\s.cfg';
  writeRel(root, depth3Posix, '[SharedFile]\nsearchTree_00_7=base.tre\n');
  writeRel(root, depth4Posix, '[SharedFile]\nsearchTree_00_8=base.tre\n');
  const resCustomDepth = loadArchivesFromCfgs(root, [depth3Posix, depth4Posix, depth4Win], { maxPathDepth: 3 });
  assert.equal(resCustomDepth.archives.length, 1);
  assert.equal(resCustomDepth.archives[0].priority, 7);
  assert.deepEqual(
    resCustomDepth.rejected.map(r => [r.rawPath, r.reason]),
    [
      [depth4Posix, 'path_too_deep'],
      [depth4Win, 'path_too_deep'],
    ],
  );

  // Precedence of guards: invalid/control/NUL before path_too_long; path_too_long before absolute_cfg_path;
  // absolute_cfg_path before path_too_deep; path_too_deep before segment syntax checks.
  const resPrec = loadArchivesFromCfgs(
    root,
    [
      `${'a'.repeat(40)}\0.cfg`,
      `${'a'.repeat(40)}\n.cfg`,
      `/${'a/'.repeat(20)}c.cfg`,
      '/a/b/c/d/e.cfg',
      'a//b//c.cfg',
      'a/./b/./c.cfg',
      'a/../b/../c.cfg',
      'con/a.cfg',
    ],
    { maxPathLen: 25, maxPathDepth: 3 },
  );
  assert.deepEqual(
    resPrec.rejected.map(r => r.reason),
    [
      'invalid_cfg_name',
      'invalid_cfg_name',
      'path_too_long',
      'absolute_cfg_path',
      'path_too_deep',
      'path_too_deep',
      'path_too_deep',
      'invalid_cfg_name',
    ],
  );
});

test('W10 fuzz archives: Mulberry32 fuzz of readConfinedCfg cfgFiles names, lengths, and depths', (t) => {
  const rng = mulberry32(0x10c3a001);
  const root = makeTempDir(t, 'w10-arch-fuzz-');
  writeRel(root, 'ok.tre', makeTreBuffer(MIN_ARCHIVE_BYTES));

  const validCfgs = new Map();
  for (let i = 0; i < 6; i++) {
    const rel = makeNestedCfgName(i + 1);
    writeRel(root, rel, `[SharedFile]\nsearchTree_00_${i + 1}=ok.tre\n`);
    validCfgs.set(rel, i + 1);
  }

  for (let trial = 0; trial < 300; trial++) {
    const maxPathLen = randInt(rng, 5, 80);
    const maxPathDepth = randInt(rng, 1, 8);
    const cfgList = [];
    const expectedRejected = [];
    let anyValidLoaded = false;

    const count = randInt(rng, 1, 8);
    for (let j = 0; j < count; j++) {
      const mode = randInt(rng, 0, 9);
      let name;
      if (mode === 0) {
        name = pick(rng, [...validCfgs.keys()]);
      } else if (mode === 1) {
        name = `${'k'.repeat(maxPathLen - 4)}.cfg`;
      } else if (mode === 2) {
        name = `${'k'.repeat(maxPathLen - 3 + randInt(rng, 0, 40))}.cfg`;
      } else if (mode === 3) {
        name = makeNestedCfgName(maxPathDepth + randInt(rng, 1, 6));
      } else if (mode === 4) {
        name = makeNestedCfgName(maxPathDepth + randInt(rng, 1, 6)).replaceAll('/', '\\');
      } else if (mode === 5) {
        name = `/${'d/'.repeat(randInt(rng, 1, 6))}x.cfg`;
      } else if (mode === 6) {
        name = `a/${'..'.repeat(1)}/${'b/'.repeat(randInt(rng, 0, 6))}x.cfg`;
      } else if (mode === 7) {
        name = `sub/${'a'.repeat(randInt(rng, 1, 20))}\x07.cfg`;
      } else if (mode === 8) {
        name = pick(rng, [null, undefined, 42, '', {}, 'a\0b.cfg']);
      } else {
        name = `${'z'.repeat(randInt(rng, 1, 25))}/./c.cfg`;
      }
      cfgList.push(name);

      if (typeof name !== 'string' || !name || name.includes('\0') || /[\x00-\x1f\x7f]/.test(name)) {
        expectedRejected.push('invalid_cfg_name');
      } else if (name.length > maxPathLen) {
        expectedRejected.push('path_too_long');
      } else if (name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name)) {
        expectedRejected.push('absolute_cfg_path');
      } else if (name.replaceAll('\\', '/').split('/').length > maxPathDepth) {
        expectedRejected.push('path_too_deep');
      } else if (name.replaceAll('\\', '/').split('/').some(p => !p || p === '.' || p === '..' || p.includes('..') || p.includes(':') || p.endsWith(' ') || p.endsWith('.') || !/^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(p))) {
        expectedRejected.push('invalid_cfg_name');
      } else if (validCfgs.has(name)) {
        anyValidLoaded = true;
      }
    }

    const r1 = loadArchivesFromCfgs(root, cfgList, { maxPathLen, maxPathDepth });
    const r2 = loadArchivesFromCfgs(root, cfgList, { maxPathLen, maxPathDepth });
    assert.deepEqual(r1, r2, `trial ${trial}: non-deterministic result`);
    assert.deepEqual(
      r1.rejected.map(r => r.reason),
      expectedRejected,
      `trial ${trial}: mismatch for maxLen=${maxPathLen} maxDepth=${maxPathDepth} cfgList=${JSON.stringify(cfgList)}`,
    );
    assert.equal(r1.archives.length, anyValidLoaded ? 1 : 0, `trial ${trial}: archive load mismatch`);
  }
});

test('W10 fuzz archives: post-read guards & hardlinks on readConfinedCfg and readHeaderAndVerify', (t) => {
  const root = makeTempDir(t, 'w10-arch-post-');
  const trePath = writeRel(root, 'game.tre', makeTreBuffer(MIN_ARCHIVE_BYTES));
  const cfgPath = writeRel(root, 'client.cfg', '[SharedFile]\nsearchTree_00_1=game.tre\n');
  const cfgHardPath = writeRel(root, 'hard.cfg', '[SharedFile]\nsearchTree_00_2=game.tre\n');
  const cfgHardLink = join(root, 'hard-link.cfg');
  linkSync(cfgHardPath, cfgHardLink);

  // Real on-disk hardlink cfg rejected before reading.
  const hardRes = loadArchivesFromCfgs(root, ['hard.cfg']);
  assert.equal(hardRes.archives.length, 0);
  assert.deepEqual(hardRes.rejected.map(r => [r.rawPath, r.reason]), [['hard.cfg', 'hardlink']]);

  // Every post-read fault on client.cfg fails closed with cfg_changed (or cfg_read_failed on throw).
  for (const kind of ALL_FAULTS) {
    const spec = buildFaultSpec(kind, ORIG_LSTAT_SYNC(cfgPath, { bigint: true }), cfgPath, root);
    const { result, openCount } = withPostReadHooks(
      { targetPaths: cfgPath, ...spec },
      () => loadArchivesFromCfgs(root, ['client.cfg']),
    );
    assert.ok(openCount >= 1, `${kind}: expected cfg to be opened`);
    assert.equal(result.archives.length, 0, `${kind}: faulted cfg must not load archives`);
    const expectedReason = kind === 'realpath_throw_enoent' ? 'cfg_read_failed' : 'cfg_changed';
    assert.deepEqual(
      result.rejected.map(r => [r.rawPath, r.reason]),
      [['client.cfg', expectedReason]],
      `${kind}: unexpected rejection`,
    );
  }

  // Every post-read fault on game.tre in readHeaderAndVerify fails closed with file_changed (or read_failed on throw).
  for (const kind of ALL_FAULTS) {
    const spec = buildFaultSpec(kind, ORIG_LSTAT_SYNC(trePath, { bigint: true }), trePath, root);
    const { result, openCount } = withPostReadHooks(
      { targetPaths: trePath, ...spec },
      () => loadArchivesFromCfgs(root, ['client.cfg']),
    );
    assert.ok(openCount >= 1, `tre ${kind}: expected archive to be opened`);
    assert.equal(result.archives.length, 0, `tre ${kind}: faulted archive must not load`);
    const expectedReason = kind === 'realpath_throw_enoent' ? 'read_failed' : 'file_changed';
    assert.deepEqual(
      result.rejected.map(r => [r.relPath, r.reason]),
      [['game.tre', expectedReason]],
      `tre ${kind}: unexpected rejection`,
    );
  }

  // Genuine kernel mid-read unlink + symlink swap on client.cfg caught without mocked stats.
  const midTarget = writeRel(root, 'target.cfg', '[SharedFile]\nsearchTree_00_9=game.tre\n');
  const midCfg = writeRel(root, 'mid.cfg', '[SharedFile]\nsearchTree_00_3=game.tre\n');
  let swapped = false;
  const midOut = withPostReadHooks(
    {
      targetPaths: midCfg,
      onRead: () => {
        if (!swapped) {
          swapped = true;
          unlinkSync(midCfg);
          symlinkSync(midTarget, midCfg);
        }
      },
    },
    () => loadArchivesFromCfgs(root, ['mid.cfg']),
  );
  assert.equal(swapped, true);
  assert.equal(midOut.result.archives.length, 0);
  assert.equal(midOut.result.rejected[0].reason, 'cfg_changed');

  // Genuine kernel mid-read hardlink addition on client.cfg caught via nlink/ctimeNs.
  const midHardCfg = writeRel(root, 'mid-hard.cfg', '[SharedFile]\nsearchTree_00_4=game.tre\n');
  const midHardExtra = join(root, 'mid-hard-extra.cfg');
  let linked = false;
  const midHardOut = withPostReadHooks(
    {
      targetPaths: midHardCfg,
      onRead: () => {
        if (!linked) {
          linked = true;
          linkSync(midHardCfg, midHardExtra);
        }
      },
    },
    () => loadArchivesFromCfgs(root, ['mid-hard.cfg']),
  );
  assert.equal(linked, true);
  assert.equal(midHardOut.result.archives.length, 0);
  assert.equal(midHardOut.result.rejected[0].reason, 'cfg_changed');
});

// ===========================================================================
// 2. lib/native-loose.js: readRegularUtf8 lines 409-413, hashRegularFile,
//    path_too_long, hardlinks, realpathSync.native drift, and Mulberry32 fuzz
// ===========================================================================
test('W10 fuzz loose: readRegularUtf8 & hashRegularFile post-read fault matrix + 0-byte + Latin-1', (t) => {
  const root = makeTempDir(t, 'w10-loose-post-');
  const cfgPath = writeRel(root, 'client.cfg', '[SharedFile]\nsearchPath_00_1=override\n');
  const assetPath = writeRel(root, 'override/ui/hud.ui', '<ui>ok</ui>');
  const emptyCfg = writeRel(root, 'empty.cfg', '');
  const latinCfg = writeRel(root, 'latin.cfg', Buffer.from([0x5b, 0x53, 0x68, 0x61, 0x72, 0x65, 0x64, 0x46, 0x69, 0x6c, 0x65, 0x5d, 0x0a, 0x23, 0xff, 0xfe, 0x0a, ...Buffer.from('searchPath_00_1=override\n')]));

  // Sanity: clean Latin-1 cfg decodes and indexes hud.ui.
  const latinOk = indexLooseOverrides(root, 'source', { configFiles: ['latin.cfg'] });
  assert.equal(latinOk.files.length, 1);
  assert.equal(latinOk.files[0].name, 'ui/hud.ui');

  // Sanity: clean 0-byte cfg succeeds with 0 files and 0 rejections.
  const emptyOk = indexLooseOverrides(root, 'source', { configFiles: ['empty.cfg'] });
  assert.equal(emptyOk.files.length, 0);
  assert.equal(emptyOk.rejected.length, 0);

  // Real on-disk hardlink cfg rejected before read.
  const hardCfg = writeRel(root, 'hard.cfg', '[SharedFile]\nsearchPath_00_1=override\n');
  linkSync(hardCfg, join(root, 'hard-dup.cfg'));
  const hardRes = indexLooseOverrides(root, 'source', { configFiles: ['hard.cfg'] });
  assert.equal(hardRes.files.length, 0);
  assert.deepEqual(hardRes.rejected.map(r => [r.relPath, r.reason, r.detail]), [['hard.cfg', 'hardlink', 'config_file']]);

  // Every post-read fault on client.cfg (readRegularUtf8 lines 409-413).
  for (const kind of ALL_FAULTS) {
    const spec = buildFaultSpec(kind, ORIG_LSTAT_SYNC(cfgPath, { bigint: true }), cfgPath, root);
    const { result, openCount } = withPostReadHooks(
      { targetPaths: cfgPath, ...spec },
      () => indexLooseOverrides(root, 'source', { configFiles: ['client.cfg'] }),
    );
    assert.ok(openCount >= 1, `loose cfg ${kind}: expected open`);
    assert.equal(result.files.length, 0, `loose cfg ${kind}: faulted cfg must not index assets`);
    const expectedReason = kind === 'realpath_throw_enoent' ? 'read_error' : 'changed';
    assert.deepEqual(
      result.rejected.map(r => [r.relPath, r.reason, r.detail]),
      [['client.cfg', expectedReason, 'config_file']],
      `loose cfg ${kind}: unexpected rejection`,
    );
  }

  // 0-byte cfg MUST still execute post-read guards (no bypass when read loop runs 0 times).
  for (const kind of ['fd_not_file', 'fd_nlink_2', 'path_symlink', 'path_not_file_dir', 'realpath_drift_sibling', 'fd_drift_ctime']) {
    const spec = buildFaultSpec(kind, ORIG_LSTAT_SYNC(emptyCfg, { bigint: true }), emptyCfg, root);
    const { result, openCount } = withPostReadHooks(
      { targetPaths: emptyCfg, ...spec },
      () => indexLooseOverrides(root, 'source', { configFiles: ['empty.cfg'] }),
    );
    assert.ok(openCount >= 1, `0-byte cfg ${kind}: expected open`);
    assert.deepEqual(
      result.rejected.map(r => [r.relPath, r.reason, r.detail]),
      [['empty.cfg', 'changed', 'config_file']],
      `0-byte cfg ${kind}: post-read guard was skipped!`,
    );
  }

  // Every post-read fault on override/ui/hud.ui (hashRegularFile).
  for (const kind of ALL_FAULTS) {
    const spec = buildFaultSpec(kind, ORIG_LSTAT_SYNC(assetPath, { bigint: true }), assetPath, root);
    const { result, openCount } = withPostReadHooks(
      { targetPaths: assetPath, ...spec },
      () => indexLooseOverrides(root, 'source', { configFiles: ['client.cfg'] }),
    );
    assert.ok(openCount >= 1, `loose asset ${kind}: expected open`);
    assert.equal(result.files.length, 0, `loose asset ${kind}: faulted asset must not be admitted`);
    const expectedReason = kind === 'realpath_throw_enoent' ? 'read_error' : 'changed';
    assert.deepEqual(
      result.rejected.map(r => [r.relPath, r.reason]),
      [['override/ui/hud.ui', expectedReason]],
      `loose asset ${kind}: unexpected rejection`,
    );
  }

  // hashRegularFile extra-byte growth probe (mid-read append).
  const growOut = withPostReadHooks(
    { targetPaths: assetPath, extraReadByte: true },
    () => indexLooseOverrides(root, 'source', { configFiles: ['client.cfg'] }),
  );
  assert.equal(growOut.result.files.length, 0);
  assert.deepEqual(growOut.result.rejected.map(r => [r.relPath, r.reason]), [['override/ui/hud.ui', 'changed']]);

  // Loose path_too_long boundary (MAX_PATH_LENGTH = 260, strict `< 260`), using 2 segments under NAME_MAX=255.
  const looseDir = 'l'.repeat(120);
  const cfg259 = `${looseDir}/${'c'.repeat(259 - looseDir.length - 5)}.cfg`;
  const cfg260 = `${looseDir}/${'c'.repeat(260 - looseDir.length - 5)}.cfg`;
  assert.equal(cfg259.length, 259);
  assert.equal(cfg260.length, 260);
  writeRel(root, cfg259, '[SharedFile]\nsearchPath_00_1=override\n');
  const lenRes = indexLooseOverrides(root, 'source', { configFiles: [cfg259, cfg260] });
  assert.equal(lenRes.files.length, 1);
  assert.equal(lenRes.files[0].name, 'ui/hud.ui');
  assert.deepEqual(
    lenRes.rejected.map(r => [r.relPath, r.reason, r.detail]),
    [[cfg260, 'path_too_long', 'config_file']],
  );

  // Genuine kernel mid-read symlink swap on client.cfg caught without mocked stats.
  const decoyCfg = writeRel(root, 'decoy.cfg', '[SharedFile]\nsearchPath_00_9=override\n');
  const midCfg = writeRel(root, 'mid-loose.cfg', '[SharedFile]\nsearchPath_00_1=override\n');
  let didSwap = false;
  const midRes = withPostReadHooks(
    {
      targetPaths: midCfg,
      onRead: () => {
        if (!didSwap) {
          didSwap = true;
          unlinkSync(midCfg);
          symlinkSync(decoyCfg, midCfg);
        }
      },
    },
    () => indexLooseOverrides(root, 'source', { configFiles: ['mid-loose.cfg'] }),
  );
  assert.equal(didSwap, true);
  assert.equal(midRes.result.files.length, 0);
  assert.equal(midRes.result.rejected[0].reason, 'changed');
});

test('W10 fuzz loose: Mulberry32 combined post-read fault & edition fuzz', (t) => {
  const rng = mulberry32(0x10c3b002);
  const root = makeTempDir(t, 'w10-loose-fuzz-');
  const editions = ['historical', 'source'];
  const cfgs = {
    'c_ok.cfg': '[SharedFile]\nsearchPath_00_1=ov\n',
    'c_empty.cfg': '',
    'c_lat.cfg': Buffer.from([0x5b, 0x53, 0x68, 0x61, 0x72, 0x65, 0x64, 0x46, 0x69, 0x6c, 0x65, 0x5d, 0x0a, 0x3b, 0x80, 0xfe, 0x0a, ...Buffer.from('searchPath_00_2=ov\n')]),
  };
  const cfgPaths = new Map();
  for (const [name, content] of Object.entries(cfgs)) {
    cfgPaths.set(name, writeRel(root, name, content));
  }
  writeRel(root, 'ov/textures/a.dds', 'DDSDATA1');
  writeRel(root, 'ov/ui/b.ui', '<ui/>');

  for (let trial = 0; trial < 160; trial++) {
    const edition = pick(rng, editions);
    const cfgName = pick(rng, Object.keys(cfgs));
    const cfgPath = cfgPaths.get(cfgName);
    const injectFault = rng() < 0.8;
    const faultCount = injectFault ? randInt(rng, 1, 3) : 0;

    let fdOverride = null;
    let pathOverride = null;
    let rpOverride = null;
    let expectThrow = false;

    for (let k = 0; k < faultCount; k++) {
      const f = pick(rng, ALL_FAULTS);
      const spec = buildFaultSpec(f, ORIG_LSTAT_SYNC(cfgPath, { bigint: true }), cfgPath, root);
      if (spec.fdAfterStat && !fdOverride) fdOverride = spec.fdAfterStat;
      if (spec.pathAfterStat && !pathOverride) pathOverride = spec.pathAfterStat;
      if (spec.realpathAfter && !rpOverride) {
        rpOverride = spec.realpathAfter;
        if (f === 'realpath_throw_enoent') expectThrow = true;
      }
    }

    const activeFault = Boolean(fdOverride || pathOverride || rpOverride);
    const { result } = withPostReadHooks(
      {
        targetPaths: cfgPath,
        fdAfterStat: fdOverride,
        pathAfterStat: pathOverride,
        realpathAfter: rpOverride,
      },
      () => indexLooseOverrides(root, edition, { configFiles: [cfgName] }),
    );

    if (activeFault) {
      assert.equal(result.files.length, 0, `trial ${trial}: faulted ${cfgName} admitted files`);
      assert.equal(result.rejected.length, 1, `trial ${trial}: expected 1 rejection`);
      assert.equal(result.rejected[0].relPath, cfgName);
      assert.equal(result.rejected[0].detail, 'config_file');
      const allowed = expectThrow ? ['changed', 'read_error'] : ['changed'];
      assert.ok(allowed.includes(result.rejected[0].reason), `trial ${trial}: got ${result.rejected[0].reason}`);
    } else if (cfgName === 'c_empty.cfg') {
      assert.equal(result.files.length, 0);
      assert.equal(result.rejected.length, 0);
    } else {
      assert.equal(result.files.length, 2, `trial ${trial}: clean ${cfgName} should index 2 assets`);
      assert.equal(result.rejected.length, 0);
    }
  }
});

// ===========================================================================
// 3. lib/native-cfg-includes.js: readConfinedFile lines 326-330,
//    rejectHardlinks true/false, post-read !isFile()/symlink/drift, fuzz
// ===========================================================================
test('W10 fuzz cfg-includes: readConfinedFile post-read fault matrix & rejectHardlinks semantics', (t) => {
  const root = makeTempDir(t, 'w10-cfginc-post-');
  const seedPath = writeRel(root, 'seed.cfg', '.include "child.inc"\n');
  const childPath = writeRel(root, 'child.inc', '.include "leaf.inc"\n');
  const leafPath = writeRel(root, 'leaf.inc', 'ok=1\n');
  const emptyPath = writeRel(root, 'empty.cfg', '');

  // Real hardlink pair for rejectHardlinks: true vs false.
  const hardSeedPath = writeRel(root, 'hard-seed.cfg', '.include "hard-child.inc"\n');
  const hardChildPath = writeRel(root, 'hard-child.inc', 'v=2\n');
  linkSync(hardSeedPath, join(root, 'hard-seed-link.cfg'));
  linkSync(hardChildPath, join(root, 'hard-child-link.inc'));

  // Default (rejectHardlinks: true) rejects hardlinked seed immediately.
  const rejHardDefault = discoverCfgIncludes(root, { seeds: ['hard-seed.cfg'] });
  assert.equal(rejHardDefault.files.length, 0);
  assert.deepEqual(rejHardDefault.rejected.map(r => [r.relPath, r.reason]), [['hard-seed.cfg', 'hardlink']]);

  // rejectHardlinks: false admits hardlinked seed and child.
  const allowHard = discoverCfgIncludes(root, { seeds: ['hard-seed.cfg'], rejectHardlinks: false });
  assert.deepEqual(allowHard.files.map(f => f.relPath), ['hard-seed.cfg', 'hard-child.inc']);
  assert.equal(allowHard.rejected.length, 0);

  // Every post-read fault on child.inc with rejectHardlinks: true fails closed & halts recursion into leaf.inc.
  for (const kind of ALL_FAULTS) {
    const spec = buildFaultSpec(kind, ORIG_LSTAT_SYNC(childPath, { bigint: true }), childPath, root);
    const { result, openCount } = withPostReadHooks(
      { targetPaths: childPath, ...spec },
      () => discoverCfgIncludes(root, { seeds: ['seed.cfg'], rejectHardlinks: true }),
    );
    assert.ok(openCount >= 1, `cfg-inc ${kind}: expected child open`);
    assert.deepEqual(result.files.map(f => f.relPath), ['seed.cfg'], `cfg-inc ${kind}: faulted child or leaf leaked`);
    assert.deepEqual(result.rejected.map(r => [r.relPath, r.reason]), [['child.inc', 'changed']], `cfg-inc ${kind}`);
  }

  // With rejectHardlinks: false, post-read nlink=2n (no stamp change) IS admitted,
  // while !isFile(), symlink, stamp drift, and realpathSync.native drift STILL reject with 'changed'!
  const nonNlinkFaults = ALL_FAULTS.filter(k => !k.includes('nlink'));
  for (const kind of nonNlinkFaults) {
    const spec = buildFaultSpec(kind, ORIG_LSTAT_SYNC(hardChildPath, { bigint: true }), hardChildPath, root);
    const { result } = withPostReadHooks(
      { targetPaths: hardChildPath, ...spec },
      () => discoverCfgIncludes(root, { seeds: ['hard-seed.cfg'], rejectHardlinks: false }),
    );
    assert.deepEqual(result.files.map(f => f.relPath), ['hard-seed.cfg'], `rejectHardlinks=false ${kind}`);
    assert.deepEqual(result.rejected.map(r => [r.relPath, r.reason]), [['hard-child.inc', 'changed']], `rejectHardlinks=false ${kind}`);
  }

  // Confirm post-read nlink=2n flip (synthetic unchanged stamp): rejected if rejectHardlinks=true, admitted if false.
  const nlinkFlipTrue = withPostReadHooks(
    { targetPaths: childPath, fdAfterStat: (_fd, _p, st) => cloneStat(st, { nlink: 2n }) },
    () => discoverCfgIncludes(root, { seeds: ['seed.cfg'], rejectHardlinks: true }),
  );
  assert.deepEqual(nlinkFlipTrue.result.rejected.map(r => [r.relPath, r.reason]), [['child.inc', 'changed']]);
  assert.deepEqual(nlinkFlipTrue.result.files.map(f => f.relPath), ['seed.cfg']);

  const nlinkFlipFalse = withPostReadHooks(
    { targetPaths: childPath, fdAfterStat: (_fd, _p, st) => cloneStat(st, { nlink: 2n }) },
    () => discoverCfgIncludes(root, { seeds: ['seed.cfg'], rejectHardlinks: false }),
  );
  assert.equal(nlinkFlipFalse.result.rejected.length, 0);
  assert.deepEqual(nlinkFlipFalse.result.files.map(f => f.relPath), ['seed.cfg', 'child.inc', 'leaf.inc']);

  // Confirm post-read pathAfter nlink=2n flip: rejected if rejectHardlinks=true, admitted if false.
  const pathNlinkTrue = withPostReadHooks(
    { targetPaths: childPath, pathAfterStat: (_p, st) => cloneStat(st, { nlink: 2n }) },
    () => discoverCfgIncludes(root, { seeds: ['seed.cfg'], rejectHardlinks: true }),
  );
  assert.deepEqual(pathNlinkTrue.result.rejected.map(r => [r.relPath, r.reason]), [['child.inc', 'changed']]);

  const pathNlinkFalse = withPostReadHooks(
    { targetPaths: childPath, pathAfterStat: (_p, st) => cloneStat(st, { nlink: 2n }) },
    () => discoverCfgIncludes(root, { seeds: ['seed.cfg'], rejectHardlinks: false }),
  );
  assert.equal(pathNlinkFalse.result.rejected.length, 0);
  assert.deepEqual(pathNlinkFalse.result.files.map(f => f.relPath), ['seed.cfg', 'child.inc', 'leaf.inc']);

  // 0-byte cfg still runs post-read guards (no bypass).
  for (const kind of ['fd_not_file', 'fd_nlink_0', 'path_symlink', 'path_not_file_fifo', 'realpath_drift_outside', 'path_drift_ino']) {
    const spec = buildFaultSpec(kind, ORIG_LSTAT_SYNC(emptyPath, { bigint: true }), emptyPath, root);
    const { result, openCount } = withPostReadHooks(
      { targetPaths: emptyPath, ...spec },
      () => discoverCfgIncludes(root, { seeds: ['empty.cfg'], rejectHardlinks: true }),
    );
    assert.ok(openCount >= 1, `0-byte cfg-inc ${kind}: expected open`);
    assert.equal(result.files.length, 0, `0-byte cfg-inc ${kind}: guard skipped!`);
    assert.deepEqual(result.rejected.map(r => [r.relPath, r.reason]), [['empty.cfg', 'changed']]);
  }

  // Genuine kernel mid-read unlink + symlink swap on leaf.inc caught cleanly.
  const decoy = writeRel(root, 'decoy.inc', 'evil=1\n');
  const midLeaf = writeRel(root, 'mid-leaf.inc', 'good=1\n');
  const midSeed = writeRel(root, 'mid-seed.cfg', '.include "mid-leaf.inc"\n');
  let swapped = false;
  const midSwap = withPostReadHooks(
    {
      targetPaths: midLeaf,
      onRead: () => {
        if (!swapped) {
          swapped = true;
          unlinkSync(midLeaf);
          symlinkSync(decoy, midLeaf);
        }
      },
    },
    () => discoverCfgIncludes(root, { seeds: ['mid-seed.cfg'] }),
  );
  assert.equal(swapped, true);
  assert.deepEqual(midSwap.result.files.map(f => f.relPath), ['mid-seed.cfg']);
  assert.deepEqual(midSwap.result.rejected.map(r => [r.relPath, r.reason]), [['mid-leaf.inc', 'changed']]);

  // Real kernel mid-read linkSync on leaf.inc caught EVEN with rejectHardlinks: false because ctimeNs shifts!
  const midLinkLeaf = writeRel(root, 'mid-link-leaf.inc', 'good=1\n');
  const midLinkSeed = writeRel(root, 'mid-link-seed.cfg', '.include "mid-link-leaf.inc"\n');
  const midLinkExtra = join(root, 'mid-link-extra.inc');
  let linked = false;
  const midLinkOut = withPostReadHooks(
    {
      targetPaths: midLinkLeaf,
      onRead: () => {
        if (!linked) {
          linked = true;
          linkSync(midLinkLeaf, midLinkExtra);
        }
      },
    },
    () => discoverCfgIncludes(root, { seeds: ['mid-link-seed.cfg'], rejectHardlinks: false }),
  );
  assert.equal(linked, true);
  // Real OS linkSync always bumps ctimeNs on Linux tmpfs/ext4 (verified deterministically).
  assert.deepEqual(midLinkOut.result.rejected.map(r => [r.relPath, r.reason]), [['mid-link-leaf.inc', 'changed']]);
  assert.deepEqual(midLinkOut.result.files.map(f => f.relPath), ['mid-link-seed.cfg']);

  // Confirm unused helper constant doesn't drift.
  assert.equal(STAMP_FIELDS.length, 5);
  assert.ok(seedPath && leafPath);
});

test('W10 fuzz cfg-includes: Mulberry32 include-graph fuzz with hardlinks & post-read faults', (t) => {
  const rng = mulberry32(0x10c3c003);
  const root = makeTempDir(t, 'w10-cfginc-fuzz-');

  // Create a 6-node include graph where nodes 2 and 4 are real hardlinks.
  const nodes = [
    { rel: 'n0.cfg', content: '.include "n1.inc"\n.include "n2.inc"\n', hard: false },
    { rel: 'n1.inc', content: '.include "n3.inc"\n', hard: false },
    { rel: 'n2.inc', content: '.include "n4.inc"\n', hard: true },
    { rel: 'n3.inc', content: '', hard: false }, // 0-byte leaf
    { rel: 'n4.inc', content: '.include "n5.inc"\n', hard: true },
    { rel: 'n5.inc', content: 'done=1\n', hard: false },
  ];
  const nodePaths = new Map();
  for (const n of nodes) {
    const p = writeRel(root, n.rel, n.content);
    nodePaths.set(n.rel, p);
    if (n.hard) linkSync(p, join(root, `extra_${n.rel}`));
  }

  for (let trial = 0; trial < 180; trial++) {
    const rejectHardlinks = rng() < 0.5;
    const maxDepth = randInt(rng, 0, 6);
    const targetNode = pick(rng, nodes);
    const targetPath = nodePaths.get(targetNode.rel);
    const injectFault = rng() < 0.75;
    const faultKind = injectFault ? pick(rng, ALL_FAULTS) : null;
    const spec = faultKind ? buildFaultSpec(faultKind, ORIG_LSTAT_SYNC(targetPath, { bigint: true }), targetPath, root) : {};

    const { result } = withPostReadHooks(
      { targetPaths: targetPath, ...spec },
      () => discoverCfgIncludes(root, { seeds: ['n0.cfg'], rejectHardlinks, maxDepth }),
    );

    // Determinism check when no fault is injected.
    if (!faultKind) {
      const repeat = discoverCfgIncludes(root, { seeds: ['n0.cfg'], rejectHardlinks, maxDepth });
      assert.deepEqual(result, repeat, `trial ${trial}: non-deterministic clean run`);
    }

    // Invariant 1: If rejectHardlinks is true, NO hardlinked node is ever admitted.
    if (rejectHardlinks) {
      for (const f of result.files) {
        const meta = nodes.find(n => n.rel === f.relPath);
        assert.equal(meta.hard, false, `trial ${trial}: hardlink ${f.relPath} leaked with rejectHardlinks=true`);
      }
    }

    // Invariant 2: If a non-nlink fault (or nlink fault under rejectHardlinks=true) hits a reachable node,
    // that node MUST NOT appear in result.files.
    if (faultKind) {
      const isNlinkFault = faultKind.includes('nlink');
      const mustReject = !isNlinkFault || rejectHardlinks;
      if (mustReject) {
        assert.equal(
          result.files.some(f => f.relPath === targetNode.rel),
          false,
          `trial ${trial}: faulted ${targetNode.rel} (${faultKind}, rejectHardlinks=${rejectHardlinks}) leaked into files`,
        );
      }
    }

    // Invariant 3: No file exceeds maxDepth (n0=0, n1/n2=1, n3/n4=2, n5=3).
    const depthOf = { 'n0.cfg': 0, 'n1.inc': 1, 'n2.inc': 1, 'n3.inc': 2, 'n4.inc': 2, 'n5.inc': 3 };
    for (const f of result.files) {
      assert.ok(depthOf[f.relPath] <= maxDepth, `trial ${trial}: ${f.relPath} exceeded maxDepth=${maxDepth}`);
    }

    // Invariant 4: Every admitted file has a valid 64-char sha256 hex digest.
    for (const f of result.files) {
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
    }
  }
});

test('W10 fuzz cfg-includes: win32 pre-read sameRealPath admits NTFS case diff, rejects symlinks, and post-read realpath_drift_case still rejects', (t) => {
  const root = makeTempDir(t, 'w10-cfginc-win32-');
  const seedPath = writeRel(root, 'seed.cfg', '.include "child.inc"\n');
  const childPath = writeRel(root, 'child.inc', 'ok=1\n');
  const realSub = join(root, 'realsub');
  mkdirSync(realSub);
  writeRel(root, 'realsub/nested.inc', 'x=1\n');
  const symSub = join(root, 'symsub');
  symlinkSync(realSub, symSub, 'dir');
  writeRel(root, 'symseed.cfg', '.include "symsub/nested.inc"\n');

  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const upperBase = p => join(dirname(p), basename(p).toUpperCase());
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    // Consistent NTFS case difference pre- and post-read succeeds on real files.
    Object.defineProperty(realpathSync, 'native', {
      value(p, opts) {
        if (p === seedPath || p === childPath) return upperBase(p);
        return ORIG_REALPATH_NATIVE.call(this, p, opts);
      },
      configurable: true,
      writable: true,
    });
    const ok = discoverCfgIncludes(root, { seeds: ['seed.cfg'] });
    assert.deepEqual(ok.files.map(f => f.relPath), ['seed.cfg', 'child.inc']);
    assert.equal(ok.rejected.length, 0);

    // Symlinked intermediate dir is still rejected.
    const symRes = discoverCfgIncludes(root, { seeds: ['symseed.cfg'] });
    assert.deepEqual(symRes.rejected.map(r => [r.relPath, r.reason]), [['symsub/nested.inc', 'symlink']]);
    Object.defineProperty(realpathSync, 'native', ORIG_REALPATH_NATIVE_DESC);

    // Post-read realpath_drift_case MUST still fail closed with 'changed' even on win32.
    const spec = buildFaultSpec('realpath_drift_case', ORIG_LSTAT_SYNC(childPath, { bigint: true }), childPath, root);
    const { result } = withPostReadHooks(
      { targetPaths: childPath, ...spec },
      () => discoverCfgIncludes(root, { seeds: ['seed.cfg'] }),
    );
    assert.deepEqual(result.files.map(f => f.relPath), ['seed.cfg']);
    assert.deepEqual(result.rejected.map(r => [r.relPath, r.reason]), [['child.inc', 'changed']]);
  } finally {
    Object.defineProperty(realpathSync, 'native', ORIG_REALPATH_NATIVE_DESC);
    Object.defineProperty(process, 'platform', origPlatform);
  }
});

test('W10 fuzz cfg-includes: win32 activeRealSet reports case-aliased cycles without false cycles on case-aliased diamonds', (t) => {
  const root = makeTempDir(t, 'w10-cfginc-realcycle-');
  const aLower = writeRel(root, 'a.cfg', '.include "b.cfg"\n');
  writeRel(root, 'b.cfg', '.include "A.CFG"\n');
  const aUpper = writeRel(root, 'A.CFG', '.include "b.cfg"\n');

  const selfLower = writeRel(root, 'self.cfg', '.include "SELF.CFG"\n');
  const selfUpper = writeRel(root, 'SELF.CFG', '.include "SELF.CFG"\n');

  writeRel(root, 'diamond.cfg', '.include "x.cfg"\n.include "y.cfg"\n');
  writeRel(root, 'x.cfg', '.include "shared.inc"\n');
  writeRel(root, 'y.cfg', '.include "SHARED.INC"\n');
  const sharedLower = writeRel(root, 'shared.inc', 'ok=1\n');
  const sharedUpper = writeRel(root, 'SHARED.INC', 'ok=1\n');

  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    Object.defineProperty(realpathSync, 'native', {
      value(p, opts) {
        if (p === aUpper) return aLower;
        if (p === selfUpper) return selfLower;
        if (p === sharedUpper) return sharedLower;
        return ORIG_REALPATH_NATIVE.call(this, p, opts);
      },
      configurable: true,
      writable: true,
    });

    // Mutual case-aliased cycle a.cfg -> b.cfg -> A.CFG is reported in cycles.
    const mutual = discoverCfgIncludes(root, { seeds: ['a.cfg'] });
    assert.deepEqual(mutual.files.map(f => f.relPath), ['a.cfg', 'b.cfg']);
    assert.deepEqual(mutual.cycles, [
      { relPath: 'A.CFG', includedBy: 'b.cfg', stack: ['a.cfg', 'b.cfg', 'A.CFG'] },
    ]);
    assert.equal(mutual.rejected.length, 0);

    // Self case-aliased cycle self.cfg -> SELF.CFG is reported in cycles.
    const selfRes = discoverCfgIncludes(root, { seeds: ['self.cfg'] });
    assert.deepEqual(selfRes.files.map(f => f.relPath), ['self.cfg']);
    assert.deepEqual(selfRes.cycles, [
      { relPath: 'SELF.CFG', includedBy: 'self.cfg', stack: ['self.cfg', 'SELF.CFG'] },
    ]);

    // Non-cycle case-aliased diamond deduplicates cleanly without false cycles.
    const diamond = discoverCfgIncludes(root, { seeds: ['diamond.cfg'] });
    assert.deepEqual(diamond.files.map(f => f.relPath), ['diamond.cfg', 'x.cfg', 'shared.inc', 'y.cfg']);
    assert.deepEqual(diamond.cycles, []);
    assert.equal(diamond.rejected.length, 0);
  } finally {
    Object.defineProperty(realpathSync, 'native', ORIG_REALPATH_NATIVE_DESC);
    Object.defineProperty(process, 'platform', origPlatform);
  }
});

test('W10 fuzz loose: win32 pre-read sameRealPath admits NTFS case diff, rejects symlinks, and post-read realpath_drift_case still rejects', (t) => {
  const root = makeTempDir(t, 'w10-loose-win32-');
  const cfgPath = writeRel(root, 'client.cfg', '[SharedFile]\nsearchPath_00_1=override\n');
  const assetPath = writeRel(root, 'override/ui/hud.ui', '<ui>ntfs</ui>');
  const overrideDir = join(root, 'override');
  const uiDir = join(root, 'override', 'ui');
  const symDir = join(root, 'symov');
  symlinkSync(overrideDir, symDir, 'dir');

  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const upperBase = p => join(dirname(p), basename(p).toUpperCase());
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    // Consistent NTFS case difference pre- and post-read succeeds for cfg, dirs, and asset.
    Object.defineProperty(realpathSync, 'native', {
      value(p, opts) {
        if (p === cfgPath || p === overrideDir || p === uiDir || p === assetPath) return upperBase(p);
        return ORIG_REALPATH_NATIVE.call(this, p, opts);
      },
      configurable: true,
      writable: true,
    });
    const ok = indexLooseOverrides(root, 'source', { configFiles: ['client.cfg'] });
    assert.deepEqual(ok.files.map(f => f.name), ['ui/hud.ui']);
    assert.equal(ok.rejected.length, 0);

    // Symlinked mount dir is still rejected on win32.
    const symRes = indexLooseOverrides(root, 'source', { configText: '', roots: ['symov'] });
    assert.equal(symRes.files.length, 0);
    assert.deepEqual(symRes.rejected.map(r => [r.relPath, r.reason]), [['symov', 'symlink']]);
    Object.defineProperty(realpathSync, 'native', ORIG_REALPATH_NATIVE_DESC);

    // Post-read realpath_drift_case MUST still fail closed with 'changed' even on win32 (cfg & asset).
    const cfgSpec = buildFaultSpec('realpath_drift_case', ORIG_LSTAT_SYNC(cfgPath, { bigint: true }), cfgPath, root);
    const cfgDrift = withPostReadHooks(
      { targetPaths: cfgPath, ...cfgSpec },
      () => indexLooseOverrides(root, 'source', { configFiles: ['client.cfg'] }),
    );
    assert.equal(cfgDrift.result.files.length, 0);
    assert.deepEqual(cfgDrift.result.rejected.map(r => [r.relPath, r.reason]), [['client.cfg', 'changed']]);

    const assetSpec = buildFaultSpec('realpath_drift_case', ORIG_LSTAT_SYNC(assetPath, { bigint: true }), assetPath, root);
    const assetDrift = withPostReadHooks(
      { targetPaths: assetPath, ...assetSpec },
      () => indexLooseOverrides(root, 'source', { configFiles: ['client.cfg'] }),
    );
    assert.equal(assetDrift.result.files.length, 0);
    assert.deepEqual(assetDrift.result.rejected.map(r => [r.relPath, r.reason]), [['override/ui/hud.ui', 'changed']]);
  } finally {
    Object.defineProperty(realpathSync, 'native', ORIG_REALPATH_NATIVE_DESC);
    Object.defineProperty(process, 'platform', origPlatform);
  }
});
