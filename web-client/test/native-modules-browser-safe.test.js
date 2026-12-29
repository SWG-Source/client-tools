import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NATIVE_DIR_URL = new URL('../public/native/', import.meta.url);
const NATIVE_DIR = fileURLToPath(NATIVE_DIR_URL);
const NATIVE_APP_PATH = fileURLToPath(new URL('../lib/native-app.js', import.meta.url));

const REQUIRED_HELPERS = Object.freeze([
  'audio-zones.mjs',
  'haptics.mjs',
  'screenshots.mjs',
  'render-graph-slots.mjs',
  'frustum-hiz-cull.mjs',
  'stock.mjs',
]);

// Discover every public/native/*.mjs file dynamically so new modules are covered automatically.
function listNativeModules() {
  return readdirSync(NATIVE_DIR, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.mjs'))
    .map(entry => entry.name)
    .sort();
}

// Produce two views of JS source:
// - withoutComments: comments replaced with spaces, string/template literals preserved
// - codeOnly: comments and string/template literal text replaced with spaces
function stripSource(source) {
  const withoutComments = [];
  const codeOnly = [];
  const push = (str, isCode) => {
    withoutComments.push(str);
    codeOnly.push(isCode ? str : str.replace(/[^\r\n]/g, ' '));
  };
  const pushComment = str => {
    const blank = str.replace(/[^\r\n]/g, ' ');
    withoutComments.push(blank);
    codeOnly.push(blank);
  };

  let i = 0;
  const n = source.length;
  // Stack of brace depths for active template literal `${...}` interpolations.
  const templateBraceStack = [];

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Resume a template literal when closing its `${...}` expression.
    if (ch === '}' && templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === 0) {
      templateBraceStack.pop();
      push('}', true);
      i += 1;
      // Continue scanning template literal tail until ` or ${.
      const tailStart = i;
      while (i < n) {
        if (source[i] === '\\' && i + 1 < n) {
          i += 2;
        } else if (source[i] === '`') {
          i += 1;
          push(source.slice(tailStart, i), false);
          break;
        } else if (source[i] === '$' && source[i + 1] === '{') {
          push(source.slice(tailStart, i), false);
          push('${', true);
          i += 2;
          templateBraceStack.push(0);
          break;
        } else {
          i += 1;
        }
      }
      if (i === n && tailStart < n && source[i - 1] !== '`') {
        push(source.slice(tailStart, n), false);
      }
      continue;
    }

    if (templateBraceStack.length > 0) {
      if (ch === '{') templateBraceStack[templateBraceStack.length - 1] += 1;
      else if (ch === '}') templateBraceStack[templateBraceStack.length - 1] -= 1;
    }

    // Line comment.
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < n && source[i] !== '\n' && source[i] !== '\r') i += 1;
      pushComment(source.slice(start, i));
      continue;
    }

    // Block comment.
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      if (i < n) i += 2;
      pushComment(source.slice(start, i));
      continue;
    }

    // Single- or double-quoted string literal.
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < n) {
        if (source[i] === '\\' && i + 1 < n) i += 2;
        else if (source[i] === quote) { i += 1; break; }
        else i += 1;
      }
      push(source.slice(start, i), false);
      continue;
    }

    // Template literal.
    if (ch === '`') {
      const start = i;
      i += 1;
      let closed = false;
      while (i < n) {
        if (source[i] === '\\' && i + 1 < n) i += 2;
        else if (source[i] === '`') {
          i += 1;
          push(source.slice(start, i), false);
          closed = true;
          break;
        } else if (source[i] === '$' && source[i + 1] === '{') {
          push(source.slice(start, i), false);
          push('${', true);
          i += 2;
          templateBraceStack.push(0);
          closed = true;
          break;
        } else {
          i += 1;
        }
      }
      if (!closed) push(source.slice(start, n), false);
      continue;
    }

    push(ch, true);
    i += 1;
  }

  return {
    withoutComments: withoutComments.join(''),
    codeOnly: codeOnly.join(''),
  };
}

