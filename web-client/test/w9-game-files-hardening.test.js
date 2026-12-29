import assert from 'node:assert/strict';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { Assets } from '../lib/assets.js';
import { destination } from '../lib/destination.js';
import { GameFiles, installationFolder, listFolders } from '../lib/game-files.js';
import { historicalFiles } from '../lib/native-historical.js';

const cat = (...parts) => Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p) : p)));
const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

function chunk(tag, ...parts) {
  const data = cat(...parts);
  return cat(tag, word(data.length).reverse(), data);
}
const form = (name, ...parts) => chunk('FORM', name, ...parts);

function makeDds(pixel = 42, size = 136) {
  const dds = Buffer.alloc(size);
  dds.write('DDS ');
  dds.writeUInt32LE(124, 4);
  dds.writeUInt32LE(4, 12);
  dds.writeUInt32LE(4, 16);
  dds.writeUInt32LE(32, 76);
  dds.write('DXT1', 84);
  dds[128] = pixel;
  return dds;
}

function makeInstall(dir, pixel = 33) {
  mkdirSync(dir, { recursive: true });
  const triangle = cat(word(1), word(0), word(1), word(2));
  const files = {
    'misc/object_template_crc_string_table.iff': form('CSTB',
      chunk('CRCT', word(123)), chunk('STRT', word(0)), chunk('STNG', 'object/test.iff\0')),
    'appearance/mesh/demo.msh': form('MESH', form('SPS ', chunk('NAME', 'shader/test.sht\0'),
      form('VTXA', chunk('INFO', word(0), word(3)), chunk('DATA', Buffer.alloc(36))),
      chunk('INDX', word(3), Buffer.of(0, 0, 1, 0, 2, 0)))),
    'appearance/mesh/demo.mgn': form('SKMG', form('0004', chunk('POSN', Buffer.alloc(36)),
      form('PSDT', chunk('NAME', 'shader/test.sht\0'), chunk('PIDX', word(3), word(0), word(1), word(2)),
        chunk('TCSD', Buffer.alloc(24)), chunk('ITL ', triangle)))),
    'appearance/collision/demo.flr': form('FLOR', chunk('VERT', word(3), Buffer.alloc(36)), chunk('TRIS', triangle)),
    'texture/demo.dds': makeDds(pixel),
  };
  const records = [], payloads = [], names = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(files)) {
    const payload = deflateSync(bytes);
    records.push(cat(word(2), word(0), word(0), word(offset), word(bytes.length), word(payload.length)));
    payloads.push(payload);
    names.push(name + '\0');
    offset += payload.length;
  }
  const archive = 'data_00.tre\0';
  writeFileSync(join(dir, 'sku0_client.toc'), cat(' COT1000', word(0), word(names.length),
    Buffer.alloc(16), word(archive.length), archive, ...records, ...names));
  writeFileSync(join(dir, 'data_00.tre'), cat(...payloads));
  return dir;
}

function makeTemp(t, prefix = 'w9-gf-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('W9: Assets rejects a hardlinked TOC index and archive', t => {
  const root = makeTemp(t);
  const client = makeInstall(join(root, 'client'));
  const tocPath = join(client, 'sku0_client.toc');
  const trePath = join(client, 'data_00.tre');

  // Baseline valid install passes.
  const okAssets = new Assets(undefined, client, 'historical');
  assert.equal(okAssets.verifyInstallation().count, 5);
  assert.equal(okAssets.checkFiles(false), undefined);
  assert.equal(okAssets.checkFiles(true), undefined);

  // Hardlinked archive is rejected by checkFiles(false), checkFiles(true), and fromArchive/verifyInstallation.
  const treLink = join(root, 'demo-hardlink.tre');
  linkSync(trePath, treLink);
  assert.deepEqual(okAssets.checkFiles(false), { issue: 'archive', detail: 'data_00.tre' });
  assert.deepEqual(okAssets.checkFiles(true), { issue: 'archive', detail: 'data_00.tre' });
  assert.equal(okAssets.file('texture/demo.dds'), undefined);
  rmSync(treLink);
  assert.equal(okAssets.checkFiles(true), undefined);
  assert.ok(okAssets.file('texture/demo.dds'));

  // Hardlinked TOC is rejected by checkFiles and Assets constructor read().
  const tocLink = join(root, 'sku0-hardlink.toc');
  linkSync(tocPath, tocLink);
  assert.deepEqual(okAssets.checkFiles(false), { issue: 'index', detail: 'sku0_client.toc' });
  const badTocAssets = new Assets(undefined, client, 'historical');
  assert.equal(badTocAssets.archiveReady, false);
  assert.deepEqual(badTocAssets.verifyInstallation(), { issue: 'index', detail: 'sku0_client.toc' });
  rmSync(tocLink);
});

