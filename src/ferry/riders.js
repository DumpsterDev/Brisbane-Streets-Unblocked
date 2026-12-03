// Passengers seated on the CityCats' stern decks: the open passenger deck behind the saloon (the owner's aerial photo:
// rows of cream bench seats), with some of the boat's passengers sitting out on it.
//
// The bus riders' pipeline (src/busriders.js): the rig's Sit pose skinned ONCE into static bodies, every person one
// instance coloured from a crowd look (src/crowdlook.js) through a palette texture. No rigs (nothing from the rig
// budget), no mixers, no shadows: 4-5 draw calls for every seated ferry passenger on the river, drawn only on the
// nearest MAX_BOATS CityCats within RANGE of the camera and only while their near model is showing.
// The seats are each hull's own (mesh.userData.seats: [x, cushion top, z, yaw] in the boat's frame, src/ferry/model.js);
// how many sit out there follows the boat's passenger count (F.passengers: a stolen ferry's run off at the next berth).
import * as THREE from '../../vendor/three/three.module.js';
import { A } from '../assets.js';
import { bakeBodies, bodyMesh, hairMesh, lookPalette, hairOf, SIT_H, SIT_HF } from '../busriders.js';
import { crowdLook } from '../crowdlook.js';
import { FERRY_PLACES, FERRY_CAP } from '../sim/ferry.js';
/** online, the simple hull (no Atlas model): its seats are not the room's places - a sitter within this of a place a
 *  player has is left out (they sat on top of each other: the review, 2026-10-28) */
const NEAR_PLACE2 = 0.75 * 0.75;
function nearTaken(taken, seat) {
  for (let k = 0; k < FERRY_CAP; k++) {
    if (!((taken >>> k) & 1)) continue;
    const P = FERRY_PLACES[k], dx = P[0] - seat[0], dz = P[2] - seat[2];
    if (dx * dx + dz * dz < NEAR_PLACE2) return true;
  }
  return false;
}

export const RANGE = 110;     // m from the camera
export const MAX_BOATS = 2;

