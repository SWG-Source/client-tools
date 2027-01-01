// SWG ObjControllerMessage Wave 2 domain payload codecs (22 verified CM_* codes).
// Covers NPC conversation, missions, crafting, secure trade, image designer,
// ship/space mining, group lottery, quest tasks, cybernetics, and combat text.
// Every enum value comes from GameControllerMessage.def; every field layout comes
// from its C++ MessageQueue* / Archive::put/get implementation in native/source/.
import { Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encF32LE,
  encI32LE,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CONTROLLER_WAVE2_CODES = Object.freeze({
  CM_npcConversationStart: 221,
  CM_npcConversationStop: 222,
  CM_npcConversationMessage: 223,
  CM_npcConversationResponses: 224,
  CM_missionListResponse: 246,
  CM_missionDetailsResponse: 248,
  CM_missionCreateRequest: 255,
  CM_draftSchematicsMessage: 258,
  CM_experimentMessage: 262,
  CM_fillSchematicSlotMessage: 263,
  CM_emptySchematicSlotMessage: 264,
  CM_requestCraftingSession: 271,
  CM_secureTrade: 277,
  CM_imageDesignerChange: 568,
  CM_imageDesignerStart: 570,
  CM_spaceShipHit: 1075,
  CM_groupLotteryWindowCloseResults: 1088,
  CM_questTaskCounterData: 1089,
  CM_showCombatText: 1114,
  CM_cyberneticsOpen: 1201,
  CM_cyberneticsChangeRequest: 1202,
  CM_spaceMiningSaleSellResource: 1206,
});

export const CONTROLLER_WAVE2_NAMES_BY_CODE = Object.freeze(
  Object.fromEntries(Object.entries(CONTROLLER_WAVE2_CODES).map(([k, v]) => [v, k])),
);

const MAX_ARRAY = 1024;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;
const UINT32_MAX = 0xffffffff;

function asBuffer(input) {
  try {
    return asBytes(input);
  } catch {
    throw new LoginError('protocol');
  }
}

function requireObject(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new LoginError('invalid');
  }
  return msg;
}

function withReader(readerOrBuf, fn) {
  if (readerOrBuf instanceof Reader) {
    return fn(readerOrBuf);
  }
  const buf = asBuffer(readerOrBuf);
  const r = new Reader(buf);
  const value = fn(r);
  if (r.pos !== buf.length) throw new LoginError('protocol');
  return value;
}

const u8 = v => {
  if (!Number.isInteger(v) || v < 0 || v > 255) throw new LoginError('invalid');
  return encU8(v);
};

const u16 = v => {
  if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new LoginError('invalid');
  return encU16LE(v);
};

const u32 = v => {
  if (!Number.isInteger(v) || v < 0 || v > UINT32_MAX) throw new LoginError('invalid');
  return encU32LE(v);
};

const i32 = v => {
  if (!Number.isInteger(v) || v < INT32_MIN || v > INT32_MAX) throw new LoginError('invalid');
  return encI32LE(v);
};

const f32 = v => {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
    throw new LoginError('invalid');
  }
  return encF32LE(v);
};

const boolByte = v => {
  if (typeof v !== 'boolean') throw new LoginError('invalid');
  return encU8(v ? 1 : 0);
};

function parseNetworkId(value) {
  let n;
  if (typeof value === 'bigint') {
    n = value;
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new LoginError('invalid');
    n = BigInt(value);
  } else if (typeof value === 'string') {
    if (!/^(?:0|-?[1-9]\d{0,18})$/.test(value)) throw new LoginError('invalid');
    n = BigInt(value);
  } else {
    throw new LoginError('invalid');
  }
  if (n < INT64_MIN || n > INT64_MAX) throw new LoginError('invalid');
  return n;
}

const i64 = value => encI64LE(parseNetworkId(value));

function encodeText(value) {
  if (typeof value !== 'string' || !value.isWellFormed()) throw new LoginError('invalid');
  const body = writeUtf8(value);
  if (body.length < 65535) return concatBytes([u16(body.length), body]);
  return concatBytes([u16(65535), u32(body.length), body]);
}

