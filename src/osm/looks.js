// Per-building facades ("looks"). Every modern building in the city is drawn with one material, M.f_look, whose
// fragment shader paints its facade from per-building parameters carried on the vertices: the kind of facade
// (curtain wall, ribbon windows, punched windows, residential balconies, fins, a concrete grid, vertical strips, and
// classical masonry for the heritage buildings: arched sash windows, arcaded loggias or Gothic, in sandstone / brick),
// the bay width and floor height in metres, window and spandrel proportions, and the frame / glass / accent colours.
// Per pane it varies the glass, draws blinds, and lights some windows at night (M.f_look.emissiveIntensity, driven by
// main.js like every other f_* key). So a building can look like the real one without a texture of its own.
//
// Where a look comes from (buildings.js styleFor):
//   1. data/looks/*.json (listed in data/looks/_index.json): curated, per OSM id: { "<id>": { type, bay, floor, ... } }
//      A part (building:part) uses its own id, else its outline's. See data/looks/README.md for the fields.
//   2. otherwise defaultLook(): a Brisbane-typical look for the building's type, height and use.
// Facade UVs for f_look are in metres: u = running distance along the wall, v = absolute height (buildings.js).
import * as THREE from '../../vendor/three/three.module.js';

export const LOOK_TYPES = { curtain: 1, ribbon: 2, punched: 3, balcony: 4, fins: 5, grid: 6, vstrip: 7, classical: 8 };
// classical facades: look.style (packed where the balcony type keeps wallEvery)
export const CLASSICAL_STYLES = { windows: 0, loggia: 1, gothic: 2 };
export const LOOK_ATTRS = ['aLookA', 'aLookB', 'aLookC', 'aLookD', 'aLookE'];
export const LOOK_FLOATS = 20;          // 5 x vec4 per vertex

// ------------------------------------------------------------------ loading the curated looks
export async function loadLooks(base = new URL('../../data/looks/', import.meta.url)) {
  const out = {};
  try {
    const r = await fetch(new URL('_index.json', base));
    if (!r.ok) return out;
    const files = await r.json();
    const parts = await Promise.all(files.map(f => fetch(new URL(f, base)).then(x => (x.ok ? x.json() : {})).catch(() => ({}))));
    for (const p of parts) for (const k in p) if (!k.startsWith('_')) out[k] = p[k];
  } catch (e) { console.warn('looks: none loaded', e); }
  return out;
}

// ------------------------------------------------------------------ Brisbane palettes
// glass: tint of the vision glass; frame: mullions / piers / wall; accent: spandrels, slab edges, bands.
const P = {
  // office curtain walls
  silverBlue: { glass: '#7d97a8', frame: '#c3cbd1', accent: '#667d8e', refl: 0.85 },
  paleGreen: { glass: '#79a196', frame: '#b8c4c0', accent: '#5f7f77', refl: 0.8 },
  deepBlue: { glass: '#3d5b75', frame: '#9ba7b1', accent: '#2f4457', refl: 0.85 },
  charcoal: { glass: '#2c3640', frame: '#2b3137', accent: '#1d242b', refl: 0.9 },
  bronze: { glass: '#5f5244', frame: '#54483c', accent: '#453a30', refl: 0.8 },
  clearWhite: { glass: '#86aabb', frame: '#e6e7e5', accent: '#cfd3d4', refl: 0.75 },
  aqua: { glass: '#6f9fae', frame: '#d7dcdc', accent: '#5a8390', refl: 0.8 },
  // residential (frame = wall, accent = slab edges, glass = glazing)
  resWhite: { glass: '#5f8596', frame: '#e7e4dd', accent: '#f4f3ef', refl: 0.6 },
  resGrey: { glass: '#536f7d', frame: '#c4c7c7', accent: '#eceae6', refl: 0.6 },
  resSand: { glass: '#5d7f8c', frame: '#dcd0bb', accent: '#f1ece2', refl: 0.6 },
  resCharcoal: { glass: '#4c6773', frame: '#5b6166', accent: '#e9e8e4', refl: 0.6 },
  // masonry / precast (frame = wall). The glass is a grey-blue tint, not near-black: glass is a ~4% mirror, and with
  // a tint darker than about #40 a shaded wall reflected almost nothing and read as rows of black panels (street check
  // 2026-10-02, Gardens Point Rd, Felix St, Margaret St)
  precastCream: { glass: '#4b5f6d', frame: '#d6cfc0', accent: '#c6bead', refl: 0.5 },
  precastGrey: { glass: '#475a68', frame: '#bdbab3', accent: '#a9a69f', refl: 0.5 },
  renderWhite: { glass: '#4c5f6c', frame: '#e8e3d7', accent: '#d5cfc2', refl: 0.45 },
  pinkGranite: { glass: '#55575f', frame: '#a08078', accent: '#8a6a63', refl: 0.6 },
  brownBrick: { glass: '#435059', frame: '#8b5a42', accent: '#d9cdb4', refl: 0.4 },
  // heritage (classical): frame = the wall stone, accent = dressings (surrounds, string courses, sashes, balusters)
  sandstone: { glass: '#262b30', frame: '#cdb68d', accent: '#e6d9b9', refl: 0.3 },        // Helidon sandstone (Treasury, GPO)
  paleSandstone: { glass: '#262b30', frame: '#d8c9a4', accent: '#eee5cd', refl: 0.3 },    // Customs House, Parliament
  porphyry: { glass: '#23272b', frame: '#8a6c5a', accent: '#c7ad86', refl: 0.25 },        // Brisbane tuff (St Stephen's, St John's)
  redBrick: { glass: '#262b30', frame: '#9b5a40', accent: '#ddccaa', refl: 0.3 },
};
const hex = h => new THREE.Color(h);

