import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import { LoginError, Reader, opcode } from '../lib/login.js';
import { commandLine, menuRequest, movement, teleportAck } from '../lib/world-messages.js';
import {
  BUFF_BUILDER_ORIGIN,
  CM_CODES,
  CM_FLAGS,
  CM_NAMES,
  COMBAT_SPAM_DATA_TYPE,
  COMMAND_TIMER_FLAGS,
  OBJ_CONTROLLER_MESSAGE_OPCODE,
  OBJECT_MENU_FLAGS,
  SECURE_TRADE_MESSAGE_ID,
  SOCIAL_FLAGS,
  SUPPORTED_CM_CODES,
  decodeBuffBuilderChange,
  decodeBuffBuilderStart,
  decodeCombatSpam,
  decodeCommandQueueEnqueue,
  decodeCommandQueueRemove,
  decodeCommandTimer,
  decodeDataTransform,
  decodeDataTransformWithParent,
  decodeMissionDetailsRequest,
  decodeMissionListRequest,
  decodeObjectMenuRequest,
  decodePosture,
  decodePushCreature,
  decodeQuestTaskCounterData,
  decodeQuestTaskLocationData,
  decodeQuestTaskTimerData,
  decodeResourceEmptyHopper,
  decodeSecureTrade,
  decodeShowCombatText,
  decodeShowFlyText,
  decodeSitOnObject,
  decodeSocial,
  decodeSpatialChat,
  decodeTeleportAck,
  encodeControllerPayload,
  encodeObjControllerMessage,
  hasControllerCodec,
  parseControllerPayload,
  parseObjControllerMessage,
} from '../lib/parity/controller-messages.js';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

function parseDefEnum() {
  const defPath = join(
    repoRoot,
    'native/source/engine/shared/library/sharedFoundation/src/shared/GameControllerMessage.def',
  );
  const src = readFileSync(defPath, 'utf8');
  const match = /enum\s+GameControllerMessage\s*\{([^}]*)\}/.exec(src);
  assert.ok(match, 'enum GameControllerMessage not found in GameControllerMessage.def');
  const body = match[1].replace(/\/\/.*/g, '');
  const map = {};
  let val = 0;
  for (const raw of body.split(',')) {
    const item = raw.trim();
    if (!item) continue;
    if (item.includes('=')) {
      const [name, num] = item.split('=', 2).map((s) => s.trim());
      val = Number.parseInt(num, 0);
      map[name] = val;
    } else {
      map[item] = val;
    }
    val += 1;
  }
  return map;
}

function approxDeepEqual(actual, expected, eps = 1e-5) {
  if (typeof expected === 'number') {
    if (Number.isInteger(expected) && Number.isInteger(actual)) {
      assert.equal(actual, expected);
    } else {
      assert.ok(
        Math.abs(actual - expected) <= eps,
        `Expected ${actual} to be within ${eps} of ${expected}`,
      );
    }
    return;
  }
  if (expected === null || typeof expected !== 'object') {
    assert.deepEqual(actual, expected);
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual));
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < expected.length; i += 1) {
      approxDeepEqual(actual[i], expected[i], eps);
    }
    return;
  }
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  for (const key of Object.keys(expected)) {
    approxDeepEqual(actual[key], expected[key], eps);
  }
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
}

test('CM_CODES and CM_NAMES match native GameControllerMessage.def exactly', () => {
  const nativeMap = parseDefEnum();
  assert.deepEqual(CM_CODES, nativeMap);
  assert.equal(Object.keys(CM_CODES).length, 838);
  assert.equal(CM_CODES.CM_COUNT, 1252);
  assert.equal(Object.keys(CM_NAMES).length, Object.keys(CM_CODES).length - 1);
  for (const [name, code] of Object.entries(CM_CODES)) {
    if (name === 'CM_COUNT') continue;
    assert.equal(CM_NAMES[code], name, `Reverse mismatch for ${name} (${code})`);
  }
  assert.equal(CM_FLAGS.SEND | CM_FLAGS.RELIABLE | CM_FLAGS.DEST_AUTH_SERVER, 0x23);
  assert.equal(CM_FLAGS.DEST_ALL_CLIENT, CM_FLAGS.DEST_AUTH_CLIENT | CM_FLAGS.DEST_PROXY_CLIENT);
  assert.equal(CM_FLAGS.DEST_ALL_SERVER, CM_FLAGS.DEST_AUTH_SERVER | CM_FLAGS.DEST_PROXY_SERVER);
  assert.equal(CM_FLAGS.DEST_ALL, CM_FLAGS.DEST_ALL_CLIENT | CM_FLAGS.DEST_ALL_SERVER);
  assert.equal(CM_FLAGS.SOURCE_REMOTE, CM_FLAGS.SOURCE_REMOTE_SERVER | CM_FLAGS.SOURCE_REMOTE_CLIENT);
  assert.equal(OBJ_CONTROLLER_MESSAGE_OPCODE, opcode('ObjControllerMessage'));
  assert.ok(SUPPORTED_CM_CODES.length >= 25);
  assert.equal(Object.isFrozen(CM_CODES), true);
  assert.equal(Object.isFrozen(CM_NAMES), true);
});

