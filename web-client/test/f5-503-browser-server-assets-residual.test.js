import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { gateway } from '../server.js';
import { Assets, crcNames, indexToc, portalCells } from '../lib/assets.js';
import { GameFiles, installationFolder } from '../lib/game-files.js';
import { controller } from '../tools/native-browser.mjs';

const MAX_BROWSER_FRAME = 16 * 1024 * 1024;

function makeTempDir(t, prefix = 'f5-503-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFifo(path) {
  execFileSync('mkfifo', [path]);
}

function makeMockChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  const inPipe = new PassThrough();
  const outPipe = new PassThrough();
  child.stdio = [null, null, null, inPipe, outPipe];
  return { child, inPipe, outPipe };
}

function iffChunk(tag, body) {
  const header = Buffer.alloc(8);
  header.write(tag, 0, 4, 'ascii');
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function buildToc({ archives, entries }) {
  const archBuf = Buffer.from(archives.join('\0') + '\0', 'latin1');
  const hdr = Buffer.alloc(36);
  hdr.write(' COT1000', 0, 8, 'latin1');
  hdr.writeUInt32LE(0, 8);
  hdr.writeUInt32LE(entries.length, 12);
  hdr.writeUInt32LE(archBuf.length, 32);
  const records = Buffer.alloc(entries.length * 24);
  const names = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const at = i * 24;
    records[at] = e.method ?? 0;
    records.writeUInt16LE(e.archiveIndex ?? 0, at + 2);
    records.writeUInt32LE(e.offset ?? 36, at + 12);
    records.writeUInt32LE(e.length ?? 16, at + 16);
    records.writeUInt32LE(e.packed ?? e.length ?? 16, at + 20);
    names.push(Buffer.from(e.name + '\0', 'latin1'));
  }
  return Buffer.concat([hdr, archBuf, records, ...names]);
}

function sendRawTcp(port, payload, { waitMs = 250 } = {}) {
  return new Promise(resolve => {
    const sock = net.connect(port, '127.0.0.1');
    const chunks = [];
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      sock.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    sock.on('data', c => chunks.push(c));
    sock.on('end', finish);
    sock.on('close', finish);
    sock.on('error', finish);
    sock.write(payload);
    const timer = setTimeout(finish, waitMs);
    timer.unref?.();
  });
}

test('tools/native-browser.mjs discards oversized frame tail through NUL delimiter (F5-486)', async () => {
  // 1. Forged tail after oversized frame (split across chunks) must not resolve a reused controller's next request.
  {
    const { child, outPipe } = makeMockChild();
    const send = controller(child);
    const p1 = send('Browser.getVersion');
    outPipe.write('x'.repeat(MAX_BROWSER_FRAME + 1));
    await assert.rejects(p1, /exceeded limit/);

    const p2 = send('Target.getTargets');
    // Middle chunk with no NUL must remain discarded.
    outPipe.write('continued-tail-without-nul');
    // End of oversized frame contains forged JSON for id=2, followed by the real frame for id=2.
    outPipe.write('{"id":2,"result":{"spoofed":true}}\0{"id":2,"result":{"real":true}}\0');
    assert.deepEqual(await p2, { real: true });
  }

  // 2. Oversized frame tail delivered alone is discarded and a subsequent chunk resolves normally.
  {
    const { child, outPipe } = makeMockChild();
    const send = controller(child);
    const p1 = send('Browser.getVersion');
    outPipe.write('a'.repeat(MAX_BROWSER_FRAME + 10));
    await assert.rejects(p1, /exceeded limit/);

    const p2 = send('Runtime.evaluate');
    outPipe.write('{"id":2,"result":{"spoofed":true}}\0');
    outPipe.write('{"id":2,"result":{"ok":1}}\0');
    assert.deepEqual(await p2, { ok: 1 });
  }

  // 3. Valid frame before an oversized frame in the same chunk still delivers before failing the next pending call.
  {
    const { child, outPipe } = makeMockChild();
    const send = controller(child);
    const p1 = send('Page.enable');
    const p2 = send('DOM.enable');
    outPipe.write('{"id":1,"result":{"step":1}}\0' + 'b'.repeat(MAX_BROWSER_FRAME + 1) + '\0');
    assert.deepEqual(await p1, { step: 1 });
    await assert.rejects(p2, /exceeded limit/);

    const p3 = send('Log.enable');
    outPipe.write('{"id":3,"result":{"step":3}}\0');
    assert.deepEqual(await p3, { step: 3 });
  }

  // 4. Exact 16 MiB boundary succeeds; +1 byte fails cleanly and ignores late data after exit.
  {
    const { child, outPipe } = makeMockChild();
    const send = controller(child);
    const p1 = send('Echo.big');
    const prefix = '{"id":1,"result":"';
    const suffix = '"}';
    const exactFrame = prefix + 'z'.repeat(MAX_BROWSER_FRAME - prefix.length - suffix.length) + suffix;
    assert.equal(Buffer.byteLength(exactFrame, 'utf8'), MAX_BROWSER_FRAME);
    outPipe.write(exactFrame + '\0');
    const res = await p1;
    assert.equal(res.length, MAX_BROWSER_FRAME - prefix.length - suffix.length);

    child.emit('exit', 0);
    // Must not throw when data arrives after exit.
    outPipe.write('{"id":99,"result":{"afterExit":true}}\0');
    await assert.rejects(() => send('After.exit'), /Chromium exited/);
  }
});

