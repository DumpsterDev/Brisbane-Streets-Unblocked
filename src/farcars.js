// Distant cars, drawn instanced (phones; traffic pass 2026-10-08, tools/perf/results/phone-traffic-2026-10-08.md).
//
// A Sketchfab car (src/assets.js makeRealCar) beyond its far-LOD line (main.js vehicleLOD: ~60-72 m) was 2-3 draws of
// its own: the ~3.5k-triangle far body, the window glass and a ute's fit-out, each with its car's own material (model x
// paint x lamp state). Here every far car of one model is ONE instanced draw: the model's far body and glass merged
// into one geometry (assets.js farCarParts: glass marked per vertex) and drawn with one material per model whose paint
// colour and lamp levels come per instance (the same shader as the near body: assets.js realCarMaterial, so nothing
// changes at the swap - it is the same far body, the same atlas, the same lamps). A ute's fit-out is one more instanced
// draw per (model, fit-out).
//
// What stays a car of its own (drawn as before): anything near (not lodFar), a car with a light bar (police, SERT), a
// dented or burnt car (its own body: vehicle-damage.js sets farBody null), anything hidden, and the procedural / baked
// vehicles.glb models and buses (they have no realCars template). The player's car is always near (main.js).
//
// Per frame (main.js updateVehicleLOD): begin(), visit(mesh) for every vehicle it LODs, end(). A car drawn here has its
// own far parts taken off every layer (o.layers.mask = 0: their .visible stays theirs - vehicle-damage.js and vehicleLOD
// keep using it), put back the frame it is no longer visited or no longer qualifies. Lamp flares, beams and the body
// lamps' state (src/vehicle-lights.js) are untouched: they read the car's group, which stays where it is.
import * as THREE from '../vendor/three/three.module.js';
import { A, farCarParts, farFitoutGeometry, wheelParts, midWheels, makeRealCar } from './assets.js';

