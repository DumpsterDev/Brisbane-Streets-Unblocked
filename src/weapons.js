// Street weapons, drawn and wired in (the logic: src/weapons_core.js; the poses: src/weapon_pose.js): the player's own
// thongs / shoes, a cricket bat, a boomerang. GTA-style: pick-ups go into the inventory; hold Tab for the weapon
// wheel (mouse or arrow keys to choose, let go to equip; time slows while it is open). A thrown thong / shoe leaves
// that foot bare on the character (the body shader's uBare, src/clothes.js) until you pick it back up.
//
// Keys (main.js): Tab the wheel; 1 or the left mouse button (while armed: instead of a punch) HELD winds the
// equipped weapon up, let go swings / throws it (a tap: the whole move); 2 drops it. Phones (src/touch.js): a Weapons
// button opens the same wheel (tap a slot); Throw / Swing (held the same way) and Drop show while one is equipped.
// The wheel lists only what you have (unarmed, the thongs on your feet, each weapon picked up), N slots spread
// evenly round the ring (2..8 and more). Every weapon's look, clips, sounds and numbers: WEAPONS in weapons_core.js.
//
// Cost: one shared vertex-coloured material, four tiny merged geometries (a few dozen triangles each), a fixed pool
// of meshes (one held, MAX_PROJ flying, MAX_GROUND lying about: hidden unless you are within TUNE.nearR of one); the
// wheel is DOM, built on first open. Nothing moves or allocates per frame unless a weapon is out, flying or mid-move.
import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';
import { createArsenal, WEAPONS, KINDS, WHEEL, MAX_GROUND, MAX_PROJ, startGhost, stepGhost } from './weapons_core.js';
const MAX_GHOST = 4;   // the other players' weapons in flight drawn at once (online: src/sim/net.js THROW)
import { makeWeaponPose } from './weapon_pose.js';

export { KINDS };
const MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });

