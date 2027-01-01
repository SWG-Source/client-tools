import test from 'node:test';
import assert from 'node:assert/strict';

import { LoginError, opcode } from '../lib/login.js';
import * as loginSession from '../lib/parity/login-session-messages.js';
import * as coreWorld from '../lib/parity/core-world-messages.js';
import * as groupQuest from '../lib/parity/group-quest-messages.js';
import * as chatSocial from '../lib/parity/chat-social-messages.js';
import * as chatRoom from '../lib/parity/chat-room-messages.js';
import * as chatVoice from '../lib/parity/chat-voice-messages.js';
import * as tutorial from '../lib/parity/tutorial-holocron-messages.js';
import * as workflows from '../lib/parity/gameplay-workflows.js';

function isLoginError(err) {
  return err instanceof LoginError || err?.name === 'LoginError';
}

const ZERO_ARG_ENCODERS = new Set([
  'encodeCmdSceneReady',
  'encodeLogoutMessage',
  'encodeChatRequestRoomList',
  'encodeCloseHolocronMessage',
  'encodeDestroyClientPathMessage',
]);

test('F5-490: all encode* functions fail closed with LoginError (never raw TypeError) on null/non-object inputs', () => {
  const modules = [
    ['login-session', loginSession, new Set(['encodeSetSessionKey']), new Set(['encodeLoginIncorrectClientId'])],
    ['core-world', coreWorld, new Set(['encodeSuiForceClosePage', 'encodeSceneEndBaselines']), new Set(['encodeAttributeListMessage'])],
    ['group-quest', groupQuest, new Set(), new Set(['encodeRequestCategoriesMessage', 'encodeGetTicketsMessage', 'encodeNewTicketActivityMessage', 'encodeSearchKnowledgeBaseMessage'])],
    ['chat-social', chatSocial, new Set(), new Set()],
    ['chat-room', chatRoom, new Set(), new Set()],
    ['chat-voice', chatVoice, new Set(), new Set()],
    ['tutorial-holocron', tutorial, new Set(), new Set()],
  ];

  const badValues = [
    ['null', null],
    ['undefined', undefined],
    ['number', 42],
    ['string', 'bad'],
    ['boolean', true],
    ['array', []],
    ['symbol', Symbol('x')],
  ];

  for (const [label, mod, scalarAllowed, undefAllowed] of modules) {
    for (const [fnName, fn] of Object.entries(mod)) {
      if (!fnName.startsWith('encode') || typeof fn !== 'function' || ZERO_ARG_ENCODERS.has(fnName)) continue;
      for (const [valLabel, val] of badValues) {
        if (valLabel === 'undefined' && undefAllowed.has(fnName)) continue;
        if (scalarAllowed.has(fnName) && (valLabel === 'string' || valLabel === 'number')) continue;
        assert.throws(
          () => fn(val),
          (err) => isLoginError(err),
          `${label}.${fnName}(${valLabel}) should throw LoginError`,
        );
      }
    }
  }
});

test('F5-490: login-session SessionLifecycleModel resists null ctor, bad stationId/username, and Symbol serverId', () => {
  const model = new loginSession.SessionLifecycleModel(null);
  assert.equal(model.maxHistory, 64);

  assert.throws(
    () => model.apply({ type: 'LoginClientToken', token: new Uint8Array([1, 2]), stationId: NaN, username: 'u' }),
    (err) => isLoginError(err) && err.code === 'invalid',
  );
  assert.throws(
    () => model.apply({ type: 'LoginClientToken', token: new Uint8Array([1, 2]), stationId: 1, username: 123 }),
    (err) => isLoginError(err) && err.code === 'invalid',
  );

  const res = model.apply({
    type: 'LoginIncorrectClientId',
    serverId: Symbol('bad'),
    serverApplicationVersion: Symbol('ver'),
  });
  assert.equal(res.applied, true);
  assert.equal(model.getSnapshot().lastError.serverId, '');
  assert.equal(model.getSnapshot().lastError.serverApplicationVersion, '');
});

