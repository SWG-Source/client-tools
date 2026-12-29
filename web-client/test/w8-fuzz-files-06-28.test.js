import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_MAX_DEPTH,
  discoverCfgIncludes,
  extractCfgIncludes,
  normalizeIncludePath,
} from '../lib/native-cfg-includes.js';
import {
  OPEN_READ,
  createArchiveHandlePool,
  formatStamp,
  makeHandleKey,
  parseStamp,
} from '../lib/native-archive-handles.js';

// Deterministic Mulberry32 PRNG (never uses Math.random).
function createRng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function makeTempDir(prefix = 'w8-fuzz-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function withTempDir(prefix, fn) {
  const dir = makeTempDir(prefix);
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeCfg(root, relPath, content) {
  const full = join(root, relPath);
  const lastSlash = full.lastIndexOf('/');
  if (lastSlash > 0) mkdirSync(full.slice(0, lastSlash), { recursive: true });
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1');
  writeFileSync(full, buf);
  return buf;
}

function makeArchiveFile(dir, name, content) {
  const path = join(dir, name);
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  writeFileSync(path, buf);
  const stat = lstatSync(path, { bigint: true });
  return {
    path,
    bytes: buf,
    stat,
    stamp: formatStamp(stat),
    length: buf.length,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function delayMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasMkfifo(fifoPath) {
  try {
    execFileSync('mkfifo', [fifoPath], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// FILES-06: lib/native-cfg-includes.js adversarial & fuzz tests
// ============================================================================

describe('W8 fuzz FILES-06: lib/native-cfg-includes.js', () => {
  it('enforces exact depth chain boundaries (maxDepth-1, maxDepth, maxDepth+1) including DEFAULT_MAX_DEPTH', () => {
    withTempDir('w8-f06-depth-', (root) => {
      const chainLen = DEFAULT_MAX_DEPTH + 3; // 0..10
      for (let i = 0; i < chainLen; i++) {
        const body = i + 1 < chainLen ? `.include "d${i + 1}.cfg"\n` : 'leaf=1\n';
        writeCfg(root, `d${i}.cfg`, body);
      }

      // maxDepth - 1 relative to chain end (7): stops at d7, rejects d8.
      const mMinus = discoverCfgIncludes(root, { seeds: ['d0.cfg'], maxDepth: DEFAULT_MAX_DEPTH - 1 });
      assert.equal(mMinus.files.length, DEFAULT_MAX_DEPTH);
      assert.equal(mMinus.files.at(-1).relPath, `d${DEFAULT_MAX_DEPTH - 1}.cfg`);
      assert.deepEqual(mMinus.rejected, [
        { raw: `d${DEFAULT_MAX_DEPTH}.cfg`, relPath: `d${DEFAULT_MAX_DEPTH}.cfg`, includedBy: `d${DEFAULT_MAX_DEPTH - 1}.cfg`, reason: 'max-depth' },
      ]);

      // Exact default maxDepth (8): stops at d8, rejects d9.
      const mExact = discoverCfgIncludes(root, { seeds: ['d0.cfg'] });
      assert.equal(mExact.files.length, DEFAULT_MAX_DEPTH + 1);
      assert.equal(mExact.files.at(-1).relPath, `d${DEFAULT_MAX_DEPTH}.cfg`);
      assert.deepEqual(mExact.rejected, [
        { raw: `d${DEFAULT_MAX_DEPTH + 1}.cfg`, relPath: `d${DEFAULT_MAX_DEPTH + 1}.cfg`, includedBy: `d${DEFAULT_MAX_DEPTH}.cfg`, reason: 'max-depth' },
      ]);

      // maxDepth + 1 (9): stops at d9, rejects d10.
      const mPlus = discoverCfgIncludes(root, { seeds: ['d0.cfg'], maxDepth: DEFAULT_MAX_DEPTH + 1 });
      assert.equal(mPlus.files.length, DEFAULT_MAX_DEPTH + 2);
      assert.equal(mPlus.files.at(-1).relPath, `d${DEFAULT_MAX_DEPTH + 1}.cfg`);
      assert.deepEqual(mPlus.rejected, [
        { raw: `d${DEFAULT_MAX_DEPTH + 2}.cfg`, relPath: `d${DEFAULT_MAX_DEPTH + 2}.cfg`, includedBy: `d${DEFAULT_MAX_DEPTH + 1}.cfg`, reason: 'max-depth' },
      ]);

      // maxDepth = 0 rejects depth-1 immediately.
      const mZero = discoverCfgIncludes(root, { seeds: ['d0.cfg'], maxDepth: 0 });
      assert.deepEqual(mZero.files.map((f) => f.relPath), ['d0.cfg']);
      assert.deepEqual(mZero.rejected.map((r) => [r.relPath, r.reason]), [['d1.cfg', 'max-depth']]);

      // maxDepth = chainLen admits entire chain cleanly.
      const mAll = discoverCfgIncludes(root, { seeds: ['d0.cfg'], maxDepth: chainLen });
      assert.equal(mAll.files.length, chainLen);
      assert.deepEqual(mAll.rejected, []);
      assert.deepEqual(mAll.cycles, []);
      assert.deepEqual(mAll.missing, []);
    });
  });

  it('handles multi-level diamond DAGs, alternate path spellings, and deep-first then shallow-first reachability', () => {
    withTempDir('w8-f06-diamond-', (root) => {
      // Wide 4-layer diamond with equivalent ./ and backslash spellings.
      writeCfg(root, 'root.cfg', [
        '.include "l1a.cfg"',
        '.include "./l1b.cfg"',
        '.include "l1c.cfg"',
      ].join('\n'));
      writeCfg(root, 'l1a.cfg', '.include "sub/l2a.cfg"\n.include "sub\\\\l2b.cfg"\n');
      writeCfg(root, 'l1b.cfg', '.include "./sub/l2a.cfg"\n.include "./sub//l2b.cfg"\n');
      writeCfg(root, 'l1c.cfg', '.include "sub\\\\l2b.cfg"\n.include "sub/l2a.cfg"\n');
      writeCfg(root, 'sub/l2a.cfg', '.include "sink.cfg"\n');
      writeCfg(root, 'sub/l2b.cfg', '.include "./sink.cfg"\n');
      writeCfg(root, 'sink.cfg', 'final=true\n');

      const manifest = discoverCfgIncludes(root, { seeds: ['root.cfg'] });
      assert.deepEqual(manifest.cycles, []);
      assert.deepEqual(manifest.missing, []);
      assert.deepEqual(manifest.rejected, []);
      assert.deepEqual(
        manifest.files.map((f) => [f.relPath, f.includedBy]),
        [
          ['root.cfg', null],
          ['l1a.cfg', 'root.cfg'],
          ['sub/l2a.cfg', 'l1a.cfg'],
          ['sink.cfg', 'sub/l2a.cfg'],
          ['sub/l2b.cfg', 'l1a.cfg'],
          ['l1b.cfg', 'root.cfg'],
          ['l1c.cfg', 'root.cfg'],
        ],
      );

      // Deep-first exceeds maxDepth=1, then shallow-first admits target.cfg cleanly.
      writeCfg(root, 'entry.cfg', '.include "mid.cfg"\n.include "target.cfg"\n');
      writeCfg(root, 'mid.cfg', '.include "target.cfg"\n');
      writeCfg(root, 'target.cfg', 'ok=1\n');

      const depthRevisit = discoverCfgIncludes(root, { seeds: ['entry.cfg'], maxDepth: 1 });
      assert.deepEqual(
        depthRevisit.files.map((f) => [f.relPath, f.includedBy]),
        [
          ['entry.cfg', null],
          ['mid.cfg', 'entry.cfg'],
          ['target.cfg', 'entry.cfg'],
        ],
      );
      assert.deepEqual(depthRevisit.rejected, [
        { raw: 'target.cfg', relPath: 'target.cfg', includedBy: 'mid.cfg', reason: 'max-depth' },
      ]);
      assert.deepEqual(depthRevisit.cycles, []);
    });
  });

  it('detects self-include, 3-node mutual cycle, 5-node mutual cycle, and cycle precedence at maxDepth', () => {
    withTempDir('w8-f06-cycles-', (root) => {
      // Self-include with alternate spelling.
      writeCfg(root, 'self.cfg', '.include "self.cfg"\n.include "./self.cfg"\n');
      const selfRes = discoverCfgIncludes(root, { seeds: ['self.cfg'], maxDepth: 0 });
      assert.deepEqual(selfRes.files.map((f) => f.relPath), ['self.cfg']);
      assert.deepEqual(selfRes.rejected, []);
      assert.deepEqual(selfRes.cycles, [
        { relPath: 'self.cfg', includedBy: 'self.cfg', stack: ['self.cfg', 'self.cfg'] },
        { relPath: 'self.cfg', includedBy: 'self.cfg', stack: ['self.cfg', 'self.cfg'] },
      ]);

      // 3-node mutual cycle.
      writeCfg(root, 't0.cfg', '.include "t1.cfg"\n');
      writeCfg(root, 't1.cfg', '.include "t2.cfg"\n');
      writeCfg(root, 't2.cfg', '.include "t0.cfg"\n');
      const triRes = discoverCfgIncludes(root, { seeds: ['t0.cfg'], maxDepth: 2 });
      assert.deepEqual(triRes.files.map((f) => f.relPath), ['t0.cfg', 't1.cfg', 't2.cfg']);
      assert.deepEqual(triRes.rejected, []);
      assert.deepEqual(triRes.cycles, [
        { relPath: 't0.cfg', includedBy: 't2.cfg', stack: ['t0.cfg', 't1.cfg', 't2.cfg', 't0.cfg'] },
      ]);

      // 5-node mutual cycle plus overlapping chord (figure-8).
      for (let i = 0; i < 5; i++) {
        const next = (i + 1) % 5;
        const extra = i === 2 ? '.include "p0.cfg"\n' : i === 4 ? '.include "p2.cfg"\n' : '';
        writeCfg(root, `p${i}.cfg`, `.include "p${next}.cfg"\n${extra}`);
      }
      const fiveRes = discoverCfgIncludes(root, { seeds: ['p0.cfg'], maxDepth: 4 });
      assert.deepEqual(fiveRes.files.map((f) => f.relPath), ['p0.cfg', 'p1.cfg', 'p2.cfg', 'p3.cfg', 'p4.cfg']);
      assert.deepEqual(fiveRes.rejected, []);
      assert.deepEqual(fiveRes.cycles, [
        { relPath: 'p0.cfg', includedBy: 'p4.cfg', stack: ['p0.cfg', 'p1.cfg', 'p2.cfg', 'p3.cfg', 'p4.cfg', 'p0.cfg'] },
        { relPath: 'p2.cfg', includedBy: 'p4.cfg', stack: ['p0.cfg', 'p1.cfg', 'p2.cfg', 'p3.cfg', 'p4.cfg', 'p2.cfg'] },
        { relPath: 'p0.cfg', includedBy: 'p2.cfg', stack: ['p0.cfg', 'p1.cfg', 'p2.cfg', 'p0.cfg'] },
      ]);
    });
  });

  it('rejects hardlinks by default (including cross-root links), symlinks, dirs, non-dir parents, and FIFOs', () => {
    withTempDir('w8-f06-sec-root-', (root) => {
      withTempDir('w8-f06-sec-out-', (outside) => {
        const outSecret = writeCfg(outside, 'secret.cfg', 'secret=1\n');
        writeCfg(outside, 'dir/nested.cfg', 'nested=1\n');

        writeCfg(root, 'regular.cfg', 'ok=1\n');
        linkSync(join(root, 'regular.cfg'), join(root, 'hard-in.cfg'));
        linkSync(join(outside, 'secret.cfg'), join(root, 'hard-out.cfg'));

        mkdirSync(join(root, 'adir.cfg'));
        symlinkSync(join(outside, 'secret.cfg'), join(root, 'sym-out.cfg'));
        symlinkSync(join(root, 'regular.cfg'), join(root, 'sym-in.cfg'));
        symlinkSync(join(outside, 'dir'), join(root, 'sym-dir'));
        symlinkSync(join(root, 'does-not-exist.cfg'), join(root, 'sym-dangling.cfg'));

        const fifoCreated = hasMkfifo(join(root, 'fifo.cfg'));

        const includes = [
          'hard-in.cfg',
          'hard-out.cfg',
          'sym-out.cfg',
          'sym-in.cfg',
          'sym-dir/nested.cfg',
          'sym-dangling.cfg',
          'adir.cfg',
          'regular.cfg/child.cfg',
          ...(fifoCreated ? ['fifo.cfg'] : []),
        ];
        writeCfg(root, 'seed.cfg', includes.map((p) => `.include "${p}"`).join('\n') + '\n');

        // Default: rejectHardlinks = true.
        const strict = discoverCfgIncludes(root, { seeds: ['seed.cfg'] });
        assert.deepEqual(strict.files.map((f) => f.relPath), ['seed.cfg']);
        assert.deepEqual(
          strict.rejected.map((r) => [r.relPath, r.reason]),
          [
            ['hard-in.cfg', 'hardlink'],
            ['hard-out.cfg', 'hardlink'],
            ['sym-out.cfg', 'symlink'],
            ['sym-in.cfg', 'symlink'],
            ['sym-dir/nested.cfg', 'symlink'],
            ['sym-dangling.cfg', 'symlink'],
            ['adir.cfg', 'directory'],
            ['regular.cfg/child.cfg', 'not-directory'],
            ...(fifoCreated ? [['fifo.cfg', 'fifo']] : []),
          ],
        );

        // Opt-out: rejectHardlinks = false admits hardlinks only; symlinks/dirs/FIFOs stay rejected.
        const optOut = discoverCfgIncludes(root, { seeds: ['seed.cfg'], rejectHardlinks: false });
        assert.deepEqual(optOut.files.map((f) => f.relPath), ['seed.cfg', 'hard-in.cfg', 'hard-out.cfg']);
        assert.equal(optOut.files[2].sha256, sha256(outSecret));
        assert.deepEqual(
          optOut.rejected.map((r) => [r.relPath, r.reason]),
          [
            ['sym-out.cfg', 'symlink'],
            ['sym-in.cfg', 'symlink'],
            ['sym-dir/nested.cfg', 'symlink'],
            ['sym-dangling.cfg', 'symlink'],
            ['adir.cfg', 'directory'],
            ['regular.cfg/child.cfg', 'not-directory'],
            ...(fifoCreated ? [['fifo.cfg', 'fifo']] : []),
          ],
        );
      });
    });
  });

  it('handles BOM, CRLF, CR, mixed endings, Latin-1 high bytes, invisible prefixes, and malformed quotes', () => {
    const raw = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]), // repeated UTF-8 BOM
      Buffer.from('.include "one.cfg"\r\n'),
      Buffer.from('\xef\xbb\xbf.include \'two.cfg\'\r', 'latin1'),
      Buffer.from('\xc2\xa0.include three.cfg\r\r\n', 'latin1'), // NBSP + CR + CRLF
      Buffer.from('\xe2\x80\x8b.include "four\'five.cfg" ; trailing semi\n', 'latin1'),
      Buffer.from('.include\t\t"six\\"nope.cfg"\n'), // no backslash escaping -> terminates at second "
      Buffer.from('.include "ok-hash.cfg" # comment\r\n'),
      Buffer.from('.include "ok-slash.cfg"//comment\n'),
      Buffer.from([0x23, 0x80, 0x85, 0xa0, 0xff, 0xfe, 0x0d, 0x0a]), // Latin-1 high bytes comment
      Buffer.from('.include "unclosed-double.cfg\n'),
      Buffer.from(".include 'unclosed-single.cfg\n"),
      Buffer.from('.include ""\n'),
      Buffer.from(".include ''\n"),
      Buffer.from('.include "mismatch.cfg\'\n'),
      Buffer.from('.include "a.cfg" "b.cfg"\n'),
      Buffer.from('.include "a.cfg"extra\n'),
      Buffer.from('.include "a.cfg" / not-a-comment\n'),
      Buffer.from('.include\n'),
      Buffer.from('.include   ; only comment\n'),
      Buffer.from('.include "ok.cfg" # '),
      Buffer.from([0x00]),
      Buffer.from('nul-in-trailer\n'),
      Buffer.from('.include unquoted.cfg "extra"\n'),
      Buffer.from('.include "quoted-with-inner-double'),
      Buffer.from('\n'),
      Buffer.from('.include "has-latin1-\xe9.cfg"\n', 'latin1'),
      Buffer.from('.include "\x07bell.cfg"\n'),
    ]);

    const parsed = extractCfgIncludes(raw);
    assert.deepEqual(
      parsed.includes.map((x) => x.raw),
      [
        'one.cfg',
        'two.cfg',
        'three.cfg',
        "four'five.cfg",
        'ok-hash.cfg',
        'ok-slash.cfg',
        'has-latin1-\xe9.cfg',
        '\x07bell.cfg',
      ],
    );
    assert.deepEqual(
      parsed.rejected.map((x) => x.reason),
      [
        'malformed-directive', // "six\"nope.cfg" -> raw="six\", trailer=nope.cfg"
        'unterminated-quote',
        'unterminated-quote',
        'empty',
        'empty',
        'unterminated-quote',
        'malformed-directive',
        'malformed-directive',
        'malformed-directive',
        'empty',
        'empty',
        'nul-byte',
        'malformed-directive',
        'unterminated-quote',
      ],
    );

    // UTF-16 codepoint BOM in JS string on both line 1 and line 2.
    const u16 = '\ufeff.include "s1.cfg"\r\n\ufeff.include "s2.cfg"\r\u2060.include "s3.cfg"\n';
    assert.deepEqual(extractCfgIncludes(u16).includes.map((x) => x.raw), ['s1.cfg', 's2.cfg', 's3.cfg']);

    // High Latin-1 bytes in disk cfg file round-trip with exact sha256.
    withTempDir('w8-f06-latin1-', (root) => {
      const latinBuf = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from('.include "child.cfg"\r\n'),
        Buffer.from([0x23, 0x20, 0x80, 0x99, 0xe0, 0xe9, 0xff, 0x0d]),
      ]);
      const childBuf = Buffer.from('k=\xe9\xff\r\n', 'latin1');
      writeCfg(root, 'root.cfg', latinBuf);
      writeCfg(root, 'child.cfg', childBuf);
      const manifest = discoverCfgIncludes(root, { seeds: ['root.cfg'] });
      assert.deepEqual(manifest.rejected, []);
      assert.deepEqual(manifest.files.map((f) => [f.relPath, f.bytes, f.sha256]), [
        ['root.cfg', latinBuf.length, sha256(latinBuf)],
        ['child.cfg', childBuf.length, sha256(childBuf)],
      ]);
    });

    // Control-char and traversal rejections via normalizeIncludePath.
    assert.equal(normalizeIncludePath('\x07bell.cfg').reason, 'control-char');
    assert.equal(normalizeIncludePath('a/b\x7f.cfg').reason, 'control-char');
    assert.equal(normalizeIncludePath('a/b\t.cfg').reason, 'control-char');
    assert.equal(normalizeIncludePath('a/./../b.cfg').reason, 'traversal');
    assert.equal(normalizeIncludePath('a\\..\\b.cfg').reason, 'traversal');
    assert.equal(normalizeIncludePath('D:rel.cfg').reason, 'absolute');
    assert.equal(normalizeIncludePath('a/').reason, 'invalid-path');
    assert.equal(normalizeIncludePath('a\\').reason, 'invalid-path');
  });

  it('enforces exact boundaries on maxFiles, maxFileBytes, and maxTotalBytes', () => {
    withTempDir('w8-f06-bounds-', (root) => {
      // Files: seed (exact known size) includes exact-sized children + 0-byte file.
      const seed = writeCfg(
        root,
        'seed.cfg',
        '.include "a.cfg"\n.include "b.cfg"\n.include "c.cfg"\n.include "empty.cfg"\n.include "seed.cfg"\n',
      );
      const a = writeCfg(root, 'a.cfg', 'A'.repeat(10));
      const b = writeCfg(root, 'b.cfg', 'B'.repeat(10));
      const c = writeCfg(root, 'c.cfg', 'C'.repeat(11));
      writeCfg(root, 'empty.cfg', '');

      // maxFiles: 2, 3, 4 (exact), 5 (plus cycle revisit doesn't trigger max-files).
      const mf2 = discoverCfgIncludes(root, { seeds: ['seed.cfg'], maxFiles: 2 });
      assert.deepEqual(mf2.files.map((f) => f.relPath), ['seed.cfg', 'a.cfg']);
      assert.deepEqual(mf2.rejected.map((r) => [r.relPath, r.reason]), [
        ['b.cfg', 'max-files'],
        ['c.cfg', 'max-files'],
        ['empty.cfg', 'max-files'],
      ]);
      // Cycle to seed.cfg is reported as cycle, NOT max-files!
      assert.equal(mf2.cycles.length, 1);
      assert.equal(mf2.cycles[0].relPath, 'seed.cfg');

      const mf4 = discoverCfgIncludes(root, { seeds: ['seed.cfg'], maxFiles: 4 });
      assert.deepEqual(mf4.files.map((f) => f.relPath), ['seed.cfg', 'a.cfg', 'b.cfg', 'c.cfg']);
      assert.deepEqual(mf4.rejected.map((r) => [r.relPath, r.reason]), [['empty.cfg', 'max-files']]);

      const mf5 = discoverCfgIncludes(root, { seeds: ['seed.cfg'], maxFiles: 5 });
      assert.equal(mf5.files.length, 5);
      assert.deepEqual(mf5.rejected, []);

      // maxFileBytes: seed.length - 1 rejects seed; exact seed.length admits seed + <=10? no, 10 <= seed.length.
      const mfbSeedMinus = discoverCfgIncludes(root, { seeds: ['seed.cfg'], maxFileBytes: seed.length - 1 });
      assert.deepEqual(mfbSeedMinus.files, []);
      assert.deepEqual(mfbSeedMinus.rejected, [{ raw: 'seed.cfg', relPath: 'seed.cfg', includedBy: null, reason: 'max-file-bytes' }]);

      // maxFileBytes = 10 on child list where seed is read via separate seed.
      writeCfg(root, 'p.cfg', '.include "a.cfg"\n.include "c.cfg"\n.include "empty.cfg"\n');
      const mfb10 = discoverCfgIncludes(root, { seeds: ['p.cfg'], maxFileBytes: 100 });
      assert.equal(mfb10.files.length, 4);

      const mfbExact = discoverCfgIncludes(root, { seeds: ['exact10.cfg', 'exact11.cfg', 'empty.cfg'], maxFileBytes: 10 });
      writeCfg(root, 'exact10.cfg', 'X'.repeat(10));
      writeCfg(root, 'exact11.cfg', 'Y'.repeat(11));
      const mfbExact2 = discoverCfgIncludes(root, { seeds: ['exact10.cfg', 'exact11.cfg', 'empty.cfg'], maxFileBytes: 10 });
      assert.ok(mfbExact.missing.length === 2);
      assert.deepEqual(mfbExact2.files.map((f) => f.relPath), ['exact10.cfg', 'empty.cfg']);
      assert.deepEqual(mfbExact2.rejected, [{ raw: 'exact11.cfg', relPath: 'exact11.cfg', includedBy: null, reason: 'max-file-bytes' }]);

      // maxFileBytes = 0 and maxTotalBytes = 0 admit ONLY 0-byte files.
      const mZero = discoverCfgIncludes(root, {
        seeds: ['empty.cfg', 'a.cfg'],
        maxFileBytes: 0,
        maxTotalBytes: 0,
      });
      assert.deepEqual(mZero.files.map((f) => f.relPath), ['empty.cfg']);
      assert.deepEqual(mZero.rejected.map((r) => [r.relPath, r.reason]), [['a.cfg', 'max-file-bytes']]);

      // maxTotalBytes exact boundary: seed + a + b (exact), rejects c (11 bytes > 0), still admits empty.cfg (0 bytes)!
      const exactTotal = seed.length + a.length + b.length;
      const mtExact = discoverCfgIncludes(root, { seeds: ['seed.cfg'], maxTotalBytes: exactTotal });
      assert.deepEqual(mtExact.files.map((f) => f.relPath), ['seed.cfg', 'a.cfg', 'b.cfg', 'empty.cfg']);
      assert.deepEqual(mtExact.rejected.map((r) => [r.relPath, r.reason]), [['c.cfg', 'max-total-bytes']]);

      // maxTotalBytes = exactTotal - 1 admits seed + a, rejects b and c, still admits empty.cfg (0 bytes)!
      const mtMinus = discoverCfgIncludes(root, { seeds: ['seed.cfg'], maxTotalBytes: exactTotal - 1 });
      assert.deepEqual(mtMinus.files.map((f) => f.relPath), ['seed.cfg', 'a.cfg', 'empty.cfg']);
      assert.deepEqual(mtMinus.rejected.map((r) => [r.relPath, r.reason]), [
        ['b.cfg', 'max-total-bytes'],
        ['c.cfg', 'max-total-bytes'],
      ]);

      // maxTotalBytes = exactTotal + c.length admits all 5 files.
      const mtPlus = discoverCfgIncludes(root, { seeds: ['seed.cfg'], maxTotalBytes: exactTotal + c.length });
      assert.equal(mtPlus.files.length, 5);
      assert.deepEqual(mtPlus.rejected, []);
    });
  });

  it('fuzzes randomized Mulberry32 include graphs with zero hangs, invariants, and deterministic output', () => {
    const rng = createRng(0x5f06f022);
    const quoteStyles = ['"', "'", ''];
    const eols = ['\n', '\r\n', '\r'];

    for (let trial = 0; trial < 20; trial++) {
      withTempDir('w8-f06-fuzz-', (root) => {
        const nodeCount = randInt(rng, 4, 18);
        const names = Array.from({ length: nodeCount }, (_, i) => (
          i % 3 === 0 ? `sub${i % 2}/n${i}.cfg` : `n${i}.cfg`
        ));

        for (let i = 0; i < nodeCount; i++) {
          const lines = [];
          if (rng() < 0.25) lines.push('# comment line with .include "ghost.cfg"');
          const edgeCount = randInt(rng, 0, 5);
          for (let e = 0; e < edgeCount; e++) {
            const roll = rng();
            if (roll < 0.1) {
              lines.push(pick(rng, [
                '.include "../escape.cfg"',
                '.include "/etc/hosts"',
                '.include "C:\\bad.cfg"',
                '.include "unclosed.cfg',
                '.include ""',
                '.include "x.cfg" trailing',
                '.include "missing-node.cfg"',
              ]));
            } else {
              let target = pick(rng, names);
              if (rng() < 0.3) target = `./${target}`;
              if (rng() < 0.3) target = target.replaceAll('/', '\\');
              const q = pick(rng, quoteStyles);
              const trailer = rng() < 0.25 ? pick(rng, [' # c', ' ; c', ' // c']) : '';
              lines.push(`.include ${q}${target}${q}${trailer}`);
            }
          }
          const bom = rng() < 0.2 ? '\ufeff' : '';
          const eol = pick(rng, eols);
          const content = bom + lines.join(eol) + eol;
          writeCfg(root, names[i], content);
        }

        const opts = {
          seeds: [names[0], names[1], ...(rng() < 0.4 ? ['../bad-seed.cfg'] : [])],
          maxDepth: randInt(rng, 1, 6),
          maxFiles: randInt(rng, 2, nodeCount),
          maxFileBytes: 4096,
          maxTotalBytes: randInt(rng, 128, 8192),
        };

        const run1 = discoverCfgIncludes(root, opts);
        const run2 = discoverCfgIncludes(root, opts);
        assert.deepEqual(run1, run2, `trial ${trial}: output must be deterministic`);

        const seenPaths = new Set();
        let sumBytes = 0;
        for (const f of run1.files) {
          assert.ok(!seenPaths.has(f.relPath), `duplicate relPath: ${f.relPath}`);
          seenPaths.add(f.relPath);
          assert.ok(f.bytes <= opts.maxFileBytes);
          sumBytes += f.bytes;
        }
        assert.ok(run1.files.length <= opts.maxFiles);
        assert.ok(sumBytes <= opts.maxTotalBytes);

        for (const cyc of run1.cycles) {
          assert.ok(cyc.stack.length >= 2);
          assert.equal(cyc.stack.at(-1), cyc.relPath);
          assert.ok(cyc.stack.slice(0, -1).includes(cyc.relPath));
        }
      });
    }
  });

  it('fuzzes extractCfgIncludes with randomized byte buffers without throwing', () => {
    const rng = createRng(0x1337c0de);
    const tokens = [
      '.include ',
      '"a.cfg"',
      "'b.cfg'",
      'c.cfg',
      '"',
      "'",
      '#',
      ';',
      '//',
      '\n',
      '\r\n',
      '\r',
      '\t',
      ' ',
      '\\',
      '..',
      '\0',
      '\xef\xbb\xbf',
      '\xc2\xa0',
      '\xe2\x80\x8b',
      '\xff',
      '\x85',
      'x',
    ];
    for (let i = 0; i < 200; i++) {
      const len = randInt(rng, 1, 40);
      let s = '';
      for (let j = 0; j < len; j++) s += pick(rng, tokens);
      const buf = Buffer.from(s, 'latin1');
      const r1 = extractCfgIncludes(buf);
      const r2 = extractCfgIncludes(buf);
      assert.deepEqual(r1, r2);
      assert.ok(Array.isArray(r1.includes));
      assert.ok(Array.isArray(r1.rejected));
      for (const inc of r1.includes) {
        assert.ok(inc.raw.length > 0);
        assert.ok(!inc.raw.includes('\0'));
        assert.ok(Number.isInteger(inc.line) && inc.line >= 1);
      }
      for (const rej of r1.rejected) {
        assert.ok(typeof rej.reason === 'string');
        assert.ok(Number.isInteger(rej.line) && rej.line >= 1);
      }
    }
  });
});

