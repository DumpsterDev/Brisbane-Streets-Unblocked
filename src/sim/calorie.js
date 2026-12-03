// Calories Guy online (2026-10-29, pt-content): the pure half - where he is, what he says when, and his relay record.
// No three.js: the room (server/room.mjs: his table's collider) and the Node tests import it. src/calorieguy.js is the
// character; the online contract's entries are character:calorie_guy, prop:calorie_table, character:calorie_fans
// (src/sim/netkinds.js), and the named-character lease is src/sim/named.js.
//   CAL_SPOT        his chair, table, fans, the shop's front - pinned (tools/calorie_guy/pin_spot.mjs), so every device and
//                   the room have him in one place (planTable reads the bake tier's collision and decor: a phone's d40 and
//                   a desktop could differ)
//   tableRing       the table's collider (the room adds it too: a screen's body never bumps a table the room lacks)
//   yapSchedule     sat at his table he talks on, line after line, a fan piping up now and then: on the room's clock, the
//                   same lines at the same moments for everyone (D) - each screen says them at its own copy of him
//   leaseLine       on someone's heels (the lease: src/sim/named.js), the line of the leaseholder's say number `seq`
//   encodeCalState  his relay record's state byte: what he does, which of his banks he is talking from, the say number
import { hash32, Rng, DOMAIN, strHash } from './worldseed.js';

/** his place by Kebabulous (tools/calorie_guy/pin_spot.mjs --write) */
export const CAL_SPOT = Object.freeze({"shop":"Kebabulous","wall":{"x":278.81,"z":226.871,"nx":0.756,"nz":-0.655},"w":3.8,"d":6,"chair":{"x":277.019,"z":223.858},"table":{"x":277.487,"z":223.452},"heading":2.285,"a":3.45,"fans":[{"x":278.81,"z":222.306,"heading":-0.857},{"x":279.235,"z":223.363,"heading":-1.351},{"x":277.824,"z":221.735,"heading":-0.362},{"x":278.986,"z":224.356,"heading":-1.818},{"x":276.806,"z":221.84,"heading":0.105}],"stand":{"x":277.523,"z":224.546},"door":{"out":{"x":279.566,"z":226.216},"in":{"x":278.281,"z":227.33}}});

/** the table's footprint (table-local a along the front x b out, m) and its collider's height above the ground */
export const TABLE_COL = Object.freeze({ half: [0.63, 0.37], top: 0.8, under: 0.3 });
/** the table's collider ring in world x / z (src/physics.js Collision.addPoly) for a plan { table: { x, z }, heading } */
export function tableRing(plan = CAL_SPOT) {
  const h = plan.heading, ux = Math.cos(h), uz = -Math.sin(h), fx = Math.sin(h), fz = Math.cos(h), [A, B] = TABLE_COL.half;
  return [[-A, -B], [A, -B], [A, B], [-A, B]].map(([a, b]) => [plan.table.x + ux * a + fx * b, plan.table.z + uz * a + fz * b]);
}

// ------------------------------------------------------------------ how long a line takes (his 91 takes, fitted)
export const TALK_TIME = Object.freeze({ rate: 0.053, lead: 0.62 });   // s = lead + rate x characters (slowed to 0.9x, the quiet at their ends trimmed: tools/calorie_guy/voice_tempo.py)
/** how long he takes to say `text` (s) */
export const talkSecs = text => TALK_TIME.lead + String(text || '').length * TALK_TIME.rate;
// his catchphrase round one of his tips (the owner, 2026-10-28): "Anyways, what worked for me... <tip> Hope that helps!"
export const TIP_SHARE = 1 / 3;
const TIP_RX = /^Anyways, what worked for me\.\.\. (.+) Hope that helps!$/;
/** tip -> its catchphrase line, from the calorie_tip lines */
export const tipLines = lines => new Map((lines || []).map(l => [l.match(TIP_RX)?.[1], l]).filter(([t]) => t));

// ------------------------------------------------------------------ his talk at the table, on the room's clock
export const CAL_SCHED = Object.freeze({
  win: 120,              // s: the schedule is laid out a window at a time (no line straddles a window's end)
  first: 0.3,            // s into a window: his first line
  gap: [0.2, 0.45],      // s between one line's end and the next (solo CAL.yapGap: "no awkward gaps")
  fanEvery: [18, 32],    // s between a fan's lines (solo CAL.fanEvery)
  fanSlot: 2.5,          // s he waits for a fan (solo FAN_WAIT)
  fans: 5, fansLite: 3,  // the fans round the table (a phone draws the first fansLite of the same five)
  react: 0.3,            // a fan laughs or nods at this share of his lines
  late: 1.2,             // s: a line that came while this screen could not say it is not started this late into it
});
const CAL_KEY = strHash('calories_guy');
/** his own seed in the room (every hash of his starts from it) */
export const calSeed = seed => hash32(seed >>> 0, DOMAIN.char, CAL_KEY);
const R = new Rng();
const LIVE = new Map();   // (a few windows cached: (seed, w) -> entries)
/** window w's lines: [{ start, end (s, world time), who (-1 him, else the fan's index), bank, i (the line's index in its
 *  bank; a fan's: a hash, taken modulo their own lines), tip (said as his catchphrase), react (bit k: fan k laughs (or
 *  nods: the high bits) at it) }] - banks: { calorie_yap: [...lines], calorie_tip: [...] } */
