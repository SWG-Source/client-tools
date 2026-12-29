import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCREENSHOT_MIME_TYPES,
  createScreenshotExporter,
  isScreenshotPath,
  sanitizeDownloadName,
  screenshotMimeType,
} from '../public/native/screenshots.mjs';

const ALLOWED_MIMES = new Set(Object.values(SCREENSHOT_MIME_TYPES));
const SAFE_BASENAME_INVARIANT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(tga|bmp|jpe?g)$/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function makeFakeDom(overrides = {}) {
  const created = [];
  const revoked = [];
  const clicks = [];
  const blobs = [];
  const doc = overrides.document !== undefined ? overrides.document : {
    body: {
      children: [],
      appendChild() { throw new Error('must not append overlay elements to document.body'); },
    },
    documentElement: {
      children: [],
      appendChild() { throw new Error('must not append overlay elements to document.documentElement'); },
    },
    createElement(tag) {
      if (overrides.onCreateElement) return overrides.onCreateElement(tag, { created, clicks });
      const el = {
        tag,
        href: '',
        download: '',
        rel: '',
        hidden: false,
        style: overrides.omitStyle ? undefined : overrides.nullStyle ? null : {},
        click() {
          if (overrides.onClick) return overrides.onClick(this);
          clicks.push({
            tag: this.tag,
            href: this.href,
            download: this.download,
            rel: this.rel,
            hidden: this.hidden,
            display: this.style?.display,
          });
        },
      };
      created.push(el);
      return el;
    },
  };
  const url = overrides.url !== undefined ? overrides.url : {
    createObjectURL(blob) {
      if (overrides.onCreateObjectURL) return overrides.onCreateObjectURL(blob);
      const id = `blob:edge/${blobs.length}`;
      blobs.push({ id, blob });
      return id;
    },
    revokeObjectURL(id) {
      if (overrides.onRevokeObjectURL) return overrides.onRevokeObjectURL(id);
      revoked.push(id);
    },
  };
  class FakeBlob {
    constructor(parts, options) {
      if (overrides.onBlob) overrides.onBlob(parts, options);
      this.parts = parts;
      this.type = options?.type ?? '';
      this.size = parts.reduce((sum, p) => sum + p.byteLength, 0);
    }
  }
  const BlobCtor = overrides.Blob !== undefined ? overrides.Blob : FakeBlob;
  return { doc, url, Blob: BlobCtor, created, revoked, clicks, blobs };
}

function trackUnhandledRejections() {
  const seen = [];
  const handler = reason => { seen.push(reason); };
  process.on('unhandledRejection', handler);
  return {
    seen,
    stop() { process.off('unhandledRejection', handler); },
  };
}

test('isScreenshotPath enforces length bounds, control/unicode chars, null bytes, and path-confusion attacks', () => {
  const accepted = [
    '/swg/screenshots/' + 'a'.repeat(128) + '.jpg',
    '/swg/screenshots/' + 'a' + '._-'.repeat(42) + 'z.jpeg',
    '/swg/screenshots/a_.jpg',
    '/swg/screenshots/a-.tga',
    '/swg/screenshots/a.b.c.jpeg',
    // Current HEAD has no Windows DOS reserved-name denylist.
    '/swg/screenshots/CON.jpg',
    '/swg/screenshots/NUL.bmp',
  ];
  for (const path of accepted) {
    assert.equal(isScreenshotPath(path), true, `expected accept: ${path}`);
  }

  const rejected = [
    // Exotic non-strings including string-coercible objects.
    true,
    false,
    0n,
    NaN,
    Symbol('/swg/screenshots/a.jpg'),
    {},
    ['/swg/screenshots/a.jpg'],
    { toString: () => '/swg/screenshots/a.jpg' },
    // Stem starting character and length boundary.
    '/swg/screenshots/-shot.jpg',
    '/swg/screenshots/_shot.jpg',
    '/swg/screenshots/ shot.jpg',
    '/swg/screenshots/.hidden.jpg',
    '/swg/screenshots/' + 'a' + '._-'.repeat(42) + 'zz.jpg', // 129 chars
    // Control chars, CRLF, whitespace.
    '/swg/screenshots/shot\x01.jpg',
    '/swg/screenshots/shot\x07.jpg',
    '/swg/screenshots/shot\x08.jpg',
    '/swg/screenshots/shot\t.jpg',
    '/swg/screenshots/shot\r.jpg',
    '/swg/screenshots/shot\r\n.jpg',
    '/swg/screenshots/shot\x1b[31m.jpg',
    '/swg/screenshots/shot\x7f.jpg',
    '/swg/screenshots/shot\u00a0.jpg',
    ' /swg/screenshots/shot.jpg',
    '/swg/screenshots/shot.jpg ',
    '\n/swg/screenshots/shot.jpg',
    '/swg/screenshots/shot.jpg\n',
    // Unicode homoglyphs, bidi override, zero-width space, emoji.
    '/swg/screenshots/\u202egpj.exe.jpg',
    '/swg/screenshots/shot\u200b.jpg',
    '／swg／screenshots／shot.jpg',
    '/swg/screenshots/shot．jpg',
    '/swg/screenshots/а.jpg', // Cyrillic 'a'
    '/swg/screenshots/🎮.jpg',
    // Null bytes in prefix, stem, and extension.
    '/\0swg/screenshots/shot.jpg',
    '/swg/screenshots/sh\0ot.jpg',
    '/swg/screenshots/shot.j\0pg',
    // Single-dot segments, URL wrappers, query/fragment, encoded slashes.
    '/swg/screenshots/./shot.jpg',
    '/swg/./screenshots/shot.jpg',
    '/swg/screenshots/a/../b.jpg',
    'file:///swg/screenshots/shot.jpg',
    '/swg/screenshots/shot.jpg?download=1',
    '/swg/screenshots/shot.jpg#frag',
    '/swg/screenshots/a%2fb.jpg',
    '/swg/screenshots/a%5cb.jpg',
    '/swg/screenshots/a%00b.jpg',
    '/swg/screenshots/shot.jpg.',
    '/swg/screenshots/a..jpg',
    '/swg/screenshots/shot..bmp',
  ];
  for (const path of rejected) {
    assert.equal(isScreenshotPath(path), false, `expected reject: ${String(path)}`);
  }
});

