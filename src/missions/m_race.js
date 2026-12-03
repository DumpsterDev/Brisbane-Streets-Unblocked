// The Bus Grand Prix (the owner, 2026-10-31): a race, you in a Brisbane bus against the pack along the Riverside
// Expressway to the Pacific Motorway - a start grid, 3-2-1-GO, positions, a finish. The race itself runs in
// src/busrace.js (env.busRace: the course, the AI pack, the jelly bodies, the city stood down); this is the job: the
// giver at the depot gate, the unlock (three other jobs won first), the HUD, the pay, the fail rules.
// Solo only for now (the owner): online the job is not offered (env.sharedClock: the room runs the traffic).
const PLACES = ['1st', '2nd', '3rd'];
const ord = n => (n % 100 >= 11 && n % 100 <= 13) ? `${n}th` : PLACES[n % 10 - 1] ? `${n}${PLACES[n % 10 - 1].slice(1)}` : `${n}th`;
const UNLOCK = 3;   // other jobs won before the depot lets you race
const ENTRY = 150, PRIZE = 150;   // (the owner: $150 to enter - no cash, no race - and $150 to the winner)
const COOL = 7;                   // the caller: a line waits this long after the last unless it is more urgent than the last was

/** the caller says a line: now, or after `delay` s; a line no more urgent than the last one waits COOL s after it */
function call(m, id, prio = 1, delay = 0) {
  const d = m.data, t = m.t;
  if (delay) { d.cPending = { id, at: t + delay, prio }; return true; }
  if (prio <= d.cPrio && t - d.cLast < COOL) return false;
  if (t - d.cLast < 2.2) return false;   // (never over the top of a line just started)
  d.cLast = t; d.cPrio = prio; d.spoke.add(id); m.say(id); return true;
}
/** the race read every frame for the moments worth a word */
function commentary(m, dt, st) {
  const d = m.data, t = m.t;
  if (d.cPending && t >= d.cPending.at) { const p = d.cPending; d.cPending = null; d.cLast = t; d.cPrio = p.prio; d.spoke.add(p.id); m.say(p.id); }
  if (st.finished || st.phase !== 'race') return;
  if (st.hitT > d.hitT && st.hitT > 0.5) { d.hitT = st.hitT; call(m, d.spoke.has('race_c_crash') ? 'race_c_crash2' : 'race_c_crash', 4); return; }   // a hit
  if (st.pos === 1 && !d.led) { d.led = true; call(m, 'race_c_lead', 6); return; }                                                                     // the lead taken
  if (st.pos > 1 && d.led) { d.led = false; call(m, 'race_c_lostlead', 5); return; }                                                                   // the lead lost
  if (st.lap !== d.lastLap) { d.lastLap = st.lap; if (st.lap === st.laps) { call(m, 'race_c_last', 7); return; } if (st.lap === 2) { call(m, 'race_c_lap2', 4); return; } }
  if (d.cPos == null) d.cPos = st.pos;
  if (st.t - st.goT > 6 && st.pos !== d.cPos) {                                                                                                        // a place gained or lost
    const up = st.pos < d.cPos; d.cPos = st.pos;
    if (call(m, up ? (d.spoke.has('race_c_gain') ? 'race_c_gain2' : 'race_c_gain') : (d.spoke.has('race_c_drop') ? 'race_c_drop2' : 'race_c_drop'), 3)) return;
  }
  if (st.resets > d.resets) { d.resets = st.resets; call(m, 'race_c_reset', 3); return; }                                                              // back on the course
  if (st.speed > 40 && !d.spoke.has('race_c_speed')) { call(m, 'race_c_speed', 2); return; }                                                          // flat out
  if (t - d.cLast > d.cNext) {                                                                                                                         // a quiet moment
    d.cNext = 24 + Math.random() * 14;
    const q = ['race_c_quiet1', 'race_c_quiet2', 'race_c_quiet3'].find(id => !d.spoke.has(id));
    const id = st.pos > st.total * 0.7 && !d.spoke.has('race_c_back') ? 'race_c_back' : st.pos > 3 && !d.spoke.has('race_c_mid') ? 'race_c_mid' : q;
    if (id) call(m, id, 1);
  }
}