export function yapSchedule(seed, w, banks) {
  const key = `${seed >>> 0}:${w}:${banks?.calorie_yap?.length || 0}`;
  let out = LIVE.get(key);
  if (out) return out;
  out = [];
  const yap = banks?.calorie_yap || [], tips = tipLines(banks?.calorie_tip);
  const S = calSeed(seed), C = CAL_SCHED, t0 = w * C.win, end = t0 + C.win;
  R.reset(S, DOMAIN.char, w, 1);
  const rnd = () => R.next(), inR = ([a, b]) => a + rnd() * (b - a);
  if (yap.length) {
    const order = yap.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    let t = t0 + C.first, k = 0, fanAt = t0 + inR(C.fanEvery);
    for (;;) {
      const i = order[k % order.length], text = yap[i], tip = tips.has(text) && rnd() < TIP_SHARE;
      const dur = talkSecs(tip ? tips.get(text) : text), gap = inR(C.gap);
      let react = 0; for (let f = 0; f < C.fans; f++) if (rnd() < C.react) react |= (rnd() < 0.6 ? 1 : 0x100) << f;
      if (t + dur > end) break;
      out.push({ start: t, end: t + dur, who: -1, bank: 'calorie_yap', i, tip, react });
      t += dur + gap; k++;
      if (t >= fanAt && t + C.fanSlot < end) {
        out.push({ start: t, end: t + C.fanSlot, who: Math.floor(rnd() * C.fans), bank: 'calorie_fans', i: (rnd() * 4294967296) >>> 0, tip: false, react: 0 });
        t += C.fanSlot; fanAt = t + inR(C.fanEvery);
      }
    }
  }
  LIVE.set(key, out); if (LIVE.size > 6) LIVE.delete(LIVE.keys().next().value);
  return out;
}
/** the line of his table talk at world time t (s), or null (between lines) -> { ...entry, w, k (its number in the window) } */
export function yapAt(seed, t, banks) {
  const w = Math.floor(t / CAL_SCHED.win), list = yapSchedule(seed, w, banks);
  for (let k = 0; k < list.length; k++) { const e = list[k]; if (t < e.start) return null; if (t < e.end) return { ...e, w, k }; }
  return null;
}

// ------------------------------------------------------------------ on someone's heels: the lease's lines
/** his banks while leased, in the order of the state byte's bank bits */
export const LEASE_BANKS = Object.freeze(['calorie_up', 'calorie_chase', 'calorie_hit', 'calorie_giveup']);
/** what he does, in the order of the state byte's low bits ('up' is the moment he stands: drawn as the chase) */
export const LEASE_STATES = Object.freeze(['sit', 'chase', 'back', 'smack']);
export const SEQ_MOD = 16;
/** the leaseholder's say number seq (mod SEQ_MOD) of bank in the lease that started at world tick `nonce` -> { i (the
 *  line's index in its bank), tip }: anyone who knows the lease (its DETACH, replayed to a joiner) says the same words */
export function leaseLine(seed, nonce, bank, seq, banks) {
  const lines = banks?.[bank] || [], n = lines.length;
  if (!n) return null;
  const b = LEASE_BANKS.indexOf(bank), s = seq & (SEQ_MOD - 1), S = calSeed(seed);
  // (a bank's 16 say numbers walk a permutation of its lines: no line twice in a row, none again for n - 1 lines)
  R.reset(S, DOMAIN.char, nonce >>> 0, 2 + b);
  const order = lines.map((_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(R.next() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const i = order[s % n], text = lines[i];
  const tips = bank === 'calorie_chase' ? tipLines(banks.calorie_tip) : null;
  const tip = !!tips?.has(text) && hash32(S, DOMAIN.char, nonce >>> 0, 16 + b, s) / 4294967296 < TIP_SHARE;
  return { i, tip };
}
/** the relay record's state byte: what he does (2 bits), the bank he talks from (2), the say number (4). A state or bank
 *  with no code throws (it was sent as 'sit' / 'calorie_up' before: a new behaviour of his drew him sitting still on every
 *  other screen - the review of 2026-10-29); tools/test_calorie_online.mjs checks every state src/calorieguy.js sets */
export function encodeCalState(state, bank, seq) {
  const s = LEASE_STATES.indexOf(state === 'up' ? 'chase' : state), b = LEASE_BANKS.indexOf(bank);
  if (s < 0) throw new RangeError(`Calories Guy's state '${state}' has no code on the wire: add it to LEASE_STATES (src/sim/calorie.js) and its presenter`);
  if (b < 0) throw new RangeError(`Calories Guy's bank '${bank}' has no code on the wire: add it to LEASE_BANKS (src/sim/calorie.js)`);
  return (s | (b << 2) | ((seq & (SEQ_MOD - 1)) << 4)) & 255;
}
export function decodeCalState(byte) { return { state: LEASE_STATES[byte & 3], bank: LEASE_BANKS[(byte >> 2) & 3], seq: (byte >> 4) & (SEQ_MOD - 1) }; }

/** a hash for the fans' looks, gestures and the plan of his hands (talkPlan) for a line: the same everywhere */
export const calHash = (seed, a, b = 0, c = 0) => hash32(calSeed(seed), DOMAIN.char, a, b, c);
/** a stream from such a hash: () => [0, 1) */
export function calRng(seed, a, b = 0) { const r = new Rng().reset(calSeed(seed), DOMAIN.char, a >>> 0, b >>> 0); return () => r.next(); }
