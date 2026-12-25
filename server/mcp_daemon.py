"""GeoWorkspaceStudio Persistent Dev-Mode MCP Loopback Proxy Daemon.

Listens on a fixed loopback port (127.0.0.1:54900) so Tailscale Serve/Funnel
never drops when GeoWorkspaceStudio.exe restarts or closes in Dev Mode.
"""
from __future__ import annotations

import argparse
import hmac
import http.client
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DAEMON_HOST = "127.0.0.1"
DAEMON_PORT = 54900
PROTOCOL_VERSION = "2025-03-26"
SUPPORTED_PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26")

_LOCK = threading.RLock()
_SHUTDOWN_EVT = threading.Event()
_STATE = {
    "activePort": 0,
    "online": False,
    "exePath": "",
    "devModePersist": False,
    "startedAt": time.time(),
    "updatedAt": time.time(),
    "pid": os.getpid(),
}


def _gw_data_root() -> Path:
    env = os.environ.get("GEOWORKSPACE_DATA_ROOT", "").strip()
    if env:
        return Path(env)
    return Path(__file__).resolve().parent.parent / "workspace" / ".gw-data"


def _token_file() -> Path:
    return _gw_data_root() / ".mcp_token"


def _state_file() -> Path:
    return _gw_data_root() / ".mcp_daemon_state.json"


def _read_token() -> str:
    try:
        tf = _token_file()
        if tf.exists():
            return tf.read_text(encoding="utf-8").strip()
    except Exception:
        pass
    return ""


def _extract_embedded_token(path: str) -> str:
    clean = str(path or "").split("?", 1)[0].rstrip("/")
    parts = [p for p in clean.split("/") if p]
    for p in parts:
        if p.startswith("zg_mcp_") or (len(p) >= 24 and p not in ("mcp", "zerogis-mcp")):
            return p
    return ""


def _verify_token(presented: str) -> bool:
    expected = _read_token()
    if not expected:
        return False
    raw = str(presented or "").strip()
    if raw.lower().startswith("bearer "):
        raw = raw[7:].strip()
    if not raw:
        return False
    return hmac.compare_digest(raw, expected)


def _save_state() -> None:
    try:
        sf = _state_file()
        sf.parent.mkdir(parents=True, exist_ok=True)
        with _LOCK:
            payload = dict(_STATE)
        sf.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def _probe_health(port: int, timeout: float = 1.2) -> bool:
    if not port or int(port) <= 0:
        return False
    conn = None
    try:
        conn = http.client.HTTPConnection("127.0.0.1", int(port), timeout=timeout)
        conn.request("GET", "/api/health")
        resp = conn.getresponse()
        resp.read()
        return resp.status == 200
    except Exception:
        return False
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def _has_running_workstation_process() -> bool:
    if os.name != "nt":
        return False
    try:
        out = subprocess.check_output(
            ["tasklist", "/FI", "IMAGENAME eq GeoWorkspaceStudio.exe", "/NH"],
            text=True,
            encoding="gbk",
            errors="ignore",
            timeout=3,
        )
        return "geoworkspacestudio.exe" in out.lower()
    except Exception:
        return False


