// Row 5b (FILES-07, FILES-19): wire #files modal <dialog> into public/native/index.html
// and public/native/boot.mjs without adding any overlay over #canvas during normal play,
// lazy-loading profile-import.mjs and user-files.mjs only when location.hash === '#files'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import * as bootMod from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const { boot } = bootMod;

test('FILES-07/19: public/native/index.html defines closed #files dialog outside #stage with zero CSP/a11y violations', () => {
  const html = readFileSync('public/native/index.html', 'utf8');
  assert.match(html, /<dialog\s+id="files"\s+aria-labelledby="files-title"\s+aria-describedby="files-note">/);
  assert.ok(!/<dialog[^>]*id="files"[^>]*\bopen\b/.test(html), '#files dialog must start closed');
  const stageEnd = html.indexOf('</div>');
  const filesStart = html.indexOf('<dialog id="files"');
  assert.ok(stageEnd > 0 && filesStart > stageEnd, '#files dialog must live outside #stage');
  for (const id of ['profile-import-input', 'profile-import-apply', 'user-files-host', 'files-continue', 'files-note']) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.doesNotMatch(html, /<form\b|\bstyle=|\bon[a-z]+=/i);
  assert.equal((html.match(/tabindex/g) || []).length, 1);
});

function makeStubEl(tag = 'div', id = '') {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    textContent: '',
    innerHTML: '',
    value: '',
    disabled: false,
    hidden: false,
    files: [],
    returnValue: '',
    children,
    className: '',
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    dataset: {},
    setAttribute() {},
    getAttribute: () => null,
    appendChild(child) { children.push(child); child.parentNode = el; return child; },
    append(...nodes) { for (const n of nodes) el.appendChild(n); },
    replaceChildren(...nodes) { children.length = 0; for (const n of nodes) if (typeof n === 'object') el.appendChild(n); },
    remove() { if (el.parentNode) { const idx = el.parentNode.children.indexOf(el); if (idx >= 0) el.parentNode.children.splice(idx, 1); } },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) { const arr = listeners.get(type); if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); } },
    dispatch(type) { for (const fn of [...(listeners.get(type) || [])]) fn({ type, target: el }); },
    focus() {},
    click() { el.onclick?.(); },
  };
  return el;
}

async function runBoot(t, { hash = '', withUserFs = true, onFilesOpen } = {}) {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot']
    .map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });

  const calls = { written: new Map(), flushed: 0, focusCanvas: 0, dynamicModules: [], callMain: 0 };
  const entry = `files-fixture-${Math.random().toString(36).slice(2)}.mjs`;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      const source = `
        export default options => ({
          options,
          FS: {
            analyzePath(p) { return { exists: globalThis.__testFilesWritten.has(p) }; },
            stat(p) { return { size: globalThis.__testFilesWritten.get(p).byteLength, mtime: new Date(1000) }; },
            mkdir() {},
            mkdirTree() {},
            utime() {},
            writeFile(p, bytes) { globalThis.__testFilesWritten.set(p, new Uint8Array(bytes)); },
            readFile(p) { return globalThis.__testFilesWritten.get(p) ?? new Uint8Array(0); },
            chdir() {},
          },
          ${withUserFs ? `SWGUSERFS: {
            mounts: [{ mountpoint: '/swg' }],
            attach: async () => ({ mode: 'idbfs' }),
            flush: () => { globalThis.__testFilesFlushed(); },
            list: () => [...globalThis.__testFilesWritten.keys()].filter(k => k.startsWith('/swg/')).map(k => ({ path: k.slice(5), size: globalThis.__testFilesWritten.get(k).byteLength, mtimeMs: 1000 })),
            readFile: (rel) => globalThis.__testFilesWritten.get('/swg/' + rel) ?? null,
          },` : ''}
          callMain() { globalThis.__testCallMain(); },
        });
      `;
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());
  globalThis.__testFilesWritten = calls.written;
  globalThis.__testFilesFlushed = () => { calls.flushed++; };
  globalThis.__testCallMain = () => { calls.callMain++; };
  t.after(() => {
    delete globalThis.__testFilesWritten;
    delete globalThis.__testFilesFlushed;
    delete globalThis.__testCallMain;
  });

  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'info', () => {});

  const els = new Map([
    ['canvas', Object.assign(makeStubEl('canvas', 'canvas'), { focus() { calls.focusCanvas++; } })],
    ['draw', makeStubEl('canvas', 'draw')],
    ['status', makeStubEl('p', 'status')],
    ['files', Object.assign(makeStubEl('dialog', 'files'), {
      showModal() {
        this.open = true;
        if (onFilesOpen) onFilesOpen({ els, done: () => this.close('done'), calls });
        else this.close('done');
      },
      close(val = '') {
        this.open = false;
        this.returnValue = val;
        this.dispatch('close');
      },
    })],
    ['profile-import-input', makeStubEl('input', 'profile-import-input')],
    ['profile-import-apply', makeStubEl('button', 'profile-import-apply')],
    ['files-note', makeStubEl('p', 'files-note')],
    ['user-files-host', makeStubEl('div', 'user-files-host')],
    ['files-continue', makeStubEl('button', 'files-continue')],
  ]);

  const doc = {
    location: { hash },
    getElementById: id => els.get(id) ?? null,
    createElement: tag => makeStubEl(tag),
  };
  const config = {
    ready: true,
    entry,
    present: 'canvas',
    bootId: 'b'.repeat(32),
    edition: 'historical',
    cfgs: [],
    args: ['--'],
    profileNamespace: 'swg-v1-historical-123456789abc',
  };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json(config));
  t.after(() => fetchMock.mock.restore());
  await boot(doc);
  return { els, calls };
}

