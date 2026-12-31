import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  attachParityShortcuts,
  resolveParityShortcut,
} from '../public/parity-shortcuts.js';
import { createParityShell } from '../public/parity-shell.js';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';
import {
  SYNTAX_TARGETS,
  checkOriginRemote,
  checkSyntax,
} from '../tools/flywheel-doctor.mjs';
import { buildoutAreas, buildoutNodes } from '../lib/buildout.js';
import { loadTerrain } from '../lib/terrain/index.js';
import { loadSurface } from '../lib/terrain/surface.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SHIP_SCRIPT = join(REPO_ROOT, 'tools', 'flywheel-ship.mjs');

const VALID_FORK = 'https://git.invalid/Archive-Team/sample-project.git';
const UPSTREAM_ORIGIN = 'https://git.invalid/Central/sample-project.git';

function createMockDom() {
  let activeElement = null;
  let totalListeners = 0;

  class MockElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this.textContent = '';
      this.className = '';
      this.id = '';
      this.type = '';
      this.value = '';
      this.hidden = false;
      this.isContentEditable = false;
      this.focused = 0;
    }

    get firstChild() {
      return this.children.length > 0 ? this.children[0] : null;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attrs.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'value') this.value = str;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }

    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    removeAttribute(name) {
      this.attrs.delete(name);
    }

    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    replaceChildren(...nodes) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    addEventListener(type, fn) {
      let list = this.listeners.get(type);
      if (!list) {
        list = [];
        this.listeners.set(type, list);
      }
      list.push(fn);
      totalListeners += 1;
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) {
        list.splice(idx, 1);
        totalListeners -= 1;
      }
    }

    dispatchEvent(event) {
      const evt = {
        type: event.type,
        key: event.key,
        code: event.code,
        repeat: Boolean(event.repeat),
        ctrlKey: Boolean(event.ctrlKey),
        altKey: Boolean(event.altKey),
        metaKey: Boolean(event.metaKey),
        shiftKey: Boolean(event.shiftKey),
        isComposing: Boolean(event.isComposing),
        defaultPrevented: Boolean(event.defaultPrevented),
        target: event.target ?? this,
        composedPath: event.composedPath,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      let node = this;
      while (node) {
        const list = node.listeners.get(evt.type);
        if (list) {
          for (const fn of [...list]) fn(evt);
        }
        node = node.parentNode;
      }
      return evt;
    }

    focus() {
      this.focused += 1;
      activeElement = this;
    }

    queryAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.children) child.queryAll(predicate, out);
      return out;
    }
  }

  const doc = {
    body: null,
    createElement(tag) {
      return new MockElement(tag);
    },
    get activeElement() {
      return activeElement;
    },
    set activeElement(el) {
      activeElement = el;
    },
    get totalListeners() {
      return totalListeners;
    },
  };

  doc.body = new MockElement('body');
  const container = new MockElement('div');
  doc.body.appendChild(container);
  return { doc, container, MockElement };
}

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

// ---------------------------------------------------------------------------
// RT-17-06: Shortcuts Shift handling, IME/textbox/Shadow DOM, shell Escape
// ---------------------------------------------------------------------------
test('RT-17-06: parity-shortcuts rejects Shift on bare bindings and suppresses IME/textbox/Shadow DOM', () => {
  // Bare letter matches without Shift, must NOT match with Shift unless explicitly bound.
  assert.equal(resolveParityShortcut({ key: 'c' })?.tierId, 4);
  assert.equal(resolveParityShortcut({ key: 'C', shiftKey: true }), null);
  assert.equal(resolveParityShortcut({ key: 'i', shiftKey: true }), null);
  assert.equal(resolveParityShortcut({ key: 'k', shiftKey: true }), null);

  // Explicit Shift binding still works.
  const custom = { 'Shift+C': { action: 'toggle', label: 'Shift Toggle' } };
  assert.equal(resolveParityShortcut({ key: 'C', shiftKey: true }, custom)?.action, 'toggle');
  assert.equal(resolveParityShortcut({ key: 'c' }, custom), null);

  // IME composition suppression.
  assert.equal(resolveParityShortcut({ key: 'c', isComposing: true }), null);

  // role="textbox" suppression (direct and ancestor).
  assert.equal(
    resolveParityShortcut({ key: 'c', target: { tagName: 'DIV', getAttribute: (n) => (n === 'role' ? 'textbox' : null) } }),
    null,
  );
  assert.equal(
    resolveParityShortcut({
      key: 'c',
      target: { tagName: 'SPAN', parentNode: { tagName: 'DIV', role: 'textbox' } },
    }),
    null,
  );

  // Shadow DOM composedPath() editable suppression.
  const shadowInput = { tagName: 'INPUT' };
  const shadowHost = { tagName: 'MY-WIDGET' };
  assert.equal(
    resolveParityShortcut({
      key: 'c',
      target: shadowHost,
      composedPath: () => [shadowInput, shadowHost],
    }),
    null,
  );

  // attachParityShortcuts also suppresses composedPath & isComposing.
  const { doc, container } = createMockDom();
  const shell = createParityShell(container, { document: doc, open: false });
  const target = {
    listeners: [],
    addEventListener(t, fn) { this.listeners.push([t, fn]); },
    removeEventListener() {},
  };
  const shortcuts = attachParityShortcuts(target, shell, { document: doc });
  assert.equal(shortcuts.isSuppressed({ key: 'C', shiftKey: true }), true);
  assert.equal(shortcuts.isSuppressed({ key: 'c', isComposing: true }), true);
  assert.equal(shortcuts.isSuppressed({ key: 'c', target: shadowHost, composedPath: () => [shadowInput, shadowHost] }), true);
  assert.equal(shortcuts.isSuppressed({ key: 'c', target: { tagName: 'DIV', role: 'textbox' } }), true);
  shortcuts.destroy();
  shell.destroy();
});

