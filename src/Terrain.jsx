import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "./HomeArt.jsx";
import rwaImg from "./terrain/rwamagana.jpg";
import rwaH from "./terrain/rwamagana-height.png";
import kglImg from "./terrain/kigali.jpg";
import kglH from "./terrain/kigali-height.png";

/* Real terrain, 19.56 km square. Heights are packed in the red and green channels. */
const PLACES = [
  { name: "Rwamagana", img: rwaImg, height: rwaH, relief: 1775 - 1349 },
  { name: "Kigali", img: kglImg, height: kglH, relief: 2067 - 1337 },
];
const N = 192, EXAGGERATION = 5, METRE = 2 / 19560 * EXAGGERATION, FLOOR = -0.2;

const VS = `#version 300 es
in vec2 p; in float ha, hb, foot;
uniform mat4 vp; uniform float grow, blend, hover, rip; uniform vec2 ptr, ripAt;
out vec3 pos; out float land; out float side;
void main(){
  float g = smoothstep(0., 1., grow * 2.4 - length(p));
  float h = mix(ha, hb, blend) * g;
  land = h;
  float d = distance(p, ptr), r = distance(p, ripAt);
  h += hover * .07 * exp(-d * d / .035);
  h += .06 * (1. - rip) * exp(-pow((r - rip * 2.6) / .12, 2.)) * step(.001, rip);
  pos = vec3(p.x, foot > 1.5 ? ${FLOOR.toFixed(2)} : h, p.y);
  side = step(.5, foot);
  gl_Position = vp * vec4(pos, 1.);
}`;
const FS = `#version 300 es
precision highp float;
in vec3 pos; in float land; in float side;
uniform sampler2D ta, tb; uniform float blend, hover, rip, time, top; uniform vec2 ptr, ripAt;
out vec4 o;
const vec3 BLUE = vec3(0., .643, .894), GREEN = vec3(0., .498, .004), YELLOW = vec3(.973, .820, 0.), DARK = vec3(0., .09, .13);
vec3 brand(float t){ t = clamp(t, 0., 1.); return t < .5 ? mix(BLUE, GREEN * 1.35, t * 2.) : mix(GREEN * 1.35, YELLOW, t * 2. - 1.); }
void main(){
  if (side > .5) {
    float y = pos.y + .008 * sin(pos.x * 5. + pos.z * 5. + time);
    vec3 c = y < -.155 ? DARK : y < -.105 ? BLUE : y < -.06 ? GREEN : y < -.02 ? YELLOW : vec3(.36, .25, .19);
    o = vec4(c, 1.); return;
  }
  vec2 uv = pos.xz * .5 + .5;
  vec3 c = mix(texture(ta, uv).rgb, texture(tb, uv).rgb, blend);
  c = pow(c * 1.9, vec3(.92));
  vec3 n = normalize(cross(dFdy(pos), dFdx(pos))); if (n.y < 0.) n = -n;
  c *= .55 + .75 * max(0., dot(n, normalize(vec3(-.6, .8, -.35))));
  vec3 b = brand(land / top);
  float v = land * 14. / top, w = fwidth(v);
  float line = w < .002 ? 0. : 1. - smoothstep(.4, 1.5, abs(fract(v - .5) - .5) / w);
  float d = distance(pos.xz, ptr), near = hover * exp(-d * d / .16);
  b = mix(b, brand(1. - d / .55), clamp(near * 3., 0., 1.)); // yellow at the pointer, then green, then blue
  c = mix(c, b, near * .62);
  c = mix(c, mix(vec3(1.), b * 1.25, clamp(near * 2., 0., 1.)), line * (.16 + near * .8));
  float ring = step(.001, rip) * (1. - rip) * exp(-pow((distance(pos.xz, ripAt) - rip * 2.6) / .13, 2.));
  c = mix(c, brand(rip * 1.1), ring);
  o = vec4(c, 1.);
}`;

const sub = (a, b) => a.map((v, i) => v - b[i]);
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const norm = a => { const l = Math.hypot(...a); return a.map(v => v / l); };
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];

function loadImage(src) { const i = new Image(); i.src = src; return i.decode().then(() => i); }
async function loadHeights({ height, relief }) {
  const c = document.createElement("canvas"); c.width = c.height = N;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(await loadImage(height), 0, 0);
  const d = x.getImageData(0, 0, N, N).data, h = new Float32Array(N * N);
  for (let i = 0; i < h.length; i++) h[i] = (d[i*4] * 256 + d[i*4+1]) / 65535 * relief * METRE;
  return h;
}

