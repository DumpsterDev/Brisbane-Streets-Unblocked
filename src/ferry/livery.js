// The ferries' lettering (2026-10-18, from the owner's photos of the fleet): the CityCat's "CityCat" along each blue bow
// wing and small aft on the blue band, the vessel's name in white on the blue forward, the rego number aft, the motto
// across the bow; the KittyCat's "KittyCat" on its blue band and front panel, its name in dark letters over the
// windows. No operator's logos and no council crest: only the boat type, the name, the number and the motto.
//
// ONE shared atlas texture and ONE lit material for every ferry (one program, one texture, ~1 MB on the GPU); each
// ferry's lettering is a handful of quads in one mesh (one draw) whose UVs point into the atlas.
//
//   liveryMesh(decals, seed)  decals: [{ key, at: [x, y, z], n: 'px' | 'nx' | 'py' | [x, y, z], h, up?: [x, y, z] }]
//                             key: 'citycat' | 'kittycat' | 'motto' | 'name' | 'kname' | 'rego'
//                             ('name' / 'kname' / 'rego' pick this boat's from the fleet lists by seed). null when headless.
import * as THREE from '../../vendor/three/three.module.js';

// the CityCat fleet's names (the real boats', in the local languages) and the KittyCats' (as painted on the ones in the
// photos); rego numbers in the fleet's six-digit style
const NAMES = ['KURILPA', 'BANERABA II', 'TUNAMUN', 'MIANJIN', 'TUGULAWA', 'MIRBARPA', 'KULUWIN', 'BINKINBA', 'GOOTCHA', 'YA-WA-GARA'];
const KNAMES = ['MELANY', 'ALBERT', 'ELEANOR'];
const REGOS = ['427061', '464280', '427052', '464275', '427048', '464268', '427033', '455650'];

// atlas layout: [key, text, font, fill, row y, row h] in a 1024 x 512 canvas
const W = 1024, H = 512;
// (matched to the photos: the fleet's wordmark is a smooth, rounded humanist bold italic in off-white - open curvy C's,
//  a little letter-spacing - not a heavy condensed black face)
const WORD = '"Segoe UI", "Avenir Next", "Helvetica Neue", Roboto, Arial, sans-serif', INK = '#eef2f7';
const ENTRIES = [
  ['citycat', 'CityCat', `italic 700 92px ${WORD}`, INK, 0, 120],
  ['kittycat', 'KittyCat', `italic 700 92px ${WORD}`, INK, 120, 120],
  // the motto across the CityCat's bow: a navy serif italic
  ['motto', 'Dedicated to a better Brisbane', 'italic 600 34px Georgia, "Times New Roman", serif', '#1d3f8f', 240, 52],
];
// the atlas is drawn at 2x on desktop (crisp up close), 1x on phones (CLAUDE.md: 1024 px there)
const SCALE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches ? 1 : 2;
const SMALL_ROW = 440, SMALL_H = 36;   // (two lines of 36 px: 440-512)

let atlas = null;   // { tex, rects: Map key -> [u0, v0, u1, v1, aspect] }
function getAtlas() {
  if (atlas) return atlas;
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = W * SCALE; cv.height = H * SCALE;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, cv.width, cv.height); g.scale(SCALE, SCALE);
  const rects = new Map();
  const put = (key, text, font, fill, x, y, h, maxW) => {
    g.font = font; g.fillStyle = fill; g.textBaseline = 'middle'; g.textAlign = 'left';
    if ('letterSpacing' in g) g.letterSpacing = h >= 100 ? '3px' : '1px';
    const w = Math.min(maxW, Math.ceil(g.measureText(text).width) + 14);   // (+ room for the italic's lean)
    g.fillText(text, x + 4, y + h / 2 + 2, maxW - 8);
    rects.set(key, [x / W, 1 - (y + h) / H, (x + w) / W, 1 - y / H, w / h]);
    return w;
  };
  for (const [key, text, font, fill, y, h] of ENTRIES) put(key, text, font, fill, 0, y, h, 640);
  // the CityCats' names (white italic, on the blue forward) down the free right-hand column; the KittyCats' (dark, on
  // the white over the windows) under the motto; the rego numbers (white, on the blue) in the bottom band
  NAMES.forEach((n, i) => put('name' + i, n, 'italic 700 28px "Segoe UI", Arial, sans-serif', '#f4f6fa', 660, i * 44, SMALL_H, 360));
  KNAMES.forEach((n, i) => put('kname' + i, n, '700 28px "Segoe UI", Arial, sans-serif', '#1b1f26', (i % 3) * 216, 300 + Math.floor(i / 3) * 44, SMALL_H, 210));
  REGOS.forEach((r, i) => put('rego' + i, r, 'italic 700 26px "Segoe UI", Arial, sans-serif', '#ffffff', (i % 4) * 256, SMALL_ROW + (i < 4 ? 0 : SMALL_H), SMALL_H, 250));
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.generateMipmaps = true;
  atlas = { tex, rects };
  return atlas;
}

let mat = null;
function liveryMaterial() {
  if (mat) return mat;
  const A = getAtlas();
  mat = new THREE.MeshStandardMaterial({ map: A.tex, transparent: true, depthWrite: false, alphaTest: 0.04,   // (blended edges: smooth letters, not stair-stepped)
    roughness: 0.35, metalness: 0,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  return mat;
}

const N = { px: [1, 0, 0], nx: [-1, 0, 0], py: [0, 1, 0], pz: [0, 0, 1], nz: [0, 0, -1] };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

let fleetSeed = 0, kittySeed = 0;
export function nextFleetIndex() { return fleetSeed++ % NAMES.length; }
export function nextKittyIndex() { return kittySeed++ % KNAMES.length; }
export const fleetName = i => NAMES[i % NAMES.length];
export const kittyName = i => KNAMES[i % KNAMES.length];

export function liveryMesh(decals, seed = 0) {
  const A = getAtlas();
  if (!A) return null;
  const p = [], nrm = [], uv = [], idx = [];
  for (const d of decals) {
    const key = d.key === 'name' ? 'name' + (seed % NAMES.length) : d.key === 'kname' ? 'kname' + (seed % KNAMES.length)
      : d.key === 'rego' ? 'rego' + (seed % REGOS.length) : d.key;
    const r = A.rects.get(key); if (!r) continue;
    const [u0, v0, u1, v1, aspect] = r;
    const n = Array.isArray(d.n) ? unit(d.n) : N[d.n], ni = [-n[0], -n[1], -n[2]];
    const right = unit(cross(ni, d.up || [0, 1, 0]));   // the reader's right, facing the surface
    const up = cross(right, ni);                         // (the letters' up, in the surface: a sloping face's too)
    const hh = d.h / 2, hw = (d.h * aspect) / 2, c = d.at;
    const base = p.length / 3;
    for (const [sx, sy, u, v] of [[-1, -1, u0, v0], [1, -1, u1, v0], [1, 1, u1, v1], [-1, 1, u0, v1]]) {
      p.push(c[0] + right[0] * hw * sx + up[0] * hh * sy, c[1] + right[1] * hw * sx + up[1] * hh * sy, c[2] + right[2] * hw * sx + up[2] * hh * sy);
      nrm.push(n[0], n[1], n[2]); uv.push(u, v);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeBoundingSphere();
  const m = new THREE.Mesh(g, liveryMaterial());
  m.castShadow = false; m.receiveShadow = true; m.name = 'ferry_livery';
  return m;
}
