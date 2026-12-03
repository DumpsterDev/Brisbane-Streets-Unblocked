// Street weapons, the logic (no three.js: tools/test_weapons.mjs runs it in node). src/weapons.js draws it.
//
// GTA-style: what you pick up goes into an inventory, not the hand; the weapon wheel (src/weapons.js) equips one.
// The wheel lists only what you have: 'none' (unarmed: fists) always, 'feet' (your own thongs / shoes, by the outfit)
// while any are on your feet, and each weapon of WEAPONS once it is in the inventory (a returning one stays listed
// while it is out flying). Only the equipped one is in the hand.
//
// ---- TO ADD A WEAPON ------------------------------------------------------------------------------------------
// 1. One entry in WEAPONS below (or registerWeapon(def) before createArsenal): id, label / Label / plural, verb,
//    kind ('melee' | 'thrown' | 'returning' | 'footwear'), icon (an SVG path for the wheel slot), bank (the hit-react
//    line family: src/weapon_lines.js `<who>_<bank>`; an existing one until its own lines are written), hitSound (the
//    sfx method on contact), clips { idle, walk (the carry, looping, optional), use (the move), dur, hold (the wind-up
//    pose the button holds at), impact (melee) or release (thrown) }, and its numbers: melee { reach, stop (hit-stop) },
//    thrown / footwear fly { speed, up, g, hitR, spin, life } (ballistic), returning fly { T, reach, side, y, hitR,
//    catchR, spin, home } (the loop), gripAt (metres up the mesh the hand closes), shake (camera, melee).
// 2. Its clips in tools/weapon_clips.py (built into assets/human.glb + human_moves.json, mirrored in src/people.js
//    MOVES_FALLBACK with the same hold / impact / release: tools/test_combat.mjs checks all three agree).
// 3. A geometry builder: def.geo = () => BufferGeometry (long axis +Y, the handle at y = 0; src/weapons.js buildGeo
//    does the four here), and a home spot or a pick-up for it.
// 4. Voice banks ped_<bank> / cop_<bank> / eshay_<bank> in src/weapon_lines.js (until then `bank` borrows another's).
// The wheel, the pose driver (src/weapon_pose.js), the strike / launch logic here, the pick-up prompt, the phone
// buttons (verb) and hit_react.bankFor all read the table: nothing else to touch.
//
//   footwear   the use key throws one off a foot (the right first), that foot goes bare; a lobbed arc, a slap on a
//              hit, lands; E over it puts it back on its foot. Barefoot: a hint, nothing thrown.
//   melee      (the bat) a two-handed swing: wind-up, impact at clips.impact, follow-through
//   returning  (the boomerang) thrown: out on a curved loop and back; hits out and back; caught automatically when it
//              comes back in reach (back in the inventory), else it lands where you can pick it up
//   thrown     anything else you throw (lands, pick it up again)
//
// Hold to wind up, release to strike / throw (2026-10-24, the owner): use() is the press - the move starts and its clock
// stops at clips.hold (the bat loaded over the shoulder, the throw cocked back) while S.charging; release() lets it
// continue, so the impact / release lines up with the clip from wherever it was held. A quick tap is a full move.
//
// The combo (melee, 2026-10-24): clips.combo lists the swings in order (forehand, backhand, overhead chop). A press
// after a swing's impact queues the next, which starts at the current one's `chain` time (held at its own wind-up if
// the button is still down); no press, and the swing plays out and the combo resets. S.combo is the swing playing.
//
// The feet (2026-10-24, the owner: "when I pick the thongs I don't see it in my hand"): equipping the feet slot DRAWS a
// thong off a foot (the right first) into the hand (S.drawnFoot / drawnKind: visible, the foot bare); the press cocks
// it, the release throws it, and the other one comes to the hand after. Another slot, a car or a knock-down puts it
// back on its foot. E over a thrown one puts it back on.
//
// Food (2026-10-24, the owner: "when I pick food there should be no other weapons, just the food"): setFood(kind)
// while something to eat is in your hand (src/wildlife/food.js): the hand is emptied (a drawn thong goes back on),
// the wheel lists only the food, nothing can be equipped or used until it is eaten, dropped or nicked.
//
// No allocations per frame: ground items and projectiles are fixed pools. update() does a pick-up scan a few times a
// second and nothing else unless something is held out, flying or mid-move.
//
// ctx: { strike(x, y, z, r, dirx, dirz, kind, phase, skip) -> a target or null (combat.strikeAt),
//        groundY(x, z), onEvent(name, a, b) (sounds, animation, prompts: weapons.js) }

