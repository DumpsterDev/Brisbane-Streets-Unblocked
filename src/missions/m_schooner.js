// SCHOONER SPRINT — a pub chugging contest at a real CBD pub site (OSM amenity=pub, Ann St), then a drunk
// stumble-race to a second real pub site on Elizabeth St before the last-drinks bell. Beer brands are invented.
import { clamp } from './core.js';
import { openDirection } from './locate.js';

const BRANDS = ['Maroon Gold', 'Bin Chook Pale', 'Humidity Draught'];
const ROUNDS = 3;

function chugReset(m, round) {
  const d = m.data;
  d.round = round; d.you = 0; d.davo = 0; d.phi = m.rng() * 6; d.lock = 0; d.cool = 0; d.roundOver = 0;
  d.brand = BRANDS[round % BRANDS.length];
  m.objective(`Schooner ${round + 1} of ${ROUNDS}: ${d.brand}`, 'Tap SPACE when the needle is in the gold. Miss and you splutter.');
  m.big(round === 0 ? 'SKOL!' : `ROUND ${round + 1}`, 1.2);
}
function cursor(d) { return 0.5 + 0.5 * Math.sin(d.phi); }
function zone(d, final) { const r = final ? 2 : d.round; return { zw: 0.15 - r * 0.02, pw: 0.045 - r * 0.004 }; }

function gulp(m, final = false) {
  const d = m.data;
  if (d.lock > 0 || d.cool > 0 || d.roundOver > 0) return;
  const c = cursor(d), { zw, pw } = zone(d, final), off = Math.abs(c - 0.5);
  if (off < pw) { d.you += 0.3; d.perfects++; d.cool = 0.16; m.sound('gulp', { big: true }); d.flash = 'PERFECT GULP'; }
  else if (off < zw) { d.you += 0.2; d.cool = 0.16; m.sound('gulp'); d.flash = 'gulp'; }
  else {
    d.lock = 0.9; d.splutters++; d.you = Math.max(0, d.you - 0.03); m.sound('splutter'); d.flash = 'SPLUTTER!';
    if (d.splutters === 1 || m.rng() < 0.35) m.say(m.rng() < 0.5 ? 'sch_splutter_1' : 'sch_splutter_2');
  }
  d.gulps++;
}

function toCrawl(m) {
  const d = m.data, p2 = m.loc.pub2;
  m.release(d.gauge); d.gauge = null; d.pin = m.release(d.pin);
  d.crawlLen = m.distTo(p2.x, p2.z);
  d.crawlT = Math.max(75, d.crawlLen / 3.0 + 12);
  d.davoV = d.crawlLen / (d.crawlT * 0.78 - 6);   // he arrives with ~22% of the clock left (kebab stop included)
  d.gx = d.bar.x; d.gz = d.bar.z; d.kebab = 0; d.tripT = 6; d.hicT = 2; d.trips = 0;
  d.davoNpc.visible = false;
  m.clearMeters();
  m.setPhase('crawl');
  m.waypoint(p2.x, p2.z, 4, 'The Consulate');
  m.timer(d.crawlT, 'LAST DRINKS', "Closing time. The publican's stacking chairs and Davo's asleep in a garden bed.");
  m.say('sch_crawl');
  m.after(3.5, () => m.say('sch_davo_race'));
}

