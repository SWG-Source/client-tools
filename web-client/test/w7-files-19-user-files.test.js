import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  USER_FILES_MOUNT,
  USER_FILE_CATEGORIES,
  USER_FILE_CATEGORY_LABELS,
  normalizeUserFilePath,
  toAbsoluteUserFilePath,
  isSafeUserFilePath,
  categorizeUserFile,
  mimeTypeForUserFile,
  sanitizeDownloadName,
  toSafeBytes,
  listUserFiles,
  groupUserFiles,
  previewUserFile,
  readUserFilePreview,
  downloadUserFileBytes,
  downloadUserFile,
  createUserFilesView,
} from '../public/native/user-files.mjs';

const MODULE_PATH = fileURLToPath(new URL('../public/native/user-files.mjs', import.meta.url));

function makeFakeElement(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    type: '',
    textContent: '',
    href: '',
    download: '',
    rel: '',
    hidden: false,
    disabled: false,
    style: {},
    children: [],
    parentNode: null,
    setAttribute(name, value) { attrs.set(String(name), String(value)); },
    getAttribute(name) { return attrs.has(String(name)) ? attrs.get(String(name)) : null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return type ? (listeners.get(type)?.size ?? 0) : [...listeners.values()].reduce((s, set) => s + set.size, 0);
    },
    dispatchEvent(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn({ type, target: el });
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) {
        el.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    replaceChildren(...next) {
      for (const old of el.children) old.parentNode = null;
      el.children = [];
      for (const node of next) el.appendChild(node);
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    click() {
      el.clicked = (el.clicked ?? 0) + 1;
      el.dispatchEvent('click');
    },
    get firstChild() {
      return el.children[0] ?? null;
    },
    queryAll(predicate, out = []) {
      if (predicate(el)) out.push(el);
      for (const child of el.children) child.queryAll(predicate, out);
      return out;
    },
  };
  return el;
}

function makeFakeDom() {
  const created = [];
  const revoked = [];
  const clicks = [];
  const blobs = [];
  const doc = {
    body: {
      children: [],
      appendChild() {
        throw new Error('must not append overlay elements to document.body');
      },
    },
    createElement(tag) {
      const el = makeFakeElement(tag);
      const origClick = el.click.bind(el);
      el.click = () => {
        if (el.tagName === 'A') {
          clicks.push({
            href: el.href,
            download: el.download,
            rel: el.rel,
            hidden: el.hidden,
            display: el.style?.display ?? '',
            parentNode: el.parentNode,
          });
        }
        origClick();
      };
      created.push(el);
      return el;
    },
  };
  const url = {
    createObjectURL(blob) {
      const id = `blob:userfiles/${blobs.length}`;
      blobs.push({ id, blob });
      return id;
    },
    revokeObjectURL(id) {
      revoked.push(id);
    },
  };
  class FakeBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = options?.type ?? '';
      this.size = parts.reduce((sum, p) => sum + p.byteLength, 0);
    }
  }
  return { doc, url, Blob: FakeBlob, created, revoked, clicks, blobs };
}

function makeFakeUserFs(files) {
  const calls = { list: [], readFile: [] };
  const map = new Map();
  for (const [path, data, mtime = 1700000000000] of files) {
    const bytes = data instanceof Uint8Array || ArrayBuffer.isView(data)
      ? data
      : new TextEncoder().encode(String(data));
    map.set(path.toLowerCase(), { path, bytes, size: bytes.byteLength, mtime });
  }
  const userFs = {
    list(prefix = '', state) {
      calls.list.push({ prefix, state });
      const lower = String(prefix).toLowerCase();
      const out = [];
      for (const entry of map.values()) {
        if (entry.path.toLowerCase().startsWith(lower)) {
          out.push({ path: entry.path, size: entry.size, mtime: entry.mtime });
        }
      }
      return out;
    },
    readFile(path, state) {
      calls.readFile.push({ path, state });
      const entry = map.get(String(path).toLowerCase());
      if (!entry) throw new Error(`ENOENT: ${path}`);
      return entry.bytes;
    },
  };
  return { userFs, calls, map };
}

function makeDetachedBuffer() {
  const buf = new ArrayBuffer(8);
  const view = new Uint8Array(buf);
  view.set([1, 2, 3, 4, 5, 6, 7, 8]);
  buf.transfer();
  return { buf, view };
}

