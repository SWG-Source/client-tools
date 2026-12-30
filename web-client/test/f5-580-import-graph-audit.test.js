import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);

function isNodeBuiltin(spec) {
  if (spec.startsWith('node:')) return true;
  return BUILTINS.has(spec) || BUILTINS.has(spec.split('/')[0]);
}

function walk(dir, filter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full, filter));
    else if (filter(full)) out.push(full);
  }
  return out.sort();
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

const dirCache = new Map();
function existsExactCase(absPath) {
  const resolved = path.resolve(absPath);
  const parts = resolved.split(path.sep);
  let cur = path.sep;
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg) continue;
    let listing = dirCache.get(cur);
    if (!listing) {
      try {
        listing = new Set(fs.readdirSync(cur));
      } catch {
        return false;
      }
      dirCache.set(cur, listing);
    }
    if (!listing.has(seg)) return false;
    cur = path.join(cur, seg);
  }
  try {
    return fs.statSync(resolved).isFile();
  } catch {
    return false;
  }
}

function tokenize(src) {
  const tokens = [];
  let i = 0;
  let line = 1;
  let prev = null;
  const n = src.length;
  const canStartRegex = () => {
    if (!prev) return true;
    if (prev.type === 'punct') return !['.', ')', ']', '++', '--'].includes(prev.value);
    if (prev.type === 'ident') {
      return [
        'return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield',
        'await', 'in', 'instanceof', 'of', 'new', 'else', 'do', 'export', 'default',
      ].includes(prev.value);
    }
    return false;
  };
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && next === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const q = c;
      const sl = line;
      let val = '';
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') { if (src[i + 1] === '\n') line++; val += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
        if (src[i] === '\n') line++;
        val += src[i++];
      }
      i++;
      prev = { type: 'string', value: val, line: sl };
      tokens.push(prev);
      continue;
    }
    if (c === '`') {
      const sl = line;
      i++;
      let depth = 0;
      while (i < n && !(depth === 0 && src[i] === '`')) {
        if (src[i] === '\\') { if (src[i + 1] === '\n') line++; i += 2; continue; }
        if (src[i] === '$' && src[i + 1] === '{') { depth++; i += 2; continue; }
        if (src[i] === '}' && depth > 0) { depth--; i++; continue; }
        if (src[i] === '\n') line++;
        i++;
      }
      i++;
      prev = { type: 'template', value: '<tpl>', line: sl };
      tokens.push(prev);
      continue;
    }
    if (c === '/' && canStartRegex()) {
      const sl = line;
      i++;
      let inClass = false;
      while (i < n && (inClass || src[i] !== '/') && src[i] !== '\n') {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        i++;
      }
      if (src[i] === '/') { i++; while (i < n && /[a-z]/i.test(src[i])) i++; }
      prev = { type: 'regex', value: '<re>', line: sl };
      tokens.push(prev);
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const sl = line;
      let id = '';
      while (i < n && /[A-Za-z0-9_$]/.test(src[i])) id += src[i++];
      prev = { type: 'ident', value: id, line: sl };
      tokens.push(prev);
      continue;
    }
    if (/[0-9]/.test(c)) {
      let num = '';
      while (i < n && /[0-9a-zA-Z_.]/.test(src[i])) num += src[i++];
      prev = { type: 'num', value: num, line };
      tokens.push(prev);
      continue;
    }
    if ((c === '+' && next === '+') || (c === '-' && next === '-')) {
      prev = { type: 'punct', value: c + next, line };
      tokens.push(prev);
      i += 2;
      continue;
    }
    prev = { type: 'punct', value: c, line };
    tokens.push(prev);
    i++;
  }
  return tokens;
}

