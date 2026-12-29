import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  TRADE_MESSAGE_NAMES,
  TRADE_OPCODES,
  INT32_MIN,
  INT32_MAX,
  parseTradeMessage,
  parseBeginTradeMessage,
  parseAbortTradeMessage,
  parseAcceptTransactionMessage,
  parseUnAcceptTransactionMessage,
  parseBeginVerificationMessage,
  parseVerifyTradeMessage,
  parseTradeCompleteMessage,
  parseDenyTradeMessage,
  parseAddItemMessage,
  parseAddItemFailedMessage,
  parseRemoveItemMessage,
  parseGiveMoneyMessage,
  parseClientOpenContainerMessage,
  parseConsentRequestMessage,
  parsePermissionListCreateMessage,
  parseOpenExamineWindow,
  encodeAbortTradeMessage,
  encodeAcceptTransactionMessage,
  encodeUnAcceptTransactionMessage,
  encodeVerifyTradeMessage,
  encodeDenyTradeMessage,
  encodeAddItemMessage,
  encodeRemoveItemMessage,
  encodeGiveMoneyMessage,
  encodeClientOpenContainerMessage,
  TradeSession,
} from '../lib/parity/trade-messages.js';

// Synthetic wire builders (matching native Archive::put layout) for testing server-sent messages.
const u8 = v => Buffer.of(v);
const u16 = v => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const i32 = v => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const f32 = v => { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; };
const i64 = v => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const text = s => {
  const body = Buffer.from(s, 'utf8');
  return body.length < 65535
    ? Buffer.concat([u16(body.length), body])
    : Buffer.concat([u16(65535), u32(body.length), body]);
};
const wide = s => Buffer.concat([u32(s.length), Buffer.from(s, 'utf16le')]);
const stringId = ({ table = '', index = 0, name = '' } = {}) =>
  Buffer.concat([text(table), u32(index), text(name)]);
const participant = ({ id = '0', stringId: sid = {}, str = '' } = {}) =>
  Buffer.concat([i64(id), stringId(sid), wide(str)]);
const prosePackage = (p = {}) => Buffer.concat([
  stringId(p.stringId),
  participant(p.actor),
  participant(p.target),
  participant(p.other),
  i32(p.digitInteger ?? 0),
  f32(p.digitFloat ?? 0),
  u8(p.complexGrammar ? 1 : 0),
]);
const msg = (name, ...fields) =>
  Buffer.concat([u16(fields.length + 1), u32(opcode(name)), ...fields]);

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    err => err instanceof LoginError && err.code === 'protocol',
    `expected LoginError('protocol') for ${label}`,
  );
}

function assertInvalidError(fn, label) {
  assert.throws(
    fn,
    err => err instanceof LoginError && err.code === 'invalid',
    `expected LoginError('invalid') for ${label}`,
  );
}

function assertStateError(fn, label) {
  assert.throws(
    fn,
    err => err instanceof LoginError && err.code === 'state',
    `expected LoginError('state') for ${label}`,
  );
}

const SAMPLE_PROSE = {
  stringId: { table: 'sui', index: 42, name: 'consent_trade' },
  actor: {
    id: '100001',
    stringId: { table: 'monster_name', index: 7, name: 'vendor' },
    str: 'Alice',
  },
  target: {
    id: '200002',
    stringId: { table: '', index: 0, name: '' },
    str: 'Bob — café',
  },
  other: {
    id: '0',
    stringId: { table: 'item_n', index: 999, name: 'datapad' },
    str: '',
  },
  digitInteger: -123456,
  digitFloat: 3.5,
  complexGrammar: true,
};

function makeConsentPacket(prose = SAMPLE_PROSE, id = 77) {
  return msg('ConsentRequestMessage', prosePackage(prose), i32(id));
}

function makePermissionListPacket({
  currentMembers = ['Alice', 'Bob'],
  nearbyPeople = ['Charlie', 'Dana — élan', 'Eve'],
  listName = 'House Access',
} = {}) {
  return msg(
    'PermissionListCreateMessage',
    Buffer.concat([u32(currentMembers.length), ...currentMembers.map(wide)]),
    Buffer.concat([u32(nearbyPeople.length), ...nearbyPeople.map(wide)]),
    wide(listName),
  );
}

