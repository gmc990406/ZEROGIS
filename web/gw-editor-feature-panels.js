/* ZEROGIS Editor Feature Panels — Create Feature (创建要素) & Modify Feature (修改要素)
   Reference: ztgeo_desktop create_panel/tool_catalog.py & modify_panel/modify_feature_panel_widget.py
   Bound per map document via GWRightDock. */
(() => {
  "use strict";
  if (window.GWEditorFeaturePanels) return;

  const CREATE_PANEL_ID = "editor-create";
  const MODIFY_PANEL_ID = "editor-modify";
  const DRAW_TOOL_ID = "editor-create-draw";
  const C_CREATE = "gis.ref-editor.g3-a1";
  const C_MODIFY = "gis.ref-editor.g3-a2";
  const C_DELETE = "gis.ref-editor.g3-a3";
  const C_ATTR = "gis.ref-editor.g2-a2";
  const C_VERTICES = "gis.ref-editor.g4-a1";
  const C_REPLACE = "gis.ref-editor.g4-a5";
  const C_MOVE = "gis.ref-editor.g5-a1";
  const C_MOVE_TO = "gis.ref-editor.g5-a2";
  const C_ROTATE = "gis.ref-editor.g5-a4";
  const C_SCALE = "gis.ref-editor.g5-a5";

  const g = () => window.GeoWorkspace;
  const st = () => g()?.state;
  const ed = () => window.GWEditor;
  const docId = () => String(window.GWDocuments?.activeId || "default");
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const say = (msg, err = false) => {
    window.GWSystem?.notify?.(msg, err ? "error" : "info") || g()?.toast?.(msg, err);
  };

  /* ── SVG Icons ──────────────────────────────────────────────────────────── */
  const ICO = {
    point: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>',
    coord: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
    line: '<svg viewBox="0 0 24 24"><path d="M4 18 10 8l5 6 5-10"/><circle cx="4" cy="18" r="1.8"/><circle cx="10" cy="8" r="1.8"/><circle cx="15" cy="14" r="1.8"/><circle cx="20" cy="4" r="1.8"/></svg>',
    twoLine: '<svg viewBox="0 0 24 24"><path d="M5 18 19 6"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/></svg>',
    ortho: '<svg viewBox="0 0 24 24"><path d="M5 18V7h9v7h5"/><path d="M5 11h4V7"/></svg>',
    freehand: '<svg viewBox="0 0 24 24"><path d="M4 16c2-6 5-9 7-5s4 7 9-5"/></svg>',
    rect: '<svg viewBox="0 0 24 24"><rect x="4" y="6" width="16" height="12" rx="1.5"/></svg>',
    circle: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="1.4"/></svg>',
    ellipse: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="9" ry="5.5"/></svg>',
    polygon: '<svg viewBox="0 0 24 24"><path d="M6 5 18 4l3 10-8 6-9-4Z"/></svg>',
    regPoly: '<svg viewBox="0 0 24 24"><polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5"/></svg>',
    freePoly: '<svg viewBox="0 0 24 24"><path d="M6 17c-2-4 0-10 5-11 4-1 8 1 9 5s-2 9-7 9c-3 0-5-1-7-3Z"/></svg>',
    table: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/></svg>',
    vertices: '<svg viewBox="0 0 24 24"><path d="M4 17 11 7l9 6"/><rect x="2.5" y="15.5" width="3" height="3"/><rect x="9.5" y="5.5" width="3" height="3"/><rect x="18.5" y="11.5" width="3" height="3"/></svg>',
    replace: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 0 1 13.7-5.6L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15"/><path d="M4 20v-5h5"/></svg>',
    move: '<svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/></svg>',
    moveTo: '<svg viewBox="0 0 24 24"><circle cx="6" cy="18" r="2.5"/><path d="M8 16 18 6M13 6h5v5"/></svg>',
    rotate: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.7L20 9"/><path d="M20 4v5h-5"/></svg>',
    scale: '<svg viewBox="0 0 24 24"><rect x="4" y="10" width="10" height="10" rx="1"/><path d="M14 4h6v6M20 4l-7 7"/></svg>',
    attr: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>',
    calc: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 12h2M14 12h2M8 16h2M14 16h2"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    planned: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/></svg>',
    chevron: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
    select: '<svg viewBox="0 0 24 24"><path d="m5 3 14 9-6.5 1.5L10 20Z"/></svg>'
  };

  /* ── Construction Tool Catalog (mirrors ztgeo_desktop tool_catalog.py) ──── */
  const CREATE_TOOLS = {
    point: [
      { id: "point", name: "点", sub: "单击地图放置", icon: ICO.point, mode: "single", geomKind: "point" },
      { id: "point-coord", name: "坐标点", sub: "输入经纬度创建", icon: ICO.coord, mode: "coord", geomKind: "point" }
    ],
    line: [
      { id: "line", name: "折线", sub: "多点绘制，双击完成", icon: ICO.line, mode: "multi", geomKind: "line" },
      { id: "two-point-line", name: "两点线", sub: "起止两点快速成线", icon: ICO.twoLine, mode: "two-point", geomKind: "line" },
      { id: "right-angle-line", name: "直角线", sub: "正交直角连续绘线", icon: ICO.ortho, mode: "ortho", geomKind: "line" },
      { id: "freehand-line", name: "自由线", sub: "按住拖动自由手绘", icon: ICO.freehand, mode: "freehand", geomKind: "line" },
      { id: "rect-line", name: "矩形线", sub: "对角两点闭合矩形", icon: ICO.rect, mode: "rect", geomKind: "line" },
      { id: "circle-line", name: "圆线", sub: "圆心与半径绘制", icon: ICO.circle, mode: "circle", geomKind: "line" },
      { id: "ellipse-line", name: "椭圆线", sub: "两点外接矩形椭圆", icon: ICO.ellipse, mode: "ellipse", geomKind: "line" }
    ],
    polygon: [
      { id: "polygon", name: "多边形", sub: "逐点勾勒，双击闭合", icon: ICO.polygon, mode: "multi", geomKind: "polygon" },
      { id: "rectangle", name: "矩形", sub: "对角两点快速成面", icon: ICO.rect, mode: "rect", geomKind: "polygon" },
      { id: "circle", name: "圆", sub: "圆心与半径绘制", icon: ICO.circle, mode: "circle", geomKind: "polygon" },
      { id: "ellipse", name: "椭圆", sub: "两点外接矩形椭圆", icon: ICO.ellipse, mode: "ellipse", geomKind: "polygon" },
      { id: "regular-polygon", name: "正多边形", sub: "可调边数中心绘制", icon: ICO.regPoly, mode: "regpoly", geomKind: "polygon" },
      { id: "freehand-polygon", name: "自由面", sub: "按住拖动自由手绘", icon: ICO.freePoly, mode: "freehand", geomKind: "polygon" }
    ],
    table: [
      { id: "table-row", name: "新增属性行", sub: "填写预设字段后写入", icon: ICO.table, mode: "table", geomKind: "table" }
    ]
  };

  /* ── Modify Feature Catalog (mirrors ztgeo_desktop modify_panel) ────────── */
  const MODIFY_GROUPS = [
    {
      title: "几何编辑",
      items: [
        { id: C_VERTICES, name: "编辑折点", sub: "拖拽调整选中要素的几何节点", icon: ICO.vertices, ready: true, needsSel: false, activeTool: "editor-vertices" },
        { id: C_REPLACE, name: "替换几何", sub: "重绘几何替换单个选中要素", icon: ICO.replace, ready: true, needsSel: true, maxSel: 1 },
        { id: "gis.ref-editor.g4-a2", name: "修整要素", sub: "沿草绘线修整线/面边界", icon: ICO.replace, ready: true, needsSel: true },
        { id: "gis.ref-editor.g4-a3", name: "合并", sub: "将多个要素合并为单个要素", icon: ICO.polygon, ready: true, needsSel: true },
        { id: "gis.ref-editor.g4-a4", name: "分割", sub: "按分割线切分线或面要素", icon: ICO.line, ready: true, needsSel: true }
      ]
    },
    {
      title: "移动变换",
      items: [
        { id: C_MOVE, name: "移动要素", sub: "在地图上直接拖拽平移选中要素", icon: ICO.move, ready: true, needsSel: false, activeTool: "editor-move" },
        { id: C_MOVE_TO, name: "移动至", sub: "移动到目标坐标或方位距离", icon: ICO.moveTo, ready: true, needsSel: true },
        { id: C_ROTATE, name: "旋转", sub: "在地图上拖拽或按 A 键旋转要素", icon: ICO.rotate, ready: true, needsSel: false, activeTool: "editor-rotate" },
        { id: C_SCALE, name: "缩放", sub: "在地图上拖拽或按 F 键缩放要素", icon: ICO.scale, ready: true, needsSel: false, activeTool: "editor-scale" },
        { id: "gis.ref-editor.g5-a3", name: "对齐要素", sub: "按参考几何执行边界对齐", icon: ICO.vertices, ready: true, needsSel: false },
        { id: "gis.ref-editor.g5-a6", name: "控制点变换", sub: "相似/仿射控制点空间变换", icon: ICO.coord, ready: true, needsSel: true }
      ]
    },
    {
      title: "属性与删除",
      items: [
        { id: C_ATTR, name: "要素属性", sub: "查看与编辑选中要素属性和节点", icon: ICO.attr, ready: true, needsSel: false },
        { id: "editor.calculate", name: "字段计算", sub: "使用表达式批量计算字段值", icon: ICO.calc, ready: true, needsSel: true },
        { id: C_DELETE, name: "删除所选要素", sub: "将跨图层选中要素加入删除草稿", icon: ICO.trash, ready: true, needsSel: true, danger: true }
      ]
    }
  ];

  /* ── Per-Document Panel State ───────────────────────────────────────────── */
  const docCreateStates = new Map();
  const docModifyStates = new Map();

  function createState(id = docId()) {
    const key = String(id || "default");
    let s = docCreateStates.get(key);
    if (!s) {
      s = {
        layerId: null,
        toolId: null,
        layerFilter: "",
        regularSides: 6,
        coordLng: "",
        coordLat: "",
        presetOpen: false,
        presetValues: {},
        lastCreated: null
      };
      docCreateStates.set(key, s);
    }
    return s;
  }

  function modifyState(id = docId()) {
    const key = String(id || "default");
    let s = docModifyStates.get(key);
    if (!s) {
      s = { filter: "" };
      docModifyStates.set(key, s);
    }
    return s;
  }

  /* ── Active Interactive Drawing State ───────────────────────────────────── */
  let draw = null; // { docId, layer, tool, points: [{lat,lng}], hover: {lat,lng}|null, dragging: bool, submitting: bool }
  let pointerInstalled = false;

  function geomKindOf(layer) {
    if (!layer) return "point";
    if (layer.kind === "table") return "table";
    const info = ed()?.layerInfo?.(layer);
    if (info && info.spatial === false) return "table";
    if (layer.kind === "point" || layer.kind === "line" || layer.kind === "polygon") return layer.kind;
    const gt = String(info?.geometryType || "").toLowerCase();
    if (gt.includes("point")) return "point";
    if (gt.includes("line")) return "line";
    return "polygon";
  }

  function geomLabel(kind) {
    return kind === "point" ? "点" : kind === "line" ? "线" : kind === "polygon" ? "面" : "表";
  }

  function insertableLayers() {
    const list = ed()?.editableLayers?.() || [];
    return list.filter(l => {
      if (!l || l.kind === "table") return false;
      const info = ed()?.layerInfo?.(l);
      if (!info || info.spatial === false) return false;
      if (info.canInsert === false) return false;
      if (!info.geometryWritable) return false;
      return true;
    });
  }

  function currentToolDef(kind, toolId) {
    const tools = CREATE_TOOLS[kind] || [];
    return tools.find(t => t.id === toolId) || tools[0] || null;
  }

  function mapInstance() { return st()?.map || null; }
  function rawMap() { return st()?.map?.raw || null; }

  /* ── Screen-Space Geometry Builders (true visual circles/rects in Mercator) ─ */
  function projectPt(pt) {
    const raw = rawMap();
    if (!raw || !pt) return null;
    return raw.project([pt.lng, pt.lat]);
  }
  function unprojectPt(x, y) {
    const raw = rawMap();
    if (!raw) return null;
    const ll = raw.unproject([x, y]);
    return { lat: ll.lat, lng: ll.lng };
  }

  function buildShapePoints(tool, pts, hover, sides) {
    if (!tool) return [];
    const mode = tool.mode;
    if (mode === "single") return pts.length ? [pts[pts.length - 1]] : (hover ? [hover] : []);
    if (mode === "multi" || mode === "freehand") {
      return hover && !draw?.dragging ? [...pts, hover] : [...pts];
    }
    if (mode === "ortho") {
      const out = [...pts];
      if (hover && pts.length) {
        out.push(snapOrthoPoint(pts, hover));
      } else if (hover) {
        out.push(hover);
      }
      return out;
    }
    const p1 = pts[0];
    const p2 = pts[1] || hover;
    if (!p1) return [];
    if (!p2) return [p1];

    if (mode === "two-point") return [p1, p2];

    const a = projectPt(p1), b = projectPt(p2);
    if (!a || !b) return [p1, p2];

    if (mode === "rect") {
      const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
      const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
      const corners = [
        unprojectPt(minX, minY),
        unprojectPt(maxX, minY),
        unprojectPt(maxX, maxY),
        unprojectPt(minX, maxY)
      ].filter(Boolean);
      if (tool.geomKind === "line" && corners.length === 4) corners.push(corners[0]);
      return corners;
    }

    if (mode === "circle") {
      const r = Math.hypot(b.x - a.x, b.y - a.y);
      if (r < 1) return [p1];
      const segs = 48;
      const ring = [];
      for (let i = 0; i < segs; i++) {
        const ang = (Math.PI * 2 * i) / segs;
        const pt = unprojectPt(a.x + Math.cos(ang) * r, a.y + Math.sin(ang) * r);
        if (pt) ring.push(pt);
      }
      if (tool.geomKind === "line" && ring.length) ring.push(ring[0]);
      return ring;
    }

    if (mode === "ellipse") {
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
      if (rx < 1 || ry < 1) return [p1];
      const segs = 48;
      const ring = [];
      for (let i = 0; i < segs; i++) {
        const ang = (Math.PI * 2 * i) / segs;
        const pt = unprojectPt(cx + Math.cos(ang) * rx, cy + Math.sin(ang) * ry);
        if (pt) ring.push(pt);
      }
      if (tool.geomKind === "line" && ring.length) ring.push(ring[0]);
      return ring;
    }

    if (mode === "regpoly") {
      const n = Math.max(3, Math.min(64, Math.round(Number(sides) || 6)));
      const dx = b.x - a.x, dy = b.y - a.y;
      const r = Math.hypot(dx, dy);
      if (r < 1) return [p1];
      const baseAngle = Math.atan2(dy, dx);
      const ring = [];
      for (let i = 0; i < n; i++) {
        const ang = baseAngle + (Math.PI * 2 * i) / n;
        const pt = unprojectPt(a.x + Math.cos(ang) * r, a.y + Math.sin(ang) * r);
        if (pt) ring.push(pt);
      }
      return ring;
    }

    return [...pts];
  }

  function snapOrthoPoint(pts, target) {
    if (!pts.length || !target) return target;
    const prev = projectPt(pts[pts.length - 1]);
    const cur = projectPt(target);
    if (!prev || !cur) return target;
    let baseAng = 0;
    if (pts.length >= 2) {
      const p0 = projectPt(pts[pts.length - 2]);
      if (p0 && Math.hypot(prev.x - p0.x, prev.y - p0.y) > 1) {
        baseAng = Math.atan2(prev.y - p0.y, prev.x - p0.x);
      }
    }
    const dx = cur.x - prev.x, dy = cur.y - prev.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return target;
    // Project onto nearest orthogonal axis (0, 90, 180, 270 deg relative to baseAng)
    const rel = Math.atan2(dy, dx) - baseAng;
    const snappedRel = Math.round(rel / (Math.PI / 2)) * (Math.PI / 2);
    const finalAng = baseAng + snappedRel;
    return unprojectPt(prev.x + Math.cos(finalAng) * len, prev.y + Math.sin(finalAng) * len) || target;
  }

  function toGeoJSON(tool, pts, sides) {
    const ring = buildShapePoints(tool, pts, null, sides);
    if (tool.geomKind === "point") {
      if (!ring.length) throw new Error("请先在地图上单击放置点");
      const p = ring[ring.length - 1];
      return { type: "Point", coordinates: [p.lng, p.lat] };
    }
    if (tool.geomKind === "line") {
      if (ring.length < 2) throw new Error("线要素至少需要 2 个顶点");
      return { type: "LineString", coordinates: ring.map(p => [p.lng, p.lat]) };
    }
    if (ring.length < 3) throw new Error("面要素至少需要 3 个顶点");
    const coords = ring.map(p => [p.lng, p.lat]);
    const first = coords[0], last = coords[coords.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) coords.push([...first]);
    return { type: "Polygon", coordinates: [coords] };
  }

  function updatePreview() {
    if (!draw || window.GWInteraction?.activeTool !== DRAW_TOOL_ID) {
      window.GWLivePreview?.clear?.();
      return;
    }
    const cs = createState(draw.docId);
    const previewPts = buildShapePoints(draw.tool, draw.points, draw.hover, cs.regularSides);
    if (!previewPts.length) {
      window.GWLivePreview?.clear?.();
      return;
    }
    if (draw.tool.mode === "multi" || draw.tool.mode === "ortho") {
      const hoverPt = draw.tool.mode === "ortho" && draw.points.length && draw.hover
        ? snapOrthoPoint(draw.points, draw.hover)
        : draw.hover;
      window.GWLivePreview?.showPath?.(draw.tool.geomKind, draw.points, hoverPt, true);
    } else {
      window.GWLivePreview?.showPath?.(draw.tool.geomKind, previewPts, null, true);
    }
  }

  function resetSketch(keepTool = true) {
    if (draw) {
      draw.points = [];
      draw.hover = null;
      draw.dragging = false;
      if (!keepTool) draw = null;
    }
    window.GWLivePreview?.clear?.();
    if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
  }

  async function commitGeometry(layer, geometry) {
    if (!ed()?.createFeatureDirect) {
      say("当前编辑引擎尚未就绪，无法创建要素", true);
      return;
    }
    const cs = createState();
    const props = collectPresetProperties(layer, cs);
    const res = await ed().createFeatureDirect(layer, geometry, props);
    if (res?.fid != null) {
      cs.lastCreated = { fid: String(res.fid), layerName: layer.name, ts: Date.now() };
      say(`已在「${layer.name}」创建要素 FID ${res.fid}（草稿中，保存编辑后写入）`);
    }
    if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
  }

  function collectPresetProperties(layer, cs) {
    const schema = ed()?.layerSchema?.(layer) || [];
    const out = {};
    const rawVals = cs.presetValues[layer.id] || {};
    for (const f of schema) {
      if (f.readonly) continue;
      const v = rawVals[f.name];
      if (v === undefined || v === "") continue;
      if (f.subtype === "Boolean") out[f.name] = v === "true";
      else if (["Integer", "Integer64"].includes(f.type)) {
        const n = Number(v);
        if (Number.isInteger(n)) out[f.name] = n;
      } else if (f.type === "Real") {
        const n = Number(v);
        if (Number.isFinite(n)) out[f.name] = n;
      } else {
        out[f.name] = v;
      }
    }
    return out;
  }

  async function finishCurrentDraw() {
    if (!draw || draw.submitting) return;
    const active = draw;
    const cs = createState(active.docId);
    try {
      const geom = toGeoJSON(active.tool, active.points, cs.regularSides);
      active.submitting = true;
      active.points = [];
      active.hover = null;
      active.dragging = false;
      window.GWLivePreview?.clear?.();
      await commitGeometry(active.layer, geom);
    } catch (err) {
      say(err?.message || "创建要素失败", true);
    } finally {
      if (draw === active) active.submitting = false;
      if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
    }
  }

  /* ── Map Tool Registration & Pointer Engine ─────────────────────────────── */
  function registerDrawTool() {
    window.GWInteraction?.registerTool?.(DRAW_TOOL_ID, {
      label: "创建要素",
      mode: "editor",
      aliases: [C_CREATE],
      ownerCommand: C_CREATE,
      onActivate: () => {
        st()?.map?.dragging?.disable?.();
        rawMap()?.doubleClickZoom?.disable?.();
      },
      onDeactivate: () => {
        if (draw) {
          draw.points = [];
          draw.hover = null;
          draw.dragging = false;
        }
        window.GWLivePreview?.clear?.();
        st()?.map?.dragging?.enable?.();
        rawMap()?.doubleClickZoom?.enable?.();
        if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
      }
    });
  }

  function ensurePointerInstalled() {
    const container = mapInstance()?.getContainer?.();
    if (!container || container.dataset.gwEfpPointer === "1") return;
    container.dataset.gwEfpPointer = "1";
    pointerInstalled = true;

    const getLatLng = event => {
      if (window.GWSnapper?.resolveEvent) {
        const snapped = window.GWSnapper.resolveEvent(event);
        if (snapped) return snapped;
      }
      const raw = rawMap();
      if (!raw) return null;
      const box = container.getBoundingClientRect();
      const ll = raw.unproject([event.clientX - box.left, event.clientY - box.top]);
      return { lat: ll.lat, lng: ll.lng };
    };
    container.addEventListener("pointerleave", () => {
      if (isDrawActive()) window.GWSnapper?.clearIndicator?.();
    });

    const isDrawActive = () =>
      Boolean(draw && !draw.submitting && draw.docId === docId() && window.GWInteraction?.activeTool === DRAW_TOOL_ID);

    container.addEventListener("pointerdown", event => {
      if (!isDrawActive() || event.button !== 0) return;
      if (draw.tool.mode !== "freehand") return;
      const pt = getLatLng(event);
      if (!pt) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      draw.dragging = true;
      draw.points = [pt];
      draw.hover = null;
      if (event.isTrusted && container.setPointerCapture) {
        try { container.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
      }
      updatePreview();
      if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
    }, true);

    container.addEventListener("pointermove", event => {
      if (!isDrawActive()) return;
      const pt = getLatLng(event);
      if (!pt) return;
      if (draw.tool.mode === "freehand" && draw.dragging) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const prev = draw.points[draw.points.length - 1];
        const m = mapInstance();
        if (!prev || m.latLngToContainerPoint(prev).distanceTo(m.latLngToContainerPoint(pt)) >= 5) {
          draw.points.push(pt);
          updatePreview();
        }
        return;
      }
      draw.hover = pt;
      updatePreview();
    }, true);

    container.addEventListener("pointerup", event => {
      if (!isDrawActive() || !draw.dragging || draw.tool.mode !== "freehand") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      draw.dragging = false;
      if (container.hasPointerCapture?.(event.pointerId)) {
        try { container.releasePointerCapture(event.pointerId); } catch (_) { /* ignore */ }
      }
      const minPts = draw.tool.geomKind === "polygon" ? 3 : 2;
      if (draw.points.length >= minPts) {
        void finishCurrentDraw();
      } else {
        resetSketch(true);
      }
    }, true);

    container.addEventListener("click", event => {
      if (!isDrawActive() || event.button !== 0) return;
      if (draw.tool.mode === "freehand" || draw.tool.mode === "coord" || draw.tool.mode === "table") return;
      const pt = getLatLng(event);
      if (!pt) return;
      event.preventDefault();
      event.stopImmediatePropagation();

      const m = mapInstance();
      const prev = draw.points[draw.points.length - 1];
      if (prev && m.latLngToContainerPoint(prev).distanceTo(m.latLngToContainerPoint(pt)) < 3) return;

      const mode = draw.tool.mode;
      if (mode === "single") {
        draw.points = [pt];
        void finishCurrentDraw();
        return;
      }
      if (mode === "two-point" || mode === "rect" || mode === "circle" || mode === "ellipse" || mode === "regpoly") {
        if (draw.points.length === 0) {
          draw.points = [pt];
          updatePreview();
          if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
        } else {
          draw.points = [draw.points[0], pt];
          void finishCurrentDraw();
        }
        return;
      }
      if (mode === "ortho") {
        const nextPt = draw.points.length ? snapOrthoPoint(draw.points, pt) : pt;
        draw.points.push(nextPt);
        updatePreview();
        if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
        return;
      }
      // multi (polyline / polygon)
      draw.points.push(pt);
      updatePreview();
      if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
    }, true);

    container.addEventListener("dblclick", event => {
      if (!isDrawActive()) return;
      if (!["multi", "ortho"].includes(draw.tool.mode)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void finishCurrentDraw();
    }, true);

    container.addEventListener("contextmenu", event => {
      if (!isDrawActive() || !draw.points.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      draw.points.pop();
      updatePreview();
      if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
    }, true);
  }

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && draw && window.GWInteraction?.activeTool === DRAW_TOOL_ID) {
      if (draw.points.length) {
        event.preventDefault();
        event.stopImmediatePropagation();
        resetSketch(true);
      }
    }
  }, true);

  function activateCreateTool(layer, tool) {
    registerDrawTool();
    ensurePointerInstalled();
    if (!layer || !tool) return;
    if (tool.mode === "coord" || tool.mode === "table") {
      draw = null;
      window.GWLivePreview?.clear?.();
      if (window.GWInteraction?.activeTool === DRAW_TOOL_ID) {
        window.GWInteraction.setTool("select", { silent: true });
      }
      return;
    }
    if (layer.visible === false) {
      say(`图层「${layer.name}」当前已隐藏，请先点击显示后再在地图上绘制`, true);
      draw = null;
      window.GWLivePreview?.clear?.();
      return;
    }
    draw = {
      docId: docId(),
      layer,
      tool,
      points: [],
      hover: null,
      dragging: false,
      submitting: false
    };
    window.GWLivePreview?.clear?.();
    const mapEl = document.getElementById("map");
    if (mapEl) mapEl.dataset.gwCreateKind = tool.geomKind || "polygon";
    window.GWInteraction?.setTool?.(DRAW_TOOL_ID, { silent: true });
  }

  /* ── Render: Create Feature Panel (创建要素) ────────────────────────────── */
  function renderCreatePanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const layers = insertableLayers();
    const cs = createState();

    // Ensure valid selected layer
    let activeLayer = layers.find(l => l.id === cs.layerId) || null;
    if (!activeLayer && layers.length) {
      const curId = st()?.active;
      activeLayer = layers.find(l => l.id === curId) || layers[0];
      cs.layerId = activeLayer.id;
    }
    const kind = activeLayer ? geomKindOf(activeLayer) : "point";
    const tools = activeLayer ? (CREATE_TOOLS[kind] || []) : [];
    let activeTool = currentToolDef(kind, cs.toolId);
    if (activeLayer && activeTool && cs.toolId !== activeTool.id) {
      cs.toolId = activeTool.id;
    }

    // Check if drawing is currently live on this layer+tool
    const isLive = Boolean(
      draw &&
      activeLayer &&
      activeTool &&
      draw.layer?.id === activeLayer.id &&
      draw.tool?.id === activeTool.id &&
      window.GWInteraction?.activeTool === DRAW_TOOL_ID
    );

    const filterText = (cs.layerFilter || "").trim().toLowerCase();
    const shownLayers = filterText
      ? layers.filter(l => String(l.name || "").toLowerCase().includes(filterText))
      : layers;

    let bodyHtml = "";
    if (!isEditing) {
      bodyHtml = `
        <div class="gw-efp-empty">
          <div class="gw-efp-empty-ico">${ICO.polygon}</div>
          <div class="gw-efp-empty-title">尚未开启编辑会话</div>
          <div class="gw-efp-empty-desc">请先点击编辑功能区的「开启编辑」，开启后即可选择目标图层与构造工具绘制新要素。</div>
          <button type="button" class="gw-efp-btn primary sm" data-efp-cmd="start-edit">立即开启编辑</button>
        </div>`;
    } else if (!layers.length) {
      bodyHtml = `
        <div class="gw-efp-empty">
          <div class="gw-efp-empty-ico">${ICO.table}</div>
          <div class="gw-efp-empty-title">没有可创建要素的图层</div>
          <div class="gw-efp-empty-desc">当前地图文档中没有支持新增记录的已开启编辑图层（曲线/ZM 图层或只读数据源不支持新增）。</div>
        </div>`;
    } else {
      // Section 1: Editable Layer List
      const layerSearchHtml = layers.length > 4 ? `
        <div class="gw-efp-search-wrap">
          <span class="gw-efp-search-ico">${ICO.search}</span>
          <input type="text" class="gw-efp-search" data-efp-layer-search placeholder="筛选可编辑图层..." value="${esc(cs.layerFilter)}">
          <button type="button" class="gw-efp-search-clear" data-efp-layer-clear ${cs.layerFilter ? "" : "hidden"}>×</button>
        </div>` : "";

      const layerItemsHtml = shownLayers.length
        ? shownLayers.map(l => {
            const lk = geomKindOf(l);
            const active = activeLayer && l.id === activeLayer.id;
            const hiddenBadge = l.visible === false
              ? `<button type="button" class="gw-efp-vis-btn" data-efp-show-layer="${esc(l.id)}" data-gw-tip-desc="点击显示图层">显示</button>`
              : "";
            return `
              <div class="gw-efp-layer-item ${active ? "active" : ""}" data-efp-layer="${esc(l.id)}" role="option" aria-selected="${active}">
                <span class="gw-efp-layer-dot" style="background:${esc(l.color || "#197cae")}"></span>
                <span class="gw-efp-layer-name" data-gw-tip-desc="${esc(l.name)}">${esc(l.name)}</span>
                ${hiddenBadge}
                <span class="gw-efp-geom-tag">${geomLabel(lk)}</span>
              </div>`;
          }).join("")
        : '<div class="gw-efp-sel-hint" style="padding:6px 4px">没有匹配的图层</div>';

      // Section 2: Construction Tools Grid
      const toolCardsHtml = tools.map(t => {
        const active = activeTool && t.id === activeTool.id;
        return `
          <button type="button" class="gw-efp-tool-card ${active ? "active" : ""}" data-efp-tool="${esc(t.id)}" data-gw-tip-desc="${esc(t.name + "：" + t.sub)}">
            <span class="gw-efp-tool-ico">${t.icon}</span>
            <span class="gw-efp-tool-meta">
              <span class="gw-efp-tool-name">${esc(t.name)}</span>
              <span class="gw-efp-tool-sub">${esc(t.sub)}</span>
            </span>
          </button>`;
      }).join("");

      // Section 3: Contextual Options
      let optHtml = "";
      if (activeTool?.mode === "regpoly") {
        const presets = [3, 4, 5, 6, 8, 12];
        optHtml = `
          <div class="gw-efp-opt-card">
            <div class="gw-efp-opt-row">
              <span class="gw-efp-opt-label">正多边形边数</span>
              <div class="gw-efp-stepper">
                <input type="number" min="3" max="64" step="1" data-efp-sides value="${esc(cs.regularSides)}">
              </div>
            </div>
            <div class="gw-efp-chip-row">
              ${presets.map(n => `<button type="button" class="gw-efp-mini-chip ${Number(cs.regularSides) === n ? "active" : ""}" data-efp-side-preset="${n}">${n} 边形</button>`).join("")}
            </div>
          </div>`;
      } else if (activeTool?.mode === "coord") {
        const center = rawMap()?.getCenter?.();
        const defLng = cs.coordLng !== "" ? cs.coordLng : (center ? center.lng.toFixed(6) : "");
        const defLat = cs.coordLat !== "" ? cs.coordLat : (center ? center.lat.toFixed(6) : "");
        optHtml = `
          <div class="gw-efp-opt-card">
            <div class="gw-efp-opt-row">
              <span class="gw-efp-opt-label">WGS84 坐标输入</span>
              <button type="button" class="gw-efp-btn sm" data-efp-fill-center>取地图中心</button>
            </div>
            <div class="gw-efp-field-grid">
              <label class="gw-efp-field"><span>经度 (Lng)</span><input type="number" step="any" data-efp-coord="lng" value="${esc(defLng)}" placeholder="118.000000"></label>
              <label class="gw-efp-field"><span>纬度 (Lat)</span><input type="number" step="any" data-efp-coord="lat" value="${esc(defLat)}" placeholder="32.000000"></label>
            </div>
            <button type="button" class="gw-efp-btn primary" data-efp-create-coord>定位并创建点要素</button>
          </div>`;
      }

      // Section 4: Preset Attributes Accordion
      const schema = (ed()?.layerSchema?.(activeLayer) || []).filter(f => !f.readonly);
      const savedVals = cs.presetValues[activeLayer.id] || {};
      const filledCount = Object.values(savedVals).filter(v => v !== "" && v != null).length;
      const presetFieldsHtml = schema.length
        ? schema.slice(0, 24).map(f => {
            const val = savedVals[f.name] ?? "";
            const label = f.alias && f.alias !== f.name ? `${f.alias} (${f.name})` : f.name;
            if (f.subtype === "Boolean") {
              return `<label class="gw-efp-field"><span>${esc(label)}</span>
                <select data-efp-preset="${esc(f.name)}">
                  <option value="">（默认/空）</option>
                  <option value="true" ${val === "true" ? "selected" : ""}>是</option>
                  <option value="false" ${val === "false" ? "selected" : ""}>否</option>
                </select></label>`;
            }
            const inputType = f.type === "Date" ? "date" : ["Integer", "Integer64", "Real"].includes(f.type) ? "number" : "text";
            return `<label class="gw-efp-field"><span>${esc(label)}</span>
              <input type="${inputType}" ${f.type === "Real" ? 'step="any"' : ""} data-efp-preset="${esc(f.name)}" value="${esc(val)}" placeholder="留空使用默认值"></label>`;
          }).join("")
        : '<div class="gw-efp-sel-hint">该图层暂无可预填的普通字段。</div>';

      const presetAccHtml = `
        <div class="gw-efp-acc ${cs.presetOpen || activeTool?.mode === "table" ? "open" : ""}" data-efp-preset-acc>
          <button type="button" class="gw-efp-acc-head" data-efp-toggle-preset>
            <span>预设属性${filledCount ? `（已填 ${filledCount} 项）` : "（可选）"}</span>
            ${ICO.chevron}
          </button>
          <div class="gw-efp-acc-body">${presetFieldsHtml}</div>
        </div>`;

      bodyHtml = `
        <div class="gw-efp-section">
          <div class="gw-efp-sec-head">
            <span class="gw-efp-sec-title">目标图层</span>
            <span class="gw-efp-sec-count">${layers.length} 个可编辑</span>
          </div>
          ${layerSearchHtml}
          <div class="gw-efp-layer-list" role="listbox" aria-label="目标可编辑图层">${layerItemsHtml}</div>
        </div>
        <div class="gw-efp-section">
          <div class="gw-efp-sec-head">
            <span class="gw-efp-sec-title">构造工具</span>
            <span class="gw-efp-sec-count">${geomLabel(kind)}要素 · ${tools.length} 种</span>
          </div>
          <div class="gw-efp-tool-grid">${toolCardsHtml}</div>
        </div>
        ${optHtml}
        ${presetAccHtml}`;
    }

    // Footer Status & Action Buttons
    let footHtml = "";
    if (isEditing && activeLayer && activeTool) {
      const pts = isLive ? (draw?.points?.length || 0) : 0;
      let statusText = "";
      if (activeLayer.visible === false && activeTool.mode !== "table" && activeTool.mode !== "coord") {
        statusText = `目标图层「${activeLayer.name}」已隐藏，请先点击上方“显示”按钮。`;
      } else if (activeTool.mode === "table") {
        statusText = `准备向「${activeLayer.name}」写入新属性行，可在上方填写预设属性。`;
      } else if (activeTool.mode === "coord") {
        statusText = `输入经纬度后点击“定位并创建点要素”即可在「${activeLayer.name}」中创建。`;
      } else if (!isLive) {
        statusText = `点击下方“开始绘制”或选择上方工具即可在地图上绘制。`;
      } else if (activeTool.mode === "single") {
        statusText = `绘制中：在地图上单击放置点要素（Esc 退出）。`;
      } else if (activeTool.mode === "freehand") {
        statusText = `绘制中：按住鼠标左键在地图上拖动，松开自动完成。`;
      } else if (["two-point", "rect", "circle", "ellipse", "regpoly"].includes(activeTool.mode)) {
        statusText = pts === 0
          ? `绘制中：单击地图确定${activeTool.mode === "circle" || activeTool.mode === "regpoly" ? "中心点" : "第一个点"}。`
          : `绘制中：移动鼠标预览形状，再次单击完成创建（右键撤销）。`;
      } else {
        const minPts = activeTool.geomKind === "polygon" ? 3 : 2;
        statusText = pts === 0
          ? `绘制中：单击地图添加顶点，双击完成（右键撤销一点）。`
          : `已放置 ${pts} 个顶点${pts >= minPts ? " · 双击或点击完成" : `（至少 ${minPts} 个）`}。`;
      }

      const canFinish = isLive && (
        (["multi", "ortho"].includes(activeTool.mode) && pts >= (activeTool.geomKind === "polygon" ? 3 : 2))
      );
      const canUndoPt = isLive && pts > 0;

      let btnsHtml = "";
      if (activeTool.mode === "table") {
        btnsHtml = `<button type="button" class="gw-efp-btn primary" data-efp-create-table>新增属性记录到草稿</button>`;
      } else if (activeTool.mode === "coord") {
        btnsHtml = `<button type="button" class="gw-efp-btn" data-efp-clear-preset>清空预设属性</button>`;
      } else if (!isLive) {
        btnsHtml = `<button type="button" class="gw-efp-btn primary" data-efp-start-draw ${activeLayer.visible === false ? "disabled" : ""}>开始在地图绘制</button>`;
      } else {
        btnsHtml = `
          <button type="button" class="gw-efp-btn" data-efp-undo-pt ${canUndoPt ? "" : "disabled"}>撤销一点</button>
          <button type="button" class="gw-efp-btn primary" data-efp-finish-draw ${canFinish ? "" : "disabled"}>完成绘制</button>
          <button type="button" class="gw-efp-btn sm" data-efp-cancel-draw>重置</button>`;
      }

      footHtml = `
        <div class="gw-efp-foot">
          <div class="gw-efp-status">
            <span class="gw-efp-status-dot ${isLive ? "is-live" : ""}"></span>
            <span>${esc(statusText)}</span>
          </div>
          <div class="gw-efp-btn-row">${btnsHtml}</div>
        </div>`;
    }

    host.innerHTML = `
      <div class="gw-efp" data-efp-kind="create">
        <div class="gw-efp-head">
          <span class="gw-efp-accent"></span>
          <span class="gw-efp-title">创建要素</span>
          <span class="gw-efp-pill ${isLive ? "is-live" : ""}">${isLive ? "绘制中" : (isEditing ? "就绪" : "未编辑")}</span>
          <div class="gw-efp-head-right">
            <button type="button" class="gw-efp-icon-btn" data-efp-refresh data-gw-tip-desc="刷新图层列表">${ICO.refresh}</button>
          </div>
        </div>
        <div class="gw-efp-body">${bodyHtml}</div>
        ${footHtml}
      </div>`;

    bindCreateEvents(host, activeLayer, activeTool);
  }

  function bindCreateEvents(host, activeLayer, activeTool) {
    const cs = createState();

    host.querySelector("[data-efp-refresh]")?.addEventListener("click", () => renderCreatePanel());
    host.querySelector("[data-efp-cmd='start-edit']")?.addEventListener("click", () => {
      void ed()?.handle?.("gis.ref-editor.g1-a1");
    });

    const search = host.querySelector("[data-efp-layer-search]");
    if (search) {
      search.addEventListener("input", () => {
        cs.layerFilter = search.value;
        renderCreatePanel();
        const next = host.querySelector("[data-efp-layer-search]");
        if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
      });
    }
    host.querySelector("[data-efp-layer-clear]")?.addEventListener("click", () => {
      cs.layerFilter = "";
      renderCreatePanel();
    });

    host.querySelectorAll("[data-efp-show-layer]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const lid = btn.dataset.efpShowLayer;
        const layer = (st()?.layers || []).find(l => l.id === lid);
        if (layer) {
          layer.visible = true;
          g()?.renderLayers?.();
          ed()?.onLayerVisibilityChanged?.();
          if (activeLayer?.id === lid && activeTool) activateCreateTool(layer, activeTool);
          renderCreatePanel();
        }
      });
    });

    host.querySelectorAll("[data-efp-layer]").forEach(item => {
      item.addEventListener("click", () => {
        const lid = item.dataset.efpLayer;
        const layer = insertableLayers().find(l => l.id === lid);
        if (!layer) return;
        cs.layerId = layer.id;
        ed()?.setActiveLayer?.(layer);
        const kind = geomKindOf(layer);
        const nextTool = currentToolDef(kind, cs.toolId);
        cs.toolId = nextTool?.id || null;
        activateCreateTool(layer, nextTool);
        renderCreatePanel();
      });
    });

    host.querySelectorAll("[data-efp-tool]").forEach(btn => {
      btn.addEventListener("click", () => {
        if (!activeLayer) return;
        const kind = geomKindOf(activeLayer);
        const tool = currentToolDef(kind, btn.dataset.efpTool);
        if (!tool) return;
        cs.toolId = tool.id;
        activateCreateTool(activeLayer, tool);
        renderCreatePanel();
      });
    });

    const sidesInput = host.querySelector("[data-efp-sides]");
    sidesInput?.addEventListener("change", () => {
      cs.regularSides = Math.max(3, Math.min(64, Math.round(Number(sidesInput.value) || 6)));
      renderCreatePanel();
    });
    host.querySelectorAll("[data-efp-side-preset]").forEach(btn => {
      btn.addEventListener("click", () => {
        cs.regularSides = Number(btn.dataset.efpSidePreset) || 6;
        renderCreatePanel();
      });
    });

    host.querySelector("[data-efp-fill-center]")?.addEventListener("click", () => {
      const center = rawMap()?.getCenter?.();
      if (!center) return;
      cs.coordLng = center.lng.toFixed(6);
      cs.coordLat = center.lat.toFixed(6);
      renderCreatePanel();
    });

    host.querySelectorAll("[data-efp-coord]").forEach(inp => {
      inp.addEventListener("input", () => {
        if (inp.dataset.efpCoord === "lng") cs.coordLng = inp.value;
        else cs.coordLat = inp.value;
      });
    });

    host.querySelector("[data-efp-create-coord]")?.addEventListener("click", async () => {
      if (!activeLayer) return;
      const lngEl = host.querySelector("[data-efp-coord='lng']");
      const latEl = host.querySelector("[data-efp-coord='lat']");
      const lng = Number(lngEl?.value);
      const lat = Number(latEl?.value);
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) {
        say("请输入有效的经度（-180~180）与纬度（-90~90）", true);
        return;
      }
      cs.coordLng = String(lng);
      cs.coordLat = String(lat);
      rawMap()?.easeTo?.({ center: [lng, lat], duration: 350 });
      await commitGeometry(activeLayer, { type: "Point", coordinates: [lng, lat] });
    });

    host.querySelector("[data-efp-toggle-preset]")?.addEventListener("click", () => {
      cs.presetOpen = !cs.presetOpen;
      host.querySelector("[data-efp-preset-acc]")?.classList.toggle("open", cs.presetOpen);
    });

    host.querySelectorAll("[data-efp-preset]").forEach(inp => {
      const update = () => {
        if (!activeLayer) return;
        if (!cs.presetValues[activeLayer.id]) cs.presetValues[activeLayer.id] = {};
        cs.presetValues[activeLayer.id][inp.dataset.efpPreset] = inp.value;
      };
      inp.addEventListener("input", update);
      inp.addEventListener("change", update);
    });

    host.querySelector("[data-efp-clear-preset]")?.addEventListener("click", () => {
      if (activeLayer) cs.presetValues[activeLayer.id] = {};
      renderCreatePanel();
    });

    host.querySelector("[data-efp-create-table]")?.addEventListener("click", async () => {
      if (!activeLayer) return;
      await commitGeometry(activeLayer, null);
    });

    host.querySelector("[data-efp-start-draw]")?.addEventListener("click", () => {
      if (activeLayer && activeTool) {
        activateCreateTool(activeLayer, activeTool);
        renderCreatePanel();
      }
    });

    host.querySelector("[data-efp-undo-pt]")?.addEventListener("click", () => {
      if (draw?.points?.length) {
        draw.points.pop();
        updatePreview();
        renderCreatePanel();
      }
    });

    host.querySelector("[data-efp-finish-draw]")?.addEventListener("click", () => {
      void finishCurrentDraw();
    });

    host.querySelector("[data-efp-cancel-draw]")?.addEventListener("click", () => {
      resetSketch(true);
    });
  }

  /* ── Render: Modify Feature Panel (修改要素) ────────────────────────────── */
  function resolveTargetEditableLayer(selectedList) {
    const editableSel = selectedList.filter(item => item.entry && ["clean", "dirty"].includes(item.entry.session?.state));
    if (editableSel.length) {
      const curId = st()?.active;
      const curMatch = editableSel.find(item => item.layer.id === curId);
      return (curMatch || editableSel[0]).layer;
    }
    const allEditable = ed()?.editableLayers?.() || [];
    const curId = st()?.active;
    return allEditable.find(l => l.id === curId) || allEditable[0] || null;
  }

  function renderModifyPanel() {
    const host = $("inspector-body");
    if (!host) return;
    const isEditing = Boolean(ed()?.isEditingActive?.());
    const ms = modifyState();
    const selectedList = ed()?.selectedByLayer?.() || [];
    const editableSel = selectedList.filter(item => item.entry && ["clean", "dirty"].includes(item.entry.session?.state));
    const totalSel = selectedList.reduce((acc, x) => acc + x.fids.length, 0);
    const totalEditableSel = editableSel.reduce((acc, x) => acc + x.fids.length, 0);
    const activeTool = window.GWInteraction?.activeTool || "";

    const q = (ms.filter || "").trim().toLowerCase();

    let bodyHtml = "";
    if (!isEditing) {
      bodyHtml = `
        <div class="gw-efp-empty">
          <div class="gw-efp-empty-ico">${ICO.vertices}</div>
          <div class="gw-efp-empty-title">尚未开启编辑会话</div>
          <div class="gw-efp-empty-desc">开启编辑后，可在此快速调用折点编辑、替换几何、移动旋转缩放、字段计算及跨图层删除工具。</div>
          <button type="button" class="gw-efp-btn primary sm" data-efp-cmd="start-edit">立即开启编辑</button>
        </div>`;
    } else {
      const chipsHtml = editableSel.length
        ? `<div class="gw-efp-sel-chips">
            ${editableSel.slice(0, 6).map(item => `
              <span class="gw-efp-sel-chip">
                <span class="gw-efp-sel-chip-dot" style="background:${esc(item.layer.color || "#197cae")}"></span>
                <span>${esc(item.layer.name)}</span>
                <span>${item.fids.length}</span>
              </span>`).join("")}
            ${editableSel.length > 6 ? `<span class="gw-efp-sel-chip">+${editableSel.length - 6} 图层</span>` : ""}
          </div>`
        : `<div class="gw-efp-sel-hint">${totalSel > 0 ? "当前选中要素不在可编辑图层中，请在可编辑图层中选择要素。" : "尚未选中可编辑要素，点击右侧按钮可在地图上选择。"}</div>`;

      const selCardHtml = `
        <div class="gw-efp-sel-card">
          <div class="gw-efp-sel-top">
            <span class="gw-efp-sel-title">当前可编辑选集（${totalEditableSel}）</span>
            <div style="display:flex;gap:4px">
              <button type="button" class="gw-efp-btn sm" data-efp-mod-select>要素选择</button>
              <button type="button" class="gw-efp-btn sm" data-efp-mod-clear ${totalSel ? "" : "disabled"}>清除</button>
            </div>
          </div>
          ${chipsHtml}
        </div>`;

      const searchHtml = `
        <div class="gw-efp-search-wrap">
          <span class="gw-efp-search-ico">${ICO.search}</span>
          <input type="text" class="gw-efp-search" data-efp-mod-search placeholder="搜索修改工具..." value="${esc(ms.filter)}">
          <button type="button" class="gw-efp-search-clear" data-efp-mod-clear-search ${ms.filter ? "" : "hidden"}>×</button>
        </div>`;

      const groupsHtml = MODIFY_GROUPS.map(group => {
        const items = q
          ? group.items.filter(it => (it.name + " " + it.sub).toLowerCase().includes(q))
          : group.items;
        if (!items.length) return "";
        return `
          <div class="gw-efp-section">
            <div class="gw-efp-sec-head">
              <span class="gw-efp-sec-title">${esc(group.title)}</span>
              <span class="gw-efp-sec-count">${items.length} 项</span>
            </div>
            <div class="gw-efp-mod-list">
              ${items.map(it => {
                const isActive = Boolean(it.activeTool && activeTool === it.activeTool);
                const disabled = !it.ready || (it.needsSel && totalEditableSel === 0);
                const badge = !it.ready
                  ? '<span class="gw-efp-mod-badge">后续批次</span>'
                  : (isActive ? '<span class="gw-efp-mod-badge is-ready">进行中</span>' : "");
                return `
                  <button type="button" class="gw-efp-mod-item ${isActive ? "active" : ""} ${!it.ready ? "is-planned" : ""} ${it.danger ? "is-danger" : ""}"
                    data-efp-mod-action="${esc(it.id)}" ${disabled ? "disabled" : ""}>
                    <span class="gw-efp-tool-ico">${it.icon}</span>
                    <span class="gw-efp-tool-meta">
                      <span class="gw-efp-tool-name">${esc(it.name)}</span>
                      <span class="gw-efp-tool-sub">${esc(it.sub)}</span>
                    </span>
                    ${badge}
                  </button>`;
              }).join("")}
            </div>
          </div>`;
      }).join("");

      bodyHtml = selCardHtml + searchHtml + (groupsHtml || '<div class="gw-efp-sel-hint" style="text-align:center;padding:12px">没有匹配的修改工具</div>');
    }

    const footHtml = isEditing ? `
      <div class="gw-efp-foot">
        <div class="gw-efp-status">
          <span class="gw-efp-status-dot ${totalEditableSel > 0 ? "is-live" : ""}"></span>
          <span>${totalEditableSel > 0 ? "点击工具将自动作用于当前选中要素所在的可编辑图层，所有修改进入草稿且支持撤销。" : "先在地图中选择要素后，移动/旋转/缩放/替换几何/删除等工具会自动解锁。"}</span>
        </div>
      </div>` : "";

    host.innerHTML = `
      <div class="gw-efp" data-efp-kind="modify">
        <div class="gw-efp-head">
          <span class="gw-efp-accent"></span>
          <span class="gw-efp-title">修改要素</span>
          <span class="gw-efp-pill">${totalEditableSel > 0 ? `已选 ${totalEditableSel}` : (isEditing ? "就绪" : "未编辑")}</span>
          <div class="gw-efp-head-right">
            <button type="button" class="gw-efp-icon-btn" data-efp-mod-refresh data-gw-tip-desc="刷新状态">${ICO.refresh}</button>
          </div>
        </div>
        <div class="gw-efp-body">${bodyHtml}</div>
        ${footHtml}
      </div>`;

    bindModifyEvents(host, selectedList);
  }

  function bindModifyEvents(host, selectedList) {
    const ms = modifyState();
    host.querySelector("[data-efp-mod-refresh]")?.addEventListener("click", () => renderModifyPanel());
    host.querySelector("[data-efp-cmd='start-edit']")?.addEventListener("click", () => {
      void ed()?.handle?.("gis.ref-editor.g1-a1");
    });

    host.querySelector("[data-efp-mod-select]")?.addEventListener("click", () => {
      void ed()?.handle?.("gis.ref-editor.g2-a1");
    });
    host.querySelector("[data-efp-mod-clear]")?.addEventListener("click", () => {
      void ed()?.handle?.("gis.ref-editor.g2-a3");
    });

    const search = host.querySelector("[data-efp-mod-search]");
    if (search) {
      search.addEventListener("input", () => {
        ms.filter = search.value;
        renderModifyPanel();
        const next = host.querySelector("[data-efp-mod-search]");
        if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
      });
    }
    host.querySelector("[data-efp-mod-clear-search]")?.addEventListener("click", () => {
      ms.filter = "";
      renderModifyPanel();
    });

    host.querySelectorAll("[data-efp-mod-action]").forEach(btn => {
      btn.addEventListener("click", () => {
        const actionId = btn.dataset.efpModAction;
        if (!actionId) return;
        const targetLayer = resolveTargetEditableLayer(selectedList);
        if (actionId === C_ATTR) {
          void ed()?.handle?.(C_ATTR);
          return;
        }
        if (actionId === C_DELETE) {
          void ed()?.handle?.(C_DELETE);
          return;
        }
        if (actionId === "editor.calculate") {
          if (!targetLayer) { say("请先选择可编辑图层中的要素", true); return; }
          ed()?.setActiveLayer?.(targetLayer);
          void ed()?.calculate?.(targetLayer);
          return;
        }
        if (targetLayer) {
          ed()?.setActiveLayer?.(targetLayer);
        }
        void ed()?.runCommandForLayer?.(actionId, targetLayer) ?? ed()?.handle?.(actionId);
        queueMicrotask(() => {
          if (window.GWRightDock?.isPanelVisible?.(MODIFY_PANEL_ID)) renderModifyPanel();
        });
      });
    });
  }

  /* ── Public API & GWRightDock Registration ──────────────────────────────── */
  function openCreate(preferredLayer = null) {
    registerDrawTool();
    ensurePointerInstalled();
    const cs = createState();
    const layers = insertableLayers();
    if (preferredLayer && layers.some(l => l.id === preferredLayer.id)) {
      cs.layerId = preferredLayer.id;
    } else if (!cs.layerId || !layers.some(l => l.id === cs.layerId)) {
      cs.layerId = layers[0]?.id || null;
    }
    const target = layers.find(l => l.id === cs.layerId) || null;
    if (target) {
      const kind = geomKindOf(target);
      const tool = currentToolDef(kind, cs.toolId);
      cs.toolId = tool?.id || null;
      if (tool && tool.mode !== "coord" && tool.mode !== "table" && target.visible !== false) {
        activateCreateTool(target, tool);
      }
    }
    window.GWRightDock?.openPanel?.(CREATE_PANEL_ID);
    return true;
  }

  function openModify() {
    window.GWRightDock?.openPanel?.(MODIFY_PANEL_ID);
    return true;
  }

  function onHideCreate() {
    if (draw && window.GWInteraction?.activeTool === DRAW_TOOL_ID) {
      window.GWInteraction.setTool("select", { silent: true });
    }
    resetSketch(false);
  }

  function onReleaseCreate(id) {
    const key = String(id || docId());
    if (draw && draw.docId === key) {
      if (window.GWInteraction?.activeTool === DRAW_TOOL_ID) {
        window.GWInteraction.setTool("select", { silent: true });
      }
      resetSketch(false);
    }
    docCreateStates.delete(key);
  }

  function onReleaseModify(id) {
    docModifyStates.delete(String(id || docId()));
  }

  function onBeforeSwitch() {
    if (draw) {
      if (window.GWInteraction?.activeTool === DRAW_TOOL_ID) {
        window.GWInteraction.setTool("select", { silent: true });
      }
      resetSketch(false);
    }
  }

  let refreshTimer = 0;
  function onStateChanged() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      if (window.GWRightDock?.isPanelVisible?.(CREATE_PANEL_ID)) renderCreatePanel();
      if (window.GWRightDock?.isPanelVisible?.(MODIFY_PANEL_ID)) renderModifyPanel();
    }, 30);
  }

  function registerPanels() {
    if (!window.GWRightDock?.register) return;
    window.GWRightDock.register({
      id: CREATE_PANEL_ID,
      title: "创建要素",
      desc: "选择可编辑图层与构造工具绘制要素",
      onRender: renderCreatePanel,
      onHide: onHideCreate,
      onRelease: onReleaseCreate
    });
    window.GWRightDock.register({
      id: MODIFY_PANEL_ID,
      title: "修改要素",
      desc: "几何编辑、移动变换与属性修改工具集",
      onRender: renderModifyPanel,
      onHide: null,
      onRelease: onReleaseModify
    });
  }

  function init() {
    registerPanels();
    registerDrawTool();
    ensurePointerInstalled();
  }

  document.addEventListener("gw:ui-ready", init);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }

  window.GWEditorFeaturePanels = Object.freeze({
    openCreate,
    openModify,
    renderCreatePanel,
    renderModifyPanel,
    onStateChanged,
    onBeforeSwitch,
    onDocumentClosed: id => {
      onReleaseCreate(id);
      onReleaseModify(id);
    }
  });
})();
