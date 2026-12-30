import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const native = fileURLToPath(new URL('../native/', import.meta.url));
const webgl = join(native, 'graphics/webgl');

test('all Classic renderer includes and archive members come from this checkout', () => {
  const folders = ['draw', 'program', 'translator'];
  for (const folder of folders) {
    for (const name of readdirSync(join(webgl, folder)).filter(f => /\.(cpp|h|inc)$/.test(f))) {
      const text = readFileSync(join(webgl, folder, name), 'utf8');
      for (const [, file] of text.matchAll(/^\s*#\s*include\s+"([^"/]+\.(?:inc|h))"/gm)) {
        assert.ok(folders.some(f => existsSync(join(webgl, f, file))), folder + '/' + name + ' includes ' + file);
      }
    }
  }
  const build = readFileSync(join(webgl, 'build.sh'), 'utf8');
  assert.match(build, /^cc64 .*?-DSWG_CLASSIC_ONLY .*?-c draw\/WebGL\.cpp/m);
  assert.match(build, /^ *em\+\+ .*?-DSWG_CLASSIC_ONLY .*?-c translator\//m);
  assert.match(build, /^ *em\+\+ .*?-DSWG_CLASSIC_ONLY .*?-c program\/SwgProgram\.cpp/m);
  assert.match(build, /^emar rcs .*libswg_webgl\.a" "\$OUT\/objects\/WebGL\.o"$/m);
  assert.match(build, /^emar rcs .*libswg_shader\.a" "\$OUT"\/objects\/\{Pixel,Vertex,SwgProgram\}\.o$/m);
});

test('the graphics set script names withheld sources instead of leaving them out of an archive', () => {
  const tree = mkdtempSync(join(tmpdir(), 'graphics-set-'));
  try {
    writeFileSync(join(tree, 'FLAGS.sh'), '');
    const script = join(tree, 'build-graphics-set.sh');
    copyFileSync(join(native, 'build-graphics-set.sh'), script);
    const missing = ['engine/client/library/clientGraphics/src/shared/Test.cpp', 'engine/shared/library/sharedTerrain/src/shared/Test.cpp'];
    writeFileSync(join(tree, 'HELD.md'), missing.map(file => '| `source/' + file + '` | withheld |').join('\n') + '\n');
    const run = spawnSync('bash', [script, join(tree, 'out')],
      { env: { PATH: process.env.PATH, HOME: tree, SWG_WASM64: '1', SWG_SRC_TREE: tree }, encoding: 'utf8' });
    assert.equal(run.status, 1);
    for (const file of missing) assert.ok(run.stderr.includes(file), file);
    assert.ok(!existsSync(join(tree, 'out')));
  } finally {
    rmSync(tree, { recursive: true });
  }
});

test('the graphics set script refuses wasm32 and has valid syntax', () => {
  const script = join(native, 'build-graphics-set.sh');
  execFileSync('bash', ['-n', script]);
  assert.equal(spawnSync('bash', [script, '/nonexistent'], { env: { PATH: process.env.PATH } }).status, 2);
});
