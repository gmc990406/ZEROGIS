# GeoWorkspace Studio v0.5 — GIS 文件浏览器、CRS 与 Tool/Command 状态管理

日期：2026-11-02
主项目：C:\Users\Administrator\Desktop\test\Web+WebGIS+WPF+QGIS+MVVM+Python
参考项目：C:\python_code\ztgeo_desktop（只读）

## 根因与修复

1. 旧文件窗口只有扁平的驱动器按钮与列表。现有统一文件打开/新建/保存窗口已经重构为 1100px 双栏布局，左边目录树、设备盘符、项目目录快捷方式，右侧文件列表、格式、体积、面包屑、上级/前进/后退、按 Enter 路径导航。删除“前往”按钮。保持深色 UI Design System 风格。
2. 旧导入器限制 WGS84，原因是用字符串匹配 PRJ 且缺少重投影处理。地图展示仍以 EPSG:4326 为目标，但新增 GDAL 3.12 独立处理进程，OGR -t_srs EPSG:4326 转换受支持的源 CRS。真实检查 EPSG:3857 SHP 转换后经纬度约为 118.773、32.053。
3. 旧导入器只具备 JSON 与 pyshp。现在只读使用参考工程中的 GDAL/OGR 3.12.3 工具包，验证 GeoJSON、SHP、GPKG、OpenFileGDB、GeoTIFF 均能导入。GPKG/GDB 多层库有独立图层/表选择 UI。MDB 有 PGeo 只读驱动，但没有真实 MDB 样例验证 ODBC 链路，不宣称已完成 MDB 正式验收。可尝试 KML/GML/SQLite/TAB/DXF/CSV 等；支持情况由驱动及真实文件决定。
4. 旧地图内部同时存在 draw、measuring、mode 分散状态。现统一由 web/interaction-v05.js 控制唯一激活 Tool（平移/选择/识别/绘点线面/框选与拉框缩放/距离面积/标记）；Ribbon 切换后仍只允许一个 Tool 处于激活。工具完成会恢复平移。Command 不作为持续交互模式；弹窗和结果面板从打开至正式关闭时高亮，关闭后恢复。
5. 实测 GIS 交叉 bug：当 raster ImageOverlay 存在时，选择样式功能尝试调用不可用的 eachLayer，引发异常。已加类型检查并重新模拟矩形框选。

## 处理能力与限制

- GDAL CLI 路径：C:\python_code\ztgeo_desktop\downloads\release-1944-x64-gdal-3-12-mapserver-8-6。仅执行，源项目未修改。环境显式配置 PROJ_DATA、GDAL_DATA、PROJ_NETWORK=OFF；子进程以 argv 列表执行，不经 shell；超时及输出体积限制。
- GeoJSON/矢量重投影统一至 EPSG:4326，在 Web Leaflet 显示；来源 CRS 缺失或变换失败时拒绝猜测。
- TIFF 采用带参考范围的 PNG 浏览器预览叠加，并非专业栅格正射精确重投影；旋转、非线性和特殊影像仍有偏差。
- MDB 可能需要 Access/PGeo ODBC 配置，当前只验证到驱动存在；属性数据表不必有空间几何。
- 安全边界：仅已登录本机用户可读本地路径；文件创建/导出仅限项目 workspace，不能覆盖同名数据，POST 用 CSRF。
- 为保证浏览器响应，矢量转换限制3万要素/20MB输出，栅格预览限制5MB，任务超时。正式海量数据需要分块和异步引擎。

## 实测验收

- Python 自动化 18/18 通过，包括 EPSG3857→4326、GDB/GPKG多层读取、GeoTIFF预览、认证及数据源保护。
- 自造测试数据（全部在项目 workspace 下）：
  - 投影坐标测试宗地.shp：EPSG3857，2宗地
  - 多图层测试库.gpkg：Parcels 2面，ControlPoints 3点
  - 模拟文件地理数据库.gdb：Parcels 2面，ControlPoints 3点
  - 演示地理影像.tif：地理定位 RGB 测试影像
- 浏览器实际操作：GDB内部选择 ControlPoints 并导入3点；选择TIFF加载raster图层；6类Tool逐项切换，仅一个工具按钮aria-pressed=true；打开新建地图窗口Command高亮，关闭立即恢复；矩形框选同时存在栅格时正常选中4要素并退出工具。
- Node脚本语法检查与 WPF Release发布构建已完成。
- 原版备份 backups/v04_before_crs_tool_state。

## 后续事项

本阶段 GDAL 格式访问和 Tool/Command 状态管理已升级，但未将参考工程全部 PyQGIS 模块及高级空间分析迁移。MDB 实际数据验收、海量栅格分析、复杂 QGIS 样式与编辑事务下一阶段继续。GDAL 工具包依赖当前 C盘参考工程下载路径，其他机器需配置对应运行时。
