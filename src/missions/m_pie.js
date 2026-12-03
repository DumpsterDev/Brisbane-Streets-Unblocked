// PIE FLOATER EXPRESS — a homesick Adelaide lecturer at QUT Gardens Point has ordered a pie floater (meat pie
// in a tub of mushy peas) from Pat's pie cart at the top of the Queen Street Mall. Get it there hot.
// The Lime rules are real: no riding in the Mall, 12 km/h on footpaths, 25 km/h on the road (faster, riskier).
// Crashes and car hits slop the gravy; a pie-thieving bin chicken will chase you if you dawdle.
import { clamp } from './core.js';
import { snapTo, SNAP_CODES } from './locate.js';

const T0 = 92, T_FAIL = 45;

export default {
  id: 'pie',
  title: 'Pie Floater Express',
  icon: 'pie',
  color: '#c8812a',
  difficulty: 2,
  est: '3 min',
  blurb: "Professor Wendy at QUT Gardens Point is from Adelaide and badly homesick. Pat's pie cart has knocked up a pie floater: " +
    "a meat pie upside-down in mushy peas. Get it to her before it drops below 45 degrees. Grab a scooter once you're out of the Mall. " +
    "The road is faster than the footpath, but every crash slops the gravy.",
  pay: { base: 40, speed: 60, style: 30 },
  cooldown: 110,
  keepGiver: true,
  giver: { name: 'Pie Cart Pat', role: 'piecart', look: { skin: 0xf1c7a5, hair: 0x777777, shirt: 0xffffff, pants: 0x2f3540, shoes: 0x151515, hat: 0xffffff, hairStyle: 'short', beard: true } },
  where: {
    giver: { place: 'Queen Street Mall', xz: [291, -22], offset: [120, -105], snap: 'foot', maxSnap: 30, label: "Pat's Pie Cart · Queen St Mall (Edward St end)" },
    dest: { place: 'QUT Gardens Point Main Library', xz: [478, 900], snap: 'foot', maxSnap: 40, label: 'QUT Gardens Point · Prof Wendy' },
  },
  start(m) {
    const d = m.data, g = m.loc.giver, dest = m.loc.dest;
    Object.assign(d, { temp: T0, gravy: 100, lastSpeed: 0, spills: 0, rode: false, roadTime: 0, thiefT: 25 + m.rng() * 15, thief: null, hp: m.player.hp, potT: 3, lecture: false });
    d.pie = m.spawn('carry', { kind: 'pie' });
    m.spawn('piecart', { x: g.x + 1.2, z: g.z + 0.8, heading: m.rng() * 6 });
    d.prof = m.npc({ name: 'Prof Wendy', role: 'lecturer', look: { skin: 0xf5d5bd, hair: 0x9b9b9b, shirt: 0x2d3e5c, pants: 0x3b3b3b, shoes: 0x222222, lanyard: true, hairStyle: 'bun', female: true }, x: dest.x, z: dest.z, heading: 0 });
    m.spawn('label', { text: 'PROF WENDY', color: '#9fd0ff', follow: d.prof, y: 2.2 });
    m.setPhase('deliver');
    m.objective('Get the pie floater to Prof Wendy at QUT Gardens Point', 'Keep it above 45°C. Crashes spill the gravy. Scooters: no riding in the Mall!');
    m.waypoint(dest.x, dest.z, 4, 'Prof Wendy');
    d.dist0 = m.distTo(dest.x, dest.z);
    m.say('pie_intro');
  },
  update(m, dt) {
    const d = m.data, P = m.player, W = m.env.W;
    const sp = P.driving ? Math.abs(P.driving.v || 0) : P.riding ? (P.riding.v || 0) : (P.speed || 0);
    // cooling: a bit faster in the breeze
    d.temp -= dt * (0.09 + 0.008 * sp);
    if (P.riding) {
      d.rode = true;
      const z = W.zoneAt ? W.zoneAt(P.x, P.z) : null;
      if (z && z.cls === 'noride' && sp > 0.5 && !d.lecture) { d.lecture = true; m.say('pie_mall_lime'); }
      if (z && z.cls === 'road') d.roadTime += dt;
      // potholes on the road at speed
      d.potT -= dt;
      if (z && z.cls === 'road' && sp > 5.5 && d.potT < 0) { d.potT = 5 + m.rng() * 6; if (m.rng() < 0.5) { d.gravy -= 4; m.big('POTHOLE! (gravy -4)', 0.9, '#ffb060'); m.sound('thud'); } }
    }
    // crashes: a sudden stop from speed
    if (d.lastSpeed > 4 && sp < 1.2) { d.gravy -= 12; d.spills++; m.big('SPLAT! (gravy -12)', 1, '#ff6b5a'); m.sound('splat'); m.say(d.spills === 1 ? 'pie_spill' : 'pie_spill_2'); }
    d.lastSpeed = d.lastSpeed * 0.6 + sp * 0.4;
    // any damage slops it
    if (P.hp < d.hp - 2) { d.gravy -= 10; d.spills++; m.big('SLOPPED IT! (gravy -10)', 1, '#ff6b5a'); m.sound('splat'); }
    d.hp = P.hp;
    // pie-thief bin chicken
    d.thiefT -= dt;
    if (!d.thief && d.thiefT < 0 && m.distTo(m.loc.dest.x, m.loc.dest.z) > 60) {
      const h = P.heading || 0;
      const s = snapTo(W, P.x - Math.sin(h) * 14, P.z - Math.cos(h) * 14, { codes: SNAP_CODES.any, maxR: 8 });
      if (s) { d.thief = { x: s.x, z: s.z, t: 0, fx: m.spawn('ibis', { x: s.x, z: s.z }) }; m.sound('ibis', { x: s.x, z: s.z }); m.say('pie_ibis'); }
      d.thiefT = 35 + m.rng() * 20;
    }
    if (d.thief) {
      // it runs you down, then winds up (the squawk, the neck back: SHOO it now - I / the SHOO button) and lunges for the
      // pie; shooed, it misses, flaps off round you and comes back (three goes at most); not shooed: gravy everywhere
      const t = d.thief; t.t += dt;
      const dx = P.x - t.x, dz = P.z - t.z, L = Math.hypot(dx, dz), hd = Math.atan2(dx, dz);
      m.env.offerGuard?.(1);
      t.st = t.st || 'chase';
      if (t.st === 'chase') {
        if (L > 1.25) { t.x += dx / L * 4.3 * dt; t.z += dz / L * 4.3 * dt; }
        t.fx.set({ x: t.x, y: 0, z: t.z, heading: hd, pose: 'walk' });
        if (L < 1.35) { t.st = 'windup'; t.w = 0; m.sound('ibis', { x: t.x, z: t.z }); m.env.offerGuard?.(1.2, true); if (!d.guardHint) { d.guardHint = true; m.big("IT'S GOING FOR THE PIE: SHOO IT!", 1, '#ffe08a'); } }
      } else if (t.st === 'windup' || t.st === 'lunge') {
        if (L > 1.1) { t.x += dx / L * 3.2 * dt; t.z += dz / L * 3.2 * dt; }        // (it keeps up with you)
        t.w += dt;
        t.fx.set({ x: t.x, y: 0, z: t.z, heading: hd, pose: t.st });
        if (t.st === 'windup' && t.w > 0.72) { t.st = 'lunge'; t.w = 0; m.sound('peck'); }
        else if (t.st === 'lunge' && t.w > 0.26) {
          if (m.env.guarding?.()) {
            d.blocks = (d.blocks || 0) + 1; t.tries = (t.tries || 0) + 1;
            m.big('SHOOED! Not today, bin chook', 1, '#9fe38b'); m.sound('ibis', { x: t.x, z: t.z });
            t.st = 'flee'; t.w = 0; t.fa = Math.atan2(t.x - P.x, t.z - P.z);
          } else { d.gravy -= 15; d.spills++; m.big('THE BIN CHICKEN GOT THE PIE! (gravy -15)', 1.2, '#ff6b5a'); m.sound('ibis'); t.t = 99; }
        }
      } else if (t.st === 'flee') {                     // (up and round you, then another go)
        t.w += dt; t.fa += dt * 1.6;
        const r = 2 + Math.min(1, t.w) * 5;
        t.x = P.x + Math.sin(t.fa) * r; t.z = P.z + Math.cos(t.fa) * r;
        t.fx.set({ x: t.x, y: Math.sin(Math.min(1, t.w / 2.6) * Math.PI) * 2.6, z: t.z, heading: t.fa + Math.PI / 2, pose: 'fly' });
        if (t.w > 2.6) { if (t.tries >= 3) { m.say('pie_ibis'); t.t = 99; } else t.st = 'chase'; }
      }
      if (t.t > 24 || L > 40) { d.thief.fx = m.release(d.thief.fx); d.thief = null; }
    }
    d.gravy = Math.max(0, d.gravy);
    const tc = clamp((d.temp - T_FAIL) / (T0 - T_FAIL));
    m.meter('Pie temp', tc, tc > 0.5 ? '#ff8a3c' : tc > 0.2 ? '#ffc04a' : '#8ab4ff', `${Math.max(0, d.temp).toFixed(0)}°C`);
    m.meter2('Gravy', d.gravy / 100, '#8a5a2a', `${Math.round(d.gravy)}%`);
    d.pie.set({ steam: tc });
    if (d.temp < T_FAIL) { m.fail("Stone cold. Prof Wendy says even Adelaide wouldn't serve that."); return; }
    if (d.gravy < 25) { m.fail('Most of the pie floater is decorating the footpath. Pat is devastated.'); return; }
    if (m.atWaypoint()) {
      m.say(d.temp > 75 ? 'pie_pass_hot' : 'pie_pass');
      m.style(d.gravy / 100 * 3, 3, `${Math.round(d.gravy)}% of the gravy made it`);
      m.style(d.rode ? 1 : 0, 1, d.rode ? 'Delivered by scooter' : 'Delivered on foot');
      if (d.roadTime > 20) m.note('Took the road like a legend');
      if (d.blocks) m.note(`Shooed off the bin chicken ${d.blocks > 1 ? d.blocks + ' times' : 'in the nick of time'}`);
      m.stats.temp = `${d.temp.toFixed(0)}°C on arrival`;
      m.pass({ speed: tc, headline: d.temp > 80 ? 'PIPING HOT' : d.temp > 60 ? 'STILL STEAMING' : 'LUKEWARM LEGEND' });
    }
  },
  end(m, ok) { if (!ok) m.say('pie_fail'); },
  // the save's checkpoint (src/savegame.js, docs/SAVEGAME.md): the pie's state as plain numbers. Continue starts the job
  // again (the cart, Wendy, the pie are spawned afresh) and puts these back; the player returns where they were saved.
  serializeCheckpoint(m) { const d = m.data; return { temp: +d.temp.toFixed(1), gravy: Math.round(d.gravy), spills: d.spills | 0, rode: !!d.rode, roadTime: +d.roadTime.toFixed(1) }; },
  validateCheckpoint(c) { return !!c && [c.temp, c.gravy, c.spills, c.roadTime].every(Number.isFinite) && c.temp > T_FAIL && c.temp <= T0 && c.gravy >= 25 && c.gravy <= 100 && c.spills >= 0 && c.roadTime >= 0; },
  restoreCheckpoint(c, m) { Object.assign(m.data, { temp: c.temp, gravy: c.gravy, spills: c.spills | 0, rode: !!c.rode, roadTime: c.roadTime, lastSpeed: 0, hp: m.player.hp, thiefT: 20 + m.rng() * 15 }); },
  bot(m, sim) { sim.walkTo(m.hud.waypoint, 6.2); },
};
