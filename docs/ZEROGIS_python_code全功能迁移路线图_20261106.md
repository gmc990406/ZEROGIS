# ZEROGIS ← python_code 全产品功能迁移顺序与双项目同步路线图

**版本**：规划 v1.0 · 2026-11-06  
**源工程（只读）**：`C:\python_code\ztgeo_desktop`  
**目标工程**：`C:\Users\Administrator\Desktop\test\Web+WebGIS+WPF+QGIS+MVVM+Python`  
**范围**：全部用户可感知功能 + 使这些功能正常运行的公共平台能力 + 业务子系统 + 服务端 + 插件、配置、协议和数据兼容；**绝非只迁 GIS 算法或 Ribbon 按钮**。

> **唯一交付目标：功能对齐、数据语义一致、工作流程可替代、源项目持续变更可追踪。** 不是复制 Qt/PyQGIS/WPF UI，也不是在 ZEROGIS 引入原工程的 Python 环境和动态库。全部原始数据只读，任何写回必须经过独立授权和回滚设计。

> **用户确认的 UI 冻结要求（2026-11-06）**：ZEROGIS 当前 UI 风格很好，**无需整体改版**。在 00—18 全部迁移阶段，`python_code` 的界面只用于理解入口和交互语义，禁止复制其 Qt/Qtitan 窗口外观、颜色、排版或控件形态。新增页面、弹窗、面板与工具须符合 `docs/统一UI设计规范.md` 的最新 **v1.8「迁移期 UI 风格冻结」**，优先复用现有 GWUI / Scheme B / 双主题控件。全局风格变更需要用户另行批准。

---

## 0. 盘点口径与基线（已只读检查）

这份路线图来自真实项目目录、`src/README.md`、`shell_navigation_provider.py`、GEP manifests 与现有迁移台账的静态检查；尚**未逐一运行**源项目全部命令，以下细项是**迁移覆盖计划**，不是“原功能已逐个确认可用”的断言。

| 盘点维度 | 本轮核实 | 解释 |
|---|---:|---|
| 源工程纳入初步快照的文件 | **2,868** | `src/` 与 `plugins/subsystems/` 下的 .py/.json/.yaml/.yml/.toml，排除虚拟环境、Git、缓存；**不含资源图标/模板/GPKG/QGZ等二进制** |
| 其中 Python 文件 | **2,865** | 代码文件数 ≠ 真实功能数 |
| 基于目录聚合的源码组 | **153** | 附《模块目录覆盖索引》，逐组进一步查入口/接口和调用链 |
| ZEROGIS 现有 GEP 命令目录 | **295** | 其中 290 条属于 7 个当前预装插件，另 5 条系统管理命令在未预装 manifest |
| 源 Ribbon 历史命令参考 | **292** | 来自现有旧版对照文档，不覆盖右键、后台、子系统等；**不是全功能总数** |
| 源工程大层级 | **framework、zeros、plugins、desktop、server、share、product_public_api** | 后续路线图按真实职责拆分，不按单纯文件数排序 |

**必须先认清的两个事实**：
1. `python_code` 是完整的平台产品：客户端工程/系统/插件/目录/工具箱/地图/编辑/制图、服务端、业务子系统都在范围内。只对照 Ribbon 会严重漏项。
2. ZEROGIS 当前 GEP v1 **只支持前端可信预装命令/Ribbon/只读 GIS 能力**，并没有源工程等价的后端热加载插件、系统管理后端或跨端授权沙箱。路线图明确把这些缺口列在早期平台与后期插件专项，不假装现成。

**基线文件**（存放 ZERO-Data，源工程始终只读）：
- `python_code_迁移参考文件只读快照_20261106.csv`：逐文件路径、字节数、SHA256（用于以后识别新增/修改/删除）。
- `python_code_模块覆盖索引_20261106.csv`：153 组目录、代表文件及“待逐功能核验”标记。
- 目标项目已有 `docs/ZEROGIS_移植命令台账.csv`：295 个 GEP 命令身份及现有状态，后续不得覆盖人工验收结论。

---

## 1. 总路线：先可用平台，再用户工作流，后高级计算与扩展

