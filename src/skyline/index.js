// The city from far away: every tall building and the landmarks as one cheap far mesh, and the real hills on the horizon
// behind them (docs/SKYLINE.md). One mesh, one material, ONE draw call. Static data (src/skyline/far_data.js, generated from
// the game's own buildings and public terrain: tools/skyline/), the same on every screen; nothing moves, nothing is shared.
//
// Why it looks right and costs little: past the distance where the haze would start to wash a tower out, its far version
// (a shell a little outside the real one) takes over, with the same colour and the same haze at that moment, and from there
// on the haze stops thickening above the rooftops. The tower stays readable; its feet still melt into the ground haze.
// A phone's real towers go on being hidden past its fog as before (src/stream/streamer.js fogCull). Nearer than that
// distance a far tower's vertices are thrown out of the clip box: no pixels.
import * as THREE from '../../vendor/three/three.module.js';
import { BUILDINGS, HORIZON, MASTS, LANDMARKS } from './far_data.js';

/** the haze a far tower keeps above the rooftops: 0 = none, 1 = the fog colour */
export const HAZE_CAP = 0.3;
const OUTSET = 1.4;                 // (m: outside the real walls, so the shell hides what's behind it at the hand-over)
const HILL_R = 4300;                // (drawn on a shell round the camera, at their true bearing and angle from wherever you stand)
const K_CITY = 1, K_HILL = 0;

function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

class Sink {
  constructor() { this.p = []; this.n = []; this.c = []; this.i = []; this.a = []; this.count = 0; }
  /** one vertex. rgb: 0..1 (the square root of linear); kind K_*; a0, a1: the centre (a city thing), or the layer and bottom flag (a hill) */
  v(x, y, z, nx, ny, nz, r, g, b, kind, a0, a1) {
    this.p.push(x, y, z); this.n.push(nx * 127, ny * 127, nz * 127); this.c.push(r * 255, g * 255, b * 255, kind * 255); this.a.push(a0, a1);
    return this.count++;
  }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
}
const unpack = c => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];

/** a double-faced flat ribbon from A to B, half-width (wx, wy, wz): the truss members */
function ribbon(S, A, B, wx, wy, wz, col, cx, cz) {
  const [r, g, b] = col;
  const dx = B[0] - A[0], dy = B[1] - A[1], dz = B[2] - A[2];
  let nx = dy * wz - dz * wy, ny = dz * wx - dx * wz, nz = dx * wy - dy * wx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  for (const s of [1, -1]) {
    const i0 = S.v(A[0] - wx, A[1] - wy, A[2] - wz, nx * s, ny * s, nz * s, r, g, b, K_CITY, cx, cz);
    const i1 = S.v(B[0] - wx, B[1] - wy, B[2] - wz, nx * s, ny * s, nz * s, r, g, b, K_CITY, cx, cz);
    const i2 = S.v(B[0] + wx, B[1] + wy, B[2] + wz, nx * s, ny * s, nz * s, r, g, b, K_CITY, cx, cz);
    const i3 = S.v(A[0] + wx, A[1] + wy, A[2] + wz, nx * s, ny * s, nz * s, r, g, b, K_CITY, cx, cz);
    if (s > 0) S.quad(i0, i1, i2, i3); else S.quad(i0, i3, i2, i1);
  }
}

