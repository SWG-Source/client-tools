// Live Tier-4 Character & Equipment runtime wired directly to SWG parity codecs
// and pure UI mediator state models in lib/parity/.
//
// Zero edits to existing modules, zero native/ dependencies, deterministic when
// callers pass an explicit clock via opts.clock.

import { opcode, LoginError } from '../login.js';
import { CharacterStateStore } from './character-messages.js';
import {
  BUFF_BUILDER_CONTROLLER_IDS,
  parseCraftingBuffMessage,
} from './crafting-buff-messages.js';
import {
  BuffDisplayModel,
  InventoryActionBuilder,
  SAFE_KEY_RE,
  SAFE_SLOT_RE,
} from './ui-mediators.js';
import {
  BiographyCollectionsModel,
  CyberneticsModel,
  ExpertiseRoadmapModel,
  ImageDesignerModel,
  SWG_BIOGRAPHY_LIMITS,
  SWG_CYBERNETIC_SLOTS,
  SWG_ROADMAP_CONSTANTS,
} from './ui-mediators-space-custom.js';
import {
  parseParityControllerPayload,
  parseParityMessage,
} from './index.js';

const OBJ_CONTROLLER_OPCODE = opcode('ObjControllerMessage');
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DATA_STORAGE_CONTAINERS = new Set(['datapad', 'dataStorage']);
const DATA_STORAGE_TEMPLATE_RE = /\/(datapad|data_item|holocron|book)\//i;
const MAX_ITEMS = 600;
const MAX_REQUESTED_EXPERTISES = 256;

function toUint8View(bytes) {
  if (bytes instanceof Uint8Array) {
    try {
      const backing = bytes.buffer;
      if (!backing || backing.detached) throw new LoginError('protocol');
      return new Uint8Array(backing, bytes.byteOffset, bytes.byteLength);
    } catch {
      throw new LoginError('protocol');
    }
  }
  throw new LoginError('protocol');
}

function isPlainKey(value) {
  return typeof value === 'string' && SAFE_KEY_RE.test(value) && !FORBIDDEN_KEYS.has(value);
}

function isValidSlot(value) {
  return typeof value === 'string' && SAFE_SLOT_RE.test(value) && !FORBIDDEN_KEYS.has(value);
}

function fail(code, error) {
  return Object.freeze({ ok: false, code, error });
}

function cloneItem(item) {
  return Object.freeze({
    key: item.key,
    name: item.name,
    template: item.template,
    category: item.category,
    parent: item.parent,
    slot: item.slot,
    slots: Object.freeze([...item.slots]),
    quantity: item.quantity,
    container: item.container,
    locked: item.locked,
    isDataStorage: item.isDataStorage,
    isCybernetic: item.isCybernetic,
    compatibleSlots: Object.freeze([...item.compatibleSlots]),
    condition: item.condition,
    maxCondition: item.maxCondition,
  });
}

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const key = raw.key ?? raw.id;
  if (!isPlainKey(key)) return null;

  const template = typeof raw.template === 'string' ? raw.template : '';
  const rawParent = raw.parent ?? 'bag';
  const parent = rawParent === 'worn' || rawParent === 'bag' || DATA_STORAGE_CONTAINERS.has(rawParent)
    ? rawParent
    : isPlainKey(rawParent) ? rawParent : 'bag';

  const slots = Array.isArray(raw.slots)
    ? raw.slots.filter((s) => isValidSlot(s))
    : [];
  const slot = isValidSlot(raw.slot)
    ? raw.slot
    : parent === 'worn' && slots.length > 0 ? slots[0] : null;
  const compatibleSlots = Array.isArray(raw.compatibleSlots)
    ? raw.compatibleSlots.filter((s) => isValidSlot(s))
    : [];
  const isDataStorage = Boolean(
    raw.isDataStorage ||
    DATA_STORAGE_CONTAINERS.has(parent) ||
    DATA_STORAGE_TEMPLATE_RE.test(template),
  );
  const quantity = Number.isInteger(raw.quantity) && raw.quantity >= 0 ? raw.quantity : null;
  const condition = Number.isFinite(raw.condition) ? raw.condition : null;
  const maxCondition = Number.isFinite(raw.maxCondition) && raw.maxCondition > 0 ? raw.maxCondition : null;

  return {
    key,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 96) : key,
    template,
    category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim().slice(0, 48) : (isDataStorage ? 'Data' : 'Item'),
    parent,
    slot,
    slots,
    quantity,
    container: Boolean(raw.container),
    locked: Boolean(raw.locked),
    isDataStorage,
    isCybernetic: Boolean(raw.isCybernetic),
    compatibleSlots,
    condition,
    maxCondition,
  };
}

