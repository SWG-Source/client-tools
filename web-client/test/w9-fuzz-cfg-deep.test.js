import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  BLOCKED_EXTENSIONS,
  DEFAULT_ALLOWED_EXTENSIONS,
  discoverCfgIncludes,
  extractCfgIncludes,
  normalizeIncludePath,
} from '../lib/native-cfg-includes.js';

const sha256 = data => createHash('sha256').update(data).digest('hex');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, arr) {
  return arr[randInt(rng, 0, arr.length - 1)];
}

function withTempRoot(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'w9-fuzz-cfg-deep-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(root, relPath, content) {
  const full = join(root, relPath);
  const lastSlash = full.lastIndexOf('/');
  if (lastSlash > 0) mkdirSync(full.slice(0, lastSlash), { recursive: true });
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1');
  writeFileSync(full, buf);
  return buf;
}

function encodeUtf16Le(text, bomRepeats = 1, trailingBytes = Buffer.alloc(0)) {
  const boms = Buffer.alloc(bomRepeats * 2);
  for (let i = 0; i < bomRepeats; i++) {
    boms[i * 2] = 0xff;
    boms[i * 2 + 1] = 0xfe;
  }
  return Buffer.concat([boms, Buffer.from(text, 'utf16le'), trailingBytes]);
}

function encodeUtf16Be(text, bomRepeats = 1, trailingBytes = Buffer.alloc(0)) {
  const boms = Buffer.alloc(bomRepeats * 2);
  for (let i = 0; i < bomRepeats; i++) {
    boms[i * 2] = 0xfe;
    boms[i * 2 + 1] = 0xff;
  }
  const payload = Buffer.from(text, 'utf16le');
  payload.swap16();
  return Buffer.concat([boms, payload, trailingBytes]);
}

function encodeUtf8Bom(text, bomRepeats = 1) {
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  return Buffer.concat([...Array.from({ length: bomRepeats }, () => bom), Buffer.from(text, 'latin1')]);
}

function hasAnySegmentSymLink(root, relPath) {
  let cur = root;
  for (const seg of relPath.split('/')) {
    cur = join(cur, seg);
    if (lstatSync(cur).isSymbolicLink()) return true;
  }
  return false;
}

