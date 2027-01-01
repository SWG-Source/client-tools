import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

const importFromRepo = (rel) => import(pathToFileURL(join(repoRoot, rel)).href);
const readUtf8 = (rel) => utf8Fatal.decode(readFileSync(join(repoRoot, rel)));

function walkPublicAssets(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) walkPublicAssets(abs, out);
    else if (/\.(js|mjs|html|css|svg)$/.test(entry.name)) out.push(abs);
  }
  return out;
}

function makeFakeEl(tag = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  const classSet = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    textContent: '',
    title: '',
    className: '',
    type: '',
    tabIndex: 0,
    scrollTop: 0,
    offsetWidth: 120,
    offsetHeight: 80,
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
    },
    children: [],
    classList: {
      add: (...c) => c.forEach((x) => classSet.add(x)),
      remove: (...c) => c.forEach((x) => classSet.delete(x)),
      toggle: (c, force) => {
        const on = force === undefined ? !classSet.has(c) : Boolean(force);
        if (on) classSet.add(c); else classSet.delete(c);
        return on;
      },
      contains: (c) => classSet.has(c),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k); },
    removeAttribute(k) { attrs.delete(k); },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      opts?.signal?.addEventListener('abort', () => {
        const arr = listeners.get(type);
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      }, { once: true });
    },
    dispatchEvent(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    focus() {},
    scrollIntoView() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains(node) { return this === node || this.children.some((c) => c.contains?.(node)); },
  };
  return el;
}

