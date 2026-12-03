// The contact debug view: every collider round you drawn over the world, so you can see what touches what.
//   ?colview=1 in the URL, F7, or __game.colView(true / false)
// People (src/bodies.js shapes()): each body's torso capsules - chest and shoulder bar - at chest height, a cross at their
// feet; you cyan, the crowd green, sitters grey, crackheads red, eshays orange, Mick yellow, QPS blue, SERT violet.
// Faint rings: the room a walker leaves you at your pace (src/osm/peds.js PERSONAL, round you) and the ped-to-ped
// "bodies touching" spacing (0.55 m centre to centre: half of it round each walker).
// Vehicles (src/vehicle-contact.js): the collision box (dim) and the fitted outline (bright: assets.js vehicleOutline)
// of every car within 60 m - traffic, parked, abandoned, wrecks, QPS units, the SERT trucks, yours - and their centres.
// One LineSegments, a preallocated buffer rewritten each frame while it's on (nothing at all while it's off).
//   createColView({ scene, player, bodies, traffic(), crash(), crime(), swat(), personal }) -> { on, set(on), update() }
import * as THREE from '../vendor/three/three.module.js';
import { footprintInto, footprintPoints } from './vehicle-contact.js';
import { CONFIG } from './config.js';

const MAXV = 120000;                 // line vertices (2 per segment)
const COL = {
  player: [0.2, 0.95, 1], ped: [0.35, 1, 0.35], local: [0.6, 0.6, 0.6], crack: [1, 0.25, 0.2], eshay: [1, 0.6, 0.15],
  mick: [1, 0.95, 0.2], officer: [0.3, 0.5, 1], sert: [0.75, 0.4, 1],
  box: [0.55, 0.45, 0.2], outline: [1, 0.8, 0.1], centre: [1, 1, 1], room: [0.2, 0.6, 0.7], space: [0.2, 0.45, 0.2],
};
const NEAR_P = 40, NEAR_V = 60;

