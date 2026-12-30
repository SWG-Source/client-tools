import assert from 'node:assert/strict';
import test from 'node:test';

import { DataTable } from '../lib/datatable.js';
import { readSnapshot } from '../lib/snapshot.js';
import { mergePool, statusOf } from '../lib/status.js';
import { EntityIndex } from '../lib/entities.js';
import { World } from '../lib/world.js';
import { Scene, previewScene } from '../lib/scene.js';
import { pageValues } from '../lib/sui.js';
import { Dialogues } from '../lib/dialogues.js';
import { historicalFiles } from '../lib/native-historical.js';
import {
  authenticate,
  commandLine,
  compose,
  customization,
  menuRequest,
  movement,
  notifyMenu,
  pageResponse,
  parseWorld,
  select,
} from '../lib/world-messages.js';
import { opcode } from '../lib/login.js';
import {
  animation,
  characterModel,
  customizationNames,
  paletteColor,
  skeleton,
  skinParts,
} from '../lib/characters.js';
import { propFrame, skinFrame } from '../lib/tangent-frame.js';
import { displayProp } from '../lib/display-props.js';
import { originalActorBasis, originalActorInfo, originalEnvironmentNormals } from '../lib/original-actor.js';
import { bakedSubset } from '../lib/original-wall.js';

function detachedUint8(size = 64) {
  const buf = new ArrayBuffer(size);
  const view = new Uint8Array(buf);
  view.fill(0x5a);
  structuredClone(buf, { transfer: [buf] });
  assert.equal(view.byteLength, 0);
  return view;
}

function detachedBuffer(size = 64) {
  const ab = new ArrayBuffer(size);
  const buf = Buffer.from(ab);
  buf.fill(0x41);
  structuredClone(ab, { transfer: [ab] });
  assert.equal(buf.byteLength, 0);
  return buf;
}

const cat = (...parts) => Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p) : p)));
const u16le = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64le = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const chunk = (tag, ...parts) => {
  const payload = cat(...parts);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  return cat(tag, len, payload);
};
const form = (tag, ...parts) => chunk('FORM', tag, ...parts);

function makePacket(name, ...parts) {
  return cat(u16le(parts.length + 1), u32le(opcode(name)), ...parts);
}

// ---------------------------------------------------------------------------
// 1. lib/datatable.js & lib/snapshot.js detached Uint8Array
// ---------------------------------------------------------------------------
test('datatable and snapshot reject detached Uint8Array with domain errors', () => {
  const d = detachedUint8(128);
  assert.throws(() => new DataTable(d), { message: 'Not a datatable' });
  assert.throws(() => readSnapshot(d), { message: 'Not a world snapshot' });

  const db = detachedBuffer(128);
  assert.throws(() => new DataTable(db), { message: 'Not a datatable' });
  assert.throws(() => readSnapshot(db), { message: 'Not a world snapshot' });

  // Valid minimal datatable still parses
  const dt = form('DTII', form('0001',
    chunk('COLS', u32le(1), 'id\0'),
    chunk('TYPE', 'i\0'),
    chunk('ROWS', u32le(1), u32le(42)),
  ));
  const table = new DataTable(dt);
  assert.equal(table.value('id', 0), 42);
});

// ---------------------------------------------------------------------------
// 2. lib/status.js BigInt DoS guard and mergePool code 3 bound
// ---------------------------------------------------------------------------
test('status bounds state mask BigInt parsing and mergePool replacement length', () => {
  const hugeDigits = '9'.repeat(50_000);
  const t0 = performance.now();
  const s = statusOf({ states: hugeDigits, posture: 0, level: 5 });
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 200, `statusOf took ${elapsed.toFixed(1)} ms on 50k digit state string`);
  assert.deepEqual(s.active, []);
  assert.equal(s.posture, 'Upright');
  assert.equal(s.level, 5);

  // Valid 64-bit state mask still decodes active effects
  const sValid = statusOf({ states: String(1n << 12n | 1n << 23n) });
  assert.deepEqual(sValid.active, ['Stunned', 'Poisoned']);

  // mergePool rejects code===3 replacement arrays larger than 32 entries
  const current = { revision: 1, values: [1, 2, 3] };
  const oversized = mergePool(current, {
    revision: 2,
    count: 1,
    changes: [{ at: 0, code: 3, index: 0, values: new Array(33).fill(9) }],
  });
  assert.equal(oversized.revision, 2);
  assert.equal(oversized.values, undefined);

  // Valid code===3 replacement <= 32 still succeeds
  const valid = mergePool(current, {
    revision: 2,
    count: 1,
    changes: [{ at: 0, code: 3, index: 0, values: [10, 20] }],
  });
  assert.deepEqual(valid.values, [10, 20]);
});

