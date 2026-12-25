"""GeoWorkspaceStudio standalone MCP Server, Risk Approval Gate, Audit Recorder & Dev Subagent Review."""
from __future__ import annotations

import hmac
import json
import secrets
import threading
import time
import uuid
from pathlib import Path

import dev_mode_auth
import gw_data_manager
import mcp_optimizer

PROTOCOL_VERSION = "2025-03-26"
SUPPORTED_PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26")
SERVER_INFO = {"name": "GeoWorkspaceStudio-MCP", "version": "2.6.9"}
AI_REVIEW_GUIDANCE = (
    "【强制独立评估提示】开发自检中的分析与改进意见仅作参考，接入的 AI 拿到后必须结合真实代码与架构"
    "独立判断该意见是否合理、优雅、有无冗余或更优解；最终修改一律由接入的 AI 执行。"
    "修复完成后必须由接入的 AI 重新验证并调用 gis_dev_verify_fix 提交复核结果，核验通过后才允许在面板消除该问题。"
)
SERVER_INSTRUCTIONS = (
    "【我是 GeoWorkspaceStudio (ZEROGIS) 软件专属 MCP —— 面向所有接入方（AI / Agent / Codex / Grok CLI / Harness / IDE / ChatGPT / 外部本机 MCP）的通用协议，动任何代码前必须先问我，拒绝盲写软件！】\n"
    "我是本软件特制的运行态大脑与规范权威（Software MCP）。无论你通过自带的本地文件/终端能力（如 Codex、Grok CLI、Harness、IDE Agent），还是通过 ChatGPT/Gemini 配合外部本机操作 MCP（如 ZEROScale 等），抑或独立接入本 MCP 工作，只要涉及本软件，都必须与我深度协同。\n"
    "▶ 我独有的 7 大软件专属能力（通用代码/终端工具与外部操作 MCP 均不具备，不要猜、直接问我）：\n"
    "  A. 运行态全局透视：gis_get_state / gis_list_commands —— 实时读取工程、图层、要素数、选中态、已开弹窗、编辑器、布局、视口范围与全部注册命令。\n"
    "  B. 避坑与思维黄金知识库：gis_kb_query / gis_kb_save —— 内置全站铁律与踩坑库（含动工前三省、证据优先、唯一真相源、四类必测边界、局部放大实测）。\n"
    "  C. 架构与规范 Skill 中心：gis_skill_list / gis_skill_read —— 提供 UI 美学、GIS 引擎、插件 SDK/蓝图、4D 自检、开源合规与 MCP 协议等权威规范。\n"
    "  D. 真机界面/画布操控与加速配方：gis_dialog_action（支持 inspect/batch/wait_for）、gis_canvas_action（支持缩放至 Zoom 15–17 看微米细节）、gis_run_command、gis_recipe_list/run。\n"
    "  E. 创造模式插件沙箱：gis_plugin_plan / scaffold / write_file / validate / reload / fork —— 零触碰内核、隔离依赖安全开发外置插件。\n"
    "  F. 4D 主动自检与缺陷闭环：gis_dev_ui_audit / gis_dev_list_issues / gis_dev_report_issue / gis_dev_verify_fix。\n"
    "  G. 会话控制与常驻隧道：gis_session_control（status 能力清单、reload_ui 热刷前端、relogin_remembered 安全重登、重启续接）。\n"
    "  H. 本地研发 Agent（零模型高层入口，优先调用）：gis_agent_prepare_context（1 次调用打包运行态+KB+Skill+日志简报）、gis_agent_deliver_and_verify（改码后自动语法门禁+同步 release+智能热刷/签重启令牌+4D 体检+脱敏飞轮沉淀）。\n"
    "▶ 通用接入两步极速 Agent 契约（优先走本地研发 Agent，省掉 5 次手工探测往返）：\n"
    "  0. 【动代码前 1 步开单 · 严禁盲写】：优先直接调用 gis_agent_prepare_context(module=..., intent=...)，1 次调用打包运行态真相、ai_thinking_discipline 与目标模块 golden_kb、推荐 Skill、挂起自检缺陷与日志分诊（替代手工连调 5 个探测工具）。\n"
    "  1. 【按边界精准动工】：拿齐上下文简报后，通过本地编辑/终端能力或外部操作 MCP 精准修改内核源码（外置插件优先直接调用本 MCP 的 gis_plugin_* 沙箱）。\n"
    "  2. 【1 步智能交付 + 黄金库自动进化】：改完代码后直接调用 gis_agent_deliver_and_verify(mode='sync_and_verify', kbContribution={module,title,rule,scope:'golden'|'local'})，自动完成语法与契约门禁、LKG 自动快照、同步 release\\、前端 reload_ui 热刷或后端重启令牌、4D UI 审计，并双写同步 golden_kb.json 与即时刷新 kb_ranker 微型模型！\n"
    "【模式与执行节奏策略】\n"
    "1. 开发模式 + 演示节奏（dev + demo）：先结合用户交流提前制定清晰细致的步骤清单，流畅演示关键过程；"
    "对机械重复的点击/填表可合并使用 gis_dialog_action(action='batch') 减少云端卡顿。\n"
    "2. 开发模式 + 极速执行（dev + fast）：提前制定极速任务，优先使用结构化命令直达（gis_run_command / gis_add_local_data）"
    "与批量流水线（gis_dialog_action action='batch'）高效推进。\n"
    "3. 开发模式 + 优化节奏（dev + optimize，仅开发模式可用）：开工前先调 gis_kb_query 查避坑知识库，再执行至少两轮事前多维度推演（目标拆解->能力满足度->UI通顺度->操作手感->异常与大数据边界->遗漏项，直至无新盲区）后才开工；排查任何大问题或状态切换必须一次性覆盖「正向A->B、反向B->A及副作用、冷启动初态、跨端同帧联动、快速切换防竞态」五项闭环，严禁单点修补等用户逐条追问；执行中边用边检，发现问题立即 gis_dev_report_issue 记账并按当前 autoFixPolicy 决定是否顺手修复；凡修改 server/ 后端接口必须同步 release\\ 并重启真实工作站后实测核验。\n"
    "4. 用户模式（user）：目标唯一——怎么快速准确满足用户需求怎么来，优先结构化直达与 batch 批处理，避免冗余探测往返。\n"
    "【开发自检全维度审查与闭环门禁】\n"
    "5. 在开发模式下使用软件时，须从多维度主动评估：功能缺陷、交互顺手度、速度与效率、使用能力与效果、是否冗余、是否合理优雅；"
    "凡值得改进的问题，必须附带完整「分析（rootCause）」与「改进意见（proposal）」调用 gis_dev_report_issue 写入持久化开发自检。\n"
    "6. 开发自检遵循三级自修策略（autoFixPolicy）：approved_only 仅修手动批准项；ai_verified 允许 AI 登记后自判修复并停在已复核待消除；full_auto 复核通过后自动归档（红区安全项始终强制人工裁决）；"
    "拿到意见后先独立判断合理性再执行最终修改，改完后必须重新验证并调用 gis_dev_verify_fix 给出复核结论，通过后才允许消除。\n"
    "7. 避坑与加速知识库（严格分层，禁止盲目写库）：修改代码或深度优化前先调 gis_kb_query 查黄金库与本机库；"
    "仅当提炼出长期可复用经验时才主动调 gis_kb_save，并必须显式指定 scope："
    "(a) scope='golden'（统一黄金库，随软件发包全员共享）= 产品通用架构铁律、全站 UI 硬性规范、通用 GIS 内核避坑与热路径；"
    "(b) scope='local'（本机演化库，仅本机生效）= 本机环境特征、个人工作流偏好、仅本机安装的定制外置插件专属业务避坑，或待观察的临时候选经验；"
    "(c) 一次性已修缺陷工单（如某文件有 N 处待改）与黄金库已覆盖内容严禁写入知识库。\n"
    "8. 调用写操作或界面交互时，建议传入简明中文 activityTitle（做了什么）与 purpose（目的），便于用户看懂 AI 操作记录器。\n"
    "【UI 质量与状态标识硬性指标（所有接入 AI 与直改代码 AI 必须遵守）】\n"
    "9. 状态标识红线：已实现的功能严禁显示任何状态标签（禁用 可用/已接入/预研/待移植/试/下拉），仅真正未实现的功能允许显示唯一标识「待开发」（status=placeholder）；完成功能后必须同步将 manifest.json 状态升级为 ready，严禁状态与真实实现不符。\n"
    "10. 零原生黄底 Tooltip 红线：严禁使用浏览器原生 title 属性充当功能简介；全站与插件统一使用 GWTooltip（data-gw-tip-title / data-gw-tip-desc / window.GWTooltip.register）呈现日/夜间双主题详尽 GIS 功能简介卡。\n"
    "【零记忆外接 AI 通用 4 阶段切片闭环与 3 角色多子进程契约（强制遵循）】\n"
    "11. 严禁通过外部工具一次性盲改大量文件再重启碰运气！开发新功能或跨模块改造必须按 4 阶段切片推进："
    "① 先调 gis_agent_prepare_context 拿开工契约，并调 gis_dev_plan(action='create') 登记真实数据 Schema、UI 形态与原子切片；"
    "② 前端/插件先出可交互空壳，调 reload_ui / gis_plugin_reload 免重启热刷新并调 capture_visual 看图演示纠偏；"
    "③ 每完成 1 个原子切片就在真机回放并调 gis_dev_plan(action='advance') 留痕；"
    "④ 交付前必跑 gis_ui_gate_run（Edge+Playwright+pixelmatch+axe-core）与 gis_agent_deliver_and_verify(mode='sync_and_verify')，通过 CSS 令牌、视觉凭证、4D 零高危门禁并签发哈希签章。\n"
    "12. 3 角色多子进程协同：若宿主支持 Subagent，涉及 >=3 文件或未知方向功能时，主控（Builder，独占 GUI 写/点击租约）应并行派发只读调研子进程（Explorer）探明源码与真数据，并在交付前派发不改代码的独立视觉/回归验收子进程（Verifier）；若宿主不支持 Subagent，则由软件内置无头进程 gis_ui_gate_run 自动充当客观裁判。"
)
TOKEN_FILE = gw_data_manager.GW_DATA_ROOT / ".mcp_token"

APPROVAL_TIMEOUT_SEC = 120.0
BRIDGE_TIMEOUT_SEC = 45.0
CLIENT_ONLINE_WINDOW_SEC = 120.0

# Hardcoded GIS command risk classification (never trusted from AI)
L3_KEYWORDS = ("delete", "clear", "purge", "drop", "truncate", "remove", "overwrite", "destroy")
L2_KEYWORDS = (
    "edit", "save", "export", "create", "import", "write", "update", "merge", "split",
    "clip", "buffer", "overlay", "intersect", "union", "erase", "dissolve", "extract",
    "calculate", "field", "rename", "paste", "cut", "rotate", "scale", "move", "reshape",
    "vct", "convert", "project", "database", "commit", "apply",
)
L0_COMMANDS = {
    "fit", "zoomin", "zoomout", "navpan", "identify", "query", "quality", "engine",
    "measure", "select", "selectbox", "selectpolygon", "selectattr", "selectloc",
    "clearselect", "swipe", "compare", "symbolLibrary", "layerOverview",
    "adddata", "file", "backstage", "newproject", "openproject", "projectoptions",
    "backstage:recent", "backstage:new", "backstage:open", "backstage:options",
    "gw.ai-notepad.status",
}
L1_AUTO_COMMANDS = {
    "gw.ai-notepad.open",
    "gw.ai-notepad.close",
    "gw.ai-notepad.write",
    "gw.ai-notepad.clear",
}

_LOCK = threading.RLock()
_MCP_TOKEN = ""
_DEMO_PACING = "demo"  # "demo" (400ms visual highlight) | "fast" (0ms) | "optimize" (dev only)
_USER_PACING = "demo"  # 用户模式持久化执行节奏
_DEV_PACING = "demo"   # 开发模式持久化执行节奏
_PACING_LOADED = False
_SESSION_READ_SKILLS: set[str] = set()
_SESSION_KB_QUERIED = False
_REQUIRED_PLUGIN_SKILLS = ("gw-plugin-architect", "gw-ui-craft")
_SENSITIVE_KEY_TOKENS = ("password", "passwd", "pwd", "secret", "token", "authorization", "apikey", "api_key", "credential")


def _is_sensitive_key(key: str) -> bool:
    low = str(key or "").strip().lower()
    return any(tok in low for tok in _SENSITIVE_KEY_TOKENS)


def _redact_sensitive_obj(obj, depth: int = 0):
    if depth > 6:
        return obj
    if isinstance(obj, dict):
        out = {}
        label_hint = str(obj.get("label") or obj.get("selector") or obj.get("ref") or "").lower()
        looks_pwd_field = any(k in label_hint for k in ("password", "passwd", "pwd", "密码", "口令", "secret", "token"))
        for k, v in obj.items():
            if _is_sensitive_key(k) or (k == "value" and looks_pwd_field and isinstance(v, str) and v):
                out[k] = "***REDACTED***"
            else:
                out[k] = _redact_sensitive_obj(v, depth + 1)
        return out
    if isinstance(obj, list):
        return [_redact_sensitive_obj(item, depth + 1) for item in obj]
    return obj


def _check_plugin_preflight(require_plan_for: str = "") -> dict | None:
    with _LOCK:
        missing_skills = [s for s in _REQUIRED_PLUGIN_SKILLS if s not in _SESSION_READ_SKILLS]
        kb_ok = bool(_SESSION_KB_QUERIED)
    missing_steps = []
    if missing_skills:
        missing_steps.append(f"调用 gis_skill_read 读取必备规范：{', '.join(missing_skills)}")
    if not kb_ok:
        missing_steps.append("调用 gis_kb_query 查询避坑与加速知识库")
    if require_plan_for:
        try:
            import plugin_creator
            plan_file = plugin_creator._PLANS_DIR / f"{require_plan_for}.json"
            if not plan_file.is_file():
                missing_steps.append(f"先调用 gis_plugin_plan(pluginId='{require_plan_for}', ...) 登记插件设计蓝图")
        except Exception:
            pass
    if missing_steps:
        return {
            "ok": False,
            "code": "PREFLIGHT_REQUIRED",
            "missingSkills": missing_skills,
            "kbQueried": kb_ok,
            "error": "前置规范门禁拦截：禁止盲做插件。请先完成以下前置步骤再继续：\n- " + "\n- ".join(missing_steps),
        }
    return None


_CLIENT_STATE = {
    "connected": False,
    "clientName": "",
    "clientVersion": "",
    "lastSeen": 0.0,
    "totalCalls": 0,
}
_LIVE_HTTP_PORT: int = 0
_SESSION_DELIVERY_PROOFS: dict = {
    "visualProofs": [],
    "uiGateResult": None,
    "stageCheckpoints": [],
}


def _resolve_live_http_port() -> int:
    if _LIVE_HTTP_PORT:
        return int(_LIVE_HTTP_PORT)
    try:
        import sys as _sys
        _m = _sys.modules.get("main") or _sys.modules.get("__main__")
        p = int(getattr(_m, "PORT", 0) or 0)
        if p > 0:
            return p
    except Exception:
        pass
    return int(os.environ.get("GW_PORT") or 51697)


def _copy_session_proofs() -> dict:
    with _LOCK:
        return {
            "visualProofs": list(_SESSION_DELIVERY_PROOFS.get("visualProofs") or []),
            "uiGateResult": dict(_SESSION_DELIVERY_PROOFS["uiGateResult"]) if isinstance(_SESSION_DELIVERY_PROOFS.get("uiGateResult"), dict) else None,
            "stageCheckpoints": list(_SESSION_DELIVERY_PROOFS.get("stageCheckpoints") or []),
        }
_UI_SNAPSHOT: dict = {"updatedAt": 0, "document": None, "layers": [], "dialogs": [], "recentErrors": []}

# Approval gate storage: id -> {record, event, decision, reason}
_APPROVALS: dict[str, dict] = {}
# Bridge command queue for frontend execution: id -> {job, event, result}
_BRIDGE_QUEUE: list[dict] = []
_BRIDGE_PENDING: dict[str, dict] = {}
_BRIDGE_WAKE = threading.Event()
_BRIDGE_WAITERS = 0
# Audit trail (raw tool log) + Human-readable user activity recorder
_AUDIT_LOG: list[dict] = []
_USER_ACTIVITIES: list[dict] = []
_HTTP_TRACE: list[dict] = []
# Dev mode self-check issues & read-only subagent review queue (persisted to GW-Data/dev_audit/issues.json)
_DEV_ISSUES: dict[str, dict] = {}
_DEV_FINGERPRINTS: dict[str, str] = {}
_DEV_AI_AUTO_FIX = False
_DEV_AUTO_FIX_POLICY = "approved_only"  # "approved_only" (已批准) | "ai_verified" (已复核) | "full_auto" (全修复)
_VALID_AUTO_FIX_POLICIES = ("approved_only", "ai_verified", "full_auto")
_RED_ZONE_KEYWORDS = ("dpapi", "password", "口令", "鉴权", "信任圈", "trust_dir", "删除用户数据", "沙箱越界", "核心业务耦合")
_DEV_ISSUES_LOADED = False


def _load_or_create_token() -> str:
    global _MCP_TOKEN
    with _LOCK:
        if _MCP_TOKEN:
            return _MCP_TOKEN
        gw_data_manager.ensure_dirs()
        if TOKEN_FILE.exists():
            tok = TOKEN_FILE.read_text(encoding="utf-8").strip()
            if len(tok) >= 24:
                _MCP_TOKEN = tok
                return _MCP_TOKEN
        _MCP_TOKEN = "zg_mcp_" + secrets.token_urlsafe(28)
        TOKEN_FILE.write_text(_MCP_TOKEN, encoding="utf-8")
        return _MCP_TOKEN


def get_token() -> str:
    return _load_or_create_token()


def rotate_token() -> str:
    global _MCP_TOKEN
    with _LOCK:
        gw_data_manager.ensure_dirs()
        _MCP_TOKEN = "zg_mcp_" + secrets.token_urlsafe(28)
        TOKEN_FILE.write_text(_MCP_TOKEN, encoding="utf-8")
        _CLIENT_STATE["connected"] = False
        _CLIENT_STATE["lastSeen"] = 0.0
        return _MCP_TOKEN


def verify_bearer(auth_header: str) -> bool:
    raw = str(auth_header or "").strip()
    if raw.lower().startswith("bearer "):
        raw = raw[7:].strip()
    if not raw:
        return False
    return hmac.compare_digest(raw, _load_or_create_token())


def _pacing_store_path() -> Path:
    d = gw_data_manager.bucket_path("dev_audit")
    d.mkdir(parents=True, exist_ok=True)
    return d / "pacing.json"


def _save_pacing_locked() -> None:
    try:
        path = _pacing_store_path()
        payload = {
            "version": 1,
            "updatedAt": time.time(),
            "userPacing": _USER_PACING,
            "devPacing": _DEV_PACING,
            "activePacing": _DEMO_PACING,
        }
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def _ensure_pacing_loaded_locked(dev_active: bool | None = None) -> None:
    global _PACING_LOADED, _DEMO_PACING, _USER_PACING, _DEV_PACING
    if not _PACING_LOADED:
        _PACING_LOADED = True
        try:
            path = _pacing_store_path()
            if path.exists():
                raw = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    up = str(raw.get("userPacing") or "").strip().lower()
                    dp = str(raw.get("devPacing") or "").strip().lower()
                    if up in ("fast", "demo"):
                        _USER_PACING = up
                    if dp in ("fast", "demo", "optimize"):
                        _DEV_PACING = dp
        except Exception:
            pass
        is_dev = dev_mode_auth.any_dev_mode_active() if dev_active is None else bool(dev_active)
        _DEMO_PACING = _DEV_PACING if is_dev else _USER_PACING


