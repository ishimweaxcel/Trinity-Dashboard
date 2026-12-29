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
      <defs><linearGradient id="tm-lines" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1400" y2="300">
        {["blue","green","yellow","blue","green","yellow"].map((c, i) => <stop key={i} offset={i / 5} stopColor={`var(--tm-${c})`}/>)}
      </linearGradient></defs>
      <path d={contourPath()} fill="none" stroke="url(#tm-lines)" strokeWidth="1.6"/>
    </svg>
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
      <g className="pic-top">{shapes?.map((p, i) => p.kind === "pt"
        ? p.xy.map(([x, y], j) => <circle key={i + "_" + j} cx={x} cy={y} r="4" fill={p.c} stroke="var(--bg)"/>)
        : <path key={i} d={"M" + p.xy.map(q => q.join(" ")).join("L") + (p.kind === "pg" ? "Z" : "")}
            fill={p.kind === "pg" ? p.c : "none"} stroke={p.kind === "pg" ? "var(--bg)" : p.c} strokeWidth={p.kind === "pg" ? .8 : 2}/>)}</g>
    </svg>
  );
}
