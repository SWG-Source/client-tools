import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAsmConsts, main, parseArgs } from '../tools/native-modules-check.mjs';

const MAX_FILE_BYTES = 4 * 1024 * 1024;

function makeSyntheticRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-f5-741-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'public', 'native'), { recursive: true });
  writeFileSync(
    join(root, 'lib', 'native-app.js'),
    "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n",
  );
  writeFileSync(join(root, 'public', 'native', 'a.mjs'), 'export const a = 1;\n');
  return root;
}

async function runMain(args) {
  let stdout = '';
  let stderr = '';
  const status = await main(args, {
    stdout: { write: chunk => { stdout += chunk; } },
    stderr: { write: chunk => { stderr += chunk; } },
  });
  return { status, stdout, stderr };
}

test('F5-741 checkAsmConsts ignores $N in strings, comments, regexes, and template text while scanning ${...}', () => {
  const clean = [
    'const s = "ASM_CONSTS={1:()=>$99}";',
    'const r = /ASM_CONSTS={2:()=>$98}/;',
    'const t = `ASM_CONSTS={3:()=>$97}`;',
    '/* ASM_CONSTS={4:()=>$96} */',
    '// ASM_CONSTS={5:()=>$95}',
    'var ASM_CONSTS = {',
    '  1: ($0, $1) => {',
    '    const a = "$9 }";',
    "    const b = '$8 {';",
    '    const c = `plain $7 \\${$6} \\`${$0}`;',
    '    // $10 }',
    '    /* $11 { */',
    '    return [$0, $1, a, b, c, /["\'`},$12]/.test($0), /[\\/]/.test($1)];',
    '  },',
    '  2: ($0) => `${{ a: { b: $0 } }.a.b}`,',
    '  3: ($0) => `${/}/}` + `${/`/}` + $0,',
    '  4: ($0) => `a ${`b ${$0}`}`,',
    '};',
  ].join('\n');
  assert.deepEqual(checkAsmConsts(clean), { entries: 4, maxArgs: 2, error: null });

  assert.match(
    checkAsmConsts('var ASM_CONSTS={1:($0)=>`a ${`b ${$9}`} ${$0}`}').error,
    /entry 1.*\$9/,
  );
  assert.match(
    checkAsmConsts('var ASM_CONSTS={1:($0)=>`${({a:$9}).a} ${$0}`}').error,
    /entry 1.*\$9/,
  );
  assert.match(
    checkAsmConsts('var ASM_CONSTS={1:($0)=>`${"}"+$9}`}').error,
    /entry 1.*\$9/,
  );
  assert.deepEqual(
    checkAsmConsts('var ASM_CONSTS={1:($0)=>`${/}/}+$9`}'),
    { entries: 1, maxArgs: 1, error: null },
  );
  assert.match(
    checkAsmConsts('var ASM_CONSTS={1:($0)=>`${/}/+$9}`}').error,
    /entry 1.*\$9/,
  );
  assert.match(
    checkAsmConsts('var ASM_CONSTS={1:($0)=>\\u0000}'.replace('\\u0000', '`$9` + $9')).error,
    /entry 1.*\$9/,
  );
  assert.match(
    checkAsmConsts('\uFEFFvar ASM_CONSTS={1:($0)=>$0+$2}').error,
    /entry 1.*\$2/,
  );
});

test('F5-741 checkAsmConsts handles regex literals after control-flow parens and block braces', () => {
  // Regression: previously crashed with "Incomplete ASM_CONSTS entry" or
  // silently stopped after entry 1 and missed undeclared $9 in entry 2.
  const quoteAfterControl = [
    'var ASM_CONSTS={1:($0)=>{if($0)/"/.test("a $9 b");return $0;}}',
    'var ASM_CONSTS={1:($0)=>{for(let i=0;i<1;i++)/"/.test("a $9 b");return $0;}}',
    'var ASM_CONSTS={1:($0)=>{while(0)/"/.test("a $9 b");return $0;}}',
    'var ASM_CONSTS={1:($0)=>{if($0){}/"/.test("a $9 b");return $0;}}',
    'var ASM_CONSTS={1:($0)=>`${(()=>{if($0)/}/.test("x");return $0;})()}`}',
    'if(1)/"/;var ASM_CONSTS={1:($0)=>$0+"x"}',
    'var ASM_CONSTS={1:($0)=>{if($0)/*c*//}/.test("x");return $0;}}',
    'var ASM_CONSTS={1:($0)=>{if($0){}/`/.test("x");return $0;}}',
    'var ASM_CONSTS={1:($0)=>{if($0)/a\\//.test("x");return $0;}}',
  ];
  for (const src of quoteAfterControl) {
    assert.deepEqual(checkAsmConsts(src), { entries: 1, maxArgs: 1, error: null }, src);
  }

  const mustStillCatchEntry2 = [
    'var ASM_CONSTS={1:($0)=>{if($0)/}/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={1:($0)=>{if($0){}/}/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={1:($0)=>{if($0){}else{}/}/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={1:($0)=>{try{foo();}catch(e){}/}/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={1:($0)=>{switch($0){case 1:break;}/}/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={1:($0)=>{while(0){}/}/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={1:($0)=>{if($0)/a,b/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={1:($0)=>{if($0){}/a,b/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={1:($0)=>{const x=$0;{let y=1;}/}/.test("x");},2:($0)=>$9}',
    'var ASM_CONSTS={\n  1: ($0) => {\n    if ($0) {} /}/.test("x");\n  },\n  2: ($0) => $9\n};',
  ];
  for (const src of mustStillCatchEntry2) {
    const res = checkAsmConsts(src);
    assert.equal(res.entries, 2, src);
    assert.match(res.error ?? '', /entry 2.*\$9/, src);
  }
});

