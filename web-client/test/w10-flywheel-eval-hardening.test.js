import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const FLYWHEEL_SRC = join(REPO_ROOT, 'tools', 'flywheel-eval.mjs');
const REMOTES_SRC = join(REPO_ROOT, 'tools', 'flywheel-remotes.mjs');
const VALID_FORK_URL = 'https://git.invalid/Archive-Team/sample-project.git';
const MAX_INPUT_FILE_BYTES = 8 * 1024 * 1024;

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTempDir(t, prefix = 'w10-eval-harden-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runGit(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: CPU_ENV });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
}

function makeFakeRepo(t, { testSrc, testName = 'smoke.test.js' } = {}) {
  const root = makeTempDir(t);
  const repo = join(root, 'repo');
  const out = join(root, 'out');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  mkdirSync(out, { recursive: true });

  const script = join(repo, 'tools', 'flywheel-eval.mjs');
  copyFileSync(FLYWHEEL_SRC, script);
  copyFileSync(REMOTES_SRC, join(repo, 'tools', 'flywheel-remotes.mjs'));
  symlinkSync(join(REPO_ROOT, 'package.json'), join(repo, 'package.json'));
  symlinkSync(join(REPO_ROOT, 'server.js'), join(repo, 'server.js'));
  symlinkSync(join(REPO_ROOT, 'lib'), join(repo, 'lib'));
  symlinkSync(join(REPO_ROOT, 'public'), join(repo, 'public'));

  writeFileSync(
    join(repo, 'test', testName),
    testSrc ?? "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('smoke', () => assert.equal(1, 1));\n",
    'utf8',
  );

  runGit(repo, ['init', '-b', 'work-branch']);
  runGit(repo, ['config', 'user.name', 'Test User']);
  runGit(repo, ['config', 'user.email', 'test@example.invalid']);
  runGit(repo, ['commit', '--allow-empty', '-m', 'init synthetic repo']);
  runGit(repo, ['remote', 'add', 'origin', 'https://git.invalid/Central/sample-project.git']);
  runGit(repo, ['remote', 'set-url', '--push', 'origin', 'no_push']);
  runGit(repo, ['remote', 'add', 'fork', VALID_FORK_URL]);

  return { root, repo, out, script, reportPath: join(out, 'latest.json') };
}

function runEval(cwd, script, args, extraEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...CPU_ENV, ...extraEnv },
    timeout: 15_000,
  });
}

