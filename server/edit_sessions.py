"""Authenticated gateway to the versioned C++ edit authority.
Python owns registration/security/scheduling only. Rows, history, effective reads,
plans and durable drafts are owned by the pinned native process."""
from __future__ import annotations
import hashlib,json,os,re,threading,uuid,copy,ast,datetime,decimal,math,time
from pathlib import Path
from contextlib import ExitStack, contextmanager
import gis_core_client as core
from gdal_runtime import BACKGROUND,GDAL_WORK,GdalBusy,GdalCancelled
from gdal_bridge import GdalAborted
import layer_sources
import local_files
from edit_original_db import DatabaseIO,SourceError
from edit_stage_seed import StageSeeds
from qgis_edit_client import QGIS_EDITOR
ROOT=Path(__file__).resolve().parents[1]
def packed(value):return json.dumps(value,ensure_ascii=False,separators=(",",":"),allow_nan=False)
def digest(value):return hashlib.sha256(packed(value).encode()).hexdigest()
def row_equal(a,b):
    if a is None or b is None:return a is b
    return a["properties"]==b["properties"] and a.get("wkbHex","")==b.get("wkbHex","")
class EditError(ValueError):
    def __init__(self,code,message,status=400,details=None):
        super().__init__(message);self.code=code;self.message=message;self.status=status;self.details=details or {}
def require(ok,code,text,status=400):
    if not ok:raise EditError(code,text,status)

def _elapsed(start):
    return (time.perf_counter()-start)*1000

def _add_timing(timing,key,value):
    if timing is not None:timing[key]=timing.get(key,0)+value

@contextmanager
def _measured(timing,key):
    if timing is None:
        yield
        return
    start=time.perf_counter()
    try:yield
    finally:_add_timing(timing,key,_elapsed(start))

def _render_change(value, layer):
    """Only accept conservative viewport invalidation from the bound editor."""
    if not isinstance(value,dict) or value.get("layer")!=layer:
        return None
    others=value.get("otherLayers")
    if not isinstance(others,list) or any(not isinstance(name,str) for name in others):
        return None
    fields=value.get("fields")
    if not isinstance(fields,list) or any(not isinstance(name,str) for name in fields):
        return None
    precise=value.get("precise") is True
    bounds=value.get("bounds3857") if precise else []
    if not isinstance(bounds,list) or len(bounds)>4096:
        return None
    for box in bounds:
        if (not isinstance(box,list) or len(box)!=4 or
            any(type(cell) not in (int,float) or not math.isfinite(cell) for cell in box) or
            box[0]>box[2] or box[1]>box[3]):
            return None
    return {"layer":layer,"otherLayers":set(others),"precise":precise,"bounds3857":bounds,
            "geometryChanged":value.get("geometryChanged") is True,"fields":set(fields)}

def _file_render_changes(value,layers):
    changes=value.get("layers") if isinstance(value,dict) else None
    if not isinstance(changes,list) or len(changes)!=len(layers):return None
    result={}
    for item in changes:
        layer=item.get("layer") if isinstance(item,dict) else None
        if not isinstance(layer,str) or layer not in layers or layer in result:return None
        change=_render_change(item,layer)
        if change is None:return None
        result[layer]=change
    return tuple(result.values())
def safe_text(value,maximum=512):
    require(isinstance(value,str) and 0<len(value)<=maximum and not any(ord(c)<32 for c in value),"INVALID_PARAMETER","编辑标识或参数无效")
    return value
def source_path(value):
    require(isinstance(value,str) and value and not value.startswith(("\\\\","//")),"SOURCE_DENIED","请选择正常本机数据文件")
    raw=Path(value).expanduser()
    require(raw.is_absolute(),"SOURCE_DENIED","只接受本机绝对路径")
    for node in (raw,*raw.parents):
        require(not node.is_symlink() and not (hasattr(node,"is_junction") and node.is_junction()),"SOURCE_DENIED","不允许链接或重解析数据源")
    p=raw.resolve()
    require(p.exists() and (p.is_file() or p.suffix.casefold()==".gdb"),"SOURCE_DENIED","编辑来源不存在")
    require(p.suffix.casefold() in local_files.gdal_bridge.VECTOR_EXT,"CAPABILITY_DENIED","编辑来源必须是软件可添加的矢量或属性表数据格式")
    require(not any(x.casefold() in {"python_code","ztgeo_desktop","third_party","runtime"} for x in p.parts),"SOURCE_DENIED","禁止编辑参考项目、运行时及依赖中的数据")
    protected=[ROOT/"server",ROOT/"web",ROOT/"native",ROOT/"cache",layer_sources.root()]
    require(not any(p.is_relative_to(r.resolve()) for r in protected),"SOURCE_DENIED","软件文件与数据库连接缓存不是可写原始数据源；企业数据库须使用原库适配器")
    if os.name=="nt" and p.is_file():require(not (getattr(p.stat(),"st_file_attributes",0)&1),"SOURCE_READONLY","原来源文件为只读，不能加入编辑")
    return p
