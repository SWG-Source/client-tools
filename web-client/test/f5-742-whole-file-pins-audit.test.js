// F5-742: Adversarial audit of commit 7584e25c whole-file pins generator
// (tools/generate-native-pins.mjs) and manifest admission (lib/native-app.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, parsePins } from '../lib/native-app.js';

const PIN_TOOL = fileURLToPath(new URL('../tools/generate-native-pins.mjs', import.meta.url));
const HEAD_BYTES = 36;
const CHUNK_BYTES = 1024 * 1024;
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeTempDir(t, prefix = 'f5-742-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTre5({ indexOffset = 64, sizeA = 24, sizeB = 16, totalBytes, seed = 7 } = {}) {
  const indexSize = sizeA + sizeB;
  const bytes = totalBytes ?? Math.max(HEAD_BYTES, indexOffset + indexSize + 32);
  const buf = Buffer.alloc(bytes);
  buf.write('EERT5000', 0, 'latin1');
  buf.writeUInt32LE(indexOffset, 12);
  buf.writeUInt32LE(sizeA, 20);
  buf.writeUInt32LE(sizeB, 28);
  for (let i = HEAD_BYTES; i < bytes; i++) buf[i] = (seed * 31 + i * 17 + (i >> 8)) & 0xff;
  return {
    buf,
    bytes,
    indexOffset,
    indexSize,
    headHash: sha256(buf.subarray(0, HEAD_BYTES)),
    indexHash: sha256(buf.subarray(indexOffset, indexOffset + indexSize)),
    fileHash: sha256(buf),
  };
}

function makePinRow(name, tre, { role = 'stock', priority = 0, head = HEAD_BYTES, includeIndex = true, fileSha256 } = {}) {
  const row = {
    name,
    role,
    priority,
    bytes: tre.bytes,
    head,
    sha256: sha256(tre.buf.subarray(0, head)),
  };
  if (includeIndex) row.indexHash = tre.indexHash;
  if (fileSha256 !== undefined) row.fileSha256 = fileSha256;
  return row;
}

function runPins(args, { nodeArgs = [], env = process.env, timeout = 5000 } = {}) {
  return spawnSync(process.execPath, [...nodeArgs, PIN_TOOL, ...args], {
    encoding: 'utf8',
    env,
    timeout,
  });
}

function mkfifoOrSkip(path) {
  const r = spawnSync('mkfifo', [path], { encoding: 'utf8' });
  return r.status === 0;
}

function makeFsHookUrl(script) {
  return 'data:text/javascript;base64,' + Buffer.from(script, 'utf8').toString('base64');
}

