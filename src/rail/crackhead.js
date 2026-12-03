// The train crackhead (2026-11-09; the owner: "he should not attack me but he should walk ... up and down in the train ... shouting,
// talking nonsense, making crazy expressions, making funny jokes ... like a real crackhead ... asking me if I have ciggies"). One on every
// city train. Never violent: punched, he flinches and complains; he never comes at anyone.
//
// Everything he does is a pure function of his trip (its id, its stops' times) and the service's clock - online the room's - so every
// screen has the same man at the same place doing the same thing and saying the same line, with nothing sent, as the passengers are
// (src/rail/passengers.js). Only what he says to *you* (standing over him, ignoring him) is this screen's own; a blow is relayed as any
// other on a train (RAIL hit: src/rail/index.js).
//
//   crackId(tr)                 his person id (src/rail/riders.js personId's range: low 4000, past every seat)
//   crackLook(tr)               his clothes (the crowd's wardrobe - src/crowdlook.js, so his body is one the crowd can draw - gone
//                               to seed: a man, messy hair, a drab singlet or tee, no print), from the trip's seed
//   crackAt(tr, t, L, out)      where he is along the train (u: m back from its front, v: across) and what he's at:
//                               { u, v, dir (+1 walking toward the rear), walking, hold (a hand on a pole: braking or stood), bit
//                               (a gesture word or '' - src/people.js GESTURES), bitAt (when it started), slot }
//   crackLine(tr, t, ctx)       the line of the slot he's in, if he speaks in it: { id, at } (ctx: { tunnel, near, pa }: where he is)
//   CRACK                       the numbers
import { crackheadLook } from '../crowdlook.js';

export const CRACK = Object.freeze({
  low: 4000,          // his id's low part (personId's seats and stands end well below)
  slot: 14,           // s a slot: in each he walks a while, stops for a bit, maybe says something
  walk: 0.75,         // m/s along the aisle (an unsteady amble)
  end: 4,             // m short of each end of the train he turns (the cabs' walls)
  holdBefore: 14,     // s before a stop he takes a pole (braking), and holds it through the stop
  holdAfter: 3,       // s after the doors shut
  speakP: 0.82,       // share of slots he says something in
  sway: 0.18,         // m he weaves across the aisle
});
const hash = (a, b) => { let h = Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663); h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const seedOf = tr => ((tr.id | 0) * 2654435761) | 0;

export const crackId = tr => tr.id * 4096 + CRACK.low;
const looks = new Map();
/** his look, seeded by the trip (the same man on every screen) */
export function crackLook(tr) {
  let L = looks.get(tr.id);
  if (!L) {
    let s = seedOf(tr) >>> 0 || 1;
    const rng = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    L = crackheadLook(rng); L.bottle = true;   // (a longneck in his hand, always - the owner, 2026-11-09: "let him hold a beer bottle")   // (the game's own crackhead - the street ones' look, src/main.js Crackhead: the owner, 2026-11-09 "just use the crackhead we already have")
    if (looks.size > 64) looks.delete(looks.keys().next().value);
    looks.set(tr.id, L);
  }
  return L;
}

/** is slot n (the CRACK.slot s from tr.t0 + n * slot) one he stands holding a pole in: the train braking for a stop, stood at it */
function holding(tr, t0, t1) {
  const n = tr.nStops || 0, D = tr.D || 0;
  for (let k = 0; k < n; k++) { const a = tr.arr[k] + D - CRACK.holdBefore, b = tr.dep[k] + D + CRACK.holdAfter; if (t1 > a && t0 < b) return true; }
  return false;
}
// the bits he does when he stops (src/people.js GESTURES), weighted: the twitch is always on (src/people.js twitch)
const BITS = ['laugh', 'shake_head', 'point', 'shrug', 'facepalm', 'clap', 'fist_shake', 'dismiss', 'hands_up', 'laugh', 'point', 'beckon', 'shake_head', 'shrug'];
/** the walking time before slot n: each slot he walks for its first part (0 in a held slot) - summed, from his trip's start */
function walkSlot(tr, n) {
  const t0 = tr.t0 + n * CRACK.slot;
  if (holding(tr, t0, t0 + CRACK.slot)) return 0;
  return CRACK.slot * (0.35 + 0.5 * hash(seedOf(tr), n * 7 + 1));
}
/** where he is and what he's at, at time t (L: the train's inside length, m; u0..u1: the stretch he paces, m back from the
 *  front - the whole train short of its cabs unless given: src/rail/index.js gives the car you're in) */
