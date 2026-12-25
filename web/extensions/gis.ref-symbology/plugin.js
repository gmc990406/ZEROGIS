(async () => {
  const path = "/extensions/gis.ref-symbology/manifest.json";
  const r = await fetch(path, { credentials: "same-origin" });
  if (!r.ok) throw Error("Ribbon manifest unavailable: " + path);

  const getActiveLayer = () => {
    const st = window.GeoWorkspace?.state;
    const layers = Array.isArray(st?.layers) ? st.layers : [];
    if (!layers.length) return null;
    if (st.layer && typeof st.layer === "object" && layers.includes(st.layer)) {
      return st.layer;
    }
    if (st.activeLayerId) {
      const hit = layers.find((l) => l.id === st.activeLayerId);
      if (hit) return hit;
    }
    return layers.find((l) => l.visible !== false && l.layerType !== "raster" && (l.featureCount || l.count || l.features?.length || 0) > 0)
      || layers.find((l) => l.visible !== false && l.layerType !== "raster")
      || layers[0];
  };

  const runWB = (fn) => () => {
    if (!window.GWSymbolWorkbench) {
      window.GeoWorkspace?.toast?.("符号库工作台尚未就绪，请刷新重试", true);
      return;
    }
    fn(window.GWSymbolWorkbench);
  };

  const openLayerStyle = (mode) => () => {
    const layer = getActiveLayer();
    if (!layer) {
      window.GeoWorkspace?.toast?.("请先加载矢量图层再配置图层符号", true);
      return;
    }
    if (window.GWStyle07?.open) {
      window.GWStyle07.open({ pane: "layer", mode, layerId: layer.id });
    } else if (window.GWLayerProperties?.open) {
      window.GWLayerProperties.open(layer, { tab: "symbology" });
    } else {
      window.GeoWorkspace?.toast?.("图层符号配置模块尚未就绪", true);
    }
  };

  const activateTool = (tool) => {
    if (window.GWUI?.invoke) return window.GWUI.invoke(tool);
    if (window.GWInteraction?.setTool) return window.GWInteraction.setTool(tool);
    return window.GWSystem?.route?.(tool);
  };

  const featureAnchor = (geom) => {
    if (!geom) return null;
    const t = geom.type;
    const c = geom.coordinates;
    if (!c) return null;
    if (t === "Point" && c.length >= 2) return [Number(c[0]), Number(c[1])];
    if (t === "MultiPoint" && c[0]?.length >= 2) return [Number(c[0][0]), Number(c[0][1])];
    if (t === "LineString" && c.length) {
      const mid = c[Math.floor(c.length / 2)];
      return [Number(mid[0]), Number(mid[1])];
    }
    if (t === "MultiLineString" && c[0]?.length) {
      const line = c[0];
      const mid = line[Math.floor(line.length / 2)];
      return [Number(mid[0]), Number(mid[1])];
    }
    const ring = t === "Polygon" ? c[0] : t === "MultiPolygon" ? c[0]?.[0] : null;
    if (Array.isArray(ring) && ring.length) {
      let sx = 0, sy = 0, n = 0;
      for (const pt of ring) {
        if (Array.isArray(pt) && pt.length >= 2) { sx += Number(pt[0]); sy += Number(pt[1]); n++; }
      }
      if (n > 0) return [sx / n, sy / n];
    }
    return null;
  };

  const createAnnotationFeatureLayer = (name, features, baseLabelCfg = {}) => {
    const st = window.GeoWorkspace?.state;
    if (!st || !st.map) {
      window.GeoWorkspace?.toast?.("请先激活地图视图", true);
      return null;
    }
    const id = "anno-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 5);
    const labelCfg = {
      enabled: true,
      field: "TEXT_STRING",
      fontFamily: baseLabelCfg.fontFamily || "Microsoft YaHei",
      fontSize: Number(baseLabelCfg.fontSize || 12),
      color: baseLabelCfg.color || "#0f172a",
      haloColor: baseLabelCfg.haloColor || "#ffffff",
      haloWidth: Number(baseLabelCfg.haloWidth ?? 2),
      minZoom: 0,
      maxZoom: 22,
      priority: 9,
    };
    const annoLayer = {
      id,
      name,
      kind: "point",
      isAnnotationLayer: true,
      annotationSchema: "zerogis.annotation.v1",
      visible: true,
      color: labelCfg.color,
      opacity: 0.15,
      radius: 2.2,
      weight: 1,
      features,
      fields: ["TEXT_STRING", "FONT_NAME", "FONT_SIZE", "COLOR", "HALO_COLOR", "ANGLE", "REF_SCALE", "SRC_LAYER"],
      labeling: window.GWLabels07?.normalize ? window.GWLabels07.normalize(labelCfg) : labelCfg,
    };
    st.layers.unshift(annoLayer);
    window.GeoWorkspace.attach(annoLayer);
    window.GeoWorkspace.activate(annoLayer);
    window.GWProject?.noteEdit?.();
    window.GeoWorkspace.refresh();
    window.GWLabels07?.schedule?.();
    return annoLayer;
  };

  const convertLabelsToAnnotation = () => {
    const layer = getActiveLayer();
    if (!layer) {
      window.GeoWorkspace?.toast?.("请先加载矢量图层再执行「转注记层」", true);
      return;
    }
    if (layer.isAnnotationLayer) {
      window.GeoWorkspace?.toast?.("当前图层已是注记要素层");
      return;
    }
    const feats = Array.isArray(layer.features) ? layer.features : [];
    if (!feats.length) {
      window.GeoWorkspace?.toast?.("当前大要素原生瓦片图层请先框选/筛选要素，或点击「新建注记层」手动创建注记要素", true);
      return;
    }
    const curLabel = layer.labeling || {};
    const sampleProps = feats[0]?.properties || {};
    const propKeys = Object.keys(sampleProps);
    const labelField = curLabel.field
      || propKeys.find((k) => /name|mc|dlmc|zddm|bh|ysdm|label|text|名称|编号/i.test(k))
      || propKeys[0]
      || "";
    const cap = 500;
    const slice = feats.slice(0, cap);
    const annoFeats = [];
    for (let i = 0; i < slice.length; i++) {
      const f = slice[i];
      const anchor = featureAnchor(f.geometry);
      if (!anchor) continue;
      const rawText = labelField ? f.properties?.[labelField] : "";
      const txt = String(rawText ?? (f.id ?? (i + 1))).trim();
      if (!txt) continue;
      annoFeats.push({
        type: "Feature",
        id: `zj-${i + 1}`,
        geometry: { type: "Point", coordinates: anchor },
        properties: {
          TEXT_STRING: txt,
          FONT_NAME: curLabel.fontFamily || "Microsoft YaHei",
          FONT_SIZE: Number(curLabel.fontSize || 12),
          COLOR: curLabel.color || "#0f172a",
          HALO_COLOR: curLabel.haloColor || "#ffffff",
          ANGLE: Number(curLabel.rotation || 0),
          REF_SCALE: 1000,
          SRC_LAYER: layer.name || layer.id,
        },
      });
    }
    if (!annoFeats.length) {
      window.GeoWorkspace?.toast?.("未提取到有效标注文本，请先检查图层属性字段", true);
      return;
    }
    const created = createAnnotationFeatureLayer(`${layer.name || "图层"}_注记`, annoFeats, curLabel);
    if (created) {
      window.GeoWorkspace?.toast?.(`已生成注记要素层「${created.name}」（${annoFeats.length} 条注记要素）`);
    }
  };

  const createEmptyAnnotationLayer = () => {
    const st = window.GeoWorkspace?.state;
    const center = st?.map?.getCenter?.();
    const lng = center ? Number(center.lng) : 118.7735;
    const lat = center ? Number(center.lat) : 32.0537;
    const sampleFeat = [{
      type: "Feature",
      id: "zj-1",
      geometry: { type: "Point", coordinates: [lng, lat] },
      properties: {
        TEXT_STRING: "新建注记文本",
        FONT_NAME: "Microsoft YaHei",
        FONT_SIZE: 13,
        COLOR: "#0f172a",
        HALO_COLOR: "#ffffff",
        ANGLE: 0,
        REF_SCALE: 1000,
        SRC_LAYER: "手工注记",
      },
    }];
    const seq = (st?.layers || []).filter((l) => l.isAnnotationLayer).length + 1;
    const created = createAnnotationFeatureLayer(`注记图层_${seq}`, sampleFeat, { fontSize: 13 });
    if (created) {
      window.GeoWorkspace?.toast?.(`已新建注记要素层「${created.name}」（可在属性表与编辑模块中直接维护）`);
    }
  };

  const openAnnotationAttributes = () => {
    const st = window.GeoWorkspace?.state;
    const layers = Array.isArray(st?.layers) ? st.layers : [];
    const active = getActiveLayer();
    const anno = (active?.isAnnotationLayer ? active : layers.find((l) => l.isAnnotationLayer)) || active;
    if (!anno) {
      window.GeoWorkspace?.toast?.("当前暂无注记图层，请先点击「转注记层」或「新建注记层」", true);
      return;
    }
    window.GeoWorkspace?.activate?.(anno);
    if (window.GeoWorkspaceBottom?.open) {
      window.GeoWorkspaceBottom.open("attributes");
    } else if (window.GeoWorkspace?.bottomTab) {
      window.GeoWorkspace.bottomTab("attributes");
    }
  };

  const handlers = {
    "gis.ref-symbology.g1-a1": runWB((W) => W.open({ tab: "symbols" })),
    "gis.ref-symbology.g1-a2": runWB((W) => W.openImportStyle()),
    "gis.ref-symbology.g1-a3": runWB((W) => W.open({ tab: "fonts" })),
    "gis.ref-symbology.g1-a4": runWB((W) => W.exportZStyle()),
    "gis.ref-symbology.g2-a1": openLayerStyle("single"),
    "gis.ref-symbology.g2-a2": openLayerStyle("unique"),
    "gis.ref-symbology.g2-a3": openLayerStyle("graduated"),
    "gis.ref-symbology.g2-a4": runWB((W) => W.open({ tab: "rules" })),
    "gis.ref-symbology.g2-a5": runWB((W) => W.openAutoSymbology()),
    "gis.ref-symbology.g3-a1": () => {
      const layer = getActiveLayer();
      if (!layer) {
        window.GeoWorkspace?.toast?.("请先加载矢量图层以配置标注", true);
        return;
      }
      if (window.GWLayerProperties?.open) {
        window.GWLayerProperties.open(layer, { tab: "labels" });
      } else if (window.GWStyle07?.open) {
        window.GWStyle07.open({ pane: "layer", layerId: layer.id });
      } else {
        window.GeoWorkspace?.toast?.("图层标注面板尚未就绪", true);
      }
    },
    "gis.ref-symbology.g3-a2": runWB((W) => W.open({ tab: "symbols", type: "text" })),
    "gis.ref-symbology.g3-a3": () => {
      const layer = getActiveLayer();
      if (!layer) {
        window.GeoWorkspace?.toast?.("请先加载矢量图层再切换标注", true);
        return;
      }
      const cur = layer.labeling && window.GWLabels07?.normalize
        ? window.GWLabels07.normalize(layer.labeling)
        : (layer.labeling || { enabled: false });
      const nextEnabled = !cur.enabled;
      const fields = Array.isArray(layer.fields) ? layer.fields : [];
      const fallbackField = cur.field || (fields.find((f) => /name|mc|dlmc|ysdm|zddm|bh/i.test(String(f.name || f)))?.name) || (fields[0]?.name || fields[0] || "NAME");
      const nextCfg = { ...cur, enabled: nextEnabled, field: String(fallbackField) };
      layer.labeling = window.GWLabels07?.normalize ? window.GWLabels07.normalize(nextCfg) : nextCfg;
      window.GWLabels07?.schedule?.();
      window.GeoWorkspace?.refresh?.();
      window.GeoWorkspace?.toast?.((nextEnabled ? "已开启" : "已关闭") + "图层「" + (layer.name || "未命名") + "」标注");
    },
    "gis.ref-symbology.g4-a1": convertLabelsToAnnotation,
    "gis.ref-symbology.g4-a2": createEmptyAnnotationLayer,
    "gis.ref-symbology.g4-a3": openAnnotationAttributes,
    "gis.ref-symbology.g4-a4": () => activateTool("marker"),
  };
  window.GWReferenceRibbon.install(await r.json(), handlers);
})().catch((e) => {
  window.GWDiagnostics?.emit("web.ui", "ERROR", "UI_EXTENSION_LOAD_FAILED", String(e.message || e));
  window.GeoWorkspace?.toast?.("符号与注记页签加载失败：" + String(e.message || e), true);
});
