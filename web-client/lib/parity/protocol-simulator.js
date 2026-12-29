// Deterministic binary-wire protocol milestone scenarios that round-trip
// cleanly through lib/parity/index.js.
//
// Browser/Node-safe ESM: zero external deps, zero DOM globals, zero node:*
// imports, zero Math.random(), zero Date.now().
import { LoginError, opcode } from '../login.js';
import {
  parseParityControllerPayload,
  parseParityMessage,
  parseParityObjectMessage,
} from './index.js';
import {
  BASELINE_PACKAGE_IDS,
  MAP_DELTA_CMDS,
  OBJECT_TAGS,
  SET_DELTA_CMDS,
  VECTOR_DELTA_CMDS,
} from './object-baselines.js';
import { SHIP_OBJECT_TAGS } from './object-baselines-ship.js';
import {
  SUI_COMMAND_TYPES,
  encodeCmdSceneReady,
  encodeCmdStartScene,
  encodeSceneCreateObjectByCrc,
  encodeSceneDestroyObject,
  encodeSceneEndBaselines,
  encodeSuiCreatePageMessage,
  encodeSuiEventNotification,
  encodeSuiForceClosePage,
  encodeUpdateContainmentMessage,
} from './core-world-messages.js';
import {
  encodeServerNowEpochTime,
  encodeServerTimeMessage,
  encodeServerWeatherMessage,
} from './environment-messages.js';
import {
  encodeClientMfdStatusUpdateMessage,
  encodeUpdatePostureMessage,
  encodeUpdatePvpStatusMessage,
} from './hud-messages.js';
import {
  encodeAbortTradeMessage,
  encodeAcceptTransactionMessage,
  encodeAddItemMessage,
  encodeGiveMoneyMessage,
  encodeVerifyTradeMessage,
} from './trade-messages.js';
import {
  encodeShipUpdateTransformMessage,
} from './space-messages.js';
import {
  encodeAuctionQueryHeadersMessage,
  encodeBidAuctionMessage,
  encodeCreateAuctionMessage,
  encodeRetrieveAuctionItemMessage,
} from './client-request-messages.js';
import {
  encodeCommoditiesItemTypeListRequest,
  encodeCommoditiesResourceTypeListRequest,
} from './crafting-buff-messages.js';
import {
  encodeChatCreateRoom,
  encodeChatDestroyRoom,
  encodeChatEnterRoomById,
  encodeChatQueryRoom,
  encodeChatRequestRoomList,
  encodeChatSendToRoom,
} from './chat-room-messages.js';
import {
  encodeChatChangeFriendStatus,
  encodeChatChangeIgnoreStatus,
} from './chat-social-messages.js';
import {
  encodeChatPersistentMessageToServer,
  encodeVoiceChatGetChannel,
} from './mail-misc-messages.js';
import { encodeVoiceChatKick } from './chat-voice-messages.js';
import { encodeCreateTicketMessage } from './group-quest-messages.js';
import {
  encodeCloseHolocronMessage,
  encodeOpenHolocronToPageMessage,
} from './tutorial-holocron-messages.js';
import {
  CM_CODES,
  CM_FLAGS,
  encodeCombatSpam,
  encodeCommandQueueEnqueue,
  encodeDataTransform,
  encodeDataTransformWithParent,
  encodeObjControllerMessage,
  encodePosture,
} from './controller-messages.js';
import {
  CONTROLLER_WAVE2_CODES,
  encodeSecureTrade,
  encodeShipHit,
  encodeShowCombatText,
} from './controller-wave2.js';
import {
  CONTROLLER_WAVE3_CODES,
  encodeHarvesterActivate,
  encodeHarvesterSurvey,
} from './controller-wave3.js';
import {
  CONTROLLER_WAVE4_CODES,
  encodeCombatAction,
  encodeCombatDamage,
  encodeOpponentInfo,
  encodeShipDamageMessage,
  encodeShipStopFiring,
} from './controller-wave4.js';
import {
  CONTROLLER_WAVE5_CODES,
  encodeClientLookAtTarget,
} from './controller-wave5.js';

const textEncoder = new TextEncoder();

const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');
const OPCODE_OBJ_CONTROLLER = opcode('ObjControllerMessage');

const BASE_TIMESTAMP_EPOCH = 1700000000;
const BASE_TIME_SECONDS = '1700000000';

const IDENTITY_TRANSFORM = Object.freeze({
  rotation: Object.freeze({ x: 0, y: 0, z: 0, w: 1 }),
  position: Object.freeze({ x: 0, y: 0, z: 0 }),
});

// Pure Uint8Array binary writer matching SWG Archive little-endian layout.
class WireWriter {
  #parts = [];

  u8(v) {
    this.#parts.push(new Uint8Array([v & 0xff]));
    return this;
  }

  i8(v) {
    const b = new Uint8Array(1);
    new DataView(b.buffer).setInt8(0, v);
    this.#parts.push(b);
    return this;
  }

  u16(v) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v >>> 0, true);
    this.#parts.push(b);
    return this;
  }

  i16(v) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setInt16(0, v, true);
    this.#parts.push(b);
    return this;
  }

  u32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    this.#parts.push(b);
    return this;
  }

  i32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v | 0, true);
    this.#parts.push(b);
    return this;
  }

  f32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, true);
    this.#parts.push(b);
    return this;
  }

  id(v) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, BigInt(v), true);
    this.#parts.push(b);
    return this;
  }

  u64(v) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
    this.#parts.push(b);
    return this;
  }

  bool(v) {
    return this.u8(v ? 1 : 0);
  }

  raw(bytes) {
    this.#parts.push(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    return this;
  }

  ascii(s) {
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i += 1) b[i] = s.charCodeAt(i) & 0x7f;
    this.#parts.push(b);
    return this;
  }

  text(s = '') {
    const encoded = textEncoder.encode(s);
    if (encoded.length < 0xffff) {
      this.u16(encoded.length);
    } else {
      this.u16(0xffff).u32(encoded.length);
    }
    this.#parts.push(encoded);
    return this;
  }

  wide(s = '') {
    const b = new Uint8Array(4 + s.length * 2);
    const view = new DataView(b.buffer);
    view.setUint32(0, s.length, true);
    for (let i = 0; i < s.length; i += 1) {
      view.setUint16(4 + i * 2, s.charCodeAt(i), true);
    }
    this.#parts.push(b);
    return this;
  }

  stringId(table, index, key) {
    return this.text(table).u32(index).text(key);
  }

  vec3(x, y, z) {
    return this.f32(x).f32(y).f32(z);
  }

  quat(x, y, z, w) {
    return this.f32(x).f32(y).f32(z).f32(w);
  }

  transform(rot, pos) {
    return this.quat(rot.x, rot.y, rot.z, rot.w).vec3(pos.x, pos.y, pos.z);
  }

  location(x, y, z, cell, sceneCrc) {
    return this.vec3(x, y, z).id(cell).u32(sceneCrc);
  }

  bitArray(numBits, bytes = []) {
    return this.i32(bytes.length).i32(numBits).raw(bytes);
  }

  matchMakingId(ints = []) {
    this.i32(ints.length);
    for (const v of ints) this.i32(v);
    return this;
  }

  emptyContainer() {
    return this.u32(0).u32(0);
  }

  avatarId(gameCode, cluster, name) {
    return this.text(gameCode).text(cluster).text(name);
  }

  build() {
    let total = 0;
    for (const p of this.#parts) total += p.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of this.#parts) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    return out;
  }
}