test('W9 #9: runGateTests strips LD_PRELOAD, LD_LIBRARY_PATH, NODE_PATH, NODE_OPTIONS, and NODE_TEST_CONTEXT', (t) => {
  const { repo, script, reportPath } = makeFakeRepo(t, {
    testSrc: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('env sanitized', () => {",
      "  for (const key of ['LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_PATH', 'NODE_OPTIONS']) {",
      "    assert.equal(process.env[key], undefined, `${key} leaked into test child`);",
      "  }",
      "  // node --test sets NODE_TEST_CONTEXT=child-v8 for isolated children, so verify caller sentinel was stripped.",
      "  assert.notEqual(process.env.NODE_TEST_CONTEXT, 'sentinel-from-caller', 'NODE_TEST_CONTEXT leaked from caller');",
      "});",
    ].join('\n') + '\n',
  });

  const src = readFileSync(FLYWHEEL_SRC, 'utf8');
  for (const key of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH']) {
    assert.match(src, new RegExp(`delete env\\.${key};`));
  }

  const res = runEval(repo, script, ['--report', reportPath], {
    LD_PRELOAD: '/nonexistent/preload.so',
    LD_LIBRARY_PATH: '/nonexistent/lib',
    NODE_PATH: '/nonexistent/node_modules',
    NODE_OPTIONS: '--max-old-space-size=512',
    NODE_TEST_CONTEXT: 'sentinel-from-caller',
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(sc.ok, true);
  assert.equal(sc.gates.tests.ok, true);
  assert.equal(sc.gates.tests.pass, 1);
});

test('W9 #11: rejects symlinked and non-directory parent dirs on reportPath/historyPath before mkdirSync or writes', (t) => {
  const { root, repo, script } = makeFakeRepo(t);
  const realDir = join(root, 'real-dir');
  mkdirSync(realDir, { recursive: true });
  const symDir = join(root, 'sym-dir');
  symlinkSync(realDir, symDir, 'dir');

  // 1. Direct symlinked parent dir.
  const directReport = join(symDir, 'latest.json');
  const r1 = runEval(repo, script, ['--report', directReport]);
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /parent directory must not be a symlink/);
  assert.deepEqual(readdirSync(realDir), []);

  // 2. Nonexistent nested subdir under symlinked parent must fail before mkdirSync.
  const nestedReport = join(symDir, 'nested', 'deep', 'latest.json');
  const r2 = runEval(repo, script, ['--report', nestedReport]);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /parent directory must not be a symlink/);
  assert.equal(existsSync(join(realDir, 'nested')), false);

  // 3. Regular file as parent path must fail cleanly.
  const blockerFile = join(root, 'blocker');
  writeFileSync(blockerFile, 'nope\n', 'utf8');
  const r3 = runEval(repo, script, ['--report', join(blockerFile, 'latest.json')]);
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /parent path is not a directory/);

  // 4. Default report path rejects symlinked .local inside repo.
  const externalLocal = join(root, 'ext-local');
  mkdirSync(externalLocal, { recursive: true });
  symlinkSync(externalLocal, join(repo, '.local'), 'dir');
  const r4 = runEval(repo, script, []);
  assert.equal(r4.status, 1);
  assert.match(r4.stderr, /parent directory must not be a symlink/);
  assert.deepEqual(readdirSync(externalLocal), []);

  // 5. Locked guards remain present and parent check runs both before tests and before mkdirSync.
  const src = readFileSync(FLYWHEEL_SRC, 'utf8');
  assert.match(src, /constants\.O_NOFOLLOW/);
  assert.match(src, /constants\.O_NONBLOCK/);
  assert.match(src, /openSync\(tmp,\s*'wx',\s*0o666\)/);
  assert.match(src, /OS_ROOT_PREFIX_DIRS/);
  assert.equal((src.match(/assertNoSymlinkParent\(reportPath,/g) || []).length, 2);
});

test('W9 #13: main() uses process.exitCode while preserving double-signal process.exit inside runGateNativeProbe', (t) => {
  const src = readFileSync(FLYWHEEL_SRC, 'utf8');
  const mainStart = src.indexOf('async function main()');
  assert.ok(mainStart > 0);
  const mainTail = src.slice(mainStart);
  assert.doesNotMatch(mainTail, /process\.exit\(/);
  assert.match(mainTail, /process\.exitCode = testsGate\.parentSignal === 'SIGINT' \? 130 : 143;\s*return;/);
  assert.match(mainTail, /process\.exitCode = ok \? 0 : 1;/);
  assert.match(mainTail, /main\(\)\.catch\([\s\S]*process\.exitCode = 1;/);

  // Double-signal process.exit inside runGateNativeProbe stays intact.
  const probeStart = src.indexOf('async function runGateNativeProbe()');
  const probeEnd = src.indexOf('function runGatePins(', probeStart);
  assert.ok(probeStart > 0 && probeEnd > probeStart);
  const probeSrc = src.slice(probeStart, probeEnd);
  assert.match(probeSrc, /process\.exit\(interruptedSignal === 'SIGINT' \? 130 : 143\)/);

  // End-to-end exitCode=0 on healthy run.
  const { repo, script, reportPath } = makeFakeRepo(t);
  const res = runEval(repo, script, ['--report', reportPath]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test('W9 #14: --counts uses parseUniqueJson and reject duplicate keys', (t) => {
  const { root, repo, script, reportPath } = makeFakeRepo(t);

  const dupCounts = join(root, 'dup-counts.json');
  writeFileSync(dupCounts, '{"owned":1,"owned":2}', 'utf8');
  const rCounts = runEval(repo, script, ['--counts', dupCounts, '--report', reportPath]);
  assert.equal(rCounts.status, 1);
  assert.match(rCounts.stderr, /flywheel error:/);
  assert.equal(existsSync(reportPath), false);

  const nestedDupCounts = join(root, 'nested-dup-counts.json');
  writeFileSync(nestedDupCounts, '{"meta":{"a":1,"a":2}}', 'utf8');
  const rNested = runEval(repo, script, ['--counts', nestedDupCounts, '--report', reportPath]);
  assert.equal(rNested.status, 1);
  assert.match(rNested.stderr, /flywheel error:/);
  assert.equal(existsSync(reportPath), false);

  // Valid unique-key JSON for --counts still succeeds.
  const okCounts = join(root, 'ok-counts.json');
  writeFileSync(okCounts, '{"owned":10,"unowned":2}', 'utf8');
  const rOk = runEval(repo, script, ['--counts', okCounts, '--report', reportPath]);
  assert.equal(rOk.status, 0, rOk.stderr || rOk.stdout);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.deepEqual(sc.parity, { owned: 10, unowned: 2 });
});

test('W9 #15: readRegularFileUtf8 enforces size cap, chunked readSync, and fatal UTF-8 decode', (t) => {
  const { root, repo, script, reportPath } = makeFakeRepo(t);
  const src = readFileSync(FLYWHEEL_SRC, 'utf8');
  assert.match(src, /new TextDecoder\('utf-8', \{ fatal: true, ignoreBOM: true \}\)/);
  assert.match(src, /readSync\(fd, block, 0, Math\.min\(block\.length, maxBytes \+ 1 - total\), total\)/);
  assert.doesNotMatch(src, /\breadFileSync\b/);

  // Oversized input files are rejected before reading or writing report.
  const bigFile = join(root, 'big.json');
  writeFileSync(bigFile, '', 'utf8');
  truncateSync(bigFile, MAX_INPUT_FILE_BYTES + 1);
  for (const flag of ['--indices', '--counts']) {
    const res = runEval(repo, script, [flag, bigFile, '--report', reportPath]);
    assert.equal(res.status, 1, `${flag} should reject oversized file`);
    assert.match(res.stderr, new RegExp(`${flag} file exceeds ${MAX_INPUT_FILE_BYTES} bytes`));
    assert.equal(existsSync(reportPath), false);
  }

  // Invalid UTF-8 bytes are rejected via fatal TextDecoder.
  const badUtf8 = join(root, 'bad-utf8.json');
  writeFileSync(badUtf8, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  for (const flag of ['--indices', '--counts']) {
    const res = runEval(repo, script, [flag, badUtf8, '--report', reportPath]);
    assert.equal(res.status, 1, `${flag} should reject invalid UTF-8`);
    assert.match(res.stderr, new RegExp(`${flag} file contains invalid UTF-8`));
    assert.equal(existsSync(reportPath), false);
  }
});

test('W9 #20: unused spawnSync import is removed while pass > 0 gate semantics stay intact', (t) => {
  const src = readFileSync(FLYWHEEL_SRC, 'utf8');
  assert.doesNotMatch(src, /\bspawnSync\b/);
  assert.match(src, /&& pass > 0;/);

  // A suite with 1 skipped test and 0 passed tests must still fail the gate.
  const { repo, script, reportPath } = makeFakeRepo(t, {
    testSrc: "import test from 'node:test';\ntest('only skip', { skip: true }, () => {});\n",
  });
  const res = runEval(repo, script, ['--report', reportPath]);
  assert.equal(res.status, 1);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(sc.ok, false);
  assert.equal(sc.gates.tests.ok, false);
  assert.equal(sc.gates.tests.tests, 1);
  assert.equal(sc.gates.tests.pass, 0);
  assert.equal(sc.gates.tests.skipped, 1);
});

function extractFunctionVm(fnNames, extraGlobals = {}) {
  const src = readFileSync(FLYWHEEL_SRC, 'utf8');
  const lines = src.split('\n');
  const chunks = [];
  for (const fnName of fnNames) {
    const start = lines.findIndex((line) => line.startsWith(`function ${fnName}(`) || line.startsWith(`async function ${fnName}(`));
    assert.ok(start >= 0, `flywheel-eval.mjs missing ${fnName}`);
    let depth = 0;
    for (let i = start; i < lines.length; i++) {
      for (const ch of lines[i]) {
        if (ch === '{') depth++;
        if (ch === '}') depth--;
      }
      chunks.push(lines[i]);
      if (depth === 0 && i >= start) break;
    }
  }
  const returnName = fnNames[fnNames.length - 1];
  chunks.push(returnName);
  const ctx = Object.assign(Object.create(null), extraGlobals);
  return vm.runInNewContext(chunks.join('\n'), ctx, { filename: 'flywheel-eval.mjs' });
}

test('W10-EVAL #1: buildParentStopRoots rejects symlinked TMPDIR and symlinked cwd', (t) => {
  const { root, repo, script } = makeFakeRepo(t);
  const realDir = join(root, 'real-tmp');
  mkdirSync(realDir, { recursive: true });
  const symTmp = join(root, 'sym-tmp');
  symlinkSync(realDir, symTmp, 'dir');

  // 1. Symlinked TMPDIR with report directly inside symlinked TMPDIR must fail.
  const r1 = runEval(repo, script, ['--report', join(symTmp, 'latest.json')], { TMPDIR: symTmp });
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /parent directory must not be a symlink/);
  assert.deepEqual(readdirSync(realDir), []);

  // 2. Symlinked TMPDIR with nested nonexistent subdir must fail before mkdirSync.
  const r2 = runEval(repo, script, ['--report', join(symTmp, 'sub', 'latest.json')], { TMPDIR: symTmp });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /parent directory must not be a symlink/);
  assert.equal(existsSync(join(realDir, 'sub')), false);

  // 3. Symlinked cwd with relative --report: verify both CLI behavior and
  // buildParentStopRoots + assertNoSymlinkParent with an unresolved symlinked cwd.
  const realCwd = join(root, 'real-cwd');
  mkdirSync(realCwd, { recursive: true });
  const symCwd = join(root, 'sym-cwd');
  symlinkSync(realCwd, symCwd, 'dir');
  const { buildParentStopRoots, assertNoSymlinkParent } = (() => {
    const src = readFileSync(FLYWHEEL_SRC, 'utf8');
    const start = src.indexOf('const OS_ROOT_PREFIX_DIRS =');
    const end = src.indexOf('function readRegularFileUtf8(', start);
    assert.ok(start > 0 && end > start);
    return vm.runInNewContext(
      `${src.slice(start, end)}\n({ buildParentStopRoots, assertNoSymlinkParent })`,
      Object.assign(Object.create(null), {
        relative,
        resolve,
        sep,
        isAbsolute,
        dirname,
        realpathSync,
        lstatSync,
        tmpdir: () => symTmp,
        repoRoot: repo,
        process: { cwd: () => symCwd },
      }),
    );
  })();
  const symTmpRoots = buildParentStopRoots(join(symTmp, 'latest.json'), join(symTmp, 'latest.json'));
  assert.equal(symTmpRoots.has(symTmp), false, 'unresolved symlinked TMPDIR must not be in stopRoots');
  assert.equal(symTmpRoots.has(realpathSync(symTmp)), true, 'resolved TMPDIR should be in stopRoots');
  assert.throws(
    () => assertNoSymlinkParent(join(symTmp, 'latest.json'), '--report', symTmpRoots),
    /parent directory must not be a symlink/,
  );
  const symCwdRoots = buildParentStopRoots(join(symCwd, 'out', 'latest.json'), './out/latest.json');
  assert.equal(symCwdRoots.has(symCwd), false, 'unresolved symlinked cwd must not be in stopRoots');
  assert.throws(
    () => assertNoSymlinkParent(join(symCwd, 'out', 'latest.json'), '--report', symCwdRoots),
    /parent directory must not be a symlink/,
  );

  // 4. Real target directory still succeeds even when TMPDIR points to a symlink to it.
  const okReport = join(realDir, 'ok.json');
  const r4 = runEval(repo, script, ['--report', okReport], { TMPDIR: symTmp });
  assert.equal(r4.status, 0, r4.stderr || r4.stdout);
  assert.equal(JSON.parse(readFileSync(okReport, 'utf8')).ok, true);
});

test('W10-EVAL #2: --indices uses parseUniqueJson before parsePins and rejects duplicate keys', (t) => {
  const { root, repo, script, reportPath } = makeFakeRepo(t);
  const sha = createHash('sha256').update(Buffer.alloc(64, 1)).digest('hex');

  const dupIndices = join(root, 'dup-indices.json');
  writeFileSync(
    dupIndices,
    `[{"name":"bad.toc","name":"sku0_client.toc","role":"stock","priority":0,"bytes":64,"head":64,"sha256":"${sha}","indexHash":null}]`,
    'utf8',
  );
  const rDup = runEval(repo, script, ['--indices', dupIndices, '--report', reportPath]);
  assert.equal(rDup.status, 1);
  assert.match(rDup.stderr, /flywheel error:/);
  assert.equal(existsSync(reportPath), false);

  const dupNestedIndices = join(root, 'dup-nested-indices.json');
  writeFileSync(
    dupNestedIndices,
    `[{"name":"sku0_client.toc","role":"stock","priority":0,"bytes":64,"head":64,"sha256":"${sha}","indexHash":{"a":1,"a":2}}]`,
    'utf8',
  );
  const rNested = runEval(repo, script, ['--indices', dupNestedIndices, '--report', reportPath]);
  assert.equal(rNested.status, 1);
  assert.match(rNested.stderr, /flywheel error:/);
  assert.equal(existsSync(reportPath), false);

  const okIndices = join(root, 'ok-indices.json');
  writeFileSync(
    okIndices,
    JSON.stringify([{ name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: 64, head: 64, sha256: sha, indexHash: null }]),
    'utf8',
  );
  const rOk = runEval(repo, script, ['--indices', okIndices, '--report', reportPath]);
  assert.equal(rOk.status, 0, rOk.stderr || rOk.stdout);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.deepEqual(sc.gates.pins.indices, { path: okIndices, count: 1 });
});

test('W10-EVAL #3: runGateNativeProbe returns ok:false cleanly on null srv, non-200 HTTP, malformed JSON, and missing fields', async () => {
  const makeStubProbe = (gatewayImpl, httpGetImpl) => {
    const tmpDirs = [];
    const probe = extractFunctionVm(['runGateNativeProbe'], {
      mkdtempSync: (prefix) => {
        const d = mkdtempSync(prefix);
        tmpDirs.push(d);
        return d;
      },
      tmpdir,
      join,
      rmSync,
      mkdirSync,
      writeFileSync,
      Buffer,
      process: Object.assign(new EventEmitter(), { exit: () => {} }),
      gateway: gatewayImpl,
      httpGet: httpGetImpl,
    });
    return { probe, cleanup: () => tmpDirs.forEach(d => rmSync(d, { recursive: true, force: true })) };
  };

  const makeMockServer = (addressVal) => {
    const s = new EventEmitter();
    s.listening = true;
    s.listen = (_port, _host, cb) => cb();
    s.address = () => addressVal;
    s.close = (cb) => cb();
    s.closeAllConnections = () => {};
    return s;
  };

  // Case A: gateway returns null.
  {
    const { probe, cleanup } = makeStubProbe(() => null, async () => { throw Error('should not be called'); });
    try {
      const res = await probe();
      assert.equal(res.ok, false);
      assert.deepEqual(Object.keys(res.checks), []);
    } finally { cleanup(); }
  }

  // Case B: srv.address() returns null.
  {
    const { probe, cleanup } = makeStubProbe(() => makeMockServer(null), async () => { throw Error('should not be called'); });
    try {
      const res = await probe();
      assert.equal(res.ok, false);
      assert.deepEqual(Object.keys(res.checks), []);
    } finally { cleanup(); }
  }

  // Case C: HTTP 500 with HTML body (non-200) must not throw SyntaxError.
  {
    const { probe, cleanup } = makeStubProbe(
      () => makeMockServer({ port: 12345 }),
      async () => ({ status: 500, headers: {}, body: Buffer.from('<html>500</html>') }),
    );
    try {
      const res = await probe();
      assert.equal(res.ok, false);
      assert.equal(res.checks.cfg200, false);
      assert.equal(res.checks.manifest200, false);
      assert.equal(res.checks.includedConfig, false);
      assert.equal(res.checks.includedMounts, false);
      assert.equal(res.checks.noExtraConfig, false);
      assert.equal(res.checks.noExtraArchive, false);
      assert.equal(res.checks.classicManifest, false);
      assert.equal(res.checks.args, false);
      assert.equal(res.checks.otherManifest, false);
      assert.equal(res.checks.restored, false);
    } finally { cleanup(); }
  }

  // Case D: HTTP 200 with malformed JSON and missing files/args must not throw.
  {
    let n = 0;
    const responses = [
      { status: 200, headers: {}, body: Buffer.from('{not-json') }, // cfg
      { status: 200, headers: {}, body: Buffer.from('{"edition":"source"}') }, // manifest missing files
      { status: 200, headers: {}, body: Buffer.from('{"edition":"historical"}') }, // second folder
      { status: 200, headers: {}, body: Buffer.from('{"edition":"historical"}') }, // its manifest, files missing
    ];
    const { probe, cleanup } = makeStubProbe(
      () => makeMockServer({ port: 12345 }),
      async (_port, path) => {
        if (path === '/native/config.json' || path === '/native/archive/manifest') {
          return responses[n++] ?? { status: 200, headers: {}, body: Buffer.from('null') };
        }
        return { status: 200, headers: {}, body: Buffer.from('') };
      },
    );
    try {
      const res = await probe();
      assert.equal(res.ok, false);
      assert.equal(res.checks.edition, false);
      assert.equal(res.checks.classicManifest, false);
      assert.equal(res.checks.args, false);
      assert.equal(res.checks.otherManifest, false);
      assert.equal(res.checks.restored, false);
    } finally { cleanup(); }
  }

  // A successful HTTP response still needs a valid archive identifier.
  {
    const launch = { edition: 'source', bootId: 'a'.repeat(32), args: ['--'] };
    const file = { name: 'starlance_patch_17.tre', id: 'invalid', priority: 1, bytes: 64 };
    const { probe, cleanup } = makeStubProbe(
      () => makeMockServer({ port: 12345 }),
      async (_port, path) => {
        assert.notEqual(path, '/native/archive/invalid');
        const value = path === '/native/config.json' ? launch : { edition: 'source', files: [file] };
        return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(value)) };
      },
    );
    try {
      const res = await probe();
      assert.equal(res.ok, false);
      assert.equal(res.checks.manifest200, true);
      assert.equal(res.checks.classicManifest, false);
      assert.equal(res.checks.archiveRange, false);
    } finally { cleanup(); }
  }
  // A folder scan that publishes unused files must fail even when the selected patch is valid.
  {
    const launch = { edition: 'source', bootId: 'a'.repeat(32), args: ['--'],
      cfgs: ['client.cfg', 'starlance.cfg', 'sector-7.inc', 'spare.cfg'] };
    const files = [
      { name: 'starlance_patch_17.tre', id: '1'.repeat(32), priority: 1, bytes: 64 },
      { name: 'starlance_patch_16.tre', id: '2'.repeat(32), priority: 0, bytes: 64 },
    ];
    const { probe, cleanup } = makeStubProbe(
      () => makeMockServer({ port: 12345 }),
      async (_port, path) => {
        const json = value => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(value)) });
        if (path === '/native/config.json') return json(launch);
        if (path === '/native/archive/manifest') return json({ edition: 'source', files });
        return { status: 404, headers: {}, body: Buffer.alloc(0) };
      },
    );
    try {
      const { ok, checks } = await probe();
      assert.equal(ok, false);
      assert.equal(checks.noExtraConfig, false);
      assert.equal(checks.noExtraArchive, false);
      assert.equal(checks.classicManifest, false);
    } finally { cleanup(); }
  }
});

