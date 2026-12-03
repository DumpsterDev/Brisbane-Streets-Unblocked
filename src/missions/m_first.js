// FIRST RIDE — the first minute. Jas from the scooter hire meets a new player on the City Hall steps (King George Square, where
// everyone spawns), and the job is short and impossible to miss: grab one of the scooters parked right there (E), then
// scoot up Adelaide St to Anzac Square (~350 m: about a minute on the road, two on the footpath) and pull up at the
// Eternal Flame for a fireworks welcome. Walking it counts too (no style bonus): nobody gets stuck on step one.
// Started by itself on a first Play (src/firstminute.js) and replayable from Jas like any other job. `yields`: it
// steps aside quietly (no MISSION FAILED) when the player takes another job, so it never blocks the rest of the game.
import { clamp } from './core.js';

const PAR = 75;          // s for the full speed bonus (a scooter on the road does it in ~55-65 s)
const SLOW = 210;        // s: no speed bonus left
const GIVE_UP = 600;     // s: an idle player is let go (gently)
const QLD = [0x8c2447, 0xf1c65b, 0xffffff];   // maroon, gold, white

export default {
  id: 'first',
  title: 'First Ride',
  icon: 'scooter',
  color: '#3fae4a',
  difficulty: 1,
  est: '1-2 min',
  yields: true,
  blurb: "Jas from the scooter hire is shouting new riders their first scoot. Grab one of the scooters parked by City Hall, ride up " +
    "Adelaide Street to Anzac Square and pull up at the Eternal Flame. The road is quicker, the footpath is safer, and " +
    "the Queen Street Mall is no-ride.",
  pay: { base: 30, speed: 50, style: 20 },
  cooldown: 90,
  hidden: true,   // (2026-10-10: no Jas standing in King George Square, not in the journal - ?intro=1 / tests only)
  giver: { name: 'Jas', role: 'lime', look: { skin: 0xe9b48f, hair: 0x2b1a12, shirt: 0x3fae4a, pants: 0x23262c, shoes: 0xf2f2f2, hairStyle: 'ponytail', female: true, lanyard: true } },
  where: {
    giver: { place: 'King George Square', xz: [34, -26], offset: [-9, 3], snap: 'foot', maxSnap: 15, label: 'Jas from the scooter hire · King George Square' },
    dest: { place: 'Anzac Square', xz: [309, -262], snap: 'foot', maxSnap: 30, label: 'Anzac Square · Eternal Flame' },
  },
  start(m) {
    const d = m.data, P = m.player;
    Object.assign(d, { x0: P.x, z0: P.z, rode: false, half: false, rideT: 0, fw: null, arriveT: 0, scooter: null });
    const list = typeof m.env.scooters === 'function' ? m.env.scooters() : m.env.scooters || [];
    let best = null, bd = 40;
    for (const s of list) { if (!s || s.fallen || s.ebike) continue; const dd = Math.hypot(s.x - P.x, s.z - P.z); if (dd < bd) { bd = dd; best = s; } }
    d.scooter = best;
    m.say('first_intro');
    if (best) {
      m.setPhase('grab');
      m.objective('Grab a scooter. They are parked right here', 'Walk up to one and press E (phone: the hand button)');
      m.waypoint(best.x, best.z, 2.5, 'Scooter');
    } else this.go(m, false);
  },
  /** on to Anzac Square (on a scooter, or on foot) */
  go(m, riding) {
    const dest = m.loc.dest, d = m.data;
    m.setPhase('ride');
    m.objective('Ride up Adelaide St to Anzac Square', riding ? 'Follow the beam. Road is quicker, footpath is safer. No riding in the Mall!' : 'Follow the beam (or grab a scooter on the way)');
    m.waypoint(dest.x, dest.z, 12, 'Anzac Square');
    d.dist0 = Math.max(60, m.distTo(dest.x, dest.z));
    m.say(riding ? 'first_go' : 'first_walk');
  },
  update(m, dt) {
    const d = m.data, P = m.player;
    const onLyme = !!(P.riding && !P.riding.ebike);
    if (onLyme) { d.rode = true; d.rideT += dt; }
    if (m.phase === 'grab') {
      const s = d.scooter;
      if (s && !s.fallen && P.riding !== s) m.waypoint(s.x, s.z, 2.5, 'Scooter');   // (it can be knocked about)
      if (onLyme) this.go(m, true);
      else if (m.phaseT > 45 || Math.hypot(P.x - d.x0, P.z - d.z0) > 35) this.go(m, false);
      return;
    }
    if (m.phase === 'ride') {
      const dest = m.loc.dest, left = m.distTo(dest.x, dest.z);
      const par = clamp(1 - Math.max(0, m.t - PAR) / (SLOW - PAR));
      m.meter('Par 1:15', par, par > 0.6 ? '#cefa57' : par > 0.25 ? '#f1c65b' : '#ff8a3c', `${Math.max(0, Math.ceil(PAR - m.t))} s`);
      if (!d.half && left < d.dist0 * 0.5) { d.half = true; m.say('first_half'); }
      if (m.atWaypoint()) {
        m.setPhase('finale');
        m.clearWaypoint(); m.clearMeters();
        m.objective('Welcome to Brisbane!', '');
        d.arriveT = m.t;
        m.say('first_pass');
        m.big('WELCOME TO BRISBANE', 2.6, '#cefa57');
        m.sound('cheer', { x: P.x, z: P.z });
        // a little Queensland-coloured welcome over the square
        d.fw = m.spawn('fireworks', {});
        for (let i = 0; i < 4; i++) m.after(0.15 + i * 0.45, () => { try { d.fw?.shell?.({ x: dest.x + (i - 1.5) * 9, z: dest.z - 6 + (i % 2) * 8, height: 34 + i * 5, rise: 1.1, color: QLD[i % 3], color2: QLD[(i + 1) % 3], type: i === 3 ? 'ring' : 'peony', size: 0.7 }); } catch { /* fx optional */ } m.sound('launch', { x: dest.x, z: dest.z }); });
        m.after(2.9, () => {
          m.style(d.rode ? 1 : 0, 1, d.rode ? `Arrived by scooter (${Math.round(d.rideT)} s on the scooter)` : 'Walked it (next time try a scooter)');
          m.stats.time = `${Math.round(d.arriveT)} s from City Hall (par ${PAR} s)`;
          m.pass({ speed: clamp(1 - Math.max(0, d.arriveT - PAR) / (SLOW - PAR)), headline: d.arriveT <= PAR ? 'UNDER PAR' : 'WELCOME TO BRISBANE' });
        });
      }
    }
    if (m.phase !== 'finale' && m.t > GIVE_UP) m.fail('No rush. Jas will be at King George Square whenever you fancy that first ride.');
  },
  end(m, ok) { if (!ok && !m.quiet) m.say('first_fail'); },
  bot(m, sim) { if (m.hud.waypoint) sim.walkTo(m.hud.waypoint, 6); },
};
