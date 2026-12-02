$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$exe = Join-Path $root 'GeoWorkspaceStudio.exe'
if (-not (Test-Path $exe)) {
    Write-Host '[ZEROGIS] 首次启动，正在使用本地 .NET 9 SDK 编译桌面壳（约需 5-15 秒）...' -ForegroundColor Cyan
    & dotnet publish (Join-Path $root 'desktop\WebGisShell.csproj') -c Release -r win-x64 --self-contained false -o $root --nologo
    if ($LASTEXITCODE -ne 0) {
        Write-Host '[ZEROGIS] 编译失败，请确认本机已安装 .NET 9 SDK，或直接从 Releases 下载免配置离线安装版。' -ForegroundColor Red
        exit 1
    }
}
Write-Host '[ZEROGIS] 正在启动桌面工作站...' -ForegroundColor Green
Start-Process -FilePath $exe -WorkingDirectory $root