const FIXTURES = [
  {
    label: 'CM_netUpdateTransform',
    code: CM_CODES.CM_netUpdateTransform,
    decode: decodeDataTransform,
    payload: {
      syncStamp: 0x12345678,
      sequenceNumber: -42,
      transform: {
        quaternion: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
        position: { x: 100.5, y: 12.25, z: -300.75 },
      },
      speed: 5.5,
      lookAtYaw: 1.25,
      useLookAtYaw: true,
    },
    exactBytes: 45,
  },
  {
    label: 'CM_netUpdateTransformWithParent',
    code: CM_CODES.CM_netUpdateTransformWithParent,
    decode: decodeDataTransformWithParent,
    payload: {
      syncStamp: 999,
      sequenceNumber: 17,
      parent: '100000000001',
      transform: {
        quaternion: { x: 0, y: 0, z: 0, w: 1 },
        position: { x: 1.5, y: 0, z: -2.5 },
      },
      speed: 2.0,
      lookAtYaw: -0.5,
      useLookAtYaw: false,
    },
    exactBytes: 53,
  },
  {
    label: 'CM_clientResourceHarvesterEmptyHopper',
    code: CM_CODES.CM_clientResourceHarvesterEmptyHopper,
    decode: decodeResourceEmptyHopper,
    payload: {
      playerId: '1001',
      harvesterId: '2002',
      resourceId: '3003',
      amount: 15000,
      discard: true,
      sequenceId: 7,
    },
    exactBytes: 30,
  },
  {
    label: 'CM_spatialChatSend',
    code: CM_CODES.CM_spatialChatSend,
    decode: decodeSpatialChat,
    payload: {
      sourceId: '123456789012',
      targetId: '0',
      text: 'Hello Mos Eisley!',
      flags: 0x101,
      volume: 10,
      chatType: 2,
      moodType: 3,
      language: 1,
      outOfBand: 'oob',
      sourceName: 'Obi-Wan',
    },
  },
  {
    label: 'CM_spatialChatReceive',
    code: CM_CODES.CM_spatialChatReceive,
    decode: decodeSpatialChat,
    payload: {
      sourceId: '555',
      targetId: '666',
      text: 'May the Force be with you',
      flags: 0,
      volume: 15,
      chatType: 1,
      moodType: 0,
      language: 0,
      outOfBand: '',
      sourceName: 'Luke',
    },
  },
  {
    label: 'CM_missionListRequest',
    code: CM_CODES.CM_missionListRequest,
    decode: decodeMissionListRequest,
    payload: { flags: 3, sequenceId: 9, terminalId: '777777' },
    exactBytes: 10,
  },
  {
    label: 'CM_missionDetailsRequest',
    code: CM_CODES.CM_missionDetailsRequest,
    decode: decodeMissionDetailsRequest,
    payload: { missionData: '888888', terminalId: '777777', sequenceId: 12 },
    exactBytes: 17,
  },
  {
    label: 'CM_secureTrade',
    code: CM_CODES.CM_secureTrade,
    decode: decodeSecureTrade,
    payload: {
      tradeMessageId: SECURE_TRADE_MESSAGE_ID.TMI_RequestTrade,
      initiator: '111',
      recipient: '222',
    },
    exactBytes: 20,
  },
  {
    label: 'CM_commandQueueEnqueue',
    code: CM_CODES.CM_commandQueueEnqueue,
    decode: decodeCommandQueueEnqueue,
    payload: {
      sequenceId: 42,
      commandHash: opcode('burstrun'),
      targetId: '987654321',
      params: 'arg1 arg2',
    },
  },
  {
    label: 'CM_commandQueueRemove',
    code: CM_CODES.CM_commandQueueRemove,
    decode: decodeCommandQueueRemove,
    payload: {
      sequenceId: 42,
      waitTime: 1.5,
      status: 0,
      statusDetail: -3,
    },
    exactBytes: 16,
  },
  {
    label: 'CM_socialReceive',
    code: CM_CODES.CM_socialReceive,
    decode: decodeSocial,
    payload: {
      sourceId: '10',
      targetId: '20',
      socialType: 77,
      flags: SOCIAL_FLAGS.F_animationOk | SOCIAL_FLAGS.F_textOk,
      animationOk: true,
      textOk: true,
    },
    exactBytes: 21,
  },
  {
    label: 'CM_setPosture',
    code: CM_CODES.CM_setPosture,
    decode: decodePosture,
    payload: { posture: 8, isClientImmediate: true },
    exactBytes: 2,
  },
  {
    label: 'CM_combatSpam (weapon object hit)',
    code: CM_CODES.CM_combatSpam,
    decode: decodeCombatSpam,
    payload: {
      dataType: COMBAT_SPAM_DATA_TYPE.ATTACK_DATA_WEAPON_OBJECT,
      attacker: '100',
      attackerPosition: { x: 1, y: 2, z: 3 },
      defender: '200',
      defenderPosition: { x: 4, y: 5, z: 6 },
      weapon: '300',
      weaponName: null,
      attackName: { table: 'cmd_n', tableIndex: 0, text: 'attack' },
      success: true,
      armor: '400',
      rawDamage: 250,
      damageType: 1,
      elementalDamage: 30,
      elementalDamageType: 2,
      bleedDamage: 10,
      critDamage: 50,
      blockedDamage: 15,
      finalDamage: 215,
      hitLocation: 3,
      crushing: false,
      strikethrough: true,
      strikethroughAmount: 0.25,
      evadeResult: true,
      evadeAmount: 0.125,
      blockResult: true,
      block: 40,
      dodge: false,
      parry: false,
      spamMessage: '',
      critical: true,
      glancing: false,
      proc: true,
      spamType: 2,
    },
  },
  {
    label: 'CM_combatSpam (weapon object miss)',
    code: CM_CODES.CM_combatSpam,
    decode: decodeCombatSpam,
    payload: {
      dataType: COMBAT_SPAM_DATA_TYPE.ATTACK_DATA_WEAPON_OBJECT,
      attacker: '101',
      attackerPosition: { x: 0, y: 0, z: 0 },
      defender: '202',
      defenderPosition: { x: 5, y: 0, z: 0 },
      weapon: '303',
      weaponName: null,
      attackName: { table: 'cmd_n', tableIndex: 0, text: 'defaultattack' },
      success: false,
      armor: '0',
      rawDamage: 0,
      damageType: 0,
      elementalDamage: 0,
      elementalDamageType: 0,
      bleedDamage: 0,
      critDamage: 0,
      blockedDamage: 0,
      finalDamage: 0,
      hitLocation: 0,
      crushing: false,
      strikethrough: false,
      strikethroughAmount: 0,
      evadeResult: false,
      evadeAmount: 0,
      blockResult: false,
      block: 0,
      dodge: true,
      parry: false,
      spamMessage: '',
      critical: false,
      glancing: true,
      proc: false,
      spamType: 1,
    },
  },
  {
    label: 'CM_combatSpam (weapon name hit)',
    code: CM_CODES.CM_combatSpam,
    decode: decodeCombatSpam,
    payload: {
      dataType: COMBAT_SPAM_DATA_TYPE.ATTACK_DATA_WEAPON_NAME,
      attacker: '101',
      attackerPosition: { x: -1, y: 2, z: -3 },
      defender: '202',
      defenderPosition: { x: 5, y: 2, z: 1 },
      weapon: '0',
      weaponName: { table: 'weapon_n', tableIndex: 5, text: 'unarmed' },
      attackName: { table: 'cmd_n', tableIndex: 0, text: 'punch' },
      success: true,
      armor: '0',
      rawDamage: 120,
      damageType: 1,
      elementalDamage: 0,
      elementalDamageType: 0,
      bleedDamage: 0,
      critDamage: 0,
      blockedDamage: 0,
      finalDamage: 120,
      hitLocation: 0,
      crushing: true,
      strikethrough: false,
      strikethroughAmount: 0,
      evadeResult: false,
      evadeAmount: 0,
      blockResult: false,
      block: 0,
      dodge: false,
      parry: false,
      spamMessage: '',
      critical: false,
      glancing: false,
      proc: false,
      spamType: 0,
    },
  },
  {
    label: 'CM_combatSpam (message data)',
    code: CM_CODES.CM_combatSpam,
    decode: decodeCombatSpam,
    payload: {
      dataType: COMBAT_SPAM_DATA_TYPE.MESSAGE_DATA,
      attacker: '101',
      attackerPosition: { x: 1, y: 1, z: 1 },
      defender: '0',
      defenderPosition: { x: 0, y: 0, z: 0 },
      weapon: '0',
      weaponName: null,
      attackName: null,
      success: false,
      armor: '0',
      rawDamage: 0,
      damageType: 0,
      elementalDamage: 0,
      elementalDamageType: 0,
      bleedDamage: 0,
      critDamage: 0,
      blockedDamage: 0,
      finalDamage: 0,
      hitLocation: 0,
      crushing: false,
      strikethrough: false,
      strikethroughAmount: 0,
      evadeResult: false,
      evadeAmount: 0,
      blockResult: false,
      block: 0,
      dodge: false,
      parry: false,
      spamMessage: 'Target absorbed the blast',
      critical: false,
      glancing: false,
      proc: true,
      spamType: 4,
    },
  },
  {
    label: 'CM_sitOnObject',
    code: CM_CODES.CM_sitOnObject,
    decode: decodeSitOnObject,
    payload: { chairCellId: '444444', chairPosition: { x: 2.25, y: 0.5, z: -4.75 } },
    exactBytes: 20,
  },
  {
    label: 'CM_teleportAck',
    code: CM_CODES.CM_teleportAck,
    decode: decodeTeleportAck,
    payload: { sequenceId: 12345 },
    exactBytes: 4,
  },
  {
    label: 'CM_objectMenuRequest',
    code: CM_CODES.CM_objectMenuRequest,
    decode: decodeObjectMenuRequest,
    payload: {
      targetId: '500',
      requestorId: '600',
      entries: [
        {
          id: 1,
          parent: 0,
          menuItemType: 7,
          flags: OBJECT_MENU_FLAGS.F_enabled,
          label: '',
        },
        {
          id: 2,
          parent: 1,
          menuItemType: 21,
          flags: OBJECT_MENU_FLAGS.F_enabled | OBJECT_MENU_FLAGS.F_serverNotify,
          label: 'Use',
        },
      ],
      sequence: 5,
    },
  },
  {
    label: 'CM_objectMenuResponse',
    code: CM_CODES.CM_objectMenuResponse,
    decode: decodeObjectMenuRequest,
    payload: {
      targetId: '500',
      requestorId: '600',
      entries: [],
      sequence: 6,
    },
    exactBytes: 21,
  },
  {
    label: 'CM_showFlyText',
    code: CM_CODES.CM_showFlyText,
    decode: decodeShowFlyText,
    payload: {
      emitterId: '700',
      outputTextId: { table: 'cbt_spam', tableIndex: 0, text: 'miss' },
      outputTextOOB: '',
      scale: 1.5,
      r: 255,
      g: 128,
      b: 64,
      flags: 0x01020304, // confirms uint32 width
    },
  },
  {
    label: 'CM_buffBuilderChange',
    code: CM_CODES.CM_buffBuilderChange,
    decode: decodeBuffBuilderChange,
    payload: {
      bufferId: '800',
      recipientId: '801',
      startingTime: 1700000000,
      bufferRequiredCredits: 5000,
      accepted: true,
      origin: BUFF_BUILDER_ORIGIN.O_BUFFER,
      components: [
        { name: 'precision', count: 2, expertiseModifier: 1 },
        { name: 'constitution', count: 5, expertiseModifier: 0 },
      ],
    },
  },
  {
    label: 'CM_buffBuilderCancel',
    code: CM_CODES.CM_buffBuilderCancel,
    decode: decodeBuffBuilderChange,
    payload: {
      bufferId: '800',
      recipientId: '801',
      startingTime: 1700000001,
      bufferRequiredCredits: 0,
      accepted: false,
      origin: BUFF_BUILDER_ORIGIN.O_RECIPIENT,
      components: [],
    },
    exactBytes: 33,
  },
  {
    label: 'CM_buffBuilderStart',
    code: CM_CODES.CM_buffBuilderStart,
    decode: decodeBuffBuilderStart,
    payload: { bufferId: '800', recipientId: '801' },
    exactBytes: 16,
  },
  {
    label: 'CM_questTaskCounterData',
    code: CM_CODES.CM_questTaskCounterData,
    decode: decodeQuestTaskCounterData,
    payload: {
      questName: 'quest/kill_womp_rats',
      taskId: 3,
      sourceName: 'Womp Rat',
      counter: 4,
      counterMax: 10,
    },
  },
  {
    label: 'CM_pushCreature',
    code: CM_CODES.CM_pushCreature,
    decode: decodePushCreature,
    payload: {
      attacker: '900',
      defender: '901',
      attackerPos: { x: 10, y: 20, z: 30 },
      defenderPos: { x: 12, y: 20, z: 31 },
      distance: 4.5,
    },
    exactBytes: 44,
  },
  {
    label: 'CM_questTaskTimerData',
    code: CM_CODES.CM_questTaskTimerData,
    decode: decodeQuestTaskTimerData,
    payload: {
      questName: 'quest/escort_vip',
      taskId: 1,
      sourceName: 'Timer',
      timerLength: 120,
    },
  },
  {
    label: 'CM_commandTimer (cooldown + cooldown2 + warmup)',
    code: CM_CODES.CM_commandTimer,
    decode: decodeCommandTimer,
    payload: {
      flags:
        (1 << COMMAND_TIMER_FLAGS.F_warmup) |
        (1 << COMMAND_TIMER_FLAGS.F_cooldown) |
        (1 << COMMAND_TIMER_FLAGS.F_cooldown2),
      sequenceId: 99,
      commandNameCrc: opcode('snipe'),
      cooldownGroup: 4,
      cooldownGroup2: 9,
      times: {
        warmup: { current: 0.5, max: 1.5 },
        cooldown: { current: 3.0, max: 10.0 },
        cooldown2: { current: 1.0, max: 2.0 },
      },
    },
    exactBytes: 41,
  },
  {
    label: 'CM_commandTimer (no cooldown groups)',
    code: CM_CODES.CM_commandTimer,
    decode: decodeCommandTimer,
    payload: {
      flags: 1 << COMMAND_TIMER_FLAGS.F_execute,
      sequenceId: 100,
      commandNameCrc: opcode('attack'),
      cooldownGroup: -1,
      cooldownGroup2: -1,
      times: {
        execute: { current: 0.25, max: 0.75 },
      },
    },
    exactBytes: 17,
  },
  {
    label: 'CM_showCombatText',
    code: CM_CODES.CM_showCombatText,
    decode: decodeShowCombatText,
    payload: {
      defenderId: '701',
      attackerId: '702',
      outputTextId: { table: '', tableIndex: 0, text: '' },
      outputTextOOB: 'CRIT 999!',
      scale: 2.0,
      r: 255,
      g: 0,
      b: 0,
      flags: 0x05, // uint8 width
    },
  },
  {
    label: 'CM_questTaskLocationData',
    code: CM_CODES.CM_questTaskLocationData,
    decode: decodeQuestTaskLocationData,
    payload: {
      questName: 'quest/visit_cantina',
      taskId: 2,
      location: {
        coordinates: { x: 3520.5, y: 5.0, z: -4800.25 },
        cell: '0',
        sceneIdCrc: opcode('tatooine'),
      },
    },
  },
];

