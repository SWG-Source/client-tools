import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Assets } from '../lib/assets.js';

const toc = 'Sku0_Client.TOC', tre = 'data_00.TRE';
const texture = 'texture/stone.dds', environment = 'datatables/environment/test.iff';

// Two uncompressed records in one retail TRE. The table, disk and client use
// different spellings, as on an installation copied from Windows.
function table(member = 'Data_00.tre') {
  const header = Buffer.alloc(36), records = Buffer.alloc(48);
  const archive = Buffer.from(member + '\0'), names = Buffer.from(texture + '\0' + environment + '\0');
  header.write(' COT1000');
  [2, records.length, names.length, names.length, 1, archive.length]
    .forEach((word, i) => header.writeUInt32LE(word, 12 + 4 * i));
  records.writeUInt32LE(4, 16);
  records.writeUInt32LE(texture.length + 1, 24 + 4);
  records.writeUInt32LE(4, 24 + 12);
  records.writeUInt32LE(4, 24 + 16);
  return Buffer.concat([header, archive, records, names]);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'classic-case-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const client = join(root, 'client');
  mkdirSync(client);
  writeFileSync(join(client, toc), table());
  writeFileSync(join(client, tre), 'art1env1');
  return { root, client, open: () => new Assets(undefined, client) };
}

test('Classic resolves retail TOCs and members case-insensitively and checks their disk names', t => {
  const { client, open } = fixture(t);
  const assets = open();
  assert.equal(assets.archiveReady, true);
  assert.deepEqual(assets.file(texture), Buffer.from('art1'));
  assert.deepEqual(assets.sourceInfo(texture), { archive: tre, length: 4 });
  assert.deepEqual(assets.environmentTable('test'), Buffer.from('env1'));
  assert.equal(assets.checkFiles(true), undefined);
  writeFileSync(join(client, tre), 'x');
  assert.equal(assets.file(texture), undefined);
  assert.deepEqual(assets.verifyInstallation(), { issue: 'archive', detail: tre });
  writeFileSync(join(client, toc), 'changed');
  assert.deepEqual(assets.checkFiles(), { issue: 'index', detail: toc });
});

test('Classic reads a custom server TRE only when registered in a TOC, including mixed-case names', t => {
  const { client, root, open } = fixture(t);
  const second = join(client, 'SKU1_CLIENT.toc');
  writeFileSync(join(root, 'PATCH_01.TRE'), 'out1out2');
  const server = 'Local Server-v2.4_Art.TRE';
  writeFileSync(join(client, server), 'art2env2');
  assert.deepEqual(open().file(texture), Buffer.from('art1'));
  for (const name of ['../PATCH_01.TRE', '..\\PATCH_01.TRE', 'sub/' + server, ' ' + server, 'con.tre']) {
    writeFileSync(second, table(name));
    assert.deepEqual(open().file(texture), Buffer.from('art1'));
  }
  writeFileSync(second, table(server.toLowerCase()));
  const assets = open();
  assert.deepEqual(assets.file(texture), Buffer.from('art2'));
  assert.deepEqual(assets.environmentTable('test'), Buffer.from('env2'));
  assert.deepEqual(assets.sourceInfo(texture), { archive: server, length: 4 });
  assert.equal(assets.checkFiles(true), undefined);
});

test('Classic refuses ambiguous custom server archive spellings', t => {
  const { client, open } = fixture(t);
  writeFileSync(join(client, toc), table('server_local.tre'));
  writeFileSync(join(client, 'Server_Local.TRE'), 'art2env2');
  const duplicate = join(client, 'server_local.tre');
  if (existsSync(duplicate)) return t.skip('case-insensitive filesystem');
  writeFileSync(duplicate, 'art3env3');
  const assets = open();
  assert.equal(assets.file(texture), undefined);
  assert.equal(assets.verifyInstallation().issue, 'index');
});

for (const file of [toc, tre]) {
  test('Classic rejects colliding retail spellings of ' + file, t => {
    const { client, open } = fixture(t);
    const duplicate = join(client, file === toc ? 'sku0_client.toc' : 'Data_00.tre');
    if (existsSync(duplicate)) return t.skip('case-insensitive filesystem');
    writeFileSync(duplicate, file === toc ? table() : 'mod1mod2');
    const assets = open();
    assert.equal(assets.file(texture), undefined);
    assert.equal(assets.verifyInstallation().issue, 'index');
  });

  test('Classic rejects mixed-case linked files for ' + file, t => {
    const { client, root, open } = fixture(t);
    const path = join(client, file), target = join(root, file);
    renameSync(path, target);
    for (const link of process.platform === 'win32' ? [linkSync] : [linkSync, symlinkSync]) {
      link(target, path);
      const assets = open();
      assert.equal(assets.file(texture), undefined);
      assert.equal(assets.verifyInstallation().issue, file === toc ? 'index' : 'archive');
      rmSync(path);
    }
  });
}
