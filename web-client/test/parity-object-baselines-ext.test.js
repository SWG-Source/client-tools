import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  BASELINE_PACKAGE_IDS,
  MAP_DELTA_CMDS,
  OBJECT_TAGS,
  SET_DELTA_CMDS,
  VECTOR_DELTA_CMDS,
} from '../lib/parity/object-baselines.js';
import {
  EXT_OBJECT_SCHEMAS,
  OMITTED_EXT_OBJECTS,
  parseExtBaselinesMessage,
  parseExtDeltasMessage,
  parseExtObjectMessage,
} from '../lib/parity/object-baselines-ext.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => Buffer.of(n & 0xff);
const i8 = (n) => {
  const b = Buffer.alloc(1);
  b.writeInt8(n);
  return b;
};
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n >>> 0);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const i32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n | 0);
  return b;
};
const f32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeFloatLE(n);
  return b;
};
const id64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
};
const str = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 65535
    ? cat(u16(bytes.length), bytes)
    : cat(u16(65535), u32(bytes.length), bytes);
};
const wide = (s) => cat(u32(s.length), Buffer.from(s, 'utf16le'));
const stringId = (table, index, key) => cat(str(table), u32(index), str(key));
const vec3 = (x, y, z) => cat(f32(x), f32(y), f32(z));
const loc = (x, y, z, cell, sceneCrc) => cat(vec3(x, y, z), id64(cell), u32(sceneCrc));
const waypoint = (crc, x, y, z, cell, sceneCrc, name, id, color, active) =>
  cat(u32(crc), loc(x, y, z, cell, sceneCrc), wide(name), id64(id), u8(color), u8(active ? 1 : 0));
const stdVec = (items) => cat(i32(items.length), ...items);
const adVec = (rev, items) => cat(u32(items.length), u32(rev), ...items);
const adSet = (rev, items) => cat(u32(items.length), u32(rev), ...items);
const adMap = (rev, entries) =>
  cat(u32(entries.length), u32(rev), ...entries.map(([k, v]) => cat(u8(MAP_DELTA_CMDS.ADD), k, v)));
const env = (msgName, target, wireTag, packageId, payload) =>
  cat(
    u16(5),
    u32(opcode(msgName)),
    id64(target),
    Buffer.from(wireTag, 'ascii'),
    u8(packageId),
    u32(payload.length),
    payload,
  );
const baseMsg = (target, wireTag, packageId, fields) =>
  env('BaselinesMessage', target, wireTag, packageId, cat(u16(fields.length), ...fields));
const deltaMsg = (target, wireTag, packageId, entries) =>
  env(
    'DeltasMessage',
    target,
    wireTag,
    packageId,
    cat(u16(entries.length), ...entries.map(([idx, buf]) => cat(u16(idx), buf))),
  );

function expectProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label ?? 'expected LoginError("protocol")',
  );
}

const tangible3Base = [
  f32(1.0),
  stringId('obj', 0, 'base'),
  wide('Base'),
  i32(1),
  u32(0),
  i32(0),
  str(''),
  adSet(0, []),
  i32(0),
  i32(1),
  i32(0),
  i32(1000),
  u8(1),
];

const tangible6Base = [
  u32(7),
  stringId('obj_d', 0, 'base'),
  u8(0),
  adSet(0, []),
  u32(0),
  adSet(0, []),
  adSet(0, []),
  adMap(0, []),
];

test('EXT_OBJECT_SCHEMAS covers 7 verified tags and documents omitted HINO', () => {
  assert.deepEqual(
    Object.keys(EXT_OBJECT_SCHEMAS).sort(),
    [
      OBJECT_TAGS.BUIO,
      OBJECT_TAGS.GILD,
      OBJECT_TAGS.INSO,
      OBJECT_TAGS.MISO,
      OBJECT_TAGS.MSCO,
      OBJECT_TAGS.WAYP,
      OBJECT_TAGS.WEAO,
    ].sort(),
  );
  assert.ok(typeof OMITTED_EXT_OBJECTS.HINO === 'string');
  assert.equal(EXT_OBJECT_SCHEMAS[OBJECT_TAGS.HINO], undefined);
});