function wireMessage(name, memberCount, writeBody) {
  const w = new WireWriter().u16(memberCount).u32(opcode(name));
  if (writeBody) writeBody(w);
  return w.build();
}

function toPlainUint8Array(input) {
  if (!(input instanceof Uint8Array)) {
    throw new LoginError('protocol');
  }
  const out = new Uint8Array(input.byteLength);
  out.set(input);
  return out;
}

function packetEntry(name, rawBytes) {
  return {
    opcode: opcode(name),
    name,
    bytes: toPlainUint8Array(rawBytes),
  };
}

function objControllerPacket(code, target, rawPayload, flags = CM_FLAGS.SEND | CM_FLAGS.RELIABLE | CM_FLAGS.DEST_AUTH_CLIENT, value = 0) {
  const encoded = encodeObjControllerMessage({
    flags,
    code,
    target,
    value,
    rawPayload,
  });
  return packetEntry('ObjControllerMessage', encoded);
}

function wrapObjectEnvelope(msgName, targetId, wireTag, packageId, payloadBytes) {
  const out = new WireWriter()
    .u16(5)
    .u32(opcode(msgName))
    .id(targetId)
    .ascii(wireTag)
    .u8(packageId)
    .u32(payloadBytes.byteLength)
    .raw(payloadBytes)
    .build();
  return packetEntry(msgName, out);
}

function baselinePacket(targetId, wireTag, packageId, fieldCount, writeFields) {
  const payload = new WireWriter().u16(fieldCount);
  writeFields(payload);
  return wrapObjectEnvelope('BaselinesMessage', targetId, wireTag, packageId, payload.build());
}

function deltaPacket(targetId, wireTag, packageId, entries) {
  const payload = new WireWriter().u16(entries.length);
  for (const [idx, writeValue] of entries) {
    payload.u16(idx);
    writeValue(payload);
  }
  return wrapObjectEnvelope('DeltasMessage', targetId, wireTag, packageId, payload.build());
}

function writeClientPkg3(w, complexity, table, index, key, displayName, volume = 1) {
  return w.f32(complexity).stringId(table, index, key).wide(displayName).i32(volume);
}

function writeClientPkg6(w, authPid, descTable, descIndex, descKey) {
  return w.u32(authPid).stringId(descTable, descIndex, descKey);
}

function writeTangiblePkg3(w, opts) {
  writeClientPkg3(w, opts.complexity, opts.table, opts.index, opts.key, opts.name, opts.volume);
  return w
    .u32(opts.pvpFactionId ?? 0)
    .i32(opts.pvpType ?? 0)
    .text(opts.appearanceData ?? '')
    .emptyContainer() // components
    .i32(opts.condition ?? 0)
    .i32(opts.count ?? 1)
    .i32(opts.damageTaken ?? 0)
    .i32(opts.maxHitPoints ?? 1000)
    .bool(opts.visible ?? true);
}

function writeTangiblePkg6(w, opts) {
  writeClientPkg6(w, opts.authPid ?? 1, opts.descTable ?? 'obj_d', opts.descIndex ?? 0, opts.descKey ?? 'base');
  return w
    .bool(opts.inCombat ?? false)
    .emptyContainer() // passiveRevealPlayerCharacter
    .u32(opts.mapColorOverride ?? 0)
    .emptyContainer() // accessList
    .emptyContainer() // guildAccessList
    .emptyContainer(); // effectsMap
}

function writeCreoBaselines(targetId, opts) {
  const creo1 = baselinePacket(targetId, OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.CLIENT_SERVER, 4, (w) => {
    w.i32(opts.bankBalance ?? 5000)
      .i32(opts.cashBalance ?? 250)
      .u32(opts.experience?.length ?? 0)
      .u32(1);
    for (const xp of opts.experience ?? []) w.i32(xp);
    w.u32(opts.skills?.length ?? 0).u32(1);
    for (const skill of opts.skills ?? []) w.text(skill);
  });

  const creo3 = baselinePacket(targetId, OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.SHARED, 19, (w) => {
    writeClientPkg3(w, 1.0, 'species', 0, 'human', opts.name, 1);
    w.u32(opts.pvpFactionId ?? 0)
      .i32(opts.pvpType ?? 0)
      .text('')
      .emptyContainer() // components
      .i32(0) // condition
      .i32(1) // count
      .i32(opts.damageTaken ?? 0)
      .i32(opts.maxHitPoints ?? 1000)
      .bool(true) // visible
      .i8(opts.posture ?? 0)
      .u8(opts.rank ?? 0)
      .id('0') // masterId
      .f32(1.0) // scaleFactor
      .i32(0) // shockWounds
      .u64('0'); // states
  });

  const creo6 = baselinePacket(targetId, OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.SHARED_NP, 35, (w) => {
    writeTangiblePkg6(w, { authPid: opts.authPid ?? 1, descTable: 'creature_d', descKey: opts.descKey ?? 'player', inCombat: opts.inCombat ?? false });
    w.i16(opts.level ?? 80)
      .i32(opts.levelHealthGranted ?? 500)
      .text('') // animatingSkillData
      .text('neutral') // animationMood
      .id(opts.weaponId ?? '0')
      .id(opts.groupId ?? '0')
      .id('0').text('').id('0') // groupInviter
      .i32(opts.guildId ?? 0)
      .id(opts.lookAtTarget ?? '0')
      .id(opts.intendedTarget ?? '0')
      .u8(0) // mood
      .i32(0) // performanceStartTime
      .i32(0) // performanceType
      .u32(opts.attributes.length).u32(1);
    for (const v of opts.attributes) w.i32(v);
    w.u32(opts.maxAttributes.length).u32(1);
    for (const v of opts.maxAttributes) w.i32(v);
    w.emptyContainer() // wearableData
      .text('') // alternateAppearanceSharedObjectTemplateName
      .u8(0) // coverVisibility
      .emptyContainer() // buffs
      .bool(true) // clientUsesAnimationLocomotion
      .u8(opts.difficulty ?? 0)
      .i32(0) // hologramType
      .bool(true) // visibleOnMapAndRadar
      .bool(false) // isBeast
      .bool(true) // forceShowHam
      .emptyContainer() // wearableAppearanceData
      .id('0'); // decoyOrigin
  });

  return [creo1, creo3, creo6];
}

function writeTanoBaselines(targetId, opts) {
  const tano3 = baselinePacket(targetId, OBJECT_TAGS.TANO, BASELINE_PACKAGE_IDS.SHARED, 13, (w) => {
    writeTangiblePkg3(w, opts);
  });
  const tano6 = baselinePacket(targetId, OBJECT_TAGS.TANO, BASELINE_PACKAGE_IDS.SHARED_NP, 8, (w) => {
    writeTangiblePkg6(w, opts);
  });
  return [tano3, tano6];
}

