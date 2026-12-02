# GeoWorkspace Studio v0.7 — 大型 GDB、持续选择、专用光标、多地图文档

日期：2026-11-03
项目：C:\Users\Administrator\Desktop\test\Web+WebGIS+WPF+QGIS+MVVM+Python
参考源码：C:\python_code\ztgeo_desktop（只读）
用户真实样例：C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb（只读）

## 大型 GDB 的根因和处理方法

源 GDB 共有78个内部文件，约2,691,230,226字节，9个图层/表。旧方案以一次 ogr2ogr 全量导出 GeoJSON 为前提，限制30,000要素/20MB/65秒，实际因大数据传输和同步渲染而阻塞或失败。

本机测试：
- ogrinfo 使用 -nocount -noextent 列举9个图层约0.23秒，不扫描所有要素。
- DBZD 图层经 WGS84 地图范围查询前200条约0.61秒，响应约242,615字节；此数字仅是本机该文件的测试结果。
- 新增 server/gdal_stream.py：对于大型GDB建立只读引用，首先只取12条预览；对当前地图范围每次最多250条，前端默认160条；8MB响应体限制，35秒单次查询上限；可防止整个GDB一次传入浏览器。
- 新增 web/viewport-v07.js：地图移动/缩放防抖320ms，按可见范围向 /api/fs/viewport 查询，用 AbortController 取消失效任务；状态栏提示加载进度或范围内仍可能有更多要素。
- GDAL ogr2ogr 使用 -preserve_fid 保持源要素ID稳定，避免新视图中的高亮选择错位。真实GDB测试预览12/12唯一、范围80/80唯一，重合要素ID一致。
- 原始GDB不复制、不写入、不修改；全部转换结果限于内存/HTTP。
- 对无几何的GDB表提供最多40条属性预览，不渲染到空间画布。

## GIS Tool交互

- 选择Tool保持激活，点击要素不切平移，点地图空白也不切平移。Shift追加、Ctrl切换、Alt移除，拖拽框选。
- 选择方式Command支持重新选择、追加、切换、移除。多边形选择Tool通过多点和双击确认，使用现有Shapely空间几何运算。
- 识别、测量、标记、绘点线面等工具可连续使用，除非用户主动切换或Esc取消；只有明确的完成绘制命令才回平移。
- v07-experience.css内置13种原创SVG专业鼠标指针：平移手、选择箭头、多边形、框选、识别、点、线、面、距离、面积、标记、框放大、框缩小。

## 多地图文档

- map-documents-v07.js：新建地图在地图文档栏新增标签，不再清空已有地图。
- 当前运行会话中每张地图分别保存图层、可视 Leaflet 对象、视角、草稿、选择、质检状态。点击标签切换，支持关闭；至少保留一个空地图；当前上限16个。
- 切换时取消旧数据视图查询，旧图层从当前 Leaflet 画布卸载，恢复目标图层和选择状态。已修复“初始地图标签重复”问题。
- 目前尚未实现关闭程序后恢复的持久化工程文件，不等于原生 QGZ。

## 文件多选

- 自定义本地文件浏览器支持 Ctrl 多选、Shift 范围选择。
- GDB/GPKG 的内部图层/表选择框支持 Ctrl/Shift 多选，再依次读取所选层。非空间表不显示为地图要素。
- 不是原生大数据后台全量导入任务；当前优先保证响应和有限渲染。

## 验证与限制

- Python自动化27/27通过，覆盖真实大型GDB预览、bbox范围查询及限额、稳定ID、非空间表、鉴权与CSRF。
- 隔离UI浏览器中真实点击新建第二张地图；切换前后保留第一张图层及选择；实际点击要素选择后Tool仍为Select且高亮；模拟矩形拖动选中两个宗地；实际文件Ctrl多选、GDB内部Ctrl多选；CSS计算样式是data:image/svg+xml专用指针。
- ZERO浏览器拒绝AI填写密码框，本轮无法以真实账号进行完整浏览器登录验收，因此前端使用无需密码的隔离测试页面，后端与真实GDB由本地Python/API独立测试；不虚称已完成正式账号全链路模拟。
- 数据库全部保持只读。大数据按可见范围有限取样：极密集范围可能只显示160个要素，需要放大，后续应引入矢量瓦片/空间索引/服务端属性分页。个别非常复杂的几何可能达到8MB响应保护上限。
- 依赖只读调用C:\python_code参考目录内现成GDAL二进制；部署到其他电脑需要独立配置GDAL运行时。暂未实现专业大数据编辑、持久化工程和整库事务。
- 本次备份：backups/v06_before_large_data_and_documents/

## 文件

新增 server/gdal_stream.py、web/map-documents-v07.js、web/viewport-v07.js、web/v07-experience.css；
修改 server/gdal_bridge.py、server/local_files.py、server/main.py、web/app.js、web/ui-system.js、web/interaction-v05.js、web/file-browser-v05.js、web/index.html、tests/test_service.py。
发布入口 release/GeoWorkspaceStudio.exe，本机浏览器入口 http://127.0.0.1:8770/。
