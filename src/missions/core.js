// Mission runtime: the state machine every mission runs inside. PURE: no DOM, no three.js, no fetch.
// The browser (src/missions/index.js) and the Node test (tools/test_missions.mjs) both drive it through an `env`
// object, so every mission can be simulated headless with fake inputs.
//
//   const sys = new MissionSystem({ defs: MISSIONS, env, storage: localStorage, clock: () => Date.now() });
//   sys.start('schooner'); sys.update(dt); sys.key('Space'); sys.abandon();
//
// A mission definition (src/missions/m_*.js) looks like:
//   { id, title, blurb, icon, color, difficulty 1..3, pay: {base, speed, style}, cooldown (s), vehicle?: bool,
//     giver: {name, role, look}, where: {giver: spec, ...more named location specs (see locate.js)},
//     needs?(env) -> '' | 'reason it cannot start',
//     start(m), update(m, dt), key?(m, code) -> consumed?, end?(m, ok), bot?(m, sim) (Node autopilot) }
// `m` is a MissionRun (below): objective / waypoint / timer / meter / counter / spawn / npc / say / pass / fail.

export const WALK_CODES = Object.freeze([3, 4, 5, 11, 12, 13]);   // footpath, plaza, grass, path, mall, garden
export const ROAD_CODES = Object.freeze([2]);
export const PAY_MIN = 20, PAY_MAX = 150;
export const STORE_KEY = 'brisvegas.missions.v1';

export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const dist2 = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
/** Small deterministic PRNG (mulberry32). */
export function makeRng(seed = 1) {
  let s = seed >>> 0;
  const r = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.range = (a, b) => a + r() * (b - a);
  r.int = (a, b) => Math.floor(a + r() * (b - a + 1));
  r.pick = arr => arr[Math.floor(r() * arr.length)];
  return r;
}
/** Angle wrap to (-PI, PI]. */
export function wrapAngle(a) { while (a > Math.PI) a -= Math.PI * 2; while (a <= -Math.PI) a += Math.PI * 2; return a; }

/** Cash for a finished mission: base + speed*pay.speed + style*pay.style, rounded, clamped to $20..$150. */
export function payout(def, speed, style) {
  const p = def.pay || { base: 30, speed: 0, style: 0 };
  const sb = Math.round(clamp(speed) * (p.speed || 0)), yb = Math.round(clamp(style) * (p.style || 0));
  const total = Math.max(PAY_MIN, Math.min(PAY_MAX, Math.round(p.base) + sb + yb));
  return { base: Math.round(p.base), speedBonus: sb, styleBonus: yb, total };
}
export function payRange(def) { return [payout(def, 0, 0).total, payout(def, 1, 1).total]; }

// ------------------------------------------------------------------ persistence (localStorage-like, every access guarded)
export class Progress {
  constructor(storage, key = STORE_KEY) {
    this.storage = storage || null; this.key = key;
    this.data = { v: 1, missions: {}, unlocks: {}, earned: 0, prefs: {} };
    this.load();
  }
  load() {
    try {
      const raw = this.storage && this.storage.getItem(this.key);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d && d.v === 1) this.data = { missions: {}, unlocks: {}, earned: 0, prefs: {}, ...d };
    } catch { /* private mode / corrupt save: start fresh */ }
  }
  save() { try { this.storage && this.storage.setItem(this.key, JSON.stringify(this.data)); } catch { /* quota / blocked */ } }
  rec(id) {
    let r = this.data.missions[id];
    if (!r) r = this.data.missions[id] = { plays: 0, wins: 0, fails: 0, best: 0, bestTime: 0, lastEnd: 0, lastWin: 0, earned: 0 };
    return r;
  }
  unlock(name) { if (!this.data.unlocks[name]) { this.data.unlocks[name] = true; this.save(); return true; } return false; }
  has(name) { return !!this.data.unlocks[name]; }
  pref(name, v) { if (v !== undefined) { this.data.prefs[name] = v; this.save(); } return this.data.prefs[name]; }
}

