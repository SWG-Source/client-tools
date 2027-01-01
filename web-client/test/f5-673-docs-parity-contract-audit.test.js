import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PARITY_CM_CODEC_CODES,
  PARITY_CM_OVERLAPS,
  PARITY_OBJECT_TAGS,
  PARITY_WIRE_MESSAGE_NAMES,
  PARITY_WIRE_OVERLAPS,
  UI_MEDIATOR_MODEL_NAMES,
  getParityCoverageSummary,
  getParityWireOwner,
} from '../lib/parity/index.js';
import {
  buildAllScenarios,
  buildTradeScenario,
  runScenarioRoundTrip,
} from '../lib/parity/protocol-simulator.js';
import {
  BRIDGE_STORE_NAMES,
  BRIDGE_SUPPORTED_MESSAGE_NAMES,
  BRIDGE_SUPPORTED_OPCODES,
  ParityWorldSession,
} from '../lib/parity/world-bridge.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const readUtf8 = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');

test('native HTTP/WS and security docs stay aligned with lib/native-app.js and lib/udp-relay.js', () => {
  const nativeApp = readUtf8('lib/native-app.js');
  const udpRelay = readUtf8('lib/udp-relay.js');
  const apiDoc = readUtf8('docs/NATIVE-HTTP-API.md');
  const secDoc = readUtf8('docs/SECURITY-ISOLATION.md');
  const archDoc = readUtf8('docs/ARCHITECTURE-64BIT.md');

  // lib/native-app.js contracts reflected across docs.
  assert.match(nativeApp, /return json\(409,\s*\{\s*error:\s*'changed'\s*\}\);/);
  assert.match(apiDoc, /`GET \/native\/<app-file>` \| `200`, `403`, `404`, `405`, `409`/);
  assert.match(apiDoc, /409 \{ "error": "changed" \}/);
  assert.match(archDoc, /`409` `\{ error: 'changed' \}`/);

  assert.match(nativeApp, /error === 'noCatalog' \? 503 : 409/);
  assert.match(archDoc, /returns `503` when `indices\.json` is absent/);

  assert.match(nativeApp, /\.\.\.\(commit && launch\.memory64 && \{ memory64: true \}\)/);
  assert.match(apiDoc, /\| `memory64` \| optional `true` \|/);

  // lib/udp-relay.js contracts reflected in NATIVE-HTTP-API.md and SECURITY-ISOLATION.md.
  assert.match(udpRelay, /400:\s*'Bad Request'[\s\S]*?403:\s*'Forbidden'[\s\S]*?404:\s*'Not Found'/);
  assert.match(udpRelay, /const MAX_FRAGMENTS = 128;/);
  assert.match(udpRelay, /if \(hasDuplicateHost\(req\)\) return reject\(400\);/);
  assert.match(udpRelay, /req\.headers\['sec-websocket-version'\] !== '13'/);
  assert.match(udpRelay, /const WS_KEY_RE = \/\^\[A-Za-z0-9\+\/\]\{21\}\[AQgw\]==\$\/;/);

  assert.match(apiDoc, /`400 Bad Request`, `403 Forbidden`, `404 Not Found`/);
  assert.doesNotMatch(apiDoc, /literal `Forbidden` reason phrase/);
  assert.match(apiDoc, /`> 128` fragments/);
  assert.match(apiDoc, /duplicate raw `Host` header fields fail with `400`/i);
  assert.match(apiDoc, /`Sec-WebSocket-Version: 13`/);
  assert.match(secDoc, /MAX_FRAGMENTS = 128/);
  assert.match(secDoc, /no duplicate raw `Host` header field \(else `400`\)/);
  assert.match(secDoc, /`sec-websocket-version: 13`/);
});