test('all controller codecs round-trip standalone and inside ObjControllerMessage', () => {
  for (const fx of FIXTURES) {
    assert.equal(hasControllerCodec(fx.code), true, `${fx.label} should be registered`);
    const encoded = encodeControllerPayload(fx.code, fx.payload);
    if (fx.exactBytes !== undefined) {
      assert.equal(encoded.length, fx.exactBytes, `${fx.label} byte length`);
    }
    const decodedDirect = fx.decode(encoded);
    approxDeepEqual(decodedDirect, fx.payload);

    // Also via plain Uint8Array (non-Buffer)
    const plain = new Uint8Array(encoded);
    const viaDispatch = parseControllerPayload(CM_NAMES[fx.code], plain);
    assert.equal(viaDispatch.decoded, true, `${fx.label} via dispatch`);
    approxDeepEqual(viaDispatch.payload, fx.payload);

    // Full ObjControllerMessage envelope round-trip
    const packet = encodeObjControllerMessage({
      flags: CM_FLAGS.SEND | CM_FLAGS.RELIABLE | CM_FLAGS.DEST_AUTH_CLIENT,
      code: fx.code,
      target: '100000000999',
      value: 1.5,
      payload: fx.payload,
    });
    const env = parseObjControllerMessage(packet);
    assert.equal(env.flags, CM_FLAGS.SEND | CM_FLAGS.RELIABLE | CM_FLAGS.DEST_AUTH_CLIENT);
    assert.equal(env.code, fx.code);
    assert.equal(env.name, CM_NAMES[fx.code]);
    assert.equal(env.target, '100000000999');
    assert.equal(env.value, 1.5);
    assert.equal(env.decoded, true);
    approxDeepEqual(env.payload, fx.payload);
    assert.deepEqual(new Uint8Array(env.rawPayload), encoded);
  }
});