class Expression:
    """Deliberately bounded expression subset. No eval/exec or attribute access."""
    _ALLOWED_NAMES = frozenset({
        "field", "coalesce", "concat", "upper", "lower", "trim", "round", "abs",
        "length", "substr", "replace", "left", "right", "ceil", "floor", "sqrt", "pow",
        "min", "max", "if_else", "to_string", "to_int", "to_real", "fid", "rownum",
        "NULL", "True", "False",
    })

    def __init__(self, text):
        require(isinstance(text, str) and 0 < len(text) <= 2000, "EXPRESSION_INVALID", "表达式长度无效")
        try:
            self.tree = ast.parse(text, mode="eval").body
        except SyntaxError:
            raise EditError("EXPRESSION_INVALID", "表达式语法错误") from None
        require(len(list(ast.walk(self.tree))) <= 180, "EXPRESSION_INVALID", "表达式过于复杂")
        allowed = (
            ast.Expression, ast.Constant, ast.Name, ast.Load,
            ast.BinOp, ast.UnaryOp, ast.Compare, ast.BoolOp, ast.IfExp,
            ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv, ast.Mod, ast.Pow,
            ast.USub, ast.UAdd, ast.Not, ast.And, ast.Or,
            ast.Eq, ast.NotEq, ast.Lt, ast.LtE, ast.Gt, ast.GtE, ast.Is, ast.IsNot,
            ast.Call,
        )
        require(all(isinstance(n, allowed) for n in ast.walk(self.tree)), "EXPRESSION_INVALID", "仅支持字段引用、常量、比较逻辑和已列出的函数")
        for n in ast.walk(self.tree):
            if isinstance(n, ast.Name):
                require(n.id in self._ALLOWED_NAMES, "EXPRESSION_INVALID", f"未知表达式名称：{n.id}")
            if isinstance(n, ast.Call):
                require(isinstance(n.func, ast.Name) and not n.keywords and len(n.args) <= 8, "EXPRESSION_INVALID", "不允许属性调用或关键字参数")

    def referenced_fields(self):
        """Constant field() names. None means a field() argument is not a literal, so every column is required."""
        names = []
        for node in ast.walk(self.tree):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Name) or node.func.id != "field":
                continue
            if len(node.args) == 1 and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str):
                if node.args[0].value not in names:
                    names.append(node.args[0].value)
            else:
                return None
        return names

    @staticmethod
    def _to_dec(val):
        if isinstance(val, bool) or val is None:
            return None
        if isinstance(val, (int, float, decimal.Decimal)):
            d = val if isinstance(val, decimal.Decimal) else decimal.Decimal(str(val))
            return d if d.is_finite() else None
        if isinstance(val, str):
            text = val.strip()
            if text:
                try:
                    d = decimal.Decimal(text)
                    return d if d.is_finite() else None
                except decimal.DecimalException:
                    return None
        return None

    @classmethod
    def _cmp(cls, a, b):
        da, db = cls._to_dec(a), cls._to_dec(b)
        if da is not None and db is not None:
            return da, db
        return str(a), str(b)

    def run(self, props, *, fid=None, rownum=None):
        def evaluate(n, depth=0):
            require(depth < 25, "EXPRESSION_INVALID", "表达式嵌套过深")
            if isinstance(n, ast.Constant):
                require(isinstance(n.value, (str, int, float, bool, type(None))), "EXPRESSION_INVALID", "常量类型不支持")
                return decimal.Decimal(str(n.value)) if isinstance(n.value, (int, float)) and not isinstance(n.value, bool) else n.value
            if isinstance(n, ast.Name):
                return {"NULL": None, "True": True, "False": False}.get(n.id)
            if isinstance(n, ast.UnaryOp):
                value = evaluate(n.operand, depth + 1)
                if isinstance(n.op, ast.Not):
                    return not bool(value)
                return None if value is None else -decimal.Decimal(str(value)) if isinstance(n.op, ast.USub) else decimal.Decimal(str(value))
            if isinstance(n, ast.IfExp):
                return evaluate(n.body if bool(evaluate(n.test, depth + 1)) else n.orelse, depth + 1)
            if isinstance(n, ast.BoolOp):
                if isinstance(n.op, ast.And):
                    res = True
                    for item in n.values:
                        res = evaluate(item, depth + 1)
                        if not res:
                            return False
                    return bool(res)
                for item in n.values:
                    if evaluate(item, depth + 1):
                        return True
                return False
            if isinstance(n, ast.Compare):
                left = evaluate(n.left, depth + 1)
                for op, comp in zip(n.ops, n.comparators):
                    right = evaluate(comp, depth + 1)
                    if isinstance(op, ast.Is):
                        ok = left is right
                    elif isinstance(op, ast.IsNot):
                        ok = left is not right
                    elif left is None or right is None:
                        if isinstance(op, ast.NotEq):
                            ok = left is not right
                        elif isinstance(op, ast.Eq):
                            ok = False
                        else:
                            ok = False
                    else:
                        la, rb = self._cmp(left, right)
                        if isinstance(op, ast.Eq): ok = la == rb
                        elif isinstance(op, ast.NotEq): ok = la != rb
                        elif isinstance(op, ast.Lt): ok = la < rb
                        elif isinstance(op, ast.LtE): ok = la <= rb
                        elif isinstance(op, ast.Gt): ok = la > rb
                        else: ok = la >= rb
                    if not ok:
                        return False
                    left = right
                return True
            if isinstance(n, ast.BinOp):
                a, b = evaluate(n.left, depth + 1), evaluate(n.right, depth + 1)
                if a is None or b is None:
                    return None
                a, b = decimal.Decimal(str(a)), decimal.Decimal(str(b))
                if isinstance(n.op, ast.Add): return a + b
                if isinstance(n.op, ast.Sub): return a - b
                if isinstance(n.op, ast.Mult): return a * b
                if isinstance(n.op, ast.Div): return a / b
                if isinstance(n.op, ast.FloorDiv): return a // b
                if isinstance(n.op, ast.Pow):
                    require(abs(b) <= 100, "EXPRESSION_INVALID", "幂运算指数范围为 -100 到 100")
                    return a ** b
                return a % b
            if isinstance(n, ast.Call):
                name = n.func.id
                if name == "if_else":
                    require(len(n.args) == 3, "EXPRESSION_INVALID", "if_else(条件, 真值, 假值) 需要 3 个参数")
                    test, yes, no = n.args
                    return evaluate(yes if bool(evaluate(test, depth + 1)) else no, depth + 1)
                args = [evaluate(a, depth + 1) for a in n.args]
                if name == "fid":
                    require(not args, "EXPRESSION_INVALID", "fid() 不接受参数")
                    return decimal.Decimal(fid) if isinstance(fid, (int, str)) and str(fid).isdigit() else fid
                if name == "rownum":
                    require(not args, "EXPRESSION_INVALID", "rownum() 不接受参数")
                    return decimal.Decimal(rownum) if rownum is not None else None
                if name == "field":
                    require(len(args) == 1 and isinstance(args[0], str) and args[0] in props, "EXPRESSION_INVALID", "字段不存在")
                    return props[args[0]]
                if name == "coalesce":
                    return next((a for a in args if a is not None), None)
                if name == "concat":
                    return "".join("" if a is None else str(a) for a in args)
                require(args, "EXPRESSION_INVALID", "函数缺少参数")
                if name in ("min", "max"):
                    valid = [decimal.Decimal(str(x)) for x in args if x is not None]
                    return (min(valid) if name == "min" else max(valid)) if valid else None
                if args[0] is None:
                    return None
                if name == "upper": return str(args[0]).upper()
                if name == "lower": return str(args[0]).lower()
                if name == "trim": return str(args[0]).strip()
                if name == "length": return decimal.Decimal(len(str(args[0])))
                if name == "left":
                    count = max(0, int(args[1]) if len(args) > 1 and args[1] is not None else 0)
                    return str(args[0])[:count]
                if name == "right":
                    count = max(0, int(args[1]) if len(args) > 1 and args[1] is not None else 0)
                    return str(args[0])[-count:] if count > 0 else ""
                if name == "substr":
                    require(len(args) >= 2 and args[1] is not None, "EXPRESSION_INVALID", "substr(文本, 起始位置[, 长度]) 缺少参数")
                    text_val = str(args[0])
                    start_1 = max(1, int(args[1])) - 1
                    if len(args) > 2 and args[2] is not None:
                        length_n = max(0, int(args[2]))
                        return text_val[start_1 : start_1 + length_n]
                    return text_val[start_1:]
                if name == "replace":
                    require(len(args) == 3, "EXPRESSION_INVALID", "replace(文本, 旧文本, 新文本) 需要 3 个参数")
                    return str(args[0]).replace("" if args[1] is None else str(args[1]), "" if args[2] is None else str(args[2]))
                if name == "to_string": return str(args[0])
                if name == "to_int": return decimal.Decimal(int(decimal.Decimal(str(args[0]))))
                if name == "to_real": return decimal.Decimal(str(args[0]))
                if name == "abs": return abs(decimal.Decimal(str(args[0])))
                if name == "ceil": return decimal.Decimal(math.ceil(float(decimal.Decimal(str(args[0])))))
                if name == "floor": return decimal.Decimal(math.floor(float(decimal.Decimal(str(args[0])))))
                if name == "sqrt":
                    d = decimal.Decimal(str(args[0]))
                    require(d >= 0, "EXPRESSION_FAILED", "负数不能开平方")
                    return d.sqrt()
                if name == "pow":
                    require(len(args) == 2 and args[1] is not None, "EXPRESSION_INVALID", "pow(底数, 指数) 需要 2 个参数")
                    exp_v = decimal.Decimal(str(args[1]))
                    require(abs(exp_v) <= 100, "EXPRESSION_INVALID", "pow 指数范围为 -100 到 100")
                    return decimal.Decimal(str(args[0])) ** exp_v
                if name == "round":
                    places = int(args[1]) if len(args) > 1 else 0
                    require(-12 <= places <= 12, "EXPRESSION_INVALID", "小数位范围为-12到12")
                    return decimal.Decimal(str(args[0])).quantize(decimal.Decimal(1).scaleb(-places))
            raise EditError("EXPRESSION_INVALID", "表达式操作不支持")
        try:
            value = evaluate(self.tree)
            if isinstance(value, decimal.Decimal):
                require(value.is_finite(), "EXPRESSION_FAILED", "计算结果不是有限数")
                return str(value)
            require(not isinstance(value, str) or len(value) <= 65536, "EXPRESSION_FAILED", "计算结果文本过长")
            return value
        except EditError:
            raise
        except (decimal.DecimalException, TypeError, ValueError, OverflowError):
            raise EditError("EXPRESSION_FAILED", "表达式计算失败；未应用任何部分结果") from None

