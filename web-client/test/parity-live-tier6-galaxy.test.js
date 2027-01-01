import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { opcode } from '../lib/login.js';
import { parseParityMessage } from '../lib/parity/index.js';
import { buildChatSocialScenario } from '../lib/parity/protocol-simulator.js';
import { parseChatSendToRoom, parseChatEnterRoomById, parseChatEnterRoom } from '../lib/parity/chat-room-messages.js';
import { CM_CODES, parseObjControllerMessage } from '../lib/parity/controller-messages.js';
import {
  encodeOpenHolocronToPageMessage,
  encodeCloseHolocronMessage,
  encodeNewbieTutorialRequest,
  encodeNewbieTutorialHighlightUIElement,
} from '../lib/parity/tutorial-holocron-messages.js';
import { createGalaxyRuntime } from '../lib/parity/live-galaxy.js';
import { mountGalaxyPanel } from '../public/parity-galaxy.js';

// --- Deterministic binary wire writer matching Archive / AutoByteStream (LE) ---
class WireWriter {
  #parts = [];

  u8(v) {
    this.#parts.push(Buffer.from([v & 0xff]));
    return this;
  }

  bool(v) {
    return this.u8(v ? 1 : 0);
  }

  u16(v) {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v >>> 0, 0);
    this.#parts.push(b);
    return this;
  }

  u32(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.#parts.push(b);
    return this;
  }

  i32(v) {
    const b = Buffer.alloc(4);
    b.writeInt32LE(v | 0, 0);
    this.#parts.push(b);
    return this;
  }

  f32(v) {
    const b = Buffer.alloc(4);
    b.writeFloatLE(v, 0);
    this.#parts.push(b);
    return this;
  }

  id(v) {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(v), 0);
    this.#parts.push(b);
    return this;
  }

  text(s = '') {
    const raw = Buffer.from(String(s), 'utf8');
    this.u16(raw.length);
    this.#parts.push(raw);
    return this;
  }

  wide(s = '') {
    const str = String(s);
    this.u32(str.length);
    if (str.length > 0) this.#parts.push(Buffer.from(str, 'utf16le'));
    return this;
  }

  avatar(gameCode, cluster, name) {
    return this.text(gameCode).text(cluster).text(name);
  }

  mapLocation(loc) {
    return this.id(loc.id)
      .wide(loc.name)
      .f32(loc.x)
      .f32(loc.y)
      .u8(loc.category)
      .u8(loc.subCategory ?? 0)
      .u8(loc.flags ?? 0x02);
  }

  roomData(rd) {
    this.u32(rd.id)
      .u32(rd.roomType ?? 0)
      .u8(rd.moderated ? 1 : 0)
      .text(rd.path)
      .avatar(rd.owner.gameCode, rd.owner.cluster, rd.owner.name)
      .avatar(rd.creator.gameCode, rd.creator.cluster, rd.creator.name)
      .wide(rd.title ?? '');
    const mods = rd.moderators ?? [];
    this.i32(mods.length);
    for (const m of mods) this.avatar(m.gameCode, m.cluster, m.name);
    const inv = rd.invitees ?? [];
    this.i32(inv.length);
    for (const m of inv) this.avatar(m.gameCode, m.cluster, m.name);
    return this;
  }

  build() {
    return Buffer.concat(this.#parts);
  }
}

function wireMessage(name, memberCount, writeBody) {
  const w = new WireWriter().u16(memberCount).u32(opcode(name));
  if (writeBody) writeBody(w);
  return w.build();
}

// --- Minimal pure-JS mock DOM for node:test ---
function createMockDocument() {
  class MockElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
    }

    get firstChild() {
      return this.children[0] ?? null;
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    replaceChildren(...nodes) {
      for (const ch of this.children) ch.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    dispatchEvent(type, extra = {}) {
      const list = [...(this.listeners.get(type) ?? [])];
      const ev = { type, prevented: false, preventDefault() { this.prevented = true; }, ...extra };
      for (const fn of list) fn(ev);
      return ev;
    }

    findByClass(cls) {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const ch of this.children) {
        const hit = ch.findByClass(cls);
        if (hit) return hit;
      }
      return null;
    }

    findBySection(key) {
      if (this.dataset.section === key) return this;
      for (const ch of this.children) {
        const hit = ch.findBySection(key);
        if (hit) return hit;
      }
      return null;
    }

    collectText() {
      if (this.children.length === 0) return this.textContent;
      return [this.textContent, ...this.children.map((c) => c.collectText())].filter(Boolean).join('\n');
    }
  }

  return {
    createElement(tag) {
      return new MockElement(tag);
    },
  };
}

