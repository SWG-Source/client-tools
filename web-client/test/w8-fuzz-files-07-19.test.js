import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_TOTAL_BYTES,
  normalizeProfilePath,
  copyToOwnedArrayBuffer,
  planProfileImport,
  applyProfileImport,
} from '../public/native/profile-import.mjs';
import {
  USER_FILE_CATEGORIES,
  DEFAULT_PREVIEW_MAX_BYTES,
  DEFAULT_PREVIEW_MAX_CHARS,
  normalizeUserFilePath,
  toAbsoluteUserFilePath,
  categorizeUserFile,
  mimeTypeForUserFile,
  sanitizeDownloadName,
  toSafeBytes,
  listUserFiles,
  previewUserFile,
  readUserFilePreview,
  downloadUserFileBytes,
  downloadUserFile,
  createUserFilesView,
} from '../public/native/user-files.mjs';

const enc = new TextEncoder();

// Deterministic Mulberry32 PRNG (no Math.random).
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function detachBuffer(ab) {
  if (typeof ab.transfer === 'function') {
    return ab.transfer();
  }
  return structuredClone(ab, { transfer: [ab] });
}

function makeDetachedVariants(size = 8) {
  const ab1 = new ArrayBuffer(size);
  if (size > 0) new Uint8Array(ab1).fill(0x41);
  detachBuffer(ab1);

  const ab2 = new ArrayBuffer(size);
  const u8 = new Uint8Array(ab2);
  if (size > 0) u8.fill(0x42);
  detachBuffer(ab2);

  const ab3 = new ArrayBuffer(size);
  const i8 = new Int8Array(ab3);
  detachBuffer(ab3);

  const ab4 = new ArrayBuffer(size);
  const i16 = new Int16Array(ab4);
  detachBuffer(ab4);

  const ab5 = new ArrayBuffer(size);
  const dv = new DataView(ab5);
  detachBuffer(ab5);

  const ab6 = new ArrayBuffer(Math.max(size, 8));
  const offsetView = new Uint8Array(ab6, 2, Math.min(4, Math.max(size - 2, 0)));
  detachBuffer(ab6);

  return [
    ['ArrayBuffer', ab1],
    ['Uint8Array', u8],
    ['Int8Array', i8],
    ['Int16Array', i16],
    ['DataView', dv],
    ['offset Uint8Array', offsetView],
  ];
}

function makeMemoryFs({
  onWrite = null,
  onFileWritten = null,
  onAnalyzePath = null,
  stat = null,
  omitStat = false,
  flush = null,
} = {}) {
  const dirs = new Set(['/']);
  const files = new Map();

  function makeErrno(code, errno, msg) {
    const err = new Error(msg || code);
    err.code = code;
    err.errno = errno;
    return err;
  }

  const fs = {
    mkdir(path) {
      if (dirs.has(path) || files.has(path)) {
        throw makeErrno('EEXIST', 20, `Exists: ${path}`);
      }
      dirs.add(path);
    },
    writeFile(path, data) {
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      const prev = files.get(path);
      files.set(path, { bytes: copy, mtimeMs: prev?.mtimeMs ?? 1000 });
      if (onWrite) onWrite(path, data);
    },
    utime(path, _atime, mtime) {
      const prev = files.get(path);
      if (prev) prev.mtimeMs = mtime;
    },
    isDir(mode) {
      return (mode & 0o170000) === 0o040000;
    },
    analyzePath(path) {
      if (onAnalyzePath) {
        const res = onAnalyzePath(path);
        if (res !== undefined) return res;
      }
      if (dirs.has(path)) return { exists: true, object: { timestamp: 0 } };
      const entry = files.get(path);
      if (!entry) return { exists: false };
      return { exists: true, object: { timestamp: entry.mtimeMs, usedBytes: entry.bytes.byteLength } };
    },
  };

  if (!omitStat) {
    fs.stat = stat ?? ((path) => {
      if (dirs.has(path)) return { size: 0, mode: 0o040755, mtime: new Date(0) };
      const entry = files.get(path);
      if (!entry) throw makeErrno('ENOENT', 44, `ENOENT: ${path}`);
      return { size: entry.bytes.byteLength, mode: 0o100644, mtime: new Date(entry.mtimeMs) };
    });
  }
  if (onFileWritten) fs.onFileWritten = onFileWritten;
  if (flush) fs.flush = flush;

  return {
    fs,
    dirs,
    files,
    seedFile(path, content, mtimeMs) {
      const parts = path.split('/').filter(Boolean);
      let cur = '';
      for (let i = 0; i < parts.length - 1; i++) {
        cur += '/' + parts[i];
        dirs.add(cur);
      }
      const bytes = typeof content === 'string' ? enc.encode(content) : new Uint8Array(content);
      files.set(path, { bytes, mtimeMs });
    },
  };
}

function makeDescriptor(relPath, content, { lastModified = 2000, size, readHook, extra = {} } = {}) {
  const bytes = typeof content === 'string'
    ? enc.encode(content)
    : (content instanceof Uint8Array ? content : new Uint8Array(content));
  let reads = 0;
  return {
    name: relPath.split(/[\\/]/).pop(),
    webkitRelativePath: relPath,
    size: size ?? bytes.byteLength,
    lastModified,
    async arrayBuffer() {
      reads++;
      if (readHook) await readHook(reads);
      const ab = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(ab).set(bytes);
      return ab;
    },
    getReadCount() {
      return reads;
    },
    ...extra,
  };
}

function makeStrictFakeElement(tag, { omitReplaceChildren = false, omitRemove = false } = {}) {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    type: '',
    textContent: '',
    href: '',
    download: '',
    rel: '',
    hidden: false,
    disabled: false,
    style: {},
    children: [],
    parentNode: null,
    set innerHTML(_v) { throw new Error('innerHTML sink forbidden'); },
    set outerHTML(_v) { throw new Error('outerHTML sink forbidden'); },
    insertAdjacentHTML() { throw new Error('insertAdjacentHTML sink forbidden'); },
    setAttribute(name, value) { attrs.set(String(name), String(value)); },
    getAttribute(name) { return attrs.has(String(name)) ? attrs.get(String(name)) : null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return type ? (listeners.get(type)?.size ?? 0) : [...listeners.values()].reduce((s, set) => s + set.size, 0);
    },
    dispatchEvent(type, extra = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({ type, target: el, ...extra });
      }
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) {
        el.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    click() {
      el.clicked = (el.clicked ?? 0) + 1;
      el.dispatchEvent('click');
    },
    get firstChild() {
      return el.children[0] ?? null;
    },
    queryAll(predicate, out = []) {
      if (predicate(el)) out.push(el);
      for (const child of el.children) child.queryAll(predicate, out);
      return out;
    },
  };

  if (!omitReplaceChildren) {
    el.replaceChildren = (...next) => {
      for (const old of el.children) old.parentNode = null;
      el.children = [];
      for (const node of next) el.appendChild(node);
    };
  }
  if (!omitRemove) {
    el.remove = () => {
      if (el.parentNode) el.parentNode.removeChild(el);
    };
  }
  return el;
}

