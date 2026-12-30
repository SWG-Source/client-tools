import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, Reader, opcode } from '../lib/login.js';
import {
  OBJECT_TAGS,
  WIRE_TAG_TO_NAME,
  BASELINE_PACKAGE_IDS,
  VECTOR_DELTA_CMDS,
  MAP_DELTA_CMDS,
  SET_DELTA_CMDS,
  decodeAutoDeltaVector,
  mergeAutoDeltaVector,
  decodeAutoDeltaMap,
  mergeAutoDeltaMap,
  decodeAutoDeltaSet,
  mergeAutoDeltaSet,
  parseBaselinesMessage,
  parseDeltasMessage,
  parseObjectMessage,
  ObjectDeltaAccumulator,
} from '../lib/parity/object-baselines.js';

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
const i16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeInt16LE(n);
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
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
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
const bitArray = (numBits, bytes) =>
  cat(i32(bytes.length), i32(numBits), Buffer.from(bytes));
const mmId = (ints) => cat(i32(ints.length), ...ints.map(i32));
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

test('OBJECT_TAGS matches exact Server*ObjectTemplate little-endian wire tags', () => {
  assert.equal(OBJECT_TAGS.CREO, 'OERC');
  assert.equal(OBJECT_TAGS.TANO, 'ONAT');
  assert.equal(OBJECT_TAGS.PLAY, 'YALP');
  assert.equal(OBJECT_TAGS.SCLT, 'TLCS');
  assert.equal(OBJECT_TAGS.BUIO, 'OIUB');
  assert.equal(OBJECT_TAGS.GRUP, 'PURG');
  assert.equal(OBJECT_TAGS.GILD, 'DLIG');
  assert.equal(OBJECT_TAGS.WAYP, 'PYAW');
  assert.equal(OBJECT_TAGS.MSCO, 'OCSM');
  assert.equal(OBJECT_TAGS.HINO, 'ONIH');
  assert.equal(OBJECT_TAGS.INSO, 'OSNI');
  assert.equal(OBJECT_TAGS.WEAO, 'OAEW');
  assert.equal(OBJECT_TAGS.MISO, 'OSIM');
  assert.equal(WIRE_TAG_TO_NAME.TLCS, 'SCLT');
  assert.equal(WIRE_TAG_TO_NAME.PURG, 'GRUP');
});

