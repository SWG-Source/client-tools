import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  SUI_COMMAND_TYPES,
  CORE_WORLD_MESSAGE_NAMES,
  parseCoreWorldMessage,
  parseSuiCreatePageMessage,
  encodeSuiCreatePageMessage,
  parseSuiUpdatePageMessage,
  encodeSuiUpdatePageMessage,
  parseSuiForceClosePage,
  encodeSuiForceClosePage,
  parseSuiEventNotification,
  encodeSuiEventNotification,
  parseObjectMenuSelectMessage,
  encodeObjectMenuSelectMessage,
  parseEnterStructurePlacementModeMessage,
  encodeEnterStructurePlacementModeMessage,
  parseAttributeListMessage,
  encodeAttributeListMessage,
  parseClientPermissionsMessage,
  encodeClientPermissionsMessage,
  parseCmdStartScene,
  encodeCmdStartScene,
  parseCmdSceneReady,
  encodeCmdSceneReady,
  parseSceneEndBaselines,
  encodeSceneEndBaselines,
  parseSceneCreateObjectByName,
  encodeSceneCreateObjectByName,
  parseSceneCreateObjectByCrc,
  encodeSceneCreateObjectByCrc,
  parseSceneDestroyObject,
  encodeSceneDestroyObject,
  parseUpdateContainmentMessage,
  encodeUpdateContainmentMessage,
  parseLogoutMessage,
  encodeLogoutMessage,
  parseErrorMessage,
  encodeErrorMessage,
} from '../lib/parity/core-world-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => { const b = Buffer.alloc(1); b.writeUInt8(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const f32 = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const id64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const str = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 65535 ? cat(u16(bytes.length), bytes) : cat(u16(65535), u32(bytes.length), bytes);
};
const wide = (s) => cat(u32(s.length), Buffer.from(s, 'utf16le'));
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    `Expected LoginError('protocol') for ${label}`,
  );
}

function assertInvalidError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'invalid',
    `Expected LoginError('invalid') for ${label}`,
  );
}

function makeRng(seed = 0x243f6a88) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

const samplePageData = {
  pageId: 42,
  pageName: 'Script.messageBox',
  commands: [
    { type: SUI_COMMAND_TYPES.SCT_clearDataSource, parametersWide: [], parametersNarrow: ['List.dataList'] },
    { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['Hello World'], parametersNarrow: ['Prompt.lblPrompt', 'Text'] },
    { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersWide: [], parametersNarrow: ['btnOk', '\x09', 'handleOk', 'List.lstList', 'SelectedRow'] },
  ],
  associatedObjectId: '10000200003',
  associatedLocation: { x: 12.5, y: 0.25, z: -33.75 },
  maxRangeFromObject: 32.0,
};

const sampleTransform = {
  rotation: { x: 0, y: 0.5, z: 0, w: 0.8660253882408142 },
  position: { x: -100.5, y: 14.25, z: 250.75 },
};

