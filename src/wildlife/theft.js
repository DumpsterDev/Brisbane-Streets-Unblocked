// Lunch on a bench (or standing about with a sandwich / a carton of hot chips) is never safe in Brisbane: a bin
// chicken, a magpie, a crow - or a seagull at South Bank - sneaks up, has a good look, snatches it and flies off; the
// person has a go at it, and someone nearby has a laugh. Pure (no three.js): it hands out meals and runs the thief.
//   createMeals({ rng }) -> { step(dt, world) -> events, meals, force(eater, world) }
//   world: { eaters: [{key, x, z, heading, sitting, ok, ref}], birds (src/wildlife/birds.js), player {x, z}, day,
//            fly(bird, {x, y, z}, after), groundY, spot(x, z, r), southBank(x, z) }
// Each meal can be stolen at most once (meal.tried): a thief that's shooed off doesn't come back for that one.
// createSnatch (below, 2026-10-23): the same thieving for YOUR food - the bin chickens harass you, lunge, and you GUARD.
import { fly, dropTask } from './birds.js';

export const MEAL = {
  check: [14, 28],            // s between looks for someone to have lunch
  max: 2,                     // meals going at once (near the player)
  near: [6, 45],              // m from the player
  dur: [40, 90],              // s a meal lasts
  tryAt: [6, 22],             // s into the meal before a bird has a go
  chance: 0.6,                // share of meals a bird has a go at
  reach: 40,                  // m: birds this close walk / fly over; else the nearest within `call` flies in
  call: 140,
  eye: [1.1, 2.0],            // s eyeing it off at their feet
  shoo: 2.2,                  // m: you this close to the thief and it's off (meal saved)
  carry: [18, 34],            // m it flies off with it
  kinds: ['sandwich', 'chips'],
};
const rr = (R, [a, b]) => a + R() * (b - a);

