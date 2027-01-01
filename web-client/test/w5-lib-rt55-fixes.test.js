import assert from 'node:assert/strict';
import test from 'node:test';
import { opcode } from '../lib/login.js';
import {
  attributeRequest,
  commandLine,
  customization,
  pageResponse,
  parseWorld,
  placeStructure,
  teleportAck,
} from '../lib/world-messages.js';
import { Interactions } from '../lib/interactions.js';
import { Scene } from '../lib/scene.js';
import { Strings } from '../lib/strings.js';
import { createScreenshotExporter } from '../public/native/screenshots.mjs';

const cat = (...parts) => Buffer.concat(parts);
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const i64 = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const str = s => { const raw = Buffer.from(s); return cat(u16(raw.length), raw); };
const wide = s => cat(u32(s.length), Buffer.from(s, 'utf16le'));

function makeBaseline3(appearanceBytes, { count = 9, conditions = 0x55 } = {}) {
  const fields = [
    u32(0), // 0: complexity
    cat(str(''), u32(0), str('')), // 1: nameRef
    wide(''), // 2: customName
    i32(1), // 3: volume
    u32(0), // 4: faction
    u32(0), // 5: pvp
    cat(u16(appearanceBytes.length), appearanceBytes), // 6: appearanceData
    cat(u32(0), u32(0)), // 7: components
    u32(conditions), // 8: conditions
  ].slice(0, count);
  const body = cat(u16(count), ...fields);
  return cat(
    u16(1),
    u32(opcode('BaselinesMessage')),
    i64(42),
    Buffer.from('ONAT', 'ascii'),
    Buffer.of(3),
    u32(body.length),
    body,
  );
}

function makeDelta3Appearance(appearanceBytes, extraConditions) {
  const parts = [
    u16(extraConditions == null ? 1 : 2),
    u16(6),
    u16(appearanceBytes.length),
    appearanceBytes,
  ];
  if (extraConditions != null) {
    parts.push(u16(8), u32(extraConditions));
  }
  const body = cat(...parts);
  return cat(
    u16(1),
    u32(opcode('DeltasMessage')),
    i64(42),
    Buffer.from('ONAT', 'ascii'),
    Buffer.of(3),
    u32(body.length),
    body,
  );
}

function makeCustomData(appearanceBytes, customLen = appearanceBytes.length) {
  return cat(
    u16(5),
    u32(0), // complexity
    str(''), u32(0), str(''), // localized name
    u32(0), // custom name
    Buffer.alloc(12), // volume, faction, pvp
    u16(customLen),
    appearanceBytes,
  );
}

test('world-messages: appearanceData distinguishes empty from error and uses fatal UTF-8', () => {
  // Empty appearanceData (length === 0) does not set fields.values and keeps parsing field 8.
  const emptyParsed = parseWorld(makeBaseline3(Buffer.alloc(0), { conditions: 0x1234 }));
  assert.equal(Object.hasOwn(emptyParsed.fields, 'values'), false);
  assert.equal(emptyParsed.fields.conditions, 0x1234);

  // Valid version-1 appearanceData populates fields.values and keeps parsing field 8.
  const v1 = Buffer.of(1, 1, 5, 17);
  const v1Parsed = parseWorld(makeBaseline3(v1, { conditions: 0x77 }));
  assert.deepEqual(v1Parsed.fields.values, { 5: 17 });
  assert.equal(v1Parsed.fields.conditions, 0x77);

  // Valid version-2 appearanceData with UTF-8 encoded Latin-1 bytes:
  // key 0x83 (0xc2 0x83), escaped 0xff byte (0xc3 0xbf, 0x02 -> 255), high byte 1 => 255 + 256*1 = 511.
  const v2Valid = Buffer.from([2, 1, 0xc2, 0x83, 0xc3, 0xbf, 0x02, 1]);
  const v2Parsed = parseWorld(makeBaseline3(v2Valid, { conditions: 0x88 }));
  assert.deepEqual(v2Parsed.fields.values, { 3: 511 });
  assert.equal(v2Parsed.fields.conditions, 0x88);

  // Invalid UTF-8 in version-2 breaks out of details() without setting fields.values.
  const v2InvalidUtf8 = Buffer.from([2, 1, 3, 0xff, 0xfe]);
  const v2BadRes = parseWorld(makeDelta3Appearance(v2InvalidUtf8, 0x999));
  assert.equal(v2BadRes, undefined);
  assert.equal(customization(makeCustomData(v2InvalidUtf8)), undefined);

  // Code point > 0xff in version-2 (U+0100 = 0xc4 0x80) is rejected.
  const v2HighCp = Buffer.from([2, 1, 3, 0xc4, 0x80]);
  const v2HighRes = parseWorld(makeBaseline3(v2HighCp, { conditions: 0x99 }));
  assert.equal(Object.hasOwn(v2HighRes.fields, 'values'), false);
  assert.equal(v2HighRes.fields.conditions, undefined);
  assert.equal(customization(makeCustomData(v2HighCp)), undefined);

  // length > 2048 returns error sentinel and breaks out without setting fields.values or reading field 8.
  const overLenBody = cat(u16(2), u16(6), u16(2049), u16(8), u32(0xabcd));
  const overLenPkt = cat(
    u16(1), u32(opcode('DeltasMessage')), i64(42),
    Buffer.from('ONAT', 'ascii'), Buffer.of(3), u32(overLenBody.length), overLenBody,
  );
  assert.equal(parseWorld(overLenPkt), undefined);
  assert.equal(customization(makeCustomData(Buffer.alloc(0), 2049)), undefined);
});