test('browser-purity static guard: zero node imports, Buffer, or unsafe DOM sinks', () => {
  const src = readFileSync(MODULE_PATH, 'utf8');
  assert.doesNotMatch(src, /from\s+['"]node:/);
  assert.doesNotMatch(src, /require\s*\(/);
  assert.doesNotMatch(src, /\bBuffer\s*[.(]/);
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new\s+Function\b/);
});

test('normalizeUserFilePath enforces strict /swg containment', () => {
  assert.equal(USER_FILES_MOUNT, '/swg');
  assert.equal(normalizeUserFilePath('screenshots/shot_01.jpg'), 'screenshots/shot_01.jpg');
  assert.equal(normalizeUserFilePath('./profiles/acct/galaxy/123_chatlog.txt'), 'profiles/acct/galaxy/123_chatlog.txt');
  assert.equal(normalizeUserFilePath('/swg/profiles/acct/galaxy/123_chatlog.txt'), 'profiles/acct/galaxy/123_chatlog.txt');
  assert.equal(normalizeUserFilePath('/SWG/export//report.html'), 'export/report.html');
  assert.equal(toAbsoluteUserFilePath('notes.txt'), '/swg/notes.txt');
  assert.equal(isSafeUserFilePath('/swg/options.cfg'), true);

  for (const bad of [
    '',
    null,
    undefined,
    123,
    '/',
    '/swg',
    '/swg/',
    '/swg2/secret.txt',
    '/etc/passwd',
    '//swg/options.cfg',
    '../options.cfg',
    'profiles/../../etc/passwd',
    '/swg/screenshots/../options.cfg',
    'screenshots/a..b.jpg',
    'profiles\\acct\\chat.txt',
    'C:\\Windows\\system32\\cmd.exe',
    'options.cfg\0.txt',
    'options.cfg\n',
    '   ',
    '.',
    './',
  ]) {
    assert.equal(normalizeUserFilePath(bad), null, String(bad));
    assert.equal(isSafeUserFilePath(bad), false, String(bad));
    assert.equal(toAbsoluteUserFilePath(bad), null, String(bad));
  }
});

test('categorizeUserFile classifies every category accurately', () => {
  assert.deepEqual(USER_FILE_CATEGORIES, [
    'chat_logs',
    'crash_logs',
    'mail',
    'notepad',
    'exports',
    'screenshots',
    'other',
  ]);
  for (const cat of USER_FILE_CATEGORIES) {
    assert.ok(USER_FILE_CATEGORY_LABELS[cat]);
  }

  assert.equal(categorizeUserFile('/swg/profiles/acct/galaxy/10001_chatlog.txt'), 'chat_logs');
  assert.equal(categorizeUserFile('Profiles/User/Test/999_CHATLOG.TXT'), 'chat_logs');
  assert.equal(categorizeUserFile('crash_2026.txt'), 'crash_logs');
  assert.equal(categorizeUserFile('client.log'), 'crash_logs');
  assert.equal(categorizeUserFile('dumps/app.dmp'), 'crash_logs');
  assert.equal(categorizeUserFile('mail_alice/0001.txt'), 'mail');
  assert.equal(categorizeUserFile('profiles/acct/galaxy/mail_bob/welcome.txt'), 'mail');
  assert.equal(categorizeUserFile('notepad.txt'), 'notepad');
  assert.equal(categorizeUserFile('profiles/acct/galaxy/my_notepad.dat'), 'notepad');
  assert.equal(categorizeUserFile('export/inventory.html'), 'exports');
  assert.equal(categorizeUserFile('export/sheet.htm'), 'exports');
  assert.equal(categorizeUserFile('macros.txt'), 'exports');
  assert.equal(categorizeUserFile('vendors/sales.csv'), 'exports');
  assert.equal(categorizeUserFile('screenshots/screenShot0001.jpg'), 'screenshots');
  assert.equal(categorizeUserFile('local_machine_options.iff'), 'other');
  assert.equal(categorizeUserFile('standalone.html'), 'other');
  assert.equal(categorizeUserFile('../escape.txt'), null);
});

test('mimeTypeForUserFile keeps active markup inert as octet-stream', () => {
  assert.equal(mimeTypeForUserFile('chat.txt'), 'text/plain; charset=utf-8');
  assert.equal(mimeTypeForUserFile('sales.csv'), 'text/csv; charset=utf-8');
  assert.equal(mimeTypeForUserFile('export/page.html'), 'application/octet-stream');
  assert.equal(mimeTypeForUserFile('export/page.htm'), 'application/octet-stream');
  assert.equal(mimeTypeForUserFile('icon.svg'), 'application/octet-stream');
  assert.equal(mimeTypeForUserFile('screenshots/a.tga'), 'image/x-tga');
  assert.equal(mimeTypeForUserFile('screenshots/a.jpg'), 'image/jpeg');
  assert.equal(mimeTypeForUserFile('app.dmp'), 'application/octet-stream');
  assert.equal(mimeTypeForUserFile('../bad.txt'), 'application/octet-stream');
});

test('sanitizeDownloadName strips directories, traversal, and unsafe chars', () => {
  assert.equal(sanitizeDownloadName('profiles/acct/galaxy/123_chatlog.txt'), '123_chatlog.txt');
  assert.equal(sanitizeDownloadName('/swg/export/my report (1).html'), 'my_report__1.html');
  assert.equal(sanitizeDownloadName('C:\\fake\\a..b.csv'), 'a_b.csv');
  assert.equal(sanitizeDownloadName('___notes.txt'), 'notes.txt');
  assert.equal(sanitizeDownloadName('noext'), 'noext');
  assert.equal(sanitizeDownloadName('..'), null);
  assert.equal(sanitizeDownloadName('a.txt\0.exe'), null);
  assert.equal(sanitizeDownloadName(''), null);
  assert.equal(sanitizeDownloadName(null), null);
});

test('listUserFiles and groupUserFiles pass state, filter, sort, and drop unsafe entries', () => {
  const stateToken = { mountpoint: '/swg' };
  const { userFs, calls } = makeFakeUserFs([
    ['profiles/u/g/42_chatlog.txt', 'hello', 300],
    ['crash.log', 'boom', 500],
    ['profiles/u/g/mail_bob/m1.txt', 'hi bob', 200],
    ['profiles/u/g/notepad.txt', 'todo', 400],
    ['export/stats.html', '<h1>ok</h1>', 100],
    ['screenshots/s1.bmp', new Uint8Array([0x42, 0x4d]), 600],
    ['options.cfg', 'k=v', 50],
    ['../secret.txt', 'nope', 999],
    ['/etc/passwd', 'nope', 999],
  ]);

  const all = listUserFiles(userFs, { state: stateToken, sortBy: 'path' });
  assert.equal(calls.list[0].prefix, '');
  assert.equal(calls.list[0].state, stateToken);
  assert.equal(all.length, 7);
  assert.ok(all.every((e) => Object.isFrozen(e)));
  assert.ok(all.every((e) => e.absolutePath === `/swg/${e.path}`));

  const byMtime = listUserFiles(userFs, { sortBy: 'mtime' });
  assert.equal(byMtime[0].path, 'screenshots/s1.bmp');
  assert.equal(byMtime[byMtime.length - 1].path, 'options.cfg');

  const onlyChat = listUserFiles(userFs, { category: 'chat_logs' });
  assert.deepEqual(onlyChat.map((e) => e.path), ['profiles/u/g/42_chatlog.txt']);

  const withMountPrefix = listUserFiles(userFs, { prefix: '/swg/' });
  assert.equal(withMountPrefix.length, 7);
  assert.equal(calls.list[calls.list.length - 1].prefix, '');

  const subPrefix = listUserFiles(userFs, { prefix: 'screenshots/' });
  assert.deepEqual(subPrefix.map((e) => e.path), ['screenshots/s1.bmp']);

  assert.deepEqual(listUserFiles(userFs, { prefix: '../etc/' }), []);
  assert.deepEqual(listUserFiles(userFs, { prefix: '/etc/' }), []);
  assert.deepEqual(listUserFiles(userFs, { category: 'bogus' }), []);
  assert.deepEqual(listUserFiles(null), []);

  const grouped = groupUserFiles(all);
  for (const cat of USER_FILE_CATEGORIES) {
    assert.equal(grouped[cat].length, 1, cat);
  }
});

test('previewUserFile handles UTF-8, BOM, truncation, surrogate pairs, binary, and detached buffers', () => {
  // Plain UTF-8
  const plain = previewUserFile(new TextEncoder().encode('Hello, world!'), { path: 'notes.txt' });
  assert.equal(plain.kind, 'text');
  assert.equal(plain.text, 'Hello, world!');
  assert.equal(plain.bom, null);
  assert.equal(plain.encoding, 'utf-8');
  assert.equal(plain.truncated, false);

  // UTF-8 BOM stripped cleanly
  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('BOM ok')]);
  const bomPrev = previewUserFile(utf8Bom, { path: 'macros.txt' });
  assert.equal(bomPrev.kind, 'text');
  assert.equal(bomPrev.bom, 'utf-8');
  assert.equal(bomPrev.text, 'BOM ok');

  // UTF-16LE BOM
  const utf16le = new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]);
  const lePrev = previewUserFile(utf16le, { path: 'wide.txt' });
  assert.equal(lePrev.kind, 'text');
  assert.equal(lePrev.bom, 'utf-16le');
  assert.equal(lePrev.encoding, 'utf-16le');
  assert.equal(lePrev.text, 'Hi');

  // UTF-16BE BOM
  const utf16be = new Uint8Array([0xfe, 0xff, 0x00, 0x4f, 0x00, 0x4b]);
  const bePrev = previewUserFile(utf16be, { path: 'wide_be.txt' });
  assert.equal(bePrev.kind, 'text');
  assert.equal(bePrev.bom, 'utf-16be');
  assert.equal(bePrev.text, 'OK');

  // Byte cap truncates without leaving an incomplete trailing UTF-8 sequence.
  const multi = new TextEncoder().encode('ab😀cd'); // 'ab' (2) + emoji (4) + 'cd' (2)
  const byteCap = previewUserFile(multi, { path: 'chat.txt', maxBytes: 5 });
  assert.equal(byteCap.kind, 'text');
  assert.equal(byteCap.truncated, true);
  assert.equal(byteCap.text, 'ab');
  assert.equal(byteCap.inspectedBytes, 5);
  assert.equal(byteCap.totalBytes, 8);

  // Char cap avoids splitting surrogate pairs.
  const charCap = previewUserFile(multi, { path: 'chat.txt', maxChars: 3 });
  assert.equal(charCap.kind, 'text');
  assert.equal(charCap.truncated, true);
  assert.equal(charCap.text, 'ab');

  // Binary by extension
  const imgPrev = previewUserFile(new Uint8Array([0x42, 0x4d, 0x10, 0x00]), { path: 'screenshots/a.bmp' });
  assert.equal(imgPrev.kind, 'binary');
  assert.equal(imgPrev.text, '');
  assert.equal(imgPrev.headerHex, '42 4d 10 00');
  assert.match(imgPrev.summary, /Binary file/);

  // Binary by NUL byte in unknown extension
  const binPrev = previewUserFile(new Uint8Array([0x41, 0x00, 0x42]), { path: 'data.custom' });
  assert.equal(binPrev.kind, 'binary');
  assert.equal(binPrev.headerHex, '41 00 42');

  // Int8Array (Emscripten MEMFS quirk)
  const i8 = new Int8Array(new TextEncoder().encode('memfs').buffer);
  assert.equal(previewUserFile(i8, { path: 'a.txt' }).text, 'memfs');

  // SharedArrayBuffer
  const sab = new SharedArrayBuffer(2);
  new Uint8Array(sab).set([0x4f, 0x4b]);
  assert.equal(previewUserFile(sab, { path: 'a.txt' }).text, 'OK');

  // Detached ArrayBuffer
  const { buf, view } = makeDetachedBuffer();
  assert.equal(toSafeBytes(buf), null);
  assert.equal(toSafeBytes(view), null);
  assert.equal(previewUserFile(view, { path: 'a.txt' }).kind, 'unavailable');

  // Invalid caps
  assert.throws(() => previewUserFile(new Uint8Array([1]), { maxBytes: 0 }), RangeError);
  assert.throws(() => previewUserFile(new Uint8Array([1]), { maxChars: -5 }), RangeError);
});