// the Throw clip (a thong, a shoe, the boomerang: one overarm throw), the swing: the timings the clips were built to
const THROW = { use: 'Throw', dur: 0.6333, release: 0.3333, hold: 0.1667 };
// the bat's combo: forehand, backhand, overhead chop (tools/weapon_clips.py); `chain`: when a queued next swing starts
const SWINGS = [
  { use: 'BatSwing', dur: 0.8333, impact: 0.3667, hold: 0.2333, chain: 0.50 },
  { use: 'BatSwing2', dur: 0.70, impact: 0.30, hold: 0.1667, chain: 0.42 },
  { use: 'BatSwing3', dur: 0.8333, impact: 0.40, hold: 0.20 },
];
const SWING = { idle: 'BatIdle', walk: 'BatWalk', ...SWINGS[0], combo: SWINGS };
const FLY_FOOT = { speed: 13, up: 4.2, g: 13, hitR: 0.55, spin: 18, life: 4 };

export const WEAPONS = {
  thong: { id: 'thong', kind: 'footwear', label: 'thong', plural: 'thongs', Label: 'Thongs', verb: 'Throw', bank: 'thong', hitSound: 'slap',
    icon: '<path d="M9 3c2.5 0 3.5 2.5 3.5 6S11 15 11 18s-1 3-2.5 3S6 20 6 17s1-5 1-8 0-6 2-6zM9 8l-2 3m2-3 2.5 3"/>',
    clips: THROW, fly: FLY_FOOT, gripAt: 0.03, gripRot: [Math.PI / 2, 0, 0] },   // (held by the heel, the sole out past the fingers)
  shoe: { id: 'shoe', kind: 'footwear', label: 'shoe', plural: 'shoes', Label: 'Shoes', verb: 'Throw', bank: 'shoe', hitSound: 'thud',
    icon: '<path d="M9 3c2.5 0 3.5 2.5 3.5 6S11 15 11 18s-1 3-2.5 3S6 20 6 17s1-5 1-8 0-6 2-6zM9 8l-2 3m2-3 2.5 3"/>',
    clips: THROW, fly: FLY_FOOT, gripAt: 0.04, gripRot: [Math.PI / 2, 0, 0] },
  bat: { id: 'bat', kind: 'melee', label: 'cricket bat', plural: 'cricket bats', Label: 'Cricket bat', verb: 'Swing', bank: 'bat', hitSound: 'thwack',
    icon: '<path d="M4 20l3-3m0 0 9.5-11a2 2 0 0 1 3 3L8 18z"/>',
    clips: SWING, melee: { reach: 1.8, stop: 0.07 }, shake: 0.22, gripAt: 0.15, lieY: 0.025 },
  boomerang: { id: 'boomerang', kind: 'returning', label: 'boomerang', plural: 'boomerangs', Label: 'Boomerang', verb: 'Throw', bank: 'boomerang', hitSound: 'thunk', flySound: 'whirr',
    icon: '<path d="M4 19c2-7 4-12 8-15 1 3-1 8-3 10 4-1 9 0 11 2-5 2-11 3-16 3z"/>',
    clips: THROW, fly: { T: 2.1, reach: 15, side: 5, y: 1.35, hitR: 0.6, catchR: 1.4, spin: 22, home: 8 }, gripAt: 0.05 },
};
/** a weapon from a table entry (before createArsenal): -> the entry */
export function registerWeapon(def) {
  if (!def?.id || !def.kind || !def.clips) throw new Error('registerWeapon: id, kind and clips are needed');
  WEAPONS[def.id] = def;
  if (def.kind !== 'footwear' && !WHEEL.includes(def.id)) WHEEL.push(def.id);
  return def;
}
// the older names (tests, weapons.js): KINDS the hand-held ones, FOOTWEAR the feet, TUNE the numbers by their old keys
export const KINDS = WEAPONS;
export const FOOTWEAR = { thong: WEAPONS.thong, shoe: WEAPONS.shoe };
export const WHEEL = ['none', 'feet', 'bat', 'boomerang', 'food'];   // ('food': only while something to eat is in the hand: then alone)
export const TUNE = {
  pickR: 1.5, dropClearR: 1.8, nearR: 40, scanGap: 0.25, restockR: 45,
  thong: FLY_FOOT,
  boomerang: WEAPONS.boomerang.fly,
  bat: { reach: 1.8, dur: SWING.dur, impactT: SWING.impact, hold: SWING.hold, stop: 0.07 },
  throw: { dur: THROW.dur, release: THROW.release, hold: THROW.hold },
  combo: SWINGS,
};
export const MAX_GROUND = 10, MAX_PROJ = 3;