test('all 7 extended object classes parse exact C++ baseline and delta layouts', () => {
  // BUIO 3/6
  const buio3 = baseMsg('10', OBJECT_TAGS.BUIO, BASELINE_PACKAGE_IDS.SHARED, tangible3Base);
  const buio6 = baseMsg('10', OBJECT_TAGS.BUIO, BASELINE_PACKAGE_IDS.SHARED_NP, tangible6Base);
  assert.equal(parseExtObjectMessage(buio3).tagName, 'BUIO');
  assert.equal(parseExtBaselinesMessage(buio6).fields.authServerProcessId, 7);

  // GILD 3/6
  const gild3 = baseMsg('20', OBJECT_TAGS.GILD, BASELINE_PACKAGE_IDS.SHARED, [
    f32(0),
    stringId('', 0, ''),
    wide(''),
    i32(1),
    adSet(1, [str('1:REBEL')]),
  ]);
  const gild6 = baseMsg('20', OBJECT_TAGS.GILD, BASELINE_PACKAGE_IDS.SHARED_NP, [
    u32(1),
    stringId('', 0, ''),
    adMap(1, [[str('tatooine'), i32(55)]]),
    adMap(1, [[str('combat'), i32(60)]]),
    adMap(1, [[cat(str('tatooine'), i32(1)), i32(52)]]),
    adMap(1, [[cat(str('combat'), i32(1)), i32(58)]]),
    adMap(1, [[cat(str('Bria'), str('tatooine')), i32(49)]]),
    adMap(1, [[cat(str('Bria'), str('combat')), i32(51)]]),
  ]);
  assert.deepEqual(parseExtBaselinesMessage(gild3).fields.abbrevs.values, ['1:REBEL']);
  const g6 = parseExtBaselinesMessage(gild6).fields;
  assert.equal(g6.gcwImperialScorePercentileThisGalaxy.entries[0].value, 55);
  assert.equal(g6.gcwGroupImperialScorePercentileOtherGalaxies.entries[0].key.first, 'Bria');

  // WAYP 3 (location before active/cell)
  const wayp3 = baseMsg('30', OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [
    f32(0),
    stringId('', 0, ''),
    wide('Cantina'),
    i32(1),
    i32(0), // IntangibleObject::m_count
    vec3(3528, 5, -4804),
    u8(1), // active
    id64('0'), // cell
    str('tatooine'),
    wide('Mos Eisley'),
    u8(1), // visible
    str('blue'),
  ]);
  const w3 = parseExtBaselinesMessage(wayp3).fields;
  assert.equal(w3.waypointActive, true);
  assert.equal(w3.planetName, 'tatooine');
  assert.equal(w3.waypointColor, 'blue');
  assert.deepEqual(w3.location, { x: 3528, y: 5, z: -4804 });

  // WEAO 3/6
  const weao3 = baseMsg('40', OBJECT_TAGS.WEAO, BASELINE_PACKAGE_IDS.SHARED, [
    ...tangible3Base,
    f32(2.5),
    i32(10),
    f32(0),
    f32(35),
    i32(1),
    i32(4),
    i32(50),
  ]);
  const weao6 = baseMsg('40', OBJECT_TAGS.WEAO, BASELINE_PACKAGE_IDS.SHARED_NP, [
    ...tangible6Base,
    i32(2),
  ]);
  assert.equal(parseExtBaselinesMessage(weao3).fields.maxRange, 35);
  assert.equal(parseExtBaselinesMessage(weao6).fields.weaponType, 2);

  // MISO 3 (exact ClientMissionObject.cpp:109-120 order)
  const miso3 = baseMsg('50', OBJECT_TAGS.MISO, BASELINE_PACKAGE_IDS.SHARED, [
    f32(0),
    stringId('', 0, ''),
    wide(''),
    i32(1),
    i32(0), // IntangibleObject::m_count
    i32(15), // difficulty
    loc(100, 0, 200, '0', 0x11), // endLocation
    wide('Terminal'), // missionCreator
    i32(5000), // reward
    loc(10, 0, 20, '0', 0x11), // startLocation
    u32(0x22), // targetAppearanceCrc
    stringId('mission', 0, 'desc'),
    stringId('mission', 0, 'title'),
    i32(1), // status
    u32(3), // missionType
    str('Krayt'), // targetName
    waypoint(0x33, 100, 0, 200, '0', 0x11, 'Target', '51', 2, true),
  ]);
  const m3 = parseExtBaselinesMessage(miso3).fields;
  assert.equal(m3.difficulty, 15);
  assert.equal(m3.reward, 5000);
  assert.equal(m3.targetName, 'Krayt');
  assert.equal(m3.waypoint.networkId, '51');
  assert.equal(m3.waypoint.active, true);

  // INSO 3/7 (ClientInstallationSynchronizedUi package 7: extractionRateMax, Cur, Installed)
  const inso3 = baseMsg('60', OBJECT_TAGS.INSO, BASELINE_PACKAGE_IDS.SHARED, [
    ...tangible3Base,
    u8(1),
    f32(1200.5),
    f32(15.25),
  ]);
  const inso7 = baseMsg('60', OBJECT_TAGS.INSO, BASELINE_PACKAGE_IDS.UI, [
    u8(1),
    adVec(1, [id64('601')]),
    adVec(1, [id64('602')]),
    adVec(1, [str('Tatooinian Fiberplast')]),
    adVec(1, [str('chemical')]),
    id64('601'),
    u8(1),
    i32(18), // extractionRateMax
    f32(12.5), // extractionRateCur
    f32(14.0), // extractionRateInstalled
    f32(250.0), // hopperContentsCur
    i32(10000), // hopperContentsMax
    u8(1),
    adVec(1, [cat(id64('602'), f32(250.0))]),
    i8(95), // condition
  ]);
  assert.equal(parseExtBaselinesMessage(inso3).fields.activated, true);
  const i7 = parseExtBaselinesMessage(inso7).fields;
  assert.equal(i7.extractionRateMax, 18);
  assert.equal(i7.extractionRateCur, 12.5);
  assert.equal(i7.extractionRateInstalled, 14.0);
  assert.equal(i7.hopperContents.values[0].quantity, 250.0);

  // MSCO 3/6/7
  const msco3 = baseMsg('70', OBJECT_TAGS.MSCO, BASELINE_PACKAGE_IDS.SHARED, [
    f32(1.0),
    stringId('craft', 0, 'item'),
    wide('Schematic'),
    i32(1),
    i32(0), // IntangibleObject::m_count
    adMap(1, [[stringId('crafting', 0, 'armor'), f32(42.5)]]),
    i32(10),
    f32(3.5),
  ]);
  const msco6 = baseMsg('70', OBJECT_TAGS.MSCO, BASELINE_PACKAGE_IDS.SHARED_NP, [
    u32(4),
    stringId('', 0, ''),
    str('app'),
    str('custom'),
    u32(0x999),
    u8(1),
    u8(2),
  ]);
  const msco7 = baseMsg('70', OBJECT_TAGS.MSCO, BASELINE_PACKAGE_IDS.UI, [
    adVec(1, [stringId('craft_n', 0, 'frame')]),
    adVec(1, [i32(2)]),
    adVec(1, [stdVec([id64('701')])]),
    adVec(1, [stdVec([i32(5)])]),
    adVec(1, [f32(1.0)]),
    adVec(1, [i32(0)]),
    adVec(1, [i32(0)]),
    u8(1),
    adVec(0, []),
    adVec(0, []),
    adVec(0, []),
    adVec(0, []),
    adVec(0, []),
    adVec(0, []),
    adVec(0, []),
    adVec(0, []),
    adVec(0, []),
    u8(0),
    f32(0.15),
    adVec(1, [str('appearance/a.sat')]),
    u8(1),
  ]);
  assert.equal(parseExtBaselinesMessage(msco3).fields.attributes.entries[0].value, 42.5);
  assert.equal(parseExtBaselinesMessage(msco6).fields.isCrafting, true);
  assert.equal(parseExtBaselinesMessage(msco7).fields.ready, true);
  assert.deepEqual(parseExtBaselinesMessage(msco7).fields.slotIngredient.values[0], ['701']);

  // Deltas on GILD 3, INSO 7, and WAYP 3
  const gildDelta = deltaMsg('20', OBJECT_TAGS.GILD, BASELINE_PACKAGE_IDS.SHARED, [
    [4, cat(u32(1), u32(2), u8(SET_DELTA_CMDS.INSERT), str('2:IMP'))],
  ]);
  assert.equal(parseExtDeltasMessage(gildDelta).fields.abbrevs.changes[0].value, '2:IMP');

  const insoDelta = deltaMsg('60', OBJECT_TAGS.INSO, BASELINE_PACKAGE_IDS.UI, [
    [8, f32(16.0)],
    [13, cat(u32(1), u32(2), u8(VECTOR_DELTA_CMDS.SET), u16(0), id64('602'), f32(300.0))],
  ]);
  assert.equal(parseExtDeltasMessage(insoDelta).fields.extractionRateCur, 16.0);
  assert.equal(parseExtDeltasMessage(insoDelta).fields.hopperContents.changes[0].value.quantity, 300.0);
});