test('interop with existing lib/world-messages.js ObjControllerMessage builders', () => {
  const cmdPkt = commandLine('123456789', 7, '/sitserver now', '999999');
  const cmd = parseObjControllerMessage(cmdPkt);
  assert.equal(cmd.name, 'CM_commandQueueEnqueue');
  assert.equal(cmd.target, '123456789');
  assert.equal(cmd.payload.sequenceId, 7);
  assert.equal(cmd.payload.commandHash, opcode('sitserver'));
  assert.equal(cmd.payload.targetId, '999999');
  assert.equal(cmd.payload.params, 'now');

  const tpPkt = teleportAck('123456789', 55);
  const tp = parseObjControllerMessage(tpPkt);
  assert.equal(tp.name, 'CM_teleportAck');
  assert.equal(tp.payload.sequenceId, 55);

  const menuPkt = menuRequest('123456789', '555666', 11, true, false);
  const menu = parseObjControllerMessage(menuPkt);
  assert.equal(menu.name, 'CM_objectMenuRequest');
  assert.equal(menu.payload.targetId, '555666');
  assert.equal(menu.payload.requestorId, '123456789');
  assert.equal(menu.payload.sequence, 11);
  assert.equal(menu.payload.entries.length, 2);

  const mvWorld = parseObjControllerMessage(
    movement('123456789', 12, 3456, { parent: '0', position: [10, 2, -5], yaw: 1.0 }, 4.5),
  );
  assert.equal(mvWorld.name, 'CM_netUpdateTransform');
  assert.equal(mvWorld.payload.syncStamp, 3456);
  assert.equal(mvWorld.payload.sequenceNumber, 12);
  assert.equal(mvWorld.payload.speed, 4.5);
  approxDeepEqual(mvWorld.payload.transform.position, { x: 10, y: 2, z: -5 });

  const mvParent = parseObjControllerMessage(
    movement('123456789', 13, 3457, { parent: '444333', position: [1, 0, -2], yaw: 0 }, 0),
  );
  assert.equal(mvParent.name, 'CM_netUpdateTransformWithParent');
  assert.equal(mvParent.payload.parent, '444333');
  assert.equal(mvParent.payload.sequenceNumber, 13);
});

