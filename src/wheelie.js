// Wheelies (2026-10-23, the owner: "let the player do wheelies on everything they ride with two wheels"): on a taken
// e-bike (a delivery rider's or a street kid's: src/delivery.js) a WHEELIE, on a Lime (src/limeride.js) a MANUAL - the
// front lifts briefly, shorter and harder. Hold the wheelie input (Space / the touch WHEELIE button) while riding at
// speed: the front comes up, the bike and you pitch back about the rear axle, you lean back on straight arms.
//
// The balance (arcade, readable): held, the front rises to a balance point and sits there; but the longer you hold it
// the more it creeps up ("strain": faster while you steer or crawl), and past the tipping point it keeps going - let go
// (briefly) to bring it back, or it loops out: you come off the back (main.js: the knock-off fall, a small knock).
// Let go and the front comes down smoothly (a thud on the landing). Braking or slowing to a crawl drops it. While the
// front is up the motor pulls a little harder (boost). A wheelie timer and your personal best (the save's progress
// prefs: wheelieBest / manualBest) show on the HUD; the whine of the motor rises with the front (src/audio.js
// update st.wheelie), a tyre chirp as it lifts, a clack as it lands, a scrape and crash when it loops; you and the
// people about say things (src/wheelie_lines.js).
//
//   stepWheelie(S, T, dt, inp)   the balance, pure (tools/test_wheelie.mjs): S a state from wheelieState(), T a tuning
//                                (WHEELIE.ebike / WHEELIE.lime), inp { held, v, fwd, str } -> S.ev: null | 'lift' |
//                                'land' | 'loop'
//   createWheelie(ctx)           the player's (main.js): input -> balance -> events, HUD, best, sounds, lines
//
// No allocation per frame: one state object, the HUD's text written at most 10 times a second while it changes.
import { createWheelieVoice } from './wheelie_lines.js';

// angles in radians, nose up (+). bal: where holding it sits; tip: past this it falls over the back on its own
// unless let go early; loop: gone. strain: 1/s it creeps up while held (x2.5 steering hard, x2 crawling); creep: how
// far the hold's target climbs per unit of strain; relax: 1/s it eases off while let go (a manual hardly: you can't
// feather one forever); maxT: a manual's hold fades out over this many seconds up (0: a wheelie's doesn't); fall: the front's weight (rad/s²) bringing it down. up: the angle that counts as "up" (the timer runs).
export const WHEELIE = Object.freeze({
  ebike: Object.freeze({ name: 'WHEELIE', minV: 3, bal: 0.5, tip: 0.66, loop: 1.0, kUp: 9, kDown: 7, damp: 4.6, over: 42,
    strain: 1 / 3.4, relax: 1.6, creep: 0.3, fall: 2.6, maxT: 0, up: 0.18, boost: 0.55, chirp: 0.06, prefKey: 'wheelieBest', voiceAt: 3.5, wowAt: 2 }),
  lime: Object.freeze({ name: 'MANUAL', minV: 2.6, bal: 0.17, tip: 0.215, loop: 0.4, kUp: 12, kDown: 10, damp: 6, over: 70,
    strain: 1 / 1.25, relax: 0.3, creep: 0.12, fall: 1.6, maxT: 2.6, up: 0.07, boost: 0.25, chirp: 0.03, prefKey: 'manualBest', voiceAt: 1.4, wowAt: 1 }),
});
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export function wheelieState() { return { a: 0, w: 0, strain: 0, t: 0, upT: 0, on: false, ev: null, peakW: 0, clock: 0 }; }

/** one step of the balance (see the header). Sets S.a (angle), S.w (angular speed), S.on (front up), S.upT (time up
 *  this wheelie), S.ev (this step's event). */