function extractImports(src) {
  const toks = tokenize(src);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const prev = toks[i - 1];
    if (prev?.type === 'punct' && prev.value === '.') continue;
    if (t.type === 'ident' && t.value === 'import') {
      const next = toks[i + 1];
      if (!next || next.value === '.') continue;
      if (next.value === '(') {
        if (toks[i + 2]?.type === 'string' && (toks[i + 3]?.value === ')' || toks[i + 3]?.value === ',')) {
          out.push({ kind: 'dynamic', spec: toks[i + 2].value, line: t.line });
        }
        continue;
      }
      if (next.type === 'string') {
        out.push({ kind: 'static', spec: next.value, line: t.line });
        continue;
      }
      for (let j = i + 1; j < toks.length && j < i + 200; j++) {
        if (toks[j].type === 'ident' && toks[j].value === 'from' && toks[j + 1]?.type === 'string') {
          out.push({ kind: 'static', spec: toks[j + 1].value, line: t.line });
          break;
        }
        if (toks[j].value === ';') break;
      }
    } else if (t.type === 'ident' && t.value === 'export') {
      const next = toks[i + 1];
      if (next && (next.value === '*' || next.value === '{')) {
        for (let j = i + 1; j < toks.length && j < i + 200; j++) {
          if (toks[j].type === 'ident' && toks[j].value === 'from' && toks[j + 1]?.type === 'string') {
            out.push({ kind: 'static', spec: toks[j + 1].value, line: t.line });
            break;
          }
          if (toks[j].value === ';' || toks[j].value === '=') break;
        }
      }
    }
  }
  return out;
}

function findCycles(adj) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];
  function visit(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) || []) {
      if (!indices.has(w)) {
        visit(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1 || (adj.get(v) || []).includes(v)) sccs.push(comp.sort());
    }
  }
  for (const v of adj.keys()) {
    if (!indices.has(v)) visit(v);
  }
  return sccs;
}

const prodFiles = [
  ...['server.js', 'check.js', 'check-world.js'].map((f) => path.join(ROOT, f)).filter((p) => fs.existsSync(p)),
  ...walk(path.join(ROOT, 'lib'), (p) => /\.(js|mjs|cjs)$/.test(p)),
  ...walk(path.join(ROOT, 'public'), (p) => /\.(js|mjs|cjs)$/.test(p)),
  ...walk(path.join(ROOT, 'tools'), (p) => /\.(js|mjs|cjs)$/.test(p)),
];

test('ESM import graph has zero broken/wrong-case imports, zero cycles, and zero browser-boundary violations', () => {
  const adjAll = new Map(prodFiles.map((f) => [rel(f), []]));
  const adjStatic = new Map(prodFiles.map((f) => [rel(f), []]));
  const broken = [];
  const boundary = [];
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("['/three.module.js', ['../node_modules/three/build/three.module.js', 'text/javascript']]"));
  assert.ok(serverSrc.includes("['/three.core.js', ['../node_modules/three/build/three.core.js', 'text/javascript']]"));
  assert.ok(existsExactCase(path.join(ROOT, 'node_modules/three/build/three.module.js')));
  assert.ok(existsExactCase(path.join(ROOT, 'node_modules/three/build/three.core.js')));

  for (const f of prodFiles) {
    const fromRel = rel(f);
    const isPublic = fromRel.startsWith('public/');
    const src = fs.readFileSync(f, 'utf8');
    for (const imp of extractImports(src)) {
      if (isNodeBuiltin(imp.spec)) {
        if (isPublic) boundary.push({ from: fromRel, spec: imp.spec, line: imp.line });
        continue;
      }
      if (imp.spec.startsWith('./') || imp.spec.startsWith('../')) {
        if (isPublic && imp.spec === './three.module.js') continue;
        const target = path.resolve(path.dirname(f), imp.spec);
        if (!existsExactCase(target)) {
          broken.push({ from: fromRel, spec: imp.spec, line: imp.line });
          continue;
        }
        const targetRel = rel(target);
        if (isPublic && (targetRel.startsWith('lib/') || targetRel.startsWith('tools/') || targetRel === 'server.js' || targetRel.startsWith('native/') || targetRel.startsWith('test/'))) {
          boundary.push({ from: fromRel, targetRel, line: imp.line });
        }
        if (adjAll.has(targetRel)) {
          adjAll.get(fromRel).push(targetRel);
          if (imp.kind === 'static') adjStatic.get(fromRel).push(targetRel);
        }
      }
    }
  }

  assert.deepEqual(broken, []);
  assert.deepEqual(boundary, []);
  assert.deepEqual(findCycles(adjStatic), []);
  assert.deepEqual(findCycles(adjAll), []);
});

