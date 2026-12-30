import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  CHARACTER_MESSAGE_NAMES,
  CHARACTER_OPCODES,
  DELETE_CHARACTER_RESULT,
  parseCharacterMessage,
  parseCharacterSheetResponseMessage,
  parseCharacterSheetResponseResLoc,
  parseFactionResponseMessage,
  parseCollectionServerFirstListResponse,
  parseEditAppearanceMessage,
  parseEditStatsMessage,
  parseDeleteCharacterReplyMessage,
  parseCharacterNameChanged,
  parseCharacterChangedNormal,
  parseCharacterChangedUnlocked,
  parsePlayerMoneyResponse,
  CharacterStateStore,
} from '../lib/parity/character-messages.js';

class Writer {
  chunks = [];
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
  vector(x, y, z) {
    return this.f32(x).f32(y).f32(z);
  }
  text(s) {
    const bytes = Buffer.from(s, 'utf8');
    if (bytes.length < 65535) {
      this.u16(bytes.length);
    } else {
      this.u16(65535).u32(bytes.length);
    }
    this.chunks.push(bytes);
    return this;
  }
  wide(s) {
    const bytes = Buffer.from(s, 'utf16le');
    this.u32(bytes.length / 2);
    this.chunks.push(bytes);
    return this;
  }
  header(name, memberCount) {
    return this.u16(memberCount).u32(opcode(name));
  }
  build() {
    return Buffer.concat(this.chunks);
  }
}

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function assertAllTruncationsFail(parser, packet, label) {
  for (let len = 0; len < packet.length; len++) {
    assertProtocolError(
      () => parser(packet.subarray(0, len)),
      `${label}: truncation at byte ${len}/${packet.length} must throw`,
    );
  }
}

function assertTrailingByteFails(parser, packet, label) {
  const extended = Buffer.concat([packet, Buffer.from([0x00])]);
  assertProtocolError(() => parser(extended), `${label}: trailing byte must throw`);
}

function assertWrongMemberCountFails(parser, packet, label) {
  for (const delta of [-1, 1]) {
    const bad = Buffer.from(packet);
    bad.writeUInt16LE((bad.readUInt16LE(0) + delta) & 0xffff, 0);
    assertProtocolError(() => parser(bad), `${label}: memberCount ${delta > 0 ? '+1' : '-1'} must throw`);
  }
}

function makeCharacterSheetPacket() {
  return new Writer()
    .header('CharacterSheetResponseMessage', 12)
    .i32(1700000000)
    .i32(123456)
    .vector(12.5, 4.25, -3512.75)
    .text('tatooine')
    .vector(-100, 12, 200)
    .text('naboo')
    .vector(300.5, 20, -400.25)
    .text('corellia')
    .text('Coronet')
    .wide('Aayla Secura')
    .i32(7)
    .build();
}

function makeResLocPacket(residenceLoc = 'tatooine 3520 5 -4801', citizensOf = 'Mos Eisley') {
  return new Writer()
    .header('CharacterSheetResponseResLoc', 2)
    .text(residenceLoc)
    .text(citizensOf)
    .build();
}

function makeFactionPacket(names = ['jabba', 'tusken_raider'], values = [250.5, -5000]) {
  const w = new Writer()
    .header('FactionResponseMessage', 6)
    .i32(1500)
    .i32(-250)
    .i32(42)
    .u32(names.length);
  for (const name of names) w.text(name);
  w.u32(values.length);
  for (const value of values) w.f32(value);
  return w.build();
}

function makeCollectionServerFirstPacket(entries = [
  { claimTime: 1710000000, collectionName: 'col_krayt_hunter', claimantId: '100000000001', claimantName: 'Luke' },
  { claimTime: 1710003600, collectionName: 'col_rancor_tamer', claimantId: '100000000002', claimantName: 'Leia' },
]) {
  const w = new Writer()
    .header('CollectionServerFirstListResponse', 2)
    .text('v1.2.3')
    .i32(entries.length);
  for (const e of entries) {
    w.i32(e.claimTime).text(e.collectionName).id(e.claimantId).wide(e.claimantName);
  }
  return w.build();
}

function makeEditAppearancePacket(targetId = '9876543210123') {
  return new Writer().header('EditAppearanceMessage', 2).id(targetId).build();
}

function makeEditStatsPacket(targetId = '1234567890987') {
  return new Writer().header('EditStatsMessage', 2).id(targetId).build();
}

