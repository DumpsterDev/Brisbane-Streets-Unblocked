// SWOOPING SEASON — spring in Brisbane. Run Postie Pete's parcel through the City Botanic Gardens along the real
// park paths while magpies defend their nests in real OSM trees. Each swoop is telegraphed (warble, beak CLACK,
// shrinking ring): hit CTRL (dodge) right as it arrives. First win unlocks the ice-cream-container helmet with
// cable-tie spikes (halves pecks; U toggles it on the player).
import { clamp } from './core.js';
import { pointsNear, scatter, SNAP_CODES } from './locate.js';

const DIVE = 1.8, WARN = 1.05, TERRITORY = 30;

function makeBirds(m) {
  const d = m.data, W = m.env.W, used = new Set();
  const route = [m.loc.giver, ...d.cps];
  const birds = [];
  for (let i = 0; i + 1 < route.length; i++) {
    const a = route[i], b = route[i + 1];
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
    const n = i === route.length - 2 ? 2 : 1 + (i % 2);       // the last stretch has two
    const trees = pointsNear(W, 'tree', mx, mz, 45).filter(t => !used.has(t.id));
    for (let k = 0; k < n; k++) {
      let perch;
      if (trees[k]) { used.add(trees[k].id); perch = { x: trees[k].x, z: trees[k].z, real: true }; }
      else {
        const s = scatter(W, mx, mz, 22, 1, m.rng, { codes: SNAP_CODES.grass, rMin: 8, clear: 2 })[0] || { x: mx + 12, z: mz };
        perch = { x: s.x, z: s.z, real: false };
        m.spawn('gum', { x: s.x, z: s.z });
      }
      const fx = m.spawn('magpie', { x: perch.x, y: 7, z: perch.z });
      birds.push({ perch, fx, x: perch.x, y: 7, z: perch.z, state: 'perch', t: 0, cd: 1 + m.rng() * 2, heading: 0, sx: 0, sy: 0, sz: 0 });
    }
  }
  return birds;
}

