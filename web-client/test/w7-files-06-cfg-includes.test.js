import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  CFG_NAMES, EXTRA_CFG_NAMES, DEFAULT_MAX_DEPTH, DEFAULT_MAX_FILE_BYTES, DEFAULT_MAX_FILES, DEFAULT_MAX_TOTAL_BYTES,
  STOCK_CFG_NAMES, discoverCfgIncludes, extractCfgIncludes, normalizeIncludePath,
} from '../lib/native-cfg-includes.js';

const sha256 = data => createHash('sha256').update(data).digest('hex');

function withTempRoot(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'swg-files06-'));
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

describe('FILES-06 lib/native-cfg-includes.js', () => {
  it('exports constants matching lib/native-app.js conventions', () => {
    assert.deepEqual(STOCK_CFG_NAMES, ['client.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'options.cfg', 'user.cfg']);
    assert.deepEqual(EXTRA_CFG_NAMES, ['custom.cfg']);
    assert.deepEqual(CFG_NAMES, [...STOCK_CFG_NAMES, ...EXTRA_CFG_NAMES]);
    assert.equal(DEFAULT_MAX_DEPTH, 8);
    assert.equal(DEFAULT_MAX_FILES, 64);
    assert.equal(DEFAULT_MAX_FILE_BYTES, 1024 * 1024);
    assert.equal(DEFAULT_MAX_TOTAL_BYTES, 8 * 1024 * 1024);
  });

  it('discovers recursive quoted, single-quoted, and unquoted includes deterministically', () => {
    withTempRoot(root => {
      const client = writeCfg(root, 'client.cfg', [
        '[SharedFile]',
        '.include "login.cfg"',
        ".include 'sub/layer1.cfg'",
        '.include options.cfg',
      ].join('\n'));
      const login = writeCfg(root, 'login.cfg', '[ClientGame]\nloginServerAddress=127.0.0.1\n');
      const layer1 = writeCfg(root, 'sub/layer1.cfg', '.include "sub\\\\layer2.cfg" # windows sep\n');
      const layer2 = writeCfg(root, 'sub/layer2.cfg', '[Custom]\nfoo=bar\n');
      const options = writeCfg(root, 'options.cfg', '[ClientGraphics]\nscreenWidth=1280\n');

      const manifest = discoverCfgIncludes(root, { seeds: ['client.cfg'] });
      assert.deepEqual(manifest.missing, []);
      assert.deepEqual(manifest.cycles, []);
      assert.deepEqual(manifest.rejected, []);
      assert.deepEqual(manifest.files, [
        { relPath: 'client.cfg', bytes: client.length, sha256: sha256(client), includedBy: null },
        { relPath: 'login.cfg', bytes: login.length, sha256: sha256(login), includedBy: 'client.cfg' },
        { relPath: 'sub/layer1.cfg', bytes: layer1.length, sha256: sha256(layer1), includedBy: 'client.cfg' },
        { relPath: 'sub/layer2.cfg', bytes: layer2.length, sha256: sha256(layer2), includedBy: 'sub/layer1.cfg' },
        { relPath: 'options.cfg', bytes: options.length, sha256: sha256(options), includedBy: 'client.cfg' },
      ]);
    });
  });

  it('deduplicates diamond includes and seed overlap without false cycles', () => {
    withTempRoot(root => {
      writeCfg(root, 'client.cfg', '.include "a.cfg"\n.include "b.cfg"\n.include "login.cfg"\n');
      writeCfg(root, 'a.cfg', '.include "shared.cfg"\n');
      writeCfg(root, 'b.cfg', '.include "./shared.cfg"\n');
      writeCfg(root, 'shared.cfg', '[Shared]\nkey=1\n');
      writeCfg(root, 'login.cfg', '[Login]\nport=44453\n');

      const manifest = discoverCfgIncludes(root, { seeds: ['client.cfg', 'login.cfg'] });
      assert.deepEqual(manifest.missing, []);
      assert.deepEqual(manifest.cycles, []);
      assert.deepEqual(manifest.rejected, []);
      assert.deepEqual(
        manifest.files.map(f => [f.relPath, f.includedBy]),
        [
          ['client.cfg', null],
          ['a.cfg', 'client.cfg'],
          ['shared.cfg', 'a.cfg'],
          ['b.cfg', 'client.cfg'],
          ['login.cfg', 'client.cfg'],
        ],
      );
    });
  });

  it('detects direct, mutual, and self cycles without infinite recursion', () => {
    withTempRoot(root => {
      writeCfg(root, 'a.cfg', '.include "b.cfg"\n');
      writeCfg(root, 'b.cfg', '.include "c.cfg"\n');
      writeCfg(root, 'c.cfg', '.include "a.cfg"\n.include "c.cfg"\n');

      const manifest = discoverCfgIncludes(root, { seeds: ['a.cfg'] });
      assert.deepEqual(manifest.missing, []);
      assert.deepEqual(manifest.rejected, []);
      assert.deepEqual(manifest.files.map(f => f.relPath), ['a.cfg', 'b.cfg', 'c.cfg']);
      assert.deepEqual(manifest.cycles, [
        { relPath: 'a.cfg', includedBy: 'c.cfg', stack: ['a.cfg', 'b.cfg', 'c.cfg', 'a.cfg'] },
        { relPath: 'c.cfg', includedBy: 'c.cfg', stack: ['a.cfg', 'b.cfg', 'c.cfg', 'c.cfg'] },
      ]);
    });
  });

  it('records missing includes and seeds cleanly and deduplicates repeated missing targets', () => {
    withTempRoot(root => {
      writeCfg(root, 'client.cfg', '.include "ghost.cfg"\n.include "ghost.cfg"\n.include "other.cfg"\n');
      const manifest = discoverCfgIncludes(root, { seeds: ['client.cfg', 'absent.cfg'] });
      assert.deepEqual(manifest.files.map(f => f.relPath), ['client.cfg']);
      assert.deepEqual(manifest.missing, [
        { relPath: 'ghost.cfg', includedBy: 'client.cfg' },
        { relPath: 'other.cfg', includedBy: 'client.cfg' },
        { relPath: 'absent.cfg', includedBy: null },
      ]);
      assert.deepEqual(manifest.cycles, []);
      assert.deepEqual(manifest.rejected, []);
    });
  });

  it('rejects absolute paths, traversal, backslash escapes, NUL bytes, and control chars', () => {
    assert.deepEqual(normalizeIncludePath('/etc/passwd'), { ok: false, reason: 'absolute' });
    assert.deepEqual(normalizeIncludePath('\\Windows\\win.ini'), { ok: false, reason: 'absolute' });
    assert.deepEqual(normalizeIncludePath('\\\\server\\share\\a.cfg'), { ok: false, reason: 'absolute' });
    assert.deepEqual(normalizeIncludePath('C:\\secret.cfg'), { ok: false, reason: 'absolute' });
    assert.deepEqual(normalizeIncludePath('C:secret.cfg'), { ok: false, reason: 'absolute' });
    assert.deepEqual(normalizeIncludePath('../secret.cfg'), { ok: false, reason: 'traversal' });
    assert.deepEqual(normalizeIncludePath('sub/../../secret.cfg'), { ok: false, reason: 'traversal' });
    assert.deepEqual(normalizeIncludePath('sub\\..\\..\\secret.cfg'), { ok: false, reason: 'traversal' });
    assert.deepEqual(normalizeIncludePath('bad\0.cfg'), { ok: false, reason: 'nul-byte' });
    assert.deepEqual(normalizeIncludePath('bad\x07.cfg'), { ok: false, reason: 'control-char' });
    assert.deepEqual(normalizeIncludePath(''), { ok: false, reason: 'empty' });
    assert.deepEqual(normalizeIncludePath('.'), { ok: false, reason: 'empty' });
    assert.deepEqual(normalizeIncludePath('sub/'), { ok: false, reason: 'invalid-path' });

    withTempRoot(root => {
      writeCfg(root, 'client.cfg', Buffer.concat([
        Buffer.from('.include "/etc/passwd"\n'),
        Buffer.from('.include "../escape.cfg"\n'),
        Buffer.from('.include "sub\\..\\..\\escape.cfg"\n'),
        Buffer.from('.include "C:\\Windows\\win.ini"\n'),
        Buffer.from('.include "\\\\server\\share\\x.cfg"\n'),
        Buffer.from('.include "evil'),
        Buffer.from([0x00]),
        Buffer.from('.cfg"\n'),
      ]));
      const manifest = discoverCfgIncludes(root, { seeds: ['client.cfg'] });
      assert.deepEqual(manifest.files.map(f => f.relPath), ['client.cfg']);
      assert.deepEqual(
        manifest.rejected.map(r => r.reason),
        ['absolute', 'traversal', 'traversal', 'absolute', 'absolute', 'nul-byte'],
      );
    });
  });

  it('rejects symlinks (leaf and parent dir), directories, FIFOs, and hardlinks when configured', () => {
    withTempRoot(root => {
      withTempRoot(outside => {
        writeCfg(outside, 'secret.cfg', 'secret=1\n');
        mkdirSync(join(outside, 'dir'));
        writeCfg(outside, 'dir/in.cfg', 'secret=2\n');

        writeCfg(root, 'real.cfg', 'ok=1\n');
        linkSync(join(root, 'real.cfg'), join(root, 'hard.cfg'));
        mkdirSync(join(root, 'subdir.cfg'));
        symlinkSync(join(outside, 'secret.cfg'), join(root, 'sym-out.cfg'));
        symlinkSync(join(root, 'real.cfg'), join(root, 'sym-in.cfg'));
        symlinkSync(join(outside, 'dir'), join(root, 'sym-dir'));

        let hasFifo = false;
        try {
          execFileSync('mkfifo', [join(root, 'pipe.cfg')]);
          hasFifo = true;
        } catch {
          hasFifo = false;
        }

        const lines = [
          '.include "sym-out.cfg"',
          '.include "sym-in.cfg"',
          '.include "sym-dir/in.cfg"',
          '.include "subdir.cfg"',
          '.include "hard.cfg"',
          ...(hasFifo ? ['.include "pipe.cfg"'] : []),
        ];
        writeCfg(root, 'client.cfg', lines.join('\n') + '\n');

        // Default: hardlinks, symlinks, dir, and FIFO are all rejected (matching sibling modules).
        const defaultManifest = discoverCfgIncludes(root, { seeds: ['client.cfg'] });
        assert.deepEqual(defaultManifest.files.map(f => f.relPath), ['client.cfg']);
        assert.deepEqual(
          defaultManifest.rejected.map(r => [r.relPath, r.reason]),
          [
            ['sym-out.cfg', 'symlink'],
            ['sym-in.cfg', 'symlink'],
            ['sym-dir/in.cfg', 'symlink'],
            ['subdir.cfg', 'directory'],
            ['hard.cfg', 'hardlink'],
            ...(hasFifo ? [['pipe.cfg', 'fifo']] : []),
          ],
        );

        // Opting out with rejectHardlinks: false admits hardlink while still blocking symlinks/dir/FIFO.
        const relaxedManifest = discoverCfgIncludes(root, { seeds: ['client.cfg'], rejectHardlinks: false });
        assert.deepEqual(relaxedManifest.files.map(f => f.relPath), ['client.cfg', 'hard.cfg']);
        assert.ok(!relaxedManifest.rejected.some(r => r.relPath === 'hard.cfg'));
      });
    });
  });

  it('enforces maxDepth, maxFiles, maxFileBytes, and maxTotalBytes caps', () => {
    withTempRoot(root => {
      writeCfg(root, 'd0.cfg', '.include "d1.cfg"\n');
      writeCfg(root, 'd1.cfg', '.include "d2.cfg"\n');
      writeCfg(root, 'd2.cfg', '.include "d3.cfg"\n');
      writeCfg(root, 'd3.cfg', 'end=1\n');

      const depthManifest = discoverCfgIncludes(root, { seeds: ['d0.cfg'], maxDepth: 2 });
      assert.deepEqual(depthManifest.files.map(f => f.relPath), ['d0.cfg', 'd1.cfg', 'd2.cfg']);
      assert.deepEqual(depthManifest.rejected, [
        { raw: 'd3.cfg', relPath: 'd3.cfg', includedBy: 'd2.cfg', reason: 'max-depth' },
      ]);

      const clientBuf = writeCfg(root, 'client.cfg', '.include "f1.cfg"\n.include "f2.cfg"\n.include "f3.cfg"\n');
      writeCfg(root, 'f1.cfg', '1234567890');
      writeCfg(root, 'f2.cfg', '1234567890');
      writeCfg(root, 'f3.cfg', '1234567890');

      const countManifest = discoverCfgIncludes(root, { seeds: ['client.cfg'], maxFiles: 3 });
      assert.deepEqual(countManifest.files.map(f => f.relPath), ['client.cfg', 'f1.cfg', 'f2.cfg']);
      assert.deepEqual(countManifest.rejected, [
        { raw: 'f3.cfg', relPath: 'f3.cfg', includedBy: 'client.cfg', reason: 'max-files' },
      ]);

      const zeroDepth = discoverCfgIncludes(root, { seeds: ['d0.cfg'], maxDepth: 0 });
      assert.deepEqual(zeroDepth.files.map(f => f.relPath), ['d0.cfg']);
      assert.deepEqual(zeroDepth.rejected, [
        { raw: 'd1.cfg', relPath: 'd1.cfg', includedBy: 'd0.cfg', reason: 'max-depth' },
      ]);

      const zeroFiles = discoverCfgIncludes(root, { seeds: ['d0.cfg'], maxFiles: 0 });
      assert.deepEqual(zeroFiles.files, []);
      assert.deepEqual(zeroFiles.rejected, [
        { raw: 'd0.cfg', relPath: 'd0.cfg', includedBy: null, reason: 'max-files' },
      ]);

      writeCfg(root, 'big-seed.cfg', '.include "big.cfg"\n.include "small.cfg"\n');
      writeCfg(root, 'big.cfg', 'x'.repeat(200));
      writeCfg(root, 'small.cfg', 'ok=1\n');
      const fileSizeManifest = discoverCfgIncludes(root, { seeds: ['big-seed.cfg'], maxFileBytes: 100 });
      assert.deepEqual(fileSizeManifest.files.map(f => f.relPath), ['big-seed.cfg', 'small.cfg']);
      assert.deepEqual(fileSizeManifest.rejected, [
        { raw: 'big.cfg', relPath: 'big.cfg', includedBy: 'big-seed.cfg', reason: 'max-file-bytes' },
      ]);

      const totalSizeManifest = discoverCfgIncludes(root, { seeds: ['client.cfg'], maxTotalBytes: clientBuf.length + 15 });
      assert.deepEqual(totalSizeManifest.files.map(f => f.relPath), ['client.cfg', 'f1.cfg']);
      assert.deepEqual(
        totalSizeManifest.rejected.map(r => [r.relPath, r.reason]),
        [
          ['f2.cfg', 'max-total-bytes'],
          ['f3.cfg', 'max-total-bytes'],
        ],
      );
    });
  });

  it('ignores commented includes and handles BOM, CRLF, CR, Latin-1, and malformed directives', () => {
    const raw = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]), // UTF-8 BOM
      Buffer.from('.include "first.cfg"\r\n'),
      Buffer.from('// .include "ignored-slash.cfg"\r\n'),
      Buffer.from('# .include "ignored-hash.cfg"\r\n'),
      Buffer.from('; .include "ignored-semi.cfg"\r\n'),
      Buffer.from('  \t// .include "ignored-indented.cfg"\r'),
      Buffer.from('key = ".include not-a-directive.cfg"\n'),
      Buffer.from('.include \'second.cfg\' // trailing .include "nope.cfg"\r\n'),
      Buffer.from('.include third.cfg#comment\r\n'),
      Buffer.from('.include fourth.cfg;comment\n'),
      Buffer.from('.include fifth.cfg//comment\n'),
      Buffer.from([0x23, 0x20, 0x80, 0x9f, 0xe9, 0x0a]), // Latin-1 high bytes in comment
      Buffer.from('.include "unclosed.cfg\n'),
      Buffer.from('.include ""\n'),
      Buffer.from('.include "extra.cfg" trailing\n'),
      Buffer.from('.included_setting=1\n'),
    ]);

    const parsed = extractCfgIncludes(raw);
    assert.deepEqual(
      parsed.includes.map(x => x.raw),
      ['first.cfg', 'second.cfg', 'third.cfg', 'fourth.cfg', 'fifth.cfg'],
    );
    assert.deepEqual(
      parsed.rejected.map(x => x.reason),
      ['unterminated-quote', 'empty', 'malformed-directive'],
    );

    const utf16Bom = '\ufeff.include "a.cfg"\r\n\u200b# .include "b.cfg"\r\n';
    assert.deepEqual(extractCfgIncludes(utf16Bom).includes.map(x => x.raw), ['a.cfg']);
  });

  it('uses default CFG_NAMES seeds, supports symlinked root anchor, and validates options', () => {
    withTempRoot(root => {
      withTempRoot(parent => {
        writeCfg(root, 'client.cfg', '.include "custom.cfg"\n');
        writeCfg(root, 'custom.cfg', '[Custom]\nactive=1\n');
        const rootLink = join(parent, 'game-root-link');
        symlinkSync(root, rootLink);

        const a = discoverCfgIncludes(rootLink);
        const b = discoverCfgIncludes(root);
        assert.deepEqual(a, b);
        assert.deepEqual(a.files.map(f => [f.relPath, f.includedBy]), [
          ['client.cfg', null],
          ['custom.cfg', 'client.cfg'],
        ]);
        assert.equal(a.missing.length, CFG_NAMES.length - 2);
        assert.deepEqual(a.cycles, []);
        assert.deepEqual(a.rejected, []);

        assert.throws(() => discoverCfgIncludes(''), TypeError);
        assert.throws(() => discoverCfgIncludes(join(root, 'client.cfg')), Error);
        assert.throws(() => discoverCfgIncludes(root, { maxDepth: -1 }), RangeError);
        assert.throws(() => discoverCfgIncludes(root, { maxFiles: 1.5 }), RangeError);
        assert.throws(() => discoverCfgIncludes(root, { seeds: 'client.cfg' }), TypeError);
      });
    });
  });

  it('fast-rejects inputs without .include while preserving UTF-16LE/BE BOM includes and line numbers', () => {
    const noIncStr = '[ClientGraphics]\nscreenWidth=1920\nscreenHeight=1080\n';
    const noIncBuf = Buffer.from(noIncStr, 'latin1');
    const noIncView = new Uint8Array(noIncBuf.buffer, noIncBuf.byteOffset, noIncBuf.byteLength);
    assert.deepEqual(extractCfgIncludes(noIncStr), { includes: [], rejected: [] });
    assert.deepEqual(extractCfgIncludes(noIncBuf), { includes: [], rejected: [] });
    assert.deepEqual(extractCfgIncludes(noIncView), { includes: [], rejected: [] });

    // UTF-16LE and UTF-16BE buffers/views lack ASCII '.include' byte sequence but must still decode and extract.
    const u16Body = '[Section]\nkey=val\n.include "sub/a.inc"\nfoo=bar\n.include ""\n';
    const u16Le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(u16Body, 'utf16le')]);
    const u16BeBody = Buffer.from(u16Body, 'utf16le');
    u16BeBody.swap16();
    const u16Be = Buffer.concat([Buffer.from([0xfe, 0xff]), u16BeBody]);
    const u16LeView = new Uint8Array(u16Le.buffer, u16Le.byteOffset, u16Le.byteLength);
    const u16BeView = new Uint8Array(u16Be.buffer, u16Be.byteOffset, u16Be.byteLength);

    for (const sample of [u16Le, u16Be, u16LeView, u16BeView]) {
      const parsed = extractCfgIncludes(sample);
      assert.deepEqual(parsed.includes, [{ raw: 'sub/a.inc', line: 3 }]);
      assert.deepEqual(parsed.rejected, [{ raw: '', line: 5, reason: 'empty' }]);
    }

    // UTF-16LE/BE without any .include fast-rejects cleanly after decode.
    const u16EmptyLe = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a=1\nb=2\n', 'utf16le')]);
    const u16EmptyBeBody = Buffer.from('a=1\nb=2\n', 'utf16le');
    u16EmptyBeBody.swap16();
    const u16EmptyBe = Buffer.concat([Buffer.from([0xfe, 0xff]), u16EmptyBeBody]);
    assert.deepEqual(extractCfgIncludes(u16EmptyLe), { includes: [], rejected: [] });
    assert.deepEqual(extractCfgIncludes(u16EmptyBe), { includes: [], rejected: [] });
  });

  it('short-circuits repeated missing includes before readConfinedFile while keeping maxDepth/maxFiles precedence', () => {
    withTempRoot(root => {
      writeCfg(root, 'root.cfg', '.include "ghost.cfg"\n.include "a.cfg"\n.include "b.cfg"\n');
      writeCfg(root, 'a.cfg', '.include "ghost.cfg"\n.include "deep.cfg"\n');
      writeCfg(root, 'b.cfg', '.include "ghost.cfg"\n');
      writeCfg(root, 'deep.cfg', '.include "ghost.cfg"\n');

      // maxDepth=2: root(0)->ghost(1, missing), a(1)->ghost(2, skipped via missingSeen),
      // deep(2)->ghost(3, exceeds maxDepth so still rejected as max-depth!).
      const res = discoverCfgIncludes(root, { seeds: ['root.cfg'], maxDepth: 2 });
      assert.deepEqual(res.missing, [{ relPath: 'ghost.cfg', includedBy: 'root.cfg' }]);
      assert.deepEqual(res.rejected, [
        { raw: 'ghost.cfg', relPath: 'ghost.cfg', includedBy: 'deep.cfg', reason: 'max-depth' },
      ]);
      assert.deepEqual(res.files.map(f => f.relPath), ['root.cfg', 'a.cfg', 'deep.cfg', 'b.cfg']);
    });
  });
});
