# GeoWorkspace Studio v2 · MapLibre + C++ GIS Core 预研验收

日期：2026-11-04
ZERO 任务：4a7f8853df99
工程：C:\Users\Administrator\Desktop\test\Web+WebGIS+WPF+QGIS+MVVM+Python

## 1. 技术边界

现有 Windows WPF + WebView2、Ribbon、图层树、属性表、原 Leaflet 地图保持不变；新增独立 MapLibre GL JS + MVT + Terra Draw 研究页，并逐步让 C++/GDAL GIS Core 接管原 Python/GDAL 的高频数据读取工作。此阶段是可运行预研，不代表全面迁移完成。

C:\python_code\ztgeo_desktop 严格只读，只用作架构参考；没有修改其代码、没有复制或调用其中的 GDAL/QGIS 运行依赖。GeoWorkspace 所需依赖独立安装在 third_party/gdal；编译中间文件放在 ZERO-Data，地图/任务/浏览器缓存按 ZERO 统一管理。源码中旧 gdal_bridge.py 的外部 GDAL 路径已调整为自身依赖。原 GDB 同样只读，没有修改。

## 2. 已落地模块

- native/src/gis_core.cpp：C++17/GDAL3.12.4，源图层清单、FID 查询、MVT 编码、空间变换、源数据集连接、只读空间包络侧车索引、分布概览。
- native/CMakeLists.txt、native/build.ps1：VS2022/CMake，短盘符中间构建目录在 ZERO-Data 内，项目自有 GDAL 头文件、导入库及 DLL。
- native/bin/geoworkspace_gis_core.exe：已存在的原生 Release 产物 153,088 字节，SHA256 前 12 位 5DEC09C8C3FB。
- server/gis_core_client.py：两个独立工作进程、超时/取消、索引状态、MVT 缓存、会话权限、原始 FID 回源查询。
- server/main.py + task_runtime.py：既有 HTTP 登录/CSRF/统一后台任务中心承载原生 GIS V2 接口与索引进度。
- web/maplibre-lab.html/css/js：独立 WebGL 地图、图层清单、点选属性、日夜模式、临时绘制；可从原界面开始菜单 WebGL 地图预研进入，能返回原 Leaflet。
- web/vendor/maplibre-gl.js/css：MapLibre GL JS 5.24.0，BSD-3-Clause，本地运行不依赖 CDN。
- web/vendor/terra-draw.bundle.js：Terra Draw 1.39.0 + MapLibre adapter 1.5.0，两者 MIT，本地打包。
- third_party/web-npm-package.json、third_party/web-npm-package-lock.json：锁定 NPM 版本。第三方依赖的完整许可证与版权通知仍需发行前单独收集、审查。
- tests/test_gis_v2_core.py：已添加进程环境依赖隔离回归，共 11 项测试。

## 3. 已核实的实际结果

- WPF Debug 工程编译 0 个错误、0 个警告；Windows 原生 EXE 能实际启动并显示日间登录界面。测试 WPF 窗口已关闭。因本地 UI 工具不操作密码框，WPF 内登录后 WebGL 全流程未作通过宣称。
- C++ GIS Core 正常启动，自主调用 GeoWorkspace 专属 GDAL 3.12.4；测试 GPKG 返回 Parcels 2 条、ControlPoints 3 条，生成有效 MVT，FID=1 还原完整 Polygon 与属性。
- 真实 202607160002.gdb：CBJYQZD 共有 1,000,000 条源记录，已建只读空间索引 262,100 条含几何记录，侧车 .gwi 10,484,024 字节，FID 范围 1–1,000,000；部分源 FID 为真实空几何。该核验覆盖了索引文件和抽样，没有全量逐记录对照，因此仍需进一步严格核验空间完整性。
- 在现有索引上，CBJYQZD z=14 瓦片 48 条原始要素、1,149 字节、约 113ms；z=11 概览代表 47,253 个空间要素、15,717 字节、约 409ms。原先无索引同类瓦片曾超时 32 秒，但两组不是严格相同环境 A/B，不能推导固定加速倍率。
- ZERO 独立浏览器实际渲染 WebGL2：CBJYQZD z≈9.2 概览查询 468 个画面图形，z=14 时查询 5,761 条渲染记录（包括填充/边界重复），回源要素 FID=872352 取回 19 个属性字段及完整 MultiPolygon，HTTP 200，浏览器 GIS 错误计数 0。
- Terra Draw 适配器初始化成功，当前仅临时绘制草稿，不修改原始 GDB。
- 恢复中断后：原 ZIP 下载已结束，原 ZERO 百万级索引 job 句柄因服务重启而失效，但持久化索引文件存在；8811 本地 Python 服务实际仍在监听。重新核验原生集成测试 11/11 OK、JS 语法通过，WPF 编译通过。
- 新增子进程环境隔离：C++ 和旧 GDAL CLI 的 PATH / PYTHONPATH / QGIS_PREFIX_PATH 会过滤继承的 python_code 路径；已运行的 Python 进程需要正常重启才能加载这项新逻辑。