test('screenshotMimeType guards prototype keys, unsupported formats, double extensions, and stays consistent with isScreenshotPath', () => {
  assert.ok(Object.isFrozen(SCREENSHOT_MIME_TYPES));
  assert.throws(() => { SCREENSHOT_MIME_TYPES.png = 'image/png'; }, TypeError);
  assert.deepEqual(Object.keys(SCREENSHOT_MIME_TYPES).sort(), ['bmp', 'jpeg', 'jpg', 'tga']);

  // Prototype-property lookups must never resolve.
  for (const ext of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
    assert.equal(screenshotMimeType(`/swg/screenshots/shot.${ext}`), null, ext);
  }

  // Unsupported or ambiguous image extensions.
  for (const ext of ['png', 'webp', 'gif', 'ico', 'tiff', 'jfif', 'pjpeg', 'jpe', 'x-tga', 'avif', 'heic', 'svgz']) {
    assert.equal(screenshotMimeType(`/swg/screenshots/shot.${ext}`), null, ext);
  }

  // Double extensions use strictly the trailing allow-listed extension.
  assert.equal(screenshotMimeType('/swg/screenshots/shot.jpg.bmp'), 'image/bmp');
  assert.equal(screenshotMimeType('/swg/screenshots/shot.svg.jpg'), 'image/jpeg');
  assert.equal(screenshotMimeType('/swg/screenshots/shot.exe.tga'), 'image/x-tga');
  assert.equal(screenshotMimeType('/swg/screenshots/shot.jpg.exe'), null);

  // Mixed casing and stem-length boundary.
  assert.equal(screenshotMimeType('/swg/screenshots/x.tGa'), 'image/x-tga');
  assert.equal(screenshotMimeType('/swg/screenshots/x.jPeG'), 'image/jpeg');
  assert.equal(screenshotMimeType('/swg/screenshots/x.jPg'), 'image/jpeg');
  assert.equal(screenshotMimeType('/swg/screenshots/x.bMp'), 'image/bmp');
  assert.equal(screenshotMimeType('/swg/screenshots/' + 'm'.repeat(128) + '.tga'), 'image/x-tga');
  assert.equal(screenshotMimeType('/swg/screenshots/' + 'm'.repeat(129) + '.tga'), null);

  // Invariant across mixed inputs.
  const matrix = [
    null,
    undefined,
    42,
    { toString: () => '/swg/screenshots/a.jpg' },
    '/swg/screenshots/a.jpg',
    '/swg/screenshots/a.jpg\0',
    '/swg/screenshots/a.jpg?x=1',
    '/swg/screenshots/a.jpg#h',
    '/swg/screenshots/\u202ea.jpg',
    '/swg/screenshots/a.bmp',
    '/swg/screenshots/a.tga',
    '/swg/screenshots/a.jpeg',
    '/swg/screenshots/a.png',
    '/swg/screenshots/../a.jpg',
  ];
  for (const input of matrix) {
    const valid = isScreenshotPath(input);
    const mime = screenshotMimeType(input);
    if (valid) {
      assert.ok(ALLOWED_MIMES.has(mime), `unexpected mime ${mime} for ${input}`);
    } else {
      assert.equal(mime, null, `expected null mime for ${String(input)}`);
    }
  }
});