test('F5-490: core-world parseSuiEventNotification rejects truncated huge count before allocation', () => {
  const pkt = Buffer.alloc(6 + 4 + 4 + 4 + 4);
  pkt.writeUInt16LE(4, 0);
  pkt.writeUInt32LE(opcode('SuiEventNotification'), 2);
  pkt.writeInt32LE(1, 6);
  pkt.writeInt32LE(0, 10);
  pkt.writeUInt32LE(1024, 14); // claims 1024 wide strings with 0 bytes left
  pkt.writeUInt32LE(0, 18);
  assert.throws(() => coreWorld.parseSuiEventNotification(pkt), (err) => isLoginError(err) && err.code === 'protocol');
});

test('F5-490: group-quest SupportTicketModel prunes orphan comments, bounds caches, guards cycles and null options', () => {
  const model = new groupQuest.SupportTicketModel({ maxTickets: 5, maxCommentTickets: 3, maxCommentsPerTicket: 2 });

  // Cyclic category tree rejected with protocol error instead of stack overflow.
  const cyc = { categoryName: 'root', categoryId: 1, subCategories: [], isBugType: false, isServiceType: false };
  cyc.subCategories.push(cyc);
  assert.throws(
    () => model.apply({ type: 'RequestCategoriesResponseMessage', result: 0, categories: [cyc] }),
    (err) => isLoginError(err) && err.code === 'protocol',
  );

  // Non-array/null subfields fail closed with LoginError('protocol').
  assert.throws(
    () => model.apply({ type: 'GetTicketsResponseMessage', result: 0, totalNumTickets: 1, tickets: null }),
    (err) => isLoginError(err) && err.code === 'protocol',
  );
  assert.throws(
    () => model.apply({ type: 'GetCommentsResponseMessage', result: 0, comments: [null] }),
    (err) => isLoginError(err) && err.code === 'protocol',
  );

  // Populate tickets and comments, including an orphan ticketId.
  model.apply({
    type: 'GetTicketsResponseMessage',
    result: 0,
    totalNumTickets: 10,
    tickets: Array.from({ length: 10 }, (_, i) => ({
      ticketId: i + 1,
      modifiedDate: i === 0 ? 'not-a-date' : String(i + 1),
      read: false,
      closed: false,
    })),
  });
  assert.equal(model.getTickets(null).length, 5); // bounded to maxTickets

  model.apply({
    type: 'GetCommentsResponseMessage',
    result: 0,
    comments: [
      { ticketId: 6, commentId: 1, fromCsr: false, comment: 'a', commentorName: 'u' },
      { ticketId: 6, commentId: 2, fromCsr: false, comment: 'b', commentorName: 'u' },
      { ticketId: 6, commentId: 3, fromCsr: false, comment: 'c', commentorName: 'u' },
      { ticketId: 999, commentId: 1, fromCsr: false, comment: 'orphan', commentorName: 'u' },
    ],
  });
  assert.equal(model.getComments(6).length, 2); // bounded per ticket
  assert.equal(model.getComments(999).length, 1);

  // Refresh ticket list: orphan ticket 999 comments are pruned.
  model.apply({
    type: 'GetTicketsResponseMessage',
    result: 0,
    totalNumTickets: 1,
    tickets: [{ ticketId: 100, modifiedDate: '100', read: false, closed: false }],
  });
  assert.equal(model.getComments(6).length, 0);
  assert.equal(model.getComments(999).length, 0);
});

