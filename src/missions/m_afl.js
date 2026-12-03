// SPECCY SEASON — Aussie Rules kick-to-kick on a real Roma Street Parkland lawn. Coach Macca bombs high balls:
// get under the shadow and time SPACE to mark it (leap early for a speccy). Then three set shots at AFL posts:
// goal (6) between the tall posts, behind (1) between a goal post and a behind post.
import { clamp } from './core.js';
import { KickDrill, POINTS } from './kick.js';
import { snapTo, SNAP_CODES } from './locate.js';

const BOMBS = 5, SHOTS = [[0, 24], [-9, 29], [8, 35]];
const LAWN = [5, 13, 11];

function layout(W, F) {
  const ok = (x, z) => LAWN.includes(W.surfaceAt(x, z));
  let best = null;
  for (let k = 0; k < 16; k++) {
    const a = k / 16 * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    let score = 0;
    for (let s = -30; s <= 16; s += 2) for (const lat of [-10, 0, 10]) if (ok(F.x + dx * s - dz * lat, F.z + dz * s + dx * lat)) score++;
    if (!best || score > best.score) best = { dx, dz, score };
  }
  const P = { x: F.x + best.dx * 14, z: F.z + best.dz * 14, nx: -best.dx, nz: -best.dz, lx: -best.dz, lz: best.dx };
  const coach = snapTo(W, F.x - best.dx * 26, F.z - best.dz * 26, { codes: SNAP_CODES.any, maxR: 10 }) || { x: F.x - best.dx * 20, z: F.z - best.dz * 20 };
  const tees = SHOTS.map(([L, D]) => snapTo(W, P.x + P.nx * D + P.lx * L, P.z + P.nz * D + P.lz * L, { codes: SNAP_CODES.any, maxR: 4 }) || { x: P.x + P.nx * D + P.lx * L, z: P.z + P.nz * D + P.lz * L });
  return { P, coach, tees, dir: best };
}

function launchBomb(m) {
  const d = m.data, W = m.env.W, P = m.player;
  let L = null;
  for (let k = 0; k < 30 && !L; k++) {
    const a = m.rng() * Math.PI * 2, r = 4 + m.rng() * 7;
    const x = P.x + Math.cos(a) * r, z = P.z + Math.sin(a) * r;
    if (LAWN.includes(W.surfaceAt(x, z)) && Math.hypot(x - d.F.x, z - d.F.z) < 22) L = { x, z };
  }
  if (!L) L = { x: d.F.x + (m.rng() - 0.5) * 8, z: d.F.z + (m.rng() - 0.5) * 8 };
  const T = 2.5 + m.rng() * 0.5;
  // parabola from the coach's boot (y 1.0) through the landing point at chest height (1.7 m) at time T
  d.b = { x0: d.coach.x, z0: d.coach.z, y0: 1.0, L, T, t: 0, vy: (1.7 - 1.0 + 0.5 * 9.81 * T * T) / T, tried: false, done: false, x: d.coach.x, y: 1, z: d.coach.z };
  d.coachNpc.punch && d.coachNpc.punch();
  m.sound('kick');
  d.shadow.set({ x: L.x, z: L.z, r: 1.6, visible: true, alpha: 0 });
  d.bombs++;
  m.counter('Marks', d.marks, 3);
  m.objective(`High ball ${d.bombs} of ${BOMBS}: get under the shadow!`, 'SPACE as it drops into your hands. Leap early for a SPECCY.');
}
function bombState(d) {
  const b = d.b, k = clamp(b.t / b.T, 0, 1.4);
  b.x = b.x0 + (b.L.x - b.x0) * k; b.z = b.z0 + (b.L.z - b.z0) * k;
  b.y = b.y0 + b.vy * b.t - 0.5 * 9.81 * b.t * b.t;
}
function tryMark(m) {
  const d = m.data, b = d.b, P = m.player;
  if (!b || b.done || b.tried) return;
  const dd = Math.hypot(b.x - P.x, b.z - P.z);
  if (b.y > 4.2) return;                               // way too early: ignore (you can still jump)
  b.tried = true;
  if (b.y > 2.5 && b.y <= 4.2 && dd < 1.6) { b.done = true; d.marks++; d.speccies++; m.big('SPECCY!!', 1.4, '#f2c418'); m.sound('cheer'); m.say('afl_speccy'); }
  else if (b.y > 0.8 && b.y <= 2.5 && dd < 1.8) { b.done = true; d.marks++; m.big('MARK!', 1.1, '#9fe38b'); m.sound('thud'); m.say(m.rng() < 0.5 ? 'afl_mark' : 'afl_mark_2'); }
  else { m.big(dd >= 1.8 ? 'NOT UNDER IT' : 'MISTIMED!', 1, '#ff6b5a'); m.sound('groan'); m.say('afl_drop'); }
  if (b.done) { b.caughtT = 0; d.ballFx.set({ visible: false }); }
  m.counter('Marks', d.marks, 3);
}