test('RT-17-06: parity-shell ignores Escape from editable targets in tablist and root handlers', () => {
  const { doc, container, MockElement } = createMockDom();
  const shell = createParityShell(container, { document: doc, open: true });
  const [tablist] = shell.el.queryAll((el) => el.getAttribute('role') === 'tablist');
  const [panel] = shell.el.queryAll((el) => el.getAttribute('role') === 'tabpanel');

  // Escape inside <input> inside tablist must NOT close shell.
  const tabInput = new MockElement('input');
  tablist.appendChild(tabInput);
  tabInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(shell.isOpen(), true);
  tablist.removeChild(tabInput);

  // Escape inside <input> inside panel must NOT close shell.
  const panelInput = new MockElement('input');
  panel.appendChild(panelInput);
  panelInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(shell.isOpen(), true);

  // Escape inside role="textbox" or composing must NOT close shell.
  const textbox = new MockElement('div');
  textbox.setAttribute('role', 'textbox');
  panel.appendChild(textbox);
  textbox.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(shell.isOpen(), true);

  panel.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: true });
  assert.equal(shell.isOpen(), true);

  // Escape from Shadow DOM input via composedPath() must NOT close shell.
  panel.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    target: panel,
    composedPath: () => [panelInput, panel, shell.el],
  });
  assert.equal(shell.isOpen(), true);

  // Escape from non-editable node inside panel still closes shell.
  const btn = new MockElement('button');
  panel.appendChild(btn);
  btn.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(shell.isOpen(), false);

  shell.destroy();
});

// ---------------------------------------------------------------------------
// RT-17-07: Orchestrator stats format & clearing stale children on re-register
// ---------------------------------------------------------------------------
test('RT-17-07: parity-shell renders orchestrator stats and clears leftover DOM on tier re-registration', () => {
  const { doc, container } = createMockDom();
  const shell = createParityShell(container, { document: doc, open: true });
  const [statusEl] = shell.el.queryAll((el) => el.className === 'parity-shell-status');

  // Orchestrator snapshot format
  shell.updateFromSession({
    stats: { packetsIngested: 12, messagesIngested: 5, totalErrors: 2 },
  });
  assert.equal(statusEl.textContent, 'rx 17 · ok 15 · err 2');

  // Legacy ParityWorldSession snapshot format still works
  shell.updateFromSession({
    stats: { received: 9, handled: 8, errors: 1 },
  });
  assert.equal(statusEl.textContent, 'rx 9 · ok 8 · err 1');

  // Nested session.stats fallback
  shell.updateFromSession({
    session: { stats: { received: 4, handled: 4, errors: 0 } },
  });
  assert.equal(statusEl.textContent, 'rx 4 · ok 4 · err 0');

  // Re-registering tier with a leaky destroy() clears previous children
  shell.registerTier(0, (panelEl) => {
    const stale = doc.createElement('span');
    stale.className = 'stale-child';
    stale.textContent = 'old';
    panelEl.appendChild(stale);
    return { destroy() {} };
  });
  const [panel0] = shell.el.queryAll((el) => el.getAttribute('data-tier-id') === '0' && el.getAttribute('role') === 'tabpanel');
  assert.equal(panel0.children.length, 1);

  shell.registerTier(0, (panelEl) => {
    const fresh = doc.createElement('span');
    fresh.className = 'fresh-child';
    fresh.textContent = 'new';
    panelEl.appendChild(fresh);
    return { destroy() {} };
  });
  assert.equal(panel0.children.length, 1);
  assert.equal(panel0.children[0].className, 'fresh-child');

  shell.destroy();
});

