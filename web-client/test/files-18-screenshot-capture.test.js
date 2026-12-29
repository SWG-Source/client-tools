// Row 5a (FILES-18): accept mount-relative screenshots/ and /swg/screenshots/ paths,
// explicit undefined 2nd arg to onFileWritten, and sync/async Promise userFs.readFile.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as screenshotsMod from '../public/native/screenshots.mjs';

const {
  createScreenshotExporter,
  isScreenshotPath,
  screenshotMimeType,
} = screenshotsMod;

function makeFakeDom() {
  const clicks = [];
  const blobs = [];
  const revoked = [];
  return {
    clicks,
    blobs,
    revoked,
    document: {
      createElement(tag) {
        return {
          tag,
          href: '',
          download: '',
          rel: '',
          hidden: false,
          style: {},
          click() { clicks.push({ href: this.href, download: this.download, rel: this.rel, hidden: this.hidden }); },
        };
      },
    },
    url: {
      createObjectURL(blob) {
        const id = `blob:files18/${blobs.length}`;
        blobs.push({ id, blob });
        return id;
      },
      revokeObjectURL(id) { revoked.push(id); },
    },
    Blob: class FakeBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts?.type ?? '';
        this.size = parts.reduce((n, p) => n + p.byteLength, 0);
      }
    },
  };
}

test('FILES-18: accepts relative screenshots/ and /swg/screenshots/ while rejecting unsafe paths', () => {
  assert.deepEqual(Object.keys(screenshotsMod).sort(), [
    'SCREENSHOT_MIME_TYPES',
    'createScreenshotExporter',
    'isScreenshotPath',
    'sanitizeDownloadName',
    'screenshotMimeType',
  ]);

  for (const [p, mime] of [
    ['screenshots/screenShot0001.tga', 'image/x-tga'],
    ['SCREENSHOTS/Shot_02.TGA', 'image/x-tga'],
    ['screenshots/a.bmp', 'image/bmp'],
    ['screenshots/a.jpg', 'image/jpeg'],
    ['ScreenShots/a.JPEG', 'image/jpeg'],
    ['/swg/screenshots/screenShot0001.tga', 'image/x-tga'],
    ['/SWG/Screenshots/Shot_02.BmP', 'image/bmp'],
  ]) {
    assert.equal(isScreenshotPath(p), true, p);
    assert.equal(screenshotMimeType(p), mime, p);
  }

  for (const bad of [
    'screenshots/',
    'screenshots/.tga',
    'screenshots/..tga',
    'screenshots/a..b.tga',
    'screenshots/../options.cfg',
    'screenshots/sub/shot.tga',
    'screenshots/sub\\shot.tga',
    'screenshots/shot.tga\0.png',
    'screenshots/shot.png',
    'screenshots/shot.svg',
    'swg/screenshots/shot.jpg',
    '/screenshots/shot.jpg',
    'screenshots/' + 'a'.repeat(129) + '.jpg',
    '/swg/screenshots/../evil.tga',
  ]) {
    assert.equal(isScreenshotPath(bad), false, bad);
    assert.equal(screenshotMimeType(bad), null, bad);
  }
});

test('FILES-18: capture() accepts mount-relative screenshots/<name>.<ext>', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = makeFakeDom();
  const exp = createScreenshotExporter({ document: dom.document, url: dom.url, Blob: dom.Blob });
  const src = new Uint8Array([0x00, 0x00, 0x02, 0x00]);
  const entry = exp.capture('screenshots/frame_01.tga', src);
  assert.ok(entry);
  assert.equal(entry.path, 'screenshots/frame_01.tga');
  assert.equal(entry.filename, 'frame_01.tga');
  assert.equal(entry.mimeType, 'image/x-tga');
  assert.equal(entry.bytes, 4);
  assert.equal(entry.downloaded, true);
  src.fill(0xff);
  assert.deepEqual([...dom.blobs[0].blob.parts[0]], [0x00, 0x00, 0x02, 0x00]);
  assert.equal(dom.clicks[0].download, 'frame_01.tga');
  t.mock.timers.tick(0);
});

