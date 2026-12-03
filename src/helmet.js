// The Lime helmet: your choice, nobody else's. (It came with a $518 QPS fine for riding without one; the user asked for
// the fine to go, 2026-10-03, so riding bare-headed costs nothing and no officer pulls you up for it.)
//
//   - Every Lime carries a helmet on its bars, as Brisbane's do. H puts it on: by a Lime before you unlock it, or on the
//     way. Nothing puts it on for you. Park the Lime and it goes back on the bars.
//   - Worn, it sits on your head (a shell fitted to the rig's own head, riding on the head bone, so every animation,
//     the ride pose and a ragdoll carry it). Caps and hats come off under it.
// ctx: { scene, player, pHuman (getter), nearLime() (a Lime within reach, or null), subtitle, toast, sfx }
import * as THREE from '../vendor/three/three.module.js';

const HELMET_GREEN = 0x3fc72f, HELMET_RIM = 0x1c1c1c, HELMET_WHITE = 0xf2f2f2;

/** Is the player on a Lime (not a stolen delivery e-bike)? */
export const onLime = p => !!p.riding && !p.riding.ebike;

// ------------------------------------------------------------------ the helmet shell, fitted to a head
/**
 * A helmet for the head of a skinned body (the rig's rest pose): { geometry in the head bone's space, bone }.
 * The head is every vertex that the head bone moves on its own; the shell covers it from the brow up.
 */
