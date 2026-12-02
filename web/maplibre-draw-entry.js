import {TerraDraw,TerraDrawPointMode,TerraDrawLineStringMode,TerraDrawPolygonMode,TerraDrawSelectMode} from "terra-draw";
import {TerraDrawMapLibreGLAdapter} from "terra-draw-maplibre-gl-adapter";
window.GeoWorkspaceDrawV2={
 create(map){
  const draw=new TerraDraw({
   adapter:new TerraDrawMapLibreGLAdapter({map}),
   modes:[
    new TerraDrawPointMode(),
    new TerraDrawLineStringMode(),
    new TerraDrawPolygonMode(),
    new TerraDrawSelectMode({flags:{point:{feature:{draggable:true}},linestring:{feature:{draggable:true}},polygon:{feature:{draggable:true}}}})
   ]});
  draw.start();
  draw.setMode("static");
  return draw;
 }
};

