"""Merge community-contributed sanitized micro-model datasets with conflict resolution.

Usage:
    python scripts/merge_community_datasets.py <input1.jsonl> [input2.jsonl ...] \
        --out merged.jsonl [--conflicts conflicts.json] [--strategy majority|strict]

Guarantees:
1. Re-sanitizes every row and blocks any privacy leaks via micro_models.check_dataset_hygiene().
2. Deduplicates identical (text, label) rows across contributors.
3. Detects same-text different-label conflicts:
   - strict (default): writes conflicting samples to --conflicts and excludes them from merged output.
   - majority: picks strict majority (>50%) label, and writes ties to --conflicts.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER_DIR = ROOT / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import micro_models


def merge_datasets(
    inputs: list[Path],
    out_path: Path,
    *,
    conflicts_path: Path | None = None,
    strategy: str = "strict",
) -> dict:
    by_text: dict[str, Counter[str]] = defaultdict(Counter)
    raw_rows = 0
    leaks_blocked = 0

    for fp in inputs:
        if not fp.is_file():
            continue
        for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
            ln = ln.strip()
            if not ln:
                continue
            try:
                obj = json.loads(ln)
            except Exception:
                continue
            if not isinstance(obj, dict):
                continue
            raw_text = str(obj.get("text") or "").strip()
            label = str(obj.get("label") or "").strip()
            if not raw_text or label not in micro_models.CLASS_DESC_ZH:
                continue
            san = micro_models.sanitize_log_text(raw_text, limit=300)
            if micro_models.has_privacy_leak(san):
                leaks_blocked += 1
                continue
            by_text[san][label] += 1
            raw_rows += 1

    merged: list[dict] = []
    conflicts: list[dict] = []
    for text, counts in sorted(by_text.items()):
        if len(counts) == 1:
            lbl, votes = next(iter(counts.items()))
            merged.append({"text": text, "label": lbl, "votes": votes})
            continue
        total = sum(counts.values())
        top_lbl, top_cnt = counts.most_common(1)[0]
        if strategy == "majority" and top_cnt * 2 > total:
            merged.append({"text": text, "label": top_lbl, "votes": top_cnt, "resolvedFromConflict": True})
        else:
            conflicts.append({
                "text": text,
                "votes": dict(counts),
                "recommended": top_lbl,
            })

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in merged) + ("\n" if merged else ""),
        encoding="utf-8",
    )
    if conflicts_path is not None:
        conflicts_path.parent.mkdir(parents=True, exist_ok=True)
        conflicts_path.write_text(json.dumps(conflicts, ensure_ascii=False, indent=2), encoding="utf-8")

    hyg = micro_models.check_dataset_hygiene([out_path]) if merged else {"ok": True, "privacyLeaks": 0, "labelConflicts": 0}
    return {
        "ok": bool(hyg.get("ok")),
        "rawRows": raw_rows,
        "mergedRows": len(merged),
        "conflictCount": len(conflicts),
        "leaksBlocked": leaks_blocked,
        "hygiene": hyg,
        "outPath": str(out_path),
        "conflictsPath": str(conflicts_path) if conflicts_path else "",
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Merge community micro-model datasets safely")
    ap.add_argument("inputs", nargs="+", help="Input JSONL dataset files")
    ap.add_argument("--out", required=True, help="Output merged JSONL file path")
    ap.add_argument("--conflicts", default="", help="Optional JSON file path to dump unresolved conflicts")
    ap.add_argument("--strategy", choices=("strict", "majority"), default="strict", help="Conflict resolution strategy")
    args = ap.parse_args()

    res = merge_datasets(
        [Path(p) for p in args.inputs],
        Path(args.out),
        conflicts_path=Path(args.conflicts) if args.conflicts else None,
        strategy=args.strategy,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
