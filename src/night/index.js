// Brisbane after dark (docs/NIGHT.md). All of it computed from the hour and static data: the room's clock sets the hour
// on every screen (src/sim/clock.js) and tonight's colours come from the date, so every player sees the same city and
// nothing goes on the wire. Nothing here needs the bake: it reads the lamps and shop bays the phone already has, and adds
// to the materials at run time.
//
//   createNightCity(ctx) -> { lamps (the lamp heads' InstancedMesh: src/knock.js), update(lit, hour, time), warm(on), stats, tonight, dispose() }
//
//   - the light map (src/night/lightmap.js, src/night/patch.js): lamp pools, shop spill, floodlit buildings, bridges, on
//     every lit surface. Replaces the additive pool and spill meshes: fewer draws, no overdraw.
//   - the river's reflections: the water looks along the view through a second map of what's bright by the bank.
//   - the towers' windows: floors and tenancies on and off by the hour, not one even glow.
//   - shops open and shut by the hour.
//   - three instanced draws of glow (src/night/glow.js).
import * as THREE from '../../vendor/three/three.module.js';
import { paintLightMap, paintEmitMap, lampColour } from './lightmap.js';
import { setNightLight } from './patch.js';
import { makeSprites, makeRibbons, makeSigns } from './glow.js';
import { TOWERS } from './towers.js';
import { createRiverProfile } from './riverprofile.js';
import { themeFor, occupancy, shopsOpen } from './hours.js';

export { THEMES, themeFor, occupancy, shopsOpen } from './hours.js';
import { STORY, storyDeckY } from '../osm/ground.js';

// The map covers the whole world box (W.worldBox), a bit over 3 x 4 km.
const BOX = { x0: -1400, z0: -2100, x1: 1700, z1: 1900 };

const rgbf = (hex, k = 1) => [((hex >> 16) & 255) / 255 * k, ((hex >> 8) & 255) / 255 * k, (hex & 255) / 255 * k];
const WARM = 0xffc27a, GOLD = 0xffb24a, WHITE = 0xffe9c8, COOL = 0xcfe0ff;

// ------------------------------------------------------------------ the floodlit places: x, z, radius, colour, climb m, strength
function floodsFor(T, W, wheel) {
  const F = [
    [-5, 7, 47, GOLD, 100, 0.34],           // City Hall: gold from below, and the clock tower with it
    [752, -390, 28, GOLD, 26, 0.42],        // Customs House: amber on the columns, the dome paler (photos)
    [367, 724, 48, WARM, 28, 0.6],          // Parliament House
    [545, 930, 22, WARM, 14, 0.6],          // Old Government House
    [458, -93, 26, WARM, 18, 0.6],          // the GPO
    [648, -544, 30, GOLD, 30, 0.6],         // St John's: amber on the stone (photos)
    [535, -28, 20, GOLD, 28, 0.5],          // St Stephen's (as St John's: an estimate)
    [69, 478, 14, WARM, 14, 0.55],          // the Commissariat Store
    [87, -195, 13, WARM, 14, 0.5],          // the School of Arts
    [290, -285, 16, WHITE, 16, 0.8],        // the Shrine
    [-25, -395, 11, WARM, 20, 0.7],         // the Old Windmill
    [-377, 642, 44, T.qpac, 38, 0.62],      // QPAC: a colour wash on its walls (photos: pink, some nights cyan)
    [-499, 395, 34, COOL, 24, 0.45],        // the Art Gallery
    [-633, 188, 36, T.goma, 22, 0.72],      // GoMA: its lit bands, in a colour (photos: pink, green, blue)
    [-539, 250, 28, COOL, 22, 0.4],         // the State Library
    [-550, 417, 26, 0x6ad0d8, 30, 0.45],    // the Museum
    [-408, 782, 36, WARM, 26, 0.35], [-400, 868, 36, WARM, 26, 0.35], [-494, 807, 36, WARM, 26, 0.35],   // the Convention Centre
    [-280, 585, 12, 0xffffff, 8, 0.9],      // the BRISBANE sign
    ...(wheel ? [[wheel.x, wheel.z, 30, 0xd8d0ff, 66, 0.34]] : []),   // the Wheel's frame and gondolas, in its own light
    [1125, -745, 44, WARM, 12, 0.5],        // Howard Smith Wharves, under the bridge
    [0, 305, 70, T.treasury, 36, 0.52],     // the Treasury: tonight's colour
    [132, 599, 38, T.casino, 62, 0.7],      // the casino's drum
    [191, 551, 30, T.casino, 12, 0.5],
  ];
  // the Story Bridge's piers
  const at = z => { const t = (z - STORY.zN) / (STORY.zS - STORY.zN); return [1200 + 11.5 * t, z]; };
  for (const z of [STORY.pierN, STORY.pierS]) F.push([...at(z), 15, T.gold, 34, 0.42]);
  return F;
}

