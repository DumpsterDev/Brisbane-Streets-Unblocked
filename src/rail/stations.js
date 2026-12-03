// The city trains' stations at run time (stage 1, 2026-11-01; the contract is src/rail/README.md section 7 B): the
// platforms you walk on, their looks (the research's STATIONS.md and the photos in trains_research/work/reference.md),
// the departure screens and the points where the real ways in meet the platforms - no re-bake,
// nothing in the city's fingerprinted files.
//
//   const sts = createStations({ scene, W, world, net, svc, scope, phone, lite, hour, night })
//   sts.update(dt, events, px, pz)  once per simulateStep, after svc.step (events: its reused list)
//   sts.warm(renderer, scene, camera) the stations' program built ahead (compileAsync: no hitch when the first one shows)
//   sts.boardText('roma_street')    the departures as the boards show them: ['10:42  Beenleigh  P4  3 min', ...]
//   sts.accessPoints('south_bank')  [{ id, x, z, y, kind, to, platform?, name?, primary? }]: the platform ends of the real
//                                   stairs / lifts / escalators (kind 'stairs' | 'lift' | 'escalator', to: the street exit
//                                   they lead to) and the street exits (kind 'exit', to: a platform point). Where the
//                                   real way in is underground or through a building (Roma St's subway, Central, South
//                                   Brisbane's building, the island subways) src/rail/ride.js fades between the two.
//   sts.stats, sts.roots(), sts.dispose()
//
// Per station an areaSystem (inR 350 / outR 500, budgetMB 3) makes, when you come near:
// - ONE mesh (one material: vertex colours over the station's canvas), so a station is 1 draw call: the decks (paving,
//   the white coping and the yellow tactile strip, the walls down to the street), the canopies, columns, lights, benches,
//   bins, help points, railings, fences, the pavilion, the hung signs and the departure screens. The canvas (ATLAS) holds
//   the screens, the lamp texels, the name board, the platform tabs and the way-out sign; the material lights its rows by
//   their band (the screens always, the lamps and the floors under the roofs at night, the soffits a little always:
//   GLOW, from night()) - no light objects, no second draw;
// - the floors: W.setFloors('rail:<key>', decks) - only the decks within 150 m of you, at most 30 (W.groundY scans every
//   floor on every query; Roma Street has 44), refreshed as you walk; removed with W.setFloors(key, []) on release;
// - the colliders: each deck a solid under its top (nobody walks into a platform from the street or the track), and on
//   the raised stations (South Brisbane, South Bank: 6.77 m) a waist-high barrier round the open edges so nobody walks
//   off a platform into the street below;
// The people are src/rail/stationflow.js's.
// The looks (the photos): Roma Street's maroon barrel canopies on a central column row (the baked flat roofs under them
// boxed in: our soffit under theirs, our roof over it, a fascia round their edge - the bake is never edited), the grey
// corrugated soffit with its ochre purlins and the lime globe lights, the maroon benches and the terracotta paving with
// its darker bands, white globe lamp posts where the roof stops; South Brisbane's 1891 Platform 1 awning (the bull-nosed
// roof, cream columns and lace brackets, the white trusses, heritage timber benches, the white picket fences at the ends)
// and the island's white butterfly canopy on lattice columns, its green LED next-train signs and the sepia mural wall;
// South Bank's dark Platform 1 with the low gable canopy over its middle, the white tubular railings, the island's grey
// canopy and the black steel and glass north pavilion with its name beam. The signs copy the real system's layout and
// colours only: the charcoal name board (white bold italic name, the coloured line rings, the red strip with the parody
// operator's name and the orange end tab), the orange platform tabs, the charcoal way-out signs and the 2014-style
// platform screens (black, the clock in yellow-green, the next train, its stopping pattern on its line's colour, then the
// one after). No real operator or ticket mark anywhere.
import * as THREE from '../../vendor/three/three.module.js';
import { areaSystem } from '../areas.js';
import { nearestTrack } from './net.js';
import * as TM from './trackmesh.js';
import { toBufferGeometry } from './corridor.js';
import { TT } from './timetable.js';
import { createCityBlock } from '../greyblock.js';
import { stopsAfter as routeStopsAfter } from './routes.js';
import { STATION_MODELS } from './stationdata.js';

export const STATION_R = Object.freeze({ inR: 350, outR: 500 });
export const FLOOR_R = 150, MAX_FLOORS = 30;
const CW = 512, CH = 640;
// the station canvas: rows 0..288 the screens (lit day and night: four 256 x 144 slots, the departure screens first, a
// spare slot holds the LED signs), 288..296 the lamp texels and 296..304 the floor texel (lit at night), 304..320 the
// soffit texel (a little lit always), the rest unlit: the name board, the white texel, the platform tabs, the way-out
// sign and the pavilion's name; 512..640 the island mural (South Brisbane)
export const ATLAS = Object.freeze({
  slot: { w: 256, h: 144, n: 4 },
  lamp: 288, floor: 296, soft: 304, unlit: 320,
  name: { x: 0, y: 320, w: 448, h: 96 },
  tab: { y: 416, w: 64, h: 40 },
  way: { x: 0, y: 456, w: 256, h: 48 },
  pav: { x: 256, y: 456, w: 256, h: 48 },
  led: { w: 256, h: 40 },
  mural: { x: 0, y: 512, w: 384, h: 128 },
});
// Roma Street's barrel vaults seen from below (2026-11-02). The baked flat canopy (its slab 4.55-5.0 m) sits inside each
// barrel and can't be edited, so our vault (eave 4.5 m, crown 6.12 m) is above its underside. While the camera is under
// an island (below `plane`, over its decks or its tracks: the mesh's onBeforeRender picks the island, uVault.y), the
// station's vertex shader moves that island's vertices above the plane along their view rays onto the plane (+ eps of
// their true depth beyond it, so they keep their own order): they draw over the baked slab exactly where they would show,
// and anything nearer (a train, a person, a column under the plane) still hides them. The flat soffit we box the slab in
// with (and its purlins: "kind A") is sent behind every vault part (as if at aH), so it shows only where no vault is. The
// island's vertices carry the island in their uv's fraction of a texel (code / 20 of a pixel: 1 + 2 g kind A, 2 + 2 g the
// rest); elsewhere, and from anywhere else, nothing moves (the flat soffit as before). No extra draw, no per-frame work
// but one test of the camera against the islands.
export const VAULT = Object.freeze({ plane: 4.42, eps: 0.03, aH: 7.5, eave: 4.5, crown: 6.12, view: 3.6, flag: 1.2, maxGroups: 9 });
const slotXY = i => [(i % 2) * ATLAS.slot.w, Math.floor(i / 2) * ATLAS.slot.h];
const uvAt = (px, py) => [px / CW, 1 - py / CH];
const uvRect = (x, y, w, h) => [uvAt(x, y + h), uvAt(x + w, y + h), uvAt(x + w, y), uvAt(x, y)];   // (bl, br, tr, tl)
// the texels the solid parts use (their centres)
const TXL = Object.freeze({ white: uvAt(480, 368), warm: uvAt(8, 292), lime: uvAt(24, 292), cool: uvAt(40, 292), floor: uvAt(256, 300), soft: uvAt(256, 312) });
/** a texel marked as the flat soffit's (kind A of VAULT: a 0.95 px fraction, made an island's code at the end) */
const markA = t => [t[0] + 0.95 / CW, t[1]];
/** ... and as a vault part (kind B: the vault, what hangs in it, what stands up into it, the fascia round it) */
const markB = t => [t[0] + 0.9 / CW, t[1]];
// the glow per band (shared by every station's material; update() sets them from night())
export const GLOW = Object.freeze({ uScreen: { value: 0.85 }, uLamp: { value: 0 }, uFloor: { value: 0 }, uSoft: { value: 0.3 } });
export function glowFor(night, out = GLOW) {
  const n = Math.max(0, Math.min(1, night || 0));
  out.uScreen.value = 0.85; out.uLamp.value = 1.6 * n; out.uFloor.value = 0.34 * n; out.uSoft.value = 0.3 + 0.15 * n;
  return out;
}
const c = TM.COL, hex = h => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
export const LOOKS = Object.freeze({
  // (a modelled station, tools/stations: its looks are the Blender model's; here only its floors' solids and the live screens)
  central: { modelled: true, canopy: 'none', pave: hex(0x8e8c85), roofTop: 6.6 },
  roma_street: { modelled: true, canopy: 'none', pave: hex(0xa96a52), roofTop: 4.6 },
  south_brisbane: { modelled: true, canopy: 'none', pave: hex(0xa9a7a2), roofTop: 10.0 },
  south_bank: { modelled: true, canopy: 'none', pave: hex(0x5d6063), roofTop: 10.5, nightFloor: true },
});
// The light on a modelled station's open floor at night: its dark paving under the night sky read near black, where the real South Bank's platforms are pale under their lamps (the Commons photo "South Bank platforms 2-3 level night"). The model's own light
// is for its rooms; this is one additive mesh over the decks, brighter under the lamps along the platform, shown only at night: a static thing, the same on every screen, one draw at this station at night. ESTIMATED: the lamps' spacing and strength
export const NIGHT_FLOOR = Object.freeze({ cell: 2, across: 1, spacing: 14, low: 0.55, strength: 0.13, lift: 0.015, tint: [1, 0.97, 0.9], fill: 1.4 });
/** -> { positions, colors, indices } | null over the decks of a station, leaving out its stairwells. (A deck stops 1.6 m from its own track; an island's two decks can leave a strip down the middle between them: each is taken on to `fill` m on its far side, where no other deck is) */
export function nightFloorGeometry(st, net = null) {
  const N = NIGHT_FLOOR, pos = [], col = [], idx = [], sloped = (STATION_MODELS[st.key]?.levels || []).filter(l => l[6] !== l[7]);
  const inWell = (x, z) => { for (const l of sloped) { const dx = x - l[0], dz = z - l[1], u = dx * l[2] + dz * l[3], v = dz * l[2] - dx * l[3]; if (Math.abs(u) < l[4] + 0.2 && Math.abs(v) < l[5] + 0.2) return true; } return false; };
  const put = (D, u, v, y, b) => { const [x, z] = deckPt(D, u, v); pos.push(x, y, z); col.push(N.tint[0] * b, N.tint[1] * b, N.tint[2] * b); };
  const seen = [], all = st.platforms.flatMap(P => P.decks || []);
  const _n = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false };
  for (const P of st.platforms) for (const D of P.decks || []) {
    if (seen.some(O => Math.hypot(O.cx - D.cx, O.cz - D.cz) < 0.01)) continue;
    seen.push(D);
    // its far side (away from its track): the strip beyond it as far as halfway to the next deck across (at most fill), worked out along it, a hair short of the middle: a joint in the paving, never a bright line where the two meet
    let sg = 0;
    const T = net?.track?.(P.track) || net?.extras?.find?.(E => E.id === P.track) || null;
    if (T) { const [ax, az] = deckPt(D, 0, D.hv), [bx, bz] = deckPt(D, 0, -D.hv), da = nearestTrack(net, ax, az, 30, _n, { track: T }), dA = da ? Math.abs(da.d) : 9, db = nearestTrack(net, bx, bz, 30, _n, { track: T }), dB = db ? Math.abs(db.d) : 9; sg = dA > dB ? 1 : -1; }
    const reach = u => { if (!sg) return 0; for (let w = 0.05; w <= 2 * N.fill; w += 0.05) { const [px, pz] = deckPt(D, u, sg * (D.hv + w)); if (all.some(O => O !== D && inDeck(O, px, pz))) return Math.max(0, w / 2 - 0.05); } return N.fill; };
    const y = P.y + N.lift, nu = Math.max(1, Math.round(2 * D.hu / N.cell));
    const glow = u => { const [x, z] = deckPt(D, u, 0), s = (x + z) / N.spacing, c = Math.cos(Math.PI * s); return N.low + (1 - N.low) * c * c; };
    for (let i = 0; i < nu; i++) {
      const u0 = -D.hu + 2 * D.hu * i / nu, u1 = -D.hu + 2 * D.hu * (i + 1) / nu, e0 = reach(u0), e1 = reach(u1);
      const nv = Math.max(1, Math.round((2 * D.hv + Math.max(e0, e1)) / N.across));
      for (let j = 0; j < nv; j++) {
        // (across from the track side to the far side, the far side's edge where this column's strip ends)
        const f0 = j / nv, f1 = (j + 1) / nv, lo0 = sg >= 0 ? -D.hv : -D.hv - e0, hi0 = sg >= 0 ? D.hv + e0 : D.hv, lo1 = sg >= 0 ? -D.hv : -D.hv - e1, hi1 = sg >= 0 ? D.hv + e1 : D.hv;
        const a0 = lo0 + (hi0 - lo0) * f0, b0 = lo0 + (hi0 - lo0) * f1, a1 = lo1 + (hi1 - lo1) * f0, b1 = lo1 + (hi1 - lo1) * f1, [cx, cz] = deckPt(D, (u0 + u1) / 2, (a0 + b1) / 2);
        if (inWell(cx, cz)) continue;
        const n = pos.length / 3;
        put(D, u0, a0, y, glow(u0)); put(D, u1, a1, y, glow(u1)); put(D, u1, b1, y, glow(u1)); put(D, u0, b0, y, glow(u0));
        idx.push(n, n + 2, n + 1, n, n + 3, n + 2);
      }
    }
  }
  return pos.length ? { positions: pos, colors: col, indices: idx } : null;
}
const DARK = hex(0x18191b), BIN = hex(0x2f3a33), STEEL = hex(0xb9bcbe), HELP = hex(0x1f5fbf), POLE = hex(0x5b646c);