function choose(R, table) {
  let t = 0; for (const [, w] of table) t += w;
  let x = R() * t;
  for (const [v, w] of table) { x -= w; if (x <= 0) return v; }
  return table[table.length - 1][0];
}

/** A Brisbane-typical look for a building nobody has curated. o: { kind, h, resid, edu, parking, R } */
export function defaultLook(o) {
  const { h, resid, edu, parking, R } = o;
  const pal = k => ({ ...P[k] });
  if (parking) return { type: 'ribbon', bay: 3, floor: 3.0, win: 0.9, sill: 0.42, ...pal(choose(R, [['precastGrey', 2], ['precastCream', 1]])), lit: 0.05 };
  if (resid) {
    if (h > 45) {        // Brisbane apartment towers: slab edges and glass balustrades, some glass, some white walls
      const k = choose(R, [['resWhite', 5], ['resGrey', 3], ['resSand', 2], ['resCharcoal', 1]]);
      return { type: 'balcony', bay: 3.2 + R() * 1.2, floor: 3.1, win: 0.8, sill: 0.3, wallEvery: choose(R, [[3, 3], [4, 2], [0, 2]]), ...pal(k), lit: 0.5 };
    }
    if (h > 14) {
      const k = choose(R, [['resWhite', 3], ['resSand', 2], ['renderWhite', 2], ['resGrey', 2]]);
      return R() < 0.65 ? { type: 'balcony', bay: 3.4 + R(), floor: 3.0, win: 0.75, sill: 0.3, wallEvery: 3, ...pal(k), lit: 0.5 }
        : { type: 'punched', bay: 3.2, floor: 3.0, win: 0.5, sill: 0.3, ...pal(k), lit: 0.45 };
    }
    return { type: 'punched', bay: 3.4, floor: 3.0, win: 0.45, sill: 0.3, ...pal(choose(R, [['renderWhite', 2], ['resSand', 1], ['brownBrick', 1]])), lit: 0.45 };
  }
  // schools, colleges and hospitals: pale precast and render (the brown-brick option read as one red-brick look on every
  // modern college and health building: street check, south side)
  if (edu) return { type: choose(R, [['ribbon', 2], ['grid', 1], ['punched', 1]]), bay: 3.6, floor: 3.8, win: 0.6, sill: 0.35, ...pal(choose(R, [['precastCream', 2], ['precastGrey', 1], ['renderWhite', 1]])), lit: 0.3 };
  if (h > 110) {         // CBD office towers: curtain walls (1990s-2020s)
    const k = choose(R, [['silverBlue', 4], ['paleGreen', 2], ['deepBlue', 2], ['clearWhite', 2], ['charcoal', 2], ['aqua', 1]]);
    const t = choose(R, [['curtain', 5], ['fins', 2], ['vstrip', 1]]);
    return { type: t, bay: 1.5, floor: 3.8, win: t === 'vstrip' ? 0.62 : 1, sill: t === 'vstrip' ? 0.08 : 0.26 + R() * 0.08, ...pal(k), lit: 0.35 };
  }
  if (h > 45) {          // 1970s-2000s towers: curtain walls, ribbon windows on precast, bronze glass, pink granite
    const t = choose(R, [['curtain', 4], ['ribbon', 3], ['grid', 2], ['vstrip', 1]]);
    const k = t === 'curtain' ? choose(R, [['silverBlue', 3], ['deepBlue', 2], ['bronze', 2], ['paleGreen', 2], ['charcoal', 1]])
      : t === 'ribbon' ? choose(R, [['precastCream', 3], ['precastGrey', 2], ['pinkGranite', 1]])
      : choose(R, [['precastCream', 2], ['precastGrey', 2], ['pinkGranite', 1], ['renderWhite', 1]]);
    return { type: t, bay: t === 'curtain' ? 1.5 : t === 'grid' ? 3 : 1.6, floor: 3.7, win: t === 'grid' ? 0.72 : t === 'vstrip' ? 0.6 : 1, sill: t === 'ribbon' ? 0.4 : t === 'grid' ? 0.3 : 0.28, ...pal(k), lit: 0.3 };
  }
  if (h > 14) {          // mid-rise offices / commercial
    const t = choose(R, [['ribbon', 3], ['punched', 3], ['curtain', 2], ['grid', 2]]);
    const k = t === 'curtain' ? choose(R, [['silverBlue', 2], ['deepBlue', 1], ['bronze', 1], ['charcoal', 1]])
      : choose(R, [['precastCream', 3], ['renderWhite', 2], ['precastGrey', 2], ['pinkGranite', 1], ['brownBrick', 1]]);
    return { type: t, bay: t === 'curtain' ? 1.5 : 3.2, floor: 3.6, win: t === 'punched' ? 0.55 : t === 'grid' ? 0.7 : 1, sill: t === 'ribbon' ? 0.42 : 0.32, ...pal(k), lit: 0.3 };
  }
  // low-rise commercial
  const k = choose(R, [['renderWhite', 3], ['precastCream', 2], ['brownBrick', 1], ['precastGrey', 1]]);
  return { type: 'punched', bay: 3.4, floor: 3.6, win: 0.55, sill: 0.33, ...pal(k), lit: 0.3 };
}