export function createFerryRiders(scene, seedOf = () => 0) {   // (seedOf: the room's seed online - the sitters of a room boat by it)
  const S = { ready: false, failed: false, bodies: null, meshes: null, key: '', drawn: 0 };
  function init() {
    if (S.ready || S.failed) return S.ready;
    if (!A.human) return false;
    try {
      const b = bakeBodies();
      if (!b) { S.failed = true; return false; }
      S.bodies = b;
      S.meshes = { M: bodyMesh(b.sitM), F: bodyMesh(b.sitF), hair: {} };
      for (const k of ['short', 'long', 'bun']) if (b.hair[k]) S.meshes.hair[k] = hairMesh(b.hair[k]);
      S.meshes.M.name = 'ferry_riders_m'; S.meshes.F.name = 'ferry_riders_f';
      for (const [k, m] of Object.entries(S.meshes.hair)) m.name = 'ferry_riders_hair_' + k;
      for (const m of [S.meshes.M, S.meshes.F, ...Object.values(S.meshes.hair)]) scene?.add(m);
      S.ready = true;
    } catch (err) { console.warn('ferry riders', err); S.failed = true; }
    return S.ready;
  }
  // each boat's sitters: a fixed shuffled seat order and a look per seat (made once per boat). Online the boat is the
  // room's (F.net: src/ferry/index.js syncRoom puts it on whichever local hull of its kind was free - another one on each
  // screen, by the order the boats came): the sitters are the room boat's, from its id and the room's seed, so every
  // screen seats the same people in the same clothes on the same seats (sync-world, 2026-10-30)
  function crewOf(F) {
    const u = F.mesh.userData, key = F.net ? 'r' + F.net.id + ':' + (seedOf() >>> 0) : 'l' + (F.id ?? 0);
    if (u.riders && u.riders.seats === u.seats && u.riders.key === key) return u.riders;
    let seed = F.net ? (((seedOf() >>> 0) ^ Math.imul((F.net.id | 0) + 1, 2654435761)) >>> 0) % 2147483646 + 1 : (F.id ?? 0) * 7919 + 17;
    const R = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const order = u.seats.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const looks = order.map(() => { const L = crowdLook({ hour: 12 }, R); L.backpack = null; L.guitar = false; L.bottle = false; return L; });
    u.riders = { seats: u.seats, order, looks, mats: [], key };
    return u.riders;
  }
  const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0), _col = new THREE.Color();
  function localMatrix(r, i, seat, look) {
    if (r.mats[i]) return r.mats[i];
    const fem = look.female && A.human?.hasF, f = fem ? 0.95 : 1, h = (look.height ?? 1) * (look.thin ? 0.97 : 1) * f;
    const bx = look.thin ? 0.9 : look.build === 'heavy' ? 1.12 : 1, bz = look.thin ? 0.9 : look.build === 'heavy' ? 1.14 : 1;
    const [x, y, z, yaw] = seat, fwd = 0.02;
    _p.set(x + Math.sin(yaw) * fwd, y - (fem ? SIT_HF : SIT_H) * h + 0.012, z + Math.cos(yaw) * fwd);
    _q.setFromAxisAngle(_Y, yaw); _s.set(h * bx, h, h * bz);
    return (r.mats[i] = new THREE.Matrix4().compose(_p, _q, _s));
  }
  const slots = { M: [], F: [], short: [], long: [], bun: [] }, pool = [];
  let used = 0;
  const mat4 = () => (pool[used] ||= new THREE.Matrix4(), pool[used++]);
  /** after the boats are posed: seat the nearest boats' passengers. ferries: svc.ferries; cx, cz: the camera */
  function update(ferries, cx, cz) {
    if (!S.ready && !init()) return;
    for (const k in slots) slots[k].length = 0;
    used = 0;
    let key = '';
    const near = [];
    for (const F of ferries) {
      const u = F.mesh?.userData;
      if (!u?.seats || !F.mesh.visible || u.lodFar || !(F.passengers > 0)) continue;
      const d = Math.hypot(F.B.x - cx, F.B.z - cz);
      if (d < RANGE) near.push([d, F]);
    }
    near.sort((a, b) => a[0] - b[0]);
    for (let k = 0; k < Math.min(MAX_BOATS, near.length); k++) {
      const F = near[k][1], u = F.mesh.userData, r = crewOf(F);
      // (about a third of those aboard sit out on the stern deck)
      const n = Math.min(r.order.length, Math.round(F.passengers * 0.35));
      F.mesh.updateWorldMatrix(true, false);
      for (let i = 0; i < n; i++) {
        if (F.netTaken && u.glb && (F.netTaken >>> r.order[i]) & 1) continue;   // (online: a player sits there - src/sim/ferry.js FERRY_PLACES are the Atlas model's seats)
        const look = r.looks[i], seat = u.seats[r.order[i]];
        if (F.netTaken && !u.glb && nearTaken(F.netTaken, seat)) continue;   // (the simple hull: a seat near a player's place)
        const m = mat4().multiplyMatrices(F.mesh.matrixWorld, localMatrix(r, i, seat, look));
        const body = look.female && A.human?.hasF ? 'F' : 'M';
        slots[body].push([m, look, F.net ? F.net.id : 'l' + F.id, r.order[i]]);
        const hs = hairOf(look); if (hs && S.meshes.hair[hs]) slots[hs].push([m, look]);
      }
      key += F.id + ':' + n + '|';
    }
    const relook = key !== S.key; S.key = key;
    let drawn = 0;
    for (const k of ['M', 'F']) {
      const im = S.meshes[k], L = slots[k], n = Math.min(L.length, im.instanceMatrix.count);
      for (let i = 0; i < n; i++) im.setMatrixAt(i, L[i][0]);
      im.count = n; im.instanceMatrix.needsUpdate = true; drawn += n;
      if (relook && n) {
        const d = im.userData.pal.image.data;
        for (let i = 0; i < n; i++) { const pal = lookPalette(L[i][1]); for (let p = 0; p < pal.length; p++) d.set([pal[p][0], pal[p][1], pal[p][2], 1], (i * 16 + p) * 4); }
        im.userData.pal.needsUpdate = true;
      }
    }
    for (const k of ['short', 'long', 'bun']) {
      const im = S.meshes.hair[k]; if (!im) continue;
      const L = slots[k], n = Math.min(L.length, im.instanceMatrix.count);
      for (let i = 0; i < n; i++) { im.setMatrixAt(i, L[i][0]); if (relook) im.setColorAt(i, _col.set(L[i][1].hair ?? 0x2a1d14)); }
      im.count = n; im.instanceMatrix.needsUpdate = true;
      if (relook && im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    S.drawn = drawn;
  }
  /** (the two-client check, src/dev/netdump.js; not per frame) the sitters drawn in the last update: [{ boat (the room's id
   *  online), seat, x, z (world), look }] */
  function list() {
    const out = [], shown = S.ready && S.meshes.M.parent && S.meshes.M.visible !== false;
    for (const k of ['M', 'F']) { const L = slots[k], n = Math.min(L.length, S.meshes?.[k]?.count ?? 0); for (let i = 0; i < n; i++) { const [m, look, boat, seat] = L[i]; out.push({ boat, seat, x: m.elements[12], z: m.elements[14], look, shown }); } }
    return out;
  }
  return { update, list, looksOf: F => (F.mesh?.userData?.seats ? crewOf(F).looks : null), warm: () => init(), get ready() { return S.ready; }, debug: () => ({ ready: S.ready, failed: S.failed, drawn: S.drawn, key: S.key }) };
}
