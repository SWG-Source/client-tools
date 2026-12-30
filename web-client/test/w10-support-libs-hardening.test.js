import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { clientTarget, dockerTarget } from '../lib/deployment.js';
import { sameRealPath } from '../lib/native-cfg-includes.js';

function makeTemp(t, prefix = 'w10-hardening-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeValidDeployment(dir, { bomPorts = false, bomCfg = false } = {}) {
  const ports = (bomPorts ? '\uFEFF' : '') + JSON.stringify({
    public_udp: { login: [49153], connection: [49154] },
  });
  const cfg = (bomCfg ? '\uFEFF' : '') + '[LoginServer]\r\nvalidateStationKey=false\r\ndoSessionLogin=false\r\n';
  writeFileSync(join(dir, 'ports.json'), ports);
  writeFileSync(join(dir, 'runtime.cfg'), cfg);
}

test('W10 deployment: parseUniqueJson, BOM stripping, absolute dir, realpath, nlink, empty file, own-keys, error wrapping, and explicit dir warning', async t => {
  const canary = 'SYN_W10_DEPLOY_HOST_CANARY';
  const root = makeTemp(t, `w10-dep-${canary}-`);
  const depDir = join(root, 'dep');
  mkdirSync(depDir);
  writeValidDeployment(depDir, { bomPorts: true, bomCfg: true });

  // Leading UTF-8 BOM accepted consistently in both ports.json and runtime.cfg.
  assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });

  // Relative directory rejected.
  await assert.rejects(() => dockerTarget('relative/dep'), /SWG_DEPLOYMENT/);

  // Duplicate keys rejected in ports.json and server-address.json.
  writeFileSync(
    join(depDir, 'ports.json'),
    '{"public_udp":{"login":[49153],"login":[49155],"connection":[49154]}}',
  );
  await assert.rejects(() => dockerTarget(depDir), /ports manifest/i);

  const preset = join(root, 'server-address.json');
  writeFileSync(preset, '\uFEFF{"host":"192.0.2.10","host":"192.0.2.11","port":49153}');
  await assert.rejects(() => clientTarget(undefined, preset), /preset/i);

  // Valid BOM-prefixed preset still loads.
  writeFileSync(preset, '\uFEFF{"host":"192.0.2.10","port":49153}');
  assert.deepEqual(await clientTarget(undefined, preset), { host: '192.0.2.10', port: 49153 });

  // Symlinked parent directory rejected by realpathSync.native check.
  const linkDir = join(root, 'dep-link');
  symlinkSync(depDir, linkDir);
  writeValidDeployment(depDir);
  await assert.rejects(() => dockerTarget(linkDir), /Invalid local deployment file/);

  // Hardlinked ports.json and preset rejected (nlink !== 1n).
  const hardPorts = join(root, 'hard-ports.json');
  linkSync(join(depDir, 'ports.json'), hardPorts);
  await assert.rejects(() => dockerTarget(depDir), /Invalid local deployment file/);
  rmSync(hardPorts);

  const hardPreset = join(root, 'hard-preset.json');
  linkSync(preset, hardPreset);
  await assert.rejects(() => clientTarget(undefined, preset), /Invalid local deployment file/);
  rmSync(hardPreset);
  rmSync(preset);

  // Empty (0-byte) ports.json rejected.
  writeFileSync(join(depDir, 'ports.json'), '');
  await assert.rejects(() => dockerTarget(depDir), /Invalid local deployment file/);

  // FS error wrapping preserves error.code and strips host paths.
  const missingDep = join(root, 'missing-dep');
  await assert.rejects(
    () => dockerTarget(missingDep),
    err => err.code === 'ENOENT' && !err.message.includes(canary) && !err.message.includes(missingDep),
  );

  // Prototype pollution on Object.prototype / Array.prototype cannot satisfy own-property checks.
  writeValidDeployment(depDir);
  const missingUdpDir = join(root, 'no-udp');
  mkdirSync(missingUdpDir);
  writeFileSync(join(missingUdpDir, 'ports.json'), '{}');
  writeFileSync(join(missingUdpDir, 'runtime.cfg'), '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n');
  const savedUdp = Object.getOwnPropertyDescriptor(Object.prototype, 'public_udp');
  const savedZero = Object.getOwnPropertyDescriptor(Array.prototype, 0);
  try {
    Object.defineProperty(Object.prototype, 'public_udp', {
      value: { login: [49153], connection: [49154] },
      configurable: true,
    });
    await assert.rejects(() => dockerTarget(missingUdpDir), /ports manifest/i);

    writeFileSync(join(missingUdpDir, 'ports.json'), '{"public_udp":{"login":[],"connection":[]}}');
    Object.defineProperty(Array.prototype, 0, { value: 49153, writable: true, configurable: true });
    await assert.rejects(() => dockerTarget(missingUdpDir), /ports manifest/i);
  } finally {
    if (savedUdp) Object.defineProperty(Object.prototype, 'public_udp', savedUdp);
    else delete Object.prototype.public_udp;
    if (savedZero) Object.defineProperty(Array.prototype, 0, savedZero);
    else delete Array.prototype[0];
  }

  // Explicit directory !== undefined emits warning on ENOENT even when SWG_DEPLOYMENT is unset;
  // undefined directory emits no warning.
  const savedEnv = process.env.SWG_DEPLOYMENT;
  const origWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    delete process.env.SWG_DEPLOYMENT;
    assert.deepEqual(await clientTarget(undefined, join(root, 'absent-preset.json')), { host: '', port: '' });
    assert.equal(warnings.length, 0);
    assert.deepEqual(await clientTarget(missingDep, join(root, 'absent-preset.json')), { host: '', port: '' });
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0][1], 'ENOENT');
  } finally {
    console.warn = origWarn;
    if (savedEnv === undefined) delete process.env.SWG_DEPLOYMENT;
    else process.env.SWG_DEPLOYMENT = savedEnv;
  }
});

