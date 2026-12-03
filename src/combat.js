// Street fighting: the player's fists and feet, and the people who fight back (src/cityai.js decides who does).
//
// The player (keys in main.js): F / LMB light combo jab -> cross -> hook -> uppercut (press in rhythm); hold F / LMB to
// wind up a haymaker (release to throw it: the longer the wind-up, the harder); Z front kick; R two-hand shove; hold
// RMB to block; Ctrl dodges (main.js dodge(), a slip here). Every move has a windup, lands on its clip's impact frame
// (Human.move() timing from tools/make_human.py) and recovers; reach / arc / damage / knockback per move
// (PLAYER_MOVES); a hit freezes both bodies ~50 ms (hit-stop), shakes the camera and thuds. Soft lock-on: a move turns
// you to the best target in front and steps you in to it; once you fight (a strike, a kick, a shove, the guard - never
// just because somebody has a go at you) you square up (guard stance, footwork) and face your opponent.
// Targets: engaged fighters, crackheads (c.hit), pedestrians (staggered or knocked flat by the ragdoll, assault,
// npcAI.onPunch), plus ctx.others(x, z, fx, fz) on the same impact frame (main.js: police, SERT, eshays) and any
// module's own provider (combat.addTargets).
//
// NPC fighters: combat.engage(o, kind, opts) -> handle; combat.isFighting(o); combat.end(o, why).
//   kind 'ped' (src/osm/peds.js: combat owns p.x / p.z / p.heading and the animation while p.ctrl), 'loc' (bench
//   sitters / buskers from people.js addLocals: a sitter gets up and shoves rather than fights, then sits back down),
//   'ch' (crackheads: their own aggro state), anything else: a generic { h, x, z, heading } (o.ctrl is set; the owner
//   should leave it alone while combat.isFighting(o)).
//   opts: mode 'fight' | 'shove', skill / aggression / toughness 0..1, weapon null | 'knife', name,
//         onMoment(moment) 'start' | 'land' | 'hurt' | 'down' | 'give_up' | 'win', onEnd(result)
//         result: 'give_up' (beaten or had enough, walked off / ran), 'win' (you went down), 'player_left' (you got
//         more than 15 m away), 'timeout' (fought long enough), 'stood' (shove: stood their ground, done), or the
//         reason given to combat.end().
//   fight: square up, guard, close in, circle, attack in combos that fit their skill (the low-skilled throw big
//     telegraphed haymakers, the skilled chain jab-cross-hook and kick), block or slip some of yours (by skill; spam
//     the same punch and they read it), react to hits (head snap, doubled over, stagger), go down after enough
//     (Ragdolls, else the canned Down + GetUp), get up, give up and run or walk off when badly hurt; if you're down
//     they stop and taunt. Only one of them swings at a time, the others circle further out.
//   shove: step in, two-hand shove (~1 m, 2-4 damage), stand their ground squared up for a few seconds; hit them and
//     they fight back or run, by aggression.
import { Ragdolls, upAndFlee } from './ragdoll.js';
import { moveInfo } from './people.js';
import { sightBlocked } from './senses.js';
import { StreetLines } from './streetlines.js';
import { PLAYER_MOVES, WEAPON_HIT, CHARGE_K } from './sim/pvp.js';
const PLAYER_SLACK = 0.45;   // m more reach on another player online: they are drawn where they were 0.1-0.3 m ago (src/multiplayer/online.js S.delay); the room's reach (PVP.reachFist) is the referee's - AUDIT_2026-11-02 section 2.1

const TAU = Math.PI * 2;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const wrap = a => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
const ss = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const EASE = { ss, out2: x => { x = clamp(x, 0, 1); return 1 - (1 - x) * (1 - x); }, lin: x => clamp(x, 0, 1) };

// The player's moves and the street weapons' hits: one table, shared with the online room (src/sim/pvp.js - the room
// referees fights between players with the same numbers).
export { PLAYER_MOVES };
export const COMBO = ['jab', 'cross', 'hook', 'uppercut'];
export const CHARGE = { hold: 0.28, full: 0.7, max: 1.6 };   // hold F this long to wind up; full power; auto-throw
// NPC moves: dmg to the player before their power (0.55 office worker .. 1.3 hot-headed tradie); windup: the held
// Windup telegraph before a haymaker (longer the less skilled).
export const NPC_MOVES = {
  jab:      { clip: 'Jab',      dmg: 4,  poise: 12, reach: 1.45, arc: 0.55, kb: 0.3, react: 'head', swing: 0.15 },
  cross:    { clip: 'Cross',    dmg: 6,  poise: 18, reach: 1.5,  arc: 0.55, kb: 0.45, react: 'head', swing: 0.35 },
  hook:     { clip: 'Hook',     dmg: 7,  poise: 22, reach: 1.35, arc: 0.35, kb: 0.5, react: 'head', swing: 0.5 },
  uppercut: { clip: 'Uppercut', dmg: 9,  poise: 34, reach: 1.3,  arc: 0.5,  kb: 0.7, react: 'head', heavy: true, swing: 0.7 },
  haymaker: { clip: 'Punch',    dmg: 11, poise: 40, reach: 1.55, arc: 0.45, kb: 0.9, react: 'head', heavy: true, windup: 0.4, swing: 0.9 },
  kick:     { clip: 'Kick',     dmg: 7,  poise: 30, reach: 1.8,  arc: 0.55, kb: 1.2, react: 'body', swing: 0.8 },
  shove:    { clip: 'Shove',    dmg: 3,  poise: 24, reach: 1.5,  arc: 0.5,  kb: 1.0, react: 'stagger', push: true, swing: 0.3 },
  stab:     { clip: 'Stab',     dmg: 18, poise: 20, reach: 1.5,  arc: 0.5,  kb: 0.3, react: 'body', knife: true, swing: 0.4 },
};
// People fighting each other (combat.brawl) hit this much harder than they hit you, so a street brawl is over in
// seconds rather than minutes; crackheads' blows carry more with a bottle in the hand.
export const NVN = { dmg: 2.0, poise: 1.3 }, BOTTLE = 1.55;
/** A crackhead in a fight: low skill, reckless, twitchy (src/main.js Crackhead, driven here while aggro). */
export const CRACKHEAD = { skill: [0.25, 0.35], aggression: 0.9, toughness: 0.3, cool: [0.35, 1.5], chase: 5.9, chaseRiding: 6.4,
  leaveD: 45, leaveT: 4, rob: 0.3, reach: 0.8 };
// Brawls (combat.brawl): only within `near` m of the player (ended past `far`); split up by police within copD with a
// line of sight; onlookers within crowdR (up to `watchers` stop to watch); maxT s at most. Eshay standovers: the first
// after standoverFirst s, then one per standoverGap s at most.
export const BRAWL = { near: 60, far: 90, copD: 40, crowdR: 12, watchers: 4, maxT: [30, 45], standoverFirst: [60, 120], standoverGap: [150, 300] };
const WATCH_GESTURES = ['point', 'clap', 'laugh', 'hands_up', 'facepalm', 'shake_head', 'fist_shake'];
const RING_GESTURES = ['point', 'laugh', 'fist_shake', 'beckon', 'clap'];
/** How skill / aggression / toughness (0..1) shape a fighter. */
export function fighterStats(o = {}) {
  const skill = clamp(o.skill ?? 0.5, 0, 1), aggr = clamp(o.aggression ?? 0.5, 0, 1), tough = clamp(o.toughness ?? 0.5, 0, 1);
  return {
    skill, aggr, tough,
    hpMax: 40 + 60 * tough,                         // 40 (soft) .. 100 (built like a brick dunny)
    poiseMax: 38 + 45 * tough + 10 * skill,          // stagger meter: past it they go down
    power: 0.55 + 0.45 * tough + 0.3 * aggr,         // damage multiplier: office worker ~0.7, tradie ~1.2
    speed: 0.78 + 0.38 * skill,                      // strike clip speed: slow and readable .. snappy
    move: 0.8 + 0.6 * skill + 0.3 * aggr,            // footwork m/s
    chase: 2.4 + 1.8 * aggr,                         // closing speed when you back off
    cool: [2.2 - 1.3 * aggr, 3.4 - 1.7 * aggr],      // seconds between attacks
    comboN: 1 + (skill > 0.35 ? 1 : 0) + (skill > 0.7 ? 1 : 0),
    blockP: 0.08 + 0.55 * skill, slipP: 0.04 + 0.28 * skill,
    range: 1.12 - 0.1 * aggr,                        // where they like to stand to strike
    maxT: 40 + 45 * aggr,                            // they've had enough after this long
  };
}
// Getting back up after a canned knock-down (no ragdoll free): the GetUp clip (1.9 s, tools/make_human.py MOVES) played
// from `from` (its first 0.3 s is lying still) at `speed`, ~1.05 s; down: seconds on the ground before it (a knockout:
// beaten). Was the whole clip at 1x after 1.6-2.6 s (3.5-5 s beaten) down: 4-7 s for a fall. The crackheads, eshays
// and you use it too (main.js, src/eshays.js). clipT(t): clip time t seconds after it starts.
// (2026-10-05, "the get up should be fast": a knockout lies 1.0-1.5 s, was 1.6-2.4; a knock-down 0.6-1.0, was 0.7-1.2)
export const GETUP = { speed: 1.5, from: 0.3, down: [0.6, 1.0], beaten: [1.0, 1.5], clipT(t) { return this.from + t * this.speed; } };

const PED_LINES = ['Pedestrian: "What the hell, mate?!"', 'Pedestrian: "Oi! Are you serious?!"', 'Pedestrian: "Ow! Mate!"', 'Pedestrian: "Get off me!"'];
const MIN_SEP = 0.72, LEAVE_D = 15, KMASS = 0.08, KSHARE = 0.08 * 1.1 / (0.08 + 0.075);   // (Ragdolls momentum share)

