// Comprehensive browser-purity guard across all SWG Source parity modules.
// Non-parity-* filename so docs/PARITY.md suite counts do not drift.
//
// Enforces:
//   1. ZERO node:* imports across ALL lib/parity/*.js and ALL public/parity-*.js
//   2. ZERO Buffer code references across ALL lib/parity/*.js
//   3. ZERO Date.now( code references across ALL lib/parity/live-*.js
//   4. ZERO Math.random( code references across ALL lib/parity/live-*.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PARITY_DIR = path.join(ROOT, 'lib', 'parity');
const PUBLIC_DIR = path.join(ROOT, 'public');

const KEYWORDS_BEFORE_REGEX = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await',
  'in', 'instanceof', 'of', 'new', 'else', 'do',
]);

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function canStartRegex(prevToken) {
  if (prevToken === '') return true;
  if (KEYWORDS_BEFORE_REGEX.has(prevToken)) return true;
  return /^[\(\[\{,;:=?!&|+\-*%^~<>]$/.test(prevToken);
}

/**
 * Strip JS comments (and optionally mask string/template literal text while
 * preserving newlines and scanning template `${...}` expressions).
 */
function scanJs(source, { maskStrings = false } = {}) {
  const n = source.length;
  let out = '';
  let i = 0;
  let prevToken = '';

  function readTemplate(start) {
    out += maskStrings ? ' ' : '`';
    let idx = start + 1;
    while (idx < n) {
      const ch = source[idx];
      if (ch === '\\') {
        if (maskStrings) {
          if (source[idx + 1] === '\n') out += '\n';
        } else {
          out += ch + (source[idx + 1] ?? '');
        }
        idx += 2;
        continue;
      }
      if (ch === '`') {
        out += maskStrings ? ' ' : '`';
        prevToken = '`';
        return idx + 1;
      }
      if (ch === '$' && source[idx + 1] === '{') {
        out += '${';
        idx += 2;
        let depth = 1;
        prevToken = '{';
        while (idx < n && depth > 0) {
          const inner = source[idx];
          if (inner === '/' && source[idx + 1] === '/') {
            while (idx < n && source[idx] !== '\n') idx += 1;
            continue;
          }
          if (inner === '/' && source[idx + 1] === '*') {
            idx += 2;
            while (idx < n && !(source[idx] === '*' && source[idx + 1] === '/')) {
              if (source[idx] === '\n') out += '\n';
              idx += 1;
            }
            idx += 2;
            continue;
          }
          if (inner === "'" || inner === '"') {
            idx = readString(idx, inner);
            continue;
          }
          if (inner === '`') {
            idx = readTemplate(idx);
            continue;
          }
          if (inner === '/' && canStartRegex(prevToken)) {
            idx = readRegex(idx);
            continue;
          }
          if (inner === '{') {
            depth += 1;
            out += inner;
            prevToken = '{';
            idx += 1;
            continue;
          }
          if (inner === '}') {
            depth -= 1;
            out += inner;
            prevToken = '}';
            idx += 1;
            if (depth === 0) break;
            continue;
          }
          if (isIdentStart(inner)) {
            let end = idx + 1;
            while (end < n && isIdentPart(source[end])) end += 1;
            const word = source.slice(idx, end);
            out += word;
            prevToken = word;
            idx = end;
            continue;
          }
          if (inner === ' ' || inner === '\t' || inner === '\r' || inner === '\n') {
            out += inner;
            idx += 1;
            continue;
          }
          out += inner;
          prevToken = inner;
          idx += 1;
        }
        continue;
      }
      if (maskStrings) {
        out += ch === '\n' ? '\n' : ' ';
      } else {
        out += ch;
      }
      idx += 1;
    }
    return idx;
  }

  function readString(start, quote) {
    out += maskStrings ? ' ' : quote;
    let idx = start + 1;
    while (idx < n) {
      const ch = source[idx];
      if (ch === '\\') {
        if (maskStrings) {
          if (source[idx + 1] === '\n') out += '\n';
          else out += '  ';
        } else {
          out += ch + (source[idx + 1] ?? '');
        }
        idx += 2;
        continue;
      }
      if (ch === quote) {
        out += maskStrings ? ' ' : quote;
        prevToken = quote;
        return idx + 1;
      }
      out += maskStrings ? (ch === '\n' ? '\n' : ' ') : ch;
      idx += 1;
    }
    return idx;
  }

  function readRegex(start) {
    out += maskStrings ? ' ' : '/';
    let idx = start + 1;
    let inClass = false;
    while (idx < n) {
      const ch = source[idx];
      if (ch === '\\') {
        out += maskStrings ? '  ' : ch + (source[idx + 1] ?? '');
        idx += 2;
        continue;
      }
      if (ch === '\n') {
        out += '\n';
        return idx + 1;
      }
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) {
        out += maskStrings ? ' ' : '/';
        idx += 1;
        while (idx < n && isIdentPart(source[idx])) {
          out += maskStrings ? ' ' : source[idx];
          idx += 1;
        }
        prevToken = '/';
        return idx;
      }
      out += maskStrings ? ' ' : ch;
      idx += 1;
    }
    return idx;
  }

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = readString(i, ch);
      continue;
    }
    if (ch === '`') {
      i = readTemplate(i);
      continue;
    }
    if (ch === '/' && canStartRegex(prevToken)) {
      i = readRegex(i);
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < n && isIdentPart(source[end])) end += 1;
      const word = source.slice(i, end);
      out += word;
      prevToken = word;
      i = end;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    prevToken = ch;
    i += 1;
  }
  return out;
}

