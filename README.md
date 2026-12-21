# ZEROGIS Windows 桌面工作站（上传版）

ZEROGIS 是一个面向 Windows x64 的桌面 GIS 工作站，采用 **.NET 9 WPF + WebView2** 桌面壳、**MapLibre GL JS / Leaflet** 交互地图前端、**Python 3.12** 本地后端服务，以及隔离运行的 **GDAL / QGIS C++** 高性能空间处理进程架构。桌面入口程序为 `GeoWorkspaceStudio.exe`。

## 快速开始（直接下载 / 克隆即运行）

### 方式一：终端用户直接下载成品（无需任何开发环境）
前往 [GitHub Releases](https://github.com/gmc990406/ZEROGIS/releases) 下载最新版：
- **ZEROGIS-Setup-3.8.0-x64.exe**：Windows x64 全量离线安装包，双击安装即可使用（内置 .NET 9 / Python 3.12 / GDAL / QGIS / VC++ / WebView2）。
- **ZEROGIS-Portable-3.8.0-x64.zip**：免安装绿色版，解压后直接双击 GeoWorkspaceStudio.exe 启动。
- **ZEROGIS-Patch-3.7.0-to-3.8.0-x64.exe**：已安装旧版 3.7.0 的轻量增量升级包。

### 方式二：开发者克隆仓库一键运行（自动补齐运行时）
`powershell
git clone https://github.com/gmc990406/ZEROGIS.git
cd ZEROGIS
# 双击 启动ZEROGIS.bat，或运行：
./setup-and-run.ps1
`
脚本会自动检测缺失的运行时，从 GitHub Release 拉取并解压 ZEROGIS-Dev-Runtime-3.8.0-x64.zip（均已加入 .gitignore，不污染 Git 状态），同步最新源码后直接启动工作站。如网络受限，可手工下载该压缩包后执行 ./setup-and-run.ps1 -LocalZip <本地路径>。

## 三区协作目录结构（ZERODesktop）

- `上传区/`：完整源码、文档、测试、构建脚本与依赖说明清单（本目录，可直接用于源码归档或上传仓库）。
- `依赖区/`：所有构建 SDK、原生二进制、内置运行时（Python / QGIS / GDAL / Oracle）与目标机离线系统运行库（VC++ 2015–2022 Redistributable、WebView2 Runtime Standalone Installer）。
- `发包区/`：由 `上传区` + `依赖区` 自动组合生成的最新绿色发布目录 `release/` 及独立离线安装程序 `.exe`。

## 本目录结构

| 目录 / 文件 | 说明 |
| --- | --- |
| `desktop/` | .NET 9 WPF + WebView2 桌面壳源码（含启动页 `SplashWindow`、日夜主题同步与关闭保护） |
| `web/` | MapLibre 前端工作站界面、样式符号库、属性表工具、图层属性、数据创建/导出、捕捉引擎、右侧扩展面板与扩展模块 |
| `server/` | Python 本地 HTTP/GIS 服务、空间选择、属性检索、图层属性/菜单、几何编辑、数据创建与导出、统一诊断与日志中心 |
| `native/` | C++ GDAL 读核、编辑核心（`EditCoreV3` / `FileGdbLayerDelta` / `SDE1`）、属性 FID 检索与 QGIS/OpenFileGDB 补丁源码 |
| `installer/` | 现代化 WPF 独立安装程序与卸载程序源码（封装为单文件离线 `.exe`） |
| `dependencies/` | 第三方依赖锁定清单、Python 依赖表、离线系统运行库说明与开源许可证声明 |
| `tools/` | 发布打包脚本（`build-release.ps1`）、安装程序封装脚本（`build-installer.ps1`）与治理校验脚本 |
| `docs/` | 架构、高帧率规范、UI 设计规范、属性表与编辑模块完整文档 |
| `tests/` | Python / 浏览器自动化回归测试用例 |
| `.agents/` & `AGENTS.md` | 项目协作规范与模块开发技能清单 |

## 环境与依赖说明

- **目标用户电脑（使用离线安装 `.exe`）**：Windows 10 / 11 x64，**无需提前安装任何运行环境或联网下载**。安装包已内置 .NET 9 自包含运行时、Python 3.12 运行时、GDAL/PROJ/QGIS/Oracle 运行库，并在安装时自动离线检测安装 VC++ 2015–2022 x64 运行库与 Microsoft Edge WebView2 Runtime。
- **开发者本机构建环境**：
  - Windows 10 / 11 x64
  - .NET SDK 9.0（见 `global.json`）
  - 依赖区完整文件（见 [依赖说明](dependencies/README.md)）
  - 如需重新编译 C++ 原生核心：Visual Studio 2022（C++ 桌面开发）及 `依赖区/gdal-sdk`、`依赖区/osgeo4w-sdk`

## 一键构建发包区与离线安装程序

在 `上传区` 根目录打开 PowerShell：

```powershell
# 1. 通过 上传区 + 依赖区 更新 发包区/release 到最新版本
./tools/build-release.ps1 -DependenciesRoot ../依赖区 -PackageRoot ../发包区 -OutputName release -Force

# 2. 将 发包区/release 与 依赖区/redist 封装为带现代安装界面的单文件离线安装程序
./tools/build-installer.ps1 -ReleaseDir ../发包区/release -RedistDir ../依赖区/redist -OutputDir ../发包区
```

## 开源许可

本项目代码采用 [MIT License](LICENSE) 开源。随包分发的第三方运行时与库（GDAL、PROJ、QGIS、MapLibre GL JS、Python 等）遵循各自原有的开源许可证，详见 `dependencies/licenses/`。