const ALL_FIXTURES = [
  ['BeginTradeMessage', parseBeginTradeMessage, msg('BeginTradeMessage', i64('123456789012345')), { type: 'BeginTradeMessage', playerId: '123456789012345' }],
  ['AbortTradeMessage', parseAbortTradeMessage, msg('AbortTradeMessage'), { type: 'AbortTradeMessage' }],
  ['AcceptTransactionMessage', parseAcceptTransactionMessage, msg('AcceptTransactionMessage'), { type: 'AcceptTransactionMessage' }],
  ['UnAcceptTransactionMessage', parseUnAcceptTransactionMessage, msg('UnAcceptTransactionMessage'), { type: 'UnAcceptTransactionMessage' }],
  ['BeginVerificationMessage', parseBeginVerificationMessage, msg('BeginVerificationMessage'), { type: 'BeginVerificationMessage' }],
  ['VerifyTradeMessage', parseVerifyTradeMessage, msg('VerifyTradeMessage'), { type: 'VerifyTradeMessage' }],
  ['TradeCompleteMessage', parseTradeCompleteMessage, msg('TradeCompleteMessage'), { type: 'TradeCompleteMessage' }],
  ['DenyTradeMessage', parseDenyTradeMessage, msg('DenyTradeMessage'), { type: 'DenyTradeMessage' }],
  ['AddItemMessage', parseAddItemMessage, msg('AddItemMessage', i64('9007199254740993')), { type: 'AddItemMessage', itemId: '9007199254740993' }],
  ['AddItemFailedMessage', parseAddItemFailedMessage, msg('AddItemFailedMessage', i64('42')), { type: 'AddItemFailedMessage', itemId: '42' }],
  ['RemoveItemMessage', parseRemoveItemMessage, msg('RemoveItemMessage', i64('9876543210')), { type: 'RemoveItemMessage', itemId: '9876543210' }],
  ['GiveMoneyMessage', parseGiveMoneyMessage, msg('GiveMoneyMessage', i32(50000)), { type: 'GiveMoneyMessage', amount: 50000 }],
  ['ClientOpenContainerMessage', parseClientOpenContainerMessage, msg('ClientOpenContainerMessage', i64('55555'), text('inventory')), { type: 'ClientOpenContainerMessage', containerId: '55555', slot: 'inventory' }],
  ['ConsentRequestMessage', parseConsentRequestMessage, makeConsentPacket(), { type: 'ConsentRequestMessage', question: SAMPLE_PROSE, id: 77 }],
  ['PermissionListCreateMessage', parsePermissionListCreateMessage, makePermissionListPacket(), {
    type: 'PermissionListCreateMessage',
    currentMembers: ['Alice', 'Bob'],
    nearbyPeople: ['Charlie', 'Dana — élan', 'Eve'],
    listName: 'House Access',
  }],
  ['OpenExamineWindow', parseOpenExamineWindow, msg('OpenExamineWindow', i64('777777777777777')), { type: 'OpenExamineWindow', objectId: '777777777777777' }],
];

// ---------------------------------------------------------------------------
// Registry & exact opcode / codec coverage
// ---------------------------------------------------------------------------

test('TRADE_MESSAGE_NAMES and TRADE_OPCODES cover all 16 messages', () => {
  assert.equal(TRADE_MESSAGE_NAMES.length, 16);
  assert.equal(Object.isFrozen(TRADE_MESSAGE_NAMES), true);
  assert.equal(Object.isFrozen(TRADE_OPCODES), true);
  assert.equal(new Set(TRADE_MESSAGE_NAMES).size, 16);
  assert.equal(new Set(Object.values(TRADE_OPCODES)).size, 16);
  for (const name of TRADE_MESSAGE_NAMES) {
    assert.equal(TRADE_OPCODES[name], opcode(name));
  }
});

test('all 16 messages decode byte-accurately via dispatcher and individual parsers', () => {
  for (const [name, parser, packet, expected] of ALL_FIXTURES) {
    assert.deepEqual(parser(packet), expected, `${name} individual parser`);
    assert.deepEqual(parseTradeMessage(packet), expected, `${name} dispatcher`);
    // Also accept raw Uint8Array views (browser-safe).
    const view = new Uint8Array(packet.buffer.slice(packet.byteOffset, packet.byteOffset + packet.byteLength));
    assert.deepEqual(parseTradeMessage(view), expected, `${name} Uint8Array view`);
  }
});