function makeStrictFakeDom({ omitReplaceChildren = false, omitRemove = false } = {}) {
  const created = [];
  const clicks = [];
  const blobs = [];
  const revoked = [];
  const doc = {
    write() { throw new Error('document.write sink forbidden'); },
    body: {
      appendChild() { throw new Error('must not append overlays to document.body'); },
    },
    createElement(tag) {
      const el = makeStrictFakeElement(tag, { omitReplaceChildren, omitRemove });
      const origClick = el.click.bind(el);
      el.click = () => {
        if (el.tagName === 'A') {
          clicks.push({
            href: el.href,
            download: el.download,
            rel: el.rel,
            hidden: el.hidden,
            display: el.style?.display ?? '',
            parentNode: el.parentNode,
          });
        }
        origClick();
      };
      created.push(el);
      return el;
    },
  };
  const url = {
    createObjectURL(blob) {
      const id = `blob:fuzz/${blobs.length}`;
      blobs.push({ id, blob });
      return id;
    },
    revokeObjectURL(id) {
      revoked.push(id);
    },
  };
  class FakeBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = options?.type ?? '';
      this.size = parts.reduce((sum, p) => sum + p.byteLength, 0);
    }
  }
  return { doc, url, Blob: FakeBlob, created, clicks, blobs, revoked };
}

function makeFakeUserFs(files) {
  const map = new Map();
  for (const [path, data, mtime = 1700000000000] of files) {
    const bytes = data instanceof Uint8Array || ArrayBuffer.isView(data) || data instanceof ArrayBuffer
      ? data
      : enc.encode(String(data));
    const byteLength = (() => {
      try {
        if (bytes instanceof ArrayBuffer) return bytes.detached ? 0 : bytes.byteLength;
        return bytes.buffer?.detached ? 0 : bytes.byteLength;
      } catch {
        return 0;
      }
    })();
    map.set(path.toLowerCase(), { path, bytes, size: byteLength, mtime });
  }
  return {
    map,
    userFs: {
      list(prefix = '') {
        const lower = String(prefix).toLowerCase();
        const out = [];
        for (const entry of map.values()) {
          if (entry.path.toLowerCase().startsWith(lower)) {
            out.push({ path: entry.path, size: entry.size, mtime: entry.mtime });
          }
        }
        return out;
      },
      readFile(path) {
        const entry = map.get(String(path).toLowerCase());
        if (!entry) throw new Error(`ENOENT: ${path}`);
        return entry.bytes;
      },
    },
  };
}

// ============================================================================
// FILES-07: lib/native-profile-import.js
// ============================================================================

test('FILES-07: detached-buffer byteLength accounting across multi-file batch enforces maxTotalBytes', async (t) => {
  const optionSeen = [];
  const targetSeen = [];
  let detachedInWrite = 0;

  const mem = makeMemoryFs({
    onWrite: (_path, data) => {
      // Simulate worker transfer detaching the buffer passed to writeFile.
      detachBuffer(data.buffer);
      if (data.buffer.detached) detachedInWrite++;
      assert.equal(data.byteLength, 0);
    },
    onFileWritten: (path, data) => {
      targetSeen.push([path, data.byteLength]);
      detachBuffer(data.buffer);
    },
  });

  const detachedOnRead = {
    name: 'bad_detached.txt',
    webkitRelativePath: 'profiles/alice/bad_detached.txt',
    size: 2,
    lastModified: 1000,
    async arrayBuffer() {
      const ab = new ArrayBuffer(2);
      detachBuffer(ab);
      return ab;
    },
  };

  const items = [
    makeDescriptor('profiles/alice/f1.txt', '123456', { size: 2 }), // actual 6
    detachedOnRead,                                                   // fails in read; consumes 0 bytes
    makeDescriptor('profiles/alice/f2.txt', 'abcdef', { size: 2 }), // actual 6 -> total 12
    makeDescriptor('profiles/alice/f3.txt', 'zzzzzz', { size: 2 }), // actual 6 -> would be 18 > 14 (reject!)
    makeDescriptor('profiles/alice/f4.txt', 'ok', { size: 2 }),     // actual 2 -> total 14 (fits exactly!)
  ];

  const res = await applyProfileImport(items, mem.fs, {
    maxTotalBytes: 14,
    onFileWritten: (path, data) => {
      optionSeen.push([path, data.byteLength, new TextDecoder().decode(data)]);
    },
  });

  assert.equal(detachedInWrite, 3);
  assert.deepEqual(res.imported.map((e) => [e.relativePath, e.bytes]), [
    ['profiles/alice/f1.txt', 6],
    ['profiles/alice/f2.txt', 6],
    ['profiles/alice/f4.txt', 2],
  ]);
  assert.equal(res.writtenBytes, 14);
  assert.deepEqual(res.failed.map((f) => [f.relativePath, f.stage]), [
    ['profiles/alice/bad_detached.txt', 'read'],
  ]);
  assert.deepEqual(res.rejected.map((r) => [r.relativePath, r.reason, r.size]), [
    ['profiles/alice/f3.txt', 'total-bytes-exceeded', 6],
  ]);
  assert.deepEqual(targetSeen, [
    ['/swg/profiles/alice/f1.txt', 6],
    ['/swg/profiles/alice/f2.txt', 6],
    ['/swg/profiles/alice/f4.txt', 2],
  ]);
  assert.deepEqual(optionSeen, [
    ['/swg/profiles/alice/f1.txt', 6, '123456'],
    ['/swg/profiles/alice/f2.txt', 6, 'abcdef'],
    ['/swg/profiles/alice/f4.txt', 2, 'ok'],
  ]);

  // Verify copyToOwnedArrayBuffer rejects all detached variants including zero-length.
  for (const [label, variant] of [...makeDetachedVariants(8), ...makeDetachedVariants(0)]) {
    assert.throws(() => copyToOwnedArrayBuffer(variant), /detached/i, `expected detached error for ${label}`);
  }

  // Probe detached contents inside analyzePath().
  const detachedContents = new Uint8Array(new ArrayBuffer(12));
  detachBuffer(detachedContents.buffer);
  const detMem = makeMemoryFs({
    omitStat: true,
    onAnalyzePath: () => ({ exists: true, object: { timestamp: 9000, contents: detachedContents } }),
  });
  const detPlan = planProfileImport([makeDescriptor('local_machine_options.iff.bak', 'x', { lastModified: 1000 })], {
    targetFs: detMem.fs,
  });
  assert.equal(detPlan.skipped.length, 1);
  assert.equal(detPlan.skipped[0].existingSize, null, 'detached analyzePath().object.contents must report existingSize=null');
});