export function fitHelmet(body) {
  const sk = body?.skeleton; if (!sk) return null;
  const hi = sk.bones.findIndex(b => b.name === 'head');
  if (hi < 0) return null;
  const g = body.geometry, P = g.attributes.position, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
  const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hiV = new THREE.Vector3(-Infinity, -Infinity, -Infinity), v = new THREE.Vector3();
  let n = 0;
  for (let i = 0; i < P.count; i++) {
    let w = 0;
    for (let k = 0; k < 4; k++) if (SI.getComponent(i, k) === hi) w += SW.getComponent(i, k);
    if (w < 0.95) continue;
    v.fromBufferAttribute(P, i).applyMatrix4(body.bindMatrix);   // rest pose, the rig's space: +Y up, +Z forward
    lo.min(v); hiV.max(v); n++;
  }
  if (n < 20) return null;
  const c = lo.clone().add(hiV).multiplyScalar(0.5), size = hiV.clone().sub(lo);
  // the shell: a dome 2 cm over the crown, a little wider and deeper than the skull, tipped back like a worn bicycle
  // helmet: its front rim above the brows (the eyes are ~11 cm under the crown), its back down over the back of the head
  const crown = hiV.y, yc = crown - 0.09, rx = size.x / 2 * 1.2 + 0.012, rz = size.z / 2 * 1.08 + 0.012, ry = 0.11, TILT = -0.2;
  const cz = c.z - 0.012;
  const parts = [];
  const add = (geo, color, tilt = true) => {
    if (tilt) geo.rotateX(TILT).translate(c.x, yc, cz);
    const col = new THREE.Color(color), n3 = geo.attributes.position.count, a = new Float32Array(n3 * 3);
    for (let i = 0; i < n3; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    parts.push(geo.index ? geo.toNonIndexed() : geo);
  };
  const EDGE = Math.PI * 0.55, edgeY = Math.cos(EDGE) * ry;   // the shell comes down 9 degrees past its equator
  add(new THREE.SphereGeometry(1, 28, 12, 0, Math.PI * 2, 0, EDGE).scale(rx, ry, rz), HELMET_GREEN);
  // a white stripe over the top, front to back (Lime's helmets are green and white): the +Z and -Z meridians
  for (const mid of [Math.PI / 2, Math.PI * 1.5]) add(new THREE.SphereGeometry(1.012, 6, 10, mid - 0.17, 0.34, 0, Math.PI * 0.5).scale(rx, ry, rz), HELMET_WHITE);
  // the rim round the edge, and a strap down each side, in front of the ear, to under the jaw
  const rim = new THREE.CylinderGeometry(Math.sin(EDGE) * 1.02, Math.sin(EDGE) * 1.02, 0.016, 28, 1, true);
  add(rim.scale(rx, 1, rz).translate(0, edgeY - 0.004, 0), HELMET_RIM);
  for (const s of [-1, 1]) {
    const top = yc + edgeY, bot = crown - 0.2;
    add(new THREE.BoxGeometry(0.008, top - bot, 0.014).translate(c.x + s * (size.x / 2 + 0.004), (top + bot) / 2, c.z + 0.015), HELMET_RIM, false);
  }
  const merged = new THREE.BufferGeometry();
  let total = 0; for (const p of parts) total += p.attributes.position.count;
  for (const k of ['position', 'normal', 'color']) {
    const arr = new Float32Array(total * 3); let o = 0;
    for (const p of parts) { arr.set(p.attributes[k].array, o); o += p.attributes[k].array.length; }
    merged.setAttribute(k, new THREE.BufferAttribute(arr, 3));
  }
  // into the head bone's own space (its inverse bind matrix): parented to the bone, it follows the head
  merged.applyMatrix4(sk.boneInverses[hi]);
  merged.computeBoundingSphere();
  return { geometry: merged, bone: sk.bones[hi], head: { centre: c, size, crown } };
}

// ------------------------------------------------------------------ manager
export function createHelmet(ctx) {
  const { player } = ctx;
  const S = { worn: false, mesh: null, human: null, hinted: false, hidden: [] };
  player.helmet = false;
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.05 });

  // ---- on the head
  function bodyOf(h) {
    const r = h?.glb?.root; if (!r) return null;
    const m = r.getObjectByName('BodyMerged'), f = r.getObjectByName('BodyFMerged');
    return f && f.visible && !(m && m.visible) ? f : (m || f);
  }
  function attach() {
    const h = ctx.pHuman;
    if (!h || S.human === h && S.mesh) return S.mesh;
    detach();
    const fit = fitHelmet(bodyOf(h));
    if (!fit) return null;
    const m = new THREE.Mesh(fit.geometry, mat);
    m.name = 'lime_helmet'; m.castShadow = true; m.frustumCulled = false;
    fit.bone.add(m);
    S.mesh = m; S.human = h;
    return m;
  }
  function detach() {
    if (S.mesh) { S.mesh.parent?.remove(S.mesh); S.mesh.geometry.dispose(); }
    S.mesh = null; S.human = null;
  }
  // caps and hats come off under the helmet (and go back on after)
  function hats(off) {
    if (off) {
      const r = ctx.pHuman?.glb?.root; S.hidden.length = 0;
      r?.traverse(o => { if ((o.name === 'Cap' || o.name === 'cloth_hat') && o.visible) { o.visible = false; S.hidden.push(o); } });
    } else { for (const o of S.hidden) o.visible = true; S.hidden.length = 0; }
  }
  function wear(on) {
    on = !!on;
    if (on === S.worn) return S.worn;
    if (on && !attach()) return false;
    S.worn = on; player.helmet = on;
    if (S.mesh) S.mesh.visible = on;
    hats(on);
    return on;
  }

  /** H: put the Lime's helmet on (riding one, or standing by one), or take it off. Returns what happened. */
  function toggle() {
    if (player.driving) return null;
    if (S.worn) { wear(false); ctx.toast?.(!onLime(player) && ctx.nearLime?.() ? 'Helmet back on the scooter.' : 'Helmet off.', 2); return 'off'; }
    if (!onLime(player) && !ctx.nearLime?.()) { ctx.toast?.('No helmet here: every scooter has one on its bars. H by a scooter.', 2.4); return 'none'; }
    if (!wear(true)) return null;
    ctx.sfx?.click?.();
    ctx.toast?.('Helmet on and fastened.', 1.8);
    return 'on';
  }
  /** a Lime ride just ended: the helmet goes back on its bars */
  function onRideEnd() { if (S.worn) wear(false); S.hinted = false; }
  /** a Lime ride just started: where the helmet is, once (no law, no fine: just the H key) */
  function onRideStart() {
    if (!S.worn && !S.hinted) { S.hinted = true; ctx.subtitle?.('Scooter: "There\'s a helmet on the bars if you want it: press H."', 3, false); }
  }
  function update(dt) {
    if (S.worn && ctx.pHuman && S.human !== ctx.pHuman) { S.worn = false; wear(true); }   // (the player's body was rebuilt)
    if (S.worn && (S.hatT = (S.hatT || 0) - dt) <= 0) { S.hatT = 0.5; const keep = S.hidden.slice(); hats(true); S.hidden.push(...keep.filter(o => !S.hidden.includes(o))); }   // (a new outfit's cap)
  }
  /** HUD line for the Lime panel */
  function hud() { return S.worn ? { text: 'HELMET ON', cls: 'road' } : { text: 'NO HELMET · H', cls: '' }; }

  return { toggle, wear, update, hud, onRideEnd, onRideStart, get worn() { return S.worn; }, get mesh() { return S.mesh; } };
}

