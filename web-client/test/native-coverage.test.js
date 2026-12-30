import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { nativeCoverage } from '../lib/native-coverage.js';

const hash = b => createHash('sha256').update(b).digest('hex');
const key = 'texture/surface.dds';
const loose = 'texture/gear.dds';

async function fixture(t, edition = 'source') {
  const folder = mkdtempSync(join(tmpdir(), 'archive-check-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'SwgClient.mjs'), '');
  const rows = [];
  function pin(name, role, priority, data, head, index) {
    writeFileSync(join(folder, name), data);
    rows.push({ name, role, priority, bytes: data.length, head,
      sha256: hash(data.subarray(0, head)), ...(index && { indexHash: hash(index) }) });
  }
  const archive = 'data_00.tre';
  const names = Buffer.from(key + '\0');
  const toc = Buffer.alloc(36 + archive.length + 1 + 24 + names.length);
  const at = 36 + archive.length + 1;
  toc.write(' COT1000');
  toc.writeUInt32LE(1, 12);
  toc.writeUInt32LE(at - 36, 32);
  toc.write(archive, 36);
  toc.writeUInt32LE(36, at + 12);
  toc.writeUInt32LE(40, at + 16);
  names.copy(toc, at + 24);
  pin('sku0_client.toc', 'stock', 0, toc, toc.length);
  pin(archive, 'stock', null, Buffer.concat([Buffer.from('EERT5000'), Buffer.alloc(68)]), 36);
  const tre = Buffer.alloc(76 + 24 + names.length);
  tre.write('EERT5000');
  [1, 76, 0, 24, 0, names.length, names.length].forEach((n, i) => tre.writeUInt32LE(n, 8 + i * 4));
  tre.writeUInt32LE(40, 80);
  tre.writeUInt32LE(36, 84);
  names.copy(tre, 100);
  for (const [name, role, p] of [['middle.tre', 'source', 8], ['top.tre', 'source', 60]])
    pin(name, role, p, tre, 36, tre.subarray(76));
  mkdirSync(join(folder, 'texture'));
  writeFileSync(join(folder, loose), Buffer.alloc(64));
  writeFileSync(join(folder, 'defaultLights.iff'), Buffer.alloc(24));
  writeFileSync(join(folder, 'client.cfg'), '[SharedFile]\nmaxSearchPriority=60\nsearchTOC_00_0=sku0_client.toc\nsearchTree_00_8=middle.tre\nsearchTree_00_60=top.tre\n');
  const pins = JSON.stringify(rows);
  const game = { status: () => ({ folder, ready: true }) };
  const coverage = nativeCoverage([key, loose, 'shader/unknown.sht']);
  const app = gateway(undefined, game, { native: { appDir: folder, pins, coverage, followGame: edition === 'source' } });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => { app.closeAllConnections(); app.close(); });
  const get = (path, range) => fetch('http://127.0.0.1:' + app.address().port + '/native/' + path,
    { headers: { 'X-SWG-Archive': 'range-v1', ...(range && { Range: 'bytes=' + range }) } });
  const response = await get('archive/manifest');
  assert.equal(response.status, 200);
  const manifest = await response.json();
  if (edition === 'source') {
    assert.deepEqual(manifest.files.map(f => f.name), ['sku0_client.toc', archive, 'middle.tre', 'top.tre']);
    assert.deepEqual(manifest.playerFiles.map(f => [f.name, f.bytes]), [['defaultLights.iff', 24], [loose, 64]]);
  }
  const files = [...manifest.files, ...(manifest.playerFiles ?? [])];
  async function read(slot, range) {
    const response = await get('archive/' + files[slot].id, range);
    await response.arrayBuffer();
    return response.status;
  }
  return { get, read, folder, files, report: coverage.report };
}

test('coverage counts successful transfers without affecting status or UDP stats', async t => {
  const { get, read, report } = await fixture(t);
  const stats = await (await get('udp-stats.json')).json();
  const status = await (await get('status.json')).json();
  assert.match(report(), /Target 1 unobserved/);
  assert.equal(await read(3, '0-9999'), 416);
  assert.equal(await read(3, '76-99'), 206); // directory only
  assert.match(report(), /Target 1 unobserved/);
  assert.equal(await read(3, '56-75'), 206);
  assert.equal(await read(3, '56-75'), 206); // duplicate
  assert.match(report(), /Target 1 ambiguous .*source#3=partial/);
  assert.equal(await read(3, '36-55'), 206);
  assert.equal(await read(4, '0-23'), 206);
  assert.match(report(), /Target 2 unobserved loose=none/);
  assert.equal(await read(5, '0-63'), 206);
  assert.equal(report(), [
    'Native coverage source, completed ranges 6',
    'Target 1 source stock#1=none source#2=none source#3=bounded',
    'Target 2 loose loose=bounded',
    'Target 3 unindexed',
  ].join('\n'));
  assert.deepEqual(await (await get('udp-stats.json')).json(), stats);
  assert.deepEqual(await (await get('status.json')).json(), status);
  assert.equal((await get('coverage.json')).status, 404);
  assert.equal((await get('archive/manifest')).status, 200);
  assert.match(report(), /multiple manifests/);
});

test('a lower transfer is named, and read-ahead and competing sources remain ambiguous', async t => {
  const { read, report } = await fixture(t);
  await read(1, '36-75');
  assert.match(report(), /Target 1 stock stock#1=bounded source#2=none source#3=none/);
  await read(3, '35-75');
  assert.match(report(), /Target 1 ambiguous .*source#3=overlap/);
  await read(3, '36-75');
  assert.match(report(), /Target 1 ambiguous .*source#3=bounded/);
  const other = await fixture(t);
  await other.read(3, '35-75');
  assert.match(other.report(), /Target 1 ambiguous .*source#3=overlap/);
});

test('Historical counts the original archives only, modified inputs invalidate the report', async t => {
  const { folder, read, files, report } = await fixture(t, 'historical');
  assert.equal(files.length, 2);
  await read(1, '36-75');
  assert.match(report(), /Target 1 stock stock#1=bounded\nTarget 2 unindexed/);
  writeFileSync(join(folder, 'sku0_client.toc'), 'changed');
  assert.match(report(), /Coverage unavailable/);
});

test('local watch lists reject malformed keys and only report on explicit shutdown', t => {
  for (const keys of [[], null, [key, key], ['../surface.dds'], ['/texture/surface.dds']])
    assert.throws(() => nativeCoverage(keys));
  const folder = mkdtempSync(join(tmpdir(), 'coverage-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'watch.json'), JSON.stringify([key]));
  const url = new URL('../lib/native-coverage.js', import.meta.url);
  const script = "import { coverageCLI } from " + JSON.stringify(url.href) +
    "; coverageCLI('watch.json'); process.emit('SIGINT');";
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: folder, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr.trim(), 'Coverage unavailable: no manifest');
  assert.equal(result.stdout, '');
});