export default {
  id: 'busrace',
  title: 'Bus Grand Prix',
  blurb: 'Twenty buses, no timetable. Three laps of the CBD: Adelaide, Edward, Alice and George Streets, round by North Quay. $150 to enter, $150 to the winner, nothing for the rest.',
  icon: '🚌', color: '#ffb400', difficulty: 3,
  pay: { base: 20, speed: 130, style: 0 },   // (the card's range; the purse itself is flat - the winner's $150, nothing for the rest: update() m.pass({ pay }); ENTRY taken at the start)
  cooldown: 90, vehicle: 'bus',
  giver: { name: 'Shane', role: 'race steward', look: { skin: 0xd9a37c, hair: 0x2b2b2b, shirt: 0xff8a00, pants: 0x2f3540, shoes: 0x151515, lanyard: true } },
  where: {
    giver: { xz: [-438, 22], snap: 'foot', maxSnap: 60, label: 'Shane · race control · North Quay' },
  },
  needs(env) {
    if (env.override && env.override('busrace')) return '';
    if (typeof env.sharedClock === 'function' ? env.sharedClock() : env.sharedClock === true) return 'solo only for now: the expressway is the room\'s online';
    if (!env.busRace) return 'no race course here';
    const wins = env.wins ? env.wins() : UNLOCK;   // (an environment that can't count wins - the Node sim - doesn't lock it)
    if (wins < UNLOCK) return `win ${UNLOCK - wins} more job${UNLOCK - wins === 1 ? '' : 's'} first: the depot wants to see your licence`;
    if (env.money && env.money() < ENTRY) return `the entry is $${ENTRY}: come back with the cash`;
    return '';
  },
  start(m) {
    const d = m.data, R = m.env.busRace;
    d.went = false; d.bigAt = -1; d.lastPos = 0; d.lastLeft = -1; d.cPos = null;
    if (!R || !R.begin()) { m.fail('The expressway is closed for roadworks. Shane is ropeable.'); return; }
    d.went = true;
    m.env.charge?.(ENTRY, 'Grand Prix entry');
    d.cLast = -99; d.cPrio = 0; d.cNext = 22; d.lastLap = 1; d.led = false; d.hitT = -1; d.resets = 0; d.spoke = new Set(); d.cPending = null;
    m.setPhase('grid');
    m.objective('Pick your bus: ◀ ▶ then RACE THIS BUS', `${R.state.total} buses on the grid - any of them is yours`);
  m.hud.path = R.course?.()?.pts || null;   // (the course drawn on the minimap and the big map: src/missions/index.js drawMap)
    m.clearWaypoint?.();
  },
  update(m, dt) {
    const d = m.data, R = m.env.busRace;
    if (!d.went || !R) return;
    const st = R.state, P = m.player;
    if (st.phase === 'pick') return;
    if (!d.picked) { d.picked = true; m.objective('On the grid: hold W when it says GO', `${R.state.total} buses, three laps of the city, no stops`); call(m, 'race_c_grid', 2); }
    if (st.phase === 'count') {
      const c = Math.ceil(3 - st.t);
      if (c !== d.bigAt) { d.bigAt = c; m.big(c > 0 ? String(c) : 'GO!', 0.9, c > 0 ? '#ffd166' : '#9fe38b'); }
      return;
    }
    if (st.phase === 'race' && d.bigAt !== 0) { d.bigAt = 0; m.big('GO!', 0.9, '#9fe38b'); m.setPhase('race'); m.say('race_go'); call(m, 'race_c_go', 3, 2.2); }
    if (st.phase === 'race' || st.phase === 'done') commentary(m, dt, st);
    if (st.phase === 'race' || st.phase === 'done') {
      if (!st.finished) {
        const left = Math.round(st.left / 10) * 10;
        if (st.pos !== d.lastPos || left !== d.lastLeft) {
          d.lastPos = st.pos; d.lastLeft = left;
          m.objective(`${ord(st.pos)} of ${st.total}`, `${st.laps > 1 ? `lap ${st.lap}/${st.laps} · ` : ''}${left} m to the flag`);
        }
        if (st.outT > 0) m.hint(`Get back in your bus! (${Math.max(0, Math.ceil(m.env.busRace.RACE.OUT_OF_BUS_S - st.outT))} s)`);
        else if (st.offT > 0) m.hint(`Back to the course! (${Math.max(0, Math.ceil(m.env.busRace.RACE.OFF_COURSE_S - st.offT))} s)`);
        if (st.outT > 3 && !d.saidOut) { d.saidOut = true; m.say('race_out'); }
        if (st.outT > m.env.busRace.RACE.OUT_OF_BUS_S) { m.fail('You got out of a racing bus. On the expressway. Shane has no words.'); return; }
        if (st.offT > m.env.busRace.RACE.OFF_COURSE_S) { m.fail('You left the course. The pack is on its next lap by now.'); return; }
        if (P.hp <= 0) { m.fail('Your bus did not make it.'); return; }
        // the pack is home and you are not: a while to get there, then it is over
        if (st.phase === 'done') { d.doneT = (d.doneT || 0) + dt; if (d.doneT > 120) { m.fail("The pack's gone home. Shane went with them."); return; } }
        return;
      }
      const r = st.result;
      if (r && !d.passed) {
        d.passed = true;
        const place = r.place, of = r.of, t = r.time;
        const speed = place === 1 ? 1 : place === 2 ? 0.85 : place === 3 ? 0.7 : Math.max(0.1, 1 - place / of);
        m.style(place <= 3 ? 3 : 1, 3, place === 1 ? 'won the Grand Prix' : `${ord(place)} of ${of}`);
        m.say(place === 1 ? 'race_win' : place <= 3 ? 'race_podium' : 'race_lose');
        call(m, place === 1 ? 'race_c_win' : place <= 3 ? 'race_c_podium' : 'race_c_lose', 9, 3.5);
        m.pass({ speed, pay: place === 1 ? PRIZE : 0, headline: place === 1 ? `YOU WON · $${PRIZE} · ${t.toFixed(1)} s` : `${ord(place).toUpperCase()} of ${of} · ${t.toFixed(1)} s · no prize` });
      }
    }
  },
  end(m) {
    m.env.busRace?.end?.();
  },
  // the Node sim (tools/test_missions.mjs): no course there - the job fails cleanly
  bot(m, sim) { if (m.data.went && sim?.hold) sim.hold('KeyW'); },
};
