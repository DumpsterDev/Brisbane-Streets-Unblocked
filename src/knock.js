// Knockable street furniture: drive into a street light, a signal pole, a sign, a bin or a bench and it goes.
//
// Classes (see KINDS):
//   topple  - hinged at the base, falls away from the vehicle (lights, signal poles, signs, meters, flagpoles, thin trees)
//   loose   - free rigid body: flies off the bumper, tumbles, bounces, slides and settles (bins, benches, bike racks,
//             wheelie bins, cones, sandwich boards, cafe furniture, Lime scooters)
//   bubbler - loose + a water jet out of the broken pipe for ~20 s
//   shelter - solid, the car still stops dead, but the glazing shatters into particles (frame stays)
//   (anything not in KINDS is solid: big trees, controller cabinets, concrete/HVM bollards, buildings, landmarks)
//
// Wiring (KNOCK_PATCH.md):
//   decor time, src/osm/decor.js:   import { KNOCK } from '../knock.js'
//     B = KNOCK.tapBatcher(B)                         remember which batched geometry belongs to which prop
//     KNOCK.put(name, x, y, z, ry, meta) .. KNOCK.end()   around every place() call (props.glb, instanced)
//     KNOCK.begin(kind, x, y, z, ry, meta) .. KNOCK.end() around batched props (generated lights, blades, trees)
//     KNOCK.collider(col.addCircle(..))               colliders decor makes: attached to the prop(s) just opened
//     KNOCK.lamp(entry)                               a props.LAMPS entry (light pool) that belongs to that prop
//   game time, src/main.js:
//     knock = createKnock({ scene, camera, player, col, sfx, shake, groundY, scooters, placeScooter, lampPools,
//                           propStreams: world.propStreams })
//     knock.update(dt, vehicles)                      every frame BEFORE any vehicle moves (crime.updateDriving, unit AI)
//     knock.afterFocus()                              right after world.focus() (re-applies broken shelter glass)
// Instanced props are STREAMED (propinst.js): each stream keeps the authoritative matrices in S.full and re-packs its
// InstancedMeshes around the camera. A knocked prop is scaled to 0 in S.full (and in its packed slot), so re-packs
// keep it hidden. Without streams, InstancedMeshes in the scene are matched by position instead.
//
// Hot loops (update, bodies, particles) allocate nothing: scratch objects are module-level, bodies are pooled,
// particles live in two fixed ring buffers (one draw call each).
import * as THREE from '../vendor/three/three.module.js';
import { AudioLog } from './audiolog.js';
import { KINDS } from './knockkinds.js';   // the audio play log (F9): each knocked-prop sound as 'knocked prop: <name>'

const KMH = 1 / 3.6;
const G = 9.81;
export const HEAVY = 5;                     // profile.mass (t) above which a vehicle counts as heavy (bus 12 t, SERT truck)
export const TUNE = {
  maxActive: 40,                            // dynamic bodies at once; the oldest settles and freezes
  respawnAfter: 90,                         // s
  respawnDist: 80,                          // m from the player (original spot and the debris)
  lookMargin: 0.06,                         // m beyond v*dt ahead of the bumper (0.35 felled poles before the car got there)
  sprayTime: 20,                            // s of water out of a knocked bubbler
  maxBodyAge: 14,                           // s, safety net: a body still moving after this is frozen
  maxDebris: 120,                           // knocked props left lying about; past this (a rampage) the oldest respawn early
  earlyRespawnDist: 40,                     // m from the player for such an early respawn (still off-screen only)
};

// the kinds (cls, mat, loss, carKmh / busKmh -> vCar / vHeavy in m/s, mass, dmg, reach): src/knockkinds.js, shared with
// the online room (src/sim/knockrules.js knocks the same props the same way)
export { KINDS };
// Trees are registered as kind 'tree' with meta { species, s } (decor.js plant()).
// Thin = young lilly pilly / tuckeroo street trees (decor 'narrow') and the small KGS planes; small = the regular
// street trees (bus only); everything else (figs, jacarandas, raintrees, hoop pines, bottle trees, palms, pandanus,
// the Mall trees in their steel planters) is solid.
export function treeKind(species, s = 1) {
  if (species === 'narrow') return 'tree_thin';
  if (species === 'plane' && s <= 0.8) return 'tree_thin';
  if (species === 'street' || species === 'plane') return 'tree_small';
  return null;
}
export function classify(kind, meta = null) {
  if (kind === 'tree') return treeKind(meta && meta.species, meta && meta.s !== undefined ? meta.s : 1);
  return Object.prototype.hasOwnProperty.call(KINDS, kind) ? kind : null;
}
export const massOf = v => (v && v.profile && v.profile.mass) || (v && v.mass) || 1.5;
// Minimum speed (m/s) for a vehicle of `mass` tonnes to knock this kind; Infinity = it just stops (driveVehicle bounce).
export function minKnockSpeed(k, mass) {
  const K = KINDS[k]; if (!K) return Infinity;
  return mass > HEAVY ? K.vHeavy : K.vCar;
}
// Fraction of its speed a vehicle keeps after knocking this kind over.
export function speedKeep(k, mass) {
  const K = KINDS[k]; if (!K || !K.loss) return 1;
  const f = Math.min(1.3, Math.max(0.04, 1.5 / Math.max(0.1, mass)));
  return 1 - Math.min(0.85, K.loss * f);
}

// ================================================================================================ decor-time registry
class Rec {
  constructor(id, k, kind, x, y, z, ry, meta) {
    this.id = id; this.k = k; this.kind = kind; this.K = KINDS[k];
    this.cls = this.K.cls; this.vHeavy = this.K.vHeavy; this.vCar = this.K.vCar;   // copies: KINDS entries differ in shape
    this.x = x; this.y = y; this.z = z; this.ry = ry; this.meta = meta;
    this.inst = false;               // placed through place(): look for its InstancedMesh instances
    this.slots = []; this.lamps = [];
    this.pendingTags = 0; this.brokenTags = false; this.ranges = [];
    // runtime
    this.bound = null; this.instList = null; this.pool = null; this.idx = -1; this.sc = null;
    this.shapes = null; this.dims = null; this.cell = 0;
    this.down = false; this.frozen = false; this.glassBroken = false; this.tKnock = 0;
    this.standin = null; this.body = null; this.saved = null; this.savedPos = null; this.lampSaved = null; this.offLights = null;
    this.ownStandinGeo = false; this.spray = null; this.stream = null; this.pi = -1; this.savedFull = null; this.glassIms = null;
  }
}
function nearCollider(rec, o) {
  const reach = rec.K.reach ?? 0.6;
  if (o.t === 1) return Math.hypot(o.x - rec.x, o.z - rec.z) <= reach + o.r;
  const cx = (o.x0 + o.x1) / 2, cz = (o.z0 + o.z1) / 2, hd = Math.hypot(o.x1 - o.x0, o.z1 - o.z0) / 2;
  return Math.hypot(cx - rec.x, cz - rec.z) <= reach + hd;
}

export class KnockRegistry {
  constructor() { this.enabled = true; this.reset(); }
  reset() {
    this.recs = []; this.version = 0;
    this._open = null; this._pending = []; this._attached = false;
    this._tags = new Map(); this._tagCount = 0;
  }
  // A props.glb prop placed through place(): instanced; its instance is found by position at bind time.
  put(name, x, y, z, ry = 0, meta = null) { const r = this.begin(name, x, y, z, ry, meta); if (r) r.inst = true; return r; }
  // Open a prop: batched geometry added until end() belongs to it. Colliders/lamps reported after begin() (until the
  // next begin()) attach to it when they are within its reach. Solid kinds are not recorded.
  begin(kind, x, y, z, ry = 0, meta = null) {
    this._open = null;
    if (!this.enabled) return null;
    const k = classify(kind, meta);
    if (!k || !Number.isFinite(x) || !Number.isFinite(z)) { this._pending.length = 0; this._attached = false; return null; }
    if (this._attached) { this._pending.length = 0; this._attached = false; }
    const rec = new Rec(this.recs.length, k, kind, x, Number.isFinite(y) ? y : 0, z, Number.isFinite(ry) ? ry : 0, meta);
    this.recs.push(rec); this._pending.push(rec); this._open = rec; this.version++;
    return rec;
  }
  end() { this._open = null; }
  collider(o) {
    if (!o || !this.enabled) return o;
    this._attached = true;
    let slot = null;
    for (const rec of this._pending) {
      if (!nearCollider(rec, o)) continue;
      if (!slot) slot = { o, live: true, users: [] };
      slot.users.push(rec); rec.slots.push(slot);
    }
    return o;
  }
  lamp(entry) {
    if (!entry || !this.enabled) return entry;
    this._attached = true;
    let best = null, bd = 3.5;
    for (const rec of this._pending) {
      if (!rec.K.lamp) continue;
      const d = Math.hypot(entry.x - rec.x, entry.z - rec.z);
      if (d < bd) { bd = d; best = rec; }
    }
    if (best) best.lamps.push(entry);
    return entry;
  }
  // Wrap decor's Batcher: add() tags geometry of the open prop (converted to non-indexed first so the Batcher keeps
  // this exact object), flush() works out each tagged geometry's vertex range in the merged chunk mesh.
  tapBatcher(B) {
    if (!B || !this.enabled || typeof B.add !== 'function') return B;
    if (B.__knockProxy) return B.__knockProxy;
    const reg = this, proxy = Object.create(B);
    proxy.add = function (key, g) {
      const rec = reg._open;
      if (rec && g && g.attributes && g.attributes.position) {
        const ng = g.index ? g.toNonIndexed() : g;
        reg._tags.set(ng, rec); rec.pendingTags++; reg._tagCount++;
        return B.add(key, ng);
      }
      return B.add(key, g);
    };
    if (typeof B.flush === 'function' && B.map instanceof Map) {
      const flush0 = B.flush;
      B.flush = function (parent, ...rest) {
        if (!reg._tagCount || !parent || typeof parent.add !== 'function') return flush0.call(this, parent, ...rest);
        const order = reg._beforeFlush(this);
        const added = [], own = Object.prototype.hasOwnProperty.call(parent, 'add'), add0 = parent.add;
        parent.add = function (...objs) { for (const o of objs) added.push(o); return add0.apply(this, objs); };
        try { return flush0.call(this, parent, ...rest); } finally {
          if (own) parent.add = add0; else delete parent.add;
          reg._afterFlush(order, added);
        }
      };
    }
    Object.defineProperty(B, '__knockProxy', { value: proxy, enumerable: false, configurable: true });
    return proxy;
  }
  _beforeFlush(B) {
    const order = [];
    for (const [, list] of B.map) {
      let off = 0; const hits = [];
      for (let i = 0; i < list.length; i++) {
        const g = list[i], n = g.attributes.position.count, rec = this._tags.get(g);
        if (rec) { hits.push(rec, off, n); this._tags.delete(g); this._tagCount--; }
        off += n;
      }
      order.push({ total: off, hits });
    }
    return order;
  }
  _afterFlush(order, added) {
    const ok = added.length === order.length;
    for (let i = 0; i < order.length; i++) {
      const o = order[i]; if (!o.hits.length) continue;
      const mesh = ok ? added[i] : null;
      const good = mesh && mesh.geometry && mesh.geometry.attributes.position && mesh.geometry.attributes.position.count === o.total;
      for (let j = 0; j < o.hits.length; j += 3) {
        const rec = o.hits[j]; rec.pendingTags--;
        if (good) rec.ranges.push({ mesh, start: o.hits[j + 1], count: o.hits[j + 2] }); else rec.brokenTags = true;
      }
    }
    this.version++;
  }
  counts() {
    const c = {};
    for (const r of this.recs) c[r.k] = (c[r.k] || 0) + 1;
    return c;
  }
}
// The one registry decor.js reports into.
export const KNOCK = new KnockRegistry();
export { Rec as KnockRec };            // (the baked gameplay data's class registry: src/stream/gamedata.js)

