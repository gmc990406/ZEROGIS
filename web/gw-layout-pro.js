/* GeoWorkspaceStudio Cartography Pro Extensions (GWLayoutPro)
 * - Right Dock Element Outline Tree (search, visibility, lock, z-order, group, inline rename)
 * - Right Dock Layout Template Library (4 built-in industry templates + localStorage + .zlay import/export)
 * - Professional Cartographic Elements:
 *     1. adjacentTable (3x3 Map Sheet Adjacency Diagram / 图幅接合表)
 *     2. chart (Data-driven SVG Bar/Pie/Line Chart / 统计图表)
 *     3. watermark (Tiled Watermark & Classification Badge / 水印与密级角标)
 *     4. annotation (Layout-level Callout Annotation / 引线标注)
 */
(() => {
  "use strict";
  if (window.GWLayoutPro) return;

  const TEMPLATE_STORAGE_KEY = "gw_layout_templates_v1";
  const OUTLINE_PANEL_ID = "layout-outline";
  const TEMPLATE_PANEL_ID = "layout-templates";

  let outlineSearch = "";

  const TYPE_META = {
    mapFrame: { icon: "🗺", label: "地图框" },
    legend: { icon: "📑", label: "图例" },
    scaleBar: { icon: "📏", label: "比例尺" },
    northArrow: { icon: "🧭", label: "指北针" },
    shape: { icon: "🔷", label: "图形" },
    text: { icon: "🔤", label: "文本" },
    image: { icon: "🖼", label: "图片" },
    table: { icon: "📊", label: "表格" },
    adjacentTable: { icon: "⊞", label: "接合表" },
    chart: { icon: "📈", label: "统计图表" },
    watermark: { icon: "🏷", label: "水印/密级" },
    annotation: { icon: "💬", label: "引线注记" },
  };

  function L() { return window.GWLayouts; }

  function escHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getActivePage(layout) {
    return layout?.pages?.find((p) => p.id === layout.activePageId) || layout?.pages?.[0] || null;
  }

  function addProElement(el, label) {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const prevSel = [...(layout.selectedIds || [])];
    api.executeCommand(layout, {
      label: label || `添加${el.name}`,
      doFn: () => {
        layout.elements.push(el);
        layout.selectedIds = [el.id];
      },
      undoFn: () => {
        layout.elements = layout.elements.filter((x) => x.id !== el.id);
        layout.selectedIds = prevSel;
      },
    });
    window.GWLayoutM3?.openElementPropertiesPanel?.();
    api.toast?.(`已添加${el.name}`);
  }

  /* ===================== 1. Professional Element Factories ===================== */

  function computeSheetCode(lon, lat, scaleDenom) {
    const rowIdx = Math.max(0, Math.min(21, Math.floor(Math.abs(lat) / 4)));
    const rowChar = String.fromCharCode(65 + rowIdx);
    const colNum = Math.max(1, Math.min(60, Math.floor((lon + 180) / 6) + 1));
    const scaleCode = scaleDenom <= 5000 ? "H" : scaleDenom <= 10000 ? "G" : scaleDenom <= 50000 ? "E" : "D";
    const subR = Math.max(1, Math.floor((((lat % 4) + 4) % 4) * 24) + 1);
    const subC = Math.max(1, Math.floor((((lon % 6) + 6) % 6) * 16) + 1);
    return { prefix: `${rowChar}${colNum}${scaleCode}`, r: subR, c: subC };
  }

  function buildAdjacentMatrix(layout, el) {
    if (Array.isArray(el.props?.cells) && el.props.cells.length === 9 && el.props?.custom_cells) {
      return el.props.cells;
    }
    const mf = layout?.elements?.find((x) => x.id === el.props?.map_frame_id)
      || layout?.elements?.find((x) => x.type === "mapFrame");
    const c = mf?.props?.center || [32.0537, 118.7735];
    const scale = Number(mf?.props?.scale_denominator || 10000);
    const info = computeSheetCode(c[1], c[0], scale);
    const fmt = (dr, dc) => {
      const rr = String(Math.max(1, info.r + dr)).padStart(3, "0");
      const cc = String(Math.max(1, info.c + dc)).padStart(3, "0");
      return `${info.prefix}${rr}${cc}`;
    };
    return [
      fmt(-1, -1), fmt(-1, 0), fmt(-1, 1),
      fmt(0, -1),  fmt(0, 0),  fmt(0, 1),
      fmt(1, -1),  fmt(1, 0),  fmt(1, 1),
    ];
  }

  function addAdjacentTable() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const page = getActivePage(layout);
    const mf = api.getSelectedMapFrame(layout) || layout.elements.find((x) => x.type === "mapFrame");
    addProElement({
      id: api.uid("adj"),
      type: "adjacentTable",
      page_id: page.id,
      name: "图幅接合表",
      geometry: { x_mm: 18, y_mm: Math.max(15, page.height_mm - 48), width_mm: 56, height_mm: 32, rotation_deg: 0 },
      state: { locked: false, visible: true, z_index: layout.elements.length + 1 },
      frame_style: { border_color: "#0f172a", border_width_mm: 0.35, background: "#ffffff" },
      props: {
        map_frame_id: mf?.id || null,
        title: "图幅接合表",
        highlight_color: "#cbd5e1",
        text_color: "#0f172a",
        font_size_pt: 7.5,
        custom_cells: false,
        cells: [],
      },
    }, "添加图幅接合表");
  }

  function addChartElement() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const page = getActivePage(layout);
    const mf = api.getSelectedMapFrame(layout) || layout.elements.find((x) => x.type === "mapFrame");
    addProElement({
      id: api.uid("cht"),
      type: "chart",
      page_id: page.id,
      name: "统计图表",
      geometry: { x_mm: Math.max(20, page.width_mm - 95), y_mm: Math.max(20, page.height_mm - 65), width_mm: 78, height_mm: 48, rotation_deg: 0 },
      state: { locked: false, visible: true, z_index: layout.elements.length + 1 },
      frame_style: { border_color: "#cbd5e1", border_width_mm: 0.3, background: "#ffffff" },
      props: {
        map_frame_id: mf?.id || null,
        chart_type: "bar",
        title: "用地类型统计",
        unit: "公顷",
        show_values: true,
        palette: ["#0f6cbd", "#0d9488", "#16a34a", "#d97706", "#dc2626", "#7c3aed"],
        items: [
          { label: "耕地", value: 42.5 },
          { label: "林地", value: 31.2 },
          { label: "建设用地", value: 18.8 },
          { label: "水域", value: 9.4 },
          { label: "其他", value: 5.1 },
        ],
      },
    }, "添加统计图表");
  }

  function addWatermarkElement(mode = "badge") {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const page = getActivePage(layout);
    const isTiled = mode === "tiled";
    addProElement({
      id: api.uid("wmk"),
      type: "watermark",
      page_id: page.id,
      name: isTiled ? "全页水印" : "密级角标",
      geometry: isTiled
        ? { x_mm: 0, y_mm: 0, width_mm: page.width_mm, height_mm: page.height_mm, rotation_deg: 0 }
        : { x_mm: Math.max(12, page.width_mm - 48), y_mm: 10, width_mm: 36, height_mm: 10, rotation_deg: 0 },
      state: { locked: false, visible: true, z_index: layout.elements.length + 1 },
      frame_style: { border_color: isTiled ? "transparent" : "#dc2626", border_width_mm: isTiled ? 0 : 0.4, background: "transparent" },
      props: {
        mode: isTiled ? "tiled" : "badge",
        text: isTiled ? "内部资料 · 严禁外传" : "内部资料",
        color: isTiled ? "#64748b" : "#dc2626",
        font_size_pt: isTiled ? 18 : 11,
        angle_deg: isTiled ? -28 : 0,
        opacity: isTiled ? 0.22 : 0.92,
      },
    }, isTiled ? "添加全页水印" : "添加密级角标");
  }

  function addAnnotationElement() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const page = getActivePage(layout);
    addProElement({
      id: api.uid("ann"),
      type: "annotation",
      page_id: page.id,
      name: "引线注记",
      geometry: { x_mm: 55, y_mm: 40, width_mm: 52, height_mm: 24, rotation_deg: 0 },
      state: { locked: false, visible: true, z_index: layout.elements.length + 1 },
      frame_style: { border_color: "#0f6cbd", border_width_mm: 0.35, background: "#ffffff" },
      props: {
        text: "重点地块标注",
        font_size_pt: 9.5,
        text_color: "#0f172a",
        leader_side: "bl",
        leader_dx_mm: -14,
        leader_dy_mm: 14,
        dot_radius_mm: 1.2,
      },
    }, "添加引线注记");
  }

  /* ===================== 2. SVG Generators (Shared by Canvas & M4 Export) ===================== */

  function buildChartSvg(el, wPx, hPx) {
    const p = el.props || {};
    const items = Array.isArray(p.items) && p.items.length ? p.items : [{ label: "无数据", value: 1 }];
    const pal = Array.isArray(p.palette) && p.palette.length ? p.palette : ["#0f6cbd", "#0d9488", "#16a34a", "#d97706", "#dc2626", "#7c3aed"];
    const type = p.chart_type || "bar";
    const title = p.title || "";
    const titleH = title ? 22 : 6;
    const padL = 28, padR = 10, padB = 22, padT = titleH + 6;
    const plotW = Math.max(20, wPx - padL - padR);
    const plotH = Math.max(20, hPx - padT - padB);
    const parts = [];

    if (title) {
      parts.push(`<text x="${(wPx / 2).toFixed(1)}" y="15" text-anchor="middle" font-size="11" font-weight="600" fill="#0f172a">${escHtml(title)}${p.unit ? ` (${escHtml(p.unit)})` : ""}</text>`);
    }

    if (type === "pie") {
      const total = items.reduce((s, it) => s + Math.max(0, Number(it.value) || 0), 0) || 1;
      const cx = wPx * 0.36;
      const cy = titleH + (hPx - titleH) / 2;
      const r = Math.max(12, Math.min(cx - 10, (hPx - titleH) / 2 - 10));
      let ang = -Math.PI / 2;
      items.forEach((it, idx) => {
        const val = Math.max(0, Number(it.value) || 0);
        const sweep = (val / total) * Math.PI * 2;
        const x1 = cx + r * Math.cos(ang);
        const y1 = cy + r * Math.sin(ang);
        const x2 = cx + r * Math.cos(ang + sweep);
        const y2 = cy + r * Math.sin(ang + sweep);
        const large = sweep > Math.PI ? 1 : 0;
        const col = pal[idx % pal.length];
        if (sweep >= Math.PI * 1.999) {
          parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${col}" stroke="#ffffff" stroke-width="1"/>`);
        } else if (sweep > 0.001) {
          parts.push(`<path d="M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${col}" stroke="#ffffff" stroke-width="1"/>`);
        }
        ang += sweep;
        const ly = titleH + 14 + idx * 14;
        if (ly < hPx - 4) {
          const lx = cx + r + 14;
          parts.push(`<rect x="${lx.toFixed(1)}" y="${(ly - 8).toFixed(1)}" width="8" height="8" rx="1.5" fill="${col}"/>`);
          parts.push(`<text x="${(lx + 11).toFixed(1)}" y="${ly.toFixed(1)}" font-size="9" fill="#334155">${escHtml(it.label)} ${Math.round(val / total * 100)}%</text>`);
        }
      });
    } else {
      const maxV = Math.max(1, ...items.map((it) => Number(it.value) || 0)) * 1.15;
      for (let g = 0; g <= 4; g++) {
        const gy = padT + plotH - (g / 4) * plotH;
        const gv = (maxV * g / 4);
        parts.push(`<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${(padL + plotW).toFixed(1)}" y2="${gy.toFixed(1)}" stroke="#e2e8f0" stroke-width="0.7"/>`);
        parts.push(`<text x="${padL - 4}" y="${(gy + 3).toFixed(1)}" text-anchor="end" font-size="8" fill="#64748b">${gv >= 100 ? Math.round(gv) : gv.toFixed(1)}</text>`);
      }
      parts.push(`<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${(padT + plotH).toFixed(1)}" stroke="#475569" stroke-width="1"/>`);
      parts.push(`<line x1="${padL}" y1="${(padT + plotH).toFixed(1)}" x2="${(padL + plotW).toFixed(1)}" y2="${(padT + plotH).toFixed(1)}" stroke="#475569" stroke-width="1"/>`);

      const step = plotW / items.length;
      if (type === "line") {
        const pts = items.map((it, idx) => ({
          x: padL + step * (idx + 0.5),
          y: padT + plotH - ((Number(it.value) || 0) / maxV) * plotH,
          it,
        }));
        parts.push(`<polyline points="${pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ")}" fill="none" stroke="${pal[0]}" stroke-width="2"/>`);
        pts.forEach((pt) => {
          parts.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3" fill="#ffffff" stroke="${pal[0]}" stroke-width="1.6"/>`);
          if (p.show_values !== false) {
            parts.push(`<text x="${pt.x.toFixed(1)}" y="${(pt.y - 6).toFixed(1)}" text-anchor="middle" font-size="8" fill="#1e293b">${pt.it.value}</text>`);
          }
          parts.push(`<text x="${pt.x.toFixed(1)}" y="${(padT + plotH + 12).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="#334155">${escHtml(pt.it.label)}</text>`);
        });
      } else {
        const bw = Math.max(6, step * 0.58);
        items.forEach((it, idx) => {
          const val = Math.max(0, Number(it.value) || 0);
          const bh = (val / maxV) * plotH;
          const bx = padL + step * idx + (step - bw) / 2;
          const by = padT + plotH - bh;
          const col = pal[idx % pal.length];
          parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${col}"/>`);
          if (p.show_values !== false) {
            parts.push(`<text x="${(bx + bw / 2).toFixed(1)}" y="${(by - 3).toFixed(1)}" text-anchor="middle" font-size="8" fill="#1e293b">${val}</text>`);
          }
          parts.push(`<text x="${(bx + bw / 2).toFixed(1)}" y="${(padT + plotH + 12).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="#334155">${escHtml(it.label)}</text>`);
        });
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${wPx}" height="${hPx}" viewBox="0 0 ${wPx} ${hPx}">${parts.join("")}</svg>`;
  }

  function buildAdjacentTableSvg(layout, el, wPx, hPx) {
    const p = el.props || {};
    const cells = buildAdjacentMatrix(layout, el);
    const title = p.title || "";
    const titleH = title ? 18 : 0;
    const footerLines = String(p.footer_note || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const fs = Math.max(7, (Number(p.font_size_pt || 7.5) * 96) / 72);
    const footerFs = Math.max(6.5, fs * 0.92);
    const footerLineH = footerFs * 1.35;
    const footerH = footerLines.length ? (4 + footerLines.length * footerLineH) : 0;
    const gw = wPx;
    const gh = Math.max(18, hPx - titleH - footerH);
    const cw = gw / 3;
    const ch = gh / 3;
    const bc = p.grid_border_color || (el.frame_style?.border_color && el.frame_style.border_color !== "transparent" ? el.frame_style.border_color : "#000000");
    const tc = p.text_color || "#0f172a";
    const hi = p.highlight_color || "#cbd5e1";
    const ff = escHtml(p.font_family || "Consolas,monospace");
    const showSketch = Boolean(p.center_sketch);
    const parts = [];
    if (title) {
      parts.push(`<text x="${(gw / 2).toFixed(1)}" y="13" text-anchor="middle" font-size="10" font-weight="600" fill="${tc}">${escHtml(title)}</text>`);
    }
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const idx = r * 3 + c;
        const x = c * cw;
        const y = titleH + r * ch;
        const isCenter = idx === 4;
        parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cw.toFixed(1)}" height="${ch.toFixed(1)}" fill="${isCenter ? (showSketch ? "#ffffff" : hi) : "none"}" stroke="${bc}" stroke-width="0.9"/>`);
        if (isCenter && showSketch) {
          // 规范 B.3 中格政区略图：简洁点划线政区界线 + 1/2/3 分区号
          const x1 = x + cw * 0.42, y1 = y;
          const x2 = x + cw * 0.56, y2 = y + ch * 0.55;
          const x3 = x + cw * 0.46, y3 = y + ch;
          const x4 = x + cw, y4 = y + ch * 0.48;
          parts.push(`<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} L ${x3.toFixed(1)} ${y3.toFixed(1)} M ${x2.toFixed(1)} ${y2.toFixed(1)} L ${x4.toFixed(1)} ${y4.toFixed(1)}" fill="none" stroke="${bc}" stroke-width="0.7" stroke-dasharray="4,2,1,2"/>`);
          const sfs = Math.max(6.5, fs * 0.85);
          parts.push(`<text x="${(x + cw * 0.24).toFixed(1)}" y="${(y + ch * 0.56).toFixed(1)}" text-anchor="middle" font-size="${sfs.toFixed(1)}" fill="${tc}" font-family="${ff}">1</text>`);
          parts.push(`<text x="${(x + cw * 0.74).toFixed(1)}" y="${(y + ch * 0.30).toFixed(1)}" text-anchor="middle" font-size="${sfs.toFixed(1)}" fill="${tc}" font-family="${ff}">2</text>`);
          parts.push(`<text x="${(x + cw * 0.76).toFixed(1)}" y="${(y + ch * 0.80).toFixed(1)}" text-anchor="middle" font-size="${sfs.toFixed(1)}" fill="${tc}" font-family="${ff}">3</text>`);
        } else {
          parts.push(`<text x="${(x + cw / 2).toFixed(1)}" y="${(y + ch / 2 + fs * 0.35).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="${isCenter ? "700" : "400"}" fill="${tc}" font-family="${ff}">${escHtml(cells[idx] || "")}</text>`);
        }
      }
    }
    if (footerLines.length) {
      const baseY = titleH + gh + 3 + footerFs;
      footerLines.forEach((line, i) => {
        parts.push(`<text x="1" y="${(baseY + i * footerLineH).toFixed(1)}" text-anchor="start" font-size="${footerFs.toFixed(1)}" fill="${tc}" font-family="'DengXian','Microsoft YaHei',sans-serif">${escHtml(line)}</text>`);
      });
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${wPx}" height="${hPx}" viewBox="0 0 ${wPx} ${hPx}">${parts.join("")}</svg>`;
  }

  function buildWatermarkSvg(el, wPx, hPx) {
    const p = el.props || {};
    const text = p.text || "内部资料";
    const col = p.color || "#dc2626";
    const fs = Math.max(8, (Number(p.font_size_pt || 12) * 96) / 72);
    const op = Math.max(0.05, Math.min(1, Number(p.opacity ?? 0.35)));
    if (p.mode === "tiled") {
      const ang = Number(p.angle_deg ?? -28);
      const stepX = Math.max(140, fs * text.length * 1.15);
      const stepY = Math.max(95, fs * 4.2);
      const items = [];
      for (let y = -stepY; y < hPx + stepY; y += stepY) {
        for (let x = -stepX; x < wPx + stepX; x += stepX) {
          items.push(`<text x="${x.toFixed(0)}" y="${y.toFixed(0)}" transform="rotate(${ang} ${x.toFixed(0)} ${y.toFixed(0)})" font-size="${fs.toFixed(1)}" font-weight="600" fill="${col}" fill-opacity="${op}" text-anchor="middle">${escHtml(text)}</text>`);
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${wPx}" height="${hPx}" viewBox="0 0 ${wPx} ${hPx}">${items.join("")}</svg>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${wPx}" height="${hPx}" viewBox="0 0 ${wPx} ${hPx}">
      <rect x="1" y="1" width="${Math.max(2, wPx - 2)}" height="${Math.max(2, hPx - 2)}" rx="3" fill="none" stroke="${col}" stroke-width="1.4" stroke-opacity="${op}"/>
      <text x="${(wPx / 2).toFixed(1)}" y="${(hPx / 2 + fs * 0.36).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="700" fill="${col}" fill-opacity="${op}" letter-spacing="1.5">${escHtml(text)}</text>
    </svg>`;
  }

  function buildAnnotationSvg(el, wPx, hPx, pxPerMm) {
    const p = el.props || {};
    const fs = Math.max(7.5, (Number(p.font_size_pt || 9.5) * 96) / 72);
    const bc = el.frame_style?.border_color || "#0f6cbd";
    const bg = el.frame_style?.background || "#ffffff";
    const tc = p.text_color || "#0f172a";
    const boxStyle = p.box_style || "rect";
    const halo = Boolean(p.halo);
    const isFrac = Boolean(p.fraction);
    const side = p.leader_side || "bl";
    const dx = Number(p.leader_dx_mm ?? -14) * pxPerMm;
    const dy = Number(p.leader_dy_mm ?? 14) * pxPerMm;
    const dr = Math.max(1.2, Number(p.dot_radius_mm ?? 1.0) * pxPerMm);
    const lw = Math.max(0.7, Number(el.frame_style?.border_width_mm ?? 0.35) * pxPerMm * 0.9);
    let ax = 6, ay = hPx;
    if (side === "br") { ax = wPx - 6; ay = hPx; }
    else if (side === "tl") { ax = 6; ay = 0; }
    else if (side === "tr") { ax = wPx - 6; ay = 0; }
    const tx = ax + dx;
    const ty = ay + dy;
    const leader = side !== "none"
      ? `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${ty.toFixed(1)}" stroke="${bc}" stroke-width="${lw.toFixed(2)}"/><circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="${dr.toFixed(1)}" fill="${bc}"/>`
      : "";
    const ffAttr = p.font_family ? ` font-family="${escHtml(p.font_family)}"` : "";
    const haloAttr = halo ? ` paint-order="stroke" stroke="#ffffff" stroke-width="${(0.5 * pxPerMm * 2).toFixed(1)}" stroke-linejoin="round"` : "";
    let txtSvg = "";
    if (isFrac) {
      const raw = String(p.text || "");
      const sepIdx = raw.indexOf("/") >= 0 ? raw.indexOf("/") : raw.indexOf("\n");
      const top = sepIdx >= 0 ? raw.slice(0, sepIdx).trim() : raw.trim();
      const bot = sepIdx >= 0 ? raw.slice(sepIdx + 1).trim() : "";
      const cy = hPx / 2;
      const lineW = Math.max(16, Math.max(top.length, bot.length) * fs * 0.65);
      txtSvg += `<text x="${(wPx / 2).toFixed(1)}" y="${(cy - 2.4).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" fill="${tc}"${ffAttr}${haloAttr}>${escHtml(top)}</text>`;
      if (bot) {
        if (halo) txtSvg += `<line x1="${(wPx / 2 - lineW / 2).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(wPx / 2 + lineW / 2).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="#ffffff" stroke-width="3"/>`;
        txtSvg += `<line x1="${(wPx / 2 - lineW / 2).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(wPx / 2 + lineW / 2).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${tc}" stroke-width="0.9"/>`;
        txtSvg += `<text x="${(wPx / 2).toFixed(1)}" y="${(cy + fs + 1.2).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" fill="${tc}"${ffAttr}${haloAttr}>${escHtml(bot)}</text>`;
      }
    } else {
      const lines = String(p.text || "").split(/\r?\n/);
      const lh = fs * 1.3;
      const startY = (hPx - (lines.length - 1) * lh) / 2 + fs * 0.34;
      txtSvg = lines.map((ln, i) =>
        `<text x="${(wPx / 2).toFixed(1)}" y="${(startY + i * lh).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" fill="${tc}"${ffAttr}${haloAttr}>${escHtml(ln)}</text>`
      ).join("");
    }
    const boxRect = boxStyle === "none"
      ? ""
      : `<rect x="0.8" y="0.8" width="${Math.max(2, wPx - 1.6)}" height="${Math.max(2, hPx - 1.6)}" rx="4" fill="${bg}" stroke="${bc}" stroke-width="${lw.toFixed(2)}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${wPx}" height="${hPx}" viewBox="0 0 ${wPx} ${hPx}" style="overflow:visible">
      ${leader}
      ${boxRect}
      ${txtSvg}
    </svg>`;
  }

  function renderProElement(layout, page, el, inner, box, pxPerMm) {
    const wPx = el.geometry.width_mm * pxPerMm;
    const hPx = el.geometry.height_mm * pxPerMm;
    if (el.type === "adjacentTable") {
      inner.style.background = el.frame_style?.background || "#ffffff";
      inner.innerHTML = buildAdjacentTableSvg(layout, el, wPx, hPx);
      return true;
    }
    if (el.type === "chart") {
      inner.style.background = el.frame_style?.background || "#ffffff";
      inner.innerHTML = buildChartSvg(el, wPx, hPx);
      return true;
    }
    if (el.type === "watermark") {
      inner.style.background = "transparent";
      inner.style.border = "none";
      inner.innerHTML = buildWatermarkSvg(el, wPx, hPx);
      return true;
    }
    if (el.type === "annotation") {
      inner.style.background = "transparent";
      inner.style.border = "none";
      inner.style.overflow = "visible";
      box.style.overflow = "visible";
      inner.innerHTML = buildAnnotationSvg(el, wPx, hPx, pxPerMm);
      return true;
    }
    return false;
  }

  function buildProElementSvg(layout, page, el) {
    // M4 buildPageSvg uses mm coordinate space directly (viewBox 0 0 w_mm h_mm)
    const pxPerMm = 3.7795275591;
    const x = Number(el.geometry.x_mm) || 0;
    const y = Number(el.geometry.y_mm) || 0;
    const w = Number(el.geometry.width_mm) || 20;
    const h = Number(el.geometry.height_mm) || 20;
    const rot = Number(el.geometry.rotation_deg || 0);
    const tf = rot ? ` transform="rotate(${rot} ${(x + w / 2).toFixed(2)} ${(y + h / 2).toFixed(2)})"` : "";
    const wPx = w * pxPerMm;
    const hPx = h * pxPerMm;
    let inner = "";
    if (el.type === "adjacentTable") inner = buildAdjacentTableSvg(layout, el, wPx, hPx);
    else if (el.type === "chart") inner = buildChartSvg(el, wPx, hPx);
    else if (el.type === "watermark") inner = buildWatermarkSvg(el, wPx, hPx);
    else if (el.type === "annotation") inner = buildAnnotationSvg(el, wPx, hPx, pxPerMm);
    else return "";
    const body = inner.replace(/^<svg[^>]*>/i, "").replace(/<\/svg>$/i, "");
    const bgRect = (el.type === "adjacentTable" || el.type === "chart") && el.frame_style?.background && el.frame_style.background !== "transparent"
      ? `<rect x="0" y="0" width="${wPx.toFixed(2)}" height="${hPx.toFixed(2)}" fill="${el.frame_style.background}" stroke="${el.frame_style.border_color || "none"}" stroke-width="${Math.max(0, Number(el.frame_style.border_width_mm || 0) * pxPerMm).toFixed(2)}"/>`
      : "";
    const inv = (1 / pxPerMm).toFixed(6);
    return `<g${tf}><g transform="translate(${x.toFixed(2)},${y.toFixed(2)}) scale(${inv})">${bgRect}${body}</g></g>`;
  }

  /* ===================== 3. Pro Element Properties Inspector ===================== */

  function renderProProperties(layout, el, root, mutate) {
    if (!["adjacentTable", "chart", "watermark", "annotation"].includes(el.type)) return false;
    const card = document.createElement("div");
    card.className = "gw-insp-card";

    if (el.type === "adjacentTable") {
      const mfs = layout.elements.filter((x) => x.type === "mapFrame");
      const cells = buildAdjacentMatrix(layout, el);
      const ff = el.props?.font_family || "Consolas,monospace";
      card.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">图幅接合表设置</span></div>
        <div class="gw-insp-grid-2">
          <div class="gw-insp-field"><label>标题（留空隐藏）</label><input type="text" data-pro="title" value="${escHtml(el.props?.title || "")}"/></div>
          <div class="gw-insp-field"><label>关联地图框</label>
            <select data-pro="map_frame_id">${mfs.map((m) => `<option value="${m.id}"${m.id === el.props?.map_frame_id ? " selected" : ""}>${escHtml(m.name)}</option>`).join("")}</select>
          </div>
        </div>
        <div class="gw-insp-grid-2">
          <div class="gw-insp-field"><label>字体</label>
            <select data-pro="font_family">
              <option value="Consolas,monospace"${ff.includes("Consolas") ? " selected" : ""}>等宽数字</option>
              <option value="'DengXian','Microsoft YaHei',sans-serif"${ff.includes("DengXian") ? " selected" : ""}>细等线体</option>
              <option value="'SimSun',serif"${ff.includes("SimSun") ? " selected" : ""}>宋体</option>
              <option value="'Microsoft YaHei',sans-serif"${ff === "'Microsoft YaHei',sans-serif" ? " selected" : ""}>微软雅黑</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>字号 (pt)</label><input type="number" data-pro="font_size_pt" min="5" max="16" step="0.5" value="${el.props?.font_size_pt || 7.5}"/></div>
        </div>
        <div class="gw-insp-row3">
          <div class="gw-insp-field"><label>文字色</label><input type="color" data-pro="text_color" value="${el.props?.text_color || "#000000"}" style="height:26px;padding:2px;"/></div>
          <div class="gw-insp-field"><label>中格底色</label><input type="color" data-pro="highlight_color" value="${el.props?.highlight_color || "#cbd5e1"}" style="height:26px;padding:2px;"/></div>
          <div class="gw-insp-field"><label>线框色</label><input type="color" data-pro="border_color" value="${el.frame_style?.border_color && el.frame_style.border_color !== "transparent" ? el.frame_style.border_color : "#000000"}" style="height:26px;padding:2px;"/></div>
        </div>
        <label class="gw-insp-check"><input type="checkbox" data-pro="bg_trans"${el.frame_style?.background === "transparent" ? " checked" : ""}/> 透明背景</label>
        <label class="gw-insp-check"><input type="checkbox" data-pro="center_sketch"${el.props?.center_sketch ? " checked" : ""}/> 中格绘政区略图（规范 B.3）</label>
        <label class="gw-insp-check"><input type="checkbox" data-pro="custom_cells"${el.props?.custom_cells ? " checked" : ""}/> 自定义 3×3 图幅编号</label>
        <div class="gw-pro-adj-grid" style="${el.props?.custom_cells ? "" : "opacity:0.65;pointer-events:none;"}">
          ${cells.map((c, i) => `<input type="text" data-adj-idx="${i}" aria-label="第${Math.floor(i / 3) + 1}行第${(i % 3) + 1}列" value="${escHtml(c)}"/>`).join("")}
        </div>
        <div class="gw-insp-field" style="margin-top:6px;">
          <label>底部政区说明（每行一条，留空隐藏）</label>
          <textarea data-pro="footer_note" rows="2" placeholder="如：XX省XX市XX区&#10;1.XX街道 2.XX街道 3.XX镇">${escHtml(el.props?.footer_note || "")}</textarea>
        </div>
      `;
      card.querySelector('[data-pro="title"]').addEventListener("change", (e) => mutate((x) => { x.props.title = e.target.value; }, "修改接合表标题", "", { keepInspector: true }));
      card.querySelector('[data-pro="map_frame_id"]').addEventListener("change", (e) => mutate((x) => { x.props.map_frame_id = e.target.value; }, "更改接合表绑定"));
      card.querySelector('[data-pro="font_family"]').addEventListener("change", (e) => mutate((x) => { x.props.font_family = e.target.value; }, "修改接合表字体"));
      card.querySelector('[data-pro="font_size_pt"]').addEventListener("change", (e) => mutate((x) => { x.props.font_size_pt = Math.max(5, Math.min(16, Number(e.target.value) || 7.5)); }, "修改接合表字号"));
      card.querySelector('[data-pro="text_color"]').addEventListener("change", (e) => mutate((x) => { x.props.text_color = e.target.value; }, "修改接合表文字色"));
      card.querySelector('[data-pro="highlight_color"]').addEventListener("change", (e) => mutate((x) => { x.props.highlight_color = e.target.value; }, "修改接合表高亮色"));
      card.querySelector('[data-pro="border_color"]').addEventListener("change", (e) => mutate((x) => { x.frame_style = { ...(x.frame_style || {}), border_color: e.target.value }; }, "修改接合表边框色"));
      card.querySelector('[data-pro="bg_trans"]').addEventListener("change", (e) => mutate((x) => { x.frame_style = { ...(x.frame_style || {}), background: e.target.checked ? "transparent" : "#ffffff" }; }, "切换接合表背景"));
      card.querySelector('[data-pro="center_sketch"]').addEventListener("change", (e) => mutate((x) => { x.props.center_sketch = e.target.checked; }, "切换接合表中格政区略图"));
      card.querySelector('[data-pro="custom_cells"]').addEventListener("change", (e) => {
        const cur = buildAdjacentMatrix(layout, el);
        mutate((x) => { x.props.cells = cur; x.props.custom_cells = e.target.checked; }, "切换接合表自定义模式");
      });
      card.querySelectorAll("[data-adj-idx]").forEach((inp) => {
        inp.addEventListener("change", () => {
          const arr = [...card.querySelectorAll("[data-adj-idx]")].map((x) => x.value.trim());
          mutate((x) => { x.props.cells = arr; }, "修改接合表图幅号", "", { keepInspector: true });
        });
      });
      card.querySelector('[data-pro="footer_note"]').addEventListener("change", (e) => {
        mutate((x) => { x.props.footer_note = e.target.value; }, "修改接合表底部政区说明", "", { keepInspector: true });
      });
    } else if (el.type === "chart") {
      const itemsText = (el.props?.items || []).map((it) => `${it.label},${it.value}`).join("\n");
      card.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">统计图表设置</span></div>
        <div class="gw-insp-grid-2">
          <div class="gw-insp-field"><label>图表类型</label>
            <select data-pro="chart_type">
              <option value="bar"${el.props?.chart_type === "bar" ? " selected" : ""}>柱状图</option>
              <option value="pie"${el.props?.chart_type === "pie" ? " selected" : ""}>饼图</option>
              <option value="line"${el.props?.chart_type === "line" ? " selected" : ""}>折线图</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>单位</label><input type="text" data-pro="unit" value="${escHtml(el.props?.unit || "")}"/></div>
        </div>
        <div class="gw-insp-field"><label>图表标题</label><input type="text" data-pro="title" value="${escHtml(el.props?.title || "")}"/></div>
        <div class="gw-insp-field"><label>数据项（每行：类别,数值）</label><textarea rows="5" data-pro="items">${escHtml(itemsText)}</textarea></div>
      `;
      card.querySelector('[data-pro="chart_type"]').addEventListener("change", (e) => mutate((x) => { x.props.chart_type = e.target.value; }, "切换图表类型"));
      card.querySelector('[data-pro="unit"]').addEventListener("change", (e) => mutate((x) => { x.props.unit = e.target.value; }, "修改图表单位"));
      card.querySelector('[data-pro="title"]').addEventListener("change", (e) => mutate((x) => { x.props.title = e.target.value; }, "修改图表标题"));
      card.querySelector('[data-pro="items"]').addEventListener("change", (e) => {
        const parsed = e.target.value.split(/\r?\n/).map((ln) => ln.trim()).filter(Boolean).map((ln) => {
          const [lbl, val] = ln.split(/[,，\t]/);
          return { label: (lbl || "项").trim(), value: Number(val) || 0 };
        });
        if (parsed.length) mutate((x) => { x.props.items = parsed; }, "更新图表数据");
      });
    } else if (el.type === "watermark") {
      card.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">水印 / 密级角标</span></div>
        <div class="gw-insp-grid-2">
          <div class="gw-insp-field"><label>模式</label>
            <select data-pro="mode">
              <option value="badge"${el.props?.mode === "badge" ? " selected" : ""}>密级角标</option>
              <option value="tiled"${el.props?.mode === "tiled" ? " selected" : ""}>全页平铺水印</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>字号 (pt)</label><input type="number" data-pro="font_size_pt" min="7" max="72" value="${el.props?.font_size_pt || 12}"/></div>
        </div>
        <div class="gw-insp-field"><label>内容文本</label><input type="text" data-pro="text" value="${escHtml(el.props?.text || "")}"/></div>
        <div class="gw-insp-grid-2">
          <div class="gw-insp-field"><label>倾角 (°)</label><input type="number" data-pro="angle_deg" min="-90" max="90" value="${el.props?.angle_deg ?? -28}"/></div>
          <div class="gw-insp-field"><label>不透明度</label><input type="number" data-pro="opacity" step="0.05" min="0.05" max="1" value="${el.props?.opacity ?? 0.35}"/></div>
        </div>
        <div class="gw-insp-field"><label>颜色</label><div data-pro-cp="color"></div></div>
      `;
      card.querySelector('[data-pro="mode"]').addEventListener("change", (e) => mutate((x) => { x.props.mode = e.target.value; }, "切换水印模式"));
      card.querySelector('[data-pro="font_size_pt"]').addEventListener("change", (e) => mutate((x) => { x.props.font_size_pt = Number(e.target.value) || 12; }, "修改水印字号"));
      card.querySelector('[data-pro="text"]').addEventListener("change", (e) => mutate((x) => { x.props.text = e.target.value; }, "修改水印文本"));
      card.querySelector('[data-pro="angle_deg"]').addEventListener("change", (e) => mutate((x) => { x.props.angle_deg = Number(e.target.value) || 0; }, "修改水印倾角"));
      card.querySelector('[data-pro="opacity"]').addEventListener("change", (e) => mutate((x) => { x.props.opacity = Math.max(0.05, Math.min(1, Number(e.target.value) || 0.35)); }, "修改水印透明度"));
      window.GWColorPicker?.mountInline?.(card.querySelector('[data-pro-cp="color"]'), {
        value: el.props?.color || "#dc2626",
        compact: true,
        allowAlpha: true,
        onChange: (v) => mutate((x) => { x.props.color = v; }, "修改水印颜色", `wmk-col-${el.id}`),
      });
    } else if (el.type === "annotation") {
      card.innerHTML = `
        <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">引线与地籍分式注记</span></div>
        <div class="gw-insp-field"><label>标注内容（分式模式用 / 分隔分子分母）</label><textarea rows="2" data-pro="text">${escHtml(el.props?.text || "")}</textarea></div>
        <div class="gw-insp-grid-2">
          <label class="gw-insp-check"><input type="checkbox" data-pro="fraction"${el.props?.fraction ? " checked" : ""}/> 国标分式 (分子/分母)</label>
          <label class="gw-insp-check"><input type="checkbox" data-pro="halo"${el.props?.halo ? " checked" : ""}/> 0.5mm 白色掩膜</label>
        </div>
        <div class="gw-insp-grid-2">
          <div class="gw-insp-field"><label>边框样式</label>
            <select data-pro="box_style">
              <option value="rect"${(el.props?.box_style || "rect") === "rect" ? " selected" : ""}>带框标注</option>
              <option value="none"${el.props?.box_style === "none" ? " selected" : ""}>无框透明（国标）</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>引线起点</label>
            <select data-pro="leader_side">
              <option value="bl"${el.props?.leader_side === "bl" ? " selected" : ""}>左下</option>
              <option value="br"${el.props?.leader_side === "br" ? " selected" : ""}>右下</option>
              <option value="tl"${el.props?.leader_side === "tl" ? " selected" : ""}>左上</option>
              <option value="tr"${el.props?.leader_side === "tr" ? " selected" : ""}>右上</option>
              <option value="none"${el.props?.leader_side === "none" ? " selected" : ""}>无引线</option>
            </select>
          </div>
        </div>
        <div class="gw-insp-grid-2">
          <div class="gw-insp-field"><label>字体</label>
            <select data-pro="font_family">
              <option value="'DengXian','Microsoft YaHei',sans-serif"${(!el.props?.font_family || el.props.font_family.includes("DengXian")) ? " selected" : ""}>细等线体（国标）</option>
              <option value="'SimSun',serif"${el.props?.font_family?.includes("SimSun") ? " selected" : ""}>宋体</option>
              <option value="'SimHei',sans-serif"${el.props?.font_family?.includes("SimHei") ? " selected" : ""}>黑体</option>
              <option value="'Microsoft YaHei',sans-serif"${el.props?.font_family === "'Microsoft YaHei',sans-serif" ? " selected" : ""}>微软雅黑</option>
            </select>
          </div>
          <div class="gw-insp-field"><label>字号 (pt)</label><input type="number" data-pro="font_size_pt" min="6" max="48" step="0.5" value="${el.props?.font_size_pt || 9.5}"/></div>
        </div>
        <div class="gw-insp-row3">
          <div class="gw-insp-field"><label>文字色</label><input type="color" data-pro="text_color" value="${el.props?.text_color || "#000000"}" style="height:26px;padding:2px;"/></div>
          <div class="gw-insp-field"><label>引线/框色</label><input type="color" data-pro="border_color" value="${el.frame_style?.border_color && el.frame_style.border_color !== "transparent" ? el.frame_style.border_color : "#aaaaaa"}" style="height:26px;padding:2px;"/></div>
          <div class="gw-insp-field"><label>线宽(mm)</label><input type="number" data-pro="border_width_mm" min="0.1" max="3" step="0.05" value="${el.frame_style?.border_width_mm ?? 0.15}"/></div>
        </div>
        <div class="gw-insp-grid-2">
          <div class="gw-insp-field"><label>引线 ΔX / ΔY (mm)</label>
            <div style="display:flex;gap:4px;">
              <input type="number" data-pro="leader_dx_mm" value="${el.props?.leader_dx_mm ?? -14}" style="width:50%;"/>
              <input type="number" data-pro="leader_dy_mm" value="${el.props?.leader_dy_mm ?? 14}" style="width:50%;"/>
            </div>
          </div>
          <div class="gw-insp-field"><label>端点圆半径(mm)</label><input type="number" data-pro="dot_radius_mm" min="0" max="5" step="0.1" value="${el.props?.dot_radius_mm ?? 0.5}"/></div>
        </div>
      `;
      card.querySelector('[data-pro="text"]').addEventListener("change", (e) => mutate((x) => { x.props.text = e.target.value; }, "修改注记文本"));
      card.querySelector('[data-pro="fraction"]').addEventListener("change", (e) => mutate((x) => { x.props.fraction = e.target.checked; }, "切换分式注记"));
      card.querySelector('[data-pro="halo"]').addEventListener("change", (e) => mutate((x) => { x.props.halo = e.target.checked; }, "切换注记白色掩膜"));
      card.querySelector('[data-pro="box_style"]').addEventListener("change", (e) => mutate((x) => { x.props.box_style = e.target.value; }, "切换注记边框样式"));
      card.querySelector('[data-pro="leader_side"]').addEventListener("change", (e) => mutate((x) => { x.props.leader_side = e.target.value; }, "修改引线起点"));
      card.querySelector('[data-pro="font_family"]').addEventListener("change", (e) => mutate((x) => { x.props.font_family = e.target.value; }, "修改注记字体"));
      card.querySelector('[data-pro="font_size_pt"]').addEventListener("change", (e) => mutate((x) => { x.props.font_size_pt = Number(e.target.value) || 9.5; }, "修改注记字号"));
      card.querySelector('[data-pro="text_color"]').addEventListener("change", (e) => mutate((x) => { x.props.text_color = e.target.value; }, "修改注记文字颜色"));
      card.querySelector('[data-pro="border_color"]').addEventListener("change", (e) => mutate((x) => { x.frame_style = { ...(x.frame_style || {}), border_color: e.target.value }; }, "修改引线/边框颜色"));
      card.querySelector('[data-pro="border_width_mm"]').addEventListener("change", (e) => mutate((x) => { x.frame_style = { ...(x.frame_style || {}), border_width_mm: Math.max(0.05, Number(e.target.value) || 0.15) }; }, "修改引线线宽"));
      card.querySelector('[data-pro="leader_dx_mm"]').addEventListener("change", (e) => mutate((x) => { x.props.leader_dx_mm = Number(e.target.value) || 0; }, "调整引线X"));
      card.querySelector('[data-pro="leader_dy_mm"]').addEventListener("change", (e) => mutate((x) => { x.props.leader_dy_mm = Number(e.target.value) || 0; }, "调整引线Y"));
      card.querySelector('[data-pro="dot_radius_mm"]').addEventListener("change", (e) => mutate((x) => { x.props.dot_radius_mm = Math.max(0, Number(e.target.value) || 0); }, "调整引线端点大小"));
    }

    root.appendChild(card);
    return true;
  }

  /* ===================== 4. Right Dock: Element Outline Tree ===================== */

  function renderOutlinePanel() {
    const host = document.getElementById("inspector-body");
    const api = L();
    const layout = api?.getActiveLayout?.();
    if (!host) return;
    if (!layout) {
      host.innerHTML = `<div class="gw-rdock-empty">请先打开或新建一个制图布局</div>`;
      return;
    }

    const page = getActivePage(layout);
    const pageEls = layout.elements
      .filter((e) => e.page_id === page.id)
      .sort((a, b) => (b.state?.z_index || 0) - (a.state?.z_index || 0));
    const selSet = new Set(layout.selectedIds || []);
    const q = outlineSearch.trim().toLowerCase();
    const filtered = q
      ? pageEls.filter((e) => (e.name || "").toLowerCase().includes(q) || (TYPE_META[e.type]?.label || e.type).includes(q))
      : pageEls;

    const activeSearch = document.activeElement?.classList?.contains("gw-pro-outline-search");
    const selStart = activeSearch ? document.activeElement.selectionStart : null;

    const wrap = document.createElement("div");
    wrap.className = "gw-rdock-form gw-pro-outline-wrap";

    const topCard = document.createElement("div");
    topCard.className = "gw-insp-card";
    topCard.innerHTML = `
      <div class="gw-insp-card-hd">
        <span class="gw-insp-card-hd-title">元素大纲 · ${escHtml(page.name)}</span>
        <span class="gw-insp-pill">${pageEls.length} 项</span>
      </div>
      <div class="gw-insp-field">
        <input type="text" class="gw-pro-outline-search" placeholder="搜索元素名称或类型..." value="${escHtml(outlineSearch)}"/>
      </div>
      <div class="gw-pro-outline-actions">
        <button type="button" data-oa="all">全选</button>
        <button type="button" data-oa="group">编组</button>
        <button type="button" data-oa="ungroup">解组</button>
        <button type="button" data-oa="showAll">全显示</button>
      </div>
    `;
    const searchInp = topCard.querySelector(".gw-pro-outline-search");
    searchInp.addEventListener("input", () => {
      outlineSearch = searchInp.value;
      renderOutlinePanel();
    });
    topCard.querySelector('[data-oa="all"]').addEventListener("click", () => window.GWLayoutM3?.selectAction?.("all"));
    topCard.querySelector('[data-oa="group"]').addEventListener("click", () => window.GWLayoutM3?.groupSelected?.());
    topCard.querySelector('[data-oa="ungroup"]').addEventListener("click", () => window.GWLayoutM3?.ungroupSelected?.());
    topCard.querySelector('[data-oa="showAll"]').addEventListener("click", () => {
      const prev = pageEls.map((e) => [e.id, e.state?.visible !== false]);
      api.executeCommand(layout, {
        label: "显示全部元素",
        doFn: () => pageEls.forEach((e) => { e.state = e.state || {}; e.state.visible = true; }),
        undoFn: () => prev.forEach(([id, v]) => { const t = layout.elements.find((x) => x.id === id); if (t) t.state.visible = v; }),
      });
    });

    const listCard = document.createElement("div");
    listCard.className = "gw-insp-card gw-pro-outline-list-card";
    if (!filtered.length) {
      listCard.innerHTML = `<div class="gw-insp-hint">${pageEls.length ? "无匹配元素" : "当前页面暂无元素"}</div>`;
    } else {
      const list = document.createElement("div");
      list.className = "gw-pro-outline-list";
      filtered.forEach((el) => {
        const meta = TYPE_META[el.type] || { icon: "◻", label: el.type };
        const vis = el.state?.visible !== false;
        const locked = Boolean(el.state?.locked);
        const row = document.createElement("div");
        row.className = "gw-pro-outline-row" + (selSet.has(el.id) ? " is-selected" : "") + (!vis ? " is-hidden" : "");
        row.innerHTML = `
          <span class="gw-pro-outline-ico" data-gw-tip-desc="${meta.label}">${meta.icon}</span>
          <button type="button" class="gw-pro-outline-name gw-pro-outline-name-btn" data-act="select" data-outline-select="${el.id}" aria-label="选中 ${escHtml(el.name || meta.label)}" data-gw-tip-desc="单击选中，双击重命名">${escHtml(el.name || meta.label)}${el.state?.group_id ? '<em class="gw-pro-grp-tag">组</em>' : ""}</button>
          <div class="gw-pro-outline-btns">
            <button type="button" data-act="props" data-gw-tip-desc="打开元素属性">⚙</button>
            <button type="button" data-act="up" data-gw-tip-desc="上移一层">↑</button>
            <button type="button" data-act="down" data-gw-tip-desc="下移一层">↓</button>
            <button type="button" data-act="vis" data-gw-tip-desc="${vis ? "隐藏" : "显示"}">${vis ? "👁" : "⊘"}</button>
            <button type="button" data-act="lock" data-gw-tip-desc="${locked ? "解锁" : "锁定"}">${locked ? "🔒" : "🔓"}</button>
            <button type="button" data-act="del" data-gw-tip-desc="删除">✕</button>
          </div>
        `;
        const selectFromOutline = (ev) => {
          if (ev.shiftKey) {
            const cur = new Set(layout.selectedIds || []);
            if (cur.has(el.id)) cur.delete(el.id); else cur.add(el.id);
            api.selectElements([...cur]);
          } else {
            api.selectElements([el.id], { silentPanel: true });
          }
          renderOutlinePanel();
        };
        row.addEventListener("click", (ev) => {
          if (ev.target.closest(".gw-pro-outline-btns")) return;
          selectFromOutline(ev);
        });
        row.querySelector(".gw-pro-outline-name").addEventListener("dblclick", async (ev) => {
          ev.stopPropagation();
          const nextName = await window.GWUI?.promptText?.({ title: "重命名元素", message: "请输入元素名称：", defaultValue: el.name || meta.label });
          if (nextName && nextName.trim() && nextName.trim() !== el.name) {
            const oldName = el.name;
            api.executeCommand(layout, {
              label: "重命名元素",
              doFn: () => { el.name = nextName.trim(); },
              undoFn: () => { el.name = oldName; },
            });
          }
        });
        row.querySelector('[data-act="props"]')?.addEventListener("click", (ev) => {
          ev.stopPropagation();
          api.selectElements([el.id], { silentPanel: false });
          window.GWLayoutM3?.openElementPropertiesPanel?.();
        });
        row.querySelector('[data-act="vis"]').addEventListener("click", () => {
          const prev = el.state?.visible !== false;
          api.executeCommand(layout, {
            label: prev ? "隐藏元素" : "显示元素",
            doFn: () => { el.state = el.state || {}; el.state.visible = !prev; },
            undoFn: () => { el.state = el.state || {}; el.state.visible = prev; },
          });
        });
        row.querySelector('[data-act="lock"]').addEventListener("click", () => {
          const prev = Boolean(el.state?.locked);
          api.executeCommand(layout, {
            label: prev ? "解锁元素" : "锁定元素",
            doFn: () => { el.state = el.state || {}; el.state.locked = !prev; },
            undoFn: () => { el.state = el.state || {}; el.state.locked = prev; },
          });
        });
        row.querySelector('[data-act="up"]').addEventListener("click", () => {
          const z = Number(el.state?.z_index || 1);
          api.executeCommand(layout, {
            label: "上移一层",
            doFn: () => { el.state = el.state || {}; el.state.z_index = z + 2; },
            undoFn: () => { el.state = el.state || {}; el.state.z_index = z; },
          });
        });
        row.querySelector('[data-act="down"]').addEventListener("click", () => {
          const z = Number(el.state?.z_index || 1);
          api.executeCommand(layout, {
            label: "下移一层",
            doFn: () => { el.state = el.state || {}; el.state.z_index = Math.max(1, z - 2); },
            undoFn: () => { el.state = el.state || {}; el.state.z_index = z; },
          });
        });
        row.querySelector('[data-act="del"]').addEventListener("click", () => {
          const snap = api.clone(el);
          const prevSel = [...(layout.selectedIds || [])];
          api.executeCommand(layout, {
            label: `删除${el.name}`,
            doFn: () => {
              layout.elements = layout.elements.filter((x) => x.id !== el.id);
              layout.selectedIds = (layout.selectedIds || []).filter((id) => id !== el.id);
            },
            undoFn: () => {
              layout.elements.push(api.clone(snap));
              layout.selectedIds = prevSel;
            },
          });
        });
        list.appendChild(row);
      });
      listCard.appendChild(list);
    }

    wrap.append(topCard, listCard);
    host.replaceChildren(wrap);
    if (activeSearch) {
      const inp = host.querySelector(".gw-pro-outline-search");
      if (inp) { inp.focus(); if (selStart != null) inp.setSelectionRange(selStart, selStart); }
    }
  }

  /* ===================== 5. Layout Template Library (.zlay) ===================== */

  const GB_APPENDIX_A_ITEMS_500 = [
    { label: "地籍区界线", kind: "line", stroke: "rgb(239,191,255)", lineWidth: 2.0, dash: "8,3,2,3" },
    { label: "地籍子区界线", kind: "line", stroke: "rgb(239,191,255)", lineWidth: 1.4, dash: "5,3" },
    { label: "界址点", kind: "jzd", stroke: "#000000", fill: "#ffffff" },
    { label: "已登记土地使用权界址线", kind: "line", stroke: "rgb(255,0,0)", lineWidth: 1.3 },
    { label: "已调查未登记界址线", kind: "line", stroke: "rgb(255,200,0)", lineWidth: 1.3 },
    { label: "权属争议界线", kind: "line", stroke: "rgb(255,0,0)", lineWidth: 1.3, dash: "5,2.5" },
    { label: "铁路与轨道交通用地", kind: "polygon", fill: "rgb(209,201,211)", stroke: "rgb(128,128,128)" },
    { label: "水域", kind: "polygon", fill: "rgb(200,230,245)", stroke: "rgb(128,128,128)" },
  ];

  const GB_APPENDIX_A_ITEMS_10000 = [
    { label: "地籍区界线", kind: "line", stroke: "rgb(239,191,255)", lineWidth: 2.0, dash: "8,3,2,3" },
    { label: "地籍子区界线", kind: "line", stroke: "rgb(239,191,255)", lineWidth: 1.4, dash: "5,3" },
    { label: "界址点", kind: "jzd", stroke: "#000000", fill: "#ffffff" },
    { label: "已登记集体所有权界址线", kind: "line", stroke: "rgb(255,0,0)", lineWidth: 2.2 },
    { label: "已登记使用权界址线", kind: "line", stroke: "rgb(255,0,0)", lineWidth: 1.3 },
    { label: "已调查未登记界址线", kind: "line", stroke: "rgb(255,200,0)", lineWidth: 1.3 },
    { label: "权属争议界线", kind: "line", stroke: "rgb(255,0,0)", lineWidth: 1.3, dash: "5,2.5" },
    { label: "自然资源登记单元界线", kind: "line", stroke: "rgb(0,255,0)", lineWidth: 2.5 },
    { label: "其他道路用地", kind: "polygon", fill: "rgb(222,222,221)", stroke: "rgb(128,128,128)" },
    { label: "水域", kind: "polygon", fill: "rgb(200,230,245)", stroke: "rgb(128,128,128)" },
  ];

  function resolveTemplateMapView(api, doc, prevMf, mfRect, nominalScale) {
    const mapId = prevMf?.props?.map_id || doc?.id || null;
    const resolvedDoc = (mapId ? window.GWDocuments?.getDocument?.(mapId) : null) || doc || window.GWDocuments?.getDocument?.() || null;
    const overrides = prevMf?.props?.layer_overrides ? api.clone(prevMf.props.layer_overrides) : {};
    const probeEl = { geometry: { width_mm: mfRect.w, height_mm: mfRect.h }, props: { map_id: resolvedDoc?.id || mapId, layer_overrides: overrides } };
    const dataExt = api.computeDataExtentForMapFrame?.(probeEl, resolvedDoc) || null;
    const liveMap = window.GeoWorkspace?.state?.map;
    let liveCenter = null, liveZoom = null;
    try {
      const c = liveMap?.getCenter?.();
      if (c && Number.isFinite(c.lat) && Number.isFinite(c.lng)) liveCenter = [c.lat, c.lng];
      const z = liveMap?.getZoom?.();
      if (Number.isFinite(z)) liveZoom = z;
    } catch (_) {}

    let center = prevMf?.props?.center ? [...prevMf.props.center]
      : (dataExt?.center ? [...dataExt.center]
        : (liveCenter || (resolvedDoc?.center ? [...resolvedDoc.center] : [32.05372, 118.7735])));
    let zoom;
    let finalScale = nominalScale;
    let scaleLocked = false;
    let adaptedToData = false;

    if (dataExt) {
      // If user's loaded data is much wider than nominal scale (e.g. city-wide DJQ on 1:500 template),
      // fit to data (or keep prevMf's view) so loaded data is ALWAYS visible immediately!
      if (dataExt.scale_denominator > nominalScale * 3.5) {
        if (prevMf?.props?.center && Number.isFinite(prevMf?.props?.zoom) && Number(prevMf.props.scale_denominator || 0) > nominalScale * 2) {
          center = [...prevMf.props.center];
          zoom = prevMf.props.zoom;
          finalScale = prevMf.props.scale_denominator || api.scaleFromZoom(zoom, center[0]);
        } else {
          center = [...dataExt.center];
          zoom = dataExt.zoom;
          finalScale = dataExt.scale_denominator;
        }
        adaptedToData = true;
      } else {
        center = prevMf?.props?.center ? [...prevMf.props.center] : [...dataExt.center];
        zoom = api.zoomFromScale ? api.zoomFromScale(nominalScale, center[0]) : dataExt.zoom;
        finalScale = nominalScale;
      }
    } else if (prevMf?.props?.center && Number.isFinite(prevMf?.props?.zoom)) {
      center = [...prevMf.props.center];
      zoom = prevMf.props.zoom;
      finalScale = prevMf.props.scale_denominator || api.scaleFromZoom(zoom, center[0]);
    } else if (liveCenter && Number.isFinite(liveZoom)) {
      center = liveCenter;
      if (nominalScale > 0 && api.zoomFromScale) {
        zoom = api.zoomFromScale(nominalScale, center[0]);
        finalScale = nominalScale;
      } else {
        zoom = liveZoom;
        finalScale = api.scaleFromZoom ? api.scaleFromZoom(liveZoom, center[0]) : nominalScale;
      }
    } else {
      zoom = api.zoomFromScale ? api.zoomFromScale(nominalScale, center[0]) : 16;
      finalScale = nominalScale;
    }
    return {
      map_id: resolvedDoc?.id || mapId,
      center,
      zoom,
      bearing: Number(prevMf?.props?.bearing || 0),
      scale_denominator: finalScale,
      scale_locked: scaleLocked,
      layer_overrides: overrides,
      adaptedToData,
      hasData: Boolean(dataExt),
    };
  }

  function buildGbCadastralTemplate(api, page, doc, { scale, title, sheetNo, legendCols, legendTitlePos, legendItems, wMm, hMm, mfRect, prevMf }) {
    const mfId = api.uid("mf");
    const mv = resolveTemplateMapView(api, doc, prevMf, mfRect, scale);
    const els = [
      {
        id: mfId,
        type: "mapFrame",
        page_id: page.id,
        name: `主地籍图框 (1:${scale})`,
        geometry: { x_mm: mfRect.x, y_mm: mfRect.y, width_mm: mfRect.w, height_mm: mfRect.h, rotation_deg: 0 },
        state: { locked: false, visible: true, z_index: 1 },
        frame_style: { border_color: "#000000", border_width_mm: 0.25, background: "#ffffff" },
        props: {
          map_id: mv.map_id,
          center: mv.center,
          zoom: mv.zoom,
          bearing: mv.bearing,
          scale_denominator: mv.scale_denominator,
          scale_locked: mv.scale_locked,
          auto_extent_pending: !mv.hasData,
          clip_shape: "rect",
          grid: {
            enabled: true,
            double_frame: true,
            frame_gap_mm: 7.0,
            outer_width_mm: 0.9,
            inner_width_mm: 0.25,
            corner_labels: true,
            type: "gauss_km",
            style: "crosshairs",
            divisions_x: 5,
            divisions_y: 4,
            show_labels: true,
            coord_decimals: 2,
            crosshair_mm: 3.0,
            color: "#000000",
          },
          layer_overrides: mv.layer_overrides,
          view_history: [{ center: [...mv.center], zoom: mv.zoom }],
          view_history_index: 0,
        },
      },
      {
        id: api.uid("txt"),
        type: "text",
        page_id: page.id,
        name: "国标图名",
        geometry: { x_mm: 80, y_mm: 8, width_mm: 180, height_mm: 12, rotation_deg: 0 },
        anchor: { target_id: mfId, point: "top-center", offset_x_mm: 0, offset_y_mm: 9 },
        state: { locked: false, visible: true, z_index: 2 },
        frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
        props: { content: title, font_size_pt: 18, font_weight: "bold", align: "center", color: "#000000", dynamic: true },
      },
      {
        id: api.uid("txt"),
        type: "text",
        page_id: page.id,
        name: "图幅编号",
        geometry: { x_mm: 120, y_mm: 20, width_mm: 120, height_mm: 7, rotation_deg: 0 },
        anchor: { target_id: mfId, point: "top-center", offset_x_mm: 0, offset_y_mm: 2.5 },
        state: { locked: false, visible: true, z_index: 3 },
        frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
        props: { content: sheetNo, font_size_pt: 10, font_weight: "normal", align: "center", color: "#000000", dynamic: false },
      },
      {
        id: api.uid("adj"),
        type: "adjacentTable",
        page_id: page.id,
        name: "图幅接合表",
        geometry: { x_mm: 16, y_mm: 8, width_mm: 46, height_mm: 18, rotation_deg: 0 },
        anchor: { target_id: mfId, point: "top-left", offset_x_mm: 0, offset_y_mm: 3.5 },
        state: { locked: false, visible: true, z_index: 4 },
        frame_style: { border_color: "#000000", border_width_mm: 0.25, background: "#ffffff" },
        props: { map_frame_id: mfId, title: "", highlight_color: "#cbd5e1", text_color: "#000000", font_size_pt: 6.5, custom_cells: false, cells: [] },
      },
      {
        id: api.uid("txt"),
        type: "text",
        page_id: page.id,
        name: "坐标系与编制说明",
        geometry: { x_mm: 16, y_mm: hMm - 26, width_mm: 96, height_mm: 16, rotation_deg: 0 },
        anchor: { target_id: mfId, point: "bottom-left", offset_x_mm: 0, offset_y_mm: 5 },
        state: { locked: false, visible: true, z_index: 5 },
        frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
        props: {
          content: "2000国家大地坐标系，1985国家高程基准。\n{{date}} 编制 · 比例尺 {{scale}}\n编制单位：自然资源调查监测中心",
          font_size_pt: 8,
          font_weight: "normal",
          align: "left",
          color: "#000000",
          dynamic: true,
        },
      },
      {
        id: api.uid("sb"),
        type: "scaleBar",
        page_id: page.id,
        name: "国标直线比例尺",
        geometry: { x_mm: wMm / 2 - 36, y_mm: hMm - 26, width_mm: 72, height_mm: 15, rotation_deg: 0 },
        anchor: { target_id: mfId, point: "bottom-center", offset_x_mm: 0, offset_y_mm: 4.5 },
        state: { locked: false, visible: true, z_index: 6 },
        frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
        props: { map_frame_id: mfId, style: "gb_cadastral", segments: 4, unit: "auto", ratio_pos: "top", color: "#000000" },
      },
      {
        id: api.uid("leg"),
        type: "legend",
        page_id: page.id,
        name: "附录A地籍图例",
        geometry: legendCols >= 4
          ? { x_mm: mfRect.x - 4.5, y_mm: hMm - 18, width_mm: mfRect.w + 9, height_mm: 15, rotation_deg: 0 }
          : { x_mm: wMm - 115, y_mm: hMm - 26, width_mm: 96, height_mm: 20, rotation_deg: 0 },
        anchor: legendCols >= 4
          ? { target_id: mfId, point: "bottom-center", offset_x_mm: 0, offset_y_mm: 19 }
          : { target_id: mfId, point: "bottom-right", offset_x_mm: 0, offset_y_mm: 4.5 },
        state: { locked: false, visible: true, z_index: 7 },
        frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
        props: {
          map_frame_id: mfId,
          source_mode: "auto",
          title: "图 例",
          title_pos: legendTitlePos,
          show_divider: false,
          columns: legendCols,
          font_size_pt: 7.5,
          text_color: "#000000",
          custom_items: [],
        },
      },
    ];
    return els;
  }

  function getBuiltInTemplates() {
    return [
    {
      id: "builtin-gb-cadastral-500",
      name: "国标 1:500 地籍图（附录B.1）",
      desc: "严格参照《地籍图编制技术规范》附录B.1：1:500锁定比例尺、双线图廓+高斯3°带十字丝+四角坐标、全锚定图外整饰、国标直线比例尺与透明附录A图例",
      paper: "A3",
      orientation: "landscape",
      width_mm: 420,
      height_mm: 297,
      buildElements: (api, page, doc, prevMf) => buildGbCadastralTemplate(api, page, doc, { prevMf,
        scale: 500,
        title: "XX市XX区 1:500 地籍图",
        sheetNo: "3548.50-39582.00",
        legendCols: 2,
        legendTitlePos: "none",
        legendItems: GB_APPENDIX_A_ITEMS_500,
        wMm: 420,
        hMm: 297,
        mfRect: { x: 26, y: 34, w: 368, h: 222 },
      }),
    },
    {
      id: "builtin-gb-cadastral-2000",
      name: "国标 1:2000 地籍图（附录B.2）",
      desc: "参照规范附录B.2：1:2000锁定比例尺、双线图廓+公里网十字丝、全锚定图名/接合表/坐标系说明/国标比例尺与透明图例",
      paper: "A3",
      orientation: "landscape",
      width_mm: 420,
      height_mm: 297,
      buildElements: (api, page, doc, prevMf) => buildGbCadastralTemplate(api, page, doc, { prevMf,
        scale: 2000,
        title: "XX县XX镇 1:2000 地籍图",
        sheetNo: "3548.0-39582.0",
        legendCols: 2,
        legendTitlePos: "none",
        legendItems: GB_APPENDIX_A_ITEMS_500,
        wMm: 420,
        hMm: 297,
        mfRect: { x: 26, y: 34, w: 368, h: 222 },
      }),
    },
    {
      id: "builtin-gb-cadastral-10000",
      name: "国标 1:10000 地籍图（附录B.3）",
      desc: "严格对齐《地籍图编制技术规范》附录B.3：通用组合式全锚定布局（8mm双图廓+图廓带内1km公里网与四角注记、右上政区略图+联动无框图例、左竖排单位、B.3单线比例尺与右下附注，全部参数可自由调整与拖拽）",
      paper: "A3",
      orientation: "landscape",
      width_mm: 420,
      height_mm: 297,
      buildElements: (api, page, doc, prevMf) => {
        const mfId = api.uid("mf");
        const adjId = api.uid("adj");
        const crsId = api.uid("txt");
        const mfRect = { x: 28, y: 34, w: 294, h: 214 };
        const mv = resolveTemplateMapView(api, doc, prevMf, mfRect, 10000);
        return [
          {
            id: mfId,
            type: "mapFrame",
            page_id: page.id,
            name: "主地籍图框 (1:10000)",
            geometry: { x_mm: mfRect.x, y_mm: mfRect.y, width_mm: mfRect.w, height_mm: mfRect.h, rotation_deg: 0 },
            state: { locked: false, visible: true, z_index: 1 },
            frame_style: { border_color: "#000000", border_width_mm: 0.25, background: "#ffffff" },
            props: {
              map_id: mv.map_id,
              center: mv.center,
              zoom: mv.zoom,
              bearing: mv.bearing,
              scale_denominator: mv.scale_denominator,
              scale_locked: false,
              auto_extent_pending: !mv.hasData,
              clip_shape: "rect",
              grid: {
                enabled: true,
                double_frame: true,
                frame_gap_mm: 8.0,
                outer_width_mm: 0.9,
                inner_width_mm: 0.25,
                type: "gauss_km",
                style: "ticks",
                band_line_mode: "connect_both",
                tick_len_mm: 8.0,
                inward_tick_mm: 0,
                label_pos: "band",
                label_offset_mm: 1.5,
                left_right_label_dir: "horizontal",
                corner_labels: true,
                corner_label_pos: "band",
                corner_coord_mode: "dms",
                corner_layout: "gb_split",
                interval_mode: "fixed",
                interval_x: 1000,
                interval_y: 1000,
                coord_unit: "km",
                divisions_x: 5,
                divisions_y: 4,
                show_labels: true,
                coord_decimals: 0,
                gb_omit_prefix: true,
                crosshair_mm: 3.0,
                font_size: 8.5,
                color: "#000000",
              },
              layer_overrides: mv.layer_overrides,
              view_history: [{ center: [...mv.center], zoom: mv.zoom }],
              view_history_index: 0,
            },
          },
          {
            id: api.uid("txt"),
            type: "text",
            page_id: page.id,
            name: "主图名",
            geometry: { x_mm: 125, y_mm: 6, width_mm: 100, height_mm: 10, rotation_deg: 0 },
            anchor: { target_id: mfId, point: "top-center", offset_x_mm: 0, offset_y_mm: 9 },
            state: { locked: false, visible: true, z_index: 2 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: { content: "X X X X", font_family: "'DengXian','Microsoft YaHei',sans-serif", font_size_pt: 16, font_weight: "bold", letter_spacing_mm: 2.5, align: "center", color: "#000000", dynamic: false },
          },
          {
            id: api.uid("txt"),
            type: "text",
            page_id: page.id,
            name: "顶部图幅编号",
            geometry: { x_mm: 135, y_mm: 18, width_mm: 80, height_mm: 6, rotation_deg: 0 },
            anchor: { target_id: mfId, point: "top-center", offset_x_mm: 0, offset_y_mm: 2 },
            state: { locked: false, visible: true, z_index: 3 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: { content: "I XX G XXXXXX", font_family: "'DengXian','Microsoft YaHei',sans-serif", font_size_pt: 9.5, font_weight: "normal", align: "center", color: "#000000", dynamic: false },
          },
          {
            id: api.uid("txt"),
            type: "text",
            page_id: page.id,
            name: "左上角图种名称",
            geometry: { x_mm: 20, y_mm: 18, width_mm: 28, height_mm: 6, rotation_deg: 0 },
            anchor: { target_id: mfId, point: "top-left", offset_x_mm: 0, offset_y_mm: 2 },
            state: { locked: false, visible: true, z_index: 4 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: { content: "地籍图", font_family: "'DengXian','Microsoft YaHei',sans-serif", font_size_pt: 10.5, font_weight: "bold", align: "left", color: "#000000", dynamic: false },
          },
          {
            id: api.uid("txt"),
            type: "text",
            page_id: page.id,
            name: "出图单位(竖排)",
            geometry: { x_mm: 8, y_mm: 196, width_mm: 8, height_mm: 60, rotation_deg: 0 },
            anchor: { target_id: mfId, point: "left-bottom", offset_x_mm: 2, offset_y_mm: 0 },
            state: { locked: false, visible: true, z_index: 5 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: { content: "XXX自然资源局", font_family: "'DengXian','Microsoft YaHei',sans-serif", font_size_pt: 8.5, font_weight: "normal", align: "center", valign: "bottom", vertical: true, letter_spacing_mm: 0.6, color: "#000000", dynamic: false },
          },
          {
            id: adjId,
            type: "adjacentTable",
            page_id: page.id,
            name: "政区略图与邻接图表",
            geometry: { x_mm: 335, y_mm: 26, width_mm: 74, height_mm: 56, rotation_deg: 0 },
            anchor: { target_id: mfId, point: "right-top", offset_x_mm: 5, offset_y_mm: 0 },
            state: { locked: false, visible: true, z_index: 6 },
            frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
            props: {
              map_frame_id: mfId,
              title: "政区略图与邻接图表",
              center_sketch: true,
              footer_note: "XX省XX市XX区\n1.XX街道 2.XX街道 3.XX镇",
              grid_border_color: "#000000",
              highlight_color: "#ffffff",
              text_color: "#000000",
              font_size_pt: 6.2,
              custom_cells: true,
              cells: ["I XX G XXXXXX", "I XX G XXXXXX", "I XX G XXXXXX", "I XX G XXXXXX", "", "I XX G XXXXXX", "I XX G XXXXXX", "I XX G XXXXXX", "I XX G XXXXXX"],
            },
          },
          {
            id: api.uid("leg"),
            type: "legend",
            page_id: page.id,
            name: "图例",
            geometry: { x_mm: 335, y_mm: 86, width_mm: 74, height_mm: 168, rotation_deg: 0 },
            anchor: { target_id: adjId, point: "bottom-left", offset_x_mm: 0, offset_y_mm: 4 },
            state: { locked: false, visible: true, z_index: 7 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: {
              map_frame_id: mfId,
              source_mode: "auto",
              title: "图  例",
              title_pos: "top",
              columns: 1,
              font_size_pt: 8.5,
              title_font_size_pt: 11,
              text_color: "#000000",
              swatch_w_mm: 6.5,
              swatch_h_mm: 3.8,
              row_gap_mm: 2.0,
              show_divider: false,
              padding_mm: 0.5,
            },
          },
          {
            id: crsId,
            type: "text",
            page_id: page.id,
            name: "坐标与高程基准",
            geometry: { x_mm: 20, y_mm: 260, width_mm: 56, height_mm: 11, rotation_deg: 0 },
            anchor: { target_id: mfId, point: "bottom-left", offset_x_mm: 0, offset_y_mm: 3.5 },
            state: { locked: false, visible: true, z_index: 8 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: { content: "2000国家大地坐标系\n1985国家高程基准", font_family: "'DengXian','Microsoft YaHei',sans-serif", font_size_pt: 7.5, font_weight: "normal", align: "left", line_height: 1.4, color: "#000000", dynamic: false },
          },
          {
            id: api.uid("txt"),
            type: "text",
            page_id: page.id,
            name: "折角图名与图号",
            geometry: { x_mm: 20, y_mm: 274, width_mm: 46, height_mm: 11, rotation_deg: 0 },
            anchor: { target_id: crsId, point: "bottom-left", offset_x_mm: 0, offset_y_mm: 3 },
            state: { locked: false, visible: true, z_index: 9 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: { content: "X X X X\nI XX G XXXXXX", font_family: "'DengXian','Microsoft YaHei',sans-serif", font_size_pt: 7, font_weight: "normal", align: "left", line_height: 1.45, color: "#000000", dynamic: false },
          },
          {
            id: api.uid("sb"),
            type: "scaleBar",
            page_id: page.id,
            name: "国标B.3直线比例尺",
            geometry: { x_mm: 135, y_mm: 260, width_mm: 80, height_mm: 16, rotation_deg: 0 },
            anchor: { target_id: mfId, point: "bottom-center", offset_x_mm: 0, offset_y_mm: 3.5 },
            state: { locked: false, visible: true, z_index: 10 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: { map_frame_id: mfId, style: "gb_b3_line", segments: 4, unit: "km", ratio_pos: "top", font_size_pt: 7, ratio_font_size_pt: 8, color: "#000000" },
          },
          {
            id: api.uid("txt"),
            type: "text",
            page_id: page.id,
            name: "右下角附注",
            geometry: { x_mm: 238, y_mm: 260, width_mm: 92, height_mm: 9, rotation_deg: 0 },
            anchor: { target_id: mfId, point: "bottom-right", offset_x_mm: 0, offset_y_mm: 3.5 },
            state: { locked: false, visible: true, z_index: 11 },
            frame_style: { background: "transparent", border_color: "transparent", border_width_mm: 0 },
            props: { content: "附注：本样图中的权属界线不代表真实的权属界线。", font_family: "'DengXian','Microsoft YaHei',sans-serif", font_size_pt: 8, font_weight: "normal", align: "right", color: "#000000", dynamic: false },
          },
        ];
      },
    },
      {
        id: "tpl-a4-report",
        name: "A4 通用汇报图",
        desc: "横向 A4 · 双线图廓经纬网 · 标题/图例/比例尺/指北针",
        paper: "A4", orientation: "landscape", width_mm: 297, height_mm: 210,
        buildElements: (api, page, doc) => {
          const mfId = api.uid("mf");
          const center = doc?.center ? [...doc.center] : [32.0537, 118.7735];
          const zoom = Number.isFinite(doc?.zoom) ? doc.zoom : 14;
          const scale = api.scaleFromZoom(zoom, center[0]);
          return [
            {
              id: api.uid("txt"), type: "text", page_id: page.id, name: "主标题",
              geometry: { x_mm: 20, y_mm: 7, width_mm: 257, height_mm: 12, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 5 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { content: "{{layout_name}} 专题成果图", dynamic: true, font_size_pt: 18, font_weight: "bold", align: "center", color: "#0f172a" },
            },
            {
              id: mfId, type: "mapFrame", page_id: page.id, name: "主地图框",
              geometry: { x_mm: 16, y_mm: 25, width_mm: 210, height_mm: 160, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 1 },
              frame_style: { border_color: "#0f172a", border_width_mm: 0.4, background: "#ffffff" },
              props: {
                map_id: doc?.id || null, center, zoom, scale_denominator: scale, bearing: 0, scale_locked: false,
                layer_overrides: {}, view_history: [{ center: [...center], zoom }], view_history_index: 0,
                grid: { enabled: true, type: "graticule", double_frame: true, frame_gap_mm: 2.2, divisions_x: 4, divisions_y: 3, show_labels: true, color: "#0f172a" },
              },
            },
            {
              id: api.uid("leg"), type: "legend", page_id: page.id, name: "图例",
              geometry: { x_mm: 234, y_mm: 25, width_mm: 50, height_mm: 118, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 3 },
              frame_style: { border_color: "#cbd5e1", border_width_mm: 0.3, background: "#ffffff" },
              props: { map_frame_id: mfId, source_mode: "auto", title: "图 例", columns: 1 },
            },
            {
              id: api.uid("na"), type: "northArrow", page_id: page.id, name: "指北针",
              geometry: { x_mm: 249, y_mm: 150, width_mm: 20, height_mm: 24, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 4 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { map_frame_id: mfId, style: "compass", color: "#0f172a" },
            },
            {
              id: api.uid("sb"), type: "scaleBar", page_id: page.id, name: "比例尺",
              geometry: { x_mm: 22, y_mm: 193, width_mm: 68, height_mm: 11, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 4 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { map_frame_id: mfId, style: "alternating", unit: "m" },
            },
            {
              id: api.uid("txt"), type: "text", page_id: page.id, name: "制图信息",
              geometry: { x_mm: 140, y_mm: 194, width_mm: 144, height_mm: 9, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 4 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { content: "坐标系：{{crs}}　比例尺：{{scale}}　日期：{{date}}", dynamic: true, font_size_pt: 8.5, align: "right", color: "#475569" },
            },
          ];
        },
      },
      {
        id: "tpl-a3-cadastral",
        name: "A3 宗地权籍调查图",
        desc: "横向 A3 · 公里网双线图廓 · 3×3 接合表 · 权籍审定栏",
        paper: "A3", orientation: "landscape", width_mm: 420, height_mm: 297,
        buildElements: (api, page, doc) => {
          const mfId = api.uid("mf");
          const center = doc?.center ? [...doc.center] : [32.0537, 118.7735];
          const zoom = Number.isFinite(doc?.zoom) ? doc.zoom : 16;
          const scale = api.scaleFromZoom(zoom, center[0]);
          return [
            {
              id: api.uid("txt"), type: "text", page_id: page.id, name: "宗地图标题",
              geometry: { x_mm: 30, y_mm: 10, width_mm: 360, height_mm: 14, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 5 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { content: "宗 地 图", dynamic: false, font_size_pt: 22, font_weight: "bold", align: "center", color: "#0f172a" },
            },
            {
              id: mfId, type: "mapFrame", page_id: page.id, name: "宗地主图框",
              geometry: { x_mm: 20, y_mm: 28, width_mm: 296, height_mm: 234, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 1 },
              frame_style: { border_color: "#0f172a", border_width_mm: 0.45, background: "#ffffff" },
              props: {
                map_id: doc?.id || null, center, zoom, scale_denominator: scale, bearing: 0, scale_locked: false,
                layer_overrides: {}, view_history: [{ center: [...center], zoom }], view_history_index: 0,
                grid: { enabled: true, type: "kilometer", style: "crosshairs", double_frame: true, frame_gap_mm: 2.5, divisions_x: 5, divisions_y: 4, show_labels: true, color: "#0f172a" },
              },
            },
            {
              id: api.uid("adj"), type: "adjacentTable", page_id: page.id, name: "图幅接合表",
              geometry: { x_mm: 326, y_mm: 28, width_mm: 78, height_mm: 46, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 3 },
              frame_style: { border_color: "#0f172a", border_width_mm: 0.35, background: "#ffffff" },
              props: { map_frame_id: mfId, title: "图幅接合表", highlight_color: "#cbd5e1", text_color: "#0f172a", font_size_pt: 8 },
            },
            {
              id: api.uid("leg"), type: "legend", page_id: page.id, name: "图例",
              geometry: { x_mm: 326, y_mm: 80, width_mm: 78, height_mm: 98, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 3 },
              frame_style: { border_color: "#0f172a", border_width_mm: 0.35, background: "#ffffff" },
              props: { map_frame_id: mfId, source_mode: "auto", title: "图 例", columns: 1 },
            },
            {
              id: api.uid("tbl"), type: "table", page_id: page.id, name: "权籍审定栏",
              geometry: { x_mm: 326, y_mm: 184, width_mm: 78, height_mm: 78, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 3 },
              frame_style: { border_color: "#0f172a", border_width_mm: 0.35, background: "#ffffff" },
              props: {
                has_header: true,
                rows: [
                  ["项目", "内容"],
                  ["宗地代码", ""],
                  ["权利人", ""],
                  ["面积(㎡)", ""],
                  ["制图/审核", ""],
                ],
              },
            },
            {
              id: api.uid("sb"), type: "scaleBar", page_id: page.id, name: "比例尺",
              geometry: { x_mm: 24, y_mm: 274, width_mm: 84, height_mm: 12, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 4 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { map_frame_id: mfId, style: "alternating", unit: "m" },
            },
            {
              id: api.uid("na"), type: "northArrow", page_id: page.id, name: "指北针",
              geometry: { x_mm: 290, y_mm: 34, width_mm: 20, height_mm: 24, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 4 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { map_frame_id: mfId, style: "classic", color: "#0f172a" },
            },
          ];
        },
      },
      {
        id: "tpl-a3-dual-compare",
        name: "双视图对比 + 鹰眼图",
        desc: "横向 A3 · 左右主副图框 + 自动联动鹰眼范围指示器",
        paper: "A3", orientation: "landscape", width_mm: 420, height_mm: 297,
        buildElements: (api, page, doc) => {
          const mf1 = api.uid("mf");
          const mf2 = api.uid("mf");
          const mfOv = api.uid("mf");
          const center = doc?.center ? [...doc.center] : [32.0537, 118.7735];
          const zoom = Number.isFinite(doc?.zoom) ? doc.zoom : 14;
          const ovZoom = Math.max(3, zoom - 3);
          return [
            {
              id: api.uid("txt"), type: "text", page_id: page.id, name: "对比标题",
              geometry: { x_mm: 20, y_mm: 8, width_mm: 380, height_mm: 13, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 5 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { content: "多期空间变化对比分析图", dynamic: false, font_size_pt: 19, font_weight: "bold", align: "center", color: "#0f172a" },
            },
            {
              id: mf1, type: "mapFrame", page_id: page.id, name: "主地图框 (左)",
              geometry: { x_mm: 14, y_mm: 26, width_mm: 192, height_mm: 236, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 1 },
              frame_style: { border_color: "#0f172a", border_width_mm: 0.4, background: "#ffffff" },
              props: { map_id: doc?.id || null, center, zoom, scale_denominator: api.scaleFromZoom(zoom, center[0]), bearing: 0, scale_locked: false, layer_overrides: {}, view_history: [{ center: [...center], zoom }], view_history_index: 0 },
            },
            {
              id: mf2, type: "mapFrame", page_id: page.id, name: "对比地图框 (右)",
              geometry: { x_mm: 214, y_mm: 26, width_mm: 192, height_mm: 162, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 1 },
              frame_style: { border_color: "#0f172a", border_width_mm: 0.4, background: "#ffffff" },
              props: { map_id: doc?.id || null, center, zoom, scale_denominator: api.scaleFromZoom(zoom, center[0]), bearing: 0, scale_locked: false, layer_overrides: {}, view_history: [{ center: [...center], zoom }], view_history_index: 0 },
            },
            {
              id: mfOv, type: "mapFrame", page_id: page.id, name: "区位鹰眼图",
              geometry: { x_mm: 214, y_mm: 194, width_mm: 94, height_mm: 68, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 2 },
              frame_style: { border_color: "#0f6cbd", border_width_mm: 0.45, background: "#ffffff" },
              props: {
                map_id: doc?.id || null, center, zoom: ovZoom, scale_denominator: api.scaleFromZoom(ovZoom, center[0]), bearing: 0, scale_locked: false,
                layer_overrides: {}, view_history: [{ center: [...center], zoom: ovZoom }], view_history_index: 0,
                extent_indicator: { enabled: true, target_frame_id: mf1, stroke_color: "#dc2626", stroke_width: 2, fill_color: "rgba(220,38,38,0.16)" },
              },
            },
            {
              id: api.uid("leg"), type: "legend", page_id: page.id, name: "图例",
              geometry: { x_mm: 314, y_mm: 194, width_mm: 92, height_mm: 68, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 3 },
              frame_style: { border_color: "#cbd5e1", border_width_mm: 0.3, background: "#ffffff" },
              props: { map_frame_id: mf1, source_mode: "auto", title: "图 例", columns: 2 },
            },
            {
              id: api.uid("sb"), type: "scaleBar", page_id: page.id, name: "比例尺",
              geometry: { x_mm: 18, y_mm: 270, width_mm: 72, height_mm: 12, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 4 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { map_frame_id: mf1, style: "alternating", unit: "m" },
            },
          ];
        },
      },
      {
        id: "tpl-a3-dashboard",
        name: "规划统计专题图",
        desc: "横向 A3 · 主地图 + 统计图表 + 密级角标",
        paper: "A3", orientation: "landscape", width_mm: 420, height_mm: 297,
        buildElements: (api, page, doc) => {
          const mfId = api.uid("mf");
          const center = doc?.center ? [...doc.center] : [32.0537, 118.7735];
          const zoom = Number.isFinite(doc?.zoom) ? doc.zoom : 14;
          return [
            {
              id: api.uid("txt"), type: "text", page_id: page.id, name: "专题标题",
              geometry: { x_mm: 20, y_mm: 8, width_mm: 340, height_mm: 14, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 5 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { content: "国土空间规划现状统计专题图", dynamic: false, font_size_pt: 20, font_weight: "bold", align: "left", color: "#0f172a" },
            },
            {
              id: api.uid("wmk"), type: "watermark", page_id: page.id, name: "密级角标",
              geometry: { x_mm: 366, y_mm: 9, width_mm: 40, height_mm: 11, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 6 },
              frame_style: { border_color: "#dc2626", border_width_mm: 0.4, background: "transparent" },
              props: { mode: "badge", text: "内部资料", color: "#dc2626", font_size_pt: 11, opacity: 0.92 },
            },
            {
              id: mfId, type: "mapFrame", page_id: page.id, name: "专题主图框",
              geometry: { x_mm: 16, y_mm: 26, width_mm: 280, height_mm: 240, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 1 },
              frame_style: { border_color: "#0f172a", border_width_mm: 0.4, background: "#ffffff" },
              props: {
                map_id: doc?.id || null, center, zoom, scale_denominator: api.scaleFromZoom(zoom, center[0]), bearing: 0, scale_locked: false,
                layer_overrides: {}, view_history: [{ center: [...center], zoom }], view_history_index: 0,
                grid: { enabled: true, type: "graticule", double_frame: true, frame_gap_mm: 2.2, divisions_x: 4, divisions_y: 3, show_labels: true, color: "#0f172a" },
              },
            },
            {
              id: api.uid("cht"), type: "chart", page_id: page.id, name: "面积占比图",
              geometry: { x_mm: 304, y_mm: 26, width_mm: 102, height_mm: 78, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 3 },
              frame_style: { border_color: "#cbd5e1", border_width_mm: 0.3, background: "#ffffff" },
              props: {
                map_frame_id: mfId, chart_type: "bar", title: "地类面积统计", unit: "公顷", show_values: true,
                items: [{ label: "耕地", value: 45 }, { label: "林地", value: 32 }, { label: "建设", value: 21 }, { label: "水域", value: 11 }],
              },
            },
            {
              id: api.uid("leg"), type: "legend", page_id: page.id, name: "图例",
              geometry: { x_mm: 304, y_mm: 110, width_mm: 102, height_mm: 156, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 3 },
              frame_style: { border_color: "#cbd5e1", border_width_mm: 0.3, background: "#ffffff" },
              props: { map_frame_id: mfId, source_mode: "auto", title: "图 例", columns: 1 },
            },
            {
              id: api.uid("sb"), type: "scaleBar", page_id: page.id, name: "比例尺",
              geometry: { x_mm: 22, y_mm: 274, width_mm: 76, height_mm: 12, rotation_deg: 0 },
              state: { locked: false, visible: true, z_index: 4 },
              frame_style: { border_color: "transparent", border_width_mm: 0, background: "transparent" },
              props: { map_frame_id: mfId, style: "alternating", unit: "m" },
            },
          ];
        },
      },
    ];
  }

  function loadUserTemplates() {
    try {
      const raw = localStorage.getItem(TEMPLATE_STORAGE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveUserTemplates(list) {
    try { localStorage.setItem(TEMPLATE_STORAGE_KEY, JSON.stringify(list)); } catch (_) {}
  }

  function applyTemplateToActivePage(tpl) {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const page = getActivePage(layout);
    const prevPageSnap = api.clone(page);
    const prevPageEls = api.clone(layout.elements.filter((e) => e.page_id === page.id));
    const prevMf = prevPageEls.find((e) => e.type === "mapFrame") || layout.elements.find((e) => e.type === "mapFrame") || null;
    const activeDoc = (prevMf?.props?.map_id ? window.GWDocuments?.getDocument?.(prevMf.props.map_id) : null)
      || window.GWDocuments?.getDocument?.();
    const prevSel = [...(layout.selectedIds || [])];

    let nextEls;
    if (typeof tpl.buildElements === "function") {
      nextEls = tpl.buildElements(api, page, activeDoc, prevMf);
    } else {
      const idMap = new Map();
      const rawEls = api.clone(tpl.elements || []);
      rawEls.forEach((e) => {
        const nid = api.uid(e.type.slice(0, 3));
        idMap.set(e.id, nid);
        e.id = nid;
        e.page_id = page.id;
        if (e.type === "mapFrame") {
          e.props = e.props || {};
          const nomScale = Number(e.props.scale_denominator) > 0 ? Number(e.props.scale_denominator) : 10000;
          const mv = resolveTemplateMapView(api, activeDoc, prevMf, { w: e.geometry?.width_mm || 294, h: e.geometry?.height_mm || 214 }, nomScale);
          e.props.map_id = mv.map_id;
          e.props.center = mv.center;
          if (e.props.scale_locked && Number(e.props.scale_denominator) > 0 && api.zoomFromScale) {
            e.props.zoom = api.zoomFromScale(Number(e.props.scale_denominator), mv.center[0]);
          } else {
            e.props.zoom = mv.zoom;
            e.props.scale_denominator = mv.scale_denominator;
          }
          e.props.view_history = [{ center: [...e.props.center], zoom: e.props.zoom }];
          e.props.view_history_index = 0;
        }
      });
      rawEls.forEach((e) => {
        if (e.props?.map_frame_id && idMap.has(e.props.map_frame_id)) e.props.map_frame_id = idMap.get(e.props.map_frame_id);
        if (e.props?.extent_indicator?.target_frame_id && idMap.has(e.props.extent_indicator.target_frame_id)) {
          e.props.extent_indicator.target_frame_id = idMap.get(e.props.extent_indicator.target_frame_id);
        }
        if (e.anchor?.target_id && idMap.has(e.anchor.target_id)) {
          e.anchor.target_id = idMap.get(e.anchor.target_id);
        }
      });
      nextEls = rawEls;
    }

    api.executeCommand(layout, {
      label: `套用模板：${tpl.name}`,
      doFn: () => {
        page.paper = tpl.paper || page.paper;
        page.orientation = tpl.orientation || page.orientation;
        page.width_mm = Number(tpl.width_mm || page.width_mm);
        page.height_mm = Number(tpl.height_mm || page.height_mm);
        layout.elements = layout.elements.filter((e) => e.page_id !== page.id).concat(api.clone(nextEls));
        api.syncAnchoredElements?.(layout);
        layout.selectedIds = [];
      },
      undoFn: () => {
        Object.assign(page, api.clone(prevPageSnap));
        layout.elements = layout.elements.filter((e) => e.page_id !== page.id).concat(api.clone(prevPageEls));
        layout.selectedIds = prevSel;
      },
    });
    setTimeout(() => {
      api.syncAllMapFramesAndSurrounds?.();
      api.fitLayout?.();
    }, 60);
    api.toast?.(`已套用模板「${tpl.name}」，已保留当前地图数据与动态图例联动（可 Ctrl+Z 撤销）`);
  }

  function exportCurrentAsZlay() {
    const api = L();
    const layout = api?.requireActiveLayout?.();
    if (!layout) return;
    const page = getActivePage(layout);
    const tpl = {
      schema: "zlay-v1",
      name: `${layout.name}-${page.name}`,
      savedAt: new Date().toISOString(),
      paper: page.paper,
      orientation: page.orientation,
      width_mm: page.width_mm,
      height_mm: page.height_mm,
      background: page.background || "#ffffff",
      elements: api.clone(layout.elements.filter((e) => e.page_id === page.id)),
    };
    const text = JSON.stringify(tpl, null, 2);
    if (typeof window.GWDownloader?.download === "function") {
      void window.GWDownloader.download({ name: `${tpl.name}.zlay`, content: text, mime: "application/json;charset=utf-8", title: "导出布局模板" });
    } else {
      const blob = new Blob([text], { type: "application/json;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${tpl.name}.zlay`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
    api.toast?.(`已导出模板文件 ${tpl.name}.zlay`);
  }

  async function importZlayFile(onDone, presetPath) {
    try {
      const picked = await window.GWUI?.pickLocalFile?.({
        title: "导入布局模板 (.zlay / .json)",
        allowedExtensions: [".zlay", ".json"],
        as: "text",
        presetPath,
      });
      if (!picked?.text) return;
      const obj = JSON.parse(String(picked.text));
      if (!Array.isArray(obj.elements)) throw new Error("无效的 .zlay 模板文件");
      const list = loadUserTemplates();
      const item = {
        id: "usr-" + Date.now(),
        name: obj.name || String(picked.name || "导入模板").replace(/\.(zlay|json)$/i, ""),
        desc: `${obj.paper || "自定义"} · ${obj.width_mm || 297}×${obj.height_mm || 210}mm · ${obj.elements.length} 元素`,
        paper: obj.paper || "A4",
        orientation: obj.orientation || "landscape",
        width_mm: obj.width_mm || 297,
        height_mm: obj.height_mm || 210,
        elements: obj.elements,
      };
      list.unshift(item);
      saveUserTemplates(list);
      applyTemplateToActivePage(item);
      onDone?.();
    } catch (err) {
      L()?.toast?.("模板导入失败：" + String(err?.message || err), true);
    }
  }

  function renderTemplatesPanel() {
    const host = document.getElementById("inspector-body");
    const api = L();
    if (!host) return;
    const wrap = document.createElement("div");
    wrap.className = "gw-rdock-form";

    const actionCard = document.createElement("div");
    actionCard.className = "gw-insp-card";
    actionCard.innerHTML = `
      <div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">布局模板库 (.zlay)</span></div>
      <div class="gw-pro-tpl-ops">
        <button type="button" class="is-primary" data-tpl-op="save">存为模板</button>
        <button type="button" data-tpl-op="export">导出 .zlay</button>
        <button type="button" data-tpl-op="import">导入 .zlay</button>
      </div>
    `;
    actionCard.querySelector('[data-tpl-op="save"]').addEventListener("click", async () => {
      const layout = api?.requireActiveLayout?.();
      if (!layout) return;
      const page = getActivePage(layout);
      const name = await window.GWUI?.promptText?.({ title: "存为模板", message: "输入模板名称：", defaultValue: `${layout.name} 模板` });
      if (!name || !name.trim()) return;
      const els = api.clone(layout.elements.filter((e) => e.page_id === page.id));
      const list = loadUserTemplates();
      list.unshift({
        id: "usr-" + Date.now(),
        name: name.trim(),
        desc: `${page.paper} · ${page.width_mm}×${page.height_mm}mm · ${els.length} 元素`,
        paper: page.paper,
        orientation: page.orientation,
        width_mm: page.width_mm,
        height_mm: page.height_mm,
        elements: els,
      });
      saveUserTemplates(list);
      api.toast?.(`已保存模板「${name.trim()}」`);
      renderTemplatesPanel();
    });
    actionCard.querySelector('[data-tpl-op="export"]').addEventListener("click", exportCurrentAsZlay);
    actionCard.querySelector('[data-tpl-op="import"]').addEventListener("click", () => importZlayFile(renderTemplatesPanel));

    const builtinCard = document.createElement("div");
    builtinCard.className = "gw-insp-card";
    builtinCard.innerHTML = `<div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">行业标准内置模板</span></div>`;
    getBuiltInTemplates().forEach((tpl) => {
      const item = document.createElement("div");
      item.className = "gw-pro-tpl-item";
      item.innerHTML = `<div class="gw-pro-tpl-info"><b>${escHtml(tpl.name)}</b><span>${escHtml(tpl.desc)}</span></div><button type="button">套用</button>`;
      item.querySelector("button").addEventListener("click", () => applyTemplateToActivePage(tpl));
      builtinCard.appendChild(item);
    });

    const userList = loadUserTemplates();
    const userCard = document.createElement("div");
    userCard.className = "gw-insp-card";
    userCard.innerHTML = `<div class="gw-insp-card-hd"><span class="gw-insp-card-hd-title">我的自定义模板</span><span class="gw-insp-pill">${userList.length}</span></div>`;
    if (!userList.length) {
      userCard.innerHTML += `<div class="gw-insp-hint">暂无自定义模板，可点击上方“存为模板”或导入 .zlay。</div>`;
    } else {
      userList.forEach((tpl) => {
        const item = document.createElement("div");
        item.className = "gw-pro-tpl-item";
        item.innerHTML = `
          <div class="gw-pro-tpl-info"><b>${escHtml(tpl.name)}</b><span>${escHtml(tpl.desc)}</span></div>
          <div style="display:flex;gap:4px;">
            <button type="button" data-u="apply">套用</button>
            <button type="button" data-u="del" data-gw-tip-desc="删除">✕</button>
          </div>
        `;
        item.querySelector('[data-u="apply"]').addEventListener("click", () => applyTemplateToActivePage(tpl));
        item.querySelector('[data-u="del"]').addEventListener("click", () => {
          saveUserTemplates(loadUserTemplates().filter((x) => x.id !== tpl.id));
          renderTemplatesPanel();
        });
        userCard.appendChild(item);
      });
    }

    wrap.append(actionCard, builtinCard, userCard);
    host.replaceChildren(wrap);
  }

  function registerProPanels() {
    if (!window.GWRightDock?.register) return false;
    window.GWRightDock.register({
      id: OUTLINE_PANEL_ID,
      title: "元素大纲",
      desc: "查看、搜索、排序、锁定与显隐当前布局页的全部元素",
      onRender: renderOutlinePanel,
    });
    window.GWRightDock.register({
      id: TEMPLATE_PANEL_ID,
      title: "布局模板库",
      desc: "一键套用行业标准制图模板，或保存/导入 .zlay 模板文件",
      onRender: renderTemplatesPanel,
    });
    return true;
  }

  function openOutlinePanel() {
    if (!L()?.requireActiveLayout?.()) return;
    registerProPanels();
    window.GWRightDock?.openPanel?.(OUTLINE_PANEL_ID);
  }

  function openTemplatesPanel() {
    if (!L()?.requireActiveLayout?.()) return;
    registerProPanels();
    window.GWRightDock?.openPanel?.(TEMPLATE_PANEL_ID);
  }

  function refreshOutlineIfOpen() {
    if (window.GWRightDock?.isPanelVisible?.(OUTLINE_PANEL_ID)) {
      renderOutlinePanel();
    }
  }

  document.addEventListener("gw:layout-state-changed", refreshOutlineIfOpen);
  document.addEventListener("gw:layouts-changed", refreshOutlineIfOpen);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", registerProPanels, { once: true });
  } else {
    registerProPanels();
  }

  window.GWLayoutPro = Object.freeze({
    openOutlinePanel,
    refreshOutlineIfOpen,
    openTemplatesPanel,
    addAdjacentTable,
    addChartElement,
    addWatermarkElement,
    addAnnotationElement,
    renderProElement,
    buildProElementSvg,
    renderProProperties,
    buildAdjacentMatrix,
    exportCurrentAsZlay,
    getBuiltInTemplates,
    applyTemplateToActivePage,
  });
})();
