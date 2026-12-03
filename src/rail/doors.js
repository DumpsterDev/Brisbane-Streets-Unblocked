// A city train's doors, as a pure function of how long it has stood (2026-11-05). Nothing here keeps state of its own but the short list of
// doors a person is standing in the way of: at a stop, tr.dwellT and tr.dwell[k] say everything, and those come from the room's clock online
// (src/rail/timetable.js), so every screen has every door in the same place, the same lamps and the same sounds at the same moment.
//
// A stop, from the real trains: the train stops; the guard releases the doors; a door stays shut until somebody opens it (the owner, 2026-11-06). Its button flashes green while it can be pressed; pressed,
// it flashes red and that one door opens. The people on board open theirs by themselves: a car with anyone getting on or off here opens one door (setDoorRiders, the same on every screen from the trip's
// key); a player's press comes from their screen, and online the room passes it on (setPress). On the real door the button is a round steel button with a brass ring on a green plate, on the middle of the
// door, and a green sign beside it, "Push Button To Open Door" (photos looked at 2026-11-06): green and red lights on it are the owner's, no source shows them. Opening is a person's; closing is nobody's (the owner, 2026-11-06): at
// `warn` "Doors closing, please stand clear" (src/rail/audio.js), the buttons go dead, and at `close` every door that's open shuts by itself. A sliding plug door moves out from the body, then
// slides; it stands open; "there will be bells and then an automated announcement ... to stand clear of the door"; the doors close; then they lock and it goes. ESTIMATED, no source found for these on
// this train: the release's click and two-tone chime, the rings on the buttons, the lamp flashing over each doorway, the exact seconds, the door stopping and going back part way for someone in its way (how
// plug doors generally behave; the same train leaves on time: it is computed from the clock and can't wait for one screen).
//
//   doorTimes(dw)                 -> the moments of one dwell of dw seconds
//   doorPhase(t, dw)              -> 'shut' | 'released' | 'opening' | 'open' | 'warning' | 'closing' | 'locked'
//   leaf(tr, car, door)           -> how open this door is, 0..1, eased (tr at a stop)
//   doorOpens(tr, k, car, door)   -> does a rider open this one at stop k by themselves? (one door of a car with anyone getting on or off)
//   setDoorRiders(fn)             -> fn(tr, k, car, door): does anyone getting on or off this car at stop k use this door? (src/rail/passengers.js: one door, both when there are a lot of them)
//   riderOpenAt(tr, k, car, door, T) -> when a rider opens it, s into the stop (the same on every screen; src/rail/passengers.js times the people through it from this)
//   doorPress(tr, car, door, now) -> a person pressed this door's button: it opens; true if that's news (now: at once, a dev and test shortcut)
//   canPress(tr, car, door)       -> is its button live? (released, the closing not yet announced, not already opening)
//   setPress(id, car, door, k, t) -> someone else's press, from the room: trip key, stop, s into the stop
//   buttonOf(tr, car, door)       -> 0 off, 1 green (it can be pressed), 2 red (pressed, opening), flashing: goes 0 between flashes
//   buttonState(tr, car, door)    -> the same without the flashing
//   lamps(tr, out)                -> out.flash (amber lamp over the door: on now), out.ring (button rings lit), out.phase
//   recycling(tr, k)              -> { car, door } the door someone holds at this stop (from the seed: about one stop in five), or null
//   doorBlock(tr, car, door)      -> a person is in this doorway as it closes: it goes round again (once a stop, a door)
export const DOORT = Object.freeze({
  release: 0.8,      // s after stopping: the guard releases the doors
  open: 1.5,         // s after stopping the first doors start to open
  stagger: 0.9,      // s the last button is pressed after the first
  move: 2.5,         // s a door takes to open or close
  warn: 9,           // s before departure: "Doors closing, please stand clear" (2.4 s), the lamps; 4 s before they move
  close: 5,          // s before departure the doors start to close
  lock: 1.0,         // s before departure: all shut and locked
  recycleAt: 0.42,   // how far shut a door gets before what's in its way stops it (of the way, shut = 1)
  back: 0.7,         // s to go back
  wait: 0.5,         // s it waits, then tries again
  flashHz: 1.5,
});
const D = DOORT;
const hash = (a, b, c = 0) => { let h = (a * 73856093) ^ (b * 19349663) ^ (c * 83492791); h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const ease = u => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

export function doorTimes(dw) { return { release: D.release, open: D.open, warn: Math.max(D.open + D.move + 1, dw - D.warn), close: Math.max(D.open + D.move + 2, dw - D.close), lock: dw - D.lock, depart: dw }; }
export function doorPhase(t, dw) {
  const T = doorTimes(dw);
  if (t < T.release) return 'shut';
  if (t < T.open) return 'released';
  if (t < T.open + D.stagger + D.move) return 'opening';
  if (t < T.warn) return 'open';
  if (t < T.close) return 'warning';
  if (t < T.close + D.move + D.back + D.wait + D.move * (1 - D.recycleAt) && t < T.lock) return 'closing';
  return 'locked';
}
const firstDoor = (tr, k, car) => (hash(tr.id, k, car * 7 + 3) < 0.5 ? 0 : 1);
let ridersAt = null;
export function setDoorRiders(fn) { ridersAt = fn; }
/** does a rider open this door at stop k by themselves? one door of a car with anyone getting on or off (everyone in it uses that one) */
export function doorOpens(tr, k, car, door) {
  if (ridersAt) return !!ridersAt(tr, k, car, door);
  return door === firstDoor(tr, k, car);
}
export const riderOpenAt = (tr, k, car, door, T = doorTimes(tr.dwell[k])) => T.open + hash(tr.id, k, car * 2 + door + 1) * D.stagger;
/** the door someone holds at this stop (the same on every screen: from the trip's id and the stop) */
export function recycling(tr, k) {
  if (!tr || hash(tr.id, k, 7) > 0.2 || !tr.dwell || tr.dwell[k] < 20) return null;
  const car = Math.floor(hash(tr.id, k, 11) * 6);
  return { car, door: firstDoor(tr, k, car) };
}
// how shut a door is on its second try, s seconds after the closing began: closes to where it was stopped, back part way, waits, shuts
function closeCurve(s) {
  const a = D.move * D.recycleAt;                        // the first try
  if (s < a) return D.recycleAt * ease(s / a * 0.999) ;
  const b = a + D.back;
  if (s < b) return D.recycleAt * (1 - 0.8 * ease((s - a) / D.back));
  const c = b + D.wait;
  if (s < c) return D.recycleAt * 0.2;
  const left = 1 - D.recycleAt * 0.2, dur = Math.max(0.6, D.close - D.lock - c);
  return D.recycleAt * 0.2 + left * ease((s - c) / dur);
}
const blocks = new Map();             // trip id * 64 + car * 2 + door -> the stop it was blocked at (a door goes round once a stop)
const presses = new Map();            // the same key -> [the stop, s into it the door starts to open]
/** when this door starts to open at this stop, s into it: Infinity if nobody has wanted it */
function openAt(tr, k, car, door, T) {
  const pr = presses.get(tr.id * 64 + car * 2 + door);
  let at = Infinity;
  if (doorOpens(tr, k, car, door)) at = riderOpenAt(tr, k, car, door, T);
  if (pr && pr[0] === k && pr[1] < at) at = pr[1];
  return at;
}
/** how open (0..1) door `door` (0 nearest the train's front, as net.ngr.cars[k].doors) of car `car` is, the trip at a stop */
export function leaf(tr, car, door) {
  const k = tr.atStop;
  if (k < 0 || !tr.dwell) return 0;
  const t = tr.dwellT, dw = tr.dwell[k], T = doorTimes(dw);
  if (t < T.open) return 0;
  const key = tr.id * 64 + car * 2 + door, at = openAt(tr, k, car, door, T);
  if (at === Infinity || t < at) return 0;
  const was = ease((Math.min(t, T.close) - at) / D.move);
  if (t < T.close) return was;
  const s = t - T.close;
  const R = recycling(tr, k);
  const held = (R && R.car === car && R.door === door) || blocks.get(key) === k;
  if (held) return was * (1 - closeCurve(s));
  return was * (1 - ease(s / D.move));
}
const _L = { flash: false, ring: false, phase: 'shut' };
/** what the lamps show */
export function lamps(tr, out = _L) {
  const k = tr.atStop;
  if (k < 0 || !tr.dwell) { out.flash = false; out.ring = false; out.phase = 'shut'; return out; }
  const t = tr.dwellT, dw = tr.dwell[k], T = doorTimes(dw);
  out.phase = doorPhase(t, dw);
  out.ring = t >= T.release && t < T.warn;
  out.flash = t >= T.warn && t < T.lock && Math.floor((t - T.warn) * D.flashHz * 2) % 2 === 0;
  return out;
}
/** is this door's button live: released, the closing not yet announced, and nobody has opened it */
export function canPress(tr, car, door) {
  const k = tr.atStop; if (k < 0 || !tr.dwell) return false;
  const t = tr.dwellT, T = doorTimes(tr.dwell[k]);
  if (t < T.release || t >= T.warn) return false;
  const pr = presses.get(tr.id * 64 + car * 2 + door);
  if (pr && pr[0] === k) return false;
  return openAt(tr, k, car, door, T) > t;
}
/** a person pressed this door's button: it opens; true if that's news */
export function doorPress(tr, car, door, now = false) {
  if (!now && !canPress(tr, car, door)) return false;
  const k = tr.atStop; if (k < 0 || !tr.dwell) return false;
  const t = tr.dwellT, T = doorTimes(tr.dwell[k]);
  presses.set(tr.id * 64 + car * 2 + door, [k, now ? t - D.move : Math.max(t, T.open)]);
  if (presses.size > 96) presses.delete(presses.keys().next().value);
  return true;
}
/** someone else's press, from the room (late joiners get the recent ones): by the trip's key and the stop, so it holds before this screen's train has got there */
export function setPress(id, car, door, k, t) {
  const key = id * 64 + car * 2 + door, old = presses.get(key);
  if (old && old[0] === k && old[1] <= t) return false;
  presses.set(key, [k, t]);
  if (presses.size > 96) presses.delete(presses.keys().next().value);
  return true;
}
export const pressedAt = (tr, car, door) => { const p = presses.get(tr.id * 64 + car * 2 + door); return p && p[0] === tr.atStop ? p[1] : null; };
/** the button's colour with no flashing: 0 off, 1 green, 2 red */
export function buttonState(tr, car, door) {
  const k = tr.atStop; if (k < 0 || !tr.dwell) return 0;
  const t = tr.dwellT, T = doorTimes(tr.dwell[k]);
  if (t < T.release) return 0;
  const at = openAt(tr, k, car, door, T), pr = presses.get(tr.id * 64 + car * 2 + door);
  if (t >= at || (pr && pr[0] === k)) return t < at + D.move ? 2 : 0;       // (pressed or being opened: red till it stands open, then the button has gone off with the leaf)
  return t < T.warn ? 1 : 0;
}
/** with the flashing: the same on every screen, from how long the train has stood */
export function buttonOf(tr, car, door) {
  const s = buttonState(tr, car, door); if (!s) return 0;
  return Math.floor(tr.dwellT * (s === 2 ? 6 : 3)) % 2 === 0 ? s : 0;
}
/** someone is in this doorway while it closes: it goes round again; true if that's news */
export function doorBlock(tr, car, door) {
  const key = tr.id * 64 + car * 2 + door;
  if (blocks.get(key) === tr.atStop) return false;
  blocks.set(key, tr.atStop);
  if (blocks.size > 64) blocks.delete(blocks.keys().next().value);
  return true;
}
export const doorBlocked = (tr, car, door) => blocks.get(tr.id * 64 + car * 2 + door) === tr.atStop;
/** (tests, a restarted service) */
export function clearDoorBlocks() { blocks.clear(); presses.clear(); }