test('host/PackageClient.ps1 explicit list and folder sweep cover all static runtime imports', () => {
  const ps1 = readUtf8('host/PackageClient.ps1');
  const explicitBlock = /foreach \(\$name in @\(([\s\S]*?)\)\)/.exec(ps1)?.[1] ?? '';
  const explicitFiles = [...explicitBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(explicitFiles.length > 0, 'Expected explicit file list in PackageClient.ps1');

  for (const rel of explicitFiles) {
    assert.ok(existsSync(join(REPO_ROOT, rel)), `PackageClient.ps1 references missing file: ${rel}`);
  }

  const packagedSet = new Set(explicitFiles);
  const packagedDirs = new Set(['lib', 'lib/parity', 'lib/terrain', 'public', 'public/native']);
  const allowedExts = new Set(['.js', '.mjs', '.css', '.html', '.png', '.svg']);
  const isPackaged = (rel) => {
    if (packagedSet.has(rel)) return true;
    const dir = dirname(rel).replaceAll('\\', '/');
    return packagedDirs.has(dir) && allowedExts.has(extname(rel));
  };

  const visited = new Set();
  const missing = [];
  const walk = (rel) => {
    if (visited.has(rel)) return;
    visited.add(rel);
    const abs = join(REPO_ROOT, rel);
    if (!existsSync(abs)) return;
    const src = readUtf8(rel);
    for (const m of src.matchAll(/(?:from|import\s*\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(dirname(abs), m[1]);
      const relTarget = relative(REPO_ROOT, target).replaceAll('\\', '/');
      if (!isPackaged(relTarget)) missing.push(`${rel} -> ${relTarget}`);
      if (!relTarget.startsWith('node_modules/')) walk(relTarget);
    }
  };

  for (const entry of ['server.js', 'check.js', 'tools/extra-library.mjs']) {
    walk(entry);
  }
  assert.deepEqual(missing, [], `Unpackaged static runtime imports: ${JSON.stringify(missing)}`);
});

test('protocol dispatcher counts agree with the exported codecs and overlap lists', async () => {
  const indexSrc = readUtf8('lib/parity/index.js');
  const cov = getParityCoverageSummary();

  assert.equal(cov.wireMessages, PARITY_WIRE_MESSAGE_NAMES.length);
  assert.equal(cov.wireOverlapsResolved, PARITY_WIRE_OVERLAPS.length);
  assert.equal(cov.controllerCodecs, PARITY_CM_CODEC_CODES.length);
  assert.equal(cov.controllerOverlapsResolved, PARITY_CM_OVERLAPS.length);
  assert.equal(cov.objectTags, PARITY_OBJECT_TAGS.length);
  assert.equal(cov.uiMediatorModels, UI_MEDIATOR_MODEL_NAMES.length);

  assert.match(indexSrc, new RegExp(`${cov.wireMessages} unique opcodes, ${cov.wireOverlapsResolved} resolved overlaps`));
  assert.match(indexSrc, new RegExp(`${cov.controllerCodecs} unique CM_\\* codes, ${cov.controllerOverlapsResolved} resolved overlaps`));
  assert.match(indexSrc, new RegExp(`${cov.objectTags} implemented object tags`));
  assert.match(indexSrc, new RegExp(`${cov.uiMediatorModels} SwgCui\\* state models`));

  assert.equal(cov.wireOverlapsResolved, 22);
  assert.equal(cov.controllerOverlapsResolved, 3);

  // Every exported UI mediator class matches UI_MEDIATOR_MODEL_NAMES.
  const uiClasses = [];
  for (const rel of [
    '../lib/parity/ui-mediators.js',
    '../lib/parity/ui-mediators-wave2.js',
    '../lib/parity/ui-mediators-space-custom.js',
    '../lib/parity/ui-mediators-tier6.js',
  ]) {
    const mod = await import(rel);
    for (const [name, val] of Object.entries(mod)) {
      if (typeof val === 'function' && /^class\s/.test(Function.prototype.toString.call(val))) {
        uiClasses.push(name);
      }
    }
  }
  assert.deepEqual([...uiClasses].sort(), [...UI_MEDIATOR_MODEL_NAMES].sort());

  // BuffBuilder* are explicitly skipped from standalone wire dispatch.
  assert.equal(getParityWireOwner('BuffBuilderStartMessage'), null);
  assert.equal(getParityWireOwner('BuffBuilderChangeMessage'), null);
});

test('protocol-simulator and world-bridge cross-contracts stay aligned', () => {
  const wireSet = new Set(PARITY_WIRE_MESSAGE_NAMES);
  const nonWireAllowed = new Set(['BaselinesMessage', 'DeltasMessage', 'ObjControllerMessage']);

  for (const name of BRIDGE_SUPPORTED_MESSAGE_NAMES) {
    assert.ok(wireSet.has(name) || nonWireAllowed.has(name), `world-bridge references unknown wire message: ${name}`);
  }
  assert.equal(BRIDGE_SUPPORTED_OPCODES.length, BRIDGE_SUPPORTED_MESSAGE_NAMES.length);
  assert.equal(BRIDGE_STORE_NAMES.length, 15);

  const scenarios = [...buildAllScenarios(), buildTradeScenario({ abort: true })];
  for (const scenario of scenarios) {
    const rt = runScenarioRoundTrip(scenario);
    assert.equal(rt.failed, 0, `${scenario.name} round-trip failed: ${JSON.stringify(rt.errors)}`);

    const session = new ParityWorldSession({
      trade: { selfId: '3000001' },
      combatSpam: { playerId: '4000001' },
    });
    for (const pkt of scenario.packets) {
      const res = session.ingestRaw(pkt.bytes);
      assert.equal(typeof res.ok, 'boolean');
      // Only the mixed-direction trade commit trace omits a second AcceptTransactionMessage.
      if (scenario.name !== 'trade') {
        assert.equal(res.ok, true, `${scenario.name}:${pkt.name} errored: ${res.error}`);
      }
    }
    assert.equal(Object.keys(session.getSnapshot().stores).length, BRIDGE_STORE_NAMES.length);
  }
});

test('docs/*.md internal anchors, npm run scripts, and tools matrix stay consistent', () => {
  const docsDir = join(REPO_ROOT, 'docs');
  const docFiles = readdirSync(docsDir).filter((f) => f.endsWith('.md')).sort();
  const slugify = (heading) => heading
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');

  const anchors = new Map();
  for (const f of docFiles) {
    const set = new Set();
    let inFence = false;
    for (const line of readUtf8(`docs/${f}`).split('\n')) {
      if (/^```/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const m = /^#{1,6}\s+(.+)$/.exec(line);
      if (m) set.add(slugify(m[1]));
    }
    anchors.set(f, set);
  }

  const pkg = JSON.parse(readUtf8('package.json'));
  const pkgScripts = new Set(Object.keys(pkg.scripts));
  const brokenAnchors = [];
  const unknownScripts = [];

  for (const f of docFiles) {
    const txt = readUtf8(`docs/${f}`);
    let inFence = false;
    for (const [i, line] of txt.split('\n').entries()) {
      if (/^```/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      for (const m of line.matchAll(/\[[^\]]+\]\(([^)#]*)(#[^)]+)\)/g)) {
        const targetFile = m[1] || f;
        const hash = m[2].slice(1);
        if (targetFile.includes('/') || targetFile.startsWith('http')) continue;
        if (!anchors.get(targetFile)?.has(hash)) {
          brokenAnchors.push(`${f}:${i + 1} -> ${targetFile}#${hash}`);
        }
      }
    }
    for (const m of txt.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) {
      if (!pkgScripts.has(m[1])) unknownScripts.push(`${f}: npm run ${m[1]}`);
    }
  }

  assert.deepEqual(brokenAnchors, []);
  assert.deepEqual(unknownScripts, []);

  // Account for every tool, including repository-only helpers deliberately
  // excluded from the client guide. A new script must be classified here or documented.
  const publishing = {
    flywheel: 'flywheel-eval.mjs',
    'flywheel:doctor': 'flywheel-doctor.mjs',
    'flywheel:summary': 'flywheel-summary.mjs',
    'flywheel:ship': 'flywheel-ship.mjs',
  };
  const internal = [...Object.values(publishing), 'flywheel-remotes.mjs', 'flywheel-activity.mjs', 'activity-graphic.mjs'];
  for (const [alias, file] of Object.entries(publishing)) {
    assert.equal(pkg.scripts[alias], undefined);
    assert.ok(!Object.values(pkg.scripts).some(command => command.includes(`tools/${file}`)));
  }
  const toolsRef = readUtf8('docs/TOOLS-CLI-REFERENCE.md');
  const actualTools = readdirSync(join(REPO_ROOT, 'tools')).filter((f) => f.endsWith('.mjs')).sort();
  const matrixTools = [...new Set(
    [...toolsRef.matchAll(/^\| `(tools\/[^`]+)` \|/gm)].map((m) => m[1].slice('tools/'.length)),
  )].sort();
  assert.deepEqual([...matrixTools, ...internal].sort(), actualTools);

  const matrixAliases = [...toolsRef.matchAll(/^\| `tools\/[^`]+` \| `npm run ([^`]+)`/gm)]
    .map((m) => m[1].split(' ')[0])
    .sort();
  const pkgToolAliases = Object.entries(pkg.scripts)
    .filter(([, cmd]) => cmd.includes('tools/'))
    .map(([name]) => name)
    .sort();
  assert.deepEqual(matrixAliases, pkgToolAliases);
});
