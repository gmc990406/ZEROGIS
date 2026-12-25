[CmdletBinding()]
param(
    [ValidatePattern('^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$')]
    [string]$OutputName = 'release',
    [string]$PackageRoot = (Join-Path (Split-Path $PSScriptRoot -Parent | Split-Path -Parent) '发包区'),
    [string]$DependenciesRoot = '',
    [string]$WorkRoot = $(if ($env:ZERO_DATA_ROOT) { Join-Path $env:ZERO_DATA_ROOT 'work' } else { [IO.Path]::GetTempPath() }),
    [string]$ZeroDataRoot = '',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$source = Split-Path $PSScriptRoot -Parent
$workspaceRoot = Split-Path $source -Parent
New-Item -ItemType Directory -Path $PackageRoot -Force | Out-Null
$package = (Resolve-Path -LiteralPath $PackageRoot).Path

if (-not $DependenciesRoot) {
    $preferredDep = Join-Path $workspaceRoot '依赖区'
    $legacyDep = Join-Path $package '依赖'
    if (Test-Path -LiteralPath $preferredDep -PathType Container) {
        $DependenciesRoot = $preferredDep
    } elseif (Test-Path -LiteralPath $legacyDep -PathType Container) {
        $DependenciesRoot = $legacyDep
    } else {
        throw "未找到依赖目录：$preferredDep 或 $legacyDep"
    }
}
$dependencies = (Resolve-Path -LiteralPath $DependenciesRoot).Path
$destination = Join-Path $package $OutputName
if ((Test-Path -LiteralPath $destination) -and (-not $Force)) {
    throw "目标已存在：$destination。请用 -OutputName 指定新的候选版本目录，或添加 -Force 覆盖更新。"
}
if ($ZeroDataRoot) {
    $WorkRoot = Join-Path $ZeroDataRoot 'work'
}
New-Item -ItemType Directory -Path $WorkRoot -Force | Out-Null
$workBase = (Resolve-Path -LiteralPath $WorkRoot).Path

$bundles = [ordered]@{
    'web' = Join-Path $source 'web'
    'server' = Join-Path $source 'server'
    'knowledge' = Join-Path $source 'knowledge'
    'skills' = Join-Path $source 'skills'
    'plugins' = Join-Path $source 'plugins'
    'native/bin' = Join-Path $dependencies 'native/bin'
    'runtime' = Join-Path $dependencies 'runtime'
    'third_party/gdal' = Join-Path $dependencies 'third_party/gdal'
    'third_party/licenses' = Join-Path $source 'dependencies/licenses'
}
$required = @(
    'web/index.html',
    'web/extensions/registry.json',
    'server/main.py',
    'native/bin/AttributeFids/gw_attribute_fids.exe',
    'native/bin/FileGdbLayerDelta/geoworkspace_gis_core.exe',
    'native/bin/FieldWorkbenchV1/geoworkspace_gis_core.exe',
    'runtime/python/python.exe',
    'runtime/qgis-edit-index-scan/zerogis_qgis_field_workbench.exe',
    'runtime/qgis-edit-index-scan/ogr-plugins/ogr_zerogis_openfilegdb.dll',
    'runtime/oracle/instantclient_19_19/oci.dll',
    'third_party/gdal/bin/gdal/apps/ogrinfo.exe',
    'third_party/gdal/bin/proj9/share/proj.db',
    'docs/编辑模块/数据格式与写回基准.md'
)
foreach ($folder in $bundles.Values) {
    if (-not (Test-Path -LiteralPath $folder -PathType Container)) {
        throw "缺少构建输入：$folder"
    }
}

$id = [guid]::NewGuid().ToString('N')
$work = Join-Path $workBase "zerogis-release-$id"
$publish = Join-Path $work 'publish'
$log = Join-Path $work 'robocopy.log'
$temp = Join-Path $work 'temp'
New-Item -ItemType Directory -Path $temp -Force | Out-Null

$publishArgs = @(
    'publish', 'desktop/WebGisShell.csproj', '-c', 'Release', '-r', 'win-x64',
    '--self-contained', 'true', '--artifacts-path', (Join-Path $work 'dotnet'),
    '-p:RuntimeFrameworkVersion=9.0.8', '-p:DebugType=None', '-p:DebugSymbols=false',
    '-o', $publish, '--nologo'
)
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
Push-Location -LiteralPath $source
try {
    $env:TEMP = $temp
    $env:TMP = $temp
    & dotnet @publishArgs
    if ($LASTEXITCODE -ne 0) { throw "WPF 发布失败。构建目录：$work" }
}
finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    Pop-Location
}

function Copy-Bundle([string]$From, [string]$To) {
    $copyArgs = @(
        $From, $To, '/E', '/XJ', '/MT:8', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS',
        '/NP', '/XD', '__pycache__', '.pytest_cache', '/XF', '*.pyc', "/LOG+:$log"
    )
    & robocopy.exe @copyArgs | Out-Null
    if ($LASTEXITCODE -ge 8) {
        throw "复制构建输入失败：$From。日志：$log"
    }
}

$staging = Join-Path $package ".build-$id"
Copy-Bundle $publish $staging
foreach ($entry in $bundles.GetEnumerator()) {
    Copy-Bundle $entry.Value (Join-Path $staging $entry.Key)
}
$formatGuide = 'docs/编辑模块/数据格式与写回基准.md'
New-Item -ItemType Directory -Path (Join-Path $staging (Split-Path $formatGuide)) -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $source $formatGuide) -Destination (Join-Path $staging $formatGuide) -Force

foreach ($file in @('GeoWorkspaceStudio.exe', 'WebView2Loader.dll') + $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $staging $file) -PathType Leaf)) {
        throw "发布包缺少 $file。暂存目录：$staging"
    }
}

$stagedDirectory = Get-Item -LiteralPath $staging -Force
if ($stagedDirectory.Parent.FullName -ne $package -or
    ($stagedDirectory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "暂存目录不在发包区内：$staging"
}

if ($Force -and (Test-Path -LiteralPath $destination)) {
    $backup = Join-Path $package ".old-$OutputName-$id"
    [IO.Directory]::Move($destination, $backup)
    try {
        [IO.Directory]::Move($stagedDirectory.FullName, $destination)
    } catch {
        [IO.Directory]::Move($backup, $destination)
        throw
    }
    Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
} else {
    [IO.Directory]::Move($stagedDirectory.FullName, $destination)
}

Write-Output (Join-Path $destination 'GeoWorkspaceStudio.exe')
$global:LASTEXITCODE = 0
