---
id: gw-oss-compliance
name: 第三方依赖开源与国产化合规审查规范
category: 合规安全
version: 1.0.0
description: 插件引入第三方 Python 依赖时的硬性开源协议、国产化/信创适配与隔离安装规范。
triggers: [依赖, pip, 开源, 协议, license, 国产化, 信创, 第三方, 合规]
---

# 第三方依赖开源与国产化合规审查规范

1. **开源协议白名单（硬性要求）**：
   - 仅允许宽松开源许可证：`MIT`、`Apache-2.0`、`BSD-2-Clause`、`BSD-3-Clause`、`ISC`、`MPL-2.0`、`PSF-2.0`、`MulanPSL-2.0`、`MulanPSL-1.0`。
   - 禁止引入闭源商业库或强传染性未授权组件。
2. **国产化与信创要求**：
   - 优先使用国内镜像源（清华 TUNA / 阿里云）或离线 wheelhouse，确保内网/断网环境可复现。
   - 数据库驱动优先兼容国产数据库（达梦 `dmPython`、人大金仓/PostGIS `psycopg2-binary`、OceanBase `pymysql`）。
3. **隔离安装与人工确认**：
   - 所有插件依赖必须通过 `gis_plugin_install_dep`（L2 人工审批门禁）隔离安装至 `plugins/<id>/.deps/`，严禁污染内核 Python 环境，并自动生成 `deps_audit.json` 留档。
