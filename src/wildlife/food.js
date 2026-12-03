// Your food and the bin chickens (2026-10-23, the owner: "when you pick up a pie or food they try to snatch it from
// you: a PICK button appears near food, the birds try to snatch it, and a GUARD button appears so when one attacks you
// cover the food and it misses, then they fly around and try again. Funny.").
//   food     where it is: a pie, chips, a snag, a sanga left on a bench or a public BBQ where the ibises hang about
//            (a few, near their colonies; one instanced mesh per kind, drawn only near you), back a while after you
//            take it; and food the game hands you (the kebab counter, the weekend sausage sizzle: give(kind))
//   carry    E picks it up (phones: the PICK UP button); it's in your hand (the people pipeline's hand prop)
//   snatch   src/wildlife/theft.js createSnatch: the ibises come over, ring you, one at a time winds up and lunges
//   shoo     I (phones: SHOO; the owner: "the player waves the bird away, like shooing it"): your free arm swats and
//            swats at it with the free left arm, the food kept in the right hand, "Hssshh! Shoo! Nick off!", for ~1.1 s (then a short breather before the
//            next); a lunge that lands while you shoo misses - the bird flinches back, flaps up squawking and circles
//   eat      E again (phones: the button reads EAT), or hold it long enough: eaten, a little health back
// Lines (src/wildlife/ibis_lines.js) and sounds (src/wildlife/sounds.js) on each beat. Off during missions (the pie
// mission's own thief uses the same GUARD: offer() / guarding).
import * as THREE from '../../vendor/three/three.module.js';
import { createSnatch, SNATCH, peckDamage } from './theft.js';
import { createIbisVoice } from './ibis_lines.js';
import { ibisBillTip } from './rig.js';
import { FLY } from './flight.js';

export const FOOD = {
  kinds: {
    //         name in prompts, health when eaten, hand prop [size: across, along, thick], colour
    pie:      { name: 'the meat pie', hp: 15, size: [0.1, 0.1, 0.04], color: 0xc9893a },
    chips:    { name: 'the hot chips', hp: 10, size: [0.085, 0.07, 0.11], color: 0xd8352a },
    snag:     { name: 'the snag in bread', hp: 10, size: [0.05, 0.17, 0.05], color: 0xd9a35a },
    sandwich: { name: 'the sanga', hp: 10, size: [0.11, 0.12, 0.05], color: 0xe2c48a },
    kebab:    { name: 'the kebab', hp: 20, size: [0.07, 0.18, 0.07], color: 0xc9ccd1 },
  },
  reach: 1.7,                 // m: close enough to pick it up
  show: 45,                   // m: food drawn within this
  back: 150,                  // s before taken food is back
  spots: { desktop: 16, touch: 12, lite: 8 },
  guardT: 0.3,                // s a shoo covers you for after you let go (a HOLD, the owner 2026-10-23: held, you stand
                              // your ground waving them off - you can't walk, the auto-eat clock stops)
  guardRest: 0.25,            // s after that before you can again
};
const KIND_AT = { bbq: 'snag', mall: 'pie', place: 'pie', southbank: 'chips', plaza: 'pie', river: 'sandwich', park: 'sandwich', lawn: 'chips', spot: 'chips' };

