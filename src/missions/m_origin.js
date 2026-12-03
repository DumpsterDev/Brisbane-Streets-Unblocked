// MAROON PRIDE — State of Origin week. Conversion kicks through rugby league posts on a real City Botanic Gardens
// lawn, then run a signed Maroons jersey up to the Riverside (Eagle St) while a Blues fan tries to snatch it.
import { clamp } from './core.js';
import { KickDrill } from './kick.js';
import { snapTo, SNAP_CODES } from './locate.js';

const TEES = [[0, 20], [-7, 23], [9, 26], [-12, 28], [4, 31]];   // [lateral, distance] from the posts, metres

/** Pick the posts direction on the lawn with the most room on both sides of the field centre. */
function layField(W, F) {
  const ok = (x, z) => SNAP_CODES.grass.includes(W.surfaceAt(x, z)) || W.surfaceAt(x, z) === 11;
  let best = null;
  for (let k = 0; k < 16; k++) {
    const a = k / 16 * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    let score = 0;
    for (let s = -18; s <= 16; s += 2) for (const lat of [-12, 0, 12]) if (ok(F.x + dx * s - dz * lat, F.z + dz * s + dx * lat)) score++;
    if (!best || score > best.score) best = { dx, dz, score };
  }
  const P = { x: F.x + best.dx * 14, z: F.z + best.dz * 14, nx: -best.dx, nz: -best.dz, lx: -best.dz, lz: best.dx };
  const tees = TEES.map(([L, D]) => ({ x: P.x + P.nx * D + P.lx * L, z: P.z + P.nz * D + P.lz * L }));
  return { P, tees };
}

function startDelivery(m) {
  const d = m.data, drop = m.loc.drop;
  d.drill.remove(); d.drill = null;
  m.setPhase('deliver');
  m.hint('');
  d.hasJersey = true; d.snatches = 0; d.sidesteps = 0; d.startLen = m.distTo(drop.x, drop.z);
  d.jerseyFx = m.spawn('carry', { kind: 'jersey' });
  m.objective('Run the signed Maroons jersey to Kylie at the Riverside', 'Watch out for Blues fans. CTRL to sidestep a tackle.');
  m.waypoint(drop.x, drop.z, 4, 'Kylie · Riverside');
  m.timer(Math.max(120, d.startLen / 4 + 40), 'KICK-OFF', 'Kick-off! Kylie watched the anthem without her lucky jersey.');
  d.kylie = m.npc({ name: 'Kylie', role: 'fan', look: { skin: 0xf1c7a5, hair: 0xd9c08a, shirt: 0x7a1f3d, jersey: true, pants: 0x1a1a1a, shorts: true, shoes: 0xffffff, hairStyle: 'long', female: true }, x: drop.x, z: drop.z, heading: 0 });
  m.say('ori_jersey');
}

function spawnBlue(m) {
  const d = m.data, P = m.player, drop = m.loc.drop, W = m.env.W;
  let fx = drop.x - P.x, fz = drop.z - P.z; const L = Math.hypot(fx, fz) || 1; fx /= L; fz /= L;
  let spot = null;
  for (const [ahead, side] of [[16, 9], [16, -9], [12, 12], [12, -12], [20, 0], [8, 10], [-10, 8]]) {
    const x = P.x + fx * ahead - fz * side, z = P.z + fz * ahead + fx * side;
    spot = snapTo(W, x, z, { codes: SNAP_CODES.any, maxR: 6 });
    if (spot) break;
  }
  if (!spot) spot = { x: P.x - fx * 12, z: P.z - fz * 12 };
  d.blue = m.npc({ name: 'Cockroach', role: 'rival', look: { skin: 0xf0caa8, hair: 0x2a1d14, shirt: 0x3d8fd8, pants: 0x1c2e5c, shorts: true, shoes: 0xffffff, hat: 0x7fb8f0, hairStyle: 'short' }, x: spot.x, z: spot.z, heading: 0 });
  d.blueTag = m.spawn('label', { text: 'BLUES FAN', color: '#6fb6ff', follow: d.blue, y: 2.25 });
  d.blueState = 'chase'; d.blueT = 0; d.farT = 0;
  m.say('ori_blue_spot');
}

function recover(m) {
  const d = m.data, b = d.blue;
  if (d.blueState !== 'flee') return;
  d.hasJersey = true; d.blueState = 'beaten'; d.blueT = 0; b.down = 3;
  m.big('GOT IT BACK!', 1.2, '#9fe38b'); m.sound('punch'); m.say('ori_recover');
  m.objective('Run the signed Maroons jersey to Kylie at the Riverside', 'Nearly there. Keep it tucked under your arm.');
}

