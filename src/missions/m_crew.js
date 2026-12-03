// E-BIKE CREW — Jaxon and his e-bike kids hang at Post Office Square (Queen Street, CBD) with a spare bike. Join them and the three of
// them ride WITH you (src/streetlife/riders.js crew: your track is their leader's trail): a tear across the river to
// the Queen Street Mall, wheelies together (Space held at speed: they copy you), a rip round King George Square that
// brings the cops (the crew's antics go on your record: env.heat), then lose the police and regroup at Roma Street
// Parkland. Police cars knock the kids off like any rider. Without the street-life crew (the headless tests) it is a
// plain three-beam ride with the same lines. (Moved from South Bank to the CBD at the owner's ask, 2026-10-25.)
import { clamp } from './core.js';

// the crew's bank by moment (src/missions/lines.js; four kids, four voices)
const BANK = {
  drift: ['crew_drift_1', 'crew_drift_2', 'crew_drift_3', 'crew_drift_4'],
  wheelie: ['crew_wheelie', 'crew_wheelie_2', 'crew_wheelie_3', 'crew_wheelie_4', 'crew_wheelie_5'],
  speed: ['crew_speed_1', 'crew_speed_2', 'crew_speed_3'],
  pass: ['crew_pass_1', 'crew_pass_2', 'crew_pass_3'],
  banter: ['crew_banter_1', 'crew_banter_2', 'crew_banter_3', 'crew_banter_4', 'crew_banter_5', 'crew_banter_6', 'crew_banter_7', 'crew_red_1', 'crew_ped_1'],
  youcrash: ['crew_youcrash_1', 'crew_youcrash_2', 'crew_youcrash_3'],
  cops: ['crew_cops_2', 'crew_cops_3', 'crew_cops_4', 'crew_mum_3'],
  mum: ['crew_mum_1', 'crew_mum_2', 'crew_mum_4', 'crew_mum_5'],
  film: ['crew_film_1', 'crew_film_2', 'crew_film_3', 'crew_film_4', 'crew_film_5', 'crew_film_6'],
  street: ['crew_ped_2', 'crew_ped_3', 'crew_ped_4', 'crew_ped_5', 'crew_ped_6', 'crew_ped_7'],
  drivers: ['crew_driver_1', 'crew_driver_2', 'crew_driver_3', 'crew_driver_4'],
  police: ['crew_cop_1', 'crew_cop_2', 'crew_cop_3', 'crew_cop_4'],
};
/** the next line of a bank, round in a shuffled order (no repeat until the bank is used up), at most one every gap s */
function chat(m, d, k, gap = 6) {
  if (m.t - (d.chatT ?? -99) < gap) return false;
  const q = d.q || (d.q = {});
  if (!q[k] || !q[k].length) { q[k] = BANK[k].slice(); for (let i = q[k].length - 1; i > 0; i--) { const j = Math.floor(m.rng() * (i + 1)); [q[k][i], q[k][j]] = [q[k][j], q[k][i]]; } }
  d.chatT = m.t; m.say(q[k].pop()); return true;
}

const T_PAR = 300, T_SLOW = 600, T_FAIL = 720;   // s (more room since the minute of wheelies, 2026-10-25)
const WHEELIE_NEED = 60;      // s of wheelies in total to finish (the owner: "a wheelie for 1 minute to complete"); added up, not one go
const WHEELIE_HOLD = 0.6;     // s the player's wheelie is up before the crew joins in
const HEAT_EVERY = 9;         // s between the crew's offences while they're rowdy and the cops aren't on you yet

