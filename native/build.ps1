# GeoWorkspace GIS Core: reproducible local Windows build.
# Reads ONLY GeoWorkspace/third_party/gdal. All CMake intermediate data goes to
# ZERO-Data. Never references or borrows files from C:\python_code.
param(
    [string]$BuildRoot = "",
    [string]$ShortDrive = "",
    [string]$ReleaseDestination = "",
    [ValidateSet("geoworkspace_gis_core", "gw_attribute_fids")]
    [string]$Target = "geoworkspace_gis_core"
)
$ErrorActionPreference = "Stop"
$project = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$gdal = Join-Path $project "third_party\gdal"
if (-not (Test-Path (Join-Path $gdal "include\gdal.h")) -or
    -not (Test-Path (Join-Path $gdal "lib\gdal_i.lib"))) {
    throw "GeoWorkspace-owned GDAL development SDK missing: $gdal"
}
if (-not $BuildRoot) {
    if (-not $env:ZERO_DATA_ROOT) {
        throw "Set ZERO_DATA_ROOT or specify -BuildRoot inside ZERO-Data. No project-local intermediate build files."
    }
    $BuildRoot = Join-Path $env:ZERO_DATA_ROOT "work\geoworkspace-native-build"
}
$BuildRoot = [IO.Path]::GetFullPath($BuildRoot)
if ($env:ZERO_DATA_ROOT -and -not $BuildRoot.StartsWith(
       [IO.Path]::GetFullPath($env:ZERO_DATA_ROOT),[StringComparison]::OrdinalIgnoreCase)) {
    throw "The temporary build root must be inside ZERO-Data"
}
New-Item -ItemType Directory -Force -Path $BuildRoot | Out-Null
$artifactRoot = Join-Path $BuildRoot "artifacts"
New-Item -ItemType Directory -Force -Path $artifactRoot | Out-Null
if (-not $ReleaseDestination) {
    $relativeBinary = if ($Target -eq "gw_attribute_fids") {
        "bin\AttributeFids\gw_attribute_fids.exe"
    } else {
        "bin\geoworkspace_gis_core.exe"
    }
    $ReleaseDestination = Join-Path $PSScriptRoot $relativeBinary
}
$ReleaseDestination = [IO.Path]::GetFullPath($ReleaseDestination)
$cmake = (Get-Command cmake.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $cmake) {
    $cmake = "C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
}
if (-not (Test-Path $cmake)) { throw "CMake not installed (Visual Studio 2022 C++ workload required)" }
if (-not $ShortDrive) {
    $ShortDrive = @("Y:", "X:", "Z:") |
        Where-Object { -not (Test-Path -LiteralPath ($_ + "\")) } |
        Select-Object -First 1
    if (-not $ShortDrive) { throw "No free short build drive among Y:, X:, and Z:" }
}
if ($ShortDrive -notmatch "^[A-Z]:$") { throw "ShortDrive should be e.g. Y:" }
if (Test-Path -LiteralPath ($ShortDrive + "\")) {
    throw "ShortDrive $ShortDrive is already mapped; never remap an existing drive."
}
$mapped = $false
try {
    & subst.exe $ShortDrive $BuildRoot
    if ($LASTEXITCODE -ne 0) { throw "Unable to map short build drive" }
    $mapped = $true
    & $cmake -S $PSScriptRoot -B "$ShortDrive\cpp" -G "Visual Studio 17 2022" -A x64 "-DGDAL_ROOT=$gdal" "-DGIS_CORE_OUTPUT_DIR=$artifactRoot" -DCMAKE_CONFIGURATION_TYPES=Release
    if ($LASTEXITCODE -ne 0) { throw "CMake configuration failed" }
    & $cmake --build "$ShortDrive\cpp" --config Release --target $Target --parallel 4
    if ($LASTEXITCODE -ne 0) { throw "C++ GIS Core compilation failed" }
    $built = Join-Path $artifactRoot "Release\$Target.exe"
    if (-not (Test-Path $built)) { $built = Join-Path $artifactRoot "$Target.exe" }
    if (-not (Test-Path $built)) { throw "Compiled EXE not found: $built" }
    $destinationDirectory = Split-Path -Parent $ReleaseDestination
    New-Item -ItemType Directory -Force -Path $destinationDirectory | Out-Null
    Copy-Item -LiteralPath $built -Destination $ReleaseDestination -Force
    $hash = (Get-FileHash $ReleaseDestination -Algorithm SHA256).Hash
    Write-Output "GIS Core built: $hash"
}
finally {
    if ($mapped) { & subst.exe $ShortDrive /D | Out-Null }
}

