// JACARANDA SNAPS — October at QUT Gardens Point means purple. Influencer Kayleigh needs five postable photos of
// jacarandas in bloom around the campus lawns. F toggles the camera; F (or SPACE) snaps. Framing matters: the
// canopy centred and filling a good chunk of the frame. A bin chicken photobomb or golden-hour light earns a bonus.
import { clamp } from './core.js';
import { scatter, SNAP_CODES } from './locate.js';

const NEED = 5, TREES = 6, CANOPY_Y = 5.2, CANOPY_R = 4.6, POSTABLE = 55;

/** Pure photo scoring from a camera {x,y,z,fx,fy,fz,fov(deg, vertical),aspect}. -> {score, center, size, dist} */
export function scoreShot(cam, tree, extras = {}) {
  const vx = tree.x - cam.x, vy = CANOPY_Y * tree.s - cam.y, vz = tree.z - cam.z;
  const dd = Math.hypot(vx, vy, vz);
  const vf = (vx * cam.fx + vy * cam.fy + vz * cam.fz) / dd;
  if (vf <= 0.2) return { score: 0, center: 0, size: 0, dist: dd };
  const ang = Math.acos(clamp(vf, -1, 1));
  const half = (cam.fov * Math.PI / 180) / 2;
  const center = clamp(1 - ang / half);
  const frac = (2 * Math.atan(CANOPY_R * tree.s / dd)) / (half * 2);   // canopy height as a fraction of the frame
  const size = clamp(1 - Math.abs(frac - 0.6) / 0.45);
  let score = 100 * (0.55 * center + 0.45 * size);
  if (center < 0.25) score *= 0.5;
  if (extras.photobomb) score += 15;
  if (extras.golden) score += 10;
  return { score: Math.round(clamp(score, 0, 120)), center, size, dist: dd };
}

function snap(m) {
  const d = m.data;
  if (d.cool > 0) return;
  d.cool = 0.6;
  const cam = m.env.cameraInfo ? m.env.cameraInfo() : null;
  m.sound('shutter'); d.cam.set({ flash: true });
  if (!cam) return;
  let best = null;
  const golden = m.env.hour ? (m.env.hour() > 16.3 && m.env.hour() < 18.3) : false;
  for (const t of d.trees) {
    const bomb = d.ibis.some(b => Math.hypot(b.x - t.x, b.z - t.z) < 9 && scoreShot(cam, { x: b.x, z: b.z, s: 0.12 }).center > 0.3);
    const s = scoreShot(cam, t, { photobomb: bomb, golden });
    if (!best || s.score > best.score) best = { ...s, t, bomb };
  }
  d.photos++;
  if (!best || best.score < 20) { d.msg = 'No jacaranda in shot'; m.say('jac_bad'); return; }
  const t = best.t, prev = t.best;
  t.best = Math.max(t.best, best.score);
  if (best.score >= POSTABLE && prev < POSTABLE) {
    d.posted++; d.scores.push(best.score);
    if (best.bomb) d.bombs = (d.bombs || 0) + 1;
    d.msg = `${best.score} · POSTABLE${best.bomb ? ' · PHOTOBOMB!' : ''}${golden ? ' · golden hour' : ''}`;
    m.big(`${best.score}${best.bomb ? ' + BIN CHICKEN PHOTOBOMB' : ''}`, 1.2, '#c9a8ff');
    m.say(best.bomb ? 'jac_photobomb' : best.score > 85 ? 'jac_great' : 'jac_good');
    m.counter('Postable', d.posted, NEED);
    m.blips(d.trees.filter(q => q.best < POSTABLE).map(q => ({ x: q.x, z: q.z, kind: 'tree', color: '#8e6fd8', label: '' })));
    if (d.posted >= NEED) {
      d.on = false; d.cam.set({ on: false });
      m.setPhase('post');
      m.objective('Show Kayleigh the photos', 'She needs to approve them before they go up');
      m.waypoint(m.loc.giver.x, m.loc.giver.z, 3, 'Kayleigh');
      m.blips([]);
    }
  } else if (best.score >= POSTABLE) { d.msg = `${best.score} · already got this tree`; if (best.score > prev) { const i = d.scores.indexOf(prev); if (i >= 0) d.scores[i] = best.score; } m.say('jac_same'); }
  else { d.msg = `${best.score} · ${best.center < 0.5 ? 'not centred' : best.size < 0.4 ? (best.dist > 25 ? 'too far away' : 'too close') : 'meh'}`; m.say('jac_bad'); }
}

