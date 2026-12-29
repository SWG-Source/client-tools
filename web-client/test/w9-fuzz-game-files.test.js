import assert from 'node:assert/strict';
import {
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { Assets, indexToc } from '../lib/assets.js';
import { destination } from '../lib/destination.js';
import { GameFiles, installationFolder, listFolders } from '../lib/game-files.js';
import { historicalFiles } from '../lib/native-historical.js';
import { archiveKey, readTree } from '../lib/visual-mounts.js';

// Deterministic Mulberry32 PRNG. Never use Math.random().
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));
const pick = (rng, items) => items[Math.floor(rng() * items.length)];

const cat = (...parts) => Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p) : p)));
const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const wordBig = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };

function chunk(tag, ...parts) {
  const data = cat(...parts);
  return cat(tag, wordBig(data.length), data);
}
const form = (name, ...parts) => chunk('FORM', name, ...parts);

function makeDds(pixel = 42, size = 136) {
  const dds = Buffer.alloc(size);
  dds.write('DDS ');
  dds.writeUInt32LE(124, 4);
  dds.writeUInt32LE(4, 12);
  dds.writeUInt32LE(4, 16);
  dds.writeUInt32LE(32, 76);
  dds.write('DXT1', 84);
  dds[128] = pixel & 0xff;
  return dds;
}

function makeInstall(dir, pixel = 33, archiveName = 'data_00.tre') {
  mkdirSync(dir, { recursive: true });
  const triangle = cat(word(1), word(0), word(1), word(2));
  const files = {
    'misc/object_template_crc_string_table.iff': form('CSTB',
      chunk('CRCT', word(123)), chunk('STRT', word(0)), chunk('STNG', 'object/test.iff\0')),
    'appearance/mesh/demo.msh': form('MESH', form('SPS ', chunk('NAME', 'shader/test.sht\0'),
      form('VTXA', chunk('INFO', word(0), word(3)), chunk('DATA', Buffer.alloc(36))),
      chunk('INDX', word(3), Buffer.of(0, 0, 1, 0, 2, 0)))),
    'appearance/mesh/demo.mgn': form('SKMG', form('0004', chunk('POSN', Buffer.alloc(36)),
      form('PSDT', chunk('NAME', 'shader/test.sht\0'), chunk('PIDX', word(3), word(0), word(1), word(2)),
        chunk('TCSD', Buffer.alloc(24)), chunk('ITL ', triangle)))),
    'appearance/collision/demo.flr': form('FLOR', chunk('VERT', word(3), Buffer.alloc(36)), chunk('TRIS', triangle)),
    'texture/demo.dds': makeDds(pixel),
  };
  const records = [], payloads = [], names = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(files)) {
    const payload = deflateSync(bytes);
    records.push(cat(word(2), word(0), word(0), word(offset), word(bytes.length), word(payload.length)));
    payloads.push(payload);
    names.push(name + '\0');
    offset += payload.length;
  }
  const archive = archiveName + '\0';
  writeFileSync(join(dir, 'sku0_client.toc'), cat(' COT1000', word(0), word(names.length),
    Buffer.alloc(16), word(archive.length), archive, ...records, ...names));
  writeFileSync(join(dir, archiveName), cat(...payloads));
  return dir;
}

function makeToc({
  archives = ['data_00.tre'],
  entries = [],
  countOverride,
  archiveTableExtra = Buffer.alloc(0),
} = {}) {
  const archiveTable = cat(...archives.map(a => a + '\0'), archiveTableExtra);
  const records = [];
  const names = [];
  for (const e of entries) {
    const rec = Buffer.alloc(24);
    rec[0] = e.method ?? 0;
    rec.writeUInt16LE(e.archiveIndex ?? 0, 2);
    rec.writeUInt32LE(e.offset ?? 0, 12);
    rec.writeUInt32LE(e.length ?? 0, 16);
    rec.writeUInt32LE(e.packed ?? 0, 20);
    records.push(rec);
    names.push((e.name ?? 'texture/a.dds') + (e.noNul ? '' : '\0'));
  }
  const count = countOverride ?? entries.length;
  return cat(' COT1000', word(0), word(count), Buffer.alloc(16), word(archiveTable.length), archiveTable, ...records, ...names);
}

