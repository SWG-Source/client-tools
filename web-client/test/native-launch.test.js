import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLaunch, sameLaunch } from '../public/native/boot.mjs';

function launch(edition = 'historical') {
  const source = edition === 'source';
  return { ready: true, bootId: '1'.repeat(32), edition, profileNamespace: `swg-v1-${edition}-123456789abc`,
    cfgs: source ? ['client.cfg', 'custom.cfg', 'options.cfg'] : ['client.cfg'],
    args: ['--'],
    entry: 'client.mjs', present: 'canvas', archives: true };
}

test('native startup checks edition, namespace, filenames and argument vector before mounting', () => {
  const base = launch();
  checkLaunch(base);
  checkLaunch(launch('source'));
  for (const override of [
    { ready: false }, { bootId: '' }, { edition: null }, { edition: 'unknown' }, { profileNamespace: null },
    { profileNamespace: launch('source').profileNamespace }, { profileNamespace: 'swg-v1-historical-../saved' },
    { cfgs: ['client.cfg', 'client.cfg'] }, { cfgs: ['other.cfg'] }, { cfgs: ['../user.cfg'] },
    { cfgs: ['CLIENT.CFG'] }, { args: ['--', '@other.cfg'] },
  ]) assert.throws(() => checkLaunch({ ...base, ...override }), /selection/);
});

test('a changed launch must be retried even when the edition string is unchanged', () => {
  const base = launch();
  assert.ok(sameLaunch(base, structuredClone(base)));
  for (const value of [null, launch('source'), ...[
    { ready: false }, { profileNamespace: 'swg-v1-historical-aaaaaaaaaaaa' },
    { bootId: '2'.repeat(32) }, { args: [] }, { cfgs: [] }, { archives: false }, { entry: 'other.mjs' }, { present: 'draw' },
  ].map(change => ({ ...base, ...change }))]) assert.equal(sameLaunch(base, value), false);
});

test('source accepts custom settings and includes while historical uses its own startup list', () => {
  const standard = ['client.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'options.cfg', 'user.cfg'];
  const source = { ...launch('source'), cfgs: [...standard, 'custom.cfg', 'myserver.cfg', 'display.v2.inc', 'a'.repeat(61) + '.cfg'] };
  const historical = { ...launch(), cfgs: [...standard, 'historical.cfg'], args: ['--', '@historical.cfg'] };
  checkLaunch(source);
  checkLaunch(historical);
  for (const name of ['display_fit.cfg', 'start_page_sign_in.cfg', 'sub/a.cfg', 'my..file.inc', 'unsafe.exe',
    'caps.CFG', 'a'.repeat(62) + '.inc', '.cfg']) {
    assert.throws(() => checkLaunch({ ...source, cfgs: [name] }), /selection/, name);
  }
  for (const name of ['myserver.cfg', 'display.v2.inc']) {
    assert.throws(() => checkLaunch({ ...historical, cfgs: [...historical.cfgs, name] }), /selection/, name);
  }
  assert.throws(() => checkLaunch({ ...source, args: ['--', '@custom.cfg'] }), /selection/);
  assert.throws(() => checkLaunch({ ...historical, args: ['--'] }), /selection/);
  assert.throws(() => checkLaunch({ ...historical, cfgs: standard }), /selection/);
  assert.throws(() => checkLaunch({ ...source, cfgs: historical.cfgs, args: historical.args }), /selection/);
  assert.throws(() => checkLaunch({ ...historical, cfgs: source.cfgs, args: source.args }), /selection/);
});
