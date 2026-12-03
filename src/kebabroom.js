// The walk-in kebab shop (2026-10-26). The owner: "inside the building, integrated with the building". Modelled on
// Australian kebab shop fit-outs (a Google image search: Spitz Kebab, Warwick Kebab House, Bullsbrook, a Brisbane
// hospitality fit-out): a long counter across the room with a red ribbed front and a glass display of salads and meats
// on top, a row of lit menu screens high on the back wall, two doner spits glowing in front of their heaters, a steel
// back bench, glass-door drinks fridges down one side, white tiles on the walls and floor, a bold yellow feature wall
// and ceiling with downlights, two small tables by the window, and a glass shopfront with an open doorway under the
// shop's name. Shared textures and materials (src/kebabshop.js); the room is one group, shown only near.
import * as THREE from '../vendor/three/three.module.js';
import { canvasTex, initShared, signMat } from './kebabshop.js';
import { KEBAB_ITEMS, MEAL_PRICE } from './kebabmenu.js';   // (the board says what the menu charges)

export const ROOM = Object.freeze({ w: 5.2, d: 5.4, h: 3.0, door: 1.3 });   // m: inside width, depth, height; doorway width
/** where things are in the room (local x / z: +z out to the street, the front at z 0) - the same numbers buildKebabInterior uses */
export function roomLayout(R = ROOM) {
  const cz = -R.d + 1.6, cd = 0.6, cw = R.w - 1.0, cx = 0.15, tx = R.w / 2 - 0.75, front = cz + cd / 2;
  const tables = [-0.85, -1.95].filter(z => z - 0.75 > front + 0.25), fridges = [-1.1, -1.85].filter(z => z - 0.4 > front + 0.2);
  return { tables, fridges, staff: [{ x: -0.2, z: cz - 0.6 }, { x: 1.0, z: cz - 0.65 }], talkAt: { x: cx, z: cz + cd / 2 + 0.55 }, counter: { x: cx, z: cz + cd / 2, w: cw },
    solids: [[cx - cw / 2, cz - cd / 2, cx + cw / 2, cz + cd / 2],
      ...(fridges.length ? [[-R.w / 2, Math.min(...fridges) - 0.4, -R.w / 2 + 0.7, Math.max(...fridges) + 0.4]] : []),
      ...(tables.length ? [[tx - 0.6, Math.min(...tables) - 0.55, R.w / 2, Math.max(...tables) + 0.5]] : []),
      [-R.w / 2, -R.d, R.w / 2, cz - cd / 2 - 1.05]] };   // (the counter, the fridges, the tables, the back bench and spits behind the staff)
}

