---
id: gw-gis-engine
name: 空间数据引擎与坐标系实务规范
category: GIS引擎
version: 1.0.0
description: GDAL/OGR、PyQGIS、MapLibre、CGCS2000 (EPSG:4528/4490) 与 Oracle ArcSDE/达梦/PostGIS 空间入库最佳实践。
triggers: [gis, gdal, ogr, gdb, shp, gpkg, 坐标系, 4528, cgcs2000, arcsde, oracle, 入库, 拓扑]
---

# 空间数据引擎与坐标系实务规范

1. **空间数据读取**：优先通过 `ctx.gdal_env()` 调用内置 GDAL/OGR，严格校验图层几何类型与空几何。
2. **CGCS2000 与高斯克吕格投影**：
   - 3 度带常用 `EPSG:4528`（120E 中央经线，如江苏泰州地区），读库与写库前必须核对 SRID 一致性，避免经纬度与平面米混用。
3. **企业级空间库写入**：
   - Oracle ArcSDE 需使用 `oracledb` Thick Mode（指向 `ctx.oracle_client_dir`）并按 `SDE.ST_GEOMETRY` 规范写入，事务提交前完成历史归档与字段映射校验。
   - 国产化数据库优先选用 `dmPython`（达梦）、`psycopg2-binary`（人大金仓/PostGIS）等开源/国产合规驱动。
