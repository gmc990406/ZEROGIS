"""ZEROGIS B3 release/source contract checks.

The interactive AND/single-active-popover behavior is also validated in a real browser
against the actual JavaScript files, using a ZERO-Data-only fixture.
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
RELEASE = ROOT / "release" / "web"


def read(name, root=WEB):
    return (root / name).read_text(encoding="utf-8")


def test_release_web_b3_files_match_sources():
    for name in ("attribute-table-v10.js", "attribute-table-v10.css", "index.html", "gw-b3-attribute.js",
                 "gw-b3-attribute.css", "workstation-v02.js", "editor-workspace-v1.js",
                 "gw-table-relations.js", "gw-table-tools.js", "gw-table-tools.css"):
        assert (WEB / name).read_text(encoding="utf-8") == (RELEASE / name).read_text(encoding="utf-8"), name
    for py_name in ("attribute_table_ops.py", "edit_sessions.py", "task_runtime.py", "main.py"):
        assert (ROOT / "server" / py_name).read_text(encoding="utf-8") == (ROOT / "release" / "server" / py_name).read_text(encoding="utf-8"), py_name


def test_loader_order_preserves_existing_table_before_b3():
    html = read("index.html")
    order = ['attribute-table-v10.js', 'workstation-bottom.js', 'gw-b3-attribute.js',
             'gw-table-relations.js', 'gw-table-tools.js']
    offsets = [re.search(r'/' + re.escape(filename) + r'(?:\?[^"]+)?" defer', html).start() for filename in order]
    assert offsets == sorted(offsets)
    assert html.count('gw-b3-attribute.js') == 1
    assert html.count('gw-b3-attribute.css') == 1
    assert html.count('gw-table-relations.js') == 1
    assert html.count('gw-table-tools.js') == 1
    assert html.count('gw-table-tools.css') == 1


def test_multiple_tables_keep_views_per_document_and_source():
    js = read("attribute-table-v10.js")
    assert "openByDoc:new Map()" in js
    assert "activeByDoc:new Map()" in js
    assert "views:new Map()" in js
    assert 'const tableKey=(doc,layer)=>doc+"|"+layer' in js
    assert "state.views.set(tableKey(state.doc,state.layer)" in js
    assert "openLayer,closeLayer,listOpen,available" in js
    assert "cancelRemote();" in js
    assert "saveCurrentView:saveView" in js
    assert "window.GWAttributeTable?.saveCurrentView?.()" in read("workstation-bottom.js")
    assert 'return state.doc+"::"+layer.id+"::"+col' in js


def test_current_table_does_not_change_map_layer():
    js = read("attribute-table-v10.js")
    assert "state.activeByDoc.set(doc,layer.id)" in js
    assert "state.layer=id" in js
    assert re.search(r'function render\(hostId=.*?const layer=layerForTable\(\)', js, re.S)
    b3 = read("gw-b3-attribute.js")
    assert "a().openLayer(l)" in b3
    assert "g().activate(" not in b3
    assert "state.map" not in b3


def test_both_panels_have_single_category_and_live_search_and():
    js = read("gw-b3-attribute.js")
    assert 'types=["changes","operations"]' in js
    assert "data-category=" in js
    assert "data-query=" in js
    assert 'opt.category===x.category' in js
    assert '(!q||[' in js
    assert "floats.addEventListener(\"input\"" in js
    assert "data-search-button" not in js
    assert "queryButton" not in js


def test_table_scoped_audit_requires_real_identity_and_does_not_fake_events():
    js = read("gw-b3-attribute.js")
    assert "item?.documentId" in js and "item?.sourceId" in js
    assert "item.tableId||item.layerId" in js
    assert "events=new Map()" in js
    assert "recordChange:e=>add" in js
    assert "recordOperation:e=>add" in js
    assert "暂无真实编辑事件" in js
    assert "localStorage" not in js


def test_small_floats_above_single_toolbar_and_standalone_widgets():
    css = read("gw-b3-attribute.css")
    assert "bottom:100%" in css
    assert ".b3-floats" in css
    assert ".b3-table-menu" in css
    assert 'display:none!important' in css
    assert ':root[data-gw-theme="light"]' in css
    shell = read("workstation-v02.js")
    assert "window.GWAttributeTable?.openLayer?.(l)" in shell


def test_edit_plugin_remains_readonly_and_unmigrated():
    manifest = read("extensions/gis.ref-editor/manifest.json", RELEASE)
    assert '"gis.readonly"' in manifest
    assert '"status": "placeholder"' in manifest
    assert '"target": null' in manifest

 
def test_b3_close_button_hides_actual_popup_and_resets_trigger():
    js = read("gw-b3-attribute.js")
    assert 'el.hidden=!panel[type].open;if(!panel[type].open)return;' in js
    assert 'drawPanel(type);' in js
    assert 'if(panel[type].open)drawPanel(type);' not in js
    assert 'panel[type].open=false;update();' in js
    assert 'btn.classList.toggle("active",panel[type].open)' in js
    assert 'btn.setAttribute("aria-expanded",String(panel[type].open))' in js
    assert 'btn.setAttribute("aria-pressed",String(panel[type].open))' in js
    assert '$("b3-open-"+type)?.focus({preventScroll:true})' in js


def test_b3_unpinned_dismisses_on_outside_pointer_click_and_focus():
    js = read("gw-b3-attribute.js")
    assert "function hideUnpinned()" in js
    assert "panel[type].open&&!panel[type].pin" in js
    assert 'document.addEventListener("pointerdown"' in js
    assert 'document.addEventListener("click"' in js
    assert 'document.addEventListener("focusin"' in js
    assert re.search(
        r'document.addEventListener\("focusin",e=>\{\s*'
        r'if\(!inPopoverArea\(e.target\)\)hideUnpinned\(\);\s*\},true\);', js
    )


def test_b3_escape_closes_popovers_before_bottom_dock_listener():
    js = read("gw-b3-attribute.js")
    assert re.search(
        r'document.addEventListener\("keydown",e=>\{.*?'
        r'if\(types.some\(t=>panel\[t\].open\)\).*?'
        r'e.stopImmediatePropagation\(\);e.preventDefault\(\);.*?\},true\);',
        js, re.S,
    )
    assert 'document.addEventListener("keydown",e=>' in read("workstation-bottom.js")


def test_b3_pin_checks_open_table_session_not_map_layer_presence():
    js = read("gw-b3-attribute.js")
    assert "pinned.documentId!==doc()" in js
    assert "(a()?.listOpen?.()||[]).map(layer=>identity(layer))" in js
    assert "pinned.closed=!opened" in js
    assert "obj.pin=obj.pin?null:current()" in js


def test_b3_table_row_selects_actually_visible_table_layer():
    js = read("workstation-bottom.js")
    assert "window.GWAttributeTable?.activeLayer?.() || state?.layer" in js
    assert "layer?.features?.find" in js
    assert "getGIS().select(layer, feat)" in js


def test_b3_live_event_refresh_keeps_search_focus_and_caret():
    js = read("gw-b3-attribute.js")
    assert "const selection=focusedQuery?" in js
    assert "next?.focus({preventScroll:true})" in js
    assert "next.setSelectionRange(selection.start,selection.end)" in js


def test_b3_small_popovers_mutually_exclusive_even_when_pinned():
    js = read("gw-b3-attribute.js")
    assert "function closeSmallPanels(" in js
    assert 'trigger.onclick=()=>showOne(type);' in js
    assert 'closeSmallPanels(type);' in js
    assert "for(const type of types)if(type!==except)panel[type].open=false" in js
    assert 'if(value){closeSmallPanels("more");update();}' in js
    assert 'if(value){closeSmallPanels("table");update();}' in js
    assert 'if(e.target.closest?.("#task-center-trigger,#task-center"))' in js


def test_toolbar_has_table_tabs_selection_commands_and_page_search():
    js = read("gw-b3-attribute.js")
    assert "b3-selection-brief" in js
    assert 'id="b3-more-trigger"' in js
    assert 'id="b3-open-changes"' in js
    assert 'id="b3-open-operations"' in js
    assert 'class="b3-icon-button"' in js
    assert 'smallIcon("changes")' in js
    assert 'smallIcon("history")' in js
    assert 'id="b3-table-tabs"' in js
    assert 'data-attr-scope="selected"' in js
    toolbar = js.split('<div class="b3-work-main">', 1)[1].split('<div class="b3-work-end">', 1)[0]
    expected = [
        'data-attr-scope="all"',
        'data-attr-scope="selected"',
        'id="b3-fields"',
        'command("field-capability","字段能力","alias")',
        'command("field-management","字段管理","fields")',
        'command("attribute","按属性选择","filter")',
        'command("select-by-location","按位置选择","location")',
        'command("locate","缩放至选择","locate")',
        'command("switch-selection","切换选择","switch")',
        'command("clear","清除选择","clear")',
    ]
    positions = [toolbar.index(item) for item in expected]
    assert positions == sorted(positions)
    assert toolbar.count('class="b3-command-group"') == 2
    assert "复制已选" not in toolbar
    assert 'canManageFields?.(layer)' in js
    assert 'case "field-management":window.GWEditor.manageFields(layerForTable())' in read("attribute-table-v10.js")
    assert "tableToolbar" not in read("attribute-table-v10.js")
    assert 'placeholder="查找本页"' in js
    assert '.b3-hidden-filter' in read("gw-b3-attribute.css")


def test_table_context_menu_preserves_reference_slots_and_real_actions():
    table = read("attribute-table-v10.js")
    for name in ("升序排列", "降序排列", "自定义排序", "冻结字段", "计算字段", "计算几何",
                 "浏览统计数据", "可视化统计数据", "汇总", "删除字段", "闪烁", "平移至"):
        assert f'pending("{name}")' not in table
        assert f'"{name}"' in table
    assert 'pending("粘贴")' in table
    assert '{label:"列",children:columnMenu(field)}' in table
    assert '{label:"行",children:rowMenu(row)}' in table
    assert 'run:()=>updateFieldDisplay(field,false)' in table
    assert 'panOnly:true,useEditGeometry:true' in table
    assert 'run:()=>window.GWEditor.deleteRows(layer,[fid])' in table
    assert 'window.GWUI.menuOpen' in table


def test_python_code_context_menu_labels_and_icon_registry_reserved():
    js = read("gw-b3-attribute.js")
    for label in ("显示字段别名", "显示所有字段", "重置字段顺序",
                  "连接和关联", "相关数据", "选择相关记录", "关联数据",
                  "查找和替换", "转至行号", "打印", "导出表", "导出已选"):
        assert label in js
    assert "window.GWB3TableMenu=Object.freeze" in js
    assert "registerAction:(id,handler)" in js
    assert 'typeof handler==="function"' in js
    assert 'moreHandlers.set("reset_field_order"' in js
    assert 'related_data_open' in js
    assert "function smallIcon(name)" in js
    assert "b3-more-arrow" in js
    rel_js = read("gw-table-relations.js")
    tools_js = read("gw-table-tools.js")
    for cmd in ("add_join", "remove_join", "remove_all_joins", "add_relate", "remove_relate", "remove_all_relates", "select_related", "associated_data", "related_data_open"):
        assert f'reg("{cmd}"' in rel_js
    for cmd in ("find_replace", "goto_row", "print_table", "export_table", "export_selected"):
        assert f'reg("{cmd}"' in tools_js


def test_table_selection_has_ctrl_shift_marquee_and_no_autolocate():
    js = read("attribute-table-v10.js")
    assert "selectedByTable:new Map()" in js
    assert "anchorByTable:new Map()" in js
    assert 'tableKey(documentKey(),layer.id)' in js
    assert "gw-attr-select-page" not in js
    assert "gw-attr-select-row" not in js
    assert "toggleTableRow(row,e)" in js
    assert "e.shiftKey&&anchor!==undefined" in js
    assert "e.ctrlKey||e.metaKey" in js
    assert "selectCurrentPage(scroll=null)" in js
    assert "function marqueeFrame()" in js
    assert 'setPointerCapture(e.pointerId)' in js
    assert "ignoreMarqueeClick" in js
    assert "gw-attr-selection-count" in js
    assert "getSelected:selectedIDs" in js
    assert "G().inspectAttributeRow" not in js
    assert "G().select(layer" not in js


def test_legacy_drag_selection_defers_to_b3_attribute_table():
    js = read("gis-row-interactions-v06.js")
    assert js.count('.gw-attribute-host .gw-attr-table') >= 2
    assert 'window.GWSystem?.setSelection(tableItems' in js
    assert 'B3 owns mouse selection' in js


def test_selected_rows_contrast_and_subtle_consistent_popover_shadows():
    table = read("attribute-table-v10.css")
    b3 = read("gw-b3-attribute.css")
    task = read("workstation-v02.css")
    assert "tbody tr.selected td" in table
    assert "box-shadow:inset 4px 0" in table
    assert ".gw-attr-select-page" not in table
    assert ".gw-attr-marquee" in table
    assert "--gw-attr-select-bg" in table
    assert ".b3-more-menu" in b3
    assert ".b3-icon-button" in b3
    assert "0 12px 36px #0006" in task
    assert "0 10px 30px #0005" in task


def test_source_release_selection_and_style_assets_are_identical():
    for name in ("gw-b3-attribute.js", "gw-b3-attribute.css",
                 "attribute-table-v10.js", "attribute-table-v10.css",
                 "gw-table-column-tools.js", "gw-table-tools.css",
                 "gis-interactions-v06.css", "workstation-v02.css"):
        assert read(name, WEB) == read(name, RELEASE), name
    # This legacy listener already differs in source versus release; retain each
    # version's other behavior while applying the B3 mouse-selection exclusion.
    for base in (WEB, RELEASE):
        assert read("gis-row-interactions-v06.js", base).count(
            ".gw-attribute-host .gw-attr-table"
        ) >= 2

def test_native_bottom_close_does_not_leave_orphan_popup_state():
    js=read("gw-b3-attribute.js")
    assert 'close.addEventListener("click",()=>{closeSmallPanels();host=null;},{once:true})' in js
    assert 'bottom.close=function(...args){menuOpen=false;moreOpen=false;' in js


def test_closing_table_clears_its_selection_not_other_tables():
    js=read("attribute-table-v10.js")
    close=js.split("function closeLayer(id){",1)[1].split("function refreshLayer",1)[0]
    assert 'const key=tableKey(doc,id)' in close
    assert 'state.selectedByTable.delete(key)' in close
    assert 'state.anchorByTable.delete(key)' in close
    assert 'prefs.currentFid=null' in close
 
def _b4_contrast(fg, bg):
    def lum(value):
        rgb=[int(value[i:i+2],16)/255 for i in (1,3,5)]
        linear=[v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4 for v in rgb]
        return sum(a*b for a,b in zip(linear,(0.2126,0.7152,0.0722)))
    hi,lo=sorted((lum(fg),lum(bg)),reverse=True)
    return (hi+0.05)/(lo+0.05)


def test_b4_marquee_keyboard_cancel_and_original_table_pan():
    js=read("attribute-table-v10.js")
    css=read("attribute-table-v10.css")
    for token in ("function marqueeFrame()", "function endTableMarquee(commit=true)",
                  "d.selection.clear()", "d.original", "d.additive",
                  "requestAnimationFrame(marqueeFrame)",
                  "setPointerCapture(e.pointerId)", "ignoreMarqueeClick",
                  'e.key==="Escape"', "selectCurrentPage(scroll=null)",
                  '(e.button===0&&e.altKey)', 'e.target.closest(".gw-col-resize")'):
        assert token in js,token
    assert "aria-multiselectable" in js
    assert "gw-attr-select-row" not in js
    assert "gw-attr-select-page" not in js
    assert "user-select:none;-webkit-user-select:none" in css
    assert ".gw-attr-marquee" in css
    assert "pointer-events:none" in css


def test_b4_theme_contrast_and_compact_ribbon_match_source_and_release():
    day=read("theme-day.css", RELEASE)
    night=read("theme-night.css", RELEASE)
    table=read("attribute-table-v10.css", RELEASE)
    ribbon=read("ribbon-reference.css", RELEASE)
    for theme,color,hover in ((day,"#086b9d","#07567f"),
                              (night,"#23688e","#1c5879")):
        assert "--gw-attr-select-bg:"+color in theme
        assert "--gw-attr-select-hover:"+hover in theme
        assert "--gw-attr-select-text:#ffffff" in theme
        assert _b4_contrast("#ffffff",color)>=4.5
        assert _b4_contrast("#ffffff",hover)>=4.5
    assert "color:var(--gw-attr-select-text)!important" in table
    assert ":root{--ribbon:136px;--gw-rb-tab:31px}" in ribbon
    assert "height:76px;min-height:76px;max-height:76px" in ribbon
    assert "height:24px;min-height:24px;max-height:24px" in ribbon
    for name in ("attribute-table-v10.js","attribute-table-v10.css",
                 "ribbon-reference.css","theme-day.css","theme-night.css"):
        assert read(name, WEB)==read(name, RELEASE),name