export function createColView(ctx) {
  if (!CONFIG.devKeys) return null;            // public build: no F7 debug view (src/config.js)
  const pos = new Float32Array(MAXV * 3), col = new Float32Array(MAXV * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setDrawRange(0, 0);
  const mat = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false, transparent: true, opacity: 0.95, toneMapped: false });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false; lines.renderOrder = 9999; lines.visible = false; lines.name = 'colview';
  ctx.scene.add(lines);
  let nv = 0, on = false;
  const FP = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1, poly: null }, PTS = new Float64Array(64);
  function seg(x0, y0, z0, x1, y1, z1, c, k = 1) {
    if (nv + 2 > MAXV) return;
    let i = nv * 3;
    pos[i] = x0; pos[i + 1] = y0; pos[i + 2] = z0; col[i] = c[0] * k; col[i + 1] = c[1] * k; col[i + 2] = c[2] * k;
    i += 3;
    pos[i] = x1; pos[i + 1] = y1; pos[i + 2] = z1; col[i] = c[0] * k; col[i + 1] = c[1] * k; col[i + 2] = c[2] * k;
    nv += 2;
  }
  function ring(x, y, z, r, c, k = 1, n = 24) {
    for (let i = 0; i < n; i++) {
      const a0 = i / n * 6.2832, a1 = (i + 1) / n * 6.2832;
      seg(x + Math.sin(a0) * r, y, z + Math.cos(a0) * r, x + Math.sin(a1) * r, y, z + Math.cos(a1) * r, c, k);
    }
  }
  function cross(x, y, z, s, c, k = 1) { seg(x - s, y, z, x + s, y, z, c, k); seg(x, y, z - s, x, y, z + s, c, k); }
  // a capsule across a body facing h: spine of half-length L (along its left, (cos h, -sin h)), radius r, f forward
  function capsule(x, y, z, h, L, r, f, c) {
    const s = Math.sin(h), cs = Math.cos(h), cx = x + s * f, cz = z + cs * f, ux = cs, uz = -s;
    const ax = cx - ux * L, az = cz - uz * L, bx = cx + ux * L, bz = cz + uz * L;
    if (L > 1e-4) {                                       // the two straight sides
      seg(ax + s * r, y, az + cs * r, bx + s * r, y, bz + cs * r, c);
      seg(ax - s * r, y, az - cs * r, bx - s * r, y, bz - cs * r, c);
    }
    if (L <= 1e-4) { ring(cx, y, cz, r, c, 1, 20); return; }
    // the round ends: end b out to its left (+u), end a out to its right (-u): p + r (cos t * out + sin t * forward)
    for (const [px, pz, sg] of [[bx, bz, 1], [ax, az, -1]]) {
      const ox = ux * sg, oz = uz * sg;
      for (let i = 0; i < 10; i++) {
        const t0 = -Math.PI / 2 + i / 10 * Math.PI, t1 = -Math.PI / 2 + (i + 1) / 10 * Math.PI;
        seg(px + r * (Math.cos(t0) * ox + Math.sin(t0) * s), y, pz + r * (Math.cos(t0) * oz + Math.sin(t0) * cs),
          px + r * (Math.cos(t1) * ox + Math.sin(t1) * s), y, pz + r * (Math.cos(t1) * oz + Math.sin(t1) * cs), c);
      }
    }
  }
  function vehicle(v, h, y) {
    if (!v || !Number.isFinite(v.x) || !(v.len > 0)) return;
    const P = ctx.player;
    if (Math.abs(v.x - P.x) > NEAR_V || Math.abs(v.z - P.z) > NEAR_V) return;
    const o = h == null ? v : (VH.x = v.x, VH.z = v.z, VH.heading = h, VH.len = v.len, VH.wid = v.wid, VH.mesh = v.mesh || null, VH.outline = v.outline || null, VH);
    footprintInto(FP, o);
    const yy = (y ?? v.y ?? 0) + 0.25;
    // the box
    const poly = FP.poly; FP.poly = null;
    let n = footprintPoints(FP, PTS);
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; seg(PTS[2 * i], yy, PTS[2 * i + 1], PTS[2 * j], yy, PTS[2 * j + 1], COL.box, 0.8); }
    // the fitted outline
    if (poly) {
      FP.poly = poly;
      n = footprintPoints(FP, PTS);
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; seg(PTS[2 * i], yy + 0.02, PTS[2 * i + 1], PTS[2 * j], yy + 0.02, PTS[2 * j + 1], COL.outline); }
    }
    cross(v.x, yy, v.z, 0.25, COL.centre);
  }
  const VH = { x: 0, z: 0, heading: 0, len: 1, wid: 1, mesh: null, outline: null };

  function update() {
    if (!on) return;
    nv = 0;
    const P = ctx.player, py = P.y || 0;
    // people
    ctx.bodies?.shapes?.((kind, x, z, h, parts, o) => {
      const y = (o?.h?.root ? o.h.root.position.y : kind === 'player' ? py : py) + 1.25;
      const c = COL[kind] || COL.ped;
      for (const [L, r, f] of parts) capsule(x, y, z, h, L, r, f, c);
      cross(x, y - 1.2, z, 0.08, c);
      if (kind === 'ped') ring(x, y - 1.15, z, 0.275, COL.space, 0.6, 16);
    });
    // the room a walker leaves you (src/osm/peds.js PERSONAL)
    const R = ctx.personal;
    if (R && !P.driving) {
      const sp = Math.hypot(P.vx || 0, P.vz || 0);
      const room = P.riding ? R.ride : Math.min(R.max, R.room + R.perMs * Math.max(0, sp - R.pace));
      ring(P.x, py + 0.05, P.z, room, COL.room, 0.7, 40);
    }
    // vehicles
    const T = ctx.traffic?.();
    if (T) {
      for (const c of T.cars || []) vehicle(c, Math.atan2(c.dx, c.dz), c.y);
      for (const p of T.visual || []) vehicle(p, p.heading != null ? p.heading : p.ry || 0, p.mesh?.position?.y);
    }
    const K = ctx.crash?.();
    if (K) for (const w of K.wrecks || []) vehicle(w);
    const S = ctx.crime?.()?.S;
    if (S) { for (const a of S.abandoned || []) vehicle(a); for (const u of S.units || []) vehicle(u); }
    for (const t of ctx.swat?.()?.trucks || []) vehicle(t);
    if (P.driving) vehicle(P.driving);
    geo.setDrawRange(0, nv);
    geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
  }
  function set(v) { on = !!v; lines.visible = on; if (!on) geo.setDrawRange(0, 0); else update(); return on; }
  return { get on() { return on; }, set, update, toggle: () => set(!on), get segments() { return nv / 2; } };
}