test('client-sent encoders round-trip byte-for-byte with decoders', () => {
  const cases = [
    [encodeAbortTradeMessage(), msg('AbortTradeMessage'), { type: 'AbortTradeMessage' }],
    [encodeAcceptTransactionMessage(), msg('AcceptTransactionMessage'), { type: 'AcceptTransactionMessage' }],
    [encodeUnAcceptTransactionMessage(), msg('UnAcceptTransactionMessage'), { type: 'UnAcceptTransactionMessage' }],
    [encodeVerifyTradeMessage(), msg('VerifyTradeMessage'), { type: 'VerifyTradeMessage' }],
    [encodeDenyTradeMessage(), msg('DenyTradeMessage'), { type: 'DenyTradeMessage' }],
    [encodeAddItemMessage('9223372036854775807'), msg('AddItemMessage', i64('9223372036854775807')), { type: 'AddItemMessage', itemId: '9223372036854775807' }],
    [encodeRemoveItemMessage(123456n), msg('RemoveItemMessage', i64('123456')), { type: 'RemoveItemMessage', itemId: '123456' }],
    [encodeGiveMoneyMessage(0), msg('GiveMoneyMessage', i32(0)), { type: 'GiveMoneyMessage', amount: 0 }],
    [encodeGiveMoneyMessage(INT32_MAX), msg('GiveMoneyMessage', i32(INT32_MAX)), { type: 'GiveMoneyMessage', amount: INT32_MAX }],
    [encodeClientOpenContainerMessage(99, ''), msg('ClientOpenContainerMessage', i64(99), text('')), { type: 'ClientOpenContainerMessage', containerId: '99', slot: '' }],
    [encodeClientOpenContainerMessage('12345', 'bank'), msg('ClientOpenContainerMessage', i64(12345), text('bank')), { type: 'ClientOpenContainerMessage', containerId: '12345', slot: 'bank' }],
  ];
  for (const [encoded, expectedBytes, expectedDecoded] of cases) {
    assert.deepEqual([...encoded], [...expectedBytes]);
    assert.deepEqual(parseTradeMessage(encoded), expectedDecoded);
  }
});

test('extended std::string (>= 65535 bytes) round-trips in ClientOpenContainerMessage', () => {
  const longSlot = 's'.repeat(65540);
  const pkt = encodeClientOpenContainerMessage('42', longSlot);
  const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  assert.equal(view.getUint16(14, true), 65535);
  assert.equal(view.getUint32(16, true), 65540);
  const decoded = parseClientOpenContainerMessage(pkt);
  assert.deepEqual(decoded, { type: 'ClientOpenContainerMessage', containerId: '42', slot: longSlot });
});

test('GiveMoneyMessage decoder preserves signed int32 boundaries', () => {
  assert.equal(parseGiveMoneyMessage(msg('GiveMoneyMessage', i32(INT32_MIN))).amount, INT32_MIN);
  assert.equal(parseGiveMoneyMessage(msg('GiveMoneyMessage', i32(-1))).amount, -1);
  assert.equal(parseGiveMoneyMessage(msg('GiveMoneyMessage', i32(0))).amount, 0);
  assert.equal(parseGiveMoneyMessage(msg('GiveMoneyMessage', i32(INT32_MAX))).amount, INT32_MAX);
});

test('ConsentRequestMessage handles complexGrammar=false and empty strings/ids', () => {
  const minimal = {
    stringId: { table: '', index: 0, name: '' },
    actor: { id: '0', stringId: { table: '', index: 0, name: '' }, str: '' },
    target: { id: '0', stringId: { table: '', index: 0, name: '' }, str: '' },
    other: { id: '0', stringId: { table: '', index: 0, name: '' }, str: '' },
    digitInteger: 0,
    digitFloat: 0,
    complexGrammar: false,
  };
  const decoded = parseConsentRequestMessage(makeConsentPacket(minimal, -5));
  assert.deepEqual(decoded, { type: 'ConsentRequestMessage', question: minimal, id: -5 });
});

test('PermissionListCreateMessage handles empty arrays and Unicode names', () => {
  const pkt = makePermissionListPacket({
    currentMembers: [],
    nearbyPeople: ['Ωμέγα', '日本語', ''],
    listName: '🚀 List',
  });
  assert.deepEqual(parsePermissionListCreateMessage(pkt), {
    type: 'PermissionListCreateMessage',
    currentMembers: [],
    nearbyPeople: ['Ωμέγα', '日本語', ''],
    listName: '🚀 List',
  });
});

