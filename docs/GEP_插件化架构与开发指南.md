# GeoWorkspace Extension Platform（GEP）v1

## 目的与当前完成范围

GeoWorkspace 的主桌面框架仍为 WPF + WebView2，地图使用 MapLibre GL JS / C++ GIS Core / 独立 Python API 网关。插件平台只统一**命令定义、动态 Ribbon 贡献、可信预装模块的加载与启停**，不取代 GIS 渲染引擎或现有数据读写约束。

**本次已实现**
- `web/gw-extensions.js`：唯一的应用命令注册表，负责核心命令、扩展命令、同名冲突、依赖、能力声明、事务式预检、执行与当前会话卸载。
- `web/extensions-loader.js`：只允许 `web/extensions/registry.json` 明确列出的**本机可信预装**插件路径；按顺序读取插件元数据、加载脚本并等待实际注册成功。
- `web/app.js`：原有 Ribbon/搜索命令迁至注册入口；菜单由注册表合成，安装/启停事件可动态刷新；旧命令通过 `legacyCommand` 保持兼容，不大规模改写业务。
- `web/extensions/gis.layer-overview/`：第一个真实插件，提供“地图 / 扩展工具 / 当前图层信息”，可读取图层的原始记录计数、空间索引数、选择数及 MVT 状态，保持 GDB 只读。
- “开始 / 设置 / 扩展管理”：使用已有弹窗和设计系统，显示插件及版本，提供启用和停用；用户选择保存到当前 WebView2 profile 的 `gw.extensions.disabled.v1`。
- 所有插件异常继续使用 **GWDiagnostics 的 web.ui 允许名单**，不创建额外诊断中心、日志文件或任务调度器。

**不在 v1 范围**
- 不允许下载第三方 JS 后直接执行；浏览器插件具有网页同源权限，能力声明是协议约束**不是运行安全沙箱**。
- 未接入第三方 Python/DLL/C++ 原生插件，不允许在主服务进程 `import` 任意来源代码。
- 尚无动态后端路由/服务贡献、独立插件进程或安装包签名的生产级实施。
- 尚无自动在线升级和插件市场，不应宣称已有。

## 运行链路

`预装扩展登记 -> 验证清单 -> 插件命令注册表 -> Ribbon 动态合成 -> GWUI 单一控件包装 -> GWInteraction 单一工具状态 -> 命令执行 -> 后端既有服务`

- `GWUI` 仍是 UI 控件唯一 owner，`GWTool` 和 `GWCommand` 均不另造一套。
- `GWInteraction` 仍是唯一绘制、识别、选择的 active tool 状态源。
- `GWSystem`、C++ GIS Core、原来的 Python Task Center 与诊断管理器保持原有接口。
- `registerCore()` 的实现用于兼容当前所有 Ribbon 与命令搜索核心动作，核心动作最终仍由 `legacyCommand` 负责实际业务。
- 插件应仅声明新命令，不能覆盖已有核心命令或其他插件命令。
- 插件出错不会允许部分命令提前注册：先完成校验，再原子发布；停用时收回自己的命令和 Ribbon 挂载。
- 存在活动异步命令、或其他已启用模块依赖时，拒绝停用 / 卸载。

## 新增可信 UI 插件的步骤

1. 在 `web/extensions/<plugin-id>/` 下放入 `manifest.json` 和 `plugin.js`。
2. 清单要求：`apiVersion: 1`、插件 `id`、`version`、`capabilities`、`requires`、`commands`、`ribbon`。
3. 新命令 `id` 必须采用 `<plugin-id>.<命令>` 命名空间，明确声明 `ui.commands`；要提供 Ribbon，则加 `ui.ribbon`。只读 GIS 信息工具可声明 `gis.readonly`。
4. 插件脚本调用 `GWExtensions.install(manifest, handlers)`。新命令通过提供的受控上下文读取活动图层、当前选择和 Toast。不要创建第二个地图状态或第二份持久化日志。
5. 在 `web/extensions/registry.json` 的 `bundled` 中明确追加 `/extensions/<plugin-id>/plugin.js`，顺序遵循 `requires` 依赖（加载器会等待每个插件真正完成注册）。**不需要修改 app.js / Ribbon 主配置**。
6. 运行 `node tests/test_extensions.js` 以及 Python `unittest discover`；再在 WebView2 中做真实按钮点击和卸载/启停测试。

## 安全边界和未来增强

- 此版本信任本地发布目录中的预装 JS。仅检查来源路径、插件编号/版本、声明能力和冲突；**没有数字签名或进程级隔离**。
- 未来需要第三方插件时，应引入签名清单、权限审批、受控 IPC/RPC 与独立进程，并在 Python 网关实现显式的 GIS 服务 allowlist，不可简单允许任意 Python import、DLL LoadLibrary、WebView2 JS 同源注入。
- 后端服务注册与 Ribbon 面板扩展应纳入按插件 owner 记录的撤销机制，启停失败要保持原子性；服务端长期 GIS 任务继续走已有 Task Center。
- 发布前检查对原始 GDB 的只读性，沿用 ZERO-Data 索引缓存；绝不复用或修改 `C:\python_code\ztgeo_desktop` 的代码和依赖。

## 验收清单

- [x] 核心按钮经注册表运行，GWInteraction 单工具状态保留
- [x] 预装插件出现在动态 Ribbon、命令搜索
- [x] 点击真实插件可访问真实 GDB 的 DBZD 原始记录数量 378,339
- [x] 同名与依赖冲突检查，禁用/启用菜单即时变化
- [x] 启停状态跨 WebView2 刷新保留
- [x] 独立 Node 命令/插件生命周期测试通过
- [x] Python 原有 88 项回归测试在插件化修改后通过
- [x] 新增 5 项扩展结构契约检查通过
- [ ] 第三方插件进程沙箱、签名校验与隔离的正式生产验收
- [ ] 全部业务命令从兼容层进一步拆分为独立 Provider 模块（渐进迁移）

## 运行与回退

源码位于 GeoWorkspace 工程；正式版本归档及回滚包存 ZERO-Data/output。请在目录内启动完整 EXE，不要只复制一个 exe 文件。若需回退，应恢复整份旧 release 包（包括 web、server、native 和 runtime）。