// ---------------------------------------------------------------------------
// 3. lib/entities.js position/rotation validation without partial mutation
// ---------------------------------------------------------------------------
test('entities rejects non-finite or malformed position/rotation without partial state mutation', () => {
  const idx = new EntityIndex();
  assert.equal(idx.apply({ type: 'object', id: '10', present: true, position: [1, 2, 3], template: 'object/tangible/a.iff' }, 100), true);
  assert.equal(idx.size, 1);

  for (const badPos of [
    [NaN, 0, 0],
    [0, Infinity, 0],
    [0, 0, -Infinity],
    [1, 2],
    'not-an-array',
    { x: 1, y: 2, z: 3 },
  ]) {
    assert.equal(idx.apply({ type: 'transform', id: '10', sequence: 1, position: badPos }, 200), false);
    assert.deepEqual(idx.get('10').position, [1, 2, 3]);
    assert.equal(idx.get('10').sampleAt, 100);
  }

  for (const badRot of [[NaN, 0, 0, 1], [0, Infinity, 0, 1], [0, 0, 1], 'bad']) {
    assert.equal(idx.apply({ type: 'transform', id: '10', sequence: 2, position: [4, 5, 6], rotation: badRot }, 300), false);
    assert.deepEqual(idx.get('10').position, [1, 2, 3]);
  }

  // Malformed new object must not be inserted or bump size
  assert.equal(idx.apply({ type: 'object', id: '20', present: true, position: [NaN, 0, 0] }, 400), false);
  assert.equal(idx.get('20'), undefined);
  assert.equal(idx.size, 1);

  // Valid update still works
  assert.equal(idx.apply({ type: 'transform', id: '10', sequence: 3, position: [7, 8, 9], rotation: [0, 0, 0, 1] }, 500), true);
  assert.deepEqual(idx.get('10').position, [7, 8, 9]);
  assert.deepEqual(idx.get('10').rotation, [0, 0, 0, 1]);
});

// ---------------------------------------------------------------------------
// 4. lib/world-messages.js detached buffers & invalid numeric/string fields
// ---------------------------------------------------------------------------
test('world-messages throws LoginError instead of raw errors on detached buffers and bad ids/strings', () => {
  const d = detachedUint8(32);
  const db = detachedBuffer(32);
  assert.throws(() => authenticate(d), { code: 'protocol' });
  assert.throws(() => authenticate(db), { code: 'protocol' });
  assert.throws(() => parseWorld(d, { id: '1' }), { code: 'protocol' });
  assert.equal(customization(d), undefined);

  for (const badId of [NaN, Infinity, -Infinity, 1.5, 'not-an-id', '9'.repeat(25), '9999999999999999999', null, undefined, Symbol('id'), {}]) {
    assert.throws(() => select(badId), { code: 'invalidMessage' });
    assert.throws(() => notifyMenu(badId, 7), { code: 'invalidMessage' });
    assert.throws(() => menuRequest(badId, '1', 1), { code: 'invalidMessage' });
    assert.throws(() => commandLine(badId, 1, '/say hi'), { code: 'invalidMessage' });
  }

  assert.throws(() => movement('1', 1, 0, { position: [0, 0, 0], yaw: 0, parent: 'bad' }, 0), { code: 'invalidMessage' });
  assert.doesNotThrow(() => pageResponse(1, 0, ['ok']));
  assert.doesNotThrow(() => select('1234567890123456789'));
  assert.doesNotThrow(() => compose('1', 1, { kind: 'say', text: 'hello' }));
});

// ---------------------------------------------------------------------------
// 5. lib/world.js bounded #letters Set eviction
// ---------------------------------------------------------------------------
test('world bounds tracked letter IDs to prevent unbounded memory growth', () => {
  let handlers;
  class FakePeer {
    constructor(_target, h) { handlers = h; }
    send() {}
    close() {}
  }
  const events = [];
  const world = new World(
    { character: { id: '1', name: 'Tester' }, token: Buffer.from('tok') },
    ev => events.push(ev),
    () => {},
  );
  world.start({ host: '127.0.0.1', gamePort: 44453 }, FakePeer);
  handlers.open();

  // Transition to ready
  handlers.receive(makePacket('ClientPermissionsMessage', Buffer.of(1)));
  handlers.receive(makePacket('CmdStartScene', Buffer.of(0), u64le(1), u16le(8), Buffer.from('tatooine'), Buffer.alloc(16)));
  handlers.receive(makePacket('SceneEndBaselines', u64le(1)));
  handlers.receive(makePacket('CmdSceneReady'));
  world.tick(performance.now() + 2000);

  const mailPacket = mailId => makePacket(
    'ChatPersistentMessageToClient',
    u16le(3), Buffer.from('bob'),
    u16le(0),
    u16le(0),
    u32le(mailId),
    Buffer.of(1),
    u32le(0),
    u32le(0),
    u32le(0),
    Buffer.of(78), // 'N'
    u32le(0),
  );

  for (let i = 1; i <= 4100; i++) handlers.receive(mailPacket(i));

  // Oldest mail ID (1) must have been evicted; newest (4100) must still be readable
  assert.throws(() => world.action({ kind: 'read', id: 1 }), { code: 'letter' });
  assert.equal(typeof world.action({ kind: 'read', id: 4100 }).sequence, 'number');
  world.close();
});

