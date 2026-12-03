// The city trains on screen (stage 1, 2026-11-01): every drawn trip of the timetable (src/rail/timetable.js) as
// instances of the train model (src/rail/model.js). The contract is src/rail/README.md section 7 A.
//
//   const fleet = createFleet({ scene, camera, renderer, net, svc, scope, phone, lite, night })
//   fleet.update(dt, events, camX, camZ)   once per simulateStep, after svc.step (the same events)
//   fleet.warm(on)                         at the loading step: one instance of each draw shown far below the street (the
//                                          programs built by the scene's compileAsync), hidden again with warm(false)
//   fleet.setInside(tripId, mask)          the cars of a trip whose real inside is being drawn (bit k: car k): their vestibules hide
//   fleet.setAboard(tripId)                the train the player rides: always near; whole underground (opts.underground()), cut at a mouth like any other while the city is drawn - but for the cars you're inside (setInside)
//   fleet.stats                            { trains, near, far, cab, middle, farCars, clipped, draws, loaded } (live)
// Doors, lamps and signs come from src/rail/doors.js and the trip (the room's clock online): no draw of their own, on every tier.
//   fleet.roots()                          the meshes, for budget.register
//   fleet.dispose()                        everything freed, the model's lease released (also on scope.close())
//
// Draws: the near cab cars (one InstancedMesh, 4: two near trains' front and rear cabs - the rear cab is the same mesh
// turned round), the near middle cars (one, 8) and the far boxes (one, 24: four trains). A train is near or far as a
// whole, by the distance from the camera to its nearest car: near within 90 m on phones / 160 m on desktop (10 m of
// hysteresis, at most two near trains), hidden past 600 m / 900 m (a train on the Merivale span to 1200 m on desktop).
// Each car stands on its two bogie centres (net.js poseCar: the model's origin). A car straddling a portal is clipped
// at the portal's mouth plane (iClip: the hidden side, n . (p - m) > 0, is discarded); a car wholly in the drawn throat
// of a hidden span is left out. A trip first seen already in view (a service made with trips `initial`, or the model
// arriving after the train came into view) fades in over 1.2 s (dithered), never pops. No allocation per step.
import * as THREE from '../../vendor/three/three.module.js';
import { poseTrain } from './net.js';
import { trainLease, setTrainLite } from './model.js';
import { leaf, lamps, buttonOf } from './doors.js';

const CAP = { cab: 4, middle: 8, far: 24 };
const SLOTS = 64, FADE_S = 1.2, IDLE_S = 15, ATTRS = ['iDoor', 'iLit', 'iClip', 'iRun'], ATTR_W = [4, 4, 4, 3], WHEEL_R = 0.43;

