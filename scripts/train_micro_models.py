"""CLI tool to train & install GeoWorkspaceStudio pure-CPU micro-models into GW-Data/models/.

Usage (works out-of-the-box with release/runtime/python/python.exe, zero extra pip deps):
    python scripts/train_micro_models.py
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER_DIR = ROOT / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import knowledge_base
import micro_models


def main() -> int:
    parser = argparse.ArgumentParser(description="Train GeoWorkspaceStudio pure-CPU micro-models")
    parser.add_argument("--log-dir", default=str(ROOT / "release" / "logs"))
    parser.add_argument("--model-dir", default=str(ROOT / "release" / "workspace" / ".gw-data" / "models"))
    parser.add_argument("--dataset-dir", default=str(ROOT / "release" / "workspace" / ".gw-data" / "dev_agent" / "datasets"))
    parser.add_argument(
        "--hints-path",
        default=os.path.join(os.environ.get("LOCALAPPDATA", ""), "GeoWorkspaceStudio", "mcp_accel", "selector_hints.json"),
    )
    parser.add_argument("--min-acc", type=float, default=0.80)
    args = parser.parse_args()

    hw = micro_models.probe_hardware()
    print("=== Hardware Capability Probe ===")
    print(json.dumps(hw, ensure_ascii=False, indent=2))
    if not hw.get("canTrainCpuLight"):
        print("[ABORT] Hardware below minimum RAM threshold for local CPU training.")
        return 2

    kb_entries = (knowledge_base.query_kb(limit=200) or {}).get("entries") or []
    r1 = micro_models.train_log_triage_from_logs(
        log_dir=Path(args.log_dir),
        model_dir=Path(args.model_dir),
        dataset_dir=Path(args.dataset_dir),
        kb_entries=kb_entries,
        min_eval_acc=args.min_acc,
    )
    print("\n=== Model 1: LogTriageMicroModel ===")
    print(json.dumps(r1, ensure_ascii=False, indent=2))

    r2 = micro_models.train_kb_ranker_from_entries(
        entries=kb_entries,
        model_dir=Path(args.model_dir),
    )
    print("\n=== Model 2: KbRankerMicroModel ===")
    print(json.dumps(r2, ensure_ascii=False, indent=2))

    r3 = micro_models.train_mcp_selector_from_hints(
        hints_path=Path(args.hints_path),
        model_dir=Path(args.model_dir),
    )
    print("\n=== Model 3: McpSelectorRanker ===")
    print(json.dumps(r3, ensure_ascii=False, indent=2))

    slots_meta = {}
    if r1.get("ok"):
        slots_meta["log_triage"] = {
            "file": "log_triage_base.npz",
            "meta": "log_triage_meta.json",
            "version": "1.0.0",
            "evalAccuracy": r1.get("evalAccuracy"),
            "sizeKb": r1.get("saved", {}).get("sizeKb"),
        }
    if r2.get("ok"):
        slots_meta["kb_ranker"] = {
            "file": "kb_ranker_base.npz",
            "meta": "kb_ranker_meta.json",
            "version": "1.0.0",
            "docCount": r2.get("fit", {}).get("docCount"),
            "sizeKb": r2.get("saved", {}).get("sizeKb"),
        }
    if r3.get("ok"):
        slots_meta["mcp_selector"] = {
            "file": "mcp_selector_base.npz",
            "meta": "mcp_selector_meta.json",
            "version": "1.0.0",
            "hintCount": r3.get("fit", {}).get("hintCount"),
            "sizeKb": r3.get("saved", {}).get("sizeKb"),
        }
    mf_res = micro_models.write_models_manifest(Path(args.model_dir), slots_meta)
    print("\n=== Manifest ===")
    print(json.dumps(mf_res, ensure_ascii=False, indent=2))

    ok = bool(r1.get("ok")) and bool(r2.get("ok")) and (bool(r3.get("ok")) or not Path(args.hints_path).exists())
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
