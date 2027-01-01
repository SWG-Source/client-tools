import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCREENSHOT_MIME_TYPES,
  createScreenshotExporter,
  isScreenshotPath,
  sanitizeDownloadName,
  screenshotMimeType,
} from '../public/native/screenshots.mjs';

function makeFakeDom() {
  const created = [];
  const revoked = [];
  const clicks = [];
  const blobs = [];
  const doc = {
    body: {
      children: [],
      appendChild() { throw new Error('must not append overlay elements to document.body'); },
    },
    createElement(tag) {
      const el = {
        tag,
        href: '',
        download: '',
        rel: '',
        hidden: false,
        style: {},
        click() { clicks.push({ href: this.href, download: this.download, rel: this.rel, hidden: this.hidden }); },
      };
      created.push(el);
      return el;
    },
  };
  const url = {
    createObjectURL(blob) {
      const id = `blob:test/${blobs.length}`;
      blobs.push({ id, blob });
      return id;
    },
    revokeObjectURL(id) { revoked.push(id); },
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

test('isScreenshotPath accepts safe image paths case-insensitively', () => {
  for (const path of [
    '/swg/screenshots/screenShot0001.jpg',
    '/swg/screenshots/screenShot0002.JPG',
    '/swg/screenshots/frame_2026-12-21.jpeg',
    '/swg/screenshots/capture.01.TGA',
    '/swg/screenshots/a.bmp',
    '/SWG/Screenshots/Shot_99.BmP',
    '/swg/screenshots/0.jpg',
  ]) {
    assert.equal(isScreenshotPath(path), true, path);
  }
});

test('isScreenshotPath rejects traversal, subpaths, unsafe extensions, and malformed inputs', () => {
  for (const path of [
    '',
    null,
    undefined,
    123,
    '/swg/screenshots/',
    '/swg/screenshots/.jpg',
    '/swg/screenshots/..jpg',
    '/swg/screenshots/a..b.jpg',
    '/swg/screenshots/../options.cfg',
    '/swg/screenshots/../../etc/passwd.jpg',
    '/swg/screenshots/sub/shot.jpg',
    '/swg/screenshots//shot.jpg',
    '/swg//screenshots/shot.jpg',
    '/swg/screenshots/shot.jpg/',
    '/swg/screenshots/shot.jpg\0.txt',
    '/swg/screenshots/shot.jpg\n',
    '/swg/screenshots/sub\\shot.jpg',
    '/swg/screenshots/%2e%2e/shot.jpg',
    '/swg/screenshots/shot..%2f.jpg',
    '/swg/screenshots/my shot.jpg',
    '/swg/screenshots/shot.png',
    '/swg/screenshots/shot.svg',
    '/swg/screenshots/shot.html',
    '/swg/screenshots/shot.js',
    '/swg/screenshots/shot.jpg.html',
    '/swg/options.cfg',
    '/profile/registry.dat',
    'swg/screenshots/shot.jpg',
    '/swg/screenshots/' + 'a'.repeat(129) + '.jpg',
  ]) {
    assert.equal(isScreenshotPath(path), false, String(path));
  }
});

test('screenshotMimeType only returns explicit safe image MIME types', () => {
  assert.deepEqual(SCREENSHOT_MIME_TYPES, {
    tga: 'image/x-tga',
    bmp: 'image/bmp',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
  });
  assert.equal(screenshotMimeType('/swg/screenshots/a.tga'), 'image/x-tga');
  assert.equal(screenshotMimeType('/swg/screenshots/a.TGA'), 'image/x-tga');
  assert.equal(screenshotMimeType('/swg/screenshots/a.bmp'), 'image/bmp');
  assert.equal(screenshotMimeType('/swg/screenshots/a.jpg'), 'image/jpeg');
  assert.equal(screenshotMimeType('/swg/screenshots/a.JPEG'), 'image/jpeg');
  assert.equal(screenshotMimeType('/swg/screenshots/a.svg'), null);
  assert.equal(screenshotMimeType('/swg/screenshots/a.html'), null);
  assert.equal(screenshotMimeType('/swg/screenshots/../a.jpg'), null);
});

test('sanitizeDownloadName strips directories, traversal sequences, and unsafe characters', () => {
  assert.equal(sanitizeDownloadName('/swg/screenshots/Shot_01.JPG'), 'Shot_01.JPG');
  assert.equal(sanitizeDownloadName('/swg/screenshots/my shot (1).jpg'), 'my_shot__1.jpg');
  assert.equal(sanitizeDownloadName('/swg/screenshots/a..b..c.tga'), 'a_b_c.tga');
  assert.equal(sanitizeDownloadName('C:\\fakepath\\shot-02.BMP'), 'shot-02.BMP');
  assert.equal(sanitizeDownloadName('___shot.jpeg'), 'shot.jpeg');
  assert.equal(sanitizeDownloadName('/swg/screenshots/' + 'x'.repeat(200) + '.jpg'), 'x'.repeat(128) + '.jpg');
  assert.equal(sanitizeDownloadName('/swg/screenshots/..jpg'), null);
  assert.equal(sanitizeDownloadName('/swg/screenshots/...bmp'), null);
  assert.equal(sanitizeDownloadName('/swg/screenshots/shot.svg'), null);
  assert.equal(sanitizeDownloadName('/swg/screenshots/shot.html'), null);
  assert.equal(sanitizeDownloadName('/swg/screenshots/shot.jpg\0.exe'), null);
  assert.equal(sanitizeDownloadName(''), null);
  assert.equal(sanitizeDownloadName(null), null);
});

test('createScreenshotExporter maintains a bounded immutable metadata ring', () => {
  let tick = 1000;
  const seen = [];
  const exporter = createScreenshotExporter({
    maxHistory: 3,
    autoDownload: false,
    now: () => tick++,
    onCapture: entry => seen.push(entry),
  });

  for (let i = 1; i <= 5; i++) {
    const entry = exporter.capture(`/swg/screenshots/shot_${i}.jpg`, new Uint8Array(i * 4));
    assert.ok(Object.isFrozen(entry));
  }

  const history = exporter.getHistory();
  assert.equal(history.length, 3);
  assert.deepEqual(history.map(h => h.filename), ['shot_3.jpg', 'shot_4.jpg', 'shot_5.jpg']);
  assert.deepEqual(history.map(h => h.bytes), [12, 16, 20]);
  assert.deepEqual(history.map(h => h.timestamp), [1002, 1003, 1004]);
  assert.equal(seen.length, 5);

  // Mutating the returned array must not affect internal ring state.
  history.pop();
  assert.equal(exporter.getHistory().length, 3);
  assert.throws(() => { history[0].bytes = 0; }, TypeError);

  exporter.clearHistory();
  assert.equal(exporter.getHistory().length, 0);

  // maxHistory: 0 retains nothing while still firing onCapture.
  let capturedZero = 0;
  const zeroRing = createScreenshotExporter({
    maxHistory: 0,
    autoDownload: false,
    onCapture: () => capturedZero++,
  });
  zeroRing.capture('/swg/screenshots/zero.bmp', new Uint8Array([1, 2]));
  assert.equal(zeroRing.getHistory().length, 0);
  assert.equal(capturedZero, 1);

  assert.throws(() => createScreenshotExporter({ maxHistory: -1 }), RangeError);
  assert.throws(() => createScreenshotExporter({ maxHistory: 1.5 }), RangeError);
  assert.throws(() => createScreenshotExporter({ onCapture: 'bad' }), TypeError);
});

test('download trigger uses detached anchor and copies bytes out of SharedArrayBuffer views', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = makeFakeDom();
  const exporter = createScreenshotExporter({
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    revokeDelayMs: 0,
  });

  const sab = new SharedArrayBuffer(4);
  const view = new Uint8Array(sab);
  view.set([0x42, 0x4d, 0x04, 0x00]);

  const entry = exporter.capture('/swg/screenshots/SabTest.BMP', view);
  assert.equal(entry.downloaded, true);
  assert.equal(entry.mimeType, 'image/bmp');
  assert.equal(entry.filename, 'SabTest.BMP');
  assert.equal(dom.clicks.length, 1);
  assert.deepEqual(dom.clicks[0], {
    href: 'blob:test/0',
    download: 'SabTest.BMP',
    rel: 'noopener noreferrer',
    hidden: true,
  });
  assert.equal(dom.blobs[0].blob.type, 'image/bmp');
  assert.ok(dom.blobs[0].blob.parts[0].buffer instanceof ArrayBuffer);
  assert.deepEqual([...dom.blobs[0].blob.parts[0]], [0x42, 0x4d, 0x04, 0x00]);

  // Empty writes are ignored without downloading.
  assert.equal(exporter.capture('/swg/screenshots/empty.jpg', new Uint8Array(0)), null);
  assert.equal(dom.clicks.length, 1);

  t.mock.timers.tick(0);
  assert.deepEqual(dom.revoked, ['blob:test/0']);
});

test('attachToUserFs wraps existing onFileWritten without clobbering it and detaches cleanly', () => {
  const calls = [];
  const dom = makeFakeDom();
  const exporter = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });

  const userFs = {
    tag: 'p12',
    onFileWritten(path, data, meta) {
      calls.push({ self: this.tag, path, len: data.byteLength, meta });
      return 'persisted';
    },
  };

  const detach = exporter.attachToUserFs(userFs);
  // Idempotent re-attach must not double-wrap.
  assert.equal(exporter.attachToUserFs(userFs), detach);

  const cfgRes = userFs.onFileWritten('/swg/options.cfg', new Uint8Array([1, 2]), { sync: true });
  assert.equal(cfgRes, 'persisted');
  assert.equal(dom.clicks.length, 0);
  assert.equal(exporter.getHistory().length, 0);

  const shotRes = userFs.onFileWritten('/swg/screenshots/shot.tga', new Uint8Array([9, 8, 7]), { sync: false });
  assert.equal(shotRes, 'persisted');
  assert.equal(dom.clicks.length, 1);
  assert.equal(exporter.getHistory().length, 1);
  assert.deepEqual(calls, [
    { self: 'p12', path: '/swg/options.cfg', len: 2, meta: { sync: true } },
    { self: 'p12', path: '/swg/screenshots/shot.tga', len: 3, meta: { sync: false } },
  ]);

  detach();
  const afterDetach = userFs.onFileWritten('/swg/screenshots/after.jpg', new Uint8Array([1, 2, 3]), {});
  assert.equal(afterDetach, 'persisted');
  assert.equal(dom.clicks.length, 1);
  assert.equal(exporter.getHistory().length, 1);
});