test('readUserFilePreview enforces path containment and passes state', () => {
  const stateToken = { id: 7 };
  const { userFs, calls } = makeFakeUserFs([
    ['profiles/u/g/1_chatlog.txt', 'line 1\nline 2'],
  ]);
  const prev = readUserFilePreview(userFs, '/swg/profiles/u/g/1_chatlog.txt', { state: stateToken });
  assert.equal(prev.kind, 'text');
  assert.equal(prev.text, 'line 1\nline 2');
  assert.equal(calls.readFile[0].path, 'profiles/u/g/1_chatlog.txt');
  assert.equal(calls.readFile[0].state, stateToken);

  assert.equal(readUserFilePreview(userFs, '../secret.txt'), null);
  assert.equal(readUserFilePreview(userFs, 'missing.txt'), null);
  assert.equal(readUserFilePreview(null, 'a.txt'), null);
});

test('downloadUserFileBytes and downloadUserFile use detached anchor and reject detached buffers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = makeFakeDom();
  const sab = new SharedArrayBuffer(5);
  new Uint8Array(sab).set(new TextEncoder().encode('hello'));

  const res = downloadUserFileBytes(new Uint8Array(sab), '/swg/export/hello world.html', {
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    revokeDelayMs: 500,
  });
  assert.equal(res.ok, true);
  assert.equal(res.filename, 'hello_world.html');
  assert.equal(res.mimeType, 'application/octet-stream');
  assert.equal(res.bytes, 5);
  assert.equal(dom.clicks.length, 1);
  assert.deepEqual(dom.clicks[0], {
    href: 'blob:userfiles/0',
    download: 'hello_world.html',
    rel: 'noopener noreferrer',
    hidden: true,
    display: 'none',
    parentNode: null,
  });
  assert.ok(dom.blobs[0].blob.parts[0].buffer instanceof ArrayBuffer);
  assert.equal(dom.revoked.length, 0);
  t.mock.timers.tick(500);
  assert.deepEqual(dom.revoked, ['blob:userfiles/0']);

  // Detached buffer rejected without clicking
  const { view } = makeDetachedBuffer();
  const detRes = downloadUserFileBytes(view, 'notes.txt', {
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
  });
  assert.equal(detRes.ok, false);
  assert.equal(detRes.reason, 'invalid_data');
  assert.equal(dom.clicks.length, 1);

  // Oversize rejected
  const bigRes = downloadUserFileBytes(new Uint8Array(10), 'notes.txt', {
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    maxBytes: 4,
  });
  assert.equal(bigRes.ok, false);
  assert.equal(bigRes.reason, 'too_large');

  // Invalid path rejected
  const badPath = downloadUserFileBytes(new Uint8Array([1]), '../evil.txt', {
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
  });
  assert.equal(badPath.ok, false);
  assert.equal(badPath.reason, 'invalid_path');

  // downloadUserFile reads with state and triggers download
  const stateToken = { s: 1 };
  const { userFs, calls } = makeFakeUserFs([
    ['profiles/u/g/1_chatlog.txt', 'chat content'],
  ]);
  const dl = downloadUserFile(userFs, '/swg/profiles/u/g/1_chatlog.txt', {
    state: stateToken,
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    revokeDelayMs: 0,
  });
  assert.equal(dl.ok, true);
  assert.equal(calls.readFile[0].path, 'profiles/u/g/1_chatlog.txt');
  assert.equal(calls.readFile[0].state, stateToken);
  assert.equal(dl.filename, '1_chatlog.txt');
  assert.equal(dl.mimeType, 'text/plain; charset=utf-8');
  t.mock.timers.tick(0);
  assert.equal(dom.revoked.length, 2);

  // Missing file returns read_failed
  const miss = downloadUserFile(userFs, 'missing.txt', {
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
  });
  assert.equal(miss.ok, false);
  assert.equal(miss.reason, 'read_failed');
});

