// The KittyCat (2026-10-18, from the owner's photos of Melany, Albert and Eleanor): the Brisbane River's small passenger
// catamarans on the free CityHopper and the cross-river runs, built here like the CityCat (src/ferry/model.js). ~16 m x
// 5.6 m, twin white hulls with the grey strake at the deck's edge; a single-level white cabin under a flat white roof
// edged in yellow; the big dark window band over a blue lower band that sweeps up aft; at the front the helm in its own
// glazed box (the blue KittyCat panel under its windscreen) with open porches either side, each framed by a bold
// yellow arch curving from the bow bulwark up to the roof; the side door behind them; the roof's aft end on white fins
// over the open stern deck with its rails and life rings; a raised helm roof with the mast, the radar and the sign.
// No operator's logos and no council crest: only the KittyCat word, the boat's name and its number (livery.js).
//
//   makeKittyCatMesh()  -> THREE.Group, +z the bow, +x port, y = 0 at the waterline; userData.spots: the decks you walk
//                          on aboard (src/ferry/index.js), the same keys as FERRY_SPOTS; near (body, glass, lamps,
//                          lettering: 4 draws) / far (1 draw): setFerryLOD
//   useKittyCatGLB(g)   the owner's Atlas model instead (assets/kittycat.glb, tools/boats/build_kittycat.py: fitted to
//                          these same spots, ~8.7k triangles, one material and one 2048 atlas; near: body, lamps,
//                          the name and number (3 draws), far 1 draw; userData.seats for src/ferry/riders.js). Every
//                          KittyCat asks for it when made and swaps to it when it arrives; the procedural model stays
//                          if it never does (a 404, no decoder, headless) or with ?ferrymodel=proc (src/ferry/glbboat.js)
import * as THREE from '../../vendor/three/three.module.js';
import { vehicleMats } from '../assets.js';
import { liveryMesh, nextKittyIndex, kittyName } from './livery.js';
import { Acc, C, prof } from './model.js';
import { loadBoatGLB, glbBoat, boatMaterial, BOAT_MODEL_PROC } from './glbboat.js';

const LEN = 16, HALF = LEN / 2, BEAM = 5.6, XS = 2.8;   // XS: the side skin
const DY = 1.12, STRAKE = 0.98;                          // the deck; the strake's top (the blue starts there)
// along the boat (z): the stern deck, the cabin aft wall, the windows, the door, the porches, the bow deck
const Z_AFT = -5.0, WIN0 = -3.6, WIN1 = 3.6, PORCH = 4.6, HELM1 = 6.2, ARCH = 7.3, ROOF0 = -6.3, ROOF1 = 6.45;
const WTOP = 3.12, YEL0 = 3.32, YEL1 = 3.62, ROOF = 3.78, HROOF = 4.12;

export const KITTYCAT_SPOTS = Object.freeze({
  deckY: DY,
  areas: [[-2.3, 2.3, -7.6, -4.8], [-2.3, 2.3, -5.0, PORCH + 0.1], [1.4, 2.4, PORCH - 0.2, ARCH], [-2.4, -1.4, PORCH - 0.2, ARCH], [-2.2, 2.2, HELM1 + 0.1, 7.4]],
  helm: [0, DY, 5.3],                       // at the wheel in the helm box at the front (its floor / roof found by a ray)
  helmReach: [0, 4.2],                      // just behind the helm box, inside the cabin
  gates: [[2.55, 5.8], [-2.55, 5.8]],       // the porches' openings either side of the helm
  stern: [0, -7.9],
  gateX: 2.6, insideX: 1.8, bowZ: 6.9, sternZ: -7.0, glass: [WIN0 - 0.1, WIN1 + 0.1], stepX: 2.75, stepZ: [-7.3, 6.6],
  len: LEN, wid: BEAM, height: 5.6,
});