test('W10-EVAL #4: runTestSuite clears outChunks/errChunks on overflow to avoid doubling buffer allocation', (t) => {
  const src = readFileSync(FLYWHEEL_SRC, 'utf8');
  const overflowStart = src.indexOf('const onOverflow = () => {');
  assert.ok(overflowStart > 0);
  const overflowBody = src.slice(overflowStart, src.indexOf('};', overflowStart));
  assert.match(overflowBody, /outChunks\.length = 0;/);
  assert.match(overflowBody, /errChunks\.length = 0;/);
  assert.match(src, /stdout: overflowed \? '' : Buffer\.concat\(outChunks\)\.toString\('utf8'\)/);
  assert.match(src, /stderr: overflowed \? '' : Buffer\.concat\(errChunks\)\.toString\('utf8'\)/);

  const { repo, script, reportPath } = makeFakeRepo(t, {
    testSrc: "import test from 'node:test'; test('flood', () => { const c = 'x'.repeat(65536); for (let i = 0; i < 300; i++) process.stdout.write(c); });\n",
  });
  const res = runEval(repo, script, ['--report', reportPath]);
  assert.equal(res.status, 1);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(sc.ok, false);
  assert.equal(sc.gates.tests.ok, false);
  assert.equal(sc.gates.tests.error, 'ENOBUFS');
});