export default {
  id: 'schooner',
  title: 'Schooner Sprint',
  icon: 'schooner',
  color: '#f2b705',
  difficulty: 2,
  est: '3 min',
  blurb: "Thursday arvo at The Grand Thirst on Ann St. Davo, the loudest bloke in Brisbane, reckons nobody can out-chug him. " +
    'Beat him two schooners out of three, then stumble down to The Consulate on Elizabeth St before the last-drinks bell. Davo is racing you there.',
  pay: { base: 50, speed: 40, style: 40 },
  cooldown: 150,
  giver: { name: 'Shazza', role: 'publican', look: { skin: 0xe8b894, hair: 0xb5552b, shirt: 0x1d1d1d, pants: 0x2a2a2a, shoes: 0x151515, hairStyle: 'bun', female: true } },
  where: {
    // Real pub (OSM amenity=pub "Grand Central Hotel", Ann St) with its lat/lon as the fallback; shown under a parody name.
    giver: { place: 'Grand Central Hotel', latlon: [-27.466162, 153.026020], xz: [245, -300], snap: 'foot', label: 'The Grand Thirst Hotel · Ann St' },
    // Real pub site on Elizabeth St (OSM "Embassy Hotel"), parody name.
    pub2: { latlon: [-27.469177, 153.027404], xz: [382, 30], snap: 'foot', label: 'The Consulate · Elizabeth St' },
  },
  start(m) {
    const d = m.data, g = m.loc.giver, W = m.env.W;
    Object.assign(d, { wins: 0, losses: 0, perfects: 0, splutters: 0, gulps: 0, drunk: 0, flash: '', you: 0, davo: 0 });
    const od = openDirection(W, g.x, g.z, 2.6);
    d.bar = { x: od.x, z: od.z, heading: Math.atan2(-od.dx, -od.dz) };      // table faces back towards the pub door
    d.table = m.spawn('bartable', { x: d.bar.x, z: d.bar.z, heading: d.bar.heading });
    // the player stands on the street side of the table, Davo beside them
    const sx = d.bar.x + od.dx * 0.9, sz = d.bar.z + od.dz * 0.9;
    d.stand = { x: sx - od.dz * 0.55, z: sz + od.dx * 0.55, heading: Math.atan2(-od.dx, -od.dz) };
    d.davoNpc = m.npc({ name: 'Davo', role: 'local', look: { skin: 0xd99a70, hair: 0x6b4a2b, shirt: 0xff7b1a, hivis: true, pants: 0x2a3a5a, shorts: true, thongs: true, shoes: 0x5a4030, beard: true, hairStyle: 'short' }, x: sx + od.dz * 0.55, z: sz - od.dx * 0.55, heading: d.stand.heading });
    d.davoTag = m.spawn('label', { text: 'DAVO', color: '#ff7b1a', follow: d.davoNpc, y: 2.25 });
    m.setPhase('toBar');
    m.objective('Step up to the bar table outside The Grand Thirst', 'Shazza is pouring. Davo is already warming up his throat.');
    m.waypoint(d.stand.x, d.stand.z, 1.6, 'Bar table');
    m.timer(90, 'TABLE HELD', "Shazza gave your spot at the table to a hen's party. Davo is already three deep.");
    m.say('sch_intro');
    m.after(4.5, () => m.say('sch_davo_brag'));
  },
  update(m, dt) {
    const d = m.data, P = m.player;
    if (d.drunkFx) d.drunkFx.set({ level: d.drunk });
    switch (m.phase) {
      case 'toBar':
        if (m.atWaypoint()) {
          m.clearWaypoint(); m.stopTimer();
          d.pin = m.spawn('pin', { x: d.stand.x, z: d.stand.z, heading: d.stand.heading, cam: true });
          d.gauge = m.widget('chug', { rounds: ROUNDS });
          m.setPhase('chug'); chugReset(m, 0);
          m.sound('bell');
        }
        break;
      case 'chug': {
        const { zw, pw } = zone(d, false);
        d.phi += dt * (3.0 + d.round * 0.9 + d.drunk * 0.6);
        d.lock -= dt; d.cool -= dt;
        if (d.roundOver > 0) {
          d.roundOver -= dt;
          if (d.roundOver <= 0) {
            if (d.wins >= 2 || d.losses >= 2 || d.round + 1 >= ROUNDS) {
              if (d.wins >= 2) toCrawl(m);
              else m.fail('Davo drank you under the table. Shazza calls you a cab.');
              return;
            }
            chugReset(m, d.round + 1);
          }
        } else {
          const rate = (0.085 + d.round * 0.012) * (1 + 0.28 * Math.sin(m.t * 1.7 + d.round * 2));
          d.davo += rate * dt;
          if (d.you >= 1 || d.davo >= 1) {
            const youWon = d.you >= 1 && (d.davo < 1 || d.you - 1 >= d.davo - 1);
            if (youWon) { d.wins++; m.sound('cheer'); m.big('YOU WIN THE ROUND', 1.4, '#9fe38b'); m.say(d.wins === 1 ? 'sch_win_round' : 'sch_crowd_cheer'); }
            else { d.losses++; m.sound('groan'); m.big('DAVO WINS THE ROUND', 1.4, '#ff6b5a'); m.say('sch_davo_win'); }
            d.drunk = clamp(d.drunk + 0.22 * Math.min(1, d.you + 0.3));
            if (!d.drunkFx) d.drunkFx = m.spawn('drunk', { level: d.drunk });
            d.roundOver = 2.2;
            m.sound('burp', { delay: 0.6 });
          }
        }
        d.you = clamp(d.you); d.davo = clamp(d.davo);
        d.table.set({ a: 1 - d.you, b: 1 - d.davo });
        d.gauge.set({ cursor: cursor(d), zw, pw, you: d.you, davo: d.davo, round: d.round + 1, wins: d.wins, losses: d.losses, lock: d.lock > 0, msg: d.flash, brand: d.brand });
        m.meter('You', d.you, '#f2c418'); m.meter2('Davo', d.davo, '#ff7b1a');
        break;
      }
      case 'crawl': {
        const p2 = m.loc.pub2;
        // Davo is a "ghost racer": he knows every arcade in the city and walks straight through them.
        if (!d.davoDone) {
          if (d.kebab > 0) d.kebab -= dt;
          else {
            const dx = p2.x - d.gx, dz = p2.z - d.gz, L = Math.hypot(dx, dz);
            const v = d.davoV * (1 + 0.25 * Math.sin(m.t * 2.3));
            if (L <= v * dt + 0.5) { d.davoDone = true; }
            else { d.gx += dx / L * v * dt; d.gz += dz / L * v * dt; }
            if (!d.kebabDone && L < d.crawlLen * 0.55) { d.kebabDone = true; d.kebab = 6; m.toast('Davo stopped for a kebab!', 2); }
          }
          if (!d.davoBlip) { d.davoBlip = { x: 0, z: 0, kind: 'rival', color: '#ff7b1a', label: 'Davo' }; m.blips([d.davoBlip]); }
          d.davoBlip.x = d.gx; d.davoBlip.z = d.gz;
          if (d.davoDone) { m.fail('Davo beat you to The Consulate and shouted himself the last schooner. Embarrassing.'); return; }
        }
        // stumbling: drift sideways, the odd trip when running
        const s = d.drunk * (0.7 + 0.5 * Math.sin(m.t * 0.7));
        if (P.kx !== undefined && !P.driving) { P.kx += Math.cos(m.t * 1.3) * s * dt * 3; P.kz += Math.sin(m.t * 1.1) * s * dt * 3; }
        d.tripT -= dt;
        if (d.tripT < 0 && (P.speed || 0) > 5 && !P.riding && !P.driving) {
          d.tripT = 9 + m.rng() * 8;
          if (m.rng() < 0.55 && P.down !== undefined) { P.down = 0.9; m.say('sch_trip'); m.sound('hurt'); d.trips++; }
        }
        d.hicT -= dt;
        if (d.hicT < 0) { d.hicT = 4 + m.rng() * 5; m.sound('hic'); }
        d.objT = (d.objT || 0) - dt;
        if (d.objT <= 0) {
          d.objT = 0.25;
          const dd = Math.hypot(d.gx - p2.x, d.gz - p2.z), dy = m.distTo(p2.x, p2.z);
          m.objective('Stumble to The Consulate before last drinks!', dy < dd ? `You're ahead of Davo (he's ${Math.round(dd)} m out)` : `Davo's ahead! He's ${Math.round(dd)} m out`);
        }
        if (m.atWaypoint()) {
          d.arriveLeft = m.stopTimer();
          m.clearWaypoint(); m.blips([]);
          d.pin = m.release(d.pin);
          const od = openDirection(m.env.W, p2.x, p2.z, 2.4);
          d.table2 = m.spawn('bartable', { x: od.x, z: od.z, heading: Math.atan2(-od.dx, -od.dz) });
          d.pin = m.spawn('pin', { x: od.x + od.dx * 0.9, z: od.z + od.dz * 0.9, heading: Math.atan2(-od.dx, -od.dz), cam: true });
          d.gauge = m.widget('chug', { rounds: 1 });
          d.you = 0; d.davo = 0; d.round = 2; d.lock = 0; d.cool = 0; d.roundOver = 0; d.phi = 0; d.brand = 'Last Drinks Lager';
          d.skolT = 0;
          m.setPhase('finale');
          m.objective('LAST DRINKS! Skol it before the bell stops ringing', 'Tap SPACE in the gold.');
          m.say('sch_last_drinks');
          m.sound('bell');
        }
        break;
      }
      case 'finale': {
        const { zw, pw } = zone(d, true);
        d.phi += dt * (4.4 + d.drunk * 0.8); d.lock -= dt; d.cool -= dt; d.skolT += dt;
        d.table2.set({ a: 1 - clamp(d.you), b: 0 });
        d.gauge.set({ cursor: cursor(d), zw, pw, you: clamp(d.you), davo: 0, round: 1, wins: d.wins, losses: d.losses, lock: d.lock > 0, msg: d.flash, brand: d.brand, solo: true, clock: Math.max(0, 7 - d.skolT) });
        m.meter('Skol', clamp(d.you), '#f2c418', `${Math.max(0, 7 - d.skolT).toFixed(1)} s`);
        if (d.you >= 1 || d.skolT > 7) {
          const skolled = d.you >= 1;
          if (skolled) { m.style(2, 2, 'Skolled the last drinks in ' + d.skolT.toFixed(1) + ' s'); m.sound('cheer'); m.say('sch_pass'); }
          else { m.style(0, 2, 'Nursed the last schooner'); m.say('sch_nurse'); }
          m.style(d.losses === 0 ? 2 : 1, 2, d.losses === 0 ? `Clean sweep: ${d.wins}-0 over Davo` : `Beat Davo ${d.wins}-${d.losses}`);
          const hitRate = d.gulps ? (d.gulps - d.splutters) / d.gulps : 0;
          m.style(hitRate * 2, 2, `${d.perfects} perfect gulps, ${d.splutters} splutters`);
          if (d.trips === 0) m.style(1, 1, 'Never stacked it'); else m.style(0, 1, `Stacked it ${d.trips}x`);
          m.stats.drunk = Math.round(d.drunk * 100) + '% legless';
          m.pass({ speed: clamp(d.arriveLeft / d.crawlT * 1.7), headline: skolled ? 'LEGEND OF ANN STREET' : 'NOT BAD FOR A TOURIST' });
        }
        break;
      }
    }
  },
  key(m, code, down) {
    if ((m.phase === 'chug' || m.phase === 'finale') && code === 'Space') { if (down) gulp(m, m.phase === 'finale'); return true; }
    return false;
  },
  end(m, ok) {
    if (!ok) m.say(m.data.wins >= 2 ? 'sch_fail_late' : 'sch_fail_chug');
  },
  // Node autopilot: tap in the perfect band, then walk straight to pub 2.
  bot(m, sim) {
    const d = m.data;
    if (m.phase === 'toBar' || m.phase === 'crawl') sim.walkTo(m.hud.waypoint, m.phase === 'crawl' ? 6.5 : 3.4);
    if ((m.phase === 'chug' || m.phase === 'finale') && d.roundOver <= 0 && d.lock <= 0 && d.cool <= 0 && Math.abs(cursor(d) - 0.5) < 0.03) sim.press('Space');
  },
};