test('F5-742 rejects symlink, FIFO, hardlink, directory, NUL, and traversal edge cases for --hash-dir / --base-indices / --out-indices', t => {
  const root = makeTempDir(t);
  const game = join(root, 'game');
  const outside = join(root, 'outside');
  mkdirSync(game);
  mkdirSync(outside);

  const tre = makeTre5({ totalBytes: 256 });
  const row = makePinRow('sku0_client.toc', tre, { head: tre.bytes, includeIndex: false });
  const base = join(root, 'base.json');
  const out = join(root, 'out.json');
  writeFileSync(base, JSON.stringify([row]));
  writeFileSync(out, 'SENTINEL_ORIGINAL\n');

  // --hash-dir requires --out-indices.
  const noOut = runPins(['--base-indices', base, '--hash-dir', game]);
  assert.notEqual(noOut.status, 0);
  assert.match(noOut.stderr, /Usage:/);
  const oldOption = runPins(['--base-indices', base, '--hash-dir', game, '--out-loose', out]);
  assert.notEqual(oldOption.status, 0);
  assert.match(oldOption.stderr, /Unknown pin option: --out-loose/);

  // NUL bytes rejected in CLI option values (injected into process.argv since execve forbids NUL).
  for (const flag of ['--hash-dir', '--base-indices', '--out-indices']) {
    const argvHook = makeFsHookUrl(`process.argv.splice(2, 0, ${JSON.stringify(flag)}, 'bad\\u0000path');`);
    const r = runPins([], { nodeArgs: ['--import', argvHook] });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Missing value for --/);
  }

  // Symlink archive in --hash-dir.
  const extTarget = join(outside, 'sku0_client.toc');
  writeFileSync(extTarget, tre.buf);
  const gamePath = join(game, 'sku0_client.toc');
  symlinkSync(extTarget, gamePath);
  const symRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out]);
  assert.notEqual(symRes.status, 0);
  assert.match(symRes.stderr, /Invalid archive for whole-file pin/);
  assert.equal(readFileSync(out, 'utf8'), 'SENTINEL_ORIGINAL\n');
  rmSync(gamePath);

  // Hardlink (nlink > 1) archive in --hash-dir.
  linkSync(extTarget, gamePath);
  const hlRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out]);
  assert.notEqual(hlRes.status, 0);
  assert.match(hlRes.stderr, /Invalid archive for whole-file pin/);
  assert.equal(readFileSync(out, 'utf8'), 'SENTINEL_ORIGINAL\n');
  rmSync(gamePath);

  // Directory matching archive name in --hash-dir.
  mkdirSync(gamePath);
  const dirRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out]);
  assert.notEqual(dirRes.status, 0);
  assert.match(dirRes.stderr, /Invalid archive for whole-file pin/);
  assert.equal(readFileSync(out, 'utf8'), 'SENTINEL_ORIGINAL\n');
  rmSync(gamePath, { recursive: true });

  // FIFO matching archive name in --hash-dir must fail immediately without hanging.
  if (mkfifoOrSkip(gamePath)) {
    const fifoRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out], { timeout: 2000 });
    assert.equal(fifoRes.error, undefined, 'FIFO handling must not time out');
    assert.notEqual(fifoRes.status, 0);
    assert.match(fifoRes.stderr, /Invalid archive for whole-file pin/);
    assert.equal(readFileSync(out, 'utf8'), 'SENTINEL_ORIGINAL\n');
    rmSync(gamePath);
  }

  // Restore clean regular archive for --out-indices and name-traversal tests.
  writeFileSync(gamePath, tre.buf);

  // Traversal, absolute path, backslash smuggling, slash smuggling, and case variants in --base-indices.
  for (const badName of [
    '../sku0_client.toc',
    'sub/sku0_client.toc',
    'sub\\sku0_client.toc',
    'sku0..client.toc',
    '/etc/passwd.toc',
    'SKU0_CLIENT.TOC',
    'sku0_client.TOC',
    'sku0_client.toc\0',
  ]) {
    const badBase = join(root, 'bad-name.json');
    writeFileSync(badBase, JSON.stringify([{ ...row, name: badName }]));
    const r = runPins(['--base-indices', badBase, '--hash-dir', game, '--out-indices', out]);
    assert.notEqual(r.status, 0, `expected reject for name=${JSON.stringify(badName)}`);
    assert.equal(readFileSync(out, 'utf8'), 'SENTINEL_ORIGINAL\n');
  }

  // --out-indices targeting a symlink, dangling symlink, directory, or FIFO is refused.
  const symOut = join(root, 'sym-out.json');
  symlinkSync(out, symOut);
  assert.match(runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', symOut]).stderr, /symlink/);

  const danglingOut = join(root, 'dangling-out.json');
  symlinkSync(join(root, 'missing-target.json'), danglingOut);
  assert.match(runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', danglingOut]).stderr, /symlink/);

  const dirOut = join(root, 'dir-out');
  mkdirSync(dirOut);
  assert.match(runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', dirOut]).stderr, /non-regular/);

  const fifoOut = join(root, 'fifo-out.json');
  if (mkfifoOrSkip(fifoOut)) {
    const r = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', fifoOut], { timeout: 2000 });
    assert.equal(r.error, undefined);
    assert.match(r.stderr, /non-regular/);
  }

  // --out-indices targeting the pinned archive through a symlinked parent dir is refused.
  const gameAlias = join(root, 'game-alias');
  symlinkSync(game, gameAlias);
  const aliasTarget = join(gameAlias, 'sku0_client.toc');
  const overwriteRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', aliasTarget]);
  assert.notEqual(overwriteRes.status, 0);
  assert.match(overwriteRes.stderr, /overwrite a pinned archive/);
  assert.deepEqual(readFileSync(gamePath), tre.buf);
});

test('F5-742 handles TOCTOU mid-hash mutation, size mismatch, and short partial reads deterministically', t => {
  const root = makeTempDir(t);
  const game = join(root, 'game');
  mkdirSync(game);

  const tre = makeTre5({ indexOffset: CHUNK_BYTES - 12, sizeA: 64, sizeB: 64, totalBytes: CHUNK_BYTES + 4096, seed: 11 });
  const name = 'swgsource_1.0.tre';
  const file = join(game, name);
  const base = join(root, 'base.json');
  const out = join(root, 'out.json');
  writeFileSync(file, tre.buf);
  writeFileSync(base, JSON.stringify([makePinRow(name, tre, { role: 'source', priority: 60 })]));
  writeFileSync(out, 'ORIGINAL_SENTINEL\n');

  // Short partial reads (max 1999 bytes per readSync) across >1 MiB must produce identical digest.
  const partialHook = makeFsHookUrl(`
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const orig = fs.readSync;
    let hits = 0;
    fs.readSync = (fd, buf, off, len, pos) => {
      if (buf.length === ${CHUNK_BYTES}) hits++;
      return orig(fd, buf, off, Math.min(len, 1999), pos);
    };
    process.on('exit', () => { if (hits > 10) process.stderr.write('PARTIAL_HOOK_OK:' + hits + '\\n'); });
    syncBuiltinESMExports();
  `);
  const partialRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out], {
    nodeArgs: ['--import', partialHook],
  });
  assert.equal(partialRes.status, 0, partialRes.stderr);
  assert.match(partialRes.stderr, /PARTIAL_HOOK_OK:/);
  const parsed = parsePins(readFileSync(out, 'utf8'));
  assert.equal(parsed[0].fileSha256, tre.fileHash);

  // Early EOF mid-chunk (readSync returning 0) fails closed without modifying output.
  writeFileSync(out, 'ORIGINAL_SENTINEL\n');
  const eofHook = makeFsHookUrl(`
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const orig = fs.readSync;
    let calls = 0;
    fs.readSync = (fd, buf, off, len, pos) => {
      if (buf.length === ${CHUNK_BYTES} && ++calls === 2) return 0;
      return orig(fd, buf, off, len, pos);
    };
    syncBuiltinESMExports();
  `);
  const eofRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out], {
    nodeArgs: ['--import', eofHook],
  });
  assert.notEqual(eofRes.status, 0);
  assert.match(eofRes.stderr, /Archive changed during whole-file pinning/);
  assert.equal(readFileSync(out, 'utf8'), 'ORIGINAL_SENTINEL\n');

  // Mid-hash hardlink / nlink change detected via stamp check on fstatSync.
  const nlinkHook = makeFsHookUrl(`
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const orig = fs.fstatSync;
    let seen = 0;
    fs.fstatSync = (fd, opts) => {
      const st = orig(fd, opts);
      if (st.isFile() && st.size === ${tre.bytes}n && ++seen === 2) {
        return new Proxy(st, { get: (t, p) => p === 'nlink' ? 2n : Reflect.get(t, p, t) });
      }
      return st;
    };
    syncBuiltinESMExports();
  `);
  const nlinkRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out], {
    nodeArgs: ['--import', nlinkHook],
  });
  assert.notEqual(nlinkRes.status, 0);
  assert.match(nlinkRes.stderr, /Archive changed during whole-file pinning/);
  assert.equal(readFileSync(out, 'utf8'), 'ORIGINAL_SENTINEL\n');

  // Truncated and grown archive sizes fail before replacing output.
  writeFileSync(file, tre.buf.subarray(0, tre.bytes - 1));
  assert.match(runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out]).stderr, /Invalid archive for whole-file pin/);
  assert.equal(readFileSync(out, 'utf8'), 'ORIGINAL_SENTINEL\n');

  writeFileSync(file, Buffer.concat([tre.buf, Buffer.from([0])]));
  assert.match(runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out]).stderr, /Invalid archive for whole-file pin/);
  assert.equal(readFileSync(out, 'utf8'), 'ORIGINAL_SENTINEL\n');

  // Empty/zero-byte archive fails closed.
  writeFileSync(file, Buffer.alloc(0));
  assert.match(runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out]).stderr, /Invalid archive for whole-file pin/);
  assert.equal(readFileSync(out, 'utf8'), 'ORIGINAL_SENTINEL\n');
});

