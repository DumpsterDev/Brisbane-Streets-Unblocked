// Buskers (src/streetlife/*): the two Queen St Mall guitarists people.js addLocals already stands between the kiosks,
// plus pitches at King George Square, Reddacliff Place (the top of the Mall), South Bank (by Streets Beach), outside
// Central and Roma Street stations, and the Cultural Centre - guitarists (the Strum clip, the rig's guitar) and
// didgeridoo players (sitting on a milk crate, the didge to the ground in front).
//   - each pitch is found on the ground once: walkable paving off the road, clear of walls and street furniture, 1.6-6 m
//     from the line people walk (beside the flow, not in it), facing it, away from water and the other pitches
//   - the new buskers join people.js's locals (locals.list: animated and LOD'd by addLocals' update, frustum-culled by
//     main.js cullPeople, solid to walkers and to you through src/bodies.js, someone to talk to in src/cityai.js)
//   - a song (src/streetlife/music.js: generated, original - guitar strums / fingerpicking, a didgeridoo drone) for a
//     minute or so, heard only near them (the nearest two in earshot); then a break and the patter
//     (StreetLines.busker 'patter'), then the next song
//   - an open case (a hat for the didge) with the takings in it: coins you can see, one more for every one dropped
//   - passers-by now and then stop to watch (peds talkHold, facing the busker), clap at the end of a song, toss a coin
//     (it arcs into the case) and get a thank-you; you can tip too: E (or G) within reach, $2 from your wallet
// API: createBuskers(ctx, R) -> { list, update(dt), tip() -> bool, prompt() -> string, bodies() -> [{x, z, r}], stats }
import * as THREE from '../../vendor/three/three.module.js';
import { mergeGeometries } from '../../vendor/addons/utils/BufferGeometryUtils.js';
import { Human, SIT } from '../people.js';
import { crowdLook } from '../crowdlook.js';
import { StreetLines } from '../streetlines.js';
import { createMusic } from './music.js';
import { AudioLog } from '../audiolog.js';
import { hash32, hash01, rngOf, DOMAIN } from '../sim/worldseed.js';

export const PITCHES = [
  { name: 'King George Square', kind: 'guitar', at: W => W.place('King George Square'), r: 30 },
  { name: 'Reddacliff Place', kind: 'didge', at: W => reddacliff(W), r: 22 },
  { name: 'South Bank', kind: 'guitar', at: W => mid(W.place('Streets Beach'), W.place('The Wheel of Brisbane')), r: 40 },
  { name: 'Central Station', kind: 'guitar', at: W => W.place('Central Station'), r: 40 },
  { name: 'Roma Street Station', kind: 'didge', at: W => W.place('Roma Street Station'), r: 45 },
  { name: 'Cultural Centre', kind: 'guitar', at: W => W.place('Cultural Centre'), r: 45 },
];
export const TIP = 2, REACH = 2.8;
const mid = (a, b) => (a && b ? { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 } : a || b || null);
// Reddacliff Place: the plaza at the top (George / William St) end of the Mall, toward Brisbane Square
function reddacliff(W) {
  const line = W.mallLines?.[0], bs = W.place('Brisbane Square');
  if (!line || line.length < 2) return bs;
  const a = line[0], b = line[line.length - 1], ref = bs || { x: -111, z: 210 };
  const end = Math.hypot(a[0] - ref.x, a[1] - ref.z) < Math.hypot(b[0] - ref.x, b[1] - ref.z) ? a : b;
  return { x: end[0] * 0.65 + ref.x * 0.35, z: end[1] * 0.65 + ref.z * 0.35 };
}
const _v = new THREE.Vector3(), _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1), _e = new THREE.Euler();