function makeDeleteReplyPacket(resultCode = DELETE_CHARACTER_RESULT.rc_OK) {
  return new Writer().header('DeleteCharacterReplyMessage', 2).i32(resultCode).build();
}

function makeCharacterNameChangedPacket(clusterName = 'Basilisk', characterId = '4242424242', newName = 'Obi-Wan Kenobi') {
  return new Writer()
    .header('CharacterNameChanged', 2)
    .text(clusterName)
    .id(characterId)
    .wide(newName)
    .build();
}

function makeCharacterChangedNormalPacket(clusterName = 'Basilisk', characterId = '4242424242') {
  return new Writer()
    .header('CharacterChangedNormal', 2)
    .text(clusterName)
    .id(characterId)
    .build();
}

function makeCharacterChangedUnlockedPacket(clusterName = 'Basilisk', characterId = '4242424242') {
  return new Writer()
    .header('CharacterChangedUnlocked', 2)
    .text(clusterName)
    .id(characterId)
    .build();
}

function makePlayerMoneyPacket(cash = 12345, bank = 987654321) {
  return new Writer()
    .header('PlayerMoneyResponse', 3)
    .i32(cash)
    .i32(bank)
    .build();
}

test('CHARACTER_MESSAGE_NAMES and CHARACTER_OPCODES expose all 11 messages', () => {
  assert.equal(CHARACTER_MESSAGE_NAMES.length, 11);
  assert.equal(Object.isFrozen(CHARACTER_MESSAGE_NAMES), true);
  assert.equal(Object.isFrozen(CHARACTER_OPCODES), true);
  const uniqueOpcodes = new Set(Object.values(CHARACTER_OPCODES));
  assert.equal(uniqueOpcodes.size, 11);
  for (const name of CHARACTER_MESSAGE_NAMES) {
    assert.equal(CHARACTER_OPCODES[name], opcode(name));
  }
});