```text
阶段 00 全面盘点与统一契约
    ↓
阶段 01 公共平台/会话/服务接口/权限底座
    ↓
阶段 02 工程生命周期与文档模型 ──→ 阶段 03 桌面Shell、Ribbon、Form与停靠面板
    ↓                                      ↓
阶段 04 数据源/目录/数据库/导入 ─────→ 阶段 05 地图图层、导航、地图文档与交互
                                                ↓
                           阶段 06 属性/表/查询 ──→ 阶段 07 符号标注/地图呈现
                                                ↓
                           阶段 08 工具箱/处理任务/输出/执行器
                                                ↓
                         ┌──────────────────────┴─────────────────────┐
                         ↓                                            ↓
                 阶段 09 空间分析                           阶段 10 质检与方案
                         └──────────────┬─────────────────────────────┘
                                        ↓
                              阶段 11 编辑、拓扑、事务/撤销
                                        ↓
                              阶段 12 制图、布局与成果输出
                                        ↓
                              阶段 13 业务子系统/工程模板
                                        ↓
                     阶段 14 系统管理/多租户/权限/后台管理
                                        ↓
                        阶段 15 在线协作/通知/更新/跨端服务
                                        ↓
                      阶段 16 Python终端/助手/MCP/自动化
                                        ↓
                  阶段 17 热加载/扩展SDK/兼容/发布生命周期
                                        ↓
                    阶段 18 全量对齐、压力验收、持续同步
```

注意：**01/02/03/04 可以拆分并行开发**，但它们的基础契约必须先一致。09 分析、10 质检可在 08 完成后并行；11 写入/编辑需要独立安全审批；15/16/17 可提前做小型技术预研但不得提前宣称可用。以上编号是**建议实施顺序，不等于开发天数或现成完成度**。

## 2. 19 个阶段的实施任务与验收门禁

### 00 · 源码/功能全量登记与“同步锚点”【必须首先完成】
**功能范围**：不仅登记 Ribbon，还要梳理 Backstage/文件菜单、标题栏/快捷命令、右键菜单、目录节点、停靠面板、对话框、属性表操作、后台任务、服务端接口、产品公开 API、插件贡献、工程类型和热加载子系统。
**参考**：`src/README.md`、`src/desktop/app/main.py`、`shell_navigation_provider.py`、`src/framework/core/application/actions`、`src/product_public_api`、`src/plugins`、`plugins/subsystems`。
**交付**：以可追溯 ID 建立统一功能目录；每一项有来源文件+函数/入口、触发位置、类别、参数、后端职责、所在阶段与当前实现状态；关联 295 GEP 台账但不局限于它。
**验收**：153 个源码目录组全部被明确标注“需移植 / 等价适配 / 平台替代 / 第三方依赖待评审 / 不适用（附理由）”，不能有未分类死角；执行一次源和目标基线指纹记录。

### 01 · 平台骨架、登录会话、权限入口及跨端基础
**应包含**：模块装配/IoC/事件总线/命令上下文、运行时状态、权限拦截/鉴权、租户上下文、基础审计、配置及密钥、HTTP/TCP/本地 IPC 协议、服务启动/失败/断线恢复、统一日志、异常和取消。
**源证据**：`src/framework/core/{modules,dependency,event_bus,authorization,configuration,background_jobs,hotload,logging}`；`src/zeros/core/{auth,authorization,configuration,multitenancy}`；`src/desktop/app/login`；`src/server/app`；`src/share/{interfaces,models,protocol}`。
**目标承载**：现有 WPF、GEP、`server/main.py`、`server/diagnostics.py`、`task_runtime.py`；新增安全能力需独立契约，不直接照搬原 Python 服务架构。
**验收门槛**：登录、游客/未登录、权限拒绝、会话失效、错误恢复、后台任务与日志全链路可追踪；不能把当前开发用本地账号当成可对外生产的完整认证系统。

### 02 · 工程管理与工作空间/文档生命周期
**应包含**：新建工程、工程类型/模板、创建参数及默认值、最近工程、打开/关闭、保存/另存为、项目资源目录、工程与地图文档关联、事务恢复、失败回滚、未保存提醒、重新进入会话/多工程切换、数据源相对路径和迁移。
**源证据**：`src/desktop/app/project/`、`src/zeros/core4client/project/`（含 `qmxd`）、`src/zeros/core4client/ui/document_*.py`、`src/zeros/gis/map/mapdocument/`。
**目标承载**：新增显式版本化 Workspace/Project 文档格式及管理服务；保留 ZEROGIS 现有地图 Tab/图层状态。
**验收门槛**：保存-退出-重开内容、样式、图层顺序和路径均一致；崩溃恢复和移动工程目录测试；原工程格式有导入器/转换报告，**不宣称可以无损打开原QGIS工程直到实测**。

