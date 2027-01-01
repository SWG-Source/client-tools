// Real Tier-2 Live Interaction & Trade runtime wired to lib/parity/* codecs and models.
// Zero hardcoded host paths, zero credentials, zero Math.random.
import { opcode, Reader, LoginError } from '../login.js';
import { parseParityMessage, parseParityControllerPayload } from './index.js';
import {
  TradeSession,
  encodeClientOpenContainerMessage,
} from './trade-messages.js';
import { encodeConsentResponseMessage } from './client-request-messages.js';
import {
  encodeObjectMenuSelectMessage,
  encodeSuiEventNotification,
} from './core-world-messages.js';
import {
  RADIAL_MENU_TYPES,
  RADIAL_MENU_TYPE_NAMES,
  RadialMenuTree,
  ExamineAttributeModel,
} from './radial-examine-models.js';
import {
  ContainerViewModel,
  ConsentPermissionModel,
} from './gameplay-workflows.js';
import { SuiPageRegistry } from './sui-page-model.js';
import { DroidCommandModel, LootLotteryModel } from './ui-mediators-tier6.js';

const OPCODE_OBJ_CONTROLLER = opcode('ObjControllerMessage');
const CM_OBJECT_MENU_REQUEST = 326;
const CM_OBJECT_MENU_RESPONSE = 327;
const OBJ_CONTROLLER_HEADER_BYTES = 26;
const MAX_CONSENT_HISTORY = 32;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/g;
const DANGEROUS_MARKUP_RE = /(?:https?:\/\/|javascript:|data:text\/|<\s*(?:script|iframe)\b)/gi;

export const RADIAL_ACTION_COUNT = Object.keys(RADIAL_MENU_TYPES).length;

function asOptions(opts) {
  return opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
}

function asBytes(input) {
  if (input instanceof Uint8Array) {
    if (input.buffer?.detached) throw new LoginError('protocol');
    return input;
  }
  throw new LoginError('protocol');
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
    return Object.freeze(value);
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    deepFreeze(value[keys[i]], seen);
  }
  return Object.freeze(value);
}

function sanitizePrompt(text, fallback = 'Consent requested') {
  if (typeof text !== 'string') return fallback;
  const cleaned = text
    .toWellFormed()
    .replace(CONTROL_CHAR_RE, ' ')
    .replace(DANGEROUS_MARKUP_RE, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1024);
  return cleaned || fallback;
}

function formatProseQuestion(question) {
  if (typeof question === 'string') return sanitizePrompt(question);
  if (!question || typeof question !== 'object') return 'Consent requested';
  const parts = [];
  if (question.actor?.str) parts.push(question.actor.str);
  if (question.stringId?.name) parts.push(question.stringId.name);
  else if (question.stringId?.table) parts.push(question.stringId.table);
  if (question.target?.str) parts.push(question.target.str);
  if (question.other?.str) parts.push(question.other.str);
  if (parts.length > 0) return sanitizePrompt(parts.join(' '));
  return 'Consent requested';
}

function normalizeActorId(value, fallback = '1') {
  if (typeof value === 'bigint' && value > 0n) return value.toString();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)) return value;
  return fallback;
}

function parseObjControllerEnvelope(bytes) {
  if (bytes.byteLength < OBJ_CONTROLLER_HEADER_BYTES) {
    throw new LoginError('protocol');
  }
  const r = new Reader(bytes);
  const members = r.u16();
  const cmd = r.u32();
  if (members !== 5 || cmd !== OPCODE_OBJ_CONTROLLER) {
    return null;
  }
  const flags = r.u32();
  const code = r.int();
  const target = r.id();
  const value = r.float();
  const rawParsed = parseParityControllerPayload(code, r);
  const payload = rawParsed && typeof rawParsed === 'object' && Object.hasOwn(rawParsed, 'payload')
    ? rawParsed.payload
    : rawParsed ?? null;
  return {
    type: 'ObjControllerMessage',
    flags,
    code,
    target,
    value,
    payload,
  };
}

