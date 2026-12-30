// Takes functions out of the published game source as they stand, compiles them with small stand-ins, and runs the result.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const source = path => readFileSync(new URL('../native/' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
export const compiler = ['g++', 'clang++'].find(c => spawnSync(c, ['--version']).status === 0);
export const needsCompiler = compiler ? {} : { skip: 'no C++ compiler' };

// From the line that starts with `start` to the first line that is only "}".
export function definition(text, start) {
  const from = text.indexOf('\n' + start) + 1;
  if (!from) throw new Error('not in the source: ' + start);
  return text.slice(from, text.indexOf('\n}\n', from) + 3);
}

export function run(code, flags = []) {
  const folder = mkdtempSync(join(tmpdir(), 'native-unit-'));
  try {
    writeFileSync(join(folder, 'unit.cpp'), code);
    const build = flags => execFileSync(compiler, ['-std=gnu++17', '-w', '-g', '-O1', ...flags, '-o', join(folder, 'unit'), join(folder, 'unit.cpp')], { stdio: 'pipe' });
    const plain = flags.filter(f => !f.startsWith('-fsanitize'));
    try { build(flags); } catch (e) { if (plain.length === flags.length) throw e; build(plain); }   // not every compiler has the memory checks
    return execFileSync(join(folder, 'unit'), { encoding: 'utf8' }).trim().split('\n');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