// ---------------------------------------------------------------------------
// 6. lib/scene.js null building / non-array links / malformed distance coords
// ---------------------------------------------------------------------------
test('scene tolerates missing building arrays, non-array links, and malformed coords', () => {
  const assets = {
    template: () => 'object/building/general/shared_test.iff',
    building: () => undefined,
    object: () => undefined,
    file: () => undefined,
  };
  const objects = new EntityIndex();
  objects.apply({ type: 'object', id: 'b1', present: true, parent: '0', position: [0, 0, 0], template: 'object/building/general/shared_test.iff' });
  objects.apply({ type: 'object', id: 'c1', present: true, parent: 'b1', index: 1, template: 'object/cell/shared_cell.iff' });
  objects.apply({ type: 'object', id: 'a1', present: true, parent: 'c1', position: [0, 0, 0], template: 'object/creature/player/shared_human_male.iff' });

  const emitted = [];
  const scene = new Scene(assets, { id: 'a1', name: 'Hero' }, ev => emitted.push(ev), { stamp: 1, send() {} },
    { scene: 'tatooine', position: [0, 0, 0], yaw: 0 }, () => 1, objects);

  assert.doesNotThrow(() => scene.start());
  assert.equal(scene.locationRange(null), Infinity);
  assert.equal(scene.locationRange([1, 2]), Infinity);
  assert.equal(scene.locationRange([0, 0, 0]), 0);

  // previewScene with room whose links is missing/non-array must not throw
  const badAssets = {
    building: () => [null, { index: 1, name: 'room1', links: null, triangles: [[0, 0, 0, 1, 0, 0, 0, 0, 1]], props: [] }],
    object: () => undefined,
  };
  assert.doesNotThrow(() => previewScene(badAssets, 1));
});

// ---------------------------------------------------------------------------
// 7. lib/sui.js & lib/dialogues.js malformed state & choices cap
// ---------------------------------------------------------------------------
test('sui pageValues throws LoginError on malformed state and dialogues caps npcChoices at 255', () => {
  const baseView = { layout: 'list', rows: ['a'], buttons: [{ event: 0, disabled: false, role: 'ok' }], input: false, maximum: 256, disabled: false, selected: 0, value: '' };
  assert.throws(() => pageValues({ view: baseView, subscriptions: 'bad', props: new Map() }, { event: 0, row: 0 }), { code: 'invalidResponse' });
  assert.throws(() => pageValues({ view: baseView, subscriptions: [{ index: 0, type: 1, props: 'bad' }], props: new Map() }, { event: 0, row: 0 }), { code: 'invalidResponse' });
  assert.throws(() => pageValues({ view: baseView, subscriptions: [{ index: 0, type: 1, props: [] }], props: null }, { event: 0, row: 0 }), { code: 'invalidResponse' });

  const emitted = [];
  let textCalls = 0;
  const fakeScene = {
    strings: {
      text: s => { textCalls++; return String(s); },
      lookup: () => '',
    },
    contact: () => ({ id: 'npc1', life: 1, name: 'NPC', range: 2 }),
  };
  const dialogues = new Dialogues({ id: 'a1', name: 'Hero' }, fakeScene, { consume() {} }, ev => emitted.push(ev), () => {}, () => 1);
  dialogues.receive({ type: 'npcStart', id: 'npc1' }, 100);
  textCalls = 0;
  dialogues.receive({ type: 'npcChoices', choices: new Array(10_000).fill('hi') }, 101);
  assert.equal(textCalls, 255);
  assert.equal(emitted.at(-1).choices.length, 255);
});

// ---------------------------------------------------------------------------
// 8. Detached Uint8Array / Buffer guards across remaining lib/*.js helpers
// ---------------------------------------------------------------------------
test('remaining lib binary helpers safely handle detached Uint8Array and Buffer without throwing TypeError', () => {
  for (const d of [detachedUint8(64), detachedBuffer(64)]) {
    // characters.js
    assert.deepEqual(skeleton(d), []);
    assert.equal(animation(d, [{ name: 'root' }]), undefined);
    assert.equal(customizationNames(d).size, 0);
    assert.equal(paletteColor(d, 0), undefined);
    assert.deepEqual(skinParts(d, () => 'x'), []);
    assert.equal(characterModel(() => d, () => 'x', 'object/creature/player/shared_human_male.iff'), undefined);

    assert.equal(skinFrame({ NORM: d, DOT3: d }, { NIDX: d, DOT3: d, TXCI: d }, 1), undefined);
    assert.equal(propFrame(d, 1, false), undefined);

    // display-props.js
    assert.equal(displayProp(() => d, () => 'k', 'shader/ksk_metl_decal_asb14.sht', d, 1, 0xd205), undefined);

    assert.equal(originalActorInfo(d, () => d, () => 'k'), undefined);
    assert.equal(originalEnvironmentNormals({ NORM: d }, { NIDX: d }, 1), undefined);
    assert.equal(originalActorBasis({ NORM: d, DOT3: d }, { NIDX: d, DOT3: d, TXCI: d }, 1), undefined);

    // original-wall.js
    assert.equal(bakedSubset(d, d, 1, 0x110d, () => d, () => 'k'), undefined);

    // native-historical.js
    const out = historicalFiles(new Map([['client.cfg', d]]), []);
    assert.ok(out instanceof Map);
  }
});
