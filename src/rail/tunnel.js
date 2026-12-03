// Underground, aboard (2026-11-08; the owner: "the train going from central to roma street is soooooo bad ... the train tracks go
// through buildings, and the middle of the road"). The real line from Roma St to Central runs in tunnels about 280-390 m long under
// Albert, Turbot and Edward Sts (the 1889 pair and the 1996 Inner City pair: trains_research/STATIONS.md), and the game's city is flat:
// the hidden spans run at street level, so the train you ride was drawn through the buildings and along the roads above the tunnel.
// Once the camera is past a mouth's face (the structure tools/rail/build_rail.mjs plans and the line model draws: each portal's p.s on
// its route is where its track crosses that face, src/rail/net.js), the view goes underground: a bore round your train along its own
// route's line, and the city above isn't drawn - the camera sees only TUNNEL_LAYER (the bore, the trains, the car you're in, the soft
// light). Past the far mouth's face it's the city again.
// The second pass (2026-11-08; the owner: "there still going inside building and going inside a black 2D layer"): the switch is at the
// mouth's face, by where the camera is (the chase view's own place, not the seat's), so the black back of the line model's throat is never
// in front of you; the bore is the shape of its mouth (the 1889 tunnels' arch, the 1996 tunnels' square box, flat under a road's bridge or
// a building); dark concrete going darker into the distance, the ballast and both rails, a lamp every 20 m, a refuge every 40 m as a
// real recess (not a flat black card); each end a daylight opening (dark after dark); the chase view kept above the roof inside it.
// Built once per route, from the rail data: the same on every screen; nothing changes for anyone else.
//   const tv = createTunnelView({ scene, camera, phone, net, night })
//   tv.update(trip, sCam, extraRoots)   each step: trip you're aboard (or null), s of the camera along its route, what to draw underground
//   tv.blocked(x, y, z)                  the follow camera stays inside the bore
//   tv.ceil(trip, sCam)                  the highest the follow camera may be near a mouth or in the bore (Infinity elsewhere)
//   tv.active, tv.stats, tv.dispose(); underRuns(T) / underAt(T, s) (pure: tools/rail/scan_rides.mjs)
import * as THREE from '../../vendor/three/three.module.js';
import { pathAt } from './net.js';
import { lookOf } from './throat.js';

import { TUNNEL_LAYER } from '../sim/rail.js';
export { TUNNEL_LAYER };   // (the constant lives in src/sim/rail.js: no three.js on the way to it)
export const BORE = Object.freeze({ half: 2.35, step: 4, lamp: 20, niche: 40, ease: 40, camGap: 0.35, near: 20, wireClear: 4.6 });
// the sections, from the line model's mouths (tools/stations/line.py portal_mouth): wall top (springing) and crown, m over the rail
const LOOK = Object.freeze({ arch1889: { wall: 4.4, crown: 6.3 }, box1996: { wall: 5.3, crown: 5.3 }, roadbridge: { wall: 5.5, crown: 5.5 }, building: { wall: 5.4, crown: 5.4 } });
const SEG = 8;                           // (the roof's segments)
// colours (linear, unlit; the train's own light and the lamps are what lights a tunnel)
const COL = Object.freeze({ wall: 0.05, wallLow: 0.036, roof: 0.03, ballast: 0.02, cess: 0.03, rail: 0.13, lamp: [1.7, 1.45, 1.0], nicheBack: 0.007, nicheSide: 0.018 });

