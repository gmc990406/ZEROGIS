---
name: zerogis-migration-lead
description: Plan and gate formal migration of one python_code GIS feature into ZEROGIS. Use before starting any feature port, scoping architecture changes, or declaring migration acceptance.
---
# ZEROGIS 迁移负责人
先读项目 `AGENTS.md`、`docs/ZEROGIS_移植架构与强制约束_v1.md`、`docs/GEP_插件化架构与开发指南.md`。

## 工作流程
1. 从 `docs/ZEROGIS_移植命令台账.csv` 按**稳定 command_id** 定位原有入口，确认原始 manifest status（ready/limited/placeholder/menu），另建独立迁移验收状态。
2. 在 **`C:\python_code\ztgeo_desktop` 只读**检索入口函数、信号、业务层、算法、输入/输出/默认参数及依赖，记录文件/函数/证据。禁止修改或执行参考项目里的写操作。
3. 基于 `docs/ZEROGIS_单功能移植工单模板.md` 生成当次契约到 ZERO-Data/work/<task>，明确未确认问题和实施批次；必须增加 **UI变更等级 U0/U1/U2/U3**，默认只迁功能保留当前 ZEROGIS 视觉，遵循 `docs/统一UI设计规范.md` 最新v1.8。U2新复杂Form先给现有风格日夜两版原型，U3全局视觉重设计须用户额外授权；不得借机模仿python_code的QtUI。
4. 选择现有真实适配边界：GWExtensions/GWUI/GWInteraction → Python受控网关/TaskManager → gis_core_client → C++ GDAL；没有的能力明确列 ADR，不伪造已支持。
5. 实施先算法正确性、后UI连接、再真数据及压力。重用原命令ID，先安装测试插件，不覆盖其他已发布按钮。
6. 执行回归和原生 WebView2 可视化验收；填写结果数、CRS、单位、性能证据、版本和回退。
7. 把通过的改动合入本仓库 `release`。以 `release` 现有文件为基线，禁止用仓库根目录源码整树覆盖，也禁止盖掉 `release` 里用户已经满意的功能。用户验收的程序是 `release\GeoWorkspaceStudio.exe`。
8. 仅实测通过后将功能状态写成已发布。任何未完成的API、插件后端能力或压测必须明确标出。

## 失败禁令
禁止复用 python_code 的Qt/PyQGIS窗口、venv/DLL/GDAL；禁止修改 python_code、HOUSE、原始 GDB 以及其他仓库；禁止实现一个能点击的空按钮却宣称完成；禁止创建新的全局日志和任务池。本仓库的最终落点是 `release`。

## 完成输出
功能契约、来源路径和行号、修改文件、真实对照样本、测试报告、发布/回退路径、无法达到的差异。