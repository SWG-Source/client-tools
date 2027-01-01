import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { open as openPromise } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { clientTarget, dockerTarget } from '../lib/deployment.js';

// Deterministic Mulberry32 PRNG only (never non-deterministic randomness).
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
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
function makeTemp(t, prefix = 'w10-fuzz-dh-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tryMkfifo(path) {
  const res = spawnSync('mkfifo', [path], { encoding: 'utf8', timeout: 5000 });
  return res.status === 0;
}

function validPortsText(login = 49153, connection = 49154) {
  return JSON.stringify({ public_udp: { login: [login], connection: [connection] } });
}

const VALID_CFG = '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n';

const INVALID_UTF8_SAMPLES = [
  Buffer.from([0xff, 0xfe]),
  Buffer.from([0xc0, 0xaf]), // overlong '/'
  Buffer.from([0xe0, 0x80, 0xaf]), // 3-byte overlong '/'
  Buffer.from([0xf0, 0x80, 0x80, 0xaf]), // 4-byte overlong '/'
  Buffer.from([0xc2]), // truncated 2-byte
  Buffer.from([0xe2, 0x82]), // truncated 3-byte
  Buffer.from([0xf0, 0x9f, 0x98]), // truncated 4-byte
  Buffer.from([0xed, 0xa0, 0x80]), // UTF-8 encoded high surrogate
  Buffer.from([0xed, 0xbf, 0xbf]), // UTF-8 encoded low surrogate
  Buffer.from([0x80, 0x81, 0xbf]), // lone continuation bytes
  Buffer.from([0xf4, 0x90, 0x80, 0x80]), // > U+10FFFF
  Buffer.concat([Buffer.from('{"public_udp":{"login":[49153],"connection":[49154]},"x":"'), Buffer.from([0xc3, 0x28]), Buffer.from('"}')]),
];

const NON_FINITE_NUMBERS = ['1e309', '-1e309', '1E+309', '9'.repeat(309), '-' + '9'.repeat(309), '1e9999'];

const TRAVERSAL_PATHS = [
  '',
  '.',
  '..',
  'relative/path',
  '../escape',
  '/abs/../escape',
  '/abs/./file',
  '/abs\\back\\slash',
  '/abs/file\0.json',
  '/abs/dir /file',
  '/abs/dir./file',
  '/abs/file ',
  '/abs/file.',
  'C:\\Windows\\System32',
  null,
  undefined,
  42,
  {},
  [],
  true,
];

function assertCleanPrototype(msg) {
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false, `Object.prototype polluted: ${msg}`);
  assert.equal(Object.hasOwn(Array.prototype, 'polluted'), false, `Array.prototype polluted: ${msg}`);
  assert.equal(({}).polluted, undefined, `prototype lookup polluted: ${msg}`);
}

async function withPollutedProtoAsync(fn) {
  const props = ['public_udp', 'login', 'connection', 'host', 'port', 'tag', 'starter', 'core', 'materials', 'aliases', 'name', 'bytes', 'files', 'sha256', 'version', 'root', 'stamp', 'sha'];
  const saved = props.map(p => [p, Object.getOwnPropertyDescriptor(Object.prototype, p)]);
  const savedArr0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
  try {
    for (const p of props) {
      Object.defineProperty(Object.prototype, p, {
        value: p === 'bytes' ? 100 : p === 'files' ? 1 : p === 'sha256' ? '0'.repeat(64) : 'polluted',
        configurable: true,
        writable: true,
      });
    }
    Object.defineProperty(Array.prototype, 0, { value: 49153, configurable: true, writable: true });
    return await fn();
  } finally {
    for (const [p, desc] of saved) {
      if (desc) Object.defineProperty(Object.prototype, p, desc);
      else delete Object.prototype[p];
    }
    if (savedArr0) Object.defineProperty(Array.prototype, 0, savedArr0);
    else delete Array.prototype[0];
  }
}