function build() {
  const S = KITTYCAT_SPOTS, body = new Acc(), glass = new Acc(), lamp = new Acc();
  // ---- the hulls: lofted, white to the strake, a little flare; blunt bows under the bow deck
  const HX = 2.05;
  const keel = prof([[-HALF, -0.55], [4, -0.62], [6.4, -0.4], [7.6, 0.05], [HALF, 0.5]]);
  const halfW = prof([[-HALF, 0.72], [4, 0.74], [6.6, 0.55], [7.6, 0.3], [HALF, 0.12]]);
  const zs = [-HALF, -7.4, -3, 2, 5, 6.6, 7.4, 7.8, HALF];
  for (const side of [1, -1]) {
    const rings = zs.map(z => {
      const k = keel(z), w = halfW(z), x0 = side * HX, o = side;
      return [[x0 - o * w * 0.9, STRAKE - 0.05, z], [x0 - o * w, 0.2, z], [x0 - o * w * 0.75, k * 0.5, z], [x0, k, z],
        [x0 + o * w * 0.75, k * 0.5, z], [x0 + o * w, -0.05, z], [x0 + o * w * 1.03, 0.1, z], [x0 + o * w * 1.06, STRAKE - 0.04, z]];
    });
    body.loft(rings, (i, j) => [body, j === 4 ? C.anti : j === 5 ? C.boot : C.hull]);
    body.cap(rings[0], C.hull, [0, 0, -1]);
    body.cap(rings[rings.length - 1], C.hull, [0, 0, 1]);
    body.box(side * HX, 0.3, -HALF - 0.12, 0.7, 0.4, 0.24, C.jet);                       // the drive leg housings
    body.box(side * HX, 0.62, -HALF - 0.3, 1.3, 0.08, 0.6, C.deckLight);                  // the swim steps
  }
  // ---- the bridge deck over both hulls; the steel strake along its edge
  const deckPoly = [[-XS, -HALF + 0.05], [XS, -HALF + 0.05], [XS, 7.3], [XS - 0.3, HALF - 0.05], [-XS + 0.3, HALF - 0.05], [-XS, 7.3]];
  body.slab(deckPoly, 0.66, DY, C.deck, C.strake, C.hull);
  for (const s of [1, -1]) body.box(s * (XS + 0.02), STRAKE - 0.06, 0, 0.06, 0.12, LEN - 0.4, C.strake);
  // ---- the cabin: blue to the sill, the window band, white, the yellow edge, the roof (lofted rings stern -> front)
  // (the sill: low forward, sweeping up aft to the windows' rounded end)
  const sill = prof([[WIN0, 3.0], [-3.1, 2.55], [-2.4, 2.02], [-1.4, 1.74], [0.5, 1.62], [WIN1, 1.58]]);
  const ring = (z, sl) => [[XS, STRAKE, z], [XS, sl, z], [XS - 0.04, WTOP, z], [XS - 0.06, YEL0, z], [XS - 0.12, YEL1, z], [XS - 0.3, ROOF, z],
    [-XS + 0.3, ROOF, z], [-XS + 0.12, YEL1, z], [-XS + 0.06, YEL0, z], [-XS + 0.04, WTOP, z], [-XS, sl, z], [-XS, STRAKE, z]];
  const cz = [Z_AFT, WIN0 - 0.25, WIN0, -3.1, -2.4, -1.4, -0.6, -0.5, 0.5, 1.5, 1.6, WIN1, PORCH];
  const rings = cz.map(z => ring(z, z < WIN0 ? 2.6 : z > WIN1 ? 1.58 : sill(z)));
  // rows: 0 / 10 blue, 1 / 9 windows, 2 / 8 the white strip (the name), 3 / 7 yellow, 4 / 6 the roof's edge, 5 the roof
  body.loft(rings, (i, j, ctr) => {
    const z = ctr[2];
    if (j === 0 || j === 10) return [body, C.royal];
    if (j === 3 || j === 7) return [body, C.flash];
    if (j === 1 || j === 9) {
      if (z < WIN0 || z > WIN1) return [body, C.cab];                                   // the aft wall / the door's wall
      if (Math.abs(z + 0.55) < 0.1 || Math.abs(z - 1.55) < 0.1) return [body, C.frame];  // the mullions
      return [glass, C.white];
    }
    return [body, j === 5 ? C.roof : C.cab];
  }, false);
  body.cap(rings[0], C.cab, [0, 0, -1]);                  // the aft wall (onto the stern deck)
  body.cap(rings[rings.length - 1], C.cab, [0, 0, 1]);    // the front wall behind the porches and the helm box
  // the side doors behind the porches (dark openings), a grab rail
  for (const s of [1, -1]) {
    body.quadOut([s * (XS + 0.01), DY + 0.1, 3.75], [s * (XS + 0.01), DY + 0.1, 4.45], [s * (XS + 0.01), 3.0, 4.45], [s * (XS + 0.01), 3.0, 3.75], [0, 2, 4.1], C.tint);
    body.cyl([s * (XS + 0.06), DY + 0.9, 4.35], [s * (XS + 0.06), DY + 1.9, 4.35], 0.03, 5, C.steel);
  }
  // ---- the roof: the cabin's carried on aft over the stern deck (white fins under its edge) and forward over the porches
  const roofSlab = (z0, z1) => body.slab([[-XS + 0.08, z0], [XS - 0.08, z0], [XS - 0.08, z1], [-XS + 0.08, z1]], YEL0, ROOF, C.roof, C.flash, C.cab);
  roofSlab(ROOF0, Z_AFT + 0.02);
  body.slab([[-XS + 0.08, PORCH - 0.02], [XS - 0.08, PORCH - 0.02], [XS - 0.08, ROOF1 - 0.5], [XS - 0.5, ROOF1], [-XS + 0.5, ROOF1], [-XS + 0.08, ROOF1 - 0.5]], YEL0, ROOF, C.roof, C.flash, C.cab);
  for (const s of [1, -1]) {
    const x = s * (XS - 0.1);   // the fin: a white web from the cabin's aft corner up and back to the roof's edge
    body.quadOut([x, 2.5, Z_AFT], [x, YEL0, Z_AFT], [x, YEL0, ROOF0 + 0.4], [x, YEL0 - 0.05, ROOF0 + 0.4], [0, 3, Z_AFT - 0.6], C.cab);
    body.triOut([x, 2.5, Z_AFT], [x, YEL0 - 0.05, ROOF0 + 0.4], [x, YEL0, Z_AFT], [0, 3, Z_AFT - 0.6], C.cab);
  }
  // the raised helm roof over the front, the sign, the mast, the radar and the liferaft canister
  body.slab([[-1.75, 2.0], [1.75, 2.0], [1.75, ROOF1 - 0.3], [1.3, ROOF1 + 0.05], [-1.3, ROOF1 + 0.05], [-1.75, ROOF1 - 0.3]], ROOF, HROOF, C.cab, C.cab, null);
  body.box(0, HROOF + 0.2, ROOF1 - 0.05, 1.7, 0.36, 0.1, C.dark);                       // the destination sign
  body.cyl([0, HROOF, 3.0], [0, HROOF + 1.9, 3.0], 0.05, 6, C.white);
  body.box(0, HROOF + 1.2, 3.0, 0.8, 0.06, 0.06, C.white);
  body.cyl([0.75, HROOF, 4.2], [0.75, HROOF + 0.3, 4.2], 0.17, 8, C.white, true);         // the radar dome
  body.cyl([-0.75, HROOF, 4.6], [-0.75, HROOF + 0.25, 4.6], 0.08, 6, C.grey, true);       // the horn / light
  body.cyl([-1.1, ROOF + 0.22, 0.4], [1.1, ROOF + 0.22, 0.4], 0.22, 8, C.seatCream, true);   // the liferaft canister
  body.box(0, ROOF + 0.05, 0.4, 2.0, 0.1, 0.3, C.steel);
  // ---- the helm box at the front: white, the windscreen and side glass dark, the blue panel (KittyCat) on its face
  const hx = 1.32;
  body.slab([[-hx, PORCH], [hx, PORCH], [hx, HELM1 - 0.25], [hx - 0.2, HELM1], [-hx + 0.2, HELM1], [-hx, HELM1 - 0.25]], DY, YEL0, C.cab, C.cab, null);
  const fz = HELM1 + 0.012;
  body.quadOut([-hx + 0.25, 1.62, fz], [hx - 0.25, 1.62, fz], [hx - 0.25, 2.55, fz], [-hx + 0.25, 2.55, fz], [0, 2, 0], C.royal);
  body.quadOut([-hx + 0.22, 2.62, fz], [hx - 0.22, 2.62, fz], [hx - 0.22, YEL0 - 0.06, fz], [-hx + 0.22, YEL0 - 0.06, fz], [0, 2, 0], C.tint);
  for (const s of [1, -1]) body.quadOut([s * (hx + 0.012), 2.3, PORCH + 0.15], [s * (hx + 0.012), 2.3, HELM1 - 0.3], [s * (hx + 0.012), YEL0 - 0.06, HELM1 - 0.3], [s * (hx + 0.012), YEL0 - 0.06, PORCH + 0.15], [0, 2, 5.3], C.tint);
  // ---- the porches: a low white bulwark (a blue strip at its foot, the yellow bar on top) and the yellow arch from its
  // front corner up and back to the roof's edge - the KittyCat's face
  const bTop = 2.0;
  for (const s of [1, -1]) {
    const x = s * XS;
    body.box(x, (DY + bTop) / 2, (PORCH + ARCH) / 2, 0.06, bTop - DY, ARCH - PORCH, C.cab);
    body.box(s * (XS + 0.035), (STRAKE + 1.42) / 2, (PORCH + ARCH) / 2, 0.02, 1.42 - STRAKE, ARCH - PORCH, C.royal);
    body.box(x, bTop + 0.05, (PORCH + ARCH) / 2 - 0.1, 0.16, 0.12, ARCH - PORCH + 0.2, C.flash);
    // the arch: a quarter ellipse, centre (z PORCH - 0.2, y bTop), in 6 straight pieces, yellow
    const N = 6, cz0 = PORCH + 0.25, rz = ARCH - cz0, ry = (YEL0 + YEL1) / 2 - bTop;
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI / 2, a1 = ((i + 1) / N) * Math.PI / 2;
      const z0 = cz0 + rz * Math.cos(a0), y0 = bTop + ry * Math.sin(a0), z1 = cz0 + rz * Math.cos(a1), y1 = bTop + ry * Math.sin(a1);
      const len = Math.hypot(z1 - z0, y1 - y0), w = 0.34 - 0.1 * (i / N);
      const g = new Acc(); g.box(0, 0, 0, 0.14, w, len + 0.04, C.flash);
      // (rotate the piece about x to lie along the arc; written straight into the body)
      const ang = Math.atan2(y1 - y0, z1 - z0), c = Math.cos(ang), sn = Math.sin(ang), mz = (z0 + z1) / 2, my = (y0 + y1) / 2;
      for (let k = 0; k < g.p.length; k += 3) {
        const yy = g.p[k + 1], zz = g.p[k + 2];
        body.p.push(x + g.p[k], my + yy * c + zz * sn, mz - yy * sn + zz * c);
        const ny = g.n[k + 1], nz = g.n[k + 2]; body.n.push(g.n[k], ny * c + nz * sn, -ny * sn + nz * c);
      }
      body.c.push(...g.c); body.s.push(...g.s);
    }
    // the bow deck's rails and a bollard; the stern deck's bulwark (blue), its rail, a life ring
    body.cyl([s * (XS - 0.1), DY + 0.9, ARCH], [s * (XS - 0.35), DY + 0.9, HALF - 0.15], 0.03, 5, C.steel);
    body.cyl([s * (XS - 0.35), DY, HALF - 0.15], [s * (XS - 0.35), DY + 0.9, HALF - 0.15], 0.03, 5, C.steel);
    body.cyl([s * 1.6, DY, 7.4], [s * 1.6, DY + 0.3, 7.4], 0.08, 6, C.dark, true);
    const sTop = DY + 1.25;
    body.box(x, (STRAKE + sTop) / 2, (-HALF + 0.1 + Z_AFT) / 2, 0.06, sTop - STRAKE, Z_AFT + HALF - 0.1, C.royal);
    body.box(s * (XS - 0.05), (DY + sTop) / 2, (-HALF + 0.1 + Z_AFT) / 2, 0.04, sTop - DY, Z_AFT + HALF - 0.1, C.cab);
    body.cyl([s * (XS - 0.03), sTop + 0.35, -HALF + 0.15], [s * (XS - 0.03), sTop + 0.35, Z_AFT], 0.03, 5, C.steel);
    for (const z of [-HALF + 0.15, -6.5]) body.cyl([s * (XS - 0.03), sTop, z], [s * (XS - 0.03), sTop + 0.35, z], 0.025, 4, C.steel);
    body.cyl([s * (XS - 0.03), sTop + 0.35, -HALF + 0.15], [s * 0.8, sTop + 0.35, -HALF + 0.15], 0.03, 5, C.steel);
    body.box(s * (XS + 0.04), sTop + 0.2, -6.0, 0.06, 0.55, 0.55, C.orange);
  }
  body.cyl([-(XS - 0.35), DY + 0.9, HALF - 0.15], [XS - 0.35, DY + 0.9, HALF - 0.15], 0.03, 5, C.steel);
  // ---- inside: the saloon's seats seen through the glass, the stern deck's bench, the floor
  for (let z = -3.0; z <= 2.2; z += 1.3) for (const x of [-1.7, -0.6, 0.6, 1.7]) body.box(x, DY + 0.4, z, 0.85, 0.8, 0.45, C.seat);
  body.box(0, DY + 0.24, -7.2, 3.6, 0.48, 0.5, C.seatCream); body.box(0, DY + 0.66, -7.45, 3.6, 0.45, 0.07, C.seatCream);
  body.slab([[-XS + 0.05, -HALF + 0.1], [XS - 0.05, -HALF + 0.1], [XS - 0.05, Z_AFT], [-XS + 0.05, Z_AFT]], DY, DY + 0.01, C.deckNavy, C.deckNavy);
  body.box(0, ROOF - 0.38, Z_AFT - 0.02, 1.6, 0.6, 0.04, C.cab);   // (the aft wall over the door)
  glass.quadOut([-0.8, DY + 0.05, Z_AFT - 0.02], [0.8, DY + 0.05, Z_AFT - 0.02], [0.8, 3.0, Z_AFT - 0.02], [-0.8, 3.0, Z_AFT - 0.02], [0, 2, 0], C.white);
  // ---- lamps: the sidelights on the helm box, the masthead, the stern light, a headlight pair on the bow deck's edge
  lamp.box(hx + 0.03, 3.0, HELM1 - 0.4, 0.06, 0.14, 0.24, [0xff2a1a, 0.3, 0, 0]);
  lamp.box(-hx - 0.03, 3.0, HELM1 - 0.4, 0.06, 0.14, 0.24, [0x22ff55, 0.3, 0, 0]);
  lamp.box(0, HROOF + 1.95, 3.0, 0.13, 0.13, 0.13, [0xfff4e0, 0.3, 0, 0]);
  lamp.box(0, ROOF - 0.1, ROOF0 + 0.02, 0.16, 0.1, 0.06, [0xfff4e0, 0.3, 0, 0]);
  return { body, glass, lamp };
}

