import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { CHART_PALETTE, buildColorMap, classColours } from "./mapColours.js";
import { Contours, ProjectPicture, reducedMotion } from "./HomeArt.jsx";
import Terrain from "./Terrain.jsx";

/* ═══════════════════════════════════════════
   CDN
═══════════════════════════════════════════ */
const CDN = {
  leaflet_css: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css",
  leaflet_js:  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js",
  papaparse:   "https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js",
  chartjs:     "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js",
  shpjs:       "https://cdn.jsdelivr.net/npm/shpjs@4.0.4/dist/shp.js",
  html2canvas: "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js",
  jspdf:       "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
  togeojson:   "https://cdn.jsdelivr.net/npm/@mapbox/togeojson@0.16.0/togeojson.js",
  jszip:       "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
  turf:        "https://cdn.jsdelivr.net/npm/@turf/turf@6.5.0/turf.min.js",
  leaflet_image: "https://cdn.jsdelivr.net/npm/leaflet-image@0.4.0/leaflet-image.js",
  vectorgrid: "https://unpkg.com/leaflet.vectorgrid@1.3.0/dist/Leaflet.VectorGrid.bundled.min.js",
};

/* ═══════════════════════════════════════════
   CONSTANTS
═══════════════════════════════════════════ */
/* Drawn on top of imagery (measuring, highlight, search). Map classes never use it. */
const MAP_MARK = "#F8D100";
const NO_CLASS = "#8A8F94";
const POINT_SHAPES = ["circle","square","triangle","diamond","star","cross","hexagon"];
const FEATURE_AREA_CACHE = new WeakMap();
const BASEMAPS = {
  "Satellite":   "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
  "Hybrid":      "https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
  "Topographic": "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
  "Street":      "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
  "Dark":        "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
  "Light":       "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png",
};
const RWANDA = { center:[-1.9403,29.8739], zoom:9 };
const DB_NAME = "geohub_v7";
const LARGE_VECTOR_THRESHOLD = 10000;

/* Dashboard layout templates */
const LAYOUT_TEMPLATES = {
  classic: {
    label:"Classic",
    desc:"Side panel and map",
    icon:"▤",
    areas:`"sidebar map"`,
    cols:"360px 1fr",
    rows:"1fr",
  },
  dual: {
    label:"Two sides",
    desc:"Charts on both sides",
    icon:"▥",
    areas:`"left map right"`,
    cols:"300px 1fr 300px",
    rows:"1fr",
  },
  grid: {
    label:"Grid",
    desc:"Four equal panels",
    icon:"▦",
    areas:`"tl tr" "bl br"`,
    cols:"1fr 1fr",
    rows:"1fr 1fr",
  },
  focus: {
    label:"Focus",
    desc:"Large map, charts below",
    icon:"▧",
    areas:`"map map map" "c1 c2 c3"`,
    cols:"1fr 1fr 1fr",
    rows:"1fr 280px",
  },
};

/* Pop-up content. Values come from uploaded files, so they are shown as plain text. */
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const popupHtml=props=>`<div class="geo-pop-title">Details</div>${Object.entries(props).filter(([k])=>!k.startsWith("_")).slice(0,12)
  .map(([k,v])=>`<div class="geo-pop-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join("")||"No details for this feature."}`;

/* ═══════════════════════════════════════════
   GEOMETRY HELPERS
═══════════════════════════════════════════ */
function detectGeomType(geojson) {
  const f = geojson?.features?.find(f => f.geometry?.type);
  if (!f) return "Point";
  const t = f.geometry.type;
  if (t.includes("Point"))   return "Point";
  if (t.includes("Line"))    return "Line";
  if (t.includes("Polygon")) return "Polygon";
  return "Point";
}

function ringAreaM2(coords) {
  const R = 6371008.8; let area = 0; const n = coords.length;
  for (let i = 0; i < n; i++) {
    const [lng1,lat1]=coords[i], [lng2,lat2]=coords[(i+1)%n];
    const dLng=(lng2-lng1)*Math.PI/180, phi1=lat1*Math.PI/180, phi2=lat2*Math.PI/180;
    area += dLng*(2+Math.sin(phi1)+Math.sin(phi2));
  }
  return Math.abs(area*R*R/2);
}
// Outer ring minus its holes
const polygonAreaM2=rings=>Math.max(0,rings.reduce((s,r,i)=>s+(i?-1:1)*ringAreaM2(r),0));
function featureAreaM2(f) {
  const t=f.geometry?.type, c=f.geometry?.coordinates;
  if(!t||!c) return 0;
  if(t==="Polygon")      return polygonAreaM2(c);
  if(t==="MultiPolygon") return c.reduce((s,p)=>s+polygonAreaM2(p),0);
  return 0;
}

/* Hectares by default, m² below 1 ha, km² above 10,000 ha. The largest value picks the unit. */
const areaUnit=max=>max>=1e8?"km²":max>=9950?"ha":"m²";
const toAreaUnit=(m2,unit)=>{
  const v=unit==="km²"?m2/1e6:unit==="ha"?m2/1e4:m2;
  return +v.toFixed(unit==="m²"?0:v<0.1?4:2);
};
const fmtArea=m2=>{const u=areaUnit(m2);return `${toAreaUnit(m2,u).toLocaleString()} ${u}`;};
const areaHa=f=>+(cachedFeatureAreaM2(f)/1e4).toFixed(4);

function cachedFeatureAreaM2(feature){
  if(FEATURE_AREA_CACHE.has(feature)) return FEATURE_AREA_CACHE.get(feature);
  const area=featureAreaM2(feature);
  FEATURE_AREA_CACHE.set(feature,area);
  return area;
}

/* Geometry bounds are used for viewport culling.  Keeping this independent of
   Leaflet prevents creating thousands of map layers merely to find extents. */
function geometryBbox(geometry) {
  const coords=geometry?.coordinates;
  if(!coords) return null;
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
  const visit=value=>{
    if(!Array.isArray(value)) return;
    if(typeof value[0]==="number"&&typeof value[1]==="number"){
      const [lng,lat]=value;
      if(lng<west) west=lng;if(lng>east) east=lng;
      if(lat<south) south=lat;if(lat>north) north=lat;
      return;
    }
    value.forEach(visit);
  };
  visit(coords);
  return Number.isFinite(west)?[west,south,east,north]:null;
}

function bboxIntersectsMap(bbox,bounds){
  if(!bbox||!bounds) return false;
  return bbox[2]>=bounds.getWest()&&bbox[0]<=bounds.getEast()&&
    bbox[3]>=bounds.getSouth()&&bbox[1]<=bounds.getNorth();
}

function collectionBbox(features){
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
  (features||[]).forEach(f=>{
    const b=geometryBbox(f.geometry);if(!b) return;
    if(b[0]<west)west=b[0];if(b[1]<south)south=b[1];
    if(b[2]>east)east=b[2];if(b[3]>north)north=b[3];
  });
  return Number.isFinite(west)?[west,south,east,north]:null;
}

// At overview scales, drawing every parcel is neither legible nor responsive.
// Keep an evenly distributed subset until zooming reduces the viewport set.
function sampleForMap(features,limit){
  if(features.length<=limit) return features;
  const step=features.length/limit;
  const sample=[];
  for(let i=0;i<limit;i++) sample.push(features[Math.floor(i*step)]);
  return sample;
}

function mapRenderBudget(geomType,zoom){
  const base=geomType==="Polygon"?3500:geomType==="Line"?5000:9000;
  if(zoom>=16) return base*3;
  if(zoom>=14) return base*2;
  return base;
}

/* ═══════════════════════════════════════════
   CHUNKED / IDLE PROCESSING HELPER
   Spreads heavy per-feature loops across idle
   callbacks so the main thread never blocks
   long enough for the tab to look frozen.
═══════════════════════════════════════════ */
const ric = (typeof window!=="undefined"&&window.requestIdleCallback)
  ? window.requestIdleCallback
  : (fn)=>setTimeout(()=>fn({timeRemaining:()=>8,didTimeout:true}),0);

function chunkedForEach(items,fn,chunkSize=2500){
  return new Promise(resolve=>{
    let i=0;
    function step(){
      const end=Math.min(i+chunkSize,items.length);
      for(;i<end;i++) fn(items[i],i);
      if(i<items.length) ric(step);
      else resolve();
    }
    step();
  });
}

/* ═══════════════════════════════════════════
   INDEXEDDB
═══════════════════════════════════════════ */
function openDB() {
  return new Promise((res,rej)=>{
    const req=indexedDB.open(DB_NAME,1);
    req.onupgradeneeded=e=>{
      const db=e.target.result;
      if(!db.objectStoreNames.contains("projects"))
        db.createObjectStore("projects",{keyPath:"id"});
    };
    req.onsuccess=e=>res(e.target.result);
    req.onerror=e=>rej(e.target.error);
  });
}
const dbOp=(mode,fn)=>openDB().then(db=>new Promise((res,rej)=>{
  const tx=db.transaction("projects",mode), req=fn(tx.objectStore("projects"));
  req.onsuccess=e=>res(e.target.result); req.onerror=e=>rej(e.target.error);
}));
const dbGetAll=()=>dbOp("readonly",s=>s.getAll());
const dbPut=obj=>dbOp("readwrite",s=>s.put(obj));
const dbDelete=id=>dbOp("readwrite",s=>s.delete(id));

/* ═══════════════════════════════════════════
   SCRIPT LOADER
═══════════════════════════════════════════ */
const _loaded=new Set();
function loadScript(src){
  if(_loaded.has(src)) return Promise.resolve();
  if(document.querySelector(`script[src="${src}"]`)){_loaded.add(src);return Promise.resolve();}
  return new Promise((res,rej)=>{
    const s=document.createElement("script"); s.src=src;
    s.onload=()=>{_loaded.add(src);res();}; s.onerror=rej;
    document.head.appendChild(s);
  });
}
function loadStyle(href){
  if(!document.querySelector(`link[href="${href}"]`)){
    const l=document.createElement("link"); l.rel="stylesheet"; l.href=href;
    document.head.appendChild(l);
  }
}

/* ═══════════════════════════════════════════
   ICONS
═══════════════════════════════════════════ */
const IP={
  upload: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></>,
  layers: <><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></>,
  chart:  <><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></>,
  map:    <><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"/><line x1="8" y1="2" x2="8" y2="18"/><line x1="16" y1="6" x2="16" y2="22"/></>,
  x:      <><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></>,
  plus:   <><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></>,
  image:  <><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></>,
  trash:  <><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></>,
  eye:    <><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></>,
  eyeOff: <><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></>,
  chevD:  <><polyline points="6 9 12 15 18 9"/></>,
  chevU:  <><polyline points="18 15 12 9 6 15"/></>,
  chevL:  <><polyline points="15 18 9 12 15 6"/></>,
  chevR:  <><polyline points="9 18 15 12 9 6"/></>,
  db:     <><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></>,
  zIn:    <><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></>,
  zOut:   <><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></>,
  home:   <><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></>,
  sun:    <><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></>,
  moon:   <><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></>,
  palette:<><circle cx="13.5" cy="6.5" r="1.5"/><circle cx="17.5" cy="10.5" r="1.5"/><circle cx="8.5" cy="7.5" r="1.5"/><circle cx="6.5" cy="12.5" r="1.5"/><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10c1.1 0 2-.9 2-2v-.5c0-.55.45-1 1-1h1c2.76 0 5-2.24 5-5 0-5.52-4.48-10-10-10z"/></>,
  export: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></>,
  folder: <><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></>,
  ruler:  <><line x1="4" y1="21" x2="21" y2="4"/><line x1="4" y1="21" x2="9" y2="16"/><line x1="21" y1="4" x2="16" y2="9"/><line x1="14" y1="3" x2="3" y2="14"/></>,
  filter: <><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></>,
  label:  <><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></>,
  back:   <><polyline points="15 18 9 12 15 6"/></>,
  check:  <><polyline points="20 6 9 17 4 12"/></>,
  search: <><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></>,
  area:   <><path d="M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z"/></>,
  opacity:<><circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 0 20z"/></>,
  pin:    <><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></>,
  layout: <><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="3" y1="12" x2="21" y2="12"/></>,
  view:   <><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></>,
  edit2:  <><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></>,
  legend: <><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></>,
  table:  <><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></>,
  arrowUp:<><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></>,
  arrowDown:<><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></>,
  target: <><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></>,
  csv:    <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></>,
};
const Icon=({name,size=16,color="currentColor"})=>(
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {IP[name]}
  </svg>
);

/* ═══════════════════════════════════════════
   SHARED PRIMITIVES
═══════════════════════════════════════════ */
const ss=(extra={})=>({
  background:"var(--panel2)",border:"1px solid var(--border)",color:"var(--text)",
  borderRadius:4,padding:"7px 10px",fontSize:15,fontFamily:"var(--font-ui)",
  cursor:"pointer",outline:"none",...extra,
});

function Btn({onClick,active,children,title,disabled,style={},className=""}){
  return(
    <button onClick={onClick} title={title} disabled={disabled} className={"geohub-btn "+className}
      style={{display:"flex",alignItems:"center",gap:6,padding:"0 12px",height:40,
        background:active?"var(--accent-soft)":"var(--panel)",
        border:`1px solid ${active?"var(--accent)":"var(--border)"}`,
        borderRadius:4,cursor:disabled?"not-allowed":"pointer",
        color:active?"var(--accent)":"var(--text-muted)",fontSize:15,fontWeight:600,
        fontFamily:"var(--font-ui)",whiteSpace:"nowrap",
        opacity:disabled?0.5:1,...style}}>
      {children}
    </button>
  );
}