export function createMeals({ rng = Math.random } = {}) {
  const R = rng;
  let checkT = rr(R, MEAL.check), seq = 0;
  const meals = [];
  const stats = { meals: 0, tries: 0, stolen: 0, shooed: 0, eaten: 0 };

  function thiefFor(m, world) {
    const sb = world.southBank?.(m.x, m.z);
    const pref = sb ? ['gull', 'ibis'] : ['ibis', 'magpie', 'crow', 'currawong'];
    let best = null, bs = Infinity;
    for (const b of world.birds) {
      if (b.task || b.loot || b.mode === 'carry' || b.mode === 'eatloot' || b.swooper) continue;
      if (b.mode === 'perch' && b.t > 1e8) continue;                   // (roosting for the night)
      const k = pref.indexOf(b.species); if (k < 0) continue;
      const d = Math.hypot(b.x - m.x, b.z - m.z);
      if (d > MEAL.call) continue;
      const s = d + k * 25;
      if (s < bs) { bs = s; best = b; }
    }
    return best;
  }
  function begin(e, world, force = false) {
    const m = { id: ++seq, eater: e, key: e.key, x: e.x, z: e.z, kind: e.kind || MEAL.kinds[Math.floor(R() * MEAL.kinds.length)], t: 0,
      dur: rr(R, MEAL.dur), tryAt: force ? 0.5 : rr(R, MEAL.tryAt), willTry: force || R() < MEAL.chance, tried: false, thief: null, state: 'eating' };
    meals.push(m); stats.meals++;
    return m;
  }
  function end(m, ev, why) {
    m.state = 'over'; m.why = why;
    if (m.thief && m.thief.task?.meal === m && !m.thief.loot) dropTask(m.thief);   // (off its sneak / hold too: not a goto with no task)
    ev.push({ type: 'over', meal: m, why });
    meals.splice(meals.indexOf(m), 1);
  }

  const ev = [], live = [];
  function step(dt, world) {
    ev.length = 0;
    if (!meals.length && (checkT - dt) > 0) { checkT -= dt; return ev; }   // (nothing going on: no work)
    // ---- a new meal: someone sitting (or standing about) near the player, by day
    if ((checkT -= dt) <= 0) {
      checkT = rr(R, MEAL.check);
      if (world.day && meals.length < MEAL.max) {
        const P = world.player;
        const cand = world.eaters.filter(e => e.ok && !meals.some(m => m.key === e.key) && (() => { const d = Math.hypot(e.x - P.x, e.z - P.z); return d >= MEAL.near[0] && d <= MEAL.near[1]; })());
        cand.sort((a, b) => (b.sitting - a.sitting) || (R() - 0.5));
        const e = cand[0];
        if (e) ev.push({ type: 'meal', meal: begin(e, world) });
      }
    }
    live.length = 0; for (const m of meals) live.push(m);
    for (const m of live) {
      m.t += dt;
      const e = world.find ? world.find(m.key) : m.eater;
      if (!e || !e.ok) { end(m, ev, 'gone'); continue; }
      m.x = e.x; m.z = e.z; m.eater = e;
      const b = m.thief;
      switch (m.state) {
        case 'eating': {
          if (m.t >= m.dur) { stats.eaten++; end(m, ev, 'eaten'); break; }
          if (m.willTry && !m.tried && m.t >= m.tryAt && world.day) {
            const th = thiefFor(m, world);
            m.tried = true;                                  // (one go per meal, whatever happens)
            if (!th) break;
            stats.tries++;
            m.thief = th; m.state = 'approach';
            // the spot: just in front of them (their feet), a little to one side
            const hd = e.heading || 0, side = R() < 0.5 ? -1 : 1;
            const at = { x: e.x + Math.sin(hd) * 0.75 + Math.cos(hd) * side * 0.25, z: e.z + Math.cos(hd) * 0.75 - Math.sin(hd) * side * 0.25 };
            m.at = at;
            const d = Math.hypot(th.x - e.x, th.z - e.z);
            // from further off it flies in and lands a few metres away, then does the sneaking on foot
            const task = { meal: m, x: at.x, z: at.z, sneak: true, face: { x: e.x, z: e.z }, hold: rr(R, MEAL.eye), bold: true, after: 'goto' };
            th.task = task;
            if (d > 8 || th.mode === 'perch') {
              const a = Math.atan2(th.x - e.x, th.z - e.z), r0 = 3 + R() * 2.5;
              let land = null;
              for (let k = 0; k < 6 && !land; k++) { const aa = a + (R() - 0.5) * 1.2 * k, x = e.x + Math.sin(aa) * r0, z = e.z + Math.cos(aa) * r0; if (world.ok(x, z)) land = { x, z }; }
              land = land || { x: at.x, z: at.z };
              fly(th, { x: land.x, y: world.groundY(land.x, land.z), z: land.z });
            } else { th.mode = 'goto'; }
            ev.push({ type: 'approach', meal: m, bird: th });
          }
          break;
        }
        case 'approach': {
          const tk = b.task;
          if (!tk || tk.failed || tk.meal !== m) { stats.shooed++; ev.push({ type: 'shooed', meal: m, bird: b, why: tk?.failed || 'lost' }); m.state = 'eating'; m.thief = null; break; }
          // you walking up on it: off it goes, and lunch is saved (no second go at this one)
          const P = world.player, dp = Math.hypot(P.x - b.x, P.z - b.z);
          if (dp < MEAL.shoo) { tk.failed = 'shooed'; break; }
          if (b.mode === 'hold' && b.t <= 0) {
            // the snatch
            b.loot = m.kind; b.task = { meal: m, carrying: true };
            const away = Math.atan2(b.x - m.x, b.z - m.z) + (R() - 0.5) * 1.4, dist = rr(R, MEAL.carry);
            let dest = null;
            for (let k = 0; k < 8 && !dest; k++) {
              const a = away + (k % 2 ? 1 : -1) * k * 0.35, x = m.x + Math.sin(a) * dist, z = m.z + Math.cos(a) * dist;
              if (world.ok(x, z)) dest = { x, z };
            }
            dest = dest || world.spot(b.home.x, b.home.z, 10) || { x: b.home.x, z: b.home.z };
            fly(b, { x: dest.x, y: world.groundY(dest.x, dest.z), z: dest.z });
            b.mode = 'carry';
            stats.stolen++;
            m.state = 'stolen'; m.t2 = 0;
            ev.push({ type: 'snatch', meal: m, bird: b });
          }
          break;
        }
        case 'stolen': {
          m.t2 += dt;
          if (m.t2 > 6) end(m, ev, 'stolen');
          break;
        }
      }
    }
    return ev;
  }
  return {
    step, meals, stats,
    /** lunch for this eater now, and a bird after it in a moment (debug / demo) */
    force(e, world) {
      const m = begin(e, world, true);
      return m;
    },
    clear() { for (const m of [...meals]) end(m, [], 'cleared'); },
  };
}

