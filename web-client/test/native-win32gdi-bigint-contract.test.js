import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// E5-143 / F5-229 regression guard:
// Under -sMEMORY64=1 (-m64), Emscripten passes EM_JS pointer parameters as raw
// JS BigInt values (i64). Passing them directly to UTF8ToString(),
// stringToUTF8(), HEAP* indexing, arithmetic, unary +, or Math.* throws:
//   TypeError: Cannot mix BigInt and other types, use explicit conversions
// Emscripten's readEmAsmArgs() converts EM_ASM* 'p' pointer args via
// Number(HEAPU64[buf/8]), but 'j' (i64) args arrive as raw BigInt, and any
// BigInt()/HEAP64/HEAPU64 value inside EM_ASM* also stays BigInt until
// explicitly converted with Number(...).
//
// This guard prevents sync-fork.sh stale-freeze rollbacks (such as 75ced2f)
// from reverting Win32Gdi.cpp swg_gdi_text line 397 or introducing the same
// pattern anywhere under native/platform/ or native/replacement/.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCAN_DIRS = ['native/platform', 'native/replacement'];
const SOURCE_EXTS = new Set(['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.hxx']);
const WIN32GDI_REL = 'native/platform/engine/shared/library/sharedFoundation/src/linux/Win32Gdi.cpp';

