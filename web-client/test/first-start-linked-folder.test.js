// A linked game folder is followed once, to the real folder; the page names that one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { GameFiles, listFolders } from '../lib/game-files.js';

const source = readFileSync('public/client.js', 'utf8');
const start = source.indexOf('function fileIssue(');
const fileIssue = runInNewContext('const errors = {};' + source.slice(start, source.indexOf('\n}\n', start) + 3) + 'fileIssue');

test('a symlinked game folder leads to the real one', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'swg-linked-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'game'));
  symlinkSync(join(root, 'game'), join(root, 'link'), 'junction');
  const files = new GameFiles({ file: join(root, 'game-folders.json'), client: '' });
  t.after(() => files.close());
  for (const result of [await files.choose(undefined, join(root, 'link')), await listFolders(join(root, 'link'))]) {
    assert.equal(result.folder, realpathSync.native(join(root, 'game')));
    assert.notEqual(result.issue, 'folder');
  }
  assert.match(fileIssue({ issue: 'startup', detail: 'client.cfg' }), /has no client\.cfg/);
  assert.match(fileIssue({ issue: 'startup', detail: 'a.tre' }), /names? no game archive that is there\. Missing: a\.tre\./);
  const absent = await files.choose(undefined, join(root, 'absent'));
  assert.equal(absent.issue, 'folder');
  assert.match(fileIssue(absent), /^That folder could not be opened\. Check the path for typing mistakes, reconnect its drive/);
});

test('a path that is not whole gets advice that fits a typed Mac path', () => {
  assert.match(fileIssue({ issue: 'invalid' }), /not a full folder path.* \/ on Mac and Linux \(no ~ and no backslashes there\)\./);
});

test('a wrong choice leaves the working game folder in use, and a folder that may not be read is named as such', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'swg-second-folder-'))), game = join(root, 'game'), shut = join(root, 'shut');
  t.after(() => { chmodSync(shut, 0o700); rmSync(root, { recursive: true, force: true }); });
  mkdirSync(game); mkdirSync(shut); mkdirSync(join(root, 'empty'));
  writeFileSync(join(game, 'client.cfg'), '[SharedFile]\nsearchTree_00_1=a.tre\n');
  writeFileSync(join(game, 'a.tre'), Buffer.concat([Buffer.from('EERT5000'), Buffer.alloc(56)]));
  const files = new GameFiles({ file: join(root, 'game-folders.json'), client: '', native: true });
  t.after(() => files.close());
  assert.equal((await files.choose(undefined, game)).ready, true);
  const wrong = await files.choose(undefined, join(root, 'empty'));
  assert.equal(wrong.issue, 'startup');
  assert.equal(wrong.ready, true, 'the working folder stays in use');
  assert.equal(wrong.folder, game);
  assert.match(fileIssue(wrong), /Your current folder is still in use\.$/);
  assert.deepEqual(files.status().issue, undefined);
  if (process.platform !== 'win32' && process.getuid() !== 0) {
    chmodSync(shut, 0);
    assert.equal((await files.choose(undefined, shut)).issue, 'folder');
  }
  renameSync(game, join(root, 'gone'));
  const gone = await files.status(true);
  assert.equal(gone.ready, false, 'a folder that is gone is not kept');
  assert.equal(gone.issue, 'folder');
});