test('attachToUserFs preserves errors from previous handler and isolates exporter errors', () => {
  const throwingExporter = createScreenshotExporter({
    autoDownload: false,
    onCapture() { throw new Error('capture boom'); },
  });
  const okCalls = [];
  const userFs = {
    onFileWritten(path) {
      okCalls.push(path);
      return 42;
    },
  };
  throwingExporter.attachToUserFs(userFs);
  assert.equal(userFs.onFileWritten('/swg/screenshots/a.jpg', new Uint8Array([1])), 42);
  assert.deepEqual(okCalls, ['/swg/screenshots/a.jpg']);
  assert.equal(throwingExporter.getHistory().length, 1);

  const prevErr = new Error('prev boom');
  const failingFs = {
    onFileWritten() { throw prevErr; },
  };
  const exporter = createScreenshotExporter({ autoDownload: false });
  exporter.attachToUserFs(failingFs);
  assert.throws(() => failingFs.onFileWritten('/swg/screenshots/b.jpg', new Uint8Array([1, 2])), err => err === prevErr);
  assert.equal(exporter.getHistory().length, 1);

  // Frozen userFs or null is handled safely without throwing.
  assert.doesNotThrow(() => exporter.attachToUserFs(null));
  assert.doesNotThrow(() => exporter.attachToUserFs(Object.freeze({ onFileWritten: () => {} })));
});