// ---------------------------------------------------------------------------------------------- the stopping patterns
// What the screens list under the next train: src/rail/routes.js, baked from the same snapshot as the times
// the line colours of the network map (by where the train goes; the through-routed pairs share one)
const LINE_COLOUR = { Beenleigh: '#d7262e', 'Ferny Grove': '#d7262e', 'Boggo Road': '#d7262e', 'Varsity Lakes': '#c9961a', Helensvale: '#c9961a', 'Domestic Airport': '#c9961a', Doomben: '#c9961a', Cleveland: '#1d4f9c', Lota: '#1d4f9c', 'Cannon Hill': '#1d4f9c',
  Shorncliffe: '#1d4f9c', Northgate: '#1d4f9c', Ipswich: '#2b8f45', Rosewood: '#2b8f45', Caboolture: '#2b8f45', Nambour: '#2b8f45', 'Springfield Central': '#3a8fcc', 'Kippa-Ring': '#3a8fcc' };
export const lineColour = to => LINE_COLOUR[to] || '#6d6f73';
const inkOn = hex => { const v = parseInt(hex.slice(1), 16), L = 0.2126 * (v >> 16 & 255) + 0.7152 * (v >> 8 & 255) + 0.0722 * (v & 255); return L > 140 ? '#14110a' : '#ffffff'; };
const STATION_NAME = { roma_street: 'Roma Street', central: 'Central', south_brisbane: 'South Brisbane', south_bank: 'South Bank', fortitude_valley: 'Fortitude Valley' };
/** the stations a train calls at after `stationKey` (at most `max`: the first ones, '...', the last) */
export function stopsAfter(T, to, stationKey, max = 12) {
  let rest = routeStopsAfter(T, to, STATION_NAME[stationKey] || '');
  const end = rest.indexOf(to); if (end >= 0) rest = rest.slice(0, end + 1);
  if (!rest.length) return [to];
  return rest.length > max ? [...rest.slice(0, max - 2), '...', rest[rest.length - 1]] : rest;
}

// ---------------------------------------------------------------------------------------------- pure helpers
/** the v sign (v axis = (-uz, ux)) of the track side of each deck of a face */
export function trackSides(net, face) {
  const T = net.track(face.track), q = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false };
  return (face.decks || []).map(D => {
    const hit = T && nearestTrack(net, D.cx, D.cz, 40, q, { track: T });
    if (!hit) return 1;
    return ((q.x - D.cx) * -D.uz + (q.z - D.cz) * D.ux) >= 0 ? 1 : -1;
  });
}
/** two platforms of one island: who waits on it gets on either's train, and the stairs are the same */
const sameIsland = (st, a, b) => a === b || !!st.islands?.some(I => I.includes(a) && I.includes(b));
const inDeck = (D, x, z, pad = 0) => { const dx = x - D.cx, dz = z - D.cz, u = dx * D.ux + dz * D.uz, v = dz * D.ux - dx * D.uz; return Math.abs(u) <= D.hu + pad && Math.abs(v) <= D.hv + pad; };
const deckDist = (D, x, z) => { const dx = x - D.cx, dz = z - D.cz, u = dx * D.ux + dz * D.uz, v = dz * D.ux - dx * D.uz; return Math.hypot(Math.max(0, Math.abs(u) - D.hu), Math.max(0, Math.abs(v) - D.hv)); };
const deckPt = (D, u, v) => [D.cx + D.ux * u - D.uz * v, D.cz + D.uz * u + D.ux * v];
/** the station's access points (README section 7 B): the platform tops of the real stairs / lifts / escalators, snapped
 *  onto their deck, and the street ends of its exits */
export function accessPointsOf(st) {
  if (!st) return [];
  const pts = [], faces = st.platforms.filter(p => p.decks && p.decks.length);
  // (face: out of the station - from the real entrance to the footpath point it was moved onto - for the sign and for
  //  you, coming out of it)
  const faceOf = e => { const dx = (e.street?.x ?? e.x) - e.x, dz = (e.street?.z ?? e.z) - e.z; return Math.hypot(dx, dz) > 0.25 ? Math.atan2(dx, dz) : null; };
  const exits = (st.exits || []).map((e, i) => ({ id: `${st.key}:e${i}`, x: e.street?.x ?? e.x, z: e.street?.z ?? e.z, y: e.street?.y ?? TM.GROUND, kind: 'exit', name: e.name || '', primary: !!e.primary, exitKind: e.kind, to: null, face: faceOf(e) }));
  const main = exits.find(e => e.primary) || exits.find(e => e.exitKind === 'main') || null;
  (st.access || []).forEach((a, i) => {
    const fs = faces.filter(f => a.platforms.includes(f.ref));
    let best = null, bd = Infinity;
    for (const f of fs) for (const D of f.decks) { const d = deckDist(D, a.top.x, a.top.z); if (d < bd) { bd = d; best = { f, D }; } }
    if (!best || bd > 25) return;
    let { x, z } = a.top; const D = best.D;
    if (!inDeck(D, x, z)) {                      // (onto the deck, 0.5 m in from its edge)
      const dx = x - D.cx, dz = z - D.cz, u = Math.max(-D.hu + 0.5, Math.min(D.hu - 0.5, dx * D.ux + dz * D.uz)), v = Math.max(-D.hv + 0.5, Math.min(D.hv - 0.5, dz * D.ux - dx * D.uz));
      [x, z] = deckPt(D, u, v);
    }
    let to = main;
    if (!to && exits.length) { let ed = Infinity; for (const e of exits) { const d = Math.hypot(e.x - a.top.x, e.z - a.top.z); if (d < ed) { ed = d; to = e; } } }
    pts.push({ id: `${st.key}:a${i}`, x, z, y: D.y0, kind: a.kind, platform: best.f.ref, to: to ? to.id : null });
  });
  for (const e of exits) {
    let to = null, td = Infinity;
    for (const p of pts) { const d = Math.hypot(p.x - e.x, p.z - e.z); if (d < td) { td = d; to = p; } }
    e.to = to ? to.id : null;
    const { exitKind, ...rest } = e; pts.push(rest);
  }
  return pts;
}
const hhmm = h => { const m = Math.floor((((h % 24) + 24) % 24) * 60 + 1e-6); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
// (the minutes to a departure on the game's clock, as the screens' times are: a sim second is TT.clockRate h of it -
//  "13:50 ... 28 min" with the clock at 13:22, never "13:50 ... 3 min"; "now" while it stands at the platform)
const gameMins = s => s * TT.clockRate * 60;
const minsText = (s, here = false) => { const m = gameMins(s); return here || m < 1 ? 'now' : m <= 60 ? `${Math.ceil(m)} min` : ''; };   // (past the hour: the time alone, as the real screens)

// ---------------------------------------------------------------------------------------------- the canvas
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') { try { return new OffscreenCanvas(w, h); } catch { /* fall through */ } }
  if (typeof document !== 'undefined' && document.createElement) { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; return cv; }
  return null;
}
const FONT = 'Arial, Helvetica, sans-serif';
function fitText(g, text, x, y, maxW, px, weight = 'bold', style = '') {
  let f = px; const set = () => { g.font = `${style ? style + ' ' : ''}${weight} ${f}px ${FONT}`; };
  set(); while (f > 7 && g.measureText(text).width > maxW) { f -= 1; set(); }
  g.fillText(text, x, y);
  return g.measureText(text).width;
}
/** the fixed parts of a station's canvas: the white ground, the lamp texels, the name board, the tabs, the signs */
function paintStatic(g, st, built) {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, CW, CH);
  g.fillStyle = '#000000'; g.fillRect(0, 0, CW, ATLAS.lamp);
  // the lamps (8 rows): warm white, lime (Roma St's globes), cool white (the tubes)
  for (const [x, col] of [[0, '#fff0c8'], [16, '#d7f45e'], [32, '#eef5ff'], [48, '#ff3b30']]) { g.fillStyle = col; g.fillRect(x, ATLAS.lamp, 16, 8); }
  g.textBaseline = 'middle';
  // the name board: charcoal, the line rings, the name in white bold italic; the red strip, the operator, the orange tab
  { const { x, y, w, h } = ATLAS.name, top = 70;
    g.fillStyle = '#2a2c2f'; g.fillRect(x, y, w, top);
    ['#2b8f45', '#3a8fcc', '#7a4fa0', '#1d4f9c', '#c9961a', '#d7262e'].forEach((cc, i) => {
      g.beginPath(); g.arc(x + 17 + (i % 3) * 17, y + 24 + Math.floor(i / 3) * 19, 6.4, 0, Math.PI * 2); g.lineWidth = 2.8; g.strokeStyle = cc; g.stroke();
    });
    g.fillStyle = '#ffffff'; g.textAlign = 'left';
    fitText(g, st.name, x + 72, y + top / 2 + 2, w - 84, 44, 'bold', 'italic');
    g.fillStyle = '#c4122f'; g.fillRect(x, y + top, w, h - top);
    g.fillStyle = '#f08a12'; g.fillRect(x + w - 64, y + top, 64, h - top);
    g.fillStyle = '#ffffff'; g.textAlign = 'right';
    const tw = fitText(g, 'Bananaland Rail', x + w - 74, y + top + (h - top) / 2 + 1, 190, 15, 'bold', 'italic');
    g.beginPath(); g.arc(x + w - 74 - tw - 13, y + top + 3, 9, 0.2 * Math.PI, 0.8 * Math.PI); g.lineWidth = 3.4; g.strokeStyle = '#ffd21f'; g.stroke();   // (the banana)
  }
  // the platform tabs: orange, "Platform" over the number
  for (const [f, t] of built.tabOf) {
    g.fillStyle = '#ee7a1a'; g.fillRect(t.x, t.y, ATLAS.tab.w, ATLAS.tab.h);
    g.fillStyle = '#ffffff'; g.textAlign = 'center';
    fitText(g, 'Platform', t.x + 32, t.y + 8, 58, 9, 'normal');
    fitText(g, f.ref, t.x + 32, t.y + 26, 58, 24);
  }
  // the way-out sign: charcoal, the arrow, "Way out", the stairs and the lift
  { const { x, y, w, h } = ATLAS.way;
    g.fillStyle = '#2a2c2f'; g.fillRect(x, y, w, h);
    g.fillStyle = '#ffffff'; g.strokeStyle = '#ffffff'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(x + 18, y + 36); g.lineTo(x + 18, y + 13); g.stroke();
    g.beginPath(); g.moveTo(x + 9, y + 21); g.lineTo(x + 18, y + 11); g.lineTo(x + 27, y + 21); g.stroke();
    g.textAlign = 'left'; fitText(g, 'Way out', x + 36, y + 25, 110, 22);
    g.lineWidth = 2.4; g.beginPath(); g.moveTo(x + 160, y + 37); for (let k = 0; k < 4; k++) { g.lineTo(x + 160 + k * 7, y + 37 - (k + 1) * 6); g.lineTo(x + 167 + k * 7, y + 37 - (k + 1) * 6); } g.stroke();
    g.strokeRect(x + 200, y + 9, 22, 30); g.beginPath(); g.moveTo(x + 205, y + 20); g.lineTo(x + 211, y + 13); g.lineTo(x + 217, y + 20); g.moveTo(x + 205, y + 28); g.lineTo(x + 211, y + 35); g.lineTo(x + 217, y + 28); g.stroke();
    g.fillStyle = '#1f5fbf'; g.fillRect(x + 228, y + 9, 22, 30); g.fillStyle = '#ffffff'; g.textAlign = 'center'; fitText(g, '♿', x + 239, y + 25, 20, 20, 'normal');
  }
  // the pavilion's name (South Bank's north entrance beam)
  { const { x, y, w, h } = ATLAS.pav;
    g.fillStyle = '#222426'; g.fillRect(x, y, w, h); g.fillStyle = '#ffffff'; g.textAlign = 'center';
    fitText(g, `${st.name} Station`, x + w / 2, y + h / 2 + 1, w - 20, 24);
  }
  if ((LOOKS[st.key] || {}).mural) paintMural(g);
}
/** South Brisbane's island feature wall: an old sepia photograph of the station (ours: drawn here, shapes only) */
function paintMural(g) {
  const { x, y, w, h } = ATLAS.mural;
  let sd = 11; const R = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  const sky = g.createLinearGradient(0, y, 0, y + h); sky.addColorStop(0, '#e2d2b0'); sky.addColorStop(0.6, '#cdb68e'); sky.addColorStop(1, '#a88e66');
  g.fillStyle = sky; g.fillRect(x, y, w, h);
  g.fillStyle = '#b79f78'; g.beginPath(); g.moveTo(x, y + 58); for (let i = 0; i <= 12; i++) g.lineTo(x + i * w / 12, y + 52 + Math.sin(i * 1.7) * 5); g.lineTo(x + w, y + 70); g.lineTo(x, y + 70); g.fill();
  // the station: a long two-storey building, the hipped roof, the chimneys, the pediment, the arched windows
  g.fillStyle = '#8a6d4c'; g.fillRect(x + 30, y + 54, 250, 46);
  g.fillStyle = '#5e4630'; g.beginPath(); g.moveTo(x + 22, y + 56); g.lineTo(x + 48, y + 38); g.lineTo(x + 262, y + 38); g.lineTo(x + 288, y + 56); g.fill();
  g.fillStyle = '#9b7e5a'; g.beginPath(); g.moveTo(x + 135, y + 54); g.lineTo(x + 155, y + 34); g.lineTo(x + 175, y + 54); g.fill();
  for (const cx of [70, 120, 200, 245]) { g.fillStyle = '#4e3a28'; g.fillRect(x + cx, y + 26, 7, 14); }
  g.fillStyle = '#3f2f20';
  for (let i = 0; i < 14; i++) { const wx = x + 40 + i * 17.5; if (Math.abs(wx - (x + 155)) < 10) continue; g.beginPath(); g.moveTo(wx, y + 72); g.lineTo(wx, y + 64); g.arc(wx + 4, y + 64, 4, Math.PI, 0); g.lineTo(wx + 8, y + 72); g.fill(); g.fillRect(wx, y + 82, 8, 11); }
  g.fillStyle = '#d6c39c'; g.fillRect(x + 30, y + 76, 250, 2);
  // the awning along the platform, its posts; the platform and the rails
  g.fillStyle = '#6d553b'; g.fillRect(x + 26, y + 92, 262, 4);
  for (let i = 0; i < 14; i++) g.fillRect(x + 32 + i * 18.5, y + 96, 2, 9);
  g.fillStyle = '#c3ad86'; g.fillRect(x, y + 104, w, 7);
  g.fillStyle = '#6e5940'; g.fillRect(x, y + 111, w, 17);
  g.fillStyle = '#4a3a29'; for (const ry of [115, 121]) g.fillRect(x, y + ry, w, 1.5);
  // a steam engine at the platform
  g.fillStyle = '#2f241a'; g.fillRect(x + 292, y + 88, 62, 16); g.fillRect(x + 336, y + 74, 20, 30); g.fillRect(x + 296, y + 76, 7, 13);
  for (const wx of [302, 318, 334, 348]) { g.beginPath(); g.arc(x + wx, y + 107, 6, 0, Math.PI * 2); g.fill(); }
  // people on the platform
  g.fillStyle = '#2c2218'; for (let i = 0; i < 16; i++) { const px = x + 40 + R() * 240, ph = 9 + R() * 4; g.fillRect(px, y + 104 - ph, 3, ph); g.beginPath(); g.arc(px + 1.5, y + 103 - ph, 1.8, 0, Math.PI * 2); g.fill(); }
  // grain, the vignette and the white photo border, the year
  for (let i = 0; i < 2600; i++) { const v = R(); g.fillStyle = v > 0.5 ? 'rgba(255,245,220,0.10)' : 'rgba(40,28,15,0.10)'; g.fillRect(x + R() * w, y + R() * h, 1, 1); }
  const vg = g.createRadialGradient(x + w / 2, y + h / 2, h * 0.4, x + w / 2, y + h / 2, w * 0.62); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(60,40,20,0.5)');
  g.fillStyle = vg; g.fillRect(x, y, w, h);
  g.strokeStyle = '#efe6d2'; g.lineWidth = 4; g.strokeRect(x + 2, y + 2, w - 4, h - 4);
  g.fillStyle = '#efe6d2'; g.textAlign = 'right'; g.textBaseline = 'alphabetic'; fitText(g, '1891', x + w - 10, y + h - 9, 40, 11, 'normal', 'italic');
  g.restore();
}
/** one departure screen (256 x 144): the clock, the platform, the next train and its stopping pattern on its line's
 *  colour, the one after it */