/** a prism: outline [x0, z0, x1, z1 ...] from y0 up to y1; three colours bottom, middle, top */
function prism(S, ring, y0, y1, c0, c1, c2, cxo, czo, outset = OUTSET) {
  const n = ring.length / 2; let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += ring[i * 2]; cz += ring[i * 2 + 1]; } cx /= n; cz /= n;
  const P = [];
  for (let i = 0; i < n; i++) { const dx = ring[i * 2] - cx, dz = ring[i * 2 + 1] - cz, l = Math.hypot(dx, dz) || 1; P.push(ring[i * 2] + dx / l * outset, ring[i * 2 + 1] + dz / l * outset); }
  let area = 0; for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += P[i * 2] * P[j * 2 + 1] - P[j * 2] * P[i * 2 + 1]; }
  const ccw = area > 0;                            // (x, z: which way round the outline runs, so every wall faces out)
  const X = cxo ?? cx, Z = czo ?? cz, top = y1 + 0.8;
  const mid = top - y0 > 70 ? y0 + 42 : null;      // (a tall one has a row at 42 m: its haze lifts off above the rooftops)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = P[i * 2], az = P[i * 2 + 1], bx = P[j * 2], bz = P[j * 2 + 1];
    const l = Math.hypot(bx - ax, bz - az); if (l < 1e-3) continue;
    const nx = (ccw ? -(bz - az) : bz - az) / l, nz = (ccw ? bx - ax : -(bx - ax)) / l;
    const row = (y, c) => [S.v(ax, y, az, nx, 0, nz, c[0], c[1], c[2], K_CITY, X, Z), S.v(bx, y, bz, nx, 0, nz, c[0], c[1], c[2], K_CITY, X, Z)];
    const wall = (lo, hi) => { if (ccw) S.quad(lo[0], hi[0], hi[1], lo[1]); else S.quad(lo[0], lo[1], hi[1], hi[0]); };
    const r0 = row(y0, c0), r2 = row(top, c2);
    if (mid) { const r1 = row(mid, c1); wall(r0, r1); wall(r1, r2); } else wall(r0, r2);
  }
  // the roof, a fan (seen from a tower or a bridge)
  const c = S.v(cx, top, cz, 0, 1, 0, c2[0], c2[1], c2[2], K_CITY, X, Z); const f = [];
  for (let i = 0; i < n; i++) f.push(S.v(P[i * 2], top, P[i * 2 + 1], 0, 1, 0, c2[0], c2[1], c2[2], K_CITY, X, Z));
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; if (ccw) S.i.push(c, f[i], f[j]); else S.i.push(c, f[j], f[i]); }
}

function hills(S) {
  const rnd = mulberry(0x5b1d);
  const wave = len => { const a = Array.from({ length: Math.ceil(1440 / len) + 1 }, () => rnd()); a[a.length - 1] = a[0]; return (k, n) => { const f = k / n * (a.length - 1), i = Math.floor(f), t = f - i, u = t * t * (3 - 2 * t); return a[i] * (1 - u) + a[i + 1] * u; }; };
  const w1 = wave(24), w2 = wave(7), w3 = wave(2);
  const ridge = (k, n, h, amp) => (w1(k, n) * 26 + w2(k, n) * 11 + w3(k, n) * 5) * amp * Math.min(1.5, 0.3 + Math.max(0, h) / 120);
  const LAYER = [["far", 2, [0.22, 0.27, 0.32]], ["mid", 1, [0.21, 0.27, 0.27]], ["near", 0, [0.20, 0.28, 0.21]]];
  for (const [key, layer, col] of LAYER) {
    const H = HORIZON[key], STEP = key === 'near' ? 4 : 2;       // (1 deg of data; a vertex every 1/4 or 1/2 deg)
    const first = S.count, n = 360 * STEP;
    for (let k = 0; k < n; k++) {
      const f = k / STEP, a = Math.floor(f), t = f - a, b = (a + 1) % 360;
      const d = H[a * 2] * (1 - t) + H[b * 2] * t, h = H[a * 2 + 1] * (1 - t) + H[b * 2 + 1] * t;
      // (the tree line and the roofs along a ridge, in three sizes: the terrain data is smooth at this spacing. Estimated, not surveyed)
      const rough = ridge(k, n, h, key === 'near' ? 1 : key === 'mid' ? 0.55 : 0.25);
      const az = f * Math.PI / 180, sx = Math.sin(az), cz = -Math.cos(az);
      const x = HORIZON.centre[0] + sx * d, z = HORIZON.centre[1] + cz * d;
      S.v(x, h + rough, z, sx, 0, cz, col[0], col[1], col[2], K_HILL, layer, 0);
      S.v(x, -d * 0.012, z, sx, 0, cz, col[0], col[1], col[2], K_HILL, layer, 1);      // (a little under the level horizon, in the haze)
    }
    for (let k = 0; k < n; k++) { const j = (k + 1) % n, a = first + k * 2, b = first + j * 2; S.quad(a + 1, b + 1, b, a); }   // (front faces, seen from the middle looking out)
  }
  // the broadcast masts on Mt Coot-tha's ridge: thin, in their real places (OSM), heights estimated
  for (const [x, z, y0, y1] of MASTS) {
    const dx = x - HORIZON.centre[0], dz = z - HORIZON.centre[1], l = Math.hypot(dx, dz) || 1, wx = -dz / l * 9, wz = dx / l * 9;
    const c = [0.30, 0.31, 0.33];
    for (const k of [0, 1]) {
      const y = k ? y1 : y0, w = k ? 0.35 : 1;
      S.v(x - wx * w, y, z - wz * w, dx / l, 0, dz / l, c[0], c[1], c[2], K_HILL, 0, 0);
      S.v(x + wx * w, y, z + wz * w, dx / l, 0, dz / l, c[0], c[1], c[2], K_HILL, 0, 0);
    }
    const a = S.count - 4; S.quad(a, a + 2, a + 3, a + 1); S.quad(a, a + 1, a + 3, a + 2);
  }
}

