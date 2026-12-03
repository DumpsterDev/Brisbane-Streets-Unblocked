// Street moments: the little things that happen in Brisbane while you walk about.
//   ibis    a bin chicken walks up to someone eating lunch on a bench, has a peck about, then nicks the sandwich and
//           flies off with it; they have a go at it and someone nearby laughs
//   magpie  spring (August to October, Brisbane's real calendar): a magpie swoops someone walking, two or three passes,
//           clacking; they flinch and yell
//   hat     a gust takes someone's hat; it tumbles off down the footpath and they run after it, then put it back on
// Each beat picks a person near the player and in view, plays out in a few seconds and is gone. What people say comes
// from data/reactions.json moment_* banks, pre-recorded in the 'moments' voices, so only people with one of those
// voices are picked (a moment never renders a voice live). One moment every couple of minutes at most.
// Debug / demo: __game.npc.demo.ibis() / .magpie() / .hat() force the nearest one.
import * as THREE from '../vendor/three/three.module.js';
import { PRIO } from './speech.js';
import { looseHat, hatOff } from './clothes.js';

export const MOMENTS = {
  check: [20, 40],          // seconds between looks for a moment
  gap: [100, 200],          // seconds after one before the next
  near: [8, 32],            // how far from the player the person is (m)
  view: 0.3,                // in front of the camera (cos of the angle off its forward)
  magpieMonths: [8, 9, 10],
};
const BRISBANE_MONTH = () => new Date(Date.now() + 10 * 3600e3).getUTCMonth() + 1;      // (Queensland: UTC+10 all year)

// ------------------------------------------------------------------ birds (simple shapes, like the missions' ones)
const G = {}, M = {};
function geo(k, make) { return G[k] || (G[k] = make()); }
function mat(c) { return M[c] || (M[c] = new THREE.MeshStandardMaterial({ color: c, roughness: 0.75 })); }
function part(parent, g, color, sx, sy, sz, x, y, z, rx = 0) {
  const m = new THREE.Mesh(g, mat(color)); m.scale.set(sx, sy, sz); m.position.set(x, y, z); m.rotation.x = rx; m.castShadow = true;
  parent.add(m); return m;
}
const SPH = () => geo('sph', () => new THREE.SphereGeometry(0.5, 12, 8)), BOX = () => geo('box', () => new THREE.BoxGeometry(1, 1, 1));