test('adversarial truncation, trailing bytes, omitted tags, and invalid field bounds fail strictly', () => {
  const pkt = baseMsg('30', OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [
    f32(0),
    stringId('', 0, ''),
    wide('W'),
    i32(1),
    i32(0),
    vec3(1, 2, 3),
    u8(1),
    id64('0'),
    str('naboo'),
    wide(''),
    u8(1),
    str('green'),
  ]);
  for (let len = 0; len < pkt.length; len += 1) {
    expectProtocolError(() => parseExtBaselinesMessage(pkt.subarray(0, len)), `trunc ${len}`);
  }
  expectProtocolError(() => parseExtBaselinesMessage(cat(pkt, u8(0))), 'trailing');

  // Omitted HINO returns supported: false
  const hino = parseExtBaselinesMessage(
    baseMsg('99', OBJECT_TAGS.HINO, BASELINE_PACKAGE_IDS.SHARED, [u32(0)]),
  );
  assert.equal(hino.supported, false);
  assert.equal(hino.tagName, 'HINO');

  // Unknown opcode returns null
  assert.equal(parseExtObjectMessage(cat(u16(1), u32(opcode('CmdSceneReady')))), null);

  // Invalid bool in WAYP 3
  expectProtocolError(() =>
    parseExtBaselinesMessage(
      baseMsg('30', OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [
        f32(0),
        stringId('', 0, ''),
        wide('W'),
        i32(1),
        i32(0),
        vec3(1, 2, 3),
        u8(2),
        id64('0'),
        str('naboo'),
        wide(''),
        u8(1),
        str('green'),
      ]),
    ),
  );
});

