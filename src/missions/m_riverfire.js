// RIVERFIRE — Brisbane's big fireworks night. Night falls over South Bank; grab snags from a real South Bank
// barbecue, a bag of ice from the Streets Beach kiosk and glowsticks from the Grand Arbour, then claim a spot on
// the riverbank before the show. During the show, hit SPACE right as each big shell bursts to lead the crowd's "OOOH".
import { clamp } from './core.js';
import { Rng, DOMAIN } from '../sim/worldseed.js';   // (online: the show from the room's SKY seed - the same shells on every screen)
import { SKY } from '../sim/worldnet.js';

const SHOW = 52, ITEMS = [
  { key: 'bbq', name: 'Snags from the sausage sizzle', short: 'Snags', line: 'rf_snags' },
  { key: 'ice', name: 'A bag of ice from the beach kiosk', short: 'Ice', line: 'rf_ice' },
  { key: 'glow', name: 'Glowsticks for the kids', short: 'Glowsticks', line: 'rf_glow' },
];
const COLORS = [0xff3b3b, 0xffd24a, 0x4ad1ff, 0xb45cff, 0x6bff7a, 0xffffff, 0xff8a1f, 0xff5fd2];

/** Scan from the spot for open river: -> {cx, cz, ax, az (along-river unit), launchers[[x,z]...]} */
function findRiver(W, s) {
  let best = null;
  for (let k = 0; k < 48; k++) {
    const a = k / 48 * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    let first = -1, run = 0;
    for (let r = 4; r <= 260; r += 3) {
      const c = W.surfaceAt(s.x + dx * r, s.z + dz * r);
      if (c === 1) { if (first < 0) first = r; run += 3; }
      else if (first >= 0) break;
    }
    if (first < 0 || first > 90) continue;
    const score = Math.min(run, 160) - first * 0.6;
    if (!best || score > best.score) best = { dx, dz, first, run, score };
  }
  if (!best) return null;
  const mid = best.first + Math.min(best.run, 200) * 0.5;
  const cx = s.x + best.dx * mid, cz = s.z + best.dz * mid;
  const ax = -best.dz, az = best.dx;              // along the river (perpendicular to the view ray)
  const launchers = [[cx, cz]];
  for (const off of [-70, 70, -140, 140]) {
    const x = cx + ax * off, z = cz + az * off;
    if (W.surfaceAt(x, z) === 1) launchers.push([x, z]);
  }
  return { cx, cz, ax, az, dist: mid, launchers };
}
/** The long axis of a bridge polygon (for the waterfall). */
function bridgeLine(W, name) {
  const b = (W.bridges || []).find(q => q.name === name) || (W.places || []).find(q => q.name === name && q.poly);
  const ring = b && (Array.isArray(b.poly[0][0]) ? b.poly[0] : b.poly);
  if (!ring || ring.length < 3) return null;
  let best = null;
  for (let i = 0; i < ring.length; i++) for (let j = i + 1; j < ring.length; j++) {
    const d = Math.hypot(ring[i][0] - ring[j][0], ring[i][1] - ring[j][1]);
    if (!best || d > best.d) best = { d, a: ring[i], b: ring[j] };
  }
  return best && best.d > 40 ? [best.a, best.b] : null;
}
/** A deterministic show: [{t, li (launcher), rise, color, type, size, big}] */
function program(rng, nL) {
  const out = [];
  let t = 1.5;
  const types = ['peony', 'willow', 'ring', 'crossette', 'palm'];
  while (t < SHOW - 8) {
    const big = rng() < 0.18 && !out.slice(-3).some(s => s.big);
    out.push({ t, li: Math.floor(rng() * nL), rise: big ? 2.2 : 1.4 + rng() * 0.6, color: COLORS[Math.floor(rng() * COLORS.length)], color2: COLORS[Math.floor(rng() * COLORS.length)], type: big ? rng() < 0.5 ? 'peony' : 'willow' : types[Math.floor(rng() * types.length)], size: big ? 1.6 : 0.8 + rng() * 0.5, big });
    t += big ? 2.6 : 0.35 + rng() * 0.9;
  }
  // finale: a barrage and three big ones
  for (let k = 0; k < 22; k++) out.push({ t: SHOW - 8 + k * 0.2, li: k % nL, rise: 1.2 + rng() * 0.5, color: COLORS[k % COLORS.length], color2: 0xffffff, type: 'crossette', size: 0.9, big: false });
  for (let k = 0; k < 3; k++) out.push({ t: SHOW - 4 + k * 1.2, li: k % nL, rise: 2.2, color: 0xffd24a, color2: 0xff3b3b, type: 'willow', size: 1.9, big: true });
  out.sort((a, b) => a.t - b.t);
  return out;
}

