// Row 3 (Next Release Packaging): verify host/PackageClient.ps1 supports optional
// -NativeAppDir + /native/ operator tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { nativeHeaders } from '../lib/native-app.js';

const PS1_PATH = 'host/PackageClient.ps1';

test('Row 3: host/PackageClient.ps1 supports optional -NativeAppDir and bundles native operator tools', () => {
  const src = readFileSync(PS1_PATH, 'utf8');
  assert.match(src, /\[string\]\$NativeAppDir\b/);
  assert.match(src, /'tools\/generate-native-pins\.mjs'/);
  assert.match(src, /'tools\/check-native-presentation\.mjs'/);
  assert.match(src, /\$PSBoundParameters\.ContainsKey\('NativeAppDir'\)/);
  assert.match(src, /Assert-NotReparsePoint \$NativeAppDir 'NativeAppDir'/);
  assert.match(src, /'SwgClient\.mjs','SwgClient\.wasm'/);
  assert.match(src, /Join-Path \$nativeRoot 'indices\.json'/);
  assert.match(src, /'THIRD-PARTY-NOTICES\.txt'/);
  assert.match(src, /'COPYING\.LGPLv2\.1'/);
  assert.ok(existsSync('THIRD-PARTY-NOTICES.txt'), 'THIRD-PARTY-NOTICES.txt must exist');
  assert.ok(existsSync('COPYING.LGPLv2.1'), 'COPYING.LGPLv2.1 must exist');
  assert.match(src, /native-app\//);
  assert.match(src, /foreach\s*\(\s*\$notice\s+in\s+'THIRD-PARTY-NOTICES\.txt','COPYING\.LGPLv2\.1'\s*\)/);
  assert.match(src, /\$files\["native-app\/\$notice"\]\s*=\s*Assert-ConfinedPath\s+\$root\s+\(Join-Path\s+\$root\s+\$notice\)\s+"native-app\/\$notice"/);
  // Keep OWN route names out of native-app companions (mirrors lib/native-app.js scanApp).
  assert.match(src, /native-\*\.mjs|native-\.\*\\\.mjs|\^native-/);
  // Preserve locked extension sweep line for test/w8-host-packaging-fixes.test.js.
  assert.match(src, /\$item\.Extension\s+-cin\s+'\.js','\.mjs','\.css','\.html','\.png','\.svg'/);
});

test('Row 3: repo root ships full verbatim FFmpeg COPYING.LGPLv2.1 and stays hygiene-clean', () => {
  assert.ok(existsSync('COPYING.LGPLv2.1'), 'COPYING.LGPLv2.1 must exist at repo root');
  const license = readFileSync('COPYING.LGPLv2.1', 'utf8');
  assert.ok(Buffer.byteLength(license, 'utf8') > 20000, 'COPYING.LGPLv2.1 must contain full license text');
  assert.match(license, /GNU LESSER GENERAL PUBLIC LICENSE/);
  assert.match(license, /Version 2\.1, February 1999/);
  assert.doesNotMatch(license, /\/home\/|\/mnt\/|\/Users\/|\/tmp\//);
  assert.doesNotMatch(license, /ghp_|github_pat_|sk-|AKIA/);
});

function rawHttp(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers }, setHost: false },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('Row 3: gateway serves THIRD-PARTY-NOTICES.txt and COPYING.LGPLv2.1 on / and /native/ safely', async t => {
  const root = mkdtempSync(join(tmpdir(), 'swg-row3-notices-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const extDir = join(root, 'ext');
  mkdirSync(appDir);
  mkdirSync(extDir);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(appDir, 'notes.txt'), 'ARBITRARY_TXT_MUST_STAY_404');
  writeFileSync(join(extDir, 'secret.txt'), 'SYMLINK_ESCAPE_SECRET');

  const game = { status: async () => ({ ready: false, folder: null, edition: 'historical' }), close() {} };
  const server = gateway({ host: '', port: '' }, game, { native: { appDir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;

  const plainServer = gateway({ host: '', port: '' }, game, {});
  plainServer.listen(0, '127.0.0.1');
  await once(plainServer, 'listening');
  t.after(() => { plainServer.closeAllConnections(); plainServer.close(); });
  const plainPort = plainServer.address().port;

  const repoNotices = readFileSync('THIRD-PARTY-NOTICES.txt');
  const repoLgpl = readFileSync('COPYING.LGPLv2.1');
  const expectedNative = nativeHeaders(port);

  // 1. Root / routes serve repo-root files in gateways with and without the native client.
  for (const [route, expected] of [
    ['/THIRD-PARTY-NOTICES.txt', repoNotices],
    ['/COPYING.LGPLv2.1', repoLgpl],
  ]) {
    for (const p of [port, plainPort]) {
      const res = await rawHttp(p, route);
      assert.equal(res.status, 200, `${route} on port ${p}`);
      assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8');
      assert.equal(res.headers['content-length'], String(expected.length));
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['cross-origin-opener-policy'], undefined);
      assert.ok(res.body.equals(expected), `${route} body must match repo root`);
    }
  }

  // Root routes remain exact-match GET-only.
  for (const [method, path] of [
    ['POST', '/THIRD-PARTY-NOTICES.txt'],
    ['GET', '/THIRD-PARTY-NOTICES.txt?v=1'],
    ['GET', '/third-party-notices.txt'],
    ['GET', '/COPYING.LGPLv2.1/'],
  ]) {
    const res = await rawHttp(port, path, { method });
    assert.equal(res.status, 404, `${method} ${path}`);
  }

  // 2. /native/ notice routes fall back to repo root when absent from appDir.
  for (const [route, expected] of [
    ['/native/THIRD-PARTY-NOTICES.txt', repoNotices],
    ['/native/COPYING.LGPLv2.1', repoLgpl],
  ]) {
    const res = await rawHttp(port, route);
    assert.equal(res.status, 200, `fallback ${route}`);
    assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(res.headers['content-length'], String(expected.length));
    for (const [k, v] of Object.entries(expectedNative)) {
      assert.equal(res.headers[k.toLowerCase()], v, `${route} header ${k}`);
    }
    assert.ok(res.body.equals(expected), `fallback ${route} body`);
  }

  // Arbitrary .txt files in appDir stay 404.
  const notesRes = await rawHttp(port, '/native/notes.txt');
  assert.equal(notesRes.status, 404);
  assert.deepEqual(JSON.parse(notesRes.body.toString('utf8')), { error: 'missing' });

  // Method and Fetch Metadata guards still apply on /native/ notice routes.
  const postNative = await rawHttp(port, '/native/THIRD-PARTY-NOTICES.txt', { method: 'POST' });
  assert.equal(postNative.status, 405);
  assert.equal(postNative.headers.allow, 'GET');
  const crossSite = await rawHttp(port, '/native/COPYING.LGPLv2.1', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 403);

  // 3. When present as regular confined files in appDir, /native/ serves appDir's copies.
  const appNotice = Buffer.from('APPDIR_CONFINED_NOTICES_V1\n');
  writeFileSync(join(appDir, 'THIRD-PARTY-NOTICES.txt'), appNotice);
  const fromApp = await rawHttp(port, '/native/THIRD-PARTY-NOTICES.txt');
  assert.equal(fromApp.status, 200);
  assert.ok(fromApp.body.equals(appNotice), '/native/THIRD-PARTY-NOTICES.txt should prefer appDir copy');

  // 4. Symlinked notice file in appDir fails closed with 404 (never follows symlink or falls back).
  rmSync(join(appDir, 'THIRD-PARTY-NOTICES.txt'));
  symlinkSync(join(extDir, 'secret.txt'), join(appDir, 'THIRD-PARTY-NOTICES.txt'));
  const symRes = await rawHttp(port, '/native/THIRD-PARTY-NOTICES.txt');
  assert.equal(symRes.status, 404);
  assert.equal(symRes.body.toString('utf8').includes('SYMLINK_ESCAPE_SECRET'), false);
});