test('fuzz deployment.js: duplicate-key JSON, prototype pollution, non-finite numbers, invalid UTF-8, BOM, and size boundaries', async t => {
  const rng = mulberry32(0x10b30001);
  const canary = 'SYN_W10_FUZZ_DEP_CANARY';
  const root = makeTemp(t, `w10-fuzz-dep-${canary}-`);
  const depDir = join(root, 'dep');
  mkdirSync(depDir);
  const preset = join(root, 'server-address.json');

  // Explicit duplicate-key vectors (plain, nested, inside arrays, unicode-escaped, __proto__/constructor/prototype).
  const dupPorts = [
    '{"public_udp":{"login":[49153],"login":[49154],"connection":[49155]}}',
    '{"public_udp":{"login":[49153],"\\u006cogin":[49154],"connection":[49155]}}',
    '{"public_udp":{"login":[49153],"connection":[49154]},"public_udp":{"login":[49153],"connection":[49154]}}',
    '{"public_udp":{"login":[49153],"connection":[49154]},"extra":[{"a":1,"a":2}]}',
    '{"public_udp":{"login":[49153],"connection":[49154]},"__proto__":{"a":1},"\\u005f_proto__":{"a":2}}',
    '{"public_udp":{"login":[49153],"connection":[49154]},"constructor":1,"constructor":2}',
    '{"public_udp":{"login":[49153],"connection":[49154]},"prototype":1,"prototype":2}',
  ];
  writeFileSync(join(depDir, 'runtime.cfg'), VALID_CFG);
  for (const payload of dupPorts) {
    writeFileSync(join(depDir, 'ports.json'), payload);
    await assert.rejects(() => dockerTarget(depDir), /ports manifest/i);
  }

  // Non-finite numbers and raw JS NaN/Infinity literals rejected in ports.json & preset.
  for (const num of NON_FINITE_NUMBERS) {
    writeFileSync(join(depDir, 'ports.json'), `{"public_udp":{"login":[${num}],"connection":[49154]}}`);
    await assert.rejects(() => dockerTarget(depDir), /ports manifest/i);
    writeFileSync(join(depDir, 'ports.json'), `{"public_udp":{"login":[49153],"connection":[49154]},"extra":[${num}]}`);
    await assert.rejects(() => dockerTarget(depDir), /ports manifest/i);
    writeFileSync(preset, `{"host":"192.0.2.1","port":${num}}`);
    await assert.rejects(() => clientTarget(undefined, preset), /preset/i);
  }
  for (const lit of ['NaN', 'Infinity', '-Infinity']) {
    writeFileSync(join(depDir, 'ports.json'), `{"public_udp":{"login":[${lit}],"connection":[49154]}}`);
    await assert.rejects(() => dockerTarget(depDir), /ports manifest/i);
    writeFileSync(preset, `{"host":"192.0.2.1","port":${lit}}`);
    await assert.rejects(() => clientTarget(undefined, preset), /preset/i);
  }

  // __proto__, constructor, prototype extra keys in preset must be rejected by destination().
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    writeFileSync(preset, `{"host":"192.0.2.1","port":49153,"${key}":{"polluted":true}}`);
    await assert.rejects(() => clientTarget(undefined, preset), err => err.code === 'invalidServer');
    assertCleanPrototype(`preset ${key}`);
  }
  // Same keys in ports.json must never pollute Object.prototype.
  writeFileSync(join(depDir, 'ports.json'), '{"public_udp":{"login":[49153],"connection":[49154]},"__proto__":{"polluted":true},"constructor":{"polluted":true},"prototype":{"polluted":true}}');
  assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });
  assertCleanPrototype('ports.json proto keys');

  // Prototype-polluted environment cannot satisfy missing properties in ports.json or preset.
  await withPollutedProtoAsync(async () => {
    for (const badPorts of ['{}', '{"public_udp":{}}', '{"public_udp":{"login":[],"connection":[]}}', '{"public_udp":{"login":[49153]}}']) {
      writeFileSync(join(depDir, 'ports.json'), badPorts);
      await assert.rejects(() => dockerTarget(depDir), /ports manifest/i);
    }
    for (const badPreset of ['{}', '{"host":"192.0.2.1"}', '{"port":49153}', '[]', 'null', '"192.0.2.1"']) {
      writeFileSync(preset, badPreset);
      await assert.rejects(() => clientTarget(undefined, preset));
    }
  });

  // Invalid UTF-8 sequences (deterministic samples + Mulberry32 mutations).
  for (const bad of INVALID_UTF8_SAMPLES) {
    writeFileSync(join(depDir, 'ports.json'), bad);
    await assert.rejects(() => dockerTarget(depDir), err => !err.message.includes(canary));
    writeFileSync(join(depDir, 'ports.json'), validPortsText());
    writeFileSync(join(depDir, 'runtime.cfg'), bad);
    await assert.rejects(() => dockerTarget(depDir), err => !err.message.includes(canary));
    writeFileSync(join(depDir, 'runtime.cfg'), VALID_CFG);
    writeFileSync(preset, bad);
    await assert.rejects(() => clientTarget(undefined, preset), err => !err.message.includes(canary));
  }

  // Exact size boundary checks (0, 16383, 16384, 16385, 262144, 262145).
  const basePorts = validPortsText();
  for (const size of [16383, 16384, 16385, 32768, 65537, 262144]) {
    writeFileSync(join(depDir, 'ports.json'), basePorts + ' '.repeat(size - basePorts.length));
    assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });
    writeFileSync(join(depDir, 'runtime.cfg'), VALID_CFG + '#'.repeat(size - VALID_CFG.length));
    assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });
    const basePreset = '{"host":"192.0.2.1","port":49153}';
    writeFileSync(preset, basePreset + ' '.repeat(size - basePreset.length));
    assert.deepEqual(await clientTarget(undefined, preset), { host: '192.0.2.1', port: 49153 });
  }
  // Regression test: 256 KiB newline-padded runtime.cfg (and space-padded value line) must stay linear (< 50 ms).
  {
    const maxBytes = 256 * 1024;
    writeFileSync(join(depDir, 'ports.json'), validPortsText());
    const nlPad = '\n'.repeat(maxBytes);
    writeFileSync(join(depDir, 'runtime.cfg'), nlPad);
    const t0 = performance.now();
    await assert.rejects(() => dockerTarget(depDir), /LoginServer/);
    const dtReject = performance.now() - t0;
    assert.ok(dtReject < 50, `256 KiB newline runtime.cfg took ${dtReject.toFixed(1)} ms`);

    const leadNl = '\n'.repeat(maxBytes - VALID_CFG.length) + VALID_CFG;
    writeFileSync(join(depDir, 'runtime.cfg'), leadNl);
    const t1 = performance.now();
    assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });
    const dtLead = performance.now() - t1;
    assert.ok(dtLead < 50, `256 KiB leading-newline runtime.cfg took ${dtLead.toFixed(1)} ms`);

    const trailNl = VALID_CFG + '\n'.repeat(maxBytes - VALID_CFG.length);
    writeFileSync(join(depDir, 'runtime.cfg'), trailNl);
    const t2 = performance.now();
    assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });
    const dtTrail = performance.now() - t2;
    assert.ok(dtTrail < 50, `256 KiB trailing-newline runtime.cfg took ${dtTrail.toFixed(1)} ms`);

    const wsPrefix = '[LoginServer]\nvalidateStationKey=';
    const wsCfg = wsPrefix + ' '.repeat(maxBytes - wsPrefix.length - 1) + 'x';
    writeFileSync(join(depDir, 'runtime.cfg'), wsCfg);
    const t3 = performance.now();
    await assert.rejects(() => dockerTarget(depDir), /LoginServer/);
    const dtWs = performance.now() - t3;
    assert.ok(dtWs < 50, `256 KiB whitespace-line runtime.cfg took ${dtWs.toFixed(1)} ms`);
  }
  for (const badSize of [0, 262145, 270000]) {
    writeFileSync(join(depDir, 'ports.json'), ' '.repeat(badSize));
    await assert.rejects(() => dockerTarget(depDir), /Invalid local deployment file/);
    writeFileSync(join(depDir, 'ports.json'), validPortsText());
    writeFileSync(join(depDir, 'runtime.cfg'), ' '.repeat(badSize));
    await assert.rejects(() => dockerTarget(depDir), /Invalid local deployment file/);
    writeFileSync(join(depDir, 'runtime.cfg'), VALID_CFG);
    writeFileSync(preset, ' '.repeat(badSize));
    await assert.rejects(() => clientTarget(undefined, preset), /Invalid local deployment file/);
  }
  rmSync(preset);

  // 200 Mulberry32-fuzzed ports.json payloads.
  const badPortsValues = [0, -1, 65536, 49153.5, '49153', true, false, null, {}, [], 1e308];
  for (let i = 0; i < 200; i++) {
    const mode = randInt(rng, 0, 5);
    let payload;
    if (mode === 0) {
      const lp = pick(rng, badPortsValues);
      payload = JSON.stringify({ public_udp: { login: [lp], connection: [49154] } });
    } else if (mode === 1) {
      const gp = pick(rng, badPortsValues);
      payload = JSON.stringify({ public_udp: { login: [49153], connection: [gp] } });
    } else if (mode === 2) {
      const same = randInt(rng, 1, 65535);
      payload = JSON.stringify({ public_udp: { login: [same], connection: [same] } });
    } else if (mode === 3) {
      const k = pick(rng, ['login', 'connection', 'public_udp', '__proto__', 'constructor']);
      payload = `{"public_udp":{"login":[49153],"connection":[49154],"${k}":1,"${k}":2}}`;
    } else if (mode === 4) {
      const n = pick(rng, NON_FINITE_NUMBERS);
      payload = `{"public_udp":{"login":[49153],"connection":[49154]},"f":${n}}`;
    } else {
      const lp = randInt(rng, 1, 65535);
      const gp = lp === 65535 ? 1 : lp + 1;
      const esc = pick(rng, ['', '\uFEFF']);
      const trail = ' '.repeat(randInt(rng, 0, 16));
      payload = `${esc}{"public_udp":{"login":[${lp}],"connection":[${gp}]},"note":"1e309\\\\"}${trail}`;
      writeFileSync(join(depDir, 'ports.json'), payload);
      assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: lp, gamePort: gp });
      continue;
    }
    writeFileSync(join(depDir, 'ports.json'), payload);
    await assert.rejects(() => dockerTarget(depDir), err => !err.message.includes(canary));
    assertCleanPrototype(`ports fuzz ${i}`);
  }

  // 120 Mulberry32-fuzzed runtime.cfg payloads.
  const cfgTemplates = [
    () => '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=true\n',
    () => '[LoginServer]\nvalidateStationKey=true\ndoSessionLogin=false\n',
    () => '[LoginServer]\nvalidateStationKey=false\n',
    () => '[LoginServer]\ndoSessionLogin=false\n',
    () => '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n',
    () => '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\nvalidateStationKey=true\n',
    () => '[LoginServer]\nvalidateStationKey=false ; comment\ndoSessionLogin=false\n',
    () => '[LoginServer]\nvalidateStationKey=false\rdoSessionLogin=false\n',
    () => '[OtherSection]\nvalidateStationKey=false\ndoSessionLogin=false\n',
    () => '[LoginServer] # comment\nvalidateStationKey=false\ndoSessionLogin=false\n',
  ];
  writeFileSync(join(depDir, 'ports.json'), validPortsText());
  for (let i = 0; i < 120; i++) {
    if (rng() < 0.2) {
      const ws = ' '.repeat(randInt(rng, 0, 4));
      const eol = pick(rng, ['\n', '\r\n']);
      const bom = rng() < 0.5 ? '\uFEFF' : '';
      const vCase = pick(rng, ['false', 'FALSE', 'False']);
      const cfg = `${bom}${ws}[LoginServer]${ws}${eol}${ws}validateStationKey${ws}=${ws}${vCase}${ws}${eol}${ws}doSessionLogin${ws}=${ws}${vCase}${ws}${eol}[Other]${eol}validateStationKey=true${eol}`;
      writeFileSync(join(depDir, 'runtime.cfg'), cfg);
      assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });
    } else {
      const cfg = pick(rng, cfgTemplates)();
      writeFileSync(join(depDir, 'runtime.cfg'), cfg);
      await assert.rejects(() => dockerTarget(depDir), /LoginServer/);
    }
  }
});

