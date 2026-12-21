---
id: gw-ui-craft
name: 桌面 GIS 高质感 UI 与布局规范
category: UI设计
version: 1.0.0
description: 确保所有弹窗、侧边栏、工具窗和插件界面美观克制、无冗长滚动条、完整适配日/夜间模式。
triggers: [ui, 界面, 布局, 配色, 滚动条, 美观, 夜间模式, 样式, 弹窗, 面板]
---

# 桌面 GIS 高质感 UI 与布局规范

1. **禁止原生浏览器弹窗**：严禁使用 `alert()`、`confirm()`、`prompt()`，统一使用 `GWSlots.openDialog` 或工作站 Toast。
2. **控制滚动条与信息密度**：
   - 表单与配置弹窗优先采用双列网格（`grid-template-columns: repeat(2, minmax(0, 1fr))`）或分步 Tab，避免单列拉出超长滚动条（目标 `scrollHeight / clientHeight <= 2.2`）。
   - 严禁出现意外的水平滚动条（`scrollWidth <= clientWidth + 4`）。
3. **日/夜间模式令牌强制复用**：
   - 背景、边框、文字、强调色必须引用 `var(--gw-panel)`、`var(--gw-panel-hi)`、`var(--gw-input)`、`var(--gw-line)`、`var(--gw-text)`、`var(--gw-subtext)`、`var(--gw-brand)`、`var(--gw-accent)`，禁止写死纯白或纯黑背景导致夜间模式发白刺眼。
4. **视觉层次**：主操作按钮全窗唯一（`primary`），次操作用描边/幽灵态，间距采用 4/8/12/16px 节奏。