export default {
  id: 'jacaranda',
  title: 'Jacaranda Snaps',
  icon: 'jacaranda',
  color: '#8e6fd8',
  difficulty: 1,
  est: '4 min',
  blurb: "It's jacaranda season and QUT Gardens Point has gone full purple. Kayleigh (14k followers, 'mostly real') needs five postable jacaranda shots for her feed. " +
    'F to raise the camera, F again to snap. Centre the canopy and fill the frame. A bin chicken photobomb is content gold.',
  pay: { base: 35, speed: 20, style: 60 },
  cooldown: 100,
  keepGiver: true,
  giver: { name: 'Kayleigh', role: 'influencer', look: { skin: 0xf1c7a5, hair: 0xd9c08a, shirt: 0xf4d6e0, pants: 0xeeeeee, dress: true, shoes: 0xf5f5f5, hairStyle: 'long', female: true } },
  where: {
    giver: { place: 'Old Government House', xz: [549, 932], snap: 'foot', maxSnap: 30, label: 'QUT Gardens Point · Old Government House' },
  },
  start(m) {
    const d = m.data, g = m.loc.giver, W = m.env.W;
    const trees = W.pointsOf ? W.pointsOf('tree') : [];
    let spots = scatter(W, g.x, g.z, 170, TREES, m.rng, { codes: [5], minSep: 26, clear: 3.5, avoidPts: trees, avoidR: 7, rMin: 18 });
    if (spots.length < TREES) spots = spots.concat(scatter(W, g.x, g.z, 260, TREES - spots.length, m.rng, { codes: SNAP_CODES.grass, minSep: 20, clear: 2, rMin: 18 }));
    d.trees = spots.map((s, i) => { const sc = 0.9 + m.rng() * 0.3; return { i, x: s.x, z: s.z, s: sc, best: 0, fx: m.spawn('jacaranda', { x: s.x, z: s.z, scale: sc }) }; });
    // a couple of local bin chickens wander the lawns (photobomb candidates)
    d.ibis = scatter(W, g.x, g.z, 120, 3, m.rng, { codes: SNAP_CODES.grass, minSep: 30, rMin: 10 }).map(s => ({ x: s.x, z: s.z, hx: s.x, hz: s.z, h: 0, t: 0, fx: m.spawn('ibis', { x: s.x, z: s.z }) }));
    d.photos = 0; d.posted = 0; d.on = false; d.cool = 0; d.scores = [];
    d.cam = m.spawn('photo', {});
    d.vf = m.widget('viewfinder', {});
    m.setPhase('shoot');
    m.objective('Photograph 5 jacarandas in bloom', 'F: camera up · F / SPACE: snap · centre the purple and fill the frame');
    m.counter('Postable', 0, NEED);
    m.timer(270, 'GOLDEN HOUR', "Kayleigh's phone died and so did the light. She's posting a salad instead.");
    m.blips(d.trees.map(t => ({ x: t.x, z: t.z, kind: 'tree', color: '#8e6fd8', label: '' })));
    m.say('jac_intro');
  },
  update(m, dt) {
    const d = m.data;
    d.cool -= dt;
    for (const b of d.ibis) {
      b.t -= dt;
      if (b.t < 0) { b.t = 2 + m.rng() * 4; b.tx = b.hx + (m.rng() - 0.5) * 10; b.tz = b.hz + (m.rng() - 0.5) * 10; }
      const dx = (b.tx ?? b.x) - b.x, dz = (b.tz ?? b.z) - b.z, L = Math.hypot(dx, dz);
      if (L > 0.3) { b.x += dx / L * 0.6 * dt; b.z += dz / L * 0.6 * dt; b.h = Math.atan2(dx, dz); }
      b.fx.set({ x: b.x, y: 0, z: b.z, heading: b.h, pose: L > 0.3 ? 'walk' : 'peck' });
    }
    if (m.phase === 'shoot') {
      const cam = d.on && m.env.cameraInfo ? m.env.cameraInfo() : null;
      let live = null;
      if (cam) for (const t of d.trees) { const s = scoreShot(cam, t); if (!live || s.score > live.score) live = { ...s, t }; }
      d.vf.set({ on: d.on, live: live ? live.score : 0, count: d.posted, need: NEED, msg: d.msg || '' });
    }
    if (m.phase === 'post' && m.atWaypoint()) {
      const left = m.stopTimer();
      const avg = d.scores.slice().sort((a, b) => b - a).slice(0, NEED).reduce((a, b) => a + b, 0) / NEED;
      const likes = Math.round(800 + avg * 140 + m.rng() * 900);
      m.style(clamp((avg - 40) / 55) * 4, 4, `Average photo score ${Math.round(avg)}`);
      if (d.bombs) m.style(1, 1, `${d.bombs} bin chicken photobomb${d.bombs > 1 ? 's' : ''}`); else m.style(0, 1);
      m.stats.likes = `${likes.toLocaleString('en-AU')} likes in 5 minutes`;
      m.say('jac_pass');
      m.pass({ speed: clamp(left / 150), headline: avg > 90 ? 'NATIONAL GEOGRAPHIC VIBES' : 'CONTENT CREATOR' });
    }
  },
  key(m, code, down) {
    const d = m.data;
    if (m.phase !== 'shoot' || !down) return m.phase === 'shoot' && d.on && code === 'Space';
    if (code === 'KeyF' && !d.on) { d.on = true; d.cam.set({ on: true }); m.sound('click'); return true; }
    if ((code === 'KeyF' || code === 'Space') && d.on) { snap(m); return true; }
    if (code === 'Escape' || code === 'KeyX') { if (d.on) { d.on = false; d.cam.set({ on: false }); return true; } }
    return false;
  },
  end(m) { m.data.on = false; },
  bot(m, sim) {
    const d = m.data, P = m.player;
    if (m.phase === 'post') { sim.walkTo(m.hud.waypoint, 6); return; }
    const t = d.trees.find(q => q.best < POSTABLE);
    if (!t) return;
    // stand ~20 m from the tree on the giver's side (the canopy then fills ~60% of a 40 degree frame), then frame it
    const dx = m.loc.giver.x - t.x, dz = m.loc.giver.z - t.z, L = Math.hypot(dx, dz) || 1;
    const sx = t.x + dx / L * 20, sz = t.z + dz / L * 20;
    if (Math.hypot(sx - P.x, sz - P.z) > 0.8) { sim.walkTo({ x: sx, z: sz }, 6); return; }
    sim.lookAt(t.x, CANOPY_Y * t.s, t.z);
    if (!d.on) sim.press('KeyF');
    else if (d.cool <= 0) sim.press('KeyF');
  },
};