test('W10-EVAL #5: redactSecrets redacts session=, security_token=, and apostrophe-containing quoted paths in linear time', () => {
  const redact = extractFunctionVm(['safeText', 'redactSecrets']);

  assert.equal(redact('session=sessSecret999'), 'session=[REDACTED]');
  assert.equal(redact('--session=sessSecret999'), '--session=[REDACTED]');
  assert.equal(redact('security_token=secTok999'), 'security_token=[REDACTED]');
  assert.equal(redact('--security_token=secTok999'), '--security_token=[REDACTED]');
  assert.equal(redact('?session=qsSess1&security_token=qsSec2'), '?session=[REDACTED]&security_token=[REDACTED]');

  assert.equal(
    redact("ENOENT: no such file or directory, open '/tmp/o'connor/secret.json'"),
    "ENOENT: no such file or directory, open '[PATH]'",
  );
  assert.equal(
    redact("EACCES: permission denied, symlink '/tmp/a'b/x' -> '/tmp/c'd/y'"),
    "EACCES: permission denied, symlink '[PATH]' -> '[PATH]'",
  );

  // Linear-time check on 50k adversarial apostrophe inputs.
  for (const [label, input] of [
    ['50k-apostrophe-pairs', ", read '/" + "a'".repeat(25000)],
    ['50k-apostrophes', ", read '/" + "'".repeat(50000)],
    ['50k-unclosed-path', ", read '/" + 'a'.repeat(49990)],
    ['50k-session-assign', 'session='.repeat(6250)],
    ['50k-sectok-assign', 'security_token='.repeat(3333)],
  ]) {
    redact('warmup');
    const t0 = performance.now();
    const out = redact(input);
    const dt = performance.now() - t0;
    assert.equal(typeof out, 'string');
    assert.ok(dt < 15, `redactSecrets took ${dt.toFixed(2)} ms on ${label}`);
  }

  // CLI smoke check for session= and security_token=.
  const r1 = spawnSync(process.execPath, [FLYWHEEL_SRC, '--session=cliSessSecret999'], { encoding: 'utf8', env: CPU_ENV, timeout: 5000 });
  assert.equal(r1.status, 1);
  assert.doesNotMatch(r1.stderr, /cliSessSecret999/);
  const r2 = spawnSync(process.execPath, [FLYWHEEL_SRC, '--security_token=cliSecTok999'], { encoding: 'utf8', env: CPU_ENV, timeout: 5000 });
  assert.equal(r2.status, 1);
  assert.doesNotMatch(r2.stderr, /cliSecTok999/);
});