function paintBoard(g, bd, refs, clock, lines, stationKey) {
  if (refs.length > 1) return paintIsland(g, bd, refs, clock, lines, stationKey);
  const ref = refs[0], list = lines.filter(l => l.platform === ref).slice(0, 2);
  const { x, y, w, h } = bd;
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.fillStyle = '#000000'; g.fillRect(x, y, w, h);
  g.textBaseline = 'middle';
  g.fillStyle = '#c6e84a'; g.textAlign = 'left'; fitText(g, clock, x + 6, y + 10, 50, 12);
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; fitText(g, `Platform ${ref}`, x + w / 2, y + 10, 110, 12);
  g.textAlign = 'right'; fitText(g, 'Departs', x + w - 6, y + 10, 64, 11);
  const n = list[0];
  if (!n) {
    g.fillStyle = '#d9dde2'; g.textAlign = 'center';
    fitText(g, 'No trains from this platform', x + w / 2, y + 66, w - 20, 13, 'normal');
    fitText(g, 'Check the timetable', x + w / 2, y + 86, w - 20, 11, 'normal');
  } else {
    g.fillStyle = '#ffffff'; g.textAlign = 'left'; fitText(g, `${hhmm(n.hour)} to ${n.to}`, x + 6, y + 29, 186, 14);
    g.textAlign = 'right'; fitText(g, minsText(n.in, n.here), x + w - 6, y + 29, 58, 14);
    g.fillRect(x + 4, y + 39, w - 8, 1);
    g.fillStyle = lineColour(n.to); g.fillRect(x + 4, y + 43, w - 8, 82);
    const stops = stopsAfter(n.track, n.to, stationKey, 12);
    g.fillStyle = inkOn(lineColour(n.to)); g.textAlign = 'left';   // (dark ink on a light line colour - the gold Gold Coast band - white on the rest)
    stops.forEach((name, k) => { fitText(g, name, x + 12 + (k >= 6 ? 122 : 0), y + 51 + (k % 6) * 13.2, 112, 12); });
    const t = list[1];
    g.fillStyle = '#d9dde2';
    if (t) { fitText(g, `Then ${hhmm(t.hour)} ${t.to}`, x + 6, y + 135, 184, 11, 'normal'); g.textAlign = 'right'; fitText(g, minsText(t.in, t.here), x + w - 6, y + 135, 56, 11, 'normal'); }
    else fitText(g, 'Please stand behind the yellow line', x + 6, y + 135, w - 12, 10, 'normal');
  }
  g.restore();
}
/** one screen for an island's two platforms (the same 256 x 144 slot, so a station's texture stays its size): each one's next train and where it goes */
function paintIsland(g, bd, refs, clock, lines, stationKey) {
  const { x, y, w, h } = bd;
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.fillStyle = '#000000'; g.fillRect(x, y, w, h);
  g.textBaseline = 'middle';
  g.fillStyle = '#c6e84a'; g.textAlign = 'left'; fitText(g, clock, x + 6, y + 9, 50, 11);
  g.fillStyle = '#ffffff'; g.textAlign = 'right'; fitText(g, 'Departs', x + w - 6, y + 9, 64, 10);
  refs.forEach((ref, k) => {
    const n = lines.find(l => l.platform === ref), oy = y + 18 + k * 63;
    g.fillStyle = '#ffffff'; g.textAlign = 'left'; g.fillRect(x + 4, oy, w - 8, 1);
    fitText(g, `Platform ${ref}`, x + 6, oy + 9, 74, 11);
    if (!n) { g.fillStyle = '#d9dde2'; fitText(g, 'No trains from this platform', x + 84, oy + 9, w - 90, 10, 'normal'); return; }
    fitText(g, `${hhmm(n.hour)} to ${n.to}`, x + 84, oy + 9, 118, 11);
    g.textAlign = 'right'; fitText(g, minsText(n.in, n.here), x + w - 6, oy + 9, 46, 11);
    g.fillStyle = lineColour(n.to); g.fillRect(x + 4, oy + 17, w - 8, 41);
    const stops = stopsAfter(n.track, n.to, stationKey, 6);
    g.fillStyle = inkOn(lineColour(n.to)); g.textAlign = 'left';
    stops.forEach((name, q) => fitText(g, name, x + 10 + (q >= 3 ? 122 : 0), oy + 24 + (q % 3) * 13, 112, 11));
  });
  g.restore();
}
/** a green LED next-train sign (256 x 40): the dot matrix */
function paintLed(g, L, ref, n) {
  const { x, y, w, h } = L;
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.fillStyle = '#050605'; g.fillRect(x, y, w, h);
  g.fillStyle = '#4dff63'; g.textBaseline = 'middle';
  if (n) { g.textAlign = 'left'; fitText(g, `${hhmm(n.hour)} ${n.to}`, x + 6, y + h / 2 + 1, 176, 19); g.textAlign = 'right'; fitText(g, minsText(n.in, n.here), x + w - 6, y + h / 2 + 1, 64, 19); }
  else { g.textAlign = 'center'; fitText(g, `Platform ${ref}`, x + w / 2, y + h / 2 + 1, w - 12, 19); }
  g.fillStyle = 'rgba(0,0,0,0.55)';
  for (let i = 0; i < w; i += 3) g.fillRect(x + i + 2, y, 1, h);
  for (let j = 0; j < h; j += 3) g.fillRect(x, y + j + 2, w, 1);
  g.restore();
}

// ---------------------------------------------------------------------------------------------- the station
const inRing = (r, x, z) => { let k = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) k = !k; } return k; };
/** the baked flat canopies over this station's platforms (src/osm/buildings.js emitCanopy: a slab 4.55-5.0 m with its
 *  ceiling-tile soffit; their roof:parts 5.15-5.6 m): the outlines our canopies box in */
