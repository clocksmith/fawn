# Build the JavaScript Doe D3D12 addon and run its tests on WARP and on the GPU. Then do the same through the package, as
# an app would: its own build command, the shared WebGPU frontend, compiled WGSL, and an install into an empty project.
#
#   powershell -ExecutionPolicy Bypass -File runtime\js\tests\run-d3d12-windows.ps1
#
# Needs Windows x64, Node 22, and Visual Studio build tools with a Windows SDK. Installs nothing: Node's headers and the
# DXC compiler go into -Work after a hash check. The whole output is also in run.log there. Exits 1 when anything fails.
param(
  [string]$Work = (Join-Path $env:TEMP 'doe-js-d3d12'),
  [string]$NodeSdk = '', # a folder with node_api.h and node.lib, to skip the first download
  [string]$Dxc = '',     # dxcompiler.dll, to skip the second
  [string[]]$Adapters = @('software', 'hardware'),
  [switch]$NoDebugLayer
)
$ErrorActionPreference = 'Stop'
$Adapters = $Adapters -split ',' # -File passes a list as one string
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$DxcName = 'dxc_2026_09_29'
$DxcUrl = "https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.9.2609/$DxcName.zip"
$DxcHash = 'ad31b1fc8443175d204f77a611fdb3ef2ec42759bdc2f1167368de24a4a7e7f1'
$Source = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force $Work | Out-Null
$Work = (Resolve-Path $Work).Path
$Log = Join-Path $Work 'run.log'
Set-Content $Log '' -Encoding Oem

function Write-Log([string]$Text) {
  Write-Host $Text
  Add-Content $Log $Text -Encoding Oem
}

# Runs lines as a batch file, which keeps quoting simple. They send stderr to stdout, or it would stop Windows PowerShell.
function Invoke-Batch([string]$Name, [string[]]$Lines) {
  $batch = Join-Path $Work "$Name.cmd"
  Set-Content $batch (@('@echo off') + $Lines + 'exit /b %ERRORLEVEL%') -Encoding Oem
  Write-Log "== $Name"
  & cmd.exe /d /c $batch | ForEach-Object { Write-Log "$_" }
  $script:BatchExit = $LASTEXITCODE
  Write-Log "== $Name exit $BatchExit"
}

function Get-Verified([string]$Url, [string]$Hash, [string]$Path) {
  if (!(Test-Path $Path) -or (Get-FileHash $Path -Algorithm SHA256).Hash -ne $Hash) {
    Write-Log "download $Url"
    Invoke-WebRequest $Url -OutFile $Path -UseBasicParsing
  }
  if ((Get-FileHash $Path -Algorithm SHA256).Hash -ne $Hash) { throw "$Url does not have the SHA-256 hash $Hash" }
}

$version = (& node -p 'process.version').Trim()
$arch = (& node -p 'process.arch').Trim()
Write-Log "Windows $([Environment]::OSVersion.Version), PowerShell $($PSVersionTable.PSVersion), Node $version $arch"
if ($arch -ne 'x64') { throw 'this script builds for x64 Node only' }

if (!$NodeSdk) {
  $dist = "https://nodejs.org/dist/$version"
  $NodeSdk = Join-Path $Work "node-$version"
  New-Item -ItemType Directory -Force $NodeSdk | Out-Null
  $sums = Join-Path $NodeSdk 'SHASUMS256.txt'
  if (!(Test-Path $sums)) { Invoke-WebRequest "$dist/SHASUMS256.txt" -OutFile $sums -UseBasicParsing }
  $hashes = @{}
  foreach ($line in Get-Content $sums) { $hash, $name = $line -split '\s+', 2; if ($name) { $hashes[$name.Trim()] = $hash } }
  $archive = "node-$version-headers.tar.gz"
  Get-Verified "$dist/$archive" $hashes[$archive] (Join-Path $NodeSdk $archive)
  Get-Verified "$dist/win-x64/node.lib" $hashes['win-x64/node.lib'] (Join-Path $NodeSdk 'node.lib')
  & "$env:SystemRoot\System32\tar.exe" -xzf (Join-Path $NodeSdk $archive) -C $NodeSdk --strip-components=3 "node-$version/include/node"
  if ($LASTEXITCODE) { throw 'could not unpack the Node headers' }
}
$NodeSdk = (Resolve-Path $NodeSdk).Path
foreach ($file in 'node_api.h', 'node.lib') { if (!(Test-Path (Join-Path $NodeSdk $file))) { throw "$NodeSdk has no $file" } }

