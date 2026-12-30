import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCatalog } from '../lib/native-app.js';
import { folderNames, playerArchives, playerSettings } from '../lib/player-archives.js';
import { smallGame } from './fixtures/small-game.mjs';

test('one stamped read measures each live TOC and TRE header, and rejects a change during admission', t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'live-admission-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = smallGame(join(root, 'game')), names = folderNames(folder);
  const own = playerArchives(folder, names, playerSettings(folder, names).files);
  const toc = join(folder, 'sku0_client.toc'), size = fs.statSync(toc).size;
  const reads = [], realRead = fs.readSync;
  let change = false;
  fs.readSync = (...args) => {
    const got = realRead(...args);
    reads.push(got);
    if (change && got === size) {
      fs.appendFileSync(toc, 'x');
      change = false;
    }
    return got;
  };
  syncBuiltinESMExports();
  try {
    const { files } = buildCatalog(folder, 'source', [], undefined, own);
    assert.deepEqual(files.map(row => row.name), ['sku0_client.toc', 'data_00.tre']);
    assert.deepEqual(reads, [size, 36]);
    change = true;
    assert.throws(() => buildCatalog(folder, 'source', [], undefined, own), { archive: 'sku0_client.toc' });
    assert.equal(change, false, 'the TOC changed between the two stamp checks');
  } finally {
    fs.readSync = realRead;
    syncBuiltinESMExports();
  }
});