test('world-messages: integer bounds and int64 ID validation', () => {
  // teleportAck rejects silent >>> 0 coercions.
  for (const bad of [-1, 1.5, NaN, Infinity, -Infinity, 0x100000000, '1', null, undefined]) {
    assert.throws(() => teleportAck('1', bad), { code: 'invalidMessage' }, String(bad));
  }
  assert.equal(teleportAck('1', 0).readUInt32LE(teleportAck('1', 0).length - 4), 0);
  assert.equal(teleportAck('1', 0xffffffff).readUInt32LE(teleportAck('1', 0xffffffff).length - 4), 0xffffffff);

  // pageResponse validates signed int32 page bounds instead of silent >>> 0 coercion.
  for (const bad of [1.5, NaN, Infinity, -Infinity, '7', null, undefined, 0x80000000, -0x80000001, 0x100000000]) {
    assert.throws(() => pageResponse(bad, 0, []), { code: 'invalidMessage' }, String(bad));
  }
  assert.equal(pageResponse(-1, 0, []).readInt32LE(6), -1);
  assert.equal(pageResponse(0x7fffffff, 0, []).readInt32LE(6), 0x7fffffff);
  assert.equal(pageResponse(-0x80000000, 0, []).readInt32LE(6), -0x80000000);

  // attributeRequest validates target via id(target).
  for (const bad of [{ toString: () => '1;evil' }, '123 foo', 1.5, null, undefined, 1n << 63n]) {
    assert.throws(() => attributeRequest('1', bad, 1), { code: 'invalidMessage' }, String(bad));
  }
  assert.ok(attributeRequest('1', '9223372036854775807', 1).length > 0);
  assert.ok(attributeRequest('1', 12345n, 1).length > 0);

  // commandLine and placeStructure enforce BigInt(text) <= (1n << 63n) - 1n.
  const tooLarge = '9223372036854775808';
  const maxI64 = '9223372036854775807';
  assert.throws(() => commandLine('1', 1, '/examine', tooLarge), { code: 'target' });
  assert.throws(() => commandLine('1', 1, '/examine', 9223372036854775808n), { code: 'target' });
  assert.ok(commandLine('1', 1, '/examine', maxI64).length > 0);

  assert.throws(() => placeStructure('1', 1, tooLarge, 0, 0, 0), { code: 'invalidMessage' });
  assert.throws(() => placeStructure('1', 1, 9223372036854775808n, 0, 0, 0), { code: 'invalidMessage' });
  assert.ok(placeStructure('1', 1, maxI64, 1.5, -2.5, 2).length > 0);
});

