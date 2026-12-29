import { useMemo } from "react";
import { classColours } from "./mapColours.js";

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* Contour lines of a smooth made-up surface (marching squares). Decoration only. */
const contourPath = (() => {
  let cached;
  return () => {
    if (cached) return cached;
    const W = 140, H = 90, S = 10;
    const hills = [[22,20,16,1],[60,58,22,1.2],[104,24,20,1.1],[126,70,17,.9],[82,8,12,.6],[8,74,15,.8],[40,40,12,-.5]];
    const f = (x, y) => hills.reduce((s, [a, b, r, h]) => s + h * Math.exp(-((x-a)**2 + (y-b)**2) / (2*r*r)), 0)
      + .05 * Math.sin(x*.45 + y*.2) + .04 * Math.cos(y*.5 - x*.15);
    const g = Array.from({ length: H+1 }, (_, y) => Array.from({ length: W+1 }, (_, x) => f(x, y)));
    let d = "";
    for (let l = -.3; l < 1.4; l += .085) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const c = [[x,y,g[y][x]],[x+1,y,g[y][x+1]],[x+1,y+1,g[y+1][x+1]],[x,y+1,g[y+1][x]]], p = [];
      for (let i = 0; i < 4; i++) {
        const [ax,ay,av] = c[i], [bx,by,bv] = c[(i+1)%4];
        if ((av < l) !== (bv < l)) { const t = (l-av)/(bv-av); p.push(((ax+(bx-ax)*t)*S).toFixed(1)+" "+((ay+(by-ay)*t)*S).toFixed(1)); }
      }
      for (let i = 0; i+1 < p.length; i += 2) d += `M${p[i]}L${p[i+1]}`;
    }
    return (cached = d);
  };
})();

export function Contours() {
  return (
    <svg className="contours" viewBox="0 0 1400 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <path d={contourPath()} fill="none" stroke="currentColor" strokeWidth="1"/>
    </svg>
  );
}

/* A small stack of map layers. It separates once on opening, then tilts with the pointer. */
export function LayerStack() {
  const plane = z => ({ style: { "--z": z + "px" }, viewBox: "0 0 100 100" });
  return (
    <div className="stack" aria-hidden="true">
      <div className="stack-in">
        <svg {...plane(-75)}>
          <rect width="100" height="100" fill="var(--panel)" stroke="var(--border)" strokeWidth=".6"/>
          <svg x="0" y="0" width="100" height="100" viewBox="300 200 560 560"><path d={contourPath()} fill="none" stroke="var(--text-muted)" strokeWidth="2" opacity=".55"/></svg>
        </svg>
        <svg {...plane(-15)} stroke="var(--bg)" strokeWidth=".8">
          <path d="M4 6 44 4 50 30 30 44 6 38Z" fill="#2F7D4F"/>
          <path d="M50 4 95 8 92 40 62 42 53 29Z" fill="#C9A227"/>
          <path d="M6 43 30 48 40 70 26 95 5 92Z" fill="#B09A7D"/>
          <path d="M66 47 94 45 95 94 70 90 60 68Z" fill="#2F7D4F"/>
          <path d="M34 47 51 35 61 46 56 66 65 92 31 95 45 70Z" fill="#6DBFA8"/>
        </svg>
        <svg {...plane(45)} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M52 2C46 20 60 30 54 46S48 74 56 98" stroke="#2C7FB8" strokeWidth="2.6"/>
          <path d="M2 60 28 52 48 56 72 40 98 44M28 52 24 20 36 2M72 40 80 70 74 98" stroke="var(--text)" strokeWidth="1"/>
        </svg>
        <svg {...plane(100)} fill="var(--text)" stroke="var(--bg)" strokeWidth="1">
          {[[28,52],[24,22],[72,40],[80,70],[42,80],[60,20]].map(([x,y]) => <circle key={x} cx={x} cy={y} r="3"/>)}
        </svg>
      </div>
    </div>
  );
}

/* Card picture, drawn from the project's own layers and colours. */
export function ProjectPicture({ project }) {
  const shapes = useMemo(() => {
    const feats = [];
    (project.layers || []).filter(l => l.visible !== false && l.geojson?.features?.length).forEach(l => {
      const all = l.geojson.features, step = Math.max(1, all.length / 300);
      const colours = classColours(all, project.primaryField, project.customColorMap?.[String(l.id)]);
      for (let i = 0; i < all.length; i += step) {
        const f = all[Math.floor(i)];
        if (f?.geometry?.coordinates) feats.push({ g: f.geometry, c: colours[String(f.properties?.[project.primaryField] ?? "N/A")] || l.color });
      }
    });
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    const parts = feats.flatMap(({ g, c }) => {
      const t = g.type, k = g.coordinates;
      const lines = t === "Point" ? [[k]] : t === "MultiPoint" || t === "LineString" ? [k]
        : t === "Polygon" || t === "MultiLineString" ? k : t === "MultiPolygon" ? k.flat() : [];
      return lines.map(line => {
        const every = Math.max(1, Math.ceil(line.length / 60));
        const pts = line.filter((_, i) => i % every === 0);
        pts.forEach(([x, y]) => { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; });
        return { kind: t.includes("Point") ? "pt" : t.includes("Line") ? "ln" : "pg", pts, c };
      });
    });
    if (!Number.isFinite(w)) return null;
    const cos = Math.cos((s + n) / 2 * Math.PI / 180) || 1;
    const k = Math.min(340 / Math.max((e - w) * cos, 1e-6), 240 / Math.max(n - s, 1e-6));
    const X = x => (200 + (x - (w + e) / 2) * cos * k).toFixed(1), Y = y => (150 - (y - (s + n) / 2) * k).toFixed(1);
    return parts.map(p => ({ ...p, xy: p.pts.map(([x, y]) => [X(x), Y(y)]) }));
  }, [project]);

  return (
    <svg viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <svg width="400" height="300" viewBox="500 300 560 420"><path d={contourPath()} fill="none" stroke="var(--text-muted)" strokeWidth="1.2" opacity={shapes ? .18 : .4}/></svg>
      {shapes?.map((p, i) => p.kind === "pt"
        ? p.xy.map(([x, y], j) => <circle key={i + "_" + j} cx={x} cy={y} r="4" fill={p.c} stroke="var(--bg)"/>)
        : <path key={i} d={"M" + p.xy.map(q => q.join(" ")).join("L") + (p.kind === "pg" ? "Z" : "")}
            fill={p.kind === "pg" ? p.c : "none"} stroke={p.kind === "pg" ? "var(--bg)" : p.c} strokeWidth={p.kind === "pg" ? .8 : 2}/>)}
    </svg>
  );
}
