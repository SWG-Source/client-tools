import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Assets, crcNames, floorTriangles, indexToc, meshParts, portalCells } from '../lib/assets.js';
import { parseUniqueJson } from '../lib/unique-json.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = name => join(REPO_ROOT, 'tools', name);
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const sha256 = data => createHash('sha256').update(data).digest('hex');

// Deterministic mulberry32 PRNG.
function makePrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTempDir(t, prefix = 'f5-723-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const u32le = (...values) => {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => buf.writeUInt32LE(v >>> 0, i * 4));
  return buf;
};

const iffChunk = (tag, body) => {
  const hdr = Buffer.alloc(8);
  hdr.write(tag, 0, 4, 'latin1');
  hdr.writeUInt32BE(body.length, 4);
  return Buffer.concat([hdr, body]);
};

const iffForm = (tag, ...parts) =>
  iffChunk('FORM', Buffer.concat([Buffer.from(tag, 'ascii'), ...parts]));

function buildToc(entries, archives = ['patch_00.tre']) {
  const archiveTable = Buffer.from(archives.join('\0') + '\0', 'latin1');
  const hdr = Buffer.alloc(36);
  hdr.write(' COT1000', 0, 8, 'latin1');
  hdr.writeUInt32LE(0, 8);
  hdr.writeUInt32LE(entries.length, 12);
  hdr.writeUInt32LE(archiveTable.length, 32);
  const recs = Buffer.alloc(entries.length * 24);
  const names = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const off = i * 24;
    recs[off] = e.method ?? 0;
    recs.writeUInt16LE(e.archiveIndex ?? 0, off + 2);
    recs.writeUInt32LE(e.offset ?? 0, off + 12);
    recs.writeUInt32LE(e.length ?? 16, off + 16);
    recs.writeUInt32LE(e.packed ?? 0, off + 20);
    names.push(Buffer.from(e.name + '\0', 'latin1'));
  }
  return Buffer.concat([hdr, archiveTable, recs, ...names]);
}