export function canopyRings(W, faces) {
  const out = [];
  for (const b of W?.buildings || []) {
    if (b.kind !== 'roof' || !(b.h <= 6) || (b.minh || 0) > 0.5) continue;
    let r = b.poly?.[0]; if (!r || r.length < 3) continue;
    r = r.map(q => [q[0], q[1]]);
    if (r.length > 3 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop();
    let inn = 0;
    for (const q of r) for (const f of faces) if (f.decks.some(D => deckDist(D, q[0], q[1]) < 1.5)) { inn++; break; }
    if (inn < r.length * 0.6) continue;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity; for (const q of r) { x0 = Math.min(x0, q[0]); z0 = Math.min(z0, q[1]); x1 = Math.max(x1, q[0]); z1 = Math.max(z1, q[1]); }
    out.push({ id: b.id, ring: r, box: [x0, z0, x1, z1] });
  }
  return out;
}

/** a station's geometry in one go (the tests, the tools) */
function buildStation(ctx, st) { const it = buildStationSteps(ctx, st); for (;;) { const r = it.next(); if (r.done) return r.value; } }
/** ... and as steps (a face a step: the game makes Roma Street's ~15k triangles over a few frames, none over its budget) */
function* buildStationSteps(ctx, st) {
  const { net, W } = ctx, look = LOOKS[st.key] || LOOKS.south_bank, small = !!ctx.small;   // (small: phones - the finest details left out)
  const faces = st.platforms.filter(p => p.decks && p.decks.length);
  const raised = faces.some(f => f.railY > 1);
  const B = TM.createBuilder(TXL.white), cols = [];
  const withT = (t, fn) => { const o = B.white; B.white = t; try { fn(); } finally { B.white = o; } };
  const sides = new Map(faces.map(f => [f, trackSides(net, f)]));
  const allDecks = [];
  for (const f of faces) f.decks.forEach((D, k) => allDecks.push({ D, f, sg: sides.get(f)[k] }));
  const coveredByOther = (x, z, self, pad = 0.35) => allDecks.some(o => o.D !== self && inDeck(o.D, x, z, pad));
  const otherFace = (x, z, self) => { for (const o of allDecks) if (o.D !== self && o.f !== self.f && inDeck(o.D, x, z, 0.35)) return o.f; return null; };
  // the canvas regions
  // a screen a platform a train comes to, or one for the two platforms of an island: Roma St and Central have more platforms in use than a station has slots
  const islands = (st.islands || st.platforms.map(p => [p.ref])).map(I => I.filter(r => st.platforms.find(p => p.ref === r)?.served?.length)).filter(I => I.length);
  const boardOf = new Map(); let nBoards = 0;
  islands.slice(0, ATLAS.slot.n).forEach((refs, i) => { const [x, y] = slotXY(i), b = { i, x, y, w: ATLAS.slot.w, h: ATLAS.slot.h, text: '', pos: null, refs }; nBoards++; for (const f of faces) if (refs.includes(f.ref)) boardOf.set(f, b); });
  const spare = []; for (let i = nBoards; i < ATLAS.slot.n; i++) spare.push(slotXY(i));
  const ledOf = new Map();
  const tabOf = new Map(); faces.slice(0, 8).forEach((f, i) => tabOf.set(f, { x: i * 64, y: ATLAS.tab.y }));
  const P = (D, u, v, y) => { const [x, z] = deckPt(D, u, v); return [x, y, z]; };
  const nv = (D, s) => [-D.uz * s, D.ux * s];                      // (the v direction toward side s)
  // a flat sign facing (nx, nz), hw half wide, y0..y1; the picture's uvs (bl, br, tr, tl) as you face it
  const sign = (x, z, nx, nz, hw, y0, y1, uvs) => { const rx = nz, rz = -nx; B.quad([x - rx * hw, y0, z - rz * hw], [x + rx * hw, y0, z + rz * hw], [x + rx * hw, y1, z + rz * hw], [x - rx * hw, y1, z - rz * hw], [nx, 0, nz], c.tex, uvs); };
  // a double-sided hung sign: its dark case (rim `rim`), the picture both ways, the rods up to `top` (or posts to the floor)
  const hung = (x, z, nx, nz, hw, y0, y1, uvs, top, floorY, rim = 0.02, th = 0.07, caseCol = DARK) => {
    const ax = nz, az = -nx;                                       // (along the sign)
    B.box(x, z, ax, az, hw + rim, th / 2, y0 - rim, y1 + rim, caseCol, 'tbflkr');
    sign(x + nx * (th / 2 + 0.004), z + nz * (th / 2 + 0.004), nx, nz, hw, y0, y1, uvs);
    sign(x - nx * (th / 2 + 0.004), z - nz * (th / 2 + 0.004), -nx, -nz, hw, y0, y1, uvs);
    for (const k of [-1, 1]) {
      const rx = x + ax * k * (hw * 0.7), rz = z + az * k * (hw * 0.7);
      if (top !== null && top > y1 + 0.02) withT(markB(B.white), () => B.box(rx, rz, ax, az, 0.012, 0.012, y1 + rim, top, DARK, 'flkr'));
      else if (top === null) B.box(rx, rz, ax, az, 0.035, 0.035, floorY, y0 - rim, POLE, 'flkr');
    }
    if (top === null) for (const k of [-1, 1]) cols.push({ circle: [x + ax * k * (hw * 0.7), z + az * k * (hw * 0.7), 0.08, y1] });
  };
  const bench = (D, u, v, s, y, len = 2.4) => {
    const [x, z] = deckPt(D, u, v), [bx, bz] = deckPt(D, u, v - s * 0.24), hl = len / 2;
    if (look.heritageBench) {                                      // (timber slats on cast-iron ends)
      for (const o of [0, 0.09]) { const [sx, sz] = deckPt(D, u, v - s * o); B.box(sx, sz, D.ux, D.uz, hl, 0.04, y + 0.42, y + 0.46, look.bench, 'tflkr'); }
      for (const h of [0.6, 0.72, 0.84]) B.box(bx, bz, D.ux, D.uz, hl, 0.02, y + h, y + h + 0.07, look.bench, 'tbflkr');
      for (const lu of [-hl + 0.08, hl - 0.08]) { const [lx, lz] = deckPt(D, u + lu, v - s * 0.08); B.box(lx, lz, D.ux, D.uz, 0.03, 0.2, y, y + 0.44, look.benchLeg, 'tflkr'); const [kx, kz] = deckPt(D, u + lu, v - s * 0.22); B.box(kx, kz, D.ux, D.uz, 0.03, 0.03, y + 0.44, y + 0.92, look.benchLeg, 'flkr'); }
    } else {
      B.box(x, z, D.ux, D.uz, hl, 0.22, y + 0.41, y + 0.47, look.bench, 'tflkr');
      B.box(bx, bz, D.ux, D.uz, hl, 0.025, y + 0.5, y + 0.88, look.bench, 'tflkr');
      for (const lu of small ? [-hl + 0.15, hl - 0.15] : [-hl + 0.15, 0, hl - 0.15]) { const [lx, lz] = deckPt(D, u + lu, v); B.box(lx, lz, D.ux, D.uz, 0.025, 0.18, y, y + 0.41, look.benchLeg, 'flkr'); }
    }
    const r = [deckPt(D, u - hl - 0.05, v - s * 0.3), deckPt(D, u + hl + 0.05, v - s * 0.3), deckPt(D, u + hl + 0.05, v + s * 0.25), deckPt(D, u - hl - 0.05, v + s * 0.25)];
    cols.push({ ring: r, h: y + 0.9, y0: y - 0.3 });
  };
  const bin = (D, u, v, y) => { const [x, z] = deckPt(D, u, v); B.box(x, z, D.ux, D.uz, 0.22, 0.22, y, y + 0.88, BIN, 'tflkr'); B.box(x, z, D.ux, D.uz, 0.24, 0.24, y + 0.88, y + 0.95, STEEL, 'tflkr'); cols.push({ circle: [x, z, 0.3, y + 0.95] }); };
  const helpPoint = (D, u, v, s, y) => {
    const [x, z] = deckPt(D, u, v); B.box(x, z, D.ux, D.uz, 0.09, 0.09, y, y + 1.65, STEEL, 'tflkr');
    const [hx, hz] = deckPt(D, u, v + s * 0.095); B.box(hx, hz, D.ux, D.uz, 0.08, 0.01, y + 1.05, y + 1.6, HELP, 'flkr');
    cols.push({ circle: [x, z, 0.15, y + 1.65] });
  };
  // a lamp globe, lit at night by its texel: a smooth-shaded ball (8 x 5) on a desktop - two boxes had read as green
  // cubes under the Roma St canopies - and a squat box on a phone
  const globe = (x, z, ax, az, r, yc, t) => withT(t, () => {
    if (small) { B.box(x, z, ax, az, r * 0.72, r * 0.72, yc - r, yc + r, c.tex, 'tbflkr'); return; }
    const NS = 8, NR = 5, rows = [];
    for (let i = 0; i <= NR; i++) {
      const ph = Math.PI * i / NR, ny = Math.cos(ph), rr = Math.sin(ph), row = [];
      for (let j = 0; j < NS; j++) { const th = 2 * Math.PI * j / NS, nx = Math.cos(th) * rr, nz = Math.sin(th) * rr; row.push(B.vert(x + nx * r, yc + ny * r * 0.92, z + nz * r, nx, ny, nz, B.white[0], B.white[1], c.tex)); }
      rows.push(row);
    }
    for (let i = 0; i < NR; i++) for (let j = 0; j < NS; j++) {
      const ph = Math.PI * (i + 0.5) / NR, th = 2 * Math.PI * (j + 0.5) / NS, hx = Math.cos(th) * Math.sin(ph), hy = Math.cos(ph), hz = Math.sin(th) * Math.sin(ph);
      const a = rows[i][j], b = rows[i][(j + 1) % NS], cc = rows[i + 1][(j + 1) % NS], d = rows[i + 1][j];
      if (i > 0) B.tri(a, b, cc, hx, hy, hz);
      if (i < NR - 1) B.tri(a, cc, d, hx, hy, hz);
    }
  });
  const lampPost = (D, u, v, y) => {                               // (the white globes on a pole)
    const [x, z] = deckPt(D, u, v); B.box(x, z, D.ux, D.uz, 0.05, 0.05, y, y + 3.75, POLE, 'flkr');
    for (const [du, h] of [[0, 3.95], [0.32, 3.55], [-0.32, 3.55]]) { const [gx, gz] = deckPt(D, u + du, v); globe(gx, gz, D.ux, D.uz, 0.17, y + h, TXL.warm); }
    B.beam(...P(D, u - 0.32, v, y + 3.4), ...P(D, u + 0.32, v, y + 3.4), 0.04, 0.04, POLE);
    cols.push({ circle: [x, z, 0.12, y + 4] });
  };
  const lit = new Map(), roofOf = new Map();                      // (face -> its floor lit at night; deck -> its soffit heights)
  const vols = [];                                                // (the roofs as the camera's blocks: { cx, cz, ux, uz, hu, hv, y0, y1 })
  // ---- Roma Street: the baked flat roofs boxed in (our soffit under theirs, a fascia round them, our roof over them)
  const rings = look.canopy === 'barrel' ? canopyRings(W, faces) : [];
  const YS = 4.5, YT = 5.66, YB = 5.72, YC = 6.42;                 // (m: soffit, the boxed top, the barrel's eave and crown)
  const inAny = (x, z, list = rings) => { for (const R of list) if (x >= R.box[0] && x <= R.box[2] && z >= R.box[1] && z <= R.box[3] && inRing(R.ring, x, z)) return true; return false; };
  const ringsNear = D => { const r = Math.hypot(D.hu, D.hv) + 1; return rings.filter(R => D.cx + r >= R.box[0] && D.cx - r <= R.box[2] && D.cz + r >= R.box[1] && D.cz - r <= R.box[3]); };
  // the islands under the vaults (VAULT): the rings and faces that share a roof, one group each
  const groups = [];
  if (rings.length) {
    const par = rings.map((_, i) => i), find = i => (par[i] === i ? i : (par[i] = find(par[i])));
    const faceRings = new Map();
    for (const f of faces) { const rs = new Set(); for (const D of f.decks) for (const R of ringsNear(D)) if (inAny(D.cx, D.cz, [R]) || R.ring.some(q => inDeck(D, q[0], q[1], 1))) rs.add(rings.indexOf(R)); if (rs.size) faceRings.set(f, [...rs]); }
    for (const rs of faceRings.values()) for (const i of rs) par[find(i)] = find(rs[0]);
    const gOf = new Map();
    for (let i = 0; i < rings.length; i++) { const r = find(i); if (!gOf.has(r)) { if (gOf.size >= VAULT.maxGroups) continue; gOf.set(r, groups.length); groups.push({ rings: [], decks: [] }); } groups[gOf.get(r)].rings.push(rings[i]); }
    for (const [f, rs] of faceRings) { const g = gOf.get(find(rs[0])); if (g !== undefined) for (const D of f.decks) groups[g].decks.push(D); }
  }
  const hV = t => VAULT.eave + (VAULT.crown - VAULT.eave) * Math.sin(Math.max(0, Math.min(1, t)) * Math.PI / 2);   // (the vault's height across: 0 the eave, 1 the crown)
  for (const R of rings) {
    const r = R.ring, n = r.length;
    let A = 0; for (let i = 0; i < n; i++) { const j = (i + 1) % n; A += r[i][0] * r[j][1] - r[j][0] * r[i][1]; }
    const tris = THREE.ShapeUtils.triangulateShape(r.map(q => new THREE.Vector2(q[0], q[1])), []);
    const capAt = (y, up, col, t) => { for (const tr of tris) { const ids = tr.map(k => B.vert(r[k][0], y, r[k][1], 0, up, 0, t[0], t[1], col)); B.tri(ids[0], ids[1], ids[2], 0, up, 0); } };
    capAt(YS, -1, look.soffit, markA(TXL.soft));
    capAt(YT, 1, look.otherRoof, TXL.white);
    for (let i = 0; i < n; i++) {
      const a = r[i], b = r[(i + 1) % n], ex = b[0] - a[0], ez = b[1] - a[1];
      const nx = A > 0 ? ez : -ez, nz = A > 0 ? -ex : ex;
      withT(markB(TXL.white), () => B.quad([a[0], YS, a[1]], [b[0], YS, b[1]], [b[0], YT, b[1]], [a[0], YT, a[1]], [nx, 0, nz], look.fascia));
    }
  }
  yield;
  for (const f of faces) {
    yield;
    const sg = sides.get(f), y = f.y;
    if (look.modelled) {                                            // (the model has the look: the solids and the screens' rods are all that's left)
      if (!STATION_MODELS[st.key]?.ownDecks?.includes(f.ref)) for (const cc of TM.platformColliders(f)) cols.push(cc);   // (with a stair well in it the model's own pieces stand instead)
      for (const D of f.decks) roofOf.set(D, look.roofTop ? new Array(9).fill(look.roofTop) : null);
    } else {
    const facePave = look.islandPave && f.ref !== '1' ? look.islandPave : look.pave;
    const faceLit = look.canopy === 'barrel' ? f.decks.some(D => inAny(D.cx, D.cz, ringsNear(D))) : !!f.covered || (look.canopy === 'gable' && f.ref === '1');
    lit.set(f, faceLit);
    TM.platformGeometry(f, { into: B, trackSide: sg, pave: facePave, topUV: faceLit ? TXL.floor : null, lip: hex(0x7d7b76),
      bands: look.band ? { every: 6, width: 0.35, col: look.band } : null, guide: look.guide ? { at: 2.4, width: 0.3, col: look.guide } : null });
    for (const cc of TM.platformColliders(f)) cols.push(cc);
    f.decks.forEach((D, k) => {
      const s = sg[k], e = s * D.hv, far = -s * D.hv;
      const [fx, fz] = deckPt(D, 0, far - s * 0.6), other = otherFace(fx, fz, { f, D }), island = !!other;
      const owner = !island || String(f.ref).localeCompare(String(other.ref), undefined, { numeric: true }) < 0;   // (the island's shared parts: made once)
      const covered = look.canopy === 'barrel' ? look.canopyFaces.includes(f.ref) : f.covered;
      const roofY = [];                                           // (per sample: the soffit's height at the sign line, null: open sky)
      // ---- canopies
      if (look.canopy === 'barrel') {
        const n = Math.max(1, Math.round(2 * D.hu / 4)), us = [], vE = [], near = ringsNear(D);
        for (let q = 0; q <= n; q++) {
          const u = -D.hu + q * 2 * D.hu / n; us.push(u);
          let ve = null;
          if (near.length) {                                     // (where the line across the deck at u enters a roof)
            const ox = D.cx + D.ux * u, oz = D.cz + D.uz * u, vx = -D.uz, vz = D.ux, cand = [e];
            for (const R of near) for (let i = 0, r = R.ring, m = r.length; i < m; i++) {
              const a = r[i], bq = r[(i + 1) % m], ex = bq[0] - a[0], ez = bq[1] - a[1], det = vx * -ez - vz * -ex;
              if (Math.abs(det) < 1e-9) continue;
              const rx = a[0] - ox, rz = a[1] - oz, v = (rx * -ez - rz * -ex) / det, t = (vx * rz - vz * rx) / det;
              if (t >= 0 && t <= 1 && s * v <= D.hv && s * v > -D.hv) cand.push(v);
            }
            cand.sort((p, q) => s * q - s * p);
            for (const v of cand) { const vv = v - s * 0.06; if (inAny(ox + vx * vv, oz + vz * vv, near)) { ve = Math.min(D.hv, Math.max(-D.hv, v)); break; } }
          }
          vE.push(ve);
        }
        for (let q = 0; q < n; q++) {
          if (vE[q] === null || vE[q + 1] === null) continue;
          const prof = t => [YB + (YC - YB) * Math.sin(t * Math.PI / 2), t];
          const ts = [0, 0.3, 0.55, 0.78, 1];
          if (covered) for (let j = 0; j + 1 < ts.length; j++) {
            const v0a = vE[q] + (far - vE[q]) * ts[j], v0b = vE[q + 1] + (far - vE[q + 1]) * ts[j], v1a = vE[q] + (far - vE[q]) * ts[j + 1], v1b = vE[q + 1] + (far - vE[q + 1]) * ts[j + 1];
            B.quad(P(D, us[q], v0a, prof(ts[j])[0]), P(D, us[q + 1], v0b, prof(ts[j])[0]), P(D, us[q + 1], v1b, prof(ts[j + 1])[0]), P(D, us[q], v1a, prof(ts[j + 1])[0]), [0, 1, 0], look.roof);
          }
          // the vault under it (VAULT), its corrugations and its ochre purlins (a segment at a time: they follow it exactly)
          if (covered) {
            const vt = small ? [0, 0.2, 0.42, 0.66, 1] : [0, 0.1, 0.22, 0.36, 0.52, 0.7, 0.86, 1];
            const at = (k, t) => vE[k] + (far - vE[k]) * t;
            withT(markB(TXL.soft), () => {
              for (let j = 0; j + 1 < vt.length; j++) B.quad(P(D, us[q], at(q, vt[j]), hV(vt[j])), P(D, us[q + 1], at(q + 1, vt[j]), hV(vt[j])), P(D, us[q + 1], at(q + 1, vt[j + 1]), hV(vt[j + 1])), P(D, us[q], at(q, vt[j + 1]), hV(vt[j + 1])), [0, -1, 0], look.soffit);
              if (!small) for (let t = 0.05; t < 0.97; t += 0.07) { const h = hV(t) - 0.01, h1 = hV(t + 0.016) - 0.01; B.quad(P(D, us[q], at(q, t), h), P(D, us[q + 1], at(q + 1, t), h), P(D, us[q + 1], at(q + 1, t + 0.016), h1), P(D, us[q], at(q, t + 0.016), h1), [0, -1, 0], look.corrugation); }
            });
            withT(markB(TXL.white), () => { for (const t of [0.14, 0.38, 0.62, 0.86]) B.beam(...P(D, us[q], at(q, t), hV(t) - 0.05), ...P(D, us[q + 1], at(q + 1, t), hV(t) - 0.05), 0.035, 0.05, look.purlin); });
          }
          // the raised bands across the barrel (every 8 m: the segments of the real canopies, lighter)
          if (covered) for (let ub = Math.ceil((us[q] + D.hu) / 8) * 8 - D.hu; ub + 1.4 <= us[q + 1]; ub += 8) {
            const w = (ub - us[q]) / (us[q + 1] - us[q]), w1 = (ub + 1.4 - us[q]) / (us[q + 1] - us[q]), veA = vE[q] + (vE[q + 1] - vE[q]) * w, veB = vE[q] + (vE[q + 1] - vE[q]) * w1;
            for (let j = 0; j + 1 < ts.length; j++) {
              const a0 = veA + (far - veA) * ts[j], a1 = veA + (far - veA) * ts[j + 1], b0 = veB + (far - veB) * ts[j], b1 = veB + (far - veB) * ts[j + 1], h0 = prof(ts[j])[0] + 0.1, h1 = prof(ts[j + 1])[0] + 0.1;
              B.quad(P(D, ub, a0, h0), P(D, ub + 1.4, b0, h0), P(D, ub + 1.4, b1, h1), P(D, ub, a1, h1), [0, 1, 0], look.roofBand);
              if (!small) for (const [uu, v0, v1, dir] of [[ub, a0, a1, -1], [ub + 1.4, b0, b1, 1]]) B.quad(P(D, uu, v0, h0 - 0.1), P(D, uu, v1, h1 - 0.1), P(D, uu, v1, h1), P(D, uu, v0, h0), [D.ux * dir, 0, D.uz * dir], look.roofBand);
            }
          }
          // the gutter along the eave (grey), from the boxed top up to the barrel's eave
          { const g = nv(D, s); B.quad(P(D, us[q], vE[q], YT - 0.12), P(D, us[q + 1], vE[q + 1], YT - 0.12), P(D, us[q + 1], vE[q + 1], YB + 0.04), P(D, us[q], vE[q], YB + 0.04), [g[0], 0, g[1]], look.fascia); }
          // the barrel's ends where the roof stops inside the deck
          for (const [qa, qb, dir] of [[q, q - 1, -1], [q + 1, q + 2, 1]]) {
            if (!covered || (qb >= 0 && qb <= n && vE[qb] !== null)) continue;
            for (let j = 0; j + 1 < ts.length; j++) {
              const va = vE[qa] + (far - vE[qa]) * ts[j], vb = vE[qa] + (far - vE[qa]) * ts[j + 1];
              B.quad(P(D, us[qa], va, YB), P(D, us[qa], vb, YB), P(D, us[qa], vb, prof(ts[j + 1])[0]), P(D, us[qa], va, prof(ts[j])[0]), [D.ux * dir, 0, D.uz * dir], look.roof);
            }
          }
        }
        // under the soffit: the ochre purlins along each covered run, the frames and columns (the island's owner), the
        // lime globes, a camera dome now and then
        let q0 = -1;
        for (let q = 0; q <= n; q++) {
          const on = q < n && vE[q] !== null && vE[q + 1] !== null;
          if (on && q0 < 0) q0 = q;
          if ((!on || q === n) && q0 >= 0) {
            const qa = q0, qb = on ? q + 1 : q, ua = us[qa], ub = us[qb], ve = (vE[qa] + vE[qb]) / 2;
            // (the flat soffit's own purlins and corrugations: kind A, shown only where no vault is - VAULT)
            withT(markA(TXL.white), () => { for (const t of [0.18, 0.5, 0.82]) { const v = ve + (far - ve) * t; B.beam(...P(D, ua, v, YS - 0.03), ...P(D, ub, v, YS - 0.03), 0.035, 0.045, look.purlin); } });
            if (!small) withT(markA(TXL.soft), () => { for (let t = 0.04; t < 1; t += 0.06) { const v0 = ve + (far - ve) * t, v1 = v0 + (far - ve) * 0.012; B.quad(P(D, ua, v0, YS - 0.006), P(D, ub, v0, YS - 0.006), P(D, ub, v1, YS - 0.006), P(D, ua, v1, YS - 0.006), [0, -1, 0], look.corrugation); } });
            // (the vault over (u, v): its eave where the frame stands - vE at u, not the run's mean)
            const veAt = u => { const qq = Math.max(0, Math.min(n, Math.round((u + D.hu) / (2 * D.hu) * n))); return vE[qq] ?? ve; };
            const hAt = (u, v) => { const e0 = veAt(u); return hV((v - e0) / (far - e0)); };
            for (let u = Math.ceil((ua + D.hu) / 12) * 12 - D.hu + 6; u < ub - 1; u += 12) {
              const vq = veAt(u), vc = island ? far : far + s * 0.3;
              // the frame: a column on the crown line, rafters following the vault down to the eave, raking arms, the
              // ridge beam (lit a little at night with the floors, as the real ones are by the globes)
              withT(markB(TXL.floor), () => {
                if (covered) { let pv = far, ph = hV(1) - 0.1; for (const t of [0.72, 0.45, 0.22, 0.06]) { const v = vq + (far - vq) * t, h = hV(t) - 0.1; B.beam(...P(D, u, pv, ph), ...P(D, u, v, h), 0.11, 0.16, look.column); pv = v; ph = h; } }
                if (owner) {
                  const [cx, cz] = deckPt(D, u, vc);
                  B.box(cx, cz, D.ux, D.uz, 0.11, 0.11, y, covered ? hAt(u, vc) + 0.05 : YS - 0.1, look.column, 'flkr'); cols.push({ circle: [cx, cz, 0.18, YS] });
                  if (!covered) { const vo = island ? far - (vq - far) : vc - s * 0.2; B.beam(...P(D, u, vq, YS - 0.12), ...P(D, u, vo, YS - 0.12), 0.12, 0.18, look.column); }
                  // (an arm toward this side's eave meets this vault; the island's other side is taken as its mirror)
                  for (const dv of island ? [2.1, -2.1] : [s * 2.1]) { const v = vc + dv, h = covered ? hAt(u, dv * s > 0 ? v : far - (v - far)) - 0.12 : YS - 0.15; B.beam(...P(D, u, vc, y + 2.45), ...P(D, u, v, h), 0.07, 0.07, look.column); }
                  if (covered && island) B.beam(...P(D, Math.max(ua, u - 6), far, hV(1) - 0.08), ...P(D, Math.min(ub, u + 6), far, hV(1) - 0.08), 0.1, 0.14, look.column);
                }
              });
              if (owner && Math.round((u + D.hu) / 12) % 3 === 0) { const vd = vc + s * 0.8, hd = covered ? hAt(u, vd) : YS; const [dx, dz] = deckPt(D, u, vd); withT(markB(TXL.white), () => { B.box(dx, dz, D.ux, D.uz, 0.09, 0.09, hd - 0.42, hd - 0.2, DARK, 'tbflkr'); B.box(dx, dz, D.ux, D.uz, 0.012, 0.012, hd - 0.2, hd + 0.05, DARK, 'flkr'); }); }
              const ug = u + 6; if (ug > ub - 0.5) continue;
              const vg = veAt(ug) - s * 0.9, [gx, gz] = deckPt(D, ug, vg), hg = covered ? Math.max(YS, hAt(ug, vg)) + 0.05 : YS;
              withT(markB(TXL.white), () => B.box(gx, gz, D.ux, D.uz, 0.012, 0.012, YS - 0.45, hg, DARK, 'flkr'));
              globe(gx, gz, D.ux, D.uz, 0.18, YS - 0.63, look.globe === 'lime' ? TXL.lime : TXL.warm);
            }
            q0 = -1;
          }
        }
        if (covered) roofOf.set(D, { vault: true, us, vE, far });
        for (let q = 0; q <= n; q++) roofY.push(vE[q] !== null ? YS : null);
        if (covered) vols.push({ cx: D.cx, cz: D.cz, ux: D.ux, uz: D.uz, hu: D.hu + 0.3, hv: D.hv + 0.2, y0: YS - 0.2, y1: YC + 0.4 });
        // the open parts: the white globe posts (on the island's middle)
        if (owner) for (let u = -D.hu + 9; u < D.hu - 3; u += 18) {
          const q = Math.round((u + D.hu) / (2 * D.hu) * n);
          if (vE[q] !== null || (q > 0 && vE[q - 1] !== null) || (q < n && vE[q + 1] !== null)) continue;
          lampPost(D, u, island ? far : far + s * 0.5, y);
        }
      } else if (look.canopy === 'heritage' && covered && f.ref === '1') {
        // the 1891 awning: bull-nosed, from the building wall down over the platform to the eave just short of the edge,
        // on the cream column row with its lace brackets; the white trusses under the pale soffit; pendant tubes
        const ve = e - s * 0.35, vw = far + s * 0.05, vc = e - s * 1.55, ts = [0, 0.25, 0.5, 0.75, 1];
        const hAt = t => y + 3.2 + 0.95 * Math.cos(t * Math.PI / 2);      // (t 0 at the wall, 1 at the eave)
        for (let j = 0; j + 1 < ts.length; j++) {
          const v0 = vw + (ve - vw) * ts[j], v1 = vw + (ve - vw) * ts[j + 1], h0 = hAt(ts[j]), h1 = hAt(ts[j + 1]);
          B.quad(P(D, -D.hu, v0, h0 + 0.08), P(D, D.hu, v0, h0 + 0.08), P(D, D.hu, v1, h1 + 0.08), P(D, -D.hu, v1, h1 + 0.08), [0, 1, 0], look.roof);
          withT(TXL.soft, () => B.quad(P(D, -D.hu, v0, h0), P(D, D.hu, v0, h0), P(D, D.hu, v1, h1), P(D, -D.hu, v1, h1), [0, -1, 0], look.soffit));
        }
        const nn = nv(D, s);
        B.quad(P(D, -D.hu, ve, y + 3.28), P(D, D.hu, ve, y + 3.28), P(D, D.hu, ve, y + 3.02), P(D, -D.hu, ve, y + 3.02), [nn[0], 0, nn[1]], look.valance);
        B.quad(P(D, -D.hu, ve + s * 0.002, y + 3.06), P(D, D.hu, ve + s * 0.002, y + 3.06), P(D, D.hu, ve + s * 0.002, y + 3.0), P(D, -D.hu, ve + s * 0.002, y + 3.0), [nn[0], 0, nn[1]], look.edge);
        B.beam(...P(D, -D.hu, vc, y + 3.05), ...P(D, D.hu, vc, y + 3.05), 0.1, 0.16, look.column);
        const n = Math.max(1, Math.round(2 * D.hu / 6));
        for (let q = 0; q < n; q++) {
          const u = -D.hu + (q + 0.5) * 2 * D.hu / n, [x, z] = deckPt(D, u, vc);
          B.box(x, z, D.ux, D.uz, 0.07, 0.07, y, y + 3.05, look.column, 'flkr');
          B.box(x, z, D.ux, D.uz, 0.11, 0.11, y, y + 0.35, look.column, 'tflkr');                       // (the base)
          B.box(x, z, D.ux, D.uz, 0.12, 0.12, y + 2.82, y + 2.95, look.column, 'tbflkr');                // (the capital)
          for (const [du, dv] of [[0.55, 0], [-0.55, 0], [0, s * 0.55], [0, -s * 0.55]]) { const [bx, bz] = deckPt(D, u + du, vc + dv); B.beam(x, y + 2.55, z, bx, y + 3.02, bz, 0.035, 0.035, look.column); }   // (lace brackets)
          let pv = vw, ph = hAt(0);                                          // (the truss: following the roof down to the eave)
          for (const t of [0.35, 0.7, 1]) { const v = vw + (ve - vw) * t, h = hAt(t) - 0.08; B.beam(...P(D, u, pv, ph - 0.08), ...P(D, u, v, h), 0.06, 0.12, look.truss); pv = v; ph = h + 0.08; }
          withT(TXL.cool, () => { const [lx, lz] = deckPt(D, u + 3, (vw + vc) / 2); B.box(lx, lz, D.ux, D.uz, 0.6, 0.07, y + 3.35, y + 3.42, c.tex, 'bflkr'); });
          cols.push({ circle: [x, z, 0.14, y + 3.1] });
        }
        for (let q = 0; q <= 8; q++) roofY.push(y + 3.3);
        vols.push({ cx: D.cx, cz: D.cz, ux: D.ux, uz: D.uz, hu: D.hu + 0.3, hv: D.hv + 0.2, y0: y + 2.85, y1: y + 4.5 });
      } else if ((look.canopy === 'heritage' || look.canopy === 'gable') && covered) {
        // an island's canopy on its central column row: South Brisbane's white butterfly on lattice columns, South
        // Bank's grey flat roof
        const I = look.island || { roof: look.roof, soffit: look.soffit, column: look.column };
        const ve = e - s * 0.35, he = y + (look.island ? 3.6 : 3.4), hc = y + (look.island ? 3.25 : 3.4);
        B.quad(P(D, -D.hu, far, hc + 0.14), P(D, D.hu, far, hc + 0.14), P(D, D.hu, ve, he + 0.14), P(D, -D.hu, ve, he + 0.14), [0, 1, 0], I.roof);
        withT(TXL.soft, () => B.quad(P(D, -D.hu, far, hc), P(D, D.hu, far, hc), P(D, D.hu, ve, he), P(D, -D.hu, ve, he), [0, -1, 0], I.soffit));
        const nn = nv(D, s);
        B.quad(P(D, -D.hu, ve, he + 0.14), P(D, D.hu, ve, he + 0.14), P(D, D.hu, ve, he - 0.12), P(D, -D.hu, ve, he - 0.12), [nn[0], 0, nn[1]], I.roof);
        if (owner) {
          const n = Math.max(1, Math.round(2 * D.hu / 9));
          for (let q = 0; q < n; q++) {
            const u = -D.hu + (q + 0.5) * 2 * D.hu / n, [x, z] = deckPt(D, u, island ? far : far + s * 0.2);
            if (look.island) {                                      // (a lattice column: two flanges and the zig-zag)
              for (const du of [-0.14, 0.14]) { const [lx, lz] = deckPt(D, u + du, island ? far : far + s * 0.2); B.box(lx, lz, D.ux, D.uz, 0.03, 0.06, y, hc, I.column, 'flkr'); }
              for (let h = 0.3, k = 0; h < hc - y - 0.3; h += 0.45, k++) B.beam(...P(D, u - 0.14 * (k % 2 ? 1 : -1), island ? far : far + s * 0.2, y + h), ...P(D, u + 0.14 * (k % 2 ? 1 : -1), island ? far : far + s * 0.2, y + h + 0.45), 0.025, 0.025, I.column);
            } else B.box(x, z, D.ux, D.uz, 0.1, 0.1, y, hc, I.column, 'flkr');
            cols.push({ circle: [x, z, 0.2, hc] });
          }
        }
        for (let q = 0; q <= 8; q++) roofY.push(hc);
        vols.push({ cx: D.cx, cz: D.cz, ux: D.ux, uz: D.uz, hu: D.hu + 0.3, hv: D.hv + 0.2, y0: Math.min(hc, he) - 0.25, y1: Math.max(hc, he) + 0.5 });
        // pendant lights along the eave side
        withT(TXL.cool, () => { for (let u = -D.hu + 5; u < D.hu - 2; u += 10) { const [lx, lz] = deckPt(D, u, (ve + far) / 2); B.box(lx, lz, D.ux, D.uz, 0.55, 0.06, (he + hc) / 2 - 0.08, (he + hc) / 2 - 0.02, c.tex, 'bflkr'); } });
      } else if (look.canopy === 'gable' && f.ref === '1') {
        // South Bank Platform 1: a low gable canopy over the middle of the platform
        const mid = faceMid(f);
        if (Math.hypot(D.cx - mid[0], D.cz - mid[1]) < 24) {
          const ve = e - s * 0.6, vr = (e + far) / 2, he = y + 3.25, hr = y + 3.8;
          for (const [va, ha] of [[ve, he], [far + s * 0.2, he]]) {
            B.quad(P(D, -D.hu, va, ha), P(D, D.hu, va, ha), P(D, D.hu, vr, hr), P(D, -D.hu, vr, hr), [0, 1, 0], look.roof);
            withT(TXL.soft, () => B.quad(P(D, -D.hu, va, ha - 0.05), P(D, D.hu, va, ha - 0.05), P(D, D.hu, vr, hr - 0.05), P(D, -D.hu, vr, hr - 0.05), [0, -1, 0], look.soffit));
          }
          for (const su of [-1, 1]) {                               // (the gable ends)
            const a = P(D, su * D.hu, ve, he), b = P(D, su * D.hu, far + s * 0.2, he), t = P(D, su * D.hu, vr, hr);
            const i0 = B.vert(a[0], a[1], a[2], D.ux * su, 0, D.uz * su, TXL.white[0], TXL.white[1], look.roof), i1 = B.vert(b[0], b[1], b[2], D.ux * su, 0, D.uz * su, TXL.white[0], TXL.white[1], look.roof), i2 = B.vert(t[0], t[1], t[2], D.ux * su, 0, D.uz * su, TXL.white[0], TXL.white[1], look.roof);
            B.tri(i0, i1, i2, D.ux * su, 0, D.uz * su);
          }
          const n = Math.max(1, Math.round(2 * D.hu / 8));
          for (let q = 0; q < n; q++) for (const vv of [ve + s * -0.3, far + s * 0.5]) { const u = -D.hu + (q + 0.5) * 2 * D.hu / n, [x, z] = deckPt(D, u, vv); B.box(x, z, D.ux, D.uz, 0.07, 0.07, y, he, look.column, 'flkr'); cols.push({ circle: [x, z, 0.12, he] }); }
          withT(TXL.cool, () => { for (let u = -D.hu + 4; u < D.hu - 2; u += 8) { const [lx, lz] = deckPt(D, u, vr); B.box(lx, lz, D.ux, D.uz, 0.55, 0.06, hr - 0.2, hr - 0.12, c.tex, 'bflkr'); } });
          for (let q = 0; q <= 8; q++) roofY.push(he);
          vols.push({ cx: D.cx, cz: D.cz, ux: D.ux, uz: D.uz, hu: D.hu + 0.3, hv: D.hv + 0.2, y0: he - 0.3, y1: hr + 0.5 });
        } else if (owner) for (let u = -D.hu + 8; u < D.hu - 2; u += 16) lampPost(D, u, far + s * 0.5, y);
      }
      // ---- benches (along the far side: the middle of an island, the back of a side platform), a bin, a help point
      const wide = Math.abs(far - e) >= 3.2;
      const nb = Math.floor(2 * D.hu / 15);
      withT(faceLit ? TXL.floor : B.white, () => {                  // (under a roof: lit a little at night, with the floor)
        if (wide) for (let q = 0; q < nb; q++) bench(D, -D.hu + (q + 0.5) * 2 * D.hu / nb, far + s * 1.3, s, y);
        if (wide && 2 * D.hu > 10) bin(D, -D.hu + (nb ? D.hu / nb : D.hu), far + s * 1.0, y);
        if (wide && k === Math.floor(f.decks.length / 2)) helpPoint(D, Math.min(D.hu - 1, 4), far + s * 0.75, s, y);
      });
      // ---- the raised stations: barriers round the open edges (the track edge, a side platform's back, the ends)
      if (raised) {
        const wallAt = (u0, v0, u1, v1) => { const a = deckPt(D, u0, v0), b = deckPt(D, u1, v1), dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1, nx = -dz / L * 0.12, nz = dx / L * 0.12; cols.push({ ring: [[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]], h: y + 1.2, y0: y - 0.6 }); };
        const railing = (u0, v0, u1, v1) => {                       // (South Bank's white tubes)
          const L = Math.hypot(u1 - u0, v1 - v0), n = Math.max(1, Math.round(L / 2.5));
          for (let q = 0; q <= n; q++) { const [x, z] = deckPt(D, u0 + (u1 - u0) * q / n, v0 + (v1 - v0) * q / n); B.box(x, z, D.ux, D.uz, 0.03, 0.03, y, y + 1.1, look.rail, 'flkr'); }
          for (const h of [1.1, 0.55]) B.beam(...P(D, u0, v0, y + h), ...P(D, u1, v1, y + h), h > 1 ? 0.05 : 0.04, h > 1 ? 0.05 : 0.04, look.rail);
        };
        const picket = (u0, v0, u1, v1) => {                        // (South Brisbane's white picket fence)
          const L = Math.hypot(u1 - u0, v1 - v0), n = Math.max(1, Math.round(L / (small ? 0.3 : 0.2))), dir = [(u1 - u0) / L, (v1 - v0) / L];
          for (const h of [0.35, 0.95]) B.beam(...P(D, u0, v0, y + h), ...P(D, u1, v1, y + h), 0.03, 0.08, look.picket);
          for (let q = 0; q <= n; q++) {
            const uu = u0 + (u1 - u0) * q / n, vv = v0 + (v1 - v0) * q / n, hw = 0.04;
            const a = P(D, uu - dir[0] * hw, vv - dir[1] * hw, y + 0.05), b = P(D, uu + dir[0] * hw, vv + dir[1] * hw, y + 0.05), cc = P(D, uu + dir[0] * hw, vv + dir[1] * hw, y + 1.15), d = P(D, uu - dir[0] * hw, vv - dir[1] * hw, y + 1.15);
            const nx = -dir[1] * D.ux - dir[0] * D.uz, nz = -dir[1] * D.uz + dir[0] * D.ux;
            B.quad(a, b, cc, d, [nx, 0, nz], look.picket); B.quad(a, b, cc, d, [-nx, 0, -nz], look.picket);
          }
        };
        wallAt(-D.hu, e, D.hu, e);
        if (!coveredByOther(fx, fz, D)) {
          wallAt(-D.hu, far, D.hu, far);
          if (look.rail) railing(-D.hu, far + s * 0.08, D.hu, far + s * 0.08);
        }
        for (const su of [-1, 1]) {
          const [x, z] = deckPt(D, su * (D.hu + 0.6), 0); if (coveredByOther(x, z, D)) continue;
          wallAt(su * D.hu, e, su * D.hu, far);
          const ue = su * (D.hu - 0.08), v0 = e - s * 0.9, v1 = coveredByOther(fx, fz, D) ? far : far + s * 0.1;
          if (look.picket) picket(ue, v0, ue, v1); else if (look.rail) railing(ue, v0, ue, v1);
        }
      }
      if (!roofOf.has(D)) roofOf.set(D, roofY.length ? roofY : null);
    });
    }
    // ---- the name board and its platform tab, hung facing the track at the face's middle deck
    const roofAt = (D, u, v) => roofAtOf(D, u, v);
    const mid = f.decks[Math.floor(f.decks.length / 2)], k = f.decks.indexOf(mid), s = sg[k];
    const nn = nv(mid, s), tab = tabOf.get(f);
    if (!look.modelled) { const vv = s * mid.hv - s * Math.min(mid.hv, look.canopy === 'heritage' && f.ref === '1' ? 2.7 : 2.1), [x, z] = deckPt(mid, -0.4, vv), top = roofAt(mid, -0.4, vv);
      hung(x, z, nn[0], nn[1], 1.4, y + 2.42, y + 2.98, uvRect(ATLAS.name.x, ATLAS.name.y, ATLAS.name.w, ATLAS.name.h), top, y);
      if (tab) { const [tx, tz] = deckPt(mid, 1.35, vv); hung(tx, tz, nn[0], nn[1], 0.25, y + 2.5, y + 2.9, uvRect(tab.x, tab.y, ATLAS.tab.w, ATLAS.tab.h), top, y, 0.01); }
    }
    // ---- the departure screen: hung across the platform, readable walking either way
    const bd = boardOf.get(f);
    if (bd) {
      const D = f.decks.length > 1 ? f.decks[(k + 1) % f.decks.length] : mid;
      const kk = f.decks.indexOf(D), ss = sg[kk], uu = D === mid ? Math.max(0, Math.min(10, D.hu - 1.5)) : 0, vb = ss * D.hv - ss * Math.min(2.5, D.hv * 0.75);
      const [x, z] = deckPt(D, uu, vb), top = roofAt(D, uu, vb);
      hung(x, z, D.ux, D.uz, 0.56, y + 2.28, y + 2.91, uvRect(bd.x, bd.y, bd.w, bd.h), top, y, 0.045, 0.1);
      bd.pos = { x, y: y + 2.6, z, nx: D.ux, nz: D.uz };
      // South Brisbane's island: the green LED next-train sign too (in the spare screen slot)
      if (look.island && f.covered && f.ref !== '1' && spare.length) {
        const [sx, sy] = spare[0], L = { x: sx, y: sy + ledOf.size * (ATLAS.led.h + 6), w: ATLAS.led.w, h: ATLAS.led.h, text: '' };
        if (L.y + L.h <= sy + ATLAS.slot.h) {
          ledOf.set(f, L);
          const [lx, lz] = deckPt(D, uu - 12, vb);
          hung(lx, lz, D.ux, D.uz, 0.62, y + 2.45, y + 2.74, uvRect(L.x, L.y, L.w, L.h), roofAt(D, uu - 12, vb), y, 0.03, 0.12);
        }
      }
    }
  }
  yield;
  // ---- the way-out signs over the stair / lift tops (hung across the platform)
  if (!look.modelled) for (const a of accessPointsOf(st)) {
    if (a.kind === 'exit') continue;
    const f = faces.find(q => q.ref === a.platform); if (!f) continue;
    const D = f.decks.find(q => inDeck(q, a.x, a.z, 0.6)); if (!D) continue;
    const dx = a.x - D.cx, dz = a.z - D.cz, u = dx * D.ux + dz * D.uz, v = dz * D.ux - dx * D.uz;
    const top = roofAtOf(D, u + 3, v);
    const [x, z] = deckPt(D, u + 3, v);
    hung(x, z, D.ux, D.uz, 0.75, f.y + 2.5, f.y + 2.78, uvRect(ATLAS.way.x, ATLAS.way.y, ATLAS.way.w, ATLAS.way.h), top, f.y);
  }
  // ---- South Brisbane's island mural wall (sepia, the old station in tones), South Bank's glass north pavilion
  if (look.mural) {
    const f = faces.find(q => q.ref === '2'), D = f && f.decks[Math.floor(f.decks.length / 2)];
    if (D) {
      const s = sides.get(f)[f.decks.indexOf(D)], v = -s * D.hv + s * 0.15, y = f.y;
      const [x, z] = deckPt(D, 0, v); B.box(x, z, D.ux, D.uz, 4.1, 0.15, y, y + 2.95, hex(0x3b3d40), 'tflkr');
      for (const fs of [1, -1]) { const nn = nv(D, fs), [mx, mz] = deckPt(D, 0, v + fs * 0.155); sign(mx, mz, nn[0], nn[1], 3.95, y + 0.3, y + 2.85, uvRect(ATLAS.mural.x, ATLAS.mural.y, ATLAS.mural.w, ATLAS.mural.h)); }
      cols.push({ ring: [deckPt(D, -4.1, v - 0.2), deckPt(D, 4.1, v - 0.2), deckPt(D, 4.1, v + 0.2), deckPt(D, -4.1, v + 0.2)], h: y + 2.75, y0: y - 0.3 });
    }
  }
  if (look.glass) {
    const f = faces.find(q => q.ref === '1');
    const ex = (st.exits || []).find(q => /North/i.test(q.name || '')) || null;
    if (f && ex) {
      let best = null, bd2 = Infinity;
      for (const D of f.decks) for (const su of [-1, 1]) { const [x, z] = deckPt(D, su * D.hu, 0), d = Math.hypot(x - ex.x, z - ex.z); if (d < bd2) { bd2 = d; best = { D, su }; } }
      if (best) {
        const { D, su } = best, s = sides.get(f)[f.decks.indexOf(D)], y = f.y, u0 = su * (D.hu - 8), u1 = su * D.hu, far = -s * D.hv, e = s * D.hv;
        const um = (u0 + u1) / 2, hl = Math.abs(u1 - u0) / 2, vm = (far + e - s * 1.2) / 2, hw = Math.abs(far - (e - s * 1.2)) / 2, [x, z] = deckPt(D, um, vm);
        B.box(x, z, D.ux, D.uz, hl + 0.1, hw + 0.1, y + 3.4, y + 3.6, look.steel, 'tbflkr');
        for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1], [0, 1], [0, -1]]) { const [px, pz] = deckPt(D, um + a * hl, vm + b * hw); B.box(px, pz, D.ux, D.uz, 0.09, 0.09, y, y + 3.4, look.steel, 'flkr'); }
        const [gx, gz] = deckPt(D, um, far + s * 0.05); B.box(gx, gz, D.ux, D.uz, hl, 0.02, y + 0.1, y + 3.4, look.glass, 'lr');
        const [hx, hz] = deckPt(D, u1 - su * 0.05, vm); B.box(hx, hz, D.ux, D.uz, 0.02, hw, y + 0.1, y + 3.4, look.glass, 'fk');
        // the glass roof's mullions, and the name beam facing down the platform
        for (let q = 1; q < 4; q++) B.beam(...P(D, um - hl + q * hl / 2, vm - hw, y + 3.62), ...P(D, um - hl + q * hl / 2, vm + hw, y + 3.62), 0.06, 0.05, look.steel);
        const [nx0, nz0] = deckPt(D, u0, vm);
        hung(nx0, nz0, -su * D.ux, -su * D.uz, 1.35, y + 2.82, y + 3.3, uvRect(ATLAS.pav.x, ATLAS.pav.y, ATLAS.pav.w, ATLAS.pav.h), y + 3.4, y, 0.03, 0.14);
      }
    }
  }
  // ---- the street gates: the station's name board on two posts beside each exit, facing the street (what you look
  // for from the footpath: the tap-on is offered within 3.5 m of it - src/rail/ride.js RIDE.gateR)
  for (const a of accessPointsOf(st)) {
    if (a.kind !== 'exit') continue;
    const f = Number.isFinite(a.face) ? a.face : null;
    let nx = f !== null ? Math.sin(f) : 1, nz = f !== null ? Math.cos(f) : 0;
    if (f === null && W?.nearestRoad) { const r = W.nearestRoad(a.x, a.z, 40, true, {}); if (r && Number.isFinite(r.x) && Math.hypot(r.x - a.x, r.z - a.z) > 0.5) { const L = Math.hypot(r.x - a.x, r.z - a.z); nx = (r.x - a.x) / L; nz = (r.z - a.z) / L; } }
    const ax = nz, az = -nx;                                       // (along the footpath)
    let bx = a.x + ax * 1.6, bz = a.z + az * 1.6;
    if (W?.walkable && !W.walkable(bx, bz)) { bx = a.x - ax * 1.6; bz = a.z - az * 1.6; if (!W.walkable(bx, bz)) { bx = a.x + nx * 0.9; bz = a.z + nz * 0.9; } }
    const gy = W?.groundY ? W.groundY(bx, bz) : a.y;
    hung(bx, bz, nx, nz, 1.05, gy + 2.2, gy + 2.65, uvRect(ATLAS.name.x, ATLAS.name.y, ATLAS.name.w, ATLAS.name.h), null, gy);
  }
  // ---- the collars of whatever stands up through a vault (Roma St's lift towers): their walls from the plane up into
  // it, so a vault drawn over the baked slab never shows through them (VAULT)
  if (groups.length) for (const b of W?.buildings || []) {
    if (b.kind === 'roof' || !(b.h > VAULT.plane)) continue;
    const r0 = b.poly?.[0]; if (!r0 || r0.length < 3) continue;
    let cx = 0, cz = 0; for (const q of r0) { cx += q[0]; cz += q[1]; } cx /= r0.length; cz /= r0.length;
    if (groupAt(groups, cx, cz, 0.5) < 0) continue;
    const r = r0.map(q => [q[0], q[1]]); if (r.length > 3 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop();
    let A = 0; for (let i = 0; i < r.length; i++) { const j = (i + 1) % r.length; A += r[i][0] * r[j][1] - r[j][0] * r[i][1]; }
    for (let i = 0; i < r.length; i++) {
      const a = r[i], bq = r[(i + 1) % r.length], ex = bq[0] - a[0], ez = bq[1] - a[1], L = Math.hypot(ex, ez) || 1, onx = (A > 0 ? ez : -ez) / L, onz = (A > 0 ? -ex : ex) / L;
      const p = q => [q[0] + onx * 0.03, q[1] + onz * 0.03];
      const pa = p(a), pb = p(bq);
      withT(markB(TXL.white), () => B.quad([pa[0], VAULT.plane - 0.06, pa[1]], [pb[0], VAULT.plane - 0.06, pb[1]], [pb[0], 5.7, pb[1]], [pa[0], 5.7, pa[1]], [onx, 0, onz], hex(0xcfd2d3)));
    }
  }
  // ---- a modelled station's walls, gates and furniture: what its Blender generator drew (src/rail/stationdata.js)
  const MODEL = STATION_MODELS[st.key];
  if (MODEL) {
    for (const q of MODEL.solids) { const ring = []; for (let i = 2; i + 1 < q.length; i += 2) ring.push([q[i], q[i + 1]]); cols.push({ ring, h: q[0], y0: q[1] }); }
    for (const v of MODEL.vols) vols.push(v);
    // (the screens in the model: drawn from the platform boards' own canvas, so they read the same times. [x, z, nx, nz, half width, y0, y1, which platform])
    const boards = [...new Set(boardOf.values())];
    // (at Roma St a screen's number is the platform it follows; elsewhere one of the station's boards)
    if (boards.length) for (const q of MODEL.screens || []) { const bd = (st.key === 'roma_street' && boards.find(b => b.refs.includes(String(q[7])))) || boards[q[7] % boards.length]; sign(q[0], q[1], q[2], q[3], q[4], q[5], q[6], uvRect(bd.x, bd.y, bd.w, bd.h)); }
  }
  const geo = B.geometry();
  flagVault(geo, groups);                                         // (and with no island, the marks made plain)
  return { geo, cols, boardOf, ledOf, tabOf, faces, sides, lit, vols, groups: groups.length ? groups : null };
  /** the height of the roof over (u, v) of a deck: the vault's there (VAULT), else the soffit's at u, else null */
  function roofAtOf(D, u, v = 0) {
    const r = roofOf.get(D); if (!r) return null;
    if (r.vault) {
      const q = Math.max(0, Math.min(r.us.length - 1, Math.round((u + D.hu) / (2 * D.hu) * (r.us.length - 1)))), ve = r.vE[q];
      if (ve === null) return null;
      const t = (v - ve) / (r.far - ve);
      return t >= -0.02 ? hV(t) - 0.03 : null;
    }
    const i = Math.max(0, Math.min(r.length - 1, Math.round((u + D.hu) / (2 * D.hu) * (r.length - 1)))); return r[i];
  }
}
/** the island (VAULT group) whose decks (padded) or rings hold (x, z), or -1 */
export function groupAt(groups, x, z, pad = VAULT.flag) {
  for (let g = 0; g < groups.length; g++) {
    const G = groups[g];
    for (const D of G.decks) if (inDeck(D, x, z, pad)) return g;
    for (const R of G.rings) if (x >= R.box[0] - pad && x <= R.box[2] + pad && z >= R.box[1] - pad && z <= R.box[3] + pad && inRing(R.ring, x, z)) return g;
  }
  return -1;
}
/** the vault islands' vertices (VAULT): the build marks the flat soffit's (kind A, markA) and the vault's own parts (B,
 *  markB); each becomes the code of the island it is in (1 + 2 g, 2 + 2 g), or plain where no island is. Nothing else
 *  is touched - the barrel's outer roof, its bands and ends stay where the baked slab hides them from below. */