describe('W9 deep fuzz: UTF-16LE/BE/UTF-8 BOM, odd tail, repeated BOM, NUL, invalid surrogates', () => {
  it('handles UTF-16LE/BE BOM-only, odd trailing bytes, and repeated BOMs cleanly', () => {
    // Empty / 1-byte / BOM-only / BOM + single odd trailing byte
    for (const buf of [
      Buffer.alloc(0),
      Buffer.from([0xff]),
      Buffer.from([0xfe]),
      Buffer.from([0xff, 0xfe]),
      Buffer.from([0xfe, 0xff]),
      Buffer.from([0xff, 0xfe, 0x41]),
      Buffer.from([0xfe, 0xff, 0x41]),
      Buffer.from([0xff, 0xfe, 0xff, 0xfe, 0xff, 0xfe, 0x00]),
      Buffer.from([0xfe, 0xff, 0xfe, 0xff, 0xfe, 0xff, 0x99]),
    ]) {
      const parsed = extractCfgIncludes(buf);
      assert.deepEqual(parsed.includes, []);
      assert.deepEqual(parsed.rejected, []);
    }

    // Repeated BOMs + valid includes + odd trailing byte
    const body = '.include "alpha.cfg"\r\n.include \'beta.inc\'\r// .include "commented.cfg"\n.include gamma.cfg\n';
    for (const repeats of [1, 2, 5, 8]) {
      const le = encodeUtf16Le(body, repeats, Buffer.from([0x22]));
      const be = encodeUtf16Be(body, repeats, Buffer.from([0xab]));
      const u8 = encodeUtf8Bom(body, repeats);
      for (const [label, buf] of [['le', le], ['be', be], ['utf8', u8]]) {
        const res = extractCfgIncludes(buf);
        assert.deepEqual(
          res.includes.map(x => [x.raw, x.line]),
          [['alpha.cfg', 1], ['beta.inc', 2], ['gamma.cfg', 4]],
          `${label} repeats=${repeats}`,
        );
        assert.deepEqual(res.rejected, [], `${label} repeats=${repeats}`);
      }
    }

    // Odd trailing byte truncating the final closing quote yields unterminated-quote cleanly
    const leTrunc = encodeUtf16Le('.include "cut.cfg', 1, Buffer.from([0x22]));
    const beTrunc = encodeUtf16Be('.include "cut.cfg', 1, Buffer.from([0x00]));
    assert.deepEqual(extractCfgIncludes(leTrunc).rejected.map(r => r.reason), ['unterminated-quote']);
    assert.deepEqual(extractCfgIncludes(beTrunc).rejected.map(r => r.reason), ['unterminated-quote']);

    // TypedArray view with non-zero byteOffset / byteLength
    const rawLe = encodeUtf16Le('.include "view.cfg"\n', 2, Buffer.from([0x55]));
    const slab = Buffer.concat([Buffer.from([0xde, 0xad, 0xbe]), rawLe, Buffer.from([0xca, 0xfe])]);
    const view = new Uint8Array(slab.buffer, slab.byteOffset + 3, rawLe.length);
    assert.deepEqual(extractCfgIncludes(view).includes.map(x => x.raw), ['view.cfg']);

    // Invalid input types throw TypeError
    for (const bad of [null, undefined, 42, {}, []]) {
      assert.throws(() => extractCfgIncludes(bad), TypeError);
    }
  });

  it('rejects embedded NULs across UTF-16LE, UTF-16BE, and Latin-1', () => {
    const cases = [
      encodeUtf16Le('.include "a\0b.cfg"\n'),
      encodeUtf16Be('.include "a\0b.cfg"\n'),
      encodeUtf16Le('.include "ok.cfg"\0\n'),
      encodeUtf16Be('.include "ok.cfg" // tail\0\n'),
      encodeUtf16Le('.include a\0.inc\n', 3, Buffer.from([0x00])),
      encodeUtf16Be('.include a\0.inc\n', 3, Buffer.from([0x00])),
      Buffer.from('.include "x\0y.cfg"\n', 'latin1'),
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('.include z.cfg\0\n', 'latin1')]),
    ];
    for (const buf of cases) {
      const parsed = extractCfgIncludes(buf);
      assert.deepEqual(parsed.includes, []);
      assert.equal(parsed.rejected.length, 1);
      assert.equal(parsed.rejected[0].reason, 'nul-byte');
    }
  });

  it('survives invalid surrogate halves in UTF-16LE/BE without throwing or corrupting neighbor lines', () => {
    const badSurrogates = [
      [0x00, 0xd8], // lone high U+D800 (LE bytes)
      [0xff, 0xdb], // lone high U+DBFF
      [0x00, 0xdc], // lone low U+DC00
      [0xff, 0xdf], // lone low U+DFFF
      [0x00, 0xdc, 0x00, 0xd8], // reversed pair
    ];

    for (const leSurr of badSurrogates) {
      const surrLeBuf = Buffer.from(leSurr);
      const surrBeBuf = Buffer.from(leSurr);
      surrBeBuf.swap16();

      const lePayload = Buffer.concat([
        Buffer.from([0xff, 0xfe, 0xff, 0xfe]),
        Buffer.from('.include "before.cfg"\r\n# ', 'utf16le'),
        surrLeBuf,
        Buffer.from('\r\n', 'utf16le'),
        surrLeBuf,
        Buffer.from('\r\n.include "after.inc"\r\n', 'utf16le'),
        Buffer.from([0xd8]), // odd trailing high surrogate byte
      ]);

      const beFirst = Buffer.from('.include "before.cfg"\r\n# ', 'utf16le');
      beFirst.swap16();
      const beMid = Buffer.from('\r\n', 'utf16le');
      beMid.swap16();
      const beLast = Buffer.from('\r\n.include "after.inc"\r\n', 'utf16le');
      beLast.swap16();
      const bePayload = Buffer.concat([
        Buffer.from([0xfe, 0xff, 0xfe, 0xff]),
        beFirst,
        surrBeBuf,
        beMid,
        surrBeBuf,
        beLast,
        Buffer.from([0xdc]), // odd trailing low surrogate byte
      ]);

      for (const [enc, buf] of [['le', lePayload], ['be', bePayload]]) {
        const res = extractCfgIncludes(buf);
        assert.deepEqual(
          res.includes.map(x => [x.raw, x.line]),
          [['before.cfg', 1], ['after.inc', 4]],
          `${enc} surr=${surrLeBuf.toString('hex')}`,
        );
        assert.deepEqual(res.rejected, []);
      }
    }
  });

  it('fuzzes 300 Mulberry32 UTF-16LE/BE/UTF-8 encoded cfg payloads', () => {
    const rng = mulberry32(0x1601beef);
    const endings = ['\n', '\r\n', '\r'];
    const surrogates = ['\ud800', '\udbff', '\udc00', '\udfff', '\udc00\ud800'];
    const encodings = ['utf16le', 'utf16be', 'utf8bom', 'latin1'];
    const validTargets = ['a.cfg', 'b.inc', 'sub/c.cfg', 'd/e.inc'];

    for (let i = 0; i < 300; i++) {
      const enc = pick(rng, encodings);
      const lineCount = randInt(rng, 1, 10);
      const parts = [];
      const expectedValid = [];
      let sawBad = false;

      for (let ln = 0; ln < lineCount; ln++) {
        const kind = randInt(rng, 0, 6);
        const eol = ln === lineCount - 1 ? '' : pick(rng, endings);
        if (kind === 0) {
          const target = pick(rng, validTargets);
          const quote = pick(rng, ['"', "'", '']);
          parts.push(`.include ${quote}${target}${quote}${eol}`);
          expectedValid.push(target);
        } else if (kind === 1) {
          const cmt = pick(rng, ['//', '#', ';']);
          parts.push(`${cmt} .include "ignored.cfg" ${pick(rng, surrogates)}${eol}`);
        } else if (kind === 2) {
          parts.push(`.include "nul\0${pick(rng, validTargets)}"${eol}`);
          sawBad = true;
        } else if (kind === 3) {
          parts.push(`${pick(rng, surrogates)}setting=1${eol}`);
        } else if (kind === 4) {
          parts.push(`.include "open.cfg${eol}`);
          sawBad = true;
        } else if (kind === 5) {
          parts.push(`key=val_${randInt(rng, 0, 999)}${eol}`);
        } else {
          parts.push(`.include ""${eol}`);
          sawBad = true;
        }
      }

      const text = parts.join('');
      const repeats = randInt(rng, 1, 5);
      const oddTail = rng() < 0.5 ? Buffer.from([randInt(rng, 0, 255)]) : Buffer.alloc(0);

      let buf;
      if (enc === 'utf16le') buf = encodeUtf16Le(text, repeats, oddTail);
      else if (enc === 'utf16be') buf = encodeUtf16Be(text, repeats, oddTail);
      else if (enc === 'utf8bom') buf = encodeUtf8Bom(text, repeats);
      else buf = Buffer.from(text, 'latin1');

      const a = extractCfgIncludes(buf);
      const b = extractCfgIncludes(buf);
      assert.deepEqual(a, b, `iter ${i} determinism`);

      for (const inc of a.includes) {
        assert.equal(typeof inc.raw, 'string');
        assert.ok(!inc.raw.includes('\0'), `iter ${i}: accepted NUL in ${inc.raw}`);
        assert.ok(Number.isInteger(inc.line) && inc.line >= 1);
      }
      for (const rej of a.rejected) {
        assert.equal(typeof rej.reason, 'string');
        assert.ok(Number.isInteger(rej.line) && rej.line >= 1);
      }
      if (!sawBad && oddTail.length === 0) {
        assert.deepEqual(a.includes.map(x => x.raw), expectedValid, `iter ${i} ${enc}`);
      }
    }
  });
});