// the distant KittyCat: one draw
function buildFar() {
  const a = new Acc();
  for (const s of [1, -1]) a.slab([[s * 2.05 - 0.72, -HALF], [s * 2.05 + 0.75, -HALF], [s * 2.05 + 0.75, 6.5], [s * 2.05, HALF], [s * 2.05 - 0.72, 6.5]], -0.5, STRAKE, C.hull, C.hull);
  a.slab([[-XS, -HALF], [XS, -HALF], [XS, HALF - 0.3], [-XS, HALF - 0.3]], 0.66, DY, C.deck, C.strake);
  const cab = [[-XS, Z_AFT], [XS, Z_AFT], [XS, WIN1], [-XS, WIN1]];
  a.slab(cab, DY, 1.95, C.roof, C.royal);
  a.slab(cab, 1.95, WTOP, C.roof, C.farGlass);
  a.slab([[-XS, -HALF + 0.1], [XS, -HALF + 0.1], [XS, Z_AFT], [-XS, Z_AFT]], DY, DY + 1.25, C.deckNavy, C.royal);
  a.slab([[-1.2, WIN1], [1.2, WIN1], [1.2, HELM1], [-1.2, HELM1]], DY, YEL0, C.cab, C.farGlass);
  for (const s of [1, -1]) a.box(s * XS, 2.05, (PORCH + ARCH) / 2, 0.1, 0.14, ARCH - PORCH, C.flash);
  a.slab([[-XS, ROOF0], [XS, ROOF0], [XS, ROOF1], [-XS, ROOF1]], YEL0, ROOF, C.roof, C.flash);
  a.slab([[-1.75, 2.0], [1.75, 2.0], [1.75, ROOF1], [-1.75, ROOF1]], ROOF, HROOF, C.cab, C.cab);
  return a;
}