// ------------------------------------------------------------------ the bridges
function storyBridgeLines(T, ribbons, sprites, G_MAIN, G_GOLD, G_TRUSS) {
  const n0x = 1200, n1x = 1211.5, ax = n1x - n0x, az = STORY.zS - STORY.zN, L = Math.hypot(ax, az), sx = -az / L, sz = ax / L;
  const at = (z, off) => { const t = (z - STORY.zN) / (STORY.zS - STORY.zN); return [n0x + ax * t + sx * off, z + sz * off]; };
  const mid = (STORY.pierN + STORY.pierS) / 2, half = (STORY.pierS - STORY.pierN) / 2;
  const topH = z => z < STORY.pierN ? 9 + 37 * Math.pow((z - STORY.zN) / (STORY.pierN - STORY.zN), 1.25)
    : z > STORY.pierS ? 9 + 37 * Math.pow((STORY.zS - z) / (STORY.zS - STORY.pierS), 1.25) : 15 + 31 * Math.pow(Math.abs(z - mid) / half, 2.2);
  const n = 36;
  for (const off of [-12.8, 12.8]) for (let i = 0; i < n; i++) {
    const z = STORY.zN + (STORY.zS - STORY.zN) * i / n, z2 = STORY.zN + (STORY.zS - STORY.zN) * (i + 1) / n;
    const a = at(z, off), b = at(z2, off), yb = storyDeckY(z) - 1.4, yb2 = storyDeckY(z2) - 1.4;
    ribbons.push(a[0], yb + topH(z) + 0.4, a[1], 0.9, b[0], yb2 + topH(z2) + 0.4, b[1], G_MAIN);     // the top chord: the outline you know it by
    ribbons.push(a[0], yb, a[1], 0.6, b[0], yb2, b[1], G_TRUSS);                         // the bottom chord
    ribbons.push(a[0], yb - 0.6, a[1], 0.35, b[0], yb2 - 0.6, b[1], G_GOLD);             // and the gold along the deck
    if (i % 3 === 0) { const c = rgbf(T.gold, 0.7); sprites.push(a[0], yb + 1.4, a[1], 0.5, c[0], c[1], c[2], 0); }
  }
  // Every post and diagonal in the same colour (photos from Kangaroo Point and Howard Smith Wharves at night: the LEDs wash
  // the whole truss, not only its outline; it was a bright outline round black steel). The panel points are the model's
  // (src/osm/landmarks.js storyBridge), a little outboard of each truss plane.
  const panel = 12.3, np = Math.round((STORY.zS - STORY.zN) / panel), zs = Array.from({ length: np + 1 }, (_, i) => STORY.zN + (STORY.zS - STORY.zN) * i / np);
  for (const pz of [STORY.pierN, STORY.pierS]) { let bi = 0; for (let i = 1; i < zs.length; i++) if (Math.abs(zs[i] - pz) < Math.abs(zs[bi] - pz)) bi = i; zs[bi] = pz; }
  for (const off of [-13.6, 13.6]) for (let i = 0; i < zs.length; i++) {
    const z = zs[i], p = at(z, off), y0 = storyDeckY(z) - 1.4, y1 = y0 + topH(z);
    ribbons.push(p[0], y0, p[1], 0.5, p[0], y1, p[1], G_TRUSS);                            // the posts
    if (i === zs.length - 1) continue;
    const z2 = zs[i + 1], q = at(z2, off), q0 = storyDeckY(z2) - 1.4, q1 = q0 + topH(z2);
    const toPier = Math.abs(z2 - STORY.pierN) < Math.abs(z - STORY.pierN) || Math.abs(z2 - STORY.pierS) < Math.abs(z - STORY.pierS);
    if (toPier) ribbons.push(p[0], y0, p[1], 0.4, q[0], q1, q[1], G_TRUSS); else ribbons.push(p[0], y1, p[1], 0.4, q[0], q0, q[1], G_TRUSS);   // the diagonals, leaning to the piers
  }
  // the traffic on it (it is scenery: no cars there): a stream each way
  for (const [off, way] of [[5.5, 1], [-5.5, -1]]) for (let i = 0; i < n; i++) {
    const z = STORY.zN + (STORY.zS - STORY.zN) * (way > 0 ? i : n - i) / n, z2 = STORY.zN + (STORY.zS - STORY.zN) * (way > 0 ? i + 1 : n - i - 1) / n;
    const a = at(z, off), b = at(z2, off);
    ribbons.push(a[0], storyDeckY(z) + 0.9, a[1], 0.42, b[0], storyDeckY(z2) + 0.9, b[1], 64 + (way > 0 ? 3 : 8));
  }
}
/** the motorways' streaks of far traffic, on the elevated carriageways (one-way ways, drawn the way they run). Only far off:
 *  near you the real cars are there, with their real lamps. */
