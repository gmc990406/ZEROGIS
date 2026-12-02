#!/usr/bin/env python3
"""Read-only ZEROGIS migration/skills/command integrity check. No source/data mutation."""
from __future__ import annotations
import csv,json,re,sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SKILLS=(
 "zerogis-migration-lead","zerogis-reference-reader","zerogis-gep-plugin",
 "zerogis-native-gdal","zerogis-wpf-ui","zerogis-spatial-algorithms",
 "zerogis-performance-qa",
)
DOCS=(
 "docs/ZEROGIS_移植架构与强制约束_v1.md",
 "docs/ZEROGIS_单功能移植工单模板.md",
 "docs/ZEROGIS_移植命令台账.csv",
 ".agents/skills/README.md",
)
def verify():
 errors=[]
 for doc in DOCS:
  if not (ROOT/doc).is_file():errors.append("MISSING_DOC:"+doc)
 for name in SKILLS:
  p=ROOT/".agents"/"skills"/name/"SKILL.md"
  if not p.is_file():errors.append("MISSING_SKILL:"+name);continue
  txt=p.read_text(encoding="utf-8-sig")
  m=re.match(r"^---\s*\nname:\s*([^\n]+)\ndescription:\s*([^\n]+)\n---\s*\n",txt)
  if not m or m.group(1).strip()!=name or not m.group(2).strip():
   errors.append("INVALID_FRONTMATTER:"+name)
  if len(txt)<350:errors.append("EMPTY_SKILL:"+name)
 reg=json.loads((ROOT/"web/extensions/registry.json").read_text(encoding="utf-8-sig"))
 bundled=set(reg.get("bundled",[]))
 all_ids=set();count=0;current=set()
 for folder in sorted((ROOT/"web/extensions").iterdir()):
  path=folder/"manifest.json"
  if not path.is_file():continue
  obj=json.loads(path.read_text(encoding="utf-8-sig"))
  mid=obj.get("id")
  if mid!=folder.name:errors.append("PLUGIN_ID_MISMATCH:"+str(folder))
  if obj.get("apiVersion")!=1:errors.append("PLUGIN_API_VERSION:"+mid)
  for c in obj.get("commands",[]):
   cid=c.get("id","");count+=1;current.add((mid,cid))
   if cid in all_ids:errors.append("DUPLICATE_COMMAND:"+cid)
   if not cid.startswith(mid+"."):errors.append("INVALID_COMMAND_NAMESPACE:"+cid)
   all_ids.add(cid)
 for ref in bundled:
  if not ref.startswith("/extensions/") or not (ROOT/"web"/ref.lstrip("/")).is_file():
   errors.append("BUNDLED_SCRIPT_MISSING:"+ref)
 csvpath=ROOT/"docs/ZEROGIS_移植命令台账.csv"
 rows=[]
 if csvpath.exists():
  with csvpath.open("r",encoding="utf-8-sig",newline="") as f: rows=list(csv.DictReader(f))
  inventory={(r["插件ID"],r["命令ID"]) for r in rows}
  if len(rows)!=count:errors.append(f"INVENTORY_COUNT_MISMATCH:{len(rows)}!={count}")
  if inventory!=current:errors.append("INVENTORY_IDS_MISMATCH")
  if any(r["独立移植验收状态"]=="已发布" and not r["测试证据"] for r in rows):
   errors.append("RELEASE_WITHOUT_EVIDENCE")
 result={"ok":not errors,"skills":len(SKILLS),"manifest_commands":count,
  "inventory_rows":len(rows),"bundled_plugins":len(bundled),"issues":errors}
 print(json.dumps(result,ensure_ascii=False,indent=2))
 return 0 if not errors else 2
if __name__=="__main__":sys.exit(verify())
