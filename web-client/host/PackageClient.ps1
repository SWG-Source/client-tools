# Build a client-only Windows archive. Never copy settings, accounts, assets
# from an installed game, Docker files, or firewall helpers into the archive.
[CmdletBinding()]
param(
    [string]$Address,
    [ValidateRange(1,65535)][int]$LoginPort,
    [string]$NativeAppDir,
    [string]$OutputPath = (Join-Path $PSScriptRoot '..\..\..\SWG-Web-Client-Windows-x64.zip')
)
$ErrorActionPreference = 'Stop'

function Test-ReparsePoint([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    return ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
}

function Assert-NotReparsePoint([string]$Path, [string]$Label) {
    if ((Test-Path -LiteralPath $Path) -and (Test-ReparsePoint $Path)) {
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
        throw "Client file escapes repo root for ${Label}: $fullCandidate"
    }
    $rel = $fullCandidate.Substring($rootPrefix.Length)
    $cursor = $fullRoot
    foreach ($segment in ($rel -split '[\\/]')) {
        if (-not $segment) { continue }
        $cursor = Join-Path $cursor $segment
        if (-not (Test-Path -LiteralPath $cursor)) {
            throw "Missing client file $Candidate"
        }
        if (Test-ReparsePoint $cursor) {
            throw "Refusing reparse point for ${Label}: $cursor"
        }
    }
    return $fullCandidate
}

$rawRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$rootBase = [IO.Path]::GetPathRoot($rawRoot)
$root = if ($rawRoot.Length -gt $rootBase.Length) {
    $rawRoot.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
} else {
    $rootBase
}
Assert-NotReparsePoint $PSScriptRoot 'host directory'
Assert-NotReparsePoint $root 'repo root'

$nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCmd -or [string]::IsNullOrWhiteSpace($nodeCmd.Source)) {
    throw 'node.exe was not found on PATH.'
}
$node = $nodeCmd.Source
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
    throw "Missing node.exe at $node"
}
Assert-NotReparsePoint $node 'node.exe'
$license = Join-Path (Split-Path -Parent $node) 'LICENSE'
if (-not (Test-Path -LiteralPath $license -PathType Leaf)) {
    throw "Missing Node.js LICENSE at $license"
}
Assert-NotReparsePoint $license 'runtime/LICENSE'

$OutputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
Assert-NotReparsePoint $OutputPath 'OutputPath'
$outputParent = Split-Path -Parent $OutputPath
if ($outputParent -and (Test-Path -LiteralPath $outputParent)) {
    Assert-NotReparsePoint $outputParent 'OutputPath directory'
}

$includePreset = $PSBoundParameters.ContainsKey('Address')
if ($includePreset -ne $PSBoundParameters.ContainsKey('LoginPort')) {
    throw 'Supply both server settings or omit both to package an unconfigured client.'
}

& $node -e "if(process.platform!=='win32'||process.arch!=='x64'||parseInt(process.versions.node)<24) process.exit(1)"
if ($LASTEXITCODE -ne 0) { throw 'The package requires Windows x64 and Node.js 24 or newer.' }
$preset = $null
if ($includePreset) {
    if ($null -eq $Address -or $Address -notmatch '\A(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}\z') {
        throw 'Check the supplied server settings.'
    }
    Assert-ConfinedPath $root (Join-Path $root 'lib/destination.js') 'lib/destination.js' | Out-Null
    $presetLines = @(& $node --input-type=module -e "import path from 'node:path'; import {pathToFileURL} from 'node:url'; const {destination} = await import(pathToFileURL(path.join(process.argv[1], 'lib', 'destination.js')).href); const r = destination(null,{host:process.argv[2],port:Number(process.argv[3])}); console.log(JSON.stringify(r));" -- $root $Address $LoginPort)
    if ($LASTEXITCODE -ne 0 -or $presetLines.Count -ne 1 -or [string]::IsNullOrWhiteSpace($presetLines[0])) {
        throw 'Check the supplied server settings.'
    }
    $preset = $presetLines[0].Trim()
}

