// NET-10 guard: with files being read all the time, the gateway loses no game datagram and holds none back for long.
// The real limit (added p99 under 5 ms) belongs to native/app/tests/net-real/gateway-load.mjs on a quiet computer; the
// test suite runs many files at once, so this one only catches a gateway that blocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { measure } from '../native/app/tests/net-real/gateway-load.mjs';

test('two pages while files are read: nothing lost, no long wait', async t => {
  const r = await measure({ pages: 2, seconds: 2, readers: 4 });
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.megabytesPerSecond > 10, 'files were really read');
  assert.ok(r.sent > 200);
  assert.equal(r.lost + r.upLost, 0);
  assert.ok(r.p50 < 25, `median ${r.p50} ms`);
});
