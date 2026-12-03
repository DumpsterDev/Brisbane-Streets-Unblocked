// Bowling people over on a Lime or an e-bike (yours or an AI rider's): what happens to the person, the rider and the
// people round them, by how fast it was (src/streetlife/*).
//   NUDGE  under ~12 km/h: a stumble (the Hurt flinch, knocked a step along), they stop and glare at the rider for a
//          moment (peds talkHold, facing them), a sharp word - no fall, no ragdoll, no screaming witnesses
//   DOWN   ~12-23 km/h: they go over (the stagger tips them onto their backside), up again in under a second, a cry,
//          maybe a hand up from someone close by, maybe a Triple Zero call
//   FLAT   over ~23 km/h: thrown and down flat (the ragdoll's throw), hurt: they lie there 1.1-1.5 s, get up (the
//          ragdoll's get-up / the GetUp clip) and limp off for 2-3 s; they ask for help, someone comes over (a helper
//          still walking over when they're up comes anyway and stands by them a moment), someone rings Triple Zero
//          (2026-10-05, "the get up should be fast": it was 3.5-6 s down and a 6-11 s limp)
//   the rider: slowed by every hit; a wobble (the scooter rolls, the camera jolts) from ~12 km/h; over ~29 km/h they
//          may come off too (your Lime / e-bike: main.js hurtPlayer 'knockoff', a fall through the ragdoll)
// What's said comes from src/streetlines.js crash(): the cry by persona and vehicle, the follow-up when the agent
// service won't write one (an AI rider's victim, or offline), a bystander's help line, a Triple Zero call (a real
// witness report - crime.witnessReport, one star by the existing rules - only when it was you). This module adds the
// bodies: the helper walks over and stays by them until they're up, the caller gets their phone out, and the victim,
// once up, shakes a fist (or rings it in themselves, after a bad one).
// Exactly one reaction per hit: a person is hit at most once per COOLDOWN s, whoever hits them, and while they are
// down nothing hits them again (main.js and the riders both come through here).
import { Ragdolls } from '../ragdoll.js';
import { StreetLines } from '../streetlines.js';

