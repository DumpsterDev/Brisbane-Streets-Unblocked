// Reachable places people go to, and the seats they can reserve (src/npc/activities.js goals, src/npc/handlers.js).
//   destinations: { id, kind: 'bench' | 'busstop' | 'spot' | 'place' | 'meet', x, z, y, name }   from decor's benches,
//                 the bus stops, the crowd spots and named places; ids are stable across a session and a save
//   seats: one slot per sitting spot of a bench, shelter or ledge (src/people.js seatSpots / seatPose: the same
//          placement the bench sitters use, never a made-up offset):
//          { id, benchId, bench, lx, flip, approach: { x, y, z }, seatedTransform: { x, y, z, heading }, ownerNpcId }
//          reserve -> approach -> turn -> sit -> wait -> stand -> release (src/npc/handlers.js visit_bench). A seat has
//          one owner; the people already sitting (src/people.js addLocals) own theirs.
//   reachable(p, dest)   a cached check that a route exists from where p is (src/osm/peds.js _plan)
import { seatSpots, seatKey, seatPose } from '../people.js';
import { ensureIdentity } from './identity.js';

const round = v => Math.round(v * 10) / 10;

export function createDestinations({ W, peds, benches = [], busStops = [], spots = [], places = [], locals = null, playable = null, shopWindows = [] } = {}) {
  const byId = new Map();
  const seats = new Map();
  // (somewhere to walk to: never the water - src/osm/data.js isWater: the river, ponds, the lagoon, the fountain)
  const ok = (x, z) => Number.isFinite(x) && Number.isFinite(z) && (!playable || playable(x, z)) && (!W?.walkable || W.walkable(x, z)) && !W?.isWater?.(x, z);
  const groundY = (x, z) => (W?.groundY ? W.groundY(x, z) : 0);
  function add(d) {
    if (!d || !d.id || byId.has(d.id)) return byId.get(d?.id) || null;
    const e = { kind: 'spot', name: '', ...d };
    if (!Number.isFinite(e.y)) e.y = groundY(e.x, e.z);
    byId.set(e.id, e);
    return e;
  }
  // benches and their seats
  for (const b of benches) {
    if (!b || !Number.isFinite(b.x) || (playable && !playable(b.x, b.z))) continue;
    const benchId = `bench:${round(b.x)},${round(b.z)}`;
    const slots = [];
    for (const { lx, flip } of seatSpots(b)) {
      const pose = seatPose(b, lx, flip, {}, 1, true);
      if (!ok(pose.approach.x, pose.approach.z) || (W?.isRoad && W.isRoad(pose.approach.x, pose.approach.z))) continue;
      const id = seatKey(b, lx, flip);
      const s = { id, benchId, bench: b, lx, flip, approach: { x: pose.approach.x, y: groundY(pose.approach.x, pose.approach.z), z: pose.approach.z },
        seatedTransform: { x: pose.x, y: pose.y, z: pose.z, heading: pose.heading }, ownerNpcId: null };
      seats.set(id, s); slots.push(id);
    }
    // (walking "to the bench" means to the front of its first seat, never into the bench itself)
    const first = seats.get(slots[0]);
    if (slots.length) add({ id: benchId, kind: 'bench', x: first.approach.x, z: first.approach.z, cx: b.x, cz: b.z, name: b.kind === 'shelter' ? 'bus shelter' : 'bench', seats: slots });
  }
  for (const s of busStops) {
    const id = s.id != null ? `busstop:${s.id}` : `busstop:${round(s.x)},${round(s.z)}`;
    if (ok(s.x, s.z)) add({ id, kind: 'busstop', x: s.x, z: s.z, name: s.name || 'bus stop' });
  }
  for (const s of spots) if (ok(s.x, s.z)) add({ id: s.id || `spot:${round(s.x)},${round(s.z)}`, kind: 'spot', x: s.x, z: s.z, name: s.name || '' });
  for (const s of places) if (ok(s.x, s.z)) add({ id: s.id || `place:${(s.name || '').toLowerCase().replace(/\W+/g, '-')}`, kind: 'place', x: s.x, z: s.z, name: s.name || '' });
  // the people already sitting own their seats
  if (locals?.list) for (const o of locals.list) if (o.seatKey && seats.has(o.seatKey)) seats.get(o.seatKey).ownerNpcId = ensureIdentity(o, 'loc').id;

  // ------------------------------------------------------------------ shop windows (stage 9: street life)
  // From buildings.js shopSpill (the lit shop bays): a spot 0.9 m out from the glass, looking at it. Kept apart from the
  // walk-to places (byId) and in a 16 m grid, so the crowd's lookups stay cheap with thousands of them; one person
  // per window at a time (claim / unclaim, freed by releaseAll like a seat).
  const windows = new Map(), wgrid = new Map(), claims = new Map();
  const wkey = (cx, cz) => cx + ',' + cz;
  for (const s of shopWindows) {
    const mx = (s.x0 + s.x1) / 2, mz = (s.z0 + s.z1) / 2, x = mx + s.nx * 0.9, z = mz + s.nz * 0.9;
    if (!ok(x, z) || (W?.isRoad && W.isRoad(x, z))) continue;
    const id = `window:${round(mx)},${round(mz)}`;
    if (windows.has(id)) continue;
    const w = { id, kind: 'window', x, z, y: groundY(x, z), face: { x: mx, z: mz }, name: s.kind === 'market' ? 'a market stall' : 'a shop window', open: s.open || null };
    windows.set(id, w);
    const k = wkey(Math.floor(x / 16), Math.floor(z / 16));
    (wgrid.get(k) || wgrid.set(k, []).get(k)).push(w);
  }
  /** shop windows within r of (x, z), nearest first, free (or already npcId's) */
  function nearWindow(x, z, r, npcId = null) {
    const out = [], c0 = Math.floor((x - r) / 16), c1 = Math.floor((x + r) / 16), r0 = Math.floor((z - r) / 16), r1 = Math.floor((z + r) / 16);
    for (let cx = c0; cx <= c1; cx++) for (let cz = r0; cz <= r1; cz++) for (const w of wgrid.get(wkey(cx, cz)) || []) {
      const d = Math.hypot(w.x - x, w.z - z), o = claims.get(w.id);
      if (d <= r && (!o || o === npcId) && (!w.open || w.open())) out.push([d, w]);   // (Phase 6A: a market stall only while it's on)
    }
    return out.sort((a, b) => a[0] - b[0]).map(e => e[1]);
  }
  function claim(id, npcId) { if (!windows.has(id) || !npcId) return false; const o = claims.get(id); if (o && o !== npcId) return false; claims.set(id, npcId); return true; }
  function unclaim(id, npcId) { if (claims.get(id) === npcId) claims.delete(id); }

  // ------------------------------------------------------------------ reservations
  function reserve(slotId, npcId) {
    const s = seats.get(slotId);
    if (!s) return { ok: false, reason: 'unknown_seat' };
    if (!npcId) return { ok: false, reason: 'no_npc' };
    if (s.ownerNpcId && s.ownerNpcId !== npcId) return { ok: false, reason: 'seat_taken' };
    s.ownerNpcId = npcId;
    return { ok: true };
  }
  function release(slotId, npcId) {
    const s = seats.get(slotId);
    if (!s || !s.ownerNpcId || (npcId && s.ownerNpcId !== npcId)) return false;
    s.ownerNpcId = null;
    return true;
  }
  function releaseAll(npcId) {
    let n = 0;
    for (const s of seats.values()) if (s.ownerNpcId === npcId) { s.ownerNpcId = null; n++; }
    for (const [id, o] of claims) if (o === npcId) { claims.delete(id); n++; }
    return n;
  }
  const ownerOf = slotId => seats.get(slotId)?.ownerNpcId ?? null;
  /** exactly where person p (their Human: body scale, clothes) sits on slot s */
  function seatFor(slotId, p) {
    const s = seats.get(slotId);
    if (!s) return null;
    const h = p?.h;
    const pose = seatPose(s.bench, s.lx, s.flip, h?.look || {}, h?.glb ? h.sitScale : 1, !!h?.glb);
    return { x: pose.x, y: pose.y, z: pose.z, heading: pose.heading, legFix: pose.legFix, approach: { x: s.approach.x, z: s.approach.z } };
  }

  // ------------------------------------------------------------------ queries
  const reach = new WeakMap();            // p -> Map(destId -> { ok, t })
  /** a route from where p is to dest exists (cached a few seconds per person and destination) */
  function reachable(p, dest, now = 0) {
    if (!peds || !dest) return false;
    let m = reach.get(p); if (!m) reach.set(p, m = new Map());
    const c = m.get(dest.id);
    if (c && now - c.t < 6 && c.edge === p.edge) return c.ok;
    const at = dest.approach || dest;
    const plan = peds._plan(p, { x: at.x, z: at.z, y: at.y }, new Set());
    const r = !!plan.edges;
    m.set(dest.id, { ok: r, t: now, edge: p.edge });
    if (m.size > 64) m.delete(m.keys().next().value);
    return r;
  }
  /** destinations of a kind within r of (x, z), nearest first (filter(d) optional) */
  function near(kind, x, z, r, filter = null) {
    const out = [];
    for (const d of byId.values()) {
      if (kind && d.kind !== kind) continue;
      const dd = Math.hypot(d.x - x, d.z - z);
      if (dd <= r && (!filter || filter(d))) out.push([dd, d]);
    }
    return out.sort((a, b) => a[0] - b[0]).map(e => e[1]);
  }
  /** the nearest free seat within r of (x, z) whose approach point p can reach (npcId may already own it) */
  function freeSeatNear(p, x, z, r, npcId = null, now = 0) {
    const out = [];
    for (const s of seats.values()) {
      if (s.ownerNpcId && s.ownerNpcId !== npcId) continue;
      const d = Math.hypot(s.approach.x - x, s.approach.z - z);
      if (d <= r) out.push([d, s]);
    }
    out.sort((a, b) => a[0] - b[0]);
    for (const [, s] of out.slice(0, 6)) if (reachable(p, { id: s.id, x: s.approach.x, z: s.approach.z, y: s.approach.y }, now)) return s;
    return null;
  }
  /** somewhere to get away to: a destination at least minD from the threat, further from it than p is, reachable */
  function safeFrom(p, threat, minD = 45, now = 0) {
    const dp = Math.hypot(p.x - threat.x, p.z - threat.z);
    const cands = [];
    for (const d of byId.values()) {
      if (d.kind === 'meet' || d.kind === 'stroll') continue;
      const dt = Math.hypot(d.x - threat.x, d.z - threat.z), dd = Math.hypot(d.x - p.x, d.z - p.z);
      if (dt < minD || dt < dp + 10 || dd > 220) continue;
      // away from the threat, not past it: the way there must not lead towards it
      const ax = p.x - threat.x, az = p.z - threat.z, bx = d.x - p.x, bz = d.z - p.z;
      if (ax * bx + az * bz < 0) continue;
      cands.push([dd, d]);
    }
    cands.sort((a, b) => a[0] - b[0]);
    for (const [, d] of cands.slice(0, 5)) if (reachable(p, d, now)) return d;
    // nowhere listed: a footpath node well away from the threat, on this side of it (a temporary destination)
    const net = peds?.net;
    if (!net) return null;
    const nodes = [];
    const SG = net.SG, gx = Math.floor(p.x / SG), gz = Math.floor(p.z / SG);
    for (let i = gx - 2; i <= gx + 2; i++) for (let j = gz - 2; j <= gz + 2; j++) {
      for (const k of net.grid.get(i + ',' + j) || []) {
        const N = net.nodes[k], dt = Math.hypot(N.x - threat.x, N.z - threat.z), dd = Math.hypot(N.x - p.x, N.z - p.z);
        if (dt < minD || dd > 140 || (p.x - threat.x) * (N.x - p.x) + (p.z - threat.z) * (N.z - p.z) < 0) continue;
        nodes.push([dd, k, N]);
      }
    }
    nodes.sort((a, b) => a[0] - b[0]);
    for (const [, k, N] of nodes.slice(0, 6)) {
      const d = { id: `safe:${k}`, kind: 'safe', x: N.x, z: N.z };
      if (reachable(p, d, now)) { byId.delete(d.id); return add(d); }
    }
    return null;
  }
  /** a temporary meeting point (two people walking up to each other) */
  /** the end of someone's stroll (src/npc/activities.js: anywhere on the footpaths): one per person (owner), a new id each
   *  time (reachable() caches by id), the last one dropped */
  const strolls = new Map();
  let strollN = 0;
  function strollPoint(owner, x, z) {
    const old = strolls.get(owner); if (old) byId.delete(old);
    if (!ok(x, z)) { strolls.delete(owner); return null; }
    const id = `${owner}:${++strollN}`;
    strolls.set(owner, id);
    return add({ id, kind: 'stroll', x, z });
  }
  function dropStroll(owner) { const id = strolls.get(owner); if (id) { byId.delete(id); strolls.delete(owner); } }
  function meetPoint(id, x, z) {
    byId.delete(id);
    if (W?.isWater?.(x, z)) { const s = W.snapWalkable?.(x, z, 8, {}, false, true); if (s) { x = s.x; z = s.z; } }   // (not halfway across a pond)
    return add({ id, kind: 'meet', x, z });
  }
  function get(id) {
    if (byId.has(id)) return byId.get(id);
    if (windows.has(id)) return windows.get(id);
    const s = seats.get(id);
    if (s) return { id: s.id, kind: 'seat', x: s.approach.x, z: s.approach.z, y: s.approach.y, name: 'a seat', seat: s };
    return null;
  }
  return {
    add, get, near, reachable, freeSeatNear, safeFrom, meetPoint, strollPoint, dropStroll, seatFor, reserve, release, releaseAll, ownerOf,
    nearWindow, claim, unclaim, claimedBy: id => claims.get(id) ?? null,
    get seats() { return seats; }, get all() { return byId; }, get windows() { return windows; },
    remove: id => byId.delete(id),
  };
}