## 4. 未完成与真实限制

1. JTTDSYQZD 74,741 记录没有快速空间过滤且尚无侧车索引；必须由现有统一 GIS 任务中心按需建立，不应无目的地重新全表扫描。
2. 百万级 GDB 的 262,100 条空间包络需要补充完整扫描计数、空几何计数以及差异校验，才能认定索引绝对完整。
3. 大型图层 z<12 使用不同语义的密度概览，不是全部真实宗地边界；z>=12 以真实 FID 对应精细几何，业务计算必须回源。
4. 复杂图层单瓦片超过 8 MiB 时明确失败，不能静默丢失数据；未来需要瓦片切分/简化策略和容量诊断。
5. 尚未经过连续 1–2 小时的多图层 GPU、内存与交互完整压力测试，不能宣称绝对不卡。
6. MapLibre 尚未替换全部 Leaflet 业务工具，地图文档/编辑事务/专业 GIS 功能仍待后续按阶段迁移。
7. 未完成正式安装器、全套许可证核查、国产 CPU/GPU 兼容验收；本阶段没有商业 GIS 软件授权费用，但第三方 OSS 的分发义务仍需审核。

## 5. 构建与运行、回退

开发环境可使用 PowerShell 执行 native/build.ps1；脚本要求 ZERO_DATA_ROOT 或自行指定 ZERO-Data 内 BuildRoot，构建依赖为本工程 third_party/gdal，不调用其他项目的 GDAL。

现有 Python HTTP 入口和 WPF 原启动流程保留。登录后可访问 /maplibre-lab.html；首次打开缺少空间索引的图层按界面提示通过统一任务中心建立只读索引，数据源 GDB 原样保持。

任何问题通过页面“返回现有工作站”即回退旧 Leaflet；C++ GIS Core 宕机不应阻断 WPF 主窗口或原 Leaflet 的工作。全部工作只针对本工程，C:\python_code 中的源码、依赖、业务数据均未修改。

## 6. 第三方组件许可信息

MapLibre GL JS 5.24.0：BSD-3-Clause；Terra Draw 1.39.0：MIT；Terra Draw MapLibre adapter 1.5.0：MIT；GDAL 3.12.4 核心许可证偏宽松，但 GISInternals 整合包附带的第三方动态库、PROJ/GEOS 等应分别审核许可证及运行时再分发义务。VS Community 使用资格亦按微软自身条款确定。本项目目前是内部免费开源技术预研，不等同于正式发行的许可证验收完成。

## 7. 断线续接后的最终检查（12:30 左右）

- ZERO 任务 4a7f8853df99 中断后仍存在；原 480b... 百万索引后台 job 句柄因服务重启不可查询。没有重建已存在的 262,100 条索引。
- 全套 Python 回归 Ran 85 tests in 18.293s, OK；单独原生集成 11/11 OK；MapLibre JS 语法通过；WPF 构建 0 警告、0 错误。
- 已实际启动 WPF 原生窗口并截图核查 WebView2 白色登录页；测试窗口已关闭。已存在的端口 8770、8811 HTTP 监听没有被强制停止；若要加载新的子进程环境隔离修复，需要正常重启其 Python 服务进程。
- 浏览器研究页的 CBJYQZD zoom=14 可查询真实 FID 872352 的 19 字段/完整 MultiPolygon；Terra Draw Point 草稿模式和返回 Navigation 模式均正常，地图错误计数为零。
- 构建脚本可自动选择空闲短盘符，已经有其他任务映射的 Y: 不会被覆盖；只生成/修改本项目源码和 ZERO-Data 工作缓存，绝不触及 python_code。
- 仍需补齐 1–2 小时性能压力、原始空间数据逐条完整性、JTTDSYQZD 一次性索引准备和正式发行许可证审核。这些不属于本次“独立预研可用”验收结论。
