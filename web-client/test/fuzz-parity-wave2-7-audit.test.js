import test from 'node:test';
import assert from 'node:assert/strict';

import { opcode, LoginError } from '../lib/login.js';
import {
  CHAT_SOCIAL_MESSAGE_NAMES,
  parseChatSocialMessage,
} from '../lib/parity/chat-social-messages.js';
import {
  CORE_WORLD_MESSAGE_NAMES,
  parseCoreWorldMessage,
} from '../lib/parity/core-world-messages.js';
import {
  ENVIRONMENT_MESSAGE_NAMES,
  parseEnvironmentMessage,
} from '../lib/parity/environment-messages.js';
import {
  GROUP_QUEST_MESSAGE_NAMES,
  parseGroupQuestMessage,
} from '../lib/parity/group-quest-messages.js';
import {
  WIRE_LOGIN_SESSION_MESSAGE_NAMES,
  parseLoginSessionMessage,
} from '../lib/parity/login-session-messages.js';
import {
  ChatRoomStateModel,
} from '../lib/parity/chat-room-messages.js';
import {
  ChatVoiceStateModel,
} from '../lib/parity/chat-voice-messages.js';
import {
  TutorialHolocronModel,
} from '../lib/parity/tutorial-holocron-messages.js';
import {
  ObjectDeltaAccumulator,
  MAP_DELTA_CMDS,
  SET_DELTA_CMDS,
  mergeAutoDeltaMap,
  mergeAutoDeltaSet,
} from '../lib/parity/object-baselines.js';
import { parseShipDeltasMessage } from '../lib/parity/object-baselines-ship.js';
import { ParityEntityStore } from '../lib/parity/world-entity-store.js';
import {
  CommandQueueModel,
  CombatSpamLog,
  ConsentPermissionModel,
} from '../lib/parity/gameplay-workflows.js';
import { validateIffStructure } from '../lib/parity/iff-format-helpers.js';

function offsetUint8(bytes, pad = 3) {
  const backing = new Uint8Array(pad + bytes.length + 5);
  backing.fill(0xee);
  backing.set(bytes, pad);
  return backing.subarray(pad, pad + bytes.length);
}

function makeHeader(name, members = 2) {
  const b = new Uint8Array(6);
  const dv = new DataView(b.buffer);
  dv.setUint16(0, members, true);
  dv.setUint32(2, opcode(name), true);
  return b;
}

function isProtocolError(err) {
  return err instanceof LoginError || err?.name === 'LoginError';
}

test('F5-430: Wave 2-7 wire dispatchers accept plain and non-zero byteOffset Uint8Array views without TypeError', () => {
  const suites = [
    ['chat-social', CHAT_SOCIAL_MESSAGE_NAMES, parseChatSocialMessage],
    ['core-world', CORE_WORLD_MESSAGE_NAMES, parseCoreWorldMessage],
    ['environment', ENVIRONMENT_MESSAGE_NAMES, parseEnvironmentMessage],
    ['group-quest', GROUP_QUEST_MESSAGE_NAMES, parseGroupQuestMessage],
    ['login-session', WIRE_LOGIN_SESSION_MESSAGE_NAMES, parseLoginSessionMessage],
  ];
  for (const [label, names, parse] of suites) {
    for (const name of names) {
      const hdr = makeHeader(name, 2);
      for (const view of [hdr, offsetUint8(hdr, 3), offsetUint8(hdr, 7)]) {
        try {
          parse(view);
        } catch (err) {
          assert.equal(
            isProtocolError(err),
            true,
            `${label} ${name} threw ${err?.constructor?.name}: ${err?.message}`,
          );
        }
      }
      // Length bomb body
      const bomb = new Uint8Array(hdr.length + 12);
      bomb.set(hdr, 0);
      bomb.fill(0xff, hdr.length);
      for (const view of [bomb, offsetUint8(bomb, 5)]) {
        try {
          parse(view);
        } catch (err) {
          assert.equal(
            isProtocolError(err),
            true,
            `${label} ${name} (bomb) threw ${err?.constructor?.name}: ${err?.message}`,
          );
        }
      }
    }
  }
});

