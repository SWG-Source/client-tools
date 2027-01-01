import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  SHIP_OBJECT_TAGS,
  BASELINE_PACKAGE_IDS,
  MAP_DELTA_CMDS,
  SET_DELTA_CMDS,
  SHIP_OBJECT_SCHEMAS,
  parseShipBaselinesMessage,
  parseShipDeltasMessage,
  parseShipObjectMessage,
} from '../lib/parity/object-baselines-ship.js';

class Writer {
  chunks = [];
  byte(v) {
    this.chunks.push(Buffer.from([v & 0xff]));
    return this;
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v);
    this.chunks.push(b);
    return this;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0);
    this.chunks.push(b);
    return this;
  }
  i32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v);
    this.chunks.push(b);
    return this;
  }
  f32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatLE(v);
    this.chunks.push(b);
    return this;
  }
  id(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64LE(BigInt(v));
    this.chunks.push(b);
    return this;
  }
  text(s) {
    const bytes = Buffer.from(s, 'utf8');
    this.u16(bytes.length);
    this.chunks.push(bytes);
    return this;
  }
  wide(s) {
    const bytes = Buffer.from(s, 'utf16le');
    this.u32(bytes.length / 2);
    this.chunks.push(bytes);
    return this;
  }
  stringId(table, text, idx = 0) {
    return this.text(table).u32(idx).text(text);
  }
  emptyMap() {
    return this.u32(0).u32(0);
  }
  emptySet() {
    return this.u32(0).u32(0);
  }
  bitArray(numBits, bytes = []) {
    return this.i32(bytes.length).i32(numBits).raw(Buffer.from(bytes));
  }
  raw(buf) {
    this.chunks.push(buf);
    return this;
  }
  build() {
    return Buffer.concat(this.chunks);
  }
}

function wrapEnvelope(msgName, targetId, wireTag, packageId, payload) {
  return new Writer()
    .u16(5)
    .u32(opcode(msgName))
    .id(targetId)
    .raw(Buffer.from(wireTag, 'ascii'))
    .byte(packageId)
    .u32(payload.length)
    .raw(payload)
    .build();
}

function wrapBaseline(targetId, wireTag, packageId, fieldCount, fieldsPayload) {
  const payload = new Writer().u16(fieldCount).raw(fieldsPayload).build();
  return wrapEnvelope('BaselinesMessage', targetId, wireTag, packageId, payload);
}

function writeClientPkg3(w) {
  return w.f32(1.5).stringId('space_n', 'xwing', 9).wide('Red Five').i32(1);
}

function writeClientPkg6(w) {
  return w.u32(7).stringId('space_d', 'xwing_desc', 0);
}

function writeTangiblePkg3(w) {
  writeClientPkg3(w);
  return w
    .u32(0x11223344) // pvpFactionId
    .i32(1) // pvpType
    .text('cust') // appearanceData
    .emptySet() // components
    .i32(0) // condition
    .i32(1) // count
    .i32(10) // damageTaken
    .i32(100) // maxHitPoints
    .byte(1); // visible
}

function writeTangiblePkg6(w) {
  writeClientPkg6(w);
  return w
    .byte(0) // inCombat
    .emptySet() // passiveRevealPlayerCharacter
    .u32(0) // mapColorOverride
    .emptySet() // accessList
    .emptySet() // guildAccessList
    .emptyMap(); // effectsMap
}

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function assertAllTruncationsFail(parser, packet, label) {
  for (let len = 0; len < packet.length; len += 1) {
    assertProtocolError(
      () => parser(packet.subarray(0, len)),
      `${label}: truncation at ${len}/${packet.length} must throw`,
    );
  }
  assertProtocolError(
    () => parser(Buffer.concat([packet, Buffer.from([0x00])])),
    `${label}: trailing byte must throw`,
  );
}