function writePlayBaselines(targetId, opts) {
  const play3 = baselinePacket(targetId, OBJECT_TAGS.PLAY, BASELINE_PACKAGE_IDS.SHARED, 20, (w) => {
    writeClientPkg3(w, 1.0, 'obj', 0, 'player', opts.name ?? 'PlayerObj', 1);
    w.i32(0) // IntangibleObject::m_count
      .matchMakingId([1, 2])
      .matchMakingId([])
      .text(opts.skillTitle ?? 'Commando')
      .i32(opts.bornDate ?? BASE_TIMESTAMP_EPOCH)
      .u32(opts.playedTime ?? 3600)
      .i32(opts.forceRegenRate ?? 0)
      .text(opts.profession ?? 'commando')
      .i32(opts.forceCurrent ?? 0)
      .i32(opts.forceMax ?? 0)
      .u64(opts.flags ?? '0')
      .i32(opts.foodCurrent ?? 50)
      .bitArray(8, [0x01])
      .bitArray(0, [])
      .bool(true)
      .bool(false);
  });
  const play6 = baselinePacket(targetId, OBJECT_TAGS.PLAY, BASELINE_PACKAGE_IDS.SHARED_NP, 17, (w) => {
    writeClientPkg6(w, 1, 'obj_d', 0, 'player');
    w.i8(1)
      .i32(opts.gcwRank ?? 1)
      .f32(0.5)
      .i32(0)
      .i32(opts.gcwRating ?? 100)
      .i32(BASE_TIMESTAMP_EPOCH)
      .text(opts.homeCity ?? 'Mos Eisley')
      .i8(1)
      .text('').bool(false).bool(false) // cityGcwDefenderRegion
      .text('').bool(false).bool(false) // guildGcwDefenderRegion
      .id('0')
      .text('')
      .i32(0)
      .i32(opts.maxWaypoints ?? 3)
      .text('attack');
  });
  return [play3, play6];
}

function validateOpts(opts) {
  if (opts === undefined) return {};
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new LoginError('invalid');
  }
  return opts;
}

