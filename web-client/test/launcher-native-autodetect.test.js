// Verify WebClient.ps1 safely auto-detects a bundled native-app/SwgClient.mjs
// and host/Portable.txt documents /native/ without host paths, emails, or tokens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('WebClient.ps1 auto-detects confined native-app/SwgClient.mjs with shared process tracking args', () => {
  const src = readFileSync('WebClient.ps1', 'utf8');
  assert.match(src, /function Test-ReparsePoint\b/);
  assert.match(src, /function Assert-NotReparsePoint\b/);
  assert.match(src, /function Assert-ConfinedPath\b/);
  assert.match(src, /Assert-NotReparsePoint \$nativeDirCandidate 'native-app'/);
  assert.match(src, /Assert-NotReparsePoint \$nativeEntryCandidate 'native-app\/SwgClient\.mjs'/);
  assert.match(src, /Assert-ConfinedPath \$PSScriptRoot \$nativeEntryCandidate 'native-app\/SwgClient\.mjs'/);
  assert.match(src, /--native-app/);
  assert.match(src, /\$commandLine = '"' \+ \$node \+ '" ' \+ \$serverArgs/);
  assert.match(src, /Start-Process -FilePath \$node -ArgumentList \$serverArgs/);
});

test('host/Portable.txt documents optional native WASM client cleanly', () => {
  const text = readFileSync('host/Portable.txt', 'utf8');
  assert.match(text, /Optional native WASM client:/);
  assert.equal(text.split('If Start Web Client.cmd is unavailable').length, 2, 'said once');
  assert.match(text, /native-app/);
  assert.match(text, /\/native\//);
  assert.doesNotMatch(text, /\/home\/|\/mnt\/|\/Users\/|\/tmp\//);
  assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(text, /ghp_|github_pat_|sk-|AKIA/);
});

test('Start Web Client Direct.cmd launches Node directly without PowerShell or policy weakening', () => {
  const cmd = readFileSync('Start Web Client Direct.cmd', 'utf8');
  const pkg = readFileSync('host/PackageClient.ps1', 'utf8');
  assert.match(pkg, /'Start Web Client Direct\.cmd'/);
  assert.match(pkg, /'THIRD-PARTY-NOTICES\.txt'/);
  assert.match(pkg, /'COPYING\.LGPLv2\.1'/);
  assert.doesNotMatch(cmd, /powershell\.exe/i);
  assert.doesNotMatch(cmd, /ExecutionPolicy|Bypass|Unrestricted/i);
  assert.doesNotMatch(cmd, /\bgoto\b/i);
  assert.match(cmd, /pushd\s+"%~dp0"/i);
  assert.match(cmd, /runtime\\node\.exe/i);
  assert.match(cmd, /%%~aI/);
  assert.match(cmd, /:l=/);
  assert.match(cmd, /"%SystemRoot%\\System32\\where\.exe"\s+"\$PATH:node\.exe"/i);
  assert.match(cmd, /native-app\\SwgClient\.mjs/i);
  assert.match(cmd, /"%NODE_EXE%"\s+"server\.js"\s+--native-app\s+"native-app"/i);
  assert.match(cmd, /"%NODE_EXE%"\s+"server\.js"/i);
  assert.doesNotMatch(cmd, /\/home\/|\/mnt\/|\/Users\/|\/tmp\//);
  assert.doesNotMatch(cmd, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(cmd, /ghp_|github_pat_|sk-|AKIA/);
});

test('THIRD-PARTY-NOTICES.txt covers required components and stays hygiene-clean', () => {
  const notices = readFileSync('THIRD-PARTY-NOTICES.txt', 'utf8');
  for (const name of [
    'FFmpeg', 'libxml2', 'PCRE', 'STLport', 'Emscripten', 'musl', 'libc++',
    'compiler-rt', 'zlib', 'Three.js', 'miniaudio', 'dr_wav', 'dr_mp3',
    'Boost', 'config.hpp', 'smart_ptr.hpp', 'static_assert.hpp', 'utility.hpp',
    'Crypto++', 'Wei Dai', 'Colin Plumb', 'Blat', 'gensock', 'Heron',
    'SWG-Source/client-tools', 'native/third_party/fetch-third-party.sh',
  ]) {
    assert.ok(notices.includes(name), `missing notice for ${name}`);
  }
  assert.match(notices, /COPYING\.LGPLv2\.1/);
  assert.doesNotMatch(notices, /\/home\/|\/mnt\/|\/Users\/|\/tmp\//);
  assert.doesNotMatch(notices, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(notices, /ghp_|github_pat_|sk-|AKIA/);
  assert.doesNotMatch(notices, /\b(?:git@|github\.com[:/])[^\s]+\.git\b/i);
});