test('SHIP_OBJECT_TAGS and schema field counts match C++ registrations', () => {
  assert.deepEqual(SHIP_OBJECT_TAGS, {
    SHIP: 'PIHS',
    RCNO: 'ONCR',
    FCYT: 'TYCF',
    VEHO: 'OHEV',
    STAO: 'OATS',
  });
  assert.equal(SHIP_OBJECT_SCHEMAS.SHIP[1].length, 41);
  assert.equal(SHIP_OBJECT_SCHEMAS.SHIP[3].length, 24);
  assert.equal(SHIP_OBJECT_SCHEMAS.SHIP[4].length, 6);
  assert.equal(SHIP_OBJECT_SCHEMAS.SHIP[6].length, 29);
  assert.equal(SHIP_OBJECT_SCHEMAS.RCNO[3].length, 15);
  assert.equal(SHIP_OBJECT_SCHEMAS.RCNO[6].length, 12);
  assert.equal(SHIP_OBJECT_SCHEMAS.FCYT[3].length, 13);
  assert.equal(SHIP_OBJECT_SCHEMAS.VEHO[6].length, 8);
  assert.equal(SHIP_OBJECT_SCHEMAS.STAO[3].length, 4);
  assert.equal(SHIP_OBJECT_SCHEMAS.STAO[6].length, 2);
});

test('decodes SHIP baselines 1, 3, 4, and 6 accurately', () => {
  // SHIP 1
  const p1 = new Writer().i32(500).i32(250);
  // 15 packed maps (6 component + 9 weapon)
  p1.u32(1).u32(1).byte(MAP_DELTA_CMDS.ADD).i32(2).f32(1.25); // componentEfficiencyGeneral
  for (let i = 0; i < 14; i += 1) p1.emptyMap();
  // 20 floats
  for (let i = 0; i < 20; i += 1) p1.f32(i + 0.5);
  // droid PCD, cargo max, cargo cur, cargo map
  p1.id('777').i32(100).i32(12).u32(1).u32(1).byte(MAP_DELTA_CMDS.ADD).id('888').i32(12);
  const ship1Pkt = wrapBaseline('1001', 'PIHS', 1, 41, p1.build());
  const ship1 = parseShipBaselinesMessage(ship1Pkt);
  assert.equal(ship1.decoded, true);
  assert.equal(ship1.objectType, 'SHIP');
  assert.equal(ship1.fields.componentEfficiencyGeneral.entries[0].value, 1.25);
  assert.equal(ship1.fields.chassisComponentMassMaximum, 0.5);
  assert.equal(ship1.fields.droidInterfaceCommandSpeed, 19.5);
  assert.equal(ship1.fields.installedDroidControlDevice, '777');
  assert.equal(ship1.fields.cargoHoldContents.entries[0].key, '888');
  assertAllTruncationsFail(parseShipBaselinesMessage, ship1Pkt, 'SHIP1');

  // SHIP 3
  const p3 = new Writer();
  writeTangiblePkg3(p3);
  p3.f32(0.75).f32(1000).f32(1500).u32(0xabcd);
  for (let i = 0; i < 5; i += 1) p3.emptyMap();
  p3.f32(400).f32(300);
  const ship3Pkt = wrapBaseline('1001', 'PIHS', 3, 24, p3.build());
  const ship3 = parseShipObjectMessage(ship3Pkt);
  assert.equal(ship3.fields.slideDampener, 0.75);
  assert.equal(ship3.fields.chassisType, 0xabcd);
  assert.equal(ship3.fields.shieldHitpointsBackMaximum, 300);
  assertAllTruncationsFail(parseShipBaselinesMessage, ship3Pkt, 'SHIP3');

  // SHIP 4
  const p4 = new Writer()
    .f32(55.5)
    .f32(1.0)
    .f32(200)
    .f32(75)
    .emptyMap()
    .u32(1).u32(1).byte(MAP_DELTA_CMDS.ADD).id('888').wide('Tatooine Steel').text('steel');
  const ship4Pkt = wrapBaseline('1001', 'PIHS', 4, 6, p4.build());
  const ship4 = parseShipBaselinesMessage(ship4Pkt);
  assert.equal(ship4.fields.chassisComponentMassCurrent, 55.5);
  assert.deepEqual(ship4.fields.cargoHoldContentsResourceTypeInfo.entries[0], {
    key: '888',
    value: { first: 'Tatooine Steel', second: 'steel' },
  });
  assertAllTruncationsFail(parseShipBaselinesMessage, ship4Pkt, 'SHIP4');

  // SHIP 6
  const p6 = new Writer();
  writeTangiblePkg6(p6);
  p6.u16(42);
  for (let i = 0; i < 9; i += 1) p6.f32(i + 1);
  p6.id('2222').i32(3).bitArray(9, [0x01, 0x01]);
  p6.u32(1).u32(1).byte(MAP_DELTA_CMDS.ADD).i32(1).u32(0x12345678);
  p6.text('Red').text('xwing').text('elite').text('rebel').f32(250).f32(175).i32(99);
  const ship6Pkt = wrapBaseline('1001', 'PIHS', 6, 29, p6.build());
  const ship6 = parseShipBaselinesMessage(ship6Pkt);
  assert.equal(ship6.fields.shipId, 42);
  assert.equal(ship6.fields.pilotLookAtTarget, '2222');
  assert.equal(ship6.fields.targetableSlotBitfield.numBits, 9);
  assert.equal(ship6.fields.componentCrc.entries[0].value, 0x12345678);
  assert.equal(ship6.fields.wingName, 'Red');
  assert.equal(ship6.fields.guildId, 99);
  assertAllTruncationsFail(parseShipBaselinesMessage, ship6Pkt, 'SHIP6');
});