### 03 · 桌面整体 UI、导航、停靠面板与通用控件
**应包含**：Backstage 文件菜单、Ribbon 全部页面和下拉、全局工具/数据/命令搜索、标题栏控件、状态栏、窗口/多文档、停靠布局、内容管理、目录/工具箱视图、属性与任务面板、快捷键、右键菜单、拖放/多选、待机/阻塞等待、提示通知、通用表单、辅助/设置页、主题及外观选项。
**源证据**：`src/zeros/ribbon/`、`src/zeros/docking_panel/`、`src/zeros/core4client/ui/`、`src/zeros/core4client/ztgeo_ui/`、`src/desktop/app/shell_navigation_provider.py`、`src/desktop/app/search/`。
**目标承载**：**原样保持**现有 ZEROGIS 主窗口、标题栏、Ribbon、两主题、面板、Tab、状态栏的整体视觉；沿用 HTML/CSS/JS、GWUI/GWInteraction、Scheme B、Windows WPF。在相同控件和页面结构中补齐业务流程，不以源项目的 Qt 界面为设计参考。新增复杂 Form 也必须复用现有样式、四角圆角和统一交互规则，不得自行设计新风格。详见 `docs/统一UI设计规范.md` v1.8。
**验收门槛**：每个可见控件有正确命令、真实状态与行为；日夜无布局和字号变化；真实 WPF 工作区/最大化/多屏幕、焦点、拖拽、输入和等待体验通过。

### 04 · 数据目录、数据连接与导入导出基础
**应包含**：目录树、资源管理、数据仓库、项目数据浏览、本地文件和拖放、数据库浏览/连接、数据格式识别与元数据、数据预览、资源分类、字段和类型、连接认证信息、坐标系统识别、GDB/SHP/GeoJSON/GeoPackage/栅格/表格、条件格式 VCT/MDB/PGeo、WMS/WMTS/WFS/XYZ 连接、文件读写策略、数据替换与路径保存。
**源证据**：`src/zeros/gis/catalog/`、`src/zeros/gis/geodata/`、`src/zeros/gis/map/viewnavigation/layer/`。
**目标承载**：现有 Web 文件浏览器/Native GDAL 服务、C++ GIS Core 和 Python安全网关，扩展统一数据源/Provider 协议。
**验收门槛**：多选文件与图层、元数据正确、CRS不猜测、失败格式诚实提示、大GDB无UI卡顿、源数据只读；跨数据源关闭/重开不漏连接句柄。

### 05 · 地图文档、导航、选择、识别与图层生命周期
**应包含**：新建/打开多地图、底图/图层组、图层排序/可见/删除/复制粘贴、地图范围/缩放历史/全图/定位/书签、点/框/圆/多边形选择、识别弹窗、测量、标记、卷帘、地图对比、地图服务、鼠标/键盘/右键、撤销操作状态、图层与文档同步。
**源证据**：`src/zeros/gis/map/{mapdocument,mapcontents,viewnavigation,actions,graphics,markers}`；`src/product_public_api/map/{contents,navigation,selection,identify,compare,swipe}`。
**目标承载**：MapLibre + C++ MVT + 单 GWInteraction，保持原有 viewport epoch 取消及稳定 FID。
**验收门槛**：真实数据要素数量与视口一致、多地图相互隔离、操作状态不串台、移动视口旧请求真实取消，内存/503/504和大数据准确度可复核。

### 06 · 属性表、数据查询与关系操作（只读优先）
**应包含**：属性表打开/分页/过滤/排序/多选、字段统计、记录定位、按属性/位置查询、字段显示和列宽偏好、双视图、导出表、表连接/关联、批量结果展示；字段新增、字段计算、单元格编辑等**写操作只能先显示为待授权/只读预览**。
**源证据**：`src/zeros/gis/map/editor/{attribute_table,attribute_selection,attribute_relationships,field_calculation}`、`src/zeros/gis/map/viewnavigation/selection`。
**目标承载**：现有属性表分页、GDAL调度器交互预留槽、查询API与Native OGR。
**验收门槛**：大GDB首批分页迅速且分页稳定、FID不漂移，排序/字段/过滤正确；地图双向选择一致；不中断视口也能打开属性表。