if (!$Dxc) {
  $archive = Join-Path $Work "$DxcName.zip"
  Get-Verified $DxcUrl $DxcHash $archive
  $folder = Join-Path $Work $DxcName
  if (!(Test-Path $folder)) { Expand-Archive $archive $folder }
  $Dxc = Join-Path $folder 'bin\x64\dxcompiler.dll'
}
if (!(Test-Path $Dxc)) { throw "no DXC at $Dxc" }
$Dxc = (Resolve-Path $Dxc).Path
Write-Log "DXC $((Get-Item $Dxc).VersionInfo.FileVersion)"

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (!(Test-Path $vswhere)) { throw 'no Visual Studio installer, so no build tools' }
$studio = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1
if (!$studio) { throw 'no x64 C++ build tools' }
$shell = "call `"$studio\Common7\Tools\VsDevCmd.bat`" -arch=x64 -host_arch=x64 >nul 2>&1 || exit /b 1"
$addon = Join-Path $Work 'doe_js_d3d12.node'
Invoke-Batch 'build' @(
  $shell,
  "cd /d `"$Work`"",
  ("cl /nologo /MP /std:c11 /O2 /W4 /WX /D_CRT_SECURE_NO_WARNINGS /DNAPI_VERSION=8 /I`"$NodeSdk`" /c" +
    " `"$Source\d3d12-core-abi.c`" `"$Source\d3d12-resource-abi.c`" `"$Source\d3d12-pipeline-abi.c`" `"$Source\d3d12-stream-abi.c`" `"$Source\node-d3d12-transport-abi.c`" 2>&1 || exit /b 1"),
  "cl /nologo /std:c++17 /O2 /W4 /WX /EHs-c- /GR- /D_CRT_SECURE_NO_WARNINGS /c `"$Source\d3d12-dxc-abi.cpp`" 2>&1 || exit /b 1",
  ("link /nologo /DLL d3d12-core-abi.obj d3d12-resource-abi.obj d3d12-pipeline-abi.obj d3d12-stream-abi.obj d3d12-dxc-abi.obj node-d3d12-transport-abi.obj" +
    " d3d12.lib dxgi.lib dxguid.lib `"$NodeSdk\node.lib`" /OUT:`"$addon`" 2>&1"))
if ($BatchExit) { throw "the addon did not build. See $Log" }

$debug = !$NoDebugLayer
if ($debug -and !(Test-Path "$env:SystemRoot\System32\d3d12SDKLayers.dll")) {
  Write-Log 'NOTE: the D3D12 debug layer (Graphics Tools) is not on this machine, so nothing checks for API misuse'
  $debug = $false
}
$env:DOE_JS_D3D12_NODE_ABI = $addon
$env:DOE_JS_DXC_DLL = $Dxc
$env:DOE_JS_D3D12_DEBUG = [string][int]$debug
$results = [ordered]@{}
Invoke-Batch 'constants' @($shell, "node --test-reporter=spec `"$Source\d3d12-formats.test.js`" 2>&1") # against this SDK's headers
$results['constants'] = $BatchExit
Invoke-Batch 'fake-device' @("node --test-reporter=spec `"$Source\d3d12-driver.test.js`" 2>&1")
$results['fake device'] = $BatchExit
foreach ($adapter in $Adapters) { # one process each, so a crash on one still leaves the other's results
  $env:DOE_JS_D3D12_ADAPTERS = $adapter
  Invoke-Batch $adapter @("node --test-reporter=spec `"$Source\d3d12-hardware.test.js`" 2>&1")
  $results[$adapter] = $BatchExit
}

# From here on nothing names the addon, so the package has to build and find its own.
$env:DOE_JS_D3D12_NODE_ABI = $null
$env:DOE_JS_NODE_SDK = $NodeSdk
$inSource = "cd /d `"$Source`" || exit /b 1"
Invoke-Batch 'package-build' @($shell, $inSource, 'node build-host-library.js 2>&1')
$results['package build'] = $BatchExit
$frontend = 'provider gpu-frontend gpu-frontend-rules gpu-frontend-render gpu-driver-errors gpu-timestamps wgsl-behaviour wgsl-graphics wgsl-texture-fence' -split ' '
$node = if ($debug) { 'node --import ./tests/d3d12-debug-layer.js' } else { 'node' }
$files = ($frontend | ForEach-Object { "$_.test.js" }) -join ' '
foreach ($adapter in $Adapters) {
  $env:DOE_JS_ADAPTER_TYPE = $adapter
  $steps = [ordered]@{
    'frontend' = @($inSource, "$node --test --test-concurrency=1 --test-reporter=spec $files 2>&1")
    # Without the debug layer, which lets a submission return only when the GPU has finished it.
    'early-readback' = @($inSource, 'node --test --test-reporter=spec gpu-early-readback.test.js 2>&1')
    'compute-parity' = @($inSource, "$node compute-parity.js d3d12-$adapter 2>&1")
    'binding-ranges' = @($inSource, "$node tests/compute-binding-ranges.js d3d12-$adapter 2>&1")
    'clean-install' = @($shell, $inSource, 'node ../../packages/doe-gpu/test/javascript-clean-install.js --host node 2>&1')
  }
  foreach ($name in $steps.Keys) {
    Invoke-Batch "$adapter-$name" $steps[$name]
    $results["$adapter $name"] = $BatchExit
  }
}
Write-Log "== summary, debug layer $(if ($debug) { 'on' } else { 'off' })"
foreach ($name in $results.Keys) { Write-Log "$name $(if ($results[$name]) { "FAILED, exit $($results[$name])" } else { 'passed' })" }
Write-Log "log: $Log"
if ($results.Values | Where-Object { $_ }) { exit 1 }
exit 0