export function stepWheelie(S, T, dt, inp) {
  S.ev = null; S.clock += dt;
  if (!(dt > 0)) return S;
  const v = inp.v || 0, st = Math.abs(inp.str || 0), braking = (inp.fwd || 0) < 0;
  const canHold = inp.held && v >= T.minV * (S.on ? 0.65 : 1) && !braking;
  // strain: creeps up while held up there, steering and crawling make it worse; lets go quickly
  if (canHold && S.a > T.up) S.strain += dt * T.strain * (1 + 1.5 * st + (v < T.minV * 1.3 ? 1 : 0));
  else S.strain = Math.max(0, S.strain - dt * T.relax);
  let acc;
  if (canHold) {
    // (a manual: the deck has no saddle to sit back on - the hold fades over maxT s and the front comes down)
    const k = T.maxT ? clamp(1 - S.t / T.maxT, 0, 1) : 1;
    acc = T.kUp * k * (T.bal + T.creep * S.strain - S.a) - (1 - k) * (T.kDown * S.a + T.fall);
  }
  else acc = -T.kDown * S.a - T.fall - (braking ? T.kDown * 0.6 : 0) - (v < T.minV * 0.6 ? T.kDown * 0.5 : 0);
  if (S.a > T.tip) acc += T.over * (S.a - T.tip);                                    // over the balance: falling back
  // a balance wobble: a little always while up, more steering (the bars turned with the front in the air)
  if (S.a > T.up * 0.5) acc += (0.6 + 3.2 * st) * T.kUp * 0.04 * Math.sin(S.clock * 8.3) + 0.25 * T.kUp * 0.04 * Math.sin(S.clock * 3.1 + 1);
  S.w += (acc - T.damp * S.w) * dt;
  S.a += S.w * dt;
  if (S.a >= T.loop) { S.a = T.loop; S.ev = 'loop'; S.on = false; return S; }
  if (S.a <= 0) {
    if (S.on) { S.ev = 'land'; S.peakW = Math.max(0, -S.w); }        // (peakW: how fast the front came down)
    S.a = 0; S.w = Math.max(0, S.w); S.on = false; S.t = 0;
    return S;
  }
  if (!S.on && S.a > T.chirp && S.w > 0) { S.on = true; S.upT = 0; S.ev = 'lift'; }
  if (S.on) { if (S.a > T.up) S.upT += dt; S.t += dt; }
  return S;
}

/**
 * The player's wheelies. ctx: {
 *   sfx                         src/audio.js Sfx (wheelieChirp / wheelieLand / wheelieScrape; say for the lines)
 *   subtitle(text, secs, ...)   the game's subtitle
 *   getBest(key) / setBest(key, v)   the personal best (the save's progress prefs; absent: this session only)
 *   female()                    the player's body
 *   you()                       { x, y, z } of the player's head (the lines follow it)
 *   bystanders()                the people about: arrays of { x, z, h: Human, down } (peds.list ...)
 *   loopOut(kind)               came off the back: main.js knocks you off (hurtPlayer 'knockoff')
 *   shake(k)                    a camera shake
 *   hud                         the #wheelie element (or null)
 * }
 * update(dt, kind, inp) each frame you ride (kind 'ebike' | 'lime'; inp { held, v, fwd, str, foot (on a footpath) });
 * end() when you get off (any way): everything back to level at once.
 */