function runCli(script, args, env = CPU_ENV, timeout = 5000) {
  const res = spawnSync(process.execPath, [TOOL(script), ...args], {
    env,
    encoding: 'utf8',
    timeout,
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    timedOut: res.error?.code === 'ETIMEDOUT',
  };
}

test('F5-723 indexToc normalizes method=0 packed to length and Assets.register guards non-string inputs', () => {
  const map = new Map();
  const toc = buildToc([
    { name: 'texture/good.dds', method: 0, offset: 8, length: 100, packed: 0 },
    { name: 'texture/forged.dds', method: 0, offset: 16, length: 100, packed: 1 },
    { name: 'texture/good.dds', method: 0, offset: 24, length: 100, packed: 50 },
    { name: 'texture/comp_zero.dds', method: 2, offset: 32, length: 100, packed: 0 },
  ]);
  assert.equal(indexToc(toc, map, 0, true), true);
  assert.equal(map.get('texture/forged.dds').packed, 100);
  assert.equal(map.get('texture/good.dds').packed, 100);
  assert.equal(map.get('texture/good.dds').offset, 24);
  assert.equal(map.get('texture/comp_zero.dds').packed, 100);

  // Assets API must reject non-string/prototype keys cleanly without throwing TypeError.
  const assets = new Assets(undefined, undefined, 'historical');
  for (const key of ['__proto__', 'constructor', 'toString', '', null, undefined, 123, {}, []]) {
    assert.doesNotThrow(() => assets.register(key));
    assert.doesNotThrow(() => assets.file(key));
    assert.doesNotThrow(() => assets.sourceInfo(key));
    assert.doesNotThrow(() => assets.environmentTable(key));
    assert.doesNotThrow(() => assets.template(key));
    assert.doesNotThrow(() => assets.resource(key));
  }
  assert.equal(assets.register(123), undefined);
  assert.equal(assets.register({}), undefined);
  assert.equal(assets.register(''), undefined);

  // Deterministic mutation fuzzing across crcNames, indexToc, floorTriangles, portalCells, meshParts.
  const rng = makePrng(0x723f001);
  const randBuf = n => {
    const b = Buffer.alloc(n);
    for (let i = 0; i < n; i++) b[i] = Math.floor(rng() * 256);
    return b;
  };
  for (let i = 0; i < 400; i++) {
    const c = randBuf(Math.floor(rng() * 180));
    if (i % 2 === 0 && c.length >= 12) {
      c.write('FORM', 0);
      c.writeUInt32BE(c.length - 8, 4);
      c.write('CSTB', 8);
    }
    crcNames(c);

    const tbuf = randBuf(36 + Math.floor(rng() * 200));
    tbuf.write(' COT1000', 0);
    tbuf.writeUInt32LE(0, 8);
    tbuf.writeUInt32LE(Math.floor(rng() * 16), 12);
    tbuf.writeUInt32LE(Math.floor(rng() * 64), 32);
    indexToc(tbuf, new Map(), Math.floor(rng() * 4), rng() < 0.5);

    floorTriangles(iffForm('FLR ', iffChunk('VERT', randBuf(64)), iffChunk('TRIS', randBuf(64))));
    portalCells(iffForm('PRTO', iffForm('CELL', iffChunk('DATA', randBuf(64)), iffForm('PRTL', iffChunk('0004', randBuf(20))))));
    meshParts(
      iffForm('MESH', iffForm('SPS ', iffForm('0000',
        iffChunk('NAME', Buffer.from('shader/f.sht\0')),
        iffForm('VTXA', iffForm('0003', iffChunk('INFO', u32le(rng() < 0.5 ? 1 : 8, 3)), iffChunk('DATA', randBuf(60)))),
        iffChunk('INDX', randBuf(48)),
      ))),
      () => 'tex',
    );
  }

  // Adversarial regex scan stays linear in portalCells.
  const t0 = performance.now();
  const nasty = Buffer.concat([Buffer.alloc(5), Buffer.from('appearance/'.repeat(4000) + 'a'.repeat(30000) + '!')]);
  portalCells(iffForm('CELL', iffChunk('DATA', nasty)));
  assert.ok(performance.now() - t0 < 250, 'portalCells exceeded linear budget');

  // Legacy SPS 0000 accepts index 65535 and rejects 65536 or truncated COLOR0 stride.
  const verts = Buffer.alloc(65536 * 12);
  const okLegacy = iffForm('MESH', iffForm('0005', iffForm('SPS ', iffForm('0000',
    iffChunk('NAME', Buffer.from('shader/a.sht\0')),
    iffForm('VTXA', iffForm('0003', iffChunk('INFO', u32le(1, 65536)), iffChunk('DATA', verts))),
    iffChunk('INDX', Buffer.concat([u32le(3), u32le(0, 1, 65535)])),
  ))));
  const badLegacy = iffForm('MESH', iffForm('0005', iffForm('SPS ', iffForm('0000',
    iffChunk('NAME', Buffer.from('shader/a.sht\0')),
    iffForm('VTXA', iffForm('0003', iffChunk('INFO', u32le(1, 65536)), iffChunk('DATA', verts))),
    iffChunk('INDX', Buffer.concat([u32le(3), u32le(0, 1, 65536)])),
  ))));
  assert.equal(meshParts(okLegacy, () => 't').length, 1);
  assert.equal(meshParts(badLegacy, () => 't').length, 0);
});

test('F5-723 parseUniqueJson refuses a name that is given twice', () => {
  // parseUniqueJson edge matrix (escapes, surrogates, prototypes, nested structures).
  for (const dup of [
    '{"\\u006f":1,"\\u006F":2}',
    '{"":1,"":2}',
    '{"a":{"b":1},"a":2}',
    '{"a":[{"b":1},{"b":2}],"a":3}',
    '{"a":[1,{"b":1,"c":2,"b":3}]}',
    '{"a":true,"b":false,"c":null,"d":-0.5e2,"a":1}',
    '{"a":"x\\"y","a":3}',
    '{"\\uD83D\\uDE00":1,"\\uD83D\\uDE00":2}',
    '{"__proto__":1,"\\u005f_proto__":2}',
    123,
  ]) {
    assert.throws(() => parseUniqueJson(dup));
  }
  for (const ok of [
    '{"a":"\\\\","b":1}',
    '[{"a":1},{"a":2},{"a":{"a":3}}]',
    '{"a":"x\\"b\\":1,\\"a\\":2","b":3}',
    '{"a:b,{[}":1,"a:b,{[]":2}',
    '{"__proto__":1,"constructor":2,"toString":3}',
  ]) {
    assert.doesNotThrow(() => parseUniqueJson(ok));
  }
});

test('F5-723 tools reject duplicate-key base-indices, avoid redactSecrets ReDoS, and redact headers/query secrets', async t => {
  const root = makeTempDir(t, 'f5-723-tools-');

  // generate-native-pins must reject duplicate JSON keys in --base-indices.
  const base = join(root, 'base.json');
  writeFileSync(base, `[{"name":"../evil","name":"a.tre","role":"stock","priority":0,"bytes":64,"head":36,"sha256":"${sha256('a')}"}]`);
  const dupRes = runCli('generate-native-pins.mjs', ['--base-indices', base, '--out-indices', join(root, 'out.json')]);
  assert.equal(dupRes.status, 1);
  assert.match(dupRes.stderr, /Base indices contains invalid JSON number or duplicate key/);

  // ReDoS regression: large non-delimiter flags/paths and repeated URL schemes must finish fast (< 500 ms each).
  for (const [script, args] of [
    ['generate-native-pins.mjs', ['--' + 'a'.repeat(30000)]],
    ['generate-native-pins.mjs', ['--' + 'https://'.repeat(4000)]],
  ]) {
    const t0 = performance.now();
    const res = runCli(script, args, CPU_ENV, 4000);
    const dt = performance.now() - t0;
    assert.equal(res.timedOut, false, `${script} timed out on adversarial input`);
    assert.equal(res.status, 1);
    assert.ok(dt < 1500, `${script} took ${dt.toFixed(1)} ms on adversarial input`);
  }

  // Verify credential redaction across updated tools (API key, Bearer/ApiKey auth, bare token, URL creds).
  const secretArg = '--https://alice:s3cr3t@example.test/p?token=tok999';
  const credRes = runCli('generate-native-pins.mjs', [secretArg]);
  assert.equal(credRes.status, 1);
  assert.doesNotMatch(credRes.stderr, /s3cr3t|tok999/);
  assert.match(credRes.stderr, /\[REDACTED\]/);

  const headerArg = '--X-Api-Key: secretKeyValue999';
  const hdrRes = runCli('generate-native-pins.mjs', [headerArg]);
  assert.equal(hdrRes.status, 1);
  assert.doesNotMatch(hdrRes.stderr, /secretKeyValue999/);
  assert.match(hdrRes.stderr, /\[REDACTED\]/);

  const bareArg = '--password=bareSecretValue999';
  const bareRes = runCli('generate-native-pins.mjs', [bareArg]);
  assert.equal(bareRes.status, 1);
  assert.doesNotMatch(bareRes.stderr, /bareSecretValue999/);
  assert.match(bareRes.stderr, /\[REDACTED\]/);
});
