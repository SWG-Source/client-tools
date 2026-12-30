import test from 'node:test';
import assert from 'node:assert/strict';
import { historicalFiles } from '../lib/native-historical.js';
import { checkLaunch } from '../public/native/boot.mjs';

const pins = [
  { role: 'stock', name: 'sku2_client.toc', priority: 5 },
  { role: 'stock', name: 'sku0_client.toc', priority: 0 },
  { role: 'stock', name: 'payload.tre', priority: null },
  { role: 'source', name: 'extra.tre', priority: 1 },
  { role: 'source', name: 'detail.tre', priority: 9 },
];

function files(entries) {
  return historicalFiles(new Map(Object.entries(entries).map(([k,v]) => [k, Buffer.from(v)])), pins);
}

test('the catalog supplies SKU numbers separately from native search priorities', () => {
  const result = files({ 'historical.cfg': '[SharedFile]\nsearchPath_00_0=unknown' });
  assert.deepEqual([...result.keys()], ['historical.cfg']);
  assert.equal(String(result.get('historical.cfg')),
    '[SharedFile]\nmaxSearchPriority=5\nsearchTOC_02_5=sku2_client.toc\nsearchTOC_00_0=sku0_client.toc\n');
});

test('Historical keeps stock preferences and emits an existing mount only once', () => {
  const options = '[ClientGraphics]\r\nscreenWidth=1920\r\nwindowed=1\r\n';
  const client = '.include "live.cfg"\n.include "options.cfg"\n';
  const mounts = '[SharedFile]\nsearchTOC_02_5=sku2_client.toc\n';
  const result = files({
    'client.cfg': client, 'options.cfg': options, 'live.cfg': mounts, 'custom.cfg': mounts,
  });
  assert.equal(String(result.get('client.cfg')), client);
  assert.equal(String(result.get('options.cfg')), options);
  const body = [...result.values()].join('\n');
  assert.equal(body.match(/sku2_client\.toc/g).length, 1);
  assert.equal(body.match(/searchTOC/g).length, 2);
});

test('Historical ignores alternate mounts, chained commands, mixed renderer overrides and local filenames', () => {
  const result = files({
    'client.cfg': '.include "live.cfg"\n.include "other.cfg"\n',
    'live.cfg': '[SharedFile]\nsearchTOC_07_7=sku2_client.toc\nsearchTree_00_0=payload.tre\nsearchPath_00_0=other\n',
    'custom.cfg': '[SharedFile]\nsearchTree_00_9=detail.tre\n[ClientGraphics]\nscreenWidth=3000\n',
    'options.cfg': '[ClientGraphics]\nscreenHeight=900&testFlag=1\n[NextGen/Materials]\noverride=1\n',
    'unlisted.cfg': '[ClientGraphics]\nscreenWidth=3840\n[NextGen]\nshader=other\n',
    'ignored.cfg': '[Display]\nshader=other',
  });
  assert.ok(!result.has('custom.cfg') && !result.has('ignored.cfg') && !result.has('unlisted.cfg'));
  const body = [...result.values()].join('\n');
  assert.doesNotMatch(body, /testFlag|\.tre|searchPath|_07_7|nextgen|other|override|screenWidth|screenHeight/i);
  assert.match(body, /searchTOC_02_5=sku2_client.toc/);
});

test('mixed login files cannot add a second search order or enable EXTRA water', () => {
  const login = '[ClientGame]\nloginServerAddress0=127.0.0.1\nlabel="A&B"\n';
  const endpoint = '[LoginServer]\nport=44453\n';
  const inputs = {
    'client.cfg': '.include "login.cfg"\n',
    'login.cfg': login + '[SharedFile]\nsearchTree_00_2=detail.tre\nsearchTOC_00_0=sku2_client.toc\n' +
      'searchAbsolute=22\nsearchCache=23\n[NextGen/PostProcessing] // water\nwaterMirror=1\n' +
      'waterMirrorSeparateVisibility=1\n' + endpoint,
    'user.cfg': '[NextGen/AudioAnimation] custom suffix\naudioBackend=override\n',
  };
  const result = files(inputs);
  assert.equal(String(result.get('login.cfg')), login + '[SharedFile]\n' + endpoint);
  assert.equal(String(result.get('user.cfg')), '');
  const body = [...result.values()].join('\n');
  assert.equal(body.match(/searchTOC/g).length, 2);
  assert.doesNotMatch(body, /detail\.tre|searchAbsolute|searchCache|waterMirror|audioBackend/i);
  assert.ok(inputs['login.cfg'].includes('waterMirror=1'));
});