test('F5-741 checkAsmConsts distinguishes division from regex after ++/--, keyword properties, and object literals', () => {
  // Regression: postfix ++/-- and keyword-named properties previously started
  // fake regex literals that swallowed undeclared $9 tokens.
  const mustCatch = [
    'var ASM_CONSTS={1:($0)=>($0++ / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0-- / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0++ / $9) + ($0 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0+($0++/ $9)+(1/2))}',
    'var ASM_CONSTS={1:($0)=>($0.return / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0.in / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0.new / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0.delete / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0.await / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0?.return / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0?.in / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>($0.return /*c*/ / $9) + (1 / 2)}',
    'var ASM_CONSTS={1:($0)=>({a:1}/$9)+(1/2)}',
    'var ASM_CONSTS={1:($0)=>{return {a:1}/$9+(1/2);}}',
    'var ASM_CONSTS={1:($0)=>{const x={a:1}/$9+(1/2);return x;}}',
    'var ASM_CONSTS={1:($0)=>obj.if($0)/$9+(1/2)}',
    'var ASM_CONSTS={1:($0)=>($0+1)/$9+(1/2)}',
    'var ASM_CONSTS={1:($0)=>$0[0]/$9+(1/2)}',
    'var ASM_CONSTS={1:($0)=>f($0)/$9+(1/2)}',
    'var ASM_CONSTS={1:($0)=>($0++)/$9+(1/2)}',
  ];
  for (const src of mustCatch) {
    assert.match(checkAsmConsts(src).error ?? '', /entry 1.*\$9/, src);
  }

  // Genuine unary/binary + before regex must still treat /.../ as a regex.
  const validRegexAfterPlus = [
    'var ASM_CONSTS={1:($0)=>+/$9/}',
    'var ASM_CONSTS={1:($0)=>$0 + + /$9/}',
    'var ASM_CONSTS={1:($0)=>$0++ + /$9/}',
    'var ASM_CONSTS={1:($0)=>$0+++/$9/}',
    'var ASM_CONSTS={1:($0)=>$0 + /*c*/ + /$9/}',
    'var ASM_CONSTS={1:($0)=>return /*c*/ /$9/;}'.replace('return /*c*/ /$9/;', '{return /*c*/ /$9/;}'),
  ];
  for (const src of validRegexAfterPlus) {
    assert.deepEqual(checkAsmConsts(src), { entries: 1, maxArgs: 1, error: null }, src);
  }
});

test('F5-741 checkAsmConsts handles nested parens, comma expressions, object keys vs shorthand/ternary/computed', () => {
  const clean = [
    'var ASM_CONSTS = {',
    '  1: ($0) => (((($0)))),',
    '  2: ($0, $1) => ($0, $1, { $9: $0, $8: 1, "$7": $1 }),',
    '  3: ($0) => ({ a: $0, b: $0.$9, c: $0?.$8, d: $0 + $1foo + foo$2 }),',
    '  4: ($0) => $0 ? () => $0 : () => 0,',
    '  5: ($0) => $0,',
    '};',
  ].join('\n');
  assert.deepEqual(checkAsmConsts(clean), { entries: 5, maxArgs: 2, error: null });

  const bad = [
    ['comma expr in parens', 'var ASM_CONSTS={1:($0)=>($0,$9)}'],
    ['nested parens', 'var ASM_CONSTS={1:($0)=>((((($0+$9)))))}'],
    ['nested arrow body', 'var ASM_CONSTS={1:($0)=>$0?()=>1:()=>$9}'],
    ['object shorthand', 'var ASM_CONSTS={1:($0)=>({$9})}'],
    ['object key with undecl value', 'var ASM_CONSTS={1:($0)=>({$9:$9})}'],
    ['computed key', 'var ASM_CONSTS={1:($0)=>({[$9]:$0})}'],
    ['ternary branch', 'var ASM_CONSTS={1:($0)=>$0?$9:$0}'],
    ['nested ternary inside object', 'var ASM_CONSTS={1:($0)=>({a:$0?$9:1})}'],
    ['comma in ternary parens', 'var ASM_CONSTS={1:($0)=>$0?($0,$9):0}'],
    ['trailing comma object with bad field', 'var ASM_CONSTS={1:($0)=>({a:1,b:{c:$0,},d:$9,})}'],
    ['switch case expr', 'var ASM_CONSTS={1:($0)=>{switch($0){case $9:break;}}}'],
  ];
  for (const [label, src] of bad) {
    assert.match(checkAsmConsts(src).error ?? '', /entry 1.*\$9/, label);
  }
});