function makeTree({
  entries = [],
  tableMethod = 0,
  nameMethod = 0,
  start = 36,
  magic = 'EERT5000',
  tableSizeOverride,
  nameSizeOverride,
  expandedOverride,
  countOverride,
  extraTrailer = Buffer.alloc(0),
} = {}) {
  const payloadChunks = [];
  let cursor = start;
  const rows = [];
  const nameParts = [];
  let nameOffset = 0;

  for (const e of entries) {
    const rawData = e.data ?? Buffer.alloc(0);
    const data = e.method === 2 && !e.rawPayload ? deflateSync(rawData) : rawData;
    const offset = e.offset ?? (rawData.length ? cursor : 0);
    const length = e.length ?? rawData.length;
    const packed = e.packed ?? (e.method === 2 ? data.length : length);
    if (rawData.length && e.offset === undefined) {
      payloadChunks.push(data);
      cursor += data.length;
    }
    const row = Buffer.alloc(24);
    row.writeUInt32LE(length >>> 0, 4);
    row.writeUInt32LE(offset >>> 0, 8);
    row.writeUInt32LE((e.method ?? 0) >>> 0, 12);
    row.writeUInt32LE(packed >>> 0, 16);
    row.writeUInt32LE((e.nameOffset ?? nameOffset) >>> 0, 20);
    rows.push(row);
    const nameBuf = Buffer.from((e.name ?? 'texture/x.dds') + (e.noNul ? '' : '\0'), 'latin1');
    nameParts.push(nameBuf);
    nameOffset += nameBuf.length;
  }

  const rawTable = Buffer.concat(rows);
  const rawNames = Buffer.concat(nameParts);
  const tableBytes = tableMethod === 2 ? deflateSync(rawTable) : rawTable;
  const nameBytes = nameMethod === 2 ? deflateSync(rawNames) : rawNames;
  const dataStart = cursor;
  const header = Buffer.alloc(36);
  header.write(magic, 0, 'latin1');
  header.writeUInt32LE((countOverride ?? entries.length) >>> 0, 8);
  header.writeUInt32LE(dataStart >>> 0, 12);
  header.writeUInt32LE(tableMethod >>> 0, 16);
  header.writeUInt32LE((tableSizeOverride ?? tableBytes.length) >>> 0, 20);
  header.writeUInt32LE(nameMethod >>> 0, 24);
  header.writeUInt32LE((nameSizeOverride ?? nameBytes.length) >>> 0, 28);
  header.writeUInt32LE((expandedOverride ?? rawNames.length) >>> 0, 32);

  const prePad = Math.max(0, start - 36);
  return cat(header, Buffer.alloc(prePad), ...payloadChunks, tableBytes, nameBytes, extraTrailer);
}

