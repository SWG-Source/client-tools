import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { connect } from 'node:net';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  attachUdpRelay,
  encodeFrame,
  FrameReader,
  relayAllowed,
} from '../lib/udp-relay.js';
import {
  bindArchives,
  checkLaunch,
  createBootTelemetry,
} from '../public/native/boot.mjs';
import { createHapticsController } from '../public/native/haptics.mjs';
import {
  createScreenshotExporter,
  isScreenshotPath,
  sanitizeDownloadName,
  screenshotMimeType,
} from '../public/native/screenshots.mjs';
import {   fallbackChase } from '../public/visual-profile.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function makeMaskedFrame(payload, opcode = 2, mask = [0x37, 0xfa, 0x21, 0x3d], fin = true) {
  const n = payload.length;
  const head = n < 126
    ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | n])
    : n < 65536
      ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, n >> 8, n & 0xff])
      : (() => {
          const b = Buffer.alloc(10);
          b[0] = (fin ? 0x80 : 0) | opcode;
          b[1] = 0x80 | 127;
          b.writeBigUInt64BE(BigInt(n), 2);
          return b;
        })();
  const masked = Buffer.allocUnsafe(n);
  for (let i = 0; i < n; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([head, Buffer.from(mask), masked]);
}

function makeDomElement(id, tag = 'div', { width = 1280, height = 720, ctx2d = null, webgl = null } = {}) {
  return {
    id,
    tagName: tag.toUpperCase(),
    dataset: {},
    clientWidth: width,
    clientHeight: height,
    textContent: '',
    hidden: false,
    tabIndex: 0,
    value: '',
    valueAsNumber: NaN,
    setAttribute() {},
    toggleAttribute() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => makeDomElement(`${id}-child`),
    querySelectorAll: () => [],
    focus() {},
    getContext(kind) {
      if (kind === '2d') return ctx2d;
      if (kind === 'webgl2') return webgl;
      return null;
    },
  };
}

test('F5-751: udp-relay encodeFrame and FrameReader match RFC 6455 exactly with zero aliasing', () => {
  // Verify all frame length encodings (0, 1, 125, 126, 1200, 65513).
  for (const len of [0, 1, 125, 126, 1200, 65513]) {
    const backing = new Uint8Array(len + 13);
    for (let i = 0; i < len; i++) backing[7 + i] = (i * 31 + 17) & 0xff;
    const view = backing.subarray(7, 7 + len);
    const frame = encodeFrame(view, 2);
    const expectedHead = len < 126 ? 2 : len < 65536 ? 4 : 10;
    assert.equal(frame.length, expectedHead + len);
    assert.equal(frame[0], 0x82);
    if (len < 126) {
      assert.equal(frame[1], len);
    } else if (len < 65536) {
      assert.equal(frame[1], 126);
      assert.equal(frame.readUInt16BE(2), len);
    }
    assert.deepEqual(frame.subarray(expectedHead), Buffer.from(view));
  }

  // Verify control opcodes (close=8, ping=9, pong=10).
  assert.deepEqual(encodeFrame(Buffer.from([0x03, 0xe8]), 8), Buffer.from([0x88, 0x02, 0x03, 0xe8]));
  assert.deepEqual(encodeFrame(Buffer.from('hi'), 9), Buffer.from([0x89, 0x02, 0x68, 0x69]));
  assert.deepEqual(encodeFrame(Buffer.from('hi'), 10), Buffer.from([0x8a, 0x02, 0x68, 0x69]));

  // Verify 4-byte unrolled unmasking across every length 0..19 (covers mod 0, 1, 2, 3 tails).
  const reader = new FrameReader();
  const seen = [];
  for (let len = 0; len <= 19; len++) {
    const data = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) data[i] = (i * 19 + len * 7) & 0xff;
    const mask = [len + 1, len * 3 + 5, 0xa5 ^ len, 0x5a];
    const frames = reader.push(makeMaskedFrame(data, 2, mask));
    assert.equal(frames.length, 1);
    assert.equal(frames[0].opcode, 2);
    assert.deepEqual(frames[0].data, data);
    seen.push({ expected: Buffer.from(data), actual: frames[0].data });
  }

  // Verify steady small-frame reuse produces no aliasing between successive messages.
  for (const pair of seen) {
    assert.deepEqual(pair.actual, pair.expected);
  }

  // Verify coalesced multi-frame chunk and fragmented frame reassembly.
  const f1 = Buffer.from('alpha-123');
  const f2 = Buffer.from('beta-4567');
  const multi = reader.push(Buffer.concat([makeMaskedFrame(f1), makeMaskedFrame(f2)]));
  assert.equal(multi.length, 2);
  assert.deepEqual(multi[0].data, f1);
  assert.deepEqual(multi[1].data, f2);

  const fragA = Buffer.from('hello ');
  const fragB = Buffer.from('world');
  assert.equal(reader.push(makeMaskedFrame(fragA, 2, [1, 2, 3, 4], false)).length, 0);
  const fragDone = reader.push(makeMaskedFrame(fragB, 0, [5, 6, 7, 8], true));
  assert.equal(fragDone.length, 1);
  assert.deepEqual(fragDone[0].data, Buffer.from('hello world'));

  // Large burst (> 4096 B) still drains and subsequent small frame works cleanly.
  const big = Buffer.alloc(12000, 0xab);
  const bigOut = reader.push(makeMaskedFrame(big));
  assert.equal(bigOut.length, 1);
  assert.deepEqual(bigOut[0].data, big);
  const afterBig = reader.push(makeMaskedFrame(Buffer.from('ok')));
  assert.equal(afterBig.length, 1);
  assert.deepEqual(afterBig[0].data, Buffer.from('ok'));

  // Throughput sanity check for single-alloc encodeFrame + FrameReader.
  const packet = Buffer.alloc(1200, 0x42);
  const masked = makeMaskedFrame(packet);
  const t0 = performance.now();
  for (let i = 0; i < 5000; i++) {
    encodeFrame(packet);
    reader.push(masked);
  }
  assert.ok(performance.now() - t0 < 500, 'udp-relay encodeFrame/FrameReader exceeded 500ms budget');
});

