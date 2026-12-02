# ZEROGIS 第00阶段：python_code 非Ribbon全域静态入口初审

**审计状态：F0 静态定位完成一轮，尚未完成真实产品功能逐项审计。**

## 1. 本轮真实完成的事项
- 参考源码 **2,865** 个 Python 文件只读 AST 解析，0 解析错误；发现原始 **1,192** 条静态候选，补记已验证存在的工程公共命令方法 6 条，映射 CSV 共 **1198** 行。**CSV行数不是功能数量**；同一功能存在UI入口/注册/API/Service多个候选。
- 目标命令基线 **295** 条（不代表全部系统功能）；源码目录分组 **153** 组；其中本轮AST候选为0的组 **100** 组，必须逐目录补审，不能视为没有功能。
- 本文所有业务类别与阶段为初始分配，不是运行时功能可用性结论；只有目标工作流/权限/数据/错误/回滚通过验收才可按F1-F6推进。

## 2. 按业务域分布（候选记录数，非独立功能数）
| 业务域 | 记录数 |
|---|---:|
| 地图/图层/交互 | 274 |
| 空间分析 | 140 |
| 账户/权限/系统管理 | 92 |
| 制图与布局 | 88 |
| 空间编辑 | 87 |
| 通用面板/表单 | 79 |
| 目录/数据源 | 71 |
| 服务端API | 65 |
| 平台/内部服务 | 56 |
| Ribbon/Backstage | 45 |
| 属性表/字段 | 36 |
| 工具箱/任务 | 34 |
| 质量检查 | 30 |
| 工程/工作空间 | 29 |
| 消息/在线 | 26 |
| 助手/终端/MCP | 17 |
| 符号/标注 | 16 |
| 插件/业务子系统 | 7 |
| 登录与会话 | 5 |
| 软件更新 | 1 |

## 3. 抽样核对的源码入口（静态证据，仍为F0）
| 业务域 | 真实源文件/行号 | 标识/命令 | 对应情况 |
|---|---|---|---|
| 工程/工作空间 | `src/desktop/app/project/new_project_dialog.py:77` | `NewProjectDialog` | 待映射（不等于不存在） |
| Ribbon/Backstage | `src/desktop/app/shell_navigation_provider.py:52` | `ShellNavigationProvider` | gis.ref-view.g1-a1|gis.ref-view.g1-a2|gis.ref-view.g1-a3|gis.ref-view.g1-a4|gis.ref-view.g1-a5|gis.ref-view.g1-a6|gis.ref-administration.g1-a1|gis.ref-administration.g1-a2|gis.ref-administration.g1-a3|gis.ref-administration.g1-a4|gis.ref-administration.g1-a5 |
| 通用面板/表单 | `src/zeros/core4client/ui/commands/builtin_commands.py:11` | `$CommonCommandIds.SAVE` | 待映射（不等于不存在） |
| 目录/数据源 | `src/zeros/gis/catalog/actions/catalog_action_provider.py:18` | `CatalogActionProvider` | 待映射（不等于不存在） |
| 地图/图层/交互 | `src/zeros/gis/map/actions/basemap_actions.py:17` | `_BasemapLocalFileActionBase` | 待映射（不等于不存在） |
| 属性表/字段 | `src/zeros/gis/map/editor/attribute_panel/attribute_feature_panel_widget.py:123` | `AttributeFeaturePanelWidget` | 待映射（不等于不存在） |
| 空间编辑 | `src/zeros/gis/map/editor/actions/edit_action_provider.py:6` | `EditActionProvider` | 待映射（不等于不存在） |
| 符号/标注 | `src/zeros/gis/map/labeling/labeling_context_menu.py:167` | `LabelingContextAction` | 待映射（不等于不存在） |
| 工具箱/任务 | `src/desktop/app/background_jobs/background_job_statusbar_bridge.py:168` | `$UiTaskFocusRequestedEvent` | 待映射（不等于不存在） |
| 空间分析 | `src/zeros/gis/spatial_analysis/presentation/aggregate_field_editor.py:25` | `AnalysisExpressionInput` | 待映射（不等于不存在） |
| 质量检查 | `src/zeros/core4client/spatial_quality/plans/plan_requests.py:98` | `PlanPage` | 待映射（不等于不存在） |
| 制图与布局 | `src/zeros/gis/cartography/cartography_action_provider.py:31` | `PendingCartographyAction` | 待映射（不等于不存在） |
| 账户/权限/系统管理 | `src/server/app/api/routes/auth.py:54` | `/login` | 待映射（不等于不存在） |
| 消息/在线 | `src/zeros/gis/map/actions/online_service_actions.py:18` | `_OnlineServiceActionBase` | 待映射（不等于不存在） |
| 软件更新 | `src/desktop/app/update/update_dialog.py:18` | `UpdateDialog` | 待映射（不等于不存在） |
| 助手/终端/MCP | `src/zeros/core4client/assistant/assistant_panel_provider.py:22` | `AssistantPanelProvider` | 待映射（不等于不存在） |
| 插件/业务子系统 | `src/zeros/core4client/ui/workbench/subsystem_packaging_dialog.py:39` | `SubsystemPackagingDialog` | 待映射（不等于不存在） |
| 服务端API | `src/server/app/api/app.py:105` | `/health` | 待映射（不等于不存在） |