/** the underground runs of a route: each hidden run from the face it goes in at to the face it comes out at -> [{ s0, s1, look0, look1 }] */
export function underRuns(T, structures = []) {
  if (T._under) return T._under;
  const out = [];
  for (let i = 0; i < T.n; ) {
    if (!T.hid[i]) { i++; continue; }
    let j = i; while (j + 1 < T.n && T.hid[j + 1]) j++;
    const a = T.S[i], b = T.S[j];
    let s0 = i === 0 ? -Infinity : a, s1 = j === T.n - 1 ? Infinity : b, look0 = null, look1 = null;
    for (const p of T.portals || []) {
      const st = p.mouth !== undefined ? structures[p.mouth] : null;
      if (p.enter && Math.abs((p.sHid ?? p.s) - a) < 6) { s0 = st ? p.s : a; look0 = st ? lookOf(st) : null; }
      if (!p.enter && Math.abs((p.sHid ?? p.s) - b) < 6) { s1 = st ? p.s : b; look1 = st ? lookOf(st) : null; }
    }
    if (s1 - s0 > 4) out.push({ s0, s1, look0: look0 || look1 || 'arch1889', look1: look1 || look0 || 'arch1889', mouth0: !!look0, mouth1: !!look1 });
    i = j + 1;
  }
  return (T._under = out);
}
export const underAt = (T, s, structures) => { for (const r of underRuns(T, structures)) if (s >= r.s0 && s <= r.s1) return r; return null; };

/** the section at s of a run: wall, crown (eased between the two ends' looks over the run's middle) */
function sectionAt(r, s, out) {
  const A = LOOK[r.look0] || LOOK.arch1889, B = LOOK[r.look1] || LOOK.arch1889;
  let t = 0;
  if (A !== B) { const a = Number.isFinite(r.s0) ? r.s0 : r.s1 - 200, m = (a + r.s1) / 2, L = Math.min(BORE.ease, (r.s1 - a) / 2); t = Math.max(0, Math.min(1, (s - (m - L / 2)) / L)); t = t * t * (3 - 2 * t); }
  out.wall = A.wall + (B.wall - A.wall) * t; out.crown = A.crown + (B.crown - A.crown) * t;
  return out;
}