function tileTexture(c1, c2, n = 8) {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = c1; g.fillRect(0, 0, w, h); g.strokeStyle = c2; g.lineWidth = 3;
    for (let i = 0; i <= n; i++) { const p = i * w / n; g.beginPath(); g.moveTo(p, 0); g.lineTo(p, h); g.stroke(); g.beginPath(); g.moveTo(0, p); g.lineTo(w, p); g.stroke(); }
  });
}
function ribTexture() {
  return canvasTex(256, 64, (g, w, h) => {
    g.fillStyle = '#c4161f'; g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 16) { g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(x, 0, 3, h); g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x + 4, 0, 2, h); }
  });
}
/** text in at most maxW px: the font shrunk to fit */
function fitText(g, text, x, y, maxW, px, font = 'bold {px}px Arial Black, Arial, sans-serif') {
  let f = px; g.font = font.replace('{px}', f);
  while (f > 10 && g.measureText(text).width > maxW) { f -= 2; g.font = font.replace('{px}', f); }
  g.fillText(text, x, y);
}
function screensTexture() {
  return canvasTex(1536, 256, (g, w, h) => {
    g.fillStyle = '#111'; g.fillRect(0, 0, w, h);
    const COL = { chicken: '#e8b54a', lamb: '#a8642a', mix: '#d9932f', falafel: '#6b4a1e', pack: '#f2c94c', chips: '#f5d76e' };
    const items = KEBAB_ITEMS.map(i => [i.short.toUpperCase(), `$${i.price.reg}`, COL[i.id] || '#e8b54a', `small $${i.price.small}`]);
    const sw = w / items.length;
    items.forEach(([n, p, c, sm], i) => {
      const x = i * sw;
      g.fillStyle = '#1d1d1d'; g.fillRect(x + 6, 6, sw - 12, h - 12);
      const grd = g.createLinearGradient(0, 0, 0, h); grd.addColorStop(0, '#ffcf1a'); grd.addColorStop(1, '#c4161f');
      g.fillStyle = grd; g.fillRect(x + 12, 12, sw - 24, h - 24);
      g.fillStyle = c; g.beginPath(); g.ellipse(x + sw / 2, 100, sw * 0.32, 52, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(80,40,10,0.6)'; g.fillRect(x + sw * 0.28, 88, sw * 0.44, 18);
      g.fillStyle = '#fff'; g.textAlign = 'center'; fitText(g, n, x + sw / 2, 196, sw - 36, 40);
      g.fillStyle = '#fff'; g.font = 'bold 22px Arial, sans-serif'; g.fillText(sm, x + sw / 2, 30);
      g.fillStyle = '#ffd21f'; g.font = 'bold 34px Arial Black, Arial, sans-serif'; g.fillText(p, x + sw / 2, 236);
    });
  });
}
let R = null;
function initRoom() {
  if (R) return R;
  const S = initShared();
  const floorT = tileTexture('#e9e7e2', '#cfccc5', 10), wallT = tileTexture('#f6f6f3', '#dcdcd8', 14), ribT = ribTexture(), scrT = screensTexture();
  for (const t of [floorT, wallT, ribT]) if (t) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  R = {
    S, floorT, wallT, ribT,
    yellow: new THREE.MeshStandardMaterial({ color: 0xf5c518, emissive: 0xf5c518, emissiveIntensity: 0.32, roughness: 0.55, side: THREE.DoubleSide }),   // (lit from within: the room sits in the building's shadow)
    top: new THREE.MeshStandardMaterial({ color: 0x1b1b1b, roughness: 0.25, metalness: 0.2 }),
    glass: new THREE.MeshStandardMaterial({ color: 0xbfe3ee, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.22, depthWrite: false }),
    screens: new THREE.MeshBasicMaterial({ color: 0xffffff, map: scrT || null, toneMapped: false }),
    light: new THREE.MeshBasicMaterial({ color: 0xfff6e0, toneMapped: false }),
    chair: new THREE.MeshStandardMaterial({ color: 0xc4161f, roughness: 0.5 }),
    table: new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.4, metalness: 0.3 }),
    frame: new THREE.MeshStandardMaterial({ color: 0x1e1e1e, roughness: 0.4, metalness: 0.5 }),
    fridgeBody: new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.35, metalness: 0.4 }),
    fridge: new THREE.MeshBasicMaterial({ map: drinksFridgeTexture() || null, toneMapped: false }),   // (lit from inside)
    cold: new THREE.MeshBasicMaterial({ map: coldDrinksTexture() || null, toneMapped: false }),
  };
  return R;
}
/** a glass-door drinks fridge, lit inside: cans and bottles on wire shelves, the door frame and its handle */
function drinksFridgeTexture() {
  return canvasTex(256, 640, (g, w, h) => {
    g.fillStyle = '#111'; g.fillRect(0, 0, w, h);                                   // (the door frame)
    const x0 = 14, y0 = 14, iw = w - 28, ih = h - 28;
    const bg = g.createLinearGradient(0, 0, w, 0); bg.addColorStop(0, '#dff3ff'); bg.addColorStop(0.5, '#ffffff'); bg.addColorStop(1, '#cfe8f5');
    g.fillStyle = bg; g.fillRect(x0, y0, iw, ih);
    g.fillStyle = '#9fe0ff'; g.fillRect(x0, y0, 5, ih); g.fillRect(x0 + iw - 5, y0, 5, ih);   // (the LED strips down the sides)
    const rows = 6, rh = ih / rows;
    const can = ['#d4232b', '#c41a1a', '#2b6fd6', '#f2a20c', '#1d9e48', '#e9e9e9', '#7b2bd6', '#f25c0c', '#111111'];
    for (let r = 0; r < rows; r++) {
      const yb = y0 + (r + 1) * rh - 6;
      const bottles = r % 2 === 0;
      const n = bottles ? 5 : 6, cw = (iw - 20) / n;
      for (let k = 0; k < n; k++) {
        const cx = x0 + 10 + k * cw + cw / 2, col = can[(r * 4 + k * 3) % can.length];
        if (bottles) {                                                               // a bottle: body, shoulder, neck, cap, label
          const bh = rh * 0.78, bw = cw * 0.6;
          g.fillStyle = col === '#e9e9e9' ? 'rgba(170,220,255,0.9)' : col; g.globalAlpha = 0.9;
          g.fillRect(cx - bw / 2, yb - bh * 0.62, bw, bh * 0.62);
          g.beginPath(); g.moveTo(cx - bw / 2, yb - bh * 0.62); g.lineTo(cx - bw * 0.18, yb - bh * 0.82); g.lineTo(cx + bw * 0.18, yb - bh * 0.82); g.lineTo(cx + bw / 2, yb - bh * 0.62); g.fill();
          g.fillRect(cx - bw * 0.16, yb - bh, bw * 0.32, bh * 0.2);
          g.globalAlpha = 1; g.fillStyle = '#222'; g.fillRect(cx - bw * 0.18, yb - bh - 4, bw * 0.36, 6);
          g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(cx - bw / 2, yb - bh * 0.42, bw, bh * 0.16);
        } else {                                                                     // a can: body, rims, a stripe, the shine
          const bh = rh * 0.52, bw = cw * 0.72;
          g.fillStyle = col; g.fillRect(cx - bw / 2, yb - bh, bw, bh);
          g.fillStyle = '#b9c0c4'; g.fillRect(cx - bw / 2, yb - bh - 3, bw, 4); g.fillRect(cx - bw / 2, yb - 3, bw, 3);
          g.fillStyle = 'rgba(255,255,255,0.7)'; g.fillRect(cx - bw / 2, yb - bh * 0.6, bw, bh * 0.12);
        }
        g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(cx - cw * 0.22, yb - rh * 0.6, 3, rh * 0.45);
      }
      g.fillStyle = '#8a959b'; g.fillRect(x0, yb, iw, 4);                           // (the shelf)
    }
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.moveTo(x0, y0 + ih * 0.1); g.lineTo(x0 + iw * 0.35, y0); g.lineTo(x0 + iw * 0.6, y0); g.lineTo(x0, y0 + ih * 0.45); g.fill();   // (glass glare)
    g.fillStyle = '#9aa3a8'; g.fillRect(w - 26, h * 0.32, 8, h * 0.36);             // (the handle)
  });
}
function coldDrinksTexture() {
  return canvasTex(256, 64, (g, w, h) => {
    g.fillStyle = '#c4161f'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff'; g.textAlign = 'center'; fitText(g, 'COLD DRINKS', w / 2, 44, w - 20, 34);
  });
}
function posterTexture(name) {
  return canvasTex(512, 768, (g, w, h) => {
    g.fillStyle = '#16120f'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#ffd21f'; g.lineWidth = 14; g.strokeRect(14, 14, w - 28, h - 28);
    g.textAlign = 'center'; g.fillStyle = '#ffd21f';
    fitText(g, String(name).toUpperCase(), w / 2, 130, w - 70, 72, 'italic 900 {px}px Arial Black, Arial, sans-serif');
    g.fillStyle = '#fff'; g.font = 'bold 40px Arial, sans-serif'; g.fillText('MAKE IT A MEAL', w / 2, 230);
    g.fillStyle = '#c4161f'; g.beginPath(); g.arc(w / 2, 400, 130, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffd21f'; g.font = '900 96px Arial Black, Arial, sans-serif'; g.fillText(`+$${MEAL_PRICE}`, w / 2, 430);
    g.fillStyle = '#fff'; g.font = 'bold 34px Arial, sans-serif'; g.fillText('CHIPS + A CAN', w / 2, 590);
    g.fillStyle = '#ffd21f'; g.font = 'bold 30px Arial, sans-serif'; g.fillText('2 SAUCES FREE · OPEN LATE', w / 2, 680);
  });
}
function tiled(t, rx, ry, extra = {}) {   // (a material with its own repeat of a shared tile texture)
  const map = t ? t.clone() : null; if (map) { map.repeat.set(rx, ry); map.needsUpdate = true; }
  return new THREE.MeshStandardMaterial({ color: 0xffffff, map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.28, roughness: 0.45, ...extra });   // (the downlights' glow on the tiles)
}

/**
 * Build the shop's interior into group g. Local frame: origin on the floor at the middle of the shopfront line, +z out to
 * the street, the room from z = 0 back to z = -d, x across +-w/2. door: where along x the doorway is (0 = the middle).
 * -> { spins (doner meshes, turn each frame while shown), walkRect [x0, z0, x1, z1] (the floor in front of the counter),
 *      counter { x, z, w } (its front line), staff [{ x, z }] (where he and his son stand), solids [[x0, z0, x1, z1]...]
 *      (what you can't walk through inside: the counter run, the fridges, the tables) }
 */
export function buildKebabInterior(g, { w = ROOM.w, d = ROOM.d, h = ROOM.h, name = 'Kebabs', door = 0 } = {}) {
  const Rm = initRoom(), S = Rm.S, LY = roomLayout({ ...ROOM, w, d, h });
  const add = (geo, mat, x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.rotation.set(rx, ry, 0); g.add(m); return m;
  };
  // the shell: floor, ceiling, side walls, back wall (the right side wall and the ceiling the yellow feature)
  add(S.plane, tiled(Rm.floorT, w / 1.2, d / 1.2), 0, 0.012, -d / 2, w, d, 1, -Math.PI / 2);
  add(S.plane, Rm.yellow, 0, h, -d / 2, w, d, 1, Math.PI / 2);
  add(S.plane, tiled(Rm.wallT, d, h, { side: THREE.DoubleSide }), -w / 2, h / 2, -d / 2, d, h, 1, 0, Math.PI / 2);
  add(S.plane, Rm.yellow, w / 2, h / 2, -d / 2, d, h, 1, 0, -Math.PI / 2);
  add(S.plane, tiled(Rm.wallT, w, h, { side: THREE.DoubleSide }), 0, h / 2, -d, w, h, 1);
  // downlights in the ceiling (bright discs: no real light - a new light recompiles every lit shader, src/fxlights.js)
  for (const [x, z] of [[-w * 0.27, -d * 0.22], [w * 0.27, -d * 0.22], [-w * 0.27, -d * 0.67], [w * 0.27, -d * 0.67], [0, -d * 0.45]]) add(S.plane, Rm.light, x, h - 0.012, z, 0.22, 0.22, 1, Math.PI / 2);
  // the counter across the room, 1.6 m in front of the back wall: red ribbed front, black top
  const cz = -d + 1.6, cw = w - 1.0, ch = 1.0, cd = 0.6, cx = 0.15;
  add(S.box, tiled(Rm.ribT, cw / 0.9, 1, { roughness: 0.45 }), cx, ch / 2, cz, cw, ch, cd);
  add(S.box, Rm.top, cx, ch + 0.02, cz + 0.04, cw + 0.06, 0.04, cd + 0.1);
  // the glass display on it: the salads and meats under a sloped glass front
  add(S.box, S.salad, cx, ch + 0.09, cz - 0.05, cw - 0.4, 0.1, 0.45);
  add(S.box, Rm.glass, cx, ch + 0.28, cz + 0.12, cw - 0.4, 0.34, 0.02, -0.35);
  // behind it: the menu screens high on the back wall, two doners in front of their heaters, the back bench
  add(S.plane, Rm.screens, 0, 2.3, -d + 0.02, w - 0.6, 0.62, 1);
  const pt = posterTexture(name);   // (the yellow wall's poster: black and yellow, over the tables)
  if (pt) add(S.plane, new THREE.MeshBasicMaterial({ map: pt, toneMapped: false }), w / 2 - 0.012, 1.75, -Math.min(1.6, d * 0.3), 0.6, 0.9, 1, 0, -Math.PI / 2);
  const spins = [];
  for (const sx of [-1.45, -0.85]) {
    add(S.box, S.heater, sx, 1.32, -d + 0.2, 0.42, 0.78, 0.05);
    add(S.box, S.steel, sx, 0.92, -d + 0.4, 0.36, 0.04, 0.36);
    add(S.skewer, S.steel, sx, 1.32, -d + 0.4);
    const sp = add(S.doner, S.meat, sx, 1.33, -d + 0.4); sp.castShadow = true; spins.push(sp);
  }
  add(S.box, S.steel, 1.0, 0.45, -d + 0.33, 2.0, 0.9, 0.55);
  add(S.box, Rm.frame, 1.0, 0.93, -d + 0.33, 2.0, 0.04, 0.55);
  // the drinks fridges down the left wall (glass doors, lit), between the door and the counter
  const fx = -w / 2 + 0.33;
  for (const fz of LY.fridges) {
    add(S.box, Rm.fridgeBody, fx, 1.0, fz, 0.6, 2.0, 0.72);
    add(S.plane, Rm.fridge, fx + 0.305, 0.95, fz, 0.68, 1.85, 1, 0, Math.PI / 2);   // (the glass door: lit cans and bottles)
    add(S.plane, Rm.cold, fx + 0.305, 1.96, fz, 0.68, 0.16, 1, 0, Math.PI / 2);     // (its lit header)
  }
  // two small tables with red chairs by the window, on the right
  const tx = w / 2 - 0.75;
  for (const tz of LY.tables) {
    add(S.box, Rm.table, tx, 0.74, tz, 0.7, 0.04, 0.7); add(S.box, Rm.table, tx, 0.37, tz, 0.06, 0.74, 0.06);
    for (const dz of [-0.48, 0.48]) { add(S.box, Rm.chair, tx, 0.45, tz + dz, 0.4, 0.05, 0.4); add(S.box, Rm.chair, tx, 0.7, tz + dz * 1.42, 0.4, 0.5, 0.05); }
  }
  // the shopfront: glass either side of the doorway, its frame, the shop's name above
  const dl = door - ROOM.door / 2, dr = door + ROOM.door / 2;
  if (dl + w / 2 > 0.05) add(S.box, Rm.glass, (-w / 2 + dl) / 2, 1.3, 0, dl + w / 2, 2.6, 0.03);
  if (w / 2 - dr > 0.05) add(S.box, Rm.glass, (dr + w / 2) / 2, 1.3, 0, w / 2 - dr, 2.6, 0.03);
  for (const x of [-w / 2, dl, dr, w / 2]) add(S.box, Rm.frame, x, 1.35, 0, 0.07, 2.7, 0.08);
  add(S.box, Rm.frame, 0, 2.66, 0, w, 0.1, 0.1);
  add(S.plane, signMat(name), 0, 3.05, 0.06, w, 0.7, 1);
  return {
    spins,
    walkRect: [-w / 2 + 0.75, cz + cd / 2 + 0.1, w / 2 - 1.3, -0.05],
    counter: { x: cx, z: cz + cd / 2, w: cw },
    staff: [{ x: -0.2, z: cz - 0.6 }, { x: 1.0, z: cz - 0.65 }],
    solids: [[cx - cw / 2, cz - cd / 2, cx + cw / 2, cz + cd / 2], [-w / 2, -2.25, -w / 2 + 0.7, -0.7], [tx - 0.6, -2.5, w / 2, -0.35]],
  };
}

// ---------------------------------------------------------------- opening the building (runtime only: no re-bake)
// The shop's building is a solid prism in the collision world (src/osm/buildings.js shopfrontRing, baked on phones but
// an ordinary Poly in world.col). The room is cut into it: that prism is swapped for the same ring with a notch the size
// of the room let into its street edge, the room's ceiling and fixtures become their own small prisms, its floor a
// walkable floor (W.setFloors, as the ferry piers), and the shop glass is drawn see-through over the room's front
// (a discard box chained onto the shared shop-glass material's shader). Nothing in the fingerprinted city files changes.
const HOLE = { c: new THREE.Vector2(), u: new THREE.Vector2(1, 0), n: new THREE.Vector2(0, 1), h: new THREE.Vector3(0, 0, -99) };
const holeUniforms = { uKbC: { value: HOLE.c }, uKbU: { value: HOLE.u }, uKbN: { value: HOLE.n }, uKbH: { value: HOLE.h } };
function patchGlass(mat) {
  if (!mat || mat.userData.kbHole) return;
  mat.userData.kbHole = true;
  const prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    Object.assign(sh.uniforms, holeUniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vKbW;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n  vKbW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vKbW;\nuniform vec2 uKbC; uniform vec2 uKbU; uniform vec2 uKbN; uniform vec3 uKbH;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n  { vec2 kq = vKbW.xz - uKbC; if (abs(dot(kq, uKbU)) < uKbH.x && abs(dot(kq, uKbN)) < uKbH.y && vKbW.y < uKbH.z) discard; }');
  };
  mat.customProgramCacheKey = () => (prevKey ? prevKey.call(mat) : '') + '+kbhole';
  mat.needsUpdate = true;
}
const inPoly = (o, x, z) => { const d = o.d, n = o.n; let ins = false; for (let i = 0, j = n - 1; i < n; j = i++) { const zi = d[n + i], zj = d[n + j], xi = d[i], xj = d[j]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins; } return ins; };

/**
 * Cut the room into the building behind shop wall `w` ({ x, z, nx, nz } a point on the shopfront, its outward normal).
 * -> { origin { x, z, y, ry }, toWorld(lx, lz) -> [x, z], undo() } or null when the room doesn't fit inside one building
 */
export let roomWhy = '';
function hostAt({ W, col, w }) {
  const nx = w.nx, nz = w.nz, lx = nz, lz = -nx, y = W.groundY(w.x + nx * 1.2, w.z + nz * 1.2);
  const P = (a, b) => [w.x + lx * a + nx * b, w.z + lz * a + nz * b];
  const mid = P(0, -1.6), hits = [];
  col.near(mid[0], mid[1], 4, o => { if (o.t === 2 && o.y0 < y + 2 && o.h > y + 0.5 && inPoly(o, mid[0], mid[1])) hits.push(o); });
  return { host: hits[0] || null, P, y };
}
/** the biggest room that fits inside the shop's building behind wall w: { w, d } (m, inside) or null */
export function fitKebabRoom({ W, col, w }) {
  if (!W || !col || !w) return null;
  const { host, P } = hostAt({ W, col, w });
  if (!host) return null;
  let best = null;
  for (let d = 6.0; d >= 3.2 - 1e-9; d -= 0.2) for (let rw = 5.6; rw >= 3.6 - 1e-9; rw -= 0.2) {
    const hw = rw / 2 + 0.08, dep = d + 0.1;
    const pts = [P(-hw, -dep), P(hw, -dep), P(-hw, -dep / 2), P(hw, -dep / 2), P(-hw, -0.4), P(hw, -0.4), P(0, -dep)];
    if (pts.every(([x, z]) => inPoly(host, x, z)) && (!best || rw * d > best.w * best.d)) best = { w: +rw.toFixed(2), d: +d.toFixed(2) };
  }
  return best;
}
export function openKebabRoom({ W, col, M, w, room = ROOM, solids = [] }) {
  roomWhy = '';
  if (!W || !col || !w) { roomWhy = 'no world'; return null; }
  const nx = w.nx, nz = w.nz, lx = nz, lz = -nx;                      // (the room's local +x along the front, +z out)
  const ox = w.x, oz = w.z, y = W.groundY(ox + nx * 1.2, oz + nz * 1.2);   // (the footpath's height outside)
  const toWorld = (a, b) => [ox + lx * a + nx * b, oz + lz * a + nz * b];
  const hw = room.w / 2 + 0.08, dep = room.d + 0.1;
  // the building prisms the room sits in: every one that holds the room's middle at foot height
  const mid = toWorld(0, -dep / 2), hits = [];
  col.near(mid[0], mid[1], dep, o => { if (o.t === 2 && o.y0 < y + 2 && o.h > y + 0.5 && inPoly(o, mid[0], mid[1])) hits.push(o); });
  if (!hits.length) { roomWhy = `no building prism behind the shopfront (${mid[0].toFixed(1)}, ${mid[1].toFixed(1)}, foot ${y.toFixed(2)})`; return null; }
  const host = hits[0];
  const corners = [toWorld(-hw, -dep), toWorld(hw, -dep)];
  if (!corners.every(([x, z]) => inPoly(host, x, z))) { roomWhy = `the room's back corners are outside the building (${corners.map(c => c.map(v => v.toFixed(1)).join(',')).join(' / ')})`; return null; }   // (deeper than the building, or across a party wall)
  // the notch: let into the host's edge nearest the shopfront point, in the ring's own winding
  const n = host.n, d = host.d, ring = []; for (let i = 0; i < n; i++) ring.push([d[i], d[n + i]]);
  let best = -1, bd = 1e9;
  for (let i = 0; i < n; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % n], ex = bx - ax, ez = bz - az, L2 = ex * ex + ez * ez || 1e-9;
    const t = Math.max(0, Math.min(1, ((ox - ax) * ex + (oz - az) * ez) / L2)), qx = ax + ex * t - ox, qz = az + ez * t - oz, dd = qx * qx + qz * qz;
    if (dd < bd) { bd = dd; best = i; }
  }
  if (bd > 1.0 * 1.0) { roomWhy = `the shopfront is ${Math.sqrt(bd).toFixed(2)} m off the building's edge`; return null; }   // (the shopfront isn't on this building's edge)
  const [ax, az] = ring[best], [bx, bz] = ring[(best + 1) % n], ex = bx - ax, ez = bz - az, eL = Math.hypot(ex, ez);
  const along = (ex * lx + ez * lz) / eL;                            // (+1: the edge runs the room's +x way)
  // the notch's mouth on the edge itself (projected), its back `dep` in
  const proj = (a) => { const [px, pz] = toWorld(a, 0); const t = ((px - ax) * ex + (pz - az) * ez) / (eL * eL); return [ax + ex * t, az + ez * t]; };
  const m0 = proj(along > 0 ? -hw : hw), m1 = proj(along > 0 ? hw : -hw);
  const back = p => [p[0] - nx * dep, p[1] - nz * dep];
  const notched = [...ring.slice(0, best + 1), m0, back(m0), back(m1), m1, ...ring.slice(best + 1)];
  col.remove(host);
  const added = [col.addPoly(notched, host.h, host.y0)];
  // the ceiling (the camera and anything above stay out of the floors over it) and the glass either side of the door
  const rect = (a0, b0, a1, b1) => [toWorld(a0, b0), toWorld(a1, b0), toWorld(a1, b1), toWorld(a0, b1)];
  added.push(col.addPoly(rect(-hw, -dep, hw, 0.02), host.h, y + room.h + 0.05));
  const dl = -room.door / 2, dr = room.door / 2;
  added.push(col.addPoly(rect(-hw, -0.12, dl, 0.06), y + 2.7, y - 0.5));
  added.push(col.addPoly(rect(dr, -0.12, hw, 0.06), y + 2.7, y - 0.5));
  for (const [a0, b0, a1, b1] of solids) added.push(col.addPoly(rect(a0, b0, a1, b1), y + 1.2, y - 0.5));
  // the floor you walk on, at the footpath's height
  const fc = toWorld(0, -room.d / 2);
  W.setFloors?.('kebabRoom', [{ cx: fc[0], cz: fc[1], ux: lx, uz: lz, hu: room.w / 2 - 0.05, hv: room.d / 2, y0: y, y1: y }]);
  // the shop glass see-through over the room's front (the whole front, up to the top of the shopfront)
  HOLE.c.set(...toWorld(0, 0)); HOLE.u.set(lx, lz); HOLE.n.set(nx, nz); HOLE.h.set(room.w / 2 + 0.05, 0.6, y + room.h + 0.4);
  patchGlass(M?.shop);
  return {
    origin: { x: ox, z: oz, y, ry: Math.atan2(nx, nz) }, toWorld,
    undo() { for (const o of added) col.remove(o); col.polys && col.addPoly(ring, host.h, host.y0); W.setFloors?.('kebabRoom', []); HOLE.h.z = -99; },
  };
}