const ss = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const isFoot = k => WEAPONS[k]?.kind === 'footwear';

export function createArsenal(ctx) {
  const gY = (x, z) => (ctx.groundY ? ctx.groundY(x, z) : 0);
  const ev = (n, a, b) => { if (ctx.onEvent) ctx.onEvent(n, a, b); };
  const ground = [];
  for (let i = 0; i < MAX_GROUND; i++) ground.push({ i, on: false, kind: null, x: 0, y: 0, z: 0, ry: 0, lock: false, home: false, foot: -1 });
  const proj = [];
  for (let i = 0; i < MAX_PROJ; i++) proj.push({ i, on: false, kind: null, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, spin: 0, t: 0,
    ox: 0, oz: 0, fx: 0, fz: 0, foot: -1, falling: false, hitN: 0, hits: [null, null, null, null], back: false });
  // inv: what you carry (every non-footwear weapon of the table); equip: the wheel's choice; act: the move playing
  // ('swing' | 'throw' | null), its clock (actT) and whether the button is still held at the wind-up (charging)
  const inv = {};
  for (const k in WEAPONS) if (!isFoot(k)) inv[k] = false;
  const S = { equip: 'none', inv, footKind: 'thong', feet: ['thong', 'thong'],
    act: null, actT: 0, stopT: 0, charging: false, btnDown: false, offer: null, offerD: Infinity, actKind: null, actFoot: -1, released: false, scanT: 0, near: false, flying: 0,
    actClip: null, actSeq: 0, combo: 0, queued: false,   // the clip of the move playing, a counter per start (the pose driver restarts on it), the combo step, the next one asked for
    drawnFoot: -1, drawnKind: null,                      // the thong / shoe drawn off a foot into the hand (the feet slot equipped)
    food: null,                                          // what you are eating (setFood): the wheel is just that
    stats: { thrown: 0, swings: 0, hits: 0, caught: 0, picked: 0 } };

  function place(kind, x, z, opts = {}) {
    let g = null;
    for (const it of ground) if (!it.on) { g = it; break; }
    if (!g) {   // full: reuse a non-home one (never a thrown thong: it's somebody's foot)
      for (const it of ground) if (!it.home && it.foot < 0) { g = it; break; }
      if (!g) return null;
    }
    g.on = true; g.kind = kind; g.x = x; g.z = z; g.y = opts.y ?? gY(x, z); g.ry = opts.ry || 0; g.lock = !!opts.lock; g.home = !!opts.home; g.foot = opts.foot ?? -1;
    S.scanT = 0;
    ev('ground', g);
    return g;
  }
  function take(g) { g.on = false; ev('ground', g); }
  // home spots (round King George Square): a taken one comes back once you are well away from it
  const homes = [];
  function addHome(kind, x, z, ry = 0) { const h = { kind, x, z, ry, g: null }; homes.push(h); h.g = place(kind, x, z, { home: true, ry }); return h; }
  function restock(px, pz) {
    for (const h of homes) {
      const g = h.g;
      if (g && g.on && g.home && g.kind === h.kind && g.x === h.x && g.z === h.z) continue;
      if (Math.hypot(h.x - px, h.z - pz) < TUNE.restockR) continue;
      h.g = place(h.kind, h.x, h.z, { home: true, ry: h.ry });
    }
  }

  /** the outfit's footwear (a WEAPONS id of kind 'footwear'): both feet shod again, any thrown ones on the ground gone */
  function setFootwear(kind) {
    S.footKind = isFoot(kind) ? kind : 'thong'; S.feet[0] = S.feet[1] = S.footKind;
    if (S.drawnFoot >= 0) { S.drawnKind = S.footKind; S.feet[S.drawnFoot] = null; }   // (the drawn one is of the new pair too)
    for (const g of ground) if (g.on && g.foot >= 0) take(g);
    for (const p of proj) if (p.on && p.foot >= 0) p.foot = -2;   // (in flight: lands as litter, not back on a foot)
    ev('feet', S.feet);
  }
  const shod = () => (S.feet[0] ? 1 : 0) + (S.feet[1] ? 1 : 0) + (S.drawnFoot >= 0 ? 1 : 0);   // (the drawn one counts: it is yours to throw)
  /** how many of a wheel slot you have (feet: on your feet or drawn into the hand) */
  function count(slot) { return slot === 'none' ? 1 : slot === 'feet' ? shod() : slot === 'food' ? (S.food ? 1 : 0) : S.inv[slot] ? 1 : 0; }
  /** a slot the wheel lists: always unarmed; the feet while shod; a weapon once you have it (a returning one while out);
   *  with food in the hand: the food alone */
  function listed(slot) {
    if (S.food) return slot === 'food';
    if (slot === 'food') return false;
    return slot === 'none' || count(slot) > 0 || (WEAPONS[slot]?.kind === 'returning' && S.flying > 0 && S.equip === slot);
  }
  // the feet slot: a thong / shoe drawn off a foot (the right first) into the hand, and put back
  function draw() {
    if (S.drawnFoot >= 0) return true;
    const f = S.feet[1] ? 1 : S.feet[0] ? 0 : -1;
    if (f < 0) return false;
    S.drawnFoot = f; S.drawnKind = S.feet[f]; S.feet[f] = null;
    ev('feet', S.feet);
    return true;
  }
  function undraw() {
    if (S.drawnFoot < 0) return;
    S.feet[S.drawnFoot] = S.drawnKind; S.drawnFoot = -1; S.drawnKind = null;
    ev('feet', S.feet);
  }
  /** the wheel's slots now, in order, into `out` (a fixed array: no allocation) -> how many */
  function slots(out) { let n = 0; for (const k of WHEEL) if (listed(k)) out[n++] = k; out.length = n; return n; }
  /** what is in the hand now (drawn): the equipped weapon you have, or the thong / shoe mid-throw */
  function inHand() {
    if (S.act === 'throw') return S.released ? null : S.actKind;
    if (S.drawnFoot >= 0) return S.drawnKind;
    return S.equip !== 'none' && S.equip !== 'feet' && S.equip !== 'food' && S.inv[S.equip] ? S.equip : null;
  }
  let handSeen = null;
  function handChanged() { const h = inHand(); if (h !== handSeen) { handSeen = h; ev('hold', h); } }
  /** the wheel: equip a slot (refused while mid-move) */
  function equip(slot) {
    if (!WHEEL.includes(slot) || S.act) return false;
    if (S.food) return slot === 'food';   // (eating: nothing else comes out)
    if (slot === 'food') return false;
    if (slot === 'feet') { if (!draw()) { ev('nofeet', S.footKind); return false; } }
    else undraw();
    S.equip = slot; ev('equip', slot); handChanged();
    return true;
  }
  /** food in the hand (src/wildlife/food.js: its kind, null when eaten / dropped / nicked): the hand is emptied for it
   *  and the wheel is just the food until it is gone */
  function setFood(kind) {
    const k = kind || null;
    if (k === S.food) return;
    S.food = k;
    if (k) { cancel(); undraw(); if (S.equip !== 'none') { S.equip = 'none'; ev('equip', 'none'); } handChanged(); }
    ev('food', k);
  }
  // nothing is collected by walking over it (2026-10-24, the owner): the nearest one you can take within TUNE.pickR is
  // OFFERED (S.offer: the prompt over it, "E — pick up cricket bat"); E (pickUp) takes it
  const takeable = g => g.on && (g.foot >= 0 ? !S.feet[g.foot] : g.foot !== -2 && S.inv[g.kind] === false);
  function pickupScan(px, pz) {
    let near = false, best = null, bd = TUNE.pickR;
    for (const g of ground) {
      if (!g.on) continue;
      const d = Math.hypot(g.x - px, g.z - pz);
      if (d < TUNE.nearR) near = true;
      if (d <= bd && takeable(g)) { bd = d; best = g; }
    }
    if (best !== S.offer) { S.offer = best; ev('offer', best); }
    S.offerD = best ? bd : Infinity;
    S.near = near;
    if (!near && homes.length) restock(px, pz);
  }
  /** E: take what is offered -> its kind, or null */
  function pickUp(pl) {
    if (pl) pickupScan(pl.x, pl.z);
    const g = S.offer;
    if (!g || !takeable(g)) return null;
    if (g.foot >= 0) { S.feet[g.foot] = g.kind; take(g); S.stats.picked++; ev('feet', S.feet); }
    else { S.inv[g.kind] = true; take(g); g.home = false; S.stats.picked++; handChanged(); }
    const k = g.kind;
    S.offer = null; S.offerD = Infinity; ev('offer', null); ev('picked', k);
    if (pl) pickupScan(pl.x, pl.z);
    return k;
  }

  function freeProj() { for (const p of proj) if (!p.on) return p; return null; }
  function launch(kind, pl, foot = -1) {
    const p = freeProj(); if (!p) return null;
    const fx = Math.sin(pl.heading), fz = Math.cos(pl.heading), py = pl.y || 0, H = pl.hand;
    p.on = true; p.kind = kind; p.t = 0; p.hitN = 0; p.falling = false; p.back = false; p.spin = 0;
    for (let k = 0; k < p.hits.length; k++) p.hits[k] = null;
    p.fx = fx; p.fz = fz; p.ox = pl.x; p.oz = pl.z; p.foot = foot;
    if (H && H.ok) { p.x = H.x; p.y = H.y; p.z = H.z; } else { p.x = pl.x + fx * 0.4; p.z = pl.z + fz * 0.4; p.y = py + 1.7; }
    const W = WEAPONS[kind];
    if (W.kind !== 'returning') { const T = W.fly || FLY_FOOT; p.vx = fx * T.speed; p.vz = fz * T.speed; p.vy = T.up; }
    else p.vx = p.vy = p.vz = 0;
    S.flying++; S.stats.thrown++;
    ev('launch', p);
    return p;
  }
  /** the use button pressed with a weapon out: start the swing / throw of what is equipped, and hold it at its
   *  wind-up until release(). -> true when a move starts */
  function startSwing(e, i, charging) {
    const C = WEAPONS[e].clips.combo?.[i] || WEAPONS[e].clips;
    S.act = 'swing'; S.combo = i; S.queued = false; S.actT = 0; S.actKind = e; S.actFoot = -1; S.released = false;
    S.charging = charging; S.actClip = C.use; S.actSeq++; S.stats.swings++;
    ev('swing', e);
  }
  function use() {
    S.btnDown = true;
    if (S.food) return false;
    const e = S.equip;
    if (S.act) {   // mid-swing, after the impact: the next swing of the combo is asked for
      if (S.act === 'swing' && !S.queued) {
        const W = WEAPONS[S.actKind], L = W.clips.combo;
        if (L && S.combo < L.length - 1 && S.actT >= L[S.combo].impact) { S.queued = true; return true; }
      }
      return false;
    }
    if (e === 'none' || e === 'food') return false;
    if (e !== 'feet') {
      const W = WEAPONS[e];
      if (!W) return false;
      if (!S.inv[e]) { if (W.kind === 'returning') ev('empty', e); return false; }
      if (W.kind === 'melee') { startSwing(e, 0, true); return true; }
      S.charging = true; S.actT = 0; S.actKind = e; S.actFoot = -1; S.released = false; S.actClip = W.clips.use; S.actSeq++;
      S.act = 'throw'; ev('throw', e);
      return true;
    }
    // feet: the drawn thong / shoe (drawn now if the hand is empty) is cocked; it leaves the hand at release
    if (!draw()) { ev('nofeet', S.footKind); return false; }
    S.act = 'throw'; S.actT = 0; S.actKind = S.drawnKind; S.actFoot = S.drawnFoot; S.released = false; S.charging = true;
    S.actClip = WEAPONS[S.actKind].clips.use; S.actSeq++;
    ev('throw', S.actKind); handChanged();
    return true;
  }
  /** the use button let go: the held wind-up continues into the strike / throw (a no-op when nothing is held) */
  function release() { S.btnDown = false; if (!S.charging) return false; S.charging = false; if (S.act) ev('letgo', S.act); return true; }
  /** the drop key: put the equipped weapon down at your feet (out of the inventory) */
  function drop(pl) {
    const k = S.equip;
    if (S.act || k === 'none' || k === 'feet' || !S.inv[k]) return false;
    S.inv[k] = false;
    place(k, pl.x + Math.sin(pl.heading) * 0.6, pl.z + Math.cos(pl.heading) * 0.6, { ry: pl.heading });
    S.equip = 'none';
    ev('equip', 'none'); handChanged(); ev('dropped', k);
    return true;
  }

  function hitOnce(p, kind, phase) {
    const W = WEAPONS[kind], T = W.fly || FLY_FOOT;
    const dl = Math.hypot(p.vx, p.vz) || 1;
    const ret = W.kind === 'returning';
    const dx = !ret ? p.vx / dl : p.back ? -p.fx : p.fx, dz = !ret ? p.vz / dl : p.back ? -p.fz : p.fz;
    const o = ctx.strike ? ctx.strike(p.x, p.y, p.z, T.hitR, dx, dz, kind, phase, p.hits) : null;
    if (!o) return null;
    if (p.hitN < p.hits.length) p.hits[p.hitN++] = o;
    S.stats.hits++;
    ev('hit', kind, p);
    return o;
  }
  function land(p) {
    p.on = false; S.flying--;
    place(p.kind, p.x, p.z, { ry: p.spin, foot: p.foot });
    if (S.equip === p.kind && !S.inv[p.kind]) { S.equip = 'none'; ev('equip', 'none'); }   // (out of the hand for good: unarmed)
    ev('landed', p);
  }
  function stepThrown(p, dt) {
    const T = WEAPONS[p.kind].fly || FLY_FOOT;
    p.t += dt;
    p.vy -= T.g * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
    p.spin += T.spin * dt;
    const gy = gY(p.x, p.z);
    if (!p.falling && p.y > gy + 0.2 && hitOnce(p, p.kind, 'out')) { p.falling = true; p.vx *= -0.15; p.vz *= -0.15; p.vy = Math.min(p.vy, 1); }
    if (p.y <= gy + 0.02 || p.t > T.life) { p.y = gy + 0.02; land(p); }
  }
  function stepReturning(p, dt, pl) {
    const B = WEAPONS[p.kind].fly;
    p.t += dt;
    const th = (p.t / B.T) * Math.PI * 2;
    // the loop: out along the throw and curving right, back round on the left; the return bends in to where you are
    const along = B.reach * (1 - Math.cos(th)) / 2, side = B.side * Math.sin(th);
    const rx = p.fz, rz = -p.fx;   // the thrower's right
    let x = p.ox + p.fx * along + rx * side, z = p.oz + p.fz * along + rz * side;
    if (th > Math.PI) {   // (it bends back to you if you moved a little since the throw; walk well off and it lands)
      const hx = pl.x - p.ox, hz = pl.z - p.oz, hl = Math.hypot(hx, hz), k = ss((th - Math.PI) / Math.PI) * (hl > B.home ? B.home / hl : 1);
      x += hx * k; z += hz * k;
    }
    p.vx = (x - p.x) / (dt || 1); p.vz = (z - p.z) / (dt || 1);
    p.x = x; p.z = z;
    const gy = gY(x, z);
    p.y = Math.max(gy + 0.4, (pl.y || gy) + B.y + 0.6 * Math.sin(th * 0.5));
    p.spin += B.spin * dt;
    if (!p.back && th > Math.PI) { p.back = true; p.hitN = 0; for (let k = 0; k < p.hits.length; k++) p.hits[k] = null; ev('turn', p); }
    hitOnce(p, p.kind, p.back ? 'back' : 'out');
    if (th > Math.PI * 1.3 && Math.hypot(pl.x - x, pl.z - z) < B.catchR) {
      p.on = false; S.flying--;
      S.inv[p.kind] = true; S.stats.caught++; ev('caught', p); handChanged();
      return;
    }
    if (th >= Math.PI * 2) { p.y = gy + 0.02; land(p); }
  }
  function stepAct(dt, pl) {
    if (S.stopT > 0) { S.stopT -= dt; return; }   // hit-stop: the swing holds a beat on contact
    const W = WEAPONS[S.actKind], C = S.act === 'swing' ? (W.clips.combo?.[S.combo] || W.clips) : W.clips;
    const was = S.actT;
    let t = S.actT + dt;
    if (S.charging && C.hold != null && t >= C.hold) t = C.hold;   // the wind-up held while the button is down
    S.actT = t;
    if (S.act === 'swing') {
      const M = W.melee || TUNE.bat;
      if (was < C.impact && t >= C.impact) {
        const fx = Math.sin(pl.heading), fz = Math.cos(pl.heading), r = M.reach;
        const o = ctx.strike ? ctx.strike(pl.x + fx * r * 0.55, (pl.y || 0) + 1.1, pl.z + fz * r * 0.55, r * 0.6, fx, fz, S.actKind, 'swing', null) : null;
        if (o) { S.stats.hits++; S.stopT = M.stop; ev('hit', S.actKind, null); } else ev('miss', S.actKind);
      }
      if (S.queued && t >= (C.chain ?? C.dur)) { startSwing(S.actKind, S.combo + 1, S.btnDown); return; }   // the combo: the next swing (loaded while the button is still down)
      if (t >= C.dur) { S.act = null; S.charging = false; S.combo = 0; S.queued = false; S.actClip = null; ev('done', 'swing'); }
      return;
    }
    if (!S.released && t >= C.release) {
      S.released = true;
      if (S.actFoot < 0) S.inv[S.actKind] = false; else { S.drawnFoot = -1; S.drawnKind = null; }
      launch(S.actKind, pl, S.actFoot);
      ev('release', S.actKind); handChanged();
    }
    if (t >= C.dur) {
      S.act = null; S.charging = false; S.actClip = null;
      if (S.equip === 'feet') draw();   // (the other one comes to the hand; none left: the slot stays, the key says so)
      handChanged(); ev('done', 'throw');
    }
  }
  /** cancel a move (knocked down, got in a car): a thong mid-wind-up stays drawn (update puts it back when you are
   *  off your feet) */
  function cancel() {
    S.charging = false; S.queued = false;
    if (!S.act) return;
    S.act = null; S.combo = 0; S.actClip = null; handChanged();
  }

  /** pl: { x, y, z, heading, onFoot, hand: { ok, x, y, z } (the hand bone, world) } */
  function update(dt, pl) {
    if (S.act) { if (pl.onFoot === false) cancel(); else stepAct(dt, pl); }
    if (pl.onFoot === false && S.drawnFoot >= 0) { undraw(); handChanged(); }   // (in a car, down: the thong back on its foot)
    if (S.flying > 0) for (const p of proj) if (p.on) (WEAPONS[p.kind].kind === 'returning' ? stepReturning(p, dt, pl) : stepThrown(p, dt));
    if (pl.onFoot === false && S.offer) { S.offer = null; S.offerD = Infinity; ev('offer', null); }
    S.scanT -= dt;
    if (S.scanT <= 0 && pl.onFoot !== false) { S.scanT = S.near ? TUNE.scanGap * 0.4 : TUNE.scanGap; pickupScan(pl.x, pl.z); }
  }
  /** true while anything needs a per-frame update (something in the hand, flying or mid-move) */
  function busy() { return !!inHand() || S.flying > 0 || !!S.act; }
  /** the save (src/savegame.js could keep this): { bat, boomerang, ... } -> restore */
  function restore(inv) { for (const k in S.inv) S.inv[k] = !!inv?.[k]; handChanged(); }

  return { S, ground, proj, homes, addHome, place, setFootwear, shod, count, listed, slots, inHand, equip, use, release, drop, cancel, update, busy, pickUp,
    pickupScan, restore, setFood, draw, undraw, get equipped() { return S.equip; } };
}