test('decodes RCNO, STAO, FCYT, and VEHO baselines and SHIP deltas', () => {
  const rcno3P = new Writer();
  writeTangiblePkg3(rcno3P).i32(50000).id('3333');
  const rcno3Pkt = wrapBaseline('2001', 'ONCR', 3, 15, rcno3P.build());
  const rcno3 = parseShipBaselinesMessage(rcno3Pkt);
  assert.equal(rcno3.fields.quantity, 50000);
  assert.equal(rcno3.fields.resourceType, '3333');
  assertAllTruncationsFail(parseShipBaselinesMessage, rcno3Pkt, 'RCNO3');

  const rcno6P = new Writer();
  writeTangiblePkg6(rcno6P).i32(100000).text('metal').wide('Doonium').stringId('res_n', 'doonium', 5);
  const rcno6Pkt = wrapBaseline('2001', 'ONCR', 6, 12, rcno6P.build());
  const rcno6 = parseShipBaselinesMessage(rcno6Pkt);
  assert.equal(rcno6.fields.maxQuantity, 100000);
  assert.equal(rcno6.fields.parentName, 'metal');
  assert.equal(rcno6.fields.resourceName, 'Doonium');
  assert.equal(rcno6.fields.resourceNameId.textIndex, 0);
  assert.equal(rcno6.fields.resourceNameId.wireTextIndex, 5);

  const stao3P = new Writer();
  writeClientPkg3(stao3P);
  const stao3 = parseShipBaselinesMessage(
    wrapBaseline('3001', 'OATS', 3, 4, stao3P.build()),
  );
  assert.equal(stao3.objectType, 'STAO');
  assert.equal(stao3.fields.objectName, 'Red Five');

  // AutoDeltaPackedMap delta MUST use cmd=ADD (0); SET (2) must throw
  const goodDeltaPayload = new Writer()
    .u16(2)
    .u16(13).f32(0.5) // slideDampener
    .u16(21).u32(1).u32(2).byte(MAP_DELTA_CMDS.ADD).i32(3).i32(7) // componentFlags (packed map)
    .build();
  const deltaPkt = wrapEnvelope('DeltasMessage', '1001', 'PIHS', BASELINE_PACKAGE_IDS.SHARED, goodDeltaPayload);
  const delta = parseShipDeltasMessage(deltaPkt);
  assert.equal(delta.decoded, true);
  assert.equal(delta.updates[0].name, 'slideDampener');
  assert.equal(delta.updates[1].kind, 'packedMap');
  assert.equal(delta.updates[1].value.entries[0].value, 7);
  assertAllTruncationsFail(parseShipDeltasMessage, deltaPkt, 'SHIP3-delta');

  const badPackedDeltaPayload = new Writer()
    .u16(1)
    .u16(21).u32(1).u32(2).byte(MAP_DELTA_CMDS.SET).i32(3).i32(7)
    .build();
  assertProtocolError(
    () => parseShipDeltasMessage(wrapEnvelope('DeltasMessage', '1001', 'PIHS', 3, badPackedDeltaPayload)),
    'AutoDeltaPackedMap delta with cmd=SET must throw',
  );

  // Regular AutoDeltaMap (SHIP6 componentCrc idx 21) allows ERASE
  const mapDeltaPayload = new Writer()
    .u16(2)
    .u16(21).u32(1).u32(5).byte(MAP_DELTA_CMDS.ERASE).i32(1).u32(0)
    .u16(28).i32(555)
    .build();
  const mapDelta = parseShipDeltasMessage(wrapEnvelope('DeltasMessage', '1001', 'PIHS', 6, mapDeltaPayload));
  assert.equal(mapDelta.updates[0].value.commands[0].cmd, MAP_DELTA_CMDS.ERASE);

  // Regular AutoDeltaSet delta (TANO3 components idx 7) supports CLEAR
  const setDeltaPayload = new Writer()
    .u16(1)
    .u16(7).u32(1).u32(1).byte(SET_DELTA_CMDS.CLEAR)
    .build();
  const setDelta = parseShipDeltasMessage(wrapEnvelope('DeltasMessage', '1001', 'TYCF', 3, setDeltaPayload));
  assert.equal(setDelta.updates[0].value.commands[0].cmd, SET_DELTA_CMDS.CLEAR);

  // Unknown tag passes envelope through undecoded
  const unknown = parseShipBaselinesMessage(wrapEnvelope('BaselinesMessage', '1', 'XXXX', 3, Buffer.alloc(2)));
  assert.equal(unknown.decoded, false);
  assert.equal(unknown.objectType, null);

  // Unrelated opcode returns null
  assert.equal(parseShipObjectMessage(new Writer().u16(1).u32(opcode('LogoutMessage')).build()), null);
});

