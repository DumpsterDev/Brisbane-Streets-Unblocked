// BIN CHICKEN WRANGLER — Council pest officer Ranger Bev needs six ibises ("bin chickens") that are raiding bins
// around the Queen Street Mall rounded up and put in her van. Walk, don't run: running within 7 m flushes them to
// another bin. Grab with E (two at a time, one under each arm). Big Kev bites: grab him from behind.
import { clamp } from './core.js';
import { pointsNear, scatter, snapTo, openDirection, SNAP_CODES } from './locate.js';

const TOTAL = 6, CARRY = 2, SPOOK_R = 7, SPOOK_V = 3.9, GRAB_R = 1.8;
const OPEN = [3, 4, 11, 12];   // footpath, plaza, path, mall

function pickSpots(m) {
  const W = m.env.W, g = m.loc.giver;
  const bins = pointsNear(W, 'bin', g.x, g.z, 140, OPEN).map(p => ({ x: p.x, z: p.z, real: true }));
  const spots = [];
  for (const b of bins) if (spots.length < TOTAL && Math.hypot(b.x - g.x, b.z - g.z) > 18 && !spots.some(s => Math.hypot(s.x - b.x, s.z - b.z) < 25)) spots.push(b);
  // top up with council wheelie bins scattered through the Mall and nearby plazas
  const extra = scatter(W, g.x, g.z, 120, TOTAL * 3, m.rng, { codes: OPEN, minSep: 22, clear: 1.5, rMin: 20 });
  for (const e of extra) if (spots.length < TOTAL && !spots.some(s => Math.hypot(s.x - e.x, s.z - e.z) < 25)) spots.push({ x: e.x, z: e.z, real: false });
  return spots;
}
function newHome(m, b) {
  const W = m.env.W;
  for (let k = 0; k < 20; k++) {
    const a = m.rng() * Math.PI * 2, r = 14 + m.rng() * 16;
    const s = snapTo(W, b.x + Math.cos(a) * r, b.z + Math.sin(a) * r, { codes: OPEN, maxR: 4 });
    if (s && Math.hypot(s.x - m.loc.giver.x, s.z - m.loc.giver.z) < 150) return s;
  }
  return { x: b.home.x, z: b.home.z };
}