test('F5-490: chat-social and chat-voice reject coerced empty/hex/bool NetworkIds', () => {
  const badIds = ['', '   ', '0x10', '12abc', true, false, NaN, Infinity, -Infinity, 1.5, null, undefined];
  for (const bad of badIds) {
    assert.throws(
      () => chatSocial.encodeChatInviteGroupMembersToRoom({
        invitorNetworkId: bad,
        groupLeaderId: { name: 'a' },
        roomName: 'r',
        invitedMembers: [],
      }),
      (err) => isLoginError(err),
      `chatSocial accepted bad id ${String(bad)}`,
    );
    assert.throws(
      () => chatVoice.encodeVoiceChatInvite({
        requester: bad,
        channelName: 'ch',
        inviteeId: '1',
      }),
      (err) => isLoginError(err),
      `chatVoice accepted bad id ${String(bad)}`,
    );
  }
});

test('F5-490: chat-room ChatRoomStateModel bounds per-room sets and handles null/non-string avatars', () => {
  const model = new chatRoom.ChatRoomStateModel({ maxRooms: 4, maxSendResults: 4, maxPerRoom: 5 });
  new chatRoom.ChatRoomStateModel(null);

  for (let i = 0; i < 50; i += 1) {
    model.addMember('swg.c.main', { gameCode: 'SWG', cluster: 'c', name: `u${i}` });
    model.apply({
      type: 'ChatOnAddModeratorToRoom',
      resultCode: 0,
      roomName: 'swg.c.main',
      avatarId: { gameCode: 'SWG', cluster: 'c', name: `m${i}` },
    });
    model.apply({
      type: 'ChatOnBanAvatarFromRoom',
      result: 0,
      roomName: 'swg.c.main',
      bannee: { gameCode: 'SWG', cluster: 'c', name: `b${i}` },
    });
  }
  assert.equal(model.getMembers('swg.c.main').length, 5);
  assert.equal(model.getModerators('swg.c.main').length, 5);
  assert.equal(model.getBanned('swg.c.main').length, 5);

  assert.equal(model.isMember('swg.c.main', null), false);
  assert.equal(model.isModerator('swg.c.main', { gameCode: 123, cluster: 'c', name: 'x' }), false);
  assert.equal(model.isBanned('swg.c.main', null), false);
  assert.doesNotThrow(() => model.removeMember('swg.c.main', null));
  assert.throws(() => model.addMember('swg.c.main', null), (err) => isLoginError(err));
  assert.equal(model.apply({ type: 'ChatOnCreateRoom', resultCode: 0, roomData: null }), false);
  assert.equal(model.apply({ type: 'ChatOnAddModeratorToRoom', resultCode: 0, roomName: 123, avatarId: null }), false);
});

test('F5-490: chat-voice ChatVoiceStateModel bounds all maps and rejects malformed apply/lookup inputs', () => {
  new chatVoice.ChatVoiceStateModel(null);
  const model = new chatVoice.ChatVoiceStateModel({
    maxVoiceEvents: 3,
    maxRooms: 4,
    maxPerRoom: 5,
    maxFriends: 6,
    maxIgnores: 7,
    maxVoiceChannels: 8,
  });

  for (let i = 0; i < 60; i += 1) {
    model.apply({ type: 'VoiceChatChannelInfo', channelName: `ch${i}`, isLeaveChannelCommand: false, channelExists: true });
    model.apply({ type: 'VoiceChatOnGetChannel', roomName: `r${i}`, success: true });
    model.apply({ type: 'ChatFriendsListUpdate', characterName: { gameCode: 'SWG', cluster: 'c', name: `f${i}` }, isOnline: true });
    model.apply({ type: 'ChatOnChangeIgnoreStatus', ok: true, ignore: true, ignoreName: { gameCode: 'SWG', cluster: 'c', name: `i${i}` } });
    model.apply({ type: 'ChatOnEnteredRoom', ok: true, roomId: i, characterName: { gameCode: 'SWG', cluster: 'c', name: `u${i}` } });
  }
  for (let i = 0; i < 20; i += 1) {
    model.apply({ type: 'ChatOnEnteredRoom', ok: true, roomId: 59, characterName: { gameCode: 'SWG', cluster: 'c', name: `extra${i}` } });
  }
  const snap = model.snapshot();
  assert.equal(snap.rooms.length, 4);
  assert.equal(model.getRoom(59).avatars.length, 5);
  assert.equal(snap.friends.length, 6);
  assert.equal(snap.ignores.length, 7);
  assert.equal(snap.voice.channels.length, 8);
  assert.equal(snap.voice.ownedChannels.length, 8);

  assert.equal(model.isFriend(null), false);
  assert.equal(model.isIgnored({ gameCode: 1, cluster: 'c', name: 'x' }), false);
  assert.equal(model.apply({ type: 'VoiceChatChannelInfo', channelName: 42 }), false);
  assert.equal(model.apply({ type: 'VoiceChatOnGetChannel', success: true, roomName: null }), false);
  assert.equal(model.apply({ type: 'ChatQueryRoomResults', roomData: null }), false);
  assert.equal(model.apply({ type: 'ChatRoomList', rooms: null }), false);
});

