import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode } from '../lib/login.js';
import { parseWorld } from '../lib/world-messages.js';

const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const f32 = n => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const i64 = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const str = s => Buffer.concat([u16(Buffer.byteLength(s)), Buffer.from(s)]);
const msg = (name, ...fields) => Buffer.concat([u16(fields.length + 1), u32(opcode(name)), ...fields]);
const actor = { id: '42' };

test('CmdStartScene trailing template, game time and server epoch stay separate clocks', () => {
  const head = [Buffer.of(0), i64(42), str('terrain/corellia.trn'), f32(1), f32(2), f32(3), f32(0.5)];
  assert.deepEqual(parseWorld(msg('CmdStartScene', ...head), actor),
    { type:'scene', scene:'terrain/corellia.trn', position:[1,2,3], yaw:0.5 });
  const full = parseWorld(msg('CmdStartScene', ...head, str('object/creature/player/shared_human_male.iff'), i64(123456789012), i32(1766300000)), actor);
  assert.equal(full.timeSeconds, 123456789012);
  assert.equal(full.serverEpoch, 1766300000);
  assert.equal(full.template, 'object/creature/player/shared_human_male.iff');
});

test('ServerTimeMessage, ServerWeatherMessage and ServerNowEpochTime follow the native archives', () => {
  assert.deepEqual(parseWorld(msg('ServerTimeMessage', i64(98765)), actor), { type:'serverTime', timeSeconds:98765 });
  assert.deepEqual(parseWorld(msg('ServerWeatherMessage', i32(3), f32(0.5), f32(0), f32(-0.25)), actor),
    { type:'weather', index:3, wind:[0.5, 0, -0.25] });
  assert.deepEqual(parseWorld(msg('ServerNowEpochTime', i32(1766300001)), actor), { type:'serverEpoch', epoch:1766300001 });
});
