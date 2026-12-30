import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  CLIENT_MISC_MESSAGE_NAMES,
  CLIENT_MISC_OPCODES,
  parseClientMiscMessage,
  encodeHeartBeat,
  parseHeartBeat,
  encodeExpertiseRequestMessage,
  parseExpertiseRequestMessage,
  encodeStomachRequestMessage,
  parseStomachRequestMessage,
  encodeRequestCategoriesMessage,
  parseRequestCategoriesMessage,
  encodeSearchKnowledgeBaseMessage,
  parseSearchKnowledgeBaseMessage,
  encodeGetArticleMessage,
  parseGetArticleMessage,
  encodeVerifyPlayerNameMessage,
  parseVerifyPlayerNameMessage,
  parseCreateClientPathMessage,
  parseDestroyClientPathMessage,
  parsePlayMusicMessage,
  parsePlayCutSceneMessage,
  parseOpenHolocronToPageMessage,
  parseCloseHolocronMessage,
  parseClientOpenContainerMessage,
  parseSlowDownEffectMessage,
  parseUpdateCellPermissionMessage,
  parseEnterTicketPurchaseModeMessage,
  parseNewbieTutorialRequest,
} from '../lib/parity/client-misc-messages.js';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const f32 = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const text = (s) => {
  const raw = Buffer.from(s, 'utf8');
  return Buffer.concat([u16(raw.length), raw]);
};
const wide = (s) => Buffer.concat([u32(s.length), Buffer.from(s, 'utf16le')]);
const msg = (name, memberCount, ...parts) =>
  Buffer.concat([u16(memberCount), u32(opcode(name)), ...parts]);

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function assertInvalidError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'invalid',
    label,
  );
}