let GEO = null;
function geometries() {
  if (GEO) return GEO;
  const n = build(), f = buildFar();
  GEO = { body: n.body.geo(), glass: n.glass.geo(), lamp: n.lamp.geo(), far: f.geo(), tris: { near: n.body.tris + n.glass.tris + n.lamp.tris, far: f.tris } };
  GEO.glass.deleteAttribute('color'); GEO.glass.deleteAttribute('aSurface');
  GEO.lamp.deleteAttribute('aSurface');
  return GEO;
}
export function kittyCatTris() { return geometries().tris; }

export function makeKittyCatMesh() {
  const G = geometries(), M = vehicleMats, fleet = nextKittyIndex();
  const g = new THREE.Group(); g.name = 'kittycat';
  const near = new THREE.Group(); near.name = 'kittycat_near';
  const body = new THREE.Mesh(G.body, M.bodyMat); body.castShadow = true; body.receiveShadow = true; body.name = 'kittycat_body';
  const glass = new THREE.Mesh(G.glass, M.glassMat); glass.name = 'kittycat_glass';
  const lamp = new THREE.Mesh(G.lamp, M.lampMat); lamp.name = 'kittycat_lamps';
  near.add(body, glass, lamp);
  // the lettering (livery.js): KittyCat on the blue aft (both sides) and on the helm's front panel, the name in dark
  // letters on the white over the windows, the number aft
  const words = [];
  for (const s of [1, -1]) {
    const n = s > 0 ? 'px' : 'nx', x = s * (XS + 0.03);
    words.push({ key: 'kittycat', n, at: [x, 1.52, -2.0], h: 0.66 });
    words.push({ key: 'kname', n, at: [x, (WTOP + YEL0) / 2, 2.6], h: 0.2 });
    words.push({ key: 'rego', n, at: [x, 1.9, -6.6], h: 0.22 });
  }
  words.push({ key: 'kittycat', n: 'pz', at: [0, 2.0, HELM1 + 0.03], h: 0.42 });
  const lettering = liveryMesh(words, fleet);
  if (lettering) near.add(lettering);
  const far = new THREE.Mesh(G.far, M.bodyMat); far.name = 'kittycat_far'; far.receiveShadow = true; far.visible = false;
  g.add(near, far);
  g.userData = { len: LEN, wid: BEAM, height: KITTYCAT_SPOTS.height, near, far, body, lodFar: false, spots: KITTYCAT_SPOTS, kind: 'kittycat', boatName: kittyName(fleet), tris: G.tris,
    fleet, glb: false };
  if (!BOAT_MODEL_PROC) loadBoatGLB(GLB_URL).then(ok => { if (ok) useKittyCatGLB(g); });   // (now if it's here, else on arrival)
  useKittyCatGLB(g);
  return g;
}