class EditorService:
    def __init__(self,storage=None):
        self.storage=Path(storage or os.environ.get("GW_EDIT_DRAFT_DIR") or ROOT/"edit-workspaces")
        self.legacy_storage=Path(storage or os.environ.get("GW_EDIT_DRAFT_DIR") or ROOT/"cache"/"edit-drafts")
        self.lock=threading.RLock();self.sessions={};self.leases={};self.recovery_status={}
        self.stage_seeds=None
    def prepare_tables_with(self,submit):
        self.stage_seeds=StageSeeds(self.storage/".prepared-tables",submit,parallel=True)
    def _prepare_changed_table(self,s,result):
        if not result.get("session",{}).get("dirty"):return
        with self.lock:
            if (self.stage_seeds is not None and self.sessions.get(s["id"]) is s
                    and not s.get("descriptor") and s["info"].get("driver")=="OpenFileGDB"):
                self.stage_seeds.offer(s)
    def _discard_prepared_table(self,s):
        if self.stage_seeds is not None:
            with self.stage_seeds.take([s]):
                pass
    def discard_prepared_tables(self,owner):
        if self.stage_seeds is not None:self.stage_seeds.discard_owner(owner)
    def shutdown(self):
        if self.stage_seeds is not None:
            self.stage_seeds.discard_all()
        with self.lock:
            self.sessions.clear()
            self.leases.clear()
    def recover_owner(self,owner,principal):
        cached=self.recovery_status.get(owner)
        if cached is not None:return cached
        with self.lock:
            if owner in self.recovery_status:return self.recovery_status[owner]
            s={"id":"startup-recovery","owner":owner,"principal":principal,"workspace":self._workspace(principal)}
            result=self._native(s,"recover_sources")
            self.recovery_status[owner]={k:result.get(k,[]) for k in ("restored","completed","blocked")}
            return self.recovery_status[owner]
    def _file(self,s):
        return self.legacy_storage/hashlib.sha256(s["principal"].encode()).hexdigest()[:32]/(digest([s["path"],s["layer"]])[:32]+".gwedit")
    def _workspace(self,principal):
        folder=self.storage/hashlib.sha256(principal.encode()).hexdigest()[:32]
        folder.mkdir(parents=True,exist_ok=True)
        for node in (folder,self.storage):
            require(not node.is_symlink() and not (hasattr(node,"is_junction") and node.is_junction()),"DRAFT_STORAGE_FAILED","编辑工作区不能是链接")
        target=folder/"workspace-v3.sqlite"
        previous=self.legacy_storage/hashlib.sha256(principal.encode()).hexdigest()[:32]/"workspace-v3.sqlite"
        if previous.exists() and not target.exists():return str(previous)
        return str(target)
    def _native(self,s,native_operation,*,publish_path=None,publish_layers=None,on_open_progress=None,open_timing=None,stage_sessions=None,selection_cancel=None,**data):
        request={"schemaVersion":3,"requestId":uuid.uuid4().hex,"workspace":s["workspace"],
                 "principal":s["principal"],"owner":s["owner"],"sessionId":s["id"],**data}
        io=None
        publication=ExitStack()
        def publish(response):
            if response.get("operation")!="file_publish" or os.path.normcase(response.get("source",""))!=os.path.normcase(publish_path):
                raise SourceError("EDIT_PROTOCOL","编辑核心请求了无效的发布来源")
            value=response.get("data")
            change=(_file_render_changes(value,publish_layers) if publish_layers is not None
                    else _render_change(value,s.get("nativeLayer") or s.get("layer")))
            try:publication.enter_context(core.write_source(publish_path,short_publish=True,render_change=change))
            except core.CoreBusy as exc:raise SourceError("SOURCE_BUSY",str(exc)) from None
            return {}
        if publish_path:request["publishGate"]=True
        try:
            if self.stage_seeds is not None and stage_sessions:
                request["stageSeeds"]=publication.enter_context(self.stage_seeds.take(stage_sessions,report=True))
            if s.get("descriptor"):
                factory=DatabaseIO
                if s.get("descriptorType")=="arcsde":
                    from arcgis_edit import ArcGISOriginal
                    factory=ArcGISOriginal
                io=factory(s["descriptor"],s["principal"],s["nativePath"])
                if s.get("descriptorType")!="arcsde":
                    io.inspect_field_schema=native_operation in {"open","plan","execute","status"}
            wait_started=time.perf_counter() if open_timing is not None else None
            with core.edit_owner():
                if wait_started is not None:
                    _add_timing(open_timing,"editOwnerWaitMs",_elapsed(wait_started))
                    wait_started=time.perf_counter()
                if native_operation=="snapshot":
                    result=core.edit_call("editcore_snapshot",**request)
                else:
                    with GDAL_WORK.job("interactive",s["owner"],epoch=data.get("epoch"),wait=12,cancel=selection_cancel) as signal:
                        if wait_started is not None:_add_timing(open_timing,"gdalWaitMs",_elapsed(wait_started))
                        if io:io.cancel=signal
                        if native_operation in ("open","open_gdb") and not data.get("inspectOnly"):
                            with _measured(open_timing,"qgisReadyMs"):
                                s["editRuntime"]=QGIS_EDITOR.call("health",cancel=signal)
                        with _measured(open_timing,"nativeOpenMs"):
                            result=core.edit_call("editcore_"+native_operation,cancel=signal,provider=publish if publish_path else io,
                                                  on_progress=on_open_progress,**request)
            if open_timing is not None:
                for key,value in result.get("openTimingMs",{}).items():_add_timing(open_timing,key,value)
            if s.get("descriptor") and result.get("session"):
                result["session"]["path"]=s["path"];result["session"]["layer"]=s["layer"]
            if s.get("editRuntime") and result.get("session"):
                result["session"]["editRuntime"]=s["editRuntime"]
            return result
        except core.CoreError as exc:
            code=getattr(exc,"code","") or "EDIT_CORE_UNAVAILABLE"
            raise EditError(code,str(exc),409 if code in {"REVISION_MISMATCH","SOURCE_CONFLICT","SESSION_BLOCKED","PLAN_STALE","HISTORY_BOUNDARY","COMMIT_UNKNOWN","UNSAVED_CHANGES"} else 400) from None
        except SourceError as exc:raise EditError(exc.code,str(exc),400) from None
        finally:
            publication.close()
            if io:
                try:io.close()
                except Exception:pass # Closing an owned transport cannot undo an acknowledged commit.
    def _summary(self,s):
        return self._native(s,"snapshot",limit=1)["session"]
    def _get_session(self,owner,identifier,revision=None):
        with self.lock:s=self.sessions.get(identifier)
        require(s and s["owner"]==owner,"SESSION_NOT_FOUND","编辑会话不存在或不属于当前登录",404)
        return s
    def _selection_source(self,owner,principal,source):
        require(isinstance(source,dict),"INVALID_SELECTION","图层描述无效")
        layer=safe_text(source.get("layer"))
        if "sessionId" in source:
            session=self._get_session(owner,safe_text(source["sessionId"]))
            require(session["principal"]==principal,"SOURCE_DENIED","编辑会话不属于当前账号",403)
            require(type(source.get("revision")) is int,"REVISION_REQUIRED","选择请求必须携带编辑版本",409)
            return session,{"path":session["path"],"layer":session["layer"]}
        path=source.get("path")
        if not path:return None,{}
        from data_transfer import _safe_source
        path=_safe_source(path)
        connections=layer_sources.root().resolve()
        if path.is_relative_to(connections):
            require(path.is_relative_to(connections/layer_sources.account_key(principal)),
                    "SOURCE_DENIED","连接视图不属于当前账号",403)
        return None,{"path":str(path),"layer":layer}

    @staticmethod
    def _selection_fids(operand):
        ids=operand.get("fids")
        if ids is None:return None
        require(isinstance(ids,list) and all(isinstance(x,str) and (
                re.fullmatch(r"[0-9]{1,19}",x) and int(x)<2**63 or re.fullmatch(r"temp:[0-9a-f]{32}",x)) for x in ids),
                "INVALID_SELECTION","要素标识无效")
        return list(dict.fromkeys(ids))

    def _filegdb_selection_fids(self,session,source,target,cancel):
        if Path(source["path"]).suffix.casefold()!=".gdb" or (session and session.get("descriptor")):
            return None
        from gdal_bridge import filegdb_live_fids
        try:
            scan=filegdb_live_fids(source["path"],source["layer"],cancel)
        except ValueError as exc:
            raise EditError("QUERY_READ_FAILED",str(exc)) from None
        if scan is None:
            return None
        fids=scan["fids"]
        result={"fids":fids,"deletedSlots":scan["deletedSlots"],"matched":len(fids)}
        if not session:
            return result

        # Only the native workspace supplies draft additions and deletions.
        # Attribute-only changes leave the physical FID set intact.
        revision=target["revision"]
        added=[]
        deleted=set()
        offset=0
        while True:
            if cancel.is_set():
                raise GdalCancelled()
            snap=self._native(session,"snapshot",offset=offset,limit=256)
            state=snap["session"]
            require(state["revision"]==revision,"REVISION_MISMATCH","读取期间编辑版本已变化，请重新切换选择",409)
            require(state["state"] in ("clean","dirty"),"SESSION_BLOCKED","请先核查编辑会话状态",409)
            counts=state["counts"]
            if not counts["added"] and not counts["deleted"]:
                break
            for change in snap["changes"]:
                if change["kind"]=="added":
                    added.append(change["fid"])
                elif change["kind"]=="deleted":
                    deleted.add(change["fid"])
            if len(added)==counts["added"] and len(deleted)==counts["deleted"]:
                break
            require(snap["hasMore"] and snap["changes"],"QUERY_READ_FAILED","未能核对完整的编辑草稿增删")
            offset+=len(snap["changes"])
        if deleted:
            fids=[fid for fid in fids if fid not in deleted]
        fids.extend(added)
        return {**result,"fids":fids,"matched":len(fids),"revision":revision}

    def table_selection(self,owner,principal,kind,params,cancel,progress):
        require(isinstance(params,dict),"INVALID_SELECTION","选择请求无效")
        target=params.get("target")
        session,source=self._selection_source(owner,principal,target)
        target_ids=self._selection_fids(target)
        if params.get("action")=="enumerate":
            require(kind=="table_select_attribute" and source and target_ids is None and "where" not in params,
                    "INVALID_SELECTION","整层选择要求有效的来源或编辑会话")
            if cancel.is_set():raise GdalCancelled()
            progress(15,"正在读取图层完整原始 FID")
            scan=self._filegdb_selection_fids(session,source,target,cancel)
            if scan is not None:return scan
            return self._select_where(session,source,target,{"where":"1 = 1"},cancel,None)
        target_features=target.get("features",[])
        require(isinstance(target_features,list),"INVALID_SELECTION","目标要素列表无效")
        if kind=="table_select_attribute":
            progress(15,"正在按当前属性表的数据查询")
            if "where" in params:
                return self._select_where(session,source,target,params,cancel,target_ids)
            field=params.get("field");op=params.get("op");value=params.get("value")
            require(isinstance(field,str) and 0<len(field)<=250 and isinstance(value,str) and len(value)<=1000 and "\x00" not in value
                    and op in ("=","!=",">",">=","<","<=","contains","starts","ends","null","notNull"),
                    "INVALID_SELECTION","字段或比较条件无效")
            if session:
                return self._native(session,"select_attribute",selection_cancel=cancel,revision=target["revision"],
                                    field=field,op=op,value=value)
            if source:
                with core.edit_owner():
                    with BACKGROUND.slot() as signal:
                        return core.edit_call("editcore_select_source_attribute",schemaVersion=3,requestId=uuid.uuid4().hex,
                                              cancel=signal,**source,field=field,op=op,value=value)
            matches=[]
            for i,feature in enumerate(target_features):
                if cancel.is_set():raise GdalCancelled()
                require(isinstance(feature,dict),"INVALID_SELECTION","目标要素格式无效")
                cell=(feature.get("properties") or {}).get(field)
                if op in ("null","notNull"):
                    hit=(cell is None)==(op=="null")
                elif cell is None:hit=False
                elif op in ("contains","starts","ends"):
                    text=str(cell)
                    hit=value in text if op=="contains" else text.startswith(value) if op=="starts" else text.endswith(value)
                else:
                    if isinstance(cell,bool):check=value in ("true","1") if value in ("true","false","0","1") else None
                    elif isinstance(cell,(int,float)):
                        try:check=decimal.Decimal(value)
                        except decimal.InvalidOperation:raise EditError("INVALID_SELECTION","请输入有效的数值") from None
                        require(check.is_finite(),"INVALID_SELECTION","请输入有效的数值")
                    else:check=value
                    require(check is not None,"INVALID_SELECTION","请输入 true 或 false")
                    ordering=(cell>check)-(cell<check)
                    hit=ordering in {"=":(0,),"!=":(-1,1),">":(1,),">=":(0,1),"<":(-1,),"<=":(-1,0)}[op]
                if hit:matches.append(i)
            return {"indices":matches}

        from spatial_selection import SpatialConditions,select_spatial

        conditions=None
        action=params.get("action","apply")
        require(action in ("preview","apply"),"INVALID_SELECTION","空间选择操作无效")
        if "relations" in params:
            conditions=SpatialConditions(params["relations"],params.get("relationCombine","any"),
                                         params.get("distanceMetres"),params.get("calculationEpsg"))
        reference=params.get("reference")
        ref_session,ref_source=self._selection_source(owner,principal,reference)
        ref_features=reference.get("features",[])
        require(isinstance(ref_features,list),"INVALID_SELECTION","参考要素列表无效")
        ref_ids=self._selection_fids(reference)
        if ref_ids is not None:
            if ref_source:ref_source["fids"]=ref_ids
        progress(10,"正在读取当前编辑版本的几何")
        use_native=bool(conditions and source)
        target_delta=self._native(session,"selection_geometry",selection_cancel=cancel,
                                  revision=target["revision"],nativeGeometry=use_native) if session else {}
        if ref_session is session and session and reference["revision"]==target["revision"]:
            ref_delta=dict(target_delta)
        else:
            ref_delta=self._native(ref_session,"selection_geometry",selection_cancel=cancel,
                                   revision=reference["revision"],nativeGeometry=use_native) if ref_session else {}
        if ref_ids is not None and ref_delta:
            allowed=set(ref_ids)
            ref_delta["features"]=[feature for feature in ref_delta["features"] if feature["id"] in allowed]
        if target_ids is not None and source:
            source["fids"]=target_ids
            allowed=set(target_ids)
            target_delta["features"]=[feature for feature in target_delta.get("features",[]) if feature["id"] in allowed]
        if cancel.is_set():raise GdalCancelled()
        with BACKGROUND.slot() as signal:
            result=select_spatial({"targetSource":source,"referenceSource":ref_source,"target":target_features,"reference":ref_features,
                "relation":params.get("relation") or "intersects"},cancel=signal or cancel,progress=progress,
                edit_geometry=(target_delta,ref_delta),conditions=conditions)
        for current,operand in ((session,target),(ref_session,reference)):
            if current:
                summary=self._summary(current)
                require(summary["revision"]==operand["revision"],"REVISION_MISMATCH","查询期间编辑状态已变化，请重新执行选择",409)
        ids=[str(fid) for fid in result["fids"]] if source else result["indices"]
        extras={key:result[key] for key in ("reference","calculationCrs") if result.get(key) is not None}
        if action=="preview":
            return {**extras,"matched":len(ids),"previewFids" if source else "previewIndices":ids[:8]}
        return {**extras,"fids" if source else "indices":ids}
    def _select_where(self,session,source,target,params,cancel,target_ids):
        where=params["where"];action=params.get("action","apply")
        require(isinstance(where,str) and 0<len(where.strip())<=4096 and "\x00" not in where
                and action in ("apply","validate","preview"),
                "INVALID_WHERE","请输入最多 4096 个字符的 WHERE 条件")
        where=re.sub(r"^\s*WHERE\b\s*","",where,flags=re.IGNORECASE).strip()
        require(where,"INVALID_WHERE","WHERE 后需要填写条件")
        inputs={"where":where,"action":action}
        if target_ids is not None and source:inputs["candidateFids"]=target_ids
        if session:
            return self._native(session,"select_attribute",selection_cancel=cancel,revision=target["revision"],**inputs)
        command="editcore_select_source_attribute"
        if not source:
            command="editcore_select_inline_attribute"
            features=target.get("features",[])
            fields={}
            types={int:"Integer64",float:"Real",bool:"Boolean",str:"String"}
            for feature in features:
                if cancel.is_set():raise GdalCancelled()
                require(isinstance(feature,dict) and isinstance(feature.get("properties",{}),dict),
                        "INVALID_SELECTION","目标要素格式无效")
                for name,value in feature.get("properties",{}).items():
                    require(len(name)<=250 and type(value) in (*types,type(None)) and
                            (type(value) is not int or -(2**63)<=value<2**63),
                            "INVALID_SELECTION","临时图层字段类型超出支持范围")
                    previous=fields.setdefault(name,None)
                    if value is None:continue
                    kind=types[type(value)]
                    if previous in ("Integer64","Real") and kind in ("Integer64","Real"):
                        kind="Real" if "Real" in (previous,kind) else "Integer64"
                    require(not previous or previous==kind or {previous,kind}=={"Integer64","Real"},
                            "INVALID_SELECTION","临时图层字段包含不一致的数据类型")
                    fields[name]=kind
                require(len(fields)<=512,"INVALID_SELECTION","临时图层字段数量超出查询范围")
            inputs.update(features=features,fields=[{"name":name,"type":kind or "String"} for name,kind in fields.items()])
        try:
            with core.edit_owner():
                with BACKGROUND.slot() as signal:
                    return core.edit_call(command,schemaVersion=3,requestId=uuid.uuid4().hex,
                                         cancel=signal or cancel,**source,**inputs)
        except core.CoreError as exc:
            msg=str(exc)
            if source and command=="editcore_select_source_attribute" and action in ("apply","preview") and ("源记录错误" in msg or "TRUNCATED" in str(exc.code or "").upper()):
                return self._select_where_ogr_tolerant(source,where,action,target_ids,cancel)
            raise EditError(exc.code or "QUERY_READ_FAILED",msg) from None
    def _select_where_ogr_tolerant(self,source,where,action,target_ids,cancel):
        """Tolerant OGR attribute filter fallback when a real-world FileGDB has damaged/deleted slots."""
        import ctypes,attribute_table_ops
        lib=attribute_table_ops._bind_ogr_attr()
        if lib is None:
            raise EditError("QUERY_READ_FAILED","GDAL 运行时不可用，无法执行容错属性查询")
        path=str(source.get("path") or "");layer_name=str(source.get("layer") or "")
        lib.CPLSetConfigOption.argtypes=[ctypes.c_char_p,ctypes.c_char_p]
        lib.CPLSetConfigOption(b"CPL_LOG",b"NUL")
        ds=lib.GDALOpenEx(path.encode("utf-8"),0x04|0x00,None,None,None)
        if not ds:
            raise EditError("QUERY_READ_FAILED","无法以只读模式打开数据源进行容错查询")
        try:
            lyr=lib.GDALDatasetGetLayerByName(ds,layer_name.encode("utf-8"))
            if not lyr:
                raise EditError("QUERY_READ_FAILED",f"数据源中未找到图层 {layer_name}")
            defn=lib.OGR_L_GetLayerDefn(lyr)
            where_up=where.upper()
            ign_list=[b"OGR_GEOMETRY"]
            for i in range(lib.OGR_FD_GetFieldCount(defn)):
                fn=lib.OGR_Fld_GetNameRef(lib.OGR_FD_GetFieldDefn(defn,i)).decode("utf-8","ignore")
                if fn and fn.upper() not in where_up:
                    ign_list.append(fn.encode("utf-8"))
            ign=(ctypes.c_char_p*(len(ign_list)+1))(*ign_list,None)
            lib.OGR_L_SetIgnoredFields(lyr,ign)
            rc=lib.OGR_L_SetAttributeFilter(lyr,where.encode("utf-8"))
            if rc!=0:
                raise EditError("INVALID_WHERE","WHERE 条件语法无效或字段不存在")
            lib.OGR_L_ResetReading(lyr)
            cand=set(int(x) for x in target_ids) if target_ids is not None else None
            fids=[]
            seen=0
            while True:
                if (seen&2047)==0 and cancel and cancel.is_set():
                    raise GdalCancelled()
                feat=lib.OGR_L_GetNextFeature(lyr)
                if not feat:
                    break
                seen+=1
                fid=int(lib.OGR_F_GetFID(feat))
                lib.OGR_F_Destroy(feat)
                if cand is not None and fid not in cand:
                    continue
                fids.append(str(fid))
            if action=="preview":
                return {"matched":len(fids),"previewFids":fids[:8],"tolerantFallback":True}
            return {"fids":fids,"matched":len(fids),"tolerantFallback":True}
        finally:
            lib.GDALClose(ds)
    def _opening_target(self,owner,principal,payload,local_paths=None):
        descriptor=payload.get("descriptor");name=safe_text(payload.get("layer"));doc=safe_text(payload.get("documentId"))
        native_path=None;native_layer=None
        if descriptor:
            require(isinstance(descriptor,str),"SOURCE_DENIED","原来源连接标识无效")
            try:
                checked,_,config,item=layer_sources._resolved({"path":descriptor,"accountKey":layer_sources.account_key(principal)})
            except (ValueError,OSError):raise EditError("SOURCE_DENIED","原来源连接不属于当前账号或连接已失效") from None
            source_type=config["type"]
            require(source_type in {"database","arcsde"},"CAPABILITY_DENIED","当前要素服务没有已接入的原来源事务接口；显示缓存不参与写回")
            meta=item["metadata"]
            if source_type=="arcsde":
                native_path="gwprovider:"+digest([source_type,config["workspaceIdentity"],item["id"]])
                native_layer=item["id"]
            else:
                native_path="gwprovider:"+digest([config["platform"],config["host"].casefold(),config["port"],config["database"],meta.get("schema"),meta.get("table")])
                native_layer=item["name"]
            descriptor=str(checked)
            path=Path(payload.get("path","")).resolve()
            try:parts=path.relative_to(layer_sources.root().resolve()/layer_sources.account_key(principal)).parts
            except ValueError:raise EditError("SOURCE_DENIED","显示缓存不属于当前账号") from None
            require(len(parts)==3 and parts[0]=="imports" and path.name=="data.gpkg" and path.is_file(),"SOURCE_DENIED","显示缓存标识无效")
        else:
            raw=payload.get("path")
            if local_paths is not None and isinstance(raw,str):
                if raw not in local_paths:local_paths[raw]=source_path(raw)
                path=local_paths[raw]
            else:path=source_path(raw)
        key=(native_path or os.path.normcase(str(path)),native_layer or name)
        s={"id":digest([principal,*key])[:32],"owner":owner,"principal":principal,
           "path":str(path),"layer":name,"documentId":doc,"workspace":self._workspace(principal),
           "leaseKey":key,"viewPaths":{str(path)},"cacheEpoch":uuid.uuid4().hex}
        if descriptor:s.update(descriptor=descriptor,descriptorType=source_type,nativePath=native_path,nativeLayer=native_layer)
        return s

    def _shared_open(self,s,inspect_only):
        prior=self.leases.get(s["leaseKey"])
        if prior is None:return None
        existing=self.sessions[prior]
        require(existing["owner"]==s["owner"],"SOURCE_LEASED","来源已在另一个登录会话中编辑",409)
        if inspect_only:return None
        existing.setdefault("viewPaths",set()).add(s["path"])
        refreshed=self._refresh_remote_cache({**existing,"path":s["path"]}) if s.get("descriptor") else False
        return {"ok":True,"session":self._summary(existing),"shared":True,"cacheRefreshed":refreshed}

    def _register_open(self,s,result):
        if s.get("editRuntime"):result["session"]["editRuntime"]=s["editRuntime"]
        s["info"]=result["session"]["info"]
        self.sessions[s["id"]]=s
        self.leases[s["leaseKey"]]=s["id"]
        return result

    def _open_target(self,s,inspect_only=False,*,open_timing=None):
        with self.lock:
            shared=self._shared_open(s,inspect_only)
            if shared is not None:return shared
            legacy=self._file(s)
            result=self._native(s,"open",path=s.get("nativePath",s["path"]),layer=s.get("nativeLayer",s["layer"]),
                                documentId=s["documentId"],unitId=s["id"],inspectOnly=inspect_only,open_timing=open_timing)
            if inspect_only:return result
            # v1 DPAPI drafts are never overwritten or silently ignored.
            if not s.get("descriptor") and legacy.exists():
                try:raw=legacy.read_bytes();stored=json.loads(layer_sources._protected(raw,True))
                except (OSError,ValueError):raise EditError("LEGACY_DRAFT_AVAILABLE","旧版草稿无法解密，原文件保留，未覆盖") from None
                result=self._native(s,"import",legacy=stored,legacyHash=hashlib.sha256(raw).hexdigest())
                result["recovered"]=True
                archive=legacy.with_name("v1-"+hashlib.sha256(raw).hexdigest()[:12]+".imported-v3")
                if archive.exists():archive=legacy.with_name("v1-"+uuid.uuid4().hex[:12]+".imported-v3")
                try:legacy.rename(archive)
                except OSError:raise EditError("LEGACY_ARCHIVE_FAILED","旧草稿已安全迁入，但原文件无法归档；原文件和新工作区均保留，请检查目录权限后重试") from None
            if s.get("descriptor"):
                try:result["cacheRefreshed"]=self._refresh_remote_cache(s)
                except Exception:
                    try:self._native(s,"close",revision=result["session"]["revision"],discard=False)
                    except Exception:pass
                    raise
            return self._register_open(s,result)

    def open(self,owner,principal,payload):
        return self._open_target(self._opening_target(owner,principal,payload),payload.get("inspectOnly") is True)

    @staticmethod
    def validate_open_batch(payload):
        require(isinstance(payload,dict),"INVALID_PARAMETER","编辑请求必须是对象")
        document=safe_text(payload.get("documentId"))
        layers=payload.get("layers")
        require(isinstance(layers,list) and layers,"INVALID_PARAMETER","请提供待开启的图层或属性表")
        require(all(isinstance(item,dict) for item in layers),"INVALID_PARAMETER","图层参数无效")
        layer_ids=[safe_text(item.get("layerId")) for item in layers]
        require(len(set(layer_ids))==len(layer_ids),"INVALID_PARAMETER","图层标识重复")
        return document,layer_ids

    def open_batch(self,owner,principal,payload,on_progress=None):
        started=time.perf_counter()
        timing={}
        require(owner and principal,"UNAUTHENTICATED","请先登录",401)
        document,layer_ids=self.validate_open_batch(payload)
        layers=payload["layers"]

        items={}
        completed=set()
        opened=0
        def report(index,ok):
            nonlocal opened
            if index in completed:return
            completed.add(index)
            timing.setdefault("firstProgressMs",_elapsed(started))
            opened+=bool(ok)
            if on_progress:
                on_progress({"layerId":layer_ids[index],"completed":len(completed),"opened":opened,"total":len(layers)})

        def finish(index,result):
            items[index]={"layerId":layer_ids[index],**result}
            report(index,result.get("ok"))

        def failure(error):
            if isinstance(error,EditError):return {"ok":False,"code":error.code,"error":error.message}
            if isinstance(error,(GdalCancelled,GdalAborted)):
                return {"ok":False,"code":"EDIT_CANCELLED","error":"开启编辑已取消"}
            if isinstance(error,GdalBusy):
                return {"ok":False,"code":"EDITOR_BUSY","error":"编辑服务繁忙，请稍后重试"}
            return {"ok":False,"code":"EDIT_SERVICE_FAILED","error":"无法开启此来源，请检查文件或连接"}

        def single(index,target):
            try:finish(index,self._open_target(target,open_timing=timing))
            except (EditError,GdalCancelled,GdalAborted,GdalBusy,OSError,ValueError) as error:finish(index,failure(error))

        sources={}
        local_paths={}
        resolving=time.perf_counter()
        for index,item in enumerate(layers):
            try:
                if item.get("kind")=="raster":
                    raise EditError("CAPABILITY_DENIED","此来源是栅格或影像")
                if not item.get("path") or not item.get("layer"):
                    raise EditError("CAPABILITY_DENIED","此来源尚未提供可写的原始数据接口")
                target=self._opening_target(owner,principal,{**item,"documentId":document},local_paths)
                if not target.get("descriptor") and Path(target["path"]).suffix.casefold()==".gdb" and Path(target["path"]).is_dir():
                    sources.setdefault(target["leaseKey"][0],[]).append((index,target))
                else:sources[index]=[(index,target)]
            except (EditError,OSError,ValueError) as error:
                finish(index,failure(error))
        timing["resolveMs"]=_elapsed(resolving)

        groups=0
        for source,group in sources.items():
            if isinstance(source,int):
                single(*group[0])
                continue
            with self.lock:
                pending={}
                for index,target in group:
                    if target["leaseKey"] in self.leases or self._file(target).exists():
                        single(index,target)
                    else:
                        pending.setdefault(target["id"],[]).append((index,target))
                if not pending:continue
                groups+=1
                targets=list(pending.values())
                results={}
                def receive(event):
                    position=event.get("position")
                    result=event.get("result")
                    if type(position) is not int or not 0<=position<len(targets) or position in results or not isinstance(result,dict):
                        return
                    results[position]=result
                    for index,_ in targets[position]:report(index,result.get("ok"))

                leader=targets[0][0][1]
                fallback={"ok":False,"code":"EDIT_PROTOCOL","error":"编辑核心未确认此图层的开启结果"}
                try:
                    self._native(leader,"open_gdb",path=leader["path"],documentId=document,
                                 layers=[{"unitId":entries[0][1]["id"],"layer":entries[0][1]["layer"]}
                                         for entries in targets],on_open_progress=receive,open_timing=timing)
                except (EditError,GdalCancelled,GdalAborted,GdalBusy,OSError,ValueError) as error:
                    fallback=failure(error)
                for position,entries in enumerate(targets):
                    result=results.get(position,fallback)
                    primary=entries[0][1]
                    if result.get("ok"):
                        primary["editRuntime"]=leader.get("editRuntime")
                        self._register_open(primary,result)
                    for index,_ in entries:finish(index,result)
        timing["serviceMs"]=_elapsed(started)
        return {"ok":True,"items":[items[index] for index in range(len(layers))],
                "completed":len(completed),"opened":opened,"total":len(layers),"fileGdbGroups":groups,
                "timingMs":timing}
    def has_open(self,owner):
        with self.lock:return any(s["owner"]==owner for s in self.sessions.values())
    def _refresh_remote_cache(self,s):
        marker=Path(s["path"]).with_name("editor-original-v4.json")
        require(not marker.is_symlink(),"SOURCE_DENIED","来源视图元数据不能是链接")
        fingerprint=digest([s["descriptor"],s["nativePath"],s["cacheEpoch"]])
        if marker.is_file():
            try:
                if json.loads(marker.read_text(encoding="utf-8")).get("source")==fingerprint:return False
            except (OSError,ValueError):pass
        prepared=None
        try:
            with GDAL_WORK.job("interactive",s["owner"],wait=12) as signal:
                prepared=layer_sources.prepare({"path":s["descriptor"],"accountKey":layer_sources.account_key(s["principal"])},cancel=signal)
            require(prepared.get("kind")=="vector","SOURCE_DENIED","原来源没有返回要素或属性记录")
            with core.write_source(s["path"]):
                os.replace(prepared["path"],s["path"])
                core.clear_tile_cache(s["path"],s["layer"])
            marker.write_text(packed({"source":fingerprint,"schemaVersion":4}),encoding="utf-8")
            s["cacheDirty"]=False;return True
        except (ValueError,OSError) as exc:
            if isinstance(exc,EditError):raise
            raise EditError("VIEW_REFRESH_FAILED","原来源视图刷新失败，请检查连接与坐标系；原库写回状态以编辑会话为准") from None
        finally:
            if prepared:layer_sources.discard(prepared)
    def refresh_source(self,s,payload,*,catalogs=None,timing=None):
        token=payload.get("token");path,name=core.lookup(s["owner"],token)
        require(os.path.normcase(path) in {os.path.normcase(p) for p in s.get("viewPaths",{s["path"]})} and name==s["layer"],"SOURCE_DENIED","视图来源与编辑会话不一致",403)
        if s.get("descriptor"):self._refresh_remote_cache({**s,"path":path})
        share_catalog=catalogs is not None and not s.get("descriptor") and s["info"].get("driver")=="OpenFileGDB"
        key=os.path.normcase(path)
        catalog=catalogs.get(key) if share_catalog else None
        if catalog is None:
            _add_timing(timing,"catalogReads",1)
            with _measured(timing,"catalogMs"):
                with GDAL_WORK.job("interactive",s["owner"],wait=12):catalog=core.call("layers",path=path)
            if share_catalog:catalogs[key]=catalog
        item=next((v for v in catalog.get("layers",[]) if v["name"]==name),None);require(item,"LAYER_UNAVAILABLE","保存后的源图层不可用",409)
        new=uuid.uuid4().hex
        with core.REGISTRY_LOCK:
            style=copy.deepcopy(core.STYLE_TOKENS.get((s["owner"],token)))
            core.SOURCES[(s["owner"],new)]=(path,name)
            if style is not None:core.STYLE_TOKENS[(s["owner"],new)]=style
        return {"ok":True,"id":new,"tileTemplate":"/api/gis-v2/tiles/"+new+"/{z}/{x}/{y}.pbf","count":item.get("count"),"layer":item}
    @staticmethod
    def validate_finish_batch(payload):
        require(isinstance(payload,dict),"INVALID_PARAMETER","编辑请求必须是对象")
        document=safe_text(payload.get("documentId"))
        units=payload.get("units")
        require(isinstance(units,list) and units,"INVALID_PARAMETER","缺少待处理的编辑会话")
        ids=set()
        for item in units:
            require(isinstance(item,dict),"INVALID_PARAMETER","编辑会话参数无效")
            sid=safe_text(item.get("sessionId"))
            require(sid not in ids,"INVALID_PARAMETER","编辑会话标识重复")
            require(type(item.get("revision")) is int,"REVISION_REQUIRED","编辑写请求必须携带状态版本",409)
            require(all(type(item.get(key,True)) is bool for key in ("save","close")),
                    "INVALID_PARAMETER","编辑操作标识无效")
            if "fieldChange" in item:
                require(len(units)==1 and item.get("save") is True and item.get("close") is False and
                        isinstance(item["fieldChange"],dict),"INVALID_PARAMETER","字段结构变更需要单独保存一个图层")
            if "fieldChanges" in item:
                changes=item["fieldChanges"]
                require(len(units)==1 and item.get("save") is True and item.get("close") is False and
                        "fieldChange" not in item and isinstance(changes,list) and changes and
                        all(isinstance(change,dict) for change in changes),
                        "INVALID_PARAMETER","字段草稿需要单独保存一个图层")
            tokens=item.get("tokens",[])
            require(isinstance(tokens,list),"INVALID_PARAMETER","图层显示引用无效")
            for token in tokens:safe_text(token,128)
            ids.add(sid)
        require(type(payload.get("discard",False)) is bool,"INVALID_PARAMETER","草稿处理方式无效")
        return document
    @staticmethod
    def _batch_issue(error):
        if isinstance(error,EditError):return {"ok":False,"code":error.code,"error":error.message,"details":error.details}
        if isinstance(error,(GdalBusy,GdalCancelled,GdalAborted)):
            return {"ok":False,"code":"EDIT_SERVICE_BUSY","error":"编辑服务暂不可用，请核对草稿状态后重试"}
        return {"ok":False,"code":"EDIT_SERVICE_FAILED","error":"编辑操作未获确认，请核对会话与草稿"}
    def _close_selected(self,targets,outcomes,discard):
        groups={}
        for session,item in targets:
            result=outcomes[session["id"]]
            if not result["ok"]:continue
            if not item.get("close",True):
                result["detached"]=True
                continue
            groups.setdefault(session["workspace"],[]).append((session,item))
        for pending in groups.values():
            leader=pending[0][0]
            units=[{"sessionId":s["id"],"revision":outcomes[s["id"]].get("commit",{}).get("session",{}).get("revision",item["revision"])}
                   for s,item in pending]
            try:
                response=self._native(leader,"close_batch",units=units,discard=discard)
            except (EditError,GdalBusy,GdalCancelled,GdalAborted,OSError,ValueError) as error:
                for s,_ in pending:outcomes[s["id"]].update(self._batch_issue(error))
                continue
            confirmed={item["sessionId"]:item for item in response["items"]}
            for session,_ in pending:
                sid=session["id"]
                item=confirmed.get(sid,{"ok":False,"code":"EDIT_PROTOCOL","error":"编辑核心未确认关闭会话"})
                # The pinned workspace can have committed an earlier close before
                # its response was lost. Only reconcile a lease validated above.
                if item.get("closed") or item.get("code")=="SESSION_NOT_FOUND":
                    self.sessions.pop(sid,None);self.leases.pop(session["leaseKey"],None)
                    self._discard_prepared_table(session)
                    outcomes[sid]["closed"]=True
                else:
                    outcomes[sid].update(item)
    def finish_batch(self,owner,principal,payload,kind,on_progress=None):
        started=time.perf_counter()
        timing={}
        require(owner and principal,"UNAUTHENTICATED","请先登录",401)
        self.validate_finish_batch(payload)
        require(kind in {"edit_save","edit_close","edit_save_end"},"INVALID_PARAMETER","未知编辑任务")
        require(kind=="edit_save" or not any("fieldChange" in item or "fieldChanges" in item for item in payload["units"]),
                "INVALID_PARAMETER","字段结构变更只能用保存任务提交")
        require(kind=="edit_close" or not payload.get("discard"),"INVALID_PARAMETER","保存任务不能放弃草稿")
        if "fieldChanges" in payload["units"][0]:
            return self._save_field_changes(owner,principal,payload["units"][0],on_progress)
        units=payload["units"];outcomes={item["sessionId"]:{"sessionId":item["sessionId"],"ok":True} for item in units}
        saving=[item for item in units if kind!="edit_close" and item.get("save",True)]
        steps=max(1,2*len(saving)+(kind!="edit_save"))
        def progress(completed,message):
            if on_progress:on_progress({"completed":completed,"total":steps,"message":message})
        expected_errors=(EditError,GdalBusy,GdalCancelled,GdalAborted,OSError,ValueError)
        with self.lock:
            timing["serviceLockMs"]=_elapsed(started)
            targets=[]
            for item in units:
                sid=item["sessionId"]
                try:
                    session=self._get_session(owner,sid)
                    require(session["principal"]==principal,"SOURCE_DENIED","编辑会话不属于当前账号",403)
                    targets.append((session,item))
                except EditError as error:outcomes[sid].update(self._batch_issue(error))
            plans={}
            preflight=time.perf_counter()
            for index,item in enumerate(saving,1):
                sid=item["sessionId"]
                if outcomes[sid]["ok"]:
                    try:plans[sid]=self.dispatch(owner,principal,"/api/edit/plan",item)["plan"]
                    except expected_errors as error:outcomes[sid].update(self._batch_issue(error))
                progress(index,f"已检查 {index} / {len(saving)} 个待保存来源")
            timing["preflightMs"]=_elapsed(preflight)
            if len(plans)!=len(saving):
                for sid in plans:outcomes[sid].update(ok=False,code="SAVE_PREFLIGHT_FAILED",error="有来源未通过保存前检查，本次写入未开始")
            else:
                sources={session["id"]:session["leaseKey"][0] for session,_ in targets}
                sessions={session["id"]:session for session,_ in targets}
                gdb_groups={}
                for item in saving:
                    sid=item["sessionId"]
                    session=sessions[sid]
                    if session["info"].get("driver")=="OpenFileGDB" and not session.get("descriptor"):
                        gdb_groups.setdefault(sources[sid],[]).append(item)
                completed=set()
                blocked=set()
                for item in saving:
                    sid=item["sessionId"];source=sources[sid]
                    if sid in completed:
                        continue
                    group=gdb_groups.get(source,[item])
                    ids=[member["sessionId"] for member in group]
                    payloads=[{"sessionId":member["sessionId"],"revision":member["revision"],
                               "commitId":plans[member["sessionId"]]["commitId"],"planHash":plans[member["sessionId"]]["planHash"]}
                              for member in group]
                    message=(f"正在保存同一个 FileGDB 中的 {len(group)} 个图层或表" if len(group)>1
                             else f"正在保存第 {len(completed)+1} / {len(saving)} 个来源")
                    progress(len(saving)+len(completed),message)
                    committing=time.perf_counter()
                    try:
                        require(source not in blocked,"SAVE_SOURCE_BLOCKED","同一数据源的上一次写入未确认，请处理后重试")
                        if len(group)==1:
                            commits=[self.dispatch(owner,principal,"/api/edit/execute",payloads[0])]
                        else:
                            result=self._native(sessions[sid],"execute_gdb",publish_path=sessions[sid]["path"],
                                                publish_layers={sessions[key]["layer"] for key in ids},
                                                stage_sessions=[sessions[key] for key in ids],units=payloads)
                            commits=result["items"]
                            require([commit["session"]["id"] for commit in commits]==ids,
                                    "EDIT_PROTOCOL","同库保存回执不完整，请先核对当前状态")
                        for key,commit in zip(ids,commits):
                            if commit.get("durability")=="COMMITTED":
                                if sessions[key].get("editRuntime"):commit["session"]["editRuntime"]=sessions[key]["editRuntime"]
                                outcomes[key]["commit"]=commit
                            else:outcomes[key].update(ok=False,code="COMMIT_UNKNOWN",error=commit.get("message") or "源事务回执尚未确认")
                    except expected_errors as error:
                        failure=self._batch_issue(error)
                        if len(group)>1 and failure["code"]=="SOURCE_CONFLICT":
                            failure.update(code="BATCH_SOURCE_CONFLICT",
                                           error="同库数据在保存期间变化，整组草稿保留；再次保存会逐层核对冲突")
                        for key in ids:outcomes[key].update(failure)
                    finally:
                        metric="fileGdbCommitMs" if source in gdb_groups else "otherCommitMs"
                        _add_timing(timing,metric,_elapsed(committing))
                    if any(not outcomes[key]["ok"] for key in ids):blocked.add(source)
                    completed.update(ids)
                    progress(len(saving)+len(completed),f"已处理 {len(completed)} / {len(saving)} 个待保存来源")
            if saving:
                timing["commitPhaseEndMs"]=_elapsed(started)
                if all("commit" in outcomes[item["sessionId"]] for item in saving):
                    timing["sourceConfirmedMs"]=timing["commitPhaseEndMs"]
                progress(2*len(saving),"正在同步已保存来源的显示")
                catalogs={}
                with _measured(timing,"displayMs"):
                    for session,item in targets:
                        outcome=outcomes[session["id"]]
                        if not outcome.get("commit"):continue
                        tokens=dict.fromkeys(item.get("tokens",[]))
                        if kind=="edit_save_end" and item.get("close",True) and session.get("descriptor") and not tokens:
                            try:self._refresh_remote_cache(session)
                            except expected_errors:outcome["viewWarning"]=True
                        if tokens:outcome["registrations"]={}
                        for token in tokens:
                            try:
                                outcome["registrations"][token]=self.refresh_source(
                                    session,{"token":token},catalogs=catalogs,timing=timing)
                            except expected_errors:outcome["viewWarning"]=True
            if kind!="edit_save":
                progress(2*len(saving),"正在批量结束编辑")
                with _measured(timing,"closeMs"):
                    self._close_selected(targets,outcomes,payload.get("discard",False))
        results=list(outcomes.values())
        timing["serviceMs"]=_elapsed(started)
        return {"ok":True,"items":results,"completed":len(results),"total":len(results),
                "saved":sum("commit" in item for item in results),
                "closed":sum(bool(item.get("closed") or item.get("detached")) for item in results),
                "failed":sum(not item["ok"] for item in results),"timingMs":timing}

    def _save_field_changes(self,owner,principal,unit,on_progress):
        changes=unit["fieldChanges"]
        sid=unit["sessionId"]
        revision=unit["revision"]
        outcome={"sessionId":sid,"ok":True,"fieldsSaved":0}
        expected_errors=(EditError,GdalBusy,GdalCancelled,GdalAborted,OSError,ValueError)
        with self.lock:
            for index,change in enumerate(changes):
                if on_progress:
                    on_progress({"completed":index,"total":len(changes),"message":f"正在保存第 {index+1} / {len(changes)} 项字段变更"})
                base={"sessionId":sid,"revision":revision}
                try:
                    planned=self.dispatch(owner,principal,"/api/edit/plan",{**base,"fieldChange":change})["plan"]
                    commit=self.dispatch(owner,principal,"/api/edit/execute",
                        {**base,"commitId":planned["commitId"],"planHash":planned["planHash"]})
                    require(commit.get("durability")=="COMMITTED" and commit.get("schemaChanged"),
                            "COMMIT_UNKNOWN","尚未取得字段写回确认",409)
                except expected_errors as error:
                    outcome.update(self._batch_issue(error))
                    break
                revision=commit["session"]["revision"]
                outcome["commit"]=commit
                outcome["fieldsSaved"]+=1
            if outcome["fieldsSaved"]:
                session=self._get_session(owner,sid)
                outcome["registrations"]={}
                for token in dict.fromkeys(unit.get("tokens",[])):
                    try:
                        outcome["registrations"][token]=self.refresh_source(session,{"token":token})
                    except expected_errors:
                        outcome["viewWarning"]=True
            if on_progress and outcome["ok"]:
                on_progress({"completed":len(changes),"total":len(changes),"message":"字段变更已写入来源"})
        return {"ok":True,"items":[outcome],"completed":1,"total":1,
                "saved":int(bool(outcome["fieldsSaved"])),"closed":0,"failed":int(not outcome["ok"]),"timingMs":{}}
    def replace_text(self, owner, principal, payload):
        """Find-and-replace attribute values in an active edit session as one undoable EditCore command."""
        import attribute_table_ops
        require(owner and principal, "UNAUTHENTICATED", "请先登录", 401)
        require(isinstance(payload, dict), "INVALID_PARAMETER", "替换请求必须是对象")
        s = self._get_session(owner, safe_text(payload.get("sessionId")))
        require(s["principal"] == principal, "SOURCE_DENIED", "编辑会话不属于当前账号", 403)
        revision = payload.get("revision")
        require(type(revision) is int, "REVISION_REQUIRED", "编辑写请求必须携带状态版本", 409)
        require(s["info"].get("canUpdate") is not False, "CAPABILITY_DENIED", "当前编辑图层不支持修改属性", 403)
        field_name = payload.get("field")
        require(isinstance(field_name, str) and 0 < len(field_name) <= 250, "INVALID_PARAMETER", "请选择待替换的具体字段")
        field_schema = next((f for f in (s["info"].get("schema") or ()) if f.get("name") == field_name), None)
        require(field_schema is not None, "FIELD_MISSING", f"字段“{field_name}”不存在")
        require(not field_schema.get("readonly"), "FIELD_READONLY", f"字段“{field_name}”为只读字段，不能替换")
        find_text = str(payload.get("findText") or "")
        require(bool(find_text.strip()) and len(find_text) <= 500 and "\x00" not in find_text, "INVALID_PARAMETER", "请输入有效的查找内容")
        replace_val = str(payload.get("replaceText") or "")
        require(len(replace_val) <= 2000 and "\x00" not in replace_val, "INVALID_PARAMETER", "替换文本包含非法字符或过长")
        match_mode = str(payload.get("matchMode") or "contains")
        require(match_mode in ("contains", "whole", "starts_with", "ends_with"), "INVALID_PARAMETER", "不支持的匹配模式")
        match_case = bool(payload.get("matchCase"))
        selected_fids = self._selection_fids(payload) if payload.get("fids") is not None else None
        single_fid = None
        if payload.get("singleFid") is not None:
            single_list = self._selection_fids({"fids": [payload.get("singleFid")]})
            single_fid = single_list[0] if single_list else None
        try:
            matched_fids, values_by_fid = attribute_table_ops.compute_replace_values(
                owner,
                principal,
                s,
                revision,
                field_schema,
                find_text=find_text.strip(),
                replace_text_value=replace_val,
                match_mode=match_mode,
                match_case=match_case,
                selected_fids=selected_fids,
                single_fid=single_fid,
            )
        except ValueError as exc:
            raise EditError("VALIDATION_FAILED", str(exc), 400) from None
        if not matched_fids:
            return {"ok": True, "replacedCount": 0, "unchanged": True, "changedFids": [], "session": self._summary(s)}
        cmd_id = payload.get("commandId") or uuid.uuid4().hex
        result = self._native(
            s,
            "command",
            operation="calculate",
            commandId=cmd_id,
            revision=revision,
            fids=matched_fids,
            valuesByFid=values_by_fid,
        )
        if result.get("session", {}).get("dirty"):
            self._prepare_changed_table(s, result)
        else:
            self._discard_prepared_table(s)
        snapshot = self._native(s, "snapshot", offset=0, limit=200)
        return {**result, "replacedCount": len(matched_fids), "snapshot": snapshot}

    def dispatch(self,owner,principal,path,payload):
        require(owner and principal,"UNAUTHENTICATED","请先登录",401)
        require(isinstance(payload,dict),"INVALID_PARAMETER","编辑请求必须是对象")
        if path=="/api/edit/recovery-status":return {"ok":True,**self.recover_owner(owner,principal)}
        if path=="/api/edit/open":return self.open(owner,principal,payload)
        if path=="/api/edit/open-batch":return self.open_batch(owner,principal,payload)
        if path=="/api/edit/close-batch":return self.finish_batch(owner,principal,payload,"edit_close")
        if path=="/api/edit/replace":return self.replace_text(owner,principal,payload)
        s=self._get_session(owner,payload.get("sessionId"))
        require(s["principal"]==principal,"SOURCE_DENIED","编辑会话不属于当前账号",403)
        route=path.rsplit("/",1)[-1]
        mapping={"snapshot":"snapshot","page":"page","records":"records","command":"command","undo":"undo","redo":"redo","plan":"plan","execute":"execute","commit-status":"status","close":"close","resolve":"resolve","vertices-window":"vertex_window","overlay":"overlay","conflicts":"conflicts"}
        if route=="refresh-source":return self.refresh_source(s,payload)
        require(route in mapping,"CAPABILITY_DENIED","此编辑接口尚未接入C++核心")
        if route in {"command","undo","redo","plan","execute","close","resolve"}:
            require(type(payload.get("revision")) is int,"REVISION_REQUIRED","编辑写请求必须携带状态版本",409)
        data={k:v for k,v in payload.items() if k not in {"sessionId","workspace","owner","principal","schemaVersion","requestId","cmd","path","layer","unitId","cancelFile","provider","native_operation","descriptor","nativePath","nativeLayer","viewPaths","leaseKey","publishGate","publish_path","publish_layers","on_open_progress","open_timing","stageSeeds","stage_sessions","selection_cancel"}}
        if route=="command" and data.get("operation")=="calculate":
            import attribute_table_ops
            require(s["info"].get("canUpdate"),"CAPABILITY_DENIED","此来源不支持修改属性")
            expr=Expression(data.get("expression"));field=data.get("field")
            require(any(f["name"]==field and not f.get("readonly") for f in s["info"]["schema"]),"FIELD_READONLY","目标字段不可编辑")
            ids=self._selection_fids(data)
            require(ids or ids is None and data.get("scope")=="all","INVALID_SELECTION","请选择记录")
            preview_only=data.get("previewOnly") is True
            count_hint=s["info"].get("count")
            over_limit=(ids is not None and len(ids)>50000) or (ids is None and isinstance(count_hint,(int,float)) and not isinstance(count_hint,bool) and count_hint>50000)
            if not preview_only and over_limit:
                raise EditError("CALC_LIMIT","单次字段计算最多处理 50,000 条记录，请分批选择后再计算")
            referenced=expr.referenced_fields()
            read_fields=None if referenced is None else list(dict.fromkeys([*referenced, field] if isinstance(field,str) else list(referenced)))
            target={"mode":"session","session":s,"revision":data["revision"],"path":s["path"],"layer":s["layer"]}
            deltas=attribute_table_ops._source_deltas(target)
            values={};preview=[]
            with GDAL_WORK.job("interactive",owner,wait=20) as cancel:
                rows=attribute_table_ops._iter_target_rows(target,fields=read_fields,selected_fids=ids,deltas=deltas,cancel=cancel,strict_eof=True)
                try:
                    for row_idx,(fid,props) in enumerate(rows,1):
                        if row_idx>50000:
                            raise EditError("CALC_LIMIT","单次字段计算最多处理 50,000 条记录，请分批选择后再计算")
                        value=expr.run(props,fid=fid,rownum=row_idx)
                        values[fid]={field:value}
                        if len(preview)<100:preview.append({"fid":fid,"before":props.get(field),"after":value})
                        if preview_only and ids is None and row_idx==100:break
                finally:
                    rows.close()
            require(values,"INVALID_SELECTION","没有可计算的记录")
            require(ids is None or len(ids)==len(values),"FEATURE_MISSING","部分选中记录已失效，请刷新选中集")
            data["fids"]=list(values)
            data["valuesByFid"]=values
            result=self._native(s,mapping[route],**data)
            if preview_only:result.update(preview=preview,count=len(values))
            elif result.get("session",{}).get("dirty"):self._prepare_changed_table(s,result)
            else:self._discard_prepared_table(s)
            return result
        if route=="command" and data.get("operation")=="calculate_geometry":
            import attribute_table_ops
            try:
                geom_res=attribute_table_ops.compute_geometry_values(owner,s,data["revision"],data)
            except EditError:
                raise
            except ValueError as exc:
                raise EditError("VALIDATION_FAILED",str(exc),400) from None
            fids=geom_res["fids"]
            if data.get("previewOnly"):
                return {
                    "ok":True,"revision":payload.get("revision"),
                    "preview":geom_res["preview"],"count":geom_res["count"],
                    "skipped":geom_res["skipped"],
                }
            require(fids,"INVALID_SELECTION","所选记录没有可用于几何计算的要素")
            native_payload={
                "operation":"calculate",
                "commandId":data.get("commandId") or uuid.uuid4().hex,
                "revision":payload.get("revision"),
                "fids":fids,
                "field":data.get("field"),
                "valuesByFid":geom_res["valuesByFid"],
            }
            result=self._native(s,"command",**native_payload)
            if result.get("session",{}).get("dirty"):self._prepare_changed_table(s,result)
            else:self._discard_prepared_table(s)
            result["calculatedCount"]=len(fids)
            result["skippedCount"]=geom_res["skipped"]
            return result
        if route=="plan":data["commitId"]=uuid.uuid4().hex
        gdb=s["info"].get("driver")=="OpenFileGDB" and not s.get("descriptor")
        if route in {"execute","commit-status"} and gdb:
            result=self._native(s,mapping[route],publish_path=s["path"],stage_sessions=[s] if route=="execute" else None,**data)
        elif route=="execute":
            with core.write_source(s["path"]):result=self._native(s,mapping[route],**data)
        else:result=self._native(s,mapping[route],**data)
        if route in {"command","undo","redo"} and not data.get("previewOnly"):
            if result.get("session",{}).get("dirty"):self._prepare_changed_table(s,result)
            else:self._discard_prepared_table(s)
        if route in {"execute","commit-status"} and result.get("durability")=="COMMITTED" and s.get("descriptor"):
            s["cacheDirty"]=True;s["cacheEpoch"]=uuid.uuid4().hex
        if result.get("schemaChanged"):
            s["info"]=result["session"]["info"]
        if route=="close":
            with self.lock:self.sessions.pop(s["id"],None);self.leases.pop(s.get("leaseKey",(os.path.normcase(s["path"]),s["layer"])),None)
            self._discard_prepared_table(s)
        return result
EDITOR=EditorService()
