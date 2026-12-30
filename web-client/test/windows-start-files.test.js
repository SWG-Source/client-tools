// The Windows start files as a new player meets them: from incomplete checkouts, in an old console, in folders with unusual names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GameFiles } from '../lib/game-files.js';

// Each start file and the file it hands over to.
const STARTS = {
  'Start Win64 Web Client.cmd': 'Start Web Client.cmd', 'Start Win64 Web Multi.cmd': 'Start Web Client.cmd',
  'Start Web Client.cmd': 'tools\\launcher.mjs', 'Stop Web Client.cmd': 'tools\\launcher.mjs', 'Set Game Folder.cmd': 'tools\\launcher.mjs',
  'Start Web Client Direct.cmd': 'server.js', 'Check Server.cmd': 'check.js',
};

test('an incomplete checkout directs the player to restore missing source files', () => {
  for (const [name, target] of Object.entries(STARTS)) {
    const text = readFileSync(name, 'utf8').replaceAll('\r\n', '\n');
    const check = `if not exist "%~dp0${target}" (\n    echo Run this shortcut from the complete web-client folder.\n` +
      '    echo Restore missing files from your source checkout and try again.\n    pause\n    exit /b 1\n)\n';
    assert.equal(text.split(check).length, 2, name);
    if (text.includes('node.exe')) assert.match(text, /Install Node\.js 24 or newer for Windows .*PATH\./, name);
    for (const later of ['node.exe', 'pushd']) if (text.includes(later)) assert.ok(text.indexOf(check) < text.indexOf(later), `${name}: before ${later}`);
  }
});

test('START HERE and the start files have only characters that every console shows', () => {
  for (const name of [...Object.keys(STARTS), 'WebClient.ps1', 'ChooseGameFolder.ps1', 'host/Portable.txt', 'tools/launcher.mjs', 'check.js']) {
    assert.doesNotMatch(readFileSync(name, 'utf8'), /[^\t\r\n\x20-\x7e]/, name);
  }
});

test('the client and the game may stand in folders with unusual names', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'swg-names-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const names = ['100% Fun', 'SWG%20Client', '50% a 60% b', 'Rock & Co', 'Hey! You!', 'Games (x86)', '[SWG] {x}', "it's ^ ok; a=b, c #1", 'Jos\u00e9 M\u00fcller', 'Jose\u0301', '\u0395\u03bb\u03bb\u03ac\u03b4\u03b1'];
  for (const name of names) {
    const app = join(root, name), game = join(app, 'game');
    for (const folder of ['tools', 'native-app', 'game']) mkdirSync(join(app, folder), { recursive: true });
    copyFileSync('tools/launcher.mjs', join(app, 'tools/launcher.mjs'));
    copyFileSync('package.json', join(app, 'package.json'));
    for (const file of ['SwgClient.mjs', 'SwgClient.wasm']) writeFileSync(join(app, 'native-app', file), '');
    const launcher = await import(pathToFileURL(join(app, 'tools/launcher.mjs')));
    assert.deepEqual(launcher.nativeAppArgs(), ['--native-app', join(app, 'native-app')], name);
    assert.equal(launcher.webPort({}), 8787, name);
    writeFileSync(join(game, 'client.cfg'), '[SharedFile]\nsearchTree_00_1=a.tre\n');
    writeFileSync(join(game, 'a.tre'), Buffer.concat([Buffer.from('EERT5000'), Buffer.alloc(56)]));
    const files = new GameFiles({ file: join(app, 'game-folders.json'), client: '', native: true });
    const result = await files.choose(undefined, game);
    assert.deepEqual([result.ready, result.folder], [true, game], name);
    files.close();
    const again = new GameFiles({ file: join(app, 'game-folders.json'), client: '', native: true });
    assert.equal((await again.status()).folder, game, `${name}: saved and read again`);
    again.close();
  }
});

test('Windows source launchers resolve Node on PATH even if where.exe cannot enumerate it', () => {
  for (const name of Object.keys(STARTS).filter(name => !name.startsWith('Start Win64 '))) {
    const cmd = readFileSync(name, 'utf8');
    const fallback = 'if not defined NODE_EXE for %%I in (node.exe) do set "NODE_EXE=%%~$PATH:I"';
    assert.ok(cmd.includes(fallback), name);
    assert.ok(cmd.indexOf('$PATH:node.exe') < cmd.indexOf(fallback), name);
    assert.ok(cmd.indexOf(fallback) < cmd.indexOf('if not defined NODE_EXE ('), name);
  }
});
