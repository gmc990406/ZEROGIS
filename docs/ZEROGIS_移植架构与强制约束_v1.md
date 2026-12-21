# ZEROGIS 正式功能移植：架构与强制约束 v1.0
日期：2026-11-06。执行优先级：用户本次明确要求 > AGENTS.md 最新专题约束 > 本文。本文是正式开发约束，不代表任何原占位命令已通过业务验收。

## A. 固定环境与核心边界
| 层 | 当前唯一归属 | 必须遵守 |
|---|---|---|
| Windows宿主 | desktop/MainWindow.xaml.cs，WPF+WebView2 | 进程生命周期、最大化工作区、原生窗口；不能另造业务UI |
| UI与工具 | web/，GWUI/GWInteraction/GWSystem | 不复制Qt窗口，不再造主题、Tool、文件选择器 |
| 动态命令 | web/gw-extensions.js + web/extensions/registry.json | 所有新功能稳定command ID，manifest/install，不绕过 GEP |
| 地图 | MapLibre / web/maplibre-native.js | 仅渲染，不把海量全量GeoJSON塞JS |
| 安全HTTP | server/main.py | 只绑定localhost、权限会话/CSRF/Host/Origin校验和路径白名单 |
| 长任务 | server/task_runtime.py | 进度/取消/统一任务中心；新增kind需评审及单测 |
| GDAL调度 | server/gdal_runtime.py | 全局最多4槽、视口最多2槽、其余给交互，过期epoch取消 |
| 原生处理 | server/gis_core_client.py → native/src/gis_core.cpp | 进程协议、独立GIS Core、自有GDAL，C++读取计算与MVT |
| 诊断 | server/diagnostics.py | 唯一持久日志/watchdog，WPF和JS只作为适配器 |