test('server.js closes connection on oversized Content-Length/chunked body and rejects CL+TE smuggling', async t => {
  const visualEntered = Promise.withResolvers();
  const visualGate = Promise.withResolvers();
  const game = {
    status: async () => ({ ready: false }),
    requireAssets: async () => ({ edition: 'historical' }),
    assets: {
      resource: () => {
        visualEntered.resolve();
        return visualGate.promise;
      },
    },
  };
  const server = gateway({ host: '', port: '' }, game);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (server.listening) await once(server, 'close');
  });
  const port = server.address().port;

  // Declared Content-Length exceeding 2048 bytes fails immediately with Connection: close.
  const clRes = await sendRawTcp(
    port,
    `POST /api/game-files HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 1000000\r\n\r\n{"a":1}`,
    { waitMs: 200 },
  );
  assert.match(clRes, /^HTTP\/1\.1 400 Bad Request\r\n/);
  assert.match(clRes, /\r\nConnection: close\r\n/i);
  assert.match(clRes, /\{"error":"invalid"\}/);

  // Chunked body exceeding 2048 bytes fails with 400 and Connection: close.
  const chunkBody = 'x'.repeat(2100);
  const teRes = await sendRawTcp(
    port,
    `POST /api/game-files HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n${chunkBody.length.toString(16)}\r\n${chunkBody}\r\n0\r\n\r\n`,
    { waitMs: 200 },
  );
  assert.match(teRes, /^HTTP\/1\.1 400 Bad Request\r\n/);
  assert.match(teRes, /\r\nConnection: close\r\n/i);
  assert.match(teRes, /\{"error":"invalid"\}/);

  // CL + TE smuggling attempt is rejected closed.
  const smuggleRes = await sendRawTcp(
    port,
    `POST /api/game-files HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 10\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`,
    { waitMs: 200 },
  );
  assert.match(smuggleRes, /^HTTP\/1\.1 400 Bad Request\r\n/);
  assert.match(smuggleRes, /\r\nConnection: close\r\n/i);

  // Duplicate Content-Type is rejected with 400.
  const dupCt = await sendRawTcp(
    port,
    `POST /api/game-files HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Type: text/plain\r\nContent-Length: 19\r\n\r\n{"action":"status"}`,
    { waitMs: 200 },
  );
  assert.match(dupCt, /^HTTP\/1\.1 400 Bad Request\r\n/);

  // Client disconnecting mid-/api/visual must not crash or throw headers-sent errors.
  const sock = net.connect(port, '127.0.0.1');
  const body = JSON.stringify({ key: 'slow' });
  sock.write(
    `POST /api/visual HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
  );
  await visualEntered.promise;
  const closed = once(sock, 'close');
  sock.destroy();
  await closed;
  visualGate.resolve({ type: 'application/octet-stream', bytes: Buffer.from('late') });
  await new Promise(r => setImmediate(r));
  const health = await sendRawTcp(
    port,
    `GET /api/target HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`,
  );
  assert.match(health, /^HTTP\/1\.1 200 OK\r\n/);
});

test('lib/assets.js bounds crcNames amplification, indexToc traversal/caps, and rejects FIFO/symlink escapes', t => {
  // 1. crcNames amplification bomb (100 KB non-NUL STNG x 5000 refs) is skipped cleanly.
  const n = 5000;
  const crct = Buffer.alloc(n * 4);
  const strt = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    crct.writeUInt32LE(i, i * 4);
    strt.writeUInt32LE(0, i * 4);
  }
  const stngBomb = Buffer.alloc(100000, 0x61);
  const bombFile = Buffer.concat([iffChunk('CRCT', crct), iffChunk('STRT', strt), iffChunk('STNG', stngBomb)]);
  const t0 = performance.now();
  const bombNames = crcNames(bombFile);
  assert.equal(bombNames.size, 0);
  assert.ok(performance.now() - t0 < 500, 'crcNames amplification should remain fast');

  // Valid short strings (NUL-terminated and final EOF <= 512 bytes) still parse.
  const validCrct = Buffer.alloc(8);
  validCrct.writeUInt32LE(101, 0);
  validCrct.writeUInt32LE(202, 4);
  const s1 = 'object/tangible/a.iff\0';
  const s2 = 'object/tangible/b.iff';
  const validStrt = Buffer.alloc(8);
  validStrt.writeUInt32LE(0, 0);
  validStrt.writeUInt32LE(s1.length, 4);
  const validFile = Buffer.concat([
    iffChunk('CRCT', validCrct),
    iffChunk('STRT', validStrt),
    iffChunk('STNG', Buffer.from(s1 + s2, 'latin1')),
  ]);
  const validNames = crcNames(validFile);
  assert.equal(validNames.get(101), 'object/tangible/a.iff');
  assert.equal(validNames.get(202), 'object/tangible/b.iff');

  // 2. indexToc rejects oversized manifest counts, skips >250-byte names and traversal keys, keeps valid entries.
  const hugeCountHdr = Buffer.alloc(36);
  hugeCountHdr.write(' COT1000', 0, 8, 'latin1');
  hugeCountHdr.writeUInt32LE(0, 8);
  hugeCountHdr.writeUInt32LE(500001, 12);
  hugeCountHdr.writeUInt32LE(0, 32);
  const hugeEntries = new Map();
  assert.equal(indexToc(hugeCountHdr, hugeEntries, 0, true), undefined);
  assert.equal(hugeEntries.size, 0);

  const mixedToc = buildToc({
    archives: ['patch_00.tre'],
    entries: [
      { name: 'appearance/' + '../'.repeat(20) + 'evil.msh' },
      { name: 'appearance/' + 'a'.repeat(260) + '.msh' },
      { name: 'appearance/valid_box.msh' },
    ],
  });
  const entries = new Map();
  assert.equal(indexToc(mixedToc, entries, 0, true), true);
  assert.deepEqual([...entries.keys()], ['appearance/valid_box.msh']);

  // 3. Assets constructor & checkFiles(true) handle FIFO TOC/archive without hanging (O_NONBLOCK).
  const root = makeTempDir(t, 'f5-503-assets-');
  const clientDir = join(root, 'client');
  mkdirSync(clientDir);
  makeFifo(join(clientDir, 'sku0_client.toc'));
  const fifoAssets = new Assets(undefined, clientDir, 'historical');
  assert.equal(fifoAssets.archiveReady, false);

  const clientDir2 = join(root, 'client2');
  mkdirSync(clientDir2);
  const validToc = buildToc({
    archives: ['patch_00.tre'],
    entries: [{ name: 'appearance/box.msh', offset: 0, length: 64, packed: 64 }],
  });
  writeFileSync(join(clientDir2, 'sku0_client.toc'), validToc);
  makeFifo(join(clientDir2, 'patch_00.tre'));
  const fifoArchAssets = new Assets(undefined, clientDir2, 'historical');
  assert.equal(fifoArchAssets.archiveReady, true);
  assert.deepEqual(fifoArchAssets.verifyInstallation(), { issue: 'archive', detail: 'patch_00.tre' });

  // 4. Intermediate directory symlink escape inside data root is blocked in EXTRA mode.
  const dataDir = join(root, 'data');
  const outsideDir = join(root, 'outside');
  mkdirSync(dataDir);
  mkdirSync(outsideDir);
  writeFileSync(join(outsideDir, 'secret.iff'), Buffer.from('SECRET'));
  symlinkSync(outsideDir, join(dataDir, 'object'));
  const sourceAssets = new Assets(dataDir, undefined, 'extra');
  assert.equal(sourceAssets.file('object/secret.iff'), undefined);

  // 5. Residual ReDoS check in portalCells.
  const cellBody = Buffer.concat([
    Buffer.from([0, 0, 0, 0, 0]),
    Buffer.from('room\0appearance/' + 'a'.repeat(100000) + '!', 'latin1'),
  ]);
  const pob = iffChunk('FORM', Buffer.concat([Buffer.from('CELL', 'ascii'), iffChunk('DATA', cellBody)]));
  const r0 = performance.now();
  assert.equal(portalCells(pob).length, 1);
  assert.ok(performance.now() - r0 < 200, 'portalCells regex should remain linear');
});

test('lib/game-files.js hardens settings reload (symlink/FIFO/oversized/UTF-8), DEL char, and close race', async t => {
  assert.equal(installationFolder('C:\\SWG\x7fTest'), undefined);

  const root = makeTempDir(t, 'f5-503-gf-');
  const realTarget = join(root, 'real.json');
  writeFileSync(realTarget, JSON.stringify({ client: root }));

  // Symlink settings file fails with issue: 'settings'.
  const linkSettings = join(root, 'link-settings.json');
  symlinkSync(realTarget, linkSettings);
  const gfLink = new GameFiles({ file: linkSettings, client: '' });
  assert.equal((await gfLink.status()).issue, 'settings');
  gfLink.close();

  // FIFO settings file fails cleanly without hanging.
  const fifoSettings = join(root, 'fifo-settings.json');
  makeFifo(fifoSettings);
  const gfFifo = new GameFiles({ file: fifoSettings, client: '' });
  assert.equal((await gfFifo.status()).issue, 'settings');
  gfFifo.close();

  // Oversized settings file (> 64 KiB) fails cleanly.
  const bigSettings = join(root, 'big-settings.json');
  writeFileSync(bigSettings, JSON.stringify({ pad: 'a'.repeat(70000) }));
  const gfBig = new GameFiles({ file: bigSettings, client: '' });
  assert.equal((await gfBig.status()).issue, 'settings');
  gfBig.close();

  // Invalid UTF-8 settings file fails cleanly.
  const badUtf8Settings = join(root, 'bad-utf8-settings.json');
  writeFileSync(badUtf8Settings, Buffer.from([0x7b, 0xff, 0x7d]));
  const gfUtf8 = new GameFiles({ file: badUtf8Settings, client: '' });
  assert.equal((await gfUtf8.status()).issue, 'settings');
  gfUtf8.close();

  // Valid UTF-8 BOM-prefixed JSON settings still parses cleanly.
  const bomSettings = join(root, 'bom-settings.json');
  writeFileSync(bomSettings, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({}))]));
  const gfBom = new GameFiles({ file: bomSettings, client: '' });
  assert.equal((await gfBom.status()).issue, 'missing');
  gfBom.close();

  // Calling close() while reload() is pending does not resurrect state.
  const missingSettings = join(root, 'missing-settings.json');
  const gfClose = new GameFiles({ file: missingSettings, client: root });
  const pending = gfClose.reload();
  gfClose.close();
  await pending;
  assert.equal(gfClose.assets, undefined);
});