def _self_heal_online_locked() -> tuple[bool, int]:
    """If marked offline while a healthy port exists in memory or state file, recover online."""
    port = int(_STATE.get("activePort") or 0)
    if port <= 0:
        try:
            sf = _state_file()
            if sf.exists():
                data = json.loads(sf.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    port = int(data.get("activePort") or 0)
        except Exception:
            port = 0
    if port > 0 and _probe_health(port, timeout=1.2):
        _STATE["activePort"] = port
        _STATE["online"] = True
        _STATE["updatedAt"] = time.time()
        return True, port
    return False, port


def _load_initial_state() -> None:
    try:
        sf = _state_file()
        if sf.exists():
            data = json.loads(sf.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                saved_port = int(data.get("activePort") or 0)
                port_alive = _probe_health(saved_port, timeout=1.5) if saved_port > 0 else False
                with _LOCK:
                    if data.get("exePath"):
                        _STATE["exePath"] = str(data["exePath"])
                    if "devModePersist" in data:
                        _STATE["devModePersist"] = bool(data["devModePersist"])
                    if port_alive:
                        _STATE["activePort"] = saved_port
                        _STATE["online"] = True
    except Exception:
        pass


def _launch_workstation(wait_sec: float = 25.0) -> dict:
    with _LOCK:
        # Single-instance guard: probe existing port before spawning a second instance
        healed, port = _self_heal_online_locked()
        if healed:
            _save_state()
            return {
                "ok": True,
                "online": True,
                "activePort": port,
                "exePath": str(_STATE.get("exePath") or ""),
                "reusedExisting": True,
                "message": f"检测到工作站已在端口 {port} 健康运行，已自动恢复在线连接（避免重复启动实例）",
            }
        exe = str(_STATE.get("exePath") or "").strip()
        if not exe:
            # Fallback to sibling release\GeoWorkspaceStudio.exe
            here = Path(__file__).resolve().parent.parent
            cand1 = here / "GeoWorkspaceStudio.exe"
            cand2 = here / "release" / "GeoWorkspaceStudio.exe"
            if cand1.exists():
                exe = str(cand1)
            elif cand2.exists():
                exe = str(cand2)
    if _has_running_workstation_process():
        return {
            "ok": False,
            "online": False,
            "alreadyRunning": True,
            "exePath": exe,
            "error": "检测到 GeoWorkspaceStudio.exe 进程仍在运行但尚未向守护注册端口，请稍候数秒重试或先结束旧进程（禁止并发拉起多实例）",
        }
    if not exe or not Path(exe).exists():
        return {"ok": False, "error": f"未找到工作站可执行文件：{exe or '(未配置)'}"}
    try:
        flags = (
            getattr(subprocess, "DETACHED_PROCESS", 0)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        )
        subprocess.Popen([exe], cwd=str(Path(exe).parent), creationflags=flags, close_fds=True)
    except Exception as ex:
        return {"ok": False, "error": f"启动工作站失败：{ex}"}

    deadline = time.time() + max(5.0, min(40.0, wait_sec))
    while time.time() < deadline:
        with _LOCK:
            if _STATE["online"] and int(_STATE["activePort"]) > 0:
                return {
                    "ok": True,
                    "online": True,
                    "activePort": int(_STATE["activePort"]),
                    "exePath": exe,
                    "message": "工作站已启动并重新接管 MCP 常驻隧道",
                }
        time.sleep(0.4)
    return {
        "ok": True,
        "online": False,
        "exePath": exe,
        "message": "已触发工作站启动，正在初始化前端与后端，请稍候数秒后再次查询状态",
    }


def _stop_workstation_process(wait_sec: float = 5.0) -> bool:
    if os.name != "nt":
        return True
    try:
        subprocess.run(["taskkill", "/IM", "GeoWorkspaceStudio.exe", "/T", "/F"], capture_output=True, timeout=8)
    except Exception:
        pass
    deadline = time.time() + max(1.0, wait_sec)
    while time.time() < deadline:
        if not _has_running_workstation_process():
            with _LOCK:
                _STATE["online"] = False
                _STATE["updatedAt"] = time.time()
            _save_state()
            return True
        time.sleep(0.3)
    return not _has_running_workstation_process()


def _safe_restart_with_lkg(wait_sec: float = 28.0) -> dict:
    """Cross-restart self-healing: restart release EXE; auto-rollback LKG if startup fails."""
    _stop_workstation_process(wait_sec=5.0)
    first = _launch_workstation(wait_sec=wait_sec)
    if first.get("ok") and first.get("online"):
        return {**first, "rolledBack": False}
    # Startup failed/timed out -> attempt automatic LKG rollback
    rollback_info = None
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import dev_agent
        rollback_info = dev_agent.rollback_lkg_snapshot()
    except Exception as ex:
        rollback_info = {"ok": False, "error": str(ex)}
    if isinstance(rollback_info, dict) and rollback_info.get("ok"):
        _stop_workstation_process(wait_sec=4.0)
        second = _launch_workstation(wait_sec=wait_sec)
        return {**second, "rolledBack": True, "rollbackInfo": rollback_info}
    return {**first, "ok": False, "rolledBack": False, "rollbackInfo": rollback_info}


OFFLINE_TOOLS = [
    {
        "name": "gis_session_control",
        "description": "【开发模式常驻守护】查看工作站在线状态、启动或安全重启 GeoWorkspaceStudio 工作站（启动失败时自动 LKG 回滚）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["status", "launch_app", "restart_app", "safe_restart_app"],
                    "description": "status 查询状态；launch_app / restart_app 启动；safe_restart_app 安全重启并在失败时自动回滚 LKG",
                },
            },
            "required": ["action"],
        },
    }
]