function normalizeExamineRows(data) {
  if (!Array.isArray(data)) return [];
  const rows = [];
  for (let i = 0; i < data.length; i += 1) {
    if (!Object.hasOwn(data, i)) continue;
    const item = data[i];
    if (Array.isArray(item) && item.length === 2) {
      rows.push([String(item[0]), String(item[1])]);
    } else if (item && typeof item === 'object' && 'name' in item && 'value' in item) {
      rows.push([String(item.name), String(item.value)]);
    }
  }
  return rows;
}

export function createInteractionRuntime(opts = {}) {
  const options = asOptions(opts);
  const selfId = options.selfId === undefined ? null : options.selfId;
  const actorId = normalizeActorId(selfId, '1');
  const clockFn = typeof options.clock === 'function' ? options.clock : null;

  let logicalNow = Number.isFinite(options.initialNowMs) ? options.initialNowMs : 0;
  function readNow(explicitNow) {
    if (Number.isFinite(explicitNow)) {
      logicalNow = Math.max(logicalNow, explicitNow);
      return logicalNow;
    }
    if (clockFn) {
      const value = clockFn();
      if (Number.isFinite(value)) {
        logicalNow = Math.max(logicalNow, value);
        return logicalNow;
      }
    }
    return logicalNow;
  }

  let trade;
  let containers;
  let lootLottery;
  let consent;
  let examine;
  let sui;
  let droid;
  let permissionListNames;
  let activePermissionList;
  let consentHistory;
  let containerSeq;
  let radialState;
  let examineState;
  let lastSuiResponse;
  let lastEvent;
  let packetCount;
  let messageCount;

  const listeners = new Set();

  function initState() {
    logicalNow = Number.isFinite(options.initialNowMs) ? options.initialNowMs : 0;
    trade = new TradeSession({
      selfId,
      ...(asOptions(options.trade)),
    });
    containers = new ContainerViewModel(asOptions(options.containers));
    lootLottery = new LootLotteryModel({
      clock: () => readNow(),
      ...(asOptions(options.lootLottery)),
    });
    consent = new ConsentPermissionModel(asOptions(options.consent));
    examine = new ExamineAttributeModel(asOptions(options.examine));
    sui = new SuiPageRegistry(asOptions(options.sui));
    droid = new DroidCommandModel({
      clock: () => readNow(),
      ...(asOptions(options.droid)),
    });
    permissionListNames = new Set();
    activePermissionList = null;
    consentHistory = [];
    containerSeq = 0;
    radialState = {
      objectId: null,
      targetCategory: '',
      range: 0,
      owned: false,
      entries: [],
      rejectedReasons: [],
      selected: null,
      catalogCount: RADIAL_ACTION_COUNT,
    };
    examineState = {
      open: false,
      objectId: null,
      staticItemName: '',
    };
    lastSuiResponse = null;
    lastEvent = null;
    packetCount = 0;
    messageCount = 0;
  }

  initState();

  function buildPermissionsSnapshot() {
    const lists = [];
    for (const name of permissionListNames) {
      const data = consent.getPermissionList(name);
      if (!data) continue;
      lists.push({
        ...data,
        diff: consent.diffPermissionList(name),
      });
    }
    return {
      activeList: activePermissionList,
      lists,
    };
  }

  function getSnapshot() {
    const now = readNow();
    const examineData = examineState.objectId ? examine.get(examineState.objectId) : null;
    return deepFreeze({
      selfId,
      trade: trade.snapshot(),
      containers: containers.snapshot(),
      lootLottery: lootLottery.getResults({ now }),
      consent: {
        pending: consent.pendingConsents(now),
        history: consentHistory.map((item) => ({ ...item })),
      },
      permissions: buildPermissionsSnapshot(),
      droid: droid.getSnapshot({ now }),
      radial: {
        objectId: radialState.objectId,
        targetCategory: radialState.targetCategory,
        range: radialState.range,
        owned: radialState.owned,
        entries: radialState.entries.map((entry) => ({ ...entry })),
        rejectedReasons: [...radialState.rejectedReasons],
        selected: radialState.selected ? { ...radialState.selected } : null,
        catalogCount: RADIAL_ACTION_COUNT,
      },
      examine: {
        open: examineState.open,
        objectId: examineState.objectId,
        staticItemName: examineState.staticItemName,
        data: examineData,
      },
      sui: {
        pages: sui.snapshot(),
        lastResponse: lastSuiResponse ? { ...lastSuiResponse } : null,
      },
      lastEvent,
      packetCount,
      messageCount,
    });
  }

  function emit() {
    if (listeners.size === 0) return;
    const snap = getSnapshot();
    for (const fn of listeners) {
      fn(snap);
    }
  }

  function recordConsentHistory(entry) {
    consentHistory.push(entry);
    if (consentHistory.length > MAX_CONSENT_HISTORY) {
      consentHistory.shift();
    }
  }

  function applyRadialEntries(targetId, entries, meta = {}) {
    const targetCategory = typeof meta.targetCategory === 'string' ? meta.targetCategory : '';
    const range = Number.isFinite(meta.range) ? meta.range : 0;
    const owned = Boolean(meta.owned);
    const tree = RadialMenuTree.build(entries, {
      targetCategory,
      range,
      owned,
    });
    radialState = {
      objectId: targetId !== null && targetId !== undefined ? String(targetId) : null,
      targetCategory,
      range,
      owned,
      entries: tree.flatten(),
      rejectedReasons: tree.rejectedReasons,
      selected: radialState.selected,
      catalogCount: RADIAL_ACTION_COUNT,
    };
    return tree;
  }

  function applyMessage(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return { applied: false, domain: null, event: 'ignored', state: getSnapshot() };
    }
    messageCount += 1;

    switch (msg.type) {
      case 'BeginTradeMessage':
      case 'AddItemMessage':
      case 'AddItemFailedMessage':
      case 'RemoveItemMessage':
      case 'GiveMoneyMessage':
      case 'AcceptTransactionMessage':
      case 'UnAcceptTransactionMessage':
      case 'BeginVerificationMessage':
      case 'VerifyTradeMessage':
      case 'DenyTradeMessage':
      case 'TradeCompleteMessage':
      case 'AbortTradeMessage': {
        const res = trade.applyServerMessage(msg);
        lastEvent = `trade:${res.event}`;
        if (res.changed) emit();
        return {
          applied: true,
          domain: 'trade',
          event: res.event,
          changed: res.changed,
          state: res.state,
        };
      }

      case 'ClientOpenContainerMessage': {
        const res = containers.open({
          containerId: msg.containerId,
          slot: msg.slot ?? '',
          parentId: msg.parentId ?? null,
          capacity: msg.capacity ?? 0,
          sequence: Number.isInteger(msg.sequence) ? msg.sequence : ++containerSeq,
          lifetime: msg.lifetime ?? 1,
          now: readNow(msg.now),
        });
        lastEvent = res.ok ? 'container:open' : `container:${res.reason}`;
        if (res.ok) emit();
        return {
          applied: res.ok,
          domain: 'container',
          event: res.ok ? 'open' : res.reason,
          result: res,
          state: containers.snapshot(),
        };
      }

      case 'ContainerSetItem': {
        const res = containers.setItem(msg);
        lastEvent = res.ok ? 'container:setItem' : `container:${res.reason}`;
        if (res.ok) emit();
        return { applied: res.ok, domain: 'container', event: lastEvent, result: res, state: containers.snapshot() };
      }

      case 'ContainerRemoveItem': {
        const removed = containers.removeItem(msg.containerId, msg.itemId);
        lastEvent = removed ? 'container:removeItem' : 'container:itemMissing';
        if (removed) emit();
        return { applied: removed, domain: 'container', event: lastEvent, state: containers.snapshot() };
      }

      case 'ContainerClose': {
        const res = containers.close(msg.containerId, { recursive: Boolean(msg.recursive) });
        lastEvent = 'container:close';
        if (res.closed > 0) emit();
        return { applied: res.closed > 0, domain: 'container', event: 'close', result: res, state: containers.snapshot() };
      }

      case 'LootBoxOpen':
      case 'GroupLootLotteryOpen': {
        const expiresAtMs = lootLottery.openLottery(msg.items ?? [], { now: readNow(msg.now) });
        lastEvent = 'loot:open';
        emit();
        return { applied: true, domain: 'loot', event: 'open', expiresAtMs, state: lootLottery.getResults({ now: readNow() }) };
      }

      case 'GroupLootLotterySelect': {
        const res = lootLottery.toggleSelection(msg.playerKey, msg.itemKey, msg.selected !== false, { now: readNow(msg.now) });
        lastEvent = res.ok ? 'loot:select' : `loot:${res.code}`;
        if (res.ok) emit();
        return { applied: res.ok, domain: 'loot', event: lastEvent, result: res, state: lootLottery.getResults({ now: readNow() }) };
      }

      case 'GroupLootLotteryResolve': {
        const results = lootLottery.resolve(msg.rng);
        lastEvent = 'loot:resolve';
        emit();
        return { applied: true, domain: 'loot', event: 'resolve', state: results };
      }

      case 'ConsentRequestMessage': {
        const promptText = formatProseQuestion(msg.question);
        const rawIssuer = msg.question && typeof msg.question === 'object' ? msg.question.actor?.id : null;
        const issuerId = rawIssuer && rawIssuer !== '0' ? rawIssuer : (msg.issuerId ?? null);
        const res = consent.addConsent({
          id: msg.id,
          question: promptText,
          issuerId,
          ttlMs: Number.isFinite(msg.ttlMs) ? msg.ttlMs : 60000,
          now: readNow(msg.now),
        });
        lastEvent = res.ok ? 'consent:request' : `consent:${res.reason}`;
        if (res.ok) emit();
        return {
          applied: res.ok,
          domain: 'consent',
          event: res.ok ? 'request' : res.reason,
          result: res,
          state: consent.pendingConsents(readNow()),
        };
      }

      case 'ConsentResponseMessage': {
        const accepted = Boolean(msg.response);
        const res = consent.respondConsent(msg.id, accepted, readNow(msg.now));
        recordConsentHistory({ id: msg.id, accepted, networkId: msg.networkId ?? actorId, remote: true });
        lastEvent = 'consent:response';
        emit();
        return { applied: true, domain: 'consent', event: 'response', result: res, state: consent.pendingConsents(readNow()) };
      }

      case 'PermissionListCreateMessage': {
        const res = consent.loadPermissionList({
          listName: msg.listName,
          currentMembers: Array.isArray(msg.currentMembers) ? msg.currentMembers : [],
          nearbyPeople: Array.isArray(msg.nearbyPeople) ? msg.nearbyPeople : [],
        });
        if (res.ok) {
          permissionListNames.add(res.listName);
          activePermissionList = res.listName;
          lastEvent = 'permissions:load';
          emit();
        } else {
          lastEvent = `permissions:${res.reason}`;
        }
        return { applied: res.ok, domain: 'permissions', event: lastEvent, result: res, state: buildPermissionsSnapshot() };
      }

      case 'PermissionListAddMember': {
        const res = consent.addMember(msg.listName, msg.name);
        lastEvent = res.ok ? 'permissions:addMember' : `permissions:${res.reason}`;
        if (res.ok) emit();
        return { applied: res.ok, domain: 'permissions', event: lastEvent, result: res, state: buildPermissionsSnapshot() };
      }

      case 'PermissionListRemoveMember': {
        const res = consent.removeMember(msg.listName, msg.name);
        lastEvent = res.ok ? 'permissions:removeMember' : `permissions:${res.reason}`;
        if (res.ok) emit();
        return { applied: res.ok, domain: 'permissions', event: lastEvent, result: res, state: buildPermissionsSnapshot() };
      }

      case 'OpenExamineWindow': {
        examineState = {
          open: true,
          objectId: String(msg.objectId),
          staticItemName: examineState.objectId === String(msg.objectId) ? examineState.staticItemName : '',
        };
        lastEvent = 'examine:open';
        emit();
        return { applied: true, domain: 'examine', event: 'open', state: getSnapshot().examine };
      }

      case 'AttributeListMessage': {
        const rows = normalizeExamineRows(msg.data);
        const res = examine.update({
          objectId: msg.networkId,
          lifetime: msg.lifetime ?? 1,
          revision: Number.isInteger(msg.revision) && msg.revision >= 0 ? msg.revision : 0,
          rows,
        });
        if (res.ok) {
          examineState = {
            open: true,
            objectId: res.id,
            staticItemName: typeof msg.staticItemName === 'string' ? msg.staticItemName : '',
          };
          lastEvent = 'examine:attributes';
          emit();
        } else {
          lastEvent = `examine:${res.reason}`;
        }
        return { applied: res.ok, domain: 'examine', event: lastEvent, result: res, state: getSnapshot().examine };
      }

      case 'ObjControllerMessage': {
        if (msg.code === CM_OBJECT_MENU_REQUEST || msg.code === CM_OBJECT_MENU_RESPONSE) {
          const payload = msg.payload ?? {};
          const tree = applyRadialEntries(payload.targetId ?? msg.target, payload.entries ?? [], {
            targetCategory: payload.targetCategory ?? '',
            range: payload.range ?? 0,
            owned: payload.owned ?? false,
          });
          lastEvent = 'radial:update';
          emit();
          return { applied: true, domain: 'radial', event: 'update', size: tree.size, state: getSnapshot().radial };
        }
        return { applied: false, domain: 'controller', event: 'ignored', state: getSnapshot() };
      }

      case 'ObjectMenuRequest':
      case 'ObjectMenuResponse':
      case 'ObjectMenuRequestData': {
        const tree = applyRadialEntries(msg.targetId ?? msg.objectId, msg.entries ?? [], {
          targetCategory: msg.targetCategory ?? '',
          range: msg.range ?? 0,
          owned: msg.owned ?? false,
        });
        lastEvent = 'radial:update';
        emit();
        return { applied: true, domain: 'radial', event: 'update', size: tree.size, state: getSnapshot().radial };
      }

      case 'ObjectMenuSelectMessage::MESSAGE_TYPE': {
        radialState.selected = {
          objectId: radialState.objectId,
          playerId: msg.playerId,
          menuId: msg.selectedItemId,
          typeName: Object.hasOwn(RADIAL_MENU_TYPE_NAMES, msg.selectedItemId)
            ? RADIAL_MENU_TYPE_NAMES[msg.selectedItemId]
            : null,
        };
        lastEvent = 'radial:select';
        emit();
        return { applied: true, domain: 'radial', event: 'select', state: getSnapshot().radial };
      }

      case 'SuiCreatePageMessage':
      case 'SuiUpdatePageMessage':
      case 'SuiForceClosePage': {
        const res = sui.apply(msg, { nowMs: readNow(msg.nowMs) });
        lastEvent = res.applied ? `sui:${msg.type}` : 'sui:ignored';
        if (res.applied) emit();
        return { applied: res.applied, domain: 'sui', event: lastEvent, result: res, state: sui.snapshot() };
      }

      case 'SuiEventNotification': {
        lastSuiResponse = {
          pageId: msg.pageId,
          subscribedEventIndex: msg.subscribedEventIndex,
          subscribedProperties: Array.isArray(msg.subscribedProperties) ? [...msg.subscribedProperties] : [],
        };
        lastEvent = 'sui:event';
        emit();
        return { applied: true, domain: 'sui', event: 'event', state: getSnapshot().sui };
      }

      case 'DroidCommandState': {
        if (msg.stored !== undefined) droid.setStored(msg.stored);
        if (msg.activeTargetKey !== undefined) droid.setTarget(msg.activeTargetKey);
        lastEvent = 'droid:state';
        emit();
        return { applied: true, domain: 'droid', event: 'state', state: droid.getSnapshot({ now: readNow(msg.now) }) };
      }

      case 'DroidCommandSet': {
        const ok = droid.setCommand(msg.slotKey, {
          name: msg.name,
          cooldownMs: msg.cooldownMs,
          requiresTarget: msg.requiresTarget,
        });
        lastEvent = ok ? 'droid:setCommand' : 'droid:invalidCommand';
        if (ok) emit();
        return { applied: ok, domain: 'droid', event: lastEvent, state: droid.getSnapshot({ now: readNow(msg.now) }) };
      }

      case 'DroidCommandTrigger': {
        const res = droid.triggerCommand(msg.slotKey, { now: readNow(msg.now) });
        lastEvent = res.ok ? 'droid:trigger' : `droid:${res.code}`;
        if (res.ok) emit();
        return { applied: res.ok, domain: 'droid', event: lastEvent, result: res, state: droid.getSnapshot({ now: readNow() }) };
      }

      default:
        return { applied: false, domain: null, event: 'ignored', state: getSnapshot() };
    }
  }

  function applyPacket(bytes) {
    const buf = asBytes(bytes);
    if (buf.byteLength < 6) throw new LoginError('protocol');
    packetCount += 1;

    const r = new Reader(buf);
    r.u16();
    const cmd = r.u32();
    if (cmd === OPCODE_OBJ_CONTROLLER) {
      const env = parseObjControllerEnvelope(buf);
      if (env) return applyMessage(env);
    }

    const parsed = parseParityMessage(buf);
    if (!parsed) {
      return { applied: false, domain: null, event: 'ignored', state: getSnapshot() };
    }
    return applyMessage(parsed);
  }

  function tradeAddItem(id) {
    const packet = trade.addSelfItem(id);
    lastEvent = 'trade:selfAddItem';
    const state = trade.snapshot();
    if (packet) emit();
    return { packet, state };
  }

  function tradeRemoveItem(id) {
    const packet = trade.removeSelfItem(id);
    lastEvent = 'trade:selfRemoveItem';
    const state = trade.snapshot();
    if (packet) emit();
    return { packet, state };
  }

  function tradeSetMoney(amount) {
    const packet = trade.setSelfMoney(amount);
    lastEvent = 'trade:selfMoney';
    const state = trade.snapshot();
    emit();
    return { packet, state };
  }

  function tradeAccept() {
    const packet = trade.accept();
    lastEvent = 'trade:selfAccept';
    const state = trade.snapshot();
    emit();
    return { packet, state };
  }

  function tradeVerify() {
    const packet = trade.verify();
    lastEvent = 'trade:selfVerify';
    const state = trade.snapshot();
    emit();
    return { packet, state };
  }

  function tradeDeny() {
    const packet = trade.deny();
    lastEvent = 'trade:selfDeny';
    const state = trade.snapshot();
    emit();
    return { packet, state };
  }

  function tradeAbort() {
    const packet = trade.abort();
    lastEvent = 'trade:selfAbort';
    const state = trade.snapshot();
    emit();
    return { packet, state };
  }

  function openContainer(id, slot = '') {
    const packet = encodeClientOpenContainerMessage(id, slot);
    const res = containers.open({
      containerId: id,
      slot,
      sequence: ++containerSeq,
      now: readNow(),
    });
    lastEvent = res.ok ? 'container:openRequest' : `container:${res.reason}`;
    emit();
    return {
      packet,
      ok: res.ok,
      reason: res.reason ?? '',
      containerId: res.id ?? String(id),
      slot,
      state: containers.snapshot(),
    };
  }

  function answerConsent(id, accept) {
    const accepted = Boolean(accept);
    const res = consent.respondConsent(id, accepted, readNow());
    if (!res.ok) {
      lastEvent = `consent:${res.reason}`;
      return {
        packet: null,
        ok: false,
        reason: res.reason,
        id,
        accepted,
        state: consent.pendingConsents(readNow()),
      };
    }
    const packet = encodeConsentResponseMessage({
      networkId: actorId,
      id,
      response: accepted,
    });
    recordConsentHistory({ id, accepted, networkId: actorId, remote: false });
    lastEvent = accepted ? 'consent:accepted' : 'consent:denied';
    emit();
    return {
      packet,
      ok: true,
      id,
      accepted,
      state: consent.pendingConsents(readNow()),
    };
  }

  function chooseRadial(objectId, menuId) {
    if (objectId === null || objectId === undefined || objectId === '') {
      throw new LoginError('invalid');
    }
    if (!Number.isInteger(menuId) || menuId < 0 || menuId > 0xffff) {
      throw new LoginError('invalid');
    }
    const objId = String(objectId);
    const matchedNode = radialState.entries.find((entry) => entry.id === menuId) ?? null;
    const typeId = matchedNode ? matchedNode.type : menuId;
    const typeName = Object.hasOwn(RADIAL_MENU_TYPE_NAMES, typeId)
      ? RADIAL_MENU_TYPE_NAMES[typeId]
      : null;
    const packet = encodeObjectMenuSelectMessage({
      playerId: actorId,
      selectedItemId: menuId,
    });
    radialState.selected = {
      objectId: objId,
      playerId: actorId,
      menuId,
      type: typeId,
      typeName,
      action: matchedNode?.action ?? null,
    };
    if (matchedNode?.action === 'examine' || menuId === RADIAL_MENU_TYPES.EXAMINE) {
      examineState = {
        open: true,
        objectId: objId,
        staticItemName: examineState.objectId === objId ? examineState.staticItemName : '',
      };
    }
    lastEvent = 'radial:choose';
    emit();
    return {
      packet,
      ok: true,
      objectId: objId,
      menuId,
      node: matchedNode ? { ...matchedNode } : null,
      typeName,
      state: getSnapshot().radial,
    };
  }

  function respondSui(pageId, payload = {}) {
    if (!Number.isInteger(pageId)) throw new LoginError('invalid');
    const data = asOptions(payload);
    const page = sui.getPage(pageId);
    const eventIndex = Number.isInteger(data.subscribedEventIndex)
      ? data.subscribedEventIndex
      : Number.isInteger(data.eventIndex)
        ? data.eventIndex
        : 0;
    let subscribedProperties;
    if (page && page.subscriptionCount > 0 && eventIndex >= 0 && eventIndex < page.subscriptionCount) {
      if (Array.isArray(data.subscribedProperties)) {
        subscribedProperties = data.subscribedProperties.map(String);
      } else if (Array.isArray(data.values)) {
        subscribedProperties = data.values.map(String);
      } else {
        subscribedProperties = page.buildEventResponse(eventIndex, data.propertyResolver).subscribedProperties;
      }
    } else {
      subscribedProperties = Array.isArray(data.subscribedProperties)
        ? data.subscribedProperties.map(String)
        : Array.isArray(data.values)
          ? data.values.map(String)
          : [];
    }
    const packet = encodeSuiEventNotification({
      pageId,
      subscribedEventIndex: eventIndex,
      subscribedProperties,
      baselineCommandCount: data.baselineCommandCount,
    });
    if (data.close === true && page) {
      sui.apply({ type: 'SuiForceClosePage', clientPageId: pageId }, { nowMs: readNow() });
    }
    lastSuiResponse = {
      pageId,
      subscribedEventIndex: eventIndex,
      subscribedProperties: [...subscribedProperties],
    };
    lastEvent = 'sui:respond';
    emit();
    return {
      packet,
      pageId,
      subscribedEventIndex: eventIndex,
      subscribedProperties: [...subscribedProperties],
      state: sui.snapshot(),
    };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') throw new TypeError('subscribe callback must be a function');
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }

  function reset() {
    initState();
    emit();
    return getSnapshot();
  }

  return {
    applyPacket,
    applyMessage,
    tradeAddItem,
    tradeRemoveItem,
    tradeSetMoney,
    tradeAccept,
    tradeVerify,
    tradeDeny,
    tradeAbort,
    openContainer,
    answerConsent,
    chooseRadial,
    respondSui,
    getSnapshot,
    subscribe,
    reset,
  };
}