test('F5-490: tutorial-holocron TutorialHolocronModel bounds toolbarSlots, blocks NaN/Inf, uses null-proto snapshot maps', () => {
  new tutorial.TutorialHolocronModel(null);
  const model = new tutorial.TutorialHolocronModel({
    maxHighlights: 4,
    maxHudElements: 4,
    maxToolbarSlots: 5,
    maxAiNodes: 4,
    maxAiPaths: 4,
  });

  for (let i = 0; i < 40; i += 1) {
    assert.equal(model.apply({ type: 'NewbieTutorialSetToolbarElement', slot: i, commandName: 'cmd', object: String(i) }), true);
  }
  assert.equal(Object.keys(model.snapshot().toolbarSlots).length, 5);

  // Non-finite floats rejected before poisoning state / leaking highlights.
  assert.equal(model.apply({ type: 'NewbieTutorialHighlightUIElement', widgetPath: 'inf', time: Infinity }), false);
  assert.equal(model.apply({ type: 'NewbieTutorialHighlightUIElement', widgetPath: 'nan', time: NaN }), false);
  assert.equal(model.apply({ type: 'NewbieTutorialEnableHudElement', name: 'chatbox', enable: true, blinkTime: NaN }), false);
  assert.equal(model.apply({ type: 'CreateClientPathMessage', pointList: [{ x: NaN, y: 0, z: 0 }] }), false);
  assert.equal(model.apply({ type: 'AINodeInfo::MESSAGE_TYPE', nodeId: 1, location: { x: 0, y: Infinity, z: 0 }, children: [], siblings: [] }), false);
  assert.equal(model.apply({ type: 'DebugTransformMessage', cellId: '0', transform: { orientation: { x: 0, y: 0, z: 0, w: NaN }, position: { x: 0, y: 0, z: 0 } } }), false);
  assert.equal(model.apply({ type: 'GodClientSaveBuildoutArea', scene: 't', area: 'a', serverRows: [], clientRows: [{ position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, radius: Infinity }] }), false);

  // Malformed non-array/null subfields fail closed.
  assert.equal(model.apply({ type: 'CreateClientPathMessage', pointList: null }), false);
  assert.equal(model.apply({ type: 'AIPathInfo::MESSAGE_TYPE', objectId: '1', nodes: [null] }), false);
  assert.equal(model.apply({ type: 'DebugTransformMessage', cellId: '0', transform: null }), false);

  // Prototype keys cannot shadow Object.prototype methods.
  assert.equal(model.apply({ type: 'NewbieTutorialEnableHudElement', name: '__proto__', enable: true, blinkTime: 1 }), true);
  assert.equal(model.apply({ type: 'NewbieTutorialEnableHudElement', name: 'toString', enable: true, blinkTime: 1 }), true);
  const snap = model.snapshot();
  assert.equal(Object.getPrototypeOf(snap.hudElements), null);
  assert.equal(Object.getPrototypeOf(snap.toolbarSlots), null);
  assert.equal(Object.getPrototypeOf(snap.aiNodes), null);
  assert.equal(Object.getPrototypeOf(snap.aiPaths), null);
  assert.equal(snap.hudElements['__proto__'].enabled, true);
  assert.equal(snap.hudElements.toString.enabled, true);
  assert.equal(({}).polluted, undefined);
});

