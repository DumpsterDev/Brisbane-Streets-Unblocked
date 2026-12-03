// Missions for Brisvegas Streets: the one entry point the game needs.
//
//   import { createMissions } from './missions/index.js';
//   const missions = createMissions(ctx);   // after the world, traffic and crime are built
//   missions.update(dt);                    // every frame, AFTER the camera update, BEFORE render
//   missions.drawMap(g, project, opts);     // in the minimap + big map drawing
//
// ctx (only scene, camera, player, W are required; everything else degrades gracefully):
//   scene, camera                 three.js
//   player                        {x, z, y, heading, speed, hp, money, riding, driving, down, dodgeT, kx, kz, vx, vz}
//   W                             world data from src/osm/data.js (surfaceAt, groundY, walkable, place, pointsOf, ...)
//   world                         {col} collision (resolve(p, r), addPoly, remove) for mission NPCs and the spawned bus
//   sfx                           the game's Sfx (audio.js): mission sounds + speechSynthesis fallback for lines
//   subtitle(text, secs, speak)   the game's subtitle (we pass speak = false and do the audio ourselves)
//   toast(text, secs)
//   makeHuman(look) -> Human      e.g. look => new Human(look, 1, false) from people.js (else a simple stand-in)
//   playerMesh() -> Object3D      the player's Human root (for the helmet and carried items)
//   firstPerson() -> bool         (optional) the camera is at the player's eyes (main.js POV): beams aren't drawn around it
//   cam                           the game's camera rig {yaw, pitch}: minigames turn the camera to the action
//   canvas                        renderer.domElement (drunk blur)
//   isPlaying() -> bool           false on the title screen / paused (keys are ignored then)
//   hurtPlayer(dmg, fromX, fromZ) / addMoney(n, reason)
//   gameHour() -> h / setGameHour(h)     Riverfire jumps to dusk
//   spawnDriveable(type, x, z, heading) -> car   (Route 199's bus) — else built from crime + makeVehicleMesh
//   crime, makeVehicleMesh, busDoors(car, open01), wanted() -> stars
//   roomDriveable(type, x, z, heading) -> car | null   online: the mission's vehicle as one of the room's (null: solo, spawnDriveable)
//   releaseDriveable()            online: the mission is done with it
//   sharedClock() -> bool         online: one sky for the room - setHour gives way (the mission says so nicely)
//   shareLine({ name, text, x, z, speaker, clip })   online: a line a mission person says, for the players near you
//   captureKeys: false            opt out of our capture-phase key listener and call missions.onKey(code, down) yourself
//   storage                       where the mission records live (localStorage-like; the game passes the save's shim, src/saveflow.js)
import { MissionSystem, payRange } from './core.js';
import { resolveWhere } from './locate.js';
import { MISSIONS } from './registry.js';
import { LINES, ROLES, WHO_PITCH } from './lines.js';
import { Voices } from '../voices.js';
import { varyText, familyOf } from '../variety.js';
import { createFx } from './fx.js';
import { createUI, fmtTime } from './ui.js';
import { createMissionAudio } from './audio.js';
import { drawIcon } from './icons.js';
import { spawnMissionVehicle } from './driveable.js';
import { wearMxHelmet } from '../mxhelmet.js';
import { MSG_WORLD } from '../sim/net.js';
import { SKY, SKY_STORM_R } from '../sim/worldnet.js';   // (online: the storm and Riverfire seen by everyone near - SKY 97)
import { showOf, shellsOf, SHOW_S } from './m_riverfire.js';
import { boltsOf, STORM_HAIL_S } from './m_storm.js';

const TALK_R = 3.2, HELLO_R = 10, CARD_CLOSE_R = 6;
const GPS_KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal'];
const GPS_LABEL = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='];
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ShiftLeft', 'ShiftRight', 'Space']);   // swallowed while a minigame pins you

function safeStorage() {
  try { const s = window.localStorage, k = '__msn_probe'; s.setItem(k, '1'); s.removeItem(k); return s; } catch { return null; }
}