export function crackAt(tr, t, L, out = {}, u0 = CRACK.end, u1 = L - CRACK.end) {
  const S = CRACK.slot, dt = t - tr.t0, n = Math.max(0, Math.floor(dt / S)), inSlot = Math.max(0, dt - n * S);
  // (the distance he has walked by now: the slots before this one, and this one's part so far - a few hundred slots at most a trip)
  let walked = 0; for (let m = 0; m < n; m++) walked += walkSlot(tr, m);
  const wNow = walkSlot(tr, n), here = Math.min(inSlot, wNow);
  walked += here;
  // (up and down the aisle between the ends: a triangle wave over the distance walked, from a start of his own)
  const run = Math.max(1, u1 - u0), d = walked * CRACK.walk + hash(seedOf(tr), 3) * 2 * run, p = d % (2 * run);
  out.u = u0 + (p < run ? p : 2 * run - p);
  out.dir = p < run ? 1 : -1;
  out.walking = inSlot < wNow;
  out.hold = wNow === 0;
  out.v = out.walking ? Math.sin(d * 1.7) * CRACK.sway : 0;
  out.slot = n;
  // (stopped: a bit, a second in, the same on every screen)
  out.bit = !out.walking && !out.hold ? BITS[Math.floor(hash(seedOf(tr), n * 7 + 2) * BITS.length)] : '';
  out.bitAt = tr.t0 + n * S + wNow + 0.6;
  return out;
}

/** what each drawn crackhead is at this frame, for his rig (src/rail/peopledraw.js life): id -> { bit, bitAt, hold, stare } (written by src/rail/riders.js) */
export const CRACK_NOW = new Map();
/** where this screen draws him (src/rail/index.js crackPlace, read by src/rail/riders.js): the car you're in, or the one at
 *  the open door you're by - pacing it as crackAt says for that car, at a walk from wherever he was (never a jump).
 *  { trip (id, -1 none), u, v, dir, walking, hold, bit, bitAt, slot } */
export const CRACK_PLACE = { trip: -1, u: 0, v: 0, dir: 1, walking: false, hold: false, bit: '', bitAt: 0, slot: 0, sit: false, sface: 0, fu: NaN, fv: NaN, plan: 'wander', me: false, k: -1, speed: 0 };
export const ACT_CRACK = 10;        // (src/rail/peopledraw.js: the act code his rig is driven by)

// ---------------------------------------------------------------- his lines (src/rail/lines.js crack.*)
/** the pools by moment: each a list of ids (src/rail/lines.js CRACK_LINES) */
export const CRACK_POOLS = Object.freeze({
  rant: [], ask: [], swear: [], story: [], stop: [], doors: [], pa: [], tunnel: [], pax: [], you: [], ignore: [], hit: [],
  // (his go at you - src/rail/index.js crackStep, this screen's own: a polite ask, wheedling, a sob story, annoyed, rude, the full
  //  swearing, then off down the train muttering; paid, he's over the moon - and next time round he asks for more)
  esc0: [], esc1: [], esc2: [], esc3: [], esc4: [], esc5: [], esc6: [], paid: [], more: [],
  // (what he does in the car - crackPlan: questions as he comes up to you, at a passenger, muttering sat down, his moods; the passenger's answer back)
  quiz: [], paxgo: [], mutter: [], mood: [], backf: [], backm: [],
  bump: [],   // (you walked into him: src/rail/index.js crackStep)
});
// ---------------------------------------------------------------- what he does, slot by slot (the owner, 2026-11-09: "he should walk around come
// to me harass me ask me questions and then go sit down. Talk to someone else harass them ... different movement in the car")
//   wander  up and down the car, unsteady, stopping for a bit (crackAt)
//   you     straight up to a player in the car, facing them: the ask and its build-up (src/rail/index.js crackStep) - three slots running
//   sit     into a free seat, fidgeting, talking to himself
//   pax     over to a passenger, at them; they lean away, look off, shake their head, say something back
//   mood    a pole by the doors to hang off: a laugh, a shout, a story to nobody
// A pure function of the trip and the slot (every screen the same plan); in every BLOCK slots one 'you' run, at a slot of its own; the
// rest mixed by the hash - never one fixed cycle
export const CRACK_DO = Object.freeze(['wander', 'you', 'sit', 'pax', 'mood']);
const BLOCK = 7, YOU_RUN = 3;
const _plan = { do: 'wander', start: 0, part: 0 };
/** the plan of slot n -> { do, start (its run's first slot), part (which of the run) } (the object is reused: copy what you keep) */
export function crackPlan(tr, n, out = _plan) {
  const b = Math.floor(n / BLOCK), i = n - b * BLOCK, y0 = Math.floor(hash(seedOf(tr), b * 13 + 7) * (BLOCK - YOU_RUN + 1));
  if (i >= y0 && i < y0 + YOU_RUN) { out.do = 'you'; out.start = b * BLOCK + y0; out.part = i - y0; return out; }
  const v = hash(seedOf(tr), n * 7 + 8);
  out.do = v < 0.3 ? 'wander' : v < 0.52 ? 'sit' : v < 0.8 ? 'pax' : 'mood'; out.start = n; out.part = 0;
  return out;
}
/** a passenger's answer to him, on this screen's rig: id -> { bit (a gesture), at (s, the service's clock), away (the head turned off him, rad) } -
 *  written by src/rail/index.js crackPlace (the same passenger and moment on every screen), read by src/rail/peopledraw.js life */
