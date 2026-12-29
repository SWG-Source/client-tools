import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  HUD_MESSAGE_NAMES,
  HUD_CONTROLLER_MESSAGE_IDS,
  COMMAND_TIMER_FLAGS,
  NOTIFICATION_ICON_STYLES,
  NOTIFICATION_CHANNELS,
  parseHudMessage,
  parseHudControllerMessage,
  parseUpdatePostureMessage,
  encodeUpdatePostureMessage,
  parseUpdatePvpStatusMessage,
  encodeUpdatePvpStatusMessage,
  parseClientMfdStatusUpdateMessage,
  encodeClientMfdStatusUpdateMessage,
  parseParametersMessage,
  encodeParametersMessage,
  parseClientNotificationBoxMessage,
  encodeClientNotificationBoxMessage,
  parseConGenericMessage,
  encodeConGenericMessage,
  parseExecuteConsoleCommand,
  encodeExecuteConsoleCommand,
  parseCommPlayerPayload,
  encodeCommPlayerPayload,
  parseCommandTimerPayload,
  encodeCommandTimerPayload,
} from '../lib/parity/hud-messages.js';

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
const wide = (s) => cat(u32(s.length), Buffer.from(s, 'utf16le'));
const msg = (name, memberCount, ...fields) => cat(u16(memberCount), u32(opcode(name)), ...fields);

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function assertInvalidError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'invalid',
    label,
  );
}

// Deterministic PRNG (Mulberry32) for reproducible adversarial fuzzing.
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('HUD_MESSAGE_NAMES contains only verified GameNetworkMessage classes', () => {
  assert.deepEqual(HUD_MESSAGE_NAMES, [
    'UpdatePostureMessage',
    'UpdatePvpStatusMessage',
    'ClientMfdStatusUpdateMessage',
    'ParametersMessage',
    'ClientNotificationBoxMessage',
    'ConGenericMessage',
    'ExecuteConsoleCommand',
  ]);
  assert.ok(Object.isFrozen(HUD_MESSAGE_NAMES));
  for (const absent of ['SetCommandCooldown', 'SetDefaultAction', 'CommPlayerMessage']) {
    assert.ok(!HUD_MESSAGE_NAMES.includes(absent));
    assert.equal(parseHudMessage(msg(absent, 1)), undefined);
  }
});

test('parseHudMessage returns undefined for unknown opcodes and rejects non-buffers/short headers', () => {
  assert.equal(parseHudMessage(msg('CompletelyUnknownMessage', 1)), undefined);
  assert.equal(parseHudMessage(msg('ObjControllerMessage', 5, u32(0), u32(1096), i64(1), f32(0))), undefined);
  assertProtocolError(() => parseHudMessage(null), 'null');
  assertProtocolError(() => parseHudMessage('bytes'), 'string');
  assertProtocolError(() => parseHudMessage(Buffer.alloc(0)), 'empty');
  assertProtocolError(() => parseHudMessage(Buffer.alloc(5)), '5-byte header');
});

