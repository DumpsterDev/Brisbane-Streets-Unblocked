// The kebab shop's takeaway window (2026-10-26, the owner: "build the kebab shop"): what an Australian kebab shop counter
// looks like from the footpath - the doner spit turning in front of its glowing heater, the lit menu board on the wall
// (KEBAB / HSP / FALAFEL / CHIPS, prices), the salad bar on the counter and the drinks fridge - added to each kebab
// counter of src/characters2026_world.js (one group, shown only when the counter is). Shared geometry and materials,
// canvas textures made once; no logos or brands (the shop's own sign is src/osm/signart.js, a parody name if a chain).
import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';

export const KEBAB_MENU = Object.freeze([
  { id: 'kebab', name: 'Kebab', price: 14, food: 'kebab' },
  { id: 'hsp', name: 'HSP', price: 18, food: 'kebab' },
  { id: 'falafel', name: 'Falafel wrap', price: 13, food: 'kebab' },
]);
/** the order a sequence is: an HSP when he asked "Kebab or HSP?" half the time, else a kebab */
export function orderFor(seqId, rnd = Math.random) {
  if (/order_02|worker_order/.test(seqId) && rnd() < 0.5) return KEBAB_MENU[1];
  if (rnd() < 0.15) return KEBAB_MENU[2];
  return KEBAB_MENU[0];
}