test('createGalaxyRuntime ingests real binary galaxy, travel, mission, guild, GCW, who, and loop packets', () => {
  const runtime = createGalaxyRuntime({ planet: 'tatooine', playerId: '9001', clock: () => 1000 });
  let notifications = 0;
  const unsub = runtime.subscribe(() => { notifications += 1; });

  const mapPkt = wireMessage('GetMapLocationsResponseMessage', 8, (w) => {
    w.text('tatooine')
      .u32(1)
      .mapLocation({ id: '501', name: 'Mos Eisley', x: 3528, y: -4804, category: 1, flags: 0x02 })
      .u32(0)
      .u32(0)
      .i32(1)
      .i32(0)
      .i32(0);
  });
  const travelPkt = wireMessage('PlanetTravelPointListResponse', 6, (w) => {
    w.text('tatooine')
      .u32(2).text('Mos Eisley Starport').text('Bestine Starport')
      .u32(2).f32(3528).f32(5).f32(-4804).f32(-1290).f32(12).f32(-3590)
      .u32(2).i32(250).i32(100)
      .u32(2).bool(true).bool(false);
  });
  const ticketModePkt = wireMessage('EnterTicketPurchaseModeMessage', 4, (w) => {
    w.text('tatooine').text('Mos Eisley Starport').bool(true);
  });
  const missionsPkt = wireMessage('PopulateMissionBrowserMessage', 2, (w) => {
    w.u32(2).id('7001').id('7002');
  });
  const guildPkt = wireMessage('GuildResponseMessage', 4, (w) => {
    w.id('9001').text('Rebel Vanguard').text('Commander');
  });
  const gcwRegionsPkt = wireMessage('GcwRegionsRsp', 2, (w) => {
    w.u32(1).text('tatooine')
      .u32(1).text('Bestine').f32(-1290).f32(-3590).f32(512);
  });
  const gcwGroupsPkt = wireMessage('GcwGroupsRsp', 2, (w) => {
    w.u32(1).text('bestine_sector')
      .u32(2).text('rebel').i32(60).text('imperial').i32(40);
  });
  const whoPkt = wireMessage('WhoListMessage::MESSAGE_TYPE', 2, (w) => {
    w.u32(2).wide('Alden (tatooine)').wide('Mara (naboo)');
  });
  const loopPkt = wireMessage('GalaxyLoopTimesResponse', 3, (w) => {
    w.u32(16).u32(14);
  });

  for (const pkt of [mapPkt, travelPkt, ticketModePkt, missionsPkt, guildPkt, gcwRegionsPkt, gcwGroupsPkt, whoPkt, loopPkt]) {
    assert.equal(runtime.applyPacket(pkt), true);
  }
  assert.equal(notifications, 9);

  const snap = runtime.getSnapshot();
  assert.equal(snap.planet, 'tatooine');
  assert.equal(snap.mapLocations.length, 1);
  assert.equal(snap.mapLocations[0].locationName, 'Mos Eisley');
  assert.equal(snap.planetMapLocations.length, 1);
  assert.equal(snap.travelPoints.length, 2);
  assert.equal(snap.travelPoints[0].name, 'Mos Eisley Starport');
  assert.equal(snap.ticketPurchaseMode.instantTravel, true);
  assert.deepEqual(snap.missions.rawIds, ['7001', '7002']);
  assert.equal(snap.missions.browser.length, 2);
  assert.equal(snap.guilds.length, 1);
  assert.equal(snap.guilds[0].guildName, 'Rebel Vanguard');
  assert.equal(snap.gcw.regions.length, 1);
  assert.equal(snap.gcw.groups.length, 2);
  assert.equal(snap.gcw.summary.controller, 'rebel');
  assert.deepEqual(snap.social.who, ['Alden (tatooine)', 'Mara (naboo)']);
  assert.deepEqual(snap.loopTimes, { currentFrameMilliseconds: 16, lastFrameMilliseconds: 14 });

  unsub();
});

