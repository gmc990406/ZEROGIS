---
name: zerogis-wpf-ui
description: Preserve ZEROGIS Windows WPF/WebView2 UI contract when porting dialogs, tools, ribbon, themes or login-related GIS workflows. Use for UI integration and real desktop visual acceptance.
---
# Windows WPF / Web GIS UI迁移
**首要用户决策（2026-11-06）**：ZEROGIS 当前UI已经认可，移植 `python_code` 的**所有功能但不移植其任何 Qt/Qtitan UI 风格**；默认保持整个现有布局/组件类型/视觉不变。新增Form、面板、Ribbon、工具栏优先复用本软件既有组件和现行规则。未经用户明确单独批准禁止整体改版、替换色板/字体/导航结构或学习 python_code 的视觉设计。
阅读 `docs/统一UI设计规范.md`（以最新v1.8「迁移期 UI 风格冻结」优先）、`web/design-system.css`、`web/ui-governance-v13.js`、`web/ribbon-reference.css`、根 `AGENTS.md` 的最新约束。

## 硬性规则
- WPF仅管理窗口及进程/权限，本地WebView2的HTML/CSS/JS承载所有GIS UI，不引入 Qt Dialog、WinForms、Mac交通灯或无授权新原生窗口。
- 所有按钮依 GWUI 包装，GWTool/GWCommand 受 GWInteraction 活动工具生命周期管控；需使用已有 GWSystem file chooser/阻塞等待/Task Center；勿自己写第二套。
- Ribbon维持 Scheme B 单行组布局、语义图标、真实命令ID/事件，不能因长标签自动变两排或隐藏按钮。主工作站保持方角，其他Form四角圆角。
- 日夜仅改变颜色令牌，不改变font、行高、边距、尺寸或排版；MapLibre地图背景保持白色。主题同步登录与主页；不要破坏Canvas2D百叶窗。
- Native工作站最大化必须以MONITORINFO.rcWork为边界，遵循WM_GETMINMAXINFO；不覆盖Windows任务栏。不能给html添加虚假40px底边距。
- GIS操作：选择/平移/测量/编辑一个活动模式；右键菜单与拖拽/多选一致；用户取消时清理光标、预览、订阅和任务epoch。

## 验收
按钮可点击且真的有业务回执，WPF真机窗口在1920/1366及125%/150%DPI时布局不跳动；日夜两次切换控件矩形/字号不变；最大化/还原/多显示器状态栏可见；对话框打开关闭后焦点/内存/键盘正常；严禁将浏览器截图冒称WPF实机通过。

变更级别：U0纯功能不动UI优先；U1用现有页面与组件最小扩展；U2确需全新复杂Form，先以当前风格提供日夜两版HTML与交互原型供用户确认；U3全局视觉/布局/字体/Ribbon结构改版必须另行授权。每批移植记录源功能入口→ZEROGIS现有入口→复用组件→两主题实机验收结果。**不要为已经批准的现有同类控件反复做新的视觉方案，也不要将源Qt原型翻画成新UI。**