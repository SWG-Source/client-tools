// A small WebAssembly module with an imported memory, shared by the module tests.
import { strict as assert } from 'node:assert';

const bytes = Buffer.alloc(256, 'synthetic module ');

// A real shared-memory import and an inert custom section.
function fixture(flags = 7, extra = bytes) {
  assert.ok(Number.isInteger(flags) && flags >= 0 && flags <= 255, 'flags must be an integer in 0..255');
  assert.ok(extra instanceof Uint8Array, 'extra must be a Uint8Array');
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  const memory = [3, ...Buffer.from('env'), 6, ...Buffer.from('memory'), 2, flags, 1, 8];
  const size = extra.byteLength + 1;
  assert.ok(size >= 128 && size < 16384);
  return Buffer.from([...header, 2, memory.length + 1, 1, ...memory, 0, (size & 127) | 128, size >> 7, 0, ...extra]);
}

export { bytes, fixture };
