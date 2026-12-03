// The Brisbane Metro, unlocked with a code (a promo for the owner's TikTok followers): a code-giver stands on the
// Adelaide St footpath at King George Square, a few seconds from the start - the same person, light beam, prompt and
// map icon as the mission givers (src/missions/index.js addGiver). E opens a PIN pad; the right 4-digit code unlocks the
// Metro on this device (localStorage) and ONE Metro is parked at the kerb beside him, facing along Adelaide St. You
// drive it as you drive any bus (src/busjack.js, src/crime.js: the same physics, collisions, camera, horn, doors, route
// display, damage, police): it is handed to crime.js as a parked car you can get into.
//
// The code is never in the game: only the SHA-256 of it, normalised (trimmed, upper case). Swap it by pasting the output
// of `node tools/metro/codehash.mjs <code>` into METRO_CODE_HASH. (A client-side check can be got round by anyone
// determined; it's a promo, and that is accepted. Five wrong tries in a row: a short cool-down.)
//
// Where: Mick stands on the Adelaide St footpath at the point nearest the start (the King George Square frontage by the
// Albert St corner), clear of the bus stops and the crossings; the Metro parks at the legal kerb nearest him (no bus
// stop's standing room, no crossing, clear of the junction: KERB). Before it appears its footprint (all 24 m, padded) is
// cleared: the traffic in it is recycled out of sight (src/osm/traffic.js clearArea, which also keeps new cars out for a
// few seconds), parked cars in it go, people step aside onto the footpath; your own car, a police car, a mission car or
// any car someone left there is never moved - the next legal kerb spot is used instead.
//
// One Metro at a time. Enter the code with the giver again when it's lost (towed, wrecked) or left far away: the old one goes and a
// new one is parked by him. The model (assets/metro.glb, src/metro/model.js) is fetched only when a Metro is wanted -
// a player who never unlocks it never downloads it - and freed again when the last Metro is gone (its lease).
//
//   createMetroUnlock(ctx) -> { unlocked, metro, talk(), submit(code), respawn(), pad, dispose() }
//   ctx: { missions, crime, scene, player, W, RN, world: { col }, spawn: { x, z }, toast?, storage?, traffic?, peds?,
//          crackheads?, roomMetro? }
//
// Online (protocol 11, the online contract's vehicle:metro): the code is still checked here, on this screen, but the Metro
// is the ROOM's - ctx.roomMetro.ask(x, z, heading) puts one of the room's cars of type metro at the same kerb spot
// (src/multiplayer/online.js metroVehicle, server/metro.mjs), so every player sees it, its hover and who drives it; E gets
// in as at any room car (only its player drives it, the others ride). makeRoomMetro() is the mesh every screen draws it with.
import { ResourceScope } from '../memory/lifetime.js';
import { disposeVehicle } from '../assets.js';
import { budget } from '../budget.js';
import { addVehicleCollider } from '../vehicle-contact.js';
import { setBusDisplay, releaseBusSigns } from '../bus-signs.js';
import { loadMetro, makeMetro, metroModel } from './model.js';
const FRONT_MID = 6.55;   // (m: the front section's middle ahead of the bus's - src/metro/model.js metroFrontMid of the model's anchors; before it is here)

/** SHA-256 of the normalised code: node tools/metro/codehash.mjs <code>. (Now: the placeholder year 2004.) */
export const METRO_CODE_HASH = '483029d526219f816e8e8f6a9de07b422633dba180ffc26faac22862a017519f';
export const UNLOCK_KEY = 'brisvegas.metro.unlocked';
export const CODE_LEN = 4, MAX_WRONG = 5, COOLDOWN_S = 10, CLEAR_S = 6;
/** the Metro's route display: the one parked by Mick, and the room's on every screen */
export const METRO_ROUTE = Object.freeze({ num: 'M2', dest: 'UQ Lakes', via: '', sign: 'UQ Lakes M2', fleet: '9026', metro: true });
/** a Metro mesh for one of the room's (online: another player's, or yours as the room has it) - null until the model is
 *  here (asked for now: src/metro/model.js loadMetro; the presenter tries again on a later frame) */
export function makeRoomMetro() {
  const m = makeMetro();
  if (!m) { loadMetro(); return null; }
  setBusDisplay(m, METRO_ROUTE); m.userData.busRoute = METRO_ROUTE;
  return m;
}
export const normaliseCode = c => String(c ?? '').trim().toUpperCase();
export async function sha256Hex(text) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function codeMatches(code, hash = METRO_CODE_HASH) { return (await sha256Hex(normaliseCode(code))) === hash; }