### 07 · 符号系统、标注与地图表达
**应包含**：图层风格、分类/分级与唯一值、符号库、颜色/线型/填充、图层透明度、标注表达式、显示比例尺、图例预览、符号导入导出、图层树前置图例、标记与地图覆盖。
**源证据**：`src/zeros/gis/map/{symbology,labeling,graphics}`，与 `mapcontents`、地图文档保存逻辑关联。
**目标承载**：MapLibre Style / HTML 符号编辑，避免复用 QGIS 原生样式对象；必要时建立明确转换器。
**验收门槛**：同一图层/比例尺下分类结果与表达语义一致，保存重开不丢符号/标签，日夜主题不改变GIS专业配色数据。

### 08 · 工具箱、执行器、参数面板与统一结果管线
**应包含**：工具箱搜索/分类/收藏、工具参数表单、运行历史、进度/取消、批处理/模型化、输入输出选择、矢量与栅格格式转换、输出目标/临时数据、过程日志、后台队列、资源限制、HTML/表格/图层结果统一呈现。
**源证据**：`src/zeros/gis/toolbox/{processing,application,domain,session,presentation,ui}`；`src/zeros/core4client/background_jobs/`；`src/framework/core/background_jobs/`。
**目标承载**：已有 Task Center / GDAL_WORK，增加**受控业务执行器**与 schema，不创建第二套任务管理器。
**验收门槛**：真正运行一个长任务，显示准确进度，取消旧任务能终止子进程，重试/错误/输出数据一致，扩展新工具无需改主窗口代码。

### 09 · 空间分析全族（矢量、栅格、统计与预处理）
**应包含**：提取/选择、缓冲区、叠加相交/裁剪/擦除/联合/融合/差集、最近邻/距离矩阵、空间连接、分区/交叉/分类统计、栅格统计/计算/重分类、坡度坡向、密度、中心、最小包络、投影/几何修复、空间索引与高级处理。
**源证据**：`src/zeros/gis/spatial_analysis/`、`src/product_public_api/map/spatial_analysis/`；源 Ribbon 对照的 63 条分析命令需逐项分类。
**目标承载**：可复核 C++ GDAL/OGR/合法开源数学库 + Native进程协议，Python只编排安全任务。
**验收门槛**：同一输入和CRS的几何/属性/要素数量、误差容差、边界谓词、NoData/单位等可证明一致；真数据压力与结果都通过。

### 10 · 质检体系、规则方案、运行记录与报告
**应包含**：质检方案管理/导入导出、几何合法性、空/退化/自交/孔洞/拓扑关系、面域覆盖/缝隙/越界、线网连通/端点、点线面关系、关联数量、检查参数、错误记录定位、可视化复核、分批/全量检查、结果表/HTML/Excel等报告。
**源证据**：`src/zeros/gis/spatial_quality/{inspection,plans,shared}`、`src/zeros/core4client/spatial_quality/`；质检 Ribbon 82 命令是入口清单，不代表完整服务。
**目标承载**：通用规则定义 schema + C++/GIS worker + Task Center + 结果模型，可复用 09 的拓扑和 06 的属性结果。
**验收门槛**：规则每条都有应检出/不应检出的真实样本，错误要素可定位与复核，方案与报告序列化一致，取消后的状态明确。

### 11 · 编辑系统、捕捉、字段计算、事务与撤销/重做
**应包含**：编辑会话与权限、点/线/面创建和多种草图、捕捉/拓扑、节点/折点编辑、修剪、移动/旋转/缩放/变换、合并/分割/替换几何、对齐、字段计算、表格编辑、批量更新、脏数据缓存、保存计划、事务/回滚、撤销重做、工程关闭保护、文件GDB写入限制与失败恢复。
**源证据**：`src/zeros/gis/map/editor/{tools,snapping,session,create,split,merge,trim,transform,field_calculation,attribute_table,attribute_relationships}`。
**目标承载**：GWInteraction+临时编辑图层，Native或隔离写入服务；必须专门设计可审计写操作和回滚边界，不直接覆盖原GDB。
**验收门槛**：真实数据副本上做增删改及多次Undo/Redo、交叉捕捉、重开结果校验、断电/故障模拟、源文件哈希未变；高风险写入能力需独立用户授权后才能开发。

