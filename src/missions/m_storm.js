// BRISBANE STORM CHASER — a classic Brisbane afternoon storm rolls in over Spring Hill. Nan Merle's washing (and the
// neighbour's trampoline) is blowing all over Wickham Park. Chase down five things before the storm passes; when the
// hail starts, duck under awnings, bus shelters or trees between grabs. Then bring it all back to Nan.
import { clamp } from './core.js';
import { scatter, pointsNear, SNAP_CODES } from './locate.js';
import { Rng, DOMAIN } from '../sim/worldseed.js';   // (online: the storm over the park from the room's SKY seed - the same bolts on every screen near)
import { SKY } from '../sim/worldnet.js';

const ITEMS = [
  { kind: 'sheet', name: "Nan's good bedsheet", drag: 1.0, r: 1.9, line: 'st_sheet' },
  { kind: 'undies', name: "Pop's undies", drag: 1.25, r: 1.7, line: 'st_undies' },
  { kind: 'gnome', name: 'The garden gnome', drag: 0.35, r: 1.7, line: 'st_gnome' },
  { kind: 'lid', name: 'The wheelie bin lid', drag: 0.8, r: 1.8, line: 'st_lid' },
  { kind: 'trampoline', name: "The neighbour's trampoline", drag: 0.95, r: 2.8, line: 'st_trampoline' },
];
const HAIL_AT = 60, STORM_T = 185, ROAM = 95;
export const STORM_HAIL_S = HAIL_AT, STORM_S = STORM_T + 20;
/** Online (SKY 97, docs/online/SHARED_WORLD.md 4.4): the storm's lightning from its seed - every 5-12 s a bolt 45-155 m
 *  from the park at a hashed bearing - so everyone within SKY_STORM_R sees the same strikes at the same moments. Solo keeps
 *  its own (around the player, the mission's rng, as before). -> [{ t (s from the storm's start), x, z }] */
export function boltsOf(seed, x, z, durS = STORM_S) {
  const R = new Rng().reset(seed >>> 0, DOMAIN.sky, 1), out = [];
  for (let t = 5; t < durS; t += 5 + R.next() * 7) { const a = R.next() * Math.PI * 2, r = 45 + R.next() * 110; out.push({ t, x: x + Math.cos(a) * r, z: z + Math.sin(a) * r }); }
  return out;
}
const CAN_BLOW = [2, 3, 4, 5, 7, 8, 9, 11, 12, 13];

function sheltered(m) {
  const P = m.player, W = m.env.W;
  if (P.driving) return true;
  for (let a = 0; a < 8; a++) {                       // an awning: a building edge within ~2.6 m
    const dx = Math.cos(a * Math.PI / 4), dz = Math.sin(a * Math.PI / 4);
    for (const r of [1.3, 2.6]) if (W.surfaceAt(P.x + dx * r, P.z + dz * r) === 6) return true;
  }
  for (const c of m.data.covers) if (Math.abs(c.x - P.x) < c.r && Math.abs(c.z - P.z) < c.r && Math.hypot(c.x - P.x, c.z - P.z) < c.r) return true;
  return false;
}