// ---------------------------------------------------------------- your food (2026-10-23)
// You pick up food (a pie, chips, a snag, a sanga, a kebab) with bin chickens about, and they are onto it: a few come
// over (walk, or fly in and land), stand round you eyeing it off, hop and flap about; one at a time has a go - it closes
// in, winds up (a squawk, the neck drawn back, wings half open: the telegraph) and lunges for it. GUARD in time (you
// hunch over it) and it misses: it squawks, flies up and round and tries again after a while. Too slow and it has it:
// off it flies with your lunch, the rest after it. Eat it (or hold on long enough: you eat it anyway) and it's over.
// Fair and readable: the telegraph, one lunge at a time, a cooldown between goes, a cap on how many harass you.
//   const S = createSnatch({ rng, max })
//   S.start(kind) / S.stop(why)                    you have food / it's gone (eaten, put away, a car, a mission)
//   S.step(dt, world) -> events [{ type, bird?, ... }] ('notice' 'approach' 'windup' 'lunge' 'miss' 'snatch' 'eaten' 'over')
//   world: { birds, player: { x, z, heading, ok }, guard (true while you guard), groundY, ok(x, z), spot(x, z, r) }
//   S.eat() -> true when it starts the eating (1 s; no lunges then); S.state: null | { kind, t, ... }
// (2026-10-23, the owner: "make them AGGRESSIVE" - they flap in, wind up fast, lunge again and again with short
//  cooldowns, peck you when you don't shoo, chase you, and get worse the longer you hold it)
export const SNATCH = {
  notice: 26,                 // m: ibises this close notice your food
  recruit: 0.4,               // s between looks for another one
  max: 3,                     // harassing you at once at first (phones: 2) ...
  maxE: 5,                    // ... and once it's escalated (phones: 3)
  escalate: 25,               // s holding food to the worst of it: more birds, faster wind-ups, more in a wave
  flapIn: 4,                  // m: a recruit farther than this flaps in (a short flight), not a walk
  ring: [1.9, 2.6],           // m: where they stand round you
  first: [1.6, 2.4],          // s after you pick it up before the first go
  gap: [0.8, 1.6],                // s between waves (shorter as it escalates)
  close: 1.05,                // m: the striker's last step in, in front of you (your right hand)
  closeT: 2.2,                // s to get there, or it gives up this go
  windup: 0.45,               // s: the telegraph (the SHOO window) - ...
  windupE: 0.38,              // ... down to this, escalated
  strike: 3,                  // birds going for it in one wave (lite 2; +1 escalated)
  stagger: [0.25, 0.5],       // s between them joining the wave
  lunge: 0.26,                // s: the flapping leap, the bill driven to the food in your hand; resolved at the end
  reach: 1.2,                 // m along the ground the leap can carry it
  lift: 0.8,                  // m up off the ground (wings beating) to get the bill to your hand
  contact: 0.15,              // m: the bill tip this close to the food or nothing is taken (it's short: a miss)
  missAway: [2.5, 4],           // m it flies off round you after a miss (straight back for another go)
  peckAway: [1.6, 2.6],       // m it hops back after pecking you
  peck: [3, 6],               // health a peck takes (src/wildlife/theft.js peckDamage: never below hpFloor)
  hpFloor: 25,                // the pecks stop here: annoying, never deadly
  snatchP: [0.3, 0.6],        // an unshooed lunge takes the food (the rest: a peck) - more as it escalates
  chase: 28,                  // m from where you picked it up: past this they give up on you
  chaseFly: 5,                // m behind its spot round you: a harasser flaps after you
  carry: [20, 32],            // m it flies off with your food
  eatT: 1.0,                  // s eating it
  autoEat: Infinity,          // s holding it before you eat it anyway: never (2026-10-24, the owner: "persistent" -
                              // they only give up when you eat it, outrun them or get in a vehicle)
  hop: [3, 5],                // s between a harasser's hops / flaps to another spot round you
  leave: 34,                  // m: you this far from a harasser and it gives up
};
// the food in your hand (world.hand: {x, y, z} from the hand prop, food.js) - or, without one (the tests), about where
// a right hand holds it: in front, to the right, a metre up
const _H = { x: 0, y: 0, z: 0 }, _T = { x: 0, y: 0, z: 0 };
function handAt(world, P, fx, fz) {
  const h = world.hand;
  if (h && h.ok) { _H.x = h.x; _H.y = h.y; _H.z = h.z; } else { _H.x = fx; _H.z = fz; _H.y = world.groundY(fx, fz) + 1.0; }
  return _H;
}
// the bill tip relative to the bird's feet (world axes) as it's drawn: world.billTip(b, out) (food.js: rig.js's
// ibisBillTip and the body's turn), or about 0.5 m up and 0.5 m ahead
function tipOff(world, b) {
  if (world.billTip) return world.billTip(b, _T);
  _T.x = Math.sin(b.heading) * 0.5; _T.z = Math.cos(b.heading) * 0.5; _T.y = 0.5; return _T;
}
/** a peck's damage: `raw` (3-6) but never taking you below hpFloor; none when hp is already there */
export function peckDamage(hp, raw, floor = SNATCH.hpFloor) { return Math.max(0, Math.min(Math.round(raw), Math.floor((hp ?? 0) - floor))); }
/** how worked up they are, 0..1, from how long you've held the food */
export const escalation = age => Math.min(1, Math.max(0, age / SNATCH.escalate));
export function createSnatch({ rng = Math.random, max = SNATCH.max, maxE = SNATCH.maxE, strike = SNATCH.strike } = {}) {
  const R = rng;
  let S = null, seq = 0;
  const stats = { started: 0, attempts: 0, misses: 0, snatched: 0, eaten: 0, recruited: 0, peak: 0, pecks: 0, outran: 0 };
  const evs = [];
  // (b.taken: online, another player's game runs it - relayed: src/wildlife/online.js)
  const free = b => b.species === 'ibis' && !b.task && !b.taken && !b.loot && b.mode !== 'carry' && b.mode !== 'eatloot' && !b.swooper && !(b.mode === 'perch' && b.t > 1e8);
  function release(b, after) {
    if (!b) return;
    b.sk = null;
    if (b.task?.snatch === S || b.task?.snatch) { b.task = null; b.pose = null; }
    if (b.mode === 'goto' || b.mode === 'hold') { b.mode = 'forage'; b.act = 'look'; b.t = 0.5; b.v = 0; }
    if (after) after(b);
  }
  function stop(why = 'over') {
    if (!S) return null;
    const s = S; S = null;
    for (const b of s.birds) if (b !== s.thief) release(b);
    evs.push({ type: 'over', why, kind: s.kind, id: s.id });
    return s;
  }
  function start(kind) {
    if (S) stop('swap');
    S = { id: ++seq, kind, t: 0, age: 0, lastWind: -9, ox: null, oz: 0, birds: [], strikers: [], waveN: 0, nextT: 0, striker: null, phase: null, pt: 0, cool: SNATCH.first[0] + R() * (SNATCH.first[1] - SNATCH.first[0]),
      recruitT: 0.2, eating: 0, noticed: false, misses: 0, thief: null };
    stats.started++;
    return S;
  }
  // a spot round the player for harasser i of n (front-ish arc, so you can see them)
  function slot(b, P, i, n) {
    const a = (P.heading || 0) + (i - (n - 1) / 2) * 1.05 + (b.slotJit || 0), r = b.slotR || 2.5;
    return { x: P.x + Math.sin(a) * r, z: P.z + Math.cos(a) * r };
  }
  function step(dt, world) {
    evs.length = 0;
    if (!S) return evs;
    const P = world.player, s = S;
    if (!world.guard) s.t += dt;                 // (standing there shooing them off: the eat-it-anyway clock stops)
    s.age += dt;                                 // (and they get worse the longer it's out: escalation)
    if (!P.ok) { stop('away'); return evs; }
    if (s.ox === null) { s.ox = P.x; s.oz = P.z; }
    // the chase: run far enough from where you picked it up and they give up on you
    if (s.eating <= 0 && Math.hypot(P.x - s.ox, P.z - s.oz) > SNATCH.chase) { stats.outran++; evs.push({ type: 'outran', kind: s.kind }); stop('outran'); return evs; }
    const E = escalation(s.age), cap = Math.round(max + (Math.max(max, maxE) - max) * E), waveMax = strike + (E >= 0.6 ? 1 : 0);
    // eating: a second's munching, then it's gone
    if (s.eating > 0) { s.eating -= dt; if (s.eating <= 0) { stats.eaten++; evs.push({ type: 'eaten', kind: s.kind }); stop('eaten'); return evs; } }
    else if (s.t >= SNATCH.autoEat && !s.strikers.length) { eat(); }
    // the birds on it: still there, still on the job?
    for (let i = s.birds.length - 1; i >= 0; i--) {
      const b = s.birds[i];
      const gone = !b.task || b.task.snatch !== s || Math.abs(b.x - P.x) + Math.abs(b.z - P.z) > SNATCH.leave * 1.4;
      if (gone) { if (b.sk) dropStriker(s, b); if (b.task?.snatch === s) release(b); s.birds.splice(i, 1); }
    }
    // recruit: the nearest free ibis within notice range, up to the cap
    if ((s.recruitT -= dt) <= 0 && s.eating <= 0) {
      s.recruitT = SNATCH.recruit;
      if (s.birds.length < cap) {
        let best = null, bd = SNATCH.notice;
        for (const b of world.birds) { if (!free(b)) continue; const d = Math.hypot(b.x - P.x, b.z - P.z); if (d < bd) { bd = d; best = b; } }
        if (best) {
          const b = best;
          b.slotJit = (R() - 0.5) * 0.5; b.slotR = SNATCH.ring[0] + R() * (SNATCH.ring[1] - SNATCH.ring[0]);
          const sp = slot(b, P, s.birds.length, Math.max(2, s.birds.length + 1));
          b.task = { snatch: s, x: sp.x, z: sp.z, face: { x: P.x, z: P.z }, sneak: false, hold: 1e9, bold: true, after: 'goto' };
          b.hopT = SNATCH.hop[0] + R() * (SNATCH.hop[1] - SNATCH.hop[0]);
          if (bd > SNATCH.flapIn || b.mode === 'perch' || b.mode === 'fly') {   // (they flap in)
            b.task.after = 'goto';
            if (b.mode === 'fly') b.dest = { x: sp.x, y: world.groundY(sp.x, sp.z), z: sp.z };
            else fly(b, { x: sp.x, y: world.groundY(sp.x, sp.z), z: sp.z }, 'goto');
          } else { b.mode = 'goto'; b.v = 0; }
          s.birds.push(b); stats.recruited++; stats.peak = Math.max(stats.peak, s.birds.length);
          evs.push({ type: s.noticed ? 'approach' : 'notice', bird: b });
          s.noticed = true;
        }
      }
    }
    // the ring: everyone not striking keeps to their spot round you (they follow as you walk), now and then a hop
    const n = s.birds.length;
    for (let i = 0; i < n; i++) {
      const b = s.birds[i]; if (b.sk || b.mode === 'fly') continue;
      const sp = slot(b, P, i, Math.max(2, n)), tk = b.task;
      tk.x = sp.x; tk.z = sp.z; tk.face.x = P.x; tk.face.z = P.z;
      if (b.mode === 'hold' && Math.hypot(b.x - sp.x, b.z - sp.z) > 0.6) { b.mode = 'goto'; }
      // left behind as you run: it flaps after you
      if (b.mode === 'goto' && Math.hypot(b.x - sp.x, b.z - sp.z) > SNATCH.chaseFly && world.ok(sp.x, sp.z)) { fly(b, { x: sp.x, y: world.groundY(sp.x, sp.z), z: sp.z }, 'goto', 1.6); evs.push({ type: 'chase', bird: b }); continue; }
      if ((b.hopT -= dt) <= 0) {
        b.hopT = SNATCH.hop[0] + R() * (SNATCH.hop[1] - SNATCH.hop[0]);
        // a hop and a flap over to the other side of you (they circle you)
        b.slotJit = (b.slotJit || 0) + (R() < 0.5 ? -1 : 1) * (0.9 + R() * 0.8);
        const sp2 = slot(b, P, i, Math.max(2, n));
        if (world.ok(sp2.x, sp2.z)) { fly(b, { x: sp2.x, y: world.groundY(sp2.x, sp2.z), z: sp2.z }, 'goto', 1.8); evs.push({ type: 'hop', bird: b }); }
      }
    }
    // the strikers: a wave of up to `strike` birds (lite 2, else 3) going for it from their own sides, staggered
    // 0.3-0.6 s apart - a held SHOO covers them all; any one that lands unshooed has it
    if (s.eating > 0) return evs;
    const K = s.strikers;
    if (!K.length) {
      if ((s.cool -= dt) <= 0) { const nb = pickStriker(s, P); if (nb) { addStriker(s, nb); s.waveN = 1; s.nextT = SNATCH.stagger[0] + R() * (SNATCH.stagger[1] - SNATCH.stagger[0]); } }
    } else if (s.waveN < waveMax && (s.nextT -= dt) <= 0) {
      const nb = pickStriker(s, P);
      if (nb) { addStriker(s, nb); s.waveN++; }
      s.nextT = SNATCH.stagger[0] + R() * (SNATCH.stagger[1] - SNATCH.stagger[0]);
    }
    const hd = P.heading || 0;
    // your right hand, in front of you: where the food is
    // (the real hand when there is one: they close in on the food itself)
    const hok = !!world.hand?.ok, fx = hok ? world.hand.x : P.x + Math.sin(hd) * 0.35 + Math.cos(hd) * -0.22, fz = hok ? world.hand.z : P.z + Math.cos(hd) * 0.35 - Math.sin(hd) * -0.22;
    for (let k = K.length - 1; k >= 0; k--) {
      const b = K[k], sk = b.sk, tk = b.task;
      if (!(sk.phase === 'close' && b.mode === 'fly')) sk.pt += dt;   // (flapping in: the clock waits till it lands)
      const ax = fx - b.x, az = fz - b.z, ad = Math.hypot(ax, az) || 1;
      if (sk.phase === 'close') {
        tk.x = fx - ax / ad * SNATCH.close; tk.z = fz - az / ad * SNATCH.close; tk.face.x = fx; tk.face.z = fz;
        if (b.mode === 'hold' && Math.hypot(b.x - tk.x, b.z - tk.z) > 0.35) b.mode = 'goto';
        if (ad < SNATCH.close + 0.35 && s.age - s.lastWind >= 0.25) { s.lastWind = s.age; sk.phase = 'windup'; sk.pt = 0; b.mode = 'hold'; b.pose = 'windup'; b.v = 0; stats.attempts++; evs.push({ type: 'windup', bird: b, n: K.length }); }
        else if (sk.pt > SNATCH.closeT) { stats.closeFail = (stats.closeFail || 0) + 1; dropStriker(s, b, 0); s.cool = 0.3; }   // (couldn't get in: the next one has a go)
        else if (!sk.flew && ad > SNATCH.close + 1.2 && b.mode !== 'fly' && world.ok(tk.x, tk.z)) { sk.flew = true; fly(b, { x: tk.x, y: world.groundY(tk.x, tk.z), z: tk.z }, 'goto', 1.0); }   // (too far to walk it: it flaps in)        // (you kept away: back to the ring)
      } else if (sk.phase === 'windup') {
        b.heading = Math.atan2(ax, az);
        if (sk.pt >= SNATCH.windup + (SNATCH.windupE - SNATCH.windup) * E) { sk.phase = 'lunge'; sk.pt = 0; b.pose = 'lunge'; sk.x0 = b.x; sk.z0 = b.z; sk.y0 = b.y; evs.push({ type: 'lunge', bird: b }); }
      } else if (sk.phase === 'lunge') {
        // (2026-10-24, the owner: "it steals from far away") a flapping leap that drives the BILL to the food in your
        // hand: the reach pose (neck out, rearing up, wings beating), then the body placed so the bill tip lands on the
        // hand - at most SNATCH.reach along the ground and SNATCH.lift up from where it stood. Shooed, it pulls up short.
        const q = Math.min(1, sk.pt / SNATCH.lunge), k = q * q * (3 - 2 * q);
        const H = handAt(world, P, fx, fz);
        b.heading = Math.atan2(H.x - sk.x0, H.z - sk.z0);
        b.head.pitch = 0.12; b.head.yaw = 0; b.head.roll = 0; b.thrust = 0.24; b.bodyPitch = -0.25; b.bob = 0;
        if (b.wing) { b.wing.open = 0.85; b.wing.flap = 0.55 + Math.sin(sk.pt * 42) * 0.35; b.wing.tail = 0.4; }
        const T = tipOff(world, b);
        let gx = H.x - T.x - sk.x0, gz = H.z - T.z - sk.z0, gy = H.y - T.y - sk.y0;
        const gd = Math.hypot(gx, gz), aim = world.guard ? 0.55 : 1;
        if (gd > SNATCH.reach) { gx *= SNATCH.reach / gd; gz *= SNATCH.reach / gd; }
        gy = Math.max(0, Math.min(SNATCH.lift, gy));
        b.x = sk.x0 + gx * k * aim; b.z = sk.z0 + gz * k * aim; b.y = sk.y0 + gy * Math.min(1, k * 1.3) * aim;
        if (sk.pt < SNATCH.lunge) continue;
        // contact: the bill tip at the food (within SNATCH.contact) - or it's short, and nothing's taken
        const T2 = tipOff(world, b), cd = Math.hypot(b.x + T2.x - H.x, b.y + T2.y - H.y, b.z + T2.z - H.z);
        sk.contact = cd; stats.lastContact = cd;
        if (world.guard || cd > SNATCH.contact) {
          if (!world.guard) stats.short = (stats.short || 0) + 1;
          // missed: a squawk, a flinch, up and round you, then back for another go later
          stats.misses++; s.misses++;
          dropStriker(s, b);
          const a = Math.atan2(b.x - P.x, b.z - P.z) + Math.PI * (0.6 + R() * 0.8), d = SNATCH.missAway[0] + R() * (SNATCH.missAway[1] - SNATCH.missAway[0]);
          let dest = null;
          for (let t = 0; t < 6 && !dest; t++) { const aa = a + t * 0.7, x = P.x + Math.sin(aa) * d, z = P.z + Math.cos(aa) * d; if (world.ok(x, z)) dest = { x, z }; }
          dest = dest || { x: b.x, z: b.z };
          b.slotJit = (b.slotJit || 0) + Math.PI * 0.6;
          fly(b, { x: dest.x, y: world.groundY(dest.x, dest.z), z: dest.z }, 'goto', 3.2);
          evs.push({ type: 'miss', bird: b, short: !world.guard });
          // and it takes it out on the nearest of the others (a squabble: clacks and honks)
          let o = null, od = 2.5;
          for (const c of s.birds) { if (c === b || c.mode === 'fly') continue; const dd = Math.hypot(c.x - b.x, c.z - b.z); if (dd < od) { od = dd; o = c; } }
          if (o) evs.push({ type: 'squabble', bird: b, other: o });
        } else if (R() >= SNATCH.snatchP[0] + (SNATCH.snatchP[1] - SNATCH.snatchP[0]) * E + Math.min(0.25, 0.04 * s.misses)) {   // (bolder with every go shooed off)
          // a peck: the bill finds your hand / your arm instead - it hurts (food.js: the damage, capped), it hops back a
          // step and goes again
          stats.pecks++;
          dropStriker(s, b, 0.5);
          const a = Math.atan2(b.x - P.x, b.z - P.z) + (R() - 0.5) * 0.8, d = SNATCH.peckAway[0] + R() * (SNATCH.peckAway[1] - SNATCH.peckAway[0]);
          const x = P.x + Math.sin(a) * d, z = P.z + Math.cos(a) * d;
          if (world.ok(x, z)) fly(b, { x, y: world.groundY(x, z), z }, 'goto', 1.2);
          evs.push({ type: 'peck', bird: b, raw: SNATCH.peck[0] + R() * (SNATCH.peck[1] - SNATCH.peck[0]) });
        } else {
          // got it - and a peck on the way
          stats.snatched++;
          evs.push({ type: 'peck', bird: b, raw: SNATCH.peck[0] + R() * (SNATCH.peck[1] - SNATCH.peck[0]), snatch: true });
          b.pose = null; b.loot = s.kind; s.thief = b;
          const away = Math.atan2(b.x - P.x, b.z - P.z) + (R() - 0.5) * 1.2, dist = SNATCH.carry[0] + R() * (SNATCH.carry[1] - SNATCH.carry[0]);
          let dest = null;
          for (let t = 0; t < 8 && !dest; t++) { const aa = away + (t % 2 ? 1 : -1) * t * 0.35, x = P.x + Math.sin(aa) * dist, z = P.z + Math.cos(aa) * dist; if (world.ok(x, z)) dest = { x, z }; }
          dest = dest || world.spot(b.home.x, b.home.z, 8) || { x: b.home.x, z: b.home.z };
          b.task = { carrying: true, snatch: null }; b.sk = null;
          const hd0 = b.heading;
          fly(b, { x: dest.x, y: world.groundY(dest.x, dest.z), z: dest.z });
          b.mode = 'carry';
          // the hand-over: this frame the bill (now in its flying pose) is on the food where your hand held it; it
          // turns away and flies off from there with it in the bill
          b.heading = hd0; b.flare = false; { const T3 = tipOff(world, b); b.x = H.x - T3.x; b.y = H.y - T3.y; b.z = H.z - T3.z; } if (b.fl) b.fl.hold = 0.15;   // (a beat with the food in the bill, at your hand, before it turns and goes)
          evs.push({ type: 'snatch', bird: b, kind: s.kind, dest });
          // the rest go after the thief (a squabble over it where it lands)
          for (const o of s.birds) if (o !== b) {
            const x = dest.x + (R() - 0.5) * 3, z = dest.z + (R() - 0.5) * 3;
            o.task = null; o.pose = null; o.sk = null;
            if (world.ok(x, z)) fly(o, { x, y: world.groundY(x, z), z }, 'forage'); else release(o);
          }
          s.birds.length = 0; K.length = 0;
          stop('stolen');
          return evs;
        }
      }
    }
    // (a summary for the game and the tests: the most advanced striker)
    s.striker = K[0] || null; s.phase = null; s.pt = 0;
    const RANK = { close: 1, windup: 2, lunge: 3 };
    for (const c of K) if (!s.phase || RANK[c.sk.phase] > RANK[s.phase]) { s.phase = c.sk.phase; s.pt = c.sk.pt; s.striker = c; }
    return evs;
  }
  function eat() {
    if (!S || S.eating > 0) return false;
    if (S.strikers.some(b => b.sk.phase === 'lunge')) return false;   // (too late: one's coming)
    while (S.strikers.length) dropStriker(S, S.strikers[0]);
    S.striker = null; S.phase = null;
    S.eating = SNATCH.eatT; S.cool = 99; S.waveN = 99;
    return true;
  }
  // the next one to have a go: the nearest in the ring not already at it
  function pickStriker(s, P) {
    let best = null, bd = 14;         // (one back from a miss comes straight in again; any in the ring will do)
    // (one in the air - hopping round you, back from a miss - will do: it comes straight in when it lands)
    for (const b of s.birds) { if (b.sk || (b.mode !== 'hold' && b.mode !== 'goto' && b.mode !== 'fly')) continue; const d = Math.hypot(b.x - P.x, b.z - P.z) + (b.mode === 'fly' ? 1.5 : 0); if (d < bd) { bd = d; best = b; } }
    return best;
  }
  function addStriker(s, b) { b.sk = { phase: 'close', pt: 0, x0: 0, z0: 0 }; if (b.mode !== 'fly') b.mode = 'goto'; b.pose = null; if (b.task) b.task.rush = true; s.strikers.push(b); }
  function dropStriker(s, b, extra = 0.4) {
    const k = s.strikers.indexOf(b); if (k >= 0) s.strikers.splice(k, 1);
    b.sk = null; b.pose = null; if (b.task) b.task.rush = false; if (b.task?.snatch === s && b.mode === 'hold') b.mode = 'goto';
    // (the wave's over: a short breather, shorter as it escalates)
    if (!s.strikers.length) s.cool = (SNATCH.gap[0] + R() * (SNATCH.gap[1] - SNATCH.gap[0])) * (1 - 0.35 * escalation(s.age)) + extra;
  }
  return { start, stop, step, eat, stats, get state() { return S; }, SNATCH };
}