test('unmodified login bytes survive including quoted punctuation and CRLF', () => {
  const login = Buffer.from('[ClientGame]\r\nlabel="one&two#three;four"\r\n');
  assert.equal(historicalFiles(new Map([['login.cfg', login]]), pins).get('login.cfg'), login);
  const body = files({ 'login.cfg': '[SharedFile]\nlabel="one&two"&searchCache=1\n' });
  assert.doesNotMatch(String(body.get('login.cfg')), /searchCache/);
});

test('only an entire validated display section supplies a single screen and UI override', () => {
  const display = '[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\nwindowed=0\n[ClientUserInterface]\nuiScalingFactor=2.0\n';
  const original = '[ClientGraphics]\nscreenWidth=1600\nscreenHeight=900\nwindowed=1\nuseHardwareMouseCursor=0\n';
  const valid = files({ 'options.cfg': original, 'custom.cfg': display });
  assert.ok(String(valid.get('historical.cfg')).endsWith(display));
  assert.equal(String(valid.get('options.cfg')), '[ClientGraphics]\nuseHardwareMouseCursor=0\n');
  for (const bad of ['uiScalingFactor=1', 'unknown=1', '.include "more.cfg"', '[ClientGraphics]\nwindowed=1&testFlag=1']) {
    const result = files({ 'options.cfg': original, 'custom.cfg': display + bad });
    assert.equal(String(result.get('options.cfg')), original);
    assert.doesNotMatch(String(result.get('historical.cfg')), /screenWidth|uiScalingFactor/);
  }
});

test('the generated launch file is exclusive to Historical and must match the argument vector', () => {
  const c = { ready: true, bootId: 'a'.repeat(32), edition: 'historical',
    profileNamespace: 'swg-v1-historical-123456789abc', cfgs: ['historical.cfg'], args: ['--', '@historical.cfg'] };
  checkLaunch(c);
  assert.throws(() => checkLaunch({ ...c, args: ['--'] }), /selection/);
  assert.throws(() => checkLaunch({ ...c, cfgs: [] }), /selection/);
  assert.throws(() => checkLaunch({ ...c, profileNamespace: 'swg-v1-source-123456789abc', edition: 'source' }), /selection/);
});

test('legacy mounts require an explicit SKU and the pinned type and priority', () => {
  const pins = [{ role: 'stock', name: 'other.tre', priority: 7 }];
  const parse = row => historicalFiles(new Map([['live.cfg', Buffer.from('[SharedFile]\n' + row)]]), pins);
  const row = 'searchTree_02_7=other.tre';
  assert.equal(String(parse(row).get('historical.cfg')), '[SharedFile]\nmaxSearchPriority=7\n' + row + '\n');
  for (const bad of ['searchTree_02_0=other.tre', 'searchTOC_02_7=other.tre', 'searchTree_32_7=other.tre',
    row + '\nsearchTree_03_7=other.tre']) assert.throws(() => parse(bad), /stock/);
});

test('stock includes strip trailing comments per RT8 and keep audio preferences separate from local host settings', () => {
  const client = '.include "login.cfg"  # local settings\n.include "options.cfg" ; display\n';
  const result = files({
    'client.cfg': client,
    'options.cfg': '[ClientAudio]\nproviderHost=other\nproviderDll=other\nsoundProvider=system\n',
  });
  assert.equal(String(result.get('client.cfg')), '.include "login.cfg"\n.include "options.cfg"\n');
  assert.equal(String(result.get('options.cfg')), '[ClientAudio]\nsoundProvider=system\n');
});