test('createGalaxyRuntime processes buildChatSocialScenario packets and canonical room/friend/ticket/holocron responses', () => {
  const runtime = createGalaxyRuntime({ planet: 'tatooine', playerId: '7000001', clock: () => 2000 });
  const scenario = buildChatSocialScenario();

  for (const entry of scenario.packets) {
    assert.doesNotThrow(() => runtime.applyPacket(entry.bytes), `scenario packet ${entry.name} should not throw`);
  }

  let snap = runtime.getSnapshot();
  assert.equal(snap.chat.messages.length, 1);
  assert.equal(snap.chat.messages[0].text, 'Welcome to the cantina!');
  assert.equal(snap.chat.voice.kicks.length, 1);
  assert.equal(snap.support.pendingCreateRequests.length, 1);
  assert.equal(snap.holocron.open, false);

  const me = { gameCode: 'SWG', cluster: 'tatooine', name: 'alden' };
  const friend = { gameCode: 'SWG', cluster: 'tatooine', name: 'mara' };
  const ignored = { gameCode: 'SWG', cluster: 'tatooine', name: 'spammer' };

  const createRoomPkt = wireMessage('ChatOnCreateRoom', 4, (w) => {
    w.u32(0)
      .roomData({ id: 101, path: 'SWG.tatooine.Cantina', owner: me, creator: me, title: 'Cantina Chat', moderators: [me] })
      .u32(10);
  });
  const enteredRoomPkt = wireMessage('ChatOnEnteredRoom', 5, (w) => {
    w.avatar(me.gameCode, me.cluster, me.name).u32(0).u32(101).u32(11);
  });
  const friendsListPkt = wireMessage('ChatOnGetFriendsList', 3, (w) => {
    w.id('7000001').u32(1).avatar(friend.gameCode, friend.cluster, friend.name);
  });
  const friendOnlinePkt = wireMessage('ChatFriendsListUpdate', 3, (w) => {
    w.avatar(friend.gameCode, friend.cluster, friend.name).bool(true);
  });
  const ignoreListPkt = wireMessage('ChatOnGetIgnoreList', 3, (w) => {
    w.id('7000001').u32(1).avatar(ignored.gameCode, ignored.cluster, ignored.name);
  });
  const addFriendRespPkt = wireMessage('ChatOnChangeFriendStatus', 6, (w) => {
    w.id('7000001').avatar('SWG', 'tatooine', 'kyle').u32(12).bool(true).u32(0);
  });
  const addIgnoreRespPkt = wireMessage('ChatOnChangeIgnoreStatus', 6, (w) => {
    w.id('7000001').avatar('SWG', 'tatooine', 'troll').u32(13).bool(true).u32(0);
  });
  const voiceStatusPkt = wireMessage('VoiceChatStatus', 2, (w) => w.u32(0));
  const connectPkt = wireMessage('ChatOnConnectAvatar', 1);
  const serverStatusPkt = wireMessage('ChatServerStatus', 2, (w) => w.bool(true));
  const ticketsPkt = wireMessage('GetTicketsResponseMessage', 4, (w) => {
    w.i32(0).u32(1).u32(1)
      .u32(1).u32(2).text('alden').wide('Terminal stuck').text('en').u32(42).id('1700000000').bool(false).bool(false);
  });
  const activityPkt = wireMessage('NewTicketActivityResponseMessage', 3, (w) => w.bool(true).u32(1));
  const articlePkt = wireMessage('GetArticleResponseMessage', 3, (w) => w.i32(0).wide('Restart your shuttle ticket kiosk.'));
  const holoOpenPkt = encodeOpenHolocronToPageMessage({ page: 'combat_basics' });
  const tutReqPkt = encodeNewbieTutorialRequest({ request: 'openInventory' });
  const tutHighlightPkt = encodeNewbieTutorialHighlightUIElement({ time: 5, widgetPath: 'toolbar.slot0' });

  for (const pkt of [
    createRoomPkt, enteredRoomPkt, friendsListPkt, friendOnlinePkt, ignoreListPkt,
    addFriendRespPkt, addIgnoreRespPkt, voiceStatusPkt, connectPkt, serverStatusPkt,
    ticketsPkt, activityPkt, articlePkt, holoOpenPkt, tutReqPkt, tutHighlightPkt,
  ]) {
    assert.equal(runtime.applyPacket(pkt), true);
  }

  // Synthetic wave-2 mediator updates for quest journal & group/LFG
  assert.equal(runtime.applyMessage({
    type: 'QuestUpdate',
    quest: { key: 'q_cantina', title: 'Cantina Errand', tasks: [{ key: 't1', title: 'Speak to Wuher', currentCount: 1, targetCount: 1 }] },
  }), true);
  assert.equal(runtime.applyMessage({
    type: 'GroupMemberAdd',
    member: { key: 'p_alden', name: 'Alden', level: 80, profession: 'bountyhunter' },
  }), true);
  assert.equal(runtime.applyMessage({
    type: 'LfgProfileUpdate',
    profile: { key: 'lfg_mara', name: 'Mara', level: 75, profession: 'medic', planet: 'tatooine', activities: ['pve'] },
  }), true);

  snap = runtime.getSnapshot();
  assert.equal(snap.chat.connected, true);
  assert.equal(snap.chat.serverOnline, true);
  assert.equal(snap.chat.rooms.length, 1);
  assert.equal(snap.chat.rooms[0].id, 101);
  assert.equal(snap.chat.rooms[0].memberCount, 1);
  assert.equal(snap.chat.voice.status.statusName, 'SC_VoiceEnabled');
  assert.equal(snap.social.friends.some((f) => f.name === 'mara' && f.online), true);
  assert.equal(snap.social.friends.some((f) => f.name === 'kyle'), true);
  assert.equal(snap.social.ignored.includes('spammer'), true);
  assert.equal(snap.social.ignored.includes('troll'), true);
  assert.equal(snap.support.tickets.length, 1);
  assert.equal(snap.support.tickets[0].ticketId, 42);
  assert.equal(snap.support.activity.newActivity, true);
  assert.equal(snap.support.article, 'Restart your shuttle ticket kiosk.');
  assert.equal(snap.holocron.open, true);
  assert.equal(snap.holocron.page, 'combat_basics');
  assert.equal(snap.holocron.lastRequest, 'openInventory');
  assert.equal(snap.holocron.highlightCount, 1);
  assert.equal(snap.quests.active.length, 1);
  assert.equal(snap.group.members.length, 1);
  assert.equal(snap.lfg.length, 1);

  assert.equal(runtime.applyPacket(encodeCloseHolocronMessage()), true);
  assert.equal(runtime.getSnapshot().holocron.open, false);
});

