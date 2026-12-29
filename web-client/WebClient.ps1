# Windows launcher. Only manage Node when it is running this exact entry file.
[CmdletBinding()]
param([switch]$Stop, [switch]$NoBrowser, [switch]$ChooseFolder, [string]$ClientPath)
$ErrorActionPreference = 'Stop'
$entry = Join-Path $PSScriptRoot 'server.js'

function Test-ReparsePoint([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    return ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
}

function Assert-NotReparsePoint([string]$Path, [string]$Label) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($item -and (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "Refusing reparse point for ${Label}: $Path"
    }
}

function Assert-ConfinedPath([string]$RootDir, [string]$Candidate, [string]$Label) {
    $rawRoot = [IO.Path]::GetFullPath($RootDir)
    $rootBase = [IO.Path]::GetPathRoot($rawRoot)
    $fullRoot = if ($rawRoot.Length -gt $rootBase.Length) {
        $rawRoot.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    } else {
        $rootBase
    }
    $rootPrefix = if ($fullRoot.EndsWith([IO.Path]::DirectorySeparatorChar) -or $fullRoot.EndsWith([IO.Path]::AltDirectorySeparatorChar)) {
        $fullRoot
    } else {
        $fullRoot + [IO.Path]::DirectorySeparatorChar
    }
    $fullCandidate = [IO.Path]::GetFullPath($Candidate)
    if (-not $fullCandidate.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Path escapes launcher root for ${Label}: $fullCandidate"
    }
    $rel = $fullCandidate.Substring($rootPrefix.Length)
    $cursor = $fullRoot
    foreach ($segment in ($rel -split '[\\/]')) {
        if (-not $segment) { continue }
        $cursor = Join-Path $cursor $segment
        Assert-NotReparsePoint $cursor $Label
        if (-not (Test-Path -LiteralPath $cursor)) {
            throw "Missing path for ${Label}: $Candidate"
        }
    }
    return $fullCandidate
}

$port = if ($env:SWG_WEB_PORT) { [int]$env:SWG_WEB_PORT } else {
    $manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw | ConvertFrom-Json
    [int]$manifest.config.webPort
}
if ($port -lt 1 -or $port -gt 65535) { throw 'Invalid SWG_WEB_PORT.' }
$url = "http://127.0.0.1:$port/"
$node = Join-Path $PSScriptRoot 'runtime\node.exe'
$portable = Test-Path -LiteralPath $node -PathType Leaf
if (-not $portable) {
    $nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $nodeCmd -or [string]::IsNullOrWhiteSpace($nodeCmd.Source)) {
        throw 'node.exe was not found on PATH.'
    }
    $node = $nodeCmd.Source
}
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
    throw "Missing node.exe at $node"
}
$nodeItem = Get-Item -LiteralPath $node -Force
if (($nodeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw "Refusing reparse-point node.exe at $node"
}
$nativeAppDir = $null
$nativeDirCandidate = Join-Path $PSScriptRoot 'native-app'
Assert-NotReparsePoint $nativeDirCandidate 'native-app'
$nativeEntryCandidate = Join-Path $nativeDirCandidate 'SwgClient.mjs'
Assert-NotReparsePoint $nativeEntryCandidate 'native-app/SwgClient.mjs'
$nativeWasmCandidate = Join-Path $nativeDirCandidate 'SwgClient.wasm'
Assert-NotReparsePoint $nativeWasmCandidate 'native-app/SwgClient.wasm'
if ((Test-Path -LiteralPath $nativeDirCandidate -PathType Container) -and (Test-Path -LiteralPath $nativeEntryCandidate -PathType Leaf) -and (Test-Path -LiteralPath $nativeWasmCandidate -PathType Leaf)) {
    $resolvedNativeEntry = Assert-ConfinedPath $PSScriptRoot $nativeEntryCandidate 'native-app/SwgClient.mjs'
    Assert-ConfinedPath $PSScriptRoot $nativeWasmCandidate 'native-app/SwgClient.wasm' | Out-Null
    $nativeAppDir = Split-Path -Parent $resolvedNativeEntry
    $nativeDriveRoot = [IO.Path]::GetPathRoot($nativeAppDir)
    if ($nativeAppDir.Length -gt $nativeDriveRoot.Length) {
        $nativeAppDir = $nativeAppDir.TrimEnd('\', '/')
    }
}
$serverArgs = if ($nativeAppDir) {
    '"' + $entry + '" --native-app "' + $nativeAppDir + '"'
} else {
    '"' + $entry + '"'
}
$commandLine = '"' + $node + '" ' + $serverArgs
$ours = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Trim() -eq $commandLine })
if ($ours) {
    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    $ours = @($ours | Where-Object { $listeners.OwningProcess -contains $_.ProcessId })
}
if ($Stop) {
    foreach ($server in $ours) {
        $process = Get-Process -Id $server.ProcessId
        if ($process.Path -eq $node -and ($process.StartTime - $server.CreationDate).Duration().TotalMilliseconds -lt 1) {
            Stop-Process -InputObject $process
            Write-Host 'Stopped the SWG web client.'
        } else { throw 'The process identity changed. No action taken.' }
    }
    if (-not $ours) { Write-Host 'The launcher has no running web client.' }
    return
}
if ($ChooseFolder -or $ClientPath) {
    if ($ours) { throw 'Choose Change folder on the sign-in screen, or stop the web client before using this shortcut.' }
    $configure = Join-Path $PSScriptRoot 'lib\game-files.js'
    if ($ClientPath) {
        if (-not (Test-Path -LiteralPath $ClientPath -PathType Container)) { throw 'ClientPath must be an existing directory.' }
        $clientItem = Get-Item -LiteralPath $ClientPath -Force
        if (($clientItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'ClientPath must not be a symlink or junction.'
        }
        $resolvedClientPath = [IO.Path]::GetFullPath($clientItem.FullName)
        $driveRoot = [IO.Path]::GetPathRoot($resolvedClientPath)
        if ($resolvedClientPath.Length -gt $driveRoot.Length) {
            $resolvedClientPath = $resolvedClientPath.TrimEnd('\', '/')
        }
        & $node $configure $resolvedClientPath
    } else { & $node $configure }
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($ChooseFolder) { return }
}
if (-not $ours) {
    $started = Start-Process -FilePath $node -ArgumentList $serverArgs -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
}
for ($attempt = 0; $attempt -lt 50; $attempt++) {
    Start-Sleep -Milliseconds 200
    if ($started -and $started.HasExited) { break }
    try {
        $target = Invoke-RestMethod -Uri ($url + 'api/target') -TimeoutSec 2 -MaximumRedirection 0
        if (($target.host -eq '' -and $target.port -eq '') -or
            ($target.host -and $target.port -ge 1 -and $target.port -le 65535)) {
            Write-Host "SWG Web Client  $url"
            if (-not $NoBrowser) { Start-Process -FilePath $url }
            return
        }
    } catch { continue }
}
throw "Unable to open the client. Run '$node' with server.js in the web-client folder to see startup errors."