### 12 · 专业制图、页面布局、地图册和成果输出
**应包含**：新建布局/页面管理、地图框/定位、比例尺/指北针/图例、文本/图形/表格/图片、元素属性、排列对齐/组/锁定、模板、打印与PDF/SVG/图片导出、系列制图/地图册、打印纸张/分辨率/色彩。
**源证据**：`src/zeros/gis/cartography/{layout_management,layout_page,mapframe,layout_elements,layout_properties,layout_editing,output}`。
**目标承载**：Web编辑面板 + 可控渲染/导出服务，不能只把地图截屏当高精度制图。
**验收门槛**：地图比例尺、经纬/投影、纸张毫米尺寸、输出DPI、跨页元素、文本溢出与地理位置一致，实测打印或导出文件可打开。

### 13 · 专项业务子系统、行业项目类型与项目模板
**应包含**：源现有热加载业务包 `data_import`、`space_editor`，含数据导入子模块、识别展示、结构/建筑调查项目模板与资源；`src/zeros/business/{building_table,surface_parcel_survey}`；`core4client/project/qmxd` 及其他项目定义/资源/行业专用表单。
**源证据**：`plugins/subsystems/{data_import,space_editor}/subsystem.json`、`src/zeros/business/`、`src/zeros/core4client/project/{business,definition,qmxd}`。
**目标承载**：业务插件独立命名空间/工作区类型/数据schema/安装清单与用户权限；**不能直接执行原Python子系统包**。
**验收门槛**：每种项目类型完整新建/打开/数据导入/识别/提交/重新载入闭环；核对模板文件（QGZ/GPKG等）和原版业务规则，不因为快照只收录.py而遗漏二进制资源。

### 14 · 系统管理、用户/角色/租户/组织/权限/配置与后台
**应包含**：账户管理、用户、角色、授权和租户、组织结构、功能开关、系统/客户端配置、密码/安全、审计/操作记录、通知配置、子系统登记/启停/许可与管理后台。
**源证据**：`src/zeros/core{4server,4client}/{users,roles,organizations,authorization,multitenancy,management,configuration}`、`src/desktop/app/account/`、`src/desktop/app/subsystem/`、`src/server/app/`。
**目标承载**：明确后端数据库和权限边界；原GEP系统管理 5 个 manifest 命令目前**未预装**，须完成完整系统能力后才注册。
**验收门槛**：权限在后端真正拒绝未授权请求；用户/角色/租户数据隔离、审计、无越权和敏感字段泄露，生命周期可恢复。不得用一个本地 admin/123456 替代生产认证。

### 15 · 在线状态、消息、远程服务与自动更新
**应包含**：消息中心/聊天/通知/未读、在线会话与连接恢复、服务端推送和TCP/HTTP通讯、版本接口、程序更新检查/下载/备份/安装/失败回退、离线策略与配置。
**源证据**：`src/desktop/app/{online,update,login}`、`src/zeros/core4client/{online,remote}`、`src/zeros/core4server/{im,notifications}`、`src/server/app/api/{routes,modules}`、`src/share/protocol/`。
**目标承载**：明确本地/远程服务边界、HTTPS/TLS/证书、后端身份鉴权；更新器独立受签名和回退保护。
**验收门槛**：离线及断网恢复、重连幂等、不重复消息、旧版本兼容、更新包签名/备份/失败回退可复核；未经批准不开启外网服务。

### 16 · 内置助手、Python终端、MCP和自动化
**应包含**：助手面板、文档/操作辅助、脚本调用、Python终端、自动化任务、agent MCP适配、API runtime公开能力、命令搜索与自然语言触发、后台执行事件/日志/进度。
**源证据**：`src/zeros/core4client/assistant/`、`src/zeros/python_terminal/`、`src/zeros/python_support/`、`src/agent_mcp/`、`src/zeros/core4client/api_runtime/`、`src/product_public_api/`。
**目标承载**：分权限与作用域的受控命令执行、独立的工具协议；禁止给予不可信插件任意shell、本机文件或DLL加载能力。
**验收门槛**：任务输入输出/权限确认、超时取消、审计留痕、恢复与失败隔离；安全边界先于AI自动执行能力。

### 17 · 完整插件生态、热加载、打包与产品扩展SDK
**应包含**：系统/业务插件注册、依赖版本与能力声明、热加载启停/异常隔离、扩展命令/面板/项目类型/服务贡献、子系统打包/安装/升级/卸载、状态迁移、服务端同步、数字签名、插件SDK和公共API向后兼容。
**源证据**：`src/framework/core/{plugins,hotload,modules}`、`src/zeros/core4client/{hotload,subsystem_packaging}`、`src/desktop/app/{runtime_plugins,subsystem}`、`plugins/subsystems/`。
**目标承载**：以**现有 GEP 前端注册表为起点**，独立设计签名包、明确许可的能力升级、受控后端worker与权限审批；不能把当前v1 UI插件说成等价完整热加载体系。
**验收门槛**：冲突/依赖/卸载/崩溃隔离、非信任插件拒绝、版本升级与回退、服务句柄释放，至少一个完整业务子系统端到端演示。