describe('W9 deep fuzz: double-extension disguises, secret basenames, Windows reserved names', () => {
  it('blocks double-extension disguises, secret basenames, dotfiles, and reserved device names', () => {
    const blockedCases = [
      'secret.pem.cfg',
      'server.key.inc',
      'prod.env.cfg',
      'backup.p12.inc',
      'chain.pfx.cfg',
      'cert.crt.inc',
      'drop.exe.cfg',
      'loader.dll.inc',
      'run.ps1.cfg',
      'hook.sh.inc',
      'script.js.cfg',
      'mod.py.inc',
      'app.com.cfg',
      'multi.a.env.b.cfg',
      'nested/secret.pem.inc',
      'id_rsa.inc',
      'id_rsa.cfg',
      'id_dsa.inc',
      'id_ecdsa.cfg',
      'id_ed25519.inc',
      'sub/ID_RSA.CFG',
      'backup.id_ed25519.inc',
      'id_rsa.backup.cfg',
    ];
    for (const p of blockedCases) {
      assert.deepEqual(normalizeIncludePath(p), { ok: false, reason: 'blocked-extension' }, p);
    }

    const dotfileCases = [
      '.env.cfg',
      '.env.inc',
      '.pem.cfg',
      '.git/client.cfg',
      'sub/.hidden.inc',
      'sub/..env.cfg',
      '...cfg',
    ];
    for (const p of dotfileCases) {
      assert.deepEqual(normalizeIncludePath(p), { ok: false, reason: 'dotfile' }, p);
    }

    const reservedCases = [
      'con .inc',
      'lpt1   .cfg',
      'com\u00b9.cfg',
      'COM\u00b2.inc',
      'lpt\u00b3.cfg',
      'con\u00a0.cfg',
      'aux  .cfg',
      'prn .inc',
      'nul   .cfg',
      'sub/con .cfg',
      'sub/lpt9   /a.cfg',
      'con..cfg',
      'con . .cfg',
      'COM1.foo.cfg',
      'LPT3.bar.inc',
    ];
    for (const p of reservedCases) {
      assert.deepEqual(normalizeIncludePath(p), { ok: false, reason: 'reserved-name' }, p);
    }

    // Legitimate lookalikes stay allowed
    for (const ok of [
      'console.cfg',
      'auxiliary.inc',
      'nullify.cfg',
      'common.inc',
      'printer.cfg',
      'com0.cfg',
      'lpt0.inc',
      'env_config.cfg',
      'pemdas.inc',
      'keybinds.cfg',
      'id_rsa_notes.cfg',
    ]) {
      assert.equal(normalizeIncludePath(ok).ok, true, ok);
    }

    // Control characters and NUL always rejected
    for (let code = 1; code < 0x20; code++) {
      assert.deepEqual(
        normalizeIncludePath(`a${String.fromCharCode(code)}.cfg`),
        { ok: false, reason: 'control-char' },
        `code=${code}`,
      );
    }
    assert.deepEqual(normalizeIncludePath('a\x7f.cfg'), { ok: false, reason: 'control-char' });
    assert.deepEqual(normalizeIncludePath('a\0.cfg'), { ok: false, reason: 'nul-byte' });
  });

  it('fuzzes 500 Mulberry32 adversarial include paths and verifies confinement invariants', () => {
    const rng = mulberry32(0x9e3779b9);
    const blockedList = Array.from(BLOCKED_EXTENSIONS);
    const reservedStems = ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9', 'com\u00b9', 'com\u00b2', 'lpt\u00b3'];
    const secretNames = ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'];
    const safeStems = ['client', 'audio', 'gfx', 'hud', 'input', 'world'];
    const safeDirs = ['', 'sub/', 'a/b/', './', 'sub\\', 'dir/nested/'];
    const badDirs = ['.git/', 'sub/.hidden/', '../', 'a/../../', '/abs/', 'C:\\', 'con /', 'lpt1   /'];
    const allowedExts = ['.cfg', '.inc', '.CFG', '.INC'];
    const disallowedExts = ['.txt', '.json', '.bak', '.log', ''];

    for (let i = 0; i < 500; i++) {
      const mode = randInt(rng, 0, 7);
      let candidate;
      let expectedReason = null;

      if (mode === 0) {
        // Double-extension disguise
        const dir = pick(rng, safeDirs);
        const ext = pick(rng, allowedExts);
        candidate = `${dir}${pick(rng, safeStems)}${pick(rng, blockedList)}${ext}`;
        expectedReason = 'blocked-extension';
      } else if (mode === 1) {
        // Secret basename disguise
        const dir = pick(rng, safeDirs);
        const s = pick(rng, secretNames);
        const name = rng() < 0.5 ? s.toUpperCase() : `${pick(rng, safeStems)}.${s}`;
        candidate = `${dir}${name}${pick(rng, allowedExts)}`;
        expectedReason = 'blocked-extension';
      } else if (mode === 2) {
        // Reserved Windows device name with spaces / superscripts / case
        const dir = pick(rng, safeDirs);
        let stem = pick(rng, reservedStems);
        if (rng() < 0.5) stem = stem.toUpperCase();
        const pad = ' '.repeat(randInt(rng, 0, 4));
        const mid = rng() < 0.4 ? '.extra' : '';
        candidate = `${dir}${stem}${pad}${mid}${pick(rng, allowedExts)}`;
        expectedReason = 'reserved-name';
      } else if (mode === 3) {
        // Dotfile or hidden dir
        const dir = pick(rng, safeDirs);
        const dotName = pick(rng, ['.env.cfg', '.env.inc', '.secret.cfg', '.hidden/a.cfg', '..cfg']);
        candidate = `${dir}${dotName}`;
        expectedReason = 'dotfile';
      } else if (mode === 4) {
        // Traversal / absolute / reserved dir
        const badDir = pick(rng, badDirs);
        candidate = `${badDir}${pick(rng, safeStems)}${pick(rng, allowedExts)}`;
      } else if (mode === 5) {
        // Disallowed extension
        const dir = pick(rng, safeDirs);
        candidate = `${dir}${pick(rng, safeStems)}${pick(rng, disallowedExts)}`;
        expectedReason = 'disallowed-extension';
      } else if (mode === 6) {
        // Direct blocked extension
        const dir = pick(rng, safeDirs);
        candidate = `${dir}${pick(rng, safeStems)}${pick(rng, blockedList)}`;
        expectedReason = 'blocked-extension';
      } else {
        // Valid path
        const dir = pick(rng, safeDirs);
        candidate = `${dir}${pick(rng, safeStems)}_${randInt(rng, 0, 99)}${pick(rng, allowedExts)}`;
      }

      const res = normalizeIncludePath(candidate);
      if (expectedReason !== null) {
        assert.deepEqual(res, { ok: false, reason: expectedReason }, `iter ${i}: ${JSON.stringify(candidate)}`);
      }
      if (res.ok) {
        assert.ok(!res.relPath.includes('\\'), candidate);
        assert.ok(!res.relPath.startsWith('/'), candidate);
        assert.ok(!res.relPath.endsWith('/'), candidate);
        assert.ok(!res.relPath.includes('\0'), candidate);
        for (const seg of res.segments) {
          assert.ok(seg !== '' && seg !== '.' && seg !== '..', candidate);
          assert.ok(!seg.startsWith('.'), candidate);
        }
        const leaf = res.segments[res.segments.length - 1].toLowerCase();
        assert.ok(leaf.endsWith('.cfg') || leaf.endsWith('.inc'), candidate);
        const parts = leaf.split('.');
        for (let k = 1; k < parts.length - 1; k++) {
          assert.ok(!BLOCKED_EXTENSIONS.has(`.${parts[k]}`), candidate);
        }
      }
    }
  });
});