export default {
  id: 'crew',
  title: 'E-Bike Crew',
  icon: 'ebike',
  color: '#1db954',
  difficulty: 2,
  est: '4-6 min',
  blurb: "Jaxon and the boys are hanging at Post Office Square with their e-bikes and a spare. Join the crew: tear down " +
    "Queen Street into the Mall, pop wheelies together (hold Space at speed, they'll copy you), rip up King George Square and " +
    "lose the cops out at Roma Street Parkland. You need a full minute of wheelies (added up) before the crew lets you in. The crew follows you, and the police don't care who's in front.",
  pay: { base: 40, speed: 50, style: 60 },
  cooldown: 150,
  giver: { name: 'Jaxon', role: 'kid', look: { kid: true, height: 0.94, age: 15, build: 'slim', skin: 0xe9b48f, hair: 0x2a1d14, hairStyle: 'short',
    shirt: 0x161616, sleeves: 'short', pants: 0x9fb6cf, lpat: 'denim', cut: 'knee',
    shoes: 0xf4f4f4, sneakers: 0xf7f7f7, socks: 0xf6f6f6, sockH: 0.2, backpack: 0x141414, mx: true } },
  where: {
    giver: { place: 'Post Office Square', xz: [351, -199], offset: [-25, -15], snap: 'foot', maxSnap: 40, label: "Jaxon's crew · Post Office Square" },
    mall: { place: 'Queen Street Mall', xz: [171, 83], snap: 'foot', maxSnap: 30, label: 'Queen Street Mall' },
    square: { place: 'King George Square', xz: [34, -26], snap: 'foot', maxSnap: 20, label: 'King George Square' },
    finish: { place: 'Roma Street Parkland', xz: [-473, -692], snap: 'foot', maxSnap: 40, label: 'Roma Street Parkland' },
  },
  start(m) {
    const d = m.data, g = m.loc.giver, P = m.player;
    const h = Math.atan2(m.loc.mall.x - g.x, m.loc.mall.z - g.z);
    Object.assign(d, { crew: m.env.crew || null, going: false, wT: 0, wCounted: false, wheelies: 0, banterT: 18, banterN: 0, heatT: 4, heated: 0,
      wTotal: 0, wDone: false, needW: !!m.env.canWheelie, copsSaid: false, radioSaid: false, lostSaid: false, downSaid: false, angrySaid: false, maxWanted: 0, chased: false, hp: P.hp, x0: P.x, z0: P.z });
    try { if (d.crew) d.crew.start(g.x, g.z, 3, h); } catch (e) { m.env.log?.('crew start threw: ' + e.message); d.crew = null; }
    // the spare bike: lent, mounted on the spot (the game; nothing in the headless tests)
    if (!P.riding && !P.driving) { try { d.bike = m.env.giveBike?.(g.x + Math.cos(h) * 1.4, g.z - Math.sin(h) * 1.4, h, 0x1db954, m.rng() < 0.5 ? 'delivery' : 'kid'); } catch { d.bike = null; } }   // (either e-bike)
    m.setPhase('ride');
    m.objective('Ride with the crew to the Queen Street Mall', d.needW ? 'Wheelie for 1 minute in total (hold Space at speed): the crew copies you' : 'Hold Space at speed for a wheelie: the crew copies you');
    m.waypoint(m.loc.mall.x, m.loc.mall.z, 8, 'Queen Street Mall');
    m.counter('Crew wheelies', 0);
    m.say('crew_intro');
  },
  update(m, dt) {
    const d = m.data, P = m.player, E = m.env;
    const wanted = E.wanted ? E.wanted() : 0;
    d.maxWanted = Math.max(d.maxWanted, wanted);
    if (wanted > 0) d.chased = true;
    // roll out: the crew sets off after you once you move
    if (!d.going && (m.t > 2.5 || Math.hypot(P.x - d.x0, P.z - d.z0) > 3)) { d.going = true; d.crew?.go?.(); }
    // wheelies together: yours held a moment -> theirs, counted once per wheelie
    if (E.wheelieOn?.()) {
      d.wT += dt; d.wTotal += dt;
      if (d.wT > WHEELIE_HOLD && !d.wCounted) {
        d.wCounted = true;
        const n = d.crew ? d.crew.wheelie(2.4) : 0;
        d.wheelies++;
        m.counter('Crew wheelies', d.wheelies);
        if (n || !d.crew) { m.big(n > 1 ? 'CREW WHEELIE!' : 'WHEELIE!', 0.9, '#cefa57'); if (!chat(m, d, d.wheelies % 3 === 2 ? 'film' : 'wheelie', 2)) chat(m, d, 'wheelie', 2); }
      }
    } else { d.wT = 0; d.wCounted = false; }
    // the minute of wheelies: a bar, and a shout when it's done
    if (d.needW) {
      const k = Math.min(1, d.wTotal / WHEELIE_NEED), left = Math.max(0, Math.ceil(WHEELIE_NEED - d.wTotal));
      m.meter2('Wheelie time', k, k >= 1 ? '#9fe38b' : '#cefa57', k >= 1 ? 'done!' : `${Math.floor(d.wTotal)} / ${WHEELIE_NEED} s`);
      if (k >= 1 && !d.wDone) { d.wDone = true; m.big('1 MINUTE OF WHEELIES!', 1.6, '#9fe38b'); chat(m, d, 'wheelie', 0); }
      void left;
    }
    // the crew's words on the way
    if ((d.banterT -= dt) <= 0) {
      d.banterT = 9 + m.rng() * 6;
      const onRoad = !!m.env.W?.zoneAt && m.env.W.zoneAt(P.x, P.z)?.cls === 'road';
      const pool = wanted > 0 ? ['police', 'police', 'cops', 'mum'] : m.phase === 'ride' ? ['banter', 'film', 'street', 'mum', onRoad ? 'drivers' : 'street'] : ['street', onRoad ? 'drivers' : 'film', 'film', 'banter', 'mum'];
      chat(m, d, pool[Math.floor(m.rng() * pool.length)], 4);
    }
    const sp = P.riding ? (P.riding.v || 0) : P.driving ? Math.abs(P.driving.v || 0) : (P.speed || 0);
    if (sp > 16 && (d.speedT = (d.speedT || 0) + dt) > 3) { d.speedT = -15; chat(m, d, 'speed', 4); }
    else if (sp > 6 && m.rng() < dt * 0.03) chat(m, d, 'pass', 8);
    if (P.hp < d.hp - 3 && sp < 3) chat(m, d, 'youcrash', 1);
    d.hp = P.hp;
    // a kid cleaned up (by a police car, a bus, you): once
    const cs = d.crew?.state?.();
    if (cs && cs.falls > 0 && !d.downSaid) { d.downSaid = true; m.say('crew_down'); }
    if (cs && cs.drifts > (d.drifts || 0)) { d.drifts = cs.drifts; chat(m, d, 'drift', 3); }
    // busted: the run's over
    if (E.busted?.()) { m.say('crew_bust'); m.fail('Busted. The crew scattered and left you to the cops.'); return; }
    if (m.t > T_FAIL) { m.fail('The crew got bored and rode off home.'); return; }
    if (m.phase === 'ride') {
      if (m.atWaypoint()) {
        m.setPhase('square');
        if (d.crew) d.crew.rowdy = true;
        m.say('crew_mall');
        m.objective('Rip through the Mall and round King George Square', 'The crew is tearing it up: someone will call the cops');
        m.waypoint(m.loc.square.x, m.loc.square.z, 8, 'King George Square');
        d.heatT = 3;
      }
    } else if (m.phase === 'square') {
      // the crew's antics, on your record (an offence every few seconds until the cops are on you)
      if ((d.heatT -= dt) <= 0) {
        d.heatT = HEAT_EVERY;
        if (wanted < 2) { E.heat?.('hoon', wanted < 1 ? 1 : 0.6); d.heated++; if (!d.angrySaid) { d.angrySaid = true; m.say('crew_angry'); } }
      }
      if (m.atWaypoint()) {
        m.setPhase('escape');
        m.say(m.rng() < 0.5 ? 'crew_square' : 'crew_square_2');
        E.heat?.('hoon', wanted < 2 ? 1.2 : 0.4);
        m.objective('Lose the cops and regroup at Roma Street Parkland', 'Stay ahead of them: the crew follows you, the police hit whoever they catch');
        m.waypoint(m.loc.finish.x, m.loc.finish.z, 10, 'Roma Street Parkland');
        d.heatT = 2;
      }
    } else if (m.phase === 'escape') {
      if (!d.copsSaid && (d.heatT -= dt) <= 0) { d.copsSaid = true; m.say('crew_cops'); }
      if (wanted >= 1 && !d.radioSaid && d.copsSaid && m.phaseT > 6) { d.radioSaid = true; m.say('crew_radio'); }
      else if (wanted >= 1 && d.radioSaid && m.rng() < dt * 0.12) chat(m, d, 'cops', 6);
      if (d.radioSaid && wanted === 0 && !d.lostSaid) { d.lostSaid = true; m.say('crew_lost'); m.big('LOST THEM', 1.2, '#9fe38b'); }
      m.meter('Heat', wanted / 5, wanted >= 3 ? '#ff5a4a' : wanted > 0 ? '#ffb347' : '#9fe38b', wanted ? '★'.repeat(wanted) : 'clear');
      if (m.atWaypoint()) {
        if (wanted > 0) { if (!d.loseHint || m.phaseT - d.loseHint > 8) { d.loseHint = m.phaseT; m.big('LOSE THE COPS FIRST!', 1.2, '#ffb347'); } return; }
        if (d.needW && d.wTotal < WHEELIE_NEED) {          // (not in the crew till you've done your minute)
          if (!d.wHint || m.phaseT - d.wHint > 6) { d.wHint = m.phaseT; m.big(`WHEELIE FOR 1 MINUTE FIRST: ${Math.ceil(WHEELIE_NEED - d.wTotal)} s TO GO`, 1.6, '#cefa57'); }
          return;
        }
        m.say(d.lostSaid ? 'crew_roma' : 'crew_lost');
        m.say('crew_pass');
        const riding = cs ? cs.riding : 3, total = cs ? cs.total : 3;
        m.style(Math.min(d.wheelies, 5) / 5 * 3, 3, d.wheelies ? `${d.wheelies} crew wheelie${d.wheelies === 1 ? '' : 's'}` : 'No wheelies with the crew');
        m.style(riding / Math.max(1, total) * 2, 2, riding === total ? 'The whole crew made it' : `${riding} of ${total} still riding`);
        if (d.maxWanted >= 3) m.note(`Had ${d.maxWanted} stars on the crew`);
        if (cs && cs.falls) m.note(`${cs.falls} crew fall${cs.falls === 1 ? '' : 's'}`);
        if (cs && cs.drifts) m.note(`The crew threw ${cs.drifts} drift${cs.drifts === 1 ? '' : 's'}`);
        m.stats.heat = `${d.maxWanted} star${d.maxWanted === 1 ? '' : 's'} at the worst`;
        m.pass({ speed: clamp(1 - (m.t - T_PAR) / (T_SLOW - T_PAR)), headline: d.wheelies >= 5 ? 'WHEELIE GANG' : d.maxWanted >= 3 ? 'PUBLIC NUISANCE' : 'IN THE CREW' });
      }
    }
  },
  end(m, ok) {
    const d = m.data;
    try { d.crew?.end?.(); } catch { /* the crew rides off regardless */ }
    if (d.crew) d.crew.rowdy = false;
    if (!ok && !(m.env.busted?.())) m.say('crew_fail');
  },
  bot(m, sim) { if (m.hud.waypoint) sim.walkTo(m.hud.waypoint, 6.5); },
};