// ---------------------------------------------------------------- the food on show: small vertex-coloured shapes
function shape(kind) {
  const parts = [];
  const add = (g, c, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count, col = new Float32Array(n * 3), cc = new THREE.Color(c);
    for (let i = 0; i < n; i++) { col[i * 3] = cc.r; col[i * 3 + 1] = cc.g; col[i * 3 + 2] = cc.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.deleteAttribute('uv'); parts.push(g.index ? g.toNonIndexed() : g);
  };
  if (kind === 'pie') { add(new THREE.CylinderGeometry(0.062, 0.054, 0.04, 10), 0xb87a33, 0, 0.02); add(new THREE.CylinderGeometry(0.058, 0.062, 0.008, 10), 0xd59a4a, 0, 0.044); add(new THREE.CylinderGeometry(0.016, 0.016, 0.006, 6), 0xb3261e, 0.01, 0.05, 0.005); }
  else if (kind === 'chips') { add(new THREE.BoxGeometry(0.09, 0.07, 0.065), 0xd8352a, 0, 0.035); for (let i = 0; i < 5; i++) add(new THREE.BoxGeometry(0.009, 0.06, 0.009), 0xf2c94c, -0.03 + i * 0.015, 0.075, (i % 2 ? 0.01 : -0.012), (i % 3 - 1) * 0.2); }
  else if (kind === 'snag') { add(new THREE.BoxGeometry(0.06, 0.035, 0.15), 0xe0b067, 0, 0.018); add(new THREE.CylinderGeometry(0.017, 0.017, 0.17, 6), 0x7a3b22, 0, 0.045, 0, Math.PI / 2); add(new THREE.BoxGeometry(0.01, 0.006, 0.14), 0xc8361f, 0.006, 0.065); }
  else if (kind === 'sandwich') { add(new THREE.BoxGeometry(0.1, 0.018, 0.1), 0xe8cf9a, 0, 0.009); add(new THREE.BoxGeometry(0.104, 0.012, 0.104), 0x6aa84f, 0, 0.024); add(new THREE.BoxGeometry(0.1, 0.018, 0.1), 0xe8cf9a, 0, 0.039); }
  else { add(new THREE.CylinderGeometry(0.035, 0.035, 0.18, 8), 0xc9ccd1, 0, 0.035, 0, Math.PI / 2); add(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 8), 0xd9b27a, 0, 0.035, 0.095, Math.PI / 2); }
  const n = parts.reduce((a, g) => a + g.attributes.position.count, 0), pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0; for (const g of parts) { pos.set(g.attributes.position.array, o * 3); col.set(g.attributes.color.array, o * 3); o += g.attributes.position.count; g.dispose(); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals();
  return g;
}

/** ctx: wildlife's ctx (player, pHuman, sfx, subtitle, toast, shake, hurtPlayer, peds, locals, mission, paused, touch);
 *  H: the habitat (ibises with their colony kind), W, birds, sound(name, x, y, z, g), R, tier ('desktop' | 'touch' | 'lite') */
export function createFood({ ctx, scene, W, H, birds, sound, R, groundY, ok, spot, tier = 'desktop', touch = false, max = tier === 'lite' ? 2 : 3 }) {
  const player = ctx.player;
  const pH = () => ctx.pHuman?.();
  // ---- where the food is: one per colony (BBQs: a snag; the Mall / squares: a pie; South Bank: chips; parks: a sanga)
  const benches = W.pointsOf ? W.pointsOf('bench') : [], bbqs = W.pointsOf ? W.pointsOf('bbq') : [];
  const nearest = (list, x, z, r) => { let best = null, bd = r; for (const p of list) { const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; best = p; } } return best; };
  // (2026-10-23: the owner couldn't find a pie - the far colonies filled the list first. Now: the key places first - a
  //  pie at King George Square by the start, a pie in the Mall, chips at South Bank, a snag on the BBQ nearest the start
  //  - then the rest nearest the start first, and every kind somewhere)
  const spots = [];
  const start = ctx.start || W.place?.('King George Square') || { x: 0, z: 0 };
  const put = (kind, q, top, colony = -1) => {
    if (!q || spots.length >= FOOD.spots[tier] || spots.some(o => Math.hypot(o.x - q.x, o.z - q.z) < 25)) return false;
    if (q.table) {             // (on a cafe table's top: src/osm/shops.js DRESS.seat - its top 0.755 m up)
      spots.push({ id: spots.length, kind, x: q.x + (R() - 0.5) * 0.12, z: q.z + (R() - 0.5) * 0.12, y: groundY(q.x, q.z) + 0.755, ry: R() * 6.28, backAt: 0, colony, table: true });
      return true;
    }
    // (on the ground beside the bench / BBQ point: the city doesn't draw a bench or a BBQ at every point, and food in mid-air
    //  reads as a bug - a dropped lunch reads as a dropped lunch)
    const x = q.x + 0.55 + (R() - 0.5) * 0.3, z = q.z + (R() - 0.5) * 0.3, gx = ok(x, z) ? x : q.x;
    spots.push({ id: spots.length, kind, x: gx, z, y: groundY(gx, z) + 0.01 + 0 * top, ry: R() * 6.28, backAt: 0, colony });
    return true;
  };
  const onBench = (kind, x, z, r) => { const q = nearest(benches, x, z, r); return q ? put(kind, q, 0.47) : false; };
  // the cafe tables out on the footpaths (src/osm/shops.js: a table and two chairs, 'seat' in the shops' items) - the
  // owner: "put the pie ON A TABLE"
  const tables = (ctx.world?.phase6a?.shops?.items || []).filter(o => o.kind === 'seat');
  const onTable = (kind, x, z, r) => { const t = nearest(tables, x, z, r); return t ? put(kind, { x: t.x, z: t.z, table: true }, 0.755) : false; };
  const onGround = (kind, x, z) => { const q = ok(x, z) ? { x, z } : spot(x, z, 6); return q ? put(kind, q, 0.02) : false; };
  const at = name => W.place?.(name);
  { const k = at('King George Square') || start; onTable('pie', start.x, start.z, 28) || onBench('pie', start.x + (k.x - start.x) * 0.3, start.z + (k.z - start.z) * 0.3, 30) || onGround('pie', start.x + 6, start.z + 4); }   // (close to the start: a table 160 m off was out of sight - the owner: "the pie is not there anymore")
  { const m = at('Queen Street Mall'); if (m) onTable('pie', m.x, m.z, 120) || onBench('pie', m.x, m.z, 60) || onGround('pie', m.x, m.z); }
  { const sb = at('South Bank Parklands'); if (sb) onTable('chips', sb.x, sb.z, 200) || onBench('chips', sb.x, sb.z, 80) || onGround('chips', sb.x, sb.z); }
  { const q = nearest(bbqs, start.x, start.z, 2500); if (q) put('snag', q, 0.92); }
  const cols = [], seen = new Set();
  for (const s of H.ibises) { if (seen.has(s.colony)) continue; seen.add(s.colony); cols.push(s); }
  cols.sort((a, b) => Math.hypot(a.x - start.x, a.z - start.z) - Math.hypot(b.x - start.x, b.z - start.z));
  for (const s of cols) {
    if (spots.length >= FOOD.spots[tier]) break;
    const kind = KIND_AT[s.why] || 'chips';
    const q = s.why === 'bbq' ? nearest(bbqs, s.x, s.z, 8) : nearest(benches, s.x, s.z, 6);
    put(kind, q, s.why === 'bbq' ? 0.92 : 0.47, s.colony);   // (the BBQ's hotplate / the bench's seat)
  }
  for (const kind of ['pie', 'chips', 'snag', 'sandwich']) {   // (every kind somewhere: the farthest spot of a doubled kind swaps)
    if (spots.some(f => f.kind === kind) || spots.length < 5) continue;
    const dup = spots.slice(4).reverse().find(f => spots.filter(o => o.kind === f.kind).length > 1);
    if (dup) dup.kind = kind;
  }
  // ---- drawing: one small instanced mesh per kind (4 each), shown only while one is near
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });   // (phones: no shadows from the food)
  const meshes = {};
  let made = false;
  function make() {           // (the food's meshes: made the first time food is near you or in your hand - not at load)
    if (made) return; made = true;
    for (const k of Object.keys(FOOD.kinds)) {
      const m = new THREE.InstancedMesh(shape(k), mat, 4);
      m.name = 'food_' + k; m.count = 0; m.visible = false; m.castShadow = false; m.frustumCulled = false;
      scene.add(m); meshes[k] = m;
    }
  }
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1.6, 1.6, 1.6), _e = new THREE.Euler(), _n = {};   // (a bit bigger: readable from a few metres)
  // (the food doesn't move: its matrices go up only when the set in view changes)
  function draw() {
    const D2 = FOOD.show * FOOD.show;
    let sig = 0;
    for (const f of spots) { if (f.backAt > clock) continue; const dx = f.x - player.x, dz = f.z - player.z; if (dx * dx + dz * dz <= D2) sig = (sig * 31 + f.id + 1 + (f.kind.length << 8)) | 0; }
    if (sig === drawSig) return;
    if (!made) { if (!sig) { drawSig = sig; return; } make(); }
    drawSig = sig; stats.uploads = (stats.uploads || 0) + 1;
    for (const k in meshes) _n[k] = 0;
    for (const f of spots) {
      if (f.backAt > clock) continue;
      const dx = f.x - player.x, dz = f.z - player.z; if (dx * dx + dz * dz > D2) continue;
      const m = meshes[f.kind], i = _n[f.kind]; if (i >= 4) continue;
      _e.set(0, f.ry, 0); _q.setFromEuler(_e); _p.set(f.x, f.y, f.z); _m.compose(_p, _q, _s); m.setMatrixAt(i, _m); _n[f.kind] = i + 1;
    }
    for (const k in meshes) { const m = meshes[k], n = _n[k]; if (m.count !== n) m.count = n; if (n) m.instanceMatrix.needsUpdate = true; if (m.visible !== n > 0) m.visible = n > 0; }
  }

  // ---- you, the food and the birds
  const snatch = createSnatch({ rng: R, max, maxE: tier === 'lite' ? 3 : 5, strike: tier === 'lite' ? 2 : 3 });   // (escalated: lite 3 round you, else 5)
  // the scramble's bird noises: at most 4 at once, the nearest first (a farther one waits; the pooled spatial one-shots)
  const SND_N = 4, sndEnd = new Float64Array(SND_N), sndD = new Float64Array(SND_N);
  function birdSound(name, x, y, z, g = 1, dur = 0.9) {
    const d = Math.hypot(x - player.x, z - player.z);
    let slot = -1, far = -1, farI = 0;
    for (let i = 0; i < SND_N; i++) { if (sndEnd[i] <= clock) { slot = i; break; } if (sndD[i] > far) { far = sndD[i]; farI = i; } }
    if (slot < 0) { if (d >= far) { stats.soundsCapped = (stats.soundsCapped || 0) + 1; return false; } slot = farI; }
    sndEnd[slot] = clock + dur; sndD[slot] = d;
    return sound(name, x, y, z, g);
  }
  const voice = createIbisVoice({ subtitle: ctx.subtitle, sfx: ctx.sfx });
  const st = { carrying: null, guardT: 0, restT: 0, alertT: 0, offerT: 0, eatAt: 0, hints: new Set(), lastPick: null };
  const stats = { picked: 0, given: 0, eaten: 0, stolen: 0, guards: 0, misses: 0, put: 0, pecks: 0, hurt: 0, outran: 0 };
  const PW = { x: 0, z: 0, heading: 0, ok: false };
  // the snatch reaches for the food where it really is (the hand prop, world space) with the bill where it's drawn
  // (src/wildlife/index.js pushBird: rig.js ibisBillTip, then the body's pitch, turn and bank) - theft.js lunge
  const HAND = { x: 0, y: 0, z: 0, ok: false }, _hv = new THREE.Vector3(), _bt = new THREE.Vector3(), _bd = new THREE.Vector3(), _be = new THREE.Euler(), _bq = new THREE.Quaternion();
  function billTip(b, out) {
    const w = b.wing || {}, h = b.head, fl = !!b.fl || b.mode === 'fly' || b.mode === 'carry';
    if (fl) ibisBillTip(FLY.ibis.neck, 0, 0, FLY.ibis.thrust || 0, _bt, _bd);
    else ibisBillTip(h.pitch, h.yaw, h.roll, b.thrust || 0, _bt, _bd);
    _be.set((w.pitch || 0) + (fl ? 0 : b.bodyPitch || 0), b.heading, w.bank || 0, 'YXZ'); _bt.applyQuaternion(_bq.setFromEuler(_be));
    out.x = _bt.x; out.y = _bt.y + (b.bob || 0); out.z = _bt.z; return out;
  }
  function handNow() {
    // (the prop is a skinned mesh bound to the body: its own position is the body's - the food sits in the right palm,
    //  ~8 cm on from the hand bone's origin along the bone)
    const h = pH(), k = st.carrying?.kind, pr = k && h?._props?.[k];
    HAND.ok = !!(pr && pr.visible && h._bonesOk?.());
    if (HAND.ok) { const hb = h._bones[10]; hb.getWorldPosition(_hv); _bd.setFromMatrixColumn(hb.matrixWorld, 1).normalize(); _hv.addScaledVector(_bd, 0.08); HAND.x = _hv.x; HAND.y = _hv.y; HAND.z = _hv.z; }
  }
  const world = { birds, player: PW, guard: false, groundY, ok, spot, hand: HAND, billTip };
  const female = () => !!pH()?.look?.female;
  const foodWord = k => (k === 'sandwich' ? 'sanga' : k === 'snag' ? 'snag' : k === 'chips' ? 'chips' : k === 'kebab' ? 'kebab' : 'pie');
  const hint = (k, text, secs = 3.2) => { if (st.hints.has(k)) return; st.hints.add(k); ctx.toast?.(text, secs); };
  // someone about to say it (the nearest person in view, within 25 m; their body picks the voice's gender)
  // (cached 0.5 s: the lookup runs on events only, never per frame)
  let byP = null, byAt = -1e9;
  function bystander() {
    if (clock - byAt < 0.5 && byP && !(byP.down > 0) && !byP.ctrl) return byP;
    byAt = clock; byP = null;
    let best = null, bd = 25;
    for (const list of [ctx.peds?.list, ctx.locals?.list]) for (const p of list || []) {
      if (!p?.h || p.down > 0 || p.ctrl) continue;
      const d = Math.abs(p.x - player.x) + Math.abs(p.z - player.z); if (d < bd && d > 2) { bd = d; best = p; }
    }
    return (byP = best);
  }
  // the people commenting stop, turn to the scene and gesture while they say it (at most two at once; preallocated)
  const WATCH = [{ p: null, t: 0, face: { x: 0, z: 0 } }, { p: null, t: 0, face: { x: 0, z: 0 } }];
  function watch(p, secs) {
    const peds = ctx.peds; if (!peds?.talkHold || !peds.list?.includes(p)) return;
    let w = null; for (const o of WATCH) { if (o.p === p) { o.t = Math.max(o.t, secs); return; } if (!o.p && !w) w = o; }
    if (!w || p.talk || p.mode === 'sit') return;
    w.face.x = player.x; w.face.z = player.z;
    if (peds.talkHold(p, w.face)) { w.p = p; w.t = secs; }
  }
  function unwatch(w) { const p = w.p; w.p = null; w.t = 0; if (p && p.talk?.face === w.face) ctx.peds?.talkRelease?.(p); }
  function watchStep(dt) {
    for (const w of WATCH) {
      if (!w.p) continue;
      w.face.x = player.x; w.face.z = player.z;
      if ((w.t -= dt) <= 0 || w.p.down > 0 || w.p.ctrl || w.p.talk?.face !== w.face) unwatch(w);
    }
  }
  // what the commenting bystander does with their hands, by bank (point at the birds, laugh, clap)
  const BY_GEST = { warn: ['point'], laugh: ['laugh'], cheer: ['clap', 'thumbs_up'], by_circle: ['point', 'point', 'laugh'],
    by_lunge: ['point', 'hands_up', 'point'], by_snatch: ['laugh', 'laugh', 'point', 'clap'], by_fight: ['clap', 'laugh', 'thumbs_up', 'clap'],
    by_eat: ['clap', 'laugh', 'thumbs_up'] };
  const BY_GAP = 3.5;                    // s between any two bystander lines (on top of each bank's own cooldown)
  let byNext = 0;
  const youAt = () => ({ x: player.x, y: (player.y ?? 0) + 1.6, z: player.z });
  function sayYou(bank) { return voice.say(bank, { follow: youAt, female: female(), food: st.carrying?.kind, key: 'you' }); }
  function sayBy(bank, delay = 0) {
    if (clock < byNext || st.pending || !voice.can(bank)) return null;
    const p = bystander(); if (!p) return null;
    const go = () => voice.say(bank, { follow: () => ({ x: p.x, y: groundY(p.x, p.z) + 1.6, z: p.z }), female: typeof p.h?.look?.female === 'boolean' ? p.h.look.female : null, food: st.carrying?.kind || st.lastKind, key: 'by' });
    byNext = clock + BY_GAP + delay;
    if (delay > 0) { st.pending = { t: delay, go, p, bank }; watch(p, delay + 3); return true; }
    return byDone(p, bank, go());
  }
  function byDone(p, bank, L) {
    if (!L) return L;
    watch(p, 3.5);
    const G = BY_GEST[bank]; if (G) p.h?.gesture?.(G[(R() * G.length) | 0]);
    return L;
  }
  function hold(kind, on) { pH()?.prop?.(kind, on); }
  function take(kind, why) {
    make();
    if (st.carrying) { hold(st.carrying.kind, false); snatch.stop('swap'); }
    st.carrying = { kind, why, t: 0 }; st.lastKind = kind;
    hold(kind, true);
    snatch.start(kind);
    hint('carry', touch ? `Bin chickens love ${FOOD.kinds[kind].name.replace(/^the /, '')}. When one winds up to lunge, tap SHOO. EAT to scoff it.` :
      `Bin chickens love ${FOOD.kinds[kind].name.replace(/^the /, '')}. When one winds up to lunge, press I to SHOO it off. E to eat it.`, 5);
  }
  function drop(why) {           // (it's gone without being eaten: knocked down, a mission)
    if (!st.carrying) return;
    hold(st.carrying.kind, false); st.carrying = null; snatch.stop(why);
    endGuard();
  }
  function eaten(kind) {
    const K = FOOD.kinds[kind] || FOOD.kinds.chips;
    hold(kind, false); st.carrying = null; stats.eaten++;
    player.hp = Math.min(100, (player.hp || 0) + K.hp);
    sound('munch', player.x, (player.y ?? 0) + 1.5, player.z);
    ctx.toast?.(`You scoff ${K.name}. +${K.hp} health`, 2);
    sayYou('eat');
    if (R() < 0.7) sayBy('by_eat', 1.4);
    endGuard();
  }
  function endGuard() {
    if (st.guardT > 0 && pH()?.moveName === 'Wave~M') pH().stopMove?.(0.2);
    if (st.carrying && st.tucked) hold(st.carrying.kind, true);      // (the food back out in your hand)
    st.tucked = false; st.guardT = 0;
  }

  function onEvent(e) {
    const b = e.bird;
    switch (e.type) {
      case 'notice':
        birdSound('honk', b.x, b.y + 0.6, b.z, 0.7); b.gapeT = 0.9;
        sayBy('warn');
        break;
      case 'approach': if (R() < 0.5) { birdSound('grunt', b.x, b.y + 0.5, b.z, 0.6); b.gapeT = 0.6; } if (R() < 0.4) sayBy('by_circle', 0.6); break;
      case 'hop': birdSound('flap', b.x, b.y, b.z, 0.45, 0.5); break;
      case 'windup':
        st.alertT = SNATCH.windup + SNATCH.lunge + 0.05;
        birdSound('honk', b.x, b.y + 0.6, b.z, 1); b.gapeT = 0.7;
        sayYou('lunge'); if (e.n >= 2 && R() < 0.5) sayBy('warn');      // (two or three at once: the people about yell)
        hint('windup', touch ? 'It\'s winding up - tap SHOO!' : 'It\'s winding up - press I to SHOO it!', 1.6);
        break;
      case 'lunge': birdSound('lunge', b.x, b.y + 0.5, b.z, 1, 0.5); if (R() < 0.6) sayBy('by_lunge', 0.25); break;
      case 'squabble': {          // (the one that missed takes it out on its neighbour: bill clacks, a honk, wings up)
        const o = e.other;
        birdSound('clack', (b.x + o.x) / 2, b.y + 0.55, (b.z + o.z) / 2, 0.8, 0.4); birdSound('grunt', o.x, o.y + 0.5, o.z, 0.8);
        o.gapeT = 0.8; if (o.mode === 'hold') { o.act = 'stretch'; }
        if (R() < 0.35) sayBy('laugh', 0.5);
        break;
      }
      case 'miss':
        stats.misses++;
        birdSound('squawk_ibis', b.x, b.y + 0.6, b.z, 1, 1.1); birdSound('takeoff', b.x, b.y, b.z, 0.9); b.gapeT = 1.2;   // (it flinches back and flaps up, squawking)
        ctx.shake?.(0.06);
        if (e.short) { sayBy('by_lunge', 0.3); break; }          // (it leapt and came up short: no gloat - it wasn't you)
        sayYou('guard'); if (R() < 0.5) sayBy(R() < 0.5 ? 'cheer' : 'by_fight', 0.9);
        hint('miss', 'Shooed it! It\'ll be back for another go...', 2);
        break;
      case 'snatch': {
        stats.stolen++;
        const k = st.carrying?.kind || e.kind;
        birdSound('snatch', b.x, b.y + 0.5, b.z, 1, 0.6); birdSound('takeoff', b.x, b.y, b.z); birdSound('honk', b.x, b.y + 0.6, b.z, 0.9);
        ctx.shake?.(0.2);
        hold(k, false); st.carrying = null; endGuard();
        sayYou('snatched');
        st.pending = null; byNext = 0; sayBy(R() < 0.65 ? 'by_snatch' : 'laugh', 1.3);   // (the payoff: it cuts in)
        pH()?.gesture?.('fist_shake');
        ctx.toast?.(`A bin chicken nicked ${FOOD.kinds[k]?.name || 'your food'}!`, 2.2);
        break;
      }
      case 'peck': {             // (an unshooed lunge: the bill gets you - a few points, never below a quarter; a red flash, OW!)
        stats.pecks++;
        birdSound('clack', player.x, (player.y ?? 0) + 1.1, player.z, 1, 0.3);
        const safe = !!globalThis.__newPlayer?.shielded?.() || !!ctx.mission?.();   // (new-player grace: src/newplayer.js; never in a mission)
        const dmg = safe ? 0 : peckDamage(player.hp, e.raw);
        if (dmg > 0) { stats.hurt += dmg; if (ctx.hurtPlayer) ctx.hurtPlayer(dmg, b.x, b.z, 'peck'); else player.hp -= dmg; }
        else ctx.shake?.(0.08);
        if (!e.snatch) { sayYou('ow'); hint('peck', touch ? 'Ow! Hold SHOO while they wind up - or EAT it!' : 'Ow! Hold I to SHOO them while they wind up - or E to eat it!', 2.4); }
        break;
      }
      case 'chase':              // (a harasser flaps after you: loud wings, a honk, and you yell - at most every 5 s)
        birdSound('flap', b.x, b.y, b.z, 0.9, 0.5);
        if (clock - (st.chaseT ?? -99) > 5) { st.chaseT = clock; birdSound('honk', b.x, b.y + 0.6, b.z, 1); sayYou('lunge'); if (R() < 0.5) sayBy('by_fight', 1.2); }
        break;
      case 'outran': ctx.toast?.('You lost the bin chickens.', 1.6); stats.outran++; break;
      case 'eaten': if (st.carrying) eaten(st.carrying.kind); break;
    }
  }

  let clock = 0, lookT = 0, drawSig = -1;
  let glint = false;
  const busy = () => glint || !!st.carrying || !!snatch.state || !!st.pending || st.offerT > 0 || st.guardT > 0 || st.restT > 0 || st.alertT > 0;
  function update(dt) {
    clock += dt;
    if (glint || lookT - dt <= 0) {                    // (food within 8 m: a slow warm glint so you notice it)
      let near = false;
      if (!st.carrying && made) for (const f of spots) if (f.backAt <= clock && Math.abs(f.x - player.x) + Math.abs(f.z - player.z) < 10 && Math.hypot(f.x - player.x, f.z - player.z) < 8) { near = true; break; }
      if (near) { const k = 0.18 + 0.18 * Math.sin(clock * 4.5); mat.emissive.setRGB(k, k * 0.8, k * 0.35); }
      else if (glint) mat.emissive.setRGB(0, 0, 0);
      glint = near;
    }
    // dormant (nothing in hand, no thief about): a look at the food in view twice a second, and nothing else
    if (!busy()) { if ((lookT -= dt) <= 0) { lookT = 0.5; draw(); } return; }
    const pv = player.driving || player.riding;
    PW.x = player.x; PW.z = player.z; PW.heading = player.heading || 0;
    const wet = !!ctx.inWater?.();
    PW.ok = !pv && !wet && !(player.down > 0) && (player.hp ?? 1) > 0 && !ctx.mission?.() && !ctx.paused?.();
    // carrying: a car / a Lime / a swim: you scoff it on the way; knocked down: you drop it; a mission: put away
    if (st.carrying) {
      st.carrying.t += dt;
      if (pv || wet) eaten(st.carrying.kind);
      else if (player.down > 0 || (player.hp ?? 1) <= 0) { drop('down'); ctx.toast?.('You dropped your food.', 1.6); }
      else if (ctx.mission?.()) { drop('mission'); stats.put++; }
      if (!st.carrying && snatch.state) snatch.stop('away');
    }
    if (st.holding && !api.offered) st.holding = false;                    // (the food's gone: let go)
    if (st.holding) {                                                       // (held: keep waving, the odd hiss and shoo)
      st.guardT = Math.max(st.guardT, FOOD.guardT);
      if (pH() && pH().moveName !== 'Wave~M') pH().move?.('Wave~M', { speed: 2.3, mask: 'upper', xf: 0.08, swat: 1 });
      if ((st.shooT = (st.shooT || 0) - dt) <= 0) { st.shooT = 1.1; sound('shoo', player.x, (player.y ?? 0) + 1.6, player.z); sayYou('shoo'); }
    }
    if (st.guardT > 0) { st.guardT -= dt; if (st.guardT <= 0) { endGuard(); st.restT = FOOD.guardRest; } }
    else if (st.restT > 0) st.restT -= dt;
    if (st.alertT > 0) st.alertT -= dt;
    if (st.offerT > 0) st.offerT -= dt;
    world.guard = st.guardT > 0;
    handNow();
    voice.update(dt);
    if (st.pending && (st.pending.t -= dt) <= 0) { const p = st.pending; st.pending = null; if (!(p.p.down > 0)) byDone(p.p, p.bank, p.go()); }
    watchStep(dt);
    for (const e of snatch.step(dt, world)) onEvent(e);
    if ((lookT -= dt) <= 0) { lookT = 0.5; draw(); }
  }
  function nearFood() {
    let best = null, bd = FOOD.reach;
    for (const f of spots) { if (f.backAt > clock) continue; const d = Math.hypot(f.x - player.x, f.z - player.z); if (d < bd) { bd = d; best = f; } }
    return best;
  }
  const api = {
    update, spots, stats, snatch, voice, meshes,
    /** how far the food in reach is (Infinity: none): E takes the nearest thing (src/main.js: weapons too) */
    nearDist() { if (player.driving || player.riding || st.carrying || ctx.mission?.()) return Infinity; const f = nearFood(); return f ? Math.hypot(f.x - player.x, f.z - player.z) : Infinity; },
    get carrying() { return st.carrying; },
    /** you're covering it right now (a lunge now misses; the pie mission's thief asks too) */
    get guarding() { return st.guardT > 0; },
    /** SHOO held: you stand your ground (main.js ignores walking input; the snatch's auto-eat clock stops) */
    get holding() { return !!st.holding; },
    /** I / SHOO let go */
    release() { st.holding = false; },
    /** a lunge is winding up / coming (the GUARD button lights) */
    get alert() { return st.alertT > 0; },
    /** the GUARD button / key is offered now (carrying food, or a mission's thief about: offer()) */
    get offered() { return !!st.carrying || st.offerT > 0; },
    /** a mission's own thief is about for the next s seconds: GUARD offered */
    offer(s = 1, alert = false) { st.offerT = Math.max(st.offerT, s); if (alert) st.alertT = Math.max(st.alertT, 1); },
    /** I / SHOO pressed: wave it off for as long as it's held (false: nothing to shoo it from, or catching your breath) */
    guard() {
      if (!api.offered || st.guardT > 0 || st.restT > 0 || player.driving || player.riding) return false;
      st.guardT = FOOD.guardT; st.holding = true; st.shooT = 1.1; stats.guards++;
      // the free LEFT arm swats and flaps at it, angry (the Wave clip mirrored, fast, with the procedural swat on top: src/people.js swatArm), the food kept in the right hand
      pH()?.move?.('Wave~M', { speed: 2.3, mask: 'upper', xf: 0.08, swat: 1 });
      sound('shoo', player.x, (player.y ?? 0) + 1.6, player.z);
      sayYou('shoo');
      if (R() < 0.35) sayBy('by_fight', 1.0);
      return true;
    },
    /** E: eat what you carry, or pick up the food in reach -> true when it did */
    interact() {
      if (player.driving || player.riding) return false;
      if (st.carrying) { if (snatch.eat()) { sound('munch', player.x, (player.y ?? 0) + 1.5, player.z, 0.6); return true; } return true; }
      if (ctx.mission?.()) return false;
      const f = nearFood(); if (!f) return false;
      f.backAt = clock + FOOD.back; drawSig = -1; draw(); stats.picked++;
      take(f.kind, 'picked');
      return true;
    },
    /** what's in your hand taken off you (the kebab shop owner catches his thief) -> true if there was something */
    lose(why = 'taken') { if (!st.carrying) return false; drop(why); return true; },
    /** food the game hands you (the kebab counter, the sausage sizzle) */
    give(kind) { if (!FOOD.kinds[kind] || player.driving || player.riding || ctx.mission?.()) return false; stats.given++; take(kind, 'given'); return true; },
    prompt() {
      if (player.driving || player.riding) return '';
      if (st.carrying) {
        const w = foodWord(st.carrying.kind);
        return touch ? `E — eat the ${w}` : `E — eat the ${w}   ·   I — SHOO the bin chicken when it lunges`;
      }
      if (ctx.mission?.()) return '';
      const f = nearFood();
      return f ? `E — pick up ${FOOD.kinds[f.kind].name}` : '';
    },
    /** (tests / debug) put food right by you */
    spawnNear(kind = 'pie') { const f = spots[0]; if (!f) return null; f.kind = kind; f.x = player.x + Math.sin(player.heading || 0) * 0.8; f.z = player.z + Math.cos(player.heading || 0) * 0.8; f.y = groundY(f.x, f.z) + 0.05; f.backAt = 0; drawSig = -1; draw(); return f; },
    /** (tests) busy: the per-frame food / snatch work runs; false: dormant */
    get busy() { return busy(); },
    /** (tests) why it's awake */
    /** what is in your hand to eat (its FOOD kind), or null (the weapon wheel shows it alone: src/weapons.js) */
    get carrying() { return st.carrying?.kind || null; },
    get why() { return { glint, carrying: !!st.carrying, snatch: !!snatch.state, pending: !!st.pending, offer: st.offerT > 0, guard: st.guardT > 0, rest: st.restT > 0, alert: st.alertT > 0 }; },
    /** the loading warm-up: its program is built with the scene's (made, shown for the compile) */
    warm(on) { if (on) make(); for (const k in meshes) meshes[k].visible = on || meshes[k].count > 0; },
    dispose() {
      for (const w of WATCH) unwatch(w); st.pending = null;
      snatch.stop('dispose'); if (st.carrying) hold(st.carrying.kind, false); st.carrying = null;
      for (const k in meshes) { const m = meshes[k]; scene.remove(m); m.geometry.dispose(); m.dispose?.(); }
      mat.dispose();
    },
  };
  return api;
}
