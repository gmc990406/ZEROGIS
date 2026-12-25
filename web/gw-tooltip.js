/* ZEROGIS Global Rich Tooltip System (Day/Night Theme Aware)
 * Replaces all native browser yellow title tooltips with unified desktop-grade rich cards.
 * Public API: window.GWTooltip.register(key, descOrObj), window.GWTooltip.hide()
 */
(() => {
  "use strict";

  const CATALOG = Object.create(null);

  const BUILTIN_TIPS = {
    // ── 地图页签 ──
    "粘贴": { desc: "将剪贴板中的要素或图层内容粘贴到当前激活的地图文档或目标编辑图层中。", shortcut: "Ctrl+V" },
    "选择性粘贴": { desc: "按指定目标图层与字段映射规则粘贴剪贴板要素，支持跨图层属性对齐。" },
    "剪切": { desc: "移除当前选中的要素并写入工作站剪贴板（需目标图层处于编辑状态）。", shortcut: "Ctrl+X" },
    "复制": { desc: "将当前选中的地图要素或图层条目复制到工作站剪贴板，便于跨图层复用。", shortcut: "Ctrl+C" },
    "复制路径": { desc: "复制所选图层对应本地数据源文件（GDB/GPKG/SHP/MDB/影像）的完整磁盘路径。" },
    "新建地图": { desc: "新建一个独立的地图文档标签页，保留现有地图与图层互不干扰。" },
    "添加数据": { desc: "从本机磁盘浏览并加载矢量、栅格、GDB、GPKG、Shapefile、GeoJSON 等空间数据，或连接数据库与在线地图服务。" },
    "本地浏览": { desc: "打开工作站内置文件浏览器，支持单选或多选本地矢量、栅格文件及 GDB/GPKG/MDB 子图层加载。" },
    "添加栅格数据": { desc: "加载 GeoTIFF、IMG、DEM 等本地栅格影像与高程数据，自动识别坐标系并按金字塔流畅渲染。" },
    "栅格数据": { desc: "加载本地 GeoTIFF、IMG 影像或 DEM 高程栅格数据，支持多波段渲染与金字塔加速。" },
    "添加影像": { desc: "加载本地正射影像、航片或卫星遥感影像文件（GeoTIFF / IMG / ECW）并叠加到当前地图。" },
    "添加 DEM": { desc: "加载数字高程模型（DEM）栅格文件，用于高程渲染、山体阴影与地形分析。" },
    "底图": { desc: "切换或管理当前地图文档的在线底图与参考底图服务，支持空白画布或标准瓦片底图。" },
    "数据库连接选择": { desc: "连接 Oracle ArcSDE、PostgreSQL/PostGIS 等企业级空间数据库，浏览并加载库内空间表与属性表。" },
    "地图服务": { desc: "接入外部在线地图服务（WMS / WMTS / XYZ / WFS），支持服务地址校验与自定义图层加载。" },
    "在线服务": { desc: "快速连接标准 OGC 及互联网瓦片底图服务（WMS、WMTS、XYZ、WFS），作为参考底图或业务图层叠加。" },
    "连接 WMS": { desc: "连接 OGC WMS 网络地图服务，按需动态请求服务端渲染影像。" },
    "连接 WMTS": { desc: "连接 OGC WMTS 瓦片地图服务，高速加载预切分金字塔瓦片底图。" },
    "连接 XYZ": { desc: "通过标准 {z}/{x}/{y} 瓦片 URL 模板接入天地图、影像或自定义在线瓦片底图。" },
    "连接 WFS": { desc: "连接 OGC WFS 矢量要素服务，直接获取可查询、可选择的在线矢量要素。" },
    "从路径添加数据": { desc: "直接输入或粘贴一个或多个本机绝对路径，批量将指定空间数据快速加载到当前地图。" },
    "XY 表转点": { desc: "读取 Excel、CSV 或属性表中的经纬度/投影坐标列，按指定源坐标系批量生成空间点图层。" },
    "新建": { desc: "在本机目录新建空的矢量数据文件或空间容器（GPKG / SHP / GDB / 要素数据集），支持自定义坐标系与属性字段。" },
    "GeoJson 文件": { desc: "快速选择并导入标准 .geojson / .json 矢量文件到当前地图文档。" },
    "SHP File": { desc: "快速选择并导入 ESRI Shapefile（.shp）矢量图层，自动识别 .prj 投影与编码。" },
    "VCT 文件": { desc: "读取国土空间规划标准矢量数据交换格式（.vct），解析要素类与空间参考并加载到地图。" },
    "平移": { desc: "持续交互导航工具：在地图画布上按住左键拖拽以平滑移动视口，滚轮缩放比例尺。" },
    "全图": { desc: "自动计算当前所有可见图层的联合外包范围，一键将地图缩放至全局完整视图。" },
    "上一视图": { desc: "回退到上一次平移或缩放前的地图视口范围，便于多区域来回对比。" },
    "下一视图": { desc: "前进到下一次历史地图视口范围（在执行「上一视图」后可用）。" },
    "放大": { desc: "按固定倍率放大当前地图视口，或在地图画布上拉框放大至指定局部区域。" },
    "框放大": { desc: "在地图画布上按住并拖拽矩形框，将视口精准放大至框选的局部区域。" },
    "框缩小": { desc: "在地图画布上按住并拖拽矩形框，以当前区域为中心按比例缩小地图视口。" },
    "缩小": { desc: "按固定倍率缩小当前地图视口，查看更多周边空间上下文。" },
    "缩放至所选要素": { desc: "根据当前地图选中的全部要素外包框，自动居中并缩放至最佳浏览视野。" },
    "定位到": { desc: "输入经纬度或投影坐标（支持十进制度/度分秒），瞬间将地图居中定位并闪烁标记点。" },
    "缩放": { desc: "输入目标比例尺分母（如 1:500、1:2000、1:10000），精准切换当前地图显示比例尺。" },
    "书签": { desc: "保存和管理常用地图视口位置，一键在不同重点片区或地块之间快速跳转。" },
    "新建书签": { desc: "将当前地图中心点与缩放级别保存为命名空间书签。" },
    "管理书签": { desc: "查看、重命名、跳转或删除当前工程中已保存的空间书签列表。" },
    "要素识别": { desc: "点击地图上的空间要素，在弹窗中查看其完整属性字段、几何类型与所在图层信息。" },
    "识别": { desc: "点击地图上的空间要素，在浮动识别窗口中查看其完整属性字段、几何类型与所在图层信息。" },
    "标记": { desc: "在地图画布上点击添加临时坐标标记点，便于定位核查与重点位置标注。" },
    "当前图层信息": { desc: "在右侧面板查看当前地图所有图层的要素统计、坐标系、外包范围与字段概览。" },
    "选择": { desc: "交互式空间选择工具：支持点选、拉框选择与多边形套索选择；配合 Ctrl/Shift 可加选或减选。" },
    "点选": { desc: "在地图画布上单击选中鼠标位置命中的空间要素。" },
    "框选": { desc: "在地图画布上按住并拖动矩形框，批量选中与矩形相交的要素。" },
    "多边形选择": { desc: "在地图画布上逐点绘制任意多边形并双击闭合，精准选中范围内的要素。" },
    "按属性选择": { desc: "通过 SQL 条件表达式或可视化字段筛选器查询要素，支持新建选择、添加到选择、移除与子集筛选。" },
    "按位置选择": { desc: "基于两个图层的空间拓扑关系（相交、包含、被包含、相邻、缓冲距离内等）批量筛选目标要素。" },
    "清除选择": { desc: "一键清空当前地图文档中所有图层的高亮选中状态。" },
    "距离": { desc: "在地图画布上连续点击量测折线距离，实时显示分段长度与累计总长（支持多单位切换）。" },
    "面积": { desc: "在地图画布上绘制多边形量测面积与周长，支持平方米、亩、公顷、平方公里实时换算。" },
    "要素": { desc: "点击地图上的现有线/面要素，直接读取其真实椭球/投影长度、周长与面积。" },
    "卷帘": { desc: "在地图画布上拖动分割线，实时对比上下两个图层或不同时期影像的变化差异。" },
    "文档对比": { desc: "将两个地图文档并排联动浏览，同步平移和缩放视口，适合跨期成果核验。" },
    "符号库管理": { desc: "打开专业符号库管理器，浏览、收藏、导入与编辑点/线/面符号及国标样式。" },

    // ── 编辑页签 ──
    "开启编辑": { desc: "为当前地图文档中的本地可写矢量图层启动编辑会话，开启后支持要素绘制、折点编辑、属性修改与撤销重做。" },
    "保存编辑": { desc: "将当前编辑会话中的所有几何与属性草稿变更持久化写回底层数据源（不退出编辑状态）。", shortcut: "Ctrl+S" },
    "结束编辑": { desc: "结束当前编辑会话并释放临时草稿工作区；若存在未保存修改，将提示选择保存写回或放弃变更。" },
    "撤销": { desc: "撤销当前编辑会话中的上一步几何或属性修改操作。", shortcut: "Ctrl+Z" },
    "重做": { desc: "恢复刚刚撤销的编辑操作。", shortcut: "Ctrl+Y" },
    "要素选择": { desc: "在地图画布上交互选择待编辑要素，支持点选、矩形框选与多边形套索，并可搭配选择方式进行替换、追加、去除或交集筛选。" },
    "矩形": { desc: "在地图画布上按住左键拖拽矩形框，批量选中与矩形相交的要素。" },
    "多边形": { desc: "在地图画布上逐点绘制任意多边形并双击闭合，精准选中范围内的要素。" },
    "清除": { desc: "清空当前编辑上下文中所有图层的高亮选中状态。" },
    "缩放至": { desc: "将地图视口居中并缩放至当前选中的全部编辑要素范围。" },
    "选择图层": { desc: "配置参与交互拾取的目标图层范围（全部可见图层或指定图层），避免底图或行政区面干扰地块点选。" },
    "属性": { desc: "在右侧停靠面板中查看并直接编辑当前选中要素的全部属性字段与几何节点坐标，支持按图层分组与快速定位。" },
    "创建要素": { desc: "在右侧面板选择目标可编辑图层并交互绘制新的点、线或面要素，支持空间捕捉与属性预设。" },
    "修改要素": { desc: "在右侧面板集中管理选中要素的几何与属性修改，并快速切换至编辑折点、修整、合并、分割等工具。" },
    "删除要素": { desc: "删除当前在可编辑图层中选中的全部要素（草稿态可撤销，保存编辑后正式写回数据源）。", shortcut: "Del" },
    "移动要素": { desc: "直接在地图画布上拖拽平移当前选中的可编辑要素，实时预览新位置并支持空间捕捉对齐。" },
    "旋转": { desc: "直接在地图画布上绕中心或锚点交互旋转当前选中的可编辑要素，支持输入精确角度。" },
    "gis.ref-editor.g5-a5": { desc: "直接在地图画布上绕中心或锚点交互缩放当前选中的可编辑要素几何尺寸，支持等比例或精确系数缩放。" },
    "编辑折点": { desc: "显示选中线/面要素的折点控制柄与坐标清单，支持拖拽移动折点、在线段插入新折点或删除冗余折点。" },
    "编辑节点": { desc: "显示选中线/面要素的折点控制柄与坐标清单，支持拖拽移动折点、在线段插入新折点或删除冗余折点。" },
    "修整要素": { desc: "绘制修整草图线与选中面/线相交，自动重塑并替换局部边界轮廓，同时保持原要素属性不变。" },
    "整形要素": { desc: "绘制修整草图线与选中面/线相交，自动重塑并替换局部边界轮廓，同时保持原要素属性不变。" },
    "合并": { desc: "将同一可编辑图层中选中的多个同类型要素合并为一个要素，并指定保留主记录属性或新建要素。" },
    "分割": { desc: "绘制分割线或选取参考线图层，将选中的面或线要素精准切分为多个独立要素并按规则继承属性。" },
    "替换几何": { desc: "重新绘制完整几何图形以替换当前选中要素的原有空间形状，完整保留其全部属性字段与记录标识。" },
    "移动至": { desc: "通过输入目标绝对坐标、增量偏移（ΔX/ΔY）或方位角与距离，将选中要素精准平移到指定位置并支持预览。" },
    "对齐要素": { desc: "按设定容差自动将待对齐要素的边界与节点吸附对齐到参考要素，消除缝隙与微小重叠。" },
    "变换": { desc: "通过添加源点—目标点位移连接线，对选中要素执行相似变换、仿射变换或投影配准并计算 RMS 残差。" },
    "捕捉设置": { desc: "打开空间捕捉高级设置窗口，配置端点/顶点、边线、中点捕捉开关、像素容差、图层范围与优先级。" },

    // ── 分析页签 ──
    "裁剪": { desc: "以裁剪图层的面域边界作为“饼干模”，裁切输入图层并仅保留落在边界内部的要素。" },
    "按属性提取": { desc: "按 SQL 条件表达式从输入图层中提取符合条件的子集并输出为新矢量图层。" },
    "按位置提取": { desc: "提取与参考图层满足指定空间拓扑关系的要素并导出为独立图层。" },
    "分割图层": { desc: "按指定分类字段的唯一值，将一个矢量图层自动拆分为多个独立图层。" },
    "相交": { desc: "计算多个输入图层的几何交集，仅保留共同重叠区域并合并双方属性字段。" },
    "联合": { desc: "计算多个面图层的几何并集，保留全部区域并对重叠部分切分后合并属性。" },
    "擦除": { desc: "从输入图层中抠除与擦除图层重叠的区域，保留未被覆盖的剩余部分。" },
    "标识": { desc: "保留输入图层的全部几何范围，仅对与标识图层重叠的部分切分并附加属性。" },
    "更新": { desc: "用更新图层的几何与属性替换输入图层中的对应重叠区域。" },
    "对称差异": { desc: "保留两个图层互不重叠的外部区域，剔除二者共同重叠部分。" },
    "融合": { desc: "按指定分组字段将相邻或同属性的要素合并为一个要素，并支持字段聚合统计。" },
    "缓冲区": { desc: "围绕点、线或面要素按指定距离（固定值或字段值）生成等距缓冲多边形区域。" },
    "多环缓冲区": { desc: "围绕输入要素一次生成多个同心距离环带，适用于服务半径与影响梯度分析。" },
    "近邻分析": { desc: "计算输入要素到近邻图层最近要素的精确距离、最近点坐标与目标标识。" },
    "泰森多边形": { desc: "根据离散点集生成 Voronoi/泰森多边形，划分每个采样点的最近邻影响范围。" },
    "空间连接": { desc: "依据空间位置关系（相交、包含、最近等）将连接图层的属性聚合挂接到目标图层。" },
    "汇总统计": { desc: "按分组字段对属性表数值列执行计数、求和、均值、最值与标准差等汇总统计。" },
    "分区统计": { desc: "按矢量面分区统计栅格像元的均值、总和、最值、众数等指标并输出统计表。" },
    "栅格计算器": { desc: "使用代数表达式对单波段或多波段栅格进行逐像元数学与逻辑运算。" },
    "重分类": { desc: "按数值区间或映射规则对栅格像元值重新分级赋值，常用于适宜性与坡度分级。" },
    "坡度": { desc: "基于数字高程模型（DEM）计算每个像元的地表坡度（度或百分比）。" },
    "坡向": { desc: "基于 DEM 计算地表斜坡朝向（0°–360° 方位角），用于光照与水文分析。" },
    "山体阴影": { desc: "根据指定太阳高度角与方位角对 DEM 生成立体浮雕光照阴影渲染图。" },
    "核密度": { desc: "计算点或线要素在周边邻域内的平滑空间密度分布栅格，直观展示热点聚集区。" },
    "凸包": { desc: "生成包裹输入要素集合的最小凸多边形边界。" },
    "修复几何": { desc: "自动检测并修复自相交、未闭合环、退化几何、重复折点等拓扑无效要素。" },
    "投影变换": { desc: "将矢量或栅格数据从源坐标系精确重投影转换为目标坐标系（支持 CGCS2000 / WGS84 / 地方带）。" },

    // ── 制图页签 ──
    "新建布局": { desc: "新建专题制图排版页面（支持 A4/A3/A2/A1/A0 及自定义幅面），进入所见即所得出图工作区。" },
    "页面设置": { desc: "调整当前制图页面的纸张规格、横纵向、页边距与输出分辨率（DPI）。" },
    "地图框": { desc: "在制图布局页中插入绑定地图文档的视口框，支持独立锁定比例尺、范围与图层状态。" },
    "指北针": { desc: "向制图布局插入多种样式的指北针整饰元素，自动关联地图框旋转角。" },
    "比例尺": { desc: "插入与绑定地图框实时联动的图解比例尺条或数字比例尺文本。" },
    "图例": { desc: "根据绑定地图框中的可见图层与符号样式自动生成可排版的专题图例。" },
    "文本": { desc: "在制图页面插入主标题、副标题、制图单位、图注说明等可排版文字框。" },
    "地图系列": { desc: "基于索引图层要素批量驱动多页专题图（如宗地图、分幅图），支持自动翻页预览与批量导出。" },
    "导出": { desc: "将当前制图布局或地图系列高质量导出为矢量 PDF、PNG、JPEG 或 GeoTIFF 成果图。" },

    // ── 质检与视图页签 ──
    "综合质检": { desc: "运行多维空间数据质量检查（几何有效性、拓扑重叠/缝隙、属性完整性），生成可定位复核的质检问题清单。" },
    "项目": { desc: "打开或切换工程项目结构面板，集中管理当前工程的地图、布局与数据源连接。" },
    "内容管理": { desc: "显示或隐藏左侧图层内容管理树，控制图层显隐、顺序与符号渲染。" },
    "目录": { desc: "打开本地与数据库空间资源目录浏览面板，支持拖拽加载数据。" },
    "工具箱": { desc: "打开空间处理与格式转换工具箱，按分类检索和运行批处理工具。" },
    "目录视图": { desc: "以全区视图方式浏览本地文件夹、空间数据库与图层元数据。" },
    "脚本终端": { desc: "打开内置 Python / GDAL 交互式脚本终端，支持批处理与自定义空间计算。" },

    // ── 拓展插件 ──
    "成果包入库": { desc: "只读解析泰州不动产调查测绘成果包（MDB + 0-XMXX / 1-CHCG），按权籍规范直写 Oracle ArcSDE 成果库并自动归档压盖历史。" },
    "农房入库": { desc: "解析泰州农村不动产权籍调查成果（GDB 矢量 + SXB.mdb 属性表），执行质检预核并写入 Oracle ArcSDE 成果库。" },
  };

  function register(key, spec) {
    if (!key) return;
    if (typeof spec === "string") {
      CATALOG[key] = { desc: spec };
    } else if (spec && typeof spec === "object") {
      CATALOG[key] = Object.assign({}, CATALOG[key] || {}, spec);
    }
  }

  for (const [k, v] of Object.entries(BUILTIN_TIPS)) register(k, v);

  let tipEl = null;
  let activeTarget = null;
  let showTimer = null;
  let hideTimer = null;
  let lastVisibleAt = 0;

  function ensureEl() {
    if (tipEl && tipEl.isConnected) return tipEl;
    tipEl = document.createElement("div");
    tipEl.id = "gw-rich-tooltip";
    tipEl.className = "gw-rich-tooltip";
    tipEl.setAttribute("role", "tooltip");
    tipEl.hidden = true;
    document.body.appendChild(tipEl);
    return tipEl;
  }

  function stripNativeTitle(node) {
    let cur = node;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute("title")) {
        const raw = cur.getAttribute("title") || "";
        if (raw.trim() && !cur.dataset.gwNativeTitle) {
          cur.dataset.gwNativeTitle = raw.trim();
        }
        cur.removeAttribute("title");
      }
      cur = cur.parentElement;
    }
  }

  function findTipTarget(start) {
    let cur = start;
    while (cur && cur.nodeType === 1) {
      if (
        cur.dataset.gwTipTitle ||
        cur.dataset.gwTipDesc ||
        cur.dataset.gwTooltip ||
        cur.dataset.gwNativeTitle ||
        cur.hasAttribute("title")
      ) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function findMenuChildrenLabels(cmdId) {
    if (!cmdId || !window.GWExtensions?.layout) return [];
    const layout = window.GWExtensions.layout() || {};
    for (const groups of Object.values(layout)) {
      if (!Array.isArray(groups)) continue;
      for (const [, items] of groups) {
        if (!Array.isArray(items)) continue;
        for (const item of items) {
          if (item[2] === cmdId && Array.isArray(item[3]?.children)) {
            return item[3].children.map((c) => c.label).filter(Boolean);
          }
        }
      }
    }
    return [];
  }

  function resolveTipContent(el) {
    stripNativeTitle(el);
    const cmdId = el.dataset.gwTipCmd || el.dataset.gwSourceCommand || el.dataset.command || el.dataset.gwRefMenu || "";
    const status = el.dataset.gwRefStatus || "";
    const explicitTitle = (el.dataset.gwTipTitle || "").trim();
    const explicitDesc = (el.dataset.gwTipDesc || el.dataset.gwTooltip || "").trim();
    const nativeRaw = (el.dataset.gwNativeTitle || "").trim();

    let title = explicitTitle;
    let desc = explicitDesc;
    let shortcut = (el.dataset.gwTipShortcut || "").trim();

    const cat = CATALOG[cmdId] || CATALOG[title] || CATALOG[nativeRaw] || null;
    if (cat) {
      if (!desc && cat.desc) desc = cat.desc;
      if (!shortcut && cat.shortcut) shortcut = cat.shortcut;
    }

    // If element is a Ribbon/menu button without custom desc, craft an informative GIS description
    if (!desc && title) {
      const groupEl = el.closest(".ribbon-group");
      const groupName = groupEl?.querySelector(".ribbon-group-title")?.textContent?.trim() || "";
      const subItems = el.dataset.gwRefMenu ? findMenuChildrenLabels(el.dataset.gwRefMenu) : [];
      if (subItems.length) {
        const preview = subItems.slice(0, 6).join("、") + (subItems.length > 6 ? ` 等 ${subItems.length} 项` : "");
        desc = `点击展开「${title}」子菜单，包含：${preview}。`;
      } else if (status === "placeholder") {
        desc = (groupName ? `属于「${groupName}」功能组，` : "") + "当前为预留入口，对应业务能力正在规划开发中。";
      } else if (groupName) {
        desc = `执行「${groupName}」中的「${title}」功能。`;
      }
    }

    // Plain native-title-only elements (e.g. icon buttons, dock tabs, close buttons)
    if (!title && !desc && nativeRaw) {
      // Split "标题 · 说明" or "标题：说明" if formatted that way
      const sep = nativeRaw.match(/^([^·：:\n]{1,24})\s*[·：:]\s*(.+)$/);
      if (sep) {
        title = sep[1].trim();
        desc = sep[2].trim();
      } else {
        title = nativeRaw;
      }
    }

    if (!title && !desc) return null;

    // Append submenu preview for catalogued dropdown buttons too
    if (el.dataset.gwRefMenu && desc && !desc.includes("包含：")) {
      const subItems = findMenuChildrenLabels(el.dataset.gwRefMenu);
      if (subItems.length) {
        const preview = subItems.slice(0, 5).join("、") + (subItems.length > 5 ? ` 等 ${subItems.length} 项` : "");
        desc += `\n包含：${preview}`;
      }
    }

    return {
      title,
      desc,
      shortcut,
      isPlaceholder: status === "placeholder",
    };
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function positionTip(el, tip) {
    const rect = el.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;

    let left = rect.left + rect.width / 2 - tw / 2;
    left = Math.max(8, Math.min(vw - tw - 8, left));

    let top = rect.bottom + gap;
    if (top + th > vh - 8) {
      top = rect.top - th - gap;
    }
    if (top < 8) {
      top = Math.min(vh - th - 8, Math.max(8, rect.bottom + gap));
    }

    tip.style.left = Math.round(left) + "px";
    tip.style.top = Math.round(top) + "px";
  }

  function showFor(el) {
    if (!el || !el.isConnected) return;
    const info = resolveTipContent(el);
    if (!info) return;

    const tip = ensureEl();
    const hasBody = Boolean(info.desc);
    const metaBadges = [];
    if (info.shortcut) {
      metaBadges.push(`<kbd class="gw-tip-kbd">${escapeHtml(info.shortcut)}</kbd>`);
    }
    if (info.isPlaceholder) {
      metaBadges.push(`<span class="gw-tip-badge-dev">待开发</span>`);
    }
    tip.classList.toggle("is-compact", !hasBody && metaBadges.length === 0);
    tip.innerHTML =
      `<div class="gw-tip-head">` +
      `<span class="gw-tip-title">${escapeHtml(info.title || info.desc)}</span>` +
      (metaBadges.length ? `<span class="gw-tip-meta">${metaBadges.join("")}</span>` : "") +
      `</div>` +
      (hasBody && info.title
        ? `<div class="gw-tip-desc">${escapeHtml(info.desc).replace(/\n/g, "<br>")}</div>`
        : "");
    tip.hidden = false;
    positionTip(el, tip);
    lastVisibleAt = Date.now();
  }

  function hide() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    showTimer = null;
    hideTimer = null;
    activeTarget = null;
    if (tipEl) tipEl.hidden = true;
  }

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    stripNativeTitle(e.target);
    const target = findTipTarget(e.target);
    if (!target) {
      if (activeTarget) hide();
      return;
    }
    if (target === activeTarget && tipEl && !tipEl.hidden) return;
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    activeTarget = target;
    const warm = Date.now() - lastVisibleAt < 450;
    showTimer = setTimeout(() => {
      if (activeTarget === target) showFor(target);
    }, warm ? 90 : 360);
  }, true);

  document.addEventListener("pointerout", (e) => {
    if (!activeTarget) return;
    const rel = e.relatedTarget;
    if (rel && activeTarget.contains(rel)) return;
    clearTimeout(showTimer);
    hideTimer = setTimeout(() => hide(), 60);
  }, true);

  for (const evName of ["pointerdown", "wheel", "scroll", "keydown", "blur", "resize"]) {
    window.addEventListener(evName, hide, true);
  }

  // Strip initial static title attributes on DOM ready so native yellow tooltips never appear
  function sweepStaticTitles() {
    document.querySelectorAll("[title]").forEach((el) => {
      const raw = (el.getAttribute("title") || "").trim();
      if (raw && !el.dataset.gwNativeTitle) el.dataset.gwNativeTitle = raw;
      el.removeAttribute("title");
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", sweepStaticTitles, { once: true });
  } else {
    sweepStaticTitles();
  }

  window.GWTooltip = Object.freeze({ register, hide });
})();
