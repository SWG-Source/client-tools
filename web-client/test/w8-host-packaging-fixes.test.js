import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const readUtf8 = (rel) => utf8Fatal.decode(readFileSync(join(repoRoot, rel)));

let hasPwsh = false;
try {
  execFileSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { stdio: 'ignore' });
  hasPwsh = true;
} catch {
  hasPwsh = false;
}

test('W8: host/PackageClient.ps1 enforces reparse-point rejection, root confinement, absolute ESM import, deterministic sorting, and partial-zip cleanup', () => {
  const src = readUtf8('host/PackageClient.ps1');

  // Reparse-point rejection and canonical $root confinement helpers.
  assert.match(src, /function\s+Test-ReparsePoint\b/);
  assert.match(src, /\[IO\.FileAttributes\]::ReparsePoint/);
  assert.match(src, /function\s+Assert-NotReparsePoint\b/);
  assert.match(src, /function\s+Assert-ConfinedPath\b/);
  assert.match(src, /\[IO\.Path\]::GetFullPath\(/);
  assert.match(src, /StartsWith\(\$rootPrefix,\s*\[StringComparison\]::OrdinalIgnoreCase\)/);

  // Checked on host dir, repo root, node.exe, LICENSE, OutputPath, Portable.txt, explicit files, and swept folders/files.
  assert.match(src, /Assert-NotReparsePoint\s+\$PSScriptRoot\b/);
  assert.match(src, /Assert-NotReparsePoint\s+\$root\b/);
  assert.match(src, /Assert-NotReparsePoint\s+\$node\b/);
  assert.match(src, /Assert-NotReparsePoint\s+\$license\b/);
  assert.match(src, /Assert-NotReparsePoint\s+\$OutputPath\b/);
  assert.match(src, /Assert-ConfinedPath\s+\$root\s+\(Join-Path\s+\$PSScriptRoot\s+'Portable\.txt'\)/);
  assert.match(src, /\$files\[\$name\]\s*=\s*Assert-ConfinedPath\s+\$root\s+\(Join-Path\s+\$root\s+\$name\)/);
  assert.match(src, /\$folderPath\s*=\s*Assert-ConfinedPath\s+\$root\s+\(Join-Path\s+\$root\s+\$folder\)/);
  assert.match(src, /\$files\["\$folder\/\$\(\$item\.Name\)"\]\s*=\s*Assert-ConfinedPath\s+\$root\s+\$item\.FullName/);

  // Null check on Get-Command node.exe.
  assert.match(src, /\$nodeCmd\s*=\s*Get-Command\s+node\.exe\s+-CommandType\s+Application\b/);
  assert.match(src, /if\s*\(-not\s+\$nodeCmd\s+-or\s+\[string\]::IsNullOrWhiteSpace\(\$nodeCmd\.Source\)\)/);

  // Absolute file:// import of lib/destination.js via $root arg (no Push-Location CWD reliance),
  // strict IPv4 pre-check (blocking PS 5.1 quote-splitting), and writing destination()'s validated JSON.
  assert.doesNotMatch(src, /\bPush-Location\b/);
  assert.doesNotMatch(src, /from\s+'\.\/lib\/destination\.js'/);
  assert.match(src, /\$Address\s+-notmatch\s+'\\A\(\?:0\|\[1-9\]\\d\{0,2\}\)\(\?:\\\.\(\?:0\|\[1-9\]\\d\{0,2\}\)\)\{3\}\\z'/);
  assert.match(src, /pathToFileURL\(path\.join\(process\.argv\[1\],\s*'lib',\s*'destination\.js'\)\)/);
  assert.match(src, /const r = destination\(null,\{host:process\.argv\[2\],port:Number\(process\.argv\[3\]\)\}\);\s*console\.log\(JSON\.stringify\(r\)\);/);
  assert.match(src, /--\s+\$root\s+\$Address\s+\$LoginPort\b/);
  assert.doesNotMatch(src, /ConvertTo-Json/);
  assert.match(src, /\$preset\s*=\s*\$presetLines\[0\]\.Trim\(\)/);
  assert.match(src, /\$writer\.WriteLine\(\$preset\)/);

  // Deterministic sorting and case-sensitive extension matching (-cin).
  assert.match(src, /Get-ChildItem\s+-LiteralPath\s+\$folderPath\s+-File\s*\|\s*Sort-Object\s+-Property\s+Name/);
  assert.match(src, /\$item\.Extension\s+-cin\s+'\.js','\.mjs','\.css','\.html','\.png','\.svg'/);

  // Partial archive cleanup on failure without deleting pre-existing OutputPath.
  assert.match(src, /\$succeeded\s*=\s*\$false/);
  assert.match(src, /\$createdZip\s*=\s*\$false/);
  assert.match(src, /\$createdZip\s*=\s*\$true/);
  assert.match(src, /\$succeeded\s*=\s*\$true/);
  assert.match(src, /finally\s*\{[\s\S]*?\$zip\.Dispose\(\)[\s\S]*?if\s*\(\$createdZip\s+-and\s+-not\s+\$succeeded[\s\S]*?Remove-Item\s+-LiteralPath\s+\$OutputPath\s+-Force/);

  // Ensure the exact destination.js dynamic import contract works under Node.
  const out = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import path from 'node:path'; import {pathToFileURL} from 'node:url'; const {destination} = await import(pathToFileURL(path.join(process.argv[1], 'lib', 'destination.js')).href); const r = destination(null, {host: process.argv[2], port: Number(process.argv[3])}); console.log(JSON.stringify(r));",
      '--',
      repoRoot,
      '127.0.0.1',
      '44453',
    ],
    { encoding: 'utf8' },
  ).trim();
  assert.deepEqual(JSON.parse(out), { host: '127.0.0.1', port: 44453 });
  assert.equal(pathToFileURL(join(repoRoot, 'lib', 'destination.js')).protocol, 'file:');
});

test('W8: WebClient.ps1 null-checks and rejects reparse-point node.exe and -ClientPath, and trims trailing backslash before argv handoff', () => {
  const src = readUtf8('WebClient.ps1');

  assert.match(src, /\$nodeCmd\s*=\s*Get-Command\s+node\.exe\s+-CommandType\s+Application\b/);
  assert.match(src, /if\s*\(-not\s+\$nodeCmd\s+-or\s+\[string\]::IsNullOrWhiteSpace\(\$nodeCmd\.Source\)\)/);
  assert.match(src, /\$nodeItem\s*=\s*Get-Item\s+-LiteralPath\s+\$node\s+-Force/);
  assert.match(src, /\$nodeItem\.Attributes\s+-band\s+\[IO\.FileAttributes\]::ReparsePoint/);

  assert.match(src, /\$clientItem\s*=\s*Get-Item\s+-LiteralPath\s+\$ClientPath\s+-Force/);
  assert.match(src, /\$clientItem\.Attributes\s+-band\s+\[IO\.FileAttributes\]::ReparsePoint/);
  assert.match(src, /\[IO\.Path\]::GetFullPath\(\$clientItem\.FullName\)/);
  assert.match(src, /\[IO\.Path\]::GetPathRoot\(\$resolvedClientPath\)/);
  assert.match(src, /if\s*\(\$resolvedClientPath\.Length\s+-gt\s+\$driveRoot\.Length\)\s*\{\s*\$resolvedClientPath\s*=\s*\$resolvedClientPath\.TrimEnd\('\\',\s*'\/'\)/);
  assert.match(src, /&\s+\$node\s+\$configure\s+\$resolvedClientPath\b/);
});

test('W8: Windows .cmd wrappers avoid bare powershell.exe, avoid CWD node.exe hijack, and propagate exit codes', () => {
  // A fresh Windows runs no .ps1 file (default execution policy): the shortcuts run tools/launcher.mjs
  // with the bundled node.exe and never change a policy.
  const psWrapperExpect = [
    ['Start Web Client.cmd', /^"%NODE_EXE%" "%~dp0tools\\launcher\.mjs" start$/m],
    ['Stop Web Client.cmd', /^"%NODE_EXE%" "%~dp0tools\\launcher\.mjs" stop$/m],
    ['Set Game Folder.cmd', /^"%NODE_EXE%" "%~dp0tools\\launcher\.mjs" folder$/m],
  ];
  for (const [rel, re] of psWrapperExpect) {
    const src = readUtf8(rel);
    assert.match(src, /setlocal\s+DisableDelayedExpansion/i, `${rel} missing DisableDelayedExpansion`);
    assert.match(src, /set\s+"NoDefaultCurrentDirectoryInExePath=1"/i, `${rel} missing NoDefaultCurrentDirectoryInExePath=1`);
    assert.match(src, /if\s+not\s+defined\s+SystemRoot\s+exit\s+\/b\s+1/i, `${rel} missing SystemRoot guard`);
    assert.ok(
      src.search(/if\s+not\s+defined\s+SystemRoot\s+exit\s+\/b\s+1/i) < src.search(/%SystemRoot%\\System32\\/i),
      `${rel} must guard SystemRoot before invoking System32`,
    );
    assert.match(src, re, `${rel} should run tools/launcher.mjs with the found node.exe`);
    assert.doesNotMatch(src, /powershell\.exe|ExecutionPolicy|Bypass|\.ps1\b/i, `${rel} must not need PowerShell scripts`);
    assert.match(src, /Refusing reparse-point runtime\\node\.exe/, `${rel} must refuse a linked node.exe`);
    assert.match(src, /set\s+"RESULT=%ERRORLEVEL%"/i, `${rel} missing RESULT capture`);
    assert.match(src, /exit\s+\/b\s+%RESULT%/i, `${rel} missing RESULT exit`);
  }

  for (const rel of ['Check Server.cmd', 'Start Web Client Direct.cmd']) {
    const src = readUtf8(rel);
    assert.match(src, /setlocal\s+DisableDelayedExpansion/i, `${rel} missing DisableDelayedExpansion`);
    assert.match(src, /set\s+"NoDefaultCurrentDirectoryInExePath=1"/i, `${rel} missing NoDefaultCurrentDirectoryInExePath=1`);
    assert.match(src, /if\s+not\s+defined\s+SystemRoot\s+exit\s+\/b\s+1/i, `${rel} missing SystemRoot guard`);
    assert.ok(
      src.search(/if\s+not\s+defined\s+SystemRoot\s+exit\s+\/b\s+1/i) < src.search(/%SystemRoot%\\System32\\/i),
      `${rel} must guard SystemRoot before invoking System32`,
    );
    assert.match(src, /'\^""%SystemRoot%\\System32\\where\.exe"\s+"\$PATH:node\.exe"\^"\s+2\^>nul'/i, `${rel} must resolve node.exe via System32 where.exe with $PATH:node.exe and cmd /c quoting`);
    assert.doesNotMatch(src, /^\s*node\.exe\b/im, `${rel} must not invoke bare node.exe`);
    assert.match(src, /"%NODE_EXE%"\s+/i, `${rel} must invoke resolved NODE_EXE`);
    assert.match(src, /set\s+"RESULT=%ERRORLEVEL%"[\s\S]*?pause[\s\S]*?exit\s+\/b\s+%RESULT%/i, `${rel} must capture RESULT before pause and exit with it`);
  }
});

test('W8: PowerShell scripts parse cleanly with pwsh when installed', { skip: !hasPwsh && 'needs PowerShell (pwsh) on the PATH' }, () => {
  for (const rel of ['host/PackageClient.ps1', 'WebClient.ps1']) {
    const abs = join(repoRoot, rel);
    const out = execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-Command',
        `$tokens = $null; $errors = $null; [System.Management.Automation.Language.Parser]::ParseFile('${abs.replaceAll("'", "''")}', [ref]$tokens, [ref]$errors) | Out-Null; if ($errors.Count) { $errors | ForEach-Object { Write-Error $_.ToString() }; exit 1 }`,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(out.trim(), '');
  }
});