test('FILES-07: probeExisting when analyzePath returns { exists: true } with missing object/fields and no stat()', () => {
  const cases = [
    ['no object', { exists: true }, 9000, 'skip', 'existing-newer-or-unknown'],
    ['null object', { exists: true, object: null }, 9000, 'skip', 'existing-newer-or-unknown'],
    ['empty object', { exists: true, object: {} }, 9000, 'skip', 'existing-newer-or-unknown'],
    ['usedBytes only', { exists: true, object: { usedBytes: 42 } }, 9000, 'skip', 'existing-newer-or-unknown'],
    ['contents only', { exists: true, object: { contents: new Uint8Array(7) } }, 9000, 'skip', 'existing-newer-or-unknown'],
    ['NaN timestamp', { exists: true, object: { timestamp: NaN } }, 9000, 'skip', 'existing-newer-or-unknown'],
    ['negative timestamp', { exists: true, object: { timestamp: -10 } }, 9000, 'skip', 'existing-newer-or-unknown'],
    ['older timestamp replaces', { exists: true, object: { timestamp: 1000, usedBytes: 5 } }, 2000, 'import', null],
    ['newer timestamp skips', { exists: true, object: { timestamp: 5000, usedBytes: 5 } }, 2000, 'skip', 'existing-newer'],
    ['same timestamp skips', { exists: true, object: { timestamp: 2000, usedBytes: 5 } }, 2000, 'skip', 'existing-newer'],
  ];

  for (const [label, analyzeVal, srcMtime, expectedAction, expectedReason] of cases) {
    const mem = makeMemoryFs({ omitStat: true, onAnalyzePath: () => analyzeVal });
    const plan = planProfileImport([makeDescriptor('local_machine_options.iff.bak', 'x', { lastModified: srcMtime })], {
      targetFs: mem.fs,
      conflictPolicy: 'skip-newer',
    });
    if (expectedAction === 'skip') {
      assert.equal(plan.toImport.length, 0, label);
      assert.equal(plan.skipped.length, 1, label);
      assert.equal(plan.skipped[0].reason, expectedReason, label);
    } else {
      assert.equal(plan.toImport.length, 1, label);
      assert.equal(plan.skipped.length, 0, label);
    }
  }

  // Missing object still allows overwrite policy.
  const overwriteMem = makeMemoryFs({ omitStat: true, onAnalyzePath: () => ({ exists: true }) });
  const overwritePlan = planProfileImport([makeDescriptor('local_machine_options.iff.bak', 'x', { lastModified: 100 })], {
    targetFs: overwriteMem.fs,
    conflictPolicy: 'overwrite',
  });
  assert.equal(overwritePlan.toImport.length, 1);

  // Non-ENOENT throw from analyzePath fails closed.
  const errMem = makeMemoryFs({
    omitStat: true,
    onAnalyzePath: () => { throw Object.assign(new Error('boom'), { code: 'EACCES' }); },
  });
  const errPlan = planProfileImport([makeDescriptor('local_machine_options.iff.bak', 'x', { lastModified: 9999 })], {
    targetFs: errMem.fs,
  });
  assert.equal(errPlan.skipped.length, 1);
  assert.equal(errPlan.skipped[0].reason, 'existing-check-failed');

  // ENOENT throw from analyzePath is treated as absent.
  const enoentMem = makeMemoryFs({
    omitStat: true,
    onAnalyzePath: () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
  });
  const enoentPlan = planProfileImport([makeDescriptor('local_machine_options.iff.bak', 'x', { lastModified: 1000 })], {
    targetFs: enoentMem.fs,
  });
  assert.equal(enoentPlan.toImport.length, 1);
});

