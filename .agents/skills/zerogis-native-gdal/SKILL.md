---
name: zerogis-native-gdal
description: Design, implement and test C++ GDAL/OGR processing and MapLibre MVT bridge in ZEROGIS using its own isolated GDAL. Use for GDB reading, native spatial operations, indexing, raster, projection, and performance changes.
---
# C++ GIS Core / GDAL 自有环境
位置：`native/src/gis_core.cpp`，`native/CMakeLists.txt`，`server/gis_core_client.py`，`server/gdal_runtime.py`。独立 `third_party/gdal`，禁止从 `C:\python_code\ztgeo_desktop` 继承PATH/PYTHONPATH/GDAL_DATA/PROJ_LIB/Qt DLL。

## 正确工作流程
1. 先读现有 C++ JSON-lines请求/响应及 Python Worker 进程管理；做版本化命令契约（请求ID、inputSchema、CRS、源FID、任务epoch、耗时/错误码），**不得修改现有命令的语义**。
2. C++处理GDB/OGR数据句柄必须有所有权和生命周期；不要跨线程共享 OGRDataset/OGRLayer，不要让一个旧视口占用所有GDAL资源。
3. GDB默认只读；只允许本工程自有GDAL。为新的写入输出指定新目标、临时文件原子提交与回滚，源路径禁止覆盖。
4. 严格处理：未定义CRS不猜测，明确reproject、轴序、度/米、NoData、无效几何、数据驱动坐标精度、polygon环绕方向、MVT tile extent/clip/buffer、稳定原始FID和去重。
5. 调度由 `GDAL_WORK` 管总4槽/viewport2槽；Native常驻独立进程池仅2个；取消旧epoch须传至真实子进程，防止后续任务饥饿。
6. CMake构建须显式指定 `GDAL_ROOT` 指向 ZEROGIS 自有库，检查 `native/build.ps1`；使用 ZERO-Data/work 下独立构建树，不覆盖正在运行的EXE。测试JSON-line协议、GDB真数据、冷/热缓存、并发/错误退出，保存耗时与内存。
7. 真实WPF地图与C++流输出验证要素数/空间范围/属性一致，不能以地图显示“好像正确”当证据。

## 审查
新增开源库先确认许可证+版本+Windows运行依赖+DPI/国产环境适配范围。新增C++命令若依赖新路由/后端任务，先评审安全与协议。