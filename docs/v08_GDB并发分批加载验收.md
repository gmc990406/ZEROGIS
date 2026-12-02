# GeoWorkspace Studio v0.8 — 大型 GDB 多线程分批加载验收

日期：2026-11-03
项目：C:\Users\Administrator\Desktop\test\Web+WebGIS+WPF+QGIS+MVVM+Python
真实样本：C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb（保持只读）

## 1. 根因
v0.7 将单次请求上限160～250条误当成地图总显示上限。前端得到第一页即替换图层，未继续分页。该保护本应只约束一次传输，不应阻止后续批次。

## 2. v0.8 新实现
- GDAL 图层元数据读取原始 fidColumnName，使用源 OBJECTID 作稳定递增游标。结合 -spat/-spat_srs 过滤地图范围、-where OBJECTID > 上次游标、-preserve_fid 实现连续分页，避免SQL OFFSET 重扫和全库GeoJSON转换。
- POST /api/fs/viewport 新增 after 游标、cursorSupported、nextCursor；依旧保持单次不超过250条的请求保护，前端每批200条。非法游标/注入被拒绝，沿用登录+CSRF认证。
- Python ThreadingHTTPServer 支持并发请求，使用 BoundedSemaphore 将同时执行的GDAL任务限制为4，防止无限起进程。
- web/viewport-v08.js：只查询可见视野，将其分成3×3共9块，优先地图中心区域，同时最多3个请求；各块前一批完成后继续请求下一批。跨区要素用稳定FID去重。
- 地图通过requestAnimationFrame每帧小批量追加，Leaflet图层改用Canvas渲染，避免一次性创建大量SVG路径。地图移动/缩放/切换文档立即使旧请求失效，取消未完成请求并丢弃旧视图缓存。
- 当前视图跨大数据图层最多绘制24,000条作为WebView2防卡顿保护，远高于原来的200条；达到保护上限时明确提示用户缩小地图范围继续分批，不会静默声称加载完毕。没有原生FID时通过子区域递归细分，若深度上限仍不足会告知可能不完整。
- 对超大单批结果，自动降低页大小重试。即使单个几何仍过大导致失败，也展示错误而不无声跳过。

## 3. 实际验证
- 用户样本GDB总大小约2.69GB，78个内部文件，含9个图层/表。先前元数据枚举约0.23秒，DBZD范围200条约0.61秒。
- 在 [118.1,33.8,118.6,34.1] 地理范围读取DBZD：单次取前600条 vs 通过OBJECTID连续读取三页各200条，源FID顺序完全一致；不重复、不遗漏这600条；三页游标409、970、1491。
- 真实接口回归包括分页、超过上限、非法游标、SQL注入、CSRF和未认证访问；真实GDB三块范围在三线程下并行读取成功。
- 浏览器隔离UI测试使用自行生成的3,600条WGS84测试点：发起27个分页调用，最大并发3，最终绘制3,600条且3,600个ID唯一、无遗漏；状态正确显示“当前视图可见范围加载完成”。
- 将地图移动到无数据的视野，系统重新加载结果0条；移回源视野，重新加载3,600条，不混入旧数据。Canvas图层在Select Tool下保持自定义GIS SVG鼠标指针。
- Python测试31/31通过，相关JS语法检查通过。
- ZERO浏览器禁止AI输入密码；本轮前端验证使用独立无凭据模拟站，真实GDB由Python与HTTP API测试验证，不虚称已在登录真实WPF账户后完成全链路鼠标验收。

## 4. 界限
当前做的是有进度反馈的源GDB只读多线程分页+Canvas逐步显示，不是生产矢量瓦片/LOD引擎，也不支持整个GDB一次性在浏览器上渲染、原生编辑提交或独立工程持久化。大几何可能触发8MiB响应保护。浏览器取消请求后，后端已启动的GDAL进程仍可能运行到本次查询完成；并发槽位限制可防止无限累积。部署其他电脑仍需安装GDAL运行时。用户GDB及C:\python_code参考工程均未写入。

## 5. 主要文件与使用
修改 server/gdal_bridge.py、server/gdal_stream.py、server/main.py、web/app.js、web/index.html、web/v07-experience.css、tests/test_service.py；
新增 web/viewport-v08.js；旧版v07模块留作参考但不加载。
备份位于 backups/v07_before_concurrent_viewport/。
桌面启动 release/GeoWorkspaceStudio.exe，本机网页 http://127.0.0.1:8770/。

打开工作站 → 地图 → 添加数据 → 选择真实GDB中的空间图层 → 地图定位后自动在当前视野内并行分批加载；状态栏显示已绘制条数。平移、缩放后旧视图任务取消，中心区域优先继续加载。到达24,000条保护上限则进一步放大地图。