function findLine(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

const NODE_SPECIFIER_CHECKS = [
  { label: 'node:* specifier', re: /['"`]node:[a-z0-9_/-]+['"`]/gi },
  { label: 'node:* import/export', re: /\b(?:import|export)\b[^;\n]*?['"`]node:[^'"`]*['"`]/gi },
];

const CODE_GLOBAL_CHECKS = [
  { label: 'require(', re: /(?<![\w$.])require\s*\(/g },
  { label: 'global require(', re: /\b(?:globalThis|window|self)\s*\??\.\s*require\s*\(/g },
  { label: 'process.env', re: /\bprocess\s*\??\.\s*env\b/g },
  { label: 'process.cwd', re: /\bprocess\s*\??\.\s*cwd\b/g },
  { label: 'Buffer global', re: /(?<![\w$.])Buffer\b/g },
  { label: 'global Buffer', re: /\b(?:globalThis|window|self)\s*\??\.\s*Buffer\b/g },
];

function findBrowserSafetyViolations(source) {
  const { withoutComments, codeOnly } = stripSource(source);
  const violations = [];
  const seen = new Set();

  const record = (label, text, match) => {
    const line = findLine(text, match.index);
    const key = `${label}:${line}:${match[0]}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({ label, line, snippet: match[0].trim() });
  };

  for (const { label, re } of NODE_SPECIFIER_CHECKS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(withoutComments)) !== null) record(label, withoutComments, m);
  }

  for (const { label, re } of CODE_GLOBAL_CHECKS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(codeOnly)) !== null) record(label, codeOnly, m);
  }

  return violations;
}

// Dynamically parse the OWN map from lib/native-app.js.
function parseOwnMap(source) {
  const block = /const\s+OWN\s*=\s*new\s+Map\(\s*\[([\s\S]*?)\]\s*\)\s*;/.exec(source);
  assert.ok(block, 'could not locate const OWN = new Map([...]); in lib/native-app.js');
  const stripped = block[1].replace(
    /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    m => (m.startsWith('/') ? '' : m),
  );
  const entries = [];
  const entryRe = /\[\s*(['"])([^'"]+)\1\s*,\s*\[\s*(['"])([^'"]+)\3\s*,\s*(['"])([^'"]+)\5\s*,?\s*\]\s*,?\s*\]/g;
  const residual = stripped.replace(entryRe, (_, _q1, routeName, _q2, relFile, _q3, mime) => {
    entries.push({ routeName, relFile, mime });
    return '';
  });
  assert.equal(
    residual.replace(/[\s,]/g, ''),
    '',
    `unexpected unparsed syntax in OWN map: ${residual.trim()}`,
  );
  return entries;
}