test('sanitizeDownloadName handles traversal, null bytes, control/bidi chars, reserved names, max length, and casing asymmetry', () => {
  // Path traversal and mixed separators.
  assert.equal(sanitizeDownloadName('../../../etc/passwd.jpg'), 'passwd.jpg');
  assert.equal(sanitizeDownloadName('..\\..\\secret\\shot.bmp'), 'shot.bmp');
  assert.equal(sanitizeDownloadName('/a\\b/c\\shot.tga'), 'shot.tga');
  assert.equal(sanitizeDownloadName('/swg/screenshots/shot.jpg/'), null);
  assert.equal(sanitizeDownloadName('.'), null);
  assert.equal(sanitizeDownloadName('..'), null);

  // Null bytes in prefix, stem, extension, or trailing position.
  assert.equal(sanitizeDownloadName('/swg\0/screenshots/shot.jpg'), null);
  assert.equal(sanitizeDownloadName('sh\0ot.jpg'), null);
  assert.equal(sanitizeDownloadName('shot.j\0pg'), null);
  assert.equal(sanitizeDownloadName('shot.jpg\0'), null);

  // Control characters, CRLF header injection, ANSI escape, bidi RLO, emoji.
  assert.equal(sanitizeDownloadName('shot\r\nContent-Type: text/html.jpg'), 'html.jpg');
  assert.equal(sanitizeDownloadName('shot\r\nX-Injected: 1.jpg'), 'shot__X-Injected__1.jpg');
  assert.equal(sanitizeDownloadName('shot\x01\x02\x1b[31m\x7f.jpg'), 'shot____31m.jpg');
  assert.equal(sanitizeDownloadName('\x01\x02\x03.jpg'), null);
  assert.equal(sanitizeDownloadName('\u202egpj.exe.jpg'), 'gpj.exe.jpg');
  assert.equal(sanitizeDownloadName('\u200b.jpg'), null);
  assert.equal(sanitizeDownloadName('🎮.jpg'), null);

  // Separator-only / punctuation-only stems collapse to null.
  for (const bad of ['.jpg', '-.jpg', '_.jpg', '---.jpg', '._-._-.jpg', '   .jpg', '!!!.jpg']) {
    assert.equal(sanitizeDownloadName(bad), null, bad);
  }

  // Current HEAD does not block Windows DOS reserved device names.
  for (const reserved of ['CON.jpg', 'con.JPG', 'PRN.bmp', 'AUX.tga', 'NUL.jpeg', 'COM1.jpg', 'LPT9.jpg', 'CON.foo.jpg']) {
    assert.equal(sanitizeDownloadName(`/swg/screenshots/${reserved}`), reserved);
  }

  // Max-length boundaries and trim-before-slice behavior.
  const exact128 = 'a'.repeat(128) + '.jpeg';
  assert.equal(sanitizeDownloadName(`/swg/screenshots/${exact128}`), exact128);
  assert.equal(sanitizeDownloadName('/swg/screenshots/' + 'a'.repeat(129) + '.jpg'), 'a'.repeat(128) + '.jpg');
  // Fallback path trims trailing [._-]+ BEFORE slicing to 128, so index 127 '_' survives.
  const trimBeforeSlice = sanitizeDownloadName('/swg/screenshots/' + 'a'.repeat(127) + '_b!.jpg');
  assert.equal(trimBeforeSlice, 'a'.repeat(127) + '_.jpg');
  assert.equal(trimBeforeSlice.length, 128 + 4);

  // Huge input stays linear and bounded (no catastrophic regex backtracking).
  const huge = 'a_!'.repeat(35000) + '.jpg';
  const hugeSanitized = sanitizeDownloadName(huge);
  assert.ok(hugeSanitized !== null);
  assert.ok(hugeSanitized.length <= 132);
  assert.ok(SAFE_BASENAME_INVARIANT_RE.test(hugeSanitized));

  // Fast-path vs fallback-path asymmetry (trailing separator & extension case).
  assert.equal(sanitizeDownloadName('a_.jpg'), 'a_.jpg');
  assert.equal(sanitizeDownloadName('a_!.jpg'), 'a.jpg');
  assert.equal(sanitizeDownloadName('Shot.JPG'), 'Shot.JPG');
  assert.equal(sanitizeDownloadName('Shot (1).JPG'), 'Shot__1.jpg');

  // Prototype extensions and exotic non-string inputs.
  for (const ext of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
    assert.equal(sanitizeDownloadName(`shot.${ext}`), null, ext);
  }
  for (const input of [undefined, 123, true, {}, [], Symbol('x'), { toString: () => 'shot.jpg' }]) {
    assert.equal(sanitizeDownloadName(input), null, String(input));
  }

  // Output safety invariant across arbitrary adversarial inputs.
  const samples = [
    '../../../etc/a..b.jpg',
    'a\r\nb\x1b[0m\u202ec.tga',
    'foo...bar...baz.bmp',
    'C:\\Users\\test\\shot (2) .. final.JPEG',
    '...' + 'z'.repeat(250) + '...jpg',
    'a. .b.jpg',
  ];
  for (const sample of samples) {
    const out = sanitizeDownloadName(sample);
    assert.ok(out !== null, `expected non-null for ${sample}`);
    assert.ok(SAFE_BASENAME_INVARIANT_RE.test(out), `unsafe output: ${out}`);
    assert.ok(!out.includes('..'), `contains ..: ${out}`);
    assert.ok(!out.includes('/') && !out.includes('\\'), `contains slash: ${out}`);
    assert.ok(!CONTROL_CHAR_RE.test(out), `contains control char: ${out}`);
  }
});

