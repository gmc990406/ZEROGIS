---
id: gw-mcp-protocol
name: GeoWorkspaceStudio MCP 极速与优化交互协议
category: MCP协议
version: 1.3.0
description: 指导 AI 按双模式分流、三挡执行节奏（极速/演示/优化）、三级自修策略与避坑知识库（gis_kb_query/gis_kb_save）高效稳定协作。
triggers: [mcp, 加速, 极速, 优化, 慢, 卡顿, batch, wait_for, recipe, 配方, 知识库, 重连, 隧道]
---

# GeoWorkspaceStudio MCP 极速与优化交互协议

0. **通用接入防盲写铁律（软件 MCP 先行，任何外部改码/操作在后，拒绝盲写软件）**：
   - **通用接入 · 软件专属定位**：`GeoWorkspaceStudio MCP` 面向**所有标准 MCP 接入方**（ChatGPT、Gemini、Claude、Codex、Grok CLI、Harness、IDE Agent、自研 Agent 及各类外部本机操作 MCP 如 ZEROScale 等）。它是本软件的**运行态大脑与规范权威**，独有实时工作区状态、黄金避坑知识库、架构/UI Skill 中心、真机 UI/画布操控、插件创造沙箱与 4D 自检能力。
   - **Step 0（动代码前必先问软件 MCP）**：无论接入方是通过自带本地文件/终端能力，还是配合其他外部 MCP 改写源码，动手前都必须先调用 `gis_session_control(status)` → `gis_kb_query(module="ai_thinking_discipline")` + 目标模块 → `gis_get_state()` + `gis_skill_list(intent=...)`（开发模式同步查 `gis_dev_list_issues`）。**严禁盲写完再让软件 MCP 事后补救！**
   - **Step 1（按边界精准动工）**：拿齐运行态、历史避坑与架构规范后，再由接入方本地工具或外部操作 MCP 精准改内核源码（开发外置插件优先直接用软件 MCP 的 `gis_plugin_*` 沙箱）。
   - **Step 2（真机闭环核验）**：改完后回交软件 MCP 执行 `reload_ui`（或重启同步 `release\`），逐按钮 `gis_dialog_action` + `gis_canvas_action`（局部放大至 Zoom 15–17 核验细节）+ `gis_dev_ui_audit` + `gis_dev_verify_fix`。
0.5. **双模式硬性分流**：
   - **用户模式（`workstationMode !== "dev"`）**：**怎么能最快达成目的怎么来**。仅开放 `fast` / `demo` 两挡，优先 `gis_recipe_run` / `gis_add_local_data` / `gis_run_command` / `batch`，零多余自检。
   - **开发模式（`workstationMode === "dev"`）**：开放三挡节奏（`fast` / `demo` / `optimize`）与三级自修策略（`approved_only` / `ai_verified` / `full_auto`），所有发现的问题 100% 经 `gis_dev_report_issue` 登记进「开发自检」。
1. **三挡执行节奏**：
   - `fast`（0ms）：最短路径直达结果。
   - `demo`（400ms）：保留视觉高亮，适合人眼演示。
   - `optimize`（仅开发模式）：动作保持 0ms，重点投入事前多轮自我追问（2–4 轮收敛）、事中视觉截屏 + 4D DOM 巡检、发现问题即时入库并按 `autoFixPolicy` 联动修复。
2. **先查知识库、再动手、完事反哺库**：
   - 改动任意模块或进入 `optimize` 前，先调 `gis_kb_query(module=...)` 读取避坑铁律与交互热路径。
   - 解决代表性缺陷或摸索出更短路径后，调 `gis_kb_save` 沉淀 1 条精炼规则反哺知识库。
3. **优先结构化直达与 `batch` + `wait_for`**：
   - 先查 `gis_recipe_list`，命中直接 `gis_recipe_run`。
   - 连续点击/填表合并为单次 `gis_dialog_action(action="batch")`，用 `wait_for` 替代固定等待。
4. **开发模式常驻隧道与无缝热重启**：
   - 开发模式下关闭/重启工作站时，MCP 守护进程（`127.0.0.1:54900`）保持隧道在线，且后端自动签发 60s 一次性 DPAPI 续期令牌，重启后自动续接开发模式会话；登录过期时用 `relogin_remembered` 安全重登。


## v2.5.0 代言人自检与受控自升级规范（Stage 0 + Stage 1）

1. **自知之明与防自毁（Stage 0）**：
   - 调用 `gis_session_control(action="status")` 或 `action="self_check"` 自动检查 `codeDrift`（源码 vs 进程哈希漂移）、子系统健康度（Skill 中心、知识库、加速引擎、LKG 备份）。
   - 任何 MCP 自升级必须先留存 `Last-Known-Good` 快照，再通过 `python server/mcp_optimizer.py --self-upgrade verify` 与 `drill-rollback` 契约门禁后，才允许执行 `sync-release` 与重启生效；严禁削弱 `HUMAN_ONLY_CONTROL` / L2/L3 审批 / 3 级信任圈安全红线。
2. **全感官视觉与渲染核验（Stage 1）**：
   - 涉及地图渲染、符号、注记、制图与 UI 视觉改动时，必须调用 `gis_canvas_action(action="wait_idle")` → `gis_canvas_action(action="inspect_render")`（核查真实 MapLibre 样式层、已注册纹理与控制台/WebGL 静默错误）→ `gis_canvas_action(action="capture_visual")`（获取像素健康指标 + MCP `ImageContent` 视觉直传与落盘留档），严禁仅凭 toast 盲判通过。