// ================================================================================================ scratch (no allocs)
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _t = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _pp = { x: 0, z: 0 };
const _sph = new THREE.Sphere(), _fr = new THREE.Frustum();
const UP = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const CELL = 8, OFF = 32768;
const cellKey = (i, j) => (i + OFF) * 65536 + (j + OFF);           // binding tables (10 cm / 20 cm bins; not per frame)
// The per-frame prop grid: keys stay below 2^30 so they are Smis (a HeapNumber key would be allocated on every lookup).
const GOFF = 16384;
const gridKey = (i, j) => (i + GOFF) * 32768 + (j + GOFF);
// Per-frame scratch passed by reference instead of as many double arguments (V8 boxes doubles passed to calls it does
// not inline, which is garbage every frame): the look-ahead box, the body's rotation matrix, contact/impulse vectors.
const LA = { x: 0.5, z: 0.5, fx: 0.5, fz: 0.5, a0: 0.5, a1: 0.5, hw: 0.5, px: 0.5, pz: 0.5, pr: 0.5 };
const RM = new Float64Array(9);          // row-major rotation of the body being stepped
const SC = new Float64Array(8);          // [rx, ry, rz, nx|jx, ny|jy, nz|jz, result]
const FR = { dt: 0.5, h: 0.5 };          // this frame's dt and body substep, read by the per-frame helpers
// Steering constants per driving profile (busjack.js CAR_PROFILE / BUS_PROFILE, swat.js BEARCAT_PROFILE, ...), read once
// into one object shape: the probe widens its box by how far a turning vehicle's nose and tail can swing this frame.
const turnEntry = (P) => ({
  wb: P && P.wheelbase > 0 ? P.wheelbase : 2.8, lock: P && P.maxSteer > 0 ? P.maxSteer : 0.6,
  fade: P && P.steerFade >= 0 ? P.steerFade : 0.35, fadeV: P && P.steerFadeV > 0 ? P.steerFadeV : 60,
  rate: P && P.steerRate > 0 ? P.steerRate : 6, grip: P && P.handbrakeGrip > 1 ? P.handbrakeGrip : 1,
});
const TURN_CAR = turnEntry(null), TURN = new WeakMap();
function turnOf(P) {
  if (!P || typeof P !== 'object') return TURN_CAR;
  let t = TURN.get(P); if (!t) { t = turnEntry(P); TURN.set(P, t); }
  return t;
}
const TAU = Math.PI * 2;
const wrapPi = a => a - TAU * Math.round(a / TAU);

// ================================================================================================ particles
const P_VS = `attribute vec3 pcolor; attribute float psize; attribute float palpha; uniform float uScale;
varying vec3 vC; varying float vA;
void main() { vC = pcolor; vA = palpha; vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(psize * uScale / max(0.1, -mv.z), 0.0, 64.0); gl_Position = projectionMatrix * mv; }`;
const P_FS = `varying vec3 vC; varying float vA;
void main() { vec2 d = gl_PointCoord - 0.5; float r = dot(d, d); if (r > 0.25 || vA < 0.01) discard;
  gl_FragColor = vec4(vC, vA * (1.0 - r * 2.0)); }`;
export const PK = { spark: 0, debris: 1, water: 2, leaf: 3 };
export class Particles {
  constructor(n, additive) {
    this.n = n; this.cursor = 0; this.alive = 0;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.col = new Float32Array(n * 3);
    this.size = new Float32Array(n); this.alpha = new Float32Array(n); this.a0 = new Float32Array(n);
    this.life = new Float32Array(n); this.max = new Float32Array(n); this.gy = new Float32Array(n); this.kind = new Uint8Array(n);
    for (let i = 0; i < n; i++) this.pos[i * 3 + 1] = -1e4;
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3); this.aCol = new THREE.BufferAttribute(this.col, 3);
    this.aSize = new THREE.BufferAttribute(this.size, 1); this.aAlpha = new THREE.BufferAttribute(this.alpha, 1);
    for (const a of [this.aPos, this.aCol, this.aSize, this.aAlpha]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos); g.setAttribute('pcolor', this.aCol); g.setAttribute('psize', this.aSize); g.setAttribute('palpha', this.aAlpha);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 } }, vertexShader: P_VS, fragmentShader: P_FS, transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false; this.points.renderOrder = 3; this.points.name = additive ? 'KnockSparks' : 'KnockDebris';
  }
  emit(x, y, z, vx, vy, vz, r, g, b, size, life, gy, kind = 1, a = 1) {
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz))) return;
    const i = this.cursor; this.cursor = (this.cursor + 1) % this.n;
    if (!(this.life[i] > 0)) this.alive++;
    const i3 = i * 3;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b;
    this.size[i] = size; this.life[i] = life; this.max[i] = life; this.gy[i] = gy; this.kind[i] = kind; this.a0[i] = a; this.alpha[i] = a;
    this.dirty = true;
  }
  update() {                                         // advances by FR.dt (a local, not a parameter: no boxing)
    if (!this.alive && !this.dirty) return;
    const dt = FR.dt;
    let alive = 0;
    const P = this.pos, V = this.vel;
    for (let i = 0; i < this.n; i++) {
      if (!(this.life[i] > 0)) continue;
      const i3 = i * 3;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.life[i] = 0; this.alpha[i] = 0; P[i3 + 1] = -1e4; continue; }
      alive++;
      const k = this.kind[i];
      const drag = k === PK.leaf ? 2.2 : k === PK.spark ? 0.4 : 0.15;
      const f = 1 / (1 + drag * dt);
      V[i3] *= f; V[i3 + 2] *= f;
      V[i3 + 1] = (V[i3 + 1] - G * (k === PK.leaf ? 0.35 : 1) * dt) * (k === PK.leaf ? f : 1);
      P[i3] += V[i3] * dt; P[i3 + 1] += V[i3 + 1] * dt; P[i3 + 2] += V[i3 + 2] * dt;
      if (P[i3 + 1] < this.gy[i]) {
        P[i3 + 1] = this.gy[i];
        if (k === PK.water) { if (this.life[i] > 0.25) this.life[i] = 0.25; V[i3] *= 0.3; V[i3 + 2] *= 0.3; V[i3 + 1] = 0; }
        else { V[i3 + 1] = V[i3 + 1] < -1.5 ? -V[i3 + 1] * 0.25 : 0; V[i3] *= 0.55; V[i3 + 2] *= 0.55; }
      }
      const fade = this.life[i] / (this.max[i] * 0.4);
      this.alpha[i] = this.a0[i] * (fade < 1 ? fade : 1);
    }
    this.alive = alive; this.dirty = false;
    this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; this.aSize.needsUpdate = true; this.aAlpha.needsUpdate = true;
  }
  countAlive() { let n = 0; for (let i = 0; i < this.n; i++) if (this.life[i] > 0) n++; return n; }
}

// ================================================================================================ sounds
// Synthesised on the game's WebAudio context (sfx.ctx / sfx.master), attenuated by distance, rate-limited.
const PARTIALS = [[1, 0.5, 1.4], [2.76, 0.32, 0.9], [5.4, 0.2, 0.5], [8.93, 0.12, 0.3]];
class KnockAudio {
  constructor(rt) { this.rt = rt; this.tokens = 8; this.log = null; }
  tick() { this.tokens = Math.min(8, this.tokens + FR.dt * 12); }
  _vol(x, z, base, name) {
    if (this.log) this.log.push(name);
    const s = this.rt.ctx.sfx; if (!s || !s.ctx || !s.master) return 0;
    if (this.tokens < 1) return 0;
    this._dest = null;   // positional (src/audio.js sfx.at): the sound plays from (x, z); null = out of earshot
    if (s.at) { this._dest = s.at(x, z, 'sfx', 2.5); if (!this._dest) return 0; this.tokens -= 1; AudioLog.sfx('knocked prop: ' + name, { category: 'Knocked props' }); return base; }
    const L = s.listener || this.rt.ctx.player; const d = L ? Math.hypot(x - L.x, z - L.z) : 10;
    const v = (typeof s._vol === 'function' ? s._vol(d) : Math.max(0, 1 - d / 60) ** 1.5) * base;
    if (!(v > 0.004)) return 0;
    this.tokens -= 1; AudioLog.sfx('knocked prop: ' + name, { category: 'Knocked props' }); return v;
  }
  _noise(t, dur, vol, freq, type, q, dest, f1 = 0) {
    const s = this.rt.ctx.sfx, C = s.ctx; if (!s.white) return;
    const src = C.createBufferSource(); src.buffer = s.white;
    const f = C.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (f1) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = C.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(dest || this._dest || s.master); src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }
  _tone(t, f0, f1, type, dur, vol, dest) {
    const s = this.rt.ctx.sfx, C = s.ctx, o = C.createOscillator(), g = C.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(dest || this._dest || s.master); o.start(t); o.stop(t + dur + 0.05);
  }
  // struck steel pole: inharmonic bar partials + a bright transient
  clang(x, z, f0 = 300, amp = 1, delay = 0) {
    const v = this._vol(x, z, 0.2 * amp, 'clang'); if (!v) return;
    const s = this.rt.ctx.sfx, C = s.ctx, t = C.currentTime + delay;
    const out = C.createGain(); out.gain.value = v; out.connect(this._dest || s.master);
    for (const [ratio, g, dec] of PARTIALS) this._tone(t, f0 * ratio, 0, 'sine', dec, g, out);
    this._noise(t, 0.07, v * 1.2, 2600, 'highpass', 0.7);
  }
  // the pole scraping/creaking over as it falls
  scrape(x, z, dur = 0.8, delay = 0) {
    const v = this._vol(x, z, 0.08, 'scrape'); if (!v) return;
    const t = this.rt.ctx.sfx.ctx.currentTime + delay;
    this._noise(t, dur, v, 2400, 'bandpass', 4, null, 900);
    this._tone(t, 95, 60, 'sawtooth', dur, v * 0.25);
  }
  thud(x, z, amp = 1) {
    const v = this._vol(x, z, 0.3 * amp, 'thud'); if (!v) return;
    const t = this.rt.ctx.sfx.ctx.currentTime;
    this._tone(t, 120, 55, 'sine', 0.2, v);
    this._noise(t, 0.12, v * 0.7, 520, 'lowpass', 0.8);
  }
  glass(x, z, amp = 1) {
    const v = this._vol(x, z, 0.16 * amp, 'glass'); if (!v) return;
    const t = this.rt.ctx.sfx.ctx.currentTime;
    this._noise(t, 0.45, v, 3800, 'highpass', 0.6);
    for (let k = 0; k < 9; k++) this._tone(t + Math.random() * 0.5, 2400 + Math.random() * 4200, 0, 'sine', 0.05 + Math.random() * 0.1, v * 0.35);
  }
  wood(x, z, amp = 1, tree = false) {
    const v = this._vol(x, z, 0.28 * amp, 'wood'); if (!v) return;
    const t = this.rt.ctx.sfx.ctx.currentTime;
    this._noise(t, 0.06, v, 1700, 'bandpass', 1.2);
    this._tone(t, 190, 80, 'triangle', 0.16, v * 0.6);
    if (tree) { this._tone(t + 0.05, 85, 62, 'sawtooth', 0.9, v * 0.12); this._noise(t + 0.05, 0.9, v * 0.2, 2600, 'highpass', 0.5); }
  }
  rustle(x, z) { const v = this._vol(x, z, 0.12, 'rustle'); if (!v) return; this._noise(this.rt.ctx.sfx.ctx.currentTime, 0.8, v, 2800, 'highpass', 0.5); }
  water(x, z, dur) {
    const v = this._vol(x, z, 0.09, 'water'); if (!v) return;
    const t = this.rt.ctx.sfx.ctx.currentTime;
    this._noise(t, 0.5, v * 1.8, 1500, 'bandpass', 0.8);
    this._noise(t + 0.1, dur, v, 3200, 'bandpass', 0.6);
  }
  hit(mat, x, z, amp = 1, f0 = 300) {
    if (mat === 'metal') this.clang(x, z, f0, amp);
    else if (mat === 'steelbin') { this.thud(x, z, amp * 0.8); this.clang(x, z, 520, amp * 0.35); }
    else if (mat === 'plastic') this.thud(x, z, amp * 0.7);
    else if (mat === 'wood') this.wood(x, z, amp, false);
    else if (mat === 'tree') this.wood(x, z, amp, true);
    else if (mat === 'glass') this.glass(x, z, amp);
  }
}

