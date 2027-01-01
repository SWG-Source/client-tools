import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { classicSearchPriority, folderNames, playerArchives, playerSettings } from '../lib/player-archives.js';

const tool = fileURLToPath(new URL('../tools/generate-native-pins.mjs', import.meta.url));
const base = '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n';

function installation(t, cfgs) {
  const dir = mkdtempSync(join(tmpdir(), 'classic-priority-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const member = Buffer.from('data_00.tre\0'), toc = Buffer.alloc(36), tre = Buffer.alloc(64);
  toc.write(' COT1000');
  toc.writeUInt32LE(1, 28);
  toc.writeUInt32LE(member.length, 32);
  tre.write('EERT5000');
  tre.writeUInt32LE(36, 12);
  tre.writeUInt32LE(24, 20);
  const files = { 'sku0_client.toc': Buffer.concat([toc, member]), 'data_00.tre': tre, 'patch_01.tre': tre,
    'patch_02.tre': tre, 'server_patch.tre': tre, ...cfgs };
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(dir, name), contents);
  const names = folderNames(dir), settings = playerSettings(dir, names).files;
  const mounted = rows => Object.fromEntries(rows.map(row => [row.name, row.priority]));
  const live = mounted(playerArchives(dir, names, settings).rows);
  const out = join(dir, 'indices.json');
  const run = spawnSync(process.execPath, [tool, '--stock-dir', dir, '--out-indices', out], { encoding: 'utf8' });
  return { live, run, pinned: () => mounted(JSON.parse(readFileSync(out, 'utf8'))) };
}

test('the game includes priority 20 by default and the stock tool flags higher mounts', t => {
  const { live, run } = installation(t, {
    'client.cfg': base + 'searchTree_00_20=server_patch.tre\nsearchTree_00_21=patch_02.tre\n',
  });
  assert.deepEqual(live, { 'sku0_client.toc': 0, 'data_00.tre': null, 'server_patch.tre': 20 });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /priority 21 is above maxSearchPriority 20/);
});

test('the last priority in inline include order wins and the parent section resumes', t => {
  const { live, run, pinned } = installation(t, {
    'client.cfg': base + 'maxSearchPriority=3\n.include "live.cfg"\nmaxSearchPriority=25\nsearchTree_00_25=patch_01.tre\n',
    'live.cfg': '[SharedFile]\nmaxSearchPriority=10\n.include "options.cfg"\n[ClientGraphics]\nmaxSearchPriority=2\n',
    'options.cfg': '[SharedFile]\nmaxSearchPriority=22\n',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(live, { 'sku0_client.toc': 0, 'data_00.tre': null, 'patch_01.tre': 25 });
  assert.deepEqual(pinned(), live);
});

test('nested and repeated includes can lower the limit to zero', t => {
  const { live, run } = installation(t, {
    'client.cfg': base + 'maxSearchPriority=50\nsearchTree_00_1=patch_01.tre\n.include "live.cfg"\n',
    'live.cfg': '[SharedFile]\n.include "login.cfg"\nmaxSearchPriority=8\n.include "login.cfg"\n',
    'login.cfg': '[SharedFile]\nmaxSearchPriority=1\nmaxSearchPriority=0\n',
  });
  assert.deepEqual(live, { 'sku0_client.toc': 0, 'data_00.tre': null });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /priority 1 is above maxSearchPriority 0/);
});

test('the engine accepts quoted hexadecimal priorities and multiple assignments', () => {
  const settings = new Map([['client.cfg', base + 'other="a & b" & maxSearchPriority="0x18" ; maxSearchPriority=3\n']]);
  assert.equal(classicSearchPriority(settings).maxSearchPriority, 24);
});

test('only explicitly included settings affect launches, and stock pins still ignore custom branches', t => {
  const { live, run, pinned } = installation(t, {
    'client.cfg': base + '.include "custom.cfg"\n.include "live.cfg"\n',
    'custom.cfg': '[SharedFile]\nmaxSearchPriority=32\nsearchTree_00_31=patch_01.tre\n.include "user.cfg"\n.include "live.cfg"\n',
    'user.cfg': '[SharedFile]\nsearchTree_00_8=patch_02.tre\n',
    'live.cfg': '[SharedFile]\nsearchTree_00_12=server_patch.tre\n',
    'not_included.cfg': '[SharedFile]\nmaxSearchPriority=1\n',
  });
  assert.equal(run.status, 0, run.stderr);
  const stock = { 'sku0_client.toc': 0, 'data_00.tre': null, 'server_patch.tre': 12 };
  assert.deepEqual(live, { ...stock, 'patch_01.tre': 31, 'patch_02.tre': 8 });
  assert.deepEqual(pinned(), stock);
});