export const TIERS = { nudge: 3.2, flat: 6.5, riderWobble: 3.4, riderFall: 8.0 };   // m/s
const COOLDOWN = 2.5, MASS = 0.1, PERSON = 0.075;
const K = Math.min(1.12, MASS * 1.1 / (MASS + PERSON));          // src/ragdoll.js: transferred speed u = s * K
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function createCrash(ctx) {
  const rng = ctx.rng || Math.random;
  const rnd = (a, b) => a + rng() * (b - a);
  const lastHit = new WeakMap();
  const pending = [];                       // victims still down: { p, sev, byPlayer, t, helper, caller, tier }
  const stats = { nudge: 0, down: 0, flat: 0, wobble: 0, riderFell: 0, helpers: 0, callers: 0, victimCalls: 0, refused: 0 };
  const log = [];
  const peds = () => ctx.peds;
  /** the tier for an impact at v m/s */
  const tierOf = v => (v < TIERS.nudge ? 'nudge' : v < TIERS.flat ? 'down' : 'flat');
  /** may p be hit now? (not down, not hit in the last COOLDOWN s) */
  function canHit(p) {
    if (!p || p.down > 0 || p.h?.rag) return false;
    const t = lastHit.get(p);
    return !(t !== undefined && ctx.time() - t < COOLDOWN);
  }
  /**
   * p is hit at speed v (m/s) going heading h. o: { byPlayer, vehicle ('scooter' | 'ebike' | 'foot'), veh (the ridden
   * thing: its .v is slowed), rider (an AI rider, not a witness) } -> the tier, or null when it doesn't count (cooldown)
   */
  function hit(p, v, h, o = {}) {
    if (!canHit(p)) { stats.refused++; return null; }
    lastHit.set(p, ctx.time());
    const tier = tierOf(v);
    if (tier === 'nudge') return nudge(p, v, h, o);
    const u = tier === 'down' ? clamp(v * 0.62, 2.4, 3.9) : Math.max(4.7, v * 0.78);
    const s = u / K, vx = Math.sin(h) * s, vz = Math.cos(h) * s;
    const opts = { vx, vz, mass: MASS, veh: o.veh || undefined, vehicle: o.vehicle };
    // the player's hits go through peds.hit (src/cityai.js hears about them: the agent service writes the victim's line);
    // an AI rider's straight through the unwrapped method (it wasn't you)
    const P = peds();
    const ok = o.byPlayer ? P.hit(p, opts, 2) : Object.getPrototypeOf(P).hit.call(P, p, opts, 2);
    if (!ok) return null;
    const S = p.h?.rag;
    if (S) {
      if (tier === 'down') { S.fall = true; S.restT = rnd(0.6, 1.0); S.limp = 0; }    // (was 1.1-2 s, a 3-6 s limp over 5 m/s)
      else { S.restT = rnd(1.1, 1.5); S.limp = rnd(2, 3); }                          // (was 3.5-6 s, a 6-11 s limp)
    } else p.down = tier === 'flat' ? rnd(1.1, 1.5) : rnd(0.6, 1.0);                  // (was 3.5-5 / 1.2-2 s)
    stats[tier]++;
    const sev = tier === 'down' ? clamp(0.35 + (v - TIERS.nudge) * 0.06, 0.35, 0.6) : clamp(0.78 + (v - TIERS.flat) * 0.03, 0.78, 1);
    // what's said
    let out = { impact: null, helper: null, caller: null };
    const veh = o.vehicle === 'foot' ? 'foot' : o.vehicle === 'ebike' ? 'ebike' : 'scooter';
    {
      const wit = (StreetLines.people ? StreetLines.people(p) : (P.list || []).map(q => ({ o: q, kind: 'ped' }))) || [];
      out = StreetLines.crash(p, { vehicle: veh, speed: v, byPlayer: !!o.byPlayer, rider: o.rider || null, down: true, severity: sev, witnesses: wit });
      // who that was: crash() picks the nearest witness within 12 m to help, the next one (not an eshay) to ring it in
      const near = wit.map(w => (w.o ? w : { o: w, kind: w.kind }))
        .filter(w => w.o && w.o !== p && w.o !== o.rider && !(w.o.down > 0) && w.o.state !== 'gone' && Number.isFinite(w.o.x))
        .map(w => ({ ...w, d: Math.hypot(w.o.x - p.x, w.o.z - p.z) })).filter(w => w.d < 22).sort((a, b) => a.d - b.d);
      const helper = out?.helper && near[0] ? near[0] : null;
      const caller = out?.caller ? near.find(w => w !== helper && w.kind !== 'esh') : null;
      const rec = { p, sev, byPlayer: !!o.byPlayer, t: 0, tier, helper: null, caller: caller?.o || null, upT: -1 };
      if (helper && helper.kind === 'ped') rec.helper = goHelp(helper.o, p);
      if (rec.helper) stats.helpers++;
      if (caller) stats.callers++;
      pending.push(rec);
      if (pending.length > 12) finish(pending.shift());
    }
    ctx.sfx?.hurt?.();
    ctx.peds?.scare?.(p.x, p.z, tier === 'down' ? 8 : 12);
    log.push({ t: +ctx.time().toFixed(1), tier, v: +v.toFixed(1), by: o.byPlayer ? 'player' : 'ai', veh, said: out?.impact || null, helper: !!out?.helper, caller: !!out?.caller });
    if (log.length > 30) log.shift();
    return tier;
  }
  // a stumble: a flinch, a step along the way they were shoved, a stop to glare at whoever it was, a word
  const nudges = [];
  function nudge(p, v, h, o) {
    const P = peds(), st = 0.25 + v * 0.08, nx = p.x + Math.sin(h) * st, nz = p.z + Math.cos(h) * st;
    if (ctx.walkable ? ctx.walkable(nx, nz) : true) { p.x = nx; p.z = nz; }
    if (p.h) p.h.hurtT = 0.5;
    const face = o.rider || ctx.player;
    if (face && !p.talk && p.mode !== 'sit' && !p.ctrl && !ctx.held?.(p) && P.talkHold?.(p, face)) { nudges.push({ p, face, t: rnd(1.4, 2.2) }); if (nudges.length > 8) endNudge(nudges.shift()); }
    stats.nudge++;
    const veh = o.vehicle === 'foot' ? 'foot' : o.vehicle === 'ebike' ? 'ebike' : 'scooter';
    const said = StreetLines.react(p, rng() < 0.55 ? 'angry_at_rider' : 'bumped_on_footpath', { vehicle: veh, prio: 2 })
      || (veh !== 'foot' ? StreetLines.react(p, 'near_miss', { vehicle: veh }) : null);
    log.push({ t: +ctx.time().toFixed(1), tier: 'nudge', v: +v.toFixed(1), by: o.byPlayer ? 'player' : 'ai', veh, said: said || null });
    if (log.length > 30) log.shift();
    return 'nudge';
  }
  function endNudge(n) { const P = peds(); if (n.p.talk && n.p.talk.face === n.face) P.talkRelease?.(n.p); }
  // a bystander going to the one who fell: walks over if they were only walking about, else turns to them; stays by
  // them until they're up (talkHold facing them), then goes on their way
  function goHelp(q, victim) {
    const P = peds();
    if (!q || q.down > 0 || q.talk || q.ctrl || ctx.held?.(q)) return null;
    const h = { q, nav: null, face: { x: victim.x, z: victim.z }, held: false, t: 0 };
    if (q.mode === 'roam' && Math.hypot(q.x - victim.x, q.z - victim.z) > 1.6 && P.navigateTo) {
      const ax = victim.x - q.x, az = victim.z - q.z, l = Math.hypot(ax, az) || 1;
      const r = P.navigateTo(q, { x: victim.x - ax / l * 1.1, z: victim.z - az / l * 1.1 }, { arrive: 0.5 });
      if (r?.ok) h.nav = r.routeId;
    }
    if (!h.nav) { P.talkHold?.(q, h.face); h.held = true; }
    return h;
  }
  function freeHelper(h) {
    if (!h) return;
    const P = peds(), q = h.q;
    if (h.held && q.talk && q.talk.face === h.face) P.talkRelease?.(q);
    if (h.nav != null && P.navigationStatus?.(q)?.routeId === h.nav) P.cancelNavigation?.(q, h.nav);
  }
  function finish(rec) { freeHelper(rec.helper); rec.helper = null; }
  /** each step: helpers arrive and stand by; victims get up (a fist, or their own Triple Zero call after a bad one) */
  function update(dt) {
    const P = peds();
    for (let i = nudges.length - 1; i >= 0; i--) { const n = nudges[i]; n.t -= dt; if (n.t <= 0 || n.p.down > 0) { endNudge(n); nudges.splice(i, 1); } }
    for (let i = pending.length - 1; i >= 0; i--) {
      const r = pending[i], p = r.p;
      r.t += dt;
      const h = r.helper;
      if (h) {
        h.t += dt;
        if (h.nav != null && !h.held) {
          const st = P.navigationStatus?.(h.q);
          if (!st || st.state !== 'moving' || h.t > 7) { if (st?.state === 'arrived' || st?.state === 'failed' || h.t > 7) { P.cancelNavigation?.(h.q, h.nav); h.nav = null; } P.talkHold?.(h.q, h.face); h.held = true; h.heldT = h.t; }
        }
        if (h.q.down > 0) { freeHelper(h); r.helper = null; }
      }
      if (p.down > 0 || p.h?.rag) { if (r.t < 30) continue; }
      if (r.upT < 0) {
        r.upT = r.t;
        // up again: mad at whoever did it, or (a bad one, and it was you) on the phone to Triple Zero themselves
        if (r.byPlayer && r.sev >= 0.75 && !r.caller && rng() < 0.4 && ctx.player && Math.hypot(p.x - ctx.player.x, p.z - ctx.player.z) < 45) {
          if (StreetLines.callCops(p, { report: { kind: 'ped', x: p.x, z: p.z }, delay: 1.5 })) stats.victimCalls++;
        } else if (r.sev < 0.75 || rng() < 0.5) p.h?.gesture?.(rng() < 0.6 ? 'fist_shake' : 'point');
      }
      // (they're up in a second or so now, often before a helper who walked over gets there: the helper still comes and
      // stands by them ~1.6 s - asking if they're right - before going on their way; 6 s after they're up at the latest)
      const hw = r.helper, since = r.t - r.upT;
      const helped = !hw || (hw.held && hw.t - (hw.heldT || 0) > 1.6);
      if ((since > 1.6 && helped) || since > 6 || r.t > 40) { finish(r); pending.splice(i, 1); }
    }
  }
  /** the rider who hit something at closing speed v: slowed, a wobble, maybe off. a: the AI rider, or null for you */
  function playerJolt(v, other = null) {
    const pl = ctx.player, sc = pl?.riding;
    void other;
    if (!sc) return 'none';
    sc.v *= v > TIERS.riderWobble ? 0.55 : 0.75;
    if (v < TIERS.riderWobble) return 'slowed';
    ctx.shake?.(Math.min(0.5, 0.12 + v * 0.03));
    const LR = ctx.limeRide;
    if (LR && LR.active && LR.sc === sc) LR.roll = (LR.roll || 0) + (rng() < 0.5 ? -1 : 1) * Math.min(0.35, 0.1 + v * 0.025);
    else sc.lean = (sc.lean || 0) + (rng() < 0.5 ? -1 : 1) * 0.25;
    pl.heading += (rng() - 0.5) * Math.min(0.5, v * 0.04);
    stats.wobble++;
    const pFall = v < TIERS.riderFall ? 0 : clamp((v - TIERS.riderFall) / 2.5 + 0.4, 0, 1);
    if (rng() < pFall) {
      stats.riderFell++;
      ctx.hurtPlayer?.(rnd(6, 12), pl.x + Math.sin(pl.heading), pl.z + Math.cos(pl.heading), 'knockoff');
      ctx.subtitle?.(sc.ebike ? 'You went over the bars of the e-bike.' : 'You went over the handlebars of the scooter.', 2.2);
      return 'fell';
    }
    return 'wobble';
  }
  /** the player (riding, or sprinting) into pedestrian p: o = { rv (m/s), rh (heading), vehicle } */
  function playerHitPed(p, o) {
    if (o.vehicle === 'foot') o = { ...o, rv: o.rv * 0.85 };                // (a shoulder at a sprint: down, not flattened)
    const tier = hit(p, o.rv, o.rh, { byPlayer: true, vehicle: o.vehicle, veh: ctx.player?.riding || undefined });
    if (!tier) return null;
    if (ctx.player?.riding) playerJolt(o.rv, null);
    return tier;
  }
  /** AI rider a (src/streetlife/riders.js) into pedestrian p */
  function aiHitPed(a, p) {
    const veh = a.kind === 'kid' ? 'ebike' : 'scooter';
    const tier = hit(p, a.v, a.heading, { byPlayer: false, vehicle: veh, rider: a });
    if (!tier) return null;
    a.v *= tier === 'flat' ? 0.4 : 0.6;
    // the kid who did it thinks it's hilarious; a careless Lime rider keeps going
    if (a.kind === 'kid' && tier !== 'nudge') StreetLines.kids(a, { delay: 1.4, key: a.key });
    return tier;
  }
  return { hit, playerHitPed, aiHitPed, playerJolt, update, canHit, tierOf, stats, log, pending };
}