// ================================================================================================ procedural props
// For street stuff that has no props.glb model: Brisbane City Council 240 L wheelie bins (dark green body; red lid =
// general waste, yellow = recycling, lime green = garden organics), road cones, sandwich boards, cafe furniture.
const PROC_COLORS = { body: 0x1d4a2c, waste: 0xc8282d, recycle: 0xf3c21b, green: 0x7dbb3c };
function procGeometry(kind) {
  const parts = [];
  const add = (g, hex, x = 0, y = 0, z = 0, rx = 0, rz = 0) => {
    g = g.index ? g.toNonIndexed() : g;
    if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    const n = g.attributes.position.count, c = new Float32Array(n * 3), col = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    parts.push(g);
  };
  if (kind.startsWith('wheelie_bin')) {
    const lid = PROC_COLORS[kind.slice(12)] || PROC_COLORS.waste;
    add(new THREE.CylinderGeometry(0.4, 0.34, 0.93, 4, 1).rotateY(Math.PI / 4).scale(1, 1, 1.25), PROC_COLORS.body, 0, 0.5, 0);
    add(new THREE.BoxGeometry(0.62, 0.05, 0.78), lid, 0, 0.99, 0.01);
    add(new THREE.CylinderGeometry(0.018, 0.018, 0.5, 6), 0x222222, 0, 0.95, -0.38, 0, Math.PI / 2);
    for (const sx of [-0.25, 0.25]) add(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 10), 0x151515, sx, 0.1, -0.3, 0, Math.PI / 2);
  } else if (kind === 'road_cone') {
    add(new THREE.BoxGeometry(0.38, 0.04, 0.38), 0x1a1a1a, 0, 0.02, 0);
    add(new THREE.ConeGeometry(0.15, 0.66, 12), 0xff6a13, 0, 0.37, 0);
    add(new THREE.CylinderGeometry(0.083, 0.098, 0.08, 12, 1, true), 0xf4f4f4, 0, 0.5, 0);
    add(new THREE.CylinderGeometry(0.113, 0.126, 0.07, 12, 1, true), 0xf4f4f4, 0, 0.3, 0);
  } else if (kind === 'sandwich_board') {
    for (const s of [-1, 1]) { add(new THREE.BoxGeometry(0.6, 0.9, 0.03), 0x1b1d1c, 0, 0.44, s * 0.14, s * 0.17); add(new THREE.BoxGeometry(0.64, 0.05, 0.04), 0x8a5e3b, 0, 0.88, s * 0.06, s * 0.17); }
  } else if (kind === 'cafe_chair') {
    add(new THREE.BoxGeometry(0.42, 0.03, 0.42), 0xb9bcbf, 0, 0.45, 0);
    add(new THREE.BoxGeometry(0.42, 0.3, 0.02), 0xb9bcbf, 0, 0.66, -0.2);
    for (const sx of [-0.18, 0.18]) for (const sz of [-0.18, 0.18]) add(new THREE.CylinderGeometry(0.012, 0.012, 0.45, 5), 0x9a9da0, sx, 0.225, sz);
  } else if (kind === 'cafe_table') {
    add(new THREE.CylinderGeometry(0.35, 0.35, 0.03, 16), 0xe9e6df, 0, 0.72, 0);
    add(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 8), 0x2e3135, 0, 0.36, 0);
    add(new THREE.CylinderGeometry(0.24, 0.26, 0.03, 12), 0x2e3135, 0, 0.015, 0);
  } else add(new THREE.BoxGeometry(0.4, 0.8, 0.4), 0x777777, 0, 0.4, 0);
  let n = 0; for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); col.set(g.attributes.color.array, o * 3); o += g.attributes.position.count; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.computeBoundingBox(); out.computeBoundingSphere();
  return out;
}

// ================================================================================================ bodies
class Body {
  constructor() {
    this.p = new THREE.Vector3(); this.v = new THREE.Vector3(); this.q = new THREE.Quaternion(); this.w = new THREE.Vector3();
    this.com = new THREE.Vector3(); this.ext = new THREE.Vector3(); this.invI = new THREE.Vector3();
    this.base = new THREE.Vector3(); this.axis = new THREE.Vector3(); this.slide = new THREE.Vector3();
    this.reset();
  }
  reset() {
    this.rec = null; this.obj = null; this.mode = 0; this.age = 0; this.restT = 0; this.landed = false; this.contact = false;
    this.th = 0; this.om = 0; this.L = 1; this.thRest = 1.5; this.yaw0 = 0; this.twist = 0; this.dx = 0; this.dz = 1; this.svx = 0; this.svz = 0;
    this.m = 50; this.e = 0.3; this.mu = 0.5; this.kickCd = 0; this.impactCd = 0; this.lift = 0.08;
    this.rad = 0.3; this.gx = 1e9; this.gz = 1e9; this.gy = 0.5;       // wall radius; ground sample (x, z) -> y
    this.p.set(0, 0, 0); this.v.set(0, 0, 0); this.w.set(0, 0, 0); this.q.identity(); this.slide.set(0, 0, 0);
  }
}
const TOPPLE = 1, LOOSE = 2;
const SHELTER = 'shelter', LOOSE_CLS = 'loose', BUBBLER = 'bubbler';
function setInertia(b) {
  const a = Math.max(0.1, b.ext.x * 2), h = Math.max(0.1, b.ext.y * 2), c = Math.max(0.1, b.ext.z * 2), m = b.m;
  b.invI.set(12 / (m * (h * h + c * c)), 12 / (m * (a * a + c * c)), 12 / (m * (a * a + h * h)));
}
// RM <- rotation matrix of q (row-major)
function rotOf(q) {
  const x = q.x, y = q.y, z = q.z, w = q.w, x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  RM[0] = 1 - (yy + zz); RM[1] = xy - wz; RM[2] = xz + wy;
  RM[3] = xy + wz; RM[4] = 1 - (xx + zz); RM[5] = yz - wx;
  RM[6] = xz - wy; RM[7] = yz + wx; RM[8] = 1 - (xx + yy);
}
// SC[6] <- 1/m + n . ((I_world^-1 (r x n)) x r), with r = SC[0..2], n = SC[3..5], I_world^-1 = RM diag(invI) RM^T
function effInvMass(b) {
  const rx = SC[0], ry = SC[1], rz = SC[2], nx = SC[3], ny = SC[4], nz = SC[5], I = b.invI;
  const ux = ry * nz - rz * ny, uy = rz * nx - rx * nz, uz = rx * ny - ry * nx;
  const tx = (RM[0] * ux + RM[3] * uy + RM[6] * uz) * I.x, ty = (RM[1] * ux + RM[4] * uy + RM[7] * uz) * I.y, tz = (RM[2] * ux + RM[5] * uy + RM[8] * uz) * I.z;
  const wx = RM[0] * tx + RM[1] * ty + RM[2] * tz, wy = RM[3] * tx + RM[4] * ty + RM[5] * tz, wz = RM[6] * tx + RM[7] * ty + RM[8] * tz;
  SC[6] = 1 / b.m + nx * (wy * rz - wz * ry) + ny * (wz * rx - wx * rz) + nz * (wx * ry - wy * rx);
}
// impulse j = SC[3..5] at contact offset r = SC[0..2]
function applyImpulse(b) {
  const rx = SC[0], ry = SC[1], rz = SC[2], jx = SC[3], jy = SC[4], jz = SC[5], I = b.invI, v = b.v, w = b.w, im = 1 / b.m;
  v.x += jx * im; v.y += jy * im; v.z += jz * im;
  const ux = ry * jz - rz * jy, uy = rz * jx - rx * jz, uz = rx * jy - ry * jx;
  const tx = (RM[0] * ux + RM[3] * uy + RM[6] * uz) * I.x, ty = (RM[1] * ux + RM[4] * uy + RM[7] * uz) * I.y, tz = (RM[2] * ux + RM[5] * uy + RM[8] * uz) * I.z;
  w.x += RM[0] * tx + RM[1] * ty + RM[2] * tz; w.y += RM[3] * tx + RM[4] * ty + RM[5] * tz; w.z += RM[6] * tx + RM[7] * ty + RM[8] * tz;
}

// ================================================================================================ runtime
// a kept slice (keepBatchSlices) back as float32 world positions / uvs
function slicePos(rec, r) {
  if (r.pf) return r.pf;
  if (!r.pq) return null;
  const q = r.pq, f = new Float32Array(q.length);
  for (let i = 0; i < q.length; i += 3) { f[i] = rec.x + q[i] / 1000; f[i + 1] = rec.y + q[i + 1] / 1000; f[i + 2] = rec.z + q[i + 2] / 1000; }
  return f;
}
const sliceUv = r => (!r.uvs ? null : r.uvs instanceof Int16Array ? Float32Array.from(r.uvs, v => v / 4096) : r.uvs);
// A position attribute whose copy was dropped after upload (phones: src/phonemem.js): a zeroed full-length array for
// this one write - only the update range is uploaded - dropped again after the upload.
const TEMP = new WeakMap();   // temporary arrays -> the range starts already filled in
function writable(a) {
  if (a.array) return a.array;
  a.array = new Float32Array(a.count * a.itemSize);
  TEMP.set(a.array, new Set());
  a.onUpload(function () { this.array = null; });
  return a.array;
}
export function createKnock(ctx = {}, reg = KNOCK) { return new KnockRuntime(ctx, reg); }

