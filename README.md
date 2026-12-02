# ZEROGIS

ZEROGIS 是一个面向 Windows x64 的现代化桌面 GIS 工作站，采用 **.NET 9 WPF + WebView2** 桌面壳、**MapLibre GL JS / Leaflet** 高帧率交互地图前端、**Python 3.12** 本地后端服务，以及隔离运行的 **GDAL / QGIS C++** 原生空间处理核心。

## 快速开始

### 方式一：直接安装使用（推荐普通用户，零环境依赖）

前往本仓库 **[Releases](https://github.com/gmc990406/ZEROGIS/releases/latest)** 下载最新版单文件全离线安装程序 **`ZEROGIS-Setup-3.6.3-x64.exe`**：

- 内置完整程序、Python 3.12、GDAL 3.12、QGIS 3.44 及离线版 VC++ / WebView2 运行库。
- **无需联网、无需额外下载任何组件**，安装完成后直接双击桌面 `ZEROGIS` 快捷方式即可启动。
- 支持极简安装界面、同款极简卸载界面，以及后续版本的轻量**增量更新**。

### 方式二：克隆源码直接运行（开发者，内置核心运行依赖）

本仓库已直接内置运行所需的 **Python 3.12**、`GDAL / PROJ`、`QGIS 3.44 编辑引擎` 与原生 C++ 核心二进制（`native/bin/`），拉取代码后无需额外下载 Python 包或 GIS 运行库：

```powershell
git clone https://github.com/gmc990406/ZEROGIS.git
cd ZEROGIS
./start.ps1
```

（或直接双击根目录 `启动ZEROGIS.bat`；仅需本机已安装 [.NET 9 SDK](https://dotnet.microsoft.com/download/dotnet/9.0) 用于首次编译 WPF 桌面壳。）

> **可选 Oracle 数据库支持**：因 Oracle 客户端核心库 `oraociei19.dll`（195.7 MB）超过 GitHub 100 MB 单文件限制，已单独打包为 `oracle-instantclient-19.19-win64.zip` 放在 [Releases](https://github.com/gmc990406/ZEROGIS/releases/latest) 中。仅在需要连接 Oracle 数据库时下载并解压至 `runtime/oracle/` 即可；本地 FileGDB / GeoPackage / Shapefile / 空间编辑与分析均无需此文件。

## 仓库目录结构

| 目录 / 文件 | 说明 |
| --- | --- |
| `desktop/` | .NET 9 WPF + WebView2 桌面壳源码（含启动页、日夜主题同步、关闭保护） |
| `web/` | MapLibre / Leaflet 前端工作站、样式符号库、属性表、图层属性、数据创建/导出与捕捉引擎 |
| `server/` | Python 本地 GIS 后端服务、空间选择、属性检索、几何编辑与统一诊断日志中心 |
| `native/` | C++ GDAL 读核、编辑核心、属性 FID 检索与 QGIS/OpenFileGDB 补丁源码及预编译二进制（`native/bin/`） |
| `runtime/` | 内置嵌入式 Python 3.12.10 与 QGIS 3.44.15 独立编辑进程运行环境 |
| `third_party/gdal/` | 内置 GDAL 3.12.4 / PROJ / SQLite 运行库与 `proj.db` |
| `installer/` | 极简现代化 WPF 安装/卸载程序与去重压缩打包器 `ZeroPacker`（支持全量与增量更新） |
| `tools/` | 发布打包脚本（`build-release.ps1`、`build-installer.ps1`、`build-patch.ps1`） |
| `docs/` & `tests/` | 架构设计规范文档与自动化回归测试 |

## 开源许可

本项目代码采用 [MIT License](LICENSE) 开源。随仓库分发的第三方运行库（GDAL、PROJ、QGIS、MapLibre GL JS、Python 等）遵循各自原有的开源许可证，详见 `dependencies/licenses/`。