export const GIVER = Object.freeze({
  name: 'Mick', title: 'The Brisbane Metro', icon: 'bus', color: '#1f6fd1',
  look: { skin: 0xc68a62, hair: 0x2a1d14, shirt: 0x1f6fd1, pants: 0x1f2a44, shoes: 0x151515, hairStyle: 'short', lanyard: true, hat: 0xf2c418 },
  lines: {
    hello: "G'day! Got the secret code? Then I've got a Metro for ya.",
    ask: 'Punch in the code, mate.',
    wrong: "Nah mate, that's not it.",
    wait: 'Easy, champ. Have a breather and try again in a sec.',
    right: "Ripper! She's all yours. Parked right here on Adelaide St.",
    back: 'Want the Metro back? Here she is.',
    there: "She's parked right there, mate. Hop in.",
    loading: 'Hang on, bringing her round...',
  },
});

// The Metro's footprint (src/metro/build_metro.py LEN / WID) and the kerb rules, in metres along the kerb lane:
//   stopBack / stopFwd   a bus stop's standing room: from stopBack behind its pole to stopFwd past it (an 18 m bus
//                        pulls up with its front door at the pole: src/osm/traffic.js)
//   endGap               clear of the junction at either end of the lane (its crossing, the turning traffic)
//   xingGap              clear of a mid-block crossing, either side of it
//   giverStop / giverXing  Mick stays out of a stop's waiting area (its standing room and giverStop past the pole) and
//                        giverXing m from a crossing's kerb
export const METRO_LEN = 24.3, METRO_WID = 2.6;
export const KERB = Object.freeze({ stopBack: 20, stopFwd: 3, endGap: 8, xingGap: 4, pad: 1, giverStop: 8, giverXing: 6 });
const ADELAIDE = /^Adelaide St/;
/** the point of edge e's polyline nearest (x, z) -> { s, d } */
function project(e, x, z) {
  const P = e.pts, C = e.cum; let best = { s: 0, d: Infinity };
  for (let i = 0; i < P.length - 1; i++) {
    const ax = P[i][0], az = P[i][1], dx = P[i + 1][0] - ax, dz = P[i + 1][1] - az, l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), d = Math.hypot(ax + dx * t - x, az + dz * t - z);
    if (d < best.d) best = { s: C[i] + t * (C[i + 1] - C[i]), d };
  }
  return best;
}
/** out from the kerb lane at s onto the footpath: the first ground that is not road, then 1.4 m further in (null: none) */
function footpath(W, e, s) {
  const q = samp(e, s), lx = q.dz, lz = -q.dx;                                // (left of the way it drives: the kerb)
  for (let k = 1; k < 24; k++) {
    const x = q.x + lx * k * 0.5, z = q.z + lz * k * 0.5;
    if (!W.isRoad?.(x, z) && W.walkable?.(x, z)) {
      const gx = x + lx * 1.4, gz = z + lz * 1.4;
      return W.walkable?.(gx, gz) && !W.isRoad?.(gx, gz) ? { x: gx, z: gz, heading: Math.atan2(-lx, -lz) } : null;
    }
  }
  return null;
}
/** Mick's spot (the footpath point of Adelaide St nearest `at`, the start - one you can see from there first: seen(x, z),
 *  a hidden one counts HIDDEN m further) and the Metro's legal kerb spots, nearest him first
 *  -> { mick: { x, z, heading, edge, s, d, seen }, spots: [{ edge, s, x, z, heading, d }] } or null */