test('W10 sameRealPath: POSIX exact match and win32 NTFS case-safe non-symlink verification across deployment', async t => {
  const root = makeTemp(t, 'w10-same-rp-');
  const realSub = join(root, 'realSub');
  mkdirSync(realSub);
  const realFile = join(realSub, 'sample.cfg');
  writeFileSync(realFile, 'ok=1\n');
  const symDir = join(root, 'symDir');
  symlinkSync(realSub, symDir, 'dir');
  const symFile = join(realSub, 'sym.cfg');
  symlinkSync(realFile, symFile, 'file');

  // Non-strings, empty strings, and NUL bytes always fail closed.
  for (const [a, b] of [[null, realFile], [realFile, undefined], ['', ''], ['a\0b', 'a\0b']]) {
    assert.equal(sameRealPath(a, b), false);
  }
  assert.equal(sameRealPath(realFile, realFile), true);
  if (process.platform !== 'win32') {
    assert.equal(sameRealPath(realFile, join(realSub, 'SAMPLE.CFG')), false);
  }

  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const origNative = realpathSync.native;
  const upperBase = p => join(dirname(p), basename(p).toUpperCase());
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    // Real non-symlink path accepts same-length case difference on win32.
    assert.equal(sameRealPath(realFile, join(realSub, 'SAMPLE.CFG')), true);
    // Length mismatch, trailing slash, dot-segments, and different names fail closed.
    assert.equal(sameRealPath(realFile, join(realSub, 'SAMPLE.CF')), false);
    assert.equal(sameRealPath(realSub + '/', realSub.toUpperCase() + '/'), false);
    assert.equal(sameRealPath(`${realSub}/../realSub/sample.cfg`, `${realSub}/../REALSUB/SAMPLE.CFG`), false);
    // Any symlinked intermediate dir or leaf fails closed even with case-only difference.
    assert.equal(sameRealPath(join(symDir, 'sample.cfg'), join(symDir, 'SAMPLE.CFG')), false);
    assert.equal(sameRealPath(symFile, join(realSub, 'SYM.CFG')), false);

    // deployment.js: dockerTarget + readRegularText accept NTFS case diff, reject mid-read drift and symlinked dirs.
    const depDir = join(root, 'depWin');
    mkdirSync(depDir);
    writeValidDeployment(depDir);
    const depLink = join(root, 'depSym');
    symlinkSync(depDir, depLink, 'dir');
    const portsPath = join(depDir, 'ports.json');
    const cfgPath = join(depDir, 'runtime.cfg');
    let driftPorts = false;
    let portsCalls = 0;
    Object.defineProperty(realpathSync, 'native', {
      value(p) {
        if (p === depDir || p === depLink || p === cfgPath) return upperBase(p);
        if (p === portsPath) {
          portsCalls++;
          return driftPorts && portsCalls >= 2 ? portsPath : upperBase(p);
        }
        return origNative.call(this, p);
      },
      configurable: true,
    });
    assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });
    await assert.rejects(() => dockerTarget(depLink), /Invalid local deployment file/);
    driftPorts = true;
    portsCalls = 0;
    await assert.rejects(() => dockerTarget(depDir), /Invalid local deployment file/);
  } finally {
    Object.defineProperty(realpathSync, 'native', { value: origNative, configurable: true });
    Object.defineProperty(process, 'platform', origPlatform);
  }
});

test('deployment: rejects runtime.cfg preamble spoofing [LoginServer] and sanitizes invalid UTF-8 errors', async t => {
  const canary = 'SYN_DEPLOY_PREAMBLE_CANARY';
  const root = makeTemp(t, `dep-preamble-${canary}-`);
  const depDir = join(root, 'dep');
  mkdirSync(depDir);
  writeValidDeployment(depDir);

  // Preamble without leading '[' must not spoof [LoginServer].
  for (const spoof of [
    'LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n',
    '  LoginServer]\r\nvalidateStationKey=false\r\ndoSessionLogin=false\r\n',
    '\uFEFFLoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n',
  ]) {
    writeFileSync(join(depDir, 'runtime.cfg'), spoof);
    await assert.rejects(() => dockerTarget(depDir), /password-free LoginServer/);
  }

  // Spoofed preamble before a real [LoginServer] section does not count as a duplicate section.
  writeFileSync(
    join(depDir, 'runtime.cfg'),
    'LoginServer]\nvalidateStationKey=true\n[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n',
  );
  assert.deepEqual(await dockerTarget(depDir), { host: '127.0.0.1', port: 49153, gamePort: 49154 });

  // Invalid UTF-8 throws sanitized Error('Invalid local deployment file.'), not raw TypeError.
  writeFileSync(join(depDir, 'ports.json'), Buffer.from([0x7b, 0xff, 0x7d]));
  await assert.rejects(
    () => dockerTarget(depDir),
    err => err.constructor === Error && err.message === 'Invalid local deployment file.' &&
      err.code === undefined && !err.message.includes(canary),
  );
});