function storyBridge(S) {
  // the steel's two trusses, a coarser panel than the near one (the same numbers: src/osm/landmarks.js, src/osm/ground.js STORY)
  const L = LANDMARKS.story, axis = [L.n1[0] - L.n0[0], L.n1[1] - L.n0[1]], len = Math.hypot(axis[0], axis[1]); axis[0] /= len; axis[1] /= len;
  const side = [-axis[1], axis[0]], cx = (L.n0[0] + L.n1[0]) / 2, cz = (L.n0[1] + L.n1[1]) / 2;
  const deck = z => (z <= L.pierN ? L.cliff + (L.deck - L.cliff) * Math.max(0, Math.min(1, (z - L.zN) / (L.pierN - L.zN))) : L.deck);
  const mid = (L.pierN + L.pierS) / 2, half = (L.pierS - L.pierN) / 2;
  const topH = z => (z < L.pierN ? 9 + 37 * Math.pow((z - L.zN) / (L.pierN - L.zN), 1.25) : z > L.pierS ? 9 + 37 * Math.pow((L.zS - z) / (L.zS - L.pierS), 1.25) : 15 + 31 * Math.pow(Math.abs(z - mid) / half, 2.2));
  const at = (z, off) => { const t = (z - L.zN) / (L.zS - L.zN); return [L.n0[0] + (L.n1[0] - L.n0[0]) * t + side[0] * off, L.n0[1] + (L.n1[1] - L.n0[1]) * t + side[1] * off]; };
  const col = unpack(L.col), panel = 24.6, n = Math.round((L.zS - L.zN) / panel), zs = Array.from({ length: n + 1 }, (_, i) => L.zN + (L.zS - L.zN) * i / n);
  for (const pz of [L.pierN, L.pierS]) { let bi = 0; for (let i = 1; i <= n; i++) if (Math.abs(zs[i] - pz) < Math.abs(zs[bi] - pz)) bi = i; zs[bi] = pz; }
  const B = (z, o) => { const p = at(z, o); return [p[0], deck(z) - 1.4, p[1]]; }, T = (z, o) => { const p = at(z, o); return [p[0], deck(z) - 1.4 + topH(z), p[1]]; };
  const lift = 1.0, flat = 0.9;
  for (const o of [-12.8, 12.8]) for (let i = 0; i <= n; i++) {
    const z = zs[i];
    ribbon(S, B(z, o), T(z, o), axis[0] * flat, 0, axis[1] * flat, col, cx, cz);
    if (i === n) continue;
    const z2 = zs[i + 1];
    ribbon(S, T(z, o), T(z2, o), 0, lift, 0, col, cx, cz); ribbon(S, B(z, o), B(z2, o), 0, lift * 1.3, 0, col, cx, cz);
    const toPier = Math.abs(z2 - L.pierN) < Math.abs(z - L.pierN) || Math.abs(z2 - L.pierS) < Math.abs(z - L.pierS);
    const d = toPier ? [B(z, o), T(z2, o)] : [T(z, o), B(z2, o)];
    ribbon(S, d[0], d[1], axis[0] * flat * 0.7, 0, axis[1] * flat * 0.7, col, cx, cz);
  }
  const pc = unpack(L.pier);
  for (const pz of [L.pierN, L.pierS]) {
    const c = at(pz, 0), a = axis, s = side;
    prism(S, [c[0] - a[0] * 5 - s[0] * 16, c[1] - a[1] * 5 - s[1] * 16, c[0] + a[0] * 5 - s[0] * 16, c[1] + a[1] * 5 - s[1] * 16, c[0] + a[0] * 5 + s[0] * 16, c[1] + a[1] * 5 + s[1] * 16, c[0] - a[0] * 5 + s[0] * 16, c[1] - a[1] * 5 + s[1] * 16], -6, deck(pz) - 2.2, pc, pc, pc, cx, cz, 0);
  }
}

