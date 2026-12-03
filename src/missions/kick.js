// Set-shot footy physics shared by "Maroon Pride" (rugby league conversions) and "Speccy Season" (Aussie Rules).
// PURE: the ball is a point mass with gravity + a crosswind push; the posts are a vertical plane.
// A KickDrill runs a whole sequence of shots inside a mission: pins the player at the tee, A/D aims, hold SPACE to
// charge (the power swings 0 -> 1 -> 0 while held), release to kick, then judges the result against the posts.
import { clamp } from './core.js';

export const POSTS = {
  // Rugby league: uprights 5.5 m apart, crossbar 3 m up. Over the bar and between the sticks = 2 points.
  league: { half: 2.75, bar: 3.0, postH: 11, v0: 13, v1: 17.5, elev: 0.62 },
  // Aussie Rules: goal posts 6.4 m apart (goal = 6), behind posts another 6.4 m out (behind = 1), any height.
  afl: { half: 3.2, behind: 9.6, postH: 10, behindH: 6.5, v0: 14, v1: 19, elev: 0.5 },
};
const G = 9.81, WIND_K = 0.9, BALL_R = 0.12, POST_R = 0.14;
export const SHANK = 0.82;          // power above this sprays the kick

/** Unit vectors for a shot from tee (tx, tz) at posts P {x, z, lx, lz, nx, nz}. f = at the posts centre, r = right of f. */
export function shotFrame(P, tx, tz) {
  let fx = P.x - tx, fz = P.z - tz; const L = Math.hypot(fx, fz) || 1; fx /= L; fz /= L;
  return { fx, fz, rx: -fz, rz: fx, dist: L };
}
/** Launch velocity for aim offset `aim` (rad, + = right) and power 0..1. */
export function launch(type, frame, aim, power, out = {}) {
  const k = POSTS[type], v = k.v0 + clamp(power) * k.v1;
  const c = Math.cos(aim), s = Math.sin(aim);
  const hx = frame.fx * c + frame.rx * s, hz = frame.fz * c + frame.rz * s;
  out.vx = hx * Math.cos(k.elev) * v; out.vz = hz * Math.cos(k.elev) * v; out.vy = Math.sin(k.elev) * v;
  return out;
}
/** Judge the moment the ball crosses the posts plane: u = lateral offset along the crossbar, y = height. */
export function judge(type, u, y) {
  const k = POSTS[type], a = Math.abs(u);
  if (type === 'league') {
    if (Math.abs(a - k.half) < POST_R + BALL_R && y < k.postH) return 'post';
    if (a < k.half && y > k.bar) return 'goal';
    if (a < k.half) return 'under';
    return 'wide';
  }
  if (Math.abs(a - k.half) < POST_R + BALL_R && y < k.postH) return 'post';      // hit the goal post: a behind
  if (a < k.half) return 'goal';
  if (Math.abs(a - k.behind) < POST_R + BALL_R && y < k.behindH) return 'poster'; // hit a behind post: no score
  if (a < k.behind) return 'behind';
  return 'wide';
}
export const POINTS = { league: { goal: 2 }, afl: { goal: 6, behind: 1, post: 1 } };

/** One ball in flight. step() returns a result string once decided ('short' if it lands first), else ''. */
export class Ball {
  constructor(type) { this.type = type; this.x = 0; this.y = 0; this.z = 0; this.vx = 0; this.vy = 0; this.vz = 0; this.wx = 0; this.wz = 0; this.t = 0; this.live = false; this.result = ''; this.u = 0; this.hy = 0; this.spin = 0; }
  fire(x, y, z, v, wx, wz) { Object.assign(this, { x, y, z, vx: v.vx, vy: v.vy, vz: v.vz, wx, wz, t: 0, live: true, result: '', spin: 0 }); }
  step(dt, P) {
    if (!this.live) return '';
    const s0 = (this.x - P.x) * P.nx + (this.z - P.z) * P.nz;
    this.vx += this.wx * WIND_K * dt; this.vz += this.wz * WIND_K * dt; this.vy -= G * dt;
    const ox = this.x, oy = this.y, oz = this.z;
    this.x += this.vx * dt; this.y += this.vy * dt; this.z += this.vz * dt; this.t += dt; this.spin += dt * 14;
    const s1 = (this.x - P.x) * P.nx + (this.z - P.z) * P.nz;
    if (s0 > 0 && s1 <= 0) {
      const f = s0 / (s0 - s1);
      const cx = ox + (this.x - ox) * f, cy = oy + (this.y - oy) * f, cz = oz + (this.z - oz) * f;
      this.u = (cx - P.x) * P.lx + (cz - P.z) * P.lz; this.hy = cy;
      this.result = cy <= 0 ? 'short' : judge(this.type, this.u, cy);
      if (this.result === 'post') { this.vx *= -0.3; this.vz *= -0.3; }       // clang, bounces back
      this.live = this.result === 'goal' || this.result === 'behind' || this.result === 'wide' || this.result === 'under';
      return this.result;
    }
    if (this.y <= 0) { this.y = 0; this.live = false; if (!this.result) { this.result = 'short'; return 'short'; } }
    if (this.t > 8) this.live = false;
    return '';
  }
}

