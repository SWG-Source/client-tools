// native/app/number-gl-objects.py: the step after the link. Every kind of graphics object counts for itself, and what does not fit stops the build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../native/app/number-gl-objects.py', import.meta.url));
const linked = 'var GL={counter:1,getNewId:table=>{var ret=GL.counter++;for(var i=table.length;i<ret;i++)table[i]=null;return ret}};';
const python = spawnSync('python3', ['--version']).status === 0;

function run(text, mode) {
  const dir = mkdtempSync(join(tmpdir(), 'gl-numbers-')), file = join(dir, 'SwgClient.mjs');
  try {
    writeFileSync(file, text);
    const { status } = spawnSync('python3', ['-I', tool, file, ...(mode ? [mode] : [])]);
    return { status, text: readFileSync(file, 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('every kind counts for itself, and no number comes twice', { skip: !python && 'needs python3' }, () => {
  const { status, text } = run(linked);
  assert.equal(status, 0);
  const GL = new Function(text + 'return GL;')(), buffers = [], textures = [];
  const take = table => { const id = GL.getNewId(table); table[id] = {}; return id; };
  assert.deepEqual([take(buffers), take(buffers), take(textures), take(buffers)], [1, 2, 1, 3]);
  buffers[2] = null; // deleted
  assert.equal(take(buffers), 4);
  assert.equal(buffers[0], null);
  assert.equal(textures.length, 2);
  assert.ok(GL.counter > 4);
});

test('off changes nothing; a link with other text stops and changes nothing', { skip: !python && 'needs python3' }, () => {
  assert.deepEqual(run(linked, 'off'), { status: 0, text: linked });
  for (const other of [linked + linked, linked + 'GL.counter++;', linked.replace('ret=GL', 'id=GL')])
    assert.deepEqual(run(other), { status: 1, text: other });
});

test('the link script runs the step unless SWG_GL_NUMBERS says otherwise', () => {
  const lines = readFileSync(new URL('../native/app/build-app.sh', import.meta.url), 'utf8').split('\n');
  const step = lines.findIndex(l => l.startsWith('python3 -I "$M/app/number-gl-objects.py" "$WEB/SwgClient.mjs" "${SWG_GL_NUMBERS:-on}"'));
  assert.ok(step > lines.findIndex(l => l.includes('-o $WEB/SwgClient.mjs')));
  assert.ok(lines.includes('set -eo pipefail')); // so a stop of the step stops the build
});
