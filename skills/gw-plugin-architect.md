---
id: gw-plugin-architect
name: 插件架构设计与蓝图门禁规范
category: 插件创造
version: 1.0.0
description: 指导 AI 在编写插件前完成形态选型、核心能力复用与二次开发派生（Fork）规划，严守内核零业务边界。
triggers: [插件, 创造模式, 蓝图, 派生, fork, 二次开发, 排版, 弹窗, 面板, 独立窗口]
---

# 插件架构设计与蓝图门禁规范

1. **硬边界（内核零业务）**：
   - 严禁修改 `server/` 与 `web/` 核心文件来适配单一地市或单一业务。
   - 所有定制能力必须独立封装在 `plugins/<plugin_id>/` 中，复制即安装、删除即卸载。
2. **动工前必须先过设计蓝图门禁**：
   - 调用 `gis_plugin_plan` 明确 `pluginId`、`uiSlot`、`coreApis` 与 `thirdPartyDeps`。
3. **5 种标准 UI 形态选型指南**：
   - `ribbon.button`：单一触发动作（如一键导出、快速统计）。
   - `dialog.modal`：参数配置表单、入库向导、数据质检弹窗（推荐宽度 560–760px，严禁出现超长滚动条）。
   - `panel.right`：需要与地图联动查看结果的属性/查询面板。
   - `panel.left`：目录树、成果包结构导航类工具。
   - `window.detached`：需自由拖拽、边看地图边操作的悬浮工具窗。
4. **派生二次开发（Fork）**：
   - 改造已有插件时，调用 `gis_plugin_fork(sourceId, targetId, newName)` 派生新副本，保留源插件 100% 完好并在 `manifest.json` 自动记录 `derivedFrom`。