function motorwayTrails(W, G0, ribbons) {
  const E = G0?.elevated; if (!E?.get || !W.roads) return 0;
  let n = 0;
  for (const r of W.roads) {
    if (r.hw !== 'motorway' || !r.pts || r.pts.length < 2 || n > 900) continue;
    const ys = E.get(r.id); if (!ys) continue;
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const a = r.pts[i], b = r.pts[i + 1], ya = ys[i], yb = ys[i + 1];
      if (!(ya > 1) || !(yb > 1)) continue;
      const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, nx = dz / l, nz = -dx / l;   // (left of the way: the lanes)
      for (const off of [-1.8, 1.8]) ribbons.push(a[0] + nx * off, ya + 0.85, a[1] + nz * off, 0.34, b[0] + nx * off, yb + 0.85, b[1] + nz * off, 64 + (r.id % 5) + (off > 0 ? 2 : 0));
      n++;
    }
  }
  return n;
}
/** every river bridge's deck edges (src/osm/riverbridges.js lines: on the phone too), and its axis */
function riverBridges(W, T, ribbons, bands, strips, G, sprites) {
  const RB = W.riverBridges; if (!RB?.bridges) return;
  const STYLE = {
    victoria: { g: G.victoria, col: 0x8040ff, strip: null },                                   // a strip of colour under the deck, cyan through violet to magenta (photos)
    kurilpa: { g: G.warm, col: T.kurilpa, strip: [32, T.kurilpa, 60, 1.0] },                   // white masts and cables on a plain night (src/night/hours.js), a warm deck
    goodwill: { g: G.warm, col: 0xffb060, strip: [9, 0xc8d0dc, 30, 0.5] },                     // an amber deck under a dim pale arch (photos)
    nbb: { g: G.white, col: T.nbb, strip: [13, T.nbb, 70, 0.85] },                             // violet and magenta on the A-frame (photos)
    kpgb: { g: G.white, col: T.kpgb, strip: [10, T.kpgb, 86, 0.85] },                          // the tall mast, blue (photos)
    wjb: { g: G.warm, col: 0xffe2b0, strip: [12, 0xffe2b0, 16, 0.95] },                        // William Jolly: warm white on its cream arches (photos)
  };
  for (const B of RB.bridges) {
    const S = STYLE[B.key]; if (!S || !B.lines?.length) continue;
    const a = B.lines[0], z = B.lines[B.lines.length - 1];
    if (S.strip) strips.push([a.x, a.z, z.x, z.z, S.strip[0], S.strip[1], S.strip[2], S.strip[3]]);
    if (B.key === 'victoria') {                                          // (the river mirrors each colour under its stretch)
      const L = B.lines, q = n => L[Math.floor((L.length - 1) * n)];
      bands.push([q(0).x, q(0).z, q(0.34).x, q(0.34).z, (B.hw || 6) + 2, 0x20c8ff, 0.5], [q(0.34).x, q(0.34).z, q(0.67).x, q(0.67).z, (B.hw || 6) + 2, 0x8040ff, 0.5], [q(0.67).x, q(0.67).z, q(1).x, q(1).z, (B.hw || 6) + 2, 0xff30c0, 0.5]);
    } else bands.push([a.x, a.z, z.x, z.z, (B.hw || 6) + 2, S.col, 0.32]);
    if (B.key === 'victoria') {                                          // its tall swan-neck lamps (src/osm/landmarks.js victoriaLamps)
      for (let k = 12; k < B.lines.length; k += 15) { const p = B.lines[k]; if (!p.iv?.length) continue;
        for (const v of [p.iv[0].a + 2.4, p.iv[p.iv.length - 1].b - 2.4]) sprites.push(p.x + p.nx * v, p.lift + 9.2, p.z + p.nz * v, 0.42, 1.5, 1.3, 1.0, 0); }
    }
    const step = 4;                                                      // (lines every 2 m: a ribbon every 8 m)
    for (let k = 0; k + step < B.lines.length; k += step) {
      const p = B.lines[k], q = B.lines[k + step];
      if (!p.iv?.length || !q.iv?.length) continue;
      const lo = p.iv[0].a, hi = p.iv[p.iv.length - 1].b, lo2 = q.iv[0].a, hi2 = q.iv[q.iv.length - 1].b;
      const yp = p.lift - 0.75, yq = q.lift - 0.75;
      const f = k / B.lines.length, vic = B.key === 'victoria';
      const g = vic ? (f < 0.34 ? G.vicA : f < 0.67 ? G.vicB : G.vicC) : S.g, w = vic ? 0.62 : 0.34;
      ribbons.push(p.x + p.nx * lo, yp, p.z + p.nz * lo, w, q.x + q.nx * lo2, yq, q.z + q.nz * lo2, g);
      ribbons.push(p.x + p.nx * hi, yp, p.z + p.nz * hi, w, q.x + q.nx * hi2, yq, q.z + q.nz * hi2, g);
    }
  }
}

// ------------------------------------------------------------------ the towers: roof lines, aviation lights, lettering
const SIGNED = [[675, -195, 0], [720, -476, 2], [-145, 110, 3], [223, 694, 4], [550, -204, 5], [99, -224, 6], [-266, -41, 7], [-302, -8, 1]];   // (443 Queen St's sign gone, pass 5: a tower of flats, no sign in the photos)
const SIGN_TEXT = ['BRISBANK', 'MORETON LIFE', 'RIVERCITY', 'SUNNY STATE', 'FIGTREE', 'JACARANDA', 'WATTLE & CO', 'QUAYSIDE'];
const SIGN_COL = [[0.75, 0.95, 1.5], [1.5, 1.35, 1.0], [0.7, 1.4, 1.2], [1.5, 0.95, 0.5], [0.9, 1.4, 0.7], [1.1, 0.8, 1.5], [1.5, 1.4, 1.2], [0.7, 1.05, 1.6]];
function signAtlas() {
  const rows = SIGN_TEXT.length, c = document.createElement('canvas'); c.width = 512; c.height = 64 * rows;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 512, c.height);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  SIGN_TEXT.forEach((t, i) => {
    let size = 52; g.font = `700 ${size}px Arial, Helvetica, sans-serif`;
    const w = g.measureText(t).width; if (w > 480) { size = Math.floor(size * 480 / w); g.font = `700 ${size}px Arial, Helvetica, sans-serif`; }
    g.fillText(t, 256, (rows - 1 - i) * 64 + 33);                      // (row 0 at the bottom of the texture)
  });
  return { canvas: c, rows };
}
function towerLights(ribbons, sprites, emitters, signs, G) {
  const CROWN = [G.crownTeal, G.crownWarm, G.crownViolet];
  TOWERS.forEach((t, i) => {
    const [x, z, h, hu, hv, ux, uz] = t;
    const vx = -uz, vz = ux;
    // what the river sees of it: warm and cool windows, in a soft patch
    if (i < 60) emitters.push([x, z, Math.max(hu, hv) * 0.85, i % 23 === 3 ? 0xe85a44 : i % 13 === 2 ? 0x5a88f0 : i % 4 === 1 ? 0xd8e0f0 : 0xf4c48c, 0.9]);   // (gold and white on the water, the odd red or blue: photos from Kangaroo Point at night; the colour on the river is the bridges')
    const crown = !t[7] && h > 150 && i % 3 === 0;   // (a few towers, in colour: a ring on every other tower read as a halo)   // (t[7]: a tower with a model of its own, whose roof isn't what this ring assumes)
    if (crown) {
      const g = CROWN[i % CROWN.length], n = 14, y = h + 0.6;
      for (let k = 0; k < n; k++) {
        const a = k / n * Math.PI * 2, b = (k + 1) / n * Math.PI * 2, r = 0.94;
        const ax = x + ux * Math.cos(a) * hu * r + vx * Math.sin(a) * hv * r, az = z + uz * Math.cos(a) * hu * r + vz * Math.sin(a) * hv * r;
        const bx = x + ux * Math.cos(b) * hu * r + vx * Math.sin(b) * hv * r, bz = z + uz * Math.cos(b) * hu * r + vz * Math.sin(b) * hv * r;
        ribbons.push(ax, y, az, 0.7, bx, y, bz, g);
      }
    }
    // aviation lights: a red pair on anything tall, slow and not quite together
    if (h > 110) for (const s of [-0.8, 0.8]) sprites.push(x + ux * hu * s, h + 2.5, z + uz * hu * s, 1.0, 1.7, 0.1, 0.06, 0.1 + ((i * 7 + (s > 0 ? 3 : 0)) % 13) / 13);
  });
  for (const [sx, sz, row] of SIGNED) {
    let t = null, bd = 40;
    for (const c of TOWERS) { const d = Math.hypot(c[0] - sx, c[1] - sz); if (d < bd) { bd = d; t = c; } }
    if (!t) continue;
    const [x, z, h, hu, hv, ux, uz] = t;
    // on the two long walls, near the top; a wall's outward normal n: read from outside, left to right along (nz, -nx)
    const longU = hu >= hv, hl = longU ? hu : hv, off = longU ? hv : hu;
    const nx0 = longU ? -uz : ux, nz0 = longU ? ux : uz;
    const hw = Math.min(hl * 0.72, 17), hh = hw / 8;                      // (the atlas's cell is 8 : 1)
    for (const s of [1, -1]) {
      const nx = nx0 * s, nz = nz0 * s;
      signs.push({ x: x + nx * (off + 0.35), y: h - hh - 3.2, z: z + nz * (off + 0.35), hw, hh, ux: nz, uz: -nx, row, color: SIGN_COL[row] });
    }
  }
}