export const HIDDEN = 25;
export function metroSpots(W, RN, at, avoid = [], seen = null) {
  const hl = METRO_LEN / 2 + KERB.pad, spots = [];
  let mick = null;
  const xs = (W.crossings || []).map(X => [(X.a[0] + X.b[0]) / 2, (X.a[1] + X.b[1]) / 2]);
  for (const e of RN.edges) {
    if (e.kind !== 0 || !e.car || e.lane !== 0 || !ADELAIDE.test(e.road?.name || '')) continue;
    const stops = e.stops || [];
    const xS = []; for (const [mx, mz] of xs) { const pr = project(e, mx, mz); if (pr.d < 9) xS.push(pr.s); }   // (crossings over this lane)
    // the Metro: all of it clear of a stop's standing room, a crossing and the junctions
    for (let s = hl + KERB.endGap; s <= e.len - hl - KERB.endGap; s += 1) {
      if (stops.some(st => s + hl > st.s - KERB.stopBack && s - hl < st.s + KERB.stopFwd)) continue;
      if (xS.some(x => Math.abs(x - s) < hl + KERB.xingGap)) continue;
      const p = samp(e, s);
      spots.push({ edge: e.i, s, x: p.x, z: p.z, heading: Math.atan2(p.dx, p.dz), d: 0 });
    }
    // Mick: on the footpath beside this kerb lane, out of the stops' waiting areas and off the crossings' kerbs
    for (let s = 2; s <= e.len - 2; s += 1) {
      if (stops.some(st => s > st.s - KERB.stopBack && s < st.s + KERB.giverStop)) continue;
      if (xS.some(x => Math.abs(x - s) < KERB.giverXing)) continue;
      const g = footpath(W, e, s);
      if (!g || avoid.some(a => Math.hypot(a.x - g.x, a.z - g.z) < 25)) continue;    // (another giver's spot)
      const d = Math.hypot(g.x - at.x, g.z - at.z);
      if (mick && d >= mick.score) continue;
      const vis = seen ? !!seen(g.x, g.z) : true, score = d + (vis ? 0 : HIDDEN);
      if (!mick || score < mick.score) mick = { ...g, edge: e.i, s, d, seen: vis, score };
    }
  }
  if (!mick) return null;
  for (const c of spots) c.d = Math.hypot(c.x - mick.x, c.z - mick.z);
  spots.sort((a, b) => a.d - b.d);
  return spots.length ? { mick, spots } : null;
}
/** (the old single answer: Mick and the nearest legal kerb spot to him) */
export function metroSpot(W, RN, at, avoid = []) {
  const r = metroSpots(W, RN, at, avoid); if (!r) return null;
  const p = r.spots[0], m = r.mick;
  return { score: m.d, edge: p.edge, s: p.s, x: p.x, z: p.z, heading: p.heading, gx: m.x, gz: m.z, gHeading: m.heading };
}
// oriented boxes (SAT): the Metro's padded footprint against a vehicle { x, z, heading | dx, dz, len, wid }
const _fa = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 }, _fb = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 };
function boxOf(o, x, z, fx, fz, hl, hw) { o.x = x; o.z = z; o.fx = fx; o.fz = fz; o.hl = hl; o.hw = hw; return o; }
export function boxesOverlap(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  for (let k = 0; k < 4; k++) {
    const x = k === 0 ? a.fx : k === 1 ? a.fz : k === 2 ? b.fx : b.fz, z = k === 0 ? a.fz : k === 1 ? -a.fx : k === 2 ? b.fz : -b.fx;
    const ra = a.hl * Math.abs(a.fx * x + a.fz * z) + a.hw * Math.abs(a.fz * x - a.fx * z);
    const rb = b.hl * Math.abs(b.fx * x + b.fz * z) + b.hw * Math.abs(b.fz * x - b.fx * z);
    if (Math.abs(dx * x + dz * z) >= ra + rb) return false;
  }
  return true;
}
const vehBox = (o, v) => boxOf(o, v.x, v.z, v.heading == null ? v.dx : Math.sin(v.heading), v.heading == null ? v.dz : Math.cos(v.heading), (v.len || 4.6) / 2, (v.wid || 1.9) / 2);
/** the padded footprint of the Metro parked at spot c */
export const FOOT_PAD = Object.freeze({ along: 1.5, across: 0.6 });
export function metroFootprint(c, o = _fa) { return boxOf(o, c.x, c.z, Math.sin(c.heading), Math.cos(c.heading), METRO_LEN / 2 + FOOT_PAD.along, METRO_WID / 2 + FOOT_PAD.across); }
function samp(e, s) {
  const P = e.pts, C = e.cum; let i = 0;
  while (i < P.length - 2 && C[i + 1] < s) i++;
  const a = P[i], b = P[i + 1], l = (C[i + 1] - C[i]) || 1e-6, t = Math.max(0, Math.min(1, (s - C[i]) / l));
  return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, dx: (b[0] - a[0]) / l, dz: (b[1] - a[1]) / l };
}