/* One grid for the surface, plus walls down to a flat floor so it reads as a cut block of land. */
function buildMesh(A, B) {
  const v = [], ix = [], at = (i, j, foot) => { const k = j * N + i; v.push(i/(N-1)*2-1, j/(N-1)*2-1, A[k], B[k], foot); return v.length / 5 - 1; };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) at(i, j, 0);
  for (let j = 0; j < N-1; j++) for (let i = 0; i < N-1; i++) { const a = j*N+i; ix.push(a, a+1, a+N, a+1, a+N+1, a+N); }
  for (const f of [k => [k, 0], k => [k, N-1], k => [0, k], k => [N-1, k]]) for (let k = 0; k < N-1; k++) {
    const a = at(...f(k), 1), b = at(...f(k+1), 1), c = at(...f(k), 2), d = at(...f(k+1), 2);
    ix.push(a, b, c, b, d, c);
  }
  return [new Float32Array(v), new Uint32Array(ix)];
}

export default function Terrain() {
  const canvas = useRef(null), api = useRef(null);
  const [place, setPlace] = useState(0), [paused, setPaused] = useState(false), [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = canvas.current, still = reducedMotion();
    const gl = el.getContext("webgl2", { antialias: true, alpha: true });
    let dead = false, raf = 0, visible = true;
    const s = { grow: still ? 1 : 0, blend: 0, to: 0, hover: 0, over: 0, ptr: [0, 0], aim: [0, 0], rip: 0, ripAt: [0, 0],
      turn: 0, tilt: 0, wantTurn: 0, wantTilt: 0, clock: 0, last: 0, paused: false };
    const stop = () => { dead = true; cancelAnimationFrame(raf); };
    if (!gl) { queueMicrotask(() => { if (!dead) setFailed(true); }); return stop; }

    let cam;
    const camera = () => {
      const aspect = el.width / el.height, dist = 4.6 * Math.max(1, 1.5 / aspect);
      const yaw = -.62 + s.turn + Math.sin(s.clock * .16) * .22, pitch = .6 + s.tilt;
      const eye = [Math.sin(yaw)*Math.cos(pitch)*dist, Math.sin(pitch)*dist, Math.cos(yaw)*Math.cos(pitch)*dist];
      const f = norm(sub([0, -.1, 0], eye)), r = norm(cross(f, [0, 1, 0])), u = cross(r, f), t = Math.tan(.26), n = .5, z = 12;
      const X = 1 / (t * aspect), Y = 1 / t, a = (z + n) / (n - z), b = 2 * z * n / (n - z), e = [-dot(r, eye), -dot(u, eye), dot(f, eye)];
      cam = { eye, f, r, u, t, aspect };
      return [X*r[0], Y*u[0], -a*f[0], f[0], X*r[1], Y*u[1], -a*f[1], f[1], X*r[2], Y*u[2], -a*f[2], f[2], X*e[0], Y*e[1], a*e[2]+b, -e[2]];
    };
    const ground = ev => { // where the pointer meets the land
      const q = el.getBoundingClientRect(), x = ((ev.clientX-q.left)/q.width*2-1)*cam.t*cam.aspect, y = (1-(ev.clientY-q.top)/q.height*2)*cam.t;
      const d = cam.f.map((v, i) => v + cam.r[i]*x + cam.u[i]*y); if (d[1] > -.01) return null;
      const k = (.09 - cam.eye[1]) / d[1], p = [cam.eye[0]+d[0]*k, cam.eye[2]+d[2]*k];
      return Math.max(Math.abs(p[0]), Math.abs(p[1])) < 1.08 ? p : null;
    };
    const ripple = at => { if (!still) { s.ripAt = at; s.rip = .002; } };

    Promise.all([...PLACES.map(loadHeights), ...PLACES.map(p => loadImage(p.img))]).then(([A, B, ia, ib]) => {
      if (dead) return;
      const pr = gl.createProgram();
      [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]].forEach(([t, src]) => { const h = gl.createShader(t); gl.shaderSource(h, src); gl.compileShader(h); gl.attachShader(pr, h); });
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr) || "shader");
      gl.useProgram(pr);
      const [v, ix] = buildMesh(A, B);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix, gl.STATIC_DRAW);
      [["p", 2, 0], ["ha", 1, 8], ["hb", 1, 12], ["foot", 1, 16]].forEach(([n, c, o]) => { const l = gl.getAttribLocation(pr, n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, c, gl.FLOAT, false, 20, o); });
      [ia, ib].forEach((im, i) => {
        gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, im); gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      });
      const U = Object.fromEntries(["vp","grow","blend","hover","rip","ptr","ripAt","ta","tb","time","top"].map(n => [n, gl.getUniformLocation(pr, n)]));
      gl.uniform1i(U.ta, 0); gl.uniform1i(U.tb, 1); gl.enable(gl.DEPTH_TEST);
      const tops = PLACES.map(p => p.relief * METRE);

      const draw = now => {
        raf = 0; if (dead) return;
        const dt = Math.min(.05, (now - (s.last || now)) / 1000); s.last = now;
        const ease = (a, b, k) => still ? b : a + (b - a) * (1 - Math.exp(-dt * k));
        if (!s.paused && !still) s.clock += dt;
        if (s.grow < 1) s.grow = Math.min(1, s.grow + dt / 2);
        if (s.rip) { s.rip += dt / 1.5; if (s.rip >= 1) s.rip = 0; }
        s.blend = ease(s.blend, s.to, 3.2); s.hover = ease(s.hover, s.over, 6); s.turn = ease(s.turn, s.wantTurn, 3); s.tilt = ease(s.tilt, s.wantTilt, 3);
        s.ptr = s.ptr.map((q, i) => ease(q, s.aim[i], 12));
        gl.viewport(0, 0, el.width, el.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniformMatrix4fv(U.vp, false, camera());
        for (const k of ["grow", "blend", "hover", "rip"]) gl.uniform1f(U[k], s[k]);
        gl.uniform1f(U.time, s.clock); gl.uniform1f(U.top, tops[0] + (tops[1] - tops[0]) * s.blend);
        gl.uniform2fv(U.ptr, s.ptr); gl.uniform2fv(U.ripAt, s.ripAt);
        gl.drawElements(gl.TRIANGLES, ix.length, gl.UNSIGNED_INT, 0);
        const busy = s.grow < 1 || s.rip || Math.abs(s.blend - s.to) > .002 || Math.abs(s.hover - s.over) > .004
          || Math.abs(s.turn - s.wantTurn) > .001 || Math.abs(s.tilt - s.wantTilt) > .001 || Math.hypot(s.ptr[0]-s.aim[0], s.ptr[1]-s.aim[1]) > .002;
        if (visible && !still && (busy || !s.paused)) kick(); else s.last = 0;
      };
      const kick = () => { if (!raf && !dead) raf = requestAnimationFrame(draw); };
      const size = () => { const r = Math.min(devicePixelRatio || 1, 1.75); el.width = Math.max(1, el.clientWidth * r); el.height = Math.max(1, el.clientHeight * r); kick(); };
      const ro = new ResizeObserver(size); ro.observe(el);
      const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) kick(); }); io.observe(el);
      const move = ev => {
        if (!cam) return;
        const q = el.getBoundingClientRect(), g = ground(ev);
        if (!still) { s.wantTurn = ((ev.clientX - q.left) / q.width - .5) * .5; s.wantTilt = ((ev.clientY - q.top) / q.height - .5) * .22; }
        if (g) { if (!s.over) { s.ptr = g; ripple(g); } s.aim = g; }
        s.over = g ? 1 : 0; kick();
      };
      const leave = () => { s.over = 0; s.wantTurn = s.wantTilt = 0; kick(); };
      const down = ev => { const g = cam && ground(ev); if (g) { ripple(g); kick(); } };
      el.addEventListener("pointermove", move); el.addEventListener("pointerleave", leave); el.addEventListener("pointerdown", down);
      size();
      api.current = {
        go(i) { if (s.to !== i) { s.to = i; ripple([0, 0]); kick(); } },
        pause(v) { s.paused = v; kick(); },
        end() { ro.disconnect(); io.disconnect(); el.removeEventListener("pointermove", move); el.removeEventListener("pointerleave", leave); el.removeEventListener("pointerdown", down); },
      };
    }).catch(e => { console.error(e); if (!dead) setFailed(true); });
    return () => { stop(); api.current?.end(); api.current = null; };
  }, []);

  const pick = i => { setPlace(i); api.current?.go(i); };
  return (
    <div className="terrain">
      <canvas ref={canvas} hidden={failed} role="img" aria-label={`3D view of the land around ${PLACES[place].name}`}/>
      {failed && <img src={PLACES[place].img} alt={`Satellite image of ${PLACES[place].name}`}/>}
      <div className="terrain-bar">
        <div className="terrain-tabs" role="group" aria-label="Place">
          {PLACES.map((p, i) => <button key={p.name} aria-pressed={place === i} onClick={() => pick(i)}>{p.name}</button>)}
        </div>
        <button className="terrain-pause" onClick={() => { setPaused(!paused); api.current?.pause(!paused); }}>{paused ? "Play motion" : "Pause motion"}</button>
      </div>
    </div>
  );
}