/** fill in the fields a curated look left out */
export function completeLook(L, fallback) {
  const d = fallback || defaultLook({ h: 60, R: Math.random });
  const o = { ...d, ...L };
  if (L.palette && P[L.palette]) Object.assign(o, P[L.palette], L);
  return o;
}

/** 20 floats for the vertices of one building's facade. top: roof level (m); the wall above it is parapet. */
export function packLook(L, seed, top) {
  const f = new Float32Array(LOOK_FLOATS);
  const type = LOOK_TYPES[L.type] || 1;
  const c = (h, i) => { const k = hex(h || '#bbbbbb'); f[i] = k.r; f[i + 1] = k.g; f[i + 2] = k.b; };
  f[0] = type + (seed % 1) * 0.998; f[1] = L.bay || 1.5; f[2] = L.floor || 3.6; f[3] = L.win ?? 1;
  c(L.frame, 4); f[7] = L.sill ?? 0.28;
  c(L.glass, 8); f[11] = L.refl ?? 0.8;
  c(L.accent || L.frame, 12); f[15] = L.lit ?? 0.35;
  f[16] = top; f[17] = L.base ?? 4.5; f[18] = L.band || 0;
  f[19] = L.type === 'classical' ? (CLASSICAL_STYLES[L.style] ?? 0) : (L.wallEvery || 0);
  return f;
}