// ---------------------------------------------------------------------------
// Adversarial wire tests
// ---------------------------------------------------------------------------

test('adversarial: unknown opcodes return null on dispatcher, throw on individual parsers', () => {
  const unknown = msg('CmdSceneReady');
  assert.equal(parseTradeMessage(unknown), null);
  for (const [name, parser] of ALL_FIXTURES) {
    assertProtocolError(() => parser(unknown), `${name} rejecting wrong opcode`);
  }
});

test('adversarial: non-buffer inputs throw protocol error', () => {
  for (const bad of [null, undefined, 'hello', 123, {}, []]) {
    assertProtocolError(() => parseTradeMessage(bad), `parseTradeMessage(${String(bad)})`);
    assertProtocolError(() => parseAbortTradeMessage(bad), `parseAbortTradeMessage(${String(bad)})`);
  }
});

test('adversarial: every truncation offset fails strictly for all 16 messages', () => {
  for (const [name, parser, packet] of ALL_FIXTURES) {
    for (let len = 0; len < packet.length; len += 1) {
      const cut = packet.subarray(0, len);
      assertProtocolError(() => parser(cut), `${name} truncated at ${len}/${packet.length}`);
      assertProtocolError(() => parseTradeMessage(cut), `dispatch ${name} truncated at ${len}/${packet.length}`);
    }
  }
});

test('adversarial: trailing bytes fail strictly for all 16 messages', () => {
  for (const [name, parser, packet] of ALL_FIXTURES) {
    const extended = Buffer.concat([packet, Buffer.of(0x00)]);
    assertProtocolError(() => parser(extended), `${name} with trailing byte`);
    assertProtocolError(() => parseTradeMessage(extended), `dispatch ${name} with trailing byte`);
  }
});

test('adversarial: wrong memberCount fails strictly for all 16 messages', () => {
  for (const [name, parser, packet] of ALL_FIXTURES) {
    const realCount = packet.readUInt16LE(0);
    for (const badCount of [0, realCount - 1, realCount + 1, 0xffff]) {
      if (badCount === realCount || badCount < 0) continue;
      const copy = Buffer.from(packet);
      copy.writeUInt16LE(badCount, 0);
      assertProtocolError(() => parser(copy), `${name} memberCount=${badCount}`);
    }
  }
});

test('adversarial: ConsentRequestMessage rejects non-bool byte and non-finite floats', () => {
  const base = makeConsentPacket();
  // complexGrammar sits 5 bytes from the end (1 byte bool + 4 byte int m_id).
  for (const badBool of [2, 42, 255]) {
    const copy = Buffer.from(base);
    copy[copy.length - 5] = badBool;
    assertProtocolError(() => parseConsentRequestMessage(copy), `bool=${badBool}`);
  }
  // digitFloat sits 9 bytes from the end (4 byte float + 1 byte bool + 4 byte int m_id).
  for (const badFloat of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const copy = Buffer.from(base);
    copy.writeFloatLE(badFloat, copy.length - 9);
    assertProtocolError(() => parseConsentRequestMessage(copy), `float=${badFloat}`);
  }
});

test('adversarial: oversized lengths in arrays, wide strings, and extended strings fail', () => {
  // PermissionListCreateMessage array count = 1025 (exceeds Reader.array limit of 1024).
  assertProtocolError(
    () => parsePermissionListCreateMessage(msg('PermissionListCreateMessage', u32(1025), u32(0), wide(''))),
    'currentMembers count=1025',
  );
  assertProtocolError(
    () => parsePermissionListCreateMessage(msg('PermissionListCreateMessage', u32(0), u32(0xffffffff), wide(''))),
    'nearbyPeople count=0xffffffff',
  );
  // Wide string char count overflow.
  assertProtocolError(
    () => parsePermissionListCreateMessage(msg('PermissionListCreateMessage', u32(0), u32(0), u32(0x80000000))),
    'listName utf16 length overflow',
  );
  // Extended std::string missing u32 length or claiming huge payload.
  assertProtocolError(
    () => parseClientOpenContainerMessage(msg('ClientOpenContainerMessage', i64(1), u16(65535))),
    'extended string missing u32',
  );
  assertProtocolError(
    () => parseClientOpenContainerMessage(msg('ClientOpenContainerMessage', i64(1), u16(65535), u32(0xffffffff))),
    'extended string huge length',
  );
});