test('interactions: builds packet before mutating state, rolls back on send throw, aligns menu expiry', async () => {
  const strings = { radial: (t, l) => l || String(t), attributes: r => r };
  let failSend = true;
  const sent = [];
  const scene = {
    strings,
    target: (id, life) => (id === '10' && life === 1 ? { id: '10', life: 1 } : undefined),
    contact: (id, life) => (id === '10' && life === 1 ? { id: '10', life: 1, category: 'Creature', range: 2, conversable: false } : undefined),
    owned: key => (key === '1' || key === 1 ? { id: '20', life: 1 } : undefined),
  };
  let seq = 0;
  const ix = new Interactions('1', scene, pkt => {
    if (failSend) throw new Error('send boom');
    sent.push(pkt);
  }, () => ++seq);

  // menu send throw rolls back #menu so subsequent menu request works cleanly.
  assert.throws(() => ix.request({ id: '10', life: 1, kind: 'menu' }, 100), /send boom/);
  failSend = false;
  const menuPromise = ix.request({ id: '10', life: 1, kind: 'menu' }, 101);
  ix.receive({
    type: 'menu',
    id: '10',
    sequence: 2,
    entries: [{ item: 1, parent: 0, type: 26, flags: 1, label: 'Talk' }],
  }, 102);
  const menuRes = await menuPromise;
  assert.equal(menuRes.status, 'live');
  const due = 102 + 30000;

  // Expiry check aligned with now >= menu.due:
  // At exact due, action.menu != null throws target (expired), and action.menu == null is not blocked.
  assert.throws(
    () => ix.request({ id: '10', life: 1, kind: 'examine', menu: menuRes.menu }, due),
    { code: 'target' },
  );

  // examine send throw rolls back #pending so a retry doesn't hit 'busy' or coalesce to a dead promise.
  failSend = true;
  assert.throws(() => ix.request({ id: '10', life: 1, kind: 'examine' }, due), /send boom/);
  failSend = false;
  const attrPromise = ix.request({ id: '10', life: 1, kind: 'examine' }, due + 1);
  ix.receive({ type: 'attributes', id: '10', revision: 1, rows: [['name', 'Guard']] }, due + 2);
  assert.deepEqual(await attrPromise, { status: 'live', rows: [['name', 'Guard']], revision: 1 });

  // itemMenu send throw rolls back #menu cleanly.
  failSend = true;
  assert.throws(() => ix.item({ kind: 'itemMenu', key: '1' }, due + 10), /send boom/);
  failSend = false;
  const itemMenuPromise = ix.item({ kind: 'itemMenu', key: '1' }, due + 11);
  ix.receive({
    type: 'menu',
    id: '20',
    sequence: 4,
    entries: [{ item: 1, parent: 0, type: 21, flags: 3, label: 'Use' }],
  }, due + 12);
  assert.equal((await itemMenuPromise).status, 'live');
});