$portableFile = Assert-ConfinedPath $root (Join-Path $PSScriptRoot 'Portable.txt') 'START HERE.txt'
$files = [ordered]@{
    'runtime/node.exe' = $node
    'runtime/LICENSE' = $license
    'START HERE.txt' = $portableFile
}
foreach ($name in @(
    'server.js','package.json','README.md','docs/PLAYING.md','THIRD-PARTY-NOTICES.txt','COPYING.LGPLv2.1','check.js','WebClient.ps1','ChooseGameFolder.ps1','Start Web Client.cmd',
    'Start Web Client Direct.cmd',
    'Stop Web Client.cmd','Set Game Folder.cmd','Check Server.cmd',
    'tools/launcher.mjs','tools/generate-native-pins.mjs',
    'tools/check-native-presentation.mjs',
    'outpost/gateway.mjs','outpost/coverage.mjs','outpost/library.mjs','outpost/activation.mjs',
    'outpost/default-registry.json','outpost/registry.mjs','outpost/registry-files.mjs','outpost/subscriptions.mjs',
    'outpost/feed.mjs','outpost/host/sign.mjs','outpost/site.mjs','outpost/storage.mjs',
    'public/outpost/catalog.json','public/outpost/client.mjs','public/outpost/resources/kit-index.json',
    'public/outpost/model.mjs','public/outpost/parse.mjs','public/outpost/resolve.mjs',
    'public/outpost/updates.mjs','public/outpost/tools/tre-format.mjs',
    'node_modules/three/LICENSE','node_modules/three/build/three.core.js','node_modules/three/build/three.module.js'
)) {
    $files[$name] = Assert-ConfinedPath $root (Join-Path $root $name) $name
}
foreach ($folder in 'lib','lib/parity','lib/terrain','public','public/native') {
    $folderPath = Assert-ConfinedPath $root (Join-Path $root $folder) $folder
    foreach ($item in (Get-ChildItem -LiteralPath $folderPath -File | Sort-Object -Property Name)) {
        if ($item.Extension -cin '.js','.mjs','.css','.html','.png','.svg') {
            $files["$folder/$($item.Name)"] = Assert-ConfinedPath $root $item.FullName "$folder/$($item.Name)"
        }
    }
}
# Copy the pages, tools and guides served by Outpost. Never sweep private
# profiles, local galleries, server settings or keys into a player archive.
$siteModule = $files['outpost/site.mjs']
$siteFiles = @(& $node --input-type=module -e "import {pathToFileURL} from 'node:url'; const {outpostSiteFiles} = await import(pathToFileURL(process.argv[1]).href); for (const name of outpostSiteFiles()) console.log(name);" -- $siteModule)
if ($LASTEXITCODE -ne 0 -or !$siteFiles.Count) { throw 'Unable to read the Outpost file list.' }
foreach ($name in $siteFiles) {
    if ($name -cnotmatch '\A(?:public/outpost/(?:[a-z]+/)?[A-Za-z0-9_-]+(?:\.schema)?\.(?:mjs|css|html|svg|json)|docs/outpost/[A-Za-z0-9_-]+\.md)\z') {
        throw 'Invalid Outpost file path.'
    }
    if (!$files.Contains($name)) {
        $files[$name] = Assert-ConfinedPath $root (Join-Path $root $name) $name
    }
}
# Package only the named illustrations, never local game renders or gallery exports.
Assert-ConfinedPath $root (Join-Path $root 'public/paintings.js') 'public/paintings.js' | Out-Null
$paintings = @(& $node --input-type=module -e "import {pathToFileURL} from 'node:url'; import path from 'node:path'; const {paintings,paintingPath,surveyScanners}=await import(pathToFileURL(path.join(process.argv[1],'public','paintings.js')).href); for (const key of Object.keys(paintings)) if (key!=='tatooine') console.log(paintingPath(key)); for (const id of Object.keys(surveyScanners)) console.log('splashes/'+id+'.png'); console.log('splashes/orbit.jpg');" -- $root)
if ($LASTEXITCODE -ne 0 -or !$paintings.Count) { throw 'Unable to read the splash artwork list.' }
foreach ($painting in $paintings) {
    if ($painting -cnotmatch '\Asplashes/[a-z0-9_-]+\.(?:jpg|png)\z') { throw 'Invalid splash artwork path.' }
    $name = "public/$painting"
    $files[$name] = Assert-ConfinedPath $root (Join-Path $root $name) $name
}
if ($PSBoundParameters.ContainsKey('NativeAppDir')) {
    if ([string]::IsNullOrWhiteSpace($NativeAppDir) -or -not (Test-Path -LiteralPath $NativeAppDir -PathType Container)) {
        throw "Missing NativeAppDir directory: $NativeAppDir"
    }
    Assert-NotReparsePoint $NativeAppDir 'NativeAppDir'
    $nativeRoot = [IO.Path]::GetFullPath((Get-Item -LiteralPath $NativeAppDir -Force).FullName)
    foreach ($req in 'SwgClient.mjs','SwgClient.wasm') {
        $reqPath = Join-Path $nativeRoot $req
        if (-not (Test-Path -LiteralPath $reqPath -PathType Leaf)) { throw "Missing native app file: $req" }
        Assert-NotReparsePoint $reqPath "native-app/$req"
        $files["native-app/$req"] = $reqPath
    }
    foreach ($nativeItem in (Get-ChildItem -LiteralPath $nativeRoot -File | Sort-Object -Property Name)) {
        if ($nativeItem.Name -cmatch '\A[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(?:mjs|js|wasm)\z' -and
            -not $nativeItem.Name.Contains('..') -and
            $nativeItem.Name -cnotmatch '\Anative-.*\.mjs\z' -and
            $nativeItem.Name -cne 'native.css' -and
            -not $files.Contains("native-app/$($nativeItem.Name)")) {
            $files["native-app/$($nativeItem.Name)"] = Assert-ConfinedPath $nativeRoot $nativeItem.FullName "native-app/$($nativeItem.Name)"
        }
    }
    # Without indices.json /native/ would start with no game archives and then crash: refuse the package.
    $indicesPath = Join-Path $nativeRoot 'indices.json'
    if (-not (Test-Path -LiteralPath $indicesPath -PathType Leaf)) {
        throw 'NativeAppDir has no indices.json. Generate it with tools/generate-native-pins.mjs (npm run pins) before packaging.'
    }
    $files['native-app/indices.json'] = Assert-ConfinedPath $nativeRoot $indicesPath 'native-app/indices.json'
    foreach ($notice in 'THIRD-PARTY-NOTICES.txt','COPYING.LGPLv2.1') {
        $files["native-app/$notice"] = Assert-ConfinedPath $root (Join-Path $root $notice) "native-app/$notice"
    }
}
foreach ($key in @($files.Keys)) {
    $file = $files[$key]
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing client file $file" }
    Assert-NotReparsePoint $file $key
}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$prefix = 'SWG Web Client/'
# ZipArchiveMode.Create will fail if OutputPath already exists.
$succeeded = $false
$createdZip = $false
$zip = $null
try {
    $zip = [IO.Compression.ZipFile]::Open($OutputPath, [IO.Compression.ZipArchiveMode]::Create)
    $createdZip = $true
    foreach ($name in $files.Keys) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $files[$name], $prefix + $name) | Out-Null
    }
    if ($includePreset) {
        $entry = $zip.CreateEntry($prefix + 'server-address.json')
        $writer = [IO.StreamWriter]::new($entry.Open(), [Text.UTF8Encoding]::new($false))
        try { $writer.WriteLine($preset) } finally { $writer.Dispose() }
    }
    $succeeded = $true
} finally {
    if ($null -ne $zip) { $zip.Dispose() }
    if ($createdZip -and -not $succeeded -and (Test-Path -LiteralPath $OutputPath -PathType Leaf)) {
        Remove-Item -LiteralPath $OutputPath -Force -ErrorAction SilentlyContinue
    }
}
Get-Item -LiteralPath $OutputPath | Select-Object FullName, Length
