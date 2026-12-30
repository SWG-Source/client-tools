import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
  DEFAULT_MOUNT_POINT,
  DEFAULT_CONFLICT_POLICY,
  CONFLICT_POLICIES,
  ALLOWED_ROOT_FILES,
  ALLOWED_PROFILE_EXTENSIONS,
  ALLOWED_MAIL_EXTENSIONS,
  FORBIDDEN_FILENAMES,
  normalizeProfilePath,
  copyToOwnedArrayBuffer,
  planProfileImport,
  applyProfileImport,
} from '../public/native/profile-import.mjs';

const MODULE_PATH = fileURLToPath(new URL('../public/native/profile-import.mjs', import.meta.url));
const enc = new TextEncoder();

function makeMemoryFs({
  onWrite = null,
  onMkdir = null,
  onFlush = null,
  onFileWritten = null,
  statError = null,
  throwEexistAsErrno = false,
} = {}) {
  const dirs = new Set(['/']);
  const files = new Map(); // path -> { bytes: Uint8Array, mtimeMs: number }
  const calls = [];

  function makeErrno(code, errno, msg) {
    const err = new Error(msg || code);
    err.code = code;
    err.errno = errno;
    return err;
  }

  const fs = {
    mkdir(path) {
      calls.push(['mkdir', path]);
      if (onMkdir) onMkdir(path);
      if (dirs.has(path)) {
        throw throwEexistAsErrno ? makeErrno(undefined, 20, 'File exists') : makeErrno('EEXIST', 20, 'File exists');
      }
      if (files.has(path)) {
        throw makeErrno('EEXIST', 20, 'File exists');
      }
      dirs.add(path);
    },
    writeFile(path, data) {
      calls.push(['writeFile', path, data.byteLength]);
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      const existing = files.get(path);
      files.set(path, { bytes: copy, mtimeMs: existing?.mtimeMs ?? Date.now() });
      if (onWrite) onWrite(path, data);
    },
    stat(path) {
      calls.push(['stat', path]);
      if (statError) {
        const err = statError(path);
        if (err) throw err;
      }
      if (dirs.has(path)) {
        return { size: 0, mode: 0o040755, mtime: new Date(0) };
      }
      const entry = files.get(path);
      if (!entry) {
        throw makeErrno('ENOENT', 44, `No such file: ${path}`);
      }
      return { size: entry.bytes.byteLength, mode: 0o100644, mtime: new Date(entry.mtimeMs) };
    },
    isDir(mode) {
      return (mode & 0o170000) === 0o040000;
    },
    utime(path, _atime, mtime) {
      const entry = files.get(path);
      if (entry) entry.mtimeMs = mtime;
    },
    analyzePath(path) {
      if (dirs.has(path)) return { exists: true, object: { timestamp: 0 } };
      const entry = files.get(path);
      if (!entry) return { exists: false };
      return { exists: true, object: { timestamp: entry.mtimeMs, usedBytes: entry.bytes.byteLength } };
    },
  };

  if (onFileWritten) fs.onFileWritten = onFileWritten;
  if (onFlush) fs.flush = onFlush;

  return {
    fs,
    dirs,
    files,
    calls,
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

function makeDescriptor(relPath, content, { lastModified = 1000, size, extra = {} } = {}) {
  const bytes = typeof content === 'string' ? enc.encode(content) : (content instanceof Uint8Array ? content : new Uint8Array(content));
  let reads = 0;
  return {
    name: relPath.split(/[\\/]/).pop(),
    webkitRelativePath: relPath,
    size: size ?? bytes.byteLength,
    lastModified,
    async arrayBuffer() {
      reads++;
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

function makeFileList(items) {
  const obj = { length: items.length };
  items.forEach((item, i) => { obj[i] = item; });
  return obj;
}

test('browser-purity guard: zero node imports, Buffer, process, or DOM sinks', () => {
  const src = readFileSync(MODULE_PATH, 'utf8');
  const codeOnly = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(codeOnly, /\bfrom\s+['"]node:/);
  assert.doesNotMatch(codeOnly, /(?:^|;)\s*import\s+[\w*{'"(]/m);
  assert.doesNotMatch(codeOnly, /\bimport\s*\(/);
  assert.doesNotMatch(codeOnly, /\brequire\s*\(/);
  assert.doesNotMatch(codeOnly, /\bBuffer\b/);
  assert.doesNotMatch(codeOnly, /\bprocess\./);
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new\s+Function\b/);

  assert.equal(DEFAULT_MAX_FILES, 2048);
  assert.equal(DEFAULT_MAX_FILE_BYTES, 16 * 1024 * 1024);
  assert.equal(DEFAULT_MAX_TOTAL_BYTES, 128 * 1024 * 1024);
  assert.equal(DEFAULT_MOUNT_POINT, '/swg');
  assert.equal(DEFAULT_CONFLICT_POLICY, 'skip-newer');
  assert.equal(Object.isFrozen(CONFLICT_POLICIES), true);
  assert.equal(Object.isFrozen(ALLOWED_ROOT_FILES), true);
  assert.deepEqual(ALLOWED_ROOT_FILES, ['local_machine_options.iff', 'local_machine_options.iff.bak']);
  assert.equal(Object.isFrozen(ALLOWED_PROFILE_EXTENSIONS), true);
  assert.equal(Object.isFrozen(ALLOWED_MAIL_EXTENSIONS), true);
  assert.equal(Object.isFrozen(FORBIDDEN_FILENAMES), true);
});

test('normalizeProfilePath accepts valid native SWG profile paths and normalizes separators', () => {
  const cases = [
    ['local_machine_options.iff', 'local_machine_options.iff', 'root-option'],
    ['LOCAL_MACHINE_OPTIONS.IFF', 'local_machine_options.iff', 'root-option'],
    ['Local_Machine_Options.Iff.Bak', 'local_machine_options.iff.bak', 'root-option'],
    ['profiles/alice/macros.txt', 'profiles/alice/macros.txt', 'profile'],
    ['profiles/alice/keymaps/default.inp', 'profiles/alice/keymaps/default.inp', 'profile'],
    ['profiles/alice/ui/bria_luke_ui.iff', 'profiles/alice/ui/bria_luke_ui.iff', 'profile'],
    ['profiles/alice/chat_2026.log', 'profiles/alice/chat_2026.log', 'profile'],
    // Window layout and chat windows the client saves per character; dropping them loses the layout.
    ['profiles/alice/cluster/123.uis', 'profiles/alice/cluster/123.uis', 'profile'],
    ['profiles/alice/cluster/123.cht', 'profiles/alice/cluster/123.cht', 'profile'],
    ['profiles/alice/cluster/123.uis.pre-fit.bak', 'profiles/alice/cluster/123.uis.pre-fit.bak', 'profile'],
    ['profiles/alice/options.cfg', 'profiles/alice/options.cfg', 'profile'],
    ['profiles/alice/user.cfg', 'profiles/alice/user.cfg', 'profile'],
    ['profiles\\alice\\keymaps\\custom.km', 'profiles/alice/keymaps/custom.km', 'profile'],
    ['Profiles\\Bob Smith\\layout.uil', 'profiles/Bob Smith/layout.uil', 'profile'],
    ['profiles/alice/mail_bria_luke/12345', 'profiles/alice/mail_bria_luke/12345', 'profile-mail'],
    ['mail_bria_luke/12345', 'mail_bria_luke/12345', 'mail'],
    ['mail_bria_luke/msg_001.mail', 'mail_bria_luke/msg_001.mail', 'mail'],
    ['MAIL_bria_luke/inbox/note.txt', 'mail_bria_luke/inbox/note.txt', 'mail'],
  ];

  for (const [input, expectedRel, expectedCat] of cases) {
    const res = normalizeProfilePath(input);
    assert.equal(res.ok, true, `expected ok for ${input}, got ${res.reason}: ${res.detail}`);
    assert.equal(res.relativePath, expectedRel);
    assert.equal(res.targetPath, `/swg/${expectedRel}`);
    assert.equal(res.category, expectedCat);
  }
});

test('normalizeProfilePath supports explicit sourcePrefix and stripTopDirectory without loosening traversal checks', () => {
  assert.equal(normalizeProfilePath('MySWG/profiles/alice/macros.txt').ok, false);
  const stripped = normalizeProfilePath('MySWG/profiles/alice/macros.txt', { stripTopDirectory: true });
  assert.equal(stripped.ok, true);
  assert.equal(stripped.relativePath, 'profiles/alice/macros.txt');

  const rootStripped = normalizeProfilePath('MySWG/local_machine_options.iff', { stripTopDirectory: true });
  assert.equal(rootStripped.ok, true);
  assert.equal(rootStripped.relativePath, 'local_machine_options.iff');

  const alreadyAllowed = normalizeProfilePath('profiles/alice/macros.txt', { stripTopDirectory: true });
  assert.equal(alreadyAllowed.ok, true);
  assert.equal(alreadyAllowed.relativePath, 'profiles/alice/macros.txt');

  const prefixed = normalizeProfilePath('SWG/mail_bria_luke/77.txt', { sourcePrefix: 'swg' });
  assert.equal(prefixed.ok, true);
  assert.equal(prefixed.relativePath, 'mail_bria_luke/77.txt');

  const wrongPrefix = normalizeProfilePath('Other/mail_bria_luke/77.txt', { sourcePrefix: 'swg' });
  assert.equal(wrongPrefix.ok, false);
  assert.equal(wrongPrefix.reason, 'outside-allowed-root');

  const traversalWithStrip = normalizeProfilePath('MySWG/../options.cfg', { stripTopDirectory: true });
  assert.equal(traversalWithStrip.ok, false);
  assert.equal(traversalWithStrip.reason, 'path-traversal');

  const traversalWithPrefix = normalizeProfilePath('swg/profiles/../../options.cfg', { sourcePrefix: 'swg' });
  assert.equal(traversalWithPrefix.ok, false);
  assert.equal(traversalWithPrefix.reason, 'path-traversal');
});

test('normalizeProfilePath rejects traversal, backslash escapes, NUL/control, hidden/system, reserved, forbidden, and non-profile paths', () => {
  const cases = [
    ['', 'invalid-path'],
    [null, 'invalid-path'],
    ['../options.cfg', 'path-traversal'],
    ['profiles/alice/../../options.cfg', 'path-traversal'],
    ['profiles\\alice\\..\\..\\secret.txt', 'path-traversal'],
    ['profiles/alice/..', 'path-traversal'],
    ['./options.cfg', 'dot-segment'],
    ['profiles/./alice/macros.txt', 'dot-segment'],
    ['options.cfg\0.txt', 'nul-byte'],
    ['profiles/alice/a\0b.txt', 'nul-byte'],
    ['profiles/alice/bad\nname.txt', 'control-char'],
    ['profiles/alice/\u202emacros.txt', 'control-char'],
    ['/etc/passwd', 'absolute-path'],
    ['/swg/options.cfg', 'absolute-path'],
    ['\\windows\\system32\\cmd.exe', 'absolute-path'],
    ['\\\\server\\share\\options.cfg', 'absolute-path'],
    ['C:\\SWG\\options.cfg', 'absolute-path'],
    ['D:/options.cfg', 'absolute-path'],
    ['profiles//alice/macros.txt', 'empty-segment'],
    ['profiles/alice/', 'directory-path'],
    ['.DS_Store', 'hidden-file'],
    ['profiles/.secret/macros.txt', 'hidden-file'],
    ['profiles/alice/.env', 'hidden-file'],
    ['profiles/alice/Thumbs.db', 'system-file'],
    ['profiles/alice/desktop.ini', 'system-file'],
    ['__MACOSX/options.cfg', 'system-file'],
    ['profiles/alice/NTUSER.DAT', 'system-file'],
    ['profiles/alice/CON.txt', 'reserved-name'],
    ['profiles/alice/NUL', 'reserved-name'],
    ['profiles/alice/COM1.cfg', 'reserved-name'],
    ['profiles/alice/LPT9.log', 'reserved-name'],
    ['profiles/alice/macros.txt.', 'invalid-segment'],
    ['profiles/alice/macros.txt ', 'invalid-segment'],
    ['profiles/alice/ui.iff:zone', 'invalid-char'],
    ['profiles/alice/a*b.txt', 'invalid-char'],
    ['client.cfg', 'forbidden-name'],
    ['login.cfg', 'forbidden-name'],
    ['live.cfg', 'forbidden-name'],
    ['preload.cfg', 'forbidden-name'],
    ['historical.cfg', 'forbidden-name'],
    ['custom.cfg', 'forbidden-name'],
    ['options.cfg', 'forbidden-name'],
    ['User.CFG', 'forbidden-name'],
    ['startup.InC', 'forbidden-name'],
    ['setup.local.cfg', 'forbidden-name'],
    ['terrain.cfg', 'forbidden-name'],
    ['server.cfg', 'forbidden-name'],
    ['registry.dat', 'forbidden-name'],
    ['profiles/alice/login.cfg', 'forbidden-name'],
    ['profiles/alice/payload.exe', 'disallowed-extension'],
    ['profiles/alice/script.js', 'disallowed-extension'],
    ['profiles/alice/page.html', 'disallowed-extension'],
    ['profiles/alice/mod.tre', 'disallowed-extension'],
    ['profiles/alice/noext', 'disallowed-extension'],
    ['mail_bria_luke/run.bat', 'disallowed-extension'],
    ['mail_bria_luke/notnum', 'disallowed-extension'],
    ['profiles/flat.cfg', 'outside-allowed-root'],
    ['music/cantina.mp3', 'outside-allowed-root'],
    ['data_other_00.tre', 'outside-allowed-root'],
    ['mail_empty', 'outside-allowed-root'],
    ['mail_/123.txt', 'outside-allowed-root'],
    ['profiles/alice/' + 'a'.repeat(130) + '.txt', 'segment-too-long'],
    ['profiles/alice/a/b/c/d/e/f/g/h/i/j/k/l.txt', 'max-depth-exceeded'],
    ['profiles/alice/' + 'sub/'.repeat(180) + 'a.txt', 'path-too-long'],
  ];

  for (const [input, expectedReason] of cases) {
    const res = normalizeProfilePath(input);
    assert.equal(res.ok, false, `expected reject for ${JSON.stringify(input)}`);
    assert.equal(res.reason, expectedReason, `for ${JSON.stringify(input)}: expected ${expectedReason}, got ${res.reason}`);
  }

  assert.throws(() => normalizeProfilePath('options.cfg', { mountPoint: '/' }), RangeError);
  assert.throws(() => normalizeProfilePath('options.cfg', { mountPoint: 'swg' }), RangeError);
  assert.throws(() => normalizeProfilePath('options.cfg', { mountPoint: '/swg/../etc' }), RangeError);
});

test('copyToOwnedArrayBuffer copies views/SharedArrayBuffer safely and rejects detached buffers', () => {
  const src = new Uint8Array([1, 2, 3, 4, 5]);
  const copy = copyToOwnedArrayBuffer(src);
  src[0] = 99;
  assert.deepEqual(Array.from(copy), [1, 2, 3, 4, 5]);
  assert.notEqual(copy.buffer, src.buffer);

  const backing = new ArrayBuffer(8);
  new Uint8Array(backing).set([10, 20, 30, 40, 50, 60, 70, 80]);
  const sliceView = new Uint8Array(backing, 2, 4);
  const viewCopy = copyToOwnedArrayBuffer(sliceView);
  assert.deepEqual(Array.from(viewCopy), [30, 40, 50, 60]);

  const int16 = new Int16Array([0x0201, 0x0403]);
  const int16Copy = copyToOwnedArrayBuffer(int16);
  assert.deepEqual(Array.from(int16Copy), [1, 2, 3, 4]);

  const abCopy = copyToOwnedArrayBuffer(backing);
  assert.equal(abCopy.byteLength, 8);
  assert.notEqual(abCopy.buffer, backing);

  if (typeof SharedArrayBuffer === 'function') {
    const sab = new SharedArrayBuffer(4);
    new Uint8Array(sab).set([7, 8, 9, 10]);
    const sabCopy = copyToOwnedArrayBuffer(sab);
    assert.equal(sabCopy.buffer instanceof ArrayBuffer, true);
    assert.deepEqual(Array.from(sabCopy), [7, 8, 9, 10]);
  }

  // Detach backing via structuredClone transfer.
  const detachable = new ArrayBuffer(4);
  new Uint8Array(detachable).set([1, 2, 3, 4]);
  const viewOnDetachable = new Uint8Array(detachable);
  structuredClone(detachable, { transfer: [detachable] });
  assert.equal(detachable.detached, true);
  assert.throws(() => copyToOwnedArrayBuffer(detachable), /detached/i);
  assert.throws(() => copyToOwnedArrayBuffer(viewOnDetachable), /detached/i);
  assert.throws(() => copyToOwnedArrayBuffer('not-bytes'), TypeError);
});

test('planProfileImport handles File[], FileList, generators, symlinks, directories, duplicates, and is strictly dry-run', () => {
  const realFile = new File([Uint8Array.of(70, 79, 82, 77)], 'local_machine_options.iff', { lastModified: 2000 });
  const d1 = makeDescriptor('profiles/alice/macros.txt', '/say hello\n', { lastModified: 2000 });
  const dup = makeDescriptor('profiles/ALICE/macros.txt', '/say dup\n', { lastModified: 3000 });
  const sym1 = makeDescriptor('profiles/alice/link.txt', 'x', { extra: { isSymlink: true } });
  const sym2 = makeDescriptor('profiles/alice/link2.txt', 'x', { extra: { isSymbolicLink: () => true } });
  const sym3 = makeDescriptor('profiles/alice/link3.txt', 'x', { extra: { kind: 'symlink' } });
  const dir = makeDescriptor('profiles/alice/sub', '', { extra: { kind: 'directory' } });
  const bad = makeDescriptor('../evil.cfg', 'bad');

  const plan = planProfileImport(makeFileList([realFile, d1, dup, sym1, sym2, sym3, dir, bad]));
  assert.equal(plan.toImport.length, 2);
  assert.equal(plan.skipped.length, 0);
  assert.equal(plan.rejected.length, 6);
  assert.equal(plan.totalBytes, realFile.size + d1.size);
  assert.equal(d1.getReadCount(), 0, 'dry-run must never read payload bytes');

  const reasons = new Map(plan.rejected.map(r => [r.rawPath, r.reason]));
  assert.equal(reasons.get('profiles/ALICE/macros.txt'), 'duplicate-path');
  assert.equal(reasons.get('profiles/alice/link.txt'), 'symlink');
  assert.equal(reasons.get('profiles/alice/link2.txt'), 'symlink');
  assert.equal(reasons.get('profiles/alice/link3.txt'), 'symlink');
  assert.equal(reasons.get('profiles/alice/sub'), 'directory');
  assert.equal(reasons.get('../evil.cfg'), 'path-traversal');

  // Generator iterable works too.
  function* gen() {
    yield makeDescriptor('profiles/alice/notes.txt', 'abc');
    yield makeDescriptor('local_machine_options.iff', new Uint8Array([1, 2, 3, 4]));
  }
  const genPlan = planProfileImport(gen());
  assert.equal(genPlan.toImport.length, 2);
  assert.equal(genPlan.totalBytes, 7);
});

test('planProfileImport enforces maxFiles (2048 default), maxFileBytes, and maxTotalBytes caps', () => {
  const many = [];
  for (let i = 0; i < 2052; i++) {
    many.push(makeDescriptor(`profiles/alice/chat_${i}.txt`, 'x'));
  }
  const countPlan = planProfileImport(many);
  assert.equal(countPlan.toImport.length, 2048);
  assert.equal(countPlan.rejected.length, 4);
  assert.equal(countPlan.rejected.every(r => r.reason === 'max-files-exceeded'), true);
  assert.equal(countPlan.totalBytes, 2048);

  const sizePlan = planProfileImport([
    makeDescriptor('profiles/alice/ok.txt', '', { size: 100 }),
    makeDescriptor('profiles/alice/too_big.txt', '', { size: 101 }),
    makeDescriptor('profiles/alice/fits_total.txt', '', { size: 50 }),
    makeDescriptor('profiles/alice/over_total.txt', '', { size: 20 }),
    makeDescriptor('profiles/alice/still_fits.txt', '', { size: 10 }),
    makeDescriptor('profiles/alice/neg.txt', '', { size: -1 }),
  ], { maxFileBytes: 100, maxTotalBytes: 160 });

  assert.deepEqual(sizePlan.toImport.map(e => e.relativePath), [
    'profiles/alice/ok.txt',
    'profiles/alice/fits_total.txt',
    'profiles/alice/still_fits.txt',
  ]);
  assert.equal(sizePlan.totalBytes, 160);
  const rejMap = new Map(sizePlan.rejected.map(r => [r.relativePath, r.reason]));
  assert.equal(rejMap.get('profiles/alice/too_big.txt'), 'file-too-large');
  assert.equal(rejMap.get('profiles/alice/over_total.txt'), 'total-bytes-exceeded');
  assert.equal(rejMap.get('profiles/alice/neg.txt'), 'invalid-size');

  assert.throws(() => planProfileImport([], { maxFiles: 0 }), RangeError);
  assert.throws(() => planProfileImport([], { maxFileBytes: -1 }), RangeError);
  assert.throws(() => planProfileImport([], { maxTotalBytes: 1.5 }), RangeError);
  assert.throws(() => planProfileImport([], { conflictPolicy: 'clobber' }), RangeError);
  assert.throws(() => planProfileImport(null), TypeError);
});

test('conflict policies: default skip-newer protects newer/unknown browser saves, skip-existing skips all, overwrite replaces', () => {
  const existing = new Map([
    ['local_machine_options.iff.bak', { mtimeMs: 5000, size: 10 }],
    ['profiles/alice/layout.uis', { mtimeMs: 2000, size: 10 }],
    ['profiles/alice/same.txt', { mtimeMs: 3000, size: 10 }],
    ['profiles/alice/unknown.txt', { mtimeMs: null, size: 10 }],
  ]);
  const entries = [
    makeDescriptor('local_machine_options.iff.bak', 'older', { lastModified: 4000 }),
    makeDescriptor('profiles/alice/layout.uis', 'newer', { lastModified: 3000 }),
    makeDescriptor('profiles/alice/same.txt', 'same', { lastModified: 3000 }),
    makeDescriptor('profiles/alice/unknown.txt', 'unknown', { lastModified: 9999 }),
    makeDescriptor('profiles/alice/fresh.txt', 'fresh', { lastModified: 1000 }),
  ];

  const defaultPlan = planProfileImport(entries, { existing });
  assert.equal(defaultPlan.conflictPolicy, 'skip-newer');
  assert.deepEqual(defaultPlan.toImport.map(e => e.relativePath), ['profiles/alice/layout.uis', 'profiles/alice/fresh.txt']);
  assert.deepEqual(
    defaultPlan.skipped.map(s => [s.relativePath, s.reason]),
    [
      ['local_machine_options.iff.bak', 'existing-newer'],
      ['profiles/alice/same.txt', 'existing-newer'],
      ['profiles/alice/unknown.txt', 'existing-newer-or-unknown'],
    ],
  );

  const skipAllPlan = planProfileImport(entries, { conflictPolicy: 'skip-existing', existing });
  assert.deepEqual(skipAllPlan.toImport.map(e => e.relativePath), ['profiles/alice/fresh.txt']);
  assert.equal(skipAllPlan.skipped.length, 4);
  assert.equal(skipAllPlan.skipped.every(s => s.reason === 'existing-file'), true);

  const overwritePlan = planProfileImport(entries, { conflictPolicy: 'overwrite', existing });
  assert.equal(overwritePlan.toImport.length, 5);
  assert.equal(overwritePlan.skipped.length, 0);

  // Non-ENOENT stat errors fail closed to skip instead of silently overwriting.
  const errFs = makeMemoryFs({
    statError: p => (p === '/swg/local_machine_options.iff.bak' ? Object.assign(new Error('IO error'), { code: 'EIO' }) : null),
  });
  delete errFs.fs.analyzePath;
  const errPlan = planProfileImport([makeDescriptor('local_machine_options.iff.bak', 'x', { lastModified: 9000 })], { targetFs: errFs.fs });
  assert.equal(errPlan.toImport.length, 0);
  assert.equal(errPlan.skipped.length, 1);
  assert.equal(errPlan.skipped[0].reason, 'existing-check-failed');
});

test('applyProfileImport stages files into MEMFS/SWGUSERFS-compatible targetFs, fires hooks and flush, and preserves mtime', async () => {
  const targetWritten = [];
  const optionWritten = [];
  let flushCount = 0;

  const mem = makeMemoryFs({
    throwEexistAsErrno: true,
    onFileWritten: (path, data) => targetWritten.push([path, new Uint8Array(data)]),
    onFlush: async () => { flushCount++; },
  });
  mem.seedFile('/swg/local_machine_options.iff.bak', 'newer-browser-save', 9000);
  mem.seedFile('/swg/profiles/alice/layout.uis', 'older-browser-save', 1000);

  const items = [
    makeDescriptor('local_machine_options.iff.bak', 'older-disk-save', { lastModified: 2000 }),
    makeDescriptor('profiles/alice/layout.uis', 'newer-disk-save', { lastModified: 5000 }),
    makeDescriptor('local_machine_options.iff', new Uint8Array([0x46, 0x4f, 0x52, 0x4d]), { lastModified: 4000 }),
    makeDescriptor('profiles/alice/macros.txt', '', { lastModified: 3000 }), // 0-byte valid file
    makeDescriptor('mail_bria_luke/12345', 'Subject: Hello\n', { lastModified: 3500 }),
  ];

  const result = await applyProfileImport(items, mem.fs, {
    onFileWritten: (path, data) => optionWritten.push([path, new Uint8Array(data)]),
  });

  assert.equal(result.imported.length, 4);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].relativePath, 'local_machine_options.iff.bak');
  assert.equal(result.rejected.length, 0);
  assert.equal(result.failed.length, 0);
  assert.equal(result.flushed, true);
  assert.equal(result.flushError, null);
  assert.equal(flushCount, 1);

  assert.equal(new TextDecoder().decode(mem.files.get('/swg/local_machine_options.iff.bak').bytes), 'newer-browser-save');
  assert.equal(new TextDecoder().decode(mem.files.get('/swg/profiles/alice/layout.uis').bytes), 'newer-disk-save');
  assert.equal(mem.files.get('/swg/profiles/alice/layout.uis').mtimeMs, 5000);
  assert.deepEqual(Array.from(mem.files.get('/swg/local_machine_options.iff').bytes), [0x46, 0x4f, 0x52, 0x4d]);
  assert.equal(mem.files.get('/swg/profiles/alice/macros.txt').bytes.byteLength, 0);
  assert.equal(new TextDecoder().decode(mem.files.get('/swg/mail_bria_luke/12345').bytes), 'Subject: Hello\n');

  assert.equal(targetWritten.length, 4);
  assert.equal(optionWritten.length, 4);
  assert.equal(result.writtenBytes, enc.encode('newer-disk-save').byteLength + 4 + 0 + enc.encode('Subject: Hello\n').byteLength);

  // notifyTargetFs: false suppresses targetFs.onFileWritten.
  targetWritten.length = 0;
  optionWritten.length = 0;
  await applyProfileImport([makeDescriptor('profiles/bob/a.txt', 'hi')], mem.fs, {
    notifyTargetFs: false,
    onFileWritten: (path, data) => optionWritten.push([path, data]),
  });
  assert.equal(targetWritten.length, 0);
  assert.equal(optionWritten.length, 1);
});

test('applyProfileImport isolates per-file read, write, hook, and flush errors and enforces TOCTOU + actual byte caps', async () => {
  const mem = makeMemoryFs({
    onWrite: path => {
      if (path === '/swg/profiles/alice/write_fail.txt') {
        throw Object.assign(new Error('No space left'), { code: 'ENOSPC' });
      }
    },
    onFileWritten: path => {
      if (path === '/swg/profiles/alice/good.txt') {
        throw new Error('observer crashed');
      }
    },
    onFlush: async () => {
      throw new Error('IDB transaction aborted');
    },
  });

  const readFail = {
    name: 'read_fail.txt',
    webkitRelativePath: 'profiles/alice/read_fail.txt',
    size: 10,
    lastModified: 1000,
    async arrayBuffer() { throw new Error('disk read denied'); },
  };
  const detachedFile = {
    name: 'detached.txt',
    webkitRelativePath: 'profiles/alice/detached.txt',
    size: 4,
    lastModified: 1000,
    async arrayBuffer() {
      const ab = new ArrayBuffer(4);
      structuredClone(ab, { transfer: [ab] });
      return ab;
    },
  };
  const writeFail = makeDescriptor('profiles/alice/write_fail.txt', 'boom', { lastModified: 1000 });
  const lyingSize = makeDescriptor('profiles/alice/lying.txt', '0123456789abcdef', { size: 4, lastModified: 1000 });
  const good = makeDescriptor('profiles/alice/good.txt', 'ok!', { lastModified: 2000 });
  const toctou = makeDescriptor('profiles/alice/race.txt', 'stale', { lastModified: 1000 });

  const plan = planProfileImport([readFail, detachedFile, writeFail, lyingSize, good, toctou], {
    targetFs: mem.fs,
    maxFileBytes: 12,
  });
  assert.equal(plan.toImport.length, 6);

  // Newer file appears in targetFs AFTER planning (TOCTOU race).
  mem.seedFile('/swg/profiles/alice/race.txt', 'browser-newer', 5000);

  const res = await applyProfileImport(plan, mem.fs);
  assert.equal(res.imported.length, 1);
  assert.equal(res.imported[0].relativePath, 'profiles/alice/good.txt');
  assert.equal(res.imported[0].hookError, 'observer crashed');
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0].relativePath, 'profiles/alice/race.txt');
  assert.equal(res.rejected.length, 1);
  assert.equal(res.rejected[0].reason, 'file-too-large');
  assert.equal(res.failed.length, 3);
  assert.deepEqual(
    res.failed.map(f => [f.relativePath, f.stage]),
    [
      ['profiles/alice/read_fail.txt', 'read'],
      ['profiles/alice/detached.txt', 'read'],
      ['profiles/alice/write_fail.txt', 'write'],
    ],
  );
  assert.equal(res.flushed, false);
  assert.equal(res.flushError, 'IDB transaction aborted');
  assert.equal(new TextDecoder().decode(mem.files.get('/swg/profiles/alice/race.txt').bytes), 'browser-newer');
});

test('applyProfileImport handles buffer detachment inside writeFile and targetFs.onFileWritten without corrupting option hook', async () => {
  const seenOption = [];
  const mem = makeMemoryFs({
    onWrite: (_path, data) => {
      // Simulate worker transfer detaching the passed buffer immediately after writeFile.
      structuredClone(data.buffer, { transfer: [data.buffer] });
    },
    onFileWritten: (_path, data) => {
      // Detach target hook copy too.
      structuredClone(data.buffer, { transfer: [data.buffer] });
    },
  });

  const res = await applyProfileImport(
    [makeDescriptor('profiles/alice/macros.txt', 'intact-bytes')],
    mem.fs,
    {
      onFileWritten: (path, data) => seenOption.push([path, new TextDecoder().decode(data)]),
    },
  );

  assert.equal(res.imported.length, 1);
  assert.equal(res.imported[0].bytes, 12);
  assert.equal(res.writtenBytes, 12);
  assert.deepEqual(seenOption, [['/swg/profiles/alice/macros.txt', 'intact-bytes']]);
});

test('applyProfileImport rejects tampered plan targetPath escaping mountPoint', async () => {
  const mem = makeMemoryFs();
  const fakePlan = {
    toImport: [{
      source: makeDescriptor('local_machine_options.iff.bak', 'x'),
      rawPath: 'local_machine_options.iff.bak',
      relativePath: '../escape.cfg',
      targetPath: '/etc/escape.cfg',
      size: 1,
      mtimeMs: 1000,
    }],
    skipped: [],
    rejected: [],
    totalBytes: 1,
    conflictPolicy: 'skip-newer',
    mountPoint: '/swg',
  };

  const res = await applyProfileImport(fakePlan, mem.fs);
  assert.equal(res.imported.length, 0);
  assert.equal(res.rejected.length, 1);
  assert.equal(res.rejected[0].reason, 'path-traversal');
  assert.equal(mem.files.size, 0);
});

test('AbortSignal aborts planProfileImport and applyProfileImport cleanly', async () => {
  const preAborted = new AbortController();
  preAborted.abort(new Error('cancelled'));
  assert.throws(() => planProfileImport([makeDescriptor('local_machine_options.iff.bak', 'a')], { signal: preAborted.signal }), /cancelled/);

  const midAbort = new AbortController();
  const mem = makeMemoryFs();
  const items = [
    {
      name: 'local_machine_options.iff.bak',
      webkitRelativePath: 'local_machine_options.iff.bak',
      size: 1,
      lastModified: 1000,
      async arrayBuffer() {
        midAbort.abort(new Error('user aborted'));
        return enc.encode('a').buffer;
      },
    },
    makeDescriptor('profiles/alice/layout.uis', 'b', { lastModified: 1000 }),
  ];

  await assert.rejects(() => applyProfileImport(items, mem.fs, { signal: midAbort.signal }), /user aborted/);
  assert.equal(mem.files.size, 0, 'aborted file must not be written');
});

test('W10c-2: display_fit.cfg is forbidden and tightened reserved device names are rejected', () => {
  assert.ok(FORBIDDEN_FILENAMES.includes('display_fit.cfg'));

  for (const p of ['display_fit.cfg', 'DISPLAY_FIT.CFG', 'profiles/alice/display_fit.cfg', 'profiles/alice/Display_Fit.Cfg']) {
    const res = normalizeProfilePath(p);
    assert.equal(res.ok, false, p);
    assert.equal(res.reason, 'forbidden-name', p);
  }

  for (const p of [
    'profiles/alice/CONIN$',
    'profiles/alice/CONOUT$',
    'profiles/alice/conin$.txt',
    'profiles/alice/conout$.cfg',
    'profiles/alice/CON .txt',
    'profiles/alice/nul  .cfg',
    'profiles/alice/prn\t.txt',
  ]) {
    const res = normalizeProfilePath(p);
    assert.equal(res.ok, false, p);
  }
});

test('W10c-2: custom plan mountPoint and conflictPolicy cannot override/escalate explicit caller options', async () => {
  const makeCustomPlan = (overrides = {}) => ({
    toImport: [{
      source: makeDescriptor('local_machine_options.iff.bak', 'new-disk', { lastModified: 1000 }),
      rawPath: 'local_machine_options.iff.bak',
      relativePath: 'local_machine_options.iff.bak',
      targetPath: '/swg/local_machine_options.iff.bak',
      size: 8,
      mtimeMs: 1000,
    }],
    skipped: [],
    rejected: [],
    totalBytes: 8,
    conflictPolicy: 'overwrite',
    mountPoint: '/swg',
    ...overrides,
  });

  // Mismatched mountPoint throws RangeError.
  await assert.rejects(
    () => applyProfileImport(makeCustomPlan({ mountPoint: '/other' }), makeMemoryFs().fs, { mountPoint: '/swg' }),
    RangeError,
  );

  // Equivalent normalized mountPoint succeeds.
  const sameMountFs = makeMemoryFs();
  const sameMountRes = await applyProfileImport(
    makeCustomPlan({
      mountPoint: '/alt/',
      toImport: [{
        source: makeDescriptor('local_machine_options.iff.bak', 'ok', { lastModified: 1000 }),
        rawPath: 'local_machine_options.iff.bak',
        relativePath: 'local_machine_options.iff.bak',
        targetPath: '/alt/local_machine_options.iff.bak',
        size: 2,
        mtimeMs: 1000,
      }],
    }),
    sameMountFs.fs,
    { mountPoint: '/alt' },
  );
  assert.equal(sameMountRes.imported.length, 1);

  // Custom plan with 'overwrite' cannot escalate explicit caller 'skip-newer'.
  {
    const mem = makeMemoryFs();
    mem.seedFile('/swg/local_machine_options.iff.bak', 'newer-browser', 9000);
    const res = await applyProfileImport(makeCustomPlan({ conflictPolicy: 'overwrite' }), mem.fs, {
      conflictPolicy: 'skip-newer',
    });
    assert.equal(res.imported.length, 0);
    assert.equal(res.skipped.length, 1);
    assert.equal(new TextDecoder().decode(mem.files.get('/swg/local_machine_options.iff.bak').bytes), 'newer-browser');
  }

  // Custom plan with 'overwrite' cannot escalate explicit caller 'skip-existing'.
  {
    const mem = makeMemoryFs();
    mem.seedFile('/swg/local_machine_options.iff.bak', 'older-browser', 100);
    const res = await applyProfileImport(makeCustomPlan({ conflictPolicy: 'overwrite' }), mem.fs, {
      conflictPolicy: 'skip-existing',
    });
    assert.equal(res.imported.length, 0);
    assert.equal(res.skipped.length, 1);
    assert.equal(res.skipped[0].reason, 'existing-file');
    assert.equal(new TextDecoder().decode(mem.files.get('/swg/local_machine_options.iff.bak').bytes), 'older-browser');
  }

  // Legitimate flow: plan created with 'overwrite' applied without explicit caller policy still overwrites.
  {
    const mem = makeMemoryFs();
    mem.seedFile('/swg/local_machine_options.iff.bak', 'older-browser', 9000);
    const plan = planProfileImport([makeDescriptor('local_machine_options.iff.bak', 'force-disk', { lastModified: 100 })], {
      conflictPolicy: 'overwrite',
    });
    const res = await applyProfileImport(plan, mem.fs);
    assert.equal(res.imported.length, 1);
    assert.equal(new TextDecoder().decode(mem.files.get('/swg/local_machine_options.iff.bak').bytes), 'force-disk');
  }

  // Stricter plan policy is preserved when caller passes 'overwrite'.
  {
    const mem = makeMemoryFs();
    mem.seedFile('/swg/local_machine_options.iff.bak', 'keep-me', 100);
    const res = await applyProfileImport(makeCustomPlan({ conflictPolicy: 'skip-existing' }), mem.fs, {
      conflictPolicy: 'overwrite',
    });
    assert.equal(res.imported.length, 0);
    assert.equal(res.skipped[0].reason, 'existing-file');
  }
});

test('W10c-2: pre-copy size checks reject oversized Blobs, strings, and buffers before reading/copying', async () => {
  let blobReadCalls = 0;
  let getBytesCalls = 0;
  const mem = makeMemoryFs();

  const plan = {
    toImport: [
      {
        source: {
          size: 50,
          async arrayBuffer() {
            blobReadCalls++;
            return new ArrayBuffer(50);
          },
        },
        rawPath: 'profiles/alice/big_blob.txt',
        relativePath: 'profiles/alice/big_blob.txt',
        targetPath: '/swg/profiles/alice/big_blob.txt',
        size: 1, // smaller than src.size to exercise readEntryBytes pre-check
        mtimeMs: 1000,
      },
      {
        source: {
          size: 50,
          async getBytes() {
            getBytesCalls++;
            return new Uint8Array(50);
          },
        },
        rawPath: 'profiles/alice/big_get.txt',
        relativePath: 'profiles/alice/big_get.txt',
        targetPath: '/swg/profiles/alice/big_get.txt',
        size: 1,
        mtimeMs: 1000,
      },
      {
        source: { bytes: 'a'.repeat(50) },
        rawPath: 'profiles/alice/big_str.txt',
        relativePath: 'profiles/alice/big_str.txt',
        targetPath: '/swg/profiles/alice/big_str.txt',
        size: 1,
        mtimeMs: 1000,
      },
      {
        // length = 5 <= maxFileBytes(10), but UTF-8 byteLength = 20 > 10.
        source: { data: '😀😀😀😀😀' },
        rawPath: 'profiles/alice/emoji_over.txt',
        relativePath: 'profiles/alice/emoji_over.txt',
        targetPath: '/swg/profiles/alice/emoji_over.txt',
        size: 1,
        mtimeMs: 1000,
      },
      {
        // length = 5 <= maxFileBytes(10), UTF-8 byteLength = 5 <= 10 (must NOT falsely reject on 5*3=15).
        source: { bytes: 'hello' },
        rawPath: 'profiles/alice/ascii_ok.txt',
        relativePath: 'profiles/alice/ascii_ok.txt',
        targetPath: '/swg/profiles/alice/ascii_ok.txt',
        size: 5,
        mtimeMs: 1000,
      },
      {
        source: { bytes: new Uint8Array(25) },
        rawPath: 'profiles/alice/big_u8.txt',
        relativePath: 'profiles/alice/big_u8.txt',
        targetPath: '/swg/profiles/alice/big_u8.txt',
        size: 1,
        mtimeMs: 1000,
      },
      {
        // Declared fits remaining (5), actual Uint8Array is 6 -> rejected total-bytes-exceeded.
        source: { data: new Uint8Array(6) },
        rawPath: 'profiles/alice/over_rem.txt',
        relativePath: 'profiles/alice/over_rem.txt',
        targetPath: '/swg/profiles/alice/over_rem.txt',
        size: 1,
        mtimeMs: 1000,
      },
    ],
    skipped: [],
    rejected: [],
    totalBytes: 11,
    conflictPolicy: 'skip-newer',
    mountPoint: '/swg',
  };

  const res = await applyProfileImport(plan, mem.fs, { maxFileBytes: 10, maxTotalBytes: 10 });
  assert.equal(blobReadCalls, 0, 'arrayBuffer() must not be called when src.size exceeds budget');
  assert.equal(getBytesCalls, 0, 'getBytes() must not be called when src.size exceeds budget');
  assert.equal(res.failed.length, 0, 'size-limit rejections must route to rejected, not failed');
  assert.deepEqual(res.imported.map(e => e.relativePath), ['profiles/alice/ascii_ok.txt']);
  assert.equal(res.writtenBytes, 5);
  const rejReasons = new Map(res.rejected.map(r => [r.relativePath, r.reason]));
  assert.equal(rejReasons.get('profiles/alice/big_blob.txt'), 'file-too-large');
  assert.equal(rejReasons.get('profiles/alice/big_get.txt'), 'file-too-large');
  assert.equal(rejReasons.get('profiles/alice/big_str.txt'), 'file-too-large');
  assert.equal(rejReasons.get('profiles/alice/emoji_over.txt'), 'file-too-large');
  assert.equal(rejReasons.get('profiles/alice/big_u8.txt'), 'file-too-large');
  assert.equal(rejReasons.get('profiles/alice/over_rem.txt'), 'total-bytes-exceeded');
});

test('W10c-2: custom plan skipped/rejected/toImport capped by maxScanned and rawPath truncated', async () => {
  const longBadPath = 'profiles/alice/' + 'x'.repeat(200) + '.txt';
  const planFromLong = planProfileImport([makeDescriptor(longBadPath, 'a')], { maxPathLength: 32 });
  assert.equal(planFromLong.rejected.length, 1);
  assert.equal(planFromLong.rejected[0].reason, 'path-too-long');
  assert.equal(planFromLong.rejected[0].rawPath.length, 32);

  const mem = makeMemoryFs();
  const hugeCustomPlan = {
    toImport: Array.from({ length: 10 }, (_, i) => ({
      source: makeDescriptor(`profiles/alice/f${i}.txt`, 'x'),
      rawPath: 'z'.repeat(120),
      relativePath: `profiles/alice/f${i}.txt`,
      targetPath: `/swg/profiles/alice/f${i}.txt`,
      size: 1,
      mtimeMs: 1000,
    })),
    skipped: Array.from({ length: 10 }, (_, i) => ({ relativePath: `s${i}.txt`, reason: 'existing-file' })),
    rejected: Array.from({ length: 10 }, (_, i) => ({ rawPath: 'r'.repeat(120), relativePath: `r${i}.txt`, reason: 'invalid-path' })),
    totalBytes: 10,
    conflictPolicy: 'skip-newer',
    mountPoint: '/swg',
    limits: { maxFiles: 1, maxPathLength: 24 },
  };

  const res = await applyProfileImport(hugeCustomPlan, mem.fs, { maxScanned: 3 });
  assert.equal(res.imported.length, 1);
  assert.equal(res.skipped.length, 3);
  assert.equal(res.rejected.length, 8);
  assert.equal(res.rejected.filter(r => r.reason === 'max-scanned-exceeded').length, 3);
  assert.equal(res.rejected.filter(r => r.reason === 'max-files-exceeded').length, 2);
  for (const r of res.rejected) {
    if (typeof r.rawPath === 'string') {
      assert.ok(r.rawPath.length <= 24, `rawPath not truncated: ${r.rawPath.length}`);
    }
  }
});

test('W10c-2: safeErrorMessage guards throwing message/toString getters and redacts host paths/controls', async () => {
  const evilError = () => {
    const obj = {};
    Object.defineProperty(obj, 'message', {
      get() { throw new Error('getter explosion'); },
    });
    obj.toString = () => { throw new Error('toString explosion'); };
    return obj;
  };
  const leakyPathError = new Error('ENOENT: /home/ds9/secret/file.cfg and C:\\Users\\ds9\\key.dat and file:///etc/shadow\u202e\n');

  const mem = makeMemoryFs({
    onWrite: path => {
      if (path === '/swg/profiles/alice/write_evil.txt') throw evilError();
    },
    onFileWritten: path => {
      if (path === '/swg/profiles/alice/hook_evil.txt') throw evilError();
    },
    onFlush: async () => { throw evilError(); },
  });

  const items = [
    {
      name: 'read_evil.txt',
      webkitRelativePath: 'profiles/alice/read_evil.txt',
      size: 1,
      lastModified: 1000,
      async arrayBuffer() { throw evilError(); },
    },
    {
      name: 'read_leak.txt',
      webkitRelativePath: 'profiles/alice/read_leak.txt',
      size: 1,
      lastModified: 1000,
      async arrayBuffer() { throw leakyPathError; },
    },
    makeDescriptor('profiles/alice/write_evil.txt', 'a'),
    makeDescriptor('profiles/alice/hook_evil.txt', 'b'),
  ];

  const res = await applyProfileImport(items, mem.fs, {
    onFileWritten: path => {
      if (path === '/swg/profiles/alice/hook_evil.txt') throw leakyPathError;
    },
  });

  assert.equal(res.failed.length, 3);
  assert.equal(res.failed[0].error, 'Read failed');
  assert.doesNotMatch(res.failed[1].error, /\/home\/ds9|C:\\Users|file:\/\/|\u202e|\n/);
  assert.match(res.failed[1].error, /\[path\]/);
  assert.equal(res.failed[2].error, 'Write failed');
  assert.equal(res.imported.length, 1);
  assert.ok(res.imported[0].hookError.startsWith('Hook failed; '));
  assert.doesNotMatch(res.imported[0].hookError, /\/home\/ds9|C:\\Users|file:\/\/|\u202e|\n/);
  assert.equal(res.flushError, 'Flush failed');
});

test('b1488b89: AbortSignal checks before/after flush and races hanging flush/read promises', async () => {
  // Abort triggered in last entry hook prevents flush() from running.
  {
    let flushCalls = 0;
    const ctrl = new AbortController();
    const mem = makeMemoryFs({ onFlush: async () => { flushCalls++; } });
    await assert.rejects(
      () => applyProfileImport([makeDescriptor('local_machine_options.iff.bak', 'a')], mem.fs, {
        signal: ctrl.signal,
        onFileWritten: () => ctrl.abort(new Error('last-hook-abort')),
      }),
      /last-hook-abort/,
    );
    assert.equal(flushCalls, 0);
  }

  // Hanging flush() aborts promptly via awaitWithAbort instead of hanging forever.
  {
    const ctrl = new AbortController();
    let flushStarted = false;
    const mem = makeMemoryFs({
      onFlush: () => {
        flushStarted = true;
        return new Promise(() => {});
      },
    });
    const pending = applyProfileImport([makeDescriptor('local_machine_options.iff.bak', 'a')], mem.fs, {
      signal: ctrl.signal,
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(flushStarted, true);
    ctrl.abort(new Error('hanging-flush-abort'));
    await assert.rejects(() => pending, /hanging-flush-abort/);
  }

  // Abort occurring synchronously inside flush() rejects instead of reporting flushed: true.
  {
    const ctrl = new AbortController();
    const mem = makeMemoryFs({
      onFlush: () => { ctrl.abort(new Error('sync-flush-abort')); },
    });
    await assert.rejects(
      () => applyProfileImport([makeDescriptor('local_machine_options.iff.bak', 'a')], mem.fs, {
        signal: ctrl.signal,
      }),
      /sync-flush-abort/,
    );
  }

  // Hanging arrayBuffer() and getBytes() abort promptly when signal fires.
  for (const kind of ['arrayBuffer', 'getBytes']) {
    const ctrl = new AbortController();
    const mem = makeMemoryFs();
    let readStarted = false;
    const entry = {
      name: 'local_machine_options.iff.bak',
      webkitRelativePath: 'local_machine_options.iff.bak',
      size: 1,
      lastModified: 1000,
      [kind]() {
        readStarted = true;
        return new Promise(() => {});
      },
    };
    const pending = applyProfileImport([entry], mem.fs, { signal: ctrl.signal });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(readStarted, true, kind);
    ctrl.abort(new Error(`hanging-${kind}-abort`));
    await assert.rejects(() => pending, new RegExp(`hanging-${kind}-abort`));
    assert.equal(mem.files.size, 0, kind);
  }
});

test('b1488b89: applyProfileImport normalizes entry.mtimeMs on custom plans', async () => {
  const utimeCalls = [];
  const mem = makeMemoryFs();
  const origUtime = mem.fs.utime;
  mem.fs.utime = (path, atime, mtime) => {
    utimeCalls.push([path, atime, mtime]);
    origUtime(path, atime, mtime);
  };

  const customPlan = {
    toImport: [
      { source: { bytes: new Uint8Array([1]) }, rawPath: 'local_machine_options.iff.bak', relativePath: 'local_machine_options.iff.bak', targetPath: '/swg/local_machine_options.iff.bak', size: 1, mtimeMs: NaN },
      { source: { bytes: new Uint8Array([2]) }, rawPath: 'profiles/alice/layout.uis', relativePath: 'profiles/alice/layout.uis', targetPath: '/swg/profiles/alice/layout.uis', size: 1, mtimeMs: -500 },
      { source: { bytes: new Uint8Array([3]) }, rawPath: 'profiles/alice/bad_str.txt', relativePath: 'profiles/alice/bad_str.txt', targetPath: '/swg/profiles/alice/bad_str.txt', size: 1, mtimeMs: '9999' },
      { source: { bytes: new Uint8Array([4]) }, rawPath: 'profiles/alice/neg_date.txt', relativePath: 'profiles/alice/neg_date.txt', targetPath: '/swg/profiles/alice/neg_date.txt', size: 1, mtimeMs: new Date(-1000) },
      { source: { bytes: new Uint8Array([5]) }, rawPath: 'profiles/alice/ok_date.txt', relativePath: 'profiles/alice/ok_date.txt', targetPath: '/swg/profiles/alice/ok_date.txt', size: 1, mtimeMs: new Date(5000) },
      { source: { bytes: new Uint8Array([6]) }, rawPath: 'profiles/alice/epoch.txt', relativePath: 'profiles/alice/epoch.txt', targetPath: '/swg/profiles/alice/epoch.txt', size: 1, mtimeMs: 0 },
    ],
    skipped: [],
    rejected: [],
    totalBytes: 6,
    conflictPolicy: 'skip-newer',
    mountPoint: '/swg',
  };

  const res = await applyProfileImport(customPlan, mem.fs);
  assert.deepEqual(
    res.imported.map(e => [e.relativePath, e.mtimeMs]),
    [
      ['local_machine_options.iff.bak', null],
      ['profiles/alice/layout.uis', null],
      ['profiles/alice/bad_str.txt', null],
      ['profiles/alice/neg_date.txt', null],
      ['profiles/alice/ok_date.txt', 5000],
      ['profiles/alice/epoch.txt', 0],
    ],
  );
  assert.deepEqual(utimeCalls, [
    ['/swg/profiles/alice/ok_date.txt', 5000, 5000],
    ['/swg/profiles/alice/epoch.txt', 0, 0],
  ]);
});

test('b1488b89: option reads ignore prototype-chain properties via Object.hasOwn', async () => {
  const poisonedProto = {
    mountPoint: '/evil',
    conflictPolicy: 'overwrite',
    maxFiles: 1,
    maxFileBytes: 1,
    maxTotalBytes: 1,
    maxPathLength: 5,
    maxDepth: 1,
    maxScanned: 1,
    stripTopDirectory: true,
    sourcePrefix: 'evil',
    notifyTargetFs: false,
    preserveMtime: false,
    flush: false,
    onFileWritten: 'not-a-function',
    toImport: [],
    skipped: [],
    rejected: [],
    totalBytes: 0,
    limits: { maxFiles: 1 },
  };
  const inheritedOpts = Object.create(poisonedProto);

  const pathRes = normalizeProfilePath('profiles/alice/macros.txt', inheritedOpts);
  assert.equal(pathRes.ok, true);
  assert.equal(pathRes.targetPath, '/swg/profiles/alice/macros.txt');

  let targetHookCount = 0;
  let flushCount = 0;
  const mem = makeMemoryFs({
    onFileWritten: () => { targetHookCount++; },
    onFlush: async () => { flushCount++; },
  });
  mem.seedFile('/swg/local_machine_options.iff.bak', 'browser-newer', 9000);

  // FileList inheriting prototype plan fields must not be misclassified as a plan object.
  const fileList = Object.create(poisonedProto);
  fileList.length = 2;
  fileList[0] = makeDescriptor('local_machine_options.iff.bak', 'disk-older', { lastModified: 1000 });
  fileList[1] = makeDescriptor('profiles/alice/layout.uis', 'disk-fresh', { lastModified: 2000 });

  const plan = planProfileImport(fileList, inheritedOpts);
  assert.equal(plan.mountPoint, '/swg');
  assert.equal(plan.conflictPolicy, 'skip-newer');
  assert.equal(plan.toImport.length, 2);

  const res = await applyProfileImport(fileList, mem.fs, inheritedOpts);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0].relativePath, 'local_machine_options.iff.bak');
  assert.equal(res.imported.length, 1);
  assert.equal(res.imported[0].relativePath, 'profiles/alice/layout.uis');
  assert.equal(mem.files.get('/swg/profiles/alice/layout.uis').mtimeMs, 2000);
  assert.equal(targetHookCount, 1);
  assert.equal(flushCount, 1);
});
