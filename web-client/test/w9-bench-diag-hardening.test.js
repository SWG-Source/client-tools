import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { controller } from '../tools/native-browser.mjs';
import { summarizeSamples } from '../tools/native-bench.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_DIR = join(ROOT, 'tools');
const VIEWPORT_SCRIPT = join(TOOLS_DIR, 'check-native-viewport.mjs');
const BENCH_SCRIPT = join(TOOLS_DIR, 'native-bench.mjs');
const DIAG_SCRIPT = join(TOOLS_DIR, 'native-diag.mjs');

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTempDir(t, prefix = 'w9-hardening-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeMockChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const writePipe = new PassThrough();
  const readPipe = new PassThrough();
  child.stdio = [null, null, null, writePipe, readPipe];
  return { child, writePipe, readPipe };
}

function extractRedactSecrets(filePath) {
  const src = readFileSync(filePath, 'utf8');
  const lines = src.split('\n');
  const chunks = [];
  for (const fnName of ['safeText', 'redactSecrets']) {
    const start = lines.findIndex(line => line.startsWith(`function ${fnName}(`));
    assert.ok(start >= 0, `Missing ${fnName} in ${filePath}`);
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
  chunks.push('redactSecrets');
  return vm.runInNewContext(chunks.join('\n'), Object.create(null), { filename: filePath });
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

async function waitForPidFile(filePath, attempts = 160) {
  for (let i = 0; i < attempts; i++) {
    try {
      const pid = Number(readFileSync(filePath, 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch {}
    await new Promise(r => setTimeout(r, 25));
  }
  throw Error(`Timed out waiting for PID in ${filePath}`);
}

// --- 1. tools/native-browser.mjs ---

test('native-browser continues scanning chunk after malformed JSON and non-object frames', async () => {
  const MAX_FRAME = 16 * 1024 * 1024;
  // Malformed JSON followed by oversized frame in the SAME chunk: oversized frame must still be detected & fail.
  {
    const { child, readPipe } = makeMockChild();
    const send = controller(child);
    const p1 = send('First.op');
    // Immediately queue p2 once p1 rejects via fail().
    let p2;
    p1.catch(() => { p2 = send('Second.op'); });
    readPipe.write('{bad\0' + 'x'.repeat(MAX_FRAME + 1));
    await assert.rejects(p1, /JSON|Expected/i);
    // Because the loop continued after {bad\0, discarding is active for the oversized tail.
    if (!p2) p2 = send('Second.op');
    readPipe.write('{"id":2,"result":{"forged":true}}\0{"id":2,"result":{"ok":true}}\0');
    assert.deepEqual(await p2, { ok: true });
  }

  // Non-object frame followed by oversized frame in the SAME chunk preserves NUL-tail discard.
  {
    const { child, readPipe } = makeMockChild();
    const send = controller(child);
    const p1 = send('First.op');
    let p2;
    p1.catch(() => { p2 = send('Second.op'); });
    readPipe.write('[]\0' + 'y'.repeat(MAX_FRAME + 1));
    await assert.rejects(p1, /Malformed Chromium control message/);
    if (!p2) p2 = send('Second.op');
    readPipe.write('{"id":2,"result":{"spoof":1}}\0{"id":2,"result":{"clean":2}}\0');
    assert.deepEqual(await p2, { clean: 2 });
  }
});

test('native-browser rejects own falsy error values and ignores inherited prototype error', async t => {
  const { child, writePipe, readPipe } = makeMockChild();
  const send = controller(child);

  const sendWithReply = async replyFields => {
    const sent = new Promise(resolveSent =>
      writePipe.once('data', d => resolveSent(JSON.parse(d.toString('utf8').slice(0, -1)))),
    );
    const p = send('Test.call');
    const req = await sent;
    readPipe.write(JSON.stringify({ id: req.id, ...replyFields }) + '\0');
    return p;
  };

  await assert.rejects(() => sendWithReply({ error: '' }), /^Error: Test\.call: $/);
  await assert.rejects(() => sendWithReply({ error: 0 }), /Test\.call: 0/);
  await assert.rejects(() => sendWithReply({ error: false }), /Test\.call: false/);

  // Explicit null / undefined error resolves normally with result.
  assert.deepEqual(await sendWithReply({ error: null, result: { ok: 1 } }), { ok: 1 });
  assert.deepEqual(await sendWithReply({ error: undefined, result: { ok: 2 } }), { ok: 2 });

  // Inherited Object.prototype.error must not cause rejection.
  const hadOwn = Object.hasOwn(Object.prototype, 'error');
  const prevDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'error');
  Object.prototype.error = 'polluted-error';
  t.after(() => {
    if (hadOwn && prevDesc) Object.defineProperty(Object.prototype, 'error', prevDesc);
    else delete Object.prototype.error;
  });
  assert.deepEqual(await sendWithReply({ result: { ok: 3 } }), { ok: 3 });
});

test('native-browser closes on stdio[3] close while keeping stdio[3] error non-closing', async () => {
  // Error on stdio[3] rejects pending call but does NOT close controller.
  {
    const { child, writePipe, readPipe } = makeMockChild();
    const send = controller(child);
    const p1 = send('First.op');
    writePipe.read(); // drain buffered frame for First.op
    writePipe.emit('error', Error('transient write error'));
    await assert.rejects(p1, /transient write error/);

    const sent = new Promise(resolveSent =>
      writePipe.once('data', d => resolveSent(JSON.parse(d.toString('utf8').slice(0, -1)))),
    );
    const p2 = send('Second.op');
    const req = await sent;
    readPipe.write(JSON.stringify({ id: req.id, result: { recovered: true } }) + '\0');
    assert.deepEqual(await p2, { recovered: true });
  }

  // Close on stdio[3] fails pending call and permanently closes controller.
  {
    const { child, writePipe } = makeMockChild();
    const send = controller(child);
    const p1 = send('Pending.op');
    writePipe.emit('close');
    await assert.rejects(p1, /Chromium control pipe closed/);
    await assert.rejects(() => send('After.close'), /Chromium exited/);
  }
});

// --- 2. tools/native-bench.mjs ---

test('native-bench summarizeSamples normalizes -0, clamps subnormal durations, and guards finiteness', () => {
  const negZero = summarizeSamples([-0, -0], -0, -0);
  assert.equal(Object.is(negZero.bytesTotal, 0), true);
  assert.equal(Object.is(negZero.bytesPerRequest, 0), true);
  assert.equal(Object.is(negZero.throughputMBps, 0), true);
  assert.ok(Number.isFinite(negZero.durationMs) && negZero.durationMs > 0);
  assert.ok(Number.isFinite(negZero.requestsPerSec) && negZero.requestsPerSec > 0);
  for (const [k, v] of Object.entries(negZero.latencyMs)) {
    assert.equal(Object.is(v, 0), true, `latencyMs.${k} should be +0, got ${Object.is(v, -0) ? '-0' : v}`);
  }

  for (const tiny of [Number.MIN_VALUE, 1e-320, 1e-308, 1e-100, 1e-9]) {
    const s = summarizeSamples([tiny], 1024, tiny);
    assert.ok(Number.isFinite(s.durationMs) && s.durationMs > 0, `durationMs not finite for ${tiny}`);
    assert.ok(Number.isFinite(s.requestsPerSec) && s.requestsPerSec > 0, `rps not finite for ${tiny}`);
    assert.ok(Number.isFinite(s.throughputMBps) && s.throughputMBps > 0, `throughput not finite for ${tiny}`);
  }

  // Overflowing sum of huge samples with totalDurationMs=0 falls back cleanly without Infinity.
  const hugeSum = summarizeSamples([1e308, 1e308], 1024, 0);
  assert.ok(Number.isFinite(hugeSum.durationMs) && hugeSum.durationMs > 0);
  assert.ok(Number.isFinite(hugeSum.requestsPerSec) && hugeSum.requestsPerSec > 0);
  assert.ok(Number.isFinite(hugeSum.throughputMBps) && hugeSum.throughputMBps > 0);
});

test('native-bench source wraps content-range in redactSecrets, bounds httpGet timeout, and closes pre-listening server', () => {
  const src = readFileSync(BENCH_SCRIPT, 'utf8');
  assert.match(src, /Content-Range mismatch: \$\{redactSecrets\(res\.headers\['content-range'\]\)\}/);
  assert.match(src, /REQUEST_TIMEOUT_MS/);
  assert.match(src, /req\.setTimeout\(timeoutMs, onTimeout\)/);
  assert.match(src, /const timer = setTimeout\(onTimeout, timeoutMs\)/);
  assert.match(src, /s\.once\('close', done\);\s*try \{ s\.close\(\(\) => done\(\)\); \}/);
  assert.doesNotMatch(src, /if \(!s\.listening\) \{\s*try \{ s\.closeAllConnections/);
});

// --- 2 & 3. redactSecrets control chars + standalone paths in native-bench and native-diag ---

test('native-bench and native-diag redactSecrets strip C0/C1/ANSI control chars and redact standalone paths linearly', () => {
  for (const filePath of [BENCH_SCRIPT, DIAG_SCRIPT]) {
    const redact = extractRedactSecrets(filePath);

    // Strip ANSI CSI, OSC (BEL/ST/C1), 8-bit CSI, C0/C1, NUL, CR/LF.
    const dirty = '\x1b[31merr\x1b[0m\x1b]0;title\x07\x1b]2;t2\x1b\\\x9b32mG\x9b0m\x9d8;ok\x9c\x00\x08\x0b\x0c\x7f\x80\x9f\r\n';
    const cleaned = redact(dirty);
    assert.equal(cleaned, 'errG');
    assert.equal(/[\x00-\x1f\x7f-\x9f]/.test(cleaned), false);

    // ANSI escape injected inside header value must not bypass secret redaction.
    assert.equal(redact('Authorization: \x1b[31mBearer secTok123\x1b[0m'), 'Authorization: Bearer [REDACTED]');

    // Standalone Unix and Windows absolute paths redacted.
    assert.equal(redact('/etc/passwd'), '[PATH]');
    assert.equal(redact('failed reading /var/private/secret.json'), 'failed reading [PATH]');
    assert.equal(redact('path=/home/alice/secrets/key.pem'), 'path=[PATH]');
    assert.equal(redact('open("/tmp/test/data.bin")'), 'open("[PATH]")');
    assert.equal(redact('C:\\Users\\alice\\secret.txt'), '[PATH]');
    assert.equal(redact('C:/Users/alice/secret.txt'), '[PATH]');

    // URL paths and non-paths remain intact.
    assert.equal(redact('https://example.test/api/status'), 'https://example.test/api/status');
    assert.equal(redact('git@example.org:org/repo.git'), 'git@example.org:org/repo.git');
    assert.equal(redact('bytes 0-99/1000'), 'bytes 0-99/1000');

    // Linear time on 50k adversarial control/path inputs.
    for (const [label, sample] of [
      ['50k-osc-unterminated', '\x1b]'.repeat(25000)],
      ['50k-csi', '\x1b[31m'.repeat(10000)],
      ['50k-slashes', '/a'.repeat(25000)],
      ['50k-win-path', 'C:\\' + 'a'.repeat(49997)],
    ]) {
      const t0 = performance.now();
      const out = redact(sample);
      const dt = performance.now() - t0;
      assert.equal(typeof out, 'string');
      assert.ok(dt < 15, `${filePath} ${label} took ${dt.toFixed(2)}ms`);
    }
  }

  // CLI smoke check: ANSI and standalone paths do not leak on stderr.
  const benchRes = spawnSync(process.execPath, [BENCH_SCRIPT, '\x1b[31m/var/private/secret.cfg\x1b[0m'], {
    encoding: 'utf8',
    env: CPU_ENV,
  });
  assert.equal(benchRes.status, 2);
  assert.doesNotMatch(benchRes.stderr, /\x1b|\/var\/private\/secret\.cfg/);
  assert.match(benchRes.stderr, /\[PATH\]/);

  const diagRes = spawnSync(process.execPath, [DIAG_SCRIPT, '--url', '\x1b[31m/var/private/secret.sock\x1b[0m'], {
    encoding: 'utf8',
    env: CPU_ENV,
  });
  assert.equal(diagRes.status, 2);
  assert.doesNotMatch(diagRes.stderr, /\x1b|\/var\/private\/secret\.sock/);
  assert.match(diagRes.stderr, /\[PATH\]/);
});

// --- 4. tools/check-native-viewport.mjs ---

test('check-native-viewport spawns detached and kills process group with safe cleanup', () => {
  const viewportSrc = readFileSync(VIEWPORT_SCRIPT, 'utf8');

  for (const [name, src] of [['check-native-viewport.mjs', viewportSrc]]) {
    assert.match(src, /detached: process\.platform !== 'win32'/, `${name} missing detached spawn`);
    assert.match(src, /process\.kill\(-browser\.pid, sig\)/, `${name} missing process group kill`);
    assert.match(src, /browser\.kill\('SIGTERM'\)/, `${name} missing SIGTERM fallback`);
    assert.match(src, /browser\.kill\('SIGKILL'\)/, `${name} missing SIGKILL fallback`);
    assert.match(src, /browser\.signalCode === null/, `${name} missing signalCode check`);
    assert.match(src, /if \(!immediate && send\) await send\('Browser\.close'\)/, `${name} missing Browser.close`);
  }

});

for (const [name, script] of [
  ['check-native-viewport.mjs', VIEWPORT_SCRIPT],
]) {
  test(`${name} kills grandchild in Chromium process group on SIGTERM+SIGKILL escalation`, async t => {
    const tmp = makeTempDir(t, 'w9-pgroup-');
    const stubs = makeTempDir(t, 'w9-pgroup-stub-');
    const childPidFile = join(stubs, 'parent.pid');
    const grandPidFile = join(stubs, 'grand.pid');
    const stub = join(stubs, 'stub-with-grandchild.mjs');
    writeFileSync(
      stub,
      `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
process.on('SIGINT', () => {});
const grand = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], {
  stdio: 'ignore',
});
writeFileSync(${JSON.stringify(grandPidFile)}, String(grand.pid));
writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid));
setInterval(() => {}, 1000);
`,
    );
    chmodSync(stub, 0o755);

    const proc = spawn(process.execPath, [script, '--chromium', stub], {
      env: { ...CPU_ENV, TMPDIR: tmp },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let parentPid = 0;
    let grandPid = 0;
    t.after(() => {
      if (grandPid > 0 && isPidAlive(grandPid)) try { process.kill(grandPid, 'SIGKILL'); } catch {}
      if (parentPid > 0 && isPidAlive(parentPid)) try { process.kill(parentPid, 'SIGKILL'); } catch {}
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    });

    const exited = new Promise((resolveExit, rejectExit) => {
      const timer = setTimeout(() => rejectExit(Error(`${name} timed out`)), 8000);
      proc.once('exit', (code, sig) => { clearTimeout(timer); resolveExit({ code, sig }); });
    });

    parentPid = await waitForPidFile(childPidFile);
    grandPid = await waitForPidFile(grandPidFile);
    assert.equal(isPidAlive(grandPid), true);

    proc.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 150));
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM');
    const result = await exited;
    assert.equal(result.code, 143);
    assert.equal(isPidAlive(parentPid), false, `${name} leaked stub parent PID`);
    assert.equal(isPidAlive(grandPid), false, `${name} leaked grandchild PID`);
    assert.deepEqual(readdirSync(tmp), []);
  });
}