def get_pacing(dev_active: bool | None = None) -> str:
    with _LOCK:
        _ensure_pacing_loaded_locked(dev_active=dev_active)
        return _DEMO_PACING


def set_pacing(mode: str, dev_active: bool | None = None) -> str:
    global _DEMO_PACING, _USER_PACING, _DEV_PACING
    raw = str(mode or "").strip().lower()
    is_dev = dev_mode_auth.any_dev_mode_active() if dev_active is None else bool(dev_active)
    if raw == "optimize":
        if not is_dev:
            raise ValueError("「优化」执行节奏仅在开发模式下可用")
        m = "optimize"
    elif raw == "fast":
        m = "fast"
    else:
        m = "demo"
    with _LOCK:
        _ensure_pacing_loaded_locked(dev_active=is_dev)
        _DEMO_PACING = m
        if is_dev:
            _DEV_PACING = m
        else:
            _USER_PACING = m
        _save_pacing_locked()
        return _DEMO_PACING


def fallback_optimize_pacing() -> None:
    global _DEMO_PACING
    with _LOCK:
        _ensure_pacing_loaded_locked(dev_active=False)
        _DEMO_PACING = _USER_PACING if _USER_PACING in ("fast", "demo") else "fast"
        _save_pacing_locked()


def restore_dev_pacing() -> str:
    global _DEMO_PACING
    with _LOCK:
        _ensure_pacing_loaded_locked(dev_active=True)
        _DEMO_PACING = _DEV_PACING if _DEV_PACING in ("fast", "demo", "optimize") else "demo"
        _save_pacing_locked()
        return _DEMO_PACING


def classify_command_risk(command_id: str, params: dict | None = None) -> tuple[str, str]:
    cid = str(command_id or "").strip().lower()
    p = params if isinstance(params, dict) else {}
    if cid in {c.lower() for c in L0_COMMANDS}:
        return "L0", "只读观测/导航命令"
    if cid in {c.lower() for c in L1_AUTO_COMMANDS}:
        return "L1", "AI 记事本窗口交互（免审批直通）"
    if any(k in cid for k in L3_KEYWORDS) or p.get("overwrite") is True or p.get("deleteAll") is True:
        return "L3", "高危不可逆/覆盖/删除操作，须逐条强确认"
    if any(k in cid for k in L2_KEYWORDS) or any(k in p for k in ("outputPath", "targetPath", "savePath", "edits", "features")):
        return "L2", "涉及数据/文件/工程变更，须人工同意放行"
    return "L1", "界面状态切换与临时交互"


def _record_audit(entry: dict) -> dict:
    with _LOCK:
        _AUDIT_LOG.insert(0, entry)
        if len(_AUDIT_LOG) > 300:
            del _AUDIT_LOG[300:]
    return entry


def record_http_trace(method: str, path: str, host: str, status: int, ua: str = "", rpc_method: str = "") -> None:
    safe_path = path
    tok = _MCP_TOKEN
    if tok and tok in safe_path:
        safe_path = safe_path.replace(tok, "<TOKEN>")
    with _LOCK:
        _HTTP_TRACE.insert(0, {
            "time": round(time.time(), 2),
            "method": method,
            "path": safe_path[:160],
            "host": host[:120],
            "status": status,
            "ua": ua[:120],
            "rpcMethod": rpc_method[:60],
        })
        if len(_HTTP_TRACE) > 30:
            del _HTTP_TRACE[30:]


def _request_approval(action_type: str, title: str, risk: str, target: str, summary: str, params: dict, source_kind: str = "local") -> tuple[bool, str]:
    params = _redact_sensitive_obj(params) if isinstance(params, dict) else {}
    app_id = f"apr_{uuid.uuid4().hex[:10]}"
    ev = threading.Event()
    rec = {
        "id": app_id,
        "actionType": action_type,
        "title": title,
        "riskLevel": risk,
        "target": target,
        "summary": summary,
        "params": params,
        "sourceKind": source_kind,
        "status": "pending",
        "createdAt": time.time(),
        "decidedAt": 0.0,
        "reason": "",
    }
    with _LOCK:
        _APPROVALS[app_id] = {"record": rec, "event": ev}
        _BRIDGE_WAKE.set()
    ok = ev.wait(APPROVAL_TIMEOUT_SEC)
    with _LOCK:
        box = _APPROVALS.get(app_id)
        if not ok and box and box["record"]["status"] == "pending":
            box["record"]["status"] = "timeout_rejected"
            box["record"]["decidedAt"] = time.time()
            box["record"]["reason"] = "审批超时（120秒未响应），系统已自动阻止"
        final_rec = box["record"] if box else rec
        approved = final_rec["status"] == "approved"
        reason = final_rec.get("reason") or ("用户已同意放行" if approved else "用户已拒绝阻止")
        return approved, reason


def decide_approval(approval_id: str, approve: bool, reason: str = "") -> dict:
    with _LOCK:
        box = _APPROVALS.get(approval_id)
        if not box:
            raise ValueError("审批请求不存在或已失效")
        rec = box["record"]
        if rec["status"] != "pending":
            return {"ok": True, **rec}
        rec["status"] = "approved" if approve else "rejected"
        rec["decidedAt"] = time.time()
        rec["reason"] = str(reason or ("用户已同意放行" if approve else "用户已拒绝阻止"))[:200]
        box["event"].set()
        _BRIDGE_WAKE.set()
        return {"ok": True, **rec}


def emergency_stop(reason: str = "用户触发急停") -> dict:
    rejected = 0
    cancelled = 0
    with _LOCK:
        for box in _APPROVALS.values():
            if box["record"]["status"] == "pending":
                box["record"]["status"] = "rejected"
                box["record"]["decidedAt"] = time.time()
                box["record"]["reason"] = reason
                box["event"].set()
                rejected += 1
        _BRIDGE_QUEUE.clear()
        for box in _BRIDGE_PENDING.values():
            if not box["event"].is_set():
                box["result"] = {"ok": False, "error": reason, "stopped": True}
                box["event"].set()
                cancelled += 1
        _CLIENT_STATE["connected"] = False
        _CLIENT_STATE["lastSeen"] = 0.0
    _record_audit({
        "id": f"aud_{uuid.uuid4().hex[:8]}",
        "time": time.time(),
        "mode": "dev" if dev_mode_auth.any_dev_mode_active() else "user",
        "tool": "emergency_stop",
        "command": "emergency_stop",
        "riskLevel": "L0",
        "target": "AI 会话",
        "summary": f"{reason}（拦截 {rejected} 项审批、中止 {cancelled} 项执行）",
        "approvalStatus": "stopped",
        "status": "stopped",
        "durationMs": 0,
    })
    return {"ok": True, "rejectedApprovals": rejected, "cancelledJobs": cancelled}


def _dispatch_to_frontend(action: str, payload: dict) -> dict:
    with _LOCK:
        alive = (_BRIDGE_WAITERS > 0) or (time.time() - float(_UI_SNAPSHOT.get("updatedAt", 0)) <= 25.0)
    if not alive:
        return {"ok": False, "error": "GeoWorkspaceStudio 前端工作区当前未处于活跃连接状态，请确认软件已登录打开"}
    job_id = f"job_{uuid.uuid4().hex[:10]}"
    ev = threading.Event()
    job = {
        "id": job_id,
        "action": action,
        "payload": payload,
        "pacing": get_pacing(),
        "devMode": dev_mode_auth.any_dev_mode_active(),
        "createdAt": time.time(),
    }
    with _LOCK:
        _BRIDGE_QUEUE.append(job)
        _BRIDGE_PENDING[job_id] = {"job": job, "event": ev, "result": None}
        _BRIDGE_WAKE.set()
    done = ev.wait(BRIDGE_TIMEOUT_SEC)
    with _LOCK:
        box = _BRIDGE_PENDING.pop(job_id, None)
        if not done or not box or box["result"] is None:
            return {"ok": False, "error": "前端执行超时（45秒无回执）"}
        return box["result"]


def bridge_poll(snapshot: dict | None = None, wait_sec: float = 0.0) -> dict:
    global _BRIDGE_WAITERS
    now = time.time()
    wait_s = min(15.0, max(0.0, float(wait_sec or 0.0)))
    with _LOCK:
        if isinstance(snapshot, dict):
            _UI_SNAPSHOT.update(snapshot)
            _UI_SNAPSHOT["updatedAt"] = now
            # Sync active layer file locks to GW-Data
            layer_paths = [
                str(l.get("path") or "")
                for l in (snapshot.get("layers") or [])
                if isinstance(l, dict) and l.get("path")
            ]
            gw_data_manager.set_active_locks(layer_paths)
        if _BRIDGE_QUEUE or wait_s <= 0.0:
            jobs = list(_BRIDGE_QUEUE)
            _BRIDGE_QUEUE.clear()
            _BRIDGE_WAKE.clear()
            p_cnt = sum(1 for b in _APPROVALS.values() if b["record"]["status"] == "pending")
            return {"ok": True, "jobs": jobs, "pacing": get_pacing(), "pendingApprovalsCount": p_cnt}
        _BRIDGE_WAKE.clear()
        _BRIDGE_WAITERS += 1
    try:
        _BRIDGE_WAKE.wait(timeout=wait_s)
    finally:
        with _LOCK:
            _BRIDGE_WAITERS = max(0, _BRIDGE_WAITERS - 1)
            _UI_SNAPSHOT["updatedAt"] = time.time()
            jobs = list(_BRIDGE_QUEUE)
            _BRIDGE_QUEUE.clear()
            if not _BRIDGE_QUEUE:
                _BRIDGE_WAKE.clear()
            p_cnt = sum(1 for b in _APPROVALS.values() if b["record"]["status"] == "pending")
    return {"ok": True, "jobs": jobs, "pacing": get_pacing(), "pendingApprovalsCount": p_cnt}


def bridge_submit_result(job_id: str, result: dict) -> dict:
    with _LOCK:
        box = _BRIDGE_PENDING.get(job_id)
        if not box:
            return {"ok": False, "error": "任务已过期或不存在"}
        box["result"] = result if isinstance(result, dict) else {"ok": True, "data": result}
        box["event"].set()
        return {"ok": True}


def _dev_issues_store_path() -> Path:
    d = gw_data_manager.bucket_path("dev_audit")
    d.mkdir(parents=True, exist_ok=True)
    return d / "issues.json"


def _save_dev_issues_locked() -> None:
    try:
        path = _dev_issues_store_path()
        items = sorted(_DEV_ISSUES.values(), key=lambda x: float(x.get("lastSeen") or 0), reverse=True)
        payload = {"version": 1, "updatedAt": time.time(), "aiAutoFix": bool(_DEV_AI_AUTO_FIX),
            "autoFixPolicy": _DEV_AUTO_FIX_POLICY, "issues": items}
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def _ensure_dev_issues_loaded_locked() -> None:
    global _DEV_ISSUES_LOADED
    if _DEV_ISSUES_LOADED:
        return
    _DEV_ISSUES_LOADED = True
    try:
        path = _dev_issues_store_path()
        if not path.exists():
            return
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            pol = str(raw.get("autoFixPolicy") or "").strip().lower()
            if pol in _VALID_AUTO_FIX_POLICIES:
                globals()["_DEV_AUTO_FIX_POLICY"] = pol
                globals()["_DEV_AI_AUTO_FIX"] = pol != "approved_only"
            elif "aiAutoFix" in raw:
                af = bool(raw.get("aiAutoFix"))
                globals()["_DEV_AI_AUTO_FIX"] = af
                globals()["_DEV_AUTO_FIX_POLICY"] = "ai_verified" if af else "approved_only"
        items = raw.get("issues") if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        for it in items:
            if not isinstance(it, dict) or not it.get("id"):
                continue
            iid = str(it["id"])
            _DEV_ISSUES[iid] = it
            fp = str(it.get("fingerprint") or f"{it.get('kind', '')}|{it.get('source', '')}|{str(it.get('title') or it.get('message') or '')[:140]}")
            _DEV_FINGERPRINTS[fp] = iid
    except Exception:
        pass


def reload_dev_issues() -> list[dict]:
    global _DEV_ISSUES_LOADED
    with _LOCK:
        _DEV_ISSUES.clear()
        _DEV_FINGERPRINTS.clear()
        _DEV_ISSUES_LOADED = False
        _ensure_dev_issues_loaded_locked()
        return sorted(_DEV_ISSUES.values(), key=lambda x: float(x.get("lastSeen") or 0), reverse=True)


