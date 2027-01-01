// SWG ObjControllerMessage Wave 3 domain payload codecs (22 verified CM_* codes).
// Disjoint from Wave 1 (controller-messages.js) and Wave 2 (controller-wave2.js).
// Covers harvesters, crafting/draft slots/weights, missions, ship collision,
// role icon, and player-created sagas. Every enum comes from GameControllerMessage.def
// and every field layout comes from its C++ MessageQueue* / Archive::put/get source.
import { Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encF32LE,
  encI8,
  encI32LE,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  readI8,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CONTROLLER_WAVE3_CODES = Object.freeze({
  CM_clientResourceHarvesterActivate: 229,
  CM_clientResourceHarvesterDeactivate: 230,
  CM_clientResourceHarvesterResourceData: 234,
  CM_clientResourceHarvesterResourceSelect: 235,
  CM_clientResourceHarvesterSurvey: 236,
  CM_clientResourceHarvesterEmptyHopperResponse: 238,
  CM_missionAcceptRequest: 249,
  CM_missionAcceptResponse: 250,
  CM_draftSlotsMessage: 259,
  CM_ingredientsHopperMessage: 261,
  CM_nextCraftingStage: 265,
  CM_createPrototype: 266,
  CM_createManfSchematic: 267,
  CM_craftingResult: 268,
  CM_selectDraftSchematic: 270,
  CM_missionAbort: 322,
  CM_setCustomizationData: 346,
  CM_draftSlotsQueryResponse: 447,
  CM_resourceWeights: 519,
  CM_updateShipOnCollision: 1021,
  CM_changeRoleIconChoice: 1101,
  CM_createSaga: 1244,
});

export const CONTROLLER_WAVE3_NAMES_BY_CODE = Object.freeze(
  Object.fromEntries(Object.entries(CONTROLLER_WAVE3_CODES).map(([k, v]) => [v, k])),
);

const MAX_ARRAY = 1024;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;
const UINT32_MAX = 0xffffffff;

// CraftingData.h:158-170
const IT_ITEM = 1;
const IT_TEMPLATE = 2;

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
  if (readerOrBuf instanceof Reader) return fn(readerOrBuf);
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

const i8 = v => {
  if (!Number.isInteger(v) || v < -128 || v > 127) throw new LoginError('invalid');
  return encI8(v);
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

function readInt8(r) {
  return readI8(r.take(1), 0);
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

// MessageQueueDraftSlotsDataArchive.cpp:23-77 & MessageQueueDraftSlotsDataOptionArchive.cpp:20-43
function readDraftSlot(r) {
  const name = readStringId(r);
  const optional = readBool(r);
  const optionCount = readCount(r, true);
  let componentSlot = false;
  const options = Array.from({ length: optionCount }, () => {
    const optName = readStringId(r);
    const ingredient = r.wide();
    const type = r.byte();
    const amountNeeded = r.int();
    if (type === IT_ITEM || type === IT_TEMPLATE) componentSlot = true;
    return { name: optName, ingredient, type, amountNeeded };
  });
  const hardpoint = componentSlot ? r.text() : '';
  return { name, optional, options, hardpoint };
}

function encodeDraftSlot(slot) {
  if (!slot || typeof slot !== 'object') throw new LoginError('invalid');
  const options = checkArray(slot.options);
  let componentSlot = false;
  const optBufs = options.map(opt => {
    if (!opt || typeof opt !== 'object') throw new LoginError('invalid');
    if (opt.type === IT_ITEM || opt.type === IT_TEMPLATE) componentSlot = true;
    return concatBytes([encodeStringId(opt.name), encodeWide(opt.ingredient), u8(opt.type), i32(opt.amountNeeded)]);
  });
  const parts = [encodeStringId(slot.name), boolByte(slot.optional), i32(options.length), ...optBufs];
  if (componentSlot) parts.push(encodeText(slot.hardpoint ?? ''));
  return concatBytes(parts);
}

// Helpers for shared MessageQueue* wire shapes.
const decodeNetworkId = (input, code, type) =>
  withReader(input, r => ({ code, type, id: r.id() }));
const encodeNetworkId = msg => i64(requireObject(msg).id);

const decodeNetworkIdPair = (input, code, type) =>
  withReader(input, r => ({ code, type, firstId: r.id(), secondId: r.id() }));
const encodeNetworkIdPair = msg => {
  const { firstId, secondId } = requireObject(msg);
  return concatBytes([i64(firstId), i64(secondId)]);
};

const decodeGenericSeq = (input, code, type) =>
  withReader(input, r => ({ code, type, sequenceId: r.byte() }));
const encodeGenericSeq = msg => u8(requireObject(msg).sequenceId);

// ---------------------------------------------------------------------------
// 1. CM_clientResourceHarvesterActivate (229) — MessageQueueNetworkId.cpp:27
// ---------------------------------------------------------------------------
export const parseHarvesterActivate = input => decodeNetworkId(input, 229, 'CM_clientResourceHarvesterActivate');
export const encodeHarvesterActivate = encodeNetworkId;

// ---------------------------------------------------------------------------
// 2. CM_clientResourceHarvesterDeactivate (230) — MessageQueueNetworkId.cpp:28
// ---------------------------------------------------------------------------
export const parseHarvesterDeactivate = input => decodeNetworkId(input, 230, 'CM_clientResourceHarvesterDeactivate');
export const encodeHarvesterDeactivate = encodeNetworkId;

// ---------------------------------------------------------------------------
// 3. CM_clientResourceHarvesterResourceData (234)
//    MessageQueueHarvesterResourceData.cpp:40-65 & InstallationResourceDataArchive.h:23-39
//    Wire order per entry: (id, name, parentName, efficiency)
// ---------------------------------------------------------------------------
export const parseHarvesterResourceData = input => withReader(input, r => {
  const harvesterId = r.id();
  const count = readCount(r, false);
  const resources = Array.from({ length: count }, () => ({
    id: r.id(),
    name: r.text(),
    parentName: r.text(),
    efficiency: r.byte(),
  }));
  return { code: 234, type: 'CM_clientResourceHarvesterResourceData', harvesterId, resources };
});

export const encodeHarvesterResourceData = msg => {
  const { harvesterId, resources } = requireObject(msg);
  const list = checkArray(resources);
  return concatBytes([
    i64(harvesterId),
    u32(list.length),
    ...list.map(res => {
      requireObject(res);
      return concatBytes([i64(res.id), encodeText(res.name), encodeText(res.parentName), u8(res.efficiency)]);
    }),
  ]);
};

// ---------------------------------------------------------------------------
// 4. CM_clientResourceHarvesterResourceSelect (235) — MessageQueueNetworkIdPair.cpp:25
// ---------------------------------------------------------------------------
export const parseHarvesterResourceSelect = input => decodeNetworkIdPair(input, 235, 'CM_clientResourceHarvesterResourceSelect');
export const encodeHarvesterResourceSelect = encodeNetworkIdPair;

// ---------------------------------------------------------------------------
// 5. CM_clientResourceHarvesterSurvey (236) — MessageQueueNetworkIdPair.cpp:26
// ---------------------------------------------------------------------------
export const parseHarvesterSurvey = input => decodeNetworkIdPair(input, 236, 'CM_clientResourceHarvesterSurvey');
export const encodeHarvesterSurvey = encodeNetworkIdPair;

// ---------------------------------------------------------------------------
// 6. CM_clientResourceHarvesterEmptyHopperResponse (238)
//    MessageQueueGenericResponse.cpp:25 & MessageQueueGenericResponseArchive.cpp:16-40
// ---------------------------------------------------------------------------
export const parseHarvesterEmptyHopperResponse = input => withReader(input, r => ({
  code: 238,
  type: 'CM_clientResourceHarvesterEmptyHopperResponse',
  requestId: r.int(),
  success: readBool(r),
  sequenceId: r.byte(),
}));

export const encodeHarvesterEmptyHopperResponse = msg => {
  const { requestId, success, sequenceId } = requireObject(msg);
  return concatBytes([i32(requestId), boolByte(success), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 7. CM_missionAcceptRequest (249) — MessageQueueMissionGenericRequest.cpp:24
//    & MessageQueueMissionGenericRequestArchive.cpp:17-36
// ---------------------------------------------------------------------------
export const parseMissionAcceptRequest = input => withReader(input, r => ({
  code: 249,
  type: 'CM_missionAcceptRequest',
  missionObjectId: r.id(),
  terminalId: r.id(),
  sequenceId: r.byte(),
}));

export const encodeMissionAcceptRequest = msg => {
  const { missionObjectId, terminalId, sequenceId } = requireObject(msg);
  return concatBytes([i64(missionObjectId), i64(terminalId), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 8. CM_missionAcceptResponse (250) — MessageQueueMissionGenericResponse.cpp:24
//    & MessageQueueMissionGenericResponseArchive.cpp:17-36
// ---------------------------------------------------------------------------
export const parseMissionAcceptResponse = input => withReader(input, r => ({
  code: 250,
  type: 'CM_missionAcceptResponse',
  missionObjectId: r.id(),
  success: readBool(r),
  sequenceId: r.byte(),
}));

export const encodeMissionAcceptResponse = msg => {
  const { missionObjectId, success, sequenceId } = requireObject(msg);
  return concatBytes([i64(missionObjectId), boolByte(success), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 9. CM_draftSlotsMessage (259) — MessageQueueDraftSlots.cpp:35-92
// ---------------------------------------------------------------------------
export const parseDraftSlots = input => withReader(input, r => {
  const toolId = r.id();
  const manfSchemId = r.id();
  const prototypeId = r.id();
  const volume = r.int();
  const canManufacture = readBool(r);
  const slotCount = readCount(r, true);
  const slots = Array.from({ length: slotCount }, () => readDraftSlot(r));
  return {
    code: 259,
    type: 'CM_draftSlotsMessage',
    toolId,
    manfSchemId,
    prototypeId,
    volume,
    canManufacture,
    slots,
  };
});

export const encodeDraftSlots = msg => {
  requireObject(msg);
  const slots = checkArray(msg.slots);
  return concatBytes([
    i64(msg.toolId),
    i64(msg.manfSchemId),
    i64(msg.prototypeId),
    i32(msg.volume),
    boolByte(msg.canManufacture),
    i32(slots.length),
    ...slots.map(encodeDraftSlot),
  ]);
};

// ---------------------------------------------------------------------------
// 10. CM_ingredientsHopperMessage (261) — MessageQueueCraftIngredients.cpp:32-72
// ---------------------------------------------------------------------------
export const parseCraftIngredients = input => withReader(input, r => {
  const count = readCount(r, true);
  const ingredients = Array.from({ length: count }, () => ({
    name: r.wide(),
    ingredientType: r.byte(),
    quantity: r.int(),
  }));
  return { code: 261, type: 'CM_ingredientsHopperMessage', ingredients };
});

export const encodeCraftIngredients = msg => {
  const list = checkArray(requireObject(msg).ingredients);
  return concatBytes([
    i32(list.length),
    ...list.map(i => {
      requireObject(i);
      return concatBytes([encodeWide(i.name), u8(i.ingredientType), i32(i.quantity)]);
    }),
  ]);
};

// ---------------------------------------------------------------------------
// 11. CM_nextCraftingStage (265) — MessageQueueGeneric.cpp:24
// ---------------------------------------------------------------------------
export const parseNextCraftingStage = input => decodeGenericSeq(input, 265, 'CM_nextCraftingStage');
export const encodeNextCraftingStage = encodeGenericSeq;

// ---------------------------------------------------------------------------
// 12. CM_createPrototype (266) — MessageQueueGeneric.cpp:27
// ---------------------------------------------------------------------------
export const parseCreatePrototype = input => decodeGenericSeq(input, 266, 'CM_createPrototype');
export const encodeCreatePrototype = encodeGenericSeq;

// ---------------------------------------------------------------------------
// 13. CM_createManfSchematic (267) — MessageQueueGeneric.cpp:28
// ---------------------------------------------------------------------------
export const parseCreateManfSchematic = input => decodeGenericSeq(input, 267, 'CM_createManfSchematic');
export const encodeCreateManfSchematic = encodeGenericSeq;

// ---------------------------------------------------------------------------
// 14. CM_craftingResult (268) — MessageQueueGenericIntResponse.cpp:23
//     & MessageQueueGenericIntResponseArchive.cpp:16-40
// ---------------------------------------------------------------------------
export const parseCraftingResult = input => withReader(input, r => ({
  code: 268,
  type: 'CM_craftingResult',
  requestId: r.int(),
  response: r.int(),
  sequenceId: r.byte(),
}));

export const encodeCraftingResult = msg => {
  const { requestId, response, sequenceId } = requireObject(msg);
  return concatBytes([i32(requestId), i32(response), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 15. CM_selectDraftSchematic (270) — MessageQueueCraftSelectSchematic.cpp:33-52
// ---------------------------------------------------------------------------
export const parseSelectDraftSchematic = input => withReader(input, r => ({
  code: 270,
  type: 'CM_selectDraftSchematic',
  schematic: r.int(),
}));

export const encodeSelectDraftSchematic = msg => i32(requireObject(msg).schematic);

// ---------------------------------------------------------------------------
// 16. CM_missionAbort (322) — MessageQueueNetworkId.cpp:32
// ---------------------------------------------------------------------------
export const parseMissionAbort = input => decodeNetworkId(input, 322, 'CM_missionAbort');
export const encodeMissionAbort = encodeNetworkId;

// ---------------------------------------------------------------------------
// 17. CM_setCustomizationData (346) — MessageQueueCraftCustomization.cpp:34-87
// ---------------------------------------------------------------------------
export const parseCraftCustomization = input => withReader(input, r => {
  const name = r.wide();
  const appearance = readInt8(r);
  const itemCount = r.int();
  const count = readInt8(r);
  if (count < 0) throw new LoginError('protocol');
  const customizations = Array.from({ length: count }, () => ({
    property: r.int(),
    value: r.int(),
  }));
  return {
    code: 346,
    type: 'CM_setCustomizationData',
    name,
    appearance,
    itemCount,
    customizations,
  };
});

export const encodeCraftCustomization = msg => {
  const { name, appearance, itemCount, customizations } = requireObject(msg);
  const list = checkArray(customizations, 127);
  return concatBytes([
    encodeWide(name),
    i8(appearance),
    i32(itemCount),
    i8(list.length),
    ...list.map(c => {
      requireObject(c);
      return concatBytes([i32(c.property), i32(c.value)]);
    }),
  ]);
};

// ---------------------------------------------------------------------------
// 18. CM_draftSlotsQueryResponse (447) — MessageQueueDraftSlotsQueryResponse.cpp:49-110
// ---------------------------------------------------------------------------
export const parseDraftSlotsQueryResponse = input => withReader(input, r => {
  const serverCrc = r.u32();
  const sharedCrc = r.u32();
  const complexity = r.int();
  const volume = r.int();
  const canManufacture = readBool(r);
  const slotCount = readCount(r, true);
  const slots = Array.from({ length: slotCount }, () => readDraftSlot(r));
  return {
    code: 447,
    type: 'CM_draftSlotsQueryResponse',
    serverCrc,
    sharedCrc,
    complexity,
    volume,
    canManufacture,
    slots,
  };
});

export const encodeDraftSlotsQueryResponse = msg => {
  requireObject(msg);
  const slots = checkArray(msg.slots);
  return concatBytes([
    u32(msg.serverCrc),
    u32(msg.sharedCrc),
    i32(msg.complexity),
    i32(msg.volume),
    boolByte(msg.canManufacture),
    i32(slots.length),
    ...slots.map(encodeDraftSlot),
  ]);
};

// ---------------------------------------------------------------------------
// 19. CM_resourceWeights (519) — MessageQueueResourceWeights.cpp:102-266
// ---------------------------------------------------------------------------
function readWeightGroup(r) {
  const attribute = r.byte();
  const slot = readInt8(r);
  const weightCount = r.byte();
  const weights = Array.from({ length: weightCount }, () => {
    const packed = r.byte();
    return { resource: (packed & 0xf0) >> 4, weight: packed & 0x0f };
  });
  return { attribute, slot, weights };
}

function encodeWeightGroup(group) {
  if (!group || typeof group !== 'object') throw new LoginError('invalid');
  const weights = checkArray(group.weights, 255);
  return concatBytes([
    u8(group.attribute),
    i8(group.slot),
    u8(weights.length),
    ...weights.map(w => {
      if (!w || !Number.isInteger(w.resource) || w.resource < 0 || w.resource > 15 ||
          !Number.isInteger(w.weight) || w.weight < 0 || w.weight > 15) {
        throw new LoginError('invalid');
      }
      return u8(((w.resource << 4) & 0xf0) | (w.weight & 0x0f));
    }),
  ]);
}

export const parseResourceWeights = input => withReader(input, r => {
  const serverCrc = r.u32();
  const sharedCrc = r.u32();
  const attribCount = r.byte();
  const assemblyWeights = Array.from({ length: attribCount }, () => readWeightGroup(r));
  const resourceMaxWeights = Array.from({ length: attribCount }, () => readWeightGroup(r));
  return {
    code: 519,
    type: 'CM_resourceWeights',
    serverCrc,
    sharedCrc,
    assemblyWeights,
    resourceMaxWeights,
  };
});

export const encodeResourceWeights = msg => {
  const { serverCrc, sharedCrc, assemblyWeights, resourceMaxWeights } = requireObject(msg);
  const asm = checkArray(assemblyWeights, 255);
  const max = checkArray(resourceMaxWeights, 255);
  if (asm.length !== max.length) throw new LoginError('invalid');
  return concatBytes([
    u32(serverCrc),
    u32(sharedCrc),
    u8(asm.length),
    ...asm.map(encodeWeightGroup),
    ...max.map(encodeWeightGroup),
  ]);
};

// ---------------------------------------------------------------------------
// 20. CM_updateShipOnCollision (1021) — MessageQueueUpdateShipOnCollision.cpp:38-78
// ---------------------------------------------------------------------------
export const parseUpdateShipOnCollision = input => withReader(input, r => ({
  code: 1021,
  type: 'CM_updateShipOnCollision',
  deltaToMove: readVector(r),
  newVelocity: readVector(r),
  clampedStrengthOfImpact: r.float(),
}));

export const encodeUpdateShipOnCollision = msg => {
  const { deltaToMove, newVelocity, clampedStrengthOfImpact } = requireObject(msg);
  return concatBytes([encodeVector(deltaToMove), encodeVector(newVelocity), f32(clampedStrengthOfImpact)]);
};

// ---------------------------------------------------------------------------
// 21. CM_changeRoleIconChoice (1101) — MessageQueueChangeRoleIconChoice.cpp:41-62
// ---------------------------------------------------------------------------
export const parseChangeRoleIconChoice = input => withReader(input, r => ({
  code: 1101,
  type: 'CM_changeRoleIconChoice',
  roleIconChoice: r.int(),
  sequenceId: r.byte(),
}));

export const encodeChangeRoleIconChoice = msg => {
  const { roleIconChoice, sequenceId } = requireObject(msg);
  return concatBytes([i32(roleIconChoice), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 22. CM_createSaga (1244) — MessageQueueCreateSaga.cpp:32-114
// ---------------------------------------------------------------------------
export const parseCreateSaga = input => withReader(input, r => {
  const questName = r.text();
  const questDescription = r.text();
  const MAX_TOTAL_ENTRIES = 4096;
  let totalEntries = 0;
  const numTasks = readCount(r, true);
  if (numTasks > Math.floor((r.packet.length - r.pos) / 8)) throw new LoginError('protocol');
  totalEntries += numTasks;
  if (totalEntries > MAX_TOTAL_ENTRIES) throw new LoginError('protocol');
  const tasks = Array.from({ length: numTasks }, () => {
    const taskType = r.int();
    const numParameters = readCount(r, true);
    if (numParameters > Math.floor((r.packet.length - r.pos) / 2)) throw new LoginError('protocol');
    totalEntries += numParameters;
    if (totalEntries > MAX_TOTAL_ENTRIES) throw new LoginError('protocol');
    const parameters = Array.from({ length: numParameters }, () => r.text());
    return { taskType, parameters };
  });
  const rewards = r.text();
  const recipe = readBool(r);
  const recipeOID = r.id();
  const shareAmount = r.int();
  return {
    code: 1244,
    type: 'CM_createSaga',
    questName,
    questDescription,
    tasks,
    rewards,
    recipe,
    recipeOID,
    shareAmount,
  };
});

export const encodeCreateSaga = msg => {
  requireObject(msg);
  const tasks = checkArray(msg.tasks);
  return concatBytes([
    encodeText(msg.questName),
    encodeText(msg.questDescription),
    i32(tasks.length),
    ...tasks.map(t => {
      if (!t || typeof t !== 'object') throw new LoginError('invalid');
      const params = checkArray(t.parameters);
      return concatBytes([i32(t.taskType), i32(params.length), ...params.map(encodeText)]);
    }),
    encodeText(msg.rewards),
    boolByte(msg.recipe),
    i64(msg.recipeOID),
    i32(msg.shareAmount),
  ]);
};

const PARSERS_BY_CODE = new Map([
  [229, parseHarvesterActivate],
  [230, parseHarvesterDeactivate],
  [234, parseHarvesterResourceData],
  [235, parseHarvesterResourceSelect],
  [236, parseHarvesterSurvey],
  [238, parseHarvesterEmptyHopperResponse],
  [249, parseMissionAcceptRequest],
  [250, parseMissionAcceptResponse],
  [259, parseDraftSlots],
  [261, parseCraftIngredients],
  [265, parseNextCraftingStage],
  [266, parseCreatePrototype],
  [267, parseCreateManfSchematic],
  [268, parseCraftingResult],
  [270, parseSelectDraftSchematic],
  [322, parseMissionAbort],
  [346, parseCraftCustomization],
  [447, parseDraftSlotsQueryResponse],
  [519, parseResourceWeights],
  [1021, parseUpdateShipOnCollision],
  [1101, parseChangeRoleIconChoice],
  [1244, parseCreateSaga],
]);

// Dispatch a controller payload by numeric CM_* code. Returns null for unknown codes;
// accepts either a standalone Buffer/Uint8Array (strict full-consume) or a Reader.
export function parseControllerWave3Payload(code, readerOrBuf) {
  const parser = PARSERS_BY_CODE.get(code);
  if (!parser) return null;
  return parser(readerOrBuf);
}
