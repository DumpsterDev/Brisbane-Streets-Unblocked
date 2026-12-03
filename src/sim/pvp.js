// What a blow does, one table for the solo game and the online room (2026-10-28, ONLINE_FEATURES_PLAN phase 4). The
// player's fists and feet (PLAYER_MOVES: src/combat.js swings them), the street weapons' hits (WEAPON_HIT: a thong, a
// shoe, the boomerang, the cricket bat - src/weapons_core.js throws / swings them) and the rules of a fight between two
// players online, where the room (server/room.mjs) is the referee: it checks reach, rate and line of sight against its
// own collision, takes the damage from this table and tells the victim (src/sim/net.js DAMAGE). No dependencies, no
// three.js: the server imports it as it is.

// The player's moves. speed: clip time scale; reach: centre-to-centre metres; arc: cos of the half-angle it covers;
// dmg / poise: to an engaged fighter (crackheads take 2.2x: they are built for the old 3-punch fights); kb: metres of
// knockback; react: the victim's reaction; stop: hit-stop seconds; shake: camera; swing: whoosh weight.
export const PLAYER_MOVES = {
  jab:      { clip: 'Jab',      speed: 1.15, reach: 1.45, arc: 0.5,  dmg: 7,  poise: 14, kb: 0.25, react: 'head', stop: 0.045, shake: 0.10, swing: 0.15 },
  cross:    { clip: 'Cross',    speed: 1.1,  reach: 1.5,  arc: 0.5,  dmg: 11, poise: 22, kb: 0.4,  react: 'head', stop: 0.055, shake: 0.14, swing: 0.35 },
  hook:     { clip: 'Hook',     speed: 1.05, reach: 1.35, arc: 0.25, dmg: 13, poise: 26, kb: 0.45, react: 'head', stop: 0.06,  shake: 0.16, swing: 0.5 },
  uppercut: { clip: 'Uppercut', speed: 1.0,  reach: 1.3,  arc: 0.45, dmg: 17, poise: 42, kb: 0.7,  react: 'stagger', heavy: true, stop: 0.075, shake: 0.24, swing: 0.7 },
  haymaker: { clip: 'Punch',    speed: 1.0,  reach: 1.55, arc: 0.35, dmg: 19, poise: 50, kb: 0.9,  react: 'stagger', heavy: true, stop: 0.085, shake: 0.3, swing: 0.9 },
  kick:     { clip: 'Kick',     speed: 1.0,  reach: 1.8,  arc: 0.55, dmg: 12, poise: 36, kb: 1.3,  react: 'body', push: true, stop: 0.06, shake: 0.2, swing: 0.8 },
  shove:    { clip: 'Shove',    speed: 1.05, reach: 1.45, arc: 0.5,  dmg: 3,  poise: 28, kb: 1.6,  react: 'stagger', push: true, stop: 0.04, shake: 0.12, swing: 0.3 },
};
// A street weapon's hit: [dmg, poise, kb, react, heavy] (src/combat.js strikeAt hands it to whoever it hit)
export const WEAPON_HIT = { thong: [5, 20, 0.5, 'head', false], shoe: [6, 24, 0.6, 'head', false], boomerang: [8, 30, 0.8, 'head', false], bat: [14, 46, 1.1, 'stagger', true], rpg: [0, 0, 1.3, 'stagger', true] };   // (rpg: the room reckons a blast by distance - src/sim/rpg.js splashHp; here only how the victim's game reacts to it. No client may name it: server/room.mjs hitPlayer)
// How a held fist charge (0..1: the haymaker's wind-up) scales a blow (src/combat.js landPlayer: the same arithmetic)
export const CHARGE_K = { dmg: 0.5, poise: 0.4, kb: 0.3 };

