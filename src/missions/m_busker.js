// BUSKER'S BUCKET — Dazza plays the lagerphone (a broomstick covered in beer bottle caps: peak Australiana) and
// washboard in the Queen Street Mall. Clap on the beat (SPACE, near him) to build the vibe so the crowd tips more,
// and deck the bucket bandits (F / left click) before they nick the takings. 90 seconds, then Dazza splits the bucket.
import { clamp } from './core.js';
import { openDirection, snapTo, SNAP_CODES } from './locate.js';
import { randomLook, dodgyLook } from './looks.js';

const GIG = 90, BPM = 104, BEAT = 60 / BPM, CLAP_R = 7, BANDIT_V = 3.7;

function spawnBandit(m) {
  const d = m.data, W = m.env.W, B = d.bucket;
  for (let k = 0; k < 24; k++) {
    const a = m.rng() * Math.PI * 2, r = 20 + m.rng() * 6;
    const s = snapTo(W, B.x + Math.cos(a) * r, B.z + Math.sin(a) * r, { codes: SNAP_CODES.foot, maxR: 4 });
    if (!s) continue;
    const npc = m.npc({ name: 'Bucket bandit', role: 'crackhead', look: dodgyLook(m.rng), x: s.x, z: s.z, heading: 0, twitch: true });
    const tag = m.spawn('label', { text: 'BUCKET BANDIT', color: '#ff7070', follow: npc, y: 2.2 });
    d.bandits.push({ npc, tag, state: 'approach', t: 0, take: 0 });
    d.banditsTotal++;
    m.say(d.banditsTotal === 1 ? 'busk_bandit_1' : 'busk_bandit_2');
    return;
  }
}

function finish(m) {
  const d = m.data, B = d.bucket;
  if (B.amount < 15) { m.fail(`Tough crowd: $${Math.round(B.amount)} in the bucket. Dazza's playing Khe Sanh to an empty mall.`); return; }
  const avgVibe = d.vibeSum / Math.max(1, d.gig);
  m.style(avgVibe * 3, 3, `Average vibe ${Math.round(avgVibe * 100)}%`);
  m.style(d.decked, Math.max(1, d.banditsTotal), `Decked ${d.decked}/${d.banditsTotal} bucket bandits`);
  if (d.claps) m.style(d.onBeat / d.claps, 1, `${d.onBeat}/${d.claps} claps on the beat`);
  m.stats.bucket = `$${Math.round(B.amount)} in the bucket`;
  m.say('busk_pass');
  m.pass({ speed: clamp(B.amount / 70), headline: B.amount > 60 ? 'THE MALL GOES OFF' : 'SOLID SET' });
}