test('adversarial: encoders reject invalid ids, money amounts, and slot strings', () => {
  for (const badId of [0, -1, 1.5, Number.NaN, '0', '-5', '0123', '', 'abc', '9223372036854775808', null, true]) {
    assertInvalidError(() => encodeAddItemMessage(badId), `encodeAddItemMessage(${String(badId)})`);
    assertInvalidError(() => encodeRemoveItemMessage(badId), `encodeRemoveItemMessage(${String(badId)})`);
    assertInvalidError(() => encodeClientOpenContainerMessage(badId, 'inv'), `encodeClientOpenContainerMessage(${String(badId)})`);
  }
  for (const badAmount of [-1, INT32_MIN, INT32_MAX + 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '100', null]) {
    assertInvalidError(() => encodeGiveMoneyMessage(badAmount), `encodeGiveMoneyMessage(${String(badAmount)})`);
  }
  assertInvalidError(() => encodeClientOpenContainerMessage('1', 'bad\0slot'), 'NUL in slot');
  assertInvalidError(() => encodeClientOpenContainerMessage('1', '\ud800'), 'lone surrogate in slot');
  assertInvalidError(() => encodeClientOpenContainerMessage('1', 42), 'non-string slot');
});

// ---------------------------------------------------------------------------
// TradeSession state machine tests
// ---------------------------------------------------------------------------

test('TradeSession happy path completes using raw wire packets', () => {
  const s = new TradeSession({ selfId: '100' });
  assert.equal(s.state, 'idle');

  const begin = s.applyServerMessage(msg('BeginTradeMessage', i64('200')));
  assert.equal(begin.changed, true);
  assert.equal(begin.event, 'begin');
  assert.equal(s.state, 'negotiating');

  const addSelfPkt = s.addSelfItem('1001');
  assert.deepEqual(parseTradeMessage(addSelfPkt), { type: 'AddItemMessage', itemId: '1001' });

  s.applyServerMessage(msg('AddItemMessage', i64('2001')));
  const moneySelfPkt = s.setSelfMoney(250);
  assert.deepEqual(parseTradeMessage(moneySelfPkt), { type: 'GiveMoneyMessage', amount: 250 });
  s.applyServerMessage(msg('GiveMoneyMessage', i32(500)));

  const acceptPkt = s.accept();
  assert.deepEqual(parseTradeMessage(acceptPkt), { type: 'AcceptTransactionMessage' });
  s.applyServerMessage(msg('AcceptTransactionMessage'));
  assert.equal(s.snapshot().selfAccepted, true);
  assert.equal(s.snapshot().otherAccepted, true);

  s.applyServerMessage(msg('BeginVerificationMessage'));
  assert.equal(s.state, 'verifying');

  const verifyPkt = s.verify();
  assert.deepEqual(parseTradeMessage(verifyPkt), { type: 'VerifyTradeMessage' });
  s.applyServerMessage(msg('VerifyTradeMessage'));
  assert.equal(s.snapshot().selfVerified, true);
  assert.equal(s.snapshot().otherVerified, true);

  s.applyServerMessage(msg('TradeCompleteMessage'));
  assert.equal(s.state, 'completed');
  assert.deepEqual(s.snapshot().selfItems, ['1001']);
  assert.deepEqual(s.snapshot().otherItems, ['2001']);
  assert.equal(s.snapshot().selfMoney, 250);
  assert.equal(s.snapshot().otherMoney, 500);

  // Can start a fresh trade after completion; prior offers are cleared.
  s.applyServerMessage(msg('BeginTradeMessage', i64('300')));
  const fresh = s.snapshot();
  assert.equal(fresh.state, 'negotiating');
  assert.equal(fresh.otherId, '300');
  assert.deepEqual(fresh.selfItems, []);
  assert.deepEqual(fresh.otherItems, []);
  assert.equal(fresh.selfMoney, 0);
  assert.equal(fresh.otherMoney, 0);
  assert.equal(fresh.selfAccepted, false);
  assert.equal(fresh.otherAccepted, false);
});