// ------------------------------------------------------------------ one running mission
export class MissionRun {
  constructor(sys, def, loc) {
    this.sys = sys; this.env = sys.env; this.def = def; this.loc = loc;
    this.player = sys.env.player;
    this.t = 0; this.phase = 'start'; this.phaseT = 0;
    this.state = 'running';       // running | passed | failed
    this.data = {};
    this.rng = makeRng((sys.seed++ * 7919 + def.id.length * 131) >>> 0);
    this.hud = { objective: '', sub: '', timer: null, meter: null, meter2: null, counter: null, waypoint: null, blips: [], hint: '' };
    this.handles = new Set();
    this.timers = [];
    this.styleAcc = 0; this.styleMax = 0; this.notes = [];
    this.stats = {};               // free-form numbers the result screen can show
  }
  // --- flow
  setPhase(p) { this.phase = p; this.phaseT = 0; if (this.env.log) this.env.log(`[${this.def.id}] phase ${p}`); }
  objective(text, sub = '') { this.hud.objective = text; this.hud.sub = sub; }
  hint(text) { this.hud.hint = text || ''; }
  // --- waypoint (one main target, drawn on the maps + as a beam in the world)
  waypoint(x, z, r = 5, label = '', opts = {}) {
    this.hud.waypoint = { x, z, r, label, road: !!opts.road, color: opts.color || null };
    if (this.env.onWaypoint) this.env.onWaypoint(this.hud.waypoint, this);
    return this.hud.waypoint;
  }
  clearWaypoint() { this.hud.waypoint = null; }
  distTo(x, z) { return Math.hypot(this.player.x - x, this.player.z - z); }
  near(x, z, r) { return this.distTo(x, z) <= r; }
  atWaypoint(r) { const w = this.hud.waypoint; return !!w && this.near(w.x, w.z, r ?? w.r); }
  /** Extra map blips: [{x, z, kind, color, label}] (the array is read by the map each frame; missions may keep one
   *  array and mutate it in place, see syncBlips). */
  blips(list) { this.hud.blips = list || []; }
  /** Allocation-free blips: one blip object per source item, reused; `keep(item)` filters, `fill(blip, item)` updates. */
  syncBlips(items, keep, fill) {
    const out = this.hud.blips === this._blipArr ? this._blipArr : (this._blipArr = []);
    this.hud.blips = out;
    let n = 0;
    for (const it of items) {
      if (!keep(it)) continue;
      const b = out[n] || (out[n] = { x: 0, z: 0, kind: '', color: '#fff', label: '' });
      fill(b, it); n++;
    }
    out.length = n;
  }
  // --- timers / bars / counters
  timer(secs, label = 'TIME', onExpire = 'Out of time!') { this.hud.timer = { left: secs, total: secs, label, onExpire }; }
  stopTimer() { const t = this.hud.timer; this.hud.timer = null; return t ? t.left : 0; }
  timeLeft() { return this.hud.timer ? this.hud.timer.left : 0; }
  // HUD setters reuse their objects: missions call them every frame
  meter(label, v, color = '#f2c418', text = '') { const o = this.hud.meter || (this.hud.meter = {}); o.label = label; o.v = clamp(v); o.color = color; o.text = text; }
  meter2(label, v, color = '#6fd0ff', text = '') { const o = this.hud.meter2 || (this.hud.meter2 = {}); o.label = label; o.v = clamp(v); o.color = color; o.text = text; }
  clearMeters() { this.hud.meter = null; this.hud.meter2 = null; }
  counter(label, n, of) { const o = this.hud.counter || (this.hud.counter = {}); o.label = label; o.n = n; o.of = of; }
  after(secs, fn) { this.timers.push({ t: secs, fn }); }
  // --- presentation
  say(lineId, opts) { this.env.say && this.env.say(lineId, opts); }
  toast(text, secs = 2.2) { this.env.toast && this.env.toast(text, secs); }
  big(text, secs = 1.4, color) { this.env.big && this.env.big(text, secs, color); }
  sound(name, opts) { this.env.sound && this.env.sound(name, opts); }
  // --- world objects (auto-removed when the mission ends)
  track(h) { if (h) this.handles.add(h); return h; }
  release(h) { if (h && this.handles.delete(h)) { try { h.remove(); } catch (e) { this.env.log && this.env.log('remove failed ' + e); } } return null; }
  spawn(kind, params = {}) { return this.track(this.env.fx.spawn(kind, params)); }
  widget(kind, params = {}) { return this.track(this.env.ui.widget(kind, params)); }
  npc(opts) { return this.track(this.env.npc(opts)); }
  // --- scoring
  style(points, max = points, note = '') { this.styleAcc += points; this.styleMax += max; if (note) this.notes.push(note); }
  styleScore() { return this.styleMax > 0 ? clamp(this.styleAcc / this.styleMax) : 0.5; }
  note(text) { this.notes.push(text); }
  // --- ending
  pass(opts = {}) {
    if (this.state !== 'running') return;
    this.state = 'passed';
    this.sys._finish(this, true, opts);
  }
  fail(reason = 'Mission failed') {
    if (this.state !== 'running') return;
    this.state = 'failed';
    this.sys._finish(this, false, { reason });
  }
  // --- internals
  _tick(dt) {
    this.t += dt; this.phaseT += dt;
    const tm = this.hud.timer;
    if (tm) {
      tm.left -= dt;
      if (tm.left <= 0) {
        tm.left = 0; this.hud.timer = null;
        if (typeof tm.onExpire === 'function') tm.onExpire(this); else this.fail(tm.onExpire || 'Out of time!');
        if (this.state !== 'running') return;
      }
    }
    for (let i = this.timers.length - 1; i >= 0; i--) {
      const s = this.timers[i];
      s.t -= dt;
      if (s.t <= 0) { this.timers.splice(i, 1); s.fn(this); if (this.state !== 'running') return; }
    }
  }
  _cleanup() {
    for (const h of this.handles) { try { h.remove(); } catch (e) { this.env.log && this.env.log('cleanup failed ' + e); } }
    this.handles.clear();
    this.timers.length = 0;
  }
}