function encodeWide(value) {
  if (typeof value !== 'string' || !value.isWellFormed()) throw new LoginError('invalid');
  return concatBytes([u32(value.length), writeUtf16LE(value)]);
}

function encodeStringId(sid) {
  if (!sid || typeof sid !== 'object') throw new LoginError('invalid');
  return concatBytes([encodeText(sid.table), u32(sid.index), encodeText(sid.name)]);
}

function encodeVector(vec) {
  if (!vec || typeof vec !== 'object') throw new LoginError('invalid');
  return concatBytes([f32(vec.x), f32(vec.y), f32(vec.z)]);
}

function encodeTokenData(tok) {
  if (!tok || typeof tok !== 'object') throw new LoginError('invalid');
  return concatBytes([
    encodeWide(tok.objectName),
    encodeStringId(tok.objectStringId),
    encodeText(tok.targetTemplateName),
    encodeVector(tok.location),
    encodeText(tok.planetName),
  ]);
}

function checkArray(value, max = MAX_ARRAY) {
  if (!Array.isArray(value) || value.length > max) throw new LoginError('invalid');
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) throw new LoginError('invalid');
  }
  return value;
}

function readBool(r) {
  const v = r.byte();
  if (v > 1) throw new LoginError('protocol');
  return v === 1;
}

function readCount(r, signed = false) {
  const count = signed ? r.int() : r.u32();
  if (count < 0 || count > MAX_ARRAY) throw new LoginError('protocol');
  return count;
}

function readStringId(r) {
  return { table: r.text(), index: r.u32(), name: r.text() };
}

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

function readTokenData(r) {
  return {
    objectName: r.wide(),
    objectStringId: readStringId(r),
    targetTemplateName: r.text(),
    location: readVector(r),
    planetName: r.text(),
  };
}

// ---------------------------------------------------------------------------
// 1. CM_npcConversationStart (221) — MessageQueueStartNpcConversation.cpp:32-70
// ---------------------------------------------------------------------------
export const parseStartNpcConversation = input => withReader(input, r => ({
  code: 221,
  type: 'CM_npcConversationStart',
  npcId: r.id(),
  starter: r.byte(),
  conversationName: r.text(),
  appearanceOverrideTemplateCrc: r.u32(),
}));

export const encodeStartNpcConversation = msg => {
  const { npcId, starter, conversationName, appearanceOverrideTemplateCrc } = requireObject(msg);
  return concatBytes([i64(npcId), u8(starter), encodeText(conversationName), u32(appearanceOverrideTemplateCrc)]);
};

// ---------------------------------------------------------------------------
// 2. CM_npcConversationStop (222) — MessageQueueStopNpcConversation.cpp:32-81
// ---------------------------------------------------------------------------
export const parseStopNpcConversation = input => withReader(input, r => ({
  code: 222,
  type: 'CM_npcConversationStop',
  npcId: r.id(),
  finalMessageId: readStringId(r),
  finalMessageProse: r.wide(),
  finalResponse: r.wide(),
}));

export const encodeStopNpcConversation = msg => {
  const { npcId, finalMessageId, finalMessageProse, finalResponse } = requireObject(msg);
  return concatBytes([i64(npcId), encodeStringId(finalMessageId), encodeWide(finalMessageProse), encodeWide(finalResponse)]);
};

// ---------------------------------------------------------------------------
// 3. CM_npcConversationMessage (223) — MessageQueueNpcConversationMessage.cpp:33-54
// ---------------------------------------------------------------------------
export const parseNpcConversationMessage = input => withReader(input, r => ({
  code: 223,
  type: 'CM_npcConversationMessage',
  message: r.wide(),
}));

export const encodeNpcConversationMessage = msg => encodeWide(requireObject(msg).message);