def report_dev_issue(issue: dict) -> dict:
    """Record a Dev Mode self-check anomaly or AI-discovered UX/logic bug into persistent GW-Data/dev_audit/issues.json."""
    kind = str(issue.get("kind") or issue.get("category") or "runtime_error")[:60]
    category = str(issue.get("category") or ("bug" if "error" in kind else "ux"))[:32]
    title = str(issue.get("title") or "").strip()[:160]
    message = str(issue.get("message") or title or "未知异常")[:800]
    source = str(issue.get("source") or "frontend")[:120]
    severity = str(issue.get("severity") or "medium").lower()[:16]
    if severity not in ("high", "medium", "low", "error", "warn"):
        severity = "medium"
    # Defense-in-depth: never record intentional AbortController/heartbeat/external-tile noise as dev bugs
    msg_low = message.lower()
    if source == "web.probe" and kind in ("fetch_network", "unhandled_rejection"):
        if ("signal is aborted" in msg_low or "aborterror" in msg_low or "heartbeat_replaced" in msg_low or "heartbeat_timeout" in msg_low
                or (("/api/diagnostics/heartbeat" in msg_low or "/api/mcp/bridge/poll" in msg_low or "/api/tiles/" in msg_low or "/api/layer-sources/tile/" in msg_low)
                    and ("abort" in msg_low or "failed to fetch" in msg_low))):
            return {"ok": True, "ignored": True, "reason": "benign_abort_or_heartbeat_noise"}
        if kind == "fetch_network" and ("http://" in msg_low or "https://" in msg_low) and "/api/" not in msg_low:
            return {"ok": True, "ignored": True, "reason": "external_non_api_network_noise"}
    fp_key = (message if title in ("网络请求失败", "未捕获异步异常", "后端接口 5xx 错误") else (title or message))[:140]
    fingerprint = f"{kind}|{source}|{fp_key}"
    now = time.time()
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        existing_id = _DEV_FINGERPRINTS.get(fingerprint)
        if existing_id and existing_id in _DEV_ISSUES:
            rec = _DEV_ISSUES[existing_id]
            rec["occurrences"] = int(rec.get("occurrences", 1)) + 1
            rec["lastSeen"] = now
            if title and not rec.get("title"):
                rec["title"] = title
            if rec.get("status") in ("fixed", "ignored"):
                if rec.get("review"):
                    rec["status"] = "approved_fix" if (_DEV_AUTO_FIX_POLICY in ("full_auto", "ai_verified") and not _is_red_zone_issue(rec)) else "awaiting_user_decision"
                else:
                    rec["status"] = "awaiting_subagent_review"
            _save_dev_issues_locked()
            return rec
        issue_id = f"iss_{uuid.uuid4().hex[:10]}"
        bundle_dir = gw_data_manager.bucket_path("dev_audit", issue_id)
        bundle_dir.mkdir(parents=True, exist_ok=True)
        bundle_file = bundle_dir / "bundle.json"
        repro = str(issue.get("reproSteps") or "").strip()[:2000]
        expected = str(issue.get("expected") or "").strip()[:1000]
        actual = str(issue.get("actual") or "").strip()[:1000]
        bundle = {
            "issueId": issue_id,
            "title": title or message[:80],
            "category": category,
            "kind": kind,
            "severity": severity,
            "source": source,
            "message": message,
            "reproSteps": repro,
            "expected": expected,
            "actual": actual,
            "stack": str(issue.get("stack") or "")[:4000],
            "context": issue.get("context") or {},
            "uiSnapshot": {
                "document": _UI_SNAPSHOT.get("document"),
                "layerCount": len(_UI_SNAPSHOT.get("layers") or []),
                "dialogs": _UI_SNAPSHOT.get("dialogs") or [],
            },
            "recentAudit": _AUDIT_LOG[:15],
            "capturedAt": now,
        }
        bundle_file.write_text(json.dumps(bundle, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            snap_label = f"自检快照 · {(title or message)[:28]}"
            gw_data_manager.register_artifact(
                bundle_dir,
                "dev_audit",
                label=snap_label,
                retain=True,
                source="dev_probe",
                linked_issue_id=issue_id,
                retain_reason="关联待处理自检问题（消除或忽略后自动转为可清理）",
            )
        except Exception:
            pass
        proposal = str(issue.get("proposal") or "").strip()[:3000]
        root_cause = str(issue.get("rootCause") or "").strip()[:2000]
        review_obj = None
        init_status = "awaiting_subagent_review"
        if proposal or root_cause:
            review_obj = {
                "rootCause": root_cause or "由 AI 实测排查发现",
                "proposal": proposal or "建议按复现路径排查修复",
                "riskNote": str(issue.get("riskNote") or "").strip()[:1000],
                "confidence": str(issue.get("confidence") or "high")[:32],
                "submittedAt": now,
            }
            _probe_rec = {"title": title or message[:80], "message": message, "source": source, "category": category}
            init_status = "approved_fix" if (_DEV_AUTO_FIX_POLICY in ("full_auto", "ai_verified") and not _is_red_zone_issue(_probe_rec)) else "awaiting_user_decision"
        rec = {
            "id": issue_id,
            "fingerprint": fingerprint,
            "title": title or message[:80],
            "category": category,
            "kind": kind,
            "severity": severity,
            "source": source,
            "message": message,
            "reproSteps": repro,
            "expected": expected,
            "actual": actual,
            "occurrences": 1,
            "status": init_status,  # awaiting_subagent_review -> awaiting_user_decision -> approved_fix / fixed / ignored / deferred
            "bundlePath": str(bundle_file),
            "createdAt": now,
            "lastSeen": now,
            "review": review_obj,
            "userDecision": None,
        }
        _DEV_ISSUES[issue_id] = rec
        _DEV_FINGERPRINTS[fingerprint] = issue_id
        _save_dev_issues_locked()
        return rec


_AI_ACTIONABLE_STATUSES = ("approved_fix", "awaiting_verification", "ai_verified")
_AI_AUTOFIX_EXTRA_STATUSES = ("awaiting_user_decision", "awaiting_subagent_review")


def get_dev_ai_auto_fix() -> bool:
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        return bool(_DEV_AI_AUTO_FIX)


def _is_red_zone_issue(rec: dict) -> bool:
    hay = " ".join(str(rec.get(k) or "") for k in ("title", "message", "source", "category")).lower()
    return any(kw in hay for kw in _RED_ZONE_KEYWORDS)

def get_dev_auto_fix_policy() -> str:
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        return _DEV_AUTO_FIX_POLICY

def set_dev_auto_fix_policy(policy: str) -> dict:
    global _DEV_AUTO_FIX_POLICY, _DEV_AI_AUTO_FIX
    pol = str(policy or "").strip().lower()
    if pol not in _VALID_AUTO_FIX_POLICIES:
        raise ValueError("自行修复策略仅支持 approved_only / ai_verified / full_auto")
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        _DEV_AUTO_FIX_POLICY = pol
        _DEV_AI_AUTO_FIX = pol != "approved_only"
        _save_dev_issues_locked()
        return {"ok": True, "devAutoFixPolicy": _DEV_AUTO_FIX_POLICY, "devAiAutoFix": _DEV_AI_AUTO_FIX}

def set_dev_ai_auto_fix(enabled: bool) -> dict:
    return set_dev_auto_fix_policy("ai_verified" if bool(enabled) else "approved_only")


def list_approved_dev_issues(status_filter: str = "actionable") -> dict:
    """Only return developer-approved dev issues that AI is authorized to view, evaluate, fix, or verify."""
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        all_items = sorted(_DEV_ISSUES.values(), key=lambda x: float(x.get("lastSeen") or 0), reverse=True)
        actionable_set = (_AI_ACTIONABLE_STATUSES + _AI_AUTOFIX_EXTRA_STATUSES) if _DEV_AI_AUTO_FIX else _AI_ACTIONABLE_STATUSES
        allowed = [x for x in all_items if x.get("status") in actionable_set]
        if status_filter == "approved_fix":
            allowed = [x for x in allowed if x.get("status") == "approved_fix"]
        elif status_filter == "awaiting_verification":
            allowed = [x for x in allowed if x.get("status") == "awaiting_verification"]
        blocked_counts = {
            "awaitingUserDecision": sum(1 for x in all_items if x.get("status") == "awaiting_user_decision"),
            "deferred": sum(1 for x in all_items if x.get("status") == "deferred"),
            "ignored": sum(1 for x in all_items if x.get("status") == "ignored"),
            "fixed": sum(1 for x in all_items if x.get("status") == "fixed"),
        }
        return {
            "issues": allowed,
            "count": len(allowed),
            "aiAutoFix": bool(_DEV_AI_AUTO_FIX),
            "blockedCounts": blocked_counts,
            "aiReviewGuidance": AI_REVIEW_GUIDANCE,
        }


def get_dev_audit_bundle(issue_id: str) -> dict:
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        rec = _DEV_ISSUES.get(issue_id)
        if not rec:
            raise ValueError(f"未找到开发自检问题：{issue_id}")
        st = str(rec.get("status") or "")
        bundle_allowed = ("approved_fix", "awaiting_verification", "ai_verified", "awaiting_subagent_review") + (("awaiting_user_decision",) if _DEV_AI_AUTO_FIX else ())
        if st not in bundle_allowed:
            raise ValueError(f"权限拦截：仅「已批准修复」的自检问题允许 AI 查看详情与修改（当前状态：{st}）")
        bp = Path(rec["bundlePath"])
        if not bp.exists():
            raise ValueError("问题现场快照文件不存在")
        return {
            "issue": rec,
            "bundle": json.loads(bp.read_text(encoding="utf-8")),
            "aiReviewGuidance": AI_REVIEW_GUIDANCE,
        }


def submit_dev_subagent_review(issue_id: str, root_cause: str, proposal: str, risk_note: str = "", confidence: str = "medium") -> dict:
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        rec = _DEV_ISSUES.get(issue_id)
        if not rec:
            raise ValueError(f"未找到开发自检问题：{issue_id}")
        rec["review"] = {
            "rootCause": str(root_cause or "").strip()[:2000],
            "proposal": str(proposal or "").strip()[:3000],
            "riskNote": str(risk_note or "").strip()[:1000],
            "confidence": str(confidence or "medium")[:32],
            "submittedAt": time.time(),
        }
        if rec["status"] == "awaiting_subagent_review":
            rec["status"] = "awaiting_user_decision"
        rec["lastSeen"] = time.time()
        _save_dev_issues_locked()
        return rec


def _auto_distill_issue_to_kb(rec: dict) -> dict | None:
    """Automatically distill a verified/resolved dev-audit issue into the local evolving knowledge base."""
    try:
        if not isinstance(rec, dict):
            return None
        title = str(rec.get("title") or "").strip()
        rev = rec.get("review") if isinstance(rec.get("review"), dict) else {}
        ver = rec.get("verification") if isinstance(rec.get("verification"), dict) else {}
        proposal = str(rev.get("proposal") or ver.get("evidence") or "").strip()
        if not title or not proposal:
            return None
        module = str(rec.get("source") or "general").strip() or "general"
        cat = str(rec.get("category") or rec.get("kind") or "bug").strip().lower()
        kind = "perf" if cat == "perf" else ("rule" if cat in ("mcp", "architecture") else "pitfall")
        root_cause = str(rev.get("rootCause") or rec.get("actual") or "").strip()
        import knowledge_base
        return knowledge_base.save_kb_entry(
            module=module,
            title=str(mcp_optimizer.scrub_pii(title))[:120],
            rule=str(mcp_optimizer.scrub_pii(proposal))[:500],
            kind=kind,
            symptom=str(mcp_optimizer.scrub_pii(rec.get("actual") or rec.get("message") or ""))[:300],
            root_cause=str(mcp_optimizer.scrub_pii(root_cause))[:400],
            source_issue_id=str(rec.get("id") or ""),
            scope="local",
        )
    except Exception:
        return None


def verify_dev_issue_fix(issue_id: str, verified: bool, evidence: str, remaining_issues: str = "") -> dict:
    """Called by connected AI after fix to verify whether the issue is genuinely resolved before elimination."""
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        rec = _DEV_ISSUES.get(issue_id)
        if not rec:
            raise ValueError(f"未找到开发自检问题：{issue_id}")
        st = str(rec.get("status") or "")
        verify_allowed = (_AI_ACTIONABLE_STATUSES + _AI_AUTOFIX_EXTRA_STATUSES) if _DEV_AI_AUTO_FIX else _AI_ACTIONABLE_STATUSES
        if st not in verify_allowed:
            raise ValueError(f"仅「已批准修复 / 待 AI 复核」的问题允许提交复核结论（当前状态：{st}）")
        now = time.time()
        rec["verification"] = {
            "verified": bool(verified),
            "evidence": str(evidence or "").strip()[:2000],
            "remainingIssues": str(remaining_issues or "").strip()[:1000],
            "verifiedAt": now,
            "autoFixed": bool(_DEV_AI_AUTO_FIX and st in _AI_AUTOFIX_EXTRA_STATUSES),
        }
        if verified and _DEV_AUTO_FIX_POLICY == "full_auto" and not _is_red_zone_issue(rec):
            rec["status"] = "fixed"
            rec["autoFixedByAi"] = True
            gw_data_manager.sync_issue_artifact_lifecycle(
                issue_id, keep=False, label=f"自检快照 · {str(rec.get('title') or issue_id)[:28]}",
                reason="全修复模式下 AI 已完成修复并实测复核通过，自动归档可安全清理",
            )
        else:
            rec["status"] = "ai_verified" if verified else "approved_fix"
        rec["lastSeen"] = now
        _save_dev_issues_locked()
        # 不再静默将一次性自检工单盲目写入本机知识库；由 AI 提炼为可复用规则后按 golden/local 边界主动调用 gis_kb_save
        return rec


def decide_dev_issue(issue_id: str, decision: str, note: str = "") -> dict:
    d = str(decision or "").strip()
    if d == "approved":
        d = "approved_fix"
    if d not in ("approved_fix", "request_verification", "fixed", "ignored", "deferred", "reopen"):
        raise ValueError("裁决结论仅支持 approved_fix / request_verification / fixed / ignored / deferred / reopen")
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        rec = _DEV_ISSUES.get(issue_id)
        if not rec:
            raise ValueError("未找到指定问题")
        now = time.time()
        if d == "fixed":
            ver = rec.get("verification") if isinstance(rec.get("verification"), dict) else {}
            if rec.get("status") != "ai_verified" or not ver.get("verified"):
                raise ValueError("禁止直接消除：必须先由接入的 AI 重新复核并确认修复完成（ai_verified），才允许消除")
            rec["status"] = "fixed"
            gw_data_manager.sync_issue_artifact_lifecycle(
                issue_id, keep=False, label=f"自检快照 · {str(rec.get('title') or issue_id)[:28]}",
                reason="关联自检已由 AI 复核并消除，可安全清理",
            )
        elif d == "request_verification":
            if rec.get("status") not in ("approved_fix", "awaiting_verification"):
                raise ValueError("请先点击「批准修复」，完成修改后再提交 AI 复核")
            rec["status"] = "awaiting_verification"
        elif d == "ignored":
            rec["status"] = "ignored"
            gw_data_manager.sync_issue_artifact_lifecycle(
                issue_id, keep=False, label=f"自检快照 · {str(rec.get('title') or issue_id)[:28]}",
                reason="关联自检已忽略，可安全清理",
            )
        elif d == "reopen":
            rec["status"] = "awaiting_user_decision" if rec.get("review") else "awaiting_subagent_review"
            rec["verification"] = None
            gw_data_manager.sync_issue_artifact_lifecycle(
                issue_id, keep=True, label=f"自检快照 · {str(rec.get('title') or issue_id)[:28]}",
                reason="关联重新打开的自检问题（消除后自动释放）",
            )
        else:
            rec["status"] = d
        rec["lastSeen"] = now
        rec["userDecision"] = {"decision": d, "note": str(note or "")[:500], "decidedAt": now}
        _save_dev_issues_locked()
        # 消除自检不再盲目塞入 local_kb.json，避免一次性工单污染或与黄金库重复
        return rec


def get_console_state(owner_id: str, port: int) -> dict:
    global _LIVE_HTTP_PORT
    if port:
        _LIVE_HTTP_PORT = int(port)
    now = time.time()
    gate_seal = None
    active_plan = None
    if dev_mode_auth.any_dev_mode_active():
        try:
            import dev_agent as _da_seal
            gate_seal = _da_seal.get_gate_seal_status()
            active_plan = _da_seal._load_active_plan()
        except Exception:
            gate_seal = None
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        connected = bool(_CLIENT_STATE["lastSeen"] and (now - _CLIENT_STATE["lastSeen"] <= CLIENT_ONLINE_WINDOW_SEC))
        _CLIENT_STATE["connected"] = connected
        pending_approvals = [
            box["record"] for box in _APPROVALS.values() if box["record"]["status"] == "pending"
        ]
        pending_approvals.sort(key=lambda x: x["createdAt"], reverse=True)
        dev_issues = sorted(_DEV_ISSUES.values(), key=lambda x: float(x.get("lastSeen") or 0), reverse=True)[:80]
        pending_reviews = sum(1 for x in dev_issues if x.get("status") == "awaiting_user_decision")
        awaiting_subagent = sum(1 for x in dev_issues if x.get("status") == "awaiting_subagent_review")
        open_issues = sum(1 for x in dev_issues if x.get("status") not in ("fixed", "ignored"))
        return {
            "mode": dev_mode_auth.get_status(owner_id),
            "pacing": get_pacing(),
            "client": dict(_CLIENT_STATE),
            "mcpToken": get_token(),
            "mcpLocalUrl": f"http://127.0.0.1:{port}/mcp",
            "pendingApprovals": pending_approvals,
            "activities": _USER_ACTIVITIES[:80],
            "auditLog": _AUDIT_LOG[:100],
            "recentRequests": _HTTP_TRACE[:20],
            "devAiAutoFix": bool(_DEV_AI_AUTO_FIX),
            "devAutoFixPolicy": _DEV_AUTO_FIX_POLICY,
            "kbSummary": (lambda: __import__("knowledge_base").list_kb_summary())(),
            "devIssues": dev_issues,
            "gateSeal": gate_seal,
            "activePlan": active_plan,
            "counts": {
                "pendingApprovals": len(pending_approvals),
                "pendingUserDecisions": pending_reviews,
                "awaitingSubagent": awaiting_subagent,
                "openDevIssues": open_issues,
            },
            "trustDirs": gw_data_manager.list_trust_dirs(),
        }


def _pending_dev_triggers() -> list[dict]:
    if not dev_mode_auth.any_dev_mode_active():
        return []
    with _LOCK:
        return [
            {
                "issueId": rec["id"],
                "kind": rec["kind"],
                "source": rec["source"],
                "message": rec["message"],
                "occurrences": rec["occurrences"],
                "instruction": (
                    "开发模式自检捕获异常：请派生一个【严格只读】的审核子进程，"
                    "仅调用 gis_audit_get_bundle 拉取现场快照分析根因，再调用 gis_audit_submit_review 提交审核方案；"
                    "严禁子进程修改代码或执行任何写操作，最终将交由开发者在右侧面板统一裁决。"
                ),
            }
            for rec in _DEV_ISSUES.values()
            if rec["status"] == "awaiting_subagent_review"
        ][:5]


MCP_TOOLS = [
    {
        "name": "gis_get_state",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "【动代码前必调 · 拒绝盲写】只读获取 GeoWorkspaceStudio 完整工作区实时运行态（工程信息、打开文档、图层详情与选中统计、激活功能区与工具、所有已打开弹窗/右键菜单、右侧扩展面板、底部属性表、编辑器、制图布局页与元素、地图视口范围）。任何外部 AI/CLI/IDE/操作 MCP 均无法直接感知这些状态，改码前必须先调本工具对齐真相。",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "gis_list_commands",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "只读列出工作站所有核心与已启用 GEP v1 插件命令清单及风险等级。",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string", "description": "可选过滤关键字"}},
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_check_file_access",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "校验本机路径是否符合工作站 3 级文件信任圈规则（工作站自有区/外部业务交接区/系统禁区）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "mode": {"type": "string", "enum": ["read", "write"]},
                "userExplicit": {"type": "boolean"},
            },
            "required": ["path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_gw_data_list",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "只读查看 GW-Data 工作站中间数据分桶占用、保留状态与生命周期清单。",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "gis_add_local_data",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "加载本机合法 GIS 数据到当前地图。遵循 3 级文件信任圈（未授权外部目录需人工审批）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "本机盘符绝对路径（如 D:\\data\\parcels.shp 或 .gdb）"},
                "userExplicit": {"type": "boolean", "description": "是否为用户在对话中明确指定的路径"},
            },
            "required": ["path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_run_command",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "在工作站内可视化高亮并执行指定核心或 GEP v1 命令。任何涉及增删改、导出落盘或写库的 L2/L3 操作会强制挂起等待用户同意放行。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "commandId": {"type": "string", "description": "命令 ID（来自 gis_list_commands）"},
                "params": {"type": "object", "description": "可选结构化参数，供 UI 解耦直传"},
                "target": {"type": "string", "description": "目标图层或文件摘要（供审批与审计记录）"},
                "summary": {"type": "string", "description": "面向用户的简明操作说明"},
            },
            "required": ["commandId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_dialog_action",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "通用工作站界面与弹窗操控工具（覆盖所有内置弹窗、右键菜单/下拉菜单、颜色/日期/坐标系选择器、文件/项目管理 Backstage、添加数据文件浏览器、左侧图层树、右侧扩展面板、底部属性表、制图布局元素与 Ribbon）：支持 inspect 扫描可见控件并返回 ref，以及 click/dblclick/right_click/hover/drag/fill/select/press_key/confirm/cancel/scroll 全功能交互。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["inspect", "click", "dblclick", "right_click", "hover", "drag", "fill", "fill_prompt", "select", "press_key", "confirm", "cancel", "scroll", "wait_for", "batch"],
                    "description": "操控动作：inspect 探测控件并分配 ref；click/dblclick/right_click/hover/drag 完整鼠标交互；fill/fill_prompt 填表；select 选下拉/复选框；press_key 按键；confirm/cancel 确认或关闭；scroll 滚动；wait_for 事件驱动等待（visible/hidden/gone/enabled/text_contains/text_changed/not_busy）；batch 一次下发多步流水线（steps 数组，大幅提速）。",
                },
                "scope": {"type": "string", "description": "探测/操作范围：auto（默认，优先最顶层右键菜单/弹窗/Backstage）、menu、dialog、backstage、right_dock、bottom、layers、ribbon、layout、page 或任意 CSS 选择器"},
                "ref": {"type": "string", "description": "inspect 返回的控件引用编号（如 r1、r12）"},
                "text": {"type": "string", "description": "按可见文本或路径关键字匹配目标控件"},
                "label": {"type": "string", "description": "按表单字段标签/占位符匹配输入框"},
                "selector": {"type": "string", "description": "可选 CSS 选择器"},
                "value": {"type": "string", "description": "输入文本、下拉选项值或按键名（如 Enter/Escape）"},
                "fields": {
                    "type": "array",
                    "description": "批量填表项列表，每项包含 {ref/label/selector, value}",
                    "items": {"type": "object"},
                },
                "query": {"type": "string", "description": "inspect 时的可选过滤关键字"},
                "ctrlKey": {"type": "boolean", "description": "点击时是否按住 Ctrl（用于文件/图层多选）"},
                "shiftKey": {"type": "boolean", "description": "点击时是否按住 Shift（用于范围多选）"},
                "checkTarget": {"type": "boolean", "description": "是否优先点击行内复选框 .gw-check（用于添加数据窗口多选）"},
                "deltaY": {"type": "number", "description": "scroll 动作的纵向滚动像素"},
                "toRef": {"type": "string", "description": "drag 动作的目标控件 ref"},
                "toSelector": {"type": "string", "description": "drag 动作的目标 CSS 选择器"},
                "dx": {"type": "number", "description": "drag 动作的水平偏移像素"},
                "dy": {"type": "number", "description": "drag 动作的垂直偏移像素"},
                "steps": {"description": "drag 动作的插值步数（整数）或 batch 动作的步骤数组（每项含 action 与目标参数，支持 wait）"},
                "stopOnError": {"type": "boolean", "description": "batch 模式下单步失败是否立即停止（默认 true）"},
                "inspectAfter": {"type": "boolean", "description": "batch 完成后是否自动返回最终界面控件快照（默认 true）"},
                "state": {"type": "string", "enum": ["visible", "hidden", "gone", "enabled", "text_contains", "text_changed", "not_busy"], "description": "wait_for 等待条件类型（推荐 text_changed / not_busy 避免命中旧日志文本）"},
                "timeoutMs": {"type": "integer", "description": "wait_for 超时毫秒数（默认 5000，最大 15000）"},
                "previousText": {"type": "string", "description": "wait_for(state='text_changed') 时的旧文本基线；留空则自动以开始等待时的当前文本为基线"},
                "activityTitle": {"type": "string", "description": "可选：面向用户的简明中文动作标题（展示在 AI 操作记录器）"},
                "purpose": {"type": "string", "description": "可选：面向用户的操作目的说明（展示在 AI 操作记录器）"},
            },
            "required": ["action"],
            "additionalProperties": True,
        },
    },
    {
        "name": "gis_canvas_action",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "通用地图与制图布局画布操控工具（覆盖 MapLibre 地图画布 #map 与制图布局画布 #layout-stage）：支持读取视口与坐标范围、定位/缩放视口、按经纬度/归一化比例/像素坐标执行点击、双击、右键、框选拖拽、多点轨迹绘制与滚轮缩放。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["get_viewport", "fly_to", "set_view", "fit_bounds", "click", "dblclick", "right_click", "drag", "draw_path", "wheel", "capture_visual", "inspect_render", "wait_idle"],
                    "description": "画布动作：get_viewport 读取视口与范围；fly_to/set_view/fit_bounds 控制地图视图；click/dblclick/right_click/drag/draw_path/wheel 执行画布交互；capture_visual 抓取画布/弹窗/指定选择器实时图像（含像素健康统计与 MCP ImageContent 回传）；inspect_render 透视 MapLibre 样式层、已注册纹理与控制台/WebGL 静默错误；wait_idle 等待渲染稳定空闲。",
                },
                "target": {"type": "string", "enum": ["map", "layout", "dialog", "window"], "description": "目标画布或界面：map（地图画布，默认）、layout（制图布局全区）、dialog（当前最顶层弹窗含浮层）或 window（完整工作站窗口）"},
                "selector": {"type": "string", "description": "可选 CSS 选择器（capture_visual 时精准截取任意 DOM/弹窗/Canvas 区域）"},
                "maxWidth": {"type": "integer", "description": "可选截图最大宽度像素（默认 1200）"},
                "lngLat": {"type": "array", "items": {"type": "number"}, "description": "地理坐标 [lng, lat]（自动通过 MapLibre 投影为画布像素）"},
                "norm": {"type": "array", "items": {"type": "number"}, "description": "归一化坐标 [0..1, 0..1]（相对画布宽高的比例位置）"},
                "x": {"type": "number", "description": "相对画布左上角的像素 X"},
                "y": {"type": "number", "description": "相对画布左上角的像素 Y"},
                "center": {"type": "array", "items": {"type": "number"}, "description": "fly_to/set_view 的中心坐标 [lng, lat]"},
                "zoom": {"type": "number", "description": "目标缩放级别"},
                "bearing": {"type": "number", "description": "目标旋转角"},
                "pitch": {"type": "number", "description": "目标倾角"},
                "bounds": {"type": "array", "description": "fit_bounds 范围 [[west, south], [east, north]]"},
                "from": {"type": "object", "description": "drag 起点 {lngLat?, norm?, x?, y?}"},
                "to": {"type": "object", "description": "drag 终点 {lngLat?, norm?, x?, y?}"},
                "points": {"type": "array", "items": {"type": "object"}, "description": "draw_path 点序列，每项为 {lngLat?, norm?, x?, y?}"},
                "finish": {"type": "string", "enum": ["dblclick", "enter", "none"], "description": "draw_path 结束方式（默认 dblclick）"},
                "steps": {"type": "integer", "description": "drag 插值步数（默认 10）"},
                "deltaY": {"type": "number", "description": "wheel 滚轮增量（负值放大，正值缩小）"},
                "ctrlKey": {"type": "boolean"},
                "shiftKey": {"type": "boolean"},
                "altKey": {"type": "boolean"},
            },
            "required": ["action"],
            "additionalProperties": True,
        },
    },
    {
        "name": "gis_audit_get_bundle",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "【开发模式只读审核子进程专用】拉取指定异常问题的完整现场快照包（操作序列、报错堆栈、界面状态）。",
        "inputSchema": {
            "type": "object",
            "properties": {"issueId": {"type": "string"}},
            "required": ["issueId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_audit_submit_review",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "【开发模式只读审核子进程专用】提交结构化根因分析与修复建议到「待开发者裁决」队列（严禁子进程直接改代码或写数据）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "issueId": {"type": "string"},
                "rootCause": {"type": "string"},
                "proposal": {"type": "string"},
                "riskNote": {"type": "string"},
                "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
            },
            "required": ["issueId", "rootCause", "proposal"],
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_dev_report_issue",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "【开发模式专用】由 AI 从功能缺陷、交互体验、速度效率、使用能力、冗余与优雅度等全维度评估并主动登记持久化「开发自检」问题。必须附带原因分析（rootCause）与改进意见（proposal），重启软件不丢失。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "简明中文问题标题"},
                "message": {"type": "string", "description": "问题描述与影响说明"},
                "category": {"type": "string", "enum": ["bug", "ux", "performance", "capability", "redundancy", "mcp", "data"], "description": "审查维度分类（功能缺陷/交互体验/速度效率/使用能力/冗余优雅度/MCP/数据）"},
                "severity": {"type": "string", "enum": ["high", "medium", "low"], "description": "严重级别（默认 medium）"},
                "source": {"type": "string", "description": "问题模块来源（如 file_browser / backstage / mcp_state）"},
                "reproSteps": {"type": "string", "description": "复现步骤"},
                "expected": {"type": "string", "description": "期望表现"},
                "actual": {"type": "string", "description": "实际表现"},
                "rootCause": {"type": "string", "description": "必填：原因分析与合理性/优雅度评估"},
                "proposal": {"type": "string", "description": "必填：改进或修复建议（供后续接入的 AI 独立评判后执行）"},
                "riskNote": {"type": "string", "description": "可选风险提示"},
                "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
            },
            "required": ["title", "message", "rootCause", "proposal"],
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_dev_list_issues",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "【开发模式专用】获取当前自修策略（approved_only/ai_verified/full_auto）下可处理的自检问题清单与当前策略状态。AI 须先独立判断合理性再修改，修复后调用 gis_dev_verify_fix 留痕。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "enum": ["actionable", "approved_fix", "awaiting_verification"], "description": "筛选状态（默认 actionable，含已批准修复与待复核）"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_dev_verify_fix",
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "openWorldHint": False},
        "description": "【开发模式专用】由接入的 AI 在修复完成后重新核验该问题是否真正修复达标。只有 verified=true 核验通过后，工作站面板才允许开发者确认消除该自检问题并释放关联快照。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "issueId": {"type": "string", "description": "自检问题 ID"},
                "verified": {"type": "boolean", "description": "是否已复核确认修复完成"},
                "evidence": {"type": "string", "description": "复核验证依据（实测结果、测试输出或检查结论）"},
                "remainingIssues": {"type": "string", "description": "若未通过，说明仍存在的遗留问题"},
            },
            "required": ["issueId", "verified", "evidence"],
            "additionalProperties": False,
        },
    },
    {
        "name": "gis_session_control",
        "description": "【首调入口 · 软件MCP能力清单与会话控制】任何接入方（AI / Agent / Codex / Grok CLI / Harness / IDE / 外部 MCP）接入本软件或动任何代码前第一步必须调用 action='status'，获取完整能力清单（capabilityManifest）、通用防盲写协同契约、当前模式、执行节奏、三级自修策略与知识库摘要；亦支持使用加密凭据安全重登（relogin_remembered）与刷新前端界面（reload_ui）。注意：执行节奏（pacing）属于用户治理权限，AI 无权通过 set_pacing 修改。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["status", "set_pacing", "relogin_remembered", "reload_ui"],
                    "description": "控制动作",
                },
                "pacing": {
                    "type": "string",
                    "enum": ["fast", "demo", "optimize"],
                    "description": "仅 action=set_pacing 时有效：fast 为极速直达，demo 为 400ms 演示高亮，optimize 为开发模式深度优化（事前多轮推演+边用边检）",
                },
            },
            "required": ["action"],
        },
    },
    {
        "name": "gis_kb_query",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "【动代码前必调 · 避坑与思维黄金知识库】按模块或关键字查询内置黄金库与本机演化库中的踩坑经验、AI 思考纪律铁律（module='ai_thinking_discipline'）与交互热路径。任何接入方（AI / CLI / IDE / 外部 MCP）修改本软件任何源码前必须先调用本工具，严禁盲写踩重复坑。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "module": {"type": "string", "description": "模块名（如 ai_thinking_discipline / file_browser / edit_sessions / layer_tree / ui_system / mcp）"},
                "query": {"type": "string", "description": "关键词筛选"},
                "kind": {"type": "string", "enum": ["", "pitfall", "hotpath", "rule", "perf"], "description": "词条类型"},
                "limit": {"type": "integer", "description": "返回条数上限（默认 20）"},
            },
        },
    },
    {
        "name": "gis_kb_save",
        "description": "【开发模式 · 避坑与加速知识库】仅在提炼出长期可复用的规则/避坑经验/热路径时主动调用（禁止写入一次性已修工单或流水账）。必须明确区分 scope：产品通用铁律与全站规范写 golden（随发包共享），仅本机环境/本机私有外置插件专属避坑/临时观察项写 local（仅本机生效）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "module": {"type": "string", "description": "所属模块名"},
                "kind": {"type": "string", "enum": ["pitfall", "hotpath", "rule", "perf"], "description": "词条类型"},
                "title": {"type": "string", "description": "简明可复用的中文标题（严禁写“某文件存在N处待修”等一次性工单标题）"},
                "symptom": {"type": "string", "description": "踩坑现象或摩擦点"},
                "rootCause": {"type": "string", "description": "根因分析"},
                "rule": {"type": "string", "description": "精炼可执行的铁律或热路径解法"},
                "sourceIssueId": {"type": "string", "description": "关联的自检问题 ID（可选）"},
                "scope": {"type": "string", "enum": ["golden", "local"], "description": "必填写入层级：golden=产品通用铁律/全站规范（随软件发包共享）；local=仅本机环境特征、本机私有外置插件专属避坑或临时候选经验"},
            },
            "required": ["module", "title", "rule", "scope"],
        },
    },
    {
        "name": "gis_plugin_plan",
        "description": "【创造模式专用】设计蓝图门禁：在创建或派生插件前登记 UI 形态（ribbon.button/panel.right/panel.left/dialog.modal/window.detached）、复用的核心 API 与第三方依赖合规预审。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "pluginId": {"type": "string", "description": "插件唯一标识（小写字母开头，如 taizhou.parcel-check）"},
                "name": {"type": "string", "description": "插件中文名称"},
                "category": {"type": "string", "description": "Ribbon 拓展分类名"},
                "uiSlot": {"type": "string", "enum": ["ribbon.button", "panel.right", "panel.left", "dialog.modal", "window.detached"]},
                "description": {"type": "string"},
                "coreApis": {"type": "array", "items": {"type": "string"}},
                "thirdPartyDeps": {"type": "array", "items": {"type": "string"}},
                "derivedFrom": {"type": "string", "description": "若为二次开发派生，填写源插件 ID"},
            },
            "required": ["pluginId", "name", "uiSlot"],
        },
    },
    {
        "name": "gis_plugin_scaffold",
        "description": "【创造模式专用】在 plugins/<pluginId>/ 沙箱内生成标准 Drop-In 插件脚手架（manifest.json、plugin.js、plugin.css、backend.py）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "pluginId": {"type": "string"},
                "name": {"type": "string"},
                "category": {"type": "string"},
                "description": {"type": "string"},
                "author": {"type": "string"},
                "uiSlot": {"type": "string", "enum": ["ribbon.button", "panel.right", "panel.left", "dialog.modal", "window.detached"]},
                "withBackend": {"type": "boolean"},
            },
            "required": ["pluginId", "name"],
        },
    },
    {
        "name": "gis_plugin_write_file",
        "description": "【创造模式专用】沙箱写入插件内部文件（严格限定在 plugins/<pluginId>/ 目录内，绝不允许触碰内核文件）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "pluginId": {"type": "string"},
                "relPath": {"type": "string", "description": "插件目录内相对路径，如 plugin.js / plugin.css / backend.py / recipes.json"},
                "content": {"type": "string"},
            },
            "required": ["pluginId", "relPath", "content"],
        },
    },
    {
        "name": "gis_plugin_fork",
        "description": "【创造模式专用】基于已有插件派生（Fork）新插件进行二次开发，原插件保持 100% 完好并在 manifest.json 记录 derivedFrom。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sourceId": {"type": "string", "description": "源插件 ID"},
                "targetId": {"type": "string", "description": "新派生插件 ID"},
                "newName": {"type": "string", "description": "新插件中文名"},
                "description": {"type": "string"},
            },
            "required": ["sourceId", "targetId"],
        },
    },
    {
        "name": "gis_plugin_validate",
        "description": "校验插件 manifest、JS 禁用弹窗检查、Python 语法及 --gw-* 主题令牌规范。",
        "inputSchema": {
            "type": "object",
            "properties": {"pluginId": {"type": "string"}},
            "required": ["pluginId"],
        },
    },
    {
        "name": "gis_plugin_reload",
        "description": "热重载外置插件注册表与后端模块（无需重启工作站）。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "gis_plugin_export",
        "description": "将指定插件打包为便携 .gwplugin.zip（可复制到任意工作站即插即用）。",
        "inputSchema": {
            "type": "object",
            "properties": {"pluginId": {"type": "string"}},
            "required": ["pluginId"],
        },
    },
    {
        "name": "gis_plugin_install_dep",
        "description": "【创造模式 · L2 审批门禁】为指定插件隔离安装开源且符合国产化/信创要求的 Python 第三方依赖至 plugins/<id>/.deps/。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "pluginId": {"type": "string"},
                "package": {"type": "string", "description": "PyPI 包名或版本约束，如 openpyxl / dmPython"},
                "license": {"type": "string", "description": "可选：开源许可证声明（MIT/Apache-2.0/BSD-3-Clause/MulanPSL-2.0）"},
            },
            "required": ["pluginId", "package"],
        },
    },
    {
        "name": "gis_skill_list",
        "description": "【动代码前必调 · 架构与 UI 规范 Skill 中心】列出工作站内置与用户自定义权威规范（UI 美学、GIS 引擎、插件 SDK/蓝图、4D 自检、合规与 MCP 协议），支持按任务意图自动推荐。修改界面、GIS 内核或插件前先查规范再动手。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "可选关键字筛选"},
                "intent": {"type": "string", "description": "可选任务意图描述，自动推荐最匹配的 Skill"},
            },
        },
    },
    {
        "name": "gis_skill_read",
        "description": "【Skill 中心】读取指定 Skill 的完整规范内容。",
        "inputSchema": {
            "type": "object",
            "properties": {"skillId": {"type": "string"}},
            "required": ["skillId"],
        },
    },
    {
        "name": "gis_recipe_list",
        "description": "【MCP 永久加速引擎】列出当前可用的三级继承加速配方（内置黄金基线 / 插件自带 / 本机沉淀）与交互耗时统计。",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string"}},
        },
    },
    {
        "name": "gis_recipe_run",
        "description": "【MCP 永久加速引擎】按配方 ID 与参数一键执行已验证的多步加速配方（仍严格遵守 L2/L3 审批门禁）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "recipeId": {"type": "string"},
                "params": {"type": "object", "description": "可选参数键值映射"},
            },
            "required": ["recipeId"],
        },
    },
    {
        "name": "gis_dev_ui_audit",
        "description": "【开发模式 · 4D 主动自检】对当前工作站实时 DOM 执行自动化美感与性能检测（超长滚动条、水平溢出、夜间对比度、渲染耗时与 MCP 摩擦统计）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "autoReport": {"type": "boolean", "description": "是否将超标 P0/P1 问题自动写入持久化开发自检清单（默认 false 仅返回报告）"},
            },
        },
    },
    {
        "name": "gis_agent_prepare_context",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "description": "【本地研发 Agent · 一键开单上下文简报（优先首调）】单次调用替代 5 步手工前置探测：自动打包实时运行态摘要、ai_thinking_discipline 与目标模块 golden_kb 避坑铁律、推荐 Skill、挂起自检缺陷、源码与 release 差异状态及脱敏日志/心跳停滞诊断。任何外部 AI 动代码前优先调用本工具。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "module": {"type": "string", "description": "目标模块名（如 mcp / symbol / layout / annotation / editor / file_browser）"},
                "intent": {"type": "string", "description": "当前任务意图简述，用于精准召回 KB 与推荐 Skill"},
                "includeLogs": {"type": "boolean", "description": "是否扫描近期日志报错与心跳停滞（默认 true）"},
            },
        },
    },
    {
        "name": "gis_agent_deliver_and_verify",
        "description": "【本地研发 Agent · 智能交付守护与只读体检官（改码后必调）】自动执行源码与 release\\ 字节级差异识别、全量 py_compile 与核心 JS 语法门禁、同步 release\\、契约回归门禁、智能决策（仅前端改动自动 reload_ui；后端改动自动签发 90s DPAPI 续期令牌并标记 restartRequired）、4D UI 审计、日志报错扫描与脱敏 Episode 飞轮沉淀。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "mode": {
                    "type": "string",
                    "enum": ["check_only", "sync_and_verify"],
                    "description": "check_only=纯只读体检与差异诊断；sync_and_verify=通过语法门禁后同步 release\\ 并自动热刷或签发重启令牌",
                },
                "autoReloadUi": {"type": "boolean", "description": "仅前端/资源变动时是否自动执行 reload_ui（默认 true）"},
                "runUiAudit": {"type": "boolean", "description": "是否执行 4D UI 审计（默认 true）"},
                "runContractGate": {"type": "boolean", "description": "是否执行隔离进程 MCP 契约回归门禁（默认 true）"},
                "captureVisual": {"type": "boolean", "description": "是否顺带抓取地图画布实机视觉截图（默认 false）"},
                "recordEpisode": {"type": "boolean", "description": "是否向 GW-Data/dev_agent/episodes.jsonl 写入脱敏交付样本（默认 true）"},
                "kbContribution": {
                    "type": "object",
                    "description": "可选：本次改动提炼出的长期可复用铁律/避坑经验；传入后将在同步 release\\ 前直接写入 golden_kb（双写开发目录与 release\\）或 local_kb，并立即刷新 kb_ranker 微型模型",
                    "properties": {
                        "module": {"type": "string"},
                        "title": {"type": "string"},
                        "rule": {"type": "string"},
                        "kind": {"type": "string", "enum": ["pitfall", "hotpath", "rule", "perf"]},
                        "scope": {"type": "string", "enum": ["golden", "local"]},
                        "symptom": {"type": "string"},
                        "rootCause": {"type": "string"},
                    },
                },
                "devIssues": {
                    "type": "array",
                    "description": "可选：本次排查/交付顺手发现并需写入持久化开发自检的问题清单（每项仅 title 与 message 必填，其余自动补齐）",
                    "items": {
                        "type": "object",
                        "properties": {
                            "title": {"type": "string"},
                            "message": {"type": "string"},
                            "category": {"type": "string"},
                            "severity": {"type": "string", "enum": ["high", "medium", "low"]},
                            "source": {"type": "string"},
                            "rootCause": {"type": "string"},
                            "proposal": {"type": "string"},
                            "reproSteps": {"type": "string"},
                            "expected": {"type": "string"},
                            "actual": {"type": "string"},
                        },
                        "required": ["title", "message"],
                    },
                },
            },
        },
    },
    {
        "name": "gis_ui_gate_run",
        "description": "【开发模式 · 开源 UI 实机视觉回归门禁】调用本机 Edge/Chrome + Playwright + pixelmatch + axe-core 对核心界面/弹窗执行真实渲染回归、几何硬红线、像素差异比对，并直接以 MCP 原生 ImageContent 回传实机截图或红框差异图。通过后自动记入本会话交付视觉凭证。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "cases": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "回归用例列表，可选 main / symbol_workbench / symbol_editor / layout（默认 main, symbol_workbench, symbol_editor）",
                },
                "lockBaseline": {"type": "boolean", "description": "若当前几何与运行时均 0 报错，是否将本轮截图锁定为 pixelmatch 基线图（默认 false）"},
                "threshold": {"type": "number", "description": "pixelmatch 像素差异率阈值（默认 0.03 即 3%）"},
                "runAxe": {"type": "boolean", "description": "是否执行 axe-core 无障碍与表单规范扫描（默认 true）"},
                "includeImages": {"type": "boolean", "description": "是否通过 MCP 原生 ImageContent 回传差异图/截图（默认 true）"},
            },
        },
    },
    {
        "name": "gis_dev_plan",
        "description": "【开发模式 · 阶段切片与边做边演契约】登记新功能/改造的真实数据 Schema、UI 形态与原子切片清单（create），每完成一个切片并热刷新实机演示后推进状态留痕（advance），避免一次性盲改大段代码跑偏。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["create", "advance", "status", "clear"], "description": "create=立项建切片；advance=推进切片验收状态；status=查看进度；clear=清空归档"},
                "title": {"type": "string", "description": "任务标题（action=create 必填）"},
                "scope": {"type": "string", "enum": ["frontend", "backend", "plugin", "mixed"], "description": "改动范围"},
                "dataSchemaProbe": {"type": "string", "description": "真实数据 Schema/图层字段探测结论"},
                "uiTarget": {"type": "string", "description": "目标界面/弹窗标识"},
                "slices": {
                    "type": "array",
                    "description": "原子切片列表（每项含 id, title, acceptance）",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "title": {"type": "string"},
                            "acceptance": {"type": "string"},
                        },
                    },
                },
                "sliceId": {"type": "string", "description": "action=advance 时要更新的切片 ID（留空自动取下一个待办切片）"},
                "status": {"type": "string", "enum": ["pending", "in_progress", "demoed", "verified", "blocked"], "description": "action=advance 时的目标状态"},
                "evidence": {"type": "string", "description": "实机演示/验收依据"},
                "visualVerified": {"type": "boolean", "description": "该切片是否已通过 capture_visual 或 gis_ui_gate_run 视觉核验"},
            },
            "required": ["action"],
        },
    },
]


