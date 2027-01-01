import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  TUTORIAL_HOLOCRON_MESSAGE_NAMES,
  TUTORIAL_HUD_ELEMENTS,
  AI_PATH_NODE_STATE,
  TutorialHolocronModel,
  parseTutorialHolocronMessage,
  parseNewbieTutorialEnableHudElement,
  encodeNewbieTutorialEnableHudElement,
  parseNewbieTutorialHighlightUIElement,
  encodeNewbieTutorialHighlightUIElement,
  parseNewbieTutorialRequest,
  encodeNewbieTutorialRequest,
  parseNewbieTutorialSetToolbarElement,
  encodeNewbieTutorialSetToolbarElement,
  parseOpenHolocronToPageMessage,
  encodeOpenHolocronToPageMessage,
  parseCloseHolocronMessage,
  encodeCloseHolocronMessage,
  parseAINodeInfo,
  encodeAINodeInfo,
  parseAIPathInfo,
  encodeAIPathInfo,
  parseCreateClientPathMessage,
  encodeCreateClientPathMessage,
  parseDestroyClientPathMessage,
  encodeDestroyClientPathMessage,
  parseDebugTransformMessage,
  encodeDebugTransformMessage,
  parseGodClientSaveBuildoutArea,
  encodeGodClientSaveBuildoutArea,
} from '../lib/parity/tutorial-holocron-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => Buffer.of(n);
const u16 = (n) => {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16LE(n, 0);
  return b;
};
const u32 = (n) => {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(n, 0);
  return b;
};
const i32 = (n) => {
  const b = Buffer.allocUnsafe(4);
  b.writeInt32LE(n, 0);
  return b;
};
const f32 = (n) => {
  const b = Buffer.allocUnsafe(4);
  b.writeFloatLE(n, 0);
  return b;
};
const i64 = (n) => {
  const b = Buffer.allocUnsafe(8);
  b.writeBigInt64LE(BigInt(n), 0);
  return b;
};
const ascii = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 0xffff
    ? cat(u16(bytes.length), bytes)
    : cat(u16(0xffff), u32(bytes.length), bytes);
};
const msg = (name, memberCount, ...fields) => cat(u16(memberCount), u32(opcode(name)), ...fields);

function assertProtocolError(fn, label) {
  assert.throws(fn, (err) => err instanceof LoginError && err.code === 'protocol', label);
}