/** Online (SKY 97, docs/online/SHARED_WORLD.md 4.4): the whole show from its seed - the river and launchers from the spot
 *  (pure in W), the shells from a stream of the seed, each with its height - so every screen in the city launches the
 *  same shells from the same launchers at the same ticks. Solo keeps its own (the mission's rng, as before). */
export const SHOW_S = SHOW;
export function showOf(W, spot, seed) {
  const river = findRiver(W, spot) || { cx: spot.x + 60, cz: spot.z - 60, ax: 1, az: 0, dist: 80, launchers: [[spot.x + 60, spot.z - 60]] };
  const falls = bridgeLine(W, 'Neville Bonner Bridge') || bridgeLine(W, 'Victoria Bridge');
  const R = new Rng().reset(seed >>> 0, DOMAIN.sky, 3), rng = () => R.next();
  const prog = program(rng, river.launchers.length);
  for (const sh of prog) { const [lx, lz] = river.launchers[sh.li]; sh.x = lx; sh.z = lz; sh.height = sh.big ? 150 : 90 + rng() * 40; sh.burstAt = sh.t + sh.rise; }
  return { seed: seed >>> 0, river, falls, prog };
}
/** a show's shells as world ticks from the tick it starts (showT 0): launch, burst, where (the twin tests compare these) */
export function shellsOf(show, tick0) { return show.prog.map((sh, i) => ({ i, launchTick: tick0 + Math.round(sh.t * 30), burstTick: tick0 + Math.round(sh.burstAt * 30), x: sh.x, z: sh.z, y: sh.height, type: sh.type, color: sh.color, big: !!sh.big })); }

function blipsFor(m) {
  const d = m.data;
  m.blips(ITEMS.filter(it => !d.got[it.key]).map(it => ({ x: d.pick[it.key].L.x, z: d.pick[it.key].L.z, kind: 'pickup', color: '#b45cff', label: it.short })));
}

