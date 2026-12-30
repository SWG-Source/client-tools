import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { readTree } from '../lib/visual-mounts.js';
import { controller } from '../tools/native-browser.mjs';
import { fixture } from '../tools/native-environment-fixture.mjs';

function makeMockChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const writePipe = new PassThrough();
  const readPipe = new PassThrough();
  child.stdio = [null, null, null, writePipe, readPipe];
  return { child, writePipe, readPipe };
}

test('native-browser controller formats non-object errors and rejects promptly on pipe EOF', async () => {
  const { child, readPipe } = makeMockChild();
  const send = controller(child);
  const strErr = send('Test.stringErr');
  readPipe.write(JSON.stringify({ id: 1, error: 'plain failure' }) + '\0');
  await assert.rejects(strErr, /Test\.stringErr: plain failure/);

  const eofPending = send('Test.pipeEof');
  readPipe.end();
  await assert.rejects(
    Promise.race([
      eofPending,
      new Promise((_, reject) => setTimeout(() => reject(Error('hung waiting for exit')), 500)),
    ]),
    /Chromium control pipe closed/,
  );
  await assert.rejects(() => send('Test.afterEof'), /Chromium exited/);
});

test('native-environment-fixture exports valid wasm and enforces flags and size bounds', () => {
  assert.equal(WebAssembly.validate(fixture()), true);
  for (const badFlags of [-1, 256, 1.5, NaN, null, '7']) {
    assert.throws(() => fixture(badFlags));
  }
  assert.throws(() => fixture(7, Buffer.alloc(126)));
  assert.throws(() => fixture(7, Buffer.alloc(16383)));
  assert.equal(readTree.name, 'readTree');
});