/** the bore along T's underground runs (vertex colours, unlit) -> { bore, caps } BufferGeometries (or null) */
function boreGeometry(T, structures) {
  const P = [], C = [], I = [], CP = [], CC = [], CI = [], q = {}, sec = { wall: 0, crown: 0 };
  let seed = 9;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const H = BORE.half;
  // a ring: [d (m left of the track), h (m over the rail), shade class] from the right wall's foot round to the left's
  const ringPts = () => {
    const pts = [[-H, -0.25, 'low'], [-H, 1.2, 'low'], [-H, sec.wall, 'wall']];
    for (let k = 1; k < SEG; k++) {
      const u = -1 + 2 * k / SEG, arch = sec.crown - sec.wall;
      pts.push([u * H, sec.wall + arch * (1 - u * u), 'roof']);
    }
    pts.push([H, sec.wall, 'wall'], [H, 1.2, 'low'], [H, -0.25, 'low']);
    return pts;
  };
  const NR = ringPts().length;
  const cl = { low: COL.wallLow, wall: COL.wall, roof: COL.roof };
  const runs = underRuns(T, structures);
  const lampsAt = [], niches = [];
  for (const r of runs) {
    const a = Math.max(r.s0, 0), b = Math.min(r.s1, T.len);
    let prev = -1, prevF = -1;
    // (a ring every BORE.step m and one on each face: the last step's ring fell up to 4 m short of the far face, open to the daylight - 2026-11-08)
    for (let s = a, last = false; !last; s += BORE.step) {
      if (s >= b - 0.5) { s = b; last = true; }
      const ss = s;
      pathAt(T, ss, q); sectionAt(r, ss, sec);
      const lx = Math.cos(q.yaw), lz = -Math.sin(q.yaw), base = P.length / 3;
      const shade = 0.8 + rnd() * 0.4 * (Math.round(ss / BORE.step) % 6 === 0 ? 0.5 : 1);   // (grime, a darker band now and then: you see it go by)
      for (const [d, h, c] of ringPts()) { P.push(q.x + lx * d, q.y + h, q.z + lz * d); const g = cl[c] * shade; C.push(g * 1.02, g * 0.98, g * 0.92); }
      if (prev >= 0) for (let k = 0; k + 1 < NR; k++) { const a0 = prev + k, a1 = prev + k + 1, b0 = base + k, b1 = base + k + 1; I.push(a0, b0, b1, a0, b1, a1); }
      prev = base;
      // the floor: the cess either side, the ballast, both rails' heads
      const fb = P.length / 3;
      const F = [[-H, -0.25, COL.cess], [-1.6, -0.2, COL.cess], [-1.6, -0.12, COL.ballast], [-0.79, -0.05, COL.ballast], [-0.79, 0.0, COL.rail], [-0.71, 0.0, COL.rail], [-0.71, -0.05, COL.ballast],
        [0.71, -0.05, COL.ballast], [0.71, 0.0, COL.rail], [0.79, 0.0, COL.rail], [0.79, -0.05, COL.ballast], [1.6, -0.12, COL.ballast], [1.6, -0.2, COL.cess], [H, -0.25, COL.cess]];
      for (const [d, h, g] of F) { P.push(q.x + lx * d, q.y + h, q.z + lz * d); const v = g * shade; C.push(v, v * 0.98, v * 0.95); }
      if (prevF >= 0) for (let k = 0; k + 1 < F.length; k++) { const a0 = prevF + k, a1 = prevF + k + 1, b0 = fb + k, b1 = fb + k + 1; I.push(a0, b1, b0, a0, a1, b1); }
      prevF = fb;
      if (Math.round(ss) % BORE.lamp < BORE.step) lampsAt.push([ss, r]);
      if (Math.round(ss) % BORE.niche < BORE.step && ss > a + 10 && ss < b - 10) niches.push([ss, r]);
    }
    // the ends: a daylight opening where it is a mouth (its colour the sky's: caps), else dark (the line runs on out of the world)
    for (const [s, mouth, dir] of [[a, r.mouth0, -1], [b, r.mouth1, 1]]) {
      pathAt(T, s, q); sectionAt(r, s, sec);
      const lx = Math.cos(q.yaw), lz = -Math.sin(q.yaw), fx = Math.sin(q.yaw) * dir * 0.5, fz = Math.cos(q.yaw) * dir * 0.5;
      // (a sheet 40 m across and 25 m high past the face, drawn first: what's past the face, wherever the bore doesn't hide it - the opening,
      //  and the screen's edges as the camera reaches the face; dark where the line runs on out of the world)
      const into = mouth ? CP : P, cc = mouth ? CC : C, ii = mouth ? CI : I, c0 = into.length / 3, v = mouth ? 1 : 0;
      for (const [d, h] of [[-20, -3], [20, -3], [20, 22], [-20, 22]]) { into.push(q.x + lx * d + fx, q.y + h, q.z + lz * d + fz); cc.push(v, v, v); }
      ii.push(c0, c0 + 1, c0 + 2, c0, c0 + 2, c0 + 3);
    }
  }
  // the lamps: a warm box on the left wall at 3.2 m (under the springing of the lowest section)
  const quad = (A, B, Cc, D, col) => { const b0 = P.length / 3; for (const v of [A, B, Cc, D]) { P.push(...v); C.push(...col); } I.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3); };
  for (const [s] of lampsAt) {
    pathAt(T, s, q);
    const lx = Math.cos(q.yaw), lz = -Math.sin(q.yaw), tx = Math.sin(q.yaw), tz = Math.cos(q.yaw), d = H - 0.04, h = 3.2, w = 0.35;
    const x = q.x + lx * d, z = q.z + lz * d;
    quad([x - tx * w, q.y + h, z - tz * w], [x + tx * w, q.y + h, z + tz * w], [x + tx * w, q.y + h + 0.16, z + tz * w], [x - tx * w, q.y + h + 0.16, z - tz * w], COL.lamp);
  }
  // the refuges: a recess 0.5 m into the right wall, 1.2 m wide, 2 m high - its back, sides and head
  for (const [s] of niches) {
    pathAt(T, s, q);
    const lx = Math.cos(q.yaw), lz = -Math.sin(q.yaw), tx = Math.sin(q.yaw), tz = Math.cos(q.yaw), w = 0.6, y0 = q.y + 0.1, y1 = q.y + 2.1;
    const at = (d, u, y) => [q.x - lx * d + tx * u, y, q.z - lz * d + tz * u];
    const D0 = H - 0.01, D1 = H + 0.5, back = [COL.nicheBack, COL.nicheBack, COL.nicheBack], side = [COL.nicheSide, COL.nicheSide, COL.nicheSide * 0.95];
    quad(at(D1, -w, y0), at(D1, w, y0), at(D1, w, y1), at(D1, -w, y1), back);
    quad(at(D0, -w, y0), at(D1, -w, y0), at(D1, -w, y1), at(D0, -w, y1), side);
    quad(at(D1, w, y0), at(D0, w, y0), at(D0, w, y1), at(D1, w, y1), side);
    quad(at(D0, -w, y1), at(D1, -w, y1), at(D1, w, y1), at(D0, w, y1), side);
  }
  const make = (p, c, i) => {
    if (!i.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    g.setIndex(i);
    g.computeVertexNormals();   // (the ambient occlusion pass reads the normals: without them it blacked the whole bore)
    g.computeBoundingSphere();
    return g;
  };
  return { bore: make(P, C, I), caps: make(CP, CC, CI) };
}