describe('W9 deep fuzz: custom allowedExtensions validation', () => {
  it('rejects non-array/Set and malformed/regex-token extensions with TypeError', () => {
    const badContainers = [
      null,
      'cfg',
      '.cfg',
      123,
      true,
      {},
      { 0: '.cfg', length: 1 },
      /\.cfg$/,
      () => ['.cfg'],
    ];
    for (const bad of badContainers) {
      assert.throws(() => normalizeIncludePath('a.cfg', { allowedExtensions: bad }), TypeError);
    }

    const sparse = [];
    sparse[1] = '.cfg';
    const badTokens = [
      'cfg',
      '.',
      '',
      '..cfg',
      '../cfg',
      '.*',
      '.c+g',
      '.(cfg)',
      '.cfg$',
      '^.cfg',
      '.[a]',
      '.cfg/',
      '.cfg\\',
      '.cfg ',
      ' .cfg',
      '.cfg\n',
      '.cfg\0',
      '.a.b',
      123,
      undefined,
      null,
      Symbol('cfg'),
      Object.create(null),
    ];
    for (const tok of badTokens) {
      assert.throws(
        () => normalizeIncludePath('a.cfg', { allowedExtensions: [tok] }),
        TypeError,
        `token=${String(typeof tok === 'symbol' ? tok.description : typeof tok)}`,
      );
    }
    assert.throws(() => normalizeIncludePath('a.cfg', { allowedExtensions: sparse }), TypeError);

    withTempRoot(root => {
      assert.throws(() => discoverCfgIncludes(root, { allowedExtensions: 'cfg' }), TypeError);
      assert.throws(() => discoverCfgIncludes(root, { allowedExtensions: ['.*'] }), TypeError);
    });
  });

  it('normalizes uppercase/duplicate Array and Set values, honors empty sets, and never re-enables blocked extensions', () => {
    assert.equal(Object.isFrozen(DEFAULT_ALLOWED_EXTENSIONS), true);

    // Uppercase + duplicates (Array & Set)
    for (const allowedExtensions of [
      ['.CFG', '.cfg', '.InC', '.INC', '.INI', '.ini'],
      new Set(['.CFG', '.cfg', '.INI', '.ini']),
    ]) {
      assert.equal(normalizeIncludePath('x.INI', { allowedExtensions }).ok, true);
      assert.equal(normalizeIncludePath('x.cfg', { allowedExtensions }).ok, true);
    }

    // Empty set rejects everything
    for (const empty of [[], new Set()]) {
      assert.deepEqual(normalizeIncludePath('client.cfg', { allowedExtensions: empty }), {
        ok: false,
        reason: 'disallowed-extension',
      });
      assert.deepEqual(normalizeIncludePath('secret.pem', { allowedExtensions: empty }), {
        ok: false,
        reason: 'blocked-extension',
      });
      assert.deepEqual(normalizeIncludePath('.env', { allowedExtensions: empty }), {
        ok: false,
        reason: 'dotfile',
      });
      assert.deepEqual(normalizeIncludePath('con .inc', { allowedExtensions: empty }), {
        ok: false,
        reason: 'reserved-name',
      });
    }

    withTempRoot(root => {
      writeFile(root, 'client.cfg', '.include "a.ini"\n.include "b.pem"\n.include "c.env"\n.include "id_rsa.ini"\n.include "d.env.ini"\n');
      writeFile(root, 'a.ini', 'ok=1\n');
      writeFile(root, 'b.pem', 'pem=1\n');
      writeFile(root, 'c.env', 'env=1\n');
      writeFile(root, 'id_rsa.ini', 'rsa=1\n');
      writeFile(root, 'd.env.ini', 'double=1\n');

      const emptyManifest = discoverCfgIncludes(root, { seeds: ['client.cfg'], allowedExtensions: new Set() });
      assert.deepEqual(emptyManifest.files, []);
      assert.deepEqual(emptyManifest.rejected, [
        { raw: 'client.cfg', relPath: null, includedBy: null, reason: 'disallowed-extension' },
      ]);

      // Trying to re-enable EVERY blocked extension still fails
      const tryAllBlocked = ['.cfg', '.INI', ...Array.from(BLOCKED_EXTENSIONS)];
      const m = discoverCfgIncludes(root, { seeds: ['client.cfg'], allowedExtensions: tryAllBlocked });
      assert.deepEqual(m.files.map(f => f.relPath), ['client.cfg', 'a.ini']);
      assert.deepEqual(
        m.rejected.map(r => [r.raw, r.reason]),
        [
          ['b.pem', 'blocked-extension'],
          ['c.env', 'blocked-extension'],
          ['id_rsa.ini', 'blocked-extension'],
          ['d.env.ini', 'blocked-extension'],
        ],
      );
    });

    // Mulberry32 fuzz over 200 custom allowlist subsets
    const rng = mulberry32(0xa1100001);
    const blockedArr = Array.from(BLOCKED_EXTENSIONS);
    const customPool = ['.cfg', '.CFG', '.inc', '.INC', '.ini', '.INI', '.txt', '.opt', '.dat'];
    for (let i = 0; i < 200; i++) {
      const list = [];
      for (let j = 0; j < randInt(rng, 0, 5); j++) list.push(pick(rng, customPool));
      for (let j = 0; j < randInt(rng, 1, 5); j++) {
        const b = pick(rng, blockedArr);
        list.push(rng() < 0.5 ? b.toUpperCase() : b);
      }
      const allowedExtensions = rng() < 0.5 ? list : new Set(list);
      const probed = pick(rng, blockedArr);
      const res = normalizeIncludePath(`target${probed}`, { allowedExtensions });
      assert.deepEqual(res, { ok: false, reason: 'blocked-extension' }, `iter ${i}: ${probed}`);
      const dbl = normalizeIncludePath(`target${probed}.ini`, { allowedExtensions });
      assert.deepEqual(dbl, { ok: false, reason: 'blocked-extension' }, `iter ${i}: double ${probed}`);
    }
  });
});