const FIXTURES = [
  {
    name: 'SuiCreatePageMessage',
    parser: parseSuiCreatePageMessage,
    packet: () => encodeSuiCreatePageMessage(samplePageData),
    expected: { type: 'SuiCreatePageMessage', pageData: samplePageData },
  },
  {
    name: 'SuiUpdatePageMessage',
    parser: parseSuiUpdatePageMessage,
    packet: () => encodeSuiUpdatePageMessage({ ...samplePageData, pageId: 43 }),
    expected: { type: 'SuiUpdatePageMessage', pageData: { ...samplePageData, pageId: 43 } },
  },
  {
    name: 'SuiForceClosePage',
    parser: parseSuiForceClosePage,
    packet: () => encodeSuiForceClosePage(-7),
    expected: { type: 'SuiForceClosePage', clientPageId: -7 },
  },
  {
    name: 'SuiEventNotification',
    parser: parseSuiEventNotification,
    packet: () => encodeSuiEventNotification({
      pageId: 42,
      subscribedEventIndex: 1,
      baselineCommandCount: 2,
      subscribedProperties: ['row_0', 'confirm'],
    }),
    expected: {
      type: 'SuiEventNotification',
      pageId: 42,
      subscribedEventIndex: 1,
      baselineCommandCount: 2,
      subscribedProperties: ['row_0', 'confirm'],
    },
  },
  {
    name: 'ObjectMenuSelectMessage::MESSAGE_TYPE',
    parser: parseObjectMenuSelectMessage,
    packet: () => encodeObjectMenuSelectMessage({ playerId: '9876543210', selectedItemId: 21 }),
    expected: { type: 'ObjectMenuSelectMessage::MESSAGE_TYPE', playerId: '9876543210', selectedItemId: 21 },
  },
  {
    name: 'EnterStructurePlacementModeMessage',
    parser: parseEnterStructurePlacementModeMessage,
    packet: () => encodeEnterStructurePlacementModeMessage({
      deedNetworkId: '555666777',
      structureSharedObjectTemplateName: 'object/building/player/shared_player_house_tatooine_small_style_01.iff',
    }),
    expected: {
      type: 'EnterStructurePlacementModeMessage',
      deedNetworkId: '555666777',
      structureSharedObjectTemplateName: 'object/building/player/shared_player_house_tatooine_small_style_01.iff',
    },
  },
  {
    name: 'AttributeListMessage',
    parser: parseAttributeListMessage,
    packet: () => encodeAttributeListMessage({
      networkId: '111222333',
      staticItemName: 'item_armor_01',
      data: [
        { name: 'condition', value: '100/100' },
        { name: 'weight', value: '2.5' },
      ],
      revision: 9,
    }),
    expected: {
      type: 'AttributeListMessage',
      networkId: '111222333',
      staticItemName: 'item_armor_01',
      data: [
        { name: 'condition', value: '100/100' },
        { name: 'weight', value: '2.5' },
      ],
      revision: 9,
    },
  },
  {
    name: 'ClientPermissionsMessage',
    parser: parseClientPermissionsMessage,
    packet: () => encodeClientPermissionsMessage({
      canLogin: true,
      canCreateRegularCharacter: true,
      canCreateJediCharacter: false,
      canSkipTutorial: true,
      isAdmin: false,
    }),
    expected: {
      type: 'ClientPermissionsMessage',
      canLogin: true,
      canCreateRegularCharacter: true,
      canCreateJediCharacter: false,
      canSkipTutorial: true,
      isAdmin: false,
    },
  },
  {
    name: 'CmdStartScene',
    parser: parseCmdStartScene,
    packet: () => encodeCmdStartScene({
      disableWorldSnapshot: false,
      objectId: '10000001',
      sceneName: 'tatooine',
      startPosition: { x: 3528.0, y: 5.0, z: -4804.0 },
      startYaw: 1.5,
      templateName: 'object/creature/player/shared_human_male.iff',
      timeSeconds: '1700000000',
      serverEpoch: 123456,
    }),
    expected: {
      type: 'CmdStartScene',
      disableWorldSnapshot: false,
      objectId: '10000001',
      sceneName: 'tatooine',
      startPosition: { x: 3528.0, y: 5.0, z: -4804.0 },
      startYaw: 1.5,
      templateName: 'object/creature/player/shared_human_male.iff',
      timeSeconds: '1700000000',
      serverEpoch: 123456,
    },
  },
  {
    name: 'CmdSceneReady',
    parser: parseCmdSceneReady,
    packet: () => encodeCmdSceneReady(),
    expected: { type: 'CmdSceneReady' },
  },
  {
    name: 'SceneEndBaselines',
    parser: parseSceneEndBaselines,
    packet: () => encodeSceneEndBaselines('444555666'),
    expected: { type: 'SceneEndBaselines', networkId: '444555666' },
  },
  {
    name: 'SceneCreateObjectByName',
    parser: parseSceneCreateObjectByName,
    packet: () => encodeSceneCreateObjectByName({
      networkId: '777888999',
      transform: sampleTransform,
      templateName: 'object/tangible/terminal/shared_terminal_mission.iff',
      hyperspace: true,
    }),
    expected: {
      type: 'SceneCreateObjectByName',
      networkId: '777888999',
      transform: sampleTransform,
      templateName: 'object/tangible/terminal/shared_terminal_mission.iff',
      hyperspace: true,
    },
  },
  {
    name: 'SceneCreateObjectByCrc',
    parser: parseSceneCreateObjectByCrc,
    packet: () => encodeSceneCreateObjectByCrc({
      networkId: '777888998',
      transform: sampleTransform,
      templateCrc: 0xdeadbeef,
      hyperspace: false,
    }),
    expected: {
      type: 'SceneCreateObjectByCrc',
      networkId: '777888998',
      transform: sampleTransform,
      templateCrc: 0xdeadbeef,
      hyperspace: false,
    },
  },
  {
    name: 'SceneDestroyObject',
    parser: parseSceneDestroyObject,
    packet: () => encodeSceneDestroyObject({ networkId: '777888999', hyperspace: true }),
    expected: { type: 'SceneDestroyObject', networkId: '777888999', hyperspace: true },
  },
  {
    name: 'UpdateContainmentMessage',
    parser: parseUpdateContainmentMessage,
    packet: () => encodeUpdateContainmentMessage({ networkId: '123', containerId: '456', slotArrangement: -1 }),
    expected: { type: 'UpdateContainmentMessage', networkId: '123', containerId: '456', slotArrangement: -1 },
  },
  {
    name: 'LogoutMessage',
    parser: parseLogoutMessage,
    packet: () => encodeLogoutMessage(),
    expected: { type: 'LogoutMessage' },
  },
  {
    name: 'ErrorMessage',
    parser: parseErrorMessage,
    packet: () => encodeErrorMessage({ errorName: 'ERR_AUTH', description: 'Denied', fatal: true }),
    expected: { type: 'ErrorMessage', errorName: 'ERR_AUTH', description: 'Denied', fatal: true },
  },
];