function makeAllCases() {
  return [
    {
      name: 'HeartBeat',
      memberCount: 1,
      packet: encodeHeartBeat(),
      parse: parseHeartBeat,
      expected: { type: 'HeartBeat' },
    },
    {
      name: 'ExpertiseRequestMessage',
      memberCount: 3,
      packet: encodeExpertiseRequestMessage({
        addExpertisesList: ['expertise_fs_general_1', 'expertise_bh_arm_1'],
        clearAllExpertisesFirst: true,
      }),
      parse: parseExpertiseRequestMessage,
      expected: {
        type: 'ExpertiseRequestMessage',
        addExpertisesList: ['expertise_fs_general_1', 'expertise_bh_arm_1'],
        clearAllExpertisesFirst: true,
      },
    },
    {
      name: 'StomachRequestMessage',
      memberCount: 1,
      packet: encodeStomachRequestMessage(),
      parse: parseStomachRequestMessage,
      expected: { type: 'StomachRequestMessage' },
    },
    {
      name: 'RequestCategoriesMessage',
      memberCount: 2,
      packet: encodeRequestCategoriesMessage({ language: 'en' }),
      parse: parseRequestCategoriesMessage,
      expected: { type: 'RequestCategoriesMessage', language: 'en' },
    },
    {
      name: 'SearchKnowledgeBaseMessage',
      memberCount: 3,
      packet: encodeSearchKnowledgeBaseMessage({ searchString: 'housing maintenance', language: 'en' }),
      parse: parseSearchKnowledgeBaseMessage,
      expected: { type: 'SearchKnowledgeBaseMessage', searchString: 'housing maintenance', language: 'en' },
    },
    {
      name: 'GetArticleMessage',
      memberCount: 3,
      packet: encodeGetArticleMessage({ id: 'KB-1042', language: 'en' }),
      parse: parseGetArticleMessage,
      expected: { type: 'GetArticleMessage', id: 'KB-1042', language: 'en' },
    },
    {
      name: 'VerifyPlayerNameMessage',
      memberCount: 3,
      packet: encodeVerifyPlayerNameMessage({ playerName: 'Han Solo', sourceNetworkId: '987654321' }),
      parse: parseVerifyPlayerNameMessage,
      expected: { type: 'VerifyPlayerNameMessage', playerName: 'Han Solo', sourceNetworkId: '987654321' },
    },
    {
      name: 'CreateClientPathMessage',
      memberCount: 2,
      packet: msg(
        'CreateClientPathMessage',
        2,
        u32(2),
        f32(10), f32(20), f32(30),
        f32(-5.5), f32(0), f32(100.25),
      ),
      parse: parseCreateClientPathMessage,
      expected: {
        type: 'CreateClientPathMessage',
        pointList: [
          { x: 10, y: 20, z: 30 },
          { x: -5.5, y: 0, z: 100.25 },
        ],
      },
    },
    {
      name: 'DestroyClientPathMessage',
      memberCount: 1,
      packet: msg('DestroyClientPathMessage', 1),
      parse: parseDestroyClientPathMessage,
      expected: { type: 'DestroyClientPathMessage' },
    },
    {
      name: 'PlayMusicMessage',
      memberCount: 5,
      packet: msg('PlayMusicMessage', 5, text('sound/mus_cantina.snd'), i64('555'), u32(2), Buffer.of(1)),
      parse: parsePlayMusicMessage,
      expected: {
        type: 'PlayMusicMessage',
        musicName: 'sound/mus_cantina.snd',
        sourceObjId: '555',
        playType: 2,
        loop: true,
      },
    },
    {
      name: 'PlayCutSceneMessage',
      memberCount: 2,
      packet: msg('PlayCutSceneMessage', 2, text('cutscene/intro.ws')),
      parse: parsePlayCutSceneMessage,
      expected: { type: 'PlayCutSceneMessage', cutSceneName: 'cutscene/intro.ws' },
    },
    {
      name: 'OpenHolocronToPageMessage',
      memberCount: 2,
      packet: msg('OpenHolocronToPageMessage', 2, text('combat.basics')),
      parse: parseOpenHolocronToPageMessage,
      expected: { type: 'OpenHolocronToPageMessage', page: 'combat.basics' },
    },
    {
      name: 'CloseHolocronMessage',
      memberCount: 1,
      packet: msg('CloseHolocronMessage', 1),
      parse: parseCloseHolocronMessage,
      expected: { type: 'CloseHolocronMessage' },
    },
    {
      name: 'ClientOpenContainerMessage',
      memberCount: 3,
      packet: msg('ClientOpenContainerMessage', 3, i64('778899'), text('inventory')),
      parse: parseClientOpenContainerMessage,
      expected: { type: 'ClientOpenContainerMessage', containerId: '778899', slot: 'inventory' },
    },
    {
      name: 'SlowDownEffectMessage',
      memberCount: 7,
      packet: msg(
        'SlowDownEffectMessage',
        7,
        i64('111'),
        i64('222'),
        f32(15.5),
        f32(0.5),
        f32(0.25),
        u32(0xf0000001),
      ),
      parse: parseSlowDownEffectMessage,
      expected: {
        type: 'SlowDownEffectMessage',
        source: '111',
        target: '222',
        coneLength: 15.5,
        coneAngle: 0.5,
        slopeAngle: 0.25,
        expireTime: 0xf0000001,
      },
    },
    {
      name: 'UpdateCellPermissionMessage',
      memberCount: 3,
      // Wire order: m_allowed BEFORE m_target (swapped from ctor).
      packet: msg('UpdateCellPermissionMessage', 3, Buffer.of(1), i64('333444')),
      parse: parseUpdateCellPermissionMessage,
      expected: { type: 'UpdateCellPermissionMessage', allowed: true, target: '333444' },
    },
    {
      name: 'EnterTicketPurchaseModeMessage',
      memberCount: 4,
      packet: msg('EnterTicketPurchaseModeMessage', 4, text('tatooine'), text('Bestine'), Buffer.of(0)),
      parse: parseEnterTicketPurchaseModeMessage,
      expected: {
        type: 'EnterTicketPurchaseModeMessage',
        planetName: 'tatooine',
        travelPointName: 'Bestine',
        instantTravel: false,
      },
    },
    {
      name: 'NewbieTutorialRequest',
      memberCount: 2,
      packet: msg('NewbieTutorialRequest', 2, text('openInventory')),
      parse: parseNewbieTutorialRequest,
      expected: { type: 'NewbieTutorialRequest', request: 'openInventory' },
    },
  ];
}

test('CLIENT_MISC_MESSAGE_NAMES and opcodes cover all 18 messages', () => {
  assert.equal(CLIENT_MISC_MESSAGE_NAMES.length, 18);
  for (const name of CLIENT_MISC_MESSAGE_NAMES) {
    assert.equal(CLIENT_MISC_OPCODES[name], opcode(name));
  }
});