// ---------------------------------------------------------------- player against player (the room referees)
/** a blow on the wire (a byte): its index here. Fists and feet first, then the weapons. */
export const BLOWS = Object.freeze(['', 'jab', 'cross', 'hook', 'uppercut', 'haymaker', 'kick', 'shove', 'thong', 'shoe', 'boomerang', 'bat', 'rpg']);
const THROWN = new Set(['thong', 'shoe', 'boomerang']);
export const PVP = Object.freeze({
  hp: 100,                    // a player's health in the room (the solo game's player.hp)
  regenAfter: 6, regenPerS: 1.5,   // s since the last hurt, hp a second (main.js updatePlayer: the same)
  reachFist: 3.0,             // m between the bodies for a fist, a foot or the bat (the moves reach 1.3-1.8 and step in 0.6; 2.5 until 2026-11-03: the room never rewinds the attacker, whose 0.6 m step-in is still in their unsent inputs - the interim of AUDIT_2026-11-02 section 2.6 until the lag-compensated hit)
  reachThrown: 25,            // m for a thrown thong / shoe / boomerang
  climb: 1.6,                 // m of height between the bodies a hand-held blow may cross (not up onto a deck)
  rate: 4, burst: 2,          // blows a second a player may land, and how many in hand (a fast combo is 3 a second; 2 in hand: no burst of four haymakers in one frame - the audit H2b, 2026-10-28)
  lagTicks: 15,               // ticks of the victim's past places a blow is checked against (the attacker drew them ~0.1-0.25 s ago; 8 until 2026-11-03 - 0.27 s, shorter than a 4G link's 0.26-0.45 s round trip: AUDIT_2026-11-02 section 2.6)
  poiseMax: 70, poiseDecay: 25,   // the stagger meter: past it the victim goes down (decays this much a second)
  spawnSafe: 9,               // s after a (re)spawn nobody can hurt you (ends when you attack: src/sim/fights.js FIGHT.spawnSafe, server/fights.mjs)
  block: { light: 0.15, heavy: 0.45, poise: 0.25, facing: 0.2 },   // on the guard, facing the blow: what gets through (src/combat.js absorb)
  chest: 1.3,                 // m above the feet the line of sight is drawn between
});
export const blowIndex = name => { const i = BLOWS.indexOf(name); return i > 0 ? i : 0; };
export const isThrown = blow => THROWN.has(typeof blow === 'number' ? BLOWS[blow] : blow);
/** the reach the room allows a blow (m), 0 for no such blow */
export function blowReach(blow) {
  const name = typeof blow === 'number' ? BLOWS[blow] : blow;
  if (!name) return 0;
  return THROWN.has(name) ? PVP.reachThrown : PVP.reachFist;
}
/** what a blow does to a player: blow (index or name), power 0..1 (a fist's charge; weapons ignore it); out is filled and
 *  returned: { name, dmg, poise, kb, react, heavy, push, thrown } - or null for no such blow. No allocation with `out`. */
export function blowDamage(blow, power = 0, out = {}) {
  const name = typeof blow === 'number' ? BLOWS[blow] : blow;
  const m = name && PLAYER_MOVES[name];
  if (m) {
    const c = name === 'haymaker' ? Math.max(0, Math.min(1, power || 0)) : 0;   // (only the haymaker winds up)
    out.name = name; out.dmg = m.dmg * (1 + CHARGE_K.dmg * c); out.poise = m.poise * (1 + CHARGE_K.poise * c); out.kb = m.kb * (1 + CHARGE_K.kb * c);
    out.react = m.react; out.heavy = !!m.heavy; out.push = !!m.push; out.thrown = false;
    return out;
  }
  const W8 = name && WEAPON_HIT[name];
  if (!W8) return null;
  out.name = name; out.dmg = W8[0]; out.poise = W8[1]; out.kb = W8[2]; out.react = W8[3]; out.heavy = !!W8[4]; out.push = false; out.thrown = THROWN.has(name);
  return out;
}
/** the guard: the victim blocking (their input's guard bit) and facing the attacker (from (ax, az)) -> the share that gets
 *  through (1: not blocked) */
export function blockShare(guard, vx, vz, heading, ax, az, heavy) {
  if (!guard) return 1;
  const dx = ax - vx, dz = az - vz, d = Math.hypot(dx, dz);
  if (!(d > 0.05)) return 1;
  if ((dx * Math.sin(heading) + dz * Math.cos(heading)) / d <= PVP.block.facing) return 1;
  return heavy ? PVP.block.heavy : PVP.block.light;
}
/** health back with time, as solo (hp, seconds since the last hurt, dt) -> hp */
export function regenHp(hp, sinceHurt, dt) {
  if (!(hp > 0) || hp >= PVP.hp || sinceHurt <= PVP.regenAfter) return hp;
  return Math.min(PVP.hp, hp + dt * PVP.regenPerS);
}
/** is there a wall between (ax, ay, az) and (bx, by, bz)? col: src/physics.js Collision (pointBlocked), decks: src/osm/decks.js
 *  (inSlab), either may be null. Sampled every 15 cm (a railing, a thin wall), the 0.3 m at each end (the people themselves) left out. */
export function lineBlocked(col, ax, ay, az, bx, by, bz, decks = null) {
  const dx = bx - ax, dy = by - ay, dz = bz - az, d = Math.hypot(dx, dz);
  if (d <= 0.6) return false;
  const solid = !!col && typeof col.pointBlocked === 'function', slab = !!decks && typeof decks.inSlab === 'function';
  if (!solid && !slab) return false;
  const n = Math.ceil(d / 0.15);
  for (let i = 1; i < n; i++) {
    const s = d * i / n;
    if (s < 0.3 || d - s < 0.3) continue;
    const t = i / n, x = ax + dx * t, y = ay + dy * t, z = az + dz * t;
    if (solid && col.pointBlocked(x, y, z)) return true;
    if (slab && decks.inSlab(x, y, z)) return true;
  }
  return false;
}
