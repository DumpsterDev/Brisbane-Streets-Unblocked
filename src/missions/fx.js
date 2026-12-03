// Three.js side of the missions: procedural props, markers and effects. Every spawn returns a handle
// { obj, set(params), remove(), ...extras } and everything a handle created is disposed on remove().
// Shared geometries/materials are cached; particles and rain are preallocated typed arrays (no per-frame allocation).
// If assets/missions/mission_props.glb exists (tools/make_mission_props.py), its named nodes replace the procedural
// fallback meshes for the hero props (see GLB_NAMES).
import * as THREE from '../../vendor/three/three.module.js';
import { iconCanvas } from './icons.js';
import { fxLight } from '../fxlights.js';
import { Flock, packHead } from '../wildlife/rig.js';
import { TOUCH, LITE } from '../device.js';   // (the missions' bin chickens are the wildlife's own instanced ibis)

const TAU = Math.PI * 2;
const GLB_NAMES = ['schooner', 'bar_table', 'posts_league', 'posts_afl', 'ball_league', 'ball_afl', 'magpie', 'helmet', 'ibis',
  'wheelie_bin', 'council_van', 'pie_cart', 'pie_floater', 'esky', 'picnic_rug', 'trampoline', 'gnome', 'bin_lid', 'lagerphone', 'bucket', 'jacaranda', 'gum_tree'];

