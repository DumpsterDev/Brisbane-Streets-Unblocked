// Everyone in the city is an agent (see src/npcai.js for the overview; Mick lives there).
//   WHO: pedestrians (src/osm/peds.js), people on benches and buskers (people.js addLocals), crackheads (main.js) and
//        drivers pulled out of their cars (crime.js). Each has a stable identity (src/npc/identity.js: independent of
//        their clothes and their place in a list; a recycled background person is someone new, a persistent one keeps
//        their id through a change of clothes) and hints from their clothes (look.archetype / female / age); the agent
//        service turns that into a person on first contact.
//   AGENCY: talking to someone can end in an action they offer (show you the way, wait, walk with you): the service
//        only ever chooses from the allowlist sent with the request (src/npc/activities.js availableActions), the game
//        checks it again when the answer arrives, runs it (src/npc/actions.js) and reports what really happened; only a
//        success becomes a memory ("showed this person the way to the bus stop") and later recognition.
//   WITNESSES: the game works out who saw what the player did (src/senses.js: an open line at eye height with no
//        building, wall or deck in between, at any distance; their field of view; the level they're on) and who only
//        heard it, and tells the service which. The one it happened to reacts on the spot; one event then goes to the
//        service with every witness, and it answers with who says what: a model line for the target, a stock line for
//        one bystander a beat later, silent flinches for the rest. Someone who calls Triple Zero really reports it
//        (crime.js witnessReport).
//   SPEECH: everything is said through the speech scheduler (src/speech.js) on the game clock, so a paused game holds
//        the delayed reactions and chatter. A reply that is no longer current (a newer interaction with that person,
//        they went down, they were recycled into someone else, the player walked off or respawned) is dropped, not said.
//   MEMORY: people who were wronged are remembered here too (cheap), so walking up to them later asks the service
//        whether they recognise you. Anyone can be talked to: T when you're face to face.
//   TALKING (T): they stop and face you, think, answer to the end, then stay for more or say goodbye and go on their
//        way - the steps, the timings and how the street notices you otherwise are in src/talk.js.
// All of it degrades to the game's own lines when the service is down.
import { carGap, directionFacts } from './agentlink.js';
import { Speech, PRIO } from './speech.js';
import { perceive as sense, sightBlocked, EYE } from './senses.js';
import { Reactions } from './reactions.js';
import { StreetLines } from './streetlines.js';
import { ensureIdentity, promoteIdentity, idOfPerson } from './npc/identity.js';
import { createCopTalk } from './coptalk.js';
import { TALK, afterAnswer, actionTiming, thinkingText, createAttention } from './talk.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pick = a => a[Math.floor(Math.random() * a.length)];
const hashN = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const CAR_NAMES = { hilux: 'ute', hilux_workmate: 'ute', ranger: 'ute', rav4: 'SUV', camry: 'sedan', modely: 'electric', model3: 'electric', atto3: 'electric',
  seal: 'electric', dolphin: 'hatchback', hiace: 'van', taxi_camry: 'taxi', qps_camry: 'police car', qps_rav4: 'police car', ute: 'ute', van: 'van', taxi: 'taxi' };   // (kinds, no brands)