_RISK_RANK = {"L0": 0, "L1": 1, "L2": 2, "L3": 3}

def _is_probe_step(tool_name: str, args: dict) -> bool:
    if tool_name in ("gis_get_state", "gis_list_commands", "gis_check_file_access", "gis_gw_data_list", "gis_dev_list_issues", "gis_kb_query"):
        return True
    if tool_name == "gis_dialog_action" and str(args.get("action") or "inspect") == "inspect":
        return True
    if tool_name == "gis_canvas_action" and str(args.get("action") or "get_viewport") in ("get_viewport", "capture_visual", "inspect_render", "wait_idle"):
        return True
    return False


def _humanize_activity(tool_name: str, args: dict, summary: str, result_obj: dict, ok: bool, dur: int) -> tuple[str, str, str]:
    custom_title = str(args.get("activityTitle") or "").strip()[:80]
    custom_purpose = str(args.get("purpose") or "").strip()[:160]
    err = str(result_obj.get("error") or "").strip()[:160]

    if tool_name == "gis_add_local_data":
        fname = Path(str(args.get("path") or "")).name or "本地数据"
        title = custom_title or f"加载本地数据：{fname}"
        purpose = custom_purpose or "将指定 GIS 数据加载到当前地图文档"
    elif tool_name == "gis_run_command":
        cid = str(args.get("commandId") or "")
        title = custom_title or (summary if summary and not summary.startswith("执行工作站命令") else f"执行功能：{cid}")
        purpose = custom_purpose or "触发工作站功能命令以推进当前任务"
    elif tool_name == "gis_dialog_action":
        act = str(args.get("action") or "inspect")
        if act == "batch":
            n = int(result_obj.get("completedSteps") or len(args.get("steps") or []))
            title = custom_title or f"连续界面操作（{n} 步）"
            purpose = custom_purpose or "批量执行界面点击、填表或目录浏览，减少等待时间"
        elif act in ("fill", "fill_prompt"):
            title = custom_title or "填写表单参数"
            purpose = custom_purpose or "在当前窗口填入项目或参数信息"
        elif act in ("click", "dblclick"):
            tgt = str(result_obj.get("targetText") or args.get("text") or "界面按钮")[:36]
            title = custom_title or f"界面操作：{tgt}"
            purpose = custom_purpose or "在工作站窗口中切换、选择或打开目标项"
        elif act == "confirm":
            title = custom_title or "确认提交窗口"
            purpose = custom_purpose or "确认当前弹窗配置并执行下一步"
        elif act == "cancel":
            title = custom_title or "关闭当前窗口"
            purpose = custom_purpose or "返回主工作区或取消当前面板"
        else:
            title = custom_title or f"界面交互（{act}）"
            purpose = custom_purpose or "操控工作站界面控件完成当前步骤"
    elif tool_name == "gis_canvas_action":
        act = str(args.get("action") or "get_viewport")
        tgt_cn = "制图布局画布" if str(args.get("target") or "map") == "layout" else "地图画布"
        title = custom_title or f"操作{tgt_cn}"
        purpose = custom_purpose or f"在{tgt_cn}中调整视图或执行交互（{act}）"
    elif tool_name == "gis_dev_report_issue":
        title = custom_title or f"记录开发自检问题：{str(args.get('title') or '')[:32]}"
        purpose = custom_purpose or "将实测发现的缺陷/体验问题持久化写入开发自检清单"
    elif tool_name == "gis_agent_prepare_context":
        mod_lbl = str(args.get("module") or "全局")[:24]
        title = custom_title or f"[Agent] 开单上下文简报：{mod_lbl}"
        purpose = custom_purpose or "一键汇总运行态、避坑知识库、Skill、挂起缺陷与日志诊断"
    elif tool_name == "gis_agent_deliver_and_verify":
        m_lbl = "同步交付+体检" if str(args.get("mode") or "") == "sync_and_verify" else "只读体检"
        title = custom_title or f"[Agent] {m_lbl}"
        purpose = custom_purpose or "执行语法门禁、release 同步、热刷/重启判定、4D 审计与脱敏样本沉淀"
    elif tool_name in ("gis_audit_get_bundle", "gis_audit_submit_review"):
        title = custom_title or "开发自检审核分析"
        purpose = custom_purpose or "分析异常现场并提交改进建议供开发者裁决"
    else:
        title = custom_title or (summary[:48] if summary else "读取工作区信息")
        purpose = custom_purpose or "检查当前地图、图层或可用命令状态"

    if ok:
        if tool_name == "gis_dialog_action" and str(args.get("action") or "") == "batch":
            c = int(result_obj.get("completedSteps") or 0)
            t = int(result_obj.get("totalSteps") or c)
            res_text = f"已完成 {c}/{t} 步（耗时 {dur}ms）"
        else:
            res_text = f"已完成（耗时 {dur}ms）"
    else:
        res_text = f"未完成：{err or '执行失败'}"
    return title, purpose, res_text


