"""Unit tests for GeoWorkspaceStudio Local Dev Agent (server/dev_agent.py & MCP wiring)."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER_DIR = ROOT / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import dev_agent
import dev_mode_auth
import gw_data_manager
import mcp_gateway


class TestLocalDevAgent(unittest.TestCase):
    def test_redact_text_strips_secrets_paths_and_lan_ips(self):
        s = r"token=abc12345 path=C:\Users\Administrator\Desktop\secret.gdb host=172.16.17.101"
        out = dev_agent.redact_text(s)
        self.assertNotIn("abc12345", out)
        self.assertNotIn("Administrator", out)
        self.assertNotIn("172.16.17.101", out)
        self.assertIn("[REDACTED]", out)
        self.assertIn("<USER_HOME>\\", out)
        self.assertIn("<LAN_IP>", out)

    def test_detect_release_diff_classifies_scopes(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp) / "dev"
            r = Path(tmp) / "rel"
            (d / "web").mkdir(parents=True)
            (r / "web").mkdir(parents=True)
            (d / "server").mkdir(parents=True)
            (r / "server").mkdir(parents=True)

            (d / "web" / "a.js").write_text("const a = 1;", encoding="utf-8")
            (r / "web" / "a.js").write_text("const a = 1;", encoding="utf-8")
            diff0 = dev_agent.detect_release_diff(d, r)
            self.assertEqual(diff0["scope"], "no_changes")

            (d / "web" / "a.js").write_text("const a = 2;", encoding="utf-8")
            diff1 = dev_agent.detect_release_diff(d, r)
            self.assertEqual(diff1["scope"], "frontend_or_assets_only")
            self.assertIn("web/a.js", diff1["frontendFiles"])

            (d / "server" / "x.py").write_text("x = 1", encoding="utf-8")
            diff2 = dev_agent.detect_release_diff(d, r)
            self.assertEqual(diff2["scope"], "backend_touched")
            self.assertIn("server/x.py", diff2["backendFiles"])

    def test_scan_recent_logs_counts_errors_and_stalls(self):
        with tempfile.TemporaryDirectory() as tmp:
            ld = Path(tmp)
            lines = [
                json.dumps({"level": "INFO", "component": "python.api", "event": "STARTUP", "message": "ok"}),
                json.dumps({"level": "WARNING", "component": "web.ui", "event": "HEARTBEAT_STALL", "message": "心跳停滞 6.2s"}),
                json.dumps({"level": "ERROR", "component": "python.gdal", "event": "OPEN_FAIL", "message": r"failed C:\Users\Bob\a.gdb"}),
            ]
            (ld / "2026-12-24.jsonl").write_text("\n".join(lines), encoding="utf-8")
            res = dev_agent.scan_recent_logs(ld)
            self.assertTrue(res["ok"])
            self.assertEqual(res["errorCount"], 1)
            self.assertEqual(res["warningCount"], 1)
            self.assertEqual(res["heartbeatStalls"], 1)
            self.assertNotIn("Bob", json.dumps(res, ensure_ascii=False))

    def test_mcp_exposes_and_runs_prepare_context_and_check_only(self):
        c1, r1 = mcp_gateway.handle_mcp_jsonrpc({"jsonrpc": "2.0", "id": 10, "method": "tools/list", "params": {}})
        self.assertEqual(c1, 200)
        names = {t["name"] for t in r1["result"]["tools"]}
        self.assertIn("gis_agent_prepare_context", names)
        self.assertIn("gis_agent_deliver_and_verify", names)

        c2, r2 = mcp_gateway.handle_mcp_jsonrpc({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {"name": "gis_agent_prepare_context", "arguments": {"module": "mcp", "intent": "测试上下文简报", "includeLogs": False}},
        })
        self.assertEqual(c2, 200)
        b2 = json.loads(r2["result"]["content"][0]["text"])
        self.assertTrue(b2["ok"])
        self.assertGreaterEqual(b2["kbRulesCount"], 1)

        # Dev mode gate test for deliver_and_verify
        tok = dev_mode_auth.create_restart_resume_token("__test_agent_owner__", dev_user="unit_dev", ttl_sec=30)
        self.assertTrue(tok["ok"])
        self.assertTrue(dev_mode_auth.try_consume_restart_resume_token("__test_agent_owner__"))
        try:
            c3, r3 = mcp_gateway.handle_mcp_jsonrpc({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "gis_agent_deliver_and_verify",
                    "arguments": {"mode": "check_only", "runUiAudit": False, "runContractGate": False, "recordEpisode": False},
                },
            })
            self.assertEqual(c3, 200)
            b3 = json.loads(r3["result"]["content"][0]["text"])
            self.assertTrue(b3["ok"])
            self.assertEqual(b3["mode"], "check_only")
        finally:
            dev_mode_auth.lock("__test_agent_owner__")

    def test_dashboard_summary_and_lkg_rollback_roundtrip(self):
        dash = dev_agent.get_agent_dashboard_summary(limit=10)
        self.assertTrue(dash["ok"])
        self.assertIn("stats", dash)
        self.assertIn("modelSlots", dash)
        self.assertIn("evolution", dash)
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp) / "dev"
            r = Path(tmp) / "rel"
            (r / "server").mkdir(parents=True)
            (d / "server").mkdir(parents=True)
            target = r / "server" / "dev_agent.py"
            target.write_text("# v1 good", encoding="utf-8")
            snap = dev_agent.create_lkg_snapshot("unit_test", dev_root=d, release_root=r)
            self.assertTrue(snap["ok"])
            self.assertEqual(snap["fileCount"], 1)
            target.write_text("# v2 broken", encoding="utf-8")
            rb = dev_agent.rollback_lkg_snapshot(snap["name"], dev_root=d, release_root=r)
            self.assertTrue(rb["ok"])
            self.assertEqual(target.read_text(encoding="utf-8"), "# v1 good")

    def test_evolution_proposals_and_model_slot_contract(self):
        orig_root = gw_data_manager.GW_DATA_ROOT
        try:
            with tempfile.TemporaryDirectory() as tmp:
                gw_data_manager.GW_DATA_ROOT = Path(tmp)
                probe = dev_agent.probe_model_slots()
                self.assertTrue(probe["ok"])
                self.assertEqual(probe["schemaVersion"], "1.0")
                self.assertEqual(probe["slots"]["logTriage"], "rule_fallback")
                self.assertEqual(probe["slots"]["kbRanker"], "rule_fallback")

                fake_eps = [{"ok": False, "uiAuditFindings": 2}, {"ok": False, "uiAuditFindings": 1}]
                fake_opt = {"recentFriction": [{"tool": "gis_dialog_action", "error": "timeout"}, {"tool": "gis_dialog_action", "error": "timeout"}]}
                fake_logs = {"errorCount": 4, "heartbeatStalls": 0, "topIssues": [{"component": "python.api", "summary": "boom"}]}
                evo = dev_agent.generate_evolution_proposals(episodes=fake_eps, opt_summary=fake_opt, log_triage=fake_logs)
                self.assertTrue(evo["ok"])
                self.assertGreaterEqual(evo["pendingCount"], 3)
                first_prop = evo["proposals"][0]
                ign = dev_agent.decide_evolution_proposal(first_prop["id"], "ignore", proposal=first_prop)
                self.assertTrue(ign["ok"])
                evo2 = dev_agent.generate_evolution_proposals(episodes=fake_eps, opt_summary=fake_opt, log_triage=fake_logs)
                self.assertEqual(evo2["pendingCount"], evo["pendingCount"] - 1)
                self.assertEqual(evo2["ignoredCount"], 1)
        finally:
            gw_data_manager.GW_DATA_ROOT = orig_root


    def test_deliver_kb_contribution_and_evolution_hint(self):
        import knowledge_base
        orig_root = gw_data_manager.GW_DATA_ROOT
        try:
            with tempfile.TemporaryDirectory() as tmp:
                gw_data_manager.GW_DATA_ROOT = Path(tmp)
                res1 = dev_agent.deliver_and_verify(
                    mode="check_only",
                    run_ui_audit=False,
                    run_contract_gate=False,
                    record_ep=False,
                    kb_contribution={
                        "module": "mcp",
                        "title": "单元测试黄金库贡献词条",
                        "rule": "验证 deliver_and_verify 可顺手沉淀 KB 并刷新 kb_ranker",
                        "kind": "rule",
                        "scope": "local",
                    },
                )
                self.assertTrue(res1["ok"])
                kbr = res1.get("kbContributionResult") or {}
                self.assertTrue(kbr.get("ok"))
                self.assertEqual(kbr.get("scope"), "local")
                q = knowledge_base.query_kb(module="mcp", query="单元测试黄金库贡献词条")
                self.assertGreaterEqual(q.get("count", 0), 1)

                dash = dev_agent.get_agent_dashboard_summary(limit=5)
                self.assertIn("adoptionStats", dash)
                self.assertIn("adoptionRate", dash["adoptionStats"])
        finally:
            gw_data_manager.GW_DATA_ROOT = orig_root

    def test_golden_kb_dual_write_mirror(self):
        import knowledge_base
        orig_proj = knowledge_base.PROJECT_ROOT
        orig_gold = knowledge_base.GOLDEN_KB_PATH
        try:
            with tempfile.TemporaryDirectory() as tmp:
                dev_dir = Path(tmp)
                rel_dir = dev_dir / "release"
                (dev_dir / "knowledge").mkdir(parents=True)
                (rel_dir / "knowledge").mkdir(parents=True)
                (dev_dir / "knowledge" / "golden_kb.json").write_text('{"version": 1, "entries": []}', encoding="utf-8")
                (rel_dir / "knowledge" / "golden_kb.json").write_text('{"version": 1, "entries": []}', encoding="utf-8")
                knowledge_base.PROJECT_ROOT = rel_dir
                knowledge_base.GOLDEN_KB_PATH = rel_dir / "knowledge" / "golden_kb.json"
                saved = knowledge_base.save_kb_entry(
                    module="mcp",
                    title="双写镜像测试铁律",
                    rule="从 release 运行态写入黄金库时必须同步写回 dev 源码目录",
                    kind="rule",
                    scope="golden",
                )
                self.assertTrue(saved["ok"])
                self.assertTrue(saved["syncedMirror"])
                self.assertEqual(
                    (dev_dir / "knowledge" / "golden_kb.json").read_text(encoding="utf-8"),
                    (rel_dir / "knowledge" / "golden_kb.json").read_text(encoding="utf-8"),
                )
        finally:
            knowledge_base.PROJECT_ROOT = orig_proj
            knowledge_base.GOLDEN_KB_PATH = orig_gold


    def test_verify_fix_annotation_and_issue_spool_roundtrip(self):
        tool = next(t for t in mcp_gateway.MCP_TOOLS if t["name"] == "gis_dev_verify_fix")
        self.assertFalse(tool["annotations"]["readOnlyHint"])
        deliv = next(t for t in mcp_gateway.MCP_TOOLS if t["name"] == "gis_agent_deliver_and_verify")
        self.assertIn("devIssues", deliv["inputSchema"]["properties"])

        orig_root = gw_data_manager.GW_DATA_ROOT
        try:
            with tempfile.TemporaryDirectory() as tmp:
                gw_data_manager.GW_DATA_ROOT = Path(tmp)
                cnt = dev_agent.spool_pending_issues([{
                    "title": "暂存测试问题",
                    "message": "非 dev 模式下不应丢弃问题",
                    "category": "ux",
                    "severity": "low",
                    "source": "auto_gate:unit_spool",
                }])
                self.assertEqual(cnt, 1)
                self.assertEqual(dev_agent.count_pending_issues(), 1)
                dash = dev_agent.get_agent_dashboard_summary(limit=5)
                self.assertIn("evolutionStats", dash)
                self.assertEqual(dash["evolutionStats"]["pendingSpooledIssues"], 1)
        finally:
            gw_data_manager.GW_DATA_ROOT = orig_root


    def test_phase7_friction_filter_test_recs_and_lkg_rotation(self):
        import mcp_optimizer

        # 1. Test recommendation mapping
        recs = dev_agent.recommend_tests_for_files([
            "server/mcp_optimizer.py",
            "web/gw-ai-console.js",
            "server/micro_models.py",
        ])
        self.assertIn("python -m unittest tests/test_dev_agent.py -v", recs)
        self.assertIn("python -m unittest tests/test_micro_models.py -v", recs)
        self.assertIn("node --check web/gw-ai-console.js", recs)

        # 2. Friction filter skips blocked_policy and respects 12000ms for heavy tools
        orig_root = gw_data_manager.GW_DATA_ROOT
        orig_accel = mcp_optimizer.accel_store_dir
        try:
            with tempfile.TemporaryDirectory() as tmp:
                gw_data_manager.GW_DATA_ROOT = Path(tmp)
                accel_tmp = Path(tmp) / "mcp_accel"
                accel_tmp.mkdir(parents=True, exist_ok=True)
                mcp_optimizer.accel_store_dir = lambda: accel_tmp
                mcp_optimizer.record_telemetry(
                    "gis_session_control", 20, False,
                    error_hint="禁止 AI 修改执行节奏", approval_status="blocked_policy",
                )
                mcp_optimizer.record_telemetry(
                    "gis_agent_deliver_and_verify", 4800, True,
                )
                mcp_optimizer.record_telemetry(
                    "gis_dialog_action", 120, False,
                    selector="#missing-btn", error_hint="未找到目标控件",
                )
                summary = mcp_optimizer.get_optimizer_summary()
                fr = summary.get("recentFriction") or []
                self.assertEqual(len(fr), 1)
                self.assertEqual(fr[0]["tool"], "gis_dialog_action")

                # 3. LKG backup rotation (max_keep=2)
                d_root = Path(tmp) / "dev"
                r_root = Path(tmp) / "rel"
                (r_root / "server").mkdir(parents=True)
                (r_root / "server" / "dev_agent.py").write_text("# v1\n", encoding="utf-8")
                dev_agent.create_lkg_snapshot("s1", dev_root=d_root, release_root=r_root, max_keep=2)
                dev_agent.create_lkg_snapshot("s2", dev_root=d_root, release_root=r_root, max_keep=2)
                r3 = dev_agent.create_lkg_snapshot("s3", dev_root=d_root, release_root=r_root, max_keep=2)
                self.assertEqual(r3["prunedOldSnapshots"], 1)
                snaps = [p for p in (d_root / ".gw-mcp-backups").iterdir() if p.is_dir()]
                self.assertEqual(len(snaps), 2)
        finally:
            gw_data_manager.GW_DATA_ROOT = orig_root
            mcp_optimizer.accel_store_dir = orig_accel


    def test_phase8_persistent_dpapi_dev_mode_survives_restart_until_lock(self):
        import dev_mode_auth

        orig_persist = dev_mode_auth.PERSIST_DEV_FILE
        orig_resume = dev_mode_auth.RESUME_TOKEN_FILE
        orig_sessions = dict(dev_mode_auth._DEV_SESSIONS)
        try:
            with tempfile.TemporaryDirectory() as tmp:
                dev_mode_auth.PERSIST_DEV_FILE = Path(tmp) / ".dev_mode_persist.dpapi"
                dev_mode_auth.RESUME_TOKEN_FILE = Path(tmp) / ".dev_resume.dpapi"
                dev_mode_auth._DEV_SESSIONS.clear()

                # Simulate unlock writing persistent DPAPI state with old GIS_SESSION cookie
                dev_mode_auth._save_persist_dev_state("old_gis_session_cookie_111", "admin")
                self.assertTrue(dev_mode_auth.PERSIST_DEV_FILE.exists())

                # Simulate process restart (in-memory sessions wiped + brand-new GIS_SESSION cookie!)
                dev_mode_auth.clear_all_sessions()
                self.assertTrue(dev_mode_auth.any_dev_mode_active())
                st = dev_mode_auth.get_status("brand_new_gis_session_cookie_999")
                self.assertEqual(st["mode"], "dev")
                self.assertTrue(st["unlocked"])

                # Explicit lock clears all sessions + persistent file so next restart stays in user mode
                st_locked = dev_mode_auth.lock("brand_new_gis_session_cookie_999")
                self.assertEqual(st_locked["mode"], "user")
                self.assertFalse(dev_mode_auth.PERSIST_DEV_FILE.exists())
                dev_mode_auth.clear_all_sessions()
                self.assertFalse(dev_mode_auth.any_dev_mode_active())
        finally:
            dev_mode_auth.PERSIST_DEV_FILE = orig_persist
            dev_mode_auth.RESUME_TOKEN_FILE = orig_resume
            dev_mode_auth._DEV_SESSIONS.clear()
            dev_mode_auth._DEV_SESSIONS.update(orig_sessions)



    def test_phase8_1_frontend_runtime_auto_filing_and_auto_closing(self):
        import dev_agent
        import dev_mode_auth
        import mcp_gateway

        orig_active = dev_mode_auth.any_dev_mode_active
        orig_report = mcp_gateway.report_dev_issue
        orig_close = mcp_gateway.auto_close_dev_issues_by_source
        orig_syntax = dev_agent._check_syntax_gates
        orig_diff = dev_agent.detect_release_diff
        orig_scan = dev_agent.scan_recent_logs
        filed = []
        closed = []
        try:
            dev_mode_auth.any_dev_mode_active = lambda: True
            mcp_gateway.report_dev_issue = lambda it: (filed.append(it) or {"ok": True})
            mcp_gateway.auto_close_dev_issues_by_source = lambda src, note="": (closed.append(src) or 1)
            dev_agent._check_syntax_gates = lambda *a, **kw: {"ok": True, "checkedPy": 1, "checkedJs": 1, "errors": []}
            dev_agent.detect_release_diff = lambda *a, **kw: {"inSync": True, "changedFiles": [], "backendFiles": [], "frontendFiles": [], "otherFiles": []}
            dev_agent.scan_recent_logs = lambda *a, **kw: {"errorCount": 0, "heartbeatStalls": 0, "topIssues": []}

            # Case 1: runtimeErrorCount > 0 -> auto-file auto_gate:frontend_runtime
            dev_agent.deliver_and_verify(
                mode="check_only",
                run_contract_gate=False,
                run_ui_audit=True,
                
                dispatch_frontend_fn=lambda cmd, payload: {
                    "ok": True,
                    "scannedContainers": 5,
                    "runtimeErrorCount": 2,
                    "recentRuntimeErrors": [{"kind": "api_5xx", "message": "500 /api/test"}],
                    "findings": [],
                },
            )
            self.assertTrue(any(it.get("source") == "auto_gate:frontend_runtime" for it in filed))

            # Case 2: runtimeErrorCount == 0 -> auto-close auto_gate:frontend_runtime
            dev_agent.deliver_and_verify(
                mode="check_only",
                run_contract_gate=False,
                run_ui_audit=True,
                
                dispatch_frontend_fn=lambda cmd, payload: {
                    "ok": True,
                    "scannedContainers": 5,
                    "runtimeErrorCount": 0,
                    "recentRuntimeErrors": [],
                    "findings": [],
                },
            )
            self.assertIn("auto_gate:frontend_runtime", closed)
        finally:
            dev_mode_auth.any_dev_mode_active = orig_active
            mcp_gateway.report_dev_issue = orig_report
            mcp_gateway.auto_close_dev_issues_by_source = orig_close
            dev_agent._check_syntax_gates = orig_syntax
            dev_agent.detect_release_diff = orig_diff
            dev_agent.scan_recent_logs = orig_scan

    def test_phase9_realtime_anomaly_escalation_and_action_required(self):
        import dev_mode_auth
        import mcp_gateway

        orig_active = dev_mode_auth.any_dev_mode_active
        orig_report = mcp_gateway.report_dev_issue
        orig_dispatch = mcp_gateway._dispatch_to_frontend
        filed = []
        mcp_gateway._REALTIME_FLAW_HISTORY.clear()
        try:
            dev_mode_auth.any_dev_mode_active = lambda: True

            def _fake_report(it):
                filed.append(it)
                return {"id": f"iss_test_{len(filed)}", "title": it.get("title"), "status": "approved_fix"}

            mcp_gateway.report_dev_issue = _fake_report

            # 1. gis_canvas_action with runtimeErrors -> realtimeDiagnostic + immediate auto-file + actionRequired
            mcp_gateway._dispatch_to_frontend = lambda cmd, payload: {
                "ok": True,
                "action": "wheel",
                "target": "layout",
                "runtimeErrors": [{"kind": "api_4xx", "message": "400 /api/gis-v2/tiles/t1/9/1/1.pbf", "count": 5}],
                "runtimeErrorCount": 5,
            }
            out1 = mcp_gateway._execute_tool("gis_canvas_action", {"action": "wheel", "target": "layout"})
            self.assertIn("realtimeDiagnostic", out1)
            self.assertIn("realtimeAutoFiled", out1)
            self.assertIn("actionRequired", out1)
            self.assertEqual(out1["actionRequired"]["priority"], "high")
            self.assertTrue(any(f.get("source") == "mcp.realtime_sentinel" for f in filed))

            # 2. Repeated gis_canvas_action flaw (>=2) -> mcp.friction_escalation
            mcp_gateway._dispatch_to_frontend = lambda cmd, payload: {
                "ok": False,
                "error": "制图布局画布不支持 inspect_render",
                "diagnostic": {"reason": "unsupported_layout_canvas_action"},
            }
            out2a = mcp_gateway._execute_tool("gis_canvas_action", {"action": "inspect_render", "target": "layout"})
            self.assertIn("realtimeDiagnostic", out2a)
            self.assertNotIn("realtimeAutoFiled", out2a)
            out2b = mcp_gateway._execute_tool("gis_canvas_action", {"action": "inspect_render", "target": "layout"})
            self.assertIn("realtimeAutoFiled", out2b)
            self.assertIn("actionRequired", out2b)
            self.assertTrue(any(f.get("source") == "mcp.friction_escalation" for f in filed))

            # 3. Synthetic smoke selector -> never auto-files
            filed_before = len(filed)
            mcp_gateway._dispatch_to_frontend = lambda cmd, payload: {
                "ok": False,
                "error": "未找到目标控件: #gw-nonexistent-smoke-btn",
            }
            mcp_gateway._execute_tool("gis_dialog_action", {"action": "click", "selector": "#gw-nonexistent-smoke-btn"})
            mcp_gateway._execute_tool("gis_dialog_action", {"action": "click", "selector": "#gw-nonexistent-smoke-btn"})
            self.assertEqual(len(filed), filed_before)

            # 4. Clean call -> no actionRequired
            mcp_gateway._dispatch_to_frontend = lambda cmd, payload: {"ok": True, "action": "get_viewport", "target": "map"}
            out4 = mcp_gateway._execute_tool("gis_canvas_action", {"action": "get_viewport", "target": "map"})
            self.assertNotIn("actionRequired", out4)
        finally:
            dev_mode_auth.any_dev_mode_active = orig_active
            mcp_gateway.report_dev_issue = orig_report
            mcp_gateway._dispatch_to_frontend = orig_dispatch
            mcp_gateway._REALTIME_FLAW_HISTORY.clear()


if __name__ == "__main__":
    unittest.main()
