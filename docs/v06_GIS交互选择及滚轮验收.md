# GeoWorkspace Studio v0.6 — GIS 鼠标操作及选择体系专项验收

日期：2026-11-02
工作工程：C:\Users\Administrator\Desktop\test\Web+WebGIS+WPF+QGIS+MVVM+Python
只读参考：C:\python_code\ztgeo_desktop

## 根因与修复

1. Ribbon 被 app.js 给每个分组首按钮默认添加 featured 类而显得高亮。已移除此渲染逻辑及增加样式兜底。当前蓝色高亮只代表 Tool 被激活，Command 的业务弹窗打开期间使用独立高亮，实际关闭便恢复。
2. Map 每个 Feature 以前无条件绑定 Leaflet Popup；Feature click 总是执行 select，并自动展开右面板、缩放至选中要素。现在 Pan 仅导航，不产生 GIS 选择或属性 Popup；Select 点击才高亮矢量要素、不弹 Popup；Identify 点击才生成 Popup，并在识别完成后回到 Pan。
3. 列表的鼠标左键拖动过去会选中网页文字。已新增全局 GIS 列表行为控制：属性表支持单击选行、Ctrl 切换、Shift 范围选行、按住鼠标拖过多行批量选择，并同步高亮地图；图层目录树支持相同的多选/拖选。文本选区被阻止，不影响复选框和图层缩放入口。
4. 文件浏览器左右滚轮失效是布局高度和滚轮路由问题。统一文件窗口现在各自可滚动，设置真实 flex 高度、overflow 和 wheel 事件路由，左侧目录树和右侧文件清单独立滚动。
5. 选择、识别、绘点线面、面积与距离测量、地图标记、拉框工具完成后都通过同一个状态机退回默认 Pan，清理旧工具交互状态。新建或重新加载演示数据同时清理旧选择状态。
6. 对照参考工程的按属性、按位置选择流程，新增真正的属性选择字段/比较运算符/4种集合合并模式；按位置选择被纠正为 Command，调用 Python Shapely/GEOS 真实几何相交、包含、被包含、接触、重叠、相离判断。额外支持重新选择、追加、移除、过滤。

## 真实交互与回归

- ZERO 独立浏览器鼠标实际点击：Pan 点图形时选中0、Popup0；Select 点图形后选中1、黄色SVG高亮1、Popup0且自动回Pan；Identify 点图形才出现属性 Popup1 并自动回Pan。
- Ribbon 任意图层工具条不再默认高亮每组首按钮，默认只有 Pan 是激活 Tool。
- 属性表鼠标单击选择 parcel-1，表格行和地图高亮。坐标精确 PointerEvent 模拟由第一行拖到第三行，选中 parcel-1、parcel-2、parcel-3，浏览器文本选区为空。
- 图层目录由第一行拖到第三行，选中3个图层，文本选区为空。
- 80个临时目录在 ZERO-Data/task/temp 中模拟文件窗口滚轮：左树 scrollTop 0→360，右列表 0→420。测试样例用完清理。
- Shapely 空间选择：目标建筑物24条、参考权籍宗地12条，选择相交得到24个高亮要素。空间关系命令打开后高亮、关闭后恢复。
- Marker、距离、面积、绘点的完成均恢复 Pan；先前的矩形框选也已复验。
- Python 自动化21/21通过，所有相关 JS 语法检查通过。基于 .NET 9 的 WPF WebView2 发布成功。

## 技术边界

选择功能仍未完整覆盖原生 QGIS 所有 SQL、拓扑谓词组合及超大数据查询；空间选择交互限制为每层最多1000要素和10万次比较。用户要求的模拟人工拖选本轮采用浏览器坐标 PointerEvent 验收；ZERO UIA 当前缺少系统级拖动动作，不能虚称已完成物理鼠标全覆盖。
备份：backups/v05_before_interaction_overhaul。
新增：web/gis-row-interactions-v06.js、web/gis-interactions-v06.css、server/spatial_selection.py。