### 18 · 全功能对齐、原始项目演进监测与正式持续同步
**应包含**：剩余“无Ribbon入口”的系统行为核对、源功能与目标功能双向追踪、兼容数据版本、资源包差异、全量集成回归、长周期大数据压力与用户工作流验收、发布策略、回归基线、差异处置与后续增量移植。
**参考**：全部 source 域、阶段00快照、目标 manifest/模块索引、业务契约及每阶段报告。
**验收门槛**：每个目录组有明确归属，每项**可观察的功能**有单独状态（等价/保留为独立实现/源端无此功能/未迁/偏差待裁决），源发布版本和 ZEROGIS 发布版本一对一有基线及差异报告；最后一份“已同步”报告不允许留下未确认的用户可见功能缺口。

---

## 3. 跨阶段“全面覆盖矩阵”：不止 Ribbon

| 源项目功能面 | 主要源码根 | 目标阶段 | 是否常常缺失在 Ribbon 清单 |
|---|---|---|---|
| 宿主启动、窗口、配置、回退 | `src/desktop/app`，`src/framework/core/runtime` | 01、03、15 | **是** |
| 登录/退出/会话/账户 | `desktop/app/login`、`account`、`core4server/auth` | 01、14 | **是** |
| 工作空间/工程/项目类型/QMXD | `core4client/project`，`desktop/app/project` | 02、13 | **是** |
| Ribbon/Backstage/搜索/快捷键 | `zeros/ribbon`，`desktop/app/shell_navigation_provider.py` | 03 | 部分 |
| 停靠面板/文档/右键菜单 | `zeros/core4client/ui`，`zeros/docking_panel` | 03、05 | **是** |
| 目录、资源浏览、连接 | `zeros/gis/catalog`、`geodata` | 04 | 部分 |
| 多地图/图层/导航/选择/识别 | `zeros/gis/map`、`product_public_api/map` | 05 | 部分 |
| 属性表/过滤/统计/字段/关系 | `zeros/gis/map/editor/attribute_*` | 06、11 | **是** |
| 符号库/标注与地图表达 | `zeros/gis/map/symbology`、`labeling` | 07 | 部分 |
| 工具箱/参数/输出格式/批任务 | `zeros/gis/toolbox`、`core4client/background_jobs` | 08 | **是** |
| 空间分析/栅格 | `zeros/gis/spatial_analysis` | 09 | 否（但隐藏服务也在内） |
| 规则方案/质检与报告 | `zeros/gis/spatial_quality` | 10 | 部分 |
| 事务式编辑/捕捉/撤销 | `zeros/gis/map/editor` | 11 | **是** |
| 专业制图和成果输出 | `zeros/gis/cartography` | 12 | 部分 |
| 行业工程/导入/空间编辑业务包 | `plugins/subsystems`、`zeros/business` | 13 | **是** |
| 用户/角色/组织/多租户/后台 | `zeros/core4server`、`desktop/app/subsystem` | 14 | 部分 |
| 在线聊天/消息/更新 | `core4client/online`、`desktop/app/update` | 15 | **是** |
| Python终端/助手/MCP/公开API | `zeros/python_terminal`、`core4client/assistant`、`agent_mcp`、`product_public_api` | 16 | **是** |
| 依赖注入/后台模块/热加载/SDK | `framework/core`、`core4client/hotload` | 01、17 | **是** |

**补充盘点范围**：项目内 `*.qgz`、`*.gpkg`、SVG/ICO、Qt资源、字体、样式/模板、SQL、数据库迁移、子系统签名清单、Web资源、官方文档与测试数据均需要在对应阶段做**非代码资源审计**；源文件快照中的2,868个文本源码文件不是全部资源。

---

## 4. 一条源功能如何从“发现”变成“已同步”？

