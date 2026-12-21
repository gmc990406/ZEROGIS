---
id: gw-plugin-sdk
name: Drop-In 插件开发 SDK 参考
category: 插件创造
version: 1.0.0
description: GeoWorkspaceStudio 插件目录结构、manifest.json 契约、GWExtensions/GWSlots/GWPlugins API 与 backend.py 规范。
triggers: [sdk, manifest, plugin.js, backend.py, GWExtensions, GWSlots, GWPlugins]
---

# Drop-In 插件开发 SDK 参考

## 目录结构
- `manifest.json`：`apiVersion: 1`，必填 `id`、`name`、`version`、`entry`、`styles`、`uiSlot`。
- `plugin.js`：通过 `window.GWExtensions.install({ id, name, ribbonTab: "extensions", ribbonGroup, commands })` 注册入口。
- `plugin.css`：全部选择器加插件作用域前缀，复用 `--gw-*` 日/夜配色变量。
- `backend.py`（可选）：暴露 `handle(method, subpath, query, body, ctx) -> tuple[int, dict]`，通过 `window.GWPlugins.api(pluginId, subpath, opts)` 调用。
- `recipes.json`（可选）：随插件打包的 MCP 加速配方，加载插件时自动注册到 `mcp_optimizer`。

## 核心宿主 API
- `window.GWSlots.openDialog({ id, title, width, html })`：标准主题弹窗。
- `window.GWSlots.openWindow({ id, title, width, height, html })`：可拖拽悬浮独立窗口。
- `window.GWSlots.openRightPanel({ id, title, html })`：右侧联动面板。
- `window.GWSystem.loadFile(path, layer)` / `window.GWSystem.layers`：复用内核图层加载与图层列表。
- `ctx.gdal_env()` / `ctx.oracle_client_dir` / `ctx.gw_data_dir`：复用内核 GDAL、Oracle 客户端与 GW-Data 路径。