function wheel(S) {
  const W = LANDMARKS.wheel, col = unpack(W.col), u = W.u, seg = 18;
  const P = a => [W.x + u[0] * Math.cos(a) * W.r, W.y + Math.sin(a) * W.r, W.z + u[1] * Math.cos(a) * W.r];
  for (let i = 0; i < seg; i++) {
    const a = i / seg * Math.PI * 2, b = (i + 1) / seg * Math.PI * 2, A = P(a), m = (a + b) / 2, w = 1.2;
    ribbon(S, A, P(b), u[0] * Math.cos(m) * w, Math.sin(m) * w, u[1] * Math.cos(m) * w, col, W.x, W.z);
    if (i % 3 === 0) ribbon(S, [W.x, W.y, W.z], A, -u[0] * Math.sin(a) * 0.6, Math.cos(a) * 0.6, -u[1] * Math.sin(a) * 0.6, col, W.x, W.z);
  }
  for (const s of [-1, 1]) ribbon(S, [W.x + s * u[0] * 11, 0, W.z + s * u[1] * 11], [W.x, W.y, W.z], u[0] * 1.2, 0, u[1] * 1.2, col, W.x, W.z);
}

export function buildGeometry() {
  const S = new Sink();
  for (const [h, minh, y0, c0, c1, c2, ring] of BUILDINGS) prism(S, ring.map(v => v / 10), y0 + minh, y0 + h, unpack(c0), unpack(c1), unpack(c2));
  storyBridge(S);
  wheel(S);
  for (const b of LANDMARKS.prisms) { const c = b.c.map(unpack); prism(S, b.ring, b.y0, b.y1, c[0], c[1], c[2], b.cx, b.cz, 0.6); }   // (City Hall and its clock tower)
  const cityVerts = S.count;
  hills(S);
  const n = S.count, g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(S.p), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(S.n), 3, true));
  g.setAttribute('aCol', new THREE.BufferAttribute(new Uint8Array(S.c), 4, true));
  g.setAttribute('aInfo', new THREE.BufferAttribute(new Int16Array(S.a), 2));
  g.setIndex(new THREE.BufferAttribute(n < 65536 ? new Uint16Array(S.i) : new Uint32Array(S.i), 1));
  return { geometry: g, verts: n, tris: S.i.length / 3, cityVerts, bytes: n * (12 + 3 + 4 + 4) + S.i.length * (n < 65536 ? 2 : 4) };
}