| 状态编号 | 管理状态 | 可核查证据 | 是否可标“功能完成” |
|---|---|---|---|
| F0 | 源入口已发现 | 源菜单/文件/符号/路由 ID | 否 |
| F1 | 已读取真实调用链 | 参考实现、参数默认值、输入输出及副作用 | 否 |
| F2 | 等价契约已确认 | 行为映射、CRS/字段/拓扑/异常/权限等 | 否 |
| F3 | 基础功能已接入 | GEP/服务/Native代码、只读或写入权限声明 | 否 |
| F4 | 结果一致单测通过 | 参考样本和正确数值/结果图层 | 否 |
| F5 | Windows UI+大数据验收通过 | 实机窗口、异常、取消、性能对照证据 | **可申请验收** |
| F6 | 双项目版本发布对账 | 用户验收/发布包/回退包/源目标版本映射 | **是，限定本版本** |

跨产品“等价实现”可用不同UI/不同算法库，但必须能证明**用户工作结果、数据和错误边界一致**。仅对话框、菜单或GEP命令注册成功，仍只到F3或更低。

## 5. 两边功能长期保持同步的实际机制

### 5.1 设置两个可追踪的版本基线
- **源端**：`python_code` 的可识别版本/提交或“只读文件快照SHA”，记录采集日期、范围及 manifest/子系统版本；不可直接强制更改它。
- **目标端**：ZEROGIS 的 release版本 + GEP registry状态 + 扩展 API schema版本 + 功能验收清单。
- **映射表**：每个功能的稳定`source_feature_id`、源入口/调用链、`target_command_id`、目标模块、phase、源版本、目标版本、F0-F6状态、差异与证据；没有Ribbon的服务能力也必须有feature_id。

### 5.2 每次发现源项目变化时
1. **只读**对比新旧源快照：新增/修改/删除的文件、接口、插件manifest、项目模板、配置、静态资源。
2. 将受影响的源目录回溯到功能ID/调用链；不能因为某文件没改就认定行为没变（依赖可能变化）。
3. 把变化分为 **新增功能 / 既有行为调整 / 问题修复 / 删除或废弃 / 仅内部重构 / 资源与协议变化**。
4. 在迁移台账生成新的“差异待评估”工单；涉及安全/二进制数据/兼容格式时先做架构评审。
5. 按依赖顺序更新目标代码与对照测试，在新版本验收后更新双项目映射。目标即使暂时落后，也必须显示“待同步”而不是默默忽略。
6. 每次目标发布附“源基线版本—ZEROGIS版本—已同步/有差异/不适用/待移植”报告，明确未完成的影响。

**建议同步节奏**：每一次源工程合并/正式版本发布触发一次功能差异扫描；目标每个开发批次合并前和发布前再扫描一次。这是推荐流程，不代表已经配置了后台自动监听任务。

### 5.3 不应强求两份工程逐行同步
- **必须同步**：用户可见工作流、业务规则与数据含义、可复用的公开接口、输出格式、错误处理、权限行为、必要的配置与模板。
- **不应机械同步**：Qt/QGIS窗口实现、UI库、Python解释器私有逻辑、老项目独占的开发依赖或无法用于WPF的原生插件。
- **必须显式裁决**：源功能依赖商业Qt组件/第三方许可、不安全脚本执行、线上服务账号、数据库写权限、特定QGIS算法/复杂坐标规则等，不可未经确认就宣称“已经迁移”。
- **不要双向覆盖数据**：工程共享是数据格式适配的独立目标，不是把两边数据库/文件互相强制写入。

## 6. 每阶段统一实施单位与验收交付

建议一个“批次”只处理同一工作流的一组功能（不等于一个按钮），例如“工程新建→保存→关闭→打开→恢复”作为一个批次，或“数据源选择→图层加载→属性表→选择定位”作为一个批次。跨模块的大型功能拆成垂直闭环，不允许仅为了进度把几十个按钮一起标记ready。

每批必须提交：
1. **SPEC**：按 `docs/ZEROGIS_单功能移植工单模板.md`，对照源调用链+输入/输出/CRS/权限+差异。
2. **代码与 UI**：只改批准范围；沿用 GWExtensions/GWUI/GWInteraction、Task Center、C++ GIS Core、集中诊断。**默认 U0/U1 保持现有UI不变或最小扩展**；需要新增复杂 Form 则使用已有控件先做日/夜两版原型；全局视觉改版 U3 须用户单独批准。
3. **测试**：参考期望/Native计算/网关权限/插件生命周期/日夜/WPF真机/大数据冷热与取消；记录失败。
4. **项目台账**：更新 GEP 295条已有命令（若对应）、新增非Ribbon feature台账的F0-F6状态、目标版本及证据。
5. **发布**：整套正式包、测试报告、性能对比、回滚和数据未修改证明。

