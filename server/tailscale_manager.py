"""On-demand Tailscale installer, dedicated serve-path mapper, and updater for GeoWorkspaceStudio."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

import gw_data_manager

APP_ROOT = Path(__file__).resolve().parent.parent
SERVE_SUBPATH = "/zerogis-mcp"
SERVE_HTTPS_PORT = 8443
STABLE_FEED_URL = "https://pkgs.tailscale.com/stable/?mode=json"
DOWNLOAD_BASE_URL = "https://pkgs.tailscale.com/stable/"

_LOCK = threading.RLock()
_FUNNEL_PROC: subprocess.Popen | None = None
_STATE = {
    "installing": False,
    "updating": False,
    "progress": "",
    "lastError": "",
    "authUrl": "",
    "latestVersion": "",
    "latestMsi": "",
    "lastUpdateCheck": 0.0,
}


def _runtime_ts_dir() -> Path:
    cand = APP_ROOT / "runtime" / "tailscale"
    if (cand / "manifest.json").exists() or any(cand.glob("*.msi")):
        return cand
    rel_cand = APP_ROOT / "release" / "runtime" / "tailscale"
    if (rel_cand / "manifest.json").exists() or any(rel_cand.glob("*.msi")):
        return rel_cand
    cand.mkdir(parents=True, exist_ok=True)
    return cand


def _find_bundled_msi() -> tuple[Path | None, dict]:
    ts_dir = _runtime_ts_dir()
    manifest = {}
    mf = ts_dir / "manifest.json"
    if mf.exists():
        try:
            manifest = json.loads(mf.read_text(encoding="utf-8"))
        except Exception:
            manifest = {}
    fname = str(manifest.get("filename") or "")
    if fname and (ts_dir / fname).is_file():
        return ts_dir / fname, manifest
    msis = sorted(ts_dir.glob("tailscale-setup-*-amd64.msi"), reverse=True)
    if msis:
        return msis[0], manifest
    return None, manifest


def _find_tailscale_exe() -> str:
    found = shutil.which("tailscale") or shutil.which("tailscale.exe")
    if found:
        return found
    for cand in (
        r"C:\Program Files\Tailscale\tailscale.exe",
        r"C:\Program Files (x86)\Tailscale\tailscale.exe",
    ):
        if os.path.isfile(cand):
            return cand
    return ""


def _run_ts(args: list[str], timeout: float = 8.0) -> tuple[int, str, str]:
    exe = _find_tailscale_exe()
    if not exe:
        return -1, "", "未检测到已安装的 Tailscale"
    try:
        cp = subprocess.run(
            [exe, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return cp.returncode, cp.stdout.strip(), cp.stderr.strip()
    except subprocess.TimeoutExpired:
        return -2, "", "Tailscale 命令执行超时"
    except OSError as ex:
        return -3, "", str(ex)


def _parse_ver_tuple(v: str) -> tuple[int, ...]:
    nums = re.findall(r"\d+", str(v or ""))
    return tuple(int(n) for n in nums[:3]) if nums else (0, 0, 0)


def get_status(port: int) -> dict:
    exe = _find_tailscale_exe()
    msi_path, manifest = _find_bundled_msi()
    bundled_ver = str(manifest.get("version") or "")
    if not bundled_ver and msi_path:
        m = re.search(r"tailscale-setup-([0-9.]+)-amd64\.msi", msi_path.name)
        if m:
            bundled_ver = m.group(1)

    installed = bool(exe)
    version = ""
    backend_state = "NotInstalled"
    logged_in = False
    dns_name = ""
    ips: list[str] = []
    serve_active = False
    funnel_active = False
    auth_url = _STATE.get("authUrl", "")

    if installed:
        rc, out, _ = _run_ts(["version"], timeout=4.0)
        if rc == 0 and out:
            version = out.splitlines()[0].strip()
        rc, out, _ = _run_ts(["status", "--json"], timeout=5.0)
        if rc == 0 and out:
            try:
                st = json.loads(out)
                backend_state = str(st.get("BackendState") or "Unknown")
                logged_in = backend_state == "Running"
                self_node = st.get("Self") or {}
                dns_name = str(self_node.get("DNSName") or "").rstrip(".")
                ips = [str(x) for x in (self_node.get("TailscaleIPs") or [])]
                if st.get("AuthURL"):
                    auth_url = str(st["AuthURL"])
            except Exception:
                pass
        if logged_in:
            rc_s, out_s, _ = _run_ts(["serve", "status", "--json"], timeout=4.0)
            serve_port_found = SERVE_HTTPS_PORT
            funnel_active = False
            if rc_s == 0 and out_s:
                try:
                    sv = json.loads(out_s)
                    allow_funnel = dict(sv.get("AllowFunnel") or {})
                    web_maps = [sv.get("Web") or {}]
                    for fg in (sv.get("Foreground") or {}).values():
                        if isinstance(fg, dict):
                            if fg.get("Web"):
                                web_maps.append(fg.get("Web"))
                            if isinstance(fg.get("AllowFunnel"), dict):
                                allow_funnel.update(fg.get("AllowFunnel"))
                    for web_map in web_maps:
                        for host_key, host_cfg in web_map.items():
                            handlers = (host_cfg or {}).get("Handlers") or {}
                            if SERVE_SUBPATH in handlers:
                                serve_active = True
                                if allow_funnel.get(host_key):
                                    funnel_active = True
                                if ":" in str(host_key):
                                    try:
                                        serve_port_found = int(str(host_key).rsplit(":", 1)[1])
                                    except Exception:
                                        serve_port_found = SERVE_HTTPS_PORT
                                break
                        if serve_active:
                            break
                except Exception:
                    pass

    mcp_local = f"http://127.0.0.1:{port}/mcp"
    if dns_name and serve_active:
        port_part = "" if serve_port_found == 443 else f":{serve_port_found}"
        mcp_public = f"https://{dns_name}{port_part}{SERVE_SUBPATH}"
    else:
        mcp_public = ""
    latest_ver = _STATE.get("latestVersion", "")
    update_available = bool(
        latest_ver and version and _parse_ver_tuple(latest_ver) > _parse_ver_tuple(version)
    )

    with _LOCK:
        return {
            "installed": installed,
            "exePath": exe,
            "version": version,
            "bundledReady": bool(msi_path),
            "bundledVersion": bundled_ver,
            "bundledFile": str(msi_path) if msi_path else "",
            "backendState": backend_state,
            "loggedIn": logged_in,
            "dnsName": dns_name,
            "tailscaleIps": ips,
            "servePath": SERVE_SUBPATH,
            "serveActive": serve_active,
            "funnelActive": funnel_active,
            "mcpLocalUrl": mcp_local,
            "mcpPublicUrl": mcp_public,
            "authUrl": auth_url,
            "installing": _STATE["installing"],
            "updating": _STATE["updating"],
            "progress": _STATE["progress"],
            "lastError": _STATE["lastError"],
            "latestVersion": latest_ver,
            "updateAvailable": update_available,
            "lastUpdateCheck": _STATE["lastUpdateCheck"],
        }


def _launch_msi_elevated(msi_path: Path, state_key: str, label: str) -> dict:
    with _LOCK:
        if _STATE["installing"] or _STATE["updating"]:
            raise ValueError("Tailscale 安装或更新任务正在进行中，请稍候")
        _STATE[state_key] = True
        _STATE["progress"] = f"正在启动 {label}（请在系统 UAC 窗口确认）…"
        _STATE["lastError"] = ""

    def _worker():
        try:
            ps_cmd = (
                f"$p = Start-Process -FilePath 'msiexec.exe' "
                f"-ArgumentList '/i','\"{str(msi_path)}\"','/qb','/norestart' "
                f"-Verb RunAs -PassThru -Wait; exit $p.ExitCode"
            )
            cp = subprocess.run(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            with _LOCK:
                if cp.returncode == 0:
                    _STATE["progress"] = f"{label}完成"
                    _STATE["lastError"] = ""
                else:
                    _STATE["lastError"] = f"{label}退出码 {cp.returncode}：{cp.stderr.strip() or cp.stdout.strip() or '用户取消或权限不足'}"
                    _STATE["progress"] = ""
        except Exception as ex:
            with _LOCK:
                _STATE["lastError"] = f"{label}异常：{ex}"
                _STATE["progress"] = ""
        finally:
            with _LOCK:
                _STATE[state_key] = False

    threading.Thread(target=_worker, name=f"ts-{state_key}", daemon=True).start()
    return {"ok": True, "started": True, "msi": str(msi_path)}


def install_bundled() -> dict:
    msi_path, _ = _find_bundled_msi()
    if not msi_path or not msi_path.exists():
        raise ValueError("未找到内置 Tailscale 离线安装包（runtime/tailscale）")
    return _launch_msi_elevated(msi_path, "installing", f"安装 Tailscale ({msi_path.name})")


def trigger_login() -> dict:
    exe = _find_tailscale_exe()
    if not exe:
        raise ValueError("请先安装 Tailscale")
    rc, out, err = _run_ts(["status", "--json"], timeout=5.0)
    if rc == 0 and out:
        try:
            st = json.loads(out)
            if st.get("BackendState") == "Running":
                return {"ok": True, "loggedIn": True, "authUrl": ""}
            if st.get("AuthURL"):
                with _LOCK:
                    _STATE["authUrl"] = str(st["AuthURL"])
                return {"ok": True, "loggedIn": False, "authUrl": str(st["AuthURL"])}
        except Exception:
            pass
    # Trigger interactive login link retrieval without blocking forever
    try:
        proc = subprocess.Popen(
            [exe, "up", "--timeout=3s"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        out2, err2 = proc.communicate(timeout=6.0)
        combined = (out2 or "") + "\n" + (err2 or "")
        m = re.search(r"https://login\.tailscale\.com/\S+", combined)
        if m:
            url = m.group(0).rstrip(".,;)")
            with _LOCK:
                _STATE["authUrl"] = url
            return {"ok": True, "loggedIn": False, "authUrl": url}
    except Exception:
        pass
    # Re-read status JSON for AuthURL
    rc2, out3, _ = _run_ts(["status", "--json"], timeout=4.0)
    if rc2 == 0 and out3:
        try:
            st2 = json.loads(out3)
            url = str(st2.get("AuthURL") or "")
            if url:
                with _LOCK:
                    _STATE["authUrl"] = url
            return {"ok": True, "loggedIn": st2.get("BackendState") == "Running", "authUrl": url}
        except Exception:
            pass
    return {"ok": True, "loggedIn": False, "authUrl": _STATE.get("authUrl", "")}


def _stop_funnel_proc() -> None:
    global _FUNNEL_PROC
    with _LOCK:
        proc = _FUNNEL_PROC
        _FUNNEL_PROC = None
    if proc is not None:
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3.0)
                except Exception:
                    proc.kill()
        except Exception:
            pass


def _clear_legacy_bg_rule() -> None:
    """Remove any leftover persistent --bg rule on :8443 /zerogis-mcp without touching ZERO's :443."""
    _run_ts(["funnel", "--yes", f"--https={SERVE_HTTPS_PORT}", f"--set-path={SERVE_SUBPATH}", "off"], timeout=6.0)
    _run_ts(["serve", "--yes", f"--https={SERVE_HTTPS_PORT}", f"--set-path={SERVE_SUBPATH}", "off"], timeout=6.0)