// ---------------------------------------------------------------------------
// 1. Indoor Dungeon Scenario
// ---------------------------------------------------------------------------
export function buildIndoorDungeonScenario(opts) {
  validateOpts(opts);
  const buildingId = '1000001';
  const cellId = '1000002';
  const playerId = '1000003';
  const playerObjId = '1000004';
  const crateId = '1000005';

  const packets = [
    packetEntry('SceneCreateObjectByCrc', encodeSceneCreateObjectByCrc({
      networkId: buildingId,
      transform: IDENTITY_TRANSFORM,
      templateCrc: opcode('object/building/tatooine/shared_cantina_tatooine.iff'),
      hyperspace: false,
    })),
    baselinePacket(buildingId, OBJECT_TAGS.BUIO, BASELINE_PACKAGE_IDS.SHARED, 13, (w) => {
      writeTangiblePkg3(w, { complexity: 1.0, table: 'building_n', index: 0, key: 'dungeon_hall', name: 'Dungeon Hall', volume: 1 });
    }),
    baselinePacket(buildingId, OBJECT_TAGS.BUIO, BASELINE_PACKAGE_IDS.SHARED_NP, 8, (w) => {
      writeTangiblePkg6(w, { authPid: 1, descTable: 'building_d', descKey: 'dungeon_hall' });
    }),
    packetEntry('SceneCreateObjectByCrc', encodeSceneCreateObjectByCrc({
      networkId: cellId,
      transform: IDENTITY_TRANSFORM,
      templateCrc: opcode('object/cell/shared_cell.iff'),
      hyperspace: false,
    })),
    baselinePacket(cellId, OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED, 6, (w) => {
      writeClientPkg3(w, 0.0, 'cell_n', 0, 'entry', 'Entry Chamber', 1);
      w.bool(true).i32(1);
    }),
    baselinePacket(cellId, OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED_NP, 4, (w) => {
      writeClientPkg6(w, 1, 'cell_d', 0, 'entry');
      w.wide('Entry Chamber').vec3(0, 0, 0);
    }),
    packetEntry('SceneCreateObjectByCrc', encodeSceneCreateObjectByCrc({
      networkId: playerId,
      transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 2, y: 0, z: 3 } },
      templateCrc: opcode('object/creature/player/shared_human_male.iff'),
      hyperspace: false,
    })),
    ...writeCreoBaselines(playerId, {
      name: 'Alden Vance',
      bankBalance: 12000,
      cashBalance: 500,
      experience: [2500, 0, 1200],
      skills: ['commando_1a'],
      attributes: [900, 750, 600],
      maxAttributes: [1000, 800, 650],
    }),
    ...writeTanoBaselines(crateId, {
      complexity: 1.0,
      table: 'item_n',
      index: 0,
      key: 'dungeon_crate',
      name: 'Supply Crate',
      volume: 2,
      count: 3,
      maxHitPoints: 250,
    }),
    ...writePlayBaselines(playerObjId, {
      name: 'PlayerObj',
      skillTitle: 'Dungeon Delver',
      homeCity: 'Bestine',
    }),
    packetEntry('UpdateContainmentMessage', encodeUpdateContainmentMessage({
      networkId: playerId,
      containerId: cellId,
      slotArrangement: -1,
    })),
    packetEntry('SceneEndBaselines', encodeSceneEndBaselines(playerId)),
    packetEntry('CmdStartScene', encodeCmdStartScene({
      disableWorldSnapshot: false,
      objectId: playerId,
      sceneName: 'dungeon1',
      startPosition: { x: 2, y: 0, z: 3 },
      startYaw: 0,
      templateName: 'object/creature/player/shared_human_male.iff',
      timeSeconds: BASE_TIME_SECONDS,
      serverEpoch: BASE_TIMESTAMP_EPOCH,
    })),
    packetEntry('CmdSceneReady', encodeCmdSceneReady()),
    objControllerPacket(
      CM_CODES.CM_netUpdateTransformWithParent,
      playerId,
      encodeDataTransformWithParent({
        syncStamp: 1001,
        sequenceNumber: 1,
        parent: cellId,
        transform: { quaternion: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 4.5, y: 0, z: 7.25 } },
        speed: 4.25,
        lookAtYaw: 0.5,
        useLookAtYaw: true,
      }),
    ),
    objControllerPacket(
      CM_CODES.CM_setPosture,
      playerId,
      encodePosture({ posture: 2, isClientImmediate: true }),
    ),
    deltaPacket(cellId, OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED_NP, [
      [2, (w) => w.wide('Inner Sanctum')],
    ]),
    deltaPacket(playerId, OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.CLIENT_SERVER, [
      [1, (w) => w.i32(750)],
    ]),
    packetEntry('SceneDestroyObject', encodeSceneDestroyObject({
      networkId: crateId,
      hyperspace: false,
    })),
  ];

  return {
    name: 'indoor-dungeon',
    description: 'Indoor dungeon load: building/cell SCLT+BUIO, CREO/TANO/PLAY baselines, containment, CmdStartScene, parented movement, posture, deltas, and destroy.',
    packets,
    expected: {
      sceneName: 'dungeon1',
      buildingId,
      cellId,
      playerId,
      destroyedObjectId: crateId,
      objectTags: ['BUIO', 'CREO', 'PLAY', 'SCLT', 'TANO'],
      controllerCodes: [CM_CODES.CM_netUpdateTransformWithParent, CM_CODES.CM_setPosture],
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Outdoor World Scenario
// ---------------------------------------------------------------------------
export function buildOutdoorWorldScenario(opts) {
  validateOpts(opts);
  const playerId = '2000001';
  const propId = '2000002';
  const vehicleId = '2000003';
  const waypointId = '2000004';
  const sceneName = 'tatooine';

  const packets = [
    packetEntry('CmdStartScene', encodeCmdStartScene({
      disableWorldSnapshot: false,
      objectId: playerId,
      sceneName,
      startPosition: { x: 3528, y: 5, z: -4804 },
      startYaw: 1.5,
      templateName: 'object/creature/player/shared_human_male.iff',
      timeSeconds: BASE_TIME_SECONDS,
      serverEpoch: BASE_TIMESTAMP_EPOCH,
    })),
    packetEntry('ServerTimeMessage', encodeServerTimeMessage(BASE_TIME_SECONDS)),
    packetEntry('ServerNowEpochTime', encodeServerNowEpochTime(BASE_TIMESTAMP_EPOCH)),
    packetEntry('ServerWeatherMessage', encodeServerWeatherMessage({
      index: 2,
      windVelocity: { x: 3.5, y: 0, z: -1.25 },
    })),
    packetEntry('CmdSceneReady', encodeCmdSceneReady()),
    packetEntry('SceneCreateObjectByCrc', encodeSceneCreateObjectByCrc({
      networkId: playerId,
      transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 3528, y: 5, z: -4804 } },
      templateCrc: opcode('object/creature/player/shared_human_male.iff'),
      hyperspace: false,
    })),
    ...writeCreoBaselines(playerId, {
      name: 'Mara Jade',
      bankBalance: 25000,
      cashBalance: 1400,
      skills: ['smuggler_1a'],
      attributes: [1000, 900, 800],
      maxAttributes: [1000, 900, 800],
    }),
    ...writeTanoBaselines(propId, {
      complexity: 1.0,
      table: 'item_n',
      index: 0,
      key: 'moisture_vaporator',
      name: 'Moisture Vaporator',
      volume: 4,
    }),
    baselinePacket(vehicleId, SHIP_OBJECT_TAGS.VEHO, BASELINE_PACKAGE_IDS.SHARED, 13, (w) => {
      writeTangiblePkg3(w, {
        complexity: 1.0,
        table: 'vehicle_n',
        index: 0,
        key: 'speederbike',
        name: '74-Z Speeder Bike',
        volume: 1,
        damageTaken: 0,
        maxHitPoints: 1500,
      });
    }),
    baselinePacket(vehicleId, SHIP_OBJECT_TAGS.VEHO, BASELINE_PACKAGE_IDS.SHARED_NP, 8, (w) => {
      writeTangiblePkg6(w, { authPid: 2, descTable: 'vehicle_d', descKey: 'speederbike' });
    }),
    baselinePacket(waypointId, OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, 12, (w) => {
      writeClientPkg3(w, 0.0, 'ui', 0, 'waypoint', 'Mos Eisley Starport', 1);
      w.i32(0) // IntangibleObject::m_count
        .vec3(3528, 5, -4804)
        .bool(true) // waypointActive
        .id('0') // cell
        .text(sceneName)
        .wide('Mos Eisley')
        .bool(true) // visible
        .text('blue');
    }),
    packetEntry('SceneEndBaselines', encodeSceneEndBaselines(playerId)),
    objControllerPacket(
      CM_CODES.CM_netUpdateTransform,
      playerId,
      encodeDataTransform({
        syncStamp: 2001,
        sequenceNumber: 1,
        transform: { quaternion: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 3542, y: 5, z: -4790 } },
        speed: 12.0,
        lookAtYaw: 0.75,
        useLookAtYaw: true,
      }),
    ),
    packetEntry('ClientMfdStatusUpdateMessage', encodeClientMfdStatusUpdateMessage({
      sceneName,
      sourceId: playerId,
      worldCoordinates: { x: 3542, y: 5, z: -4790 },
    })),
    deltaPacket(waypointId, OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [
      [11, (w) => w.text('green')],
    ]),
    deltaPacket(vehicleId, SHIP_OBJECT_TAGS.VEHO, BASELINE_PACKAGE_IDS.SHARED, [
      [10, (w) => w.i32(125)],
    ]),
    packetEntry('SceneDestroyObject', encodeSceneDestroyObject({
      networkId: vehicleId,
      hyperspace: false,
    })),
  ];

  return {
    name: 'outdoor-world',
    description: 'Outdoor world scene: terrain start, environment time/weather, WAYP, CREO/TANO/VEHO baselines, movement, MFD update, deltas, and destroy.',
    packets,
    expected: {
      sceneName,
      playerId,
      vehicleId,
      waypointId,
      weatherIndex: 2,
      objectTags: ['CREO', 'TANO', 'VEHO', 'WAYP'],
      controllerCodes: [CM_CODES.CM_netUpdateTransform],
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Trade Scenario (commit & abort variants)
// ---------------------------------------------------------------------------
export function buildTradeScenario(opts) {
  const options = validateOpts(opts);
  if (options.abort !== undefined && typeof options.abort !== 'boolean') {
    throw new LoginError('invalid');
  }
  const abort = Boolean(options.abort);
  const initiatorId = '3000001';
  const partnerId = '3000002';
  const itemId = '3000010';
  const credits = 4500;

  const packets = [
    packetEntry('BeginTradeMessage', wireMessage('BeginTradeMessage', 2, (w) => w.id(partnerId))),
    packetEntry('AddItemMessage', encodeAddItemMessage(itemId)),
    packetEntry('GiveMoneyMessage', encodeGiveMoneyMessage(credits)),
    objControllerPacket(
      CONTROLLER_WAVE2_CODES.CM_secureTrade,
      initiatorId,
      encodeSecureTrade({
        tradeMessageId: 0,
        initiator: initiatorId,
        recipient: partnerId,
      }),
    ),
    packetEntry('AcceptTransactionMessage', encodeAcceptTransactionMessage()),
  ];

  if (abort) {
    packets.push(packetEntry('AbortTradeMessage', encodeAbortTradeMessage()));
  } else {
    packets.push(
      packetEntry('BeginVerificationMessage', wireMessage('BeginVerificationMessage', 1)),
      packetEntry('VerifyTradeMessage', encodeVerifyTradeMessage()),
      packetEntry('TradeCompleteMessage', wireMessage('TradeCompleteMessage', 1)),
    );
  }

  return {
    name: abort ? 'trade-abort' : 'trade',
    description: abort
      ? 'Secure player trade flow aborted before verification.'
      : 'Secure player trade flow with item offer, credits, verification, and commit.',
    packets,
    expected: {
      initiatorId,
      partnerId,
      itemId,
      credits,
      aborted: abort,
      outcome: abort ? 'aborted' : 'completed',
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Combat Scenario
// ---------------------------------------------------------------------------
export function buildCombatScenario(opts) {
  validateOpts(opts);
  const attackerId = '4000001';
  const defenderId = '4000002';
  const weaponId = '4000010';
  const actionId = 77;

  const packets = [
    packetEntry('UpdatePvpStatusMessage', encodeUpdatePvpStatusMessage({
      flags: 0x05,
      factionId: 0x37393433,
      target: defenderId,
    })),
    objControllerPacket(
      CONTROLLER_WAVE5_CODES.CM_clientLookAtTarget,
      attackerId,
      encodeClientLookAtTarget({ id: defenderId }),
    ),
    objControllerPacket(
      CM_CODES.CM_commandQueueEnqueue,
      attackerId,
      encodeCommandQueueEnqueue({
        sequenceId: 10,
        commandHash: opcode('defaultAttack'),
        targetId: defenderId,
        params: '',
      }),
    ),
    objControllerPacket(
      CONTROLLER_WAVE4_CODES.CM_combatAction,
      attackerId,
      encodeCombatAction({
        actionId,
        attacker: {
          id: attackerId,
          weapon: weaponId,
          endPosture: 0,
          trailBits: 0x03,
          clientEffectId: 1,
          actionNameCrc: opcode('berserk1'),
          useLocation: false,
        },
        defenders: [
          {
            id: defenderId,
            endPosture: 0,
            defense: 0,
            clientEffectId: 2,
            hitLocation: 1,
            damageAmount: 320,
          },
        ],
      }),
    ),
    objControllerPacket(
      CONTROLLER_WAVE4_CODES.CM_combatDamage,
      defenderId,
      encodeCombatDamage({
        actionId,
        defenderId,
        attributes: [{ attribute: 0, value: -320 }],
      }),
    ),
    objControllerPacket(
      CONTROLLER_WAVE4_CODES.CM_opponentInfo,
      attackerId,
      encodeOpponentInfo({
        opponentId: defenderId,
        health: 680,
        action: 800,
        mind: 650,
      }),
    ),
    objControllerPacket(
      CM_CODES.CM_combatSpam,
      attackerId,
      encodeCombatSpam({
        attacker: attackerId,
        attackerPosition: { x: 10, y: 0, z: 10 },
        defender: defenderId,
        defenderPosition: { x: 14, y: 0, z: 10 },
        weapon: weaponId,
        attackName: { table: 'combat_spam', tableIndex: 0, text: 'berserk1' },
        success: true,
        rawDamage: 320,
        damageType: 1,
        finalDamage: 320,
        hitLocation: 1,
        critical: true,
        glancing: false,
        proc: false,
        spamType: 0,
      }),
    ),
    objControllerPacket(
      CONTROLLER_WAVE2_CODES.CM_showCombatText,
      defenderId,
      encodeShowCombatText({
        defenderId,
        attackerId,
        outputTextId: { table: 'combat_effects', index: 0, name: 'crit_hit' },
        outputTextOOB: '',
        scale: 1.25,
        r: 255,
        g: 64,
        b: 32,
        flags: 1,
      }),
    ),
    packetEntry('PlayClientEffectObjectMessage', wireMessage('PlayClientEffectObjectMessage', 5, (w) => {
      w.text('clienteffect/combat_blaster_hit.cef').text('chest').id(defenderId).text('hit_fx');
    })),
    packetEntry('SlowDownEffectMessage', wireMessage('SlowDownEffectMessage', 7, (w) => {
      w.id(attackerId).id(defenderId).f32(10.0).f32(0.5).f32(0.25).u32(3000);
    })),
    deltaPacket(defenderId, OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.SHARED_NP, [
      [2, (w) => w.bool(true)], // inCombat
      [21, (w) => w.u32(1).u32(2).u8(VECTOR_DELTA_CMDS.SET).u16(0).i32(0)], // attributes[0] = 0
    ]),
    packetEntry('UpdatePostureMessage', encodeUpdatePostureMessage({
      posture: 13, // incapacitated
      target: defenderId,
    })),
    // Clone / recovery transition back to upright
    objControllerPacket(
      CM_CODES.CM_setPosture,
      defenderId,
      encodePosture({ posture: 0, isClientImmediate: true }),
    ),
    packetEntry('UpdatePostureMessage', encodeUpdatePostureMessage({
      posture: 0,
      target: defenderId,
    })),
    packetEntry('SceneDestroyObject', encodeSceneDestroyObject({
      networkId: defenderId,
      hyperspace: false,
    })),
  ];

  return {
    name: 'combat',
    description: 'Combat engagement: PvP flag, target lock, command queue, action/damage/opponent/spam/flytext, effects, HAM delta, incapacitation, and recovery.',
    packets,
    expected: {
      attackerId,
      defenderId,
      weaponId,
      actionId,
      damage: 320,
      incapacitatedPosture: 13,
      recoveredPosture: 0,
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Bazaar & Survey Scenario
// ---------------------------------------------------------------------------
export function buildBazaarSurveyScenario(opts) {
  validateOpts(opts);
  const marketId = '5000001';
  const itemId = '5000002';
  const sellerId = '5000003';
  const bidderId = '5000004';
  const harvesterId = '5000005';
  const surveyToolId = '5000006';
  const resourceId = '5000007';
  const resourceContainerId = '5000008';

  const packets = [
    packetEntry('CommoditiesItemTypeListRequest', encodeCommoditiesItemTypeListRequest({ version: '1.0' })),
    packetEntry('CommoditiesResourceTypeListRequest', encodeCommoditiesResourceTypeListRequest({ version: '1.0' })),
    packetEntry('AuctionQueryHeadersMessage', encodeAuctionQueryHeadersMessage({
      locationSearchType: 1, // Planet
      requestId: 1,
      searchType: 2, // ByAll
      itemType: 0,
      itemTypeExactMatch: false,
      itemTemplateId: 0,
      textFilterAll: 'blaster',
      textFilterAny: '',
      priceFilterMin: 100,
      priceFilterMax: 50000,
      priceFilterIncludesFee: false,
      container: marketId,
      myVendorsOnly: false,
      queryOffset: 0,
    })),
    packetEntry('AuctionQueryHeadersResponseMessage', wireMessage('AuctionQueryHeadersResponseMessage', 8, (w) => {
      w.i32(1) // requestId
        .i32(2) // typeFlag (ByAll)
        .u32(3).text('tatooine.mos_eisley.bazaar').text('Alden').text('Bidder') // stringPalette
        .u32(1).wide('CDEF Carbine') // wideStringPalette
        .u32(1) // auctionData.length
        .id(itemId)
        .u8(0) // itemNameKey
        .i32(1200) // highBid
        .i32(3600) // timer
        .i32(2500) // buyNowPrice
        .u16(0) // locationKey
        .id(sellerId)
        .u16(1) // ownerNameKey
        .id(bidderId)
        .u16(2) // highBidderNameKey
        .i32(1500) // maxProxyBid
        .i32(1200) // myBid
        .i32(4) // itemType
        .i32(0) // resourceContainerClassCrc
        .i32(1 << 11) // ACTIVE
        .i32(0) // entranceCharge
        .u16(0) // queryOffset
        .bool(false); // hasMorePages
    })),
    packetEntry('CreateAuctionMessage', encodeCreateAuctionMessage({
      itemId,
      itemLocalizedName: 'CDEF Carbine',
      containerId: marketId,
      minimumBid: 1000,
      auctionLength: 86400,
      userDescription: 'Factory fresh',
      premium: false,
    })),
    packetEntry('CreateAuctionResponseMessage', wireMessage('CreateAuctionResponseMessage', 4, (w) => {
      w.id(itemId).i32(0).text('');
    })),
    packetEntry('BidAuctionMessage', encodeBidAuctionMessage({
      itemId,
      bid: 1200,
      maxProxyBid: 1500,
    })),
    packetEntry('BidAuctionResponseMessage', wireMessage('BidAuctionResponseMessage', 3, (w) => {
      w.id(itemId).i32(0);
    })),
    packetEntry('RetrieveAuctionItemMessage', encodeRetrieveAuctionItemMessage({
      itemId,
      containerId: marketId,
    })),
    packetEntry('RetrieveAuctionItemResponseMessage', wireMessage('RetrieveAuctionItemResponseMessage', 3, (w) => {
      w.id(itemId).i32(0);
    })),
    packetEntry('IsVendorOwnerResponseMessage', wireMessage('IsVendorOwnerResponseMessage', 6, (w) => {
      w.i32(0).i32(0).id(marketId).text('tatooine.mos_eisley.bazaar').u16(20);
    })),
    packetEntry('ResourceHarvesterActivatePageMessage::MESSAGE_TYPE', wireMessage('ResourceHarvesterActivatePageMessage::MESSAGE_TYPE', 2, (w) => {
      w.id(harvesterId);
    })),
    objControllerPacket(
      CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterActivate,
      harvesterId,
      encodeHarvesterActivate({ id: harvesterId }),
    ),
    objControllerPacket(
      CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterSurvey,
      surveyToolId,
      encodeHarvesterSurvey({ firstId: surveyToolId, secondId: resourceId }),
    ),
    packetEntry('ResourceListForSurveyMessage', wireMessage('ResourceListForSurveyMessage', 4, (w) => {
      w.u32(1)
        .text('Doonium').id(resourceId).text('iron')
        .text('mineral')
        .id(surveyToolId);
    })),
    packetEntry('SurveyMessage', wireMessage('SurveyMessage', 2, (w) => {
      w.u32(2)
        .vec3(100, 0, -200).f32(0.85)
        .vec3(164, 0, -136).f32(0.72);
    })),
    baselinePacket(resourceContainerId, SHIP_OBJECT_TAGS.RCNO, BASELINE_PACKAGE_IDS.SHARED, 15, (w) => {
      writeTangiblePkg3(w, {
        complexity: 1.0,
        table: 'res_n',
        index: 0,
        key: 'doonium',
        name: 'Doonium',
        volume: 1,
      });
      w.i32(50000).id(resourceId);
    }),
    baselinePacket(resourceContainerId, SHIP_OBJECT_TAGS.RCNO, BASELINE_PACKAGE_IDS.SHARED_NP, 12, (w) => {
      writeTangiblePkg6(w, { authPid: 3, descTable: 'res_d', descKey: 'doonium' });
      w.i32(100000).text('metal').wide('Doonium').stringId('res_n', 5, 'doonium');
    }),
  ];

  return {
    name: 'bazaar-survey',
    description: 'Bazaar auction query/create/bid/retrieve, vendor ownership, harvester activation, resource survey request/results, and RCNO baselines.',
    packets,
    expected: {
      marketId,
      itemId,
      harvesterId,
      surveyToolId,
      resourceId,
      resourceContainerId,
      objectTags: ['RCNO'],
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Space Flight Scenario
// ---------------------------------------------------------------------------
export function buildSpaceFlightScenario(opts) {
  validateOpts(opts);
  const shipNetworkId = '6000001';
  const targetShipNetworkId = '6000002';
  const schematicId = '6000003';
  const shipShortId = 42;
  const sceneName = 'space_tatooine';

  const packets = [
    packetEntry('CmdStartScene', encodeCmdStartScene({
      disableWorldSnapshot: false,
      objectId: shipNetworkId,
      sceneName,
      startPosition: { x: 0, y: 0, z: 0 },
      startYaw: 0,
      templateName: 'object/ship/player/shared_player_xwing.iff',
      timeSeconds: BASE_TIME_SECONDS,
      serverEpoch: BASE_TIMESTAMP_EPOCH,
    })),
    packetEntry('CmdSceneReady', encodeCmdSceneReady()),
    packetEntry('SceneCreateObjectByCrc', encodeSceneCreateObjectByCrc({
      networkId: shipNetworkId,
      transform: IDENTITY_TRANSFORM,
      templateCrc: opcode('object/ship/player/shared_player_xwing.iff'),
      hyperspace: false,
    })),
    // SHIP pkg 1 (41 fields)
    baselinePacket(shipNetworkId, SHIP_OBJECT_TAGS.SHIP, BASELINE_PACKAGE_IDS.CLIENT_SERVER, 41, (w) => {
      w.i32(500).i32(250);
      w.u32(1).u32(1).u8(MAP_DELTA_CMDS.ADD).i32(2).f32(1.25);
      for (let i = 0; i < 14; i += 1) w.emptyContainer();
      for (let i = 0; i < 20; i += 1) w.f32(i + 0.5);
      w.id('6000010').i32(100).i32(12)
        .u32(1).u32(1).u8(MAP_DELTA_CMDS.ADD).id('6000011').i32(12);
    }),
    // SHIP pkg 3 (24 fields)
    baselinePacket(shipNetworkId, SHIP_OBJECT_TAGS.SHIP, BASELINE_PACKAGE_IDS.SHARED, 24, (w) => {
      writeTangiblePkg3(w, {
        complexity: 1.5,
        table: 'space_n',
        index: 9,
        key: 'xwing',
        name: 'Red Five',
        volume: 1,
        pvpFactionId: 0x11223344,
        pvpType: 1,
        damageTaken: 10,
        maxHitPoints: 1000,
      });
      w.f32(0.75).f32(1000).f32(1500).u32(0xabcd);
      for (let i = 0; i < 5; i += 1) w.emptyContainer();
      w.f32(400).f32(300);
    }),
    // SHIP pkg 4 (6 fields)
    baselinePacket(shipNetworkId, SHIP_OBJECT_TAGS.SHIP, BASELINE_PACKAGE_IDS.CLIENT_SERVER_NP, 6, (w) => {
      w.f32(55.5).f32(1.0).f32(200).f32(75).emptyContainer()
        .u32(1).u32(1).u8(MAP_DELTA_CMDS.ADD).id('6000011').wide('Tatooine Steel').text('steel');
    }),
    // SHIP pkg 6 (29 fields)
    baselinePacket(shipNetworkId, SHIP_OBJECT_TAGS.SHIP, BASELINE_PACKAGE_IDS.SHARED_NP, 29, (w) => {
      writeTangiblePkg6(w, { authPid: 7, descTable: 'space_d', descKey: 'xwing_desc' });
      w.u16(shipShortId);
      for (let i = 0; i < 9; i += 1) w.f32(i + 1);
      w.id(targetShipNetworkId).i32(3).bitArray(9, [0x01, 0x01]);
      w.u32(1).u32(1).u8(MAP_DELTA_CMDS.ADD).i32(1).u32(0x12345678);
      w.text('Red').text('xwing').text('elite').text('rebel').f32(250).f32(175).i32(99);
    }),
    // MSCO pkg 3 / 6 / 7 baselines
    baselinePacket(schematicId, OBJECT_TAGS.MSCO, BASELINE_PACKAGE_IDS.SHARED, 8, (w) => {
      writeClientPkg3(w, 1.0, 'craft_n', 0, 'xwing_part', 'X-Wing Wing Assembly', 1);
      w.i32(0) // IntangibleObject::m_count
        .u32(1).u32(1).u8(MAP_DELTA_CMDS.ADD).stringId('crafting', 0, 'armor').f32(42.5)
        .i32(10)
        .f32(3.5);
    }),
    baselinePacket(schematicId, OBJECT_TAGS.MSCO, BASELINE_PACKAGE_IDS.SHARED_NP, 7, (w) => {
      writeClientPkg6(w, 4, 'craft_d', 0, 'xwing_part');
      w.text('app').text('custom').u32(0x999).bool(true).u8(2);
    }),
    baselinePacket(schematicId, OBJECT_TAGS.MSCO, BASELINE_PACKAGE_IDS.UI, 21, (w) => {
      w.u32(1).u32(1).stringId('craft_n', 0, 'frame')
        .u32(1).u32(1).i32(2)
        .u32(1).u32(1).i32(1).id('6000020')
        .u32(1).u32(1).i32(1).i32(5)
        .u32(1).u32(1).f32(1.0)
        .u32(1).u32(1).i32(0)
        .u32(1).u32(1).i32(0)
        .bool(true);
      for (let i = 0; i < 9; i += 1) w.emptyContainer();
      w.bool(false).f32(0.15).u32(1).u32(1).text('appearance/xwing_part.sat').bool(true);
    }),
    packetEntry('SceneEndBaselines', encodeSceneEndBaselines(shipNetworkId)),
    packetEntry('ShipUpdateTransformMessage', encodeShipUpdateTransformMessage({
      shipId: shipShortId,
      transform: {
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        position: { x: 120, y: 40, z: -300 },
      },
      velocity: { x: 10, y: 0, z: 50 },
      yawRate: 0.05,
      pitchRate: 0.0,
      rollRate: -0.02,
      syncStampLong: 3001,
    })),
    packetEntry('ShipUpdateTransformCollisionMessage', wireMessage('ShipUpdateTransformCollisionMessage', 5, (w) => {
      w.id(shipNetworkId)
        .transform({ x: 0, y: 0, z: 0, w: 1 }, { x: 130, y: 40, z: -280 })
        .vec3(5, 0, 20)
        .u32(3002);
    })),
    objControllerPacket(
      CONTROLLER_WAVE5_CODES.CM_clientLookAtTarget,
      shipNetworkId,
      encodeClientLookAtTarget({ id: targetShipNetworkId }),
    ),
    objControllerPacket(
      CONTROLLER_WAVE4_CODES.CM_shipDamageMessage,
      shipNetworkId,
      encodeShipDamageMessage({
        attackerNetworkId: targetShipNetworkId,
        attackerPosition: { x: 200, y: 45, z: -400 },
        damageTotal: 75.5,
      }),
    ),
    objControllerPacket(
      CONTROLLER_WAVE2_CODES.CM_spaceShipHit,
      shipNetworkId,
      encodeShipHit({
        up_w: { x: 0, y: 1, z: 0 },
        hitLocation_o: { x: 1, y: 0, z: 2 },
        hitType: 1,
        integrity: 850.0,
        previousIntegrity: 925.5,
      }),
    ),
    objControllerPacket(
      CONTROLLER_WAVE4_CODES.CM_shipStopFiring,
      shipNetworkId,
      encodeShipStopFiring({ weaponIndex: 0 }),
    ),
    packetEntry('CreateMissileMessage', wireMessage('CreateMissileMessage', 10, (w) => {
      w.i32(701)
        .id(shipNetworkId)
        .id(targetShipNetworkId)
        .vec3(130, 40, -280)
        .vec3(200, 45, -400)
        .i32(3005)
        .i32(2)
        .i32(1)
        .i32(0);
    })),
    packetEntry('UpdateMissileMessage', wireMessage('UpdateMissileMessage', 5, (w) => {
      w.i32(701).id(targetShipNetworkId).i32(0).i32(1); // hit
    })),
    packetEntry('DestroyShipComponentMessage', wireMessage('DestroyShipComponentMessage', 4, (w) => {
      w.id(targetShipNetworkId).i32(2).f32(1.0);
    })),
    deltaPacket(shipNetworkId, SHIP_OBJECT_TAGS.SHIP, BASELINE_PACKAGE_IDS.SHARED, [
      [13, (w) => w.f32(0.5)], // slideDampener
      [21, (w) => w.u32(1).u32(2).u8(MAP_DELTA_CMDS.ADD).i32(3).i32(7)], // componentFlags packedMap
    ]),
    packetEntry('HyperspaceMessage', wireMessage('HyperspaceMessage', 2, (w) => {
      w.id(shipNetworkId);
    })),
    packetEntry('DestroyShipMessage', wireMessage('DestroyShipMessage', 3, (w) => {
      w.id(targetShipNetworkId).f32(1.0);
    })),
  ];

  return {
    name: 'space-flight',
    description: 'Space flight: space scene create, SHIP 1/3/4/6 & MSCO 3/6/7 baselines, transforms/velocity, targeting, weapon/missile/damage, deltas, hyperspace, and ship destruction.',
    packets,
    expected: {
      sceneName,
      shipNetworkId,
      shipShortId,
      targetShipNetworkId,
      schematicId,
      shipPackages: [1, 3, 4, 6],
      objectTags: ['MSCO', 'SHIP'],
    },
  };
}

// ---------------------------------------------------------------------------
// 7. Chat, Social, Voice, SUI, Support Ticket & Holocron Scenario
// ---------------------------------------------------------------------------
export function buildChatSocialScenario(opts) {
  validateOpts(opts);
  const playerId = '7000001';
  const kickeeId = '7000002';
  const roomId = 101;
  const roomName = 'SWG.tatooine.Cantina';
  const suiPageId = 55;
  const me = { gameCode: 'SWG', cluster: 'tatooine', name: 'alden' };
  const friend = { gameCode: 'SWG', cluster: 'tatooine', name: 'mara' };
  const ignored = { gameCode: 'SWG', cluster: 'tatooine', name: 'spammer' };

  const packets = [
    packetEntry('ChatCreateRoom', encodeChatCreateRoom({
      isPublic: true,
      isModerated: false,
      ownerName: 'SWG.tatooine.alden',
      roomName,
      roomTitle: 'Mos Eisley Cantina',
      sequence: 1,
    })),
    packetEntry('ChatRequestRoomList', encodeChatRequestRoomList()),
    packetEntry('ChatQueryRoom', encodeChatQueryRoom({ sequence: 2, roomName })),
    packetEntry('ChatEnterRoomById', encodeChatEnterRoomById({ sequence: 3, roomId, roomName })),
    packetEntry('ChatSendToRoom', encodeChatSendToRoom({
      message: 'Welcome to the cantina!',
      outOfBand: '',
      roomId,
      sequence: 4,
    })),
    packetEntry('ChatOnLeaveRoom', wireMessage('ChatOnLeaveRoom', 5, (w) => {
      w.avatarId(me.gameCode, me.cluster, me.name).u32(0).u32(roomId).u32(5);
    })),
    packetEntry('ChatDestroyRoom', encodeChatDestroyRoom({ roomId, sequence: 6 })),
    packetEntry('ChatChangeFriendStatus', encodeChatChangeFriendStatus({
      characterName: me,
      friendName: friend,
      sequence: 7,
      add: true,
    })),
    packetEntry('ChatChangeIgnoreStatus', encodeChatChangeIgnoreStatus({
      characterName: me,
      friendName: ignored,
      sequence: 8,
      ignore: true,
    })),
    packetEntry('ChatPersistentMessageToServer', encodeChatPersistentMessageToServer({
      sequence: 9,
      toCharacterName: friend,
      subject: 'Meeting',
      message: 'Meet at Mos Eisley starport at dusk.',
      outOfBand: '',
    })),
    packetEntry('VoiceChatGetChannel', encodeVoiceChatGetChannel({
      roomName: 'voice.cantina',
      password: '',
      limit: 16,
      isPublic: true,
      persistent: false,
    })),
    packetEntry('VoiceChatKick', encodeVoiceChatKick({
      requester: playerId,
      channelName: 'voice.cantina',
      kickeeId,
      kickeeName: 'spammer',
    })),
    packetEntry('SuiCreatePageMessage', encodeSuiCreatePageMessage({
      pageId: suiPageId,
      pageName: 'Script.messageBox',
      commands: [
        {
          type: SUI_COMMAND_TYPES.SCT_setProperty,
          parametersWide: ['Cantina Notice'],
          parametersNarrow: ['bg.caption.lblTitle', 'Text'],
        },
      ],
      associatedObjectId: playerId,
      associatedLocation: { x: 10, y: 0, z: 20 },
      maxRangeFromObject: 32,
    })),
    packetEntry('SuiEventNotification', encodeSuiEventNotification({
      pageId: suiPageId,
      subscribedEventIndex: 0,
      subscribedProperties: ['ok'],
    })),
    packetEntry('SuiForceClosePage', encodeSuiForceClosePage(suiPageId)),
    packetEntry('CreateTicketMessage', encodeCreateTicketMessage({
      characterName: 'alden',
      category: 1,
      subCategory: 2,
      details: 'Unable to dock at cantina terminal.',
      hiddenDetails: '',
      harassingPlayerName: '',
      language: 'en',
      stationId: 12345,
      isBug: true,
    })),
    packetEntry('OpenHolocronToPageMessage', encodeOpenHolocronToPageMessage({
      page: 'getting_started',
    })),
    packetEntry('CloseHolocronMessage', encodeCloseHolocronMessage()),
  ];

  return {
    name: 'chat-social',
    description: 'Chat rooms, social friend/ignore, persistent mail, voice channel state, SUI page lifecycle, support ticket, and holocron messages.',
    packets,
    expected: {
      playerId,
      roomId,
      roomName,
      suiPageId,
      friendName: friend.name,
      ignoredName: ignored.name,
    },
  };
}

export const SCENARIO_BUILDERS = Object.freeze({
  'indoor-dungeon': buildIndoorDungeonScenario,
  'outdoor-world': buildOutdoorWorldScenario,
  trade: buildTradeScenario,
  combat: buildCombatScenario,
  'bazaar-survey': buildBazaarSurveyScenario,
  'space-flight': buildSpaceFlightScenario,
  'chat-social': buildChatSocialScenario,
});

export function listScenarios() {
  return Object.keys(SCENARIO_BUILDERS);
}

export function buildAllScenarios(opts) {
  validateOpts(opts);
  return listScenarios().map((name) => SCENARIO_BUILDERS[name](opts?.[name]));
}

export function runScenarioRoundTrip(scenario) {
  if (!scenario || typeof scenario !== 'object' || !Array.isArray(scenario.packets)) {
    throw new LoginError('invalid');
  }
  const name = typeof scenario.name === 'string' ? scenario.name : 'unknown';
  let decoded = 0;
  let failed = 0;
  const errors = [];
  const opcodeSet = new Set();

  for (let i = 0; i < scenario.packets.length; i += 1) {
    let entry;
    let bytes;
    let wireMemberCount;
    let wireOpcode;
    try {
      entry = scenario.packets[i];
      if (!entry || typeof entry !== 'object' || !(entry.bytes instanceof Uint8Array)) {
        failed += 1;
        errors.push({ index: i, name: entry?.name ?? 'unknown', error: 'Packet bytes must be a Uint8Array' });
        continue;
      }
      bytes = entry.bytes;
      if (bytes.byteLength < 6) {
        failed += 1;
        errors.push({ index: i, name: entry.name, error: `Packet too short (${bytes.byteLength}B)` });
        continue;
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      wireMemberCount = view.getUint16(0, true);
      wireOpcode = view.getUint32(2, true);
      opcodeSet.add(wireOpcode);

      let parsed;
      if (wireOpcode === OPCODE_BASELINES || wireOpcode === OPCODE_DELTAS) {
        parsed = parseParityObjectMessage(bytes);
      } else if (wireOpcode === OPCODE_OBJ_CONTROLLER) {
        if (wireMemberCount !== 5 || bytes.byteLength < 26) {
          throw new LoginError('protocol');
        }
        const cmCode = view.getInt32(10, true);
        const payload = bytes.subarray(26);
        parsed = parseParityControllerPayload(cmCode, payload);
      } else {
        parsed = parseParityMessage(bytes);
      }

      if (!parsed) {
        failed += 1;
        errors.push({ index: i, name: entry.name, opcode: wireOpcode, error: 'Decoder returned undefined' });
      } else if (entry.opcode !== undefined && entry.opcode !== wireOpcode) {
        failed += 1;
        errors.push({ index: i, name: entry.name, opcode: wireOpcode, error: `Opcode mismatch: header=${wireOpcode} entry=${entry.opcode}` });
      } else {
        decoded += 1;
      }
    } catch (err) {
      failed += 1;
      errors.push({
        index: i,
        name: entry?.name ?? 'unknown',
        ...(wireOpcode !== undefined ? { opcode: wireOpcode } : {}),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    name,
    total: scenario.packets.length,
    decoded,
    failed,
    opcodes: [...opcodeSet],
    errors,
  };
}