const BUSK_WIN = 90 * 30;
const SHARED_BUSK_HOUR = 12.5;   // (online: the hour the buskers are dressed for - one look a pitch for the room)   // ticks: one song and its break a window (online)
/** a busker's id on every screen: its pitch's name and its place among that pitch's buskers (FNV-1a) */
function buskerId(name, n) { let h = 2166136261 >>> 0; const s = name + '#' + n; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function createBuskers(ctx, R) {
  let sharedOn = false;
  const { scene, W, player } = ctx;
  const rng = ctx.rng || Math.random, rng0 = rng;
  const rnd = (a, b) => a + rng() * (b - a);
  const pick = a => a[Math.floor(rng() * a.length) % a.length];
  const music = createMusic(ctx.sfx || {});
  const list = [];
  const stats = { pitches: 0, adopted: 0, songs: 0, patter: 0, watchers: 0, coins: 0, tips: 0, playerTips: 0, thanks: 0, earned: 0, missing: [] };
  const now = () => ctx.time();
  const gy = (x, z) => W.groundY(x, z);

  // ---------------------------------------------------------------- shared meshes: cases, coins, crates, didges
  const caseGeo = (() => {
    const P = [];
    const box = (sx, sy, sz, x, y, z, col, rx = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed(); g.rotateX(rx); g.translate(x, y, z);
      const c = new THREE.Color(col), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[3 * i] = c.r; a[3 * i + 1] = c.g; a[3 * i + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); g.deleteAttribute('uv'); P.push(g);
    };
    box(1.02, 0.09, 0.4, 0, 0.045, 0, 0x1b1b1d);                         // the case
    box(0.94, 0.02, 0.33, 0, 0.088, 0, 0x7a1424);                        // red plush
    const lid = new THREE.BoxGeometry(1.02, 0.36, 0.035).toNonIndexed(); lid.translate(0, 0.18, 0); lid.rotateX(-0.6); lid.translate(0, 0.09, -0.2);   // (lying back: the takings show)
    { const c = new THREE.Color(0x1b1b1d), n = lid.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[3 * i] = c.r; a[3 * i + 1] = c.g; a[3 * i + 2] = c.b; } lid.setAttribute('color', new THREE.BufferAttribute(a, 3)); lid.deleteAttribute('uv'); P.push(lid); }
    return mergeGeometries(P, false);
  })();
  const vmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  const MAXP = 12, MAXC = 36;
  const cases = new THREE.InstancedMesh(caseGeo, vmat, MAXP); cases.count = 0; cases.castShadow = true; cases.receiveShadow = true; cases.name = 'busker_cases';
  const coinGeo = new THREE.CylinderGeometry(0.0125, 0.0125, 0.004, 10);
  const coinMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.85, roughness: 0.3 });
  const coins = new THREE.InstancedMesh(coinGeo, coinMat, MAXP * MAXC); coins.count = 0; coins.name = 'busker_coins';
  coins.setColorAt(0, new THREE.Color(0xd9b44a));
  scene.add(cases); scene.add(coins);
  const crateGeo = (() => { const g = new THREE.BoxGeometry(0.38, 1, 0.34); g.translate(0, 0.5, 0); return g; })();
  const crateMat = new THREE.MeshLambertMaterial({ color: 0x1f4f9c });
  const didgeGeo = (() => {                                              // painted wood, ochre bands, tapering to the mouth
    const P = [], segs = [[0, 0.17, 0x5a3418], [0.17, 0.22, 0xc9862f], [0.22, 0.45, 0x4a2a14], [0.45, 0.5, 0xe8d6b0], [0.5, 0.72, 0x5a3418], [0.72, 0.77, 0xc9862f], [0.77, 1, 0x3d2210]];
    for (const [a, b, col] of segs) {
      const r0 = 0.048 - a * 0.022, r1 = 0.048 - b * 0.022;
      const g = new THREE.CylinderGeometry(r1, r0, (b - a), 9, 1).toNonIndexed(); g.translate(0, (a + b) / 2, 0);
      const c = new THREE.Color(col), n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[3 * i] = c.r; arr[3 * i + 1] = c.g; arr[3 * i + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); g.deleteAttribute('uv'); P.push(g);
    }
    return mergeGeometries(P, false);                                   // unit length along +y (scaled to the reach)
  })();
  const didgeMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  // flying coins (a tip on its way into the case)
  const fly = [];
  const flyMesh = new THREE.InstancedMesh(coinGeo, new THREE.MeshStandardMaterial({ color: 0xe0b84c, metalness: 0.85, roughness: 0.3 }), 8); flyMesh.count = 0; flyMesh.name = 'busker_coins_flying';
  scene.add(flyMesh);

  // ---------------------------------------------------------------- the pitches
  function edgeDist(x, z) {
    let best = Infinity, bx = 0, bz = 0;
    for (const k of R.nodesNear(x, z, 0, 16, null, [])) {
      for (const j of R.N[k].adj) {
        const e = R.E[j]; if (e.cross || (R.flags[j] & 1)) continue;
        const A = R.N[e.a], B = R.N[e.b], dx = B.x - A.x, dz = B.z - A.z, l2 = dx * dx + dz * dz || 1e-9;
        let t = ((x - A.x) * dx + (z - A.z) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = A.x + dx * t, pz = A.z + dz * t, d = Math.hypot(px - x, pz - z);
        if (d < best) { best = d; bx = px; bz = pz; }
      }
    }
    return { d: best, x: bx, z: bz };
  }
  const open = (x, z, r) => { for (let i = 0; i < 8; i++) { const t = i / 8 * Math.PI * 2; if (!R.okSpot(x + Math.cos(t) * r, z + Math.sin(t) * r) || R.isRoadAt(x + Math.cos(t) * r, z + Math.sin(t) * r)) return false; } return true; };
  /** a pitch near (cx, cz): {x, z, ry (facing the people going by)} or null */
  function findPitch(cx, cz, rMax, avoid) {
    let best = null, bs = -Infinity;
    for (let r = 0; r <= rMax; r += 2) for (let i = 0, n = Math.max(1, Math.round(r * 1.2)); i < n; i++) {
      const t = i / n * Math.PI * 2 + r * 0.37, x = cx + Math.cos(t) * r, z = cz + Math.sin(t) * r;
      if (!R.okSpot(x, z) || R.isRoadAt(x, z) || (W.isWater && W.isWater(x, z)) || (W.playable && !W.playable(x, z))) continue;
      if (avoid.some(o => Math.hypot(o.x - x, o.z - z) < 20)) continue;
      if (!open(x, z, 1.25)) continue;
      const e = edgeDist(x, z);
      if (!(e.d >= 1.6 && e.d <= 6)) continue;
      const ry = Math.atan2(e.x - x, e.z - z), fx = Math.sin(ry), fz = Math.cos(ry);
      if (!R.okSpot(x + fx * 0.95, z + fz * 0.95) || R.isRoadAt(x + fx * 1.3, z + fz * 1.3)) continue;
      const sc = -Math.abs(e.d - 3) * 1.5 - r * 0.08 + hash01(0x7b5, DOMAIN.busk, Math.round(x * 10) | 0, Math.round(z * 10) | 0) * 0.5;   // (a tie-break of the spot's own: the same pitch on every device and every boot - online two players had the King George Square guitarist 33 m apart; it was rng())
      if (sc > bs) { bs = sc; best = { x, z, ry }; }
    }
    return best;
  }
  function makeBusker(o) {
    const b = { name: o.name, kind: o.kind, h: o.h, x: o.x, z: o.z, y: gy(o.x, o.z), ry: o.ry, local: o.local, coins: Math.floor(rnd(3, 9)), earned: 0,
      state: 'play', t: rnd(0, 20), song: null, songT: 0, breakT: 0, watchers: [], watchT: rnd(2, 6), em: null, dest: null, drone: null,
      thanksT: -99, key: 'busk_' + list.length, persona: 'busker', heard: false,
      sid: buskerId(o.name, list.filter(q => q.name === o.name).length) };   // (online: the same busker on every screen - its pitch's name and its place among that pitch's)
    const fx = Math.sin(b.ry), fz = Math.cos(b.ry), lx = Math.cos(b.ry), lz = -Math.sin(b.ry);
    if (b.kind === 'didge') { b.caseX = b.x + fx * 0.6 + lx * 0.75; b.caseZ = b.z + fz * 0.6 + lz * 0.75; b.caseS = 0.55; }
    else { b.caseX = b.x + fx * 0.95; b.caseZ = b.z + fz * 0.95; b.caseS = 1; }
    b.caseRy = b.ry;
    b.song = music.song(b.kind, rng); b.songT = songLen(b.song);
    list.push(b);
    return b;
  }
  const songLen = S => (S.kind === 'didge' ? S.bars * 4 * 60 / S.bpm : S.bars * 4 * 60 / S.bpm);
  // ---------------------------------------------------------------- online: the room's songs (SHARED_WORLD 4.3)
  // Every busker plays the song of the room's schedule: a window of BUSK_WIN a busker, the song made from a stream of
  // (the room's seed, the busker, the window) and started a second into it, so every screen near them is on the same
  // bar (music.seek; re-seeked when the audio clock drifts 0.1 s off the room's). The toots and accents come from the
  // song's own hashes. Tips are each player's own, the thank-you everyone's (TIP).
  function sharedSong(S, b, tick, d) {
    const seed = S.plan.seed, ph = hash32(seed, DOMAIN.busk, b.sid, 0, 1) % BUSK_WIN, k = Math.floor((tick + ph) / BUSK_WIN), start = k * BUSK_WIN - ph + 30;
    if (b.songK !== k) {
      music.stop(b); b.songK = k; b.songStart = start; b.aligned = false;
      b.song = music.song(b.kind, rngOf(seed, DOMAIN.busk, b.sid, k));
      const key = (b.sid ^ Math.imul(k, 0x9e3779b1)) >>> 0;
      b.song.det = (bar, step, j) => hash01(seed, DOMAIN.busk, key, bar * 64 + step, j + 2);
    }
    const e = (tick - start) / 30, L = songLen(b.song), want = e >= 0 && e < L && !(b.state === 'play' && b.em && b.song.bar >= b.song.bars) ? 'play' : 'break';
    if (want !== b.state) {
      if (want === 'break') { endSong(b, d); b.breakT = 1e9; }
      else { b.state = 'play'; stats.songs++; b.aligned = false; if (e > L - 1) b.song.bar = b.song.bars; }
    }
    b.songT = L - e;
    if (!b.em) b.aligned = false;
    if (b.state === 'play' && (!b.aligned || Math.abs(music.drift(b.song, e)) > 0.1)) { music.seek(b.song, e); b.aligned = !!b.em; stats.seeks = (stats.seeks || 0) + 1; }
    b.songE = e;
  }
  function buskerLook(kind, rng = rng0, hour = ctx.hour()) {
    const pick = a => a[Math.floor(rng() * a.length) % a.length];
    const L = crowdLook({ hour, arch: 'casual' }, rng);
    Object.assign(L, { guitar: kind === 'guitar', dress: false, skirt: false, backpack: null, lanyard: false, bottle: false, archetype: 'busker' });
    if (L.female && L.cut === 'briefs') L.cut = 'short';
    if (rng() < 0.5) { L.hatType = pick(['cap', 'bucket', 'wide']); L.hat = pick([0x333333, 0x6b4a2b, 0xe2d3ae, 0x1f2a44]); }
    if (kind === 'didge') { L.height = 1; L.thongs = rng() < 0.4; }
    return L;
  }
  function addPitch(P) {
    const c = P.at(W);
    if (!c) { stats.missing.push(P.name); return null; }
    const avoid = [...list.map(b => ({ x: b.x, z: b.z })), ...(ctx.spawn ? [{ x: ctx.spawn.x, z: ctx.spawn.z }] : [])];
    const s = findPitch(c.x, c.z, P.r, avoid);
    if (!s) { stats.missing.push(P.name); return null; }
    const look = buskerLook(P.kind);
    const h = new Human(look, look.height ?? 1, false);                  // (a blob, as the bench sitters: no skinned shadow pass)
    h.setPos(s.x, gy(s.x, s.z), s.z, s.ry);
    const o = { h, pose: P.kind === 'didge' ? 'sit' : 'busk', x: s.x, z: s.z, busker: true };
    if (P.kind === 'didge') {
      // on a milk crate as high as the Sit clip's seat (people.js SIT: the bottom flat at 0.427 m for scale 1)
      const sc = h.glb ? h.sitScale : 1, top = (look.female ? SIT.hF : SIT.h) * sc - 0.004;
      const crate = new THREE.Mesh(crateGeo, crateMat); crate.scale.set(1, top, 1); crate.position.set(0, 0, 0.04 * sc); crate.castShadow = true; h.root.add(crate);
      const mouth = new THREE.Vector3(0, 1.14 * sc, 0.06 * sc), foot = new THREE.Vector3(0, 0.03, 1.02), len = mouth.distanceTo(foot);
      const dg = new THREE.Mesh(didgeGeo, didgeMat); dg.scale.set(1, len, 1); dg.position.copy(foot);
      dg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), mouth.clone().sub(foot).normalize()); dg.castShadow = true; h.root.add(dg);
      o.prop = { crate, dg };
    }
    scene.add(h.root);
    ctx.locals?.list?.push(o);                                          // (people.js addLocals animates and LODs them)
    stats.pitches++;
    return makeBusker({ name: P.name, kind: P.kind, h, x: s.x, z: s.z, ry: s.ry, local: o });
  }
  // the Mall's own buskers (people.js addLocals: world.buskers), then the new pitches
  for (const o of ctx.locals?.list || []) if (o.pose === 'busk' && o.h?.look?.guitar) {
    makeBusker({ name: 'Queen Street Mall', kind: 'guitar', h: o.h, x: o.x, z: o.z, ry: o.h.root.rotation.y, local: o }); stats.adopted++;
  }
  for (const P of PITCHES) { try { addPitch(P); } catch (err) { stats.missing.push(P.name + ': ' + err.message); } }

  // ---------------------------------------------------------------- coins in the cases
  const hash = (i, k) => { let h = Math.imul(i * 374761393 + k * 668265263, 1274126177); h ^= h >>> 13; return ((Math.imul(h, 1103515245) >>> 0) % 10000) / 10000; };
  const _c = new THREE.Color();
  function drawCases() {
    let nc = 0;
    for (let i = 0; i < list.length && i < MAXP; i++) {
      const b = list[i], y = gy(b.caseX, b.caseZ);
      _e.set(0, b.caseRy, 0); _q.setFromEuler(_e);                       // (the lid at the busker's side: the takings face the street)
      _m.compose(_v.set(b.caseX, y, b.caseZ), _q, _s.set(b.caseS, b.caseS, b.caseS));
      cases.setMatrixAt(i, _m);
      const n = Math.min(MAXC, b.coins);
      for (let k = 0; k < n && nc < coins.instanceMatrix.count; k++) {
        const lx = (hash(i, k) - 0.5) * 0.85 * b.caseS, lz = (hash(i, k + 99) - 0.5) * 0.28 * b.caseS;
        _v.set(lx, 0.1 * b.caseS + 0.002 + (k % 3) * 0.003, lz).applyQuaternion(_q); _v.x += b.caseX; _v.y += y; _v.z += b.caseZ;
        _e.set((hash(i, k + 7) - 0.5) * 0.3, hash(i, k + 3) * 6.28, 0); _q2.setFromEuler(_e);
        coins.setMatrixAt(nc, _m2.compose(_v, _q2, _s.set(1, 1, 1)));
        coins.setColorAt(nc, _c.set(hash(i, k + 5) < 0.6 ? 0xd9b44a : 0xc8ccd0));
        nc++;
      }
    }
    cases.count = Math.min(list.length, MAXP); cases.instanceMatrix.needsUpdate = true;
    coins.count = nc; coins.instanceMatrix.needsUpdate = true; if (coins.instanceColor) coins.instanceColor.needsUpdate = true;
  }
  drawCases();
  let casesDirty = false;

  // ---------------------------------------------------------------- tips
  /** a coin from (x, y, z) into busker b's case; onLand() when it's in */
  function toss(b, x, y, z, amount, onLand) {
    if (fly.length >= 8) { b.coins++; b.earned += amount; casesDirty = true; onLand?.(); return; }
    fly.push({ b, x0: x, y0: y, z0: z, x1: b.caseX + (rng() - 0.5) * 0.3 * b.caseS, z1: b.caseZ + (rng() - 0.5) * 0.1, y1: gy(b.caseX, b.caseZ) + 0.1 * b.caseS, t: 0, T: 0.5 + Math.hypot(b.caseX - x, b.caseZ - z) * 0.06, amount, onLand, spin: rnd(8, 16) });
  }
  function updateFly(dt) {
    let n = 0;
    for (let i = fly.length - 1; i >= 0; i--) {
      const f = fly[i]; f.t += dt;
      const u = Math.min(1, f.t / f.T);
      if (u >= 1) {
        f.b.coins++; f.b.earned += f.amount; stats.coins++; stats.earned += f.amount; casesDirty = true;
        if (ctx.sfx?.ctx && Math.hypot(f.x1 - player.x, f.z1 - player.z) < 25 && ctx.sfx._at?.('sfx', f.x1, f.y1, f.z1, 0.3, (d, t) => { ctx.sfx.tone(2400, 'triangle', 0.07, 0.08, t, 0, d); ctx.sfx.tone(3100, 'sine', 0.12, 0.05, t + 0.05, 0, d); }, { max: 25 })) AudioLog.sfx('busker: coin in the case', { category: 'Buskers' });
        fly.splice(i, 1); f.onLand?.();
        continue;
      }
      const x = f.x0 + (f.x1 - f.x0) * u, z = f.z0 + (f.z1 - f.z0) * u, y = f.y0 + (f.y1 - f.y0) * u + Math.sin(Math.PI * u) * 0.45;
      _e.set(f.t * f.spin, f.t * f.spin * 0.6, 0); _q.setFromEuler(_e);
      flyMesh.setMatrixAt(n++, _m.compose(_v.set(x, y, z), _q, _s.set(1.4, 1.4, 1.4)));
    }
    flyMesh.count = n; flyMesh.instanceMatrix.needsUpdate = true;
  }
  function thanks(b, force = false) {
    if (!force && now() - b.thanksT < 7) return null;
    if (Math.hypot(b.x - player.x, b.z - player.z) > 32) return null;
    b.thanksT = now();
    b.h.gesture?.('nod');
    const t = StreetLines.busker(b, 'thanks', { key: b.key });
    if (t) stats.thanks++;
    return t;
  }
  function nearest(maxD) {
    let best = null, bd = maxD;
    for (const b of list) { const d = Math.hypot(b.x - player.x, b.z - player.z); if (d < bd) { bd = d; best = b; } }
    return best;
  }
  /** E / G by a busker: a $2 coin into the case (false: nobody in reach) */
  function tip() {
    if (player.driving || player.riding || player.down > 0) return false;
    const b = nearest(REACH);
    if (!b) return false;
    if (player.money < TIP) { ctx.subtitle?.("You're broke. A nod will have to do.", 1.8); b.h.gesture?.('nod'); return true; }
    player.money -= TIP; stats.tips++; stats.playerTips++;
    ctx.sfx?.coin?.();
    toss(b, player.x + Math.sin(player.heading) * 0.3, (player.y || gy(player.x, player.z)) + 1.05, player.z + Math.cos(player.heading) * 0.3, TIP, () => thanks(b, true));
    ctx.wild?.()?.street?.tip?.(b.sid, b.x, b.z);   // (online: everyone near sees the coin and the nod)
    ctx.toast?.(`You chucked $${TIP} in the busker's ${b.kind === 'didge' ? 'hat' : 'case'}.`, 2);
    return true;
  }
  function prompt() {
    if (player.driving || player.riding || player.down > 0) return '';
    const b = nearest(REACH);
    return b ? `E — tip the busker $${TIP}` : '';
  }

  // ---------------------------------------------------------------- passers-by
  function watchers(b, dt) {
    for (let i = b.watchers.length - 1; i >= 0; i--) {
      const w = b.watchers[i], p = w.p;
      w.t -= dt;
      const mine = p.talk && p.talk.face === w.face;
      if (!mine || p.down > 0) { stats.watchLost = (stats.watchLost || 0) + 1; b.watchers.splice(i, 1); continue; }
      if (w.tossAt > 0 && (w.tossAt -= dt) <= 0) {
        w.tossAt = -1; stats.tossed = (stats.tossed || 0) + 1;
        p.h?.gesture?.('point');
        const amt = pick([1, 2, 2, 0.5, 1]);
        ctx.after?.(0.35, () => toss(b, p.x, gy(p.x, p.z) + 1.1, p.z, amt, () => { if (rng() < 0.6) thanks(b); }));
      }
      if (w.t <= 0) { ctx.peds?.talkRelease?.(p); b.watchers.splice(i, 1); }
    }
    if (b.state !== 'play' || (b.watchT -= dt) > 0) return;
    b.watchT = rnd(3, 7);
    if (b.watchers.length >= 3 || list.reduce((n, o) => n + o.watchers.length, 0) >= 7) return;
    let best = null, bd = 9;
    for (const p of ctx.peds?.list || []) {
      if (p.down > 0 || p.talk || p.ctrl || p.wade || p.mode === 'sit' || p.mode === 'hold' || (p.scared || 0) > 0 || ctx.held?.(p)) continue;
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      if (d < 2.2 || d > bd) continue;
      if ((p.h?.look?.kid) || (p.h?.look?.age && p.h.look.age < 14)) continue;
      bd = d; best = p;
    }
    if (!best || rng() > 0.55) return;
    const face = { x: b.x, z: b.z };
    if (!ctx.peds?.talkHold?.(best, face)) return;
    const T = rnd(6, 14);
    b.watchers.push({ p: best, face, t: T, tossAt: rng() < 0.5 ? rnd(2, T - 1.5) : -1 });
    stats.watchers++;
  }

  // ---------------------------------------------------------------- holding the didge
  // The Sit clip leaves the hands on the thighs. Over it, after the locals' animation each frame (near and on screen):
  // the didge's mouth end goes to the lips (from the head bone, wherever the idle has the head), its foot stays on
  // the ground in front, and two-bone IK (as src/limeride.js holds the grips) puts the left hand round the tube just
  // below the mouthpiece and the right hand further down it, elbows out and down. Swing-only rotations of the upper
  // arm and forearm onto the solved elbow, so the clip's own twist stays.
  const DIDGE = { mouthUp: -0.025, mouthFwd: 0.11, footZ: 0.9, footY: 0.03, handL: 0.8, handR: 0.6, r: 0.055, back: 0.06, near: 45 };
  const V = () => new THREE.Vector3();
  const D = { a: V(), b: V(), c: V(), e: V(), t: V(), p: V(), u: V(), m: V(), f: V(), sR: V(), sL: V(), hl: V(), hr: V(), Y: new THREE.Vector3(0, 1, 0),
    q: new THREE.Quaternion(), q2: new THREE.Quaternion() };
  function didgeRig(b) {
    if (b.rig !== undefined) return b.rig;
    const root = b.h.glb?.root, get = n => { const o = root?.getObjectByName(n); return o && o.isBone ? o : null; };
    const bones = { head: get('head') };
    for (const s of ['L', 'R']) { bones['ua' + s] = get('upperarm' + s); bones['fa' + s] = get('forearm' + s); bones['hd' + s] = get('hand' + s); }
    if (!Object.values(bones).every(Boolean) || !b.local?.prop?.dg) return (b.rig = null);
    // the palm, in each hand bone's own frame: in the bind (A-) pose the palm faces the thigh (src/limeride.js), inward
    // and down off the arm's line
    let sk = null; root.traverse(o => { if (!sk && o.isSkinnedMesh && o.skeleton) sk = o.skeleton; });
    const restQ = n => { const i = sk ? sk.bones.findIndex(x => x.name === n) : -1; if (i < 0) return null; const q = new THREE.Quaternion(); new THREE.Matrix4().copy(sk.boneInverses[i]).invert().decompose(V(), q, V()); return q; };
    for (const s of ['L', 'R']) {
      const qa = restQ('upperarm' + s), qh = restQ('hand' + s);
      if (!qa || !qh) return (b.rig = null);
      const ax = new THREE.Vector3(0, 1, 0).applyQuaternion(qa);
      bones['palm' + s] = new THREE.Vector3(s === 'L' ? ax.y : -ax.y, -Math.abs(ax.x), 0).normalize().applyQuaternion(qh.clone().invert());
    }
    return (b.rig = bones);
  }
  /** turn bone so that the direction from its origin to `from` (world) points at `to` (world) */
  function swing(bone, from, to) {
    bone.getWorldPosition(D.p);
    D.a.subVectors(from, D.p).normalize(); D.c.subVectors(to, D.p).normalize();
    if (D.a.dot(D.c) > 0.99999) return;
    D.q.setFromUnitVectors(D.a, D.c);
    bone.getWorldQuaternion(D.q2);
    D.q2.premultiply(D.q);                                 // new world rotation
    bone.parent.getWorldQuaternion(D.q).invert();
    bone.quaternion.copy(D.q.multiply(D.q2));
    bone.updateMatrixWorld(true);
  }
  function holdArm(R, s, T, side) {
    const ua = R['ua' + s], fa = R['fa' + s], hd = R['hd' + s];
    ua.getWorldPosition(D.a); fa.getWorldPosition(D.b); hd.getWorldPosition(D.c);
    const l1 = D.a.distanceTo(D.b), l2 = D.b.distanceTo(D.c);
    const toT = D.t.subVectors(T, D.a), d0 = toT.length(), d = Math.min(Math.max(d0, Math.abs(l1 - l2) + 1e-3), (l1 + l2) * 0.999);
    toT.multiplyScalar(1 / Math.max(d0, 1e-6));
    // elbow: out to this side and down, off the shoulder-to-hand line
    D.u.copy(side).addScaledVector(D.Y, -0.8);
    D.u.addScaledVector(toT, -toT.dot(D.u)).normalize();
    const ca = (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), sa = Math.sqrt(Math.max(0, 1 - ca * ca));
    D.e.copy(D.a).addScaledVector(toT, ca * l1).addScaledVector(D.u, sa * l1);
    swing(ua, D.b, D.e);
    hd.getWorldPosition(D.b);
    swing(fa, D.b, T);
    return d0 - d;                                         // (> 0: out of reach by this much)
  }
  // a hand round a near-upright tube, as round a pole: fingers forward and curling across its front, palm on its side
  const _M1 = new THREE.Matrix4(), _M2 = new THREE.Matrix4(), _Yl = new THREE.Vector3(0, 1, 0);
  const basis = (M, a, b) => { D.c.crossVectors(a, b); return M.makeBasis(a, b, D.c); };
  function wrap(hd, side, palmL) {
    D.t.copy(D.f).addScaledVector(side, -0.45).normalize();                            // fingers, world
    D.u.copy(side).negate(); D.u.addScaledVector(D.t, -D.u.dot(D.t)).normalize();      // palm onto the tube, world
    D.e.copy(palmL); D.e.addScaledVector(_Yl, -D.e.dot(_Yl)).normalize();              // (palm, local, square to the fingers)
    basis(_M1, D.t, D.u); basis(_M2, _Yl, D.e);
    D.q2.setFromRotationMatrix(_M1.multiply(_M2.transpose()));                        // the hand's world rotation
    hd.parent.getWorldQuaternion(D.q).invert();
    hd.quaternion.copy(D.q.multiply(D.q2));
    hd.updateMatrixWorld(true);
  }
  function holdDidge(b) {
    const R = didgeRig(b); if (!R) return null;
    const h = b.h, dg = b.local.prop.dg, ry = h.root.rotation.y;
    h.root.updateMatrixWorld(true);
    // the lips: just in front of and above the head bone's origin, along the body's facing
    R.head.getWorldPosition(D.m);
    D.f.set(Math.sin(ry), 0, Math.cos(ry));
    D.m.addScaledVector(D.f, DIDGE.mouthFwd).addScaledVector(D.Y, DIDGE.mouthUp);
    // the didge from its foot on the ground to the lips (root space: it hangs off the root)
    const foot = D.a.set(0, DIDGE.footY, DIDGE.footZ);
    const mouthL = h.root.worldToLocal(D.b.copy(D.m));
    const len = foot.distanceTo(mouthL);
    dg.position.copy(foot); dg.scale.set(1, len, 1);
    dg.quaternion.setFromUnitVectors(D.Y, D.c.subVectors(mouthL, foot).normalize());
    dg.updateMatrixWorld(true);
    // hands round the tube: points along it (world), a tube radius out to each hand's side
    const P = (t, out) => out.set(0, t, 0).applyMatrix4(dg.matrixWorld);
    D.sR.set(-Math.cos(ry), 0, Math.sin(ry));             // (the busker's right)
    D.sL.copy(D.sR).negate();
    // (the wrist a little to the side and behind the tube: the palm and fingers then wrap round its side and front)
    P(DIDGE.handL, D.hl).addScaledVector(D.sL, DIDGE.r).addScaledVector(D.f, -DIDGE.back);
    P(DIDGE.handR, D.hr).addScaledVector(D.sR, DIDGE.r).addScaledVector(D.f, -DIDGE.back);
    const missL = holdArm(R, 'L', D.hl, D.sL), missR = holdArm(R, 'R', D.hr, D.sR);
    // the hands round the tube: fingers across it, from the wrist's side to the far side
    wrap(R.hdL, D.sL, R.palmL); wrap(R.hdR, D.sR, R.palmR);
    // what's left between each wrist and its grip point, and between the mouthpiece and the lips (debug / tests)
    const st = b.didge || (b.didge = {});
    R.hdL.getWorldPosition(D.c); st.handGapL = D.c.distanceTo(D.hl);
    R.hdR.getWorldPosition(D.c); st.handGapR = D.c.distanceTo(D.hr);
    st.mouthGap = P(1, D.c).distanceTo(D.m); st.missL = missL; st.missR = missR; st.len = len;
    return st;
  }

  // ---------------------------------------------------------------- the step
  function update(dt) {
    const near = [];
    const SH = ctx.wild?.(), tick = SH ? SH.tickF() : 0;
    if (!SH && sharedOn) { sharedOn = false; for (const b of list) { music.stop(b); b.songK = undefined; b.song.det = null; if (b.state === 'break') b.breakT = Math.min(b.breakT, 10); } }   // (back to solo)
    if (SH) { if (!sharedOn || dressedFor !== (SH.plan.seed >>> 0)) dressShared(SH.plan.seed >>> 0); sharedOn = true; if (SH.street) SH.street.onTip = tipped; }
    for (const b of list) {
      b.t += dt;
      const d = Math.hypot(b.x - player.x, b.z - player.z);
      if (b.kind === 'didge' && d < DIDGE.near && b.h.root.visible && b.h.onScreen !== false) holdDidge(b);
      if (SH) { sharedSong(SH, b, tick, d); if (b.state === 'play' && d < 50) near.push([d, b]); }
      else if (b.state === 'play') {
        b.songT -= dt;
        if (b.songT <= 0 && !b.em) endSong(b, d);
        else if (b.songT < -6) endSong(b, d);                            // (the audio stalled: move on)
        if (d < 50) near.push([d, b]);
      } else if ((b.breakT -= dt) <= 0) {
        b.state = 'play'; b.song = music.song(b.kind, rng); b.songT = songLen(b.song); stats.songs++;
      }
      if (d < 70) watchers(b, dt);
      else if (b.watchers.length) { for (const w of b.watchers) if (w.p.talk?.face === w.face) ctx.peds?.talkRelease?.(w.p); b.watchers.length = 0; }
    }
    // the music: the nearest two in earshot
    near.sort((a, b) => a[0] - b[0]);
    const playing = new Set(near.slice(0, 2).map(e => e[1]));
    for (const b of list) {
      if (playing.has(b) && b.state === 'play' && ctx.sfx?.ctx) { if (!music.play(b)) endSong(b, Math.hypot(b.x - player.x, b.z - player.z)); }
      else if (b.em || b.drone) music.stop(b);
    }
    updateFly(dt);
    if (casesDirty) { casesDirty = false; drawCases(); }
  }
  // online: every busker dressed from the room's seed and its pitch (sid) - the same person on every screen - and the
  // coins in the case from the same hash (solo keeps the looks it was built with)
  let dressedFor = -1;
  function dressShared(seed) {
    dressedFor = seed;
    for (const b of list) {
      const L = buskerLook(b.kind, rngOf(seed, DOMAIN.busk, b.sid, 9), SHARED_BUSK_HOUR);
      if (b.kind === 'didge') L.height = 1;
      if (b.h.dress(L) && b.local?.prop?.crate) b.local.prop.crate.scale.y = (L.female ? SIT.hF : SIT.h) * (b.h.glb ? b.h.sitScale : 1) - 0.004;
      b.coins = 3 + hash32(seed, DOMAIN.busk, b.sid, 9) % 6;
    }
    casesDirty = true;
  }
  function endSong(b, d) {
    music.stop(b);
    b.state = 'break'; b.breakT = rnd(8, 13);
    for (const w of b.watchers) if (rng() < 0.7) w.p.h?.gesture?.('clap');
    if (d < 30) { if (StreetLines.busker(b, 'patter', { key: b.key, delay: 1.2 })) stats.patter++; b.h.gesture?.('wave'); }
  }
  /** online: another player tipped busker sid (STREET TIP): the coin goes in, the nod */
  function tipped(sid, x, z) {
    const b = list.find(q => q.sid === sid); if (!b) return false;
    const fx = b.x + Math.sin(b.ry) * 1.5, fz = b.z + Math.cos(b.ry) * 1.5;   // (from where a tipper stands)
    stats.tips++; toss(b, fx, gy(fx, fz) + 1.05, fz, TIP, () => thanks(b, true));
    return true;
  }
  return {
    list, stats, update, tip, prompt, music, tipped,
    /** where they are, for riders to steer round: the busker and the case */
    bodies: () => list.flatMap(b => [{ x: b.x, z: b.z, r: 0.45 }, { x: b.caseX, z: b.caseZ, r: 0.5 }]),
    near: nearest, toss,
    debug: () => list.map(b => ({ name: b.name, kind: b.kind, x: +b.x.toFixed(1), z: +b.z.toFixed(1), state: b.state, coins: b.coins, earned: b.earned, watchers: b.watchers.length, music: !!b.em })),
  };
}
