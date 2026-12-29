import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  animation,
  characterModel,
  customizationNames,
  layeredParts,
  paletteColor,
  skeleton,
  skinParts,
} from '../lib/characters.js';
import { GameFiles, installationFolder, listFolders } from '../lib/game-files.js';
import { originalActorBasis, originalActorInfo, originalEnvironmentNormals } from '../lib/original-actor.js';
import { propFrame, skinFrame } from '../lib/tangent-frame.js';
import { opcode } from '../lib/login.js';
import {
  authenticate,
  commandLine,
  compose,
  customization,
  movement,
  pageResponse,
  parseWorld,
  placeStructure,
} from '../lib/world-messages.js';

const cat = (...parts) => Buffer.concat(parts.map(p => typeof p === 'string' ? Buffer.from(p) : p));
const u32le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const i32le = n => { const b = Buffer.alloc(4); b.writeInt32LE(n | 0); return b; };
const u16le = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const f32le = (...vals) => {
  const b = Buffer.alloc(vals.length * 4);
  vals.forEach((v, i) => b.writeFloatLE(v, i * 4));
  return b;
};
const chunk = (tag, ...parts) => {
  const payload = cat(...parts);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  return cat(tag, len, payload);
};
const form = (tag, ...parts) => chunk('FORM', tag, ...parts);

/** Wrap a Buffer in a plain Uint8Array view with a non-zero byteOffset and trailing poison bytes. */
function offsetView(buf, prefix = 13, suffix = 7) {
  const backing = new Uint8Array(prefix + buf.length + suffix);
  backing.fill(0xaa);
  backing.set(buf, prefix);
  return backing.subarray(prefix, prefix + buf.length);
}

/** Fake object mimicking a Buffer/Uint8Array with a buffer property. */
const fakeBuf = {
  buffer: new ArrayBuffer(64),
  byteOffset: 0,
  byteLength: 64,
  length: 64,
  toString() { return 'RIFF'; },
  includes() { return true; },
  readUInt32BE() { return 0; },
  readUInt32LE() { return 1; },
  readUInt16LE() { return 1; },
  readFloatLE() { return 1; },
  readUIntBE() { return 0; },
};

function makeSkeleton(name = 'root') {
  const q = f32le(1, 0, 0, 0);
  return form('SKTM', form('0002',
    chunk('NAME', name + '\0'),
    chunk('PRNT', i32le(-1)),
    chunk('BPTR', f32le(1, 2, 3)),
    chunk('BPRO', q),
    chunk('RPRE', q),
    chunk('RPST', q),
  ));
}

function makePalette() {
  return cat('RIFF', u32le(24), 'PAL data', u32le(12), Buffer.of(0, 3, 2, 0, 0x12, 0x34, 0x56, 0, 0xaa, 0xbb, 0xcc, 0));
}

function makeCkat({ fps = 30, frames = 10, truncatedInfo = false, badXfin = false } = {}) {
  const info = truncatedInfo ? Buffer.alloc(3) : cat(f32le(fps), u16le(frames));
  const xfin = badXfin
    ? Buffer.from('root') // no NUL terminator
    : cat('root\0', Buffer.of(0), u16le(0), Buffer.of(0), u16le(0), u16le(0), u16le(0));
  const srot = cat(Buffer.of(254, 254, 254), u32le(0));
  const strn = f32le(0, 0, 0);
  return form('CKAT', form('0001',
    chunk('INFO', info),
    chunk('XFIN', xfin),
    chunk('SROT', srot),
    chunk('STRN', strn),
    chunk('LOCT', f32le(2.5)),
  ));
}