// ------------------------------------------------------------------ the system: givers, availability, cooldowns, payouts
export class MissionSystem {
  /**
   * defs: mission definitions. env: game adapter (see index.js / test). storage: localStorage-like or null.
   * locate(spec, def, key) -> {x, z, label, ok} resolves the `where` specs (see locate.js); injected so Node can use the real data.
   */
  constructor({ defs, env, storage = null, clock = () => Date.now(), locate }) {
    this.env = env; this.defs = defs; this.clock = clock;
    this.byId = new Map(defs.map(d => [d.id, d]));
    this.progress = new Progress(storage);
    this.run = null; this.last = null; this.seed = (clock() & 0xffff) || 1;
    this.listeners = [];
    this.loc = new Map();                // id -> {giver:{x,z,...}, key:{...}} resolved locations
    this.broken = new Map();             // id -> reason (a location did not resolve)
    for (const d of defs) {
      const out = {};
      for (const [k, spec] of Object.entries(d.where || {})) {
        const r = locate ? locate(spec, d, k) : spec;
        if (!r || !r.ok) { this.broken.set(d.id, `location "${k}" did not resolve`); if (r) out[k] = r; continue; }
        out[k] = r;
      }
      if (!out.giver) this.broken.set(d.id, 'no giver location');
      this.loc.set(d.id, out);
    }
  }
  on(fn) { this.listeners.push(fn); }
  emit(ev, a, b) { for (const f of this.listeners) { try { f(ev, a, b); } catch (e) { this.env.log && this.env.log('listener ' + e); } } }
  get active() { return !!this.run; }
  giver(id) { const l = this.loc.get(id); return l && l.giver; }
  /** {state: 'ready'|'cooldown'|'active'|'busy'|'locked', left (s), reason} */
  status(id) {
    const d = this.byId.get(id);
    if (!d) return { state: 'locked', left: 0, reason: 'unknown mission' };
    if (this.broken.has(id)) return { state: 'locked', left: 0, reason: this.broken.get(id) };
    if (this.run && this.run.def === d) return { state: 'active', left: 0, reason: '' };
    const need = d.needs ? d.needs(this.env) : '';
    if (need) return { state: 'locked', left: 0, reason: need };
    const r = this.progress.rec(id);
    const cd = (r.lastWin && r.lastWin === r.lastEnd ? (d.cooldown ?? 120) : 8) * 1000;
    const left = r.lastEnd ? Math.max(0, (r.lastEnd + cd - this.clock()) / 1000) : 0;
    if (left > 0) return { state: 'cooldown', left, reason: '' };
    if (this.run && !this.run.def.yields) return { state: 'busy', left: 0, reason: 'finish your current mission first' };
    return { state: 'ready', left: 0, reason: '' };
  }
  start(id) {
    const st = this.status(id);
    if (st.state !== 'ready') return false;
    const d = this.byId.get(id);
    // a `yields` mission (the first-ride welcome, m_first.js) steps aside quietly for any other job: no fail screen
    if (this.run && this.run.def.yields) this.stepAside(this.run);
    const m = new MissionRun(this, d, this.loc.get(id));
    this.run = m;
    const r = this.progress.rec(id); r.plays++; this.progress.save();
    this.emit('start', m);
    try { d.start(m); } catch (e) { this.env.log && this.env.log(`start ${id} threw ${e.stack || e}`); m.fail('Mission crashed on start'); }
    return this.run === m || m.state !== 'running';
  }
  update(dt) {
    const m = this.run;
    if (!m) return;
    const p = this.env.player;
    if (p.hp !== undefined && p.hp <= 0) { m.fail('You carked it.'); return; }
    m._tick(dt);
    if (m.state !== 'running') return;
    try { m.def.update(m, dt); } catch (e) { this.env.log && this.env.log(`update ${m.def.id} threw ${e.stack || e}`); m.fail('Mission crashed'); }
  }
  /** Keyboard / mouse ('Mouse0') input while a mission runs. -> true if the mission consumed it. */
  key(code, down = true) {
    const m = this.run;
    if (!m || !m.def.key) return false;
    try { return !!m.def.key(m, code, down); } catch (e) { this.env.log && this.env.log(`key ${m.def.id} threw ${e.stack || e}`); return false; }
  }
  abandon() { if (this.run) this.run.fail('Mission abandoned. No worries, have another crack later.'); }
  /** the pause menu's Restart mission: the running one ends quietly through the usual cleanup (every spawned object,
   *  NPC and timer released, no fail screen), then the same job starts afresh - the retry cooldown is waived. -> started */
  restart() {
    const m = this.run;
    if (!m || m.state !== 'running') return false;
    const id = m.def.id;
    this.stepAside(m);
    const r = this.progress.rec(id); r.lastEnd = 0; this.progress.save();
    return this.start(id);
  }
  /** end a running mission without the fail screen or its fail line (res.quiet: src/missions/index.js shows nothing) */
  stepAside(m = this.run) {
    if (!m || m.state !== 'running') return;
    m.state = 'failed'; m.quiet = true;
    this._finish(m, false, { reason: 'Stepped aside for another job', quiet: true });
  }
  _finish(m, ok, opts) {
    const d = m.def;
    let res;
    const r = this.progress.rec(d.id);
    const now = this.clock();
    if (ok) {
      const speed = clamp(opts.speed ?? 0.5), style = clamp(opts.style ?? m.styleScore());
      const p = opts.pay != null ? { base: Math.round(opts.pay), speedBonus: 0, styleBonus: 0, total: Math.max(0, Math.round(opts.pay)) } : payout(d, speed, style);   // (opts.pay: a flat purse the job sets itself - the Grand Prix: the winner's $100, nothing for the rest)
      res = { ok: true, id: d.id, title: d.title, time: m.t, speed, style, ...p, notes: m.notes.concat(opts.notes || []), stats: m.stats, headline: opts.headline || '', best: p.total > r.best, first: r.wins === 0 };
      r.wins++; r.best = Math.max(r.best, p.total); r.bestTime = r.bestTime ? Math.min(r.bestTime, m.t) : m.t; r.lastWin = now; r.earned += p.total;
      this.progress.data.earned += p.total;
      if (this.env.pay && p.total > 0) this.env.pay(p.total, d.title);
    } else {
      res = { ok: false, id: d.id, title: d.title, time: m.t, reason: opts.reason || 'Mission failed', total: 0, notes: m.notes, stats: m.stats, quiet: !!opts.quiet };
      r.fails++;
    }
    r.lastEnd = now;
    this.progress.save();
    try { d.end && d.end(m, ok); } catch (e) { this.env.log && this.env.log(`end ${d.id} threw ${e.stack || e}`); }
    m._cleanup();
    if (this.run === m) this.run = null;
    this.last = res;
    this.emit('end', res, m);
  }
}
