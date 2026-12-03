// AI NPCs. The GAME decides the facts (who saw what, how fast, how close); the agent service in ai/ decides how each
// person feels and words it (hosted Qwen3.5-9B on Together AI, or a local llama-server), remembers it (SQLite) and
// voices it (Gemini TTS, cached). Without the service everyone still works: stock lines and the browser's voice.
//   start it:  ai\start_ai.cmd   (or: cd BrisbaneStreets && python -m uvicorn ai.api.main:app --port 8000)
// This file: Mick (npc_mick_001), a grumpy 52-year-old tradie on the Adelaide Street footpath by King George Square,
// plus the entry point main.js uses. Everyone else in the city: src/cityai.js. Shared plumbing: src/agentlink.js.
// Mick follows the same rules as the crowd: what he perceives comes from src/senses.js (no seeing through walls or
// decks), everything he says goes through the speech scheduler (src/speech.js) on the game clock, and a reply that is
// no longer current (a newer interaction, he's down, the player walked off or respawned) is dropped, not said late.
import * as THREE from '../vendor/three/three.module.js';
import { Human } from './people.js';
import { createAgentLink, carGap, directionFacts } from './agentlink.js';
import { createCityAI, MIC, BYE } from './cityai.js';
import { Speech, PRIO } from './speech.js';
import { perceive as sense, sightBlocked, EYE } from './senses.js';
import { knownIdentity } from './npc/identity.js';
import { GETUP } from './combat.js';
import { TALK, afterAnswer, thinkingText } from './talk.js';
import { StreetLines } from './streetlines.js';
import { NAMED, NAMED_WHY, MICK_BEAT, MICK_PIN, mickRest, namedSpot } from './sim/named.js';
import { createNamedLease, followRelay } from './multiplayer/namedlease.js';

const MICK = { id: 'npc_mick_001', name: 'Mick', look: { skin: 0xd6a07a, hair: 0x8f877d, shirt: 0xff7b1a, pants: 0x27344d, shoes: 0x5a4030, hivis: true, hairStyle: 'short', beard: true } };
const OFFLINE = {   // the service is down: still a person, just less chatty
  dangerous_driving: ['Oi! Slow down, ya bloody idiot!', 'Watch it, mate!', 'Jesus! You nearly cleaned me up!'],
  player_hit_npc: ['Oi! What the hell, mate?!'], player_approached: ['You again?'], conversation: ['Dunno, mate.', 'Leave it, mate.'],
};
const MICK_VOICE = { lang: 'en-AU', pitch: 0.8, rate: 1.05 };
const TALK_RANGE = 14;                  // m: walk further than this and the conversation with him is over
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createNpcAI(ctx) {
  window.__THREE = THREE;                 // agentlink.js builds the talking mouths with it
  const link = createAgentLink({ player: ctx.player, subtitle: ctx.subtitle, sfx: ctx.sfx, toast: ctx.toast, speech: ctx.speech || Speech, playthroughId: ctx.playthroughId });
  const mick = createMick({ ...ctx, link, situation: () => city?.situation?.() || [] });
  let city = null;
  try { city = createCityAI({ ...ctx, link }); } catch (err) { console.error('city AI NPCs failed to start', err); }
  // what you said out loud: to whoever is in the cone in front of you (your words over your head first)
  function say(text) {
    text = String(text || '').trim();
    if (!text) return;
    if (link.typing || ctx.player.driving || ctx.player.riding) return;
    ctx.subtitle?.(`You: "${text}"`, 2.4, false, null, { key: 'player', prio: PRIO.convo });
    const t = api.voiceTarget();
    if (!t) { ctx.toast?.('Nobody in front of you heard that: face them (within 9 m)', 2.6); return; }
    try { link.onPlayerSaid?.(text); } catch { /* the online mode's own trouble */ }   // (online: the players near you see what you said)
    if (t.kind === 'mick') mick.say(text); else city?.talk({ voice: true, text, target: t.c });
  }
  let liveSub = null;
  function heard(text) {                                  // your words as you say them, over your head
    if (!text) { liveSub?.end(0); liveSub = null; return; }
    liveSub = ctx.subtitle?.(`You: "${text}…"`, 8, false, null, { key: 'player', prio: PRIO.convo }) || liveSub;
  }
  const api = {
    get typing() { return link.typing; },
    get online() { return link.online; },
    link, city, mick: mick.m, human: mick.h, beat: mick.beat, speech: link.speech,
    mickCtl: mick,   // (online: his lease, relay and presenter - src/sim/named.js NAMED.mick)
    prompt() { return mick.prompt() || city?.prompt() || ''; },
    talk() { return !link.typing && (mick.talk() || !!city?.talk()); },     // T: Mick if he's the one in front of you
    /** who would hear you if you talked out loud now: Mick or anyone in the cone in front of you -> { name, x, z, h } | null */
    voiceTarget() {
      const mk = mick.inCone(), ct = city?.micTarget;
      const dm = mk ? Math.hypot(mick.m.x - ctx.player.x, mick.m.z - ctx.player.z) : Infinity;
      const dc = ct ? Math.hypot(ct.o.x - ctx.player.x, ct.o.z - ctx.player.z) : Infinity;
      if (dm <= dc && mk) return { kind: 'mick', name: 'Mick', x: mick.m.x, z: mick.m.z, h: mick.h };
      return ct ? { kind: 'city', c: ct.c, name: ct.name, x: ct.o.x, z: ct.o.z, h: ct.o.h } : null;
    },
    /** hold U: say it out loud to whoever is in front of you (Mick, or anyone in the cone); let go to send it */
    pushToTalk(down) {
      if (!down) return link.mic.mode === 'ptt' ? link.mic.stop() : false;
      if (link.typing || ctx.player.driving || ctx.player.riding) return false;
      return link.mic.start('ptt', { onText: say, onHeard: heard });
    },
    /** L: the open mic on / off: just talk, each sentence goes to whoever is in front of you then */
    openMic(on = link.mic.mode !== 'open') {
      if (!on) { link.mic.stop(); ctx.toast?.('Open mic off', 1.4); return false; }
      return link.mic.start('open', { onText: say, onHeard: heard });
    },
    get micMode() { return link.mic.mode; },
    update(dt) { link.update(dt); mick.update(dt); city?.update(dt); link.animateTalkers(dt); },   // mouths last: after every mixer
    // hooks main.js calls when the player does something to someone
    onPunch: p => city?.onPunch(p),
    onGiveMoney: (c, amount) => city?.onGiveMoney(c, amount),
    /** the player respawned (main.js respawn): pending replies, conversations and NPC lines from before are stale */
    onRespawn() { link.onRespawn(); mick.onRespawn(); city?.onRespawn?.(); },
    debugNearMiss: (...a) => mick.debugNearMiss(...a),
  };
  return api;
}