test('decodes CharacterSheetResponseMessage accurately including Uint8Array input', () => {
  const pkt = makeCharacterSheetPacket();
  const view = new Uint8Array(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  const msg = parseCharacterSheetResponseMessage(view);
  assert.deepEqual(msg, {
    type: 'CharacterSheetResponseMessage',
    opcode: CHARACTER_OPCODES.CharacterSheetResponseMessage,
    bornDate: 1700000000,
    played: 123456,
    bindLoc: { x: 12.5, y: 4.25, z: -3512.75 },
    bindPlanet: 'tatooine',
    bankLoc: { x: -100, y: 12, z: 200 },
    bankPlanet: 'naboo',
    residenceLoc: { x: 300.5, y: 20, z: -400.25 },
    residencePlanet: 'corellia',
    citizensOf: 'Coronet',
    spouseName: 'Aayla Secura',
    lotsUsed: 7,
  });
  assert.deepEqual(parseCharacterMessage(pkt), msg);
  assertAllTruncationsFail(parseCharacterSheetResponseMessage, pkt, 'CharacterSheetResponseMessage');
  assertTrailingByteFails(parseCharacterSheetResponseMessage, pkt, 'CharacterSheetResponseMessage');
  assertWrongMemberCountFails(parseCharacterSheetResponseMessage, pkt, 'CharacterSheetResponseMessage');
});

test('decodes CharacterSheetResponseMessage with extended string length (>=65535)', () => {
  const longCity = 'C'.repeat(65535);
  const pkt = new Writer()
    .header('CharacterSheetResponseMessage', 12)
    .i32(1)
    .i32(2)
    .vector(0, 0, 0)
    .text('tatooine')
    .vector(0, 0, 0)
    .text('tatooine')
    .vector(0, 0, 0)
    .text('tatooine')
    .text(longCity)
    .wide('')
    .i32(0)
    .build();
  const msg = parseCharacterSheetResponseMessage(pkt);
  assert.equal(msg.citizensOf.length, 65535);
  assert.equal(msg.spouseName, '');
});

test('decodes CharacterSheetResponseResLoc with valid, empty, and malformed strings', () => {
  const pkt = makeResLocPacket();
  assert.deepEqual(parseCharacterSheetResponseResLoc(pkt), {
    type: 'CharacterSheetResponseResLoc',
    opcode: CHARACTER_OPCODES.CharacterSheetResponseResLoc,
    residenceLoc: 'tatooine 3520 5 -4801',
    citizensOf: 'Mos Eisley',
    parsedResidence: { planet: 'tatooine', x: 3520, y: 5, z: -4801 },
  });
  assertAllTruncationsFail(parseCharacterSheetResponseResLoc, pkt, 'CharacterSheetResponseResLoc');
  assertTrailingByteFails(parseCharacterSheetResponseResLoc, pkt, 'CharacterSheetResponseResLoc');
  assertWrongMemberCountFails(parseCharacterSheetResponseResLoc, pkt, 'CharacterSheetResponseResLoc');

  assert.equal(parseCharacterSheetResponseResLoc(makeResLocPacket('', '')).parsedResidence, null);
  assert.equal(parseCharacterSheetResponseResLoc(makeResLocPacket('not valid', 'City')).parsedResidence, null);
  assert.equal(parseCharacterSheetResponseResLoc(makeResLocPacket('a'.repeat(100) + ' 1 2 3', '')).parsedResidence, null);
  assert.equal(parseCharacterSheetResponseResLoc(makeResLocPacket('naboo 9999999999 0 0', '')).parsedResidence, null);
});

test('decodes FactionResponseMessage including empty and mismatched-length arrays', () => {
  const pkt = makeFactionPacket();
  assert.deepEqual(parseFactionResponseMessage(pkt), {
    type: 'FactionResponseMessage',
    opcode: CHARACTER_OPCODES.FactionResponseMessage,
    rebel: 1500,
    imperial: -250,
    criminal: 42,
    npcFactionNames: ['jabba', 'tusken_raider'],
    npcFactionValues: [250.5, -5000],
    npcFactions: [
      { name: 'jabba', value: 250.5 },
      { name: 'tusken_raider', value: -5000 },
    ],
  });
  assertAllTruncationsFail(parseFactionResponseMessage, pkt, 'FactionResponseMessage');
  assertTrailingByteFails(parseFactionResponseMessage, pkt, 'FactionResponseMessage');
  assertWrongMemberCountFails(parseFactionResponseMessage, pkt, 'FactionResponseMessage');

  const empty = parseFactionResponseMessage(makeFactionPacket([], []));
  assert.deepEqual(empty.npcFactions, []);

  const mismatch = parseFactionResponseMessage(makeFactionPacket(['jabba'], [10, 20]));
  assert.equal(mismatch.npcFactions, null);
  assert.deepEqual(mismatch.npcFactionNames, ['jabba']);
  assert.deepEqual(mismatch.npcFactionValues, [10, 20]);

  const nanFloat = makeFactionPacket(['bad'], [Number.NaN]);
  assertProtocolError(() => parseFactionResponseMessage(nanFloat), 'NaN faction float must throw');

  const infFloat = makeFactionPacket(['bad'], [Number.POSITIVE_INFINITY]);
  assertProtocolError(() => parseFactionResponseMessage(infFloat), 'Infinity faction float must throw');

  const hugeCount = new Writer()
    .header('FactionResponseMessage', 6)
    .i32(0).i32(0).i32(0)
    .u32(1025)
    .u32(0)
    .build();
  assertProtocolError(() => parseFactionResponseMessage(hugeCount), 'oversized faction name array must throw');
});

test('decodes CollectionServerFirstListResponse and rejects negative/oversized counts', () => {
  const pkt = makeCollectionServerFirstPacket();
  assert.deepEqual(parseCollectionServerFirstListResponse(pkt), {
    type: 'CollectionServerFirstListResponse',
    opcode: CHARACTER_OPCODES.CollectionServerFirstListResponse,
    version: 'v1.2.3',
    entries: [
      { claimTime: 1710000000, collectionName: 'col_krayt_hunter', claimantId: '100000000001', claimantName: 'Luke' },
      { claimTime: 1710003600, collectionName: 'col_rancor_tamer', claimantId: '100000000002', claimantName: 'Leia' },
    ],
  });
  assertAllTruncationsFail(parseCollectionServerFirstListResponse, pkt, 'CollectionServerFirstListResponse');
  assertTrailingByteFails(parseCollectionServerFirstListResponse, pkt, 'CollectionServerFirstListResponse');
  assertWrongMemberCountFails(parseCollectionServerFirstListResponse, pkt, 'CollectionServerFirstListResponse');

  const empty = parseCollectionServerFirstListResponse(makeCollectionServerFirstPacket([]));
  assert.deepEqual(empty.entries, []);

  const neg = new Writer().header('CollectionServerFirstListResponse', 2).text('v1').i32(-1).build();
  assertProtocolError(() => parseCollectionServerFirstListResponse(neg), 'negative set count must throw');

  const huge = new Writer().header('CollectionServerFirstListResponse', 2).text('v1').i32(4097).build();
  assertProtocolError(() => parseCollectionServerFirstListResponse(huge), 'oversized set count must throw');

  const inflated = new Writer().header('CollectionServerFirstListResponse', 2).text('v1').i32(50).build();
  assertProtocolError(() => parseCollectionServerFirstListResponse(inflated), 'set count exceeding remaining bytes must throw');
});

test('decodes EditAppearanceMessage, EditStatsMessage, and PlayerMoneyResponse', () => {
  const ea = makeEditAppearancePacket('9223372036854775807');
  assert.deepEqual(parseEditAppearanceMessage(ea), {
    type: 'EditAppearanceMessage',
    opcode: CHARACTER_OPCODES.EditAppearanceMessage,
    targetId: '9223372036854775807',
  });
  assertAllTruncationsFail(parseEditAppearanceMessage, ea, 'EditAppearanceMessage');
  assertTrailingByteFails(parseEditAppearanceMessage, ea, 'EditAppearanceMessage');
  assertWrongMemberCountFails(parseEditAppearanceMessage, ea, 'EditAppearanceMessage');

  const es = makeEditStatsPacket('-1');
  assert.deepEqual(parseEditStatsMessage(es), {
    type: 'EditStatsMessage',
    opcode: CHARACTER_OPCODES.EditStatsMessage,
    targetId: '-1',
  });
  assertAllTruncationsFail(parseEditStatsMessage, es, 'EditStatsMessage');
  assertTrailingByteFails(parseEditStatsMessage, es, 'EditStatsMessage');
  assertWrongMemberCountFails(parseEditStatsMessage, es, 'EditStatsMessage');

  const pm = makePlayerMoneyPacket(0, -5);
  assert.deepEqual(parsePlayerMoneyResponse(pm), {
    type: 'PlayerMoneyResponse',
    opcode: CHARACTER_OPCODES.PlayerMoneyResponse,
    cash: 0,
    bank: -5,
  });
  assertAllTruncationsFail(parsePlayerMoneyResponse, pm, 'PlayerMoneyResponse');
  assertTrailingByteFails(parsePlayerMoneyResponse, pm, 'PlayerMoneyResponse');
  assertWrongMemberCountFails(parsePlayerMoneyResponse, pm, 'PlayerMoneyResponse');
});

test('decodes DeleteCharacterReplyMessage for all known and unknown result codes', () => {
  const expected = [
    [DELETE_CHARACTER_RESULT.rc_OK, 'rc_OK', true],
    [DELETE_CHARACTER_RESULT.rc_ALREADY_IN_PROGRESS, 'rc_ALREADY_IN_PROGRESS', false],
    [DELETE_CHARACTER_RESULT.rc_CLUSTER_DOWN, 'rc_CLUSTER_DOWN', false],
    [99, 'Unknown', false],
    [-1, 'Unknown', false],
  ];
  for (const [code, resultName, ok] of expected) {
    const pkt = makeDeleteReplyPacket(code);
    assert.deepEqual(parseDeleteCharacterReplyMessage(pkt), {
      type: 'DeleteCharacterReplyMessage',
      opcode: CHARACTER_OPCODES.DeleteCharacterReplyMessage,
      resultCode: code,
      resultName,
      ok,
    });
  }
  const sample = makeDeleteReplyPacket(0);
  assertAllTruncationsFail(parseDeleteCharacterReplyMessage, sample, 'DeleteCharacterReplyMessage');
  assertTrailingByteFails(parseDeleteCharacterReplyMessage, sample, 'DeleteCharacterReplyMessage');
  assertWrongMemberCountFails(parseDeleteCharacterReplyMessage, sample, 'DeleteCharacterReplyMessage');
});

test('decodes CharacterNameChanged, CharacterChangedNormal, and CharacterChangedUnlocked', () => {
  const renamed = makeCharacterNameChangedPacket('Ahazi', '7777777777', 'Mara Jade');
  assert.deepEqual(parseCharacterNameChanged(renamed), {
    type: 'CharacterNameChanged',
    opcode: CHARACTER_OPCODES.CharacterNameChanged,
    clusterName: 'Ahazi',
    characterId: '7777777777',
    newName: 'Mara Jade',
  });
  assertAllTruncationsFail(parseCharacterNameChanged, renamed, 'CharacterNameChanged');
  assertTrailingByteFails(parseCharacterNameChanged, renamed, 'CharacterNameChanged');
  assertWrongMemberCountFails(parseCharacterNameChanged, renamed, 'CharacterNameChanged');

  const normal = makeCharacterChangedNormalPacket('Ahazi', '7777777777');
  assert.deepEqual(parseCharacterChangedNormal(normal), {
    type: 'CharacterChangedNormal',
    opcode: CHARACTER_OPCODES.CharacterChangedNormal,
    clusterName: 'Ahazi',
    characterId: '7777777777',
  });
  assertAllTruncationsFail(parseCharacterChangedNormal, normal, 'CharacterChangedNormal');
  assertTrailingByteFails(parseCharacterChangedNormal, normal, 'CharacterChangedNormal');
  assertWrongMemberCountFails(parseCharacterChangedNormal, normal, 'CharacterChangedNormal');

  const unlocked = makeCharacterChangedUnlockedPacket('Ahazi', '7777777777');
  assert.deepEqual(parseCharacterChangedUnlocked(unlocked), {
    type: 'CharacterChangedUnlocked',
    opcode: CHARACTER_OPCODES.CharacterChangedUnlocked,
    clusterName: 'Ahazi',
    characterId: '7777777777',
  });
  assertAllTruncationsFail(parseCharacterChangedUnlocked, unlocked, 'CharacterChangedUnlocked');
  assertTrailingByteFails(parseCharacterChangedUnlocked, unlocked, 'CharacterChangedUnlocked');
  assertWrongMemberCountFails(parseCharacterChangedUnlocked, unlocked, 'CharacterChangedUnlocked');
});

test('parseCharacterMessage returns null for unknown opcodes and rejects bad inputs', () => {
  const unknown = new Writer().header('SomeOtherMessage', 1).build();
  assert.equal(parseCharacterMessage(unknown), null);
  assertProtocolError(() => parseCharacterMessage(null), 'null must throw');
  assertProtocolError(() => parseCharacterMessage('not-a-buffer'), 'string must throw');
  assertProtocolError(() => parseCharacterMessage(Buffer.alloc(5)), 'short header must throw');
  assertProtocolError(
    () => parseEditStatsMessage(makeEditAppearancePacket()),
    'wrong opcode must throw in individual parser',
  );
});

test('CharacterStateStore applies all 11 messages cleanly and isolates snapshots', () => {
  const store = new CharacterStateStore();
  assert.equal(store.receive(new Writer().header('UnrelatedPacket', 1).build()), null);
  assert.equal(store.apply(null), false);
  assert.equal(store.apply({ type: 'Unknown' }), false);

  store.receive(makeCharacterSheetPacket());
  store.receive(makeResLocPacket('endor 10 -20 30', 'Smuggler Outpost'));
  store.receive(makeFactionPacket(['__proto__', 'jabba'], [100, 500]));
  assert.equal(store.getFactionStanding('__proto__'), 100);
  assert.equal(store.getFactionStanding('jabba'), 500);

  // Mismatched faction vector keeps prior NPC standings while updating GCW values.
  const mismatch = new Writer()
    .header('FactionResponseMessage', 6)
    .i32(2000).i32(-300).i32(99)
    .u32(1).text('only_one')
    .u32(2).f32(1).f32(2)
    .build();
  store.receive(mismatch);
  assert.equal(store.getFactionStanding('jabba'), 500);
  assert.equal(store.snapshot().factions.rebel, 2000);

  store.receive(makeCollectionServerFirstPacket());
  assert.deepEqual(store.getServerFirst('col_krayt_hunter'), {
    claimTime: 1710000000,
    collectionName: 'col_krayt_hunter',
    claimantId: '100000000001',
    claimantName: 'Luke',
  });
  assert.equal(store.getServerFirst('missing'), null);

  store.receive(makePlayerMoneyPacket(500, 25000));
  store.receive(makeEditAppearancePacket('111'));
  store.receive(makeEditStatsPacket('222'));
  store.receive(makeDeleteReplyPacket(DELETE_CHARACTER_RESULT.rc_CLUSTER_DOWN));
  store.receive(makeCharacterNameChangedPacket('Sunrunner', '55', 'Han'));
  store.receive(makeCharacterChangedUnlockedPacket('Sunrunner', '55'));
  assert.deepEqual(store.getCharacter('Sunrunner', '55'), {
    clusterName: 'Sunrunner',
    characterId: '55',
    name: 'Han',
    characterType: 'Jedi',
  });
  store.receive(makeCharacterChangedNormalPacket('Sunrunner', '55'));
  assert.equal(store.getCharacter('Sunrunner', '55').characterType, 'Normal');

  const snap = store.snapshot();
  assert.deepEqual(snap.sheet.residenceLoc, { x: 10, y: -20, z: 30 });
  assert.equal(snap.sheet.residencePlanet, 'endor');
  assert.equal(snap.sheet.citizensOf, 'Smuggler Outpost');
  assert.deepEqual(snap.money, { cash: 500, bank: 25000 });
  assert.deepEqual(snap.edits, { appearanceTargetId: '111', statsTargetId: '222' });
  assert.deepEqual(snap.lastDeleteReply, {
    resultCode: DELETE_CHARACTER_RESULT.rc_CLUSTER_DOWN,
    resultName: 'rc_CLUSTER_DOWN',
    ok: false,
  });

  // Mutating snapshot must not corrupt store state.
  snap.sheet.residenceLoc.x = 99999;
  snap.money.cash = -1;
  snap.collections.entries[0].collectionName = 'corrupted';
  snap.characters[0].name = 'corrupted';
  assert.equal(store.snapshot().sheet.residenceLoc.x, 10);
  assert.equal(store.snapshot().money.cash, 500);
  assert.equal(store.getServerFirst('col_krayt_hunter').collectionName, 'col_krayt_hunter');
  assert.equal(store.getCharacter('Sunrunner', '55').name, 'Han');

  store.clearEdits();
  assert.deepEqual(store.snapshot().edits, { appearanceTargetId: null, statsTargetId: null });

  store.reset();
  assert.deepEqual(store.snapshot(), {
    sheet: null,
    factions: null,
    collections: null,
    money: null,
    edits: { appearanceTargetId: null, statsTargetId: null },
    lastDeleteReply: null,
    characters: [],
  });
});

test('CharacterStateStore handles ResLoc arriving before CharacterSheetResponseMessage', () => {
  const store = new CharacterStateStore();
  store.receive(makeResLocPacket('tatooine 1 2 3', 'Bestine'));
  const before = store.snapshot();
  assert.equal(before.sheet.residencePlanet, 'tatooine');
  assert.deepEqual(before.sheet.residenceLoc, { x: 1, y: 2, z: 3 });
  assert.equal(before.sheet.citizensOf, 'Bestine');
  assert.equal(before.sheet.bornDate, null);

  // Subsequent malformed ResLoc preserves previously valid parsed residence.
  store.receive(makeResLocPacket('invalid', 'Ignored'));
  const after = store.snapshot();
  assert.equal(after.sheet.residencePlanet, 'tatooine');
  assert.equal(after.sheet.citizensOf, 'Bestine');
  assert.equal(after.sheet.residenceLocRaw, 'invalid');
  assert.equal(after.sheet.parsedResidence, null);
});

test('adversarial deterministic fuzzing never throws non-LoginError exceptions', () => {
  let seed = 0x12345678;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 24) & 0xff;
  };
  const opcodes = Object.values(CHARACTER_OPCODES);

  for (let i = 0; i < 600; i++) {
    const bodyLen = i % 64;
    const buf = Buffer.allocUnsafe(6 + bodyLen);
    buf.writeUInt16LE(i % 15, 0);
    buf.writeUInt32LE(opcodes[i % opcodes.length], 2);
    for (let j = 0; j < bodyLen; j++) buf[6 + j] = nextByte();

    try {
      const parsed = parseCharacterMessage(buf);
      assert.ok(parsed !== null);
      assert.ok(CHARACTER_MESSAGE_NAMES.includes(parsed.type));
    } catch (err) {
      assert.ok(
        err instanceof LoginError && err.code === 'protocol',
        `Fuzz iteration ${i} threw unexpected error: ${err}`,
      );
    }
  }
});
