---
name: zerogis-gep-plugin
description: Implement and validate trusted bundled GEP UI commands and Ribbon contributions in ZEROGIS. Use for new plugin commands, placeholders becoming real operations, dropdown menus, and plugin lifecycle tests.
---
# GEP v1 插件工作方法
真实实现：`web/gw-extensions.js`、`web/extensions-loader.js`、`web/extensions/registry.json`、`web/extensions/gis.layer-overview`。先读 `docs/GEP_插件化架构与开发指南.md`。

## 当前协议
`apiVersion:1`；manifest id 是命名空间（例如`gis.spatial-tools`），version为语义版本；capabilities仅有 `ui.commands`、`ui.ribbon`、`gis.readonly`；requires是已安装且启用的本地可信插件。命令ID必须以 `<plugin-id>.` 开头，不能覆盖核心命令。manifest每个命令要有handler，Ribbon里的command必须为同插件已声明命令；registry仅注册可信本地脚本路径。

## 移植步骤
1. 优先在已有 `gis.ref-*` 插件的稳定命令ID下挂业务逻辑；不为了一个按钮重复造另一个入口或重建Ribbon。
2. 若确需新插件：`web/extensions/<id>/manifest.json` + `plugin.js`；manifest写明命令/图标/页签/组/requires/capabilities；plugin.js仅调用 `GWExtensions.install(manifest, handlers)`，不要自己拼UI按钮。
3. UI内部使用 GWUI/GWInteraction 的单例状态；独立语义图标和Scheme B布局不变；异步命令要正确处理失败、取消和busy，禁用时不留下地图overlay/订阅。
4. 数据读取通过受保护网关，不在 plugin.js 中动态下载或执行本地DLL/Python/远程脚本。能力声明不是安全沙箱。**GEP当前不支持后端或C++插件动态加载**；必要时单独设计受控API。
5. placeholder/limited/menu/ready 状态要与实际完成程度一致；下拉父命令不是算法成功；保持禁用/启用、依赖、注册失败原子性。
6. `node tests/test_extensions.js`（含原生阻塞静态门禁） → `python -B -m unittest discover -s tests -p test_*.py` → 两主题Ribbon & WPF点击 → 插件禁用重启/重复注册回归。
7. 严禁在插件或前端面板中使用 `window.alert/confirm/prompt`、`<input type="file">`、`showOpenFilePicker`、`window.open`、`window.print`；统一走 `GWUI.promptText` / `GWUI.pickLocalFile` / `GWPathPicker`，且命令 handler 须支持直接传参执行（供 AI/MCP 内部可视化驱动）。

## 禁止
把安装成功、按钮出现当作GIS算法完成；另造GWInteraction注册表；改动其他插件的ID/清单；新增不受控API、任意脚本加载或任何浏览器/系统原生阻塞弹窗。