test('exports all 17 core world and SUI message names', () => {
  assert.equal(CORE_WORLD_MESSAGE_NAMES.length, 17);
  assert.deepEqual([...CORE_WORLD_MESSAGE_NAMES], FIXTURES.map((f) => f.name));
});

test('all 17 messages round-trip accurately via encoder, parser, and dispatcher', () => {
  for (const fx of FIXTURES) {
    const pkt = fx.packet();
    const direct = fx.parser(pkt);
    const dispatched = parseCoreWorldMessage(pkt);
    assert.deepEqual(direct, fx.expected, `direct ${fx.name}`);
    assert.deepEqual(dispatched, direct, `dispatch ${fx.name}`);
  }
});

test('every truncation length 0..len-1, trailing bytes, bad memberCount, and bad opcode are rejected', () => {
  for (const fx of FIXTURES) {
    const pkt = fx.packet();
    for (let len = 0; len < pkt.length; len += 1) {
      const slice = pkt.subarray(0, len);
      assertProtocolError(() => fx.parser(slice), `${fx.name} truncated to ${len}/${pkt.length}`);
      assertProtocolError(() => parseCoreWorldMessage(slice), `dispatch ${fx.name} truncated to ${len}/${pkt.length}`);
    }
    assertProtocolError(() => fx.parser(cat(pkt, u8(0))), `${fx.name} trailing byte`);
    assertProtocolError(() => parseCoreWorldMessage(cat(pkt, u8(0))), `dispatch ${fx.name} trailing byte`);

    const badMembers = Buffer.from(pkt);
    badMembers.writeUInt16LE(badMembers.readUInt16LE(0) + 1, 0);
    assertProtocolError(() => fx.parser(badMembers), `${fx.name} bad memberCount`);

    const badOpcode = Buffer.from(pkt);
    badOpcode.writeUInt32LE((badOpcode.readUInt32LE(2) ^ 1) >>> 0, 2);
    assertProtocolError(() => fx.parser(badOpcode), `${fx.name} bad opcode`);
  }

  assert.equal(parseCoreWorldMessage(msg('UnknownWorldMessage', u32(0))), undefined);
});