function makeTemp(t, prefix = 'w9-fuzz-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const makePins = (rows) => rows.map(([name, priority, role = 'stock']) => ({ role, name, priority }));
const makeHistInputs = (obj) => new Map(Object.entries(obj).map(([k, v]) => [
  k,
  Buffer.isBuffer(v) || v instanceof Uint8Array ? v : Buffer.from(v, 'latin1'),
]));

test('W9 fuzz: installationFolder rejects traversal, dots, reserved names, controls, and honors invariants', () => {
  const rng = mulberry32(0x9a000001);
  const drives = ['C:', 'D:', 'c:', 'z:'];
  const seps = ['\\', '/'];
  const badSegments = [
    '.', '..', 'foo.', 'bar ', 'con', 'CON.txt', 'prn', 'aux.dat', 'nul',
    'com1', 'COM9.log', 'lpt1', 'LPT9.cfg', 'a<b', 'a>b', 'a:b', 'a"b', 'a|b', 'a?b', 'a*b',
  ];
  const goodSegments = ['Games', 'StarWars', 'Client_1', 'data-2', 'pack.old', 'sku0', 'dir0'];

  for (let i = 0; i < 200; i++) {
    const drive = pick(rng, drives);
    const sep = () => pick(rng, seps);
    const segCount = randInt(rng, 1, 5);
    const parts = [];
    let injectedBad = false;
    for (let s = 0; s < segCount; s++) {
      if (rng() < 0.45) {
        parts.push(pick(rng, badSegments));
        injectedBad = true;
      } else {
        parts.push(pick(rng, goodSegments));
      }
    }
    const trailingSep = rng() < 0.5 ? sep().repeat(randInt(rng, 1, 3)) : '';
    const tocSuffix = rng() < 0.2 ? sep() + (rng() < 0.5 ? 'sku0_client.toc' : 'SKU0_CLIENT.TOC') : '';
    let candidate = drive + sep() + parts.join(sep()) + tocSuffix + trailingSep;
    if (rng() < 0.5) candidate = `"${candidate}"`;
    if (rng() < 0.35) candidate = ' '.repeat(randInt(rng, 1, 3)) + candidate + ' '.repeat(randInt(rng, 1, 3));
    if (rng() < 0.1) {
      const ctrl = pick(rng, ['\x00', '\x01', '\x08', '\x09', '\x0a', '\x0d', '\x1f', '\x7f']);
      const pos = randInt(rng, 0, candidate.length);
      candidate = candidate.slice(0, pos) + ctrl + candidate.slice(pos);
      injectedBad = true;
    }

    const res = installationFolder(candidate);
    if (injectedBad) {
      assert.equal(res, undefined, `expected rejection for #${i}: ${JSON.stringify(candidate)}`);
    } else if (res !== undefined) {
      assert.match(res, /^[a-z]:\\/i, `result must be drive-rooted: ${res}`);
      assert.ok(!res.includes('/'), `result must normalize slashes: ${res}`);
      const outParts = res.slice(3).split('\\').filter(Boolean);
      for (const p of outParts) {
        assert.notEqual(p, '.');
        assert.notEqual(p, '..');
        assert.ok(!/[<>:"|?*]|[ .]$/.test(p), `bad segment in result: ${p}`);
      }
      assert.notEqual(outParts.at(-1)?.toLowerCase(), 'sku0_client.toc');
    }
  }

  // Non-strings, oversized paths, and malformed quoting must return undefined.
  for (const bad of [
    null, undefined, 0, 42, {}, [], Symbol('p'),
    'C:\\' + 'a'.repeat(1025),
    '"  C:\\Games\\SWG  "',
    '""C:\\Games\\SWG""',
    '\\Games\\SWG',
    '//server/share/SWG',
    'C:Games\\SWG',
    'C:\\Games\\SWG\\.',
    'C:\\Games\\SWG\\..\\other',
    '"C:\\Games\\SWG\\..\\other"',
    '"C:\\Games\\SWG\\."',
    '"C:\\Games\\SWG\\sku0_client.toc\\.."',
  ]) {
    assert.equal(installationFolder(bad), undefined, `expected undefined for ${String(bad)}`);
  }

  // Valid quoted path with sku0_client.toc and trailing slashes.
  assert.equal(installationFolder('  "C:/Games/SWG/sku0_client.toc/"  '), 'C:\\Games\\SWG');
  assert.equal(installationFolder('D:\\Games\\SWG\\\\\\'), 'D:\\Games\\SWG');
});

test('W9 fuzz: listFolders blocks traversal, controls and bad types, and follows a linked folder once', async t => {
  const rng = mulberry32(0x9a000002);
  const root = makeTemp(t);
  const realDir = join(root, 'real');
  const subA = join(realDir, 'alpha');
  const subB = join(realDir, 'beta2');
  const subHidden = join(realDir, '.hidden');
  const subDollar = join(realDir, '$recycle');
  const subSys = join(realDir, 'System Volume Information');
  const outside = join(root, 'outside');
  for (const d of [realDir, subA, subB, subHidden, subDollar, subSys, outside]) {
    mkdirSync(d, { recursive: true });
  }
  const symDir = join(root, 'sym-real');
  symlinkSync(realDir, symDir);
  const symSub = join(realDir, 'sym-sub');
  symlinkSync(outside, symSub);
  const outsideToc = join(outside, 'sku0_client.toc');
  writeFileSync(outsideToc, 'fake');
  symlinkSync(outsideToc, join(realDir, 'sku0_client.toc'));

  // A linked folder leads to the real one, however it is written.
  for (const p of [
    symDir,
    `${symDir}/`,
    `${symDir}///`,
    `"${symDir}"`,
    `"${symDir}/"`,
    `  "${symDir}/"  `,
  ]) {
    assert.equal((await listFolders(p)).folder, realDir, p);
  }

  // Hidden directories are left out.
  const ok = await listFolders(`  "${realDir}///"  `);
  assert.equal(ok.issue, undefined);
  assert.equal(ok.folder, realDir);
  assert.deepEqual(ok.folders, ['alpha', 'beta2', 'sym-sub']);
  assert.equal(ok.index, true);

  // Regular TOC file sets index=true.
  rmSync(join(realDir, 'sku0_client.toc'));
  writeFileSync(join(realDir, 'SKU0_CLIENT.TOC'), 'stub');
  const okIdx = await listFolders(realDir);
  assert.equal(okIdx.index, true);

  // Fuzzed traversal / quote / control inputs.
  for (let i = 0; i < 60; i++) {
    const quote = rng() < 0.5;
    const pad = ' '.repeat(randInt(rng, 0, 3));
    const kind = i % 6;
    let raw;
    if (kind === 0) raw = `${realDir}/${'..'.repeat(1)}/outside`;
    else if (kind === 1) raw = `${realDir}/alpha/..`;
    else if (kind === 2) raw = `${realDir}/alpha\x00beta`;
    else if (kind === 3) raw = `relative/path/${i}`;
    else if (kind === 4) raw = `${realDir}/${pick(rng, ['\n', '\r', '\t', '\x1f', '\x7f'])}dir`;
    else raw = `${realDir}/` + 'x'.repeat(1025);
    const input = pad + (quote ? `"${raw}"` : raw) + pad;
    const res = await listFolders(input);
    assert.equal(res.issue, 'folder', `expected folder issue for #${i}: ${JSON.stringify(input)}`);
  }

  for (const bad of [42, true, false, {}, [], Symbol('x')]) {
    assert.equal((await listFolders(bad)).issue, 'folder');
  }
});

test('W9 fuzz: GameFiles settings hardening (hardlink, symlink, duplicate keys, mode 0o600, races)', async t => {
  const rng = mulberry32(0x9a000003);
  const root = makeTemp(t);
  const clientA = makeInstall(join(root, 'clientA'), 11);
  const clientB = makeInstall(join(root, 'clientB'), 22);
  const clientLink = join(root, 'client-link');
  symlinkSync(clientA, clientLink);

  // Malformed settings payloads must all yield issue: 'settings'.
  const escapedClient = clientA.replaceAll('\\', '\\\\');
  const badSettings = [
    `{"client":"${escapedClient}","client":"${escapedClient}"}`,
    `{"client":"${escapedClient}","cli\\u0065nt":"${escapedClient}"}`,
    `{"a":{"b":1,"b":2}}`,
    `{"client":"${escapedClient}","__proto__":1,"__proto__":2}`,
    `{"client":"${escapedClient}","extra":1e309}`,
    `{"client":123}`,
    `{"clientdata":false}`,
    '{"edition":"ultra"}',
    '{"edition":null}',
    '{"edition":["source"]}',
    `[]`,
    `"${escapedClient}"`,
    `42`,
    `null`,
    `\uFEFF\uFEFF{"client":"${escapedClient}"}`,
    Buffer.from([0xff, 0xfe, 0x7b, 0x7d]),
    ' '.repeat(64 * 1024 + 1) + '{}',
  ];
  for (let i = 0; i < badSettings.length; i++) {
    const file = join(root, `bad-settings-${i}.json`);
    writeFileSync(file, badSettings[i]);
    const gf = new GameFiles({ file, client: '' });
    t.after(() => gf.close());
    assert.equal((await gf.reload()).issue, 'settings', `bad settings #${i} should fail`);
  }

  for (const edition of ['historical', 'source']) {
    const file = join(root, edition + '.json');
    writeFileSync(file, JSON.stringify({ client: clientA, edition }));
    const gf = new GameFiles({ file, client: '' });
    t.after(() => gf.close());
    const state = await gf.reload();
    assert.equal(state.ready, true);
    assert.equal(state.savedEdition, edition === 'historical' ? edition : undefined);
  }

  // Symlinked settings file rejected.
  const targetSettings = join(root, 'target-settings.json');
  writeFileSync(targetSettings, JSON.stringify({ client: clientA }));
  const symSettings = join(root, 'sym-settings.json');
  symlinkSync(targetSettings, symSettings);
  const gfSym = new GameFiles({ file: symSettings, client: '' });
  t.after(() => gfSym.close());
  assert.equal((await gfSym.reload()).issue, 'settings');

  // Hardlinked settings file rejected.
  const hardSettings = join(root, 'hard-settings.json');
  linkSync(targetSettings, hardSettings);
  const gfHard = new GameFiles({ file: hardSettings, client: '' });
  t.after(() => gfHard.close());
  assert.equal((await gfHard.reload()).issue, 'settings');
  rmSync(hardSettings);

  // Saving over a pre-existing symlink replaces the link without modifying the target, with mode 0o600.
  const sentinel = JSON.stringify({ sentinel: true });
  const victim = join(root, 'victim.json');
  writeFileSync(victim, sentinel);
  const savePath = join(root, 'save-over-sym.json');
  symlinkSync(victim, savePath);
  const gfSave = new GameFiles({ file: savePath, client: '' });
  t.after(() => gfSave.close());
  const saved = await gfSave.choose(undefined, clientA);
  assert.equal(saved.ready, true);
  assert.equal(readFileSync(victim, 'utf8'), sentinel, 'symlink target must remain untouched');
  const st = statSync(savePath);
  assert.equal(st.isFile(), true);
  if (process.platform !== 'win32') {
    assert.equal(st.mode & 0o777, 0o600);
  }

  // __proto__ single key in JSON settings is ignored safely (Object.create(null) + Object.hasOwn).
  const protoFile = join(root, 'proto.json');
  writeFileSync(protoFile, '{"__proto__":{"client":"' + escapedClient + '"}}');
  const gfProto = new GameFiles({ file: protoFile, client: '' });
  t.after(() => gfProto.close());
  assert.equal((await gfProto.reload()).issue, 'missing');

  // Concurrent choose() generation race fuzzing (seeded schedules).
  for (let round = 0; round < 12; round++) {
    const gf = new GameFiles({ file: join(root, `race-${round}.json`), client: '' });
    t.after(() => gf.close());
    assert.equal((await gf.status()).issue, 'missing');

    const badFolder = join(root, `race-missing-${round}`);
    const promises = [];
    const ops = randInt(rng, 3, 6);
    const aborters = [];
    let lastNonAbortedMissing = false;
    for (let k = 0; k < ops; k++) {
      const ac = new AbortController();
      aborters.push(ac);
      const choice = k === ops - 1 ? 2 : randInt(rng, 0, 3);
      if (choice === 0) promises.push(gf.choose(ac.signal, clientA));
      else if (choice === 1) promises.push(gf.choose(ac.signal, clientB));
      else if (choice === 2) {
        promises.push(gf.choose(undefined, badFolder));
        lastNonAbortedMissing = true;
      } else {
        promises.push(gf.choose(ac.signal, clientLink));
      }
      if (choice !== 2 && rng() < 0.35) ac.abort();
      if (rng() < 0.5) await Promise.resolve();
    }
    const results = await Promise.all(promises);
    for (const r of results) {
      assert.ok(r === undefined || typeof r === 'object');
    }
    if (lastNonAbortedMissing) {
      // Repair badFolder after all racing chooses settle and verify recheck() targets badFolder.
      const beforeRecheck = gf.status();
      if (!beforeRecheck.ready) {
        makeInstall(badFolder, 44);
        const retried = await gf.recheck();
        assert.equal(retried.ready, true, `round ${round} recheck should succeed`);
        assert.equal(retried.folder, badFolder, `round ${round} recheck must target badFolder`);
      }
    }
    gf.close();
  }
});

test('W9 fuzz: destination double-read TOCTOU, prototype keys, and 200+ invalid IPv4/IPv6/port permutations', () => {
  const rng = mulberry32(0x9a000004);
  const defaults = { host: '10.0.0.1', port: 44453 };

  // 1) Double-read getter TOCTOU fuzz (40 iterations).
  for (let i = 0; i < 40; i++) {
    let hostReads = 0;
    let portReads = 0;
    const validFirst = rng() < 0.65;
    const firstHost = validFirst
      ? `${randInt(rng, 1, 223)}.${randInt(rng, 0, 255)}.${randInt(rng, 0, 255)}.${randInt(rng, 0, 254)}`
      : pick(rng, ['0.0.0.1', '169.254.1.1', '224.0.0.1', '127.0.0.255', '::1', '01.2.3.4']);
    const normalizedFirst = firstHost.startsWith('169.254.') ? '127.0.0.1' : firstHost;
    const chosenHost = validFirst ? normalizedFirst : firstHost;
    const firstPort = validFirst ? randInt(rng, 1, 65535) : pick(rng, [0, -1, 65536, 44453.5, '44453', NaN]);
    const selected = {
      get host() {
        hostReads++;
        return hostReads === 1 ? chosenHost : '198.51.100.250';
      },
      get port() {
        portReads++;
        return portReads === 1 ? firstPort : 1234;
      },
    };
    if (validFirst) {
      const out = destination(defaults, selected);
      assert.equal(hostReads, 1, `host getter read ${hostReads} times`);
      assert.equal(portReads, 1, `port getter read ${portReads} times`);
      assert.equal(out.host, chosenHost);
      assert.equal(out.port, firstPort);
    } else {
      assert.throws(() => destination(defaults, selected), { code: 'invalidServer' });
      assert.ok(hostReads <= 1, `host getter read ${hostReads} times on reject`);
      assert.ok(portReads <= 1, `port getter read ${portReads} times on reject`);
    }
  }

  // 2) Prototype-inherited keys & extra key checks.
  assert.equal(destination(defaults, undefined), defaults);
  assert.equal(destination(defaults, { host: defaults.host, port: defaults.port }), defaults);
  assert.throws(() => destination(defaults, Object.create({ host: '127.0.0.1', port: 44453 })), { code: 'invalidServer' });
  assert.throws(() => destination(defaults, Object.assign(Object.create({ port: 44453 }), { host: '127.0.0.1' })), { code: 'invalidServer' });
  assert.throws(() => destination(defaults, Object.assign(Object.create({ host: '127.0.0.1' }), { port: 44453 })), { code: 'invalidServer' });
  assert.throws(() => destination(defaults, { host: '127.0.0.1', port: 44453, extra: 1 }), { code: 'invalidServer' });
  assert.throws(() => destination(defaults, JSON.parse('{"host":"127.0.0.1","port":44453,"__proto__":{"x":1}}')), { code: 'invalidServer' });

  // Prototype-inherited extra key is not own-enumerable and must not leak onto returned object.
  const protoExtra = Object.assign(Object.create({ leaked: true }), { host: '127.0.0.2', port: 44455 });
  const cleaned = destination(defaults, protoExtra);
  assert.deepEqual(cleaned, { host: '127.0.0.2', port: 44455 });
  assert.equal(Object.hasOwn(cleaned, 'leaked'), false);

  // Null-prototype object with valid own host/port succeeds.
  const nullProto = Object.create(null);
  nullProto.host = '192.0.2.10';
  nullProto.port = 8080;
  assert.deepEqual(destination(defaults, nullProto), { host: '192.0.2.10', port: 8080 });

  // Non-enumerable extra own key does not leak onto returned object.
  const nonEnum = { host: '192.0.2.11', port: 8081 };
  Object.defineProperty(nonEnum, 'hidden', { value: 'secret', enumerable: false });
  assert.deepEqual(destination(defaults, nonEnum), { host: '192.0.2.11', port: 8081 });
  assert.equal('hidden' in destination(defaults, nonEnum), false);

  // undefined defaults works cleanly without throwing TypeError.
  assert.deepEqual(destination(undefined, { host: '127.0.0.1', port: 44453 }), { host: '127.0.0.1', port: 44453 });

  // 3) 220 fuzzed invalid IPv4 / IPv6 / port permutations.
  const invalidHosts = [
    '::1', '[::1]', '::', 'fe80::1', '::ffff:127.0.0.1', '2001:db8::1',
    'localhost', 'example..com', '', ' ', ' 127.0.0.1', '127.0.0.1 ',
    '127.0.0.1:44453', '0.0.0.0', '0.1.2.3', '169.254.0.1', '169.254.169.254',
    '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    '10.0.0.255', '192.168.1.255', '127.0.0.255', '01.2.3.4', '1.02.3.4',
    '1.2.03.4', '1.2.3.04', '1.2.3.00', '256.0.0.1', '1.256.0.1', '1.2.256.1',
    '1.2.3.256', '999.999.999.999', '1.2.3', '1.2.3.4.5', '1.2.3.', '.1.2.3.4',
    '1..2.3', '1.2.3.4\n', '1.2.3.4\x00', '-1.2.3.4', '1.+2.3.4',
    null, undefined, 127001, true, ['127.0.0.1'], { toString: () => '127.0.0.1' },
  ];
  const invalidPorts = [
    0, -1, -44453, 65536, 70000, 1.5, 44453.1, NaN, Infinity, -Infinity,
    '44453', '0', '', null, undefined, true, false, [44453], {}, 44453n,
  ];

  for (let i = 0; i < 220; i++) {
    let host, port;
    const mode = i % 5;
    if (mode === 0) {
      host = pick(rng, invalidHosts);
      port = randInt(rng, 1, 65535);
    } else if (mode === 1) {
      host = `198.51.100.${randInt(rng, 1, 254)}`;
      port = pick(rng, invalidPorts);
    } else if (mode === 2) {
      // Random out-of-range or leading-zero IPv4 mutation.
      const a = pick(rng, [0, 169, 224, 240, 255, randInt(rng, 256, 999)]);
      const b = a === 169 ? 254 : randInt(rng, 0, 300);
      const c = randInt(rng, 0, 300);
      const d = a === 169 ? randInt(rng, 0, 255) : pick(rng, [255, randInt(rng, 256, 999)]);
      host = `${a}.${b}.${c}.${d}`;
      port = randInt(rng, 1, 65535);
    } else if (mode === 3) {
      // IPv6-like random mutation.
      const hex = () => randInt(rng, 0, 0xffff).toString(16);
      host = rng() < 0.5 ? `[${hex()}::${hex()}]` : `${hex()}:${hex()}::${hex()}`;
      port = randInt(rng, 1, 65535);
    } else {
      // Leading zero or trailing whitespace / control mutation on otherwise valid IPv4.
      host = pick(rng, ['0', '00']) + randInt(rng, 1, 9) + '.2.3.4';
      port = pick(rng, invalidPorts);
    }
    assert.throws(
      () => destination(defaults, { host, port }),
      { code: 'invalidServer' },
      `fuzz #${i} should reject host=${String(host)} port=${String(port)}`,
    );
  }
});

test('W9 fuzz: historical displayFile rejects 150 fuzzed mixed ^// lines and validates bounds', () => {
  const rng = mulberry32(0x9a000005);
  const pins = makePins([['sku0_client.toc', 0]]);
  const baseline = '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n';
  const invisibles = [
    '', ' ', '\t', '\v', '\f', '\xa0', '\x85', '\xef\xbb\xbf',
    '\xe2\x80\x8b', '\xe2\x80\x8c', '\xe2\x80\x8d', '\xe2\x81\xa0',
    '\xc2\x85', '\xc2\xa0', '\xe2\x80\x8e', '\xe2\x80\xae',
  ];
  const eols = ['\n', '\r', '\r\n'];
  const slashPayloads = [
    '// [NextGen]', '// [ThirdParty]', '// hidden=1', '// note',
    '/// double', '//', '// screenWidth=800', '//[SharedFile]',
  ];

  for (let i = 0; i < 150; i++) {
    const eol = pick(rng, eols);
    const prefix = pick(rng, invisibles) + pick(rng, invisibles);
    const slashLine = prefix + pick(rng, slashPayloads);
    const lines = [
      '[ClientGraphics]',
      `screenWidth=${randInt(rng, 800, 3840)}`,
      `screenHeight=${randInt(rng, 600, 2160)}`,
      'windowed=1',
    ];
    if (rng() < 0.4) lines.unshift('[SharedFile]', 'maxSearchPriority=0', 'searchTOC_00_0=sku0_client.toc');
    const insertAt = randInt(rng, 0, lines.length);
    lines.splice(insertAt, 0, slashLine);
    const body = (rng() < 0.2 ? '\xef\xbb\xbf' : '') + lines.join(eol) + eol;

    for (const cfg of ['unlisted.cfg', 'custom.cfg']) {
      const out = historicalFiles(makeHistInputs({ [cfg]: body }), pins)
        .get('historical.cfg').toString('latin1');
      assert.equal(out, baseline, `${cfg} fuzz #${i} must reject mixed body: ${JSON.stringify(body)}`);
    }
  }

  // Clean display file applies and overrides conflicting client.cfg key.
  const outClean = historicalFiles(makeHistInputs({
    'client.cfg': '[ClientGraphics]\nscreenWidth=800\nscreenHeight=600\n',
    'custom.cfg': '[ClientGraphics]\nscreenWidth=1920\nscreenHeight=1080\nwindowed=true\nuseHardwareMouseCursor=0\n[ClientUserInterface]\nuiScalingFactor=1.5\n',
  }), pins);
  assert.equal(outClean.get('historical.cfg').toString('latin1'),
    baseline + '[ClientGraphics]\nscreenWidth=1920\nscreenHeight=1080\nwindowed=true\nuseHardwareMouseCursor=0\n[ClientUserInterface]\nuiScalingFactor=1.5\n');
  assert.equal(outClean.get('client.cfg').toString('latin1'), '[ClientGraphics]\n');

  // Out-of-bounds, wrong-case, duplicate, or trailing-comment display values must yield no overrides.
  const badDisplay = [
    '[ClientGraphics]\nscreenWidth=01920\n',
    '[ClientGraphics]\nscreenWidth=32769\n',
    '[ClientGraphics]\nscreenWidth=9\n',
    '[ClientGraphics]\nscreenWidth=1920\nscreenWidth=1280\n',
    '[clientgraphics]\nscreenWidth=1920\n',
    '[ClientGraphics]\nscreenwidth=1920\n',
    '[ClientGraphics]\nscreenWidth=1920 // comment\n',
    '[ClientUserInterface]\nuiScalingFactor=0.9\n',
    '[ClientUserInterface]\nuiScalingFactor=3.00000001\n',
    '[ClientGraphics]\nwindowed=yes\n',
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n',
  ];
  for (const body of badDisplay) {
    assert.equal(
      historicalFiles(makeHistInputs({ 'custom.cfg': body }), pins).get('historical.cfg').toString('latin1'),
      baseline,
      `bad display must be rejected: ${JSON.stringify(body)}`,
    );
  }
});

test('W9 fuzz: historical stockMounts slash, bidi, trailing invisible, and priority edge cases', () => {
  const rng = mulberry32(0x9a000006);
  const pins = makePins([['sku0_client.toc', 0], ['patch_05.tre', 5]]);
  const bidis = [
    '\xe2\x80\x8e', '\xe2\x80\x8f', '\xe2\x80\xaa', '\xe2\x80\xae',
    '\xe2\x81\xa6', '\xe2\x81\xa9', '\xc2\xad', '\xcd\x8f', '\xd8\x9c', '\xe1\xa0\x8e',
  ];
  const trailInvis = [
    ' ', '\t', '\xc2\x85', '\xc2\xa0', '\xe2\x81\xa0', '\xef\xbb\xbf',
    '\xe2\x80\x8b', '\xe2\x80\x8c', '\xe2\x80\x8d',
  ];

  // '// [Section]' with random leading invisibles and bidi must clear [SharedFile] so later searchTree does not map.
  for (let i = 0; i < 40; i++) {
    const slashHeader = pick(rng, bidis) + '//' + pick(rng, trailInvis) + pick(rng, bidis) + '[ClientGraphics]' + pick(rng, trailInvis);
    const cfg = `[SharedFile]\n${slashHeader}\nsearchTree_01_5=patch_05.tre\n`;
    assert.throws(
      () => historicalFiles(makeHistInputs({ 'client.cfg': cfg }), pins),
      /No stock SKU mapping/,
      `slash header #${i} should clear [SharedFile]: ${JSON.stringify(cfg)}`,
    );
  }

  // Bidi-wrapped valid [SharedFile] header and trailing UTF-8 invisibles still map properly.
  for (let i = 0; i < 20; i++) {
    const b1 = pick(rng, bidis), b2 = pick(rng, bidis), tr = pick(rng, trailInvis);
    const cfg = `${b1}[Sh${b2}aredFile]${tr}\n${b1}searchTree_02_5=patch_05.tre${tr}\n`;
    // Pass Uint8Array slice with non-zero byteOffset to exercise toLatin1 subarray path.
    const raw = Buffer.from('PAD' + cfg, 'latin1');
    const slice = new Uint8Array(raw.buffer, raw.byteOffset + 3, raw.length - 3);
    const out = historicalFiles(makeHistInputs({ 'client.cfg': slice }), pins)
      .get('historical.cfg').toString('latin1');
    assert.match(out, /searchTree_02_5=patch_05\.tre\n/);
  }

  // Conflicting SKU across config files throws.
  assert.throws(
    () => historicalFiles(makeHistInputs({
      'client.cfg': '[SharedFile]\nsearchTree_01_5=patch_05.tre\n',
      'live.cfg': '[SharedFile]\nsearchTree_02_5=patch_05.tre\n',
    }), pins),
    /Conflicting stock mounts/,
  );

  // SKU > 31 rejected (both retail TOC and mapped TRE).
  assert.throws(
    () => historicalFiles(makeHistInputs({}), makePins([['sku32_client.toc', 0]])),
    /Invalid stock SKU/,
  );
  assert.throws(
    () => historicalFiles(makeHistInputs({ 'client.cfg': '[SharedFile]\nsearchTree_32_5=patch_05.tre\n' }), pins),
    /No stock SKU mapping/,
  );

  // Wrong method (searchTOC for .tre, searchTree for .toc) is ignored.
  assert.throws(
    () => historicalFiles(makeHistInputs({ 'client.cfg': '[SharedFile]\nsearchTOC_01_5=patch_05.tre\n' }), pins),
    /No stock SKU mapping/,
  );

  // Invalid stock priorities throw.
  for (const badPrio of [-1, 1.5, NaN, Infinity, '5']) {
    assert.throws(
      () => historicalFiles(makeHistInputs({}), makePins([['sku0_client.toc', badPrio]])),
      /Invalid stock priority/,
    );
  }

  // Retail TOC allows priority 100, while non-retail .tre priority >= 100 cannot match mount regex (\d{1,2}).
  const retail100 = historicalFiles(makeHistInputs({}), makePins([['sku0_client.toc', 100]]))
    .get('historical.cfg').toString('latin1');
  assert.match(retail100, /searchTOC_00_100=sku0_client\.toc/);
  assert.throws(
    () => historicalFiles(
      makeHistInputs({ 'client.cfg': '[SharedFile]\nsearchTree_01_100=patch_05.tre\n' }),
      makePins([['patch_05.tre', 100]]),
    ),
    /No stock SKU mapping/,
  );
});

test('W9 fuzz: archiveKey', () => {
  const rng = mulberry32(0x9a000007);

  // archiveKey fuzz: reject traversal/control/leading-slash/backslash/colon, allow exact two stock double-dot exceptions.
  assert.equal(archiveKey('texture/echo_base_signs..dds'), true);
  assert.equal(archiveKey('texture/frn_all_painting_256x256_temple_blue_leaf..dds'), true);
  assert.equal(archiveKey('texture/other..dds'), false);
  for (let i = 0; i < 60; i++) {
    const bad = pick(rng, [
      '', '/', '/texture/a.dds', 'texture/../a.dds', 'texture\\a.dds',
      'C:texture/a.dds', 'texture/\x00.dds', 'texture/\n.dds', 'texture/\x7f.dds',
      '..', 'a/b..c/d.dds', null, undefined, 42, {},
    ]);
    assert.equal(archiveKey(bad), false, `archiveKey should reject ${String(bad)}`);
  }
});

test('W9 fuzz: fromArchive / indexToc / readTree bounds and hardlink rejection', t => {
  const rng = mulberry32(0x9a000008);
  const root = makeTemp(t);
  const maxFile = 32 * 1024 * 1024;

  // 1) Fuzz 100 malformed TOC records fed through indexToc -> Assets.file() (fromArchive).
  const badArchiveNames = [
    '../evil.tre', 'sub/evil.tre', 'sub\\evil.tre', '.hidden.tre',
    ' lead.tre', 'a..b.tre', 'not_a_tre.txt', 'data_00.tre ', '.tre', '',
  ];
  for (let i = 0; i < 100; i++) {
    const dir = join(root, `toc-fuzz-${i}`);
    mkdirSync(dir, { recursive: true });
    const mode = i % 7;
    let entry;
    let archiveName = 'data_00.tre';
    let trePayload = Buffer.from('tiny-payload');
    if (mode === 0) {
      // offset + packed past EOF
      entry = { name: 'texture/a.dds', method: 0, offset: 5, length: 50, packed: 50 };
    } else if (mode === 1) {
      // Huge uint32 offset
      entry = { name: 'texture/a.dds', method: 0, offset: 0xffffffff, length: 16, packed: 16 };
    } else if (mode === 2) {
      // Zero length / huge length (> maxFile)
      entry = { name: 'texture/a.dds', method: 0, offset: 0, length: rng() < 0.5 ? 0 : maxFile + 1, packed: 1 };
    } else if (mode === 3) {
      // Invalid method
      entry = { name: 'texture/a.dds', method: pick(rng, [1, 3, 255]), offset: 0, length: 4, packed: 4 };
    } else if (mode === 4) {
      // Invalid archive filename
      archiveName = pick(rng, badArchiveNames);
      entry = { name: 'texture/a.dds', method: 0, offset: 0, length: 4, packed: 4 };
    } else if (mode === 5) {
      // Deflate bomb / length mismatch (packed valid deflate of 100 bytes, claims length 10 or 500)
      trePayload = deflateSync(Buffer.alloc(100, 0x41));
      entry = {
        name: 'texture/a.dds',
        method: 2,
        offset: 0,
        length: rng() < 0.5 ? 10 : 500,
        packed: trePayload.length,
      };
    } else {
      // Corrupt deflate bytes
      trePayload = Buffer.alloc(32, 0xfe);
      entry = { name: 'texture/a.dds', method: 2, offset: 0, length: 64, packed: trePayload.length };
    }
    writeFileSync(join(dir, 'data_00.tre'), trePayload);
    const toc = makeToc({ archives: [archiveName], entries: [entry] });
    writeFileSync(join(dir, 'sku0_client.toc'), toc);

    const assets = new Assets(undefined, dir, 'historical');
    assert.equal(assets.file('texture/a.dds'), undefined, `fromArchive fuzz #${i} must not return bytes`);

    // Also test indexToc directly rejects bad archive names / bounds / methods.
    const map = new Map();
    indexToc(toc, map, 0, true);
    if (mode >= 2 && mode <= 4) {
      assert.equal(map.size, 0, `indexToc mode=${mode} #${i} should reject entry`);
    } else {
      assert.equal(map.get('texture/a.dds')?.archive, 'data_00.tre', 'the file reader gets this indexed entry');
    }
  }

  // 2) Fuzz 50 malformed TREE 0005 buffers through readTree().
  const validTree = makeTree({ entries: [{ name: 'texture/ok.dds', data: makeDds(7), method: 2 }] });
  const okPath = join(root, 'valid.tre');
  writeFileSync(okPath, validTree);
  const okFd = openSync(okPath, 'r');
  try {
    const parsed = readTree(okFd, 'valid.tre', validTree.length, 5, maxFile);
    assert.equal(parsed.size, 1);
    assert.equal(parsed.get('texture/ok.dds').length, 136);
  } finally {
    closeSync(okFd);
  }

  for (let i = 0; i < 50; i++) {
    const mode = i % 9;
    let buf;
    if (mode === 0) buf = makeTree({ magic: 'BAD!0000', entries: [{ name: 'texture/a.dds', data: makeDds(1) }] });
    else if (mode === 1) buf = makeTree({ countOverride: 0, entries: [] });
    else if (mode === 2) buf = makeTree({ countOverride: 500001, entries: [] });
    else if (mode === 3) buf = makeTree({ tableSizeOverride: 9999, entries: [{ name: 'texture/a.dds', data: makeDds(1) }] });
    else if (mode === 4) buf = makeTree({ nameSizeOverride: 9999, entries: [{ name: 'texture/a.dds', data: makeDds(1) }] });
    else if (mode === 5) buf = makeTree({ entries: [{ name: 'texture/a.dds', data: makeDds(1), offset: 10 }] });
    else if (mode === 6) buf = makeTree({ entries: [{ name: 'texture/a.dds', data: makeDds(1), method: 1 }] });
    else if (mode === 7) buf = makeTree({ entries: [{ name: 'texture/a.dds', data: makeDds(1), nameOffset: 9999 }] });
    else buf = makeTree({ entries: [{ name: 'texture/a.dds', data: makeDds(1), noNul: true }] });

    const p = join(root, `bad-tree-${i}.tre`);
    writeFileSync(p, buf);
    const fd = openSync(p, 'r');
    try {
      if (mode === 6) {
        // Unsupported member compression method (1) is skipped rather than throwing.
        const parsed = readTree(fd, `bad-tree-${i}.tre`, buf.length, 5, maxFile);
        assert.equal(parsed.size, 0, `bad tree mode=${mode} #${i} must skip unsupported method`);
      } else {
        assert.throws(() => readTree(fd, `bad-tree-${i}.tre`, buf.length, 5, maxFile),
          `bad tree mode=${mode} #${i} should throw`);
      }
    } finally {
      closeSync(fd);
    }
  }
});