// ============================================================================
// FILES-28: lib/native-archive-handles.js adversarial & concurrency tests
// ============================================================================

describe('W8 fuzz FILES-28: lib/native-archive-handles.js', () => {
  it('concurrent pin() + releaseCatalog() + closeAll() races enforce post-await entry.retired || closed without leaks', async () => {
    const dir = makeTempDir('w8-f28-race-');
    try {
      const f1 = makeArchiveFile(dir, 'one.tre', 'PAYLOAD-ONE-0123456789');
      const f2 = makeArchiveFile(dir, 'two.tre', 'PAYLOAD-TWO-9876543210');

      // Case 1: pin() paused in openFn, releaseCatalog() retires entry mid-open.
      {
        const openGate = deferred();
        let realCloses = 0;
        const pool = createArchiveHandlePool({
          openFn: async (path, flags) => {
            if (path === f1.path) await openGate.promise;
            const real = await open(path, flags);
            const origClose = real.close.bind(real);
            return {
              stat: (opts) => real.stat(opts),
              read: (b, o, l, p) => real.read(b, o, l, p),
              close: async () => {
                realCloses += 1;
                return origClose();
              },
            };
          },
        });

        const pinPromise = pool.pin({ path: f1.path, stamp: f1.stamp, length: f1.length }, 'cat-1');
        // Yield so openFn is started and paused.
        await Promise.resolve();
        assert.equal(pool.stats().poolSize, 1);
        assert.equal(pool.stats().active, 1);

        let releaseDone = false;
        const relPromise = pool.releaseCatalog('cat-1').then((n) => {
          releaseDone = true;
          return n;
        });

        await delayMs(5);
        assert.equal(releaseDone, false, 'releaseCatalog must wait for pending open+close');

        const pinCheck = assert.rejects(() => pinPromise, { code: 'ERR_ARCHIVE_CLOSED' });
        openGate.resolve();
        await pinCheck;
        assert.equal(await relPromise, 1);
        await pool.closeAll();

        const s = pool.stats();
        assert.equal(s.open, 0);
        assert.equal(s.poolSize, 0);
        assert.equal(s.active, 0);
        assert.equal(s.deferredClose, 0);
        assert.equal(s.opens, 1);
        assert.equal(s.closes, 1);
        assert.equal(realCloses, 1);
      }

      // Case 2: pin() paused in openFn, closeAll() sets closed=true mid-open.
      {
        const openGate = deferred();
        let realCloses = 0;
        const pool = createArchiveHandlePool({
          openFn: async (path, flags) => {
            await openGate.promise;
            const real = await open(path, flags);
            const origClose = real.close.bind(real);
            return {
              stat: (opts) => real.stat(opts),
              read: (b, o, l, p) => real.read(b, o, l, p),
              close: async () => {
                realCloses += 1;
                return origClose();
              },
            };
          },
        });

        const pin1 = pool.pin({ path: f1.path, stamp: f1.stamp, length: f1.length }, 'cat-a');
        const pin2 = pool.pin({ path: f2.path, stamp: f2.stamp, length: f2.length }, 'cat-b');
        await Promise.resolve();

        let closeAllDone = false;
        const closePromise = pool.closeAll().then(() => { closeAllDone = true; });
        await delayMs(5);
        assert.equal(closeAllDone, false, 'closeAll must await pending openFn calls');

        const p1Check = assert.rejects(() => pin1, { code: 'ERR_ARCHIVE_CLOSED' });
        const p2Check = assert.rejects(() => pin2, { code: 'ERR_ARCHIVE_CLOSED' });
        openGate.resolve();
        await Promise.all([p1Check, p2Check, closePromise]);

        const s = pool.stats();
        assert.equal(s.open, 0);
        assert.equal(s.active, 0);
        assert.equal(s.closes, s.opens);
        assert.equal(realCloses, s.opens);
      }

      // Case 3: releaseCatalog('cat-1') retires pending entry1, immediate pin('cat-2') replaces same key.
      {
        const gate1 = deferred();
        const gate2 = deferred();
        let callNum = 0;
        let realCloses = 0;
        const pool = createArchiveHandlePool({
          openFn: async (path, flags) => {
            const myCall = ++callNum;
            if (myCall === 1) await gate1.promise;
            else await gate2.promise;
            const real = await open(path, flags);
            const origClose = real.close.bind(real);
            return {
              stat: (opts) => real.stat(opts),
              read: (b, o, l, p) => real.read(b, o, l, p),
              close: async () => {
                realCloses += 1;
                return origClose();
              },
            };
          },
        });

        const entry = { path: f1.path, stamp: f1.stamp, length: f1.length };
        const p1 = pool.pin(entry, 'cat-1');
        await Promise.resolve();
        const rel1 = pool.releaseCatalog('cat-1');

        // Re-pin immediately under cat-2 before entry1 finishes opening.
        const p2 = pool.pin(entry, 'cat-2');
        await Promise.resolve();

        gate2.resolve();
        const key2 = await p2;
        assert.equal(typeof key2, 'string');

        const p1Check = assert.rejects(() => p1, { code: 'ERR_ARCHIVE_CLOSED' });
        gate1.resolve();
        await p1Check;
        assert.equal(await rel1, 1);

        // cat-2 entry must still be live and readable!
        assert.deepEqual(await pool.readAt(key2, 0, f1.length), f1.bytes);
        await pool.closeAll();

        const s = pool.stats();
        assert.equal(s.open, 0);
        assert.equal(s.closes, s.opens);
        assert.equal(realCloses, 2);
      }

      // Case 4: saturated pool pin() + closeAll() race rejects with ERR_ARCHIVE_CLOSED and leaks 0 FDs.
      {
        const readGate = deferred();
        const openGate = deferred();
        let realCloses = 0;
        const pool = createArchiveHandlePool({
          maxHandles: 1,
          openFn: async (path, flags) => {
            if (path === f2.path) await openGate.promise;
            const real = await open(path, flags);
            const origRead = real.read.bind(real);
            const origClose = real.close.bind(real);
            return {
              stat: (opts) => real.stat(opts),
              read: async (b, o, l, p) => {
                if (path === f1.path) await readGate.promise;
                return origRead(b, o, l, p);
              },
              close: async () => {
                realCloses += 1;
                return origClose();
              },
            };
          },
        });

        const activeRead = pool.readAt({ path: f1.path, stamp: f1.stamp }, 0, 8, { catalogId: 'c1' });
        await Promise.resolve();
        const ephemPin = pool.pin({ path: f2.path, stamp: f2.stamp }, 'c2');
        await Promise.resolve();

        let closeDone = false;
        const closeP = pool.closeAll().then(() => { closeDone = true; });
        await delayMs(5);
        assert.equal(closeDone, false);

        const ephemCheck = assert.rejects(() => ephemPin, { code: 'ERR_ARCHIVE_CLOSED' });
        openGate.resolve();
        await ephemCheck;
        assert.equal(closeDone, false, 'closeAll must still wait for activeRead');

        readGate.resolve();
        assert.deepEqual(await activeRead, f1.bytes.subarray(0, 8));
        await closeP;

        const s = pool.stats();
        assert.equal(s.open, 0);
        assert.equal(s.active, 0);
        assert.equal(s.deferredClose, 0);
        assert.equal(s.closes, s.opens);
        assert.equal(realCloses, s.opens);
      }

      // Case 5: concurrent pin() with wrong length on first caller does NOT poison valid second caller.
      {
        const openGate = deferred();
        const pool = createArchiveHandlePool({
          openFn: async (path, flags) => {
            await openGate.promise;
            return open(path, flags);
          },
        });
        const badP = pool.pin({ path: f1.path, stamp: f1.stamp, length: f1.length + 10 }, 'c-bad');
        const goodP = pool.pin({ path: f1.path, stamp: f1.stamp, length: f1.length }, 'c-good');
        await Promise.resolve();
        openGate.resolve();

        const results = await Promise.allSettled([badP, goodP]);
        assert.equal(results[0].status, 'rejected');
        assert.equal(results[0].reason.code, 'ERR_ARCHIVE_SIZE');
        assert.equal(results[1].status, 'fulfilled');
        assert.equal(typeof results[1].value, 'string');
        assert.deepEqual(await pool.readAt(results[1].value, 0, f1.length), f1.bytes);

        await pool.closeAll();
        assert.equal(pool.stats().open, 0);
        assert.equal(pool.stats().closes, pool.stats().opens);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles saturation burst under small maxHandles with zero evictions of active reads and zero leaks', async () => {
    const dir = makeTempDir('w8-f28-sat-');
    try {
      const files = Array.from({ length: 16 }, (_, i) => (
        makeArchiveFile(dir, `f${i}.tre`, `CONTENT-${String(i).padStart(3, '0')}-${'X'.repeat(64)}`)
      ));

      const rng = createRng(0xf285a701);
      const gates = [deferred(), deferred()];
      let activeCloses = 0;

      const pool = createArchiveHandlePool({
        maxHandles: 2,
        openFn: async (path, flags) => {
          const real = await open(path, flags);
          const origRead = real.read.bind(real);
          const origClose = real.close.bind(real);
          return {
            stat: (opts) => real.stat(opts),
            read: async (b, o, l, p) => {
              if (path === files[0].path) await gates[0].promise;
              else if (path === files[1].path) await gates[1].promise;
              else await delayMs(randInt(rng, 0, 4));
              return origRead(b, o, l, p);
            },
            close: async () => {
              activeCloses += 1;
              return origClose();
            },
          };
        },
      });

      // Saturate both pool slots with active gated reads.
      const hold0 = pool.readAt({ path: files[0].path, stamp: files[0].stamp }, 0, files[0].length, { catalogId: 'pin' });
      const hold1 = pool.readAt({ path: files[1].path, stamp: files[1].stamp }, 0, files[1].length, { catalogId: 'pin' });
      await delayMs(5);
      assert.equal(pool.stats().poolSize, 2);
      assert.equal(pool.stats().active, 2);
      assert.equal(pool.stats().idle, 0);

      // Fire simultaneous burst of ephemeral readAt() and pin() calls.
      const burstPromises = [];
      for (let i = 2; i < files.length; i++) {
        const f = files[i];
        const off = randInt(rng, 0, 20);
        const len = randInt(rng, 1, f.length - off);
        burstPromises.push(
          pool.readAt({ path: f.path, stamp: f.stamp }, off, len).then((buf) => {
            assert.deepEqual(buf, f.bytes.subarray(off, off + len));
            return 'read-ok';
          }),
        );
        burstPromises.push(
          pool.pin({ path: f.path, stamp: f.stamp }, 'burst').then(
            () => 'pin-unexpected-ok',
            (err) => {
              assert.equal(err.code, 'ERR_ARCHIVE_POOL_EXHAUSTED');
              return 'pin-exhausted';
            },
          ),
        );
      }

      const burstResults = await Promise.all(burstPromises);
      assert.equal(burstResults.filter((r) => r === 'read-ok').length, files.length - 2);
      assert.equal(burstResults.filter((r) => r === 'pin-exhausted').length, files.length - 2);

      // Held slots must still be intact and return exact bytes.
      gates[0].resolve();
      gates[1].resolve();
      assert.deepEqual(await hold0, files[0].bytes);
      assert.deepEqual(await hold1, files[1].bytes);

      await pool.closeAll();
      const s = pool.stats();
      assert.equal(s.open, 0);
      assert.equal(s.poolSize, 0);
      assert.equal(s.active, 0);
      assert.equal(s.deferredClose, 0);
      assert.equal(s.evictions, 0);
      assert.equal(s.closes, s.opens);
      assert.equal(activeCloses, s.opens);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps pinned reads coherent during unlink + atomic replace with simultaneous readers across versions', async () => {
    const dir = makeTempDir('w8-f28-unlink-');
    try {
      const targetPath = join(dir, 'live.tre');
      const v1Bytes = Buffer.from('V1-ARCHIVE-CONTENT-' + '1'.repeat(200));
      const v2Bytes = Buffer.from('V2-ARCHIVE-CONTENT-' + '2'.repeat(200));
      const v3Bytes = Buffer.from('V3-ARCHIVE-CONTENT-' + '3'.repeat(200));

      writeFileSync(targetPath, v1Bytes);
      const v1Stat = lstatSync(targetPath, { bigint: true });
      const v1 = { path: targetPath, stamp: formatStamp(v1Stat), length: v1Bytes.length };

      const rng = createRng(0x2800c001);
      let lstatCalls = 0;
      const pool = createArchiveHandlePool({
        lstatFn: async () => {
          lstatCalls += 1;
          throw new Error('lstat must not run on pinned reads');
        },
        openFn: async (path, flags) => {
          const real = await open(path, flags);
          const origRead = real.read.bind(real);
          return {
            stat: (opts) => real.stat(opts),
            read: async (b, o, l, p) => {
              await delayMs(randInt(rng, 0, 3));
              // Short read chunks to keep fd open across replacements.
              return origRead(b, o, Math.min(l, 29), p);
            },
            close: () => real.close(),
          };
        },
      });

      const keyV1 = await pool.pin(v1, 'cat-v1');
      const v1Readers = Array.from({ length: 12 }, (_, i) => {
        const off = i * 10;
        return pool.readAt(keyV1, off, 60).then((buf) => {
          assert.deepEqual(buf, v1Bytes.subarray(off, off + 60));
        });
      });

      // Atomic replace with v2 while v1 readers are mid-flight.
      const staging2 = join(dir, 'live.tre.v2');
      writeFileSync(staging2, v2Bytes);
      renameSync(staging2, targetPath);
      const v2Stat = lstatSync(targetPath, { bigint: true });
      const v2 = { path: targetPath, stamp: formatStamp(v2Stat), length: v2Bytes.length };
      const keyV2 = await pool.pin(v2, 'cat-v2');

      const v2Readers = Array.from({ length: 10 }, (_, i) => {
        const off = i * 12;
        return pool.readAt(keyV2, off, 50).then((buf) => {
          assert.deepEqual(buf, v2Bytes.subarray(off, off + 50));
        });
      });

      // Unlink v2 and recreate v3 while BOTH v1 and v2 readers are mid-flight.
      unlinkSync(targetPath);
      writeFileSync(targetPath, v3Bytes);
      const v3Stat = lstatSync(targetPath, { bigint: true });
      const v3 = { path: targetPath, stamp: formatStamp(v3Stat), length: v3Bytes.length };
      const keyV3 = await pool.pin(v3, 'cat-v3');

      const v3Readers = Array.from({ length: 10 }, (_, i) => {
        const off = i * 8;
        return pool.readAt(keyV3, off, 40).then((buf) => {
          assert.deepEqual(buf, v3Bytes.subarray(off, off + 40));
        });
      });

      await Promise.all([...v1Readers, ...v2Readers, ...v3Readers]);
      assert.equal(lstatCalls, 0);

      // Releasing cat-v1 closes only v1; v2 and v3 remain readable.
      assert.equal(await pool.releaseCatalog('cat-v1'), 1);
      await assert.rejects(() => pool.readAt(keyV1, 0, 4), { code: 'ERR_ARCHIVE_NOT_PINNED' });
      assert.deepEqual(await pool.readAt(keyV2, 0, 10), v2Bytes.subarray(0, 10));
      assert.deepEqual(await pool.readAt(keyV3, 0, 10), v3Bytes.subarray(0, 10));

      await pool.closeAll();
      const s = pool.stats();
      assert.equal(s.open, 0);
      assert.equal(s.closes, s.opens);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects hardlinks (nlink === 2n, nlink === 3n) on open, pre-lstat, and post-pin transition without leaking FDs', async () => {
    const dir = makeTempDir('w8-f28-nlink-');
    try {
      const base = makeArchiveFile(dir, 'base.tre', 'HARDLINK-CHECK-DATA');
      const link2 = join(dir, 'link2.tre');
      const link3 = join(dir, 'link3.tre');
      linkSync(base.path, link2);
      linkSync(base.path, link3);

      const st3 = lstatSync(base.path, { bigint: true });
      assert.equal(st3.nlink, 3n);
      const stamp3 = formatStamp(st3);

      let openCalls = 0;
      const poolPre = createArchiveHandlePool({
        needPreLstat: true,
        openFn: async (path, flags) => {
          openCalls += 1;
          return open(path, flags);
        },
      });
      await assert.rejects(() => poolPre.pin({ path: base.path, stamp: stamp3 }, 'c1'), { code: 'ERR_ARCHIVE_NLINK' });
      await assert.rejects(() => poolPre.readAt({ path: link2, stamp: stamp3 }, 0, 4), { code: 'ERR_ARCHIVE_NLINK' });
      assert.equal(openCalls, 0, 'needPreLstat must reject hardlink before openFn');
      assert.equal(poolPre.stats().open, 0);
      await poolPre.closeAll();

      // Without pre-lstat, openFn opens, handle.stat() rejects nlink > 1, and handle is closed cleanly.
      let closedRejected = 0;
      const poolPost = createArchiveHandlePool({
        needPreLstat: false,
        openFn: async (path, flags) => {
          const real = await open(path, flags);
          const origClose = real.close.bind(real);
          return {
            stat: (opts) => real.stat(opts),
            read: (b, o, l, p) => real.read(b, o, l, p),
            close: async () => {
              closedRejected += 1;
              return origClose();
            },
          };
        },
      });
      await assert.rejects(() => poolPost.pin({ path: base.path, stamp: stamp3 }, 'c1'), { code: 'ERR_ARCHIVE_NLINK' });
      assert.equal(closedRejected, 1);
      assert.equal(poolPost.stats().opens, 0);
      assert.equal(poolPost.stats().open, 0);

      // Drop back to nlink === 1n -> pin succeeds; re-link to 2n -> readAt rejects; unlink -> succeeds again.
      unlinkSync(link2);
      unlinkSync(link3);
      const st1 = lstatSync(base.path, { bigint: true });
      assert.equal(st1.nlink, 1n);
      const key = await poolPost.pin({ path: base.path, stamp: formatStamp(st1) }, 'c1');
      assert.deepEqual(await poolPost.readAt(key, 0, 8), base.bytes.subarray(0, 8));

      linkSync(base.path, link2);
      await assert.rejects(() => poolPost.readAt(key, 0, 8), { code: 'ERR_ARCHIVE_NLINK' });
      unlinkSync(link2);
      assert.deepEqual(await poolPost.readAt(key, 0, 8), base.bytes.subarray(0, 8));

      await poolPost.closeAll();
      assert.equal(poolPost.stats().open, 0);
      assert.equal(poolPost.stats().closes, poolPost.stats().opens);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates offset/length/stamp BigInt overflow boundaries cleanly', async () => {
    const dir = makeTempDir('w8-f28-bigint-');
    try {
      // Huge 64-bit stamp round-trip.
      const hugeDev = (1n << 64n) - 1n;
      const hugeIno = (1n << 63n) + 123456789n;
      const hugeSize = (1n << 40n); // 1 TiB
      const hugeNs = 10n ** 20n + 7n;
      const hugeStamp = `${hugeDev}:${hugeIno}:${hugeSize}:${hugeNs}:${hugeNs}`;
      const parsed = parseStamp(hugeStamp);
      assert.equal(parsed.dev, hugeDev);
      assert.equal(parsed.ino, hugeIno);
      assert.equal(parsed.size, hugeSize);
      assert.equal(parsed.mtimeNs, hugeNs);
      assert.equal(parsed.ctimeNs, hugeNs);
      assert.equal(makeHandleKey('/virtual/huge.tre', hugeStamp), `${hugeStamp}\0/virtual/huge.tre`);

      for (const badStamp of ['', '1:2:3:4', '1:2:3:4:5:6', '-1:2:3:4:5', '1:2:3:4:a', '1:2:3:4:5\n', null, 123]) {
        assert.throws(() => parseStamp(badStamp), { code: 'ERR_ARCHIVE_STAMP' });
      }

      // Mock huge virtual archive (1 TiB) to exercise BigInt size checks without allocating disk.
      const poolHuge = createArchiveHandlePool({
        maxReadBytes: 16,
        openFn: async () => ({
          stat: async () => ({
            isFile: () => true,
            dev: hugeDev,
            ino: hugeIno,
            size: hugeSize,
            mtimeNs: hugeNs,
            ctimeNs: hugeNs,
            nlink: 1n,
          }),
          read: async (buf, offset, length) => {
            buf.fill(0x5a, offset, offset + length);
            return { bytesRead: length, buffer: buf };
          },
          close: async () => {},
        }),
      });

      const hugeEntry = { path: '/virtual/huge.tre', stamp: hugeStamp };
      // Exact end boundary succeeds.
      const tail = await poolHuge.readAt(hugeEntry, Number(hugeSize) - 8, 8);
      assert.deepEqual(tail, Buffer.alloc(8, 0x5a));
      // One byte past end rejects via BigInt comparison.
      await assert.rejects(() => poolHuge.readAt(hugeEntry, Number(hugeSize) - 8, 9), { code: 'ERR_ARCHIVE_BOUNDS' });
      await assert.rejects(() => poolHuge.readAt(hugeEntry, Number(hugeSize), 1), { code: 'ERR_ARCHIVE_BOUNDS' });
      // Safe integer overflow rejects in validateBounds.
      await assert.rejects(() => poolHuge.readAt(hugeEntry, Number.MAX_SAFE_INTEGER, 1), { code: 'ERR_ARCHIVE_BOUNDS' });
      await assert.rejects(() => poolHuge.readAt(hugeEntry, Number.MAX_SAFE_INTEGER + 1, 0), { code: 'ERR_ARCHIVE_BOUNDS' });
      // BigInt offset/bytes rejected.
      await assert.rejects(() => poolHuge.readAt(hugeEntry, 0n, 4), { code: 'ERR_ARCHIVE_BOUNDS' });
      await assert.rejects(() => poolHuge.readAt(hugeEntry, 0, 4n), { code: 'ERR_ARCHIVE_BOUNDS' });
      // -0 offset/bytes are safe integers >= 0 and return empty buffer.
      assert.deepEqual(await poolHuge.readAt(hugeEntry, -0, -0), Buffer.alloc(0));
      // BigInt / negative / unsafe expected length rejected.
      await assert.rejects(() => poolHuge.readAt({ ...hugeEntry, length: hugeSize }, 0, 0), { code: 'ERR_ARCHIVE_SIZE' });
      await assert.rejects(() => poolHuge.readAt({ ...hugeEntry, length: Number.MAX_SAFE_INTEGER + 1 }, 0, 0), { code: 'ERR_ARCHIVE_SIZE' });
      await assert.rejects(() => poolHuge.readAt({ ...hugeEntry, length: -1 }, 0, 0), { code: 'ERR_ARCHIVE_SIZE' });
      await poolHuge.closeAll();
      assert.equal(poolHuge.stats().open, 0);
      assert.equal(poolHuge.stats().closes, poolHuge.stats().opens);

      // maxReadBytes = 0 allows 0-byte read and rejects 1-byte read.
      const real = makeArchiveFile(dir, 'z.tre', 'ABCD');
      const poolZero = createArchiveHandlePool({ maxReadBytes: 0 });
      assert.deepEqual(await poolZero.readAt({ path: real.path, stamp: real.stamp }, 2, 0), Buffer.alloc(0));
      await assert.rejects(() => poolZero.readAt({ path: real.path, stamp: real.stamp }, 0, 1), { code: 'ERR_ARCHIVE_BOUNDS' });
      await poolZero.closeAll();
      assert.equal(poolZero.stats().open, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles randomized short reads, negative/zero EOF mid-loop, and closeAll() awaiting mid-chunk reads', async () => {
    const dir = makeTempDir('w8-f28-short-');
    try {
      const rng = createRng(0x54047ead);
      const payload = Buffer.alloc(256);
      for (let i = 0; i < payload.length; i++) payload[i] = randInt(rng, 0, 255);
      const file = makeArchiveFile(dir, 'short.tre', payload);

      let mode = 'random-short';
      let chunkCount = 0;
      const midGate = deferred();
      let gatedOnce = false;

      const pool = createArchiveHandlePool({
        openFn: async (path, flags) => {
          const real = await open(path, flags);
          const origRead = real.read.bind(real);
          return {
            stat: (opts) => real.stat(opts),
            read: async (buf, offset, length, position) => {
              chunkCount += 1;
              if (mode === 'eof-after-one' && chunkCount > 1) {
                return { bytesRead: 0, buffer: buf };
              }
              if (mode === 'neg-after-one' && chunkCount > 1) {
                return { bytesRead: -1, buffer: buf };
              }
              if (mode === 'gate-second-chunk' && !gatedOnce && chunkCount > 1) {
                gatedOnce = true;
                await midGate.promise;
              }
              const step = Math.min(length, randInt(rng, 1, 7));
              return origRead(buf, offset, step, position);
            },
            close: () => real.close(),
          };
        },
      });

      const entry = { path: file.path, stamp: file.stamp, length: file.length };
      for (let i = 0; i < 20; i++) {
        const off = randInt(rng, 0, payload.length);
        const len = randInt(rng, 0, payload.length - off);
        const got = await pool.readAt(entry, off, len);
        assert.deepEqual(got, payload.subarray(off, off + len));
      }

      // Premature EOF after a partial chunk.
      mode = 'eof-after-one';
      chunkCount = 0;
      await assert.rejects(() => pool.readAt(entry, 0, 64), { code: 'ERR_ARCHIVE_EOF' });

      // Negative bytesRead after a partial chunk.
      mode = 'neg-after-one';
      chunkCount = 0;
      await assert.rejects(() => pool.readAt(entry, 0, 64), { code: 'ERR_ARCHIVE_EOF' });

      // closeAll() mid-chunk must wait until remaining short-read loop finishes.
      mode = 'gate-second-chunk';
      chunkCount = 0;
      const inFlight = pool.readAt(entry, 10, 80);
      await delayMs(5);
      let closeFinished = false;
      const closeP = pool.closeAll().then(() => { closeFinished = true; });
      await delayMs(5);
      assert.equal(closeFinished, false, 'closeAll must await mid-chunk short read');

      midGate.resolve();
      const got = await inFlight;
      assert.deepEqual(got, payload.subarray(10, 90));
      await closeP;

      const s = pool.stats();
      assert.equal(s.open, 0);
      assert.equal(s.active, 0);
      assert.equal(s.deferredClose, 0);
      assert.equal(s.closes, s.opens);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('survives deterministic Mulberry32 concurrency storm with zero hangs and zero FD leaks', async () => {
    const dir = makeTempDir('w8-f28-storm-');
    try {
      const rng = createRng(0xdeadbeef);
      const files = Array.from({ length: 8 }, (_, i) => {
        const buf = Buffer.alloc(128);
        for (let j = 0; j < buf.length; j++) buf[j] = (i * 31 + j) & 0xff;
        return makeArchiveFile(dir, `storm${i}.tre`, buf);
      });
      const catalogs = ['cat-0', 'cat-1', 'cat-2', 'cat-3'];

      let trackedOpens = 0;
      let trackedCloses = 0;
      const pool = createArchiveHandlePool({
        maxHandles: 3,
        maxReadBytes: 64,
        openFn: async (path, flags) => {
          assert.equal(flags, OPEN_READ);
          await delayMs(randInt(rng, 0, 3));
          const real = await open(path, flags);
          trackedOpens += 1;
          const origRead = real.read.bind(real);
          const origClose = real.close.bind(real);
          return {
            stat: (opts) => real.stat(opts),
            read: async (buf, offset, length, position) => {
              await delayMs(randInt(rng, 0, 2));
              return origRead(buf, offset, Math.min(length, randInt(rng, 1, 16)), position);
            },
            close: async () => {
              await delayMs(randInt(rng, 0, 2));
              trackedCloses += 1;
              return origClose();
            },
          };
        },
      });

      const allowedCodes = new Set([
        'ERR_ARCHIVE_CLOSED',
        'ERR_ARCHIVE_POOL_CLOSED',
        'ERR_ARCHIVE_POOL_EXHAUSTED',
        'ERR_ARCHIVE_NOT_PINNED',
      ]);

      const tasks = [];
      for (let i = 0; i < 120; i++) {
        const f = pick(rng, files);
        const cat = pick(rng, catalogs);
        const op = rng();
        const spec = { path: f.path, stamp: f.stamp, length: f.length };

        if (op < 0.35) {
          const off = randInt(rng, 0, f.length);
          const len = randInt(rng, 0, Math.min(64, f.length - off));
          tasks.push(
            pool.readAt(spec, off, len, { catalogId: cat }).then(
              (buf) => assert.deepEqual(buf, f.bytes.subarray(off, off + len)),
              (err) => assert.ok(allowedCodes.has(err.code), `unexpected readAt error: ${err.code} ${err.message}`),
            ),
          );
        } else if (op < 0.65) {
          tasks.push(
            pool.pin(spec, cat).then(
              (key) => assert.equal(typeof key, 'string'),
              (err) => assert.ok(allowedCodes.has(err.code), `unexpected pin error: ${err.code} ${err.message}`),
            ),
          );
        } else if (op < 0.78) {
          tasks.push(
            Promise.resolve().then(() => {
              try {
                pool.attachCatalog(cat, [spec]);
              } catch (err) {
                assert.ok(allowedCodes.has(err.code), `unexpected attachCatalog error: ${err.code}`);
              }
            }),
          );
        } else if (op < 0.9) {
          tasks.push(pool.releaseCatalog(cat));
        } else {
          tasks.push(pool.evictIdle());
        }

        if (i % 15 === 0) await delayMs(randInt(rng, 0, 2));
      }

      // Trigger closeAll() while tail operations may still be running.
      const closeP1 = pool.closeAll();
      const closeP2 = pool.closeAll();
      await Promise.all([...tasks, closeP1, closeP2]);

      const s = pool.stats();
      assert.equal(s.closed, true);
      assert.equal(s.open, 0);
      assert.equal(s.poolSize, 0);
      assert.equal(s.idle, 0);
      assert.equal(s.active, 0);
      assert.equal(s.deferredClose, 0);
      assert.equal(s.catalogs, 0);
      assert.equal(s.closes, s.opens);
      assert.equal(trackedCloses, trackedOpens);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