test('UpdatePostureMessage exact wire order (posture before target) and round-trip', () => {
  const raw = msg('UpdatePostureMessage', 3, u8(2), i64('1000000000001'));
  const expected = {
    type: 'UpdatePostureMessage',
    posture: 2,
    target: '1000000000001',
  };
  assert.deepEqual(parseHudMessage(raw), expected);
  assert.deepEqual(parseUpdatePostureMessage(raw), expected);
  assert.deepEqual(Buffer.from(encodeUpdatePostureMessage({ posture: 2, target: '1000000000001' })), raw);

  // Uint8Array subarray view (non-zero byteOffset) must parse accurately.
  const padded = cat(Buffer.from([0xaa, 0xbb]), raw, Buffer.from([0xcc]));
  const view = new Uint8Array(padded.buffer, padded.byteOffset + 2, raw.length);
  assert.deepEqual(parseHudMessage(view), expected);

  // Boundary values: posture 0 and 255, negative/max int64 target.
  for (const [posture, target] of [
    [0, '0'],
    [255, '-1'],
    [13, '9223372036854775807'],
    [1, '-9223372036854775808'],
  ]) {
    const encoded = encodeUpdatePostureMessage({ posture, target });
    assert.deepEqual(parseUpdatePostureMessage(encoded), {
      type: 'UpdatePostureMessage',
      posture,
      target,
    });
  }

  // Adversarial cases.
  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseUpdatePostureMessage(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseUpdatePostureMessage(cat(raw, u8(0))), 'trailing byte');
  assertProtocolError(() => parseUpdatePostureMessage(msg('UpdatePostureMessage', 2, u8(2), i64(1))), 'wrong memberCount 2');
  assertProtocolError(() => parseUpdatePostureMessage(msg('UpdatePostureMessage', 4, u8(2), i64(1))), 'wrong memberCount 4');
  assertProtocolError(() => parseUpdatePostureMessage(msg('ConGenericMessage', 3, u8(2), i64(1))), 'wrong opcode');
  assertInvalidError(() => encodeUpdatePostureMessage({ posture: 256, target: '1' }), 'posture overflow');
  assertInvalidError(() => encodeUpdatePostureMessage({ posture: -1, target: '1' }), 'posture negative');
  assertInvalidError(() => encodeUpdatePostureMessage({ posture: 0, target: '9223372036854775808' }), 'int64 overflow');
});

test('UpdatePvpStatusMessage exact wire order (flags, factionId, target) and round-trip', () => {
  const raw = msg('UpdatePvpStatusMessage', 4, u32(0xdeadbeef), u32(0x12345678), i64('4294967299'));
  const expected = {
    type: 'UpdatePvpStatusMessage',
    flags: 0xdeadbeef,
    factionId: 0x12345678,
    target: '4294967299',
  };
  assert.deepEqual(parseHudMessage(raw), expected);
  assert.deepEqual(parseUpdatePvpStatusMessage(raw), expected);
  assert.deepEqual(Buffer.from(encodeUpdatePvpStatusMessage(expected)), raw);

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseUpdatePvpStatusMessage(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseUpdatePvpStatusMessage(cat(raw, u8(0))), 'trailing');
  assertProtocolError(() => parseUpdatePvpStatusMessage(msg('UpdatePvpStatusMessage', 3, u32(0), u32(0), i64(0))), 'wrong memberCount');
  assertInvalidError(() => encodeUpdatePvpStatusMessage({ flags: 0x100000000, factionId: 0, target: '0' }), 'flags overflow');
});

test('ClientMfdStatusUpdateMessage exact wire order (sceneName, sourceId, Vector xyz) and round-trip', () => {
  const raw = msg(
    'ClientMfdStatusUpdateMessage',
    4,
    ascii('tatooine'),
    i64('9876543210'),
    f32(12.5),
    f32(-34.25),
    f32(56.75),
  );
  const expected = {
    type: 'ClientMfdStatusUpdateMessage',
    sceneName: 'tatooine',
    sourceId: '9876543210',
    worldCoordinates: { x: 12.5, y: -34.25, z: 56.75 },
  };
  assert.deepEqual(parseHudMessage(raw), expected);
  assert.deepEqual(parseClientMfdStatusUpdateMessage(raw), expected);
  assert.deepEqual(Buffer.from(encodeClientMfdStatusUpdateMessage(expected)), raw);

  // Non-finite floats must be rejected on both decode and encode.
  for (const bad of [NaN, Infinity, -Infinity]) {
    const badRaw = msg('ClientMfdStatusUpdateMessage', 4, ascii('naboo'), i64(1), f32(bad), f32(0), f32(0));
    assertProtocolError(() => parseHudMessage(badRaw), `decode ${bad}`);
    assertInvalidError(
      () => encodeClientMfdStatusUpdateMessage({
        sceneName: 'naboo',
        sourceId: '1',
        worldCoordinates: { x: bad, y: 0, z: 0 },
      }),
      `encode ${bad}`,
    );
  }
  // Finite JS double that overflows float32 must be rejected on encode.
  assertInvalidError(
    () => encodeClientMfdStatusUpdateMessage({
      sceneName: 'naboo',
      sourceId: '1',
      worldCoordinates: { x: 1e40, y: 0, z: 0 },
    }),
    'float32 overflow',
  );
  assertInvalidError(
    () => encodeClientMfdStatusUpdateMessage({ sceneName: 'naboo', sourceId: '1' }),
    'missing worldCoordinates',
  );

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseClientMfdStatusUpdateMessage(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseClientMfdStatusUpdateMessage(cat(raw, u8(0))), 'trailing');
  assertProtocolError(() => parseClientMfdStatusUpdateMessage(msg('ClientMfdStatusUpdateMessage', 3, ascii(''), i64(0), f32(0), f32(0), f32(0))), 'wrong memberCount');
});