// a conversation reply that already says goodbye (ai/agents/engagement.py GOODBYE): they leave without another one
export const BYE = /\b(gotta (go|run|bolt|head|dash|split|get going)|better (go|get going|head off|run)|see (ya|you)|catch (ya|you)|i'?m off|take care|have a good (one|day|arvo)|hooroo|bye\b|goodbye|leave me alone|piss off|rack off|bugger off|go away)/i;
// what they say when they've had enough of standing there (you went quiet), when their brain didn't write a parting line
const BYE_LINES = ['Righto, catch ya.', "Anyway, I'd better get going.", 'Good chatting, mate.', 'See ya round.', 'Take it easy.', "Anyway, I'm off.", 'Cheers, have a good one.'];
// what they shout in a scuffle once their brain's own lines (reply.barks) run out, by moment (src/combat.js onMoment)
const FIGHT_BARKS = {
  start: ['Come on then!', 'Right, you asked for it!', "Let's go, then!"], land: ['Yeah?! How d\'you like that?!', 'Had enough?!'],
  hurt: ['Argh! You mongrel!', 'Is that all ya got?!'], win: ['Stay down!', "That's what you get."],
  give_up: ["Alright, alright! I'm done!", "You're not worth it, mate."],
};
// how they walk off (the service's action): speed x and for how long; flee is peds.js's scared run
const WALK_OFF = { walk_away: [1.3, 8], storm_off: [1.65, 10], call_police: [1.25, 8] };
const INSTANT = {   // said on the spot while the service thinks (and all that's said when it's down)
  near: ['Oi!', 'Whoa!', 'Jesus!', 'Hey!'], nearTimid: ['Oh my God!', 'Whoa!'],
};
const TALK_RANGE = 14;                  // m: walk further than this from someone and your conversation with them is over
// Talking out loud (hold U / the open mic, src/npcai.js): you're heard by whoever is in a cone in front of you, as in
// games where you talk to the characters (the one you face, highlighted before you speak): the nearest, most in front
export const MIC = { range: 9, half: 0.62, keep: 11 };   // m, rad (about 35 degrees either side), m (they stay for you)
// what a Triple Zero caller says it was (crime.js witnessReport kinds, which word the police radio line); others as is
const REPORT_KIND = { player_hit_npc: 'ped', player_bumped_npc: 'ped', dangerous_driving: 'near_miss', player_punched_npc: 'assault', player_stole_vehicle: 'theft',
  conversation: 'disturbance' };

// What the game is doing right now, sent with every NPC request (context.situation) so the person you talk to knows:
// compact codes the service whitelists (ai/agents/situation.py) and turns into one "Right now:" line. snap: a plain
// snapshot (gameSituation below builds it from the game) -> ['w3', 'chase', 'siren', 'car:hilux', 'stolen', 'bleed', ...]
export const SIT_CARS = new Set(['hilux', 'hilux_workmate', 'ranger', 'ute', 'rav4', 'camry', 'modely', 'model3', 'atto3', 'seal', 'dolphin', 'hiace',
  'van', 'taxi', 'taxi_camry', 'qps_camry', 'qps_rav4', 'bus', 'glider']);
export const SIT_KITS = new Set(['broncos', 'maroons', 'lions', 'reds', 'roar', 'blues', 'titans', 'dolphins']);
export function situationCodes(s = {}) {
  const out = [];
  const w = Math.max(0, Math.min(5, Math.round(s.wanted || 0)));
  if (w) out.push('w' + w);
  if (w && s.chase) out.push('chase');
  if (w && s.copsSee) out.push('cops_see');
  if (w && s.siren) out.push('siren');
  if (s.car) out.push('car:' + (SIT_CARS.has(s.car) ? s.car : 'car'));
  if (s.car && s.stolen) out.push('stolen');
  if (s.lime) out.push('lime');
  if (s.ebike) out.push('ebike');
  if (s.hp !== undefined && s.hp < 25) out.push('bleed'); else if (s.hp !== undefined && s.hp < 50) out.push('hp_low');
  for (const k of ['knife', 'punched', 'robbed', 'sprint', 'swim', 'storm', 'rain', 'bumped', 'crowd']) if (s[k]) out.push(k);
  if (s.fightNear) out.push('fight_near');
  if (s.wet && !s.swim) out.push('wet');
  if (s.kit && SIT_KITS.has(s.kit)) out.push('kit:' + s.kit);
  return out;
}

export function createCityAI(ctx) {
  const { player, W, RN, link } = ctx;
  const SP = ctx.speech || link.speech || Speech;          // the speech scheduler and its game clock
  const env = { W, col: ctx.col || null, decks: ctx.decks || null };   // what blocks a line of sight (src/senses.js)
  const groundAt = (x, z) => ctx.groundY?.(x, z) ?? W.groundY?.(x, z) ?? 0;
  let clock = 0, lastEventT = -99;
  const ident = new WeakMap();          // person -> { id, kind, hints, name }
  const grudges = new Map();            // id -> { o, kind, until, lastApproach } people with something to say to you
  const pending = new Set();
  const dbg = [];                       // debug ring: __game.npcAI.city.log
  // what the player's been up to lately (the situation codes): the car they last drove, when they last punched
  // someone or got wet, who they last barged into
  let lastCar = null, lastPunchT = -99, lastWetT = -99;
  const bumpedAt = new WeakMap();       // person -> clock when the player last bumped / knocked into them
  const note = (...a) => { dbg.push([+clock.toFixed(2), ...a]); if (dbg.length > 60) dbg.shift(); };

  // ------------------------------------------------------------------ who's who
  const personLists = () => [
    ['ped', ctx.peds?.list || []],
    ['loc', ctx.locals?.list || []],
    ['ch', ctx.crackheads || []],
    ['esh', ctx.eshays || []],          // eshay packs (src/eshays.js): look.archetype 'eshay'; lad.down > 0 while busy, gone or far
    ['drv', drivers],
    ['c26', ctx.characters?.list || []],   // the 2026 characters (src/characters2026_world.js): a second T after their sequence is a conversation
  ];
  const drivers = [];                   // carjacked drivers (crime.js S.officers civilian entries), kept while they matter
  function guessArch(look, kind) {
    if (kind === 'ch') return 'crackhead';
    if (kind === 'drv') return 'driver';
    if (look.guitar) return 'busker';           // (before the look's own tag: a busker is dressed as a local)
    if (look.archetype) return look.archetype;
    if (look.hivis) return 'tradie';
    return undefined;                   // the service picks from the city mix, deterministically per id
  }
  function idOf(o, kind, idx) {
    const look = o.h?.look || o.look || {};
    const ni = ensureIdentity(o, kind);
    let e = ident.get(o);
    if (e && e.id === ni.id) return e;          // the same person (a persistent one keeps their id through new clothes)
    void idx;
    const hints = { archetype: guessArch(look, kind) };
    if (look.female !== undefined) hints.gender = look.female ? 'female' : 'male';
    if (look.age) hints.age = Math.round(look.age);
    if (look.team) hints.team = look.team;      // a footy fan's jersey: the service's person follows it ("Lions fan")
    if (o.scripted && o.savedName) hints.name = o.savedName;   // (a 2026 character keeps the name they have in the game)
    if (o.scripted && o.background) hints.background = o.background;   // (who they are in Brisbane, rolled per person: src/characters2026.js backgroundFor)
    // one of the crowd's international personas (src/crowdlook.js intl): their name and background go with the persona
    // (look.archetype), so the service's person is THEM - prompt, traits, accent voice (look.voiceId)
    if (look.intl && look.persona) { if (look.name) hints.name = look.name; if (look.background) hints.background = look.background; }
    e = { id: ni.id, kind, hints, name: o.savedName || null, look };
    e.voice = hints.voice = guessVoice(e);
    ident.set(o, e);
    return e;
  }
  const headingOf = o => o.heading ?? o.h?.root?.rotation?.y ?? 0;
  const isDown = (o, kind) => kind === 'ch' ? (o.state === 'down' || o.state === 'gone') : (o.down > 0);
  const posOf = o => ({ x: o.x, z: o.z });
  /** people within r of (x, z): [{o, kind, idx, d}] nearest first */
  function nearby(x, z, r, skip = null) {
    const out = [];
    for (const [kind, list] of personLists()) {
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (o === skip || (kind === 'ch' && o.state === 'gone')) continue;
        const dx = o.x - x, dz = o.z - z;
        if (dx > r || dx < -r || dz > r || dz < -r) continue;
        const d = Math.hypot(dx, dz);
        if (d <= r) out.push({ o, kind, idx: i, d });
      }
    }
    return out.sort((a, b) => a.d - b.d);
  }
  const listIndex = (o, kind) => (personLists().find(([k]) => k === kind)?.[1] || []).indexOf(o);

  // ------------------------------------------------------------------ is a reply still for this person, now?
  // gen: bumped by every new interaction with someone (the player talks to them, they're the target of an event), so an
  // older reply still on its way is dropped. epoch: bumped when the player respawns. A stamp is taken when the service
  // is asked, and checked again when the answer is due and right before it's heard.
  let epoch = 0;
  const gens = new WeakMap();
  const genOf = o => gens.get(o) || 0;
  const bump = o => { const g = genOf(o) + 1; gens.set(o, g); return g; };
  const lookOf = o => o.h?.look || o.look || null;
  const stamp = p => ({ epoch, gen: genOf(p.o), look: lookOf(p.o), id: idOfPerson(p.o) || ensureIdentity(p.o, p.kind).id, down: isDown(p.o, p.kind) });
  /** why a reply stamped st for person p should not be said any more ('' = it's still fine) */
  function stale(p, st) {
    if (st.epoch !== epoch) return 'respawned';
    if (genOf(p.o) !== st.gen) return 'superseded';
    if (idOfPerson(p.o) !== st.id) return 'recycled';                // moved out of sight and made someone new
    if (lookOf(p.o) !== st.look && !p.o.npcIdentity?.persistent) return 'recycled';   // (new clothes: a persistent person is still them)
    if (p.kind === 'ch' ? p.o.state === 'gone' : listIndex(p.o, p.kind) < 0) return 'gone';
    if (!st.down && isDown(p.o, p.kind)) return 'down';           // (the one who was knocked down can still say so)
    return '';
  }

  // ------------------------------------------------------------------ perception: who saw it (src/senses.js)
  const eyeOf = o => ({ x: o.x, z: o.z, y: groundAt(o.x, o.z) + EYE, heading: headingOf(o) });
  const playerEye = () => (player.y ?? groundAt(player.x, player.z)) + EYE;
  /** what person c made of an event ev = { x, z, y: the height of what there is to see, loud } */
  const perceive = (c, ev) => sense(env, eyeOf(c.o), ev);
  function witnessesFor(target, targetKind, ex, ez, { r = 25, loud = true, max = 7, dangerAt = 0.35, ey = null } = {}) {
    const ev = { x: ex, z: ez, y: ey ?? groundAt(ex, ez) + 1.5, loud };
    const eye = [], ear = [];
    for (const c of nearby(ex, ez, r, target)) {
      if (isDown(c.o, c.kind)) continue;
      const p = perceive(c, ev);
      if (!p.saw && !p.heard) continue;
      const danger = Math.round(clamp(dangerAt * (1 - c.d / r) * (p.saw ? 1 : 0.5), 0.05, 1) * 100) / 100;
      (p.saw ? eye : ear).push({ ...c, role: 'bystander', saw: p.saw, heard: p.heard, visibility: p.visibility, danger });
    }
    return eye.concat(ear).slice(0, max);     // eyewitnesses first: hearing a crash is not seeing who did it
  }

  // ------------------------------------------------------------------ talking to the service
  const place = (x, z) => (W.placeName?.(x, z) || '').split(',')[0];
  const gameTime = () => { const hm = ctx.gameHour?.() ?? 12; return `${String(Math.floor(hm)).padStart(2, '0')}:${String(Math.floor((hm % 1) * 60)).padStart(2, '0')}`; };
  // game time in seconds since the world began (memories are dated with it, never mixed with real time) and the world
  const worldTime = () => ({ game_time: Math.round(ctx.gameSeconds?.() ?? 0), world_id: ctx.worldId || 'brisbane' });
  /** what they're up to, in a word or two (src/npc/goals.js ACTIVITY) */
  const activityOf = o => o.activity || (o.pose === 'sit' || o.mode === 'sit' ? 'sitting_on_bench' : o.mode === 'hold' ? 'idle' : 'walking');
  /** people: [{o, kind, idx, role, saw, heard, d, visibility, danger}] with the target first; quiet: the target's own
   *  script already speaks for them (crackheads), so only use its memory, not its line */
  async function sendEvent(type, facts, people, at, { quiet = false } = {}) {
    if (!people.length) return;
    lastEventT = clock;
    note('event', type, people.map(p => `${p.role[0]}${p.saw ? '' : p.heard ? '~' : '?'}:${p.kind}${p.idx}@${p.d.toFixed(1)}`).join(' '));
    for (const p of people) if (p.role === 'target') bump(p.o);    // a newer interaction: older replies to them are stale
    const ev = { type, x: at.x, z: at.z, t: ctx.time?.(), reported: false };   // (what anyone calling Triple Zero reports)
    const npcs = {}, witnesses = [], byId = new Map(), stamps = new Map();
    for (const p of people) {
      const e = idOf(p.o, p.kind, p.idx >= 0 ? p.idx : listIndex(p.o, p.kind));
      npcs[e.id] = e.hints;
      byId.set(e.id, p);
      stamps.set(p, stamp(p));
      witnesses.push({ npc_id: e.id, role: p.role, saw: !!p.saw, heard: !!p.heard, distance_m: Math.round(p.d * 10) / 10,
                       visibility: p.saw ? Math.round((p.visibility ?? 1) * 100) / 100 : 0, danger: p.danger ?? 0 });
    }
    const request_id = link.rid('city');
    pending.add(request_id);
    const res = await link.post('/event', { request_id, event: { event_id: link.rid('evt'), type, timestamp: Date.now() / 1000, location: place(at.x, at.z),
      actor: { type: 'player', id: link.playerId }, facts }, witnesses, npcs,
      context: { place: place(at.x, at.z), time: gameTime(), ...worldTime(), situation: gameSituation(people.find(p => p.role === 'target')?.o) } }, 12000);
    pending.delete(request_id);
    if (!res) return;
    let t = 0;
    for (const r of res.reactions || []) {
      const p = byId.get(r.npc_id); if (!p) continue;
      const e = ident.get(p.o), st = stamps.get(p);
      if (e) { e.name = r.name || e.name; e.voice = e.look?.voiceId || r.voice_id || e.voice; }   // (a character's own accented voice always wins)
      if (r.speech && (p.role === 'target' || p.memory)) remember(p, e);
      const valid = () => !stale(p, st);
      const deliver = r2 => {          // when it's due, on the game clock: still for this person, now?
        const why = stale(p, st);
        if (why) { note('drop', why, r.npc_id); return; }
        act(p, r2, { ev, prio: PRIO.urgent, valid });
      };
      if (p.role === 'target' && quiet) { SP.after(0, () => deliver({ ...r, speech: '' })); continue; }
      // stagger lines so the first is heard before the next starts
      const wait = Math.max(r.delay_ms || 0, t);
      if (r.speech) t = wait + Math.min(4500, 700 + r.speech.length * 55);
      SP.after(wait / 1000, () => deliver(r));
    }
  }
  const promote = o => (ctx.activities?.promote ? ctx.activities.promote(o) : promoteIdentity(o));
  function remember(p, e) {
    if (!e) return;
    if (p.kind === 'ped' || p.kind === 'loc') promote(p.o);           // someone with something to say to you stays themselves
    grudges.set(e.id, { ...(grudges.get(e.id) || {}), o: p.o, kind: p.kind, idx: p.idx, until: clock + 900, lastApproach: clock });   // 15 min
  }

  // ------------------------------------------------------------------ reacting (what the service decided)
  function gesture(o, g) {
    const h = o.h; if (!h?.glb || !g || g === 'none') return;
    if (h.gesture?.(g)) return;                   // src/people.js: the body-language clips (nod, shrug, facepalm, square_up...)
    if (g === 'wave') h.play1('Wave');            // (a rig without them: the nearest clip there is)
    else if (g === 'hands_up' || g === 'step_back') h.play1('Hurt');
    else if (g === 'point' || g === 'fist_shake' || g === 'square_up') {
      h.play1('Punch'); const a = h.glb.actions?.Punch;
      if (a) { a.time = a.getClip().duration * 0.45; a.paused = true; h.oneShotT = 1.6; SP.after(1.6, () => { a.paused = false; }); }
    }
  }
  /** p's reaction r: their line, gesture and action. ev: the event (for a Triple Zero call); prio / valid: for the line;
   *  defer: seconds before they act on it (they say their piece to your face first), checked again by valid then;
   *  later: the caller runs the action itself once the line has been said (a conversation: src/talk.js) */
  function act(p, r, { ev = null, prio = PRIO.urgent, valid = null, defer = 0, later = false } = {}) {
    const o = p.o;
    if (isDown(o, p.kind) && !r.speech) return false;
    const key = ident.get(o)?.id;
    const said = r.speech ? link.sayLine({ name: r.name || 'Someone', text: r.speech, follow: () => posOf(o), r, speaker: o.h, key, prio, valid }) : false;
    if (!isDown(o, p.kind)) gesture(o, r.gesture);
    if (later) return said;
    if (defer > 0) SP.after(defer, () => { if (!valid || valid()) doAction(p, r, ev); });
    else doAction(p, r, ev);
    return said;
  }
  /** what they decided to do next: their own brain (talking to them, or the one it happened to) or, for a bystander,
   *  the rules. The service's words: none | walk_away | storm_off | flee | call_police | shove | fight */
  function doAction(p, r, ev) {
    const o = p.o, a = r.action;
    if (!a || a === 'none' || isDown(o, p.kind)) return;
    if (a === 'call_police') {
      if (p.kind === 'esh') return;                               // (an eshay doesn't ring the cops)
      callPolice(p, r, ev || { type: 'conversation', x: o.x, z: o.z, t: ctx.time?.(), reported: false });
      if (p.kind === 'ped' && !ev) leave(p, a, 1.5);             // (after talking to you: they ring it in walking away)
    } else if (a === 'shove' || a === 'fight') {
      if (!scuffle(p, r, a)) leave(p, 'storm_off');             // in a car, out of reach, no fight in the game: they storm off
    } else if (a === 'walk_away' || a === 'storm_off' || a === 'flee') leave(p, a);
  }
  /** they go: turned away from you (src/osm/peds.js turnFrom), walking briskly, storming off faster, or running */
  function leave(p, how, delay = 0) {
    const o = p.o;
    const go = () => {
      const h = held.get(o); if (h) release(o, h);
      if (isDown(o, p.kind)) return;
      if (p.kind === 'ch') {                                     // crackheads: their own script, told which way it went
        if (o.state === 'down' || o.state === 'gone') return;
        o.state = how === 'flee' ? 'flee' : 'loiter'; o.t = 12; o.cool = 25;
        return;
      }
      if (p.kind !== 'ped') return;                              // (people on benches just stop talking to you)
      ctx.peds?.turnFrom?.(o, player.x, player.z);
      if (how === 'flee') o.scared = Math.max(o.scared || 0, 6);
      else { const [k, secs] = WALK_OFF[how] || WALK_OFF.walk_away; o.brisk = k; o.briskT = secs; }
    };
    if (delay > 0) SP.after(delay, go); else go();
  }
  /** their brain decided to shove you or have a go: src/combat.js does the fighting (crackheads: their own script) */
  function scuffle(p, r, mode) {
    if (globalThis.__newPlayer?.shielded?.()) return false;   // new-player grace (src/newplayer.js): nobody has a go at a newcomer
    const o = p.o;
    if (player.driving || player.riding || isDown(o, p.kind) || Math.hypot(o.x - player.x, o.z - player.z) > 8) return false;
    const h = held.get(o); if (h) release(o, h);
    if (p.kind === 'ch') {
      if (o.state === 'down' || o.state === 'gone') return false;
      o.state = 'aggro'; o.t = 15;
      return true;
    }
    if (p.kind === 'esh') return !!ctx.eshayGang?.provoke?.(o);   // an eshay: his whole pack, knives out (src/eshays.js)
    const combat = ctx.combat;
    if (!combat?.engage || combat.isFighting?.(o)) return !!combat?.isFighting?.(o);
    const e = ident.get(o), f = r.fighter || {};
    const barks = (r.barks || []).slice();
    let lastBark = -9;
    combat.engage(o, p.kind, {
      mode, skill: f.skill ?? 0.4, aggression: f.aggression ?? 0.6, toughness: f.toughness ?? 0.5, name: e?.name || r.name,
      onMoment: m => {                     // they shout: what their brain wrote first, then their own few
        if (clock - lastBark < 2.5 || isDown(o, p.kind)) return;
        const ai = barks.length > 0 && r.source === 'llm';   // (their brain's bark is AI-written: "(AI)" on its caption)
        const text = barks.length ? barks.shift() : pick(FIGHT_BARKS[m] || [null]);
        if (!text) return;
        lastBark = clock;
        link.sayLine({ name: e?.name || r.name || 'Them', text, follow: () => posOf(o), shout: true, secs: 1.6, speaker: o.h, key: e?.id,
                       prio: PRIO.urgent, r: { emotion: 'angry', intensity: 0.9, voice_id: e?.voice || r.voice_id, voice: r.voice, ai } });
      },
      onEnd: res => { note('scuffle over', e?.id, res?.outcome || res); if (e) remember(p, e); },
    });
    note('scuffle', e?.id, mode);
    return true;
  }
  /** they ring Triple Zero a moment later (if they're still up to it): a report the police can act on (once per event:
   *  crime.js witnessReport decides what it's worth), and a toast when the player is close enough to see them do it */
  function callPolice(p, r, ev) {
    const o = p.o, id = ident.get(o)?.id || r.npc_id;
    SP.after(1.8, () => {
      if (isDown(o, p.kind) || (p.kind === 'ch' && o.state === 'gone')) return;
      if (ev && !ev.reported) {
        ev.reported = true;
        note('000', id, ev.type);
        const report = { x: ev.x, z: ev.z, kind: REPORT_KIND[ev.type] || ev.type, by: id };
        if (Number.isFinite(ev.t)) report.t = ev.t;                   // when they saw it (game time), not when they rang
        try { ctx.crime?.witnessReport?.(report); } catch (err) { console.warn('cityai witnessReport', err); }
      }
      if (r.name && Math.hypot(o.x - player.x, o.z - player.z) < 35) ctx.toast?.(`${r.name} is calling Triple Zero`, 2.5);
    });
  }
  function guessVoice(e) {                 // before the service has named them: the voice their looks suggest
    if (e.look?.voiceId) return e.look.voiceId;   // a character with a voice of their own (src/characters2026.js: accent in the voice)
    const h = e.hints, f = h.gender === 'female', g = f ? 'f' : 'm';
    const band = h.age >= 58 ? 'old' : h.age && h.age < 30 ? 'young' : 'mid';
    // the service's crowd voice pools (GET /health): a stable pick per person, sent along as hints.voice so the
    // service gives them the same voice and their "Oi!" and what they say next match (ai/agents/identity.py)
    const pools = link.info?.voice_pools, a = h.archetype;
    const pool = pools && (pools[`${a}.${g}_${band}`] || pools[`${a}.${g}`] || pools[`${g}_${band}`]);
    if (pool?.length) return pool[hashN(e.id) % pool.length];
    if (a === 'crackhead') return f ? 'ch_au_f1' : ['ch_au_m1', 'ch_au_m2', 'ch_au_m3'][hashN(e.id) % 3];
    if (a === 'tradie' && !f) return 'tradie_m';
    return `aus_${g}_${band}`;
  }
  function instant(o, kind, idx, lines) {   // on the spot, before any service round trip
    if (!lines?.length || isDown(o, kind)) { note('instant skipped', kind, isDown(o, kind)); return; }
    const e = idOf(o, kind, idx);
    note('instant', e.id);
    // a crowd person's shout comes from their own recorded few (data/reactions.json near_shout: 14 lines, 5 per voice,
    // no repeats) instead of the same four for everyone
    const text = ((kind === 'ped' || kind === 'loc') && Reactions.ready && Reactions.pick('near_shout', e.voice || guessVoice(e))) || pick(lines);
    link.sayLine({ name: e.name || (kind === 'ch' ? 'Crackhead' : kind === 'esh' ? 'Eshay' : 'Pedestrian'), text, follow: () => posOf(o), shout: true, secs: 1.2, speaker: o.h,
                   key: e.id, prio: PRIO.urgent,
                   r: { emotion: 'angry', intensity: 0.8, voice_id: e.voice || guessVoice(e), voice: { female: o.h?.look?.female, pitch: o.h?.look?.female ? 1.15 : 0.9 } } });
  }

  // ------------------------------------------------------------------ near misses (the player driving at people)
  const passes = new Map();             // person -> { minD, maxV, cx, cz, cy, kind, idx }
  let _lane = {};
  function limitAt(x, z) {
    const q = RN?.nearestLanePoint?.(x, z, 20, _lane, () => true);
    return Math.round((q?.edge?.vlim ? q.edge.vlim * 3.6 : 50) / 10) * 10;
  }
  const FOOT = new Set([3, 4, 5, 11, 12, 13]);     // W.surfaceAt codes people walk on (footpaths, plazas, the Mall, parks)
  const onFootpath = (x, z) => FOOT.has(W.surfaceAt?.(x, z));
  function perceiveDriving() {
    const car = player.driving;
    if (!car?.mesh || Math.abs(car.v || 0) < 5) { if (passes.size) resolvePasses(true); return; }
    const cx = car.x ?? car.mesh.position.x, cz = car.z ?? car.mesh.position.z, v = Math.abs(car.v), cy = car.y || 0;
    for (const c of nearby(cx, cz, 12)) {
      if (c.kind === 'drv' || isDown(c.o, c.kind)) continue;
      if (car.elevated || Math.abs(cy - groundAt(c.o.x, c.o.z)) > 2) continue;       // up on a deck over their heads: no near miss
      const g = carGap(car, c.o.x, c.o.z);
      let s = passes.get(c.o);
      if (!s) { if (g > 6) continue; s = { minD: 99, maxV: 0, cx, cz, cy, kind: c.kind, idx: c.idx, last: clock }; passes.set(c.o, s); }
      s.last = clock;
      if (g < s.minD) { s.minD = g; s.cx = cx; s.cz = cz; s.cy = cy; s.foot = onFootpath(cx, cz); }
      s.maxV = Math.max(s.maxV, v);
    }
    resolvePasses(false);
  }
  function resolvePasses(all) {
    const car = player.driving;
    let best = null;
    for (const [o, s] of passes) {
      const g = car?.mesh ? carGap(car, o.x, o.z) : 99;
      if (!all && g < s.minD + 1.5 && g < 12 && clock - s.last < 0.5) continue;      // still going past
      passes.delete(o);
      const kmh = Math.round(s.maxV * 3.6), limit = limitAt(s.cx, s.cz);
      if (s.minD > 2.2 || kmh < (s.foot ? 20 : Math.max(limit + 8, 35))) continue;       // on the footpath anything over 20 is mad
      const e = ident.get(o);
      if (e && grudges.get(e.id)?.nearMissT > clock - 25) continue;                 // they've already had a go
      if (!best || s.minD < best.s.minD) best = { o, s };
    }
    if (!best || clock - lastEventT < 3) return;
    const { o, s } = best;
    // a wall or a shelter between them and the car: it never came at them
    if (sightBlocked(env, o.x, groundAt(o.x, o.z) + EYE, o.z, s.cx, s.cy + 1.3, s.cz)) { note('near miss behind cover', s.kind, s.idx); return; }
    note('near miss', s.kind, s.idx, +s.minD.toFixed(2), Math.round(s.maxV * 3.6));
    const kmh = Math.round(s.maxV * 3.6), limit = limitAt(s.cx, s.cz);
    const danger = Math.round(clamp(1.15 - s.minD / 5, 0, 1) * clamp((kmh - 15) / 55, 0.25, 1) * 100) / 100;
    const target = { o, kind: s.kind, idx: s.idx, role: 'target', d: s.minD, saw: true, heard: true, visibility: 0.95, danger };
    if (s.kind === 'ped') o.scared = Math.max(o.scared || 0, 2);                   // jump back and hurry off
    instant(o, s.kind, s.idx, danger > 0.5 ? INSTANT.near : INSTANT.nearTimid);
    const e = idOf(o, s.kind, s.idx);
    grudges.set(e.id, { ...(grudges.get(e.id) || {}), o, kind: s.kind, idx: s.idx, until: clock + 900, lastApproach: clock, nearMissT: clock });
    const people = [target, ...witnessesFor(o, s.kind, s.cx, s.cz, { r: 18, max: 4, dangerAt: 0.3, ey: s.cy + 1.3 })];
    sendEvent('dangerous_driving', { speed_kmh: kmh, speed_limit_kmh: limit, nearest_npc_distance_m: Math.round(s.minD * 10) / 10, collision: false,
                                     ...(s.foot ? { on_footpath: true } : {}) },
      people, { x: s.cx, z: s.cz });
  }

  // ------------------------------------------------------------------ hooks into what the game already does
  // a vehicle (or a running player) hits a pedestrian: src/osm/peds.js Pedestrians.hit, called by crime.js / main.js
  const peds = ctx.peds;
  if (peds && !peds._aiWrapped) {
    const orig = peds.hit.bind(peds);
    peds.hit = (p, o, downT) => {
      const ok = orig(p, o, downT);
      try { if (ok && o && (o.player || o.veh || o.mass)) onPedHit(p, o); } catch (err) { console.warn('cityai hit', err); }
      return ok;
    };
    peds._aiWrapped = true;
  }
  function onPedHit(p, o) {
    const idx = peds.list.indexOf(p);
    const byCar = !!o.car, byScooter = !byCar && !!o.veh;
    const v = byCar ? Math.abs(o.car.v || 0) : Math.hypot(o.vx || 0, o.vz || 0);
    const target = { o: p, kind: 'ped', idx, role: 'target', d: 0, saw: true, heard: true, visibility: 1, danger: 1 };
    const type = (byCar || byScooter) && v >= 3 ? 'player_hit_npc' : 'player_bumped_npc';
    bumpedAt.set(p, clock);
    if (clock - lastEventT < (type === 'player_bumped_npc' ? 3 : 1.2)) return;
    const people = [target, ...(type === 'player_hit_npc' ? witnessesFor(p, 'ped', p.x, p.z, { r: 26, dangerAt: 0.5, ey: groundAt(p.x, p.z) + 1.2 }) : [])];
    sendEvent(type, { speed_kmh: Math.round(v * 3.6), collision: true, vehicle: byCar ? 'car' : byScooter ? 'scooter' : 'foot' }, people, { x: p.x, z: p.z });
  }
  // a carjacking: crime.js enterCar pulls the driver out (a civilian in S.officers who legs it)
  const crime = ctx.crime;
  if (crime && !crime._aiWrapped) {
    const orig = crime.enterCar;
    crime.enterCar = (...a) => {
      const before = crime.S.officers.length;
      const ok = orig(...a);
      try { if (ok) { const d = crime.S.officers.slice(before).find(x => x.civilian); if (d) onCarjack(d); } } catch (err) { console.warn('cityai carjack', err); }
      return ok;
    };
    crime._aiWrapped = true;
  }
  function onCarjack(d) {
    drivers.push(d); if (drivers.length > 6) drivers.shift();
    const car = player.driving;
    if (car) lastCar = { model: car.mesh?.userData?.model || car.type || 'car', t: clock, car, stolen: true };
    const model = car?.mesh?.userData?.model || car?.type || 'car';
    const target = { o: d, kind: 'drv', idx: drivers.length - 1, role: 'target', d: 1.5, saw: true, heard: true, visibility: 1, danger: 0.8 };
    sendEvent('player_stole_vehicle', { car: CAR_NAMES[model] || 'car' }, [target, ...witnessesFor(d, 'drv', d.x, d.z, { r: 22, max: 4, dangerAt: 0.3 })], { x: d.x, z: d.z });
  }
  function onPunch(o) {
    lastPunchT = clock;
    attention.loud(o.x, o.z, 16);                    // (a punch thrown: heads turn)
    const kind = ctx.crackheads?.includes(o) ? 'ch' : ctx.eshays?.includes(o) ? 'esh' : ctx.locals?.list?.includes(o) ? 'loc' : 'ped';
    const idx = listIndex(o, kind);
    const target = { o, kind, idx, role: 'target', d: 1, saw: true, heard: true, visibility: 1, danger: 0.9 };
    // (crackheads and eshays: their own script speaks for them; the witnesses still react)
    sendEvent('player_punched_npc', { collision: true }, [target, ...witnessesFor(o, kind, o.x, o.z, { r: 20, max: 5, dangerAt: 0.4 })], { x: o.x, z: o.z },
      { quiet: kind === 'ch' || kind === 'esh' });
  }
  function onGiveMoney(c, amount = '$2') {
    const idx = listIndex(c, 'ch');
    sendEvent('player_gave_money', { amount }, [{ o: c, kind: 'ch', idx, role: 'target', d: 1.2, saw: true, heard: true, visibility: 1, danger: 0 }],
      { x: c.x, z: c.z }, { quiet: true });
  }

  // ------------------------------------------------------------------ recognition: walking up to someone you wronged
  let grudgeT = 0;
  function perceiveApproach(dt) {
    grudgeT -= dt; if (grudgeT > 0) return;
    grudgeT = 0.25;
    if (player.driving || player.riding || link.typing) return;
    for (const [id, g] of [...grudges, ...friends]) {
      const map = grudges.get(id) === g ? grudges : friends;
      if (clock > g.until) { map.delete(id); continue; }
      const o = g.o;
      if (idOf(o, g.kind, g.idx).id !== id) { map.delete(id); continue; }   // they've been swapped for someone else
      if (isDown(o, g.kind) || clock - g.lastApproach < 45 || clock - lastEventT < 6) continue;
      if (held.get(o)?.cv) { g.lastApproach = clock; continue; }              // (talking to you already: no "you again?" over it)
      const d = Math.hypot(o.x - player.x, o.z - player.z);
      if (d > 4) continue;
      const seen = perceive({ o }, { x: player.x, z: player.z, y: playerEye() - 0.1, loud: false });
      if (!seen.saw) continue;                                                  // they have to see it's you
      g.lastApproach = clock;
      sendEvent('player_approached', map === friends ? { recognised: 'friendly' } : {}, [{ o, kind: g.kind, idx: g.idx, role: 'target', d, saw: true, heard: true, visibility: seen.visibility, danger: 0 }], { x: o.x, z: o.z });
      return;
    }
  }

  // ------------------------------------------------------------------ talking to anyone (T)
  let facing = null, facingT = 0, micTarget = null;
  const held = new Map();               // person -> { until, kind, face, far, stop, cv } (standing still while you talk)
  // the street noticing you on foot: glances, a runner's near miss (src/talk.js)
  const attention = createAttention({ player, peds: ctx.peds, link, speech: SP, nearby: (x, z, r) => nearby(x, z, r),
    talking: o => held.has(o), nameOf: o => ident.get(o)?.name || '' });
  // the police (src/coptalk.js): QPS officers on foot and SERT operators answer T in their own (scripted) way
  const copTalk = createCopTalk({ player, link, W, subtitle: ctx.subtitle, crime: () => ctx.crime, swat: () => ctx.swat });
  const isCop = c => c && (c.kind === 'cop' || c.kind === 'sert');
  function whoIsInFront() {
    if (player.driving || player.riding) return null;
    const fx = Math.sin(player.heading), fz = Math.cos(player.heading), py = playerEye();
    let best = null, bs = 1e9;
    for (const c of nearby(player.x, player.z, 2.6).concat(copTalk.candidates(player.x, player.z, 2.6))) {
      if (isDown(c.o, c.kind) || c.kind === 'drv' || ctx.combat?.isFighting?.(c.o)) continue;
      const dx = c.o.x - player.x, dz = c.o.z - player.z, d = Math.max(0.01, c.d);
      const dot = (dx * fx + dz * fz) / d;
      if (dot < 0.35) continue;
      const score = d - dot;
      if (score < bs && !sightBlocked(env, player.x, py, player.z, c.o.x, groundAt(c.o.x, c.o.z) + EYE, c.o.z)) { bs = score; best = c; }
    }
    return best;
  }
  /** who would hear you talk out loud right now: the best person in the cone in front of you (null: nobody) */
  function micCandidate() {
    if (player.driving || player.riding) return null;
    const fx = Math.sin(player.heading), fz = Math.cos(player.heading), py = playerEye(), cosH = Math.cos(MIC.half);
    let best = null, bs = 1e9;
    for (const c of nearby(player.x, player.z, MIC.range).concat(copTalk.candidates(player.x, player.z, MIC.range))) {
      if (isDown(c.o, c.kind) || c.kind === 'drv' || ctx.combat?.isFighting?.(c.o)) continue;
      const dx = c.o.x - player.x, dz = c.o.z - player.z, d = Math.max(0.01, c.d);
      const dot = (dx * fx + dz * fz) / d;
      if (dot < cosH) continue;
      const score = d * (1 + 2.5 * (1 - dot));            // (near and straight ahead first)
      if (score < bs && !sightBlocked(env, player.x, py, player.z, c.o.x, groundAt(c.o.x, c.o.z) + EYE, c.o.z)) { bs = score; best = c; }
    }
    return best;
  }
  // Standing still for someone: you (a conversation: h.cv) or another person (a chat). A walker stops and turns in their
  // own module (src/osm/peds.js talkHold: a stop in a step, head first, route and goal kept); a crackhead stands and
  // faces you (main.js Crackhead talkTo); an eshay's pack stops round him (src/eshays.js); someone on a bench turns their
  // head. Without talkHold (an older peds, the tests' fakes) a walker is eased down by their own pace and pinned here.
  function hold(c, secs, face = null, { far } = {}) {
    const o = c.o;
    let h = held.get(o);
    if (!h) { h = { t0: clock }; held.set(o, h); }
    h.until = clock + secs; h.x = o.x; h.z = o.z; h.face = face; h.kind = c.kind;
    h.far = far || h.far || TALK.far;                  // (talking out loud from further away: they stay for it)
    if (c.kind === 'ped') {
      if (ctx.peds?.talkHold?.(o, face || player)) h.stop = true;
      else if (!h.zeroed) { h.speed = o.speed; h.zeroed = true; o.speed = 0; }
    } else if (c.kind === 'ch') o.talkTo = face || player;
    return h;
  }
  function release(o, h) {
    if (h.stop) ctx.peds?.talkRelease?.(o);           // on their way again, from where they stand (their route kept)
    if (h.zeroed && h.speed !== undefined) o.speed = h.speed;
    if (h.kind === 'ch') o.talkTo = null;
    if (h.kind === 'loc' && o.h) o.h.lookYaw = 0;
    held.delete(o);
  }
  const lineLive = l => !!l && typeof l.live === 'function' && l.live();
  // the conversation waiting for its answer: { c, e, st (stamp), rid, beat (the thinking subtitle), answered, prevLine }
  let conv = null;
  /** the request for an answer is off (walked off, respawned, another conversation); keep: the same person was asked
   *  something new (they stay for it) */
  function dropConv(why, keep = false) {
    const me = conv;
    if (!me) return;
    conv = null;
    note('talk dropped', why, me.e.id);
    if (!keep) me.beat?.end();
    if (!me.answered) link.post('/cancel', { request_id: me.rid }, 2000);
    const h = held.get(me.c.o);
    if (h && !keep) { if (h.cv?.phase === 'think') goSoon(h, why === 'walked off' ? TALK.watch : 0.4); else if (!h.cv) h.until = Math.min(h.until, clock + 0.5); }
  }
  /** you press T at someone (or say something out loud to them): they stop and face you, and the box opens */
  function talk(o = {}) {
    const c = o.voice ? (o.target || micTarget || micCandidate()) : (facing || whoIsInFront());
    if (!c) return false;
    if (isCop(c)) { note('talk', c.kind); return copTalk.talk(c, { text: o.text, voice: o.voice }); }   // (the police: src/coptalk.js)
    if (!o.voice && link.ai?.gate && !link.ai.gate.canTalk()) return false;   // (too soon: "Give them a sec..." - nobody stopped for it)
    const e = idOf(c.o, c.kind, c.idx);
    if (chat && (chat.a.o === c.o || chat.b.o === c.o)) interruptChat();
    if (c.kind === 'ped' || c.kind === 'loc') promote(c.o);           // someone you've talked to stays themselves
    const cv = converse(c, e, o.voice ? MIC.keep : TALK.far);
    if (o.voice) attention.loud(player.x, player.z, 8);               // (talking out loud: heads turn)
    const send = text => ask(c, e, cv, text);
    if (o.text) { send(o.text); return true; }          // said out loud: straight to them
    if (!link.openTalk(e.name || 'them', send, o)) return false;
    cv.listenT = clock;
    return true;
  }
  /** the conversation with c: started (they stop and turn to you) or carried on (a goodbye on its way is called off) */
  function converse(c, e, far) {
    let h = held.get(c.o);
    if (!h?.cv) {
      h = hold(c, TALK.listen, null, { far });
      h.cv = { phase: 'listen', e, n: 0, line: null, reply: null, prev: null, listenT: clock };
      note('talk', e.id, c.kind);
    } else {
      h.far = Math.max(h.far || 0, far);
      if (h.stop) ctx.peds?.talkHold?.(c.o, player);               // (back to facing you)
    }
    const cv = h.cv;
    if (cv.phase === 'stay' || cv.phase === 'bye') { cv.prev = 'stay'; cv.phase = 'listen'; h.until = Math.max(h.until, clock + TALK.listen); }
    cv.listenT = clock;
    return cv;
  }
  /** you said text to them: a nod, the thinking beat, the request; their own line if no answer comes in time */
  function ask(c, e, cv, text) {
    const h = held.get(c.o);
    if (!h || h.cv !== cv) { note('talk dropped', 'released', e.id); return; }   // (gone meanwhile: danger, a fight)
    if (conv) dropConv(conv.c.o === c.o ? 'asked again' : 'superseded', conv.c.o === c.o);   // (one conversation at a time)
    bump(c.o);                                   // a newer interaction: anything still coming for them is stale
    cv.n++;
    cv.prev = null;
    h.until = Math.max(h.until, clock + TALK.slow + 2);
    // what they could offer to do about it (never more than this: src/npc/activities.js availableActions)
    const offered = c.kind === 'ped' ? (ctx.activities?.availableActions?.(c.o, { text }) || []) : [];
    const me = conv = { c, e, st: stamp(c), rid: link.rid('talk'), beat: null, answered: false, offered, t0: clock, prevLine: lineLive(cv.line) ? cv.line : null };
    if (cv.phase !== 'answer') cv.phase = 'think';
    SP.after(0.25, () => { if (conv === me && !lineLive(me.prevLine) && !isDown(c.o, c.kind)) gesture(c.o, 'nod'); });   // (heard you)
    SP.after(TALK.think, () => {                 // thinking: a glance away and a "hmm" while the answer (and its voice) comes
      if (conv !== me || me.answered || lineLive(me.prevLine)) return;   // (still saying their last: no "hmm" over it)
      const persona = StreetLines.personaOf?.(c.o, c.kind) || 'bloke';
      me.beat = ctx.subtitle(`${e.name || 'Stranger'}: "${thinkingText(persona)}"`, TALK.slow + 4, false, null, { key: e.id, prio: PRIO.convo, speaker: c.o.h }) || null;
      if (c.o.talk) { c.o.talk.aside = (Math.random() < 0.5 ? -1 : 1) * 0.4; SP.after(1.1, () => { if (c.o.talk) c.o.talk.aside = 0; }); }
    });
    // no answer by then (the service slow, or down): their own line for it, in their own voice
    SP.after(link.online ? TALK.slow : TALK.offline, () => { if (conv === me && !me.answered) answer(me, null, link.online ? 'slow' : 'offline'); });
    // a 2026 character: what they (and the others in their scene) just said in their sequence, so the reply follows on
    const scene = c.kind === 'c26' ? [c.o, c.o.owner, ...((c.o.owner || c.o).comps || [])].map(x => x?.npcIdentity?.id).filter(Boolean) : null;
    const recent = scene ? (link.recentLines?.(scene, 90) || []) : [];
    link.post('/conversation', { request_id: me.rid, npc_id: e.id, player_id: link.playerId, text, npc: e.hints,
      facts: directionFacts(W, text, c.o.x, c.o.z), context: { place: place(c.o.x, c.o.z), time: gameTime(), activity: activityOf(c.o), ...worldTime(),
        situation: gameSituation(c.o),
        ...(recent.length ? { recent_lines: recent } : {}) },
      ...(offered.length ? { available_actions: offered } : {}) }, 16000).then(r => {
      SP.after(0, () => {                        // on the game clock: an answer that lands while paused waits
        if (conv !== me) return;                 // walked off, superseded, too late or respawned (dropConv said why)
        if (r) { answer(me, r); return; }
        const wait = TALK.offline - (clock - me.t0);   // (no service: still the thinking beat first)
        if (wait > 0.02) SP.after(wait, () => { if (conv === me) answer(me, null, 'offline'); }); else answer(me, null, 'offline');
      });
    });
  }
  /** the answer (r: the service's; null: their own line for it) - said once anything they're still saying is over */
  function answer(me, r, why = '') {
    if (conv !== me) return;
    conv = null; me.answered = true;
    const { c, e } = me, h = held.get(c.o), cv = h?.cv;
    if (!r) { note('talk fallback', why, e.id); link.post('/cancel', { request_id: me.rid }, 2000); }
    let reply = r;
    if (!reply) {
      // first time: what they say when you talk to them, and they stay for more; after that, a brush-off and they go
      const first = !cv || cv.n <= 1;
      const off = StreetLines.lineFor(c.o, first ? 'player_talks_to_them' : 'brush_off', { kind: c.kind, voice: e.voice });
      reply = { name: e.name || 'Them', speech: off?.text || pick(first ? ['Yeah? What\'s up?', 'Hi. Can I help?'] : ['Sorry, gotta go.', 'Dunno, sorry.', 'Not now, sorry.']),
                emotion: off?.emotion || 'neutral', gesture: first ? 'none' : 'shrug', leave: !first, own: true,
                ...(off ? { voice_id: off.voice_id, intensity: off.intensity, delivery: off.delivery || '' } : e.voice ? { voice_id: e.voice } : {}) };
    }
    if (r?.name) e.name = r.name;
    if (r?.thought) note('thinks', e.id, r.thought, r.player_was, r.action, r.interest);
    const go = () => {
      const gone = Math.hypot(c.o.x - player.x, c.o.z - player.z) > TALK_RANGE ? 'walked off' : stale(c, me.st);
      const hh = held.get(c.o);
      if (gone || !hh?.cv) { note('talk dropped', gone || 'released', e.id); me.beat?.end(); if (hh?.cv) goSoon(hh, TALK.watch); return; }
      const a = reply.action || 'none', timing = actionTiming(a);
      // still current - or, once they've started saying it, a newer question doesn't cut them off mid-sentence
      let line = null;
      const valid = () => { const w = stale(c, me.st); return !w || (w === 'superseded' && !!line?.started); };
      line = act({ ...c, role: 'target' }, reply, { prio: PRIO.convo, valid, later: timing === 'later' }) || null;
      if (!line) me.beat?.end();
      if (timing === 'now') return;              // run, shove, fight: as it's said (combat / leave have them now)
      const cv2 = hh.cv;
      Object.assign(cv2, { phase: 'answer', line, reply, answerT: clock, doneT: undefined, action: timing === 'later' ? a : null, st: me.st, offered: me.offered });
      hh.until = Math.max(hh.until, clock + TALK.answerCap + 4);
      // something they offered to do (show you the way...): checked again and started as they finish saying it
      if (r?.proposal && a === 'none') offer(c, e, r.proposal, me.offered, Math.min(3, 1.2 + (reply.speech || '').length * 0.05), me.st);
    };
    if (lineLive(me.prevLine)) {                 // still saying the last answer: this one waits for it (never cuts it off)
      const t0 = clock, wait = () => { if (lineLive(me.prevLine) && clock - t0 < TALK.answerCap) SP.after(0.1, wait); else go(); };
      wait();
    } else go();
  }
  /** what they do once they've said it: their brain's action, or stay for your next line, or a goodbye (src/talk.js) */
  function afterLine(o, h, cv) {
    const kind = h.kind, c = { o, kind, idx: listIndex(o, kind), role: 'target' }, e = cv.e, reply = cv.reply || {};
    if (cv.action) {                              // walk off, storm off, ring the police: now they've said it
      const a = cv.action; cv.action = null;
      note('after', e.id, a);
      doAction(c, reply, null);
      if (held.get(o) === h) { if (a === 'call_police' && kind === 'ped') goSoon(h, 2); else end(o, h, a); }   // (on the phone, then off)
      return true;
    }
    const d = Math.hypot(o.x - player.x, o.z - player.z);
    if (d > h.far) { goSoon(h, TALK.watch); note('after', e.id, 'you walked off'); return false; }
    const persona = StreetLines.personaOf?.(o, kind) || 'bloke';
    const plan = afterAnswer({ persona, stay_s: reply.stay_s, exchanges: cv.n, emotion: reply.emotion, saidBye: !!reply.leave || BYE.test(reply.speech || ''),
                               busy: !!(o.nav && o.nav.state === 'moving') || !!o.explicit || (o.briskT > 0) });
    note('after', e.id, plan.stay ? `stay ${plan.secs.toFixed(1)}` : 'goodbye', persona);
    if (plan.stay) { cv.phase = 'stay'; h.until = clock + plan.secs; return false; }
    if (reply.leave || BYE.test(reply.speech || '')) { gesture(o, 'wave'); goSoon(h, 0.9); return false; }   // (said goodbye already: a wave and off)
    sayBye(o, h, cv);
    return false;
  }
  function sayBye(o, h, cv) {
    const e = cv.e, reply = cv.reply || {}, d = Math.hypot(o.x - player.x, o.z - player.z);
    // (a street line is said the way it was recorded: its emotion, intensity and delivery note)
    const sl = reply.parting ? null : StreetLines.lineFor(o, 'friendly_chat_close', { kind: h.kind, voice: e.voice });
    const text = reply.parting || sl?.text || pick(BYE_LINES);
    const how = sl?.text ? { emotion: sl.emotion, intensity: sl.intensity, delivery: sl.delivery || '' } : { emotion: 'neutral' };
    const line = d < 5 ? act({ o, kind: h.kind }, { name: e.name || 'Them', gesture: 'wave', ...how, speech: text, voice_id: sl?.voice_id || e.voice }, { prio: PRIO.convo }) : null;
    if (!line) gesture(o, 'wave');
    goSoon(h, 0.9, line || null);
    note('bye', e.id, line ? text : '(wave)');
  }
  /** they're about to go: a moment (secs at least; their goodbye line said, or TALK.byeCap of it) and they're off */
  function goSoon(h, secs, line = null) {
    if (!h.cv) { h.until = Math.min(h.until, clock + secs); return; }
    Object.assign(h.cv, { phase: 'bye', byeT: clock, byeFor: secs, byeLine: line });
  }
  function end(o, h, why) {
    if (h.cv) note('talk over', h.cv.e.id, why);
    release(o, h);
    return true;
  }
  /** one frame of a conversation (true: it's over and they're released) */
  function talkStep(o, h, cv) {
    const d = Math.hypot(o.x - player.x, o.z - player.z);
    switch (cv.phase) {
      case 'listen':                               // the talk box is open
        if (link.typing) { h.until = Math.max(h.until, clock + 1.5); break; }
        if (clock - cv.listenT < 0.6) break;
        if (cv.prev) { cv.phase = cv.prev; cv.prev = null; h.until = Math.max(h.until, clock + 3); break; }   // (closed: back to waiting)
        return end(o, h, 'nothing said');
      case 'think':                                // the answer's on its way (dropConv / answer move it on)
        if (!conv || conv.c.o !== o) { if (clock > h.until) return end(o, h, 'no answer'); }
        break;
      case 'answer':                               // saying it: they stand and say all of it
        if (lineLive(cv.line) && clock - cv.answerT < TALK.answerCap) break;
        if (cv.doneT === undefined) cv.doneT = clock;
        // (a beat after the last word; or you're typing your next line, or it's on its way: they wait for it)
        if (clock - cv.doneT < TALK.leaveBeat || link.typing || (conv && conv.c.o === o)) break;
        return afterLine(o, h, cv);
      case 'stay':                                 // waiting for your next line
        if (d > h.far) { goSoon(h, TALK.watch); break; }   // you walked off: they watch you go, then go on themselves
        if (link.typing || (conv && conv.c.o === o)) h.until = Math.max(h.until, clock + 1.5);
        if (clock > h.until) sayBye(o, h, cv);
        break;
      case 'bye':
        if (clock - cv.byeT < cv.byeFor) break;
        if (lineLive(cv.byeLine) && clock - cv.byeT < TALK.byeCap) break;
        return end(o, h, 'bye');
    }
    return false;
  }

  // ------------------------------------------------------------------ what they offered to do: checked again, run, reported
  // The service may attach a proposal (one of the actions it was offered). The world may have changed while it was
  // thinking, so it is validated again here (src/npc/activities.js validateProposal) before it runs. What really
  // happened goes back to the service (/action_result): only a success becomes a memory, and recognition here.
  const commitments = new Map();        // actionId -> { e, kind, o, label }
  const friends = new Map();            // id -> { o, kind, until, lastApproach } people you got on with (they helped you)
  function report(e, res, label) {
    link.post('/action_result', { npc_id: e.id, player_id: link.playerId, action_id: res.actionId || null, action: res.action, target_id: res.targetId ?? null,
      label: label || '', state: res.state, reason: res.reason || null, ...worldTime() }, 6000);
  }
  function offer(c, e, proposal, offered, delay, st) {
    const A = ctx.activities;
    if (!A) return;
    SP.after(Math.min(delay, 3), () => {
      const why = stale(c, st);
      if (why) { note('offer dropped', why, e.id); return; }
      const v = A.validateProposal(c.o, proposal, offered);
      const label = offered.find(x => x.target_id === proposal.target_id)?.label || '';
      if (!v.ok) { note('offer refused', v.reason, e.id); report(e, { action: proposal.type, targetId: proposal.target_id, state: 'failed', reason: v.reason }, label); return; }
      const h = held.get(c.o); if (h) release(c.o, h);              // off they go: the conversation's hold lets go
      const res = A.command(c.o, A.proposalRequest(proposal), { explicit: true, origin: 'conversation' });
      if (!res.accepted) { note('offer failed', res.reason, e.id); report(e, { action: proposal.type, targetId: proposal.target_id, state: 'failed', reason: res.reason }, label); return; }
      note('offer', e.id, proposal.type, proposal.target_id || '');
      commitments.set(res.actionId, { e, kind: c.kind, o: c.o, label });
    });
  }
  const DONE_LINES = ['Here you go.', 'There you are, mate.', 'This is it.', 'Here we are. Easy as.'];
  ctx.activities?.onResult?.((res, o) => {
    const cm = commitments.get(res.actionId);
    if (!cm) return;
    commitments.delete(res.actionId);
    note('result', cm.e.id, res.action, res.state, res.reason || '');
    report(cm.e, res, cm.label);
    if (res.state === 'succeeded' && o) {
      friends.set(cm.e.id, { o, kind: cm.kind, idx: listIndex(o, cm.kind), until: clock + 1800, lastApproach: clock, why: res.action });
      if (res.action === 'lead_to' && Math.hypot(o.x - player.x, o.z - player.z) < 10)
        link.sayLine({ name: cm.e.name || 'Them', text: pick(DONE_LINES), follow: () => posOf(o),
                       speaker: o.h, key: cm.e.id, prio: PRIO.convo, r: { voice_id: cm.e.voice, emotion: 'happy', intensity: 0.4 } });
    }
  });

  // ------------------------------------------------------------------ NPCs chatting with each other
  // Two people close together near the player (on foot) have a short chat: one request writes (or reuses) the whole
  // exchange, they stop, face each other and take turns, one line at a time (background chatter: it waits for a gap
  // while anyone more important is talking). It ends if the player walks off or talks to one of them. Proximity-
  // triggered only, a few times a minute at most (and budgeted on the server).
  let chatT = 6 + Math.random() * 6, chat = null;
  function findPair() {
    const near = nearby(player.x, player.z, 11).filter(c => c.kind !== 'drv' && c.kind !== 'ch' && !isDown(c.o, c.kind)
      && !held.has(c.o) && !(c.o.scared > 0) && c.o !== facing?.o && c.o.h?.root?.visible && !c.o.scripted);   // (the 2026 characters have their own scenes)
    for (const c of near) idOf(c.o, c.kind, c.idx);
    // src/npc/social.js: both free, the same reachable area and level, they see each other, no danger, room to stand,
    // activities that go together, not on a social cooldown (proximity alone is not enough)
    if (ctx.social) return ctx.social.selectPair(near, { now: clock, env, peds: ctx.peds, held: o => held.has(o), explicit: o => !!o.explicit,
      threatNear: ctx.activities?.threatNear });
    for (let i = 0; i < near.length; i++) {
      for (let j = i + 1; j < near.length; j++) {
        const a = near[i], b = near[j], d = Math.hypot(a.o.x - b.o.x, a.o.z - b.o.z);
        if (d > 0.7 && d < (a.kind === 'loc' && b.kind === 'loc' ? 3.2 : 2.4)) return [a, b];
      }
    }
    return null;
  }
  async function startChat() {
    const pair = findPair();
    if (!pair) return;
    const [a, b] = pair, ea = idOf(a.o, a.kind, a.idx), eb = idOf(b.o, b.kind, b.idx);
    const me = chat = { a, b, ea, eb, alive: true, ep: epoch };
    const on = () => chat === me && me.alive && me.ep === epoch;
    hold(a, 40, b.o); hold(b, 40, a.o);
    note('chat', ea.id, eb.id);
    // who they are to each other (never assumed: strangers unless they share something both know)
    const rel = ctx.social?.context(a.o, b.o) || { relationship: 'strangers', shared_events: [], activity_a: activityOf(a.o), activity_b: activityOf(b.o), topic: null };
    const res = await link.post('/chatter', { request_id: link.rid('chat'), player_id: link.playerId, a: { npc_id: ea.id, hints: ea.hints },
      b: { npc_id: eb.id, hints: eb.hints }, context: { place: place(a.o.x, a.o.z), time: gameTime() }, relationship: rel }, 12000);
    let said = 0;
    for (const ln of res?.lines || []) {
      if (!on()) break;
      const who = ln.npc_id === ea.id ? a : b, e = who === a ? ea : eb;
      e.name = ln.name; e.voice = e.look?.voiceId || ln.voice_id;   // (a 2026 character keeps their own accented voice)
      if (Math.hypot(who.o.x - player.x, who.o.z - player.z) > 14 || isDown(who.o, who.kind)) break;
      for (let w = 0; w < 10 && on() && SP.busy(PRIO.mission); w += 0.25) await SP.sleep(0.25);   // a gap in anything more important
      if (!on() || SP.busy(PRIO.mission)) break;
      const line = link.sayLine({ name: ln.name, text: ln.text, follow: () => posOf(who.o), shout: false, speaker: who.o.h, key: e.id, prio: PRIO.chatter,
                                  valid: () => on() && !isDown(who.o, who.kind),
                                  // (every /chatter line was written by the AI: now, or earlier and pooled - "(AI)" on it)
                                  r: { voice_id: e.voice || ln.voice_id, emotion: ln.emotion, intensity: 0.4, voice: ln.voice, ai: true } });
      if (!line) break;
      said++;
      await line.done;                           // their voice has finished (or the line was dropped)
      await SP.sleep(0.28);
    }
    // a conversation they both had: something they share from now on (src/npc/social.js)
    if (said >= 2 && ctx.social) ctx.social.record(a.o, b.o, { id: `chat-${Math.round(clock)}-${ea.id.slice(-4)}`, chat: true,
      text: `had a chat at ${place(a.o.x, a.o.z) || 'the city'}${res?.topic ? ` about ${res.topic}` : ''}` }, clock);
    if (chat === me) endChat();
  }
  function endChat() {
    if (!chat) return;
    for (const c of [chat.a, chat.b]) { const h = held.get(c.o); if (h && !h.cv) { h.until = clock + 0.4; h.face = null; } }   // (one you're talking to stays)
    chat = null;
  }
  function interruptChat() {                   // the player talks to one of them: the chat is over, mid-sentence if need be
    if (!chat) return;
    chat.alive = false;
    SP.stop(chat.ea.id); SP.stop(chat.eb.id);
  }

  // ------------------------------------------------------------------ the player respawned: everything pending is stale
  function onRespawn() {
    epoch++;
    dropConv('respawned');
    if (chat) { chat.alive = false; endChat(); }
    for (const [o, h] of held) release(o, h);
    passes.clear();
    note('respawn', epoch);
  }

  // ------------------------------------------------------------------ per frame
  /** the snapshot of what's going on (situationCodes above): the police (src/crime.js S), the car / Lime / e-bike, the
   *  player's health, the water, their kit, the weather; o: the NPC it's for (did the player just barge into them?) */
  function snapshot(o = null) {
    const S = ctx.crime?.S || {};
    const car = player.driving, ride = player.riding;
    const recent = lastCar && (car === lastCar.car || clock - lastCar.t < 25) ? lastCar : null;
    const wm = ctx.waterMode?.();
    const near = nearby(player.x, player.z, 12).length;
    return {
      wanted: S.wanted || 0, chase: (S.wanted || 0) > 0 && (S.units || []).some(u => !u.leaving), copsSee: !!S.seen, siren: (S.sirenLevel || 0) > 0.3,
      car: car ? (car.mesh?.userData?.model || car.type || 'car') : recent?.model || '', stolen: car ? (recent?.stolen ?? true) : !!recent?.stolen,
      lime: !!(ride && !ride.ebike), ebike: !!ride?.ebike, hp: typeof player.hp === 'number' ? player.hp : undefined,
      knife: player.weapon === 'knife', punched: clock - lastPunchT < 45, fightNear: !!ctx.combat?.activeBrawl,
      sprint: !car && !ride && (player.speed || 0) > 5, swim: wm === 'swim' || wm === 'dive', wet: clock - lastWetT < 60,
      kit: ctx.playerLook?.()?.team || '', storm: ctx.weather?.() === 'storm', rain: ctx.weather?.() === 'rain',
      bumped: !!o && clock - (bumpedAt.get(o) ?? -99) < 30, crowd: near >= 8,
    };
  }
  const gameSituation = (o = null) => { try { return situationCodes(snapshot(o)); } catch (err) { console.warn('cityai situation', err); return []; } };

  function update(dt) {
    clock += dt;
    if (player.driving) lastCar = { ...(lastCar?.car === player.driving ? lastCar : { stolen: true }), model: player.driving.mesh?.userData?.model || player.driving.type || 'car', t: clock, car: player.driving };
    try { const wm = ctx.waterMode?.(); if (wm === 'swim' || wm === 'dive') lastWetT = clock; } catch { /* (not made yet) */ }
    perceiveDriving();
    perceiveApproach(dt);
    if (conv) {                                   // waiting for an answer: walked off, or it stopped being current
      const why = Math.hypot(conv.c.o.x - player.x, conv.c.o.z - player.z) > TALK_RANGE ? 'walked off' : stale(conv.c, conv.st);
      if (why) dropConv(why);
    }
    chatT -= dt;
    if (chatT <= 0) {
      chatT = 12 + Math.random() * 12;
      if (!chat && !player.driving && !player.riding && !link.typing && clock - lastEventT > 8 && link.online) startChat();
    }
    if (chat && Math.min(Math.hypot(chat.a.o.x - player.x, chat.a.o.z - player.z), Math.hypot(chat.b.o.x - player.x, chat.b.o.z - player.z)) > 16) chat.alive = false;
    facingT -= dt;
    if (facingT <= 0) { facingT = 0.12; facing = link.typing ? facing : whoIsInFront(); micTarget = link.typing ? micTarget : micCandidate(); }
    attention.update(dt);                               // heads turning at you, a runner's near miss (src/talk.js)
    copTalk.update(dt);                                 // an officer you're talking to (src/coptalk.js)
    for (const [o, h] of held) {                        // stand still, facing the player (peds.update ran first this frame)
      if (ctx.combat?.isFighting?.(o)) { release(o, h); continue; }   // src/combat.js has them now
      if (isDown(o, h.kind || 'ped')) { release(o, h); continue; }
      if (h.cv) { if (talkStep(o, h, h.cv)) continue; }  // a conversation: listen, think, answer, stay or say goodbye
      else if (clock > h.until) { release(o, h); continue; }
      if (h.kind === 'loc' && o.h) {                    // on a bench, busking: the head turns to you
        const f = h.face || player, y = Math.atan2(f.x - o.x, f.z - o.z) - (o.h.root?.rotation?.y ?? 0);
        o.h.lookYaw = clamp(Math.atan2(Math.sin(y), Math.cos(y)), -1.1, 1.1);
      }
      if (h.stop) continue;                             // (src/osm/peds.js talkHold has the body)
      if (h.zeroed && o.h && o.x !== undefined && ctx.peds?.list.includes(o)) {
        // a walker stopped to talk slows to a stop in a step (src/osm/peds.js eases them down), then stays put
        if ((o.v || 0) > 0.05) { h.x = o.x; h.z = o.z; } else { o.x = h.x; o.z = h.z; }
        // and turns to face you at a person's pace (src/osm/peds.js TURN), not snapped round
        const f = h.face || player, want = Math.atan2(f.x - o.x, f.z - o.z), h0 = Number.isFinite(o.heading) ? o.heading : want;
        const d = Math.atan2(Math.sin(want - h0), Math.cos(want - h0)), lim = 4.4 * dt;
        o.heading = h0 + Math.max(-lim, Math.min(lim, d * Math.min(1, dt / 0.13)));
        o.h.setPos(o.x, ctx.groundY(o.x, o.z), o.z, o.heading);
      }
    }
    for (let i = drivers.length - 1; i >= 0; i--) if (!ctx.crime?.S.officers.includes(drivers[i])) drivers.splice(i, 1);
  }

  return {
    update, talk, onPunch, onGiveMoney, onRespawn,
    /** what's going on right now, as the service reads it (codes: situationCodes); o: the NPC it's for */
    situation: gameSituation, snapshot,
    /** the voice this person talks in (src/reactions.js: their scream when a car hits them is in the same voice) */
    voiceOf(o) {
      for (const [kind, list] of personLists()) {
        const idx = list.indexOf(o);
        if (idx >= 0) { const e = idOf(o, kind, idx); return e.voice || guessVoice(e); }
      }
      return null;
    },
    prompt() {
      if (!facing || player.driving || player.riding || link.typing) return '';
      if (isCop(facing)) return facing.kind === 'sert' ? 'T — talk to the SERT operator' : `T — talk to ${copTalk.nameOf(facing.o)}`;
      const e = ident.get(facing.o);
      return `T — type · hold U — say it to ${e?.name || (facing.kind === 'ch' ? 'the crackhead' : 'them')}`;
    },
    /** who would hear you talk out loud now (the cone in front of you): { c, name, o } or null */
    get micTarget() { return micTarget && { c: micTarget, o: micTarget.o, name: ident.get(micTarget.o)?.name || '' }; },
    // debug
    get grudges() { return grudges; }, get held() { return held; }, idOf, nearby, witnessesFor, sendEvent, perceive, stale, stamp,
    copTalk,                                            // (debug: .stats, .chats, .candidates(x, z, r))
    get conv() { return conv; }, get epoch() { return epoch; }, get friends() { return friends; }, get commitments() { return commitments; },
    /** the name the service gave someone ('' before first contact) */
    nameOf: o => ident.get(o)?.name || o.savedName || '',
    findPair, offer,
    /** danger: whatever o was saying to the player or another person is over, now (src/npc/activities.js, before they
     *  get up and get away) */
    interrupt(o, why = 'danger') {
      if (conv && conv.c.o === o) dropConv(why);
      if (chat && (chat.a.o === o || chat.b.o === o)) interruptChat();
      const h = held.get(o); if (h) release(o, h);
      SP.stop(ident.get(o)?.id);
      return true;
    },
    stats: () => ({ grudges: grudges.size, held: held.size, pending: pending.size, drivers: drivers.length, chatting: !!chat, talking: !!conv,
                    noticed: attention.stats }),
    /** the conversation with o: { phase: listen | think | answer | stay | bye, n (lines you've said), line, reply } or null */
    talkOf: o => held.get(o)?.cv || null,
    attention,
    debugChat: () => { chatT = 0; },
    get log() { return dbg; },
  };
}