/** another player's thrown weapon, as this screen draws it (online: src/sim/net.js THROW - their game does the hits; this
 *  one only flies it). g: { kind, x, y, z, ox, oy, oz, fx, fz, vx, vy, vz, t, spin, on } from startGhost; -> false when it
 *  is down (a thong / shoe on the ground, the boomerang back round its loop). No allocation. */
export function startGhost(g, kind, x, y, z, heading) {
  const W = WEAPONS[kind]; if (!W) return false;
  g.on = true; g.kind = kind; g.t = 0; g.spin = 0; g.x = g.ox = x; g.y = g.oy = y; g.z = g.oz = z;
  g.fx = Math.sin(heading); g.fz = Math.cos(heading);
  if (W.kind === 'returning') { g.vx = g.vy = g.vz = 0; }
  else { const T = W.fly || FLY_FOOT; g.vx = g.fx * T.speed; g.vz = g.fz * T.speed; g.vy = T.up; }
  return true;
}
const _gp = { x: 0, z: 0 };
export function stepGhost(g, dt, gY) {
  if (!g.on) return false;
  const W = WEAPONS[g.kind];
  g.t += dt;
  if (W.kind === 'returning') {
    const B = W.fly;
    boomerangAt(g.t, g.fx, g.fz, _gp, B);
    const x = g.ox + _gp.x, z = g.oz + _gp.z, th = (g.t / B.T) * Math.PI * 2;
    g.vx = (x - g.x) / (dt || 1); g.vz = (z - g.z) / (dt || 1); g.x = x; g.z = z;
    const gy = gY ? gY(x, z) : 0;
    g.y = Math.max(gy + 0.4, (g.oy - 1.7 + B.y) + 0.6 * Math.sin(th * 0.5));
    g.spin += B.spin * dt;
    if (th >= Math.PI * 2) g.on = false;
    return g.on;
  }
  const T = W.fly || FLY_FOOT;
  g.vy -= T.g * dt; g.x += g.vx * dt; g.y += g.vy * dt; g.z += g.vz * dt; g.spin += T.spin * dt;
  const gy = gY ? gY(g.x, g.z) : 0;
  if (g.y <= gy + 0.02 || g.t > T.life) { g.y = gy + 0.02; g.on = false; }
  return g.on;
}

/** the boomerang's path at time t (tests / the trail): out and back to the origin when the thrower stays put */
export function boomerangAt(t, fx, fz, out, B = WEAPONS.boomerang.fly) {
  const th = (t / B.T) * Math.PI * 2;
  const along = B.reach * (1 - Math.cos(th)) / 2, side = B.side * Math.sin(th);
  out.x = fx * along + fz * side; out.z = fz * along - fx * side;
  return out;
}