test('FILES-18: onFileWritten with missing or undefined data reads mount-relative path via userFs.readFile', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = makeFakeDom();
  const readCalls = [];
  const files = new Map([
    ['screenshots/one_arg.tga', new Uint8Array([1, 2, 3])],
    ['screenshots/explicit_undef.bmp', new Uint8Array([4, 5])],
    ['screenshots/abs_no_data.JPG', new Uint8Array([6, 7, 8, 9])],
  ]);
  const userFs = {
    readFile(rel) {
      readCalls.push(rel);
      return files.get(rel);
    },
    onFileWritten() { return 'persisted'; },
  };
  const exp = createScreenshotExporter({ document: dom.document, url: dom.url, Blob: dom.Blob });
  exp.attachToUserFs(userFs);

  assert.equal(userFs.onFileWritten('screenshots/one_arg.tga'), 'persisted');
  assert.equal(userFs.onFileWritten('screenshots/explicit_undef.bmp', undefined), 'persisted');
  assert.equal(userFs.onFileWritten('/SWG/screenshots/abs_no_data.JPG'), 'persisted');

  assert.deepEqual(readCalls, [
    'screenshots/one_arg.tga',
    'screenshots/explicit_undef.bmp',
    'screenshots/abs_no_data.JPG',
  ]);
  assert.deepEqual(exp.getHistory().map(h => h.filename), [
    'one_arg.tga',
    'explicit_undef.bmp',
    'abs_no_data.JPG',
  ]);
  assert.equal(dom.clicks.length, 3);
  t.mock.timers.tick(0);
});

test('FILES-18: onFileWritten handles async userFs.readFile Promise with maxBytes cap and zero unhandledRejections', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rejections = [];
  const onRej = r => rejections.push(r);
  process.on('unhandledRejection', onRej);
  try {
    const dom = makeFakeDom();
    let resolveAfterDetach;
    const exp = createScreenshotExporter({
      maxBytes: 4,
      document: dom.document,
      url: dom.url,
      Blob: dom.Blob,
    });
    const userFs = {
      readFile(rel) {
        if (rel === 'screenshots/ok.jpg') return Promise.resolve(new Uint8Array([1, 2, 3, 4]));
        if (rel === 'screenshots/big.jpg') return Promise.resolve(new Uint8Array([1, 2, 3, 4, 5]));
        if (rel === 'screenshots/rej.jpg') return Promise.reject(new Error('idb read failed'));
        if (rel === 'screenshots/late.jpg') return new Promise(r => { resolveAfterDetach = r; });
        return null;
      },
      onFileWritten() { return 'ok'; },
    };
    const detach = exp.attachToUserFs(userFs);

    assert.equal(userFs.onFileWritten('screenshots/ok.jpg'), 'ok');
    assert.equal(userFs.onFileWritten('screenshots/big.jpg'), 'ok');
    assert.equal(userFs.onFileWritten('screenshots/rej.jpg'), 'ok');
    assert.equal(userFs.onFileWritten('screenshots/late.jpg'), 'ok');
    await new Promise(r => setImmediate(r));
    detach();
    resolveAfterDetach(new Uint8Array([9, 9]));
    await new Promise(r => setImmediate(r));
    assert.deepEqual(exp.getHistory().map(h => h.filename), ['ok.jpg']);
    assert.equal(dom.clicks.length, 1);
    assert.deepEqual(rejections, []);
    t.mock.timers.tick(0);
  } finally {
    process.off('unhandledRejection', onRej);
  }
});

test('FILES-18: non-screenshot or unsafe paths never call readFile; readFile errors and oversize bytes are isolated', () => {
  const readCalls = [];
  const exp = createScreenshotExporter({ maxBytes: 4, autoDownload: false });
  const userFs = {
    readFile(rel) {
      readCalls.push(rel);
      if (rel === 'screenshots/throw.tga') throw new Error('enoent');
      if (rel === 'screenshots/big.tga') return new Uint8Array(8);
      if (rel === 'screenshots/empty.tga') return new Uint8Array(0);
      return null;
    },
    onFileWritten() { return 'saved'; },
  };
  exp.attachToUserFs(userFs);

  for (const skip of [
    'options.cfg',
    'screenshots/../options.cfg',
    'screenshots/sub\\x.tga',
    'screenshots/x\0.tga',
    'screenshots/x.png',
  ]) {
    assert.equal(userFs.onFileWritten(skip), 'saved');
  }
  assert.deepEqual(readCalls, []);

  assert.equal(userFs.onFileWritten('screenshots/throw.tga'), 'saved');
  assert.equal(userFs.onFileWritten('screenshots/big.tga'), 'saved');
  assert.equal(userFs.onFileWritten('screenshots/empty.tga'), 'saved');
  assert.equal(userFs.onFileWritten('screenshots/ok.tga', null), 'saved');
  assert.equal(readCalls.length, 3);
  assert.equal(exp.getHistory().length, 0);
});
