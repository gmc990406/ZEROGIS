"""Stage the release worker and its pinned OSGeo4W DLL closure in a new directory."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess


DEPENDENCY = re.compile(r"(?im)^\s+([a-z0-9_.+-]+\.dll)\s*$")
REPOSITORY = "https://download.osgeo.org/osgeo4w/v2/"


def stage(args):
    args.output.mkdir(parents=True)
    sdk = args.sdk
    modules = [
        sdk / "apps/qgis-ltr/bin",
        sdk / "apps/Qt5/bin",
        sdk / "bin",
    ]
    windows = Path(os.environ["SystemRoot"]) / "System32"
    pending = {args.worker: Path("zerogis_qgis_gpkg_edit.exe")}
    if args.index_worker:
        pending[args.index_worker] = Path("zerogis_qgis_index_edit.exe")
        pending[args.index_driver] = Path("ogr-plugins/ogr_zerogis_openfilegdb.dll")
        pending[args.index_license] = Path("ogr-plugins/LICENSE-GDAL.txt")
    for relative in (
        "apps/Qt5/plugins/platforms/qoffscreen.dll",
        "apps/qgis-ltr/resources/srs.db",
        "apps/qgis-ltr/resources/qgis.db",
        "apps/qgis-ltr/doc/LICENSE",
        "share/proj/proj.db",
        "share/proj/proj.ini",
    ):
        pending[sdk / relative] = Path(relative)
    copied = {}
    while pending:
        source, target = pending.popitem()
        if target in copied:
            continue
        destination = args.output / target
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        with destination.open("rb") as stream:
            copied[target] = hashlib.file_digest(stream, "sha256").hexdigest()
        if source.suffix.lower() not in {".exe", ".dll"}:
            continue
        checked = subprocess.run([str(args.dumpbin), "/dependents", str(source)],
                                 check=True, capture_output=True, errors="replace")
        for name in DEPENDENCY.findall(checked.stdout):
            library = next((folder / name for folder in modules if (folder / name).is_file()), None)
            if library:
                pending[library] = library.relative_to(sdk)
            elif not name.lower().startswith(("api-ms-win-", "ext-ms-win-")) and not (windows / name).is_file():
                raise RuntimeError(f"{source.name} requires missing {name}")
    shutil.copyfile(args.lock, args.output / "osgeo4w-sdk-lock.json")
    manifest = {"qgis": "3.44.15", "qt": "5.15.13", "upstream": REPOSITORY,
                "files": {target.as_posix(): value for target, value in sorted(copied.items())}}
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Staged {len(copied)} files in {args.output}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for argument in ("sdk", "worker", "dumpbin", "lock", "output"):
        parser.add_argument("--" + argument, type=Path, required=True)
    for argument in ("index-worker", "index-driver", "index-license"):
        parser.add_argument("--" + argument, type=Path)
    args = parser.parse_args()
    index_files = (args.index_worker, args.index_driver, args.index_license)
    if any(index_files) and not all(index_files):
        parser.error("the index worker, driver, and license must be staged together")
    stage(args)


if __name__ == "__main__":
    main()