test('handles plain Uint8Array views and deterministic fuzzing cleanly', () => {
  const payload = new Writer().i32(1).i32(2).build();
  const pkt = wrapBaseline('1', 'OATS', 1, 2, payload);
  const view = new Uint8Array(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  assert.equal(parseShipObjectMessage(view).fields.bankBalance, 1);

  let seed = 0xc0ffee11;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 24) & 0xff;
  };
  const tags = Object.values(SHIP_OBJECT_TAGS);
  const pkgs = [1, 3, 4, 6];
  for (let i = 0; i < 400; i += 1) {
    const inner = Buffer.alloc(i % 48);
    for (let j = 0; j < inner.length; j += 1) inner[j] = nextByte();
    const msg = i % 2 === 0 ? 'BaselinesMessage' : 'DeltasMessage';
    const raw = wrapEnvelope(msg, String(i), tags[i % tags.length], pkgs[i % pkgs.length], inner);
    try {
      parseShipObjectMessage(raw);
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
});

test('strict readBoolean rejects >1 and readBitArray matches BitArray.cpp empty/padded rules', () => {
  // TANO3/VEHO3 field index 12 is visible (boolean).
  const badBoolPayload = new Writer().u16(1).u16(12).byte(2).build();
  assertProtocolError(
    () => parseShipDeltasMessage(wrapEnvelope('DeltasMessage', '1', 'OHEV', 3, badBoolPayload)),
    'boolean byte 2 must throw',
  );
  const badBool255 = new Writer().u16(1).u16(12).byte(255).build();
  assertProtocolError(
    () => parseShipDeltasMessage(wrapEnvelope('DeltasMessage', '1', 'OHEV', 3, badBool255)),
    'boolean byte 255 must throw',
  );

  // SHIP6 field index 20 is targetableSlotBitfield (BitArray).
  // Either numBytes=0 or numBits=0 clears to empty without reading bytes (BitArray.cpp:353-357).
  const emptyBitsPayload = new Writer().u16(1).u16(20).i32(0).i32(8).build();
  const emptyBits = parseShipDeltasMessage(wrapEnvelope('DeltasMessage', '1', 'PIHS', 6, emptyBitsPayload));
  assert.deepEqual(emptyBits.updates[0].value, { numBytes: 0, numBits: 0, bytes: new Uint8Array(0) });

  // Padded numBytes > ceil(numBits / 8) is accepted per BitArray.cpp:360-381.
  const paddedPayload = new Writer().u16(1).u16(20).i32(3).i32(5).byte(0x1f).byte(0x00).byte(0x00).build();
  const padded = parseShipDeltasMessage(wrapEnvelope('DeltasMessage', '1', 'PIHS', 6, paddedPayload));
  assert.equal(padded.updates[0].value.numBytes, 3);
  assert.equal(padded.updates[0].value.numBits, 5);
  assert.deepEqual([...padded.updates[0].value.bytes], [0x1f, 0x00, 0x00]);

  // Undersized numBytes < ceil(numBits / 8) must throw.
  const shortPayload = new Writer().u16(1).u16(20).i32(1).i32(9).byte(0xff).build();
  assertProtocolError(
    () => parseShipDeltasMessage(wrapEnvelope('DeltasMessage', '1', 'PIHS', 6, shortPayload)),
    'undersized BitArray must throw',
  );
});