// ---------------------------------------------------------------------------
// RT-25-01: Git url.*.insteadOf / pushInsteadOf targeting protected origin
// ---------------------------------------------------------------------------
test('RT-25-01: flywheel guards reject url.*.insteadOf and pushInsteadOf targeting protected origin URL', (t) => {
  const dir = makeTempDir(t, 'swg-rt2501-');
  const repo = join(dir, 'repo');
  const emptyCfg = join(dir, 'empty.gitconfig');
  mkdirSync(repo, { recursive: true });
  writeFileSync(emptyCfg, '', 'utf8');
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
    CUDA_VISIBLE_DEVICES: '',
    HIP_VISIBLE_DEVICES: '',
    LIBGL_ALWAYS_SOFTWARE: '1',
    __GLX_VENDOR_LIBRARY_NAME: 'mesa',
  };
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env });

  writeRel(repo, 'README.md', 'seed\n');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  copyFileSync(SHIP_SCRIPT, join(repo, 'tools', 'flywheel-ship.mjs'));
  git('init', '-q', '-b', 'dev-build');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('add', '-A');
  git('commit', '-q', '-m', 'seed');
  git('remote', 'add', 'origin', UPSTREAM_ORIGIN);
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', VALID_FORK);

  // Target origin URL via pushInsteadOf (base points at protected origin).
  git('config', `url.${UPSTREAM_ORIGIN}.pushInsteadOf`, VALID_FORK);
  assert.equal(runGateRemotes(repo).ok, false);
  assert.equal(checkOriginRemote(repo).ok, false);
  const ship1 = spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs')], { cwd: repo, encoding: 'utf8', env });
  assert.notEqual(ship1.status, 0);
  assert.match(ship1.stderr, /ABORT:/);
  assert.doesNotMatch(ship1.stderr, /central/i);

  // Explicit fork pushurl bypass attempt: pushInsteadOf targeting origin is still blocked by rewrite guard.
  git('remote', 'set-url', '--push', 'fork', VALID_FORK);
  assert.equal(runGateRemotes(repo).ok, false);
  assert.equal(checkOriginRemote(repo).ok, false);
  const ship1b = spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs')], { cwd: repo, encoding: 'utf8', env });
  assert.notEqual(ship1b.status, 0);
  assert.match(ship1b.stderr, /git url rewrite targets protected origin URL/);
  assert.doesNotMatch(ship1b.stderr, /central/i);

  // Reset and test insteadOf rewriting protected origin prefix to another host.
  git('config', '--unset-all', `url.${UPSTREAM_ORIGIN}.pushInsteadOf`);
  git('config', 'url.https://evil.example/.insteadOf', 'https://git.invalid/Central/');
  assert.equal(runGateRemotes(repo).ok, false);
  assert.equal(checkOriginRemote(repo).ok, false);
  const ship2 = spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs')], { cwd: repo, encoding: 'utf8', env });
  assert.notEqual(ship2.status, 0);
  assert.match(ship2.stderr, /git url rewrite targets protected origin URL/);
  assert.doesNotMatch(ship2.stderr, /evil\.example|central/i);
});

// ---------------------------------------------------------------------------
// RT-25-02: buildout path traversal validation
// ---------------------------------------------------------------------------
test('RT-25-02: buildoutAreas and buildoutNodes reject unsafe scene and areaName values', () => {
  const calls = [];
  const read = (path) => {
    calls.push(path);
    return undefined;
  };
  const badNames = ['../secret', '..\\secret', 'a/b', 'a\\b', 'tatooine\0evil', '.', '..', 'bad..name', 'has space', ''];

  for (const bad of badNames) {
    assert.deepEqual(buildoutAreas(read, bad), []);
    assert.deepEqual(
      buildoutNodes(read, bad, { areaName: 'ok_area', areaIndex: 0, rect: [0, 0], sharedBaseId: -30000n }, () => 'tpl'),
      [],
    );
    assert.deepEqual(
      buildoutNodes(read, 'tatooine', { areaName: bad, areaIndex: 0, rect: [0, 0], sharedBaseId: -30000n }, () => 'tpl'),
      [],
    );
  }
  assert.equal(calls.length, 0, 'read() must never be invoked for unsafe scene or areaName');
});

