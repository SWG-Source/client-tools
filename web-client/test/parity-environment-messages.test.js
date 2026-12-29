import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, Reader, opcode } from '../lib/login.js';
import {
  ENVIRONMENT_MESSAGE_NAMES,
  ENVIRONMENT_OPCODES,
  encodeServerNowEpochTime,
  encodeServerTimeMessage,
  encodeServerWeatherMessage,
  parseEnvironmentMessage,
  parseServerNowEpochTime,
  parseServerTimeMessage,
  parseServerWeatherMessage,
} from '../lib/parity/environment-messages.js';

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    `Expected LoginError('protocol') for ${label}`,
  );
}

function assertInvalidError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'invalid',
    `Expected LoginError('invalid') for ${label}`,
  );
}

// Mirrors lib/world-messages.js:380-383 exact decode behavior to verify byte-for-byte interop.
function parseLikeWorldMessages(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = new Reader(buf);
  r.u16();
  const cmd = r.u32();
  if (cmd === opcode('ServerTimeMessage')) {
    return { type: 'serverTime', timeSeconds: Number(r.take(8).readBigInt64LE()) };
  }
  if (cmd === opcode('ServerWeatherMessage')) {
    return { type: 'weather', index: r.int(), wind: [r.float(), r.float(), r.float()] };
  }
  if (cmd === opcode('ServerNowEpochTime')) {
    return { type: 'serverEpoch', epoch: r.int() };
  }
  return undefined;
}

test('ENVIRONMENT_MESSAGE_NAMES and opcodes match expected names', () => {
  assert.deepEqual(ENVIRONMENT_MESSAGE_NAMES, [
    'ServerTimeMessage',
    'ServerWeatherMessage',
    'ServerNowEpochTime',
  ]);
  for (const name of ENVIRONMENT_MESSAGE_NAMES) {
    assert.equal(ENVIRONMENT_OPCODES[name], opcode(name));
  }
});

test('all 3 environment messages round-trip accurately via encoder, parser, dispatcher, and world-messages layout', () => {
  const timePkt = encodeServerTimeMessage({ timeSeconds: '1700000000' });
  assert.equal(timePkt.byteLength, 14);
  assert.deepEqual(parseServerTimeMessage(Buffer.from(timePkt)), {
    type: 'ServerTimeMessage',
    timeSeconds: '1700000000',
  });
  assert.deepEqual(parseEnvironmentMessage(Buffer.from(timePkt)), {
    type: 'ServerTimeMessage',
    timeSeconds: '1700000000',
  });
  assert.deepEqual(parseLikeWorldMessages(timePkt), {
    type: 'serverTime',
    timeSeconds: 1700000000,
  });

  // Negative & large int64 boundaries
  const maxTime = encodeServerTimeMessage(9223372036854775807n);
  assert.equal(parseServerTimeMessage(Buffer.from(maxTime)).timeSeconds, '9223372036854775807');
  const minTime = encodeServerTimeMessage('-9223372036854775808');
  assert.equal(parseServerTimeMessage(Buffer.from(minTime)).timeSeconds, '-9223372036854775808');

  const weatherPkt = encodeServerWeatherMessage({
    index: 3,
    windVelocity: { x: 1.5, y: -0.25, z: 4.0 },
  });
  assert.equal(weatherPkt.byteLength, 22);
  const weather = parseServerWeatherMessage(Buffer.from(weatherPkt));
  assert.deepEqual(weather, {
    type: 'ServerWeatherMessage',
    index: 3,
    windVelocity: { x: 1.5, y: -0.25, z: 4.0 },
  });
  assert.deepEqual(parseEnvironmentMessage(Buffer.from(weatherPkt)), weather);
  assert.deepEqual(parseLikeWorldMessages(weatherPkt), {
    type: 'weather',
    index: 3,
    wind: [1.5, -0.25, 4.0],
  });

  const epochPkt = encodeServerNowEpochTime({ epoch: 1734809600 });
  assert.equal(epochPkt.byteLength, 10);
  const epoch = parseServerNowEpochTime(Buffer.from(epochPkt));
  assert.deepEqual(epoch, { type: 'ServerNowEpochTime', epoch: 1734809600 });
  assert.deepEqual(parseEnvironmentMessage(Buffer.from(epochPkt)), epoch);
  assert.deepEqual(parseLikeWorldMessages(epochPkt), {
    type: 'serverEpoch',
    epoch: 1734809600,
  });

  // Negative epoch supported (signed int32)
  assert.equal(parseServerNowEpochTime(Buffer.from(encodeServerNowEpochTime(-1))).epoch, -1);
});

test('strict validation rejects truncation, trailing bytes, bad memberCount, non-finite floats, and overflows', () => {
  const cases = [
    { name: 'ServerTimeMessage', pkt: encodeServerTimeMessage('42'), parse: parseServerTimeMessage },
    {
      name: 'ServerWeatherMessage',
      pkt: encodeServerWeatherMessage({ index: 1, windVelocity: { x: 0, y: 0, z: 0 } }),
      parse: parseServerWeatherMessage,
    },
    { name: 'ServerNowEpochTime', pkt: encodeServerNowEpochTime(99), parse: parseServerNowEpochTime },
  ];

  for (const c of cases) {
    const buf = Buffer.from(c.pkt);
    for (let len = 0; len < buf.length; len += 1) {
      assertProtocolError(() => c.parse(buf.subarray(0, len)), `${c.name} trunc ${len}`);
    }
    assertProtocolError(() => c.parse(Buffer.concat([buf, Buffer.of(0)])), `${c.name} trailing byte`);

    const badMembers = Buffer.from(buf);
    badMembers.writeUInt16LE(badMembers.readUInt16LE(0) + 1, 0);
    assertProtocolError(() => c.parse(badMembers), `${c.name} bad memberCount`);

    const badOpcode = Buffer.from(buf);
    badOpcode.writeUInt32LE((badOpcode.readUInt32LE(2) ^ 1) >>> 0, 2);
    assertProtocolError(() => c.parse(badOpcode), `${c.name} bad opcode`);
  }

  // Unknown opcode returns undefined
  const unknown = Buffer.alloc(6);
  unknown.writeUInt16LE(1, 0);
  unknown.writeUInt32LE(opcode('NotAnEnvMessage'), 2);
  assert.equal(parseEnvironmentMessage(unknown), undefined);

  // NaN/Infinity float32 on wire rejected
  const badWind = Buffer.from(encodeServerWeatherMessage({ index: 0, windVelocity: { x: 0, y: 0, z: 0 } }));
  badWind.writeFloatLE(Infinity, 10);
  assertProtocolError(() => parseServerWeatherMessage(badWind), 'ServerWeatherMessage Infinity wind.x');

  // Encoder bounds checks including float32 overflow (1e40)
  assertInvalidError(() => encodeServerTimeMessage('9223372036854775808'), 'int64 overflow');
  assertInvalidError(() => encodeServerTimeMessage(1.5), 'non-integer timeSeconds');
  assertInvalidError(() => encodeServerNowEpochTime(0x80000000), 'int32 overflow epoch');
  assertInvalidError(() => encodeServerWeatherMessage({ index: 0, windVelocity: { x: 1e40, y: 0, z: 0 } }), 'float32 overflow');
  assertInvalidError(() => encodeServerWeatherMessage({ index: 0, windVelocity: { x: NaN, y: 0, z: 0 } }), 'NaN wind');
  assertInvalidError(() => encodeServerWeatherMessage({ index: 0 }), 'missing windVelocity');
});