// ---------------------------------------------------------------------------
// 4. CM_npcConversationResponses (224) — MessageQueueStringList.cpp:39-73
// ---------------------------------------------------------------------------
export const parseNpcConversationResponses = input => withReader(input, r => {
  const count = r.byte();
  const responses = Array.from({ length: count }, () => r.wide());
  return { code: 224, type: 'CM_npcConversationResponses', responses };
});

export const encodeNpcConversationResponses = msg => {
  const list = checkArray(requireObject(msg).responses, 255);
  return concatBytes([u8(list.length), ...list.map(encodeWide)]);
};

// ---------------------------------------------------------------------------
// 5. CM_missionListResponse (246) — MessageQueueMissionListResponseArchive.cpp:23-62
//    & MessageQueueMissionListResponseDataArchive.cpp:18-50
// ---------------------------------------------------------------------------
export const parseMissionListResponse = input => withReader(input, r => {
  const sequenceId = r.byte();
  const bountyTerminal = readBool(r);
  const count = readCount(r, false);
  const entries = Array.from({ length: count }, () => ({
    bond: r.int(),
    creatorName: r.wide(),
    targetName: r.wide(),
    description: readStringId(r),
    difficulty: r.int(),
    endLocationPlanetName: r.text(),
    endLocationRegionName: r.wide(),
    missionData: r.id(),
    missionType: r.wide(),
    reward: r.int(),
    startLocationPlanetName: r.text(),
    startLocationRegionName: r.wide(),
    title: readStringId(r),
  }));
  return { code: 246, type: 'CM_missionListResponse', sequenceId, bountyTerminal, entries };
});

export const encodeMissionListResponse = msg => {
  const { sequenceId, bountyTerminal, entries } = requireObject(msg);
  const list = checkArray(entries);
  return concatBytes([
    u8(sequenceId),
    boolByte(bountyTerminal),
    u32(list.length),
    ...list.map(e => {
      requireObject(e);
      return concatBytes([
        i32(e.bond),
        encodeWide(e.creatorName),
        encodeWide(e.targetName),
        encodeStringId(e.description),
        i32(e.difficulty),
        encodeText(e.endLocationPlanetName),
        encodeWide(e.endLocationRegionName),
        i64(e.missionData),
        encodeWide(e.missionType),
        i32(e.reward),
        encodeText(e.startLocationPlanetName),
        encodeWide(e.startLocationRegionName),
        encodeStringId(e.title),
      ]);
    }),
  ]);
};

// ---------------------------------------------------------------------------
// 6. CM_missionDetailsResponse (248) — MessageQueueMissionDetailsResponse.cpp:57-78
//    & MessageQueueMissionDetailsResponseDataArchive.cpp:19-100
// ---------------------------------------------------------------------------
export const parseMissionDetailsResponse = input => withReader(input, r => ({
  code: 248,
  type: 'CM_missionDetailsResponse',
  sequenceId: r.byte(),
  missionType: r.text(),
  idMissionData: r.id(),
  tokenOwner: readTokenData(r),
  tokenTarget: readTokenData(r),
  tokenStart: readTokenData(r),
  tokenEnd: readTokenData(r),
  targetCount: r.u32(),
  reward: r.u32(),
  bond: r.u32(),
  timeExpiration: r.u32(),
  timeLimit: r.u32(),
  profession: r.text(),
  rankMinimum: r.u32(),
  successRateMinimum: r.byte(),
  friendsList: readBool(r),
  tokenPlayerAssociation: readTokenData(r),
  factionName: r.text(),
  factionDeclared: readBool(r),
}));

export const encodeMissionDetailsResponse = msg => {
  requireObject(msg);
  return concatBytes([
    u8(msg.sequenceId),
    encodeText(msg.missionType),
    i64(msg.idMissionData),
    encodeTokenData(msg.tokenOwner),
    encodeTokenData(msg.tokenTarget),
    encodeTokenData(msg.tokenStart),
    encodeTokenData(msg.tokenEnd),
    u32(msg.targetCount),
    u32(msg.reward),
    u32(msg.bond),
    u32(msg.timeExpiration),
    u32(msg.timeLimit),
    encodeText(msg.profession),
    u32(msg.rankMinimum),
    u8(msg.successRateMinimum),
    boolByte(msg.friendsList),
    encodeTokenData(msg.tokenPlayerAssociation),
    encodeText(msg.factionName),
    boolByte(msg.factionDeclared),
  ]);
};