function toGoals(m) {
  const d = m.data;
  d.ballFx = m.release(d.ballFx); d.shadow.set({ visible: false });
  m.setPhase('goals');
  m.objective('Set shots: kick at least one goal from three', 'Goal = 6 (tall posts) · behind = 1 · A / D aim · hold SPACE, release in the green');
  m.say('afl_goals');
  m.counter('Score', 0, 0);
  d.drill = new KickDrill(m, {
    type: 'afl', posts: d.P, tees: d.tees, windMax: 3,
    onShot: (r, i, dr) => {
      const pts = POINTS.afl[r] || 0;
      d.pts += pts;
      if (r === 'goal') { d.goals++; m.sound('cheer'); m.big('GOAL! (6)', 1.3, '#f2c418'); m.say('afl_goal'); }
      else if (r === 'behind' || r === 'post') { d.behinds++; m.big(r === 'post' ? 'HIT THE POST · BEHIND (1)' : 'BEHIND (1)', 1.3, '#ffd27a'); m.say('afl_behind'); }
      else { m.sound('groan'); m.big(r === 'short' ? 'FELL SHORT' : dr.shanked ? 'SHANKED IT' : r === 'poster' ? 'OFF THE BEHIND POST · NO SCORE' : 'OUT ON THE FULL', 1.3, '#ff6b5a'); m.say('afl_miss'); }
      m.counter(`Score ${d.goals}.${d.behinds}`, d.pts, 0);
    },
  });
}