export class KnockRuntime {
  constructor(ctx, reg) {
    this.ctx = ctx; this.reg = reg;
    this.rnd = ctx.random || Math.random;
    this.time = 0; this.frame = 0;
    this.recs = []; this.grid = new Map(); this.active = []; this.down = []; this.sprays = [];
    this.pool = []; for (let i = 0; i < TUNE.maxActive + 8; i++) this.pool.push(new Body());
    this.procPools = new Map();
    this.darkCache = new Map();
    this.lensDark = new THREE.MeshBasicMaterial({ color: 0x151515 });
    this.sparks = new Particles(ctx.sparkCount || 768, true);
    this.bits = new Particles(ctx.bitCount || 2048, false);
    if (ctx.scene) ctx.scene.add(this.sparks.points, this.bits.points);
    this.audio = new KnockAudio(this);
    this._ver = -1; this._frFrame = -1; this._respawnCursor = 0; this._earlyCursor = 0; this._instTables = null; this._poolMaps = null; this._lights = null;
    this.counters = { knocked: 0, shattered: 0, respawned: 0, frozen: 0 };
    this._streamByName = null; this._glass = new Map();
    this.bindStreams(ctx.propStreams);
    if (!this._streamByName) this.bindInstances(ctx.scene, ctx.props);
    this._sync();
  }
  // ------------------------------------------------------------------ binding
  // Find the InstancedMesh instances of every place()d prop by position (robust to placement order and to chunked
  // instancing). With `props` (assets.js A.props), only InstancedMeshes built from props.glb geometry are considered.
  bindInstances(root = this.ctx.scene, props = this.ctx.props) {
    if (!root || typeof root.traverse !== 'function') return 0;
    let geos = null;
    if (props) {
      geos = new Set();
      for (const name in props) { const P = props[name]; for (const p of P.parts || []) geos.add(p.g); for (const l of P.lenses || []) geos.add(l.g); }
    }
    const tables = [];
    root.traverse(o => {
      if (!o.isInstancedMesh || o.name === 'TreeGrates' || o.userData.knockPool) return;
      if (geos && !geos.has(o.geometry)) return;
      const a = o.instanceMatrix.array, map = new Map();
      for (let i = 0; i < o.count; i++) {
        const k = cellKey(Math.round(a[i * 16 + 12] * 10), Math.round(a[i * 16 + 14] * 10));
        const l = map.get(k); if (l) l.push(i); else map.set(k, [i]);
      }
      tables.push({ im: o, map, used: new Set() });
    });
    this._instTables = tables;
    this._ver = -1;
    return tables.length;
  }
  // propinst.js streams: { name, n, full, xs, zs, idx, count, meshes, lenses, lx, lz }
  bindStreams(streams = this.ctx.propStreams) {
    if (!streams || !streams.length) return 0;
    const by = new Map();
    for (const S of streams) {
      if (!S || !S.full || !S.xs || !S.meshes) continue;
      const map = new Map();
      for (let i = 0; i < S.n; i++) { const k = cellKey(Math.round(S.xs[i] * 10), Math.round(S.zs[i] * 10)); const l = map.get(k); if (l) l.push(i); else map.set(k, [i]); }
      const e = by.get(S.name), t = { S, map, used: new Set() };
      if (e) e.push(t); else by.set(S.name, [t]);
    }
    this._streamByName = by.size ? by : null;
    this._ver = -1;
    return by.size;
  }
  _findStream(rec) {
    const list = this._streamByName && this._streamByName.get(rec.kind); if (!list) return false;
    const ix = Math.round(rec.x * 10), iz = Math.round(rec.z * 10);
    for (const t of list) {
      let best = -1, bd = 0.0025;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const l = t.map.get(cellKey(ix + di, iz + dj)); if (!l) continue;
        for (const i of l) { if (t.used.has(i)) continue; const dx = t.S.xs[i] - rec.x, dz = t.S.zs[i] - rec.z, d = dx * dx + dz * dz; if (d < bd) { bd = d; best = i; } }
      }
      if (best >= 0) { t.used.add(best); rec.stream = t.S; rec.pi = best; return true; }
    }
    return false;
  }
  _packed(S, i) { const idx = S.idx; for (let k = 0; k < S.count; k++) if (idx[k] === i) return k; return -1; }
  _findInst(rec) {
    const T = this._instTables; if (!T || !T.length) return null;
    const ix = Math.round(rec.x * 10), iz = Math.round(rec.z * 10);
    let out = null;
    for (const t of T) {
      const a = t.im.instanceMatrix.array;
      let best = -1, bd = 0.0025;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const l = t.map.get(cellKey(ix + di, iz + dj)); if (!l) continue;
        for (const i of l) {
          if (t.used.has(i)) continue;
          const dx = a[i * 16 + 12] - rec.x, dz = a[i * 16 + 14] - rec.z, d = dx * dx + dz * dz;
          if (d < bd) { bd = d; best = i; }
        }
      }
      if (best >= 0) { t.used.add(best); (out ||= []).push({ im: t.im, idx: best }); }
    }
    return out;
  }
  _sync() {
    if (this._ver === this.reg.version) return;
    this._ver = this.reg.version;
    for (const rec of this.reg.recs) {
      if (rec.bound) continue;
      if (rec.inst && this._streamByName) { if (this._findStream(rec)) { this._bind(rec, 'stream'); continue; } }
      else if (rec.inst) { const l = this._findInst(rec); if (l) { rec.instList = l; this._bind(rec, 'inst'); continue; } }
      if (rec.ranges.length && !rec.pendingTags && !rec.brokenTags) this._bind(rec, 'batch');
    }
  }
  _bind(rec, how) {
    rec.bound = how;
    rec.shapes = shapesOf(rec);
    const i = Math.floor(rec.x / CELL), j = Math.floor(rec.z / CELL), k = gridKey(i, j);
    rec.cell = k;
    const l = this.grid.get(k); if (l) l.push(rec); else this.grid.set(k, [rec]);
    this.recs.push(rec);
  }
  // Extra street stuff with no props.glb model (wheelie bins, cones, sandwich boards, cafe furniture): one
  // InstancedMesh per kind, a small collider, fully knockable. Returns the record.
  addProp(kind, x, z, ry = 0, y = null) {
    const K = KINDS[kind]; if (!K || !K.proc) throw new Error('knock.addProp: unknown procedural kind ' + kind);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    if (!Number.isFinite(ry)) ry = 0;
    const gy = Number.isFinite(y) ? y : this._gy(x, z, 0);
    let P = this.procPools.get(kind);
    if (!P) {
      P = { geo: procGeometry(kind), mat: new THREE.MeshLambertMaterial({ vertexColors: true }), im: null, count: 0, cap: 0, recs: [] };
      this.procPools.set(kind, P);
    }
    if (P.count >= P.cap) {                              // grow (rare): rebuild with double the capacity
      const cap = Math.max(16, P.cap * 2), im = new THREE.InstancedMesh(P.geo, P.mat, cap);
      im.userData.knockPool = true; im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false; im.name = 'Knock_' + kind;
      if (P.im) { for (let i = 0; i < P.count; i++) { P.im.getMatrixAt(i, _m); im.setMatrixAt(i, _m); } this.ctx.scene?.remove(P.im); P.im.dispose?.(); }
      im.count = P.count; P.im = im; P.cap = cap; this.ctx.scene?.add(im);
    }
    const rec = new Rec(-1, kind, kind, x, gy, z, ry, null);
    rec.pool = P; rec.idx = P.count++; P.im.count = P.count; P.recs.push(rec);
    _q.setFromAxisAngle(UP, ry); _m.compose(_v.set(x, gy, z), _q, _v2.set(1, 1, 1));
    P.im.setMatrixAt(rec.idx, _m); P.im.instanceMatrix.needsUpdate = true;
    if (this.ctx.col) { const o = this.ctx.col.addCircle(x, z, K.r || 0.3, 1.0); rec.slots.push({ o, live: true, users: [rec] }); }
    this._bind(rec, 'proc');
    return rec;
  }
  _gy(x, z, fb) { const g = this.ctx.groundY ? this.ctx.groundY(x, z) : fb; return Number.isFinite(g) ? g : fb; }
  // ------------------------------------------------------------------ per frame
  update(dt, vehicles) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    this.time += dt; this.frame++;
    FR.dt = dt;
    this._sync();
    this.afterFocus();
    this.audio.tick();
    if (vehicles) for (let i = 0; i < vehicles.length; i++) { const v = vehicles[i]; if (v) this._probe(v); }
    // bodies (<= 1/60 s substeps)
    const n = Math.max(1, Math.ceil(dt * 60));
    FR.h = dt / n;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const b = this.active[i];
      let done = false;
      for (let s = 0; s < n && !done; s++) done = b.mode === TOPPLE ? this._stepTopple(b) : this._stepLoose(b);
      if (!done) b.age += dt;
      if (done || b.age > TUNE.maxBodyAge) { this._freezeAt(i); continue; }
      this._pose(b);
    }
    // bubbler sprays
    for (let i = this.sprays.length - 1; i >= 0; i--) {
      const s = this.sprays[i];
      s.t -= dt; s.acc += dt * 95 * Math.min(1, s.t / 3 + 0.2);
      while (s.acc >= 1) {
        s.acc -= 1;
        const a = this.rnd() * 6.283, r = this.rnd() * 0.45;
        this.bits.emit(s.x, s.y, s.z, Math.cos(a) * r, 5.2 + this.rnd() * 1.8, Math.sin(a) * r, 0.72, 0.84, 0.95, 0.07, 1.6, s.gy, PK.water, 0.75);
      }
      if (s.t <= 0) { s.rec.spray = null; this.sprays[i] = this.sprays[this.sprays.length - 1]; this.sprays.length--; }
    }
    // particles
    const cam = this.ctx.camera;
    if (cam && cam.isPerspectiveCamera) {
      const hgt = this.ctx.viewH?.() || (typeof window !== 'undefined' && window.innerHeight) || 800;   // (the game's height: turned on a phone held upright)
      const sc = hgt / (2 * Math.tan(cam.fov * Math.PI / 360));
      this.sparks.mat.uniforms.uScale.value = sc; this.bits.mat.uniforms.uScale.value = sc;
    }
    this.sparks.update(); this.bits.update();
    // respawns: a few candidates per frame
    const D = this.ctx.serverRespawn?.() ? [] : this.down, t = this.time - TUNE.respawnAfter;   // (online the room says when a prop stands again: src/sim/knockrules.js)
    for (let k = 0; k < 4 && D.length; k++) {
      if (this._respawnCursor >= D.length) this._respawnCursor = 0;
      const rec = D[this._respawnCursor];
      if (rec.tKnock > t || !this._tryRespawn(rec, false)) this._respawnCursor++;
    }
    // every stand-in lying about costs draw calls (and shadow draws): past maxDebris, the oldest (down[] is in knock
    // order) come back early, still only off-screen and with the player earlyRespawnDist away
    for (let k = 0; k < 4 && D.length > TUNE.maxDebris; k++) {
      const span = D.length - TUNE.maxDebris + 16;
      if (this._earlyCursor >= span || this._earlyCursor >= D.length) this._earlyCursor = 0;
      if (!this._tryRespawn(D[this._earlyCursor], true)) this._earlyCursor++;
    }
  }
  // Look ahead along the vehicle's oriented box by v*dt + margin and knock whatever it would hit this frame.
  _probe(veh) {
    // vehicle fields read once (vehicles come in several shapes: a megamorphic double load allocates a copy each time)
    const vx = veh.x, vz = veh.z, vh = veh.heading, vv = veh.v || 0, dt = FR.dt;
    let sp = vv < 0 ? -vv : vv;
    if (!(sp > 0.3) || !Number.isFinite(vx) || !Number.isFinite(vz) || !Number.isFinite(vh)) return;
    const mass = massOf(veh), heavy = mass > HEAVY;
    const fx = Math.sin(vh), fz = Math.cos(vh), s = vv >= 0 ? 1 : -1;
    const hl = (veh.len || 4.6) / 2, ext = sp * (dt < 0.1 ? dt : 0.1) + TUNE.lookMargin;
    // driveVehicle yaws the vehicle about its centre, so in a bend its nose and tail swing sideways by hl * (heading
    // change). Widen the box by the most that can be this frame (steer can move towards full lock at steerRate; the
    // handbrake multiplies the yaw rate), or a 12.5 m bus clips a pole on the inside of a bend and bounces off it.
    const T = turnOf(veh.profile), st0 = veh.steer > 0 ? veh.steer : veh.steer < 0 ? -veh.steer : 0;
    const fadeK = sp / T.fadeV, lock = T.lock - (fadeK < T.fade ? fadeK : T.fade), kr = dt * T.rate;
    let st = st0 + (lock + st0) * (kr < 1 ? kr : 1); if (st > lock) st = lock > st0 ? lock : st0;
    const swing = hl * sp * dt * Math.tan(st < 1.2 ? st : 1.2) * T.grip / T.wb;
    const hw = (veh.wid || 1.9) / 2 + (swing > 0 ? (swing < 0.6 ? swing : 0.6) : 0);
    const a0 = s > 0 ? -hl : -hl - ext, a1 = s > 0 ? hl + ext : hl;
    const R = hl + ext + hw + 3.5;
    const i0 = Math.floor((vx - R) / CELL), i1 = Math.floor((vx + R) / CELL), j0 = Math.floor((vz - R) / CELL), j1 = Math.floor((vz + R) / CELL);
    const dx = fx * s, dz = fz * s;
    LA.x = vx; LA.z = vz; LA.fx = fx; LA.fz = fz; LA.a0 = a0; LA.a1 = a1; LA.hw = hw;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const l = this.grid.get(gridKey(i, j)); if (!l) continue;
      for (let k = 0; k < l.length; k++) {
        const rec = l[k], shelter = rec.cls === SHELTER;
        if (rec.down ? !shelter || rec.glassBroken : shelter && rec.glassBroken) continue;
        if (!touches(rec.shapes)) continue;
        const need = heavy ? rec.vHeavy : rec.vCar;
        if (sp < need) continue;                                      // blocks as before: driveVehicle bounces
        if (veh.knockByRoom && !shelter) continue;                    // (online: src/sim/knockrules.js knocks it, room and prediction alike)
        if (shelter) { this._shatter(rec, veh, dx, dz); continue; }
        this.knock(rec, veh, sp, mass, dx, dz);
        const nv = veh.v; sp = nv < 0 ? -nv : nv;
        if (!(sp > 0.3)) return;
      }
    }
    // parked Lime scooters (main.js objects, not in the grid: they move)
    const scs = this.ctx.scooters;
    if (scs) {
      const riding = this.ctx.player ? this.ctx.player.riding : null, need = heavy ? KINDS.scooter.vHeavy : KINDS.scooter.vCar;
      if (sp >= need) for (let i = 0; i < scs.length; i++) {
        const sc = scs[i];
        if (!sc || sc === riding || (sc.__knock && sc.__knock.body)) continue;
        LA.px = sc.x; LA.pz = sc.z; LA.pr = 0.4;
        if (!pointTouches()) continue;
        this._knockScooter(sc, veh, sp, mass, dx, dz);
      }
    }
    // loose debris lying about (active or frozen) gets kicked again
    if (sp >= 3) for (let i = 0; i < this.down.length; i++) {
      const rec = this.down[i];
      if (rec.cls !== LOOSE_CLS && rec.cls !== BUBBLER) continue;
      const b = rec.body, o = rec.standin; if (!o) continue;
      if (b && b.kickCd > 0) continue;
      const px = b ? b.p.x : o.position.x, pz = b ? b.p.z : o.position.z;
      if ((px > vx ? px - vx : vx - px) > R || (pz > vz ? pz - vz : vz - pz) > R) continue;
      LA.px = px; LA.pz = pz; LA.pr = 0.35;
      if (!pointTouches()) continue;
      this._kick(rec, veh, sp, mass, dx, dz);
    }
  }
  // ------------------------------------------------------------------ the knock
  knock(rec, veh, sp, mass, dx, dz) {
    if (rec.down || !rec.bound) return false;
    const K = rec.K, ctx = this.ctx;
    // 1. colliders first, so driveVehicle() never bounces off it this frame
    for (const slot of rec.slots) if (slot.live) { ctx.col?.remove(slot.o); slot.live = false; slot.owner = rec; }
    // 2. the original goes (instance scaled to 0 / batched vertices collapsed), a stand-in takes over
    const obj = this._standin(rec);
    this._hide(rec);
    // 3. lights out, signal dark
    this._lightsOff(rec);
    if (K.signal && rec.meta) rec.meta.knocked = true;
    rec.down = true; rec.frozen = false; rec.tKnock = this.time; rec.standin = obj;
    this.down.push(rec);
    ctx.scene?.add(obj);
    // 4. physics
    const b = this._body(rec, obj);
    if (K.cls === 'topple') this._initTopple(b, rec, veh, sp, dx, dz);
    else this._initLoose(b, rec, veh, sp, mass, dx, dz);
    this._pose(b);
    if (K.cls === 'bubbler') this._startSpray(rec);
    // 5. the vehicle: speed, shake, damage, noise, sparks
    this._vehicleHit(rec, veh, sp, mass, dx, dz);
    this.counters.knocked++;
    ctx.onKnock?.(rec.kind, rec, veh);
    return true;
  }
  _vehicleHit(rec, veh, sp, mass, dx, dz) {
    const K = rec.K, ctx = this.ctx;
    const keep = speedKeep(rec.k, mass);
    veh.v *= keep;
    const isPlayer = ctx.player && veh === ctx.player.driving;
    if (isPlayer) ctx.shake?.(Math.min(0.35, 0.05 + (1 - keep) * 0.8));
    if (typeof ctx.damageVehicle === 'function' && K.dmg) ctx.damageVehicle(veh, K.dmg * clamp(sp / 14, 0.3, 2) * clamp(1.5 / mass, 0.1, 1));
    const cx = rec.x - dx * 0.1, cz = rec.z - dz * 0.1, gy = rec.y;
    const h = rec.dims ? rec.dims.max.y : 3;
    this.audio.hit(K.mat, cx, cz, clamp(sp / 12, 0.4, 1.3), K.cls === 'topple' ? clamp(900 / (h + 1.5), 90, 520) : 300);
    if (K.cls === 'topple' && K.mat === 'metal') this.audio.scrape(rec.x, rec.z, 0.7, 0.05);
    if (K.mat === 'metal' || K.mat === 'steelbin') this._sparks(cx, gy + 0.5, cz, dx, dz, sp, Math.round(clamp(sp * 1.4, 8, 30)));
    else if (K.mat === 'plastic') this._bitsBurst(cx, gy + 0.5, cz, dx, dz, sp, 8, 0.2, 0.3, 0.2, 0.06);
    else if (K.mat === 'wood') this._bitsBurst(cx, gy + 0.45, cz, dx, dz, sp, 14, 0.45, 0.3, 0.18, 0.05);
    else if (K.mat === 'tree') this._bitsBurst(cx, gy + 0.6, cz, dx, dz, sp, 10, 0.4, 0.3, 0.2, 0.06);
  }
  _shatter(rec, veh, dx, dz) {
    rec.glassBroken = true; rec.tKnock = this.time;
    if (rec.bound === 'stream') {
      const S = rec.stream;
      rec.glassIms = S.meshes.filter(im => im.material && im.material.transparent);
      if (rec.glassIms.length) {
        let l = this._glass.get(S); if (!l) { this._glass.set(S, l = []); S.__kx = S.lx; S.__kz = S.lz; }
        l.push(rec); this._hideGlass(rec);
      }
    }
    if (rec.instList) for (const e of rec.instList) {
      const m = e.im.material;
      if (!(m && m.transparent)) continue;
      e.im.getMatrixAt(e.idx, _m);
      (rec.saved ||= []).push({ im: e.im, idx: e.idx, m: _m.clone() });
      hideInstance(e.im, e.idx, _m);
    }
    if (!rec.down) { rec.down = true; rec.standin = null; this.down.push(rec); }
    // glass: the back glazing bays, local x -2.2..2.2, y 0.14..2.14, z -0.6 (props.glb bus_shelter / bus_shelter_grey)
    const c = Math.cos(rec.ry), s = Math.sin(rec.ry), sp = Math.abs(veh.v);
    for (let k = 0; k < 140; k++) {
      const lx = -2.2 + this.rnd() * 4.4, ly = 0.2 + this.rnd() * 1.9, lz = -0.6;
      const x = rec.x + lx * c + lz * s, z = rec.z - lx * s + lz * c;
      this.bits.emit(x, rec.y + ly, z, dx * sp * 0.25 + (this.rnd() - 0.5) * 2.2, this.rnd() * 2 - 0.3, dz * sp * 0.25 + (this.rnd() - 0.5) * 2.2,
        0.75, 0.88, 0.92, 0.03 + this.rnd() * 0.05, 1.2 + this.rnd() * 1.8, rec.y + 0.01, PK.debris, 0.85);
    }
    this.audio.glass(rec.x, rec.z, 1.2);
    const isPlayer = this.ctx.player && veh === this.ctx.player.driving;
    if (isPlayer) this.ctx.shake?.(0.15);
    this.counters.shattered++;
    this.ctx.onKnock?.(rec.kind, rec, veh);
  }
  _hideGlass(rec) {
    const S = rec.stream, k = this._packed(S, rec.pi); if (k < 0) return;
    const f = S.full, o = rec.pi * 16, d = k * 16;
    for (const im of rec.glassIms) {
      const a = im.instanceMatrix.array;
      for (let e = 0; e < 16; e++) a[d + e] = 0;
      a[d + 12] = f[o + 12]; a[d + 13] = f[o + 13]; a[d + 14] = f[o + 14]; a[d + 15] = 1;
      im.instanceMatrix.needsUpdate = true;
    }
  }
  // Call right after world.focus(): a stream that re-packed around the camera copied the shelter glass back from S.full.
  afterFocus() {
    if (!this._glass.size) return;
    for (const [S, list] of this._glass) {
      if (S.lx === S.__kx && S.lz === S.__kz) continue;
      S.__kx = S.lx; S.__kz = S.lz;
      for (let i = 0; i < list.length; i++) this._hideGlass(list[i]);
    }
  }
  _knockScooter(sc, veh, sp, mass, dx, dz) {
    let rec = sc.__knock;
    if (!rec) {
      rec = new Rec(-1, 'scooter', 'scooter', sc.x, 0, sc.z, sc.ry || 0, null);
      rec.sc = sc; rec.bound = 'scooter'; sc.__knock = rec;
      rec.dims = { min: new THREE.Vector3(-0.28, 0, -0.62), max: new THREE.Vector3(0.28, 1.25, 0.62) };
    }
    rec.x = sc.x; rec.z = sc.z; rec.ry = sc.ry || 0;
    rec.y = this._gy(sc.x, sc.z, 0);
    const body = sc.root?.userData?.body;
    if (body) { body.rotation.set(0, 0, 0); body.position.set(0, 0, 0); }
    if (sc.root?.userData?.stand) sc.root.userData.stand.visible = false;
    const b = this._body(rec, sc.root);
    this._initLoose(b, rec, veh, sp, mass, dx, dz);
    this._pose(b);
    this._vehicleHit(rec, veh, sp, mass, dx, dz);
    this.counters.knocked++;
  }
  _kick(rec, veh, sp, mass, dx, dz) {
    let b = rec.body;
    if (!b) {                                              // frozen debris wakes up
      const o = rec.standin;
      b = this._body(rec, o);
      b.mode = LOOSE;
      this._looseShape(b, rec);
      b.q.copy(o.quaternion);
      _t.copy(b.com).applyQuaternion(b.q); b.p.copy(o.position).add(_t);
      o.matrixAutoUpdate = true; rec.frozen = false;
    }
    const share = 1.2 * (mass * 1000) / (mass * 1000 + b.m), vy = Math.min(4, 0.8 + sp * 0.1);
    b.v.set(dx * sp * share, vy, dz * sp * share);
    b.w.set((this.rnd() - 0.5) * 8, (this.rnd() - 0.5) * 4, (this.rnd() - 0.5) * 8);
    b.kickCd = 0.3; b.restT = 0; b.age = 0;
    veh.v *= 1 - Math.min(0.1, (1 - speedKeep(rec.k, mass)) * 0.5);
    this.audio.hit(rec.K.mat, b.p.x, b.p.z, 0.6);
  }
  // ------------------------------------------------------------------ stand-ins and hiding
  /** loading (src/main.js warmShaders): a speck of every material a knocked prop's stand-in can draw with (the unlit
   *  copies of lit signs and lamps too), at the player, so their programs - and their shadow depth programs - are built
   *  on the loading screen, not by the first sign you knock over (a 120 ms frame: tools/perf/hitch_bench.mjs) */
  warm(on) {
    if (!on) { if (this._warmG) { this._warmG.removeFromParent(); this._warmG = null; } return; }
    if (this._warmG || !this.ctx.scene) return;
    const mats = new Set();
    for (const rec of this.reg.recs) {
      for (const r of rec.ranges || []) if (r.mesh?.material) mats.add(r.mesh.material);
      for (const e of rec.instList || []) if (e.im?.material) mats.add(e.im.material);
      if (rec.pool?.mat) mats.add(rec.pool.mat);
      for (const im of rec.stream?.meshes || []) if (im?.material) mats.add(im.material);
    }
    // (the streamed props.glb props - signs, bus stops - as plain meshes: a stand-in is no instanced mesh, so even an
    //  unlit material needs its own program for it)
    for (const S of this.ctx.propStreams || []) for (const im of S?.meshes || []) if (im?.material) mats.add(im.material);
    mats.add(this.signBlank ||= new THREE.MeshLambertMaterial({ color: 0xeeeeee }));
    for (const P of this.procPools?.values?.() || []) if (P?.mat) mats.add(P.mat);
    const g = new THREE.Group(); g.name = 'knock_warm';
    const geo = new THREE.BoxGeometry(0.01, 0.01, 0.01), seen = new Set();
    for (const m0 of mats) for (const m of [].concat(m0)) for (const d of [m, this._dark(m), this.lensDark]) {
      if (!d || seen.has(d)) continue; seen.add(d);
      const mesh = new THREE.Mesh(geo, d); mesh.castShadow = !d.transparent; mesh.receiveShadow = true; mesh.frustumCulled = false; g.add(mesh);
    }
    const p = this.ctx.player; if (p) g.position.set(p.x, (p.y || 0) + 1, p.z);
    this.ctx.scene.add(g); this._warmG = g;
  }
  _dark(mat) {
    if (!mat || !mat.emissive) return mat;
    const lit = mat.emissiveMap || mat.emissive.r + mat.emissive.g + mat.emissive.b > 0;
    if (!lit) return mat;
    let d = this.darkCache.get(mat);
    if (!d) { d = mat.clone(); d.emissive.setRGB(0, 0, 0); d.emissiveIntensity = 0; d.emissiveMap = null; this.darkCache.set(mat, d); }
    return d;
  }
  _standin(rec) {
    const g = new THREE.Group();
    g.name = 'knock_' + rec.kind;
    const min = new THREE.Vector3(Infinity, Infinity, Infinity), max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    if (rec.bound === 'stream') {
      const S = rec.stream;
      for (const im of S.meshes) {
        const m = im.material, lens = (S.lenses && S.lenses.some(L => L.im === im)) || (m && m.isMeshBasicMaterial && !!im.instanceColor);
        // a toppled bus stop sign keeps a blank white name panel (its per-instance name needs the instance colour)
        const lensMat = m && /^busStopNames/.test(m.name) ? (this.signBlank ||= new THREE.MeshLambertMaterial({ color: 0xeeeeee })) : this.lensDark;
        const mesh = new THREE.Mesh(im.geometry, lens ? lensMat : this._dark(m));
        mesh.castShadow = !(m && m.transparent) && !lens; mesh.receiveShadow = true;
        g.add(mesh);
        if (!im.geometry.boundingBox) im.geometry.computeBoundingBox();
        min.min(im.geometry.boundingBox.min); max.max(im.geometry.boundingBox.max);
      }
    } else if (rec.bound === 'inst') {
      for (const e of rec.instList) {
        const m = e.im.material, lens = m && m.isMeshBasicMaterial && !!e.im.instanceColor;
        const mesh = new THREE.Mesh(e.im.geometry, lens ? this.lensDark : this._dark(m));
        mesh.castShadow = !(m && m.transparent) && !lens; mesh.receiveShadow = true;
        g.add(mesh);
        if (!e.im.geometry.boundingBox) e.im.geometry.computeBoundingBox();
        min.min(e.im.geometry.boundingBox.min); max.max(e.im.geometry.boundingBox.max);
      }
    } else if (rec.bound === 'batch') {
      // copy each range out of its merged chunk mesh, into the prop's local frame (pivot at the base, yawed by ry)
      const byMesh = new Map();
      for (const r of rec.ranges) { const l = byMesh.get(r.mesh); if (l) l.push(r); else byMesh.set(r.mesh, [r]); }
      const c = Math.cos(-rec.ry), s = Math.sin(-rec.ry);
      for (const [mesh, list] of byMesh) {
        let n = 0; for (const r of list) n += r.count;
        // (r.nor / r.uvs: this prop's own slice, kept by keepBatchSlices() on a phone, where the chunk's normals and uvs
        //  were dropped from memory once on the GPU - src/phonemem.js)
        const A = mesh.geometry.attributes, pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
        const uv = (A.uv?.array || list.some(r => r.uvs)) ? new Float32Array(n * 2) : null;
        let o = 0;
        let noNormals = false;
        for (const r of list) {
          const P = A.position.array ? null : slicePos(rec, r), U = A.uv?.array ? null : sliceUv(r);
          if (!A.normal?.array) noNormals = true;
          for (let i = 0; i < r.count; i++) {
            const si = r.start + i;
            const x = (P ? P[i * 3] : A.position.getX(si)) - rec.x, y = (P ? P[i * 3 + 1] : A.position.getY(si)) - rec.y, z = (P ? P[i * 3 + 2] : A.position.getZ(si)) - rec.z;
            const lx = x * c + z * s, lz = -x * s + z * c;
            pos[o * 3] = lx; pos[o * 3 + 1] = y; pos[o * 3 + 2] = lz;
            if (lx < min.x) min.x = lx; if (y < min.y) min.y = y; if (lz < min.z) min.z = lz;
            if (lx > max.x) max.x = lx; if (y > max.y) max.y = y; if (lz > max.z) max.z = lz;
            if (A.normal?.array) { const nx = A.normal.getX(si), nz = A.normal.getZ(si); nor[o * 3] = nx * c + nz * s; nor[o * 3 + 1] = A.normal.getY(si); nor[o * 3 + 2] = -nx * s + nz * c; }
            if (uv && U) { uv[o * 2] = U[i * 2]; uv[o * 2 + 1] = U[i * 2 + 1]; }
            else if (uv && A.uv?.array) { uv[o * 2] = A.uv.getX(si); uv[o * 2 + 1] = A.uv.getY(si); }
            o++;
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        if (noNormals) geo.computeVertexNormals();   // (a phone kept no normals: src/phonemem.js)
        geo.computeBoundingSphere();
        const m = new THREE.Mesh(geo, this._dark(mesh.material));
        m.castShadow = !mesh.material.transparent; m.receiveShadow = true;
        g.add(m);
      }
      rec.ownStandinGeo = true;
    } else if (rec.bound === 'proc') {
      const P = rec.pool, m = new THREE.Mesh(P.geo, P.mat); m.castShadow = true; g.add(m);
      min.copy(P.geo.boundingBox.min); max.copy(P.geo.boundingBox.max);
    }
    if (!(min.x <= max.x)) { min.set(-0.15, 0, -0.15); max.set(0.15, 1, 0.15); }
    rec.dims = { min, max };
    g.position.set(rec.x, rec.y, rec.z); g.rotation.y = rec.ry;
    return g;
  }
  /** Phones (src/phonemem.js freeStaticGeometry): before the merged chunk meshes' normals and uvs leave memory (they
   *  stay on the GPU), keep each knockable prop's own slice of them - what _standin copies out when it's knocked.
   *  Positions too: with their copy gone, _hide / _unhide write the prop's range into a temporary full-length array that
   *  goes again once uploaded (writable()). -> the chunk meshes (all of them may drop every copy). */
  keepBatchSlices() {
    const meshes = new Set();
    for (const rec of this.reg.recs) for (const r of rec.ranges || []) {
      const A = r.mesh?.geometry?.attributes;
      if (!A?.position?.array || r.pq) continue;
      meshes.add(r.mesh);
      // compact: positions as int16 millimetres from the prop's own point (props are well inside +-32 m), uvs as int16
      // 1/4096ths when they fit (else float32); normals not kept (the stand-in works its own out)
      const n = r.count, pq = new Int16Array(n * 3);
      // (straight off the arrays when they're plain float ones - getComponent per value was a second of the load)
      const P = A.position, plain = !P.isInterleavedBufferAttribute && P.itemSize === 3 && !P.normalized && P.array instanceof Float32Array;
      const pa = plain ? P.array : null, o3 = r.start * 3, ox = rec.x, oy = rec.y, oz = rec.z;
      let fits = true;
      for (let i = 0; i < n * 3; i++) {
        const raw = pa ? pa[o3 + i] : P.getComponent(r.start + ((i / 3) | 0), i % 3), c = i % 3;
        const v = Math.round((raw - (c === 0 ? ox : c === 1 ? oy : oz)) * 1000);
        if (v < -32767 || v > 32767) { fits = false; break; }
        pq[i] = v;
      }
      if (fits) r.pq = pq;
      else { const f = r.pf = new Float32Array(n * 3); for (let i = 0; i < n * 3; i++) f[i] = pa ? pa[o3 + i] : P.getComponent(r.start + ((i / 3) | 0), i % 3); }
      const U = A.uv;
      if (U?.array) {
        const ua = !U.isInterleavedBufferAttribute && U.itemSize === 2 && !U.normalized && U.array instanceof Float32Array ? U.array : null, o2 = r.start * 2;
        let u16 = true; const f = new Float32Array(n * 2);
        for (let i = 0; i < n * 2; i++) { const v = f[i] = ua ? ua[o2 + i] : U.getComponent(r.start + (i >> 1), i & 1); if (v >= 7.9 || v <= -7.9) u16 = false; }
        if (u16) { const q = new Int16Array(n * 2); for (let i = 0; i < n * 2; i++) q[i] = Math.round(f[i] * 4096); r.uvs = q; } else r.uvs = f;
      }
    }
    return meshes;
  }
  _hide(rec) {
    if (rec.bound === 'stream') {
      const S = rec.stream, f = S.full, o = rec.pi * 16;
      rec.savedFull = f.slice(o, o + 16);
      const x = f[o + 12], y = f[o + 13], z = f[o + 14];
      for (let e = 0; e < 16; e++) f[o + e] = 0;
      f[o + 12] = x; f[o + 13] = y; f[o + 14] = z; f[o + 15] = 1;
      this._writePacked(S, rec.pi, S.meshes);
    } else if (rec.bound === 'inst') {
      rec.saved = [];
      for (const e of rec.instList) { e.im.getMatrixAt(e.idx, _m); rec.saved.push({ im: e.im, idx: e.idx, m: _m.clone() }); hideInstance(e.im, e.idx, _m); }
    } else if (rec.bound === 'batch') {
      rec.savedPos = [];
      for (const r of rec.ranges) {
        const a = r.mesh.geometry.attributes.position, s3 = r.start * 3, n3 = r.count * 3;
        const arr = writable(a);
        if (TEMP.has(arr) && !TEMP.get(arr).has(s3)) { const kept = slicePos(rec, r); if (kept) arr.set(kept, s3); TEMP.get(arr).add(s3); }   // (a temporary array: this range from the kept slice)
        rec.savedPos.push(arr.slice(s3, s3 + n3));
        const x = arr[s3], y = arr[s3 + 1], z = arr[s3 + 2];
        for (let i = 3; i < n3; i += 3) { arr[s3 + i] = x; arr[s3 + i + 1] = y; arr[s3 + i + 2] = z; }
        a.addUpdateRange(s3, n3); a.needsUpdate = true;
      }
    } else if (rec.bound === 'proc') {
      const im = rec.pool.im; im.getMatrixAt(rec.idx, _m); rec.saved = [{ im: null, idx: rec.idx, m: _m.clone(), pool: rec.pool }];
      hideInstance(im, rec.idx, _m);
    }
  }
  _writePacked(S, i, meshes) {                             // copy S.full[i] into the packed slot of `meshes`, if packed
    const k = this._packed(S, i); if (k < 0) return;
    const f = S.full, o = i * 16, d = k * 16;
    for (const im of meshes) { const a = im.instanceMatrix.array; for (let e = 0; e < 16; e++) a[d + e] = f[o + e]; im.instanceMatrix.needsUpdate = true; }
  }
  _unhide(rec) {
    if (rec.savedFull) { rec.stream.full.set(rec.savedFull, rec.pi * 16); this._writePacked(rec.stream, rec.pi, rec.stream.meshes); rec.savedFull = null; }
    if (rec.saved) for (const s of rec.saved) { const im = s.pool ? s.pool.im : s.im; im.setMatrixAt(s.idx, s.m); im.instanceMatrix.needsUpdate = true; }
    if (rec.savedPos) rec.ranges.forEach((r, i) => {
      const a = r.mesh.geometry.attributes.position;
      writable(a).set(rec.savedPos[i], r.start * 3); a.addUpdateRange(r.start * 3, r.count * 3); a.needsUpdate = true;
    });
    rec.saved = null; rec.savedPos = null;
  }
  // ------------------------------------------------------------------ lights
  _pools() {
    const lp = this.ctx.lampPools; if (!lp) return null;
    const list = Array.isArray(lp) ? lp : [lp];
    if (!this._poolMaps || this._poolMaps.src !== lp || this._poolMaps.n !== list.length || this._poolMaps.list.some((p, i) => p.im !== list[i] || p.count !== list[i].count)) {
      this._poolMaps = { src: lp, n: list.length, list: list.filter(Boolean).map(im => {
        const a = im.instanceMatrix.array, map = new Map();
        for (let i = 0; i < im.count; i++) { const k = cellKey(Math.round(a[i * 16 + 12] * 5), Math.round(a[i * 16 + 14] * 5)); const l = map.get(k); if (l) l.push(i); else map.set(k, [i]); }
        return { im, map, count: im.count };
      }) };
    }
    return this._poolMaps.list;
  }
  _lightsOff(rec) {
    if (!rec.lamps.length) return;
    rec.lampSaved = []; rec.offLights = [];
    const pools = this._pools();
    for (const L of rec.lamps) {
      L.out = true;
      if (pools) for (const p of pools) {
        const a = p.im.instanceMatrix.array, ix = Math.round(L.x * 5), iz = Math.round(L.z * 5);
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
          const l = p.map.get(cellKey(ix + di, iz + dj)); if (!l) continue;
          for (const i of l) {
            if (Math.hypot(a[i * 16 + 12] - L.x, a[i * 16 + 14] - L.z) > 0.15) continue;
            p.im.getMatrixAt(i, _m); rec.lampSaved.push({ im: p.im, idx: i, m: _m.clone() }); hideInstance(p.im, i, _m);
          }
        }
      }
      for (const e of this._sceneLights()) {
        if (!e.l.visible || Math.hypot(e.l.position.x - L.x, e.l.position.z - L.z) > 3) continue;
        e.l.visible = false; rec.offLights.push(e.l);
      }
    }
  }
  _lightsOn(rec) {
    for (const L of rec.lamps) L.out = false;
    if (rec.lampSaved) for (const s of rec.lampSaved) { s.im.setMatrixAt(s.idx, s.m); s.im.instanceMatrix.needsUpdate = true; }
    if (rec.offLights) for (const l of rec.offLights) l.visible = true;
    rec.lampSaved = null; rec.offLights = null;
  }
  _sceneLights() {                                          // real Point/SpotLights near lamps (collected every 10 s at most)
    if (this._lights && this.time - this._lights.t < 10) return this._lights.list;
    const list = [];
    // (not the effect lights - src/fxlights.js shows and hides them as a set; one switched off here would make a lighting
    //  set-up nothing was compiled for)
    this.ctx.scene?.traverse?.(o => { if ((o.isPointLight || o.isSpotLight) && !o.userData.fxLight) list.push({ l: o }); });
    this._lights = { t: this.time, list };
    return list;
  }
  // ------------------------------------------------------------------ bodies
  _body(rec, obj) {
    if (this.active.length >= TUNE.maxActive) this._freezeAt(0);           // budget: the oldest settles and freezes
    const b = this.pool.pop() || new Body();
    b.reset(); b.rec = rec; b.obj = obj; rec.body = b;
    this.active.push(b);
    return b;
  }
  _looseShape(b, rec) {
    const d = rec.dims;
    b.com.set((d.min.x + d.max.x) / 2, (d.min.y + d.max.y) / 2, (d.min.z + d.max.z) / 2);
    b.ext.set(Math.max(0.05, (d.max.x - d.min.x) / 2), Math.max(0.05, (d.max.y - d.min.y) / 2), Math.max(0.05, (d.max.z - d.min.z) / 2));
    b.m = rec.K.mass || 50;
    b.e = rec.K.mat === 'plastic' ? 0.35 : 0.22; b.mu = rec.K.mat === 'plastic' ? 0.45 : 0.55;
    b.rad = Math.min(0.5, Math.max(b.ext.x, b.ext.z)); b.gx = 1e9; b.gz = 1e9;
    setInertia(b);
  }
  _initLoose(b, rec, veh, sp, mass, dx, dz) {
    b.mode = LOOSE;
    this._looseShape(b, rec);
    b.q.setFromAxisAngle(UP, rec.ry);
    _t.copy(b.com).applyQuaternion(b.q); b.p.set(rec.x, rec.y, rec.z).add(_t);
    const M = mass * 1000, share = 1.35 * M / (M + b.m);
    // lateral: what the corner of the bumper does (props hit off-centre go sideways a little)
    const rx = rec.x - veh.x, rz = rec.z - veh.z, lx = dz, lz = -dx, off = rx * lx + rz * lz;
    const lat = clamp(off / ((veh.wid || 1.9) / 2 + 0.5), -1, 1) * sp * 0.3;
    let vx = dx * sp * share + lx * lat, vz = dz * sp * share + lz * lat;
    const hs = Math.hypot(vx, vz); if (hs > 28) { vx *= 28 / hs; vz *= 28 / hs; }
    b.v.set(vx, Math.min(7, 1.2 + sp * 0.18) * (0.7 + 0.6 * this.rnd()), vz);
    const spin = clamp(sp / Math.max(0.4, b.ext.y * 2), 0, 14) * (0.8 + 0.4 * this.rnd());
    b.w.set(dz * spin, (this.rnd() - 0.5) * 5, -dx * spin);
    b.kickCd = 0.3;
    b.impactCd = 0.3;                // the hit itself already made its noise: no ground-impact sound as it digs in and lifts
  }
  _initTopple(b, rec, veh, sp, dx, dz) {
    b.mode = TOPPLE;
    // falls away from the car: its travel direction, bent by where on the bumper the prop was hit
    const rx = rec.x - veh.x, rz = rec.z - veh.z, lx = dz, lz = -dx, off = rx * lx + rz * lz;
    const push = clamp(off / ((veh.wid || 1.9) / 2 + 0.6), -1, 1) * 0.45;
    let fx = dx + lx * push, fz = dz + lz * push; const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    b.dx = fx; b.dz = fz;
    b.axis.set(fz, 0, -fx);                                   // rotating +Y about this axis tips it towards (fx, fz)
    b.base.set(rec.x, rec.y, rec.z);
    const L = Math.max(0.6, rec.dims.max.y);
    b.L = L;
    const tree = rec.K.mat === 'tree';
    b.th = 0.02;
    b.om = clamp(1.25 * sp / Math.max(1.2, L * 0.55), 0.8, 7) * (tree ? 0.6 : 1);
    b.svx = fx * sp * (tree ? 0.05 : 0.22); b.svz = fz * sp * (tree ? 0.05 : 0.22);
    const slide = Math.hypot(b.svx, b.svz) / 5;              // total base slide: it decays at 5/s (see _stepTopple)
    // lean against a wall if one is in the way (buildings are boxes/polygons in world.col): find the wall face along
    // the fall direction (coarse march, then bisection), rest the pole's side on it; a leaning pole's base stays put.
    // The search reaches past L by the slide, so a pole whose base skids forward stops with its tip at the wall.
    let thRest = Math.PI / 2 - 0.02;
    const col = this.ctx.col;
    if (col && typeof col.pointBlocked === 'function') {
      const py = rec.y + 1;
      let hit = -1;
      for (let d = 0.3; d < L + slide + 0.3; d += 0.3) if (col.pointBlocked(rec.x + fx * d, py, rec.z + fz * d)) { hit = d; break; }
      if (hit > 0) {
        let lo = hit - 0.3, hi = hit;
        for (let it = 0; it < 6; it++) { const mid = (lo + hi) / 2; if (col.pointBlocked(rec.x + fx * mid, py, rec.z + fz * mid)) hi = mid; else lo = mid; }
        const d = lo - 0.12;                                      // less the pole's own radius
        if (d < L) { thRest = d > 0.05 ? Math.max(0.2, Math.asin(d / L)) : 0.2; b.svx = 0; b.svz = 0; }
        else if (slide > 1e-6) { const k = clamp((d - L) / slide, 0, 1); b.svx *= k; b.svz *= k; }
      }
    }
    b.thRest = thRest;
    // An overhanging arm or head (street-light outreach, mast arm, sign plate) would end up buried in the ground if it
    // pointed along the fall, or sticking up if it pointed back at the car. The pole twists about its own axis as it
    // goes over, so the arm lands flat on whichever side it is nearer to (_pose eases the twist in with the angle).
    const D = rec.dims, ox = (D.min.x + D.max.x) / 2, oz = (D.min.z + D.max.z) / 2;
    b.yaw0 = rec.ry; b.twist = 0;
    if (ox * ox + oz * oz > 0.0625) {
      const psi = rec.ry + Math.atan2(ox, oz), gam = Math.atan2(fx, fz);
      const t1 = wrapPi(gam + Math.PI / 2 - psi), t2 = wrapPi(gam - Math.PI / 2 - psi);
      b.twist = Math.abs(t1) <= Math.abs(t2) ? t1 : t2;
    }
    b.lift = tree ? 0.12 : 0.07;
  }
  _pose(b) {
    const o = b.obj; if (!o) return;
    if (b.mode === TOPPLE) {
      const k = b.th > 0 ? (b.th < 1.5508 ? b.th / 1.5508 : 1) : 0, e = k * k * (3 - 2 * k);   // twist eased in to lying flat
      _q2.setFromAxisAngle(UP, b.yaw0 + b.twist * e);
      _q.setFromAxisAngle(b.axis, b.th); o.quaternion.multiplyQuaternions(_q, _q2);
      o.position.set(b.base.x + b.slide.x, b.base.y + b.lift * Math.sin(b.th), b.base.z + b.slide.z);
    } else {
      o.quaternion.copy(b.q);
      _t.copy(b.com).applyQuaternion(b.q); o.position.subVectors(b.p, _t);
    }
  }
  _stepTopple(b) {
    const h = FR.h;                                           // substep via FR (a double parameter would be boxed per call)
    const L = b.L;
    const alpha = (1.5 * G / L) * Math.sin(b.th) - 0.3 * b.om;     // uniform rod about its base, a little hinge friction
    b.om += alpha * h; b.th += b.om * h;
    b.slide.x += b.svx * h; b.slide.z += b.svz * h;
    const f = Math.max(0, 1 - 5 * h); b.svx *= f; b.svz *= f;
    if (b.th < 0) { b.th = 0; b.om = Math.abs(b.om) * 0.3 + 0.3; }
    if (b.th >= b.thRest) {
      b.th = b.thRest;
      if (!b.landed) { b.landed = true; this._landed(b); }
      b.om = -Math.abs(b.om) * 0.18;
      if (Math.abs(b.om) < 0.35) { b.om = 0; b.svx = 0; b.svz = 0; return true; }
    }
    if (!Number.isFinite(b.th) || !Number.isFinite(b.slide.x) || !Number.isFinite(b.slide.z)) { b.th = b.thRest; b.slide.set(0, 0, 0); return true; }
    return false;
  }
  _landed(b) {
    const rec = b.rec, K = rec.K, L = b.L, s = Math.sin(b.th), c = Math.cos(b.th);
    const tx = b.base.x + b.slide.x + b.dx * s * L, tz = b.base.z + b.slide.z + b.dz * s * L, ty = b.base.y + c * L;
    const gy = this._gy(tx, tz, rec.y);
    if (K.mat === 'tree') {
      const mx = b.base.x + b.dx * s * L * 0.72, mz = b.base.z + b.dz * s * L * 0.72;
      for (let k = 0; k < 90; k++) this.bits.emit(mx + (this.rnd() - 0.5) * 3, b.base.y + c * L * 0.72 + 0.4 + this.rnd() * 1.5, mz + (this.rnd() - 0.5) * 3,
        (this.rnd() - 0.5) * 3, 1 + this.rnd() * 2.5, (this.rnd() - 0.5) * 3, 0.24 + this.rnd() * 0.12, 0.42 + this.rnd() * 0.15, 0.16, 0.1, 2 + this.rnd() * 2, gy + 0.02, PK.leaf, 1);
      this.audio.wood(mx, mz, 1, true); this.audio.rustle(mx, mz);
    } else {
      this.audio.clang(tx, tz, clamp(700 / (L + 1), 90, 400), 0.9);
      this._sparks(tx, Math.max(gy + 0.05, ty), tz, b.dx, b.dz, 6, 16);
      if (K.head === 'glass') for (let k = 0; k < 30; k++) this.bits.emit(tx, gy + 0.3, tz, (this.rnd() - 0.5) * 4, 1 + this.rnd() * 2, (this.rnd() - 0.5) * 4,
        0.85, 0.9, 0.95, 0.03 + this.rnd() * 0.03, 1 + this.rnd(), gy + 0.01, PK.debris, 0.9);
      if (K.head === 'glass') this.audio.glass(tx, tz, 0.5);
    }
    if (this.ctx.player && this.ctx.player.driving && Math.hypot(tx - this.ctx.player.x, tz - this.ctx.player.z) < 12) this.ctx.shake?.(Math.min(0.2, L * 0.015));
  }
  _stepLoose(b) {
    const h = FR.h;
    const p = b.p, v = b.v, w = b.w, q = b.q, ex = b.ext;
    if (b.kickCd > 0) b.kickCd -= h;
    if (b.impactCd > 0) b.impactCd -= h;
    v.y -= G * h;
    p.x += v.x * h; p.y += v.y * h; p.z += v.z * h;
    // q += 0.5 h (w, 0) q, renormalised (written straight into the fields: b.q is not attached to an Object3D)
    {
      const qx = q._x, qy = q._y, qz = q._z, qw = q._w, wx = w.x, wy = w.y, wz = w.z, hh = 0.5 * h;
      const nx = qx + hh * (wx * qw + wy * qz - wz * qy), ny = qy + hh * (wy * qw + wz * qx - wx * qz);
      const nz = qz + hh * (wz * qw + wx * qy - wy * qx), nw = qw - hh * (wx * qx + wy * qy + wz * qz);
      const il = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
      q._x = nx * il; q._y = ny * il; q._z = nz * il; q._w = nw * il;
      const d = 1 / (1 + 0.15 * h); w.x *= d; w.y *= d; w.z *= d;
    }
    rotOf(q);
    // ground height, re-sampled when the body has moved 0.4 m
    if ((p.x > b.gx ? p.x - b.gx : b.gx - p.x) + (p.z > b.gz ? p.z - b.gz : b.gz - p.z) > 0.4) { b.gx = p.x; b.gz = p.z; b.gy = this._gy(p.x, p.z, b.rec.y); }
    const gy = b.gy;
    // lowest corner of the box (closed form: each local axis signed against its world-y component)
    const ax = RM[3] > 0 ? -ex.x : ex.x, ay = RM[4] > 0 ? -ex.y : ex.y, az = RM[5] > 0 ? -ex.z : ex.z;
    const rx = RM[0] * ax + RM[1] * ay + RM[2] * az, ry = RM[3] * ax + RM[4] * ay + RM[5] * az, rz = RM[6] * ax + RM[7] * ay + RM[8] * az;
    b.contact = false;
    const pen = gy - (p.y + ry);
    if (pen > 0) {
      p.y += pen; b.contact = true;
      // contact point velocity v + w x r
      const vcy = v.y + (w.z * rx - w.x * rz);
      if (vcy < 0) {
        if (vcy < -2.5 && b.impactCd <= 0) { b.impactCd = 0.25; this.audio.hit(b.rec.K.mat, p.x, p.z, clamp(-vcy / 8, 0.2, 0.8)); }
        const e = vcy < -0.8 ? b.e : 0;
        SC[0] = rx; SC[1] = ry; SC[2] = rz; SC[3] = 0; SC[4] = 1; SC[5] = 0; effInvMass(b);
        const jn = -(1 + e) * vcy / SC[6];
        SC[4] = jn; applyImpulse(b);
        // Coulomb friction at the contact
        const vcx = v.x + (w.y * rz - w.z * ry), vcz = v.z + (w.x * ry - w.y * rx), vt = Math.sqrt(vcx * vcx + vcz * vcz);
        if (vt > 1e-4) {
          const tx = -vcx / vt, tz = -vcz / vt;
          SC[3] = tx; SC[4] = 0; SC[5] = tz; effInvMass(b);
          let jt = vt / SC[6]; const jmax = b.mu * jn; if (jt > jmax) jt = jmax;
          SC[3] = tx * jt; SC[5] = tz * jt; applyImpulse(b);
        }
      }
      const f = 1 / (1 + 0.8 * h); v.x *= f; v.z *= f;
      const fw = 1 / (1 + 2.5 * h); w.x *= fw; w.y *= fw; w.z *= fw;
    }
    // walls (buildings, other street furniture, parked cars)
    const col = this.ctx.col;
    if (col) {
      _pp.x = p.x; _pp.z = p.z;
      const hy = p.y - gy;
      if (col.resolve(_pp, b.rad, hy > 0 ? hy : 0) && Number.isFinite(_pp.x) && Number.isFinite(_pp.z)) {
        let nx = _pp.x - p.x, nz = _pp.z - p.z; const nl = Math.sqrt(nx * nx + nz * nz);
        p.x = _pp.x; p.z = _pp.z;
        if (nl > 1e-6) { nx /= nl; nz /= nl; const vn = v.x * nx + v.z * nz; if (vn < 0) { v.x -= 1.3 * vn * nx; v.z -= 1.3 * vn * nz; w.x *= 0.7; w.y *= 0.7; w.z *= 0.7; } }
      }
    }
    if (!(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && Number.isFinite(q._x) && Number.isFinite(q._w) && Number.isFinite(w.x + w.y + w.z) && Number.isFinite(v.x + v.y + v.z))) {
      p.set(b.rec.x, b.rec.y + b.ext.y, b.rec.z); v.set(0, 0, 0); w.set(0, 0, 0); q.setFromAxisAngle(UP, b.rec.ry);
      return true;
    }
    // settle: slow and on the ground for a moment
    if (b.contact && v.x * v.x + v.y * v.y + v.z * v.z < 0.2 && w.x * w.x + w.y * w.y + w.z * w.z < 1) b.restT += h; else b.restT = Math.max(0, b.restT - h * 0.5);
    return b.restT > 0.4;
  }
  _restPose(b) {                                              // lie exactly on the face that is (nearly) down
    const q = b.q; let best = 0, by = Infinity;
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let i = 0; i < 3; i++) for (const sg of [-1, 1]) {
      _t.set(axes[i][0] * sg, axes[i][1] * sg, axes[i][2] * sg).applyQuaternion(q);
      if (_t.y < by) { by = _t.y; best = i * 2 + (sg > 0 ? 1 : 0); _v2.copy(_t); }
    }
    _q.setFromUnitVectors(_v2.normalize(), DOWN); q.premultiply(_q).normalize();
    const e = [b.ext.x, b.ext.y, b.ext.z][best >> 1];
    const gy = this._gy(b.p.x, b.p.z, b.rec.y);
    b.p.y = gy + e; b.v.set(0, 0, 0); b.w.set(0, 0, 0);
  }
  _freezeAt(i) {
    const b = this.active[i]; if (!b) return;
    const A = this.active; for (let j = i; j < A.length - 1; j++) A[j] = A[j + 1]; A.length--;
    const rec = b.rec;
    if (b.mode === TOPPLE) {
      if (!b.landed) { b.th = b.thRest; b.landed = true; }
      b.th = b.thRest;
    } else if (b.mode === LOOSE) this._restPose(b);
    this._pose(b);
    const o = b.obj;
    if (o) { o.updateMatrix(); o.matrixAutoUpdate = false; o.updateMatrixWorld?.(true); }
    if (rec) {
      rec.body = null; rec.frozen = true;
      if (rec.sc) {                                         // a Lime scooter: it just lies where it landed
        const sc = rec.sc, e = _v.set(0, 0, 1).applyQuaternion(b.q);
        sc.x = o.position.x; sc.z = o.position.z; sc.ry = Math.atan2(e.x, e.z); sc.fallen = true;
        if (o) o.matrixAutoUpdate = true;
        this.ctx.placeScooter?.(sc);
      }
    }
    b.reset(); this.pool.push(b);
    this.counters.frozen++;
  }
  // ------------------------------------------------------------------ effects
  _sparks(x, y, z, dx, dz, sp, n) {
    for (let k = 0; k < n; k++) {
      const a = this.rnd() * 6.283, r = 1 + this.rnd() * 3;
      this.sparks.emit(x, y, z, dx * sp * 0.35 + Math.cos(a) * r, 1 + this.rnd() * 3, dz * sp * 0.35 + Math.sin(a) * r,
        1, 0.62 + this.rnd() * 0.25, 0.25, 0.04 + this.rnd() * 0.04, 0.25 + this.rnd() * 0.5, y - 0.45, PK.spark, 1);
    }
  }
  _bitsBurst(x, y, z, dx, dz, sp, n, r, g, b, size) {
    const gy = this._gy(x, z, y - 0.5);
    for (let k = 0; k < n; k++) this.bits.emit(x, y, z, dx * sp * 0.4 + (this.rnd() - 0.5) * 3, 1 + this.rnd() * 2.5, dz * sp * 0.4 + (this.rnd() - 0.5) * 3,
      r * (0.8 + this.rnd() * 0.4), g * (0.8 + this.rnd() * 0.4), b * (0.8 + this.rnd() * 0.4), size, 0.8 + this.rnd(), gy + 0.01, PK.debris, 1);
  }
  _startSpray(rec) {
    const s = { rec, x: rec.x, y: rec.y + 0.25, z: rec.z, gy: rec.y + 0.01, t: TUNE.sprayTime, acc: 0 };
    rec.spray = s; this.sprays.push(s);
    this.audio.water(rec.x, rec.z, TUNE.sprayTime);
  }
  // ------------------------------------------------------------------ respawn
  _visible(x, y, z, r) {
    const cam = this.ctx.camera; if (!cam || !cam.projectionMatrix) return false;
    if (this._frFrame !== this.frame) {
      this._frFrame = this.frame;
      cam.updateMatrixWorld?.();
      _m2.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); _fr.setFromProjectionMatrix(_m2);
    }
    _sph.center.set(x, y, z); _sph.radius = r;
    return _fr.intersectsSphere(_sph);
  }
  _tryRespawn(rec, early) {
    if (early ? rec.body || this.time - rec.tKnock < 5 : this.time - rec.tKnock < TUNE.respawnAfter) return false;
    const pl = this.ctx.player, R = early ? TUNE.earlyRespawnDist : TUNE.respawnDist;
    const o = rec.standin, h = rec.dims ? Math.max(1, rec.dims.max.y) : 3;
    if (pl) {
      if (Math.hypot(pl.x - rec.x, pl.z - rec.z) < R) return false;
      if (o && Math.hypot(pl.x - o.position.x, pl.z - o.position.z) < R) return false;
    }
    if (this._visible(rec.x, rec.y + h / 2, rec.z, h / 2 + 1)) return false;
    if (o && this._visible(o.position.x, o.position.y + 0.5, o.position.z, h + 1)) return false;
    this.respawn(rec);
    return true;
  }
  respawn(rec) {
    if (!rec.down) return;
    const ctx = this.ctx;
    if (rec.body) { const i = this.active.indexOf(rec.body); if (i >= 0) { const b = this.active[i]; for (let j = i; j < this.active.length - 1; j++) this.active[j] = this.active[j + 1]; this.active.length--; b.reset(); this.pool.push(b); } rec.body = null; }
    this._unhide(rec);
    if (rec.glassIms) {
      const l = this._glass.get(rec.stream);
      if (l) { const i = l.indexOf(rec); if (i >= 0) l.splice(i, 1); if (!l.length) this._glass.delete(rec.stream); }
      this._writePacked(rec.stream, rec.pi, rec.glassIms); rec.glassIms = null;
    }
    this._lightsOn(rec);
    if (rec.K.signal && rec.meta) rec.meta.knocked = false;
    if (rec.spray) { const i = this.sprays.indexOf(rec.spray); if (i >= 0) { this.sprays[i] = this.sprays[this.sprays.length - 1]; this.sprays.length--; } rec.spray = null; }
    if (rec.standin) {
      ctx.scene?.remove(rec.standin);
      if (rec.ownStandinGeo) rec.standin.traverse(o => { if (o.isMesh) o.geometry.dispose(); });
      rec.standin = null; rec.ownStandinGeo = false;
    }
    rec.down = false; rec.frozen = false; rec.glassBroken = false;
    const i = this.down.indexOf(rec); if (i >= 0) { for (let j = i; j < this.down.length - 1; j++) this.down[j] = this.down[j + 1]; this.down.length--; }
    // colliders come back once every prop sharing them is standing again
    for (const slot of rec.slots) {
      if (slot.live || !slot.users.every(u => !u.down)) continue;
      const n = readdCollider(ctx.col, slot.o);
      if (n) { slot.o = n; slot.live = true; }
    }
    rec.shapes = shapesOf(rec);
    this.counters.respawned++;
  }
  respawnAll() { while (this.down.length) this.respawn(this.down[0]); }
  // ------------------------------------------------------------------ debug / stats
  // __game.knock.debugKnock(x, z): knock the nearest knockable prop as if hit by a car doing `kmh` (heading towards it)
  debugKnock(x, z, kmh = 50, heavy = false) {
    let best = null, bd = 6;
    for (const r of this.recs) { if (r.down) continue; const d = Math.hypot(r.x - x, r.z - z); if (d < bd) { bd = d; best = r; } }
    if (!best) return null;
    const hd = Math.atan2(best.x - x, best.z - z) || 0;
    const veh = { x: best.x - Math.sin(hd) * 2.6, z: best.z - Math.cos(hd) * 2.6, heading: hd, v: kmh * KMH, len: 4.6, wid: 1.9, profile: { mass: heavy ? 12 : 1.5 } };
    if (best.K.cls === 'shelter') this._shatter(best, veh, Math.sin(hd), Math.cos(hd));
    else this.knock(best, veh, veh.v, massOf(veh), Math.sin(hd), Math.cos(hd));
    return best;
  }
  stats() {
    const byKind = {};
    for (const r of this.reg.recs) { const e = byKind[r.k] ||= { registered: 0, stream: 0, inst: 0, batch: 0, unbound: 0 }; e.registered++; if (r.bound) e[r.bound] = (e[r.bound] || 0) + 1; else e.unbound++; }
    for (const [k, P] of this.procPools) byKind[k] = { registered: P.count, proc: P.count };
    return { byKind, bound: this.recs.length, active: this.active.length, down: this.down.length, sprays: this.sprays.length, sparks: this.sparks.alive, bits: this.bits.alive, ...this.counters };
  }
}