test('outgoing builders encode valid round-tripping binary packets and reset clears state cleanly', () => {
  const runtime = createGalaxyRuntime({ playerId: '7000001' });

  const sendPkt = runtime.buildChatSend(101, 'Hello galaxy!');
  assert.ok(sendPkt instanceof Uint8Array);
  const parsedSend = parseChatSendToRoom(sendPkt);
  assert.equal(parsedSend.roomId, 101);
  assert.equal(parsedSend.message, 'Hello galaxy!');
  assert.equal(parsedSend.sequence, 1);
  assert.equal(parseParityMessage(sendPkt).type, 'ChatSendToRoom');

  const joinByIdPkt = runtime.buildRoomJoin(101);
  const parsedJoinById = parseChatEnterRoomById(joinByIdPkt);
  assert.equal(parsedJoinById.roomId, 101);
  assert.equal(parsedJoinById.sequence, 2);

  const joinByNamePkt = runtime.buildRoomJoin('SWG.tatooine.Space');
  const parsedJoinByName = parseChatEnterRoom(joinByNamePkt);
  assert.equal(parsedJoinByName.roomName, 'SWG.tatooine.Space');
  assert.equal(parsedJoinByName.sequence, 3);

  const whoPkt = runtime.buildWhoQuery('tatooine');
  const parsedWho = parseObjControllerMessage(whoPkt);
  assert.equal(parsedWho.code, CM_CODES.CM_commandQueueEnqueue);
  assert.equal(parsedWho.target, '7000001');
  assert.equal(parsedWho.decoded, true);
  assert.equal(parsedWho.payload.commandHash, opcode('who'));
  assert.equal(parsedWho.payload.params, 'tatooine');
  assert.equal(runtime.getSnapshot().social.lastWhoQuery, 'tatooine');

  // Invalid / truncated packets never throw
  assert.equal(runtime.applyPacket(null), false);
  assert.equal(runtime.applyPacket(new Uint8Array([1, 2])), false);
  assert.equal(runtime.getSnapshot().stats.packetsInvalid, 2);

  runtime.reset();
  const afterReset = runtime.getSnapshot();
  assert.equal(afterReset.chat.rooms.length, 0);
  assert.equal(afterReset.social.friends.length, 0);
  assert.equal(afterReset.support.tickets.length, 0);
  assert.equal(afterReset.social.lastWhoQuery, null);
  assert.equal(afterReset.stats.packetsApplied, 0);
  assert.equal(parseChatSendToRoom(runtime.buildChatSend(1, 'after')).sequence, 1);
});

