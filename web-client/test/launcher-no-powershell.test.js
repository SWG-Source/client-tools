// The Windows shortcuts work on a fresh Windows: no .ps1 file is run (the default execution policy
// refuses them), no policy is changed, and stop only ends the gateway this launcher started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderAnswer, fromElsewhere, listenerPid, nativeAppArgs, startUrls, taskImage, webPort } from '../tools/launcher.mjs';
import { PICKER_COMMAND } from '../lib/game-files.js';

test('listenerPid finds the owner of the loopback listener only', () => {
  const text = [
    '',
    'Active Connections',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1000',
    '  TCP    127.0.0.1:8787         127.0.0.1:50000        ESTABLISHED     2222',
    '  TCP    127.0.0.1:18787        0.0.0.0:0              LISTENING       3333',
    '  TCP    127.0.0.1:8787         0.0.0.0:0              ABHÖREN         4321',
  ].join('\r\n');
  assert.equal(listenerPid(text, 8787), 4321, 'state word may be localized');
  assert.equal(listenerPid(text, 787), 0);
  assert.equal(listenerPid('', 8787), 0);
});

test('taskImage reads the image name of exactly that pid', () => {
  const text = '"node.exe","4321","Console","1","45,000 K"\r\n"notepad.exe","43210","Console","1","9,000 K"\r\n';
  assert.equal(taskImage(text, 4321), 'node.exe');
  assert.equal(taskImage(text, 43210), 'notepad.exe');
  assert.equal(taskImage('INFO: No tasks are running which match the specified criteria.', 4321), '');
});