**最优起步建议**：先完成00的非Ribbon全域清单；然后第一个真正的**端到端业务闭环选“新建工程→添加本地数据→保存→关闭→重新打开→恢复图层/符号/CRS”**。这条链路会一次性暴露工程、UI、数据源、地图、权限、服务、诊断之间的关键缺口，比先单独移植任意一个空间分析按钮更适合全产品迁移。

---

## 7. 可执行的近期顺序（第一轮批次定义）

| 批次 | 推荐优先事项 | 成功交付后解锁 |
|---|---|---|
| A | 第00阶段：源全量入口与非Ribbon专项登记、基线快照/资源清单/映射ID | 消除“只迁按钮”的漏项 |
| B | 第01/02阶段：会话状态+新建/打开/保存/恢复工程 | 产品可持续工作的主生命周期 |
| C | 第03/04/05阶段：目录/数据源/地图文档/图层/右键/多选 | 核心GIS浏览工作流 |
| D | 第06/07阶段：属性表/条件查询/样式/标注/图例 | 数据检索与表达闭环 |
| E | 第08阶段：工具箱/参数表单/后台任务/进度/取消/标准输出 | 各类分析和质检的公共执行平台 |
| F | 第09/10阶段：只读空间分析+质检方案/结果复核 | 专业算法批量移植 |
| G | 第11阶段：编辑事务、捕捉、撤销与数据输出 | 安全数据编辑能力 |
| H | 第12/13阶段：专业制图输出和业务子系统 | 行业完整交付 |
| I | 第14/15阶段：系统管理、在线通知、远程服务、更新 | 双端平台与管理闭环 |
| J | 第16/17阶段：终端/助手/自动化及可验证的扩展SDK | 高级生态 |
| K | 第18阶段：所有功能对账、真机/真数据/异常/高负载验收 | 可签署的版本同步结论 |

对源工程发生的重大缺陷修复、严重权限问题或关键数据格式变更，应**插队到正在实施的当前批次**而不是等到K批次；先评估用户数据安全和回归范围。

## 8. 角色/Skills与责任划分（现有7个Skills可直接用）

| 工作 | 主要Skill | 不可替代的验收证据 |
|---|---|---|
| 总体计划/台账 | `zerogis-migration-lead` | 来源到目标功能映射和依赖关系 |
| 原参考取证 | `zerogis-reference-reader` | 源函数、调用链、参数与副作用 |
| 插件/Ribbon | `zerogis-gep-plugin` | GEP注册/冲突/启停/点击回归 |
| Native/文件/算法 | `zerogis-native-gdal` | C++/GDAL结果、CRS、FID |
| UI和交互 | `zerogis-wpf-ui` | WPF两主题/全窗口/所有Form/状态栏 |
| 空间计算与质检 | `zerogis-spatial-algorithms` | 输入/输出/几何差异与错误样本 |
| 测试和发布 | `zerogis-performance-qa` | 性能、真实GIS数据、取消、发布/回退 |

当前治理入口：`AGENTS.md` + `docs/ZEROGIS_移植架构与强制约束_v1.md`。源项目不允许修改，工作产物放 ZERO-Data。

---

## 9. 对这份路线图的边界说明

- 本轮已经确认了**源码目录范围和可见主功能族**；**尚未逐文件、逐命令执行并验证 2,865 个 .py 文件背后的全部行为**。所以不能用本文件直接宣称“所有功能均已审计完成”。真正的100%覆盖要经过00和18两道门禁。
- 源文件数、153目录组、295目标命令和旧292 Ribbon入口是**四种不同口径**，不能相加当功能总数。
- 平台内部框架文件有大量不直接对应用户功能的通用逻辑；源内复用框架应该按照“能力等价”迁移，避免无意义按文件翻译。
- 源二进制模板、数据库schema、插件资源、手册和许可信息还需补充资源快照；全部业务子系统也需逐个打开说明文件核查依赖。
- 本轮只交付迁移文档与静态基线，**尚未新增任何功能实现或宣称源目标已同步**。

**下一步任务单**：执行阶段00：对参考工程 `shell_navigation_provider + action_registry + panel registrations + catalog/toolbox providers + plugin/subsystem metadata + API routes` 全入口进行独立功能清单审计，建立稳定 source_feature_id，再从批次B开始开发。