export default {
  id: 'storm',
  title: 'Brisbane Storm Chaser',
  icon: 'storm',
  color: '#4a6fa5',
  difficulty: 3,
  est: '3 min',
  blurb: "4pm, and the sky over Spring Hill has gone the colour of a bruise. Nan Merle's washing, Pop's undies, the gnome, the bin lid AND the neighbour's trampoline " +
    'are cartwheeling across Wickham Park. Round them all up before the storm passes. When the hail hits, get under an awning, a bus shelter or a tree.',
  pay: { base: 50, speed: 40, style: 40 },
  cooldown: 160,
  keepGiver: true,
  giver: { name: 'Nan Merle', role: 'nan', look: { skin: 0xf5d5bd, hair: 0xdddddd, shirt: 0xf4d6e0, pants: 0x8a6f5a, dress: true, shoes: 0x222222, hairStyle: 'bun', female: true } },
  where: {
    giver: { place: 'The Old Windmill', xz: [-46, -349], snap: 'foot', maxSnap: 30, label: 'Nan Merle · by the Old Windmill, Wickham Tce' },
    yard: { place: 'Wickham Park', xz: [-148, -353], snap: 'lawn', maxSnap: 40, label: 'Wickham Park' },
  },
  start(m) {
    const d = m.data, W = m.env.W, Y = m.loc.yard;
    // things you can shelter under near the park (bus shelters, stops, trees), precomputed so the per-frame check is cheap
    d.covers = [
      ...pointsNear(W, 'shelter', Y.x, Y.z, 260).map(p => ({ x: p.x, z: p.z, r: 3 })),
      ...pointsNear(W, 'busstop', Y.x, Y.z, 260).map(p => ({ x: p.x, z: p.z, r: 3 })),
      ...pointsNear(W, 'tree', Y.x, Y.z, 260).map(p => ({ x: p.x, z: p.z, r: 3.2 })),
    ];
    d.storm = m.spawn('storm', { level: 0 });
    d.level = 0; d.hail = false; d.hailHits = 0; d.exposed = 0; d.strikeT = 5; d.closeCall = 25 + m.rng() * 40; d.got = 0;
    d.wa = m.rng() * Math.PI * 2;
    const sky = m.env.sky && m.env.sky.online() ? m.env.sky : null;
    if (sky) {   // online: the storm is everyone's near the park - its seed to the room (SKY), its bolts from the seed, on the world's clock
      const seed = (m.rng() * 4294967296) >>> 0;
      d.sky = { seed, tick0: sky.tick(), bolts: boltsOf(seed, Y.x, Y.z), bi: 0 };
      sky.start({ op: SKY.storm, seed, tick: d.sky.tick0, x: Y.x, z: Y.z, dur: STORM_S });
    }
    const spots = scatter(W, Y.x, Y.z, 70, ITEMS.length, m.rng, { codes: SNAP_CODES.foot, minSep: 22, rMin: 12, clear: 1.5 });
    while (spots.length < ITEMS.length) spots.push({ x: Y.x + (m.rng() - 0.5) * 30, z: Y.z + (m.rng() - 0.5) * 30 });
    d.items = ITEMS.map((it, i) => ({ ...it, x: spots[i].x, z: spots[i].z, y: 0.3, vx: 0, vz: 0, spin: 0, got: false, fx: m.spawn('item', { kind: it.kind, x: spots[i].x, z: spots[i].z }) }));
    m.setPhase('chase');
    m.objective("Get Nan's washing in!", 'Run the flying things down. Five to catch.');
    m.counter('Caught', 0, ITEMS.length);
    m.timer(STORM_T, 'STORM', "The storm's blown through. Nan's bedsheet is in Toowong and the trampoline is on the Riverside Expressway.");
    m.say('st_intro');
  },
  update(m, dt) {
    const d = m.data, P = m.player, W = m.env.W, Y = m.loc.yard;
    d.level = clamp(d.level + dt / 12);
    // the wind swings around and gusts
    d.wa += Math.sin(m.t * 0.13) * dt * 0.35;
    const gust = 3.2 + 2.6 * Math.max(0, Math.sin(m.t * 0.9) * Math.sin(m.t * 0.37 + 1));
    const wx = Math.cos(d.wa) * gust, wz = Math.sin(d.wa) * gust;
    if (!d.hail && m.t > HAIL_AT) { d.hail = true; m.big('HAIL!', 1.6, '#cfe6ff'); m.say('st_hail'); m.hint('Hail! Get under an awning, a bus shelter or a tree between grabs'); }
    d.storm.set({ level: d.level, hail: d.hail, windx: wx, windz: wz });
    // lightning
    if (d.sky) {   // online: the shared bolts as everyone near sees them; the close call stays yours
      const st = m.env.sky.time() - d.sky.tick0 / 30, B = d.sky.bolts;
      while (d.sky.bi < B.length && B[d.sky.bi].t <= st) { const b = B[d.sky.bi++]; d.storm.strike(b.x, b.z); const r = Math.hypot(b.x - P.x, b.z - P.z); m.after(r / 343 + 0.05, () => m.sound('thunder', { x: b.x, z: b.z })); }
      if (!d.closeDone && m.t > d.closeCall) { d.closeDone = true; const a = m.rng() * Math.PI * 2, r = 16 + m.rng() * 6, sx = P.x + Math.cos(a) * r, sz = P.z + Math.sin(a) * r; d.storm.strike(sx, sz); m.after(r / 343 + 0.05, () => m.sound('thunder_close', { x: sx, z: sz })); m.after(1.2, () => m.say('st_close_call')); }
    } else d.strikeT -= dt;
    if (!d.sky && d.strikeT < 0) {
      d.strikeT = 5 + m.rng() * 7;
      const close = m.t > d.closeCall && !d.closeDone;
      const a = m.rng() * Math.PI * 2, r = close ? 16 + m.rng() * 6 : 45 + m.rng() * 110;
      const sx = P.x + Math.cos(a) * r, sz = P.z + Math.sin(a) * r;
      d.storm.strike(sx, sz);
      m.after(r / 343 + 0.05, () => m.sound(close ? 'thunder_close' : 'thunder', { x: sx, z: sz }));
      if (close) { d.closeDone = true; m.after(1.2, () => m.say('st_close_call')); }
    }
    // hail damage when out in the open
    if (d.hail) {
      const cover = sheltered(m);
      d.cover = cover;
      if (!cover) {
        d.exposed += dt;
        if (d.exposed > 0.8) { d.exposed = 0; d.hailHits++; m.env.hurt(1.1, P.x + 0.1, P.z); m.sound('hail'); }
      } else d.exposed = 0;
      m.meter2('Cover', cover ? 1 : 0, cover ? '#9fe38b' : '#ff6b5a', cover ? 'SHELTERED' : 'EXPOSED');
    }
    // flying washing
    for (const it of d.items) {
      if (it.got) continue;
      const k = it.drag * (it.kind === 'gnome' ? (Math.sin(m.t * 1.7 + it.x) > 0.6 ? 1.8 : 0.1) : 1);
      it.vx += (wx * 1.1 - it.vx) * k * dt * 0.9; it.vz += (wz * 1.1 - it.vz) * k * dt * 0.9;
      // keep it roughly around the park: the storm swirls it back
      const ox = it.x - Y.x, oz = it.z - Y.z, od = Math.hypot(ox, oz);
      if (od > ROAM) { it.vx -= ox / od * 3 * dt; it.vz -= oz / od * 3 * dt; }
      // run away from the player a bit (it's the wind, honest)
      const px = it.x - P.x, pz = it.z - P.z, pd = Math.hypot(px, pz);
      if (pd < 6 && it.kind === 'trampoline') { it.vx += px / pd * 1.5 * dt; it.vz += pz / pd * 1.5 * dt; }
      const nx = it.x + it.vx * dt, nz = it.z + it.vz * dt;
      if (CAN_BLOW.includes(W.surfaceAt(nx, nz))) { it.x = nx; it.z = nz; }
      else { it.vx *= -0.5; it.vz *= -0.5; }
      it.spin += dt * (1 + Math.hypot(it.vx, it.vz)) * (it.kind === 'trampoline' ? 1.4 : 2.2);
      const sp = Math.hypot(it.vx, it.vz);
      it.y = it.kind === 'sheet' || it.kind === 'undies' ? 0.4 + Math.abs(Math.sin(m.t * 2 + it.x)) * clamp(sp / 4) * 2.2 : it.kind === 'lid' ? 0.2 + Math.abs(Math.sin(it.spin)) * 0.8 : it.kind === 'trampoline' ? 1.2 : 0.2;
      it.fx.set({ x: it.x, y: it.y, z: it.z, spin: it.spin, heading: Math.atan2(it.vx, it.vz) });
      if (pd < it.r) {
        it.got = true; it.fx = m.release(it.fx); d.got++;
        m.sound('pickup'); m.toast(`Caught: ${it.name}`); m.say(it.line);
        m.counter('Caught', d.got, ITEMS.length);
        if (d.got === ITEMS.length) {
          m.setPhase('return');
          m.objective('Bring the lot back to Nan', 'She has the kettle on');
          m.waypoint(m.loc.giver.x, m.loc.giver.z, 4, 'Nan Merle');
          m.say('st_all');
        }
      }
    }
    if (m.phase === 'chase') m.syncBlips(d.items, i => !i.got, (o, i) => { o.x = i.x; o.z = i.z; o.kind = 'item'; o.color = '#cfe6ff'; o.label = ''; });
    else if (m.hud.blips.length) m.blips([]);
    if (m.phase === 'return' && m.atWaypoint()) {
      const left = m.stopTimer();
      m.style(Math.max(0, 6 - d.hailHits / 3), 6, d.hailHits ? `Hail hits: ${d.hailHits}` : 'Not a single hailstone');
      m.style(d.closeDone ? 1 : 0.5, 1, d.closeDone ? 'Survived a close lightning strike' : '');
      m.stats.hail = d.hailHits;
      m.say('st_pass');
      m.pass({ speed: clamp(left / 90), headline: d.hailHits < 4 ? 'STORM WHISPERER' : 'DRENCHED BUT VICTORIOUS' });
    }
  },
  end(m, ok) {
    if (!ok) m.say('st_fail');
    const d = m.data, sky = m.env.sky;
    if (d.sky && sky && sky.online()) { try { sky.start({ op: SKY.stormEnd, seed: d.sky.seed, x: m.loc.yard.x, z: m.loc.yard.z, dur: 0 }); } catch { /* online's own trouble */ } }   // (it has passed for everyone near too)
  },
  bot(m, sim) {
    const d = m.data, P = m.player;
    if (m.phase === 'return') { sim.walkTo(m.hud.waypoint, 7); return; }
    let best = null, bd = 1e9;
    for (const it of d.items) if (!it.got) { const dd = Math.hypot(it.x - P.x, it.z - P.z); if (dd < bd) { bd = dd; best = it; } }
    if (best) sim.walkTo(best, 7.2);
  },
};