test('scene: restarts on parent/destroy/cell events, clears outside terrain, validates owned key', () => {
  const emitted = [];
  const room1 = {
    index: 1,
    name: 'room_one',
    model: 'm1',
    links: [],
    triangles: [[0, 0, 0, 10, 0, 0, 0, 0, 10]],
  };
  const assets = {
    template: v => v,
    building: () => [null, room1],
    object: () => undefined,
    character: () => undefined,
    file: () => undefined,
    archiveReady: true,
  };
  const scene = new Scene(
    assets,
    { id: '100' },
    e => emitted.push(e),
    { stamp: 1, send() {} },
    { scene: 'tatooine', position: [1, 0, 1], yaw: 0 },
    () => 1,
  );
  scene.receive({ type: 'object', id: '100', present: true, template: 'object/creature/player/shared_human_male.iff', position: [1, 0, 1], rotation: [0, 0, 0, 1] });
  scene.receive({ type: 'object', id: '200', present: true, template: 'object/building/general/shared_house.iff', position: [0, 0, 0], rotation: [0, 0, 0, 1] });
  scene.receive({ type: 'object', id: '300', present: true, template: 'object/cell/shared_cell.iff', position: [0, 0, 0], rotation: [0, 0, 0, 1] });
  scene.receive({ type: 'parent', id: '300', parent: '200' });
  scene.receive({ type: 'cell', id: '300', index: 1 });
  scene.receive({ type: 'parent', id: '100', parent: '300' });
  // Carried item with life assigned by EntityIndex.
  scene.receive({ type: 'object', id: '400', present: true, template: 'object/tangible/item/shared_item.iff', position: [0, 0, 0], rotation: [0, 0, 0, 1] });
  scene.receive({ type: 'parent', id: '400', parent: '100' });
  scene.receive({ type: 'baselines', id: '400' });

  scene.start(false);
  const views = () => emitted.filter(e => e.type === 'view').length;
  assert.equal(views(), 1);

  // Matching cell event for current cell triggers restart.
  scene.receive({ type: 'cell', id: '300', index: 1 });
  assert.equal(views(), 2);

  // Unrelated cell event does not trigger restart.
  scene.receive({ type: 'cell', id: '999', index: 1 });
  assert.equal(views(), 2);

  // Sibling cell in current building triggers restart.
  scene.receive({ type: 'object', id: '301', present: true, template: 'object/cell/shared_cell.iff', position: [0, 0, 0], rotation: [0, 0, 0, 1] });
  scene.receive({ type: 'parent', id: '301', parent: '200' });
  scene.receive({ type: 'cell', id: '301', index: 1 });
  assert.equal(views(), 3);

  // Actor parent change triggers restart.
  scene.receive({ type: 'parent', id: '100', parent: '0' });
  assert.equal(views(), 4);

  // Move back inside cell and verify cell destruction triggers restart.
  scene.receive({ type: 'parent', id: '100', parent: '300' });
  assert.equal(views(), 5);
  scene.receive({ type: 'object', id: '300', present: false });
  assert.equal(views(), 6);

  // Building destruction triggers restart.
  scene.receive({ type: 'object', id: '300', present: true, template: 'object/cell/shared_cell.iff', position: [0, 0, 0], rotation: [0, 0, 0, 1] });
  scene.receive({ type: 'parent', id: '300', parent: '200' });
  scene.receive({ type: 'parent', id: '100', parent: '300' });
  assert.equal(views(), 7);
  scene.receive({ type: 'object', id: '200', present: false });
  assert.equal(views(), 8);

  // setTerrain(null) clears room 0 / cell 0 when !this.#outside.
  scene.receive({ type: 'parent', id: '100', parent: '0' });
  scene.setTerrain({ mapWidth: 16, chunkWidth: 8, tilesPerChunk: 2, useGlobalWater: false, waterHeight: 0, samples: new Float32Array(1) });
  scene.setTerrain(null);
  assert.throws(() => scene.move({ forward: 1, right: 0, yaw: 0, run: false }), { code: 'noFloor' });

  // owned() rejects boolean/array/coerced keys.
  const itemLife = 4; // actor=1, building=2, cell=3, item=4
  assert.equal(scene.owned(itemLife)?.id, '400');
  assert.equal(scene.owned(String(itemLife))?.id, '400');
  for (const bad of [true, false, [itemLife], '0' + itemLife, ' ' + itemLife + ' ', `${itemLife}.0`, `0x${itemLife}`, { valueOf: () => itemLife }, 0, -1, 1.5, Symbol()]) {
    assert.equal(scene.owned(bad), undefined, String(bad));
  }
});

test('strings: text() caps @table:key expansions by count (32) and output length (2048)', () => {
  let lookups = 0;
  const strings = new Strings({ file: () => undefined });
  strings.lookup = () => {
    lookups += 1;
    return 'X';
  };
  const manyTokens = Array.from({ length: 60 }, (_, i) => `@ui:k${i}`).join(' ');
  strings.text(manyTokens);
  assert.equal(lookups, 32);

  // Stops expanding once outLen >= 2048.
  let longLookups = 0;
  const longStrings = new Strings({ file: () => undefined });
  longStrings.lookup = () => {
    longLookups += 1;
    return 'A'.repeat(1200);
  };
  const out = longStrings.text('@ui:first @ui:second @ui:third');
  assert.equal(longLookups, 2);
  assert.equal(out.length, 2048);
});

test('screenshots: enforces maxBytes and preserves throwing triggerDownload contract', () => {
  const doc = { createElement: () => ({ click() { throw new Error('click boom'); } }) };
  const url = { createObjectURL: () => 'blob:test/1', revokeObjectURL() {} };
  class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } }

  const exp = createScreenshotExporter({
    document: doc,
    url,
    Blob: FakeBlob,
  });

  // Per locked native-screenshots-edge contract, triggerDownload errors propagate.
  assert.throws(() => exp.capture('/swg/screenshots/fail.jpg', new Uint8Array([1, 2, 3])), /click boom/);

  // maxBytes enforcement (default 64 MiB and custom limit).
  assert.throws(() => createScreenshotExporter({ maxBytes: 0 }), RangeError);
  const capped = createScreenshotExporter({ maxBytes: 4, autoDownload: false });
  assert.equal(capped.capture('/swg/screenshots/big.jpg', new Uint8Array(5)), null);
  assert.equal(capped.capture('/swg/screenshots/ok.jpg', new Uint8Array(4)).bytes, 4);

  const defaultOver = exp.capture('/swg/screenshots/huge.bmp', new Uint8Array(64 * 1024 * 1024 + 1));
  assert.equal(defaultOver, null);
});