test('browser-safety scanner catches forbidden Node APIs and ignores benign comments/identifiers', () => {
  const badSamples = [
    ["import fs from 'node:fs';", 'node:* specifier'],
    ['import { join } from "node:path/posix";', 'node:* specifier'],
    ['export { readFile } from "node:fs/promises";', 'node:* specifier'],
    ["const mod = await import('node:crypto');", 'node:* specifier'],
    ["const mod = await import(`node:os`);", 'node:* specifier'],
    ["const fs = require('fs');", 'require('],
    ['const x = globalThis.require("fs");', 'global require('],
    ['const v = process.env.NODE_ENV;', 'process.env'],
    ['const v = process?.env?.DEBUG;', 'process.env'],
    ['const d = process.cwd();', 'process.cwd'],
    ['const b = Buffer.from("abc");', 'Buffer global'],
    ['const b = new globalThis.Buffer(4);', 'global Buffer'],
  ];

  for (const [sample, expectedLabel] of badSamples) {
    const found = findBrowserSafetyViolations(sample);
    assert.ok(
      found.some(v => v.label === expectedLabel),
      `expected ${expectedLabel} violation for ${JSON.stringify(sample)}, got ${JSON.stringify(found)}`,
    );
  }

  const cleanSample = `
    // Mentions node:fs, require('x'), process.env.FOO, process.cwd(), Buffer.from('a') in a comment.
    /* Block comment: import('node:crypto'); Buffer; process.env */
    export const NOTE = "Never call require(x), process.env, process.cwd(), or Buffer in browsers.";
    export function ok(obj, myBuffer, myprocess) {
      return obj.require('local') + myBuffer + myprocess.env;
    }
    export function templated(name) {
      return \`hello \${name} with require(hint) and Buffer\`;
    }
  `;
  assert.deepEqual(findBrowserSafetyViolations(cleanSample), []);

  const templateExprBad = 'export const x = `${process.env.SECRET}`;';
  const templateViolations = findBrowserSafetyViolations(templateExprBad);
  assert.ok(
    templateViolations.some(v => v.label === 'process.env'),
    `expected process.env violation inside template expression, got ${JSON.stringify(templateViolations)}`,
  );
});

test('public/native contains all required helper modules and at least one .mjs file', () => {
  const modules = listNativeModules();
  assert.ok(modules.length > 0, 'public/native/ must contain at least one .mjs module');
  for (const helper of REQUIRED_HELPERS) {
    assert.ok(modules.includes(helper), `missing required helper module: public/native/${helper}`);
  }
});

test('every public/native/*.mjs module has zero node:* imports, require(, process.env/cwd, or Buffer globals', () => {
  const modules = listNativeModules();
  const report = [];

  for (const name of modules) {
    const source = readFileSync(join(NATIVE_DIR, name), 'utf8');
    const violations = findBrowserSafetyViolations(source);
    if (violations.length > 0) {
      report.push(`public/native/${name}: ${violations.map(v => `${v.label} at line ${v.line} (${v.snippet})`).join(', ')}`);
    }
  }

  assert.equal(report.length, 0, `browser-unsafe Node usage found:\n${report.join('\n')}`);
});

test('every public/native/*.mjs module parses cleanly via node --check', () => {
  const modules = listNativeModules();
  for (const name of modules) {
    const filePath = join(NATIVE_DIR, name);
    assert.doesNotThrow(
      () => execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe', encoding: 'utf8' }),
      `node --check failed for public/native/${name}`,
    );
  }
});

test('every helper module is registered in lib/native-app.js OWN map and exports at least one function or constant', async () => {
  const ownEntries = parseOwnMap(readFileSync(NATIVE_APP_PATH, 'utf8'));
  const byRelFile = new Map();

  for (const entry of ownEntries) {
    assert.equal(
      byRelFile.has(entry.relFile),
      false,
      `duplicate OWN mapping for ${entry.relFile}`,
    );
    byRelFile.set(entry.relFile, entry);
  }

  for (const helper of REQUIRED_HELPERS) {
    const relFile = `native/${helper}`;
    const entry = byRelFile.get(relFile);
    assert.ok(entry, `helper module ${helper} must be registered in lib/native-app.js OWN map as ${relFile}`);
    assert.equal(entry.mime, 'text/javascript', `OWN MIME type for ${relFile} must be text/javascript`);
    assert.match(entry.routeName, /\.mjs$/, `OWN route name for ${relFile} must end in .mjs`);

    const mod = await import(pathToFileURL(join(NATIVE_DIR, helper)).href);
    const exportsList = Object.entries(mod);
    assert.ok(exportsList.length > 0, `helper module ${helper} must have at least one export`);

    const hasFunctionOrConstant = exportsList.some(([, value]) => (
      typeof value === 'function' || (value !== undefined && value !== null)
    ));
    assert.ok(
      hasFunctionOrConstant,
      `helper module ${helper} must export at least one function or non-nullish constant`,
    );
  }
});
