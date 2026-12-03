// How the people on the trains and at the stations are drawn (2026-11-07): the nearest few have a real MakeHuman rig (src/people.js Human: faces, hands, clothes, a phone), everyone else in reach is one instance in the GPU
// crowd's draw (src/crowd: no rig, no new draw), and nobody further than that is drawn at all. Who has a rig is this screen's business (the nearest to its camera); where they are and what they're doing isn't: it comes from
// src/rail/passengers.js and src/rail/stationflow.js, the same on every screen. The rigs count against the rig budget (src/population.js, owner 'rail_people', ambient, let go first), come from the crowd's pool of spares and go
// back to it, and every Human is disposed.
//   const D = createPeopleDraw({ scene, Human, population, phone, lite })
//   D.begin(); D.add(id, x, y, z, h, look, clip, phase, clipB, phaseB, wB, speed, pose, act, hitAt, side); D.end(api, dt, cam)    api: the crowd (null: rigs only)
//   D.strike(id)   they've been hit: a flinch on their rig, if it has one
//   D.rigCount(), D.stats, D.dispose()
export const PEOPLE_DRAW = Object.freeze({
  rigs: { lite: 3, phone: 6, desktop: 14 },     // bodies on rigs at once (README section 6: 6 near on a phone, lite 3; desktop 10 + a car's nearest)
  rigR: { lite: 7, phone: 10, desktop: 24 },    // m from the camera a rig is worth having
  cap: { lite: 16, phone: 28, desktop: 72 },    // people drawn at all
  farAt: { lite: 16, phone: 20, desktop: 45 },  // m: the crowd's far mesh from here (the mid mesh is ~6.5k triangles a person)
  build: { lite: 0.7, phone: 0.4, desktop: 0.1 },   // s between two new rigs (a spare from the pool costs a dress; a new one a few ms)
  retarget: 0.4,                                // s between looking who should have the rigs
  faceOff: 0.3,                                 // m from the camera nobody is drawn (first person, in someone's head)
  step: 0.25, stepR: 0.7,                       // m to the side at most, m away: someone walking steps round someone else
});
const ACT = Object.freeze({ none: 0, phone: 1, look: 2, chat: 3, hold: 4 });
import { CRACK_NOW, CRACK_LOCAL, CRACK_PLACE, PAX_REACT, ACT_CRACK } from './crackhead.js';
export { ACT };
const hash = (a, b) => { let h = Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663); h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
/** what a person is at, now: a pure function of who they are and the clock, so a rig handed to someone carries on what they were doing */
export function actOf(id, t, sitting, standingOnTrain, canChat) {
  const idn = (id % 2147483647) | 0, P = 11 + hash(idn, 1) * 9, n = Math.floor((t + hash(idn, 2) * P) / P), v = hash(idn, n + 3);
  if (standingOnTrain) return v < 0.55 ? ACT.hold : v < 0.85 ? ACT.phone : ACT.look;
  if (canChat && v < 0.6) return ACT.chat;
  if (sitting) return v < 0.38 ? ACT.phone : v < 0.62 ? ACT.look : ACT.none;
  return v < 0.42 ? ACT.phone : v < 0.6 ? ACT.look : ACT.none;
}
export function createPeopleDraw({ scene = null, Human = null, population = null, phone = false, lite = false, THREE = null, now = () => 0 } = {}) {
  const tier = lite ? 'lite' : phone ? 'phone' : 'desktop';
  const RIGS = PEOPLE_DRAW.rigs[tier], RIGR = PEOPLE_DRAW.rigR[tier], CAP = PEOPLE_DRAW.cap[tier], FAR = PEOPLE_DRAW.farAt[tier], BUILD = PEOPLE_DRAW.build[tier];
  const PRIO = population?.PRIO || { ambient: 1 };
  const MAXN = CAP * 3;
  const ids = new Float64Array(MAXN), X = new Float32Array(MAXN), Y = new Float32Array(MAXN), Z = new Float32Array(MAXN), H = new Float32Array(MAXN), PH = new Float32Array(MAXN), PHB = new Float32Array(MAXN), WB = new Float32Array(MAXN), SP = new Float32Array(MAXN), SCORE = new Float32Array(MAXN), HITAT = new Float32Array(MAXN), SIDE = new Float32Array(MAXN);
  const ACTS = new Uint8Array(MAXN), LOOK = new Array(MAXN).fill(null), CLIP = new Array(MAXN).fill(''), CLIPB = new Array(MAXN).fill(null), POSE = new Array(MAXN).fill('walk');
  const order = new Int32Array(MAXN), PX = new Float32Array(MAXN), PZ = new Float32Array(MAXN);
  let n = 0, frame = 0, retargetT = 0, buildT = 0, disposed = false;
  const slots = new Map();            // id -> { h, seen, act, nextGesture }
  const struck = new Map();
  const stats = { people: 0, rigs: 0, crowd: 0, built: 0, freed: 0, held: 0 };
  let group = null;
  const ensureGroup = () => { if (!group && scene && THREE) { group = new THREE.Group(); group.name = 'rail_people'; scene.add(group); } return group; };
  population?.register?.('rail_people', {
    count: () => slots.size,
    entries: () => { const out = []; for (const [id, s] of slots) out.push({ d: s.d ?? 99, prio: PRIO.ambient, release: () => { release(id, s); return true; } }); return out; },
  });
  function begin() { n = 0; frame++; }
  function add(id, x, y, z, h, look, clip, phase, clipB, phaseB, wB, speed, pose, act, hitAt, side) {
    if (n >= MAXN) return;
    const i = n++;
    ids[i] = id; X[i] = x; Y[i] = y; Z[i] = z; H[i] = h; LOOK[i] = look; CLIP[i] = clip; PH[i] = phase; CLIPB[i] = clipB; PHB[i] = phaseB || 0; WB[i] = wB || 0; SP[i] = speed || 0; POSE[i] = pose || 'walk'; ACTS[i] = act || 0; HITAT[i] = hitAt || 0; SIDE[i] = side || 0;
  }
  function release(id, s) {
    slots.delete(id);
    const h = s.h; if (!h) return;
    try {
      h.lookYaw = 0; h.lookPitch = 0;
      if (h.phoneOn || h.phoneW > 0) { h.phoneOn = false; h.phoneW = 0; h.prop?.('phone', false); if (h._armSave?.on) h._armRestore?.(); h.phoneMode = 'ear'; }
      const api = apiNow;
      if (api?.pool && h.toCrowd) h.toCrowd(api.pool);
    } catch (err) { console.warn('[rail] person back to the crowd', err); }
    group?.remove(h.root); h.dispose?.();
    stats.freed++;
  }
  function makeRig(i, api) {
    if (!Human) return null;
    const look = LOOK[i];
    let h;
    try {
      if (api?.pool) {
        h = new Human(look, look.height, false, { crowd: true });
        if (h.crowd) { h.crowd.clip = CLIP[i]; h.crowd.phase = PH[i]; h._pose = POSE[i]; h._speed = SP[i]; }
        if (!h.fromCrowd(api.pool, true)) { h.dispose?.(); return null; }
      } else h = new Human(look, look.height, false);
    } catch (err) { console.warn('[rail] a person', err); return null; }
    ensureGroup()?.add(h.root);
    if (h.blob) h.blob.visible = false;      // (the crowd's instanced blobs: one draw)
    h.setPos?.(X[i], Y[i], Z[i], H[i]);
    stats.built++;
    return h;
  }
  /** the rig's little life: the phone, a glance, a word with a mate, a hand on the rail */
  /** the train's crackhead (src/rail/crackhead.js): twitching, a hand on a pole when the train brakes, his bit when he stops (the
   *  same moment on every screen: its start is his slot's), staring at you when you're close */
  function crackLife(s, i, h, t, cam) {
    const info = CRACK_NOW.get(ids[i]);
    // (2026-11-09, the owner: "lips syncing not working ... not moving his head fast and looking around like a true crackhead ... his hand
    //  is inside his body". The Twitch clip bowed his head - the mouth on his face seen edge-on, in his stubble - and held his left forearm
    //  across his chest, through it on his thin body. Upright idle now; the twitchiness is his head's: darting looks, fast)
    // (2026-11-09, later: the crackheads' idles fixed and two more - Twitch, Spooked, Fidget - switched every few seconds, the same on every
    //  screen; upright only while he's in your face talking, so you see his lips)
    const near = Math.hypot(cam.x - X[i], cam.z - Z[i]) < 3 && CRACK_PLACE.plan === 'you';
    h.twitch = near ? 0 : 1; h.twitchClip = CRACK_IDLES[Math.floor(hash(((ids[i] % 2147483647) | 0) + 3, Math.floor(t / 7)) * CRACK_IDLES.length)]; h.lookRate = 16;
    h.mouthOpen = 2.2; h.mouthW = 0.026; h.mouthAt = MOUTH_AT;   // (he talks big: src/agentlink.js animateTalkers; a little in front of the lips, clear of his stubble)
    if (h.__mouth && h.__mouth.position.z !== MOUTH_AT.z) { h.__mouth.position.set(MOUTH_AT.x, MOUTH_AT.y, MOUTH_AT.z); h.__mouth.scale.x = h.mouthW; }   // (a rig someone else talked through first)
    if (!info) return;
    if (info.hold !== !!s.crackHold) { s.crackHold = info.hold; try { h.holdOn?.(info.hold); } catch { /* */ } }
    if (info.bit && s.crackBitAt !== info.bitAt && t >= info.bitAt && t < info.bitAt + 2.5) { s.crackBitAt = info.bitAt; try { h.gesture?.(info.bit); } catch { /* */ } }
    // (his go at you: the gesture with each step - this screen's own, src/rail/index.js crackBit)
    const lo = CRACK_LOCAL.get(ids[i]);
    if (lo && lo.bit && s.crackLocAt !== lo.at && t >= lo.at - 0.1 && t < lo.at + 2.5) { s.crackLocAt = lo.at; try { h.gesture?.(lo.bit); } catch { /* */ } }
    // (his head: never still. You within 4 m - on you, with a quick dart away now and then; else darting about the car, a new look every
    //  ~0.3-0.8 s, the odd jerk up or down. The windows are the clock's, the same rhythm on every screen)
    const dx = cam.x - X[i], dz = cam.z - Z[i], d = Math.hypot(dx, dz), sid = (ids[i] % 2147483647) | 0;
    const w = Math.floor(t * 2.2), r1 = hash(sid, w), r2 = hash(sid + 7, w), jerk = (hash(sid + 13, Math.floor(t * 5)) - 0.5) * 0.18;
    if (d < 4 && d > 0.3 && r1 > 0.22) { let a = Math.atan2(dx, dz) - H[i]; a = Math.atan2(Math.sin(a), Math.cos(a)); h.lookYaw = Math.max(-1.1, Math.min(1.1, a + jerk)); h.lookPitch = -0.08 + jerk * 0.5; }
    else { h.lookYaw = (r1 - 0.5) * 2.2 + jerk; h.lookPitch = (r2 - 0.55) * 0.5; }
  }
  // (his lip line on the head bone, 2026-11-09: the lips are painted on the skin - the lip-red vertices of the body mesh (Blender) give the
  //  height, 1.35 cm above the head bone; a ray at his face in the game (the skinned mesh as drawn) gives the depth, his lips at 10.9 cm in
  //  front of it; the mouth 2 mm proud of them. It had sat below and in front ("the hole opening is before the lips"), then inside his face)
  const MOUTH_AT = { x: 0, y: 0.0135, z: 0.111 };
  const CRACK_IDLES = ['Twitch', 'Spooked', 'Fidget'];
  function life(s, i, dt, t) {
    const h = s.h; if (!h || !h._glb || h.heldPhone) return;
    if (ACTS[i] === ACT_CRACK) { crackLife(s, i, h, t, lastCam); return; }
    if (h.mouthOpen) { h.mouthOpen = 0; h.lookRate = 0; h.mouthAt = null; h.mouthW = 0; h.twitch = 0; h.twitchClip = null; }   // (a rig he had, handed on: an everyday mouth and head)
    const moving = SP[i] > 0.2, sitting = POSE[i] === 'sit';
    const onTrainStanding = ACTS[i] === 9, canChat = ACTS[i] === 3;
    const a = moving ? ACT.none : ACTS[i] === 5 ? ACT.look : actOf(ids[i], t, sitting, onTrainStanding, canChat);   // (5: their train's coming, src/rail/stationflow.js)
    if (a !== s.act) {
      if (a === ACT.phone) h.phoneRead?.(true);
      else if (a === ACT.hold) h.holdOn?.(true);
      else if (h.phoneOn) { h.phoneOn = false; h.phoneMode = h.phoneMode || 'ear'; }
      s.act = a; s.gestureT = 1 + (ids[i] % 7);
    }
    let yaw = 0, pitch = 0;
    if (a === ACT.phone) pitch = 0.42;
    else if (a === ACT.look) yaw = SIDE[i] ? SIDE[i] * 1.0 : (hash((ids[i] % 2147483647) | 0, Math.floor(t / 6)) - 0.5) * 1.5;
    else if (a === ACT.chat) { yaw = SIDE[i] ? SIDE[i] * 0.85 : 0; s.gestureT -= dt; if (s.gestureT <= 0) { s.gestureT = 3 + hash((ids[i] % 2147483647) | 0, Math.floor(t)) * 5; try { h.gesture?.(hash((ids[i] % 2147483647) | 0, Math.floor(t) + 9) < 0.7 ? 'nod' : 'shrug'); } catch { /* */ } } }
    // (the train's crackhead at them: a shake of the head, a wave off, arms folded - then the head turned away from him a while: src/rail/index.js crackTarget)
    const rx = PAX_REACT.size ? PAX_REACT.get(ids[i]) : undefined;
    if (rx && t >= rx.at && t < rx.at + 6) { yaw = rx.away; pitch = 0.08; if (s.rxAt !== rx.at) { s.rxAt = rx.at; try { h.gesture?.(rx.bit); } catch { /* */ } } }
    h.lookYaw = yaw; h.lookPitch = pitch;
  }
  let apiNow = null, lastX = 0, lastY = 0, lastZ = 0, touchX = NaN, touchY = 0, touchZ = 0;
  const lastCam = { x: 0, z: 0 };
  function end(api, dt, cam) {
    apiNow = api;
    if (disposed) return;
    lastX = cam.x; lastY = cam.y ?? 1.6; lastZ = cam.z; lastCam.x = cam.x; lastCam.z = cam.z;
    const cx = cam.x, cz = cam.z, cy = cam.y ?? 1.6, fx = cam.fx ?? 0, fz = cam.fz ?? 0;
    for (let i = 0; i < n; i++) {
      const dx = X[i] - cx, dz = Z[i] - cz, d = Math.hypot(dx, dz), vert = Math.abs(Y[i] + 1 - cy);
      const behind = d > 3 && dx * fx + dz * fz < -0.2 * d;
      SCORE[i] = (d + vert * 2) * (behind ? 3 : 1) * (slots.has(ids[i]) ? 0.75 : 1) * (ACTS[i] === ACT_CRACK ? 0.5 : 1);   // (the train's crackhead: first to a rig)   // (who has a rig keeps it through a near tie: a swap costs a dress)
      order[i] = i;
    }
    // nearest first (few enough for a plain insertion sort; no allocation)
    for (let a = 1; a < n; a++) { const v = order[a], sv = SCORE[v]; let b = a - 1; while (b >= 0 && SCORE[order[b]] > sv) { order[b + 1] = order[b]; b--; } order[b + 1] = v; }
    // (someone walking who has come up against someone else steps round them: a little, each screen seeing those it draws. Who's where is the clock's, this is only the last few centimetres. Sideways to the way they're walking, to the side the other isn't on, which holds steady as they pass, and eased in and out with the distance: pushed straight apart, they flicked round each other at 14 m/s as they crossed (the two-client check's tracks).
    //  Worked out from where they all are, then applied: the answer doesn't depend on the order, so nobody jumps when two swap places in it)
    const NS = Math.min(n, MAXN);
    for (let a = 0; a < NS; a++) { PX[a] = 0; PZ[a] = 0; }
    for (let i = 0; i < NS; i++) {
      if (SP[i] < 0.2) continue;
      const fx = Math.sin(H[i]), fz = Math.cos(H[i]);
      for (let j = 0; j < NS; j++) {
        if (i === j) continue;
        const ex = X[j] - X[i], ez = Z[j] - Z[i], e2 = ex * ex + ez * ez;
        if (e2 >= PEOPLE_DRAW.stepR * PEOPLE_DRAW.stepR || Math.abs(Y[i] - Y[j]) > 1) continue;
        // (going the same way they're close for a long time and it can be more, there's no hurry in it; meeting head on it's over in a moment and it has to be gentle. One straight behind the other: each to their own side, the same for as long as they're at it)
        const same = SP[j] > 0.2 ? Math.max(0, fx * Math.sin(H[j]) + fz * Math.cos(H[j])) : 0;
        const u = 1 - Math.sqrt(e2) / PEOPLE_DRAW.stepR, k = PEOPLE_DRAW.step * (1 + 1.5 * same) * u * u * (3 - 2 * u) * (SP[j] > 0.2 ? 0.5 : 1);
        const side = Math.max(-1, Math.min(1, -(fz * ex - fx * ez) / 0.12 + (ids[i] < ids[j] ? 0.6 : -0.6) * same));   // (their left is (fz, -fx): the other on it, they go right; straight ahead of them, neither way yet: a sign would flip as the two lines cross)
        PX[i] += fz * side * k; PZ[i] -= fx * side * k;
      }
    }
    for (let a = 0; a < NS; a++) { X[a] += PX[a]; Z[a] += PZ[a]; }
    // who should have the rigs: the nearest within reach; who has one keeps it till a good way past that
    retargetT -= dt; buildT -= dt;
    if (retargetT <= 0) {
      retargetT = PEOPLE_DRAW.retarget;
      let want = 0;
      for (let q = 0; q < n && want < RIGS; q++) {
        const i = order[q], id = ids[i], s = slots.get(id);
        if (SCORE[i] > RIGR) break;
        want++;
        if (s) s.keep = frame;
        else if (slots.size < RIGS && buildT <= 0 && Human) {
          if (!api?.pool?.size && population?.allow && !population.allow('rail_people', PRIO.ambient)) { stats.held++; continue; }
          const h = makeRig(i, api);
          if (h) { slots.set(id, { h, keep: frame, seen: frame, act: -1, gestureT: 2, d: SCORE[i] }); buildT = BUILD; }
        }
      }
      for (const [id, s] of slots) if (s.keep !== frame) release(id, s);
    }
    // draw
    let shown = 0, rigs = 0;
    for (let q = 0; q < n; q++) {
      const i = order[q], id = ids[i], s = slots.get(id);
      if (s && s.h) {
        s.seen = frame; s.d = SCORE[i]; rigs++;
        const h = s.h;
        h.setPos?.(X[i], Y[i], Z[i], H[i]);
        if (struck.has(id)) { struck.delete(id); try { h.move?.('HitBody', { speed: 1.1, mask: 'upper' }); } catch { /* */ } }
        life(s, i, dt, now());
        // (you walked into them: their shoulders give)
        s.bumpT = (s.bumpT || 0) - dt;
        if (s.bumpT <= 0 && SP[i] < 3 && touchX === touchX) { const ex = X[i] - touchX, ez = Z[i] - touchZ, e = Math.hypot(ex, ez); if (e < 0.62 && e > 0.01 && Math.abs(Y[i] - touchY) < 1.2) { try { h.bump?.(ex / e, ez / e, 0.35); } catch { /* */ } s.bumpT = 1.2; } }
        h.update?.(dt, SP[i], POSE[i]);
        if (api?.renderer) api.renderer.blob(X[i], Y[i] + 0.02, Z[i]);
        continue;
      }
      if (!api || shown >= CAP) continue;
      const dx = X[i] - cx, dz = Z[i] - cz, d = Math.hypot(dx, dz);
      if (d < PEOPLE_DRAW.faceOff) continue;
      api.person(d < FAR ? 0 : 1, X[i], Y[i], Z[i], H[i], LOOK[i], CLIP[i], PH[i], CLIPB[i], PHB[i], WB[i]);
      if (POSE[i] !== 'sit' && api.renderer) api.renderer.blob(X[i], Y[i] + 0.02, Z[i]);
      shown++;
    }
    // (a rig whose person has gone: on the train out of your view, off the map)
    for (const [id, s] of slots) if (s.seen !== frame) release(id, s);
    stats.people = n; stats.rigs = rigs; stats.crowd = shown;
  }
  return {
    begin, add, end,
    /** where you are on foot, to be walked into (NaN: not) */
    touch(x, y, z) { touchX = x; touchY = y; touchZ = z; },
    strike(id) { struck.set(id, 1); if (struck.size > 16) struck.delete(struck.keys().next().value); },
    /** (the online check, src/dev/netdump.js) everyone in reach last frame and where, and whether this screen drew them (the nearest to its camera, in front of it first): fn(id, x, z, y, drawn) */
    /** the Human drawn for person id now, or null (crowd-drawn, or not drawn): the train's crackhead talks through it - src/agentlink.js animateTalkers moves its mouth with the voice */
    rigOf: id => slots.get(id)?.h || null,
    eachDrawn(fn) { let shown = 0; for (let q = 0; q < n; q++) { const i = order[q], r = !!slots.get(ids[i])?.h; fn(ids[i], X[i], Z[i], Y[i], r || shown < CAP); if (!r) shown++; } },
    /** what was drawn last frame, nearest first (src/rail/peoplesound.js): fn(i, d, x, z, speed) */
    eachNear(r, fn) { for (let q = 0; q < n; q++) { const i = order[q], d = Math.hypot(X[i] - lastX, Z[i] - lastZ); if (d <= r && Math.abs(Y[i] + 1 - lastY) < 4) fn(i, d, X[i], Z[i], SP[i]); } },
    /** the rigs drawn last frame: fn(h, d, x, z) */
    eachRig(r, fn) { for (let q = 0; q < n; q++) { const i = order[q], s = slots.get(ids[i]); if (!s?.h) continue; const d = Math.hypot(X[i] - lastX, Z[i] - lastZ); if (d <= r) fn(s.h, d, X[i], Z[i]); } },
    rigCount: () => slots.size, stats,
    roots: () => (group ? [group] : []),
    dispose() {
      if (disposed) return; disposed = true;
      for (const [id, s] of slots) release(id, s);
      population?.unregister?.('rail_people');
      if (group) { scene?.remove(group); group = null; }
      LOOK.fill(null);
    },
  };
}