export default {
  id: 'riverfire',
  title: 'Riverfire',
  icon: 'firework',
  color: '#b45cff',
  difficulty: 1,
  est: '4 min',
  blurb: "It's Riverfire night and the whole of Brisbane is heading for the river. Your mates saved you nothing but a job: " +
    'snags from the sausage sizzle, ice from the Streets Beach kiosk and glowsticks for the kids, then claim a spot on the bank before the show. ' +
    'When the big ones go up, hit SPACE right on the burst to lead the crowd.',
  pay: { base: 50, speed: 30, style: 40 },
  cooldown: 180,
  keepGiver: true,
  giver: { name: 'Aunty Deb', role: 'sheila', look: { skin: 0xc68a62, hair: 0x2a1d14, shirt: 0xb45cff, pants: 0x2e2e2e, shoes: 0xf5f5f5, hat: 0xffffff, hairStyle: 'long', female: true } },
  where: {
    giver: { place: 'The Wheel of Brisbane', xz: [-261, 709], offset: [12, 10], snap: 'foot', maxSnap: 30, label: 'South Bank · by the Wheel' },
    bbq: { point: 'bbq', near: [-76, 928], xz: [-76, 928], pointR: 120, snap: 'foot', maxSnap: 15, label: 'Sausage sizzle' },
    ice: { place: 'Streets Beach', xz: [6, 1034], snap: 'foot', maxSnap: 30, label: 'Streets Beach kiosk' },
    glow: { place: 'Grand Arbour', xz: [-98, 1013], snap: 'foot', maxSnap: 20, label: 'Glowstick seller' },
    spot: { place: 'Riverside Green', xz: [-79, 839], offset: [40, -45], snap: 'grass', maxSnap: 30, label: 'Your spot on the riverbank' },
  },
  start(m) {
    const d = m.data, W = m.env.W, s = m.loc.spot;
    m.env.setHour && m.env.setHour(18.35);
    d.got = {}; d.syncs = 0; d.bigs = 0; d.early = 0;
    d.river = findRiver(W, s) || { cx: s.x + 60, cz: s.z - 60, ax: 1, az: 0, dist: 80, launchers: [[s.x + 60, s.z - 60]] };
    d.falls = bridgeLine(W, 'Neville Bonner Bridge') || bridgeLine(W, 'Victoria Bridge');
    d.pick = {};
    for (const it of ITEMS) {
      const L = m.loc[it.key];
      d.pick[it.key] = { L, fx: m.spawn('pickup', { x: L.x, z: L.z, kind: it.key, color: it.key === 'glow' ? 0x6bff7a : it.key === 'ice' ? 0x9fdcff : 0xff8a3c }) };
    }
    m.setPhase('gather');
    m.objective('Riverfire supplies: snags, ice and glowsticks', 'Any order. Then claim a spot on the riverbank before the show.');
    m.counter('Supplies', 0, 3);
    m.timer(185, 'SHOW STARTS', "BOOM. The show started without you. You watched it reflected in a bus shelter window on Grey St.");
    blipsFor(m);
    m.say('rf_intro');
  },
  update(m, dt) {
    const d = m.data;
    switch (m.phase) {
      case 'gather': {
        for (const it of ITEMS) {
          const p = d.pick[it.key];
          if (d.got[it.key] || !m.near(p.L.x, p.L.z, 3.2)) continue;
          d.got[it.key] = true; p.fx = m.release(p.fx);
          m.sound('pickup'); m.toast(`Got: ${it.short}`); m.say(it.line);
          const n = Object.keys(d.got).length;
          m.counter('Supplies', n, 3);
          blipsFor(m);
          if (n === 3) {
            m.setPhase('claim');
            m.objective('Claim your spot on the riverbank!', 'Get there before the first shell goes up');
            m.waypoint(m.loc.spot.x, m.loc.spot.z, 5, 'Your spot');
            m.say('rf_claim');
          }
        }
        break;
      }
      case 'claim':
        if (m.atWaypoint()) {
          d.claimLeft = m.stopTimer(); d.claimTotal = 185;
          m.clearWaypoint();
          const s = m.loc.spot, r = d.river;
          const vx = r.cx - s.x, vz = r.cz - s.z, L = Math.hypot(vx, vz) || 1;
          d.view = Math.atan2(vx / L, vz / L);
          m.spawn('rug', { x: s.x, z: s.z, heading: d.view });
          d.mates = [0, 1].map(k => m.npc({ name: k ? 'Jono' : 'Shaz', role: k ? 'bloke' : 'sheila', look: k ? { skin: 0xe0ac86, hair: 0x6b4a2b, shirt: 0x2fa3a3, pants: 0xc9b48a, shorts: true, shoes: 0xffffff, thongs: true, hairStyle: 'short' } : { skin: 0xf1c7a5, hair: 0xd9c08a, shirt: 0xf2c14e, pants: 0x3d5a80, shorts: true, shoes: 0xffffff, hairStyle: 'long', female: true }, x: s.x + Math.cos(d.view) * (k ? 1.4 : -1.4), z: s.z - Math.sin(d.view) * (k ? 1.4 : -1.4), heading: d.view, pose: 'sit' }));
          d.pin = m.spawn('pin', { x: s.x, z: s.z, heading: d.view, cam: true, free: true });
          d.fw = m.spawn('fireworks', { launchers: d.river.launchers, falls: d.falls, cx: d.river.cx, cz: d.river.cz });
          const sky = m.env.sky && m.env.sky.online() ? m.env.sky : null;
          if (sky) {   // online: the show is the city's - its seed to the room (SKY), its shells from the seed, its clock the world's
            const seed = (m.rng() * 4294967296) >>> 0, show = showOf(m.env.W, s, seed);
            d.river = show.river; d.falls = show.falls; d.prog = show.prog; d.pi = 0; d.showT = -4;
            d.sky = { seed, tick0: sky.tick() + 4 * 30 };
            sky.start({ op: SKY.fireworks, seed, tick: d.sky.tick0, x: s.x, z: s.z, dur: SHOW + 8 });
          } else { d.prog = program(m.rng, d.river.launchers.length); d.pi = 0; d.showT = -4; }
          d.cue = m.widget('rhythm', { label: 'OOOH!' });
          m.setPhase('show');
          m.objective('Riverfire! Hit SPACE right as the BIG shells burst', 'Lead the crowd: "OOOOOH!"');
          m.say('rf_countdown');
          m.big('3 · 2 · 1 ...', 3, '#b45cff');
        }
        break;
      case 'show': {
        if (d.sky) d.showT = m.env.sky.time() - d.sky.tick0 / 30; else d.showT += dt;   // (online: on the world's clock, as every other screen draws it)
        const r = d.river, s = m.loc.spot;
        while (d.pi < d.prog.length && d.prog[d.pi].t <= d.showT) {
          const sh = d.prog[d.pi++];
          const [lx, lz] = r.launchers[sh.li];
          sh.burstAt = sh.t + sh.rise; sh.x = lx; sh.z = lz;
          d.fw.shell({ x: lx, z: lz, rise: sh.rise, height: sh.height ?? (sh.big ? 150 : 90 + m.rng() * 40), color: sh.color, color2: sh.color2, type: sh.type, size: sh.size });
          m.sound('launch', { x: lx, z: lz });
          if (sh.big) d.bigs++;
          const delay = Math.hypot(lx - s.x, lz - s.z) / 343;
          m.after(sh.rise + delay, () => m.sound(sh.big ? 'boom_big' : 'boom', { x: lx, z: lz }));
          if (sh.type === 'crossette' || sh.type === 'willow') m.after(sh.rise + delay + 0.5, () => m.sound('crackle', { x: lx, z: lz }));
        }
        if (d.falls && !d.fallsOn && d.showT > SHOW - 14) { d.fallsOn = true; d.fw.waterfall(12); m.say('rf_waterfall'); }
        // cue: the next big burst
        let next = null;
        for (let i = Math.max(0, d.pi - 6); i < d.pi; i++) { const sh = d.prog[i]; if (sh.big && !sh.judged && sh.burstAt > d.showT - 0.4) { next = sh; break; } }
        if (next) {
          const tt = next.burstAt - d.showT;
          d.cue.set({ t: clamp(1 - tt / 2), hot: Math.abs(tt) < 0.35, text: 'OOOH!' });
          if (tt < -0.4) { next.judged = true; }
        } else d.cue.set({ t: -1, hot: false, text: '' });
        if (d.showT > SHOW + 3) {
          m.say('rf_pass');
          m.style(d.syncs, Math.max(1, d.bigs), `Led the crowd on ${d.syncs}/${d.bigs} big ones`);
          if (d.early > 3) m.style(0, 1, `${d.early} premature OOOHs`); else m.style(1, 1, 'Nailed the timing');
          m.pass({ speed: clamp(d.claimLeft / 70), headline: d.syncs >= d.bigs - 1 ? 'CONDUCTOR OF RIVERFIRE' : 'WHAT A NIGHT' });
        }
        break;
      }
    }
  },
  key(m, code, down) {
    const d = m.data;
    if (m.phase !== 'show' || code !== 'Space') return false;
    if (!down) return true;
    let hit = null;
    for (let i = Math.max(0, d.pi - 8); i < d.pi; i++) { const sh = d.prog[i]; if (sh.big && !sh.judged && Math.abs(sh.burstAt - d.showT) < 0.35) { hit = sh; break; } }
    if (hit) { hit.judged = true; d.syncs++; m.big('OOOOOH!', 0.8, '#ffd24a'); m.sound('ooh'); }
    else { d.early++; m.sound('ooh', { small: true }); }
    return true;
  },
  end(m, ok) { if (!ok) m.say('rf_fail'); },
  bot(m, sim) {
    const d = m.data, P = m.player;
    if (m.phase === 'gather') {
      let best = null, bd = 1e9;
      for (const it of ITEMS) if (!d.got[it.key]) { const L = d.pick[it.key].L, dd = Math.hypot(L.x - P.x, L.z - P.z); if (dd < bd) { bd = dd; best = L; } }
      if (best) sim.walkTo(best, 6.5);
    } else if (m.phase === 'claim') sim.walkTo(m.hud.waypoint, 6.5);
    else if (m.phase === 'show') {
      for (let i = Math.max(0, d.pi - 8); i < d.pi; i++) { const sh = d.prog[i]; if (sh.big && !sh.judged && Math.abs(sh.burstAt - d.showT) < 0.1) { sim.press('Space'); break; } }
    }
  },
};