// ------------------------------------------------------------------ the material
const VERT_DECL = /* glsl */`
attribute vec4 aLookA; attribute vec4 aLookB; attribute vec4 aLookC; attribute vec4 aLookD; attribute vec4 aLookE;
flat varying vec4 vLA; flat varying vec4 vLB; flat varying vec4 vLC; flat varying vec4 vLD; flat varying vec4 vLE; varying vec2 vFac;
`;
const VERT_MAIN = /* glsl */`
vLA = aLookA; vLB = aLookB; vLC = aLookC; vLD = aLookD; vLE = aLookE; vFac = uv;
`;
const FRAG_DECL = /* glsl */`
flat varying vec4 vLA; flat varying vec4 vLB; flat varying vec4 vLC; flat varying vec4 vLD; flat varying vec4 vLE; varying vec2 vFac;
float fcHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
// 1 inside [a, b] (metres), anti-aliased over w
float fcSeg(float x, float a, float b, float w) { return clamp((x - a) / w + 0.5, 0.0, 1.0) - clamp((x - b) / w + 0.5, 0.0, 1.0); }
`;
// Computes fcAlb (albedo), fcRough, fcMetal, fcGlow for this fragment. Every mask is a product of an across-the-bay
// factor (X) and an up-the-floor factor (Y); each fades to its average once it gets below a few pixels (fcLx / fcLy
// LODs), so distant towers keep their floor bands after the mullions have gone, and nothing shimmers.
const FRAG_MAIN = /* glsl */`
float fcType = floor(vLA.x + 0.0005), fcSeed = fract(vLA.x);
float fcBay = max(vLA.y, 0.4), fcFl = max(vLA.z, 2.4), fcWin = clamp(vLA.w, 0.05, 1.0);
vec3 fcCF = vLB.rgb, fcCG = vLC.rgb, fcCA = vLD.rgb;
float fcSill = clamp(vLB.a, 0.0, 0.9), fcRefl = vLC.a, fcLitP = vLD.a;
float fcTop = vLE.x, fcBase = vLE.y, fcBandN = vLE.z, fcWallN = vLE.w;
vec2 fcQ = vFac;
vec2 fcD = max(fwidth(fcQ), vec2(1e-4));
float fcY = fcQ.y - fcBase;
float fcFi = floor(fcY / fcFl);
float fcLy = fcY - fcFi * fcFl;                        // metres above this floor's slab
float fcBi = floor(fcQ.x / fcBay);
float fcLx = fcQ.x - fcBi * fcBay;                     // metres from this bay's left mullion
float fcLodX = smoothstep(0.07, 0.24, fcD.x / fcBay);  // 1 = a bay is under ~4 px: use across-the-bay averages
float fcLodY = smoothstep(0.12, 0.4, fcD.y / fcFl);    // floor bands survive to ~3 px a floor
float fcLodP = max(fcLodX, fcLodY);                    // per-pane detail (tint drift, blinds, single lit rooms)
bool fcMas = fcType == 2.0 || fcType == 3.0 || fcType == 6.0 || fcType == 8.0;
bool fcRes = fcType == 4.0;
vec2 fcCell = vec2(fcBi, fcFi) + fcSeed * 173.0;
float fcR1 = fcHash(fcCell), fcR2 = fcHash(fcCell + 17.31), fcR3 = fcHash(fcCell + 29.17), fcR4 = fcHash(fcCell + 41.9);
float fcGl = 0.0, fcSp = 0.0, fcRl = 0.0, fcSh = 1.0, fcPT = fcFl, fcGlF = 0.5;
float fcWS = 1.0, fcNoBl = 0.0;                       // wall shade (joints, reveals, shadow lines); 1: no blinds
#define FCX(v, avg) mix((v), (avg), fcLodX)
#define FCY(v, avg) mix((v), (avg), fcLodY)
if (fcType == 1.0 || fcType == 5.0) {                  // curtain wall (5: with fins)
  float mw = fcType == 5.0 ? 0.14 : 0.045, sp = fcSill * fcFl;
  float x = FCX(fcSeg(fcLx, mw, fcBay - mw, fcD.x), 1.0 - 2.0 * mw / fcBay);
  float yg = FCY(fcSeg(fcLy, sp, fcFl - 0.04, fcD.y), (fcFl - 0.04 - sp) / fcFl);
  fcGl = x * yg; fcSp = x * (1.0 - yg);
  if (fcType == 5.0) fcSh = FCX(mix(0.72, 1.0, smoothstep(0.0, 0.45, fcLx - mw)), 0.9);
  fcGlF = (1.0 - 2.0 * mw / fcBay) * (1.0 - fcSill);
} else if (fcType == 2.0) {                            // ribbon windows between precast spandrels
  float sp = fcSill * fcFl;
  float x = FCX(fcSeg(fcLx, 0.035, fcBay - 0.035, fcD.x), 1.0 - 0.07 / fcBay);
  float yg = FCY(fcSeg(fcLy, sp, fcFl - 0.12, fcD.y), (fcFl - 0.12 - sp) / fcFl);
  fcGl = x * yg; fcPT = fcFl - 0.12;
  fcSh = FCY(mix(0.7, 1.0, smoothstep(0.0, 0.35, fcPT - fcLy)), 0.9);
  fcGlF = 1.0 - fcSill;
} else if (fcType == 3.0) {                            // punched windows in a wall
  float ww = fcWin * fcBay, wh = (1.0 - fcSill) * fcFl * 0.8, x0 = (fcBay - ww) * 0.5, y0 = fcSill * fcFl;
  float x = FCX(fcSeg(fcLx, x0, x0 + ww, fcD.x), fcWin), yg = FCY(fcSeg(fcLy, y0, y0 + wh, fcD.y), wh / fcFl);
  fcGl = x * yg; fcPT = y0 + wh;
  fcSp = FCX(fcSeg(fcLx, x0 - 0.08, x0 + ww + 0.08, fcD.x), 0.0) * FCY(fcSeg(fcLy, y0 - 0.12, y0, fcD.y), 0.0);
  fcSh = mix(mix(0.62, 1.0, smoothstep(0.0, 0.3, fcPT - fcLy)) * mix(0.8, 1.0, smoothstep(0.0, 0.2, fcLx - x0)), 0.85, fcLodP);
  fcGlF = fcWin * wh / fcFl;
} else if (fcType == 4.0) {                            // apartments: slab edge, glass balustrade, glazing, wall bays
  float slabH = 0.28;
  float ys = FCY(1.0 - fcSeg(fcLy, slabH, fcFl + 1.0, fcD.y), slabH / fcFl);
  float yb = FCY(fcSeg(fcLy, slabH, 1.3, fcD.y), (1.3 - slabH) / fcFl);
  float wb = fcWallN > 0.5 ? FCX(step(mod(fcBi, fcWallN), 0.5), 1.0 / fcWallN) : 0.0;
  float door = FCX(fcSeg(mod(fcLx, fcBay * 0.5), 0.03, fcBay * 0.5 - 0.03, fcD.x), 1.0 - 0.12 / fcBay);
  fcSp = ys; fcRl = yb * (1.0 - wb); fcGl = (1.0 - ys) * (1.0 - wb) * door;
  fcSh = FCY(mix(0.55, 1.0, smoothstep(0.0, 0.9, fcFl - fcLy)), 0.85);
  fcGlF = (1.0 - slabH / fcFl) * (1.0 - (fcWallN > 0.5 ? 1.0 / fcWallN : 0.0));
} else if (fcType == 6.0) {                            // concrete / stone frame grid, deep reveals
  float pw = (1.0 - fcWin) * fcBay * 0.5, sp = fcSill * fcFl;
  float x = FCX(fcSeg(fcLx, pw, fcBay - pw, fcD.x), fcWin), yg = FCY(fcSeg(fcLy, sp, fcFl, fcD.y), 1.0 - fcSill);
  fcGl = x * yg;
  fcSh = mix(mix(0.5, 1.0, smoothstep(0.0, 0.45, fcFl - fcLy)) * mix(0.7, 1.0, smoothstep(0.0, 0.3, fcLx - pw)), 0.8, fcLodP);
  fcGlF = fcWin * (1.0 - fcSill);
} else if (fcType == 8.0) {                            // classical masonry (heritage): openings with arched heads
  // style (fcWallN): 0 timber sash windows with round-arched heads, 1 arcaded loggias (deep verandahs with a balustrade
  // behind arches on piers: the Treasury, Parliament), 2 Gothic (pointed lancets, rough-faced stone)
  bool lg = fcWallN > 0.5 && fcWallN < 1.5, gth = fcWallN > 1.5;
  float ww = fcWin * fcBay, x0 = (fcBay - ww) * 0.5, xc = fcBay * 0.5, r = ww * 0.5;
  float y0 = lg ? 0.22 : fcSill * fcFl, top = fcFl * (lg ? 0.9 : 0.8);
  float ys = top - (gth ? ww * 0.85 : r);               // springing line of the arch
  float dxA = abs(fcLx - xc), dyA = fcLy - ys;
  // distance outside the arch head (< 0 inside): a semicircle, or two arcs meeting at a point (Gothic)
  float aD = gth ? length(vec2(dxA + ww * 0.3, max(dyA, 0.0))) - ww * 0.8 : length(vec2(dxA, max(dyA, 0.0))) - r;
  float inO = clamp(max(fcSeg(fcLx, x0, x0 + ww, fcD.x) * fcSeg(fcLy, y0, ys, fcD.y),
                        step(ys, fcLy) * clamp(-aD / max(fcD.x, 1e-3) + 0.5, 0.0, 1.0)), 0.0, 1.0);
  float inS = clamp(max(fcSeg(fcLx, x0 - 0.2, x0 + ww + 0.2, fcD.x) * fcSeg(fcLy, y0 - 0.14, ys, fcD.y),
                        step(ys, fcLy) * clamp(-(aD - 0.2) / max(fcD.x, 1e-3) + 0.5, 0.0, 1.0)), 0.0, 1.0);
  float oA = ww * (top - y0 - r * 0.43) / (fcBay * fcFl);
  float O = mix(inO, oA, fcLodP), Sd = mix(max(inS - inO, 0.0), 0.1, fcLodP);
  float sc = FCY(fcSeg(fcLy, 0.0, 0.24, fcD.y), 0.24 / fcFl);                    // string course at each floor
  float key = (1.0 - fcLodP) * fcSeg(fcLx, xc - 0.16, xc + 0.16, fcD.x) * fcSeg(fcLy, top - 0.05, top + 0.28, fcD.y) * (gth ? 0.0 : 1.0);
  if (lg) {                                            // the loggia: a verandah in shade behind the arches, its back wall
                                                       // with a French door in each bay, balusters across the bottom
    float balH = 1.05, bal = fcSeg(fcLy, y0, y0 + balH, fcD.y) * inO;
    float b = mix(fcSeg(fract(fcQ.x / 0.3), 0.18, 0.82, fcD.x / 0.3), 0.6, fcLodX);
    float dw = ww * 0.22;                              // door half-width: 44% of the arch, up to just under the springing
    float door = fcSeg(fcLx, xc - dw, xc + dw, fcD.x) * fcSeg(fcLy, y0 + 0.05, ys - 0.15, fcD.y);
    float dA = 2.0 * dw * max(ys - 0.2 - y0, 0.0) / (fcBay * fcFl);
    float inner = inO * (1.0 - bal * b);               // the verandah seen through the arch (above / between the balusters)
    fcGl = mix(inner * door, dA * 0.8, fcLodP);
    fcSp = max(max(Sd, sc), mix(bal * b, 0.25 * (balH / fcFl), fcLodP)) + key;
    fcSh = mix(0.55, 0.7, fcLodP);                     // the door glass is in the verandah's shade too
    fcNoBl = 1.0; fcPT = top; fcGlF = dA * 0.8;
    fcWS = mix(mix(0.82, 1.0, smoothstep(0.0, 0.25, abs(fcLx - xc) - r - 0.25)), 0.95, fcLodX);   // piers: rounded shading
    // the back wall: the same stone in deep shade, darkest up under the verandah ceiling (it was black glass: holes)
    float deep = mix(0.34, 0.5, smoothstep(top, y0, fcLy));
    fcWS *= mix(mix(1.0, deep, inner * (1.0 - door)), mix(1.0, 0.42, oA), fcLodP);
  } else {                                             // windows: sash bars in the dressing colour, deep reveals
    float bar = (1.0 - fcLodP) * max(fcSeg(abs(fcLx - xc), 0.0, 0.035, fcD.x), fcSeg(mod(fcLy - y0, max((ys - y0) / 3.0, 0.3)), 0.0, 0.045, fcD.y));
    fcGl = O * (1.0 - bar);
    fcSp = max(Sd, sc) + O * bar + key;
    fcSh = mix(mix(0.6, 1.0, smoothstep(0.0, 0.35, fcLx - x0)) * mix(0.7, 1.0, smoothstep(0.0, 0.4, top - fcLy)), 0.85, fcLodP);
    fcPT = top; fcGlF = oA;
  }
  // ashlar: 0.42 m courses, staggered joints (sandstone), or rough-faced blocks with a tone each (Gothic porphyry)
  float crs = floor(fcQ.y / 0.42), jx = fract(fcQ.x / 0.95 + 0.5 * mod(crs, 2.0));
  float jnt = max(fcSeg(fract(fcQ.y / 0.42), 0.0, 0.03, fcD.y / 0.42), fcSeg(jx, 0.0, 0.015, fcD.x / 0.95));
  float blk = fcHash(vec2(floor(fcQ.x / 0.95 + 0.5 * mod(crs, 2.0)), crs) + fcSeed * 91.0);
  fcWS *= mix(1.0 - 0.2 * jnt, 1.0, max(fcLodX, fcLodY)) * mix(gth ? 0.8 + 0.34 * blk : 0.96 + 0.07 * blk, 1.0, fcLodP * 0.7);
} else if (fcType == 7.0) {                            // vertical glass slots between solid piers, thin floor lines
  float pw = (1.0 - fcWin) * fcBay;
  float x = FCX(fcSeg(fcLx, pw, fcBay, fcD.x), fcWin), yg = FCY(fcSeg(fcLy, fcSill * fcFl, fcFl - 0.05, fcD.y), 1.0 - fcSill);
  fcGl = x * yg; fcSh = FCX(mix(0.75, 1.0, smoothstep(0.0, 0.3, fcLx - pw)), 0.92);
  fcGlF = fcWin * (1.0 - fcSill);
}
if (fcY < 0.0 && fcType == 8.0) {                      // classical ground floor: rusticated stone, round-arched windows and
                                                       // doors: a frame, a transom at the springing, a mullion, a panelled stall
  float xc = fcBay * 0.5, r = fcBay * 0.34, ys = fcBase - 0.35 - r, dA = length(vec2(fcLx - xc, max(fcQ.y - ys, 0.0))) - r;
  float o = clamp(max(fcSeg(fcLx, xc - r, xc + r, fcD.x) * fcSeg(fcQ.y, 0.25, ys, fcD.y), step(ys, fcQ.y) * clamp(-dA / max(fcD.x, 1e-3) + 0.5, 0.0, 1.0)), 0.0, 1.0);
  float oA = 2.0 * r * (fcBase - 0.6) / (fcBay * fcBase);
  float stallT = fcR1 < 0.3 ? 0.25 : 0.95;             // about one bay in three is a door (glass to the floor)
  float jamb = (fcSeg(fcLx, xc - r, xc - r + 0.09, fcD.x) + fcSeg(fcLx, xc + r - 0.09, xc + r, fcD.x)) * step(fcQ.y, ys);
  float head = step(ys, fcQ.y) * clamp((dA + 0.09) / max(fcD.x, 1e-3) + 0.5, 0.0, 1.0);
  float bars = max(fcSeg(fcQ.y, ys - 0.06, ys + 0.06, fcD.y), fcSeg(fcLx, xc - 0.04, xc + 0.04, fcD.x) * step(fcQ.y, ys));
  float joinery = clamp(max(max(jamb, head), max(bars, fcSeg(fcQ.y, 0.25, stallT, fcD.y))), 0.0, 1.0) * (1.0 - fcLodP);
  // (it was one sheet of dark glass per arch: a row of two-storey black holes along the Treasury and its neighbours)
  fcGl = mix(o * (1.0 - joinery), oA * 0.78, fcLodP); fcSp = mix(o * joinery, oA * 0.22, fcLodP); fcRl = 0.0;
  fcSh = 1.7; fcPT = fcBase; fcNoBl = 1.0;
  float grv = fcSeg(fract(fcQ.y / 0.5), 0.0, 0.07, fcD.y / 0.5);          // rustication: deep horizontal channels
  fcWS = mix(1.0 - 0.35 * grv, 0.9, fcLodY) * 0.96;
} else if (fcY < 0.0) {                                // ground floor: lobby glass on towers, openings in masonry
  float mul = FCX(fcSeg(mod(fcQ.x, 2.0), 0.05, 1.95, fcD.x), 0.95);
  fcGl = fcMas ? FCX(fcSeg(fcLx, 0.15 * fcBay, 0.85 * fcBay, fcD.x), 0.7) * fcSeg(fcQ.y, 0.4, fcBase - 0.6, fcD.y)
               : mul * fcSeg(fcQ.y, 0.0, fcBase - 0.35, fcD.y);
  fcSp = 0.0; fcRl = 0.0; fcSh = 0.8; fcPT = fcBase;
}
if (fcBandN > 0.5 && fcY > 0.0 && mod(fcFi, fcBandN) > fcBandN - 1.5) {   // plant / refuge floors: a louvred band
  fcGl = 0.0; fcRl = 0.0; fcSp = 1.0; fcSh = FCY(mix(0.75, 1.0, 0.5 + 0.5 * sin(fcLy * 26.0)), 0.87);
}
if (fcQ.y > fcTop) { fcGl = 0.0; fcRl = 0.0; fcSp = fcMas ? 0.0 : 1.0; fcSh = 1.0; }   // parapet / crown screen
if (fcType == 8.0) {                                   // classical top: a heavy cornice, then a balustrade parapet
  float h = fcQ.y - fcTop;
  float corn = fcSeg(h, -0.95, 0.0, fcD.y), shd = fcSeg(h, -1.2, -0.95, fcD.y);
  fcSp = max(fcSp * (1.0 - corn), corn); fcGl *= 1.0 - corn - shd; fcWS *= 1.0 - 0.45 * shd * (1.0 - fcLodY);
  if (h > 0.0 && fcWallN < 1.5) {                      // balusters (dark gaps between them) on a plinth, under a coping
    float gap = fcSeg(h, 0.2, 0.85, fcD.y) * mix(1.0 - fcSeg(fract(fcQ.x / 0.3), 0.2, 0.8, fcD.x / 0.3), 0.4, fcLodX);
    fcGl = gap; fcSp = 1.0 - gap; fcSh = 0.35; fcNoBl = 1.0;
  }
}
float fcFr = clamp(1.0 - fcGl - fcSp - fcRl, 0.0, 1.0);
// per pane: tint drift, blinds, lit rooms at night (averaged away with distance)
vec3 fcGC = fcCG * mix(0.88 + 0.24 * fcR1, 1.0, fcLodP);
float fcGR = mix(0.035 + 0.09 * fcR2, 0.07, fcLodP);
float fcBH = fcR2 < (fcRes ? 0.45 : 0.3) ? (0.25 + 0.7 * fcR3) * (fcPT - fcSill * fcFl) : 0.0;
float fcBl = fcY >= 0.0 ? step(fcPT - fcBH, fcLy) * (1.0 - fcLodP) * clamp(1.45 - fcRefl * 1.25, 0.15, 1.0) * (1.0 - fcNoBl) : 0.0;   // mirror glass hides the blinds
vec3 fcBC = mix(vec3(0.72, 0.69, 0.62), vec3(0.55, 0.56, 0.55), fcR4);
vec3 fcGA = mix(fcGC, fcBC, fcBl * 0.8) * fcSh;
float fcLit = mix(step(fcR4, fcLitP), fcLitP, fcLodP) * (fcY < 0.0 ? 0.85 : 1.0);   // (lobbies: 1.4 bloomed a whole lobby into a white panel at night; stage 9)
vec3 fcLamp = mix(mix(vec3(1.0, 0.78, 0.5), vec3(0.85, 0.92, 1.0), step(0.72, fcR1)) * (0.55 + 0.6 * fcR3), vec3(0.95, 0.82, 0.6), fcLodP);
vec3 fcRA = mix(fcCG, fcCF, 0.35) * 1.15;
vec3 fcFA = fcCF * (fcMas ? mix(mix(0.93, 1.03, fcR4), 0.98, fcLodP) : 1.0) * fcWS;
bool fcSoft = fcMas || fcRes;                          // masonry / render walls and slabs; else aluminium and glass
vec3 fcAlb = (fcGl * fcGA + fcSp * fcCA + fcRl * fcRA + fcFr * fcFA) * (0.95 + 0.1 * fcSeed);
float fcGM = 0.5 + 0.45 * fcRefl;
float fcRough = fcGl * mix(fcGR, 0.7, fcBl * 0.5) + fcSp * (fcSoft ? 0.85 : 0.22) + fcRl * 0.12 + fcFr * (fcSoft ? 0.88 : 0.4);
float fcMetal = fcGl * mix(fcGM, 0.25, fcBl * 0.5) + fcSp * (fcSoft ? 0.0 : 0.55) + fcRl * 0.4 + fcFr * (fcSoft ? 0.0 : 0.6);
vec3 fcGlow = fcGl * fcLit * fcLamp * (fcBl > 0.5 ? 0.6 : 1.0) * step(fcQ.y, fcTop) * (fcType == 8.0 && fcQ.y > fcTop - 1.2 ? 0.0 : 1.0);
// Office rooms behind the lit panes (stage 9, as the shopfronts in buildings.js): the eye's ray goes into an open-plan
// floor three bays wide and 5-8 m deep; it lands on a ceiling of light panels, the carpet, a back wall with a band of
// desks and partitions, or a side wall. The night windows read as rooms, not flat panels. Near panes only: beyond the
// per-pane LOD they keep the plain average (no shimmer on distant towers).
bool fcLobby = fcY < 0.0 && fcType != 8.0;              // ground floors (lobby glass, masonry openings): a tall room with downlights and a desk
if ((fcY >= 0.0 || fcLobby) && fcLodP < 0.999 && fcGlow.r + fcGlow.g + fcGlow.b > 0.0) {
  vec3 fvp = -vViewPosition, fq0 = dFdx(fvp), fq1 = dFdy(fvp), fnn = normalize(vNormal);
  vec2 fs0 = dFdx(fcQ), fs1 = dFdy(fcQ);
  vec3 fq1p = cross(fq1, fnn), fq0p = cross(fnn, fq0);
  vec3 fT = normalize(fq1p * fs0.x + fq0p * fs1.x), fB = normalize(fq1p * fs0.y + fq0p * fs1.y);
  vec3 fdir = normalize(fvp);
  vec3 fr = vec3(dot(fdir, fT), dot(fdir, fB), max(-dot(fdir, fnn), 0.05));
  float fRW = fcLobby ? 6.0 : fcBay * 3.0, fRD = fcLobby ? 6.0 : 5.0 + 3.0 * fcR2, fRH = fcLobby ? fcBase - 0.1 : fcFl - 0.12;
  vec3 fo = fcLobby ? vec3(mod(fcQ.x, 6.0), fcQ.y, 0.0) : vec3(mod(fcBi, 3.0) * fcBay + fcLx, fcLy, 0.0);
  float ftb = fRD / fr.z;
  float fts = fr.x > 0.0 ? (fRW - fo.x) / fr.x : (fr.x < 0.0 ? -fo.x / fr.x : 1e5);
  float ftf = fr.y < 0.0 ? -fo.y / fr.y : 1e5;
  float ftc = fr.y > 0.0 ? (fRH - fo.y) / fr.y : 1e5;
  float ft = min(min(ftb, fts), min(ftf, ftc));
  vec3 fh = fo + fr * ft;
  float fdep = clamp(fh.z / fRD, 0.0, 1.0), fsh;
  if (ft == ftc) {
    vec2 fg = abs(fract(vec2(fh.x, fh.z) / (fcLobby ? 1.5 : 2.4)) - 0.5);
    fsh = fcLobby ? 0.3 + 1.3 * step(length(fg), 0.09) : 0.55 + 0.75 * step(fg.x, 0.12) * step(fg.y, 0.26);   // downlights / panels
  }
  else if (ft == ftf) fsh = (fcLobby ? 0.4 : 0.3) * (1.0 - 0.5 * fdep);                                       // stone / carpet
  else if (ft == ftb) fsh = fcLobby ? 0.66 - 0.36 * fcSeg(fh.y, 0.0, 1.05, 0.04) * fcSeg(fh.x, 1.2, 4.8, 0.04)   // the desk
                                    : 0.62 - 0.32 * fcSeg(fh.y, 0.72, 1.18, 0.04);
  else fsh = (fcLobby ? 0.32 : 0.46) * (1.0 - 0.35 * fdep)                                                   // side walls: lit from
          * (0.7 + 0.45 * smoothstep(0.0, fRH, fh.y))                                                        // above, with doors /
          * (0.82 + 0.3 * step(0.55, fract(fh.z / 1.7 + fcR3)));                                             // panels along them
  fsh *= 1.0 - 0.25 * fdep;
  fcGlow *= mix(fsh * 1.3, 1.0, fcLodP);
}
`;

export function lookMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 1, emissive: 0xffffff, emissiveIntensity: 0, envMapIntensity: 1.1 });
  m.name = 'f_look';
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + VERT_DECL)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n' + VERT_MAIN);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + FRAG_DECL)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + FRAG_MAIN + '\ndiffuseColor.rgb *= fcAlb;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = fcRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = fcMetal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= fcGlow;');
  };
  m.customProgramCacheKey = () => 'faclook10';
  return m;
}