test('TradeSession invalidates both acceptances on every offer modification', () => {
  const s = new TradeSession({ selfId: '100' });
  s.applyServerMessage(msg('BeginTradeMessage', i64('200')));

  const acceptBoth = () => {
    s.accept();
    s.applyServerMessage(msg('AcceptTransactionMessage'));
    assert.equal(s.snapshot().selfAccepted, true);
    assert.equal(s.snapshot().otherAccepted, true);
  };
  const assertBothCleared = label => {
    const snap = s.snapshot();
    assert.equal(snap.selfAccepted, false, `${label}: selfAccepted`);
    assert.equal(snap.otherAccepted, false, `${label}: otherAccepted`);
    assert.equal(snap.selfVerified, false, `${label}: selfVerified`);
    assert.equal(snap.otherVerified, false, `${label}: otherVerified`);
  };

  acceptBoth();
  s.addSelfItem('1001');
  assertBothCleared('addSelfItem');

  acceptBoth();
  s.removeSelfItem('1001');
  assertBothCleared('removeSelfItem');

  acceptBoth();
  s.setSelfMoney(100);
  assertBothCleared('setSelfMoney');

  // Re-setting same money still invalidates (matches native ClientSecureTradeManager).
  acceptBoth();
  s.setSelfMoney(100);
  assertBothCleared('setSelfMoney same amount');

  acceptBoth();
  s.applyServerMessage(msg('AddItemMessage', i64('2001')));
  assertBothCleared('server AddItemMessage');

  acceptBoth();
  s.applyServerMessage(msg('RemoveItemMessage', i64('2001')));
  assertBothCleared('server RemoveItemMessage');

  acceptBoth();
  s.applyServerMessage(msg('GiveMoneyMessage', i32(75)));
  assertBothCleared('server GiveMoneyMessage');

  s.addSelfItem('1002');
  acceptBoth();
  s.applyServerMessage(msg('AddItemFailedMessage', i64('1002')));
  assertBothCleared('server AddItemFailedMessage');
  assert.deepEqual(s.snapshot().selfItems, []);

  // Re-received BeginTradeMessage from same peer clears acceptance.
  acceptBoth();
  s.applyServerMessage(msg('BeginTradeMessage', i64('200')));
  assertBothCleared('server BeginTradeMessage resync');
});

test('TradeSession enforces verification lock and allows deny/unaccept/abort release', () => {
  const s = new TradeSession({ selfId: '100' });
  s.applyServerMessage(msg('BeginTradeMessage', i64('200')));
  s.addSelfItem('1001');
  s.accept();
  s.applyServerMessage(msg('AcceptTransactionMessage'));
  s.applyServerMessage(msg('BeginVerificationMessage'));
  assert.equal(s.state, 'verifying');

  // Locked mutations during verifying.
  assertStateError(() => s.addSelfItem('1002'), 'addSelfItem while verifying');
  assertStateError(() => s.removeSelfItem('1001'), 'removeSelfItem while verifying');
  assertStateError(() => s.setSelfMoney(50), 'setSelfMoney while verifying');
  assertStateError(() => s.accept(), 'accept while verifying');
  assertStateError(() => s.unaccept(), 'unaccept while verifying');
  assertStateError(() => s.applyServerMessage(msg('AddItemMessage', i64('2002'))), 'server AddItem while verifying');
  assertStateError(() => s.applyServerMessage(msg('RemoveItemMessage', i64('2002'))), 'server RemoveItem while verifying');
  assertStateError(() => s.applyServerMessage(msg('GiveMoneyMessage', i32(10))), 'server GiveMoney while verifying');
  assertStateError(() => s.applyServerMessage(msg('AcceptTransactionMessage')), 'server Accept while verifying');

  // Client deny unlocks back to negotiating.
  const denyPkt = s.deny();
  assert.deepEqual(parseTradeMessage(denyPkt), { type: 'DenyTradeMessage' });
  assert.equal(s.state, 'negotiating');
  assert.equal(s.snapshot().selfAccepted, false);
  assert.equal(s.snapshot().otherAccepted, false);

  // Server DenyTradeMessage also unlocks back to negotiating.
  s.accept();
  s.applyServerMessage(msg('AcceptTransactionMessage'));
  s.applyServerMessage(msg('BeginVerificationMessage'));
  s.applyServerMessage(msg('DenyTradeMessage'));
  assert.equal(s.state, 'negotiating');

  // Server UnAcceptTransactionMessage unlocks back to negotiating.
  s.accept();
  s.applyServerMessage(msg('AcceptTransactionMessage'));
  s.applyServerMessage(msg('BeginVerificationMessage'));
  s.applyServerMessage(msg('UnAcceptTransactionMessage'));
  assert.equal(s.state, 'negotiating');
  assert.equal(s.snapshot().otherAccepted, false);
  assert.equal(s.snapshot().selfVerified, false);

  // Client AddItemFailedMessage during verifying removes item and unlocks.
  s.accept();
  s.applyServerMessage(msg('AcceptTransactionMessage'));
  s.applyServerMessage(msg('BeginVerificationMessage'));
  s.applyServerMessage(msg('AddItemFailedMessage', i64('1001')));
  assert.equal(s.state, 'negotiating');
  assert.deepEqual(s.snapshot().selfItems, []);
});