test('plain Uint8Array views (including non-zero byteOffset) decode without TypeError', () => {
  const pkt = baseMsg('30', OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [
    f32(0),
    stringId('', 0, ''),
    wide('W'),
    i32(1),
    i32(0),
    vec3(1, 2, 3),
    u8(1),
    id64('0'),
    str('naboo'),
    wide('Theed'),
    u8(1),
    str('green'),
  ]);
  const delta = deltaMsg('30', OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [[11, str('yellow')]]);

  const toPlainView = (buf, offset) => {
    const ab = new ArrayBuffer(buf.length + offset + 3);
    const view = new Uint8Array(ab, offset, buf.length);
    view.set(buf);
    return view;
  };

  const bView = toPlainView(pkt, 3);
  assert.equal(Buffer.isBuffer(bView), false);
  const parsedBase = parseExtBaselinesMessage(bView);
  assert.equal(parsedBase.tagName, 'WAYP');
  assert.equal(parsedBase.fields.regionName, 'Theed');
  assert.equal(parseExtObjectMessage(bView).fields.planetName, 'naboo');

  const dView = toPlainView(delta, 9);
  assert.equal(Buffer.isBuffer(dView), false);
  const parsedDelta = parseExtDeltasMessage(dView);
  assert.equal(parsedDelta.fields.waypointColor, 'yellow');
  assert.equal(parseExtObjectMessage(dView).fields.waypointColor, 'yellow');
});
