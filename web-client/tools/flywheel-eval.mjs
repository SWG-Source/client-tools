#!/usr/bin/env node
// Rapid local CPU-only flywheel evaluator for the 64-bit web client.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGateRemotes } from './flywheel-remotes.mjs';
import { gateway } from '../server.js';
import { parsePins } from '../lib/native-app.js';
import { parseUniqueJson } from '../lib/unique-json.js';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const defaultReport = join(repoRoot, '.local', 'flywheel', 'latest.json');

function safeText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try { return String(value); } catch { return '[unserializable]'; }
}

function redactSecrets(text) {
  return safeText(text)
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s'"`<>]*)/gi, url => {
      const schemeEnd = url.indexOf('://') + 3;
      let rest = url.slice(schemeEnd);
      const slash = rest.search(/[/\\?#]/);
      const authority = slash >= 0 ? rest.slice(0, slash) : rest;
      const at = authority.lastIndexOf('@');
      if (at >= 0) rest = '[REDACTED]@' + rest.slice(at + 1);
      const qf = rest.search(/[?#]/);
      if (qf >= 0) rest = rest.slice(0, qf) + '[REDACTED]';
      return url.slice(0, schemeEnd) + rest;
    })
    .replace(/(?<![^\s@:/'"`<>])[^\s@:/'"`<>]+:[^\s@:/'"`<>]+@/g, '[REDACTED]@')
    .replace(/((?:Authorization|Proxy-Authorization)\s*:\s*)(?:(?:Basic|Bearer|Digest|Token|ApiKey)\s+)?[^\r\n]+/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/((?:X-Api-Key|Api-Key)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token|auth|key|api_key|apikey|secret|client_secret|password|passwd|pwd|sig|signature|jwt|session|security_token)=)[^&\s'"`<>#]+/gi, '$1[REDACTED]')
    .replace(/(^|[\s'"`(\[,;]|--)((?:token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^\s&'"`<>#,;\])]+/gi, '$1$2[REDACTED]')
    .replace(/(file:\/\/)[^\s'"`<>)]+/gi, '$1[REDACTED]')
    .replace(/(,\s*[a-z]{2,16}\s+|->\s+)'(?:\/|[A-Za-z]:[\\/])(?:[^'\r\n]|'(?![\r\n]|$| -> '|[,;.)\]]))*(?:'|(?=\r|\n|$))/gi, "$1'[PATH]'");
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw Error('Unexpected positional argument');
    const k = a.slice(2);
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) throw Error(`Missing value for --${redactSecrets(k)}`);
    if (!['report', 'reports', 'counts', 'indices'].includes(k)) throw Error('Unknown option --' + redactSecrets(k));
    if (Object.hasOwn(out, k)) throw Error('Duplicate option --' + k);
    if (v.includes('\0')) throw Error(`Invalid value for --${k}`);
    out[k] = v;
    i++;
  }
  return out;
}

function httpGet(port, path, headers = {}) {
  return new Promise((ok, bad) => {
    const req = request({ hostname: '127.0.0.1', port, path, method: 'GET', headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', bad);
      res.on('close', () => {
        if (!res.complete) bad(Error('Connection closed prematurely'));
      });
    });
    req.setTimeout(10_000, () => req.destroy(Error('Request timed out')));
    req.on('error', bad);
    req.end();
  });
}

function countFilesRecursive(dir) {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st?.isDirectory()) return { files: 0, patches: 0, scripts: 0, reports: 0 };
  let files = 0, patches = 0, scripts = 0, reports = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = countFilesRecursive(p);
      files += sub.files; patches += sub.patches; scripts += sub.scripts; reports += sub.reports;
    } else if (entry.isFile()) {
      files++;
      if (entry.name.endsWith('.patch')) patches++;
      else if (entry.name.endsWith('.py') || entry.name.endsWith('.mjs') || entry.name.endsWith('.sh')) scripts++;
      else if (entry.name.endsWith('.md') || entry.name.endsWith('.json')) reports++;
    }
  }
  return { files, patches, scripts, reports };
}

const MAX_INPUT_FILE_BYTES = 8 * 1024 * 1024;
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const OS_ROOT_PREFIX_DIRS = new Set(['/var', '/tmp', '/etc']);

function isInsideDir(baseDir, targetPath) {
  const rel = relative(resolve(baseDir), resolve(targetPath));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function realpathOrNull(p) {
  try { return realpathSync(resolve(p)); } catch { return null; }
}

function buildParentStopRoots(targetPath, explicit) {
  const roots = new Set();
  const resolvedTarget = resolve(targetPath);
  if (explicit) {
    const tmpBase = realpathOrNull(tmpdir());
    if (tmpBase) roots.add(tmpBase);
    if (!tmpBase || !isInsideDir(tmpBase, resolvedTarget)) {
      const repoReal = realpathOrNull(repoRoot);
      if (repoReal && isInsideDir(repoReal, resolvedTarget)) roots.add(repoReal);
      if (!isAbsolute(explicit)) {
        const cwdReal = realpathOrNull(process.cwd());
        if (cwdReal && isInsideDir(cwdReal, resolvedTarget)) roots.add(cwdReal);
      }
    }
  } else {
    const repoReal = realpathOrNull(repoRoot);
    if (repoReal) roots.add(repoReal);
  }
  return roots;
}

function assertNoSymlinkParent(targetPath, label, stopRoots) {
  let cur = dirname(resolve(targetPath));
  while (true) {
    if (stopRoots.has(cur)) break;
    let st;
    try {
      st = lstatSync(cur, { throwIfNoEntry: false });
    } catch (err) {
      if (err?.code === 'ELOOP') throw Error(`${label} parent directory must not be a symlink`);
      throw err;
    }
    if (st) {
      if (st.isSymbolicLink()) throw Error(`${label} parent directory must not be a symlink`);
      if (!st.isDirectory()) throw Error(`${label} parent path is not a directory`);
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    if (parent === '/' && OS_ROOT_PREFIX_DIRS.has(cur)) break;
    cur = parent;
  }
}

function readRegularFileUtf8(path, label, maxBytes = MAX_INPUT_FILE_BYTES) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ELOOP') throw Error(`Missing ${label} file`);
    throw err;
  }
  let hasError = false;
  try {
    const st = fstatSync(fd);
    if (st.isDirectory()) {
      throw Object.assign(Error(`EISDIR: illegal operation on a directory, read '${label}'`), { code: 'EISDIR' });
    }
    if (!st.isFile()) throw Error(`${label} path is not a regular file`);
    if (st.size > maxBytes) throw Error(`${label} file exceeds ${maxBytes} bytes`);
    const chunks = [];
    const block = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1));
    let total = 0;
    while (total <= maxBytes) {
      const got = readSync(fd, block, 0, Math.min(block.length, maxBytes + 1 - total), total);
      if (got <= 0) break;
      total += got;
      if (total > maxBytes) throw Error(`${label} file exceeds ${maxBytes} bytes`);
      chunks.push(Buffer.from(block.subarray(0, got)));
    }
    try {
      return UTF8_FATAL.decode(Buffer.concat(chunks, total));
    } catch {
      throw Error(`${label} file contains invalid UTF-8`);
    }
  } catch (err) {
    hasError = true;
    throw err;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

function appendRegularFileUtf8(path, content) {
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT |
    (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fd = openSync(path, flags, 0o666);
  let hasError = false;
  try {
    if (!fstatSync(fd).isFile()) {
      throw Error('history.jsonl path is not a regular file');
    }
    writeFileSync(fd, content, 'utf8');
  } catch (err) {
    hasError = true;
    throw err;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

function writeFileAtomic(path, content) {
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let fd;
  let created = false;
  try {
    fd = openSync(tmp, 'wx', 0o666);
    created = true;
    let hasError = false;
    try {
      writeFileSync(fd, content, 'utf8');
    } catch (err) {
      hasError = true;
      throw err;
    } finally {
      try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
    }
    renameSync(tmp, path);
  } catch (err) {
    if (created) {
      try { rmSync(tmp, { force: true }); } catch {}
    }
    throw err;
  }
}

const TEST_CONCURRENCY = 12;
const MAX_TEST_OUTPUT_BYTES = 16 * 1024 * 1024;

function runTestSuite(repoRoot, files, env) {
  const concurrency = Math.min(TEST_CONCURRENCY, Math.max(1, files.length));
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, ['--test', '--test-isolation=process', `--test-concurrency=${concurrency}`, ...files], {
      cwd: repoRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let spawnErr = null;
    let overflowed = false;
    const killTree = (sig) => {
      if (process.platform !== 'win32' && child.pid) {
        try { process.kill(-child.pid, sig); return; } catch {}
      }
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill(sig); } catch {}
      }
    };
    let sigCount = 0;
    let parentSignal = null;
    const onSignal = (sig) => {
      if (!parentSignal) parentSignal = sig;
      sigCount++;
      killTree(sigCount >= 2 ? 'SIGKILL' : sig);
      if (sigCount >= 2) {
        child.stdout.destroy();
        child.stderr.destroy();
      }
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    const onOverflow = () => {
      if (overflowed) return;
      overflowed = true;
      outChunks.length = 0;
      errChunks.length = 0;
      spawnErr = Object.assign(Error('Test output exceeded maxBuffer'), { code: 'ENOBUFS' });
      child.stdout.destroy();
      child.stderr.destroy();
      killTree('SIGKILL');
    };
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.stdout.on('data', (c) => {
      if (overflowed) return;
      outBytes += c.length;
      if (outBytes > MAX_TEST_OUTPUT_BYTES) { onOverflow(); return; }
      outChunks.push(c);
    });
    child.stderr.on('data', (c) => {
      if (overflowed) return;
      errBytes += c.length;
      if (errBytes > MAX_TEST_OUTPUT_BYTES) { onOverflow(); return; }
      errChunks.push(c);
    });
    child.on('error', (e) => { spawnErr = e; });
    child.on('close', (status, signal) => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      if (parentSignal) killTree('SIGKILL');
      resolveRun({
        status,
        signal,
        parentSignal,
        error: spawnErr,
        stdout: overflowed ? '' : Buffer.concat(outChunks).toString('utf8'),
        stderr: overflowed ? '' : Buffer.concat(errChunks).toString('utf8'),
      });
    });
  });
}

function parseSummaryBlockAt(lines, endExclusive) {
  let end = endExclusive;
  while (end > 0 && lines[end - 1].trim() === '') end--;
  if (end === 0) return null;

  const lineRe = /^(ℹ|#)\s+(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+(\S+)\s*$/;
  const countKeys = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
  const seenKeys = new Set();
  const counts = Object.create(null);
  let prefix = null;

  for (let i = end - 1; i >= 0; i--) {
    const m = lineRe.exec(lines[i]);
    if (!m) break;
    if (prefix === null) prefix = m[1];
    else if (m[1] !== prefix) break;
    const key = m[2];
    const raw = m[3];
    if (seenKeys.has(key)) return null;
    seenKeys.add(key);
    if (countKeys.includes(key)) {
      if (!/^\d+$/.test(raw)) return null;
      const n = Number(raw);
      if (!Number.isSafeInteger(n) || n < 0) return null;
      counts[key] = n;
    }
  }
  for (const key of countKeys) {
    if (!Object.hasOwn(counts, key)) return null;
  }
  if (counts.pass + counts.fail + counts.cancelled + counts.skipped + counts.todo !== counts.tests) {
    return null;
  }
  return {
    tests: counts.tests,
    pass: counts.pass,
    fail: counts.fail,
    cancelled: counts.cancelled,
    skipped: counts.skipped,
    todo: counts.todo,
  };
}

function stripAnsi(text) {
  return safeText(text)
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\x90\x98\x9c\x9e\x9f]*(?:\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
}

function parseSummaryBlock(text) {
  const lines = stripAnsi(text).split(/\r?\n/);
  const trailing = parseSummaryBlockAt(lines, lines.length);
  if (trailing) return trailing;

  // Node 24's spec reporter emits "\n\n✖ failing tests:\n..." immediately after
  // the summary block when any test fails or is cancelled.
  for (let i = lines.length - 1; i > 0; i--) {
    if (lines[i] === '✖ failing tests:') {
      const beforeFailSection = parseSummaryBlockAt(lines, i);
      if (beforeFailSection && (beforeFailSection.fail > 0 || beforeFailSection.cancelled > 0)) {
        return beforeFailSection;
      }
    }
  }
  return null;
}

async function runGateTests(repoRoot) {
  const t0 = Date.now();
  const env = { ...process.env, CUDA_VISIBLE_DEVICES: '', HIP_VISIBLE_DEVICES: '', LIBGL_ALWAYS_SOFTWARE: '1', __GLX_VENDOR_LIBRARY_NAME: 'mesa', FORCE_COLOR: '0' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  delete env.LD_PRELOAD;
  delete env.LD_LIBRARY_PATH;
  // macOS TMPDIR sits behind the /var symlink, which the readers under test refuse.
  if (process.platform === 'darwin') env.TMPDIR = realpathSync(tmpdir());
  const testDir = join(repoRoot, 'test');
  const testDirStat = lstatSync(testDir, { throwIfNoEntry: false });
  if (!testDirStat || testDirStat.isSymbolicLink() || !testDirStat.isDirectory()) {
    return {
      ok: false,
      durationMs: Date.now() - t0,
      exitCode: 1,
      tests: 0,
      pass: 0,
      fail: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
      error: testDirStat?.isSymbolicLink()
        ? 'test directory must not be a symlink'
        : 'test directory is missing or not a directory',
    };
  }
  const entries = readdirSync(testDir, { withFileTypes: true });
  const symlinkedTest = entries.find(e => {
    if (!e.name.endsWith('.test.js')) return false;
    if (e.isSymbolicLink()) return true;
    const st = lstatSync(join(testDir, e.name), { throwIfNoEntry: false });
    return Boolean(st?.isSymbolicLink());
  });
  if (symlinkedTest) {
    return {
      ok: false,
      durationMs: Date.now() - t0,
      exitCode: 1,
      tests: 0,
      pass: 0,
      fail: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
      error: `symlinked test file not allowed: ${redactSecrets(symlinkedTest.name)}`,
    };
  }
  const allFiles = entries
    .filter(e => e.isFile() && e.name.endsWith('.test.js'))
    .map(e => e.name)
    .sort()
    .map(f => join('test', f));
  if (allFiles.length === 0) {
    return { ok: false, durationMs: Date.now() - t0, exitCode: 1, tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  }
  const run = await runTestSuite(repoRoot, allFiles, env);
  const cleanStdout = stripAnsi(run.stdout);
  const cleanStderr = stripAnsi(run.stderr);
  const summary = parseSummaryBlock(cleanStdout) ?? parseSummaryBlock(cleanStderr);
  const tests = summary?.tests ?? null;
  const pass = summary?.pass ?? null;
  const fail = summary?.fail ?? null;
  const cancelled = summary?.cancelled ?? null;
  const skipped = summary?.skipped ?? null;
  const todo = summary?.todo ?? null;
  const allSeen = summary !== null;
  const signal = run.signal || null;
  const exitCode = signal ? null : (run.status ?? 1);
  const error = run.error || null;
  const ok = allSeen && exitCode === 0 && !error && !signal && tests >= 1 && fail === 0 && cancelled === 0 && pass > 0;
  if (!ok) {
    const failLines = [];
    for (const line of `${cleanStdout}\n${cleanStderr}`.split(/\r?\n/)) {
      if (/^(?:✖\s|not ok\b)|AssertionError|Error:/.test(line.trim())) {
        failLines.push(line);
        if (failLines.length >= 30) break;
      }
    }
    if (failLines.length > 0) {
      console.error(`flywheel-eval: test failure excerpt:\n${redactSecrets(failLines.join('\n'))}`);
    }
  }
  const result = {
    ok,
    durationMs: Date.now() - t0,
    exitCode,
    tests: allSeen ? tests : null,
    pass: allSeen ? pass : null,
    fail: allSeen ? fail : null,
    cancelled: allSeen ? cancelled : null,
    skipped: allSeen ? skipped : null,
    todo: allSeen ? todo : null,
  };
  if (signal) result.signal = signal;
  if (run.parentSignal) result.parentSignal = run.parentSignal;
  if (error) result.error = error.code || redactSecrets(error.message);
  return result;
}

async function runGateNativeProbe() {
  const root = mkdtempSync(join(tmpdir(), 'swg-flywheel-'));
  let srv;
  let closePromise = null;
  let interruptedSignal = null;
  const cleanupTmp = () => {
    try { rmSync(root, { recursive: true, force: true }); } catch {}
  };
  const closeServer = () => {
    if (closePromise) return closePromise;
    if (!srv) return Promise.resolve();
    const s = srv;
    srv = null;
    closePromise = new Promise(ok => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        s.off('close', done);
        ok();
      };
      s.once('close', done);
      try { s.close(() => done()); } catch { done(); }
      try { s.closeAllConnections?.(); } catch {}
    });
    return closePromise;
  };
  const exitIfInterrupted = () => {
    if (!interruptedSignal) return;
    process.exit(interruptedSignal === 'SIGINT' ? 130 : 143);
  };
  const onSignal = sig => {
    const first = !interruptedSignal;
    if (first) interruptedSignal = sig;
    if (!first) {
      cleanupTmp();
      process.exit(interruptedSignal === 'SIGINT' ? 130 : 143);
    }
    closeServer().finally(() => {
      cleanupTmp();
      exitIfInterrupted();
    });
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    const app = join(root, 'app');
    mkdirSync(app);
    writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
    writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
    // Follow this server's own include chain without supplying an archive list.
    // A second patch sits beside it, referenced only by an unused config.
    const archiveName = 'starlance_patch_17.tre', spareArchive = 'starlance_patch_16.tre';
    const serverCfg = 'starlance.cfg', mountsInc = 'sector-7.inc', spareCfg = 'spare.cfg';
    const settings = new Map([
      ['client.cfg', '.include "' + serverCfg + '"\n'],
      [serverCfg, '[ClientGraphics]\nscreenWidth=3840\n.include "' + mountsInc + '"\n'],
      [mountsInc, '[SharedFile]\nmaxSearchPriority=1\nsearchTree_00_1=' + archiveName + '\n'],
    ]);
    const archive = Buffer.alloc(64), folders = ['first', 'second'].map(name => join(root, name));
    archive.write('EERT5000', 0, 'latin1');
    archive.writeUInt32LE(36, 12);
    archive[36] = 17;
    const spare = Buffer.from(archive);
    spare[36] = 16;
    for (const folder of folders) {
      mkdirSync(folder);
      for (const [name, text] of settings) writeFileSync(join(folder, name), text);
      writeFileSync(join(folder, archiveName), archive);
      writeFileSync(join(folder, spareArchive), spare);
      writeFileSync(join(folder, spareCfg), '[SharedFile]\nsearchTree_00_0=' + spareArchive + '\n');
    }

    let folder = folders[0];
    const gameApi = {
      requireAssets: async () => ({}),
      status: async () => ({ ready: true, folder }),
    };
    if (interruptedSignal) return { ok: false, checks: {} };
    srv = gateway({ host: '127.0.0.1', port: 41002 }, gameApi, { native: { appDir: app, present: 'draw', followGame: true } });
    if (!srv || interruptedSignal) return { ok: false, checks: {} };
    await new Promise((ok, bad) => {
      const s = srv;
      const cleanupListen = () => {
        s.off('listening', onListen);
        s.off('error', onError);
        s.off('close', onClose);
      };
      const onListen = () => { cleanupListen(); ok(); };
      const onError = err => { cleanupListen(); bad(err); };
      const onClose = () => { cleanupListen(); ok(); };
      s.once('error', onError);
      s.once('close', onClose);
      s.listen(0, '127.0.0.1', onListen);
    });
    const addr = srv?.address();
    if (!addr || typeof addr !== 'object' || !Number.isInteger(addr.port) || interruptedSignal) {
      return { ok: false, checks: {} };
    }
    const port = addr.port;

    const parseJson200 = res => {
      if (res?.status !== 200) return null;
      try {
        const value = JSON.parse(res.body.toString('utf8'));
        return value && typeof value === 'object' ? value : null;
      } catch {
        return null;
      }
    };

    const checks = {};
    const html = await httpGet(port, '/native/');
    checks.page200 = html.status === 200;
    checks.coop = html.headers['cross-origin-opener-policy'] === 'same-origin';
    checks.coep = html.headers['cross-origin-embedder-policy'] === 'require-corp';

    const boot = await httpGet(port, '/native/native-boot.mjs');
    checks.boot200 = boot.status === 200;
    checks.bootDualProfile = /userfs\+idbfs/.test(boot.body.toString('utf8'));

    const css = await httpGet(port, '/native/native.css');
    checks.css200 = css.status === 200;
    checks.css100vh = (text => {
      let idx = 0;
      while ((idx = text.indexOf('#stage', idx)) !== -1) {
        let p = idx + 6;
        while (p < text.length && /\s/.test(text[p])) p++;
        if (text[p] === '{') {
          const end = text.indexOf('}', p + 1);
          const block = end === -1 ? text.slice(p + 1) : text.slice(p + 1, end);
          if (/height:\s*100vh;/.test(block)) return true;
          if (end === -1) return false;
          idx = end + 1;
          continue;
        }
        idx = p;
      }
      return false;
    })(css.body.toString('utf8'));

    const cfgRes = await httpGet(port, '/native/config.json');
    const cfg = parseJson200(cfgRes);
    checks.cfg200 = cfgRes.status === 200;
    checks.edition = cfg?.edition === 'source';
    checks.hasProfileNs = /^swg-v1-source-[0-9a-f]{12}$/.test(cfg?.profileNamespace ?? '');
    checks.args = Array.isArray(cfg?.args) && cfg.args.join(' ') === '--';

    const manifest = launch => launch?.bootId
      ? httpGet(port, '/native/archive/manifest', { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': launch.bootId })
      : Promise.resolve({ status: 0, headers: {}, body: Buffer.alloc(0) });
    const cfgRead = (launch, name) => launch?.bootId
      ? httpGet(port, '/native/cfg/' + name, { 'X-SWG-Boot': launch.bootId })
      : Promise.resolve({ status: 0, headers: {}, body: Buffer.alloc(0) });
    const hasSetting = async (launch, name) => {
      if (!Array.isArray(launch?.cfgs) || !launch.cfgs.includes(name)) return false;
      const response = await cfgRead(launch, name);
      return response.status === 200 && response.body.toString('latin1') === settings.get(name);
    };
    const readPatch = file => file?.id
      ? httpGet(port, '/native/archive/' + file.id, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=36-36' })
      : Promise.resolve({ status: 0, headers: {}, body: Buffer.alloc(0) });
    const manRes = await manifest(cfg);
    const man = parseJson200(manRes);
    const isProbeManifest = value => value?.edition === 'source' && Array.isArray(value.files) &&
      value.files.length === 1 && value.files[0]?.name === archiveName && value.files[0].priority === 1 &&
      value.files[0].bytes === archive.length && /^[0-9a-f]{32}$/.test(value.files[0].id);
    checks.manifest200 = manRes.status === 200;
    checks.classicManifest = isProbeManifest(man);
    checks.includedConfig = await hasSetting(cfg, 'client.cfg') && await hasSetting(cfg, serverCfg);
    checks.includedMounts = await hasSetting(cfg, mountsInc);
    const played = checks.classicManifest && man.files[0];
    const first = played && await readPatch(played);
    checks.archiveRange = first?.status === 206 && first.body.equals(archive.subarray(36, 37));

    // Choose another folder in the same gateway, and come back. The previous profile does not follow
    // the switch; opaque file handles stay valid while their files are unchanged.
    folder = folders[1];
    const readConfig = async () => parseJson200(await httpGet(port, '/native/config.json'));
    const other = await readConfig();
    checks.otherProfile = /^swg-v1-source-[0-9a-f]{12}$/.test(other?.profileNamespace ?? '') &&
      other.profileNamespace !== cfg?.profileNamespace && other.bootId !== cfg?.bootId;
    checks.retiredBoot = !!cfg?.bootId && (await manifest(cfg)).status === 409 && (await cfgRead(cfg, 'client.cfg')).status === 409;
    const otherMan = parseJson200(await manifest(other));
    checks.otherManifest = isProbeManifest(otherMan) && otherMan.files[0].id !== played?.id;
    checks.retiredRange = !!played && (await readPatch(played)).status === 206;
    checks.mounts = await hasSetting(other, 'client.cfg') && await hasSetting(other, serverCfg) && await hasSetting(other, mountsInc);
    checks.noExtraConfig = [cfg, other].every(launch => Array.isArray(launch?.cfgs) && !launch.cfgs.includes(spareCfg)) &&
      (await cfgRead(other, spareCfg)).status === 404;
    checks.noExtraArchive = [man, otherMan].every(value => Array.isArray(value?.files) &&
      value.files.length > 0 && !value.files.some(file => file?.name === spareArchive)) &&
      (await readPatch({ id: spareArchive })).status === 404;

    folder = folders[0];
    const again = await readConfig();
    const restored = parseJson200(await manifest(again));
    checks.restored = !!again && !!cfg && !!other &&
      again.profileNamespace === cfg.profileNamespace && again.bootId !== cfg.bootId &&
      (await manifest(other)).status === 409 && await hasSetting(again, 'client.cfg') && await hasSetting(again, mountsInc) &&
      isProbeManifest(restored) && checks.otherManifest && (await readPatch(otherMan.files[0])).status === 206;

    const ok = Object.values(checks).every(Boolean);
    return { ok, checks };
  } finally {
    await closeServer();
    cleanupTmp();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    exitIfInterrupted();
  }
}

function runGatePins(indicesPath) {
  const result = { ok: true, indices: null };
  if (indicesPath) {
    const raw = readRegularFileUtf8(indicesPath, '--indices');
    parseUniqueJson(raw);
    result.indices = { path: indicesPath, count: parsePins(raw).length };
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const reportPath = resolve(args.report || defaultReport);
  const reportsDir = args.reports && resolve(args.reports);
  const countsPath = args.counts && resolve(args.counts);
  const indicesPath = args.indices || null;
  const historyPath = join(dirname(reportPath), 'history.jsonl');
  const reportStopRoots = buildParentStopRoots(reportPath, args.report);

  // Reject a bad request before running the suite or touching the last report.
  if (
    reportPath === historyPath ||
    ((process.platform === 'win32' || process.platform === 'darwin') &&
      reportPath.toLowerCase() === historyPath.toLowerCase())
  ) {
    throw Error('--report path must not be history.jsonl');
  }
  assertNoSymlinkParent(reportPath, '--report', reportStopRoots);
  assertNoSymlinkParent(historyPath, 'history.jsonl', reportStopRoots);
  const reportStat = lstatSync(reportPath, { throwIfNoEntry: false });
  if (reportStat) {
    if (reportStat.isDirectory()) throw Error('--report path is a directory');
    if (!reportStat.isFile()) throw Error('--report path is not a regular file');
  }
  try {
    if (!lstatSync(historyPath).isFile()) {
      throw Error('history.jsonl path is not a regular file');
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const pins = runGatePins(indicesPath);
  const parity = countsPath ? parseUniqueJson(readRegularFileUtf8(countsPath, '--counts')) : null;
  const testsGate = await runGateTests(repoRoot);
  if (testsGate.parentSignal) {
    process.exitCode = testsGate.parentSignal === 'SIGINT' ? 130 : 143;
    return;
  }
  const gates = {
    tests: testsGate,
    nativeProbe: await runGateNativeProbe(),
    remotes: runGateRemotes(repoRoot),
    pins,
  };

  const waves = reportsDir ? {
    wave2: countFilesRecursive(join(reportsDir, 'wave2_unowned_tus')),
    wave3: countFilesRecursive(join(reportsDir, 'wave3')),
    wave4: countFilesRecursive(join(reportsDir, 'wave4')),
  } : {};

  const ok = Object.values(gates).every(g => g.ok);
  const scorecard = {
    timestamp: new Date().toISOString(),
    ok,
    head: gates.remotes.head,
    branch: gates.remotes.branch,
    gates,
    parity,
    waves,
  };

  assertNoSymlinkParent(reportPath, '--report', reportStopRoots);
  assertNoSymlinkParent(historyPath, 'history.jsonl', reportStopRoots);
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileAtomic(reportPath, JSON.stringify(scorecard, null, 2) + '\n');
  appendRegularFileUtf8(historyPath, JSON.stringify({
    timestamp: scorecard.timestamp,
    ok,
    head: scorecard.head,
    branch: scorecard.branch,
    tests: gates.tests.tests,
    pass: gates.tests.pass,
    fail: gates.tests.fail,
    cancelled: gates.tests.cancelled,
    skipped: gates.tests.skipped,
    todo: gates.tests.todo,
    durationMs: gates.tests.durationMs,
    nativeProbeOk: gates.nativeProbe.ok,
    remotesOk: gates.remotes.ok,
    indicesCount: gates.pins.indices?.count ?? 0,
    wave3Patches: waves.wave3?.patches ?? 0,
    wave4Patches: waves.wave4?.patches ?? 0,
  }) + '\n');

  const extraCounts = [
    gates.tests.cancelled ? `cancel=${gates.tests.cancelled}` : '',
    gates.tests.todo ? `todo=${gates.tests.todo}` : '',
  ].filter(Boolean).join(' ');
  console.log(`flywheel: ${ok ? 'PASS' : 'FAIL'} head=${scorecard.head} branch=${scorecard.branch} tests=${gates.tests.pass}/${gates.tests.tests} fail=${gates.tests.fail} skip=${gates.tests.skipped}${extraCounts ? ' ' + extraCounts : ''} nativeProbe=${gates.nativeProbe.ok} remotes=${gates.remotes.ok} pins=${gates.pins.indices?.count ?? 0} report=${reportPath}`);
  process.exitCode = ok ? 0 : 1;
}

main().catch(err => {
  console.error('flywheel error:', redactSecrets(err?.message || err));
  process.exitCode = 1;
});