test('createUserFilesView renders safely with ARIA labels, filters, previews, downloads, and destroys cleanly', () => {
  const dom = makeFakeDom();
  const container = makeFakeElement('div');
  const { userFs } = makeFakeUserFs([
    ['profiles/u/g/10_chatlog.txt', '<script>alert(1)</script>'],
    ['screenshots/shot.bmp', new Uint8Array([0x42, 0x4d, 0x01, 0x02])],
    ['crash.log', 'segfault info'],
  ]);

  const selected = [];
  const downloaded = [];
  const view = createUserFilesView({
    userFs,
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    container,
    revokeDelayMs: 0,
    onSelect: (p) => selected.push(p),
    onDownload: (d) => downloaded.push(d),
  });

  assert.equal(container.children.length, 1);
  assert.equal(view.element.getAttribute('role'), 'region');
  assert.equal(view.element.getAttribute('aria-label'), 'Client user files');

  const nav = view.element.queryAll((el) => el.tagName === 'NAV')[0];
  assert.equal(nav.getAttribute('aria-label'), 'User file categories');
  const list = view.element.queryAll((el) => el.tagName === 'UL')[0];
  assert.equal(list.getAttribute('role'), 'list');
  assert.equal(list.children.length, 3);

  // Filter by category
  view.setCategory('chat_logs');
  assert.equal(list.children.length, 1);
  assert.equal(view.getState().category, 'chat_logs');

  // Select file with HTML-like content: must be rendered strictly as textContent
  const chatPrev = view.selectFile('profiles/u/g/10_chatlog.txt');
  assert.equal(chatPrev.kind, 'text');
  assert.equal(selected.length, 1);
  const pre = view.element.queryAll((el) => el.tagName === 'PRE')[0];
  assert.equal(pre.textContent, '<script>alert(1)</script>');

  // Download selected
  const dl = view.downloadSelected();
  assert.equal(dl.ok, true);
  assert.equal(downloaded.length, 1);
  assert.equal(dom.clicks.length, 1);

  // Select binary file
  const binPrev = view.selectFile('screenshots/shot.bmp');
  assert.equal(binPrev.kind, 'binary');
  assert.match(pre.textContent, /42 4d 01 02/);

  // Destroy removes element and listeners, subsequent calls are no-ops
  view.destroy();
  assert.equal(container.children.length, 0);
  assert.equal(view.getState().destroyed, true);
  assert.equal(list.children.length, 0);
  assert.equal(view.refresh().length, 0);
  assert.equal(view.selectFile('crash.log'), null);
  assert.equal(view.downloadSelected(), null);

  const allButtons = view.element.queryAll((el) => el.tagName === 'BUTTON');
  assert.ok(allButtons.every((b) => b.listenerCount('click') === 0));
});