test('public/parity-galaxy.js uses pure DOM only and mountGalaxyPanel supports mount, update, forms, and destroy', () => {
  const src = readFileSync(new URL('../public/parity-galaxy.js', import.meta.url), 'utf8');
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(|new\s+Function\b/.test(src), false);

  const doc = createMockDocument();
  const container = doc.createElement('div');
  const runtime = createGalaxyRuntime({ planet: 'naboo', playerId: '42', clock: () => 500 });
  const sentPackets = [];

  const panel = mountGalaxyPanel(container, runtime, {
    document: doc,
    onSendPacket(pkt) { sentPackets.push(pkt); },
  });

  assert.equal(panel.el.dataset.parityTier, '6');
  assert.equal(container.children.length, 1);

  runtime.applyPacket(wireMessage('GetMapLocationsResponseMessage', 8, (w) => {
    w.text('naboo')
      .u32(1).mapLocation({ id: '1', name: 'Theed', x: -4856, y: 4162, category: 1, flags: 0x02 })
      .u32(0).u32(0).i32(1).i32(0).i32(0);
  }));
  runtime.applyPacket(wireMessage('PlanetTravelPointListResponse', 6, (w) => {
    w.text('naboo')
      .u32(1).text('Theed Starport')
      .u32(1).f32(-4856).f32(6).f32(4162)
      .u32(1).i32(300)
      .u32(1).bool(true);
  }));
  runtime.applyPacket(wireMessage('WhoListMessage::MESSAGE_TYPE', 2, (w) => {
    w.u32(1).wide('Padme');
  }));
  runtime.applyPacket(wireMessage('ChatOnCreateRoom', 4, (w) => {
    const me = { gameCode: 'SWG', cluster: 'naboo', name: 'alden' };
    w.u32(0).roomData({ id: 77, path: 'SWG.naboo.Palace', owner: me, creator: me, title: 'Palace' }).u32(1);
  }));
  runtime.applyPacket(encodeOpenHolocronToPageMessage({ page: 'travel_guide' }));
  runtime.applyMessage({
    type: 'ChatRoomMessage',
    roomId: 77,
    sender: 'Mallory',
    text: '<script>alert(1)</script>',
  });
  runtime.applyMessage({
    type: 'GcwRegionUpdate',
    regionKey: 'theed_core',
    planet: 'naboo',
    rebel: 55,
    imperial: 45,
  });

  const text = panel.el.collectText();
  assert.match(text, /Theed/);
  assert.match(text, /Theed Starport/);
  assert.match(text, /Palace/);
  assert.match(text, /Padme/);
  assert.match(text, /travel_guide/);
  assert.match(text, /Rebel 55%/);
  assert.match(text, /<script>alert\(1\)<\/script>/);

  // Exercise chat send, room join, and who query forms
  const roomInput = panel.el.findByClass('pg-chat-room-input');
  const msgInput = panel.el.findByClass('pg-chat-message-input');
  const chatForm = panel.el.findByClass('pg-chat-form');
  const joinBtn = panel.el.findByClass('pg-chat-join');
  const whoInput = panel.el.findByClass('pg-who-input');
  const whoForm = panel.el.findByClass('pg-who-form');

  roomInput.value = '77';
  msgInput.value = 'On my way!';
  chatForm.dispatchEvent('submit');
  joinBtn.dispatchEvent('click');
  whoInput.value = 'naboo';
  whoForm.dispatchEvent('submit');

  assert.equal(sentPackets.length, 3);
  assert.equal(parseChatSendToRoom(sentPackets[0]).message, 'On my way!');
  assert.equal(parseChatEnterRoomById(sentPackets[1]).roomId, 77);
  assert.equal(parseObjControllerMessage(sentPackets[2]).payload.params, 'naboo');

  panel.destroy();
  assert.equal(container.children.length, 0);
  assert.equal(chatForm.listeners.get('submit')?.length ?? 0, 0);

  // update after destroy is a safe no-op
  const snapshotBefore = panel.el.collectText();
  panel.update(runtime.getSnapshot());
  assert.equal(panel.el.collectText(), snapshotBefore);
});