export function createFleet({ scene, camera, renderer, net, svc, scope, phone = false, lite = false, night = () => 0, underground = () => false } = {}) {
  void renderer; void camera;
  const small = !!(phone || lite);
  setTrainLite(lite);
  const NEAR = small ? 90 : 160, HYST = 10, HIDE = small ? 600 : 900, MERIVALE = small ? 600 : 1200;
  const cars = net.ngr.cars, NC = cars.length;
  const isCab = cars.map(c => !!c.cab), turned = cars.map(c => c.cab === 'rear');
  const panto = cars.map((c, k) => (k === 1 || k === NC - 2 ? 1 : 0));        // (cars 2 and 5: the trailers)
  // the Merivale span (constraints) per track: [s0, s1] with its viaduct, or null
  const meri = new Map();
  for (const T of net.routes) { const c = (T.constraints || []).find(x => /Merivale/.test(x.why || '')); meri.set(T, c ? [c.s0 - 300, c.s1 + 300] : null); }

  const root = new THREE.Group(); root.name = 'rail_fleet';
  scene?.add(root);
  // per-trip slots (pooled trips: keyed by trip.id)
  const sId = new Int32Array(SLOTS).fill(-1), sFade = new Float32Array(SLOTS), sNear = new Uint8Array(SLOTS), sShow = new Int32Array(SLOTS);
  const sTrip = new Array(SLOTS).fill(null), sDist = new Float32Array(SLOTS), sDraw = new Uint8Array(SLOTS);
  const poses = Array.from({ length: SLOTS }, () => Array.from({ length: NC }, () => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, sFront: 0, sRear: 0, hidden: false, draw: false, clip: null })));
  const cand = new Int32Array(SLOTS), candD = new Float32Array(SLOTS), isNear = new Uint8Array(SLOTS);
  let step = 0, idle = 0, lease = null, M = null, meshes = null, warmOn = false, disposed = false, insideTrip = -1, insideMask = 0, cutMask = 0, aboardTrip = -1;
  const stats = { trains: 0, near: 0, far: 0, cab: 0, middle: 0, farCars: 0, clipped: 0, draws: 0, loaded: false };
  const rowOf = new Map();
  const signRow = to => { let r = rowOf.get(to); if (r === undefined) { const n = M?.anchors?.led?.names?.indexOf(to) ?? -1; r = n > 0 ? n : Math.max(0, M?.anchors?.led?.names?.indexOf('Not In Service') ?? 0); rowOf.set(to, r); } return r; };
  const _lamp = { flash: false, ring: false, phase: 'shut' };

  const slotOf = id => { for (let i = 0; i < SLOTS; i++) if (sId[i] === id) return i; return -1; };
  function newSlot(trip) {
    for (let i = 0; i < SLOTS; i++) if (sId[i] < 0) { sId[i] = trip.id; sTrip[i] = trip; sNear[i] = 0; sFade[i] = sShow[i] === step ? 1 : 0; return i; }
    return -1;
  }
  const freeSlot = i => { sId[i] = -1; sTrip[i] = null; sNear[i] = 0; sShow[i] = -1; };

  // ------------------------------------------------------------ the meshes (made when the model is here)
  function makeMesh(part, cap, name) {
    const src = M[part].geometry, geo = new THREE.BufferGeometry();
    for (const k of Object.keys(src.attributes)) geo.setAttribute(k, src.attributes[k]);
    geo.setIndex(src.index);
    const ia = n => new THREE.InstancedBufferAttribute(new Float32Array(cap * n), n).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iDoor', ia(4)); geo.setAttribute('iLit', ia(4)); geo.setAttribute('iClip', ia(4)); geo.setAttribute('iRun', ia(3));
    geo.boundingBox = src.boundingBox?.clone() || null; geo.boundingSphere = src.boundingSphere?.clone() || null;
    const im = new THREE.InstancedMesh(geo, M[part].material, cap);
    im.name = name; im.count = 0; im.visible = false; im.castShadow = false; im.receiveShadow = true;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.boundingSphere = new THREE.Sphere();
    im.matrixAutoUpdate = false; im.updateMatrix();
    root.add(im);
    return { im, geo, cap, n: 0, iDoor: geo.attributes.iDoor.array, iLit: geo.attributes.iLit.array, iClip: geo.attributes.iClip.array, iRun: geo.attributes.iRun.array, mat: im.instanceMatrix.array,
      bx0: 0, bx1: 0, by0: 0, by1: 0, bz0: 0, bz1: 0 };
  }
  function build() {
    meshes = { cab: makeMesh('cab', CAP.cab, 'rail_cab'), middle: makeMesh('middle', CAP.middle, 'rail_mid'), far: makeMesh('far', CAP.far, 'rail_far') };
    for (let i = 0; i < SLOTS; i++) sFade[i] = 0;                         // (anything already in view fades in)
    stats.loaded = true;
    if (warmOn) warm(true);
  }
  function unbuild() {
    if (!meshes) return;
    for (const m of Object.values(meshes)) { root.remove(m.im); m.im.dispose(); m.geo.dispose(); }
    meshes = null; stats.loaded = false;
  }
  let cool = 0;                                                          // (s before asking again after a refused load)
  function want() {
    if (lease || disposed || cool > 0) return;
    lease = trainLease();
    const mine = lease;
    lease.value.then(model => {
      if (disposed || lease !== mine) return;
      if (!model) { lease.release(); lease = null; cool = 5; return; }     // (refused or failed: asked again in 5 s)
      M = model; build();
    });
  }
  function drop() {
    unbuild(); M = null;
    if (lease) { lease.release(); lease = null; }
  }

  // ------------------------------------------------------------ one instance
  function put(m, pose, turn, zOff, sz, doorP, doorN, side, pan, lamp, lit, end, fade, row, clip, wheel, hideV, seed) {
    const i = m.n++, a = m.mat, o = i * 16;
    const yaw = turn ? pose.yaw + Math.PI : pose.yaw, pitch = turn ? pose.pitch : -pose.pitch;
    const ca = Math.cos(yaw), sa = Math.sin(yaw), cb = Math.cos(pitch), sb = Math.sin(pitch);
    // R = Ry(yaw) Rx(pitch'): columns x (ca, 0, -sa), y (sa sb, cb, ca sb), z (sa cb, -sb, ca cb)
    const zx = sa * cb, zy = -sb, zz = ca * cb;
    a[o] = ca; a[o + 1] = 0; a[o + 2] = -sa; a[o + 3] = 0;
    a[o + 4] = sa * sb; a[o + 5] = cb; a[o + 6] = ca * sb; a[o + 7] = 0;
    a[o + 8] = zx * sz; a[o + 9] = zy * sz; a[o + 10] = zz * sz; a[o + 11] = 0;
    const x = pose.x + zx * zOff, y = pose.y + zy * zOff, z = pose.z + zz * zOff;
    a[o + 12] = x; a[o + 13] = y; a[o + 14] = z; a[o + 15] = 1;
    m.iDoor[i * 4] = doorP; m.iDoor[i * 4 + 1] = doorN; m.iDoor[i * 4 + 2] = side + (pan ? 4 : 0); m.iDoor[i * 4 + 3] = lamp;
    m.iLit[i * 4] = lit; m.iLit[i * 4 + 1] = end; m.iLit[i * 4 + 2] = fade; m.iLit[i * 4 + 3] = row;
    m.iRun[i * 3] = wheel; m.iRun[i * 3 + 1] = hideV; m.iRun[i * 3 + 2] = seed;
    if (clip) {
      const dep = clip.depth || 0;   // (src/rail/throat.js: the plane at the throat's back, the car darkening over the depth in front of it)
      m.iClip[i * 4] = clip.nx; m.iClip[i * 4 + 1] = clip.nz; m.iClip[i * 4 + 2] = clip.nx * (clip.px ?? clip.x) + clip.nz * (clip.pz ?? clip.z) + dep; m.iClip[i * 4 + 3] = 1 + dep;   // (the plane through the mouth's face: src/rail/net.js)
      stats.clipped++;
    } else { m.iClip[i * 4] = 0; m.iClip[i * 4 + 1] = 0; m.iClip[i * 4 + 2] = 0; m.iClip[i * 4 + 3] = 0; }
    if (i === 0) { m.bx0 = m.bx1 = x; m.by0 = m.by1 = y; m.bz0 = m.bz1 = z; }
    else { if (x < m.bx0) m.bx0 = x; if (x > m.bx1) m.bx1 = x; if (y < m.by0) m.by0 = y; if (y > m.by1) m.by1 = y; if (z < m.bz0) m.bz0 = z; if (z > m.bz1) m.bz1 = z; }
    return i;
  }
  function finish(m) {
    const im = m.im;
    im.count = m.n; im.visible = m.n > 0;
    if (!m.n) return;
    const dx = m.bx1 - m.bx0, dy = m.by1 - m.by0, dz = m.bz1 - m.bz0;
    im.boundingSphere.center.set((m.bx0 + m.bx1) / 2, (m.by0 + m.by1) / 2, (m.bz0 + m.bz1) / 2);
    im.boundingSphere.radius = Math.sqrt(dx * dx + dy * dy + dz * dz) / 2 + 16;           // (+ half a car, the roof, the pantograph)
    im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, m.n * 16); im.instanceMatrix.needsUpdate = true;
    for (let q = 0; q < ATTRS.length; q++) { const at = m.geo.attributes[ATTRS[q]]; at.clearUpdateRanges(); at.addUpdateRange(0, m.n * ATTR_W[q]); at.needsUpdate = true; }
  }

  // ------------------------------------------------------------ each step
  function update(dt, events, camX, camZ) {
    if (disposed) return;
    step++;
    if (cool > 0) cool -= dt;
    if (events) for (let e = 0; e < events.length; e++) {
      const ev = events[e];
      if (ev.kind === 'retire') { const i = slotOf(ev.trip.id); if (i >= 0) freeSlot(i); }
      else if (ev.kind === 'show') { const i = slotOf(ev.trip.id); if (i >= 0) { if (sFade[i] < 1 && !sDraw[i]) sFade[i] = 1; } else { const j = newSlotShown(ev.trip); void j; } }
    }
    // the drawn trips: posed, and their distance from the camera
    for (let i = 0; i < SLOTS; i++) sDraw[i] = 0;
    let nc = 0;
    const trips = svc.trips;
    for (let t = 0; t < trips.length; t++) {
      const trip = trips[t];
      const mine = trip.id === aboardTrip;
      if ((!trip.drawn && !mine) || !trip.T) continue;
      let i = slotOf(trip.id);
      if (i < 0) i = newSlot(trip);
      if (i < 0) continue;
      sTrip[i] = trip; sDraw[i] = 1;
      if (mine) sFade[i] = 1;                                             // (the train you're on is never part stippled)
      const P = poses[i];
      poseTrain(trip.T, trip.s, cars, P);
      let d = Infinity, onMeri = false;
      const mr = meri.get(trip.T);
      for (let k = 0; k < NC; k++) {
        const p = P[k];
        if (!p.draw && !mine) continue;
        const dd = Math.hypot(p.x - camX, p.z - camZ) - cars[k].len / 2;
        if (dd < d) d = dd;
        if (mr && p.sFront > mr[0] && p.sRear < mr[1]) onMeri = true;
      }
      if (d < 0) d = 0;
      if (mine) d = -1;                                                   // (first of all, whoever else is alongside)
      sDist[i] = d;
      if (d > (onMeri ? MERIVALE : HIDE)) { sNear[i] = 0; continue; }
      // (insertion: nearest first)
      let q = nc++;
      while (q > 0 && candD[q - 1] > d) { cand[q] = cand[q - 1]; candD[q] = candD[q - 1]; q--; }
      cand[q] = i; candD[q] = d;
    }
    // slots whose trip has gone without a retire we saw (a new service, a skipped step): freed
    for (let i = 0; i < SLOTS; i++) if (sId[i] >= 0 && !sDraw[i]) { const tr = sTrip[i]; if (!tr || !tr.live || tr.id !== sId[i] || !tr.drawn) freeSlot(i); }
    stats.trains = nc;
    // the model: held while a train is about (or the warm-up wants it), let go a while after the last one
    if (nc > 0 || warmOn) { idle = 0; want(); }
    else if (lease) { idle += dt; if (idle > IDLE_S) drop(); }
    if (!meshes) { stats.near = stats.far = stats.cab = stats.middle = stats.farCars = stats.draws = 0; return; }
    if (warmOn) return;                                                  // (the warm-up's instances stay until warm(false))
    const lit = night() || 0;
    for (const m of Object.values(meshes)) m.n = 0;
    stats.clipped = 0;
    let nNear = 0, nFar = 0;
    for (let c = 0; c < nc; c++) {
      const i = cand[c], d = candD[c];
      isNear[i] = 0;
      if (nNear < 2 && (d < NEAR || (sNear[i] && d < NEAR + HYST))) { isNear[i] = 1; nNear++; }   // (a train you ride: d -1, so always)
      else if (nFar < CAP.far / NC) nFar++;
      else { sNear[i] = 0; continue; }
      sNear[i] = isNear[i];
      const trip = sTrip[i], P = poses[i];
      sFade[i] = Math.min(1, sFade[i] + dt / FADE_S);
      const fade = sFade[i], doorL = trip.doorSide === 'L', doorR = trip.doorSide === 'R', atStop = trip.atStop >= 0;
      const row = isNear[i] ? signRow(trip.to) : 0, wheel = ((trip.s || 0) / WHEEL_R) % 6.283185, seed = ((trip.id || 0) * 0.137) % 1;
      if (atStop && isNear[i] && trip.dwell) lamps(trip, _lamp); else { _lamp.flash = false; _lamp.ring = false; }
      const lampBits = _lamp.flash ? 1 : 0, liveStop = atStop && isNear[i] && !!trip.dwell;
      for (let k = 0; k < NC; k++) {
        // (the train you ride is whole only underground, where the city isn't drawn: in the city it is cut at a mouth like any other -
        //  2026-11-08, the owner: its cars ahead and behind ran on at street level over the tunnel, through the buildings and the road)
        // (but the cars you're inside, seen from within - first person, your car and the ones past its gangways - are whole: cut at the
        //  mouth plane and darkened in the throat, the car you stood in went dark and ended in a flat plane a few metres from you at every
        //  mouth you passed, facing it - 2026-11-09; tools/test_rail_fleet.mjs)
        const p = P[k], cut = trip.id === insideTrip && ((cutMask >> k) & 1) === 1, whole = trip.id === aboardTrip && (underground() || (trip.id === insideTrip && ((insideMask >> k) & 1) === 1 && !cut));
        if (!p.draw && !whole) continue;
        const clip = whole ? null : p.clip;
        if (!whole && !clip && p.hidden) continue;                         // (wholly in a throat behind the mouth plane)
        const turn = turned[k];
        // doors: L of travel is the model's +x (mask 1) unless the car is turned round
        const moving = liveStop || (atStop && (trip.doors || 0) > 0) || (!trip.dwell && (trip.doors || 0) > 0);
        const side = moving ? (doorL ? (turn ? 2 : 1) : doorR ? (turn ? 1 : 2) : 0) : 0;
        const end = isCab[k] ? (k === 0 ? 1 : -1) : 0;
        if (isNear[i]) {
          // (the door at the model's +z: the car's first door, unless it is turned round)
          const a = atStop && trip.dwell ? leaf(trip, k, 0) : (trip.doors || 0), b = atStop && trip.dwell ? leaf(trip, k, 1) : (trip.doors || 0);
          const hide = cut ? 2 : trip.id === insideTrip && (insideMask >> k) & 1 ? 1 : 0;   // (2: the chase view's car you're in, its roof off over the real inside - src/rail/model.js)
          // (the lamp bits: 1 the warning lamps; then each door's button, 0 off 1 green 2 red: 4s for the door at the model's +z, 16s for the other)
          const ba = liveStop ? buttonOf(trip, k, 0) : 0, bb = liveStop ? buttonOf(trip, k, 1) : 0;
          const bits = lampBits + (turn ? bb : ba) * 4 + (turn ? ba : bb) * 16;
          if (isCab[k]) put(meshes.cab, p, turn, 0, 1, turn ? b : a, turn ? a : b, side, 0, bits, lit, end, fade, row, clip, turn ? -wheel : wheel, hide, seed);
          else put(meshes.middle, p, false, 0, 1, a, b, side, panto[k], bits, lit, 0, fade, row, clip, wheel, hide, seed + k * 0.17);
        } else {
          const A = M.anchors.far;
          if (isCab[k]) put(meshes.far, p, turn, A.cabOffset, A.cabScale, 0, 0, 0, 0, 0, lit, end, fade, 0, clip, 0, 0, 0);
          else put(meshes.far, p, false, 0, 1, 0, 0, 0, 0, 0, lit, 0, fade, 0, clip, 0, 0, 0);
        }
      }
    }
    finish(meshes.cab); finish(meshes.middle); finish(meshes.far);
    stats.near = nNear; stats.far = nFar; stats.cab = meshes.cab.n; stats.middle = meshes.middle.n; stats.farCars = meshes.far.n;
    stats.draws = (meshes.cab.n ? 1 : 0) + (meshes.middle.n ? 1 : 0) + (meshes.far.n ? 1 : 0);
  }
  // a trip shown this step before the fleet first saw it: no fade (it comes out of a portal, clipped)
  function newSlotShown(trip) { const i = newSlot(trip); if (i >= 0) { sShow[i] = step; sFade[i] = 1; } return i; }

  // ------------------------------------------------------------ the warm-up
  function warm(on) {
    warmOn = !!on;
    if (warmOn) want();
    if (!meshes) return;
    for (const m of Object.values(meshes)) {
      m.n = 0;
      if (warmOn) {
        const i = m.n++, a = m.mat;
        a.fill(0, 0, 16); a[0] = a[5] = a[10] = a[15] = 1; a[13] = -500;
        m.iDoor.fill(0, 0, 4); m.iLit[0] = 0; m.iLit[1] = 1; m.iLit[2] = 1; m.iLit[3] = 0; m.iClip.fill(0, 0, 4); m.iRun.fill(0, 0, 3); void i;
        m.bx0 = m.bx1 = 0; m.by0 = m.by1 = -500; m.bz0 = m.bz1 = 0;
      }
      finish(m);
    }
  }

  let undefer = null;
  function dispose() {
    if (disposed) return;
    disposed = true;
    undefer?.forget?.(); undefer = null;
    drop();
    scene?.remove(root);
    for (let i = 0; i < SLOTS; i++) freeSlot(i);
    for (const P of poses) for (const p of P) p.clip = null;
  }
  undefer = scope ? scope.defer(dispose) : null;

  return {
    update, warm, stats, dispose,
    setInside(tripId, mask, cut = 0) { insideTrip = tripId; insideMask = mask; cutMask = cut; },
    setAboard(tripId) { aboardTrip = tripId; },
    /** is car k of this trip one you're inside (drawn whole, as above)? */
    isInside(tripId, k) { return tripId === insideTrip && ((insideMask >> k) & 1) === 1; },
    roots: () => (meshes ? [meshes.cab.im, meshes.middle.im, meshes.far.im] : []),
    /** tests and tools: the meshes / slots */
    debug: () => ({ meshes, root, lease, model: M, inside: [insideTrip, insideMask], slots: () => { let n = 0; for (let i = 0; i < SLOTS; i++) if (sId[i] >= 0) n++; return n; } }),
  };
}