export default {
  id: 'magpie',
  title: 'Swooping Season',
  icon: 'magpie',
  color: '#2b2b2b',
  difficulty: 3,
  est: '2 min',
  blurb: "It's September, which in Brisbane means one thing: magpies. Postie Pete's done his back in and needs a parcel run straight through the " +
    "Botanic Gardens to the Riverstage. The magpies know you're coming. Hit CTRL right as they swoop. Survive it and Pete'll give you his lucky helmet.",
  pay: { base: 40, speed: 40, style: 40 },
  cooldown: 120,
  giver: { name: 'Postie Pete', role: 'postie', look: { skin: 0xe0ac86, hair: 0xb58a4a, shirt: 0xd8312a, pants: 0x1f2a44, shorts: true, shoes: 0x222222, hat: 0xd8312a, hairStyle: 'short' } },
  where: {
    giver: { point: 'fountain', near: [495, 605], xz: [488, 604], snap: 'foot', maxSnap: 25, label: 'City Botanic Gardens · Alice St gate' },
    c1: { xz: [560, 650], snap: 'path', maxSnap: 25, label: 'Checkpoint 1' },
    c2: { xz: [615, 735], snap: 'path', maxSnap: 25, label: 'Checkpoint 2' },
    c3: { xz: [655, 835], snap: 'path', maxSnap: 25, label: 'Checkpoint 3' },
    c4: { xz: [700, 935], snap: 'path', maxSnap: 25, label: 'Checkpoint 4' },
    finish: { place: 'Brisbane Riverstage', xz: [640, 1090], snap: 'foot', maxSnap: 40, label: 'Brisbane Riverstage' },
  },
  start(m) {
    const d = m.data;
    d.cps = [m.loc.c1, m.loc.c2, m.loc.c3, m.loc.c4, m.loc.finish];
    d.cp = 0; d.pecks = 0; d.dodges = 0; d.swoops = 0;
    d.helmet = m.sys.progress.has('helmet');
    d.helmetFx = d.helmet ? m.spawn('helmet', {}) : null;
    d.birds = makeBirds(m);
    d.ring = m.widget('swoop', {});
    let len = 0, px = m.player.x, pz = m.player.z;
    for (const c of d.cps) { len += Math.hypot(c.x - px, c.z - pz); px = c.x; pz = c.z; }
    d.len = len;
    m.setPhase('run');
    m.objective('Run the parcel through the Gardens to the Riverstage', 'Magpies swoop from behind: hit CTRL just as the ring closes.');
    m.waypoint(d.cps[0].x, d.cps[0].z, 5, 'Checkpoint 1');
    m.counter('Checkpoints', 0, d.cps.length);
    m.timer(Math.round(len / 4.6 + 12), 'PARCEL DUE', "The parcel's late. The customer has already posted a one-star review on the community Facebook page.");
    m.blips(d.birds.map(b => ({ x: b.perch.x, z: b.perch.z, kind: 'magpie', color: '#222', label: '' })));
    m.say(d.helmet ? 'mag_intro_helmet' : 'mag_intro');
  },
  update(m, dt) {
    const d = m.data, P = m.player;
    // checkpoints
    if (m.atWaypoint()) {
      d.cp++;
      m.counter('Checkpoints', d.cp, d.cps.length);
      m.sound('objective');
      if (d.cp >= d.cps.length) {
        const left = m.stopTimer();
        const n = Math.max(1, d.swoops);
        m.style(d.dodges, n, `${d.dodges}/${d.swoops} swoops dodged`);
        m.style(Math.max(0, 3 - d.pecks), 3, d.pecks ? `Pecked ${d.pecks} time${d.pecks > 1 ? 's' : ''}` : 'Not a single peck');
        m.stats.pecks = d.pecks;
        if (m.sys.progress.unlock('helmet')) m.note('UNLOCKED: ice-cream-container helmet with cable-tie spikes (press U to wear it)');
        m.say('mag_pass');
        m.pass({ speed: clamp(left / 40), headline: d.pecks === 0 ? 'UNTOUCHABLE' : 'SURVIVED SPRING' });
        return;
      }
      const c = d.cps[d.cp];
      m.waypoint(c.x, c.z, d.cp === d.cps.length - 1 ? 6 : 5, d.cp === d.cps.length - 1 ? 'Riverstage' : `Checkpoint ${d.cp + 1}`);
      if (d.cp === 2) m.say('mag_halfway');
    }
    // magpies
    let diving = 0, ringT = -1;
    for (const b of d.birds) if (b.state === 'dive') diving++;
    for (const b of d.birds) {
      const dp = Math.hypot(P.x - b.perch.x, P.z - b.perch.z);
      b.t += dt; b.cd -= dt;
      if (b.state === 'perch') {
        b.x = b.perch.x; b.y = 7 + Math.sin(m.t * 3 + b.perch.x) * 0.05; b.z = b.perch.z;
        b.heading = Math.atan2(P.x - b.x, P.z - b.z);
        if (dp < TERRITORY && b.cd <= 0 && diving < (d.cp >= 3 ? 2 : 1)) {
          b.state = 'dive'; b.t = 0; diving++; d.swoops++;
          b.sx = b.x; b.sy = b.y; b.sz = b.z; b.warned = false;
          m.sound('magpie', { x: b.x, z: b.z });
        }
      } else if (b.state === 'dive') {
        const k = clamp(b.t / DIVE);
        // aim at a point just behind and above the player's head, curving in low from behind
        const hx = Math.sin(P.heading || 0), hz = Math.cos(P.heading || 0);
        const tx = P.x - hx * 1.2, ty = (P.y || 0) + 1.95, tz = P.z - hz * 1.2;
        const cx = (b.sx + tx) / 2 - hx * 8, cy = Math.max(b.sy, ty) + 2, cz = (b.sz + tz) / 2 - hz * 8;
        const u = 1 - k;
        b.x = u * u * b.sx + 2 * u * k * cx + k * k * tx; b.y = u * u * b.sy + 2 * u * k * cy + k * k * ty; b.z = u * u * b.sz + 2 * u * k * cz + k * k * tz;
        b.heading = Math.atan2(tx - b.x, tz - b.z);
        if (!b.warned && b.t > DIVE - WARN) { b.warned = true; m.sound('clack'); }
        if (b.t > DIVE - WARN) ringT = Math.max(ringT, clamp((b.t - (DIVE - WARN)) / WARN));
        if (b.t >= DIVE) {
          if (m.env.dodging()) { d.dodges++; m.big(d.dodges % 3 === 0 ? 'SWOOPED AND MISSED!' : 'DUCKED!', 0.9, '#9fe38b'); m.sound('whoosh'); if (m.rng() < 0.4) m.say('mag_dodge'); }
          else {
            d.pecks++;
            const dmg = d.helmet ? 3 : 7;
            m.env.hurt(dmg, b.x, b.z);
            m.sound(d.helmet ? 'clonk' : 'peck');
            m.big(d.helmet ? 'CLONK! (helmet)' : 'PECKED!', 0.9, '#ff6b5a');
            m.say(d.helmet ? 'mag_helmet' : m.rng() < 0.5 ? 'mag_peck' : 'mag_peck_2');
          }
          b.state = 'return'; b.t = 0; b.rx = b.x + hx * 10; b.rz = b.z + hz * 10; b.ox = b.x; b.oy = b.y; b.oz = b.z;
        }
      } else if (b.state === 'return') {
        const k = clamp(b.t / 2.2);
        if (k < 0.4) { const q = k / 0.4; b.x = b.ox + (b.rx - b.ox) * q; b.z = b.oz + (b.rz - b.oz) * q; b.y = b.oy + q * 2.5; }
        else { const q = (k - 0.4) / 0.6; b.x = b.rx + (b.perch.x - b.rx) * q; b.z = b.rz + (b.perch.z - b.rz) * q; b.y = b.oy + 2.5 + (7 - b.oy - 2.5) * q; }
        b.heading = Math.atan2(b.perch.x - b.x, b.perch.z - b.z);
        if (k >= 1) { b.state = 'perch'; b.cd = 4 + m.rng() * 3; }
      }
      b.fx.set({ x: b.x, y: b.y, z: b.z, heading: b.heading, flap: b.state !== 'perch', dive: b.state === 'dive' });
    }
    d.ring.set({ t: ringT, text: ringT >= 0 ? 'CTRL!' : '' });
  },
  end(m, ok) { if (!ok) m.say('mag_fail'); },
  bot(m, sim) {
    const d = m.data;
    sim.walkTo(m.hud.waypoint, 6.2);
    for (const b of d.birds || []) if (b.state === 'dive' && b.t > DIVE - 0.2 && b.t < DIVE) sim.dodge();
  },
};
