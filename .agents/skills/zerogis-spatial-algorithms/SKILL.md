---
name: zerogis-spatial-algorithms
description: Translate source GIS analysis, topology/quality, raster and editing semantics into independently testable ZEROGIS native algorithms. Use for spatial-analysis, quality-check, cartography calculations, and data repair features.
---
# 空间算法正确性优先
参考只读：`C:\python_code\ztgeo_desktop\src\zeros\gis\spatial_analysis`、`spatial_quality`、`cartography`，同时核对 `docs/GEP_Ribbon_对照与迁移状态.md` 的入口映射。

## 每个算法必须问清
1. 几何输入类型、有效性、Multi/Polygon holes、是否包含边界、叠加后维度变化；空间谓词是intersects、within还是contains，不能凭名称猜。
2. 原始CRS和输出CRS、轴序、投影单位、容差、平面或椭球距离/面积，是否允许不同CRS叠加。
3. 多图层顺序、分组与字段保留策略、空结果、NULL、FID稳定性、重复/不合法几何修复和失败回滚。
4. 栅格必须明确分辨率、extent、NoData、重采样、波段类型、投影、分区统计的像元包含规则；Cartography输出需确定分页/地图框CRS/比例尺正确性。
5. 质量检查需要列出“规则定义→异常实例→正确实例→可解释报告字段→复核/定位/导出”完整闭环，不能只有错误计数。

## 实施路径
把参考函数语义写成独立中立测试用例→选择自有GDAL/OGR或许可兼容几何库→实现Native流程→以实际期望要素/拓扑/坐标/字段比较验证→异常与取消→挂接GEP。只有用户授权且支持回滚时才允许真正编辑数据。

## 结果判据
输出字段/顺序/要素数、几何的拓扑等价性及数值误差均记录；差异超过真实业务确认阈值的场景标记未通过。不要用MapLibre视觉相似替代几何正确性。