let shared = null;
export function canvasTex(w, h, draw) {
  if (typeof document === 'undefined') return null;               // (headless tests: no 2D canvas)
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function menuTexture() {
  return canvasTex(1024, 320, (g, w, h) => {
    g.fillStyle = '#b8141c'; g.fillRect(0, 0, w, h);                                 // the red lightbox
    g.fillStyle = '#ffd21f'; g.fillRect(0, 0, w, 58); g.fillRect(0, h - 26, w, 26);   // the yellow bands
    g.fillStyle = '#b8141c'; g.font = 'bold 40px Arial Black, Arial, sans-serif'; g.textAlign = 'center';
    g.fillText('KEBABS  ·  HSP  ·  FALAFEL', w / 2, 44);
    const items = [['KEBAB', 'chicken · lamb · mixed', '$14'], ['HSP', 'halal snack pack', '$18'], ['FALAFEL', 'wrap', '$13'], ['CHIPS', 'chicken salt', '$6']];
    const cw = w / items.length;
    items.forEach(([n, sub, p], i) => {
      const x = cw * i + cw / 2;
      g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(cw * i + 10, 70, cw - 20, h - 106);
      // a little "photo": a wrap / a box of chips and meat / falafel balls, drawn simply
      g.save(); g.translate(x, 140);
      if (i === 0) { g.fillStyle = '#e9d3a2'; g.beginPath(); g.ellipse(0, 0, 70, 30, -0.3, 0, Math.PI * 2); g.fill(); g.fillStyle = '#7a3f1d'; g.fillRect(-40, -12, 80, 14); g.fillStyle = '#3c8a2e'; g.fillRect(-30, 2, 60, 6); }
      else if (i === 1) { g.fillStyle = '#f1f1ee'; g.fillRect(-60, -30, 120, 60); g.fillStyle = '#e8b54a'; g.fillRect(-52, -24, 104, 26); g.fillStyle = '#8a4a24'; g.fillRect(-52, -2, 104, 16); g.fillStyle = '#ffffff'; g.fillRect(-40, -26, 30, 8); g.fillStyle = '#d42a1e'; g.fillRect(10, -26, 30, 8); }
      else if (i === 2) { g.fillStyle = '#6b4a1e'; for (let k = 0; k < 5; k++) { g.beginPath(); g.arc(-48 + k * 24, (k % 2) * 10, 14, 0, Math.PI * 2); g.fill(); } }
      else { g.fillStyle = '#d42a1e'; g.fillRect(-28, -10, 56, 40); g.fillStyle = '#f2c94c'; for (let k = 0; k < 7; k++) g.fillRect(-26 + k * 8, -30 - (k % 3) * 6, 5, 34); }
      g.restore();
      g.fillStyle = '#ffffff'; g.font = 'bold 44px Arial Black, Arial, sans-serif'; g.fillText(n, x, 228);
      g.font = '24px Arial, sans-serif'; g.fillStyle = '#ffe9a8'; g.fillText(sub, x, 258);
      g.fillStyle = '#ffd21f'; g.font = 'bold 34px Arial Black, Arial, sans-serif'; g.fillText(p, x, 288);
    });
  });
}
function fridgeTexture() {
  return canvasTex(256, 512, (g, w, h) => {
    g.fillStyle = '#e8f2f7'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#c7d3d9'; g.fillRect(0, 0, w, 6); g.fillRect(0, h - 40, w, 40); g.fillRect(0, 0, 8, h); g.fillRect(w - 8, 0, 8, h);
    const cols = ['#d4232b', '#2b6fd6', '#f2a20c', '#1d9e48', '#e9e9e9', '#7b2bd6', '#d4232b', '#f25c0c'];
    for (let r = 0; r < 5; r++) {
      g.fillStyle = '#b5c2c8'; g.fillRect(8, 22 + r * 90 + 70, w - 16, 4);   // the shelf
      for (let k = 0; k < 6; k++) { g.fillStyle = cols[(r * 3 + k) % cols.length]; g.fillRect(16 + k * 38, 22 + r * 90 + 18, 28, 52); g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(19 + k * 38, 22 + r * 90 + 22, 5, 44); }
    }
  });
}
function saladTexture() {
  return canvasTex(512, 128, (g, w, h) => {
    g.fillStyle = '#c9ccd0'; g.fillRect(0, 0, w, h);
    const bins = ['#4fae3a', '#d8362a', '#f3eee0', '#9ac24b', '#e9d9b0', '#f0e6c8', '#c23a2a', '#6aa84f'];
    bins.forEach((c, i) => { g.fillStyle = '#9da1a6'; g.fillRect(6 + i * 63, 10, 58, h - 20); g.fillStyle = c; g.fillRect(10 + i * 63, 14, 50, h - 28);
      g.fillStyle = 'rgba(0,0,0,0.12)'; for (let k = 0; k < 18; k++) g.fillRect(12 + i * 63 + (k * 17) % 46, 18 + (k * 29) % (h - 40), 4, 4); });
  });
}
function donerTexture() {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#6e3a1a'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 6) {                                  // the stacked, shaved layers
      const k = (y * 37) % 50;
      g.fillStyle = `rgb(${120 + k}, ${62 + k * 0.6}, ${28 + k * 0.3})`; g.fillRect(0, y, w, 3);
      g.fillStyle = 'rgba(40,18,6,0.55)'; g.fillRect(0, y + 4, w, 1);
    }
    for (let i = 0; i < 260; i++) {                                    // char and crispy bits
      const x = (i * 97) % w, y = (i * 53) % h, r = 2 + (i % 4);
      g.fillStyle = i % 3 ? 'rgba(45,20,8,0.7)' : 'rgba(205,140,70,0.75)'; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    for (let x = 0; x < w; x += 22) { g.fillStyle = 'rgba(30,12,4,0.35)'; g.fillRect(x, 0, 3, h); }   // where the knife went
  });
}
export function initShared() {
  if (shared) return shared;
  const stripT = stripTexture(), menuT = menuTexture(), fridgeT = fridgeTexture(), saladT = saladTexture(), donerT = donerTexture();
  if (donerT) { donerT.wrapS = donerT.wrapT = THREE.RepeatWrapping; donerT.repeat.set(3, 1); }
  // the doner: a cone of meat, wider at the top, on a steel skewer
  const pts = [new THREE.Vector2(0, 0), new THREE.Vector2(0.11, 0.0), new THREE.Vector2(0.13, 0.12), new THREE.Vector2(0.16, 0.34), new THREE.Vector2(0.19, 0.56), new THREE.Vector2(0.17, 0.62), new THREE.Vector2(0, 0.62)];
  const doner = new THREE.LatheGeometry(pts, 14); doner.translate(0, -0.31, 0);
  const pos = doner.attributes.position, col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {                                // (browned outside, ridges of fat and char round it)
    const y = pos.getY(i), a = Math.atan2(pos.getZ(i), pos.getX(i)), k = 0.82 + 0.18 * Math.sin(y * 60 + a * 3) * Math.sin(a * 7);
    col[i * 3] = 1.0 * k; col[i * 3 + 1] = 0.92 * k; col[i * 3 + 2] = 0.85 * k;
  }
  doner.setAttribute('color', new THREE.BufferAttribute(col, 3));
  shared = {
    doner, box: new THREE.BoxGeometry(1, 1, 1), skewer: new THREE.CylinderGeometry(0.012, 0.012, 0.9, 6), plane: new THREE.PlaneGeometry(1, 1),
    meat: new THREE.MeshStandardMaterial({ vertexColors: true, map: donerT || null, roughness: 0.62, emissive: 0x3a1204, emissiveIntensity: 0.25 }),   // (lit warm by the heater)
    steel: new THREE.MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.3, metalness: 0.75 }),
    heater: new THREE.MeshStandardMaterial({ color: 0x2a1a12, emissive: 0xff5a1a, emissiveIntensity: 1.3, roughness: 0.6 }),
    menu: new THREE.MeshBasicMaterial({ color: 0xffffff, map: menuT || null, toneMapped: false }),
    fridge: new THREE.MeshStandardMaterial({ color: 0xffffff, map: fridgeT || null, emissive: 0xffffff, emissiveMap: fridgeT || null, emissiveIntensity: 0.45, roughness: 0.25 }),
    fridgeBody: new THREE.MeshStandardMaterial({ color: 0xe6e9eb, roughness: 0.45 }),
    salad: new THREE.MeshStandardMaterial({ color: 0xffffff, map: saladT || null, roughness: 0.5 }),
    front: new THREE.MeshStandardMaterial({ color: 0xb8141c, roughness: 0.5 }),
    white: new THREE.MeshStandardMaterial({ color: 0xf1f1ee, roughness: 0.55 }),
    strip: new THREE.MeshBasicMaterial({ color: 0xffffff, map: stripT || null, toneMapped: false }),
    band: new THREE.MeshStandardMaterial({ color: 0xffd21f, roughness: 0.5 }),
  };
  return shared;
}