def _record_user_activity(tool_name: str, args: dict, risk: str, summary: str, result_obj: dict, ok: bool, dur: int) -> None:
    now = time.time()
    is_probe = _is_probe_step(tool_name, args)
    step_rec = {
        "tool": tool_name,
        "summary": summary[:120],
        "status": "ok" if ok else "error",
        "durationMs": dur,
        "time": now,
    }
    with _LOCK:
        # Fold pure read-only probes into the latest recent activity if within 20s
        if is_probe and ok and _USER_ACTIVITIES and (now - float(_USER_ACTIVITIES[0].get("updatedAt") or 0) <= 20.0):
            top = _USER_ACTIVITIES[0]
            top["rawSteps"].append(step_rec)
            top["stepCount"] = len(top["rawSteps"])
            top["durationMs"] = int(top.get("durationMs") or 0) + dur
            top["updatedAt"] = now
            return

        title, purpose, res_text = _humanize_activity(tool_name, args, summary, result_obj, ok, dur)
        custom_title = str(args.get("activityTitle") or "").strip()

        # Merge consecutive dialog UI micro-steps within 12s when no distinct custom title is set
        can_merge = (
            tool_name == "gis_dialog_action"
            and not is_probe
            and str(args.get("action") or "") != "batch"
            and _USER_ACTIVITIES
            and _USER_ACTIVITIES[0].get("groupKey") == "ui_flow"
            and (now - float(_USER_ACTIVITIES[0].get("updatedAt") or 0) <= 12.0)
            and (not custom_title or custom_title == _USER_ACTIVITIES[0].get("title"))
        )
        if can_merge:
            top = _USER_ACTIVITIES[0]
            top["rawSteps"].append(step_rec)
            top["stepCount"] = len(top["rawSteps"])
            top["durationMs"] = int(top.get("durationMs") or 0) + dur
            top["updatedAt"] = now
            if _RISK_RANK.get(risk, 0) > _RISK_RANK.get(top.get("riskLevel", "L0"), 0):
                top["riskLevel"] = risk
            if not ok:
                top["status"] = "error"
                top["result"] = res_text
            else:
                top["result"] = f"已完成（共 {top['stepCount']} 步，耗时 {top['durationMs']}ms）"
            if custom_title:
                top["title"] = custom_title
            if args.get("purpose"):
                top["purpose"] = str(args.get("purpose"))[:160]
            return

        act_entry = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "groupKey": "ui_flow" if (tool_name == "gis_dialog_action" and not is_probe) else tool_name,
            "title": title,
            "purpose": purpose,
            "result": res_text,
            "status": "ok" if ok else "error",
            "riskLevel": risk,
            "stepCount": 1,
            "durationMs": dur,
            "time": now,
            "updatedAt": now,
            "rawSteps": [step_rec],
        }
        _USER_ACTIVITIES.insert(0, act_entry)
        if len(_USER_ACTIVITIES) > 200:
            del _USER_ACTIVITIES[200:]


_REALTIME_FLAW_WINDOW_SEC = 900.0
_REALTIME_FLAW_HISTORY: dict[str, list[float]] = {}


def _is_synthetic_smoke_target(args: dict, err_text: str) -> bool:
    blob = " ".join([
        str(args.get("selector") or ""),
        str(args.get("text") or ""),
        str(err_text or ""),
    ]).lower()
    return any(tok in blob for tok in ("nonexistent", "smoke-check", "smoke_check", "gw-nonexistent"))


def _enrich_realtime_anomaly_feedback(tool_name: str, act: str, args: dict, res: dict, elapsed_ms: float) -> dict:
    """Real-time anomaly scoring, error_recipe_matcher lookup, and auto-escalation for interactive MCP tools."""
    if not isinstance(res, dict) or res.get("needsApproval"):
        return res
    is_err = not bool(res.get("ok", True))
    runtime_errs = res.get("runtimeErrors") if isinstance(res.get("runtimeErrors"), list) else []
    logic_inc = res.get("logicInconsistency") if isinstance(res.get("logicInconsistency"), dict) else None
    d = res.get("delta") if isinstance(res.get("delta"), dict) else {}
    delta_empty = bool(
        tool_name == "gis_dialog_action"
        and res.get("ok")
        and act in ("click", "dblclick", "confirm")
        and not d.get("openDialogCount")
        and not d.get("activeRibbonTab")
        and not d.get("toastText")
        and d.get("layerCount") is None
    )
    should_analyze = is_err or delta_empty or bool(runtime_errs) or bool(logic_inc) or elapsed_ms >= 3500.0
    if not should_analyze:
        return res

    err_msg = str(res.get("error") or "").strip()
    diag_obj = res.get("diagnostic") if isinstance(res.get("diagnostic"), dict) else {}
    diag_reason = str(diag_obj.get("reason") or "").strip()
    rt_first_msg = ""
    if runtime_errs:
        first_rt = runtime_errs[0] if isinstance(runtime_errs[0], dict) else {}
        rt_first_msg = str(first_rt.get("message") or first_rt.get("kind") or "").strip()
    inc_reason = str((logic_inc or {}).get("reason") or "").strip()
    target_hint = str(res.get("targetText") or args.get("text") or args.get("selector") or args.get("target") or "").strip()
    ev_txt = " ".join(p for p in [tool_name, act, err_msg, diag_reason, rt_first_msg, inc_reason, target_hint] if p).strip()

    is_flaw = False
    an: dict | None = None
    matched_recipes: list[dict] = []
    try:
        import micro_models
        mdir = gw_data_manager.GW_DATA_ROOT / "models"
        scorer = micro_models.get_ui_flow_anomaly_scorer(mdir)
        if scorer is not None:
            an = scorer.score_event(ev_txt, action=act, ok=bool(res.get("ok", True)), delta_empty=delta_empty, elapsed_ms=elapsed_ms)
            is_flaw = an.get("severity") in ("flaw", "watch")
            micro_models.record_inference_stat(
                mdir,
                "ui_flow_anomaly_scorer",
                calls=1,
                flawsDetected=1 if is_flaw else 0,
                jitterFiltered=0 if is_flaw else 1,
            )
            if is_flaw:
                res["uiAnomalyFeedback"] = an
                micro_models.record_ui_friction_event(mdir, {
                    "tool": tool_name,
                    "action": act,
                    "ok": bool(res.get("ok", True)),
                    "label": an.get("severity") or "watch",
                    "text": ev_txt[:260],
                    "elapsedMs": round(elapsed_ms, 1),
                })
        if is_flaw or is_err or runtime_errs or logic_inc:
            rec_model = micro_models.get_error_recipe_matcher(mdir)
            if rec_model is not None and ev_txt:
                mod_hint = "layout" if str(args.get("target") or "") == "layout" or "layout" in ev_txt.lower() else "mcp"
                raw_matches = rec_model.match(ev_txt, module=mod_hint, top_k=2) or []
                micro_models.record_inference_stat(mdir, "error_recipe_matcher", calls=1, matched=len(raw_matches))
                matched_recipes = [
                    {
                        "title": str(m.get("title") or "")[:100],
                        "rootCause": str(m.get("rootCause") or "")[:160],
                        "fixRecipe": str(m.get("fixRecipe") or "")[:240],
                        "score": m.get("score"),
                    }
                    for m in raw_matches[:2]
                    if isinstance(m, dict)
                ]
    except Exception:
        pass

    if is_flaw or is_err or runtime_errs or logic_inc:
        rt_diag: dict = {
            "tool": tool_name,
            "action": act,
            "elapsedMs": round(elapsed_ms, 1),
        }
        if runtime_errs:
            rt_diag["runtimeErrorCount"] = int(res.get("runtimeErrorCount") or len(runtime_errs))
            rt_diag["runtimeErrors"] = runtime_errs[:3]
        if logic_inc:
            rt_diag["logicInconsistency"] = logic_inc
        if matched_recipes:
            rt_diag["matchedRecipes"] = matched_recipes
        res["realtimeDiagnostic"] = rt_diag

    # Dev-mode real-time auto-escalation: file severe runtime errors immediately & repeated flaws (>=2 in 15m)
    if dev_mode_auth.any_dev_mode_active() and not _is_synthetic_smoke_target(args, ev_txt):
        severe_rt = [
            e for e in runtime_errs
            if isinstance(e, dict) and (
                str(e.get("kind") or "") in ("window_error", "unhandled_rejection", "api_5xx")
                or int(e.get("count") or 1) >= 3
            )
        ]
        if severe_rt or int(res.get("runtimeErrorCount") or len(runtime_errs)) >= 3:
            top_e = severe_rt[0] if severe_rt else (runtime_errs[0] if isinstance(runtime_errs[0], dict) else {})
            e_kind = str(top_e.get("kind") or "runtime_error")
            e_msg = str(top_e.get("message") or rt_first_msg or "前端运行时异常")[:240]
            prop = matched_recipes[0]["fixRecipe"] if matched_recipes else "根据 runtimeErrors 与后端日志定位根因并修复，避免静默报错"
            try:
                rec = report_dev_issue({
                    "title": f"实时拦截运行时异常：{e_kind}"[:120],
                    "message": e_msg,
                    "category": "bug",
                    "kind": "runtime_error",
                    "severity": "high",
                    "source": "mcp.realtime_sentinel",
                    "reproSteps": f"{tool_name}({act}) target={target_hint}",
                    "actual": e_msg,
                    "rootCause": f"{tool_name}.{act} 执行期间触发 {e_kind}（累计 {int(res.get('runtimeErrorCount') or len(runtime_errs))} 条）",
                    "proposal": prop,
                })
                if isinstance(rec, dict) and rec.get("id"):
                    res["_realtimeAutoFiled"] = {"id": rec["id"], "title": rec.get("title"), "reason": "runtime_error"}
            except Exception:
                pass
        elif is_flaw and is_err:
            now = time.time()
            norm_key = f"{tool_name}|{act}|{diag_reason or err_msg[:60]}"
            with _LOCK:
                hist = [t for t in _REALTIME_FLAW_HISTORY.get(norm_key, []) if now - t <= _REALTIME_FLAW_WINDOW_SEC]
                hist.append(now)
                _REALTIME_FLAW_HISTORY[norm_key] = hist
                repeat_cnt = len(hist)
            if repeat_cnt >= 2:
                prop = matched_recipes[0]["fixRecipe"] if matched_recipes else "检查对应 MCP 工具边界防呆或目标控件可见性/前置条件"
                try:
                    rec = report_dev_issue({
                        "title": f"高频交互摩擦：{tool_name}.{act} 连续失败"[:120],
                        "message": err_msg[:300] or ev_txt[:300],
                        "category": "ux",
                        "kind": "mcp_friction",
                        "severity": "medium",
                        "source": "mcp.friction_escalation",
                        "reproSteps": f"15分钟内连续 {repeat_cnt} 次触发：{tool_name}({act}) {target_hint}",
                        "actual": err_msg[:300],
                        "rootCause": diag_reason or f"{tool_name}.{act} 连续失败/超时",
                        "proposal": prop,
                    })
                    if isinstance(rec, dict) and rec.get("id"):
                        res["_realtimeAutoFiled"] = {"id": rec["id"], "title": rec.get("title"), "reason": "repeated_friction", "repeatCount": repeat_cnt}
                except Exception:
                    pass
    return res