// ---------------------------------------------------------------------------------------------- the Atlas model
const GLB_URL = 'assets/kittycat.glb';
let GLBK = null;   // the loaded model's shared parts: { geo, far, mat, lamp, anchors, seats, tris }
function glbParts() {
  if (GLBK) return GLBK;
  const m = glbBoat(GLB_URL); if (!m) return null;
  let nearM = null, farM = null, anchors = null;
  m.scene.updateMatrixWorld(true);
  m.scene.traverse(o => {
    if (o.isMesh) { if (/far/i.test(o.name) || /far/i.test(o.parent?.name || '')) farM ||= o; else nearM ||= o; }
    if (o.userData?.anchors && !anchors) { try { anchors = JSON.parse(o.userData.anchors); } catch { /* none */ } }
  });
  if (!nearM || !anchors) return null;
  const take = o => { const q = o.geometry.clone().applyMatrix4(o.matrixWorld); q.computeBoundingSphere(); q.computeBoundingBox(); return q; };
  const geo = take(nearM), far = farM ? take(farM) : null;
  const mat = boatMaterial(nearM.material);
  if (mat.map) mat.map.anisotropy = 8;
  // the lamps (measured at build: the sidelights on the helm box, the masthead, the stern light under the roof's end)
  const L = new Acc(), mh = anchors.masthead || [0, HROOF + 1.95, 3.0], sl = anchors.sternLight || [0, ROOF - 0.12, ROOF0];
  L.box(1.08, 2.62, 5.85, 0.06, 0.14, 0.24, [0xff2a1a, 0.3, 0, 0]);
  L.box(-1.08, 2.62, 5.85, 0.06, 0.14, 0.24, [0x22ff55, 0.3, 0, 0]);
  L.box(mh[0], mh[1] + 0.1, mh[2], 0.13, 0.13, 0.13, [0xfff4e0, 0.3, 0, 0]);
  L.box(sl[0], sl[1], sl[2] - 0.03, 0.16, 0.1, 0.06, [0xfff4e0, 0.3, 0, 0]);
  const lamp = L.geo(); lamp.deleteAttribute('aSurface');
  const seats = Object.freeze((anchors.seats || []).map(s => Object.freeze([s.x, s.y, s.z, s.yaw])));
  const tri = q => Math.round((q.index ? q.index.count : q.attributes.position.count) / 3);
  GLBK = { geo, far, mat, lamp, anchors, seats, tris: { near: tri(geo) + L.tris, far: far ? tri(far) : kittyCatTris().far } };
  return GLBK;
}
/** the boat draws the Atlas model from now on (true), or can't yet (false: not loaded, ?ferrymodel=proc, failed). Its
 *  spots are the procedural boat's (the model was fitted to them), so it can swap even with you aboard. */