test('F5-430: ObjectDeltaAccumulator prevents __proto__ hijacking and bounds objects and gaps', () => {
  const acc = new ObjectDeltaAccumulator({ maxObjects: 32, maxGaps: 16 });
  const evilFields = JSON.parse('{"__proto__":{"polluted":true},"ok":1}');
  acc.apply({
    target: '1',
    wireTag: 'CREO',
    tagName: 'CreatureObject',
    packageId: 1,
    supported: true,
    fields: evilFields,
  });
  const got = acc.getObject('1');
  assert.equal(got.fields.polluted, undefined);
  assert.equal(Object.getPrototypeOf(got.fields), Object.prototype);
  assert.equal(got.fields.ok, 1);

  const evilNested = JSON.parse('{"__proto__":{"polluted":true},"a":2}');
  acc.apply({
    target: '2',
    wireTag: 'CREO',
    tagName: 'CreatureObject',
    packageId: 1,
    supported: true,
    fields: { nested: evilNested },
  });
  const gotNested = acc.getObject('2').fields.nested;
  assert.equal(gotNested.polluted, undefined);
  assert.equal(Object.getPrototypeOf(gotNested), Object.prototype);
  assert.equal(gotNested.a, 2);

  // Bounded #objects
  for (let i = 0; i < 100; i += 1) {
    acc.apply({
      target: String(1000 + i),
      wireTag: 'CREO',
      tagName: 'CreatureObject',
      packageId: 1,
      supported: true,
      fields: { x: i },
    });
  }
  assert.equal(acc.listObjectIds().length, 32);

  // Bounded record.gaps
  const target = String(1099);
  acc.apply({
    target,
    wireTag: 'CREO',
    tagName: 'CreatureObject',
    packageId: 1,
    supported: true,
    fields: { v: { kind: 'vector', delta: false, revision: 0, values: [] } },
  });
  for (let i = 1; i <= 100; i += 1) {
    acc.apply({
      target,
      wireTag: 'CREO',
      tagName: 'CreatureObject',
      packageId: 1,
      supported: true,
      fields: { v: { kind: 'vector', delta: true, revision: i * 10, count: 1, changes: [] } },
    });
  }
  assert.equal(acc.getObject(target).gaps.length, 16);
});

test('F5-430: mergeAutoDeltaMap and mergeAutoDeltaSet enforce maxCount across repeated deltas', () => {
  let mapState = mergeAutoDeltaMap(undefined, { kind: 'map', delta: false, revision: 0, entries: [] }, { maxCount: 25 });
  for (let i = 1; i <= 100; i += 1) {
    mapState = mergeAutoDeltaMap(
      mapState,
      { kind: 'map', delta: true, revision: i, count: 1, changes: [{ cmd: MAP_DELTA_CMDS.ADD, key: `k${i}`, value: i, at: 0 }] },
      { maxCount: 25 },
    );
  }
  assert.equal(mapState.map.size, 25);

  let setState = mergeAutoDeltaSet(undefined, { kind: 'set', delta: false, revision: 0, values: [] }, { maxCount: 25 });
  for (let i = 1; i <= 100; i += 1) {
    setState = mergeAutoDeltaSet(
      setState,
      { kind: 'set', delta: true, revision: i, count: 1, changes: [{ cmd: SET_DELTA_CMDS.INSERT, value: `v${i}`, at: 0 }] },
      { maxCount: 25 },
    );
  }
  assert.equal(setState.set.size, 25);
});

test('F5-430: parseShipDeltasMessage rejects huge updateCount without sparse allocation', () => {
  const pkt = Buffer.alloc(25);
  pkt.writeUInt16LE(5, 0);
  pkt.writeUInt32LE(opcode('DeltasMessage'), 2);
  pkt.writeBigInt64LE(123n, 6);
  pkt.write('PIHS', 14, 'latin1');
  pkt.writeUInt8(1, 18);
  pkt.writeUInt32LE(2, 19);
  pkt.writeUInt16LE(65535, 23);
  assert.throws(() => parseShipDeltasMessage(pkt), isProtocolError);
});

test('F5-430: ParityEntityStore preserves entity on rejected cycle spawn and resists __proto__ cloning', () => {
  const store = new ParityEntityStore();
  assert.equal(store.spawn({ id: '200' }).ok, true);
  const bad = store.spawn({ id: '200', parent: '200' });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'cycle');
  assert.notEqual(store.snapshotEntity('200'), null);

  const evilObj = JSON.parse('{"__proto__":{"polluted":true},"ok":1}');
  assert.equal(store.setSubsystem('200', 'details', evilObj).ok, true);
  const det = store.getSubsystem('200', 'details');
  assert.equal(det.polluted, undefined);
  assert.equal(Object.getPrototypeOf(det), Object.prototype);
  assert.equal(det.ok, 1);

  const evilMap = new Map([['__proto__', { mPolluted: true }], ['k', 2]]);
  assert.equal(store.setSubsystem('200', 'details', evilMap).ok, true);
  const det2 = store.getSubsystem('200', 'details');
  assert.equal(det2.mPolluted, undefined);
  assert.equal(Object.getPrototypeOf(det2), Object.prototype);
  assert.equal(det2.k, 2);
});

