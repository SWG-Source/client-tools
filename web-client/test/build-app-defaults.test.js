// native/app/build-app.sh and native/graphics/webgl/build.sh: the defaults are what the release build uses (JSPI on, a pool of 23 threads),
// and the environment still overrides both.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const script = readFileSync(new URL('../native/app/build-app.sh', import.meta.url), 'utf8');

function expansion(name) {
  const found = [...script.matchAll(new RegExp('\\$\\{' + name + ':-([^}]*)\\}', 'g'))].map(m => m[0]);
  assert.ok(found.length > 0, name + ' is read by build-app.sh');
  assert.equal(new Set(found).size, 1, name + ' has one default only: ' + found.join(' '));
  return found[0];
}

function evaluate(expr, env) {
  const clean = { PATH: process.env.PATH };
  return execFileSync('bash', ['-c', 'printf %s "' + expr + '"'], { env: { ...clean, ...env }, encoding: 'utf8' });
}

test('JSPI is on unless SWG_JSPI says otherwise', () => {
  const e = expansion('SWG_JSPI');
  assert.equal(evaluate(e, {}), '1');
  assert.equal(evaluate(e, { SWG_JSPI: '0' }), '0');
  assert.match(script, /if \[ "\$\{SWG_JSPI:-1\}" = 1 \]; then/);
});

test('the thread pool is 23 unless SWG_THREAD_POOL says otherwise', () => {
  const e = expansion('SWG_THREAD_POOL');
  assert.equal(evaluate(e, {}), '23');
  assert.equal(evaluate(e, { SWG_THREAD_POOL: '8' }), '8');
  assert.match(script, /-sPTHREAD_POOL_SIZE=\$\{SWG_THREAD_POOL:-23\}/);
});

test('the renderer script follows the same switch as the link script', () => {
  const renderer = readFileSync(new URL('../native/graphics/webgl/build.sh', import.meta.url), 'utf8');
  const lines = renderer.split('\n'), line = lines.findIndex(l => l.includes('-DSWG_DIRECT_PRESENT'));
  const arguments_ = env => execFileSync('bash', ['-c', lines[line] + '\nprintf "%s|" "$@"', 'build.sh', '-DOWN'],
    { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  assert.equal(arguments_({}), '-DSWG_DIRECT_PRESENT|-DOWN|');
  assert.equal(arguments_({ SWG_JSPI: '0' }), '-DOWN|');
  // Set after the source and output folders are taken off the arguments, before the first file is compiled with them.
  assert.ok(line > lines.findIndex(l => l.includes('shift 2')) && line < lines.findIndex(l => l.startsWith('cc64 ')));
  for (const unit of ['draw/WebGL.cpp', 'program/SwgProgram.cpp'])
    assert.match(lines.find(l => l.includes('-c ' + unit)), /"\$@"/);
});
