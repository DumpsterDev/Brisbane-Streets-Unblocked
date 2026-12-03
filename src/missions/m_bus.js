// ROUTE 199 — a shift behind the wheel of a Brisbane bus along the real Adelaide Street stops (OSM bus stops
// 19 -> 22 -> 24 -> 26 -> 28 -> 29). Stop in the kerb lane at each one, let the passengers on (hold still), and
// respect the timetable: stops are TIMING POINTS, so leaving early is as bad as running late. Hard braking and
// crashes cost passenger comfort. Uses the game's driving (ctx.spawnDriveable gives you a bus at the stop; any
// vehicle you are driving also counts, with a grumble from Trev).
import { clamp } from './core.js';

const DWELL = 4, WINDOW = 12;
const STOP = (n, near, label) => ({ point: 'busstop', name: new RegExp(`Adelaide St(reet)? Stop ${n}\\b`), near, xz: near, pointR: 80, snap: 'road', maxSnap: 30, label });

function target(m) {
  const d = m.data, s = d.stops[d.i];
  m.waypoint(s.x, s.z, 10, s.label, { road: true, color: '#d7262e' });
  m.objective(`Next stop: ${s.label}`, `Stop ${d.i + 1} of ${d.stops.length} · pull into the kerb lane and stop`);
  m.counter('Stops', d.i, d.stops.length);
  m.hint('');
}

function depart(m, terminus = false) {
  const d = m.data, sch = d.sched[d.i];
  // + late, - early. At the terminus only lateness counts (arriving early there is fine).
  const dev = terminus ? Math.max(0, d.clock - sch) : d.clock - sch;
  if (dev < -1.5) { d.early++; d.comfort = Math.max(0, d.comfort - 6); m.big('LEFT EARLY!', 1.2, '#ff6b5a'); m.say('bus_early'); d.late.push(Math.min(30, -dev * 2)); }
  else if (dev > WINDOW) { d.late.push(Math.min(30, dev - WINDOW)); m.big('RUNNING LATE', 1, '#ffb060'); }
  else { d.late.push(0); m.big('ON TIME', 1, '#9fe38b'); if (m.rng() < 0.5) m.say('bus_ontime'); }
  d.pax += d.board - d.alight;
  m.sound('ding');
  d.i++;
  if (d.i >= d.stops.length) {
    m.stopTimer();
    const punct = 1 - d.late.reduce((a, b) => a + b, 0) / (d.late.length * 30);
    m.style(d.comfort / 100 * 3, 3, `Passenger comfort ${Math.round(d.comfort)}%`);
    m.style(d.early ? 0 : 1, 1, d.early ? `Left ${d.early} timing point${d.early > 1 ? 's' : ''} early` : 'Never left a timing point early');
    if (!d.isBus) m.note("Did the route in a " + ((m.player.driving && m.player.driving.type) || 'car').replace('_', ' ') + '. Trev is filing that under "creative".');
    m.stats.pax = `${d.pax} passengers on board`;
    m.say('bus_pass');
    m.pass({ speed: clamp(punct), headline: d.early === 0 && punct > 0.85 ? 'DRIVER OF THE MONTH' : 'SHIFT DONE' });
    return;
  }
  m.setPhase('route');
  target(m);
}