test('W9: GameFiles hardlink, duplicate JSON, mode 0o600, linked root, installationFolder, listFolders', async t => {
  const root = makeTemp(t);
  const settingsFile = join(root, 'game-folders.json');
  const client = makeInstall(join(root, 'client'));
  const linkClient = join(root, 'client-link');
  symlinkSync(client, linkClient);

  // installationFolder rejects '.' and '..' segments cleanly.
  assert.equal(installationFolder('C:\\Games\\.\\SWG'), undefined);
  assert.equal(installationFolder('C:\\Games\\..\\SWG'), undefined);
  assert.equal(installationFolder('  "C:/Games/SWG/."  '), undefined);
  assert.equal(installationFolder('  "C:/Games/SWG"  '), 'C:\\Games\\SWG');

  // listFolders follows a linked target and rejects quoted '..' paths; on non-win32 rejects drive paths.
  assert.equal((await listFolders(linkClient)).folder, client);
  assert.equal((await listFolders(`"${root}/../etc"`)).issue, 'folder');
  if (process.platform !== 'win32') {
    assert.equal((await listFolders('C:\\Games\\SWG')).issue, 'folder');
    assert.equal((await listFolders('  "C:\\Games\\SWG"  ')).issue, 'folder');
  }

  // Hardlinked settings file is rejected.
  writeFileSync(settingsFile, JSON.stringify({ client }));
  const settingsLink = join(root, 'settings-link.json');
  linkSync(settingsFile, settingsLink);
  const gameHard = new GameFiles({ file: settingsLink, client: '' });
  t.after(() => gameHard.close());
  assert.equal((await gameHard.status()).issue, 'settings');
  rmSync(settingsLink);

  // Duplicate JSON keys in settings file are rejected via parseUniqueJson.
  const dupFile = join(root, 'dup.json');
  writeFileSync(dupFile, `{"client":"${client.replaceAll('\\', '\\\\')}","client":"${client.replaceAll('\\', '\\\\')}"}`);
  const gameDup = new GameFiles({ file: dupFile, client: '' });
  t.after(() => gameDup.close());
  assert.equal((await gameDup.reload()).issue, 'settings');

  // A linked installation root is followed once; the real folder is kept.
  const saveFile = join(root, 'saved.json');
  const game = new GameFiles({ file: saveFile, client: '' });
  t.after(() => game.close());
  assert.equal((await game.choose(undefined, linkClient)).folder, client);

  // Valid choose saves settings file with mode 0o600 on POSIX.
  const ok = await game.choose(undefined, client);
  assert.equal(ok.ready, true);
  if (process.platform !== 'win32') {
    assert.equal(statSync(saveFile).mode & 0o777, 0o600);
  }
});

test('W9: GameFiles generation race does not clobber retry state when superseded', async t => {
  const root = makeTemp(t);
  const saveFile = join(root, 'game-folders.json');
  const clientA = makeInstall(join(root, 'clientA'), 11);
  const badB = join(root, 'missingB');

  const game = new GameFiles({ file: saveFile, client: '' });
  t.after(() => game.close());

  // Seed #state so subsequent choose() calls enter #open on the next microtask.
  assert.equal((await game.status()).issue, 'missing');

  // Start choose(clientA) so it enters #open and suspends awaiting candidate.prepare().
  const racingA = game.choose(undefined, clientA);
  await Promise.resolve();

  // Supersede with a failing choose(badB) that sets #retry = badB.
  const failB = await game.choose(undefined, badB);
  assert.equal(failB.ready, false);
  assert.equal(failB.issue, 'folder');

  // Wait for superseded racingA to finish; it must NOT clobber #retry from badB to clientA.
  await racingA;

  // Repair badB into a valid install and confirm recheck() retries badB, not clientA.
  makeInstall(badB, 22);
  const retried = await game.recheck();
  assert.equal(retried.ready, true);
  assert.equal(retried.folder, badB);
});

test('W9: historical displayFile rejects mixed files containing ^// lines', () => {
  const pins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];
  const hist = entries => historicalFiles(
    new Map(Object.entries(entries).map(([k, v]) => [k, Buffer.from(v, 'latin1')])),
    pins,
  ).get('historical.cfg').toString('latin1');

  const clean = '[ClientGraphics]\nscreenWidth=1920\nscreenHeight=1080\n';
  assert.equal(hist({ 'unlisted.cfg': clean }), hist({}));
  assert.match(hist({ 'custom.cfg': clean }), /screenWidth=1920\nscreenHeight=1080\n/);

  const mixedCases = [
    '// [NextGen]\n[ClientGraphics]\nscreenWidth=1920\n',
    '   // comment\n[ClientGraphics]\nscreenWidth=1920\n',
    '\u200b// [ThirdParty]\n[ClientGraphics]\nscreenWidth=1920\n',
    '\xef\xbb\xbf// note\n[ClientGraphics]\nscreenWidth=1920\n',
    '[ClientGraphics]\r// [NextGen]\rscreenWidth=1920\r',
    '[ClientGraphics]\r\n// hidden=1\r\nscreenWidth=1920\r\n',
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n// [NextGen]\n[ClientGraphics]\nscreenWidth=1920\n',
  ];
  for (const body of mixedCases) {
    assert.equal(
      hist({ 'unlisted.cfg': body }),
      '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n',
      `unlisted.cfg should reject: ${JSON.stringify(body)}`,
    );
    assert.equal(
      hist({ 'custom.cfg': body }),
      '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n',
      `custom.cfg should reject: ${JSON.stringify(body)}`,
    );
  }
});

test('W9: destination destructures host and port once (no double-read getter TOCTOU)', () => {
  let hostReads = 0;
  let portReads = 0;
  const selected = {
    get host() {
      hostReads++;
      return hostReads === 1 ? '127.0.0.1' : '198.51.100.9';
    },
    get port() {
      portReads++;
      return portReads === 1 ? 44453 : 9999;
    },
  };
  const out = destination({ host: '10.0.0.1', port: 44453 }, selected);
  assert.equal(hostReads, 1);
  assert.equal(portReads, 1);
  assert.deepEqual(out, { host: '127.0.0.1', port: 44453 });
});