test('all 18 messages decode identically via direct and dispatch parsers (including Uint8Array)', () => {
  for (const c of makeAllCases()) {
    const pktBuf = Buffer.from(c.packet);
    assert.equal(pktBuf.readUInt16LE(0), c.memberCount, `${c.name} memberCount`);
    assert.equal(pktBuf.readUInt32LE(2), opcode(c.name), `${c.name} opcode`);
    const direct = c.parse(c.packet);
    const dispatched = parseClientMiscMessage(c.packet);
    assert.deepEqual(direct, c.expected, `${c.name} direct`);
    assert.deepEqual(dispatched, direct, `${c.name} dispatch`);

    const view = new Uint8Array(c.packet.length);
    view.set(c.packet);
    assert.deepEqual(parseClientMiscMessage(view), direct, `${c.name} Uint8Array`);
  }
});

test('strict validation rejects truncation, trailing bytes, bad memberCount, invalid bools, and non-finite floats', () => {
  for (const c of makeAllCases()) {
    for (let len = 0; len < c.packet.length; len += 1) {
      assertProtocolError(() => c.parse(c.packet.subarray(0, len)), `${c.name} trunc ${len}`);
    }
    assertProtocolError(() => c.parse(Buffer.concat([c.packet, Buffer.of(0)])), `${c.name} trailing`);
    const badCount = Buffer.from(c.packet);
    badCount.writeUInt16LE(c.memberCount + 1, 0);
    assertProtocolError(() => c.parse(badCount), `${c.name} bad memberCount`);
  }

  // Unknown opcode returns null.
  assert.equal(parseClientMiscMessage(msg('NotAMiscMessage', 1)), null);

  // Bool > 1 rejected on UpdateCellPermissionMessage and PlayMusicMessage.
  assertProtocolError(
    () => parseUpdateCellPermissionMessage(msg('UpdateCellPermissionMessage', 3, Buffer.of(2), i64('1'))),
    'UpdateCellPermissionMessage bool=2',
  );
  assertProtocolError(
    () => parsePlayMusicMessage(msg('PlayMusicMessage', 5, text('a'), i64('1'), u32(0), Buffer.of(9))),
    'PlayMusicMessage bool=9',
  );

  // Non-finite floats rejected in CreateClientPathMessage and SlowDownEffectMessage.
  assertProtocolError(
    () => parseCreateClientPathMessage(msg('CreateClientPathMessage', 2, u32(1), f32(NaN), f32(0), f32(0))),
    'CreateClientPathMessage NaN',
  );
  assertProtocolError(
    () => parseSlowDownEffectMessage(msg('SlowDownEffectMessage', 7, i64('1'), i64('2'), f32(Infinity), f32(0), f32(0), u32(0))),
    'SlowDownEffectMessage Infinity',
  );

  // Encoder validation rejects bad inputs.
  assertInvalidError(() => encodeExpertiseRequestMessage({ addExpertisesList: 'bad' }), 'non-array expertise');
  assertInvalidError(() => encodeExpertiseRequestMessage({ clearAllExpertisesFirst: 1 }), 'non-bool expertise flag');
  assertInvalidError(() => encodeVerifyPlayerNameMessage({ playerName: 123, sourceNetworkId: '1' }), 'non-string playerName');
  assertInvalidError(() => encodeRequestCategoriesMessage({ language: null }), 'null language');
});

test('deterministic fuzz on client misc dispatcher never throws non-LoginError', () => {
  let seed = 0x2468ace1;
  const nextU32 = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  const cases = makeAllCases();
  let rejected = 0;
  for (let i = 0; i < 400; i += 1) {
    const c = cases[nextU32() % cases.length];
    const pkt = Buffer.from(c.packet);
    const flips = 1 + (nextU32() % 3);
    for (let f = 0; f < flips; f += 1) {
      pkt[nextU32() % pkt.length] ^= 1 << (nextU32() % 8);
    }
    const input = i % 4 === 0 ? pkt.subarray(0, nextU32() % pkt.length) : pkt;
    try {
      parseClientMiscMessage(input);
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `unexpected error: ${err}`);
      rejected += 1;
    }
  }
  assert.ok(rejected > 0, 'expected fuzz rejections');
});