test('nativeAppArgs needs a real native-app folder with both client files', t => {
  const root = mkdtempSync(join(tmpdir(), 'swg-launcher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(nativeAppArgs(root), []);
  mkdirSync(join(root, 'native-app'));
  writeFileSync(join(root, 'native-app', 'SwgClient.mjs'), '');
  assert.deepEqual(nativeAppArgs(root), [], 'wasm missing');
  writeFileSync(join(root, 'elsewhere.wasm'), '');
  symlinkSync(join(root, 'elsewhere.wasm'), join(root, 'native-app', 'SwgClient.wasm'));
  assert.deepEqual(nativeAppArgs(root), [], 'linked wasm refused');
  rmSync(join(root, 'native-app', 'SwgClient.wasm'));
  writeFileSync(join(root, 'native-app', 'SwgClient.wasm'), '');
  assert.deepEqual(nativeAppArgs(root), ['--native-app', join(root, 'native-app')]);
});

test('webPort follows SWG_WEB_PORT, then package.json, and refuses bad ports', () => {
  assert.equal(webPort({ SWG_WEB_PORT: '9001' }), 9001);
  assert.equal(webPort({}), JSON.parse(readFileSync('package.json', 'utf8')).config.webPort);
  assert.throws(() => webPort({ SWG_WEB_PORT: '70000' }), /Invalid SWG_WEB_PORT/);
});

test('shortcuts and folder window never run a .ps1 file or change the policy', () => {
  for (const [rel, cmd] of [['Start Web Client.cmd', 'start'], ['Stop Web Client.cmd', 'stop'], ['Set Game Folder.cmd', 'folder']]) {
    const src = readFileSync(rel, 'utf8');
    assert.match(src, new RegExp(`^"%NODE_EXE%" "%~dp0tools\\\\launcher\\.mjs" ${cmd}$`, 'm'));
    assert.doesNotMatch(src, /powershell|ExecutionPolicy|Bypass|Unrestricted/i);
  }
  const files = readFileSync('lib/game-files.js', 'utf8');
  assert.doesNotMatch(files, /'-File'/, 'the folder window is not started from a script file');
  assert.match(files, /'-Command', PICKER_COMMAND/);
  assert.doesNotMatch(files, /ExecutionPolicy|Bypass|Unrestricted/i);
  assert.equal(PICKER_COMMAND.includes('$env:SWG_FOLDER_PICKER'), true, 'path passed in the environment, not quoted');
  const pkg = readFileSync('host/PackageClient.ps1', 'utf8');
  assert.match(pkg, /'tools\/launcher\.mjs'/);
});

test('a native app without indices.json is refused at packaging and accepted at gateway start', () => {
  const pkg = readFileSync('host/PackageClient.ps1', 'utf8');
  const guard = pkg.indexOf("throw 'NativeAppDir has no indices.json.");
  assert.ok(guard > 0 && guard < pkg.indexOf("$files['native-app/indices.json'] ="), 'refused before it is added');
  assert.doesNotMatch(readFileSync('server.js', 'utf8'), /indices\.json/, 'the gateway starts without it and says nothing');
});

test('start opens the start page, also with a valid native-app folder, and names both', t => {
  assert.deepEqual(startUrls(8787, []), { web: 'http://127.0.0.1:8787/', native: null, open: 'http://127.0.0.1:8787/' });
  const root = mkdtempSync(join(tmpdir(), 'swg-launcher-open-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'native-app'));
  writeFileSync(join(root, 'native-app', 'SwgClient.mjs'), '');
  writeFileSync(join(root, 'native-app', 'SwgClient.wasm'), '');
  assert.deepEqual(startUrls(8787, nativeAppArgs(root)),
    { web: 'http://127.0.0.1:8787/', native: 'http://127.0.0.1:8787/native/', open: 'http://127.0.0.1:8787/' });
  const src = readFileSync('tools/launcher.mjs', 'utf8');
  assert.match(src, /console\.log\('SWG Web Client  %s', urls\.web\)/);
  assert.match(src, /console\.log\('Native client   %s', urls\.native\)/);
  assert.match(src, /openBrowser\(urls\.open\)/);
});

test('Set Game Folder says what each client needs, and never counts what it did not count', () => {
  assert.deepEqual(folderAnswer({ ready: true, issue: 'startup', detail: 'client.cfg' }, true), [1, 'Cannot use that game folder (client.cfg). Choose the folder your game starts from.']);
  assert.match(folderAnswer({ ready: false, issue: 'index', detail: 'sku0_client.toc' }, false)[1], /^Cannot use that SWG installation \(sku0_client\.toc\)\./);
  assert.deepEqual(folderAnswer({ ready: true, archives: 3, folder: 'C:\\SWG' }, true), [0, 'Found 3 game archives. Saved C:\\SWG']);
  assert.deepEqual(folderAnswer({ ready: true, count: 9, archives: 3, folder: 'C:\\SWG' }, false), [0, 'Verified 9 assets in 3 archives. Saved C:\\SWG']);
});

test('start does not show another copy, such as an earlier version, as this one', () => {
  const netstat = '  TCP    127.0.0.1:8787         0.0.0.0:0              LISTENING       4242\r\n';
  assert.equal(fromElsewhere({ pid: 4242, port: 8787 }, 8787, netstat), false, 'started from this folder');
  assert.equal(fromElsewhere({ pid: 7, port: 8787 }, 8787, netstat), true, 'the one started here has ended');
  assert.equal(fromElsewhere(null, 8787, netstat), true, 'never started from this folder');
  assert.equal(fromElsewhere(null, 8787, ''), false, 'unknown: as before');
  const src = readFileSync('tools/launcher.mjs', 'utf8');
  assert.match(src, /if \(await probe\(port\)\) \{\s+if \(await otherCopy\(port\)\) \{/);
});

test('explicit shared launch requires both files in the dedicated directory', t => {
  const root = mkdtempSync(join(tmpdir(), 'swg-launcher-multi-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'native-app'), multi = join(root, 'native-app-multi');
  mkdirSync(app); mkdirSync(multi);
  for (const file of ['SwgClient.mjs','SwgClient.wasm']) writeFileSync(join(app,file),'');
  writeFileSync(join(multi,'SwgClient.mjs'),'');
  assert.deepEqual(nativeAppArgs(root,undefined,true), []);
  writeFileSync(join(multi,'SwgClient.wasm'),'');
  assert.deepEqual(nativeAppArgs(root), ['--native-app',app]);
  const args = nativeAppArgs(root,undefined,true);
  assert.deepEqual(args,['--native-app',multi]);
  const web = 'http://127.0.0.1:8787/';
  assert.deepEqual(startUrls(8787,args,true), {web,native:web+'native/multi.html',open:web});
});
