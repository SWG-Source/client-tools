// The scripts that build the game stop with a reason when something they need is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const skip = process.platform === 'win32' && 'the scripts need a Unix shell';
function folder(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-build-scripts-'));
  t.after(() => { spawnSync('chmod', ['-R', 'u+w', root]); rmSync(root, { recursive: true, force: true }); });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
    if (text.startsWith('#!')) chmodSync(join(root, name), 0o755);
  }
  return root;
}
const run = (command, args, options) => { const r = spawnSync(command, args, { encoding: 'utf8', timeout: 60000, ...options }); return { code: r.status, out: r.stdout + r.stderr }; };

test('a CommonJS file that the compiler writes inside native/ runs as one', t => {
  const root = folder(t, { 'native/build64/gen/pcre/dftables.js': "require('fs').writeSync(1, 'table');" });
  for (const name of ['package.json', 'native/package.json']) if (existsSync(name)) copyFileSync(name, join(root, name));
  const { code, out } = run(process.execPath, [join(root, 'native/build64/gen/pcre/dftables.js')]);
  assert.equal(code, 0, out);
  assert.equal(out, 'table');
});

function port(t) {
  const root = folder(t, {
    'flags.sh': 'SWG_BLD=$PWD/build64; SWG_STLPORT_LIB=$PWD/build64/libstlport.a; SWG_FLAGS_FILE=$PWD/flags.sh; SWG_FLAGS_SHA=0; CXXFLAGS=; INC=\n',
    'build3rd.sh': '#!/bin/sh\nmkdir -p build64/lib && echo "$1" > "build64/lib/$1.a"\n',
    'verify-src.sh': '#!/bin/sh\nexit 0\n', 'tree/x': '', 'build64/libstlport.a': 'stlport',
  });
  copyFileSync('native/build-all.sh', join(root, 'build-all.sh'));
  const env = { ...process.env, SWG_WASM64: '1', SWG_PORT_ROOT: root, SWG_SRC_TREE: join(root, 'tree'), SWG_ONLY_LIBS: 'pcre', SWG_FORMAT_GATE: '0', SWG_PARITY: '0' };
  return { root, build: () => run('bash', [join(root, 'build-all.sh')], { cwd: root, env }), sets: () => { try { return readdirSync(join(root, 'build/sets64')); } catch { return []; } } };
}

test('building only some libraries needs an earlier complete set', { skip }, t => {
  const { build, sets } = port(t), { code, out } = build();
  assert.notEqual(code, 0, out);
  assert.match(out, /SWG_ONLY_LIBS needs an earlier complete set/);
  assert.deepEqual(sets(), [], 'nothing is published');
});

test('with an earlier set, building only some libraries publishes all of them', { skip }, t => {
  const { root, build, sets } = port(t), old = join(root, 'build/sets64/earlier'), sum = name => run('sha256sum', [name], { cwd: join(root, 'build64/lib') }).out;
  mkdirSync(old, { recursive: true }); mkdirSync(join(root, 'build64/lib'));
  writeFileSync(join(root, 'build64/lib/zlib.a'), 'zlib'); writeFileSync(join(root, 'build64/lib/pcre.a'), 'before');
  writeFileSync(join(old, 'MANIFEST.sha256'), sum('pcre.a') + sum('zlib.a'));
  run('ln', ['-s', 'sets64/earlier', join(root, 'build/current64')]);
  const { code, out } = build();
  assert.equal(code, 0, out);
  const made = sets().filter(name => name !== 'earlier');
  assert.equal(made.length, 1, out);
  assert.deepEqual(readdirSync(join(root, 'build/sets64', made[0])).filter(name => name.endsWith('.a')).sort(), ['pcre.a', 'zlib.a']);
});

function scan(t, { compiler = '#!/bin/sh\necho "x.cpp:1:1: warning: seen"\n', sources = ['a.cpp', 'b.cpp'] } = {}) {
  const root = folder(t, {
    'port/flags.sh': `CXXFLAGS=; INC=; lib_inc() { :; }; lib_files() { printf '%s\\n' ${sources.join(' ')} | sed '/^$/d'; }\n`,
    'emsdk/emsdk_env.sh': '', ...(compiler ? { 'bin/em++': compiler } : {}),
  });
  // Only the ordinary commands, as on a computer that has none of the authors' own tools.
  for (const name of ['bash', 'sh', 'rm', 'mkdir', 'cat', 'xargs', 'md5sum', 'cut', 'grep', 'sort', 'wc', 'sed', 'dirname', 'ls']) {
    mkdirSync(join(root, 'bin'), { recursive: true });
    run('sh', ['-c', 'ln -s "$(command -v "$0")" "$1"', name, join(root, 'bin', name)]);
  }
  return run('bash', ['native/tools/wasm64-audit/scan.sh', '64', join(root, 'out')],
    { env: { PATH: join(root, 'bin'), EMSDK: join(root, 'emsdk'), SWG_PORT_ROOT: join(root, 'port'), SCAN_LIBS: 'one:shared' } });
}

test('the format check reads every file without tools from elsewhere', { skip }, t => {
  const { code, out } = scan(t);
  assert.equal(code, 0, out);
  assert.match(out, /files=2 failed=0 warnings=1/);
});

test('the format check fails when it has checked nothing', { skip }, t => {
  for (const options of [{ sources: [''] }, { compiler: '' }]) {
    const { code, out } = scan(t, options);
    assert.notEqual(code, 0, out);
    assert.doesNotMatch(out, /failed=0 /);
  }
});

test('the Web Client commands build and serve the same native-app directory', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(scripts['build:web'], 'node native/build-web.mjs');
  assert.equal(scripts.web, 'node server.js --native-app native-app');
  assert.equal(scripts['web:multi'], 'node server.js --shared-gpu --native-app native-app-multi');
  assert.equal(scripts.start, 'node server.js');
  const setup = readFileSync('native/README.md', 'utf8');
  assert.match(setup, /^npm run build:web -- --check$/m);
  assert.match(setup, /^npm run build:web$/m);
  assert.match(setup, /^npm run web$/m);
});

test('the Web Client build entry point rejects invalid arguments before touching the checkout', t => {
  const root = folder(t);
  const check = (args, jobs = '2') => run(process.execPath, ['native/build-web.mjs', ...args],
    { env: { ...process.env, JOBS: jobs, EMSDK: root } });
  assert.match(check(['--check', 'extra']).out, /usage: npm run build:web/);
  if (process.platform !== 'linux' || Number(process.versions.node.split('.')[0]) < 24) return;
  for (const jobs of ['-4', '0', '1.5', '8 other']) assert.match(check(['--check'], jobs).out, /positive integer/);
  const failure = check(['--check']);
  assert.equal(failure.code, 2);
  assert.match(failure.out, /set EMSDK/);
  assert.deepEqual(readdirSync(root), []);
});