// ================================================================================================ geometry helpers
function hideInstance(im, idx, m) {                        // scale 0 in place (keeps the translation; bounds unchanged)
  const e = m.elements;
  _m2.makeScale(0, 0, 0); _m2.elements[12] = e[12]; _m2.elements[13] = e[13]; _m2.elements[14] = e[14];
  im.setMatrixAt(idx, _m2); im.instanceMatrix.needsUpdate = true;
}
export function readdCollider(col, o) {
  if (!col || !o) return null;
  if (o.t === 1) return col.addCircle(o.x, o.z, o.r, o.h);
  if (o.t === 0) return col.addBox(o.x0, o.x1, o.z0, o.z1, o.h, o.y0);
  if (o.t === 2 && typeof col.addPoly === 'function') { const ring = []; for (let i = 0; i < o.n; i++) ring.push([o.xs[i], o.zs[i]]); return col.addPoly(ring, o.h, o.y0); }
  return null;
}
// Footprint used for the look-ahead: the prop's own colliders (circles, oriented rectangles), else a small circle.
function shapesOf(rec) {
  const out = [];
  for (const s of rec.slots) {
    const o = s.o;
    if (o.t === 1) out.push({ c: 1, x: o.x, z: o.z, r: o.r });
    else if (o.t === 0) out.push({ c: 2, x: (o.x0 + o.x1) / 2, z: (o.z0 + o.z1) / 2, ux: 1, uz: 0, hl: (o.x1 - o.x0) / 2, hw: (o.z1 - o.z0) / 2 });
    else if (o.t === 2) {
      // oriented rectangle from the longest edge
      let bi = 0, bl = -1;
      for (let i = 0; i < o.n; i++) { const l = Math.hypot(o.ex[i], o.ez[i]); if (l > bl) { bl = l; bi = i; } }
      const ux = o.ex[bi] / (bl || 1), uz = o.ez[bi] / (bl || 1);
      let cx = 0, cz = 0; for (let i = 0; i < o.n; i++) { cx += o.xs[i] / o.n; cz += o.zs[i] / o.n; }
      let hl = 0, hw = 0;
      for (let i = 0; i < o.n; i++) { const dx = o.xs[i] - cx, dz = o.zs[i] - cz; hl = Math.max(hl, Math.abs(dx * ux + dz * uz)); hw = Math.max(hw, Math.abs(-dx * uz + dz * ux)); }
      out.push({ c: 2, x: cx, z: cz, ux, uz, hl, hw });
    }
  }
  if (!out.length) out.push({ c: 1, x: rec.x, z: rec.z, r: rec.K.r || (rec.K.cls === 'topple' ? 0.12 : 0.3) });
  return out;
}
// Does the look-ahead box LA (vehicle frame: along a0..a1, across +-hw) touch the circle (LA.px, LA.pz, LA.pr)?
function pointTouches() {
  const dx = LA.px - LA.x, dz = LA.pz - LA.z, a = dx * LA.fx + dz * LA.fz, c = dx * LA.fz - dz * LA.fx, a0 = LA.a0, a1 = LA.a1, hw = LA.hw;
  const ca = a < a0 ? a0 : a > a1 ? a1 : a, cc = c < -hw ? -hw : c > hw ? hw : c;
  return (a - ca) * (a - ca) + (c - cc) * (c - cc) < LA.pr * LA.pr;
}
// Does LA touch any of a prop's shapes (circles, oriented rectangles)?
function touches(shapes) {
  const vx = LA.x, vz = LA.z, fx = LA.fx, fz = LA.fz, a0 = LA.a0, a1 = LA.a1, hw = LA.hw;
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    if (s.c === 1) {
      const dx = s.x - vx, dz = s.z - vz, a = dx * fx + dz * fz, c = dx * fz - dz * fx;
      const ca = a < a0 ? a0 : a > a1 ? a1 : a, cc = c < -hw ? -hw : c > hw ? hw : c;
      if ((a - ca) * (a - ca) + (c - cc) * (c - cc) < s.r * s.r) return true;
      continue;
    }
    // SAT: look-ahead box (centre along (a0+a1)/2) vs the oriented rectangle
    const am = (a0 + a1) / 2, ah = (a1 - a0) / 2;
    const dx = s.x - (vx + fx * am), dz = s.z - (vz + fz * am);
    const ux = s.ux, uz = s.uz;
    let sep = false;
    for (let k = 0; k < 4 && !sep; k++) {
      const nx = k === 0 ? fx : k === 1 ? fz : k === 2 ? ux : -uz, nz = k === 0 ? fz : k === 1 ? -fx : k === 2 ? uz : ux;
      const pa = fx * nx + fz * nz, pb = fz * nx - fx * nz, qa = ux * nx + uz * nz, qb = -uz * nx + ux * nz;
      const ra = ah * (pa < 0 ? -pa : pa) + hw * (pb < 0 ? -pb : pb);
      const rb = s.hl * (qa < 0 ? -qa : qa) + s.hw * (qb < 0 ? -qb : qb);
      const d = dx * nx + dz * nz;
      if ((d < 0 ? -d : d) > ra + rb) sep = true;
    }
    if (!sep) return true;
  }
  return false;
}