test('strict validation rejects invalid SuiCommand enum, bool > 1, non-finite float, and huge counts', () => {
  // Invalid SuiCommand type (9 > SCT_addDataSource=8)
  const badSuiCmd = msg(
    'SuiCreatePageMessage',
    cat(
      i32(1), str('Script.box'),
      u32(1), u8(9), u32(0), u32(0),
      id64('0'), f32(0), f32(0), f32(0), f32(0),
    ),
  );
  assertProtocolError(() => parseSuiCreatePageMessage(badSuiCmd), 'SuiCommand enum=9');
  assertInvalidError(() => encodeSuiCreatePageMessage({
    pageId: 1, pageName: 'x', commands: [{ type: 9 }],
  }), 'encode SuiCommand enum=9');

  // Invalid bool in ClientPermissionsMessage (value 2)
  const badPerms = msg('ClientPermissionsMessage', u8(1), u8(2), u8(0), u8(0), u8(0));
  assertProtocolError(() => parseClientPermissionsMessage(badPerms), 'ClientPermissions bool=2');

  // Missing trailing hyperspace bool in SceneDestroyObject (2 fields instead of 3)
  const shortDestroy = cat(u16(2), u32(opcode('SceneDestroyObject')), id64('1'));
  assertProtocolError(() => parseSceneDestroyObject(shortDestroy), 'SceneDestroyObject missing hyperspace');

  // Missing slotArrangement in UpdateContainmentMessage
  const shortContain = cat(u16(3), u32(opcode('UpdateContainmentMessage')), id64('1'), id64('2'));
  assertProtocolError(() => parseUpdateContainmentMessage(shortContain), 'UpdateContainment missing slotArrangement');

  // NaN maxRangeFromObject in SuiCreatePageMessage
  const nanRange = msg(
    'SuiCreatePageMessage',
    cat(i32(1), str('x'), u32(0), id64('0'), f32(0), f32(0), f32(0), f32(Number.NaN)),
  );
  assertProtocolError(() => parseSuiCreatePageMessage(nanRange), 'SuiCreatePage NaN range');

  // float32 overflow (finite in float64, Infinity in float32) rejected at encode time
  assertInvalidError(() => encodeSuiCreatePageMessage({
    pageId: 1, pageName: 'x', commands: [], maxRangeFromObject: 1e40,
  }), 'encode float32 overflow (1e40)');
  assertInvalidError(() => encodeCmdStartScene({
    objectId: '1', sceneName: 'tatooine', startPosition: { x: 0, y: 0, z: 0 }, startYaw: -1e40, templateName: 't',
  }), 'encode float32 overflow (-1e40)');

  // Extended count bomb in SuiEventNotification and AttributeListMessage
  assertProtocolError(
    () => parseSuiEventNotification(msg('SuiEventNotification', i32(1), i32(0), cat(u32(0xffffffff), u32(0)))),
    'SuiEventNotification count bomb',
  );
  assertProtocolError(
    () => parseAttributeListMessage(msg('AttributeListMessage', id64('1'), str(''), u32(0xffffffff), i32(0))),
    'AttributeListMessage count bomb',
  );

  // Confirm raw wire encoding of SuiEventNotification matches AutoDeltaVector<Unicode::String>
  const rawNotify = msg('SuiEventNotification', i32(10), i32(2), cat(u32(1), u32(1), wide('ok')));
  assert.deepEqual(parseSuiEventNotification(rawNotify), {
    type: 'SuiEventNotification',
    pageId: 10,
    subscribedEventIndex: 2,
    baselineCommandCount: 1,
    subscribedProperties: ['ok'],
  });
});

test('adversarial fuzzing of core world packets never throws unexpected errors', () => {
  const rng = makeRng(0x8badf00d);
  for (let i = 0; i < 200; i += 1) {
    const fx = FIXTURES[rng() % FIXTURES.length];
    const buf = Buffer.from(fx.packet());
    buf[rng() % buf.length] ^= (1 + (rng() % 255)) & 0xff;
    try {
      const res = parseCoreWorldMessage(buf);
      assert.ok(res === undefined || CORE_WORLD_MESSAGE_NAMES.includes(res.type));
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
  for (let i = 0; i < 200; i += 1) {
    const buf = Buffer.alloc(rng() % 128);
    for (let j = 0; j < buf.length; j += 1) buf[j] = rng() & 0xff;
    try {
      const res = parseCoreWorldMessage(buf);
      assert.ok(res === undefined || CORE_WORLD_MESSAGE_NAMES.includes(res.type));
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
});