test('W10c-2: sanitizeDownloadName rewrites Windows reserved names and strips trailing dots', () => {
  const reservedRe = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(?:\s*\..*)?$/i;
  for (const input of [
    'CON',
    'PRN',
    'AUX',
    'NUL',
    'COM1',
    'LPT9',
    'CON.txt',
    'nul.cfg',
    'profiles/alice/com1.foo.bar',
    'con.txt.',
    'con .txt',
  ]) {
    const out = sanitizeDownloadName(input);
    assert.ok(out !== null, input);
    assert.equal(reservedRe.test(out), false, `${input} -> ${out}`);
    assert.equal(out.endsWith('.'), false, `${input} -> ${out}`);
  }

  assert.equal(sanitizeDownloadName('report.txt.'), 'report.txt');
  assert.equal(sanitizeDownloadName('report...'), 'report');
  assert.equal(sanitizeDownloadName('...'), null);
  assert.equal(sanitizeDownloadName('/swg/export/my report (1).html'), 'my_report__1.html');
});

test('W10c-2: mountpoint control chars, aligned invisible format chars, and trimStart drive/slash checks', () => {
  for (const ch of ['\u00ad', '\u034f', '\u061c', '\u180e']) {
    assert.equal(normalizeUserFilePath(`notes${ch}.txt`), null);
    assert.equal(sanitizeDownloadName(`notes${ch}.txt`), null);
    assert.equal(toAbsoluteUserFilePath('notes.txt', { mountpoint: `/alt${ch}` }), '/swg/notes.txt');
  }

  assert.equal(toAbsoluteUserFilePath('notes.txt', { mountpoint: '/alt\n' }), '/swg/notes.txt');
  assert.equal(toAbsoluteUserFilePath('notes.txt', { mountpoint: '/alt\u202e' }), '/swg/notes.txt');

  assert.equal(normalizeUserFilePath(' C:/secret.txt'), null);
  assert.equal(normalizeUserFilePath('   D:\\windows\\system32'), null);
  assert.equal(normalizeUserFilePath(' /etc/passwd'), null);
  assert.equal(normalizeUserFilePath(' /swg/notes.txt'), null);
});