function painted(g, hex) {
  const ng = g.index ? g.toNonIndexed() : g; if (ng !== g) g.dispose();
  ng.deleteAttribute('uv');
  const n = ng.attributes.position.count, col = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  ng.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return ng;
}
// frame: the long axis +Y (the handle / heel at y = 0), flat in X-Y, thin in Z; metres
export function buildGeo(kind) {
  const parts = [];
  const add = (g, hex, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => { g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); parts.push(painted(g, hex)); };
  if (kind === 'thong') {
    add(new THREE.BoxGeometry(0.1, 0.27, 0.018), 0x2a6fd6, 0, 0.135, 0);                 // the sole
    add(new THREE.BoxGeometry(0.104, 0.274, 0.006), 0xf2f2ee, 0, 0.135, -0.012);         // its white underside
    add(new THREE.CylinderGeometry(0.006, 0.006, 0.12, 4), 0xffd23a, -0.03, 0.15, 0.02, 0, 0, 0.75);   // the strap: a V
    add(new THREE.CylinderGeometry(0.006, 0.006, 0.12, 4), 0xffd23a, 0.03, 0.15, 0.02, 0, 0, -0.75);
    add(new THREE.CylinderGeometry(0.008, 0.008, 0.03, 4), 0xffd23a, 0, 0.2, 0.012, Math.PI / 2);     // the toe post
  } else if (kind === 'shoe') {   // a plain runner: a pale sole, a white upper rounded off at the toe
    add(new THREE.BoxGeometry(0.1, 0.28, 0.025), 0xdcdcd6, 0, 0.14, 0);
    add(new THREE.BoxGeometry(0.09, 0.2, 0.07), 0xf4f4f4, 0, 0.11, 0.045);
    add(new THREE.CylinderGeometry(0.045, 0.045, 0.06, 6), 0xf4f4f4, 0, 0.22, 0.035, Math.PI / 2);
    add(new THREE.BoxGeometry(0.06, 0.08, 0.01), 0x9a9a9a, 0, 0.13, 0.083);   // the laces
  } else if (kind !== 'boomerang') {   // the bat (and the stand-in for a new weapon without its own def.geo yet)
    add(new THREE.CylinderGeometry(0.016, 0.016, 0.3, 6), 0x1e1e22, 0, 0.15, 0);         // the rubber grip
    add(new THREE.BoxGeometry(0.105, 0.55, 0.04), 0xe8cf98, 0, 0.58, 0);                 // the willow blade
    add(new THREE.BoxGeometry(0.03, 0.5, 0.03), 0xd8bb7c, 0, 0.58, -0.025);              // the spine
  } else {   // boomerang: two flat wings joined at a rounded elbow (held by the end of one), ochre, a pale band on each
    const W = 0.058, T = 0.014, L = 0.3, ang = 1.95;                         // (the elbow ~112 degrees)
    add(new THREE.BoxGeometry(W, L, T), 0xb5662a, 0, L / 2, 0);              // the held wing, along +Y
    add(new THREE.CylinderGeometry(W / 2, W / 2, T, 12), 0xb5662a, 0, L, 0, Math.PI / 2);   // the elbow
    add(new THREE.BoxGeometry(W, L, T), 0xb5662a, Math.sin(ang) * L / 2, L + Math.cos(ang) * L / 2, 0, 0, 0, -ang);   // the other wing
    add(new THREE.CylinderGeometry(W / 2, W / 2, T, 12), 0xb5662a, 0, 0, 0, Math.PI / 2);   // rounded tips
    add(new THREE.CylinderGeometry(W / 2, W / 2, T, 12), 0xb5662a, Math.sin(ang) * L, L + Math.cos(ang) * L, 0, Math.PI / 2);
    add(new THREE.BoxGeometry(W + 0.002, 0.04, T + 0.002), 0xf0e6c8, 0, L * 0.62, 0);
    add(new THREE.BoxGeometry(W + 0.002, 0.04, T + 0.002), 0xf0e6c8, Math.sin(ang) * L * 0.4, L + Math.cos(ang) * L * 0.4, 0, 0, 0, -ang);
  }
  const g = mergeGeometries(parts, false); for (const p of parts) p.dispose();
  g.computeBoundingSphere();
  return g;
}
// a bare foot in the bind pose (metres, +z forward, the sole at y = 0, the ankle at (side * 0.1, 0.085, 0): people.js
// rig), side +1 the left foot, -1 the right; with its thong: a thin flat sole and a Y-strap from between the big and
// second toes round to both sides of the foot. Smoother than the first cut (2026-10-24, the owner: "how my leg looks"):
// ~1.4k triangles a foot, two draws, the player only.
export function buildFoot(side, skin, thong) {
  const parts = [];
  const add = (g, hex, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => { g.scale(sx, sy, sz); g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); parts.push(painted(g, hex)); };
  const cx = 0.098 * side, inn = -side;          // (inn: toward the other foot)
  const lift = thong ? 0.012 : 0;                // (standing on the sole)
  add(new THREE.CylinderGeometry(0.034, 0.037, 0.12, 18), skin, cx, 0.095 + lift, -0.012);                         // the ankle (up into the shin)
  add(new THREE.SphereGeometry(0.036, 16, 10), skin, cx, 0.034 + lift, -0.035, 0, 0, 0, 1, 0.95, 1.15);             // the heel
  add(new THREE.SphereGeometry(0.04, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), skin, cx + inn * 0.004, 0.006 + lift, 0.07, 0, 0, 0, 1.0, 1.05, 2.2);  // the instep, top of the foot
  // the toes: the big toe on the inside, four smaller ones fanning out
  const TOES = [[0.024, 0.0125, 0.042], [0.006, 0.0095, 0.033], [-0.01, 0.009, 0.03], [-0.024, 0.0085, 0.026], [-0.037, 0.008, 0.021]];
  for (const [dx, r, len] of TOES) {
    const x = cx + inn * dx, z0 = 0.152 - Math.abs(dx) * 0.55;
    add(new THREE.CapsuleGeometry(r, len - 2 * r, 4, 10), skin, x, r + lift, z0 + len / 2, Math.PI / 2);
  }
  if (thong) {
    const SOLE = 0x2a6fd6, UNDER = 0xf2f2ee, STRAP = 0x1d3f7a;
    add(new THREE.CylinderGeometry(0.05, 0.047, 0.01, 22), SOLE, cx + inn * 0.004, 0.007, 0.075, 0, 0, 0, 1.12, 1, 2.95);   // the sole: thin and flat, toe to heel
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.003, 22), UNDER, cx + inn * 0.004, 0.0015, 0.075, 0, 0, 0, 1.12, 1, 2.95);
    const post = new THREE.Vector3(cx + inn * 0.016, 0.022, 0.158);           // between the big toe and the second
    for (const sx of [1, -1]) {                                               // the Y: to both sides of the foot
      const end = new THREE.Vector3(cx + inn * 0.004 + sx * 0.046, 0.016 + lift, 0.068), mid = post.clone().lerp(end, 0.5); mid.y = 0.043 + lift;   // (lying on the top of the foot)
      for (const [a, b] of [[post, mid], [mid, end]]) {
        const d = b.clone().sub(a), L = d.length();
        const g = new THREE.CylinderGeometry(0.0055, 0.0055, L, 7);
        g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
        g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
        parts.push(painted(g, STRAP));
      }
    }
    add(new THREE.CylinderGeometry(0.004, 0.004, 0.02, 5), STRAP, post.x, 0.012, post.z);   // the toe post
  }
  const g = mergeGeometries(parts, false); for (const p of parts) p.dispose();
  g.computeBoundingSphere();
  return g;
}
// the grip: how far up the held mesh's long axis the hand closes (from its y = 0 end)