export function createMissions(ctx) {
  const { scene, camera, player, W } = ctx;
  if (!scene || !camera || !player || !W) throw new Error('createMissions(ctx): ctx.scene, ctx.camera, ctx.player and ctx.W are required');
  const audio = createMissionAudio(ctx.sfx, () => player);
  const fx = createFx(ctx, audio);
  const ui = createUI();
  const col = ctx.world && ctx.world.col;
  const gy = (x, z) => (W.groundY ? W.groundY(x, z) : 0.12);
  const held = {};
  let now = 0, lastCtrl = -99, abandonAsk = -99, journal = false, gps = null, helmetH = null;
  if (!Voices.ready && !createMissions._voicesLoading) { createMissions._voicesLoading = true; Voices.load().catch(() => {}); }

  // ---------------------------------------------------------------- voice lines
  const saidAt = new Map();
  function speak(id) {
    const l = LINES[id];
    if (!l) return;
    if (now - (saidAt.get(id) ?? -99) < 2) return;
    saidAt.set(id, now);
    // (a hello said every time you walk past - Dazza's bucket, Jas's scooter - comes round in recorded versions:
    //  src/variety.js; a version is voiced by its own direction, registered by its words)
    const said = varyText(l.text), varied = said !== l.text, fam = familyOf(l.text);
    const text = varied ? said : Voices.textFor ? Voices.textFor(l.text) : l.text;
    const secs = Math.min(7, 1.6 + text.length * 0.055);
    const sub = `${l.who}: "${text}"`;
    if (ctx.subtitle) ctx.subtitle(sub, secs, false); else ui.subtitle(sub, secs);
    if (ctx.shareLine) shareLine(l.who, text, varied ? said : l.text, { who: l.who, role: l.role, female: (ROLES[l.role] || {}).gender === 'female' });
    const ac = ctx.sfx && ctx.sfx.ctx;
    // the giver's character voice (AI voice via the agent service, else their recorded take), else speech synthesis
    const r = ROLES[l.role] || {};
    if (ac && Voices.speak) { Voices.speak(ac, ctx.sfx.voiceBus || ctx.sfx.master || ac.destination, varied ? said : l.text, { who: l.who, role: l.role, female: r.gender === 'female', alog: { situation: fam ? 'variety:' + fam : 'mission line ' + id } }).then(ok => { if (!ok) tts(varied ? { ...l, text: said } : l); }); return; }
    tts(l);
  }
  /** online: a mission line for the players near you - over the one saying it (a mission person or a giver near you; else
   *  where you are), with its recorded take if it has one (src/voices.js clipFor: never rendered for them) */
  function shareLine(who, text, said, vo) {
    let sp = null, bd = 40;
    for (const n of npcs) { if (n.dead || n.name !== who) continue; const d = Math.hypot(n.x - player.x, n.z - player.z); if (d < bd) { bd = d; sp = n; } }
    try { ctx.shareLine({ name: who, text, x: sp ? sp.x : player.x, z: sp ? sp.z : player.z, speaker: sp, clip: Voices.clipFor ? Voices.clipFor(said, null, vo) : '' }); } catch { /* the online mode's own trouble */ }
  }
  function tts(l) {
    if (!ctx.sfx || !ctx.sfx.say) return;
    const r = ROLES[l.role] || {};
    try { ctx.sfx.say(l.text, { pitch: WHO_PITCH[l.who] || r.pitch || 1, rate: 1.05, female: r.gender === 'female' }); } catch { /* speech unavailable */ }
  }
  const helloOf = new Map(MISSIONS.map(d => [d.id, Object.keys(LINES).find(k => k.endsWith('_hello') && LINES[k].who === d.giver.name)]));

  // ---------------------------------------------------------------- mission NPCs (Human from people.js, or a stand-in)
  const npcs = new Set();
  const tmp = { x: 0, z: 0 };
  function makeNpc(o) {
    let h = null;
    try { h = ctx.makeHuman ? ctx.makeHuman(o.look || {}) : null; } catch (e) { console.warn('[missions] makeHuman failed', e); }
    if (!h) h = fx.fallbackHuman(o.look || {});
    if (o.twitch) h.twitch = 1;
    const look = o.look || {};
    if (o.look?.mx && (typeof process === 'undefined' || !process.versions?.node)) { try { wearMxHelmet(h, o.look); } catch { /* the box-man fallback has no head bone */ } }   // (the E-Bike Crew's Jaxon: src/mxhelmet.js; not under Node - the tests' fake DOM has no URL to load the lid from)
    scene.add(h.root);
    const n = { x: o.x, z: o.z, heading: o.heading || 0, pose: o.pose || 'idle', speed: 0, down: 0, visible: true, stuckT: 0, dead: false, name: o.name || '', h, _moved: false, sideT: 0, side: 1, look, mission: false };   // (mission: put there by a running mission - online, the others see them: src/main.js registerOnlineNpcs)
    n.moveTo = (tx, tz, sp, dt) => {
      const dx = tx - n.x, dz = tz - n.z, L = Math.hypot(dx, dz);
      if (n.down > 0 || L < 0.05) return L;
      let ux = dx / L, uz = dz / L;
      if (n.sideT > 0) { n.sideT -= dt; const ox = ux; ux = ux * 0.35 + uz * n.side; uz = uz * 0.35 - ox * n.side; const l2 = Math.hypot(ux, uz) || 1; ux /= l2; uz /= l2; }
      const step = Math.min(L, sp * dt);
      tmp.x = n.x + ux * step; tmp.z = n.z + uz * step;
      if (col && col.resolve) col.resolve(tmp, 0.35);
      let moved = 0;
      if (!W.walkable || W.walkable(tmp.x, tmp.z)) { moved = Math.hypot(tmp.x - n.x, tmp.z - n.z); n.x = tmp.x; n.z = tmp.z; }
      if (moved < step * 0.3) { n.stuckT += dt; if (n.sideT <= 0) { n.sideT = 0.9; n.side = Math.random() < 0.5 ? 1 : -1; } }
      else n.stuckT = Math.max(0, n.stuckT - dt * 0.5);
      n.speed = moved / Math.max(dt, 1e-3); n._moved = true;
      let dh = Math.atan2(dx, dz) - n.heading; while (dh > Math.PI) dh -= Math.PI * 2; while (dh < -Math.PI) dh += Math.PI * 2;
      n.heading += dh * Math.min(1, dt * 8);
      return Math.max(0, L - step);
    };
    n.face = (x, z) => { const th = Math.atan2(x - n.x, z - n.z); let dh = th - n.heading; while (dh > Math.PI) dh -= Math.PI * 2; while (dh < -Math.PI) dh += Math.PI * 2; n.heading += dh * 0.15; };
    n.place = (x, z, hd) => { n.x = x; n.z = z; if (hd !== undefined) n.heading = hd; };
    n.punch = () => { try { h.punch && h.punch(); } catch { /* optional */ } };
    n.remove = () => { if (n.dead) return; n.dead = true; if (h.dispose) h.dispose(); else scene.remove(h.root); npcs.delete(n); };   // (a Human: gone for good)
    n.set = () => n;
    n._update = dt => {
      if (!n._moved) n.speed = 0;
      n._moved = false;
      if (n.down > 0) n.down -= dt;
      const d = Math.abs(n.x - player.x) + Math.abs(n.z - player.z);
      h.root.visible = n.visible && d < 220;
      if (!h.root.visible) return;
      h.setPos(n.x, gy(n.x, n.z), n.z, n.heading);
      const pose = n.down > 0 ? 'down' : n.pose === 'sit' || n.pose === 'busk' ? n.pose : 'walk';
      if (d < 120) h.update(dt, n.speed, pose);
    };
    npcs.add(n);
    return n;
  }

  // ---------------------------------------------------------------- the environment the missions see
  function spawnDriveable(type, x, z, heading) {
    if (ctx.roomDriveable) { const v = ctx.roomDriveable(type, x, z, heading); if (v) return v; }   // (online: one of the room's vehicles - local cars can't be entered there)
    if (ctx.spawnDriveable) return ctx.spawnDriveable(type, x, z, heading);
    return spawnMissionVehicle(ctx, type, x, z, heading);   // parked on its real (rotated) footprint: ./driveable.js
  }
  const env = {
    W, player, keys: held,
    busRace: ctx.busRace || null,                        // the Bus Grand Prix (src/busrace.js): the race itself, run by m_race.js
    wins: () => Object.values(sys.progress.data.missions || {}).filter(r => r.wins > 0).length,   // jobs won (unlocks: m_race.js needs three)
    override: id => !!ctx.missionOverride?.(id),       // a try link: the job offered whatever its needs() says
    money: () => player.money || 0,                     // what you have (an entry fee: m_race.js)
    charge: (n, why) => { player.money = Math.max(0, (player.money || 0) - n); ctx.toast?.(`-$${n} · ${why}`, 2); },
    fx: { spawn: (k, p) => fx.spawn(k, p) },
    ui: { widget: (k, p) => ui.widget(k, p) },
    npc: o => { const n = makeNpc(o); n.mission = true; return n; },
    say: id => speak(id),
    toast: (t, s) => (ctx.toast ? ctx.toast(t, s) : ui.toast(t, s)),
    big: (t, s, c) => ui.big(t, s, c),
    sound: (n, o) => audio.play(n, o),
    hurt: (dmg, fx0, fz0) => { if (ctx.hurtPlayer) ctx.hurtPlayer(dmg, fx0 ?? player.x, fz0 ?? player.z); else player.hp = Math.max(0, player.hp - dmg); },
    dodging: () => (player.dodgeT || 0) > 0 || now - lastCtrl < 0.35,
    // SHOO (I / the SHOO button): you're waving the bird off the food now; offer it for s seconds (alert: a lunge is coming) - src/wildlife/food.js
    guarding: () => !!ctx.guarding?.(), offerGuard: (s, alert) => ctx.offerGuard?.(s, alert),
    pay: (n, why) => { if (ctx.addMoney) ctx.addMoney(n, why); else player.money = (player.money || 0) + n; audio.play('coin'); },
    hour: () => (ctx.gameHour ? ctx.gameHour() : 12),
    /** -> true: the hour is h now; false: online, the room keeps one clock for everyone - the mission goes on in its light (said once) */
    setHour: h => {
      if (ctx.sharedClock?.()) { if (now - (env._clockSaid ?? -99) > 60) { env._clockSaid = now; env.toast("Online, everyone shares one sky: the room's clock keeps the time, so this one plays in today's light.", 5); } return false; }
      if (ctx.setGameHour) ctx.setGameHour(h); return true;
    },
    get sharedClock() { return !!ctx.sharedClock?.(); },
    cameraInfo: () => {
      const d = camera.getWorldDirection(camera.userData._msnDir || (camera.userData._msnDir = camera.position.clone()));
      return { x: camera.position.x, y: camera.position.y, z: camera.position.z, fx: d.x, fy: d.y, fz: d.z, fov: camera.fov, aspect: camera.aspect };
    },
    get canDrive() { return !!(ctx.spawnDriveable || (ctx.crime && ctx.makeVehicleMesh)); },
    spawnDriveable,
    busDoors: (car, p) => { try { ctx.busDoors && ctx.busDoors(car, p); } catch { /* optional */ } },
    wanted: () => (ctx.wanted ? ctx.wanted() : (ctx.crime && ctx.crime.S && ctx.crime.S.wanted) || 0),
    busted: () => !!ctx.busted?.(),
    heat: (kind, n) => ctx.heat?.(kind, n),                 // (an offence on the player's record: src/crime.js crime(); the crew's antics, m_crew.js)
    wheelieOn: () => !!ctx.wheelieOn?.(),                   // (the player's wheelie is up: src/wheelie.js)
    canWheelie: !!ctx.wheelieOn,                            // (the game can wheelie; the headless tests can't: m_crew.js's minute is the game's only)
    get crew() { return ctx.crew || null; },                // (the e-bike kids who ride with you: src/streetlife/riders.js crew)
    giveBike: (x, z, ry, color, model) => ctx.giveBike?.(x, z, ry, color, model) || null,   // (a kid's e-bike lent to the player: src/delivery.js adoptKidBike)
    scooters: () => (typeof ctx.scooters === 'function' ? ctx.scooters() : ctx.scooters) || [],   // the parked scooters (m_first.js)
    /** online (the shared world, src/multiplayer/world.js): the sky everyone near sees - online(), tick(), time(), start({ op, seed, tick, x, z, dur }) (SKY 97) */
    sky: {
      online: () => !!(shared && shared.ready()),
      tick: () => (shared ? shared.tick() : 0),
      time: () => (shared ? shared.time() : 0),
      start: o => skyStart(o),
    },
    log: msg => { if (/threw|failed/.test(msg)) console.warn('[missions]', msg); },
  };

  // ---------------------------------------------------------------- the sky online (SKY 97, docs/online/SHARED_WORLD.md 4.4)
  // A mission player's storm or Riverfire show is everyone's: the mission sends its seed to the room (env.sky.start) and
  // draws its own; every other screen gets the event (on join too, from the room's log) and draws the same show from the
  // seed (m_riverfire.js showOf, m_storm.js boltsOf) on the world's clock: the same shells at the same ticks over the river
  // for the whole city, the same bolts for everyone within SKY_STORM_R of the park. The mission's own logic stays its
  // player's. skies: seed -> { op, seed, tick0, x, z, dur, own, show | bolts, h (the fx handle), ... }
  let shared = null, skyOff = null;
  const skies = new Map();
  function skyStart(o) {
    if (!shared || !shared.ready()) return false;
    const seed = o.seed >>> 0;
    shared.sky({ ...o, seed });
    if (o.op === SKY.stormEnd) { const k = skies.get(seed); if (k) endSky(k); return true; }
    skies.set(seed, skyEntry({ op: o.op, seed, tick: o.tick, x: o.x, z: o.z, dur: o.dur }, true));   // (its own: drawn by the mission, kept here for the dump)
    return true;
  }
  function skyEntry(ev, own) {
    const k = { op: ev.op, seed: ev.seed >>> 0, tick0: ev.tick, x: ev.x, z: ev.z, dur: ev.dur, own, from: ev.from || 0, h: null, li: 0, bi: -1, wa: 0, falls: false };
    if (k.op === SKY.fireworks) k.show = showOf(W, { x: k.x, z: k.z }, k.seed);
    else k.bolts = boltsOf(k.seed, k.x, k.z, k.dur);
    return k;
  }
  function endSky(k) { if (k.h) { try { k.h.remove(); } catch { /* */ } k.h = null; } skies.delete(k.seed); }
  /** SKY from the room: a show or a storm someone started (or its end) */
  function onSky(ev) {
    if (ev.refused) return;                                  // (mine, refused - another show is on: mine plays here only)
    if (ev.op === SKY.stormEnd) { const k = skies.get(ev.seed >>> 0); if (k && !k.own) endSky(k); return; }
    if (skies.has(ev.seed >>> 0)) return;                   // (one I have: my own, or a replay)
    if (ev.op !== SKY.storm && ev.op !== SKY.fireworks) return;
    skies.set(ev.seed >>> 0, skyEntry(ev, false));
  }
  /** every frame: the others' shows and storms on the world's clock */
  function updateSky(dt) {
    if (!skies.size) return;
    const t = shared && shared.ready() ? shared.time() : NaN;
    if (!(t === t)) return;
    for (const k of skies.values()) {
      const el = t - k.tick0 / 30;
      if (el > k.dur + 3) { endSky(k); continue; }
      if (k.own) continue;
      if (k.op === SKY.fireworks) {
        if (!k.h) { if (el < -6) continue; k.h = fx.spawn('fireworks', { launchers: k.show.river.launchers, falls: k.show.falls, cx: k.show.river.cx, cz: k.show.river.cz }); }
        const P = k.show.prog;
        while (k.li < P.length && P[k.li].t <= el) {
          const sh = P[k.li++];
          if (sh.burstAt < el - 0.5) continue;               // (burst before this screen had the show: a late joiner sees the rest)
          k.h.shell({ x: sh.x, z: sh.z, rise: sh.rise, height: sh.height, color: sh.color, color2: sh.color2, type: sh.type, size: sh.size });
          const d = Math.hypot(sh.x - player.x, sh.z - player.z);
          audio.play('launch', { x: sh.x, z: sh.z });
          later(sh.rise + d / 343, () => audio.play(sh.big ? 'boom_big' : 'boom', { x: sh.x, z: sh.z }));
        }
        if (k.show.falls && !k.falls && el > SHOW_S - 14) { k.falls = true; k.h.waterfall(12); }
        continue;
      }
      // a storm: drawn while this screen is within SKY_STORM_R of it (a little further to let go)
      const d = Math.hypot(player.x - k.x, player.z - k.z);
      if (!k.h && d < SKY_STORM_R && el >= 0) { k.h = fx.spawn('storm', { level: 0 }); k.bi = 0; while (k.bi < k.bolts.length && k.bolts[k.bi].t <= el) k.bi++; }
      else if (k.h && d > SKY_STORM_R + 50) { try { k.h.remove(); } catch { /* */ } k.h = null; continue; }
      if (!k.h) continue;
      k.wa += Math.sin(el * 0.13) * dt * 0.35;
      const gust = 3.2 + 2.6 * Math.max(0, Math.sin(el * 0.9) * Math.sin(el * 0.37 + 1));
      k.h.set({ level: Math.max(0, Math.min(1, el / 12)), hail: el > STORM_HAIL_S, windx: Math.cos(k.wa) * gust, windz: Math.sin(k.wa) * gust });
      while (k.bi < k.bolts.length && k.bolts[k.bi].t <= el) { const b = k.bolts[k.bi++]; k.h.strike(b.x, b.z); const r = Math.hypot(b.x - player.x, b.z - player.z); later(r / 343 + 0.05, () => audio.play('thunder', { x: b.x, z: b.z })); }
    }
  }
  const pending = [];   // [at, fn]: a sound a distance away, later (on the missions' own clock: no timers)
  function later(s, fn) { pending.push([now + s, fn]); }
  function runLater() { for (let i = pending.length - 1; i >= 0; i--) if (pending[i][0] <= now) { const f = pending[i][1]; pending.splice(i, 1); try { f(); } catch { /* */ } } }
  /** online on / off (main.js startOnline / onStopped): the sky follows the room's events, or goes */
  function attachShared(s) {
    if (skyOff) { skyOff(); skyOff = null; }
    for (const k of [...skies.values()]) endSky(k);
    shared = s || null;
    if (!shared) return;
    skyOff = shared.on(MSG_WORLD.SKY, onSky);
  }

  // ---------------------------------------------------------------- system + givers
  const locs = new Map(MISSIONS.map(d => [d.id, resolveWhere(W, d)]));
  for (const [id, l] of locs) for (const [k, r] of Object.entries(l)) if (!r.ok) console.warn(`[missions] ${id}.${k} did not resolve (${r.src}); the mission is disabled`);
  const sys = new MissionSystem({ defs: MISSIONS, env, storage: ctx.storage !== undefined ? ctx.storage : safeStorage(), locate: (spec, def, key) => locs.get(def.id)[key] });
  // (the ones a player is offered: a hidden one - the First Ride, m_first.js - has no giver and isn't in the journal / GPS keys)
  const LISTED = MISSIONS.filter(d => !d.hidden);
  const givers = [];
  for (const def of LISTED) {
    const g = sys.giver(def.id);
    if (!g || !g.ok) continue;
    const npc = makeNpc({ look: def.giver.look, x: g.x, z: g.z, heading: 0, pose: def.giver.pose || 'idle', name: def.giver.name });
    const mk = fx.marker({ x: g.x, z: g.z, color: def.color, kind: def.icon, name: def.giver.name });
    givers.push({ def, x: g.x, z: g.z, label: g.label || def.where.giver.label || '', npc, marker: mk, helloAt: -999, state: 'ready' });
  }
  const giverOf = id => givers.find(g => g.def.id === id);
  // Other features' givers (addGiver below: the Brisbane Metro's code-giver, src/metro/unlock.js): the same person, beam,
  // prompt and map icon as a mission giver, but E is theirs (onTalk) - no mission card, no mission system
  const extras = [];
  function addGiver(o) {
    const npc = makeNpc({ look: o.look || {}, x: o.x, z: o.z, heading: o.heading || 0, pose: o.pose || 'idle', name: o.name });
    const marker = fx.marker({ x: o.x, z: o.z, color: o.color, kind: o.icon, name: o.name });
    const g = { extra: true, o, x: o.x, z: o.z, npc, marker, helloAt: -999 };
    extras.push(g);
    return { remove() { const i = extras.indexOf(g); if (i >= 0) extras.splice(i, 1); marker.remove(); npc.remove(); }, get npc() { return npc; }, x: o.x, z: o.z };
  }
  const wp = fx.waypointMarker();
  const objEl = document.getElementById('objective');

  sys.on((ev, a, m) => {
    if (ev === 'start') {
      ui.card(null); gps = null;
      audio.play('accept');
      ui.big(a.def.title.toUpperCase(), 2.2);
      if (objEl) objEl.style.visibility = 'hidden';
    } else if (ev === 'end') {
      const res = a;
      if (!res.quiet) { ui.result(res); audio.play(res.ok ? 'pass' : 'fail'); }   // (quiet: a `yields` job stepping aside, core.js stepAside)
      if (res.ok && ctx.toast) ctx.toast(`+$${res.total}  ·  ${res.title}`, 3);
      wp.set({ visible: false });
      ui.hideHud();
      if (objEl) objEl.style.visibility = '';
      abandonAsk = -99;
      try { ctx.releaseDriveable?.(); } catch { /* online's own trouble */ }   // (online: the mission's vehicle is an ordinary one of the room's now)
      refreshHelmet();
    }
  });

  // ---------------------------------------------------------------- helmet cosmetic (unlocked by Swooping Season)
  function refreshHelmet() {
    const want = sys.progress.has('helmet') && sys.progress.pref('helmet') !== false && !(sys.run && sys.run.def.id === 'magpie');
    if (want && !helmetH) helmetH = fx.spawn('helmet', {});
    if (!want && helmetH) { helmetH.remove(); helmetH = null; }
  }
  refreshHelmet();

  // ---------------------------------------------------------------- list / journal / GPS
  function rows() {
    return LISTED.map((def, i) => {
      const g = giverOf(def.id);
      return { key: GPS_LABEL[i] || '', def, status: sys.status(def.id), rec: sys.progress.rec(def.id), where: g ? g.label : 'unavailable', range: payRange(def), gps: gps === def.id };
    });
  }
  function showList() {
    const rs = rows(), P = sys.progress;
    ui.list(rs, {
      earned: P.data.earned, done: rs.filter(r => r.rec.wins).length,
      stats: `Missions passed: ${rs.reduce((a, r) => a + r.rec.wins, 0)} · Helmet: ${P.has('helmet') ? `unlocked (U: ${P.pref('helmet') === false ? 'off' : 'on'})` : 'locked (win Swooping Season)'}`,
      foot: `${GPS_LABEL.slice(0, LISTED.length).join(' ')}: set GPS to that mission · walk into a beam and press E · J journal · X twice abandons a mission`,
      onPick: id => setGps(id),
    });
  }
  function setGps(id) { gps = gps === id ? null : id; if (bigMapOpen() || journal) showList(); if (gps) ui.big(`GPS: ${sys.byId.get(id).title}`, 1.2, '#9fe38b'); }
  const bigmap = document.getElementById('bigmap');
  const bigMapOpen = () => !!bigmap && !bigmap.classList.contains('hidden');
  if (bigmap) new MutationObserver(() => { if (bigMapOpen() || journal) showList(); else ui.list(null); }).observe(bigmap, { attributes: true, attributeFilter: ['class'] });

  // ---------------------------------------------------------------- input (capture phase, so we can swallow keys a minigame uses)
  const consumed = new Set();
  const isPlaying = () => (ctx.isPlaying ? ctx.isPlaying() : true);
  function nearestGiver(r) {
    let best = null, bd = r;
    for (const g of givers) { const d = Math.hypot(g.x - player.x, g.z - player.z); if (d < bd) { bd = d; best = g; } }
    for (const g of extras) { const d = Math.hypot(g.x - player.x, g.z - player.z); if (d < bd) { bd = d; best = g; } }
    return best;
  }
  function accept(id) { if (sys.start(id)) refreshHelmet(); else ui.card(null); }
  function handleKey(code, down, repeat) {
    if (!down) { const run = sys.run; if (run) sys.key(code, false); return consumed.has(code); }
    if (repeat) return consumed.has(code);            // auto-repeat: keep swallowing a held key we took, never re-trigger
    if (ui.resultOpen && (code === 'KeyE' || code === 'Enter' || code === 'NumpadEnter')) { ui.result(null); return true; }
    if (bigMapOpen() || journal) {
      const i = GPS_KEYS.indexOf(code);
      if (i >= 0 && i < LISTED.length) { setGps(LISTED[i].id); return true; }
    }
    if (bigMapOpen()) return false;
    if (code === 'KeyJ') { journal = !journal; if (journal) showList(); else ui.list(null); return true; }
    if (code === 'KeyU' && sys.progress.has('helmet')) { sys.progress.pref('helmet', sys.progress.pref('helmet') === false); refreshHelmet(); ui.big(helmetH ? 'HELMET ON' : 'HELMET OFF', 0.9); if (journal) showList(); return true; }
    if (sys.run) {
      if (sys.key(code, true)) return true;
      if (fx.pinned() && MOVE_KEYS.has(code)) return true;
      if ((code === 'KeyX' || code === 'Backspace') && !(sys.run.def.yields && player.driving)) {   // (the welcome ride leaves X to the indicators in a car)
        if (now - abandonAsk < 2.5) sys.abandon();
        else { abandonAsk = now; ui.big('Press X again to abandon the mission', 1.8, '#ff8a7a'); }
        return true;
      }
      return false;
    }
    if (ui.cardOpen) {
      if (code === 'KeyE') { const id = ui.cardId; if (sys.status(id).state === 'ready') accept(id); else ui.card(null); return true; }
      if (code === 'KeyX' || code === 'Backspace') { ui.card(null); return true; }
    }
    if (code === 'KeyE' && !player.driving && !player.riding && !(player.down > 0)) {
      const g = nearestGiver(TALK_R);
      if (g && g.extra) { if (!sys.run) { audio.play('click'); g.o.onTalk?.(); } return true; }
      if (g) { openCard(g); return true; }
    }
    return false;
  }
  function openCard(g) {
    ui.card({ def: g.def, status: sys.status(g.def.id), rec: sys.progress.rec(g.def.id), range: payRange(g.def), where: g.label });
    audio.play('click');
  }
  const onKeyDown = e => {
    held[e.code] = true;
    if (e.code === 'ControlLeft' || e.code === 'ControlRight') lastCtrl = now;
    if (!isPlaying() && !bigMapOpen()) return;
    if (handleKey(e.code, true, e.repeat)) { consumed.add(e.code); e.preventDefault(); e.stopImmediatePropagation(); }
  };
  const onKeyUp = e => {
    held[e.code] = false;
    if (handleKey(e.code, false)) { consumed.delete(e.code); e.preventDefault(); e.stopImmediatePropagation(); }
  };
  const onMouse = e => { if (e.button === 0 && sys.run && isPlaying() && document.pointerLockElement) sys.key('Mouse0', true); };
  const onBlur = () => { for (const k in held) held[k] = false; };
  if (ctx.captureKeys !== false) {
    addEventListener('keydown', onKeyDown, true);
    addEventListener('keyup', onKeyUp, true);
    addEventListener('mousedown', onMouse, true);
    addEventListener('blur', onBlur);
  }

  // ---------------------------------------------------------------- per frame
  let statusT = 0, hudT = 0;
  const hudInfo = { title: '', icon: '', color: '', dist: null, dir: '', wpLabel: '' };
  function update(dt) {
    now += dt;
    if (sys.run) sys.update(dt);
    for (const n of npcs) n._update(dt);
    if (skies.size || pending.length) { updateSky(dt); runLater(); }   // (online: the others' storm and show - SKY)
    fx.update(dt);
    const run = sys.run;
    // givers: markers, facing, hello lines, prompt
    statusT -= dt;
    const refresh = statusT <= 0;
    if (refresh) statusT = 0.25;
    let near = null, nd = TALK_R;
    for (const g of givers) {
      if (refresh) {
        const st = sys.status(g.def.id);
        g.state = st.state; g.left = st.left;
        g.marker.set({ state: run ? 'hidden' : st.state === 'cooldown' ? 'cooldown' : st.state === 'locked' ? 'hidden' : 'ready' });
        g.npc.visible = !(run && run.def === g.def && !g.def.keepGiver);
      }
      g.marker.update(dt);
      const d = Math.hypot(g.x - player.x, g.z - player.z);
      if (d < 12 && !(run && run.def === g.def)) g.npc.face(player.x, player.z);
      if (!run && d < HELLO_R && g.state === 'ready' && now - g.helloAt > 90) { g.helloAt = now; const hid = helloOf.get(g.def.id); if (hid) speak(hid); }
      if (!run && d < nd) { nd = d; near = g; }
      if (gps === g.def.id && d < 8) gps = null;
    }
    // other features' givers (addGiver)
    for (const g of extras) {
      g.marker.set({ state: run ? 'hidden' : 'ready' });
      g.marker.update(dt);
      const d = Math.hypot(g.x - player.x, g.z - player.z);
      if (d < 12) g.npc.face(player.x, player.z);
      if (!run && d < HELLO_R && now - g.helloAt > 90) { g.helloAt = now; g.o.onHello?.(); }
      if (!run && d < HELLO_R) g.o.onNear?.(d, dt);   // (hanging about by them: their mutters - src/metro/unlock.js)
      if (!run && d < nd) { nd = d; near = g; }
    }
    // prompt / card
    if (ui.cardOpen) {
      const g = giverOf(ui.cardId);
      if (!g || Math.hypot(g.x - player.x, g.z - player.z) > CARD_CLOSE_R || run) ui.card(null);
      else if (refresh) openCard(g);
      ui.prompt('');
    } else if (near && near.extra && !player.driving && !player.riding) {
      ui.prompt(`<b>E</b> ${near.o.name} · ${near.o.prompt ? near.o.prompt() : near.o.title}`, near.o.icon, near.o.color);
    } else if (near && !player.driving && !player.riding) {
      const t = near.state === 'ready' ? `<b>E</b> ${near.def.giver.name} · ${near.def.title}` : near.state === 'cooldown' ? `${near.def.giver.name}: back in ${fmtTime(near.left)}` : `${near.def.title}: unavailable`;
      ui.prompt(t, near.def.icon, near.def.color);
    } else ui.prompt('');
    // mission HUD + waypoint
    if (run) {
      const w = run.hud.waypoint;
      let dist = null, dir = '';
      if (w) {
        dist = Math.hypot(w.x - player.x, w.z - player.z);
        dir = COMPASS[Math.round(((Math.atan2(w.x - player.x, -(w.z - player.z)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8];
        wp.set({ visible: true, x: w.x, z: w.z, r: w.r, color: w.color || (w.road ? 0xd7262e : 0xf2c418) });
      } else wp.set({ visible: false });
      hudT -= dt;
      if (hudT <= 0) { hudT = 0.1; hudInfo.title = run.def.title; hudInfo.icon = run.def.icon; hudInfo.color = run.def.color; hudInfo.dist = dist; hudInfo.dir = dir; hudInfo.wpLabel = w && w.label; ui.hud(run.hud, hudInfo); }
    }
    wp.update(dt);
    ui.update(dt);
  }

  // ---------------------------------------------------------------- map markers
  const star = (g, x, y, r, fill) => {
    g.beginPath();
    for (let k = 0; k < 10; k++) { const a = k / 10 * Math.PI * 2 - Math.PI / 2, rr = k % 2 ? r * 0.45 : r; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
    g.closePath(); g.fillStyle = fill; g.fill(); g.lineWidth = 1.5; g.strokeStyle = '#000'; g.stroke();
  };
  /**
   * Draw mission markers onto a 2D map canvas.
   *   project(x, z) -> [px, py]   world metres to canvas pixels (include any rotation / scale / scroll)
   *   opts.big        big map: all givers with names, bigger icons
   *   opts.clip       {cx, cy, r}: the round minimap; the waypoint / GPS target is clamped to its edge
   *   opts.scale      px per metre (optional, sizes blips on zoomed maps)
   * Call it after drawing the map, in canvas pixel space (no transform left on g).
   */
  function drawMap(g, project, opts = {}) {
    const big = !!opts.big, clip = opts.clip || null;
    const clamp = (px, py) => {
      if (!clip) return [px, py, false];
      const dx = px - clip.cx, dy = py - clip.cy, d = Math.hypot(dx, dy), r = clip.r - 9;
      return d > r ? [clip.cx + dx / d * r, clip.cy + dy / d * r, true] : [px, py, false];
    };
    const inClip = (px, py) => !clip || Math.hypot(px - clip.cx, py - clip.cy) < clip.r - 4;
    g.save();
    const run = sys.run;
    if (run) {
      // a course (the Bus Grand Prix): the lap as a line, the whole of it on the big map, what fits on the minimap
      const P = run.hud.path;
      if (P && P.length > 2) {
        g.beginPath();
        const step = big ? 1 : 2;
        for (let i = 0; i < P.length; i += step) { const [px, py] = project(P[i][0], P[i][1]); if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); }
        g.lineWidth = big ? 5 : 3; g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineJoin = 'round'; g.stroke();
        g.lineWidth = big ? 3 : 1.8; g.strokeStyle = '#ffd166'; g.stroke();
      }
      for (const b of run.hud.blips || []) {
        const [px, py] = project(b.x, b.z);
        if (!inClip(px, py)) continue;
        g.beginPath(); g.arc(px, py, big ? 6 : 3.4, 0, Math.PI * 2); g.fillStyle = b.color || '#fff'; g.fill(); g.lineWidth = 1.2; g.strokeStyle = '#000'; g.stroke();
        if (big && b.label) { g.font = 'bold 12px Arial'; g.textAlign = 'center'; g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.lineWidth = 3; g.strokeText(b.label, px, py - 9); g.fillText(b.label, px, py - 9); }
      }
      const w = run.hud.waypoint;
      if (w) {
        const [x0, y0] = project(w.x, w.z), [px, py, edge] = clamp(x0, y0);
        star(g, px, py, big ? 12 : edge ? 6 : 7, w.road ? '#ff4a4a' : '#f2c418');
        if (big && w.label) { g.font = 'bold 14px Arial'; g.textAlign = 'center'; g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.lineWidth = 4; g.strokeText(w.label, px, py - 16); g.fillText(w.label, px, py - 16); }
      }
    } else {
      for (const gv of extras) {
        const [px, py] = project(gv.x, gv.z);
        if (!inClip(px, py)) continue;
        drawIcon(g, gv.o.icon, px, py, big ? 13 : 8, gv.o.color, {});
        if (big) { g.font = 'bold 13px Arial'; g.textAlign = 'center'; g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.85)'; g.fillStyle = '#fff'; g.strokeText(gv.o.title, px, py + 27); g.fillText(gv.o.title, px, py + 27); }
      }
      for (const gv of givers) {
        if (gv.state === 'locked') continue;
        let [px, py] = project(gv.x, gv.z), edge = false;
        const target = gps === gv.def.id;
        if (!inClip(px, py)) { if (!target) continue; [px, py, edge] = clamp(px, py); }
        const r = big ? 13 : edge ? 7 : 8;
        if (target) { g.beginPath(); g.arc(px, py, r + 4 + Math.sin(now * 6) * 1.5, 0, Math.PI * 2); g.lineWidth = 2.5; g.strokeStyle = '#9fe38b'; g.stroke(); }
        drawIcon(g, gv.def.icon, px, py, r, gv.def.color, { grey: gv.state === 'cooldown' });
        if (big) {
          g.font = 'bold 13px Arial'; g.textAlign = 'center'; g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.85)'; g.fillStyle = gv.state === 'cooldown' ? '#bbb' : '#fff';
          const t = gv.def.title + (gv.state === 'cooldown' ? ` (${fmtTime(gv.left)})` : '');
          g.strokeText(t, px, py + r + 14); g.fillText(t, px, py + r + 14);
        }
      }
    }
    g.restore();
  }

  function dispose() {
    removeEventListener('keydown', onKeyDown, true); removeEventListener('keyup', onKeyUp, true); removeEventListener('mousedown', onMouse, true); removeEventListener('blur', onBlur);
    if (sys.run) sys.abandon();
    for (const g of givers) { g.marker.remove(); g.npc.remove(); }
    for (const g of extras.splice(0)) { g.marker.remove(); g.npc.remove(); }
    wp.remove(); if (helmetH) helmetH.remove();
    ui.dispose(); fx.dispose?.();
  }

  return {
    update, drawMap, dispose,
    /** Manual key routing when ctx.captureKeys === false: returns true if the missions used the key. */
    onKey: (code, down = true) => { if (down) { held[code] = true; if (code === 'ControlLeft' || code === 'ControlRight') lastCtrl = now; } else held[code] = false; const c = handleKey(code, down, false); if (down && c) consumed.add(code); return c; },
    get active() { return !!sys.run; },
    get current() { return sys.run ? sys.run.def.id : null; },
    start: id => { const ok = sys.start(id); refreshHelmet(); return ok; },
    abandon: () => sys.abandon(),
    status: id => sys.status(id),
    list: () => rows().map(r => ({ id: r.def.id, title: r.def.title, state: r.status.state, left: r.status.left, best: r.rec.best, wins: r.rec.wins, x: giverOf(r.def.id)?.x, z: giverOf(r.def.id)?.z, where: r.where })),
    setGps, get gps() { return gps; },
    sys, fx, ui, givers,
    /** online: the shared world to follow the sky with (main.js), or null back to solo */
    attachShared,
    /** another feature's giver (see extras above): { name, title, icon, color, look, x, z, heading, prompt(), onTalk(), onHello(), onNear(d, dt) } -> { remove } */
    addGiver,
    /** the line a giver says, in the subtitle with their voice */
    say: (who, text, role) => { const sub = `${who}: "${text}"`; if (ctx.subtitle) ctx.subtitle(sub, Math.min(7, 1.6 + text.length * 0.055), false); else ui.subtitle(sub); const ac = ctx.sfx && ctx.sfx.ctx; if (ac && Voices.speak) Voices.speak(ac, ctx.sfx.voiceBus || ctx.sfx.master || ac.destination, text, { who, role }).then(ok => { if (!ok) tts({ text, who, role }); }); else tts({ text, who, role }); },
    /** the mission NPCs about now (src/bodies.js: solid like everyone else) */
    get npcs() { return npcs; },
  };
}
