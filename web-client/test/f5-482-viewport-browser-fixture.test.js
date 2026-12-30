import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { controller } from '../tools/native-browser.mjs';
import { fixture } from '../tools/native-environment-fixture.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VIEWPORT_SCRIPT = join(ROOT, 'tools', 'check-native-viewport.mjs');

function makeMockChild({ exitCode = null, signalCode = null } = {}) {
  const child = new EventEmitter();
  child.exitCode = exitCode;
  child.signalCode = signalCode;
  child.stdio = [null, null, null, new PassThrough(), new PassThrough()];
  return { child, writePipe: child.stdio[3], readPipe: child.stdio[4] };
}

function makeTempDir(t, prefix = 'f5-482-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeStub(dir, name, source) {
  const path = join(dir, name);
  writeFileSync(path, source);
  chmodSync(path, 0o755);
  return path;
}

function runScript(args, { env = process.env, timeoutMs = 15000 } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [VIEWPORT_SCRIPT, ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', d => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectPromise(Error(`Timed out after ${timeoutMs}ms\nstdout=${stdout}\nstderr=${stderr}`));
    }, timeoutMs);
    child.once('error', err => { clearTimeout(timer); rejectPromise(err); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr, child });
    });
  });
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

async function waitForPidFile(dir, file, attempts = 160) {
  const path = join(dir, file);
  for (let i = 0; i < attempts; i++) {
    if (readdirSync(dir).includes(file)) {
      const pid = Number(readFileSync(path, 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0) return pid;
    }
    await new Promise(r => setTimeout(r, 25));
  }
  throw Error(`Timed out waiting for valid PID in ${file} under ${dir}`);
}

// --- tools/check-native-viewport.mjs ---

test('check-native-viewport rejects bad CLI args without leaking temp dirs', async t => {
  const tmp = makeTempDir(t);
  const env = { ...process.env, TMPDIR: tmp };
  for (const args of [
    [],
    ['--chromium'],
    ['--chromium', 'relative/chromium'],
    ['--wrong', '/usr/bin/chromium'],
    ['--chromium', '/usr/bin/chromium', '--extra'],
  ]) {
    const res = await runScript(args, { env });
    assert.notEqual(res.code, 0);
    assert.deepEqual(readdirSync(tmp), []);
  }
});

test('check-native-viewport handles nonexistent executable and cleans tmpdir', async t => {
  const tmp = makeTempDir(t);
  const res = await runScript(['--chromium', join(tmp, 'missing-chromium')], {
    env: { ...process.env, TMPDIR: tmp },
  });
  assert.notEqual(res.code, 0);
  assert.deepEqual(readdirSync(tmp), []);
});

test('check-native-viewport does not deadlock or leak when child dies via SIGKILL', async t => {
  const tmp = makeTempDir(t);
  const stubs = makeTempDir(t, 'f5-482-stub-');
  const stub = writeStub(stubs, 'sigkill-after.mjs', `#!/usr/bin/env node
import { createReadStream, createWriteStream } from 'node:fs';
const input = createReadStream(null, { fd: 3 });
const output = createWriteStream(null, { fd: 4 });
let buf = '';
input.setEncoding('utf8').on('data', chunk => {
  buf += chunk;
  const parts = buf.split('\\0');
  buf = parts.pop();
  for (const part of parts) {
    if (!part) continue;
    const msg = JSON.parse(part);
    if (msg.method === 'Browser.getVersion') {
      output.write(JSON.stringify({ id: msg.id, result: { product: 'Stub/1.0' } }) + '\\0');
    } else if (msg.method === 'Target.createTarget') {
      process.kill(process.pid, 'SIGKILL');
    }
  }
});
`);
  const res = await runScript(['--chromium', stub], {
    env: { ...process.env, TMPDIR: tmp },
    timeoutMs: 10000,
  });
  assert.notEqual(res.code, 0);
  assert.match(res.stdout, /Stub\/1\.0/);
  assert.deepEqual(readdirSync(tmp), []);
});

test('check-native-viewport escalates ignored SIGTERM to SIGKILL and cleans tmpdir', async t => {
  const tmp = makeTempDir(t);
  const stubs = makeTempDir(t, 'f5-482-stub-');
  const pidFile = join(stubs, 'stub.pid');
  const stub = writeStub(stubs, 'ignore-term.mjs', `#!/usr/bin/env node
import { createReadStream, createWriteStream, writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
createReadStream(null, { fd: 3 }).resume();
createWriteStream(null, { fd: 4 });
setInterval(() => {}, 1000);
`);
  const res = await runScript(['--chromium', stub], {
    env: { ...process.env, TMPDIR: tmp },
    timeoutMs: 20000,
  });
  assert.notEqual(res.code, 0);
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  t.after(() => { if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) process.kill(pid, 'SIGKILL'); });
  assert.ok(Number.isInteger(pid) && pid > 0);
  assert.equal(isPidAlive(pid), false);
  assert.deepEqual(readdirSync(tmp), []);
});