// ------------------------------------------------------------------ the Mall, the Wheel, South Bank
function mallLights(sprites, ribbons, G) {
  // Queen St between Edward St and Creek St: warm golden festoons on wires across the street (Brisbane City Council, City of Lights)
  const ax = 333, az = -60, ux = 0.756, uz = -0.654, nx = -uz, nz = ux;   // (the Mall's line, carried on)
  for (let s = 8; s < 205; s += 9) for (let t = -11; t <= 11; t += 1.4) {
    const y = 7.4 - 1.1 * (1 - (t / 11) * (t / 11));
    sprites.push(ax + ux * s + nx * t, y, az + uz * s + nz * t, 0.09, 1.3, 0.9, 0.42, 0);
  }
  // the lit arch over Albert St, by the Mall (photos: a ring of blue and violet): on the arch that stands there (src/osm/decor.js, 28 m north of the crossing)
  const ox = 150, oz = 64, sx = 0.75, sz = -0.68, span = 6.2, rise = 9.5, n = 14;
  for (let k = 0; k < n; k++) {
    const a = Math.PI * k / n, b = Math.PI * (k + 1) / n;
    ribbons.push(ox - sx * span * Math.cos(a), 0.12 + Math.sin(a) * rise, oz - sz * span * Math.cos(a), 0.42, ox - sx * span * Math.cos(b), 0.12 + Math.sin(b) * rise, oz - sz * span * Math.cos(b), G.mallA);
  }
}
function wheelLights(wheel, ribbons, emitters, G) {
  if (!wheel) return;
  const ax = Math.sin(55 * Math.PI / 180), az = -Math.cos(55 * Math.PI / 180), vx = -az, vz = ax, r = 27.4, hub = 33.1, n = 56;   // (src/osm/decor.js WHEEL_AXLE)
  for (const off of [-0.72, 0.72]) for (let k = 0; k < n; k++) {
    const a = k / n * Math.PI * 2, b = (k + 1) / n * Math.PI * 2;
    ribbons.push(wheel.x + ax * off + vx * Math.cos(a) * r, hub + Math.sin(a) * r, wheel.z + az * off + vz * Math.cos(a) * r, 0.55,
      wheel.x + ax * off + vx * Math.cos(b) * r, hub + Math.sin(b) * r, wheel.z + az * off + vz * Math.cos(b) * r, G.wheel);
  }
  // the spokes, lit hub to rim (photos of the Wheel at night: a white starburst, the rim and every spoke)
  for (const off of [-0.72, 0.72]) for (let k = 0; k < 28; k++) {
    const a = k / 28 * Math.PI * 2;
    ribbons.push(wheel.x + ax * off * 0.3 + vx * Math.cos(a) * 1.2, hub + Math.sin(a) * 1.2, wheel.z + az * off * 0.3 + vz * Math.cos(a) * 1.2, 0.18,
      wheel.x + ax * off + vx * Math.cos(a) * r, hub + Math.sin(a) * r, wheel.z + az * off + vz * Math.cos(a) * r, G.wheelSpoke);
  }
  emitters.push([wheel.x, wheel.z, 30, 0xc8b8ff, 0.5]);
}
/** the Grand Arbour's own walk: its RGBW floods among the vines (its revamp's write-up: colour changing; the colour itself is an estimate) */
function grandArbour(W, strips) {
  for (const r of W.roadsNamed?.('Grand Arbour') || []) {
    const p = r.pts; if (!p) continue;
    for (let i = 0; i + 1 < p.length; i++) strips.push([p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], 5, 0xd860c0, 9, 0.2]);
  }
}

