#!/usr/bin/env node
// Zero-dependency, strictly read-only CLI summarizing Akilleez-QA/swg-web-client
// repository counts, doc link integrity, native/platform <-> native/replacement
// mirror pairs, and lib/native-app.js OWN routes.
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPOSITORY_NAME = 'Akilleez-QA/swg-web-client';
const MAX_READ_BYTES = 8 * 1024 * 1024;
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function safeText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try { return String(value); } catch { return '[unserializable]'; }
}

function redactSecrets(text) {
  const redactUrl = url => {
    const schemeEnd = url.indexOf('://') + 3;
    let rest = url.slice(schemeEnd);
    const slash = rest.search(/[/\\?#]/);
    const authority = slash >= 0 ? rest.slice(0, slash) : rest;
    const at = authority.lastIndexOf('@');
    if (at >= 0) rest = '[REDACTED]@' + rest.slice(at + 1);
    const qf = rest.search(/[?#]/);
    if (qf >= 0) rest = rest.slice(0, qf) + '[REDACTED]';
    return url.slice(0, schemeEnd) + rest;
  };
  return safeText(text)
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\x90\x98\x9c\x9e\x9f]*(?:\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s'"`<>]*)/gi, redactUrl)
    .replace(/(?<=--)([a-z][a-z0-9+.]*(?:-[a-z0-9+.]+)*:\/\/[^\s'"`<>]*)/gi, redactUrl)
    .replace(/(?<![^\s@:/'"`<>])[^\s@:/'"`<>]+:[^\s@:/'"`<>]+@/g, '[REDACTED]@')
    .replace(/((?:Authorization|Proxy-Authorization)\s*:\s*)(?:(?:Basic|Bearer|Digest|Token|ApiKey)\s+)?[^\r\n]+/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Authorization|Proxy-Authorization)"\s*:\s*")(?:\\.|[^\r\n"\\])*/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Authorization|Proxy-Authorization)'\s*:\s*')(?:\\.|[^\r\n'\\])*/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/((?:X-Api-Key|Api-Key)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token|auth|key|api_key|apikey|secret|client_secret|password|passwd|pwd|sig|signature|jwt|session|security_token)=)[^&\s'"`<>#]+/gi, '$1[REDACTED]')
    .replace(/(^|[\s'"`(\[\x7b<,;]|--)((?:token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^\s&'"`<>#,;\])\x7d]+/gi, '$1$2[REDACTED]')
    .replace(/(file:\/\/)[^\s'"`<>)]+/gi, '$1[REDACTED]')
    .replace(/(,\s*[a-z]{2,16}\s+|->\s+)'(?:\/|[A-Za-z]:[\\/]|\\\\)(?:[^'\r\n]|'(?![\r\n]|$| -> '|[,;.)\]]))*(?:'|(?=\r|\n|$))/gi, "$1'[PATH]'")
    .replace(/(^|[\s'"`(\[\x7b<=,:;])(?:\/(?!\/)[^\s/'"`<>#,;\])\x7d]+(?:\/[^\s/'"`<>#,;\])\x7d]*)+|[A-Za-z]:[\\/][^\s'"`<>#,;\])\x7d]*|\\\\[^\s\\'"`<>#,;\])\x7d]+\\[^\s'"`<>#,;\])\x7d]*)/g, '$1[PATH]')
    .replace(/[\r\n]+/g, '');
}

const IGNORED_SCHEME_RE = /^(?:https?:\/\/|mailto:)/i;

// Single-line doc-comment drift allowed (matches test/native-audio-mirror-parity.test.js):
// platform:    "// (tests/nextgen_fallback_test.cpp) runs it without ConfigFile."
// replacement: "// (app/tests/audio_nextgen_fallback_test.cpp) runs it without ConfigFile."
export const COMMENT_ONLY_MIRROR_PAIRS = Object.freeze([
  'engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h',
]);
const COMMENT_ONLY_SET = new Set(COMMENT_ONLY_MIRROR_PAIRS);

const USAGE = `Usage: node tools/native-repo-summary.mjs [options]

Strictly read-only summary of ${REPOSITORY_NAME} repository counts and parity checks.
Reports deterministic Markdown (default) or JSON for:
  - public/native/*.mjs module count
  - test/*.test.js suite count
  - docs/*.md count & broken relative link count
  - tools/*.mjs count
  - native/platform/ & native/replacement/ mirror pair count & status
  - lib/native-app.js OWN route count

Options:
  --json         Print deterministic JSON summary to stdout
  --root <dir>   Override repository root directory (default: parent of tools/)
  --check        Exit 0 iff 0 broken doc links, mirror pairs are valid, and OWN routes exist (else 1)
  -h, --help     Show this help message
`;

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isDirectory(dirPath) {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function parseArgs(argv) {
  const out = {
    json: false,
    check: false,
    help: false,
    root: DEFAULT_ROOT,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === '-h' || raw === '--help') {
      out.help = true;
      continue;
    }
    if (raw === '--json') {
      out.json = true;
      continue;
    }
    if (raw === '--check') {
      out.check = true;
      continue;
    }
    if (raw === '--root' || raw.startsWith('--root=')) {
      const value = raw === '--root' ? argv[++i] : raw.slice('--root='.length);
      if (!value || !value.trim() || (raw === '--root' && value.startsWith('-')) || value.includes('\0')) {
        throw new UsageError('Missing value for --root');
      }
      out.root = resolve(value);
      continue;
    }
    if (raw.startsWith('-')) {
      throw new UsageError(`Unknown option: ${redactSecrets(raw)}`);
    }
    throw new UsageError(`Unexpected argument: ${redactSecrets(raw)}`);
  }
  return out;
}

function listFilesBySuffix(rootDir, relDir, suffix) {
  const realRoot = tryRealpath(rootDir);
  if (realRoot === null) {
    return { present: false, count: 0, files: [] };
  }
  const parts = relDir.split('/').filter(Boolean);
  let absDir = rootDir;
  for (const part of parts) {
    absDir = join(absDir, part);
    let st;
    try {
      st = lstatSync(absDir);
    } catch {
      return { present: false, count: 0, files: [] };
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { present: false, count: 0, files: [] };
    }
  }
  const realDir = tryRealpath(absDir);
  if (realDir === null || escapesBase(realRoot, realDir)) {
    return { present: false, count: 0, files: [] };
  }
  let entries;
  try {
    entries = readdirSync(absDir, { withFileTypes: true });
  } catch {
    return { present: false, count: 0, files: [] };
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.name.endsWith(suffix)) continue;
    const entryPath = join(absDir, entry.name);
    let st;
    try {
      st = lstatSync(entryPath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) continue;
    const realEntry = tryRealpath(entryPath);
    if (realEntry === null || escapesBase(realRoot, realEntry)) continue;
    files.push(entry.name);
  }
  files.sort(compareAscii);
  return { present: true, count: files.length, files };
}

// Linear-time CommonMark-style backtick-run scanner for inline code spans.
function stripInlineCode(line) {
  if (!line.includes('`')) return line;
  const len = line.length;
  const runs = [];
  const byLen = new Map();
  let i = 0;
  while (i < len) {
    if (line.charCodeAt(i) !== 96) {
      i += 1;
      continue;
    }
    const start = i;
    while (i < len && line.charCodeAt(i) === 96) i += 1;
    const runLen = i - start;
    const idx = runs.length;
    runs.push({ start, end: i, len: runLen });
    let list = byLen.get(runLen);
    if (!list) {
      list = [];
      byLen.set(runLen, list);
    }
    list.push(idx);
  }
  const ptrByLen = new Map();
  let out = '';
  let pos = 0;
  let r = 0;
  while (r < runs.length) {
    const open = runs[r];
    const list = byLen.get(open.len);
    let p = ptrByLen.get(open.len) ?? 0;
    while (p < list.length && list[p] <= r) p += 1;
    ptrByLen.set(open.len, p);
    if (p < list.length) {
      const close = runs[list[p]];
      out += line.slice(pos, open.start);
      pos = close.end;
      r = list[p] + 1;
      continue;
    }
    r += 1;
  }
  if (pos === 0) return line;
  return out + line.slice(pos);
}

function stripCodePreservingLines(text) {
  const lines = text.split(/\r?\n/);
  let fence = null;
  return lines.map((line) => {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence === null) {
      if (fenceMatch && !(fenceMatch[1][0] === '`' && trimmed.slice(fenceMatch[1].length).includes('`'))) {
        fence = fenceMatch[1];
        return '';
      }
      return stripInlineCode(line);
    }
    if (
      fenceMatch &&
      fenceMatch[1][0] === fence[0] &&
      fenceMatch[1].length >= fence.length &&
      trimmed.slice(fenceMatch[1].length).trim() === ''
    ) {
      fence = null;
    }
    return '';
  });
}

function parseLinkTarget(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<')) {
    const closeIdx = trimmed.indexOf('>');
    return closeIdx === -1 ? trimmed : trimmed.slice(1, closeIdx).trim();
  }
  return trimmed.split(/\s+/, 1)[0];
}

function tryRealpath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return null;
  }
}

function escapesBase(baseDir, targetPath) {
  const rel = relative(baseDir, targetPath);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function readRegularBuffer(filePath, maxBytes = MAX_READ_BYTES) {
  const fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let hasError = false;
  try {
    const st = fstatSync(fd, { bigint: true });
    if (st.isDirectory()) throw Object.assign(new Error(`EISDIR: illegal operation on a directory, read '${basename(filePath)}'`), { code: 'EISDIR' });
    if (!st.isFile()) throw new Error(`Not a regular file: ${basename(filePath)}`);
    if (st.size > BigInt(maxBytes)) throw new Error(`File exceeds ${maxBytes} bytes: ${basename(filePath)}`);
    const buf = Buffer.allocUnsafe(maxBytes + 1);
    let total = 0;
    while (total <= maxBytes) {
      const got = readSync(fd, buf, total, buf.length - total, total);
      if (got <= 0) break;
      total += got;
    }
    if (total > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes: ${basename(filePath)}`);
    return buf.subarray(0, total);
  } catch (err) {
    hasError = true;
    throw err;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

// Linear-time extractor matching [text](target) / ![alt](target) within a single line.
function extractInlineLinks(line) {
  const out = [];
  const len = line.length;
  const closeAt = new Int32Array(len).fill(-1);
  const parenStack = [];
  for (let p = 0; p < len; p += 1) {
    const ch = line[p];
    if (ch === '\\' && p + 1 < len) {
      p += 1;
      continue;
    }
    if (ch === '(') parenStack.push(p);
    else if (ch === ')' && parenStack.length > 0) closeAt[parenStack.pop()] = p;
  }
  const openBrackets = [];
  let nextGtPos = -1;
  let nextParenPos = -1;
  let i = 0;
  while (i < len) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '[') {
      openBrackets.push(i);
      i += 1;
      continue;
    }
    if (ch === ']' && openBrackets.length > 0) {
      openBrackets.pop();
      if (line[i + 1] === '(') {
        let closeParen = -1;
        if (line[i + 2] === '<') {
          if (nextGtPos < i + 3) {
            let j = i + 3;
            nextGtPos = len;
            while (j < len) {
              if (line[j] === '\\' && j + 1 < len) {
                j += 2;
                continue;
              }
              if (line[j] === '>') {
                nextGtPos = j;
                break;
              }
              j += 1;
            }
          }
          if (nextGtPos < len) {
            if (nextParenPos <= nextGtPos) {
              const afterAngle = line.indexOf(')', nextGtPos + 1);
              nextParenPos = afterAngle === -1 ? len : afterAngle;
            }
            if (nextParenPos < len) closeParen = nextParenPos;
          }
        } else {
          closeParen = closeAt[i + 1];
        }
        if (closeParen !== -1) {
          out.push(line.slice(i + 2, closeParen));
          i = closeParen + 1;
          continue;
        }
      }
    }
    i += 1;
  }
  return out;
}

export function scanDocs(rootDir) {
  const docsDir = join(rootDir, 'docs');
  const emptyDocs = {
    present: false,
    count: 0,
    files: [],
    linksChecked: 0,
    brokenLinkCount: 0,
    brokenLinks: [],
    symlinkCount: 0,
    symlinks: [],
  };
  let docsLstat;
  try {
    docsLstat = lstatSync(docsDir);
  } catch {
    return emptyDocs;
  }
  if (!docsLstat.isSymbolicLink() && !docsLstat.isDirectory()) {
    return emptyDocs;
  }

  const realRoot = tryRealpath(rootDir);
  if (realRoot === null) {
    return {
      ...emptyDocs,
      brokenLinkCount: 1,
      brokenLinks: [{ file: 'docs', line: 1, target: 'docs', reason: 'missing-target' }],
    };
  }
  const realDocsDir = tryRealpath(docsDir);
  if (realDocsDir === null) {
    return {
      ...emptyDocs,
      brokenLinkCount: 1,
      brokenLinks: [{ file: 'docs', line: 1, target: 'docs', reason: 'missing-target' }],
    };
  }
  if (escapesBase(realRoot, realDocsDir)) {
    return {
      ...emptyDocs,
      brokenLinkCount: 1,
      brokenLinks: [{ file: 'docs', line: 1, target: 'docs', reason: 'escapes-repo-root' }],
    };
  }
  if (docsLstat.isSymbolicLink()) {
    return {
      ...emptyDocs,
      symlinkCount: 1,
      symlinks: ['docs'],
    };
  }
  if (!isDirectory(docsDir)) {
    return emptyDocs;
  }

  const files = [];
  const symlinks = [];
  for (const entry of readdirSync(docsDir, { withFileTypes: true })) {
    if (!entry.name.endsWith('.md')) continue;
    if (entry.isSymbolicLink()) {
      symlinks.push(`docs/${entry.name}`);
    } else if (entry.isFile()) {
      files.push(entry.name);
    }
  }
  files.sort(compareAscii);
  symlinks.sort(compareAscii);

  let linksChecked = 0;
  const brokenLinks = [];

  for (const name of files) {
    const absPath = join(docsDir, name);
    let raw;
    try {
      raw = readRegularBuffer(absPath);
    } catch {
      brokenLinks.push({
        file: `docs/${name}`,
        line: 1,
        target: '',
        reason: 'unreadable-or-too-large',
      });
      continue;
    }
    let text;
    try {
      text = UTF8_FATAL.decode(raw);
    } catch {
      brokenLinks.push({
        file: `docs/${name}`,
        line: 1,
        target: '',
        reason: 'invalid-utf8',
      });
      continue;
    }
    const lines = stripCodePreservingLines(text);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const rawTarget of extractInlineLinks(line)) {
        const target = parseLinkTarget(rawTarget);
        const safeTarget = redactSecrets(target);
        if (IGNORED_SCHEME_RE.test(target) || target.startsWith('#')) {
          continue;
        }
        linksChecked += 1;
        if (!target) {
          brokenLinks.push({
            file: `docs/${name}`,
            line: i + 1,
            target: safeTarget,
            reason: 'empty-target',
          });
          continue;
        }
        const relPath = target.split('#', 1)[0].split('?', 1)[0];
        if (!relPath) {
          brokenLinks.push({
            file: `docs/${name}`,
            line: i + 1,
            target: safeTarget,
            reason: 'empty-target',
          });
          continue;
        }
        let decoded;
        try {
          decoded = decodeURIComponent(relPath);
        } catch {
          brokenLinks.push({
            file: `docs/${name}`,
            line: i + 1,
            target: safeTarget,
            reason: 'invalid-uri-encoding',
          });
          continue;
        }
        const resolved = resolve(docsDir, decoded);
        if (escapesBase(rootDir, resolved)) {
          brokenLinks.push({
            file: `docs/${name}`,
            line: i + 1,
            target: safeTarget,
            reason: 'escapes-repo-root',
          });
          continue;
        }
        if (!existsSync(resolved)) {
          brokenLinks.push({
            file: `docs/${name}`,
            line: i + 1,
            target: safeTarget,
            reason: 'missing-target',
          });
          continue;
        }
        let realTarget;
        try {
          realTarget = realpathSync(resolved);
        } catch {
          brokenLinks.push({
            file: `docs/${name}`,
            line: i + 1,
            target: safeTarget,
            reason: 'missing-target',
          });
          continue;
        }
        if (escapesBase(realRoot, realTarget)) {
          brokenLinks.push({
            file: `docs/${name}`,
            line: i + 1,
            target: safeTarget,
            reason: 'escapes-repo-root',
          });
        }
      }
    }
  }

  brokenLinks.sort((a, b) => (
    compareAscii(a.file, b.file) ||
    a.line - b.line ||
    compareAscii(a.target, b.target) ||
    compareAscii(a.reason, b.reason)
  ));

  return {
    present: true,
    count: files.length,
    files,
    linksChecked,
    brokenLinkCount: brokenLinks.length,
    brokenLinks,
    symlinkCount: symlinks.length,
    symlinks,
  };
}

function walkFilesRelative(baseDir, curDir = baseDir, out = [], symlinks = []) {
  for (const entry of readdirSync(curDir, { withFileTypes: true })) {
    const full = join(curDir, entry.name);
    const rel = relative(baseDir, full).split(sep).join('/');
    if (entry.isSymbolicLink()) {
      symlinks.push(rel);
    } else if (entry.isDirectory()) {
      walkFilesRelative(baseDir, full, out, symlinks);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return { files: out, symlinks };
}

function isCommentOnlyDiff(platBuf, replBuf) {
  let platText;
  let replText;
  try {
    platText = UTF8_FATAL.decode(platBuf);
    replText = UTF8_FATAL.decode(replBuf);
  } catch {
    return false;
  }
  const platLines = platText.split(/\r\n|\r|\n/);
  const replLines = replText.split(/\r\n|\r|\n/);
  if (platLines.length !== replLines.length) return false;
  for (let i = 0; i < platLines.length; i += 1) {
    if (platLines[i] === replLines[i]) continue;
    const isSingleLineComment = (line) => /^\s*\/\//.test(line) && !/\\\s*$/.test(line);
    const bothCommentOnly = isSingleLineComment(platLines[i]) && isSingleLineComment(replLines[i]);
    if (!bothCommentOnly) return false;
  }
  return true;
}

export function scanMirrorPairs(rootDir) {
  const platDir = join(rootDir, 'native/platform');
  const replDir = join(rootDir, 'native/replacement');
  const rootSymlinks = [];
  for (const [abs, rel] of [
    [join(rootDir, 'native'), 'native'],
    [platDir, 'native/platform'],
    [replDir, 'native/replacement'],
  ]) {
    try {
      if (lstatSync(abs).isSymbolicLink()) rootSymlinks.push(rel);
    } catch {
      // Missing root directories are handled below.
    }
  }
  const platformPresent = isDirectory(platDir);
  const replacementPresent = isDirectory(replDir);
  const emptyMirror = {
    present: false,
    platformPresent,
    replacementPresent,
    count: 0,
    identicalCount: 0,
    commentOnlyCount: 0,
    driftedCount: 0,
    missingPlatformCount: 0,
    symlinkCount: 0,
    valid: false,
    pairs: [],
    drifted: [],
    missingPlatform: [],
    symlinks: [],
  };

  if (rootSymlinks.length > 0) {
    return {
      ...emptyMirror,
      symlinkCount: rootSymlinks.length,
      symlinks: rootSymlinks,
    };
  }

  if (!platformPresent || !replacementPresent) {
    return emptyMirror;
  }

  const realRoot = tryRealpath(rootDir);
  const realPlatDir = tryRealpath(platDir);
  const realReplDir = tryRealpath(replDir);
  if (
    realRoot === null ||
    realPlatDir === null ||
    realReplDir === null ||
    escapesBase(realRoot, realPlatDir) ||
    escapesBase(realRoot, realReplDir)
  ) {
    return emptyMirror;
  }

  const platWalk = walkFilesRelative(platDir);
  const replWalk = walkFilesRelative(replDir);
  const platSet = new Set(platWalk.files);
  const replFiles = replWalk.files.sort(compareAscii);
  const symlinks = [
    ...platWalk.symlinks.map((rel) => `native/platform/${rel}`),
    ...replWalk.symlinks.map((rel) => `native/replacement/${rel}`),
  ].sort(compareAscii);

  const candidates = [];
  const missingPlatform = [];

  for (const rel of replFiles) {
    let normalized = null;
    if (rel.startsWith('clientAudio/src/')) {
      normalized = rel.slice('clientAudio/src/'.length);
    } else if (rel.startsWith('clientGraphics/')) {
      normalized = `engine/client/library/clientGraphics/${rel.slice('clientGraphics/'.length)}`;
    }
    if (!normalized) continue;
    const replRel = `native/replacement/${rel}`;
    const platRel = `native/platform/${normalized}`;
    if (!platSet.has(normalized)) {
      missingPlatform.push({ normalized, replacement: replRel, expectedPlatform: platRel });
      continue;
    }
    candidates.push({ normalized, platform: platRel, replacement: replRel });
  }

  candidates.sort((a, b) => compareAscii(a.normalized, b.normalized));
  missingPlatform.sort((a, b) => compareAscii(a.normalized, b.normalized));

  const pairs = [];
  const drifted = [];
  let identicalCount = 0;
  let commentOnlyCount = 0;

  for (const item of candidates) {
    let platBuf;
    let replBuf;
    try {
      platBuf = readRegularBuffer(join(rootDir, item.platform));
      replBuf = readRegularBuffer(join(rootDir, item.replacement));
    } catch {
      drifted.push({
        normalized: item.normalized,
        platform: item.platform,
        replacement: item.replacement,
        platformSha256: null,
        replacementSha256: null,
        reason: 'unreadable-or-too-large',
      });
      pairs.push({
        normalized: item.normalized,
        platform: item.platform,
        replacement: item.replacement,
        status: 'unreadable',
        platformBytes: 0,
        replacementBytes: 0,
        platformSha256: null,
        replacementSha256: null,
      });
      continue;
    }
    const platSha = sha256Hex(platBuf);
    const replSha = sha256Hex(replBuf);
    let status;
    if (platBuf.equals(replBuf)) {
      status = 'identical';
      identicalCount += 1;
    } else if (COMMENT_ONLY_SET.has(item.normalized) && isCommentOnlyDiff(platBuf, replBuf)) {
      status = 'comment-only';
      commentOnlyCount += 1;
    } else {
      status = 'drifted';
      drifted.push({
        normalized: item.normalized,
        platform: item.platform,
        replacement: item.replacement,
        platformSha256: platSha,
        replacementSha256: replSha,
      });
    }
    pairs.push({
      normalized: item.normalized,
      platform: item.platform,
      replacement: item.replacement,
      status,
      platformBytes: platBuf.length,
      replacementBytes: replBuf.length,
      platformSha256: platSha,
      replacementSha256: replSha,
    });
  }

  const valid = pairs.length > 0 && drifted.length === 0 && missingPlatform.length === 0 && symlinks.length === 0;

  return {
    present: true,
    platformPresent: true,
    replacementPresent: true,
    count: pairs.length,
    identicalCount,
    commentOnlyCount,
    driftedCount: drifted.length,
    missingPlatformCount: missingPlatform.length,
    symlinkCount: symlinks.length,
    valid,
    pairs,
    drifted,
    missingPlatform,
    symlinks,
  };
}

// Strip // and /* */ comments while preserving string literals and newlines.
export function stripComments(source) {
  const len = source.length;
  let out = '';
  let i = 0;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      while (i < len && source[i] !== '\n' && source[i] !== '\r' && source[i] !== '\u2028' && source[i] !== '\u2029') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        const sc = source[i];
        out += (sc === '\n' || sc === '\r' || sc === '\u2028' || sc === '\u2029') ? sc : ' ';
        i += 1;
      }
      if (i < len) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const sc = source[i];
        out += sc;
        i += 1;
        if (sc === '\\' && i < len) {
          out += source[i];
          i += 1;
          continue;
        }
        if (sc === quote) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractOwnMapBody(stripped) {
  const len = stripped.length;
  const closeAt = new Int32Array(len).fill(-1);
  const stack = [];
  for (let i = 0; i < len; i += 1) {
    const ch = stripped[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < len) {
        const c = stripped[i];
        if (c === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === quote) break;
        i += 1;
      }
      continue;
    }
    if (ch === '[') {
      stack.push(i);
    } else if (ch === ']' && stack.length > 0) {
      closeAt[stack.pop()] = i;
    }
  }
  const headerRe = /(?<![\w$.])(?:export\s+)?const\s+OWN\s*=\s*new\s+Map\s*\(\s*\[/g;
  const tailRe = /\s*\)\s*;/y;
  let headerMatch;
  while ((headerMatch = headerRe.exec(stripped)) !== null) {
    const openIdx = headerMatch.index + headerMatch[0].length - 1;
    const closeIdx = closeAt[openIdx];
    if (closeIdx === -1) continue;
    tailRe.lastIndex = closeIdx + 1;
    if (tailRe.test(stripped)) {
      return stripped.slice(openIdx + 1, closeIdx);
    }
  }
  return null;
}

export function parseOwnRoutes(sourceText) {
  if (typeof sourceText !== 'string') {
    throw new Error('OWN map source must be a string');
  }
  const body = extractOwnMapBody(stripComments(sourceText));
  if (body === null) {
    return { found: false, entries: [] };
  }
  const entryRe = /\[\s*(['"])([^'"]+)\1\s*,\s*\[\s*(['"])([^'"]+)\3\s*,\s*(['"])([^'"]+)\5\s*(?:,\s*)?\]\s*(?:,\s*)?\]/g;
  const entries = [];
  let match;
  while ((match = entryRe.exec(body)) !== null) {
    entries.push({
      route: match[2],
      target: match[4],
      mimeType: match[6],
    });
  }
  entries.sort((a, b) => compareAscii(a.route, b.route));
  return { found: true, entries };
}

export function scanOwnRoutes(rootDir) {
  const emptyOwn = {
    present: false,
    count: 0,
    routes: [],
    missingTargets: [],
  };
  const libDir = join(rootDir, 'lib');
  const fileAbs = join(libDir, 'native-app.js');
  try {
    const libSt = lstatSync(libDir);
    if (libSt.isSymbolicLink() || !libSt.isDirectory()) {
      return emptyOwn;
    }
    const fileSt = lstatSync(fileAbs);
    if (fileSt.isSymbolicLink() || !fileSt.isFile()) {
      return emptyOwn;
    }
  } catch {
    return emptyOwn;
  }
  const realRoot = tryRealpath(rootDir);
  const realLibDir = tryRealpath(libDir);
  const realFileAbs = tryRealpath(fileAbs);
  if (
    realRoot === null ||
    realLibDir === null ||
    realFileAbs === null ||
    escapesBase(realRoot, realLibDir) ||
    escapesBase(realRoot, realFileAbs)
  ) {
    return emptyOwn;
  }
  let text;
  try {
    text = UTF8_FATAL.decode(readRegularBuffer(fileAbs));
  } catch {
    return {
      ...emptyOwn,
      error: 'unreadable-or-invalid-utf8',
    };
  }
  const parsed = parseOwnRoutes(text);
  const publicDir = resolve(rootDir, 'public');
  let realPublicDir = null;
  let publicOk = false;
  try {
    const pubSt = lstatSync(publicDir);
    if (!pubSt.isSymbolicLink() && pubSt.isDirectory()) {
      const candidate = tryRealpath(publicDir);
      if (candidate !== null && !escapesBase(realRoot, candidate)) {
        realPublicDir = candidate;
        publicOk = true;
      }
    }
  } catch {
    publicOk = false;
  }
  const routes = parsed.entries.map((entry) => {
    let exists = false;
    if (publicOk && realPublicDir !== null) {
      const resolvedTarget = resolve(publicDir, entry.target);
      if (!escapesBase(publicDir, resolvedTarget)) {
        try {
          const relFromPublic = relative(publicDir, resolvedTarget);
          const parts = relFromPublic ? relFromPublic.split(sep).filter(Boolean) : [];
          let cur = publicDir;
          let pathSafe = parts.length > 0;
          for (let i = 0; i < parts.length; i += 1) {
            cur = join(cur, parts[i]);
            const st = lstatSync(cur);
            if (st.isSymbolicLink()) {
              pathSafe = false;
              break;
            }
            if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) {
              pathSafe = false;
              break;
            }
          }
          if (pathSafe) {
            const realTarget = tryRealpath(resolvedTarget);
            exists = realTarget !== null && !escapesBase(realPublicDir, realTarget);
          }
        } catch {
          exists = false;
        }
      }
    }
    return { ...entry, exists };
  });
  const missingTargets = routes.filter((entry) => !entry.exists).map((entry) => entry.route);
  return {
    present: parsed.found,
    count: routes.length,
    routes,
    missingTargets,
  };
}

export function summarizeRepo(rootDir = DEFAULT_ROOT) {
  const resolvedRoot = resolve(rootDir);
  if (!isDirectory(resolvedRoot)) {
    throw new Error('Repository root directory not found');
  }

  const publicNativeModules = listFilesBySuffix(resolvedRoot, 'public/native', '.mjs');
  const tests = listFilesBySuffix(resolvedRoot, 'test', '.test.js');
  const docs = scanDocs(resolvedRoot);
  const tools = listFilesBySuffix(resolvedRoot, 'tools', '.mjs');
  const mirrorPairs = scanMirrorPairs(resolvedRoot);
  const ownRoutes = scanOwnRoutes(resolvedRoot);

  const ownOk = ownRoutes.present && ownRoutes.count > 0 && ownRoutes.missingTargets.length === 0;
  const checkOk = docs.present && docs.brokenLinkCount === 0 && (docs.symlinkCount ?? 0) === 0 && mirrorPairs.valid && ownOk;

  return {
    schemaVersion: 1,
    repository: REPOSITORY_NAME,
    checkOk,
    counts: {
      publicNativeModules: publicNativeModules.count,
      testSuites: tests.count,
      docs: docs.count,
      brokenDocLinks: docs.brokenLinkCount,
      tools: tools.count,
      mirrorPairs: mirrorPairs.count,
      mirrorPairsIdentical: mirrorPairs.identicalCount,
      mirrorPairsCommentOnly: mirrorPairs.commentOnlyCount,
      mirrorPairsDrifted: mirrorPairs.driftedCount,
      mirrorPairsMissingPlatform: mirrorPairs.missingPlatformCount,
      ownRoutes: ownRoutes.count,
    },
    publicNativeModules,
    tests: {
      present: tests.present,
      count: tests.count,
    },
    docs,
    tools,
    mirrorPairs,
    ownRoutes,
  };
}

export function formatMarkdownSummary(summary) {
  const c = summary.counts;
  const mirrorStatus = summary.mirrorPairs.valid ? 'valid' : 'invalid';
  const overall = summary.checkOk ? 'PASS' : 'FAIL';
  const ownStatus = !summary.ownRoutes.present
    ? 'missing'
    : summary.ownRoutes.missingTargets.length > 0
      ? `fail (${summary.ownRoutes.missingTargets.length} missing)`
      : 'ok';
  const lines = [
    `# ${summary.repository} Repository Summary`,
    '',
    `Status: **${overall}**`,
    '',
    '| Metric | Count | Status |',
    '| --- | ---: | --- |',
    `| \`public/native/*.mjs\` modules | ${c.publicNativeModules} | ${summary.publicNativeModules.present ? 'ok' : 'missing'} |`,
    `| \`test/*.test.js\` suites | ${c.testSuites} | ${summary.tests.present ? 'ok' : 'missing'} |`,
    `| \`docs/*.md\` documents | ${c.docs} | ${summary.docs.present ? 'ok' : 'missing'} |`,
    `| \`docs/*.md\` broken links | ${c.brokenDocLinks} | ${summary.docs.present && c.brokenDocLinks === 0 && (summary.docs.symlinkCount ?? 0) === 0 ? 'ok' : 'fail'} |`,
    `| \`tools/*.mjs\` scripts | ${c.tools} | ${summary.tools.present ? 'ok' : 'missing'} |`,
    `| \`native/platform/\` & \`native/replacement/\` mirror pairs | ${c.mirrorPairs} | ${mirrorStatus} (${c.mirrorPairsIdentical} identical, ${c.mirrorPairsCommentOnly} comment-only, ${c.mirrorPairsDrifted} drifted, ${c.mirrorPairsMissingPlatform} missing) |`,
    `| \`lib/native-app.js\` \`OWN\` routes | ${c.ownRoutes} | ${ownStatus} |`,
  ];

  lines.push('', '## `public/native/*.mjs`');
  if (summary.publicNativeModules.files.length === 0) {
    lines.push('- (none)');
  } else {
    for (const file of summary.publicNativeModules.files) {
      lines.push(`- \`${file}\``);
    }
  }

  lines.push('', '## `tools/*.mjs`');
  if (summary.tools.files.length === 0) {
    lines.push('- (none)');
  } else {
    for (const file of summary.tools.files) {
      lines.push(`- \`${file}\``);
    }
  }

  lines.push('', '## `docs/*.md`');
  if (summary.docs.files.length === 0) {
    lines.push('- (none)');
  } else {
    for (const file of summary.docs.files) {
      lines.push(`- \`${file}\``);
    }
  }
  if (summary.docs.brokenLinks.length > 0) {
    lines.push('', '### Broken Doc Links');
    for (const item of summary.docs.brokenLinks) {
      lines.push(`- \`${item.file}:${item.line}\` \`${redactSecrets(item.target)}\` (${item.reason})`);
    }
  }
  if (summary.docs.symlinks?.length > 0) {
    lines.push('', '### Symlinked Docs');
    for (const file of summary.docs.symlinks) {
      lines.push(`- \`${file}\` (symlink-not-allowed)`);
    }
  }

  lines.push('', '## Mirror Pairs');
  if (summary.mirrorPairs.pairs.length === 0) {
    lines.push('- (none)');
  } else {
    for (const pair of summary.mirrorPairs.pairs) {
      lines.push(`- \`${pair.normalized}\` (${pair.status})`);
    }
  }
  if (summary.mirrorPairs.missingPlatform.length > 0) {
    lines.push('', '### Missing Platform Counterparts');
    for (const item of summary.mirrorPairs.missingPlatform) {
      lines.push(`- \`${item.normalized}\` (expected \`${item.expectedPlatform}\`)`);
    }
  }
  if (summary.mirrorPairs.symlinks?.length > 0) {
    lines.push('', '### Symlinked Mirror Entries');
    for (const file of summary.mirrorPairs.symlinks) {
      lines.push(`- \`${file}\` (symlink-not-allowed)`);
    }
  }

  lines.push('', '## `OWN` Routes');
  if (summary.ownRoutes.routes.length === 0) {
    lines.push('- (none)');
  } else {
    for (const route of summary.ownRoutes.routes) {
      const missingNote = route.exists ? '' : ' [missing]';
      lines.push(`- \`${route.route}\` -> \`public/${route.target}\` (\`${route.mimeType}\`)${missingNote}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`Error: ${redactSecrets(err?.message ?? err)}\n\n${USAGE}`);
      return 2;
    }
    process.stderr.write(`Error: ${redactSecrets(err?.message ?? err)}\n`);
    return 1;
  }

  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  let summary;
  try {
    summary = summarizeRepo(opts.root);
  } catch (err) {
    const message = redactSecrets(err?.message ?? err);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ ok: false, checkOk: false, error: message }, null, 2)}\n`);
    } else {
      process.stderr.write(`Error: ${message}\n`);
    }
    return 1;
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(formatMarkdownSummary(summary));
  }

  if (opts.check) {
    return summary.checkOk ? 0 : 1;
  }
  return 0;
}

const isMain = import.meta.main ?? (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  process.exitCode = main();
}