test('FILES-07/19: normal launch does not open #files', async (t) => {
  let opened = false;
  await runBoot(t, { hash: '', onFilesOpen: () => { opened = true; } });
  assert.equal(opened, false);
});

test('FILES-07/19: #files launch imports via Module.FS, flushes SWGUSERFS, refreshes user-files view, and closes cleanly', async (t) => {
  let doneAfterImport;
  const { els, calls } = await runBoot(t, {
    hash: '#files',
    onFilesOpen: ({ els, done, calls }) => {
      assert.ok(els.get('user-files-host').children.length > 0, 'user-files view must mount inside #user-files-host');
      const input = els.get('profile-import-input');
      const apply = els.get('profile-import-apply');
      input.files = [{
        webkitRelativePath: 'backup/profiles/char1/ui_layout.uis',
        size: 5,
        lastModified: 2000,
        async arrayBuffer() { return new Uint8Array([1, 2, 3, 4, 5]).buffer; },
      }];
      input.onchange();
      assert.equal(apply.disabled, false);
      assert.match(els.get('files-note').textContent, /Ready to import 1 file/);
      doneAfterImport = Promise.resolve(apply.onclick()).then(() => {
        assert.equal(calls.written.has('/swg/profiles/char1/ui_layout.uis'), true);
        assert.equal(calls.flushed, 1);
        assert.match(els.get('files-note').textContent, /Imported 1 file.*5 B/);
        done();
      });
    },
  });
  await doneAfterImport;
  assert.equal(els.get('files').open, false);
  assert.equal(els.get('user-files-host').children.length, 0, 'view.destroy() must detach on close');
  assert.equal(calls.callMain, 1);
});

test('FILES-07/19: #files without SWGUSERFS.attach disables import controls without throwing', async (t) => {
  const { els } = await runBoot(t, {
    hash: '#files',
    withUserFs: false,
    onFilesOpen: ({ els, done, calls }) => {
      assert.equal(els.get('profile-import-input').disabled, true);
      assert.equal(els.get('profile-import-apply').disabled, true);
      assert.match(els.get('files-note').textContent, /unavailable/i);
      done();
    },
  });
  assert.equal(els.get('files').open, false);
});

test('MAC review 6: the dialog closing during an import (a second Escape) waits for the whole import before the game starts', async (t) => {
  let release;
  const gate = new Promise(r => { release = r; });
  let callMainAtClose = -1, writtenAtClose = -1;
  const files = Array.from({ length: 3 }, (_, i) => ({
    webkitRelativePath: `backup/profiles/char1/f${i}.txt`,
    size: 1,
    lastModified: 2000,
    async arrayBuffer() { if (i === 1) await gate; return new Uint8Array([i]).buffer; },
  }));
  const run = runBoot(t, {
    hash: '#files',
    onFilesOpen: ({ els, done, calls }) => {
      const input = els.get('profile-import-input');
      input.files = files;
      input.onchange();
      els.get('profile-import-apply').onclick();
      // Chromium closes a modal <dialog> on a second Escape even if cancel is prevented.
      setTimeout(() => {
        done();
        callMainAtClose = calls.callMain;
        writtenAtClose = calls.written.size;
        setTimeout(release, 30);
      }, 10);
    },
  });
  const { calls } = await run;
  assert.equal(callMainAtClose, 0, 'the game did not start while the import was running');
  assert.ok(writtenAtClose < 3, 'the dialog closed mid-import');
  assert.equal(calls.written.size, 3, 'every file of the import was written before the game started');
  assert.equal(calls.callMain, 1);
});