function emptyBuffBuilderState() {
  return {
    active: false,
    bufferId: null,
    recipientId: null,
    startingTime: 0,
    requiredCredits: 0,
    accepted: false,
    origin: null,
    components: [],
  };
}

function emptyCyberneticsMeta() {
  return {
    open: false,
    openType: null,
    npcId: null,
    lastRequest: null,
  };
}

function emptyImageDesignerMeta() {
  return {
    designerId: null,
    recipientId: null,
    terminalId: null,
  };
}

function cloneCharacterSnapshot(snap) {
  return Object.freeze({
    sheet: snap.sheet
      ? Object.freeze({
          ...snap.sheet,
          bindLoc: snap.sheet.bindLoc ? Object.freeze({ ...snap.sheet.bindLoc }) : null,
          bankLoc: snap.sheet.bankLoc ? Object.freeze({ ...snap.sheet.bankLoc }) : null,
          residenceLoc: snap.sheet.residenceLoc ? Object.freeze({ ...snap.sheet.residenceLoc }) : null,
          parsedResidence: snap.sheet.parsedResidence ? Object.freeze({ ...snap.sheet.parsedResidence }) : null,
        })
      : null,
    factions: snap.factions
      ? Object.freeze({
          rebel: snap.factions.rebel,
          imperial: snap.factions.imperial,
          criminal: snap.factions.criminal,
          npc: Object.freeze(snap.factions.npc.map((entry) => Object.freeze({ ...entry }))),
        })
      : null,
    collections: snap.collections
      ? Object.freeze({
          version: snap.collections.version,
          entries: Object.freeze(snap.collections.entries.map((entry) => Object.freeze({ ...entry }))),
        })
      : null,
    money: snap.money ? Object.freeze({ ...snap.money }) : null,
    edits: Object.freeze({ ...snap.edits }),
    lastDeleteReply: snap.lastDeleteReply ? Object.freeze({ ...snap.lastDeleteReply }) : null,
    characters: Object.freeze(snap.characters.map((entry) => Object.freeze({ ...entry }))),
  });
}

