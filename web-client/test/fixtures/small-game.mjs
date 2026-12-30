// A made-up game folder, just large enough for `generate-native-pins --stock-dir`: client.cfg mounts one table and the
// archives that are named beside it. There is no game data in it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function smallTre(seed = 1) {
  const buf = Buffer.alloc(64);
  buf.write('EERT5000', 0, 'ascii');
  buf.writeUInt32LE(36, 12);
  buf.writeUInt32LE(16, 20);
  for (let i = 36; i < buf.length; i++) buf[i] = (seed * 31 + i) & 0xff;
  return buf;
}

export function smallGame(dir, archives = {}) {
  const table = Buffer.from('data_00.tre\0'), head = Buffer.alloc(36);
  head.write(' COT1000', 0, 'latin1');
  head.writeUInt32LE(1, 28);
  head.writeUInt32LE(table.length, 32);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'sku0_client.toc'), Buffer.concat([head, table]));
  writeFileSync(join(dir, 'data_00.tre'), smallTre());
  const mounts = Object.keys(archives).map((name, i) => `searchTree_00_${i + 1}=${name}`);
  writeFileSync(join(dir, 'client.cfg'), ['[SharedFile]', 'searchTOC_00_0=sku0_client.toc', ...mounts, ''].join('\n'));
  for (const [name, data] of Object.entries(archives)) if (data) writeFileSync(join(dir, name), data);
  return dir;
}