/** Headless shot: -> {result, u, y}. */
export function simulate(type, P, tx, tz, aim, power, wx = 0, wz = 0) {
  const fr = shotFrame(P, tx, tz), b = new Ball(type);
  b.fire(tx, 0.3, tz, launch(type, fr, aim, power), wx, wz);
  let res = '';
  for (let i = 0; i < 600 && !res; i++) res = b.step(1 / 60, P);
  return { result: res || 'short', u: b.u, y: b.hy };
}
/** Best aim/power for a goal (bot + tuning): minimises |u| among goals, preferring moderate power. */
export function solve(type, P, tx, tz, wx = 0, wz = 0) {
  let best = null;
  for (let p = 0.3; p <= SHANK - 0.02; p += 0.025) for (let a = -0.4; a <= 0.4001; a += 0.01) {
    const r = simulate(type, P, tx, tz, a, p, wx, wz);
    if (r.result !== 'goal') continue;
    const score = Math.abs(r.u) + Math.abs(p - 0.65) * 0.5;
    if (!best || score < best.score) best = { aim: a, power: p, score, u: r.u };
  }
  return best;
}

/**
 * A run of set shots inside a mission.
 *   const drill = new KickDrill(m, { type: 'league', posts: P, tees: [{x, z}, ...], windMax: 3, onShot(res, i) {} });
 *   drill.update(dt); drill.key(code, down); drill.done
 */