/** a bin chicken: white body, black bald head and long curved bill, black legs. pose: peck | walk | fly */
export function makeIbis() {
  const g = new THREE.Group(), neck = new THREE.Group(), beak = new THREE.Group(), legs = [], wings = [];
  part(g, SPH(), 0xf2f0ea, 0.34, 0.3, 0.55, 0, 0.55, 0);
  part(g, SPH(), 0x151515, 0.2, 0.12, 0.25, 0, 0.55, -0.3);
  neck.position.set(0, 0.62, 0.2); g.add(neck);
  part(neck, BOX(), 0x151515, 0.06, 0.32, 0.06, 0, 0.15, 0);
  part(neck, SPH(), 0x151515, 0.1, 0.1, 0.13, 0, 0.32, 0);
  beak.position.set(0, 0.32, 0.05); neck.add(beak);
  for (let k = 0; k < 3; k++) part(beak, BOX(), 0x151515, 0.03, 0.03, 0.12, 0, -k * 0.04, 0.06 + k * 0.1, k * 0.3);
  for (const s of [-1, 1]) {
    const l = new THREE.Group(); l.position.set(s * 0.08, 0.4, 0); g.add(l);
    part(l, BOX(), 0x3a3a3a, 0.03, 0.4, 0.03, 0, -0.2, 0); legs.push(l);
    const w = new THREE.Group(); w.position.set(s * 0.14, 0.62, 0); g.add(w);
    part(w, BOX(), 0xf2f0ea, 0.55, 0.03, 0.3, s * 0.27, 0, 0); part(w, BOX(), 0x151515, 0.12, 0.031, 0.3, s * 0.5, 0.001, 0);
    w.visible = false; wings.push({ w, s });
  }
  const loot = part(beak, BOX(), 0xe2c48a, 0.1, 0.045, 0.11, 0, -0.1, 0.27);           // the sandwich, once it has it
  loot.visible = false;
  g.scale.setScalar(0.85);
  const st = { pose: 'peck', t: Math.random() * 5 };
  return {
    obj: g, loot,
    set pose(p) { st.pose = p; }, get pose() { return st.pose; },
    update(dt) {
      st.t += dt;
      const fly = st.pose === 'fly', walk = st.pose === 'walk';
      for (const { w, s } of wings) { w.visible = fly; w.rotation.z = s * Math.sin(st.t * 16) * 0.8; }
      legs.forEach((l, i) => { l.rotation.x = walk ? Math.sin(st.t * 9 + i * Math.PI) * 0.45 : fly ? 0.9 : 0; });
      neck.rotation.x = st.pose === 'peck' ? 0.9 + Math.sin(st.t * 7) * 0.45 : walk ? 0.2 + Math.sin(st.t * 9) * 0.1 : fly ? -0.3 : 0.2;
    },
  };
}
/** a magpie: black and white, wings out in flight */
export function makeMagpie() {
  const g = new THREE.Group(), body = new THREE.Group(), wings = []; g.add(body);
  part(body, SPH(), 0x111111, 0.22, 0.2, 0.42, 0, 0, 0);
  part(body, SPH(), 0xf2f2f2, 0.17, 0.08, 0.22, 0, 0.08, -0.06);
  part(body, SPH(), 0x111111, 0.15, 0.15, 0.16, 0, 0.08, 0.23);
  part(body, SPH(), 0xf2f2f2, 0.12, 0.1, 0.1, 0, 0.1, 0.17);
  part(body, BOX(), 0xb8b8b0, 0.04, 0.04, 0.12, 0, 0.07, 0.34);
  part(body, BOX(), 0x111111, 0.14, 0.03, 0.26, 0, 0, -0.32);
  for (const s of [-1, 1]) {
    const w = new THREE.Group(); w.position.set(s * 0.1, 0.05, 0.02); body.add(w);
    part(w, BOX(), 0x111111, 0.5, 0.025, 0.22, s * 0.25, 0, 0); part(w, BOX(), 0xf2f2f2, 0.14, 0.027, 0.1, s * 0.08, 0.002, 0.03);
    wings.push({ w, s });
  }
  g.scale.setScalar(0.9);
  let t = Math.random() * 3;
  return { obj: g, body, update(dt, dive) { t += dt; for (const { w, s } of wings) w.rotation.z = dive ? s * -0.6 : s * Math.sin(t * 22) * 0.9; body.rotation.x = dive ? 0.45 : -0.1; } };
}

