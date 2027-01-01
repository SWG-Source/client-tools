import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as profileImport from '../public/native/profile-import.mjs';
import * as userFiles from '../public/native/user-files.mjs';

const {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
  DEFAULT_MAX_PATH_LENGTH,
  DEFAULT_MAX_DEPTH,
  DEFAULT_MOUNT_POINT,
  DEFAULT_CONFLICT_POLICY,
  CONFLICT_POLICIES,
  FORBIDDEN_FILENAMES,
  normalizeProfilePath,
  copyToOwnedArrayBuffer,
  planProfileImport,
  applyProfileImport,
} = profileImport;

const {
  USER_FILES_MOUNT,
  normalizeUserFilePath,
  toAbsoluteUserFilePath,
  isSafeUserFilePath,
  categorizeUserFile,
  mimeTypeForUserFile,
  sanitizeDownloadName,
  toSafeBytes,
  listUserFiles,
  previewUserFile,
  readUserFilePreview,
  downloadUserFileBytes,
  downloadUserFile,
} = userFiles;

const PROFILE_IMPORT_PATH = fileURLToPath(new URL('../public/native/profile-import.mjs', import.meta.url));
const USER_FILES_PATH = fileURLToPath(new URL('../public/native/user-files.mjs', import.meta.url));
const enc = new TextEncoder();

// Deterministic Mulberry32 PRNG only.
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

function randomCase(rng, str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    out += rng() < 0.5 ? ch.toLowerCase() : ch.toUpperCase();
  }
  return out;
}

function hasLoneHighSurrogateAtEnd(str) {
  if (!str || str.length === 0) return false;
  const code = str.charCodeAt(str.length - 1);
  return code >= 0xd800 && code <= 0xdbff;
}

function hasAnyLoneSurrogate(str) {
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      } else {
        return true;
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

const ALIGNED_INVISIBLE_CHARS = ['\u00ad', '\u034f', '\u061c', '\u180e'];
const BIDI_AND_FORMAT_CHARS = [
  ...ALIGNED_INVISIBLE_CHARS,
  '\u200b', '\u200c', '\u200d', '\u200e', '\u200f',
  '\u202a', '\u202b', '\u202c', '\u202d', '\u202e',
  '\u2060', '\u2066', '\u2067', '\u2068', '\u2069',
  '\ufeff',
];
const ALL_CONTROL_AND_BIDI_CHARS = (() => {
  const chars = [];
  for (let cp = 0x00; cp <= 0x1f; cp++) chars.push(String.fromCharCode(cp));
  for (let cp = 0x7f; cp <= 0x9f; cp++) chars.push(String.fromCharCode(cp));
  chars.push(...BIDI_AND_FORMAT_CHARS);
  return chars;
})();
const JS_NON_CONTROL_WHITESPACE = [
  ' ', '\u00a0', '\u1680',
  '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005',
  '\u2006', '\u2007', '\u2008', '\u2009', '\u200a',
  '\u2028', '\u2029', '\u202f', '\u205f', '\u3000',
];
const WINDOWS_RESERVED_BASES = [
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
  'conin$', 'conout$',
];
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(?:\s*\..*)?$/i;
const CONTROL_OR_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;
const POLICY_STRICTNESS = Object.freeze({
  overwrite: 0,
  'skip-newer': 1,
  'skip-existing': 2,
});

function makeMemoryFs({ onWrite = null, onFileWritten = null, onFlush = null } = {}) {
  const dirs = new Set(['/']);
  const files = new Map();
  const makeErrno = (code, errno, msg) => Object.assign(new Error(msg || code), { code, errno });
  const fs = {
    mkdir(p) {
      if (dirs.has(p) || files.has(p)) throw makeErrno('EEXIST', 20, `Exists: ${p}`);
      dirs.add(p);
    },
    writeFile(p, data) {
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      const prev = files.get(p);
      files.set(p, { bytes: copy, mtimeMs: prev?.mtimeMs ?? 1000 });
      if (onWrite) onWrite(p, data);
    },
    utime(p, _a, mtime) {
      const prev = files.get(p);
      if (prev) prev.mtimeMs = mtime;
    },
    isDir(mode) {
      return (mode & 0o170000) === 0o040000;
    },
    analyzePath(p) {
      if (dirs.has(p)) return { exists: true, object: { timestamp: 0 } };
      const e = files.get(p);
      return e ? { exists: true, object: { timestamp: e.mtimeMs, usedBytes: e.bytes.byteLength } } : { exists: false };
    },
    stat(p) {
      if (dirs.has(p)) return { size: 0, mode: 0o040755, mtime: new Date(0) };
      const e = files.get(p);
      if (!e) throw makeErrno('ENOENT', 44, `ENOENT: ${p}`);
      return { size: e.bytes.byteLength, mode: 0o100644, mtime: new Date(e.mtimeMs) };
    },
  };
  if (onFileWritten) fs.onFileWritten = onFileWritten;
  if (onFlush) fs.flush = onFlush;
  return {
    fs,
    dirs,
    files,
    seedFile(p, content, mtimeMs) {
      const parts = p.split('/').filter(Boolean);
      let cur = '';
      for (let i = 0; i < parts.length - 1; i++) {
        cur += '/' + parts[i];
        dirs.add(cur);
      }
      const bytes = typeof content === 'string' ? enc.encode(content) : new Uint8Array(content);
      files.set(p, { bytes, mtimeMs });
    },
  };
}

function makeFakeDom() {
  const clicks = [];
  const doc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        href: '',
        download: '',
        rel: '',
        hidden: false,
        style: {},
        click() {
          clicks.push({ href: this.href, download: this.download, rel: this.rel });
        },
      };
    },
  };
  const url = {
    createObjectURL() { return 'blob:fuzz/0'; },
    revokeObjectURL() {},
  };
  class FakeBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts?.type ?? '';
      this.size = parts.reduce((s, p) => s + p.byteLength, 0);
    }
  }
  return { doc, url, Blob: FakeBlob, clicks };
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

// ============================================================================
// Export surface & browser-purity guards (both modules)
// ============================================================================