test('capture rejects empty, null, malformed, spoofed-view, and detached-buffer inputs', () => {
  const dom = makeFakeDom();
  const exporter = createScreenshotExporter({
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
  });

  const invalidData = [
    new ArrayBuffer(0),
    new DataView(new ArrayBuffer(0)),
    new SharedArrayBuffer(0),
    new Int32Array(0),
    new Float64Array(0),
    null,
    undefined,
    '',
    'fake bytes',
    {},
    [],
    [1, 2, 3],
    123,
    true,
    new Map(),
    new Set(),
    { byteLength: 10 },
    { buffer: new ArrayBuffer(4), byteOffset: 0, byteLength: 4 },
  ];

  for (const data of invalidData) {
    assert.equal(exporter.capture('/swg/screenshots/bad.jpg', data), null);
  }

  // Both a detached Uint8Array view and a raw detached ArrayBuffer return null safely.
  const detached = new ArrayBuffer(8);
  const detachedView = new Uint8Array(detached);
  detachedView.fill(0xaa);
  detached.transfer();
  assert.equal(exporter.capture('/swg/screenshots/detached_view.jpg', detachedView), null);
  assert.equal(exporter.capture('/swg/screenshots/detached_buf.jpg', detached), null);
  const detachedFs = { onFileWritten: () => 'ok' };
  exporter.attachToUserFs(detachedFs);
  assert.equal(detachedFs.onFileWritten('/swg/screenshots/detached_buf.jpg', detached), 'ok');

  // Invalid paths with valid payload bytes.
  const validBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  for (const badPath of [
    '/swg/screenshots/../evil.jpg',
    '/swg/screenshots/shot.svg',
    '/swg/screenshots/shot.jpg\0.png',
    '/swg/screenshots/' + 'a'.repeat(129) + '.jpg',
  ]) {
    assert.equal(exporter.capture(badPath, validBytes), null, badPath);
  }

  assert.equal(exporter.getHistory().length, 0);
  assert.equal(dom.blobs.length, 0);
  assert.equal(dom.created.length, 0);
  assert.equal(dom.clicks.length, 0);
});

test('capture handles sub-views, snapshot isolation, corrupt/disguised payloads, and oversized buffers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = makeFakeDom();
  const exporter = createScreenshotExporter({
    maxHistory: 4,
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
  });

  // 1. Sub-view over ArrayBuffer with non-zero byteOffset (must not leak neighbor bytes).
  const backing = new Uint8Array([0xee, 0xee, 0x11, 0x22, 0x33, 0xff, 0xff]);
  const sub = backing.subarray(2, 5);
  const e1 = exporter.capture('/swg/screenshots/sub_ab.tga', sub);
  assert.equal(e1.bytes, 3);
  backing.fill(0x00); // Mutate source after capture.
  assert.deepEqual([...dom.blobs[0].blob.parts[0]], [0x11, 0x22, 0x33]);
  assert.notEqual(dom.blobs[0].blob.parts[0], sub);

  // 2. Sub-view over SharedArrayBuffer with non-zero byteOffset.
  const sab = new SharedArrayBuffer(10);
  const sabAll = new Uint8Array(sab);
  sabAll.set([9, 9, 9, 4, 5, 6, 7, 8, 9, 9]);
  const sabSub = new Uint8Array(sab, 3, 5);
  const e2 = exporter.capture('/swg/screenshots/sub_sab.bmp', sabSub);
  assert.equal(e2.bytes, 5);
  sabAll.fill(0);
  assert.ok(dom.blobs[1].blob.parts[0].buffer instanceof ArrayBuffer);
  assert.deepEqual([...dom.blobs[1].blob.parts[0]], [4, 5, 6, 7, 8]);

  // 3. DataView sub-range (not Uint8Array).
  const dvBuf = new Uint8Array([0xaa, 0x42, 0x4d, 0x99, 0xbb]).buffer;
  const dv = new DataView(dvBuf, 1, 3);
  const e3 = exporter.capture('/swg/screenshots/dataview.bmp', dv);
  assert.equal(e3.bytes, 3);
  assert.deepEqual([...dom.blobs[2].blob.parts[0]], [0x42, 0x4d, 0x99]);

  // 4. Corrupt / HTML-SVG disguised payload keeps explicit extension MIME (no sniffing).
  const disguised = new TextEncoder().encode('<html><script>alert(1)</script></html>');
  const e4 = exporter.capture('/swg/screenshots/not_really_a_jpeg.jpg', disguised);
  assert.equal(e4.mimeType, 'image/jpeg');
  assert.equal(dom.blobs[3].blob.type, 'image/jpeg');
  assert.equal(dom.clicks[3].download, 'not_really_a_jpeg.jpg');

  // 5. Oversized buffer (16 MiB) preserves size, edge bytes, and stays isolated.
  const size16MiB = 16 * 1024 * 1024;
  const huge = new Uint8Array(size16MiB);
  huge[0] = 0xde;
  huge[size16MiB - 1] = 0xad;
  const e5 = exporter.capture('/swg/screenshots/oversized.tga', huge);
  assert.equal(e5.bytes, size16MiB);
  huge[0] = 0x00;
  huge[size16MiB - 1] = 0x00;
  const copied = dom.blobs[4].blob.parts[0];
  assert.equal(copied.byteLength, size16MiB);
  assert.equal(copied[0], 0xde);
  assert.equal(copied[size16MiB - 1], 0xad);
  assert.equal(exporter.getHistory().length, 4);

  t.mock.timers.tick(0);
  assert.equal(dom.revoked.length, 5);
});