test('F5-741 checkAsmConsts stays fast (no ReDoS) on 50k-100k adversarial inputs', () => {
  const adversarial = [
    ['100k-alpha', 'a'.repeat(100000)],
    ['100k-asm-spaces', 'ASM_CONSTS' + ' '.repeat(99990)],
    ['100k-asm-repeat', 'ASM_CONSTS '.repeat(9000)],
    ['100k-asm-eq-spaces', 'ASM_CONSTS=' + ' '.repeat(99989)],
    ['100k-digits-table', 'var ASM_CONSTS={' + '1'.repeat(99980) + '=>0}'],
    ['90k-parens-in-sig', 'var ASM_CONSTS={1:(' + '$0,'.repeat(30000) + ')=>0}'],
    ['50k-nested-parens', 'var ASM_CONSTS={1:()=>' + '('.repeat(25000) + '0' + ')'.repeat(25000) + '}'],
    ['50k-nested-tpl', 'var ASM_CONSTS={1:()=>' + '`${'.repeat(10000) + '0' + '}`'.repeat(10000) + '}'],
    ['90k-dollar-refs', 'var ASM_CONSTS={1:($0)=>' + '$0+'.repeat(30000) + '0}'],
    ['100k-key-spaces', 'var ASM_CONSTS={1:($0)=>({' + ' '.repeat(45000) + '$9' + ' '.repeat(45000) + ':$0})}'],
    ['100k-unclosed-comment', '/*'.repeat(50000)],
    ['100k-unclosed-line', '//' + '$0'.repeat(50000)],
    ['100k-unclosed-regex', 'var ASM_CONSTS={1:()=>/' + 'a'.repeat(99970)],
    ['80k-regex-classes', 'var ASM_CONSTS={1:()=>/' + '[]'.repeat(40000) + '/}'],
    ['5000-entries', 'var ASM_CONSTS={' + Array.from({ length: 5000 }, (_, i) => `${i}:($0)=>$0`).join(',') + '}'],
    ['5001-entries-tail-err', 'var ASM_CONSTS={' + Array.from({ length: 5000 }, (_, i) => `${i}:($0)=>$0`).join(',') + ',99999:($0)=>$1}'],
    ['100k-plus-div', 'var ASM_CONSTS={1:($0)=>' + '$0++/'.repeat(20000) + '1}'],
    ['100k-tpl-escaped', '`' + '\\`'.repeat(49999) + '`'],
    ['100k-quote-escaped', '"' + '\\"'.repeat(49999) + '"'],
    ['100k-if-parens', 'var ASM_CONSTS={1:($0)=>{' + 'if(1)'.repeat(10000) + '/}/;}}'],
  ];

  // Warm up JIT.
  checkAsmConsts('var ASM_CONSTS={1:($0)=>$0}');

  for (const [label, src] of adversarial) {
    const t0 = performance.now();
    try {
      checkAsmConsts(src);
    } catch {
      // Throwing on malformed input is expected for many adversarial cases.
    }
    const dt = performance.now() - t0;
    assert.ok(dt < 500, `checkAsmConsts took ${dt.toFixed(1)} ms on ${label} (len=${src.length})`);
  }
});

