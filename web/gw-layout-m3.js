/* ZeroDesktop Cartography M3: Right Dock Property Panels, Surround & Content Elements, and Arrange Tools */
(() => {
  "use strict";
  if (window.GWLayoutM3) return;

  const L = () => window.GWLayouts;
  const PAPER_SWATCHES = [
    { hex: "#ffffff", name: "纯白" },
    { hex: "#fdfbf7", name: "暖象牙" },
    { hex: "#f7f3e9", name: "羊皮纸" },
    { hex: "#f1f5f9", name: "浅冷灰" },
    { hex: "#e2e8f0", name: "淡雾灰" },
    { hex: "#eff6ff", name: "浅蓝图" },
    { hex: "#ecfeff", name: "淡青纸" },
    { hex: "#f0fdf4", name: "淡绿纸" },
    { hex: "#fefce8", name: "淡米黄" },
    { hex: "#fdf2f8", name: "淡粉纸" },
    { hex: "#cbd5e1", name: "石板灰" },
    { hex: "#334155", name: "深灰板" },
    { hex: "#0f172a", name: "深海蓝" },
    { hex: "#020617", name: "午夜黑" },
  ];

  const ACCENT_SWATCHES = [
    "#0f172a", "#334155", "#64748b", "#94a3b8", "#e2e8f0", "#ffffff", "transparent",
    "#0284c7", "#0f766e", "#16a34a", "#ca8a04", "#ea580c", "#dc2626", "#7c3aed",
  ];

  let seqEl = 1;

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function ensureLayout() {
    const api = L();
    if (!api) return null;
    let layout = api.getActiveLayout();
    if (!layout) {
      layout = api.createLayout({ paper: "A4", orientation: "landscape" });
    }
    return layout;
  }

  function activePage(layout) {
    return layout.pages.find((p) => p.id === layout.activePageId) || layout.pages[0];
  }

  function findBoundMapFrame(layout, mapFrameId) {
    if (mapFrameId) {
      const exact = layout.elements.find((e) => e.id === mapFrameId && e.type === "mapFrame");
      if (exact) return exact;
    }
    const sel = L()?.getSelectedMapFrame?.(layout);
    if (sel) return sel;
    return layout.elements.find((e) => e.type === "mapFrame" && e.page_id === layout.activePageId)
      || layout.elements.find((e) => e.type === "mapFrame")
      || null;
  }

  function placeDefaultRect(page, wMm, hMm, offsetIdx = 0) {
    const [mt, mr, mb, ml] = page.margin_mm || [10, 10, 10, 10];
    const step = (offsetIdx % 6) * 5;
    const x = Math.min(page.width_mm - wMm - 4, ml + 8 + step);
    const y = Math.min(page.height_mm - hMm - 4, mt + 8 + step);
    return {
      x_mm: Number(Math.max(2, x).toFixed(2)),
      y_mm: Number(Math.max(2, y).toFixed(2)),
      width_mm: wMm,
      height_mm: hMm,
      rotation_deg: 0,
    };
  }

  function addElement(type, name, wMm, hMm, props = {}, frameStyle = {}) {
    const api = L();
    const layout = ensureLayout();
    if (!api || !layout) return null;
    const page = activePage(layout);
    const el = {
      id: api.uid(type.slice(0, 3)),
      type,
      page_id: page.id,
      name: `${name} ${seqEl++}`,
      geometry: placeDefaultRect(page, wMm, hMm, layout.elements.length),
      state: { locked: false, visible: true, z_index: layout.elements.length + 1 },
      frame_style: {
        border_color: frameStyle.border_color ?? "transparent",
        border_width_mm: frameStyle.border_width_mm ?? 0,
        background: frameStyle.background ?? "transparent",
      },
      props,
    };
    const prevSel = [...layout.selectedIds];
    api.executeCommand(layout, {
      label: `添加${name}`,
      doFn: () => { layout.elements.push(el); layout.selectedIds = [el.id]; },
      undoFn: () => { layout.elements = layout.elements.filter((x) => x.id !== el.id); layout.selectedIds = prevSel; },
    });
    openElementPropertiesPanel();
    api.toast(`已添加${name}`);
    return el;
  }

  // 《地籍图编制技术规范（试行）》附录A 常用地籍要素图式符号
  const CADASTRAL_APPENDIX_A_LEGEND = [
    { label: "地籍区界线", kind: "line", stroke: "rgb(239,191,255)", lineWidth: 2.2, dash: "8,3,2,3" },
    { label: "地籍子区界线", kind: "line", stroke: "rgb(239,191,255)", lineWidth: 1.5, dash: "5,3" },
    { label: "界址点", kind: "jzd", stroke: "#000000", fill: "#ffffff" },
    { label: "已登记集体所有权界址线", kind: "line", stroke: "rgb(255,0,0)", lineWidth: 2.2 },
    { label: "已登记使用权/宅基地界址线", kind: "line", stroke: "rgb(255,0,0)", lineWidth: 1.3 },
    { label: "土地承包经营权界址线", kind: "line", stroke: "rgb(255,150,122)", lineWidth: 1.3 },
    { label: "已调查未登记界址线", kind: "line", stroke: "rgb(255,200,0)", lineWidth: 1.3 },
    { label: "未调查未登记示意线", kind: "line", stroke: "rgb(180,180,0)", lineWidth: 1.3 },
    { label: "权属争议界线", kind: "line", stroke: "rgb(255,0,0)", lineWidth: 1.3, dash: "5,2.5" },
    { label: "自然资源登记单元界线", kind: "line", stroke: "rgb(0,255,0)", lineWidth: 2.6 },
    { label: "铁路与轨道交通用地", kind: "polygon", fill: "rgb(209,201,211)", stroke: "rgb(128,128,128)" },
    { label: "其他道路用地", kind: "polygon", fill: "rgb(222,222,221)", stroke: "rgb(128,128,128)" },
    { label: "水域", kind: "polygon", fill: "rgb(200,230,245)", stroke: "rgb(128,128,128)" },
    { label: "其他地类图斑界线", kind: "polygon", fill: "none", stroke: "rgb(128,128,128)" },
  ];

  // ---------- Surround Elements ----------
  function addLegend() {
    const layout = ensureLayout();
    if (!layout) return;
    const mf = findBoundMapFrame(layout);
    addElement("legend", "图例", 56, 42, {
      title: "图 例",
      title_pos: "top",
      show_divider: false,
      columns: 1,
      map_frame_id: mf?.id || null,
      font_size_pt: 8.5,
      text_color: "#0f172a",
    }, { background: "transparent", border_color: "transparent", border_width_mm: 0 });
  }

  function addScaleBar() {
    const layout = ensureLayout();
    if (!layout) return;
    const mf = findBoundMapFrame(layout);
    addElement("scaleBar", "比例尺", 66, 15, {
      map_frame_id: mf?.id || null,
      segments: 4,
      style: "gb_cadastral",
      unit: "auto",
      ratio_pos: "top",
      color: "#0f172a",
    }, { background: "transparent", border_color: "transparent", border_width_mm: 0 });
  }

  function northArrowSvg(style, color = "#0f172a") {
    if (style === "compass") {
      return `<svg viewBox="0 0 64 64" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
        <circle cx="32" cy="36" r="18" fill="none" stroke="${color}" stroke-width="2"/>
        <polygon points="32,14 37,36 32,32" fill="${color}"/>
        <polygon points="32,14 27,36 32,32" fill="none" stroke="${color}" stroke-width="1.5"/>
        <polygon points="32,58 36,36 32,40 28,36" fill="none" stroke="${color}" stroke-width="1.3"/>
        <text x="32" y="11" text-anchor="middle" font-size="11" font-weight="700" fill="${color}">N</text>
      </svg>`;
    }
    if (style === "minimal") {
      return `<svg viewBox="0 0 64 64" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
        <line x1="32" y1="54" x2="32" y2="18" stroke="${color}" stroke-width="2.4"/>
        <polygon points="32,12 24,25 40,25" fill="${color}"/>
        <text x="32" y="10" text-anchor="middle" font-size="11" font-weight="700" fill="${color}">N</text>
      </svg>`;
    }
    if (style === "star") {
      return `<svg viewBox="0 0 64 64" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
        <polygon points="32,14 36,32 54,36 36,40 32,58 28,40 10,36 28,32" fill="none" stroke="${color}" stroke-width="1.6"/>
        <polygon points="32,14 36,32 32,36" fill="${color}"/>
        <polygon points="54,36 36,40 32,36" fill="${color}"/>
        <polygon points="32,58 28,40 32,36" fill="${color}"/>
        <polygon points="10,36 28,32 32,36" fill="${color}"/>
        <text x="32" y="11" text-anchor="middle" font-size="11" font-weight="700" fill="${color}">N</text>
      </svg>`;
    }
    return `<svg viewBox="0 0 64 64" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
      <polygon points="32,14 45,54 32,45" fill="${color}"/>
      <polygon points="32,14 19,54 32,45" fill="#ffffff" stroke="${color}" stroke-width="1.8"/>
      <text x="32" y="11" text-anchor="middle" font-size="11" font-weight="700" fill="${color}">N</text>
    </svg>`;
  }

  const NORTH_ARROW_STYLES = [
    { id: "classic", name: "经典双翼", svg: northArrowSvg("classic", "currentColor") },
    { id: "compass", name: "罗盘指针", svg: northArrowSvg("compass", "currentColor") },
    { id: "minimal", name: "简约箭头", svg: northArrowSvg("minimal", "currentColor") },
    { id: "star", name: "四角星标", svg: northArrowSvg("star", "currentColor") },
  ];

  function openNorthArrowDialog() {
    const api = L();
    if (!api || !ensureLayout()) return;
    let chosen = "classic";
    api.openModal({
      title: "选择指北针样式",
      confirmText: "插入指北针",
      bodyHtml: `
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;">
          ${[
            ["classic", "经典双翼"],
            ["compass", "罗盘指针"],
            ["minimal", "简约箭头"],
            ["star", "四角星标"],
          ].map(([k, lbl]) => `
            <button type="button" class="gw-rdock-mini-btn${k === chosen ? " is-active" : ""}" data-na="${k}" style="height:82px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:6px;">
              <div style="width:42px;height:42px;">${northArrowSvg(k, "currentColor")}</div>
              <span>${lbl}</span>
            </button>
          `).join("")}
        </div>
      `,
      onMount: (root) => {
        root.querySelectorAll("[data-na]").forEach((btn) => {
          btn.addEventListener("click", () => {
            chosen = btn.dataset.na;
            root.querySelectorAll("[data-na]").forEach((b) => b.classList.toggle("is-active", b === btn));
          });
        });
      },
      onConfirm: () => {
        addElement("northArrow", "指北针", 18, 22, { style: chosen, color: "#0f172a" });
      },
    });
  }

  // ---------- Content Elements ----------
  const SHAPE_NAMES = {
    rectangle: "矩形", ellipse: "椭圆", triangle: "三角形",
    line: "直线", polyline: "折线", polygon: "多边形", arrow: "箭头", marker: "标记",
  };

  function addShape(kind) {
    const isLine = kind === "line" || kind === "arrow" || kind === "polyline";
    const isMarker = kind === "marker";
    addElement("shape", SHAPE_NAMES[kind] || "图形", isMarker ? 14 : (isLine ? 46 : 36), isMarker ? 14 : (isLine ? 14 : 24), {
      shape: kind,
      fill: isLine ? "transparent" : "rgba(14, 165, 233, 0.16)",
      stroke: "#0284c7",
      stroke_width_mm: 0.5,
      opacity: 1,
    });
  }

  function addText(isDynamic = false) {
    addElement("text", isDynamic ? "动态文本" : "文本", isDynamic ? 68 : 54, 14, {
      dynamic: Boolean(isDynamic),
      content: isDynamic ? "{{layout_name}} · 比例尺 {{scale}} · 第 {{page_number}}/{{page_count}} 页" : "双击编辑标题文本",
      font_size_pt: isDynamic ? 10 : 12,
      font_weight: "normal",
      align: isDynamic ? "left" : "center",
      color: "#0f172a",
      vertical: false,
    }, { background: "transparent", border_color: "transparent", border_width_mm: 0 });
  }

  async function addImage(presetPath) {
    if (!ensureLayout()) return;
    try {
      const picked = await window.GWUI?.pickLocalFile?.({
        title: "选择图片文件",
        allowedExtensions: [".png", ".jpg", ".jpeg", ".webp", ".svg", ".gif"],
        as: "dataUrl",
        presetPath,
      });
      if (!picked?.dataUrl) return;
      const src = String(picked.dataUrl);
      const img = new Image();
      img.onload = () => {
        const ratio = img.width && img.height ? img.width / img.height : 1.5;
        const w = 52;
        const h = Math.max(12, Math.min(90, Number((w / ratio).toFixed(2))));
        addElement("image", String(picked.name || "图片").replace(/\.[^.]+$/, "") || "图片", w, h, {
          src,
          fit: "contain",
          opacity: 1,
        }, { border_color: "#cbd5e1", border_width_mm: 0.2, background: "transparent" });
      };
      img.onerror = () => {
        L()?.toast?.("无法解码所选图片文件，请检查格式是否损坏", true);
      };
      img.src = src;
    } catch (err) {
      L()?.toast?.("插入图片失败：" + String(err?.message || err), true);
    }
  }

  function addBlankTable() {
    addElement("table", "表格", 76, 36, {
      rows: [
        ["", "", "", ""],
        ["", "", "", ""],
        ["", "", "", ""],
      ],
      has_header: false,
      font_size_pt: 8.5,
      header_bg: "transparent",
      border_color: "#64748b",
    }, { background: "#ffffff", border_color: "#64748b", border_width_mm: 0.25 });
  }

  async function importTableCsv(presetPath) {
    if (!ensureLayout()) return;
    try {
      const picked = await window.GWUI?.pickLocalFile?.({
        title: "导入表格数据 (CSV / TSV / TXT)",
        allowedExtensions: [".csv", ".tsv", ".txt"],
        as: "text",
        presetPath,
      });
      if (!picked?.text) return;
      const text = String(picked.text).trim();
      const sep = text.includes("\t") ? "\t" : ",";
      const rows = text.split(/\r?\n/).slice(0, 30).map((line) => line.split(sep).slice(0, 12).map((c) => c.trim().replace(/^"|"$/g, "")));
      if (!rows.length) return;
      addElement("table", String(picked.name || "导入表格").replace(/\.[^.]+$/, "") || "导入表格", 86, Math.max(24, Math.min(110, rows.length * 8.5)), {
        rows,
        has_header: true,
        font_size_pt: 8.5,
        header_bg: "#e2e8f0",
        border_color: "#64748b",
      }, { background: "#ffffff", border_color: "#64748b", border_width_mm: 0.25 });
    } catch (err) {
      L()?.toast?.("导入表格失败：" + String(err?.message || err), true);
    }
  }

  // ---------- Element Rendering ----------
  function resolveDynamicText(layout, page, raw) {
    const mf = findBoundMapFrame(layout);
    const doc = mf?.props?.map_id ? window.GWDocuments?.getDocument?.(mf.props.map_id) : window.GWDocuments?.getDocument?.();
    const pageIdx = Math.max(1, layout.pages.findIndex((p) => p.id === page.id) + 1);
    const scaleStr = mf ? L().formatScale(mf.props?.scale_denominator || 5000) : "1 : --";
    const today = new Date().toISOString().slice(0, 10);
    const sctx = window.GWLayoutM5?.getActiveSeriesContext?.(layout) || null;
    let out = String(raw || "")
      .replaceAll("{{layout_name}}", layout.name || "")
      .replaceAll("{{page_name}}", page.name || "")
      .replaceAll("{{page_number}}", String(pageIdx))
      .replaceAll("{{page_count}}", String(layout.pages.length))
      .replaceAll("{{date}}", today)
      .replaceAll("{{scale}}", scaleStr)
      .replaceAll("{{map_name}}", doc?.name || "未绑定地图")
      .replaceAll("{{page_index}}", String(pageIdx))
      .replaceAll("{{project_name}}", window.GWProject?.getCurrentName?.() || layout.name || "未命名工程")
      .replaceAll("{{crs}}", doc?.crs || "EPSG:4326 / CGCS2000")
      .replaceAll("{{author}}", "制图工作站")
      .replaceAll("{{extent}}", (() => {
        const b = mf && L().mapFrameRenderers?.get?.(mf.id)?.glMap?.getBounds?.();
        return b ? `${b.getWest().toFixed(4)},${b.getSouth().toFixed(4)} ~ ${b.getEast().toFixed(4)},${b.getNorth().toFixed(4)}` : "--";
      })())
      .replaceAll("{{series_name}}", sctx?.name ?? "")
      .replaceAll("{{series_index}}", sctx ? String(sctx.index) : String(pageIdx))
      .replaceAll("{{series_count}}", sctx ? String(sctx.count) : String(layout.pages.length));
    if (sctx?.properties) {
      out = out.replace(/\{\{field:([^}]+)\}\}/g, (_, k) => {
        const val = sctx.properties[k.trim()];
        return val === undefined || val === null ? "" : String(val);
      });
    }
    return out;
  }

  function niceScaleMetric(scaleDenom, maxBarMm, unit = "auto", segments = 4) {
    const segs = Math.max(2, Math.min(6, Number(segments) || 4));
    const maxMeters = (scaleDenom * maxBarMm) / 1000;
    const rawStep = maxMeters / segs;
    const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawStep))));
    const norm = rawStep / pow10;
    const nice = norm >= 5 ? 5 : norm >= 2 ? 2 : 1;
    const segMeters = nice * pow10;
    const totalMeters = segMeters * segs;
    const barMm = (totalMeters * 1000) / Math.max(1, scaleDenom);
    const useKm = unit === "m" ? false : (unit === "km" ? totalMeters >= 100 : totalMeters >= 1000);
    const unitLabel = useKm ? "km" : "m";
    const fmtNum = (m) => useKm ? `${Number((m / 1000).toFixed(2))}` : `${Math.round(m)}`;
    const fmt = (m) => `${fmtNum(m)} ${unitLabel}`;
    return { segMeters, totalMeters, barMm, segs, unitLabel, fmtNum, fmt };
  }

  const FONT_OPTIONS = [
    { label: "细等线体（国标）", value: "'DengXian','Microsoft YaHei',sans-serif" },
    { label: "宋体（国标区号/图名）", value: "'SimSun','Songti SC',serif" },
    { label: "黑体", value: "'SimHei','Microsoft YaHei',sans-serif" },
    { label: "微软雅黑", value: "'Microsoft YaHei','PingFang SC',sans-serif" },
    { label: "仿宋", value: "'FangSong','STFangsong',serif" },
    { label: "楷体", value: "'KaiTi','STKaiti',serif" },
    { label: "等宽数字 (Consolas)", value: "Consolas,'Courier New',monospace" },
  ];

  function fontSelectOptions(cur) {
    const c = String(cur || "");
    return FONT_OPTIONS.map((o) =>
      `<option value="${esc(o.value)}"${c === o.value ? " selected" : ""}>${o.label}</option>`
    ).join("");
  }

  function resolveLegendItems(layout, el) {
    const p = el.props || {};
    const customItems = Array.isArray(p.custom_items) ? p.custom_items : [];
    const mode = p.source_mode || (customItems.length ? "custom" : "auto");
    if (mode === "custom") return customItems;

    const mf = findBoundMapFrame(layout, p.map_frame_id);
    const doc = mf?.props?.map_id ? window.GWDocuments?.getDocument?.(mf.props.map_id) : window.GWDocuments?.getDocument?.();
    const overrides = mf?.props?.layer_overrides || {};
    const hiddenSet = new Set(Array.isArray(p.hidden_layers) ? p.hidden_layers : []);
    const aliases = p.layer_aliases || {};
    const symOv = p.layer_symbol_overrides || {};
    const rawVisible = (doc?.layers || []).filter((lyr) => {
      if (!lyr || lyr.kind === "table") return false;
      if (hiddenSet.has(lyr.id)) return false;
      const ov = overrides[lyr.id];
      return ov && Object.hasOwn(ov, "visible") ? Boolean(ov.visible) : Boolean(lyr.visible);
    });
    const hideEmpty = p.hide_empty_layers !== false;
    const nonEmpty = rawVisible.filter((lyr) => {
      if (lyr.kind === "raster") return true;
      const cnt = lyr.count ?? lyr.featureCount ?? lyr.sourceCount;
      return cnt === undefined || cnt === null || Number(cnt) > 0;
    });
    const visibleLayers = (hideEmpty && nonEmpty.length > 0) ? nonEmpty : rawVisible;
    const dynamicItems = [];
    for (const lyr of visibleLayers) {
      const ov = symOv[lyr.id] || {};
      const hasManualOv = Object.keys(ov).length > 0;
      const defaultKind = lyr.kind === "point" ? "point" : (lyr.kind === "line" ? "line" : "polygon");
      const baseColor = lyr.kind === "raster" ? "#94a3b8" : (lyr.color || "#1684b8");
      const symFillOp = Number.isFinite(lyr.symbolFillOpacity) ? lyr.symbolFillOpacity : 1;
      const alpha = Number.isFinite(lyr.opacity) ? Math.max(0.1, Math.min(1, lyr.opacity * symFillOp)) : (defaultKind === "polygon" ? 0.35 : 1);
      const rbRules = (!hasManualOv && lyr.ruleBased?.enabled && Array.isArray(lyr.ruleBased.rules) && lyr.ruleBased.rules.length)
        ? lyr.ruleBased.rules.filter((r) => r && r.enabled !== false)
        : null;
      if (rbRules) {
        for (const r of rbRules) {
          const scaleNote = (r.minScale || r.maxScale)
            ? ` (${r.minScale ? `1:${r.minScale}` : ""}${r.minScale && r.maxScale ? "~" : ""}${r.maxScale ? `1:${r.maxScale}` : ""})`
            : "";
          dynamicItems.push({
            layerId: lyr.id,
            label: `${r.label || r.expr}${scaleNote}`,
            kind: defaultKind,
            fill: r.color || baseColor,
            fillOpacity: 0.78,
            stroke: r.strokeColor || r.color || baseColor,
            lineWidth: 1.0,
            dash: "",
            symbolIR: null,
          });
        }
        continue;
      }
      let catItems = null;
      if (!hasManualOv && lyr.categorized && Array.isArray(lyr.categorized.items) && lyr.categorized.items.length) {
        const visList = p.only_visible_in_extent ? p._visible_values_map?.[lyr.id] : null;
        if (Array.isArray(visList) && visList.length) {
          const visSet = new Set(visList.map((v) => String(v)));
          const filtered = lyr.categorized.items.filter((ci) => visSet.has(String(ci.value ?? "")));
          catItems = filtered.length ? filtered : lyr.categorized.items.slice(0, 24);
        } else {
          catItems = lyr.categorized.items.slice(0, 24);
        }
      }
      if (catItems) {
        for (const ci of catItems) {
          const val = String(ci.value ?? "");
          const catIr = lyr.categorizedSymbols?.[val] || null;
          const catLabel = ci.label ? `${ci.label}` : val;
          dynamicItems.push({
            layerId: lyr.id,
            label: catLabel,
            kind: defaultKind,
            fill: ci.color || baseColor,
            fillOpacity: 0.72,
            stroke: ci.color || baseColor,
            lineWidth: 1.0,
            dash: "",
            symbolIR: catIr,
          });
        }
      } else {
        const irLine = lyr.symbolIR?.layers?.find((l) => (l.kind === "simple_line" || l.kind === "marker_line" || l.kind === "hash_line") && !l.nullColor);
        const irDash = Array.isArray(irLine?.dash) && irLine.dash.length ? irLine.dash.map((v) => Math.max(1, Math.min(6, Number(v) * 0.7)).toFixed(1)).join(",") : "";
        dynamicItems.push({
          layerId: lyr.id,
          label: aliases[lyr.id] || lyr.name,
          kind: ov.kind || defaultKind,
          fill: ov.fill || baseColor,
          fillOpacity: ov.fillOpacity !== undefined ? ov.fillOpacity : (defaultKind === "polygon" ? alpha : 1),
          stroke: ov.stroke || lyr.strokeColor || (defaultKind === "line" ? baseColor : baseColor),
          lineWidth: ov.lineWidth || (Number.isFinite(lyr.weight) ? Math.max(0.8, Math.min(4, lyr.weight)) : 1.4),
          dash: ov.dash || irDash,
          symbolIR: !hasManualOv ? (lyr.symbolIR || null) : null,
        });
      }
    }
    return mode === "hybrid" ? dynamicItems.concat(customItems) : dynamicItems;
  }

  function renderLegendSwatchSvg(item, swW = 20, swH = 12) {
    const k = item.kind || "polygon";
    const w0 = Math.max(12, Math.round(swW));
    const h0 = Math.max(8, Math.round(swH));
    if (item.symbolIR?.layers?.length && window.GWDecor07?.renderSwatchDataUrl) {
      const dataUrl = window.GWDecor07.renderSwatchDataUrl(item.symbolIR, k, w0, h0, item.fill || item.color || "", item.fillOpacity ?? 0.65);
      if (dataUrl) {
        return `<img src="${dataUrl}" width="${w0}" height="${h0}" alt="" style="flex:none;display:block;width:${w0}px;height:${h0}px;border-radius:1.5px;"/>`;
      }
    }
    const sw = Math.max(0.8, Number(item.lineWidth || 1.6));
    const dash = item.dash ? ` stroke-dasharray="${item.dash}"` : "";
    const w = Math.max(12, Math.round(swW));
    const h = Math.max(8, Math.round(swH));
    const fop = item.fillOpacity !== undefined ? ` fill-opacity="${Number(item.fillOpacity).toFixed(2)}"` : "";
    if (k === "jzd") {
      return `<svg width="${w}" height="${h}" viewBox="0 0 20 12" style="flex:none;display:block;"><circle cx="10" cy="6" r="4.2" fill="${item.fill || "#ffffff"}" stroke="${item.stroke || "#000000"}" stroke-width="1.1"/><circle cx="10" cy="6" r="1.1" fill="${item.stroke || "#000000"}"/></svg>`;
    }
    if (k === "point") {
      return `<svg width="${w}" height="${h}" viewBox="0 0 20 12" style="flex:none;display:block;"><circle cx="10" cy="6" r="3.6" fill="${item.fill || item.color || "#1684b8"}"${fop} stroke="${item.stroke || "rgba(15,23,42,0.45)"}" stroke-width="0.9"/></svg>`;
    }
    if (k === "line") {
      return `<svg width="${w}" height="${h}" viewBox="0 0 20 12" style="flex:none;display:block;"><line x1="1" y1="6" x2="19" y2="6" stroke="${item.stroke || item.color || "#0f172a"}" stroke-width="${sw}"${dash}/></svg>`;
    }
    const fill = item.fill || item.color || "#1684b8";
    const stroke = item.stroke || "rgba(15,23,42,0.45)";
    return `<svg width="${w}" height="${h}" viewBox="0 0 20 12" style="flex:none;display:block;"><rect x="1.5" y="1.5" width="17" height="9" rx="1" fill="${fill}"${fop} stroke="${stroke}" stroke-width="1.0"${dash}/></svg>`;
  }

  function renderElement(layout, page, el, box, pxPerMm) {
    const inner = document.createElement("div");
    inner.className = "gw-mf-inner";
    inner.style.background = el.frame_style?.background || "transparent";
    const bw = Number(el.frame_style?.border_width_mm || 0);
    if (bw > 0 && el.frame_style?.border_color && el.frame_style.border_color !== "transparent") {
      inner.style.border = `${Math.max(0.5, bw * pxPerMm)}px solid ${el.frame_style.border_color}`;
    }

    if (el.type === "text") {
      const div = document.createElement("div");
      div.className = "gw-el-text-body";
      div.style.fontFamily = el.props?.font_family || "'DengXian','Microsoft YaHei',sans-serif";
      div.style.fontSize = ((Number(el.props?.font_size_pt) || 12) * 96 / 72) + "px";
      div.style.fontWeight = el.props?.font_weight || "normal";
      div.style.fontStyle = el.props?.font_style || "normal";
      div.style.textAlign = el.props?.align || "left";
      div.style.lineHeight = String(el.props?.line_height || 1.35);
      if (Number(el.props?.letter_spacing_mm || 0) > 0) {
        div.style.letterSpacing = (Number(el.props.letter_spacing_mm) * pxPerMm).toFixed(1) + "px";
      }
      if (Number(el.props?.padding_mm || 0) > 0) {
        div.style.padding = (Number(el.props.padding_mm) * pxPerMm).toFixed(1) + "px";
      }
      const va = el.props?.valign || "top";
      if (va === "middle" || va === "bottom") {
        div.style.display = "flex";
        div.style.flexDirection = "column";
        div.style.justifyContent = va === "middle" ? "center" : "flex-end";
      }
      if (el.props?.vertical) {
        div.style.writingMode = "vertical-rl";
        div.style.textOrientation = "upright";
        div.style.display = "flex";
        div.style.flexDirection = "row";
        div.style.alignItems = "center";
        div.style.justifyContent = va === "middle" ? "center" : (va === "bottom" ? "flex-end" : "flex-start");
      }
      if (el.props?.halo) {
        div.style.textShadow = "0 0 2px #fff, 0 0 3px #fff, 1px 0 0 #fff, -1px 0 0 #fff, 0 1px 0 #fff, 0 -1px 0 #fff";
      }
      div.style.color = el.props?.color || "#0f172a";
      div.textContent = el.props?.dynamic
        ? resolveDynamicText(layout, page, el.props?.content)
        : (el.props?.content || "");
      inner.appendChild(div);
    } else if (el.type === "northArrow") {
      const mf = findBoundMapFrame(layout, el.props?.map_frame_id);
      const mapBearing = Number(mf?.props?.bearing || 0);
      const rawSvg = el.props?.custom_svg ? el.props.custom_svg : northArrowSvg(el.props?.style || "classic", el.props?.color || "#0f172a");
      inner.innerHTML = mapBearing
        ? `<div style="width:100%;height:100%;transform:rotate(${(-mapBearing).toFixed(1)}deg);transform-origin:center center;">${rawSvg}</div>`
        : rawSvg;
    } else if (el.type === "scaleBar") {
      const mf = findBoundMapFrame(layout, el.props?.map_frame_id);
      const scaleDenom = Number(el.props?.scale_override) > 0 ? Number(el.props.scale_override) : (mf?.props?.scale_denominator || 5000);
      const wPx = el.geometry.width_mm * pxPerMm;
      const hPx = el.geometry.height_mm * pxPerMm;
      const availMm = Math.max(18, el.geometry.width_mm - 12);
      const unit = el.props?.unit || "auto";
      const sbStyle = el.props?.style || "gb_cadastral";
      const segs = Math.max(2, Math.min(6, Number(el.props?.segments) || 4));
      const subCount = Math.max(2, Math.min(10, Number(el.props?.subdivisions) || 5));
      const ratioPos = el.props?.ratio_pos || (sbStyle === "gb_cadastral" ? "top" : "bottom");
      const color = el.props?.color || "#0f172a";
      const sbFont = el.props?.font_family || "'DengXian','Segoe UI','Microsoft YaHei',sans-serif";
      const tickFs = Math.max(7, (Number(el.props?.font_size_pt || 7) * 96) / 72);
      const ratioFs = Math.max(8, (Number(el.props?.ratio_font_size_pt || 8.5) * 96) / 72);
      const barH = Math.max(3, Number(el.props?.bar_height_mm || 1.7) * pxPerMm);
      const ratioTxt = L().formatScale(scaleDenom);

      if (sbStyle === "numeric") {
        inner.innerHTML = `<svg width="100%" height="100%" style="display:block;font-family:'SimSun','Microsoft YaHei',serif;">
          <text x="${(wPx / 2).toFixed(1)}" y="${(hPx / 2 + 4).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="700" fill="${color}">${ratioTxt}</text>
        </svg>`;
      } else {
        const { segMeters, barMm, unitLabel, fmtNum, fmt } = niceScaleMetric(scaleDenom, availMm, unit, segs);
        const segPx = (barMm / segs) * pxPerMm;
        const totalPx = segPx * segs;
        const startX = Math.max(10, (wPx - totalPx) / 2);
        const barY = ratioPos === "top" ? 26 : 18;
        let marks = "";
        let labels = "";

        if (sbStyle === "gb_cadastral") {
          // 国标地籍直线比例尺：左侧首段10等分细刻度 + 主段黑白交替双线
          // subCount from el.props.subdivisions
          const subW = segPx / subCount;
          for (let s = 0; s < subCount; s++) {
            const sx = startX + s * subW;
            marks += `<rect x="${sx.toFixed(2)}" y="${barY}" width="${subW.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${s % 2 === 0 ? color : "#ffffff"}" stroke="${color}" stroke-width="0.7"/>`;
            marks += `<rect x="${sx.toFixed(2)}" y="${(barY + barH / 2).toFixed(2)}" width="${subW.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${s % 2 === 1 ? color : "#ffffff"}" stroke="${color}" stroke-width="0.7"/>`;
          }
          for (let i = 1; i < segs; i++) {
            const x = startX + i * segPx;
            marks += `<rect x="${x.toFixed(2)}" y="${barY}" width="${segPx.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${i % 2 === 1 ? color : "#ffffff"}" stroke="${color}" stroke-width="0.8"/>`;
            marks += `<rect x="${x.toFixed(2)}" y="${(barY + barH / 2).toFixed(2)}" width="${segPx.toFixed(2)}" height="${(barH / 2).toFixed(2)}" fill="${i % 2 === 0 ? color : "#ffffff"}" stroke="${color}" stroke-width="0.8"/>`;
          }
          // Tick labels: left edge = segMeters, tick 1 = 0, ticks 2..segs = (i-1)*segMeters
          labels += `<text x="${startX.toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">${fmtNum(segMeters)}</text>`;
          labels += `<text x="${(startX + segPx).toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">0</text>`;
          for (let i = 2; i <= segs; i++) {
            const x = startX + i * segPx;
            const val = fmtNum(segMeters * (i - 1)) + (i === segs ? ` ${unitLabel}` : "");
            labels += `<text x="${x.toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">${val}</text>`;
          }
        } else if (sbStyle === "double_alternating") {
          labels += `<text x="${startX.toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">0</text>`;
          for (let i = 0; i < segs; i++) {
            const x = startX + i * segPx;
            marks += `<rect x="${x.toFixed(2)}" y="${barY}" width="${segPx.toFixed(2)}" height="3.5" fill="${i % 2 === 0 ? color : "#ffffff"}" stroke="${color}" stroke-width="0.8"/>`;
            marks += `<rect x="${x.toFixed(2)}" y="${barY + 3.5}" width="${segPx.toFixed(2)}" height="3.5" fill="${i % 2 === 1 ? color : "#ffffff"}" stroke="${color}" stroke-width="0.8"/>`;
            if (i === segs - 1 || (segs >= 4 && i === Math.floor(segs / 2) - 1)) {
              labels += `<text x="${(x + segPx).toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">${fmt(segMeters * (i + 1))}</text>`;
            }
          }
        } else if (sbStyle === "stepped") {
          labels += `<text x="${startX.toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">0</text>`;
          marks += `<line x1="${startX}" y1="${barY + 6}" x2="${startX + totalPx}" y2="${barY + 6}" stroke="${color}" stroke-width="1.2"/>`;
          for (let i = 0; i < segs; i++) {
            const x = startX + i * segPx;
            if (i % 2 === 0) marks += `<rect x="${x.toFixed(2)}" y="${barY + 1}" width="${segPx.toFixed(2)}" height="5" fill="${color}"/>`;
            marks += `<line x1="${x.toFixed(2)}" y1="${barY}" x2="${x.toFixed(2)}" y2="${barY + 6}" stroke="${color}" stroke-width="1"/>`;
            if (i === segs - 1 || i === Math.floor(segs / 2) - 1) {
              labels += `<text x="${(x + segPx).toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">${fmt(segMeters * (i + 1))}</text>`;
            }
          }
          marks += `<line x1="${(startX + totalPx).toFixed(2)}" y1="${barY}" x2="${(startX + totalPx).toFixed(2)}" y2="${barY + 6}" stroke="${color}" stroke-width="1"/>`;
        } else if (sbStyle === "gb_b3_line") {
          // 国标 B.3 单线刻度尺（纯单水平基线 + 8等分短刻度 + 0/中/末加高主刻度，无黑白填块）
          const subTicks = Math.max(4, segs * 2);
          const subPx = totalPx / subTicks;
          const baseY = barY + Math.max(4, barH);
          const majorH = Math.max(5.5, barH * 1.15);
          const minorH = Math.max(3.0, barH * 0.6);
          marks += `<line x1="${startX.toFixed(2)}" y1="${baseY.toFixed(2)}" x2="${(startX + totalPx).toFixed(2)}" y2="${baseY.toFixed(2)}" stroke="${color}" stroke-width="1.2" stroke-linecap="square"/>`;
          for (let i = 0; i <= subTicks; i++) {
            const x = startX + i * subPx;
            const isMajor = (i === 0 || i === subTicks || i === Math.floor(subTicks / 2));
            const topY = baseY - (isMajor ? majorH : minorH);
            marks += `<line x1="${x.toFixed(2)}" y1="${topY.toFixed(2)}" x2="${x.toFixed(2)}" y2="${baseY.toFixed(2)}" stroke="${color}" stroke-width="${isMajor ? 1.2 : 0.9}"/>`;
            if (i === 0) {
              labels += `<text x="${x.toFixed(1)}" y="${(topY - 3).toFixed(1)}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">0</text>`;
            } else if (i === Math.floor(subTicks / 2)) {
              labels += `<text x="${x.toFixed(1)}" y="${(topY - 3).toFixed(1)}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">${fmtNum(segMeters * segs / 2)}</text>`;
            } else if (i === subTicks) {
              labels += `<text x="${x.toFixed(1)}" y="${(topY - 3).toFixed(1)}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">${fmt(segMeters * segs)}</text>`;
            }
          }
        } else if (sbStyle === "line") {
          labels += `<text x="${startX.toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">0</text>`;
          marks += `<line x1="${startX}" y1="${barY + 6}" x2="${startX + totalPx}" y2="${barY + 6}" stroke="${color}" stroke-width="1.6" stroke-linecap="square"/>`;
          for (let i = 0; i <= segs; i++) {
            const x = startX + i * segPx;
            const topY = (i === 0 || i === segs || i === Math.floor(segs / 2)) ? (barY - 1) : (barY + 2);
            marks += `<line x1="${x.toFixed(2)}" y1="${topY}" x2="${x.toFixed(2)}" y2="${barY + 6}" stroke="${color}" stroke-width="${i % 2 === 0 ? 1.4 : 1.0}"/>`;
            if (i === segs || i === Math.floor(segs / 2)) {
              labels += `<text x="${x.toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">${fmt(segMeters * i)}</text>`;
            }
          }
        } else {
          labels += `<text x="${startX.toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">0</text>`;
          for (let i = 0; i < segs; i++) {
            const x = startX + i * segPx;
            marks += `<rect x="${x.toFixed(2)}" y="${barY}" width="${segPx.toFixed(2)}" height="6.5" fill="${i % 2 === 0 ? color : "#ffffff"}" stroke="${color}" stroke-width="0.9"/>`;
            if (i === segs - 1 || i === Math.floor(segs / 2) - 1) {
              labels += `<text x="${(x + segPx).toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="${tickFs.toFixed(1)}" fill="${color}">${fmt(segMeters * (i + 1))}</text>`;
            }
          }
        }

        const ratioSvg = ratioPos === "none" ? "" : (ratioPos === "top"
          ? `<text x="${(startX + totalPx / 2).toFixed(1)}" y="11" text-anchor="middle" font-size="${ratioFs.toFixed(1)}" font-weight="600" fill="${color}">${ratioTxt}</text>`
          : `<text x="${(startX + totalPx / 2).toFixed(1)}" y="${(barY + 18).toFixed(1)}" text-anchor="middle" font-size="${ratioFs.toFixed(1)}" font-weight="600" fill="${color}">${ratioTxt}</text>`);
        inner.innerHTML = `<svg width="100%" height="100%" style="display:block;font-family:${sbFont};">
          ${ratioSvg}${labels}${marks}
        </svg>`;
      }
    } else if (el.type === "legend") {
      const renderItems = resolveLegendItems(layout, el);
      const wrap = document.createElement("div");
      const titlePos = el.props?.title_pos || "top";
      wrap.className = "gw-el-legend-box" + (titlePos === "left" ? " is-title-left" : "");
      wrap.style.color = el.props?.text_color || "#0f172a";
      wrap.style.fontFamily = el.props?.font_family || "'DengXian','Microsoft YaHei',sans-serif";
      const padMm = Number(el.props?.padding_mm ?? 1.5);
      wrap.style.padding = `${(padMm * pxPerMm).toFixed(1)}px`;
      const fsPx = ((Number(el.props?.font_size_pt) || 8.5) * 96) / 72;
      const titleFsPx = el.props?.title_font_size_pt ? ((Number(el.props.title_font_size_pt) * 96) / 72) : (fsPx + 1.4);
      const cols = Math.max(1, Math.min(8, Number(el.props?.columns) || 1));
      const rowGapPx = (Number(el.props?.row_gap_mm ?? 1.2) * pxPerMm).toFixed(1);
      const colGapPx = (Number(el.props?.col_gap_mm ?? 3.0) * pxPerMm).toFixed(1);
      const swW = (Number(el.props?.swatch_w_mm ?? 5.5) * pxPerMm);
      const swH = (Number(el.props?.swatch_h_mm ?? 3.2) * pxPerMm);
      const titleText = el.props?.title ?? "图 例";
      const titleHtml = (titlePos === "none" || !titleText)
        ? ""
        : `<div class="gw-el-legend-title${el.props?.show_divider ? " has-divider" : ""}" style="font-size:${titleFsPx.toFixed(1)}px;">${esc(titleText)}</div>`;
      const itemsHtml = renderItems.length
        ? `<div class="gw-el-legend-grid" style="grid-template-columns:repeat(${cols},minmax(0,1fr));row-gap:${rowGapPx}px;column-gap:${colGapPx}px;">` + renderItems.map((it) =>
            `<div class="gw-el-legend-item" style="font-size:${fsPx.toFixed(1)}px;">${renderLegendSwatchSvg(it, swW, swH)}<span>${esc(it.label)}</span></div>`
          ).join("") + `</div>`
        : `<div style="font-size:11px;opacity:0.65;">当前无可见图层（添加地图图层将自动同步，或右侧载入国标图式）</div>`;
      wrap.innerHTML = titleHtml + itemsHtml;
      inner.appendChild(wrap);
    } else if (el.type === "shape") {
      const fill = el.props?.fill || "rgba(14,165,233,0.16)";
      const stroke = el.props?.stroke || "#0284c7";
      const sw = Math.max(0.8, (Number(el.props?.stroke_width_mm) || 0.5) * pxPerMm);
      const op = Number(el.props?.opacity ?? 1);
      const dashMap = { dashed: "6,4", dotted: "2,3", dashdot: "8,3,2,3" };
      const dashAttr = dashMap[el.props?.line_style] ? ` stroke-dasharray="${dashMap[el.props.line_style]}"` : "";
      const k = el.props?.shape || "rectangle";
      const isHollow = fill === "transparent" || fill === "none" || k === "line" || k === "polyline";
      if (isHollow && box) box.classList.add("is-hollow-shape");
      const hitSw = Math.max(10, sw + 6);
      let shapeMarkup = `<rect class="gw-shape-hit" x="2" y="2" width="96" height="96" fill="none" stroke="transparent" stroke-width="${hitSw}" vector-effect="non-scaling-stroke"/><rect data-shape-stroke="1" x="2" y="2" width="96" height="96" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" vector-effect="non-scaling-stroke"${dashAttr}/>`;
      if (k === "ellipse") shapeMarkup = `<ellipse class="gw-shape-hit" cx="50" cy="50" rx="48" ry="48" fill="none" stroke="transparent" stroke-width="${hitSw}" vector-effect="non-scaling-stroke"/><ellipse data-shape-stroke="1" cx="50" cy="50" rx="48" ry="48" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" vector-effect="non-scaling-stroke"${dashAttr}/>`;
      else if (k === "triangle") shapeMarkup = `<polygon class="gw-shape-hit" points="50,3 97,97 3,97" fill="none" stroke="transparent" stroke-width="${hitSw}" vector-effect="non-scaling-stroke"/><polygon data-shape-stroke="1" points="50,3 97,97 3,97" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" vector-effect="non-scaling-stroke"${dashAttr}/>`;
      else if (k === "line") shapeMarkup = `<line class="gw-shape-hit" x1="2" y1="50" x2="98" y2="50" stroke="transparent" stroke-width="${hitSw}" vector-effect="non-scaling-stroke"/><line data-shape-stroke="1" x1="2" y1="50" x2="98" y2="50" stroke="${stroke}" stroke-width="${sw}" vector-effect="non-scaling-stroke"${dashAttr}/>`;
      else if (k === "polyline") shapeMarkup = `<polyline class="gw-shape-hit" points="4,82 36,24 68,72 96,18" fill="none" stroke="transparent" stroke-width="${hitSw}" vector-effect="non-scaling-stroke"/><polyline data-shape-stroke="1" points="4,82 36,24 68,72 96,18" fill="none" stroke="${stroke}" stroke-width="${sw}" vector-effect="non-scaling-stroke"${dashAttr}/>`;
      else if (k === "polygon") shapeMarkup = `<polygon class="gw-shape-hit" points="22,6 84,12 96,62 56,95 8,74" fill="none" stroke="transparent" stroke-width="${hitSw}" vector-effect="non-scaling-stroke"/><polygon data-shape-stroke="1" points="22,6 84,12 96,62 56,95 8,74" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" vector-effect="non-scaling-stroke"${dashAttr}/>`;
      else if (k === "arrow") shapeMarkup = `<line x1="4" y1="50" x2="86" y2="50" stroke="${stroke}" stroke-width="${sw}" vector-effect="non-scaling-stroke"${dashAttr}/><polygon points="98,50 80,32 80,68" fill="${stroke}"/>`;
      else if (k === "marker") shapeMarkup = `<path d="M50,6 C30,6 16,20 16,38 C16,62 50,96 50,96 C50,96 84,62 84,38 C84,20 70,6 50,6 Z" fill="${stroke}"/><circle cx="50" cy="38" r="13" fill="#ffffff"/>`;
      inner.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="${k === "marker" ? "xMidYMid meet" : "none"}" width="100%" height="100%" style="display:block;opacity:${op};">${shapeMarkup}</svg>`;
    } else if (el.type === "image") {
      const img = document.createElement("img");
      img.src = el.props?.src || "";
      img.alt = el.name || "图片";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = el.props?.fit || "contain";
      img.style.opacity = String(el.props?.opacity ?? 1);
      img.draggable = false;
      inner.appendChild(img);
    } else if (el.type === "table") {
      const rows = Array.isArray(el.props?.rows) ? el.props.rows : [];
      const hasHeader = Boolean(el.props?.has_header);
      const wrap = document.createElement("div");
      wrap.className = "gw-el-table-wrap";
      const tff = el.props?.font_family || "'DengXian','Microsoft YaHei',sans-serif";
      const tcol = el.props?.text_color || "#0f172a";
      const hbg = el.props?.header_bg || "#f1f5f9";
      const tbc = el.props?.border_color || "#64748b";
      const talign = el.props?.cell_align || "left";
      const html = rows.map((row, rIdx) => {
        const isH = (rIdx === 0 && hasHeader);
        const tag = isH ? "th" : "td";
        const st = `border-color:${tbc};color:${tcol};text-align:${talign};${isH ? `background:${hbg};` : ""}`;
        return `<tr>${row.map((cell) => `<${tag} style="${st}">${esc(cell)}</${tag}>`).join("")}</tr>`;
      }).join("");
      wrap.innerHTML = `<table class="gw-el-table" style="font-family:${tff};font-size:${((Number(el.props?.font_size_pt) || 8.5) * 96 / 72).toFixed(1)}px;border-color:${tbc};">${html}</table>`;
      inner.appendChild(wrap);
    }

    if (window.GWLayoutPro?.renderProElement?.(layout, page, el, inner, box, pxPerMm)) {
      // handled by GWLayoutPro
    }
    box.appendChild(inner);
  }

  function onElementDoubleClick(layout, el, elBox, target) {
    const api = L();
    if (!api || !layout || !el) return;
    if (el.state?.locked) {
      openElementPropertiesPanel();
      api.toast("该元素已锁定，可在右侧「元素属性」面板一键解锁");
      return;
    }
    if (el.type === "text") {
      if (elBox?.querySelector('[contenteditable="true"]')) return;
      const textNode = elBox?.querySelector(".gw-el-text-body");
      if (textNode) {
        const prevText = el.props.content || "";
        textNode.contentEditable = "true";
        textNode.classList.add("gw-el-inline-editing");
        textNode.textContent = prevText;
        textNode.focus();
        try {
          const range = document.createRange();
          range.selectNodeContents(textNode);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (_) {}
        const finish = (cancel = false) => {
          textNode.contentEditable = "false";
          textNode.classList.remove("gw-el-inline-editing");
          textNode.removeEventListener("blur", onBlur);
          textNode.removeEventListener("keydown", onKey);
          const nextText = cancel ? prevText : (textNode.innerText ?? textNode.textContent ?? "");
          if (!cancel && nextText !== prevText) {
            api.executeCommand(layout, {
              label: "编辑文本",
              doFn: () => { el.props.content = nextText; },
              undoFn: () => { el.props.content = prevText; },
            });
          } else {
            api.renderCanvas();
          }
        };
        const onBlur = () => finish(false);
        const onKey = (ev) => {
          ev.stopPropagation();
          if (ev.key === "Escape") { ev.preventDefault(); finish(true); }
          else if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") { ev.preventDefault(); finish(false); }
        };
        textNode.addEventListener("blur", onBlur);
        textNode.addEventListener("keydown", onKey);
        return;
      }
    }
    if (el.type === "table") {
      if (elBox?.querySelector('[contenteditable="true"]')) return;
      const td = target?.closest?.("td, th") || elBox?.querySelector("td, th");
      if (td && td.parentElement) {
        const tr = td.parentElement;
        const rIdx = [...tr.parentElement.children].indexOf(tr);
        const cIdx = [...tr.children].indexOf(td);
        if (rIdx >= 0 && cIdx >= 0 && Array.isArray(el.props?.rows?.[rIdx])) {
          const prevVal = String(el.props.rows[rIdx][cIdx] ?? "");
          let finished = false;
          td.contentEditable = "true";
          td.classList.add("gw-el-inline-editing");
          td.focus();
          try {
            const range = document.createRange();
            range.selectNodeContents(td);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          } catch (_) {}
          const stopEvt = (ev) => ev.stopPropagation();
          const finish = (cancel = false, moveStep = 0) => {
            if (finished) return;
            finished = true;
            td.contentEditable = "false";
            td.classList.remove("gw-el-inline-editing");
            td.removeEventListener("blur", onBlur);
            td.removeEventListener("keydown", onKey);
            td.removeEventListener("pointerdown", stopEvt);
            td.removeEventListener("mousedown", stopEvt);
            const nextVal = cancel ? prevVal : (td.textContent ?? "");
            if (!cancel && nextVal !== prevVal) {
              api.executeCommand(layout, {
                label: "编辑表格单元格",
                doFn: () => { el.props.rows[rIdx][cIdx] = nextVal; },
                undoFn: () => { el.props.rows[rIdx][cIdx] = prevVal; },
              });
            } else {
              api.renderCanvas();
            }
            if (moveStep !== 0) {
              const rowCount = el.props.rows.length;
              const colCount = el.props.rows[0]?.length || 1;
              const nextFlat = rIdx * colCount + cIdx + moveStep;
              if (nextFlat >= 0 && nextFlat < rowCount * colCount) {
                const nr = Math.floor(nextFlat / colCount);
                const nc = nextFlat % colCount;
                setTimeout(() => {
                  const newBox = document.querySelector(`.gw-layout-el[data-el-id="${el.id}"]`);
                  const newTr = newBox?.querySelectorAll("tr")?.[nr];
                  const newTd = newTr?.children?.[nc];
                  if (newBox && newTd) onElementDoubleClick(layout, el, newBox, newTd);
                }, 0);
              }
            }
          };
          const onBlur = () => finish(false, 0);
          const onKey = (ev) => {
            ev.stopPropagation();
            if (ev.key === "Escape") { ev.preventDefault(); finish(true, 0); }
            else if (ev.key === "Enter") { ev.preventDefault(); finish(false, 0); }
            else if (ev.key === "Tab") { ev.preventDefault(); finish(false, ev.shiftKey ? -1 : 1); }
          };
          td.addEventListener("blur", onBlur);
          td.addEventListener("keydown", onKey);
          td.addEventListener("pointerdown", stopEvt);
          td.addEventListener("mousedown", stopEvt);
          return;
        }
      }
    }
    openElementPropertiesPanel();
    setTimeout(() => {
      const focusEl = document.querySelector('#gw-rdock-el-props input[name="title"], #gw-rdock-el-props textarea[name="content"], #gw-rdock-el-props input[name="name"], #gw-rdock-el-props select');
      focusEl?.focus?.();
    }, 30);
  }

  function alignElements(mode) {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const sel = api.getSelectedElements(layout).filter((e) => !e.state?.locked);
    if (!sel.length) { api.toast("请先选中至少一个未锁定元素", true); return; }
    const page = activePage(layout);
    const [mt, mr, mb, ml] = page.margin_mm || [10, 10, 10, 10];
    let minX, maxX, minY, maxY;
    if (sel.length === 1) {
      minX = ml; maxX = page.width_mm - mr;
      minY = mt; maxY = page.height_mm - mb;
    } else {
      minX = Math.min(...sel.map((e) => e.geometry.x_mm));
      maxX = Math.max(...sel.map((e) => e.geometry.x_mm + e.geometry.width_mm));
      minY = Math.min(...sel.map((e) => e.geometry.y_mm));
      maxY = Math.max(...sel.map((e) => e.geometry.y_mm + e.geometry.height_mm));
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const snaps = sel.map((el) => {
      const b = { ...el.geometry };
      const a = { ...el.geometry };
      if (mode === "left") a.x_mm = minX;
      else if (mode === "right") a.x_mm = maxX - a.width_mm;
      else if (mode === "center-h") a.x_mm = cx - a.width_mm / 2;
      else if (mode === "top") a.y_mm = minY;
      else if (mode === "bottom") a.y_mm = maxY - a.height_mm;
      else if (mode === "center-v") a.y_mm = cy - a.height_mm / 2;
      else if (mode === "center") { a.x_mm = cx - a.width_mm / 2; a.y_mm = cy - a.height_mm / 2; }
      a.x_mm = Number(a.x_mm.toFixed(2));
      a.y_mm = Number(a.y_mm.toFixed(2));
      return { el, before: b, after: a };
    });
    api.executeCommand(layout, {
      label: "对齐元素",
      doFn: () => snaps.forEach((s) => Object.assign(s.el.geometry, s.after)),
      undoFn: () => snaps.forEach((s) => Object.assign(s.el.geometry, s.before)),
    });
  }

  function distributeElements(axis) {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const sel = api.getSelectedElements(layout).filter((e) => !e.state?.locked);
    if (sel.length < 3) { api.toast("分布操作需要按住 Shift 选中至少 3 个元素", true); return; }
    const sorted = [...sel].sort((a, b) => axis === "horizontal" ? a.geometry.x_mm - b.geometry.x_mm : a.geometry.y_mm - b.geometry.y_mm);
    const first = sorted[0], last = sorted[sorted.length - 1];
    const start = axis === "horizontal" ? first.geometry.x_mm : first.geometry.y_mm;
    const end = axis === "horizontal" ? (last.geometry.x_mm + last.geometry.width_mm) : (last.geometry.y_mm + last.geometry.height_mm);
    const totalSize = sorted.reduce((acc, e) => acc + (axis === "horizontal" ? e.geometry.width_mm : e.geometry.height_mm), 0);
    const gap = (end - start - totalSize) / (sorted.length - 1);
    let cursor = start;
    const snaps = sorted.map((el) => {
      const before = { ...el.geometry };
      const after = { ...el.geometry };
      if (axis === "horizontal") {
        after.x_mm = Number(cursor.toFixed(2));
        cursor += el.geometry.width_mm + gap;
      } else {
        after.y_mm = Number(cursor.toFixed(2));
        cursor += el.geometry.height_mm + gap;
      }
      return { el, before, after };
    });
    api.executeCommand(layout, {
      label: axis === "horizontal" ? "水平分布" : "垂直分布",
      doFn: () => snaps.forEach((s) => Object.assign(s.el.geometry, s.after)),
      undoFn: () => snaps.forEach((s) => Object.assign(s.el.geometry, s.before)),
    });
  }

  function selectAction(mode) {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const pageEls = layout.elements.filter((e) => e.page_id === layout.activePageId);
    if (mode === "all") api.selectElements(pageEls.map((e) => e.id));
    else if (mode === "none") api.selectElements([]);
    else if (mode === "invert") {
      const cur = new Set(layout.selectedIds || []);
      api.selectElements(pageEls.filter((e) => !cur.has(e.id)).map((e) => e.id));
    }
  }

  function matchSize(mode) {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const sel = api.getSelectedElements(layout).filter((e) => !e.state?.locked);
    if (sel.length < 2) { api.toast("统一尺寸需要选中至少 2 个元素", true); return; }
    const ref = sel[0].geometry;
    const snaps = sel.slice(1).map((el) => {
      const before = { ...el.geometry };
      const after = { ...el.geometry };
      if (mode === "width" || mode === "same") after.width_mm = ref.width_mm;
      if (mode === "height" || mode === "same") after.height_mm = ref.height_mm;
      return { el, before, after };
    });
    api.executeCommand(layout, {
      label: "统一元素尺寸",
      doFn: () => snaps.forEach((s) => Object.assign(s.el.geometry, s.after)),
      undoFn: () => snaps.forEach((s) => Object.assign(s.el.geometry, s.before)),
    });
  }

  function orderElements(mode) {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const sel = api.getSelectedElements(layout);
    if (!sel.length) { api.toast("请先选中元素", true); return; }
    const all = layout.elements.filter((e) => e.page_id === layout.activePageId);
    const maxZ = Math.max(1, ...all.map((e) => e.state?.z_index || 1));
    const minZ = Math.min(1, ...all.map((e) => e.state?.z_index || 1));
    const snaps = sel.map((el) => {
      const oldZ = el.state?.z_index || 1;
      let newZ = oldZ;
      if (mode === "front") newZ = maxZ + 1;
      else if (mode === "back") newZ = Math.max(0, minZ - 1);
      else if (mode === "forward") newZ = oldZ + 1;
      else if (mode === "backward") newZ = Math.max(0, oldZ - 1);
      return { el, oldZ, newZ };
    });
    api.executeCommand(layout, {
      label: "调整叠放顺序",
      doFn: () => snaps.forEach((s) => { s.el.state = { ...(s.el.state || {}), z_index: s.newZ }; }),
      undoFn: () => snaps.forEach((s) => { s.el.state = { ...(s.el.state || {}), z_index: s.oldZ }; }),
    });
  }

  function setLocked(locked) {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const sel = api.getSelectedElements(layout);
    if (!sel.length) { api.toast("请先选中元素", true); return; }
    const snaps = sel.map((el) => ({ el, prev: Boolean(el.state?.locked) }));
    api.executeCommand(layout, {
      label: locked ? "锁定元素" : "解除锁定",
      doFn: () => snaps.forEach((s) => { s.el.state = { ...(s.el.state || {}), locked: Boolean(locked) }; }),
      undoFn: () => snaps.forEach((s) => { s.el.state = { ...(s.el.state || {}), locked: s.prev }; }),
    });
    api.toast(locked ? `已锁定 ${sel.length} 个元素` : `已解锁 ${sel.length} 个元素`);
  }

  function groupSelected() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const sel = api.getSelectedElements(layout);
    if (sel.length < 2) { api.toast("组合操作需要按住 Shift 选中至少 2 个元素", true); return; }
    const gid = api.uid("grp");
    const snaps = sel.map((el) => ({ el, prev: el.state?.group_id || null }));
    api.executeCommand(layout, {
      label: "组合元素",
      doFn: () => snaps.forEach((s) => { s.el.state = { ...(s.el.state || {}), group_id: gid }; }),
      undoFn: () => snaps.forEach((s) => { s.el.state = { ...(s.el.state || {}), group_id: s.prev }; }),
    });
    api.toast(`已组合 ${sel.length} 个元素`);
  }

  function ungroupSelected() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const sel = api.getSelectedElements(layout).filter((e) => e.state?.group_id);
    if (!sel.length) { api.toast("当前选中元素未编组", true); return; }
    const snaps = sel.map((el) => ({ el, prev: el.state?.group_id || null }));
    api.executeCommand(layout, {
      label: "取消组合",
      doFn: () => snaps.forEach((s) => { s.el.state = { ...(s.el.state || {}), group_id: null }; }),
      undoFn: () => snaps.forEach((s) => { s.el.state = { ...(s.el.state || {}), group_id: s.prev }; }),
    });
    api.toast("已取消组合");
  }

  // ---------- Right Dock Panels (Page Properties & Element Properties) ----------
  function swatchPaletteHtml(swatches, currentHex, attrName) {
    const cur = String(currentHex || "#ffffff").toLowerCase();
    return `
      <div class="gw-swatch-grid">
        ${swatches.map((item) => {
          const hex = typeof item === "string" ? item : item.hex;
          const title = typeof item === "string" ? (hex === "transparent" ? "透明" : hex) : `${item.name} (${hex})`;
          const bg = hex === "transparent"
            ? "repeating-conic-gradient(#cbd5e1 0% 25%, #ffffff 0% 50%) 50% / 8px 8px"
            : hex;
          return `<button type="button" class="gw-swatch-btn${cur === hex.toLowerCase() ? " is-active" : ""}" data-${attrName}="${hex}" data-gw-tip-desc="${title}" style="background:${bg}"></button>`;
        }).join("")}
      </div>
      <div class="gw-swatch-hex-row">
        <span class="gw-swatch-preview" data-preview="${attrName}" style="background:${cur === "transparent" ? "repeating-conic-gradient(#cbd5e1 0% 25%, #ffffff 0% 50%) 50% / 8px 8px" : esc(cur)}"></span>
        <input type="text" data-hex="${attrName}" value="${esc(cur)}" maxlength="20" placeholder="#ffffff" aria-label="色值 HEX"/>
      </div>
    `;
  }

  let activeShapeColorTab = "fill"; // "fill" | "stroke"

  function renderPagePropertiesPanel() {
    const host = document.getElementById("inspector-body");
    const api = L();
    const layout = api?.getActiveLayout?.();
    if (!host) return;
    if (!layout) {
      host.innerHTML = `<div class="gw-rdock-empty">请先新建或打开一个布局视图</div>`;
      return;
    }
    const page = activePage(layout);
    const [mt, mr, mb, ml] = page.margin_mm || [10, 10, 10, 10];
    const presets = api.PAPER_PRESETS || {};
    const curPaper = page.paper === "CUSTOM" ? "Custom" : (page.paper || "A4");
    const paperOpts = Object.entries(presets).map(([k, v]) =>
      `<option value="${k}"${k === curPaper ? " selected" : ""}>${v.label}</option>`
    ).join("") + (presets.Custom ? "" : `<option value="Custom"${curPaper === "Custom" ? " selected" : ""}>自定义尺寸</option>`);

    host.innerHTML = `
      <div class="gw-insp-panel" id="gw-rdock-page-props">
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd">
            <span class="gw-insp-card-hd-title">页面与纸张</span>
            <span class="gw-insp-badge">${esc(layout.name)}</span>
          </div>
          <div class="gw-insp-field">
            <label>页面名称</label>
            <input type="text" name="name" value="${esc(page.name)}" maxlength="40"/>
          </div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field">
              <label>纸张规格</label>
              <select name="paper">${paperOpts}</select>
            </div>
            <div class="gw-insp-field">
              <label>方向</label>
              <select name="orientation">
                <option value="landscape"${page.orientation === "landscape" ? " selected" : ""}>横向</option>
                <option value="portrait"${page.orientation === "portrait" ? " selected" : ""}>纵向</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>宽度 (mm)</label><input type="number" name="width_mm" value="${page.width_mm}" min="10" max="5000" step="1"/></div>
            <div class="gw-insp-field"><label>高度 (mm)</label><input type="number" name="height_mm" value="${page.height_mm}" min="10" max="5000" step="1"/></div>
          </div>
          <div class="gw-insp-field">
            <label>页边距 (mm)</label>
            <div class="gw-insp-row4">
              <div class="gw-insp-mini-cell"><input type="number" name="mt" value="${mt}" min="0" max="200"/><span>上</span></div>
              <div class="gw-insp-mini-cell"><input type="number" name="mr" value="${mr}" min="0" max="200"/><span>右</span></div>
              <div class="gw-insp-mini-cell"><input type="number" name="mb" value="${mb}" min="0" max="200"/><span>下</span></div>
              <div class="gw-insp-mini-cell"><input type="number" name="ml" value="${ml}" min="0" max="200"/><span>左</span></div>
            </div>
          </div>
        </div>

        <div class="gw-insp-card">
          <div class="gw-insp-card-hd">
            <span class="gw-insp-card-hd-title">纸张背景色</span>
            <span class="gw-insp-badge">实时预览</span>
          </div>
          <div id="gw-page-bg-picker"></div>
        </div>
      </div>
    `;

    const root = host.querySelector("#gw-rdock-page-props");
    const applyPatch = (patch, label = "修改页面属性") => {
      const before = api.clone(page);
      const after = { ...before, ...patch };
      api.executeCommand(layout, {
        label,
        doFn: () => Object.assign(page, after),
        undoFn: () => Object.assign(page, before),
      });
    };

    root.querySelector('[name="name"]').addEventListener("change", (e) => {
      const val = e.target.value.trim();
      if (val && val !== page.name) applyPatch({ name: val }, "重命名页面");
    });

    const syncPaper = () => {
      const paper = root.querySelector('[name="paper"]').value;
      const orientation = root.querySelector('[name="orientation"]').value;
      const dims = api.paperDims(paper, orientation, root.querySelector('[name="width_mm"]').value, root.querySelector('[name="height_mm"]').value);
      applyPatch({ paper, orientation, width_mm: dims.width_mm, height_mm: dims.height_mm }, "修改纸张规格");
    };
    root.querySelector('[name="paper"]').addEventListener("change", syncPaper);
    root.querySelector('[name="orientation"]').addEventListener("change", syncPaper);

    ["width_mm", "height_mm"].forEach((k) => {
      root.querySelector(`[name="${k}"]`).addEventListener("change", () => {
        const w = Math.max(10, Math.min(5000, Number(root.querySelector('[name="width_mm"]').value) || page.width_mm));
        const h = Math.max(10, Math.min(5000, Number(root.querySelector('[name="height_mm"]').value) || page.height_mm));
        applyPatch({ paper: "Custom", width_mm: w, height_mm: h }, "调整纸张尺寸");
      });
    });

    ["mt", "mr", "mb", "ml"].forEach((k) => {
      root.querySelector(`[name="${k}"]`).addEventListener("change", () => {
        const m = ["mt", "mr", "mb", "ml"].map((n) => Math.max(0, Number(root.querySelector(`[name="${n}"]`).value) || 0));
        applyPatch({ margin_mm: m }, "调整页边距");
      });
    });

    const bgPickerHost = root.querySelector("#gw-page-bg-picker");
    if (bgPickerHost && window.GWColorPicker?.mountInline) {
      let dragBefore = null;
      window.GWColorPicker.mountInline(bgPickerHost, {
        value: page.background || "#ffffff",
        swatches: window.GWColorPicker.PAPER_SWATCHES,
        onChange: (hex) => {
          if (!dragBefore) dragBefore = page.background || "#ffffff";
          page.background = hex;
          const sheet = document.querySelector(`.gw-layout-page-wrap[data-page-id="${page.id}"] .gw-layout-page`);
          if (sheet) sheet.style.background = hex;
        },
        onCommit: (hex) => {
          const prev = dragBefore || page.background || "#ffffff";
          dragBefore = null;
          if (prev !== hex) {
            api.executeCommand(layout, {
              label: "修改纸张背景色",
              doFn: () => { page.background = hex; },
              undoFn: () => { page.background = prev; },
            });
          }
        },
      });
    }
  }

  function renderElementPropertiesPanel() {
    const host = document.getElementById("inspector-body");
    const api = L();
    const layout = api?.getActiveLayout?.();
    if (!host) return;
    const sel = layout ? api.getSelectedElements(layout) : [];
    if (!layout || !sel.length) {
      host.innerHTML = `<div class="gw-rdock-empty">请在布局画纸中选中任意元素<br/>以查看或编辑其属性与样式</div>`;
      return;
    }
    const el = sel[0];
    const isLocked = Boolean(el.state?.locked);
    const typeNames = {
      mapFrame: "地图框",
      legend: "图例",
      scaleBar: "比例尺",
      northArrow: "指北针",
      shape: "图形",
      text: "文本",
      image: "图片",
      table: "表格",
      adjacentTable: "图幅接合表",
      chart: "统计图表",
      watermark: "水印 / 密级",
      annotation: "引线注记",
    };

    const lockBanner = isLocked ? `
      <div class="gw-insp-lock-banner">
        <span>🔒 已锁定（禁止移动/缩放）</span>
        <button type="button" data-el-unlock="1">解除锁定</button>
      </div>` : "";

    let extraCardHtml = "";
    let colorCardHtml = "";

    if (el.type === "mapFrame") {
      const docs = window.GWDocuments?.list || [];
      const docOpts = `<option value="">（未绑定源地图）</option>` + docs.map((d) =>
        `<option value="${d.id}"${d.id === el.props?.map_id ? " selected" : ""}>${esc(d.name)}</option>`
      ).join("");
      const curScale = Math.round(el.props?.scale_denominator || api.scaleFromZoom?.(el.props?.zoom || 15, el.props?.center?.[0] || 32) || 5000);
      extraCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">地图绑定与比例尺</span></div>
          <div class="gw-insp-field">
            <label>绑定源地图（1:N 独立绑定）</label>
            <select name="mf_map_id">${docOpts}</select>
          </div>
          <div class="gw-insp-field">
            <label>精确比例尺分母 (1 : N)</label>
            <input type="number" name="mf_scale" value="${curScale}" min="10" max="500000000" step="100"/>
            <div class="gw-insp-presets">
              <button type="button" data-mf-scale="500">1:500</button>
              <button type="button" data-mf-scale="1000">1:1,000</button>
              <button type="button" data-mf-scale="2000">1:2,000</button>
              <button type="button" data-mf-scale="5000">1:5,000</button>
              <button type="button" data-mf-scale="10000">1:10,000</button>
              <button type="button" data-mf-scale="25000">1:25,000</button>
              <button type="button" data-mf-scale="50000">1:50,000</button>
            </div>
          </div>
          <label class="gw-insp-check">
            <input type="checkbox" name="mf_scale_locked"${el.props?.scale_locked ? " checked" : ""}/>
            <span>锁定比例尺（激活态仅平移）</span>
          </label>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>中心纬度 (Lat)</label><input type="number" name="mf_lat" step="0.0001" value="${Number(el.props?.center?.[0] ?? 32.0537).toFixed(5)}"/></div>
            <div class="gw-insp-field"><label>中心经度 (Lon)</label><input type="number" name="mf_lon" step="0.0001" value="${Number(el.props?.center?.[1] ?? 118.7735).toFixed(5)}"/></div>
          </div>
          <div class="gw-insp-btn-row">
            <button type="button" class="is-primary" data-mf-act="activate">激活地图</button>
            <button type="button" data-mf-act="fitdata">缩放至数据</button>
            <button type="button" data-mf-act="sync">同步主图</button>
          </div>
        </div>
      `;
      colorCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">边框样式</span></div>
          <div class="gw-insp-field">
            <label>边框线宽 (mm)</label>
            <input type="number" name="mf_bw" value="${el.frame_style?.border_width_mm ?? 0.4}" min="0" max="10" step="0.1"/>
          </div>
          <div id="gw-mf-border-picker"></div>
        </div>
      `;
    } else if (el.type === "text") {
      extraCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">文本内容与排版</span></div>
          <div class="gw-insp-field">
            <label>内容（双击画纸也可直接编辑）</label>
            <textarea name="content" rows="3">${esc(el.props.content || "")}</textarea>
          </div>
          <div class="gw-insp-presets" style="margin-bottom:6px;">
            <button type="button" data-txt-var="{{scale}}">+比例尺</button>
            <button type="button" data-txt-var="{{date}}">+日期</button>
            <button type="button" data-txt-var="{{crs}}">+坐标系</button>
            <button type="button" data-txt-var="{{map_name}}">+图名</button>
            <button type="button" data-txt-var="{{page_number}}/{{page_count}}">+页码</button>
            <button type="button" data-txt-var="{{series_name}}">+系列名</button>
          </div>
          <label class="gw-insp-check"><input type="checkbox" name="txt_dynamic"${el.props?.dynamic ? " checked" : ""}/> 解析动态变量 ({{scale}} / {{date}} 等)</label>
          <div class="gw-insp-field"><label>字体家族</label><select name="txt_font">${fontSelectOptions(el.props?.font_family || "'DengXian','Microsoft YaHei',sans-serif")}</select></div>
          <div class="gw-insp-row3">
            <div class="gw-insp-field"><label>字号(pt)</label><input type="number" name="font_size_pt" value="${el.props.font_size_pt || 14}" min="5" max="120" step="0.5"/></div>
            <div class="gw-insp-field"><label>行高</label><input type="number" name="txt_lh" value="${el.props.line_height || 1.35}" min="0.8" max="3" step="0.05"/></div>
            <div class="gw-insp-field"><label>字距(mm)</label><input type="number" name="txt_ls" value="${el.props.letter_spacing_mm || 0}" min="0" max="20" step="0.2"/></div>
          </div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>水平对齐</label>
              <select name="align">
                <option value="left"${el.props.align === "left" ? " selected" : ""}>左对齐</option>
                <option value="center"${el.props.align === "center" ? " selected" : ""}>居中</option>
                <option value="right"${el.props.align === "right" ? " selected" : ""}>右对齐</option>
              </select>
            </div>
            <div class="gw-insp-field"><label>垂直对齐</label>
              <select name="txt_valign">
                <option value="top"${(el.props.valign || "top") === "top" ? " selected" : ""}>顶部</option>
                <option value="middle"${el.props.valign === "middle" ? " selected" : ""}>垂直居中</option>
                <option value="bottom"${el.props.valign === "bottom" ? " selected" : ""}>底部</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-row3">
            <label class="gw-insp-check"><input type="checkbox" name="txt_bold"${el.props?.font_weight === "bold" ? " checked" : ""}/> 加粗</label>
            <label class="gw-insp-check"><input type="checkbox" name="txt_italic"${el.props?.font_style === "italic" ? " checked" : ""}/> 斜体</label>
            <label class="gw-insp-check"><input type="checkbox" name="txt_halo"${el.props?.halo ? " checked" : ""}/> 白掩膜</label>
          </div>
          <label class="gw-insp-check"><input type="checkbox" name="txt_vertical"${el.props?.vertical ? " checked" : ""}/> 竖排单字下行（图幅侧边说明/接边注记）</label>
          <div class="gw-insp-presets" style="margin-top:4px;margin-bottom:4px;">
            <button type="button" data-txt-snap="center-h" data-gw-tip-desc="相对主图廓/页面水平居中">水平居中</button>
            <button type="button" data-txt-snap="left" data-gw-tip-desc="相对主图廓/页面左对齐">左对齐</button>
            <button type="button" data-txt-snap="right" data-gw-tip-desc="相对主图廓/页面右对齐">右对齐</button>
            <button type="button" data-txt-snap="top" data-gw-tip-desc="贴近主图廓上外侧">图廓上</button>
            <button type="button" data-txt-snap="bottom" data-gw-tip-desc="贴近主图廓下外侧">图廓下</button>
          </div>
          <div class="gw-insp-row3" style="margin-top:4px;">
            <div class="gw-insp-field"><label>边框宽(mm)</label><input type="number" name="txt_bw" value="${el.frame_style?.border_width_mm ?? 0}" min="0" max="5" step="0.1"/></div>
            <div class="gw-insp-field"><label>边框色</label><input type="color" name="txt_bc" value="${el.frame_style?.border_color && el.frame_style.border_color !== "transparent" ? el.frame_style.border_color : "#000000"}" style="height:26px;padding:2px;"/></div>
            <div class="gw-insp-field"><label>内边距(mm)</label><input type="number" name="txt_pad" value="${el.props?.padding_mm ?? 0}" min="0" max="20" step="0.5"/></div>
          </div>
          <label class="gw-insp-check"><input type="checkbox" name="txt_bg_trans"${!el.frame_style?.background || el.frame_style.background === "transparent" ? " checked" : ""}/> 透明背景（取消可设底色）</label>
        </div>
      `;
      colorCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">文字颜色</span></div>
          <div id="gw-el-text-color"></div>
        </div>
      `;
    } else if (el.type === "shape") {
      const fillVal = el.props.fill || "transparent";
      const strokeVal = el.props.stroke || "#0f172a";
      extraCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">描边参数</span></div>
          <div class="gw-insp-field"><label>边框线宽 (mm)</label><input type="number" name="stroke_width_mm" value="${el.props.stroke_width_mm ?? 0.5}" min="0" max="12" step="0.1"/></div>
        </div>
      `;
      colorCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">图形配色</span></div>
          <div class="gw-insp-color-tabs">
            <button type="button" class="gw-insp-color-tab${activeShapeColorTab === "fill" ? " is-active" : ""}" data-shape-ctab="fill">
              <span class="gw-insp-color-dot${fillVal === "transparent" ? " is-transparent" : ""}" style="${fillVal !== "transparent" ? `background:${esc(fillVal)}` : ""}"></span>
              <span>填充色</span>
            </button>
            <button type="button" class="gw-insp-color-tab${activeShapeColorTab === "stroke" ? " is-active" : ""}" data-shape-ctab="stroke">
              <span class="gw-insp-color-dot" style="background:${esc(strokeVal)}"></span>
              <span>描边色</span>
            </button>
          </div>
          <div id="gw-el-shape-color"></div>
        </div>
      `;
    } else if (el.type === "legend") {
      const mfs = layout.elements.filter((e) => e.type === "mapFrame");
      const mfOpts = mfs.map((m) => `<option value="${m.id}"${m.id === el.props?.map_frame_id ? " selected" : ""}>${esc(m.name)}</option>`).join("");
      const tPos = el.props?.title_pos || "top";
      const srcMode = el.props?.source_mode || ((Array.isArray(el.props?.custom_items) && el.props.custom_items.length) ? "custom" : "auto");
      extraCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">图例数据源与排版</span></div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>数据源模式</label>
              <select name="leg_source_mode">
                <option value="auto"${srcMode === "auto" ? " selected" : ""}>自动联动地图图层</option>
                <option value="hybrid"${srcMode === "hybrid" ? " selected" : ""}>地图图层 + 自定义项</option>
                <option value="custom"${srcMode === "custom" ? " selected" : ""}>纯自定义 / 国标图式</option>
              </select>
            </div>
            <div class="gw-insp-field"><label>绑定地图框</label><select name="map_frame_id">${mfOpts || '<option value="">无地图框</option>'}</select></div>
          </div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>图例标题</label><input type="text" name="title" value="${esc(el.props?.title ?? "图 例")}" maxlength="30"/></div>
            <div class="gw-insp-field"><label>标题位置</label>
              <select name="leg_title_pos">
                <option value="top"${tPos === "top" ? " selected" : ""}>顶部标题</option>
                <option value="left"${tPos === "left" ? " selected" : ""}>左侧横排（国标）</option>
                <option value="none"${tPos === "none" ? " selected" : ""}>隐藏标题</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-field"><label>字体家族</label><select name="leg_font">${fontSelectOptions(el.props?.font_family || "'DengXian','Microsoft YaHei',sans-serif")}</select></div>
          <div class="gw-insp-row3">
            <div class="gw-insp-field"><label>列数(1-8)</label><input type="number" name="columns" value="${el.props?.columns || 1}" min="1" max="8"/></div>
            <div class="gw-insp-field"><label>字号(pt)</label><input type="number" name="leg_fs" value="${el.props?.font_size_pt || 8.5}" min="5" max="18" step="0.5"/></div>
            <div class="gw-insp-field"><label>文字色</label><input type="color" name="leg_tc" value="${el.props?.text_color || "#000000"}" style="height:26px;padding:2px;"/></div>
          </div>
          <div class="gw-insp-row3">
            <div class="gw-insp-field"><label>行距(mm)</label><input type="number" name="leg_rgap" value="${el.props?.row_gap_mm ?? 1.2}" min="0" max="15" step="0.2"/></div>
            <div class="gw-insp-field"><label>列距(mm)</label><input type="number" name="leg_cgap" value="${el.props?.col_gap_mm ?? 3.0}" min="0" max="20" step="0.5"/></div>
            <div class="gw-insp-field"><label>内距(mm)</label><input type="number" name="leg_pad" value="${el.props?.padding_mm ?? 1.5}" min="0" max="15" step="0.5"/></div>
          </div>
          <div class="gw-insp-row3">
            <div class="gw-insp-field"><label>符号宽mm</label><input type="number" name="leg_sww" value="${el.props?.swatch_w_mm ?? 5.5}" min="2" max="20" step="0.5"/></div>
            <div class="gw-insp-field"><label>符号高mm</label><input type="number" name="leg_swh" value="${el.props?.swatch_h_mm ?? 3.2}" min="1.5" max="12" step="0.2"/></div>
            <div class="gw-insp-field"><label>边框宽mm</label><input type="number" name="leg_bw" value="${el.frame_style?.border_width_mm ?? 0}" min="0" max="3" step="0.1"/></div>
          </div>
          <div class="gw-insp-row2">
            <label class="gw-insp-check"><input type="checkbox" name="leg_bg_trans"${!el.frame_style?.background || el.frame_style.background === "transparent" ? " checked" : ""}/> 透明背景</label>
            <label class="gw-insp-check"><input type="checkbox" name="leg_divider"${el.props?.show_divider ? " checked" : ""}/> 标题分隔线</label>
          </div>
          <div class="gw-insp-row2" style="margin-top:4px;align-items:center;">
            <label class="gw-insp-check" title="仅显示绑定地图框当前视野内实际存在的地类，导出600DPI同步生效"><input type="checkbox" name="leg_only_visible"${el.props?.only_visible_in_extent ? " checked" : ""}/> 仅显示当前地图框内可见地类</label>
            <button type="button" data-leg-preset="refresh_visible" style="height:24px;font-size:11px;padding:0 8px;">刷新可见地类</button>
          </div>
          <div id="gw-leg-vis-summary" style="font-size:11px;color:var(--gw-subtext,#64748b);margin-top:3px;">${el.props?._visible_values_summary ? esc(el.props._visible_values_summary) : ""}</div>
          <div class="gw-insp-btn-row" style="margin-top:6px;">
            <button type="button" data-leg-preset="appendix_a">载入附录A(14项)</button>
            <button type="button" class="is-primary" data-leg-preset="clear_custom">自动联动图层</button>
          </div>
        </div>
      `;
    } else if (el.type === "scaleBar") {
      const mfs = layout.elements.filter((e) => e.type === "mapFrame");
      const mfOpts = mfs.map((m) => `<option value="${m.id}"${m.id === el.props?.map_frame_id ? " selected" : ""}>${esc(m.name)}</option>`).join("");
      const st = el.props?.style || "gb_cadastral";
      const un = el.props?.unit || "auto";
      const rp = el.props?.ratio_pos || (st === "gb_cadastral" ? "top" : "bottom");
      extraCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">比例尺样式与参数</span></div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>样式</label>
              <select name="sb_style">
                <option value="gb_cadastral"${st === "gb_cadastral" ? " selected" : ""}>国标地籍直线尺</option>
                <option value="gb_b3_line"${st === "gb_b3_line" ? " selected" : ""}>国标 B.3 单线刻度尺</option>
                <option value="alternating"${st === "alternating" ? " selected" : ""}>黑白交替条</option>
                <option value="double_alternating"${st === "double_alternating" ? " selected" : ""}>双排交替条</option>
                <option value="line"${st === "line" ? " selected" : ""}>细线刻度尺</option>
                <option value="stepped"${st === "stepped" ? " selected" : ""}>阶梯标尺</option>
                <option value="numeric"${st === "numeric" ? " selected" : ""}>纯数字比例尺</option>
              </select>
            </div>
            <div class="gw-insp-field"><label>单位</label>
              <select name="sb_unit">
                <option value="auto"${un === "auto" ? " selected" : ""}>自动 (m/km)</option>
                <option value="m"${un === "m" ? " selected" : ""}>米 (m)</option>
                <option value="km"${un === "km" ? " selected" : ""}>千米 (km)</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>分段数 (2-6)</label><input type="number" name="sb_segs" value="${el.props?.segments || 4}" min="2" max="6"/></div>
            <div class="gw-insp-field"><label>数字比例尺</label>
              <select name="sb_ratio_pos">
                <option value="top"${rp === "top" ? " selected" : ""}>上方居中</option>
                <option value="bottom"${rp === "bottom" ? " selected" : ""}>下方居中</option>
                <option value="none"${rp === "none" ? " selected" : ""}>隐藏</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-row3">
            <div class="gw-insp-field"><label>左细分数</label><input type="number" name="sb_subs" value="${el.props?.subdivisions || 5}" min="2" max="10"/></div>
            <div class="gw-insp-field"><label>条高(mm)</label><input type="number" name="sb_barh" value="${el.props?.bar_height_mm || 1.7}" min="0.8" max="6" step="0.1"/></div>
            <div class="gw-insp-field"><label>颜色</label><input type="color" name="sb_col" value="${el.props?.color || "#000000"}" style="height:26px;padding:2px;"/></div>
          </div>
          <div class="gw-insp-row3">
            <div class="gw-insp-field"><label>刻度字号</label><input type="number" name="sb_fs" value="${el.props?.font_size_pt || 7}" min="5" max="16" step="0.5"/></div>
            <div class="gw-insp-field"><label>数字字号</label><input type="number" name="sb_rfs" value="${el.props?.ratio_font_size_pt || 8.5}" min="6" max="20" step="0.5"/></div>
            <div class="gw-insp-field"><label>边框宽mm</label><input type="number" name="sb_bw" value="${el.frame_style?.border_width_mm ?? 0}" min="0" max="3" step="0.1"/></div>
          </div>
          <div class="gw-insp-field"><label>字体家族</label><select name="sb_font">${fontSelectOptions(el.props?.font_family || "'DengXian','Microsoft YaHei',sans-serif")}</select></div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>绑定地图框</label><select name="map_frame_id">${mfOpts || '<option value="">无地图框</option>'}</select></div>
            <div class="gw-insp-field"><label>自定义分母(可选)</label><input type="number" name="sb_scale_override" min="100" max="50000000" step="500" value="${el.props?.scale_override || ""}" placeholder="自动随地图框"/></div>
          </div>
          <label class="gw-insp-check"><input type="checkbox" name="sb_bg_trans"${!el.frame_style?.background || el.frame_style.background === "transparent" ? " checked" : ""}/> 透明背景</label>
        </div>
      `;
    } else if (el.type === "northArrow") {
      extraCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">指北针样式</span></div>
          <div class="gw-insp-na-grid">
            ${NORTH_ARROW_STYLES.map((s) => `<button type="button" class="gw-insp-na-btn${s.id === el.props.style ? " is-active" : ""}" data-na-style="${s.id}">${s.svg}<span>${s.name}</span></button>`).join("")}
          </div>
        </div>
      `;
      colorCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">指北针颜色</span></div>
          <div id="gw-el-na-color"></div>
        </div>
      `;
    } else if (el.type === "table") {
      extraCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">表格结构</span></div>
          <div class="gw-insp-hint">提示：双击画纸中的任意单元格可直接打字编辑。</div>
          <div class="gw-insp-btn-row">
            <button type="button" data-tbl-act="add-row">+ 添加行</button>
            <button type="button" data-tbl-act="add-col">+ 添加列</button>
          </div>
          <div class="gw-insp-btn-row">
            <button type="button" data-tbl-act="del-row">- 删除末行</button>
            <button type="button" data-tbl-act="del-col">- 删除末列</button>
          </div>
        </div>
      `;
    } else if (el.type === "image") {
      extraCardHtml = `
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">图片适配</span></div>
          <div class="gw-insp-field"><label>填充模式</label>
            <select name="img_fit">
              <option value="contain"${el.props?.fit !== "cover" ? " selected" : ""}>保持比例完整显示</option>
              <option value="cover"${el.props?.fit === "cover" ? " selected" : ""}>等比裁切铺满</option>
              <option value="fill"${el.props?.fit === "fill" ? " selected" : ""}>拉伸填充</option>
            </select>
          </div>
        </div>
      `;
    }

    host.innerHTML = `
      <div class="gw-insp-panel" id="gw-rdock-el-props">
        ${lockBanner}
        <div class="gw-insp-card">
          <div class="gw-insp-card-hd">
            <span class="gw-insp-card-hd-title">${typeNames[el.type] || el.type}</span>
            <span class="gw-insp-badge">${sel.length > 1 ? `已多选 ${sel.length} 项` : "位置与变换"}</span>
          </div>
          <div class="gw-insp-field"><label>元素名称</label><input type="text" name="name" value="${esc(el.name)}" maxlength="40"/></div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>X (mm)</label><input type="number" name="x_mm" value="${el.geometry.x_mm}" step="0.5"/></div>
            <div class="gw-insp-field"><label>Y (mm)</label><input type="number" name="y_mm" value="${el.geometry.y_mm}" step="0.5"/></div>
          </div>
          <div class="gw-insp-row3">
            <div class="gw-insp-field"><label>宽 (mm)</label><input type="number" name="width_mm" value="${el.geometry.width_mm}" min="5" step="0.5"/></div>
            <div class="gw-insp-field"><label>高 (mm)</label><input type="number" name="height_mm" value="${el.geometry.height_mm}" min="5" step="0.5"/></div>
            <div class="gw-insp-field"><label>旋转 (°)</label><input type="number" name="rotation_deg" value="${Math.round(el.geometry.rotation_deg || 0)}" min="-360" max="360" step="1"/></div>
          </div>
        </div>
        ${extraCardHtml}
        ${colorCardHtml}
      </div>
    `;

    const root = host.querySelector("#gw-rdock-el-props");
    if (root) root.dataset.elId = el.id;
    const mutate = (fn, label = "修改元素属性", mergeKey = "", opts = null) => {
      const before = api.clone(el);
      const after = api.clone(el);
      fn(after);
      const cmd = {
        label,
        doFn: () => Object.assign(el, api.clone(after)),
        undoFn: () => Object.assign(el, api.clone(before)),
      };
      if (opts?.keepInspector) suppressInspectorRebuildUntil = Date.now() + 250;
      if (mergeKey && typeof api.executeCoalescedCommand === "function") {
        api.executeCoalescedCommand(layout, mergeKey, cmd);
      } else {
        api.executeCommand(layout, cmd);
      }
    };

    root.querySelector('[data-el-unlock]')?.addEventListener("click", () => setLocked(false));

    root.querySelector('[name="name"]').addEventListener("change", (e) => {
      const v = e.target.value.trim();
      if (v && v !== el.name) mutate((x) => { x.name = v; }, "重命名元素", "", { keepInspector: true });
    });
    ["x_mm", "y_mm", "width_mm", "height_mm", "rotation_deg"].forEach((k) => {
      root.querySelector(`[name="${k}"]`).addEventListener("change", (e) => {
        const v = Number(e.target.value);
        if (!Number.isFinite(v)) return;
        mutate((x) => {
          if (k === "rotation_deg") x.geometry.rotation_deg = ((Math.round(v) % 360) + 360) % 360;
          else x.geometry[k] = (k === "width_mm" || k === "height_mm") ? Math.max(5, v) : v;
        }, k === "rotation_deg" ? "旋转元素" : "调整元素几何", "", { keepInspector: true });
      });
    });

    const mountCompactColor = (selector, initVal, allowTransparent, applyLive, commitLabel) => {
      const box = root.querySelector(selector);
      if (!box || !window.GWColorPicker?.mountInline) return;
      let prevVal = null;
      window.GWColorPicker.mountInline(box, {
        value: initVal,
        compact: true,
        allowTransparent,
        onChange: (hex) => {
          if (prevVal === null) prevVal = initVal;
          applyLive(el, hex);
          api.renderCanvas();
        },
        onCommit: (hex) => {
          const oldV = prevVal ?? initVal;
          prevVal = null;
          if (oldV !== hex) {
            api.executeCommand(layout, {
              label: commitLabel,
              doFn: () => applyLive(el, hex),
              undoFn: () => applyLive(el, oldV),
            });
          }
        },
      });
    };

    if (el.type === "mapFrame") {
      root.querySelector('[name="mf_map_id"]')?.addEventListener("change", (e) => {
        const nextMapId = e.target.value || null;
        mutate((x) => {
          x.props.map_id = nextMapId;
          x.props.layer_overrides = {};
          const doc = nextMapId ? window.GWDocuments?.getDocument?.(nextMapId) : null;
          if (doc?.center && Number.isFinite(doc.zoom)) {
            x.props.center = [...doc.center];
            x.props.zoom = doc.zoom;
            x.props.scale_denominator = api.scaleFromZoom?.(doc.zoom, doc.center[0]) || x.props.scale_denominator;
            x.props.auto_extent_pending = !((doc.layers || []).some((l) => l && l.kind !== "table"));
          }
        }, "更换地图框绑定源地图");
        setTimeout(() => api.syncAllMapFramesAndSurrounds?.(), 30);
      });
      const applyScale = (sc) => {
        const s = Math.max(10, Math.min(500000000, Number(sc) || 5000));
        const z = api.zoomFromScale?.(s, el.props?.center?.[0] || 32);
        mutate((x) => {
          x.props.scale_denominator = s;
          if (Number.isFinite(z)) x.props.zoom = z;
        }, `设置比例尺 1:${Math.round(s)}`);
      };
      root.querySelector('[name="mf_scale"]')?.addEventListener("change", (e) => applyScale(e.target.value));
      root.querySelectorAll("[data-mf-scale]").forEach((b) => b.addEventListener("click", () => applyScale(b.dataset.mfScale)));
      root.querySelector('[name="mf_scale_locked"]')?.addEventListener("change", (e) => {
        mutate((x) => { x.props.scale_locked = Boolean(e.target.checked); }, e.target.checked ? "锁定比例尺" : "解锁比例尺");
      });
      const applyCenter = () => {
        const lat = Number(root.querySelector('[name="mf_lat"]')?.value);
        const lon = Number(root.querySelector('[name="mf_lon"]')?.value);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          mutate((x) => { x.props.center = [lat, lon]; }, "修改地图框中心坐标");
        }
      };
      root.querySelector('[name="mf_lat"]')?.addEventListener("change", applyCenter);
      root.querySelector('[name="mf_lon"]')?.addEventListener("change", applyCenter);
      root.querySelector('[data-mf-act="activate"]')?.addEventListener("click", () => api.activateMapFrame?.(el.id));
      root.querySelector('[data-mf-act="fitdata"]')?.addEventListener("click", () => api.fitMapFrameToData?.(el.id));
      root.querySelector('[data-mf-act="sync"]')?.addEventListener("click", () => api.useCurrentMapExtent?.());
      root.querySelector('[name="mf_bw"]')?.addEventListener("change", (e) => {
        const bw = Math.max(0, Math.min(10, Number(e.target.value) || 0));
        mutate((x) => { x.frame_style = { ...(x.frame_style || {}), border_width_mm: bw }; }, "修改边框线宽");
      });
      mountCompactColor("#gw-mf-border-picker", el.frame_style?.border_color || "#0f172a", false, (target, hex) => {
        target.frame_style = { ...(target.frame_style || {}), border_color: hex };
      }, "修改地图框边框颜色");
    }

    if (el.type === "text") {
      const ta = root.querySelector('[name="content"]');
      ta.addEventListener("change", (e) => mutate((x) => { x.props.content = e.target.value; }, "编辑文本"));
      root.querySelectorAll("[data-txt-var]").forEach((btn) => btn.addEventListener("click", () => {
        const v = btn.dataset.txtVar;
        mutate((x) => { x.props.content = (x.props.content || "") + v; x.props.dynamic = true; }, "插入动态变量");
      }));
      root.querySelector('[name="txt_dynamic"]').addEventListener("change", (e) => mutate((x) => { x.props.dynamic = e.target.checked; }, "切换动态变量解析"));
      root.querySelector('[name="txt_font"]').addEventListener("change", (e) => mutate((x) => { x.props.font_family = e.target.value; }, "修改文本字体"));
      root.querySelector('[name="font_size_pt"]').addEventListener("change", (e) => mutate((x) => { x.props.font_size_pt = Math.max(5, Number(e.target.value) || 12); }, "修改字号"));
      root.querySelector('[name="txt_lh"]').addEventListener("change", (e) => mutate((x) => { x.props.line_height = Math.max(0.8, Math.min(3, Number(e.target.value) || 1.35)); }, "修改行高"));
      root.querySelector('[name="txt_ls"]').addEventListener("change", (e) => mutate((x) => { x.props.letter_spacing_mm = Math.max(0, Number(e.target.value) || 0); }, "修改字间距"));
      root.querySelector('[name="align"]').addEventListener("change", (e) => mutate((x) => { x.props.align = e.target.value; }, "修改对齐"));
      root.querySelector('[name="txt_valign"]').addEventListener("change", (e) => mutate((x) => { x.props.valign = e.target.value; }, "修改垂直对齐"));
      root.querySelector('[name="txt_bold"]').addEventListener("change", (e) => mutate((x) => { x.props.font_weight = e.target.checked ? "bold" : "normal"; }, "切换加粗"));
      root.querySelector('[name="txt_italic"]').addEventListener("change", (e) => mutate((x) => { x.props.font_style = e.target.checked ? "italic" : "normal"; }, "切换斜体"));
      root.querySelector('[name="txt_halo"]').addEventListener("change", (e) => mutate((x) => { x.props.halo = e.target.checked; }, "切换文字白色掩膜"));
      root.querySelector('[name="txt_vertical"]')?.addEventListener("change", (e) => mutate((x) => { x.props.vertical = e.target.checked; }, "切换竖排单字模式"));
      root.querySelectorAll("[data-txt-snap]").forEach((btn) => btn.addEventListener("click", () => {
        const mode = btn.dataset.txtSnap;
        const page = activePage(layout);
        const mf = layout.elements.find((e) => e.type === "mapFrame" && e.page_id === page.id);
        const refX = mf ? mf.geometry.x_mm : (page.margin_mm?.[3] ?? 10);
        const refY = mf ? mf.geometry.y_mm : (page.margin_mm?.[0] ?? 10);
        const refW = mf ? mf.geometry.width_mm : (page.width_mm - (page.margin_mm?.[3] ?? 10) - (page.margin_mm?.[1] ?? 10));
        const refH = mf ? mf.geometry.height_mm : (page.height_mm - (page.margin_mm?.[0] ?? 10) - (page.margin_mm?.[2] ?? 10));
        mutate((x) => {
          const w = Number(x.geometry.width_mm || 40);
          const h = Number(x.geometry.height_mm || 12);
          if (mode === "center-h") x.geometry.x_mm = Number((refX + (refW - w) / 2).toFixed(2));
          else if (mode === "left") x.geometry.x_mm = Number(refX.toFixed(2));
          else if (mode === "right") x.geometry.x_mm = Number((refX + refW - w).toFixed(2));
          else if (mode === "top") x.geometry.y_mm = Number(Math.max(2, refY - h - 3).toFixed(2));
          else if (mode === "bottom") x.geometry.y_mm = Number(Math.min(page.height_mm - h - 2, refY + refH + 3).toFixed(2));
        }, "文本图廓快速对齐");
      }));
      root.querySelector('[name="txt_bw"]').addEventListener("change", (e) => {
        const bw = Math.max(0, Number(e.target.value) || 0);
        mutate((x) => { x.frame_style = { ...(x.frame_style || {}), border_width_mm: bw, border_color: bw > 0 ? (x.frame_style?.border_color && x.frame_style.border_color !== "transparent" ? x.frame_style.border_color : "#000000") : "transparent" }; }, "修改文本框边框");
      });
      root.querySelector('[name="txt_bc"]').addEventListener("change", (e) => mutate((x) => { x.frame_style = { ...(x.frame_style || {}), border_color: e.target.value }; }, "修改文本框边框色"));
      root.querySelector('[name="txt_pad"]').addEventListener("change", (e) => mutate((x) => { x.props.padding_mm = Math.max(0, Number(e.target.value) || 0); }, "修改文本框内边距"));
      root.querySelector('[name="txt_bg_trans"]').addEventListener("change", (e) => mutate((x) => { x.frame_style = { ...(x.frame_style || {}), background: e.target.checked ? "transparent" : "#ffffff" }; }, "切换文本框背景"));
      mountCompactColor("#gw-el-text-color", el.props.color || "#0f172a", false, (t, hex) => { t.props.color = hex; }, "修改文字颜色");
    }
    if (el.type === "shape") {
      root.querySelector('[name="stroke_width_mm"]')?.addEventListener("change", (e) => {
        mutate((x) => { x.props.stroke_width_mm = Math.max(0, Math.min(12, Number(e.target.value) || 0)); }, "修改图形线宽");
      });
      root.querySelectorAll("[data-shape-ctab]").forEach((btn) => {
        btn.addEventListener("click", () => {
          activeShapeColorTab = btn.dataset.shapeCtab;
          renderElementPropertiesPanel();
        });
      });
      if (activeShapeColorTab === "fill") {
        mountCompactColor("#gw-el-shape-color", el.props.fill || "transparent", true, (t, hex) => {
          t.props.fill = hex;
          const dot = root.querySelector('[data-shape-ctab="fill"] .gw-insp-color-dot');
          if (dot) {
            dot.classList.toggle("is-transparent", hex === "transparent");
            dot.style.background = hex === "transparent" ? "" : hex;
          }
        }, "修改填充色");
      } else {
        mountCompactColor("#gw-el-shape-color", el.props.stroke || "#0f172a", false, (t, hex) => {
          t.props.stroke = hex;
          const dot = root.querySelector('[data-shape-ctab="stroke"] .gw-insp-color-dot');
          if (dot) dot.style.background = hex;
        }, "修改描边色");
      }
    }
    if (el.type === "legend") {
      root.querySelector('[name="leg_source_mode"]')?.addEventListener("change", (e) => {
        mutate((x) => { x.props.source_mode = e.target.value; }, "切换图例数据源模式");
      });
      root.querySelector('[name="title"]')?.addEventListener("change", (e) => mutate((x) => { x.props.title = e.target.value; }, "修改图例标题"));
      root.querySelector('[name="leg_title_pos"]')?.addEventListener("change", (e) => mutate((x) => { x.props.title_pos = e.target.value; }, "修改图例标题位置"));
      root.querySelector('[name="leg_font"]')?.addEventListener("change", (e) => mutate((x) => { x.props.font_family = e.target.value; }, "修改图例字体"));
      root.querySelector('[name="columns"]')?.addEventListener("change", (e) => mutate((x) => { x.props.columns = Math.max(1, Math.min(8, Number(e.target.value) || 1)); }, "修改图例列数"));
      root.querySelector('[name="leg_fs"]')?.addEventListener("change", (e) => mutate((x) => { x.props.font_size_pt = Math.max(5, Math.min(18, Number(e.target.value) || 8.5)); }, "修改图例字号"));
      root.querySelector('[name="leg_tc"]')?.addEventListener("change", (e) => mutate((x) => { x.props.text_color = e.target.value; }, "修改图例文字颜色"));
      root.querySelector('[name="leg_rgap"]')?.addEventListener("change", (e) => mutate((x) => { x.props.row_gap_mm = Math.max(0, Number(e.target.value) || 0); }, "调整图例行距"));
      root.querySelector('[name="leg_cgap"]')?.addEventListener("change", (e) => mutate((x) => { x.props.col_gap_mm = Math.max(0, Number(e.target.value) || 0); }, "调整图例列距"));
      root.querySelector('[name="leg_pad"]')?.addEventListener("change", (e) => mutate((x) => { x.props.padding_mm = Math.max(0, Number(e.target.value) || 0); }, "调整图例内边距"));
      root.querySelector('[name="leg_sww"]')?.addEventListener("change", (e) => mutate((x) => { x.props.swatch_w_mm = Math.max(2, Number(e.target.value) || 5.5); }, "调整图例符号宽度"));
      root.querySelector('[name="leg_swh"]')?.addEventListener("change", (e) => mutate((x) => { x.props.swatch_h_mm = Math.max(1.5, Number(e.target.value) || 3.2); }, "调整图例符号高度"));
      root.querySelector('[name="leg_bw"]')?.addEventListener("change", (e) => {
        const bw = Math.max(0, Math.min(3, Number(e.target.value) || 0));
        mutate((x) => {
          x.frame_style = { ...(x.frame_style || {}), border_width_mm: bw, border_color: bw > 0 ? (x.frame_style?.border_color && x.frame_style.border_color !== "transparent" ? x.frame_style.border_color : "#334155") : "transparent" };
        }, "修改图例边框");
      });
      root.querySelector('[name="leg_bg_trans"]')?.addEventListener("change", (e) => {
        mutate((x) => { x.frame_style = { ...(x.frame_style || {}), background: e.target.checked ? "transparent" : "rgba(255,255,255,0.92)" }; }, "切换图例透明背景");
      });
      root.querySelector('[name="leg_divider"]')?.addEventListener("change", (e) => mutate((x) => { x.props.show_divider = e.target.checked; }, "切换图例分隔线"));
      const refreshLegendVisibleExtent = async () => {
        const mf = findBoundMapFrame(layout, el.props?.map_frame_id);
        const entry = mf ? api.mapFrameRenderers?.get?.(mf.id) : null;
        const b = entry?.glMap?.getBounds?.();
        let bounds = b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] : null;
        if (!bounds && Array.isArray(mf?.props?.extent_wgs84) && mf.props.extent_wgs84.length === 4) {
          bounds = mf.props.extent_wgs84;
        }
        if (!bounds) {
          api.toast("请先绑定并加载地图框后再刷新可见地类", true);
          return;
        }
        const doc = mf?.props?.map_id ? window.GWDocuments?.getDocument?.(mf.props.map_id) : window.GWDocuments?.getDocument?.();
        const visMap = {};
        let totalClasses = 0;
        for (const lyr of (doc?.layers || [])) {
          if (!lyr || !lyr.visible || !lyr.categorized?.field) continue;
          const srcPath = lyr.sourcePath || lyr.path || lyr.nativeRegistration?.sourcePath || "";
          const srcLayer = lyr.sourceLayer || lyr.nativeRegistration?.sourceLayer || lyr.name || "";
          if (srcPath) {
            try {
              const payload = { path: srcPath, layer: srcLayer, bounds, field: lyr.categorized.field };
              const res = typeof window.GWSystem?.api === "function"
                ? await window.GWSystem.api("/api/layout/visible-legend-values", { method: "POST", data: payload })
                : await (await fetch("/api/layout/visible-legend-values", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })).json();
              if (res?.ok && Array.isArray(res.values)) {
                visMap[lyr.id] = res.values;
                totalClasses += res.values.length;
              }
            } catch (_) {}
          } else if (Array.isArray(lyr.features)) {
            const vals = new Set();
            for (const f of lyr.features) {
              const v = f.properties?.[lyr.categorized.field];
              if (v !== null && v !== undefined && String(v).trim() !== "") vals.add(String(v));
            }
            visMap[lyr.id] = Array.from(vals);
            totalClasses += vals.size;
          }
        }
        const summaryTxt = `当前地图框内实测可见地类：${totalClasses} 类`;
        mutate((x) => {
          x.props._visible_values_map = visMap;
          x.props._visible_values_summary = summaryTxt;
        }, "刷新图例可见地类");
        const sumEl = root.querySelector("#gw-leg-vis-summary");
        if (sumEl) sumEl.textContent = summaryTxt;
        api.toast(`已刷新图例可见地类：当前地图框内共 ${totalClasses} 类`);
      };
      root.querySelector('[name="leg_only_visible"]')?.addEventListener("change", async (e) => {
        const checked = e.target.checked;
        mutate((x) => { x.props.only_visible_in_extent = checked; }, "切换仅显示当前地图框内可见地类");
        if (checked) await refreshLegendVisibleExtent();
      });
      root.querySelector('[data-leg-preset="refresh_visible"]')?.addEventListener("click", async () => {
        mutate((x) => { x.props.only_visible_in_extent = true; }, "开启并刷新可见地类");
        await refreshLegendVisibleExtent();
      });
      root.querySelector('[name="map_frame_id"]')?.addEventListener("change", (e) => mutate((x) => { x.props.map_frame_id = e.target.value || null; }, "更改图例绑定地图框"));
      root.querySelector('[data-leg-preset="appendix_a"]')?.addEventListener("click", () => {
        mutate((x) => {
          x.props.source_mode = "custom";
          x.props.custom_items = CADASTRAL_APPENDIX_A_LEGEND.map((it) => ({ ...it }));
          x.frame_style = { ...(x.frame_style || {}), background: "transparent", border_width_mm: 0, border_color: "transparent" };
        }, "载入地籍规范附录A图式");
        api.toast("已载入《地籍图编制技术规范》附录A 14项标准图式");
      });
      root.querySelector('[data-leg-preset="clear_custom"]')?.addEventListener("click", () => {
        mutate((x) => { x.props.source_mode = "auto"; }, "切换图例自动联动图层");
        api.toast("已切换为自动联动地图可见图层");
      });
    }
    if (el.type === "scaleBar") {
      root.querySelector('[name="sb_style"]')?.addEventListener("change", (e) => mutate((x) => { x.props.style = e.target.value; }, "修改比例尺样式"));
      root.querySelector('[name="sb_unit"]')?.addEventListener("change", (e) => mutate((x) => { x.props.unit = e.target.value; }, "修改比例尺单位"));
      root.querySelector('[name="sb_segs"]')?.addEventListener("change", (e) => mutate((x) => { x.props.segments = Math.max(2, Math.min(6, Number(e.target.value) || 4)); }, "修改比例尺分段数"));
      root.querySelector('[name="sb_subs"]')?.addEventListener("change", (e) => mutate((x) => { x.props.subdivisions = Math.max(2, Math.min(10, Number(e.target.value) || 5)); }, "修改左侧细分数"));
      root.querySelector('[name="sb_barh"]')?.addEventListener("change", (e) => mutate((x) => { x.props.bar_height_mm = Math.max(0.8, Math.min(6, Number(e.target.value) || 1.7)); }, "修改比例尺高度"));
      root.querySelector('[name="sb_col"]')?.addEventListener("change", (e) => mutate((x) => { x.props.color = e.target.value; }, "修改比例尺颜色"));
      root.querySelector('[name="sb_fs"]')?.addEventListener("change", (e) => mutate((x) => { x.props.font_size_pt = Math.max(5, Number(e.target.value) || 7); }, "修改刻度字号"));
      root.querySelector('[name="sb_rfs"]')?.addEventListener("change", (e) => mutate((x) => { x.props.ratio_font_size_pt = Math.max(6, Number(e.target.value) || 8.5); }, "修改数字比例尺字号"));
      root.querySelector('[name="sb_font"]')?.addEventListener("change", (e) => mutate((x) => { x.props.font_family = e.target.value; }, "修改比例尺字体"));
      root.querySelector('[name="sb_bw"]')?.addEventListener("change", (e) => {
        const bw = Math.max(0, Number(e.target.value) || 0);
        mutate((x) => { x.frame_style = { ...(x.frame_style || {}), border_width_mm: bw, border_color: bw > 0 ? "#000000" : "transparent" }; }, "修改比例尺边框");
      });
      root.querySelector('[name="sb_bg_trans"]')?.addEventListener("change", (e) => mutate((x) => { x.frame_style = { ...(x.frame_style || {}), background: e.target.checked ? "transparent" : "#ffffff" }; }, "切换比例尺背景"));
      root.querySelector('[name="sb_ratio_pos"]')?.addEventListener("change", (e) => mutate((x) => { x.props.ratio_pos = e.target.value; }, "修改数字比例尺位置"));
      root.querySelector('[name="map_frame_id"]')?.addEventListener("change", (e) => mutate((x) => { x.props.map_frame_id = e.target.value || null; }, "更改比例尺绑定地图框"));
      root.querySelector('[name="sb_scale_override"]')?.addEventListener("change", (e) => {
        const v = Number(e.target.value);
        mutate((x) => { x.props.scale_override = (Number.isFinite(v) && v >= 100) ? Math.round(v) : null; }, "设置自定义比例尺分母", "", { keepInspector: true });
      });
    }
    if (el.type === "northArrow") {
      root.querySelectorAll("[data-na-style]").forEach((b) => b.addEventListener("click", () => mutate((x) => { x.props.style = b.dataset.naStyle; }, "切换指北针样式")));
      mountCompactColor("#gw-el-na-color", el.props.color || "#0f172a", false, (t, hex) => { t.props.color = hex; }, "修改指北针颜色");
    }
    if (el.type === "table") {
      root.querySelectorAll("[data-tbl-act]").forEach((btn) => btn.addEventListener("click", () => {
        const act = btn.dataset.tblAct;
        mutate((x) => {
          const rows = Array.isArray(x.props.rows) && x.props.rows.length ? x.props.rows.map((r) => [...r]) : [["列1", "列2"], ["", ""]];
          const cols = rows[0].length || 2;
          if (act === "add-row") rows.push(Array(cols).fill(""));
          else if (act === "del-row" && rows.length > 1) rows.pop();
          else if (act === "add-col") rows.forEach((r, i) => r.push(i === 0 && x.props.has_header ? `列${cols + 1}` : ""));
          else if (act === "del-col" && cols > 1) rows.forEach((r) => r.pop());
          x.props.rows = rows;
        }, "调整表格行列");
      }));
    }
    if (el.type === "image") {
      root.querySelector('[name="img_fit"]')?.addEventListener("change", (e) => mutate((x) => { x.props.fit = e.target.value; }, "修改图片适配方式"));
    }

    // === Multi-selection batch actions card ===
    if (sel.length > 1) {
      const batchCard = document.createElement("div");
      batchCard.className = "gw-insp-card";
      batchCard.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">批量操作（已选 ${sel.length} 项）</span></div>
        <div class="gw-pro-outline-actions">
          <button type="button" data-ba="group">编组</button>
          <button type="button" data-ba="ungroup">解组</button>
          <button type="button" data-ba="lock">锁定</button>
          <button type="button" data-ba="unlock">解锁</button>
        </div>
        <div class="gw-pro-outline-actions" style="margin-top:5px;">
          <button type="button" data-ba="left">左对齐</button>
          <button type="button" data-ba="center-h">水平居中</button>
          <button type="button" data-ba="top">顶对齐</button>
          <button type="button" data-ba="center-v">垂直居中</button>
        </div>
      `;
      batchCard.querySelector('[data-ba="group"]').addEventListener("click", () => groupSelected());
      batchCard.querySelector('[data-ba="ungroup"]').addEventListener("click", () => ungroupSelected());
      batchCard.querySelector('[data-ba="lock"]').addEventListener("click", () => setLocked(true));
      batchCard.querySelector('[data-ba="unlock"]').addEventListener("click", () => setLocked(false));
      ["left", "center-h", "top", "center-v"].forEach((m) => {
        batchCard.querySelector(`[data-ba="${m}"]`).addEventListener("click", () => alignElements(m));
      });
      root.appendChild(batchCard);
    }

    // === MapFrame Pro card: Grid / Double-Frame / Bearing / Clip / Extent Indicator ===
    if (el.type === "mapFrame") {
      const g = el.props?.grid || {};
      const ext = el.props?.extent_indicator || {};
      const otherMfs = layout.elements.filter((x) => x.type === "mapFrame" && x.id !== el.id);
      const mfProCard = document.createElement("div");
      mfProCard.className = "gw-insp-card";
      mfProCard.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">图廓、格网与联动</span></div>
        <div class="gw-insp-row2">
          <div class="gw-insp-field"><label>地图旋转角 (°)</label><input type="number" data-mfp="bearing" min="-180" max="180" value="${Math.round(Number(el.props?.bearing || 0))}"/></div>
          <div class="gw-insp-field"><label>裁剪形状</label>
            <select data-mfp="clip_shape">
              <option value="rect"${(el.props?.clip_shape || "rect") === "rect" ? " selected" : ""}>标准矩形</option>
              <option value="rounded"${el.props?.clip_shape === "rounded" ? " selected" : ""}>圆角矩形</option>
              <option value="ellipse"${el.props?.clip_shape === "ellipse" ? " selected" : ""}>圆形 / 椭圆</option>
              <option value="octagon"${el.props?.clip_shape === "octagon" ? " selected" : ""}>八边形</option>
            </select>
          </div>
        </div>
        <label class="gw-insp-check"><input type="checkbox" data-mfp="double_frame"${g.double_frame ? " checked" : ""}/> 启用双线标准内外图廓</label>
        <div class="gw-insp-row2" style="${g.double_frame ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>图廓间距 (mm)</label><input type="number" data-mfp="frame_gap_mm" min="2" max="15" step="0.5" value="${g.frame_gap_mm ?? 3.5}"/></div>
          <label class="gw-insp-check" style="margin-top:16px;"><input type="checkbox" data-mfp="corner_labels"${g.corner_labels !== false ? " checked" : ""}/> 四角坐标注记</label>
        </div>
        <label class="gw-insp-check"><input type="checkbox" data-mfp="grid_enabled"${g.enabled ? " checked" : ""}/> 显示坐标格网与刻度注记</label>
        <div class="gw-insp-row2" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>格网类型</label>
            <select data-mfp="grid_type">
              <option value="graticule"${(g.type || "graticule") === "graticule" ? " selected" : ""}>经纬网 (度分秒)</option>
              <option value="gauss_km"${g.type === "gauss_km" ? " selected" : ""}>国标高斯3°带公里网</option>
              <option value="gauss6_km"${g.type === "gauss6_km" ? " selected" : ""}>国标高斯6°带(1:5万)</option>
              <option value="kilometer"${g.type === "kilometer" ? " selected" : ""}>墨卡托公里网 (km)</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>格网样式</label>
            <select data-mfp="grid_style">
              <option value="lines"${(g.style || "lines") === "lines" ? " selected" : ""}>网格线</option>
              <option value="crosshairs"${g.style === "crosshairs" ? " selected" : ""}>十字丝</option>
              <option value="ticks"${g.style === "ticks" ? " selected" : ""}>仅边框刻度</option>
            </select>
          </div>
        </div>
        <div class="gw-insp-row2" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>内外图廓连接</label>
            <select data-mfp="band_line_mode">
              <option value="short_tick"${(!g.band_line_mode || g.band_line_mode === "short_tick") ? " selected" : ""}>内图廓短刻度</option>
              <option value="connect_both"${g.band_line_mode === "connect_both" ? " selected" : ""}>四边连接内外图廓</option>
              <option value="connect_tb"${g.band_line_mode === "connect_tb" ? " selected" : ""}>仅上下连接内外图廓</option>
              <option value="connect_lr"${g.band_line_mode === "connect_lr" ? " selected" : ""}>仅左右连接内外图廓</option>
              <option value="none"${g.band_line_mode === "none" ? " selected" : ""}>无图廓刻度线</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>短刻度长(mm)</label><input type="number" data-mfp="tick_len_mm" min="0.5" max="12" step="0.5" value="${g.tick_len_mm ?? 1.5}"/></div>
        </div>
        <div class="gw-insp-row2" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>格网注记位置</label>
            <select data-mfp="label_pos">
              <option value="band"${(!g.label_pos && g.double_frame) || g.label_pos === "band" ? " selected" : ""}>内外图廓带内</option>
              <option value="outside"${g.label_pos === "outside" || (!g.label_pos && !g.double_frame) ? " selected" : ""}>外图廓外侧</option>
              <option value="inside"${g.label_pos === "inside" ? " selected" : ""}>内图廓内侧</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>注记偏移(mm)</label><input type="number" data-mfp="label_off_mm" min="0.5" max="10" step="0.5" value="${g.label_offset_mm ?? 1.5}"/></div>
        </div>
        <div class="gw-insp-row2" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>左右注记方向</label>
            <select data-mfp="lr_label_dir">
              <option value="auto"${(!g.left_right_label_dir || g.left_right_label_dir === "auto") ? " selected" : ""}>自动适配</option>
              <option value="horizontal"${g.left_right_label_dir === "horizontal" ? " selected" : ""}>水平(字头向北)</option>
              <option value="vertical_ccw"${g.left_right_label_dir === "vertical_ccw" ? " selected" : ""}>沿框竖排(-90°)</option>
              <option value="vertical_cw"${g.left_right_label_dir === "vertical_cw" ? " selected" : ""}>沿框竖排(+90°)</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>内延刻度(mm)</label><input type="number" data-mfp="inward_tick_mm" min="0" max="8" step="0.5" value="${g.inward_tick_mm ?? 0}"/></div>
        </div>
        <div class="gw-insp-row2" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>四角注记位置</label>
            <select data-mfp="corner_label_pos">
              <option value="band"${(!g.corner_label_pos && g.double_frame) || g.corner_label_pos === "band" ? " selected" : ""}>内外图廓带内(四至)</option>
              <option value="outside"${g.corner_label_pos === "outside" || (!g.corner_label_pos && !g.double_frame) ? " selected" : ""}>外图廓外侧</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>坐标单位</label>
            <select data-mfp="coord_unit">
              <option value="km"${(!g.coord_unit || g.coord_unit === "km") ? " selected" : ""}>公里 (km)</option>
              <option value="m"${g.coord_unit === "m" ? " selected" : ""}>米 (m)</option>
            </select>
          </div>
        </div>
        <div class="gw-insp-row3" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>间隔模式</label>
            <select data-mfp="interval_mode">
              <option value="auto"${(!g.interval_mode || g.interval_mode === "auto") ? " selected" : ""}>按分格自动</option>
              <option value="fixed"${g.interval_mode === "fixed" ? " selected" : ""}>固定间隔</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>X间隔(m/秒)</label><input type="number" data-mfp="interval_x" min="5" step="50" value="${g.interval_x || ""}" placeholder="自动"/></div>
          <div class="gw-insp-field"><label>Y间隔(m/秒)</label><input type="number" data-mfp="interval_y" min="5" step="50" value="${g.interval_y || ""}" placeholder="自动"/></div>
        </div>
        <div class="gw-insp-row3" style="${g.double_frame ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>外廓宽mm</label><input type="number" data-mfp="outer_w" min="0.2" max="3" step="0.05" value="${g.outer_width_mm ?? 0.8}"/></div>
          <div class="gw-insp-field"><label>内廓宽mm</label><input type="number" data-mfp="inner_w" min="0.1" max="2" step="0.05" value="${g.inner_width_mm ?? 0.25}"/></div>
          <div class="gw-insp-field"><label>图廓颜色</label><input type="color" data-mfp="grid_col" value="${g.color || "#000000"}" style="height:26px;padding:2px;"/></div>
        </div>
        <div class="gw-insp-row3" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>横向分格</label><input type="number" data-mfp="divs_x" min="2" max="12" value="${g.divisions_x || 4}"/></div>
          <div class="gw-insp-field"><label>纵向分格</label><input type="number" data-mfp="divs_y" min="2" max="12" value="${g.divisions_y || 3}"/></div>
          <div class="gw-insp-field"><label>注记字号</label><input type="number" data-mfp="grid_fs" min="6" max="16" step="0.5" value="${g.font_size || 9}"/></div>
        </div>
        <div class="gw-insp-row3" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <div class="gw-insp-field"><label>小数位数</label><input type="number" data-mfp="coord_dec" min="0" max="3" value="${g.coord_decimals ?? (g.type === "graticule" ? 0 : 2)}"/></div>
          <div class="gw-insp-field"><label>带号(空自)</label><input type="number" data-mfp="gauss_zone" min="1" max="120" value="${g.gauss_zone || ""}" placeholder="自动"/></div>
          <div class="gw-insp-field"><label>十字丝mm</label><input type="number" data-mfp="cross_mm" min="1" max="10" step="0.5" value="${g.crosshair_mm ?? 3.0}"/></div>
        </div>
        <div class="gw-insp-row2" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <label class="gw-insp-check"><input type="checkbox" data-mfp="grid_labels"${g.show_labels !== false ? " checked" : ""}/> 刻度坐标注记</label>
          <label class="gw-insp-check"><input type="checkbox" data-mfp="grid_dashed"${g.dashed ? " checked" : ""}/> 虚线网格</label>
        </div>
        <div class="gw-insp-row2" style="${g.enabled ? "" : "opacity:0.5;pointer-events:none;"}">
          <label class="gw-insp-check"><input type="checkbox" data-mfp="gb_omit_prefix"${g.gb_omit_prefix ? " checked" : ""}/> 国标高位小字省略</label>
          <div class="gw-insp-field"><label>四角坐标制式</label>
            <select data-mfp="corner_coord_mode">
              <option value="auto"${(!g.corner_coord_mode || g.corner_coord_mode === "auto") ? " selected" : ""}>自动(国标经纬度)</option>
              <option value="dms"${g.corner_coord_mode === "dms" ? " selected" : ""}>度分秒经纬度</option>
              <option value="proj"${g.corner_coord_mode === "proj" ? " selected" : ""}>高斯投影坐标</option>
            </select>
          </div>
        </div>
        <div class="gw-insp-field" style="${g.double_frame ? "" : "opacity:0.5;pointer-events:none;"}"><label>四角注记排布</label>
          <select data-mfp="corner_layout">
            <option value=""${!g.corner_layout ? " selected" : ""}>自动(经纬度跨线分排)</option>
            <option value="gb_split"${g.corner_layout === "gb_split" ? " selected" : ""}>国标跨线分排(度/分秒)</option>
            <option value="single_line"${g.corner_layout === "single_line" ? " selected" : ""}>单行紧贴角框</option>
          </select>
        </div>
        <div class="gw-insp-btn-row" style="margin-top:6px;">
          <button type="button" class="is-primary" data-mfp-preset="gb10000">1:10000 国标公里网</button>
          <button type="button" data-mfp-preset="gb500">1:500/1000/2000 矩形网</button>
        </div>
        ${otherMfs.length ? `
          <label class="gw-insp-check" style="margin-top:6px;"><input type="checkbox" data-mfp="ext_enabled"${ext.enabled ? " checked" : ""}/> 启用鹰眼范围指示器</label>
          <div class="gw-insp-field" style="${ext.enabled ? "" : "opacity:0.5;pointer-events:none;"}"><label>指示目标地图框</label>
            <select data-mfp="ext_target">
              ${otherMfs.map((m) => `<option value="${m.id}"${m.id === ext.target_frame_id ? " selected" : ""}>${esc(m.name)}</option>`).join("")}
            </select>
          </div>
        ` : ""}
      `;
      const mutGrid = (fn, lbl) => mutate((x) => { x.props.grid = { ...(x.props.grid || {}) }; fn(x.props.grid); }, lbl);
      mfProCard.querySelector('[data-mfp="bearing"]').addEventListener("change", (e) => {
        const deg = Math.max(-180, Math.min(180, Number(e.target.value) || 0));
        mutate((x) => { x.props.bearing = deg; }, "旋转地图框内容");
      });
      mfProCard.querySelector('[data-mfp="clip_shape"]').addEventListener("change", (e) => mutate((x) => { x.props.clip_shape = e.target.value; }, "切换地图框裁剪形状"));
      mfProCard.querySelector('[data-mfp="double_frame"]').addEventListener("change", (e) => mutGrid((gg) => { gg.double_frame = e.target.checked; }, "切换双线图廓"));
      mfProCard.querySelector('[data-mfp="grid_enabled"]').addEventListener("change", (e) => mutGrid((gg) => { gg.enabled = e.target.checked; }, "切换坐标格网"));
      mfProCard.querySelector('[data-mfp="grid_type"]').addEventListener("change", (e) => mutGrid((gg) => { gg.type = e.target.value; }, "切换格网类型"));
      mfProCard.querySelector('[data-mfp="grid_style"]').addEventListener("change", (e) => mutGrid((gg) => { gg.style = e.target.value; }, "切换格网样式"));
      mfProCard.querySelector('[data-mfp="divs_x"]').addEventListener("change", (e) => mutGrid((gg) => { gg.divisions_x = Math.max(2, Math.min(12, Number(e.target.value) || 4)); }, "调整格网分格"));
      mfProCard.querySelector('[data-mfp="divs_y"]').addEventListener("change", (e) => mutGrid((gg) => { gg.divisions_y = Math.max(2, Math.min(12, Number(e.target.value) || 3)); }, "调整格网分格"));
      mfProCard.querySelector('[data-mfp="ext_enabled"]')?.addEventListener("change", (e) => {
        mutate((x) => {
          x.props.extent_indicator = {
            ...(x.props.extent_indicator || {}),
            enabled: e.target.checked,
            target_frame_id: x.props.extent_indicator?.target_frame_id || otherMfs[0]?.id || null,
          };
        }, "切换鹰眼范围指示器");
      });
      mfProCard.querySelector('[data-mfp="frame_gap_mm"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.frame_gap_mm = Math.max(2, Math.min(15, Number(e.target.value) || 3.5)); }, "调整双线图廓间距"));
      mfProCard.querySelector('[data-mfp="outer_w"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.outer_width_mm = Math.max(0.2, Number(e.target.value) || 0.8); }, "调整外图廓线宽"));
      mfProCard.querySelector('[data-mfp="inner_w"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.inner_width_mm = Math.max(0.1, Number(e.target.value) || 0.25); }, "调整内图廓线宽"));
      mfProCard.querySelector('[data-mfp="grid_col"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.color = e.target.value; }, "修改图廓与格网颜色"));
      mfProCard.querySelector('[data-mfp="grid_fs"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.font_size = Math.max(6, Number(e.target.value) || 9); }, "修改格网注记字号"));
      mfProCard.querySelector('[data-mfp="coord_dec"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.coord_decimals = Math.max(0, Math.min(3, Number(e.target.value) || 0)); }, "修改坐标小数位"));
      mfProCard.querySelector('[data-mfp="gauss_zone"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.gauss_zone = e.target.value ? Number(e.target.value) : ""; }, "设置高斯投影带号"));
      mfProCard.querySelector('[data-mfp="cross_mm"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.crosshair_mm = Math.max(1, Number(e.target.value) || 3); }, "修改十字丝长度"));
      mfProCard.querySelector('[data-mfp="grid_labels"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.show_labels = e.target.checked; }, "切换格网坐标注记"));
      mfProCard.querySelector('[data-mfp="band_line_mode"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.band_line_mode = e.target.value; }, "切换内外图廓连接方式"));
      mfProCard.querySelector('[data-mfp="tick_len_mm"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.tick_len_mm = Math.max(0.5, Math.min(12, Number(e.target.value) || 1.5)); }, "调整图廓短刻度长度"));
      mfProCard.querySelector('[data-mfp="label_pos"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.label_pos = e.target.value; }, "调整格网注记位置"));
      mfProCard.querySelector('[data-mfp="label_off_mm"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.label_offset_mm = Math.max(0.5, Math.min(10, Number(e.target.value) || 1.5)); }, "调整格网注记偏移"));
      mfProCard.querySelector('[data-mfp="lr_label_dir"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.left_right_label_dir = e.target.value; }, "调整左右注记方向"));
      mfProCard.querySelector('[data-mfp="inward_tick_mm"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.inward_tick_mm = Math.max(0, Math.min(8, Number(e.target.value) || 0)); }, "调整内图廓内延刻度"));
      mfProCard.querySelector('[data-mfp="corner_label_pos"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.corner_label_pos = e.target.value; }, "调整四角注记位置"));
      mfProCard.querySelector('[data-mfp="coord_unit"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.coord_unit = e.target.value; }, "切换格网坐标单位"));
      mfProCard.querySelector('[data-mfp="interval_mode"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.interval_mode = e.target.value; }, "切换格网间隔模式"));
      mfProCard.querySelector('[data-mfp="interval_x"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.interval_x = e.target.value ? Math.max(5, Number(e.target.value)) : ""; }, "设置横向格网间隔"));
      mfProCard.querySelector('[data-mfp="interval_y"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.interval_y = e.target.value ? Math.max(5, Number(e.target.value)) : ""; }, "设置纵向格网间隔"));
      mfProCard.querySelector('[data-mfp="gb_omit_prefix"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.gb_omit_prefix = e.target.checked; }, "切换国标高位小字省略"));
      mfProCard.querySelector('[data-mfp="corner_coord_mode"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.corner_coord_mode = e.target.value; }, "切换四角坐标制式"));
      mfProCard.querySelector('[data-mfp="corner_layout"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.corner_layout = e.target.value || undefined; }, "切换四角注记排布"));
      mfProCard.querySelector('[data-mfp-preset="gb10000"]')?.addEventListener("click", () => {
        const z = api.zoomFromScale?.(10000, el.props?.center?.[0] || 32);
        mutate((x) => {
          x.props.scale_denominator = 10000;
          if (Number.isFinite(z)) x.props.zoom = z;
          x.props.grid = {
            ...(x.props.grid || {}),
            enabled: true,
            double_frame: true,
            frame_gap_mm: 8.0,
            outer_width_mm: 0.8,
            inner_width_mm: 0.25,
            type: "gauss_km",
            style: "ticks",
            band_line_mode: "connect_both",
            tick_len_mm: 8.0,
            label_pos: "band",
            label_offset_mm: 1.5,
            corner_label_pos: "band",
            interval_mode: "fixed",
            interval_x: 1000,
            interval_y: 1000,
            coord_unit: "km",
            show_labels: true,
            corner_labels: true,
            corner_coord_mode: "dms",
            corner_layout: "gb_split",
            gb_omit_prefix: true,
            coord_decimals: 0,
            color: "#000000",
          };
        }, "应用 1:10000 国标公里网预设");
        api.toast("已应用 1:10000 国标双线图廓(8mm) + 1km 内外图廓连接刻度 + 四角经纬度跨线分排");
      });
      mfProCard.querySelector('[data-mfp-preset="gb500"]')?.addEventListener("click", () => {
        const sc = Number(el.props?.scale_denominator || 500);
        const stdSc = sc <= 750 ? 500 : (sc <= 1500 ? 1000 : 2000);
        const stepM = stdSc === 500 ? 50 : (stdSc === 1000 ? 100 : 200);
        const z = api.zoomFromScale?.(stdSc, el.props?.center?.[0] || 32);
        mutate((x) => {
          x.props.scale_denominator = stdSc;
          if (Number.isFinite(z)) x.props.zoom = z;
          x.props.grid = {
            ...(x.props.grid || {}),
            enabled: true,
            double_frame: true,
            frame_gap_mm: 8.0,
            outer_width_mm: 0.8,
            inner_width_mm: 0.25,
            type: "gauss_km",
            style: "ticks",
            band_line_mode: "connect_both",
            tick_len_mm: 8.0,
            label_pos: "band",
            label_offset_mm: 1.5,
            corner_label_pos: "band",
            interval_mode: "fixed",
            interval_x: stepM,
            interval_y: stepM,
            coord_unit: "km",
            show_labels: true,
            corner_labels: true,
            corner_coord_mode: "proj",
            gb_omit_prefix: false,
            coord_decimals: 2,
            color: "#000000",
          };
        }, `应用 1:${stdSc} 国标矩形方里网预设`);
        api.toast(`已应用 1:${stdSc} 矩形方里网(${stepM}m) + 内外图廓全连接 + 图廓带内四至注记`);
      });
      mfProCard.querySelector('[data-mfp="grid_dashed"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.dashed = e.target.checked; }, "切换虚线网格"));
      mfProCard.querySelector('[data-mfp="corner_labels"]')?.addEventListener("change", (e) => mutGrid((gg) => { gg.corner_labels = e.target.checked; }, "切换四角坐标注记"));
      mfProCard.querySelector('[data-mfp="ext_target"]')?.addEventListener("change", (e) => {
        mutate((x) => { x.props.extent_indicator = { ...(x.props.extent_indicator || {}), target_frame_id: e.target.value }; }, "修改鹰眼目标地图框");
      });
      root.appendChild(mfProCard);

      // === MapFrame Feature Labels Card (单行 / 国标地籍分式注记 + 0.5mm 白色掩膜) ===
      const doc = el.props?.map_id ? window.GWDocuments?.getDocument?.(el.props.map_id) : window.GWDocuments?.getDocument?.();
      const vecLyrs = (doc?.layers || []).filter((l) => l && l.kind !== "table" && l.kind !== "raster");
      const lb = el.props?.labels || {};
      const selLyr = vecLyrs.find((l) => l.id === lb.layer_id) || vecLyrs[0] || null;
      const lyrFields = [];
      if (selLyr) {
        const pushF = (f) => { const n = typeof f === "string" ? f : (f?.name || f?.key); if (n && !lyrFields.includes(n)) lyrFields.push(n); };
        (selLyr.fields || []).forEach(pushF);
        (selLyr.nativeStyleFields || []).forEach(pushF);
        (selLyr.nativeRegistration?.layer?.fields || []).forEach(pushF);
        if (!lyrFields.length && Array.isArray(selLyr.features) && selLyr.features[0]?.properties) {
          Object.keys(selLyr.features[0].properties).forEach(pushF);
        }
      }
      const lblCard = document.createElement("div");
      lblCard.className = "gw-insp-card";
      lblCard.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">要素注记生成（含地籍分式注记）</span></div>
        <label class="gw-insp-check"><input type="checkbox" data-mfl="enabled"${lb.enabled ? " checked" : ""}/> 启用地图框要素注记</label>
        <div class="gw-insp-row2">
          <div class="gw-insp-field"><label>注记图层</label>
            <select data-mfl="layer_id">
              ${vecLyrs.length ? vecLyrs.map((l) => `<option value="${esc(l.id)}"${l.id === (lb.layer_id || selLyr?.id) ? " selected" : ""}>${esc(l.name)}</option>`).join("") : '<option value="">无矢量图层</option>'}
            </select>
          </div>
          <div class="gw-insp-field"><label>注记样式</label>
            <select data-mfl="mode">
              <option value="single"${(lb.mode || "single") === "single" ? " selected" : ""}>单行注记</option>
              <option value="fraction"${lb.mode === "fraction" ? " selected" : ""}>国标分式 (分子/分母)</option>
            </select>
          </div>
        </div>
        <div class="gw-insp-row2">
          <div class="gw-insp-field"><label>${lb.mode === "fraction" ? "分子字段（如宗地号/权属人）" : "注记字段"}</label>
            <input type="text" list="gw-mfl-flds" data-mfl="top_field" value="${esc(lb.top_field || lyrFields[0] || "")}" placeholder="如 ZDDM / DJQDM"/>
          </div>
          <div class="gw-insp-field" style="${lb.mode === "fraction" ? "" : "opacity:0.45;pointer-events:none;"}"><label>分母字段（如地类代码）</label>
            <input type="text" list="gw-mfl-flds" data-mfl="bottom_field" value="${esc(lb.bottom_field || lyrFields[1] || "")}" placeholder="如 DLDM"/>
          </div>
        </div>
        <datalist id="gw-mfl-flds">${lyrFields.map((f) => `<option value="${esc(f)}"></option>`).join("")}</datalist>
        <div class="gw-insp-row3">
          <div class="gw-insp-field"><label>字号(pt)</label><input type="number" data-mfl="font_size_pt" min="6" max="20" step="0.5" value="${lb.font_size_pt || 8.5}"/></div>
          <div class="gw-insp-field"><label>颜色</label><input type="color" data-mfl="color" value="${lb.color || "#000000"}" style="height:26px;padding:2px;"/></div>
          <div class="gw-insp-field"><label>最小图斑px</label><input type="number" data-mfl="min_px" min="0" max="120" value="${lb.min_px ?? 18}"/></div>
        </div>
        <div class="gw-insp-row2">
          <div class="gw-insp-field"><label>字体家族</label><select data-mfl="font_family">${fontSelectOptions(lb.font_family || "'DengXian','Microsoft YaHei',sans-serif")}</select></div>
          <div class="gw-insp-field"><label>掩膜宽(mm)</label><input type="number" data-mfl="halo_mm" min="0.1" max="2" step="0.1" value="${lb.halo_mm ?? 0.5}"/></div>
        </div>
        <div class="gw-insp-row3">
          <div class="gw-insp-field"><label>前缀</label><input type="text" data-mfl="prefix" value="${esc(lb.prefix || "")}" placeholder="如 （"/></div>
          <div class="gw-insp-field"><label>后缀</label><input type="text" data-mfl="suffix" value="${esc(lb.suffix || "")}" placeholder="如 ）"/></div>
          <div class="gw-insp-field"><label>最大数量</label><input type="number" data-mfl="max_labels" min="10" max="1000" value="${lb.max_labels || 260}"/></div>
        </div>
        <div class="gw-insp-row3">
          <label class="gw-insp-check"><input type="checkbox" data-mfl="halo"${lb.halo !== false ? " checked" : ""}/> 白掩膜</label>
          <label class="gw-insp-check"><input type="checkbox" data-mfl="avoid_overlap"${lb.avoid_overlap !== false ? " checked" : ""}/> 防压盖</label>
          <label class="gw-insp-check"><input type="checkbox" data-mfl="bold"${lb.font_weight === "bold" ? " checked" : ""}/> 加粗</label>
        </div>
        <div class="gw-insp-btn-row" style="margin-top:6px;">
          <button type="button" data-mfl-act="load_fields">刷新字段</button>
          <button type="button" class="is-primary" data-mfl-act="to_ann">转为可移动引线注记</button>
        </div>
      `;
      const mutLbl = (fn, title) => {
        mutate((x) => {
          x.props.labels = { layer_id: selLyr?.id || "", mode: "single", halo: true, font_size_pt: 8.5, color: "#000000", min_px: 18, ...(x.props.labels || {}) };
          fn(x.props.labels);
        }, title);
        api.ensureMapFrameLabelData?.(el);
      };
      lblCard.querySelector('[data-mfl="enabled"]').addEventListener("change", (e) => mutLbl((o) => { o.enabled = e.target.checked; }, "开关要素注记"));
      lblCard.querySelector('[data-mfl="layer_id"]').addEventListener("change", (e) => mutLbl((o) => { o.layer_id = e.target.value; }, "切换注记图层"));
      lblCard.querySelector('[data-mfl="mode"]').addEventListener("change", (e) => mutLbl((o) => { o.mode = e.target.value; }, "切换注记样式"));
      lblCard.querySelector('[data-mfl="top_field"]').addEventListener("change", (e) => mutLbl((o) => { o.top_field = e.target.value.trim(); }, "修改注记字段"));
      lblCard.querySelector('[data-mfl="bottom_field"]').addEventListener("change", (e) => mutLbl((o) => { o.bottom_field = e.target.value.trim(); }, "修改分母字段"));
      lblCard.querySelector('[data-mfl="font_size_pt"]').addEventListener("change", (e) => mutLbl((o) => { o.font_size_pt = Math.max(6, Math.min(20, Number(e.target.value) || 8.5)); }, "修改注记字号"));
      lblCard.querySelector('[data-mfl="color"]').addEventListener("change", (e) => mutLbl((o) => { o.color = e.target.value; }, "修改注记颜色"));
      lblCard.querySelector('[data-mfl="min_px"]').addEventListener("change", (e) => mutLbl((o) => { o.min_px = Math.max(0, Number(e.target.value) || 0); }, "修改最小图斑阈值"));
      lblCard.querySelector('[data-mfl="halo"]').addEventListener("change", (e) => mutLbl((o) => { o.halo = e.target.checked; }, "切换注记白色掩膜"));
      lblCard.querySelector('[data-mfl="font_family"]').addEventListener("change", (e) => mutLbl((o) => { o.font_family = e.target.value; }, "修改注记字体"));
      lblCard.querySelector('[data-mfl="halo_mm"]').addEventListener("change", (e) => mutLbl((o) => { o.halo_mm = Math.max(0.1, Number(e.target.value) || 0.5); }, "调整注记掩膜宽度"));
      lblCard.querySelector('[data-mfl="prefix"]').addEventListener("change", (e) => mutLbl((o) => { o.prefix = e.target.value; }, "修改注记前缀"));
      lblCard.querySelector('[data-mfl="suffix"]').addEventListener("change", (e) => mutLbl((o) => { o.suffix = e.target.value; }, "修改注记后缀"));
      lblCard.querySelector('[data-mfl="max_labels"]').addEventListener("change", (e) => mutLbl((o) => { o.max_labels = Math.max(10, Math.min(1000, Number(e.target.value) || 260)); }, "修改最大注记数"));
      lblCard.querySelector('[data-mfl="avoid_overlap"]').addEventListener("change", (e) => mutLbl((o) => { o.avoid_overlap = e.target.checked; }, "切换注记防压盖"));
      lblCard.querySelector('[data-mfl="bold"]').addEventListener("change", (e) => mutLbl((o) => { o.font_weight = e.target.checked ? "bold" : "normal"; }, "切换注记加粗"));
      lblCard.querySelector('[data-mfl-act="load_fields"]').addEventListener("click", async () => {
        if (!selLyr?.nativeRegistration?.id) { api.toast("当前图层字段已加载"); return; }
        try {
          const r = await window.GWSystem.api("/api/gis-v2/style-fields", { method: "POST", data: { token: selLyr.nativeRegistration.id } });
          if (Array.isArray(r?.fields)) {
            selLyr.nativeStyleFields = r.fields.map((f) => f.name).filter(Boolean);
            renderElementPropertiesPanel();
            api.toast(`已读取 ${selLyr.nativeStyleFields.length} 个属性字段`);
          }
        } catch (err) { api.toast("读取字段失败：" + String(err.message || err), true); }
      });
      lblCard.querySelector('[data-mfl-act="to_ann"]').addEventListener("click", () => {
        const n = api.convertMapFrameLabelsToAnnotations?.(layout, el) || 0;
        api.toast(n ? `已生成 ${n} 个可拖拽引线注记` : "请先启用注记并确保当前视域内有要素", !n);
      });
      root.appendChild(lblCard);
    }

    // === Legend Pro card: per-layer visibility, alias, symbol override & custom item CRUD ===
    if (el.type === "legend") {
      const mf = findBoundMapFrame(layout, el.props?.map_frame_id);
      const doc = mf?.props?.map_id ? window.GWDocuments?.getDocument?.(mf.props.map_id) : window.GWDocuments?.getDocument?.();
      const lyrs = (doc?.layers || []).filter((l) => l && l.kind !== "table");
      const srcMode = el.props?.source_mode || ((Array.isArray(el.props?.custom_items) && el.props.custom_items.length) ? "custom" : "auto");
      if (srcMode !== "custom" && lyrs.length) {
        const hiddenSet = new Set(Array.isArray(el.props?.hidden_layers) ? el.props.hidden_layers : []);
        const aliases = el.props?.layer_aliases || {};
        const symOv = el.props?.layer_symbol_overrides || {};
        const legCard = document.createElement("div");
        legCard.className = "gw-insp-card";
        const hideEmpty = el.props?.hide_empty_layers !== false;
        legCard.innerHTML = `
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">联动图层图例项（实时同步）</span><label style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:400;cursor:pointer;"><input type="checkbox" data-leg-hide-empty="1"${hideEmpty ? " checked" : ""}/>隐藏空图层</label></div>
          <div class="gw-insp-legend-layers">
            ${lyrs.map((l) => {
              const ov = symOv[l.id] || {};
              const curCol = ov.fill || l.color || "#1684b8";
              const curKind = ov.kind || (l.kind === "point" ? "point" : (l.kind === "line" ? "line" : "polygon"));
              return `
              <div class="gw-insp-legend-layer-row" style="gap:4px;">
                <input type="checkbox" data-leg-vis="${esc(l.id)}"${!hiddenSet.has(l.id) ? " checked" : ""} data-gw-tip-desc="显示/隐藏"/>
                <input type="color" data-leg-col="${esc(l.id)}" value="${curCol.startsWith("#") ? curCol : "#1684b8"}" style="width:22px;height:22px;padding:0;border:none;flex:none;" data-gw-tip-desc="图例符号色"/>
                <select data-leg-kind="${esc(l.id)}" style="width:52px;flex:none;font-size:11px;padding:1px;">
                  <option value="polygon"${curKind === "polygon" ? " selected" : ""}>面</option>
                  <option value="line"${curKind === "line" ? " selected" : ""}>线</option>
                  <option value="point"${curKind === "point" ? " selected" : ""}>点</option>
                  <option value="jzd"${curKind === "jzd" ? " selected" : ""}>界址</option>
                </select>
                <input type="text" data-leg-alias="${esc(l.id)}" value="${esc(aliases[l.id] || l.name)}" placeholder="${esc(l.name)}"/>
              </div>`;
            }).join("")}
          </div>
        `;
        legCard.querySelector("[data-leg-hide-empty]")?.addEventListener("change", (ev) => {
          const checked = Boolean(ev.target.checked);
          mutate((x) => { x.props.hide_empty_layers = checked; }, checked ? "隐藏图例空图层" : "显示图例空图层");
        });
        legCard.querySelectorAll("[data-leg-vis]").forEach((cb) => cb.addEventListener("change", () => {
          const lid = cb.dataset.legVis;
          mutate((x) => {
            const s = new Set(Array.isArray(x.props.hidden_layers) ? x.props.hidden_layers : []);
            if (cb.checked) s.delete(lid); else s.add(lid);
            x.props.hidden_layers = [...s];
          }, "筛选图例项");
        }));
        legCard.querySelectorAll("[data-leg-alias]").forEach((inp) => inp.addEventListener("change", () => {
          const lid = inp.dataset.legAlias;
          mutate((x) => { x.props.layer_aliases = { ...(x.props.layer_aliases || {}), [lid]: inp.value.trim() }; }, "修改图例别名");
        }));
        legCard.querySelectorAll("[data-leg-col]").forEach((inp) => inp.addEventListener("change", () => {
          const lid = inp.dataset.legCol;
          mutate((x) => {
            const prev = x.props.layer_symbol_overrides?.[lid] || {};
            x.props.layer_symbol_overrides = { ...(x.props.layer_symbol_overrides || {}), [lid]: { ...prev, fill: inp.value, stroke: inp.value } };
          }, "覆写图例符号颜色");
        }));
        legCard.querySelectorAll("[data-leg-kind]").forEach((selEl) => selEl.addEventListener("change", () => {
          const lid = selEl.dataset.legKind;
          mutate((x) => {
            const prev = x.props.layer_symbol_overrides?.[lid] || {};
            x.props.layer_symbol_overrides = { ...(x.props.layer_symbol_overrides || {}), [lid]: { ...prev, kind: selEl.value } };
          }, "覆写图例符号类型");
        }));
        root.appendChild(legCard);
      }

      if (srcMode === "custom" || srcMode === "hybrid") {
        const items = Array.isArray(el.props?.custom_items) ? el.props.custom_items : [];
        const custCard = document.createElement("div");
        custCard.className = "gw-insp-card";
        custCard.innerHTML = `
          <div class="gw-insp-card-hd">
            <span class="gw-insp-card-hd-title">自定义图例项 (${items.length})</span>
            <button type="button" data-leg-add="1" style="font-size:11px;padding:2px 6px;">+ 新增项</button>
          </div>
          <div class="gw-insp-legend-layers">
            ${items.map((it, idx) => `
              <div class="gw-insp-legend-layer-row" style="gap:3px;">
                <input type="color" data-ci-col="${idx}" value="${(it.stroke || it.fill || "#ff0000").startsWith("#") ? (it.stroke || it.fill) : "#ff0000"}" style="width:20px;height:22px;padding:0;border:none;flex:none;"/>
                <select data-ci-kind="${idx}" style="width:48px;flex:none;font-size:11px;padding:1px;">
                  <option value="line"${it.kind === "line" ? " selected" : ""}>线</option>
                  <option value="polygon"${it.kind === "polygon" ? " selected" : ""}>面</option>
                  <option value="point"${it.kind === "point" ? " selected" : ""}>点</option>
                  <option value="jzd"${it.kind === "jzd" ? " selected" : ""}>界址</option>
                </select>
                <input type="text" data-ci-lbl="${idx}" value="${esc(it.label || "")}"/>
                <button type="button" data-ci-del="${idx}" style="width:22px;padding:0;flex:none;" data-gw-tip-desc="删除">×</button>
              </div>
            `).join("")}
          </div>
        `;
        custCard.querySelector('[data-leg-add="1"]').addEventListener("click", () => {
          mutate((x) => {
            const arr = Array.isArray(x.props.custom_items) ? [...x.props.custom_items] : [];
            arr.push({ label: `自定义项 ${arr.length + 1}`, kind: "line", stroke: "#ff0000", fill: "#ff0000", lineWidth: 1.5 });
            x.props.custom_items = arr;
          }, "新增自定义图例项");
        });
        custCard.querySelectorAll("[data-ci-lbl]").forEach((inp) => inp.addEventListener("change", () => {
          const i = Number(inp.dataset.ciLbl);
          mutate((x) => { if (x.props.custom_items?.[i]) x.props.custom_items[i].label = inp.value; }, "修改自定义图例名称");
        }));
        custCard.querySelectorAll("[data-ci-kind]").forEach((selEl) => selEl.addEventListener("change", () => {
          const i = Number(selEl.dataset.ciKind);
          mutate((x) => { if (x.props.custom_items?.[i]) x.props.custom_items[i].kind = selEl.value; }, "修改自定义图例类型");
        }));
        custCard.querySelectorAll("[data-ci-col]").forEach((inp) => inp.addEventListener("change", () => {
          const i = Number(inp.dataset.ciCol);
          mutate((x) => {
            if (x.props.custom_items?.[i]) {
              x.props.custom_items[i].stroke = inp.value;
              x.props.custom_items[i].fill = inp.value;
            }
          }, "修改自定义图例颜色");
        }));
        custCard.querySelectorAll("[data-ci-del]").forEach((btn) => btn.addEventListener("click", () => {
          const i = Number(btn.dataset.ciDel);
          mutate((x) => { if (Array.isArray(x.props.custom_items)) x.props.custom_items.splice(i, 1); }, "删除自定义图例项");
        }));
        root.appendChild(custCard);
      }
    }

    // === Shape Pro card: line dash style & opacity ===
    if (el.type === "shape") {
      const shCard = document.createElement("div");
      shCard.className = "gw-insp-card";
      shCard.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">线型与透明度</span></div>
        <div class="gw-insp-row2">
          <div class="gw-insp-field"><label>描边线型</label>
            <select data-shp="line_style">
              <option value="solid"${(el.props?.line_style || "solid") === "solid" ? " selected" : ""}>实线</option>
              <option value="dashed"${el.props?.line_style === "dashed" ? " selected" : ""}>虚线</option>
              <option value="dotted"${el.props?.line_style === "dotted" ? " selected" : ""}>点线</option>
              <option value="dashdot"${el.props?.line_style === "dashdot" ? " selected" : ""}>点划线</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>不透明度</label><input type="number" data-shp="opacity" step="0.05" min="0.05" max="1" value="${el.props?.opacity ?? 1}"/></div>
        </div>
      `;
      shCard.querySelector('[data-shp="line_style"]').addEventListener("change", (e) => mutate((x) => { x.props.line_style = e.target.value; }, "修改图形线型"));
      shCard.querySelector('[data-shp="opacity"]').addEventListener("change", (e) => mutate((x) => { x.props.opacity = Math.max(0.05, Math.min(1, Number(e.target.value) || 1)); }, "修改图形透明度"));
      root.appendChild(shCard);
    }

    // === NorthArrow Pro card: custom SVG import ===
    if (el.type === "northArrow") {
      const naCard = document.createElement("div");
      naCard.className = "gw-insp-card";
      naCard.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">自定义指北针</span></div>
        <div class="gw-pro-tpl-ops" style="grid-template-columns:1fr 1fr;">
          <button type="button" data-na-custom="import">导入 SVG</button>
          <button type="button" data-na-custom="reset"${el.props?.custom_svg ? "" : " disabled"}>恢复内置</button>
        </div>
      `;
      naCard.querySelector('[data-na-custom="import"]').addEventListener("click", async () => {
        try {
          const picked = await window.GWUI?.pickLocalFile?.({
            title: "选择自定义指北针 SVG",
            allowedExtensions: [".svg"],
            as: "text",
          });
          const txt = String(picked?.text || "");
          if (txt.includes("<svg")) mutate((x) => { x.props.custom_svg = txt; }, "导入自定义指北针 SVG");
          else if (picked) L()?.toast?.("所选文件不是有效的 SVG 矢量图", true);
        } catch (err) {
          L()?.toast?.("导入指北针失败：" + String(err?.message || err), true);
        }
      });
      naCard.querySelector('[data-na-custom="reset"]').addEventListener("click", () => mutate((x) => { delete x.props.custom_svg; }, "恢复内置指北针"));
      root.appendChild(naCard);
    }

    // === Table Pro card: header toggle + bind attribute table from map layer ===
    if (el.type === "table") {
      const tblPro = document.createElement("div");
      tblPro.className = "gw-insp-card";
      tblPro.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">表格样式与属性联动</span></div>
        <div class="gw-insp-row2">
          <div class="gw-insp-field"><label>字体</label><select data-tblp="font_family">${fontSelectOptions(el.props?.font_family || "'DengXian','Microsoft YaHei',sans-serif")}</select></div>
          <div class="gw-insp-field"><label>字号(pt)</label><input type="number" data-tblp="font_size_pt" min="6" max="20" step="0.5" value="${el.props?.font_size_pt || 8.5}"/></div>
        </div>
        <div class="gw-insp-row3">
          <div class="gw-insp-field"><label>文字色</label><input type="color" data-tblp="text_color" value="${el.props?.text_color || "#0f172a"}" style="height:26px;padding:2px;"/></div>
          <div class="gw-insp-field"><label>表头底色</label><input type="color" data-tblp="header_bg" value="${el.props?.header_bg || "#f1f5f9"}" style="height:26px;padding:2px;"/></div>
          <div class="gw-insp-field"><label>框线色</label><input type="color" data-tblp="border_color" value="${el.props?.border_color || "#64748b"}" style="height:26px;padding:2px;"/></div>
        </div>
        <div class="gw-insp-field"><label>单元格对齐</label>
          <select data-tblp="cell_align">
            <option value="left"${(el.props?.cell_align || "left") === "left" ? " selected" : ""}>左对齐</option>
            <option value="center"${el.props?.cell_align === "center" ? " selected" : ""}>居中</option>
            <option value="right"${el.props?.cell_align === "right" ? " selected" : ""}>右对齐</option>
          </select>
        </div>
        <label class="gw-insp-check"><input type="checkbox" data-tblp="has_header"${el.props?.has_header ? " checked" : ""}/> 首行作为标题表头（底纹加粗）</label>
        <button type="button" class="gw-insp-btn" style="width:100%;margin-top:4px;height:28px;" data-tblp="fill_attr">从当前图层导入属性表前 10 行</button>
      `;
      tblPro.querySelector('[data-tblp="has_header"]').addEventListener("change", (e) => mutate((x) => { x.props.has_header = e.target.checked; }, "切换表头样式"));
      tblPro.querySelector('[data-tblp="font_family"]').addEventListener("change", (e) => mutate((x) => { x.props.font_family = e.target.value; }, "修改表格字体"));
      tblPro.querySelector('[data-tblp="font_size_pt"]').addEventListener("change", (e) => mutate((x) => { x.props.font_size_pt = Math.max(6, Number(e.target.value) || 8.5); }, "修改表格字号"));
      tblPro.querySelector('[data-tblp="text_color"]').addEventListener("change", (e) => mutate((x) => { x.props.text_color = e.target.value; }, "修改表格文字颜色"));
      tblPro.querySelector('[data-tblp="header_bg"]').addEventListener("change", (e) => mutate((x) => { x.props.header_bg = e.target.value; }, "修改表头底色"));
      tblPro.querySelector('[data-tblp="border_color"]').addEventListener("change", (e) => mutate((x) => { x.props.border_color = e.target.value; }, "修改表格框线色"));
      tblPro.querySelector('[data-tblp="cell_align"]').addEventListener("change", (e) => mutate((x) => { x.props.cell_align = e.target.value; }, "修改表格对齐"));
      tblPro.querySelector('[data-tblp="fill_attr"]').addEventListener("click", async () => {
        const doc = window.GWDocuments?.getDocument?.();
        const lyr = (doc?.layers || []).find((l) => l && l.kind !== "raster" && l.kind !== "table" && l.sourcePath);
        if (!lyr) { api.toast("当前地图未找到可读取属性的矢量图层", true); return; }
        try {
          let fList = (lyr.fields || []).map((f) => ({ key: f.name || f, label: f.alias || f.name || f }));
          if (!fList.length && Array.isArray(lyr.nativeStyleFields) && lyr.nativeStyleFields.length) {
            fList = lyr.nativeStyleFields.map((f) => ({ key: f, label: f }));
          }
          if (!fList.length && lyr.nativeMvt && lyr.nativeRegistration?.id) {
            try {
              const sf = await window.GWSystem.api("/api/gis-v2/style-fields", { method: "POST", data: { token: lyr.nativeRegistration.id } });
              if (Array.isArray(sf?.fields) && sf.fields.length) {
                lyr.nativeStyleFields = sf.fields.map((f) => f.name).filter(Boolean);
                fList = lyr.nativeStyleFields.map((f) => ({ key: f, label: f }));
              }
            } catch (_) {}
          }
          const validCols = fList.filter((c) => c && String(c.key || "").trim()).map((c) => ({ key: String(c.key).trim(), label: String(c.label || c.key).trim() }));
          const cols = validCols.length ? validCols.slice(0, 5) : [{ key: "__fid__", label: "FID" }];
          const data = await window.GWSystem.api("/api/attributes/preview-rows", {
            method: "POST",
            data: { source: { path: lyr.sourcePath, layer: lyr.sourceLayer || "" }, columns: cols, limit: 10 },
          });
          if (Array.isArray(data?.rows) && data.rows.length) {
            const header = cols.length ? cols.map((c) => c.label) : data.rows[0].cells.map((_, i) => `字段${i + 1}`);
            const bodyRows = data.rows.map((r) => (r.cells || []).slice(0, header.length).map((v) => String(v ?? "")));
            mutate((x) => { x.props.has_header = true; x.props.rows = [header, ...bodyRows]; }, "从图层填充属性表");
            api.toast(`已从「${lyr.name}」导入 ${bodyRows.length} 行属性数据`);
          }
        } catch (err) {
          api.toast("读取属性表失败：" + String(err.message || err), true);
        }
      });
      root.appendChild(tblPro);
    }

    // === Marginalia Anchor Card (图外整饰锚点联动，支持拖拽反算偏移) for all non-MapFrame elements ===
    if (el.type !== "mapFrame") {
      const mfs = layout.elements.filter((x) => x.type === "mapFrame" && x.page_id === el.page_id);
      const refCandidates = [
        ...mfs,
        ...layout.elements.filter((x) => x.type !== "mapFrame" && x.id !== el.id && x.page_id === el.page_id),
      ];
      if (refCandidates.length) {
        const defaultRefId = mfs[0]?.id || refCandidates[0].id;
        const anc = el.anchor || { target_id: defaultRefId, point: "none", offset_x_mm: 0, offset_y_mm: 3 };
        const ancCard = document.createElement("div");
        ancCard.className = "gw-insp-card";
        ancCard.innerHTML = `
          <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">图外整饰锚点联动</span></div>
          <div class="gw-insp-row2">
            <div class="gw-insp-field"><label>锚定参考元素</label>
              <select data-anc="target_id">
                ${refCandidates.map((m) => `<option value="${m.id}"${m.id === (anc.target_id || defaultRefId) ? " selected" : ""}>${esc(m.name)}</option>`).join("")}
              </select>
            </div>
            <div class="gw-insp-field"><label>锚点位置</label>
              <select data-anc="point">
                <option value="none"${(!anc.point || anc.point === "none") ? " selected" : ""}>不锚定（自由移动）</option>
                <option value="top-left"${anc.point === "top-left" ? " selected" : ""}>图廓外 · 左上</option>
                <option value="top-center"${anc.point === "top-center" ? " selected" : ""}>图廓外 · 正上居中</option>
                <option value="top-right"${anc.point === "top-right" ? " selected" : ""}>图廓外 · 右上</option>
                <option value="bottom-left"${anc.point === "bottom-left" ? " selected" : ""}>图廓外 · 左下</option>
                <option value="bottom-center"${anc.point === "bottom-center" ? " selected" : ""}>图廓外 · 正下居中</option>
                <option value="bottom-right"${anc.point === "bottom-right" ? " selected" : ""}>图廓外 · 右下</option>
                <option value="left-top"${anc.point === "left-top" ? " selected" : ""}>图廓外 · 左上外侧</option>
                <option value="left-center"${anc.point === "left-center" ? " selected" : ""}>图廓外 · 左侧居中</option>
                <option value="left-bottom"${anc.point === "left-bottom" ? " selected" : ""}>图廓外 · 左下外侧(竖排)</option>
                <option value="right-top"${anc.point === "right-top" ? " selected" : ""}>图廓外 · 右上外侧(略图)</option>
                <option value="right-center"${anc.point === "right-center" ? " selected" : ""}>图廓外 · 右侧居中</option>
                <option value="right-bottom"${anc.point === "right-bottom" ? " selected" : ""}>图廓外 · 右下外侧(图例)</option>
                <option value="inside-top-left"${anc.point === "inside-top-left" ? " selected" : ""}>图廓内 · 左上角</option>
                <option value="inside-top-right"${anc.point === "inside-top-right" ? " selected" : ""}>图廓内 · 右上角</option>
                <option value="inside-bottom-left"${anc.point === "inside-bottom-left" ? " selected" : ""}>图廓内 · 左下角</option>
                <option value="inside-bottom-right"${anc.point === "inside-bottom-right" ? " selected" : ""}>图廓内 · 右下角</option>
              </select>
            </div>
          </div>
          <div class="gw-insp-row2" style="${anc.point && anc.point !== "none" ? "" : "opacity:0.45;pointer-events:none;"}">
            <div class="gw-insp-field"><label>水平偏移 X (mm)</label><input type="number" step="0.5" data-anc="ox" value="${anc.offset_x_mm ?? 0}"/></div>
            <div class="gw-insp-field"><label>垂直间距 Y (mm)</label><input type="number" step="0.5" data-anc="oy" value="${anc.offset_y_mm ?? 3}"/></div>
          </div>
          <div style="font-size:11px;color:var(--text-muted,#64748b);margin-top:4px;">提示：锚定后仍可在画布自由拖动，松手后自动反算偏移量。</div>
        `;
        const mutAnc = (fn, lbl) => mutate((x) => {
          x.anchor = { target_id: defaultRefId, point: "none", offset_x_mm: 0, offset_y_mm: 3, ...(x.anchor || {}) };
          fn(x.anchor);
        }, lbl);
        ancCard.querySelector('[data-anc="target_id"]').addEventListener("change", (e) => mutAnc((a) => { a.target_id = e.target.value; }, "修改锚定地图框"));
        ancCard.querySelector('[data-anc="point"]').addEventListener("change", (e) => mutAnc((a) => { a.point = e.target.value; }, "设置图外整饰锚点"));
        ancCard.querySelector('[data-anc="ox"]').addEventListener("change", (e) => mutAnc((a) => { a.offset_x_mm = Number(e.target.value) || 0; }, "调整锚点水平偏移"));
        ancCard.querySelector('[data-anc="oy"]').addEventListener("change", (e) => mutAnc((a) => { a.offset_y_mm = Number(e.target.value) || 0; }, "调整锚点垂直间距"));
        root.appendChild(ancCard);
      }
    }

    // === GWLayoutPro element-specific inspector cards ===
    window.GWLayoutPro?.renderProProperties?.(layout, el, root, mutate);
  }

  function registerRightDockPanels() {
    if (!window.GWRightDock?.register) return false;
    window.GWRightDock.register({
      id: "layout-page",
      title: "页面属性",
      desc: "布局纸张规格、方向、页边距与常亮背景色板",
      onRender: renderPagePropertiesPanel,
    });
    window.GWRightDock.register({
      id: "layout-element",
      title: "元素属性",
      desc: "当前选中布局元素的几何与样式属性",
      onRender: renderElementPropertiesPanel,
    });
    return true;
  }

  function openPagePropertiesPanel() {
    if (!window.GWRightDock?.openPanel) return false;
    registerRightDockPanels();
    window.GWRightDock.openPanel("layout-page");
    return true;
  }

  function openElementPropertiesPanel() {
    if (!window.GWRightDock?.openPanel) return false;
    registerRightDockPanels();
    window.GWRightDock.openPanel("layout-element");
    return true;
  }

  let suppressInspectorRebuildUntil = 0;

  function refreshOpenRightPanels() {
    if (window.GWRightDock?.isPanelVisible?.("layout-page")) {
      renderPagePropertiesPanel();
    } else if (window.GWRightDock?.isPanelVisible?.("layout-element")) {
      const layout = L()?.getActiveLayout?.();
      const selIds = layout?.selectedIds || [];
      const curRoot = document.getElementById("gw-rdock-el-props");
      const sameSingleEl = selIds.length === 1 && curRoot && curRoot.dataset.elId === selIds[0];
      if (sameSingleEl && Date.now() < suppressInspectorRebuildUntil) {
        return;
      }
      renderElementPropertiesPanel();
    }
  }

  document.addEventListener("gw:layout-state-changed", refreshOpenRightPanels);
  document.addEventListener("gw:layouts-changed", refreshOpenRightPanels);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", registerRightDockPanels, { once: true });
  } else {
    registerRightDockPanels();
  }

  window.GWLayoutM3 = Object.freeze({
    renderElement,
    resolveLegendItems,
    onElementDoubleClick,
    openPagePropertiesPanel,
    openElementPropertiesPanel,
    addLegend,
    addScaleBar,
    openNorthArrowDialog,
    addShape,
    addText,
    addImage,
    addBlankTable,
    importTableCsv,
    alignElements,
    distributeElements,
    selectAction,
    matchSize,
    orderElements,
    setLocked,
    groupSelected,
    ungroupSelected,
  });
})();