// ------------------------------------------------------------------ on another player's head (online)
// The parity fixes (2026-10-29, the playtest audit's finding 5): the helmet was this screen's own - the others drew you
// bare-headed. The room now passes it on (src/sim/fights.js GEAR.helmet); src/multiplayer/online.js asks for it on their
// body here. One fitted shell for each body geometry (the rig's shared geometry: a handful a session, never freed, as
// the rig's own), one shared material: nothing of the person's own to free, so the body still goes to the GPU crowd -
// where the shell comes off (onCrowd) and online.js puts it back when the rig returns.
const _fits = new WeakMap();
let _remoteMat = null;
const rootBody = r => { const m = r.getObjectByName('BodyMerged'), f = r.getObjectByName('BodyFMerged'); return f && f.visible && !(m && m.visible) ? f : (m || f); };
const remoteCrowd = (h, going) => { if (going) wearLimeHelmet(h, false); };
/** the Lime helmet on (or off) another player's body h (its rig must be there: h._glb) -> the mesh, or null
 *  (wearing one: h._limeHelmet, its userData.g the rig it hangs on) */
export function wearLimeHelmet(h, on) {
  const G = h?._glb, root = G?.root;
  if (!on) {
    const m = h?._limeHelmet; if (m) { m.parent?.remove(m); h._limeHelmet = null; }
    if (h?._limeHats) { for (const o of h._limeHats) o.visible = true; h._limeHats = null; }
    if (h && h.onCrowd === remoteCrowd) h.onCrowd = null;
    return null;
  }
  if (!root) return null;
  if (h._limeHelmet) { if (h._limeHelmet.userData.g === G) return h._limeHelmet; wearLimeHelmet(h, false); }   // (a new rig under the same person: hung again)
  const body = rootBody(root);
  if (!body?.skeleton) { h._limeHelmetNo = G; return null; }
  let geo = _fits.get(body.geometry);
  if (geo === undefined) { const fit = fitHelmet(body); geo = fit ? fit.geometry : null; _fits.set(body.geometry, geo); }
  const bone = geo && body.skeleton.bones.find(b => b.name === 'head');
  if (!bone) { h._limeHelmetNo = G; return null; }   // (online.js asks no more for this rig)
  const m = new THREE.Mesh(geo, _remoteMat || (_remoteMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.05 })));
  m.name = 'lime_helmet'; m.castShadow = false; m.frustumCulled = false; m.userData.g = G;
  bone.add(m); h._limeHelmet = m;
  root.traverse(o => { if ((o.name === 'Cap' || o.name === 'cloth_hat') && o.visible) { o.visible = false; (h._limeHats ||= []).push(o); } });   // (caps and hats off under it, as yours)
  if (!h.onCrowd) h.onCrowd = remoteCrowd;
  return m;
}