export function flagVault(geo, groups) {
  const P = geo.positions, U = geo.uvs, n = P.length / 3;
  for (let i = 0; i < n; i++) {
    const px = U[i * 2] * CW, base = Math.floor(px + 0.002), fr = px - base, isA = Math.abs(fr - 0.95) < 0.02, isB = Math.abs(fr - 0.9) < 0.02;
    if (!isA && !isB) continue;
    const g = groupAt(groups, P[i * 3], P[i * 3 + 2]);
    U[i * 2] = (base + (g < 0 ? 0 : isA ? 1 + 2 * g : 2 + 2 * g) / 20) / CW;
  }
  return geo;
}
/** the decoded island code of a vertex's u (tests): 0 none, else { g, a (kind A) } */
export function vaultCode(u) { const px = u * CW, base = Math.floor(px + 0.002), code = Math.round((px - base) * 20); return code >= 1 && code <= 2 * VAULT.maxGroups ? { g: Math.floor((code - 1) / 2), a: (code - 1) % 2 === 0 } : 0; }
function faceMid(f) { let x = 0, z = 0; for (const D of f.decks) { x += D.cx; z += D.cz; } return [x / f.decks.length, z / f.decks.length]; }

// ---------------------------------------------------------------------------------------------- the material
/** the stations' material: Lambert over vertex colours and the canvas, its rows lit by band (ATLAS, GLOW) */
export function stationMaterial(map) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, map });
  m.userData.vault = { value: new THREE.Vector4(VAULT.plane, -1, VAULT.eps, VAULT.aH) };   // (y: the island the camera is under, -1 none)
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, GLOW);
    sh.uniforms.uVault = m.userData.vault;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec4 uVault;')
      .replace('#include <project_vertex>', `#include <project_vertex>
  #ifdef USE_MAP
  if (uVault.y >= 0.0 && cameraPosition.y < uVault.x) {
    float vxPx = uv.x * ${CW}.0;
    float vxCode = floor((vxPx - floor(vxPx + 0.002)) * 20.0 + 0.5);
    if (vxCode >= 1.0 && abs(floor((vxCode - 1.0) * 0.5) - uVault.y) < 0.5) {
      vec4 vxW = modelMatrix * vec4(transformed, 1.0);
      if (vxW.y > uVault.x) {
        float vxDy = vxW.y - cameraPosition.y;
        float vxTc = (uVault.x - cameraPosition.y) / vxDy;
        float vxTo = mod(vxCode - 1.0, 2.0) < 0.5 ? (uVault.w - cameraPosition.y) / vxDy : 1.0;
        vec3 vxQ = cameraPosition + (vxW.xyz - cameraPosition) * (vxTc + uVault.z * (vxTo - vxTc));
        gl_Position = projectionMatrix * viewMatrix * vec4(vxQ, 1.0);
      }
    }
  }
  #endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uScreen;\nuniform float uLamp;\nuniform float uFloor;\nuniform float uSoft;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  #ifdef USE_MAP
  {
    float railPy = (1.0 - vMapUv.y) * ${CH}.0;
    float railG = railPy < ${ATLAS.lamp}.0 ? uScreen : railPy < ${ATLAS.floor}.0 ? uLamp : railPy < ${ATLAS.soft}.0 ? uFloor : railPy < ${ATLAS.unlit}.0 ? uSoft : 0.0;
    totalEmissiveRadiance += diffuseColor.rgb * railG;
  }
  #endif`);
  };
  m.customProgramCacheKey = () => 'rail-station-v3';
  return m;
}

