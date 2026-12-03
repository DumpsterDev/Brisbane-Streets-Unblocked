// The unlocked Metro's HOVER (src/metro/unlock.js): one button, after the hovering-car stunt the owner showed us - thruster
// jets straight down and a cloud of vapour on the ground beneath. Tap (F; the phone's HOVER button): it rises smoothly
// (RISE s) to ONE height (HEIGHT m: over the street trees); tap again: it comes down and lands. In between you drive it
// exactly as on the road (busjack.js driveVehicle: the same keys, camera, handling, walls and buildings), only lifted
// and a little faster: the traffic, parked cars and people pass underneath, the river doesn't take it, a footbridge or
// an awning is far below it, and where a road deck stands higher than it (a motorway ramp, a bridge) it climbs over the
// deck and comes back down after. It won't set down on the open river or on top of a deck. No three.js.
//
// HEIGHT, measured (2026-10-20, tools/metro/treeheights.mjs: a top-down GPU height map of the baked city's tree crowns
// over every car lane of the CBD streets near the start, the lane +-1.3 m, every metre; leaf cards counted as whole
// squares, so a little high): crown tops median 11.6 m, 90 % under 14.4 m, 95 % under 15.1 m, the highest 17.9 (Ann
// St); Adelaide St 11.0 / 13.6 / 14.7. The underside sits at HEIGHT + 0.3 = 15.8 m: 1.4 m over nine crowns in ten,
// over 95 % of them. (Footbridges top out at 8.35 m, awnings ~4.5 m, the Riverside Expressway's barriers ~10 m.)
//
//   createHover(env) -> { toggle(car) -> 'up' | 'down' | 'water' | 'deck' | null, setWant(car, up), land(car), pre(car), post(dt, car), lift(car), stats }
//   online (protocol 11): the driver's screen sends wantsUp(car) at the wheel; the room (server/room.mjs) and a replayed
//   correction (src/multiplayer/online.js) follow it with setWant, then pre / drive / post as here - the lift is the room's,
//   on the record as the car's y, so everyone sees the same height
//   env: { canLand?(x, z) -> bool (false: the open river), deckTop?(x, z, yMax) -> the highest deck surface at or under
//          yMax (-Infinity: none; src/osm/decks.js topBelow), time?() (s, for the bob) }
//   pre(car)        before the car is driven: its y back to the road's (driveVehicle measures decks from there)
//   post(dt, car)   after: the lift added (car.y = the road + the lift), car.elevated / car.lift / car.maxV set
// car.hover = { t: 0..1 (how far up), dir: +1 rising / -1 coming down / 0, yG: the road's y, over: the extra climb over a
// deck (m) } on the car itself.
export const HOVER = Object.freeze({ height: 15.5, rise: 2.6, bob: 0.1, clear: 1.2, maxV: 36, deckGap: 0.9, climb: 6 });

const smooth = t => t * t * (3 - 2 * t);

export function createHover(env = {}) {
  const stats = { ups: 0, downs: 0, refused: 0, climbs: 0 };
  const st = car => car.hover || (car.hover = { t: 0, dir: 0, yG: NaN, over: 0 });
  // a deck in the way of the body at this height (its surface between the road and the roof): how far over it to go
  function deckOver(car, yG, lift) {
    if (!env.deckTop) return 0;
    const top = env.deckTop(car.x, car.z, yG + lift + 3.4);
    return top > yG + 1 && top + HOVER.deckGap > yG + lift ? top + HOVER.deckGap - yG - lift : 0;
  }
  function toggle(car) {
    if (!car || car.type !== 'metro') return null;
    const H = st(car);
    const up = H.dir > 0 || (H.dir === 0 && H.t >= 1);
    if (up) {
      if (env.canLand && !env.canLand(car.x, car.z)) { stats.refused++; return 'water'; }
      if (env.deckTop && Number.isFinite(H.yG) && env.deckTop(car.x, car.z, H.yG + (car.lift || 0)) > H.yG + 1) { stats.refused++; return 'deck'; }
      H.dir = -1; stats.downs++; return 'down';
    }
    H.dir = 1; stats.ups++; return 'up';
  }
  function pre(car) {
    const H = car?.hover;
    if (H && (H.t > 0 || H.dir) && Number.isFinite(H.yG)) car.y = H.yG;
  }
  function post(dt, car) {
    const H = car?.hover;
    if (!H || (!H.t && !H.dir)) { if (car) { car.lift = 0; if (car.maxV === HOVER.maxV) car.maxV = undefined; } return 0; }
    if (Number.isFinite(car.y)) H.yG = car.y;
    if (H.dir) {
      H.t += H.dir * dt / HOVER.rise;
      if (H.t >= 1) { H.t = 1; H.dir = 0; } else if (H.t <= 0) { H.t = 0; H.dir = 0; }
    }
    const tm = env.time ? env.time() : 0;
    let lift = HOVER.height * smooth(H.t) + (H.t >= 1 ? Math.sin(tm * 1.9) * HOVER.bob : 0);
    // over a deck higher than it: climb over (at most `climb` m/s), and back down after it
    const want = H.t > 0 ? deckOver(car, H.yG, lift) : 0, k = HOVER.climb * dt;
    const o0 = H.over || 0;
    H.over = want > o0 ? Math.min(want, o0 + k) : Math.max(want, o0 - k);
    if (H.over > 0.05 && !(o0 > 0.05)) stats.climbs++;
    lift += H.over;
    car.lift = lift;
    car.y = H.yG + lift;
    car.elevated = lift > HOVER.clear;                 // (over the cars and the people: they pass underneath)
    car.maxV = H.t >= 1 ? HOVER.maxV : undefined;      // (a little quicker in the air: nothing to roll on)
    if (!H.t) { car.lift = 0; car.y = H.yG; car.elevated = false; H.over = 0; car.maxV = undefined; }
    return lift;
  }
  /** set down where it is, at once (its driver got out while it hovered: a parked Metro doesn't float) */
  function land(car) {
    const H = car?.hover; if (!H) return;
    H.t = 0; H.dir = 0; H.over = 0;
    if (Number.isFinite(H.yG)) car.y = H.yG;
    car.lift = 0; car.elevated = false; if (car.maxV === HOVER.maxV) car.maxV = undefined;
  }
  return { toggle, setWant: (car, up) => setWant(car, up), land, pre, post, stats, lift: car => car?.lift || 0, hovering: car => !!car?.hover && (car.hover.t > 0 || !!car.hover.dir) };
}
/** is the Metro wanted up (rising, or up and staying)? - what its driver's screen sends at the wheel (online: the input's hold bit) */
export const wantsUp = car => { const H = car?.hover; return !!H && (H.dir > 0 || (H.dir === 0 && H.t >= 1)); };
/** online (the room, and a replayed correction): follow the driver's want - up starts it rising, down starts it down; the
 *  refusals (the river, a deck) are the driver's screen's (toggle): a want it refused never comes */
export function setWant(car, up) {
  if (!car || car.type !== 'metro') return;
  const H = car.hover || (up ? (car.hover = { t: 0, dir: 0, yG: NaN, over: 0 }) : null); if (!H) return;
  const now = wantsUp(car);
  if (up && !now) H.dir = 1; else if (!up && now) H.dir = -1;
}