test('F5-430: ChatRoomStateModel cleans up reassigned room IDs and bounds rooms/sendResults', () => {
  const model = new ChatRoomStateModel({ maxRooms: 20, maxSendResults: 20 });
  const mkRoom = (id, path) => ({
    type: 'ChatOnCreateRoom',
    resultCode: 0,
    roomData: {
      id,
      roomType: 0,
      moderated: false,
      path,
      owner: { gameCode: 'SWG', cluster: 'c', name: 'o' },
      creator: { gameCode: 'SWG', cluster: 'c', name: 'o' },
      title: 't',
      moderators: [],
      invitees: [],
    },
  });
  model.apply(mkRoom(7, 'SWG.c.old'));
  model.apply(mkRoom(7, 'SWG.c.new'));
  assert.equal(model.getRoom('SWG.c.old'), null);
  model.apply({ type: 'ChatOnDestroyRoom', resultCode: 0, roomId: 7 });
  assert.equal(model.snapshot().roomCount, 0);

  for (let i = 0; i < 100; i += 1) {
    model.apply(mkRoom(100 + i, `SWG.c.r${i}`));
    model.apply({ type: 'ChatOnSendRoomMessage', sequence: i, result: 0 });
  }
  assert.equal(model.snapshot().roomCount, 20);
  assert.equal(model.snapshot().sendResultCount, 20);
});

test('F5-430: ChatVoiceStateModel bounds voice event logs and guards non-string getVoiceChannel', () => {
  const model = new ChatVoiceStateModel({ maxVoiceEvents: 16 });
  for (let i = 0; i < 100; i += 1) {
    model.apply({ type: 'VCBroadcastMessage', text: `b${i}` });
    model.apply({ type: 'VoiceChatInvite', requester: 'a', channelName: 'c', inviteeId: '1', inviteeName: 'b', channelUri: 'u' });
    model.apply({ type: 'VoiceChatKick', requester: 'a', channelName: 'c', kickeeId: '1', kickeeName: 'b' });
  }
  const snap = model.snapshot();
  assert.equal(snap.voice.broadcasts.length, 16);
  assert.equal(snap.voice.invites.length, 16);
  assert.equal(snap.voice.kicks.length, 16);
  assert.equal(model.getVoiceChannel(null), null);
  assert.equal(model.getVoiceChannel(42), null);
});

test('F5-430: TutorialHolocronModel bounds permanent highlights and HUD/AI maps', () => {
  const model = new TutorialHolocronModel({
    maxHighlights: 10,
    maxHudElements: 10,
    maxAiNodes: 10,
    maxAiPaths: 10,
  });
  for (let i = 0; i < 50; i += 1) {
    model.apply({ type: 'NewbieTutorialHighlightUIElement', widgetPath: `w${i}`, time: 0 });
    model.apply({ type: 'NewbieTutorialEnableHudElement', name: `h${i}`, enable: true, blinkTime: 1 });
    model.apply({
      type: 'AINodeInfo::MESSAGE_TYPE',
      nodeId: i,
      location: { x: i, y: 0, z: 0 },
      parent: -1,
      children: [],
      siblings: [],
      nodeType: 0,
      level: 0,
    });
    model.apply({ type: 'AIPathInfo::MESSAGE_TYPE', objectId: String(i), nodes: [] });
  }
  model.tick(9999);
  const snap = model.snapshot();
  assert.equal(snap.highlights.length, 10);
  assert.equal(Object.keys(snap.hudElements).length, 10);
  assert.equal(Object.keys(snap.aiNodes).length, 10);
  assert.equal(Object.keys(snap.aiPaths).length, 10);
});

test('F5-430: gameplay-workflows models bound cooldowns, same-timestamp DPS records, and permission lists', () => {
  const cq = new CommandQueueModel({ maxCooldowns: 16 });
  for (let i = 0; i < 100; i += 1) {
    const enq = cq.enqueue({ commandName: 'attack', now: 0 });
    cq.applyCommandTimer({
      sequenceId: enq.sequenceId,
      cooldownGroup: i,
      times: { cooldown: { current: 1000, max: 1000 } },
      now: 0,
    });
    cq.remove({ sequenceId: enq.sequenceId, now: 0 });
  }
  assert.ok(cq.snapshot(0).cooldowns.length <= 16);

  const log = new CombatSpamLog({ playerId: '42' });
  for (let i = 0; i < 4200; i += 1) {
    log.recordCombatSpam({ attacker: '42', defender: '99', finalDamage: 10, success: true }, 100);
  }
  const dps = log.getDps(100);
  assert.equal(dps.dpsDone, 4096);
  assert.equal(dps.totalDamageDone, 42000);

  const cp = new ConsentPermissionModel({ maxLists: 8 });
  for (let i = 0; i < 50; i += 1) {
    cp.loadPermissionList({ listName: `L${i}`, currentMembers: ['alice'] });
  }
  let live = 0;
  for (let i = 0; i < 50; i += 1) {
    if (cp.getPermissionList(`L${i}`)) live += 1;
  }
  assert.equal(live, 8);
});

test('F5-430: validateIffStructure rejects excessive nesting depth cleanly', () => {
  let nested = Buffer.from([0x54, 0x45, 0x53, 0x54, 0, 0, 0, 0]);
  for (let i = 0; i < 60; i += 1) {
    const h = Buffer.alloc(12);
    h.write('FORM', 0, 'latin1');
    h.writeUInt32BE(4 + nested.length, 4);
    h.write('ABCD', 8, 'latin1');
    nested = Buffer.concat([h, nested]);
  }
  const result = validateIffStructure(offsetUint8(nested, 5));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('max_depth_exceeded')));
});