export default {
  id: 'afl',
  title: 'Speccy Season',
  icon: 'afl',
  color: '#a3195b',
  difficulty: 2,
  est: '3 min',
  blurb: "Coach Macca from the Roma Street Ramblers (Div 7, undefeated since Tuesday) needs a full-forward. Take three marks from his high bombs " +
    '(leap early for a speccy), then kick at least one goal from three set shots. Goals are six, behinds are one, and Macca is two schooners deep.',
  pay: { base: 45, speed: 25, style: 50 },
  cooldown: 130,
  keepGiver: false,
  giver: { name: 'Coach Macca', role: 'coach', look: { skin: 0xc68a62, hair: 0x2a1d14, shirt: 0xa3195b, pants: 0x1f2226, shorts: true, shoes: 0x222222, hat: 0x1b3a6b, hairStyle: 'short', beard: true } },
  where: {
    giver: { place: 'Celebration Lawn', xz: [-484, -615], snap: 'foot', maxSnap: 30, label: 'Roma Street Parkland · Celebration Lawn' },
    field: { place: 'Celebration Lawn', xz: [-484, -615], snap: 'lawn', clear: 16, avoid: 'tree', avoidR: 10, maxSnap: 80, label: 'Kick-to-kick lawn' },
  },
  start(m) {
    const d = m.data, F = m.loc.field, W = m.env.W;
    const lay = layout(W, F);
    Object.assign(d, { F, P: lay.P, coach: lay.coach, tees: lay.tees, marks: 0, speccies: 0, bombs: 0, gap: 0, pts: 0, goals: 0, behinds: 0 });
    d.coachNpc = m.npc({ name: 'Coach Macca', role: 'coach', look: m.def.giver.look, x: lay.coach.x, z: lay.coach.z, heading: Math.atan2(F.x - lay.coach.x, F.z - lay.coach.z) });
    d.coachTag = m.spawn('label', { text: 'COACH MACCA', color: '#ff8fc0', follow: d.coachNpc, y: 2.25 });
    d.posts = m.spawn('goalposts', { type: 'afl', x: lay.P.x, z: lay.P.z, lx: lay.P.lx, lz: lay.P.lz, color: 0xffffff });
    d.ballFx = m.spawn('ball', { type: 'afl' });
    d.ballFx.set({ visible: false });
    d.shadow = m.spawn('shadow', { x: F.x, z: F.z, r: 1.6 });
    d.shadow.set({ visible: false });
    m.setPhase('toField');
    m.objective('Get out on the lawn for kick-to-kick', 'Coach Macca is warming up his boot');
    m.waypoint(F.x, F.z, 4, 'Marking spot');
    m.timer(150, 'TRAINING', "Training's over. Macca's gone to the pub and picked the other bloke.");
    m.say('afl_intro');
  },
  update(m, dt) {
    const d = m.data;
    switch (m.phase) {
      case 'toField':
        if (m.atWaypoint()) { m.clearWaypoint(); m.stopTimer(); m.setPhase('marks'); d.gap = 1.5; m.say('afl_bombs'); m.counter('Marks', 0, 3); }
        break;
      case 'marks': {
        d.coachNpc.face(m.player.x, m.player.z);
        if (!d.b || d.b.done || d.b.y < -0.5) {
          if (d.b && !d.b.done && !d.b.missed) { d.b.missed = true; if (!d.b.tried) { m.big('DROPPED IT', 1, '#ff6b5a'); m.say('afl_drop'); } }
          d.gap -= dt;
          if (d.gap <= 0) {
            const left = BOMBS - d.bombs;
            if (d.marks >= 3 && (left === 0 || d.marks >= 4)) { toGoals(m); return; }
            if (d.marks + left < 3) { m.fail("Coach Macca: 'Hands like feet, mate.' You're back in the reserves."); return; }
            if (left === 0) { toGoals(m); return; }
            launchBomb(m); d.gap = 1.6;
          }
          if (d.b && d.b.done) d.shadow.set({ visible: false });
          break;
        }
        const b = d.b;
        b.t += dt; bombState(d);
        d.ballFx.set({ x: b.x, y: Math.max(0.1, b.y), z: b.z, visible: true, rx: b.t * 9 });
        d.shadow.set({ x: b.L.x, z: b.L.z, r: 1.2 + Math.max(0, b.y) * 0.25, alpha: clamp(1 - b.y / 20), visible: true });
        if (b.y < 0.1 && !b.done) { b.done = false; b.y = -1; }
        break;
      }
      case 'goals': {
        const dr = d.drill;
        dr.update(dt);
        if (dr.done) {
          dr.remove(); d.drill = null;
          if (d.goals < 1) { m.fail(`No goals from three set shots (${d.pts} pts). Macca's putting you in the back pocket.`); return; }
          m.style(d.marks, BOMBS, `${d.marks}/${BOMBS} marks`);
          m.style(d.speccies * 2, 4, d.speccies ? `${d.speccies} speccy${d.speccies > 1 ? 's' : ''}` : 'No speccies');
          m.style(d.goals * 2 + d.behinds * 0.5, 6, `${d.goals}.${d.behinds} (${d.pts}) from set shots`);
          m.stats.score = `${d.goals}.${d.behinds} (${d.pts})`;
          m.say('afl_pass');
          m.pass({ speed: clamp(1 - (m.t - 60) / 120), headline: d.speccies >= 2 ? 'MARK OF THE YEAR CONTENDER' : 'SIGNED FOR THE RAMBLERS' });
        }
        break;
      }
    }
  },
  key(m, code, down) {
    const d = m.data;
    if (m.phase === 'marks' && down && code === 'Space') { tryMark(m); return false; }   // not consumed: you jump for it
    if (m.phase === 'goals' && d.drill) return d.drill.key(code, down);
    return false;
  },
  end(m) { if (m.data.drill) m.data.drill.remove(); },
  bot(m, sim) {
    const d = m.data;
    if (m.phase === 'toField') sim.walkTo(m.hud.waypoint, 5);
    else if (m.phase === 'marks' && d.b && !d.b.done) {
      sim.walkTo(d.b.L, 6.5);
      if (!d.b.tried && d.b.y < 2.2 && d.b.y > 1.0 && d.b.vy - 9.81 * d.b.t < 0) sim.press('Space');
    } else if (m.phase === 'goals' && d.drill) d.drill.bot(sim);
  },
};