test('download anchor stays detached, handles absent style/APIs, and revokes URLs safely on click throw or delay', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // Absent style and documentElement/body appendChild guards.
  for (const domOpts of [{ omitStyle: true }, { nullStyle: true }, {}]) {
    const dom = makeFakeDom(domOpts);
    const exporter = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });
    const entry = exporter.capture('/swg/screenshots/anchor.jpg', new Uint8Array([1, 2]));
    assert.equal(entry.downloaded, true);
    assert.equal(dom.clicks.length, 1);
    assert.equal(dom.clicks[0].tag, 'a');
    assert.equal(dom.clicks[0].rel, 'noopener noreferrer');
    assert.equal(dom.clicks[0].hidden, true);
    if (!domOpts.omitStyle && !domOpts.nullStyle) {
      assert.equal(dom.clicks[0].display, 'none');
    }
    t.mock.timers.tick(0);
    assert.deepEqual(dom.revoked, ['blob:edge/0']);
  }

  // Missing or partial browser APIs degrade to downloaded: false without throwing.
  const partialConfigs = [
    { document: null, url: makeFakeDom().url, Blob: makeFakeDom().Blob },
    { document: {}, url: makeFakeDom().url, Blob: makeFakeDom().Blob },
    { document: makeFakeDom().doc, url: null, Blob: makeFakeDom().Blob },
    { document: makeFakeDom().doc, url: {}, Blob: makeFakeDom().Blob },
    { document: makeFakeDom().doc, url: makeFakeDom().url, Blob: null },
  ];
  for (const cfg of partialConfigs) {
    const seen = [];
    const exporter = createScreenshotExporter({ ...cfg, onCapture: e => seen.push(e) });
    const entry = exporter.capture('/swg/screenshots/noapi.bmp', new Uint8Array([5]));
    assert.equal(entry.downloaded, false);
    assert.equal(exporter.getHistory().length, 1);
    assert.equal(seen.length, 1);
  }

  // Missing revokeObjectURL still downloads cleanly.
  const noRevokeDom = makeFakeDom({
    url: { createObjectURL: () => 'blob:edge/keep', revokeObjectURL: undefined },
  });
  const noRevokeExp = createScreenshotExporter({
    document: noRevokeDom.doc,
    url: noRevokeDom.url,
    Blob: noRevokeDom.Blob,
  });
  assert.equal(noRevokeExp.capture('/swg/screenshots/keep.jpg', new Uint8Array([1])).downloaded, true);
  assert.equal(noRevokeDom.clicks.length, 1);

  // Delayed revokeObjectURL does not fire synchronously and revokes every burst URL once.
  const delayDom = makeFakeDom();
  const delayExp = createScreenshotExporter({
    document: delayDom.doc,
    url: delayDom.url,
    Blob: delayDom.Blob,
    revokeDelayMs: 25,
  });
  for (let i = 0; i < 5; i++) {
    delayExp.capture(`/swg/screenshots/burst_${i}.jpg`, new Uint8Array([i + 1]));
  }
  assert.equal(delayDom.revoked.length, 0);
  t.mock.timers.tick(24);
  assert.equal(delayDom.revoked.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(delayDom.revoked, [
    'blob:edge/0',
    'blob:edge/1',
    'blob:edge/2',
    'blob:edge/3',
    'blob:edge/4',
  ]);

  // When anchor.click() throws, finally still schedules URL.revokeObjectURL().
  const clickThrowDom = makeFakeDom({
    onClick() { throw new Error('click blocked'); },
  });
  const clickThrowExp = createScreenshotExporter({
    document: clickThrowDom.doc,
    url: clickThrowDom.url,
    Blob: clickThrowDom.Blob,
    revokeDelayMs: 0,
  });
  assert.throws(
    () => clickThrowExp.capture('/swg/screenshots/clickerr.jpg', new Uint8Array([1])),
    /click blocked/,
  );
  t.mock.timers.tick(0);
  assert.deepEqual(clickThrowDom.revoked, ['blob:edge/0']);

  // autoDownload: false never invokes Blob, createObjectURL, or createElement.
  const throwingDom = makeFakeDom({
    onBlob() { throw new Error('blob boom'); },
    onCreateObjectURL() { throw new Error('url boom'); },
    onCreateElement() { throw new Error('el boom'); },
  });
  const passiveExp = createScreenshotExporter({
    autoDownload: false,
    document: throwingDom.doc,
    url: throwingDom.url,
    Blob: throwingDom.Blob,
  });
  assert.equal(passiveExp.capture('/swg/screenshots/passive.tga', new Uint8Array([7])).downloaded, false);
});

test('createScreenshotExporter validates degenerate options and tolerates absent global browser APIs', () => {
  for (const badMax of [NaN, Infinity, -Infinity, '3', null, true, {}]) {
    assert.throws(() => createScreenshotExporter({ maxHistory: badMax }), RangeError, String(badMax));
  }
  for (const badCb of [null, 123, {}, []]) {
    assert.throws(() => createScreenshotExporter({ onCapture: badCb }), TypeError, String(badCb));
  }

  // maxHistory: 1 retains strictly the latest capture.
  const one = createScreenshotExporter({ maxHistory: 1, autoDownload: false });
  one.capture('/swg/screenshots/first.jpg', new Uint8Array([1]));
  one.capture('/swg/screenshots/second.jpg', new Uint8Array([2]));
  assert.deepEqual(one.getHistory().map(h => h.filename), ['second.jpg']);

  // Default globals absent does not throw on construct or capture.
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedUrl = Object.getOwnPropertyDescriptor(globalThis, 'URL');
  const savedBlob = Object.getOwnPropertyDescriptor(globalThis, 'Blob');
  try {
    Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'URL', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'Blob', { value: undefined, configurable: true });
    const exp = createScreenshotExporter();
    const entry = exp.capture('/swg/screenshots/headless.jpg', new Uint8Array([1, 2, 3]));
    assert.equal(entry.downloaded, false);
  } finally {
    if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc);
    else delete globalThis.document;
    if (savedUrl) Object.defineProperty(globalThis, 'URL', savedUrl);
    else delete globalThis.URL;
    if (savedBlob) Object.defineProperty(globalThis, 'Blob', savedBlob);
    else delete globalThis.Blob;
  }
});