test('perf: createUserFilesView selectFile updates aria-current in O(1) without rebuilding list DOM and preserves focus/a11y', () => {
  const dom = makeFakeDom();
  const container = makeFakeElement('div');
  let focusedEl = null;
  const origCreate = dom.doc.createElement.bind(dom.doc);
  dom.doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = () => { focusedEl = el; };
    return el;
  };
  Object.defineProperty(dom.doc, 'activeElement', {
    get: () => focusedEl,
    configurable: true,
  });

  const { userFs } = makeFakeUserFs([
    ['profiles/u/g/1_chatlog.txt', 'chat one'],
    ['crash.log', 'crash one'],
    ['screenshots/shot.bmp', new Uint8Array([0x42, 0x4d, 0x01, 0x02])],
    ['options.cfg', 'fov=60'],
  ]);

  const view = createUserFilesView({
    userFs,
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    container,
    revokeDelayMs: 0,
  });

  const list = view.element.queryAll((el) => el.tagName === 'UL')[0];
  const previewMeta = view.element.queryAll((el) => el.className === 'swg-user-files-preview-meta')[0];
  const previewPre = view.element.queryAll((el) => el.tagName === 'PRE')[0];
  assert.equal(previewMeta.getAttribute('aria-live'), 'polite');
  assert.equal(previewPre.getAttribute('tabindex'), '0');
  assert.equal(previewPre.getAttribute('role'), 'region');

  const initialButtons = list.queryAll((el) => el.tagName === 'BUTTON');
  assert.equal(initialButtons.length, 4);
  const createdBeforeSelect = dom.created.length;

  // Non-bubbling click selects in O(1): zero new DOM nodes, same button identity, aria-current count === 1.
  initialButtons[0].focus();
  initialButtons[0].click();
  assert.equal(dom.created.length, createdBeforeSelect);
  assert.deepEqual(list.queryAll((el) => el.tagName === 'BUTTON'), initialButtons);
  assert.equal(initialButtons[0].getAttribute('aria-current'), 'true');
  assert.equal(initialButtons.filter((b) => b.getAttribute('aria-current') === 'true').length, 1);
  assert.equal(focusedEl, initialButtons[0]);

  // Switch selection via click on second button: previous cleared, new set, zero DOM recreations.
  initialButtons[2].focus();
  initialButtons[2].click();
  assert.equal(dom.created.length, createdBeforeSelect);
  assert.equal(initialButtons[0].getAttribute('aria-current'), 'false');
  assert.equal(initialButtons[2].getAttribute('aria-current'), 'true');
  assert.equal(initialButtons.filter((b) => b.getAttribute('aria-current') === 'true').length, 1);
  assert.ok(initialButtons.every((b) => b.listenerCount('click') === 1));

  // Selecting an entry not visible under active category clears previous aria-current cleanly.
  view.setCategory('chat_logs');
  const chatButtons = list.queryAll((el) => el.tagName === 'BUTTON');
  assert.equal(chatButtons.length, 1);
  chatButtons[0].click();
  assert.equal(chatButtons[0].getAttribute('aria-current'), 'true');
  const createdBeforeHiddenSelect = dom.created.length;
  view.selectFile('options.cfg');
  assert.equal(dom.created.length, createdBeforeHiddenSelect);
  assert.equal(chatButtons[0].getAttribute('aria-current'), 'false');
  assert.equal(list.queryAll((el) => el.tagName === 'BUTTON' && el.getAttribute('aria-current') === 'true').length, 0);

  // Switching back to "all" restores aria-current on the selected item, and refresh() restores focus (d3b1d3a3).
  view.setCategory('all');
  const restoredButtons = list.queryAll((el) => el.tagName === 'BUTTON');
  const selectedBtn = restoredButtons.find((b) => b.getAttribute('aria-current') === 'true');
  assert.ok(selectedBtn);
  assert.match(selectedBtn.textContent, /^options\.cfg \(/);
  selectedBtn.focus();
  view.refresh();
  const afterRefreshButtons = list.queryAll((el) => el.tagName === 'BUTTON');
  const refocused = afterRefreshButtons.find((b) => b === focusedEl);
  assert.ok(refocused);
  assert.match(refocused.textContent, /^options\.cfg \(/);
  assert.equal(refocused.getAttribute('aria-current'), 'true');

  view.destroy();
  assert.ok(dom.created.every((el) => el.listenerCount() === 0));

  // Duplicate normalized paths from userFs.list() still enforce aria-current="true" count <= 1.
  const dupDom = makeFakeDom();
  const dupFs = {
    list: () => [
      { path: 'notes.txt', size: 1, mtime: 10 },
      { path: '/swg/notes.txt', size: 2, mtime: 20 },
      { path: 'other.txt', size: 3, mtime: 30 },
    ],
    readFile: () => new TextEncoder().encode('ok'),
  };
  const dupView = createUserFilesView({
    userFs: dupFs,
    document: dupDom.doc,
    url: dupDom.url,
    Blob: dupDom.Blob,
  });
  const dupList = dupView.element.queryAll((el) => el.tagName === 'UL')[0];
  dupView.selectFile('notes.txt');
  assert.equal(dupList.queryAll((el) => el.tagName === 'BUTTON' && el.getAttribute('aria-current') === 'true').length, 1);
  dupView.selectFile('other.txt');
  assert.equal(dupList.queryAll((el) => el.tagName === 'BUTTON' && el.getAttribute('aria-current') === 'true').length, 1);
  dupView.refresh();
  assert.equal(dupList.queryAll((el) => el.tagName === 'BUTTON' && el.getAttribute('aria-current') === 'true').length, 1);
  dupView.destroy();
});

test('perf: listUserFiles single-pass hoisting and Schwartzian sort preserve exact frozen shape and ordering', () => {
  const userFs = {
    list: () => [
      { path: '/ALTMOUNT/profiles/B_note.txt', size: 20, mtime: 100 },
      { path: 'profiles/a_note.txt', size: 20, mtime: 100 },
      { path: '/AltMount/profiles/c_note.txt', size: 50, mtime: 200 },
      { path: '/other/escape.txt', size: 10, mtime: 999 },
      { path: 'screenshots/z.bmp', size: 5, mtime: 50 },
    ],
  };

  const byPath = listUserFiles(userFs, { mountpoint: '/AltMount', prefix: '/altmount/profiles/', sortBy: 'path' });
  assert.deepEqual(byPath.map((e) => e.path), [
    'profiles/a_note.txt',
    'profiles/B_note.txt',
    'profiles/c_note.txt',
  ]);
  for (const entry of byPath) {
    assert.equal(Object.isFrozen(entry), true);
    assert.deepEqual(Object.keys(entry), [
      'path',
      'absolutePath',
      'filename',
      'category',
      'size',
      'mtime',
      'mimeType',
    ]);
    assert.equal(entry.absolutePath, `/AltMount/${entry.path}`);
  }

  const bySize = listUserFiles(userFs, { mountpoint: '/AltMount', sortBy: 'size' });
  assert.deepEqual(bySize.map((e) => e.path), [
    'profiles/c_note.txt',
    'profiles/a_note.txt',
    'profiles/B_note.txt',
    'screenshots/z.bmp',
  ]);

  const byMtime = listUserFiles(userFs, { mountpoint: '/AltMount', sortBy: 'mtime' });
  assert.deepEqual(byMtime.map((e) => e.path), [
    'profiles/c_note.txt',
    'profiles/a_note.txt',
    'profiles/B_note.txt',
    'screenshots/z.bmp',
  ]);
});

test('perf: previewUserFile uses 16-byte SAB header fast path for known binary and reuses stateless TextDecoders', () => {
  // Known binary backed by SharedArrayBuffer > 64 KiB
  const sab = new SharedArrayBuffer(128 * 1024);
  const sabView = new Uint8Array(sab);
  for (let i = 0; i < 16; i++) sabView[i] = i;
  sabView.fill(0xaa, 16);

  const binFull = previewUserFile(sabView, { path: 'screenshots/big.tga' });
  assert.equal(binFull.kind, 'binary');
  assert.equal(binFull.totalBytes, 128 * 1024);
  assert.equal(binFull.inspectedBytes, 64 * 1024);
  assert.equal(binFull.truncated, true);
  assert.equal(binFull.bom, null);
  assert.equal(binFull.encoding, null);
  assert.equal(binFull.headerHex, '00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f');

  const binSmallCap = previewUserFile(sabView, { path: 'screenshots/big.tga', maxBytes: 4 });
  assert.equal(binSmallCap.kind, 'binary');
  assert.equal(binSmallCap.inspectedBytes, 4);
  assert.equal(binSmallCap.truncated, true);
  assert.equal(binSmallCap.headerHex, '00 01 02 03');

  // Reused module-scoped TextDecoders: zero per-call instantiations and stateless across error/BOM sequences.
  const OrigTextDecoder = globalThis.TextDecoder;
  let constructed = 0;
  globalThis.TextDecoder = class SpyTextDecoder extends OrigTextDecoder {
    constructor(...args) {
      constructed++;
      super(...args);
    }
  };
  try {
    // Interleave broken sequences with clean UTF-8, UTF-16LE, and UTF-16BE inputs.
    assert.equal(previewUserFile(new Uint8Array([0xf0, 0x9f]), { path: 'bad.txt' }).text, '\ufffd');
    assert.equal(previewUserFile(new Uint8Array([0xef, 0xbb, 0xbf, 0x4f, 0x4b]), { path: 'ok.txt' }).text, 'OK');
    assert.equal(previewUserFile(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]), { path: 'le_bad.txt' }).text, '\ufffd');
    assert.equal(previewUserFile(new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]), { path: 'le_ok.txt' }).text, 'Hi');
    assert.equal(previewUserFile(new Uint8Array([0xfe, 0xff, 0xd8, 0x00]), { path: 'be_bad.txt' }).text, '\ufffd');
    assert.equal(previewUserFile(new Uint8Array([0xfe, 0xff, 0x00, 0x4f, 0x00, 0x4b]), { path: 'be_ok.txt' }).text, 'OK');
    assert.equal(constructed, 0, 'previewUserFile must reuse module-scoped TextDecoders without per-call allocation');
  } finally {
    globalThis.TextDecoder = OrigTextDecoder;
  }
});