// ---------------------------------------------------------------------------
// 7. CM_missionCreateRequest (255) — MessageQueueMissionCreateRequest.cpp:42-58
//    & MessageQueueMissionCreateRequestDataArchive.cpp:17-33
// ---------------------------------------------------------------------------
export const parseMissionCreateRequest = input => withReader(input, r => ({
  code: 255,
  type: 'CM_missionCreateRequest',
  sequenceId: r.byte(),
  missionType: r.byte(),
  idAssignee: r.id(),
  idTerminal: r.id(),
  idTarget: r.id(),
  reward: r.u32(),
}));

export const encodeMissionCreateRequest = msg => {
  const { sequenceId, missionType, idAssignee, idTerminal, idTarget, reward } = requireObject(msg);
  return concatBytes([u8(sequenceId), u8(missionType), i64(idAssignee), i64(idTerminal), i64(idTarget), u32(reward)]);
};

// ---------------------------------------------------------------------------
// 8. CM_draftSchematicsMessage (258) — MessageQueueDraftSchematics.cpp:67-110
// ---------------------------------------------------------------------------
export const parseDraftSchematics = input => withReader(input, r => {
  const toolId = r.id();
  const stationId = r.id();
  const count = readCount(r, true);
  const schematics = Array.from({ length: count }, () => ({
    serverCrc: r.u32(),
    sharedCrc: r.u32(),
    category: r.int(),
  }));
  return { code: 258, type: 'CM_draftSchematicsMessage', toolId, stationId, schematics };
});

export const encodeDraftSchematics = msg => {
  const { toolId, stationId, schematics } = requireObject(msg);
  const list = checkArray(schematics);
  return concatBytes([
    i64(toolId),
    i64(stationId),
    i32(list.length),
    ...list.map(s => {
      requireObject(s);
      return concatBytes([u32(s.serverCrc), u32(s.sharedCrc), i32(s.category)]);
    }),
  ]);
};

// ---------------------------------------------------------------------------
// 9. CM_experimentMessage (262) — MessageQueueCraftExperiment.cpp:33-78
// ---------------------------------------------------------------------------
export const parseCraftExperiment = input => withReader(input, r => {
  const sequenceId = r.byte();
  const count = readCount(r, true);
  const experiments = Array.from({ length: count }, () => ({
    attributeIndex: r.int(),
    experimentPoints: r.int(),
  }));
  const coreLevel = r.int();
  return { code: 262, type: 'CM_experimentMessage', sequenceId, experiments, coreLevel };
});

export const encodeCraftExperiment = msg => {
  const { sequenceId, experiments, coreLevel } = requireObject(msg);
  const list = checkArray(experiments);
  return concatBytes([
    u8(sequenceId),
    i32(list.length),
    ...list.map(e => {
      requireObject(e);
      return concatBytes([i32(e.attributeIndex), i32(e.experimentPoints)]);
    }),
    i32(coreLevel),
  ]);
};

// ---------------------------------------------------------------------------
// 10. CM_fillSchematicSlotMessage (263) — MessageQueueCraftFillSlot.cpp:34-60
// ---------------------------------------------------------------------------
export const parseCraftFillSlot = input => withReader(input, r => ({
  code: 263,
  type: 'CM_fillSchematicSlotMessage',
  ingredient: r.id(),
  slot: r.int(),
  option: r.int(),
  sequenceId: r.byte(),
}));

