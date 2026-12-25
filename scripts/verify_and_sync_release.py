"""Atomic verification & release sync gate for GeoWorkspaceStudio."""
from __future__ import annotations

import pathlib
import py_compile
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
RELEASE = ROOT / "release"

SYNC_DIRS = ("server", "web", "skills", "knowledge", "assets", "third_party/slyr_community")
SKIP_NAMES = {"__pycache__", ".pytest_cache"}
SKIP_SUFFIXES = {".pyc", ".pyo", ".tmp"}


def check_python() -> None:
    py_files = sorted((ROOT / "server").glob("*.py"))
    for f in py_files:
        compile(f.read_text(encoding="utf-8-sig"), str(f), "exec")
    print(f"[PASS] py_compile ({len(py_files)} server/*.py)")


def check_js() -> None:
    js_files = [
        ROOT / "web" / "gw-ai-console.js",
        ROOT / "web" / "ui-system.js",
        ROOT / "web" / "file-browser-v05.js",
        ROOT / "web" / "layer-tree-v10.js",
        ROOT / "web" / "gw-dev-studio.js",
        ROOT / "web" / "gw-symbol-workbench.js",
        ROOT / "web" / "gw-decor07.js",
    ]
    checked = 0
    for f in js_files:
        if not f.exists():
            continue
        r = subprocess.run(["node", "--check", str(f)], capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError(f"JS syntax error in {f.name}: {r.stderr.strip()}")
        checked += 1
    print(f"[PASS] node --check ({checked} core web/*.js)")


def run_regression_tests() -> None:
    sys.path.insert(0, str((ROOT / "server").resolve()))
    import dev_mode_auth
    import knowledge_base
    import local_files
    import mcp_gateway

    # 1. Office lock file filter
    class _FakeEntry:
        def __init__(self, name: str):
            self.name = name

    assert local_files._is_hidden_entry(_FakeEntry("~$test.xlsx")) is True
    assert local_files._is_hidden_entry(_FakeEntry(".hidden")) is True
    assert local_files._is_hidden_entry(_FakeEntry("normal.gdb")) is False

    # 2. Knowledge base golden + query
    summary = knowledge_base.list_kb_summary()
    assert summary["goldenCount"] >= 6, f"Expected >=6 golden KB entries, got {summary}"
    q = knowledge_base.query_kb(module="file_browser")
    assert q["count"] >= 1, "Expected file_browser KB hits"

    # 3. 3-tier auto-fix policy & 3-tier pacing
    orig_policy = mcp_gateway.get_dev_auto_fix_policy()
    try:
        for p in ("approved_only", "ai_verified", "full_auto"):
            res = mcp_gateway.set_dev_auto_fix_policy(p)
            assert res["devAutoFixPolicy"] == p
    finally:
        mcp_gateway.set_dev_auto_fix_policy(orig_policy)

    assert mcp_gateway.set_pacing("fast") == "fast"
    assert mcp_gateway.set_pacing("demo") == "demo"
    assert mcp_gateway.set_pacing("optimize", dev_active=True) == "optimize"
    try:
        mcp_gateway.set_pacing("optimize", dev_active=False)
        raise AssertionError("optimize should be rejected outside dev mode")
    except ValueError:
        pass
    mcp_gateway.set_pacing("fast")

    # 4. Controlled dev hot-restart token roundtrip
    tok_res = dev_mode_auth.create_restart_resume_token("__smoke_owner__", dev_user="smoke_dev", ttl_sec=30)
    assert tok_res["ok"] is True
    assert dev_mode_auth.try_consume_restart_resume_token("__smoke_owner__") is True
    assert dev_mode_auth.is_dev_mode("__smoke_owner__") is True
    assert dev_mode_auth.try_consume_restart_resume_token("__smoke_owner__") is False
    dev_mode_auth.lock("__smoke_owner__")

    print("[PASS] core regression tests (local_files, knowledge_base, mcp_gateway 3-tier, dev_mode_auth)")


def sync_to_release() -> int:
    copied = 0
    for rel_dir in SYNC_DIRS:
        src_root = ROOT / rel_dir
        if not src_root.exists():
            continue
        for src in src_root.rglob("*"):
            if src.is_dir():
                continue
            if any(part in SKIP_NAMES for part in src.parts):
                continue
            if src.suffix.lower() in SKIP_SUFFIXES:
                continue
            rel = src.relative_to(ROOT)
            dst = RELEASE / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            if not dst.exists() or src.read_bytes() != dst.read_bytes():
                shutil.copy2(src, dst)
                assert src.read_bytes() == dst.read_bytes(), f"Sync mismatch: {rel}"
                copied += 1
    print(f"[PASS] synced to release\\ ({copied} updated files, 0 mismatches)")
    return copied


def main() -> int:
    check_python()
    check_js()
    run_regression_tests()
    if "--no-sync" not in sys.argv:
        sync_to_release()
    print("ALL_GATES_PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())