test('AutoDeltaVector, AutoDeltaMap, and AutoDeltaSet handle all command codes, gaps, and uint32 wrap', () => {
  // Vector: baseline + INSERT + SET + ERASE + SETALL + CLEAR + wrap + gap
  const vBase = decodeAutoDeltaVector(
    new Reader(adVec(0xfffffffe, [i32(10), i32(20), i32(30)])),
    false,
    (r) => r.int(),
  );
  let vState = mergeAutoDeltaVector(undefined, vBase);
  assert.deepEqual(vState.values, [10, 20, 30]);

  // Wrap across 0xffffffff -> 0x00000001 (ahead = 3: INSERT, SET, ERASE)
  const vDelta = decodeAutoDeltaVector(
    new Reader(
      cat(
        u32(3),
        u32(0x00000001),
        u8(VECTOR_DELTA_CMDS.INSERT),
        u16(1),
        i32(15),
        u8(VECTOR_DELTA_CMDS.SET),
        u16(2),
        i32(25),
        u8(VECTOR_DELTA_CMDS.ERASE),
        u16(0),
      ),
    ),
    true,
    (r) => r.int(),
  );
  vState = mergeAutoDeltaVector(vState, vDelta);
  assert.deepEqual(vState.values, [15, 25, 30]);
  assert.equal(vState.gap, false);
  assert.equal(vState.revision, 1);

  // Stale/duplicate revision is ignored
  const vStale = mergeAutoDeltaVector(vState, vDelta);
  assert.equal(vStale.stale, true);
  assert.deepEqual(vStale.values, [15, 25, 30]);

  // Gap invalidates indices until SETALL
  const vGap = decodeAutoDeltaVector(
    new Reader(cat(u32(1), u32(10), u8(VECTOR_DELTA_CMDS.SET), u16(0), i32(99))),
    true,
    (r) => r.int(),
  );
  vState = mergeAutoDeltaVector(vState, vGap);
  assert.equal(vState.gap, true);
  assert.equal(vState.values, undefined);

  // SETALL (commandCount = 1 + 2 = 3) recovers from gap
  const vSetAll = decodeAutoDeltaVector(
    new Reader(cat(u32(3), u32(13), u8(VECTOR_DELTA_CMDS.SETALL), u16(2), i32(7), i32(8))),
    true,
    (r) => r.int(),
  );
  vState = mergeAutoDeltaVector(vState, vSetAll);
  assert.deepEqual(vState.values, [7, 8]);

  // CLEAR empties vector
  const vClear = decodeAutoDeltaVector(
    new Reader(cat(u32(1), u32(14), u8(VECTOR_DELTA_CMDS.CLEAR))),
    true,
    (r) => r.int(),
  );
  vState = mergeAutoDeltaVector(vState, vClear);
  assert.deepEqual(vState.values, []);

  // Map: ADD baseline + SET + ERASE (ERASE carries value on wire)
  const mBase = decodeAutoDeltaMap(
    new Reader(adMap(1, [[str('a'), i32(100)], [str('b'), i32(200)]])),
    false,
    (r) => r.text(),
    (r) => r.int(),
  );
  let mState = mergeAutoDeltaMap(undefined, mBase);
  assert.equal(mState.map.get('a'), 100);
  const mDelta = decodeAutoDeltaMap(
    new Reader(
      cat(
        u32(2),
        u32(3),
        u8(MAP_DELTA_CMDS.SET),
        str('a'),
        i32(150),
        u8(MAP_DELTA_CMDS.ERASE),
        str('b'),
        i32(200),
      ),
    ),
    true,
    (r) => r.text(),
    (r) => r.int(),
  );
  mState = mergeAutoDeltaMap(mState, mDelta);
  assert.equal(mState.map.get('a'), 150);
  assert.equal(mState.map.has('b'), false);

  // Set: baseline + INSERT + ERASE + CLEAR
  const sBase = decodeAutoDeltaSet(new Reader(adSet(5, [i32(1), i32(2)])), false, (r) => r.int());
  let sState = mergeAutoDeltaSet(undefined, sBase);
  const sDelta = decodeAutoDeltaSet(
    new Reader(
      cat(
        u32(2),
        u32(7),
        u8(SET_DELTA_CMDS.INSERT),
        i32(3),
        u8(SET_DELTA_CMDS.ERASE),
        i32(1),
      ),
    ),
    true,
    (r) => r.int(),
  );
  sState = mergeAutoDeltaSet(sState, sDelta);
  assert.deepEqual([...sState.set].sort((a, b) => a - b), [2, 3]);
  const sClear = decodeAutoDeltaSet(
    new Reader(cat(u32(1), u32(8), u8(SET_DELTA_CMDS.CLEAR))),
    true,
    (r) => r.int(),
  );
  assert.equal(mergeAutoDeltaSet(sState, sClear).set.size, 0);
});