// ---------------------------------------------------------------------------
// 1. lib/characters.js
// ---------------------------------------------------------------------------
test('characters: accepts plain Uint8Array views with byteOffset and rejects fake buffers', () => {
  const skel = makeSkeleton();
  const parsedBuf = skeleton(skel);
  const parsedView = skeleton(offsetView(skel));
  assert.deepEqual(parsedView, parsedBuf);
  assert.equal(parsedBuf.length, 1);
  assert.deepEqual(skeleton(fakeBuf), []);
  assert.deepEqual(skeleton(null), []);
  assert.deepEqual(skeleton(Symbol('bad')), []);

  const pal = makePalette();
  assert.equal(paletteColor(pal, 0), 0x123456);
  assert.equal(paletteColor(offsetView(pal), 0), 0x123456);
  assert.equal(paletteColor(fakeBuf, 0), undefined);
  assert.equal(paletteColor(Buffer.from('RIFF1234PAL data'), 0), undefined);
  assert.equal(paletteColor(pal, NaN), undefined);
  assert.equal(paletteColor(pal, -1), undefined);
  assert.equal(paletteColor(pal, 1.5), undefined);

  const ckat = makeCkat();
  const joints = [{ name: 'root' }];
  assert.deepEqual(animation(offsetView(ckat), joints), animation(ckat, joints));
  assert.equal(animation(fakeBuf, joints), undefined);
  assert.equal(animation(Buffer.alloc(4), joints), undefined);
  assert.equal(animation(ckat, null), undefined);
  assert.equal(animation(makeCkat({ fps: 0 }), joints), undefined);
  assert.equal(animation(makeCkat({ fps: NaN }), joints), undefined);
  assert.equal(animation(makeCkat({ fps: Infinity }), joints), undefined);
  assert.equal(animation(makeCkat({ truncatedInfo: true }), joints), undefined);
  assert.equal(animation(makeCkat({ badXfin: true }), joints), undefined);
});

test('characters: truncated SKTM chunks, bad skin/zones, Symbol template, and prototype keys', () => {
  const truncSkel = form('SKTM', form('0002',
    chunk('NAME', 'a\0b\0'),
    chunk('PRNT', i32le(-1)), // too short for 2 bones
    chunk('BPTR', f32le(0, 0, 0)),
    chunk('BPRO', f32le(1, 0, 0, 0)),
    chunk('RPRE', f32le(1, 0, 0, 0)),
    chunk('RPST', f32le(1, 0, 0, 0)),
  ));
  assert.deepEqual(skeleton(truncSkel), []);

  // Customization table containing prototype keys must not pollute Object.prototype
  const custData = form('CUST', chunk('DATA',
    cat(u16le(1), '__proto__\0', u16le(2), 'constructor\0', u16le(3), 'toString\0'),
  ));
  const names = customizationNames(offsetView(custData));
  assert.equal(names.get(1), '__proto__');
  assert.equal(customizationNames(fakeBuf).size, 0);
  assert.deepEqual(skinParts(fakeBuf, () => 'x'), []);
  assert.deepEqual(layeredParts([], () => 'x', []), []);

  // Truncated OZC/ZTO and ITL in skinParts should not throw RangeError
  const badMesh = form('SKMG', form('0004',
    chunk('INFO', Buffer.alloc(44)),
    chunk('POSN', f32le(0, 0, 0)),
    chunk('OZN ', 'chest\0'),
    chunk('OZC ', Buffer.of(1)), // truncated count
    chunk('ZTO ', Buffer.of(0)), // odd length
    form('PSDT',
      chunk('NAME', 'shader/test.sht\0'),
      chunk('PIDX', Buffer.of(1, 2)), // < 4 bytes
      chunk('TCSD', f32le(0, 0)),
      chunk('ITL ', Buffer.of(1)), // < 4 bytes
    ),
  ));
  assert.deepEqual(skinParts(offsetView(badMesh), () => 't'), []);

  // Symbol template must not throw TypeError in characterModel fallback regex
  assert.equal(characterModel(() => undefined, () => 't', Symbol('tpl')), undefined);
  assert.equal(characterModel(() => undefined, () => 't', null, 'not-an-array'), undefined);
  assert.equal(({}).polluted, undefined);
});