test('FILES-07: normalizeExistingMap handles null, undefined, boolean, NaN, Date, and weird keys fail-closed', () => {
  const existingObj = {
    'local_machine_options.iff.bak': null,
    'profiles/alice/window.uis': undefined,
    'local_machine_options.iff': false,
    'profiles/alice/bool_true.txt': true,
    'profiles/alice/nan_val.txt': NaN,
    'profiles/alice/neg_val.txt': -1,
    'profiles/alice/bad_date.txt': new Date(NaN),
    'profiles/alice/nan_obj.txt': { mtimeMs: NaN, size: NaN },
    'profiles/alice/zero_obj.txt': { mtimeMs: 0, mtime: 9999, size: 0 },
    'profiles/alice/neg_obj.txt': { mtimeMs: -5, size: -10 },
    'profiles/alice/float_size.txt': { mtimeMs: 500, size: 1.5 },
    'PROFILES\\ALICE\\slash_norm.txt': { lastModified: 5000, size: 12 },
  };

  const entries = [
    makeDescriptor('local_machine_options.iff.bak', 'x', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/window.uis', 'x', { lastModified: 9999 }),
    makeDescriptor('local_machine_options.iff', 'x', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/bool_true.txt', 'x', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/nan_val.txt', 'x', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/neg_val.txt', 'x', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/bad_date.txt', 'x', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/nan_obj.txt', 'x', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/zero_obj.txt', 'x', { lastModified: 100 }), // newer than 0 -> import!
    makeDescriptor('profiles/alice/neg_obj.txt', 'x', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/float_size.txt', 'x', { lastModified: 9999 }), // newer than 500 -> import!
    makeDescriptor('profiles/alice/slash_norm.txt', 'x', { lastModified: 4000 }), // older than 5000 -> skip!
  ];

  const plan = planProfileImport(entries, { existing: existingObj });
  assert.deepEqual(plan.toImport.map((e) => e.relativePath), [
    'profiles/alice/zero_obj.txt',
    'profiles/alice/float_size.txt',
  ]);
  assert.equal(plan.toImport[1].existingSize, null, 'non-integer size must normalize to null');
  assert.equal(plan.skipped.length, 10);

  const byPath = new Map(plan.skipped.map((s) => [s.relativePath, s.reason]));
  for (const unknownPath of [
    'local_machine_options.iff.bak',
    'profiles/alice/window.uis',
    'local_machine_options.iff',
    'profiles/alice/bool_true.txt',
    'profiles/alice/nan_val.txt',
    'profiles/alice/neg_val.txt',
    'profiles/alice/bad_date.txt',
    'profiles/alice/nan_obj.txt',
    'profiles/alice/neg_obj.txt',
  ]) {
    assert.equal(byPath.get(unknownPath), 'existing-newer-or-unknown', unknownPath);
  }
  assert.equal(byPath.get('profiles/alice/slash_norm.txt'), 'existing-newer');

  // Map with non-string keys and __proto__ key must not throw or pollute Object.prototype.
  const existingMap = new Map([
    [123, { mtimeMs: 1000 }],
    [null, { mtimeMs: 1000 }],
    ['__proto__', { mtimeMs: 1000 }],
    ['profiles/alice/a.txt', false],
  ]);
  const mapPlan = planProfileImport([makeDescriptor('profiles/alice/a.txt', 'x', { lastModified: 9999 })], {
    existing: existingMap,
  });
  assert.equal(mapPlan.skipped.length, 1);
  assert.equal(mapPlan.skipped[0].reason, 'existing-newer-or-unknown');
  assert.equal(Object.prototype.mtimeMs, undefined);
});

test('FILES-07: custom plan with limits: {}, duplicate paths, maxFiles overflow, and null entry', async (t) => {
  const mem = makeMemoryFs();
  const makeItem = (rel, text, opts = {}) => ({
    source: makeDescriptor(rel, text, opts),
    rawPath: rel,
    relativePath: rel,
    targetPath: `/swg/${rel}`,
    size: text.length,
    mtimeMs: opts.lastModified ?? 1000,
  });

  // Duplicate where first fails read -> second is still attempted because seenTargets updates on success.
  const failingDup = {
    source: {
      name: 'dup.txt',
      webkitRelativePath: 'profiles/alice/dup.txt',
      size: 2,
      lastModified: 1000,
      async arrayBuffer() { throw new Error('transient read error'); },
    },
    rawPath: 'profiles/alice/dup.txt',
    relativePath: 'profiles/alice/dup.txt',
    targetPath: '/swg/profiles/alice/dup.txt',
    size: 2,
    mtimeMs: 1000,
  };

  const customPlan = {
    toImport: [
      makeItem('profiles/alice/one.txt', '11'),
      makeItem('profiles/alice/ONE.txt', 'XX'),      // duplicate (case-insensitive) -> skipped
      failingDup,                                    // fails read
      makeItem('profiles/alice/dup.txt', 'ok'),      // retry after failed read -> imported
      makeItem('profiles/alice/two.txt', '22'),      // overflows caller maxFiles=2 -> rejected
      makeItem('profiles/alice/three.txt', '33'),    // overflows caller maxFiles=2 -> rejected
    ],
    skipped: [],
    rejected: [],
    totalBytes: 12,
    conflictPolicy: 'skip-newer',
    mountPoint: '/swg',
    limits: {},
  };

  const res = await applyProfileImport(customPlan, mem.fs, { maxFiles: 2 });
  assert.deepEqual(res.imported.map((e) => e.relativePath), [
    'profiles/alice/one.txt',
    'profiles/alice/dup.txt',
  ]);
  assert.deepEqual(res.skipped.map((s) => [s.relativePath, s.reason]), [
    ['profiles/alice/ONE.txt', 'duplicate-path'],
  ]);
  assert.deepEqual(res.failed.map((f) => [f.relativePath, f.stage]), [
    ['profiles/alice/dup.txt', 'read'],
  ]);
  assert.deepEqual(res.rejected.map((r) => [r.relativePath, r.reason]), [
    ['profiles/alice/two.txt', 'max-files-exceeded'],
    ['profiles/alice/three.txt', 'max-files-exceeded'],
  ]);

  // Stricter plan limit overrides looser caller limit.
  const tightPlan = {
    toImport: [makeItem('local_machine_options.iff.bak', 'a=1'), makeItem('profiles/alice/window.uis', 'b=2')],
    skipped: [],
    rejected: [],
    totalBytes: 6,
    conflictPolicy: 'skip-newer',
    mountPoint: '/swg',
    limits: { maxFiles: 1 },
  };
  const tightRes = await applyProfileImport(tightPlan, makeMemoryFs().fs, { maxFiles: 10 });
  assert.equal(tightRes.imported.length, 1);
  assert.equal(tightRes.rejected.length, 1);
  assert.equal(tightRes.rejected[0].reason, 'max-files-exceeded');

  // Invalid plan limits reject with RangeError.
  await assert.rejects(
    () => applyProfileImport({ ...tightPlan, limits: { maxFiles: 0 } }, makeMemoryFs().fs),
    RangeError,
  );

  // Null entry inside custom plan.toImport records invalid-entry rejection instead of throwing.
  const nullPlan = {
    toImport: [null],
    skipped: [],
    rejected: [],
    totalBytes: 0,
    conflictPolicy: 'skip-newer',
    mountPoint: '/swg',
    limits: {},
  };
  const nullRes = await applyProfileImport(nullPlan, makeMemoryFs().fs);
  assert.equal(nullRes.imported.length, 0);
  assert.equal(nullRes.rejected.length, 1);
  assert.equal(nullRes.rejected[0].reason, 'invalid-entry');

  // Defaults remain sane.
  assert.equal(DEFAULT_MAX_FILES, 2048);
  assert.equal(DEFAULT_MAX_FILE_BYTES, 16 * 1024 * 1024);
  assert.equal(DEFAULT_MAX_TOTAL_BYTES, 128 * 1024 * 1024);
});

test('FILES-07: post-read async TOCTOU race when target appears during await arrayBuffer()', async () => {
  // Case 1: skip-newer + newer file appears during read -> skip & preserve.
  {
    const mem = makeMemoryFs();
    const d = makeDescriptor('profiles/alice/race_newer.txt', 'disk', {
      lastModified: 2000,
      readHook: async () => { mem.seedFile('/swg/profiles/alice/race_newer.txt', 'browser-newer', 5000); },
    });
    const res = await applyProfileImport([d], mem.fs, { conflictPolicy: 'skip-newer', maxTotalBytes: 4 });
    assert.equal(res.imported.length, 0);
    assert.equal(res.skipped.length, 1);
    assert.equal(res.skipped[0].reason, 'existing-newer');
    assert.equal(res.writtenBytes, 0);
    assert.equal(new TextDecoder().decode(mem.files.get('/swg/profiles/alice/race_newer.txt').bytes), 'browser-newer');
  }

  // Case 2: skip-newer + equal mtime appears during read -> skip & preserve.
  {
    const mem = makeMemoryFs();
    const d = makeDescriptor('profiles/alice/race_same.txt', 'disk', {
      lastModified: 3000,
      readHook: async () => { mem.seedFile('/swg/profiles/alice/race_same.txt', 'browser-same', 3000); },
    });
    const res = await applyProfileImport([d], mem.fs, { conflictPolicy: 'skip-newer' });
    assert.equal(res.imported.length, 0);
    assert.equal(res.skipped[0].reason, 'existing-newer');
    assert.equal(new TextDecoder().decode(mem.files.get('/swg/profiles/alice/race_same.txt').bytes), 'browser-same');
  }

  // Case 3: skip-newer + older file appears during read -> replace.
  {
    const mem = makeMemoryFs();
    const d = makeDescriptor('profiles/alice/race_older.txt', 'disk-newer', {
      lastModified: 5000,
      readHook: async () => { mem.seedFile('/swg/profiles/alice/race_older.txt', 'browser-older', 1000); },
    });
    const res = await applyProfileImport([d], mem.fs, { conflictPolicy: 'skip-newer' });
    assert.equal(res.imported.length, 1);
    assert.equal(new TextDecoder().decode(mem.files.get('/swg/profiles/alice/race_older.txt').bytes), 'disk-newer');
  }

  // Case 4: skip-existing + older file appears during read -> skip & preserve.
  {
    const mem = makeMemoryFs();
    const d = makeDescriptor('profiles/alice/race_exist.txt', 'disk-newer', {
      lastModified: 9000,
      readHook: async () => { mem.seedFile('/swg/profiles/alice/race_exist.txt', 'browser-older', 100); },
    });
    const res = await applyProfileImport([d], mem.fs, { conflictPolicy: 'skip-existing' });
    assert.equal(res.imported.length, 0);
    assert.equal(res.skipped[0].reason, 'existing-file');
    assert.equal(new TextDecoder().decode(mem.files.get('/swg/profiles/alice/race_exist.txt').bytes), 'browser-older');
  }

  // Case 5: overwrite + newer file appears during read -> overwrite.
  {
    const mem = makeMemoryFs();
    const d = makeDescriptor('profiles/alice/race_over.txt', 'disk', {
      lastModified: 100,
      readHook: async () => { mem.seedFile('/swg/profiles/alice/race_over.txt', 'browser-newer', 9000); },
    });
    const res = await applyProfileImport([d], mem.fs, { conflictPolicy: 'overwrite' });
    assert.equal(res.imported.length, 1);
    assert.equal(new TextDecoder().decode(mem.files.get('/swg/profiles/alice/race_over.txt').bytes), 'disk');
  }

  // Case 6: skip-newer + analyzePath throws EIO after read -> fail-closed skip.
  {
    let afterRead = false;
    const mem = makeMemoryFs({
      omitStat: true,
      onAnalyzePath: () => {
        if (afterRead) throw Object.assign(new Error('IO failure'), { code: 'EIO' });
        return { exists: false };
      },
    });
    const d = makeDescriptor('profiles/alice/race_err.txt', 'disk', {
      lastModified: 5000,
      readHook: async () => { afterRead = true; },
    });
    const res = await applyProfileImport([d], mem.fs, { conflictPolicy: 'skip-newer' });
    assert.equal(res.imported.length, 0);
    assert.equal(res.skipped[0].reason, 'existing-check-failed');
  }
});

test('FILES-07: throwing getters on isSymlink / isDirectory / type / kind fail closed', () => {
  const getterProps = ['isSymlink', 'symlink', 'isSymbolicLink', 'isDirectory', 'type', 'kind'];

  for (const prop of getterProps) {
    const entry = {
      name: `${prop}.txt`,
      webkitRelativePath: `profiles/alice/${prop}.txt`,
      size: 4,
      lastModified: 1000,
      async arrayBuffer() { return enc.encode('data').buffer; },
    };
    Object.defineProperty(entry, prop, {
      enumerable: true,
      get() { throw new Error(`getter boom on ${prop}`); },
    });
    const plan = planProfileImport([entry]);
    assert.equal(plan.toImport.length, 0, `throwing getter on ${prop} must fail closed`);
    assert.equal(plan.rejected.length, 1, `throwing getter on ${prop} must be rejected`);
    assert.equal(
      plan.rejected[0].reason,
      prop === 'isDirectory' ? 'directory' : 'symlink',
      `unexpected rejection reason for ${prop}`,
    );
  }

  // Throwing methods fail closed too.
  const throwingSymFn = makeDescriptor('profiles/alice/symfn.txt', 'x', {
    extra: { isSymbolicLink() { throw new Error('method boom'); } },
  });
  const throwingDirFn = makeDescriptor('profiles/alice/dirfn.txt', 'x', {
    extra: { isDirectory() { throw new Error('method boom'); } },
  });
  const fnPlan = planProfileImport([throwingSymFn, throwingDirFn]);
  assert.deepEqual(fnPlan.rejected.map((r) => r.reason), ['symlink', 'directory']);
});

test('FILES-07: Mulberry32 path fuzzer (C1 controls, bidi, ADS, reserved, login.cfg variants, __proto__)', (t) => {
  const rng = mulberry32(0x07f00719);
  const prefixes = [
    '', '/', '\\', '\\\\srv\\share\\', 'C:\\', 'D:/', '../', './',
    'profiles/', 'profiles/alice/', 'profiles/__proto__/', 'profiles/alice/mail_bria_luke/',
    'mail_bria_luke/', 'SWG/', '__MACOSX/', '$RECYCLE.BIN/',
  ];
  const tokens = [
    '.', '..', '__proto__', 'constructor', 'toString', 'prototype',
    'CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM9', 'LPT1', 'LPT9', 'CON.txt', 'nul.cfg',
    'login.cfg', 'LOGIN.CFG', 'Login.Cfg', 'login.cfg.', 'login.cfg ', 'login.cfg:zone',
    'client.cfg', 'live.cfg', 'server.cfg', 'registry.dat', 'autorun.inf',
    'options.cfg', 'user.cfg', 'local_machine_options.iff',
    'ui.iff:zone', 'a.txt:$DATA', 'macros', '12345', 'a'.repeat(130),
    'chat', 'note', 'x<y', 'a*b', 'a?b', 'a|b',
  ];
  const specials = [
    '', '\0', '\n', '\r', '\t', '\x7f',
    '\u0080', '\u0085', '\u009b', '\u009d', '\u009f',
    '\u00ad', '\u034f', '\u061c', '\u180e',
    '\u200b', '\u200e', '\u200f', '\u202a', '\u202e', '\u2066', '\u2069', '\ufeff',
    '\ud800', '\udfff',
  ];
  const seps = ['/', '\\', '//', '\\\\'];
  const exts = ['', '.txt', '.cfg', '.iff', '.exe', '.js', '.html', '.svg', '.xml', '.tre', '.mail', '.dat', '.bak', '.TXT', '.txt.', '.txt '];

  const c1Accepted = [];
  const C1_RE = /[\u0080-\u009f]/;
  const BIDI_RE = /[\u0000-\u001f\u007f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;
  const RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
  const FORBIDDEN_SET = new Set([
    'client.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'historical.cfg',
    'custom.cfg', 'terrain.cfg', 'display_fit.cfg', 'materials.cfg', 'server.cfg',
    'registry.dat', 'autorun.inf',
  ]);

  // Deterministic targeted cases for login.cfg & __proto__ & ADS.
  for (const bad of [
    'login.cfg',
    'LOGIN.CFG',
    'profiles/alice/login.cfg',
    'profiles/alice/Login.Cfg',
    'profiles/alice/login.cfg.',
    'profiles/alice/login.cfg ',
    'profiles/alice/login.cfg:stream',
    'profiles/alice/login.cfg\u202e',
    'mail_bria_luke/login.cfg',
    'options.cfg:Zone.Identifier',
    'OPTIONS.CFG',
    'user.cfg',
    'startup.InC',
    'profiles/alice/a.txt:$DATA',
    'profiles/__proto__/macros.txt',
    '__proto__/options.cfg',
    '__proto__',
  ]) {
    const res = normalizeProfilePath(bad);
    assert.equal(res.ok, false, `expected reject for ${JSON.stringify(bad)}`);
  }

  for (let i = 0; i < 2000; i++) {
    const prefix = pick(rng, prefixes);
    const segCount = 1 + Math.floor(rng() * 3);
    const parts = [];
    for (let s = 0; s < segCount; s++) {
      parts.push(pick(rng, tokens) + pick(rng, specials));
    }
    const raw = prefix + parts.join(pick(rng, seps)) + pick(rng, exts);
    const res = normalizeProfilePath(raw);
    assert.equal(Object.isFrozen(res), true);

    if (res.ok) {
      assert.ok(res.targetPath.startsWith('/swg/'), `escape: ${res.targetPath}`);
      assert.ok(!res.relativePath.includes('\\'), `backslash: ${res.relativePath}`);
      assert.ok(!BIDI_RE.test(res.relativePath), `bidi/ctrl: ${JSON.stringify(res.relativePath)}`);
      assert.ok(res.relativePath.length <= 512);
      const segs = res.relativePath.split('/');
      assert.ok(segs.length <= 12);
      if (segs.length === 1) assert.ok(['local_machine_options.iff', 'local_machine_options.iff.bak'].includes(segs[0]));
      for (const seg of segs) {
        assert.ok(seg.length > 0 && seg.length <= 128);
        assert.notEqual(seg, '.');
        assert.notEqual(seg, '..');
        assert.ok(!seg.startsWith('.'), `hidden seg: ${seg}`);
        assert.ok(!seg.endsWith('.') && !seg.endsWith(' '), `trailing dot/space: ${seg}`);
        assert.ok(!/[<>:"|?*]/.test(seg), `forbidden char: ${seg}`);
        assert.ok(!RESERVED_RE.test(seg), `reserved: ${seg}`);
      }
      assert.ok(!FORBIDDEN_SET.has(segs[segs.length - 1].toLowerCase()), `forbidden leaf: ${segs[segs.length - 1]}`);
      const second = normalizeProfilePath(res.relativePath);
      assert.equal(second.ok, true);
      assert.equal(second.relativePath, res.relativePath);
      assert.equal(second.targetPath, res.targetPath);

      if (C1_RE.test(res.relativePath) && c1Accepted.length < 3) {
        c1Accepted.push(res.relativePath);
      }
    }
  }

  // C1 control characters must be rejected by CONTROL_OR_BIDI_RE.
  assert.deepEqual(c1Accepted, [], 'fuzzer must never accept C1 control characters');
  assert.equal(normalizeProfilePath('profiles/alice/bad\u0085name.txt').ok, false);
  assert.equal(normalizeProfilePath('profiles/alice/esc\u009b31m.txt').ok, false);
});

test('FILES-07: AbortSignal aborts cleanly mid-batch during plan, read, getBytes, and hook', async () => {
  // Mid-plan abort via generator.
  const planCtrl = new AbortController();
  function* gen() {
    yield makeDescriptor('profiles/alice/a.txt', '1');
    yield makeDescriptor('profiles/alice/b.txt', '2');
    planCtrl.abort(new Error('plan-stopped'));
    yield makeDescriptor('profiles/alice/c.txt', '3');
  }
  assert.throws(() => planProfileImport(gen(), { signal: planCtrl.signal }), /plan-stopped/);

  // Mid-apply abort during 2nd file's arrayBuffer(): 1st written, 2nd & 3rd untouched.
  const midCtrl = new AbortController();
  const mem = makeMemoryFs();
  const third = makeDescriptor('profiles/alice/c.txt', '3');
  const items = [
    makeDescriptor('profiles/alice/a.txt', 'first'),
    makeDescriptor('profiles/alice/b.txt', 'second', {
      readHook: async () => { midCtrl.abort(new Error('mid-read-abort')); },
    }),
    third,
  ];
  await assert.rejects(() => applyProfileImport(items, mem.fs, { signal: midCtrl.signal }), /mid-read-abort/);
  assert.deepEqual([...mem.files.keys()], ['/swg/profiles/alice/a.txt']);
  assert.equal(third.getReadCount(), 0);

  // Mid-apply abort inside onFileWritten hook after 1st file.
  const hookCtrl = new AbortController();
  const hookMem = makeMemoryFs();
  const second = makeDescriptor('profiles/alice/b.txt', 'second');
  await assert.rejects(
    () => applyProfileImport(
      [makeDescriptor('profiles/alice/a.txt', 'first'), second],
      hookMem.fs,
      {
        signal: hookCtrl.signal,
        onFileWritten: () => { hookCtrl.abort(new Error('hook-abort')); },
      },
    ),
    /hook-abort/,
  );
  assert.deepEqual([...hookMem.files.keys()], ['/swg/profiles/alice/a.txt']);
  assert.equal(second.getReadCount(), 0);

  // Mid-apply abort during async getBytes().
  const gbCtrl = new AbortController();
  const gbMem = makeMemoryFs();
  const gbEntry = {
    name: 'gb.txt',
    webkitRelativePath: 'profiles/alice/gb.txt',
    size: 2,
    lastModified: 1000,
    async getBytes() {
      gbCtrl.abort(new Error('getbytes-abort'));
      return new Uint8Array([1, 2]);
    },
  };
  await assert.rejects(() => applyProfileImport([gbEntry], gbMem.fs, { signal: gbCtrl.signal }), /getbytes-abort/);
  assert.equal(gbMem.files.size, 0);
});

// ============================================================================
// FILES-19: lib/native-user-files.js
// ============================================================================

test('FILES-19: Mulberry32 path/filename fuzz for normalizeUserFilePath, sanitizeDownloadName, mimeTypeForUserFile', (t) => {
  const rng = mulberry32(0x19f01907);
  const prefixes = ['', '/', '/swg/', '/SWG/', '/swg2/', '/etc/', '//swg/', 'C:\\', 'D:/', '../', './', 'profiles/u/g/', 'export/', 'screenshots/'];
  const parts = [
    '', '.', '..', '__proto__', 'constructor', 'a..b', 'CON.txt', 'NUL',
    '<script>', 'a"b', "a'b", 'a:b', 'a*b', 'a?b', 'a|b', 'a\\b',
    'report\u202egpj', 'note\u200b', 'c1\u0085x', 'csi\u009b31m', 'bom\ufeff',
    'surr\ud800', 'low\udfff', 'a'.repeat(140), 'my file (1)', '...leading',
  ];
  const exts = ['', '.txt', '.html', '.htm', '.svg', '.svgz', '.xhtml', '.xht', '.xml', '.js', '.mjs', '.mhtml', '.csv', '.png', '.jpg', '.tga', '.bmp', '.dmp', '.unknown', '.'];

  const C1_OR_BIDI_RE = /[\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;
  const SAFE_CTRL_RE = /[\x00-\x1f\x7f]/;
  const normBidiHits = [];
  const driveBypassHits = [];
  const nonIdempotentHits = [];

  for (let i = 0; i < 2000; i++) {
    const raw = pick(rng, prefixes) + pick(rng, parts) + pick(rng, ['/', '\\', '//', '']) + pick(rng, parts) + pick(rng, exts);

    const norm = normalizeUserFilePath(raw);
    if (norm !== null) {
      assert.equal(typeof norm, 'string');
      assert.ok(norm.length > 0);
      assert.ok(!norm.startsWith('/'), norm);
      assert.ok(!norm.includes('\\'), norm);
      assert.ok(!norm.includes('..'), norm);
      assert.ok(!SAFE_CTRL_RE.test(norm), JSON.stringify(norm));
      const segs = norm.split('/');
      for (const s of segs) {
        assert.ok(s.length > 0 && s !== '.' && s !== '..', norm);
      }
      if (/^[A-Za-z]:/.test(norm)) {
        if (driveBypassHits.length < 3) driveBypassHits.push([raw, norm]);
      } else {
        assert.equal(normalizeUserFilePath(norm), norm, `non-idempotent: ${norm}`);
        assert.equal(toAbsoluteUserFilePath(norm), `/swg/${norm}`);
        assert.ok(USER_FILE_CATEGORIES.includes(categorizeUserFile(norm)));
      }
      if (normalizeUserFilePath(norm) !== norm && nonIdempotentHits.length < 3) {
        nonIdempotentHits.push([raw, norm, normalizeUserFilePath(norm)]);
      }
      if (C1_OR_BIDI_RE.test(norm) && normBidiHits.length < 3) {
        normBidiHits.push(norm);
      }
    }

    const dlName = sanitizeDownloadName(raw);
    if (dlName !== null) {
      assert.ok(dlName.length > 0 && dlName.length <= 145, `bad len: ${dlName.length}`);
      assert.match(dlName, /^[A-Za-z0-9][A-Za-z0-9._-]{0,144}$/, `unsafe dl name: ${JSON.stringify(dlName)}`);
      assert.ok(!dlName.includes('..'), `dotdot in dl name: ${dlName}`);
      assert.ok(!dlName.includes('/') && !dlName.includes('\\'));
      assert.ok(!C1_OR_BIDI_RE.test(dlName));
    }

    const mime = mimeTypeForUserFile(raw);
    assert.equal(typeof mime, 'string');
    assert.ok(mime.length > 0);
    assert.doesNotMatch(mime, /text\/html|image\/svg\+xml|application\/xhtml|javascript/i);
  }

  // DRIVE_PREFIX_RE runs after stripping /swg/ and leading './' (preserving idempotence).
  assert.deepEqual(driveBypassHits, [], 'drive prefix bypass must not occur');
  assert.deepEqual(nonIdempotentHits, [], 'normalizeUserFilePath must be idempotent');
  assert.equal(normalizeUserFilePath('./C:secret.txt'), null);
  assert.equal(normalizeUserFilePath('/swg/C:secret.txt'), null);

  // CONTROL_CHAR_RE blocks C1 and bidi/invisible format chars.
  assert.deepEqual(normBidiHits, [], 'normalizeUserFilePath must reject C1/bidi chars');
  assert.equal(normalizeUserFilePath('notes\u202e.txt'), null);
  assert.equal(normalizeUserFilePath('notes\u0085.txt'), null);

  // Ensure sanitizeDownloadName blocks RTLO spoofing via CONTROL_CHAR_RE.
  assert.equal(sanitizeDownloadName('report\u202egpj.txt'), null);
});

test('FILES-19: XSS / HTML / SVG / XML inertness across mimeTypeForUserFile, download, and view', (t) => {
  for (const inertPath of [
    'export/report.html',
    'export/report.HTM',
    'icons/badge.svg',
    'icons/badge.SVG',
    'pages/doc.xhtml',
    'pages/doc.xht',
    'icons/vec.svgz',
    'scripts/run.js',
    'scripts/run.mjs',
    'saved/page.mhtml',
  ]) {
    assert.equal(mimeTypeForUserFile(inertPath), 'application/octet-stream', inertPath);
  }

  assert.equal(mimeTypeForUserFile('export/data.xml'), 'application/octet-stream', 'export/data.xml');

  const dom = makeStrictFakeDom();
  const payloads = [
    ['export/<img src=x onerror=alert(1)>.html', '<script>alert(1)</script>'],
    ['export/xss<svg>.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>'],
    ['export/data.xml', '<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="evil.xsl"?><x xmlns:h="http://www.w3.org/1999/xhtml"><h:script>alert(1)</h:script></x>'],
    ['profiles/u/g/1_chatlog.txt', 'javascript:alert(1)\n<img src=x onerror=alert(1)>'],
  ];

  // Download inertness.
  for (const [path, body] of payloads.slice(0, 2)) {
    const res = downloadUserFileBytes(enc.encode(body), path, {
      document: dom.doc,
      url: dom.url,
      Blob: dom.Blob,
      revokeDelayMs: 0,
    });
    assert.equal(res.ok, true);
    assert.equal(res.mimeType, 'application/octet-stream');
    assert.doesNotMatch(res.filename, /[<>"'()=\s]/);
    const click = dom.clicks[dom.clicks.length - 1];
    assert.equal(click.rel, 'noopener noreferrer');
    assert.equal(click.hidden, true);
    assert.equal(click.display, 'none');
    assert.equal(click.parentNode, null);
  }

  // View inertness: throwing innerHTML/outerHTML/insertAdjacentHTML setters prove textContent-only rendering.
  const { userFs } = makeFakeUserFs(payloads);
  const container = makeStrictFakeElement('div');
  const view = createUserFilesView({
    userFs,
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    container,
    revokeDelayMs: 0,
  });
  const pre = view.element.queryAll((e) => e.tagName === 'PRE')[0];
  for (const [path, body] of payloads) {
    const prev = view.selectFile(path);
    assert.equal(prev.kind, 'text');
    assert.equal(pre.textContent, body);
  }
  view.destroy();
});

test('FILES-19: invalid UTF-8, unpaired surrogates, UTF-16 odd bytes, and huge preview truncation', () => {
  const rng = mulberry32(0xdeadbeef);

  // Explicit invalid UTF-8 cases.
  const invalidCases = [
    ['lonely continuations', new Uint8Array([0x80, 0x81, 0x82, 0xbf]), '\ufffd'.repeat(4)],
    ['overlong 2-byte', new Uint8Array([0xc0, 0xaf]), '\ufffd'.repeat(2)],
    ['overlong 3-byte', new Uint8Array([0xe0, 0x80, 0xaf]), '\ufffd'.repeat(3)],
    ['overlong 4-byte', new Uint8Array([0xf0, 0x80, 0x80, 0xaf]), '\ufffd'.repeat(4)],
    ['UTF-8 encoded surrogate', new Uint8Array([0xed, 0xa0, 0x80, 0xed, 0xbf, 0xbf]), '\ufffd'.repeat(6)],
    ['0xff bytes', new Uint8Array([0x41, 0xff, 0xff, 0x42]), 'A\ufffd\ufffdB'],
    ['truncated lead at end', new Uint8Array([0x61, 0x62, 0xf0, 0x9f]), 'ab\ufffd'],
  ];
  for (const [label, bytes, text] of invalidCases) {
    const prev = previewUserFile(bytes, { path: 'bad.txt' });
    assert.equal(prev.kind, 'text', label);
    assert.equal(prev.text, text, label);
  }

  // UTF-16LE / BE edge cases: unpaired surrogates, reversed pair, odd byte, BOM-only.
  const leUnpaired = previewUserFile(new Uint8Array([0xff, 0xfe, 0x00, 0xd8, 0x41, 0x00]), { path: 'u16.txt' });
  assert.equal(leUnpaired.kind, 'text');
  assert.equal(leUnpaired.bom, 'utf-16le');
  assert.equal(leUnpaired.text, '\ufffdA');

  const leLow = previewUserFile(new Uint8Array([0xff, 0xfe, 0x00, 0xdc, 0x42, 0x00]), { path: 'u16.txt' });
  assert.equal(leLow.text, '\ufffdB');

  const beReversed = previewUserFile(new Uint8Array([0xfe, 0xff, 0xdc, 0x00, 0xd8, 0x00]), { path: 'u16be.txt' });
  assert.equal(beReversed.bom, 'utf-16be');
  assert.equal(beReversed.text, '\ufffd\ufffd');

  const leOdd = previewUserFile(new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x42]), { path: 'odd.txt' });
  assert.equal(leOdd.text, 'A');

  const bomOnly = previewUserFile(new Uint8Array([0xef, 0xbb, 0xbf]), { path: 'bom.txt' });
  assert.equal(bomOnly.bom, 'utf-8');
  assert.equal(bomOnly.text, '');

  const bomTrunc = previewUserFile(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]), { path: 'bom.txt', maxBytes: 3 });
  assert.equal(bomTrunc.bom, 'utf-8');
  assert.equal(bomTrunc.text, '');
  assert.equal(bomTrunc.truncated, true);

  // maxChars = 1 on leading 4-byte emoji must not leave an unpaired high surrogate.
  const emojiLead = previewUserFile(enc.encode('😀ok'), { path: 'emoji.txt', maxChars: 1 });
  assert.equal(emojiLead.text, '');
  assert.equal(emojiLead.truncated, true);

  // Huge 2 MiB preview truncation with default caps.
  const hugeSize = 2 * 1024 * 1024;
  const huge = new Uint8Array(hugeSize);
  const pattern = enc.encode('abc😀'); // 7 bytes
  for (let i = 0; i < hugeSize; i++) huge[i] = pattern[i % pattern.length];
  const hugePrev = previewUserFile(huge, { path: 'huge.txt' });
  assert.equal(hugePrev.kind, 'text');
  assert.equal(hugePrev.totalBytes, hugeSize);
  assert.equal(hugePrev.inspectedBytes, DEFAULT_PREVIEW_MAX_BYTES);
  assert.equal(hugePrev.truncated, true);
  assert.ok(hugePrev.charCount <= DEFAULT_PREVIEW_MAX_CHARS);
  if (hugePrev.text.length > 0) {
    const last = hugePrev.text.charCodeAt(hugePrev.text.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), 'truncated text must not end on unpaired high surrogate');
  }

  // Fuzz 100 random byte buffers across small maxBytes/maxChars.
  for (let i = 0; i < 100; i++) {
    const len = Math.floor(rng() * 80);
    const buf = new Uint8Array(len);
    for (let j = 0; j < len; j++) buf[j] = Math.floor(rng() * 256);
    const maxBytes = 1 + Math.floor(rng() * 64);
    const maxChars = 1 + Math.floor(rng() * 32);
    const prev = previewUserFile(buf, { path: 'rand.txt', maxBytes, maxChars });
    assert.ok(['text', 'binary'].includes(prev.kind));
    assert.ok(prev.inspectedBytes <= maxBytes);
    assert.ok(prev.charCount <= maxChars);
  }
});

test('FILES-19: detached buffer handling in toSafeBytes, preview, readUserFilePreview, download, and view', (t) => {
  const dom = makeStrictFakeDom();
  const variants = [...makeDetachedVariants(16), ...makeDetachedVariants(0)];

  for (const [label, variant] of variants) {
    assert.equal(toSafeBytes(variant), null, `toSafeBytes(${label})`);
    const prev = previewUserFile(variant, { path: 'notes.txt' });
    assert.equal(prev.kind, 'unavailable', `preview(${label})`);
    assert.equal(prev.totalBytes, 0);
    assert.equal(prev.inspectedBytes, 0);

    const dl = downloadUserFileBytes(variant, 'notes.txt', {
      document: dom.doc,
      url: dom.url,
      Blob: dom.Blob,
    });
    assert.equal(dl.ok, false, `download(${label})`);
    assert.equal(dl.reason, 'invalid_data', `download(${label})`);
  }
  assert.equal(dom.clicks.length, 0);
  assert.equal(dom.blobs.length, 0);

  // readUserFilePreview & downloadUserFile with detached readFile result.
  const ab = new ArrayBuffer(8);
  const detachedView = new Uint8Array(ab);
  detachBuffer(ab);
  const { userFs } = makeFakeUserFs([['notes.txt', detachedView]]);

  const rPrev = readUserFilePreview(userFs, 'notes.txt');
  assert.equal(rPrev.kind, 'unavailable');

  const rDl = downloadUserFile(userFs, 'notes.txt', {
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
  });
  assert.equal(rDl.ok, false);
  assert.equal(rDl.reason, 'invalid_data');

  // View behavior on unavailable/detached file.
  const errors = [];
  const container = makeStrictFakeElement('div');
  const view = createUserFilesView({
    userFs,
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    container,
    onError: (e) => errors.push(e),
  });
  const sel = view.selectFile('notes.txt');
  assert.equal(sel.kind, 'unavailable');
  const dlBtn = view.element.queryAll((e) => e.tagName === 'BUTTON' && e.getAttribute('aria-label') === 'Download selected file')[0];
  assert.equal(dlBtn.disabled, true, 'downloadBtn must stay disabled when currentPreview.kind === "unavailable"');
  const vDl = view.downloadSelected();
  assert.equal(vDl.ok, false);
  assert.equal(vDl.reason, 'invalid_data');
  assert.equal(errors.length, 1);
  view.destroy();
});

test('FILES-19: listUserFiles skips entries with throwing getters', () => {
  const badEntry = {};
  Object.defineProperty(badEntry, 'path', {
    enumerable: true,
    get() { throw new Error('bad path getter'); },
  });
  const badSizeEntry = { path: 'bad-size.txt', mtime: 10 };
  Object.defineProperty(badSizeEntry, 'size', {
    enumerable: true,
    get() { throw new Error('bad size getter'); },
  });
  const userFs = { list: () => [badEntry, badSizeEntry, { path: 'ok.txt', size: 1, mtime: 10 }] };
  const out = listUserFiles(userFs);
  assert.equal(out.length, 1);
  assert.equal(out[0].path, 'ok.txt');
});

test('FILES-19: createUserFilesView rapid re-render, fallback DOM paths, ARIA/keyboard sanity, and destroy()', () => {
  const rng = mulberry32(0x19abcdef);
  const dom = makeStrictFakeDom({ omitReplaceChildren: true, omitRemove: true });
  const container = makeStrictFakeElement('div', { omitReplaceChildren: true, omitRemove: true });
  const files = [
    ['profiles/u/g/1_chatlog.txt', 'chat line'],
    ['crash.log', 'crash info'],
    ['mail_bob/m1.txt', 'hello'],
    ['notepad.txt', 'memo'],
    ['export/stats.html', '<b>ok</b>'],
    ['screenshots/s1.bmp', new Uint8Array([0x42, 0x4d, 0x01])],
    ['options.cfg', 'fov=60'],
  ];
  const { userFs } = makeFakeUserFs(files);
  const view = createUserFilesView({
    userFs,
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    container,
    revokeDelayMs: 0,
  });

  // Initial ARIA structure checks.
  assert.equal(view.element.getAttribute('role'), 'region');
  assert.ok(view.element.getAttribute('aria-label'));
  const nav = view.element.queryAll((e) => e.tagName === 'NAV')[0];
  assert.ok(nav.getAttribute('aria-label'));
  const status = view.element.queryAll((e) => e.getAttribute('role') === 'status')[0];
  assert.equal(status.getAttribute('aria-live'), 'polite');
  const ul = view.element.queryAll((e) => e.tagName === 'UL')[0];
  assert.equal(ul.getAttribute('role'), 'list');
  assert.ok(ul.getAttribute('aria-label'));
  const pre = view.element.queryAll((e) => e.tagName === 'PRE')[0];
  assert.ok(pre.getAttribute('aria-label'));

  const seenListButtons = new Set();
  const catChoices = ['all', ...USER_FILE_CATEGORIES, 'nonexistent_cat'];
  const fileChoices = [...files.map(([p]) => p), 'missing.txt', '../evil.txt'];

  for (let i = 0; i < 100; i++) {
    const action = rng();
    if (action < 0.35) {
      view.refresh();
    } else if (action < 0.7) {
      view.setCategory(pick(rng, catChoices));
    } else {
      view.selectFile(pick(rng, fileChoices));
    }

    // Track current and detached list buttons to verify zero listener leaks.
    const currentListButtons = new Set(ul.queryAll((e) => e.tagName === 'BUTTON'));
    for (const btn of currentListButtons) {
      assert.equal(btn.type, 'button');
      assert.ok(btn.getAttribute('aria-label'));
      seenListButtons.add(btn);
    }
    for (const btn of seenListButtons) {
      if (!currentListButtons.has(btn)) {
        assert.equal(btn.listenerCount(), 0, 'detached list button leaked listeners');
      }
    }

    const catButtons = nav.queryAll((e) => e.tagName === 'BUTTON');
    const pressed = catButtons.filter((b) => b.getAttribute('aria-pressed') === 'true');
    assert.equal(pressed.length, 1, 'exactly one category button must have aria-pressed=true');
    assert.ok(catButtons.every((b) => b.type === 'button' && b.getAttribute('aria-label')));

    const currentItems = [...currentListButtons].filter((b) => b.getAttribute('aria-current') === 'true');
    assert.ok(currentItems.length <= 1, 'at most one list item may have aria-current=true');
  }

  // Destroy twice (idempotent), using parentNode.removeChild fallback.
  view.destroy();
  view.destroy();
  assert.equal(container.children.length, 0);
  assert.equal(view.getState().destroyed, true);
  assert.equal(ul.children.length, 0);
  assert.equal(pre.textContent, '');
  assert.equal(status.textContent, '');

  for (const el of dom.created) {
    assert.equal(el.listenerCount(), 0, `element ${el.tagName} retained listener after destroy()`);
  }

  // Post-destroy operations are no-ops.
  assert.deepEqual(view.refresh(), []);
  view.setCategory('chat_logs');
  assert.equal(view.selectFile('options.cfg'), null);
  assert.equal(view.downloadSelected(), null);
  for (const btn of view.element.queryAll((e) => e.tagName === 'BUTTON')) {
    btn.click();
  }
  assert.equal(dom.clicks.length, 0);
});