test('b1488b89: previewUserFile rejects UTF-32LE and FF FE / FE FF binary magic and keeps UTF-16 surrogates intact on maxBytes truncation', () => {
  // UTF-32LE BOM must be classified as binary, not decoded as UTF-16LE.
  const utf32le = new Uint8Array([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00]);
  const p32 = previewUserFile(utf32le, { path: 'notes.txt' });
  assert.equal(p32.kind, 'binary');
  assert.equal(p32.bom, null);
  assert.equal(p32.encoding, null);
  assert.equal(p32.headerHex, 'ff fe 00 00 41 00 00 00');

  // Binary payloads with FF FE / FE FF headers and NUL or control code units must be classified as binary.
  for (const [label, bytes] of [
    ['utf16le-embedded-nul', new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x00, 0x00, 0x42, 0x00])],
    ['utf16be-leading-nul', new Uint8Array([0xfe, 0xff, 0x00, 0x00, 0x00, 0x41])],
    ['utf16le-control-magic', new Uint8Array([0xff, 0xfe, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00])],
    ['utf16be-control-magic', new Uint8Array([0xfe, 0xff, 0x00, 0x01, 0x00, 0x02, 0x00, 0x03])],
  ]) {
    const prev = previewUserFile(bytes, { path: 'custom.txt' });
    assert.equal(prev.kind, 'binary', label);
    assert.equal(prev.bom, null, label);
  }

  // UTF-16LE "A😀B" truncated mid-surrogate at maxBytes=6 or maxBytes=7 must not emit U+FFFD or lone surrogates.
  const utf16leEmoji = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x3d, 0xd8, 0x00, 0xde, 0x42, 0x00]);
  for (const cap of [6, 7]) {
    const prev = previewUserFile(utf16leEmoji, { path: 'chat.txt', maxBytes: cap });
    assert.equal(prev.kind, 'text', `utf16le maxBytes=${cap}`);
    assert.equal(prev.truncated, true, `utf16le maxBytes=${cap}`);
    assert.equal(prev.text, 'A', `utf16le maxBytes=${cap}`);
  }
  const leFullPair = previewUserFile(utf16leEmoji, { path: 'chat.txt', maxBytes: 8 });
  assert.equal(leFullPair.text, 'A😀');
  assert.equal(leFullPair.truncated, true);

  // UTF-16BE "A😀B" truncated mid-surrogate at maxBytes=6 or maxBytes=7.
  const utf16beEmoji = new Uint8Array([0xfe, 0xff, 0x00, 0x41, 0xd8, 0x3d, 0xde, 0x00, 0x00, 0x42]);
  for (const cap of [6, 7]) {
    const prev = previewUserFile(utf16beEmoji, { path: 'chat_be.txt', maxBytes: cap });
    assert.equal(prev.kind, 'text', `utf16be maxBytes=${cap}`);
    assert.equal(prev.truncated, true, `utf16be maxBytes=${cap}`);
    assert.equal(prev.text, 'A', `utf16be maxBytes=${cap}`);
  }
  const beFullPair = previewUserFile(utf16beEmoji, { path: 'chat_be.txt', maxBytes: 8 });
  assert.equal(beFullPair.text, 'A😀');
  assert.equal(beFullPair.truncated, true);
});