test('F5-742 enforces unique JSON keys, rejects prototype-poisoning keys in --base-indices, and defends fileSha256 against prototype pollution and head===bytes contradiction', t => {
  const root = makeTempDir(t);
  const game = join(root, 'game');
  mkdirSync(game);

  const toc = Buffer.alloc(64, 0x52);
  const tocHash = sha256(toc);
  const fakeHash = '0'.repeat(64);
  writeFileSync(join(game, 'sku0_client.toc'), toc);

  const row = {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: 0,
    bytes: toc.length,
    head: toc.length,
    sha256: tocHash,
  };
  const out = join(root, 'out.json');
  writeFileSync(out, 'UNCHANGED\n');

  // Duplicate JSON keys in --base-indices rejected without replacing output.
  const dupBase = join(root, 'dup.json');
  writeFileSync(
    dupBase,
    `[{"name":"sku0_client.toc","role":"stock","priority":0,"bytes":64,"head":64,"sha256":"${tocHash}","fileSha256":"${fakeHash}","fileSha256":"${tocHash}"}]`,
  );
  const dupRes = runPins(['--base-indices', dupBase, '--hash-dir', game, '--out-indices', out]);
  assert.notEqual(dupRes.status, 0);
  assert.match(dupRes.stderr, /Base indices contains invalid JSON number or duplicate key/);
  assert.equal(readFileSync(out, 'utf8'), 'UNCHANGED\n');

  // Prototype-poisoning keys in --base-indices rejected without replacing output.
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const protoBase = join(root, `proto-${key}.json`);
    writeFileSync(
      protoBase,
      `[{"name":"sku0_client.toc","role":"stock","priority":0,"bytes":64,"head":64,"sha256":"${tocHash}","${key}":{"polluted":true}}]`,
    );
    const protoRes = runPins(['--base-indices', protoBase, '--hash-dir', game, '--out-indices', out]);
    assert.notEqual(protoRes.status, 0, `expected reject for key=${key}`);
    assert.match(protoRes.stderr, /invalid archive pin/);
    assert.equal(readFileSync(out, 'utf8'), 'UNCHANGED\n');
  }

  // Contradictory head===bytes row with fileSha256 !== sha256 rejected by both parsePins and buildCatalog.
  assert.throws(() => parsePins(JSON.stringify([{ ...row, fileSha256: fakeHash }])), /invalid archive pin/);
  assert.throws(() => buildCatalog(game, 'historical', [{ ...row, fileSha256: fakeHash }]));
  // Matching head===bytes fileSha256 is admitted.
  assert.equal(parsePins(JSON.stringify([{ ...row, fileSha256: tocHash }]))[0].fileSha256, tocHash);

  // Polluted Object.prototype.fileSha256 / indexHash must neither leak into manifests nor break valid rows.
  Object.prototype.fileSha256 = fakeHash;
  Object.prototype.indexHash = fakeHash;
  try {
    const parsed = parsePins(JSON.stringify([row]));
    assert.equal(parsed.length, 1);
    const cat = buildCatalog(game, 'historical', [row]);
    const manifest = JSON.parse(cat.manifest);
    assert.equal('sha256' in manifest.files[0], false);
  } finally {
    delete Object.prototype.fileSha256;
    delete Object.prototype.indexHash;
  }

  Object.prototype.fileSha256 = 'NOT-HEX';
  try {
    assert.equal(parsePins(JSON.stringify([row])).length, 1);
  } finally {
    delete Object.prototype.fileSha256;
  }
});