const VERT = /* glsl */`
precision highp float;
attribute vec4 aCol; attribute vec2 aInfo;
uniform vec3 uFogColor, uSunDir; uniform float uFogNear, uFogFar, uCap, uSwap, uNight, uDusk;
varying vec3 vCol; varying vec3 vGrid; varying float vLit;
void main() {
  vec3 base = aCol.rgb * aCol.rgb;       // (kept as square roots: precision in the dark)
  if (aCol.a > 0.5) {                    // a building, a landmark
    if (distance(cameraPosition.xz, aInfo) < uSwap) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); vGrid = vec3(0.0); vLit = 0.0; return; }   // (the real one's still there)
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float t = clamp((-mv.z - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
    t = mix(t, min(t, uCap), smoothstep(4.0, 40.0, position.y));
    float sunny = max(dot(normal, uSunDir), 0.0), day = 1.0 - uNight;
    vec3 lit = base * (0.86 + 0.34 * sunny) * mix(0.10, 1.0, day);
    lit = mix(lit, lit * vec3(1.25, 0.86, 0.68), uDusk * 0.6 * day);
    vCol = mix(lit, uFogColor, t);
    vGrid = vec3(abs(normal.x) > abs(normal.z) ? position.z : position.x, position.y, 1.0);
    vLit = (1.0 - t) * step(abs(normal.y), 0.5);
  } else {                                // the hills: their true bearing and angle, on a shell round the camera
    vec3 dir = position - cameraPosition;
    float D = length(dir);
    vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + dir / D * ${HILL_R.toFixed(1)}, 1.0);
    clip.z = clip.w * (0.99990 + aInfo.x * 0.00002);      // (behind everything, in front of the sky; nearer ridges over further)
    gl_Position = clip;
    float haze = 1.0 - exp(-D / 10000.0);
    // (a far hill is a blue-grey darker than the sky behind it, not the sky's colour; its foot goes into the haze over the city)
    vec3 air = uFogColor / max(1.0, max(uFogColor.r, max(uFogColor.g, uFogColor.b))) * mix(vec3(0.46, 0.53, 0.64), vec3(0.34), uNight);   // (the fog by day is brighter than 1: the photo sky's horizon)
    vec3 land = base * mix(2.2, 0.04, uNight);
    land = mix(land, land * vec3(1.15, 0.8, 0.7), uDusk * (1.0 - uNight));
    vCol = mix(land, air, haze);
    if (aInfo.y > 0.5) vCol = mix(air, min(uFogColor, vec3(0.9)), 0.55);
    vGrid = vec3(position.x - position.z, position.y, 0.0);
    vLit = aInfo.y > 0.5 ? 0.0 : 1.0 - haze;
  }
}`;
const FRAG = /* glsl */`
precision highp float;
uniform float uNight;
varying vec3 vCol; varying vec3 vGrid; varying float vLit;
void main() {
  vec3 c = vCol;
  if (vGrid.z > 0.5) {                     // a wall: its floors and panes, so it isn't one flat colour; lit windows after dark
    vec2 g = floor(vGrid.xy / vec2(3.6, 7.2));
    float h = fract(sin(dot(g, vec2(12.9898, 78.233))) * 43758.5453), h2 = fract(h * 7.3);
    float band = smoothstep(0.0, 0.18, abs(fract(vGrid.y / 7.2) - 0.5) * 2.0);
    c *= 0.84 + 0.1 * band + 0.14 * h * (1.0 - uNight);
    if (uNight > 0.02 && vLit > 0.01) {
      // (a lit run along one floor, a third of them, dim and mostly warm: photos from Kangaroo Point at night. It was nearly
      //  half of all two-floor cells, bright: a chequer on every far tower)
      vec2 gl = floor(vGrid.xy / vec2(10.8, 3.6));
      float l = fract(sin(dot(gl, vec2(12.9898, 78.233))) * 43758.5453), l2 = fract(l * 7.3);
      vec3 lamp = l2 < 0.15 ? vec3(0.8, 0.88, 1.0) : l2 < 0.6 ? vec3(1.0, 0.82, 0.58) : vec3(1.0, 0.7, 0.42);
      c += step(0.68, l) * lamp * (0.08 + 0.22 * l2) * uNight * vLit;
    }
  } else if (uNight > 0.02 && vLit > 0.01) {   // the near ridges: the suburbs' lights
    vec2 g = floor(vGrid.xy / vec2(70.0, 9.0));
    float h = fract(sin(dot(g, vec2(12.9898, 78.233))) * 43758.5453), h2 = fract(h * 7.3);
    c += step(0.93, h) * vec3(1.0, 0.75, 0.48) * (0.17 + 0.42 * h2) * uNight * vLit;
  }
  gl_FragColor = vec4(c, 1.0);
}`;

/**
 * @param o { scene, sunDir, night(), dusk(), budget }
 * -> { mesh, stats, dispose() }
 */
export function createSkyline({ scene, sunDir, night, dusk, budget = null }) {
  const b = buildGeometry();
  const U = {
    uFogColor: { value: scene.fog.color }, uSunDir: { value: sunDir }, uFogNear: { value: scene.fog.near }, uFogFar: { value: scene.fog.far },
    uCap: { value: HAZE_CAP }, uSwap: { value: 0 }, uNight: { value: 0 }, uDusk: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({ name: 'skyline-far', uniforms: U, vertexShader: VERT, fragmentShader: FRAG, fog: false });
  const mesh = new THREE.Mesh(b.geometry, mat);
  mesh.name = 'skyline_far';
  mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false; mesh.matrixAutoUpdate = false; mesh.renderOrder = 4;
  mesh.raycast = () => {};
  for (const a of Object.values(b.geometry.attributes)) a.onUpload(function () { this.array = null; });
  const dr = b.geometry.drawRange;
  mesh.onBeforeRender = (r, sc) => {
    dr.count = sc.overrideMaterial ? 0 : Infinity;    // (another pass's override material draws raw positions: the ambient occlusion's would see the shells up close)
    const f = scene.fog; U.uFogNear.value = f.near; U.uFogFar.value = f.far; U.uSwap.value = f.near + HAZE_CAP * (f.far - f.near);
    U.uNight.value = night(); U.uDusk.value = dusk();
  };
  scene.add(mesh);
  budget?.register?.('skyline', () => ({ MB: b.bytes / 1048576 }));
  return { mesh, stats: { verts: b.verts, tris: b.tris, kb: Math.round(b.bytes / 1024), buildings: BUILDINGS.length },
    dispose() { budget?.unregister?.('skyline'); scene.remove(mesh); b.geometry.dispose(); mat.dispose(); } };
}
