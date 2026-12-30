import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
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