export function createCombat(ctx) {
  const player = ctx.player;
  const rand = ctx.random || Math.random;
  const rnd = (a, b) => a + rand() * (b - a);
  const pick = a => a[Math.floor(rand() * a.length) % a.length];
  const sfx = ctx.sfx || {};
  const pH = () => ctx.pHuman;
  const gY = (x, z) => (ctx.groundY ? ctx.groundY(x, z) : 0);
  // a fighter (on the street) and you up on a deck over them (or down a level): no blows land, and it's over soon after
  // (map fault f0025: people on the street under the expressway hit you up on it)
  const offLevel = o => Number.isFinite(player.y) && Math.abs(player.y - gY(o.x, o.z)) > 1.2;
  const walk = (x, z) => (ctx.walkable ? ctx.walkable(x, z) : true);
  const shake = v => ctx.shake?.(v);
  const call = (f, ...a) => { try { return f?.(...a); } catch (e) { console.error('combat callback', e); } return undefined; };

  const fighters = [];
  const byO = new WeakMap();
  const providers = [];
  const assaulted = new WeakMap();
  let clock = 0, token = null, tokenGap = 0, scareT = 0;

  // ------------------------------------------------------------------ the player
  const PS = { cur: null, buffer: null, comboIdx: -1, comboT: 9, held: false, heldT: 0, charging: false, chargeT: 0,
    blockHeld: false, blockT: 0, guardBreakT: 0, stopT: 0, fightT: 99, lastTgt: null, incoming: null, lastAbsorb: null,
    repeatKey: null, repeatN: 0, stats: { thrown: 0, landed: 0, blocked: 0, taken: 0 } };
  const canAct = () => !(player.down > 0) && player.hp > 0 && !player.riding && !player.driving && !ctx.busy?.();
  const fwd = () => ({ x: Math.sin(player.heading), z: Math.cos(player.heading) });

  function press() {
    if (!canAct()) return false;
    PS.held = true; PS.heldT = 0;
    if (PS.blockHeld) { PS.blockHeld = false; pH()?.release(); }
    if (PS.charging) return true;
    return queue(nextCombo());
  }
  function release() {
    PS.held = false;
    if (PS.charging) throwHeavy();
  }
  function kick() { return canAct() && queue('kick'); }
  function shove() { return canAct() && queue('shove'); }
  function block(on) {
    if (on) {
      if (!canAct() || PS.blockHeld) return false;
      if (PS.cur && !(PS.cur.done)) return false;               // committed to a strike: finish it first
      PS.cur = null; PS.buffer = null; PS.charging = false;
      PS.blockHeld = true; PS.blockT = 0; PS.fightT = 0;
      if (PS.guardBreakT <= 0) pH()?.move('Block', { hold: true, speed: 1.4, mask: player.speed > 0.6 ? 'upper' : 'full' });
      return true;
    }
    if (PS.blockHeld) { PS.blockHeld = false; pH()?.release(); }
    return false;
  }
  function onDodge() {
    if (PS.cur || PS.charging || PS.blockHeld || PS.fightT < 3) {
      PS.cur = null; PS.buffer = null; PS.charging = false;
      if (PS.blockHeld) { PS.blockHeld = false; }
      pH()?.move('Slip', { speed: 1.3, mask: 'upper', xf: 0.09 });
    }
  }
  function nextCombo() {
    const at = PS.cur ? COMBO.indexOf(PS.cur.key) : (PS.comboT < 0.45 ? PS.comboIdx : -1);
    return COMBO[at >= 0 && at < COMBO.length - 1 ? at + 1 : 0];
  }
  function queue(key) {
    const c = PS.cur;
    if (!c) return start(key);
    if (c.t >= c.impact - 0.05) { PS.buffer = key; return true; }   // buffered: it follows on at the chain point
    return false;                                                    // (mashing during the windup does nothing)
  }
  function start(key, o = {}) {
    const m = PLAYER_MOVES[key], h = pH();
    if (!m || !h) return false;
    const tg = aimAt(m);
    const r = h.move(m.clip, { speed: m.speed, mask: player.speed > 0.8 ? 'upper' : 'full', xf: 0.12 });
    const impact = r.impact ?? r.dur * 0.35;
    PS.cur = { key, m, t: 0, dur: r.dur, impact, chainAt: impact + (m.heavy || m.push ? 0.16 : 0.08), done: false, whoosh: false,
      tgt: tg, lunge: 0, charge: o.charge || 0 };
    PS.fightT = 0; PS.stats.thrown++;
    PS.repeatN = PS.repeatKey === key ? PS.repeatN + 1 : 0; PS.repeatKey = key;
    for (const F of fighters) if (!F.done) readAttack(F, key);   // they see it coming
    return true;
  }
  function startCharge() {
    PS.cur = null; PS.buffer = null; PS.charging = true; PS.chargeT = 0; PS.fightT = 0;
    pH()?.move('Windup', { hold: true, mask: player.speed > 0.8 ? 'upper' : 'full', xf: 0.08 });
  }
  function throwHeavy() {
    const charge = clamp(PS.chargeT / CHARGE.full, 0, 1);
    PS.charging = false;
    start('haymaker', { charge });
  }
  // soft lock: the best target in front (camera / facing), within reach + a step
  // (moving, along the way you move - the body faces that way. In first person (ctx.firstPerson, main.js POV) always
  //  along the view: strafing or backing off, the move's direction picked someone at your side or behind you - an
  //  unseen passer-by, an assault - instead of the one in the crosshair)
  function aimAt(m) {
    const L = lockTarget();                     // squared up with someone: that's who you're swinging at
    if (L && Math.hypot(L.x - player.x, L.z - player.z) < m.reach + 1.1) return { o: L, prov: providers.find(p => p.name === 'fighter') };
    const cam = ctx.cam, lx = cam ? Math.sin(cam.yaw) : Math.sin(player.heading), lz = cam ? Math.cos(cam.yaw) : Math.cos(player.heading);
    const mx = player.vx || 0, mz = player.vz || 0, ml = Math.hypot(mx, mz), mv = ml > 0.5 && !ctx.firstPerson?.();
    const ax = mv ? mx / ml : lx, az = mv ? mz / ml : lz;
    let best = null, bs = 1e9;
    eachTarget((o, x, z, prov) => {
      const dx = x - player.x, dz = z - player.z, d = Math.hypot(dx, dz);
      if (d > m.reach + PLAYER_SLACK + 1.1 || d < 0.05) return;
      const pl = prov.name === 'players';   // (another player online: aimed along the camera even on the move - a swing aimed along the way you circle them picked the passer-by at your side: AUDIT_2026-11-02 section 2.1)
      const dot = pl ? (dx * lx + dz * lz) / d : (dx * ax + dz * az) / d;
      if (dot < 0.25) return;
      const s = d - dot * 0.8 + (prov.name === 'ped' ? 0.6 : 0);   // fighters and crackheads before passers-by
      if (s < bs) { bs = s; best = { o, prov }; }
    });
    return best;
  }
  function targetPos(t) { return t.prov.pos ? t.prov.pos(t.o) : t.o; }
  function faceHeading() {
    const c = PS.cur;
    if (c && c.tgt && !c.done) { const p = targetPos(c.tgt); return Math.atan2(p.x - player.x, p.z - player.z); }
    if (!fightMode() || running()) return null;
    const L = lockTarget();
    return L ? Math.atan2(L.x - player.x, L.z - player.z) : null;
  }
  function lockTarget() {
    let best = null, bd = 7;
    for (const F of fighters) {
      if (F.done || F.homing || F.foe || F.state === 'flee' || F.state === 'walkoff' || F.state === 'home' || F.state === 'sitdown') continue;
      const d = Math.hypot(F.o.x - player.x, F.o.z - player.z);
      if (d < bd) { bd = d; best = F.o; }
    }
    return best;
  }
  const running = () => !!(ctx.keys && (ctx.keys.ShiftLeft || ctx.keys.ShiftRight));
  function fightMode() { return !!(PS.cur || PS.charging || PS.blockHeld || PS.fightT < 3.5); }
  function playerPose(pose) {
    if (pose !== 'walk' || player.riding || player.driving || !fightMode() || player.speed > 4.2) return pose;
    const h = pH();
    if (h) {                                    // footwork direction: velocity in the body's frame
      const vx = player.vx || 0, vz = player.vz || 0, hd = player.heading;
      h.guardDir = Math.hypot(vx, vz) > 0.2 ? Math.atan2(vx * Math.cos(hd) - vz * Math.sin(hd), vx * Math.sin(hd) + vz * Math.cos(hd)) : 0;
    }
    return 'guard';
  }
  function moveScale(run) {
    if (!fightMode()) return 1;
    let s = run ? 1 : 0.62;                     // squared up: footwork pace (~2.1 m/s); Shift still runs
    const c = PS.cur;
    if (c) s = Math.min(s, c.t < c.impact ? 0.15 : 0.45);
    if (PS.charging || PS.blockHeld) s = Math.min(s, 0.35);
    return s;
  }

  function stepPlayer(dt) {
    PS.comboT += dt; PS.fightT += dt; PS.guardBreakT -= dt;
    if (!canAct()) {
      if (PS.cur || PS.charging || PS.blockHeld) { PS.cur = null; PS.buffer = null; PS.charging = false; PS.blockHeld = false; pH()?.stopMove(0.15); }
      PS.held = false;
      return;
    }
    if (PS.blockHeld) {
      PS.blockT += dt;
      if (PS.guardBreakT > 0 && pH()?.moveName === 'Block') pH().release();
    }
    if (PS.held) {
      PS.heldT += dt;
      if (!PS.charging && PS.heldT >= CHARGE.hold && (!PS.cur || PS.cur.t >= PS.cur.chainAt)) startCharge();
    }
    if (PS.charging) {
      PS.chargeT += dt;
      if (PS.chargeT >= CHARGE.max) throwHeavy();
      return;
    }
    const c = PS.cur;
    if (!c) return;
    if (PS.stopT > 0) { PS.stopT -= dt; return; }
    c.t += dt;
    // step in to the target over the windup (up to 0.6 m) so the blow connects
    if (c.tgt && c.t < c.impact && c.lunge < 0.6) {
      const p = targetPos(c.tgt), dx = p.x - player.x, dz = p.z - player.z, d = Math.hypot(dx, dz), want = c.m.reach - 0.35;
      if (d > want && d < c.m.reach + 1.2) {
        const st = Math.min(d - want, 0.6 - c.lunge, 4.5 * dt);
        if (st > 0) {
          const p = { x: player.x + dx / d * st, z: player.z + dz / d * st };
          ctx.col?.resolve?.(p, 0.25, gY(p.x, p.z));
          if (walk(p.x, p.z)) { player.x = p.x; player.z = p.z; }
          c.lunge += st;
        }
      }
    }
    if (!c.whoosh && c.t >= c.impact - 0.07) { c.whoosh = true; sfx.swing?.(c.m.swing); }
    if (!c.done && c.t >= c.impact) { c.done = true; landPlayer(c); }
    if (c.t >= c.chainAt && PS.buffer) { const k = PS.buffer; PS.buffer = null; start(k); return; }
    if (c.t >= c.dur) { PS.comboIdx = COMBO.indexOf(c.key); PS.comboT = 0; PS.cur = null; }
  }

  // the impact frame: one registry target (the best in reach and arc), then the other systems' own cones
  function landPlayer(c) {
    const m = c.m, f = fwd(), charge = c.charge || 0;
    const H = { key: c.key, dmg: m.dmg * (1 + CHARGE_K.dmg * charge), poise: m.poise * (1 + CHARGE_K.poise * charge), kb: m.kb * (1 + CHARGE_K.kb * charge),
      react: m.react, heavy: !!m.heavy, push: !!m.push, charge, fromX: player.x, fromZ: player.z, dirx: f.x, dirz: f.z };
    let best = null, bs = 1e9;
    eachTarget((o, x, z, prov) => {
      const dx = x - player.x, dz = z - player.z, d = Math.hypot(dx, dz);
      // (another player online is drawn 0.1-0.3 m behind where the room has them, so they get PLAYER_SLACK more reach here: the
      //  room referees the real reach - AUDIT_2026-11-02 section 2.1; and they come before passers-by, as aimAt has it)
      if (d > m.reach + (prov.name === 'players' ? PLAYER_SLACK : 0) || offLevel({ x, z })) return;   // (not someone on the street under your deck)
      const dot = d < 0.05 ? 1 : (dx * f.x + dz * f.z) / d;
      if (dot < m.arc) return;
      const s = d - dot * 0.6 + (prov.name === 'ped' ? 0.6 : 0);
      if (s < bs) { bs = s; best = { o, prov, x, z, d }; }
    });
    if (!best) call(ctx.onlineSwingMiss, player.x, player.z, f.x, f.z, m.reach);   // (online: a player in reach this screen holds off - protected, passive, down - is the reason: said)
    let res = false;
    if (best) {
      const dd = best.d || 1;
      H.dirx = (best.x - player.x) / dd; H.dirz = (best.z - player.z) / dd;
      res = best.prov.hit(best.o, H);
      PS.lastTgt = best.o;
    }
    const other = !!call(ctx.others, player.x, player.z, f.x, f.z, c.key);
    if (res === 'hit' || res === 'block' || other) {
      const blocked = res === 'block' && !other;
      PS.stopT = blocked ? 0.03 : m.stop;
      const h = pH(); if (h) h.freezeT = PS.stopT;
      if (best && best.o.h && res === 'hit') best.o.h.freezeT = m.stop;
      shake(blocked ? m.shake * 0.4 : m.shake);
      if (blocked) { sfx.block?.(); PS.stats.blocked++; }
      else { sfx.impact?.(m.push && c.key === 'shove' ? 'shove' : m.react === 'body' ? 'body' : 'head', m.heavy ? 0.9 : m.push ? 0.6 : 0.35 + 0.1 * COMBO.indexOf(c.key)); PS.stats.landed++; }
      PS.fightT = 0;
    }
    return res;
  }

  // ------------------------------------------------------------------ what the player can hit
  function eachTarget(fn) {
    for (const p of providers) if (!p.weaponOnly) p.each((o, x = o.x, z = o.z) => fn(o, x, z, p));   // (weaponOnly: hit by the street weapons, not fists)
  }
  function addTargets(name, prov) { providers.push(Object.assign({ name }, prov)); return prov; }
  // other players' people online (src/multiplayer/npcs.js live): drawn here, run there - the hit goes to their game
  addTargets('online', {
    each(fn) { const L = ctx.onlineTargets?.(); if (L) for (const e of L) if (!e.isCar && e.pa !== 4) fn(e, e.px, e.pz); },
    pos: e => e.pos,
    hit(e, H) { call(ctx.onlineHit, e, H); e.h?.move?.(H.react === 'body' ? 'HitBody' : H.heavy ? 'Stagger' : 'HitHead', { speed: 1.1, mask: 'upper' }); return 'hit'; },
  });
  // other players online (src/multiplayer/online.js livePlayers: drawn here, where they are now): fists, feet and the street
  // weapons land on them too. The blow goes to the room (HIT_PLAYER), which referees it - reach, rate, a wall between -
  // and tells the victim's game; here their body flinches at once (the room's answer would be a round trip late).
  addTargets('players', { who: 'player', noReact: true,
    each(fn) { const L = ctx.onlinePlayers?.(); if (L) for (const r of L) fn(r, r.px, r.pz); },
    pos: r => r.pos,
    hit(r, H) {
      call(ctx.onlinePlayerHit, r, H);
      r.h?.move?.(H.react === 'body' ? 'HitBody' : H.heavy || H.react === 'stagger' ? 'Stagger' : 'HitHead', { speed: 1.1, mask: 'upper' });
      return 'hit';
    },
  });
  // engaged fighters (not while they are down: no putting the boot in)
  addTargets('fighter', {
    each(fn) { for (const F of fighters) if (!F.done && !F.homing && F.kind !== 'esh' && F.state !== 'down' && F.state !== 'getup' && F.state !== 'standup' && F.state !== 'sitdown' && !F.h.rag) fn(F.o); },
    hit(o, H) { const F = byO.get(o); return F ? hitFighter(F, H) : false; },
  });
  // crackheads: their own hp and knockback (c.hit), our reactions; a heavy KO throws them (ragdoll)
  addTargets('ch', {
    each(fn) { for (const c of ctx.crackheads || []) if (!c.ctrl && c.state !== 'gone' && c.state !== 'down' && c.h?.root?.visible !== false && !c.h?.rag) fn(c); },
    hit(c, H) {
      c.hit(H.dmg * 2.2, player.x, player.z);
      call(ctx.npcAI?.onPunch, c);
      if (c.state === 'down') {
        if ((H.heavy || H.push) && Ragdolls.hit(c.h, c, { vx: H.dirx * 4.4 / KSHARE, vz: H.dirz * 4.4 / KSHARE, mass: KMASS, key: 't', state: 'down', onUp: upAndFlee })) { /* thrown */ }
        else sfx.bodyFall?.(c.x, c.z);
      } else c.h.move?.(H.react === 'body' ? 'HitBody' : H.heavy ? 'Stagger' : 'HitHead', { speed: 1.1, mask: 'upper' });
      return 'hit';
    },
  });
  // passers-by nobody engaged yet: staggered back a step or two (a ragdoll stagger; heavier blows put them down),
  // then they run; it's an assault; the brain hears about it (npcAI.onPunch) and may have them fight back
  addTargets('ped', {
    each(fn) { for (const p of ctx.peds?.list || []) if (!p.ctrl && !(p.down > 0) && p.h?.root?.visible && !p.h.rag) fn(p); },
    hit(p, H) {
      const u = H.heavy ? 4.3 + 0.4 * H.charge : H.push ? 3.2 : 1.5 + 0.9 * H.kb;
      if (!ctx.peds.hit(p, { vx: H.dirx * u / KSHARE, vz: H.dirz * u / KSHARE, mass: KMASS }, 1.0)) return false;   // (canned fall: 1 s down, was 2)
      assault(p, true);
      // shoved or hit: what they say by who they are, in their own voice (src/streetlines.js), else the old subtitle
      if (!H.weapon && !StreetLines.react(p, H.push && (H.dmg ?? 99) <= 4 ? 'shoved' : 'punched', { kind: 'ped', whileDown: true })) ctx.subtitle?.(pick(PED_LINES), 3.2, true, null, { female: !!p.h?.look?.female, age: p.h?.look?.age });   // (their own body's voice)   // (a kick pushes too, but hurts)
      call(ctx.npcAI?.onPunch, p);
      return 'hit';
    },
  });
  // a thrown / swung weapon (src/weapons.js): the nearest target within r of (x, z) (and roughly at its height), not one
  // in `skip`, takes the hit through its own provider (a stagger / knock-down, their voice, the assault for the police).
  // Returns the target or null. No allocations: one reused hit record.
  const WH = { key: 'weapon', weapon: null, dmg: 0, poise: 0, kb: 0, react: 'head', heavy: false, push: false, charge: 0, fromX: 0, fromZ: 0, dirx: 0, dirz: 1 };
  // (WEAPON_HIT: src/sim/pvp.js - [dmg, poise, kb, react, heavy] a weapon, the same numbers the online room uses)
  let sBest = null, sProv = null, sD = 0, sX = 0, sZ = 0, sR = 0, sY = 0, sSkip = null;
  const sFn = (o, x, z, prov) => {
    if (sSkip) for (let i = 0; i < sSkip.length; i++) if (sSkip[i] === o) return;
    const d = Math.hypot(x - sX, z - sZ);
    if (d > sR + 0.35 || d >= sD) return;
    if (Number.isFinite(sY) && Math.abs(sY - (gY(x, z) + 1.25)) > 0.75) return;   // (body or face high: 0.5-2.0 m; not over their head / at their feet / under a deck)
    sBest = o; sProv = prov; sD = d;
  };
  function strikeAt(x, y, z, r, dirx, dirz, kind, skip) {
    const W8 = WEAPON_HIT[kind] || WEAPON_HIT.thong;
    sBest = null; sProv = null; sD = 1e9; sX = x; sZ = z; sR = r; sY = y; sSkip = skip;
    for (const p of providers) if (p.name !== 'fighter' || fighters.length) p.each((o, ox = o.x, oz = o.z) => sFn(o, ox, oz, p));
    sSkip = null;
    if (!sBest) return null;
    WH.weapon = kind; WH.dmg = W8[0]; WH.poise = W8[1]; WH.kb = W8[2]; WH.react = W8[3]; WH.heavy = W8[4]; WH.fromX = player.x; WH.fromZ = player.z; WH.dirx = dirx; WH.dirz = dirz;
    const res = call(sProv.hit, sBest, WH);
    if (res !== 'hit' && res !== 'block') return null;
    PS.fightT = 0;
    // the shared hit reaction (src/hit_react.js): their line by who they are, the people about
    if (res === 'hit' && !sProv.noReact) call(ctx.hitReact?.react, sProv.who || 'ped', sBest, kind, sBest.x ?? x, sBest.z ?? z);   // (noReact: another player - their own game voices it)
    return sBest;
  }
  function assault(o, first) {
    const last = assaulted.get(o);
    if (last !== undefined && clock - last < 30) return;
    assaulted.set(o, clock);
    call(ctx.crime?.crime, 'assault', first ? 0.6 : 0.4);
    ctx.peds?.scare?.(o.x, o.z, 12);
  }


  // ------------------------------------------------------------------ NPC fighters
  // A fighter's foe is the player (F.foe null) or another fighter (two people going at each other: combat.brawl).
  const GONE = new Set(['flee', 'walkoff', 'away', 'home', 'sitdown']);
  const foeOut = G => !G || G.done || G.homing || GONE.has(G.state) || G.state === 'down' || G.state === 'getup';
  const foeBeaten = G => !G || G.done || G.homing || GONE.has(G.state) || (G.beaten && (G.state === 'down' || G.state === 'getup' || G.state === 'recover'));
  const env = { get W() { return ctx.W; }, get col() { return ctx.col; }, get decks() { return ctx.decks; } };

  function makeFighter(o, kind, opts = {}, home = null) {
    const ch = kind === 'ch';
    const S = fighterStats(ch ? { skill: rnd(CRACKHEAD.skill[0], CRACKHEAD.skill[1]), aggression: Math.max(0.85, opts.aggression ?? CRACKHEAD.aggression),
      toughness: CRACKHEAD.toughness } : opts);
    const coolR = ch ? CRACKHEAD.cool : S.cool;
    const F = Object.assign(S, {
      o, kind, h: o.h, mode: opts.mode === 'shove' ? 'shove' : 'fight', weapon: opts.weapon || null, name: opts.name || '',
      onMoment: opts.onMoment || null, onEnd: opts.onEnd || null,
      state: 'intro', t: 0, age: 0, done: false, result: null,
      poise: 0, poiseT: 0, kx: 0, kz: 0, spd: 0, cool: 0, circle: rand() < 0.5 ? -1 : 1, circleT: rnd(1, 2.5),
      atk: null, combo: null, ci: 0, adapt: 0, evade: [0, 0], blockUntil: 0, hurtT: 0, farT: 0, beaten: false,
      afterUp: null, afterHurt: null, afterStagger: null, moments: {}, home, standT: 0, rootT: 0, rootDone: 0, rootName: null,
      wound: false, homing: false, foe: null, brawl: null, side: '',
      ch: ch ? o : null, reckless: ch, leaveD: ch ? CRACKHEAD.leaveD : LEAVE_D, leaveT0: ch ? CRACKHEAD.leaveT : 1.2,
      dmgMul: ch && o.bottle ? BOTTLE : 1, rob: ch ? CRACKHEAD.rob : 0, hesT: 0,
    });
    F.hp = ch ? (Number.isFinite(o.hp) ? o.hp : 70) : F.hpMax;
    if (ch) { F.hpMax = 70; F.chase = CRACKHEAD.chase; }
    F.coolR = coolR; F.cool = rnd(coolR[0], coolR[1]) * 0.5;
    if (!Number.isFinite(o.heading)) o.heading = o.h.root?.rotation?.y || 0;
    F.handle = { get state() { return F.state; }, get hp() { return F.hp; }, get hpMax() { return F.hpMax; }, get mode() { return F.mode; },
      get done() { return F.done; }, get result() { return F.result; }, end: why => finish(F, why || 'ended'), fighter: F };
    byO.set(o, F); fighters.push(F);
    o.ctrl = true;
    if (o.h.root) o.h.root.visible = true;
    if (kind === 'ped') o.scared = 0;
    if (ch) { o.state = 'aggro'; o.windup = 0; o.h.windup = 0; o.lostT = 0; o.speed = 0; o.kx = o.kz = 0; o.h.gaitRun = [3.0, 2.5]; }
    if (kind === 'loc') {
      F.home ||= { x: o.x, z: o.z, y: o.h.root.position.y, heading: o.h.root.rotation.y, pose: o.pose };
      if (o.pose === 'sit' && Math.hypot(o.x - F.home.x, o.z - F.home.z) < 0.05) {            // off the bench first
        F.state = 'standup'; F.t = 0; o.h.move('Sit', { mask: 'full', from: 1.4, fin: 0, fout: 0.55 });
      }
    }
    if (F.state === 'intro') {
      if (o.h.rag || o.down > 0) F.state = 'down';
      else if (F.mode === 'shove') F.state = 'approach';
      else if (ch) { F.state = 'guard'; if (rand() < 0.5) o.h.move(rand() < 0.5 ? 'FistShake' : 'Taunt', { mask: 'upper', speed: 1.3 }); }
      else introPose(F);
    }
    return F;
  }
  function engage(o, kind = 'ped', opts = {}) {
    if (!o || !o.h || !Number.isFinite(o.x) || !Number.isFinite(o.z)) return null;
    const cur = byO.get(o);
    if (cur && !cur.done && !cur.homing) {       // already at it: fresh callbacks; a fight upgrades a shove; a brawl turns on you
      if (cur.brawl) turnOnPlayer(cur);
      if (opts.onMoment) cur.onMoment = opts.onMoment;
      if (opts.onEnd) cur.onEnd = opts.onEnd;
      if (opts.mode === 'fight' && cur.mode === 'shove') toFight(cur);
      return cur.handle;
    }
    if (kind === 'ch' && (o.state === 'down' || o.state === 'gone' || o.h.rag)) return null;
    let home = null;
    if (cur && cur.homing) { const i = fighters.indexOf(cur); if (i >= 0) fighters.splice(i, 1); cur.done = true; home = cur.home; }
    const F = makeFighter(o, kind, opts, home);
    moment(F, 'start');
    if (kind !== 'ch') ctx.peds?.scare?.(o.x, o.z, 9);             // bystanders clear off
    return F.handle;
  }
  function introPose(F) {
    F.state = 'intro'; F.t = 0; F.introT = F.aggr > 0.75 && rand() < 0.5 ? 1.1 : 0.85;
    if (F.introT > 1) F.h.move('Taunt', { mask: 'full', speed: 1.25 });
    else F.h.move('SquareUp', { mask: 'full', speed: 1.3 });
  }
  function isFighting(o) {
    const F = o && byO.get(o);
    return !!F && !F.done && !F.homing && (!F.ch || o.state === 'aggro');
  }
  function end(o, why = 'ended') { const F = o && byO.get(o); if (F && !F.done && !F.homing) finish(F, why); }
  function moment(F, m) {
    const last = F.moments[m];
    if ((m === 'hurt' || m === 'land') && last !== undefined && F.age - last < 1.2) return;
    F.moments[m] = F.age;
    call(F.onMoment, m, F.handle);
  }
  function releaseToken(F, gap = 0.3) {
    if (token === F) { token = null; tokenGap = gap; }
    if (F.brawl && F.brawl.token === F) { F.brawl.token = null; F.brawl.gap = gap; }
  }
  // the end of a fight: onEnd(result) right away. A local then goes back to their seat / pitch (still ours but no longer
  // fighting): walking back if they won or you left; if they ran off, they're re-seated once you're well away.
  function finish(F, result) {
    if (F.done || F.homing) return;
    F.result = result;
    releaseToken(F);
    const B = F.brawl;
    if (B && !B.result) {                        // a brawl is decided by whoever leaves it first
      const other = F.side === 'a' ? 'b' : 'a', parted = B.mode === 'shove' && !B.escalated;
      if (result === 'win') brawlOver(B, F.side + '_won');
      else if (result === 'fled' || result === 'give_up' || result === 'down' || result === 'timeout') brawlOver(B, parted ? 'parted' : other + '_won');
      else if (result === 'stood') brawlOver(B, 'parted');
      else brawlOver(B, result);
    }
    const o = F.o;
    if (F.kind === 'loc' && F.home && !(Math.hypot(o.x - F.home.x, o.z - F.home.z) < 0.05)) {
      F.homing = true; F.t = 0; o.h.stopMove?.(0.2);
      F.state = result === 'fled' || result === 'give_up' || result === 'timeout' ? 'away' : 'home';
    } else { F.done = true; releaseFighter(F); }
    call(F.onEnd, result, F.handle);
  }
  function releaseFighter(F) {
    const o = F.o;
    if (o.h) { o.h.stopMove?.(0.25); o.h.guardDir = undefined; }
    o.ctrl = false;
    if (F.ch) {                                  // back to the crackhead's own script (main.js Crackhead)
      if (o.state === 'aggro') {
        const r = F.result;
        if (r === 'player_left') { call(o.say?.bind(o), 'lost', true); o.state = 'loiter'; o.cool = 25; }
        else if (r === 'fled' || r === 'give_up') { o.state = 'flee'; o.t = 12; }
        else { o.state = 'loiter'; o.cool = r === 'win' ? 30 : 20; }
      }
      o.windup = 0; o.kx = o.kz = 0; o.speed = 0;
      return;
    }
    if (F.kind === 'ped') {
      ctx.peds?._rehome?.(o, 0);                 // back onto the footpath network from wherever the fight took them
      o.scared = F.result === 'fled' || F.state === 'flee' ? 6 : 0;
      o.limp = 0;
    }
    if (F.kind === 'loc' && F.home) {
      o.x = F.home.x; o.z = F.home.z;
      if (F.home.pose === 'sit') o.h.setPos(o.x, F.home.y, o.z, F.home.heading);
      else o.h.setPos(o.x, gY(o.x, o.z), o.z, F.home.heading);
      o.h.update(0, 0, F.home.pose === 'sit' ? 'sit' : 'busk');   // (back in their pose now, even before addLocals runs)
    }
  }
  function toFight(F) {
    F.mode = 'fight';
    if (F.state !== 'down' && F.state !== 'getup' && F.state !== 'standup') { F.state = 'guard'; F.t = 0; }
    F.cool = 0.3;
  }
  function giveUp(F, how) {
    if (F.state === 'down' || F.state === 'getup') { F.afterUp = how; return; }
    if (F.ch) { finish(F, how === 'flee' ? 'fled' : 'give_up'); return; }   // (a crackhead runs off on his own script)
    F.state = how === 'flee' ? 'flee' : 'walkoff'; F.t = 0; F.leaveT = how === 'flee' ? rnd(3.5, 5.5) : rnd(2.5, 4);
    F.atk = null; releaseToken(F, 0.4);
    F.h.stopMove(0.2);
    if (how !== 'flee' && rand() < 0.5) F.h.gesture?.(pick(['dismiss', 'fist_shake', 'shake_head']));
    moment(F, 'give_up');
  }

  // someone swings at F from (ax, az): in guard, F may block it or slip it (by skill; better at reading the same punch
  // over and over)
  function defend(F, ax, az, key, m, impact, repeat) {
    if (F.state !== 'guard' || F.hurtT > 0) return;
    const o = F.o, dx = ax - o.x, dz = az - o.z, d = Math.hypot(dx, dz);
    if (d > 2.6 || (dx * Math.sin(o.heading) + dz * Math.cos(o.heading)) / (d || 1) <= 0.5) return;
    F.adapt = repeat ? Math.min(0.3, F.adapt + 0.08) : Math.max(0, F.adapt - 0.05);
    if (!m.heavy && !m.push && (key === 'jab' || key === 'cross') && rand() < F.slipP * 0.8 + F.adapt * 0.5) {
      F.state = 'slip'; F.t = 0; const sp = 1.15;
      F.h.move('Slip', { speed: sp, mask: 'full' });
      F.evade = [F.age + 0.03 / sp, F.age + 0.36 / sp];
      return;
    }
    if (rand() < clamp(F.blockP + F.adapt, 0, 0.85)) {
      F.state = 'block'; F.t = 0;
      F.h.move('Block', { hold: true, speed: 1.4, mask: 'full' });
      F.blockUntil = F.age + impact + 0.3;
    }
  }
  function readAttack(F, key) {                  // the player swings
    if (F.foe) return;
    defend(F, player.x, player.z, key, PLAYER_MOVES[key], PS.cur ? PS.cur.impact : 0.3, PS.repeatN > 0);
  }

  function hitFighter(F, H) {
    if (F.done || F.homing) return false;
    const o = F.o, byPlayer = !H.by;
    if (F.state === 'slip' && F.age >= F.evade[0] && F.age <= F.evade[1] && !H.push) return 'miss';
    if (byPlayer && F.foe) turnOnPlayer(F);      // you stepped into their brawl: now it's you
    const dx = H.fromX - o.x, dz = H.fromZ - o.z, d = Math.hypot(dx, dz) || 1;
    const facing = (dx * Math.sin(o.heading) + dz * Math.cos(o.heading)) / d > 0.3;
    F.poiseT = 0;
    if (F.state === 'block' && facing && F.t > 0.05) {
      if (H.heavy || H.key === 'kick') {           // guard broken
        damage(F, H, 0.4); F.poise += H.poise * 0.7; F.blockUntil = 0; F.h.release();
        if (F.done) return 'hit';
        knock(F, H.dirx, H.dirz, H.kb * 0.8);
        if (!checkDown(F, H)) stagger(F);
        moment(F, 'hurt');
        sfx.block?.();
        return 'hit';
      }
      damage(F, H, 0.1); F.poise += H.poise * 0.25;
      if (F.done) return 'hit';
      F.h.move('Block', { from: 0.07, hold: true, speed: 1.3, mask: 'full', xf: 0.08 });
      F.blockUntil = Math.max(F.blockUntil, F.age + 0.35);
      knock(F, H.dirx, H.dirz, 0.18 + (H.push ? 0.7 : 0));
      return 'block';
    }
    damage(F, H, 1); F.poise += H.poise;
    if (F.done) return 'hit';                    // (a crackhead down: his own script has him now)
    if (byPlayer && (F.state === 'flee' || F.state === 'walkoff')) assault(o, false);   // they'd had enough: that's an assault
    F.atk = null; releaseToken(F, 0.5);          // interrupted
    knock(F, H.dirx, H.dirz, H.kb);
    moment(F, 'hurt');
    if (checkDown(F, H)) return 'hit';
    if (H.react === 'stagger' || H.heavy) stagger(F);
    else hurt(F, H.react);
    if (F.state !== 'flee' && F.state !== 'walkoff') {
      if (F.mode === 'brace') F.afterStagger = F.aggr > 0.7 ? 'fight' : 'leave';          // shoved: have a go back, or part
      else if (F.mode === 'shove' && !F.foe) { if (rand() < 0.2 + 0.8 * F.aggr) toFight(F); else giveUp(F, 'flee'); }
      else if (!F.reckless && F.hp < 0.3 * F.hpMax && rand() < 0.3 * (1 - F.aggr) + 0.06) F.afterHurt = rand() < 0.6 ? 'flee' : 'walkoff';
    }
    return 'hit';
  }
  // a crackhead's own hp, lines and down / flee script take the damage (main.js Crackhead.hit); a KO throws him
  function damage(F, H, k) {
    const c = F.ch;
    if (!c) { F.hp -= H.dmg * k; return; }
    const dmg = H.dmg * k * (H.by ? 1 : 2.2);
    if (k < 1) { c.hp -= dmg; if (c.hp <= 0) c.hit(1, H.fromX, H.fromZ, !H.by); }   // (a chip on the guard: no fuss)
    else c.hit(dmg, H.fromX, H.fromZ, !H.by);
    c.kx = 0; c.kz = 0;                          // (the knockback is ours)
    F.hp = c.hp;
    if (!H.by && k >= 1) call(ctx.npcAI?.onPunch, c);
    if (c.state !== 'down') return;
    if ((H.heavy || H.push) && Ragdolls.hit(c.h, c, { vx: H.dirx * 4.4 / KSHARE, vz: H.dirz * 4.4 / KSHARE, mass: KMASS, key: 't', state: 'down', onUp: upAndFlee })) { /* thrown */ }
    else sfx.bodyFall?.(c.x, c.z);
    finish(F, 'down');
  }
  function checkDown(F, H) {
    if (F.ch) return false;                      // (crackheads go down on their own hp)
    const ko = F.hp <= 0;
    if (!ko && F.poise < F.poiseMax) return false;
    F.poise = 0;
    if (ko) F.beaten = true;
    knockDown(F, H.dirx, H.dirz, ko ? (H.heavy ? 5 : 4.5) : 4.25);
    return true;
  }
  function knock(F, dx, dz, m) { const v = m * 3.9; F.kx += dx * v; F.kz += dz * v; }
  function hurt(F, react) {
    F.state = 'hurt'; F.t = 0;
    const r = F.h.move(react === 'body' ? 'HitBody' : 'HitHead', { speed: 1.05, mask: 'full', xf: 0.08 });
    F.hurtT = Math.max(0.3, r.dur * 0.75 + (0.45 - 0.3 * F.skill) * 0.4);
  }
  function stagger(F) {
    F.state = 'stagger'; F.t = 0;
    const r = F.h.move('Stagger', { mask: 'full', xf: 0.09 });
    F.hurtT = r.dur * 0.85;
    F.rootName = 'Stagger'; F.rootT = 0; F.rootDone = 0; F.rootSpeed = 1;
  }
  function knockDown(F, dx, dz, u) {
    const o = F.o;
    F.state = 'down'; F.t = 0; F.atk = null; F.kx = F.kz = 0; F.rootName = null;
    releaseToken(F, 0.5);
    if (!o.h) return;                                // (no body any more: nothing to knock down - update ends the fight)
    o.h.stopMove(0.05); o.h.guardDir = undefined;
    const ok = Ragdolls.hit(o.h, o, { vx: dx * u / KSHARE, vz: dz * u / KSHARE, mass: KMASS, key: 'down' });
    if (!ok) { const T = F.beaten ? GETUP.beaten : GETUP.down; o.down = rnd(T[0], T[1]); o.heading = Math.atan2(-dx, -dz); sfx.bodyFall?.(o.x, o.z); }
    moment(F, 'down');
  }

  function npcStrike(F, a) {
    if (F.foe) return strikeNpc(F, F.foe, a);
    const o = F.o, m = a.m;
    const dx = player.x - o.x, dz = player.z - o.z, d = Math.hypot(dx, dz);
    const dot = (dx * Math.sin(o.heading) + dz * Math.cos(o.heading)) / (d || 1);
    if (d > m.reach || dot < m.arc || player.down > 0 || player.hp <= 0 || player.driving || globalThis.__newPlayer?.held?.()) return false;   // (held: online - src/newplayer.js guards, src/multiplayer/fights.js)
    if (player.dodgeT > 0) return false;                               // slipped it
    if (offLevel(o)) return false;                                     // (you're up on a deck over them: f0025)
    const dmg = m.dmg * F.power * F.dmgMul * rnd(0.85, 1.15);
    const kx0 = player.kx || 0, kz0 = player.kz || 0, hp0 = player.hp;
    PS.incoming = { F, m }; PS.lastAbsorb = null;
    ctx.hurtPlayer(dmg, o.x, o.z, player.riding && rand() < 0.5 ? 'knockoff' : null);
    PS.incoming = null;
    if (PS.lastAbsorb === 'block') {
      F.h.freezeT = 0.04;
      if (!m.heavy) { F.combo = null; }                                // bounced off the guard: the combo stops
      return 'block';
    }
    if (player.hp < hp0) {
      const k = clamp(m.kb, 0.15, 1.3);                                 // hurtPlayer's shove is ~1 m: scale it to the blow
      player.kx = kx0 + ((player.kx || 0) - kx0) * k; player.kz = kz0 + ((player.kz || 0) - kz0) * k;
      F.h.freezeT = 0.05; const h = pH(); if (h) h.freezeT = 0.05;
      shake(0.08 + 0.1 * (m.heavy ? 1 : 0));
      sfx.impact?.(m.knife ? 'stab' : m.push ? 'shove' : m.react === 'body' ? 'body' : 'head', m.heavy ? 0.85 : 0.45);
      PS.stats.taken++;
      moment(F, 'land');
      if (F.rob && player.money >= 5 && rand() < F.rob && !globalThis.__newPlayer?.shielded?.()) {   // (new-player grace: src/newplayer.js)                // a crackhead goes through your pockets
        const n = Math.min(Math.floor(player.money), Math.floor(rnd(5, 12)));
        player.money -= n; ctx.subtitle?.(`He nicked $${n} out of your pocket!`);
      }
      return 'hit';
    }
    return false;
  }
  // one of two people fighting lands (or doesn't) on the other: harder than on you (NVN), their guard and slips apply
  function strikeNpc(F, G, a) {
    const o = F.o, t = G.o, m = a.m;
    const dx = t.x - o.x, dz = t.z - o.z, d = Math.max(1e-4, Math.hypot(dx, dz));
    if (d > m.reach || (dx * Math.sin(o.heading) + dz * Math.cos(o.heading)) / d < m.arc || foeOut(G) || G.h.rag) return false;
    const H = { key: a.key, dmg: m.dmg * F.power * F.dmgMul * NVN.dmg * rnd(0.85, 1.15), poise: (m.poise || 20) * NVN.poise, kb: m.kb,
      react: m.react, heavy: !!m.heavy, push: !!m.push, charge: 0, fromX: o.x, fromZ: o.z, dirx: dx / d, dirz: dz / d, by: F };
    const r = hitFighter(G, H);
    if (r === 'hit') {
      F.h.freezeT = 0.05; if (!G.h.rag) G.h.freezeT = 0.05;
      sfx.impact?.(m.push ? 'shove' : m.react === 'body' ? 'body' : 'head', m.heavy ? 0.85 : 0.45, t.x, t.z);
      moment(F, 'land');
    } else if (r === 'block') { sfx.block?.(t.x, t.z); F.h.freezeT = 0.04; if (!m.heavy) F.combo = null; }
    return r;
  }
  /** a blow from another player online, refereed by the room (src/sim/net.js DAMAGE; main.js onPvpDamage): the reaction
   *  solo plays for a blow that lands - on the guard (the room let less through) or a flinch / stagger - and whatever you
   *  were throwing is gone. The damage itself is main.js hurtPlayer's. B: src/sim/pvp.js blowDamage. */
  function takeHit(B, blocked) {
    const h = pH();
    PS.lastAbsorb = blocked ? 'block' : 'hit';
    if (blocked) {
      h?.move('Block', { from: 0.07, hold: true, speed: 1.3, mask: player.speed > 0.6 ? 'upper' : 'full', xf: 0.08 });
      sfx.block?.(); shake(B.heavy ? 0.16 : 0.06);
      if (B.heavy) PS.guardBreakT = 0.7;
      PS.stats.blocked++;
      return;
    }
    PS.cur = null; PS.buffer = null; PS.charging = false;
    if (h) {
      if ((B.react === 'stagger' || B.heavy) && !(player.speed > 1)) h.move('Stagger', { mask: 'full', xf: 0.09 });
      else h.move(B.react === 'body' ? 'HitBody' : 'HitHead', { mask: player.speed > 0.6 ? 'upper' : 'full', speed: 1.1, xf: 0.08 });
      h.freezeT = 0.05;
    }
    shake(0.08 + 0.1 * (B.heavy ? 1 : 0));
    sfx.impact?.(B.push ? 'shove' : B.react === 'body' ? 'body' : 'head', B.heavy ? 0.85 : 0.45);
    PS.stats.taken++;
  }
  /** the guard is up and set (blocking: the online room is told - src/sim/net.js BTN.guard) */
  function guarding() { return PS.blockHeld && PS.blockT > 0.06 && PS.guardBreakT <= 0; }
  /** main.js hurtPlayer: melee coming at you is taken on the guard (blocking, facing it): 15% gets through (45% of a
   *  haymaker / uppercut, and it breaks the guard); otherwise you react to the blow. Returns the damage to apply. */
  function absorb(dmg, fx, fz) {
    PS.lastAbsorb = null;
    const dx = fx - player.x, dz = fz - player.z, d = Math.hypot(dx, dz);
    if (!(d > 0.05) || player.riding || player.driving) return dmg;
    const inc = PS.incoming, m = inc?.m, h = pH();
    const facing = (dx * Math.sin(player.heading) + dz * Math.cos(player.heading)) / d > 0.2;
    // (taking a blow doesn't square you up: only your own moves do - F / LMB, Z, R, the guard - see fightMode)
    if (PS.blockHeld && PS.blockT > 0.06 && PS.guardBreakT <= 0 && facing) {
      const heavy = !!m?.heavy;
      h?.move('Block', { from: 0.07, hold: true, speed: 1.3, mask: player.speed > 0.6 ? 'upper' : 'full', xf: 0.08 });
      sfx.block?.(); shake(heavy ? 0.16 : 0.06);
      if (heavy) { PS.guardBreakT = 0.7; }
      PS.lastAbsorb = 'block'; PS.stats.blocked++;
      return dmg * (heavy ? 0.45 : m?.knife ? 0.5 : 0.15);
    }
    PS.cur = null; PS.buffer = null; PS.charging = false;                // it lands: whatever you were throwing is gone
    if (h) {
      const react = m?.react || 'head';
      if (react === 'stagger' && !(player.speed > 1)) h.move('Stagger', { mask: 'full', xf: 0.09 });
      else h.move(react === 'body' ? 'HitBody' : 'HitHead', { mask: player.speed > 0.6 ? 'upper' : 'full', speed: 1.1, xf: 0.08 });
    }
    PS.lastAbsorb = 'hit';
    return dmg;
  }

  // ------------------------------------------------------------------ per-fighter step
  function pickCombo(F) {
    const s = F.skill, r = rand();
    if (F.weapon === 'knife') return r < 0.7 ? ['stab'] : ['jab', 'stab'];
    if (F.ch) return r < 0.42 ? ['haymaker'] : r < 0.6 ? ['jab', 'haymaker'] : r < 0.75 ? ['jab'] : r < 0.86 ? ['shove'] : ['jab', 'jab', 'cross'];   // wild
    let c;
    if (s < 0.3) c = r < 0.5 ? ['haymaker'] : r < 0.75 ? ['jab'] : r < 0.9 ? ['shove'] : ['cross'];
    else if (s < 0.65) c = r < 0.28 ? ['jab', 'cross'] : r < 0.46 ? ['haymaker'] : r < 0.62 ? ['jab'] : r < 0.78 ? ['hook'] : r < 0.9 ? ['kick'] : ['jab', 'jab', 'cross'];
    else c = r < 0.25 ? ['jab', 'cross', 'hook'] : r < 0.43 ? ['jab', 'cross'] : r < 0.57 ? ['kick'] : r < 0.7 ? ['jab', 'uppercut'] : r < 0.84 ? ['cross', 'hook'] : r < 0.92 ? ['jab'] : ['hook', 'uppercut'];
    return c.slice(0, Math.max(1, F.comboN));
  }
  function beginMove(F) {
    const key = F.combo[F.ci], m = NPC_MOVES[key];
    if (m.windup && !F.wound) {                                        // the telegraph: cocked and held
      F.wound = true; F.state = 'windup'; F.t = 0; F.windT = m.windup + 0.4 * (1 - F.skill);
      F.h.move('Windup', { hold: true, mask: 'full' });
      return;
    }
    const r = F.h.move(m.clip, { speed: F.speed, mask: 'full', xf: 0.12 });
    F.atk = { key, m, t: 0, dur: r.dur, impact: r.impact ?? r.dur * 0.35, done: false, whoosh: false };
    F.state = 'attack'; F.t = 0;
    if (F.foe) defend(F.foe, F.o.x, F.o.z, key, m, F.atk.impact, false);   // the other one sees it coming
  }
  function face(F, tx, tz, rate, dt) {
    const o = F.o, th = Math.atan2(tx - o.x, tz - o.z);
    o.heading += clamp(wrap(th - o.heading), -rate * dt, rate * dt);
  }
  function stepBody(F, vx, vz, dt) {
    const o = F.o, ox = o.x, oz = o.z;
    let nx = o.x + (vx + F.kx) * dt, nz = o.z + (vz + F.kz) * dt;
    F.kx *= Math.pow(0.02, dt); F.kz *= Math.pow(0.02, dt);
    const px = nx - player.x, pz = nz - player.z, pd = Math.hypot(px, pz);
    if (pd < MIN_SEP && pd > 1e-4 && !(player.down > 0)) { nx = player.x + px / pd * MIN_SEP; nz = player.z + pz / pd * MIN_SEP; }
    for (const G of fighters) {
      if (G === F || G.done || G.h.rag) continue;
      const gx = nx - G.o.x, gz = nz - G.o.z, gd = Math.hypot(gx, gz), min = G === F.foe ? MIN_SEP : 0.8;
      if (gd < min && gd > 1e-4) { nx += gx / gd * (min - gd) * 0.5; nz += gz / gd * (min - gd) * 0.5; }
    }
    const p = { x: nx, z: nz };
    ctx.col?.resolve?.(p, 0.3, gY(nx, nz));
    // (never a step or a shove from dry ground into water: a pond, the lagoon, the fountain are walkable for the
    // player's wading, but a fight stays on its feet at the edge; src/osm/data.js isWater)
    const wet = ctx.W?.isWater, intoWater = !!wet && wet(p.x, p.z) && !wet(ox, oz);
    if ((walk(p.x, p.z) && !intoWater) || !walk(ox, oz)) { o.x = p.x; o.z = p.z; }
    F.spd = Math.hypot(o.x - ox, o.z - oz) / Math.max(dt, 1e-4);
  }
  function rootMotion(F, dt) {                   // Stagger (pushed back) / GetUp (stands up ahead): the clip's own curve
    const I = moveInfo(F.rootName)?.root;
    if (!I) { F.rootName = null; return; }
    F.rootT += dt * (F.rootSpeed || 1);         // (clip time: GetUp runs quickened, GETUP)
    const e = EASE[I.ease] || ss, u = clamp((F.rootT - I.t0) / (I.t1 - I.t0), 0, 1), dist = (I.back || I.fwd || 0) * e(u);
    const step = dist - F.rootDone; F.rootDone = dist;
    const dir = I.back ? F.o.heading + Math.PI : F.o.heading;
    stepBody(F, Math.sin(dir) * step / Math.max(dt, 1e-4), Math.cos(dir) * step / Math.max(dt, 1e-4), dt);
    if (u >= 1) F.rootName = null;
  }

  function stepFighter(F, dt) {
    const o = F.o, h = F.h;
    if (F.ch && o.state !== 'aggro') { finish(F, o.state === 'down' ? 'down' : o.state === 'flee' ? 'fled' : 'ended'); return; }
    if (h.freezeT > 0) { place(F); if (h.glb) h.update(dt, 0, poseOf(F)); else h.freezeT -= dt; return; }   // hit-stop
    F.age += dt; F.t += dt; F.hurtT -= dt; F.poiseT += dt; F.hesT -= dt;
    if (F.poiseT > 1.2) F.poise = Math.max(0, F.poise - 14 * dt);
    if (F.ch) F.hp = o.hp;
    const G = F.foe, T = G ? G.o : player;
    const dx = T.x - o.x, dz = T.z - o.z, d = Math.max(1e-4, Math.hypot(dx, dz));
    const tDown = G ? foeOut(G) : player.down > 0 || player.hp <= 0;
    // you walked (ran) off: it's over (a crackhead chases you a lot further)
    if (!G && !F.homing && F.state !== 'down' && F.state !== 'getup' && !GONE.has(F.state)) {
      F.farT = d > F.leaveD || offLevel(o) ? F.farT + dt : 0;          // (or up on a deck they can't get to: f0025)
      if (F.farT > F.leaveT0) { finish(F, 'player_left'); return; }
    }
    let vx = 0, vz = 0, pose = 'guard';
    switch (F.state) {
      case 'standup': {                        // off the bench (0.55 s): forward and down onto the footpath
        const H0 = F.home, k = ss(F.t / 0.55), fx = Math.sin(H0.heading), fz = Math.cos(H0.heading);
        o.x = H0.x + fx * 0.32 * k; o.z = H0.z + fz * 0.32 * k; o.heading = H0.heading;
        h.setPos(o.x, H0.y + (gY(o.x, o.z) - H0.y) * k, o.z, o.heading);
        h.update(dt, 0, 'walk');
        if (F.t >= 0.55) { if (F.mode === 'shove') { F.state = 'approach'; F.t = 0; } else if (F.mode === 'brace') { F.state = 'brace'; F.t = 0; } else introPose(F); }
        return;
      }
      case 'intro':
        face(F, T.x, T.z, 6, dt);
        if (tDown) { gloat(F); break; }
        if (F.t >= F.introT) { h.stopMove(0.3); F.state = 'guard'; F.t = 0; }
        break;
      case 'brace':                            // about to be shoved (a brawl in shove mode): they stand there and take it
        pose = 'walk'; face(F, T.x, T.z, 6, dt);
        if (!G || G.done || GONE.has(G.state)) giveUp(F, 'walkoff');
        break;
      case 'approach': {                       // shove: walk up to them
        pose = 'walk'; face(F, T.x, T.z, 7, dt);
        const sp = 1.5 + 0.8 * F.aggr;
        if (d > 1.15) { vx = dx / d * sp; vz = dz / d * sp; }
        if (d <= 1.2 && !tDown) { const r = h.move('Shove', { speed: 1, mask: 'full', xf: 0.1 }); F.atk = { key: 'shove', m: NPC_MOVES.shove, t: 0, dur: r.dur, impact: r.impact ?? 0.27, done: false, whoosh: false }; F.state = 'shoving'; F.t = 0; }
        else if (d > 8 || F.t > 12 || tDown) { F.state = 'stand'; F.t = 0; F.standT = rnd(2.5, 4); h.move('SquareUp', { hold: F.standT, mask: 'full' }); }
        break;
      }
      case 'shoving': {
        pose = 'walk'; const a = F.atk; a.t += dt; face(F, T.x, T.z, a.t < a.impact ? 5 : 1, dt);
        if (!a.done && a.t >= a.impact) {
          a.done = true;
          const r = npcStrike(F, a);
          if (r !== 'hit' && r !== 'block') sfx.swing?.(0.3, o.x, o.z);
        }
        if (a.t >= a.dur && F.state === 'shoving') { F.atk = null; F.state = 'stand'; F.t = 0; F.standT = rnd(G ? 1.5 : 3, G ? 2.5 : 5); h.move('SquareUp', { hold: F.standT, mask: 'full', xf: 0.15 }); }
        break;
      }
      case 'stand':                            // standing their ground, squared up
        pose = 'walk'; face(F, T.x, T.z, 5, dt);
        if (F.t > F.standT + 1.2) { finish(F, 'stood'); return; }
        break;
      case 'guard': {
        if (tDown) { gloat(F); break; }
        if (F.afterHurt) { const how = F.afterHurt; F.afterHurt = null; giveUp(F, how); break; }
        if (F.age > F.maxT) { F.timedOut = true; giveUp(F, 'walkoff'); break; }
        if (d > 4.2 || (F.chasing && d > 2.8)) {   // they backed off: close the distance (walking, then running)
          F.chasing = true;
          pose = 'walk'; face(F, T.x, T.z, 8, dt);
          const sp = F.ch ? (player.riding && !G ? CRACKHEAD.chaseRiding : F.chase) : Math.min(F.chase, 1.2 + (d - 4) * 1.2);
          vx = dx / d * sp; vz = dz / d * sp;
          break;
        }
        F.chasing = false;
        face(F, T.x, T.z, 9, dt);
        const B = F.brawl;
        const mine = B ? (B.token === F || (!B.token && B.gap <= 0)) : (token === F || (!token && tokenGap <= 0));
        const slot = mine || B ? 0 : 1 + fighters.filter(X => !X.done && !X.foe).indexOf(F) % 2;
        const want = mine ? F.range : B ? F.range + 0.55 : 2.0 + 0.4 * slot;
        const ux = dx / d, uz = dz / d;
        let f = 0;
        if (d > want + 0.18) f = Math.min(F.move, (d - want) * 2.4);
        else if (d < want - 0.22) f = -Math.min(F.move * 0.8, (want - d) * 2.2);
        F.circleT -= dt;
        if (F.circleT <= 0) { F.circleT = F.reckless ? rnd(0.35, 1.1) : rnd(1.3, 3.2); F.circle = rand() < 0.2 ? 0 : rand() < 0.5 ? -1 : 1; }
        if (F.reckless && F.hesT <= -0.5 && rand() < dt * 0.7) F.hesT = rnd(0.2, 0.5);       // twitchy: stops dead, then goes again
        const side = F.circle * (0.25 + 0.55 * F.skill + (F.reckless ? 0.35 : 0)) * (d < 3 ? 1 : 0);
        if (F.hesT <= 0) { vx = ux * f + uz * side; vz = uz * f - ux * side; }
        F.cool -= dt;
        if (F.cool <= 0 && d < F.range + (F.reckless ? CRACKHEAD.reach : 0.45) && mine && F.hurtT <= 0) {
          if (B) B.token = F; else token = F;
          F.combo = pickCombo(F); F.ci = 0; F.wound = false; beginMove(F);
        }
        break;
      }
      case 'windup':                           // cocked, telegraphing the haymaker
        face(F, T.x, T.z, 5, dt);
        if (tDown) { gloat(F); break; }
        if (d > F.range + 0.2) { vx = dx / d * 0.8; vz = dz / d * 0.8; }
        if (F.t >= F.windT) beginMove(F);
        break;
      case 'attack': {
        const a = F.atk; if (!a) { F.state = 'guard'; break; }
        a.t += dt;
        face(F, T.x, T.z, a.t < a.impact ? 6 : 1.5, dt);
        if (a.t < a.impact && d > F.range) { const sp = Math.min(F.reckless ? 3.2 : 1.8, (d - F.range) / Math.max(0.05, a.impact - a.t)); vx = dx / d * sp; vz = dz / d * sp; }
        if (!a.whoosh && a.t >= a.impact - 0.07) { a.whoosh = true; sfx.swing?.(a.m.swing, o.x, o.z); }
        if (!a.done && a.t >= a.impact) { a.done = true; a.res = npcStrike(F, a); }
        if (F.state !== 'attack') break;       // (the blow ended something: a crackhead down, a brawl over)
        const more = F.combo && F.ci + 1 < F.combo.length;
        if (more && a.done && a.t >= a.impact + 0.12 && !tDown) { F.ci++; beginMove(F); break; }
        if (a.t >= a.dur || (tDown && a.done && a.t >= a.impact + 0.15)) {
          F.atk = null; F.state = 'guard'; F.t = 0; F.cool = rnd(F.coolR[0], F.coolR[1]); releaseToken(F, 0.25 + rand() * 0.4);
        }
        break;
      }
      case 'block':
        face(F, T.x, T.z, 8, dt);
        if (F.age >= F.blockUntil) { h.release(); F.state = 'guard'; F.t = 0; F.cool = Math.min(F.cool, 0.25 + 0.4 * (1 - F.skill)); }   // counter
        break;
      case 'slip':
        face(F, T.x, T.z, 6, dt);
        if (F.t >= 0.5) { F.state = 'guard'; F.t = 0; F.cool = Math.min(F.cool, 0.2); }
        break;
      case 'hurt':
        if (F.hurtT <= 0) { F.state = 'guard'; F.t = 0; F.cool = Math.max(F.cool, F.reckless ? 0.15 : 0.3 + 0.5 * (1 - F.skill)); }
        break;
      case 'stagger':
        if (F.t >= 1.05) {
          const next = F.afterStagger; F.afterStagger = null;
          if (next === 'fight') escalate(F.brawl, F);
          else if (next === 'leave') giveUp(F, rand() < 0.3 ? 'flee' : 'walkoff');
          else { F.state = 'guard'; F.t = 0; F.cool = Math.max(F.cool, 0.4); }
        }
        break;
      case 'down': {
        if (h.rag) { F.t = 0; return; }        // the ragdoll has them (it poses and places them)
        if (o.down > 0) {                      // canned: on the ground, then the GetUp clip
          o.down -= dt; pose = 'down';
          if (o.down <= 0) {
            o.down = 0; h.move('GetUp', { mask: 'full', fin: 0.1, from: GETUP.from, speed: GETUP.speed });
            F.state = 'getup'; F.t = 0; F.rootName = 'GetUp'; F.rootT = GETUP.from; F.rootDone = 0; F.rootSpeed = GETUP.speed;
          }
          break;
        }
        h.resync?.();                          // up again (the ragdoll's own get-up): the mixer poses everything again
        F.state = 'recover'; F.t = 0;
        break;
      }
      case 'getup':                            // (GetUp clip time: on the ground to 1.2 s, up by 1.85 s)
        pose = GETUP.clipT(F.t) < 1.2 ? 'down' : 'guard';
        if (GETUP.clipT(F.t) >= 1.85) { F.state = 'recover'; F.t = 0; }
        break;
      case 'recover': {
        face(F, T.x, T.z, 5, dt);
        if (F.t < 0.2) break;
        const how = F.afterUp || (F.beaten ? (rand() < 0.5 + 0.3 * (1 - F.aggr) ? 'flee' : 'walkoff') : null)
          || (G && foeBeaten(G) ? 'walkoff' : null)
          || (F.hp < 0.4 * F.hpMax && rand() < 0.7 - 0.6 * F.aggr ? 'walkoff' : null);
        F.afterUp = null;
        if (how) giveUp(F, how);
        else if (F.mode === 'shove') { F.state = 'stand'; F.t = 0; F.standT = rnd(2, 3); h.move('SquareUp', { hold: F.standT, mask: 'full' }); }
        else { F.state = 'guard'; F.t = 0; F.cool = 0.8; if (rand() < 0.4) h.move('Taunt', { mask: 'full', speed: 1.3 }); }
        break;
      }
      case 'taunt':                            // their foe's down: they stop and gloat; if that was it, it's over
        pose = 'walk'; face(F, T.x, T.z, 4, dt);
        if (F.t > 2.6) {
          if (!G || foeBeaten(G)) { finish(F, 'win'); return; }
          if (!foeOut(G)) { F.state = 'guard'; F.t = 0; F.cool = 0.6; }   // (they got back up: at it again)
        }
        break;
      case 'flee': {
        pose = 'walk';
        const ax = -dx / d, az = -dz / d, sp = 4.3 + 0.8 * (1 - F.tough);
        vx = ax * sp; vz = az * sp; face(F, o.x + ax, o.z + az, 8, dt);
        if (F.t > F.leaveT || d > 25) { finish(F, 'fled'); return; }
        break;
      }
      case 'walkoff': {
        pose = 'walk';
        const ax = -dx / d, az = -dz / d;
        if (F.t > 0.8) { vx = ax * 1.35; vz = az * 1.35; face(F, o.x + ax, o.z + az, 4, dt); }
        if (F.t > F.leaveT) { finish(F, F.timedOut ? 'timeout' : 'give_up'); return; }
        break;
      }
      case 'away': {                           // a local who ran off: out of your way, then back on their seat unseen
        pose = 'walk';
        if (h.rag) return;
        if (o.down > 0) { o.down = 0; h.resync?.(); }
        const px = o.x - player.x, pz = o.z - player.z, pd = Math.max(1e-4, Math.hypot(px, pz));
        if (F.t < 4) { vx = px / pd * 1.3; vz = pz / pd * 1.3; face(F, o.x + px, o.z + pz, 4, dt); }
        if (pd > 30 || F.t > 90) { F.done = true; releaseFighter(F); return; }
        break;
      }
      case 'home': {                           // a local: back to their seat / pitch, then sit down
        pose = 'walk';
        const H0 = F.home, sx = H0.pose === 'sit' ? H0.x + Math.sin(H0.heading) * 0.32 : H0.x, sz = H0.pose === 'sit' ? H0.z + Math.cos(H0.heading) * 0.32 : H0.z;
        const hx = sx - o.x, hz = sz - o.z, hd = Math.hypot(hx, hz);
        if (h.rag) return;
        if (o.down > 0) { o.down = 0; h.resync?.(); }
        if (hd > 0.12 && F.t < 40) { const sp = Math.min(1.3, hd * 3); vx = hx / hd * sp; vz = hz / hd * sp; face(F, sx, sz, 6, dt); }
        else if (H0.pose === 'sit') { F.state = 'sitdown'; F.t = 0; F.sx = o.x; F.sz = o.z; h.move('Idle', { mask: 'full', from: 1.4, fin: 0, fout: 0.6 }); }
        else { o.heading = H0.heading; F.done = true; releaseFighter(F); return; }
        break;
      }
      case 'sitdown': {
        const H0 = F.home, k = ss(F.t / 0.6);
        o.x = F.sx + (H0.x - F.sx) * k; o.z = F.sz + (H0.z - F.sz) * k; o.heading = H0.heading;
        h.setPos(o.x, gY(o.x, o.z) + (H0.y - gY(o.x, o.z)) * k, o.z, o.heading);
        h.update(dt, 0, 'sit');
        if (F.t >= 0.6) { F.done = true; releaseFighter(F); }
        return;
      }
    }
    if (F.done || F.homing && F.state !== 'away' && F.state !== 'home') return;
    if (F.rootName) rootMotion(F, dt);
    stepBody(F, vx, vz, dt);
    place(F);
    if (pose === 'guard') {                    // footwork paced and pointed by how they really moved (shoved back: steps back)
      h.guardDir = undefined;
      h.update(dt, F.spd > 0.1 ? F.spd : 0, 'guard');
    } else h.update(dt, pose === 'down' ? 0 : F.spd, pose);
  }
  function gloat(F) {                             // their foe is down: they stop and taunt (that's the fight, if it's you)
    F.state = 'taunt'; F.t = 0; F.atk = null; releaseToken(F);
    F.h.move(rand() < 0.6 ? 'Taunt' : 'FistShake', { mask: 'full', xf: 0.12 });
    if (!F.foe || foeBeaten(F.foe)) { moment(F, 'win'); if (F.brawl) brawlOver(F.brawl, F.side + '_won'); }
  }
  function poseOf(F) { return F.state === 'down' ? 'down' : F.state === 'flee' || F.state === 'walkoff' || F.state === 'approach' ? 'walk' : 'guard'; }
  function place(F) { const o = F.o; if (!F.h.rag) F.h.setPos(o.x, gY(o.x, o.z), o.z, o.heading); }

  // ------------------------------------------------------------------ people fighting each other
  // combat.brawl(a, aKind, b, bKind, { mode, reason, aStats, bStats, onMoment(who, moment), onEnd(result) }): a starts
  // it. 'fight': they square up on each other, circle, trade blows, block and slip, until one is knocked out or gives
  // up and runs; the winner gloats, both walk off. 'shove': a shoves b once; b staggers, then backs off or storms off
  // (moment give_up) unless b is aggressive (aggression > 0.7): then it's a fight. Result: 'a_won' | 'b_won' | 'parted'
  // (shove, no fight) | 'split' (the police turned up, or it went on too long) | 'player' (you hit one of them: that one
  // turns on you, the other walks off) | 'ended'. One at a time, within BRAWL.near of the player; onlookers scatter or
  // stop a few metres off to watch.
  let activeBrawl = null;
  function brawl(a, aKind, b, bKind, opts = {}) {
    if (activeBrawl || !a?.h || !b?.h || a === b) return null;
    if (![a, b].every(o => Number.isFinite(o.x) && Number.isFinite(o.z) && !o.h.rag && !(o.down > 0))) return null;
    if (aKind === 'drv' || bKind === 'drv' || ((aKind === 'esh' || bKind === 'esh') && !opts.standover)) return null;   // (their owners drive those)
    if ([[a, aKind], [b, bKind]].some(([o, k]) => k === 'ch' && o.state !== 'loiter' && o.state !== 'beg' && o.state !== 'aggro')) return null;
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
    if (Math.hypot(mx - player.x, mz - player.z) > BRAWL.near) return null;
    if (byO.get(a)?.done === false || byO.get(b)?.done === false || isFighting(a) || isFighting(b)) return null;
    if (policeSees(mx, mz)) return null;
    const mode = opts.mode === 'shove' ? 'shove' : 'fight';
    const B = { mode, reason: opts.reason || '', onMoment: opts.onMoment || null, onEnd: opts.onEnd || null, t: 0, token: null, gap: 0.6,
      result: null, escalated: false, watchers: [], x: mx, z: mz, copT: 0.5, gestT: 2, overT: 0, maxT: rnd(BRAWL.maxT[0], BRAWL.maxT[1]) };
    const A = makeFighter(a, aKind, { ...(opts.aStats || {}), mode });
    const C = makeFighter(b, bKind, { ...(opts.bStats || {}), mode: 'fight' });
    A.foe = C; C.foe = A; A.brawl = C.brawl = B; A.side = 'a'; C.side = 'b'; A.maxT = C.maxT = 1e9;
    A.onMoment = m => call(B.onMoment, 'a', m, B.handle); C.onMoment = m => call(B.onMoment, 'b', m, B.handle);
    if (mode === 'shove') {
      C.mode = 'brace';
      if (C.state === 'intro') { C.state = 'brace'; C.t = 0; C.h.stopMove(0.2); if (rand() < 0.5) C.h.gesture?.('hands_up'); }
    }
    B.A = A; B.B = C; activeBrawl = B;
    B.handle = { get a() { return a; }, get b() { return b; }, get mode() { return B.mode; }, get result() { return B.result; },
      get done() { return !!B.result; }, end: why => stopBrawl(B, why || 'ended'), brawl: B };
    crowd(B);
    moment(A, 'start'); moment(C, 'start');
    return B.handle;
  }
  function brawlOver(B, result) {
    if (B.result) return;
    B.result = result; B.overT = 0;
    call(B.onEnd, result, B.handle);
  }
  function stopBrawl(B, why, how = 'walkoff') {
    brawlOver(B, why);
    for (const F of [B.A, B.B]) {
      if (!F || F.done || F.homing || F.brawl !== B || GONE.has(F.state)) continue;
      if (F.ch) { finish(F, how === 'flee' ? 'fled' : 'give_up'); continue; }
      giveUp(F, how);
    }
  }
  function escalate(B, by) {                     // shoved, and they're having a go back: a proper fight now
    if (!B || B.result) return;
    B.escalated = true; B.mode = 'fight';
    for (const F of [B.A, B.B]) {
      if (!F || F.done || F.homing) continue;
      F.mode = 'fight';
      if (F === by) introPose(F);
      else if (F.state === 'stand' || F.state === 'brace' || F.state === 'shoving') { F.h.stopMove(0.2); F.state = 'guard'; F.t = 0; F.cool = 0.5; }
      moment(F, 'start');
    }
  }
  function turnOnPlayer(F) {                     // you got involved: this one's fighting you now; the other walks off
    const B = F.brawl, G = F.foe;
    F.foe = null; F.brawl = null; F.mode = 'fight'; F.maxT = F.age + 45; F.afterStagger = null;
    releaseToken(F);
    if (F.state === 'brace' || F.state === 'stand' || F.state === 'taunt' || F.state === 'approach') { F.h.stopMove(0.2); F.state = 'guard'; F.t = 0; }
    F.cool = Math.min(F.cool, 0.4);
    if (B) {
      brawlOver(B, 'player');
      if (G && !G.done && !G.homing) { G.brawl = null; if (!GONE.has(G.state)) { if (G.ch) finish(G, 'give_up'); else giveUp(G, 'walkoff'); } }
    }
  }
  function crowd(B) {                             // too close: out of the way; a few stop to watch (the nearest always); some clear off
    const near = [];
    for (const p of ctx.peds?.list || []) {
      if (p.ctrl || p.down > 0 || !p.h?.root?.visible || p.h.rag) continue;
      const d = Math.hypot(p.x - B.x, p.z - B.z);
      if (d <= BRAWL.crowdR) near.push({ p, d });
    }
    near.sort((u, v) => u.d - v.d);
    for (const { p, d } of near) {
      if (d < 3.5) p.scared = 6;
      else if (B.watchers.length < BRAWL.watchers && (!B.watchers.length || rand() < 0.6)) { B.watchers.push({ p, speed: p.speed }); p.speed = 0; p.scared = 0; }
      else if (rand() < 0.5) p.scared = 5 + 3 * rand();
    }
  }
  function releaseWatchers(B) {
    for (const w of B.watchers) if (w.p.speed === 0) w.p.speed = w.speed;
    B.watchers.length = 0;
  }
  function stepBrawl(B, dt) {
    B.t += dt; B.gap -= dt;
    if (B.token && (B.token.done || (B.token.state !== 'attack' && B.token.state !== 'windup'))) B.token = null;
    const live = [B.A, B.B].filter(F => F && !F.done && !F.homing && (F.brawl === B || F.foe === (F === B.A ? B.B : B.A)));
    if (live.length) { B.x = live.reduce((s, F) => s + F.o.x, 0) / live.length; B.z = live.reduce((s, F) => s + F.o.z, 0) / live.length; }
    if (!B.result) {
      if (Math.hypot(B.x - player.x, B.z - player.z) > BRAWL.far) stopBrawl(B, 'ended');
      else if (B.t > B.maxT) stopBrawl(B, 'split');
      else if ((B.copT -= dt) <= 0) { B.copT = 0.5; if (policeSees(B.x, B.z)) stopBrawl(B, 'split', 'flee'); }
    } else B.overT += dt;
    for (const w of B.watchers) {                 // (after peds.update: they face the fight)
      const p = w.p;
      if (!p.h || p.ctrl || p.down > 0 || p.h.rag) continue;   // (!p.h: a watcher's body let go - online, a shared walker's presenter)
      p.speed = 0; p.scared = 0;
      p.heading = Math.atan2(B.x - p.x, B.z - p.z);
      p.h.setPos(p.x, gY(p.x, p.z), p.z, p.heading);
    }
    if (B.watchers.length && !B.result && (B.gestT -= dt) <= 0) {
      B.gestT = rnd(1.8, 3.6);
      const w = pick(B.watchers);
      if (!w.p.ctrl && !(w.p.down > 0)) w.p.h.gesture?.(pick(WATCH_GESTURES));
    }
    if (B.result && B.overT > 2) releaseWatchers(B);
    if (!live.length) { releaseWatchers(B); if (activeBrawl === B) activeBrawl = null; }
  }
  /** a police car or officer (crime.S) within BRAWL.copD of (x, z) with a clear line of sight */
  function policeSees(x, z) {
    const S = ctx.crime?.S;
    if (!S) return false;
    const y = gY(x, z) + 1.3;
    for (const list of [S.units, S.officers]) for (const u of list || []) {
      if (!u || u.leaving || !Number.isFinite(u.x) || Math.hypot(u.x - x, u.z - z) > BRAWL.copD) continue;
      if (!sightBlocked(env, u.x, gY(u.x, u.z) + 1.6, u.z, x, y, z)) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ eshays standing over someone (src/eshays.js)
  // eshays.js asks every roaming pack each step: combat.standover(P, dt) -> true while we have the pack (it skips them).
  // Rarely (BRAWL.standoverGap), a pack near you (but not on top of you) closes round a lone passer-by and the nearest
  // lad has a go (a brawl the victim is built to lose); the rest stand round in a ring egging it on, then they move on.
  let SO = null, soNext = rnd(BRAWL.standoverFirst[0], BRAWL.standoverFirst[1]);
  function standover(P, dt) {
    if (SO) return SO.P === P ? stepStandover(SO, dt) : false;
    if (clock < soNext || activeBrawl || !P || !ctx.peds?.list) return false;
    if ((P.soT = (P.soT ?? 2 * rand()) - dt) > 0) return false;
    P.soT = 2;
    if (fighters.some(F => !F.done && !F.homing && !F.foe)) return false;          // (not while you're in a fight)
    const lads = (P.lads || []).filter(m => m.state === 'ok' && m.h?.root?.visible && !m.knife && !m.h.rag);
    if (lads.length < 2) return false;
    const dp = Math.hypot(lads[0].x - player.x, lads[0].z - player.z);
    if (dp > BRAWL.near - 5 || dp < 8) return false;
    let victim = null, bd = 7;
    for (const p of ctx.peds.list) {
      if (p.ctrl || p.down > 0 || p.scared > 0 || !p.h?.root?.visible || p.h.rag) continue;
      const d = Math.hypot(p.x - lads[0].x, p.z - lads[0].z);
      if (d >= bd || ctx.peds.list.some(q => q !== p && !(q.down > 0) && Math.hypot(q.x - p.x, q.z - p.z) < 3.5)) continue;   // alone
      bd = d; victim = p;
    }
    if (!victim || rand() > 0.35) return false;
    let puncher = lads[0];
    for (const m of lads) if (Math.hypot(m.x - victim.x, m.z - victim.z) < Math.hypot(puncher.x - victim.x, puncher.z - victim.z)) puncher = m;
    const H = brawl(puncher, 'esh', victim, 'ped', { mode: 'fight', reason: 'eshay standover', standover: true,
      aStats: { skill: 0.5, aggression: 0.95, toughness: 0.65 }, bStats: { skill: 0.12, aggression: 0.08, toughness: 0.3 } });
    if (!H) return false;
    soNext = clock + rnd(BRAWL.standoverGap[0], BRAWL.standoverGap[1]);
    SO = { P, B: H.brawl, puncher, victim, ring: lads.filter(m => m !== puncher), t: 0, gestT: 1, after: 0 };
    return true;
  }
  function stepStandover(S, dt) {
    S.t += dt;
    const v = S.victim, F = byO.get(S.puncher);
    const cx = v.ctrl ? v.x : S.puncher.x, cz = v.ctrl ? v.z : S.puncher.z;
    const base = Math.atan2(S.puncher.x - cx, S.puncher.z - cz), n = S.ring.length;
    S.ring.forEach((m, i) => {                    // a loose ring round the victim, facing in
      if (m.state !== 'ok' || m.h.rag) return;
      const a = base + (i + 1) * (TAU / (n + 1)), tx = cx + Math.sin(a) * 2.4, tz = cz + Math.cos(a) * 2.4;
      const mx = tx - m.x, mz = tz - m.z, md = Math.hypot(mx, mz), st = Math.min(md, 1.8 * dt);
      const ox = m.x, oz = m.z;
      if (md > 0.15) { const p = { x: m.x + mx / md * st, z: m.z + mz / md * st }; ctx.col?.resolve?.(p, 0.3, gY(p.x, p.z)); if (walk(p.x, p.z)) { m.x = p.x; m.z = p.z; } }
      m.speed = Math.hypot(m.x - ox, m.z - oz) / Math.max(dt, 1e-4);
      m.heading = Math.atan2(cx - m.x, cz - m.z);
      m.h.setPos(m.x, gY(m.x, m.z), m.z, m.heading);
      m.h.update(dt, m.speed > 0.2 ? m.speed : 0, 'walk');
    });
    if ((S.gestT -= dt) <= 0 && n) { S.gestT = rnd(1.2, 2.6); const m = pick(S.ring); if (m.state === 'ok') m.h.gesture?.(pick(RING_GESTURES)); }
    if (S.B.result && (!F || F.done)) { if ((S.after += dt) > 1.8) { SO = null; return false; } }
    if (S.t > 45) { stopBrawl(S.B, 'ended'); if (F && !F.done) { F.done = true; F.result = 'ended'; releaseFighter(F); } SO = null; return false; }
    return true;
  }
  function abortStandover() {                     // the pack turned (on you): hand the lad straight back to them
    const S = SO; SO = null;
    const F = byO.get(S.puncher);
    if (F && !F.done && !F.homing) { brawlOver(S.B, 'player'); F.done = true; F.result = 'player'; releaseFighter(F); }
    const V = byO.get(S.victim);
    if (V && !V.done && !V.homing && !GONE.has(V.state)) { V.brawl = null; giveUp(V, 'flee'); }
  }

  // ------------------------------------------------------------------ per frame (after peds.update, before the AI)
  function update(dt) {
    clock += dt; tokenGap -= dt; scareT -= dt;
    if (token && (token.done || (token.state !== 'attack' && token.state !== 'windup'))) token = null;
    // a crackhead who goes for you: fought here while he's aggro (main.js Crackhead leaves him to us: c.ctrl)
    for (const c of ctx.crackheads || []) {
      if (c.state !== 'aggro' || c.ctrl || c.h?.rag || player.driving) continue;
      const cur = byO.get(c);
      if ((cur && !cur.done) || Math.hypot(c.x - player.x, c.z - player.z) > 60) continue;
      engage(c, 'ch', {});
    }
    if (SO && SO.P.mode !== 'roam') abortStandover();
    stepPlayer(dt);
    for (let i = fighters.length - 1; i >= 0; i--) {
      const F = fighters[i];
      if (F.done) { fighters.splice(i, 1); continue; }
      // (their body is gone from under the fight - online a shared walker's is let go by its presenter: another player's
      //  DETACH came for them, the room changed: the fight is over for them, not a crash every frame that stopped the
      //  rest of the step - the birds, the buskers, the people after combat in simulateStep froze on that screen)
      if (!F.o.h) { F.done = true; F.result ||= 'gone'; releaseFighter(F); call(F.onEnd, 'gone', F.handle); fighters.splice(i, 1); continue; }
      // shown again every frame: main.js cullPeople() hides whoever is off-screen after this, and the people's own updates
      // (which would show them again) skip anyone we control, so a fighter who left the view once stayed invisible while
      // still fighting you ("the crackhead disappears but keeps hitting me")
      if (F.o.h?.root && !F.o.h.rag) F.o.h.root.visible = true;
      stepFighter(F, dt);
    }
    if (activeBrawl) stepBrawl(activeBrawl, dt);
    if (fighters.length && scareT <= 0) {
      scareT = 1.5;
      for (const F of fighters) if (!F.done && !F.foe && !F.ch && (F.state === 'guard' || F.state === 'attack')) ctx.peds?.scare?.(F.o.x, F.o.z, 8);
    }
    // squared up (you threw something, or put your guard up) with them still close: you stay squared up. Someone
    // coming at you doesn't square you up by itself (the user: only when you fight)
    if (PS.fightT < 3.5) for (const F of fighters) if (!F.done && !F.homing && !F.foe && !GONE.has(F.state)
      && Math.hypot(F.o.x - player.x, F.o.z - player.z) < 9) { PS.fightT = Math.min(PS.fightT, 0.5); break; }
  }

  /** Respawn / teleport: every fight is over, nobody stays under combat's control. */
  function reset(why = 'respawn') {
    for (const F of [...fighters]) {
      if (F.done) continue;
      const was = F.homing; F.done = true; F.result ||= why;
      releaseFighter(F);
      if (!was) call(F.onEnd, why, F.handle);
    }
    if (activeBrawl) { brawlOver(activeBrawl, why); releaseWatchers(activeBrawl); activeBrawl = null; }
    SO = null;
    fighters.length = 0; token = null;
    PS.cur = null; PS.buffer = null; PS.charging = false; PS.blockHeld = false; PS.held = false; PS.fightT = 99;
  }

  return {
    // player input (main.js)
    press, release, kick, shove, block, onDodge,
    // main.js hooks: pose / speed / facing while squared up, and the guard taking melee
    playerPose, moveScale, faceHeading, absorb,
    get fightMode() { return fightMode(); },
    // NPC fighters (src/cityai.js), people fighting each other, eshay packs (src/eshays.js)
    engage, isFighting, end, brawl, standover, reset,
    addTargets, update, strikeAt, takeHit, guarding,
    // debug / tests
    PS, fighters, PLAYER_MOVES, NPC_MOVES, policeSees,
    get token() { return token; }, get activeBrawl() { return activeBrawl; }, get standoverNow() { return SO; },
    set standoverNext(t) { soNext = t; },
    debug() {
      const B = activeBrawl;
      return { player: { move: PS.cur?.key || null, t: PS.cur ? +PS.cur.t.toFixed(2) : 0, charging: PS.charging, block: PS.blockHeld, fight: fightMode(), ...PS.stats },
        fighters: fighters.map(F => ({ kind: F.kind, mode: F.mode, state: F.state, hp: Math.round(F.hp), hpMax: F.hpMax, poise: Math.round(F.poise),
          d: +Math.hypot(F.o.x - player.x, F.o.z - player.z).toFixed(2), atk: F.atk?.key || null, done: F.done, foe: F.foe ? F.foe.side || 'npc' : 'player' })),
        brawl: B ? { mode: B.mode, reason: B.reason, t: +B.t.toFixed(1), result: B.result, watchers: B.watchers.length } : null, standover: !!SO };
    },
  };
}
