import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { controller } from '../tools/native-browser.mjs';

function makeMockChild({ exitCode = null, signalCode = null } = {}) {
  const child = new EventEmitter();
  child.exitCode = exitCode;
  child.signalCode = signalCode;
  child.stdio = [null, null, null, new PassThrough(), new PassThrough()];
  return { child, writePipe: child.stdio[3], readPipe: child.stdio[4] };
}

test('native-browser controller on HEAD rejects malformed JSON and oversized frames', async () => {
  const { child, readPipe } = makeMockChild();
  const send = controller(child);
  const bad = send('Browser.getVersion');
  readPipe.write('{bad\x00');
  await assert.rejects(bad, /JSON|position/i);

  const nonObj = send('Browser.getVersion');
  readPipe.write('[]\x00');
  await assert.rejects(nonObj, /Malformed Chromium control message/);

  const big = send('Browser.getVersion');
  readPipe.write('a'.repeat(16 * 1024 * 1024 + 1));
  await assert.rejects(big, /exceeded limit/);
});

