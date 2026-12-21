---
id: gw-mcp-protocol
name: GeoWorkspaceStudio MCP 极速与优化交互协议
category: MCP协议
version: 1.2.0
description: 指导 AI 按双模式分流、三挡执行节奏（极速/演示/优化）、三级自修策略与避坑知识库（gis_kb_query/gis_kb_save）高效稳定协作。
triggers: [mcp, 加速, 极速, 优化, 慢, 卡顿, batch, wait_for, recipe, 配方, 知识库, 重连, 隧道]
---

# GeoWorkspaceStudio MCP 极速与优化交互协议

0. **双模式硬性分流**：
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