function assertInvalidError(fn, label) {
  assert.throws(fn, (err) => err instanceof LoginError && err.code === 'invalid', label);
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('TUTORIAL_HOLOCRON_MESSAGE_NAMES contains only verified GameNetworkMessage wire names', () => {
  assert.deepEqual(TUTORIAL_HOLOCRON_MESSAGE_NAMES, [
    'NewbieTutorialEnableHudElement',
    'NewbieTutorialHighlightUIElement',
    'NewbieTutorialRequest',
    'NewbieTutorialSetToolbarElement',
    'OpenHolocronToPageMessage',
    'CloseHolocronMessage',
    'AINodeInfo::MESSAGE_TYPE',
    'AIPathInfo::MESSAGE_TYPE',
    'CreateClientPathMessage',
    'DestroyClientPathMessage',
    'DebugTransformMessage',
    'GodClientSaveBuildoutArea',
  ]);
  assert.ok(Object.isFrozen(TUTORIAL_HOLOCRON_MESSAGE_NAMES));
  for (const absent of [
    'LaunchBrowserMessage',
    'SaveTextOnClient',
    'IsFlattenedTheaterMessage',
    'AiDebugString',
    'AINodeInfo',
    'AIPathInfo',
  ]) {
    assert.ok(!TUTORIAL_HOLOCRON_MESSAGE_NAMES.includes(absent));
    assert.equal(parseTutorialHolocronMessage(msg(absent, 1)), undefined);
  }
  assertProtocolError(() => parseTutorialHolocronMessage(null), 'null');
  assertProtocolError(() => parseTutorialHolocronMessage(Buffer.alloc(5)), 'short header');
});

test('NewbieTutorialEnableHudElement exact wire layout, strict bool, and truncation', () => {
  const raw = msg('NewbieTutorialEnableHudElement', 4, ascii('chatbox'), u8(1), f32(3.5));
  const expected = {
    type: 'NewbieTutorialEnableHudElement',
    name: 'chatbox',
    enable: true,
    blinkTime: 3.5,
  };
  assert.deepEqual(parseTutorialHolocronMessage(raw), expected);
  assert.deepEqual(parseNewbieTutorialEnableHudElement(raw), expected);
  assert.deepEqual(Buffer.from(encodeNewbieTutorialEnableHudElement(expected)), raw);

  const badBool = msg('NewbieTutorialEnableHudElement', 4, ascii('all'), u8(2), f32(0));
  assertProtocolError(() => parseNewbieTutorialEnableHudElement(badBool), 'bool=2');
  const badFloat = msg('NewbieTutorialEnableHudElement', 4, ascii('all'), u8(1), f32(NaN));
  assertProtocolError(() => parseNewbieTutorialEnableHudElement(badFloat), 'NaN blinkTime');
  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseNewbieTutorialEnableHudElement(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseNewbieTutorialEnableHudElement(cat(raw, u8(0))), 'trailing');
  assertProtocolError(() => parseNewbieTutorialEnableHudElement(msg('NewbieTutorialEnableHudElement', 3, ascii('a'), u8(0), f32(0))), 'memberCount');
});

test('NewbieTutorialHighlightUIElement exact wire order (time before widgetPath)', () => {
  const raw = msg('NewbieTutorialHighlightUIElement', 3, f32(10.25), ascii('Hud.Toolbar.Slot0'));
  const expected = {
    type: 'NewbieTutorialHighlightUIElement',
    time: 10.25,
    widgetPath: 'Hud.Toolbar.Slot0',
  };
  assert.deepEqual(parseTutorialHolocronMessage(raw), expected);
  assert.deepEqual(parseNewbieTutorialHighlightUIElement(raw), expected);
  assert.deepEqual(Buffer.from(encodeNewbieTutorialHighlightUIElement(expected)), raw);

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseNewbieTutorialHighlightUIElement(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseNewbieTutorialHighlightUIElement(cat(raw, u8(0))), 'trailing');
});

test('NewbieTutorialRequest and NewbieTutorialSetToolbarElement round-trip and boundaries', () => {
  const reqRaw = msg('NewbieTutorialRequest', 2, ascii('openInventory'));
  const req = { type: 'NewbieTutorialRequest', request: 'openInventory' };
  assert.deepEqual(parseTutorialHolocronMessage(reqRaw), req);
  assert.deepEqual(parseNewbieTutorialRequest(reqRaw), req);
  assert.deepEqual(Buffer.from(encodeNewbieTutorialRequest(req)), reqRaw);
  assertProtocolError(() => parseNewbieTutorialRequest(cat(reqRaw, u8(0))), 'req trailing');

  const tbCmdRaw = msg('NewbieTutorialSetToolbarElement', 4, i32(3), ascii('attack'), i64(-1));
  const tbCmd = {
    type: 'NewbieTutorialSetToolbarElement',
    slot: 3,
    commandName: 'attack',
    object: '-1',
  };
  assert.deepEqual(parseTutorialHolocronMessage(tbCmdRaw), tbCmd);
  assert.deepEqual(parseNewbieTutorialSetToolbarElement(tbCmdRaw), tbCmd);
  assert.deepEqual(Buffer.from(encodeNewbieTutorialSetToolbarElement({ slot: 3, commandName: 'attack' })), tbCmdRaw);

  const tbObjRaw = msg('NewbieTutorialSetToolbarElement', 4, i32(5), ascii(''), i64('9007199254740993'));
  assert.deepEqual(parseNewbieTutorialSetToolbarElement(tbObjRaw), {
    type: 'NewbieTutorialSetToolbarElement',
    slot: 5,
    commandName: '',
    object: '9007199254740993',
  });

  for (let len = 0; len < tbCmdRaw.length; len++) {
    assertProtocolError(() => parseNewbieTutorialSetToolbarElement(tbCmdRaw.subarray(0, len)), `tb trunc ${len}`);
  }
  assertProtocolError(() => parseNewbieTutorialSetToolbarElement(cat(tbCmdRaw, u8(0))), 'tb trailing');
});

test('OpenHolocronToPageMessage and CloseHolocronMessage round-trip', () => {
  const openRaw = msg('OpenHolocronToPageMessage', 2, ascii('Combat.Basics'));
  const open = { type: 'OpenHolocronToPageMessage', page: 'Combat.Basics' };
  assert.deepEqual(parseTutorialHolocronMessage(openRaw), open);
  assert.deepEqual(parseOpenHolocronToPageMessage(openRaw), open);
  assert.deepEqual(Buffer.from(encodeOpenHolocronToPageMessage(open)), openRaw);
  assertProtocolError(() => parseOpenHolocronToPageMessage(openRaw.subarray(0, openRaw.length - 1)), 'open trunc');

  const closeRaw = msg('CloseHolocronMessage', 1);
  assert.deepEqual(parseTutorialHolocronMessage(closeRaw), { type: 'CloseHolocronMessage' });
  assert.deepEqual(parseCloseHolocronMessage(closeRaw), { type: 'CloseHolocronMessage' });
  assert.deepEqual(Buffer.from(encodeCloseHolocronMessage()), closeRaw);
  assertProtocolError(() => parseCloseHolocronMessage(msg('CloseHolocronMessage', 2)), 'close memberCount');
  assertProtocolError(() => parseCloseHolocronMessage(cat(closeRaw, u8(0))), 'close trailing');
});

test('AINodeInfo::MESSAGE_TYPE exact 10-member wire layout and round-trip', () => {
  const raw = msg(
    'AINodeInfo::MESSAGE_TYPE',
    10,
    i32(42),
    f32(1.5),
    f32(2.25),
    f32(-3.75),
    i32(7),
    u32(2), i32(10), i32(11),
    u32(1), i32(9),
    i32(4),
    i32(2),
  );
  const expected = {
    type: 'AINodeInfo::MESSAGE_TYPE',
    nodeId: 42,
    location: { x: 1.5, y: 2.25, z: -3.75 },
    parent: 7,
    children: [10, 11],
    siblings: [9],
    nodeType: 4,
    level: 2,
  };
  assert.deepEqual(parseTutorialHolocronMessage(raw), expected);
  assert.deepEqual(parseAINodeInfo(raw), expected);
  assert.deepEqual(Buffer.from(encodeAINodeInfo(expected)), raw);

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseAINodeInfo(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseAINodeInfo(cat(raw, u8(0))), 'trailing');
  assertProtocolError(() => parseAINodeInfo(msg('AINodeInfo::MESSAGE_TYPE', 9, i32(0))), 'wrong memberCount');
  const hugeChildren = msg('AINodeInfo::MESSAGE_TYPE', 10, i32(0), f32(0), f32(0), f32(0), i32(0), u32(1025));
  assertProtocolError(() => parseAINodeInfo(hugeChildren), 'array cap');
});

test('AIPathInfo::MESSAGE_TYPE exact node struct (int32 node, uint8 state)', () => {
  const raw = msg(
    'AIPathInfo::MESSAGE_TYPE',
    3,
    i64('7777777'),
    u32(2),
    i32(100), u8(AI_PATH_NODE_STATE.kReported | AI_PATH_NODE_STATE.kCanMove),
    i32(101), u8(AI_PATH_NODE_STATE.kTarget | AI_PATH_NODE_STATE.kFinalTarget),
  );
  const expected = {
    type: 'AIPathInfo::MESSAGE_TYPE',
    objectId: '7777777',
    nodes: [
      { node: 100, state: 3 },
      { node: 101, state: 68 },
    ],
  };
  assert.deepEqual(parseTutorialHolocronMessage(raw), expected);
  assert.deepEqual(parseAIPathInfo(raw), expected);
  assert.deepEqual(Buffer.from(encodeAIPathInfo(expected)), raw);

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseAIPathInfo(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseAIPathInfo(cat(raw, u8(0))), 'trailing');
});

test('CreateClientPathMessage and DestroyClientPathMessage round-trip', () => {
  const raw = msg(
    'CreateClientPathMessage',
    2,
    u32(2),
    f32(10), f32(20), f32(30),
    f32(-1.5), f32(0), f32(4.25),
  );
  const expected = {
    type: 'CreateClientPathMessage',
    pointList: [
      { x: 10, y: 20, z: 30 },
      { x: -1.5, y: 0, z: 4.25 },
    ],
  };
  assert.deepEqual(parseTutorialHolocronMessage(raw), expected);
  assert.deepEqual(parseCreateClientPathMessage(raw), expected);
  assert.deepEqual(Buffer.from(encodeCreateClientPathMessage(expected)), raw);

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseCreateClientPathMessage(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseCreateClientPathMessage(cat(raw, u8(0))), 'trailing');

  const destroyRaw = msg('DestroyClientPathMessage', 1);
  assert.deepEqual(parseTutorialHolocronMessage(destroyRaw), { type: 'DestroyClientPathMessage' });
  assert.deepEqual(parseDestroyClientPathMessage(destroyRaw), { type: 'DestroyClientPathMessage' });
  assert.deepEqual(Buffer.from(encodeDestroyClientPathMessage()), destroyRaw);
  assertProtocolError(() => parseDestroyClientPathMessage(cat(destroyRaw, u8(0))), 'destroy trailing');
});

test('DebugTransformMessage exact Transform (Quaternion xyzw, Vector xyz) and cellId', () => {
  const raw = msg(
    'DebugTransformMessage',
    3,
    f32(0), f32(0.5), f32(0), f32(0.875),
    f32(100.5), f32(12.25), f32(-200.75),
    i64('444444'),
  );
  const expected = {
    type: 'DebugTransformMessage',
    transform: {
      orientation: { x: 0, y: 0.5, z: 0, w: 0.875 },
      position: { x: 100.5, y: 12.25, z: -200.75 },
    },
    cellId: '444444',
  };
  assert.deepEqual(parseTutorialHolocronMessage(raw), expected);
  assert.deepEqual(parseDebugTransformMessage(raw), expected);
  assert.deepEqual(Buffer.from(encodeDebugTransformMessage(expected)), raw);

  const badQuat = msg(
    'DebugTransformMessage',
    3,
    f32(Infinity), f32(0), f32(0), f32(1),
    f32(0), f32(0), f32(0),
    i64(0),
  );
  assertProtocolError(() => parseDebugTransformMessage(badQuat), 'non-finite quat');
  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseDebugTransformMessage(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseDebugTransformMessage(cat(raw, u8(0))), 'trailing');
});

test('GodClientSaveBuildoutArea exact Server/ClientBuildoutAreaRow layouts and round-trip', () => {
  const sample = {
    type: 'GodClientSaveBuildoutArea',
    scene: 'tatooine',
    area: 'mos_eisley_1',
    serverRows: [
      {
        id: 1,
        container: 0,
        serverTemplateCrc: 0x11223344,
        cellIndex: -1,
        position: { x: 1.5, y: 2.5, z: 3.5 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        scripts: 'npc.base',
        objvars: 'foo=1',
      },
    ],
    clientRows: [
      {
        id: 2,
        container: 1,
        type: 7,
        sharedTemplateCrc: 0xaabbccdd,
        cellIndex: 3,
        position: { x: -4.5, y: 5.5, z: -6.5 },
        orientation: { x: 0.25, y: 0.5, z: -0.25, w: 0.75 },
        radius: 12.25,
        portalLayoutCrc: 0x55667788,
      },
    ],
  };

  const raw = msg(
    'GodClientSaveBuildoutArea',
    2,
    ascii(sample.scene),
    ascii(sample.area),
    u32(1),
    i32(1), i32(0), u32(0x11223344), i32(-1),
    f32(1.5), f32(2.5), f32(3.5),
    f32(0), f32(0), f32(0), f32(1),
    ascii('npc.base'), ascii('foo=1'),
    u32(1),
    i32(2), i32(1), u32(7), u32(0xaabbccdd), i32(3),
    f32(-4.5), f32(5.5), f32(-6.5),
    f32(0.25), f32(0.5), f32(-0.25), f32(0.75),
    f32(12.25), u32(0x55667788),
  );

  assert.deepEqual(parseTutorialHolocronMessage(raw), sample);
  assert.deepEqual(parseGodClientSaveBuildoutArea(raw), sample);
  assert.deepEqual(Buffer.from(encodeGodClientSaveBuildoutArea(sample)), raw);

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseGodClientSaveBuildoutArea(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseGodClientSaveBuildoutArea(cat(raw, u8(0))), 'trailing');
  assertProtocolError(() => parseGodClientSaveBuildoutArea(msg('GodClientSaveBuildoutArea', 3, ascii(''), ascii(''))), 'memberCount');
});

test('TutorialHolocronModel manages HUD flags, highlight queue, paths, and holocron state', () => {
  const model = new TutorialHolocronModel();

  assert.equal(model.apply(parseTutorialHolocronMessage(
    encodeNewbieTutorialEnableHudElement({ name: 'all', enable: false, blinkTime: 0 }),
  )), true);
  assert.equal(model.apply(parseTutorialHolocronMessage(
    encodeNewbieTutorialEnableHudElement({ name: 'chatbox', enable: true, blinkTime: 4.0 }),
  )), true);

  let snap = model.snapshot();
  for (const el of TUTORIAL_HUD_ELEMENTS) {
    assert.equal(snap.hudElements[el].enabled, el === 'chatbox');
  }
  assert.equal(snap.hudElements.chatbox.blinkTime, 4.0);

  // Highlight queue with timed and untimed (time=0) entries.
  model.apply(parseNewbieTutorialHighlightUIElement(
    encodeNewbieTutorialHighlightUIElement({ widgetPath: 'timed', time: 2.0 }),
  ));
  model.apply(parseNewbieTutorialHighlightUIElement(
    encodeNewbieTutorialHighlightUIElement({ widgetPath: 'sticky', time: 0 }),
  ));
  model.tick(1.5);
  assert.equal(model.snapshot().highlights.length, 2);
  model.tick(0.5);
  assert.deepEqual(model.snapshot().highlights.map((h) => h.widgetPath), ['sticky']);
  model.clearHighlights();
  assert.equal(model.snapshot().highlights.length, 0);
  assertInvalidError(() => model.tick(-1), 'negative delta');
  assertInvalidError(() => model.tick(NaN), 'NaN delta');

  // Toolbar, request, holocron, client path, AI nodes/paths, debug transform.
  model.apply(parseNewbieTutorialRequest(encodeNewbieTutorialRequest({ request: 'openMap' })));
  model.apply(parseNewbieTutorialSetToolbarElement(encodeNewbieTutorialSetToolbarElement({ slot: 2, commandName: 'heal' })));
  model.apply(parseOpenHolocronToPageMessage(encodeOpenHolocronToPageMessage({ page: 'Start' })));
  model.apply(parseCreateClientPathMessage(encodeCreateClientPathMessage({ pointList: [{ x: 1, y: 2, z: 3 }] })));
  model.apply(parseAINodeInfo(encodeAINodeInfo({ nodeId: 1, location: { x: 0, y: 0, z: 0 }, parent: -1, children: [2], siblings: [], nodeType: 0, level: 0 })));
  model.apply(parseAIPathInfo(encodeAIPathInfo({ objectId: '50', nodes: [{ node: 1, state: 1 }] })));
  model.apply(parseDebugTransformMessage(encodeDebugTransformMessage({
    transform: { orientation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 5, y: 6, z: 7 } },
    cellId: '9',
  })));

  snap = model.snapshot();
  assert.equal(snap.lastRequest, 'openMap');
  assert.deepEqual(snap.toolbarSlots[2], { commandName: 'heal', object: '-1' });
  assert.deepEqual(snap.holocron, { open: true, page: 'Start' });
  assert.deepEqual(snap.clientPath, [{ x: 1, y: 2, z: 3 }]);
  assert.equal(snap.aiNodes[1].children[0], 2);
  assert.deepEqual(snap.aiPaths['50'], [{ node: 1, state: 1 }]);
  assert.equal(snap.debugTransform.cellId, '9');

  // Snapshot mutation must not affect internal model state.
  snap.clientPath.push({ x: 9, y: 9, z: 9 });
  assert.equal(model.snapshot().clientPath.length, 1);

  model.apply(parseCloseHolocronMessage(encodeCloseHolocronMessage()));
  model.apply(parseDestroyClientPathMessage(encodeDestroyClientPathMessage()));
  assert.deepEqual(model.snapshot().holocron, { open: false, page: null });
  assert.deepEqual(model.snapshot().clientPath, []);
  assert.equal(model.apply({ type: 'Unknown' }), false);
});

test('adversarial fuzzing never leaks unexpected exceptions', () => {
  const rng = makeRng(0xc0de2026);
  const validPackets = [
    encodeNewbieTutorialEnableHudElement({ name: 'toolbar', enable: true, blinkTime: 1 }),
    encodeNewbieTutorialHighlightUIElement({ time: 2, widgetPath: 'a.b' }),
    encodeNewbieTutorialRequest({ request: 'r' }),
    encodeNewbieTutorialSetToolbarElement({ slot: 0, commandName: 'c', object: '-1' }),
    encodeOpenHolocronToPageMessage({ page: 'p' }),
    encodeCloseHolocronMessage(),
    encodeAINodeInfo({ nodeId: 1, location: { x: 0, y: 0, z: 0 }, parent: -1, children: [2], siblings: [3], nodeType: 1, level: 0 }),
    encodeAIPathInfo({ objectId: '1', nodes: [{ node: 1, state: 1 }] }),
    encodeCreateClientPathMessage({ pointList: [{ x: 1, y: 2, z: 3 }] }),
    encodeDestroyClientPathMessage(),
    encodeDebugTransformMessage({ transform: { orientation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 0, y: 0, z: 0 } }, cellId: '0' }),
    encodeGodClientSaveBuildoutArea({ scene: 's', area: 'a', serverRows: [], clientRows: [] }),
  ];

  for (let i = 0; i < 400; i++) {
    let sample;
    if (i < 200) {
      const copy = Buffer.from(validPackets[i % validPackets.length]);
      const idx = Math.floor(rng() * copy.length);
      copy[idx] ^= 1 << Math.floor(rng() * 8);
      const mode = Math.floor(rng() * 3);
      sample =
        mode === 0
          ? copy.subarray(0, Math.floor(rng() * (copy.length + 1)))
          : mode === 1
            ? cat(copy, Buffer.alloc(1 + Math.floor(rng() * 8)))
            : copy;
    } else {
      const len = Math.floor(rng() * 64);
      sample = Buffer.from(Array.from({ length: len }, () => Math.floor(rng() * 256)));
      if (len >= 6 && rng() < 0.7) {
        const name = TUTORIAL_HOLOCRON_MESSAGE_NAMES[Math.floor(rng() * TUTORIAL_HOLOCRON_MESSAGE_NAMES.length)];
        sample.writeUInt32LE(opcode(name), 2);
      }
    }

    try {
      const parsed = parseTutorialHolocronMessage(sample);
      if (parsed !== undefined) {
        assert.ok(TUTORIAL_HOLOCRON_MESSAGE_NAMES.includes(parsed.type));
      }
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `Unexpected error: ${err}`);
    }
  }
});