export function createCharacterRuntime(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const clock = typeof options.clock === 'function' ? options.clock : undefined;
  const maxBioLength = options.maxBioLength ?? SWG_BIOGRAPHY_LIMITS.maxLength;
  const maxExpertisePoints = options.maxExpertisePoints ?? SWG_ROADMAP_CONSTANTS.defaultMaxExpertisePoints;
  const autoRegisterExpertise = options.autoRegisterExpertise !== false;
  let hasBag = options.hasBag !== false;

  const characterStore = new CharacterStateStore();
  const inventoryBuilder = new InventoryActionBuilder();
  const buffDisplay = new BuffDisplayModel({ clock });
  let cybernetics = new CyberneticsModel();
  let imageDesigner = new ImageDesignerModel({ clock });
  let expertiseRoadmap = new ExpertiseRoadmapModel({ maxPoints: maxExpertisePoints });
  let bioCollections = new BiographyCollectionsModel({ maxBioLength });

  const items = new Map();
  const equipmentSlots = new Map();
  const subscribers = new Set();

  let buffBuilderState = emptyBuffBuilderState();
  let cyberneticsMeta = emptyCyberneticsMeta();
  let imageDesignerMeta = emptyImageDesignerMeta();
  let requestedExpertises = [];
  let seq = 0;

  function syncInventoryBuilder() {
    const builderRows = [];
    for (const item of items.values()) {
      const builderParent = DATA_STORAGE_CONTAINERS.has(item.parent) ? 'bag' : item.parent;
      builderRows.push({
        key: item.key,
        parent: builderParent,
        template: item.template,
        slots: item.slots,
        quantity: item.quantity,
        container: item.container,
        locked: item.locked,
      });
    }
    inventoryBuilder.updateSnapshot({ bag: hasBag, items: builderRows });
  }

  function rebuildEquipmentSlots() {
    equipmentSlots.clear();
    for (const item of items.values()) {
      if (item.parent === 'worn') {
        const slot = item.slot ?? item.slots[0];
        if (isValidSlot(slot)) {
          item.slot = slot;
          equipmentSlots.set(slot, item.key);
        }
      }
    }
  }

  function seedFromOptions() {
    if (Array.isArray(options.initialItems)) {
      for (const raw of options.initialItems) {
        if (items.size >= MAX_ITEMS) break;
        const item = normalizeItem(raw);
        if (item) items.set(item.key, item);
      }
    }
    if (Array.isArray(options.initialDataStorage)) {
      for (const raw of options.initialDataStorage) {
        if (items.size >= MAX_ITEMS) break;
        const item = normalizeItem({ ...raw, parent: 'datapad', isDataStorage: true });
        if (item) items.set(item.key, item);
      }
    }
    rebuildEquipmentSlots();
    syncInventoryBuilder();

    if (Array.isArray(options.initialExpertiseNodes)) {
      for (const node of options.initialExpertiseNodes) {
        if (node && typeof node === 'object' && node.key) {
          expertiseRoadmap.registerNode(node.key, node);
        }
      }
    }
    if (Array.isArray(options.initialMilestones)) {
      for (const m of options.initialMilestones) {
        if (m && typeof m === 'object' && m.key) {
          expertiseRoadmap.upsertMilestone(m.key, m);
        }
      }
    }
    if (Array.isArray(options.initialCollections)) {
      for (const c of options.initialCollections) {
        if (c && typeof c === 'object' && c.key) {
          bioCollections.upsertCollection(c.key, c);
        }
      }
    }
    if (Array.isArray(options.initialCybernetics)) {
      for (const c of options.initialCybernetics) {
        if (c && typeof c === 'object' && c.slot && c.item) {
          cybernetics.buildInstall(c.slot, c.item);
        }
      }
    }
    if (typeof options.initialBio === 'string') {
      bioCollections.setBiography(options.initialBio);
      bioCollections.markBiographySaved();
    }
  }

  seedFromOptions();

  function getSnapshot() {
    const storeSnap = cloneCharacterSnapshot(characterStore.snapshot());
    const itemList = Array.from(items.values(), cloneItem);
    const equippedMap = {};
    for (const [slot, itemKey] of equipmentSlots) {
      equippedMap[slot] = itemKey;
    }
    const equippedItems = [];
    for (const [slot, itemKey] of equipmentSlots) {
      const item = items.get(itemKey);
      if (item) {
        equippedItems.push(Object.freeze({ slot, item: cloneItem(item) }));
      }
    }
    const dataStorageItems = itemList.filter(
      (item) => item.isDataStorage || DATA_STORAGE_CONTAINERS.has(item.parent),
    );
    const roadmapSummary = expertiseRoadmap.getRoadmapSummary();
    const bio = bioCollections.getBiography();
    const collectionsList = bioCollections.getCollectionsView();
    const buffSnap = buffDisplay.getDisplay();
    const idSnap = imageDesigner.getSnapshot();

    return Object.freeze({
      seq,
      sheet: storeSnap.sheet,
      factions: storeSnap.factions,
      money: storeSnap.money,
      edits: storeSnap.edits,
      lastDeleteReply: storeSnap.lastDeleteReply,
      characters: storeSnap.characters,
      serverFirstCollections: storeSnap.collections,
      collections: Object.freeze({
        version: storeSnap.collections?.version ?? null,
        items: collectionsList,
        serverFirsts: storeSnap.collections?.entries ?? Object.freeze([]),
      }),
      biography: bio,
      expertise: Object.freeze({
        spentPoints: roadmapSummary.spentPoints,
        remainingPoints: roadmapSummary.remainingPoints,
        resetCost: roadmapSummary.resetCost,
        requested: Object.freeze([...requestedExpertises]),
      }),
      roadmap: roadmapSummary,
      inventory: Object.freeze({
        hasBag,
        items: Object.freeze(itemList),
      }),
      equipment: Object.freeze({
        slots: Object.freeze(equippedMap),
        equipped: Object.freeze(equippedItems),
      }),
      dataStorage: Object.freeze({
        items: Object.freeze(dataStorageItems),
      }),
      cybernetics: Object.freeze({
        open: cyberneticsMeta.open,
        openType: cyberneticsMeta.openType,
        npcId: cyberneticsMeta.npcId,
        slots: SWG_CYBERNETIC_SLOTS,
        installed: cybernetics.getInstalled(),
        lastRequest: cyberneticsMeta.lastRequest ? Object.freeze({ ...cyberneticsMeta.lastRequest }) : null,
      }),
      imageDesigner: Object.freeze({
        ...idSnap,
        designerId: imageDesignerMeta.designerId,
        recipientId: imageDesignerMeta.recipientId,
        terminalId: imageDesignerMeta.terminalId,
      }),
      buffBuilder: Object.freeze({
        active: buffBuilderState.active,
        bufferId: buffBuilderState.bufferId,
        recipientId: buffBuilderState.recipientId,
        startingTime: buffBuilderState.startingTime,
        requiredCredits: buffBuilderState.requiredCredits,
        accepted: buffBuilderState.accepted,
        origin: buffBuilderState.origin,
        components: Object.freeze(buffBuilderState.components.map((c) => Object.freeze({ ...c }))),
        display: buffSnap,
      }),
    });
  }

  function emit() {
    seq += 1;
    const snap = getSnapshot();
    for (const fn of [...subscribers]) {
      fn(snap);
    }
    return snap;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('subscribe listener must be a function');
    }
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  }

  function applyMessage(msg) {
    if (!msg || typeof msg !== 'object') {
      return Object.freeze({ ok: false, applied: false, type: null });
    }

    if (characterStore.apply(msg)) {
      if (msg.type === 'CollectionServerFirstListResponse' && Array.isArray(msg.entries)) {
        for (const entry of msg.entries) {
          if (!entry || typeof entry !== 'object') continue;
          const colKey = entry.collectionName;
          if (!isPlainKey(colKey)) continue;
          const existing = bioCollections.getCollectionsView().find((c) => c.key === colKey);
          if (!existing) {
            bioCollections.upsertCollection(colKey, {
              book: 'server_first',
              title: colKey,
              completed: 0,
              total: 1,
            });
          }
          bioCollections.recordServerFirst(colKey, entry.claimantName, entry.claimTime ?? 0);
        }
      }
      emit();
      return Object.freeze({ ok: true, applied: true, type: msg.type });
    }

    switch (msg.type) {
      case 'BuffBuilderStartMessage': {
        buffBuilderState = {
          active: true,
          bufferId: msg.bufferId ?? null,
          recipientId: msg.recipientId ?? null,
          startingTime: 0,
          requiredCredits: 0,
          accepted: false,
          origin: null,
          components: [],
        };
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'BuffBuilderChangeMessage': {
        if (msg.bufferRequiredCredits !== undefined && (!Number.isInteger(msg.bufferRequiredCredits) || msg.bufferRequiredCredits < 0)) {
          return Object.freeze({ ok: false, applied: false, reason: 'invalidCredits', type: msg.type });
        }
        const components = Array.isArray(msg.components)
          ? msg.components
              .filter((c) => c && typeof c === 'object' && typeof c.name === 'string')
              .map((c) => ({
                name: c.name,
                count: Number.isInteger(c.count) ? c.count : 0,
                expertiseModifier: Number.isInteger(c.expertiseModifier) ? c.expertiseModifier : 0,
              }))
          : [];
        buffBuilderState = {
          active: !msg.accepted,
          bufferId: msg.bufferId ?? buffBuilderState.bufferId,
          recipientId: msg.recipientId ?? buffBuilderState.recipientId,
          startingTime: Number.isInteger(msg.startingTime) ? msg.startingTime : buffBuilderState.startingTime,
          requiredCredits: Number.isInteger(msg.bufferRequiredCredits)
            ? msg.bufferRequiredCredits
            : buffBuilderState.requiredCredits,
          accepted: Boolean(msg.accepted),
          origin: Number.isInteger(msg.origin) ? msg.origin : null,
          components,
        };
        for (const comp of components) {
          buffDisplay.upsert({
            id: `buffbuilder:${comp.name}`,
            name: comp.name,
            group: 'buffbuilder',
            kind: 'buff',
            stacks: Math.max(1, comp.count),
            priority: comp.expertiseModifier,
            visible: true,
          });
        }
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'CM_imageDesignerStart': {
        imageDesigner.startSession();
        imageDesigner.setHoloEmote(msg.currentHoloEmote || null);
        imageDesignerMeta = {
          designerId: msg.designerId ?? null,
          recipientId: msg.recipientId ?? null,
          terminalId: msg.terminalId ?? null,
        };
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'CM_imageDesignerChange': {
        if (!imageDesigner.getSnapshot().active) {
          imageDesigner.startSession();
        }
        imageDesignerMeta = {
          designerId: msg.designerId ?? imageDesignerMeta.designerId,
          recipientId: msg.recipientId ?? imageDesignerMeta.recipientId,
          terminalId: msg.terminalId ?? imageDesignerMeta.terminalId,
        };
        if (Array.isArray(msg.morphChanges)) {
          for (const change of msg.morphChanges) {
            if (!change || typeof change !== 'object') continue;
            const val = Number.isFinite(change.value) ? Math.max(0, Math.min(1, change.value)) : 0;
            imageDesigner.stageChange(change.name, val, { kind: 'morph' });
          }
        }
        if (Array.isArray(msg.indexChanges)) {
          for (const change of msg.indexChanges) {
            if (!change || typeof change !== 'object') continue;
            const val = Number.isFinite(change.value) ? Math.max(0, Math.min(255, Math.trunc(change.value))) : 0;
            imageDesigner.stageChange(change.name, val, { kind: 'palette' });
          }
        }
        if (typeof msg.holoEmote === 'string') {
          imageDesigner.setHoloEmote(msg.holoEmote || null);
        }
        const fee = Number.isFinite(msg.designerRequiredCredits) ? Math.max(0, Math.trunc(msg.designerRequiredCredits)) : 0;
        const offered = Number.isFinite(msg.recipientPaidCredits) ? Math.max(0, Math.trunc(msg.recipientPaidCredits)) : 0;
        imageDesigner.setFee(fee, offered);
        if (msg.accepted === true) {
          imageDesigner.commit(msg.origin === 1 ? 'recipient' : 'designer');
        }
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'CM_cyberneticsOpen': {
        cyberneticsMeta = {
          ...cyberneticsMeta,
          open: true,
          openType: Number.isInteger(msg.openType) ? msg.openType : null,
          npcId: msg.npcId ?? null,
        };
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'CM_cyberneticsChangeRequest': {
        const pieceId = msg.cyberneticPiece ?? null;
        cyberneticsMeta = {
          ...cyberneticsMeta,
          lastRequest: {
            changeType: Number.isInteger(msg.changeType) ? msg.changeType : null,
            cyberneticPiece: pieceId,
            target: msg.target ?? null,
          },
        };
        if (pieceId && items.has(pieceId)) {
          const item = items.get(pieceId);
          const targetSlot = item.compatibleSlots[0] ?? item.slot ?? SWG_CYBERNETIC_SLOTS[0];
          if (msg.changeType === 0 && item.isCybernetic) {
            cybernetics.buildInstall(targetSlot, {
              key: item.key,
              name: item.name,
              isCybernetic: true,
              compatibleSlots: item.compatibleSlots.length ? item.compatibleSlots : undefined,
              condition: item.condition ?? undefined,
              maxCondition: item.maxCondition ?? undefined,
            });
          } else if (msg.changeType === 1) {
            const installed = cybernetics.getInstalled().find((entry) => entry.key === pieceId);
            if (installed) cybernetics.buildUninstall(installed.slot);
          } else if (msg.changeType === 2) {
            const installed = cybernetics.getInstalled().find((entry) => entry.key === pieceId);
            if (installed) cybernetics.buildRepair(installed.slot);
          }
        }
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'ExpertiseRequestMessage': {
        if (msg.clearAllExpertisesFirst === true) {
          expertiseRoadmap.resetTree();
          requestedExpertises = [];
        }
        if (Array.isArray(msg.addExpertisesList)) {
          for (const nodeKey of msg.addExpertisesList) {
            if (!isPlainKey(nodeKey)) continue;
            if (!requestedExpertises.includes(nodeKey)) {
              if (requestedExpertises.length >= MAX_REQUESTED_EXPERTISES) {
                requestedExpertises.shift();
              }
              requestedExpertises.push(nodeKey);
            }
            const alloc = expertiseRoadmap.allocate(nodeKey);
            if (!alloc.ok && alloc.code === 'unknown_node' && autoRegisterExpertise) {
              expertiseRoadmap.registerNode(nodeKey, { treeId: 'wire', maxRank: 1, costPerRank: 1 });
              expertiseRoadmap.allocate(nodeKey);
            }
          }
        }
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'CollectionUpdate': {
        const entry = bioCollections.upsertCollection(msg.key, msg);
        if (!entry) return Object.freeze({ ok: false, applied: false, type: msg.type });
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'RoadmapMilestone': {
        const updated = expertiseRoadmap.upsertMilestone(msg.key, msg);
        if (!updated) return Object.freeze({ ok: false, applied: false, type: msg.type });
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'BiographyUpdate': {
        if (typeof msg.text === 'string') {
          bioCollections.setBiography(msg.text);
        }
        if (msg.status === 'saved') bioCollections.markBiographySaved();
        else if (msg.status === 'timeout') bioCollections.markBiographyTimeout();
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      case 'InventoryUpsertItem': {
        const item = normalizeItem(msg.item ?? msg);
        if (!item) return Object.freeze({ ok: false, applied: false, type: msg.type });
        if (!items.has(item.key) && items.size >= MAX_ITEMS) {
          return Object.freeze({ ok: false, applied: false, type: msg.type });
        }
        items.set(item.key, item);
        rebuildEquipmentSlots();
        syncInventoryBuilder();
        emit();
        return Object.freeze({ ok: true, applied: true, type: msg.type });
      }

      default:
        return Object.freeze({ ok: true, applied: false, type: msg.type ?? null });
    }
  }

  function applyPacket(bytes) {
    const buf = toUint8View(bytes);
    if (buf.byteLength < 6) throw new LoginError('protocol');
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const cmd = view.getUint32(2, true);

    if (cmd === OBJ_CONTROLLER_OPCODE) {
      if (buf.byteLength < 26 || view.getUint16(0, true) !== 5) {
        throw new LoginError('protocol');
      }
      const controllerId = view.getUint32(10, true);
      if (
        controllerId === BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderStart ||
        controllerId === BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderChange
      ) {
        const parsed = parseCraftingBuffMessage(buf);
        const result = applyMessage(parsed);
        return Object.freeze({ ...result, message: parsed });
      }
      const parsed = parseParityControllerPayload(controllerId, buf.subarray(26));
      if (!parsed) {
        return Object.freeze({ ok: true, applied: false, type: null, message: null });
      }
      const result = applyMessage(parsed);
      return Object.freeze({ ...result, message: parsed });
    }

    const parsed = parseParityMessage(buf);
    if (!parsed) {
      return Object.freeze({ ok: true, applied: false, type: null, message: null });
    }
    const result = applyMessage(parsed);
    return Object.freeze({ ...result, message: parsed });
  }

  function updateBio(text) {
    const sanitized = bioCollections.setBiography(typeof text === 'string' ? text : '');
    const snapshot = emit();
    return Object.freeze({
      ok: true,
      biography: snapshot.biography,
      text: sanitized,
    });
  }

  function equipItem(itemId, slot) {
    const res = inventoryBuilder.buildEquip(itemId, slot);
    if (!res.ok) return res;
    const item = items.get(itemId);
    if (!item) return fail('unknown_item', 'Item key is not present in the current inventory snapshot.');
    const chosenSlot = res.command.slot;

    // If another item currently occupies that slot, return it to bag.
    const previousKey = equipmentSlots.get(chosenSlot);
    if (previousKey && previousKey !== itemId) {
      const prev = items.get(previousKey);
      if (prev) {
        prev.parent = 'bag';
        prev.slot = null;
      }
    }

    item.parent = 'worn';
    item.slot = chosenSlot;
    rebuildEquipmentSlots();
    syncInventoryBuilder();
    emit();
    return res;
  }

  function unequipItem(itemId, targetContainerId = 'bag') {
    const res = inventoryBuilder.buildUnequip(itemId, targetContainerId);
    if (!res.ok) return res;
    const item = items.get(itemId);
    if (!item) return fail('unknown_item', 'Item key is not present in the current inventory snapshot.');

    item.parent = res.command.targetContainerKey;
    item.slot = null;
    rebuildEquipmentSlots();
    syncInventoryBuilder();
    emit();
    return res;
  }

  function moveItem(itemId, containerId, slot) {
    if (containerId === 'worn' || containerId === 'equipment') {
      return equipItem(itemId, slot);
    }

    if (DATA_STORAGE_CONTAINERS.has(containerId)) {
      if (!isPlainKey(itemId)) return fail('invalid_key', 'Item key must be an opaque local lifetime key.');
      const item = items.get(itemId);
      if (!item) return fail('unknown_item', 'Item key is not present in the current inventory snapshot.');
      if (item.locked) return fail('item_locked', 'Item is locked.');
      if (slot !== undefined && slot !== null && !isValidSlot(slot)) {
        return fail('invalid_slot', 'Target slot name is invalid.');
      }
      item.parent = containerId;
      item.slot = slot ?? null;
      item.isDataStorage = true;
      rebuildEquipmentSlots();
      syncInventoryBuilder();
      emit();
      return Object.freeze({
        ok: true,
        command: Object.freeze({
          type: 'move',
          itemKey: itemId,
          targetContainerKey: containerId,
          slot: item.slot,
        }),
      });
    }

    const res = inventoryBuilder.buildMove(itemId, containerId);
    if (!res.ok) return res;
    const item = items.get(itemId);
    if (!item) return fail('unknown_item', 'Item key is not present in the current inventory snapshot.');
    if (slot !== undefined && slot !== null && !isValidSlot(slot)) {
      return fail('invalid_slot', 'Target slot name is invalid.');
    }

    item.parent = res.command.targetContainerKey;
    item.slot = slot ?? null;
    rebuildEquipmentSlots();
    syncInventoryBuilder();
    emit();
    return res;
  }

  function dropItem(itemId, dropOpts = {}) {
    const confirmed = dropOpts && typeof dropOpts === 'object' && dropOpts.confirmed === false
      ? false
      : true;
    const res = inventoryBuilder.buildDrop(itemId, {
      quantity: dropOpts?.quantity,
      confirmed,
    });
    if (!res.ok) return res;
    const item = items.get(itemId);
    if (!item) return fail('unknown_item', 'Item key is not present in the current inventory snapshot.');

    if (res.command.quantity !== undefined && item.quantity !== null && res.command.quantity < item.quantity) {
      item.quantity -= res.command.quantity;
    } else {
      items.delete(itemId);
    }
    rebuildEquipmentSlots();
    syncInventoryBuilder();
    emit();
    return res;
  }

  function reset() {
    characterStore.reset();
    buffDisplay.clear();
    cybernetics = new CyberneticsModel();
    imageDesigner = new ImageDesignerModel({ clock });
    expertiseRoadmap = new ExpertiseRoadmapModel({ maxPoints: maxExpertisePoints });
    bioCollections = new BiographyCollectionsModel({ maxBioLength });
    items.clear();
    equipmentSlots.clear();
    buffBuilderState = emptyBuffBuilderState();
    cyberneticsMeta = emptyCyberneticsMeta();
    imageDesignerMeta = emptyImageDesignerMeta();
    requestedExpertises = [];
    hasBag = options.hasBag !== false;
    syncInventoryBuilder();
    return emit();
  }

  return Object.freeze({
    applyPacket,
    applyMessage,
    updateBio,
    moveItem,
    equipItem,
    unequipItem,
    dropItem,
    getSnapshot,
    subscribe,
    reset,
  });
}