/**
 * ctx: { scene, player, sfx, combat(), eshays(), pHuman(), outfit(), groundY(x, z), walkable(x, z), toast, shake(v),
 *        spawn: {x, z}, stage: the element the wheel goes in, onWheel(open), foodKind() -> the food in the hand | null,
 *        foodName(kind) }
 * -> { update(dt), use(), drop(), wheel: { open, show(on), pick(slot), release(), key(code), move(dx, dy) }, armed,
 *      equipped, held, verb, feet, footwear, A (the logic), dispose() }
 */
export function createWeapons(ctx) {
  const GEO = {};   // one per table entry: def.geo(THREE, mergeGeometries, painted) -> BufferGeometry, or the four built here
  for (const k in WEAPONS) GEO[k] = typeof WEAPONS[k].geo === 'function' ? WEAPONS[k].geo(THREE, mergeGeometries, painted) : buildGeo(k);
  const P = ctx.player;
  const pl = { x: 0, y: 0, z: 0, heading: 0, onFoot: true, hand: null };
  const mk = () => { const m = new THREE.Mesh(GEO.thong || GEO[Object.keys(GEO)[0]], MAT); m.visible = false; m.castShadow = false; m.receiveShadow = false; return m; };
  const held = mk(); held.name = 'weaponHeld';   // (in the right hand bone while one is out: weapon_pose.js attach)
  const flying = []; for (let i = 0; i < MAX_PROJ; i++) { const m = mk(); m.name = 'weaponFly'; ctx.scene.add(m); flying.push(m); }
  const lying = []; for (let i = 0; i < MAX_GROUND; i++) { const m = mk(); m.name = 'weaponGround'; ctx.scene.add(m); lying.push(m); }
  // another player's thrown weapon (online): flown here as their game threw it, no hits (theirs, refereed by the room)
  const ghosts = []; for (let i = 0; i < MAX_GHOST; i++) { const m = mk(); m.name = 'weaponGhost'; ctx.scene.add(m); ghosts.push({ m, on: false, kind: null, x: 0, y: 0, z: 0, ox: 0, oy: 0, oz: 0, fx: 0, fz: 1, vx: 0, vy: 0, vz: 0, t: 0, spin: 0, by: 0 }); }
  let ghostsOn = 0;
  let nearShown = false;

  // the hit: combat.strikeAt - everyone in its target registry (passers-by, crackheads, fighters, police, SERT, eshays,
  // Mick, riders: main.js), their stagger and crime, and their line (src/hit_react.js)
  function strike(x, y, z, r, dx, dz, kind, phase, skip) {
    const c = ctx.combat?.();
    return c?.strikeAt ? c.strikeAt(x, y, z, r, dx, dz, kind, skip) : null;
  }

  // ---- the pose (clips: src/weapon_pose.js) and the held mesh, parented to the right hand bone at the grip frame
  let handKind = null, poseOn = null;
  const poseState = { carry: null, act: null, actKind: null, actClip: null, actSeq: 0, charging: false, actT: 0, speed: 0 };
  const WP = makeWeaponPose();
  pl.hand = WP.hand;
  function wirePose() {   // the held mesh into this body's hand (again after a rebuilt body)
    const h = ctx.pHuman?.();
    if (!h?.glb) return;
    if (handKind && pl.onFoot) { held.geometry = GEO[handKind]; WP.attach(h, held, handKind); } else WP.detach(held);
    gripFor(h, handKind && pl.onFoot ? handKind : null);
    poseOn = h;
  }

  // ---- the player's feet: real bare feet with thongs on them (2026-10-24, the owner: "a thin flat sole with a Y-strap
  // between the big toe and the second, the toes and the top of the foot showing"). The body's own shoe part is not
  // drawn (the cloth shader's uBare 4); each foot is a small mesh on its foot bone, its geometry the bare foot or the
  // foot in its thong (FEET: built once per skin tone, 2 draws).
  const feetMesh = [null, null];
  // the fingers close on what is held (people.js grip, src/fingers.js: near rigs have finger bones)
  function gripFor(h, kind) {
    if (!h?.grip) return;
    if (WEAPONS[kind]?.melee) { h.grip('R', 1, 'bat'); h.grip('L', 1, 'bat'); }
    else if (kind) { h.grip('R', 1, 'hold'); h.grip('L', null); }
    else { h.grip('R', null); h.grip('L', null); }
  }
  let feetSkin = -1, feetGeo = null;
  function feetGeometry(skin) {
    if (feetGeo && feetSkin === skin) return feetGeo;
    if (feetGeo) for (const g of feetGeo.flat()) g.dispose();
    feetSkin = skin;
    feetGeo = [0, 1].map(i => [buildFoot(i ? -1 : 1, skin, false), buildFoot(i ? -1 : 1, skin, true)]);   // [left, right] x [bare, thong]
    return feetGeo;
  }
  function showFeet() {
    const h = ctx.pHuman?.(); if (!h?.glb) return;
    const U = h.glb.cloth?.mat?.userData?.cloth;
    if (U?.uBare) U.uBare.value = 4;
    const sk = h.root.getObjectByName('BodyMerged')?.skeleton;
    const sc = h.glb.cloth?.mat?.userData?.partColors?.value?.[0];   // (the body's own plain skin: the colour the shins are drawn in)
    const G = feetGeometry(sc ? sc.getHex() : (h.look?.skin ?? 0xe0ac86));
    for (let i = 0; i < 2; i++) {
      let m = feetMesh[i];
      const bone = h.root.getObjectByName(i ? 'footR' : 'footL');
      if (!bone || !sk) continue;
      if (!m) { m = feetMesh[i] = new THREE.Mesh(G[i][1], MAT); m.name = 'playerFoot'; m.castShadow = false; m.matrixAutoUpdate = false; }
      if (m.parent !== bone) {   // (in the bone's frame: built in the bind pose, so the bone's inverse bind puts it there)
        bone.add(m); m.matrix.copy(sk.boneInverses[sk.bones.indexOf(bone)]); m.matrixWorldNeedsUpdate = true;
      }
      m.geometry = G[i][A.S.feet[i] ? 1 : 0];
    }
  }
  function onEvent(name, a, b) {
    const sfx = ctx.sfx;
    switch (name) {
      case 'hold': handKind = a; if (a) wirePose(); else { WP.detach(held); gripFor(ctx.pHuman?.(), null); } ctx.onHold?.(a); break;   // (onHold: online, the room is told what is in your hand - src/multiplayer/fights.js)
      case 'equip': ctx.onEquip?.(a); break;
      case 'feet': showFeet(); break;
      case 'nofeet': ctx.toast?.(`No more ${WEAPONS[a]?.plural || 'thongs'} to throw!`, 1.4); break;
      case 'empty': ctx.toast?.(`The ${WEAPONS[a]?.label || a} is still out!`, 1.2); break;
      case 'ground': {
        const m = lying[a.i];
        m.geometry = GEO[a.kind || 'thong'];
        m.position.set(a.x, a.y + (WEAPONS[a.kind]?.lieY ?? 0.012), a.z);   // lying flat, just off the ground
        m.rotation.set(-Math.PI / 2, 0, a.ry || 0);
        m.visible = a.on && nearShown;
        break;
      }
      case 'launch': {
        const m = flying[a.i]; m.geometry = GEO[a.kind]; m.visible = true; m.position.set(a.x, a.y, a.z);
        ctx.onLaunch?.(a.kind, a.x, a.y, a.z, Math.atan2(a.fx, a.fz));   // (online: the others see it fly)
        { const fs = WEAPONS[a.kind]?.flySound; if (fs) sfx?.[fs]?.(a.x, a.z); }
        break;
      }
      case 'turn': { const fs = WEAPONS[a.kind]?.flySound; if (fs) sfx?.[fs]?.(a.x, a.z); break; }
      case 'landed': flying[a.i].visible = false; sfx?.tock?.(a.x, a.z); break;
      case 'caught': flying[a.i].visible = false; sfx?.tock?.(); break;
      case 'swing': case 'throw': wirePose(); break;
      case 'release': sfx?.swing?.(0.35); ctx.pHuman?.()?.grip?.('R', 1, 'open'); break;
      case 'done': gripFor(ctx.pHuman?.(), handKind && pl.onFoot ? handKind : null); break;   // (the fingers close on what is still held, or relax)
      case 'food': if (wheel.open) wheel.refresh(); break;
      case 'hit': {
        // each its own sound (the table: the thong's slap, the shoe's thud, the bat's crack, the boomerang's thunk)
        const W = WEAPONS[a];
        if (W?.hitSound) { if (b) sfx?.[W.hitSound]?.(b.x, b.z); else sfx?.[W.hitSound]?.(); }
        if (W?.melee) { if (W.shake) ctx.shake?.(W.shake); const h = ctx.pHuman?.(); if (h) h.freezeT = W.melee.stop; }
        break;
      }
      case 'miss': sfx?.swing?.(0.9); break;
      case 'picked':
        if (WEAPONS[a]?.kind !== 'footwear') ctx.toast?.(`${WEAPONS[a]?.Label || a} picked up. ${ctx.touch ? 'Weapons button' : 'Hold Tab'} to equip`, 2.4);
        else { sfx?.tock?.(); ctx.toast?.(`${capital(WEAPONS[a].label)} back on`, 1.2); }
        if (wheel.open) wheel.refresh();
        break;
      case 'dropped': sfx?.tock?.(); break;
      case 'offer': showTag(a); break;
    }
  }

  // ---- the pick-up prompt over the item (GTA-style key hint), only while one is offered
  const capital = t => t.charAt(0).toUpperCase() + t.slice(1);
  const offerText = g => (g.foot >= 0 ? `Put ${WEAPONS[g.kind]?.label || 'thong'} back on` : `Pick up ${WEAPONS[g.kind]?.label || g.kind}`);
  let tag = null;
  const _p = new THREE.Vector3();
  function showTag(g) {
    if (!g) { if (tag) tag.style.display = 'none'; return; }
    if (!tag) {
      tag = document.createElement('div'); tag.id = 'wpick';
      tag.innerHTML = '<span class="wp-k">E</span><span class="wp-t"></span>';
      (ctx.stage || document.body).appendChild(tag);
    }
    tag.querySelector('.wp-k').style.display = ctx.touch ? 'none' : '';
    tag.querySelector('.wp-t').textContent = offerText(g);
    tag.style.display = '';
    placeTag();
  }
  function placeTag() {
    const g = A.S.offer, cam = ctx.camera;
    if (!tag || !g || !cam) return;
    _p.set(g.x, g.y + 0.55, g.z).project(cam);
    const host = tag.parentElement, w = host.clientWidth, h = host.clientHeight;
    if (_p.z > 1) { tag.style.visibility = 'hidden'; return; }
    tag.style.visibility = '';
    tag.style.transform = `translate(${((_p.x + 1) / 2 * w).toFixed(0)}px, ${((1 - _p.y) / 2 * h).toFixed(0)}px) translate(-50%, -100%)`;
  }

  const A = createArsenal({ strike, groundY: ctx.groundY, onEvent });

  // a few to find round King George Square (in front of City Hall), on walkable ground
  const sp = ctx.spawn || { x: 0, z: 0 };
  const SPOTS = ctx.spots || [['bat', 5, 4, 0.4], ['boomerang', -4, 5, 0.2], ['boomerang', 3, -6, 1.1], ['bat', -8, -5, 2.0]];
  for (const [k, dx, dz, ry] of SPOTS) {
    let x = sp.x + dx, z = sp.z + dz;
    if (ctx.walkable && !ctx.walkable(x, z)) { x = sp.x + dx * 0.5; z = sp.z + dz * 0.5; if (!ctx.walkable(x, z)) continue; }
    A.addHome(k, x, z, ry);
  }

  // ---- the weapon wheel (DOM, made on first open): the slots you have (A.slots), spread evenly round the ring
  const ICON_NONE = '<path d="M7 11V7.5a1.5 1.5 0 0 1 3 0V11m0-4a1.5 1.5 0 0 1 3 0v4m0-3a1.5 1.5 0 0 1 3 0v3m0-1.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-1a6 6 0 0 1-5.6-3.9L5 13.5a1.6 1.6 0 0 1 2.8-1.4L9 14"/>';
  const ICON_FOOD = '<path d="M5 13h14l-1.5 6h-11z"/><path d="M4 13c0-4 3.5-7 8-7s8 3 8 7"/><path d="M9 9.5v.01M12 8.5v.01M15 9.5v.01"/>';
  const foodName = () => (ctx.foodName?.(A.S.food) || A.S.food || 'Food').replace(/^the /, '');
  const slotName = k => (k === 'none' ? 'Unarmed' : k === 'feet' ? WEAPONS[A.S.footKind].Label : k === 'food' ? capital(foodName()) : WEAPONS[k]?.Label || k);
  const slotIcon = k => (k === 'none' ? ICON_NONE : k === 'feet' ? WEAPONS[A.S.footKind].icon : k === 'food' ? ICON_FOOD : WEAPONS[k]?.icon || ICON_NONE);
  const wheel = {
    open: false, el: null, sel: 'none', aimX: 0, aimY: 0, list: [], btn: {},
    build() {
      const host = ctx.stage || document.body;
      const el = document.createElement('div');
      el.id = 'wwheel'; el.className = 'hidden';
      el.innerHTML = `<div class="ww-ring">${WHEEL.map(k => `<button type="button" class="ww-slot" data-slot="${k}" style="display:none"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${slotIcon(k)}</svg><span class="ww-n"></span><span class="ww-c"></span></button>`).join('')}<div class="ww-mid"></div></div>`;
      host.appendChild(el);
      for (const b of el.querySelectorAll('.ww-slot')) {
        this.btn[b.dataset.slot] = b;
        b.addEventListener('pointerenter', () => wheel.highlight(b.dataset.slot));
        b.addEventListener('click', e => { e.stopPropagation(); wheel.pick(b.dataset.slot); wheel.show(false); });
      }
      el.addEventListener('click', e => { if (e.target === el) wheel.show(false); });   // (a tap off the ring: closes)
      this.el = el;
    },
    /** the slots listed now (what you have), laid out evenly from the top, clockwise */
    refresh() {
      if (!this.el) return;
      const n = A.slots(this.list);
      if (!this.list.includes(this.sel)) this.sel = this.list.includes(A.S.equip) ? A.S.equip : 'none';
      for (const k in this.btn) {
        const b = this.btn[k], i = this.list.indexOf(k);
        if (i < 0) { b.style.display = 'none'; continue; }
        const a = -Math.PI / 2 + (i / n) * Math.PI * 2, r = n === 1 ? 0 : 100;
        b.style.display = '';
        b.style.transform = `translate(${(Math.cos(a) * r).toFixed(1)}%, ${(Math.sin(a) * r).toFixed(1)}%)`;
        b.classList.toggle('on', k === A.S.equip);
        b.classList.toggle('sel', k === this.sel);
        b.querySelector('.ww-n').textContent = slotName(k);
        b.querySelector('.ww-c').textContent = k === 'feet' ? `${A.count(k)} left` : k === 'food' ? 'in hand' : k !== 'none' && !A.S.inv[k] ? 'out' : '';
        if (k === 'feet' || k === 'food') b.querySelector('svg').innerHTML = slotIcon(k);
      }
      this.el.querySelector('.ww-mid').textContent = slotName(this.sel);
    },
    highlight(k) { if (this.sel !== k && this.list.includes(k)) { this.sel = k; this.refresh(); } },
    show(on) {
      if (on === this.open) return;
      if (on && (P.driving || P.riding || P.hp <= 0)) return;
      if (on && !this.el) this.build();
      this.open = on;
      if (on) { this.sel = A.S.equip; this.aimX = this.aimY = 0; this.refresh(); }
      this.el?.classList.toggle('hidden', !on);
      ctx.onWheel?.(on);
    },
    /** equip the highlighted slot (one you don't have is refused) */
    pick(k = this.sel) {
      if (!A.listed(k)) { ctx.sfx?.tock?.(); return false; }
      return A.equip(k);
    },
    /** let go of Tab: equip and close */
    release() { if (this.open) { this.pick(); this.show(false); } },
    /** the mouse while open (pointer-locked movement): the direction picks the nearest slot */
    move(dx, dy) {
      this.aimX = Math.max(-80, Math.min(80, this.aimX + dx)); this.aimY = Math.max(-80, Math.min(80, this.aimY + dy));
      if (Math.hypot(this.aimX, this.aimY) < 25) return;
      const n = this.list.length; if (n < 2) return;
      const i = Math.round((Math.atan2(this.aimY, this.aimX) + Math.PI / 2) / (Math.PI * 2 / n));   // top 0, then clockwise
      this.highlight(this.list[((i % n) + n) % n]);
    },
    /** the arrows: right / down the next slot round, left / up the one before */
    key(code) {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[code];
      if (d === undefined) return false;
      const n = this.list.length; if (!n) return true;
      const i = this.list.indexOf(this.sel);
      this.highlight(this.list[(((i < 0 ? 0 : i) + d) % n + n) % n]); return true;
    },
  };

  // the outfit's footwear (src/clothes.js look.thongs): a change of outfit puts a fresh pair on
  let outfitSeen = null, feetOn = null;
  function checkOutfit() {
    const o = ctx.outfit?.();
    if (o === outfitSeen) return;
    outfitSeen = o;
    A.setFootwear('thong');   // (the player always wears thongs: src/clothes.js playerLook)
  }
  /** another player's weapon left their hand (online): fly it here. -> true when drawn */
  function ghost(kind, x, y, z, heading, by = 0) {
    if (!GEO[kind]) return false;
    let g = null; for (const q of ghosts) if (!q.on) { g = q; break; }
    if (!g) { g = ghosts[0]; for (const q of ghosts) if (q.t > g.t) g = q; ghostsOn--; }   // (all out: the oldest goes)
    if (!startGhost(g, kind, x, y, z, heading)) return false;
    g.by = by; g.m.geometry = GEO[kind]; g.m.visible = true; g.m.position.set(x, y, z); ghostsOn++;
    { const fs = WEAPONS[kind]?.flySound; if (fs) ctx.sfx?.[fs]?.(x, z); }
    return true;
  }
  function stepGhosts(dt) {
    for (const g of ghosts) {
      if (!g.on) continue;
      if (!stepGhost(g, dt, ctx.groundY)) { g.m.visible = false; ghostsOn--; ctx.sfx?.tock?.(g.x, g.z); continue; }
      g.m.position.set(g.x, g.y, g.z);
      if (WEAPONS[g.kind]?.kind === 'returning') g.m.rotation.set(-Math.PI / 2, 0, g.spin); else g.m.rotation.set(g.spin, Math.atan2(g.vx, g.vz), 0);
    }
  }
  function update(dt) {
    if (ghostsOn > 0) stepGhosts(dt);
    checkOutfit();
    const fk = ctx.foodKind?.() || null;   // (something to eat in the hand: the wheel is just that, src/wildlife/food.js)
    if (fk !== A.S.food) A.setFood(fk);
    const h = ctx.pHuman?.();
    if (h !== feetOn && h?.glb) { feetOn = h; showFeet(); if (handKind || A.S.act) wirePose(); }   // (a rebuilt body)
    pl.x = P.x; pl.z = P.z; pl.y = Number.isFinite(P.y) ? P.y : (ctx.groundY ? ctx.groundY(P.x, P.z) : 0); pl.heading = P.heading;
    pl.onFoot = !P.driving && !P.riding && !(P.hp <= 0) && !(P.down > 0);
    A.update(dt, pl);
    if (A.S.offer) placeTag();
    if (A.S.near !== nearShown) { nearShown = A.S.near; for (let i = 0; i < MAX_GROUND; i++) lying[i].visible = nearShown && A.ground[i].on; }
    if (!A.busy()) {
      if (poseOn) {   // the carry clip lets go (weapon_pose.js), plays out, then nothing runs
        poseState.carry = null; poseState.act = null; poseState.charging = false;
        if (!WP.step(poseOn, dt, poseState)) poseOn = null;
      }
      return;
    }
    if (h && h !== poseOn) wirePose();
    poseState.carry = pl.onFoot ? handKind : null; poseState.act = pl.onFoot ? A.S.act : null; poseState.actKind = A.S.actKind; poseState.actClip = A.S.actClip; poseState.actSeq = A.S.actSeq;
    poseState.charging = A.S.charging; poseState.actT = A.S.actT; poseState.speed = P.speed || 0;
    if (h) WP.step(h, dt, poseState);
    if (!pl.onFoot) held.visible = false; else if (handKind && !held.visible && h?.glb) wirePose();
    if (A.S.flying > 0) for (let i = 0; i < MAX_PROJ; i++) {
      const p = A.proj[i]; if (!p.on) continue;
      const m = flying[i];
      m.position.set(p.x, p.y, p.z);
      if (WEAPONS[p.kind]?.kind === 'returning') m.rotation.set(-Math.PI / 2, 0, p.spin);   // spinning flat
      else m.rotation.set(p.spin, Math.atan2(p.vx, p.vz), 0);              // tumbling end over end
    }
  }
  const canUse = () => !P.driving && !P.riding && !(P.down > 0) && !(P.hp <= 0) && !wheel.open;
  /** the use button down: the move starts and holds at its wind-up; release() lets it go (a tap: both at once) */
  function use() { if (!canUse()) return false; return A.use(); }
  function release() { return A.release(); }
  function drop() { if (!canUse()) return false; pl.x = P.x; pl.z = P.z; pl.heading = P.heading; return A.drop(pl); }
  /** E: take the offered item (the nearest in reach) -> its kind, or null */
  function pickUp() { if (P.driving || P.riding || !A.S.offer) return null; pl.x = P.x; pl.z = P.z; return A.pickUp(pl); }
  // ---- another player's weapon in their hand (online: the room says which - src/multiplayer/fights.js heldBy; the
  // review, 2026-10-28: nobody could see the bat coming). A pooled mesh on their right hand bone, never a new geometry;
  // checked again now and then (a body the crowd draws has no bones: nothing then; a rig rebuilt: put back on it)
  const others = new Map(), otherPool = [];
  function showHeld(h, kind, onFoot = true) {
    if (!h) return;
    const want = kind && onFoot && GEO[kind] ? kind : null;
    let e = others.get(h);
    if (!want) { if (e) { if (e.m.parent) e.m.parent.remove(e.m); e.m.visible = false; otherPool.push(e.m); others.delete(h); } return; }
    if (!e) { if (others.size >= 24) return; e = { m: otherPool.pop() || mk(), kind: null, wp: makeWeaponPose(), checkN: 0 }; e.m.name = 'weaponOther'; others.set(h, e); }
    if (e.kind === want && --e.checkN > 0) return;   // (the same weapon: looked at again every 20 calls only)
    e.checkN = 20;
    let o = e.m.parent; while (o && o !== h.root) o = o.parent;   // (still on this body's current rig?)
    if (e.kind === want && o === h.root && e.m.visible) return;
    if (h.disposed || h.crowd || !h.root.getObjectByName('handR')) { if (e.m.parent) e.m.parent.remove(e.m); e.m.visible = false; e.kind = want; return; }
    e.wp = makeWeaponPose();   // (a fresh bone lookup: the rig may be a new one)
    e.m.geometry = GEO[want]; e.kind = want;
    if (!e.wp.attach(h, e.m, want)) e.m.visible = false;
  }
  function dispose() {
    for (const [h, e] of others) { if (e.m.parent) e.m.parent.remove(e.m); others.delete(h); }
    if (poseOn && poseOn.weaponPose === WP.pose) poseOn.weaponPose = null;
    WP.detach(held);
    for (const m of flying) ctx.scene.remove(m);
    for (const m of lying) ctx.scene.remove(m);
    for (const g of ghosts) ctx.scene.remove(g.m);
    for (const k in GEO) GEO[k].dispose();
    for (const m of feetMesh) m?.parent?.remove(m);
    if (feetGeo) for (const g of feetGeo.flat()) g.dispose();
    wheel.el?.remove(); tag?.remove();
  }
  return { update, use, release, drop, pickUp, dispose, A, wheel, ghost, showHeld,
    /** (tests) the other players' weapons shown in their hands now */
    shownHeld: () => [...others.values()].filter(e => e.m.visible && e.m.parent).map(e => e.kind),
    /** (tests) the other players' weapons flying here now */
    ghosts: () => ghosts.filter(g => g.on).map(g => ({ kind: g.kind, by: g.by, x: +g.x.toFixed(2), y: +g.y.toFixed(2), z: +g.z.toFixed(2), t: +g.t.toFixed(2) })),
    /** the item E would take now (null: none) and how far it is; its prompt line */
    get offer() { return A.S.offer; }, get offerD() { return A.S.offerD; },
    prompt() { const g = A.S.offer; return g ? 'E — ' + offerText(g).replace(/^P/, 'p') : ''; },
    /** a weapon is equipped (and you have it): the left click uses it instead of a punch */
    get armed() { const e = A.S.equip; return e !== 'none' && A.listed(e); },
    get equipped() { return A.S.equip; }, get held() { return handKind; },
    get verb() { const e = A.S.equip; return e === 'none' || e === 'food' ? '' : e === 'feet' ? 'Throw' : WEAPONS[e]?.verb || 'Use'; },
    get feet() { return A.S.feet; }, get footwear() { return A.S.footKind; } };
}
