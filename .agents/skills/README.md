# ZEROGIS 项目级 Skills
这些技能均基于本工程实际代码契约**本地编写**，不是从 python_code 复制的插件，不含下载的二进制或全局技能修改。部署目录：`.agents/skills/<skill>/SKILL.md`。

| Skill | 适用任务 |
|---|---|
| zerogis-migration-lead | 每次移植开始，梳理需求/边界/验收 |
| zerogis-reference-reader | 只读梳理python_code算法、信号及调用路径 |
| zerogis-gep-plugin | 插件manifest、Ribbon和命令生命周期 |
| zerogis-native-gdal | GDAL/OGR C++、GDB、MVT与Native协议 |
| zerogis-wpf-ui | WPF/WebView2界面/交互与日夜主题 |
| zerogis-spatial-algorithms | 分析、质检、栅格/拓扑算法语义 |
| zerogis-performance-qa | 大数据、正确性、取消、回归和发布 |

**启动顺序：** 阅读根目录 `AGENTS.md` 与 `docs/ZEROGIS_移植架构与强制约束_v1.md`，然后按本次任务选择上述一个或多个SKILL.md。一个Skills不是程序插件，不会改变GEP注册表或生产功能。必须为每个实施功能建立 `docs/ZEROGIS_单功能移植工单模板.md` 格式的任务记录。

**快速检查：** `python -B tools/verify_migration_governance.py`（纯只读验证）。功能命令台账：`docs/ZEROGIS_移植命令台账.csv`。

**重要：** 上游 `C:\python_code\ztgeo_desktop` 只读、独立环境；所有执行期工作产物进入 ZERO-Data。正式改动的最终落点是本仓库 `release`，以 `Agents.md` 的 Release 铁律为准。
