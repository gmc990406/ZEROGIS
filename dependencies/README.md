# 构建、运行与离线安装依赖说明

所有二进制运行时、SDK 与离线系统运行库均统一存放在上级目录 `../依赖区/` 中。构建发包区与安装程序时，脚本会自动从 `../依赖区/` 引用所需组件。

## 依赖总览

| 类别 | 组件 | 版本 / 依据 | 依赖区位置 | 目标机是否需额外下载 |
| --- | --- | --- | --- | --- |
| 桌面壳 | .NET 9 Desktop (WPF) | SDK 9.0.304，Win-x64 自包含运行时 9.0.8 | `dotnet publish --self-contained` 自动打入 | 否（已自包含） |
| 浏览器内核 | Microsoft Edge WebView2 Runtime | NuGet SDK `1.0.4129.50` + Evergreen 离线安装包（x64） | `依赖区/redist/MicrosoftEdgeWebView2RuntimeInstallerX64.exe` | 否（安装程序离线静默检测安装） |
| C++ 运行库 | Microsoft Visual C++ 2015–2022 Redistributable (x64) | 微软官方最新 x64 离线包（供 GDAL/QGIS/Python/C++ 核心使用） | `依赖区/redist/vc_redist.x64.exe` | 否（安装程序离线静默检测安装） |
| 前端地图 | MapLibre GL JS、Leaflet、Terra Draw | MapLibre 5.24.0 等 vendored 静态资源 | `上传区/web/vendor/` | 否（已内置） |
| 本地后端 | Python 3.12 嵌入式运行环境 | Python 3.12.10，依赖见 [python-win-x64.txt](python-win-x64.txt) | `依赖区/runtime/python/` | 否（已随包内置） |
| 原生读核/检索 | GIS Core & AttributeFids | C++ 编译产物（含最新 `gw_attribute_fids.exe` 与各版本 `geoworkspace_gis_core.exe`） | `依赖区/native/bin/` | 否（已随包内置） |
| 空间数据引擎 | GDAL / PROJ / SQLite | GDAL 3.12.4 运行时 + `proj.db` | `依赖区/third_party/gdal/` | 否（已随包内置） |
| QGIS 编辑链路 | QGIS 3.44.15 / Qt 5.15.13 / OpenFileGDB 补丁 | 含 `qgis-edit`、`qgis-edit-filegdb-v2`、`qgis-edit-index-scan` | `依赖区/runtime/qgis-edit*` | 否（已随包内置） |
| Oracle 客户端 | Oracle Instant Client | 19.19（配合随包 `oracledb`） | `依赖区/runtime/oracle/` | 否（已随包内置） |
| C++ 编译 SDK | GDAL SDK & OSGeo4W SDK & GDAL 3.13.3 源码 | 仅重新编译 C++ 原生核心与 OpenFileGDB 补丁时使用 | `依赖区/gdal-sdk/`、`依赖区/osgeo4w-sdk/`、`依赖区/gdal-3.13.3.tar.gz` | 否（仅开发编译用） |
| 可选外部库 | SQL Server ODBC / ArcGIS Pro | 仅连接外部 SQL Server 或启用 ArcGIS Pro 联动时需要 | 按实际业务环境配置 | 仅对应可选扩展需要 |

## 锁定文件与许可证

- [osgeo4w-sdk-lock.json](osgeo4w-sdk-lock.json)：记录 OSGeo4W 上游包路径、版本与 SHA-256。
- [python-win-x64.txt](python-win-x64.txt)：记录内置 Python 3.12.10 环境的包依赖清单。
- `dependencies/licenses/`：收录随包分发的第三方开源许可证文本。

## 单独编译原生组件

- **GIS Core 与 AttributeFids**：使用 `native/build.ps1`，将 `-GdalSdk` 指向 `../依赖区/gdal-sdk`，编译属性 FID 检索器加 `-Target gw_attribute_fids`。
- **QGIS 编辑子进程**：以 `native/src/QgisEdit` 为 CMake 源目录，选用 Visual Studio 2022 x64，`-DQGIS_SDK_ROOT` 指向 `../依赖区/osgeo4w-sdk`。
- **OpenFileGDB 补丁驱动**：使用 `native/src/OpenFileGdbIndex/build.ps1`，`-UpstreamArchive` 指向 `../依赖区/gdal-3.13.3.tar.gz`，`-GdalSdk` 指向 `../依赖区/osgeo4w-sdk`。
- **中文安装路径兼容**：后端 `server/gdal_bridge.py` 已内置 Windows 8.3 短路径与 ASCII 镜像回退机制，软件可安装于任意中文或英文路径。
