import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { gateway } from '../server.js';
import { LoginError } from '../lib/login.js';
import { previewScene, Scene } from '../lib/scene.js';
import { VisualAssets } from '../lib/visual-assets.js';
import { previewDialogues } from '../public/preview-dialogues.js';
import { visualLoader, priority } from '../public/visual-loader.js';

test('F5-726: gateway maps unknown preview scenes and malformed room triangles to 400 noScene', async t => {
  const badRooms = [
    undefined,
    { index: 1, name: 'broken', links: [], triangles: undefined },
  ];
  const game = {
    requireAssets: async () => ({
      edition: 'historical',
      archiveReady: true,
      building: () => badRooms,
      object: () => null,
      character: () => null,
    }),
    status: async () => ({ ready: true, edition: 'historical' }),
    assets: { resource: async () => undefined },
  };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body = {}) => fetch(`${origin}/api/${route}`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Visual-Edition': 'historical' },
    body: JSON.stringify(body),
  });

  for (const scene of ['survey', 'fixtures', 'rori', 'riverbank']) {
    const res = await post('preview', { scene });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'noScene' });
  }

  // Missing/non-array triangles must return 400 noScene, not 500 internal.
  const badRoomRes = await post('preview', { room: 1 });
  assert.equal(badRoomRes.status, 400);
  assert.deepEqual(await badRoomRes.json(), { error: 'noScene' });
});

test('F5-726: VisualAssets.prepare handles corrupt/empty model payloads cleanly and preserves decompression-bomb rejection', async () => {
  function fakeAssets(bytes) {
    const fake = new VisualAssets(undefined, '', 'historical');
    fake.verifyInstallation = () => ({ model: 'a'.repeat(24), count: 1, archives: 1 });
    fake.resource = async () => ({ bytes });
    return fake;
  }

  for (const badBytes of [
    Buffer.from('not-gzip'),
    gzipSync(Buffer.from('{bad-json')),
    gzipSync(Buffer.from('[]')),
    undefined,
  ]) {
    const report = await fakeAssets(badBytes).prepare();
    assert.deepEqual(report, { issue: 'reader' });
  }

  const bomb = fakeAssets(gzipSync(Buffer.alloc(17 * 1024 * 1024, 0x41)));
  await assert.rejects(() => bomb.prepare(), { code: 'ERR_BUFFER_TOO_LARGE' });

  const valid = fakeAssets(gzipSync(Buffer.from('[1]')));
  const ok = await valid.prepare();
  assert.deepEqual(ok, { count: 1, archives: 1 });
  await valid.close();
});