// ------------------------------------------------------------------ the materials
const LIT_FROM = 'float fcLit = mix(step(fcR4, fcLitP), fcLitP, fcLodP) * (fcY < 0.0 ? 0.85 : 1.0);';
const LAMP_FROM = 'vec3 fcLamp = mix(mix(vec3(1.0, 0.78, 0.5), vec3(0.85, 0.92, 1.0), step(0.72, fcR1)) * (0.55 + 0.6 * fcR3), vec3(0.95, 0.82, 0.6), fcLodP);';
// A tenancy on a floor is lit or not; a tenant's panes mostly together. So a tower reads as floors and blocks of light with
// dark glass between, down to where a floor is under about two pixels; only then the plain average, dimmer than it was (it
// made every far tower one even cream column at 22:00). The room's clock sets how many.
const LIT_TO = /* glsl */`
bool nHome = fcRes || fcLitP > 0.44;   // (homes and hotels: the balcony type, and the towers whose look says they're lit like homes - Skytower, the hotels at Queen's Wharf - whatever their glass)
float nOcc = fcLitP * uNightOcc * (nHome ? 0.62 : 0.3 + 0.7 * fcSeed);   // (some office towers are nearly dark by now, some still at it: photos from Kangaroo Point at 9 pm; homes: about a third of the flats show a light, photos of Brisbane's apartment towers at night)
float nWide = nHome ? (fcBay < 2.5 ? 3.0 + floor(fract(fcSeed * 13.7) * 3.0) : 2.0 + floor(fract(fcSeed * 13.7) * 2.0)) : 3.0 + floor(fcHash(vec2(fcFi * 0.61, fcSeed * 7.0)) * fcHash(vec2(fcFi * 0.23, fcSeed * 3.0)) * 14.0);   // (a tenant takes a stretch of a floor, 3 to 16 bays: lit floors and dark floors, not a scatter of panes; a flat is 2 or 3 bays, the same up the tower)
float nZone = fcHash(vec2(fcFi * 1.37 + fcSeed * 57.0, floor(fcBi / nWide) + fcSeed * 13.0));
float nOn = step(nZone, nOcc * (nHome ? 1.0 : 0.8));
float nFar = smoothstep(0.3, 0.9, fcD.y / fcFl);
float fcLit = fcY < 0.0 ? (0.16 + 0.34 * step(nZone, uNightOcc * 0.7)) : mix(max(nOn * mix(step(fcR4, nHome ? 0.85 : 0.92) * (0.55 + 0.45 * fcR3), 0.62, fcLodP), 0.05), nOcc * (nHome ? 0.3 : 0.38) + (nHome ? 0.02 : 0.03), nFar);
`;
// Flats (the third pass, 2026-11-09, photos of Brisbane's apartment towers at night): a lit flat is a warm room seen over
// its balcony. The balustrade hides the lower metre, the balcony's ceiling catches the light as a line, most flats are a
// lamp behind a curtain, a few have the big lights on, a few are cool white. It was every other bay a full square of the
// same beige: a chequer.
const LAMP_TO = /* glsl */`
float nCool = fcHash(vec2(fcFi * 0.73 + fcSeed * 91.0, floor(fcBi / 7.0)));
float nLv = fract(nZone * 7.3);
float nResK = (nLv < 0.55 ? 0.16 + 0.24 * nLv : nLv < 0.9 ? 0.4 + 0.5 * (nLv - 0.55) : 0.82) * mix(0.32 + 0.68 * smoothstep(0.95, 1.2, fcLy) + 0.45 * smoothstep(fcFl - 0.55, fcFl - 0.2, fcLy), 0.5, fcLodY) * mix(1.0, 0.72, smoothstep(0.2, 0.45, fcD.y / fcFl));   // (far off: a lit flat is a bright line and a lamp behind glass, half its bay, and smaller than a pixel is wide; pass 4: 0.8 of the whole bay read as a beige speckle from the Goodwill Bridge)
vec3 nResC = nCool < 0.12 ? vec3(0.82, 0.88, 1.0) : nCool < 0.3 ? vec3(1.0, 0.88, 0.72) : vec3(1.0, 0.76, 0.5);
vec3 fcLamp = mix(nHome ? nResC * nResK : (nCool < 0.4 ? vec3(0.8, 0.88, 1.0) : nCool < 0.8 ? vec3(1.0, 0.86, 0.66) : vec3(1.0, 0.74, 0.48)) * (0.34 + 0.56 * fract(nZone * 7.3)), vec3(1.0, 0.78, 0.52) * 0.8, nFar);
`;
export function patchFacade(m, U) {
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey?.();
  m.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    if (!sh.fragmentShader.includes(LIT_FROM) || !sh.fragmentShader.includes(LAMP_FROM)) { console.warn('[night] the facade shader changed: src/night/index.js patchFacade'); return; }
    sh.uniforms.uNightOcc = U.occ;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNightOcc;')
      .replace(LIT_FROM, LIT_TO).replace(LAMP_FROM, LAMP_TO);
  };
  m.customProgramCacheKey = () => key + '|night3';
}
// Shops: a bay's lights on or off by its place and the hour; a shut one keeps a dim security light
function patchShops(m, U) {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    sh.uniforms.uNightOpen = U.open;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNightOpen;')
      .replace('#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
      { vec2 nC = floor((uNightCam * vec4(-vViewPosition, 1.0)).xz / 7.0);
        vec3 nH3 = fract(vec3(nC.xyx) * 0.1031); nH3 += dot(nH3, nH3.yzx + 33.33);
        totalEmissiveRadiance *= step(fract((nH3.x + nH3.y) * nH3.z), uNightOpen) * 0.88 + 0.12; }`);
  };
  m.customProgramCacheKey = () => 'nightshop1';
}
// The river: from each bit of water the eye's ray bounces on across the river, away from you; what's bright by the bank
// along that line comes back as a long streak towards you, broken by the ripples. A few fetches of one small map, only
// after dark, only on the water.
function patchRiver(m, U, lite) {
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey?.();
  m.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    sh.uniforms.uNightEmit = U.emit; sh.uniforms.uNightProf = U.prof;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uNightEmit, uNightProf;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\ndiffuseColor.rgb *= 1.0 - 0.6 * uNightK;')   // (the river's body, dark at night: what you see is what it mirrors)
      .replace('#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
      if (uNightK > 0.002) {
        vec3 nP = (uNightCam * vec4(-vViewPosition, 1.0)).xyz, nE = uNightCam[3].xyz;
        vec2 nD = nP.xz - nE.xz; float nL = max(length(nD), 1.0); nD /= nL;
        float nAcross = dot(nP.xz, vec2(-nD.y, nD.x));
        // the bearing the water shows here (src/night/riverprofile.js): it swings a little with the ripples, more close to you
        // (calm, as the photos show it: the streaks stand straight and the ripples cut them across into short dashes; the
        // bearing only sways by under a texel, where it used to swing the streaks sideways into zigzags)
        float nWob = sin(nL * 0.21 + nAcross * 0.02 + uRiverTime * 0.8) * 0.012 + sin(nL * 0.67 - nAcross * 0.04 - uRiverTime * 1.1) * 0.008;
        float nU = atan(nD.x, -nD.y) / 6.2831853 + 0.5 + (nWob * (0.02 + 1.5 / max(nL, 40.0)) + sin(nL * 2.2 + uRiverTime * 2.0) * 0.0012 * clamp(120.0 / nL, 0.0, 1.0)) / 6.2831853;
        vec4 nPr = texture2D(uNightProf, vec2(nU, 0.5));
        // a mirror: this bit of water shows the height where its reflected ray meets the tower, so a low lamp's streak is short and a tower's reaches you
        float nTan = (nE.y - nP.y) / nL;
        float nReach = smoothstep(nTan * 0.8, nTan * 1.25, nPr.a * 0.5);
        float nFres = 0.12 + 0.88 * pow(1.0 - clamp(nTan * 2.5, 0.0, 1.0), 3.0);   // (water mirrors at a low angle, and much less looking down into it)
        float nNear = clamp(160.0 / nL, 0.0, 1.0);   // (fine ripples only close by: further off they're under a pixel, and shimmer as a pattern)
        float nBreak = (0.8 + 0.2 * sin(nL * 0.42 + uRiverTime * 0.7) * sin(nL * 0.13 - uRiverTime * 0.4)) * (1.0 - 0.3 * nNear + 0.3 * nNear * sin(nL * 1.9 + nAcross * 0.05 + uRiverTime * 1.7) * sin(nL * 0.83 - uRiverTime * 1.1));   // (the ripples cut a streak across, into dashes along its length)
        vec3 nG = textureLod(uNightEmit, (nP.xz + nD * 70.0 - uNightBox.xy) * uNightBox.zw, 3.0).rgb;   // (the soft glow of the bank, under the streaks)
        totalEmissiveRadiance += (nPr.rgb * nPr.rgb * ${lite ? '1.05' : '0.8'} * nReach * nFres * nBreak + nG * nG * 0.3) * uNightK;
      }`);
  };
  m.customProgramCacheKey = () => key + '|night2' + (lite ? 'l' : '');
}