test('TradeSession idempotency, abort, illegal transitions, and snapshot immutability', () => {
  const s = new TradeSession({ selfId: '100' });

  // Idle rejects trade mutations and completion.
  assertStateError(() => s.addSelfItem('1'), 'addSelfItem when idle');
  assertStateError(() => s.accept(), 'accept when idle');
  assertStateError(() => s.verify(), 'verify when idle');
  assertStateError(() => s.abort(), 'abort when idle');
  assertStateError(() => s.applyServerMessage(msg('TradeCompleteMessage')), 'complete when idle');
  assertStateError(() => s.applyServerMessage(msg('AbortTradeMessage')), 'server abort when idle');
  assertInvalidError(() => s.applyServerMessage(msg('BeginTradeMessage', i64('100'))), 'self-trade rejected');

  // Unrelated messages are ignored cleanly.
  const ignored = s.applyServerMessage(msg('OpenExamineWindow', i64('99')));
  assert.equal(ignored.changed, false);
  assert.equal(ignored.event, 'ignored');

  s.applyServerMessage(msg('BeginTradeMessage', i64('200')));
  assertProtocolError(() => s.applyServerMessage(msg('BeginTradeMessage', i64('999'))), 'bogus peer BeginTrade');

  // Duplicate add / missing remove are no-ops.
  assert.ok(s.addSelfItem('10') instanceof Uint8Array);
  assert.equal(s.addSelfItem('10'), null);
  assert.equal(s.removeSelfItem('999'), null);
  assert.equal(s.applyServerMessage(msg('AddItemMessage', i64('20'))).changed, true);
  assert.equal(s.applyServerMessage(msg('AddItemMessage', i64('20'))).changed, false);
  assert.equal(s.applyServerMessage(msg('RemoveItemMessage', i64('999'))).changed, false);

  // Cannot enter verification without both accepting; cannot verify/complete early.
  s.accept();
  assertStateError(() => s.applyServerMessage(msg('BeginVerificationMessage')), 'verify without peer accept');
  assertStateError(() => s.verify(), 'verify outside verifying');
  assertStateError(() => s.applyServerMessage(msg('TradeCompleteMessage')), 'complete outside verifying');

  // Negative server money rejected.
  assertInvalidError(() => s.applyServerMessage(msg('GiveMoneyMessage', i32(-1))), 'negative server money');

  // Mutating snapshot does not corrupt session.
  const snap = s.snapshot();
  snap.selfItems.push('evil');
  snap.otherItems.push('evil');
  assert.deepEqual(s.snapshot().selfItems, ['10']);
  assert.deepEqual(s.snapshot().otherItems, ['20']);

  // Client abort clears offers and transitions to aborted.
  const abortPkt = s.abort();
  assert.deepEqual(parseTradeMessage(abortPkt), { type: 'AbortTradeMessage' });
  assert.equal(s.state, 'aborted');
  assert.deepEqual(s.snapshot().selfItems, []);
  assert.deepEqual(s.snapshot().otherItems, []);
  assertStateError(() => s.abort(), 'double abort');

  // Server abort works from verifying too.
  s.applyServerMessage(msg('BeginTradeMessage', i64('200')));
  s.accept();
  s.applyServerMessage(msg('AcceptTransactionMessage'));
  s.applyServerMessage(msg('BeginVerificationMessage'));
  s.applyServerMessage(msg('AbortTradeMessage'));
  assert.equal(s.state, 'aborted');
});