test('F5-726: previewScene and Scene.target guard missing triangles, unset pose, and non-array links/matrices', () => {
  const mkAssets = (rooms, edition = 'extra') => ({
    edition,
    archiveReady: true,
    building: () => rooms,
    object: () => null,
    character: () => null,
    sourceFor: () => '',
  });

  // Missing or non-array triangles throws LoginError('noScene'), not TypeError.
  for (const badTris of [undefined, null, 'not-an-array']) {
    const rooms = [undefined, { index: 1, name: 'cell1', links: [], triangles: badTris }];
    assert.throws(
      () => previewScene(mkAssets(rooms), 1),
      err => err instanceof LoginError && err.code === 'noScene',
    );
  }

  // passageEnds handles missing links and non-array door matrix cleanly.
  const tri = [0, 0, 0, 1, 0, 0, 0, 0, 1];
  const rooms = Array.from({ length: 41 }, () => undefined);
  rooms[34] = {
    index: 34,
    name: 'r34',
    links: [],
    triangles: [tri],
    doors: [{ id: 36, other: 35, model: 'm-door', matrix: 'bad-matrix' }],
  };
  rooms[35] = {
    index: 35,
    name: 'r35',
    links: [],
    triangles: [tri],
    doors: [{ id: 36, other: 34, model: 'm-door', matrix: [1, 0, 0, 1] }],
  };
  rooms[36] = {
    index: 36,
    name: 'r36',
    links: undefined,
    triangles: [tri],
    passages: [{ index: 34, model: 'm34' }],
  };
  rooms[37] = {
    index: 37,
    name: 'r37',
    links: undefined,
    triangles: [tri],
    passages: [{ index: 39, center: [0, 0, 0], extent: [1, 1, 1] }],
  };
  rooms[38] = {
    index: 38,
    name: 'r38',
    links: [],
    triangles: [tri],
    passages: [{ index: 40, entry: { center: [0, 0, 0], extent: [1, 1, 1] } }],
  };
  assert.equal(previewScene(mkAssets(rooms), 36).type, 'view');
  assert.equal(previewScene(mkAssets(rooms), 37).type, 'view');

  // Scene.target before start() returns undefined without throwing.
  const sceneAssets = {
    template: () => undefined,
    building: () => [undefined, { index: 1, name: 'noLinks', links: undefined, triangles: [tri] }],
    object: () => 'obj',
    character: () => 'chr',
  };
  const scene = new Scene(sceneAssets, { id: '1', name: 'Pilot' }, () => {}, { stamp: 0, send() {} }, { scene: 'test', position: [0, 0, 0], yaw: 0 }, () => 1);
  assert.equal(scene.target('2', 1), undefined);
  scene.receive({ type: 'object', id: 'cell1', template: 'object/cell/shared_cell.iff', parent: 'b1', index: 1 });
  scene.receive({ type: 'object', id: 'b1', template: 'object/building/test.iff', parent: '0', position: [0, 0, 0] });
  scene.receive({ type: 'object', id: '1', template: 'object/creature/player/shared_human_male.iff', parent: 'cell1', position: [0, 0, 0] });
  scene.receive({ type: 'object', id: '2', template: 'object/tangible/terminal/shared_terminal_bank.iff', parent: 'cell1', position: [1, 0, 0], ready: true });
  scene.start();
  assert.equal(scene.target('2', 999), undefined);
});

test('F5-726: previewDialogues clears stale draft/step on cancel and keeps pass isolated to preview session', () => {
  const events = [];
  const act = previewDialogues(ev => events.push(ev));

  act({ kind: 'use' }, 'Terminal');
  let panel = events.at(-1);
  act({ kind: 'pageEvent', token: panel.token, event: 0, row: 0 });
  panel = events.at(-1);
  act({ kind: 'pageEvent', token: panel.token, event: 0, value: 'DraftOne' });
  panel = events.at(-1);
  assert.equal(panel.layout, 'message');
  assert.match(panel.prompt, /DraftOne/);

  // Cancel confirmation; draft must not persist into a fresh session.
  act({ kind: 'pageEvent', token: panel.token, event: 1 });
  assert.equal(events.at(-1).type, 'windowClose');

  // Reopen conversation: no pass issued.
  act({ kind: 'converse', id: 'watch', life: 1 }, 'Guard');
  panel = events.at(-1);
  assert.doesNotMatch(panel.prompt, /DraftOne/);
  act({ kind: 'stopConversation', token: panel.token });
  assert.equal(events.at(-1).type, 'windowClose');

  // Separate instance starts completely clean.
  const second = [];
  const act2 = previewDialogues(ev => second.push(ev));
  act2({ kind: 'converse', id: 'patrol', life: 2 }, 'Patrol');
  assert.doesNotMatch(second.at(-1).prompt, /DraftOne/);
});

test('F5-726: visualLoader abort rejects queued jobs cleanly and prevents late dispatch', async () => {
  const controller = new AbortController();
  let calls = 0;
  const load = visualLoader(controller.signal, (_, { signal }) => new Promise((_, reject) => {
    calls++;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const tasks = [
    load('a'.repeat(24), 'model', priority.room),
    load('b'.repeat(24), 'model', priority.player),
    load('c'.repeat(24), 'model', priority.actor),
    load('d'.repeat(24), 'texture', priority.prop),
  ];
  const reason = new Error('preview closed');
  controller.abort(reason);
  tasks.push(load('e'.repeat(24), 'model', priority.room));
  const results = await Promise.allSettled(tasks);
  assert.equal(calls, 3);
  for (const r of results) {
    assert.equal(r.status, 'rejected');
    assert.equal(r.reason, reason);
  }
});
