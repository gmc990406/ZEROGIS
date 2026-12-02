#!/usr/bin/env python3
# ZEROGIS project-local command inventory. Source manifests are read-only.
from __future__ import annotations
import argparse, csv, json
from pathlib import Path

HEADERS = [
    "插件ID","是否预装","命令ID","名称","页签","分组","manifest状态",
    "原参考文件","referenceKey","已有target","独立移植验收状态",
    "优先批次建议","业务契约路径","测试证据","备注",
]
ORDERS = {
 "gis.ref-map":"P1 地图与图层",
 "gis.ref-analysis":"P2 空间分析",
 "gis.ref-quality":"P3 质检",
 "gis.ref-editor":"P4 数据编辑",
 "gis.ref-cartography":"P5 制图",
 "gis.ref-view":"P6 视图",
 "gis.ref-administration":"P7 系统管理（目前未预装）",
 "gis.layer-overview":"现有插件（保持回归）",
}
def collect(project:Path):
    ext=project/"web"/"extensions"
    registry=json.loads((ext/"registry.json").read_text(encoding="utf-8-sig"))
    bundled=set(registry["bundled"])
    rows=[]
    for folder in sorted(p for p in ext.iterdir() if p.is_dir() and (p/"manifest.json").exists()):
        manifest=json.loads((folder/"manifest.json").read_text(encoding="utf-8-sig"))
        mid=manifest["id"]; installed=f"/extensions/{mid}/plugin.js" in bundled
        ribbon_by_id={r.get("command"):r for r in manifest.get("ribbon",[])}
        for c in manifest.get("commands",[]):
            cid=c["id"]; rib=ribbon_by_id.get(cid,{})
            status=c.get("status","未定义")
            initial=("仅菜单父项" if status=="menu" else "待独立验收（不代表尚未实现）")
            rows.append([
                mid,("是" if installed else "否"),cid,c.get("title",""),
                c.get("page") or rib.get("tab",""),c.get("category") or rib.get("group",""),
                status,c.get("source") or rib.get("source",""),
                c.get("referenceKey") or rib.get("referenceKey",""),
                c.get("target") or rib.get("target",""),
                initial,ORDERS.get(mid,"需评审"),"","","如现有业务已实现，仍需填写实机/算法证据",
            ])
    rows.sort(key=lambda row:(row[11],row[0],row[2]))
    return rows

def main():
    parser=argparse.ArgumentParser(description="Recreate migration command inventory from current GEP manifests")
    parser.add_argument("--project",type=Path,default=Path(__file__).resolve().parents[1])
    parser.add_argument("--output",type=Path,required=True,help="Explicit output path; best in ZERO-Data staging")
    args=parser.parse_args()
    rows=collect(args.project)
    # A refresh may update manifest fields, but NEVER erase human decisions.
    # Refuse destructive refresh when a command is no longer in the manifests.
    if args.output.is_file():
        with args.output.open("r",encoding="utf-8-sig",newline="") as existing:
            prev=list(csv.DictReader(existing))
        before={(x["插件ID"],x["命令ID"]):x for x in prev}
        after={(r[0],r[2]) for r in rows}
        removed=set(before)-after
        if removed:
            raise SystemExit("REFUSE_TO_DROP_REVIEW_HISTORY: "+", ".join(
                f"{plugin}/{command}" for plugin,command in sorted(removed)))
        for row in rows:
            prior=before.get((row[0],row[2]))
            if not prior:continue
            # User-owned verification columns must survive registry/manifest refresh.
            for idx in (10,12,13,14):
                value=prior.get(HEADERS[idx])
                # One-time normalization of the generator's first default:
                # it did not mean implementation was absent, only unverified.
                if idx==10 and value=="未移植验收" and not (
                    prior.get("业务契约路径") or prior.get("测试证据")):
                    continue
                if value:
                    row[idx]=value
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("w",encoding="utf-8-sig",newline="") as f:
        w=csv.writer(f);w.writerow(HEADERS);w.writerows(rows)
    print(json.dumps({"output":str(args.output),"commands":len(rows),
      "bundled":sum(r[1]=="是" for r in rows),"not_bundled":sum(r[1]=="否" for r in rows)},
      ensure_ascii=False))
if __name__=="__main__":main()