// The pad lives in the game's #stage (src/device.js: turned a quarter on a phone held upright), so it turns with the game
// and sits over the touch controls (z-index over #touchui's 35). Its size comes from the stage's own width / height
// (--sw / --sh, set when it opens: vw / vh are the screen's, not the turned stage's). On a short, wide screen (a phone
// on its side, Safari's bars taking a slice) the keys go in two rows of six, so the bottom row is never off-screen.
const CSS = `
#metro-pad { --sw: 100vw; --sh: 100vh; position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(320px, calc(var(--sw) * .88)); max-height: calc(var(--sh) * .96);
  box-sizing: border-box; padding: min(14px, calc(var(--sh) * .025)) 16px min(16px, calc(var(--sh) * .03)); z-index: 60;
  background: linear-gradient(160deg, rgba(122,31,61,.96), rgba(18,26,44,.96)); border: 1px solid rgba(242,196,24,.55); border-radius: 14px;
  box-shadow: 0 8px 30px rgba(0,0,0,.5); font-family: "Segoe UI", system-ui, Arial, sans-serif; color: #fff; text-shadow: 0 1px 3px rgba(0,0,0,.8);
  pointer-events: auto; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
#metro-pad.hidden { display: none; }
#metro-pad .x { position: absolute; right: 4px; top: 0; width: 44px; height: 44px; font: 800 24px "Segoe UI", system-ui, Arial; color: #fff; background: none; border: 0; cursor: pointer; padding: 0; }
#metro-pad .t { font: 700 15px "Segoe UI", system-ui, Arial; text-align: center; margin: 4px 40px min(10px, calc(var(--sh) * .02)); min-height: 20px; }
#metro-pad .dots { display: flex; justify-content: center; gap: 14px; margin-bottom: min(12px, calc(var(--sh) * .022)); }
#metro-pad .dots i { width: 16px; height: 16px; border-radius: 50%; border: 2px solid #f2c418; }
#metro-pad .dots i.on { background: #f2c418; }
#metro-pad .keys { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: min(10px, calc(var(--sh) * .016)); }
#metro-pad .keys button { box-sizing: border-box; width: 100%; min-width: 0; height: clamp(46px, calc(var(--sh) * .11), 64px); padding: 0; border-radius: 12px; border: 1px solid rgba(242,196,24,.6);
  background: rgba(0,0,0,.4); color: #fff; font: 800 26px "Segoe UI", system-ui, Arial; cursor: pointer; touch-action: none; }
#metro-pad .keys button.down, #metro-pad .keys button:active { background: rgba(242,196,24,.35); }
#metro-pad .keys button.ok { background: #f2c418; color: #2a1405; text-shadow: none; }
#metro-pad .keys button:disabled { opacity: .4; }
#metro-pad.wide { width: min(560px, calc(var(--sw) * .9)); }
#metro-pad.wide .keys { grid-template-columns: repeat(6, minmax(0, 1fr)); }
#metro-pad.wide .keys button { height: clamp(46px, calc(var(--sh) * .17), 60px); }
#metro-diag { position: fixed; left: 8px; right: 8px; top: 8px; z-index: 99; padding: 10px 12px; background: #b00020; color: #fff; font: 600 13px/1.35 system-ui, Arial;
  border-radius: 8px; white-space: pre-wrap; pointer-events: auto; }
`;