// ---------------------------------------------------------------------------
// RT-25-03: flywheel-doctor recursive syntax checking including public/*.js
// ---------------------------------------------------------------------------
test('RT-25-03: flywheel-doctor checkSyntax scans lib/terrain, lib/parity, and public recursively', async (t) => {
  assert.ok(
    SYNTAX_TARGETS.some((entry) => entry.dir === 'public' && entry.ext === '.js'),
    'SYNTAX_TARGETS must include public/*.js',
  );

  const root = makeTempDir(t, 'swg-rt2503-');
  // Match the project's module scope so Node 24 checks .js fixtures as ES modules.
  writeRel(root, 'package.json', '{"type":"module"}\n');
  writeRel(root, 'tools/ok.mjs', 'export const a = 1;\n');
  writeRel(root, 'lib/ok.js', 'export const b = 2;\n');
  writeRel(root, 'lib/terrain/bad-terrain.js', 'export const broken = (\n');
  writeRel(root, 'lib/parity/bad-parity.js', 'function oops { return 1; }\n');
  writeRel(root, 'public/bad-client.js', 'const x = ;;;\n');
  writeRel(root, 'public/native/ok.mjs', 'export const c = 3;\n');

  const res = await checkSyntax(root);
  assert.equal(res.ok, false);
  const failedFiles = res.failures.map((f) => f.file).sort();
  assert.deepEqual(failedFiles, [
    'lib/parity/bad-parity.js',
    'lib/terrain/bad-terrain.js',
    'public/bad-client.js',
  ]);
});

// ---------------------------------------------------------------------------
// RT-25-04: loadSurface clamps tx/tz >= 0 on float32 chunk boundary
// ---------------------------------------------------------------------------
test('RT-25-04: loadSurface clamps negative tx/tz to 0 at float32 chunk boundary', async () => {
  function iffChunk(tag, ...parts) {
    const data = Buffer.concat(parts);
    const head = Buffer.alloc(8);
    head.write(tag, 0, 'latin1');
    head.writeUInt32BE(data.length, 4);
    return Buffer.concat([head, data]);
  }
  const iffForm = (tag, ...kids) => {
    const body = Buffer.concat([Buffer.from(tag, 'latin1'), ...kids]);
    const head = Buffer.alloc(8);
    head.write('FORM', 0, 'latin1');
    head.writeUInt32BE(body.length, 4);
    return Buffer.concat([head, body]);
  };
  const i32 = (...v) => Buffer.concat(v.map((n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; }));
  const f32 = (...v) => Buffer.concat(v.map((n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; }));
  const str = (s) => Buffer.from(s + '\0', 'latin1');
  const ihdr = (name) => iffForm('IHDR', iffForm('0001', iffChunk('DATA', i32(1), str(name))));
  const shader = (id) => iffForm('ASCN', iffForm('0001', ihdr('s'), iffChunk('DATA', i32(id, 0), f32(0))));
  const layer = (...items) => iffForm('LAYR', iffForm('0003', ihdr('l'), iffChunk('ADTA', i32(0, 0, 0), str('')), ...items));
  const stage = (tag, p) => iffForm('TXM ', iffForm('0001', iffChunk('DATA', Buffer.from(tag)), iffChunk('NAME', str(p))));
  const family = (id, stem) => iffChunk('SFAM', i32(id), str(stem), str(''), Buffer.alloc(3), f32(2, 1), i32(1), str(stem), f32(1));

  const path = 'terrain/boundary.trn';
  const tgen = iffForm('TGEN', iffForm('0000', iffForm('SGRP', iffForm('0006', family(1, 'base'))),
    iffForm('MGRP', iffForm('0000')), iffForm('MGRP', iffForm('0000')), iffForm('LYRS', layer(shader(1)))));
  const dds = Buffer.alloc(144);
  dds.write('DDS ');
  dds.writeUInt32LE(124, 4);
  dds.writeUInt32LE(4, 12);
  dds.writeUInt32LE(4, 16);
  const files = new Map([
    [path, iffForm('PTAT', iffForm('0015', iffChunk('DATA', str('boundary'), f32(16384, 8), i32(2, 0), f32(0)), tgen))],
    ['shader/base.sht', iffForm('SSHT', stage('NIAM', 'texture/base.dds'))],
    ['texture/base.dds', dds],
  ]);
  const assets = { file: (k) => files.get(k), register: () => 'asset1' };
  const terrain = await loadTerrain(assets.file, path);
  const surface = loadSurface(assets, path, terrain);

  // x = 7.9999998 yields Math.fround(7.9999998 / 8) === 1 -> cx = 1, x - cx*w < 0.
  assert.equal(terrain.chunkIndex(7.9999998), 1);
  const mat = surface.at(7.9999998, 7.9999998);
  assert.ok(mat, 'surface.at() must not return undefined on chunk boundary rounding');
  assert.equal(mat.family, 1);
});