export const encodeCraftFillSlot = msg => {
  const { ingredient, slot, option, sequenceId } = requireObject(msg);
  return concatBytes([i64(ingredient), i32(slot), i32(option), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 11. CM_emptySchematicSlotMessage (264) — MessageQueueCraftEmptySlot.cpp:42-66
// ---------------------------------------------------------------------------
export const parseCraftEmptySlot = input => withReader(input, r => ({
  code: 264,
  type: 'CM_emptySchematicSlotMessage',
  slot: r.int(),
  targetContainer: r.id(),
  sequenceId: r.byte(),
}));

export const encodeCraftEmptySlot = msg => {
  const { slot, targetContainer, sequenceId } = requireObject(msg);
  return concatBytes([i32(slot), i64(targetContainer), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 12. CM_requestCraftingSession (271) — MessageQueueCraftRequestSession.cpp:34-55
// ---------------------------------------------------------------------------
export const parseCraftRequestSession = input => withReader(input, r => ({
  code: 271,
  type: 'CM_requestCraftingSession',
  stationId: r.id(),
  sequenceId: r.byte(),
}));

export const encodeCraftRequestSession = msg => {
  const { stationId, sequenceId } = requireObject(msg);
  return concatBytes([i64(stationId), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 13. CM_secureTrade (277) — MessageQueueSecureTrade.cpp:79-106, .h:24-34
// ---------------------------------------------------------------------------
export const parseSecureTrade = input => withReader(input, r => {
  const tradeMessageId = r.int();
  if (tradeMessageId < 0 || tradeMessageId >= 7) throw new LoginError('protocol');
  return {
    code: 277,
    type: 'CM_secureTrade',
    tradeMessageId,
    initiator: r.id(),
    recipient: r.id(),
  };
});

export const encodeSecureTrade = msg => {
  const { tradeMessageId, initiator, recipient } = requireObject(msg);
  if (!Number.isInteger(tradeMessageId) || tradeMessageId < 0 || tradeMessageId >= 7) {
    throw new LoginError('invalid');
  }
  return concatBytes([i32(tradeMessageId), i64(initiator), i64(recipient)]);
};

// ---------------------------------------------------------------------------
// 14. CM_imageDesignerChange (568) — ImageDesignChangeMessage.cpp:107-221
// ---------------------------------------------------------------------------
export const parseImageDesignChange = input => withReader(input, r => {
  const designerId = r.id();
  const recipientId = r.id();
  const terminalId = r.id();
  const newHairSet = readBool(r);
  const newHairAsset = r.text();
  const hairCustomizationData = r.text();
  const designType = r.int();
  const startingTime = r.int();
  const designerRequiredCredits = r.int();
  const recipientPaidCredits = r.int();
  const accepted = readBool(r);
  const origin = r.int();
  const bodySkillMod = r.int();
  const faceSkillMod = r.int();
  const markingsSkillMod = r.int();
  const hairSkillMod = r.int();
  const morphCount = readCount(r, true);
  const morphChanges = Array.from({ length: morphCount }, () => ({ name: r.text(), value: r.float() }));
  const indexCount = readCount(r, true);
  const indexChanges = Array.from({ length: indexCount }, () => ({ name: r.text(), value: r.int() }));
  const holoEmote = r.text();
  return {
    code: 568,
    type: 'CM_imageDesignerChange',
    designerId,
    recipientId,
    terminalId,
    newHairSet,
    newHairAsset,
    hairCustomizationData,
    designType,
    startingTime,
    designerRequiredCredits,
    recipientPaidCredits,
    accepted,
    origin,
    bodySkillMod,
    faceSkillMod,
    markingsSkillMod,
    hairSkillMod,
    morphChanges,
    indexChanges,
    holoEmote,
  };
});

export const encodeImageDesignChange = msg => {
  requireObject(msg);
  const morphs = checkArray(msg.morphChanges);
  const indexes = checkArray(msg.indexChanges);
  return concatBytes([
    i64(msg.designerId),
    i64(msg.recipientId),
    i64(msg.terminalId),
    boolByte(msg.newHairSet),
    encodeText(msg.newHairAsset),
    encodeText(msg.hairCustomizationData),
    i32(msg.designType),
    i32(msg.startingTime),
    i32(msg.designerRequiredCredits),
    i32(msg.recipientPaidCredits),
    boolByte(msg.accepted),
    i32(msg.origin),
    i32(msg.bodySkillMod),
    i32(msg.faceSkillMod),
    i32(msg.markingsSkillMod),
    i32(msg.hairSkillMod),
    i32(morphs.length),
    ...morphs.map(m => {
      requireObject(m);
      return concatBytes([encodeText(m.name), f32(m.value)]);
    }),
    i32(indexes.length),
    ...indexes.map(x => {
      requireObject(x);
      return concatBytes([encodeText(x.name), i32(x.value)]);
    }),
    encodeText(msg.holoEmote),
  ]);
};

// ---------------------------------------------------------------------------
// 15. CM_imageDesignerStart (570) — ImageDesignStartMessage.cpp:34-61
// ---------------------------------------------------------------------------
export const parseImageDesignStart = input => withReader(input, r => ({
  code: 570,
  type: 'CM_imageDesignerStart',
  designerId: r.id(),
  recipientId: r.id(),
  terminalId: r.id(),
  currentHoloEmote: r.text(),
}));

export const encodeImageDesignStart = msg => {
  const { designerId, recipientId, terminalId, currentHoloEmote } = requireObject(msg);
  return concatBytes([i64(designerId), i64(recipientId), i64(terminalId), encodeText(currentHoloEmote)]);
};

// ---------------------------------------------------------------------------
// 16. CM_spaceShipHit (1075) — MessageQueueShipHit.cpp:58-84
// ---------------------------------------------------------------------------
export const parseShipHit = input => withReader(input, r => ({
  code: 1075,
  type: 'CM_spaceShipHit',
  up_w: readVector(r),
  hitLocation_o: readVector(r),
  hitType: r.int(),
  integrity: r.float(),
  previousIntegrity: r.float(),
}));

export const encodeShipHit = msg => {
  const { up_w, hitLocation_o, hitType, integrity, previousIntegrity } = requireObject(msg);
  return concatBytes([encodeVector(up_w), encodeVector(hitLocation_o), i32(hitType), f32(integrity), f32(previousIntegrity)]);
};

// ---------------------------------------------------------------------------
// 17. CM_groupLotteryWindowCloseResults (1088) — SetupSwgSharedNetworkMessages.cpp:446-454,650
// ---------------------------------------------------------------------------
export const parseGroupLotteryWindowCloseResults = input => withReader(input, r => {
  const containerId = r.id();
  const count = readCount(r, true); // Archive::get(std::vector<A>) uses signed int32 length
  const selectedItems = Array.from({ length: count }, () => r.id());
  return { code: 1088, type: 'CM_groupLotteryWindowCloseResults', containerId, selectedItems };
});

export const encodeGroupLotteryWindowCloseResults = msg => {
  const { containerId, selectedItems } = requireObject(msg);
  const list = checkArray(selectedItems);
  return concatBytes([i64(containerId), i32(list.length), ...list.map(i64)]);
};

// ---------------------------------------------------------------------------
// 18. CM_questTaskCounterData (1089) — MessageQueueQuestTaskCounterMessage.cpp:43-78
// ---------------------------------------------------------------------------
export const parseQuestTaskCounter = input => withReader(input, r => ({
  code: 1089,
  type: 'CM_questTaskCounterData',
  questName: r.text(),
  taskId: r.int(),
  sourceName: r.wide(),
  counter: r.int(),
  counterMax: r.int(),
}));

export const encodeQuestTaskCounter = msg => {
  const { questName, taskId, sourceName, counter, counterMax } = requireObject(msg);
  return concatBytes([encodeText(questName), i32(taskId), encodeWide(sourceName), i32(counter), i32(counterMax)]);
};

// ---------------------------------------------------------------------------
// 19. CM_showCombatText (1114) — MessageQueueShowCombatTextArchive.cpp:17-65
// ---------------------------------------------------------------------------
export const parseShowCombatText = input => withReader(input, r => ({
  code: 1114,
  type: 'CM_showCombatText',
  defenderId: r.id(),
  attackerId: r.id(),
  outputTextId: readStringId(r),
  outputTextOOB: r.wide(),
  scale: r.float(),
  r: r.byte(),
  g: r.byte(),
  b: r.byte(),
  flags: r.byte(),
}));

export const encodeShowCombatText = msg => {
  requireObject(msg);
  return concatBytes([
    i64(msg.defenderId),
    i64(msg.attackerId),
    encodeStringId(msg.outputTextId),
    encodeWide(msg.outputTextOOB),
    f32(msg.scale),
    u8(msg.r),
    u8(msg.g),
    u8(msg.b),
    u8(msg.flags),
  ]);
};

// ---------------------------------------------------------------------------
// 20. CM_cyberneticsOpen (1201) — MessageQueueCyberneticsOpen.cpp:32-53
// ---------------------------------------------------------------------------
export const parseCyberneticsOpen = input => withReader(input, r => ({
  code: 1201,
  type: 'CM_cyberneticsOpen',
  openType: r.int(),
  npcId: r.id(),
}));

export const encodeCyberneticsOpen = msg => {
  const { openType, npcId } = requireObject(msg);
  return concatBytes([i32(openType), i64(npcId)]);
};

// ---------------------------------------------------------------------------
// 21. CM_cyberneticsChangeRequest (1202) — MessageQueueCyberneticsChangeRequest.cpp:32-56
// ---------------------------------------------------------------------------
export const parseCyberneticsChangeRequest = input => withReader(input, r => ({
  code: 1202,
  type: 'CM_cyberneticsChangeRequest',
  changeType: r.int(),
  cyberneticPiece: r.id(),
  target: r.id(),
}));

export const encodeCyberneticsChangeRequest = msg => {
  const { changeType, cyberneticPiece, target } = requireObject(msg);
  return concatBytes([i32(changeType), i64(cyberneticPiece), i64(target)]);
};

// ---------------------------------------------------------------------------
// 22. CM_spaceMiningSaleSellResource (1206) — MessageQueueSpaceMiningSellResource.cpp:34-63
// ---------------------------------------------------------------------------
export const parseSpaceMiningSellResource = input => withReader(input, r => ({
  code: 1206,
  type: 'CM_spaceMiningSaleSellResource',
  shipId: r.id(),
  spaceStationId: r.id(),
  resourceId: r.id(),
  amount: r.int(),
}));

export const encodeSpaceMiningSellResource = msg => {
  const { shipId, spaceStationId, resourceId, amount } = requireObject(msg);
  return concatBytes([i64(shipId), i64(spaceStationId), i64(resourceId), i32(amount)]);
};

const PARSERS_BY_CODE = new Map([
  [221, parseStartNpcConversation],
  [222, parseStopNpcConversation],
  [223, parseNpcConversationMessage],
  [224, parseNpcConversationResponses],
  [246, parseMissionListResponse],
  [248, parseMissionDetailsResponse],
  [255, parseMissionCreateRequest],
  [258, parseDraftSchematics],
  [262, parseCraftExperiment],
  [263, parseCraftFillSlot],
  [264, parseCraftEmptySlot],
  [271, parseCraftRequestSession],
  [277, parseSecureTrade],
  [568, parseImageDesignChange],
  [570, parseImageDesignStart],
  [1075, parseShipHit],
  [1088, parseGroupLotteryWindowCloseResults],
  [1089, parseQuestTaskCounter],
  [1114, parseShowCombatText],
  [1201, parseCyberneticsOpen],
  [1202, parseCyberneticsChangeRequest],
  [1206, parseSpaceMiningSellResource],
]);

// Dispatch a controller payload by numeric CM_* code. Returns null for unknown codes;
// accepts either a standalone Buffer/Uint8Array (strict full-consume) or a Reader.
export function parseControllerWave2Payload(code, readerOrBuf) {
  const parser = PARSERS_BY_CODE.get(code);
  if (!parser) return null;
  return parser(readerOrBuf);
}
