import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePins } from '../lib/native-app.js';
import { smallGame } from './fixtures/small-game.mjs';

const TOOL = fileURLToPath(new URL('../tools/generate-native-pins.mjs', import.meta.url));
const HEAD_BYTES = 36;
const MAX_INDEX = 8 * 1024 * 1024;
const INT_MAX = 2147483647;
const sha = buf => createHash('sha256').update(buf).digest('hex');

function tempRoot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'swg-pins-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTre5({ magic = 'EERT5000', indexOffset = 64, sizeA = 24, sizeB = 16, seed = 1, totalBytes } = {}) {
  const indexSize = sizeA + sizeB;
  const bytes = totalBytes ?? Math.max(HEAD_BYTES, indexOffset + indexSize + 16);
  const buf = Buffer.alloc(bytes);
  buf.write(magic, 0, 'latin1');
  buf.writeUInt32LE(indexOffset, 12);
  buf.writeUInt32LE(sizeA, 20);
  buf.writeUInt32LE(sizeB, 28);
  for (let i = HEAD_BYTES; i < bytes; i++) buf[i] = (seed * 37 + i * 13) & 0xff;
  return {
    buf,
    bytes,
    headHash: sha(buf.subarray(0, HEAD_BYTES)),
    indexHash: sha(buf.subarray(indexOffset, indexOffset + indexSize)),
  };
}

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
}

const server = 'swgsource_3.0.tre';
const game = (root, data) => smallGame(mkdtempSync(join(root, 'game-')), { [server]: data });
const scan = dir => runTool(['--stock-dir', dir, '--out-indices', join(dir, 'indices.json')]);

test('--base-indices preserves declared roles and rejects invalid names or roles', t => {
  const root = tempRoot(t), tre = makeTre5({ seed: 5 });
  const row = (name, role, priority) => ({ name, role, priority, bytes: tre.bytes, head: HEAD_BYTES, sha256: tre.headHash, indexHash: tre.indexHash });
  const rows = [
    row('world-core.v2.tre', 'stock', null),
    row('galaxy.4.tre', 'source', 8),
    row('patch_00.tre', 'source', 1),
  ];
  const base = join(root, 'base.json'), out = join(root, 'out.json');
  writeFileSync(base, JSON.stringify(rows));
  const res = runTool(['--base-indices', base, '--out-indices', out]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const valid = readFileSync(out, 'utf8');
  assert.deepEqual(parsePins(valid), rows);

  for (const bad of [row('patch_01.tre', 'unknown', 60), row('folder/world.tre', 'source', 9)]) {
    writeFileSync(base, JSON.stringify([...rows, bad]));
    const invalid = runTool(['--base-indices', base, '--out-indices', out]);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /invalid archive pin/);
    assert.equal(readFileSync(out, 'utf8'), valid);
  }
});

test('rejects invalid TRE magic', t => {
  const root = tempRoot(t);
  assert.equal(scan(game(root, makeTre5().buf)).status, 0);
  const res = scan(game(root, makeTre5({ magic: 'EERT4000' }).buf));
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /Invalid TRE magic in swgsource_3\.0\.tre: EERT4000/);
});

test('rejects TRE index larger than 8 MiB, zero-sized, or past EOF', t => {
  const root = tempRoot(t);
  // Index > 8 MiB (a sparse file, so the test stays fast and light).
  const head = Buffer.alloc(HEAD_BYTES);
  head.write('EERT5000', 0, 'latin1');
  head.writeUInt32LE(HEAD_BYTES, 12);
  head.writeUInt32LE(MAX_INDEX, 20);
  head.writeUInt32LE(1, 28);
  const over = game(root, head);
  truncateSync(join(over, server), HEAD_BYTES + MAX_INDEX + 1);
  for (const dir of [
    over,
    game(root, makeTre5({ sizeA: 0, sizeB: 0, totalBytes: 128 }).buf),
    game(root, makeTre5({ indexOffset: 64, sizeA: 64, sizeB: 16, totalBytes: 128 }).buf),
  ]) {
    const res = scan(dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /TRE index out of bounds in swgsource_3\.0\.tre/);
  }
});

test('rejects TRE file size out of bounds (under 36 bytes or over INT_MAX)', t => {
  const root = tempRoot(t), small = scan(game(root, Buffer.alloc(HEAD_BYTES - 1)));
  assert.notEqual(small.status, 0);
  assert.match(small.stderr, /TRE size out of bounds \(35\): swgsource_3\.0\.tre/);
  const head = Buffer.alloc(HEAD_BYTES);
  head.write('EERT5000', 0, 'latin1');
  const dir = game(root, head);
  truncateSync(join(dir, server), INT_MAX + 1);
  const huge = scan(dir);
  assert.notEqual(huge.status, 0);
  assert.match(huge.stderr, new RegExp(`TRE size out of bounds \\(${INT_MAX + 1}\\): swgsource_3\\.0\\.tre`));
});