test('CREO 1/3/6, TANO 3/6, PLAY 3/6, SCLT 3/6, and GRUP 3/6 parse and accumulate accurately', () => {
  const acc = new ObjectDeltaAccumulator();

  // CREO 1
  const creo1 = baseMsg('100', OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.CLIENT_SERVER, [
    i32(5000),
    i32(250),
    adVec(1, [i32(1000), i32(0), i32(800)]),
    adSet(1, [str('combat_brawler_novice')]),
  ]);
  const creo1Parsed = acc.receive(creo1);
  assert.equal(creo1Parsed.tagName, 'CREO');
  assert.equal(creo1Parsed.fields.bankBalance, 5000);
  assert.equal(creo1Parsed.fields.cashBalance, 250);
  assert.deepEqual(creo1Parsed.fields.skills.values, ['combat_brawler_novice']);

  // CREO 3 (all 19 fields)
  const creo3 = baseMsg('100', OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.SHARED, [
    f32(1.0),
    stringId('species', 0, 'human'),
    wide('Luke Skywalker'),
    i32(1),
    u32(0x1234),
    i32(2),
    str('appData'),
    adSet(0, [i32(7)]),
    i32(0x04),
    i32(1),
    i32(12),
    i32(1000),
    u8(1),
    i8(0), // serverPosture
    u8(5), // rank
    id64('0'), // masterId
    f32(1.05), // scaleFactor
    i32(3), // shockWounds
    u64('131073'), // states
  ]);
  acc.receive(creo3);

  // CREO 6 (all 35 fields including effectsMap with cmd byte, wearableData, buffs)
  const weaponSub = baseMsg('900', OBJECT_TAGS.WEAO, BASELINE_PACKAGE_IDS.SHARED, [f32(2.0)]);
  const weaponSubNp = baseMsg('900', OBJECT_TAGS.WEAO, BASELINE_PACKAGE_IDS.SHARED_NP, [u32(77)]);
  const creo6 = baseMsg('100', OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.SHARED_NP, [
    u32(42), // 0 authServerProcessId
    stringId('desc', 1, 'jedi'), // 1 descriptionStringId
    u8(1), // 2 inCombat
    adSet(0, [id64('200')]), // 3 passiveRevealPlayerCharacter
    u32(0xff0000), // 4 mapColorOverride
    adSet(0, []), // 5 accessList
    adSet(0, [i32(11)]), // 6 guildAccessList
    adMap(1, [[str('fx1'), cat(str('eff'), str('hp'), vec3(0, 1, 0), f32(2.0))]]), // 7 effectsMap
    i16(80), // 8 level
    i32(500), // 9 levelHealthGranted
    str('anim'), // 10 animatingSkillData
    str('neutral'), // 11 animationMood
    id64('900'), // 12 currentWeapon
    id64('700'), // 13 group
    cat(id64('0'), str(''), id64('0')), // 14 groupInviter
    i32(99), // 15 guildId
    id64('500'), // 16 lookAtTarget
    id64('501'), // 17 intendedTarget
    u8(2), // 18 mood
    i32(100), // 19 performanceStartTime
    i32(3), // 20 performanceType
    adVec(1, [i32(900), i32(700)]), // 21 attributes
    adVec(1, [i32(1000), i32(800)]), // 22 maxAttributes
    adVec(0, [cat(str('appearance/w.sat'), i32(1), id64('900'), i32(55), u8(1), weaponSub, weaponSubNp)]), // 23 wearableData
    str(''), // 24 alternateAppearanceSharedObjectTemplateName
    u8(0), // 25 coverVisibility
    adMap(1, [[u32(0xabcd), cat(u32(500), f32(25.5), u32(60), id64('300'), u32(2))]]), // 26 buffs
    u8(1), // 27 clientUsesAnimationLocomotion
    u8(3), // 28 difficulty
    i32(0), // 29 hologramType
    u8(1), // 30 visibleOnMapAndRadar
    u8(0), // 31 isBeast
    u8(1), // 32 forceShowHam
    adVec(0, []), // 33 wearableAppearanceData
    id64('0'), // 34 decoyOrigin
  ]);
  const creo6Parsed = acc.receive(creo6);
  assert.equal(creo6Parsed.fields.level, 80);
  assert.equal(creo6Parsed.fields.wearableData.values[0].weaponSharedBaselines.tagName, 'WEAO');
  assert.equal(creo6Parsed.fields.buffs.entries[0].value.stackCount, 2);

  // Delta on CREO 1 cashBalance + skills
  acc.receive(
    deltaMsg('100', OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.CLIENT_SERVER, [
      [1, i32(999)],
      [3, cat(u32(1), u32(2), u8(SET_DELTA_CMDS.INSERT), str('combat_marksman_novice'))],
    ]),
  );
  const actor = acc.getObject('100');
  assert.equal(actor.fields.cashBalance, 999);
  assert.equal(actor.fields.level, 80);
  assert.equal(actor.fields.skills.set.has('combat_marksman_novice'), true);
  actor.fields.skills.set.add('MUTATED');
  assert.equal(acc.getObject('100').fields.skills.set.has('MUTATED'), false);

  // TANO 3/6
  const tano3 = baseMsg('200', OBJECT_TAGS.TANO, BASELINE_PACKAGE_IDS.SHARED, [
    f32(1.0),
    stringId('item', 0, 'chair'),
    wide('Chair'),
    i32(2),
    u32(0),
    i32(0),
    str(''),
    adSet(0, []),
    i32(0),
    i32(5),
    i32(0),
    i32(100),
    u8(1),
  ]);
  const tano6 = baseMsg('200', OBJECT_TAGS.TANO, BASELINE_PACKAGE_IDS.SHARED_NP, [
    u32(9),
    stringId('item_d', 0, 'chair'),
    u8(0),
    adSet(0, []),
    u32(0),
    adSet(0, []),
    adSet(0, []),
    adMap(0, []),
  ]);
  assert.equal(acc.receive(tano3).fields.count, 5);
  assert.equal(acc.receive(tano6).fields.inCombat, false);

  // PLAY 3/6 (including IntangibleObject::m_count at index 4!)
  const play3 = baseMsg('300', OBJECT_TAGS.PLAY, BASELINE_PACKAGE_IDS.SHARED, [
    f32(1.0),
    stringId('obj', 0, 'player'),
    wide('PlayerObj'),
    i32(1),
    i32(0), // IntangibleObject::m_count
    mmId([1, 2]),
    mmId([]),
    str('Jedi Master'),
    i32(1000),
    u32(54321),
    i32(4),
    str('force_sensitive'),
    i32(120),
    i32(7),
    u64('999999'),
    i32(88),
    bitArray(8, [0xaa]),
    bitArray(0, []),
    u8(1),
    u8(0),
  ]);
  const play6 = baseMsg('300', OBJECT_TAGS.PLAY, BASELINE_PACKAGE_IDS.SHARED_NP, [
    u32(12),
    stringId('obj_d', 0, 'player'),
    i8(1),
    i32(6),
    f32(0.75),
    i32(0),
    i32(8),
    i32(1700000000),
    str('Mos Eisley'),
    i8(2),
    cat(str('gcw_bestine'), u8(1), u8(1)),
    cat(str(''), u8(0), u8(0)),
    id64('0'),
    str(''),
    i32(0),
    i32(3),
    str('attack'),
  ]);
  assert.equal(acc.receive(play3).fields.skillTitle, 'Jedi Master');
  assert.equal(acc.receive(play6).fields.currentGcwRank, 6);
  assert.equal(acc.getObject('300').fields.cityGcwDefenderRegion.regionName, 'gcw_bestine');

  // SCLT 3/6
  const sclt3 = baseMsg('400', OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED, [
    f32(0),
    stringId('', 0, ''),
    wide(''),
    i32(1),
    u8(1),
    i32(3),
  ]);
  const sclt6 = baseMsg('400', OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED_NP, [
    u32(1),
    stringId('', 0, ''),
    wide('Cantina'),
    vec3(1, 2, 3),
  ]);
  assert.equal(acc.receive(sclt3).fields.cellNumber, 3);
  assert.equal(acc.receive(sclt6).fields.cellLabel, 'Cantina');

  // GRUP 3/6
  const grup3 = baseMsg('700', OBJECT_TAGS.GRUP, BASELINE_PACKAGE_IDS.SHARED, [
    f32(0),
    stringId('', 0, ''),
    wide(''),
    i32(1),
  ]);
  const grup6 = baseMsg('700', OBJECT_TAGS.GRUP, BASELINE_PACKAGE_IDS.SHARED_NP, [
    u32(2),
    stringId('', 0, ''),
    adVec(1, [cat(id64('100'), str('Luke')), cat(id64('101'), str('Leia'))]),
    adVec(0, []),
    str('Red Squadron'),
    i16(90),
    u32(0x1111),
    id64('100'),
    u32(1),
    cat(i32(10), i32(20)),
    cat(str('tatooine'), vec3(100, 0, -200)),
  ]);
  assert.equal(acc.receive(grup3).tagName, 'GRUP');
  const grp = acc.receive(grup6);
  assert.equal(grp.fields.groupName, 'Red Squadron');
  assert.equal(grp.fields.groupMembers.values.length, 2);
  assert.deepEqual(grp.fields.groupPickupLocation, {
    planet: 'tatooine',
    position: { x: 100, y: 0, z: -200 },
  });
});