def _spawn_foreground_tunnel(exe: str, subcmd: str, target: str) -> tuple[bool, str]:
    global _FUNNEL_PROC
    _stop_funnel_proc()
    proc = subprocess.Popen(
        [exe, subcmd, "--yes", f"--https={SERVE_HTTPS_PORT}", f"--set-path={SERVE_SUBPATH}", target],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    with _LOCK:
        _FUNNEL_PROC = proc
    deadline = time.time() + 6.0
    while time.time() < deadline:
        if proc.poll() is not None:
            out, err = proc.communicate(timeout=1.0)
            _stop_funnel_proc()
            return False, (err or out or f"tailscale {subcmd} 进程提前退出 (rc={proc.returncode})").strip()
        time.sleep(0.35)
        st = get_status(0)
        if st.get("serveActive"):
            return True, ""
    return True, ""


DAEMON_PORT = 54900
DEV_TUNNEL_MARKER = gw_data_manager.GW_DATA_ROOT / ".dev_tunnel_persist"


def _find_workstation_exe() -> str:
    here = Path(__file__).resolve().parent.parent
    for cand in (here / "GeoWorkspaceStudio.exe", here / "release" / "GeoWorkspaceStudio.exe"):
        if cand.exists():
            return str(cand)
    return ""


def _read_mcp_token() -> str:
    try:
        tf = gw_data_manager.GW_DATA_ROOT / ".mcp_token"
        if tf.exists():
            return tf.read_text(encoding="utf-8").strip()
    except Exception:
        pass
    return ""


def is_dev_persist_enabled() -> bool:
    try:
        return DEV_TUNNEL_MARKER.exists()
    except Exception:
        return False


def set_dev_persist_marker(enabled: bool) -> None:
    try:
        gw_data_manager.ensure_dirs()
        if enabled:
            DEV_TUNNEL_MARKER.write_text(json.dumps({"enabled": True, "ts": time.time()}), encoding="utf-8")
        elif DEV_TUNNEL_MARKER.exists():
            DEV_TUNNEL_MARKER.unlink()
    except Exception:
        pass


def _daemon_request(method: str, path: str, payload: dict | None = None, timeout: float = 2.5) -> dict | None:
    import http.client
    conn = None
    try:
        conn = http.client.HTTPConnection("127.0.0.1", DAEMON_PORT, timeout=timeout)
        headers = {"X-GW-MCP-Token": _read_mcp_token()}
        body = None
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
            headers["Content-Length"] = str(len(body))
        conn.request(method, path, body=body, headers=headers)
        resp = conn.getresponse()
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw else {"ok": resp.status < 400}
    except Exception:
        return None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def daemon_status() -> dict:
    st = _daemon_request("GET", "/_control/status", timeout=1.5)
    if isinstance(st, dict) and st.get("ok"):
        return {"running": True, **st}
    return {"running": False, "activePort": 0, "online": False, "devModePersist": is_dev_persist_enabled()}


def ensure_daemon_running(port: int, dev_persist: bool = True) -> dict:
    st = daemon_status()
    exe_path = _find_workstation_exe()
    if not st.get("running"):
        daemon_script = Path(__file__).resolve().parent / "mcp_daemon.py"
        if daemon_script.exists():
            flags = (
                getattr(subprocess, "DETACHED_PROCESS", 0)
                | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
                | getattr(subprocess, "CREATE_NO_WINDOW", 0)
            )
            subprocess.Popen(
                [sys.executable, str(daemon_script), "--port", str(DAEMON_PORT)],
                cwd=str(daemon_script.parent),
                creationflags=flags,
                close_fds=True,
            )
            deadline = time.time() + 4.0
            while time.time() < deadline:
                time.sleep(0.2)
                st = daemon_status()
                if st.get("running"):
                    break
    if st.get("running") and port > 0:
        reg = _daemon_request("POST", "/_control/register", {
            "port": int(port),
            "exePath": exe_path,
            "devModePersist": bool(dev_persist),
        })
        if isinstance(reg, dict):
            return {"running": True, **reg}
    return st


def notify_daemon_register(port: int, dev_persist: bool | None = None) -> dict:
    st = daemon_status()
    if not st.get("running"):
        if dev_persist or is_dev_persist_enabled():
            return ensure_daemon_running(port, dev_persist=True)
        return st
    payload = {"port": int(port), "exePath": _find_workstation_exe()}
    if dev_persist is not None:
        payload["devModePersist"] = bool(dev_persist)
    res = _daemon_request("POST", "/_control/register", payload)
    return {"running": True, **(res or {})}


def notify_daemon_offline(dev_persist: bool = True) -> None:
    _daemon_request("POST", "/_control/offline", {"devModePersist": bool(dev_persist)}, timeout=1.5)


def stop_daemon() -> None:
    _daemon_request("POST", "/_control/shutdown", {}, timeout=1.5)


def _enable_bg_tunnel(exe: str, subcmd: str, target: str) -> tuple[bool, str]:
    rc, out, err = _run_ts(
        [subcmd, "--bg", "--yes", f"--https={SERVE_HTTPS_PORT}", f"--set-path={SERVE_SUBPATH}", target],
        timeout=10.0,
    )
    if rc == 0:
        return True, ""
    return False, (err or out or f"tailscale {subcmd} --bg 开启失败 (rc={rc})").strip()


def promote_to_dev_persistent(port: int) -> dict:
    """Upgrade an active tunnel to persistent Dev-Mode daemon mode so closing app preserves tunnel."""
    set_dev_persist_marker(True)
    ensure_daemon_running(port, dev_persist=True)
    st = get_status(port)
    if st.get("serveActive"):
        exe = _find_tailscale_exe()
        if exe:
            _stop_funnel_proc()
            target = f"http://127.0.0.1:{DAEMON_PORT}/mcp"
            ok, _ = _enable_bg_tunnel(exe, "funnel", target)
            if not ok:
                _enable_bg_tunnel(exe, "serve", target)
    return get_status(port)


def demote_from_dev_persistent(port: int) -> dict:
    """Switch from Dev-Mode persistent tunnel back to normal session-bound User Mode WITHOUT killing the active MCP tunnel."""
    set_dev_persist_marker(False)
    try:
        if daemon_status().get("running"):
            notify_daemon_register(port, dev_persist=False)
    except Exception:
        pass
    return get_status(port)


def enable_serve(port: int, dev_persist: bool = False) -> dict:
    exe = _find_tailscale_exe()
    if not exe:
        raise ValueError("尚未安装 Tailscale，请先点击「安装内置 Tailscale」")
    st = get_status(port)
    if not st["loggedIn"]:
        raise ValueError("Tailscale 尚未登录，请先完成 Tailscale 账号登录")
    use_persist = bool(dev_persist or is_dev_persist_enabled())
    _clear_legacy_bg_rule()
    if use_persist:
        set_dev_persist_marker(True)
        ensure_daemon_running(port, dev_persist=True)
        target = f"http://127.0.0.1:{DAEMON_PORT}/mcp"
        ok, err_msg = _enable_bg_tunnel(exe, "funnel", target)
        used_funnel = ok
        if not ok:
            ok2, err_msg2 = _enable_bg_tunnel(exe, "serve", target)
            if not ok2:
                msg = err_msg or err_msg2 or "tailscale funnel/serve 常驻开启失败"
                with _LOCK:
                    _STATE["lastError"] = msg
                raise ValueError(msg)
    else:
        target = f"http://127.0.0.1:{port}/mcp"
        # Run as Foreground child process so user-mode tunnel closes automatically when app exits
        ok, err_msg = _spawn_foreground_tunnel(exe, "funnel", target)
        used_funnel = ok
        if not ok:
            ok2, err_msg2 = _spawn_foreground_tunnel(exe, "serve", target)
            if not ok2:
                msg = err_msg or err_msg2 or "tailscale funnel/serve 开启失败"
                with _LOCK:
                    _STATE["lastError"] = msg
                raise ValueError(msg)
    with _LOCK:
        _STATE["lastError"] = ""
    after = get_status(port)
    if not after.get("serveActive"):
        _stop_funnel_proc()
        msg = "隧道进程已启动但未检测到活跃状态，请确认 Tailscale Funnel/Serve 已在管理后台启用"
        with _LOCK:
            _STATE["lastError"] = msg
        raise ValueError(msg)
    scope_txt = "公网 + 内网（Funnel）" if (used_funnel and after.get("funnelActive")) else "仅 Tailnet 内网（Serve）"
    life_txt = "开发模式常驻守护，重启/关闭软件不断连" if use_persist else "随软件关闭自动断开"
    return {"ok": True, **after, "devPersist": use_persist, "message": f"MCP 隧道已开启（{scope_txt}，{life_txt}）：{after.get('mcpPublicUrl')}"}


def disable_serve(port: int) -> dict:
    set_dev_persist_marker(False)
    _stop_funnel_proc()
    stop_daemon()
    if not _find_tailscale_exe():
        return {"ok": True, **get_status(port), "message": "Tailscale 未安装"}
    _clear_legacy_bg_rule()
    with _LOCK:
        _STATE["lastError"] = ""
    return {"ok": True, **get_status(port), "message": "已关闭 MCP 隧道与常驻守护"}


def shutdown(port: int = 0, keep_alive_for_dev: bool = False) -> None:
    """Called on graceful_shutdown / exit. In Dev Mode, keeps daemon & tunnel alive."""
    try:
        if keep_alive_for_dev:
            notify_daemon_offline(dev_persist=True)
            return
        set_dev_persist_marker(False)
        _stop_funnel_proc()
        stop_daemon()
        if _find_tailscale_exe():
            _clear_legacy_bg_rule()
    except Exception:
        pass


def check_update(port: int) -> dict:
    req = urllib.request.Request(
        STABLE_FEED_URL,
        headers={"User-Agent": "ZEROGIS-GeoWorkspaceStudio/2.1"},
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except Exception as ex:
        raise ValueError(f"检查 Tailscale 更新失败：{ex}")
    latest_ver = str(payload.get("Version") or payload.get("TarballsVersion") or "").strip()
    msis = payload.get("MSIs") or {}
    msi_name = str(msis.get("amd64") or "").strip()
    if not latest_ver:
        raise ValueError("无法解析 Tailscale 官方稳定版版本号")
    with _LOCK:
        _STATE["latestVersion"] = latest_ver
        _STATE["latestMsi"] = msi_name
        _STATE["lastUpdateCheck"] = time.time()
        _STATE["lastError"] = ""
    return get_status(port)


def apply_update(port: int) -> dict:
    with _LOCK:
        if _STATE["installing"] or _STATE["updating"]:
            raise ValueError("Tailscale 安装或更新任务正在进行中")
        latest_ver = _STATE.get("latestVersion", "")
        msi_name = _STATE.get("latestMsi", "")
    if not latest_ver or not msi_name:
        check_update(port)
        with _LOCK:
            latest_ver = _STATE.get("latestVersion", "")
            msi_name = _STATE.get("latestMsi", "")
    if not msi_name:
        raise ValueError("官方发布源未提供 amd64 MSI 下载地址")

    with _LOCK:
        _STATE["updating"] = True
        _STATE["progress"] = f"正在下载 Tailscale {latest_ver} ({msi_name})…"
        _STATE["lastError"] = ""

    def _download_and_upgrade():
        try:
            url = DOWNLOAD_BASE_URL + msi_name
            stage_path = gw_data_manager.bucket_path("exports_staging", msi_name)
            req = urllib.request.Request(url, headers={"User-Agent": "ZEROGIS-GeoWorkspaceStudio/2.1"})
            with urllib.request.urlopen(req, timeout=120) as resp, open(stage_path, "wb") as fh:
                shutil.copyfileobj(resp, fh, length=1024 * 1024)
            size = stage_path.stat().st_size
            if size < 20 * 1024 * 1024:
                stage_path.unlink(missing_ok=True)
                raise ValueError("下载的安装包体积异常，已中止升级")
            h = hashlib.sha256(stage_path.read_bytes()).hexdigest()
            # Refresh bundled offline cache in runtime/tailscale
            ts_dir = _runtime_ts_dir()
            ts_dir.mkdir(parents=True, exist_ok=True)
            cached_msi = ts_dir / msi_name
            shutil.copy2(stage_path, cached_msi)
            manifest = {"version": latest_ver, "filename": msi_name, "size": size, "sha256": h}
            (ts_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            gw_data_manager.register_artifact(stage_path, "exports_staging", label=f"Tailscale {latest_ver} 安装包", retain=False, source="tailscale_updater")

            with _LOCK:
                _STATE["progress"] = f"下载校验完成，正在原地升级 Tailscale {latest_ver}（请在 UAC 窗口确认）…"
            ps_cmd = (
                f"$p = Start-Process -FilePath 'msiexec.exe' "
                f"-ArgumentList '/i','\"{str(cached_msi)}\"','/qb','/norestart' "
                f"-Verb RunAs -PassThru -Wait; exit $p.ExitCode"
            )
            cp = subprocess.run(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            with _LOCK:
                if cp.returncode == 0:
                    _STATE["progress"] = f"Tailscale 已升级至 {latest_ver}"
                    _STATE["lastError"] = ""
                else:
                    _STATE["lastError"] = f"升级退出码 {cp.returncode}：{cp.stderr.strip() or '用户取消或权限不足'}"
                    _STATE["progress"] = ""
        except Exception as ex:
            with _LOCK:
                _STATE["lastError"] = f"更新失败：{ex}"
                _STATE["progress"] = ""
        finally:
            with _LOCK:
                _STATE["updating"] = False

    threading.Thread(target=_download_and_upgrade, name="ts-update", daemon=True).start()
    return {"ok": True, "started": True, "targetVersion": latest_ver}