[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BaseVersion,
    [Parameter(Mandatory = $true)]
    [string]$NewVersion,
    [string]$ReleaseDir = '',
    [string]$OutputDir = '',
    [string]$BaseManifest = '',
    [string]$WorkRoot = $(if ($env:ZERO_DATA_ROOT) { Join-Path $env:ZERO_DATA_ROOT 'work' } else { [IO.Path]::GetTempPath() })
)

$ErrorActionPreference = 'Stop'
$source = Split-Path $PSScriptRoot -Parent
$workspaceRoot = Split-Path $source -Parent

if (-not $ReleaseDir)   { $ReleaseDir   = Join-Path $workspaceRoot '发包区\release' }
if (-not $OutputDir)    { $OutputDir    = Join-Path $workspaceRoot '发包区' }
if (-not $BaseManifest) { $BaseManifest = Join-Path $OutputDir "manifests\manifest-$BaseVersion.json" }

$ReleaseDir   = (Resolve-Path -LiteralPath $ReleaseDir).Path
$BaseManifest = (Resolve-Path -LiteralPath $BaseManifest).Path
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
$OutputDir    = (Resolve-Path -LiteralPath $OutputDir).Path
$manifestDir  = Join-Path $OutputDir 'manifests'
New-Item -ItemType Directory -Path $manifestDir -Force | Out-Null

$id = [guid]::NewGuid().ToString('N').Substring(0, 8)
$work = Join-Path $WorkRoot "zerogis-patch-$id"
$stubOut = Join-Path $work 'stub'
$packerOut = Join-Path $work 'packer'
New-Item -ItemType Directory -Path $stubOut,$packerOut -Force | Out-Null

Write-Output "[1/3] Publishing WPF Patch Stub..."
& dotnet publish (Join-Path $source 'installer\ZeroGisInstaller.csproj') `
    -c Release -r win-x64 --self-contained true `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:RuntimeFrameworkVersion=9.0.8 `
    -p:DebugType=None -p:DebugSymbols=false `
    --artifacts-path (Join-Path $work 'dotnet-stub') `
    -o $stubOut --nologo
if ($LASTEXITCODE -ne 0) { throw "增量更新外壳编译失败" }

Write-Output "[2/3] Building ZeroPacker..."
& dotnet publish (Join-Path $source 'installer\ZeroPacker\ZeroPacker.csproj') `
    -c Release --artifacts-path (Join-Path $work 'dotnet-packer') `
    -o $packerOut --nologo
if ($LASTEXITCODE -ne 0) { throw "ZeroPacker 编译失败" }

$stubExe = Join-Path $stubOut 'ZEROGIS-Setup.exe'
$packerExe = Join-Path $packerOut 'ZeroPacker.exe'
$patchExe = Join-Path $OutputDir "ZEROGIS-Patch-$BaseVersion-to-$NewVersion-x64.exe"
$newManifest = Join-Path $manifestDir "manifest-$NewVersion.json"

Write-Output "[3/3] Packing Incremental Patch ($BaseVersion -> $NewVersion)..."
& $packerExe patch $stubExe $BaseManifest $ReleaseDir $patchExe $NewVersion $newManifest
if ($LASTEXITCODE -ne 0) { throw "封装增量更新包失败" }

Write-Output "PATCH_READY: $patchExe"
Write-Output "MANIFEST_READY: $newManifest"