const EM_JS_MACRO_RE = /\b(?:MAIN_THREAD_)?(?:ASYNC_)?EM_(?:ASYNC_)?JS(?:_INT|_DOUBLE|_PTR)?\s*\(/g;
const EM_ASM_MACRO_RE = /\b(?:MAIN_THREAD_)?(?:ASYNC_)?EM_ASM(?:_INT_DIRECT|_DOUBLE_DIRECT|_INT_V|_DOUBLE_V|_INT|_DOUBLE|_PTR)?\s*\(/g;

const POINTER_OR_I64_TYPEDEF_RE = /\b(?:int64_t|uint64_t|intptr_t|uintptr_t|size_t|ptrdiff_t|ssize_t|off_t|LPCSTR|LPSTR|LPCWSTR|LPWSTR|LPVOID|LPCVOID|PVOID|HWND|HANDLE|HINSTANCE|HDC|HGDIOBJ|DWORD_PTR|ULONG_PTR|LONG_PTR|UINT_PTR|INT_PTR)\b|\blong\s+long\b/;

const HEAP_VIEW_RE = /^HEAP(?:8|U8|16|U16|32|U32|F32|F64|64|U64|I64)$/;
const BIGINT_HEAP_VIEW_RE = /^HEAP(?:64|U64|I64)$/;

// Helper function name -> argument indices (0-based) that must be JS Numbers (not BigInt).
// 'ALL' checks every argument passed to the call.
const NUMERIC_ARG_SINKS = new Map([
  ['UTF8ToString', 'ALL'],
  ['UTF8ArrayToString', [1, 2]],
  ['UTF16ToString', 'ALL'],
  ['UTF32ToString', 'ALL'],
  ['AsciiToString', [0]],
  ['lengthBytesUTF8', [0]],
  ['stringToUTF8', [1, 2]],
  ['stringToUTF8OnStack', [1]],
  ['stringToUTF8Array', [2, 3]],
  ['stringToUTF16', [1, 2]],
  ['stringToUTF32', [1, 2]],
  ['stringToAscii', [1]],
  ['getValue', [0]],
  ['setValue', [0]],
  ['writeArrayToMemory', [1]],
]);

const TYPED_ARRAY_CTORS = new Set([
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray',
  'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array',
  'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array',
  'DataView',
]);

const ARITH_AND_BITWISE_OPS = new Set([
  '+', '-', '*', '/', '%', '**',
  '<<', '>>', '>>>', '&', '|', '^',
  '+=', '-=', '*=', '/=', '%=', '**=',
  '<<=', '>>=', '>>>=', '&=', '|=', '^=',
]);

function countNewlines(text, endIdx) {
  let n = 0;
  for (let i = 0; i < endIdx; i++) {
    if (text.charCodeAt(i) === 10) n++;
  }
  return n;
}

function isIdentStart(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentChar(ch) {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

// Replace C/C++ comments with spaces (preserving newlines) while leaving
// string and character literals intact so line numbers stay exact.
function stripCppComments(src) {
  const out = [];
  const len = src.length;
  let i = 0;
  while (i < len) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      out.push('  ');
      i += 2;
      while (i < len && src[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out.push('  ');
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) {
        out.push(src[i] === '\n' ? '\n' : ' ');
        i++;
      }
      if (i < len) {
        out.push('  ');
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out.push(ch);
      i++;
      while (i < len) {
        const c = src[i];
        out.push(c);
        i++;
        if (c === '\\' && i < len) {
          out.push(src[i]);
          i++;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    out.push(ch);
    i++;
  }
  return out.join('');
}

function findMatchingDelim(src, openIdx, openCh, closeCh) {
  const len = src.length;
  let depth = 0;
  let i = openIdx;
  while (i < len) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < len) {
        const c = src[i];
        i++;
        if (c === '\\' && i < len) {
          i++;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function splitTopLevelArgs(argStr) {
  const args = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let start = 0;
  let i = 0;
  const len = argStr.length;
  while (i < len) {
    const ch = argStr[i];
    const next = argStr[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && argStr[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(argStr[i] === '*' && argStr[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < len) {
        const c = argStr[i];
        i++;
        if (c === '\\' && i < len) {
          i++;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen--;
    else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket--;
    else if (ch === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      args.push(argStr.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  const tail = argStr.slice(start);
  if (tail.trim().length > 0 || args.length > 0) args.push(tail);
  return args;
}

function isDefineLine(src, matchIndex) {
  const lineStart = src.lastIndexOf('\n', matchIndex - 1) + 1;
  const prefix = src.slice(lineStart, matchIndex);
  return /^\s*#\s*define\b/.test(prefix);
}

function extractParamInfo(paramDecl) {
  const trimmed = paramDecl.trim();
  if (!trimmed || trimmed === 'void') return null;
  const isPointerOrI64 = trimmed.includes('*') || trimmed.includes('[') || POINTER_OR_I64_TYPEDEF_RE.test(trimmed);
  const nameMatch = trimmed.replace(/\[[^\]]*\]/g, '').match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/);
  if (!nameMatch) return null;
  return { name: nameMatch[1], decl: trimmed, isPointerOrI64 };
}

function isI64ArgExpr(expr) {
  const t = expr.trim();
  if (!t) return false;
  if (/\b(?:static_cast|reinterpret_cast|const_cast|bit_cast)\s*<\s*(?:unsigned\s+)?(?:int64_t|uint64_t|long\s+long)\s*>/.test(t)) return true;
  if (/^\(\s*(?:unsigned\s+)?(?:int64_t|uint64_t|long\s+long)\s*\)/.test(t)) return true;
  if (/\b(?:INT64_C|UINT64_C)\s*\(/.test(t)) return true;
  return false;
}

function parseEmJsBlocks(source, fileLabel = '<synthetic>') {
  const clean = stripCppComments(source);
  const blocks = [];
  EM_JS_MACRO_RE.lastIndex = 0;
  let m;
  while ((m = EM_JS_MACRO_RE.exec(clean)) !== null) {
    if (isDefineLine(clean, m.index)) continue;
    const openParen = clean.indexOf('(', m.index);
    if (openParen < 0) continue;
    const closeParen = findMatchingDelim(clean, openParen, '(', ')');
    if (closeParen < 0) continue;
    const rawArgs = splitTopLevelArgs(clean.slice(openParen + 1, closeParen));
    if (rawArgs.length < 4) continue;
    const retType = rawArgs[0].trim();
    const fnName = rawArgs[1].trim();
    const paramsRaw = rawArgs[2].trim();
    const bodyArgOffset = closeParen - (clean.length - 1);
    void bodyArgOffset;
    const afterParamStart = clean.slice(openParen + 1, closeParen).indexOf(rawArgs[3], rawArgs[0].length + rawArgs[1].length + rawArgs[2].length + 2);
    const bodyAbsStart = openParen + 1 + Math.max(0, afterParamStart);
    const bodyRaw = rawArgs.slice(3).join(',');
    const braceOpenRel = bodyRaw.indexOf('{');
    const braceCloseRel = braceOpenRel >= 0 ? findMatchingDelim(bodyRaw, braceOpenRel, '{', '}') : -1;
    const jsBody = braceOpenRel >= 0 && braceCloseRel >= 0
      ? source.slice(bodyAbsStart + braceOpenRel + 1, bodyAbsStart + braceCloseRel)
      : bodyRaw;
    const bodyStartLine = 1 + countNewlines(source, bodyAbsStart + Math.max(0, braceOpenRel + 1));

    const innerParams = paramsRaw.startsWith('(') && paramsRaw.endsWith(')')
      ? paramsRaw.slice(1, -1)
      : paramsRaw;
    const params = splitTopLevelArgs(innerParams)
      .map(extractParamInfo)
      .filter(Boolean);

    blocks.push({
      file: fileLabel,
      macro: m[0].replace(/\s*\($/, ''),
      name: fnName,
      retType,
      params,
      pointerParams: params.filter((p) => p.isPointerOrI64).map((p) => p.name),
      body: jsBody,
      startLine: 1 + countNewlines(source, m.index),
      bodyStartLine,
    });
    EM_JS_MACRO_RE.lastIndex = closeParen + 1;
  }
  return blocks;
}

function parseEmAsmBlocks(source, fileLabel = '<synthetic>') {
  const clean = stripCppComments(source);
  const blocks = [];
  EM_ASM_MACRO_RE.lastIndex = 0;
  let m;
  while ((m = EM_ASM_MACRO_RE.exec(clean)) !== null) {
    if (isDefineLine(clean, m.index)) continue;
    const openParen = clean.indexOf('(', m.index);
    if (openParen < 0) continue;
    const closeParen = findMatchingDelim(clean, openParen, '(', ')');
    if (closeParen < 0) continue;
    const inner = clean.slice(openParen + 1, closeParen);
    const rawArgs = splitTopLevelArgs(inner);
    if (rawArgs.length === 0) continue;
    const firstArg = rawArgs[0];
    const braceOpenRel = firstArg.indexOf('{');
    const braceCloseRel = braceOpenRel >= 0 ? findMatchingDelim(firstArg, braceOpenRel, '{', '}') : -1;
    const jsBody = braceOpenRel >= 0 && braceCloseRel >= 0
      ? source.slice(openParen + 1 + braceOpenRel + 1, openParen + 1 + braceCloseRel)
      : firstArg;
    const bodyStartLine = 1 + countNewlines(source, openParen + 1 + Math.max(0, braceOpenRel + 1));
    const cArgs = rawArgs.slice(1).map((a) => a.trim());

    blocks.push({
      file: fileLabel,
      macro: m[0].replace(/\s*\($/, ''),
      body: jsBody,
      cArgs,
      i64ArgIndices: cArgs
        .map((expr, idx) => (isI64ArgExpr(expr) ? `$${idx}` : null))
        .filter(Boolean),
      startLine: 1 + countNewlines(source, m.index),
      bodyStartLine,
    });
    EM_ASM_MACRO_RE.lastIndex = closeParen + 1;
  }
  return blocks;
}

// Lightweight JS tokenizer preserving exact 1-based line numbers.
function tokenizeJs(js, baseLine = 1) {
  const tokens = [];
  const len = js.length;
  let i = 0;
  let line = baseLine;
  while (i < len) {
    const ch = js[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++;
      continue;
    }
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (ch === '#' && (i === 0 || js[i - 1] === '\n')) {
      while (i < len && js[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && js[i + 1] === '/') {
      i += 2;
      while (i < len && js[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && js[i + 1] === '*') {
      i += 2;
      while (i < len && !(js[i] === '*' && js[i + 1] === '/')) {
        if (js[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const start = i;
      const startLine = line;
      const quote = ch;
      i++;
      while (i < len) {
        const c = js[i];
        if (c === '\n') line++;
        i++;
        if (c === '\\' && i < len) {
          if (js[i] === '\n') line++;
          i++;
          continue;
        }
        if (c === quote) break;
      }
      tokens.push({ type: 'string', value: js.slice(start, i), line: startLine });
      continue;
    }
    // Simple regex literal heuristic so `/^[0-9A-F]{8}$/.test(id)` does not look like division.
    if (ch === '/') {
      const prev = tokens[tokens.length - 1];
      const canStartRegex = !prev
        || (prev.type === 'punct' && '([,{;:?!=&|+-*%^~<>'.includes(prev.value[prev.value.length - 1]))
        || (prev.type === 'ident' && (prev.value === 'return' || prev.value === 'typeof' || prev.value === 'case' || prev.value === 'throw' || prev.value === 'in' || prev.value === 'of'));
      if (canStartRegex) {
        const start = i;
        const startLine = line;
        i++;
        let inClass = false;
        while (i < len && js[i] !== '\n') {
          const c = js[i];
          if (c === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) {
            i++;
            while (i < len && /[a-z]/i.test(js[i])) i++;
            break;
          }
          i++;
        }
        tokens.push({ type: 'regex', value: js.slice(start, i), line: startLine });
        continue;
      }
    }
    if (ch >= '0' && ch <= '9') {
      const start = i;
      while (i < len && /[0-9a-fA-FxXoObB._]/.test(js[i])) i++;
      let isBigInt = false;
      if (i < len && js[i] === 'n') {
        isBigInt = true;
        i++;
      }
      tokens.push({ type: isBigInt ? 'bigint' : 'number', value: js.slice(start, i), line });
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentChar(js[i])) i++;
      tokens.push({ type: 'ident', value: js.slice(start, i), line });
      continue;
    }
    const three = js.slice(i, i + 3);
    const two = js.slice(i, i + 2);
    if (three === '===' || three === '!==' || three === '>>>' || three === '<<=' || three === '>>=' || three === '**=') {
      if (three === '>>>' && js[i + 3] === '=') {
        tokens.push({ type: 'op', value: '>>>=', line });
        i += 4;
      } else {
        tokens.push({ type: 'op', value: three, line });
        i += 3;
      }
      continue;
    }
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||' || two === '??'
      || two === '<<' || two === '>>' || two === '**' || two === '++' || two === '--'
      || two === '+=' || two === '-=' || two === '*=' || two === '/=' || two === '%='
      || two === '&=' || two === '|=' || two === '^=' || two === '=>') {
      tokens.push({ type: 'op', value: two, line });
      i += 2;
      continue;
    }
    if ('+-*/%&|^~<>!='.includes(ch)) {
      tokens.push({ type: 'op', value: ch, line });
      i++;
      continue;
    }
    tokens.push({ type: 'punct', value: ch, line });
    i++;
  }
  return tokens;
}

function findTokenMatch(tokens, openIdx, openVal, closeVal) {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === openVal) depth++;
    else if (t.type === 'punct' && t.value === closeVal) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTokenArgs(tokens, start, end) {
  const args = [];
  let dp = 0, db = 0, dk = 0;
  let s = start;
  for (let i = start; i < end; i++) {
    const t = tokens[i];
    if (t.type === 'punct') {
      if (t.value === '(') dp++;
      else if (t.value === ')') dp--;
      else if (t.value === '{') db++;
      else if (t.value === '}') db--;
      else if (t.value === '[') dk++;
      else if (t.value === ']') dk--;
      else if (t.value === ',' && dp === 0 && db === 0 && dk === 0) {
        args.push(tokens.slice(s, i));
        s = i + 1;
      }
    }
  }
  if (s < end || args.length > 0) args.push(tokens.slice(s, end));
  return args;
}

function tokensToText(slice) {
  return slice.map((t) => t.value).join(' ');
}

// Inspect a JS token range for BigInt-unsafe operations and return violation records.
function findBigIntViolationsInJsBody(jsBody, options = {}) {
  const {
    initialTainted = [],
    file = '<synthetic>',
    macro = 'EM_JS',
    name = '',
    baseLine = 1,
    strictEmAsmPointers = false,
    isEmAsm = false,
  } = options;

  const tokens = tokenizeJs(jsBody, baseLine);
  const tainted = new Set(initialTainted);
  const violations = [];
  const seen = new Set();

  function addViolation(line, reason, expr) {
    const key = `${line}:${reason}:${expr}`;
    if (seen.has(key)) return;
    seen.add(key);
    const label = name ? `${macro}(${name})` : macro;
    violations.push({
      file,
      line,
      macro: label,
      reason,
      expr,
      message: `E5-143 BigInt hazard at ${file}:${line} in ${label}: ${reason} (\`${expr}\`). Coerce pointer/i64 args with Number(...) before UTF8ToString/stringToUTF8/HEAP*/arithmetic/Math.* under -m64 (-sMEMORY64=1).`,
    });
  }

  // Returns true if evaluating `slice` yields a potentially BigInt value.
  // `context` is used to check inner arithmetic/sinks safely.
  function exprIsTainted(slice, allowSafeCheck = true) {
    if (!slice || slice.length === 0) return false;

    // Strip redundant outer parentheses if they wrap the whole slice.
    let s = slice;
    while (
      s.length >= 2
      && s[0].type === 'punct' && s[0].value === '('
      && findTokenMatch(s, 0, '(', ')') === s.length - 1
    ) {
      s = s.slice(1, -1);
    }
    if (s.length === 0) return false;

    // Explicit Number(...) coercion produces a JS Number (not BigInt),
    // but we still validate the inner expression for mixed BigInt arithmetic.
    if (
      s[0].type === 'ident' && s[0].value === 'Number'
      && s[1]?.type === 'punct' && s[1].value === '('
      && findTokenMatch(s, 1, '(', ')') === s.length - 1
    ) {
      checkExpr(s.slice(2, -1), { insideNumber: true });
      return false;
    }

    // Explicit BigInt(...) call or literal produces a BigInt.
    if (
      s[0].type === 'ident' && s[0].value === 'BigInt'
      && s[1]?.type === 'punct' && s[1].value === '('
      && findTokenMatch(s, 1, '(', ')') === s.length - 1
    ) {
      return true;
    }
    if (s.length === 1 && s[0].type === 'bigint') return true;

    // HEAP64[...] / HEAPU64[...] reads produce BigInt values.
    if (
      s[0].type === 'ident' && BIGINT_HEAP_VIEW_RE.test(s[0].value)
      && s[1]?.type === 'punct' && s[1].value === '['
      && findTokenMatch(s, 1, '[', ']') === s.length - 1
    ) {
      return true;
    }

    // Single identifier check.
    if (s.length === 1 && s[0].type === 'ident') {
      if (tainted.has(s[0].value)) return true;
      if (strictEmAsmPointers && /^\$\d+$/.test(s[0].value)) return true;
      return false;
    }

    // Ternary expression: cond ? a : b
    let dp = 0, db = 0, dk = 0;
    let qIdx = -1;
    let cIdx = -1;
    for (let i = 0; i < s.length; i++) {
      const t = s[i];
      if (t.type === 'punct') {
        if (t.value === '(') dp++;
        else if (t.value === ')') dp--;
        else if (t.value === '{') db++;
        else if (t.value === '}') db--;
        else if (t.value === '[') dk++;
        else if (t.value === ']') dk--;
        else if (dp === 0 && db === 0 && dk === 0) {
          if (t.value === '?' && qIdx < 0) qIdx = i;
          else if (t.value === ':' && qIdx >= 0) {
            cIdx = i;
            break;
          }
        }
      }
    }
    if (qIdx >= 0 && cIdx > qIdx) {
      const cond = s.slice(0, qIdx);
      const whenTrue = s.slice(qIdx + 1, cIdx);
      const whenFalse = s.slice(cIdx + 1);
      // Handle `typeof x === 'bigint' ? Number(x) : x` cleanly.
      const condText = tokensToText(cond);
      if (/typeof\s+([A-Za-z0-9_$]+)\s*===\s*['"]bigint['"]/.test(condText)) {
        const guardedName = condText.match(/typeof\s+([A-Za-z0-9_$]+)/)[1];
        const trueRes = exprIsTainted(whenTrue, allowSafeCheck);
        const falseIsJustVar = whenFalse.length === 1 && whenFalse[0].type === 'ident' && whenFalse[0].value === guardedName;
        return trueRes || (!falseIsJustVar && exprIsTainted(whenFalse, allowSafeCheck));
      }
      return exprIsTainted(whenTrue, allowSafeCheck) || exprIsTainted(whenFalse, allowSafeCheck);
    }

    // Logical fallback `a || b`, `a ?? b`.
    dp = db = dk = 0;
    for (let i = 0; i < s.length; i++) {
      const t = s[i];
      if (t.type === 'punct') {
        if (t.value === '(') dp++;
        else if (t.value === ')') dp--;
        else if (t.value === '{') db++;
        else if (t.value === '}') db--;
        else if (t.value === '[') dk++;
        else if (t.value === ']') dk--;
      } else if (dp === 0 && db === 0 && dk === 0 && t.type === 'op' && (t.value === '||' || t.value === '??')) {
        return exprIsTainted(s.slice(0, i), allowSafeCheck) || exprIsTainted(s.slice(i + 1), allowSafeCheck);
      }
    }

    // Walk top-level operators: any arithmetic/bitwise op touching a tainted operand stays tainted.
    dp = db = dk = 0;
    for (let i = 0; i < s.length; i++) {
      const t = s[i];
      if (t.type === 'punct') {
        if (t.value === '(') dp++;
        else if (t.value === ')') dp--;
        else if (t.value === '{') db++;
        else if (t.value === '}') db--;
        else if (t.value === '[') dk++;
        else if (t.value === ']') dk--;
      } else if (dp === 0 && db === 0 && dk === 0 && t.type === 'op' && ARITH_AND_BITWISE_OPS.has(t.value)) {
        const left = s.slice(0, i);
        const right = s.slice(i + 1);
        if (left.length === 0) {
          // Unary op (e.g. +css or -css)
          return exprIsTainted(right, allowSafeCheck);
        }
        return exprIsTainted(left, allowSafeCheck) || exprIsTainted(right, allowSafeCheck);
      }
    }

    // Non-arithmetic expressions (comparisons, typeof, boolean checks, calls returning numbers) are not tainted here.
    if (allowSafeCheck) return false;
    return false;
  }

  function checkExpr(slice, ctx = {}) {
    if (!slice || slice.length === 0) return;

    // 1. Check direct calls to sensitive helpers, Math.*, Number(...), and TypedArray ctors.
    for (let i = 0; i < slice.length; i++) {
      const tok = slice[i];
      if (tok.type !== 'ident') continue;

      // Number(inner): validate inner for mixed BigInt arithmetic, then skip re-walking inner.
      if (tok.value === 'Number' && slice[i + 1]?.type === 'punct' && slice[i + 1].value === '(') {
        const close = findTokenMatch(slice, i + 1, '(', ')');
        if (close > i + 1) {
          checkExpr(slice.slice(i + 2, close), { insideNumber: true });
          i = close;
          continue;
        }
      }

      // BigInt(inner): skip flagging BigInt(d) itself (valid JS Number -> wasm64 export conversion),
      // while still checking nested calls inside.
      if (tok.value === 'BigInt' && slice[i + 1]?.type === 'punct' && slice[i + 1].value === '(') {
        const close = findTokenMatch(slice, i + 1, '(', ')');
        if (close > i + 1) {
          i = close;
          continue;
        }
      }

      // Math.<fn>(...)
      if (tok.value === 'Math' && slice[i + 1]?.type === 'punct' && slice[i + 1].value === '.'
        && slice[i + 2]?.type === 'ident' && slice[i + 3]?.type === 'punct' && slice[i + 3].value === '(') {
        const close = findTokenMatch(slice, i + 3, '(', ')');
        if (close > i + 3) {
          const args = splitTokenArgs(slice, i + 4, close);
          for (const arg of args) {
            if (exprIsTainted(arg)) {
              addViolation(tok.line, `uncoerced BigInt/pointer passed to Math.${slice[i + 2].value}()`, tokensToText(arg));
            }
            checkExpr(arg);
          }
          i = close;
          continue;
        }
      }

      // TypedArray / DataView constructor byteOffset/length args (1, 2).
      if (TYPED_ARRAY_CTORS.has(tok.value) && slice[i - 1]?.type === 'ident' && slice[i - 1].value === 'new'
        && slice[i + 1]?.type === 'punct' && slice[i + 1].value === '(') {
        const close = findTokenMatch(slice, i + 1, '(', ')');
        if (close > i + 1) {
          const args = splitTokenArgs(slice, i + 2, close);
          for (let ai = 1; ai < args.length; ai++) {
            if (exprIsTainted(args[ai])) {
              addViolation(tok.line, `uncoerced BigInt/pointer passed to new ${tok.value}()`, tokensToText(args[ai]));
            }
            checkExpr(args[ai]);
          }
          if (args[0]) checkExpr(args[0]);
          i = close;
          continue;
        }
      }

      // Emscripten string/memory helpers.
      if (NUMERIC_ARG_SINKS.has(tok.value) && slice[i + 1]?.type === 'punct' && slice[i + 1].value === '(') {
        const isMemberCall = slice[i - 1]?.type === 'punct' && slice[i - 1].value === '.';
        if (!isMemberCall) {
          const close = findTokenMatch(slice, i + 1, '(', ')');
          if (close > i + 1) {
            const spec = NUMERIC_ARG_SINKS.get(tok.value);
            const args = splitTokenArgs(slice, i + 2, close);
            for (let ai = 0; ai < args.length; ai++) {
              const checkThis = spec === 'ALL' || spec.includes(ai);
              if (checkThis && exprIsTainted(args[ai])) {
                addViolation(tok.line, `uncoerced BigInt/pointer passed to ${tok.value}()`, tokensToText(args[ai]));
              }
              checkExpr(args[ai]);
            }
            i = close;
            continue;
          }
        }
      }

      // HEAP*[index]
      if (HEAP_VIEW_RE.test(tok.value) && slice[i + 1]?.type === 'punct' && slice[i + 1].value === '[') {
        const close = findTokenMatch(slice, i + 1, '[', ']');
        if (close > i + 1) {
          const idxSlice = slice.slice(i + 2, close);
          const hasEmAsmPlaceholder = isEmAsm && idxSlice.some((t) => t.type === 'ident' && /^\$\d+$/.test(t.value));
          if (exprIsTainted(idxSlice) || hasEmAsmPlaceholder) {
            addViolation(tok.line, `uncoerced BigInt/pointer used to index ${tok.value}[...]`, tokensToText(idxSlice));
          }
          checkExpr(idxSlice);
          i = close;
          continue;
        }
      }
    }

    // 2. Check top-level arithmetic/bitwise/unary+ operations touching tainted values.
    let dp = 0, db = 0, dk = 0;
    for (let i = 0; i < slice.length; i++) {
      const t = slice[i];
      if (t.type === 'punct') {
        if (t.value === '(') dp++;
        else if (t.value === ')') dp--;
        else if (t.value === '{') db++;
        else if (t.value === '}') db--;
        else if (t.value === '[') dk++;
        else if (t.value === ']') dk--;
        continue;
      }
      if (dp !== 0 || db !== 0 || dk !== 0) continue;
      if (t.type !== 'op' || !ARITH_AND_BITWISE_OPS.has(t.value)) continue;

      const prev = slice[i - 1];
      const isUnary = !prev || prev.type === 'op' || (prev.type === 'punct' && '([,{;:?'.includes(prev.value));
      if (isUnary) {
        if (t.value === '+') {
          // Unary +x throws TypeError on BigInt even inside Number(+x).
          const operandEnd = findOperandEnd(slice, i + 1);
          const operand = slice.slice(i + 1, operandEnd);
          if (exprIsTainted(operand)) {
            addViolation(t.line, 'unary + on uncoerced BigInt/pointer', `+${tokensToText(operand)}`);
          }
        }
        continue;
      }

      const leftStart = findOperandStart(slice, i - 1);
      const rightEnd = findOperandEnd(slice, i + 1);
      const left = slice.slice(leftStart, i);
      const right = slice.slice(i + 1, rightEnd);
      const leftTainted = exprIsTainted(left);
      const rightTainted = exprIsTainted(right);
      if (leftTainted || rightTainted) {
        // String literal concatenation with `'' + x` doesn't throw in JS; ignore only if clearly string concat.
        const isStringConcat = t.value === '+' && ((left.length === 1 && left[0].type === 'string') || (right.length === 1 && right[0].type === 'string'));
        if (!isStringConcat) {
          const reason = ctx.insideNumber
            ? `uncoerced BigInt/pointer arithmetic inside Number(...) using '${t.value}'`
            : `uncoerced BigInt/pointer arithmetic using '${t.value}'`;
          addViolation(t.line, reason, `${tokensToText(left)} ${t.value} ${tokensToText(right)}`);
        }
      }
    }
  }

  function findOperandStart(slice, idx) {
    let i = idx;
    let dp = 0, dk = 0;
    while (i >= 0) {
      const t = slice[i];
      if (t.type === 'punct') {
        if (t.value === ')') dp++;
        else if (t.value === '(') {
          if (dp === 0) break;
          dp--;
        } else if (t.value === ']') dk++;
        else if (t.value === '[') {
          if (dk === 0) break;
          dk--;
        } else if (dp === 0 && dk === 0 && ',;:{?'.includes(t.value)) {
          break;
        }
      } else if (dp === 0 && dk === 0 && t.type === 'op' && !ARITH_AND_BITWISE_OPS.has(t.value)) {
        break;
      } else if (dp === 0 && dk === 0 && t.type === 'op' && t.value !== '.') {
        break;
      }
      i--;
    }
    return i + 1;
  }

  function findOperandEnd(slice, idx) {
    let i = idx;
    let dp = 0, dk = 0;
    while (i < slice.length) {
      const t = slice[i];
      if (t.type === 'punct') {
        if (t.value === '(') dp++;
        else if (t.value === ')') {
          if (dp === 0) break;
          dp--;
        } else if (t.value === '[') dk++;
        else if (t.value === ']') {
          if (dk === 0) break;
          dk--;
        } else if (dp === 0 && dk === 0 && ',;:?}'.includes(t.value)) {
          break;
        }
      } else if (dp === 0 && dk === 0 && t.type === 'op') {
        break;
      }
      i++;
    }
    return i;
  }

  // Track variable declarations and assignments while walking statements.
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];

    // `var|let|const name = expr [, name2 = expr2 ...];`
    if (t.type === 'ident' && (t.value === 'var' || t.value === 'let' || t.value === 'const')) {
      i++;
      while (i < tokens.length) {
        if (tokens[i].type !== 'ident') break;
        const varName = tokens[i].value;
        i++;
        if (tokens[i]?.type === 'op' && tokens[i].value === '=') {
          i++;
          const exprStart = i;
          let dp = 0, db = 0, dk = 0;
          while (i < tokens.length) {
            const ct = tokens[i];
            if (ct.type === 'punct') {
              if (ct.value === '(') dp++;
              else if (ct.value === ')') dp--;
              else if (ct.value === '{') db++;
              else if (ct.value === '}') {
                if (db === 0) break;
                db--;
              } else if (ct.value === '[') dk++;
              else if (ct.value === ']') dk--;
              else if (dp === 0 && db === 0 && dk === 0 && (ct.value === ',' || ct.value === ';')) break;
            }
            i++;
          }
          const rhs = tokens.slice(exprStart, i);
          checkExpr(rhs);
          if (exprIsTainted(rhs)) tainted.add(varName);
          else tainted.delete(varName);
        }
        if (tokens[i]?.type === 'punct' && tokens[i].value === ',') {
          i++;
          continue;
        }
        break;
      }
      continue;
    }

    // Simple assignment `name = expr` or compound assignment `name += expr`
    if (t.type === 'ident' && tokens[i + 1]?.type === 'op' && (tokens[i + 1].value === '=' || ARITH_AND_BITWISE_OPS.has(tokens[i + 1].value))) {
      const varName = t.value;
      const op = tokens[i + 1].value;
      const isMemberAssign = tokens[i - 1]?.type === 'punct' && tokens[i - 1].value === '.';
      if (!isMemberAssign && op.endsWith('=')) {
        const exprStart = i + 2;
        let j = exprStart;
        let dp = 0, db = 0, dk = 0;
        while (j < tokens.length) {
          const ct = tokens[j];
          if (ct.type === 'punct') {
            if (ct.value === '(') dp++;
            else if (ct.value === ')') {
              if (dp === 0) break;
              dp--;
            } else if (ct.value === '{') db++;
            else if (ct.value === '}') {
              if (db === 0) break;
              db--;
            } else if (ct.value === '[') dk++;
            else if (ct.value === ']') dk--;
            else if (dp === 0 && db === 0 && dk === 0 && (ct.value === ';' || ct.value === ',')) break;
          }
          j++;
        }
        const rhs = tokens.slice(exprStart, j);
        checkExpr(rhs);
        if (op !== '=' && (tainted.has(varName) || exprIsTainted(rhs))) {
          addViolation(t.line, `uncoerced BigInt/pointer compound assignment '${op}'`, `${varName} ${op} ${tokensToText(rhs)}`);
        }
        if (op === '=') {
          if (exprIsTainted(rhs)) tainted.add(varName);
          else tainted.delete(varName);
        }
        i = j;
        continue;
      }
    }

    // Standalone statement slice (until ';' or '}' at top level).
    if (t.type === 'punct' && (t.value === ';' || t.value === '{' || t.value === '}')) {
      i++;
      continue;
    }
    const stmtStart = i;
    let dp = 0, dk = 0;
    while (i < tokens.length) {
      const ct = tokens[i];
      if (ct.type === 'punct') {
        if (ct.value === '(') dp++;
        else if (ct.value === ')') dp--;
        else if (ct.value === '[') dk++;
        else if (ct.value === ']') dk--;
        else if (dp === 0 && dk === 0 && (ct.value === ';' || ct.value === '{' || ct.value === '}')) break;
      }
      i++;
    }
    const stmtSlice = tokens.slice(stmtStart, i);
    // Skip `for (var i = ...)` header re-check only after stripping `for (`? Handle inline safely:
    if (stmtSlice[0]?.type === 'ident' && (stmtSlice[0].value === 'for' || stmtSlice[0].value === 'if' || stmtSlice[0].value === 'while')
      && stmtSlice[1]?.type === 'punct' && stmtSlice[1].value === '(') {
      const close = findTokenMatch(stmtSlice, 1, '(', ')');
      if (close > 1) {
        checkExpr(stmtSlice.slice(2, close));
        checkExpr(stmtSlice.slice(close + 1));
        continue;
      }
    }
    checkExpr(stmtSlice);
  }

  return violations;
}

function scanSourceForBigIntContract(source, fileLabel = '<synthetic>', options = {}) {
  const { strictEmAsmPointers = false } = options;
  const emJsBlocks = parseEmJsBlocks(source, fileLabel);
  const emAsmBlocks = parseEmAsmBlocks(source, fileLabel);
  const violations = [];

  for (const blk of emJsBlocks) {
    violations.push(...findBigIntViolationsInJsBody(blk.body, {
      initialTainted: blk.pointerParams,
      file: fileLabel,
      macro: blk.macro,
      name: blk.name,
      baseLine: blk.bodyStartLine,
      isEmAsm: false,
    }));
  }

  for (const blk of emAsmBlocks) {
    violations.push(...findBigIntViolationsInJsBody(blk.body, {
      initialTainted: blk.i64ArgIndices,
      file: fileLabel,
      macro: blk.macro,
      name: '',
      baseLine: blk.bodyStartLine,
      strictEmAsmPointers,
      isEmAsm: true,
    }));
  }

  return { emJsBlocks, emAsmBlocks, violations };
}

function walkSourceFiles(dirAbs, out = []) {
  if (!fs.existsSync(dirAbs)) return out;
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (entry.isFile() && SOURCE_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function buildMockUtf8ToString(heapU8) {
  // Mirrors Emscripten's -sMEMORY64=1 UTF8ToString -> findStringEnd behavior:
  // passing a raw BigInt throws `TypeError: Cannot mix BigInt and other types`.
  return function UTF8ToString(ptr) {
    let idx = ptr;
    let end = idx;
    while (heapU8[end]) end = end + 1;
    return Buffer.from(heapU8.subarray(idx, end)).toString('utf8');
  };
}

function runSwgGdiTextInVm(jsBody, args) {
  const heapBuffer = new ArrayBuffer(1024);
  const HEAPU8 = new Uint8Array(heapBuffer);
  const HEAP32 = new Int32Array(heapBuffer);

  const fontBytes = Buffer.from('13px Tahoma, Arial, sans-serif\0', 'utf8');
  const textBytes = Buffer.from('Hello SWG wasm64\0', 'utf8');
  HEAPU8.set(fontBytes, 16);
  HEAPU8.set(textBytes, 64);

  const calls = { font: null, measured: null, filled: null };
  const alphaPixels = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 4 * 4; i++) alphaPixels[4 * i + 3] = 255 - i;

  class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return {
        set font(v) { calls.font = v; },
        get font() { return calls.font; },
        measureText(s) {
          calls.measured = s;
          return {
            width: s.length * 7,
            fontBoundingBoxAscent: 11,
            fontBoundingBoxDescent: 3,
          };
        },
        clearRect() {},
        set fillStyle(_v) {},
        set textBaseline(_v) {},
        fillText(s, x, y) { calls.filled = { s, x, y }; },
        getImageData() { return { data: alphaPixels }; },
      };
    }
  }

  const wrapped = `(function(css, text, mode, out, w, h, metrics) {\n${jsBody}\n})`;
  const fn = vm.runInNewContext(wrapped, {
    OffscreenCanvas: MockOffscreenCanvas,
    globalThis: {},
    UTF8ToString: buildMockUtf8ToString(HEAPU8),
    HEAPU8,
    HEAP32,
    Math,
  });
  const ret = fn(...args);
  return { ret, calls, HEAPU8, HEAP32 };
}

// ---------------------------------------------------------------------------
// 1. Live Win32Gdi.cpp swg_gdi_text contract (static + VM execution)
// ---------------------------------------------------------------------------

test('E5-143: Win32Gdi.cpp swg_gdi_text coerces css, text, out, and metrics via Number()', () => {
  const fullPath = path.join(REPO_ROOT, WIN32GDI_REL);
  assert.ok(fs.existsSync(fullPath), `E5-143: missing ${WIN32GDI_REL}`);
  const src = fs.readFileSync(fullPath, 'utf8');
  const blocks = parseEmJsBlocks(src, WIN32GDI_REL);
  const gdiText = blocks.find((b) => b.name === 'swg_gdi_text');
  assert.ok(gdiText, `E5-143: EM_JS swg_gdi_text not found in ${WIN32GDI_REL}`);

  for (const requiredPtr of ['css', 'text', 'out', 'metrics']) {
    assert.ok(
      gdiText.pointerParams.includes(requiredPtr),
      `E5-143: expected swg_gdi_text pointer parameter '${requiredPtr}' in ${WIN32GDI_REL}:${gdiText.startLine}`,
    );
  }

  assert.match(
    gdiText.body,
    /UTF8ToString\s*\(\s*Number\s*\(\s*css\s*\)\s*\)/,
    `E5-143: swg_gdi_text in ${WIN32GDI_REL} must pass Number(css) to UTF8ToString(...) — stale-freeze sync rollback detected`,
  );
  assert.match(
    gdiText.body,
    /UTF8ToString\s*\(\s*Number\s*\(\s*text\s*\)\s*\)/,
    `E5-143: swg_gdi_text in ${WIN32GDI_REL} must pass Number(text) to UTF8ToString(...) — stale-freeze sync rollback detected`,
  );
  assert.match(
    gdiText.body,
    /Number\s*\(\s*metrics\s*\)/,
    `E5-143: swg_gdi_text in ${WIN32GDI_REL} must coerce metrics via Number(metrics) before arithmetic/HEAP32 indexing`,
  );
  assert.match(
    gdiText.body,
    /Number\s*\(\s*out\s*\)/,
    `E5-143: swg_gdi_text in ${WIN32GDI_REL} must coerce out via Number(out) before HEAPU8 indexing`,
  );

  const violations = findBigIntViolationsInJsBody(gdiText.body, {
    initialTainted: gdiText.pointerParams,
    file: WIN32GDI_REL,
    macro: gdiText.macro,
    name: gdiText.name,
    baseLine: gdiText.bodyStartLine,
  });
  assert.deepEqual(
    violations,
    [],
    violations.map((v) => v.message).join('\n'),
  );
});

test('E5-143: swg_gdi_text executes cleanly in VM with wasm64 BigInt pointers and throws when Number() is reverted', () => {
  const fullPath = path.join(REPO_ROOT, WIN32GDI_REL);
  const src = fs.readFileSync(fullPath, 'utf8');
  const gdiText = parseEmJsBlocks(src, WIN32GDI_REL).find((b) => b.name === 'swg_gdi_text');
  assert.ok(gdiText, `E5-143: swg_gdi_text not found in ${WIN32GDI_REL}`);

  const ok = runSwgGdiTextInVm(gdiText.body, [16n, 64n, 1, 256n, 4, 4, 128n]);
  assert.equal(ok.ret, 1, 'E5-143: swg_gdi_text must return 1 when given BigInt pointers');
  assert.equal(ok.calls.font, '13px Tahoma, Arial, sans-serif');
  assert.equal(ok.calls.measured, 'Hello SWG wasm64');
  assert.equal(ok.calls.filled.s, 'Hello SWG wasm64');
  assert.equal(ok.HEAP32[128 / 4 + 0], 112);
  assert.equal(ok.HEAP32[128 / 4 + 1], 14);
  assert.equal(ok.HEAP32[128 / 4 + 2], 11);
  assert.equal(ok.HEAPU8[256], 255);
  assert.equal(ok.HEAPU8[256 + 15], 240);

  // Confirm the VM harness reproduces the exact E5-143 rollback crash when Number() is stripped.
  const revertedBody = gdiText.body
    .replace(/UTF8ToString\s*\(\s*Number\s*\(\s*css\s*\)\s*\)/, 'UTF8ToString(css)')
    .replace(/UTF8ToString\s*\(\s*Number\s*\(\s*text\s*\)\s*\)/, 'UTF8ToString(text)');
  assert.notEqual(revertedBody, gdiText.body);
  assert.throws(
    () => runSwgGdiTextInVm(revertedBody, [16n, 64n, 1, 256n, 4, 4, 128n]),
    (err) => err instanceof TypeError && /BigInt/.test(err.message),
    'E5-143: reverted body without Number(css)/Number(text) must throw TypeError on BigInt pointers',
  );
});

// ---------------------------------------------------------------------------
// 2. Full tree sweep across native/platform/ and native/replacement/
// ---------------------------------------------------------------------------

test('E5-143: all EM_JS and EM_ASM* blocks under native/platform/ and native/replacement/ are BigInt-safe', () => {
  const files = [];
  for (const relDir of SCAN_DIRS) {
    walkSourceFiles(path.join(REPO_ROOT, relDir), files);
  }
  files.sort();
  assert.ok(files.length > 0, `E5-143: no C/C++ source files found under ${SCAN_DIRS.join(', ')}`);

  let emJsCount = 0;
  let emAsmCount = 0;
  const emJsNames = new Set();
  const violations = [];

  for (const absPath of files) {
    const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
    const src = fs.readFileSync(absPath, 'utf8');
    if (!/\bEM_(?:ASYNC_)?JS|\bEM_ASM/.test(src)) continue;
    const res = scanSourceForBigIntContract(src, relPath);
    emJsCount += res.emJsBlocks.length;
    emAsmCount += res.emAsmBlocks.length;
    for (const blk of res.emJsBlocks) emJsNames.add(blk.name);
    violations.push(...res.violations);
  }

  assert.ok(emJsCount >= 2, `E5-143: expected >= 2 EM_JS blocks scanned, got ${emJsCount}`);
  assert.ok(emJsNames.has('swg_gdi_text'), 'E5-143: sweep must include swg_gdi_text');
  assert.ok(emJsNames.has('swg_win32_device_memory_gib'), 'E5-143: sweep must include swg_win32_device_memory_gib');
  assert.ok(emAsmCount >= 20, `E5-143: expected >= 20 EM_ASM* blocks scanned, got ${emAsmCount}`);

  assert.deepEqual(
    violations,
    [],
    violations.map((v) => v.message).join('\n'),
  );
});

// ---------------------------------------------------------------------------
// 3. Synthetic negative & positive unit tests for the guard itself
// ---------------------------------------------------------------------------

test('E5-143 negative: catches uncoerced css/text UTF8ToString rollback in EM_JS', () => {
  const broken = `
    EM_JS(int, swg_gdi_text, (const char *css, const char *text, unsigned char *out, int *metrics), {
      var font = UTF8ToString(css), s = UTF8ToString(text);
      var mi = Number(metrics) / 4, o = Number(out);
      HEAP32[mi] = font.length + s.length;
      HEAPU8[o] = 1;
      return 1;
    });
  `;
  const { violations } = scanSourceForBigIntContract(broken, 'synthetic/Win32Gdi.cpp');
  assert.ok(violations.length >= 2, `expected >= 2 violations, got ${violations.length}`);
  assert.ok(violations.some((v) => v.message.includes('E5-143') && v.message.includes('css')));
  assert.ok(violations.some((v) => v.message.includes('E5-143') && v.message.includes('text')));
});

test('E5-143 negative: catches uncoerced HEAP indexing and pointer division in EM_JS', () => {
  const broken = `
    EM_JS(void, bad_heap, (unsigned char *out, int *metrics, size_t n), {
      var mi = metrics / 4;
      HEAP32[mi + 0] = 42;
      for (var i = 0; i < n; ++i) HEAPU8[out + i] = i;
    });
  `;
  const { violations } = scanSourceForBigIntContract(broken, 'synthetic/bad_heap.cpp');
  assert.ok(violations.some((v) => v.expr.includes('metrics / 4')));
  assert.ok(violations.some((v) => v.expr.includes('mi + 0')));
  assert.ok(violations.some((v) => v.expr.includes('out + i')));
});

test('E5-143 negative: catches taint propagated through local variable alias in EM_JS', () => {
  const broken = `
    EM_JS(void, bad_alias, (const char *css), {
      var p = css;
      var font = UTF8ToString(p);
      return font.length;
    });
  `;
  const { violations } = scanSourceForBigIntContract(broken, 'synthetic/bad_alias.cpp');
  assert.ok(violations.length >= 1);
  assert.ok(violations.some((v) => v.reason.includes('UTF8ToString') && v.expr === 'p'));
});

test('E5-143 negative: catches arithmetic inside Number(...) and unary + on EM_JS pointer', () => {
  const broken = `
    EM_JS(int, bad_number_inner, (const char *css, unsigned char *out), {
      var p = Number(css + 4);
      var q = +out;
      return p + q;
    });
  `;
  const { violations } = scanSourceForBigIntContract(broken, 'synthetic/bad_number_inner.cpp');
  assert.ok(violations.some((v) => v.reason.includes('inside Number(...)') && v.expr.includes('css + 4')));
  assert.ok(violations.some((v) => v.reason.includes('unary +') && v.expr.includes('+out')));
});

test('E5-143 negative: catches uncoerced stringToUTF8, getValue, setValue, and Math.* in EM_JS', () => {
  const broken = `
    EM_JS(void, bad_helpers, (char *dst, int *ptr, uintptr_t addr), {
      stringToUTF8('hi', dst, 8);
      setValue(ptr, 1, 'i32');
      var x = getValue(ptr, 'i32');
      var y = Math.floor(addr);
      return x + y;
    });
  `;
  const { violations } = scanSourceForBigIntContract(broken, 'synthetic/bad_helpers.cpp');
  assert.ok(violations.some((v) => v.reason.includes('stringToUTF8')));
  assert.ok(violations.some((v) => v.reason.includes('setValue')));
  assert.ok(violations.some((v) => v.reason.includes('getValue')));
  assert.ok(violations.some((v) => v.reason.includes('Math.floor')));
});

test('E5-143 negative: catches uncoerced pointer/i64/BigInt usage inside EM_ASM*', () => {
  const asmI64 = `
    void f(void *ptr) {
      MAIN_THREAD_EM_ASM({
        var s = UTF8ToString($0);
        var b = HEAPU64[0];
        var v = HEAPU8[b + 1];
        console.log(s, v);
      }, static_cast<uint64_t>(ptr));
    }
  `;
  const defaultRes = scanSourceForBigIntContract(asmI64, 'synthetic/asm_i64.cpp');
  assert.ok(defaultRes.violations.some((v) => v.reason.includes('UTF8ToString') && v.expr === '$0'));
  assert.ok(defaultRes.violations.some((v) => v.reason.includes('HEAPU8') && v.expr.includes('b + 1')));

  const asmHeapPtr = `
    void g(unsigned char *out) {
      EM_ASM({ HEAPU8[$0 + 4] = 9; }, out);
    }
  `;
  const heapRes = scanSourceForBigIntContract(asmHeapPtr, 'synthetic/asm_heap.cpp');
  assert.ok(heapRes.violations.some((v) => v.reason.includes('HEAPU8') && v.expr.includes('$0 + 4')));

  const asmStrictPtr = `
    void h(const char *css) {
      MAIN_THREAD_EM_ASM({ document.title = UTF8ToString($0); }, css);
    }
  `;
  const strictRes = scanSourceForBigIntContract(asmStrictPtr, 'synthetic/asm_strict.cpp', {
    strictEmAsmPointers: true,
  });
  assert.ok(strictRes.violations.some((v) => v.reason.includes('UTF8ToString') && v.expr === '$0'));
});

test('E5-143 positive: allows Number()-coerced pointers, comments, and wasm64 export BigInt() wrapping', () => {
  const clean = `
    // EM_JS(int, commented_out, (const char *css), { return UTF8ToString(css); });
    EM_JS(int, good_fn, (const char *css, const char *text, unsigned char *out, int *metrics), {
      if (!css || !text) return 0;
      // var old = UTF8ToString(css);
      var font = UTF8ToString(Number(css));
      var s = UTF8ToString(Number(text));
      var mi = Number(metrics) / 4, o = Number(out);
      HEAP32[mi + 0] = font.length;
      HEAPU8[o + 1] = s.length;
      var guarded = typeof css === 'bigint' ? Number(css) : css;
      return guarded ? 1 : 0;
    });
    void wrap_export() {
      EM_ASM({(function() {
        var f = _ma_device_process_pcm_frames_playback__webaudio;
        var g = function(d, n, p) { return f(BigInt(d), n, BigInt(p)); };
        _ma_device_process_pcm_frames_playback__webaudio = g;
      })();});
    }
    void read_em_asm_ptr(const char *label) {
      MAIN_THREAD_EM_ASM({ document.title = UTF8ToString($0); }, label);
    }
  `;
  const { violations } = scanSourceForBigIntContract(clean, 'synthetic/good.cpp');
  assert.deepEqual(
    violations,
    [],
    violations.map((v) => v.message).join('\n'),
  );
});