def _handle_offline_mcp(payload: dict) -> tuple[int, dict | None]:
    if not isinstance(payload, dict) or payload.get("jsonrpc") != "2.0":
        return 400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid JSON-RPC 2.0 request"}}
    req_id = payload.get("id")
    method = str(payload.get("method") or "")
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}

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
                "capabilities": {"tools": {"listChanged": True}},
                "serverInfo": {"name": "GeoWorkspaceStudio-MCP-Daemon", "version": "1.1.0"},
                "instructions": (
                    "【GeoWorkspaceStudio 通用接入·软件专属 MCP（开发模式常驻守护 · 拒绝盲写软件）】\n"
                    "当前工作站未启动，但本软件 MCP 常驻隧道在线，适配所有标准 MCP 接入方（ChatGPT、Gemini、Claude、Codex、Grok CLI、Harness、IDE Agent 及各类外部本机 MCP）。我独有工作站实时运行态、黄金避坑知识库（gis_kb_query）、架构规范 Skill 中心（gis_skill_list）、真机 UI/画布操控、插件沙箱与 4D 主动自检能力。\n"
                    "严禁任何接入方在未获取软件 MCP 知识库与运行态前盲写源码！请先调用 gis_session_control(action='launch_app') 启动工作站并接管完整软件 MCP 能力。"
                ),
            },
        }
    if method == "tools/list":
        return 200, {"jsonrpc": "2.0", "id": req_id, "result": {"tools": OFFLINE_TOOLS}}
    if method == "tools/call":
        tname = str(params.get("name") or "")
        targs = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        if tname == "gis_session_control":
            act = str(targs.get("action") or "status").strip().lower()
            if act in ("launch_app", "restart_app"):
                res = _launch_workstation(wait_sec=25.0)
            else:
                with _LOCK:
                    res = {
                        "ok": True,
                        "daemon": True,
                        **dict(_STATE),
                        "antiBlindCodingNotice": "工作站当前离线。严禁任何接入方（AI / Agent / Codex / Grok CLI / Harness / IDE 或外部本机 MCP）跳过软件 MCP 盲写源码；请先调用 gis_session_control(action='launch_app') 启动工作站，再依次查询 gis_kb_query / gis_get_state / gis_skill_list 后动工。",
                    }
        else:
            res = {
                "ok": False,
                "offline": True,
                "daemon": True,
                "error": "GeoWorkspaceStudio 工作站当前未运行（开发模式常驻隧道保持在线）。请调用 gis_session_control(action='launch_app') 启动工作站。",
            }
        return 200, {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "content": [{"type": "text", "text": json.dumps(res, ensure_ascii=False)}],
                "isError": not bool(res.get("ok", True)),
            },
        }
    return 200, {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}


class DaemonHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        return

    def _send_json(self, code: int, obj: dict | None, extra_headers: dict | None = None) -> None:
        body = b"" if obj is None else json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _read_body(self) -> bytes:
        te = str(self.headers.get("Transfer-Encoding") or "").lower()
        if "chunked" in te:
            chunks = []
            total = 0
            while True:
                line = self.rfile.readline(65536)
                if not line:
                    break
                size_str = line.split(b";", 1)[0].strip()
                if not size_str:
                    continue
                size = int(size_str, 16)
                if size <= 0:
                    self.rfile.readline(65536)
                    break
                data = self.rfile.read(size)
                chunks.append(data)
                total += len(data)
                self.rfile.readline(65536)
                if total > 16 * 1024 * 1024:
                    break
            return b"".join(chunks)
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except Exception:
            length = 0
        if length <= 0:
            return b""
        return self.rfile.read(min(length, 16 * 1024 * 1024))

    def _proxy_to_backend(self, method: str, body: bytes) -> bool:
        with _LOCK:
            online = bool(_STATE["online"])
            port = int(_STATE["activePort"])
            if not online or port <= 0:
                healed, healed_port = _self_heal_online_locked()
                if healed:
                    online = True
                    port = healed_port
                    _save_state()
        if not online or port <= 0:
            return False
        conn = None
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=135)
            fwd_headers = {}
            for hk in ("Authorization", "Content-Type", "Accept", "Mcp-Session-Id", "User-Agent", "Host"):
                val = self.headers.get(hk)
                if val:
                    fwd_headers[hk] = val
            if body:
                fwd_headers["Content-Length"] = str(len(body))
            target_path = self.path if self.path.startswith("/") else ("/" + self.path)
            if not target_path.startswith("/mcp"):
                target_path = "/mcp" + (target_path if target_path.startswith("/") else ("/" + target_path))
            conn.request(method, target_path, body=body if body else None, headers=fwd_headers)
            resp = conn.getresponse()
            resp_body = resp.read()
            self.send_response(resp.status)
            for k, v in resp.getheaders():
                kl = k.lower()
                if kl in ("transfer-encoding", "connection", "keep-alive", "content-length"):
                    continue
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(resp_body)))
            self.end_headers()
            if resp_body:
                self.wfile.write(resp_body)
            return True
        except (ConnectionRefusedError, ConnectionResetError, OSError):
            with _LOCK:
                if int(_STATE["activePort"]) == port:
                    _STATE["online"] = False
                    _STATE["updatedAt"] = time.time()
            _save_state()
            return False
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

    def _check_control_auth(self) -> bool:
        tok = self.headers.get("X-GW-MCP-Token") or self.headers.get("Authorization") or ""
        return _verify_token(tok)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path == "/_control/status":
            with _LOCK:
                st = dict(_STATE)
            return self._send_json(200, {"ok": True, **st})
        if self._proxy_to_backend("GET", b""):
            return
        return self._send_json(200, {"ok": True, "service": "GeoWorkspaceStudio-MCP-Daemon", "online": False})

    def do_DELETE(self) -> None:
        if self._proxy_to_backend("DELETE", b""):
            return
        return self._send_json(200, {"ok": True})

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        body = self._read_body()
        if path.startswith("/_control/"):
            if not self._check_control_auth():
                return self._send_json(401, {"ok": False, "error": "Unauthorized control call"})
            try:
                data = json.loads(body.decode("utf-8")) if body else {}
            except Exception:
                data = {}
            if path == "/_control/register":
                with _LOCK:
                    _STATE["activePort"] = int(data.get("port") or 0)
                    _STATE["online"] = _STATE["activePort"] > 0
                    if data.get("exePath"):
                        _STATE["exePath"] = str(data["exePath"])
                    if "devModePersist" in data:
                        _STATE["devModePersist"] = bool(data["devModePersist"])
                    _STATE["updatedAt"] = time.time()
                    st = dict(_STATE)
                _save_state()
                return self._send_json(200, {"ok": True, **st})
            if path == "/_control/offline":
                with _LOCK:
                    _STATE["online"] = False
                    if "devModePersist" in data:
                        _STATE["devModePersist"] = bool(data["devModePersist"])
                    _STATE["updatedAt"] = time.time()
                    st = dict(_STATE)
                _save_state()
                return self._send_json(200, {"ok": True, **st})
            if path == "/_control/safe_restart":
                res = _safe_restart_with_lkg(wait_sec=float(data.get("waitSec") or 28.0))
                return self._send_json(200, res)
            if path == "/_control/shutdown":
                self._send_json(200, {"ok": True, "stopping": True})
                _SHUTDOWN_EVT.set()
                return
            return self._send_json(404, {"ok": False, "error": "Unknown control endpoint"})

        # MCP endpoint: proxy first if backend is online
        if self._proxy_to_backend("POST", body):
            return

        # Offline fallback: require Bearer token or path-embedded token
        auth = self.headers.get("Authorization") or _extract_embedded_token(self.path) or ""
        if not _verify_token(auth):
            return self._send_json(401, {"error": "Unauthorized MCP request"})
        try:
            payload = json.loads(body.decode("utf-8")) if body else {}
        except Exception:
            return self._send_json(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}})
        code, resp = _handle_offline_mcp(payload)
        return self._send_json(code, resp)


def run_daemon(port: int = DAEMON_PORT) -> None:
    _load_initial_state()
    _save_state()
    server = ThreadingHTTPServer((DAEMON_HOST, int(port)), DaemonHandler)
    server.daemon_threads = True

    def _watch_shutdown() -> None:
        _SHUTDOWN_EVT.wait()
        try:
            server.shutdown()
        except Exception:
            pass

    threading.Thread(target=_watch_shutdown, name="daemon-shutdown", daemon=True).start()
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        try:
            server.server_close()
        except Exception:
            pass


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=DAEMON_PORT)
    args = ap.parse_args()
    run_daemon(args.port)