/**
 * add the shop dressing to a kebab counter's group g (its origin: the counter's middle on the ground, +z out to the
 * street, the shop wall `back` m behind). side: +1 / -1 - which local x is the far side from the owner (he stands at
 * -side * 0.6). -> { spin } the doner to turn each frame while shown
 */
export const KIOSK = Object.freeze({ w: 3.1, h: 2.55, front: 0.32 });   // m: the booth (local x +-w/2; from the wall to z = front)

function signTexture(name) {
  return canvasTex(1024, 192, (g, w, h) => {
    g.fillStyle = '#16120f'; g.fillRect(0, 0, w, h);                                // the dark fascia
    g.fillStyle = '#ffd21f'; g.strokeStyle = '#b8141c'; g.lineWidth = 8; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'italic bold 118px "Arial Black", Arial, sans-serif';
    g.strokeText(name, w / 2, h / 2 + 6); g.fillText(name, w / 2, h / 2 + 6);
  });
}
function stripTexture() {
  return canvasTex(1024, 64, (g, w, h) => {
    g.fillStyle = '#b8141c'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#ffffff'; g.font = 'bold 36px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('Kebabulous!  Order Here  ▶▶▶', w / 2, h / 2 + 2);
  });
}
const signCache = new Map();
export function signMat(name) {
  let m = signCache.get(name);
  if (!m) { const t = signTexture(name); m = new THREE.MeshBasicMaterial({ color: 0xffffff, map: t || null, toneMapped: false }); signCache.set(name, m); }
  return m;
}