export function useKittyCatGLB(g) {
  const u = g?.userData;
  if (!u || u.kind !== 'kittycat') return false;
  if (u.glb) return true;
  const K = glbParts(); if (!K) return false;
  const near = new THREE.Group(); near.name = 'kittycat_near';
  const body = new THREE.Mesh(K.geo, K.mat); body.castShadow = true; body.receiveShadow = true; body.name = 'kittycat_body';
  const lamp = new THREE.Mesh(K.lamp, vehicleMats.lampMat); lamp.name = 'kittycat_lamps';
  near.add(body, lamp);
  // the boat's name on the white fin over the aft end of the windows, its number aft on the blue, both sides (the
  // KittyCat wordmarks are in the atlas: tools/boats/paint_kittycat.py)
  const A = K.anchors, words = [];
  for (const s of [1, -1]) {
    const n = s > 0 ? 'px' : 'nx';
    words.push({ key: 'kname', n, at: [s * (A.name[0] + 0.03), A.name[1], A.name[2]], h: 0.2 });
    words.push({ key: 'rego', n, at: [s * (A.rego[0] + 0.03), A.rego[1], A.rego[2]], h: 0.22 });
  }
  const lettering = liveryMesh(words, u.fleet ?? 0);
  if (lettering) near.add(lettering);
  let far = u.far;
  if (K.far) { far = new THREE.Mesh(K.far, K.mat); far.name = 'kittycat_far'; far.castShadow = false; far.receiveShadow = true; }
  // (the procedural parts' geometries are shared (GEO); only the lettering is this boat's)
  const old = u.near, oldFar = u.far;
  old.traverse(o => { if (o.name === 'ferry_livery') o.geometry.dispose(); });
  g.remove(old); g.add(near); near.visible = old.visible;
  if (far !== oldFar) { g.remove(oldFar); g.add(far); far.visible = oldFar.visible; }
  Object.assign(u, { near, far, body, glb: true, helmSeat: null, seats: K.seats, tris: K.tris });
  return true;
}