// ------------------------------------------------------------------ the moments
export function createMoments({ scene, camera = null, player, peds, locals = null, Reactions, groundY = () => 0, walkable = () => true,
  audio = null, held = () => false, quiet = () => false, month = BRISBANE_MONTH, rng = Math.random,
  skip = [] } = {}) {      // (skip: kinds another module plays now - src/wildlife/* does the ibis and the magpie)
  const rr = ([a, b]) => a + rng() * (b - a);
  let checkT = rr(MOMENTS.check), cur = null;
  const log = [];
  const D = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const voices = () => Reactions?.voices?.moments || [];
  const voiceOf = o => Reactions?.voiceOf?.(o) || null;
  const canSpeak = o => voices().includes(voiceOf(o));
  const inView = o => {
    if (!camera) return true;
    const f = camera.getWorldDirection(_v), dx = o.x - camera.position.x, dz = o.z - camera.position.z, d = Math.hypot(dx, dz) || 1;
    return (f.x * dx + f.z * dz) / (Math.hypot(f.x, f.z) || 1) / d > MOMENTS.view;
  };
  const okDist = (o, force) => { const d = D(o, player); return force ? d < 60 : d >= MOMENTS.near[0] && d <= MOMENTS.near[1]; };
  const free = p => p?.h && !p.shared && !(p.down > 0) && !p.ctrl && !p.explicit && !held(p);   // (p.shared: online, a walker of the shared world - not this screen's to stage a moment with)
  const nearest = list => list.sort((a, b) => D(a, player) - D(b, player))[0] || null;
  function say(o, bank, opts = {}) {
    return Reactions?.say?.(bank, { voice: voiceOf(o), follow: () => ({ x: o.x, z: o.z }), speaker: o.h, key: 'moment:' + bank, prio: PRIO.chatter,
      name: opts.name || 'Passer-by', delay: opts.delay }) || null;
  }
  function note(...a) { log.push([+(performance.now() / 1000).toFixed(1), ...a]); if (log.length > 40) log.shift(); }

  // ---------------------------------------------------------------- ibis: the sandwich off the bench
  function ibisFor(force) {
    const sitters = (locals?.list || []).filter(o => o.pose === 'sit' && o.h && !o.ctrl && okDist(o, force) && (force || inView(o)) && canSpeak(o));
    return nearest(sitters);
  }
  function startIbis(o) {
    const hd = o.h.root.rotation.y, fx = Math.sin(hd), fz = Math.cos(hd), sx = Math.cos(hd), sz = -Math.sin(hd);
    const side = rng() < 0.5 ? -1 : 1;
    const to = { x: o.x + fx * 0.8, z: o.z + fz * 0.8 };
    let from = { x: o.x + fx * 6 + sx * side * 3, z: o.z + fz * 6 + sz * side * 3 };
    if (!walkable(from.x, from.z)) from = { x: o.x + fx * 4, z: o.z + fz * 4 };
    const bird = makeIbis();
    bird.obj.position.set(from.x, groundY(from.x, from.z), from.z);
    scene.add(bird.obj);
    o.h.prop?.('sandwich', true);
    note('ibis', o.h?.look?.archetype);
    return { kind: 'ibis', o, bird, from, to, t: 0, phase: 'walk', fly: null };
  }
  function stepIbis(m, dt) {
    const b = m.bird, P = b.obj.position;
    m.t += dt; b.update(dt);
    if (m.phase === 'walk') {
      b.pose = 'walk';
      const dx = m.to.x - P.x, dz = m.to.z - P.z, d = Math.hypot(dx, dz);
      b.obj.rotation.y = Math.atan2(dx, dz);
      if (d < 0.12 || m.t > 14) { m.phase = 'eye'; m.t = 0; }
      else { const s = Math.min(d, 0.95 * dt); P.x += dx / d * s; P.z += dz / d * s; P.y = groundY(P.x, P.z); }
    } else if (m.phase === 'eye') {                         // a peck about at their feet, eyeing it off
      b.pose = 'peck';
      if (m.t > 1.6) {                                      // and it's gone
        m.phase = 'away'; m.t = 0;
        m.o.h.prop?.('sandwich', false); b.loot.visible = true;
        audio?.play?.('ibis', { x: P.x, z: P.z });
        m.o.h.gesture?.('fist_shake');
        m.said = say(m.o, 'moment_ibis', { name: 'Bench' });
        const by = nearest(peds.list.filter(p => free(p) && D(p, m.o) < 16 && canSpeak(p)));
        if (by) { by.h.gesture?.('laugh'); m.laugh = say(by, 'moment_ibis_laugh', { delay: 1.6 }); }
        const hd = Math.atan2(P.x - m.o.x, P.z - m.o.z) + (rng() - 0.5) * 1.2;
        m.fly = { vx: Math.sin(hd) * 6, vz: Math.cos(hd) * 6 };
        b.obj.rotation.y = hd;
      }
    } else {                                                // off over the road with it
      b.pose = 'fly';
      P.x += m.fly.vx * dt; P.z += m.fly.vz * dt; P.y += Math.min(2.6, 0.6 + m.t * 1.4) * dt;
      if (m.t > 5) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- magpie: spring, someone walking
  function walkerFor(force, extra = () => true) {
    return nearest(peds.list.filter(p => free(p) && p.mode !== 'sit' && okDist(p, force) && (force || inView(p)) && canSpeak(p) && extra(p)));
  }
  function startMagpie(p) {
    const bird = makeMagpie(), hd = p.h.root.rotation.y;
    const perch = { x: p.x - Math.sin(hd) * 9, y: groundY(p.x, p.z) + 7, z: p.z - Math.cos(hd) * 9 };
    bird.obj.position.set(perch.x, perch.y, perch.z);
    scene.add(bird.obj);
    note('magpie', p.h?.look?.archetype);
    return { kind: 'magpie', p, bird, t: 0, pass: 0, passes: 2 + (rng() < 0.5 ? 1 : 0), seg: null };
  }
  function stepMagpie(m, dt) {
    const b = m.bird, P = b.obj.position, p = m.p;
    m.t += dt;
    if (!m.seg) {                                           // the next pass: from where it is, through their head, up and on
      if (m.pass >= m.passes) {
        m.seg = { a: P.clone(), c: P.clone().add(new THREE.Vector3(0, 6, 0)), e: P.clone().add(new THREE.Vector3((rng() - 0.5) * 30, 12, (rng() - 0.5) * 30)), t: 0, dur: 2.4, last: true };
      } else {
        const head = new THREE.Vector3(p.x, groundY(p.x, p.z) + 1.95, p.z), hd = p.h.root.rotation.y;
        const out = head.clone().add(new THREE.Vector3(Math.sin(hd) * 6 + (rng() - 0.5) * 4, 4.5, Math.cos(hd) * 6 + (rng() - 0.5) * 4));
        m.seg = { a: P.clone(), c: head, e: out, t: 0, dur: 1.5, hit: false };
      }
    }
    const s = m.seg; s.t += dt;
    const u = Math.min(1, s.t / s.dur), w = 1 - u;
    const prev = P.clone();
    P.set(w * w * s.a.x + 2 * w * u * s.c.x + u * u * s.e.x, w * w * s.a.y + 2 * w * u * s.c.y + u * u * s.e.y, w * w * s.a.z + 2 * w * u * s.c.z + u * u * s.e.z);
    const v = P.clone().sub(prev);
    if (v.lengthSq() > 1e-8) b.obj.rotation.y = Math.atan2(v.x, v.z);
    b.update(dt, !s.last && u < 0.5);
    if (!s.last && !s.hit && u > 0.45) {                    // over their head: the clack, the flinch, the yell
      s.hit = true;
      audio?.play?.('clack', { x: p.x, z: p.z }); audio?.play?.('magpie', { x: P.x, z: P.z });
      if (free(p) || p === m.p) { p.h.move?.(m.pass === 0 ? 'HitHead' : 'Slip', { mask: 'upper' }); if (m.pass > 0) p.h.gesture?.('hands_up'); }
      if (m.pass === 0) m.said = say(p, 'moment_magpie', { name: 'Passer-by' });
    }
    if (u >= 1) { m.pass++; m.seg = null; if (s.last) return true; }
    return m.t > 14;
  }

  // ---------------------------------------------------------------- hat: the wind takes it
  function hatFor(force) {
    return walkerFor(force, p => p.h?.look?.hat != null && p.h?.glb && p.mode === 'roam');
  }
  function startHat(p) {
    const hat = looseHat(p.h.look);
    if (!hat) return null;
    const head = p.h.glb.root.getObjectByName('head');
    const at = head ? head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(p.x, groundY(p.x, p.z) + 1.7, p.z);
    hat.position.set(at.x, at.y + 0.12, at.z);
    scene.add(hat);
    hatOff(p.h.glb, true);
    // the gust: across their way, a little behind them
    const hd = p.h.root.rotation.y + (rng() < 0.5 ? 1 : -1) * (Math.PI / 2 + (rng() - 0.5) * 0.9);
    audio?.play?.('whoosh', { x: p.x, z: p.z });
    p.ctrl = true;                                         // (src/osm/peds.js leaves them to us until it's back on)
    note('hat', p.h.look.hatType);
    return { kind: 'hat', p, hat, t: 0, phase: 'blown', vx: Math.sin(hd) * 3.4, vz: Math.cos(hd) * 3.4, vy: 2.4, spin: (rng() - 0.5) * 14, said: say(p, 'moment_hat') };
  }
  function stepHat(m, dt) {
    const p = m.p, H = m.hat.position;
    m.t += dt;
    // the hat: hops and tumbles along the ground until it settles (stops at anything it can't go onto)
    const gy = groundY(H.x, H.z);
    if (m.vx || m.vz || H.y > gy + 0.02) {
      const nx = H.x + m.vx * dt, nz = H.z + m.vz * dt;
      if (walkable(nx, nz)) { H.x = nx; H.z = nz; } else { m.vx *= -0.3; m.vz *= -0.3; }
      m.vy -= 9.8 * dt; H.y += m.vy * dt;
      const g2 = groundY(H.x, H.z);
      if (H.y <= g2) { H.y = g2; m.vy = Math.abs(m.vy) > 0.6 ? -m.vy * 0.4 : 0; m.vx *= 0.72; m.vz *= 0.72; }
      if (Math.hypot(m.vx, m.vz) < 0.25 && H.y <= g2 + 0.01) { m.vx = m.vz = 0; m.hat.rotation.set(0, m.hat.rotation.y, 0); }
      else { m.hat.rotation.x += m.spin * dt; m.hat.rotation.z += m.spin * 0.6 * dt; }
    }
    // them: a beat of disbelief, then after it at a run
    let speed = 0;
    if (m.t > 0.6 && m.phase === 'blown') m.phase = 'chase';
    if (m.phase === 'chase') {
      const dx = H.x - p.x, dz = H.z - p.z, d = Math.hypot(dx, dz);
      if (d < 0.55 && !m.vx && !m.vz) {                   // got it
        m.phase = 'back'; m.t2 = 0;
        scene.remove(m.hat); hatOff(p.h.glb, false);
        p.h.gesture?.('thumbs_up');
        m.got = say(p, 'moment_hat_got', { delay: 0.3 });
      } else {
        speed = Math.min(3.4, Math.max(1.2, d * 2));
        const s = Math.min(d, speed * dt), nx = p.x + dx / d * s, nz = p.z + dz / d * s;
        if (walkable(nx, nz)) { p.x = nx; p.z = nz; } else speed = 0;
        p.h.setPos(p.x, groundY(p.x, p.z), p.z, Math.atan2(dx, dz));
      }
    }
    if (m.phase === 'back') { m.t2 += dt; if (m.t2 > 1.4) return true; }
    p.h.root.visible = true;                              // (ours while we chase: main.js cullPeople hides them off-screen after)
    p.h.update(dt, speed, 'walk');
    return m.t > 20;
  }
  function endHat(m) {
    if (m.hat.parent) { scene.remove(m.hat); hatOff(m.p.h.glb, false); }
    m.p.ctrl = false;
    peds._snapToGraph?.(m.p);                             // (back onto the footpath network where they are now)
  }

  // ---------------------------------------------------------------- running them
  const START = { ibis: [ibisFor, startIbis], magpie: [walkerFor, startMagpie], hat: [hatFor, startHat] };
  function start(kind, force = false) {
    if (cur) finish();
    if (kind === 'magpie' && !force && !MOMENTS.magpieMonths.includes(month())) return null;
    const [find, begin] = START[kind] || [];
    const who = find?.(force);
    if (!who) return null;
    cur = begin(who);
    return cur ? { kind, who: who.h?.look?.archetype || '' } : null;
  }
  function finish() {
    if (!cur) return;
    if (cur.kind === 'ibis') { scene.remove(cur.bird.obj); cur.o.h.prop?.('sandwich', false); }
    if (cur.kind === 'magpie') scene.remove(cur.bird.obj);
    if (cur.kind === 'hat') endHat(cur);
    cur = null;
  }
  function update(dt) {
    if (cur) {
      const done = cur.kind === 'ibis' ? stepIbis(cur, dt) : cur.kind === 'magpie' ? stepMagpie(cur, dt) : stepHat(cur, dt);
      if (done) { finish(); checkT = rr(MOMENTS.gap); }
      return;
    }
    checkT -= dt;
    if (checkT > 0) return;
    checkT = rr(MOMENTS.check);
    if (quiet() || !Reactions?.ready) return;
    const kinds = ['ibis', 'hat', ...(MOMENTS.magpieMonths.includes(month()) ? ['magpie'] : [])].filter(k => !skip.includes(k));
    for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
    for (const k of kinds) if (start(k)) { checkT = 0; return; }
  }
  return {
    update, start, finish, log,
    get current() { return cur; },
    ibis: () => start('ibis', true), magpie: () => start('magpie', true), hat: () => start('hat', true),
  };
}
const _v = new THREE.Vector3();