function Modal({title,subtitle,onClose,width=420,children}){
  return(
    <div style={{position:"fixed",inset:0,zIndex:1000,display:"flex",alignItems:"center",
      justifyContent:"center",background:"var(--backdrop)"}}
      className="fade" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} style={{background:"var(--panel)",border:"1px solid var(--border)",borderRadius:4,
        width,maxWidth:"calc(100vw - 24px)",maxHeight:"86vh",display:"flex",flexDirection:"column",
        boxShadow:"0 8px 28px var(--shadow)"}} onClick={e=>e.stopPropagation()}>
        <div style={{padding:"14px 18px",borderBottom:"1px solid var(--border)",
          display:"flex",alignItems:"center",justifyContent:"space-between",flexShrink:0}}>
          <div>
            <div style={{fontSize:22,fontWeight:600,lineHeight:1.2,fontFamily:"var(--font-text)"}}>{title}</div>
            {subtitle&&<div style={{fontSize:15,color:"var(--text-muted)",marginTop:2,
              fontFamily:"var(--font-ui)"}}>{subtitle}</div>}
          </div>
          <button onClick={onClose} aria-label="Close" className="geohub-icon-btn">
            <Icon name="x" size={18}/>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function EmptyMsg({children}){
  return(
    <div style={{padding:"16px",fontSize:16,color:"var(--text-muted)"}}>
      {children}
    </div>
  );
}

/* ═══════════════════════════════════════════
   LEGEND SWATCH
═══════════════════════════════════════════ */
function legendSwatch(geomType,color,shape="circle",w=22,h=14){
  if(geomType==="Polygon")
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="1" y="1" width="${w-2}" height="${h-2}" rx="1" fill="${color}" stroke="${color}" stroke-width="1"/></svg>`;
  if(geomType==="Line")
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><line x1="2" y1="${h/2}" x2="${w-2}" y2="${h/2}" stroke="${color}" stroke-width="2.5" stroke-linecap="round"/></svg>`;
  const r=Math.min(w,h),cx=r/2;
  let inner="";
  switch(shape){
    case "square":   inner=`<rect x="2" y="2" width="${r-4}" height="${r-4}" rx="1" fill="${color}"/>`;break;
    case "triangle": inner=`<polygon points="${cx},2 ${r-2},${r-2} 2,${r-2}" fill="${color}"/>`;break;
    case "diamond":  inner=`<polygon points="${cx},2 ${r-2},${cx} ${cx},${r-2} 2,${cx}" fill="${color}"/>`;break;
    case "star":{const pts=Array.from({length:10},(_,i)=>{const a=(i*Math.PI)/5-Math.PI/2,rd=i%2===0?cx-2:cx*0.45;return`${cx+rd*Math.cos(a)},${cx+rd*Math.sin(a)}`;});inner=`<polygon points="${pts.join(" ")}" fill="${color}"/>`;break;}
    case "cross":    inner=`<line x1="${cx}" y1="2" x2="${cx}" y2="${r-2}" stroke="${color}" stroke-width="2.5" stroke-linecap="round"/><line x1="2" y1="${cx}" x2="${r-2}" y2="${cx}" stroke="${color}" stroke-width="2.5" stroke-linecap="round"/>`;break;
    case "hexagon":{const hp=Array.from({length:6},(_,i)=>{const a=(Math.PI/3)*i-Math.PI/6;return`${cx+(cx-2)*Math.cos(a)},${cx+(cx-2)*Math.sin(a)}`;});inner=`<polygon points="${hp.join(" ")}" fill="${color}"/>`;break;}
    default: inner=`<circle cx="${cx}" cy="${cx}" r="${cx-1.5}" fill="${color}"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${r}" height="${r}" viewBox="0 0 ${r} ${r}">${inner}</svg>`;
}

function makePointSVG(shape,color,size=16){
  const r=size/2;let inner="";
  switch(shape){
    case "square":   inner=`<rect x="1" y="1" width="${size-2}" height="${size-2}" rx="2" fill="${color}" stroke="#fff" stroke-width="1"/>`;break;
    case "triangle": inner=`<polygon points="${r},1 ${size-1},${size-1} 1,${size-1}" fill="${color}" stroke="#fff" stroke-width="1"/>`;break;
    case "diamond":  inner=`<polygon points="${r},1 ${size-1},${r} ${r},${size-1} 1,${r}" fill="${color}" stroke="#fff" stroke-width="1"/>`;break;
    case "star":{const pts=Array.from({length:10},(_,i)=>{const a=(i*Math.PI)/5-Math.PI/2,rd=i%2===0?r-1:r*0.42;return`${r+rd*Math.cos(a)},${r+rd*Math.sin(a)}`;});inner=`<polygon points="${pts.join(" ")}" fill="${color}" stroke="#fff" stroke-width="0.8"/>`;break;}
    case "cross":    inner=`<line x1="${r}" y1="2" x2="${r}" y2="${size-2}" stroke="${color}" stroke-width="3.5" stroke-linecap="round"/><line x1="2" y1="${r}" x2="${size-2}" y2="${r}" stroke="${color}" stroke-width="3.5" stroke-linecap="round"/>`;break;
    case "hexagon":{const hp=Array.from({length:6},(_,i)=>{const a=(Math.PI/3)*i-Math.PI/6;return`${r+(r-1.5)*Math.cos(a)},${r+(r-1.5)*Math.sin(a)}`;});inner=`<polygon points="${hp.join(" ")}" fill="${color}" stroke="#fff" stroke-width="1"/>`;break;}
    default: inner=`<circle cx="${r}" cy="${r}" r="${r-1}" fill="${color}" stroke="#fff" stroke-width="1"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${inner}</svg>`;
}

/* ═══════════════════════════════════════════
   CHART DATA BUILDER
   Derives colorMap from the layer itself —
   never depends on external shared state.
═══════════════════════════════════════════ */
function buildChartData(features,field,geomType,chartMode,colorMap){
  if(!features?.length||!field) return null;
  const totals={};
  if(chartMode==="area"&&geomType==="Polygon"){
    features.forEach(f=>{
      const v=String(f.properties?.[field]??"N/A");
      const a=cachedFeatureAreaM2(f);
      totals[v]=(totals[v]||0)+a;
    });
  } else {
    features.forEach(f=>{
      const v=String(f.properties?.[field]??"N/A");
      totals[v]=(totals[v]||0)+1;
    });
  }
  let labels=Object.keys(totals).sort((a,b)=>totals[b]-totals[a]).slice(0,25);
  const raw=labels.map(l=>totals[l]);
  const displaySum=raw.reduce((s,v)=>s+v,0);
  let pcts=raw.map(v=>displaySum>0?+((v/displaySum)*100).toFixed(1):0);
  if(pcts.length>0){const diff=100-pcts.reduce((s,v)=>s+v,0);pcts[pcts.length-1]=+(pcts[pcts.length-1]+diff).toFixed(1);}
  const unit=chartMode==="area"
    ?areaUnit(Math.max(...raw,0))
    :"features";
  const dv=chartMode==="area"
    ?raw.map(v=>toAreaUnit(v,unit))
    :raw;
  const colors=labels.map(l=>colorMap[l]||CHART_PALETTE[labels.indexOf(l)%CHART_PALETTE.length]);
  return{labels,values:dv,raw,colors,unit,percentages:pcts};
}

/* ═══════════════════════════════════════════
   CHART INNER  (key-forced remount = no bug)
═══════════════════════════════════════════ */
const BAR_ROW=32;
const fmtNum=v=>typeof v==="number"?v.toLocaleString(undefined,{maximumFractionDigits:Math.abs(v)<0.1?4:2}):v;

function ChartInner({built,chartType,isDark,animKey}){
  const ref=useRef(null), inst=useRef(null), grown=useRef({key:null,at:0});
  useEffect(()=>{
    if(!ref.current||!built) return;
    if(inst.current){inst.current.destroy();inst.current=null;}
    const {labels,values,colors,unit,percentages}=built;
    const ink=isDark?"#F2F2F2":"#001721",quiet=isDark?"#9DB3BD":"#4E5F68",
      line=isDark?"#1B3B49":"#DBE2E5",surface=isDark?"#06222E":"#F2F2F2";
    const isPolar=chartType==="pie"||chartType==="donut",isBar=chartType==="bar";
    const font={size:15,family:"Barlow Condensed",weight:500},mono={size:13,family:"IBM Plex Mono"};
    // Grow on load and after a filter, but stay still while the map is panned
    const now=performance.now(),g=grown.current;
    const grow=g.key!==animKey||now-g.at<100;
    if(g.key!==animKey) grown.current={key:animKey,at:now};
    const tag=i=>`${fmtNum(values[i])}${unit==="features"?"":" "+unit}`;
    const room=isBar?Math.max(...labels.map((_,i)=>tag(i).length))*8+14:8;
    const valueLabels={id:"valueLabels",afterDatasetsDraw(ch){
      const c=ch.ctx;c.save();c.font=`500 13px "IBM Plex Mono"`;c.fillStyle=ink;c.textBaseline="middle";
      ch.getDatasetMeta(0).data.forEach((el,i)=>c.fillText(tag(i),el.x+8,el.y));c.restore();
    }};
    inst.current=new window.Chart(ref.current.getContext("2d"),{
      type:chartType==="area"?"line":chartType==="donut"?"doughnut":chartType,
      plugins:isBar?[valueLabels]:[],
      data:{labels,datasets:[{
        data:values,
        backgroundColor:isPolar||isBar?colors:line,
        borderColor:isPolar?surface:quiet,
        borderWidth:isPolar?2:isBar?0:2,
        barThickness:18,tension:0,fill:chartType==="area",
        pointRadius:isPolar||isBar?0:5,
        pointBackgroundColor:colors,pointBorderColor:surface,pointBorderWidth:2,
      }]},
      options:{
        responsive:true,maintainAspectRatio:false,indexAxis:isBar?"y":"x",
        animation:grow&&!reducedMotion()?{duration:500,easing:"easeOutCubic"}:false,
        layout:{padding:isBar?{right:room}:6},
        plugins:{
          legend:{display:isPolar,position:"right",align:"center",labels:{
            color:ink,font,padding:9,boxWidth:12,boxHeight:12,
            generateLabels:ch=>{
              const ds=ch.data.datasets[0];
              return ch.data.labels.map((lbl,i)=>({
                text:`${lbl}  ${percentages[i]}%`,
                fillStyle:ds.backgroundColor[i],strokeStyle:ds.backgroundColor[i],
                fontColor:ink,color:ink,lineWidth:0,hidden:false,index:i,
              }));
            },
          }},
          tooltip:{backgroundColor:isDark?"#001721":"#FFFFFF",titleColor:ink,bodyColor:ink,titleFont:{...font,weight:600},bodyFont:mono,
            borderColor:line,borderWidth:1,padding:10,cornerRadius:4,displayColors:false,
            callbacks:{label:ctx=>`${fmtNum(values[ctx.dataIndex])} ${unit} (${percentages[ctx.dataIndex]}%)`},
          },
        },
        scales:isPolar?{}:isBar?{
          x:{display:false,beginAtZero:true},
          y:{grid:{display:false},border:{color:line},ticks:{color:ink,font,autoSkip:false,
            callback(v){const l=this.getLabelForValue(v);return l.length>22?l.slice(0,21)+"…":l;}}},
        }:{
          x:{ticks:{color:ink,font,maxRotation:40},grid:{display:false},border:{color:line}},
          y:{ticks:{color:quiet,font:mono},grid:{color:line},border:{display:false},beginAtZero:true,
             title:{display:!!unit,text:unit,color:quiet,font}},
        },
      },
    });
    return()=>{if(inst.current){inst.current.destroy();inst.current=null;}};
  },[built,chartType,isDark,animKey]);
  return <canvas ref={ref} role="img" aria-label={built?.labels.map((l,i)=>`${l} ${fmtNum(built.values[i])} ${built.unit}`).join(", ")}
    style={{width:"100%",height:"100%"}}/>;
}

/* Bars get a fixed row height, so long lists scroll and are never squeezed */
function ChartBody({built,chartType,field,chartKey,isDark,animKey,height}){
  if(!built) return <EmptyMsg>{field?"Nothing in this part of the map.":"Choose a field to see a chart."}</EmptyMsg>;
  const type=chartType||"bar";
  if(type==="table") return <TableWidget built={built}/>;
  const h=type==="bar"?built.labels.length*BAR_ROW+12:height;
  return(
    <div style={{height:typeof h==="number"?h:"100%",minHeight:type==="bar"?0:180,position:"relative"}}>
      <ChartInner key={chartKey} built={built} chartType={type} isDark={isDark} animKey={animKey}/>
    </div>
  );
}

function ChartTitle({field,mode,unit,all}){
  if(!field) return null;
  return(
    <div style={{padding:"4px 0 10px"}}>
      <div style={{fontSize:18,fontWeight:600,lineHeight:1.25}}>
        {mode==="area"?"Area":"Number of features"} by {field}{mode==="area"&&unit?`, ${unit}`:""}
      </div>
      <div style={{fontSize:15,color:"var(--text-muted)"}}>{all?"All data":"Visible area only"}</div>
    </div>
  );
}

/* ═══════════════════════════════════════════
   SELF-CONTAINED CHART WIDGET
   Each widget holds its own layer ref, field,
   chartType, chartMode — fully independent.
   colorMap derived from layer data on the fly.
═══════════════════════════════════════════ */
function ChartWidget({layers,visibleFeatsByLayer,config,onConfigChange,isDark,compact=false,applyFilters,customColorMap}){
  const {layerId,field,chartType,chartMode}=config;

  const layer=useMemo(()=>layers.find(l=>String(l.id)===String(layerId))||layers[0],[layers,layerId]);
  const geomType=useMemo(()=>detectGeomType(layer?.geojson),[layer]);
  const fields=useMemo(()=>Object.keys(layer?.geojson?.features?.[0]?.properties||{}),[layer]);

  // Visible features for THIS layer — filtered and bounds-clipped
  // Falls back to filtered-all-features on first load (before bounds are computed)
  const visibleFeats=useMemo(()=>{
    const vf=visibleFeatsByLayer[String(layer?.id)];
    if(Array.isArray(vf)) return vf;
    // Bounds not computed yet — use all features but still apply filters
    const all=layer?.geojson?.features||[];
    return applyFilters?applyFilters(all,String(layer?.id)):all;
  },[visibleFeatsByLayer,layer,applyFilters]);

  // ColorMap derived directly from this layer's full data for this field
  const colorMap=useMemo(()=>classColours(layer?.geojson?.features||[],field,customColorMap?.[String(layer?.id)]),[layer,field,customColorMap]);

  const built=useMemo(()=>buildChartData(visibleFeats,field,geomType,chartMode||"count",colorMap),
    [visibleFeats,field,geomType,chartMode,colorMap]);

  const chartKey=`${layer?.id}_${field}_${chartType}_${chartMode}`;
  const allData=!Array.isArray(visibleFeatsByLayer[String(layer?.id)]);
  const effectiveMode=chartMode||(geomType==="Polygon"?"area":"count");

  if(compact) return(
    <div style={{height:"100%",display:"flex",flexDirection:"column",overflow:"hidden"}}>
      {/* Mini config bar */}
      <div style={{display:"flex",gap:5,padding:"8px 10px",borderBottom:"1px solid var(--border)",
        flexShrink:0,flexWrap:"wrap",alignItems:"center"}}>
        <select value={String(layer?.id||"")} onChange={e=>onConfigChange({layerId:e.target.value})}
          style={{...ss(),flex:1,minWidth:60,fontSize:15,padding:"4px 6px"}}>
          {layers.map(l=><option key={l.id} value={String(l.id)}>{l.name}</option>)}
        </select>
        <select value={field||""} onChange={e=>onConfigChange({field:e.target.value})}
          style={{...ss(),flex:1,minWidth:60,fontSize:15,padding:"4px 6px"}}>
          <option value="">Choose a field</option>
          {fields.map(f=><option key={f} value={f}>{f}</option>)}
        </select>
        <select value={chartType||"bar"} onChange={e=>onConfigChange({chartType:e.target.value})}
          style={{...ss(),width:76,padding:"4px 6px"}}>
          {[["bar","Bars"],["pie","Pie"],["donut","Donut"],["line","Line"],["area","Area"],["table","Table"]].map(([t,l])=><option key={t} value={t}>{l}</option>)}
        </select>
        {geomType==="Polygon"&&(
          <button onClick={()=>onConfigChange({chartMode:effectiveMode==="area"?"count":"area"})}
            style={{...ss(),fontSize:15,padding:"4px 7px",fontWeight:600,
              background:effectiveMode==="area"?"var(--accent-soft)":"var(--panel2)",
              border:`1px solid ${effectiveMode==="area"?"var(--accent)":"var(--border)"}`,
              color:effectiveMode==="area"?"var(--accent)":"var(--text-muted)"}}>
            {effectiveMode==="area"?"Area":"Count"}
          </button>
        )}
      </div>
      {/* Chart */}
      <div style={{flex:1,minHeight:0,padding:"8px 12px",overflowY:"auto",display:"flex",flexDirection:"column"}}>
        <ChartTitle field={field} mode={chartMode||"count"} unit={built?.unit} all={allData}/>
        <div style={{flex:1,minHeight:0}}>
          <ChartBody built={built} chartType={chartType} field={field} chartKey={chartKey} isDark={isDark} animKey={applyFilters} height="100%"/>
        </div>
      </div>
    </div>
  );

  // Full sidebar version
  return(
    <div style={{borderBottom:"1px solid var(--border)",padding:"12px 14px",
      background:"var(--panel)"}}>
      <div style={{display:"flex",gap:6,marginBottom:10,alignItems:"center",flexWrap:"wrap"}}>
        <select value={String(layer?.id||"")} onChange={e=>onConfigChange({layerId:e.target.value})}
          style={{...ss(),flex:1,minWidth:80}}>
          {layers.map(l=><option key={l.id} value={String(l.id)}>{l.name}</option>)}
        </select>
        <select value={field||""} onChange={e=>onConfigChange({field:e.target.value})}
          style={{...ss(),flex:1,minWidth:80}}>
          <option value="">Choose a field</option>
          {fields.map(f=><option key={f} value={f}>{f}</option>)}
        </select>
        <select value={chartType||"bar"} onChange={e=>onConfigChange({chartType:e.target.value})}
          style={{...ss(),width:78}}>
          {[["bar","Bars"],["pie","Pie"],["donut","Donut"],["line","Line"],["area","Area"],["table","Table"]].map(([t,l])=><option key={t} value={t}>{l}</option>)}
        </select>
        {geomType==="Polygon"&&(
          <button onClick={()=>onConfigChange({chartMode:effectiveMode==="area"?"count":"area"})}
            style={{...ss(),fontWeight:600,fontSize:15,
              background:effectiveMode==="area"?"var(--accent-soft)":"var(--panel2)",
              border:`1px solid ${effectiveMode==="area"?"var(--accent)":"var(--border)"}`,
              color:effectiveMode==="area"?"var(--accent)":"var(--text-muted)"}}>
            {effectiveMode==="area"?"Area":"Count"}
          </button>
        )}
      </div>
      <ChartTitle field={field} mode={chartMode||"count"} unit={built?.unit} all={allData}/>
      <div style={{maxHeight:380,overflowY:"auto"}}>
        <ChartBody built={built} chartType={chartType} field={field} chartKey={chartKey} isDark={isDark} animKey={applyFilters} height={240}/>
      </div>
    </div>
  );
}

function TableWidget({built}){
  if(!built) return <EmptyMsg>No data</EmptyMsg>;
  const{labels,values,colors,unit,percentages}=built;
  return(
    <div>
      <table style={{width:"100%",borderCollapse:"collapse",fontSize:16}}>
        <thead>
          <tr style={{borderBottom:"1px solid var(--border)",position:"sticky",top:0,background:"var(--panel)"}}>
            {["Class",unit==="features"?"Count":unit,"%",""].map(h=>(
              <th key={h} style={{padding:"6px 6px",textAlign:h==="Class"?"left":"right",
                color:"var(--text-muted)",fontWeight:600,fontSize:15,
                fontFamily:"var(--font-ui)"}}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {labels.map((val,i)=>(
            <tr key={val} style={{borderBottom:"1px solid var(--border)"}}
              onMouseEnter={e=>e.currentTarget.style.background="var(--hover)"}
              onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
              <td style={{padding:"8px 6px",display:"flex",alignItems:"center",gap:8}}>
                <span style={{width:10,height:10,borderRadius:2,background:colors[i],flexShrink:0,display:"inline-block"}}/>
                <span style={{color:"var(--text)",overflow:"hidden",textOverflow:"ellipsis",
                  whiteSpace:"nowrap",maxWidth:120,fontFamily:"var(--font-ui)"}}>{val}</span>
              </td>
              <td style={{padding:"6px 10px",textAlign:"right",color:"var(--text)",
                fontFamily:"var(--font-mono)",fontVariantNumeric:"tabular-nums"}}>
                {fmtNum(values[i])}
              </td>
              <td style={{padding:"6px 10px",textAlign:"right",color:"var(--text-muted)",fontFamily:"var(--font-mono)"}}>
                {percentages[i]}%
              </td>
              <td style={{padding:"6px 0 6px 6px",width:46}}>
                <div style={{height:4,borderRadius:3,background:"var(--border)",overflow:"hidden"}}>
                  <div style={{height:"100%",width:`${percentages[i]}%`,background:colors[i],borderRadius:3}}/>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ═══════════════════════════════════════════
   LEGEND WIDGET  (standalone panel)
═══════════════════════════════════════════ */
function LegendWidget({layers,visibleFeatsByLayer,config,onConfigChange,customColorMap}){
  const {layerId,field}=config;
  const layer=layers.find(l=>String(l.id)===String(layerId))||layers[0];
  const geomType=detectGeomType(layer?.geojson);
  const fields=Object.keys(layer?.geojson?.features?.[0]?.properties||{});
  const colorMap=useMemo(()=>classColours(layer?.geojson?.features||[],field,customColorMap?.[String(layer?.id)]),[layer,field,customColorMap]);
  const shapeMap=useMemo(()=>{
    const vals=Object.keys(colorMap);
    const m={};vals.forEach((v,i)=>{m[v]=POINT_SHAPES[i%POINT_SHAPES.length];});return m;
  },[colorMap]);
  const visibleFeats=visibleFeatsByLayer[String(layer?.id)]||[];

  return(
    <div style={{height:"100%",display:"flex",flexDirection:"column",overflow:"hidden"}}>
      <div style={{display:"flex",gap:6,padding:"8px 12px",borderBottom:"1px solid var(--border)",flexShrink:0}}>
        <select value={String(layer?.id||"")} onChange={e=>onConfigChange({layerId:e.target.value})}
          style={{...ss(),flex:1,fontSize:15,padding:"4px 6px"}}>
          {layers.map(l=><option key={l.id} value={String(l.id)}>{l.name}</option>)}
        </select>
        <select value={field||""} onChange={e=>onConfigChange({field:e.target.value})}
          style={{...ss(),flex:1,fontSize:15,padding:"4px 6px"}}>
          <option value="">Choose a field</option>
          {fields.map(f=><option key={f} value={f}>{f}</option>)}
        </select>
      </div>
      <div style={{flex:1,overflowY:"auto",padding:"10px 12px"}}>
        {!field||Object.keys(colorMap).length===0
          ?<EmptyMsg>Choose a layer and a field.</EmptyMsg>
          :Object.entries(colorMap).map(([val,col])=>{
            const shape=shapeMap[val]||"circle";
            const cnt=visibleFeats.filter(f=>String(f.properties?.[field])===val).length;
            return(
              <div key={val} style={{display:"flex",alignItems:"center",gap:8,
                padding:"5px 0",borderBottom:"1px solid var(--border)"}}>
                <span dangerouslySetInnerHTML={{__html:legendSwatch(geomType,col,shape,22,14)}}
                  style={{flexShrink:0,display:"flex",alignItems:"center"}}/>
                <span style={{flex:1,fontSize:15,color:"var(--text)",overflow:"hidden",
                  textOverflow:"ellipsis",whiteSpace:"nowrap",fontFamily:"var(--font-ui)"}}>{val}</span>
                <span style={{fontSize:13,color:"var(--text-muted)",fontFamily:"var(--font-mono)",flexShrink:0}}>{cnt}</span>
              </div>
            );
          })
        }
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════
   NORTH ARROW
═══════════════════════════════════════════ */
function NorthArrow(){
  return(
    <div style={{position:"absolute",right:14,top:12,zIndex:500,
      width:40,height:46,background:"var(--bg)",border:"1px solid var(--border)",
      borderRadius:4,display:"flex",alignItems:"center",justifyContent:"center"}}>
      <svg width="30" height="36" viewBox="0 0 30 36" aria-label="North">
        <polygon points="15,2 21,20 15,16 9,20" fill="var(--text)"/>
        <text x="15" y="34" textAnchor="middle" fontSize="14" fontWeight="600" fill="var(--text)" fontFamily="var(--font-ui)">N</text>
      </svg>
    </div>
  );
}

/* ═══════════════════════════════════════════
   GEOLOCATION BUTTON
═══════════════════════════════════════════ */
function GeolocateButton({mapRef}){
  const [loading,setLoading]=useState(false);
  const [active,setActive]=useState(false);
  const markerRef=useRef(null);

  const locate=()=>{
    if(!navigator.geolocation){alert("Geolocation not supported by your browser.");return;}
    setLoading(true);
    navigator.geolocation.getCurrentPosition(pos=>{
      setLoading(false);setActive(true);
      const {latitude:lat,longitude:lng}=pos.coords;
      if(!mapRef.current) return;
      const L=window.L;
      if(markerRef.current){markerRef.current.remove();markerRef.current=null;}
      mapRef.current.setView([lat,lng],15);
      markerRef.current=L.circleMarker([lat,lng],{
        radius:10,color:MAP_MARK,fillColor:MAP_MARK,fillOpacity:0.35,weight:3,
      }).addTo(mapRef.current)
        .bindPopup(`<div><strong>You are here</strong><br/><span style="color:var(--text-muted)">${lat.toFixed(5)}, ${lng.toFixed(5)}</span></div>`)
        .openPopup();
      setTimeout(()=>setActive(false),3000);
    },err=>{
      setLoading(false);
      const msgs={1:"Location access denied.",2:"Location unavailable.",3:"Location request timed out."};
      alert(msgs[err.code]||"Location error.");
    },{enableHighAccuracy:true,timeout:10000,maximumAge:60000});
  };

  return(
    <button onClick={locate} title="Go to my location"
      style={{width:40,height:40,borderRadius:4,
        background:active?"var(--accent-soft)":loading?"var(--panel2)":"var(--panel)",
        border:`1px solid ${active?"var(--accent)":"var(--border)"}`,
        cursor:loading?"not-allowed":"pointer",display:"flex",
        alignItems:"center",justifyContent:"center",
        color:active?"var(--accent)":"var(--text-muted)",transition:"all 0.15s"}}
      disabled={loading}>
      {loading
        ?<div style={{width:14,height:14,border:"2px solid var(--accent)",borderTopColor:"transparent",borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>
        :<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="7"/>
        </svg>
      }
    </button>
  );
}

/* ═══════════════════════════════════════════
   GEOCODER
═══════════════════════════════════════════ */
function GeocoderSearch({mapRef}){
  const [open,setOpen]=useState(false);
  const [q,setQ]=useState("");
  const [results,setResults]=useState([]);
  const [loading,setLoading]=useState(false);
  const timer=useRef(null),inputRef=useRef(null);

  useEffect(()=>{if(open)setTimeout(()=>inputRef.current?.focus(),80);},[open]);

  useEffect(()=>{
    clearTimeout(timer.current);
    if(q.trim().length<2){setResults([]);return;}
    setLoading(true);
    timer.current=setTimeout(async()=>{
      try{
        const res=await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=6&addressdetails=1`,{headers:{"Accept-Language":"en"}});
        setResults(await res.json());
      }catch{setResults([]);}
      finally{setLoading(false);}
    },400);
  },[q]);

  const goTo=r=>{
    if(!mapRef.current) return;
    const L=window.L,lat=+r.lat,lon=+r.lon;
    mapRef.current.setView([lat,lon],14);
    const m=L.circleMarker([lat,lon],{radius:8,color:MAP_MARK,fillColor:MAP_MARK,fillOpacity:1,weight:2}).addTo(mapRef.current);
    m.bindPopup(`<div><strong>${esc(r.display_name.split(",")[0])}</strong><br/><span style="color:var(--text-muted)">${esc(r.display_name.split(",").slice(1,3).join(","))}</span></div>`).openPopup();
    setTimeout(()=>m.remove(),8000);
    setOpen(false);setQ("");setResults([]);
  };

  return(
    <div style={{position:"relative"}}>
      <button onClick={()=>setOpen(p=>!p)} title="Search location"
        style={{width:40,height:40,borderRadius:4,background:open?"var(--accent-soft)":"var(--panel)",
          border:`1px solid ${open?"var(--accent)":"var(--border)"}`,cursor:"pointer",
          display:"flex",alignItems:"center",justifyContent:"center",
          color:open?"var(--accent)":"var(--text-muted)",transition:"all 0.15s"}}>
        <Icon name="search" size={15} color={open?"var(--accent)":"var(--text-muted)"}/>
      </button>
      {open&&(
        <div style={{position:"absolute",bottom:46,right:0,width:300,
          background:"var(--panel)",border:"1px solid var(--border)",
          borderRadius:4,overflow:"hidden",boxShadow:"0 8px 28px var(--shadow)",zIndex:700}}>
          <div style={{padding:"10px 12px",borderBottom:"1px solid var(--border)",
            display:"flex",alignItems:"center",gap:8}}>
            <Icon name="search" size={14} color="var(--text-muted)"/>
            <input ref={inputRef} value={q} onChange={e=>setQ(e.target.value)}
              placeholder="Search places…"
              style={{flex:1,background:"transparent",border:"none",outline:"none",
                color:"var(--text)",fontSize:16,fontFamily:"var(--font-ui)"}}/>
            {loading&&<div style={{width:13,height:13,border:"2px solid var(--accent)",
              borderTopColor:"transparent",borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>}
            {!loading&&q&&<button onClick={()=>{setQ("");setResults([]);}}
              style={{background:"none",border:"none",cursor:"pointer",color:"var(--text-muted)",padding:0}}>
              <Icon name="x" size={13}/>
            </button>}
          </div>
          {results.length>0&&(
            <div style={{maxHeight:220,overflowY:"auto"}}>
              {results.map((r,i)=>(
                <button key={i} onClick={()=>goTo(r)}
                  style={{display:"flex",alignItems:"flex-start",gap:10,width:"100%",
                    padding:"10px 14px",background:"transparent",border:"none",
                    borderBottom:"1px solid var(--border)",cursor:"pointer",textAlign:"left"}}
                  onMouseEnter={e=>e.currentTarget.style.background="var(--hover)"}
                  onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
                  <Icon name="pin" size={14} color="var(--accent)"/>
                  <div>
                    <div style={{fontSize:15,fontWeight:600,color:"var(--text)",
                      fontFamily:"var(--font-ui)"}}>{r.display_name.split(",")[0]}</div>
                    <div style={{fontSize:15,color:"var(--text-muted)",marginTop:2,
                      fontFamily:"var(--font-ui)"}}>{r.display_name.split(",").slice(1,4).join(", ")}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
          {results.length===0&&q.trim().length>=2&&!loading&&(
            <div style={{padding:"16px 14px",fontSize:15,color:"var(--text-muted)",textAlign:"center",fontFamily:"var(--font-ui)"}}>No results found</div>
          )}
          {q.trim().length<2&&(
            <div style={{padding:"14px",fontSize:15,color:"var(--text-muted)",fontFamily:"var(--font-ui)",lineHeight:1.6}}>
              Search for a place, a mine site or coordinates.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════
   SYMBOL EDITOR MODAL
═══════════════════════════════════════════ */
function SymbolEditor({layer,customColorMap={},customShapeMap={},customOpacityMap={},customSizeMap={},
  customOutlineColorMap={},customOutlineWidthMap={},customHollowMap={},primaryField,imagery,
  onColorChange,onShapeChange,onOpacityChange,onSizeChange,
  onOutlineColorChange,onOutlineWidthChange,onHollowChange,onClose}){
  const geomType=detectGeomType(layer?.geojson);
  const isPoint=geomType==="Point",isPoly=geomType==="Polygon",isLine=geomType==="Line";
  const baseColorMap=useMemo(()=>buildColorMap(layer?.geojson?.features||[],primaryField),[layer,primaryField]);
  const cats=Object.keys(baseColorMap);
  const getColor=cat=>customColorMap[cat]||baseColorMap[cat]||NO_CLASS;
  const getOutline=cat=>customOutlineColorMap[cat]||(isPoly&&imagery?"#ffffff":getColor(cat));
  const isHollow=cat=>!!customHollowMap[cat];

  // Global size shortcut for points
  const [globalSize,setGlobalSize]=useState(16);
  const applyGlobalSize=sz=>{setGlobalSize(sz);cats.forEach(cat=>onSizeChange(cat,sz));};

  const ColSwatch=({color,onChange,title=""})=>(
    <div title={title} style={{position:"relative",width:40,height:40,borderRadius:4,
      background:color,border:"1px solid var(--border)",overflow:"hidden",cursor:"pointer",flexShrink:0}}>
      <input type="color" value={color} onChange={e=>onChange(e.target.value)}
        style={{opacity:0,position:"absolute",inset:0,width:"100%",height:"100%",cursor:"pointer",padding:0}}/>
    </div>
  );

  return(
    <Modal title="Colours and symbols" subtitle={`${layer?.name||""} (${geomType.toLowerCase()} layer)`} onClose={onClose} width={700}>
      {/* Global point size */}
      {isPoint&&(
        <div style={{padding:"10px 18px",borderBottom:"1px solid var(--border)",
          display:"flex",alignItems:"center",gap:12,background:"var(--panel2)"}}>
          <span style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",
            fontFamily:"var(--font-ui)",whiteSpace:"nowrap"}}>All sizes</span>
          <input type="range" min="6" max="48" step="1" value={globalSize}
            onChange={e=>applyGlobalSize(+e.target.value)} style={{flex:1}}/>
          <span style={{fontSize:13,fontWeight:600,color:"var(--accent)",
            minWidth:32,textAlign:"right",fontFamily:"var(--font-mono)"}}>{globalSize}px</span>
          <div style={{width:globalSize,height:globalSize,borderRadius:"50%",
            background:"var(--accent)",flexShrink:0,transition:"all 0.1s"}}/>
        </div>
      )}
      {/* Column headers */}
      <div style={{display:"grid",
        gridTemplateColumns:isPoint
          ?"minmax(0,1fr) 100px 52px 60px 120px 120px"
          :"minmax(0,1fr) 92px 52px 60px 120px 120px",
        gap:14,padding:"9px 18px",borderBottom:"1px solid var(--border)",
        fontSize:15,color:"var(--text-muted)",fontWeight:600,fontFamily:"var(--font-ui)"}}>
        <span>Class</span>
        <span>{isPoint?"Shape":"Fill"}</span>
        <span>Colour</span>
        <span>Outline</span>
        <span>{isPoint?"Size, px":"Outline width, px"}</span>
        <span>Opacity</span>
      </div>
      <div style={{overflowY:"auto",flex:1}}>
        {cats.length===0?<EmptyMsg>Choose a field first.</EmptyMsg>
          :cats.map(cat=>{
          const sz=customSizeMap[cat]||globalSize||16;
          const hollow=isHollow(cat);
          const outW=customOutlineWidthMap[cat]??(isLine?2.5:1.5);
          return(
          <div key={cat} style={{display:"grid",
            gridTemplateColumns:isPoint
              ?"minmax(0,1fr) 100px 52px 60px 120px 120px"
              :"minmax(0,1fr) 92px 52px 60px 120px 120px",
            gap:14,padding:"8px 18px",borderBottom:"1px solid var(--border)",alignItems:"center"}}>

            {/* Class label with preview */}
            <div style={{display:"flex",alignItems:"center",gap:8,minWidth:0}}>
              <span dangerouslySetInnerHTML={{__html:legendSwatch(geomType,hollow?"transparent":getColor(cat),customShapeMap[cat]||"circle",22,13)}}
                style={{flexShrink:0,display:"flex",alignItems:"center"}}/>
              <span style={{fontSize:15,color:"var(--text)",overflow:"hidden",
                textOverflow:"ellipsis",whiteSpace:"nowrap",fontFamily:"var(--font-ui)"}}>{cat}</span>
            </div>

            {/* Shape (points) OR Hollow toggle (polygon/line) */}
            {isPoint?(
              <select value={customShapeMap[cat]||"circle"} onChange={e=>onShapeChange(cat,e.target.value)}
                style={ss({fontSize:15,padding:"3px 5px"})}>
                {POINT_SHAPES.map(s=><option key={s} value={s}>{s}</option>)}
              </select>
            ):(
              <button onClick={()=>onHollowChange(cat,!hollow)} title={hollow?"Click to fill":"Click for no fill (hollow)"}
                style={{padding:"4px 8px",borderRadius:4,fontSize:15,fontWeight:600,cursor:"pointer",
                  fontFamily:"var(--font-ui)",border:"1px solid var(--border)",
                  background:hollow?"transparent":"var(--panel3)",
                  color:hollow?"var(--text-muted)":"var(--text)"}}>
                {hollow?"No fill":"Filled"}
              </button>
            )}

            {/* Fill color picker (shown for all, greyed out when hollow) */}
            <div style={{opacity:hollow?0.3:1}}>
              <ColSwatch color={getColor(cat)} onChange={v=>{onColorChange(cat,v);}} title="Fill colour"/>
            </div>

            {/* Outline color picker */}
            <div>
              <ColSwatch color={getOutline(cat)} onChange={v=>onOutlineColorChange(cat,v)} title="Outline colour"/>
            </div>

            {/* Size (points) OR outline width (poly/line) */}
            {isPoint?(
              <div style={{display:"flex",alignItems:"center",gap:4}}>
                <input type="range" min="6" max="48" step="1" value={sz}
                  onChange={e=>onSizeChange(cat,+e.target.value)} style={{flex:1}}/>
                <span style={{fontSize:13,color:"var(--text-muted)",minWidth:18,
                  textAlign:"right",fontFamily:"var(--font-mono)"}}>{sz}</span>
              </div>
            ):(
              <div style={{display:"flex",alignItems:"center",gap:3}}>
                <input type="range" min="0.5" max="8" step="0.5" value={outW}
                  onChange={e=>onOutlineWidthChange(cat,+e.target.value)} style={{flex:1}}/>
                <span style={{fontSize:13,color:"var(--text-muted)",minWidth:16,
                  textAlign:"right",fontFamily:"var(--font-mono)"}}>{outW}</span>
              </div>
            )}

            {/* Opacity (greyed when hollow for polygons) */}
            <div style={{display:"flex",alignItems:"center",gap:4,opacity:(hollow&&isPoly)?0.3:1}}>
              <input type="range" min="0" max="1" step="0.05"
                value={customOpacityMap[cat]??0.85}
                onChange={e=>onOpacityChange(cat,+e.target.value)} style={{flex:1}}/>
              <span style={{fontSize:13,color:"var(--text-muted)",minWidth:24,
                textAlign:"right",fontFamily:"var(--font-mono)"}}>
                {Math.round((customOpacityMap[cat]??0.85)*100)}%
              </span>
            </div>
          </div>
        )})}
      </div>
    </Modal>
  );
}

/* ═══════════════════════════════════════════
   FILTER SYSTEM v2
   Data model:
   filters = [
     {
       id, layerId:"all"|layerId,
       groupOp:"AND"|"OR",   ← how rules within this group combine
       rules:[
         {id, field, op:"="|"≠"|"in"|"not_in"|"contains"|">"|"<"|">="|"<=", val, vals:[]}
       ]
     }
   ]
   Groups are always joined by AND between each other.
═══════════════════════════════════════════ */

/* Evaluate a single rule against a feature */
function evalRule(rule,props){
  const raw=props?.[rule.field];
  const v=raw==null?"":String(raw);
  const rv=String(rule.val??"");
  switch(rule.op){
    case "=":       return v===rv;
    case "≠":       return v!==rv;
    case "in":      return (rule.vals||[]).map(String).includes(v);
    case "not_in":  return !(rule.vals||[]).map(String).includes(v);
    case "contains":return v.toLowerCase().includes(rv.toLowerCase());
    case "starts":  return v.toLowerCase().startsWith(rv.toLowerCase());
    case ">":       return parseFloat(v)>parseFloat(rv);
    case "<":       return parseFloat(v)<parseFloat(rv);
    case ">=":      return parseFloat(v)>=parseFloat(rv);
    case "<=":      return parseFloat(v)<=parseFloat(rv);
    default:        return true;
  }
}

/* Evaluate a filter group against a feature */
function evalGroup(group,feature,layerId){
  if(!group.rules?.length) return true;
  if(group.layerId!=="all"&&String(group.layerId)!==String(layerId)) return true;
  const props=feature.properties||{};
  if(group.groupOp==="OR") return group.rules.some(r=>evalRule(r,props));
  return group.rules.every(r=>evalRule(r,props));
}

/* Apply all filter groups to a feature — groups are AND-combined */
function passesAllFilters(filters,feature,layerId){
  if(!filters?.length) return true;
  return filters.every(g=>evalGroup(g,feature,layerId));
}

const FILTER_OPS=[
  {op:"in",     label:"is any of"},
  {op:"not_in", label:"is none of"},
  {op:"=",      label:"equals exactly"},
  {op:"≠",      label:"does not equal"},
  {op:"contains",label:"contains text"},
  {op:">",      label:"greater than  >"},
  {op:"<",      label:"less than  <"},
  {op:">=",     label:"at least  ≥"},
  {op:"<=",     label:"at most  ≤"},
];

function FilterRuleRow({rule,features,fields,onChange,onRemove}){
  const uniqueVals=useMemo(()=>{
    if(!rule.field||!features?.length) return [];
    return[...new Set(features.map(f=>String(f.properties?.[rule.field]??"")).filter(Boolean))].sort().slice(0,80);
  },[rule.field,features]);

  const isMulti=rule.op==="in"||rule.op==="not_in";
  const selected=rule.vals||[];

  const toggleVal=v=>{
    const next=selected.includes(v)?selected.filter(x=>x!==v):[...selected,v];
    onChange({...rule,vals:next});
  };

  return(
    <div style={{background:"var(--panel2)",border:"1px solid var(--border)",borderRadius:4,
      padding:"10px 12px",marginBottom:8}}>
      <div style={{display:"flex",gap:6,marginBottom:isMulti&&uniqueVals.length?8:0,flexWrap:"wrap"}}>
        {/* Field selector */}
        <select value={rule.field} onChange={e=>onChange({...rule,field:e.target.value,val:"",vals:[]})}
          style={{...ss(),flex:"1 1 110px"}}>
          {fields.map(f=><option key={f} value={f}>{f}</option>)}
        </select>
        {/* Operator */}
        <select value={rule.op} onChange={e=>onChange({...rule,op:e.target.value,val:"",vals:[]})}
          style={{...ss(),flex:"0 0 110px"}}>
          {FILTER_OPS.map(o=><option key={o.op} value={o.op}>{o.label}</option>)}
        </select>
        {/* Single value picker */}
        {!isMulti&&(
          <select value={rule.val} onChange={e=>onChange({...rule,val:e.target.value})}
            style={{...ss(),flex:"1 1 110px"}}>
            <option value="">Choose a value</option>
            {uniqueVals.map(v=><option key={v} value={v}>{v}</option>)}
          </select>
        )}
        <button onClick={onRemove}
          style={{flex:"0 0 30px",height:32,background:"none",border:"1px solid var(--border)",
            borderRadius:4,cursor:"pointer",color:"var(--danger)",display:"flex",
            alignItems:"center",justifyContent:"center"}}>
          <Icon name="x" size={13}/>
        </button>
      </div>
      {/* Multi-value chips for "is any of" / "is none of" */}
      {isMulti&&uniqueVals.length>0&&(
        <div style={{display:"flex",flexWrap:"wrap",gap:5,maxHeight:120,overflowY:"auto",
          padding:"4px 0",borderTop:"1px solid var(--border)",marginTop:2}}>
          {uniqueVals.map(v=>{
            const active=selected.includes(v);
            return(
              <button key={v} onClick={()=>toggleVal(v)}
                style={{padding:"3px 10px",borderRadius:4,fontSize:15,fontWeight:active?600:500,
                  cursor:"pointer",fontFamily:"var(--font-ui)",
                  background:active?"var(--accent-soft)":"var(--panel3)",
                  color:active?"var(--accent)":"var(--text-muted)",
                  border:`1px solid ${active?"var(--accent)":"var(--border)"}`,
                  transition:"all 0.1s"}}>
                {v}
              </button>
            );
          })}
        </div>
      )}
      {isMulti&&selected.length>0&&(
        <div style={{marginTop:6,fontSize:15,color:"var(--text-muted)",fontFamily:"var(--font-ui)"}}>
          {selected.length} value{selected.length>1?"s":""} selected
        </div>
      )}
    </div>
  );
}

function FilterGroupCard({group,layers,activeLayerFeatures,allLayerFeatures,onChange,onRemove,index}){
  const layer=layers.find(l=>String(l.id)===String(group.layerId));
  const features=group.layerId==="all"?activeLayerFeatures
    :(allLayerFeatures[String(group.layerId)]||activeLayerFeatures);
  const fields=useMemo(()=>Object.keys(features?.[0]?.properties||{}),[features]);

  const addRule=()=>{
    const f=fields[0]||"";
    onChange({...group,rules:[...group.rules,{id:Date.now(),field:f,op:"in",val:"",vals:[]}]});
  };
  const updateRule=(id,patch)=>onChange({...group,rules:group.rules.map(r=>r.id===id?{...r,...patch}:r)});
  const removeRule=id=>onChange({...group,rules:group.rules.filter(r=>r.id!==id)});

  const isOR=group.groupOp==="OR";

  return(
    <div style={{border:"1px solid var(--border)",
      borderRadius:4,marginBottom:12,overflow:"hidden"}}>
      {/* Group header — plain language */}
      <div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 12px",
        background:"var(--panel3)",borderBottom:"1px solid var(--border)",flexWrap:"wrap"}}>
        {/* Show/hide label */}
        <span style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",
          fontFamily:"var(--font-ui)",background:"var(--panel2)",
          padding:"2px 8px",borderRadius:4,border:"1px solid var(--border)"}}>
          {index===0?"Show":"And also"}
        </span>
        {/* Layer scope pill */}
        <span style={{fontSize:15,color:"var(--text-muted)",fontFamily:"var(--font-ui)"}}>features in</span>
        <select value={group.layerId} onChange={e=>onChange({...group,layerId:e.target.value})}
          style={{...ss(),fontSize:15,padding:"3px 8px",flex:"1 1 100px",minWidth:80}}>
          <option value="all">all layers</option>
          {layers.map(l=><option key={l.id} value={String(l.id)}>{l.name}</option>)}
        </select>
        {/* Match mode */}
        <span style={{fontSize:15,color:"var(--text-muted)",fontFamily:"var(--font-ui)"}}>matching</span>
        <div style={{display:"flex",borderRadius:4,overflow:"hidden",border:"1px solid var(--border)",flexShrink:0}}>
          {[["OR","any rule"],["AND","all rules"]].map(([op,lbl])=>(
            <button key={op} onClick={()=>onChange({...group,groupOp:op})}
              title={op==="OR"?"Feature passes if ANY rule matches":"Feature passes only if ALL rules match"}
              style={{padding:"3px 10px",fontSize:15,fontWeight:600,border:"none",cursor:"pointer",
                fontFamily:"var(--font-ui)",
                background:group.groupOp===op?"var(--accent-soft)":"var(--panel2)",
                color:group.groupOp===op?"var(--accent)":"var(--text-muted)"}}>
              {lbl}
            </button>
          ))}
        </div>
        <button onClick={onRemove} title="Remove this filter group"
          style={{background:"none",border:"none",cursor:"pointer",color:"var(--danger)",
            padding:2,marginLeft:"auto"}}>
          <Icon name="x" size={14}/>
        </button>
      </div>
      {/* Rules list */}
      <div style={{padding:"10px 12px 4px"}}>
        {group.rules.length===0
          ?<div style={{fontSize:15,color:"var(--text-muted)",padding:"8px 0",
              fontFamily:"var(--font-ui)"}}>
              No rules yet.
            </div>
          :group.rules.map((rule,ri)=>(
            <div key={rule.id}>
              {ri>0&&(
                <div style={{display:"flex",alignItems:"center",gap:6,margin:"4px 0"}}>
                  <div style={{flex:1,height:1,background:"var(--border)"}}/>
                  <span style={{fontSize:15,fontWeight:600,
                    color:isOR?"var(--accent)":"var(--text-muted)",
                    fontFamily:"var(--font-ui)",padding:"0 6px"}}>
                    {isOR?"OR":"AND"}
                  </span>
                  <div style={{flex:1,height:1,background:"var(--border)"}}/>
                </div>
              )}
              <FilterRuleRow
                rule={rule} features={features} fields={fields}
                onChange={p=>updateRule(rule.id,p)}
                onRemove={()=>removeRule(rule.id)}
              />
            </div>
          ))
        }
        <button onClick={addRule}
          style={{width:"100%",padding:"7px",border:"1px dashed var(--border)",borderRadius:4,
            background:"none",cursor:"pointer",color:"var(--text-muted)",fontSize:15,
            fontFamily:"var(--font-ui)",marginBottom:8,
            display:"flex",alignItems:"center",justifyContent:"center",gap:6}}>
          <Icon name="plus" size={12}/> Add rule
        </button>
      </div>
    </div>
  );
}

function FilterPanel({layers,features,allLayerFeatures,filters,onFiltersChange,onClose}){
  const activeCount=useMemo(()=>{
    let n=0;
    filters.forEach(g=>g.rules.forEach(r=>{
      if(r.op==="in"||r.op==="not_in"?r.vals?.length:r.val) n++;
    }));
    return n;
  },[filters]);

  const addGroup=()=>onFiltersChange([...filters,{
    id:Date.now(),layerId:"all",groupOp:"OR",
    rules:[{id:Date.now()+1,field:Object.keys(features?.[0]?.properties||{})[0]||"",
            op:"in",val:"",vals:[]}]
  }]);

  const updateGroup=(id,patch)=>onFiltersChange(filters.map(g=>g.id===id?{...g,...patch}:g));
  const removeGroup=id=>onFiltersChange(filters.filter(g=>g.id!==id));

  return(
    <Modal title="Filter" onClose={onClose} width={480}>
      <div style={{padding:"10px 16px 0",flex:1,overflowY:"auto",maxHeight:"65vh"}}>
        {filters.length===0
          ?<div style={{padding:"8px 0 18px",fontSize:16,color:"var(--text-muted)"}}>
              No filters yet. Everything is shown.
            </div>
          :filters.map((g,i)=>(
            <FilterGroupCard key={g.id} group={g} index={i}
              layers={layers} activeLayerFeatures={features}
              allLayerFeatures={allLayerFeatures}
              onChange={p=>updateGroup(g.id,p)}
              onRemove={()=>removeGroup(g.id)}
            />
          ))
        }
        <button onClick={addGroup}
          style={{width:"100%",padding:"9px",border:"1px dashed var(--border)",borderRadius:4,
            background:"none",cursor:"pointer",color:"var(--text)",fontSize:15,
            fontFamily:"var(--font-ui)",fontWeight:600,marginBottom:12,
            display:"flex",alignItems:"center",justifyContent:"center",gap:7}}>
          <Icon name="plus" size={13}/> Add filter group
        </button>
      </div>
      {(filters.length>0)&&(
        <div style={{padding:"10px 16px",borderTop:"1px solid var(--border)",
          display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <span style={{fontSize:15,color:"var(--text-muted)",fontFamily:"var(--font-ui)",lineHeight:1.6}}>
            <strong style={{color:"var(--accent)"}}>{activeCount} rule{activeCount!==1?"s":""} active</strong>
            {" · multiple groups are combined with "}<strong>AND</strong>
          </span>
          <button onClick={()=>onFiltersChange([])}
            style={{fontSize:15,color:"var(--danger)",background:"none",border:"none",
              cursor:"pointer",fontFamily:"var(--font-ui)",flexShrink:0,marginLeft:8}}>
            Clear all
          </button>
        </div>
      )}
    </Modal>
  );
}

/* ═══════════════════════════════════════════
   ATTRIBUTE TABLE — spreadsheet-style grid
   Sort, search/filter, select + zoom-to-feature,
   bulk edit a field across the selection.
═══════════════════════════════════════════ */
const ATTR_PAGE_SIZE = 100;

function csvEscape(v){
  const s=String(v??"");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s;
}

function AttributeTable({layers,layerId,onLayerChange,onZoomToFeature,onBulkEdit,onDeleteFeatures,onClose,height,onHeightChange}){
  const layer=useMemo(()=>layers.find(l=>String(l.id)===String(layerId))||layers[0],[layers,layerId]);
  const features=layer?.geojson?.features||[];
  const fields=useMemo(()=>Object.keys(features[0]?.properties||{}),[features]);

  const showArea=detectGeomType(layer?.geojson)==="Polygon";

  const [search,setSearch]=useState("");
  const [sortField,setSortField]=useState(null);
  const [sortDir,setSortDir]=useState("asc");
  const [selected,setSelected]=useState(()=>new Set());
  const [page,setPage]=useState(0);
  const [bulkOpen,setBulkOpen]=useState(false);
  const [bulkField,setBulkField]=useState("");
  const [bulkValue,setBulkValue]=useState("");
  const resizeRef=useRef(null);

  // Reset transient UI state whenever the active layer changes
  useEffect(()=>{
    setSelected(new Set());setPage(0);setSearch("");setSortField(null);setBulkOpen(false);
  },[layerId]);

  // Attach a stable original-index to each feature so sorting/filtering
  // never lose track of which row in the underlying layer.geojson.features
  // array a row corresponds to.
  const indexed=useMemo(()=>features.map((f,i)=>({f,i})),[features]);

  const filtered=useMemo(()=>{
    if(!search.trim()) return indexed;
    const q=search.toLowerCase();
    return indexed.filter(({f})=>Object.values(f.properties||{}).some(v=>String(v??"").toLowerCase().includes(q)));
  },[indexed,search]);

  const sorted=useMemo(()=>{
    if(!sortField) return filtered;
    const arr=[...filtered];
    arr.sort((a,b)=>{
      const av=a.f.properties?.[sortField], bv=b.f.properties?.[sortField];
      const an=parseFloat(av), bn=parseFloat(bv);
      const bothNumeric=av!==""&&bv!==""&&av!=null&&bv!=null&&!isNaN(an)&&!isNaN(bn);
      const cmp=bothNumeric?(an-bn):String(av??"").localeCompare(String(bv??""));
      return sortDir==="asc"?cmp:-cmp;
    });
    return arr;
  },[filtered,sortField,sortDir]);

  const totalPages=Math.max(1,Math.ceil(sorted.length/ATTR_PAGE_SIZE));
  const clampedPage=Math.min(page,totalPages-1);
  const pageRows=sorted.slice(clampedPage*ATTR_PAGE_SIZE,(clampedPage+1)*ATTR_PAGE_SIZE);

  const toggleSort=f=>{
    if(sortField===f) setSortDir(d=>d==="asc"?"desc":"asc");
    else{setSortField(f);setSortDir("asc");}
  };

  const toggleRow=i=>setSelected(p=>{const n=new Set(p);n.has(i)?n.delete(i):n.add(i);return n;});
  const pageAllSelected=pageRows.length>0&&pageRows.every(r=>selected.has(r.i));
  const togglePageAll=()=>setSelected(p=>{
    const n=new Set(p);
    if(pageAllSelected) pageRows.forEach(r=>n.delete(r.i));
    else pageRows.forEach(r=>n.add(r.i));
    return n;
  });
  const selectAllFiltered=()=>setSelected(new Set(sorted.map(r=>r.i)));
  const clearSelection=()=>setSelected(new Set());

  const applyBulkEdit=()=>{
    if(!bulkField||selected.size===0) return;
    onBulkEdit(String(layer.id),selected,bulkField,bulkValue);
    setBulkOpen(false);setBulkValue("");
  };

  const deleteSelected=()=>{
    if(!selected.size) return;
    if(!window.confirm(`Delete ${selected.size} selected feature${selected.size>1?"s":""}? This cannot be undone.`)) return;
    onDeleteFeatures(String(layer.id),selected);
    clearSelection();
  };

  const exportCSV=()=>{
    if(!fields.length) return;
    // Measured from the shapes, so it is right whatever unit the file's own fields use
    const areaName=fields.includes("geohub_area_ha")?"geohub_area_ha_measured":"geohub_area_ha";
    const rows=sorted.map(({f})=>[...fields.map(fld=>csvEscape(f.properties?.[fld])),...(showArea?[areaHa(f)]:[])].join(","));
    const csv=[[...fields,...(showArea?[areaName]:[])].map(csvEscape).join(","),...rows].join("\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8"});
    const a=document.createElement("a");
    a.href=URL.createObjectURL(blob);
    a.download=`${(layer?.name||"layer").replace(/[^a-z0-9_-]+/gi,"_")}.csv`;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };

  // Drag-to-resize the drawer height
  const startResize=e=>{
    e.preventDefault();
    const startY=e.clientY, startH=height;
    const move=ev=>onHeightChange(Math.min(Math.max(startH-(ev.clientY-startY),160),window.innerHeight*0.8));
    const up=()=>{window.removeEventListener("mousemove",move);window.removeEventListener("mouseup",up);};
    window.addEventListener("mousemove",move);window.addEventListener("mouseup",up);
  };

  const inp=extra=>({background:"var(--panel2)",border:"1px solid var(--border)",
    borderRadius:4,padding:"6px 10px",fontSize:15,color:"var(--text)",
    fontFamily:"var(--font-ui)",outline:"none",...extra});

  return(
    <div style={{height,flexShrink:0,display:"flex",flexDirection:"column",
      background:"var(--panel)",borderTop:"1px solid var(--border)",position:"relative",zIndex:80}}>
      {/* Drag handle */}
      <div onMouseDown={startResize} title="Drag to resize"
        style={{position:"absolute",top:-4,left:0,right:0,height:8,cursor:"ns-resize",zIndex:2}}/>

      {/* Header bar */}
      <div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 12px",
        borderBottom:"1px solid var(--border)",flexShrink:0,flexWrap:"wrap"}}>
        <Icon name="table" size={14} color="var(--accent)"/>
        <span style={{fontSize:15,fontWeight:600,color:"var(--text)",whiteSpace:"nowrap"}}>Attribute table</span>

        <select value={String(layer?.id||"")} onChange={e=>onLayerChange(e.target.value)}
          style={{...inp(),minWidth:120}}>
          {layers.filter(l=>l.type!=="tile").map(l=><option key={l.id} value={String(l.id)}>{l.name}</option>)}
        </select>

        <div style={{display:"flex",alignItems:"center",gap:6,background:"var(--panel2)",
          border:"1px solid var(--border)",borderRadius:4,padding:"4px 10px",minWidth:180}}>
          <Icon name="search" size={12} color="var(--text-muted)"/>
          <input value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}
            placeholder="Search all fields…"
            style={{flex:1,background:"transparent",border:"none",outline:"none",
              color:"var(--text)",fontSize:15,fontFamily:"var(--font-ui)"}}/>
          {search&&<button onClick={()=>setSearch("")}
            style={{background:"none",border:"none",cursor:"pointer",color:"var(--text-muted)",padding:0}}>
            <Icon name="x" size={11}/>
          </button>}
        </div>

        <span style={{fontSize:15,color:"var(--text-muted)",whiteSpace:"nowrap"}}>
          {sorted.length.toLocaleString()} of {features.length.toLocaleString()} rows
          {selected.size>0&&<strong style={{color:"var(--accent)"}}> · {selected.size} selected</strong>}
        </span>

        <div style={{marginLeft:"auto",display:"flex",gap:6,alignItems:"center"}}>
          {selected.size>0&&(
            <>
              <button onClick={()=>setBulkOpen(p=>!p)}
                style={{...ss(),fontSize:15,fontWeight:600,padding:"5px 10px",
                  background:bulkOpen?"var(--accent-soft)":"var(--panel2)",
                  color:bulkOpen?"var(--accent)":"var(--text-muted)",
                  border:`1px solid ${bulkOpen?"var(--accent)":"var(--border)"}`}}>
                <Icon name="edit2" size={11} color={bulkOpen?"var(--accent)":"var(--text-muted)"}/> Edit field
              </button>
              <button onClick={deleteSelected}
                style={{...ss(),fontSize:15,fontWeight:600,padding:"5px 10px",color:"var(--danger)"}}>
                <Icon name="trash" size={11} color="var(--danger)"/> Delete
              </button>
              <button onClick={clearSelection}
                style={{...ss(),fontSize:15,padding:"5px 10px"}}>
                Clear
              </button>
            </>
          )}
          <button onClick={exportCSV} title="Export visible rows as CSV"
            style={{...ss(),fontSize:15,fontWeight:600,padding:"5px 10px"}}>
            <Icon name="csv" size={12}/> CSV
          </button>
          <button onClick={onClose}
            style={{background:"none",border:"none",cursor:"pointer",color:"var(--text-muted)",padding:4}}>
            <Icon name="x" size={16}/>
          </button>
        </div>
      </div>

      {/* Bulk edit row */}
      {bulkOpen&&(
        <div style={{display:"flex",gap:8,alignItems:"center",padding:"8px 12px",
          borderBottom:"1px solid var(--border)",background:"var(--accent-soft)",flexShrink:0,flexWrap:"wrap"}}>
          <span style={{fontSize:15,color:"var(--text)",fontWeight:600}}>
            Set field for {selected.size} row{selected.size>1?"s":""}:
          </span>
          <select value={bulkField} onChange={e=>setBulkField(e.target.value)} style={{...inp(),minWidth:120}}>
            <option value="">Choose a field</option>
            {fields.map(f=><option key={f} value={f}>{f}</option>)}
          </select>
          <input value={bulkValue} onChange={e=>setBulkValue(e.target.value)}
            placeholder="new value" style={{...inp(),flex:1,minWidth:120}}/>
          <button onClick={applyBulkEdit} disabled={!bulkField}
            style={{padding:"6px 16px",borderRadius:4,border:"none",
              background:bulkField?"var(--accent)":"var(--border)",
              color:bulkField?"var(--accent)":"var(--text-muted)",
              cursor:bulkField?"pointer":"not-allowed",fontSize:15,fontWeight:600,fontFamily:"inherit"}}>
            Apply
          </button>
        </div>
      )}

      {/* Grid */}
      <div style={{flex:1,overflow:"auto"}}>
        {!layer||fields.length===0?(
          <EmptyMsg>No features on this layer yet</EmptyMsg>
        ):(
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:15}}>
            <thead>
              <tr style={{position:"sticky",top:0,background:"var(--panel2)",zIndex:1}}>
                <th style={{padding:"7px 10px",width:34,borderBottom:"1px solid var(--border)",
                  borderRight:"1px solid var(--border)"}}>
                  <input type="checkbox" checked={pageAllSelected} onChange={togglePageAll}
                    style={{cursor:"pointer"}}/>
                </th>
                <th style={{padding:"7px 10px",width:44,textAlign:"right",color:"var(--text-muted)",
                  fontSize:15,fontWeight:600,borderBottom:"1px solid var(--border)",
                  borderRight:"1px solid var(--border)"}}>#</th>
                <th style={{padding:"7px 10px",width:36,borderBottom:"1px solid var(--border)",
                  borderRight:"1px solid var(--border)"}}/>
                {fields.map(f=>(
                  <th key={f} onClick={()=>toggleSort(f)} tabIndex={0} aria-sort={sortField===f?(sortDir==="asc"?"ascending":"descending"):"none"}
                    onKeyDown={e=>{if(e.key==="Enter")toggleSort(f);}}
                    style={{padding:"7px 10px",textAlign:"left",color:"var(--text)",fontWeight:600,
                      fontSize:15,cursor:"pointer",
                      borderBottom:"1px solid var(--border)",borderRight:"1px solid var(--border)",
                      whiteSpace:"nowrap",userSelect:"none"}}>
                    <span style={{display:"flex",alignItems:"center",gap:4}}>
                      {f}
                      {sortField===f&&<Icon name={sortDir==="asc"?"arrowUp":"arrowDown"} size={10} color="var(--accent)"/>}
                    </span>
                  </th>
                ))}
                {showArea&&<th title="Measured from the shape on the map" style={{padding:"7px 10px",textAlign:"right",fontWeight:600,fontSize:15,whiteSpace:"nowrap",
                  borderBottom:"1px solid var(--border)"}}>Measured area, ha</th>}
              </tr>
            </thead>
            <tbody>
              {pageRows.map(({f,i})=>{
                const isSel=selected.has(i);
                return(
                  <tr key={i}
                    style={{background:isSel?"var(--accent-soft)":"transparent",cursor:"pointer"}}
                    onMouseEnter={e=>{if(!isSel)e.currentTarget.style.background="var(--hover)";}}
                    onMouseLeave={e=>{if(!isSel)e.currentTarget.style.background="transparent";}}>
                    <td style={{padding:"5px 10px",borderBottom:"1px solid var(--border)",
                      borderRight:"1px solid var(--border)"}} onClick={e=>e.stopPropagation()}>
                      <input type="checkbox" checked={isSel} onChange={()=>toggleRow(i)} style={{cursor:"pointer"}}/>
                    </td>
                    <td style={{padding:"5px 10px",textAlign:"right",color:"var(--text-muted)",
                      fontFamily:"var(--font-mono)",fontSize:13,borderBottom:"1px solid var(--border)",
                      borderRight:"1px solid var(--border)"}}>{i+1}</td>
                    <td style={{padding:"0 4px",borderBottom:"1px solid var(--border)",
                      borderRight:"1px solid var(--border)",textAlign:"center"}}
                      title="Zoom to feature">
                      <button className="geohub-icon-btn" aria-label="Zoom to feature" onClick={()=>onZoomToFeature(f)}><Icon name="target" size={16}/></button>
                    </td>
                    {fields.map(fld=>(
                      <td key={fld} onClick={()=>onZoomToFeature(f)}
                        style={{padding:"5px 10px",color:"var(--text)",whiteSpace:"nowrap",
                          overflow:"hidden",textOverflow:"ellipsis",maxWidth:220,
                          borderBottom:"1px solid var(--border)",borderRight:"1px solid var(--border)",
                          fontFamily:"var(--font-ui)"}}>
                        {String(f.properties?.[fld]??"")}
                      </td>
                    ))}
                    {showArea&&<td style={{padding:"5px 10px",textAlign:"right",fontFamily:"var(--font-mono)",fontSize:13,
                      borderBottom:"1px solid var(--border)"}}>{areaHa(f).toLocaleString(undefined,{maximumFractionDigits:4})}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Footer / pagination */}
      {totalPages>1&&(
        <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:10,
          padding:"6px 12px",borderTop:"1px solid var(--border)",flexShrink:0}}>
          <button onClick={()=>setPage(p=>Math.max(0,p-1))} disabled={clampedPage===0}
            style={{...ss({padding:"4px 10px",fontSize:15}),opacity:clampedPage===0?0.4:1}}>
            <Icon name="chevL" size={11}/>
          </button>
          <span style={{fontSize:13,color:"var(--text-muted)",fontFamily:"var(--font-mono)"}}>
            Page {clampedPage+1} / {totalPages}
          </span>
          <button onClick={()=>setPage(p=>Math.min(totalPages-1,p+1))} disabled={clampedPage>=totalPages-1}
            style={{...ss({padding:"4px 10px",fontSize:15}),opacity:clampedPage>=totalPages-1?0.4:1}}>
            <Icon name="chevR" size={11}/>
          </button>
          {sorted.length>ATTR_PAGE_SIZE&&(
            <button onClick={selectAllFiltered}
              style={{...ss({padding:"4px 10px",fontSize:15})}}>
              Select all {sorted.length.toLocaleString()} matching rows
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════
   CAPTURE MODAL — hands off to the OS's own
   native screenshot tool via the clipboard,
   instead of reconstructing pixels in canvas.
═══════════════════════════════════════════ */
function CaptureModal({projectTitle,onClose}){
  const [phase,setPhase]=useState("instructions"); // instructions | preview
  const [imgUrl,setImgUrl]=useState(null);
  const [imgSize,setImgSize]=useState({w:0,h:0});
  const [busy,setBusy]=useState(false);
  const [err,setErr]=useState("");

  const isMac=/Mac|iPhone|iPad|iPod/.test(navigator.platform||navigator.userAgent||"");
  const isSafari=/^((?!chrome|crios|android).)*safari/i.test(navigator.userAgent||"");

  const acceptBlob=useCallback(blob=>{
    if(!blob) return;
    const url=URL.createObjectURL(blob);
    const img=new Image();
    img.onload=()=>{
      setImgUrl(prev=>{if(prev) URL.revokeObjectURL(prev); return url;});
      setImgSize({w:img.naturalWidth,h:img.naturalHeight});
      setPhase("preview"); setErr("");
    };
    img.src=url;
  },[]);

  useEffect(()=>{
    const onPaste=e=>{
      const item=[...(e.clipboardData?.items||[])].find(i=>i.type.startsWith("image/"));
      if(item) acceptBlob(item.getAsFile());
    };
    window.addEventListener("paste",onPaste);
    return ()=>window.removeEventListener("paste",onPaste);
  },[acceptBlob]);

  useEffect(()=>()=>{if(imgUrl) URL.revokeObjectURL(imgUrl);},[imgUrl]);

  const [dragOver,setDragOver]=useState(false);
  const onDrop=e=>{
    e.preventDefault(); setDragOver(false);
    const file=[...(e.dataTransfer?.files||[])].find(f=>f.type.startsWith("image/"));
    if(file) acceptBlob(file);
    else setErr("That doesn't look like an image file — drop a screenshot (PNG/JPG).");
  };

  const grabFromClipboard=async()=>{
    setBusy(true); setErr("");
    try{
      if(!navigator.clipboard?.read){
        setErr("This browser can't read the clipboard on click — just press Ctrl/Cmd+V on your keyboard instead, right here.");
        return;
      }
      const items=await navigator.clipboard.read();
      let found=null;
      for(const item of items){
        const type=item.types.find(t=>t.startsWith("image/"));
        if(type){found=await item.getType(type);break;}
      }
      if(!found){setErr("No screenshot found on your clipboard yet. Take it first, then click this again.");return;}
      acceptBlob(found);
    }catch(e){setErr(e.message||"Couldn't read the clipboard — try Ctrl/Cmd+V instead.");}
    finally{setBusy(false);}
  };

  const download=()=>{
    const a=document.createElement("a");
    a.href=imgUrl;
    a.download=`${projectTitle||"geohub"}_capture.png`;
    a.click();
  };

  const saveAsPdf=()=>{
    if(!window.jspdf||!imgUrl) return;
    const img=new Image();
    img.onload=()=>{
      const pdf=new window.jspdf.jsPDF({orientation:img.width>=img.height?"landscape":"portrait",unit:"px",format:[img.width/2,img.height/2]});
      pdf.addImage(imgUrl,"PNG",0,0,img.width/2,img.height/2);
      pdf.save(`${projectTitle||"geohub"}_capture.pdf`);
    };
    img.src=imgUrl;
  };

  const retake=()=>{
    if(imgUrl) URL.revokeObjectURL(imgUrl);
    setImgUrl(null); setPhase("instructions"); setErr("");
  };

  return(
    <Modal title="Capture" subtitle="Uses your laptop's own native screenshot tool" onClose={onClose} width={400}>
      {phase==="instructions"&&(
        <div style={{padding:"16px 18px",display:"flex",flexDirection:"column",gap:14}}
          onDragOver={e=>{e.preventDefault();setDragOver(true);}}
          onDragLeave={()=>setDragOver(false)}
          onDrop={onDrop}>
          <div style={{fontSize:16,color:"var(--text)",lineHeight:1.7}}>
            Arrange the view the way you want it, then use your laptop's own screenshot tool:
          </div>

          {isMac?(
            <div style={{display:"flex",flexDirection:"column",gap:10}}>
              <div style={{background:"var(--panel2)",border:"1px solid var(--border)",borderRadius:4,padding:"10px 14px"}}>
                <div style={{fontSize:15,color:"var(--text-muted)",marginBottom:4}}>Recommended: copies straight to the clipboard</div>
                <div style={{fontSize:16,color:"var(--text)"}}>
                  Press <strong style={{color:"var(--accent)"}}>⌘ + Control + Shift + 4</strong>, drag over the area.
                </div>
              </div>
              <div style={{background:"var(--panel2)",border:"1px solid var(--border)",borderRadius:4,padding:"10px 14px"}}>
                <div style={{fontSize:15,color:"var(--text-muted)",marginBottom:4}}>Or save a file to your desktop</div>
                <div style={{fontSize:16,color:"var(--text)"}}>
                  Press <strong style={{color:"var(--accent)"}}>⌘ + Shift + 4</strong> (no Control) or <strong style={{color:"var(--accent)"}}>⌘ + Shift + 5</strong> for the on-screen toolbar. Then drag that file into this window (below).
                </div>
              </div>
            </div>
          ):(
            <div style={{background:"var(--panel2)",border:"1px solid var(--border)",borderRadius:4,padding:"10px 14px"}}>
              <div style={{fontSize:16,color:"var(--text)"}}>
                Press <strong style={{color:"var(--accent)"}}>Win + Shift + S</strong> and drag over the area.
              </div>
              <div style={{fontSize:15,color:"var(--text-muted)",marginTop:4}}>Snip &amp; Sketch copies your selection straight to the clipboard automatically.</div>
            </div>
          )}

          <div style={{fontSize:16,color:"var(--text)",lineHeight:1.7}}>
            Then come back here and press <strong style={{color:"var(--accent)"}}>Ctrl/Cmd+V</strong>
            {!isSafari&&<> — or click the button below</>}.
          </div>

          {isSafari&&(
            <div style={{fontSize:15,color:"var(--text-muted)",background:"var(--accent-soft)",borderRadius:4,padding:"8px 12px"}}>
              Safari can't grab the clipboard with a click — Ctrl/Cmd+V (or dragging in a saved file below) is the reliable way here.
            </div>
          )}

          {err&&<div style={{fontSize:15,color:"var(--danger)"}}>{err}</div>}

          {!isSafari&&(
            <button onClick={grabFromClipboard} disabled={busy}
              style={{padding:"12px 16px",borderRadius:4,border:"none",background:"var(--accent)",
                color:"var(--on-accent)",fontWeight:600,fontSize:16,cursor:busy?"not-allowed":"pointer",fontFamily:"inherit"}}>
              {busy?"Checking clipboard…":"Insert my screenshot"}
            </button>
          )}

          <div style={{border:`1px dashed ${dragOver?"var(--accent)":"var(--border)"}`,borderRadius:4,
            padding:"18px 14px",fontSize:15,
            color:dragOver?"var(--accent)":"var(--text-muted)",
            background:dragOver?"var(--accent-soft)":"transparent",transition:"all 0.12s"}}>
            …or drag a saved screenshot file in here
          </div>
        </div>
      )}
      {phase==="preview"&&(
        <div style={{padding:"16px 18px",display:"flex",flexDirection:"column",gap:12}}>
          <img src={imgUrl} alt="Captured screenshot" style={{width:"100%",borderRadius:4,border:"1px solid var(--border)",display:"block"}}/>
          <div style={{fontSize:15,color:"var(--text-muted)"}}>{imgSize.w}×{imgSize.h}px</div>
          <div style={{display:"flex",gap:8}}>
            <button onClick={download}
              style={{flex:1,padding:"11px",borderRadius:4,border:"1px solid var(--border)",
                background:"var(--panel2)",color:"var(--text)",fontWeight:600,fontSize:15,cursor:"pointer",fontFamily:"inherit"}}>
              Download PNG
            </button>
            <button onClick={saveAsPdf}
              style={{flex:1,padding:"11px",borderRadius:4,border:"1px solid var(--border)",
                background:"var(--panel2)",color:"var(--text)",fontWeight:600,fontSize:15,cursor:"pointer",fontFamily:"inherit"}}>
              Save as PDF
            </button>
          </div>
          <button onClick={retake}
            style={{background:"none",border:"none",color:"var(--text-muted)",fontSize:15,
              cursor:"pointer",textDecoration:"underline",fontFamily:"inherit"}}>
            Retake
          </button>
        </div>
      )}
    </Modal>
  );
}

/* ═══════════════════════════════════════════
   LAYOUT PICKER MODAL
═══════════════════════════════════════════ */
function LayoutPicker({onPick,onClose}){
  return(
    <Modal title="Dashboard layout" subtitle="Choose where the map and charts go" onClose={onClose} width={480}>
      <div style={{padding:20,display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
        {Object.entries(LAYOUT_TEMPLATES).map(([key,tpl])=>(
          <button key={key} onClick={()=>{onPick(key);onClose();}}
            style={{padding:"20px 16px",background:"var(--panel2)",
              border:"1px solid var(--border)",borderRadius:4,cursor:"pointer",
              textAlign:"left",fontFamily:"inherit"}}
            onMouseEnter={e=>{e.currentTarget.style.borderColor="var(--accent)";e.currentTarget.style.background="var(--accent-soft)";}}
            onMouseLeave={e=>{e.currentTarget.style.borderColor="var(--border)";e.currentTarget.style.background="var(--panel2)";}}>
            <div aria-hidden="true" style={{display:"grid",gap:3,height:84,marginBottom:14,gridTemplateAreas:tpl.areas,
              gridTemplateColumns:tpl.cols.replace(/(\d+)px/g,(_,n)=>n/12+"px"),gridTemplateRows:tpl.rows.replace(/(\d+)px/g,(_,n)=>n/10+"px")}}>
              {[...new Set(tpl.areas.match(/\w+/g))].map(a=>(
                <div key={a} style={{gridArea:a,background:a==="map"||a==="tr"?"var(--text-muted)":"var(--border)"}}/>
              ))}
            </div>
            <div style={{fontSize:17,fontWeight:600,color:"var(--text)",marginBottom:4,fontFamily:"var(--font-ui)"}}>{tpl.label}</div>
            <div style={{fontSize:15,color:"var(--text-muted)",fontFamily:"var(--font-ui)"}}>{tpl.desc}</div>
          </button>
        ))}
      </div>
    </Modal>
  );
}

/* ═══════════════════════════════════════════
   MAP OVERLAY  — controls/UI only, no mapDiv
   The actual Leaflet div is always mounted in
   Dashboard and CSS-positioned over this slot.
═══════════════════════════════════════════ */
function MapOverlay({layers,basemap,basemapOpen,setBasemapOpen,setBasemap,
  mapRef,isDark,measureMode,setMeasureMode,measureResult,setMeasureResult}){
  return(
    <>
      <NorthArrow/>
      {/* Toolbar */}
      <div style={{position:"absolute",left:12,top:12,zIndex:500,display:"flex",gap:7}}>
        <div style={{position:"relative"}}>
          <Btn onClick={()=>setBasemapOpen(p=>!p)} active={basemapOpen}>
            <Icon name="map" size={13} color={basemapOpen?"var(--accent)":"var(--text-muted)"}/> {basemap}
            <Icon name="chevD" size={11} color={basemapOpen?"var(--accent)":"var(--text-muted)"}/>
          </Btn>
          {basemapOpen&&(
            <div style={{position:"absolute",top:42,left:0,background:"var(--panel)",
              border:"1px solid var(--border)",borderRadius:4,overflow:"hidden",
              boxShadow:"0 8px 28px var(--shadow)",zIndex:600,minWidth:140}}>
              {Object.keys(BASEMAPS).map(name=>(
                <button key={name} onClick={()=>{setBasemap(name);setBasemapOpen(false);}}
                  style={{display:"flex",alignItems:"center",gap:8,width:"100%",
                    padding:"10px 16px",textAlign:"left",
                    background:basemap===name?"var(--accent-soft)":"transparent",
                    color:basemap===name?"var(--accent)":"var(--text)",
                    fontSize:15,fontWeight:basemap===name?600:500,
                    border:"none",borderBottom:"1px solid var(--border)",
                    cursor:"pointer",fontFamily:"var(--font-ui)"}}>
                  {basemap===name&&<Icon name="check" size={12} color="var(--accent)"/>}{name}
                </button>
              ))}
            </div>
          )}
        </div>
        {[{mode:"distance",label:"Distance",icon:"ruler"},{mode:"area",label:"Area",icon:"area"}].map(m=>(
          <Btn key={m.mode} onClick={()=>setMeasureMode(p=>p===m.mode?null:m.mode)} active={measureMode===m.mode}>
            <Icon name={m.icon} size={13} color={measureMode===m.mode?"var(--accent)":"var(--text-muted)"}/>{m.label}
          </Btn>
        ))}
      </div>
      {measureResult&&(
        <div style={{position:"absolute",left:"50%",top:60,transform:"translateX(-50%)",zIndex:500,
          background:"var(--bg)",border:"1px solid var(--border)",borderRadius:4,
          padding:"4px 6px 4px 16px",fontSize:17,fontWeight:500,display:"flex",alignItems:"center",gap:12}}>
          <span style={{fontFamily:"var(--font-mono)"}}>{measureResult}</span>
          <button onClick={()=>{setMeasureResult("");setMeasureMode(null);}}
            style={{background:"none",border:"none",cursor:"pointer",color:"var(--text-muted)"}}>
            <Icon name="x" size={14}/>
          </button>
        </div>
      )}
      {measureMode&&!measureResult&&(
        <div style={{position:"absolute",left:"50%",top:60,transform:"translateX(-50%)",zIndex:500,
          background:"var(--bg)",border:"1px solid var(--border)",borderRadius:4,
          padding:"8px 18px",fontSize:15,color:"var(--text)",fontWeight:500}}>
          {measureMode==="distance"?"Click points to measure distance":"Click 3+ points to measure area"}
        </div>
      )}
      {/* Right controls */}
      <div style={{position:"absolute",right:14,bottom:62,zIndex:500,display:"flex",flexDirection:"column",gap:7}}>
        {[["zIn",()=>mapRef.current?.zoomIn()],["zOut",()=>mapRef.current?.zoomOut()],
          ["home",()=>mapRef.current?.setView(RWANDA.center,RWANDA.zoom)]].map(([ic,fn])=>(
          <button key={ic} onClick={fn} title={{zIn:"Zoom in",zOut:"Zoom out",home:"Show the whole region"}[ic]} className="geohub-icon-btn geohub-map-btn"
            style={{width:40,height:40,borderRadius:4,background:"var(--panel)",
              border:"1px solid var(--border)",cursor:"pointer",display:"flex",
              alignItems:"center",justifyContent:"center",color:"var(--text-muted)",transition:"all 0.12s"}}>
            <Icon name={ic} size={16}/>
          </button>
        ))}
        <GeolocateButton mapRef={mapRef}/>
        <GeocoderSearch mapRef={mapRef}/>
      </div>
      {/* Status bar */}
      <div style={{position:"absolute",bottom:0,left:0,right:0,height:30,
        background:"var(--bg)",
        borderTop:"1px solid var(--border)",display:"flex",alignItems:"center",
        justifyContent:"flex-end",padding:"0 12px",zIndex:499}}>
        <span style={{fontSize:15,color:"var(--text-muted)"}}>
          {["Satellite","Hybrid"].includes(basemap)?"© Google":"© OpenStreetMap contributors"}
        </span>
      </div>
      {!layers.length&&(
        <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",
          justifyContent:"center",pointerEvents:"none",zIndex:400}}>
          <div style={{background:"var(--bg)",border:"1px solid var(--border)",borderRadius:4,padding:"24px 28px",maxWidth:380}}>
            <div style={{fontSize:22,fontWeight:600,fontFamily:"var(--font-text)"}}>No layers yet</div>
            <div style={{marginTop:6,fontSize:17,color:"var(--text-muted)"}}>
              Add a shapefile, GeoJSON, CSV or KML file.
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/* MapPanel kept for compatibility — delegates to MapSlot */
function MapPanel({mapDivRef,...rest}){
  return(
    <div style={{position:"relative",width:"100%",height:"100%",overflow:"hidden"}}>
      <MapSlot mapProps={{...rest,mapDivRef}} isDark={rest.isDark}/>
    </div>
  );
}

/* ═══════════════════════════════════════════
   MAP SLOT — placeholder div that positions
   the persistent Leaflet mapDiv over itself.
═══════════════════════════════════════════ */
function MapSlot({mapProps,isDark,gridArea,style={}}){
  const slotRef=useRef(null);

  useEffect(()=>{
    const slot=slotRef.current;
    const mapDiv=mapProps.mapDivRef?.current;
    if(!slot||!mapDiv) return;

    function reposition(){
      const host=document.getElementById("geohub-app-root");
      if(!host) return;
      const sr=slot.getBoundingClientRect();
      const hr=host.getBoundingClientRect();
      mapDiv.style.position="absolute";
      mapDiv.style.top   =(sr.top -hr.top )+"px";
      mapDiv.style.left  =(sr.left-hr.left)+"px";
      mapDiv.style.width =sr.width+"px";
      mapDiv.style.height=sr.height+"px";
      mapDiv.style.display="block";
      mapDiv.style.zIndex="10";
      mapProps.mapRef?.current?.invalidateSize({animate:false});
    }

    // Run immediately then again after layout settles
    reposition();
    const t1=setTimeout(reposition,80);
    const t2=setTimeout(reposition,300);

    const ro=new ResizeObserver(reposition);
    ro.observe(slot);
    window.addEventListener("resize",reposition);

    return()=>{
      clearTimeout(t1);clearTimeout(t2);
      ro.disconnect();
      window.removeEventListener("resize",reposition);
      // Hide the mapDiv when this slot is unmounted
      if(mapDiv) mapDiv.style.display="none";
    };
  },[]);

  const areaStyle=gridArea?{gridArea,...style}:style;
  return(
    <div ref={slotRef} style={{width:"100%",height:"100%",position:"relative",...areaStyle}}>
      <MapOverlay {...mapProps} isDark={isDark}/>
    </div>
  );
}

/* Wrapper for map slot in dashboard layouts */
function MapSlotWrapper({gridArea,mapProps,isDark}){
  return(
    <div style={{gridArea,overflow:"hidden",position:"relative",
      border:"1px solid var(--border)",borderRadius:4}}>
      <MapSlot mapProps={mapProps} isDark={isDark}/>
    </div>
  );
}

/* ═══════════════════════════════════════════
   DASHBOARD LAYOUT VIEW
   Renders selected layout template with
   independently configured widgets per slot.
═══════════════════════════════════════════ */
function LayoutView({layoutKey,slots,onSlotChange,layers,visibleFeatsByLayer,mapProps,isDark,dashRef,applyFilters}){
  const tpl=LAYOUT_TEMPLATES[layoutKey];

  // Map slot names to grid-area values per template
  const slotAreas={
    classic:  {sidebar:"sidebar", map:"map"},
    dual:     {left:"left", map:"map", right:"right"},
    grid:     {tl:"tl", tr:"tr", bl:"bl", br:"br"},
    focus:    {map:"map", c1:"c1", c2:"c2", c3:"c3"},
  };
  const areas=slotAreas[layoutKey]||{};

  const renderSlot=(slotKey)=>{
    const slotCfg=slots[slotKey]||{type:"chart",layerId:"",field:"",chartType:"bar",chartMode:"count"};
    if(slotCfg.type==="map") return(
      <MapSlotWrapper key="map-slot" gridArea={areas[slotKey]} mapProps={mapProps} isDark={isDark}/>
    );
    if(slotCfg.type==="legend") return(
      <div style={{gridArea:areas[slotKey],overflow:"hidden",background:"var(--panel)",
        border:"1px solid var(--border)",borderRadius:4,display:"flex",flexDirection:"column"}}>
        <SlotHeader slotKey={slotKey} slotCfg={slotCfg} onSlotChange={onSlotChange} layers={layers}/>
        <LegendWidget layers={layers} visibleFeatsByLayer={visibleFeatsByLayer}
          customColorMap={mapProps.customColorMap} config={slotCfg} onConfigChange={p=>onSlotChange(slotKey,{...slotCfg,...p})}/>
      </div>
    );
    // chart (default)
    return(
      <div style={{gridArea:areas[slotKey],overflow:"hidden",background:"var(--panel)",
        border:"1px solid var(--border)",borderRadius:4,display:"flex",flexDirection:"column"}}>
        <SlotHeader slotKey={slotKey} slotCfg={slotCfg} onSlotChange={onSlotChange} layers={layers}/>
        <div style={{flex:1,minHeight:0,overflow:"hidden"}}>
          <ChartWidget layers={layers} visibleFeatsByLayer={visibleFeatsByLayer}
            customColorMap={mapProps.customColorMap} config={slotCfg} onConfigChange={p=>onSlotChange(slotKey,{...slotCfg,...p})}
            isDark={isDark} compact={true} applyFilters={applyFilters}/>
        </div>
      </div>
    );
  };

  return(
    <div ref={dashRef} style={{
      display:"grid",
      gridTemplateAreas:tpl.areas,
      gridTemplateColumns:tpl.cols,
      gridTemplateRows:tpl.rows,
      width:"100%",height:"100%",gap:8,padding:8,
      background:"var(--bg)",overflow:"hidden",
    }}>
      {Object.keys(areas).map(slotKey=>renderSlot(slotKey))}
    </div>
  );
}

function SlotHeader({slotKey,slotCfg,onSlotChange,layers}){
  const [open,setOpen]=useState(false);
  return(
    <div style={{padding:"6px 10px",borderBottom:"1px solid var(--border)",flexShrink:0,
      display:"flex",alignItems:"center",justifyContent:"space-between",
      background:"var(--panel2)"}}>
      <span style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",fontFamily:"var(--font-ui)"}}>
        {slotCfg.type==="map"?"Map":slotCfg.type==="legend"?"Legend":`Chart`}
      </span>
      <div style={{position:"relative"}}>
        <button onClick={()=>setOpen(p=>!p)}
          style={{background:"none",border:"none",cursor:"pointer",color:"var(--text-muted)",padding:"2px 6px",
            borderRadius:4,display:"flex",alignItems:"center",gap:4,fontSize:15,fontFamily:"inherit"}}>
          <Icon name="edit2" size={11}/>
        </button>
        {open&&(
          <div style={{position:"absolute",top:24,right:0,background:"var(--panel)",
            border:"1px solid var(--border)",borderRadius:4,overflow:"hidden",
            boxShadow:"0 8px 28px var(--shadow)",zIndex:600,minWidth:150}}
            onClick={e=>e.stopPropagation()}>
            <div style={{padding:"8px 12px",borderBottom:"1px solid var(--border)",
              fontSize:15,fontWeight:600,color:"var(--text-muted)",
              fontFamily:"var(--font-ui)"}}>Show here</div>
            {["chart","legend","map"].map(t=>(
              <button key={t} onClick={()=>{onSlotChange(slotKey,{...slotCfg,type:t});setOpen(false);}}
                style={{display:"flex",alignItems:"center",gap:8,width:"100%",padding:"9px 14px",
                  background:slotCfg.type===t?"var(--accent-soft)":"transparent",
                  color:slotCfg.type===t?"var(--accent)":"var(--text)",
                  fontSize:15,fontWeight:slotCfg.type===t?600:500,
                  border:"none",borderBottom:"1px solid var(--border)",cursor:"pointer",
                  fontFamily:"var(--font-ui)",textTransform:"capitalize"}}>
                {slotCfg.type===t&&<Icon name="check" size={12} color="var(--accent)"/>}{t}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════
   TILE LAYER MODAL
   Adds an XYZ/TMS/WMS tile layer by URL
═══════════════════════════════════════════ */
function TileLayerModal({onAdd,onClose,layerCount}){
  const [name,setName]=useState("Tile Layer");
  const [url,setUrl]=useState("");
  const [tms,setTms]=useState(false);
  const [opacity,setOpacity]=useState(1);
  const [attrib,setAttrib]=useState("");
  const [preset,setPreset]=useState("");

  const PRESETS=[
    {label:"Custom URL…",value:""},
    {label:"OSM Standard",url:"https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",name:"OSM Standard"},
    {label:"ESRI World Imagery",url:"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",name:"ESRI Imagery",tms:true},
    {label:"Stamen Terrain",url:"https://stamen-tiles.a.ssl.fastly.net/terrain/{z}/{x}/{y}.jpg",name:"Stamen Terrain"},
    {label:"CartoDB Voyager",url:"https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",name:"Voyager"},
  ];

  const pickPreset=v=>{
    setPreset(v);
    const p=PRESETS.find(p=>p.label===v);
    if(p?.url){setUrl(p.url);setName(p.name||"Tile Layer");setTms(p.tms||false);}
  };

  const valid=url.trim().length>0&&(url.includes("{z}")||url.includes("{Z}"));

  const submit=()=>{
    if(!valid) return;
    onAdd({
      id:Date.now()+Math.random(),
      name:name.trim()||"Tile Layer",
      type:"tile",
      tileUrl:url.trim(),
      tileTMS:tms,
      tileOpacity:opacity,
      tileAttrib:attrib.trim(),
      visible:true,
      color:"#888",
      geomType:"Tile",
    });
    onClose();
  };

  const inp=extra=>({background:"var(--panel2)",border:"1px solid var(--border)",
    borderRadius:4,padding:"8px 12px",fontSize:15,color:"var(--text)",
    fontFamily:"var(--font-ui)",outline:"none",width:"100%",...extra});

  return(
    <Modal title="Add a tile layer" subtitle="From an XYZ, TMS or WMS address" onClose={onClose} width={480}>
      <div style={{padding:"14px 18px",display:"flex",flexDirection:"column",gap:12}}>
        {/* Presets */}
        <div>
          <label style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",display:"block",marginBottom:5,fontFamily:"var(--font-ui)"}}>Ready-made source</label>
          <select value={preset} onChange={e=>pickPreset(e.target.value)} style={inp()}>
            {PRESETS.map(p=><option key={p.label} value={p.label}>{p.label}</option>)}
          </select>
        </div>
        {/* Name */}
        <div>
          <label style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",display:"block",marginBottom:5,fontFamily:"var(--font-ui)"}}>Layer name</label>
          <input value={name} onChange={e=>setName(e.target.value)} placeholder="My tile layer" style={inp()}/>
        </div>
        {/* URL */}
        <div>
          <label style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",display:"block",marginBottom:5,fontFamily:"var(--font-ui)"}}>Tile address <span style={{color:"var(--accent)"}}>*</span></label>
          <input value={url} onChange={e=>setUrl(e.target.value)}
            placeholder="https://example.com/tiles/{z}/{x}/{y}.png"
            style={inp({fontFamily:"var(--font-mono)",fontSize:13,borderColor:url&&!valid?"var(--danger)":"var(--border)"})}/>
          {url&&!valid&&<div style={{fontSize:15,color:"var(--danger)",marginTop:4,fontFamily:"var(--font-ui)"}}>URL must contain {"{z}"}, {"{x}"}, {"{y}"} placeholders</div>}
          <div style={{fontSize:15,color:"var(--text-muted)",marginTop:4,fontFamily:"var(--font-ui)"}}>For WMS: use GetMap URL with BBOX=&#123;bbox-epsg-3857&#125;</div>
        </div>
        {/* TMS toggle + opacity */}
        <div style={{display:"flex",gap:12,alignItems:"flex-start"}}>
          <div style={{flex:1}}>
            <label style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",display:"block",marginBottom:5,fontFamily:"var(--font-ui)"}}>Opacity</label>
            <div style={{display:"flex",alignItems:"center",gap:8}}>
              <input type="range" min="0" max="1" step="0.05" value={opacity} onChange={e=>setOpacity(+e.target.value)} style={{flex:1}}/>
              <span style={{fontSize:13,fontWeight:600,color:"var(--accent)",minWidth:32,fontFamily:"var(--font-mono)"}}>{Math.round(opacity*100)}%</span>
            </div>
          </div>
          <div>
            <label style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",display:"block",marginBottom:5,fontFamily:"var(--font-ui)"}}>TMS</label>
            <button onClick={()=>setTms(p=>!p)}
              style={{padding:"7px 14px",borderRadius:4,fontSize:15,fontWeight:600,border:"1px solid var(--border)",
                cursor:"pointer",fontFamily:"var(--font-ui)",
                background:tms?"var(--accent-soft)":"var(--panel2)",color:tms?"var(--accent)":"var(--text-muted)"}}>
              {tms?"On":"Off"}
            </button>
          </div>
        </div>
        {/* Attribution */}
        <div>
          <label style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",display:"block",marginBottom:5,fontFamily:"var(--font-ui)"}}>Source credit (optional)</label>
          <input value={attrib} onChange={e=>setAttrib(e.target.value)} placeholder="© My Data Source" style={inp()}/>
        </div>
      </div>
      <div style={{padding:"12px 18px",borderTop:"1px solid var(--border)",display:"flex",gap:10,justifyContent:"flex-end"}}>
        <button onClick={onClose} style={{padding:"8px 20px",borderRadius:4,border:"1px solid var(--border)",background:"transparent",color:"var(--text-muted)",cursor:"pointer",fontSize:15,fontFamily:"var(--font-ui)"}}>Cancel</button>
        <button onClick={submit} disabled={!valid}
          style={{padding:"8px 24px",borderRadius:4,border:"none",background:valid?"var(--accent)":"var(--border)",
            color:valid?"var(--accent)":"var(--text-muted)",cursor:valid?"pointer":"not-allowed",fontSize:15,fontWeight:600,fontFamily:"var(--font-ui)"}}>
          Add layer
        </button>
      </div>
    </Modal>
  );
}

/* ═══════════════════════════════════════════
   ANALYSIS MODAL
   Buffer, Centroid, Dissolve tools
═══════════════════════════════════════════ */
function AnalysisModal({layers,onAddLayer,onClose}){
  const [tool,setTool]=useState("buffer");
  const [srcId,setSrcId]=useState(layers[0]?.id||"");
  const [bufDist,setBufDist]=useState(500);
  const [bufUnit,setBufUnit]=useState("meters");
  const [bufSteps,setBufSteps]=useState(64);
  const [dissolveField,setDissolveField]=useState("");
  const [outName,setOutName]=useState("");
  const [running,setRunning]=useState(false);
  const [error,setError]=useState("");

  const srcLayer=layers.find(l=>String(l.id)===String(srcId))||layers[0];
  const fields=useMemo(()=>Object.keys(srcLayer?.geojson?.features?.[0]?.properties||{}),[srcLayer]);

  const TOOLS=[
    {id:"buffer",  label:"Buffer",    icon:"⬡", desc:"Draw an area around each feature."},
    {id:"centroid",label:"Centroid",  icon:"⊙", desc:"Turn polygons or lines into centre points."},
    {id:"dissolve",label:"Dissolve",  icon:"⬟", desc:"Merge features with the same value in a field."},
  ];

  const run=async()=>{
    if(!srcLayer||!window.turf){setError("Turf.js not loaded yet, please wait a moment.");return;}
    setRunning(true);setError("");
    try{
      const turf=window.turf;
      let result;
      const name=outName.trim()||`${srcLayer.name}_${tool}`;

      if(tool==="buffer"){
        const rawDist=Math.abs(bufDist); // ensure positive → always outward
        const distKm=bufUnit==="meters"?rawDist/1000:bufUnit==="km"?rawDist:rawDist*1.60934;
        if(distKm<=0){setError("Buffer distance must be greater than 0.");setRunning(false);return;}
        // Buffer each feature individually to avoid winding-order issues with some polygon types
        const buffered=srcLayer.geojson.features.map(f=>{
          try{ return turf.buffer(f,distKm,{units:"kilometers",steps:bufSteps}); }catch{return null;}
        }).filter(Boolean);
        result={type:"FeatureCollection",features:buffered};
      } else if(tool==="centroid"){
        const centroids=srcLayer.geojson.features.map(f=>{
          try{
            const c=turf.centroid(f,{properties:f.properties});
            return c;
          }catch{return null;}
        }).filter(Boolean);
        result={type:"FeatureCollection",features:centroids};
      } else if(tool==="dissolve"){
        if(!dissolveField){setError("Select a field to dissolve by.");setRunning(false);return;}
        result=turf.dissolve(srcLayer.geojson,{propertyName:dissolveField});
      }

      if(!result?.features?.length){setError("Result has no features — check input layer.");setRunning(false);return;}

      const newLayer={
        id:Date.now()+Math.random(),
        name,
        geojson:result,
        visible:true,
        type:"vector",
        geomType:detectGeomType(result),
        color:CHART_PALETTE[layers.length%CHART_PALETTE.length],
      };
      onAddLayer(newLayer);
      onClose();
    }catch(e){setError("Analysis failed: "+e.message);}
    finally{setRunning(false);}
  };

  const inp=extra=>({background:"var(--panel2)",border:"1px solid var(--border)",
    borderRadius:4,padding:"7px 11px",fontSize:15,color:"var(--text)",
    fontFamily:"var(--font-ui)",outline:"none",...extra});
  const Lbl=({children})=>(
    <div style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",
      marginBottom:5,fontFamily:"var(--font-ui)"}}>{children}</div>
  );

  return(
    <Modal title="Analysis" subtitle="Make a new layer from an existing one" onClose={onClose} width={460}>
      {/* Tool tabs */}
      <div style={{display:"flex",borderBottom:"1px solid var(--border)",padding:"0 18px",gap:4,overflowX:"auto"}}>
        {TOOLS.map(t=>(
          <button key={t.id} onClick={()=>{setTool(t.id);setError("");}}
            style={{padding:"10px 14px",border:"none",background:"none",cursor:"pointer",
              fontFamily:"var(--font-ui)",fontSize:15,fontWeight:tool===t.id?600:500,
              color:tool===t.id?"var(--accent)":"var(--text-muted)",
              borderBottom:tool===t.id?"2.5px solid var(--accent)":"2.5px solid transparent",
              whiteSpace:"nowrap",display:"flex",alignItems:"center",gap:5}}>
            {t.label}
          </button>
        ))}
      </div>
      <div style={{padding:"14px 18px",flex:1,overflowY:"auto"}}>
        {/* Tool description */}
        <div style={{fontSize:15,color:"var(--text-muted)",marginBottom:14,padding:"8px 12px",
          background:"var(--panel2)",borderRadius:4,fontFamily:"var(--font-ui)",
          }}>
          {TOOLS.find(t=>t.id===tool)?.desc}
        </div>

        {/* Source layer */}
        <div style={{marginBottom:12}}>
          <Lbl>Input layer</Lbl>
          <select value={srcId} onChange={e=>setSrcId(e.target.value)} style={inp({width:"100%"})}>
            {layers.filter(l=>l.type!=="tile").map(l=>(
              <option key={l.id} value={String(l.id)}>{l.name} ({l.geomType})</option>
            ))}
          </select>
        </div>

        {/* Tool-specific controls */}
        {tool==="buffer"&&(
          <>
            <div style={{display:"flex",gap:10,marginBottom:12}}>
              <div style={{flex:2}}>
                <Lbl>Distance</Lbl>
                <input type="number" value={bufDist} min="0" onChange={e=>setBufDist(+e.target.value)} style={inp({width:"100%"})}/>
              </div>
              <div style={{flex:1}}>
                <Lbl>Unit</Lbl>
                <select value={bufUnit} onChange={e=>setBufUnit(e.target.value)} style={inp({width:"100%"})}>
                  <option value="meters">Metres</option>
                  <option value="km">Kilometres</option>
                  <option value="miles">Miles</option>
                </select>
              </div>
            </div>
            <div style={{marginBottom:12}}>
              <Lbl>Smoothness: {bufSteps} steps</Lbl>
              <input type="range" min="8" max="128" step="8" value={bufSteps}
                onChange={e=>setBufSteps(+e.target.value)} style={{width:"100%"}}/>
              <div style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--text-muted)",marginTop:2,fontFamily:"var(--font-mono)"}}>
                <span>8 (fast)</span><span>64 (smooth)</span><span>128 (precise)</span>
              </div>
            </div>
          </>
        )}
        {tool==="dissolve"&&(
          <div style={{marginBottom:12}}>
            <Lbl>Merge by field</Lbl>
            <select value={dissolveField} onChange={e=>setDissolveField(e.target.value)} style={inp({width:"100%"})}>
              <option value="">Choose a field</option>
              {fields.map(f=><option key={f} value={f}>{f}</option>)}
            </select>
            <div style={{fontSize:15,color:"var(--text-muted)",marginTop:4,fontFamily:"var(--font-ui)"}}>
              Features sharing the same value in this field will be merged.
            </div>
          </div>
        )}
        {tool==="centroid"&&(
          <div style={{padding:"8px 12px",background:"var(--panel2)",borderRadius:4,
            fontSize:15,color:"var(--text)",fontFamily:"var(--font-ui)",marginBottom:12}}>
            Creates a point at the geometric centre of each feature. All original attributes are preserved.
          </div>
        )}

        {/* Output name */}
        <div style={{marginBottom:12}}>
          <Lbl>New layer name</Lbl>
          <input value={outName} onChange={e=>setOutName(e.target.value)}
            placeholder={`${srcLayer?.name||"layer"}_${tool}`}
            style={inp({width:"100%"})}/>
        </div>

        {error&&(
          <div style={{padding:"8px 12px",border:"1px solid var(--danger)",
            borderRadius:4,fontSize:15,color:"var(--danger)",fontFamily:"var(--font-ui)",marginBottom:8}}>
            {error}
          </div>
        )}
      </div>
      <div style={{padding:"12px 18px",borderTop:"1px solid var(--border)",display:"flex",gap:10,justifyContent:"space-between",alignItems:"center"}}>
        <span style={{fontSize:15,color:"var(--text-muted)",fontFamily:"var(--font-ui)"}}>
          Result added as a new layer
        </span>
        <div style={{display:"flex",gap:10}}>
          <button onClick={onClose} style={{padding:"8px 20px",borderRadius:4,border:"1px solid var(--border)",background:"transparent",color:"var(--text-muted)",cursor:"pointer",fontSize:15,fontFamily:"var(--font-ui)"}}>Cancel</button>
          <button onClick={run} disabled={running||!srcLayer}
            style={{padding:"8px 24px",borderRadius:4,border:"none",display:"flex",alignItems:"center",gap:7,
              background:(running||!srcLayer)?"var(--border)":"var(--accent)",
              color:(running||!srcLayer)?"var(--text-muted)":"var(--on-accent)",
              cursor:(running||!srcLayer)?"not-allowed":"pointer",fontSize:15,fontWeight:600,fontFamily:"var(--font-ui)"}}>
            {running&&<div style={{width:13,height:13,border:"2px solid rgba(255,255,255,0.4)",borderTopColor:"var(--on-accent)",borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>}
            {running?"Running…":"Run "+TOOLS.find(t=>t.id===tool)?.label}
          </button>
        </div>
      </div>
    </Modal>
  );
}


function ProjectsPage({onOpen,theme,onThemeToggle}){
  const [projects,setProjects]=useState([]);
  const [creating,setCreating]=useState(false);
  const [newName,setNewName]=useState("");
  const [loading,setLoading]=useState(true);
  const isDark=theme==="dark";

  useEffect(()=>{dbGetAll().then(p=>{setProjects(p.sort((a,b)=>b.updatedAt-a.updatedAt));setLoading(false);}).catch(()=>setLoading(false));;},[]);

  const createProject=async()=>{
    if(!newName.trim()) return;
    const proj={
      id:Date.now()+"_"+Math.random().toString(36).slice(2),
      name:newName.trim(),createdAt:Date.now(),updatedAt:Date.now(),
      layers:[],filters:[],basemap:"Satellite",logoUrl:null,
      showLabels:false,labelField:"",
      customColorMap:{},customShapeMap:{},customOpacityMap:{},customSizeMap:{},
      customOutlineColorMap:{},customOutlineWidthMap:{},customHollowMap:{},layerOpacity:{},
      primaryLayerId:null,primaryField:"",
      sidebarCharts:[{id:"c1",layerId:null,field:"",chartType:"bar",chartMode:"count"}],
      layoutKey:"classic",layoutSlots:{},
    };
    await dbPut(proj);setProjects(p=>[proj,...p]);
    setNewName("");setCreating(false);onOpen(proj);
  };

  const deleteProject=async(id,e)=>{
    e.stopPropagation();
    if(!window.confirm("Delete this project?")) return;
    await dbDelete(id);setProjects(p=>p.filter(x=>x.id!==id));
  };

  const fmt=ts=>new Date(ts).toLocaleDateString("en-GB",{month:"short",day:"numeric",year:"numeric"});

  // Cards lean towards the pointer in 3D
  const tilt=e=>{
    if(reducedMotion()||e.pointerType==="touch") return;
    const el=e.currentTarget,b=el.getBoundingClientRect(),x=(e.clientX-b.left)/b.width-.5,y=(e.clientY-b.top)/b.height-.5;
    Object.entries({"--cy":x*14+"deg","--cx":-y*10+"deg","--px":-x*16,"--py":-y*12}).forEach(([k,v])=>el.style.setProperty(k,v));
  };
  const untilt=e=>["--cy","--cx","--px","--py"].forEach(k=>e.currentTarget.style.removeProperty(k));
  // Contour lines follow the pointer around the project cards
  const contour=e=>{
    if(e.pointerType==="touch") return;
    const el=e.currentTarget.querySelector(".contours"),b=e.currentTarget.getBoundingClientRect();
    el.style.setProperty("--mx",e.clientX-b.left+"px");el.style.setProperty("--my",e.clientY-b.top+"px");
    el.classList.toggle("on",!!e.target.closest(".geohub-project-card"));
  };

  return(
    <div className="home">
      <header className="home-nav">
        <div className="home-in">
          <div className="home-brand">
            <img src="/geohub-tm.png" alt="" width="44" height="44"/>
            GeoHub <small>Trinity Metals</small>
          </div>
          <button onClick={onThemeToggle} className="geohub-icon-btn" style={{borderColor:"var(--border)",borderRadius:"50%"}}
            title={isDark?"Use the light theme":"Use the dark theme"} aria-label={isDark?"Use the light theme":"Use the dark theme"}>
            <Icon name={isDark?"sun":"moon"} size={17}/>
          </button>
        </div>
      </header>

      <main>
        <section className="home-hero">
          <Terrain/>
          <div className="home-in"><div className="home-copy">
            <h1>Maps and data for <span className="place">Rutongo, Nyakabingo and Musha</span></h1>
            <p className="home-lead">For Trinity Metals teams and decision-makers. Add your data to a project, see it on the map, check the figures and compare areas.</p>
          </div></div>
        </section>

        <section className="home-projects" onPointerMove={contour}
          onPointerLeave={e=>e.currentTarget.querySelector(".contours").classList.remove("on")}>
          <Contours/>
          <div className="home-in">
            <div className="home-sec">
              <h2>Your projects</h2>
              {creating?(
                <div className="home-create">
                  <input autoFocus aria-label="Project name" value={newName} onChange={e=>setNewName(e.target.value)}
                    onKeyDown={e=>{if(e.key==="Enter")createProject();if(e.key==="Escape")setCreating(false);}}
                    placeholder="e.g. Rutongo land use 2026"/>
                  <button onClick={createProject} className="geohub-main-action">Create</button>
                  <button onClick={()=>setCreating(false)} className="geohub-icon-btn" aria-label="Cancel"><Icon name="x" size={18}/></button>
                </div>
              ):(
                <button onClick={()=>setCreating(true)} className="geohub-main-action">
                  <Icon name="plus" size={17}/> New project
                </button>
              )}
            </div>

            {loading?(
              <div style={{padding:"32px 0",color:"var(--text-muted)"}}>Loading projects…</div>
            ):projects.length===0?(
              <div className="home-empty">
                <div style={{fontSize:20,fontWeight:600}}>No projects yet</div>
                <p>Create a project and add your own data.</p>
              </div>
            ):(
              <div className="geohub-project-grid">
                {projects.map((proj,i)=>(
                  <div key={proj.id} style={{"--i":Math.min(i,8)}} onPointerMove={tilt} onPointerLeave={untilt} onClick={()=>onOpen(proj)} className="geohub-project-card" tabIndex={0} role="button" aria-label={`Open ${proj.name}`}
                    onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==="Enter"||e.key===" ")){e.preventDefault();onOpen(proj);}}}>
                    <div className="card-pic"><ProjectPicture project={proj}/></div>
                    <div className="card-row">
                      <div style={{minWidth:0}}>
                        <div className="card-name"><span>{proj.name}</span></div>
                        <div className="card-meta">{proj.layers?.length||0} layer{proj.layers?.length!==1?"s":""}, updated {fmt(proj.updatedAt)}</div>
                      </div>
                      <button onClick={e=>deleteProject(proj.id,e)} className="geohub-icon-btn" title="Delete project" aria-label={`Delete ${proj.name}`}>
                        <Icon name="trash" size={17}/>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </main>

      <footer className="home-foot"><div className="home-in">
        <p>Your projects are saved only in this browser.</p>
        <p>Terrain picture: heights ×5. <a href="https://cloudless.eox.at">EOxCloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016), <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, brightened. Elevation: Mapzen terrain tiles, SRTM and GMTED2010 courtesy of the U.S. Geological Survey.</p>
      </div></footer>
    </div>
  );
}

/* ═══════════════════════════════════════════
   DASHBOARD  (main editor + layout view)
═══════════════════════════════════════════ */
function Dashboard({project:initProject,onBack,theme,onThemeToggle}){
  const mapRef=useRef(null),mapDivRef=useRef(null),tileRef=useRef(null);
  const geoLayerRef=useRef(null),labelLayerRef=useRef(null),measureRef=useRef(null);
  const vectorGridRef=useRef({});
  const tileLayersRef=useRef({}); // id→L.tileLayer for custom tile layers
  const highlightRef=useRef(null),highlightTimerRef=useRef(null);
  const boundsTimer=useRef(null),saveTimer=useRef(null),dashRef=useRef(null);
  const editorBodyRef=useRef(null);
  const featureBboxCacheRef=useRef(new WeakMap());
  const vgRebuildTimer=useRef(null);
  const boundsUpdateSeq=useRef(0);

  const [project]       =useState(initProject);
  const [layers,setLayers]=useState(initProject.layers||[]);
  // Migrate old flat filter format [{id,field,op,val}] → new group format
  const migrateFilters=raw=>{
    if(!Array.isArray(raw)||!raw.length) return [];
    // Already new format — has .rules array
    if(raw[0]?.rules) return raw;
    // Old format — wrap each rule in its own OR group
    return raw.map(f=>({
      id:f.id||Date.now()+Math.random(),
      layerId:"all",groupOp:"OR",
      rules:[{id:(f.id||Date.now())+1,field:f.field||"",op:f.op==="="?"=":"=",val:f.val||"",vals:f.val?[f.val]:[]}]
    }));
  };

  const [filters,setFilters]=useState(()=>migrateFilters(initProject.filters||[]));

  // Per-layer visible features — keyed by String(layer.id)
  // Pre-populate with all features so charts & counts show immediately
  const [visibleFeatsByLayer,setVisibleFeatsByLayer]=useState(()=>{
    const init={};
    (initProject.layers||[]).forEach(l=>{
      if(l.geojson?.features) init[String(l.id)]=[];
    });
    return init;
  });

  // All layer features map for FilterPanel per-layer value previews
  const allLayerFeatures=useMemo(()=>{
    const m={};
    layers.forEach(l=>{if(l.geojson?.features) m[String(l.id)]=l.geojson.features;});
    return m;
  },[layers]);

  // Sidebar charts — each is fully self-contained
  const [sidebarCharts,setSidebarCharts]=useState(
    initProject.sidebarCharts?.length
      ? initProject.sidebarCharts
      : [{id:"c1",layerId:null,field:"",chartType:"bar",chartMode:"count"}]
  );

  // Symbology — per layer, per category: { [layerId]: { [cat]: value } }
  const [customColorMap,setCustomColorMap]=useState(initProject.customColorMap||{});
  const [customShapeMap,setCustomShapeMap]=useState(initProject.customShapeMap||{});
  const [customOpacityMap,setCustomOpacityMap]=useState(initProject.customOpacityMap||{});
  const [customSizeMap,setCustomSizeMap]=useState(initProject.customSizeMap||{});
  const [customOutlineColorMap,setCustomOutlineColorMap]=useState(initProject.customOutlineColorMap||{});
  const [customOutlineWidthMap,setCustomOutlineWidthMap]=useState(initProject.customOutlineWidthMap||{});
  const [customHollowMap,setCustomHollowMap]=useState(initProject.customHollowMap||{});
  const [layerOpacity,setLayerOpacity]=useState(initProject.layerOpacity||{});

  // Which layer drives map symbology
  const [primaryLayerId,setPrimaryLayerId]=useState(initProject.primaryLayerId||null);
  const [primaryField,setPrimaryField]=useState(initProject.primaryField||"");
  // Remembers the chosen classification field per layer, so switching layers
  // and switching back restores the same field (and therefore the same
  // category keys used by the per-layer custom symbol maps).
  const [primaryFieldMap,setPrimaryFieldMap]=useState(initProject.primaryFieldMap||{});

  // Per-layer symbol accessors — derive after primaryLayerId is declared
  // customColorMap shape: { [layerId]: { [cat]: value } }
  // These are computed inline in render; defined as stable refs via useCallback later.

  // Dashboard layout
  const [layoutKey,setLayoutKey]=useState(initProject.layoutKey||"classic");
  const [layoutSlots,setLayoutSlots]=useState(initProject.layoutSlots||{});
  const [viewMode,setViewMode]=useState("editor"); // "editor" | "dashboard"
  const [layoutPickerOpen,setLayoutPickerOpen]=useState(false);
  const [chartsHidden,setChartsHidden]=useState(false);

  // Attribute table
  const [tableOpen,setTableOpen]=useState(false);
  const [tableLayerId,setTableLayerId]=useState(null);
  const [tableHeight,setTableHeight]=useState(340);

  // Map
  const [basemap,setBasemap]=useState(initProject.basemap||"Satellite");
  const [basemapOpen,setBasemapOpen]=useState(false);
  const [measureMode,setMeasureMode]=useState(null);
  const [measureResult,setMeasureResult]=useState("");
  const [showLabels,setShowLabels]=useState(initProject.showLabels||false);
  const [labelField,setLabelField]=useState(initProject.labelField||"");

  // UI
  const [projectTitle,setProjectTitle]=useState(initProject.name||"Untitled");
  const [editTitle,setEditTitle]=useState(false);
  const [logoUrl,setLogoUrl]=useState(initProject.logoUrl||null);
  const [loading,setLoading]=useState(false);
  const [loadMsg,setLoadMsg]=useState("");
  const [saving,setSaving]=useState(false);
  const [layerPanelOpen,setLayerPanelOpen]=useState(false);
  const [symbolEditorOpen,setSymbolEditorOpen]=useState(false);
  const [filterPanelOpen,setFilterPanelOpen]=useState(false);
  const [exportOpen,setExportOpen]=useState(false);
  const [tileModalOpen,setTileModalOpen]=useState(false);
  const [analysisOpen,setAnalysisOpen]=useState(false);
  const [coordDisplay,setCoordDisplay]=useState("—");

  const logoInputRef=useRef(null);
  const isDark=theme==="dark";
  const onImagery=basemap==="Satellite"||basemap==="Hybrid";
  const [moreOpen,setMoreOpen]=useState(false);

  // Active layer for editor sidebar (separate from map primary layer)
  const activeLayer=useMemo(()=>layers.find(l=>String(l.id)===String(primaryLayerId))||layers[0],[layers,primaryLayerId]);
  const geomType=useMemo(()=>detectGeomType(activeLayer?.geojson),[activeLayer]);
  const fields=useMemo(()=>Object.keys(activeLayer?.geojson?.features?.[0]?.properties||{}),[activeLayer]);
  const totalFeatures=useMemo(()=>layers.filter(l=>l.visible).reduce((s,l)=>s+(l.geojson?.features?.length||0),0),[layers]);
  const totalVisible=Object.values(visibleFeatsByLayer).reduce((s,a)=>s+a.length,0);
  const largeLayerMode=useMemo(()=>layers.some(l=>(l.geojson?.features?.length||0)>=LARGE_VECTOR_THRESHOLD),[layers]);
  const layerBaseColorMaps=useMemo(()=>{
    const maps={};
    layers.filter(l=>l.type!=="tile").forEach(l=>{
      maps[String(l.id)]=buildColorMap(l.geojson?.features||[],primaryField);
    });
    return maps;
  },[layers,primaryField]);

  /* Auto-save */
  const saveProject=useCallback(async()=>{
    setSaving(true);
    try{
      await dbPut({...project,name:projectTitle,layers,filters,basemap,logoUrl,
        showLabels,labelField,sidebarCharts,
        customColorMap,customShapeMap,customOpacityMap,customSizeMap,
        customOutlineColorMap,customOutlineWidthMap,customHollowMap,
        layerOpacity,
        primaryLayerId,primaryField,primaryFieldMap,layoutKey,layoutSlots,updatedAt:Date.now()});
    }catch(e){console.error(e);}finally{setSaving(false);}
  },[project,projectTitle,layers,filters,basemap,logoUrl,showLabels,labelField,
     sidebarCharts,customColorMap,customShapeMap,customOpacityMap,customSizeMap,
     customOutlineColorMap,customOutlineWidthMap,customHollowMap,
     layerOpacity,primaryLayerId,primaryField,primaryFieldMap,layoutKey,layoutSlots]);

  useEffect(()=>{clearTimeout(saveTimer.current);saveTimer.current=setTimeout(saveProject,2000);},[
    layers,filters,sidebarCharts,customColorMap,customShapeMap,customOpacityMap,customSizeMap,
    customOutlineColorMap,customOutlineWidthMap,customHollowMap,
    layerOpacity,basemap,projectTitle,showLabels,labelField,primaryLayerId,primaryField,primaryFieldMap,layoutKey,layoutSlots]);

  /* Always-fresh ref so the Leaflet moveend listener never captures a stale closure */
  const updateAllVisibleRef=useRef(null);

  /* Init Leaflet */
  useEffect(()=>{
    if(!mapDivRef.current) return;
    if(mapRef.current){mapRef.current.remove();mapRef.current=null;}
    const L=window.L;
    mapDivRef.current.style.display="none";
    mapDivRef.current.style.position="absolute";
    mapDivRef.current.style.zIndex="10";
    const map=L.map(mapDivRef.current,{center:RWANDA.center,zoom:RWANDA.zoom,zoomControl:false,preferCanvas:true});
    tileRef.current=L.tileLayer(BASEMAPS[basemap],{maxZoom:20}).addTo(map);
    L.control.scale({imperial:false,position:"bottomleft"}).addTo(map);
    map.on("mousemove",e=>setCoordDisplay(`${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`));
    // Call through ref — always uses the latest updateAllVisible (no stale closure)
    map.on("moveend zoomend",()=>{
      clearTimeout(boundsTimer.current);
      boundsTimer.current=setTimeout(()=>updateAllVisibleRef.current(map.getBounds()),130);
    });
    mapRef.current=map;
    return()=>{if(mapRef.current){mapRef.current.remove();mapRef.current=null;}};
  },[]);

  /* Invalidate map size whenever layout changes (view toggle, sidebar hide, layout switch, table drawer) */
  useEffect(()=>{
    if(!mapRef.current) return;
    // Double rAF ensures the DOM has fully reflowed
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      mapRef.current?.invalidateSize({animate:false});
    }));
  },[viewMode,chartsHidden,layoutKey,tableOpen,tableHeight]);

  /* Basemap */
  useEffect(()=>{
    if(!mapRef.current||!tileRef.current) return;
    tileRef.current.remove();
    tileRef.current=window.L.tileLayer(BASEMAPS[basemap],{maxZoom:20}).addTo(mapRef.current);
  },[basemap]);

  /* Measure */
  useEffect(()=>{
    if(!mapRef.current) return;
    const L=window.L,map=mapRef.current;
    if(measureRef.current){map.off("click",measureRef.current.fn);measureRef.current?.layer?.remove();}
    if(!measureMode){setMeasureResult("");measureRef.current=null;map.getContainer().style.cursor="";return;}
    const pts=[];let layer=null;
    const fn=e=>{
      pts.push(e.latlng);if(layer)layer.remove();
      if(measureMode==="distance"){
        layer=L.polyline(pts,{color:MAP_MARK,weight:3,dashArray:"8 5"}).addTo(map);
        if(pts.length>1){let d=0;for(let i=1;i<pts.length;i++)d+=pts[i-1].distanceTo(pts[i]);
          setMeasureResult(d>1000?`${(d/1000).toFixed(2)} km`:`${Math.round(d)} m`);}
      }else{
        layer=L.polygon(pts,{color:MAP_MARK,weight:2,fillColor:MAP_MARK,fillOpacity:0.12}).addTo(map);
        if(pts.length>2){
          let a=0;const n=pts.length;
          for(let i=0;i<n;i++){const p1=pts[i],p2=pts[(i+1)%n];
            a+=p1.lng*Math.PI/180*Math.sin(p2.lat*Math.PI/180)-p2.lng*Math.PI/180*Math.sin(p1.lat*Math.PI/180);}
          const am=Math.abs(a)*6371008.8**2/2;
          setMeasureResult(fmtArea(am));
        }
      }
      measureRef.current={...measureRef.current,layer};
    };
    map.on("click",fn);measureRef.current={fn,layer:null};
    map.getContainer().style.cursor="crosshair";
    return()=>{map.off("click",fn);layer?.remove();map.getContainer().style.cursor="";};
  },[measureMode]);

  /* Filters */
  const applyFilters=useCallback((features,layerId="all")=>{
    if(!filters.length) return features;
    return features.filter(f=>passesAllFilters(filters,f,layerId));
  },[filters]);

  /* Chunked, non-blocking visibility computation.
     A sequence guard makes sure that if the user pans again before a large
     layer finishes its chunked pass, the stale pass's result is discarded
     instead of overwriting newer data with old bounds. */
  const updateAllVisible=useCallback(async bounds=>{
    const mySeq=++boundsUpdateSeq.current;
    const nonTile=layers.filter(l=>l.type!=="tile");
    const result={};
    for(const layer of nonTile){
      if(!layer.geojson||!layer.visible){result[String(layer.id)]=[];continue;}
      const feats=layer.geojson.features||[];
      const raw=[];
      const chunkSize=feats.length>LARGE_VECTOR_THRESHOLD?3000:feats.length+1;
      await chunkedForEach(feats,f=>{
        if(!f?.geometry) return;
        const cached=featureBboxCacheRef.current;
        let bbox=cached.get(f);
        if(!bbox){bbox=geometryBbox(f.geometry);cached.set(f,bbox);}
        if(bboxIntersectsMap(bbox,bounds)) raw.push(f);
      },chunkSize);
      if(mySeq!==boundsUpdateSeq.current) return; // superseded by a newer pass — bail
      result[String(layer.id)]=applyFilters(raw,String(layer.id));
    }
    if(mySeq!==boundsUpdateSeq.current) return;
    setVisibleFeatsByLayer(result);
  },[layers,applyFilters]);

  useEffect(()=>{updateAllVisibleRef.current=updateAllVisible;},[updateAllVisible]);

  useEffect(()=>{
    if(!mapRef.current) return;
    // Use timeout to ensure map has rendered the new layer first
    const tid=setTimeout(()=>{
      try{
        const b=mapRef.current.getBounds();
        if(b)updateAllVisible(b);
      }catch{}
    },50);
    return()=>clearTimeout(tid);
  },[layers,applyFilters]);

  /* Redraw map */
  useEffect(()=>{
    if(!mapRef.current) return;
    const L=window.L;
    if(geoLayerRef.current){geoLayerRef.current.remove();geoLayerRef.current=null;}
    if(labelLayerRef.current){labelLayerRef.current.remove();labelLayerRef.current=null;}
    const vis=layers.filter(l=>l.visible&&l.type!=="tile"&&(l.geojson?.features?.length||0)<LARGE_VECTOR_THRESHOLD);if(!vis.length) return;

    // Build per-layer color maps on the fly
    // customColorMap shape: { [layerId]: { [cat]: color } }
    const primaryLayer=layers.find(l=>String(l.id)===String(primaryLayerId))||layers[0];

    const zoom=mapRef.current.getZoom();
    const allFeats=vis.flatMap(l=>{
      // Only create map features for the current viewport. Newly uploaded
      // layers wait for the first bounds pass rather than briefly rendering in full.
      const viewportFeatures=visibleFeatsByLayer[String(l.id)];
      if(!Array.isArray(viewportFeatures)) return [];
      const renderFeatures=sampleForMap(viewportFeatures,mapRenderBudget(l.geomType,zoom));
      const layerFeats=renderFeatures.map(f=>({
        ...f,_lid:l.id,_lcolor:l.color,_lgeom:l.geomType||"Point",
        _isPrimary:String(l.id)===String(primaryLayer?.id),
      }));
      return layerFeats;
    });
    const toRender=allFeats;
    const useCanvasPoints=toRender.length>5000;
    const deferPopups=toRender.length>2000;
    const canvasRenderer=L.canvas({padding:0.25});

    geoLayerRef.current=L.geoJSON({type:"FeatureCollection",features:toRender},{
      renderer:canvasRenderer,
      style:f=>{
        const lid=String(f._lid);
        const lCustomColors=customColorMap[lid]||{};
        const lCustomOutlineColors=customOutlineColorMap[lid]||{};
        const lCustomOutlineWidths=customOutlineWidthMap[lid]||{};
        const lCustomHollow=customHollowMap[lid]||{};
        const lCustomOpacity=customOpacityMap[lid]||{};
        const baseColors=layerBaseColorMaps[lid]||{};
        const mergedColors={...baseColors,...lCustomColors};
        const val=primaryField&&f.properties?.[primaryField]?String(f.properties[primaryField]):null;
        const fillCol=(val&&mergedColors[val])||f._lcolor||NO_CLASS;
        const outlineCol=(val&&lCustomOutlineColors[val])||(onImagery&&f._lgeom==="Polygon"?"#ffffff":fillCol);
        const outlineW=(val&&lCustomOutlineWidths[val])||( f._lgeom==="Line"?2.5:1.5);
        const hollow=val&&lCustomHollow[val];
        const opacity=hollow?0:(val?(lCustomOpacity[val]??0.85):0.85);
        const lop=layerOpacity[f._lid]??1;
        return{
          color:outlineCol,
          weight:outlineW,
          fillColor:hollow?"transparent":fillCol,
          fillOpacity:opacity*lop,
          opacity:lop,
        };
      },
      pointToLayer:(f,latlng)=>{
        const lid=String(f._lid);
        const lCustomColors=customColorMap[lid]||{};
        const lCustomShapes=customShapeMap[lid]||{};
        const lCustomSizes=customSizeMap[lid]||{};
        const baseColors=layerBaseColorMaps[lid]||{};
        const mergedColors={...baseColors,...lCustomColors};
        const val=primaryField&&f.properties?.[primaryField]?String(f.properties[primaryField]):null;
        const col=(val&&mergedColors[val])||f._lcolor||NO_CLASS;
        const shape=(val&&lCustomShapes[val])||"circle";
        const sz=(val&&lCustomSizes[val])||16;
        if(useCanvasPoints) return L.circleMarker(latlng,{
          renderer:canvasRenderer,radius:Math.max(3,Math.min(9,sz/2)),
          color:col,weight:1.25,fillColor:col,fillOpacity:0.82,
          opacity:layerOpacity[f._lid]??1,
        });
        return L.marker(latlng,{
          icon:L.divIcon({html:makePointSVG(shape,col,sz),className:"geo-div-icon",iconSize:[sz,sz],iconAnchor:[sz/2,sz/2]}),
          opacity:layerOpacity[f._lid]??1,
        });
      },
      onEachFeature:(f,layer)=>{
        const props=f.properties||{};
        const popup=()=>popupHtml(props);
        if(deferPopups) layer.on("click",()=>layer.bindPopup(popup(),{maxWidth:320,className:"geo-popup"}).openPopup());
        else layer.bindPopup(popup(),{maxWidth:320,className:"geo-popup"});
      },
    }).addTo(mapRef.current);

    /* Labels — FIX: use iconSize:null so div sizes itself naturally */
    // Labels are intentionally held back above this threshold: thousands of
    // HTML label nodes make pan/zoom unusable, while feature popups remain available.
    if(showLabels&&labelField&&toRender.length<=2000){
      const lg=L.layerGroup();
      toRender.forEach(f=>{
        const lbl=f.properties?.[labelField];if(!lbl) return;
        let latlng=null;
        try{const gt=f.geometry?.type;
          if(gt==="Point")latlng=L.latLng(f.geometry.coordinates[1],f.geometry.coordinates[0]);
          else latlng=L.geoJSON(f).getBounds().getCenter();
        }catch{}
        if(!latlng) return;
        L.marker(latlng,{
          icon:L.divIcon({
            // No iconSize constraint — div sizes to content, fixing label truncation
            html:`<div class="geo-label-text">${esc(lbl)}</div>`,
            className:"geo-label",
            iconSize:null,   // ← KEY FIX: let the div size itself
            iconAnchor:[0,20],
          }),interactive:false,
        }).addTo(lg);
      });
      lg.addTo(mapRef.current);labelLayerRef.current=lg;
    }
  },[layers,customColorMap,customShapeMap,customOpacityMap,customSizeMap,
     customOutlineColorMap,customOutlineWidthMap,customHollowMap,
     layerOpacity,primaryLayerId,primaryField,showLabels,labelField,visibleFeatsByLayer,layerBaseColorMaps,onImagery]);

  /* Large-vector pipeline: slice GeoJSON into canvas vector tiles. This keeps
     the interaction model while avoiding one Leaflet layer per parcel.
     Debounced so rapid style edits (opacity/colour sliders) don't trigger a
     full re-slice of tens of thousands of features on every input event. */
  useEffect(()=>{
    clearTimeout(vgRebuildTimer.current);
    vgRebuildTimer.current=setTimeout(()=>{
      if(!mapRef.current||!window.L?.vectorGrid?.slicer) return;
      const L=window.L,map=mapRef.current;
      Object.values(vectorGridRef.current).forEach(grid=>grid.remove());
      vectorGridRef.current={};

      layers.filter(l=>l.visible&&l.type!=="tile"&&(l.geojson?.features?.length||0)>=LARGE_VECTOR_THRESHOLD)
        .forEach(layer=>{
          const lid=String(layer.id);
          const features=applyFilters(layer.geojson.features||[],lid);
          const baseColors=layerBaseColorMaps[lid]||{};
          const customColors=customColorMap[lid]||{};
          const customOutlineColors=customOutlineColorMap[lid]||{};
          const customOutlineWidths=customOutlineWidthMap[lid]||{};
          const customOpacity=customOpacityMap[lid]||{};
          const customHollow=customHollowMap[lid]||{};
          const layerOp=layerOpacity[layer.id]??1;
          const style=props=>{
            const value=primaryField&&props?.[primaryField]!=null?String(props[primaryField]):null;
            const color=(value&&(customColors[value]||baseColors[value]))||layer.color||NO_CLASS;
            const hollow=value&&customHollow[value];
            return {
              fill:!hollow,fillColor:color,fillOpacity:(hollow?0:(value?(customOpacity[value]??0.82):0.82))*layerOp,
              color:(value&&customOutlineColors[value])||(onImagery&&layer.geomType==="Polygon"?"#ffffff":color),
              opacity:layerOp,weight:(value&&customOutlineWidths[value])||(layer.geomType==="Line"?2.5:1.15),
              radius:4,
            };
          };
          const grid=L.vectorGrid.slicer({type:"FeatureCollection",features},{
            rendererFactory:L.canvas.tile,
            interactive:true,
            maxZoom:19,           // tiles beyond this are never requested — was 22
            indexMaxZoom:7,       // bounds upfront geojson-vt indexing cost
            indexMaxPoints:100000,
            tolerance:3,          // per-zoom simplification — big win for dense boundaries
            extent:4096,buffer:64,
            vectorTileLayerStyles:{sliced:style},
          }).addTo(map);
          grid.on("click",e=>{
            const props=e.layer?.properties||{};
            L.popup({maxWidth:320,className:"geo-popup"}).setLatLng(e.latlng).setContent(popupHtml(props)).openOn(map);
          });
          vectorGridRef.current[lid]=grid;
        });
    },250); // debounce — waits for slider drags / rapid edits to settle
    return()=>clearTimeout(vgRebuildTimer.current);
  },[layers,applyFilters,layerBaseColorMaps,customColorMap,customOutlineColorMap,
     customOutlineWidthMap,customOpacityMap,customHollowMap,layerOpacity,primaryField,onImagery]);

  /* Sync custom tile layers (type:"tile") on the map */
  useEffect(()=>{
    if(!mapRef.current) return;
    const L=window.L;
    const map=mapRef.current;
    const existing=tileLayersRef.current;

    // Remove tile layers that are no longer in state
    Object.keys(existing).forEach(id=>{
      if(!layers.find(l=>String(l.id)===id&&l.type==="tile")){
        existing[id]?.remove();
        delete existing[id];
      }
    });

    // Add/update tile layers
    layers.filter(l=>l.type==="tile").forEach(l=>{
      const lid=String(l.id);
      if(existing[lid]) {
        // Update opacity and visibility
        existing[lid].setOpacity(l.visible?(l.tileOpacity??1):0);
      } else if(l.tileUrl) {
        const tl=L.tileLayer(l.tileUrl,{
          maxZoom:22,opacity:l.visible?(l.tileOpacity??1):0,
          attribution:l.tileAttrib||"",
          tms:l.tileTMS||false,
          zIndex:5,
        }).addTo(map);
        existing[lid]=tl;
      }
    });
  },[layers]);
  /* Zoom to the data: every visible layer when the project opens, then the chosen layer.
     The map starts hidden with no size, so wait for one. Zooming earlier lands in the wrong place. */
  const openedRef=useRef(false);
  useEffect(()=>{
    let timer,tries=0;
    const fit=()=>{
      const map=mapRef.current,el=map?.getContainer();
      if(!el?.offsetWidth||!el.offsetHeight){if(tries++<100) timer=setTimeout(fit,50);return;}
      const visible=layers.filter(l=>l.visible&&l.type!=="tile").flatMap(l=>l.geojson?.features||[]);
      const b=collectionBbox(!openedRef.current&&visible.length?visible:activeLayer?.geojson?.features);
      if(!b) return;
      openedRef.current=true;
      map.invalidateSize({animate:false});
      map.fitBounds([[b[1],b[0]],[b[3],b[2]]],{padding:[40,40],maxZoom:17,animate:false});
    };
    fit();
    return()=>clearTimeout(timer);
  },[activeLayer?.id]);

  /* ─── Attribute table support: zoom-to-feature + bulk edit + delete ─── */

  // Default the table's active layer to whichever layer is currently primary
  useEffect(()=>{
    if(tableOpen&&!tableLayerId&&layers.length) setTableLayerId(String(primaryLayerId||layers[0].id));
  },[tableOpen,tableLayerId,primaryLayerId,layers]);

  const zoomToFeature=useCallback(feature=>{
    if(!mapRef.current||!feature?.geometry) return;
    const L=window.L,map=mapRef.current;
    try{
      const gj=L.geoJSON(feature);
      const b=gj.getBounds();
      if(!b.isValid()) return;
      if(feature.geometry.type==="Point"){
        const c=feature.geometry.coordinates;
        map.setView([c[1],c[0]],Math.max(map.getZoom(),16),{animate:true});
      } else {
        map.fitBounds(b,{padding:[70,70],maxZoom:17,animate:true});
      }
      // Temporary highlight outline that fades after a couple seconds
      if(highlightRef.current){highlightRef.current.remove();highlightRef.current=null;}
      clearTimeout(highlightTimerRef.current);
      highlightRef.current=L.geoJSON(feature,{
        style:{color:MAP_MARK,weight:4,fillColor:MAP_MARK,fillOpacity:0.25,dashArray:"6 4"},
        pointToLayer:(f,latlng)=>L.circleMarker(latlng,{radius:14,color:MAP_MARK,weight:4,fillColor:MAP_MARK,fillOpacity:0.25}),
      }).addTo(map);
      highlightTimerRef.current=setTimeout(()=>{highlightRef.current?.remove();highlightRef.current=null;},2200);
    }catch{}
  },[]);

  const bulkEditFeatures=useCallback((lid,indices,field,value)=>{
    setLayers(prev=>prev.map(l=>{
      if(String(l.id)!==String(lid)) return l;
      const feats=l.geojson.features.map((f,i)=>indices.has(i)
        ?{...f,properties:{...f.properties,[field]:value}}:f);
      return {...l,geojson:{...l.geojson,features:feats}};
    }));
  },[]);

  const deleteFeatures=useCallback((lid,indices)=>{
    setLayers(prev=>prev.map(l=>{
      if(String(l.id)!==String(lid)) return l;
      const feats=l.geojson.features.filter((f,i)=>!indices.has(i));
      return {...l,geojson:{...l.geojson,features:feats}};
    }));
  },[]);

  /* File upload */
  const processFile=async file=>{
    const ext=file.name.split(".").pop().toLowerCase();
    const name=file.name.replace(/\.[^.]+$/,"");
    setLoadMsg(`Parsing ${file.name}…`);
    let geojson;

    if(ext==="zip") {
      geojson=await window.shp(await file.arrayBuffer());
    } else if(ext==="geojson"||ext==="json") {
      geojson=JSON.parse(await file.text());
    } else if(ext==="csv"){
      const res=window.Papa.parse(await file.text(),{header:true,dynamicTyping:true,skipEmptyLines:true});
      const latK=["lat","latitude","y","LAT","LATITUDE"].find(k=>res.meta.fields?.includes(k));
      const lonK=["lon","lng","longitude","x","LON","LNG","LONGITUDE"].find(k=>res.meta.fields?.includes(k));
      if(!latK||!lonK) throw new Error("CSV needs lat/lon columns");
      geojson={type:"FeatureCollection",features:res.data.filter(d=>d[latK]&&d[lonK]).map(d=>({
        type:"Feature",properties:d,geometry:{type:"Point",coordinates:[+d[lonK],+d[latK]]},
      }))};
    } else if(ext==="kml") {
      const text=await file.text();
      const dom=new DOMParser().parseFromString(text,"text/xml");
      geojson=window.toGeoJSON.kml(dom);
    } else if(ext==="kmz") {
      const zip=await window.JSZip.loadAsync(await file.arrayBuffer());
      // Find the first .kml entry inside the KMZ
      const kmlName=Object.keys(zip.files).find(n=>n.toLowerCase().endsWith(".kml"));
      if(!kmlName) throw new Error("No KML found inside KMZ");
      const kmlText=await zip.files[kmlName].async("string");
      const dom=new DOMParser().parseFromString(kmlText,"text/xml");
      geojson=window.toGeoJSON.kml(dom);
    } else {
      throw new Error("Unsupported format: "+ext+". Supported: .zip (Shapefile), .geojson, .json, .csv, .kml, .kmz");
    }

    // Ensure FeatureCollection
    if(geojson.type==="Feature") geojson={type:"FeatureCollection",features:[geojson]};
    if(!geojson.features) throw new Error("Could not parse features from "+file.name);

    // Very large / vertex-heavy layers (e.g. detailed parcel boundaries) are
    // the most common cause of a frozen tab: the vector-tile indexer and the
    // viewport-culling pass both have to walk every coordinate of every
    // feature. A light simplification pass (imperceptible at normal zoom,
    // ~3m tolerance) can cut vertex counts — and therefore indexing time —
    // by 70-90% on dense boundary data, with no visible loss of shape.
    if(geojson.features.length>LARGE_VECTOR_THRESHOLD&&window.turf){
      setLoadMsg(`Simplifying ${geojson.features.length.toLocaleString()} features…`);
      try{
        geojson=window.turf.simplify(geojson,{tolerance:0.00003,highQuality:false,mutate:true});
      }catch{ /* if simplify fails for any reason, fall back to raw geometry */ }
    }

    const gType=detectGeomType(geojson);
    return{id:Date.now()+Math.random(),name,geojson,visible:true,geomType:gType,
      type:"vector", // explicit type for future tile layer distinction
      color:CHART_PALETTE[layers.length%CHART_PALETTE.length]};
  };

  const handleUpload=async e=>{
    const files=Array.from(e.target.files);if(!files.length) return;
    setLoading(true);
    try{
      for(const file of files){
        const layer=await processFile(file);
        // Use functional state update to avoid stale closure
        setLayers(prev=>{
          const next=[...prev,layer];
          // Set primary layer to first upload
          if(prev.length===0){
            setPrimaryLayerId(String(layer.id));
            const f0=Object.keys(layer.geojson?.features?.[0]?.properties||{})[0];
            if(f0){
              setPrimaryField(f0);
              setLabelField(f0);
              const defaultMode=layer.geomType==="Polygon"?"area":"count";
              setSidebarCharts(pc=>pc.map((c,i)=>i===0
                ?{...c,layerId:String(layer.id),field:f0,chartMode:defaultMode}:c));
            }
          }
          return next;
        });
      }
    }catch(err){alert("Error: "+err.message);}
    finally{setLoading(false);setLoadMsg("");e.target.value="";}
  };

  const toggleLayer=id=>setLayers(p=>p.map(l=>l.id===id?{...l,visible:!l.visible}:l));
  const removeLayer=id=>setLayers(p=>p.filter(l=>l.id!==id));
  const addLayer=layer=>setLayers(p=>[...p,layer]);

  const addSidebarChart=()=>{
    if(sidebarCharts.length>=4) return;
    const l=layers[0];
    const f=Object.keys(l?.geojson?.features?.[0]?.properties||{})[0]||"";
    setSidebarCharts(p=>[...p,{id:"c"+Date.now(),layerId:l?String(l.id):null,
      field:f,chartType:"bar",chartMode:l?.geomType==="Polygon"?"area":"count"}]);
  };
  const removeSidebarChart=id=>setSidebarCharts(p=>p.filter(c=>c.id!==id));
  const updateSidebarChart=(id,patch)=>setSidebarCharts(p=>p.map(c=>c.id===id?{...c,...patch}:c));

  const updateSlot=(slotKey,cfg)=>setLayoutSlots(p=>({...p,[slotKey]:cfg}));

  // Initialise layout slots when layout changes
  useEffect(()=>{
    const defaultSlotContent={
      classic:{sidebar:{type:"chart"},map:{type:"map"}},
      dual:{left:{type:"chart"},map:{type:"map"},right:{type:"chart"}},
      grid:{tl:{type:"chart"},tr:{type:"map"},bl:{type:"chart"},br:{type:"legend"}},
      focus:{map:{type:"map"},c1:{type:"chart"},c2:{type:"chart"},c3:{type:"legend"}},
    };
    setLayoutSlots(prev=>{
      const defaults=defaultSlotContent[layoutKey]||{};
      const merged={};
      Object.keys(defaults).forEach(k=>{merged[k]=prev[k]||{...defaults[k],
        layerId:layers[0]?String(layers[0].id):null,
        field:Object.keys(layers[0]?.geojson?.features?.[0]?.properties||{})[0]||"",
        chartType:"bar",chartMode:layers[0]?.geomType==="Polygon"?"area":"count"};});
      return merged;
    });
  },[layoutKey]);

  /* Map props bundled for MapPanel */
  const mapProps={mapDivRef,layers,visibleFeatsByLayer,
    customColorMap,customShapeMap,customOpacityMap,customSizeMap,
    customOutlineColorMap,customOutlineWidthMap,customHollowMap,
    layerOpacity,primaryLayerId,primaryField,applyFilters,basemap,showLabels,labelField,
    measureMode,setMeasureMode,measureResult,setMeasureResult,
    basemapOpen,setBasemapOpen,setBasemap,mapRef};

  /* ═══ RENDER ═══ */
  return(
    <div id="geohub-app-root" data-maphost="true" style={{display:"flex",flexDirection:"column",height:"100vh",
      position:"relative",overflow:"hidden",
      background:"var(--bg)",fontFamily:"var(--font-ui)",color:"var(--text)"}}>

      {/* TOPBAR */}
      <header className="geohub-topbar" style={{height:58,background:"var(--bg)",borderBottom:"1px solid var(--border)",position:"relative",
        display:"flex",alignItems:"center",padding:"0 12px",flexShrink:0,zIndex:800,gap:8}}>
        <button onClick={onBack} title="Back to projects" aria-label="Back to projects" className="geohub-icon-btn">
          <Icon name="back" size={20}/>
        </button>
        <div onClick={()=>logoInputRef.current?.click()} style={{cursor:"pointer",flexShrink:0}} title="Upload logo" role="button" tabIndex={0}
          onKeyDown={e=>{if(e.key==="Enter")logoInputRef.current?.click();}}>
          {logoUrl
            ?<img src={logoUrl} alt="logo" style={{height:32,maxWidth:90,objectFit:"contain",borderRadius:4}}/>
            :<div style={{width:40,height:40,borderRadius:4,border:"1px dashed var(--border)",
                display:"flex",alignItems:"center",justifyContent:"center"}}>
                <Icon name="image" size={14} color="var(--text-muted)"/>
              </div>
          }
          <input ref={logoInputRef} type="file" accept="image/*" hidden onChange={e=>{
            const f=e.target.files?.[0];
            if(f){const reader=new FileReader();reader.onload=()=>setLogoUrl(String(reader.result));reader.readAsDataURL(f);}
          }}/>
        </div>
        <div style={{width:1,height:22,background:"var(--border)",flexShrink:0}}/>
        {editTitle
          ?<input autoFocus value={projectTitle} onChange={e=>setProjectTitle(e.target.value)}
              onBlur={()=>setEditTitle(false)} onKeyDown={e=>e.key==="Enter"&&setEditTitle(false)}
              style={{background:"transparent",border:"none",outline:"none",color:"var(--text)",
                fontFamily:"var(--font-text)",fontSize:19,fontWeight:600,width:240}}/>
          :<span onClick={()=>setEditTitle(true)} title="Click to edit"
              role="button" tabIndex={0} onKeyDown={e=>{if(e.key==="Enter")setEditTitle(true);}}
              style={{fontSize:19,fontWeight:600,fontFamily:"var(--font-text)",cursor:"text",color:"var(--text)",minWidth:0,
                whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",maxWidth:260}}>
              {projectTitle}
            </span>
        }
        {saving&&<span style={{fontSize:15,color:"var(--text-muted)",flexShrink:0,}}>Saving…</span>}

        {largeLayerMode&&<span title="Large layers draw viewport detail progressively: zoom in to see every feature"
          style={{fontSize:15,color:"var(--text-muted)",border:"1px solid var(--border)",borderRadius:4,
            padding:"3px 7px",fontWeight:500,flexShrink:0}}>Zoom in for full detail</span>}

        {/* Stats */}
        <div className="geohub-stats" style={{display:"flex",gap:18,alignItems:"baseline",marginLeft:14,color:"var(--text-muted)",whiteSpace:"nowrap"}}>
          {[[layers.length===1?"layer":"layers",layers.length],["features",totalFeatures.toLocaleString()],["visible",totalVisible.toLocaleString()]].map(([l,v])=>(
            <span key={l}><span style={{fontFamily:"var(--font-mono)",fontSize:14,color:"var(--text)"}}>{v}</span> {l}</span>
          ))}
        </div>

        {/* Actions */}
        <div className="geohub-topbar-actions" style={{display:"flex",gap:6,alignItems:"center",flexShrink:0,marginLeft:"auto"}}>
          {loading&&(
            <div style={{display:"flex",alignItems:"center",gap:6,fontSize:15,color:"var(--text-muted)"}}>
              <div style={{width:13,height:13,border:"2px solid var(--accent)",borderTopColor:"transparent",
                borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>
              {loadMsg}
            </div>
          )}
          <button onClick={onThemeToggle} className="geohub-icon-btn" title={isDark?"Use the light theme":"Use the dark theme"} aria-label={isDark?"Use the light theme":"Use the dark theme"}>
            <Icon name={isDark?"sun":"moon"} size={17}/>
          </button>
          {/* View toggle */}
          <Btn onClick={()=>{
            setViewMode(p=>{
              const next=p==="editor"?"dashboard":"editor";
              // Invalidate after DOM settles
              setTimeout(()=>mapRef.current?.invalidateSize({animate:false}),120);
              setTimeout(()=>mapRef.current?.invalidateSize({animate:false}),400);
              return next;
            });
          }}
            active={viewMode==="dashboard"}
            title={viewMode==="editor"?"Show the dashboard":"Back to the map"}>
            <Icon name={viewMode==="editor"?"chart":"map"} size={15}
              color={viewMode==="dashboard"?"var(--accent)":"var(--text-muted)"}/>
            {viewMode==="editor"?"Dashboard":"Map"}
          </Btn>
          {viewMode==="dashboard"&&(
            <Btn onClick={()=>setLayoutPickerOpen(true)} title="Change layout">
              <Icon name="layout" size={13} color="var(--text-muted)"/>
              Layout
            </Btn>
          )}
          <Btn className="geohub-utility" onClick={()=>setTableOpen(p=>!p)} active={tableOpen} disabled={!layers.length}
            title="Attribute table">
            <Icon name="table" size={13} color={tableOpen?"var(--accent)":"var(--text-muted)"}/> Table
          </Btn>
          <Btn className="geohub-utility" onClick={()=>setExportOpen(true)} title="Capture a screenshot using your laptop's native tool">
            <Icon name="export" size={13} color="var(--text-muted)"/> Capture
          </Btn>
          <Btn className="geohub-utility" onClick={()=>setAnalysisOpen(true)} title="Spatial analysis tools">
            <Icon name="target" size={13} color="var(--text-muted)"/>
            Analysis
          </Btn>
          <div className="geohub-more" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMoreOpen(false);}}
            onKeyDown={e=>{if(e.key==="Escape")setMoreOpen(false);}}>
            <Btn onClick={()=>setMoreOpen(p=>!p)} active={moreOpen}>More <Icon name="chevD" size={13}/></Btn>
            {moreOpen&&(
              <div className="geohub-menu" role="menu">
                {[["Table","table",()=>setTableOpen(p=>!p),!layers.length],["Capture","export",()=>setExportOpen(true)],["Analysis","target",()=>setAnalysisOpen(true)]].map(([l,ic,fn,off])=>(
                  <button key={l} role="menuitem" disabled={off} onClick={()=>{setMoreOpen(false);fn();}}><Icon name={ic} size={16}/>{l}</button>
                ))}
              </div>
            )}
          </div>
          <Btn onClick={()=>setLayerPanelOpen(p=>!p)} active={layerPanelOpen}>
            <Icon name="layers" size={13} color={layerPanelOpen?"var(--accent)":"var(--text-muted)"}/> Layers
          </Btn>
          {/* Split Add Data: vector file upload + tile layer */}
          <div className="geohub-add" style={{display:"flex",height:40,borderRadius:4}}>
            <label style={{display:"flex",alignItems:"center",gap:6,
              color:"var(--on-grad)",padding:"0 14px",cursor:"pointer",position:"relative",
              fontSize:16,fontWeight:600,whiteSpace:"nowrap"}}>
              <Icon name="upload" size={14} color="var(--on-grad)"/> Add data
              <input type="file" multiple className="geohub-file" accept=".zip,.geojson,.json,.csv,.kml,.kmz" onChange={handleUpload}/>
            </label>
            <button onClick={()=>setTileModalOpen(true)} title="Add a tile layer" aria-label="Add a tile layer"
              style={{background:"none",border:"none",borderLeft:"1px solid rgba(255,255,255,.45)",
                padding:"0 12px",cursor:"pointer",display:"flex",alignItems:"center",color:"var(--on-grad)"}}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>
              </svg>
            </button>
          </div>
        </div>
      </header>

      {/* PERSISTENT MAP DIV — always in DOM, positioned by JS into the current map slot */}
      <div ref={mapDivRef} id="leaflet-persistent-map"
        style={{position:"absolute",zIndex:10,background:"transparent"}}/>

      {/* BODY */}
      <div style={{display:"flex",flex:1,flexDirection:"column",overflow:"hidden",minHeight:0}}>
      <div ref={editorBodyRef} style={{display:"flex",flex:1,overflow:"hidden",position:"relative",minHeight:0}}>
        {viewMode==="dashboard"?(
          /* ═══ DASHBOARD LAYOUT VIEW ═══ */
          <div ref={dashRef} style={{flex:1,overflow:"hidden"}}>
            <LayoutView
              layoutKey={layoutKey}
              slots={layoutSlots}
              onSlotChange={updateSlot}
              layers={layers}
              visibleFeatsByLayer={visibleFeatsByLayer}
              mapProps={mapProps}
              isDark={isDark}
              dashRef={dashRef}
              applyFilters={applyFilters}
            />
          </div>
        ):(
          /* ═══ EDITOR VIEW ═══ */
          <>
            {/* Sidebar */}
            {!chartsHidden&&(
            <div className="geohub-analytics-sidebar slide-l" style={{width:380,flexShrink:0,background:"var(--panel)",
              borderRight:"1px solid var(--border)",display:"flex",flexDirection:"column",overflow:"hidden"}}>
              {/* Sidebar header */}
              <div style={{padding:"10px 16px",borderBottom:"1px solid var(--border)",
                display:"flex",alignItems:"center",justifyContent:"space-between",flexShrink:0}}>
                <div style={{display:"flex",alignItems:"center",gap:8}}>
                  <span style={{fontSize:20,fontWeight:600}}>Charts</span>
                </div>
                <div style={{display:"flex",gap:6}}>
                  {layers.length>0&&(
                    <button onClick={()=>setSymbolEditorOpen(true)}
                      style={{display:"flex",alignItems:"center",gap:5,background:"var(--panel2)",
                        border:"1px solid var(--border)",borderRadius:4,padding:"4px 10px",
                        cursor:"pointer",fontSize:15,fontWeight:600,color:"var(--text-muted)",fontFamily:"inherit"}}>
                      <Icon name="palette" size={11}/> Colours and symbols
                    </button>
                  )}
                  {layers.length>0&&(()=>{
                    const activeRules=filters.reduce((n,g)=>n+g.rules.filter(r=>
                      r.op==="in"||r.op==="not_in"?r.vals?.length>0:!!r.val).length,0);
                    return(
                    <button onClick={()=>setFilterPanelOpen(true)}
                      style={{display:"flex",alignItems:"center",gap:5,
                        background:activeRules?"var(--accent-soft)":"var(--panel2)",
                        border:`1px solid ${activeRules?"var(--accent)":"var(--border)"}`,
                        borderRadius:4,padding:"4px 10px",cursor:"pointer",fontSize:15,fontWeight:600,
                        color:activeRules?"var(--accent)":"var(--text-muted)",fontFamily:"inherit"}}>
                      <Icon name="filter" size={11} color={activeRules?"var(--accent)":"var(--text-muted)"}/>
                      {activeRules?`${activeRules} Filter`:"Filter"}
                    </button>
                    );
                  })()}
                </div>
              </div>

              {/* Map symbology source */}
              {layers.length>0&&(
                <div style={{padding:"10px 16px",borderBottom:"1px solid var(--border)",flexShrink:0}}>
                  <label style={{fontSize:15,fontWeight:600,color:"var(--text-muted)",display:"block",marginBottom:6}}>
                    Colour the map by
                  </label>
                  <div style={{display:"flex",gap:6}}>
                    <select value={String(primaryLayerId||"")}
                      onChange={e=>{
                        const lid=e.target.value;
                        setPrimaryLayerId(lid);
                        const l=layers.find(x=>String(x.id)===lid);
                        const remembered=primaryFieldMap[lid];
                        const f0=Object.keys(l?.geojson?.features?.[0]?.properties||{})[0];
                        const f=remembered||f0;
                        if(f){setPrimaryField(f);setLabelField(f);}
                      }}
                      style={{...ss(),flex:1}}>
                      {layers.map(l=><option key={l.id} value={String(l.id)}>{l.name}</option>)}
                    </select>
                    <select value={primaryField||""}
                      onChange={e=>{
                        const f=e.target.value;
                        setPrimaryField(f);
                        setPrimaryFieldMap(p=>({...p,[String(primaryLayerId)]:f}));
                      }}
                      style={{...ss(),flex:1}}>
                      <option value="">Choose a field</option>
                      {fields.map(f=><option key={f} value={f}>{f}</option>)}
                    </select>
                  </div>
                </div>
              )}

              {/* Labels */}
              {layers.length>0&&fields.length>0&&(
                <div style={{padding:"8px 16px",borderBottom:"1px solid var(--border)",
                  display:"flex",alignItems:"center",gap:8,flexShrink:0}}>
                  <button onClick={()=>setShowLabels(p=>!p)}
                    style={{display:"flex",alignItems:"center",gap:5,
                      background:showLabels?"var(--accent-soft)":"transparent",
                      border:`1px solid ${showLabels?"var(--accent)":"var(--border)"}`,
                      borderRadius:4,padding:"4px 10px",cursor:"pointer",fontSize:15,fontWeight:600,
                      color:showLabels?"var(--accent)":"var(--text-muted)",fontFamily:"inherit",flexShrink:0}}>
                    <Icon name="label" size={12} color={showLabels?"var(--accent)":"var(--text-muted)"}/>
                    Labels
                  </button>
                  {showLabels&&(
                    <select value={labelField} onChange={e=>setLabelField(e.target.value)}
                      style={{...ss(),flex:1}}>
                      {fields.map(f=><option key={f} value={f}>{f}</option>)}
                    </select>
                  )}
                </div>
              )}

              {/* Chart panels */}
              <div style={{flex:1,minHeight:0,overflowY:"auto"}}>
                {!layers.length?(
                  <EmptyMsg>Charts appear here when you add a layer.</EmptyMsg>
                ):(
                  <>
                    {sidebarCharts.map((chart,ci)=>(
                      <div key={chart.id} style={{position:"relative"}}>
                        {sidebarCharts.length>1&&(
                          <button onClick={()=>removeSidebarChart(chart.id)}
                            style={{position:"absolute",top:10,right:10,zIndex:10,
                              background:"none",border:"none",cursor:"pointer",
                              color:"var(--text-muted)",padding:3}}>
                            <Icon name="x" size={13}/>
                          </button>
                        )}
                        {/* Each ChartWidget is fully self-contained: picks its own layer */}
                        <ChartWidget
                          layers={layers}
                          visibleFeatsByLayer={visibleFeatsByLayer}
                          config={chart}
                          onConfigChange={patch=>updateSidebarChart(chart.id,patch)}
                          isDark={isDark}
                          compact={false}
                          applyFilters={applyFilters}
                          customColorMap={customColorMap}
                        />
                      </div>
                    ))}
                    {sidebarCharts.length<4&&(
                      <button onClick={addSidebarChart}
                        style={{width:"100%",padding:"12px 16px",background:"transparent",border:"none",
                          borderBottom:"1px solid var(--border)",cursor:"pointer",
                          display:"flex",alignItems:"center",gap:8,color:"var(--text-muted)",
                          fontSize:15,fontFamily:"inherit",fontWeight:600,
                          transition:"background 0.12s"}}
                        onMouseEnter={e=>e.currentTarget.style.background="var(--hover)"}
                        onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
                        <Icon name="plus" size={14}/> Add chart
                      </button>
                    )}

                    {/* Legend for primary layer */}
                    {primaryField&&layers.length>0&&(()=>{
                      const mergedColors=classColours(activeLayer?.geojson?.features||[],primaryField,customColorMap[String(activeLayer?.id)]);
                      const shapes=customShapeMap[String(activeLayer?.id)]||{};
                      const cats=Object.keys(mergedColors);
                      if(!cats.length) return null;
                      const visFeats=visibleFeatsByLayer[String(activeLayer?.id)]||[];
                      return(
                        <div style={{padding:"14px 16px",borderBottom:"1px solid var(--border)"}}>
                          <div style={{fontSize:18,fontWeight:600,marginBottom:10}}>
                            Legend: {primaryField}
                          </div>
                          <div style={{display:"flex",flexDirection:"column",gap:7}}>
                            {cats.map(val=>{
                              const col=mergedColors[val];
                              const shape=shapes[val]||"circle";
                              const cnt=visFeats.filter(f=>String(f.properties?.[primaryField])===val).length;
                              return(
                                <div key={val} style={{display:"flex",alignItems:"center",gap:9}}>
                                  <span dangerouslySetInnerHTML={{__html:legendSwatch(geomType,col,shape,22,14)}}
                                    style={{flexShrink:0,display:"flex",alignItems:"center"}}/>
                                  <span style={{flex:1,fontSize:15,color:"var(--text)",overflow:"hidden",
                                    textOverflow:"ellipsis",whiteSpace:"nowrap",fontWeight:500}}>{val}</span>
                                  <span style={{fontSize:13,color:"var(--text-muted)",fontFamily:"var(--font-mono)",flexShrink:0}}>{cnt}</span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>

              {/* Sidebar footer */}
              <div style={{borderTop:"1px solid var(--border)",padding:"8px 16px",flexShrink:0,
                background:"var(--panel)",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <span style={{fontSize:15,color:"var(--text-muted)"}}>
                  {totalVisible.toLocaleString()} visible / {totalFeatures.toLocaleString()} total
                </span>
                <span style={{fontSize:15,color:"var(--text-muted)"}}>GeoHub v7</span>
              </div>
            </div>
            )}
            {/* Collapse/expand sidebar toggle */}
            <button onClick={()=>setChartsHidden(p=>!p)} title={chartsHidden?"Show charts":"Hide charts"}
              style={{position:"absolute",left:chartsHidden?0:380,top:"50%",transform:"translateY(-50%)",
                zIndex:200,width:24,minWidth:24,height:56,background:"var(--panel2)",
                border:"1px solid var(--border)",borderLeft:chartsHidden?"1px solid var(--border)":"none",
                borderRadius:chartsHidden?"0 4px 4px 0":"0 4px 4px 0",
                cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",
                color:"var(--text-muted)",padding:0,transition:"left 0.18s"}}>
              <Icon name={chartsHidden?"chevR":"chevL"} size={11}/>
            </button>

            {/* Map — uses MapSlot to position the persistent mapDivRef */}
            <div ref={dashRef} style={{flex:1,position:"relative",overflow:"hidden"}}>
              <MapSlot mapProps={mapProps} isDark={isDark}/>
              {/* Coordinate display */}
              <div style={{position:"absolute",bottom:0,left:0,height:30,display:"flex",alignItems:"center",padding:"0 14px",zIndex:500}}>
                <span style={{fontSize:13,color:"var(--text-muted)",fontFamily:"var(--font-mono)"}}>{coordDisplay==="—"?"":coordDisplay}</span>
              </div>
            </div>
          </>
        )}

        {/* LAYER PANEL */}
        {layerPanelOpen&&(
          <div className="geohub-layer-panel slide-r" style={{position:"absolute",right:0,top:0,bottom:0,width:290,
            background:"var(--panel)",borderLeft:"1px solid var(--border)",
            zIndex:600,display:"flex",flexDirection:"column",
            boxShadow:"0 8px 28px var(--shadow)"}}>
            <div style={{padding:"13px 16px",borderBottom:"1px solid var(--border)",
              display:"flex",alignItems:"center",justifyContent:"space-between"}}>
              <div style={{display:"flex",alignItems:"center",gap:8}}>
                <span style={{fontSize:20,fontWeight:600}}>Layers</span>
              </div>
              <button onClick={()=>setLayerPanelOpen(false)}
                style={{background:"none",border:"none",cursor:"pointer",color:"var(--text-muted)",padding:4}}>
                <Icon name="x" size={16}/>
              </button>
            </div>
            <div style={{flex:1,overflowY:"auto",padding:"6px 0"}}>
              {!layers.length?<EmptyMsg>No layers yet.</EmptyMsg>
                :layers.map(layer=>(
                <div key={layer.id}
                  style={{padding:"11px 16px",
                    borderLeft:`3px solid ${String(layer.id)===String(primaryLayerId)?"var(--accent)":"transparent"}`,
                    background:String(layer.id)===String(primaryLayerId)?"var(--accent-soft)":"transparent",
                    transition:"all 0.12s"}}>
                  <div style={{display:"flex",alignItems:"center",gap:10,cursor:"pointer",marginBottom:8}}
                    onClick={()=>{
                      const lid=String(layer.id);
                      setPrimaryLayerId(lid);
                      const remembered=primaryFieldMap[lid];
                      const f0=Object.keys(layer.geojson?.features?.[0]?.properties||{})[0];
                      const f=remembered||f0;
                      if(f){setPrimaryField(f);setLabelField(f);}
                    }}>
                    <div style={{width:12,height:12,
                      borderRadius:layer.type==="tile"?"2px":layer.geomType==="Polygon"?"3px":layer.geomType==="Line"?"2px":"50%",
                      background:layer.type==="tile"?"var(--text-muted)":layer.color,flexShrink:0,
                      border:layer.type==="tile"?"1px dashed var(--border)":"none"}}/>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontSize:16,fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{layer.name}</div>
                      <div style={{fontSize:15,color:"var(--text-muted)",marginTop:2}}>
                        {layer.type==="tile"
                          ?<span style={{color:"var(--accent)"}}>Tile Layer · {layer.tileUrl?.slice(0,30)}…</span>
                          :`${layer.geomType||"?"} · ${(layer.geojson?.features?.length||0).toLocaleString()} features`}
                      </div>
                    </div>
                    <button onClick={e=>{e.stopPropagation();toggleLayer(layer.id);}}
                      style={{background:"none",border:"none",cursor:"pointer",
                        color:layer.visible?"var(--text)":"var(--text-muted)",padding:3}}>
                      <Icon name={layer.visible?"eye":"eyeOff"} size={15}/>
                    </button>
                    <button onClick={e=>{e.stopPropagation();removeLayer(layer.id);}}
                      style={{background:"none",border:"none",cursor:"pointer",color:"var(--text-muted)",padding:3}}>
                      <Icon name="trash" size={14}/>
                    </button>
                  </div>
                  {/* Opacity row — for tile layers, controls tileOpacity */}
                  <div style={{display:"flex",alignItems:"center",gap:8,paddingLeft:22}}>
                    <Icon name="opacity" size={11} color="var(--text-muted)"/>
                    {layer.type==="tile"?(
                      <input type="range" min="0" max="1" step="0.05"
                        value={layer.tileOpacity??1}
                        onChange={e=>setLayers(p=>p.map(l=>l.id===layer.id?{...l,tileOpacity:+e.target.value}:l))}
                        style={{flex:1}}/>
                    ):(
                      <input type="range" min="0" max="1" step="0.05"
                        value={layerOpacity[layer.id]??1}
                        onChange={e=>setLayerOpacity(p=>({...p,[layer.id]:+e.target.value}))}
                        style={{flex:1}}/>
                    )}
                    <span style={{fontSize:13,color:"var(--text-muted)",minWidth:26,textAlign:"right",fontFamily:"var(--font-mono)"}}>
                      {Math.round(((layer.type==="tile"?layer.tileOpacity:layerOpacity[layer.id])??1)*100)}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
            <div style={{borderTop:"1px solid var(--border)",padding:12}}>
              <label style={{display:"flex",alignItems:"center",gap:8,background:"var(--panel2)",
                border:"1px dashed var(--border)",borderRadius:4,padding:"10px 14px",
                cursor:"pointer",fontSize:16,color:"var(--text)",fontWeight:500,position:"relative"}}>
                <Icon name="plus" size={14}/> Add layer
                <input type="file" multiple className="geohub-file" accept=".zip,.geojson,.json,.csv,.kml,.kmz" onChange={handleUpload}/>
              </label>
            </div>
          </div>
        )}
      </div>

      {/* ATTRIBUTE TABLE DRAWER — spans full width, below the editor/dashboard body */}
      {tableOpen&&layers.length>0&&(
        <AttributeTable
          layers={layers}
          layerId={tableLayerId}
          onLayerChange={setTableLayerId}
          onZoomToFeature={feature=>{
            if(viewMode!=="editor") setViewMode("editor");
            zoomToFeature(feature);
          }}
          onBulkEdit={bulkEditFeatures}
          onDeleteFeatures={deleteFeatures}
          onClose={()=>setTableOpen(false)}
          height={tableHeight}
          onHeightChange={setTableHeight}
        />
      )}
      </div>

      {/* MODALS */}
      {symbolEditorOpen&&(
        <SymbolEditor
          layer={activeLayer}
          customColorMap={customColorMap[String(activeLayer?.id)]||{}}
          customShapeMap={customShapeMap[String(activeLayer?.id)]||{}}
          customOpacityMap={customOpacityMap[String(activeLayer?.id)]||{}}
          customSizeMap={customSizeMap[String(activeLayer?.id)]||{}}
          customOutlineColorMap={customOutlineColorMap[String(activeLayer?.id)]||{}}
          customOutlineWidthMap={customOutlineWidthMap[String(activeLayer?.id)]||{}}
          customHollowMap={customHollowMap[String(activeLayer?.id)]||{}}
          primaryField={primaryField}
          imagery={onImagery}
          onColorChange={(cat,col)=>setCustomColorMap(p=>({...p,[String(activeLayer?.id)]:{...(p[String(activeLayer?.id)]||{}),[cat]:col}}))}
          onShapeChange={(cat,shape)=>setCustomShapeMap(p=>({...p,[String(activeLayer?.id)]:{...(p[String(activeLayer?.id)]||{}),[cat]:shape}}))}
          onOpacityChange={(cat,val)=>setCustomOpacityMap(p=>({...p,[String(activeLayer?.id)]:{...(p[String(activeLayer?.id)]||{}),[cat]:val}}))}
          onSizeChange={(cat,val)=>setCustomSizeMap(p=>({...p,[String(activeLayer?.id)]:{...(p[String(activeLayer?.id)]||{}),[cat]:val}}))}
          onOutlineColorChange={(cat,val)=>setCustomOutlineColorMap(p=>({...p,[String(activeLayer?.id)]:{...(p[String(activeLayer?.id)]||{}),[cat]:val}}))}
          onOutlineWidthChange={(cat,val)=>setCustomOutlineWidthMap(p=>({...p,[String(activeLayer?.id)]:{...(p[String(activeLayer?.id)]||{}),[cat]:val}}))}
          onHollowChange={(cat,val)=>setCustomHollowMap(p=>({...p,[String(activeLayer?.id)]:{...(p[String(activeLayer?.id)]||{}),[cat]:val}}))}
          onClose={()=>setSymbolEditorOpen(false)}
        />
      )}
      {filterPanelOpen&&(
        <FilterPanel
          layers={layers}
          features={activeLayer?.geojson?.features||[]}
          allLayerFeatures={allLayerFeatures}
          filters={filters}
          onFiltersChange={setFilters}
          onClose={()=>setFilterPanelOpen(false)}
        />
      )}
      {exportOpen&&(
        <CaptureModal
          projectTitle={projectTitle}
          onClose={()=>setExportOpen(false)}
        />
      )}
      {layoutPickerOpen&&(
        <LayoutPicker
          onPick={key=>setLayoutKey(key)}
          onClose={()=>setLayoutPickerOpen(false)}
        />
      )}
      {tileModalOpen&&(
        <TileLayerModal
          layerCount={layers.length}
          onAdd={layer=>{addLayer(layer);}}
          onClose={()=>setTileModalOpen(false)}
        />
      )}
      {analysisOpen&&(
        <AnalysisModal
          layers={layers}
          onAddLayer={addLayer}
          onClose={()=>setAnalysisOpen(false)}
        />
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════
   ROOT
═══════════════════════════════════════════ */
export default function App(){
  const [ready,setReady]=useState(false);
  const [screen,setScreen]=useState("projects");
  const [project,setProject]=useState(null);
  const [theme,setTheme]=useState(()=>localStorage.getItem("geohub_theme")||"dark");

  useEffect(()=>{
    document.documentElement.dataset.theme=theme;
    localStorage.setItem("geohub_theme",theme);
  },[theme]);

  useEffect(()=>{
    loadStyle(CDN.leaflet_css);
    Promise.all([
      loadScript(CDN.leaflet_js),loadScript(CDN.papaparse),
      loadScript(CDN.chartjs),loadScript(CDN.shpjs),
      loadScript(CDN.html2canvas),loadScript(CDN.jspdf),
      loadScript(CDN.togeojson),loadScript(CDN.jszip),loadScript(CDN.turf),
      loadScript(CDN.leaflet_image),
      // Charts are drawn on canvas, so their fonts must be ready first
      ...['500 15px "Barlow Condensed"','600 15px "Barlow Condensed"','400 13px "IBM Plex Mono"','500 13px "IBM Plex Mono"'].map(f=>document.fonts.load(f).catch(()=>{})),
    ]).then(()=>loadScript(CDN.vectorgrid)).then(()=>setReady(true)).catch(console.error);
  },[]);

  const toggleTheme=()=>setTheme(t=>t==="dark"?"light":"dark");

  if(!ready) return(
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100vh",
      color:"var(--text-muted)",fontSize:18}}>
      Loading GeoHub…
    </div>
  );

  if(screen==="projects")
    return <ProjectsPage onOpen={p=>{setProject(p);setScreen("dashboard");}} theme={theme} onThemeToggle={toggleTheme}/>;

  if(!project) return null;

  return <Dashboard key={project.id} project={project} onBack={()=>{setScreen("projects");setProject(null);}} theme={theme} onThemeToggle={toggleTheme}/>;
}