test('createGalaxyRuntime normalizes wire and synthetic ChatRoomMessage payloads and preserves string senders', () => {
  const runtime = createGalaxyRuntime({ planet: 'tatooine', playerId: '7000001' });

  // Register room 71 so room path lookup resolves cleanly.
  runtime.applyPacket(wireMessage('ChatOnCreateRoom', 4, (w) => {
    const me = { gameCode: 'SWG', cluster: 'tatooine', name: 'alden' };
    w.u32(0).roomData({ id: 71, path: 'SWG.tatooine.Space', owner: me, creator: me, title: 'Space' }).u32(1);
  }));

  // 1. Wire-shaped ChatRoomMessage (fromRoom, fromName object, message)
  const wirePkt = wireMessage('ChatRoomMessage', 5, (w) => {
    w.avatar('SWG', 'tatooine', 'Nova').u32(71).wide('Wire hello').wide('');
  });
  assert.equal(runtime.applyPacket(wirePkt), true);

  // 2. Wire-shaped fields via applyMessage with string fromName
  assert.equal(runtime.applyMessage({
    type: 'ChatRoomMessage',
    fromRoom: 71,
    fromName: 'Vega',
    message: 'String fromName hello',
  }), true);

  // 3. Synthetic ChatRoomMessage (roomId, sender, text)
  assert.equal(runtime.applyMessage({
    type: 'ChatRoomMessage',
    roomId: 88,
    sender: 'Mallory',
    text: 'Synthetic hello',
  }), true);

  // 4. Invalid roomId and missing sender fall back safely
  assert.equal(runtime.applyMessage({
    type: 'ChatRoomMessage',
    roomId: -5,
    text: 12345,
  }), true);

  const msgs = runtime.getSnapshot().chat.messages;
  assert.equal(msgs.length, 4);
  assert.deepEqual(
    { roomId: msgs[0].roomId, roomName: msgs[0].roomName, sender: msgs[0].sender, text: msgs[0].text },
    { roomId: 71, roomName: 'SWG.tatooine.Space', sender: 'Nova', text: 'Wire hello' },
  );
  assert.deepEqual(
    { roomId: msgs[1].roomId, roomName: msgs[1].roomName, sender: msgs[1].sender, text: msgs[1].text },
    { roomId: 71, roomName: 'SWG.tatooine.Space', sender: 'Vega', text: 'String fromName hello' },
  );
  assert.deepEqual(
    { roomId: msgs[2].roomId, roomName: msgs[2].roomName, sender: msgs[2].sender, text: msgs[2].text },
    { roomId: 88, roomName: 'room:88', sender: 'Mallory', text: 'Synthetic hello' },
  );
  assert.deepEqual(
    { roomId: msgs[3].roomId, roomName: msgs[3].roomName, sender: msgs[3].sender, text: msgs[3].text },
    { roomId: null, roomName: 'galaxy', sender: 'System', text: '' },
  );
});