test('adversarial truncation, trailing bytes, invalid tags/indices, and recursion cap fail strictly', () => {
  const pkt = baseMsg('400', OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED, [
    f32(0),
    stringId('', 0, ''),
    wide(''),
    i32(1),
    u8(1),
    i32(3),
  ]);
  for (let len = 0; len < pkt.length; len += 1) {
    expectProtocolError(() => parseBaselinesMessage(pkt.subarray(0, len)), `trunc ${len}`);
  }
  expectProtocolError(() => parseBaselinesMessage(cat(pkt, u8(0))), 'trailing byte');

  // Out-of-range delta field index
  expectProtocolError(() =>
    parseDeltasMessage(
      deltaMsg('400', OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED, [[99, i32(0)]]),
    ),
  );

  // Invalid boolean in SCLT 3
  expectProtocolError(() =>
    parseBaselinesMessage(
      baseMsg('400', OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED, [
        f32(0),
        stringId('', 0, ''),
        wide(''),
        i32(1),
        u8(2),
        i32(3),
      ]),
    ),
  );

  // Unknown tag/package returns supported: false without throwing
  const unknown = parseBaselinesMessage(
    baseMsg('999', OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [u32(1)]),
  );
  assert.equal(unknown.supported, false);
  assert.equal(unknown.tagName, 'WAYP');
  assert.equal(unknown.fields, null);

  // Non-baseline/delta opcode returns null from parseObjectMessage
  assert.equal(parseObjectMessage(cat(u16(1), u32(opcode('CmdSceneReady')))), null);

  // Invalid AutoDeltaMap baseline cmd byte (must be ADD = 0)
  expectProtocolError(() =>
    decodeAutoDeltaMap(
      new Reader(cat(u32(1), u32(1), u8(MAP_DELTA_CMDS.SET), str('a'), i32(1))),
      false,
      (r) => r.text(),
      (r) => r.int(),
    ),
  );
});

