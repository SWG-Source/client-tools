import test from 'node:test';
import assert from 'node:assert/strict';
import { scanNodeOnlyUsage, stripComments } from '../tools/native-modules-check.mjs';

test('W8-4: scanNodeOnlyUsage catches line-split expressions and stops // comments on all ECMAScript line terminators', () => {
  const multiline = [
    'const a = process',
    '  .env;',
    'const b = require',
    '  ("fs");',
    'const c = module',
    '  .',
    '  exports;',
    'const d = globalThis',
    "  ['Buffer'];",
    'const e = process /* gap */ .cwd();',
  ].join('\n');
  const multiFindings = scanNodeOnlyUsage(multiline);
  assert.deepEqual(
    multiFindings.map(f => [f.rule, f.line]),
    [
      ['process-env', 1],
      ['require-call', 3],
      ['cjs-module-exports', 5],
      ['global-node-api', 8],
      ['process-cwd', 10],
    ],
  );

  // // comments must terminate on \n, \r, \u2028, and \u2029.
  const commentCases = [
    ['LF', '// note\nprocess.env.A;\n', 'process-env', 2],
    ['CR', '// note\rrequire("fs");\r', 'require-call', 2],
    ['LS', '// note\u2028Buffer.from("x");\u2028', 'buffer-global', 2],
    ['PS', '// note\u2029__dirname;\u2029', 'node-dirname', 2],
  ];
  for (const [label, src, rule, line] of commentCases) {
    const findings = scanNodeOnlyUsage(src);
    assert.deepEqual(
      findings.map(f => [f.rule, f.line]),
      [[rule, line]],
      `${label} terminator should expose token on line ${line}`,
    );
    assert.match(stripComments(src), /\S/, `${label}: stripComments should keep code after terminator`);
  }

  // CRLF counts as a single line break.
  const crlf = 'const ok = 1;\r\nconst bad = process\r\n.env;\r\n';
  assert.deepEqual(
    scanNodeOnlyUsage(crlf).map(f => [f.rule, f.line]),
    [['process-env', 2]],
  );
});