test('W10 fuzz purity: export counts and static/runtime browser-purity (globalThis.process undefined)', () => {
  assert.equal(Object.keys(profileImport).length, 16);
  assert.equal(Object.keys(userFiles).length, 21);

  for (const [label, filePath] of [
    ['profile-import.mjs', PROFILE_IMPORT_PATH],
    ['user-files.mjs', USER_FILES_PATH],
  ]) {
    const src = readFileSync(filePath, 'utf8');
    const codeOnly = stripComments(src);
    assert.doesNotMatch(codeOnly, /\bfrom\s+['"]node:/, label);
    assert.doesNotMatch(codeOnly, /(?:^|;)\s*import\s+[\w*{'"(]/m, label);
    assert.doesNotMatch(codeOnly, /\bimport\s*\(/, label);
    assert.doesNotMatch(codeOnly, /\brequire\s*\(/, label);
    assert.doesNotMatch(codeOnly, /\bBuffer\b/, label);
    assert.doesNotMatch(codeOnly, /\bprocess\b/, label);
    assert.doesNotMatch(codeOnly, /\b__dirname\b|\b__filename\b|\bmodule\.exports\b/, label);
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new\s+Function\b/, label);
  }

  // Temporarily hide globalThis.process across pure synchronous calls and restore in finally.
  const procDesc = Object.getOwnPropertyDescriptor(globalThis, 'process');
  let pRes;
  let uRes;
  let sRes;
  let cRes;
  let prevRes;
  let safeRes;
  let hiddenProcessWasUndefined = false;
  try {
    if (procDesc && procDesc.configurable) {
      delete globalThis.process;
    }
    hiddenProcessWasUndefined = globalThis.process === undefined;
    pRes = normalizeProfilePath('profiles/alice/macros.txt');
    cRes = copyToOwnedArrayBuffer(new Uint8Array([1, 2, 3]));
    uRes = normalizeUserFilePath('/swg/profiles/u/g/1_chatlog.txt');
    sRes = sanitizeDownloadName('CON.txt');
    prevRes = previewUserFile(enc.encode('hello'), { path: 'notes.txt' });
    safeRes = toSafeBytes(new Int8Array([65, 66]));
  } finally {
    if (procDesc && procDesc.configurable) {
      Object.defineProperty(globalThis, 'process', procDesc);
    }
  }

  assert.equal(hiddenProcessWasUndefined, true);
  assert.equal(pRes.ok, true);
  assert.deepEqual(Array.from(cRes), [1, 2, 3]);
  assert.equal(uRes, 'profiles/u/g/1_chatlog.txt');
  assert.equal(sRes, 'file_CON.txt');
  assert.equal(prevRes.text, 'hello');
  assert.deepEqual(Array.from(safeRes), [65, 66]);
});

// ============================================================================
// profile-import.mjs: display_fit.cfg variants & reserved device names
// ============================================================================

test('W10 fuzz profile-import: display_fit.cfg variants (case, whitespace, nested, prefix, separators, controls)', () => {
  const rng = mulberry32(0x10c20001);
  assert.ok(FORBIDDEN_FILENAMES.includes('display_fit.cfg'));

  const prefixes = [
    { dir: '', opts: {} },
    { dir: 'profiles/alice/', opts: {} },
    { dir: 'profiles/alice/sub/deep/', opts: {} },
    { dir: 'mail_bria_luke/', opts: {} },
    { dir: 'MySWG/', opts: { stripTopDirectory: true } },
    { dir: 'MySWG/profiles/alice/', opts: { stripTopDirectory: true } },
    { dir: 'MySWG/profiles/bob/ui/', opts: { stripTopDirectory: true } },
    { dir: 'swg/', opts: { sourcePrefix: 'swg' } },
    { dir: 'swg/profiles/carol/', opts: { sourcePrefix: 'swg' } },
    { dir: 'swg/mail_cluster_char/', opts: { sourcePrefix: 'swg' } },
  ];

  for (let i = 0; i < 2000; i++) {
    const base = randomCase(rng, 'display_fit.cfg');
    const placement = pick(rng, prefixes);
    const sep = rng() < 0.35 ? '\\' : '/';
    const dir = placement.dir.replaceAll('/', sep);
    const mode = rng();
    let candidate = dir + base;
    let expectedReasons;

    if (mode < 0.45) {
      expectedReasons = ['forbidden-name'];
    } else if (mode < 0.62) {
      // Trailing spaces or dots.
      const tail = pick(rng, [' ', '  ', '.', '..', '. ']);
      candidate = dir + base + tail;
      expectedReasons = ['invalid-segment'];
    } else if (mode < 0.78) {
      // Leading whitespace before filename: root/mail reject it; nested profiles/<login>/ is a distinct filename.
      const lead = pick(rng, [' ', '   ']);
      candidate = dir + lead + base;
      const isNestedProfile = placement.dir.toLowerCase().includes('profiles/');
      if (isNestedProfile) {
        const res = normalizeProfilePath(candidate, placement.opts);
        // Never allow trimmed-equivalent target to equal bare display_fit.cfg.
        if (res.ok) {
          assert.notEqual(res.relativePath.split('/').pop().toLowerCase(), 'display_fit.cfg');
          assert.ok(res.relativePath.split('/').pop().startsWith(' '));
        }
        continue;
      }
      expectedReasons = ['outside-allowed-root', 'forbidden-name', 'invalid-profile-login', 'disallowed-extension'];
    } else if (mode < 0.90) {
      // Invisible/control/bidi char injected anywhere.
      const ch = pick(rng, ALL_CONTROL_AND_BIDI_CHARS);
      const pos = randInt(rng, 0, candidate.length);
      candidate = candidate.slice(0, pos) + ch + candidate.slice(pos);
      expectedReasons = ch === '\0' ? ['nul-byte'] : ['control-char'];
    } else {
      // Mixed casing inside dir segment or alternate slash / colon ADS.
      const extra = pick(rng, [':$DATA', ':zone', '/']);
      candidate = candidate + extra;
      expectedReasons = extra === '/' ? ['directory-path'] : ['invalid-char'];
    }

    const res = normalizeProfilePath(candidate, placement.opts);
    assert.equal(res.ok, false, `iter ${i} unexpectedly accepted ${JSON.stringify(candidate)}`);
    assert.ok(
      expectedReasons.includes(res.reason),
      `iter ${i}: ${JSON.stringify(candidate)} -> reason=${res.reason}, expected one of ${expectedReasons.join('|')}`,
    );
  }
});

test('W10 fuzz profile-import: CONIN$/CONOUT$/CON .txt and Windows reserved device names', () => {
  const rng = mulberry32(0x10c20002);
  const dirs = [
    '',
    'profiles/alice/',
    'profiles/alice/ui/',
    'mail_bria_luke/',
    'MySWG/profiles/alice/',
  ];
  const exts = ['', '.txt', '.cfg', '.log', '.iff', '.dat', '.mail', '.bak', '.exe', '.foo.txt'];
  const wsBeforeDot = ['', ' ', '  ', '   ', '\t'];

  for (let i = 0; i < 2000; i++) {
    const dev = randomCase(rng, pick(rng, WINDOWS_RESERVED_BASES));
    const dir = pick(rng, dirs);
    const opts = dir.startsWith('MySWG/') ? { stripTopDirectory: true } : {};
    const ext = pick(rng, exts);
    const ws = ext ? pick(rng, wsBeforeDot) : (rng() < 0.25 ? pick(rng, [' ', '  ', '\t']) : '');
    const asDirSegment = rng() < 0.2;
    const leaf = asDirSegment ? `${dev}${ws}${ext}/macros.txt` : `${dev}${ws}${ext}`;
    const candidate = (dir + leaf).replaceAll('/', rng() < 0.3 ? '\\' : '/');

    const res = normalizeProfilePath(candidate, opts);
    assert.equal(res.ok, false, `iter ${i} unexpectedly accepted reserved path ${JSON.stringify(candidate)}`);

    if (ws.includes('\t')) {
      assert.equal(res.reason, 'control-char', `iter ${i}: ${JSON.stringify(candidate)}`);
    } else if (!ext && ws.length > 0) {
      assert.equal(res.reason, 'invalid-segment', `iter ${i}: ${JSON.stringify(candidate)}`);
    } else {
      assert.equal(res.reason, 'reserved-name', `iter ${i}: ${JSON.stringify(candidate)} -> ${res.reason}`);
    }
  }
});

// ============================================================================
// profile-import.mjs: custom plan mountPoint, conflictPolicy & limit clamping
// ============================================================================

test('W10 fuzz profile-import: custom plan mountPoint/conflictPolicy escalation and limit clamping', async () => {
  const rng = mulberry32(0x10c20003);
  const mounts = ['/swg', '/alt', '/custom/profile', '/swg/', '/alt/'];
  const badMounts = [
    '/', 'swg', '', '../swg', '/swg/../etc', '/swg\\sub', '/swg\0', '/swg\n',
    '/swg\u00ad', '/swg\u034f', '/swg\u061c', '/swg\u180e', '/swg\u202e',
  ];

  const makeEntry = (mount, rel, content, mtimeMs) => ({
    source: {
      name: rel.split('/').pop(),
      webkitRelativePath: rel,
      size: enc.encode(content).byteLength,
      lastModified: mtimeMs,
      async arrayBuffer() {
        const b = enc.encode(content);
        const ab = new ArrayBuffer(b.byteLength);
        new Uint8Array(ab).set(b);
        return ab;
      },
    },
    rawPath: rel,
    relativePath: rel,
    targetPath: `${mount.replace(/\/+$/, '')}/${rel}`,
    size: enc.encode(content).byteLength,
    mtimeMs,
  });

  // Invalid plan mountPoints always throw RangeError.
  for (const bm of badMounts) {
    await assert.rejects(
      () => applyProfileImport(
        { toImport: [], skipped: [], rejected: [], totalBytes: 0, mountPoint: bm, conflictPolicy: 'skip-newer' },
        makeMemoryFs().fs,
      ),
      RangeError,
      `bad plan.mountPoint ${JSON.stringify(bm)}`,
    );
  }

  for (let i = 0; i < 400; i++) {
    const callerMount = pick(rng, mounts);
    const planMount = pick(rng, mounts);
    const normCaller = callerMount.replace(/\/+$/, '');
    const normPlan = planMount.replace(/\/+$/, '');
    const callerPolicy = pick(rng, CONFLICT_POLICIES);
    const planPolicy = pick(rng, CONFLICT_POLICIES);
    const seedState = pick(rng, ['absent', 'older', 'same', 'newer', 'unknown-mtime']);
    const rel = pick(rng, ['local_machine_options.iff', 'local_machine_options.iff.bak', 'profiles/alice/macros.txt']);
    const sourceMtime = 5000;

    const mem = makeMemoryFs();
    const targetPath = `${normCaller}/${rel}`;
    if (seedState === 'older') mem.seedFile(targetPath, 'old-browser', 1000);
    else if (seedState === 'same') mem.seedFile(targetPath, 'same-browser', 5000);
    else if (seedState === 'newer') mem.seedFile(targetPath, 'new-browser', 9000);
    else if (seedState === 'unknown-mtime') {
      mem.seedFile(targetPath, 'unknown-browser', 1000);
      const origStat = mem.fs.stat;
      mem.fs.stat = (p) => {
        const s = origStat(p);
        return p === targetPath ? { size: s.size, mode: s.mode } : s;
      };
      mem.fs.analyzePath = (p) => (p === targetPath ? { exists: true, object: {} } : { exists: false });
    }

    const customPlan = {
      toImport: [makeEntry(normPlan, rel, 'disk-payload', sourceMtime)],
      skipped: [],
      rejected: [],
      totalBytes: 12,
      mountPoint: planMount,
      conflictPolicy: planPolicy,
      limits: {
        maxFiles: randInt(rng, 1, 5000),
        maxFileBytes: randInt(rng, 100, 100000),
        maxTotalBytes: randInt(rng, 100, 100000),
        maxPathLength: randInt(rng, 64, 1024),
        maxDepth: randInt(rng, 4, 20),
        maxScanned: randInt(rng, 5, 50000),
      },
    };

    if (normCaller !== normPlan) {
      await assert.rejects(
        () => applyProfileImport(customPlan, mem.fs, { mountPoint: callerMount, conflictPolicy: callerPolicy }),
        RangeError,
      );
      continue;
    }

    const effectiveStrictness = Math.max(POLICY_STRICTNESS[callerPolicy], POLICY_STRICTNESS[planPolicy]);
    const effectivePolicy = CONFLICT_POLICIES.find((p) => POLICY_STRICTNESS[p] === effectiveStrictness);
    const shouldImport =
      seedState === 'absent' ||
      effectivePolicy === 'overwrite' ||
      (effectivePolicy === 'skip-newer' && seedState === 'older');

    const res = await applyProfileImport(customPlan, mem.fs, {
      mountPoint: callerMount,
      conflictPolicy: callerPolicy,
      maxFiles: 1,
      maxFileBytes: 64,
      maxTotalBytes: 64,
    });

    if (shouldImport) {
      assert.equal(res.imported.length, 1, `iter ${i} (${effectivePolicy}, ${seedState})`);
      assert.equal(new TextDecoder().decode(mem.files.get(targetPath).bytes), 'disk-payload');
    } else {
      assert.equal(res.imported.length, 0, `iter ${i} escalated (${callerPolicy}/${planPolicy}, ${seedState})`);
      assert.equal(res.skipped.length, 1, `iter ${i}`);
      assert.notEqual(new TextDecoder().decode(mem.files.get(targetPath).bytes), 'disk-payload');
    }
  }

  // Tampered targetPath escaping mountPoint is always rejected even with overwrite.
  const escapeTargets = ['/etc/passwd', '/swg2/local_machine_options.iff', '/other/local_machine_options.iff', '/swg/../etc/local_machine_options.iff'];
  for (const targetPath of escapeTargets) {
    const mem = makeMemoryFs();
    const res = await applyProfileImport({
      toImport: [{
        source: { size: 1, bytes: new Uint8Array([65]) },
        rawPath: 'local_machine_options.iff',
        relativePath: 'local_machine_options.iff',
        targetPath,
        size: 1,
        mtimeMs: 1000,
      }],
      skipped: [],
      rejected: [],
      totalBytes: 1,
      mountPoint: '/swg',
      conflictPolicy: 'overwrite',
    }, mem.fs, { mountPoint: '/swg', conflictPolicy: 'overwrite' });
    assert.equal(res.imported.length, 0, targetPath);
    assert.equal(res.rejected.length, 1, targetPath);
    assert.equal(res.rejected[0].reason, 'path-confinement', targetPath);
    assert.equal(mem.files.size, 0);
  }
});

// ============================================================================
// profile-import.mjs: lying Blob.size / getBytes / multi-byte UTF-8 pre-copy
// ============================================================================

test('W10 fuzz profile-import: lying Blob.size, getBytes, and multi-byte UTF-8 pre-copy budget', async () => {
  const rng = mulberry32(0x10c20004);
  const utf8Atoms = ['a', 'Z', '0', 'é', 'ж', '中', 'あ', '😀', '🚀', '𠜎', '\ud83d', '\ude00'];

  for (let i = 0; i < 600; i++) {
    const maxFileBytes = randInt(rng, 4, 24);
    const maxTotalBytes = randInt(rng, maxFileBytes, maxFileBytes * 3);
    const remainingStart = maxTotalBytes;
    const entryCount = randInt(rng, 1, 6);
    const toImport = [];
    let readCallsWhenPreRejected = 0;
    const expectedMinCheck = [];

    for (let j = 0; j < entryCount; j++) {
      const rel = `profiles/alice/f_${i}_${j}.txt`;
      const kind = pick(rng, ['blob-lie-high', 'blob-lie-low', 'blob-throwing-size', 'getBytes-lie-high', 'getBytes-lie-low', 'str-bytes', 'str-data', 'u8-view']);

      if (kind === 'blob-lie-high' || kind === 'getBytes-lie-high') {
        const declared = maxFileBytes + randInt(rng, 1, 50);
        const src = { size: declared };
        if (kind === 'blob-lie-high') {
          src.arrayBuffer = async () => { readCallsWhenPreRejected++; return new ArrayBuffer(2); };
        } else {
          src.getBytes = async () => { readCallsWhenPreRejected++; return new Uint8Array(2); };
        }
        toImport.push({ source: src, rawPath: rel, relativePath: rel, targetPath: `/swg/${rel}`, size: 1, mtimeMs: 1000 });
        expectedMinCheck.push([rel, 'pre-reject-size']);
      } else if (kind === 'blob-lie-low' || kind === 'getBytes-lie-low') {
        const actualLen = randInt(rng, 1, maxFileBytes + 12);
        const src = { size: 1 };
        if (kind === 'blob-lie-low') {
          src.arrayBuffer = async () => new ArrayBuffer(actualLen);
        } else {
          src.getBytes = async () => {
            const backing = new ArrayBuffer(actualLen + 4);
            return new Uint8Array(backing, 2, actualLen);
          };
        }
        toImport.push({ source: src, rawPath: rel, relativePath: rel, targetPath: `/swg/${rel}`, size: 1, mtimeMs: 1000 });
        expectedMinCheck.push([rel, 'actual', actualLen]);
      } else if (kind === 'blob-throwing-size') {
        const actualLen = randInt(rng, 0, maxFileBytes + 8);
        const src = {
          async arrayBuffer() { return new ArrayBuffer(actualLen); },
        };
        Object.defineProperty(src, 'size', {
          get() { throw new Error('exploding size getter'); },
        });
        toImport.push({ source: src, rawPath: rel, relativePath: rel, targetPath: `/swg/${rel}`, size: 1, mtimeMs: 1000 });
        expectedMinCheck.push([rel, 'actual', actualLen]);
      } else if (kind === 'str-bytes' || kind === 'str-data') {
        const n = randInt(rng, 0, maxFileBytes + 4);
        let str = '';
        for (let k = 0; k < n; k++) str += pick(rng, utf8Atoms);
        const actualLen = enc.encode(str).byteLength;
        const src = kind === 'str-bytes' ? { bytes: str } : { data: str };
        toImport.push({ source: src, rawPath: rel, relativePath: rel, targetPath: `/swg/${rel}`, size: 1, mtimeMs: 1000 });
        expectedMinCheck.push([rel, 'actual', actualLen]);
      } else {
        const actualLen = randInt(rng, 0, maxFileBytes + 8);
        const backing = new ArrayBuffer(actualLen + 6);
        const view = new Uint8Array(backing, 3, actualLen);
        toImport.push({ source: { bytes: view }, rawPath: rel, relativePath: rel, targetPath: `/swg/${rel}`, size: 1, mtimeMs: 1000 });
        expectedMinCheck.push([rel, 'actual', actualLen]);
      }
    }

    const mem = makeMemoryFs();
    const res = await applyProfileImport(
      { toImport, skipped: [], rejected: [], totalBytes: entryCount, mountPoint: '/swg', conflictPolicy: 'skip-newer' },
      mem.fs,
      { maxFileBytes, maxTotalBytes },
    );

    assert.equal(readCallsWhenPreRejected, 0, `iter ${i}: pre-copy size check failed to skip read`);
    assert.equal(res.failed.length, 0, `iter ${i}: size violations must reject, not fail`);
    assert.ok(res.writtenBytes <= remainingStart, `iter ${i}: writtenBytes overflow`);

    let expectedWritten = 0;
    const importedMap = new Map(res.imported.map((e) => [e.relativePath, e.bytes]));
    const rejectedMap = new Map(res.rejected.map((r) => [r.relativePath, r.reason]));

    for (const [rel, mode, actualLen] of expectedMinCheck) {
      if (mode === 'pre-reject-size') {
        const reason = rejectedMap.get(rel);
        if (expectedWritten + 1 > maxTotalBytes) {
          // entry.size === 1 already exceeds remainingBytes === 0 before readEntryBytes runs.
          assert.equal(reason, 'total-bytes-exceeded', `iter ${i} ${rel}`);
        } else {
          assert.equal(reason, 'file-too-large', `iter ${i} ${rel}`);
        }
      } else if (actualLen > maxFileBytes) {
        const reason = rejectedMap.get(rel);
        const bothExceeded = expectedWritten + actualLen > maxTotalBytes;
        if (bothExceeded) {
          assert.ok(
            reason === 'file-too-large' || reason === 'total-bytes-exceeded',
            `iter ${i} ${rel}: got ${reason}`,
          );
        } else {
          assert.equal(reason, 'file-too-large', `iter ${i} ${rel}`);
        }
      } else if (expectedWritten + actualLen > maxTotalBytes) {
        assert.equal(rejectedMap.get(rel), 'total-bytes-exceeded', `iter ${i} ${rel}`);
      } else {
        assert.equal(importedMap.get(rel), actualLen, `iter ${i} ${rel}`);
        expectedWritten += actualLen;
      }
    }
    assert.equal(res.writtenBytes, expectedWritten, `iter ${i}: writtenBytes mismatch`);
  }
});

// ============================================================================
// profile-import.mjs: maxScanned cap
// ============================================================================

test('W10 fuzz profile-import: maxScanned cap stops generators and bounds custom plan arrays', async () => {
  const rng = mulberry32(0x10c20005);

  for (let i = 0; i < 150; i++) {
    const maxScanned = randInt(rng, 1, 25);
    const maxFiles = randInt(rng, 1, Math.max(1, maxScanned + 5));
    const totalOffered = maxScanned + randInt(rng, 1, 40);
    let yielded = 0;

    function* lazySource() {
      for (let k = 0; k < totalOffered; k++) {
        yielded++;
        yield {
          name: `f${k}.txt`,
          webkitRelativePath: `profiles/alice/f${k}.txt`,
          size: 1,
          lastModified: 1000,
          bytes: new Uint8Array([65]),
        };
      }
    }

    const plan = planProfileImport(lazySource(), { maxScanned, maxFiles });
    assert.equal(yielded, maxScanned + 1, `iter ${i}: generator must stop at maxScanned + 1`);
    assert.ok(plan.toImport.length <= Math.min(maxScanned, maxFiles), `iter ${i}`);
    assert.equal(plan.rejected.filter((r) => r.reason === 'max-scanned-exceeded').length, 1, `iter ${i}`);
    assert.equal(plan.limits.maxScanned, maxScanned);

    // Custom plan with oversized skipped / rejected / toImport arrays.
    const extraToImport = maxScanned + randInt(rng, 1, 15);
    const extraSkipped = maxScanned + randInt(rng, 1, 15);
    const extraRejected = maxScanned + randInt(rng, 1, 15);
    const customPlan = {
      toImport: Array.from({ length: extraToImport }, (_, k) => ({
        source: { size: 1, bytes: new Uint8Array([65]) },
        rawPath: `profiles/alice/c${k}.txt`,
        relativePath: `profiles/alice/c${k}.txt`,
        targetPath: `/swg/profiles/alice/c${k}.txt`,
        size: 1,
        mtimeMs: 1000,
      })),
      skipped: Array.from({ length: extraSkipped }, (_, k) => ({
        relativePath: `profiles/alice/s${k}.txt`,
        reason: 'existing-file',
      })),
      rejected: Array.from({ length: extraRejected }, (_, k) => ({
        rawPath: `bad_${k}`,
        relativePath: `bad_${k}`,
        reason: 'invalid-path',
      })),
      totalBytes: extraToImport,
      mountPoint: '/swg',
      conflictPolicy: 'skip-newer',
      limits: { maxScanned: maxScanned + 1000, maxFiles: maxFiles + 1000 },
    };

    const res = await applyProfileImport(customPlan, makeMemoryFs().fs, { maxScanned, maxFiles });
    assert.ok(res.imported.length <= Math.min(maxScanned, maxFiles), `iter ${i}`);
    assert.equal(res.skipped.length, maxScanned, `iter ${i}`);
    const scanOverflowCount = res.rejected.filter((r) => r.reason === 'max-scanned-exceeded').length;
    assert.equal(scanOverflowCount, 3, `iter ${i}: expected truncation markers for toImport/skipped/rejected`);
  }
});

// ============================================================================
// profile-import.mjs: surrogate-safe rawPath truncation
// ============================================================================

test('W10 fuzz profile-import: surrogate-safe rawPath truncation across planProfileImport and applyProfileImport', async () => {
  const rng = mulberry32(0x10c20006);
  const atoms = ['a', 'b', '/', 'é', '中', '😀', '🚀', '𝄞', '𠜎'];

  for (let i = 0; i < 500; i++) {
    const maxPathLength = randInt(rng, 1, 64);
    let rawPath = '';
    const count = randInt(rng, maxPathLength, maxPathLength + 20);
    for (let k = 0; k < count; k++) rawPath += pick(rng, atoms);
    if (rawPath.length <= maxPathLength) rawPath += '😀'.repeat(maxPathLength);

    // Ensure valid input has no lone surrogates so any lone surrogate in output is caused by truncation.
    assert.equal(hasAnyLoneSurrogate(rawPath), false);

    const plan = planProfileImport([{
      name: 'x',
      webkitRelativePath: rawPath,
      size: 1,
      lastModified: 1000,
    }], { maxPathLength });

    assert.equal(plan.rejected.length, 1, `iter ${i}`);
    const rp = plan.rejected[0].rawPath;
    assert.ok(typeof rp === 'string' && rp.length <= maxPathLength, `iter ${i}: rawPath len ${rp?.length} > ${maxPathLength}`);
    assert.equal(hasLoneHighSurrogateAtEnd(rp), false, `iter ${i}: split surrogate in plan rawPath`);
    assert.equal(hasAnyLoneSurrogate(rp), false, `iter ${i}: lone surrogate in plan rawPath`);

    // Also test applyProfileImport truncation of plan.rejected[i].rawPath and plan.toImport[i].rawPath.
    const customPlan = {
      toImport: [{
        source: { size: 1, bytes: new Uint8Array([65]) },
        rawPath,
        relativePath: 'local_machine_options.iff',
        targetPath: '/swg/local_machine_options.iff',
        size: 1,
        mtimeMs: 1000,
      }],
      skipped: [],
      rejected: [{ rawPath, relativePath: 'bad.txt', reason: 'invalid-path' }],
      totalBytes: 1,
      mountPoint: '/swg',
      conflictPolicy: 'skip-newer',
      limits: { maxPathLength },
    };

    const res = await applyProfileImport(customPlan, makeMemoryFs().fs, { maxPathLength });
    const rejRaw = res.rejected[0].rawPath;
    assert.ok(rejRaw.length <= maxPathLength, `iter ${i}`);
    assert.equal(hasAnyLoneSurrogate(rejRaw), false, `iter ${i}: split surrogate in apply rejected rawPath`);
    if (res.imported.length > 0) {
      const impRaw = res.imported[0].rawPath;
      assert.ok(impRaw.length <= maxPathLength, `iter ${i}`);
      assert.equal(hasAnyLoneSurrogate(impRaw), false, `iter ${i}: split surrogate in apply imported rawPath`);
    }
  }
});

// ============================================================================
// profile-import.mjs: throwing message/toString getters in safeErrorMessage
// ============================================================================

test('W10 fuzz profile-import: throwing message/name/toString getters and path redaction in safeErrorMessage', async () => {
  const rng = mulberry32(0x10c20007);

  function makeEvilThrow(kind) {
    switch (kind) {
      case 'throw-message': {
        const o = {};
        Object.defineProperty(o, 'message', { get() { throw new Error('boom-msg'); } });
        o.toString = () => { throw new Error('boom-str'); };
        return o;
      }
      case 'throw-name': {
        const o = {};
        Object.defineProperty(o, 'name', { get() { throw new Error('boom-name'); } });
        o.toString = () => { throw new Error('boom-str'); };
        return o;
      }
      case 'null-proto-throw': {
        const o = Object.create(null);
        Object.defineProperty(o, 'message', { get() { throw new RangeError('boom-null'); } });
        return o;
      }
      case 'non-string-msg':
        return { message: { toString() { throw new Error('nested-str'); } }, name: '' };
      case 'primitive-symbol':
        return Symbol('evil');
      case 'primitive-null':
        return null;
      case 'primitive-bigint':
        return 42n;
      case 'leaky-paths':
        return new Error(
          `err /home/ds9/secret.cfg C:\\Users\\ds9\\key.dat D:/swg/pw.txt \\\\srv\\share\\f file:///etc/shadow ${pick(rng, ALL_CONTROL_AND_BIDI_CHARS)}`,
        );
      case 'leaky-string':
        return `str /var/private/data.iff C:\\Windows\\win.ini ${pick(rng, ALL_CONTROL_AND_BIDI_CHARS)}`;
      case 'leaky-name-only':
        return { message: '', name: 'file:///home/ds9/secret\u202e\n' };
      case 'huge-ascii':
        return new Error('x'.repeat(1000));
      default:
        return new Error('ordinary error');
    }
  }

  const kinds = [
    'throw-message', 'throw-name', 'null-proto-throw',
    'non-string-msg', 'primitive-symbol', 'primitive-null', 'primitive-bigint',
    'leaky-paths', 'leaky-string', 'leaky-name-only', 'huge-ascii',
  ];

  for (let i = 0; i < 300; i++) {
    const readErr = makeEvilThrow(pick(rng, kinds));
    const writeErr = makeEvilThrow(pick(rng, kinds));
    const targetHookErr = makeEvilThrow(pick(rng, kinds));
    const optHookErr = makeEvilThrow(pick(rng, kinds));
    const flushErr = makeEvilThrow(pick(rng, kinds));

    const mem = makeMemoryFs({
      onWrite: (p) => { if (p.endsWith('w.txt')) throw writeErr; },
      onFileWritten: (p) => { if (p.endsWith('h.txt')) throw targetHookErr; },
      onFlush: async () => { throw flushErr; },
    });

    const items = [
      {
        name: 'r.txt',
        webkitRelativePath: 'profiles/alice/r.txt',
        size: 1,
        lastModified: 1000,
        async arrayBuffer() { throw readErr; },
      },
      {
        name: 'w.txt',
        webkitRelativePath: 'profiles/alice/w.txt',
        size: 1,
        lastModified: 1000,
        async arrayBuffer() { return new ArrayBuffer(1); },
      },
      {
        name: 'h.txt',
        webkitRelativePath: 'profiles/alice/h.txt',
        size: 1,
        lastModified: 1000,
        async arrayBuffer() { return new ArrayBuffer(1); },
      },
    ];

    const res = await applyProfileImport(items, mem.fs, {
      onFileWritten: () => { throw optHookErr; },
    });

    assert.equal(res.failed.length, 2, `iter ${i}`);
    assert.equal(res.imported.length, 1, `iter ${i}`);
    assert.equal(res.flushed, false, `iter ${i}`);

    const messages = [
      res.failed[0].error,
      res.failed[1].error,
      res.imported[0].hookError,
      res.flushError,
    ];
    for (const msg of messages) {
      assert.equal(typeof msg, 'string', `iter ${i}`);
      assert.ok(msg.length > 0, `iter ${i}`);
      assert.equal(CONTROL_OR_BIDI_RE.test(msg), false, `iter ${i}: leaked control/bidi in ${JSON.stringify(msg)}`);
      assert.doesNotMatch(msg, /\/home\/ds9|\/var\/private|C:\\Users|C:\\Windows|D:\/swg|\\\\srv\\share|file:\/\//i, `iter ${i}: ${msg}`);
    }
    assert.ok(res.failed[0].error.length <= 256);
    assert.ok(res.failed[1].error.length <= 256);
    assert.ok(res.flushError.length <= 256);
  }
});

// ============================================================================
// user-files.mjs: sanitizeDownloadName fuzz
// ============================================================================

test('W10 fuzz user-files: sanitizeDownloadName Windows reserved, trailing-dot, bidi, and double-underscore fuzz', () => {
  const rng = mulberry32(0x10c20008);

  // Every control, invisible, and bidi code point must cause immediate null return.
  for (const ch of ALL_CONTROL_AND_BIDI_CHARS) {
    assert.equal(sanitizeDownloadName(`notes${ch}.txt`), null, `cp=U+${ch.charCodeAt(0).toString(16)}`);
    assert.equal(sanitizeDownloadName(`${ch}CON.txt`), null, `cp=U+${ch.charCodeAt(0).toString(16)}`);
    assert.equal(sanitizeDownloadName(`dir/${ch}/file.txt`), null, `cp=U+${ch.charCodeAt(0).toString(16)}`);
  }

  const dirs = ['', 'profiles/alice/', '/swg/export/', 'C:\\Users\\test\\', 'a/b\\c/'];
  const tokens = [
    'report', 'my file', 'a__b', '__lead__', 'tail__', 'foo (1)', 'a..b',
    'a...b', '.', '..', '...', ' ', '\u00a0', '😀', 'café', 'x-y_z',
  ];
  const exts = ['', '.txt', '.html', '.htm', '.svg', '.jpg', '.tar.gz', '.', '..', '...', '.txt.', '.txt..', ' .txt', '  .cfg'];

  for (let i = 0; i < 3000; i++) {
    const dir = pick(rng, dirs);
    const useReserved = rng() < 0.45;
    let base;
    if (useReserved) {
      const dev = randomCase(rng, pick(rng, WINDOWS_RESERVED_BASES));
      const lead = pick(rng, ['', '.', '..', '_', '__', ' ', '  ']);
      const ws = pick(rng, ['', ' ', '  ', '\u00a0']);
      const ext = pick(rng, exts);
      base = `${lead}${dev}${ws}${ext}`;
    } else {
      const count = randInt(rng, 1, 5);
      base = '';
      for (let k = 0; k < count; k++) base += pick(rng, tokens);
      base += pick(rng, exts);
      // Keep normal stem below the slice-after-trim boundary (covered in dedicated TODO test).
      if (base.length > 96) base = base.slice(0, 96);
    }

    const out = sanitizeDownloadName(dir + base);
    if (out === null) continue;

    assert.ok(out.length > 0, `iter ${i}: empty output for ${JSON.stringify(dir + base)}`);
    assert.notEqual(out, '.', `iter ${i}`);
    assert.notEqual(out, '..', `iter ${i}`);
    assert.equal(out.includes('/'), false, `iter ${i}: slash in ${JSON.stringify(out)}`);
    assert.equal(out.includes('\\'), false, `iter ${i}: backslash in ${JSON.stringify(out)}`);
    assert.equal(out.includes('\0'), false, `iter ${i}: nul in ${JSON.stringify(out)}`);
    assert.equal(CONTROL_OR_BIDI_RE.test(out), false, `iter ${i}: control/bidi in ${JSON.stringify(out)}`);
    assert.equal(WINDOWS_RESERVED_RE.test(out), false, `iter ${i}: reserved leaked ${JSON.stringify(dir + base)} -> ${JSON.stringify(out)}`);
    assert.equal(out.endsWith('.'), false, `iter ${i}: trailing dot ${JSON.stringify(dir + base)} -> ${JSON.stringify(out)}`);
    assert.equal(out.includes('..'), false, `iter ${i}: double dot ${JSON.stringify(dir + base)} -> ${JSON.stringify(out)}`);
    assert.match(out, /^[A-Za-z0-9][A-Za-z0-9._-]{0,132}(?:\.[a-z0-9]{1,16})?$/, `iter ${i}: ${JSON.stringify(out)}`);
  }

  // Double-underscore stress (linear time, no ReDoS, reserved names still rewritten).
  const t0 = performance.now();
  const ddInput = '__'.repeat(2000) + 'CON' + '__'.repeat(2000) + '.txt';
  const ddOut = sanitizeDownloadName(ddInput);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 200, `double-underscore sanitize took ${elapsedMs}ms`);
  assert.ok(ddOut !== null && !WINDOWS_RESERVED_RE.test(ddOut) && !ddOut.endsWith('.') && !ddOut.includes('..'));
});

// ============================================================================
// user-files.mjs: normalizeMountpoint control chars & invisible format chars
// ============================================================================

test('W10 fuzz user-files: normalizeMountpoint control chars, invisible format chars, and confinement', () => {
  const rng = mulberry32(0x10c20009);
  const dom = makeFakeDom();

  const badMountSamples = [
    '', 'swg', 'relative/path', '/', '//', '/swg\\sub', '/swg/../etc', '/..',
    ...ALL_CONTROL_AND_BIDI_CHARS.map((ch) => `/alt${ch}`),
    ...ALL_CONTROL_AND_BIDI_CHARS.map((ch) => `${ch}/alt`),
  ];

  for (const mp of badMountSamples) {
    assert.equal(toAbsoluteUserFilePath('notes.txt', { mountpoint: mp }), '/swg/notes.txt', JSON.stringify(mp));
    assert.equal(normalizeUserFilePath('/swg/notes.txt', { mountpoint: mp }), 'notes.txt', JSON.stringify(mp));
    assert.equal(normalizeUserFilePath('/alt/notes.txt', { mountpoint: mp }), null, JSON.stringify(mp));
  }

  // Fuzz random poisoned mountpoints across every user-files entrypoint.
  for (let i = 0; i < 1000; i++) {
    const ch = pick(rng, [...ALL_CONTROL_AND_BIDI_CHARS, '\\', '..']);
    const prefix = pick(rng, ['/alt', '/custom/swg', '/mnt']);
    const pos = randInt(rng, 0, prefix.length);
    const poisoned = prefix.slice(0, pos) + ch + prefix.slice(pos);

    assert.equal(toAbsoluteUserFilePath('a.txt', { mountpoint: poisoned }), '/swg/a.txt', `iter ${i}`);
    assert.equal(normalizeUserFilePath('/swg/a.txt', { mountpoint: poisoned }), 'a.txt', `iter ${i}`);
    assert.equal(normalizeUserFilePath(`${prefix}/a.txt`, { mountpoint: poisoned }), null, `iter ${i}`);

    if (i < 100) {
      const fakeFs = {
        list: () => [{ path: '/swg/a.txt', size: 1, mtime: 1 }, { path: `${prefix}/escape.txt`, size: 1, mtime: 1 }],
        readFile: (p) => (p === 'a.txt' ? enc.encode('ok') : enc.encode('nope')),
      };
      const listed = listUserFiles(fakeFs, { mountpoint: poisoned });
      assert.deepEqual(listed.map((e) => e.absolutePath), ['/swg/a.txt'], `iter ${i}`);
      assert.equal(readUserFilePreview(fakeFs, '/swg/a.txt', { mountpoint: poisoned }).text, 'ok');
      assert.equal(readUserFilePreview(fakeFs, `${prefix}/escape.txt`, { mountpoint: poisoned }), null);
      assert.equal(downloadUserFile(fakeFs, `${prefix}/escape.txt`, { mountpoint: poisoned, document: dom.doc, url: dom.url, Blob: dom.Blob, revokeDelayMs: 0 }).ok, false);
      assert.equal(downloadUserFileBytes(new Uint8Array([1]), `${prefix}/escape.txt`, { mountpoint: poisoned, document: dom.doc, url: dom.url, Blob: dom.Blob, revokeDelayMs: 0 }).ok, false);
    }
  }

  // Valid custom mountpoints normalize slashes and confine strictly.
  assert.equal(normalizeUserFilePath('/alt//sub/notes.txt', { mountpoint: '/alt/' }), 'sub/notes.txt');
  assert.equal(normalizeUserFilePath('/alt2/notes.txt', { mountpoint: '/alt' }), null);
  assert.equal(toAbsoluteUserFilePath('notes.txt', { mountpoint: '//alt//sub/' }), '/alt/sub/notes.txt');
  assert.equal(categorizeUserFile('/alt/crash.log', { mountpoint: '/alt' }), 'crash_logs');
  assert.equal(mimeTypeForUserFile('/alt/page.html', { mountpoint: '/alt' }), 'application/octet-stream');
});

// ============================================================================
// user-files.mjs: leading-whitespace drive/slash checks
// ============================================================================

test('W10 fuzz user-files: leading-whitespace drive prefix and root slash rejection', () => {
  const rng = mulberry32(0x10c2000a);
  const wsPool = [...JS_NON_CONTROL_WHITESPACE, '\t', '\n', '\v', '\f', '\r', '\ufeff'];
  const drives = ['C:/secret.txt', 'd:\\windows\\win.ini', 'Z:/a/b.cfg', 'a:rel.txt'];
  const slashes = ['/etc/passwd', '/swg/notes.txt', '/SWG/options.cfg', '//server/share/x', '\\windows\\a'];

  for (let i = 0; i < 1000; i++) {
    const wsLen = randInt(rng, 1, 5);
    let lead = '';
    for (let k = 0; k < wsLen; k++) lead += pick(rng, wsPool);
    const target = rng() < 0.5 ? pick(rng, drives) : pick(rng, slashes);
    const candidate = lead + target;

    assert.equal(normalizeUserFilePath(candidate), null, `iter ${i}: ${JSON.stringify(candidate)}`);
    assert.equal(isSafeUserFilePath(candidate), false, `iter ${i}: ${JSON.stringify(candidate)}`);
    assert.equal(toAbsoluteUserFilePath(candidate), null, `iter ${i}: ${JSON.stringify(candidate)}`);
    assert.equal(categorizeUserFile(candidate), null, `iter ${i}: ${JSON.stringify(candidate)}`);
  }

  // Also reject drive prefix hidden inside /swg/ or /swg/./
  for (const p of ['/swg/C:/secret.txt', '/swg/./D:/secret.txt', '/swg//e:/a.txt']) {
    assert.equal(normalizeUserFilePath(p), null, p);
  }
  assert.equal(normalizeUserFilePath('/swg/notes.txt'), 'notes.txt');
  assert.equal(DEFAULT_MAX_FILES, 2048);
  assert.equal(DEFAULT_MAX_FILE_BYTES, 16 * 1024 * 1024);
  assert.equal(DEFAULT_MAX_TOTAL_BYTES, 128 * 1024 * 1024);
  assert.equal(DEFAULT_MAX_PATH_LENGTH, 512);
  assert.equal(DEFAULT_MAX_DEPTH, 12);
  assert.equal(DEFAULT_MOUNT_POINT, '/swg');
  assert.equal(DEFAULT_CONFLICT_POLICY, 'skip-newer');
  assert.equal(USER_FILES_MOUNT, '/swg');
});

// ============================================================================
// Regression tests for the 7 bugs found during fuzzing
// ============================================================================

test('BUG-1 (user-files.mjs:218-229): sanitizeDownloadName slices after trailing-dot strip, yielding ".." or trailing "."', () => {
  const dblDot = sanitizeDownloadName('a'.repeat(127) + '.z.txt');
  const trailingDot = sanitizeDownloadName('a'.repeat(127) + '.z.!');
  const reservedDblDot = sanitizeDownloadName('CON.' + 'a'.repeat(118) + '.b.txt');
  const reservedTrailingDot = sanitizeDownloadName('CON.' + 'a'.repeat(118) + '.b.!');
  assert.equal(dblDot.includes('..'), false, dblDot);
  assert.equal(trailingDot.endsWith('.'), false, trailingDot);
  assert.equal(reservedDblDot.includes('..'), false, reservedDblDot);
  assert.equal(reservedTrailingDot.endsWith('.'), false, reservedTrailingDot);
});

test('BUG-2 (profile-import.mjs:155): safeErrorMessage 256-char slice splits UTF-16 surrogate pair', async () => {
  const res = await applyProfileImport([{
    name: 'local_machine_options.iff',
    webkitRelativePath: 'local_machine_options.iff',
    size: 1,
    lastModified: 1,
    async arrayBuffer() { throw new Error('a'.repeat(255) + '😀' + 'b'); },
  }], makeMemoryFs().fs);
  assert.equal(hasLoneHighSurrogateAtEnd(res.failed[0].error), false, res.failed[0].error);
});

test('BUG-3 (profile-import.mjs:152): safeErrorMessage POSIX path redaction misses bracketed paths', async () => {
  const res = await applyProfileImport([{
    name: 'local_machine_options.iff',
    webkitRelativePath: 'local_machine_options.iff',
    size: 1,
    lastModified: 1,
    async arrayBuffer() { throw new Error('bad [/home/user/secret.cfg]'); },
  }], makeMemoryFs().fs);
  assert.doesNotMatch(res.failed[0].error, /\/home\/user\/secret\.cfg/);
});

test('BUG-4 (profile-import.mjs:1153-1156): applyProfileImport does not truncate plan.skipped[i].rawPath to limits.maxPathLength', async () => {
  const res = await applyProfileImport({
    toImport: [],
    skipped: [{ rawPath: 's'.repeat(200), relativePath: 'local_machine_options.iff', reason: 'existing-file' }],
    rejected: [],
    totalBytes: 0,
    mountPoint: '/swg',
    conflictPolicy: 'skip-newer',
    limits: { maxPathLength: 24 },
  }, makeMemoryFs().fs);
  assert.ok(res.skipped[0].rawPath.length <= 24, `got ${res.skipped[0].rawPath.length}`);
});

test('BUG-5 (profile-import.mjs:1224-1231): applyProfileImport does not truncate entry.relativePath on rejected custom plan entry', async () => {
  const longRel = 'profiles/alice/' + 'x'.repeat(200) + '.txt';
  const res = await applyProfileImport({
    toImport: [{
      source: { size: 1, bytes: new Uint8Array([65]) },
      rawPath: longRel,
      relativePath: longRel,
      targetPath: `/swg/${longRel}`,
      size: 1,
      mtimeMs: 1,
    }],
    skipped: [],
    rejected: [],
    totalBytes: 1,
    mountPoint: '/swg',
    conflictPolicy: 'skip-newer',
    limits: { maxPathLength: 24 },
  }, makeMemoryFs().fs);
  assert.ok(res.rejected[0].relativePath.length <= 24, `got ${res.rejected[0].relativePath.length}`);
});

test('BUG-6 (user-files.mjs:84-98): normalizeMountpoint keeps "." segments in mountpoint', () => {
  assert.equal(toAbsoluteUserFilePath('notes.txt', { mountpoint: '/a/./b' }), '/swg/notes.txt');
});

test('BUG-7 (profile-import.mjs:1308,1314): applyProfileImport reads error.code/error.size unguarded on read errors', async () => {
  const proxyErr = new Proxy({}, {
    get() { throw new Error('proxy-get-boom'); },
  });
  const res = await applyProfileImport([{
    name: 'local_machine_options.iff',
    webkitRelativePath: 'local_machine_options.iff',
    size: 1,
    lastModified: 1,
    async arrayBuffer() { throw proxyErr; },
  }], makeMemoryFs().fs);
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0].stage, 'read');
  assert.equal(res.failed[0].error, 'Read failed');
});
