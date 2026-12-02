param(
    [Parameter(Mandatory)][string]$UpstreamArchive,
    [Parameter(Mandatory)][string]$GdalSdk,
    [Parameter(Mandatory)][string]$BuildRoot
)

$ErrorActionPreference = 'Stop'
$expected = '5E0C388D83DA2D686CC00A40272882432CDB54EDFF43D4AF173E532844A0A0EA'
if ((Get-FileHash -LiteralPath $UpstreamArchive).Hash -ne $expected) {
    throw 'Expected the OSGeo GDAL 3.13.3 release archive'
}
$sdk = (Resolve-Path -LiteralPath $GdalSdk).Path
if (!(Test-Path -LiteralPath "$sdk/lib/gdal313.lib")) {
    throw 'The pinned OSGeo4W GDAL 3.13.3 SDK is required'
}

$work = [IO.Path]::GetFullPath($BuildRoot)
if ($env:ZERO_DATA_ROOT -and !$work.StartsWith(
        [IO.Path]::GetFullPath($env:ZERO_DATA_ROOT).TrimEnd('\') + '\',
        [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Use an isolated build directory inside ZERO-Data'
}
$work = (New-Item -ItemType Directory -Path (Join-Path $work ("ofgdb-" + [guid]::NewGuid().ToString('N')))).FullName
& tar.exe -xzf $UpstreamArchive -C $work
if ($LASTEXITCODE) { throw 'GDAL source extraction failed' }

Push-Location "$work/gdal-3.13.3"
try {
    # ZERO-Data can itself be inside another Git checkout. Anchor apply to the extracted archive.
    & git.exe init --quiet
    if ($LASTEXITCODE) { throw 'Could not isolate the GDAL source patch workspace' }
    & git.exe apply (Join-Path $PSScriptRoot 'openfilegdb.patch')
    if ($LASTEXITCODE) { throw 'OpenFileGDB source patch did not apply' }
} finally {
    Pop-Location
}

$cmake = (Get-Command cmake.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (!$cmake) {
    $cmake = 'C:/Program Files/Microsoft Visual Studio/2022/Community/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe'
}
$drive = 'Y:', 'X:', 'Z:' | Where-Object { !(Test-Path -LiteralPath "$_\") } | Select-Object -First 1
if (!$drive) { throw 'A free short build drive is required' }
& subst.exe $drive $work
if ($LASTEXITCODE) { throw 'Could not map a short build drive' }
try {
    & $cmake -S $PSScriptRoot -B "$drive\build" -G 'Visual Studio 17 2022' -A x64 `
        "-DGDAL_SOURCE=$drive/gdal-3.13.3" "-DGDAL_SDK=$sdk"
    if ($LASTEXITCODE) { throw 'OpenFileGDB configuration failed' }
    & $cmake --build "$drive\build" --config Release --parallel 4
    if ($LASTEXITCODE) { throw 'OpenFileGDB build failed' }
} finally {
    & subst.exe $drive /D
}
Get-Item -LiteralPath "$work/build/Release/ogr_zerogis_openfilegdb.dll"