test('b1488b89: createUserFilesView validates maxPreviewBytes, maxPreviewChars, and maxDownloadBytes at construction', () => {
  let createdCount = 0;
  const doc = {
    createElement(tag) {
      createdCount++;
      return makeFakeElement(tag);
    },
  };
  const container = makeFakeElement('div');

  for (const key of ['maxPreviewBytes', 'maxPreviewChars', 'maxDownloadBytes']) {
    for (const bad of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 2, '10']) {
      assert.throws(
        () => createUserFilesView({ document: doc, container, [key]: bad }),
        RangeError,
        `expected RangeError for ${key}=${String(bad)}`,
      );
    }
  }
  assert.equal(createdCount, 0, 'invalid limits must fail before creating any DOM nodes');
  assert.equal(container.children.length, 0);
});

test('b1488b89: downloadUserFileBytes revokes objectUrl immediately when setTimeout throws', () => {
  const dom = makeFakeDom();
  const origSetTimeout = globalThis.setTimeout;
  try {
    globalThis.setTimeout = () => { throw new Error('timers unavailable'); };
    const res = downloadUserFileBytes(new Uint8Array([65, 66]), 'notes.txt', {
      document: dom.doc,
      url: dom.url,
      Blob: dom.Blob,
      revokeDelayMs: 500,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(dom.revoked, ['blob:userfiles/0']);

    // If setTimeout succeeds and timer.unref() throws, do not prematurely revoke before timer fires.
    let scheduledCb = null;
    globalThis.setTimeout = (cb) => {
      scheduledCb = cb;
      return { unref() { throw new Error('unref boom'); } };
    };
    const res2 = downloadUserFileBytes(new Uint8Array([67, 68]), 'notes.txt', {
      document: dom.doc,
      url: dom.url,
      Blob: dom.Blob,
      revokeDelayMs: 500,
    });
    assert.equal(res2.ok, true);
    assert.deepEqual(dom.revoked, ['blob:userfiles/0']);
    scheduledCb();
    assert.deepEqual(dom.revoked, ['blob:userfiles/0', 'blob:userfiles/1']);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test('b1488b89: createUserFilesView preserves focus fallback when focused list item disappears on refresh() or setCategory()', () => {
  const dom = makeFakeDom();
  dom.doc.activeElement = null;
  const origCreate = dom.doc.createElement.bind(dom.doc);
  dom.doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = () => { dom.doc.activeElement = el; };
    return el;
  };

  let entries = [
    ['a.txt', 'one'],
    ['b.txt', 'two'],
    ['crash.log', 'three'],
  ];
  const userFs = {
    list() {
      return entries.map(([path, body]) => ({ path, size: body.length, mtime: 100 }));
    },
    readFile(path) {
      const hit = entries.find(([p]) => p === path);
      if (!hit) throw new Error('ENOENT');
      return new TextEncoder().encode(hit[1]);
    },
  };

  const view = createUserFilesView({
    userFs,
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    revokeDelayMs: 0,
  });
  const ul = view.element.queryAll((el) => el.tagName === 'UL')[0];
  const listButtons = () => ul.queryAll((el) => el.tagName === 'BUTTON');

  // Focus middle item ('b.txt') -> survives refresh -> stays focused on 'b.txt'.
  listButtons()[1].focus();
  view.refresh();
  assert.match(dom.doc.activeElement.textContent, /^b\.txt/);

  // Remove 'b.txt' -> refresh() moves focus to same-index successor ('crash.log').
  entries = [['a.txt', 'one'], ['crash.log', 'three']];
  view.refresh();
  assert.match(dom.doc.activeElement.textContent, /^crash\.log/);

  // Remove last item ('crash.log') -> refresh() moves focus to new last item ('a.txt').
  entries = [['a.txt', 'one']];
  view.refresh();
  assert.match(dom.doc.activeElement.textContent, /^a\.txt/);

  // setCategory() hides focused item when another category has items -> moves focus to first visible item.
  entries = [['a.txt', 'one'], ['crash.log', 'three']];
  view.refresh();
  listButtons()[0].focus();
  assert.match(dom.doc.activeElement.textContent, /^a\.txt/);
  view.setCategory('crash_logs');
  assert.match(dom.doc.activeElement.textContent, /^crash\.log/);

  // setCategory() leaves 0 visible items -> moves focus to active category button ('Mail').
  view.setCategory('mail');
  assert.equal(dom.doc.activeElement.textContent, 'Mail');
  assert.equal(dom.doc.activeElement.getAttribute('aria-pressed'), 'true');

  // Focus outside list is never stolen by refresh() or setCategory().
  const outside = dom.doc.createElement('button');
  outside.focus();
  view.setCategory('all');
  view.refresh();
  assert.equal(dom.doc.activeElement, outside);

  view.destroy();
});