def _capture_workstation_window_b64(crop_rect: dict | None = None, max_width: int = 1200, mime_type: str = "image/png") -> dict:
    """Capture real composited WebView2 pixels of GeoWorkspaceStudio via Win32 PrintWindow(PW_RENDERFULLCONTENT) using pure Python stdlib (zero PIL/numpy dependency)."""
    import base64, ctypes, ctypes.wintypes as wt, struct, zlib
    user32 = ctypes.windll.user32
    gdi32 = ctypes.windll.gdi32
    hwnds: list[int] = []
    def _cb(h, _lp):
        if user32.IsWindowVisible(h):
            buf = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(h, buf, 256)
            if "ZEROGIS" in buf.value or "GeoWorkspaceStudio" in buf.value:
                hwnds.append(h)
        return True
    user32.EnumWindows(ctypes.WINFUNCTYPE(ctypes.c_bool, wt.HWND, wt.LPARAM)(_cb), 0)
    if not hwnds:
        return {"ok": False, "error": "未找到可见的 GeoWorkspaceStudio 主窗口"}
    hwnd = hwnds[0]
    wr = wt.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(wr))
    w, h = wr.right - wr.left, wr.bottom - wr.top
    if w < 40 or h < 40:
        return {"ok": False, "error": f"窗口尺寸异常 ({w}x{h})，可能已最小化"}
    hdc = user32.GetWindowDC(hwnd)
    mfdc = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mfdc, bmp)
    ok = user32.PrintWindow(hwnd, mfdc, 2)  # PW_RENDERFULLCONTENT
    bi = ctypes.create_string_buffer(40)
    struct.pack_into("<IiiHHIIiiII", bi, 0, 40, w, -h, 1, 32, 0, 0, 0, 0, 0, 0)
    raw = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(mfdc, bmp, 0, h, raw, bi, 0)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mfdc)
    user32.ReleaseDC(hwnd, hdc)
    if not ok:
        return {"ok": False, "error": "PrintWindow 采集失败"}
    mv = memoryview(raw).cast("B")
    x0, y0, x1, y1 = 0, 0, w, h
    if isinstance(crop_rect, dict) and crop_rect.get("width", 0) >= 30 and crop_rect.get("height", 0) >= 30:
        win_in_w = max(1.0, float(crop_rect.get("winInnerW") or w))
        win_in_h = max(1.0, float(crop_rect.get("winInnerH") or h))
        sx = w / win_in_w
        sy = h / win_in_h
        pad = 16
        cx0 = max(0, int(round(float(crop_rect.get("x", 0)) * sx)) - pad)
        cy0 = max(0, int(round(float(crop_rect.get("y", 0)) * sy)) - pad)
        cx1 = min(w, int(round((float(crop_rect.get("x", 0)) + float(crop_rect.get("width", 0))) * sx)) + pad)
        cy1 = min(h, int(round((float(crop_rect.get("y", 0)) + float(crop_rect.get("height", 0))) * sy)) + pad)
        if cx1 - cx0 >= 40 and cy1 - cy0 >= 40:
            x0, y0, x1, y1 = cx0, cy0, cx1, cy1
    cw, ch = x1 - x0, y1 - y0
    mw = max(120, min(1600, int(max_width or 1200)))
    if cw > mw:
        out_w = mw
        out_h = max(1, int(round(ch * (mw / cw))))
    else:
        out_w, out_h = cw, ch
    # Fast pure-Python BGRA->RGB + nearest downscale + pixel health stats
    rows = []
    black_cnt = 0
    white_cnt = 0
    sample_cnt = 0
    sum_l = 0
    sum_l2 = 0
    x_map = [x0 + int(ix * cw / out_w) for ix in range(out_w)]
    stride = w * 4
    for iy in range(out_h):
        sy_i = y0 + int(iy * ch / out_h)
        row_base = sy_i * stride
        row_buf = bytearray(1 + out_w * 3)
        row_buf[0] = 0  # PNG filter type 0
        dst = 1
        do_stat = (iy % 4 == 0)
        for ix, sx_i in enumerate(x_map):
            off = row_base + sx_i * 4
            b = mv[off]
            g = mv[off + 1]
            r = mv[off + 2]
            row_buf[dst] = r
            row_buf[dst + 1] = g
            row_buf[dst + 2] = b
            dst += 3
            if do_stat and (ix % 4 == 0):
                sample_cnt += 1
                if r < 12 and g < 12 and b < 12:
                    black_cnt += 1
                elif r > 245 and g > 245 and b > 245:
                    white_cnt += 1
                lum = (r + g + b) // 3
                sum_l += lum
                sum_l2 += lum * lum
        rows.append(bytes(row_buf))
    def _png_chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", out_w, out_h, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"".join(rows), level=6)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")
    b64 = base64.b64encode(png_bytes).decode("ascii")
    sc = max(1, sample_cnt)
    mean_l = sum_l / sc
    var_l = max(0.0, (sum_l2 / sc) - (mean_l * mean_l))
    std_val = var_l ** 0.5
    black_ratio = black_cnt / sc
    white_ratio = white_cnt / sc
    return {
        "ok": True,
        "width": out_w,
        "height": out_h,
        "mimeType": "image/png",
        "imageBase64": b64,
        "captureEngine": "win32_printwindow_stdlib_png",
        "pixelStats": {
            "width": out_w,
            "height": out_h,
            "nonTransparentRatio": 1.0,
            "blackRatio": round(black_ratio, 4),
            "whiteRatio": round(white_ratio, 4),
            "std": round(std_val, 2),
            "isBlank": std_val < 2.0,
            "isAllBlack": black_ratio > 0.98,
        },
    }

