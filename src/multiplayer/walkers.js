// The shared walkers on this screen (2026-10-29, docs/online/SHARED_WORLD.md 4.1; B2). Online, the people on foot are
// the room's, not this screen's: src/sim/walkers.js computes them from (the room's seed, the world tick, the walk graph)
// the same way on every screen, and this module draws them through the ordinary pedestrian system (src/osm/peds.js: the
// same bodies, the GPU crowd, the rig budget, the culling - p.shared = their id). peds.js has no population of its own
// online; solo is untouched (online.shared is null there and nothing here runs).
//   update(dt)            each frame: the walkers within the draw radius at the world clock (shared.time()), bodies made
//                         (a few a frame, from the pool of the put-away solo crowd), placed, and let go
//   detach(id, why)       (shared.people.detach) the walker becomes this screen's to run: DETACH (PEOPLE 100) to the room,
//                         and the same body walks on as an ordinary pedestrian of this screen's (peds.adopt), relayed to
//                         the others as an NPC of kind ped; BIND tells them which walker that relay key is, so they draw it
//                         in the look they already know. Anything that touches a walker here - a punch, a shove, a car, a
//                         talk, a ragdoll, a mission taking them - detaches it first (peds.js onSharedTouched).
//   retire                an adopted walker 120 m off, or out of sight 90 s after the last touch: RETIRE, gone for
//                         everyone until its scheduled life would have ended
// The others' DETACH / RETIRE: that walker stops being computed here (their relayed copy appears in its place).
// Looks: crowdLook with the walker's own seeded stream, for where and when it was born; identity (id, name, voice) seeded
// too - the same person on both screens. What stays cosmetic and local: the step aside for your body (peds.js
// _sharedStep), the turn easing and glances.
import { walkGraphSteps, createWalkers, WALK, WALKER_STATE } from '../sim/walkers.js';
import { hash32, Rng, DOMAIN, WORLD_EPOCH_MS, strHash } from '../sim/worldseed.js';
import { MSG_PEOPLE } from '../sim/net.js';
import { PEOPLE_OP, DETACH_WHY, writePeopleParams } from '../sim/peoplenet.js';
import { minuteAt } from '../sim/clock.js';

/** online, a shared walker's phone call (src/overheard.js): one line a phone window, said at a tick of the room's - not
 *  in the first `lead` or the last `tail` ticks of the window (the phone is coming up / going down), said by every screen
 *  whose player is within earshot during the `due` ticks from it (a screen in a long frame still catches it) */
export const CALL = Object.freeze({ lead: 60, tail: 240, due: 20 });
export const SHARED_PEOPLE = Object.freeze({
  radius: 125,          // m: the walkers drawn round you (peds.js hideDist)
  radiusPhone: 95,      // m: on a phone (with its ranked subset beyond nearPhone: about the 40 people a phone drew of its own crowd -
                        //  the twin measured 74 drawn at 125 m, against 40 the old way)
  nearPhone: 15,        // m: a phone draws everyone this close (a punch, a talk, a shove: 8 m at most), the ranked subset beyond -
                        //  at 35 m (WALK.NEAR) it drew the Mall at desktop density where the bodies get rigs: 63-66 people and
                        //  72-77 of its 80 rigs against 40 and 41-51 solo (the review, 2026-10-29); 41 at the Mall now
  buildMs: 3,           // ms a frame the walk graph's build may take (walkGraphSteps)
  makePerFrame: 4,      // bodies made a frame at most (the rest the next frames: they fade in anyway)
  expandPerFrame: 2,    // schedule cells expanded a frame
  retireFar: 120,       // m: an adopted walker this far from you is retired
  retireIdle: 90,       // s: ...or out of sight this long after the last touch
  bindEvery: 0.5,       // s between looks for an adopted walker's relay key (BIND)
  maxAdopted: 60,       // the room allows 64
});

/**
 * ctx: { peds, W, RN, player, shared(): online.shared when ready, else null, online(): the online instance (npcSource,
 *        npcKind, npcBind, npcKeyFor), crowdLook(ctx, R), crowdCtx(x, z, hour), now(): seconds, phone }
 */