export default {
  id: 'busker',
  title: "Busker's Bucket",
  icon: 'busker',
  color: '#2fa36b',
  difficulty: 2,
  est: '2 min',
  blurb: "Dazza's been playing the lagerphone in the Queen Street Mall since 1994 and his bucket keeps getting nicked. " +
    'Stand guard for a 90-second set: clap on the beat (SPACE) to get the crowd going, and deck any bucket bandit (F) before he gets his mitts on the takings. ' +
    'Dazza splits the bucket with you.',
  pay: { base: 35, speed: 45, style: 45 },
  cooldown: 120,
  keepGiver: true,
  giver: { name: 'Dazza', role: 'busker', pose: 'busk', look: { skin: 0xd99a70, hair: 0x9a9a9a, shirt: 0x2e5e4a, pants: 0x2b3a55, shoes: 0x5a4030, hat: 0x6b4a2b, beard: true, hairStyle: 'long' } },
  where: {
    giver: { place: 'Queen Street Mall', xz: [171, 83], snap: 'foot', maxSnap: 25, label: "Dazza's pitch · Queen St Mall" },
  },
  start(m) {
    const d = m.data, g = m.loc.giver, W = m.env.W;
    const od = openDirection(W, g.x, g.z, 1.4, SNAP_CODES.foot, 10);
    d.face = { dx: od.dx, dz: od.dz };
    d.bucket = { x: od.x, z: od.z, amount: 3 };
    d.bucketFx = m.spawn('bucket', { x: od.x, z: od.z });
    d.lager = m.spawn('lagerphone', { x: g.x - od.dz * 0.7, z: g.z + od.dx * 0.7, heading: Math.atan2(od.dx, od.dz) });
    d.coins = m.spawn('coins', {});
    d.vibe = 0.25; d.vibeSum = 0; d.claps = 0; d.onBeat = 0; d.punters = []; d.bandits = []; d.banditsTotal = 0; d.decked = 0; d.robbed = 0;
    d.nextBandit = 10 + m.rng() * 4; d.nextPunter = 1; d.beatT = 0; d.gig = 0;
    d.rhythm = m.widget('rhythm', { label: 'CLAP' });
    m.setPhase('gig');
    m.objective("Guard Dazza's bucket for a 90-second set", 'SPACE on the beat (near Dazza) builds the vibe · F / click decks bandits');
    m.timer(GIG, 'SET', () => finish(m));
    m.say('busk_intro');
    m.sound('lagerphone_start');
  },
  update(m, dt) {
    const d = m.data, P = m.player, B = d.bucket, g = m.loc.giver;
    d.gig += dt; d.beatT += dt;
    if (d.beatT >= BEAT) { d.beatT -= BEAT; d.beatN = (d.beatN || 0) + 1; m.sound(d.beatN % 2 ? 'lager_hit' : 'washboard', { x: g.x, z: g.z }); }
    d.vibe = clamp(d.vibe - dt * 0.02);
    d.vibeSum += d.vibe * dt;
    const ph = d.beatT / BEAT;                         // 0 at the beat
    d.rhythm.set({ t: ph, hot: ph < 0.12 || ph > 0.88, text: 'CLAP', beat: true, vibe: d.vibe });
    // punters wander up, watch, tip, and leave
    d.nextPunter -= dt;
    if (d.nextPunter < 0 && d.punters.length < 3 + Math.round(d.vibe * 4)) {
      d.nextPunter = 5 - d.vibe * 3.5 + m.rng() * 2;
      const a = m.rng() * Math.PI * 2, s = snapTo(m.env.W, B.x + Math.cos(a) * 18, B.z + Math.sin(a) * 18, { codes: SNAP_CODES.foot, maxR: 5 });
      if (s) {
        const sa = Math.atan2(d.face.dz, d.face.dx) + (m.rng() - 0.5) * 2.2, sr = 3.2 + m.rng() * 2;
        const spot = snapTo(m.env.W, g.x + Math.cos(sa) * sr, g.z + Math.sin(sa) * sr, { codes: SNAP_CODES.foot, maxR: 3 }) || { x: B.x + d.face.dx * 2, z: B.z + d.face.dz * 2 };
        d.punters.push({ npc: m.npc({ name: '', role: 'bloke', look: randomLook(m.rng), x: s.x, z: s.z, heading: 0 }), spot, state: 'in', t: 0, stay: 16 + m.rng() * 14, tipT: 3 + m.rng() * 5 });
      }
    }
    for (let i = d.punters.length - 1; i >= 0; i--) {
      const p = d.punters[i], n = p.npc;
      p.t += dt;
      if (p.state === 'in') { if (n.moveTo(p.spot.x, p.spot.z, 1.4, dt) < 0.5) p.state = 'watch'; }
      else if (p.state === 'watch') {
        n.face(g.x, g.z);
        p.tipT -= dt * (0.5 + d.vibe * 1.3);
        if (p.tipT < 0) {
          p.tipT = 6 + m.rng() * 6;
          const amt = d.vibe > 0.75 && m.rng() < 0.3 ? 5 : d.vibe > 0.4 ? 2 : 1;
          B.amount += amt; d.coins.toss(n.x, n.z, B.x, B.z, amt >= 5);
          m.sound(amt >= 5 ? 'note' : 'coin', { x: B.x, z: B.z });
          if (amt >= 5 && m.rng() < 0.5) m.say('busk_fiver');
        }
        if (p.t > p.stay) { p.state = 'out'; const a = m.rng() * Math.PI * 2; p.out = { x: n.x + Math.cos(a) * 25, z: n.z + Math.sin(a) * 25 }; }
      } else {
        n.moveTo(p.out.x, p.out.z, 1.4, dt);
        if (p.t > p.stay + 14) { m.release(n); d.punters.splice(i, 1); }
      }
    }
    // bandits
    d.nextBandit -= dt;
    if (d.nextBandit < 0 && d.gig < GIG - 8) { d.nextBandit = 16 + m.rng() * 8; spawnBandit(m); }
    for (let i = d.bandits.length - 1; i >= 0; i--) {
      const b = d.bandits[i], n = b.npc;
      b.t += dt;
      if (b.state === 'approach') {
        if (n.moveTo(B.x, B.z, BANDIT_V, dt) < 1.0) {
          b.take = Math.ceil(B.amount * 0.5); B.amount -= b.take; d.robbed++;
          b.state = 'flee'; b.t = 0; const a = Math.atan2(n.z - g.z, n.x - g.x); b.out = { x: n.x + Math.cos(a) * 60, z: n.z + Math.sin(a) * 60 };
          m.big(`BUCKET BANDIT NICKED $${b.take}!`, 1.3, '#ff6b5a'); m.say('busk_robbed'); m.sound('groan');
        }
      } else if (b.state === 'flee') {
        n.moveTo(b.out.x, b.out.z, 5.2, dt);
        if (b.t > 12) { m.release(b.tag); m.release(n); d.bandits.splice(i, 1); }
      } else if (b.state === 'down') {
        if (b.t > 3) { b.state = 'gone'; b.t = 0; n.down = 0; const a = Math.atan2(n.z - P.z, n.x - P.x); b.out = { x: n.x + Math.cos(a) * 40, z: n.z + Math.sin(a) * 40 }; }
      } else if (b.state === 'gone') {
        n.moveTo(b.out.x, b.out.z, 4.5, dt);
        if (b.t > 8) { m.release(b.tag); m.release(n); d.bandits.splice(i, 1); }
      }
    }
    d.bucketFx.set({ amount: B.amount });
    m.meter('Vibe', d.vibe, d.vibe > 0.7 ? '#9fe38b' : d.vibe > 0.35 ? '#f2c418' : '#ff8a3c', d.vibe > 0.7 ? 'PUMPING' : d.vibe > 0.35 ? 'warming up' : 'dead');
    m.counter('Bucket $', Math.max(0, Math.round(B.amount)), 0);
    m.syncBlips(d.bandits, b => b.state === 'approach' || b.state === 'flee', (o, b) => { o.x = b.npc.x; o.z = b.npc.z; o.kind = 'rival'; o.color = '#ff4040'; o.label = b.state === 'flee' ? 'bandit' : ''; });
  },
  key(m, code, down) {
    const d = m.data, P = m.player;
    if (m.phase !== 'gig') return false;
    if (code === 'Space') {
      if (!down) return true;
      if (m.distTo(m.loc.giver.x, m.loc.giver.z) > CLAP_R) { m.big('Get closer to Dazza to clap along', 0.8); return true; }
      d.claps++;
      const ph = d.beatT / BEAT, off = Math.min(ph, 1 - ph) * BEAT;
      if (off < 0.11) { d.onBeat++; d.vibe = clamp(d.vibe + 0.07); m.sound('clap'); }
      else { d.vibe = clamp(d.vibe - 0.04); m.sound('clap', { off: true }); }
      return true;
    }
    if (down && (code === 'KeyF' || code === 'Mouse0')) {
      const fx = Math.sin(P.heading || 0), fz = Math.cos(P.heading || 0);
      for (const b of d.bandits) {
        if (b.state !== 'approach' && b.state !== 'flee') continue;
        const dx = b.npc.x - P.x, dz = b.npc.z - P.z, dd = Math.hypot(dx, dz);
        if (dd < 1.9 && (dx * fx + dz * fz) / (dd || 1) > 0.2) {
          if (b.state === 'flee' && b.take) { d.bucket.amount += b.take; m.big(`GOT THE $${b.take} BACK!`, 1.2, '#9fe38b'); b.take = 0; }
          else m.big('DECKED HIM!', 1, '#9fe38b');
          b.state = 'down'; b.t = 0; b.npc.down = 3; d.decked++;
          m.sound('punch'); m.say('busk_decked');
          break;
        }
      }
    }
    return false;   // the game still throws its own punch
  },
  end(m, ok) { if (!ok && m.data.bucket && m.data.bucket.amount >= 15) m.say('busk_fail'); },
  bot(m, sim) {
    const d = m.data, P = m.player;
    const threat = d.bandits.find(b => b.state === 'approach' || (b.state === 'flee' && b.take));
    if (threat) {
      sim.walkTo(threat.npc, 7.2);
      const dd = Math.hypot(threat.npc.x - P.x, threat.npc.z - P.z);
      if (dd < 1.6) { sim.face(threat.npc.x, threat.npc.z); sim.press('KeyF'); }
      return;
    }
    const g = m.loc.giver;
    if (m.distTo(g.x, g.z) > 3) { sim.walkTo({ x: d.bucket.x + d.face.dx * 1.5, z: d.bucket.z + d.face.dz * 1.5 }, 5); return; }
    const ph = d.beatT / BEAT;
    if (ph < 0.06 && d.lastClap !== d.beatN) { d.lastClap = d.beatN; sim.press('Space'); }
  },
};