test('F5-751: udp-relay loopback roundtrip preserves addressing, default fast-path, and custom allow()', async (t) => {
  const echo = createSocket('udp4');
  await new Promise(resolve => echo.bind(0, '127.0.0.1', resolve));
  echo.on('message', (msg, rinfo) => {
    echo.send(msg, rinfo.port, rinfo.address);
  });
  t.after(() => new Promise(resolve => echo.close(resolve)));
  const echoPort = echo.address().port;

  // 1) Default relayAllowed fast-path (byte check before string formatting).
  const srv = createServer();
  const relay = attachUdpRelay(srv);
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const srvPort = srv.address().port;
  t.after(() => new Promise(resolve => srv.close(resolve)));

  const wsKey = Buffer.alloc(16, 0x11).toString('base64');
  const expectedAccept = createHash('sha1').update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  const sock = connect(srvPort, '127.0.0.1');
  t.after(() => sock.destroy());

  await new Promise((resolve, reject) => {
    sock.once('error', reject);
    sock.once('connect', () => {
      sock.write(
        `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${srvPort}\r\nOrigin: http://127.0.0.1:${srvPort}\r\n` +
        `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\n\r\n`,
      );
      resolve();
    });
  });

  const gotFrames = [];
  let handshakeBuf = Buffer.alloc(0);
  let upgraded = false;
  const serverReader = new FrameReader();
  const frameWaiters = [];
  const decodeServerFrames = chunk => {
    let off = 0;
    while (off + 2 <= chunk.length) {
      let len = chunk[off + 1] & 0x7f;
      let hdr = 2;
      if (len === 126) {
        if (off + 4 > chunk.length) break;
        len = chunk.readUInt16BE(off + 2);
        hdr = 4;
      }
      if (off + hdr + len > chunk.length) break;
      const body = chunk.subarray(off + hdr, off + hdr + len);
      gotFrames.push(Buffer.from(body));
      off += hdr + len;
    }
    while (frameWaiters.length && gotFrames.length) frameWaiters.shift()(gotFrames.shift());
    return chunk.subarray(off);
  };
  let recvRemainder = Buffer.alloc(0);
  sock.on('data', chunk => {
    if (!upgraded) {
      handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
      const idx = handshakeBuf.indexOf('\r\n\r\n');
      if (idx >= 0) {
        const header = handshakeBuf.subarray(0, idx).toString('utf8');
        assert.ok(header.includes(`Sec-WebSocket-Accept: ${expectedAccept}`));
        upgraded = true;
        recvRemainder = decodeServerFrames(handshakeBuf.subarray(idx + 4));
      }
    } else {
      recvRemainder = decodeServerFrames(Buffer.concat([recvRemainder, chunk]));
    }
  });
  // Wait for 101 upgrade before sending frames.
  while (!upgraded) await new Promise(resolve => setImmediate(resolve));
  assert.ok(serverReader);

  const makeDatagram = (a, b, c, d, port, body) => {
    const out = Buffer.alloc(6 + body.length);
    out[0] = a; out[1] = b; out[2] = c; out[3] = d;
    out.writeUInt16BE(port, 4);
    body.copy(out, 6);
    return out;
  };

  // Dropped public IP & port 0 on default fast-path.
  sock.write(makeMaskedFrame(makeDatagram(8, 8, 8, 8, echoPort, Buffer.from('drop-ip'))));
  sock.write(makeMaskedFrame(makeDatagram(127, 0, 0, 1, 0, Buffer.from('drop-port'))));

  // Valid loopback datagram (small + >126 B payload).
  const smallPayload = Buffer.from('swg-udp-ping');
  const medPayload = Buffer.alloc(300, 0x7e);
  sock.write(makeMaskedFrame(makeDatagram(127, 0, 0, 1, echoPort, smallPayload)));
  sock.write(makeMaskedFrame(makeDatagram(127, 0, 0, 1, echoPort, medPayload)));

  const waitFrame = () => gotFrames.length
    ? Promise.resolve(gotFrames.shift())
    : new Promise(resolve => frameWaiters.push(resolve));

  const r1 = await waitFrame();
  const r2 = await waitFrame();
  const results = [r1, r2].sort((a, b) => a.length - b.length);
  assert.equal(`${results[0][0]}.${results[0][1]}.${results[0][2]}.${results[0][3]}`, '127.0.0.1');
  assert.equal(results[0].readUInt16BE(4), echoPort);
  assert.deepEqual(results[0].subarray(6), smallPayload);
  assert.equal(`${results[1][0]}.${results[1][1]}.${results[1][2]}.${results[1][3]}`, '127.0.0.1');
  assert.equal(results[1].readUInt16BE(4), echoPort);
  assert.deepEqual(results[1].subarray(6), medPayload);

  const stats = relay.stats();
  assert.equal(stats.packetsIn, 2);
  assert.equal(stats.packetsOut, 2);
  assert.equal(stats.droppedPackets, 2);
  assert.equal(stats.bytesIn, smallPayload.length + medPayload.length);
  assert.equal(stats.bytesOut, smallPayload.length + medPayload.length);

  // Close cleanly and verify session teardown.
  sock.write(makeMaskedFrame(Buffer.from([0x03, 0xe8]), 8));
  await new Promise(resolve => sock.once('close', resolve));
  assert.equal(relay.stats().activeSessions, 0);

  // 2) Custom allow() function is still invoked verbatim.
  const seenIps = [];
  const customSrv = createServer();
  const customRelay = attachUdpRelay(customSrv, {
    allow: ip => {
      seenIps.push(ip);
      return relayAllowed(ip) && ip === '127.0.0.1';
    },
  });
  await new Promise(resolve => customSrv.listen(0, '127.0.0.1', resolve));
  const cPort = customSrv.address().port;
  t.after(() => new Promise(resolve => customSrv.close(resolve)));

  const cSock = connect(cPort, '127.0.0.1');
  t.after(() => cSock.destroy());
  await new Promise(resolve => cSock.once('connect', () => {
    cSock.write(
      `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${cPort}\r\nOrigin: http://127.0.0.1:${cPort}\r\n` +
      `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
      `Sec-WebSocket-Key: ${wsKey}\r\n\r\n`,
    );
    resolve();
  }));
  await new Promise(resolve => cSock.once('data', resolve));
  cSock.write(makeMaskedFrame(makeDatagram(10, 0, 0, 1, echoPort, Buffer.from('blocked'))));
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(seenIps, ['10.0.0.1']);
  assert.equal(customRelay.stats().droppedPackets, 1);
  cSock.write(makeMaskedFrame(Buffer.from([0x03, 0xe8]), 8));
  await new Promise(resolve => cSock.once('close', resolve));
});

test('F5-751: boot.mjs hoists regexes/stage Set, avoids JSON.stringify in checkLaunch, and preserves F5-743 onExit say()', () => {
  const src = readFileSync(new URL('../public/native/boot.mjs', import.meta.url), 'utf8');
  assert.match(src, /const ARCHIVE_NAME_RE = /);
  assert.match(src, /const HEX32_RE = /);
  assert.match(src, /const PROFILE_NS_RE = /);
  assert.match(src, /const PROFILE_NS_HISTORICAL_RE = /);
  assert.match(src, /const BOOT_STAGE_SET = new Set\(BOOT_STAGE_KEYS\);/);
  assert.doesNotMatch(src, /new RegExp\('\^swg-v1-'/);
  assert.match(src, /!sameStringList\(args, expected\)/);
  // Locked F5-743 contract: onExit must call stopHaptics(), save(), and say(...)
  // The shared bridge also has to be released before any early return.
  assert.match(
    src,
    /onExit:\s*code\s*=>\s*\{\s*sharedGpu\?\.dispose\(\);\s*(?:if \(cardLost\) return;\s*)?(?:perf\?\.stop\(\);\s*)?(?:unwatchCrash\(\);\s*)?stopHaptics\(\);\s*save\(\);\s*say\('The native client exited \(' \+ safeText\(code\) \+ '\)\.'\);/,
  );

  // checkLaunch behavior checks.
  const sourceCfg = {
    ready: true,
    bootId: 'a'.repeat(32),
    edition: 'source',
    profileNamespace: 'swg-v1-source-0123456789ab',
    entry: 'swg.mjs',
    present: 'draw',
    cfgs: ['client.cfg', 'custom.cfg', 'options.cfg'],
    args: ['--'],
  };
  assert.doesNotThrow(() => checkLaunch(sourceCfg));
  assert.doesNotThrow(() => checkLaunch({
    ...sourceCfg,
    cfgs: ['client.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'options.cfg', 'user.cfg', 'custom.cfg'],
    args: ['--'],
  }));
  assert.throws(() => checkLaunch({ ...sourceCfg, profileNamespace: 'swg-v1-historical-0123456789ab' }));
  assert.throws(() => checkLaunch({ ...sourceCfg, args: ['--', '@custom.cfg'] }));

  const histCfg = {
    ready: true,
    bootId: 'b'.repeat(32),
    edition: 'historical',
    profileNamespace: 'swg-v1-historical-abcdef012345',
    cfgs: ['client.cfg'],
    args: ['--'],
  };
  assert.doesNotThrow(() => checkLaunch(histCfg));
  assert.throws(() => checkLaunch({ ...histCfg, profileNamespace: 'swg-v1-source-abcdef012345' }));

  // createBootTelemetry uses hoisted BOOT_STAGE_SET.
  const tel = createBootTelemetry(() => 100);
  tel.record('configMs', 12.3456);
  tel.record('notAStage', 99);
  const snap = tel.finalize();
  assert.equal(snap.stages.configMs, 12.346);
  assert.equal(Object.hasOwn(snap.stages, 'notAStage'), false);

  // bindArchives validates and always frees staging allocation.
  let freed = 0;
  let added = 0;
  const mod = {
    HEAPU8: new Uint8Array(2048),
    _malloc: () => 32,
    _free: () => { freed++; },
    _swg_archive_count: () => 0,
    _swg_archive_add: () => { added++; return 1; },
    _swg_archive_seal: () => added,
  };
  const mounts = bindArchives(mod, {
    version: 1,
    edition: 'source',
    files: [{ name: 'patch_00.tre', id: '0'.repeat(32), bytes: 1024, priority: 1 }],
  });
  assert.deepEqual(mounts, [{ name: 'patch_00.tre', priority: 1 }]);
  assert.equal(freed, 1);
});

test('F5-751: haptics.mjs avoids legacy array alloc and skips clock/array work on idle stopAll()', () => {
  const src = readFileSync(new URL('../public/native/haptics.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\[actuator\.type\]/);
  assert.match(src, /if \(activePads\.size === 0\) return \{ ok: true, stopped: 0 \};/);

  let nowCalls = 0;
  let playCalls = 0;
  let resetCalls = 0;
  const legacyPad = {
    connected: true,
    vibrationActuator: {
      type: 'dual-rumble',
      playEffect: () => { playCalls++; return Promise.resolve(); },
      reset: () => { resetCalls++; return Promise.resolve(); },
    },
  };
  const ctrl = createHapticsController({
    getGamepads: () => [legacyPad],
    now: () => { nowCalls++; return 1000; },
  });

  // Idle stopAll() skips clock read entirely.
  assert.deepEqual(ctrl.stopAll(), { ok: true, stopped: 0 });
  assert.equal(nowCalls, 0);

  // Legacy actuator.type === 'dual-rumble' works without effects array.
  assert.equal(ctrl.isSupported(0), true);
  assert.deepEqual(ctrl.rumble(0, 0.4, 0.6, 200), { ok: true, reason: 'ok' });
  assert.equal(playCalls, 1);
  assert.deepEqual(ctrl.stopAll(), { ok: true, stopped: 1 });
  assert.equal(resetCalls, 1);

  // Non-dual-rumble legacy type is rejected cleanly.
  const wrongPad = {
    connected: true,
    vibrationActuator: { type: 'trigger-rumble', playEffect: () => Promise.resolve() },
  };
  const wrongCtrl = createHapticsController({ getGamepads: () => [wrongPad] });
  assert.equal(wrongCtrl.isSupported(0), false);
  assert.deepEqual(wrongCtrl.rumble(0, 0.5, 0.5, 100), { ok: false, reason: 'unsupported' });
});

test('F5-751: screenshots.mjs uses prefix fast-reject, single regex capture, lastIndexOf sanitize, and forwards extra args', () => {
  const src = readFileSync(new URL('../public/native/screenshots.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\.split\(\/\[\\\\\/\]\/\)/);
  assert.match(src, /path\.slice\(0, SCREENSHOT_PREFIX\.length\)\.toLowerCase\(\) !== SCREENSHOT_PREFIX/);
  assert.match(src, /previous\.apply\(this, arguments\)/);

  // Prefix fast-reject (case-insensitive) & mime/path checks.
  assert.equal(isScreenshotPath('/swg/profiles/options.cfg'), false);
  assert.equal(isScreenshotPath('/swg/screenshots/Shot_01.JPEG'), true);
  assert.equal(isScreenshotPath('/SWG/Screenshots/Shot_99.BmP'), true);
  assert.equal(screenshotMimeType('/swg/screenshots/Shot_01.JPEG'), 'image/jpeg');
  assert.equal(screenshotMimeType('/swg/screenshots/../bad.tga'), null);
  assert.equal(screenshotMimeType('/swg/screenshots/bad\\name.tga'), null);
  assert.equal(sanitizeDownloadName('a/' + 'sub/'.repeat(500) + 'cap01.bmp'), 'cap01.bmp');
  assert.equal(sanitizeDownloadName('a\\' + 'sub\\'.repeat(500) + 'cap02.tga'), 'cap02.tga');

  // attachToUserFs forwards extra arguments and return value without ...rest allocation.
  const receivedArgs = [];
  const userFs = {
    onFileWritten(path, data, flags, extra) {
      receivedArgs.push([path, data.byteLength, flags, extra]);
      return 'persisted';
    },
  };
  const exporter = createScreenshotExporter({ autoDownload: false, now: () => 42 });
  const detach = exporter.attachToUserFs(userFs);
  const ret1 = userFs.onFileWritten('/swg/profiles/macros.txt', new Uint8Array([1, 2]), 'w', { sync: true });
  const ret2 = userFs.onFileWritten('/swg/screenshots/hero_01.tga', new Uint8Array([3, 4, 5]), 'wb', 9);
  assert.equal(ret1, 'persisted');
  assert.equal(ret2, 'persisted');
  assert.deepEqual(receivedArgs, [
    ['/swg/profiles/macros.txt', 2, 'w', { sync: true }],
    ['/swg/screenshots/hero_01.tga', 3, 'wb', 9],
  ]);
  assert.equal(exporter.getHistory().length, 1);
  assert.equal(exporter.getHistory()[0].filename, 'hero_01.tga');
  assert.equal(exporter.getHistory()[0].mimeType, 'image/x-tga');
  detach();
});

test('F5-751: viewport.js deduplicates resize(), caches hot DOM/dynamic flags, and preserves chase boom math', async () => {
  const src = readFileSync(new URL('../public/viewport.js', import.meta.url), 'utf8');
  // No sync DOM layout reads inside render(now).
  const renderMatch = /function render\(now\)\{[\s\S]*?\n  \}\n  frame=requestAnimationFrame/.exec(src);
  assert.ok(renderMatch, 'expected render(now) function');
  assert.doesNotMatch(renderMatch[0], /getBoundingClientRect|offsetWidth|offsetHeight|clientWidth|clientHeight/);
  assert.doesNotMatch(renderMatch[0], /rooms\.some\(/);
  assert.doesNotMatch(renderMatch[0], /objects\.some\(/);
  assert.doesNotMatch(renderMatch[0], /\$\('radar'\)/);
  // Preserves F5-471 abort radar clearRect contract.
  assert.match(src, /\$\('radar'\)\.getContext\('2d'\)\?\.clearRect/);
  // Context restore forces resize(true).
  assert.match(src, /resize\(true\);/);

  // Runtime test via module hooks mirroring f5-596.
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origRO = globalThis.ResizeObserver;
  const origRAF = globalThis.requestAnimationFrame;
  const origCAF = globalThis.cancelAnimationFrame;
  const origDPR = globalThis.devicePixelRatio;
  const origRenderer = globalThis.__F5_751_RENDERER;

  const setSizeCalls = [];
  let renderFn = null;
  let resizeObserverCb = null;
  const windowListeners = new Map();
  let radarCtxCalls = 0;
  let radarDraws = 0;
  let coordsWrites = 0;
  let currentCamera = null;

  const stage = makeDomElement('stage', 'div', { width: 1280, height: 720 });
  const radarCanvas = makeDomElement('radar', 'canvas');
  radarCanvas.getContext = kind => {
    if (kind !== '2d') return null;
    radarCtxCalls++;
    return {
      clearRect() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      beginPath() {},
      arc() { radarDraws++; },
      clip() {},
      fill() {},
      stroke() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      rect() {},
      fillText() {},
    };
  };
  let coordsText = '';
  const coordinatesEl = makeDomElement('coordinates', 'span');
  Object.defineProperty(coordinatesEl, 'textContent', {
    get: () => coordsText,
    set: v => { coordsWrites++; coordsText = v; },
  });

  const elements = new Map([
    ['stage', stage],
    ['radar', radarCanvas],
    ['coordinates', coordinatesEl],
    ['scene-notice', makeDomElement('scene-notice')],
    ['camera-mode', makeDomElement('camera-mode', 'button')],
    ['room-name', makeDomElement('room-name', 'span')],
    ['stop-moving', makeDomElement('stop-moving', 'button')],
    ['sun-time', makeDomElement('sun-time', 'span')],
  ]);

  class FakeRenderer {
    constructor() {
      this.capabilities = { maxTextureSize: 4096, getMaxAnisotropy: () => 1 };
    }
    setPixelRatio() {}
    setSize(w, h, u) { setSizeCalls.push([w, h, u]); }
    setDrawingBufferSize() {}
    render(_scene, cam) { currentCamera = cam; }
    dispose() {}
    forceContextLoss() {}
  }

  let hook;
  const ac = new AbortController();
  try {
    globalThis.document = {
      documentElement: { dataset: { edition: 'historical' } },
      addEventListener() {},
      removeEventListener() {},
      exitPointerLock() {},
      getElementById: id => elements.get(id) ?? makeDomElement(id),
      createElement: tag => makeDomElement('', tag, { webgl: { isContextLost: () => false } }),
    };
    globalThis.window = {
      addEventListener: (ev, fn) => windowListeners.set(ev, fn),
      removeEventListener: ev => windowListeners.delete(ev),
    };
    globalThis.ResizeObserver = class {
      constructor(cb) { resizeObserverCb = cb; }
      observe() {}
      disconnect() {}
    };
    globalThis.requestAnimationFrame = fn => { renderFn = fn; return 1; };
    globalThis.cancelAnimationFrame = () => {};
    globalThis.devicePixelRatio = 1;
    globalThis.__F5_751_RENDERER = FakeRenderer;

    hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === './three.module.js' && context.parentURL?.includes('/public/')) {
          if (/\/public\/viewport\.js(?:\?|$)/.test(context.parentURL)) {
            return { url: 'f5-751:three-stub', shortCircuit: true };
          }
          return { url: import.meta.resolve('three'), shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === 'f5-751:three-stub') {
          const names = Object.keys(THREE).filter(
            k => k !== 'WebGLRenderer' && k !== 'default' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
          );
          return {
            format: 'module',
            shortCircuit: true,
            source: `import * as T from ${JSON.stringify(import.meta.resolve('three'))}; export const WebGLRenderer = globalThis.__F5_751_RENDERER; export const { ${names.join(', ')} } = T;`,
          };
        }
        return nextLoad(url, context);
      },
    });

    const { viewport } = await import(`../public/viewport.js?f5_751=${REPO_ROOT.length}`);
    const vp = viewport({
      signal: ac.signal,
      preview: true,
      action: async () => ({}),
      interact() {},
      bubbles() {},
      errors: { noFloor: '', clock: '' },
    });

    // Initial resize runs once.
    assert.equal(setSizeCalls.length, 1);
    assert.deepEqual(setSizeCalls[0], [1280, 720, false]);

    // Redundant ResizeObserver + window.resize calls with identical size/dpr are deduplicated.
    resizeObserverCb();
    windowListeners.get('resize')?.();
    assert.equal(setSizeCalls.length, 1);

    // Changing dimensions triggers resize.
    stage.clientWidth = 1920;
    stage.clientHeight = 1080;
    resizeObserverCb();
    assert.equal(setSizeCalls.length, 2);
    assert.deepEqual(setSizeCalls[1], [1920, 1080, false]);

    // Historical (no pixelLimit) ignores DPR-only change when CSS size/lock are unchanged.
    globalThis.devicePixelRatio = 2;
    windowListeners.get('resize')?.();
    assert.equal(setSizeCalls.length, 2);

    // Duplicate pose formatting skips redundant coordinates DOM writes.
    const floorTri = [-10, 0, -10, 10, 0, -10, 10, 0, 10, -10, 0, 10];
    vp.receive({
      type: 'view',
      area: 'TestRoom',
      pose: { room: 0, position: [0, 0, 0], yaw: 0.4, speed: 0 },
      rooms: [{
        index: 0,
        name: 'TestRoom',
        triangles: [
          floorTri.slice(0, 9),
          [floorTri[0], floorTri[1], floorTri[2], floorTri[6], floorTri[7], floorTri[8], floorTri[9], floorTri[10], floorTri[11]],
        ],
      }],
      objects: [],
    });
    const writesAfterView = coordsWrites;
    vp.receive({ type: 'pose', pose: { room: 0, position: [0, 0, 0], yaw: 0.4, speed: 0 } });
    assert.equal(coordsWrites, writesAfterView);

    // Radar context is fetched once across repeated radar redraws.
    assert.equal(typeof renderFn, 'function');
    renderFn(100);
    renderFn(200);
    renderFn(300);
    assert.equal(radarCtxCalls, 1);
    assert.ok(radarDraws > 0);

    // Historical camera position matches chasePoint math (with no player.body, camera stays at anchor height).
    assert.ok(currentCamera);
    assert.equal(currentCamera.position.y, fallbackChase.anchor[1]);
    await new Promise(resolve => setImmediate(resolve));
  } finally {
    ac.abort();
    hook?.deregister();
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.ResizeObserver = origRO;
    globalThis.requestAnimationFrame = origRAF;
    globalThis.cancelAnimationFrame = origCAF;
    globalThis.devicePixelRatio = origDPR;
    if (origRenderer === undefined) delete globalThis.__F5_751_RENDERER;
    else globalThis.__F5_751_RENDERER = origRenderer;
  }
});

test('F5-751: docs/ARCHITECTURE-64BIT.md matches exact byte sizes of modified public/native/*.mjs files', () => {
  const arch = readFileSync(new URL('../docs/ARCHITECTURE-64BIT.md', import.meta.url), 'utf8');
  for (const rel of ['public/native/boot.mjs', 'public/native/haptics.mjs', 'public/native/screenshots.mjs']) {
    const expectedBytes = statSync(new URL(`../${rel}`, import.meta.url)).size.toLocaleString('en-US');
    const row = arch.split('\n').find(line => line.includes(`\`${rel}\` |`));
    assert.ok(row, `missing row for ${rel}`);
    assert.ok(row.includes(`${expectedBytes} B`), `expected ${expectedBytes} B in: ${row}`);
  }
});