const _p = new THREE.Vector3();
// A Scania bus (assets.js makeScania: userData.busNear / busFar, made on phones) is not instanced - there are two or
// three - but swapped here to its far version (3 draws for 16; the outside casts the one shadow) beyond BUS_FAR (m,
// Manhattan from the camera: out / back in) with its doors shut; its own parts go off the layers the same way. The far
// version is the same panels, glass and inside with the doors shut, so it holds from 30 m (the inside's own see-through
// pass - partitions behind the windows - is all that is left out).
export const BUS_FAR = Object.freeze({ out: 30, in: 25 });
// Between MID_WHEELS (m, Manhattan from the camera: out / back in) and the far line a car's four wheels are one draw
// (assets.js midWheels: turned in the shader exactly as the wheel pivots are, so nothing changes at the swap), and
// they cast no shadow there (the body does).
export const MID_WHEELS = Object.freeze({ out: 15, in: 12 });
export function createFarCars({ scene, camera = null, enabled = true }) {
  const groups = new Map();          // geometry -> { im, geo, mat, cap, n, iPaint, iLamp, box }
  let live = new Set(), seen = new Set();
  const st = { cars: 0, draws: 0, groups: 0, buses: 0, midWheels: 0, on: enabled };
  let warmCar = null;
  const keepWarm = [];                // (the warm-up's wheel materials: holding their programs - see warm())
  function group(geo, mat, name) {
    let g = groups.get(geo);
    if (g) return g;
    g = { geo, mat, cap: 0, n: 0, im: null, name, min: new THREE.Vector3(), max: new THREE.Vector3() };
    grow(g, 8);
    groups.set(geo, g); st.groups = groups.size;
    return g;
  }
  function grow(g, cap) {
    const old = g.im;
    const im = new THREE.InstancedMesh(g.geo, g.mat, cap);
    im.name = 'farcars_' + g.name; im.castShadow = false; im.receiveShadow = true; im.count = 0; im.visible = false;
    im.matrixAutoUpdate = false; im.matrixWorldAutoUpdate = false;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // (per instance: paint rgb + the roof-sign level, and the lamp levels front left / right, rear left / right)
    const iPaint = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const iLamp = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    if (old) {
      im.instanceMatrix.array.set(old.instanceMatrix.array);
      iPaint.array.set(g.geo.attributes.iPaint.array); iLamp.array.set(g.geo.attributes.iLamp.array);
      scene.remove(old); old.dispose();
    }
    // (the geometry is the group's own - assets.js makes one per model / fit-out - so its instance attributes are too)
    g.geo.setAttribute('iPaint', iPaint); g.geo.setAttribute('iLamp', iLamp);
    g.im = im; g.cap = cap;
    im.boundingSphere = new THREE.Sphere();
    scene.add(im);
  }
  function put(g, mesh, mat) {
    if (g.n >= g.cap) grow(g, g.cap * 2);
    const i = g.n++, e = mesh.matrixWorld.elements;
    const M = g.im.instanceMatrix.array, o = i * 16;
    for (let k = 0; k < 16; k++) M[o + k] = e[k];   // (a plain loop: TypedArray.set from a JS Array was half this pass's time)
    const P = g.geo.attributes.iPaint.array, L = g.geo.attributes.iLamp.array, u = mat.userData;
    const c = u.uPaint?.value, l = u.uLamp?.value;
    P[i * 4] = c ? c.r : 1; P[i * 4 + 1] = c ? c.g : 1; P[i * 4 + 2] = c ? c.b : 1; P[i * 4 + 3] = u.uLampSign ? u.uLampSign.value : 0.4;
    L[i * 4] = l ? l.x : 0; L[i * 4 + 1] = l ? l.y : 0; L[i * 4 + 2] = l ? l.z : 0; L[i * 4 + 3] = l ? l.w : 0;
    const x = e[12], y = e[13], z = e[14];
    if (i === 0) { g.min.set(x, y, z); g.max.set(x, y, z); }
    else { if (x < g.min.x) g.min.x = x; if (y < g.min.y) g.min.y = y; if (z < g.min.z) g.min.z = z; if (x > g.max.x) g.max.x = x; if (y > g.max.y) g.max.y = y; if (z > g.max.z) g.max.z = z; }
  }
  // a car's own far parts off / back on the layers (not .visible: that stays its owners')
  const hide = o => { if (o && o.layers.mask !== 0) { o.userData.farLayers = o.layers.mask; o.layers.mask = 0; } };
  const show = o => { if (o && o.layers.mask === 0 && o.userData.farLayers !== undefined) { o.layers.mask = o.userData.farLayers; delete o.userData.farLayers; } };
  function restore(mesh) {
    const u = mesh.userData;
    if (u.busFarOn) { u.busFarOn = false; for (const o of u.busNear) show(o); for (const o of u.busFar) o.visible = false; return; }
    midOff(u);
    if (u.farInst) { u.farInst = false; show(u.farMesh); show(u.glassMesh); show(u.fitoutMesh); }
  }
  function midOff(u) {
    if (!u.midOn) return;
    u.midOn = false;
    for (const w of u.wheels) show(w.mesh);
    if (u.midWheels) u.midWheels.visible = false;
  }
  /** an undamaged Sketchfab car with its own body and wheels, shown (a light bar: not here) -> its template, else null */
  function template(mesh) {
    const u = mesh.userData, v = u.vehicle;
    if (v?.kind !== 'cars' || u.beacons || !mesh.visible || !mesh.parent) return null;
    const t = A.realCars?.[v.model];
    if (!t || u.farBody !== t.far) return null;      // (a dented / burnt car has a body of its own)
    for (let o = mesh.parent; o; o = o.parent) { if (!o.visible) return null; if (o.isScene) break; }
    return t;
  }
  // a car between the near and far lines: its wheels as one draw (-> true while they are)
  function mid(mesh) {
    const u = mesh.userData;
    if (!camera || u.lodFar || u.wheels?.length !== 4 || !template(mesh)) return false;
    const d = Math.abs(mesh.position.x - camera.position.x) + Math.abs(mesh.position.z - camera.position.z);
    if (!(u.midOn ? d > MID_WHEELS.in : d > MID_WHEELS.out)) return false;
    const W = midWheels(mesh);
    if (!W) return false;
    if (!u.midOn) { u.midOn = true; for (const w of u.wheels) hide(w.mesh); W.visible = true; }
    const w0 = u.wheels[0], f = u.wheels.find(w => w.front);
    W.userData.uRoll.value = w0.mesh.rotation.x * w0.radius;   // (the distance rolled: each wheel turns it / its radius)
    W.userData.uSteer.value = f ? f.pivot.rotation.y : 0;
    seen.add(mesh);
    return true;
  }
  // a bus: its far version beyond the line (-> true while it is)
  function bus(mesh) {
    const u = mesh.userData;
    if (!camera || !mesh.visible || !mesh.parent) return false;
    const d = Math.abs(mesh.position.x - camera.position.x) + Math.abs(mesh.position.z - camera.position.z), F = u.busFarDist || BUS_FAR;   // (a Metro: its own, further out - src/metro/model.js)
    if (!(u.busFarOn ? d > F.in : d > F.out) || u.doorP > 0) return false;   // (doors opening: its own, animated)
    if (!u.busFarOn) { u.busFarOn = true; for (const o of u.busNear) hide(o); for (const o of u.busFar) o.visible = true; }
    seen.add(mesh);
    return true;
  }
  /** does this vehicle mesh draw here this frame? */
  function qualifies(mesh) {
    const u = mesh.userData;
    if (!u.lodFar || !u.farMesh || !template(mesh)) return null;
    return farCarParts(u.vehicle.model);
  }
  return {
    stats: st,
    get enabled() { return st.on; },
    /** switch it on / off (development: __game.farCars.set(false) - every car back on its own far mesh at once) */
    set(on) { st.on = !!on; if (!on) { for (const m of live) restore(m); live.clear(); for (const g of groups.values()) { g.n = 0; g.im.count = 0; g.im.visible = false; } } },
    begin() { for (const g of groups.values()) g.n = 0; seen.clear(); },
    visit(mesh) {
      if (!st.on || !mesh?.userData) return false;
      const u = mesh.userData;
      if (u.busFar) return bus(mesh);
      if (!u.lodFar) {                                   // (near: its own far parts back now, the wheels maybe one draw)
        if (u.farInst) { u.farInst = false; show(u.farMesh); show(u.glassMesh); show(u.fitoutMesh); }
        if (mid(mesh)) return true;
        midOff(u);
        return false;
      }
      midOff(u);
      const P = qualifies(mesh);
      if (!P) return false;
      const mat = u.farMat || u.farMesh.material;
      mesh.updateMatrix();
      if (mesh.parent.isScene) mesh.matrixWorld.copy(mesh.matrix); else mesh.matrixWorld.multiplyMatrices(mesh.parent.matrixWorld, mesh.matrix);
      put(group(P.geo, P.mat, u.vehicle.model), mesh, mat);
      const fg = u.fitoutMesh && farFitoutGeometry(u.vehicle.model, u.fitout);
      if (fg) put(group(fg, P.mat, u.vehicle.model + '_' + u.fitout), mesh, mat);
      if (!u.farInst) { u.farInst = true; hide(u.farMesh); hide(u.glassMesh); if (fg) hide(u.fitoutMesh); }
      seen.add(mesh);
      return true;
    },
    end() {
      for (const m of live) if (!seen.has(m)) restore(m);
      const t = live; live = seen; seen = t;
      let draws = 0;
      for (const g of groups.values()) {
        const im = g.im, n = g.n;
        im.count = n; im.visible = n > 0;
        if (!n) continue;
        draws++;
        im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, n * 16); im.instanceMatrix.needsUpdate = true;
        for (const k of ['iPaint', 'iLamp']) { const a = g.geo.attributes[k]; a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
        // bounds: every instance's position, plus the model's own radius (frustum culling of the whole draw)
        const r = (g.geo.boundingSphere?.radius || 3) + 0.5;
        im.boundingSphere.center.addVectors(g.min, g.max).multiplyScalar(0.5);
        im.boundingSphere.radius = _p.subVectors(g.max, g.min).length() / 2 + r;
      }
      let b = 0, w = 0; for (const m of live) if (m.userData.busFarOn) b++; else if (m.userData.midOn) w++;
      st.cars = live.size - b - w; st.buses = b; st.midWheels = w; st.draws = draws;
    },
    /** at the loading screen: every model's far parts and merged wheels made now (not in play: an iPhone reads its
     *  vertices back from the GPU for them), and the two programs built - one far instance and one car's merged wheels
     *  shown far below the street for the compile (on), hidden again after (off) */
    warm(on) {
      const names = Object.keys(A.realCars || {}).filter(n => !A.realCars[n].beacons?.length);   // (light-bar cars are never drawn here)
      if (on) for (const n of names) { farCarParts(n); wheelParts(n); }
      // one of each KIND of program: models differ in which maps they have (an emissive glow map, an ORM map), and each
      // set is its own program - warming only the first model's left the others to compile in play (the merged wheels
      // of a taxi: a 700 ms compile right after Play on desktop, tools/perf/play_hitch.mjs, 2026-10-10)
      const sig = m => [m?.type, m?.customProgramCacheKey?.(), ...['map', 'emissiveMap', 'roughnessMap', 'metalnessMap', 'normalMap', 'alphaMap'].map(k => !!m?.[k])].join();
      const farKinds = new Set();
      for (const n of names) {
        const P = farCarParts(n); if (!P) continue;
        const g = group(P.geo, P.mat, n), k = sig(P.mat);
        if (on && !farKinds.has(k)) { farKinds.add(k); g.im.count = 1; g.im.visible = true; g.im.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, -500, 0)); g.im.instanceMatrix.needsUpdate = true; g.im.boundingSphere.set(new THREE.Vector3(0, -500, 0), 10); }
        else { g.im.count = 0; g.im.visible = false; }
      }
      if (on && !warmCar) {
        warmCar = [];
        const wheelKinds = new Set();
        for (const n of Object.keys(A.realCars || {})) {   // (every model: a taxi's or a police car's mid wheels are merged too)
          const t = A.realCars[n];
          if (!wheelParts(n)) continue;
          // (every model, not one per set of maps: the taxi's still compiled in play with a "matching" set - its own
          //  texture settings differ; the programs are shared where they can be, so this costs only the cars' clones)
          if (wheelKinds.has(n)) continue;
          wheelKinds.add(n);
          let c = null;
          try { c = makeRealCar(n, 0xffffff); } catch { c = null; }
          if (!c) continue;
          c.userData.vehicle = { type: 'car', model: n, kind: 'cars', paint: 0xffffff };
          const W = midWheels(c);
          if (W) W.visible = true;
          c.position.set(warmCar.length * 8, -500, 0); scene.add(c);
          warmCar.push(c);
        }
      } else if (!on && warmCar) {
        // (out of the scene, but their wheel materials are NOT disposed: disposing the last material on a program
        //  deletes the program - the warm-up undid itself, and the first car with merged wheels compiled it again in
        //  play, a 600-700 ms task right after Play on desktop. Kept: one small material per model, never drawn)
        for (const c of warmCar) { scene.remove(c); keepWarm.push(...(c.userData.owned || [])); }
        warmCar = null;
      }
    },
  };
}