function findMatches(text, regex) {
  const hits = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (regex.test(lines[i])) {
      hits.push(`L${i + 1}: ${lines[i].trim()}`);
    }
  }
  return hits;
}

const parityFiles = fs
  .readdirSync(PARITY_DIR)
  .filter((name) => name.endsWith('.js'))
  .sort();
const liveParityFiles = parityFiles.filter((name) => name.startsWith('live-'));
const publicParityFiles = fs
  .readdirSync(PUBLIC_DIR)
  .filter((name) => name.startsWith('parity-') && name.endsWith('.js'))
  .sort();

const NODE_IMPORT_RE =
  /(?:\bfrom\s*["'`]node:|^\s*import\s*["'`]node:|\bimport\s*\(\s*["'`]node:|\brequire\s*\(\s*["'`]node:)/;
const BUFFER_RE = /\bBuffer\b/;
const DATE_NOW_RE = /\bDate\s*\.\s*now\s*\(/;
const MATH_RANDOM_RE = /\bMath\s*\.\s*random\s*\(/;

test('browser purity: zero node:* imports across all lib/parity/*.js and public/parity-*.js', () => {
  assert.ok(parityFiles.length > 0, 'Expected lib/parity/*.js files');
  assert.ok(publicParityFiles.length > 0, 'Expected public/parity-*.js files');

  const violations = [];
  for (const name of parityFiles) {
    const clean = scanJs(fs.readFileSync(path.join(PARITY_DIR, name), 'utf8'));
    for (const hit of findMatches(clean, NODE_IMPORT_RE)) {
      violations.push(`lib/parity/${name}:${hit}`);
    }
  }
  for (const name of publicParityFiles) {
    const clean = scanJs(fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8'));
    for (const hit of findMatches(clean, NODE_IMPORT_RE)) {
      violations.push(`public/${name}:${hit}`);
    }
  }

  assert.deepEqual(violations, [], `Found forbidden node:* imports:\n${violations.join('\n')}`);
});

test('browser purity: zero Buffer code references across all lib/parity/*.js', () => {
  assert.ok(parityFiles.length > 0, 'Expected lib/parity/*.js files');

  const violations = [];
  for (const name of parityFiles) {
    const clean = scanJs(fs.readFileSync(path.join(PARITY_DIR, name), 'utf8'), {
      maskStrings: true,
    });
    for (const hit of findMatches(clean, BUFFER_RE)) {
      violations.push(`lib/parity/${name}:${hit}`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found ${violations.length} forbidden Buffer code reference(s):\n${violations.join('\n')}`,
  );
});

test('browser purity: zero Date.now( code references across all lib/parity/live-*.js', () => {
  assert.ok(liveParityFiles.length > 0, 'Expected lib/parity/live-*.js files');

  const violations = [];
  for (const name of liveParityFiles) {
    const clean = scanJs(fs.readFileSync(path.join(PARITY_DIR, name), 'utf8'), {
      maskStrings: true,
    });
    for (const hit of findMatches(clean, DATE_NOW_RE)) {
      violations.push(`lib/parity/${name}:${hit}`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found forbidden Date.now( call(s):\n${violations.join('\n')}`,
  );
});

test('browser purity: zero Math.random( code references across all lib/parity/live-*.js', () => {
  assert.ok(liveParityFiles.length > 0, 'Expected lib/parity/live-*.js files');

  const violations = [];
  for (const name of liveParityFiles) {
    const clean = scanJs(fs.readFileSync(path.join(PARITY_DIR, name), 'utf8'), {
      maskStrings: true,
    });
    for (const hit of findMatches(clean, MATH_RANDOM_RE)) {
      violations.push(`lib/parity/${name}:${hit}`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found forbidden Math.random( call(s):\n${violations.join('\n')}`,
  );
});