describe('W9 deep fuzz: 40 randomized Mulberry32 discovery graphs', () => {
  it('enforces all confinement, cap, cycle, deduplication, and determinism invariants across 40 graphs', () => {
    const rng = mulberry32(0xc0ffee42);
    const seenReasons = new Set();
    let totalCycles = 0;
    let totalMissing = 0;
    let totalFilesAccepted = 0;

    for (let g = 0; g < 40; g++) {
      withTempRoot(root => {
        withTempRoot(outside => {
          const outsideSecret = writeFile(outside, 'outside.cfg', 'OUTSIDE_SECRET=1\n');
          mkdirSync(join(outside, 'extdir'), { recursive: true });
          writeFile(outside, 'extdir/leaked.cfg', 'OUTSIDE_DIR_SECRET=1\n');

          const validNodes = [];
          const nodeCount = randInt(rng, 5, 10);
          for (let n = 0; n < nodeCount; n++) {
            const subdir = pick(rng, ['', 'sub/', 'nested/deep/']);
            const ext = pick(rng, ['.cfg', '.inc']);
            validNodes.push(`${subdir}n${n}${ext}`);
          }

          // Create special trap files on disk
          const trapFiles = [
            '.env',
            '.env.cfg',
            'sub/.hidden.cfg',
            'secret.pem',
            'secret.pem.cfg',
            'id_rsa.inc',
            'con .inc',
            'lpt1   .cfg',
            'com\u00b9.cfg',
            'settings.json',
            'notes.txt',
          ];
          for (const t of trapFiles) {
            writeFile(root, t, `TRAP=${t}\n`);
          }

          // Symlinks (leaf out, leaf in, dir out, dangling)
          const symOut = 'sym_out.cfg';
          const symIn = 'sym_in.cfg';
          const symDir = 'sym_dir';
          const symDangle = 'sym_dangle.cfg';
          symlinkSync(join(outside, 'outside.cfg'), join(root, symOut));
          symlinkSync(join(root, validNodes[0]), join(root, symIn));
          symlinkSync(join(outside, 'extdir'), join(root, symDir));
          symlinkSync(join(outside, 'does_not_exist.cfg'), join(root, symDangle));

          // Directory masquerading as .cfg
          const dirAsCfg = 'folder.cfg';
          mkdirSync(join(root, dirAsCfg), { recursive: true });

          // Hardlink pair
          const hardOrig = 'hard_orig.cfg';
          const hardLink = 'hard_link.cfg';
          writeFile(root, hardOrig, `[Hard]\ngraph=${g}\n`);
          linkSync(join(root, hardOrig), join(root, hardLink));

          // Populate valid nodes with randomized directed edges (cycles, diamonds, traps, missing, traversal)
          const specialRefs = [
            ...trapFiles,
            symOut,
            symIn,
            `${symDir}/leaked.cfg`,
            symDangle,
            dirAsCfg,
            hardOrig,
            hardLink,
            '../outside.cfg',
            '/etc/passwd',
            'missing_a.cfg',
            'missing_a.cfg',
            'missing_b.inc',
          ];
          const nodeBytes = new Map();
          for (let n = 0; n < validNodes.length; n++) {
            const rel = validNodes[n];
            const lines = [`[Node${n}]`, `g=${g}`];
            const edgeCount = randInt(rng, 2, 6);
            for (let e = 0; e < edgeCount; e++) {
              const choice = randInt(rng, 0, 9);
              if (choice < 5) {
                // Edge to another valid node (including self for cycles and ./ or \\ variants for diamonds)
                let target = pick(rng, validNodes);
                const variant = randInt(rng, 0, 3);
                if (variant === 1) target = `./${target}`;
                else if (variant === 2) target = target.replaceAll('/', '\\');
                const q = pick(rng, ['"', "'", '']);
                lines.push(`.include ${q}${target}${q}`);
              } else if (choice < 8) {
                const ref = pick(rng, specialRefs);
                const q = ref.includes(' ') ? '"' : pick(rng, ['"', "'"]);
                lines.push(`.include ${q}${ref}${q}`);
              } else if (choice === 8) {
                lines.push(`# .include "commented_${n}_${e}.cfg"`);
              } else {
                lines.push(`.include "nul\0bad.cfg"`);
              }
            }
            const rawText = lines.join(pick(rng, ['\n', '\r\n', '\r'])) + '\n';
            const encMode = randInt(rng, 0, 5);
            let buf;
            if (encMode === 0) buf = encodeUtf16Le(rawText, randInt(rng, 1, 3), rng() < 0.3 ? Buffer.from([0x7f]) : Buffer.alloc(0));
            else if (encMode === 1) buf = encodeUtf16Be(rawText, randInt(rng, 1, 3), rng() < 0.3 ? Buffer.from([0x55]) : Buffer.alloc(0));
            else if (encMode === 2) buf = encodeUtf8Bom(rawText, randInt(rng, 1, 3));
            else buf = Buffer.from(rawText, 'latin1');
            writeFile(root, rel, buf);
            nodeBytes.set(rel, buf);
          }

          // Tight caps + alternate rejectHardlinks / allowedExtensions
          const maxDepth = randInt(rng, 0, 4);
          const maxFiles = randInt(rng, 0, 8);
          const maxFileBytes = randInt(rng, 64, 512);
          const maxTotalBytes = randInt(rng, 0, 1024);
          const rejectHardlinks = g % 5 !== 0; // test false on 8/40 graphs, true on 32/40
          const customAllowed = g % 4 === 0 ? ['.CFG', '.inc', '.INI', '.pem', '.env'] : DEFAULT_ALLOWED_EXTENSIONS;
          const seedCount = randInt(rng, 1, 3);
          const seeds = [];
          for (let s = 0; s < seedCount; s++) {
            seeds.push(s === 0 ? validNodes[0] : pick(rng, [...validNodes, '.env', 'secret.pem.cfg', 'missing_seed.cfg']));
          }

          const opts = {
            seeds,
            maxDepth,
            maxFiles,
            maxFileBytes,
            maxTotalBytes,
            rejectHardlinks,
            allowedExtensions: customAllowed,
          };

          const runA = discoverCfgIncludes(root, opts);
          const runB = discoverCfgIncludes(root, opts);
          assert.deepEqual(runA, runB, `graph ${g} non-deterministic`);

          // Invariants on admitted files
          assert.ok(runA.files.length <= maxFiles, `graph ${g}: exceeded maxFiles`);
          const admittedSet = new Set();
          const depthMap = new Map();
          let sumBytes = 0;

          for (const f of runA.files) {
            assert.ok(!admittedSet.has(f.relPath), `graph ${g}: duplicate file ${f.relPath}`);
            admittedSet.add(f.relPath);

            assert.ok(f.bytes <= maxFileBytes, `graph ${g}: file ${f.relPath} exceeded maxFileBytes`);
            sumBytes += f.bytes;

            const depth = f.includedBy === null ? 0 : depthMap.get(f.includedBy) + 1;
            assert.ok(Number.isInteger(depth) && depth <= maxDepth, `graph ${g}: depth=${depth} > ${maxDepth}`);
            depthMap.set(f.relPath, depth);

            // Must pass strict allowlist and never be a trap/symlink/outside file
            assert.equal(normalizeIncludePath(f.relPath, { allowedExtensions: customAllowed }).ok, true, f.relPath);
            assert.equal(hasAnySegmentSymLink(root, f.relPath), false, `graph ${g}: symlink admitted ${f.relPath}`);

            const full = join(root, f.relPath);
            const st = lstatSync(full);
            assert.equal(st.isFile(), true);
            if (rejectHardlinks) assert.equal(st.nlink, 1, `graph ${g}: hardlink admitted ${f.relPath}`);

            const onDisk = readFileSync(full);
            assert.equal(f.bytes, onDisk.length);
            assert.equal(f.sha256, sha256(onDisk));
            assert.notEqual(f.sha256, sha256(outsideSecret));
          }

          assert.ok(sumBytes <= maxTotalBytes, `graph ${g}: sumBytes=${sumBytes} > ${maxTotalBytes}`);
          totalFilesAccepted += runA.files.length;

          // Missing deduplication & disjoint from admitted files
          const missingSet = new Set();
          for (const m of runA.missing) {
            assert.ok(!missingSet.has(m.relPath), `graph ${g}: duplicate missing ${m.relPath}`);
            missingSet.add(m.relPath);
            assert.ok(!admittedSet.has(m.relPath), `graph ${g}: missing also admitted ${m.relPath}`);
          }
          totalMissing += runA.missing.length;

          // Cycle integrity
          for (const c of runA.cycles) {
            assert.ok(Array.isArray(c.stack) && c.stack.length >= 2, `graph ${g}: bad cycle stack`);
            assert.equal(c.stack[c.stack.length - 1], c.relPath);
            assert.ok(c.stack.includes(c.includedBy));
          }
          totalCycles += runA.cycles.length;

          // Rejection reason tracking
          for (const r of runA.rejected) {
            assert.equal(typeof r.reason, 'string');
            assert.ok(r.reason.length > 0);
            seenReasons.add(r.reason);
          }

          // Suppress unused warning while keeping nodeBytes documented for graph contents
          assert.equal(nodeBytes.size, validNodes.length);
        });
      });
    }

    // Confirm the 40-graph fuzz genuinely exercised all major security & cap paths (non-vacuous)
    assert.ok(totalFilesAccepted > 0, 'expected admitted files across 40 graphs');
    assert.ok(totalCycles > 0, 'expected detected cycles across 40 graphs');
    assert.ok(totalMissing > 0, 'expected missing entries across 40 graphs');
    for (const expected of [
      'dotfile',
      'blocked-extension',
      'reserved-name',
      'symlink',
      'hardlink',
      'traversal',
      'absolute',
      'nul-byte',
    ]) {
      assert.ok(seenReasons.has(expected), `expected rejection reason '${expected}' in 40-graph fuzz; saw ${[...seenReasons].sort().join(', ')}`);
    }
    assert.ok(
      seenReasons.has('max-depth') || seenReasons.has('max-files') || seenReasons.has('max-total-bytes') || seenReasons.has('max-file-bytes'),
      `expected at least one cap rejection; saw ${[...seenReasons].sort().join(', ')}`,
    );
  });
});