test('browser API throws produce zero unhandled rejections and revoke URLs on createElement throw', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tracker = trackUnhandledRejections();
  try {
    await t.test('Blob constructor throw propagates directly and is isolated via attachToUserFs', () => {
      const dom = makeFakeDom({ onBlob() { throw new Error('Blob OOM'); } });
      const exp = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });
      assert.throws(() => exp.capture('/swg/screenshots/blob.jpg', new Uint8Array([1])), /Blob OOM/);
      assert.equal(exp.getHistory().length, 0);

      const userFs = { onFileWritten: () => 'ok' };
      exp.attachToUserFs(userFs);
      assert.equal(userFs.onFileWritten('/swg/screenshots/blob2.jpg', new Uint8Array([1])), 'ok');
      assert.equal(exp.getHistory().length, 0);
    });

    await t.test('URL.createObjectURL throw propagates directly and is isolated via attachToUserFs', () => {
      const dom = makeFakeDom({ onCreateObjectURL() { throw new Error('createObjectURL failed'); } });
      const exp = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });
      assert.throws(() => exp.capture('/swg/screenshots/url.jpg', new Uint8Array([1])), /createObjectURL failed/);

      const userFs = { onFileWritten: () => 'saved' };
      exp.attachToUserFs(userFs);
      assert.equal(userFs.onFileWritten('/swg/screenshots/url2.jpg', new Uint8Array([1])), 'saved');
      assert.equal(exp.getHistory().length, 0);
      assert.deepEqual(dom.revoked, []);
    });

    await t.test('document.createElement throw still revokes the just-created object URL', () => {
      const dom = makeFakeDom({ onCreateElement() { throw new Error('createElement failed'); } });
      const exp = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });
      assert.throws(() => exp.capture('/swg/screenshots/el.jpg', new Uint8Array([1])), /createElement failed/);
      assert.equal(dom.blobs.length, 1);

      const userFs = { onFileWritten: () => 'persisted' };
      exp.attachToUserFs(userFs);
      assert.equal(userFs.onFileWritten('/swg/screenshots/el2.jpg', new Uint8Array([1])), 'persisted');
      assert.equal(dom.blobs.length, 2);

      t.mock.timers.tick(0);
      // createObjectURL runs inside try/finally in triggerDownload, so both URLs are revoked.
      assert.deepEqual(dom.revoked, ['blob:edge/0', 'blob:edge/1']);
    });

    await t.test('anchor.click throw revokes URL and is isolated via attachToUserFs', () => {
      const dom = makeFakeDom({ onClick() { throw new Error('click failed'); } });
      const exp = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });
      const userFs = { onFileWritten: () => 'done' };
      exp.attachToUserFs(userFs);
      assert.equal(userFs.onFileWritten('/swg/screenshots/click.bmp', new Uint8Array([1, 2])), 'done');
      assert.equal(exp.getHistory().length, 0);
      t.mock.timers.tick(0);
      assert.deepEqual(dom.revoked, ['blob:edge/0']);
    });

    await t.test('URL.revokeObjectURL synchronous throw inside timer is swallowed safely', () => {
      const dom = makeFakeDom({ onRevokeObjectURL() { throw new Error('revoke boom'); } });
      const exp = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob, revokeDelayMs: 0 });
      const entry = exp.capture('/swg/screenshots/revoke.tga', new Uint8Array([3, 4]));
      assert.equal(entry.downloaded, true);
      t.mock.timers.tick(0);
    });

    await t.test('throwing now() skips history and onCapture after download already triggered', () => {
      let called = false;
      const dom = makeFakeDom();
      const exp = createScreenshotExporter({
        document: dom.doc,
        url: dom.url,
        Blob: dom.Blob,
        now() { throw new Error('clock boom'); },
        onCapture() { called = true; },
      });
      assert.throws(() => exp.capture('/swg/screenshots/clock.jpg', new Uint8Array([9])), /clock boom/);
      assert.equal(dom.clicks.length, 1);
      assert.equal(exp.getHistory().length, 0);
      assert.equal(called, false);

      const userFs = { onFileWritten: () => 'ok' };
      exp.attachToUserFs(userFs);
      assert.equal(userFs.onFileWritten('/swg/screenshots/clock2.jpg', new Uint8Array([9])), 'ok');
      assert.equal(dom.clicks.length, 2);
      assert.equal(exp.getHistory().length, 0);
      t.mock.timers.tick(0);
      assert.equal(dom.revoked.length, 2);
    });

    assert.deepEqual(tracker.seen, []);
  } finally {
    tracker.stop();
  }
});