export const STATION_MODEL_R = Object.freeze({ inR: 450, outR: 600, inR2: 190, outR2: 260 });
// (a phone's. From the King George Sq spawn Roma St, 432 m away and out of sight, was in the 450 m ring: 1 MB and 8 MB of budget. Not much less than the old ring: where the model isn't, the map has a hole, since the plain copy of the station is gone;
//  and their insides only matter once you could walk in)
export const STATION_MODEL_R_PHONE = Object.freeze({ inR: 400, outR: 520, inR2: 150, outR2: 210 });
export function createStations({ scene, W, world, net, svc = null, scope = null, phone = false, lite = false, hour = () => 12, night = () => 0, now, everyMs = 500, renderer = null, camera = null, budget = null, targets = null } = {}) {
  if (!net) throw new Error('rail stations: no net');
  const ctx = { scene, W, world, net, svc, small: !!(phone || lite) };
  const col = world?.col || null;
  const stats = { stations: 0, live: [], tris: {}, draws: 0, floors: 0, colliders: 0, boardDraws: 0, made: 0, freed: 0 };
  const group = new THREE.Group(); group.name = 'rail_stations'; scene?.add(group);
  const access = new Map(net.stations.map(st => [st.key, accessPointsOf(st)]));
  const boardTmp = [];
  let px = 0, pz = 0;
  let warmMat = null, warmTex = null;                 // (the warm-up's material: kept, so its program stays built)

  function boardLines(key, n = 8) {
    if (!svc?.board) return [];
    const list = svc.board(key, n, boardTmp);
    return list.map(b => {
      const here = !!b.trip && b.trip.atStop >= 0 && b.trip.P.stops[b.trip.atStop] === b.stop;   // (standing at this platform now)
      return { platform: b.platform, to: b.to, hour: b.hour, in: b.in, here, line: b.trip?.line || '', track: b.trip?.T || null, text: [hhmm(b.hour), b.to, 'P' + b.platform, minsText(b.in, here)].filter(Boolean).join('  ') };
    });
  }

  // ---- one station's live part
  // the stations being made (oldest first), stepped by update() a few ms a frame (README section 6: no frame over 100 ms;
  // everyMs 0, the tests' immediate mode: in one go)
  const queue = [], STEP_MS = everyMs === 0 ? Infinity : phone || lite ? 3 : 4;
  function pump(budgetMs) {
    const t0 = performance.now();
    while (queue.length) {
      const job = queue[0];
      if (job.signal?.aborted) { queue.shift(); job.reject(Object.assign(new Error('rail station cancelled'), { name: 'AbortError' })); continue; }
      let r; try { r = job.it.next(); } catch (err) { queue.shift(); job.reject(err); continue; }
      if (r.done) { queue.shift(); job.resolve(r.value); }
      if (budgetMs !== Infinity && performance.now() - t0 > budgetMs) break;
    }
  }
  function makeStation(st, built) {
    const canvas = makeCanvas(CW, CH), g = canvas?.getContext?.('2d') || null;
    let tex = null;
    if (g) {
      paintStatic(g, st, built);
      tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true;
    }
    const mat = stationMaterial(tex);
    mat.name = 'rail_station_' + st.key;
    const mesh = new THREE.Mesh(toBufferGeometry(built.geo), mat);
    mesh.name = 'rail_station_' + st.key; mesh.matrixAutoUpdate = false; mesh.receiveShadow = true; mesh.castShadow = false;
    // the vaults (VAULT): which island the camera drawing this is under - its decks and tracks, below the plane
    const G = built.groups;
    if (G) {
      const U = mat.userData.vault.value;
      mesh.onBeforeRender = (r, s, cam) => {
        const e = cam.matrixWorld.elements, cx = e[12], cy = e[13], cz = e[14];
        U.y = cy < VAULT.plane - 0.02 ? groupAt(G, cx, cz, VAULT.view) : -1;
      };
    }
    group.add(mesh);
    // (the light on an open floor at night)
    let nightMesh = null;
    if (LOOKS[st.key]?.nightFloor) {
      const G_ = nightFloorGeometry(st, net);
      if (G_) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(G_.positions, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(G_.colors, 3)); geo.setIndex(G_.indices);
        const m_ = new THREE.MeshBasicMaterial({ vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false });
        nightMesh = new THREE.Mesh(geo, m_); nightMesh.name = 'rail_night_floor_' + st.key; nightMesh.matrixAutoUpdate = false; nightMesh.visible = false; nightMesh.renderOrder = 1; nightMesh.frustumCulled = false;
        group.add(nightMesh);
      }
    }
    const live = [];
    if (col) for (const cc of built.cols) live.push(cc.circle ? col.addCircle(cc.circle[0], cc.circle[1], cc.circle[2], cc.circle[3]) : col.addPoly(cc.ring, cc.h, cc.y0));
    const decks = [];
    for (const f of built.faces) for (const D of f.decks) decks.push(D);
    let floorKey = '', boardT = 0;
    const S = {
      st, mesh, tris: TM.trisOf(built.geo), cols: live, decks, built,
      floors() {
        const near = decks.map((D, i) => [deckDist(D, px, pz), i]).filter(q => q[0] <= FLOOR_R).sort((a, b) => a[0] - b[0]).slice(0, MAX_FLOORS).map(q => q[1]).sort((a, b) => a - b);
        const key = near.join(',');
        if (key === floorKey) return;
        floorKey = key;
        W?.setFloors?.('rail:' + st.key, near.map(i => { const D = decks[i]; return { cx: D.cx, cz: D.cz, ux: D.ux, uz: D.uz, hu: D.hu, hv: D.hv, y0: D.y0, y1: D.y1 }; }));
        S.liveFloors = near.length;
      },
      liveFloors: 0,
      boards(force = false) {
        if (!g) return;
        const lines = boardLines(st.key, 24), clock = hhmm(hour());
        let changed = false;
        for (const bd of new Set(built.boardOf.values())) {
          const mine = lines.filter(l => bd.refs.includes(l.platform));
          const text = clock + '|' + bd.refs.map(r => mine.filter(l => l.platform === r).slice(0, 2).map(l => l.text).join('|')).join('|');
          if (text === bd.text && !force) continue;
          bd.text = text; changed = true;
          paintBoard(g, bd, bd.refs, clock, mine, st.key);
        }
        for (const [f, L] of built.ledOf) {
          const n = lines.find(l => l.platform === f.ref) || null, text = n ? n.text : '-';
          if (text === L.text && !force) continue;
          L.text = text; changed = true;
          paintLed(g, L, f.ref, n);
        }
        if (changed && tex) tex.needsUpdate = true;
        if (changed) stats.boardDraws++;
      },
      update(dt) {
        boardT -= dt;
        if (boardT <= 0) {
          boardT = 2; S.boards(); S.floors();
          if (nightMesh) { const n = night(); nightMesh.visible = n > 0.05; nightMesh.material.color.setScalar(NIGHT_FLOOR.strength * n); }
        }
      },
      dispose() {
        W?.setFloors?.('rail:' + st.key, []);
        if (col) for (const o of live) col.remove(o);
        live.length = 0;
        group.remove(mesh); mesh.geometry.dispose(); mat.dispose(); tex?.dispose();
        if (nightMesh) { group.remove(nightMesh); nightMesh.geometry.dispose(); nightMesh.material.dispose(); nightMesh = null; }
        stats.freed++;
      },
    };
    S.floors(); S.boards(true);
    stats.made++;
    return S;
  }
  const areas = [];
  for (const st of net.stations) {
    // (Central too, underground: no platform of ours there, but its street gates carry its name boards)
    if (!st.platforms.some(p => p.decks && p.decks.length) && !(st.kind === 'underground' && st.exits?.length)) continue;
    stats.stations++;
    areas.push(areaSystem({ name: 'rail', inR: STATION_R.inR, outR: STATION_R.outR, budgetMB: 3, everyMs, ...(now ? { now } : {}),
      dist: (x, z) => Math.hypot(x - st.x, z - st.z),
      create: ({ signal }) => new Promise((resolve, reject) => { queue.push({ it: buildStationSteps(ctx, st), resolve, reject, signal }); if (STEP_MS === Infinity) pump(Infinity); })
        .then(built => (disposed || signal?.aborted ? null : makeStation(st, built))) }));
  }

  // ---- the station models (tools/stations): the outside from afar, the baked insides nearer. Static: the same on every screen. No renderer (the tests): none
  const blocks = [];
  const blockFn = url => signal => new Promise((resolve, reject) => { if (signal?.aborted) { reject(Object.assign(new Error('station cancelled'), { name: 'AbortError' })); return; } import('../gltf.js').then(({ gltfLoader }) => gltfLoader({ keepQuantized: true }).load(url, resolve, undefined, reject), reject); });
  if (renderer) for (const st of [...net.stations, { key: 'line', x: -1030, z: 47 }]) {
    const M = STATION_MODELS[st.key]; if (!M) continue;
    const dist = (x, z) => { const f = M.frame, r = M.rect; if (!f || !r) return Math.hypot(x - st.x, z - st.z); const dx = x - f.A[0], dz = z - f.A[1], s = dx * f.U[0] + dz * f.U[1], t = dx * f.N[0] + dz * f.N[1]; return Math.hypot(Math.max(r.s0 - s, 0, s - r.s1), Math.max(r.t0 - t, 0, t - r.t1)); };
    const deps = { scene, world, budget, renderer, camera, targets, ...(now ? { now } : {}) };
    const R_ = ctx.small ? STATION_MODEL_R_PHONE : STATION_MODEL_R;
    blocks.push(createCityBlock({ name: 'station_' + M.key, dist, radii: M.radius ? { inR: M.radius, outR: M.radius + 150 } : { inR: R_.inR, outR: R_.outR }, budgetMB: 6, load: blockFn(M.model), ...deps }));
    if (M.inside) blocks.push(createCityBlock({ name: 'station_' + M.key + '_in', dist, radii: { inR: R_.inR2, outR: R_.outR2 }, budgetMB: 8, load: blockFn(M.inside), constantGlow: 1, ...deps }));
  }
  // (the line's own things beside the track: a few static solids, there from the start)
  const lineSolids = [];
  if (col && renderer && STATION_MODELS.line) for (const q of STATION_MODELS.line.solids) { const ring = []; for (let i = 2; i + 1 < q.length; i += 2) ring.push([q[i], q[i + 1]]); lineSolids.push(col.addPoly(ring, q[0], q[1])); }
  let disposed = false;
  const api = {
    update(dt, events, x, z) {
      if (disposed) return;
      px = x; pz = z;
      glowFor(night()); stats.glow = GLOW.uLamp.value;
      stats.live.length = 0; stats.draws = 0; stats.floors = 0; stats.colliders = 0;
      if (queue.length) pump(STEP_MS);
      for (const b of blocks) b.update(x, z);
      for (const a of areas) {
        a.update(x, z);
        const S = a.get(); if (!S) continue;
        S.update(dt);
        stats.live.push(S.st.key); stats.draws++; stats.floors += S.liveFloors; stats.colliders += S.cols.length; stats.tris[S.st.key] = S.tris;
      }
    },
    boardText(key) { return boardLines(key, 8).map(l => l.text); },
    /** is (x, y, z) inside a live station's roof (between its soffit and its top)? - the follow camera stays under them */
    roofAt(x, y, z) {
      for (const a of areas) {
        const S = a.get(); if (!S) continue;
        for (const v of S.built.vols) if (y > v.y0 && y < v.y1 && inDeck(v, x, z)) return true;
      }
      return false;
    },
    /** the stations' program built ahead (a one-triangle mesh with the same material, kept: README section 6 warm-up) */
    warm(renderer, scn = scene, camera = null) {
      if (disposed || !renderer?.compileAsync || !camera) return Promise.resolve(false);
      if (!warmMat) {
        warmTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); warmTex.colorSpace = THREE.SRGBColorSpace; warmTex.needsUpdate = true;
        warmMat = stationMaterial(warmTex); warmMat.name = 'rail_station_warm';
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute([0, -500, 0, 1, -500, 0, 0, -500, 1], 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
      const m = new THREE.Mesh(geo, warmMat); m.receiveShadow = true;
      return renderer.compileAsync(m, camera, scn).then(() => true, () => false).finally(() => geo.dispose());
    },
    /** the models loaded and the load finished (the shot tool) */
    modelsSettled: () => blocks.every(b => !!b.get()),
    modelRoots: () => blocks.map(b => b.get()?.root).filter(Boolean),
    accessPoints: key => access.get(key) || [],
    stats,
    roots: () => [group],
    /** the live station objects (tests): [{ st, mesh, tris, cols, decks, liveFloors }] */
    liveStations: () => areas.map(a => a.get()).filter(Boolean),
    /** a station's geometry made now, without making it live (tests) */
    stationGeometry: key => { const st = net.station(key); return st ? buildStation(ctx, st) : null; },
    /** finish every station being made now (tests, a teleport's loading screen) */
    flush() { pump(Infinity); },
    get pending() { return queue.length; },
    dispose() {
      if (disposed) return; disposed = true;
      for (const a of areas) a.dispose();
      for (const b of blocks) b.dispose();
      if (col) for (const o of lineSolids) col.remove(o);
      pump(Infinity);                     // (cancelled jobs settle: their area systems release what they made)
      warmMat?.dispose(); warmTex?.dispose(); warmMat = null; warmTex = null;
      scene?.remove(group);
      stats.live.length = 0; stats.draws = 0;
    },
  };
  scope?.defer?.(() => api.dispose());
  return api;
}