## 4. 重要产品缺口及迁移执行优先级
- **工程生命周期**：参考 `src/zeros/core4client/project/coordinator.py` 具备 open/create/save/save_as/close 等命令入口，项目打开还由 `src/desktop/app/project/project_open_service.py` 协调；目标 `web/map-documents-v07.js` 文件声明地图文档在内存中，尚未集成工程保存/重开的持久化流程。优先建立版本化schema和数据路径/CRS/图层样式/多地图标签的恢复契约。
- **非Ribbon功能**：搜索、右键菜单、停靠面板、后台任务、权限服务、消息/更新、工具箱、Python终端、助手、插件热加载在参考工程分散于多个模块，不能用既有295条目标GEP命令覆盖率衡量。
- **安全与只读**：源工程不可执行带写入操作，测试优先复制目标工程数据，设计项目文件保存必须限制输出路径/原子替换与失败回滚，绝不修改原始GDB。
- **UI原则**：保持现有ZEROGIS视觉，优先复用GWUI、Scheme B和双主题现有控件；禁止仿照源Qt界面。新Form需先遵守项目设计规则。

## 5. 仍未核验的源模块（AST命中为0，不等于无功能）
共 **100** 组；以下只列前30组，完整见 `P00_153模块域追踪_20261106.csv`。
- `plugins/subsystems/data_import`：逐一核对动作、动态注册、资源、配置和接口。
- `plugins/subsystems/space_editor`：逐一核对动作、动态注册、资源、配置和接口。
- `src/adapters/storage`：逐一核对动作、动态注册、资源、配置和接口。
- `src/agent_mcp`：逐一核对动作、动态注册、资源、配置和接口。
- `src/desktop/app/diagnostics`：逐一核对动作、动态注册、资源、配置和接口。
- `src/desktop/app/local_state`：逐一核对动作、动态注册、资源、配置和接口。
- `src/desktop/app/subsystem`：逐一核对动作、动态注册、资源、配置和接口。
- `src/domain`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/aspects`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/auditing`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/authorization`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/background_jobs`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/cached_unique_keys`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/collections`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/entity_history`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/event_bus`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/extensions`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/hotload`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/localization`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/logging`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/modules`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/notifications`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/object_mapping`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/plugins`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/runtime`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/state`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/threading`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/core/timing`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/gis/rendering`：逐一核对动作、动态注册、资源、配置和接口。
- `src/framework/sqlalchemy`：逐一核对动作、动态注册、资源、配置和接口。

## 6. 验收与下一步
- A00目前为**部分完成**：全域F0静态入口及参考索引已形成、可机器重算；仍欠逐项F1调用链、非代码资源/动态图形/运行时菜单登记、源目标真实业务对照。
- 已单独启动的Grok任务 `T-0043` 超时720秒、未提供合法交付，ZERO已记录REJECTED；此文档为本地确定性脚本产生，不冒充执行方结果。
- 下一最小批次应聚焦项目生命周期的 `ProjectCommandCoordinator` 与目标内存地图模块，先交付保存/重开契约和验证样本，再在隔离工作树开展代码实现。仍须独立测试和审查才能合入。
- 按全产品路线图推进：工程闭环→数据目录与地图→属性和符号→工具箱→分析质检→编辑→制图/业务子系统→系统服务/插件→全量同步。

### 可复现输出
- `P00_python_code静态入口候选_20261106.csv`：初始AST提取结果（F0）。
- `P00_功能映射初审.csv`：上面初审的多层静态身份映射（F0）。
- `P00_153模块域追踪_20261106.csv`：目录组的覆盖风险，不是功能完成率。
- 源工程未改；目标运行时代码和release未改；所有中间产物留在ZERO-Data。
