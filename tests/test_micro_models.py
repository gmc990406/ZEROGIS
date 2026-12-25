"""Unit tests for GeoWorkspaceStudio Pure-CPU Micro-Model Engine (server/micro_models.py)."""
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
import micro_models


class TestMicroModels(unittest.TestCase):
    def test_sanitize_and_hygiene_conflict_detection(self):
        raw = r"Bearer secret_tok_998877 C:\Users\Alice\test.gdb 172.16.17.101 desktop-abc.tail1234.ts.net:8443"
        san = micro_models.sanitize_log_text(raw)
        self.assertNotIn("secret_tok_998877", san)
        self.assertNotIn("Alice", san)
        self.assertNotIn("172.16.17.101", san)
        self.assertNotIn("tail1234", san)

        with tempfile.TemporaryDirectory() as tmp:
            p1 = Path(tmp) / "a.jsonl"
            p2 = Path(tmp) / "b.jsonl"
            p1.write_text(json.dumps({"text": "MSG:hello", "label": "code_regression"}) + "\n", encoding="utf-8")
            p2.write_text(json.dumps({"text": "MSG:hello", "label": "runtime_warning"}) + "\n", encoding="utf-8")
            hyg = micro_models.check_dataset_hygiene([p1, p2])
            self.assertFalse(hyg["ok"])
            self.assertEqual(hyg["labelConflicts"], 1)
            self.assertEqual(hyg["privacyLeaks"], 0)

    def test_log_triage_train_save_load_overlay(self):
        with tempfile.TemporaryDirectory() as tmp:
            ld = Path(tmp) / "logs"
            md = Path(tmp) / "models"
            dd = Path(tmp) / "datasets"
            ld.mkdir()
            rows = []
            for i in range(6):
                rows.append({"level": "WARNING", "component": "python.api", "code": "HTTP_ERROR", "message": f"数据源未注册或不属于当前会话 #{i}"})
                rows.append({"level": "CRITICAL", "component": "python.api", "code": "REQUEST_HANDLER_CRASH", "message": f"NameError: name 'x{i}' is not defined"})
                rows.append({"level": "ERROR", "component": "web.gis", "code": "HEARTBEAT_STALLED", "message": f"事件循环无响应 5.{i} 秒"})
                rows.append({"level": "ERROR", "component": "python.gdal", "code": "OPEN_FAIL", "message": f"openfilegdb ERROR 1: 损坏槽位 #{i}"})
            (ld / "2026-12-24.jsonl").write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows), encoding="utf-8")

            res = micro_models.train_log_triage_from_logs(ld, md, dataset_dir=dd, min_eval_acc=0.70)
            self.assertTrue(res["ok"], res)
            self.assertTrue((md / "log_triage_base.npz").exists())

            m = micro_models.get_log_triage_model(md)
            self.assertIsNotNone(m)
            t_txt = micro_models.format_log_feature_text("CRITICAL", "python.api", "REQUEST_HANDLER_CRASH", "NameError: name 'foo' is not defined")
            p = m.predict([t_txt])[0]
            self.assertEqual(p["label"], "code_regression")
            self.assertEqual(p["source"], "base_model")

            # Verify Local Overlay personal override takes precedence
            ov = micro_models.add_local_overlay_correction(md, t_txt, "runtime_warning", note="unit_override")
            self.assertTrue(ov["ok"])
            m2 = micro_models.get_log_triage_model(md)
            p2 = m2.predict([t_txt])[0]
            self.assertEqual(p2["label"], "runtime_warning")
            self.assertEqual(p2["source"], "local_overlay")

    def test_mcp_selector_ranker_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            hp = Path(tmp) / "selector_hints.json"
            md = Path(tmp) / "models"
            hp.write_text(json.dumps({
                "gis_dialog_action:添加数据": {"hits": 10},
                "gis_dialog_action:#gw-ai-open-btn": {"hits": 5},
                "gis_dialog_action:保存编辑": {"hits": 3},
            }, ensure_ascii=False), encoding="utf-8")
            res = micro_models.train_mcp_selector_from_hints(hp, md)
            self.assertTrue(res["ok"], res)
            ranker = micro_models.get_mcp_selector_ranker(md)
            self.assertIsNotNone(ranker)
            hits = ranker.rank_known_hints("添加数据", top_k=2)
            self.assertGreaterEqual(len(hits), 1)
            self.assertIn("添加数据", hits[0]["hint"])
            cands = ranker.rank_candidates("保存编辑", [
                {"selector": "#btn-save", "text": "保存编辑"},
                {"selector": "#btn-cancel", "text": "取消关闭"},
            ])
            self.assertEqual(cands[0]["selector"], "#btn-save")

    def test_kb_ranker_and_manifest_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            md = Path(tmp) / "models"
            entries = [
                {"id": "kb_1", "module": "mcp", "title": "重启自动登录", "rule": "修改 server 后重启 exe 必须立刻自动登录，禁止停留在登录页"},
                {"id": "kb_2", "module": "symbol", "title": "CMYK 配色规范", "rule": "宗地图出图符号颜色必须支持 CMYK 映射与线宽缩放"},
                {"id": "kb_3", "module": "layout", "title": "制图布局比例尺", "rule": "制图布局输出 PDF 前需要核对图幅比例尺与指北针位置"},
            ]
            res = micro_models.train_kb_ranker_from_entries(entries, md)
            self.assertTrue(res["ok"], res)
            ranker = micro_models.get_kb_ranker_model(md)
            self.assertIsNotNone(ranker)
            ranked = ranker.rank_ids("重启 exe 自动登录", module="mcp", top_k=2)
            self.assertGreaterEqual(len(ranked), 1)
            self.assertEqual(ranked[0], "kb_1")

            mf = micro_models.write_models_manifest(md, {
                "kb_ranker": {"file": "kb_ranker_base.npz", "samples": 3},
            })
            self.assertTrue(mf["ok"])
            self.assertTrue((md / "manifest.json").exists())

    def test_hardware_probe_and_dev_agent_slot_detection(self):
        hw = micro_models.probe_hardware()
        self.assertGreaterEqual(hw["cpuCores"], 1)
        self.assertIn("canTrainCpuLight", hw)
        slots = dev_agent._detect_model_slots()
        self.assertIn("logTriage", slots)
        self.assertIn("kbRanker", slots)
        self.assertIn("mcpSelector", slots)
        self.assertIn("hardware", slots)

    def test_auto_train_toggle_and_external_model_import_roundtrip(self):
        st = dev_agent.get_models_console_status()
        self.assertTrue(st["ok"])
        self.assertIn("autoTrain", st)
        self.assertIn("externalModels", st)

        # Toggle auto-train off and back on
        t_off = dev_agent.set_auto_retrain_enabled(False)
        self.assertTrue(t_off["ok"])
        self.assertFalse(t_off["enabled"])
        t_on = dev_agent.set_auto_retrain_enabled(True)
        self.assertTrue(t_on["ok"])
        self.assertTrue(t_on["enabled"])

        # Import and remove a dummy external ONNX weight with VRAM check
        with tempfile.TemporaryDirectory() as tmp:
            dummy = Path(tmp) / "uav_demo.onnx"
            dummy.write_bytes(b"ONNX_DUMMY_WEIGHTS_12345")
            imp = dev_agent.import_external_model(str(dummy), name="无人机分割演示", task_type="vision_seg", min_vram_gb=8.0)
            self.assertTrue(imp["ok"], imp)
            mid = imp["model"]["id"]
            self.assertEqual(imp["hardwareFit"], "inference_only_or_migrate")
            rem = dev_agent.remove_external_model(mid)
            self.assertTrue(rem["ok"], rem)

    def test_inference_stats_export_and_community_merge(self):
        with tempfile.TemporaryDirectory() as tmp:
            md = Path(tmp) / "models"
            micro_models.record_inference_stat(md, "log_triage", calls=1, noiseFiltered=12, realIssues=2)
            micro_models.record_inference_stat(md, "mcp_selector", calls=1, recovered=1)
            micro_models.record_inference_stat(md, "kb_ranker", calls=1, supplemented=3)
            st = micro_models.get_inference_stats(md)
            self.assertEqual(st["log_triage"]["noiseFiltered"], 12)
            self.assertEqual(st["mcp_selector"]["recovered"], 1)
            self.assertEqual(st["kb_ranker"]["supplemented"], 3)

            # Test community merge script with conflict detection & majority voting
            scripts_dir = ROOT / "scripts"
            if str(scripts_dir) not in sys.path:
                sys.path.insert(0, str(scripts_dir))
            import merge_community_datasets as mcd

            f1 = Path(tmp) / "dev_a.jsonl"
            f2 = Path(tmp) / "dev_b.jsonl"
            f3 = Path(tmp) / "dev_c.jsonl"
            f1.write_text(
                json.dumps({"text": "MSG:common_err", "label": "code_regression"}) + "\n"
                + json.dumps({"text": "MSG:disputed_line", "label": "code_regression"}) + "\n",
                encoding="utf-8",
            )
            f2.write_text(
                json.dumps({"text": "MSG:disputed_line", "label": "runtime_warning"}) + "\n",
                encoding="utf-8",
            )
            f3.write_text(
                json.dumps({"text": "MSG:disputed_line", "label": "code_regression"}) + "\n",
                encoding="utf-8",
            )
            out_strict = Path(tmp) / "merged_strict.jsonl"
            conf_fp = Path(tmp) / "conflicts.json"
            r_strict = mcd.merge_datasets([f1, f2], out_strict, conflicts_path=conf_fp, strategy="strict")
            self.assertTrue(r_strict["ok"])
            self.assertEqual(r_strict["mergedRows"], 1)
            self.assertEqual(r_strict["conflictCount"], 1)

            out_maj = Path(tmp) / "merged_maj.jsonl"
            r_maj = mcd.merge_datasets([f1, f2, f3], out_maj, strategy="majority")
            self.assertTrue(r_maj["ok"])
            self.assertEqual(r_maj["mergedRows"], 2)
            self.assertEqual(r_maj["conflictCount"], 0)

        exp = dev_agent.export_contribution_bundle()
        self.assertTrue(exp["ok"], exp)
        self.assertEqual(exp["hygiene"]["privacyLeaks"], 0)
        Path(exp["path"]).unlink(missing_ok=True)

    def test_unified_protocol_and_three_new_models(self):
        with tempfile.TemporaryDirectory() as tmp:
            md = Path(tmp) / "models"
            kb_entries = [
                {
                    "id": "kb_test_1",
                    "module": "mcp_gateway",
                    "title": "gis_dialog_action 点击无响应排查",
                    "symptom": "wait_for timeout selector not visible",
                    "rootCause": "WebView2 缓存旧版 JS 导致事件未绑定",
                    "rule": "递增 web/index.html 版本号并调用 reload_ui 刷新前端",
                    "scope": "golden",
                },
                {
                    "id": "kb_test_2",
                    "module": "auth",
                    "title": "重启后自动登录失效",
                    "symptom": "login screen stuck after restart",
                    "rootCause": "未签发 DPAPI 90 秒续期令牌",
                    "rule": "重启前通过 deliver_and_verify 签发续期令牌",
                    "scope": "golden",
                },
            ]
            dev_issues = [
                {
                    "id": "iss_ui_1",
                    "category": "ui",
                    "severity": "high",
                    "title": "夜间模式弹窗按钮对比度不足",
                    "message": "dark theme contrast ratio too low on modal button",
                    "rootCause": "硬编码浅色背景未走 --gw-* 主题变量",
                    "proposal": "改用 --gw-surface-2 与 --gw-text-primary 变量",
                },
            ]
            episodes = [
                {
                    "id": "ep_1",
                    "ok": False,
                    "changedFiles": ["server/mcp_gateway.py", "server/dev_agent.py"],
                    "uiAuditFindings": 1,
                    "uiFindingsSample": ["high horizontal overflow on drawer"],
                    "logErrorCount": 1,
                    "logTopIssues": ["[ERROR] mcp_gateway: AttributeError NoneType"],
                    "notes": "修复 NoneType 判空并补单元测试",
                },
            ]

            # 1. ErrorRecipeMatcher
            r_rec = micro_models.train_error_recipe_matcher(kb_entries, dev_issues, episodes, md)
            self.assertTrue(r_rec["ok"], r_rec)
            m_rec = micro_models.get_error_recipe_matcher(md)
            self.assertIsNotNone(m_rec)
            hits = m_rec.match("wait_for timeout selector not visible", module="mcp_gateway", top_k=2)
            self.assertGreaterEqual(len(hits), 1)
            self.assertEqual(hits[0]["id"], "kb_test_1")

            # 2. ChangeImpactRanker
            r_imp = micro_models.train_change_impact_ranker(episodes, kb_entries, md)
            self.assertTrue(r_imp["ok"], r_imp)
            m_imp = micro_models.get_change_impact_ranker(md)
            self.assertIsNotNone(m_imp)
            pred = m_imp.predict_impact(["server/mcp_gateway.py"])
            self.assertEqual(pred["riskLevel"], "high")
            self.assertIn("server/dev_agent.py", pred["coupledFiles"])
            self.assertIn("contract_gate", pred["recommendedTests"])

            # 3. UiFlowAnomalyScorer
            r_ui = micro_models.train_ui_flow_anomaly_scorer(episodes, dev_issues, md)
            self.assertTrue(r_ui["ok"], r_ui)
            m_ui = micro_models.get_ui_flow_anomaly_scorer(md)
            self.assertIsNotNone(m_ui)
            sc_flaw = m_ui.score_event("wait_for timeout control not found", action="click", ok=False)
            self.assertEqual(sc_flaw["severity"], "flaw")
            sc_ok = m_ui.score_event("click ok openDialogCount changed toast shown normal", action="click", ok=True, delta_empty=False)
            self.assertEqual(sc_ok["severity"], "benign")

            # 4. Unified Self-Check + LKG Self-Heal on corrupt .npz
            self.assertTrue(micro_models.snapshot_slot_lkg(md, "error_recipe_matcher"))
            (md / "error_recipe_matcher_base.npz").write_bytes(b"CORRUPT_BYTES")
            chk = micro_models.validate_model_slot(md, "error_recipe_matcher", auto_heal=True)
            self.assertTrue(chk["ok"], chk)
            self.assertTrue(chk["healed"], chk)
            events = micro_models.get_self_heal_events(md)
            self.assertGreaterEqual(len(events), 1)
            self.assertEqual(events[0]["slotId"], "error_recipe_matcher")

            # 5. Custom slot registration
            reg = micro_models.register_model_slot({"id": "custom_test_slot", "name": "测试自定义槽"})
            self.assertTrue(reg["ok"])
            spec_ids = {s["id"] for s in micro_models.list_registered_model_specs()}
            self.assertIn("custom_test_slot", spec_ids)
            micro_models._CUSTOM_MODEL_SPECS.pop("custom_test_slot", None)


if __name__ == "__main__":
    unittest.main()