// ---------------------------------------------------------------------------
// 2. lib/original-actor.js
// ---------------------------------------------------------------------------
test('original-actor: rejects fake buffers, null inputs, and supports Uint8Array views', () => {
  assert.equal(originalActorInfo(fakeBuf, () => undefined, () => 'k'), undefined);
  assert.equal(originalActorInfo(Buffer.alloc(8), null, () => 'k'), undefined);
  assert.equal(originalEnvironmentNormals(null, null, 1), undefined);
  assert.equal(originalActorBasis(null, null, 1), undefined);
  assert.equal(originalEnvironmentNormals({ NORM: fakeBuf }, { NIDX: fakeBuf }, 1), undefined);
  assert.equal(originalActorBasis({ NORM: fakeBuf, DOT3: fakeBuf }, { NIDX: fakeBuf, DOT3: fakeBuf, TXCI: fakeBuf }, 1), undefined);

  const norm = f32le(0, 0, 1);
  const nidx = u32le(0);
  const resBuf = originalEnvironmentNormals({ NORM: norm }, { NIDX: nidx }, 1);
  const resView = originalEnvironmentNormals({ NORM: offsetView(norm) }, { NIDX: offsetView(nidx) }, 1);
  assert.equal(resView, resBuf);
  assert.ok(typeof resBuf === 'string' && resBuf.length > 0);
  assert.equal(originalEnvironmentNormals({ NORM: norm }, { NIDX: nidx }, 0), undefined);
  assert.equal(originalEnvironmentNormals({ NORM: norm }, { NIDX: nidx }, NaN), undefined);

  const fields = {
    NORM: f32le(0, 0, 1),
    DOT3: cat(u32le(2), f32le(1, 0, 0, 1, 0, 1e-6, 0, -1)),
  };
  const section = { NIDX: u32le(0).subarray(), DOT3: u32le(0), TXCI: cat(u32le(1), u32le(2)) };
  const s2 = { NIDX: cat(u32le(0), u32le(0)), DOT3: cat(u32le(0), u32le(1)), TXCI: cat(u32le(1), u32le(2)) };
  assert.equal(
    originalActorBasis(
      { NORM: offsetView(fields.NORM), DOT3: offsetView(fields.DOT3) },
      { NIDX: offsetView(s2.NIDX), DOT3: offsetView(s2.DOT3), TXCI: offsetView(s2.TXCI) },
      2,
    ),
    originalActorBasis(fields, s2, 2),
  );
  assert.equal(originalActorBasis(fields, section, 0), undefined);
});

// ---------------------------------------------------------------------------
// 6. lib/tangent-frame.js
// ---------------------------------------------------------------------------
test('tangent-frame: guards count=0/NaN/Inf/huge, fake buffers, null fields, and malformed IFF', () => {

  const goodStatic = cat(f32le(0, 0, 0, 0, 0, 1), u32le(0xffffffff), f32le(0, 0, 1, 0, 0, 1));

  assert.equal(skinFrame(null, null, 1), undefined);
  assert.equal(skinFrame({ NORM: Buffer.alloc(0), DOT3: u32le(0) }, { NIDX: Buffer.alloc(0), DOT3: Buffer.alloc(0), TXCI: cat(u32le(1), u32le(2)) }, 0), undefined);
  const f = { NORM: f32le(0, 0, 1), DOT3: cat(u32le(1), f32le(1, 0, 0, 1)) };
  const s = { NIDX: u32le(0), DOT3: u32le(0), TXCI: cat(u32le(1), u32le(2)) };
  assert.equal(
    skinFrame({ NORM: offsetView(f.NORM), DOT3: offsetView(f.DOT3) }, { NIDX: offsetView(s.NIDX), DOT3: offsetView(s.DOT3), TXCI: offsetView(s.TXCI) }, 1),
    skinFrame(f, s, 1),
  );
  assert.equal(skinFrame({ NORM: fakeBuf, DOT3: fakeBuf }, s, 1), undefined);

  const prop = f32le(0, 0, 0, 0, 0, 1, 0, 0);
  assert.equal(propFrame(offsetView(prop), 1, false), propFrame(prop, 1, false));
  assert.equal(propFrame(fakeBuf, 1, false), undefined);
  assert.equal(propFrame(Buffer.alloc(0), 0, false), undefined);
  assert.equal(propFrame(prop, 1.5, false), undefined);
  assert.equal(propFrame(prop, 1e9, false), undefined);
});