export function createMetroUnlock(ctx) {
  const { missions, crime, scene, player, W, RN } = ctx;
  const scope = new ResourceScope('metro-unlock');
  const store = ctx.storage !== undefined ? ctx.storage : (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
  const read = () => { try { return store?.getItem(UNLOCK_KEY) === '1'; } catch { return false; } };
  // ?metroreset=1 (testing): this device forgets the unlock (and the hint count) - the pad again, as a first-timer
  try { if (/[?&]metroreset=1\b/.test(globalThis.location?.search || '')) { store?.removeItem(UNLOCK_KEY); store?.removeItem('brisvegas.metro.hints'); ctx.toast?.('Metro unlock reset on this device', 3); } } catch { /* no storage */ }
  const st = { unlocked: read(), metro: null, wrong: 0, coolUntil: 0, busy: false, spawns: 0 };
  const now = () => (globalThis.performance ? performance.now() : Date.now()) / 1000;
  const avoid = (missions?.givers || []).map(g => ({ x: g.x, z: g.z }));
  // (seen from the start: no building, nor anything solid at eye height - a kiosk, a shelter - in between)
  const start = ctx.spawn || { x: 0, z: 0 }, col = ctx.world?.col;
  const seen = (x, z) => {
    const d = Math.hypot(x - start.x, z - start.z), n = Math.ceil(d);
    for (let i = 2; i < n - 1; i++) {
      const px = start.x + (x - start.x) * i / n, pz = start.z + (z - start.z) * i / n;
      if (W.surfaceAt?.(px, pz) === 6 || col?.pointBlocked?.(px, 1.6, pz)) return false;
    }
    return true;
  };
  const where = metroSpots(W, RN, start, avoid, seen);
  // (spot: where Mick stands and the Metro's first-choice kerb; the Metro itself may go to a later one: spawnOne)
  const spot = where && { ...where.spots[0], gx: where.mick.x, gz: where.mick.z, gHeading: where.mick.heading, score: where.mick.d };
  let parkedAt = null;
  // Mick's recorded voice (src/metro/lines.js: several versions of each line in his one voice, a shuffle bag, cooldowns):
  // the module is loaded the first time he speaks - nobody who never meets him loads it - and each recording is fetched
  // when it is first said. From where he stands, with his subtitle (and his mouth). Without the game's audio (ctx.sfx /
  // ctx.subtitle: the tests) the plain line as before. -> the line said (its text), or null (not yet loaded / cooling down)
  let mv = null, mvP = null;
  const voice = () => mvP || (mvP = import('./lines.js').then(m => (mv = m.getMetroVoice({ subtitle: ctx.subtitle, sfx: ctx.sfx }))).catch(() => null));
  const say = (text, bank) => {
    if (bank && ctx.subtitle && ctx.sfx) {
      const go = v => v?.say(bank, { x: spot?.gx, z: spot?.gz, key: 'mick', speaker: giver?.npc?.h }) || null;
      if (mv) return go(mv);
      voice().then(go); return null;
    }
    if (!text) return null;
    if (missions?.say) missions.say(GIVER.name, text, 'supervisor'); else ctx.toast?.(text, 3);
    return null;
  };
  // his mutters while you hang about near him on foot (src/missions/index.js extras: onNear, within its hello range)
  let idleT = 10;
  function idle(d, dt) {
    if (padOpen() || player.driving) { idleT = Math.max(idleT, 8); return; }
    idleT -= dt;
    if (idleT <= 0) { idleT = 18 + Math.random() * 14; say(null, 'idle'); }
  }

  // ---- the giver
  let giver = null;
  if (spot && missions?.addGiver) {
    giver = missions.addGiver({ ...GIVER, x: spot.gx, z: spot.gz, heading: spot.gHeading,
      prompt: () => 'Enter the Metro code',
      onTalk: () => talk(), onHello: () => { if (!st.unlocked) say(GIVER.lines.hello, 'hello'); }, onNear: (d, dt) => idle(d, dt) });
    scope.defer(() => giver.remove());
  }

  // ---- TALK (T; the phone's TALK button) beside Mick: the pad, not a chat. On a phone
  // his TALK and his E button (labelled MICK) look alike and asking him for the code is what TALK reads as - a phone
  // player who tapped TALK got a chat box and never saw a pad ("there is no passcode", 2026-10-20). Returning players
  // also enter the code; a persisted unlock never bypasses the pad. (A capture listener on window runs before main.js's own keydown listener there.)
  const TALK_NEAR = 3.4;   // (src/missions/index.js TALK_R 3.2: where his prompt shows)
  if (typeof addEventListener === 'function') scope.listen(globalThis, 'keydown', e => {
    if (e.code !== 'KeyT' || e.repeat || padOpen() || !spot || player.driving || player.riding) return;
    if (e.target?.closest?.('input, textarea, [contenteditable]')) return;          // (typing to someone)
    if (Math.hypot(player.x - spot.gx, player.z - spot.gz) > TALK_NEAR) return;
    e.preventDefault(); e.stopImmediatePropagation();
    talk();
  }, true);

  // ---- the PIN pad (DOM; touch-friendly; digits on the keyboard too)
  let pad = null, code = '';
  function buildPad() {
    if (pad || typeof document === 'undefined') return pad;
    if (!document.getElementById('metro-pad-css')) { const s = document.createElement('style'); s.id = 'metro-pad-css'; s.textContent = CSS; document.head.appendChild(s); scope.defer(() => s.remove()); }
    pad = document.createElement('div'); pad.id = 'metro-pad'; pad.className = 'hidden';
    pad.innerHTML = `<button type="button" class="x" aria-label="Close">×</button><div class="t"></div><div class="dots">${'<i></i>'.repeat(CODE_LEN)}</div><div class="keys"></div>`;
    pad.setAttribute('role', 'dialog'); pad.setAttribute('aria-label', 'Metro passcode'); pad.setAttribute('aria-modal', 'true');
    (document.getElementById('stage') || document.body).appendChild(pad);   // (turns with the game: see CSS)
    scope.defer(() => pad.remove());
    scope.listen(pad, 'pointerdown', e => {
      e.preventDefault(); e.stopPropagation();          // (not the look area / joystick under it, no mouse emulation)
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      if (b.classList.contains('x')) { if (now() - (st.padAt || 0) > 0.35) closePad(); return; }   // (the opening tap's lift)
      b.classList.add('down'); scope.timeout(() => b.classList.remove('down'), 120);
      guard(() => press(b.dataset.k));
    });
    for (const ev of ['pointerup', 'click', 'touchstart', 'touchend', 'contextmenu']) scope.listen(pad, ev, e => { e.stopPropagation(); if (ev !== 'touchstart' && ev !== 'touchend') e.preventDefault(); });
    scope.listen(globalThis, 'keydown', e => {
      if (!padOpen()) return;
      const k = /^(Digit|Numpad)([0-9])$/.exec(e.code);
      if (k) press(k[2]); else if (e.code === 'Backspace') press('del'); else if (e.code === 'Enter' || e.code === 'NumpadEnter') press('ok');
      else if (e.code === 'Escape') closePad(); else return;
      e.preventDefault(); e.stopImmediatePropagation();
    }, true);
    return pad;
  }
  const padOpen = () => !!pad && !pad.classList.contains('hidden');
  function show(text) {
    if (!pad) return;
    pad.querySelector('.t').textContent = text;
    pad.querySelectorAll('.dots i').forEach((d, i) => d.classList.toggle('on', i < code.length));
    const cool = now() < st.coolUntil;
    pad.querySelectorAll('.keys button').forEach(b => { b.disabled = cool; });
  }
  // the keys for the stage's shape now: 3 x 4 (1-9, delete 0 OK), or on a short wide screen 6 x 2 (1-6, 7 8 9 0 delete OK)
  const KEYS = { tall: ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'], wide: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'del', 'ok'] };
  function layout() {
    const S = pad.parentElement, w = S?.clientWidth || globalThis.innerWidth || 800, h = S?.clientHeight || globalThis.innerHeight || 600;
    pad.style.setProperty('--sw', w + 'px'); pad.style.setProperty('--sh', h + 'px');
    const wide = h < 520 && w > h * 1.3, want = wide ? 'wide' : 'tall', K = pad.querySelector('.keys');
    pad.classList.toggle('wide', wide);
    if (K.dataset.layout === want) return;
    K.dataset.layout = want;
    K.innerHTML = KEYS[want].map(k => `<button type="button" data-k="${k}"${k === 'ok' ? ' class="ok"' : ''}${k === 'del' ? ' aria-label="Delete"' : ''}>${k === 'del' ? '⌫' : k === 'ok' ? 'OK' : k}</button>`).join('');
  }
  function openPad() {
    if (!buildPad()) return;
    layout();
    code = ''; pad.classList.remove('hidden'); st.padAt = now();
    show(now() < st.coolUntil ? GIVER.lines.wait : GIVER.lines.ask);
  }
  function closePad() { if (pad) pad.classList.add('hidden'); code = ''; }
  // ?diag=1: anything the unlock path throws, on screen (a phone has no console to read)
  const DIAG = (() => { try { return /[?&]diag=1\b/.test(globalThis.location?.search || ''); } catch { return false; } })();
  function guard(fn) {
    try { const r = fn(); if (r && typeof r.catch === 'function') r.catch(diag); return r; } catch (err) { diag(err); return null; }
  }
  function diag(err) {
    console.error('metro unlock', err);
    if (!DIAG || typeof document === 'undefined') return;
    try {
      let el = document.getElementById('metro-diag');
      if (!el) { el = document.createElement('div'); el.id = 'metro-diag'; (document.getElementById('stage') || document.body).appendChild(el); scope.listen(el, 'pointerdown', () => el.remove()); scope.defer(() => el.remove()); }
      el.textContent = 'Metro unlock error (tap to hide): ' + (err?.message || err) + '\n' + String(err?.stack || '').split('\n').slice(0, 3).join('\n');
    } catch { /* */ }
  }
  // turned (a phone turned on its side or back): the pad's shape again
  if (typeof addEventListener === 'function') scope.listen(globalThis, 'resize', () => { if (padOpen()) layout(); });
  function press(k) {
    if (st.busy || now() < st.coolUntil) { show(GIVER.lines.wait); return; }
    if (k === 'del') code = code.slice(0, -1);
    else if (k === 'ok') { if (code.length) submit(code); return; }
    else if (/^[0-9]$/.test(k) && code.length < CODE_LEN) code += k;
    show(GIVER.lines.ask);
    if (code.length === CODE_LEN) submit(code);
  }

  // ---- the code
  async function submit(c) {
    if (st.busy) return false;
    if (now() < st.coolUntil) { show(GIVER.lines.wait); say(GIVER.lines.wait, 'lockout'); return false; }
    st.busy = true;
    let ok = false;
    try { ok = await codeMatches(c); } catch { ok = false; } finally { st.busy = false; }
    if (scope.closed) return false;
    if (!ok) {
      st.wrong++; code = '';
      if (st.wrong >= MAX_WRONG) { st.wrong = 0; st.coolUntil = now() + COOLDOWN_S; scope.timeout(() => { if (padOpen()) show(GIVER.lines.ask); }, COOLDOWN_S * 1000 + 50); }
      // (Mick says it, a different version each time: the wrong code, or the fifth one - the lockout; the pad shows his words)
      const cool = now() < st.coolUntil, L = say(cool ? GIVER.lines.wait : GIVER.lines.wrong, cool ? 'lockout' : 'wrong');
      show(L?.text || (cool ? GIVER.lines.wait : GIVER.lines.wrong));
      return false;
    }
    const returning = st.unlocked;
    st.unlocked = true; st.wrong = 0;
    try { store?.setItem(UNLOCK_KEY, '1'); } catch { /* private mode: unlocked for this visit */ }
    closePad();
    const car = current(st.metro), at = parkedAt || spot;
    if (car && at && Math.hypot(car.x - at.x, car.z - at.z) < 60) { say(GIVER.lines.there, 'there'); return true; }
    say(returning ? GIVER.lines.back : GIVER.lines.right, returning ? 'back' : 'right');
    await respawn();
    return true;
  }

  // ---- the one Metro
  // (the Metro is known by its mesh: getting out, crime.js parks a COPY of the car object - { ...car } - so the object we
  //  made is not the one in crime.S.abandoned any more, nor the one you drive after getting back in)
  const entryOf = car => (car && crime?.S?.abandoned?.find(a => a.mesh === car.mesh)) || null;
  const current = car => (!car ? null : car.online ? (car.alive ? car : null) : player.driving?.mesh === car.mesh ? player.driving : entryOf(car));   // (online: the room's car, by its handle)
  const alive = car => !!current(car);
  function remove(car) {
    if (car?.online) { if (!car.done) ctx.roomMetro?.release?.(); return; }   // (the room's: it lets it go - a left car of the room's)
    if (!car || player.driving?.mesh === car.mesh) return;
    const A = crime?.S?.abandoned, e = entryOf(car), i = A && e ? A.indexOf(e) : -1;
    if (i >= 0) A.splice(i, 1);
    if (e?.box) ctx.world?.col?.remove?.(e.box);
    if (car.box && car.box !== e?.box) ctx.world?.col?.remove?.(car.box);
    // (as src/assets.js disposeVehicle: out of the scene, its sign leases and its own resources - the model lease too)
    const m = car.mesh; m.parent?.remove(m); releaseBusSigns(m);
    for (const r of m.userData.owned || []) r?.dispose?.();
    m.userData.owned = null;
  }
  function respawn() {   // (one at a time: talking again while she's on her way doesn't make two)
    if (st.spawning) return st.spawning;
    st.spawning = spawnOne().finally(() => { st.spawning = null; });
    return st.spawning;
  }
  async function spawnOne() {
    if (spot && ctx.roomMetro?.active) return spawnRoom();
    if (!spot || !crime?.S?.abandoned) return null;
    if (st.metro && player.driving?.mesh === st.metro.mesh) return player.driving;   // (you're in it)
    // (the new one first, then the old one goes: its lease would free the model the new one needs)
    let mesh = makeMetro();
    if (!mesh) { say(GIVER.lines.loading, 'loading'); await loadMetro(); if (scope.closed) return null; mesh = makeMetro(); }
    if (st.metro && player.driving?.mesh === st.metro.mesh) { if (mesh) { for (const r of mesh.userData.owned) r.dispose(); releaseBusSigns(mesh); } return player.driving; }
    remove(st.metro); st.metro = null;
    if (!mesh) return null;
    // the kerb spot: the nearest legal one to Mick that nothing we may not move is standing in, then cleared
    const at = pickSpot();
    if (!at) { for (const r of mesh.userData.owned) r.dispose(); releaseBusSigns(mesh); say("Hang on, someone's parked in my spot. Try again in a tick.", 'blocked'); return null; }
    clearSpot(at);
    parkedAt = at;
    const A = mesh.userData.metro.anchors, zf = (A.nose + A.bellows[0][0]) / 2, fx = Math.sin(at.heading), fz = Math.cos(at.heading);
    // the body you drive is the front section (src/metro/model.js drive): its middle zf ahead of the bus's middle
    const car = { mesh, type: 'metro', len: A.nose - A.bellows[0][0], wid: A.wid, x: at.x + fx * zf, z: at.z + fz * zf, heading: at.heading,
      y: 0, v: 0, steer: 0, police: false, t: 0, box: null, route: { ...METRO_ROUTE } };
    mesh.position.set(car.x, 0, car.z); mesh.rotation.set(0, car.heading, 0, 'YXZ');
    mesh.userData.metro.reset(); mesh.userData.metro.drive(car);
    setBusDisplay(mesh, car.route); mesh.userData.busRoute = car.route;   // (the driving HUD's sign reads it)
    scene.add(mesh);
    // parked: the whole bus blocks (the front section's box once you drive it: crime.js remakes it when you get out)
    car.box = addVehicleCollider(ctx.world?.col, { x: at.x, z: at.z, heading: at.heading, len: A.len, wid: A.wid });
    crime.S.abandoned.push(car);
    st.metro = car; st.spawns++;
    return car;   // (the hint comes when you get in: src/busjack.js entryHint)
  }
  // online: the room's Metro at the kerb spot (its body the front section's middle, as here) - the room clears its traffic
  // off the spot, puts the earlier one of yours away, and says which car it is (the handle follows it)
  async function spawnRoom() {
    if (!metroModel()) { say(GIVER.lines.loading, 'loading'); await loadMetro(); if (scope.closed) return null; }
    const M = metroModel(), A = M?.anchors, zf = A ? (A.nose + A.bellows[0][0]) / 2 : FRONT_MID;
    const at = pickSpot();
    if (!at) { say("Hang on, someone's parked in my spot. Try again in a tick.", 'blocked'); return null; }
    clearSpot(at);
    parkedAt = at;
    const fx = Math.sin(at.heading), fz = Math.cos(at.heading);
    const h = ctx.roomMetro.ask(at.x + fx * zf, at.z + fz * zf, at.heading);
    st.metro = h || null; if (h) st.spawns++;
    return h;
  }
  // a spot is taken by what may not be moved: the car you're in, a police car (a unit, or the traffic's on a call), and
  // any car left at the kerb (yours from before, a mission's, a wreck): crime.S.abandoned
  function blocked(c) {
    const F = metroFootprint(c);
    const hit = v => v && v !== st.metro && Number.isFinite(v.x) && boxesOverlap(F, vehBox(_fb, v));
    if (hit(player.driving)) return true;
    for (const u of crime?.S?.units || []) if (hit(u)) return true;
    for (const a of crime?.S?.abandoned || []) if (hit(a)) return true;
    const W0 = crime?.S?.wanted || 0;
    for (const t of ctx.traffic?.cars || []) if ((t.siren || (t.police && W0 > 0)) && hit(t)) return true;
    return false;
  }
  function pickSpot() {
    if (!where) return null;
    const L = where.spots;
    for (let i = 0; i < L.length; i++) if (!blocked(L[i])) return L[i];
    return null;
  }
  /** clear the footprint (and a little more): the traffic out of it (and out of it for CLEAR_S s), parked cars gone,
   *  people stepped aside onto the footpath */
  function clearSpot(c) {
    const F = metroFootprint(c), T = ctx.traffic;
    const res = T?.clearArea?.(c.x, c.z, c.heading, F.hl, F.hw, CLEAR_S, t => !!(t.siren || t.police)) || null;
    if (res) for (const p of res.parked) {                            // (parked cars in it: off the street)
      const i = T.visual.indexOf(p); if (i >= 0) T.visual.splice(i, 1);
      p.mesh?.parent?.remove(p.mesh); if (p.mesh) disposeVehicle(p.mesh);
    }
    // people: out of the footprint sideways, onto the kerb side (the footpath), or the far side if that's no ground
    const lx = Math.cos(c.heading), lz = -Math.sin(c.heading);
    const step = (p, R) => {
      const rx = p.x - c.x, rz = p.z - c.z, a = rx * F.fx + rz * F.fz, b = rx * F.fz - rz * F.fx;
      if (Math.abs(a) > F.hl + R || Math.abs(b) > F.hw + R) return false;
      for (const sg of [1, -1]) {
        const k = sg * (F.hw + R + 0.4) - b, x = p.x + lx * k, z = p.z + lz * k;
        if (!W.walkable || W.walkable(x, z)) { p.x = x; p.z = z; if (p.h?.root?.position) { p.h.root.position.x = x; p.h.root.position.z = z; } return true; }
      }
      return false;
    };
    let moved = 0;
    for (const p of ctx.peds?.list || []) if (step(p, 0.3)) moved++;
    for (const k of ctx.crackheads || []) if (k.state !== 'gone' && step(k, 0.3)) moved++;
    st.cleared = { traffic: res ? res.moved : 0, parked: res ? res.parked.length : 0, people: moved };
  }
  function talk() {
    return guard(() => {
      // A saved unlock records progress; it must never turn a conversation into an automatic vehicle spawn.
      openPad(); say(GIVER.lines.ask, 'ask');
    });
  }

  budget.register('metro', () => ({ roots: st.metro && alive(st.metro) ? [st.metro.mesh] : [] }));
  scope.defer(() => budget.unregister('metro'));
  scope.defer(() => { if (st.metro && player.driving?.mesh !== st.metro.mesh) remove(st.metro); st.metro = null; });

  return {
    get unlocked() { return st.unlocked; }, get metro() { return current(st.metro); }, get spawns() { return st.spawns; },
    get spot() { return spot; }, get parkedAt() { return parkedAt; }, get spots() { return where?.spots || []; }, get mick() { return where?.mick || null; },
    get cleared() { return st.cleared || null; }, get coolingDown() { return now() < st.coolUntil; }, get padOpen() { return padOpen(); },
    talk, submit, respawn, openPad, closePad, press,
    dispose: () => scope.close(),
  };
}