export class KickDrill {
  constructor(m, { type, posts, tees, windMax = 3, onShot = null, label = 'Kick' }) {
    this.m = m; this.type = type; this.P = posts; this.tees = tees; this.windMax = windMax; this.onShot = onShot; this.label = label;
    this.i = -1; this.results = []; this.done = false; this.state = 'idle'; this.wait = 0;
    this.ball = new Ball(type);
    this.aim = 0; this.power = 0; this.charge = 0; this.charging = false;
    this.ballFx = m.spawn('ball', { type });
    this.widget = m.widget('kick', { type, of: tees.length });
    this.next();
  }
  next() {
    const m = this.m;
    this.i++;
    if (this.i >= this.tees.length) { this.done = true; this.state = 'done'; this.pin = m.release(this.pin); return; }
    const tee = this.tees[this.i];
    this.fr = shotFrame(this.P, tee.x, tee.z);
    const wa = m.rng() * Math.PI * 2, ws = m.rng() * this.windMax;
    this.wx = Math.cos(wa) * ws; this.wz = Math.sin(wa) * ws;
    this.aim = 0; this.power = 0; this.charge = 0; this.charging = false; this.state = 'aim';
    this.tee = tee;
    const h = Math.atan2(this.fr.fx, this.fr.fz);
    m.release(this.pin);
    this.pin = m.spawn('pin', { x: tee.x - this.fr.fx * 1.6, z: tee.z - this.fr.fz * 1.6, heading: h, cam: true });
    this.ballFx.set({ x: tee.x, y: 0.3, z: tee.z, tee: true, visible: true, rx: 0 });
    m.hint('A / D aim  ·  hold SPACE to charge, release to kick');
  }
  windLateral() { return this.wx * this.fr.rx + this.wz * this.fr.rz; }
  key(code, down) {
    if (this.state !== 'aim' && this.state !== 'charge') return code === 'Space' || code === 'KeyA' || code === 'KeyD' || code === 'KeyW' || code === 'KeyS';
    if (code === 'Space') {
      if (down && this.state === 'aim') { this.state = 'charge'; this.charge = 0; }
      else if (!down && this.state === 'charge') this.kick();
      return true;
    }
    return code === 'KeyA' || code === 'KeyD' || code === 'KeyW' || code === 'KeyS';
  }
  kick() {
    const m = this.m, t = this.tee;
    this.power = this.chargeValue();
    // over-hit it and it sprays: above SHANK the aim wobbles (the red end of the power bar)
    const over = Math.max(0, this.power - SHANK), err = over > 0 ? (m.rng() * 2 - 1) * (0.06 + over * 0.9) : 0;
    this.shanked = over > 0.04 && Math.abs(err) > 0.05;
    this.ball.fire(t.x, 0.3, t.z, launch(this.type, this.fr, this.aim + err, this.power), this.wx, this.wz);
    this.state = 'flight';
    m.sound('kick');
    m.hint('');
  }
  chargeValue() { const q = (this.charge / 0.9) % 2; return clamp(q < 1 ? q : 2 - q); }
  update(dt) {
    const m = this.m, keys = m.env.keys || {};
    if (this.state === 'aim' || this.state === 'charge') {
      const turn = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
      this.aim = clamp(this.aim + turn * dt * 0.35, -0.4, 0.4);
      if (this.state === 'charge') this.charge += dt;
      if (this.pin) {
        const c = Math.cos(this.aim), s = Math.sin(this.aim);
        this.pin.set({ heading: Math.atan2(this.fr.fx * c + this.fr.rx * s, this.fr.fz * c + this.fr.rz * s) });
      }
    }
    if (this.state === 'flight') {
      const r = this.ball.step(dt, this.P);
      this.ballFx.set({ x: this.ball.x, y: this.ball.y, z: this.ball.z, tee: false, rx: this.ball.spin });
      if (r) this.resolve(r);
      else if (!this.ball.live && !this.ball.result) this.resolve('short');
    } else if (this.state === 'watch') {
      if (this.ball.live) { this.ball.step(dt, this.P); this.ballFx.set({ x: this.ball.x, y: this.ball.y, z: this.ball.z, rx: this.ball.spin }); }
      this.wait -= dt;
      if (this.wait <= 0) this.next();
    }
    const wl = this.windLateral();
    this.widget.set({
      attempt: Math.min(this.i + 1, this.tees.length), of: this.tees.length, aim: this.aim / 0.4,
      power: this.state === 'charge' ? this.chargeValue() : this.state === 'aim' ? 0 : this.power,
      charging: this.state === 'charge', wind: Math.hypot(this.wx, this.wz), windLat: wl, windAlong: this.wx * this.fr.fx + this.wz * this.fr.fz,
      dist: this.fr.dist, state: this.state, msg: this.msg || '', shank: SHANK,
    });
  }
  resolve(r) {
    if (this.state !== 'flight') return;
    this.state = 'watch'; this.wait = 2.1;
    this.results.push(r);
    const m = this.m;
    if (r === 'post') m.sound('post');
    this.msg = r;
    if (this.onShot) this.onShot(r, this.i, this);
  }
  count(kind) { return this.results.filter(r => r === kind).length; }
  remove() { this.m.release(this.pin); this.m.release(this.widget); this.m.release(this.ballFx); }
  /** Node autopilot: aim at the solver's answer, then hold SPACE until the power swing hits it. */
  bot(sim) {
    if (this.state === 'aim') {
      if (!this.plan) this.plan = solve(this.type, this.P, this.tee.x, this.tee.z, this.wx, this.wz) || { aim: 0, power: 0.8 };
      this.aim = this.plan.aim;              // (a player would hold A/D; the bot sets it directly)
      sim.hold('Space');
    } else if (this.state === 'charge') {
      if (Math.abs(this.chargeValue() - this.plan.power) < 0.02) { sim.release('Space'); this.plan = null; }
    }
  }
}
