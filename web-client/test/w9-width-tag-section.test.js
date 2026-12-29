import assert from 'node:assert/strict';
import test from 'node:test';
import { importsSharedMemory64 } from '../lib/native-width.js';

const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const section = (id, payload) => [id, payload.length, ...payload];
const memory64Import = section(2, [
  1,
  3, ...Buffer.from('env'),
  6, ...Buffer.from('memory'),
  2, 7, 1, 8,
]);
const typeSection = section(1, [1, 0x60, 0, 0]);
const tableSection = section(4, [1, 0x70, 0, 1]);
const memorySection = section(5, [1, 0, 1]);
const globalSection = section(6, [1, 0x7f, 0, 0x41, 0, 0x0b]);
const customSection = section(0, [0]);
const emptyTagSection = section(13, [0]);
const oneTagSection = section(13, [1, 0, 0]);
const binary = (...sections) => Uint8Array.from([...header, ...sections.flat()]);

test('tag section (13) ordering matches WebAssembly.validate and rejects following memory (5)', () => {
  const illegalMemAfterTag = binary(memory64Import, emptyTagSection, memorySection);
  assert.equal(WebAssembly.validate(illegalMemAfterTag), false);
  assert.equal(importsSharedMemory64(illegalMemAfterTag), false);

  const validWithTag = binary(typeSection, memory64Import, oneTagSection);
  assert.equal(WebAssembly.validate(validWithTag), true);
  assert.equal(importsSharedMemory64(validWithTag), true);

  const cases = [
    ['tag followed by global', binary(typeSection, memory64Import, oneTagSection, globalSection), true],
    ['tag followed by custom then global', binary(typeSection, memory64Import, oneTagSection, customSection, globalSection), true],
    ['duplicate tag section', binary(typeSection, memory64Import, oneTagSection, emptyTagSection), false],
    ['table after tag', binary(typeSection, memory64Import, oneTagSection, tableSection), false],
    ['memory after tag and custom', binary(typeSection, memory64Import, oneTagSection, customSection, memorySection), false],
    ['import after tag', binary(typeSection, emptyTagSection, memory64Import), false],
  ];

  for (const [label, bytes, expected] of cases) {
    assert.equal(WebAssembly.validate(bytes), expected, `WebAssembly.validate mismatch for ${label}`);
    assert.equal(importsSharedMemory64(bytes), expected, `importsSharedMemory64 mismatch for ${label}`);
  }
});