test('ParametersMessage supports both memberCount=2 (default 40) and memberCount=3', () => {
  const full = msg('ParametersMessage', 3, i32(900), i32(25));
  assert.deepEqual(parseHudMessage(full), {
    type: 'ParametersMessage',
    weatherUpdateInterval: 900,
    entertainerCaptchaPercent: 25,
  });
  assert.deepEqual(
    Buffer.from(encodeParametersMessage({ weatherUpdateInterval: 900, entertainerCaptchaPercent: 25 })),
    full,
  );

  // Legacy packet omits m_entertainerCaptchaPercent, which defaults to 40 in C++.
  const legacy = msg('ParametersMessage', 2, i32(600));
  assert.deepEqual(parseParametersMessage(legacy), {
    type: 'ParametersMessage',
    weatherUpdateInterval: 600,
    entertainerCaptchaPercent: 40,
  });
  assert.deepEqual(
    Buffer.from(encodeParametersMessage({ weatherUpdateInterval: 600 })),
    msg('ParametersMessage', 3, i32(600), i32(40)),
  );

  // Negative signed int32 boundary.
  const neg = encodeParametersMessage({
    weatherUpdateInterval: -2147483648,
    entertainerCaptchaPercent: 2147483647,
  });
  assert.deepEqual(parseParametersMessage(neg), {
    type: 'ParametersMessage',
    weatherUpdateInterval: -2147483648,
    entertainerCaptchaPercent: 2147483647,
  });

  for (let len = 0; len < full.length; len++) {
    assertProtocolError(() => parseParametersMessage(full.subarray(0, len)), `full trunc ${len}`);
  }
  assertProtocolError(() => parseParametersMessage(cat(legacy, i32(40))), 'legacy trailing');
  assertProtocolError(() => parseParametersMessage(msg('ParametersMessage', 1)), 'memberCount=1');
  assertProtocolError(() => parseParametersMessage(msg('ParametersMessage', 4, i32(1), i32(2), i32(3))), 'memberCount=4');
});

