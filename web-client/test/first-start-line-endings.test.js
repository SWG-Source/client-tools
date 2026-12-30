// Windows script files are checked out with Windows line endings; no other file type is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const noGit = spawnSync('git', ['--version']).status !== 0 && 'git is not installed';

test('only .cmd and .ps1 files get CRLF', { skip: noGit }, t => {
  assert.ok(existsSync('.gitattributes'), '.gitattributes is missing');
  const root = mkdtempSync(join(tmpdir(), 'swg-eol-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync('.gitattributes', join(root, '.gitattributes'));
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout;
  git('init', '-q');
  const eol = name => git('check-attr', 'eol', '--', name).trim().split(': ').at(-1);
  for (const name of ['Start Web Client.cmd', 'WebClient.ps1', 'host/PackageClient.ps1']) assert.equal(eol(name), 'crlf', name);
  for (const name of ['server.js', 'README.md', 'package-lock.json', 'public/index.html', 'native/build.sh', 'THIRD-PARTY-NOTICES.txt'])
    assert.equal(eol(name), 'unspecified', name);
});