export function createWheelie(ctx) {
  const S = wheelieState();
  const voice = createWheelieVoice({ subtitle: ctx.subtitle, sfx: ctx.sfx });
  const best = { wheelieBest: 0, manualBest: 0 };
  const stats = { lifts: 0, lands: 0, loops: 0, bests: 0, said: 0, longest: 0 };
  let kind = null, T = WHEELIE.ebike, hudOn = false, hudT = 0, hudShown = -1, hudBest = -1, said = 0, wowSaid = false, pending = null;
  const getBest = k => { const v = Number(ctx.getBest?.(k)); return Math.max(best[k] || 0, Number.isFinite(v) ? v : 0); };
  function nearest(maxD, minD = 2) {
    const P = ctx.you?.(); if (!P) return null;
    let bp = null, bd = maxD;
    const lists = ctx.bystanders?.() || [];
    for (let i = 0; i < lists.length; i++) {
      const L = lists[i]; if (!L) continue;
      for (let j = 0; j < L.length; j++) {
        const p = L[j]; if (!p?.h || p.down > 0 || p.ctrl || p.h.rag) continue;
        const d = Math.abs(p.x - P.x) + Math.abs(p.z - P.z); if (d < bd && d > minD) { bd = d; bp = p; }
      }
    }
    return bp;
  }
  function sayYou(bank) { const L = voice.say(bank, { follow: ctx.you, female: !!ctx.female?.(), key: 'you' }); if (L) stats.said++; return L; }
  function sayBy(bank, maxD, gesture, delay = 0) {
    const p = nearest(maxD); if (!p) return null;
    const go = () => {
      const L = voice.say(bank, { follow: () => ({ x: p.x, y: (ctx.groundY ? ctx.groundY(p.x, p.z) : 0) + 1.6, z: p.z }),
        female: typeof p.h?.look?.female === 'boolean' ? p.h.look.female : null, key: 'by' });
      if (L) { stats.said++; if (gesture) p.h?.gesture?.(gesture); }
      return L;
    };
    if (delay > 0) { pending = { t: delay, go }; return true; }
    return go();
  }
  function hud(force) {
    const el = ctx.hud; if (!el) return;
    const show = S.on && S.upT > 0.25;
    if (show !== hudOn) { hudOn = show; el.classList.toggle('on', show); if (!show) hudShown = -1; }
    if (!show) return;
    const t10 = Math.floor(S.upT * 10), b10 = Math.floor(getBest(T.prefKey) * 10);
    if (!force && t10 === hudShown && b10 === hudBest) return;
    hudShown = t10; hudBest = b10;
    el.textContent = `${T.name} ${(t10 / 10).toFixed(1)} s${b10 > 0 ? `  ·  best ${(b10 / 10).toFixed(1)}` : ''}`;
    el.classList.toggle('pb', b10 > 0 && t10 > b10);
  }
  function finish(looped) {
    const t = S.upT;
    if (t > stats.longest) stats.longest = t;
    if (!looped && t >= 1) {
      const k = T.prefKey, old = getBest(k);
      if (t > old + 0.05) {
        best[k] = Math.round(t * 10) / 10; stats.bests++;
        try { ctx.setBest?.(k, Math.round(t * 10) / 10); } catch { /* (no save: the session's) */ }
        if (old > 0) { ctx.toast?.(`New ${T.name.toLowerCase()} best: ${t.toFixed(1)} s`, 2.2); if (t >= T.voiceAt * 0.8) sayYou('best'); }
      }
    }
  }
  function end() {
    if (S.on && S.upT > 0) finish(false);
    S.a = 0; S.w = 0; S.strain = 0; S.on = false; S.upT = 0; S.t = 0; S.ev = null;
    kind = null; said = 0; wowSaid = false;
    hud(false);
  }
  function update(dt, k, inp) {
    voice.update(dt);
    if (pending && (pending.t -= dt) <= 0) { const go = pending.go; pending = null; go(); }
    if (k !== kind) { if (kind) end(); kind = k; T = WHEELIE[k] || WHEELIE.ebike; }
    if (!kind) return;
    stepWheelie(S, T, dt, inp);
    const ev = S.ev;
    if (ev === 'lift') { stats.lifts++; said = 0; wowSaid = false; ctx.sfx?.wheelieChirp?.(kind === 'lime' ? 0.6 : 1); }
    else if (ev === 'land') {
      stats.lands++;
      const k2 = Math.min(1, S.peakW / 2.2);
      ctx.sfx?.wheelieLand?.(kind === 'lime' ? 0.6 * (0.4 + k2) : 0.4 + 0.6 * k2);
      ctx.shake?.(0.04 + 0.12 * k2);
      finish(false); S.upT = 0;
    } else if (ev === 'loop') {
      stats.loops++;
      const t = S.upT; finish(true);
      ctx.sfx?.wheelieScrape?.();
      sayYou('stack');
      sayBy('laugh', 30, 'laugh', 0.7);
      const was = kind;
      end();
      ctx.loopOut?.(was, t);
      return;
    }
    if (S.on) {
      // what gets said: you, holding a long one; the people about, impressed (or not, on the footpath)
      if (!said && S.upT >= T.voiceAt) { said = 1; sayYou('long'); }
      if (!wowSaid && S.upT >= T.wowAt) { wowSaid = true; if (inp.foot && sayBy('footpath', 14)) { /* */ } else sayBy('wow', 25, 'clap'); }
    }
    if ((hudT -= dt) <= 0 || ev) { hudT = 0.1; hud(!!ev); }
  }
  return {
    update, end, stats, voice, S,
    /** the pitch (rad, nose up) to draw this frame */
    get pitch() { return kind ? S.a : 0; },
    /** 0..1 of the way to the balance point (the rider leans back with it) */
    get lean() { return kind ? clamp(S.a / T.bal, 0, 1) : 0; },
    /** the motor's extra pull (m/s²) while the front is up and under the tipping point */
    get boost() { return kind && S.on && S.a > T.up && S.a < T.tip ? T.boost : 0; },
    /** 0..1: the motor whine's rise (src/audio.js) */
    get rev() { return kind && S.on ? clamp(S.a / T.bal, 0, 1.3) / 1.3 : 0; },
    get on() { return !!kind && S.on; },
    get time() { return S.upT; },
    get kind() { return kind; },
    best: k => getBest(k || T.prefKey),
  };
}