test('unknown CM_* codes pass through raw bytes safely', () => {
  assert.equal(hasControllerCodec(CM_CODES.CM_nothing), false);
  assert.equal(hasControllerCodec(999999), false);
  assert.equal(hasControllerCodec('CM_doesNotExist'), false);
  const raw = new Uint8Array([1, 2, 3, 4, 5]);
  const pkt = encodeObjControllerMessage({ code: 999999, target: '1', rawPayload: raw });
  const env = parseObjControllerMessage(pkt);
  assert.equal(env.code, 999999);
  assert.equal(env.name, null);
  assert.equal(env.decoded, false);
  assert.equal(env.payload, null);
  assert.deepEqual(new Uint8Array(env.rawPayload), raw);
});

test('adversarial truncation, trailing bytes, and malformed field guards', () => {
  for (const fx of FIXTURES) {
    const encoded = encodeControllerPayload(fx.code, fx.payload);
    // Every strict prefix must throw LoginError('protocol')
    for (let len = 0; len < encoded.length; len += 1) {
      assert.throws(
        () => parseControllerPayload(fx.code, encoded.subarray(0, len)),
        (err) => err instanceof LoginError && err.code === 'protocol',
        `${fx.label} accepted truncated len=${len}/${encoded.length}`,
      );
    }
    // Any trailing byte must throw LoginError('protocol')
    assert.throws(
      () => parseControllerPayload(fx.code, Buffer.concat([encoded, Buffer.of(0)])),
      (err) => err instanceof LoginError && err.code === 'protocol',
      `${fx.label} accepted trailing byte`,
    );
  }

  // Invalid ObjControllerMessage envelopes
  const valid = encodeObjControllerMessage({
    code: CM_CODES.CM_setPosture,
    target: '1',
    payload: { posture: 0, isClientImmediate: false },
  });
  for (let len = 0; len < 26; len += 1) {
    assert.throws(
      () => parseObjControllerMessage(valid.subarray(0, len)),
      (err) => err instanceof LoginError && err.code === 'protocol',
    );
  }
  const badMembers = Buffer.from(valid);
  badMembers.writeUInt16LE(4, 0);
  assert.throws(() => parseObjControllerMessage(badMembers), LoginError);

  const badOpcode = Buffer.from(valid);
  badOpcode.writeUInt32LE(0xdeadbeef, 2);
  assert.throws(() => parseObjControllerMessage(badOpcode), LoginError);

  const nanValue = Buffer.from(valid);
  nanValue.writeFloatLE(Number.NaN, 22);
  assert.throws(() => parseObjControllerMessage(nanValue), LoginError);

  // Invalid bool bytes
  assert.throws(() => decodePosture(Buffer.from([0, 2])), LoginError);
  assert.throws(() => decodePosture(Buffer.from([0, 255])), LoginError);

  // Invalid combatSpam dataType
  assert.throws(() => decodeCombatSpam(Buffer.from([3, ...new Array(40).fill(0)])), LoginError);

  // Negative / oversized vector counts
  const badMenu = Buffer.alloc(21);
  badMenu.writeInt32LE(-1, 16);
  assert.throws(() => decodeObjectMenuRequest(badMenu), LoginError);
  badMenu.writeInt32LE(1025, 16);
  assert.throws(() => decodeObjectMenuRequest(badMenu), LoginError);

  const badBuff = Buffer.alloc(33);
  badBuff.writeInt32LE(0x7fffffff, 29);
  assert.throws(() => decodeBuffBuilderChange(badBuff), LoginError);

  // Huge wide string length
  const badWide = Buffer.alloc(20);
  badWide.writeUInt32LE(0xffffffff, 16);
  assert.throws(() => decodeCommandQueueEnqueue(badWide), LoginError);

  // Encoder validation errors
  assert.throws(
    () => encodeControllerPayload(CM_CODES.CM_setPosture, { posture: 256, isClientImmediate: false }),
    (err) => err instanceof LoginError && err.code === 'invalidMessage',
  );
  assert.throws(
    () => encodeControllerPayload(CM_CODES.CM_teleportAck, { sequenceId: 1.5 }),
    (err) => err instanceof LoginError && err.code === 'invalidMessage',
  );
  assert.throws(
    () => encodeControllerPayload(CM_CODES.CM_commandQueueRemove, { sequenceId: 1, waitTime: Infinity, status: 0, statusDetail: 0 }),
    (err) => err instanceof LoginError && err.code === 'invalidMessage',
  );
  assert.throws(
    () => parseControllerPayload(CM_CODES.CM_setPosture, 'not-a-buffer'),
    (err) => err instanceof LoginError && err.code === 'protocol',
  );

  // Seeded deterministic fuzzing over random bytes across all supported codecs
  const rng = makeRng(0xc0de1234);
  for (const code of SUPPORTED_CM_CODES) {
    for (let i = 0; i < 40; i += 1) {
      const len = rng() % 96;
      const buf = Buffer.alloc(len);
      for (let j = 0; j < len; j += 1) buf[j] = rng() & 0xff;
      try {
        parseControllerPayload(code, new Reader(buf));
      } catch (err) {
        assert.ok(
          err instanceof LoginError && err.code === 'protocol',
          `Unexpected fuzz error for code ${code}: ${err}`,
        );
      }
    }
  }
});