test('F5-742 verifies multi-chunk boundary hashing (3-chunk index, multi-chunk head, exact 1 MiB sizes) and edition isolation without overwriting outputs on failure', t => {
  const root = makeTempDir(t);
  const game = join(root, 'game');
  mkdirSync(game);

  // 3-chunk index span: starts in chunk 0, crosses all of chunk 1, ends in chunk 2.
  const tre3 = makeTre5({
    indexOffset: CHUNK_BYTES - 17,
    sizeA: CHUNK_BYTES,
    sizeB: 41,
    totalBytes: 2 * CHUNK_BYTES + 128,
    seed: 19,
  });
  // Multi-chunk head (> 1 MiB) and exact 1 MiB archive.
  const treExact = makeTre5({ indexOffset: 64, sizeA: 32, sizeB: 16, totalBytes: CHUNK_BYTES, seed: 23 });
  const treBigHead = makeTre5({ indexOffset: 128, sizeA: 32, sizeB: 32, totalBytes: CHUNK_BYTES + 2048, seed: 29 });

  const toc = Buffer.alloc(64, 0x33);
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'swgsource_1.0.tre'), tre3.buf);
  writeFileSync(join(game, 'swgsource_2.0.tre'), treExact.buf);
  writeFileSync(join(game, 'swgsource_3.0.tre'), treBigHead.buf);

  const rows = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha256(toc) },
    makePinRow('swgsource_1.0.tre', tre3, { role: 'source', priority: 60 }),
    makePinRow('swgsource_2.0.tre', treExact, { role: 'source', priority: 61 }),
    makePinRow('swgsource_3.0.tre', treBigHead, { role: 'source', priority: 85, head: CHUNK_BYTES + 19 }),
  ];
  const base = join(root, 'base.json');
  const out = join(root, 'indices.json');
  writeFileSync(base, JSON.stringify(rows));

  const res = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out]);
  assert.equal(res.status, 0, res.stderr);
  const pinned = parsePins(readFileSync(out, 'utf8'));
  const byName = new Map(pinned.map(r => [r.name, r]));
  assert.equal(byName.get('sku0_client.toc').fileSha256, sha256(toc));
  assert.equal(byName.get('swgsource_1.0.tre').fileSha256, tre3.fileHash);
  assert.equal(byName.get('swgsource_2.0.tre').fileSha256, treExact.fileHash);
  assert.equal(byName.get('swgsource_3.0.tre').fileSha256, treBigHead.fileHash);

  // Edition isolation: historical and source manifests contain no entry of the other and no digest.
  const hist = JSON.parse(buildCatalog(game, 'historical', pinned).manifest);
  assert.equal(hist.files.length, 1);
  assert.equal(hist.files[0].name, 'sku0_client.toc');
  assert.equal(hist.files[0].sha256, sha256(toc));
  assert.equal('fileSha256' in hist.files[0], false);

  const src = JSON.parse(buildCatalog(game, 'source', pinned).manifest);
  assert.equal(src.files.length, 4);
  for (const entry of src.files) {
    assert.equal(entry.sha256, byName.get(entry.name).fileSha256);
    assert.equal('fileSha256' in entry, false);
  }

  // Case collision / duplicate filename rows rejected before replacing existing output.
  const beforeText = readFileSync(out, 'utf8');
  const dupRowBase = join(root, 'dup-row.json');
  writeFileSync(dupRowBase, JSON.stringify([rows[0], { ...rows[0], priority: 1 }]));
  assert.notEqual(runPins(['--base-indices', dupRowBase, '--hash-dir', game, '--out-indices', out]).status, 0);
  assert.equal(readFileSync(out, 'utf8'), beforeText);

  // Invalid index offset/size bounds in TRE header rejected when indexHash is pinned.
  const badIdxTre = Buffer.from(treExact.buf);
  badIdxTre.writeUInt32LE(8 * 1024 * 1024 + 1, 20);
  writeFileSync(join(game, 'swgsource_2.0.tre'), badIdxTre);
  const badIdxRes = runPins(['--base-indices', base, '--hash-dir', game, '--out-indices', out]);
  assert.notEqual(badIdxRes.status, 0);
  assert.match(badIdxRes.stderr, /Invalid archive index for whole-file pin/);
  assert.equal(readFileSync(out, 'utf8'), beforeText);

  // head < 32 with indexHash set is rejected before replacing existing output.
  const shortHeadRows = [
    { ...rows[1], head: 31, sha256: sha256(tre3.buf.subarray(0, 31)) },
  ];
  const shortHeadBase = join(root, 'short-head.json');
  writeFileSync(shortHeadBase, JSON.stringify(shortHeadRows));
  const shortHeadRes = runPins(['--base-indices', shortHeadBase, '--hash-dir', game, '--out-indices', out]);
  assert.notEqual(shortHeadRes.status, 0);
  assert.match(shortHeadRes.stderr, /Invalid archive index for whole-file pin/);
  assert.equal(readFileSync(out, 'utf8'), beforeText);
});