test('server.js static routes cover all public/*.js reachable from public/client.js and OWN covers public/native/*', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const routes = new Map(
    [...serverSrc.matchAll(/^\s*\['([^']+)',\s*\['([^']+)',\s*'([^']+)'\]\],?\s*$/gm)]
      .map((m) => [m[1], m[2]]),
  );
  for (const [urlPath, target] of routes) {
    assert.ok(existsExactCase(path.resolve(ROOT, 'public', target)), `missing server route target for ${urlPath}: ${target}`);
  }
  const seen = new Set();
  const missing = [];
  function visit(relFile) {
    if (seen.has(relFile)) return;
    seen.add(relFile);
    const src = fs.readFileSync(path.join(ROOT, relFile), 'utf8');
    for (const imp of extractImports(src)) {
      if (!imp.spec.startsWith('./')) continue;
      const urlPath = '/' + imp.spec.slice(2);
      if (!routes.has(urlPath)) missing.push({ from: relFile, urlPath });
      if (urlPath !== '/three.module.js' && urlPath !== '/three.core.js') visit('public/' + imp.spec.slice(2));
    }
    for (const m of src.matchAll(/new\s+Worker\s*\(\s*new\s+URL\s*\(\s*['"](\.\/[^'"]+)['"]/g)) {
      const urlPath = '/' + m[1].slice(2);
      if (!routes.has(urlPath)) missing.push({ from: relFile, urlPath });
      visit('public/' + m[1].slice(2));
    }
  }
  visit('public/client.js');
  assert.deepEqual(missing, []);

  const nativeAppSrc = fs.readFileSync(path.join(ROOT, 'lib/native-app.js'), 'utf8');
  const ownBlock = nativeAppSrc.match(/const OWN = new Map\(\[([\s\S]*?)\]\);/);
  assert.ok(ownBlock);
  const ownTargets = [...ownBlock[1].matchAll(/\['[^']+',\s*\['([^']+)',\s*'[^']+'\]\]/g)].map((m) => m[1]);
  for (const t of ownTargets) {
    assert.ok(existsExactCase(path.join(ROOT, 'public', t)), `missing OWN target: ${t}`);
  }
  const ownBasenames = new Set(ownTargets.map((t) => path.basename(t)));
  const nativeFiles = fs.readdirSync(path.join(ROOT, 'public/native')).filter((f) => f !== 'index.html');
  for (const f of nativeFiles) {
    assert.ok(ownBasenames.has(f), `public/native/${f} missing from lib/native-app.js OWN`);
  }
});

test('all public/native/*.mjs dynamic imports are side-effect free', () => {
  const nativeDir = path.join(ROOT, 'public/native');
  const files = fs.readdirSync(nativeDir).filter((f) => f.endsWith('.mjs')).sort();
  assert.ok(files.length >= 10);
  const probe = `
import { pathToFileURL } from 'node:url';
const counts = { timers: 0, listeners: 0, fetch: 0, console: 0, stdout: 0, stderr: 0, rejections: 0, exceptions: 0 };
const origST = globalThis.setTimeout, origSI = globalThis.setInterval, origSImm = globalThis.setImmediate, origQM = globalThis.queueMicrotask;
const origAEL = globalThis.addEventListener, origFetch = globalThis.fetch;
const origOn = process.on.bind(process), origOnce = process.once.bind(process), origAddL = process.addListener.bind(process);
const origOut = process.stdout.write.bind(process.stdout), origErr = process.stderr.write.bind(process.stderr);
globalThis.setTimeout = (...a) => { counts.timers++; return origST(...a); };
globalThis.setInterval = (...a) => { counts.timers++; return origSI(...a); };
globalThis.setImmediate = (...a) => { counts.timers++; return origSImm(...a); };
globalThis.queueMicrotask = (...a) => { counts.timers++; return origQM(...a); };
globalThis.addEventListener = (...a) => { counts.listeners++; return origAEL?.(...a); };
globalThis.fetch = () => { counts.fetch++; throw new Error('unexpected fetch'); };
for (const k of ['log', 'warn', 'error', 'info', 'debug']) console[k] = () => { counts.console++; };
process.on = (...a) => { counts.listeners++; return origOn(...a); };
process.once = (...a) => { counts.listeners++; return origOnce(...a); };
process.addListener = (...a) => { counts.listeners++; return origAddL(...a); };
process.stdout.write = (...a) => { counts.stdout++; return origOut(...a); };
process.stderr.write = (...a) => { counts.stderr++; return origErr(...a); };
const preKeys = new Set(Object.getOwnPropertyNames(globalThis));
const preHandles = process._getActiveHandles().length;
const preReqs = process._getActiveRequests().length;
origOn('unhandledRejection', () => { counts.rejections++; });
origOn('uncaughtException', () => { counts.exceptions++; });
await import(pathToFileURL(process.argv[1]).href);
await new Promise((r) => origST(r, 10));
const addedKeys = Object.getOwnPropertyNames(globalThis).filter((k) => !preKeys.has(k));
origOut(JSON.stringify({
  counts,
  addedKeys,
  handleDelta: process._getActiveHandles().length - preHandles,
  reqDelta: process._getActiveRequests().length - preReqs,
}));
`;
  for (const file of files) {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe, path.join(nativeDir, file)], {
      encoding: 'utf8',
      timeout: 10000,
    });
    const res = JSON.parse(out.trim());
    assert.deepEqual(res.counts, { timers: 0, listeners: 0, fetch: 0, console: 0, stdout: 0, stderr: 0, rejections: 0, exceptions: 0 }, file);
    assert.deepEqual(res.addedKeys, [], file);
    assert.equal(res.handleDelta, 0, file);
    assert.equal(res.reqDelta, 0, file);
  }
});

test('native/platform and native/replacement mirror pairs match byte-for-byte', () => {
  const platRoot = path.join(ROOT, 'native/platform');
  const replRoot = path.join(ROOT, 'native/replacement');
  const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  const replFiles = walk(replRoot, () => true).map((p) => path.relative(replRoot, p).split(path.sep).join('/'));
  let checked = 0;
  for (const rf of replFiles) {
    let mapped = null;
    if (rf.startsWith('clientAudio/src/')) mapped = rf.slice('clientAudio/src/'.length);
    else if (rf.startsWith('clientGraphics/src/')) mapped = 'engine/client/library/' + rf;
    if (!mapped) continue;
    const pf = path.join(platRoot, mapped);
    const rp = path.join(replRoot, rf);
    assert.ok(!fs.lstatSync(pf).isSymbolicLink(), `symlink in platform: ${mapped}`);
    assert.ok(!fs.lstatSync(rp).isSymbolicLink(), `symlink in replacement: ${rf}`);
    assert.equal(sha(pf), sha(rp), `mirror drift: ${mapped}`);
    checked++;
  }
  assert.equal(checked, 21);
});

test('public/viewport.js guards async placement rejections', async () => {
  // Verify viewport.js guards per-prop placement promises.
  const vpSrc = fs.readFileSync(path.join(ROOT, 'public/viewport.js'), 'utf8');
  assert.match(vpSrc, /return item;\s*\}\)\.catch\(\(\)=>undefined\)\);/);
});