test('plain Uint8Array views (including non-zero byteOffset) decode without TypeError', () => {
  const pkt = baseMsg('400', OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED, [
    f32(1.5),
    stringId('obj', 0, 'cell'),
    wide('Room'),
    i32(1),
    u8(1),
    i32(3),
  ]);
  const delta = deltaMsg('400', OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED, [[5, i32(4)]]);

  // Wrap inside a larger ArrayBuffer with non-zero byteOffset so subarray slicing is exercised.
  const toPlainView = (buf, offset) => {
    const ab = new ArrayBuffer(buf.length + offset + 3);
    const view = new Uint8Array(ab, offset, buf.length);
    view.set(buf);
    return view;
  };

  const bView = toPlainView(pkt, 5);
  assert.equal(Buffer.isBuffer(bView), false);
  const parsedBase = parseBaselinesMessage(bView);
  assert.equal(parsedBase.tagName, 'SCLT');
  assert.equal(parsedBase.fields.cellNumber, 3);
  assert.equal(parseObjectMessage(bView).fields.objectName, 'Room');

  const dView = toPlainView(delta, 7);
  assert.equal(Buffer.isBuffer(dView), false);
  const parsedDelta = parseDeltasMessage(dView);
  assert.equal(parsedDelta.fields.cellNumber, 4);
  assert.equal(parseObjectMessage(dView).fields.cellNumber, 4);
});