export function createFx(ctx, audio) {
  const scene = ctx.scene, camera = ctx.camera, W = ctx.W;
  const player = ctx.player;
  const canvasEl = () => ctx.canvas || document.getElementById('c');
  const gy = (x, z) => (W && W.groundY ? W.groundY(x, z) : 0.12);
  const updaters = new Set();
  let clock = 0, pins = 0;
  // the fireworks' flash light: in the scene from the start (dark), so the lit shaders are compiled for it at load;
  // adding a light mid-game makes three.js rebuild every lit shader in view (a multi-second freeze)
  const fwLight = new THREE.PointLight(0xffffff, 0, 500, 1.2); scene.add(fwLight);
  fxLight(fwLight);                     // (counted only while one of the effect lights is lit: src/fxlights.js)

  // ---------------------------------------------------------------- shared resources
  const MC = new Map();
  function mat(color, o = {}) {
    const key = `${color}|${o.e || 0}|${o.t || 1}|${o.r ?? 0.7}|${o.m || 0}|${o.side || 0}|${o.basic ? 1 : 0}`;
    let m = MC.get(key);
    if (!m) {
      m = o.basic ? new THREE.MeshBasicMaterial({ color }) : new THREE.MeshStandardMaterial({ color, roughness: o.r ?? 0.7, metalness: o.m || 0 });
      if (o.e) { m.emissive = new THREE.Color(o.e); m.emissiveIntensity = o.ei ?? 1; }
      if (o.t !== undefined && o.t < 1) { m.transparent = true; m.opacity = o.t; m.depthWrite = false; }
      if (o.side) { m.side = THREE.DoubleSide; m.forceSinglePass = true; }
      MC.set(key, m);
    }
    return m;
  }
  const G = {
    box: new THREE.BoxGeometry(1, 1, 1),
    sph: new THREE.SphereGeometry(0.5, 16, 12),
    sphLo: new THREE.SphereGeometry(0.5, 8, 6),
    cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
    cylLo: new THREE.CylinderGeometry(0.5, 0.5, 1, 8),
    cone: new THREE.ConeGeometry(0.5, 1, 16),
    disc: new THREE.CircleGeometry(0.5, 32).rotateX(-Math.PI / 2),
    ring: new THREE.RingGeometry(0.86, 1, 48).rotateX(-Math.PI / 2),
    ico: new THREE.IcosahedronGeometry(0.5, 1),
    plane: new THREE.PlaneGeometry(1, 1),
  };
  function part(parent, geo, color, sx, sy, sz, x = 0, y = 0, z = 0, o = {}) {
    const m = new THREE.Mesh(geo, typeof color === 'object' && color.isMaterial ? color : mat(color, o));
    m.scale.set(sx, sy, sz); m.position.set(x, y, z);
    if (o.rx) m.rotation.x = o.rx; if (o.ry) m.rotation.y = o.ry; if (o.rz) m.rotation.z = o.rz;
    m.castShadow = o.shadow !== false; m.receiveShadow = false;
    parent.add(m);
    return m;
  }
  function canvasTex(w, h, draw) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
  }
  const dotTex = canvasTex(64, 64, (g, w) => {
    const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.8)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, w);
  });
  const beamTex = canvasTex(4, 128, (g, w, h) => {
    const gr = g.createLinearGradient(0, h, 0, 0);
    gr.addColorStop(0, 'rgba(255,255,255,0.95)'); gr.addColorStop(0.15, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  });

  // ---------------------------------------------------------------- optional GLB hero props
  const glb = {};
  (async () => {
    try {
      const { gltfLoader } = await import('../gltf.js');
      const res = await fetch('assets/missions/mission_props.glb', { method: 'HEAD' });
      if (!res.ok) return;
      gltfLoader().load('assets/missions/mission_props.glb', g => {
        for (const n of g.scene.children) if (GLB_NAMES.includes(n.name)) { n.traverse(o => { if (o.isMesh) { o.castShadow = true; } }); glb[n.name] = n; }
      }, undefined, () => {});
    } catch { /* optional */ }
  })();
  /** A clone of the GLB node `name`, or null (use the procedural fallback). */
  function fromGlb(name) { const n = glb[name]; return n ? n.clone(true) : null; }

  // ---------------------------------------------------------------- handles
  function handle(obj, o = {}) {
    if (obj && o.add !== false) (o.parent || scene).add(obj);
    const own = o.own || [];                 // per-instance disposables
    const h = {
      obj,
      set(p) { if (o.set) o.set(p); else if (obj) placeObj(obj, p); return h; },
      remove() {
        if (h.dead) return; h.dead = true;
        if (o.update) updaters.delete(o.update);
        if (o.onRemove) o.onRemove();
        if (obj && obj.parent) obj.parent.remove(obj);
        for (const d of own) d.dispose && d.dispose();
      },
    };
    if (o.update) updaters.add(o.update);
    if (o.extra) Object.assign(h, o.extra);
    return h;
  }
  function placeObj(obj, p) {
    if (p.x !== undefined) obj.position.x = p.x;
    if (p.z !== undefined) obj.position.z = p.z;
    if (p.y !== undefined) obj.position.y = p.y; else if (p.x !== undefined) obj.position.y = gy(obj.position.x, obj.position.z);
    if (p.heading !== undefined) obj.rotation.y = p.heading;
    if (p.visible !== undefined) obj.visible = p.visible;
  }
  const dummy = () => ({ obj: null, set() { return this; }, remove() {}, shell() {}, waterfall() {}, strike() {}, toss() {}, flash() {} });

  // ---------------------------------------------------------------- text sprites
  function textSprite(text, color = '#ffffff', { size = 0.42, bg = 'rgba(0,0,0,0.55)', font = 'bold 34px "Segoe UI", Arial', depthTest = false } = {}) {
    const c = document.createElement('canvas');
    const g = c.getContext('2d'); g.font = font;
    const w = Math.ceil(g.measureText(text).width) + 28; c.width = w; c.height = 52;
    g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = bg; g.beginPath(); g.roundRect(0, 0, w, 52, 14); g.fill();
    g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,0.6)'; g.strokeText(text, w / 2, 27);
    g.fillStyle = color; g.fillText(text, w / 2, 27);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.SpriteMaterial({ map: t, transparent: true, depthTest, depthWrite: false, fog: false });
    const s = new THREE.Sprite(m); s.scale.set(size * w / 52, size, 1); s.renderOrder = 20;
    return { s, own: [t, m] };
  }

  // ================================================================= builders
  const B = {};

  // --- control: pin the player in place (minigames), optionally swinging the camera to face `heading`
  B.pin = p => {
    const st = { x: p.x, z: p.z, heading: p.heading ?? player.heading, t: 0 };
    pins++;
    return handle(null, {
      onRemove() { pins--; },
      set(q) { Object.assign(st, q); },
      update(dt) {
        st.t += dt;
        player.x = st.x; player.z = st.z; player.vx = 0; player.vz = 0; player.speed = 0; player.heading = st.heading;
        const pm = ctx.playerMesh && ctx.playerMesh();
        if (pm) { pm.position.x = st.x; pm.position.z = st.z; pm.rotation.y = st.heading; }
        if (p.cam && ctx.cam && (!p.free || st.t < 0.8)) {
          let dh = st.heading - ctx.cam.yaw; while (dh > Math.PI) dh -= TAU; while (dh < -Math.PI) dh += TAU;
          ctx.cam.yaw += dh * Math.min(1, dt * 4);
        }
      },
    });
  };

  // --- control: drunk camera sway + blur
  B.drunk = p => {
    const st = { level: p.level || 0, t: 0, base: camera.fov };
    const el = canvasEl();
    return handle(null, {
      set(q) { if (q.level !== undefined) st.level = q.level; },
      update(dt) {
        st.t += dt;
        const L = st.level;
        if (L <= 0.001) return;
        camera.rotation.z += Math.sin(st.t * 0.9) * 0.07 * L + Math.sin(st.t * 2.3) * 0.015 * L;
        camera.position.x += Math.sin(st.t * 0.6) * 0.35 * L; camera.position.y += Math.sin(st.t * 1.1) * 0.12 * L;
        camera.fov = st.base + Math.sin(st.t * 0.7) * 4 * L; camera.updateProjectionMatrix();
        if (el) el.style.filter = `blur(${(L * 1.5 * (0.7 + 0.3 * Math.sin(st.t * 1.3))).toFixed(2)}px) saturate(${(1 + L * 0.5).toFixed(2)})`;
      },
      onRemove() { camera.fov = st.base; camera.updateProjectionMatrix(); if (el) el.style.filter = ''; },
    });
  };

  // --- floating text label (optionally following an NPC)
  B.label = p => {
    const { s, own } = textSprite(p.text, p.color || '#fff');
    s.position.set(p.x || 0, (p.y || 2.2), p.z || 0);
    const st = { x: p.x, y: p.y ?? 2.2, z: p.z, visible: true };
    return handle(s, {
      own,
      set(q) { Object.assign(st, q); if (!p.follow) s.position.set(st.x, st.y, st.z); },
      update() {
        const f = p.follow;
        if (f) { s.position.set(f.x, gy(f.x, f.z) + (p.y || 2.2), f.z); st.visible = f.visible !== false && !f.dead; }
        const d = Math.hypot(s.position.x - player.x, s.position.z - player.z);
        s.visible = st.visible && d < 60;
      },
    });
  };

  // --- a high bar table with two schooners whose beer levels drop as they're skolled
  function schooner(x, color = 0xf2a81d) {
    const g = new THREE.Group();
    const pts = [[0.034, 0], [0.036, 0.004], [0.043, 0.17], [0.045, 0.176]].map(([r, y]) => new THREE.Vector2(r, y));
    const glass = new THREE.Mesh(new THREE.LatheGeometry(pts, 18), mat(0xdfeef2, { t: 0.28, r: 0.05, side: 1 }));
    const beer = part(g, G.cyl, color, 0.074, 1, 0.074, 0, 0, 0, { e: 0x5a3200, ei: 0.25, r: 0.2 });
    const froth = part(g, G.cyl, 0xfff6de, 0.082, 0.02, 0.082, 0, 0.17, 0);
    g.add(glass); g.position.set(x, 1.1, 0.06); g.scale.setScalar(1.5);
    return { g, beer, froth, own: [glass.geometry] };
  }
  B.bartable = p => {
    const g = new THREE.Group();
    part(g, G.cyl, 0x2b2b2b, 0.07, 1.05, 0.07, 0, 0.525, 0, { m: 0.6, r: 0.4 });
    part(g, G.cyl, 0x2b2b2b, 0.5, 0.04, 0.5, 0, 0.02, 0, { m: 0.6, r: 0.4 });
    part(g, G.cyl, 0x6b4226, 0.95, 0.05, 0.95, 0, 1.075, 0, { r: 0.5 });
    for (const x of [-0.24, 0.24]) part(g, G.box, 0x7a1f3d, 0.1, 0.004, 0.1, x, 1.102, 0.06);  // beer mats
    const A = schooner(-0.22), Bs = schooner(0.22);
    g.add(A.g, Bs.g);
    placeObj(g, p);
    const lvl = (s, v) => { const h = 0.165 * Math.max(0.001, v); s.beer.scale.y = h; s.beer.position.y = h / 2; s.froth.position.y = h + 0.004; s.froth.visible = v > 0.02; };
    lvl(A, 1); lvl(Bs, 1);
    return handle(g, { own: [...A.own, ...Bs.own], set(q) { if (q.a !== undefined) lvl(A, q.a); if (q.b !== undefined) lvl(Bs, q.b); } });
  };

  // --- goal posts. Rugby league: H posts. Aussie Rules: 2 tall goal posts + 2 behind posts, goal square lines.
  B.goalposts = p => {
    const g = new THREE.Group(), pad = p.color ?? 0x7a1f3d;
    const post = (x, h, r, padc) => { part(g, G.cyl, 0xf4f4f4, r * 2, h, r * 2, x, h / 2, 0, { r: 0.4 }); part(g, G.cyl, padc, 0.46, 1.9, 0.46, x, 0.95, 0, { r: 0.8 }); };
    if (p.type === 'afl') {
      for (const s of [-1, 1]) { post(s * 3.2, 10, 0.1, pad === 0xffffff ? 0xa3195b : pad); post(s * 9.6, 6.5, 0.08, 0x1b3a6b); }
      part(g, G.box, 0xffffff, 19.2, 0.01, 0.12, 0, 0.14, 0, { shadow: false });                      // goal line
      for (const s of [-1, 1]) part(g, G.box, 0xffffff, 0.12, 0.01, 9, s * 3.2, 0.14, 4.5, { shadow: false });   // goal square sides
      part(g, G.box, 0xffffff, 6.4, 0.01, 0.12, 0, 0.14, 9, { shadow: false });
    } else {
      for (const s of [-1, 1]) post(s * 2.75, 11, 0.08, pad);
      part(g, G.cyl, 0xf4f4f4, 0.16, 5.5, 0.16, 0, 3, 0, { rz: Math.PI / 2 });                        // crossbar
      part(g, G.box, 0xffffff, 40, 0.01, 0.14, 0, 0.14, 0, { shadow: false });                         // try line
    }
    g.position.set(p.x, gy(p.x, p.z) - 0.02, p.z);
    g.rotation.y = Math.atan2(-(p.lz ?? 0), p.lx ?? 1);
    return handle(g, { set() {} });
  };

  // --- footy (league: tan with white stripes; AFL: red). rx spins it end over end.
  B.ball = p => {
    const g = new THREE.Group(), inner = new THREE.Group(); g.add(inner);
    const afl = p.type === 'afl';
    part(inner, G.sph, afl ? 0xb3141c : 0xc8894a, 0.19, 0.19, 0.29, 0, 0, 0, { r: 0.55 });
    part(inner, G.cyl, 0xffffff, 0.195, 0.02, 0.195, 0, 0, 0.07, { rx: Math.PI / 2 });
    if (!afl) part(inner, G.cyl, 0xffffff, 0.195, 0.02, 0.195, 0, 0, -0.07, { rx: Math.PI / 2 });
    const tee = part(g, G.cone, 0xff7a1a, 0.12, 0.16, 0.12, 0, -0.2, 0);
    let lx = 0, lz = 0;
    return handle(g, {
      set(q) {
        if (q.x !== undefined) {
          const dx = q.x - lx, dz = q.z - lz;
          if (dx * dx + dz * dz > 1e-4) g.rotation.y = Math.atan2(dx, dz);
          lx = q.x; lz = q.z; g.position.set(q.x, q.y ?? 0.3, q.z);
        }
        if (q.rx !== undefined) inner.rotation.x = q.tee ? Math.PI / 2 * 0.9 : q.rx;
        if (q.tee !== undefined) { tee.visible = q.tee; if (q.tee) inner.rotation.x = 1.4; }
        if (q.visible !== undefined) g.visible = q.visible;
      },
    });
  };

  // --- landing shadow for high balls
  B.shadow = p => {
    const g = new THREE.Group();
    const d = part(g, G.disc, 0x000000, 2, 1, 2, 0, 0.03, 0, { t: 0.35, basic: true, shadow: false });
    const r = part(g, G.ring, 0xffd24a, 1, 1, 1, 0, 0.04, 0, { t: 0.85, basic: true, shadow: false });
    placeObj(g, p);
    return handle(g, {
      set(q) {
        placeObj(g, q);
        if (q.r !== undefined) { d.scale.set(q.r * 2, 1, q.r * 2); r.scale.set(q.r, 1, q.r); }
        if (q.alpha !== undefined) d.material = mat(0x000000, { t: 0.1 + 0.4 * q.alpha, basic: true });
      },
      update() { r.rotation.y += 0.02; },
    });
  };

  // --- things carried by the player (jersey, pie floater with steam)
  B.carry = p => {
    const g = new THREE.Group();
    let steam = [];
    if (p.kind === 'jersey') {
      part(g, G.box, 0x7a1f3d, 0.34, 0.08, 0.26, 0, 0, 0);
      part(g, G.box, 0xf2c418, 0.345, 0.02, 0.05, 0, 0.03, 0.06);
    } else {
      const tub = fromGlb('pie_floater');
      if (tub) g.add(tub);
      else {
        part(g, G.cyl, 0xf2f2f2, 0.2, 0.09, 0.2, 0, 0, 0);
        part(g, G.cyl, 0x6aa84f, 0.18, 0.01, 0.18, 0, 0.045, 0);                          // mushy peas
        part(g, G.cyl, 0xd9953f, 0.14, 0.04, 0.14, 0, 0.065, 0);                          // the pie, upside down
      }
      const sm = new THREE.SpriteMaterial({ map: dotTex, color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false });
      for (let k = 0; k < 3; k++) { const s = new THREE.Sprite(sm); s.scale.setScalar(0.12); g.add(s); steam.push({ s, o: k / 3 }); }
      g.userData.sm = sm;
    }
    const pm = ctx.playerMesh && ctx.playerMesh();
    g.position.set(0.28, 1.0, 0.18);
    let st = { steam: 1, visible: true };
    const h = handle(g, {
      parent: pm || scene,
      own: g.userData.sm ? [g.userData.sm] : [],
      set(q) { Object.assign(st, q); g.visible = st.visible && !player.driving; },
      update(dt) {
        if (!pm) {            // no player mesh to hang it on: follow the player (right hand side, a little forward)
          const hd = player.heading || 0, fx = Math.sin(hd), fz = Math.cos(hd);
          g.position.set(player.x - fz * 0.28 + fx * 0.18, (player.y || 0) + 1.0, player.z + fx * 0.28 + fz * 0.18); g.rotation.y = hd;
        }
        for (const s of steam) { s.o = (s.o + dt * 0.6) % 1; s.s.position.set(Math.sin(s.o * 9) * 0.03, 0.1 + s.o * 0.35, 0); s.s.material.opacity = 0.5 * st.steam * (1 - s.o); s.s.scale.setScalar(0.08 + s.o * 0.12); }
      },
    });
    return h;
  };

  // --- a eucalypt to perch magpies in when the OSM has no tree there
  B.gum = p => {
    const g = fromGlb('gum_tree') || (() => {
      const t = new THREE.Group();
      part(t, G.cylLo, 0xd9d2c3, 0.45, 7, 0.45, 0, 3.5, 0, { r: 0.9 });
      for (const [x, y, z, s] of [[0, 7.4, 0, 3.4], [1.3, 6.4, 0.4, 2.4], [-1.2, 6.8, -0.6, 2.6], [0.3, 8.4, -0.5, 2]]) part(t, G.ico, 0x5b6b3a, s, s * 0.7, s, x, y, z, { r: 0.95 });
      return t;
    })();
    placeObj(g, p);
    return handle(g);
  };

  // --- magpie (black & white, red eyes when it means business)
  B.magpie = p => {
    const g = new THREE.Group(), body = new THREE.Group(); g.add(body);
    const G2 = fromGlb('magpie');
    let wings = [], eyes = [];
    if (G2) {
      body.add(G2);
      G2.traverse(o => { if (/^wing_[LR]$/.test(o.name)) wings.push({ w: o, s: /L$/.test(o.name) ? -1 : 1 }); if (/^eye_[LR]$/.test(o.name)) eyes.push(o); });
    } else {
      part(body, G.sph, 0x111111, 0.22, 0.2, 0.42, 0, 0, 0, { r: 0.4 });
      part(body, G.sph, 0xf2f2f2, 0.17, 0.08, 0.22, 0, 0.08, -0.06);
      part(body, G.sph, 0x111111, 0.15, 0.15, 0.16, 0, 0.08, 0.23);
      part(body, G.sph, 0xf2f2f2, 0.12, 0.1, 0.1, 0, 0.1, 0.17);                             // white nape
      part(body, G.cone, 0xb8b8b0, 0.05, 0.14, 0.05, 0, 0.07, 0.35, { rx: Math.PI / 2 });
      part(body, G.box, 0x111111, 0.14, 0.03, 0.26, 0, 0, -0.32);
      part(body, G.box, 0xf2f2f2, 0.14, 0.031, 0.06, 0, 0.001, -0.22);
      for (const s of [-1, 1]) {
        const w = new THREE.Group(); w.position.set(s * 0.1, 0.05, 0.02); body.add(w);
        part(w, G.box, 0x111111, 0.5, 0.025, 0.22, s * 0.25, 0, 0);
        part(w, G.box, 0xf2f2f2, 0.14, 0.027, 0.1, s * 0.08, 0.002, 0.03);
        wings.push({ w, s });
        eyes.push(part(body, G.sphLo, 0xff1a1a, 0.03, 0.03, 0.03, s * 0.06, 0.11, 0.3, { e: 0xff0000, ei: 2 }));
      }
    }
    g.scale.setScalar(1.25);
    g.position.set(p.x, p.y ?? 7, p.z);
    const st = { flap: false, dive: false, t: Math.random() * 3 };
    return handle(g, {
      set(q) {
        if (q.x !== undefined) g.position.set(q.x, q.y, q.z);
        if (q.heading !== undefined) g.rotation.y = q.heading;
        if (q.flap !== undefined) st.flap = q.flap;
        if (q.dive !== undefined) st.dive = q.dive;
      },
      update(dt) {
        st.t += dt;
        for (const { w, s } of wings) w.rotation.z = st.flap ? s * Math.sin(st.t * 22) * 0.9 : s * -0.15;
        body.rotation.x = st.dive ? 0.35 : 0;
        for (const e of eyes) e.visible = st.dive;
      },
    });
  };

  // --- ice-cream-container helmet with cable-tie spikes (and googly eyes on the back, for the magpies)
  B.helmet = () => {
    const g = fromGlb('helmet') || (() => {
      const h = new THREE.Group();
      part(h, G.cyl, 0xfafafa, 0.27, 0.13, 0.27, 0, 0.065, 0, { r: 0.35 });
      part(h, G.cyl, 0xe25c8a, 0.275, 0.03, 0.275, 0, 0.02, 0);                                 // pink neapolitan band
      part(h, G.cyl, 0x6b3a1f, 0.275, 0.025, 0.275, 0, 0.045, 0);
      for (let k = 0; k < 12; k++) {
        const a = k / 12 * TAU, r = 0.1;
        part(h, G.cylLo, k % 2 ? 0x111111 : 0xf2f2f2, 0.012, 0.2, 0.012, Math.cos(a) * r, 0.2, Math.sin(a) * r, { rx: Math.sin(a) * 0.45, rz: -Math.cos(a) * 0.45 });
      }
      for (const s of [-1, 1]) { part(h, G.sphLo, 0xffffff, 0.07, 0.07, 0.03, s * 0.05, 0.07, -0.135); part(h, G.sphLo, 0x111111, 0.03, 0.03, 0.02, s * 0.05, 0.07, -0.152); }
      return h;
    })();
    const pm = ctx.playerMesh && ctx.playerMesh();
    // Rigged player (assets/human.glb): ride on the head bone so it follows the animation (even lying down).
    let headB = null, neckB = null;
    if (pm) pm.traverse(o => { if (o.isBone && /^head$/i.test(o.name)) headB = o; if (o.isBone && /^neck$/i.test(o.name)) neckB = o; });
    if (headB) {
      // (a child of the body, placed in the body's space each step from where the head bone is in the world: hidden and
      //  shown with the body - in a car, in the game's first person (main.js POV leaves the body out of the draw: hung on
      //  the scene, the helmet stayed, floating at your eyes) and the photo / staged cameras - and its shadow goes with
      //  the body's)
      const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), dir = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), qy = new THREE.Quaternion();
      const qw = new THREE.Quaternion(), ws = g.scale.clone(), mw = new THREE.Matrix4(), mi = new THREE.Matrix4();
      const update = () => {
        headB.getWorldPosition(v1);   // (brings the body's own world matrix up to date too: updateWorldMatrix with its parents)
        if (neckB) neckB.getWorldPosition(v2); else v2.copy(v1).y -= 0.1;
        dir.subVectors(v1, v2); if (dir.lengthSq() < 1e-8) dir.set(0, 1, 0); dir.normalize();
        v1.addScaledVector(dir, 0.13);
        q.setFromUnitVectors(UP, dir); qy.setFromAxisAngle(UP, player.heading || 0); qw.multiplyQuaternions(q, qy);
        mw.compose(v1, qw, ws).premultiply(mi.copy(pm.matrixWorld).invert()).decompose(g.position, g.quaternion, g.scale);   // (world -> the body's space)
        g.visible = !player.driving && pm.visible !== false;
      };
      const h = handle(g, { parent: pm, update });
      update();   // (placed before its first draw: not a frame at the body's feet)
      return h;
    }
    g.position.set(0, 1.76, -0.01);
    return handle(g, {
      parent: pm || scene,
      update() { if (!pm) { g.position.set(player.x, (player.y || 0) + 1.76, player.z); g.rotation.y = player.heading || 0; } g.visible = !player.driving; },
    });
  };

  // --- ibis (bin chicken): peck / walk / fly / carried poses. Drawn as the wildlife's bin chicken (src/wildlife/rig.js:
  // the realistic model, its walk - high steps, the head poking forward - its flight with the neck out) in one shared
  // instanced mesh for every mission ibis (one draw; the old one was a dozen meshes a bird). Made with the first one,
  // disposed with the last.
  const ibisFly = { flock: null, set: new Set(), A: [0, 0, 0, 0], B: [0, 0, 0, 0], C: [0, 0, 0, 0] };
  const ibisTick = dt => {
    const F = ibisFly.flock; if (!F) return;
    const { A, B: Bv, C } = ibisFly;
    F.begin();
    for (const st of ibisFly.set) {
      st.t += dt;
      if (!st.visible) continue;
      const t = st.t, P = st.pose;
      let pitch = 0.06, roll = 0, lift = 0;
      A[0] = 0; A[1] = 0; A[2] = 0; A[3] = 0; Bv[0] = 0.12; Bv[1] = 0; Bv[2] = 0; Bv[3] = 0; C[0] = 0; C[1] = 0; C[2] = 0; C[3] = 0;
      if (P === 'peck') { const j = Math.sin(t * 14) * 0.5 + 0.5; Bv[0] = 1.12 + j * 0.1; C[3] = 0.13 + j * 0.04; pitch = 0.2; }
      else if (P === 'walk') {
        const ph = t * Math.PI * 1.9, f = (ph / Math.PI) % 1;
        Bv[2] = 0.3 * Math.cos(ph); C[2] = 1.05 * Math.sin(ph); C[3] = 0.05 * (f < 0.22 ? f / 0.22 : 1 - (f - 0.22) / 0.78); lift = 0.012 * Math.abs(Math.sin(ph));
      } else if (P === 'fly') {
        const ph = t * 2.6 * Math.PI * 2, s = Math.sin(ph);
        A[0] = 0.1 + 0.8 * s; A[1] = 0.45 * Math.sin(ph - 0.7); A[2] = 1; Bv[0] = 1.08; Bv[3] = 1.25; C[1] = 0.08; C[3] = 0.09; pitch = 0;
      } else if (P === 'windup' || P === 'lunge') {   // (going for the pie: the telegraph, then the bill shoots out)
        const up = P === 'windup';
        Bv[0] = up ? -0.55 : 0.75; C[3] = up ? -0.07 : 0.26; A[2] = up ? 0.42 : 0.2; A[0] = up ? 0.45 + Math.sin(t * 24) * 0.12 : 0.1; A[3] = up ? 0.35 : 0; pitch = up ? -0.18 : 0.32;
      } else if (P === 'carried') {
        const s = Math.sin(t * 9);
        A[0] = 0.3 + 0.5 * s; A[1] = 0.3 * Math.sin(t * 9 - 0.7); A[2] = 0.8; A[3] = 0.3; Bv[0] = Math.sin(t * 5) * 0.6; Bv[2] = 0.3 * Math.sin(t * 7); Bv[3] = 0.4; C[2] = 0.6 * Math.sin(t * 7); roll = Math.sin(t * 6) * 0.2;
      }
      C[3] = packHead(C[3], P === 'windup' ? 0.14 : P === 'lunge' || P === 'carried' ? 0.06 + Math.abs(Math.sin(t * 9)) * 0.06 : P === 'peck' ? Math.max(0, Math.sin(t * 14)) * 0.06 : 0);   // (the gape: src/wildlife/rig.js packHead)
      F.push(st.x, st.y + lift, st.z, st.heading, pitch, roll, st.scale, A, Bv, C);
    }
    F.end(); F.mesh.visible = F.n > 0;
  };
  B.ibis = p => {
    if (!ibisFly.flock) { ibisFly.flock = new Flock(scene, 'ibis', 12, { shadow: !(TOUCH || LITE) }); ibisFly.flock.mesh.name = 'missions_ibis'; updaters.add(ibisTick); }
    const st = { x: p.x || 0, y: 0, z: p.z || 0, heading: p.heading || 0, pose: 'peck', t: Math.random() * 5, scale: p.scale || 1, visible: true };
    st.y = gy(st.x, st.z);
    ibisFly.set.add(st);
    return handle(null, {
      set(q) {
        if (q.x !== undefined) { st.x = q.x; st.z = q.z; st.y = gy(q.x, q.z) + (q.y || 0); }
        if (q.heading !== undefined) st.heading = q.heading;
        if (q.pose) st.pose = q.pose;
        if (q.visible !== undefined) st.visible = q.visible;
      },
      onRemove() {
        ibisFly.set.delete(st);
        if (!ibisFly.set.size && ibisFly.flock) { updaters.delete(ibisTick); ibisFly.flock.dispose(); ibisFly.flock = null; }
      },
      extra: { state: st },
    });
  };

  // --- council gear
  B.wheeliebin = p => {
    const g = fromGlb('wheelie_bin') || (() => {
      const b = new THREE.Group();
      part(b, G.box, 0x2e5b2e, 0.58, 0.95, 0.72, 0, 0.5, 0, { r: 0.6 });
      part(b, G.box, 0xb3261e, 0.62, 0.06, 0.78, 0, 1.0, 0.02, { r: 0.6 });
      for (const s of [-1, 1]) part(b, G.cylLo, 0x151515, 0.2, 0.06, 0.2, s * 0.3, 0.1, -0.3, { rz: Math.PI / 2 });
      part(b, G.box, 0x1f3f1f, 0.5, 0.05, 0.05, 0, 0.98, -0.38);
      return b;
    })();
    placeObj(g, p);
    return handle(g);
  };
  B.van = p => {
    const g = fromGlb('council_van') || (() => {
      const v = new THREE.Group();
      part(v, G.box, 0xf4f4f4, 2.0, 2.2, 3.6, 0, 1.45, -0.7, { r: 0.4, m: 0.1 });
      part(v, G.box, 0xf4f4f4, 2.0, 1.6, 1.6, 0, 1.15, 1.9, { r: 0.4, m: 0.1 });
      part(v, G.box, 0x1b242c, 1.9, 0.7, 0.05, 0, 1.55, 2.71, { r: 0.1, m: 0.5 });
      part(v, G.box, 0x2e7d32, 2.02, 0.3, 5.2, 0, 0.75, 0.1);                                      // council green stripe
      for (const [x, z] of [[-0.95, 1.8], [0.95, 1.8], [-0.95, -1.6], [0.95, -1.6]]) part(v, G.cyl, 0x151515, 0.7, 0.3, 0.7, x, 0.35, z, { rz: Math.PI / 2 });
      for (const s of [-1, 1]) {
        const t = canvasTex(512, 200, (c, w, h) => {
          c.fillStyle = '#ffffff'; c.fillRect(0, 0, w, h);
          c.fillStyle = '#2e7d32'; c.font = 'bold 54px Arial'; c.fillText('COUNCIL', 20, 70);
          c.fillStyle = '#222'; c.font = 'bold 38px Arial'; c.fillText('BIN CHICKEN UNIT', 20, 125);
          c.font = '26px Arial'; c.fillText('Wrangling ibis since 1998', 20, 170);
          c.fillStyle = '#111'; c.beginPath(); c.ellipse(430, 95, 50, 30, 0, 0, TAU); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.ellipse(430, 95, 42, 24, 0, 0, TAU); c.fill();
          c.strokeStyle = '#111'; c.lineWidth = 9; c.beginPath(); c.moveTo(470, 80); c.quadraticCurveTo(500, 30, 480, 10); c.stroke();
        });
        const m = new THREE.Mesh(G.plane, new THREE.MeshStandardMaterial({ map: t, roughness: 0.5 }));
        m.scale.set(3.3, 1.3, 1); m.position.set(s * 1.011, 1.6, -0.7); m.rotation.y = s * Math.PI / 2; v.add(m);
        v.userData.own = (v.userData.own || []).concat([t, m.material]);
      }
      return v;
    })();
    placeObj(g, p);
    return handle(g, { own: g.userData.own || [] });
  };
  B.piecart = p => {
    const g = fromGlb('pie_cart') || (() => {
      const c = new THREE.Group();
      part(c, G.box, 0x8a1f1f, 1.4, 0.9, 0.8, 0, 0.75, 0);
      part(c, G.box, 0xdfeef2, 1.2, 0.35, 0.6, 0, 1.38, 0, { t: 0.35 });
      for (let k = 0; k < 5; k++) part(c, G.cyl, 0xd9953f, 0.16, 0.05, 0.16, -0.45 + k * 0.22, 1.24, 0);
      for (let k = 0; k < 6; k++) part(c, G.box, k % 2 ? 0xffffff : 0xc0392b, 0.25, 0.04, 1.0, -0.62 + k * 0.25, 2.15, 0, { rx: 0.12 });
      for (const s of [-1, 1]) part(c, G.cylLo, 0x444444, 0.04, 1.8, 0.04, s * 0.68, 1.3, -0.45);
      for (const s of [-1, 1]) part(c, G.cyl, 0x151515, 0.5, 0.08, 0.5, s * 0.72, 0.25, 0, { rz: Math.PI / 2 });
      const t = canvasTex(256, 96, (x, w, h) => { x.fillStyle = '#fff4d6'; x.fillRect(0, 0, w, h); x.fillStyle = '#8a1f1f'; x.font = 'bold 40px Georgia'; x.fillText("PAT'S PIES", 18, 48); x.font = 'bold 22px Arial'; x.fillText('HOT · SINCE 1971', 20, 82); });
      const m = new THREE.Mesh(G.plane, new THREE.MeshStandardMaterial({ map: t })); m.scale.set(1.1, 0.42, 1); m.position.set(0, 0.8, 0.405); c.add(m);
      c.userData.own = [t, m.material];
      return c;
    })();
    placeObj(g, p);
    return handle(g, { own: g.userData.own || [] });
  };

  // --- a glowing pickup (Riverfire supplies)
  B.pickup = p => {
    const g = new THREE.Group(), item = new THREE.Group(); g.add(item);
    if (p.kind === 'bbq') { part(item, G.box, 0xe8c79a, 0.26, 0.05, 0.16, 0, 0, 0); part(item, G.cyl, 0x8a4a22, 0.05, 0.28, 0.05, 0, 0.05, 0, { rz: Math.PI / 2 }); part(item, G.box, 0x7a4a1a, 0.2, 0.02, 0.05, 0, 0.08, 0); }
    else if (p.kind === 'ice') { part(item, G.box, 0xdff4ff, 0.34, 0.42, 0.16, 0, 0, 0, { t: 0.8, r: 0.1 }); part(item, G.box, 0x1f6fd1, 0.345, 0.1, 0.165, 0, 0.08, 0); }
    else for (let k = 0; k < 5; k++) part(item, G.cylLo, [0x6bff7a, 0xff5fd2, 0x4ad1ff, 0xffd24a, 0xb45cff][k], 0.03, 0.3, 0.03, (k - 2) * 0.05, 0, 0, { e: [0x6bff7a, 0xff5fd2, 0x4ad1ff, 0xffd24a, 0xb45cff][k], ei: 2, rz: (k - 2) * 0.2 });
    item.scale.setScalar(1.6);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 8, 12, 1, true), new THREE.MeshBasicMaterial({ color: p.color || 0xb45cff, map: beamTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide, forceSinglePass: true }));
    beam.position.y = 4; g.add(beam);
    const ring = part(g, G.ring, p.color || 0xb45cff, 1.4, 1, 1.4, 0, 0.05, 0, { basic: true, t: 0.8, shadow: false });
    g.position.set(p.x, gy(p.x, p.z), p.z);
    let t = 0;
    return handle(g, { own: [beam.geometry, beam.material], update(dt) {
      t += dt; item.position.y = 1.2 + Math.sin(t * 2.5) * 0.12; item.rotation.y += dt * 1.6; ring.scale.setScalar(1.3 + Math.sin(t * 3) * 0.1);
      beam.visible = !eyeInBeam(g.position.x, g.position.z, 0.35);   // (first person: walking onto it put the eye inside)
    } });
  };

  // --- Riverfire picnic rug + esky
  B.rug = p => {
    const g = new THREE.Group();
    const t = canvasTex(128, 128, (c, w) => { for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { c.fillStyle = (i + j) % 2 ? '#c0392b' : '#f4efe6'; c.fillRect(i * 16, j * 16, 16, 16); } });
    const rug = new THREE.Mesh(G.plane, new THREE.MeshStandardMaterial({ map: t, roughness: 0.95 }));
    rug.rotation.x = -Math.PI / 2; rug.scale.set(2.4, 1.9, 1); rug.position.y = 0.03; rug.receiveShadow = true; g.add(rug);
    const esky = fromGlb('esky');
    if (esky) { esky.position.set(0.9, 0, -0.6); g.add(esky); }
    else { part(g, G.box, 0x1f6fd1, 0.6, 0.38, 0.4, 0.9, 0.19, -0.6); part(g, G.box, 0xf4f4f4, 0.64, 0.07, 0.44, 0.9, 0.41, -0.6); }
    for (const [x, z] of [[-0.4, 0.3], [-0.2, 0.45], [0.3, 0.2]]) { part(g, G.cyl, 0x5a2d0c, 0.07, 0.2, 0.07, x, 0.13, z); part(g, G.cyl, 0x1b3a6b, 0.085, 0.12, 0.085, x, 0.09, z); }
    placeObj(g, p);
    return handle(g, { own: [t, rug.material] });
  };

  // --- Riverfire: pooled particle fireworks + a waterfall off a bridge
  B.fireworks = p => {
    const N = 7000;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(N * 3).fill(-9999), col = new Float32Array(N * 3);
    const vel = new Float32Array(N * 3), base = new Float32Array(N * 3), life = new Float32Array(N), max = new Float32Array(N), drag = new Float32Array(N), grav = new Float32Array(N), kind = new Uint8Array(N);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    const pm = new THREE.PointsMaterial({ size: 2.4, map: dotTex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, fog: false });
    const pts = new THREE.Points(geo, pm); pts.frustumCulled = false; pts.renderOrder = 5;
    const light = fwLight; light.intensity = 0;
    let head = 0;
    const tmpC = new THREE.Color();
    function emit(x, y, z, vx, vy, vz, r, g, b, lf, dr, gr, k) {
      const i = head; head = (head + 1) % N;
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z; vel[i * 3] = vx; vel[i * 3 + 1] = vy; vel[i * 3 + 2] = vz;
      base[i * 3] = r; base[i * 3 + 1] = g; base[i * 3 + 2] = b; life[i] = lf; max[i] = lf; drag[i] = dr; grav[i] = gr; kind[i] = k;
    }
    const shells = [];
    let falls = 0;
    const ground = W && W.WATER_Y !== undefined ? W.WATER_Y : -1.8;
    function burst(s) {
      tmpC.setHex(s.color); const r1 = tmpC.r, g1 = tmpC.g, b1 = tmpC.b; tmpC.setHex(s.color2 ?? s.color); const r2 = tmpC.r, g2 = tmpC.g, b2 = tmpC.b;
      const big = s.size > 1.3, n = Math.round((big ? 340 : 170) * s.size);
      const sp = (s.type === 'willow' ? 13 : 19) * s.size;
      if (big) { light.position.set(s.x, s.y, s.z); light.color.setHex(s.color); light.intensity = 900; }
      let ax = Math.random() - 0.5, ay = Math.random() * 0.4, az = Math.random() - 0.5; const al = Math.hypot(ax, ay, az) || 1; ax /= al; ay /= al; az /= al;
      for (let k = 0; k < n; k++) {
        let dx, dy, dz;
        if (s.type === 'ring') { const a = k / n * TAU; const ux = -az, uz = ax; dx = Math.cos(a) * ux + Math.sin(a) * ax * ay; dy = Math.sin(a) * (1 - ay * ay); dz = Math.cos(a) * uz + Math.sin(a) * az * ay; }
        else { dy = Math.random() * 2 - 1; const t = Math.random() * TAU, q = Math.sqrt(1 - dy * dy); dx = Math.cos(t) * q; dz = Math.sin(t) * q; }
        const v = sp * (s.type === 'ring' ? 1 : 0.75 + Math.random() * 0.35);
        const alt = k % 3 === 0;
        const lf = s.type === 'willow' ? 3.0 + Math.random() : s.type === 'palm' ? 2.2 : 1.5 + Math.random() * 0.7;
        emit(s.x, s.y, s.z, dx * v, dy * v, dz * v, alt ? r2 : r1, alt ? g2 : g1, alt ? b2 : b1, lf, s.type === 'willow' ? 1.3 : 1.7, s.type === 'willow' ? 6 : 3.5, s.type === 'crossette' ? 3 : 2);
      }
    }
    const up = dt => {
      // shells climbing
      for (let i = shells.length - 1; i >= 0; i--) {
        const s = shells[i];
        s.t += dt;
        const k = Math.min(1, s.t / s.rise), y = s.y0 + (s.y1 - s.y0) * (1 - (1 - k) * (1 - k));
        s.y = y;
        emit(s.x + (Math.random() - 0.5) * 0.3, y, s.z + (Math.random() - 0.5) * 0.3, 0, -2, 0, 1, 0.7, 0.35, 0.45, 2, 1, 1);
        if (k >= 1) { burst(s); shells.splice(i, 1); }
      }
      // waterfall off the bridge deck
      if (falls > 0 && p.falls) {
        falls -= dt;
        const [a, b] = p.falls;
        for (let k = 0; k < 14; k++) {
          const t = Math.random();
          emit(a[0] + (b[0] - a[0]) * t, 7 + Math.random() * 0.5, a[1] + (b[1] - a[1]) * t, (Math.random() - 0.5) * 0.4, -1 - Math.random(), (Math.random() - 0.5) * 0.4, 1, 0.78, 0.35, 2.4, 0.5, 2.2, 4);
        }
      }
      light.intensity *= Math.pow(0.02, dt);
      for (let i = 0; i < N; i++) {
        if (life[i] <= 0) continue;
        life[i] -= dt;
        const j = i * 3;
        if (life[i] <= 0 || pos[j + 1] < ground) { pos[j + 1] = -9999; col[j] = col[j + 1] = col[j + 2] = 0; life[i] = 0; continue; }
        const f = Math.pow(1 / (1 + drag[i]), dt * 3);
        vel[j] *= f; vel[j + 1] = vel[j + 1] * f - grav[i] * dt; vel[j + 2] *= f;
        pos[j] += vel[j] * dt; pos[j + 1] += vel[j + 1] * dt; pos[j + 2] += vel[j + 2] * dt;
        if (kind[i] === 3 && max[i] - life[i] > 0.7) {          // crossette: split into four
          kind[i] = 2; life[i] = Math.min(life[i], 0.6);
          for (let q = 0; q < 4; q++) { const a = q / 4 * TAU + Math.random(); emit(pos[j], pos[j + 1], pos[j + 2], Math.cos(a) * 7, (Math.random() - 0.3) * 4, Math.sin(a) * 7, base[j], base[j + 1], base[j + 2], 0.9, 1.8, 3, 2); }
        }
        const fade = Math.min(1, life[i] / max[i] * 1.6) * (kind[i] === 1 ? 0.7 : 1) * (0.8 + Math.random() * 0.4);
        col[j] = base[j] * fade; col[j + 1] = base[j + 1] * fade; col[j + 2] = base[j + 2] * fade;
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
    };
    return handle(pts, {
      own: [geo, pm],
      update: up,
      onRemove() { light.intensity = 0; },
      extra: {
        shell(o) { shells.push({ x: o.x, z: o.z, y0: 0, y1: o.height || 110, rise: o.rise || 1.6, t: 0, color: o.color || 0xffffff, color2: o.color2, type: o.type || 'peony', size: o.size || 1, y: 0 }); },
        waterfall(secs) { falls = secs; },
      },
    });
  };

  // --- Brisbane storm: rain streaks, hail, dark sky dome, fog, lightning, screen flashes
  B.storm = p => {
    const NR = 1500, NH = 300, BOX = 34;
    const rg = new THREE.BufferGeometry(), rp = new Float32Array(NR * 6);
    for (let i = 0; i < NR; i++) { const x = (Math.random() - 0.5) * BOX * 2, y = Math.random() * 26, z = (Math.random() - 0.5) * BOX * 2; rp.set([x, y, z, x, y - 0.7, z], i * 6); }
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3).setUsage(THREE.DynamicDrawUsage));
    const rm = new THREE.LineBasicMaterial({ color: 0xa9b8cc, transparent: true, opacity: 0, depthWrite: false, fog: false });
    const rain = new THREE.LineSegments(rg, rm); rain.frustumCulled = false;
    const hg = new THREE.BufferGeometry(), hp = new Float32Array(NH * 3), hv = new Float32Array(NH);
    for (let i = 0; i < NH; i++) { hp.set([(Math.random() - 0.5) * 40, Math.random() * 20, (Math.random() - 0.5) * 40], i * 3); hv[i] = -14 - Math.random() * 6; }
    hg.setAttribute('position', new THREE.BufferAttribute(hp, 3).setUsage(THREE.DynamicDrawUsage));
    const hm = new THREE.PointsMaterial({ color: 0xf4f8ff, size: 0.09, transparent: true, opacity: 0, depthWrite: false });
    const hail = new THREE.Points(hg, hm); hail.frustumCulled = false;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(650, 24, 12), new THREE.MeshBasicMaterial({ color: 0x151d28, side: THREE.BackSide, transparent: true, opacity: 0, depthWrite: false, fog: false }));
    dome.renderOrder = -1;
    const bolt = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(14 * 3), 3)), new THREE.LineBasicMaterial({ color: 0xeaf2ff, fog: false }));
    bolt.visible = false; bolt.frustumCulled = false;
    const amb = new THREE.AmbientLight(0xdfe8ff, 0);
    const grp = new THREE.Group(); grp.add(rain, hail, dome, bolt, amb);
    // DOM: darkening + lightning flash
    const shade = document.createElement('div');
    shade.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:4;opacity:0;transition:opacity .4s;background:radial-gradient(ellipse at 50% 35%, rgba(40,52,70,.35), rgba(12,18,28,.85));mix-blend-mode:multiply';
    const flash = document.createElement('div');
    flash.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:4;opacity:0;background:#eef4ff';
    (document.getElementById('stage') || document.body).append(shade, flash);   // (#stage: turns with the game on a phone held upright)
    const fog = scene.fog, fog0 = fog ? { near: fog.near, far: fog.far } : null;
    const st = { level: p.level || 0, hail: false, wx: 0, wz: 0, flash: 0, boltT: 0 };
    return handle(grp, {
      own: [rg, rm, hg, hm, dome.geometry, dome.material, bolt.geometry, bolt.material],
      set(q) { if (q.level !== undefined) st.level = q.level; if (q.hail !== undefined) st.hail = q.hail; if (q.windx !== undefined) { st.wx = q.windx; st.wz = q.windz; } },
      update(dt) {
        const L = st.level, cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
        dome.position.set(cx, cy, cz); dome.material.opacity = L * 0.72;
        shade.style.opacity = (L * 0.8).toFixed(2);
        rm.opacity = 0.18 + L * 0.3; rain.visible = L > 0.05;
        if (fog && fog0) { fog.near = fog0.near + (8 - fog0.near) * L; fog.far = fog0.far + (190 - fog0.far) * L; }
        const fall = 22 * dt, sx = st.wx * 0.35 * dt, sz = st.wz * 0.35 * dt, tilt = 0.035;
        for (let i = 0; i < NR; i++) {
          const j = i * 6;
          let x = rp[j] + sx, y = rp[j + 1] - fall, z = rp[j + 2] + sz;
          if (y < cy - 12 || x - cx > BOX || x - cx < -BOX || z - cz > BOX || z - cz < -BOX) { x = cx + (Math.random() - 0.5) * BOX * 2; y = cy + 8 + Math.random() * 14; z = cz + (Math.random() - 0.5) * BOX * 2; }
          rp[j] = x; rp[j + 1] = y; rp[j + 2] = z; rp[j + 3] = x - st.wx * tilt; rp[j + 4] = y - 0.75; rp[j + 5] = z - st.wz * tilt;
        }
        rg.attributes.position.needsUpdate = true;
        hail.visible = st.hail; hm.opacity = st.hail ? 0.95 : 0;
        if (st.hail) {
          for (let i = 0; i < NH; i++) {
            const j = i * 3;
            hp[j + 1] += hv[i] * dt; hp[j] += st.wx * 0.2 * dt;
            const g0 = gy(hp[j], hp[j + 2]);
            if (hp[j + 1] < g0) { if (hv[i] < 0 && Math.random() < 0.5) { hp[j + 1] = g0; hv[i] = 2.5; } else { hp[j] = cx + (Math.random() - 0.5) * 40; hp[j + 1] = cy + 10 + Math.random() * 10; hp[j + 2] = cz + (Math.random() - 0.5) * 40; hv[i] = -14 - Math.random() * 6; } }
            else if (hv[i] > 0) hv[i] -= 9.8 * dt * 2;
          }
          hg.attributes.position.needsUpdate = true;
        }
        st.flash = Math.max(0, st.flash - dt * 3.5);
        flash.style.opacity = (st.flash * 0.75).toFixed(3);
        amb.intensity = st.flash * 3;
        st.boltT -= dt; bolt.visible = st.boltT > 0;
        if (audio) { audio.loop('rain', L); audio.loop('wind', L * 0.8 + (Math.hypot(st.wx, st.wz) / 6) * 0.3); }
      },
      onRemove() {
        shade.remove(); flash.remove();
        if (fog && fog0) { fog.near = fog0.near; fog.far = fog0.far; }
        if (audio) audio.stopLoops();
      },
      extra: {
        strike(x, z) {
          st.flash = 1; st.boltT = 0.22;
          const a = bolt.geometry.attributes.position.array;
          let bx = x + (Math.random() - 0.5) * 30, bz = z + (Math.random() - 0.5) * 30;
          for (let k = 0; k < 14; k++) { const t = k / 13; a[k * 3] = bx + (x - bx) * t + (Math.random() - 0.5) * 6 * (1 - t); a[k * 3 + 1] = 240 * (1 - t) + gy(x, z); a[k * 3 + 2] = bz + (z - bz) * t + (Math.random() - 0.5) * 6 * (1 - t); }
          bolt.geometry.attributes.position.needsUpdate = true;
        },
      },
    });
  };

  // --- Nan's washing (and the trampoline)
  B.item = p => {
    const g = new THREE.Group(), spin = new THREE.Group(); g.add(spin);
    let sheet = null, own = [];
    if (p.kind === 'sheet') {
      const sg = new THREE.PlaneGeometry(1.8, 1.4, 8, 6);
      sheet = new THREE.Mesh(sg, mat(0xf6f2ea, { side: 1, r: 0.9 })); spin.add(sheet); own.push(sg);
    } else if (p.kind === 'undies') {
      part(spin, G.box, 0x9fc0e0, 0.38, 0.22, 0.04, 0, 0, 0); part(spin, G.box, 0xffffff, 0.39, 0.05, 0.045, 0, 0.1, 0);
      part(spin, G.box, 0x9fc0e0, 0.14, 0.12, 0.04, 0, -0.14, 0);
    } else if (p.kind === 'gnome') {
      const gn = fromGlb('gnome');
      if (gn) spin.add(gn);
      else { part(spin, G.cyl, 0x2a5caa, 0.22, 0.3, 0.22, 0, 0.15, 0); part(spin, G.sph, 0xf1c7a5, 0.16, 0.16, 0.16, 0, 0.38, 0); part(spin, G.cone, 0xffffff, 0.16, 0.16, 0.12, 0, 0.29, 0.06, { rx: Math.PI }); part(spin, G.cone, 0xc0392b, 0.2, 0.3, 0.2, 0, 0.58, 0); }
    } else if (p.kind === 'lid') {
      const l = fromGlb('bin_lid'); if (l) spin.add(l); else part(spin, G.box, 0xb3261e, 0.64, 0.06, 0.76, 0, 0, 0);
    } else {
      const tr = fromGlb('trampoline');
      if (tr) spin.add(tr);
      else {
        const t = new THREE.Group(); spin.add(t);
        const tg = new THREE.TorusGeometry(1.5, 0.13, 8, 32); own.push(tg);
        const torus = new THREE.Mesh(tg, mat(0x2a6fd6)); torus.rotation.x = Math.PI / 2; t.add(torus);
        part(t, G.cyl, 0x111111, 2.8, 0.03, 2.8, 0, 0, 0);
        for (let k = 0; k < 4; k++) { const a = k / 4 * TAU; part(t, G.cylLo, 0x777777, 0.06, 0.8, 0.06, Math.cos(a) * 1.4, -0.4, Math.sin(a) * 1.4); }
      }
    }
    placeObj(g, { x: p.x, z: p.z });
    let t = 0;
    return handle(g, {
      own,
      set(q) {
        if (q.x !== undefined) g.position.set(q.x, gy(q.x, q.z) + (q.y || 0), q.z);
        if (q.heading !== undefined) g.rotation.y = q.heading;
        if (q.spin !== undefined) {
          if (p.kind === 'trampoline') { spin.rotation.set(0, 0, 0); spin.rotation.x = Math.PI / 2 * 0.95; spin.rotation.z = q.spin; }
          else if (p.kind === 'gnome') { spin.rotation.set(Math.sin(q.spin) * 1.4, 0, Math.cos(q.spin * 0.7) * 0.6); }
          else spin.rotation.set(q.spin * 0.7, q.spin * 0.3, q.spin * 0.5);
        }
      },
      update(dt) {
        t += dt;
        if (sheet) {
          const a = sheet.geometry.attributes.position;
          for (let i = 0; i < a.count; i++) { const x = a.getX(i), y = a.getY(i); a.setZ(i, Math.sin(t * 7 + x * 3 + y * 2) * 0.12 * (x + 0.9)); }
          a.needsUpdate = true;
        }
      },
    });
  };

  // --- jacaranda in bloom: instanced purple canopy + petal carpet
  const JAC_COLS = [0x8e6fd8, 0x9b7fe0, 0x7a5cc8, 0xb39ae8, 0x8663cf, 0xa98de6].map(c => new THREE.Color(c));
  const petalTex = canvasTex(256, 256, (c, w) => {
    for (let k = 0; k < 900; k++) { const a = Math.random() * TAU, r = Math.sqrt(Math.random()) * w * 0.48; c.fillStyle = `rgba(${140 + Math.random() * 40 | 0},${100 + Math.random() * 40 | 0},${210 + Math.random() * 40 | 0},${0.35 + Math.random() * 0.5})`; c.beginPath(); c.arc(w / 2 + Math.cos(a) * r, w / 2 + Math.sin(a) * r, 2 + Math.random() * 3, 0, TAU); c.fill(); }
  });
  B.jacaranda = p => {
    const s = p.scale || 1;
    const g = fromGlb('jacaranda');
    const root = new THREE.Group();
    const own = [];
    if (g) { g.scale.setScalar(s); root.add(g); }
    else {
      const trunkM = mat(0x5a4636, { r: 0.95 });
      part(root, G.cylLo, trunkM, 0.36 * s, 3.4 * s, 0.36 * s, 0, 1.7 * s, 0, { rz: 0.06 });
      for (let k = 0; k < 4; k++) { const a = k / 4 * TAU + 0.4; part(root, G.cylLo, trunkM, 0.16 * s, 2.6 * s, 0.16 * s, Math.cos(a) * 0.8 * s, 3.9 * s, Math.sin(a) * 0.8 * s, { rx: Math.sin(a) * 0.7, rz: -Math.cos(a) * 0.7 }); }
      const n = 46, im = new THREE.InstancedMesh(G.ico, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 }), n);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
      for (let k = 0; k < n; k++) {
        const a = Math.random() * TAU, r = Math.sqrt(Math.random()) * 4.4 * s, y = (4.4 + (1 - r / (4.6 * s)) * 1.8 + Math.random() * 0.9) * s;
        const b = (1.5 + Math.random() * 1.3) * s;
        m4.compose(v.set(Math.cos(a) * r, y, Math.sin(a) * r), q.setFromEuler(new THREE.Euler(Math.random(), Math.random(), 0)), sc.set(b, b * 0.75, b));
        im.setMatrixAt(k, m4); im.setColorAt(k, JAC_COLS[k % JAC_COLS.length]);
      }
      im.castShadow = true; root.add(im); own.push(im.material); im.userData.inst = im;
      root.userData.im = im;
    }
    const carpet = new THREE.Mesh(G.disc, new THREE.MeshBasicMaterial({ map: petalTex, transparent: true, depthWrite: false }));
    carpet.scale.set(13 * s, 1, 13 * s); carpet.position.y = 0.035; carpet.renderOrder = 1; root.add(carpet); own.push(carpet.material);
    placeObj(root, p);
    return handle(root, { own: own.concat(root.userData.im ? [{ dispose: () => root.userData.im.dispose() }] : []) });
  };

  // --- camera mode (Jacaranda Snaps): zoom + shutter flash
  B.photo = () => {
    const st = { on: false, base: camera.fov, flash: 0 };
    const fl = document.createElement('div');
    fl.style.cssText = 'position:fixed;inset:0;background:#fff;opacity:0;pointer-events:none;z-index:9';
    (document.getElementById('stage') || document.body).appendChild(fl);
    return handle(null, {
      set(q) { if (q.on !== undefined) { if (q.on && !st.on) st.base = camera.fov; st.on = q.on; } if (q.flash) st.flash = 1; },
      update(dt) {
        const target = st.on ? 38 : st.base;
        if (Math.abs(camera.fov - target) > 0.05) { camera.fov += (target - camera.fov) * Math.min(1, dt * 8); camera.updateProjectionMatrix(); }
        st.flash = Math.max(0, st.flash - dt * 4); fl.style.opacity = (st.flash * 0.85).toFixed(2);
      },
      onRemove() { camera.fov = st.base; camera.updateProjectionMatrix(); fl.remove(); },
    });
  };

  // --- Dazza's bucket, lagerphone and flying coins
  B.bucket = p => {
    const g = new THREE.Group();
    const bg = new THREE.CylinderGeometry(0.2, 0.16, 0.3, 20, 1, true);
    const b = new THREE.Mesh(bg, mat(0x9aa0a6, { m: 0.8, r: 0.35, side: 1 })); b.position.y = 0.15; g.add(b);
    part(g, G.cyl, 0x8a9096, 0.32, 0.01, 0.32, 0, 0.005, 0, { m: 0.8, r: 0.35 });
    const coins = part(g, G.cyl, 0xd4a93a, 0.36, 0.02, 0.36, 0, 0.02, 0, { m: 0.9, r: 0.3 });
    const t = canvasTex(256, 160, (c, w, h) => { c.fillStyle = '#c9a36b'; c.fillRect(0, 0, w, h); c.fillStyle = '#2a1a0a'; c.font = 'bold 34px "Comic Sans MS", Arial'; c.fillText('DAZZA', 60, 45); c.font = '24px "Comic Sans MS", Arial'; c.fillText('lagerphone legend', 22, 85); c.fillText("since '94 · TA!", 45, 125); });
    const sign = new THREE.Mesh(G.plane, new THREE.MeshStandardMaterial({ map: t, side: THREE.DoubleSide })); sign.scale.set(0.55, 0.34, 1); sign.position.set(0.1, 0.17, -0.35); sign.rotation.x = -0.35; g.add(sign);
    placeObj(g, p);
    return handle(g, { own: [bg, t, sign.material], set(q) { if (q.amount !== undefined) { const k = Math.min(1, q.amount / 80); coins.position.y = 0.02 + k * 0.25; coins.scale.set(0.3 + k * 0.08, 0.02, 0.3 + k * 0.08); } } });
  };
  B.lagerphone = p => {
    const g = fromGlb('lagerphone') || (() => {
      const l = new THREE.Group();
      part(l, G.cylLo, 0x9a6238, 0.05, 1.7, 0.05, 0, 0.85, 0);
      part(l, G.box, 0x151515, 0.12, 0.14, 0.28, 0, 0.07, 0.05);
      const caps = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.03, 0.03, 0.008, 10), mat(0xc0c4c8, { m: 0.9, r: 0.3 }), 40);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
      for (let k = 0; k < 40; k++) { const s = k % 2 ? 1 : -1; m4.compose(v.set(s * 0.045, 0.45 + Math.floor(k / 2) * 0.055, 0), q.setFromEuler(new THREE.Euler(0, 0, Math.PI / 2)), one); caps.setMatrixAt(k, m4); caps.setColorAt(k, new THREE.Color(k % 5 === 0 ? 0xd4a93a : k % 7 === 0 ? 0xc0392b : 0xc0c4c8)); }
      l.add(caps); l.userData.own = [caps.geometry];
      return l;
    })();
    placeObj(g, p);
    let t = 0;
    return handle(g, { own: g.userData.own || [], update(dt) { t += dt; g.rotation.z = Math.sin(t * TAU * 104 / 60) * 0.06; } });
  };
  B.coins = () => {
    const pool = [];
    const grp = new THREE.Group();
    for (let k = 0; k < 10; k++) {
      const m = part(grp, G.cyl, 0xd4a93a, 0.06, 0.012, 0.06, 0, -99, 0, { m: 0.9, r: 0.3 });
      pool.push({ m, t: 1, fx: 0, fz: 0, tx: 0, tz: 0 });
    }
    const note = part(grp, G.box, 0x2e8b57, 0.16, 0.004, 0.08, 0, -99, 0);
    const noteC = { m: note, t: 1, fx: 0, fz: 0, tx: 0, tz: 0 };
    pool.push(noteC);                          // the last pool slot is the fiver
    let ni = 0;
    return handle(grp, {
      update(dt) {
        for (const c of pool) {
          if (c.t >= 1) continue;
          c.t = Math.min(1, c.t + dt / 0.6);
          const y = 1.1 + Math.sin(c.t * Math.PI) * 0.7 - c.t * 0.8;
          c.m.position.set(c.fx + (c.tx - c.fx) * c.t, gy(c.tx, c.tz) + y, c.fz + (c.tz - c.fz) * c.t); c.m.rotation.x += dt * 20;
          if (c.t >= 1) c.m.position.y = -99;
        }
      },
      extra: {
        toss(fx, fz, tx, tz, isNote) {
          const c = isNote ? noteC : pool[ni = (ni + 1) % (pool.length - 1)];
          c.t = 0; c.fx = fx; c.fz = fz; c.tx = tx; c.tz = tz;
        },
      },
    });
  };

  // ================================================================= persistent markers used by index.js
  const beamGeo = new THREE.CylinderGeometry(0.9, 0.9, 60, 20, 1, true);
  // First person (main.js POV, ctx.firstPerson): the camera at your eyes walks right into a beam - to a giver's (TALK_R),
  // over a waypoint, onto a pickup - and from inside, the open additive tube washed the whole view with its colour (the
  // follow camera, ~3.7 m back, never got in). Not drawn while the eye is within its radius (+ a margin for the near
  // plane). The third-person camera: unchanged.
  const eyeInBeam = (x, z, r) => !!ctx.firstPerson?.() && Math.hypot(x - camera.position.x, z - camera.position.z) < r + 0.25;
  /** Giver marker: tall beam, pulsing ground ring, floating icon + name. set({state: ready|cooldown|hidden, near}) */
  function marker({ x, z, color, kind, name }) {
    const g = new THREE.Group();
    const bm = new THREE.MeshBasicMaterial({ color, map: beamTex, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
    const beam = new THREE.Mesh(beamGeo, bm); beam.position.y = 30; g.add(beam);
    const rm = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false, fog: false });
    const ring = new THREE.Mesh(G.ring, rm); ring.scale.setScalar(1.6); ring.position.y = 0.06; g.add(ring);
    const tex = new THREE.CanvasTexture(iconCanvas(kind, color, 128)); tex.colorSpace = THREE.SRGBColorSpace;
    const texG = new THREE.CanvasTexture(iconCanvas(kind, color, 128, true)); texG.colorSpace = THREE.SRGBColorSpace;
    const im = new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, fog: false });
    const icon = new THREE.Sprite(im); icon.scale.setScalar(1.25); icon.position.y = 3.2; icon.renderOrder = 21; g.add(icon);
    const lab = textSprite(name, '#ffffff', { size: 0.34 }); lab.s.position.y = 2.5; g.add(lab.s);
    g.position.set(x, gy(x, z), z);
    scene.add(g);
    let t = Math.random() * 5, state = 'ready';
    return {
      obj: g,
      set(q) {
        if (q.state && q.state !== state) {
          state = q.state;
          g.visible = state !== 'hidden';
          im.map = state === 'cooldown' ? texG : tex; im.needsUpdate = true;
          bm.color.set(state === 'cooldown' ? 0x777777 : color); rm.color.set(state === 'cooldown' ? 0x777777 : color);
          bm.opacity = state === 'cooldown' ? 0.18 : 0.55;
        }
      },
      update(dt) {
        if (!g.visible) return;
        t += dt;
        icon.position.y = 3.2 + Math.sin(t * 2) * 0.15;
        ring.scale.setScalar(1.5 + Math.sin(t * 3) * 0.15);
        const d = Math.hypot(x - player.x, z - player.z);
        lab.s.visible = d < 45; icon.visible = d < 260;
        beam.scale.set(1 + d / 250, 1, 1 + d / 250);
        beam.visible = !eyeInBeam(x, z, 0.9 * (1 + d / 250));
      },
      remove() { scene.remove(g); for (const o of [bm, rm, tex, texG, im, ...lab.own]) o.dispose(); },
    };
  }
  /** The active mission's waypoint: beam + ring + bobbing arrow. */
  function waypointMarker() {
    const g = new THREE.Group();
    const bm = new THREE.MeshBasicMaterial({ color: 0xf2c418, map: beamTex, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
    const beam = new THREE.Mesh(beamGeo, bm); beam.position.y = 30; beam.scale.set(0.7, 1, 0.7); g.add(beam);
    const rm = new THREE.MeshBasicMaterial({ color: 0xf2c418, transparent: true, opacity: 0.9, depthWrite: false, fog: false });
    const ring = new THREE.Mesh(G.ring, rm); ring.position.y = 0.07; g.add(ring);
    const am = new THREE.MeshStandardMaterial({ color: 0xf2c418, emissive: 0xf2c418, emissiveIntensity: 0.6 });
    const arrow = new THREE.Mesh(G.cone, am); arrow.rotation.x = Math.PI; arrow.scale.set(0.7, 1.0, 0.7); g.add(arrow);
    g.visible = false; scene.add(g);
    let t = 0, r = 4;
    return {
      set(q) {
        if (q.visible !== undefined) g.visible = q.visible;
        if (q.x !== undefined) g.position.set(q.x, gy(q.x, q.z), q.z);
        if (q.r !== undefined) r = q.r;
        if (q.color) { bm.color.set(q.color); rm.color.set(q.color); am.color.set(q.color); am.emissive.set(q.color); }
      },
      update(dt) {
        if (!g.visible) return; t += dt; arrow.position.y = 3 + Math.sin(t * 3) * 0.3; arrow.rotation.y += dt * 2; ring.scale.setScalar(r * (1 + Math.sin(t * 4) * 0.04));
        beam.visible = !eyeInBeam(g.position.x, g.position.z, 0.63);
      },
      remove() { scene.remove(g); bm.dispose(); rm.dispose(); am.dispose(); },
    };
  }
  /** Minimal stand-in person for when the game passes no Human factory: same small API as people.js Human. */
  function fallbackHuman(look = {}) {
    const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
    part(body, G.box, look.pants ?? 0x2a2a2a, 0.34, 0.9, 0.24, 0, 0.45, 0);
    part(body, G.box, look.shirt ?? 0x777777, 0.42, 0.6, 0.26, 0, 1.2, 0);
    part(body, G.sph, look.skin ?? 0xe0ac86, 0.24, 0.27, 0.25, 0, 1.66, 0);
    part(body, G.sph, look.hair ?? 0x3b2616, 0.25, 0.12, 0.26, 0, 1.78, 0);
    if (look.hat) part(body, G.cyl, look.hat, 0.3, 0.08, 0.3, 0, 1.84, 0);
    let ph = 0;
    return {
      root, body,
      setPos(x, y, z, h) { root.position.set(x, y, z); if (h !== undefined) root.rotation.y = h; },
      update(dt, speed, pose) {
        ph += dt * (speed * 2.5 + 0.01);
        body.rotation.set(pose === 'down' ? -Math.PI / 2 : 0, 0, 0);
        body.position.set(0, pose === 'down' ? 0.2 : pose === 'sit' ? -0.4 : Math.abs(Math.sin(ph)) * 0.05 * Math.min(1, speed), pose === 'down' ? -0.9 : 0);
      },
      punch() {},
    };
  }

  function spawn(kind, p) {
    const b = B[kind];
    if (!b) { console.warn('[missions] unknown fx', kind); return dummy(); }
    try { return b(p || {}); } catch (e) { console.warn('[missions] fx failed', kind, e); return dummy(); }
  }
  function update(dt) {
    clock += dt;
    for (const u of updaters) u(dt, clock);
  }
  return { spawn, update, marker, waypointMarker, fallbackHuman, textSprite, has: k => !!B[k], kinds: Object.keys(B), glb, pinned: () => pins > 0,
    dispose() { scene.remove(fwLight); fwLight.dispose(); } };
}
