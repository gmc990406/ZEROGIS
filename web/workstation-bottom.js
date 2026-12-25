/* GeoWorkspace v0.3: the result dock does not exist until expressly invoked.
   Closing removes the entire DOM, including the filter, tabs and data table.
*/
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const getGIS = () => window.GeoWorkspace;
  let panel = null;
  let start = null;
  let initialHeight = null;

  function fitMap() {
    requestAnimationFrame(() => {
      getGIS()?.state?.map?.invalidateSize({pan:false});
    });
  }

  function createPanel() {
    const el = document.createElement("section");
    el.id = "bottom-dock";
    el.className = "bottom-dock dynamic-results-dock";
    el.setAttribute("aria-label", "当前打开的 GIS 结果面板");
    el.innerHTML = [
      '<div class="result-resize-grip" id="result-resize-grip" data-gw-tip-desc="拖动调整结果面板高度"></div>',
      '<div class="bottom-tabs">',
      '<button type="button" data-bottom="attributes" data-gw-tip-desc="当前图层属性表"><i data-icon="table-2"></i> 属性表 <span id="attribute-count">0</span></button>',
      '',
      '<div class="bottom-spacer"></div>',
      '<button type="button" class="result-close" id="bottom-close" aria-label="关闭并移除结果面板" data-gw-tip-desc="关闭结果面板"><i data-icon="x"></i> 关闭</button>',
      '</div>',
      '<div class="bottom-body" id="bottom-body">',
      '<div class="table-toolbar" id="result-table-toolbar">',
      '<div id="table-context">未选择图层</div>',
      '<input id="table-filter" placeholder="筛选当前图层属性..." aria-label="筛选属性"/>',
      '',
      '</div>',
      '<div id="bottom-panel-body"></div>',
      '</div>'
    ].join("");
    el.querySelectorAll('i[data-icon]').forEach(i => {
      // Only fixed, trusted icon declarations; avoid duplicating app-wide sprite definitions.
      i.innerHTML = i.dataset.icon === "x"
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 5 19 19M19 5 5 19"/></svg>'
        : i.dataset.icon === "table-2"
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m12 2 9 5v5c0 5-3 8-9 10-6-2-9-5-9-10V7z"/><path d="m7 12 4 3 6-6"/></svg>';
    });
    el.querySelectorAll("[data-bottom]").forEach(b => {
      b.addEventListener("click", () => open(b.dataset.bottom));
    });
    el.querySelector("#bottom-close").addEventListener("click", close);
    el.querySelector("#table-filter").addEventListener("input", () => getGIS()?.renderBottom());
    el.querySelector("#bottom-panel-body").addEventListener("click", e => {
      const tr = e.target.closest("tr[data-feature]");
      if (!tr)return;
      const state = getGIS()?.state;
      const layer = window.GWAttributeTable?.activeLayer?.() || state?.layer;
      const feat = layer?.features?.find(f => String(f.id) === tr.dataset.feature);
      if (layer && feat) {
        getGIS().select(layer, feat);
        // Selecting a feature does not automatically close the attribute dock.
      }
    });

    const grip = el.querySelector("#result-resize-grip");
    grip.addEventListener("pointerdown", e => {
      if (e.button !== 0)return;
      e.preventDefault();
      start=e.clientY;
      initialHeight=el.getBoundingClientRect().height;
      grip.setPointerCapture(e.pointerId);
      grip.classList.add("dragging");
    });
    grip.addEventListener("pointermove", e => {
      if (start===null)return;
      const available=Math.max(200,document.querySelector(".center-work").clientHeight - 140);
      const nextHeight=Math.max(135,Math.min(available,initialHeight + start-e.clientY));
      el.style.height=nextHeight+"px";
      fitMap();
    });
    const end=()=>{start=null;grip.classList.remove("dragging");};
    grip.addEventListener("pointerup",end);
    grip.addEventListener("pointercancel",end);
    return el;
  }

  function open(kind="attributes") {
    kind="attributes";
    if (!panel) {
      panel = createPanel();
      // Only after invocation: DOM node is inserted. There is no idle/zero-height dock.
      document.querySelector(".center-work").appendChild(panel);
    }
    const g = getGIS();
    if(g?.state)g.state.bottomTab=kind;
    panel.querySelectorAll("[data-bottom]").forEach(b => {
      const active=b.dataset.bottom===kind;
      b.classList.toggle("active",active);
      b.setAttribute("aria-selected",String(active));
    });
    panel.querySelector("#result-table-toolbar").hidden=kind!=="attributes";
    g?.renderBottom?.();
    window.GWInteraction?.panel("data",kind==="attributes");
    window.GWInteraction?.panel("qualityTab",kind==="quality");
    window.GWInteraction?.panel("bottom",true);
    fitMap();
  }

  function close() {
    if (!panel)return;
    window.GWUI?.closeContextMenu?.();
    window.GWAttributeTable?.saveCurrentView?.();
     window.GWAttributeTable?.cancel?.();
    const old=panel;
    panel=null;
    start=null;
    old.remove();
    for(const cmd of ["data","qualityTab","bottom"])window.GWInteraction?.panel(cmd,false);
    fitMap();
  }
  function toggleExpanded(){
    if(!panel)return false;
    const expanded=panel.classList.toggle("gw-attr-dock-expanded");
    fitMap();
    return expanded;
  }

  let lastDialogClosedAt = 0;
  document.addEventListener("gw:dialog-closed", () => { lastDialogClosedAt = Date.now(); });

  document.addEventListener("keydown",e=>{
    if(e.key!=="Escape" || e.defaultPrevented || !panel) return;
    if(Date.now()-lastDialogClosedAt<150) return;
    if(document.querySelector('#modal-scrim:not([hidden]),#command-scrim:not([hidden]),.gw-backdrop:not([hidden]),.gwx-backdrop:not([hidden]),.gw-symwb-backdrop:not([hidden]),.gw-layout-dialog-backdrop:not([hidden]),.zg-path-picker-backdrop:not([hidden]),.gw-crs-backdrop:not([hidden]),[role="dialog"]:not([hidden]),.gw-context-menu,.gw-dropdown-menu:not([hidden]),.b3-more-menu:not([hidden]),#b3-table-menu:not([hidden])')) return;
    const active=document.activeElement;
    if(active && (active.tagName==="INPUT" || active.tagName==="TEXTAREA" || active.tagName==="SELECT" || active.isContentEditable)) return;
    close();
  });

  window.GeoWorkspaceBottom={
    open,close,toggleExpanded,get isOpen(){return Boolean(panel?.isConnected);},
    get mode(){return getGIS()?.state?.bottomTab||"attributes";}
  };
})();