function withFakeDom(fn) {
  const saved = ['document', 'window', 'innerWidth', 'innerHeight']
    .map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const elements = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const add = (map, type, fn2, opts) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn2);
    opts?.signal?.addEventListener('abort', () => {
      const arr = map.get(type);
      const i = arr.indexOf(fn2);
      if (i >= 0) arr.splice(i, 1);
    }, { once: true });
  };
  const doc = {
    activeElement: null,
    pointerLockElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeFakeEl('div', id));
      return elements.get(id);
    },
    createElement(tag) { return makeFakeEl(tag); },
    createElementNS(_ns, tag) { return makeFakeEl(tag); },
    addEventListener(type, fn2, opts) { add(docListeners, type, fn2, opts); },
    dispatchEvent(type, event = {}) {
      for (const fn2 of [...(docListeners.get(type) || [])]) fn2(event);
    },
  };
  const win = {
    addEventListener(type, fn2, opts) { add(winListeners, type, fn2, opts); },
    dispatchEvent(type, event = {}) {
      for (const fn2 of [...(winListeners.get(type) || [])]) fn2(event);
    },
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.innerWidth = 1280;
  globalThis.innerHeight = 720;
  return Promise.resolve()
    .then(() => fn(doc, win))
    .finally(() => {
      for (const [k, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete globalThis[k];
      }
    });
}

test('public/ assets contain zero unsafe DOM/code sinks or inline HTML handlers', () => {
  const files = walkPublicAssets(join(repoRoot, 'public')).sort();
  assert.ok(files.length > 0);
  const sinkRe = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|document\.writeln|createContextualFragment|DOMParser|srcdoc|eval\s*\(|new\s+Function)\b/;
  const strTimerRe = /\b(setTimeout|setInterval)\s*\(\s*['"`]/;
  const failures = [];
  for (const abs of files) {
    const rel = relative(repoRoot, abs);
    const lines = utf8Fatal.decode(readFileSync(abs)).split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (sinkRe.test(lines[i])) failures.push(`${rel}:${i + 1}: unsafe sink`);
      if (strTimerRe.test(lines[i])) failures.push(`${rel}:${i + 1}: string timer`);
      if (rel.endsWith('.html')) {
        if (/\bon[a-z]+\s*=/i.test(lines[i])) failures.push(`${rel}:${i + 1}: inline event handler`);
        if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(lines[i])) failures.push(`${rel}:${i + 1}: inline script tag`);
        if (/\bstyle\s*=/i.test(lines[i])) failures.push(`${rel}:${i + 1}: inline style attribute`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('radial.js sanitizes icon symbols, guards glyphs prototype keys, and tolerates missing entries', async () => {
  const { icon, radial } = await importFromRepo('public/radial.js');
  await withFakeDom((doc) => {
    const bad = icon('more" onclick="x');
    assert.equal(bad.children[0].getAttribute('href'), '#more');
    const good = icon('console-icon');
    assert.equal(good.children[0].getAttribute('href'), '#console-icon');

    const menu = radial({
      ui: (el, type, fn) => el.addEventListener(type, fn),
      dispatch: () => {},
    });
    menu.show({ name: 'Console' }, { x: 100, y: 100 });
    assert.doesNotThrow(() => {
      menu.update({ status: 'live' }, false);
    });
    menu.update({
      status: 'live',
      menu: 1,
      entries: [
        { item: 1, parent: 0, action: 'toString', label: 'Bad1' },
        { item: 2, parent: 0, action: 'constructor', label: 'Bad2' },
        { item: 3, parent: 0, action: '__proto__', label: 'Bad3' },
      ],
    }, false);
    const items = doc.getElementById('radial-items').children;
    for (let i = 0; i < 3; i += 1) {
      const useEl = items[i].children[0].children[0];
      assert.equal(useEl.getAttribute('href'), '#more');
    }
  });
});

test('preview-dialogues.js rejects prototype keys for row/index lookups and non-string callsigns', async () => {
  const { previewDialogues } = await importFromRepo('public/preview-dialogues.js');
  const events = [];
  const act = previewDialogues((ev) => events.push(ev));

  act({ kind: 'use' }, 'Terminal');
  let panel = events.at(-1);
  assert.throws(
    () => act({ token: panel.token, row: 'toString' }),
    /invalidResponse/,
  );
  assert.throws(
    () => act({ token: panel.token, row: 'constructor' }),
    /invalidResponse/,
  );

  // Move to input step and reject non-string values cleanly.
  act({ token: panel.token, row: 0 });
  panel = events.at(-1);
  assert.throws(() => act({ token: panel.token, value: 12345 }), /callsign/);
  assert.throws(() => act({ token: panel.token, value: null }), /callsign/);

  // Close and start conversation, rejecting prototype choice index.
  act({ token: panel.token, kind: 'dismissPage' });
  act({ kind: 'converse', id: 'watch', life: 1 }, 'Guard');
  panel = events.at(-1);
  assert.throws(
    () => act({ token: panel.token, kind: 'respond', index: 'toString' }),
    /invalidResponse/,
  );
});

test('conversation.js tolerates missing prompt on final bubble and clears expiry on abort', async () => {
  const { conversationBubbles } = await importFromRepo('public/conversation.js');
  await withFakeDom(() => {
    const controller = new AbortController();
    const ui = conversationBubbles({
      signal: controller.signal,
      reply: () => {},
      end: () => {},
      leaveRange: () => {},
    });
    assert.doesNotThrow(() => {
      ui.show({
        speaker: { id: 'npc1', life: 1 },
        title: 'Guard',
        prompt: undefined,
        choices: [],
        final: true,
        waiting: false,
      });
    });
    assert.doesNotThrow(() => controller.abort());
  });
});

test('controls.js handles non-Element event targets without throwing on keydown/focusin', async () => {
  const { bindControls } = await importFromRepo('public/controls.js');
  await withFakeDom((doc, win) => {
    const controller = new AbortController();
    const canvas = makeFakeEl('canvas', 'stage-canvas');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    bindControls({
      ui: (el, type, fn, cap) => el.addEventListener(type, fn, { signal: controller.signal, capture: cap }),
      canvas,
      keys: new Set(),
      targeting: { open: false, escape: () => false, dismiss: () => {}, cycle: () => {}, names: () => {}, examine: () => {}, menu: () => {}, selectAt: () => {} },
      ready: () => true,
      switchCamera: () => {},
      turn: () => {},
      zoom: () => {},
      stop: () => {},
    });
    assert.doesNotThrow(() => {
      win.dispatchEvent('keydown', {
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        code: 'KeyV',
        target: {},
        preventDefault() {},
      });
      win.dispatchEvent('keydown', {
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        code: 'Tab',
        target: {},
        preventDefault() {},
      });
      doc.dispatchEvent('focusin', { target: {} });
    });
    controller.abort();
  });
});

test('targeting.js guards non-array result.entries', () => {
  const src = readUtf8('public/targeting.js');
  assert.match(src, /Array\.isArray\(result\?\.entries\)/);
});

test('package.json scripts exist, pass hygiene, and contain no unexpected shell wrappers', () => {
  const raw = readUtf8('package.json');
  const pkg = JSON.parse(raw);
  assert.equal(typeof pkg.scripts, 'object');
  for (const [name, cmd] of Object.entries(pkg.scripts)) {
    assert.equal(typeof cmd, 'string', `script ${name}`);
    if (cmd.startsWith('node --test ')) {
      assert.match(cmd, /test\/\*\.test\.js$/);
      continue;
    }
    const m = /^node\s+([^\s]+)(?:\s|$)/.exec(cmd);
    if (m) {
      assert.ok(existsSync(join(repoRoot, m[1])), `script ${name} target missing: ${m[1]}`);
    }
  }
});

test('docs/*.md and README.md have zero broken decoded relative links and zero leaked paths/emails/secrets', () => {
  const mdFiles = [
    'README.md',
    ...readdirSync(join(repoRoot, 'docs')).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/${f}`),
  ];
  const leakRes = [
    /\/home\//,
    /\/mnt\//,
    /\/tmp\//,
    /\/Users\//,
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
    /\bghp_/,
    /\bgithub_pat_/,
    /\bsk-/,
    /\bAKIA/,
  ];
  const failures = [];
  for (const rel of mdFiles) {
    const abs = join(repoRoot, rel);
    const lines = readUtf8(rel).split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const re of leakRes) {
        if (re.test(line)) failures.push(`${rel}:${i + 1}: matched ${re}`);
      }
      if (/^\s*(`{3,}|~{3,})/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const stripped = line.replace(/`[^`]*`/g, '');
      const re = /\[[^\]]*\]\(([^)]+)\)/g;
      let m;
      while ((m = re.exec(stripped)) !== null) {
        const raw = m[1].trim().split(/\s+/)[0];
        if (!raw || raw.startsWith('#') || /^(?:https?:|mailto:|data:)/.test(raw)) continue;
        const decoded = decodeURIComponent(raw.split('#', 1)[0]);
        const target = resolve(dirname(abs), decoded);
        const relOut = relative(repoRoot, target);
        if (relOut.startsWith('..') || isAbsolute(relOut) || !existsSync(target)) {
          failures.push(`${rel}:${i + 1}: broken link ${raw}`);
        }
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('the guide covers gateway routes and keeps internal publishing tools out of client instructions', () => {
  const nativeApp = readUtf8('lib/native-app.js');
  const ownBlock = /const\s+OWN\s*=\s*new\s+Map\(\s*\[([\s\S]*?)\]\s*\)\s*;/.exec(nativeApp);
  assert.ok(ownBlock);
  const ownRoutes = [...ownBlock[1].matchAll(/\[\s*'([^']+)'\s*,\s*\[/g)].map((m) => `/native/${m[1]}`);
  const secDoc = readUtf8('docs/SECURITY-ISOLATION.md');
  assert.ok(secDoc.includes(`reserves ${ownRoutes.length} routes`), `SECURITY-ISOLATION.md OWN count mismatch (expected ${ownRoutes.length})`);
  for (const r of ownRoutes) {
    assert.ok(secDoc.includes(`\`${r}\``), `SECURITY-ISOLATION.md missing OWN route ${r}`);
  }

  const cliRef = readUtf8('docs/TOOLS-CLI-REFERENCE.md');
  const pkg = JSON.parse(readUtf8('package.json'));
  const concurrency = pkg.scripts.test.match(/--test-concurrency=\d+/)?.[0];
  assert.ok(concurrency);
  for (const name of ['README.md', 'native/README.md', 'native/HELD.md', 'native/graphics/webgl/README.md',
    ...readdirSync(join(repoRoot, 'docs'), { recursive: true }).filter(f => f.endsWith('.md')).map(f => `docs/${f}`)]) {
    assert.doesNotMatch(readUtf8(name), /flywheel|activity-graphic\.mjs/i, name);
  }
  assert.ok(cliRef.includes('npm run native:diag'));
  assert.match(readUtf8('tools/flywheel-eval.mjs'), /const TEST_CONCURRENCY = 12;/);

  const archDoc = readUtf8('docs/ARCHITECTURE-64BIT.md');
  assert.doesNotMatch(archDoc, /Run all `304`/);

  const tbDoc = readUtf8('docs/TESTING-AND-BENCH.md');
  assert.ok(tbDoc.includes(concurrency));
  assert.doesNotMatch(tbDoc, /\b312\b|\ball 304\b/);
});