for (const [signal, expectedCode] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  test(`check-native-viewport cleans child process and tmpdir on ${signal}`, async t => {
    const tmp = makeTempDir(t);
    const stubs = makeTempDir(t, 'f5-482-stub-');
    const pidFile = join(stubs, 'child.pid');
    const stub = writeStub(stubs, 'sleep.mjs', `#!/usr/bin/env node
import { createReadStream, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
createReadStream(null, { fd: 3 }).resume();
setInterval(() => {}, 1000);
`);
    const proc = spawn(process.execPath, [VIEWPORT_SCRIPT, '--chromium', stub], {
      env: { ...process.env, TMPDIR: tmp },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let childPid = 0;
    t.after(() => {
      if (childPid > 0 && isPidAlive(childPid)) process.kill(childPid, 'SIGKILL');
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    });
    const exited = new Promise(resolvePromise => proc.once('exit', (code, sig) => resolvePromise({ code, sig })));
    childPid = await waitForPidFile(stubs, 'child.pid');
    proc.kill(signal);
    const result = await exited;
    assert.equal(result.code, expectedCode);
    assert.equal(isPidAlive(childPid), false);
    assert.deepEqual(readdirSync(tmp), []);
  });
}

test('check-native-viewport escalates immediately if SIGTERM arrives during Browser.close', async t => {
  const tmp = makeTempDir(t);
  const stubs = makeTempDir(t, 'f5-482-stub-');
  const closingFile = join(stubs, 'closing.pid');
  const stub = writeStub(stubs, 'hang-close.mjs', `#!/usr/bin/env node
import { createReadStream, createWriteStream, writeFileSync } from 'node:fs';
const input = createReadStream(null, { fd: 3 });
const output = createWriteStream(null, { fd: 4 });
let buf = '';
input.setEncoding('utf8').on('data', chunk => {
  buf += chunk;
  const parts = buf.split('\\0');
  buf = parts.pop();
  for (const part of parts) {
    if (!part) continue;
    const msg = JSON.parse(part);
    if (msg.method === 'Browser.getVersion') {
      output.write(JSON.stringify({ id: msg.id, result: { product: 'Stub/1.0' } }) + '\\0');
    } else if (msg.method === 'Target.createTarget') {
      output.write(JSON.stringify({ id: msg.id, error: { message: 'boom' } }) + '\\0');
    } else if (msg.method === 'Browser.close') {
      writeFileSync(${JSON.stringify(closingFile)}, String(process.pid));
    }
  }
});
setInterval(() => {}, 1000);
`);
  const proc = spawn(process.execPath, [VIEWPORT_SCRIPT, '--chromium', stub], {
    env: { ...process.env, TMPDIR: tmp },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let childPid = 0;
  t.after(() => {
    if (childPid > 0 && isPidAlive(childPid)) process.kill(childPid, 'SIGKILL');
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
  });
  const exited = new Promise(resolvePromise => proc.once('exit', (code, sig) => resolvePromise({ code, sig })));
  childPid = await waitForPidFile(stubs, 'closing.pid');
  const start = Date.now();
  proc.kill('SIGTERM');
  const result = await exited;
  const elapsed = Date.now() - start;
  assert.equal(result.code, 143);
  assert.ok(elapsed < 4000, `Expected immediate escalation (<4000ms), took ${elapsed}ms`);
  assert.equal(isPidAlive(childPid), false);
  assert.deepEqual(readdirSync(tmp), []);
});

test('check-native-viewport handles malformed JSON on CDP pipe without leaking tmpdir', async t => {
  const tmp = makeTempDir(t);
  const stubs = makeTempDir(t, 'f5-482-stub-');
  const stub = writeStub(stubs, 'bad-json.mjs', `#!/usr/bin/env node
import { createWriteStream } from 'node:fs';
const output = createWriteStream(null, { fd: 4 });
output.write('{bad\\0');
setTimeout(() => process.exit(0), 300);
`);
  const res = await runScript(['--chromium', stub], {
    env: { ...process.env, TMPDIR: tmp },
    timeoutMs: 10000,
  });
  assert.notEqual(res.code, 0);
  assert.deepEqual(readdirSync(tmp), []);
});

test('check-native-viewport includes guarded Browser.close, server.listening, signalCode, and SIGKILL escalation', () => {
  const source = readFileSync(VIEWPORT_SCRIPT, 'utf8');
  assert.match(source, /browser\.signalCode === null/);
  assert.match(source, /if \(!immediate && send\) await send\('Browser\.close'\)/);
  assert.match(source, /if \(server\.listening\) await new Promise\(resolve => server\.close\(resolve\)\)/);
  assert.match(source, /browser\.kill\('SIGTERM'\)/);
  assert.match(source, /browser\.kill\('SIGKILL'\)/);
  assert.match(source, /for \(const signal of \['SIGINT', 'SIGTERM'\]\) process\.once\(signal, onSignal\)/);
  assert.match(source, /for \(const signal of \['SIGINT', 'SIGTERM'\]\) process\.off\(signal, onSignal\)/);
});

// --- tools/native-browser.mjs ---

test('native-browser controller handles stdio[4] and stdio[3] error events', async () => {
  const { child, readPipe, writePipe } = makeMockChild();
  const send = controller(child);

  const p1 = send('Browser.getVersion');
  readPipe.emit('error', Error('pipe4 boom'));
  await assert.rejects(p1, /Browser\.getVersion: pipe4 boom/);

  const p2 = send('Browser.getVersion');
  writePipe.emit('error', Error('pipe3 boom'));
  await assert.rejects(p2, /Browser\.getVersion: pipe3 boom/);
});

test('native-browser controller rejects send when signalCode is set or after closed', async () => {
  {
    const { child } = makeMockChild({ signalCode: 'SIGKILL' });
    const send = controller(child);
    await assert.rejects(send('Browser.getVersion'), /Chromium exited/);
  }
  {
    // Mock children that omit signalCode (leaving it undefined) must remain usable.
    const { child, writePipe, readPipe } = makeMockChild();
    delete child.signalCode;
    const send = controller(child);
    const sent = new Promise(resolve => writePipe.once('data', d => resolve(JSON.parse(d.toString('utf8').slice(0, -1)))));
    const p = send('Browser.getVersion');
    const req = await sent;
    readPipe.write(JSON.stringify({ id: req.id, result: { ok: true } }) + '\0');
    assert.deepEqual(await p, { ok: true });
  }
  {
    const { child } = makeMockChild();
    const send = controller(child);
    const pending = send('Browser.getVersion');
    child.emit('exit', null, 'SIGSEGV');
    await assert.rejects(pending, /Chromium exited/);
    await assert.rejects(send('Browser.getVersion'), /Chromium exited/);
  }
  {
    const { child } = makeMockChild();
    const send = controller(child);
    const pending = send('Browser.getVersion');
    child.emit('error', Error('ENOENT'));
    await assert.rejects(pending, /Browser\.getVersion: ENOENT/);
    await assert.rejects(send('Browser.getVersion'), /Chromium exited/);
  }
});

test('native-browser controller skips empty frames without failing pending request', async () => {
  const { child, writePipe, readPipe } = makeMockChild();
  const send = controller(child);
  const sent = new Promise(resolve => writePipe.once('data', d => resolve(JSON.parse(d.toString('utf8').slice(0, -1)))));
  const p = send('Browser.getVersion');
  const req = await sent;
  readPipe.write('\0\0' + JSON.stringify({ method: 'Target.event', params: {} }) + '\0\0' +
    JSON.stringify({ id: req.id, result: { product: 'Ok/1.0' } }) + '\0\0');
  assert.deepEqual(await p, { product: 'Ok/1.0' });
});

test('native-browser controller ignores inherited Object.prototype.id via Object.hasOwn', async t => {
  const { child, writePipe, readPipe } = makeMockChild();
  const send = controller(child);
  const sent = new Promise(resolve => writePipe.once('data', d => resolve(JSON.parse(d.toString('utf8').slice(0, -1)))));
  const p = send('Browser.getVersion');
  const req = await sent;
  const hadOwn = Object.hasOwn(Object.prototype, 'id');
  const prevDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'id');
  Object.prototype.id = req.id;
  t.after(() => {
    if (hadOwn && prevDesc) Object.defineProperty(Object.prototype, 'id', prevDesc);
    else delete Object.prototype.id;
  });

  // Event frame without own 'id' must NOT resolve pending request using Object.prototype.id.
  readPipe.write(JSON.stringify({ method: 'Inspector.detached', result: { spoofed: true } }) + '\0');
  await new Promise(r => setTimeout(r, 20));
  // Real response with own 'id' must resolve it.
  readPipe.write(JSON.stringify({ id: req.id, result: { product: 'Real/1.0' } }) + '\0');
  assert.deepEqual(await p, { product: 'Real/1.0' });
});

test('native-browser controller catches synchronous write() throws and clears pending state', async () => {
  const { child, writePipe } = makeMockChild();
  const origWrite = writePipe.write.bind(writePipe);
  let failOnce = true;
  writePipe.write = (...args) => {
    if (failOnce) {
      failOnce = false;
      throw Error('EPIPE sync');
    }
    return origWrite(...args);
  };
  const send = controller(child);
  await assert.rejects(send('Browser.getVersion'), /Browser\.getVersion: EPIPE sync/);
  const sent = new Promise(resolve => writePipe.once('data', d => resolve(JSON.parse(d.toString('utf8').slice(0, -1)))));
  const p = send('Browser.getVersion');
  const req = await sent;
  child.stdio[4].write(JSON.stringify({ id: req.id, result: { ok: true } }) + '\0');
  assert.deepEqual(await p, { ok: true });
});

test('native-browser controller preserves reuse after malformed JSON, non-object, and oversized frames', async () => {
  const { child, readPipe } = makeMockChild();
  const send = controller(child);
  const bad = send('Browser.getVersion');
  readPipe.write('{bad\0');
  await assert.rejects(bad, /JSON|position/i);

  const nonObj = send('Browser.getVersion');
  readPipe.write('[]\0');
  await assert.rejects(nonObj, /Malformed Chromium control message/);

  const big = send('Browser.getVersion');
  readPipe.write('a'.repeat(16 * 1024 * 1024 + 1));
  await assert.rejects(big, /exceeded limit/);
});

// --- tools/native-environment-fixture.mjs ---

test('native-environment-fixture validates flags range 0..255', () => {
  // Valid boundary and standard values.
  for (const flags of [0, 3, 7, 255]) {
    const wasm = fixture(flags);
    const marker = Buffer.from('memory');
    const idx = wasm.indexOf(marker);
    assert.ok(idx > 0);
    assert.equal(wasm[idx + marker.length + 1], flags);
  }
  // Invalid values must throw.
  for (const bad of [-1, 256, 1.5, NaN, Infinity, -Infinity, '7', null, true, 7n]) {
    assert.throws(() => fixture(bad), /0\.\.255/);
  }
});