export default {
  id: 'ibis',
  title: 'Bin Chicken Wrangler',
  icon: 'ibis',
  color: '#e8e4d8',
  difficulty: 1,
  est: '3 min',
  blurb: "Ranger Bev from Council has had a gutful: six bin chickens are turning the Queen Street Mall bins inside out. Sneak up (walk, don't run), " +
    "grab them with E, two at a time, and pop them in the van. Big Kev, the ringleader, bites. Get him from behind.",
  pay: { base: 45, speed: 35, style: 35 },
  cooldown: 120,
  keepGiver: true,
  giver: { name: 'Ranger Bev', role: 'ranger', look: { skin: 0xc68a62, hair: 0x3b2616, shirt: 0x2e7d32, pants: 0x3b3b3b, shoes: 0x3a2a1a, hat: 0xc2a36b, hairStyle: 'bun', female: true } },
  where: {
    giver: { place: 'Queen Street Mall', xz: [51, 188], offset: [-110, 100], snap: 'foot', maxSnap: 30, label: 'Queen Street Mall · George St end' },
    van: { place: 'Queen Street Mall', xz: [30, 205], offset: [-135, 120], snap: 'road', maxSnap: 60, label: 'Council van' },
  },
  start(m) {
    const d = m.data, v = m.loc.van;
    d.van = m.spawn('van', { x: v.x, z: v.z, heading: v.dirx !== undefined ? Math.atan2(v.dirx, v.dirz) : 0, text: 'COUNCIL PEST CONTROL' });
    // the drop point is on the footpath beside the van's back doors
    const kerb = snapTo(m.env.W, v.x, v.z, { codes: SNAP_CODES.foot, maxR: 12 }) || v;
    d.drop = kerb;
    const spots = pickSpots(m);
    d.birds = spots.map((s, i) => {
      if (!s.real) m.spawn('wheeliebin', { x: s.x, z: s.z, heading: m.rng() * 6 });
      const kev = i === spots.length - 1;
      const od = openDirection(m.env.W, s.x, s.z, 1.1, OPEN, 4);
      const hx = od.x, hz = od.z;
      return { i, kev, home: { x: hx, z: hz, bx: s.x, bz: s.z }, x: hx, z: hz, y: 0, heading: m.rng() * 6, state: 'raid', t: m.rng() * 3, fx: m.spawn('ibis', { x: hx, z: hz, scale: kev ? 1.35 : 1 }), tag: kev ? m.spawn('label', { text: 'BIG KEV', color: '#ffe08a', x: hx, y: 1.7, z: hz }) : null };
    });
    d.carried = []; d.caged = 0; d.flushes = 0; d.kevClean = false; d.bites = 0;
    m.setPhase('catch');
    m.objective('Round up the bin chickens', 'WALK up to them (running flushes them) and press E to grab. Max two at a time.');
    m.counter('In the van', 0, TOTAL);
    m.timer(240, 'COUNCIL KNOCK-OFF', "It's 3:30. Council knocks off. Bev drives away with an empty van and a grudge.");
    m.say('ibis_intro');
  },
  update(m, dt) {
    const d = m.data, P = m.player;
    const running = (P.speed || 0) > SPOOK_V || !!P.riding || !!P.driving;
    let near = null, nd = GRAB_R;
    for (const b of d.birds) {
      b.t += dt;
      const dp = Math.hypot(b.x - P.x, b.z - P.z);
      switch (b.state) {
        case 'raid':
        case 'wander': {
          if (dp < SPOOK_R && running) {
            b.state = 'fly'; b.t = 0; b.from = { x: b.x, z: b.z }; b.to = newHome(m, b); d.flushes++;
            m.sound('ibis', { x: b.x, z: b.z });
            if (d.flushes === 1 || m.rng() < 0.25) m.say('ibis_flush');
            break;
          }
          if (b.state === 'raid') {
            b.heading += Math.sin(m.t * 0.7 + b.i) * dt * 0.8;
            if (b.t > 6 + b.i) { b.state = 'wander'; b.t = 0; b.tx = b.home.x + (m.rng() - 0.5) * 5; b.tz = b.home.z + (m.rng() - 0.5) * 5; }
          } else {
            const dx = b.tx - b.x, dz = b.tz - b.z, L = Math.hypot(dx, dz);
            if (L > 0.3) { b.x += dx / L * 0.6 * dt; b.z += dz / L * 0.6 * dt; b.heading = Math.atan2(dx, dz); }
            if (b.t > 4) { b.state = 'raid'; b.t = 0; }
          }
          if (dp < nd && d.carried.length < CARRY) { nd = dp; near = b; }
          break;
        }
        case 'fly': {
          const k = clamp(b.t / 1.6);
          b.x = b.from.x + (b.to.x - b.from.x) * k; b.z = b.from.z + (b.to.z - b.from.z) * k;
          b.y = Math.sin(k * Math.PI) * 3.2; b.heading = Math.atan2(b.to.x - b.from.x, b.to.z - b.from.z);
          if (k >= 1) { b.y = 0; b.home = { x: b.to.x, z: b.to.z }; b.state = 'wander'; b.t = 0; b.tx = b.x; b.tz = b.z; }
          break;
        }
        case 'carried': {
          const side = b.slot === 0 ? 1 : -1, h = P.heading || 0;
          const fx = Math.sin(h), fz = Math.cos(h), rx = -fz, rz = fx;   // right of heading = (-fz, fx)
          b.x = P.x + rx * 0.42 * side + fx * 0.15; b.z = P.z + rz * 0.42 * side + fz * 0.15; b.y = (P.y || 0) + 0.75; b.heading = h;
          if (m.rng() < dt * 0.25) m.sound('ibis', { x: b.x, z: b.z, quiet: true });
          break;
        }
      }
      b.fx.set({ x: b.x, y: b.y, z: b.z, heading: b.heading, pose: b.state === 'fly' ? 'fly' : b.state === 'carried' ? 'carried' : b.state === 'raid' ? 'peck' : 'walk', visible: b.state !== 'caged' });
      if (b.tag) b.tag.set({ x: b.x, y: b.y + 1.5, z: b.z, visible: b.state !== 'caged' && b.state !== 'carried' });
    }
    d.near = near;
    m.hint(near ? (near.kev ? 'E — grab Big Kev (from BEHIND or he bites!)' : 'E — grab the bin chicken') : d.carried.length >= CARRY ? 'Arms full: take them to the van' : '');
    // deliver
    if (d.carried.length) {
      if (!m.hud.waypoint) m.waypoint(d.drop.x, d.drop.z, 4, 'Council van');
      if (m.atWaypoint()) {
        for (const b of d.carried) { b.state = 'caged'; d.caged++; }
        m.sound('cage'); m.big(`+${d.carried.length} IN THE VAN`, 1.1, '#9fe38b');
        d.carried.length = 0;
        m.clearWaypoint();
        m.counter('In the van', d.caged, TOTAL);
        m.say(d.caged >= TOTAL ? 'ibis_last' : 'ibis_cage');
        if (d.caged >= TOTAL) {
          const left = m.stopTimer();
          m.style(Math.max(0, 4 - d.flushes), 4, d.flushes ? `Flushed ${d.flushes} bird${d.flushes > 1 ? 's' : ''}` : 'Silent as a ninja: zero flushes');
          m.style(d.kevClean ? 2 : 0, 2, d.kevClean ? 'Nabbed Big Kev from behind' : `Big Kev bit you ${d.bites}x`);
          m.stats.flushes = d.flushes;
          m.pass({ speed: clamp(left / 110), headline: 'CHIEF BIN CHICKEN WHISPERER' });
        }
      }
    } else if (m.hud.waypoint) m.clearWaypoint();
    m.syncBlips(d.birds, b => b.state !== 'caged' && b.state !== 'carried', (o, b) => { o.x = b.x; o.z = b.z; o.kind = 'ibis'; o.color = b.kev ? '#ffd24a' : '#ffffff'; o.label = b.kev ? 'Big Kev' : ''; });
  },
  key(m, code, down) {
    const d = m.data, P = m.player;
    if (!down || code !== 'KeyE' || !d.near) return false;
    const b = d.near;
    if (b.kev) {
      // "behind" = the player is on the side the bird is facing away from
      const fx = Math.sin(b.heading), fz = Math.cos(b.heading);
      const tx = P.x - b.x, tz = P.z - b.z, L = Math.hypot(tx, tz) || 1;
      if ((tx * fx + tz * fz) / L > -0.2) {
        d.bites++;
        m.env.hurt(4, b.x, b.z); m.sound('peck'); m.big('BIG KEV BIT YOU!', 1, '#ff6b5a'); m.say('ibis_kev_bite');
        b.state = 'fly'; b.t = 0; b.from = { x: b.x, z: b.z }; b.to = newHome(m, b);
        return true;
      }
      if (d.bites === 0) d.kevClean = true;
      m.say('ibis_kev_got');
    } else if (m.rng() < 0.5) m.say('ibis_grab');
    b.state = 'carried'; b.slot = d.carried.length; d.carried.push(b);
    m.sound('ibis', { x: b.x, z: b.z });
    return true;
  },
  end(m, ok) { if (!ok) m.say('ibis_fail'); },
  trace(m) { const d = m.data; return `caged ${d.caged} carried ${d.carried.length} birds ${d.birds.map(b => b.state[0] + (b.kev ? 'K' : '') + '@' + b.x.toFixed(0) + ',' + b.z.toFixed(0)).join(' ')}`; },
  bot(m, sim) {
    const d = m.data, P = m.player;
    if (d.carried.length >= CARRY || (d.carried.length && !d.birds.some(b => b.state === 'raid' || b.state === 'wander'))) { sim.walkTo(m.hud.waypoint || d.drop, 7); return; }
    let best = null, bd = 1e9;
    for (const b of d.birds) if (b.state === 'raid' || b.state === 'wander') { const dd = Math.hypot(b.x - P.x, b.z - P.z); if (dd < bd) { bd = dd; best = b; } }
    if (!best) { if (d.carried.length) sim.walkTo(m.hud.waypoint || d.drop, 7); return; }
    // approach Kev from behind: aim for a point behind his tail
    let tx = best.x, tz = best.z;
    if (best.kev) { tx -= Math.sin(best.heading) * 1.2; tz -= Math.cos(best.heading) * 1.2; }
    sim.walkTo({ x: tx, z: tz }, bd > SPOOK_R + 3 ? 7 : 3);
    if (d.near === best && Math.hypot(tx - P.x, tz - P.z) < 0.6 + (best.kev ? 0 : 1.2)) sim.press('KeyE');
  },
};