/**
 * The kebab shop's kiosk (the owner, 2026-10-26: "inside the building", from the real Fab Kebabs on Albert Street - a
 * takeaway booth you order from through its window): a white booth from the shop wall out to the counter, its roof and
 * awning, the shop's name in yellow on a dark fascia, the red "Order Fabulous Kebabs Here" strip, the drinks fridge
 * glass under the window, and inside it the menu boards on the back wall, the doner turning in front of its heater, the
 * salad display on the counter. He stands inside. g: the counter's group (origin the counter's middle on the ground,
 * +z out to the street, the shop wall `back` m behind); side: +1 / -1 the far side from him. -> { spin, ring }
 * (ring: the booth's footprint in local x / z, for its collider)
 */
export function dressKebabCounter(g, { w = 2.6, h = 1.02, d = 0.6, back = 1.1, side = 1, name = 'Kebabs' } = {}) {
  const S = initShared();
  const add = (geo, mat, x, y, z, sx = 1, sy = 1, sz = 1, ry = 0) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.rotation.y = ry; g.add(m); return m;
  };
  const KW = KIOSK.w, KH = KIOSK.h, zf = KIOSK.front, zb = -back, depth = zf - zb, zc = (zf + zb) / 2;
  // the booth: white side walls, the roof, corner posts, the awning - one merged mesh
  const parts = [];
  const box = (x, y, z, sx, sy, sz, rx = 0) => { const b = new THREE.BoxGeometry(sx, sy, sz); if (rx) b.rotateX(rx); b.translate(x, y, z); parts.push(b.toNonIndexed()); };
  box(-KW / 2, KH / 2, zc, 0.06, KH, depth); box(KW / 2, KH / 2, zc, 0.06, KH, depth);       // the sides
  box(0, KH + 0.03, zc, KW + 0.06, 0.06, depth);                                            // the roof
  box(-KW / 2 + 0.04, KH / 2, zf - 0.03, 0.08, KH, 0.06); box(KW / 2 - 0.04, KH / 2, zf - 0.03, 0.08, KH, 0.06);   // the front posts
  box(0, KH - 0.02, zf + 0.32, KW + 0.2, 0.03, 0.66, -0.22);                                // the awning, sloping out
  box(0, KH - 0.72, zf - 0.02, KW, 0.05, 0.05);                                             // the window's top rail (the "Order here" strip sits on it)
  const whiteGeo = mergeGeometries(parts, false); whiteGeo.computeVertexNormals();
  const booth = new THREE.Mesh(whiteGeo, S.white); booth.castShadow = booth.receiveShadow = true; g.add(booth);
  // the name on the fascia above the window, the red strip under it
  add(S.plane, signMat(name), 0, KH - 0.32, zf + 0.002, KW - 0.1, 0.5, 1);
  add(S.plane, S.strip, 0, KH - 0.63, zf + 0.002, KW - 0.1, 0.12, 1);
  // under the window: the drinks fridge glass where the plain counter front was (lit, cans in rows)
  add(S.plane, S.fridge, 0, h * 0.5, d / 2 + 0.008, w - 0.1, h * 0.86, 1);
  // inside: the menu boards on the back wall, high
  add(S.plane, S.menu, 0, 1.52, zb + 0.04, KW - 0.5, 0.62, 1);
  // the doner spit at the far end from him, its heater behind it, a drip tray under it
  const sx = side * 1.15, sz = zb + 0.4;
  add(S.box, S.heater, sx, 1.32, sz - 0.2, 0.42, 0.78, 0.05);
  add(S.box, S.steel, sx, 0.92, sz, 0.36, 0.04, 0.36);
  add(S.skewer, S.steel, sx, 1.32, sz);
  const spin = add(S.doner, S.meat, sx, 1.33, sz);
  spin.castShadow = true;
  // a back bench on his side (the grill top and the bread)
  add(S.box, S.steel, -side * 0.95, 0.9, zb + 0.3, 0.9, 0.06, 0.5);
  // the glass display on the counter: the salads and the meat
  const sb = add(S.box, S.salad, -side * 0.1, h + 0.06, 0, 1.9, 0.08, d * 0.62);
  sb.receiveShadow = true;
  return { spin, ring: [[-KW / 2 - 0.05, zb], [KW / 2 + 0.05, zb], [KW / 2 + 0.05, zf], [-KW / 2 - 0.05, zf]] };
}
