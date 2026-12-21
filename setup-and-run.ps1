[CmdletBinding()]
param(
    [string]$ReleaseTag = 'v3.8.0',
    [string]$RuntimeZipUrl = '',
    [string]$LocalZip = '',
    [string]$Proxy = '',
    [switch]$SetupOnly,
    [switch]$ForceDownload,
    [switch]$RebuildShell
)

$ErrorActionPreference = 'Stop'
$repoRoot = $PSScriptRoot
$ver = $ReleaseTag.TrimStart('v')
if (-not $RuntimeZipUrl) {
    $RuntimeZipUrl = "https://github.com/gmc990406/ZEROGIS/releases/download/$ReleaseTag/ZEROGIS-Dev-Runtime-$ver-x64.zip"
}

$releaseDir = Join-Path $repoRoot 'release'
$markers = @(
    (Join-Path $repoRoot 'runtime\python\python.exe'),
    (Join-Path $repoRoot 'third_party\gdal\bin\proj9\share\proj.db'),
    (Join-Path $repoRoot 'native\bin\FileGdbLayerDelta\geoworkspace_gis_core.exe'),
    (Join-Path $releaseDir 'GeoWorkspaceStudio.exe')
)

$missing = @($markers | Where-Object { -not (Test-Path -LiteralPath $_) })

if ($ForceDownload -or $missing.Count -gt 0) {
    Write-Host "[ZEROGIS] 检测到缺少本地运行时依赖，准备自动初始化..." -ForegroundColor Cyan
    $zipPath = $LocalZip
    $tempZip = ''

    if (-not $zipPath) {
        $cacheDir = Join-Path $repoRoot 'cache'
        New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
        $zipPath = Join-Path $cacheDir "ZEROGIS-Dev-Runtime-$ver-x64.zip"
        $tempZip = "$zipPath.downloading"

        if ($ForceDownload -or (-not (Test-Path -LiteralPath $zipPath))) {
            Write-Host "[ZEROGIS] 正在下载开发者运行时包: $RuntimeZipUrl" -ForegroundColor Yellow
            $curlArgs = @('-fSL', '--retry', '3', '--retry-delay', '5', '-o', $tempZip, $RuntimeZipUrl)
            if ($Proxy) {
                $curlArgs = @('--proxy', $Proxy) + $curlArgs
            } elseif ($env:HTTPS_PROXY) {
                $curlArgs = @('--proxy', $env:HTTPS_PROXY) + $curlArgs
            }
            & curl.exe @curlArgs
            if ($LASTEXITCODE -ne 0) {
                throw "下载运行时包失败。如网络受限，可手工从 GitHub Release 下载 $RuntimeZipUrl 后使用 -LocalZip 指定本地压缩包路径。"
            }
            Move-Item -LiteralPath $tempZip -Destination $zipPath -Force
        } else {
            Write-Host "[ZEROGIS] 复用本地缓存运行时包: $zipPath" -ForegroundColor Green
        }
    }

    if (-not (Test-Path -LiteralPath $zipPath)) {
        throw "未找到指定的运行时压缩包: $zipPath"
    }

    Write-Host "[ZEROGIS] 正在解压运行时依赖到仓库目录（已纳入 .gitignore，不污染 Git 状态）..." -ForegroundColor Cyan
    $stageDir = Join-Path $repoRoot 'cache\_runtime_extract'
    if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
    New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $stageDir)

    foreach ($sub in @('runtime', 'third_party', 'native')) {
        $srcSub = Join-Path $stageDir $sub
        if (Test-Path -LiteralPath $srcSub) {
            $dstSub = Join-Path $repoRoot $sub
            & robocopy $srcSub $dstSub /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NC /NS | Out-Null
            if ($LASTEXITCODE -gt 7) { throw "复制 $sub 失败 (robocopy=$LASTEXITCODE)" }
        }
    }

    $shellStage = Join-Path $stageDir 'release-shell'
    if (Test-Path -LiteralPath $shellStage) {
        New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
        & robocopy $shellStage $releaseDir /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NC /NS | Out-Null
        if ($LASTEXITCODE -gt 7) { throw "复制桌面外壳失败 (robocopy=$LASTEXITCODE)" }
    }

    Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "[ZEROGIS] 运行时初始化完成！" -ForegroundColor Green
}

if ($RebuildShell) {
    Write-Host "[ZEROGIS] 重新编译 .NET 9 WPF 桌面壳..." -ForegroundColor Cyan
    & (Join-Path $repoRoot 'tools\build-release.ps1') -DependenciesRoot $repoRoot -PackageRoot $repoRoot -OutputName release -Force
} else {
    Write-Host "[ZEROGIS] 同步最新源码与运行时至 release/..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
    $syncPairs = [ordered]@{
        'web' = 'web'
        'server' = 'server'
        'knowledge' = 'knowledge'
        'skills' = 'skills'
        'native\bin' = 'native\bin'
        'runtime' = 'runtime'
        'third_party\gdal' = 'third_party\gdal'
    }
    foreach ($k in $syncPairs.Keys) {
        $src = Join-Path $repoRoot $k
        $dst = Join-Path $releaseDir $syncPairs[$k]
        if (Test-Path -LiteralPath $src) {
            & robocopy $src $dst /MIR /R:2 /W:1 /NFL /NDL /NJH /NJS /NC /NS /XD __pycache__ .pytest_cache | Out-Null
            if ($LASTEXITCODE -gt 7) { throw "同步 $k 到 release 失败 (robocopy=$LASTEXITCODE)" }
        }
    }
}

$exePath = Join-Path $releaseDir 'GeoWorkspaceStudio.exe'
if (-not (Test-Path -LiteralPath $exePath)) {
    throw "未找到可执行文件: $exePath"
}

if ($SetupOnly) {
    Write-Host "[ZEROGIS] 初始化完成（-SetupOnly 模式未启动窗口）。可执行文件: $exePath" -ForegroundColor Green
    exit 0
}

Write-Host "[ZEROGIS] 正在启动 GeoWorkspaceStudio.exe ..." -ForegroundColor Green
Start-Process -FilePath $exePath -WorkingDirectory $releaseDir