export function createTunnelView({ scene, camera, phone = false, net = null, night = () => 0 } = {}) {
  void phone;
  const structures = net?.structures || [];
  // (both sides: seen from inside, whichever way a quad winds; no fog - the sky's blue haze tinted the whole bore; darker with distance, as a
  //  tunnel is past the reach of the train's lights)
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false });
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vTunD;').replace('#include <project_vertex>', '#include <project_vertex>\n  vTunD = -mvPosition.z;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vTunD;')
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n  gl_FragColor.rgb *= mix(1.0, 0.18, smoothstep(6.0, 90.0, vTunD));');
  };
  mat.customProgramCacheKey = () => 'rail-tunnel-bore-v2';
  mat.name = 'rail_tunnel_bore';
  // (the daylight beyond: the sky's colour, drawn first and under everything - a sky, not a surface: it shows only where nothing else is.
  //  2026-11-08: as a surface at the mouth it cut through the car you were in as you crossed the face - a flat white sheet)
  const capMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false, toneMapped: false, depthWrite: false, depthTest: false });
  capMat.name = 'rail_tunnel_end';
  const bores = new Map();               // T.id -> { m, c } (or null: no underground run)
  const group = new THREE.Group(); group.name = 'rail_tunnel'; group.layers.set(TUNNEL_LAYER);
  scene?.add(group);
  // (the bore's own two programs: its meshes are made at the first mouth, so nothing could build their programs before
  //  that frame. One hidden speck of each from the start, in the scene: src/shaderwatch.js builds and finishes them on
  //  idle time, minutes before a train reaches a tunnel)
  const warm = [];
  { const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)); wg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(9), 3));
    for (const m of [mat, capMat]) { const k = new THREE.Mesh(wg, m); k.name = 'rail_tunnel_warm'; k.visible = false; k.frustumCulled = false; k.layers.set(TUNNEL_LAYER); group.add(k); warm.push(k); } }
  let active = false, savedMask = 0, curT = null, curS = 0;
  const stats = { active: false, bores: 0, tris: 0, entered: 0 };
  const _q = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false }, _sec = { wall: 0, crown: 0 };
  const meshOf = T => {
    if (bores.has(T.id)) return bores.get(T.id);
    const g = boreGeometry(T, structures);
    let rec = null;
    if (g.bore) {
      const m = new THREE.Mesh(g.bore, mat); m.name = 'rail_tunnel_' + T.id;
      const c = g.caps ? new THREE.Mesh(g.caps, capMat) : null; if (c) { c.name = 'rail_tunnel_ends_' + T.id; c.renderOrder = -1000; }
      for (const o of [m, c]) { if (!o) continue; o.layers.set(TUNNEL_LAYER); o.frustumCulled = false; o.matrixAutoUpdate = false; o.visible = false; group.add(o); }
      rec = { m, c }; stats.bores++; stats.tris += g.bore.index.count / 3 + (g.caps ? g.caps.index.count / 3 : 0);
    }
    bores.set(T.id, rec);
    return rec;
  };
  // (each step only the few roots given - the fleet's meshes come and go; the scene's soft lights once, on the way in)
  const show = roots => { for (const r of roots) r?.traverse?.(o => o.layers.enable(TUNNEL_LAYER)); };
  // Every light, the sun too (the measured audit of 2026-11-10, finding 2: 6 rides of 6 froze 4.6-7.6 s at the tunnel mouth).
  // The sun used to be left off this layer, so underground the camera saw one light fewer - and three.js builds a
  // material's program for the set of lights the camera sees: the train's body, every rider, the bottle all needed a new
  // program on the first underground frame, and what streamed in meanwhile needed its daylight one on the first frame
  // out. Now the set is the same above and below ground, so the programs are the same ones; the sun gives no light down
  // here because src/main.js turns it to nothing while rail.underground (updateDayNight, the one place its brightness is set).
  const lights = () => scene?.traverse(o => { if (o.isLight) o.layers.enable(TUNNEL_LAYER); });
  function set(on, T, roots) {
    if (on === active) { if (on) show(roots); return; }
    active = on; stats.active = on;
    for (const r of bores.values()) if (r) { r.m.visible = false; if (r.c) r.c.visible = false; }
    if (on) {
      stats.entered++;
      const r = meshOf(T); if (r) { r.m.visible = true; if (r.c) r.c.visible = true; }
      show(roots); lights();
      savedMask = camera.layers.mask; camera.layers.set(TUNNEL_LAYER);
    } else camera.layers.mask = savedMask || 1;
  }
  return {
    update(trip, sCam, roots = []) {
      const on = !!trip && !!trip.T && !!underAt(trip.T, sCam, structures);
      curT = on ? trip.T : null; curS = sCam;
      set(on, trip?.T, roots);
      if (on) { const n = Math.max(0, Math.min(1, night() || 0)), k = 1 - n; capMat.color.setRGB(0.012 + 0.75 * k, 0.016 + 0.79 * k, 0.03 + 0.83 * k); }
    },
    /** the follow camera's wall: underground, outside the bore's section round the route */
    blocked(x, y, z) {
      if (!active || !curT) return false;
      const r = underAt(curT, curS, structures); if (!r) return false;
      pathAt(curT, curS, _q); sectionAt(r, curS, _sec);
      const lx = Math.cos(_q.yaw), lz = -Math.sin(_q.yaw), d = (x - _q.x) * lx + (z - _q.z) * lz;
      return Math.abs(d) > BORE.half - 0.3 || y > _q.y + _sec.crown - 0.2 || y < _q.y + 0.2;
    },
    /** the highest the follow camera may be at sCam on the trip's route: in a bore, or within BORE.near m of a mouth (the headwall over
     *  it), under its crown; elsewhere Infinity */
    ceil(trip, sCam) {
      if (!trip?.T) return Infinity;
      for (const r of underRuns(trip.T, structures)) {
        if (sCam < r.s0 - BORE.near || sCam > r.s1 + BORE.near) continue;
        pathAt(trip.T, Math.max(r.s0, Math.min(r.s1, sCam)), _q); sectionAt(r, Math.max(r.s0, Math.min(r.s1, sCam)), _sec);
        return _q.y + Math.min(_sec.wall + 0.6 - BORE.camGap, _sec.crown - BORE.camGap, BORE.wireClear);   // (and under the contact wire's 5.25 m: just under it, it drew as black wedges)
      }
      return Infinity;
    },
    get active() { return active; },
    stats,
    roots: () => [group],
    dispose() {
      if (active) camera.layers.mask = savedMask || 1;
      active = false;
      for (const r of bores.values()) if (r) { r.m.geometry.dispose(); r.c?.geometry.dispose(); }
      bores.clear(); mat.dispose(); capMat.dispose(); scene?.remove(group);
    },
  };
}
