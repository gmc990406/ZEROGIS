---
name: zerogis-reference-reader
description: Reverse-engineer python_code Qt/PyQGIS feature behavior as read-only reference for independent ZEROGIS implementation. Use when tracing original Ribbon buttons, algorithms, widgets, or source dependencies.
---
# Python参考工程只读取证
入口：`C:\python_code\ztgeo_desktop\src`；已有对照 `docs/GEP_Ribbon_对照与迁移状态.md`。参考技术代码不许直接引入新项目。

## 查证顺序
1. 按 Ribbon 页签、命令名称、`referenceKey`、`source` 路径定位 `src/zeros/gis/`。常用方向：`map`、`spatial_analysis`、`spatial_quality`、`cartography`、`geodata`。命令显示名称不等于算法入口，须继续追信号/handler/业务服务。
2. 递归梳理调用链：界面按钮→参数dialog→逻辑service→PyQGIS/GDAL/几何API→结果图层/文件。明确异常/无结果/取消/进度/选择图层的行为。记录源路径+关键函数+证据片段，不大量复制原代码。
3. 列出算法合同：输入类型，CRS/投影，拓扑/几何容差，单位，NULL/无效几何/Multi/洞，输出Schema/字段类型和次序，排序，覆盖策略，原算法差异。
4. 查识别的外部依赖及许可证、平台限制；如果仅凭UI能推测而无真实实现证据，标记“源实现待确认”。
5. 将发现写入 ZERO-Data/work/<task>/SPEC.md，不在参考路径写任何文件、缓存、临时分析脚本、pytest/__pycache__。不运行有副作用的参考脚本或DB写入。

## 输出最小结构
参考文件/类/函数/信号链→默认值/校验→空间数学语义→输入输出→副作用→待确认→建议C++/GDAL实现边界。不得在新工程复制Qt widget。