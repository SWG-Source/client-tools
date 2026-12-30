import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, parsePins } from '../lib/native-app.js';
import { bindArchives } from '../public/native/boot.mjs';

const tool = fileURLToPath(new URL('../tools/generate-native-pins.mjs', import.meta.url));
const hash = data => createHash('sha256').update(data).digest('hex');

// Synthetic TREE 0005 with one uncompressed member. Changing its name changes the index.
function tree(key) {
  const names = Buffer.from('texture/' + key + '.dds\0');
  const file = Buffer.alloc(36 + 4 + 24 + names.length);
  file.write('EERT5000');
  [1, 40, 0, 24, 0, names.length, names.length].forEach((n, i) => file.writeUInt32LE(n, 8 + 4 * i));
  file.writeUInt32LE(4, 44);
  file.writeUInt32LE(36, 48);
  names.copy(file, 64);
  return file;
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'native-pins-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'game'));
  const initial = ['stock', 'source'].map((role, priority) => {
    const name = role + '.tre', file = tree(role);
    writeFileSync(join(root, 'game', name), file);
    return { name, role, priority, bytes: file.length, head: 36, sha256: hash(file.subarray(0, 36)) };
  });
  const output = join(root, 'indices.json');
  writeFileSync(output, JSON.stringify(initial));
  return {
    root,
    generate(...args) {
      const cmd = [tool, '--base-indices', output, '--out-indices', output, ...args];
      return spawnSync(process.execPath, cmd, { cwd: root, encoding: 'utf8' });
    },
    rows() { return parsePins(readFileSync(output, 'utf8')); },
    mounts(edition) {
      const { manifest } = buildCatalog(join(root, 'game'), edition, this.rows());
      const heap = Buffer.alloc(512), installed = [];
      const module = {
        HEAPU8: heap, _malloc: () => 64n, _free: p => assert.equal(p, 64n),
        _swg_archive_count: () => installed.length, _swg_archive_seal: () => installed.length,
        _swg_archive_add(p, id) {
          assert.equal(typeof p, 'bigint');
          assert.equal(typeof id, 'bigint');
          installed.push(heap.toString('ascii', Number(p), heap.indexOf(0, Number(p))));
          return 1;
        },
      };
      const mounts = bindArchives(module, JSON.parse(manifest));
      assert.deepEqual(installed.sort(), mounts.map(row => row.name).sort());
      return mounts.map(row => [row.name, row.priority]);
    },
  };
}

const stock = [['stock.tre', 0]], source = [...stock, ['source.tre', 1]];

test('a list that is written again keeps every row through Memory64 registration', t => {
  const f = fixture(t), before = f.rows();
  assert.deepEqual([f.mounts('historical'), f.mounts('source')], [stock, source]);
  const result = f.generate('--hash-dir', 'game');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.rows().map(({ fileSha256, ...row }) => row), before);
  for (const row of f.rows()) assert.equal(row.fileSha256, hash(readFileSync(join(f.root, 'game', row.name))));
  assert.deepEqual([f.mounts('historical'), f.mounts('source')], [stock, source]);
});

test('OPT-115: primary write/rename error is not masked by secondary closeSync/unlinkSync failure in finally', t => {
  const f = fixture(t);
  const hookUrl = code => 'data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64');

  const renameHook = hookUrl(`
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    fs.renameSync = () => { throw Object.assign(new Error('PRIMARY_RENAME_EIO'), { code: 'EIO' }); };
    fs.unlinkSync = () => { throw Object.assign(new Error('SECONDARY_UNLINK_EACCES'), { code: 'EACCES' }); };
    syncBuiltinESMExports();
  `);
  const r1 = spawnSync(process.execPath, [
    '--import', renameHook, tool, '--base-indices', join(f.root, 'indices.json'), '--out-indices', join(f.root, 'out1.json'),
  ], { encoding: 'utf8' });
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /PRIMARY_RENAME_EIO/);
  assert.doesNotMatch(r1.stderr, /SECONDARY_UNLINK_EACCES/);

  const writeHook = hookUrl(`
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const origClose = fs.closeSync;
    let armed = false;
    fs.writeFileSync = () => { armed = true; throw Object.assign(new Error('PRIMARY_WRITE_ENOSPC'), { code: 'ENOSPC' }); };
    fs.closeSync = fd => {
      if (armed) { try { origClose(fd); } catch {} throw Object.assign(new Error('SECONDARY_CLOSE_EIO'), { code: 'EIO' }); }
      return origClose(fd);
    };
    fs.unlinkSync = () => { throw Object.assign(new Error('SECONDARY_UNLINK_EACCES'), { code: 'EACCES' }); };
    syncBuiltinESMExports();
  `);
  const r2 = spawnSync(process.execPath, [
    '--import', writeHook, tool, '--base-indices', join(f.root, 'indices.json'), '--out-indices', join(f.root, 'out2.json'),
  ], { encoding: 'utf8' });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /PRIMARY_WRITE_ENOSPC/);
  assert.doesNotMatch(r2.stderr, /SECONDARY_CLOSE_EIO|SECONDARY_UNLINK_EACCES/);
});

test('a list that cannot be written again stays as it was', t => {
  const f = fixture(t), before = f.rows();
  writeFileSync(join(f.root, 'game', 'source.tre'), tree('other'));
  const changed = f.generate('--hash-dir', 'game');
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /differs from existing pin: source\.tre|Invalid archive for whole-file pin: source\.tre/);
  assert.deepEqual(f.rows(), before);
  assert.notEqual(f.generate('--stock-dir', 'game').status, 0);
  assert.deepEqual(f.rows(), before);
});