test('ClientNotificationBoxMessage exact 8-field wire layout, strict bool, and round-trip', () => {
  const sample = {
    sequenceId: -42,
    player: '5555555555',
    contents: 'Hello \u00e9 \u2605',
    useNotificationIcon: true,
    iconStyle: NOTIFICATION_ICON_STYLES.IS_EXCLAMATION,
    timeout: 12.5,
    channel: NOTIFICATION_CHANNELS.NC_SPECIAL_CANCEL,
    sound: 'sound/ui_notif.snd',
  };
  const raw = msg(
    'ClientNotificationBoxMessage',
    9,
    i32(sample.sequenceId),
    i64(sample.player),
    wide(sample.contents),
    u8(1),
    i32(sample.iconStyle),
    f32(sample.timeout),
    i32(sample.channel),
    ascii(sample.sound),
  );
  assert.deepEqual(parseHudMessage(raw), { type: 'ClientNotificationBoxMessage', ...sample });
  assert.deepEqual(parseClientNotificationBoxMessage(raw), { type: 'ClientNotificationBoxMessage', ...sample });
  assert.deepEqual(Buffer.from(encodeClientNotificationBoxMessage(sample)), raw);

  // Strict bool: values > 1 must be rejected.
  const badBool = Buffer.from(raw);
  const boolOffset = 6 + 4 + 8 + 4 + sample.contents.length * 2;
  badBool[boolOffset] = 2;
  assertProtocolError(() => parseClientNotificationBoxMessage(badBool), 'bool=2');

  // Empty strings and false bool.
  const empty = {
    sequenceId: 0,
    player: '0',
    contents: '',
    useNotificationIcon: false,
    iconStyle: NOTIFICATION_ICON_STYLES.IS_NONE,
    timeout: 0,
    channel: NOTIFICATION_CHANNELS.NC_HELP,
    sound: '',
  };
  assert.deepEqual(parseHudMessage(encodeClientNotificationBoxMessage(empty)), {
    type: 'ClientNotificationBoxMessage',
    ...empty,
  });

  // Non-finite timeout.
  const badTimeout = msg(
    'ClientNotificationBoxMessage',
    9,
    i32(1),
    i64(1),
    wide(''),
    u8(0),
    i32(0),
    f32(NaN),
    i32(0),
    ascii(''),
  );
  assertProtocolError(() => parseClientNotificationBoxMessage(badTimeout), 'NaN timeout');

  // Extended UTF-8 string length prefix (0xffff -> u32 length).
  const longSound = 'a'.repeat(65536);
  const longMsg = encodeClientNotificationBoxMessage({ ...empty, sound: longSound });
  assert.deepEqual(parseClientNotificationBoxMessage(longMsg).sound, longSound);

  // Surrogate pair in Unicode::String (UTF-16LE code units).
  const astro = encodeClientNotificationBoxMessage({ ...empty, contents: 'SWG \u{1F680}' });
  assert.equal(parseClientNotificationBoxMessage(astro).contents, 'SWG \u{1F680}');

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseClientNotificationBoxMessage(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseClientNotificationBoxMessage(cat(raw, u8(0))), 'trailing');
  assertProtocolError(() => parseClientNotificationBoxMessage(msg('ClientNotificationBoxMessage', 8, i32(0))), 'wrong memberCount');
  assertInvalidError(() => encodeClientNotificationBoxMessage({ ...empty, useNotificationIcon: 1 }), 'non-bool');
});

test('ConGenericMessage exact wire order (msg, msgId) and round-trip', () => {
  const raw = msg('ConGenericMessage', 3, ascii('server ok'), u32(77));
  assert.deepEqual(parseHudMessage(raw), { type: 'ConGenericMessage', msg: 'server ok', msgId: 77 });
  assert.deepEqual(parseConGenericMessage(raw), { type: 'ConGenericMessage', msg: 'server ok', msgId: 77 });
  assert.deepEqual(Buffer.from(encodeConGenericMessage({ msg: 'server ok', msgId: 77 })), raw);
  assert.deepEqual(Buffer.from(encodeConGenericMessage({ msg: '' })), msg('ConGenericMessage', 3, ascii(''), u32(0)));

  // Extended length (>= 65535 bytes) round-trip.
  const huge = 'x'.repeat(70000);
  const hugeRaw = encodeConGenericMessage({ msg: huge, msgId: 0xffffffff });
  assert.deepEqual(parseConGenericMessage(hugeRaw), {
    type: 'ConGenericMessage',
    msg: huge,
    msgId: 0xffffffff,
  });

  // Oversized extended length must fail cleanly.
  const bomb = msg('ConGenericMessage', 3, u16(0xffff), u32(0xffffffff));
  assertProtocolError(() => parseConGenericMessage(bomb), 'length bomb');

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseConGenericMessage(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseConGenericMessage(cat(raw, u8(0))), 'trailing');
  assertProtocolError(() => parseConGenericMessage(msg('ConGenericMessage', 2, ascii('x'), u32(0))), 'wrong memberCount');
});