def _execute_tool(name: str, args: dict) -> dict:
    t0 = time.time()
    mode_now = "dev" if dev_mode_auth.any_dev_mode_active() else "user"
    args = args if isinstance(args, dict) else {}

    safe_args = _redact_sensitive_obj(args)

    def _finish(result_obj: dict, risk: str, target: str, summary: str, approval_status: str = "auto", command: str = ""):
        dur = int((time.time() - t0) * 1000)
        ok = bool(result_obj.get("ok", True))
        _record_audit({
            "id": f"aud_{uuid.uuid4().hex[:8]}",
            "time": time.time(),
            "mode": mode_now,
            "tool": name,
            "command": command or name,
            "riskLevel": risk,
            "target": target,
            "summary": summary,
            "approvalStatus": approval_status,
            "status": "ok" if ok else "error",
            "durationMs": dur,
            "error": str(result_obj.get("error") or "")[:300],
        })
        _record_user_activity(name, safe_args, risk, summary, result_obj, ok, dur)
        try:
            sel = str(args.get("selector") or args.get("commandId") or args.get("text") or "")
            mcp_optimizer.record_telemetry(name, dur, ok, selector=sel, error_hint=str(result_obj.get("error") or ""), approval_status=approval_status)
        except Exception:
            pass
        out = dict(result_obj)
        auto_filed = out.pop("_realtimeAutoFiled", None)
        if auto_filed:
            out["realtimeAutoFiled"] = auto_filed
        out["workstationMode"] = mode_now
        out["pacing"] = get_pacing()
        if mode_now == "dev":
            _sev_rank = {"high": 0, "error": 0, "medium": 1, "warn": 1, "low": 2}
            with _LOCK:
                _ensure_dev_issues_loaded_locked()
                pol = _DEV_AUTO_FIX_POLICY
                act_set = (_AI_ACTIONABLE_STATUSES + _AI_AUTOFIX_EXTRA_STATUSES) if _DEV_AI_AUTO_FIX else _AI_ACTIONABLE_STATUSES
                actionable_list = [x for x in _DEV_ISSUES.values() if x.get("status") in act_set]
            actionable_list.sort(key=lambda x: (_sev_rank.get(str(x.get("severity") or "medium").lower(), 1), -float(x.get("lastSeen") or 0)))
            pending_cnt = len(actionable_list)
            out["autoFixPolicy"] = pol
            out["devPendingCount"] = pending_cnt
            triggers = _pending_dev_triggers()
            if triggers:
                out["devAuditTriggers"] = triggers
            if pending_cnt > 0 and pol in ("full_auto", "ai_verified") and name not in ("gis_dev_list_issues", "gis_dev_verify_fix"):
                top_summaries = [
                    {
                        "id": x.get("id"),
                        "severity": x.get("severity"),
                        "title": str(x.get("title") or "")[:80],
                        "message": str(x.get("message") or "")[:120],
                    }
                    for x in actionable_list[:3]
                ]
                out["devPendingSummary"] = top_summaries
                top0 = top_summaries[0]
                out["devHint"] = (
                    f"（开发自检提示：当前为 {pol} 策略，有 {pending_cnt} 项可处理自检问题，"
                    f"首要项「{top0['title']}」：{top0['message'][:70]}；请调用 gis_dev_list_issues 查看并顺手修复、调 gis_dev_verify_fix 核验留痕）"
                )
            elif name in ("gis_plugin_reload", "gis_kb_save") or (name == "gis_session_control" and str(args.get("action") or "").lower() == "reload_ui"):
                out["devHint"] = f"（开发自检提示：当前处于 dev/{pol} 模式，若本次发现或修复了缺陷，请调用 gis_dev_report_issue 记账并用 gis_dev_verify_fix 核验留痕）"

            has_rt_err = bool(out.get("runtimeErrors"))
            has_logic_inc = bool(out.get("logicInconsistency"))
            if (has_rt_err or has_logic_inc or auto_filed) and name not in ("gis_dev_list_issues", "gis_dev_verify_fix", "gis_agent_deliver_and_verify"):
                reasons = []
                if has_rt_err:
                    reasons.append(f"触发 {int(out.get('runtimeErrorCount') or len(out.get('runtimeErrors') or []))} 条前端/接口运行异常")
                if has_logic_inc:
                    reasons.append(f"界面逻辑不一致({out['logicInconsistency'].get('reason') or 'logic_inconsistency'})")
                if auto_filed:
                    reasons.append(f"已自动立案自检缺陷({auto_filed.get('title')})")
                out["actionRequired"] = {
                    "priority": "high" if (has_rt_err or has_logic_inc) else "medium",
                    "reason": "；".join(reasons),
                    "instruction": "【开发模式实时异常拦截】本次操作触发了软件运行异常、逻辑不一致或连续高频摩擦。请先结合 realtimeDiagnostic 与 devPendingSummary 定位并修复该缺陷，核验通过后再继续当前演示或测试。",
                    "autoFiledIssue": auto_filed,
                }
        return out

    if name == "gis_get_state":
        return _finish({"ok": True, "state": dict(_UI_SNAPSHOT)}, "L0", "工作区状态", "读取当前文档、图层与弹窗状态")

    if name == "gis_list_commands":
        res = _dispatch_to_frontend("list_commands", {"query": str(args.get("query") or "")})
        return _finish(res, "L0", "命令目录", "查询核心与 GEP 插件命令清单")

    if name == "gis_check_file_access":
        verdict = gw_data_manager.classify_path_access(
            str(args.get("path") or ""),
            mode=str(args.get("mode") or "read"),
            user_explicit=bool(args.get("userExplicit", False)),
        )
        return _finish({"ok": True, "verdict": verdict}, "L0", str(args.get("path") or ""), f"路径信任圈校验：{verdict['tier']}")

    if name == "gis_gw_data_list":
        return _finish({"ok": True, "gwData": gw_data_manager.summary_and_list()}, "L0", "GW-Data", "查看中间数据占用与生命周期")

    if name == "gis_add_local_data":
        raw_path = str(args.get("path") or "").strip()
        verdict = gw_data_manager.classify_path_access(raw_path, mode="read", user_explicit=bool(args.get("userExplicit", False)))
        if not verdict["allowed"]:
            return _finish({"ok": False, "error": verdict["reason"], "tier": verdict["tier"]}, "L3", raw_path, verdict["reason"], approval_status="blocked_policy")
        approval_st = "auto"
        if verdict["requiresApproval"]:
            approved, reason = _request_approval(
                "add_local_data",
                "加载外部目录 GIS 数据",
                "L2",
                verdict["resolvedPath"],
                verdict["reason"],
                {"path": verdict["resolvedPath"]},
                source_kind="external_file",
            )
            if not approved:
                return _finish({"ok": False, "code": "USER_REJECTED", "error": reason}, "L2", verdict["resolvedPath"], reason, approval_status="rejected")
            approval_st = "approved"
        res = _dispatch_to_frontend("add_local_data", {"path": verdict["resolvedPath"]})
        return _finish(res, "L1" if approval_st == "auto" else "L2", verdict["resolvedPath"], f"加载本地 GIS 数据：{Path(verdict['resolvedPath']).name}", approval_status=approval_st)

    if name == "gis_run_command":
        cid = str(args.get("commandId") or "").strip()
        params = args.get("params") if isinstance(args.get("params"), dict) else {}
        target = str(args.get("target") or cid)
        summary = str(args.get("summary") or f"执行工作站命令：{cid}")
        # Validate any embedded file paths against 3-tier boundary first
        for key in ("path", "inputPath", "outputPath", "targetPath", "savePath"):
            val = params.get(key)
            if isinstance(val, str) and val.strip():
                pmode = "write" if key in ("outputPath", "targetPath", "savePath") else "read"
                v = gw_data_manager.classify_path_access(val, mode=pmode, user_explicit=True)
                if not v["allowed"]:
                    return _finish({"ok": False, "error": v["reason"], "tier": v["tier"]}, "L3", val, v["reason"], approval_status="blocked_policy", command=cid)

        risk, risk_desc = classify_command_risk(cid, params)
        approval_st = "auto"
        if risk in ("L2", "L3"):
            source_kind = "production_db" if any(k in cid.lower() for k in ("database", "sde", "postgis", "oracle", "sqlserver")) else "local_data"
            approved, reason = _request_approval(
                "run_command",
                f"执行 {risk} 操作：{cid}",
                risk,
                target,
                f"{summary}（{risk_desc}）",
                {"commandId": cid, "params": params},
                source_kind=source_kind,
            )
            if not approved:
                return _finish({"ok": False, "code": "USER_REJECTED", "error": reason}, risk, target, reason, approval_status="rejected", command=cid)
            approval_st = "approved"
        res = _dispatch_to_frontend("run_command", {"commandId": cid, "params": params, "riskLevel": risk, "summary": summary})
        return _finish(res, risk, target, summary, approval_status=approval_st, command=cid)

    if name == "gis_dialog_action":
        act = str(args.get("action") or "inspect")
        payload = dict(args)
        payload["action"] = act
        t_batch = time.perf_counter()
        res = _dispatch_to_frontend("dialog_action", payload)
        if (
            isinstance(res, dict)
            and not res.get("ok")
            and not res.get("needsApproval")
            and act in ("click", "dblclick", "right_click", "hover", "fill", "select")
            and not payload.get("ref")
            and (payload.get("text") or payload.get("label") or payload.get("selector"))
        ):
            try:
                import micro_models
                ranker = micro_models.get_mcp_selector_ranker(gw_data_manager.GW_DATA_ROOT / "models")
                if ranker is not None:
                    q_str = " ".join(str(payload.get(k) or "") for k in ("text", "label", "selector")).strip()
                    insp = _dispatch_to_frontend("dialog_action", {"action": "inspect", "scope": payload.get("scope") or "auto"})
                    ctrls = insp.get("controls") if isinstance(insp, dict) and isinstance(insp.get("controls"), list) else []
                    ranked = ranker.rank_candidates(q_str, ctrls, top_k=3) if (q_str and ctrls) else []
                    if ranked and float(ranked[0].get("score") or 0) >= 0.45 and ranked[0].get("ref"):
                        retry_payload = dict(payload)
                        retry_payload.pop("selector", None)
                        retry_payload.pop("text", None)
                        retry_payload.pop("label", None)
                        retry_payload["ref"] = ranked[0]["ref"]
                        retry_res = _dispatch_to_frontend("dialog_action", retry_payload)
                        if isinstance(retry_res, dict) and (retry_res.get("ok") or retry_res.get("needsApproval")):
                            micro_models.record_inference_stat(gw_data_manager.GW_DATA_ROOT / "models", "mcp_selector", calls=1, recovered=1)
                            retry_res["recoveredBy"] = {
                                "engine": "mcp_selector",
                                "matchedRef": ranked[0]["ref"],
                                "matchedText": ranked[0].get("text") or ranked[0].get("label") or "",
                                "score": round(float(ranked[0].get("score") or 0), 3),
                            }
                            res = retry_res
                    elif ranked:
                        micro_models.record_inference_stat(gw_data_manager.GW_DATA_ROOT / "models", "mcp_selector", calls=1, suggestions=1)
                        res["selectorSuggestions"] = [
                            {"ref": x.get("ref"), "text": x.get("text") or x.get("label") or "", "score": round(float(x.get("score") or 0), 3)}
                            for x in ranked[:3]
                        ]
            except Exception:
                pass
        if isinstance(res, dict) and not res.get("needsApproval") and act in ("click", "dblclick", "confirm", "fill", "select", "wait_for", "batch"):
            elapsed_ms = round((time.perf_counter() - t_batch) * 1000.0, 1)
            res = _enrich_realtime_anomaly_feedback("gis_dialog_action", act, payload, res, elapsed_ms)
        if isinstance(res, dict) and res.get("needsApproval") and not payload.get("approvalGranted"):
            req_risk = str(res.get("risk") or "L2").upper()
            if req_risk not in ("L2", "L3"):
                req_risk = "L2"
            req_label = str(res.get("label") or args.get("text") or args.get("selector") or "受保护操作")[:80]
            approved, reason = _request_approval(
                "dialog_action",
                f"执行界面 {req_risk} 操作：{req_label}",
                req_risk,
                req_label,
                f"AI 请求点击受保护按钮「{req_label}」（涉及写库/入库/高危提交，须人工放行）",
                {"action": act, "target": req_label, "scope": str(args.get("scope") or "auto")},
                source_kind="ui_protected_commit",
            )
            if not approved:
                return _finish({"ok": False, "code": "USER_REJECTED", "error": reason}, req_risk, req_label, reason, approval_status="rejected")
            payload["approvalGranted"] = True
            res = _dispatch_to_frontend("dialog_action", payload)
        if act == "batch" and isinstance(res, dict) and res.get("ok") and isinstance(args.get("steps"), list):
            try:
                learned = mcp_optimizer.record_batch_success(
                    args.get("steps") or [],
                    int((time.perf_counter() - t_batch) * 1000),
                    title=str(args.get("activityTitle") or ""),
                    purpose=str(args.get("purpose") or ""),
                )
                if learned:
                    res["learnedRecipeId"] = learned.get("id")
            except Exception:
                pass
        risk = "L0" if act == "inspect" else "L1"
        target = str(args.get("ref") or args.get("text") or args.get("label") or args.get("scope") or "工作站界面")[:80]
        return _finish(res, risk, target, f"通用界面交互：{act}")

    if name == "gis_canvas_action":
        t_canvas = time.perf_counter()
        act = str(args.get("action") or "get_viewport")
        payload = dict(args)
        payload["action"] = act
        res = _dispatch_to_frontend("canvas_action", payload)
        if isinstance(res, dict):
            elapsed_ms = round((time.perf_counter() - t_canvas) * 1000.0, 1)
            res = _enrich_realtime_anomaly_feedback("gis_canvas_action", act, payload, res, elapsed_ms)
        risk = "L0" if act in ("get_viewport", "capture_visual", "inspect_render", "wait_idle") else "L1"
        target = str(args.get("target") or "map")
        if act == "capture_visual" and isinstance(res, dict) and res.get("ok") and res.get("needsNativeWindowCapture"):
            native_cap = _capture_workstation_window_b64(
                crop_rect=res.get("captureRect"),
                max_width=int(res.get("maxWidth") or args.get("maxWidth") or 1200),
                mime_type=str(res.get("mimeType") or "image/png"),
            )
            res.pop("needsNativeWindowCapture", None)
            if native_cap.get("ok"):
                res.update(native_cap)
            else:
                err_txt = str(native_cap.get("error") or "窗口视觉采集失败")
                # Automatic headless Edge fallback when desktop window is minimized
                if any(k in err_txt for k in ("最小化", "160", "过小", "minimized", "PrintWindow")):
                    try:
                        import base64 as _b64
                        import dev_agent as _da_fb
                        fb = _da_fb.run_ui_gate(port=_resolve_live_http_port(), cases=["main"], lock_baseline=False, run_axe=False)
                        shots = fb.get("screenshots") or []
                        if fb.get("ok") and shots and Path(shots[0]["path"]).exists():
                            sp = Path(shots[0]["path"])
                            res["ok"] = True
                            res["width"] = 1440
                            res["height"] = 900
                            res["mimeType"] = "image/png"
                            res["captureEngine"] = "playwright_headless_fallback"
                            res["fallbackNote"] = f"主窗口最小化无法桌面截屏（{err_txt}），已自动降级为无头 Edge 真实渲染截屏"
                            res["pixelStats"] = {"width": 1440, "height": 900, "isBlank": False, "isAllBlack": False}
                            res["imageBase64"] = _b64.b64encode(sp.read_bytes()).decode("ascii")
                        else:
                            res["ok"] = False
                            res["error"] = err_txt
                            res["fallbackHint"] = "主窗口处于最小化状态，请直接调用不受最小化影响的 gis_ui_gate_run 进行无头真实像素回归。"
                    except Exception:
                        res["ok"] = False
                        res["error"] = err_txt
                        res["fallbackHint"] = "主窗口处于最小化状态，请直接调用不受最小化影响的 gis_ui_gate_run 进行无头真实像素回归。"
                else:
                    res["ok"] = False
                    res["error"] = err_txt
        if act == "capture_visual" and isinstance(res, dict) and res.get("ok") and res.get("imageBase64"):
            import base64
            b64 = str(res.pop("imageBase64") or "")
            mime = str(res.get("mimeType") or "image/png")
            ext = "jpg" if "jpeg" in mime else "png"
            try:
                cap_dir = gw_data_manager.GW_DATA_ROOT / "visual_captures"
                cap_dir.mkdir(parents=True, exist_ok=True)
                fname = f"cap_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.{ext}"
                fpath = cap_dir / fname
                fpath.write_bytes(base64.b64decode(b64))
                res["savedPath"] = str(fpath)
            except Exception as ex:
                res["saveError"] = str(ex)
            if args.get("inlineImage", True):
                res["_mcpImages"] = [{"mimeType": mime, "data": b64}]
            pstats = res.get("pixelStats") or {}
            if not pstats.get("isBlank") and not pstats.get("isAllBlack"):
                with _LOCK:
                    _SESSION_DELIVERY_PROOFS["visualProofs"].append({
                        "ts": time.time(),
                        "target": target,
                        "width": res.get("width"),
                        "height": res.get("height"),
                        "savedPath": res.get("savedPath", ""),
                    })
                    _SESSION_DELIVERY_PROOFS["visualProofs"] = _SESSION_DELIVERY_PROOFS["visualProofs"][-20:]
        return _finish(res, risk, f"canvas:{target}", f"画布操控：{target}.{act}")

    if name == "gis_audit_get_bundle":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅在开发模式下允许拉取自检现场包"}, "L0", str(args.get("issueId") or ""), "非开发模式拦截")
        try:
            data = get_dev_audit_bundle(str(args.get("issueId") or ""))
            return _finish({"ok": True, **data}, "L0", str(args.get("issueId") or ""), "子进程只读拉取开发自检快照")
        except ValueError as ex:
            return _finish({"ok": False, "error": str(ex)}, "L0", str(args.get("issueId") or ""), str(ex))

    if name == "gis_audit_submit_review":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅在开发模式下允许提交审核结论"}, "L0", str(args.get("issueId") or ""), "非开发模式拦截")
        try:
            rec = submit_dev_subagent_review(
                str(args.get("issueId") or ""),
                str(args.get("rootCause") or ""),
                str(args.get("proposal") or ""),
                str(args.get("riskNote") or ""),
                str(args.get("confidence") or "medium"),
            )
            return _finish({"ok": True, "issue": rec, "note": "已汇总至工作站右侧面板「待我裁决」队列，等待开发者统一决定"}, "L0", rec["id"], "子进程提交问题审核方案")
        except ValueError as ex:
            return _finish({"ok": False, "error": str(ex)}, "L0", str(args.get("issueId") or ""), str(ex))

    if name == "gis_dev_report_issue":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅在开发模式下允许向开发自检写入问题"}, "L0", "开发自检", "非开发模式拦截")
        rec = report_dev_issue({
            "title": str(args.get("title") or "").strip(),
            "message": str(args.get("message") or "").strip(),
            "category": str(args.get("category") or "ux"),
            "kind": str(args.get("category") or "ux"),
            "severity": str(args.get("severity") or "medium"),
            "source": str(args.get("source") or "ai_self_check"),
            "reproSteps": str(args.get("reproSteps") or ""),
            "expected": str(args.get("expected") or ""),
            "actual": str(args.get("actual") or ""),
            "rootCause": str(args.get("rootCause") or ""),
            "proposal": str(args.get("proposal") or ""),
            "riskNote": str(args.get("riskNote") or ""),
            "confidence": str(args.get("confidence") or "high"),
        })
        if rec.get("status") == "approved_fix" and _DEV_AUTO_FIX_POLICY == "full_auto":
            rnote = "当前为全修复策略（full_auto），该非红区问题已自动置为 approved_fix，可直接顺手修复并调用 gis_dev_verify_fix 自动复核归档"
        elif rec.get("status") == "approved_fix" and _DEV_AUTO_FIX_POLICY == "ai_verified":
            rnote = "当前为已复核策略（ai_verified），该非红区问题已自动置为 approved_fix，可直接顺手修复并调用 gis_dev_verify_fix 提交复核"
        else:
            rnote = "已持久化写入工作站「开发自检」清单，重启软件仍会保留（等待开发者裁决）"
        return _finish({"ok": True, "issue": rec, "note": rnote}, "L0", rec["id"], f"记录开发自检问题：{rec['title']}")

    if name == "gis_dev_list_issues":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅在开发模式下允许查看已批准的自检队列"}, "L0", "开发自检", "非开发模式拦截")
        data = list_approved_dev_issues(str(args.get("status") or "actionable"))
        return _finish({"ok": True, **data}, "L0", "开发自检", f"读取已批准修复/待复核自检清单（{data['count']} 项）")

    if name == "gis_dev_verify_fix":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅在开发模式下允许提交修复复核结论"}, "L0", str(args.get("issueId") or ""), "非开发模式拦截")
        try:
            rec = verify_dev_issue_fix(
                str(args.get("issueId") or ""),
                bool(args.get("verified")),
                str(args.get("evidence") or ""),
                str(args.get("remainingIssues") or ""),
            )
            if bool(args.get("verified")):
                try:
                    import dev_agent
                    dev_agent.record_ai_feedback_overlay(
                        text=f"{rec.get('kind') or 'issue'} {rec.get('title') or ''} {rec.get('message') or ''}",
                        label="code_regression" if rec.get("kind") in ("fetch_network", "js_error", "crash", "python_error") else "runtime_warning",
                        note=f"AI核验反哺:{rec.get('id') or ''}",
                    )
                except Exception:
                    pass
            msg = "全修复模式：AI 复核通过并已自动归档消除（保留历史记录可随时退回重查）" if rec["status"] == "fixed" else ("AI 复核通过，现在可在工作站面板点击「确认消除」" if rec["status"] == "ai_verified" else "AI 复核未通过，已退回已批准待修状态")
            return _finish({"ok": True, "issue": rec, "note": msg}, "L0", rec["id"], f"AI 复核自检修复：{rec['title']}")
        except ValueError as ex:
            return _finish({"ok": False, "error": str(ex)}, "L0", str(args.get("issueId") or ""), str(ex))

    if name == "gis_session_control":
        act = str(args.get("action") or "status").strip().lower()
        if act == "status":
            try:
                import tailscale_manager
                d_st = tailscale_manager.daemon_status()
                persist = tailscale_manager.is_dev_persist_enabled()
            except Exception:
                d_st = {"running": False}
                persist = False
            kb_sum = (lambda: __import__("knowledge_base").list_kb_summary())()
            try:
                import skill_manager
                skill_cnt = len(skill_manager.list_skills())
            except Exception:
                skill_cnt = 0
            self_chk = mcp_optimizer.run_self_check()
            opt_sum = mcp_optimizer.get_optimizer_summary()
            capability_manifest = {
                "role": "GeoWorkspaceStudio (ZEROGIS) 通用接入·软件专属 MCP（运行态大脑与规范权威）",
                "supportedClients": "标准 MCP 协议通用接入：适配所有 AI / Agent / CLI / IDE 与外部 MCP 宿主（如 ChatGPT、Gemini、Claude、Codex、Grok CLI、Harness、Cursor、自研 Agent、ZEROScale 等）",
                "antiBlindCodingContract": "无论接入方通过自带本地文件/终端工具，还是配合外部本机操作 MCP 来改码，严禁跳过本软件 MCP 盲改源码！动任何代码前必须先问我拿齐运行态真相、黄金避坑铁律与架构规范，改完后必须回交我执行真机逐按钮与局部放大实测核验。",
                "mandatoryPreCodeSequence": [
                    "1. 【首选 1 步直达】gis_agent_prepare_context(module='<目标模块>', intent='<当前任务>') -> 单次打包运行态、思维纪律+黄金库、推荐 Skill、挂起自检缺陷与日志分诊",
                    "2. 【改码后必调 1 步交付】gis_agent_deliver_and_verify(mode='sync_and_verify', kbContribution={...}) -> 自动语法/契约门禁、同步 release\\、智能热刷或签重启令牌、4D 审计，并顺手更新 golden_kb/local_kb 与 kb_ranker",
                    "3. [按需细查] 若需深入单点再调 gis_get_state / gis_kb_query / gis_skill_read / gis_dev_list_issues",
                ],
                "uniqueCapabilities": [
                    {"domain": "运行态全局透视", "tools": ["gis_get_state", "gis_list_commands", "gis_gw_data_list"], "uniqueValue": "实时感知地图图层、选中要素、打开弹窗、视口与已注册命令"},
                    {"domain": "避坑与思维黄金知识库", "tools": ["gis_kb_query", "gis_kb_save"], "count": kb_sum.get("totalCount", 0), "uniqueValue": "沉淀了全站硬性铁律与本机踩坑记忆，防止任何接入方重复犯错"},
                    {"domain": "架构与 UI Skill 规范中心", "tools": ["gis_skill_list", "gis_skill_read"], "count": skill_cnt, "uniqueValue": "提供 UI 美学、GIS 引擎、插件 SDK/蓝图与 4D 自检权威标准"},
                    {"domain": "真机 UI/画布操控与加速配方", "tools": ["gis_dialog_action", "gis_canvas_action", "gis_run_command", "gis_recipe_list", "gis_recipe_run"], "recipeCount": opt_sum.get("recipeCount", 0), "uniqueValue": "支持 batch 流水线逐按钮实测与 Zoom 15-17 局部放大核验真实渲染像素"},
                    {"domain": "插件创造沙箱（零触碰内核）", "tools": ["gis_plugin_plan", "gis_plugin_scaffold", "gis_plugin_write_file", "gis_plugin_validate", "gis_plugin_reload", "gis_plugin_fork"], "uniqueValue": "外置插件安全沙箱与蓝图/合规门禁，杜绝污染内核"},
                    {"domain": "4D 主动自检与缺陷闭环", "tools": ["gis_dev_ui_audit", "gis_dev_list_issues", "gis_dev_report_issue", "gis_dev_verify_fix"], "uniqueValue": "自动扫描 DOM 溢流/对比度/渲染耗时并持久化跟踪缺陷复核闭环"},
                    {"domain": "安全会话与热刷控制", "tools": ["gis_session_control"], "uniqueValue": "前端 reload_ui 热刷、加密凭据安全重登与常驻守护重启续接"},
                    {"domain": "本地研发 Agent（零模型高层入口）", "tools": ["gis_agent_prepare_context", "gis_agent_deliver_and_verify"], "uniqueValue": "1 次调用打包防盲写上下文简报，以及改码后自动语法门禁、同步 release、智能热刷/签发重启令牌、4D 体检与脱敏样本飞轮沉淀"},
                ],
                "universalCollaborationContract": {
                    "beforeTouchingSoftware": "优先调用 gis_agent_prepare_context(module, intent) 一步拿齐运行态真相、黄金知识库、推荐 Skill、挂起缺陷与日志分诊，严禁盲写。",
                    "duringImplementation": "修改内核源码由接入方自有本地工具（如 Codex/Grok CLI/Harness/IDE）或外部操作 MCP 按本 MCP 边界精准执行；开发外置插件优先直接用本 MCP 的 gis_plugin_* 沙箱。",
                    "afterImplementation": "改完后直接调用 gis_agent_deliver_and_verify(mode='sync_and_verify', kbContribution={...}) 一步完成门禁、同步 release\\、热刷/重启令牌、4D 审计与黄金库/微型模型进化。",
                },
            }
            with _LOCK:
                _ensure_dev_issues_loaded_locked()
                res = {
                    "ok": True,
                    "online": True,
                    "workstationMode": "dev" if dev_mode_auth.any_dev_mode_active() else "user",
                    "pacing": get_pacing(),
                    "autoFixPolicy": _DEV_AUTO_FIX_POLICY,
                    "aiAutoFix": bool(_DEV_AI_AUTO_FIX),
                    "version": SERVER_INFO["version"],
                    "capabilityManifest": capability_manifest,
                    "selfCheck": self_chk,
                    "kbSummary": kb_sum,
                    "accelSummary": {
                        "recipeCount": opt_sum.get("recipeCount", 0),
                        "learnedCount": opt_sum.get("learnedCount", 0),
                        "selectorHintCount": opt_sum.get("selectorHintCount", 0),
                        "totalCalls": opt_sum.get("totalCalls", 0),
                        "successRate": opt_sum.get("successRate", 100.0),
                        "topLearnedRecipes": opt_sum.get("topLearnedRecipes", []),
                    },
                    "devTunnelPersist": persist,
                    "daemon": d_st,
                }
            try:
                import dev_agent
                rd = dev_agent.detect_release_diff()
                if int(rd.get("changedCount") or 0) > 0:
                    res["agentNudge"] = (
                        f"检测到源码与 release\\ 存在 {rd.get('changedCount')} 处差异（{rd.get('scope')}），"
                        "建议直接调用 gis_agent_deliver_and_verify(mode='sync_and_verify') 一键验收并同步。"
                    )
            except Exception:
                pass
            return _finish(res, "L0", "会话控制", f"查询会话、能力清单与加速状态（pacing={get_pacing()}）")
        if act == "set_pacing":
            return _finish(
                {
                    "ok": False,
                    "code": "HUMAN_ONLY_CONTROL",
                    "pacing": get_pacing(),
                    "error": f"权限拦截：执行节奏（当前为 {get_pacing()}）属于用户治理权限，AI 无权通过 MCP 修改。请严格遵循当前节奏执行，如需调整请由用户在工作站右上角 AI 控制台手动切换。",
                },
                "L1",
                "会话控制",
                "拦截 AI 越权修改执行节奏",
                approval_status="blocked_policy",
            )
        if act == "self_check":
            sc = mcp_optimizer.run_self_check()
            return _finish({"ok": True, "version": SERVER_INFO["version"], "selfCheck": sc}, "L0", "MCP自检", "执行 MCP 运行态自检与代码漂移检测")
        if act == "self_upgrade_verify":
            if not dev_mode_auth.any_dev_mode_active():
                return _finish({"ok": False, "error": "仅在开发模式下允许执行 MCP 自升级验证"}, "L0", "MCP自升级", "非开发模式拦截")
            drill = bool(args.get("drillRollback", False))
            gate = mcp_optimizer.run_contract_tests(check_release_sync=bool(args.get("checkReleaseSync", False)))
            out = {"ok": bool(gate.get("ok")), "version": SERVER_INFO["version"], "contractGate": gate}
            if drill:
                d_res = mcp_optimizer.drill_fault_injection_rollback()
                out["rollbackDrill"] = d_res
                out["ok"] = bool(out["ok"] and d_res.get("ok"))
            return _finish(out, "L0", "MCP自升级", "执行 MCP 契约回归验证" + ("与故障注入回滚演练" if drill else ""))
        if act in ("relogin_remembered", "reload_ui"):
            res = _dispatch_to_frontend("session_control", {"action": act})
            return _finish(res, "L1", "会话控制", f"执行会话控制：{act}")
        return _finish({"ok": False, "error": f"不支持的 session_control 动作：{act}"}, "L0", "会话控制", "无效动作")

    if name == "gis_kb_query":
        import knowledge_base
        global _SESSION_KB_QUERIED
        with _LOCK:
            _SESSION_KB_QUERIED = True
        res = knowledge_base.query_kb(str(args.get("module") or ""), str(args.get("query") or ""), str(args.get("kind") or ""), int(args.get("limit") or 20))
        return _finish(res, "L0", "知识库", f"查询避坑与加速知识库（命中 {res.get('count', 0)} 条）")

    if name == "gis_kb_save":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅开发模式下允许写入知识库"}, "L1", "知识库", "非开发模式拦截")
        import knowledge_base
        try:
            res = knowledge_base.save_kb_entry(
                str(args.get("module") or "general"), str(args.get("title") or ""), str(args.get("rule") or ""),
                kind=str(args.get("kind") or "pitfall"), symptom=str(args.get("symptom") or ""),
                root_cause=str(args.get("rootCause") or ""), source_issue_id=str(args.get("sourceIssueId") or ""),
                scope=str(args.get("scope") or "local"),
            )
            kb_ranker_refreshed = False
            if isinstance(res, dict) and res.get("ok") and not res.get("skipped"):
                try:
                    import micro_models
                    all_kb = knowledge_base.query_kb(limit=500).get("entries") or []
                    if all_kb:
                        tr = micro_models.train_kb_ranker_from_entries(all_kb, gw_data_manager.GW_DATA_ROOT / "models")
                        kb_ranker_refreshed = bool(isinstance(tr, dict) and tr.get("ok"))
                except Exception:
                    kb_ranker_refreshed = False
                res["kbRankerRefreshed"] = kb_ranker_refreshed
            return _finish(res, "L1", "知识库", f"沉淀知识库词条：{args.get('title')}")
        except ValueError as ex:
            return _finish({"ok": False, "error": str(ex)}, "L1", "知识库", str(ex))

    if name == "gis_plugin_plan":
        gate = _check_plugin_preflight()
        if gate:
            return _finish(gate, "L1", str(args.get("pluginId") or ""), "前置规范门禁拦截", approval_status="blocked_policy")
        import plugin_creator
        try:
            res = plugin_creator.create_plan(
                str(args.get("pluginId") or ""), str(args.get("name") or ""),
                str(args.get("category") or "扩展工具"), str(args.get("uiSlot") or "dialog.modal"),
                str(args.get("description") or ""), args.get("coreApis"), args.get("thirdPartyDeps"),
                str(args.get("derivedFrom") or ""),
            )
            return _finish(res, "L1", str(args.get("pluginId") or ""), f"登记插件设计蓝图：{args.get('name')}")
        except Exception as ex:
            return _finish({"ok": False, "error": str(ex)}, "L1", str(args.get("pluginId") or ""), str(ex))

    if name == "gis_plugin_scaffold":
        gate = _check_plugin_preflight(require_plan_for=str(args.get("pluginId") or "").strip())
        if gate:
            return _finish(gate, "L1", str(args.get("pluginId") or ""), "前置规范门禁拦截", approval_status="blocked_policy")
        import plugin_creator
        try:
            res = plugin_creator.scaffold_plugin(
                str(args.get("pluginId") or ""), str(args.get("name") or ""),
                str(args.get("category") or "扩展工具"), str(args.get("description") or ""),
                str(args.get("author") or "Developer"), str(args.get("uiSlot") or "dialog.modal"),
                bool(args.get("withBackend", True)),
            )
            return _finish(res, "L1", str(args.get("pluginId") or ""), f"生成插件脚手架：{args.get('pluginId')}")
        except Exception as ex:
            return _finish({"ok": False, "error": str(ex)}, "L1", str(args.get("pluginId") or ""), str(ex))

    if name == "gis_plugin_write_file":
        import plugin_creator
        try:
            res = plugin_creator.write_plugin_file(
                str(args.get("pluginId") or ""), str(args.get("relPath") or ""), str(args.get("content") or ""),
            )
            return _finish(res, "L1", f"{args.get('pluginId')}/{args.get('relPath')}", f"写入插件文件：{args.get('relPath')}")
        except Exception as ex:
            return _finish({"ok": False, "error": str(ex)}, "L1", str(args.get("pluginId") or ""), str(ex))

    if name == "gis_plugin_fork":
        import plugin_creator
        try:
            res = plugin_creator.fork_plugin(
                str(args.get("sourceId") or ""), str(args.get("targetId") or ""),
                str(args.get("newName") or ""), str(args.get("description") or ""),
            )
            return _finish(res, "L1", str(args.get("targetId") or ""), f"派生插件：{args.get('sourceId')} -> {args.get('targetId')}")
        except Exception as ex:
            return _finish({"ok": False, "error": str(ex)}, "L1", str(args.get("targetId") or ""), str(ex))

    if name == "gis_plugin_validate":
        import plugin_creator
        try:
            pid = str(args.get("pluginId") or "")
            res = plugin_creator.validate_plugin(pid)
            if mode_now == "dev" and isinstance(res, dict) and res.get("issues"):
                iss_list = res.get("issues") or []
                summary_msg = "; ".join(f"[{x.get('file','')}] {x.get('message','')}" for x in iss_list[:6])
                iss = report_dev_issue({
                    "title": f"插件 {pid} 规范校验未通过（{len(iss_list)} 项）",
                    "message": summary_msg,
                    "category": "ux",
                    "severity": "medium",
                    "source": pid or "plugin_validate",
                    "actual": summary_msg,
                    "expected": "gis_plugin_validate 全部通过（0 issues）",
                    "rootCause": f"插件 {pid} 违反工作站插件规范校验门禁",
                    "proposal": f"按校验清单修复插件 {pid} 的全部 {len(iss_list)} 处规范错误，同步 release/ 并重新校验",
                    "confidence": "high",
                })
                if isinstance(iss, dict) and iss.get("id"):
                    res["autoReportedIssueId"] = iss["id"]
                    if _DEV_AUTO_FIX_POLICY in ("full_auto", "ai_verified"):
                        res["autoFixHint"] = f"已自动登记开发自检（{iss['id']}），当前为 {_DEV_AUTO_FIX_POLICY} 策略，请直接顺手修复并调用 gis_dev_verify_fix 核验"
            return _finish(res, "L0", pid, f"校验插件规范：{pid}")
        except Exception as ex:
            return _finish({"ok": False, "error": str(ex)}, "L0", str(args.get("pluginId") or ""), str(ex))

    if name == "gis_plugin_reload":
        import plugin_host
        plugins = plugin_host.reload_plugins()
        _dispatch_to_frontend("reload_plugins", {})
        return _finish({"ok": True, "count": len(plugins), "plugins": plugins}, "L1", "插件宿主", f"热重载 {len(plugins)} 个插件")

    if name == "gis_plugin_export":
        import plugin_creator
        try:
            res = plugin_creator.export_plugin(str(args.get("pluginId") or ""))
            return _finish(res, "L1", str(args.get("pluginId") or ""), f"导出插件包：{args.get('pluginId')}")
        except Exception as ex:
            return _finish({"ok": False, "error": str(ex)}, "L1", str(args.get("pluginId") or ""), str(ex))

    if name == "gis_plugin_install_dep":
        import plugin_creator
        pid = str(args.get("pluginId") or "")
        pkg = str(args.get("package") or "")
        lic = str(args.get("license") or "")
        check = plugin_creator.check_dep_compliance(pkg)
        ok_ap, reason_ap = _request_approval(
            "plugin_install_dep",
            f"为插件 {pid} 安装开源依赖 {pkg}",
            "L2",
            f"plugins/{pid}/.deps/",
            f"包：{pkg} · 协议：{check.get('license') or lic or '待核验'} · 隔离安装至插件专属 .deps/，不污染内核",
            {"pluginId": pid, "package": pkg, "compliance": check},
        )
        if not ok_ap:
            return _finish({"ok": False, "rejected": True, "error": reason_ap}, "L2", pkg, f"用户拒绝安装依赖：{pkg}")
        try:
            res = plugin_creator.install_plugin_dep(pid, pkg, lic)
            return _finish(res, "L2", pkg, f"安装插件隔离依赖：{pkg}")
        except Exception as ex:
            return _finish({"ok": False, "error": str(ex)}, "L2", pkg, str(ex))

    if name == "gis_skill_list":
        import skill_manager
        intent = str(args.get("intent") or "").strip()
        q = str(args.get("query") or "").strip()
        items = skill_manager.list_skills(query=q)
        rec = skill_manager.recommend_skills(intent) if intent else []
        return _finish({"ok": True, "count": len(items), "skills": items, "recommended": rec}, "L0", "Skill中心", f"列出 {len(items)} 个 Skill")

    if name == "gis_skill_read":
        import skill_manager
        try:
            sk = skill_manager.read_skill(str(args.get("skillId") or ""))
            with _LOCK:
                _SESSION_READ_SKILLS.add(str(sk.get("id") or "").strip())
            return _finish({"ok": True, "skill": sk}, "L0", sk["id"], f"读取 Skill：{sk['name']}")
        except Exception as ex:
            return _finish({"ok": False, "error": str(ex)}, "L0", str(args.get("skillId") or ""), str(ex))

    if name == "gis_recipe_list":
        q = str(args.get("query") or "").strip()
        summary = mcp_optimizer.get_optimizer_summary()
        recipes = mcp_optimizer.list_recipes(query=q)
        return _finish({"ok": True, "count": len(recipes), "recipes": recipes, "stats": {
            "totalCalls": summary["totalCalls"], "successRate": summary["successRate"],
            "selectorHintCount": summary["selectorHintCount"],
        }}, "L0", "MCP加速", f"列出 {len(recipes)} 条加速配方")

    if name == "gis_recipe_run":
        rid = str(args.get("recipeId") or "").strip()
        rec = mcp_optimizer.get_recipe(rid)
        if not rec:
            return _finish({"ok": False, "error": f"未找到配方：{rid}"}, "L1", rid, "配方不存在")
        steps = mcp_optimizer.render_recipe_steps(rec, args.get("params") if isinstance(args.get("params"), dict) else {})
        step_results = []
        ok_all = True
        for st in steps:
            tname = str(st.get("tool") or "")
            targs = st.get("args") if isinstance(st.get("args"), dict) else {}
            r = _execute_tool(tname, targs)
            step_results.append({"tool": tname, "ok": bool(r.get("ok", True)), "result": r})
            if not r.get("ok", True):
                ok_all = False
                break
        return _finish({"ok": ok_all, "recipeId": rid, "name": rec.get("name"), "steps": step_results}, "L1", rid, f"执行加速配方：{rec.get('name')}")

    if name == "gis_dev_ui_audit":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅开发模式下允许执行 4D UI 与性能自检"}, "L0", "4D自检", "非开发模式拦截")
        dom_res = _dispatch_to_frontend("ui_audit_4d", {})
        opt = mcp_optimizer.get_optimizer_summary()
        findings = list(dom_res.get("findings") or []) if isinstance(dom_res, dict) else []
        reported = []
        auto_rep = bool(args.get("autoReport")) if ("autoReport" in args and args.get("autoReport") is not None) else (_DEV_AUTO_FIX_POLICY in ("full_auto", "ai_verified"))
        if auto_rep and findings:
            for f in findings:
                if f.get("severity") in ("high", "medium"):
                    iss = report_dev_issue({
                        "title": f.get("title") or "4D UI/性能自检告警",
                        "message": f.get("message") or "",
                        "category": f.get("category") or "ux",
                        "severity": f.get("severity") or "medium",
                        "source": f.get("source") or "ui_audit_4d",
                        "rootCause": f.get("rootCause") or "自动化 4D DOM/性能探针检出超标项",
                        "proposal": f.get("proposal") or "优化容器布局与信息密度，控制滚动比与渲染耗时",
                    })
                    reported.append(iss["id"])
        return _finish({
            "ok": True,
            "domAudit": dom_res,
            "optimizerStats": {"totalCalls": opt["totalCalls"], "successRate": opt["successRate"], "recentFrictionCount": len(opt["recentFriction"])},
            "autoReportedIds": reported,
        }, "L0", "4D自检", f"4D 自检完成（检出 {len(findings)} 项）")

    if name == "gis_agent_prepare_context":
        import dev_agent
        with _LOCK:
            _SESSION_KB_QUERIED = True
            snap_copy = dict(_UI_SNAPSHOT)
        dev_iss = list_approved_dev_issues("actionable") if dev_mode_auth.any_dev_mode_active() else None
        res = dev_agent.prepare_context_brief(
            module=str(args.get("module") or ""),
            intent=str(args.get("intent") or ""),
            include_logs=bool(args.get("includeLogs", True)),
            ui_snapshot=snap_copy,
            dev_issues=dev_iss,
        )
        return _finish(res, "L0", "研发Agent简报", f"打包防盲写上下文简报（KB {res.get('kbRulesCount', 0)} 条）")

    if name == "gis_agent_deliver_and_verify":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅开发模式下允许调用本地研发交付守护 Agent"}, "L1", "研发Agent交付", "非开发模式拦截")
        import dev_agent
        proofs_copy = _copy_session_proofs()
        res = dev_agent.deliver_and_verify(
            mode=str(args.get("mode") or "check_only"),
            auto_reload_ui=bool(args.get("autoReloadUi", True)),
            run_ui_audit=bool(args.get("runUiAudit", True)),
            run_contract_gate=bool(args.get("runContractGate", True)),
            capture_visual=bool(args.get("captureVisual", False)),
            record_ep=bool(args.get("recordEpisode", True)),
            kb_contribution=args.get("kbContribution") if isinstance(args.get("kbContribution"), dict) else None,
            dev_issues=args.get("devIssues") if isinstance(args.get("devIssues"), list) else None,
            dispatch_frontend_fn=_dispatch_to_frontend,
            session_proofs=proofs_copy,
            live_port=_resolve_live_http_port(),
        )
        if isinstance(res, dict) and isinstance(res.get("autoUiGate"), dict):
            aug = res["autoUiGate"]
            with _LOCK:
                _SESSION_DELIVERY_PROOFS["uiGateResult"] = {
                    "ts": time.time(),
                    "ok": bool(aug.get("ok")),
                    "passedCount": int(aug.get("passedCount") or 0),
                    "failedCount": int(aug.get("failedCount") or 0),
                }
        risk = "L0" if str(args.get("mode") or "check_only").lower() == "check_only" else "L1"
        return _finish(res, risk, "研发Agent交付", f"本地研发 Agent：{res.get('verdict', '完成')[:60]}")

    if name == "gis_ui_gate_run":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅开发模式下允许执行 UI 视觉回归门禁"}, "L0", "UI回归门禁", "非开发模式拦截")
        import base64
        import dev_agent
        live_port = _LIVE_HTTP_PORT
        if not live_port:
            try:
                import sys as _sys
                _m = _sys.modules.get("main") or _sys.modules.get("__main__")
                live_port = int(getattr(_m, "PORT", 0) or 0)
            except Exception:
                live_port = 0
        if not live_port:
            live_port = int(os.environ.get("GW_PORT") or 51697)
        res = dev_agent.run_ui_gate(
            port=live_port,
            cases=args.get("cases"),
            lock_baseline=bool(args.get("lockBaseline", False)),
            threshold=float(args.get("threshold", 0.03) or 0.03),
            run_axe=bool(args.get("runAxe", True)),
        )
        if isinstance(res, dict):
            with _LOCK:
                _SESSION_DELIVERY_PROOFS["uiGateResult"] = {
                    "ts": time.time(),
                    "ok": bool(res.get("ok")),
                    "passedCount": int(res.get("passedCount") or 0),
                    "failedCount": int(res.get("failedCount") or 0),
                }
            if args.get("includeImages", True):
                img_paths: list[str] = []
                for d in (res.get("diffImages") or [])[:2]:
                    if isinstance(d, dict) and d.get("path"):
                        img_paths.append(str(d["path"]))
                if not img_paths:
                    for s in (res.get("screenshots") or [])[-2:]:
                        if isinstance(s, dict) and s.get("path"):
                            img_paths.append(str(s["path"]))
                mcp_imgs = []
                for ip in img_paths[:2]:
                    try:
                        p = Path(ip)
                        if p.exists() and p.stat().st_size <= 3_500_000:
                            mcp_imgs.append({"mimeType": "image/png", "data": base64.b64encode(p.read_bytes()).decode("ascii")})
                    except Exception:
                        pass
                if mcp_imgs:
                    res["_mcpImages"] = mcp_imgs
            # Feed 4D geometry & pixelmatch signals into ui_flow_anomaly_scorer micro-model
            try:
                import micro_models as _mm_ui
                mdir = gw_data_manager.GW_DATA_ROOT / "models"
                scorer = _mm_ui.get_ui_flow_anomaly_scorer(mdir)
                if scorer is not None:
                    max_ov = max((int((c.get("geometry") or {}).get("childOverflowCount") or 0) for c in (res.get("cases") or [])), default=0)
                    max_zo = max((int((c.get("geometry") or {}).get("zIndexOccludedCount") or 0) for c in (res.get("cases") or [])), default=0)
                    max_cl = max((int((c.get("geometry") or {}).get("viewportClippedCount") or 0) for c in (res.get("cases") or [])), default=0)
                    max_pd = max((float((c.get("pixelmatch") or {}).get("diffRatio") or 0.0) for c in (res.get("cases") or [])), default=0.0)
                    ui_score = scorer.score_event(
                        f"gis_ui_gate_run passed={res.get('passedCount', 0)}/{res.get('totalCases', 0)}",
                        action="ui_gate_run",
                        ok=bool(res.get("ok")),
                        child_overflow=max_ov,
                        zindex_occluded=max_zo,
                        viewport_clipped=max_cl,
                        pixel_diff_ratio=max_pd,
                    )
                    res["uiFlowAnomalyScore"] = ui_score
                    _mm_ui.record_inference_stat(mdir, "ui_flow_anomaly_scorer", calls=1, flaws=1 if ui_score.get("severity") == "flaw" else 0)
            except Exception:
                pass
        return _finish(res, "L0", "UI回归门禁", f"Playwright+pixelmatch 门禁：通过 {res.get('passedCount', 0)}/{res.get('totalCases', 0)}")

    if name == "gis_dev_plan":
        if not dev_mode_auth.any_dev_mode_active():
            return _finish({"ok": False, "error": "仅开发模式下允许操作开发切片计划"}, "L0", "开发切片计划", "非开发模式拦截")
        import dev_agent
        res = dev_agent.manage_dev_plan(
            action=str(args.get("action") or "status"),
            title=str(args.get("title") or ""),
            scope=str(args.get("scope") or "mixed"),
            data_schema_probe=str(args.get("dataSchemaProbe") or ""),
            ui_target=str(args.get("uiTarget") or ""),
            slices=args.get("slices") if isinstance(args.get("slices"), list) else None,
            slice_id=str(args.get("sliceId") or ""),
            status=str(args.get("status") or ""),
            evidence=str(args.get("evidence") or ""),
            visual_verified=bool(args.get("visualVerified", False)),
            session_proofs=_copy_session_proofs(),
        )
        if res.get("ok") and str(args.get("action") or "").lower() in ("create", "advance"):
            with _LOCK:
                _SESSION_DELIVERY_PROOFS["stageCheckpoints"].append({
                    "ts": time.time(),
                    "action": str(args.get("action") or ""),
                    "sliceId": str(args.get("sliceId") or ""),
                    "status": str(args.get("status") or "created"),
                })
                _SESSION_DELIVERY_PROOFS["stageCheckpoints"] = _SESSION_DELIVERY_PROOFS["stageCheckpoints"][-30:]
        return _finish(res, "L0", "开发切片计划", f"切片契约：{args.get('action', 'status')} {res.get('progress', '')}".strip())

    return {"ok": False, "error": f"未知工具：{name}"}