// ---------------------------------------------------------------------------
// 7. lib/world-messages.js
// ---------------------------------------------------------------------------
test('world-messages: rejects null-proto/Symbol/oversized inputs, fake buffers, and supports Uint8Array views', () => {
  const tok = Buffer.from('token-data');
  assert.deepEqual(authenticate(offsetView(tok)), authenticate(tok));
  assert.throws(() => authenticate(fakeBuf), { code: 'protocol' });

  const nullProto = Object.create(null);
  assert.throws(() => commandLine('1', 1, '/say hi', nullProto), { code: 'target' });
  assert.throws(() => commandLine('1', 1, '/a ' + 'x'.repeat(2000)), { code: 'invalidMessage' });
  assert.throws(() => commandLine('1', 1, '/say\x7fhi'), { code: 'invalidMessage' });
  assert.throws(() => commandLine('1', 1, '/say hi', Symbol('t')), { code: 'target' });
  assert.throws(() => commandLine('1', -1, '/say hi'), { code: 'invalidMessage' });
  assert.throws(() => commandLine('1', NaN, '/say hi'), { code: 'invalidMessage' });

  assert.throws(() => placeStructure('1', 1, nullProto, 0, 0, 0), { code: 'invalidMessage' });
  assert.throws(() => placeStructure('1', 1, Symbol('d'), 0, 0, 0), { code: 'invalidMessage' });
  assert.throws(() => placeStructure('1', 1, 1.5, 0, 0, 0), { code: 'invalidMessage' });

  assert.throws(() => compose('1', 1, null), { code: 'invalidMessage' });
  assert.throws(() => compose('1', 1, 'say'), { code: 'invalidMessage' });
  assert.throws(() => pageResponse(1, 0, null), { code: 'invalidMessage' });
  assert.throws(() => pageResponse(1, -1, []), { code: 'invalidMessage' });
  assert.throws(() => pageResponse(1, NaN, []), { code: 'invalidMessage' });
  assert.throws(() => pageResponse(1, 0, [Symbol('v')]), { code: 'invalidMessage' });
  assert.throws(() => pageResponse(1, 0, new Array(65).fill('a')), { code: 'invalidMessage' });

  assert.throws(() => movement('1', 1, 0, null, 0), { code: 'invalidMessage' });
  assert.throws(() => movement('1', 1, 0, { position: [NaN, 0, 0], yaw: 0 }, 0), { code: 'invalidMessage' });
  assert.throws(() => movement('1', 1, 0, { position: [0, 0, 0], yaw: Infinity }, 0), { code: 'invalidMessage' });
  assert.throws(() => movement('1', 1, 0, { position: [0, 0, 0], yaw: 0 }, NaN), { code: 'invalidMessage' });

  assert.equal(customization(fakeBuf), undefined);
  assert.throws(() => parseWorld(fakeBuf, { id: '1' }), { code: 'protocol' });
  // Valid minimal CmdStartScene and ObjControllerMessage with null character must not throw raw TypeError
  const startScene = cat(u16le(1), u32le(opcode('CmdStartScene')), Buffer.of(0), Buffer.alloc(8), u16le(1), 't');
  assert.throws(() => parseWorld(offsetView(startScene), null), { code: 'character' });
  const ctrl = cat(u16le(1), u32le(opcode('ObjControllerMessage')), u32le(0), u32le(244), Buffer.alloc(8), u32le(0));
  assert.equal(parseWorld(offsetView(ctrl), null), undefined);
});

// ---------------------------------------------------------------------------
// 8. lib/game-files.js
// ---------------------------------------------------------------------------
test('game-files: guards oversized/proto-polluted config, non-string paths, DEL char, and close races', async t => {
  assert.equal(installationFolder('C:\\Games\\SWG\x7f'), undefined);

  const dir = mkdtempSync(join(tmpdir(), 'f5-506-gf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'game-folders.json');

  // Oversized config file rejected as settings error
  writeFileSync(file, JSON.stringify({ client: 'x'.repeat(70000) }));
  const big = new GameFiles({ file, client: '' });
  t.after(() => big.close());
  assert.equal((await big.status()).issue, 'settings');

  // Non-string folder path passed to choose() must return 'folder', not throw TypeError
  writeFileSync(file, JSON.stringify({ edition: 'historical', __proto__: { polluted: true } }));
  const gf = new GameFiles({ file, client: '', pick: () => 12345 });
  t.after(() => gf.close());
  assert.equal((await gf.choose(undefined, 123)).issue, 'folder');
  assert.equal((await gf.choose(undefined, Symbol('p'))).issue, 'folder');
  assert.equal((await gf.choose()).issue, 'picker');
  assert.equal(({}).polluted, undefined);

  // Close race: calling close() before returning from async picker must not resurrect state
  const pickEntered = Promise.withResolvers();
  const pickGate = Promise.withResolvers();
  const raceGf = new GameFiles({
    file,
    client: '',
    pick: () => {
      pickEntered.resolve();
      return pickGate.promise;
    },
  });
  t.after(() => raceGf.close());
  const pending = raceGf.choose();
  await pickEntered.promise;
  raceGf.close();
  pickGate.resolve(dir);
  const res = await pending;
  assert.equal(res.ready, false);
  assert.equal(raceGf.assets, undefined);

  // listFolders rejects missing/Symbol cleanly
  assert.equal((await listFolders(Symbol('d'))).issue, 'folder');
});