## B. 不可突破的红线
1. `C:\python_code\ztgeo_desktop` 只读，仅用于定位源码入口、参数与算法语义，**禁止修改、执行带写入的参考流程、复制其Qt/PyQGIS UI、导入其源码进进程或借用其venv/QGIS/GDAL/PROJ DLL**。独立实现前要评估上游许可证；不复制第三方受限算法代码。
2. 不改 HOUSE、不改用户原始GDB/SHP/数据库、不写回源数据。确有编辑需求必须有单独授权、预览、输出目标、事务/回滚、审计与失败恢复。
3. 新插件只能使用 GEP 当前实际具备的三种 capability：`ui.commands`、`ui.ribbon`、`gis.readonly`。它不是沙箱，也没有任意Python/C++后端插件安装能力；新增受控后台服务属于**另一个显式授权的架构任务**。
4. 不再造新的 UI 框架、GIS Tool 活动状态、任务中心、日志文件、线程池、GDAL处理器和插件加载器。不在主窗口的JS/WPF UI线程进行耗时算法。所有路径和上传受权限/范围约束。
5. 不允许把 placeholder/limited/menu 写成“功能完成”；GEP manifest status 是呈现状态，验收状态需**独立记录**：未梳理、已取证、契约批准、开发中、算法验证、实机验收、已发布。
6. **UI 默认冻结：2026-11-06 用户明确确认 ZEROGIS 现有视觉不需要整体修改**。移植所有 `python_code` 功能但绝不复制 Qt/Qtitan 视觉/控件。所有新页面、Form、面板、Ribbon控件遵循 `docs/统一UI设计规范.md` 最新 v1.8 条款，优先复用已有UI；U2新复杂Form沿用现有风格先做日夜原型确认；U3全局视觉改版需单独得到用户明确批准。保持 Scheme B、两主题几何、无边框工作区、Canvas2D Blinds、地图白底、插件生命周期、安全策略及GIS Core行为。
7. **2026-11-16 用户铁律：任何修改最终都要回到 `release`。** 用户实际启动、测试并认可的版本是 `release\GeoWorkspaceStudio.exe` 及其同级 `web`、`server`、`native`、`runtime`。只改仓库根目录的 `web\`、`server\` 或 `desktop\bin` 不算完成。以 `release` 里的现有文件为基线合入，禁止用根目录源码整树覆盖 `release`，也禁止把较旧或试验中的源码树实现盖掉 `release` 里用户已经满意的功能。保留 `release\workspace`、`output`、`logs`、`geoworkspace.local.json`；未经用户明确要求，不替换自包含 EXE。此条取代 2026-11-06 看板中“生产 release 无改动”的旧说明。

8. **2026-12-17 硬性约定（仅限 GeoWorkspaceStudio 本项目）：软件所有功能与全部能力必须 100% 受接入 AI 操控。** 所有现有及后续新增/移植的命令、表单、弹窗、右键菜单、浮层、侧边/底部面板、MapLibre 地图画布与制图布局画布，均须 100% 可通过 `GeoWorkspaceStudio MCP`（`gis_get_state` / `gis_list_commands` / `gis_run_command` / `gis_dialog_action` / `gis_canvas_action` 等）被 AI 发现、观测与完整操作，严禁引入原生阻塞弹窗或脱离 AI 操控的界面盲区；交付前必须通过 `node tests/test_extensions.js` 中的 `NO_NATIVE_BLOCKERS_PASS` 与 `MCP_FULL_CONTROL_CONTRACT_PASS` 双门禁并同步 `release/`。

## C. 每个功能的标准处理流程（必须从左到右）
**源码只读取证 → 参数/算法/误差契约 → 选后端归属 → 拟定API/任务和取消 → 新增GEP入口 → C++/后端单测 → UI/主题实机 → 真实大GDB压测 → 台账更新 → 发布回滚。**
- 源码取证必须记录参考文件和具体类、函数、调用者、默认值、失败分支、副作用、异常文本、输出结构；不要仅看按钮名字。
- 每个业务操作都必须定义：输入图层/字段/CRS，几何类型，空间谓词，容差、单位，精度，空/无效/多部件/洞，边界相交与掩膜规则，输出Schema，异常/取消规则，可复核样本。
- 算法尽量落在C++/GDAL/OGR，临时Python只做经授权的网关/编排；Native工作者独立进程持有数据句柄，OGR对象不跨线程共享，进程协议有schema版本、错误码、任务ID与取消。
- 读路径不得有未认证任意文件入口；写入路径先隔离输出再提交。GIS数据CRS必须检查源数据元数据，不能默认EPSG:4326/4490/4528；MapLibre展示前明确投影。
- UI始终使用已有GWUI、GWTool/GWCommand、GWInteraction、GEP动态Ribbon；禁用未完成按钮或明确显示“待移植”，不挂假的业务。
- 长任务使用唯一 TaskManager（现有ALLOWED仅`quality`/`inventory`/`gis_index`）及唯一GDAL_WORK；新增kind必须有审批/接口/安全测试，不要借用无关任务名；支持取消旧viewport epoch。

## D. 性能和质量门禁（必须保留证据）
- 每项至少：正常样本、空/无效几何、CRS和单位、边界或拓扑、异常/权限、取消、重复执行、较大真实样本；全部输出可比较的特征数/字段/几何或统计结果。
- 性能记录真实机器、GDB/层、要素量、冷/热缓存、首响应、完整加载、p50/p95、CPU与内存峰值、超时/503/504、取消延迟、数值差异。阈值必须由任务用户或基准实测给出；**不能伪造通过阈值**。
- 每批次至少执行：`node tests/test_extensions.js`，`python -B -m unittest discover -s tests -p test_*.py`，`dotnet build desktop/WebGisShell.csproj --no-restore -c Release`；改C++还要Native构建/协议与真实GIS正确性回归。
- 日夜两主题的控件布局/字号/主题字段相同；验证Ribbon单带不隐藏按钮、对话框四角圆角、Windows最大化避开任务栏、插件反复启停、右键和取消工具状态。
- 修改前备份。最终被用户使用的版本必须落在本仓库 `release`，并以该目录现有文件为基线合入；测试中间文件、构建缓存、日志快照与报告存 **ZERO-Data/work 或 output**。更新 release 时保留用户数据与自包含 EXE，不能用根目录源码整树覆盖，也不能只替换一个 EXE。
- 发布结论必须区分：源码合并、静态测试、浏览器验证、原生WPF实际点击、算法真数据验证、压力验收。只有全部真实通过才可标记已发布。

## E. 实际项目的限制
- web/extensions/registry.json 目前列入 7 个预装插件；`gis.ref-administration` 已有manifest但未列入registry，不能假设已加载。
- 参考Ribbon与业务映射已存在：`docs/GEP_Ribbon_对照与迁移状态.md`。正式台账从当前每个manifest命令生成，保留原status与source，不把旧文档的历史计数当作当前准确数量。
- 不自动安装未知外部Skill/插件/模型，不下载二进制或修改用户全局Skill目录；项目专用Skills在 `.agents/skills`，可交由不同代理按名称读取。
- 配套：`docs/ZEROGIS_单功能移植工单模板.md`、`docs/ZEROGIS_移植命令台账.csv`、`.agents/skills/README.md`、`tools/verify_migration_governance.py`。