export const PAX_REACT = new Map();
/** the steps of his go at you, in order, and what his body does with each (src/people.js GESTURES) */
export const CRACK_ESC = Object.freeze(['esc0', 'esc1', 'esc2', 'esc3', 'esc4', 'esc5', 'esc6']);
export const CRACK_ESC_BIT = Object.freeze(['beckon', 'shrug', 'hands_up', 'shake_head', 'point', 'fist_shake', 'dismiss']);
/** his stories: the first line's id -> every line's id, in order (the pool 'story' holds the first lines) */
export const CRACK_STORIES = new Map();
export function crackStory(ids) { if (!ids.length) return; CRACK_STORIES.set(ids[0], ids.slice()); crackPool('story', ids[0]); }
/** a gesture this screen gives him (his go at you): id -> { bit, at } (src/rail/peopledraw.js crackLife) */
export const CRACK_LOCAL = new Map();
/** (src/rail/lines.js fills the pools when it makes the lines) */
export function crackPool(pool, id) { if (CRACK_POOLS[pool] && !CRACK_POOLS[pool].includes(id)) CRACK_POOLS[pool].push(id); }
/** the moment of slot n: which pool its line comes from (ctx: { tunnel, pa, nearStop, doors } at its start) */
function poolOf(tr, n, ctx) {
  if (ctx.doors) return 'doors';
  if (ctx.pa) return 'pa';
  if (ctx.nearStop) return 'stop';
  const P = crackPlan(tr, n), v = hash(seedOf(tr), n * 7 + 4);
  if (P.do === 'you') return 'quiz';                                  // (the one he's at hears the ask and its build-up instead: src/rail/index.js)
  if (P.do === 'pax') return v < 0.75 ? 'paxgo' : 'pax';
  if (P.do === 'sit') return v < 0.7 ? 'mutter' : 'rant';
  if (P.do === 'mood') return v < 0.55 ? 'mood' : 'story';
  if (ctx.tunnel) return 'tunnel';
  return v < 0.16 ? 'ask' : v < 0.26 ? 'pax' : v < 0.42 ? 'swear' : v < 0.6 ? 'story' : 'rant';
}
/** the slot's pick from a pool, never `prev` (the same on every screen: it's the slot's own number) */
function pick(tr, n, pool, prev) {
  const P = CRACK_POOLS[pool]; if (!P || !P.length) return null;
  let i = Math.floor(hash(seedOf(tr), n * 7 + 5) * P.length);
  if (P[i] === prev && P.length > 1) i = (i + 1) % P.length;
  return P[i];
}
const speaks = (tr, n) => n >= 0 && hash(seedOf(tr), n * 7 + 6) <= CRACK.speakP;
/** what slot n says, the last line said before it avoided (looked back `depth` spoken slots: deeper, the chance a dodge there changes
 *  this one is under a percent of a percent) */
function lineOf(tr, n, ctxOf, depth) {
  if (!speaks(tr, n)) return null;
  let prev = null;
  if (depth > 0) for (let m = n - 1; m >= Math.max(0, n - 4); m--) if (speaks(tr, m)) { prev = lineOf(tr, m, ctxOf, depth - 1); break; }
  return pick(tr, n, poolOf(tr, n, ctxOf(tr.t0 + n * CRACK.slot + 1)), prev);
}
/** the line of slot n, said a second into it (or null): ctxOf(t) tells the moment at a time (src/rail/index.js: the trip's place then);
 *  a story's first line brings the rest (story: every line's id, said one after another) */
export function crackLine(tr, n, ctxOf) {
  const id = lineOf(tr, n, ctxOf, 3);
  return id ? { id, at: tr.t0 + n * CRACK.slot + 1, story: CRACK_STORIES.get(id) || null } : null;
}
/** a line of a reaction's pool (you, ignore, hit), picked by a number (a hit's time: the same on every screen) */
export function crackReact(pool, k, prev) {
  const P = CRACK_POOLS[pool]; if (!P || !P.length) return null;
  let i = Math.floor(hash(k | 0, 11) * P.length); if (P[i] === prev && P.length > 1) i = (i + 1) % P.length;
  return P[i];
}