test('attachToUserFs edge cases preserve descriptors, handle primitives/prototypes, and avoid clobbering third-party wrappers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tracker = trackUnhandledRejections();
  try {
    const dom = makeFakeDom();
    const exp = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });

    // Primitives and nullish values return safe no-op detach functions.
    for (const target of [undefined, null, 'str', 42, true, Symbol('fs')]) {
      const detach = exp.attachToUserFs(target);
      assert.equal(typeof detach, 'function');
      assert.doesNotThrow(() => detach());
    }

    // Non-writable descriptor without setter is untouched.
    const locked = {};
    const lockedHandler = () => 'locked';
    Object.defineProperty(locked, 'onFileWritten', { value: lockedHandler, writable: false, configurable: false });
    const lockedDetach = exp.attachToUserFs(locked);
    assert.equal(locked.onFileWritten, lockedHandler);
    assert.doesNotThrow(() => lockedDetach());

    // Non-function own value is restored verbatim on detach.
    const nonFn = { onFileWritten: 42 };
    const nonFnDetach = exp.attachToUserFs(nonFn);
    assert.equal(nonFn.onFileWritten('/swg/screenshots/nonfn.jpg', new Uint8Array([1])), undefined);
    nonFnDetach();
    assert.equal(nonFn.onFileWritten, 42);

    // Inherited prototype handler is invoked with original receiver and exposed again after detach.
    const protoCalls = [];
    const proto = {
      onFileWritten(path, data, extra) {
        protoCalls.push({ id: this.id, path, len: data.byteLength, extra });
        return 'proto-ok';
      },
    };
    const child = Object.create(proto);
    child.id = 'c1';
    assert.equal(Object.hasOwn(child, 'onFileWritten'), false);
    const childDetach = exp.attachToUserFs(child);
    assert.equal(child.onFileWritten('/swg/screenshots/proto.jpg', new Uint8Array([1, 2]), 'meta'), 'proto-ok');
    assert.equal(Object.hasOwn(child, 'onFileWritten'), true);
    childDetach();
    assert.equal(Object.hasOwn(child, 'onFileWritten'), false);
    assert.equal(child.onFileWritten, proto.onFileWritten);
    assert.deepEqual(protoCalls, [{ id: 'c1', path: '/swg/screenshots/proto.jpg', len: 2, extra: 'meta' }]);

    // Re-attach after detach yields a working fresh detach function.
    const secondDetach = exp.attachToUserFs(child);
    assert.notEqual(secondDetach, childDetach);
    child.onFileWritten('/swg/screenshots/reattach.bmp', new Uint8Array([3]));
    secondDetach();

    // Accessor descriptor (getter + setter) wraps and restores cleanly.
    let slot = () => 'accessor-ok';
    const origSlot = slot;
    const acc = {};
    Object.defineProperty(acc, 'onFileWritten', {
      get: () => slot,
      set: v => { slot = v; },
      configurable: true,
    });
    const accDetach = exp.attachToUserFs(acc);
    assert.equal(acc.onFileWritten('/swg/screenshots/acc.tga', new Uint8Array([8])), 'accessor-ok');
    accDetach();
    assert.equal(slot, origSlot);

    // Third-party wrapper installed later is NOT clobbered by detach().
    const shared = { onFileWritten: () => 'orig' };
    const detachA = exp.attachToUserFs(shared);
    const thirdParty = () => 'third';
    shared.onFileWritten = thirdParty;
    detachA();
    assert.equal(shared.onFileWritten, thirdParty);

    // Async caller invoking wrapped handler while browser APIs throw yields zero unhandled rejections.
    const failDom = makeFakeDom({
      onBlob() { throw new Error('async-caller blob boom'); },
    });
    const failExp = createScreenshotExporter({ document: failDom.doc, url: failDom.url, Blob: failDom.Blob });
    const asyncFs = { onFileWritten: () => 'persisted-async' };
    failExp.attachToUserFs(asyncFs);
    const res = await Promise.resolve().then(() => asyncFs.onFileWritten('/swg/screenshots/async.jpg', new Uint8Array([1])));
    assert.equal(res, 'persisted-async');

    t.mock.timers.tick(0);
    assert.deepEqual(tracker.seen, []);
  } finally {
    tracker.stop();
  }
});

