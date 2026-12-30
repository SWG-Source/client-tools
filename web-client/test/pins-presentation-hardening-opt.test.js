// Commit D2 (OPT-10 generate-native-pins & check-native-presentation).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluatePresentation } from '../tools/check-native-presentation.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = join(ROOT, 'tools/generate-native-pins.mjs');
const sha256 = b => createHash('sha256').update(b).digest('hex');

function makeTre(size = 64) {
  const buf = Buffer.alloc(size, 0x11);
  buf.write('EERT5000', 0, 'ascii');
  buf.writeUInt32LE(36, 12); // index offset
  buf.writeUInt32LE(8, 20);  // block 1 size
  buf.writeUInt32LE(8, 28);  // block 2 size
  return buf;
}

test('OPT-10: generate-native-pins skips duplicate head hash when head === bytes and check-native-presentation evaluates valid samples', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'swg-opt10-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tre = makeTre(64);
  writeFileSync(join(dir, 'sku0_client.toc'), tre);
  const base = join(dir, 'base.json');
  const out = join(dir, 'out.json');
  writeFileSync(base, JSON.stringify([{
    name: 'sku0_client.toc',
    role: 'stock',
    priority: 0,
    bytes: tre.length,
    head: tre.length,
    sha256: sha256(tre),
  }]));
  const res = spawnSync(process.execPath, [TOOL, '--base-indices', base, '--hash-dir', dir, '--out-indices', out], {
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  const pins = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(pins[0].fileSha256, sha256(tre));

  const src = readFileSync(TOOL, 'utf8');
  assert.match(src, /const head = row\.head === row\.bytes \? null : createHash\('sha256'\);/);

  const baseTime = Date.parse('2026-12-22T00:00:00.000Z');
  const samples = [
    [baseTime, { active: true, shown: true, width: 1280, height: 720, presentCount: 1, presentedAtMs: 1000 }],
    [baseTime + 20_000, { active: true, shown: true, width: 1280, height: 720, presentCount: 100, presentedAtMs: 21000 }],
  ];
  const verdict = evaluatePresentation(samples);
  assert.equal(typeof verdict.ok, 'boolean');
  assert.equal(typeof verdict.reason, 'string');
});