function createMick(ctx) {
  const { scene, player, W, groundY, link } = ctx;
  const SP = ctx.speech || link.speech || Speech;          // the speech scheduler and its game clock
  const env = { W, col: ctx.col || null, decks: ctx.decks || null };   // what blocks a line of sight (src/senses.js)
  let clock = 0;

  const h = new Human(MICK.look, 1.03, true);
  scene.add(h.root);
  const bone = n => h.glb?.root.getObjectByName(n) || null;
  const head = bone('head'), neck = bone('neck');
  // his beat: 36 m of Adelaide Street footpath along the square (falls back to the nearest road to the spawn)
  const sp = ctx.spawn;
  const road = W.nearestNamedRoad?.(sp.x, sp.z, 'Adelaide Street', 220) || W.nearestRoad(sp.x, sp.z, 80, true);
  const beat = [];
  if (road) {
    const toSq = Math.sign((sp.x - road.x) * road.nx + (sp.z - road.z) * road.nz) || 1;
    for (const s of [-18, 18]) {
      let x = road.x + road.dirx * s + road.nx * toSq * (road.half + 2.2), z = road.z + road.dirz * s + road.nz * toSq * (road.half + 2.2);
      const w = W.snapWalkable?.(x, z, 8, {}, false); if (w) { x = w.x; z = w.z; }
      beat.push({ x, z });
    }
  } else beat.push({ x: sp.x + 6, z: sp.z }, { x: sp.x - 6, z: sp.z });
  // (the pinned beat - src/sim/named.js MICK_BEAT, the same on every screen and in the room - when the one found here agrees)
  if (beat.length === 2 && MICK_BEAT.every((q, i) => Math.hypot(q[0] - beat[i].x, q[1] - beat[i].z) < MICK_PIN)) for (let i = 0; i < 2; i++) { beat[i].x = MICK_BEAT[i][0]; beat[i].z = MICK_BEAT[i][1]; }
  const pinned = beat.length === 2 && beat[0].x === MICK_BEAT[0][0] && beat[1].z === MICK_BEAT[1][1];
  const m = { x: beat[0].x, z: beat[0].z, heading: 0, leg: 1, state: 'walk', stateT: 0, look: null, gesture: null, gestureT: 0,
              stepX: 0, stepZ: 0, stepT: 0, lastApproach: -99, lastEvent: -99, talking: false, cooldown: 0,
              vx: 0, vz: 0, chat: null };   // (vx, vz: his walk, eased up and down; chat: you're talking to him, src/talk.js)
  knownIdentity(m, 'mick');                // his fixed id (npc_mick_001): his memories in the agent service stay his
  const face = (x, z) => { m.heading = Math.atan2(x - m.x, z - m.z); };
  // turning to something at a person's pace (src/osm/peds.js TURN: eased, at most 4.4 rad/s), not snapped round
  const turnTo = (x, z, dt, rate = 4.4) => {
    const want = Math.atan2(x - m.x, z - m.z), d = Math.atan2(Math.sin(want - m.heading), Math.cos(want - m.heading));
    m.heading += Math.max(-rate * dt, Math.min(rate * dt, d * Math.min(1, dt / 0.13)));
  };
  const lineLive = l => !!l && typeof l.live === 'function' && l.live();
  const where = () => m;
  const eyeY = () => groundY(m.x, m.z) + EYE;
  const eyes = () => ({ x: m.x, z: m.z, y: eyeY(), heading: m.heading });

  // ------------------------------------------------------------------ is a reply still current?
  // gen: every new interaction with him (an event, the player saying something) makes older replies stale; epoch: the
  // player respawned. Stamped when the service is asked, checked when the answer is due and right before it's heard.
  let gen = 0, epoch = 0;
  const stampNow = () => ({ gen, epoch, down: m.state === 'down' });
  const staleWhy = st => (st.epoch !== epoch ? 'respawned' : st.gen !== gen ? 'superseded' : !st.down && m.state === 'down' ? 'down' : '');

  // ------------------------------------------------------------------ speaking
  function say(text, r, secs, { prio = PRIO.urgent, valid = null } = {}) {
    return link.sayLine({ name: MICK.name, text, follow: where, r: r ? { voice: MICK_VOICE, ...r } : { voice: MICK_VOICE, emotion: 'angry', intensity: 0.8 },
                          secs, speaker: h, key: MICK.id, prio, valid });
  }
  function gesture(g, secs = 2.2) {
    if (!g || g === 'none') return;
    m.gesture = g; m.gestureT = secs;
    if (!h.glb) return;
    if (h.gesture?.(g)) return;  // src/people.js: the body-language clips (a real point, shrug, nod, facepalm...)
    if (g === 'wave') h.play1('Wave');
    else if (g === 'hands_up' || g === 'step_back') h.play1('Hurt');
    else if (g === 'point') {   // (an older rig: the punch clip held at full reach reads as an angry jab of the finger)
      h.play1('Punch'); const a = h.glb.actions.Punch;
      if (a) { a.time = a.getClip().duration * 0.45; a.paused = true; h.oneShotT = secs; SP.after(secs, () => { a.paused = false; }); }
    }
  }
  function react(r, target, o = {}) {
    if (!r) return false;
    if (target) m.look = target;                        // (he turns to it at a person's pace: update)
    m.state = 'react'; m.stateT = r.intent === 'ignore' ? 2 : 7;
    const said = r.speech ? say(r.speech, r, undefined, o) : false;
    gesture(r.gesture);
    if (r.action === 'walk_away') m.stateT = 3;
    return said;
  }

  // ------------------------------------------------------------------ agent service
  const place = () => (W.placeName?.(m.x, m.z) || '').split(',')[0];
  const gameTime = () => { const hm = ctx.gameHour?.() ?? 12; return `${String(Math.floor(hm)).padStart(2, '0')}:${String(Math.floor((hm % 1) * 60)).padStart(2, '0')}`; };
  async function sendEvent(type, facts, perc, target) {
    gen++;                                  // a newer interaction: whatever was still coming from before is stale
    const st = stampNow();
    const request_id = link.rid('req');
    const body = { request_id, event: { event_id: link.rid('evt'), type, timestamp: Date.now() / 1000, location: place(), actor: { type: 'player', id: link.playerId }, facts },
                   witnesses: [{ npc_id: MICK.id, role: 'target', ...perc }], context: { place: place(), time: gameTime(), situation: ctx.situation?.() || [] } };
    const res = await link.post('/event', body);
    SP.after(0, () => {                     // on the game clock: a reply that lands while paused waits
      if (staleWhy(st)) return;
      const valid = () => !staleWhy(st);
      if (res) { for (const r of res.reactions || []) if (r.npc_id === MICK.id) react(r, target, { valid }); return; }
      const bank = OFFLINE[type]; if (bank) react({ speech: pick(bank), emotion: 'angry', gesture: type === 'player_approached' ? 'shake_head' : 'point', intent: 'confront' }, target, { valid });
    });
  }

  // ------------------------------------------------------------------ perception: the game computes witnesses
  const pass = { active: false, minD: 99, maxV: 0, cx: 0, cz: 0, cy: 0, vx: 0, vz: 0 };
  let _lane = {};
  function limitAt(x, z) {
    const q = ctx.RN?.nearestLanePoint?.(x, z, 20, _lane, () => true);
    const kmh = q?.edge?.vlim ? q.edge.vlim * 3.6 : 50;
    return Math.round(kmh / 10) * 10;
  }
  function perceiveDriving() {
    const car = player.driving;
    if (!car?.mesh) { pass.active = false; return; }
    const cx = car.x ?? car.mesh.position.x, cz = car.z ?? car.mesh.position.z, v = Math.abs(car.v || 0), cy = car.y || 0;
    if (car.elevated || Math.abs(cy - groundY(m.x, m.z)) > 2) { pass.active = false; return; }   // up on a deck over his head
    const d = carGap(car, m.x, m.z);                                      // bumper-to-body, not centre-to-centre
    if (d < 25 && v > 7) m.look = { x: cx, z: cz, t: 0.4 };              // he notices a car coming fast
    if (m.state === 'down') return;
    if (d < 0.3 && v > 2.5 && clock - m.lastEvent > 2) {                   // actually hit him
      m.lastEvent = clock; m.state = 'down'; m.stateT = 1.2; pass.active = false;   // (1.2 s on the ground, was 3.2)
      const away = Math.atan2(m.x - cx, m.z - cz); m.stepX = Math.sin(away) * 1.4; m.stepZ = Math.cos(away) * 1.4; m.stepT = 0.35;
      if (h.glb) h.play1('Hurt');
      say(pick(v > 8 ? ['Argh!', 'Jesus!'] : ['Oi!', 'Ow! Oi!']), { emotion: 'afraid', intensity: 0.9 }, 1.2);   // straight away; the agent's line follows
      sendEvent('player_hit_npc', { speed_kmh: Math.round(v * 3.6), collision: true, vehicle: 'car' }, { saw: true, heard: true, distance_m: 0, visibility: 1, danger: 1 }, { x: cx, z: cz });
      return;
    }
    const heading = car.heading ?? car.mesh.rotation.y;
    if (d < 12) {
      if (!pass.active) Object.assign(pass, { active: true, minD: 99, maxV: 0 });
      if (d < pass.minD) Object.assign(pass, { minD: d, cx, cz, cy, vx: Math.sin(heading), vz: Math.cos(heading), foot: [3, 4, 5, 11, 12, 13].includes(W.surfaceAt?.(cx, cz)) });
      pass.maxV = Math.max(pass.maxV, v);
      if (d < pass.minD + 1.5 || d > 12) return;                             // still closing in
    } else if (!pass.active) return;
    // the car has gone past: was it a near miss?
    pass.active = false;
    const kmh = Math.round(pass.maxV * 3.6), limit = limitAt(pass.cx, pass.cz);
    if (pass.minD > 4 || kmh < (pass.foot ? 20 : Math.max(limit + 8, 35)) || clock - m.lastEvent < 6) return;   // footpath: > 20 is mad
    const ev = { x: pass.cx, z: pass.cz, y: pass.cy + 1.3, loud: true };
    if (sightBlocked(env, m.x, eyeY(), m.z, ev.x, ev.y, ev.z)) return;     // a wall or shelter between them: it never came at him
    m.lastEvent = clock;
    const toCarX = pass.cx - m.x, toCarZ = pass.cz - m.z;
    const seen = sense(env, eyes(), ev);
    const saw = seen.saw || pass.minD < 2.5;                               // that close he'd feel it go past and whip round
    const danger = clamp(1.15 - pass.minD / 5, 0, 1) * clamp((kmh - 15) / 55, 0.25, 1);
    // instant, local reaction while the agent thinks: jump back from the kerb, flinch, "Oi!"
    const side = Math.sign(toCarX * pass.vz - toCarZ * pass.vx) || 1;
    m.stepX = -pass.vz * side * 0.8; m.stepZ = pass.vx * side * 0.8; m.stepT = 0.35;
    face(pass.cx, pass.cz); m.state = 'react'; m.stateT = 8;
    if (h.glb) h.play1('Hurt');
    say(pick(danger > 0.5 ? ['Oi!', 'Whoa!', 'Jesus!'] : ['Oi!', 'Hey!']), { emotion: 'angry', intensity: 0.8 }, 1.2);
    sendEvent('dangerous_driving', { speed_kmh: kmh, speed_limit_kmh: limit, nearest_npc_distance_m: Math.round(pass.minD * 10) / 10, collision: false,
                                     ...(pass.foot ? { on_footpath: true } : {}) },
      { saw, heard: true, distance_m: Math.round(pass.minD * 10) / 10, visibility: saw ? Math.max(0.3, seen.visibility || 0.95) : 0, danger: Math.round(danger * 100) / 100 },
      player.driving?.mesh ? { x: player.driving.x ?? player.driving.mesh.position.x, z: player.driving.z ?? player.driving.mesh.position.z } : { x: pass.cx, z: pass.cz });
  }
  const playerEv = () => ({ x: player.x, z: player.z, y: (player.y ?? groundY(player.x, player.z)) + EYE - 0.1, loud: false });
  function perceiveApproach(d) {
    if (player.driving || player.riding || m.talking || d > 4.5 || m.state === 'down') return;
    if (clock - m.lastApproach < 45 || clock - m.lastEvent < 8) return;
    const seen = sense(env, eyes(), playerEv());
    if (!seen.saw) return;                                                // he has to see it's you (not through a wall)
    m.lastApproach = clock;
    sendEvent('player_approached', {}, { saw: true, heard: true, distance_m: Math.round(d * 10) / 10, visibility: seen.visibility, danger: 0 }, { x: player.x, z: player.z });
  }

  // ------------------------------------------------------------------ talking to him (T)
  let pendingTalk = null, beatSub = null;
  function cancelTalk() {                                // walked off / respawned: tell the service, take the "…" down
    if (m.chat?.phase === 'think') m.chat = null;
    if (!pendingTalk) return;
    link.post('/cancel', { request_id: pendingTalk }, 2000);
    pendingTalk = null; m.talking = false;
    beatSub?.end(); beatSub = null;
  }
  // a conversation with him, as with anyone (src/talk.js): he stops and turns to you, thinks, says all of his answer,
  // then waits for more a while (a tradie on the job: not long) or says his piece and goes back to his beat
  function startChat() {
    const ch = m.chat || (m.chat = { phase: 'listen', n: 0, line: null, reply: null, t: clock });
    if (ch.phase === 'stay' || ch.phase === 'bye') { ch.prev = 'stay'; ch.phase = 'listen'; ch.until = Math.max(ch.until || 0, clock + TALK.listen); }
    ch.t = clock;
    m.state = 'react'; m.stateT = Math.max(m.stateT, 1); m.lastApproach = clock;
    return ch;
  }
  function hear(text) {
    const ch = startChat();
    ch.n++; ch.prev = null;
    if (ch.phase !== 'answer') ch.phase = 'think';
    m.talking = true; m.lastApproach = clock;
    gen++;                                               // a newer interaction
    const st = stampNow(), prev = lineLive(ch.line) ? ch.line : null;
    const request_id = link.rid('talk'); pendingTalk = request_id;
    beatSub?.end(); beatSub = null;
    SP.after(0.25, () => { if (pendingTalk === request_id && !lineLive(prev)) gesture('nod', 1); });   // (heard you)
    SP.after(TALK.think, () => {                         // a "thinking" beat while the answer (and its voice) comes back
      if (pendingTalk === request_id && !lineLive(prev)) beatSub = ctx.subtitle(`${MICK.name}: "${thinkingText('tradie')}"`, TALK.slow + 4, false, null, { key: MICK.id, prio: PRIO.convo, speaker: h }) || null;
    });
    const answer = r => {
      if (pendingTalk !== request_id) return;            // cancelled (walked off, respawned) or superseded
      pendingTalk = null; m.talking = false;
      const beat = beatSub; beatSub = null;
      if (!r) link.post('/cancel', { request_id }, 2000);
      const go = () => {
        const why = Math.hypot(m.x - player.x, m.z - player.z) > TALK_RANGE ? 'walked off' : staleWhy(st);
        if (why) { beat?.end(); if (m.chat === ch) m.chat = null; return; }
        // no answer in time: his own line for it (first time: what he says when he's talked to; then he's had enough)
        const own = r ? null : StreetLines.lineFor?.(m, ch.n > 1 ? 'brush_off' : 'player_talks_to_them', { persona: 'tradie', key: MICK.id });
        const reply = r || { speech: own?.text || pick(OFFLINE.conversation), emotion: own?.emotion || 'annoyed', gesture: ch.n > 1 ? 'shrug' : 'none', intent: 'answer',
                             leave: ch.n > 1, ...(own?.voice_id ? { voice_id: own.voice_id } : {}) };
        let line = null;
        line = react(reply, null, { prio: PRIO.convo, valid: () => { const w = staleWhy(st); return !w || (w === 'superseded' && !!line?.started); } }) || null;
        if (!line) beat?.end();
        Object.assign(ch, { phase: 'answer', line, reply, t: clock, doneT: null });
        m.state = 'react'; m.stateT = Math.max(m.stateT, 1);
      };
      if (lineLive(prev)) { const t0 = clock, wait = () => { if (lineLive(prev) && clock - t0 < TALK.answerCap) SP.after(0.1, wait); else go(); }; wait(); }
      else go();                                         // (his last answer first: never cut off)
    };
    SP.after(link.online ? TALK.slow : TALK.offline, () => answer(null));
    link.post('/conversation', { request_id, npc_id: MICK.id, player_id: link.playerId, text, facts: directionFacts(W, text, m.x, m.z),
                                 context: { place: place(), time: gameTime(), situation: ctx.situation?.() || [] } }, 16000).then(r => {
      SP.after(0, () => {                                // on the game clock: an answer that lands while paused waits
        if (pendingTalk !== request_id) return;
        if (r) { answer(r); return; }
        SP.after(Math.max(0, TALK.offline - 0.6), () => answer(null));   // (no service: still a thinking beat first)
      });
    });
  }
  /** one frame of a chat with him (m.state 'react' while it lasts) */
  function chatStep(d) {
    const ch = m.chat;
    m.stateT = Math.max(m.stateT, 0.2);
    switch (ch.phase) {
      case 'listen':
        if (link.typing) { ch.t = clock; break; }
        if (clock - ch.t < 0.6) break;
        if (ch.prev) { ch.phase = ch.prev; ch.prev = null; ch.until = Math.max(ch.until || 0, clock + 3); break; }
        m.chat = null; m.stateT = 0.3;
        break;
      case 'think':
        if (!pendingTalk && clock - ch.t > TALK.slow + 6) { m.chat = null; m.stateT = 0.3; }
        break;
      case 'answer': {                                   // saying it: all of it, standing there
        if (lineLive(ch.line) && clock - ch.t < TALK.answerCap) break;
        if (ch.doneT === null) ch.doneT = clock;
        if (clock - ch.doneT < TALK.leaveBeat || link.typing || pendingTalk) break;
        const r = ch.reply || {};
        if (r.action === 'walk_away' || r.action === 'storm_off' || r.action === 'flee') { m.chat = null; m.stateT = 0; break; }
        const plan = afterAnswer({ persona: 'tradie', stay_s: r.stay_s, exchanges: ch.n, emotion: r.emotion, saidBye: !!r.leave || BYE.test(r.speech || '') });
        if (plan.stay) { ch.phase = 'stay'; ch.until = clock + plan.secs; } else bye(ch, d, !r.leave && !BYE.test(r.speech || ''));
        break;
      }
      case 'stay':
        if (d > TALK.far) { ch.phase = 'bye'; ch.byeT = clock; ch.byeLine = null; break; }   // you walked off: he gets back to it
        if (link.typing) ch.until = Math.max(ch.until, clock + 1.5);
        if (clock > ch.until) bye(ch, d, true);
        break;
      case 'bye':
        if (clock - ch.byeT >= 0.9 && (!lineLive(ch.byeLine) || clock - ch.byeT > TALK.byeCap)) { m.chat = null; m.stateT = 0; }
        break;
    }
  }
  function bye(ch, d, speak) {
    const text = speak && d < 5 ? (ch.reply?.parting || StreetLines.lineFor?.(m, 'friendly_chat_close', { persona: 'tradie', key: MICK.id })?.text || 'Righto. Back to it.') : null;
    ch.byeLine = text ? say(text, { emotion: 'neutral', intensity: 0.5 }, undefined, { prio: PRIO.convo }) || null : null;
    gesture('wave', 1.2);
    ch.phase = 'bye'; ch.byeT = clock;
  }
  function onRespawn() { epoch++; cancelTalk(); m.chat = null; }

  // ------------------------------------------------------------------ online: one Mick for everyone (src/sim/named.js)
  // At rest he walks his beat on the room's clock (mickRest: every screen has him in the same place, nothing sent). The
  // player who sets him off - talks to him, hits him, nearly runs him down, walks up to him - leases him (PEOPLE DETACH
  // with his named id): that game runs all of him as solo does and relays him (NPC kind mick), every other screen draws
  // the relay on its own copy (never a second Mick). Done with him (no word for a while, back walking), the holder walks
  // him back onto where the room's clock has him and gives him back (RETIRE): every screen computes him again.
  const lease = ctx.shared ? createNamedLease({ index: NAMED.mick, shared: () => (pinned ? ctx.shared() : null), now: () => performance.now() / 1000 }) : null;
  const rest = { x: 0, z: 0, heading: 0, v: 0 }, follow = { sx: NaN, sz: 0, vx: 0, vz: 0 }, SPOT = namedSpot(NAMED.mick);
  let quietT = 0, relayE = null, relayAt = -1e9, mode = 'solo';
  const LEASE_QUIET = 12;       // s with nothing going on before the holder walks him back to his beat's place and gives him back
  /** this screen sets him off: his lease (true: ours, or solo) */
  function claim(why) {
    if (!lease || !lease.online) return true;
    if (lease.mine) { quietT = 0; return true; }
    if (!lease.take(m.x, m.z, why)) return false;
    quietT = 0; mode = 'mine';
    // (on from where the room's clock had him: the leg he was walking, at his pace)
    m.leg = Math.cos(rest.heading - Math.atan2(beat[1].x - beat[0].x, beat[1].z - beat[0].z)) > 0 ? 1 : 0;
    m.vx = Math.sin(rest.heading) * rest.v; m.vz = Math.cos(rest.heading) * rest.v;
    return true;
  }
  /** -> 'solo' | 'rest' (nobody's: the room's clock) | 'mine' | 'theirs' */
  function leaseMode() {
    if (!lease || !lease.sync()) return 'solo';
    return lease.mine ? 'mine' : lease.busy ? 'theirs' : 'rest';
  }
  /** the relay of him from his holder (src/main.js: npcKind('mick') hands each record here) -> true: drawn on our copy */
  function present(e) {
    // (never a second Mick: a record of him that is not his holder's - one ahead of its DETACH here, or a frame after the
    //  RETIRE - is simply not drawn)
    if (lease?.busy && e.owner === lease.holder) { relayE = e; relayAt = clock; }
    return true;
  }

  // ------------------------------------------------------------------ per frame
  function update(dt) {
    clock += dt;
    const was = mode;
    mode = leaseMode();
    if (mode === 'theirs' && was !== 'theirs') relayAt = clock;   // (theirs from now: the relay's 8 s of grace start here)
    if (mode === 'rest' || mode === 'theirs') return updateShared(dt);
    const d = Math.hypot(m.x - player.x, m.z - player.z);
    if (pendingTalk && (d > TALK_RANGE || m.state === 'down')) cancelTalk();
    h.root.visible = d < 140;
    if (!h.root.visible) return;
    perceiveDriving();
    perceiveApproach(d);
    // state machine
    let speed = 0;
    m.stateT -= dt;
    if (m.state === 'down') {
      // up with the GetUp clip (src/combat.js GETUP: lying, sitting up, on his feet), not straight up out of lying flat
      if (m.stateT <= 0) {
        const up = h.glb ? h.move('GetUp', { mask: 'full', fin: 0.1, from: GETUP.from, speed: GETUP.speed }) : null;
        if (up?.played) { m.state = 'getup'; m.stateT = up.dur; m.upAge = 0; } else { m.state = 'react'; m.stateT = 5; }
      }
    } else if (m.state === 'getup') {
      m.upAge += dt;
      if (m.stateT <= 0) { m.state = 'react'; m.stateT = 5; }
    } else if (m.state === 'react') {
      // turned to it at a person's pace (a car that nearly had him: quicker), not snapped round
      if (!player.driving && d < 12) turnTo(player.x, player.z, dt);
      else if (m.look) turnTo(m.look.x, m.look.z, dt, 7.5);
      if (m.chat) chatStep(d);                           // talking to you: the chat says when he's done
      if (m.stateT <= 0) { m.state = 'walk'; m.look = null; m.chat = null; }
    }
    // his pace: eased up along his beat, and to a stop in a step when something stops him (no sliding, no pop)
    let tvx = 0, tvz = 0;
    if (m.state === 'walk') {
      const tgt = beat[m.leg];
      const dx = tgt.x - m.x, dz = tgt.z - m.z, dist = Math.hypot(dx, dz);
      if (dist < 0.6) m.leg = (m.leg + 1) % beat.length;
      else { tvx = dx / dist * 1.25; tvz = dz / dist * 1.25; turnTo(tgt.x, tgt.z, dt); }
    }
    {
      const v = Math.hypot(m.vx, m.vz), want = Math.hypot(tvx, tvz), ex = tvx - m.vx, ez = tvz - m.vz, e = Math.hypot(ex, ez);
      const rate = want > v ? 1.5 : Math.max(6, v / (TALK.stop * 0.8));
      if (e > 1e-6) { const k = Math.min(1, rate * dt / e); m.vx += ex * k; m.vz += ez * k; }
      if (m.state === 'down' || m.state === 'getup') { m.vx = 0; m.vz = 0; }
      m.x += m.vx * dt; m.z += m.vz * dt;
      speed = Math.hypot(m.vx, m.vz);
    }
    if (m.stepT > 0) {                                  // the jump back from the kerb
      const k = Math.min(dt, m.stepT) / 0.35; m.x += m.stepX * k; m.z += m.stepZ * k; m.stepT -= dt;
    }
    // his eyes on you while you talk (the head leads, the body comes round after)
    if (h.glb) h.lookYaw = m.chat && m.state === 'react' ? clamp(Math.atan2(Math.sin(Math.atan2(player.x - m.x, player.z - m.z) - m.heading), Math.cos(Math.atan2(player.x - m.x, player.z - m.z) - m.heading)), -1.1, 1.1) : 0;
    h.setPos(m.x, groundY(m.x, m.z), m.z, m.heading);
    h.update(dt, speed, m.state === 'down' || (m.state === 'getup' && GETUP.clipT(m.upAge) < 1.2) ? 'down' : 'walk');
    // procedural touches on top of the clip: glance at a fast car, shake the head
    if (head && m.state !== 'down') {
      let yaw = 0;
      if (m.look && m.state === 'walk') {
        yaw = Math.atan2(m.look.x - m.x, m.look.z - m.z) - m.heading;
        yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
        yaw = clamp(yaw, -1.1, 1.1);
        m.look.t -= dt; if (m.look.t <= 0) m.look = null;
      }
      if (m.gesture === 'shake_head' && m.gestureT > 0) yaw += Math.sin(clock * 13) * 0.35;
      head.rotation.y += yaw * 0.8; if (neck) neck.rotation.y += yaw * 0.2;
    }
    if (m.gestureT > 0) { m.gestureT -= dt; if (m.gestureT <= 0) m.gesture = null; }
    if (mode === 'mine') giveBack(dt);
  }
  // ours online: once nothing has gone on for LEASE_QUIET s, walked back onto where the room's clock has him, then given back
  function giveBack(dt) {
    const sh = ctx.shared?.();
    if (m.state !== 'walk' || m.chat || pendingTalk || m.talking) { quietT = 0; return; }
    quietT += dt;
    if (quietT < LEASE_QUIET || !sh) return;
    mickRest(sh.time() * 30, rest, sh.seed);
    const dx = rest.x - m.x, dz = rest.z - m.z, dd = Math.hypot(dx, dz);
    if (dd < 0.35) { m.x = rest.x; m.z = rest.z; m.heading = rest.heading; h.setPos(m.x, groundY(m.x, m.z), m.z, m.heading); lease.give(m.x, m.z); quietT = 0; return; }
    // (catching up at a brisk walk - his beat's place moves on at 1.25 m/s: in place of this frame's own walk)
    const k = Math.min(1, 1.9 * dt / dd);
    m.x += dx * k - m.vx * dt; m.z += dz * k - m.vz * dt;
    turnTo(rest.x, rest.z, dt);
    h.setPos(m.x, groundY(m.x, m.z), m.z, m.heading);
  }
  // online and not ours: at rest on the room's clock, or drawn on the holder's relay of him
  function updateShared(dt) {
    const d = Math.hypot(m.x - player.x, m.z - player.z);
    h.root.visible = d < 140;
    if (pendingTalk) cancelTalk();
    m.chat = null; m.talking = false;
    let speed = 0;
    if (mode === 'rest') {
      const sh = ctx.shared?.();
      if (sh) mickRest(sh.time() * 30, rest, sh.seed);
      m.x = rest.x; m.z = rest.z; m.heading = rest.heading; speed = rest.v; m.vx = Math.sin(rest.heading) * rest.v; m.vz = Math.cos(rest.heading) * rest.v;
      m.state = 'walk'; m.stateT = 0; follow.sx = NaN;
      // (set off here: a walk up to him, a car past him - this screen's to notice: he is leased to it then)
      if (h.root.visible && !player.driving && !player.riding && d < 4.5 && clock - m.lastApproach > 45) { m.lastApproach = clock; if (claim(NAMED_WHY.follow)) sendApproach(d); }
      else if (h.root.visible && player.driving?.mesh) { perceiveDriving(); if ((m.state !== 'walk' || m.stepT > 0) && !claim(NAMED_WHY.hit)) { m.state = 'walk'; m.stepT = 0; } }
      if (mode === 'mine') return;
    } else if (relayE) {
      followRelay(follow, relayE, Math.max(0, Math.min(0.1, dt)));
      m.x = follow.sx; m.z = follow.sz; m.heading = relayE.ph ?? m.heading; speed = relayE.ps || 0;
      m.state = relayE.anim === 4 ? 'down' : 'walk';
    }
    h.setPos(m.x, groundY(m.x, m.z), m.z, m.heading);
    h.update(dt, speed > 0.3 ? speed : 0, m.state === 'down' ? 'down' : 'walk');
    if (mode === 'theirs' && clock - relayAt > 8 && Math.hypot(player.x - SPOT.x, player.z - SPOT.z) < 60) lease.drop();   // (no relay of him for long, near his beat: nobody's here)
  }
  function sendApproach(d) {
    const seen = sense(env, eyes(), playerEv());
    if (!seen.saw) return;
    sendEvent('player_approached', {}, { saw: true, heard: true, distance_m: Math.round(d * 10) / 10, visibility: seen.visibility, danger: 0 }, { x: player.x, z: player.z });
  }

  const near = () => !player.driving && !player.riding && !link.typing && Math.hypot(m.x - player.x, m.z - player.z) < 4 && m.state !== 'down'
    && !sightBlocked(env, player.x, (player.y ?? 0) + EYE, player.z, m.x, eyeY(), m.z);
  return {
    m, h, beat, update, onRespawn,
    prompt: () => near() ? 'T — type · hold U — say it to Mick' : '',
    talk: (o) => { if (!near()) return false; if (!o?.voice && link.ai?.gate && !link.ai.gate.canTalk()) return false; if (!claim(NAMED_WHY.follow)) { ctx.subtitle?.('Mick: "Hang on, mate - I\'m talkin\' to someone."', 2.4, false, null, { key: MICK.id, prio: PRIO.convo, speaker: h }); return false; } startChat(); return link.openTalk(MICK.name, hear, o); },   // (he stops and turns to you now; online: ours first - src/sim/named.js)
    /** online: this screen hit him / set him off - his lease (src/main.js combat 'mick'); false: another player has him */
    touch: why => claim(why ?? NAMED_WHY.hit),
    /** online (src/main.js registerOnlineNpcs npcKind('mick')): another player's relay of him drawn on this copy */
    presenter: { hide: e => present(e) },
    /** online: the relay's list (him while he is ours) */
    relayList: out => { out.length = 0; if (mode === 'mine' && lease?.mine) out.push(m); return out; },
    get lease() { return lease; }, get mode() { return mode; },
    /** (dev, src/dev/netdump.js) where this screen has him and what it draws */
    view: () => ({ mode, holder: lease?.holder || 0, x: h.root.position.x, z: h.root.position.z, shown: !!h.root.visible, state: m.state }),
    /** in the cone in front of you (talking out loud: src/cityai.js MIC) */
    inCone: () => {
      if (player.driving || player.riding || m.state === 'down') return false;
      const dx = m.x - player.x, dz = m.z - player.z, d = Math.hypot(dx, dz);
      if (d > MIC.range || d < 0.01) return false;
      if ((dx * Math.sin(player.heading) + dz * Math.cos(player.heading)) / d < Math.cos(MIC.half)) return false;
      return !sightBlocked(env, player.x, (player.y ?? 0) + EYE, player.z, m.x, eyeY(), m.z);
    },
    say: text => hear(text),
    // debug: __game.npcAI.debugNearMiss() fires the V1 scenario without driving
    debugNearMiss(kmh = 82, dist = 1.8) {
      m.lastEvent = clock; face(m.x + 3, m.z);
      sendEvent('dangerous_driving', { speed_kmh: kmh, speed_limit_kmh: 50, nearest_npc_distance_m: dist, collision: false },
        { saw: true, heard: true, distance_m: dist, visibility: 0.95, danger: 0.85 }, { x: m.x + 3, z: m.z });
    },
    get pendingTalk() { return pendingTalk; }, get gen() { return gen; }, get epoch() { return epoch; },
  };
}