test('fuzz deployment.js: symlinks, hardlinks, FIFOs, directories, traversal, short reads, and post-read drift', async t => {
  const rng = mulberry32(0x10b30002);
  const canary = 'SYN_W10_FUZZ_DEP_FS_CANARY';
  const root = makeTemp(t, `w10-fuzz-depfs-${canary}-`);
  const depDir = join(root, 'dep');
  const otherDir = join(root, 'other');
  mkdirSync(depDir);
  mkdirSync(otherDir);
  writeFileSync(join(depDir, 'ports.json'), validPortsText(49153, 49154));
  writeFileSync(join(depDir, 'runtime.cfg'), VALID_CFG);
  writeFileSync(join(otherDir, 'ports.json'), validPortsText(50001, 50002));
  writeFileSync(join(otherDir, 'runtime.cfg'), VALID_CFG);
  const preset = join(root, 'server-address.json');
  writeFileSync(preset, '{"host":"192.0.2.10","port":49153}');

  // Symlinked target file and symlinked parent dir rejected.
  const symDir = join(root, 'sym-dir');
  symlinkSync(depDir, symDir, 'dir');
  await assert.rejects(() => dockerTarget(symDir), err => /Invalid local deployment file/.test(err.message) && !err.message.includes(canary));
  await assert.rejects(() => clientTarget(undefined, join(symDir, 'ports.json')), /Invalid local deployment file/);

  const symPreset = join(root, 'sym-preset.json');
  symlinkSync(preset, symPreset, 'file');
  await assert.rejects(() => clientTarget(undefined, symPreset), /Invalid local deployment file/);

  const symTargetDep = join(root, 'sym-target-dep');
  mkdirSync(symTargetDep);
  symlinkSync(join(depDir, 'ports.json'), join(symTargetDep, 'ports.json'), 'file');
  writeFileSync(join(symTargetDep, 'runtime.cfg'), VALID_CFG);
  await assert.rejects(() => dockerTarget(symTargetDep), /Invalid local deployment file/);

  // Dangling symlink preset must be rejected (distinct from absent ENOENT).
  const danglingPreset = join(root, 'dangling-preset.json');
  symlinkSync(join(root, 'never-existed.json'), danglingPreset, 'file');
  await assert.rejects(
    () => clientTarget(undefined, danglingPreset),
    err => /Invalid local deployment file/.test(err.message) && !err.message.includes(canary),
  );
  // Truly absent preset (ENOENT) still returns empty host/port.
  assert.deepEqual(await clientTarget(undefined, join(root, 'absent-preset.json')), { host: '', port: '' });

  // Non-canonical directory paths (sym/../dep, trailing slash, trailing dot) rejected by dockerTarget.
  const symOther = join(root, 'sym-other');
  symlinkSync(otherDir, symOther, 'dir');
  await assert.rejects(() => dockerTarget(symOther + '/../dep'), /Invalid local deployment file/);
  await assert.rejects(() => dockerTarget(depDir + '/'), /Invalid local deployment file/);
  await assert.rejects(() => dockerTarget(depDir + '/.'), /Invalid local deployment file/);

  // Hardlinked files (nlink > 1) rejected.
  const hardPorts = join(root, 'hard-ports.json');
  linkSync(join(depDir, 'ports.json'), hardPorts);
  await assert.rejects(() => dockerTarget(depDir), /Invalid local deployment file/);
  rmSync(hardPorts);

  const hardCfg = join(root, 'hard-cfg.cfg');
  linkSync(join(depDir, 'runtime.cfg'), hardCfg);
  await assert.rejects(() => dockerTarget(depDir), /Invalid local deployment file/);
  rmSync(hardCfg);

  const hardPreset = join(root, 'hard-preset.json');
  linkSync(preset, hardPreset);
  await assert.rejects(() => clientTarget(undefined, preset), /Invalid local deployment file/);
  rmSync(hardPreset);

  // Directory in place of regular file rejected.
  const dirAsFile = join(root, 'dir-as-file.json');
  mkdirSync(dirAsFile);
  await assert.rejects(() => clientTarget(undefined, dirAsFile), /Invalid local deployment file/);

  // FIFO non-regular file guard (run in short-timeout child so it can never hang).
  const fifoDep = join(root, 'fifo-dep');
  mkdirSync(fifoDep);
  const fifoPorts = join(fifoDep, 'ports.json');
  if (tryMkfifo(fifoPorts)) {
    writeFileSync(join(fifoDep, 'runtime.cfg'), VALID_CFG);
    const modUrl = new URL('../lib/deployment.js', import.meta.url).href;
    const probe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { dockerTarget, clientTarget } from ${JSON.stringify(modUrl)};` +
        `let ok = 0;` +
        `try { await dockerTarget(${JSON.stringify(fifoDep)}); } catch { ok++; }` +
        `try { await clientTarget(undefined, ${JSON.stringify(fifoPorts)}); } catch { ok++; }` +
        `if (ok !== 2) process.exit(1);`,
      ],
      { encoding: 'utf8', timeout: 3000 },
    );
    assert.equal(probe.status, 0, `FIFO probe failed/timed out: ${probe.stderr}`);
  }

  // Path traversal, NUL, backslash, trailing dot/space, and invalid URL schemes.
  for (const bad of TRAVERSAL_PATHS) {
    await assert.rejects(() => dockerTarget(bad), err => !err.message.includes(canary));
    if (bad === undefined) continue;
    if (typeof bad === 'string' && bad.startsWith('/') && !bad.includes('\0')) {
      // Nonexistent absolute path triggers ENOENT in realPathOf(), which clientTarget maps to absent preset.
      assert.deepEqual(await clientTarget(undefined, bad), { host: '', port: '' });
    } else {
      await assert.rejects(() => clientTarget(undefined, bad), err => !err.message.includes(canary));
    }
  }
  for (const badUrl of [
    new URL('http://127.0.0.1/server-address.json'),
    new URL('data:application/json,{}'),
    new URL('file:///tmp/bad%00name.json'),
  ]) {
    await assert.rejects(() => clientTarget(undefined, badUrl), err => !err.message.includes(canary));
  }

  // Truncated prefixes of valid ports.json, runtime.cfg, and preset must all fail closed.
  const fullPorts = validPortsText();
  for (let len = 0; len < fullPorts.length; len++) {
    writeFileSync(join(depDir, 'ports.json'), fullPorts.slice(0, len));
    await assert.rejects(() => dockerTarget(depDir));
  }
  writeFileSync(join(depDir, 'ports.json'), fullPorts);
  for (let len = 0; len < VALID_CFG.length - 1; len++) {
    writeFileSync(join(depDir, 'runtime.cfg'), VALID_CFG.slice(0, len));
    await assert.rejects(() => dockerTarget(depDir));
  }
  writeFileSync(join(depDir, 'runtime.cfg'), VALID_CFG);

  // Short-read simulation via FileHandle.prototype.read returning 1..7 bytes at a time.
  const probeHandle = await openPromise(preset, 'r');
  const fhProto = Object.getPrototypeOf(probeHandle);
  await probeHandle.close();
  const origRead = fhProto.read;
  fhProto.read = async function patchedRead(buffer, offset, length, position) {
    const cap = Math.max(1, Math.min(length, randInt(rng, 1, 7)));
    return origRead.call(this, buffer, offset, cap, position);
  };
  try {
    assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });
    assert.deepEqual(await clientTarget(undefined, preset), { host: '192.0.2.10', port: 49153 });
  } finally {
    fhProto.read = origRead;
  }

  // Post-read realpathSync.native drift rejected without leaking canary path.
  const origNative = realpathSync.native;
  const portsPath = join(depDir, 'ports.json');
  let calls = 0;
  Object.defineProperty(realpathSync, 'native', {
    value(p) {
      if (p === portsPath) {
        calls++;
        if (calls >= 2) return join(root, 'swapped.json');
      }
      return origNative.call(this, p);
    },
    configurable: true,
  });
  try {
    await assert.rejects(() => dockerTarget(depDir), err => /Invalid local deployment file/.test(err.message) && !err.message.includes(canary));
    assert.ok(calls >= 2);
  } finally {
    Object.defineProperty(realpathSync, 'native', { value: origNative, configurable: true });
  }
});