test('F5-741 --glue enforces 4 MiB bounds, rejects symlink/FIFO/directory/NUL, and redacts secrets', async t => {
  const root = makeSyntheticRepo(t);
  const realFile = join(root, 'SwgClient.mjs');
  writeFileSync(realFile, 'throw new Error("NEVER_RUN_GLUE"); var ASM_CONSTS={1:($0)=>$0};');

  // Exact 4 MiB boundary passes; 4 MiB + 1 byte fails cleanly.
  const prefix = 'var ASM_CONSTS={1:($0)=>$0};/*';
  const exact4m = join(root, 'exact4m.mjs');
  writeFileSync(exact4m, prefix + 'x'.repeat(MAX_FILE_BYTES - prefix.length - 2) + '*/');
  const exactRes = await runMain(['--json', '--root', root, '--glue', exact4m]);
  assert.equal(exactRes.status, 0, exactRes.stdout + exactRes.stderr);
  assert.deepEqual(JSON.parse(exactRes.stdout).glue, { entries: 1, maxArgs: 1, error: null });

  const over4m = join(root, 'over4m.mjs');
  writeFileSync(over4m, prefix + 'x'.repeat(MAX_FILE_BYTES + 1 - prefix.length - 2) + '*/');
  const overRes = await runMain(['--json', '--root', root, '--glue', over4m]);
  assert.equal(overRes.status, 1);
  assert.match(JSON.parse(overRes.stdout).error, /at most 4 MiB/);

  // Symlink rejected (O_NOFOLLOW).
  const sym = join(root, 'sym.mjs');
  symlinkSync(realFile, sym);
  const symRes = await runMain(['--json', '--root', root, '--glue', sym]);
  assert.equal(symRes.status, 1);
  assert.match(JSON.parse(symRes.stdout).error, /Cannot read generated wrapper/);

  // Directory rejected.
  const dir = join(root, 'dir.mjs');
  mkdirSync(dir);
  const dirRes = await runMain(['--json', '--root', root, '--glue', dir]);
  assert.equal(dirRes.status, 1);
  assert.match(JSON.parse(dirRes.stdout).error, /Cannot read generated wrapper/);

  // FIFO rejected without blocking (O_NONBLOCK).
  const fifo = join(root, 'pipe.mjs');
  execFileSync('mkfifo', [fifo]);
  const fifoRes = await runMain(['--json', '--root', root, '--glue', fifo]);
  assert.equal(fifoRes.status, 1);
  assert.match(JSON.parse(fifoRes.stdout).error, /Cannot read generated wrapper/);

  // NUL byte and whitespace-only rejected in parseArgs / CLI.
  assert.throws(() => parseArgs(['--glue', join(root, 'a\0b.mjs')]), /--glue/);
  assert.throws(() => parseArgs(['--glue=   ']), /--glue/);
  const nulRes = await runMain(['--json', '--root', root, '--glue', join(root, 'a\0b.mjs')]);
  assert.equal(nulRes.status, 2);
  assert.match(nulRes.stderr, /Expected one file for --glue/);

  // Error redaction for secret-bearing URLs/paths and overlong undeclared identifiers.
  const secretUrl = 'https://alice:s3cr3tPw@example.test/SwgClient.mjs?token=topSecretTok99';
  const urlRes = await runMain(['--json', '--root', root, `--glue=${secretUrl}`]);
  assert.equal(urlRes.status, 1);
  assert.doesNotMatch(urlRes.stdout + urlRes.stderr, /alice|s3cr3tPw|topSecretTok99|NEVER_RUN_GLUE/);

  const secretPathRes = await runMain(['--root', root, '--glue', join(root, 'token=pathSecret99', 'SwgClient.mjs')]);
  assert.equal(secretPathRes.status, 1);
  assert.doesNotMatch(secretPathRes.stdout + secretPathRes.stderr, /pathSecret99/);

  const dupRes = await runMain(['--glue=a', `--glue=${secretUrl}`]);
  assert.equal(dupRes.status, 2);
  assert.doesNotMatch(dupRes.stdout + dupRes.stderr, /alice|s3cr3tPw|topSecretTok99/);

  const unknownRes = await runMain([`--unknown=${secretUrl}`]);
  assert.equal(unknownRes.status, 2);
  assert.doesNotMatch(unknownRes.stdout + unknownRes.stderr, /alice|s3cr3tPw|topSecretTok99/);
  assert.match(unknownRes.stderr, /\[REDACTED\]@example\.test\/SwgClient\.mjs\[REDACTED\]/);

  const longVar = join(root, 'longvar.mjs');
  writeFileSync(longVar, 'var ASM_CONSTS={1:()=>$999999999999999999}');
  const longRes = await runMain(['--json', '--root', root, '--glue', longVar]);
  assert.equal(longRes.status, 1);
  const longReport = JSON.parse(longRes.stdout);
  assert.equal(longReport.glue.error, 'ASM_CONSTS entry 1 refers to undeclared $99999999999');

  const badUtf8 = join(root, 'badutf8.mjs');
  writeFileSync(badUtf8, Buffer.from([0xff, 0xfe]));
  const utf8Res = await runMain(['--root', root, '--glue', badUtf8]);
  assert.equal(utf8Res.status, 1);
  assert.match(utf8Res.stderr, /UTF-8/);
  assert.doesNotMatch(utf8Res.stdout + utf8Res.stderr, /badutf8\.mjs/);
});