test('detach revokes pending ObjectURLs and clears 60s revoke timers cleanly without double-revoking', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = makeFakeDom();
  const exp = createScreenshotExporter({
    document: dom.doc,
    url: dom.url,
    Blob: dom.Blob,
    revokeDelayMs: 60_000,
  });

  const fs1 = {};
  const fs2 = {};
  const detach1 = exp.attachToUserFs(fs1);
  const detach2 = exp.attachToUserFs(fs2);

  fs1.onFileWritten('/swg/screenshots/one.jpg', new Uint8Array([1, 2]));
  fs2.onFileWritten('/swg/screenshots/two.jpg', new Uint8Array([3, 4]));
  assert.deepEqual(dom.revoked, []);

  // Detaching one attachment while another remains active preserves pending URLs.
  detach1();
  detach1();
  assert.deepEqual(dom.revoked, []);

  // Detaching the final attachment revokes all pending URLs immediately and cancels timers.
  detach2();
  assert.deepEqual(dom.revoked, ['blob:edge/0', 'blob:edge/1']);

  // Repeated detach and elapsed 60s timer do not double-revoke.
  detach2();
  t.mock.timers.tick(60_000);
  assert.deepEqual(dom.revoked, ['blob:edge/0', 'blob:edge/1']);

  // Throwing revokeObjectURL on an earlier URL during detach still revokes subsequent URLs safely.
  let throwFirst = true;
  const errRevoked = [];
  const errDom = makeFakeDom({
    onRevokeObjectURL(id) {
      errRevoked.push(id);
      if (throwFirst) {
        throwFirst = false;
        throw new Error('revoke failed');
      }
    },
  });
  const errExp = createScreenshotExporter({
    document: errDom.doc,
    url: errDom.url,
    Blob: errDom.Blob,
    revokeDelayMs: 60_000,
  });
  const fs3 = {};
  const detach3 = errExp.attachToUserFs(fs3);
  fs3.onFileWritten('/swg/screenshots/a.tga', new Uint8Array([1]));
  fs3.onFileWritten('/swg/screenshots/b.tga', new Uint8Array([2]));
  assert.doesNotThrow(() => detach3());
  assert.deepEqual(errRevoked, ['blob:edge/0', 'blob:edge/1']);
  t.mock.timers.tick(60_000);
  assert.deepEqual(errRevoked, ['blob:edge/0', 'blob:edge/1']);
});

test('autoDownload: false validates inputs and bounds without allocating byte copies', () => {
  const OrigUint8Array = globalThis.Uint8Array;
  let allocBytes = 0;
  try {
    const payload = new OrigUint8Array(1024 * 1024);
    globalThis.Uint8Array = new Proxy(OrigUint8Array, {
      construct(target, args, newTarget) {
        if (typeof args[0] === 'number') allocBytes += args[0];
        return Reflect.construct(target, args, newTarget);
      },
    });
    const exp = createScreenshotExporter({ autoDownload: false, maxBytes: 1024 * 1024 });
    const entry = exp.capture('/swg/screenshots/passive_1mib.tga', payload);
    assert.equal(entry?.bytes, 1024 * 1024);
    assert.equal(entry?.downloaded, false);
    assert.equal(allocBytes, 0);

    // Bounds, detached buffers/views, and spoofed getters still reject identically without copying.
    assert.equal(exp.capture('/swg/screenshots/over.tga', new OrigUint8Array(1024 * 1024 + 1)), null);
    assert.equal(exp.capture('/swg/screenshots/empty.tga', new OrigUint8Array(0)), null);
    const detachedBuf = new ArrayBuffer(16);
    const detachedDv = new DataView(detachedBuf);
    detachedBuf.transfer();
    assert.equal(exp.capture('/swg/screenshots/det_ab.jpg', detachedBuf), null);
    assert.equal(exp.capture('/swg/screenshots/det_dv.jpg', detachedDv), null);
    class OobU8 extends OrigUint8Array { get byteLength() { return 64; } }
    assert.equal(exp.capture('/swg/screenshots/oob.jpg', new OobU8(4)), null);
    class FakeBufU8 extends OrigUint8Array { get buffer() { return { length: 4 }; } }
    assert.equal(exp.capture('/swg/screenshots/fakebuf.jpg', new FakeBufU8(4)), null);
    assert.equal(allocBytes, 0);
  } finally {
    globalThis.Uint8Array = OrigUint8Array;
  }
});

test('clearHistory invalidates in-flight async userFs.readFile captures and now is validated at construction', async () => {
  for (const badNow of [null, 123, 'Date.now', {}, [], true, Symbol('now')]) {
    assert.throws(() => createScreenshotExporter({ now: badNow }), TypeError, String(badNow));
  }
  assert.doesNotThrow(() => createScreenshotExporter({ now: undefined, autoDownload: false }));

  const tracker = trackUnhandledRejections();
  try {
    const dom = makeFakeDom();
    const captured = [];
    let resolveStale;
    let resolveFresh;
    const exp = createScreenshotExporter({
      document: dom.doc,
      url: dom.url,
      Blob: dom.Blob,
      revokeDelayMs: 60_000,
      onCapture: e => captured.push(e.filename),
    });
    const userFs = {
      readFile(rel) {
        if (rel === 'screenshots/stale.jpg') return new Promise(r => { resolveStale = r; });
        if (rel === 'screenshots/fresh.jpg') return new Promise(r => { resolveFresh = r; });
        return null;
      },
      onFileWritten() { return 'ok'; },
    };
    const detach = exp.attachToUserFs(userFs);

    assert.equal(userFs.onFileWritten('screenshots/stale.jpg'), 'ok');
    exp.clearHistory();
    assert.equal(userFs.onFileWritten('screenshots/fresh.jpg'), 'ok');

    resolveStale(new Uint8Array([1, 2, 3]));
    resolveFresh(new Uint8Array([4, 5]));
    await new Promise(r => setImmediate(r));

    assert.deepEqual(exp.getHistory().map(e => e.filename), ['fresh.jpg']);
    assert.deepEqual(captured, ['fresh.jpg']);
    assert.equal(dom.clicks.length, 1);
    assert.equal(dom.clicks[0].download, 'fresh.jpg');

    detach();
    assert.deepEqual(dom.revoked, ['blob:edge/0']);
    assert.deepEqual(tracker.seen, []);
  } finally {
    tracker.stop();
  }
});
