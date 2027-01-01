import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const VALID_TEST_ISOLATION = new Set(['process', 'none']);
const NODE_VALUE_FLAGS = new Set([
  '--test-isolation',
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--input-type',
  '--import',
  '--loader',
  '--require',
  '--conditions',
  '-e',
  '--eval',
]);
const BAD_SHELL_RE = /(?:&&|\|\||[|;])\s*$|^\s*(?:&&|\|\||[|;])/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function findDuplicateObjectKeys(rawText) {
  const duplicates = [];
  const stack = [];
  let i = 0;

  while (i < rawText.length) {
    const ch = rawText[i];
    if (ch === '"') {
      const start = i++;
      while (i < rawText.length) {
        if (rawText[i] === '\\') {
          i += 2;
          continue;
        }
        if (rawText[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      const token = rawText.slice(start, i);
      let j = i;
      while (j < rawText.length && /\s/.test(rawText[j])) j++;
      if (rawText[j] === ':' && stack.length > 0 && stack[stack.length - 1].kind === 'object') {
        const key = JSON.parse(token);
        const frame = stack[stack.length - 1];
        if (frame.keys.has(key)) duplicates.push(`${frame.path}${key}`);
        frame.keys.add(key);
        frame.lastKey = key;
      }
      continue;
    }
    if (ch === '{') {
      const parent = stack[stack.length - 1];
      const path = parent && parent.kind === 'object' && parent.lastKey ? `${parent.path}${parent.lastKey}.` : '';
      stack.push({ kind: 'object', keys: new Set(), lastKey: null, path });
    } else if (ch === '[') {
      stack.push({ kind: 'array' });
    } else if (ch === '}' || ch === ']') {
      stack.pop();
    }
    i++;
  }

  return duplicates;
}

function tokenizeCommand(command) {
  const tokens = [];
  let current = '';
  let quote = null;
  let inToken = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        current += command[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
    } else {
      current += ch;
      inToken = true;
    }
  }
  if (quote) return { tokens: [], error: `unmatched quote (${quote})` };
  if (inToken) tokens.push(current);
  return { tokens, error: null };
}

function globToRegExp(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

function resolveInsideRepo(rootDir, relPath) {
  if (!relPath || isAbsolute(relPath)) return null;
  const target = resolve(rootDir, relPath);
  const rel = relative(rootDir, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return target;
}

function validateFlagToken(token, seen, scope, errors) {
  if (token === '-' || token === '--') {
    errors.push(`${scope}: bare/broken flag '${token}'`);
    return null;
  }
  if (token.startsWith('--')) {
    const eq = token.indexOf('=');
    const name = eq === -1 ? token : token.slice(0, eq);
    const value = eq === -1 ? null : token.slice(eq + 1);
    if (!/^--[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(name)) {
      errors.push(`${scope}: malformed flag '${token}'`);
      return null;
    }
    if (eq !== -1 && value.length === 0) {
      errors.push(`${scope}: flag '${name}' has empty value`);
    }
    if (seen.has(name)) {
      errors.push(`${scope}: duplicate flag '${name}'`);
    }
    seen.add(name);
    return { name, value, hasEq: eq !== -1 };
  }
  if (token.startsWith('-')) {
    if (!/^-[a-zA-Z0-9]+$/.test(token)) {
      errors.push(`${scope}: malformed short flag '${token}'`);
      return null;
    }
    if (seen.has(token)) {
      errors.push(`${scope}: duplicate flag '${token}'`);
    }
    seen.add(token);
    return { name: token, value: null, hasEq: false };
  }
  return null;
}

function validatePackageSchema(rootDir) {
  const pkgPath = join(rootDir, 'package.json');
  const errors = [];
  if (!existsSync(pkgPath)) return { pkg: null, errors: ['missing package.json'] };

  const rawText = utf8Fatal.decode(readFileSync(pkgPath));
  if (rawText.trim().length === 0) return { pkg: null, errors: ['package.json is empty'] };

  let pkg;
  try {
    pkg = JSON.parse(rawText);
  } catch (err) {
    return { pkg: null, errors: [`invalid JSON: ${err.message}`] };
  }
  if (!isPlainObject(pkg)) return { pkg: null, errors: ['package.json root must be an object'] };

  for (const dup of findDuplicateObjectKeys(rawText)) {
    errors.push(`duplicate JSON key '${dup}'`);
  }
  if (typeof pkg.name !== 'string' || pkg.name.trim().length === 0) {
    errors.push('name must be a non-empty string');
  }
  if (typeof pkg.version !== 'string' || !SEMVER_RE.test(pkg.version)) {
    errors.push(`version must be valid semver, got '${String(pkg.version)}'`);
  }
  if (typeof pkg.private !== 'boolean') {
    errors.push('private must be a boolean');
  }
  if (pkg.type !== 'module') {
    errors.push(`type must be 'module', got '${String(pkg.type)}'`);
  }
  if (!isPlainObject(pkg.engines) || typeof pkg.engines.node !== 'string' || pkg.engines.node.trim().length === 0) {
    errors.push('engines.node must be a non-empty string');
  }
  if (pkg.config !== undefined) {
    if (!isPlainObject(pkg.config)) {
      errors.push('config must be an object');
    } else if (
      pkg.config.webPort !== undefined &&
      (!Number.isInteger(pkg.config.webPort) || pkg.config.webPort < 1 || pkg.config.webPort > 65535)
    ) {
      errors.push(`config.webPort must be an integer in 1..65535, got '${String(pkg.config.webPort)}'`);
    }
  }
  if (!isPlainObject(pkg.scripts) || Object.keys(pkg.scripts).length === 0) {
    errors.push('scripts must be a non-empty object');
  } else {
    for (const [name, value] of Object.entries(pkg.scripts)) {
      if (name.trim().length === 0 || name !== name.trim()) {
        errors.push(`invalid script name '${name}'`);
      }
      if (typeof value !== 'string' || value.trim().length === 0) {
        errors.push(`scripts.${name} must be a non-empty string`);
      } else if (value !== value.trim()) {
        errors.push(`scripts.${name} has leading or trailing whitespace`);
      }
    }
  }
  if (pkg.dependencies !== undefined) {
    if (!isPlainObject(pkg.dependencies)) {
      errors.push('dependencies must be an object');
    } else {
      for (const [dep, ver] of Object.entries(pkg.dependencies)) {
        if (typeof ver !== 'string' || ver.trim().length === 0) {
          errors.push(`dependencies.${dep} must be a non-empty string`);
        }
      }
    }
  }

  return { pkg, errors };
}

function validatePackageScripts(rootDir, pkg) {
  const errors = [];
  const verifiedTargets = [];
  const scripts = isPlainObject(pkg?.scripts) ? pkg.scripts : {};

  for (const [name, command] of Object.entries(scripts)) {
    const scope = `scripts.${name}`;
    if (typeof command !== 'string' || command.trim().length === 0) continue;
    if (BAD_SHELL_RE.test(command)) {
      errors.push(`${scope}: dangling shell operator in '${command}'`);
      continue;
    }

    const { tokens, error } = tokenizeCommand(command);
    if (error) {
      errors.push(`${scope}: ${error}`);
      continue;
    }
    if (tokens.length === 0 || tokens[0] !== 'node') {
      errors.push(`${scope}: expected 'node' entry point, got '${tokens[0] ?? ''}'`);
      continue;
    }

    const nodeFlags = new Set();
    let idx = 1;
    let usesInlineEval = false;
    while (idx < tokens.length && tokens[idx].startsWith('-')) {
      const parsed = validateFlagToken(tokens[idx], nodeFlags, scope, errors);
      if (parsed?.name === '-e' || parsed?.name === '--eval') usesInlineEval = true;
      if (parsed?.name === '--test-isolation') {
        const mode = parsed.hasEq ? parsed.value : tokens[idx + 1];
        if (!mode || !VALID_TEST_ISOLATION.has(mode)) {
          errors.push(`${scope}: invalid --test-isolation value '${mode ?? ''}'`);
        }
      }
      if (parsed && !parsed.hasEq && NODE_VALUE_FLAGS.has(parsed.name)) idx++;
      idx++;
    }

    if (usesInlineEval) continue;
    if (idx >= tokens.length) {
      errors.push(`${scope}: missing target file after 'node'`);
      continue;
    }

    const targetToken = tokens[idx++];
    const isTestRunner = nodeFlags.has('--test');
    let targetSource = null;

    if (/[*?]/.test(targetToken)) {
      if (!isTestRunner) {
        errors.push(`${scope}: unexpected glob target '${targetToken}' without --test`);
        continue;
      }
      const dirRel = dirname(targetToken);
      const basePattern = targetToken.slice(dirRel === '.' ? 0 : dirRel.length + 1);
      const absDir = resolveInsideRepo(rootDir, dirRel === '.' ? '' : dirRel);
      const resolvedDir = absDir ?? (dirRel === '.' ? rootDir : null);
      if (!resolvedDir || !existsSync(resolvedDir) || !statSync(resolvedDir).isDirectory()) {
        errors.push(`${scope}: target directory missing for glob '${targetToken}'`);
        continue;
      }
      const re = globToRegExp(basePattern);
      const matches = readdirSync(resolvedDir).filter((entry) => re.test(entry));
      if (matches.length === 0) {
        errors.push(`${scope}: glob '${targetToken}' matches no files`);
        continue;
      }
      verifiedTargets.push({ name, target: targetToken, matches: matches.length });
    } else {
      const absTarget = resolveInsideRepo(rootDir, targetToken);
      if (!absTarget) {
        errors.push(`${scope}: target '${targetToken}' escapes repository root`);
        continue;
      }
      if (!existsSync(absTarget) || !statSync(absTarget).isFile()) {
        errors.push(`${scope}: missing target file '${targetToken}'`);
        continue;
      }
      targetSource = utf8Fatal.decode(readFileSync(absTarget));
      verifiedTargets.push({ name, target: targetToken, matches: 1 });
    }

    const scriptFlags = new Set();
    for (let j = idx; j < tokens.length; j++) {
      const token = tokens[j];
      if (!token.startsWith('-')) continue;
      const parsed = validateFlagToken(token, scriptFlags, scope, errors);
      if (parsed && targetSource !== null && !targetSource.includes(parsed.name)) {
        errors.push(`${scope}: target '${targetToken}' does not reference flag '${parsed.name}'`);
      }
    }
  }

  return { errors, verifiedTargets };
}

function collectDocumentationTexts(rootDir) {
  const docs = [];
  for (const name of ['README.md', 'native/README.md', 'native/graphics/webgl/README.md']) {
    const file = join(rootDir, name);
    if (existsSync(file)) docs.push({ path: name, text: utf8Fatal.decode(readFileSync(file)) });
  }
  const docsDir = join(rootDir, 'docs');
  if (existsSync(docsDir) && statSync(docsDir).isDirectory()) {
    for (const entry of readdirSync(docsDir, { recursive: true }).sort()) {
      if (!entry.endsWith('.md')) continue;
      docs.push({
        path: `docs/${entry}`,
        text: utf8Fatal.decode(readFileSync(join(docsDir, entry))),
      });
    }
  }
  return docs;
}

function validateToolsWiring(rootDir, pkg) {
  const toolsDir = join(rootDir, 'tools');
  const errors = [];
  const report = [];
  if (!existsSync(toolsDir) || !statSync(toolsDir).isDirectory()) {
    return { errors: ['missing tools/ directory'], report };
  }

  const scriptEntries = Object.entries(isPlainObject(pkg?.scripts) ? pkg.scripts : {});
  const docs = collectDocumentationTexts(rootDir);
  // Internal entry points and imported helpers are verified here, outside the client guide.
  const internal = new Map([
    ['flywheel-eval.mjs', ['flywheel-ship.mjs', "'tools/flywheel-eval.mjs'"]],
    ['flywheel-ship.mjs', ['flywheel-ship.mjs', 'Publishing from a nested Web Client directory is disabled.']],
    ['flywheel-doctor.mjs', ['flywheel-doctor.mjs', 'flywheel:doctor:']],
    ['flywheel-summary.mjs', ['flywheel-summary.mjs', 'Usage: node tools/flywheel-summary.mjs']],
    ['flywheel-activity.mjs', ['flywheel-activity.mjs', 'Usage: node tools/flywheel-activity.mjs']],
    ['activity-graphic.mjs', ['flywheel-activity.mjs', "'./activity-graphic.mjs'"]],
    ['flywheel-remotes.mjs', ['flywheel-eval.mjs', "'./flywheel-remotes.mjs'"]],
  ]);
  const tools = readdirSync(toolsDir).filter((name) => name.endsWith('.mjs')).sort();

  if (tools.length === 0) return { errors: ['no tools/*.mjs files found'], report };

  for (const file of tools) {
    const relPath = `tools/${file}`;
    const wiredBy = scriptEntries
      .filter(([, cmd]) => typeof cmd === 'string' && cmd.includes(relPath))
      .map(([key]) => key);
    const documentedIn = docs
      .filter((doc) => doc.text.includes(file))
      .map((doc) => doc.path);
    if (internal.has(file)) {
      const [owner, reference] = internal.get(file);
      const ownerPath = join(toolsDir, owner);
      if (existsSync(ownerPath) && readFileSync(ownerPath, 'utf8').includes(reference)) {
        wiredBy.push(owner);
      }
    }
    const isWired = wiredBy.length > 0;
    const isDocumented = documentedIn.length > 0;
    report.push({ file: relPath, wiredBy, documentedIn });
    if (!isWired && !isDocumented) {
      errors.push(`${relPath}: neither wired in package.json scripts nor documented in docs/*.md or README.md`);
    }
  }

  return { errors, report };
}

test('package.json is valid UTF-8, schema-compliant, and has no duplicate keys', () => {
  const { pkg, errors } = validatePackageSchema(repoRoot);
  assert.deepEqual(errors, [], `package.json schema errors:\n${errors.join('\n')}`);
  assert.ok(pkg);
  assert.ok(Object.keys(pkg.scripts).length >= 1);
  assert.equal(pkg.scripts.test, 'node --test --import ./test/real-tmpdir.mjs --test-isolation=process --test-concurrency=6 test/*.test.js');
});

test('every package.json script resolves to an existing file with clean flags', () => {
  const { pkg, errors: schemaErrors } = validatePackageSchema(repoRoot);
  assert.deepEqual(schemaErrors, []);
  const { errors, verifiedTargets } = validatePackageScripts(repoRoot, pkg);
  assert.deepEqual(errors, [], `package.json script errors:\n${errors.join('\n')}`);
  assert.equal(verifiedTargets.length, Object.keys(pkg.scripts).length);

  const testEntry = verifiedTargets.find((entry) => entry.name === 'test');
  assert.ok(testEntry && testEntry.matches > 0, 'test script glob must match test files');
});

test('each script has an npm alias, an internal entry point or a guide entry', () => {
  const { pkg, errors: schemaErrors } = validatePackageSchema(repoRoot);
  assert.deepEqual(schemaErrors, []);
  const { errors, report } = validateToolsWiring(repoRoot, pkg);
  assert.deepEqual(errors, [], `tools wiring/doc errors:\n${errors.join('\n')}`);
  assert.ok(report.length >= 1);
  assert.ok(report.some((entry) => entry.wiredBy.length > 0), 'expected wired tools/*.mjs scripts');
});

test('self-test catches invalid schema, missing targets, bad flags, and orphan tools', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swg-pkg-scripts-test-'));
  try {
    mkdirSync(join(dir, 'tools'), { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'server.js'), 'console.log(process.argv.includes("--example"));\n');
    writeFileSync(join(dir, 'tools', 'wired.mjs'), 'console.log(process.argv.includes("--strict"));\n');
    writeFileSync(join(dir, 'tools', 'documented.mjs'), 'export const ok = true;\n');
    writeFileSync(join(dir, 'tools', 'orphan.mjs'), 'export const orphan = true;\n');
    writeFileSync(join(dir, 'docs', 'TOOLS.md'), 'See `tools/documented.mjs`.\n');

    writeFileSync(
      join(dir, 'package.json'),
      `{
  "name": "probe",
  "version": "not-semver",
  "private": true,
  "type": "commonjs",
  "engines": { "node": "" },
  "scripts": {
    "a": "node server.js --example --example",
    "a": "node server.js --example",
    "missing": "node tools/does-not-exist.mjs",
    "brokenFlag": "node tools/wired.mjs --strict= --unknown-flag",
    "dangling": "node server.js &&",
    "unquoted": "node server.js --example 'oops"
  }
}`,
    );

    const schema = validatePackageSchema(dir);
    assert.ok(schema.errors.some((e) => e.includes('duplicate JSON key')));
    assert.ok(schema.errors.some((e) => e.includes('version must be valid semver')));
    assert.ok(schema.errors.some((e) => e.includes("type must be 'module'")));
    assert.ok(schema.errors.some((e) => e.includes('engines.node')));

    const scriptsRes = validatePackageScripts(dir, {
      scripts: {
        dup: 'node server.js --example --example',
        missing: 'node tools/does-not-exist.mjs',
        brokenFlag: 'node tools/wired.mjs --strict= --unknown-flag',
        dangling: 'node server.js &&',
        unquoted: "node server.js --example 'oops",
      },
    });
    assert.ok(scriptsRes.errors.some((e) => e.includes("duplicate flag '--example'")));
    assert.ok(scriptsRes.errors.some((e) => e.includes("missing target file 'tools/does-not-exist.mjs'")));
    assert.ok(scriptsRes.errors.some((e) => e.includes("flag '--strict' has empty value")));
    assert.ok(scriptsRes.errors.some((e) => e.includes("does not reference flag '--unknown-flag'")));
    assert.ok(scriptsRes.errors.some((e) => e.includes('dangling shell operator')));
    assert.ok(scriptsRes.errors.some((e) => e.includes('unmatched quote')));

    const wiringRes = validateToolsWiring(dir, {
      scripts: { wired: 'node tools/wired.mjs --strict' },
    });
    assert.equal(wiringRes.errors.length, 1);
    assert.ok(wiringRes.errors[0].includes('tools/orphan.mjs'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