export default {
  id: 'bus',
  title: 'Route 199',
  icon: 'bus',
  color: '#d7262e',
  difficulty: 3,
  est: '4 min',
  vehicle: true,
  blurb: "The 199's driver has called in sick (the footy was on) and depot boss Trev is desperate. Take the bus up Adelaide Street: pull in at each stop, " +
    'hold still while the punters board, and stick to the timetable. Leaving a timing point early is a hanging offence. Go easy on the brakes.',
  pay: { base: 60, speed: 40, style: 40 },
  cooldown: 160,
  keepGiver: true,
  needs(env) { return env.canDrive ? '' : 'needs the driving hooks (ctx.spawnDriveable or crime)'; },
  giver: { name: 'Trev', role: 'supervisor', look: { skin: 0xe0ac86, hair: 0x6b4a2b, shirt: 0xdfe9f5, pants: 0x2f3540, shoes: 0x151515, lanyard: true, hairStyle: 'short', beard: true } },
  where: {
    giver: { point: 'busstop', name: /Adelaide St(reet)? Stop 19\b/, near: [18, 52], xz: [18, 52], pointR: 80, snap: 'foot', maxSnap: 12, label: 'Adelaide St Stop 19 · City Hall' },
    depot: STOP(19, [18, 52], 'Your bus · Stop 19'),
    s1: STOP(22, [144, -57], 'Stop 22 · near City Hall'),
    s2: STOP(24, [243, -144], 'Stop 24 · near Edward St'),
    s3: STOP(26, [295, -190], 'Stop 26 · Anzac Square'),
    s4: STOP(28, [483, -353], 'Stop 28 · near Hutton Lane'),
    s5: STOP(29, [615, -467], 'Stop 29 · near Wharf St'),
  },
  start(m) {
    const d = m.data, dep = m.loc.depot;
    d.stops = [m.loc.s1, m.loc.s2, m.loc.s3, m.loc.s4, m.loc.s5];
    d.i = 0; d.comfort = 100; d.pax = 6 + Math.floor(m.rng() * 5); d.late = []; d.early = 0; d.bumpT = 0; d.outT = 0; d.lastSV = 0;
    const heading = dep.dirx !== undefined ? Math.atan2(dep.dirx, dep.dirz) : 0;
    d.bus = m.env.spawnDriveable ? m.env.spawnDriveable('bus', dep.x, dep.z, heading) : null;
    m.setPhase('board');
    if (d.bus) { m.objective('Hop in the driver\'s seat (E)', 'Your bus is at the kerb on Adelaide St'); m.waypoint(d.bus.x, d.bus.z, 5, 'Your bus'); }
    else { m.objective('Get behind the wheel of anything (E on a car)', 'No bus in the depot today. Trev says any ute will do.'); m.clearWaypoint(); }
    m.timer(120, 'DEPARTS', 'The 199 sat at City Hall with no driver. Trev is not coping.');
    m.say('bus_intro');
  },
  update(m, dt) {
    const d = m.data, P = m.player;
    const car = P.driving;
    if (m.phase === 'board') {
      if (d.bus && !car) m.waypoint(d.bus.x, d.bus.z, 5, 'Your bus');
      if (car) {
        d.isBus = car.type === 'bus' || car.type === 'glider';
        if (!d.isBus) m.say('bus_not_a_bus');
        // timetable from here: ~7 m/s between stops plus dwell
        let t = 14, px = P.x, pz = P.z;
        d.sched = d.stops.map(s => { t += Math.hypot(s.x - px, s.z - pz) / 7 + DWELL + 2; px = s.x; pz = s.z; return t; });
        d.clock = 0;
        m.stopTimer();
        m.setPhase('route');
        target(m);
        m.timer(d.sched[d.sched.length - 1] + 80, 'SHIFT', 'Route cancelled. Council sent a replacement bus and Trev sent you home.');
        m.say('bus_depart');
      }
      return;
    }
    if (m.phase !== 'route' && m.phase !== 'dwell') return;
    d.clock += dt;
    // left the bus?
    if (!car) {
      d.outT += dt;
      m.hint(`Get back in your ${d.isBus ? 'bus' : 'vehicle'}! (${Math.max(0, 25 - d.outT).toFixed(0)} s)`);
      if (d.outT > 25) { m.fail('You abandoned your bus on Adelaide Street. The passengers are writing letters to the paper.'); return; }
      return;
    }
    d.outT = 0;
    if (m.env.wanted && m.env.wanted() >= 2) { m.fail('QPS pulled the 199 over. Turns out bus drivers are meant to stop for red lights.'); return; }
    // comfort: a crash is a big jump in speed within one frame; slamming the brakes at speed (> ~30 km/h) spills coffees.
    // Ordinary braking into a stop is fine.
    const sv = car.v || 0, v = Math.abs(sv), dv = sv - d.lastSV, acc = dv / Math.max(dt, 1e-3);
    d.lastSV = sv; d.bumpT -= dt;
    if (d.bumpT < 0 && d.clock > 1) {
      const crash = Math.abs(dv) > 3.5, slam = acc < -11 && v > 8;
      if (crash || slam) {
        d.bumpT = 1.5;
        d.comfort = Math.max(0, d.comfort - (crash ? 12 : 5));
        m.big(crash ? 'CRASH! Passengers everywhere' : 'Hard braking! Coffees everywhere', 0.9, '#ff6b5a');
        if (crash || m.rng() < 0.5) m.say(crash ? 'bus_crash' : 'bus_brake');
      }
    }
    m.meter2('Comfort', d.comfort / 100, d.comfort > 60 ? '#9fe38b' : '#ff8a3c', `${Math.round(d.comfort)}%`);
    const s = d.stops[d.i], sch = d.sched[d.i];
    const at = m.near(s.x, s.z, 10);
    const due = sch - d.clock;
    if (m.phase === 'route') {
      m.meter('Timetable', clamp(0.5 + due / 60), due >= 0 ? '#6fd0ff' : '#ff8a3c', due >= 0 ? `due in ${Math.ceil(due)} s` : `${Math.ceil(-due)} s late`);
      if (at && v < 0.8) {
        m.setPhase('dwell'); d.dw = 0; d.board = 1 + Math.floor(m.rng() * 5); d.alight = Math.floor(m.rng() * 3);
        m.sound('doors'); m.env.busDoors && m.env.busDoors(car, 1);
        m.objective(`${s.label}: doors open, hold still`, `${d.board} getting on, ${d.alight} getting off`);
      }
    } else {
      d.dw += dt;
      if (v > 1.2) {
        // pulled away before everyone was on (or before the timing point)
        m.env.busDoors && m.env.busDoors(car, 0);
        if (d.dw < DWELL) { d.comfort = Math.max(0, d.comfort - 10); m.big('DOORS! Someone got left behind', 1.2, '#ff6b5a'); m.say('bus_doors'); m.setPhase('route'); return; }
        depart(m); return;
      }
      const dueDep = sch - d.clock;
      if (d.dw >= DWELL) {
        if (dueDep > 0) { m.hint(`Timing point: hold until departure (${Math.ceil(dueDep)} s)`); m.meter('Timetable', clamp(0.5 + dueDep / 60), '#6fd0ff', `depart in ${Math.ceil(dueDep)} s`); }
        else { m.hint('All aboard. Pull out when it\'s safe (W)'); m.meter('Timetable', clamp(0.5 + dueDep / 60), '#9fe38b', dueDep > -WINDOW ? 'on time: GO' : `${Math.ceil(-dueDep)} s late`); }
      } else m.meter('Boarding', d.dw / DWELL, '#f2c418', `${Math.ceil(DWELL - d.dw)} s`);
      if (d.dw >= DWELL && d.i === d.stops.length - 1) depart(m, true);    // the terminus: no need to pull away
    }
  },
  end(m, ok) { if (!ok) m.say('bus_fail'); },
  bot(m, sim) {
    const d = m.data, P = m.player;
    if (m.phase === 'board') { if (d.bus) sim.enterCar(d.bus); return; }
    const s = d.stops[d.i];
    if (!s) return;
    if (m.phase === 'route') sim.driveTo(s, 8);
    else if (m.phase === 'dwell') {
      sim.driveTo(null, 0);
      if (d.dw >= DWELL && d.clock >= d.sched[d.i] + 0.5 && d.i < d.stops.length - 1) sim.driveOff(1.4);
    }
  },
};