def handle_mcp_jsonrpc(payload: dict) -> tuple[int, dict | None]:
    """Handle standard JSON-RPC 2.0 MCP Streamable HTTP requests."""
    if not isinstance(payload, dict) or payload.get("jsonrpc") != "2.0":
        return 400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid JSON-RPC 2.0 request"}}
    req_id = payload.get("id")
    method = str(payload.get("method") or "")
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}

    with _LOCK:
        _CLIENT_STATE["lastSeen"] = time.time()
        _CLIENT_STATE["connected"] = True
        if method == "initialize":
            ci = params.get("clientInfo") or {}
            _CLIENT_STATE["clientName"] = str(ci.get("name") or "MCP Client")[:80]
            _CLIENT_STATE["clientVersion"] = str(ci.get("version") or "")[:40]
        if method == "tools/call":
            _CLIENT_STATE["totalCalls"] = int(_CLIENT_STATE.get("totalCalls", 0)) + 1

    if method.startswith("notifications/") or ("id" not in payload):
        return 202, None
    if method == "ping":
        return 200, {"jsonrpc": "2.0", "id": req_id, "result": {}}
    if method == "initialize":
        req_ver = str(params.get("protocolVersion") or "").strip()
        neg_ver = req_ver if req_ver in SUPPORTED_PROTOCOLS else PROTOCOL_VERSION
        return 200, {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": neg_ver,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": SERVER_INFO,
                "instructions": SERVER_INSTRUCTIONS,
            },
        }
    if method == "tools/list":
        return 200, {"jsonrpc": "2.0", "id": req_id, "result": {"tools": MCP_TOOLS}}
    if method == "resources/list":
        return 200, {"jsonrpc": "2.0", "id": req_id, "result": {"resources": []}}
    if method == "prompts/list":
        return 200, {"jsonrpc": "2.0", "id": req_id, "result": {"prompts": []}}
    if method == "tools/call":
        tname = str(params.get("name") or "")
        targs = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        res = _execute_tool(tname, targs)
        return 200, {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "content": _format_mcp_tool_content(res),
                "isError": not bool(res.get("ok", True)),
            },
        }
    return 200, {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}

def auto_close_dev_issues_by_source(source_prefix: str, evidence: str = "门禁复测通过，自动核销") -> int:
    """Auto-close open objective gate issues whose source matches source_prefix."""
    pref = str(source_prefix or "").strip()
    if not pref:
        return 0
    now = time.time()
    closed = 0
    with _LOCK:
        _ensure_dev_issues_loaded_locked()
        for rec in _DEV_ISSUES.values():
            if not isinstance(rec, dict):
                continue
            src = str(rec.get("source") or "")
            if src != pref and not src.startswith(pref + ":"):
                continue
            if rec.get("status") in ("fixed", "ignored"):
                continue
            rec["status"] = "fixed"
            rec["lastSeen"] = now
            rec["verification"] = {
                "verified": True,
                "evidence": str(evidence or "")[:500],
                "remainingIssues": "",
                "verifiedAt": now,
            }
            closed += 1
        if closed > 0:
            _save_dev_issues_locked()
    return closed


def get_agent_adoption_stats() -> dict:
    """Compute Local Dev Agent entrypoint adoption vs manual multi-step probes from _AUDIT_LOG."""
    agent_tools = {"gis_agent_prepare_context", "gis_agent_deliver_and_verify"}
    manual_probes = {"gis_get_state", "gis_kb_query", "gis_skill_list", "gis_dev_list_issues"}
    with _LOCK:
        items = list(_AUDIT_LOG[-300:])
    a_cnt = sum(1 for x in items if str(x.get("tool") or "") in agent_tools)
    m_cnt = sum(1 for x in items if str(x.get("tool") or "") in manual_probes)
    tot = a_cnt + m_cnt
    rate = round((a_cnt / tot) * 100.0, 1) if tot > 0 else 100.0
    return {"agentCalls": a_cnt, "manualProbeCalls": m_cnt, "adoptionRate": rate}


def _format_mcp_tool_content(res: dict) -> list[dict]:
    """Emit standard MCP TextContent + optional ImageContent blocks without bloating text JSON."""
    if not isinstance(res, dict):
        return [{"type": "text", "text": json.dumps(res, ensure_ascii=False)}]
    imgs = res.get("_mcpImages")
    if isinstance(imgs, list) and imgs:
        clean = {k: v for k, v in res.items() if k != "_mcpImages"}
        blocks: list[dict] = [{"type": "text", "text": json.dumps(clean, ensure_ascii=False)}]
        for im in imgs:
            if isinstance(im, dict) and im.get("data"):
                blocks.append({
                    "type": "image",
                    "data": str(im["data"]),
                    "mimeType": str(im.get("mimeType") or "image/png"),
                })
        return blocks
    return [{"type": "text", "text": json.dumps(res, ensure_ascii=False)}]
