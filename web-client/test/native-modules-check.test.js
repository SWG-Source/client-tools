import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkAsmConsts,
  parseArgs,
  parseOwnMap,
  scanNodeOnlyUsage,
  stripComments,
} from '../tools/native-modules-check.mjs';

const CLI_PATH = fileURLToPath(new URL('../tools/native-modules-check.mjs', import.meta.url));
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function runCli(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [CLI_PATH, ...args],
      { cwd, encoding: 'utf8', timeout: 15000 },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') return reject(err);
        resolve({ status: err ? err.code : 0, stdout, stderr });
      },
    );
  });
}

test('parseArgs handles flags and fails fast on invalid arguments', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.json, false);
  assert.equal(defaults.strict, false);
  assert.equal(defaults.help, false);

  const parsed = parseArgs(['--json', '--strict', '--root', '/tmp/example']);
  assert.equal(parsed.json, true);
  assert.equal(parsed.strict, true);
  assert.equal(parsed.root, '/tmp/example');

  const inline = parseArgs(['--root=/tmp/other']);
  assert.equal(inline.root, '/tmp/other');

  const help = parseArgs(['-h']);
  assert.equal(help.help, true);

  assert.throws(() => parseArgs(['--unknown-flag']), /Unknown option/);
  assert.throws(() => parseArgs(['--root']), /Missing value/);
  assert.throws(() => parseArgs(['--root', '--json']), /Missing value/);
  assert.throws(() => parseArgs(['extra-pos']), /Unexpected argument/);
});

test('parseOwnMap extracts routes, targets, and mime types', () => {
  const sample = `
    // header comment
    const OWN = new Map([
      // inline comment
      ['native-alpha.mjs', ['native/alpha.mjs', 'text/javascript']],
      ['native.css', ['native/native.css', 'text/css']],
    ]);
  `;
  const map = parseOwnMap(sample);
  assert.equal(map.entries.length, 2);
  assert.deepEqual(map.byTarget.get('native/alpha.mjs'), [
    { route: 'native-alpha.mjs', target: 'native/alpha.mjs', mimeType: 'text/javascript' },
  ]);
  assert.throws(() => parseOwnMap('const OTHER = new Map();'), /OWN Map/);
  assert.throws(() => parseOwnMap('const OWN = new Map([]);'), /no parseable entries/);
});

test('stripComments and scanNodeOnlyUsage catch Node-only patterns while ignoring comments', () => {
  const clean = `
    // Never use node:fs, require('x'), process.env, or Buffer here.
    /* Multi-line comment mentioning node:path and Buffer.from() */
    export const URL_EXAMPLE = 'https://example.invalid/path';
    export function greet(name) { return name; }
  `;
  assert.deepEqual(scanNodeOnlyUsage(clean), []);
  assert.match(stripComments(clean), /https:\/\/example\.invalid\/path/);

  const dirty = [
    "import { readFileSync } from 'node:fs';",
    "const x = require('path');",
    'const env = process.env.HOME;',
    "const buf = Buffer.from('hi');",
  ].join('\n');
  const findings = scanNodeOnlyUsage(dirty);
  assert.equal(findings.length, 4);
  assert.deepEqual(
    findings.map(f => [f.rule, f.line]),
    [
      ['node-specifier', 1],
      ['require-call', 2],
      ['process-env', 3],
      ['buffer-global', 4],
    ],
  );
});

test('scanNodeOnlyUsage catches expanded Node/CJS/global leaks while ignoring strings and browser globals', () => {
  const clean = [
    '// process.cwd() __dirname __filename module.exports exports.x global.x globalThis.process',
    '/* globalThis["Buffer"] exports?.foo module?.exports */',
    'export const NOTE = "Avoid process.cwd(), __dirname, __filename, module.exports, exports.foo, global.foo, globalThis.process";',
    'export const TPL = `Safe text with process.cwd() and module.exports and ${globalThis.document?.title ?? ""}`;',
    'export function browserOk(obj, myprocess, myglobal, myexports) {',
    '  const doc = globalThis.document ?? globalThis.URL ?? globalThis.Blob;',
    '  const perf = globalThis.performance?.now?.() ?? 0;',
    '  const iso = globalThis.crossOriginIsolated;',
    '  const nav = globalThis.navigator?.getGamepads?.();',
    '  const meta = { exports: 1, global: 2 };',
    '  return [doc, perf, iso, nav, meta.exports, obj.global, obj.require("x"), myprocess.cwd(), myglobal.x, myexports.y];',
    '}',
  ].join('\n');
  assert.deepEqual(scanNodeOnlyUsage(clean), []);

  const dirty = [
    'const d = process.cwd();',
    'const dp = process?.cwd?.();',
    'const dir = __dirname;',
    'const file = __filename;',
    'module.exports = { a: 1 };',
    'module.exports.b = 2;',
    'exports.c = 3;',
    'exports?.d = 4;',
    'const g = global.foo;',
    'const go = global?.bar;',
    'const gp = globalThis.process.env;',
    'const gb = globalThis?.Buffer;',
    "const gr = globalThis['require'];",
    'const tpl = `${__dirname}`;',
  ].join('\n');
  const findings = scanNodeOnlyUsage(dirty);
  assert.deepEqual(
    findings.map(f => [f.rule, f.line]),
    [
      ['process-cwd', 1],
      ['process-cwd', 2],
      ['node-dirname', 3],
      ['node-filename', 4],
      ['cjs-module-exports', 5],
      ['cjs-module-exports', 6],
      ['cjs-exports', 7],
      ['cjs-exports', 8],
      ['node-global', 9],
      ['node-global', 10],
      ['global-node-api', 11],
      ['global-node-api', 12],
      ['global-node-api', 13],
      ['node-dirname', 14],
    ],
  );
});