// ------------------------------------------------------------------ the city
export function createNightCity(ctx) {
  const { scene, camera, renderer, W, world, lamps = [], lite = false, wheel = null, groundY = () => 0, budget = null } = ctx;
  const M = world.M, T = themeFor();
  const t0 = performance.now();
  // the groups a ribbon can be in
  const names = ['main', 'gold', 'victoria', 'vicA', 'vicB', 'vicC', 'kurilpa', 'goodwill', 'white', 'warm', 'wheel', 'mallA', 'mallB', 'crownWhite', 'crownTeal', 'crownIce', 'crownWarm', 'crownViolet', 'truss', 'wheelSpoke'];
  const G = Object.fromEntries(names.map((n, i) => [n, i]));
  const groups = names.map(() => new THREE.Color());
  const set = (n, hex, k = 1) => groups[G[n]].set(hex).multiplyScalar(k);
  set('main', T.story, 3.2); set('gold', T.gold, 1.5); set('victoria', 0x2a6cff, 2.0); set('vicA', 0x20c8ff, 2.6); set('vicB', 0x8040ff, 2.8); set('vicC', 0xff30c0, 2.6); set('kurilpa', T.kurilpa, 1.6); set('goodwill', 0x9cc4ff, 1.5); set('white', 0xf0f4ff, 1.5); set('warm', WARM, 1.5); set('truss', T.story, 1.5);
  set('mallA', 0x4a50ff, 2.8); set('mallB', 0xff60a0, 2.6);
  set('crownWhite', 0xf4f8ff, 1.3); set('crownTeal', 0x38e0d0, 1.3); set('crownIce', 0x88c0ff, 1.5); set('crownWarm', 0xffc890, 1.3); set('crownViolet', 0xa070ff, 1.4);

  const sprites = [], ribbons = [], emitters = [], bands = [], strips = [], signs = [];
  // street lamps: a head for each, and a pool in the map
  const hasLamp = new Array(lamps.length);
  for (let i = 0; i < lamps.length; i++) {
    const l = lamps[i], y = (l.y > 1 ? l.y : groundY(l.x, l.z)) + 7.4, c = lampColour(l.x, l.z);
    sprites.push(l.x, y, l.z, 0.42, c[0] * 1.5, c[1] * 1.5, c[2] * 1.5, 0); hasLamp[i] = 1;
  }
  const nLamps = lamps.length;
  storyBridgeLines(T, ribbons, sprites, G.main, G.gold, G.truss);
  { const a = [1200, STORY.zN], b = [1211.5, STORY.zS];
    // the truss in tonight's colour, from the light map: the spans, not the piers (those are floodlit gold below)
    const zAt = z => [1200 + 11.5 * (z - STORY.zN) / (STORY.zS - STORY.zN), z];
    for (const [z0, z1] of [[STORY.zN, STORY.pierN - 11], [STORY.pierN + 11, STORY.pierS - 11], [STORY.pierS + 11, STORY.zS]]) strips.push([...zAt(z0), ...zAt(z1), 17, T.story, 92, 0.8]);
    bands.push([a[0], a[1], b[0], b[1], 14, T.story, 0.8]);
    bands.push([a[0] + 6, a[1] + 150, b[0] - 6, b[1] - 150, 8, T.gold, 0.45]); }
  riverBridges(W, T, ribbons, bands, strips, G, sprites);
  const trails = motorwayTrails(W, world.G, ribbons);
  towerLights(ribbons, sprites, emitters, signs, G);
  mallLights(sprites, ribbons, G);
  wheelLights(wheel, ribbons, emitters, G);
  grandArbour(W, strips);
  const floods = floodsFor(T, W, wheel);
  for (const f of floods) emitters.push([f[0], f[1], f[2] * 0.85, f[3], Math.min(1, f[5] * 0.8)]);

  // the two maps: nothing by day (9 MB on the GPU, 14 MB of scratch while the phone loads, for light nobody sees at 10:30 am). Painted off the
  // main thread when the light starts to come up (src/night/paintworker.js), and let go again once it's been full day for a while. Until a map
  // arrives the shaders read a black pixel: the light is only just starting then, so it can't be seen arriving.
  const mapW = 1024, mapH = 1280, EW = 512, EH = 640;
  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  blank.needsUpdate = true;
  const spec = {
    light: { w: mapW, h: mapH, box: BOX, lamps: lamps.map(l => ({ x: l.x, z: l.z, y: l.y })), spill: ctx.spill || [], floods, strips },
    emit: { w: EW, h: EH, box: BOX, emitters, bands, lamps: lamps.filter(l => !W.surfaceAt || nearWater(W, l.x, l.z)).map(l => ({ x: l.x, z: l.z, y: l.y })) },
  };
  const mapTexture = (data, w, h) => {
    const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.colorSpace = THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.flipY = false; t.needsUpdate = true;
    t.onUpdate = () => { if (t.image) t.image.data = null; };          // (on the GPU now: the CPU copy goes)
    return t;
  };
  let tex = null, etex = null, painting = null, dayFrom = 0, dead = false;
  function paintMaps() {
    const token = painting = {};
    const done = (L, E) => {
      if (dead || painting !== token) return;
      painting = null;
      tex = mapTexture(L.data, mapW, mapH); etex = mapTexture(E.data, EW, EH);
      setNightLight({ map: tex }); U.emit.value = etex;
      stats.paintMs = Math.round(L.ms || 0);
    };
    let w = null;
    const onMain = () => { w?.terminate(); w = null; if (!dead && painting === token) done(paintLightMap(spec.light), paintEmitMap(spec.emit)); };   // (no worker: here, as it always was)
    try {
      w = new Worker(new URL('./paintworker.js', import.meta.url), { type: 'module', name: 'night-maps' });
      token.worker = w;
      const got = {};
      w.onerror = onMain;
      w.onmessage = e => { got[e.data.kind] = e.data; if (got.light && got.emit) { w.terminate(); w = null; done(got.light, got.emit); } };
      w.postMessage({ kind: 'light', spec: spec.light }); w.postMessage({ kind: 'emit', spec: spec.emit });
    } catch { onMain(); }
  }
  function freeMaps() {
    if (painting?.worker) painting.worker.terminate();
    painting = null;
    tex?.dispose(); etex?.dispose(); tex = etex = null;
    setNightLight({ map: blank }); U.emit.value = blank;
  }
  setNightLight({ map: blank, camera, box: BOX, k: 0 });

  const U = { occ: { value: 1 }, open: { value: 1 }, emit: { value: blank }, prof: { value: blank } };
  // what the river mirrors from where you stand: the towers, the lit bridges, the floodlit buildings, the lamps on the bank
  const profSrc = [];
  const col = h => [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255];
  TOWERS.forEach((t, i) => { const c = col(i % 9 === 2 ? 0xd4dcec : i % 4 === 1 ? 0xffe2bc : 0xf6bc78);   // (gold and warm white, the odd cool white: the towers' streaks in the photos; the colours on the water are the bridges')
    profSrc.push(t[0], t[1], Math.max(t[3], t[4]) * 0.9, t[2], c[0], c[1], c[2], 1.0); });
  for (const b of bands) { const L = Math.hypot(b[2] - b[0], b[3] - b[1]), n = Math.max(1, Math.round(L / 24)), c = col(b[5]); for (let i = 0; i <= n; i++) profSrc.push(b[0] + (b[2] - b[0]) * i / n, b[1] + (b[3] - b[1]) * i / n, 14, Math.max(14, b[4] * 1.8), c[0], c[1], c[2], Math.min(0.8, b[6])); }
  for (const f of floods) { const c = col(f[3]); profSrc.push(f[0], f[1], f[2], 28, c[0], c[1], c[2], Math.min(1, f[5] * 0.9)); }
  if (wheel) profSrc.push(wheel.x, wheel.z, 28, 60, 0.8, 0.72, 1.0, 0.8);
  { const near = spec.emit.lamps; for (let i = 0; i < near.length; i += 3) profSrc.push(near[i].x, near[i].z, 1.8, 7, 1.0, 0.72, 0.42, 0.55); }
  const prof = createRiverProfile({ sources: profSrc, size: lite ? 1024 : 2048 });
  U.prof.value = prof.texture;
  if (M.f_look) patchFacade(M.f_look, U);
  if (M.shop) patchShops(M.shop, U);
  const riverMesh = world.G?.water || scene.getObjectByName('river');
  if (riverMesh?.material?.isMaterial && !lite) patchRiver(riverMesh.material, U, false);
  else if (riverMesh?.material?.isMaterial) patchRiver(riverMesh.material, U, true);

  // the glow layers
  const S = makeSprites(new Float32Array(sprites));
  const R = makeRibbons(new Float32Array(ribbons), groups);
  const atlas = signAtlas();
  const Sg = makeSigns(signs, atlas.canvas, atlas.rows);
  const layers = [S, R, Sg];
  for (const l of layers) scene.add(l.mesh);
  if (scene.fog) for (const l of layers) { l.U.uFogN.value = scene.fog.near; l.U.uFogF.value = scene.fog.far; }
  // what the map and the layers hold on the GPU, so the budget can see it
  const gpuMB = () => ((tex ? mapW * mapH * 4 * 1.34 + EW * EH * 4 * 1.34 : 0) + atlas.canvas.width * atlas.canvas.height * 4 * 1.34 + sprites.length * 4 * 3 + ribbons.length * 4) / 1048576;
  budget?.register?.('night', () => ({ MB: gpuMB() }));

  // City Hall's walls: the floodlight in the map lights them from below now; the old flat glow stays as a trace. The clock faces shine.
  for (const n of world.nightGlow || []) {
    const name = n.mat?.name || '';
    if (/Sandstone|Render|Granite/.test(name)) n.k *= 0.22;
    else if (/ClockFace/.test(name)) n.k = 2.4;
    else if (/WindowGlass/.test(name)) n.k = 0.5;
  }
  // the Wheel's gondolas: a warm lit cabin
  const wheelRoot = scene.getObjectByName('WheelOfBrisbane') || (world.extraObjects || []).find(o => o.name === 'WheelOfBrisbane');
  const gondolaGlass = wheelRoot?.children?.find(c => c.isInstancedMesh && c.material?.isMeshPhongMaterial)?.material || null;
  if (gondolaGlass) gondolaGlass.emissive = new THREE.Color(0xfff0d0);

  let lastLit = -1, lastH = -99;
  const _wheel = new THREE.Color();
  const stats = { trails, theme: T.name, lamps: nLamps, sprites: sprites.length / 8, ribbons: ribbons.length / 8, signs: signs.length, floods: floods.length, strips: strips.length, paintMs: 0, buildMs: 0, gpuMB: +gpuMB().toFixed(1) };
  stats.buildMs = Math.round(performance.now() - t0);
  return {
    lamps: S.mesh, stats, tonight: T,
    /** every frame: lit 0..1 (src/main.js updateDayNight), the hour, the time; only what changed is written */
    update(lit, hour, time) {
      if (lit > 0.002) { dayFrom = 0; if (!tex && !painting) paintMaps(); }
      else if (tex || painting) { const now = performance.now(); if (!dayFrom) dayFrom = now; else if (now - dayFrom > 60000) { dayFrom = 0; freeMaps(); } }   // (a minute of full day: gone until dusk)
      if (Math.abs(lit - lastLit) > 0.002) {
        lastLit = lit;
        setNightLight({ k: lit });
        for (const l of layers) { l.U.uK.value = lit; l.mesh.visible = lit > 0.02; }
        if (M.lagoon?.emissive) { M.lagoon.emissive.setHex(0x0a7a72); M.lagoon.emissiveIntensity = lit * 0.55; }   // (Streets Beach, lit from under the water)
        if (gondolaGlass) gondolaGlass.emissiveIntensity = lit * 0.9;
      }
      if (Math.abs(hour - lastH) > 0.02) { lastH = hour; U.occ.value = occupancy(hour); U.open.value = shopsOpen(hour); }
      if (lit > 0.02) {
        const px = 2 * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, renderer.domElement.height);
        const clock = (Date.now() / 1000) % 86400;                 // (the wall clock: the same on every screen, near enough for a light)
        for (const l of layers) { l.U.uPx.value = px; l.U.uTime.value = clock; }
        prof.update(camera.position.x, camera.position.y, camera.position.z, U.occ.value, performance.now());
        // the Wheel's rim: white with a slow colour turning through it (65,000 LEDs on the real one)
        _wheel.setHSL(0.62 + 0.14 * Math.sin(clock * 0.03), 0.3 + 0.25 * Math.max(0, Math.sin(clock * 0.011)), 0.62); groups[G.wheel].copy(_wheel).multiplyScalar(1.5).addScalar(0.22).multiplyScalar(1.4); groups[G.wheelSpoke].copy(groups[G.wheel]).multiplyScalar(0.62);   // (mostly white, drifting through pale blue and violet: the photos; it was a full rainbow)
      }
      return time;
    },
    wheelColour: () => groups[G.wheel],
    debugK(k) { setNightLight({ k }); },   // (tools/perf/night_variants.mjs: the light map off and on, in one page)
    /** in the warm-up's compile (src/main.js warmShaders): built before play, not on the first frame after dark */
    warm(on) { for (const l of layers) l.mesh.visible = on ? true : lastLit > 0.02; },
    dispose() {
      for (const l of layers) { scene.remove(l.mesh); l.mesh.geometry.dispose(); l.mesh.material.dispose(); }
      dead = true;
      Sg.tex.dispose(); freeMaps(); blank.dispose(); prof.dispose();
      setNightLight({ map: null, k: 0 });
    },
  };
}
// (a lamp the river can see: within ~60 m of the water)
function nearWater(W, x, z) {
  for (const [dx, dz] of [[60, 0], [-60, 0], [0, 60], [0, -60], [0, 0]]) if (W.surfaceAt(x + dx, z + dz) === 1) return true;
  return false;
}