export function createSharedPeople(ctx) {
  const P = SHARED_PEOPLE;
  let off = false;   // (dev only: the old way - every screen its own crowd - to measure against)
  let graph = null, building = null, sched = null, sh = null, frame = 0, seed = -1;
  const othersHave = new Set();   // (walkers another screen detached: a refusal of mine never brings them back here)
  const list = [], bodies = new Map(), gone = new Map(), adopted = new Map(), lookCache = new Map();
  const rng = new Rng();
  const S = { why: {}, refusedWhy: {}, made: 0, dropped: 0, detached: 0, retired: 0, refused: 0, othersDetached: 0, binds: 0, drawn: 0, cached: 0, buildMs: 0 };
  const now = ctx.now || (() => performance.now() / 1000);
  const offs = [];

  /** the walk graph, a slice a frame (src/sim/walkers.js walkGraphSteps) -> true when it is there */
  function buildGraph() {
    if (graph) return true;
    const net = ctx.peds?.net; if (!net) return false;
    if (!building) building = walkGraphSteps(ctx.W, net);
    const t0 = performance.now();
    for (;;) {
      const r = building.next();
      if (r.done) { graph = r.value; building = null; break; }
      if (performance.now() - t0 > P.buildMs) break;
    }
    S.buildMs += performance.now() - t0;
    return !!graph;
  }
  /** the world's hour at world tick t (src/sim/clock.js: the room's clock reads real time; world ticks count it from the epoch) */
  const hourAt = t => Math.floor(minuteAt(WORLD_EPOCH_MS / 1000 + t / WALK.HZ)) / 60;
  /** walker id's look: crowdLook for where and when they were born, from their own seeded stream (the same on every screen) */
  function lookOf(id, at = null) {
    let L = lookCache.get(id);
    if (L) return L;
    const w = at || sched?.evalId(id, sh ? sh.tick() : 0);
    const G = graph, n0 = w ? w.n0 ?? -1 : -1;
    const x = n0 >= 0 ? G.nx[n0] / 100 : w ? w.x : 0, z = n0 >= 0 ? G.nz[n0] / 100 : w ? w.z : 0;
    rng.reset(seed, DOMAIN.look, id);
    const R = () => rng.next();
    try { L = ctx.crowdLook(ctx.crowdCtx(x, z, hourAt(w ? w.t0 : 0)), R); } catch (err) { console.warn('[walkers] look', err); L = {}; }
    lookCache.set(id, L);
    if (lookCache.size > 600) lookCache.delete(lookCache.keys().next().value);
    return L;
  }
  /** another screen's relayed person not bound to a walker yet (BIND is on its way): a person of the crowd for where they
   *  are, from a stream of (seed, owner, key) - the same on every screen that draws them, never a crackhead's look */
  function unboundLook(e) {
    rng.reset(seed, DOMAIN.look, 0x7e1a0000 | ((e.owner & 0xfff) << 8) | (e.key & 0xff), 2);
    const R = () => rng.next();
    try { return ctx.crowdLook(ctx.crowdCtx(e.px, e.pz, hourAt(sh ? sh.tick() : 0)), R); } catch { return null; }
  }
  /** a person's identity from their walker id (a ped_ id of the uuid shape the agent service takes; src/npc/identity.js) */
  function identityOf(id) {
    rng.reset(seed, DOMAIN.look, id, 1);
    const hex = n => { let s = ''; for (let i = 0; i < n; i++) s += ((rng.next() * 16) | 0).toString(16); return s; };
    return { id: `ped_${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[(rng.next() * 4) | 0]}${hex(3)}-${hex(12)}`, persistent: false, revision: 0, prefix: 'ped', walker: id };
  }

  // ---------------------------------------------------------------- on / off with the room
  function enter() {
    ctx.peds.enterShared();
    ctx.peds.onSharedTouched = p => touched(p);
    seed = sh.seed >>> 0;
    sched = createWalkers({ graph, seed, walkState: ctx.RN.walkState });
    sh.fp.walkers = graph.fp;
    sh.people = api;
    offs.push(sh.on(MSG_PEOPLE.PEOPLE, onEvent));
    const on = ctx.online();
    if (on) {
      on.npcKind?.('ped', { look: e => (e.bound ? lookOf(e.bound) : unboundLook(e)) });
      if (!on.pedSource) on.pedSource = on.npcSource({ kind: 'ped', prio: 2, list: () => adoptedList, active: p => !!p.h && !p.h.asleep,
        pose: (p, o) => { const rk = p.restDt > 0 && !(p.down > 0) && !p.h?.rag ? p.restDt * Math.abs(p.v || 0) : 0; o.x = p.x + (rk ? Math.sin(p.heading) * rk : 0); o.z = p.z + (rk ? Math.cos(p.heading) * rk : 0); o.y = ctx.W.groundY(o.x, o.z); o.heading = p.heading; o.anim = p.down > 0 || p.h?.rag ? 4 : 0; o.speed = Math.abs(p.v || 0); o.state = 0; o.flags = 0; },   // (rk: a walker resting under the sim LOD (peds.js _rest: stepped every few steps with the time owed) is carried on at its pace, as the street riders are - the relay sent the standing sim state: AUDIT_2026-11-02 section 5.2)
        hit: (p, from, kind, power) => { const dx = p.x - from.x, dz = p.z - from.z, d = Math.hypot(dx, dz) || 1, k = kind === 3 ? 6 : 2.5 + power * 0.04; ctx.peds.hit(p, { vx: dx / d * k, vz: dz / d * k, mass: 0.08 }, 1); touch(p.adopted); } });
    }
  }
  function leave() {
    for (const f of offs) { try { f(); } catch { /* */ } } offs.length = 0;
    for (const p of bodies.values()) ctx.peds.dropShared(p);
    bodies.clear(); adopted.clear(); gone.clear(); othersHave.clear(); lookCache.clear(); adoptedList.length = 0;
    const pl = ctx.player;
    ctx.peds.leaveShared(pl?.x, pl?.z);
    ctx.peds.onSharedTouched = null;
    if (sh && sh.people === api) sh.people = null;
    sched = null; sh = null; seed = -1;
  }

  // ---------------------------------------------------------------- each frame
  const adoptedList = [];
  const nearOpts = { maxExpand: P.expandPerFrame, fraction: 1, near: WALK.NEAR };
  function update(dt) {
    const s = off ? null : ctx.shared();
    if (!s) { if (sh) leave(); return; }
    if (!buildGraph()) return;
    if (sh && (s !== sh || (s.seed >>> 0) !== seed)) leave();      // (another room, or the room's world changed: from the start)
    if (!sh) { sh = s; enter(); }
    frame++;
    const pl = ctx.player, tf = sh.time() * WALK.HZ, T = Math.floor(tf);
    // (the bodies a shared walker steps aside for: you and every other player as drawn here - peds.js _sharedStep - so
    //  the step aside is the same on every screen; pooled, no allocation)
    { const SB = ctx.peds.sharedBodies || (ctx.peds.sharedBodies = { n: 0, x: new Float64Array(16), z: new Float64Array(16) }); SB.n = 0;
      if (pl && !pl.driving && Number.isFinite(pl.x)) { SB.x[0] = pl.x; SB.z[0] = pl.z; SB.n = 1; }
      const rem = ctx.online()?.remotes;
      if (rem) for (const r of rem.values()) { if (SB.n >= 16) break; if (r.px === r.px && r.pz === r.pz && r.pa !== 6 && r.pa !== 8) { SB.x[SB.n] = r.px; SB.z[SB.n] = r.pz; SB.n++; } } }
    nearOpts.fraction = sh.deviceFraction; nearOpts.near = ctx.phone ? P.nearPhone : WALK.NEAR;
    sched.near(pl.x, pl.z, ctx.phone ? P.radiusPhone : P.radius, tf, list, nearOpts);
    let made = 0;
    for (const w of list) {
      if (gone.has(w.id)) continue;
      let p = bodies.get(w.id);
      if (!p) {
        if (made >= P.makePerFrame) continue;
        made++; S.made++;
        p = ctx.peds.takeShared(w.id, lookOf(w.id, w), w.x, w.z, w.heading);
        p.npcIdentity = identityOf(w.id);
        bodies.set(w.id, p);
      }
      p.wx = w.x; p.wz = w.z; p.wh = w.heading; p.wstate = w.state; p.wv = w.state === WALKER_STATE.walk ? w.speed / 100 : 0; p.wtf = tf; p.w = w;
      // (a computed take - a street moment has them off their schedule on every screen at once: src/moments_online.js)
      const ov = override ? override(w.id, tf) : null;
      if (ov) { p.wx = ov.x; p.wz = ov.z; p.wh = ov.h; p.wstate = ov.state ? WALKER_STATE.dwell : WALKER_STATE.walk; p.wv = ov.v; p.taken = true; } else p.taken = false;
      if (p.h && !!p.phoneOn !== w.phone) { p.phoneOn = w.phone; try { p.h.phone?.(w.phone); } catch { /* */ } }
      p.wf = frame;
    }
    for (const [id, p] of bodies) if (p.wf !== frame && p.shared === id) { ctx.peds.dropShared(p); bodies.delete(id); S.dropped++; }
    // this screen's adopted walkers: told the others (BIND), retired when done with
    adoptedList.length = 0;
    const on = ctx.online(), t = now();
    for (const [id, a] of adopted) {
      const p = a.p;
      if (!ctx.peds.list.includes(p)) { adopted.delete(id); continue; }
      if (p.down > 0 || p.ctrl || p.talk || p.h?.rag || p.nav) a.touched = t;
      const d = Math.hypot(p.x - pl.x, p.z - pl.z);
      if (d > P.retireFar || (t - a.touched > P.retireIdle && p.h?.onScreen === false)) { retire(id); continue; }
      adoptedList.push(p);
      if (!a.bound && on && t >= a.bindAt) {
        a.bindAt = t + P.bindEvery;
        const key = on.npcKeyFor ? on.npcKeyFor(p) : 0;
        if (key) { a.bound = key; S.binds++; sh.send(MSG_PEOPLE.PEOPLE, { op: PEOPLE_OP.bind, id, x: p.x, z: p.z, arg: key }, w => writePeopleParams(w, { arg: key })); }
      }
    }
    for (const [id, until] of gone) if (until - T <= 0) gone.delete(id);
    S.drawn = bodies.size; S.cached = sched.cached;
  }

  /** once a displayed frame (main.js presentFrame; fdt: the frame's real time): each shared walker's body drawn where the
   *  room's clock has them NOW - the schedule itself evaluated at the frame's moment on the walker's own cursor (sched.at),
   *  not carried on from the last 30 Hz step along its heading: carried on, a frame with no step since (a 48 fps screen on
   *  the room's 30 Hz: one in three) missed the sideways ease of the leg's first and last 1.5 m, a turn at a node and a
   *  start or a stop - the walkers doing one wobbled 0.23-0.48 m/s on the two-client check, the others not at all. The
   *  step aside for a player's body is eased here too, over the frame's real time (eased on the steps it moved on two
   *  frames of three). A frame that had a step costs nothing more (its place is the step's); cosmetic: nothing reads it back */
  function present(fdt = 0) {
    if (!sh || !bodies.size) return;
    const tf = sh.time() * WALK.HZ, k = fdt > 0 ? 1 - Math.exp(-ctx.peds.sharedEase * Math.min(fdt, 0.2)) : 0;
    ctx.peds.sharedPresented = performance.now();
    for (const p of bodies.values()) {
      if (!p.shared || !p.h || p.h.rag || !(p.wtf >= 0)) continue;
      let x = p.wx, z = p.wz;
      const ov = override ? override(p.shared, tf) : null;
      if (ov) { x = ov.x; z = ov.z; }
      else if (tf !== p.wtf && p.w && p.w.id === p.shared && sched.at(p.w, tf)) { x = p.w.x; z = p.w.z; }   // (p.w: near()'s own object - it lives while the walker is in the list: let go only by the next near())
      if (k) { p.avx += ((p.atx || 0) - p.avx) * k; p.avz += ((p.atz || 0) - p.avz) * k; }
      const r = p.h.root.position;
      r.x = x + (p.avx || 0); r.z = z + (p.avz || 0);
    }
  }

  // ---------------------------------------------------------------- detach, retire, the others' events
  function whyOf(p) { return p.hailing ? DETACH_WHY.taxi : p.talk ? DETACH_WHY.talk : p.ctrl ? DETACH_WHY.fight : p.down > 0 || p.h?.rag ? DETACH_WHY.hit : p.nav ? DETACH_WHY.mission : DETACH_WHY.other; }
  function touched(p) { if (p.shared) detach(p.shared, whyOf(p)); }
  /** walker id becomes this screen's to run -> its pedestrian (or null: not here, already someone's) */
  function detach(id, why = DETACH_WHY.other) {
    if (!sched || !sh || gone.has(id)) return null;
    let p = bodies.get(id);
    if (!p) return null;
    if (adopted.size >= P.maxAdopted) { let old = null; for (const [k, a] of adopted) if (!old || a.touched < old[1].touched) old = [k, a]; if (old) retire(old[0]); }
    const T = sh.tick();
    sh.send(MSG_PEOPLE.PEOPLE, { op: PEOPLE_OP.detach, id, tick: T, x: p.x, z: p.z, arg: why }, w => writePeopleParams(w, { arg: why }));
    bodies.delete(id);
    gone.set(id, T + WALK.LIFE_MIN + WALK.LIFE_SPAN + WALK.WINDOW);
    ctx.peds.adopt(p);
    adopted.set(id, { p, touched: now(), bound: 0, bindAt: now() + 0.2, why });
    S.detached++; S.why[why] = (S.why[why] || 0) + 1;
    return p;
  }
  function touch(id) { const a = adopted.get(id); if (a) a.touched = now(); }
  function retire(id) {
    const a = adopted.get(id); if (!a) return;
    adopted.delete(id);
    sh?.send(MSG_PEOPLE.PEOPLE, { op: PEOPLE_OP.retire, id, x: a.p.x, z: a.p.z, arg: 0 }, w => writePeopleParams(w, { arg: 0 }));
    ctx.peds.dropShared(a.p);
    S.retired++;
  }
  function onEvent(ev, r) {
    const id = ev.id >>> 0, arg = r.left ? r.u8_() : 0;
    if (ev.refused) {                                   // (my own DETACH lost: someone else has them - their relayed copy is drawn)
      S.refused++;
      S.refusedWhy[ev.why] = (S.refusedWhy[ev.why] || 0) + 1;
      // (refused: someone else has them - their DETACH comes and their relayed copy is drawn - or the room said no: far,
      //  a flood, stale. Either way this screen's copy goes; unless another's DETACH says so, they're computed again)
      if (ev.origOp === PEOPLE_OP.detach) { const a = adopted.get(id); if (a) { adopted.delete(id); ctx.peds.dropShared(a.p); } if (!othersHave.has(id)) gone.delete(id); }
      return;
    }
    const mine = ev.from === sh.myId;
    if (ev.op === PEOPLE_OP.detach) {
      if (!mine) { othersHave.add(id); if (othersHave.size > 512) othersHave.delete(othersHave.values().next().value); }
      gone.set(id, (ev.tick >>> 0) + WALK.LIFE_MIN + WALK.LIFE_SPAN + WALK.WINDOW);
      if (mine) return;
      S.othersDetached++;
      const p = bodies.get(id); if (p) { bodies.delete(id); ctx.peds.dropShared(p); }
      const a = adopted.get(id); if (a) { adopted.delete(id); ctx.peds.dropShared(a.p); }   // (a replay after a reconnect: theirs, not mine)
    } else if (ev.op === PEOPLE_OP.retire) {
      gone.set(id, (ev.tick >>> 0) + WALK.LIFE_MIN + WALK.LIFE_SPAN + WALK.WINDOW);
      if (!mine) { const a = adopted.get(id); if (a) { adopted.delete(id); ctx.peds.dropShared(a.p); } }
    } else if (ev.op === PEOPLE_OP.bind && !mine) ctx.online()?.npcBind?.(ev.from, arg, id);
  }

  let override = null;   // fn(walker id, tick) -> { x, z, h, v, state } while a computed take has them (src/moments_online.js), else null
  const api = {
    update, present, detach, retire, lookOf,
    /** a computed take: fn(id, tick) -> the walker's place while it has them (the same on every screen), else null */
    setOverride(fn) { override = fn || null; },
    /** is this pedestrian a shared walker (drawn from the schedule) or one this screen adopted -> its walker id, or 0 */
    idOf: p => (p && (p.shared || p.adopted)) || 0,
    isGone: id => gone.has(id),
    /** n places to loiter, the same on every screen in this room (decor's loiter points differ by device): open plaza and
     *  Mall nodes of the walk graph with room round them, chosen by a hash of the room's seed -> [{ x, z }] or null */
    loiterSpots(n, salt = 0) {
      if (!sh || !graph) return null;
      const G = graph, cand = [];
      for (let i = 0; i < G.n; i++) {
        if (!G.stay[i] || G.nroom[i] < 20) continue;
        let busy = 0; for (let q = G.adj0[i]; q < G.adj0[i + 1]; q++) busy = Math.max(busy, G.ebusy[G.adjE[q]]);
        if (busy >= 150) cand.push(i);
      }
      const L = cand.map(i => ({ i, h: hash32(seed, DOMAIN.char, 0x70c5 + salt, i) })).sort((a, b) => a.h - b.h || a.i - b.i);
      const out = [];
      for (const e of L) { const x = G.nx[e.i] / 100, z = G.nz[e.i] / 100; if (out.every(o => Math.hypot(o.x - x, o.z - z) > 40)) out.push({ x, z }); if (out.length >= n) break; }
      return out;
    },
    /** n of these spots (x, z), the same n on every screen in this room: in a canonical order (by position, to the
     *  decimetre), each ranked by a hash of the room's seed -> the chosen spots, or null before the room's world is in */
    pickSpots(spots, n, salt = 0) {
      if (!sh) return null;
      const L = spots.map(s => ({ s, k: Math.round(s.x * 10) * 100003 + Math.round(s.z * 10) })).sort((a, b) => a.k - b.k);
      L.forEach((e, i) => { e.h = hash32(seed, DOMAIN.char, 0x70c4 + salt, i); });
      return L.sort((a, b) => a.h - b.h || a.k - b.k).slice(0, n).map(e => e.s);
    },
    /** a shared walker on the phone: the line of their call this phone window and WHEN it is said - the room's tick, a hash
     *  of (seed, walker, window) - so every screen within earshot says the same words at the same moment, from the same
     *  mouth (src/overheard.js) -> { win, start, due, pick } | null */
    phoneLine(p) {
      if (!p || !p.shared || !p.phoneOn || !sh) return null;
      const T = sh.tick(), win = Math.floor(T / WALK.PHONE_TICKS), start = win * WALK.PHONE_TICKS + CALL.lead + hash32(seed, DOMAIN.phone, p.shared, win, 2) % (WALK.PHONE_TICKS - CALL.lead - CALL.tail);
      return { win, start, due: T >= start && T < start + CALL.due, pick: hash32(seed, DOMAIN.phone, p.shared, win, 1) };
    },
    /** a shared walker on the phone: which of their lines you catch (a hash of seed, walker and phone window), else null */
    phonePick: p => (p && p.shared && p.phoneOn && sh ? hash32(seed, DOMAIN.phone, p.shared, Math.floor(sh.tick() / WALK.PHONE_TICKS), 1) : null),
    get graph() { return graph; }, get schedule() { return sched; }, get ready() { return !!sched; },
    stats: () => ({ ...S, adopted: adopted.size, gone: gone.size, fp: graph ? graph.fp : 0 }),
  };
  return api;
}
