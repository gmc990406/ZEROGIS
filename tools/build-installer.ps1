[CmdletBinding()]
param(
    [string]$ReleaseDir = '',
    [string]$RedistDir = '',
    [string]$OutputDir = '',
    [string]$Version = '3.6.3',
    [string]$WorkRoot = $(if ($env:ZERO_DATA_ROOT) { Join-Path $env:ZERO_DATA_ROOT 'work' } else { [IO.Path]::GetTempPath() })
)

$ErrorActionPreference = 'Stop'
$source = Split-Path $PSScriptRoot -Parent
$workspaceRoot = Split-Path $source -Parent

if (-not $ReleaseDir) { $ReleaseDir = Join-Path $workspaceRoot '发包区\release' }
if (-not $RedistDir)  { $RedistDir  = Join-Path $workspaceRoot '依赖区\redist' }
if (-not $OutputDir)  { $OutputDir  = Join-Path $workspaceRoot '发包区' }

$ReleaseDir = (Resolve-Path -LiteralPath $ReleaseDir).Path
$RedistDir  = (Resolve-Path -LiteralPath $RedistDir).Path
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
$OutputDir  = (Resolve-Path -LiteralPath $OutputDir).Path
$manifestDir = Join-Path $OutputDir 'manifests'
New-Item -ItemType Directory -Path $manifestDir -Force | Out-Null

$id = [guid]::NewGuid().ToString('N').Substring(0, 8)
$work = Join-Path $WorkRoot "zerogis-installer-$id"
$stubOut = Join-Path $work 'stub'
$packerOut = Join-Path $work 'packer'
New-Item -ItemType Directory -Path $stubOut,$packerOut -Force | Out-Null

Write-Output "[1/3] Publishing WPF Installer Stub (SingleFile Self-Contained)..."
& dotnet publish (Join-Path $source 'installer\ZeroGisInstaller.csproj') `
    -c Release -r win-x64 --self-contained true `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:RuntimeFrameworkVersion=9.0.8 `
    -p:DebugType=None -p:DebugSymbols=false `
    --artifacts-path (Join-Path $work 'dotnet-stub') `
    -o $stubOut --nologo
if ($LASTEXITCODE -ne 0) { throw "安装程序外壳编译失败" }

Write-Output "[2/3] Building ZeroPacker..."
& dotnet publish (Join-Path $source 'installer\ZeroPacker\ZeroPacker.csproj') `
    -c Release --artifacts-path (Join-Path $work 'dotnet-packer') `
    -o $packerOut --nologo
if ($LASTEXITCODE -ne 0) { throw "ZeroPacker 编译失败" }

$stubExe = Join-Path $stubOut 'ZEROGIS-Setup.exe'
$packerExe = Join-Path $packerOut 'ZeroPacker.exe'
$finalExe = Join-Path $OutputDir "ZEROGIS-Setup-$Version-x64.exe"
$baselineManifest = Join-Path $manifestDir "manifest-$Version.json"

Write-Output "[3/3] Packing Full Offline Setup + Baseline Manifest ($Version)..."
& $packerExe full $stubExe $ReleaseDir $RedistDir $finalExe $Version $baselineManifest
if ($LASTEXITCODE -ne 0) { throw "封装离线安装包失败" }

Write-Output "INSTALLER_READY: $finalExe"
Write-Output "MANIFEST_READY: $baselineManifest"