test('ExecuteConsoleCommand exact wire layout and round-trip', () => {
  const raw = msg('ExecuteConsoleCommand', 2, ascii('/dumpScene'));
  assert.deepEqual(parseHudMessage(raw), { type: 'ExecuteConsoleCommand', command: '/dumpScene' });
  assert.deepEqual(parseExecuteConsoleCommand(raw), { type: 'ExecuteConsoleCommand', command: '/dumpScene' });
  assert.deepEqual(Buffer.from(encodeExecuteConsoleCommand({ command: '/dumpScene' })), raw);
  assert.deepEqual(
    parseExecuteConsoleCommand(encodeExecuteConsoleCommand({ command: '' })),
    { type: 'ExecuteConsoleCommand', command: '' },
  );

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseExecuteConsoleCommand(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseExecuteConsoleCommand(cat(raw, u8(0))), 'trailing');
  assertProtocolError(() => parseExecuteConsoleCommand(msg('ExecuteConsoleCommand', 3, ascii('a'))), 'wrong memberCount');
});

test('CM_commPlayer (1015) ObjControllerMessage payload round-trip and truncation', () => {
  assert.equal(HUD_CONTROLLER_MESSAGE_IDS.CM_commPlayer, 1015);
  const payload = cat(i64('123456789012'), wide('Incoming transmission!'));
  const expected = {
    type: 'CM_commPlayer',
    senderId: '123456789012',
    text: 'Incoming transmission!',
  };
  assert.deepEqual(parseHudControllerMessage(1015, payload), expected);
  assert.deepEqual(parseCommPlayerPayload(payload), expected);
  assert.deepEqual(Buffer.from(encodeCommPlayerPayload({ senderId: '123456789012', text: 'Incoming transmission!' })), payload);
  assert.equal(parseHudControllerMessage(9999, payload), undefined);

  for (let len = 0; len < payload.length; len++) {
    assertProtocolError(() => parseCommPlayerPayload(payload.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseCommPlayerPayload(cat(payload, u8(0))), 'trailing');
  assertProtocolError(() => parseCommPlayerPayload(cat(i64(1), u32(0x80000000))), 'wide bomb');
});

test('CM_commandTimer (1096) ObjControllerMessage payload covers flags, groups, timers, and rejects invalid bits', () => {
  assert.equal(HUD_CONTROLLER_MESSAGE_IDS.CM_commandTimer, 1096);

  // Cooldown only.
  const cooldownFlags = 1 << COMMAND_TIMER_FLAGS.F_cooldown;
  const rawCooldown = cat(u8(cooldownFlags), u32(11), u32(0xabcdef01), i32(7), f32(1.5), f32(5.0));
  const parsedCooldown = {
    type: 'CM_commandTimer',
    flags: cooldownFlags,
    sequenceId: 11,
    commandNameCrc: 0xabcdef01,
    cooldownGroup: 7,
    cooldownGroup2: -1,
    timers: {
      cooldown: { current: 1.5, max: 5.0 },
    },
  };
  assert.deepEqual(parseHudControllerMessage(1096, rawCooldown), parsedCooldown);
  assert.deepEqual(Buffer.from(encodeCommandTimerPayload(parsedCooldown)), rawCooldown);

  // All 6 bits set (F_warmup..F_cooldown2) verify exact order from SetupSwgSharedNetworkMessages.cpp:507-529.
  const allFlags = 0x3f;
  const rawAll = cat(
    u8(allFlags),
    u32(99),
    u32(0x01020304),
    i32(10),
    i32(20),
    f32(1), f32(2), // warmup
    f32(3), f32(4), // execute
    f32(5), f32(6), // cooldown
    f32(7), f32(8), // failed
    f32(9), f32(10), // failedRetry
    f32(11), f32(12), // cooldown2
  );
  const parsedAll = parseCommandTimerPayload(rawAll);
  assert.deepEqual(parsedAll, {
    type: 'CM_commandTimer',
    flags: allFlags,
    sequenceId: 99,
    commandNameCrc: 0x01020304,
    cooldownGroup: 10,
    cooldownGroup2: 20,
    timers: {
      warmup: { current: 1, max: 2 },
      execute: { current: 3, max: 4 },
      cooldown: { current: 5, max: 6 },
      failed: { current: 7, max: 8 },
      failedRetry: { current: 9, max: 10 },
      cooldown2: { current: 11, max: 12 },
    },
  });
  assert.deepEqual(Buffer.from(encodeCommandTimerPayload(parsedAll)), rawAll);

  // Zero flags omits cooldown groups and all timers.
  const rawEmpty = cat(u8(0), u32(1), u32(2));
  assert.deepEqual(parseCommandTimerPayload(rawEmpty), {
    type: 'CM_commandTimer',
    flags: 0,
    sequenceId: 1,
    commandNameCrc: 2,
    cooldownGroup: -1,
    cooldownGroup2: -1,
    timers: {},
  });

  // Invalid high flag bits (bit 6 or 7) and non-finite timers.
  assertProtocolError(() => parseCommandTimerPayload(cat(u8(0x40), u32(0), u32(0))), 'flag bit 6');
  assertProtocolError(() => parseCommandTimerPayload(cat(u8(0x80), u32(0), u32(0))), 'flag bit 7');
  assertProtocolError(
    () => parseCommandTimerPayload(cat(u8(cooldownFlags), u32(0), u32(0), i32(1), f32(Infinity), f32(1))),
    'Infinity current',
  );
  for (let len = 0; len < rawAll.length; len++) {
    assertProtocolError(() => parseCommandTimerPayload(rawAll.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseCommandTimerPayload(cat(rawAll, u8(0))), 'trailing');
  assertInvalidError(() => encodeCommandTimerPayload({ flags: 0x40, sequenceId: 0, commandNameCrc: 0 }), 'encode bit 6');
  assertInvalidError(() => encodeCommandTimerPayload({ flags: cooldownFlags, sequenceId: 0, commandNameCrc: 0 }), 'missing timer');
});

test('adversarial fuzzing never leaks unexpected exceptions', () => {
  const rng = makeRng(0x5a17c0de);
  const validPackets = [
    encodeUpdatePostureMessage({ posture: 0, target: '1' }),
    encodeUpdatePvpStatusMessage({ flags: 1, factionId: 2, target: '3' }),
    encodeClientMfdStatusUpdateMessage({ sceneName: 'corellia', sourceId: '4', worldCoordinates: { x: 1, y: 2, z: 3 } }),
    encodeParametersMessage({ weatherUpdateInterval: 300, entertainerCaptchaPercent: 40 }),
    encodeClientNotificationBoxMessage({
      sequenceId: 1,
      player: '5',
      contents: 'hi',
      useNotificationIcon: true,
      iconStyle: 1,
      timeout: 5,
      channel: 0,
      sound: 's',
    }),
    encodeConGenericMessage({ msg: 'ok', msgId: 9 }),
    encodeExecuteConsoleCommand({ command: '/who' }),
  ];

  for (let i = 0; i < 400; i++) {
    let sample;
    if (i < 200) {
      // Mutated valid packet (bit flips, truncations, appends).
      const base = validPackets[i % validPackets.length];
      const copy = Buffer.from(base);
      const flips = 1 + Math.floor(rng() * 3);
      for (let f = 0; f < flips; f++) {
        const idx = 6 + Math.floor(rng() * Math.max(1, copy.length - 6));
        if (idx < copy.length) copy[idx] ^= 1 << Math.floor(rng() * 8);
      }
      const mode = Math.floor(rng() * 3);
      sample =
        mode === 0
          ? copy.subarray(0, Math.floor(rng() * (copy.length + 1)))
          : mode === 1
            ? cat(copy, Buffer.alloc(1 + Math.floor(rng() * 8)))
            : copy;
    } else {
      // Pure random bytes, occasionally prefixed with a valid HUD opcode.
      const len = Math.floor(rng() * 64);
      sample = Buffer.from(Array.from({ length: len }, () => Math.floor(rng() * 256)));
      if (len >= 6 && rng() < 0.7) {
        const name = HUD_MESSAGE_NAMES[Math.floor(rng() * HUD_MESSAGE_NAMES.length)];
        sample.writeUInt32LE(opcode(name), 2);
      }
    }

    try {
      const parsed = parseHudMessage(sample);
      if (parsed !== undefined) {
        assert.ok(HUD_MESSAGE_NAMES.includes(parsed.type));
      }
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `Unexpected error: ${err}`);
    }
  }
});