test('F5-490: gameplay-workflows rejects null options, NaN caps, orphan cooldown2, range NaN/Inf, and Infinity sums', () => {
  // Null options & NaN caps cannot disable bounds.
  const cq = new workflows.CommandQueueModel({ maxQueueDepth: NaN, maxSeenSequences: NaN, maxCooldowns: NaN });
  new workflows.CommandQueueModel(null);
  for (let i = 0; i < 40; i += 1) cq.enqueue({ commandName: 'a' });
  assert.equal(cq.snapshot(0).size, workflows.COMMAND_QUEUE_CONSTANTS.MAX_QUEUED_COMMANDS);
  assert.equal(cq.isFull(), true);

  // Orphan cooldown2 reset on failed remove + finite now handling.
  const cq2 = new workflows.CommandQueueModel();
  const enq = cq2.enqueue({ commandName: 'shot', cooldownGroup: 10, now: 0 });
  cq2.applyCommandTimer({
    sequenceId: enq.sequenceId,
    cooldownGroup: 10,
    cooldownGroup2: 20,
    times: { cooldown: { current: 5, max: 5 }, cooldown2: { current: 8, max: 8 } },
    now: 0,
  });
  cq2.remove({ sequenceId: enq.sequenceId, status: workflows.COMMAND_ERROR_CODE.CEC_TargetRange, now: NaN });
  assert.equal(cq2.getCooldown(10, 0), 0);
  assert.equal(cq2.getCooldown(20, 0), 0);
  assert.equal(cq2.getCooldown(20, NaN), 0);
  assert.equal(cq2.snapshot(NaN).lastRemoved.removedAt, 0);

  // Huge execute/cooldown sum stays finite.
  const enq2 = cq2.enqueue({ commandName: 'big', cooldownGroup: 30, now: 0 });
  cq2.applyCommandTimer({
    sequenceId: enq2.sequenceId,
    cooldownGroup: 30,
    times: { cooldown: { current: 1e308, max: 1 } },
    now: 1e308,
  });
  assert.equal(Number.isFinite(cq2.snapshot(0).cooldowns[0].remaining), true);

  // CombatSpamLog NaN cap & Infinity damage poisoning.
  new workflows.CombatSpamLog(null);
  const log = new workflows.CombatSpamLog({ playerId: '10', maxEntries: NaN });
  assert.equal(log.entries(null).length, 0);
  for (let i = 0; i < 300; i += 1) {
    log.recordCombatSpam({ attacker: '10', defender: '20', finalDamage: 1e308, success: true }, 1);
  }
  assert.equal(log.size, 200);
  const dps = log.getDps(1);
  assert.equal(Number.isFinite(dps.dpsDone), true);
  assert.equal(Number.isFinite(dps.totalDamageDone), true);

  // ContainerViewModel NaN cap, null options, Infinity volume poisoning.
  new workflows.ContainerViewModel(null);
  const cvm = new workflows.ContainerViewModel({ maxOpen: NaN, maxDepth: NaN, maxItemsPerContainer: NaN });
  assert.equal(cvm.open(null).ok, false);
  assert.equal(cvm.close('1', null).closed, 0);
  assert.equal(cvm.setItem(null).ok, false);
  assert.equal(cvm.canTransfer(null).ok, false);
  for (let i = 1; i <= 50; i += 1) cvm.open({ containerId: String(i) });
  assert.equal(cvm.snapshot().length, 32);
  assert.equal(cvm.setItem({ containerId: '1', itemId: '999', volume: 1e308 }).ok, false);
  cvm.setItem({ containerId: '1', itemId: '100', volume: Number.MAX_SAFE_INTEGER });
  cvm.setItem({ containerId: '1', itemId: '101', volume: Number.MAX_SAFE_INTEGER });
  assert.equal(Number.isFinite(cvm.snapshot()[0].usedVolume), true);

  // ConsentPermissionModel NaN cap, null options, expiresAt Infinity overflow.
  new workflows.ConsentPermissionModel(null);
  const cm = new workflows.ConsentPermissionModel({ maxPending: NaN, maxMembers: NaN, maxConsumed: NaN, maxLists: NaN });
  assert.equal(cm.addConsent(null).ok, false);
  assert.equal(cm.loadPermissionList(null).ok, false);
  assert.deepEqual(cm.addConsent({ id: 1, question: 'ok?', ttlMs: 1e308, now: 1e308 }), { ok: false, reason: 'invalidTtl' });
  for (let i = 1; i <= 30; i += 1) cm.addConsent({ id: i, question: 'q' });
  assert.equal(cm.pendingConsents().length, 16);

  // NpcConversationModel NaN cap, null options, explicit NaN/Inf range bypass.
  new workflows.NpcConversationModel(null);
  const npc = new workflows.NpcConversationModel({ maxHistory: NaN, maxChoices: NaN, maxRange: 6 });
  assert.equal(npc.beginOpen(null).ok, false);
  assert.equal(npc.selectChoice(null).ok, false);
  assert.equal(npc.failPending(null).ok, false);
  assert.equal(npc.stop(null).ok, false);
  assert.equal(npc.tick(null).changed, false);
  npc.beginOpen({ targetId: '1', range: 1, now: 0 });
  assert.deepEqual(npc.receive({ type: 'npcStart', id: '1', range: NaN }, 1), { ok: false, reason: 'outOfRange' });
  npc.beginOpen({ targetId: '1', range: 1, now: 0 });
  assert.equal(npc.receive({ type: 'npcStart', id: '1', range: 1 }, 1).ok, true);
  assert.deepEqual(npc.tick({ now: 2, range: NaN }), { changed: true, reason: 'outOfRange' });
  npc.beginOpen({ targetId: '1', range: 1, now: 0 });
  npc.receive({ type: 'npcStart', id: '1' }, 1);
  assert.deepEqual(npc.tick({ now: 2, range: Infinity }), { changed: true, reason: 'outOfRange' });

  // ClonedRespawnFlowModel NaN cap, null options, Symbol/null-proto SUI options.
  new workflows.ClonedRespawnFlowModel(null);
  const flow = new workflows.ClonedRespawnFlowModel({ maxTransitions: NaN });
  assert.equal(flow.updateIncap(null).state, 'alive');
  assert.equal(flow.enterDead().ok, true);
  assert.equal(flow.presentCloneSui(null).ok, false);
  const sui = flow.presentCloneSui({ pageId: 1, options: [Symbol('s'), Object.create(null), 'Safe'], hasInsuranceOption: true });
  assert.equal(sui.ok, true);
  assert.deepEqual(flow.snapshot().suiOptions, ['', '', 'Safe']);
  assert.equal(flow.selectCloneOption(null).ok, false);
  assert.equal(flow.selectCloneOption({ token: sui.token, index: 2 }).ok, true);
  assert.equal(flow.presentInsuranceSui(null).ok, false);
  const ins = flow.presentInsuranceSui({ pageId: 2, options: [Symbol('i'), 'Insure'] });
  assert.equal(ins.ok, true);
  assert.deepEqual(flow.snapshot().suiOptions, ['', 'Insure']);
  assert.equal(flow.selectInsuranceOption(null).ok, false);
  assert.equal(flow.cancelSui(null).ok, false);
  assert.equal(flow.acknowledgeRespawn(null).ok, false);
  for (let i = 0; i < 100; i += 1) {
    flow.updateIncap({ isIncapacitated: i % 2 === 0, counter: 10, now: i });
  }
  assert.ok(flow.snapshot().transitions.length <= 32);
});
