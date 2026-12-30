// A taken port says what to do, not only the error code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';

test('a taken port names the cause and SWG_WEB_PORT', async t => {
  const other = createServer().listen(0, '127.0.0.1');
  t.after(() => other.close());
  await once(other, 'listening');
  const { port } = other.address();
  const child = spawn(process.execPath, ['server.js'],
    { env: { ...process.env, SWG_WEB_PORT: String(port) }, stdio: ['ignore', 'ignore', 'pipe'], timeout: 10000 });
  let text = '';
  child.stderr.setEncoding('utf8').on('data', data => { text += data; });
  const [code] = await once(child, 'close');
  assert.equal(code, 1, text);
  assert.ok(text.startsWith(`Cannot open the local web client on port ${port} (EADDRINUSE).`), text);
  assert.match(text, /is using that port\. Close it, or set SWG_WEB_PORT to another number\./);
});