export default {
  id: 'origin',
  title: 'Maroon Pride',
  icon: 'league',
  color: '#8a1538',
  difficulty: 2,
  est: '4 min',
  blurb: "It's State of Origin week and Uncle Wally's running a Maroons fan day in the City Botanic Gardens. Slot three conversions from five, " +
    "and he'll trust you to run a jersey signed by the whole '95 squad up to Kylie at the Riverside before kick-off. There's a Blues fan lurking. Don't let the cockroach get it.",
  pay: { base: 55, speed: 35, style: 40 },
  cooldown: 150,
  giver: { name: 'Uncle Wally', role: 'fan', look: { skin: 0xd7a07a, hair: 0x777777, shirt: 0x7a1f3d, jersey: true, pants: 0x1a1a1a, shorts: true, shoes: 0xf4f4f4, hat: 0x7a1f3d, beard: true, hairStyle: 'short' } },
  where: {
    giver: { xz: [622, 506], snap: 'foot', maxSnap: 30, label: 'Maroons fan day · City Botanic Gardens' },
    field: { xz: [660, 515], snap: 'lawn', clear: 20, avoid: 'tree', avoidR: 12, maxSnap: 60, label: 'Kicking lawn' },
    drop: { place: 'Riverside Centre', latlon: [-27.466659, 153.030431], snap: 'foot', maxSnap: 40, label: 'Riverside · Eagle St' },
  },
  start(m) {
    const d = m.data, F = m.loc.field;
    const { P, tees } = layField(m.env.W, F);
    d.P = P; d.tees = tees.map(t => snapTo(m.env.W, t.x, t.z, { codes: SNAP_CODES.any, maxR: 4 }) || t);
    d.posts = m.spawn('goalposts', { type: 'league', x: P.x, z: P.z, lx: P.lx, lz: P.lz, color: 0x7a1f3d });
    d.goals = 0;
    m.setPhase('toTee');
    m.objective('Take the kicking tee on the lawn', 'Slot 3 conversions from 5. Rugby league: between the sticks and over the bar.');
    m.waypoint(d.tees[0].x, d.tees[0].z, 2.5, 'Kicking tee');
    m.timer(150, 'WARM-UP', "Uncle Wally got sick of waiting and handed the boot to his nephew.");
    m.say('ori_intro');
  },
  update(m, dt) {
    const d = m.data, P = m.player;
    switch (m.phase) {
      case 'toTee':
        if (m.atWaypoint()) {
          m.clearWaypoint(); m.stopTimer();
          m.setPhase('kicks');
          m.objective('Conversions: slot 3 from 5', 'A / D aim for the wind · hold SPACE, release in the green');
          d.drill = new KickDrill(m, {
            type: 'league', posts: d.P, tees: d.tees, windMax: 3.5,
            onShot: (r, i, dr) => {
              if (r === 'goal') { d.goals++; m.sound('cheer'); m.big('GOAL!', 1.2, '#f2c418'); m.say(d.goals === 3 ? 'ori_goal_3' : 'ori_goal'); }
              else if (r === 'post') { m.big('OFF THE POST!', 1.2, '#ff6b5a'); m.say('ori_post'); }
              else { m.sound('groan'); m.big(r === 'under' ? 'UNDER THE BAR' : r === 'short' ? 'SHORT!' : dr.shanked ? 'SHANKED IT!' : 'WIDE!', 1.2, '#ff6b5a'); m.say('ori_miss'); }
              m.counter('Goals', d.goals, 3);
            },
          });
          m.counter('Goals', 0, 3);
        }
        break;
      case 'kicks': {
        const dr = d.drill;
        dr.update(dt);
        const left = dr.tees.length - dr.results.length;
        if (dr.state === 'watch' || dr.done) {
          if (d.goals + left < 3 && (dr.done || dr.wait < 0.2)) { m.fail("Uncle Wally: you kick like a Blues fan. He's keeping the jersey."); return; }
          if (dr.done) {
            m.style(d.goals, 5, `${d.goals}/5 conversions`);
            d.kickTime = m.t;
            startDelivery(m);
          }
        }
        break;
      }
      case 'deliver': {
        const drop = m.loc.drop;
        if (d.jerseyFx) d.jerseyFx.set({ visible: d.hasJersey });
        const done = 1 - m.distTo(drop.x, drop.z) / d.startLen;
        if (!d.blue && done > 0.3) spawnBlue(m);
        if (d.blue) {
          const b = d.blue, db = Math.hypot(b.x - P.x, b.z - P.z);
          d.blueT += dt;
          if (d.blueState === 'chase') {
            b.moveTo(P.x, P.z, 6.1, dt);
            if (b.stuckT > 2.2 && db > 10) {       // he cut through an arcade: pop up behind the player, out of sight
              const bx = P.x - Math.sin(P.heading || 0) * 14, bz = P.z - Math.cos(P.heading || 0) * 14;
              const s = snapTo(m.env.W, bx, bz, { codes: SNAP_CODES.any, maxR: 8 });
              if (s) b.place(s.x, s.z);
            }
            if (db < 1.15 && d.hasJersey) {
              if (m.env.dodging()) { d.sidesteps++; b.down = 1.6; d.blueState = 'stumble'; d.blueT = 0; m.big('SIDESTEP!', 1, '#9fe38b'); m.say('ori_sidestep'); m.sound('whoosh'); }
              else {
                d.hasJersey = false; d.snatches++; d.blueState = 'flee'; d.blueT = 0; d.farT = 0;
                m.big('JERSEY SNATCHED!', 1.4, '#6fb6ff'); m.say('ori_snatch'); m.sound('hurt');
                m.env.hurt(4, b.x, b.z);
                m.objective('Get the jersey back off the Blues fan!', 'Chase him down and punch (F) to wrestle it back');
              }
            }
            if (d.blueT > 45 && db > 50) { d.blueState = 'gone'; b.visible = false; d.blueTag = m.release(d.blueTag); }
          } else if (d.blueState === 'stumble') {
            if (d.blueT > 1.8) { d.blueState = 'chase'; d.blueT = 0; }
          } else if (d.blueState === 'flee') {
            let ax = b.x - P.x, az = b.z - P.z; const l = Math.hypot(ax, az) || 1;
            b.moveTo(b.x + ax / l * 10 - 3, b.z + az / l * 10, 5.9, dt);
            if (db > 60) { d.farT += dt; if (d.farT > 3) { m.fail("The Blues fan got away with the jersey. It'll be hanging in a Sydney pub by Friday."); return; } }
            else d.farT = 0;
            if (db < 1.0) { d.grabT = (d.grabT || 0) + dt; if (d.grabT > 0.7) recover(m); }
            else d.grabT = 0;
          } else if (d.blueState === 'beaten') {
            if (d.blueT > 3 && !d.gaveUp) { d.gaveUp = true; m.say('ori_blue_giveup'); b.down = 0; }
            if (d.gaveUp) { let ax = b.x - P.x, az = b.z - P.z; const l = Math.hypot(ax, az) || 1; b.moveTo(b.x + ax / l * 10, b.z + az / l * 10, 3, dt); }
          }
          const pr = Math.max(0, 1 - db / 25);
          m.meter2('Blues fan', d.blueState === 'chase' ? pr : 0, '#3d8fd8', d.blueState === 'chase' ? `${Math.round(db)} m` : '');
        }
        if (d.hasJersey && m.atWaypoint()) {
          const left = m.stopTimer();
          m.say('ori_pass');
          if (d.snatches === 0) m.style(2, 2, 'Jersey never left your hands'); else m.style(0, 2, `Jersey snatched ${d.snatches}x`);
          if (d.sidesteps) m.style(1, 1, `${d.sidesteps} sidestep${d.sidesteps > 1 ? 's' : ''} on a Blues fan`); else m.style(0, 1);
          m.stats.goals = `${d.goals}/5`;
          m.pass({ speed: clamp(left / 60), headline: d.goals === 5 ? 'THE NEW THURSTON' : 'QUEENSLANDER!' });
        }
        break;
      }
    }
  },
  key(m, code, down) {
    const d = m.data;
    if (m.phase === 'kicks' && d.drill) return d.drill.key(code, down);
    if (m.phase === 'deliver' && down && (code === 'KeyF' || code === 'Mouse0') && d.blue && d.blueState === 'flee') {
      const b = d.blue, P = m.player, db = Math.hypot(b.x - P.x, b.z - P.z);
      if (db < 1.9) recover(m);
    }
    return false;
  },
  end(m, ok) { if (m.data.drill) m.data.drill.remove(); },
  bot(m, sim) {
    const d = m.data;
    if (m.phase === 'toTee') sim.walkTo(m.hud.waypoint, 5);
    else if (m.phase === 'kicks' && d.drill) d.drill.bot(sim);
    else if (m.phase === 'deliver') {
      if (!d.hasJersey && d.blue) { sim.walkTo(d.blue, 7.4); if (Math.hypot(d.blue.x - m.player.x, d.blue.z - m.player.z) < 1.8) sim.press('KeyF'); }
      else {
        if (d.blue && d.blueState === 'chase' && Math.hypot(d.blue.x - m.player.x, d.blue.z - m.player.z) < 2.5) sim.dodge();
        sim.walkTo(m.hud.waypoint, 7.2);
      }
    }
  },
};