test('CLI --help exits 0 and documents flags', async () => {
  const res = await runCli(['--help']);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /--json/);
  assert.match(res.stdout, /--strict/);
  assert.match(res.stdout, /--help/);
  assert.equal(res.stderr, '');
});

test('CLI fails fast with exit code 2 on bad flag', async () => {
  const res = await runCli(['--definitely-not-a-flag']);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /Unknown option/);
});

test('CLI --json --strict passes cleanly on the repository copy', async () => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const res = await runCli(['--json', '--strict'], repoRoot);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const report = JSON.parse(res.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.strict, true);
  assert.equal(report.failedCount, 0);
  assert.ok(report.moduleCount >= 8, `expected >= 8 modules, got ${report.moduleCount}`);
  assert.equal(report.passedCount, report.moduleCount);
  assert.deepEqual(report.orphanOwnRoutes, []);

  for (const mod of report.modules) {
    assert.equal(mod.ok, true, mod.file);
    assert.equal(mod.registered, true, mod.file);
    assert.equal(mod.mimeType, 'text/javascript', mod.file);
    assert.equal(mod.imported, true, mod.file);
    assert.deepEqual(mod.nodeOnlyFindings, [], mod.file);
    assert.ok(mod.exportCount > 0, mod.file);
    const raw = readFileSync(join(repoRoot, mod.path));
    assert.equal(mod.bytes, raw.byteLength, mod.file);
    assert.equal(mod.sha256, sha256(raw), mod.file);
  }

  const rg = report.modules.find(m => m.file === 'render-graph-v3.mjs');
  assert.ok(rg, 'expected render-graph-v3.mjs in report');
  assert.ok(rg.graphValidation, 'expected graphValidation on render-graph-v3.mjs');
  assert.equal(rg.graphValidation.ok, true);
  assert.deepEqual(rg.graphValidation.errors, []);

  const rg4 = report.modules.find(m => m.file === 'render-graph-v4.mjs');
  if (rg4) {
    assert.ok(rg4.graphValidation, 'expected graphValidation on render-graph-v4.mjs');
    assert.equal(rg4.graphValidation.validator, 'validateGraphV4');
    assert.equal(rg4.graphValidation.ok, true);
    assert.deepEqual(rg4.graphValidation.errors, []);
    assert.deepEqual(rg4.graphValidation.warnings, []);
  }

  const textRes = await runCli([], repoRoot);
  assert.equal(textRes.status, 0);
  assert.match(textRes.stdout, /native-modules-check: PASS/);
  assert.match(textRes.stdout, /validateGraphV3: ok=true/);
  if (rg4) {
    assert.match(textRes.stdout, /validateGraphV4: ok=true/);
  }
});

test('EM_ASM guard validates each emitted signature, including minified expression bodies', () => {
  const args = Array.from({ length: 16 }, (_, i) => '$' + i).join(',');
  const table = `var ASM_CONSTS = {
    100: (${args}) => { const note = "$18 }"; return invoke($0, $15, /$19,}/); },
    205: $0 => Math.min($0, 1),
    211: () => ({ text: '$92', nested: [1, 2] }), // $20
  };`;
  assert.deepEqual(checkAsmConsts(table), { entries: 3, maxArgs: 16, error: null });
  const broken = table.replace('invoke($0, $15', 'invoke($0, $16, $24');
  assert.match(checkAsmConsts(broken).error, /entry 1.*\$16/);
  assert.match(checkAsmConsts(table.replace('Math.min($0', 'Math.min($1')).error, /entry 2.*\$1/);
  assert.match(checkAsmConsts('const ASM_CONSTS={3:()=>`text ${$3}`}').error, /entry 1.*\$3/);
  const more = table.replace('$14,$15)', '$14,$15,$16)').replace('invoke($0, $15', 'invoke($0, $16');
  assert.deepEqual(checkAsmConsts(more), { entries: 3, maxArgs: 17, error: null });
});

test('EM_ASM guard rejects missing, ambiguous and truncated tables', () => {
  const table = 'var ASM_CONSTS={1:()=>0};';
  for (const bad of [
    'const m = "ASM_CONSTS={1:()=>0}";', table + table, 'ASM_CONSTS={}',
    'ASM_CONSTS={1:()=>{', 'ASM_CONSTS={1:($0,$0)=>$0}', 'ASM_CONSTS={1:()=>0,1:()=>1}', 'ASM_CONSTS={1:($0)=>[1)}',
  ]) assert.throws(() => checkAsmConsts(bad), /ASM_CONSTS/);
  assert.throws(() => parseArgs(['--glue', '--json']), /--glue/);
  assert.throws(() => parseArgs(['--glue=a', '--glue=b']), /--glue/);
});
