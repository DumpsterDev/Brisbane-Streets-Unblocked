// Conversation sequences (docs/DIALOGUE_UPDATED_2026.md "Conversation sequences — 2026 expansion", compiled to
// data/sequences.json by tools/build_sequences.mjs). Reactive barks (crashes, punches, pursuits) stay random one-liners;
// ordinary social moments pick a SEQUENCE and play it in order:
//   personality -> situation/trigger -> choose sequence -> line 1 -> line 2 -> ... -> conditional line -> exit
// Lines inside a sequence are never shuffled. A sequence dies naturally (abort) when the player walks or drives off,
// starts a fight, pulls a weapon, becomes wanted, or a higher-priority event fires.
//
// ===================================================================================================== PUBLIC API
// (helper B, new 2026 characters: this is the contract; everything below it may change, this block won't)
//
//   import { Sequences } from './sequences.js';
//   await Sequences.load();                       // data/sequences.json (+ data/shops.json for the ambient spots)
//   Sequences.init({ link, speech, player, peds, voiceOf, nameOf, wanted, armed, fighting, quiet, spots, ... })  // main.js
//
//   An NPC's personality: npc.personality (or npc.npcIdentity.personality, or npc.h.look.personality) = a roster id.
//   Set it on the new 2026 characters and Sequences finds them (ambient scenes, talkTo). Sequences.personalityOf(npc).
//
//   Sequences.pick(personality, situation?, { mode, maxRoles }?)  -> sequence id | null
//       a random sequence for that personality (and situation tag, if given: 'order', 'regular', 'storm', 'valley',
//       'ferry', 'bus', 'magpie', 'ibis', 'origin', 'pub', 'maccas', 'office', 'smoko', 'sizzle', 'pickup' ...), skipping
//       ones on cooldown. personality may be null (any personality, situation only).
//   Sequences.start(id | { personality, section?, situation? }, opts) -> handle | null
//       opts.speakers  [npc, ...] in order of first appearance of each role in the sequence, or { Role: npc, ... }
//                      (roles are the bold names in the doc: 'Owner', 'Worker', 'Tradie A', 'Tourist', 'Bartender'...;
//                      unnamed lines are 'Speaker', or 'A' / 'B' for a pair). One speaker for a several-role sequence:
//                      they say every line. An npc is a crowd person ({ x, z, h: Human }) or anything with x/z.
//      opts.player   true: player-facing (the player is the listener; it plays while the player stays within
//                      opts.range (default 6 m); opts.step 'auto' (default, natural gaps) | 'press' (each line waits for
//                      Sequences.advance(), e.g. T-talk / E at a counter; 20 s idle ends it)).
//                      false/omitted: ambient NPC-to-NPC (overheard style, only while the player is within 25 m).
//      opts.voices   { Role: voice_id } overrides (default: the NPC's own voice if it has this personality, else the
//                    sequence's role_voices from the data: the voices the 2026 recordings are made in)
//      opts.onEnd    (result) => {}   result: { id, completed: bool, reason: 'done'|'walked_off'|'fight'|'weapon'|
//                                    'wanted'|'priority'|'speaker_gone'|'idle'|string, said: n }
//      opts.onLine   (lineObj, index) => {}   each line as it starts ({ role, text })
//      -> handle { id, abort(reason), advance(), get index, get done }
//   Sequences.abort(reason = 'priority', which = 'all'|'player'|'ambient')
//   Sequences.advance()                   the player pressed T/E: the player-facing sequence's next line now
//   Sequences.talkTo(npc, situation?)     T / E at someone with a personality: start one of their player-facing sequences
//                                         (or advance the one running with them) -> handle | null
//   Sequences.event(name, info)           'ibis_theft' {victim, x, z} | 'magpie_swoop' {target, x, z} | 'fight' | 'weapon'
//                                         | 'wanted' | 'priority': scene triggers and aborts from the game
//   Sequences.active                      the player-facing sequence handle (or null);  Sequences.ambient likewise
//   Sequences.holds(npc)                  true while that person is in a sequence (other chatter leaves them alone)
//   Sequences.bark(personality, kind?)    -> a random bark text ('barks' | 'arrival' | 'interrupt' | 'exit')
//   Sequences.say(npc, personality, kind) say one bark/arrival/interrupt line in the npc's voice -> text | null
//   Sequences.list({ personality, section, situation }) -> [sequence]   (data access, debug)
//   Sequences.update(dt)                  main.js, every simulation step (aborts, gaps, ambient scheduler)
//   Sequences.addSituation(name, finder, { weight = 1 }) register an ambient trigger: finder(ctx) -> { speakers:[npc..],
//                                         situation?, seq? } | null (ctx: hour, month, weekday, player, peds, near, ...)
//
// Personality ids (roster): kebab_owner_lebanese_1 kebab_worker_lebanese_2 rideshare_indian_1 rideshare_colombian_1
//   rideshare_filipino_1 tourist_chinese_1 tourist_japanese_1 tourist_korean_1 local_vietnamese_aus_1
//   local_chinese_aus_1 local_indian_aus_1 student_colombian_1 student_indian_1 student_chinese_1 student_nepali_1
//   student_brazilian_1 intl_colombian_1 intl_arab_1 tradie_smoko_1 bartender_queensland_1
//   bunnings_volunteer_1 ferry_commuter_1
//   (tourist_chinese_1 and student_chinese_1 are marked removed in the data: never picked, never played)
//   (+ pseudo-personalities for the unnamed NPC-to-NPC scenes: ambient_citycat, ambient_bus, ambient_storm,
//    ambient_magpie, ambient_ibis, ambient_origin, ambient_interstate, ambient_valley, ambient_maccas, ambient_office)
// =====================================================================================================
//
// How it plays: one line at a time through the agent link (src/agentlink.js sayLine: the speaker's voice, mouth and
// subtitle, on the speech scheduler src/speech.js) - the next line waits for the last one's voice to finish (line.live()
// false) plus a natural gap. Speakers stop and turn to whoever they're talking to (peds.talkHold, or their heading).
// Player-facing lines go at conversation priority, ambient ones at chatter priority, quietly (overheard). An abort
// mid-sequence plays the conditional line when there is one: the personality's INTERRUPT lines for a fight / weapon
// (the kebab owner: "Oi! Not in my shop!"), else a short exit ("Mate? ...Right.") when the player walks off.
// Ambient scenes: at most one at a time, one every SEQ.ambientEvery seconds at most, within SEQ.ambientRange of the
// player, never while the player is in a car / a conversation / something more important is being said; the same
// sequence doesn't come back for SEQ.cooldown seconds.
import { PRIO } from './speech.js';

export const SEQ = {
  gap: [0.35, 0.85],        // s between one line ending and the next starting
  firstGap: [0.2, 0.5],
  playerRange: 6,           // m: a player-facing sequence plays while you're this close (+ hysteresis)
  ambientRange: 25,         // m: an ambient scene only near the player
  ambientEvery: [55, 120],  // s between ambient scenes
  ambientFirst: [75, 110],   // (s: none in the first minute - an opening scene right by you felt staged, 2026-10-10)
  ambientRetry: 6,          // s: nobody / nothing fitting: look again
  cooldown: 900,            // s: the same sequence doesn't come back sooner
  personalityCooldown: 45,  // s: the same personality's next player-facing sequence (talking again restarts sooner)
  pressIdle: 20,            // s: a 'press' sequence waiting for the player ends
  lineMax: 14,              // s: a line that never reports its end is let go
  pairDist: 4,              // m: two people this close are a pair for an ambient scene
  busyMax: 8,               // s: an ambient scene waiting this long for something more important to finish gives up
};
const ROSTER_SITUATIONS = ['kebab', 'rideshare', 'tourist', 'local', 'student', 'smoko', 'sizzle', 'ferry', 'bus', 'storm', 'magpie', 'ibis', 'origin', 'pub', 'interstate', 'valley', 'maccas', 'office'];
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const estSecs = t => Math.min(6.5, Math.max(1.6, 1.2 + String(t).length * 0.062));

/** how a personality's one-liners / an exit are delivered (the same words tools/build_rerecord_2026.mjs records them with) */
export function barkEmotion(kind, text = '') {
  if (kind === 'interrupt') return ['furious', 1];
  if (kind === 'arrival') return ['cheerful', 0.8];
  if (kind === 'exit') return [/\?/.test(text) ? 'baffled' : 'deflated', 0.9];
  return [/!/.test(text) ? 'boisterous' : 'cheeky', 0.8];
}
/** a line's intensity in its sequence: shouted lines (! / ?! / CAPS) a notch up */
export const lineIntensity = (seq, text) => Math.min(1, +((seq.intensity ?? 0.7) + (/!|\?!|[A-Z]{4,}/.test(text) ? 0.15 : 0)).toFixed(2));
export function personalityOf(o) {
  return o?.personality || o?.persona || o?.npcIdentity?.personality || o?.h?.look?.personality || o?.look?.personality || null;
}
// emotions the voice service takes as they are (ai/schemas/responses.py EMOTIONS + VOICE_EMOTIONS, orchestrator DIRECTED_EMOTIONS)
const TTS_BASE = ['neutral', 'happy', 'sad', 'angry', 'afraid', 'excited', 'annoyed', 'sarcastic', 'pain', 'horror', 'pleading', 'mutter', 'taunt',
  'phone', 'grumble', 'warm', 'teasing', 'deadpan', 'stressed', 'curious', 'protective', 'tired', 'polite'];
const archOf = o => o?.h?.look?.archetype || o?.look?.archetype || '';
// role -> who should play it, when the speakers are handed over as a list
const ROLE_MATCH = [
  [/^Bartender$/, o => personalityOf(o) === 'bartender_queensland_1'], [/^Volunteer$/, o => personalityOf(o) === 'bunnings_volunteer_1'],
  [/^Owner$/, o => personalityOf(o) === 'kebab_owner_lebanese_1'], [/^Worker$/, o => personalityOf(o) === 'kebab_worker_lebanese_2'],
  [/^Commuter$/, o => personalityOf(o) === 'ferry_commuter_1' || (archOf(o) !== 'tourist' && !!archOf(o))],
  [/^Tourist$/, o => /^tourist_/.test(personalityOf(o) || '') || archOf(o) === 'tourist' || archOf(o) === 'backpacker'],
  [/^Tradie/, o => personalityOf(o) === 'tradie_smoko_1' || archOf(o) === 'tradie'],
  [/^Student$/, o => /^student_/.test(personalityOf(o) || '') || archOf(o) === 'student'],
  [/^Office/, o => archOf(o) === 'office'], [/^Older local$/, o => archOf(o) === 'retiree' || (o?.h?.look?.age || 0) >= 60],
  // (the newcomer pairs, src/characters2026.js intl_*: a man and a woman)
  [/^Man$/, o => (o?.h?.look || o?.look)?.female === false], [/^Woman$/, o => (o?.h?.look || o?.look)?.female === true],
];

export function createSequences(deps = {}) {
  let data = null, clock = 0;
  const D = deps;
  const rng = () => (D.rng || Math.random)();
  const rr = ([a, b]) => a + rng() * (b - a);
  const last = new Map();             // sequence id -> clock when it last started
  const lastPers = new Map();         // personality -> clock
  const situations = [];              // [{ name, finder, weight }]
  const log = [];
  let player = null, ambient = null, ambT = rr(SEQ.ambientFirst);
  const byId = new Map();
  const ttsEmotionOf = w => data?.tts_emotion?.[w] || (TTS_BASE.includes(w) ? w : 'neutral');
  const note = (...a) => { log.push([+clock.toFixed(1), ...a]); if (log.length > 60) log.shift(); };

  function setData(d) {
    data = d; byId.clear();
    for (const s of d?.sequences || []) byId.set(s.id, s);
  }
  function list({ personality = null, section = null, situation = null, mode = null, maxRoles = 99 } = {}) {
    return (data?.sequences || []).filter(s => !s.removed && (s.mode !== 'scripted' || mode === 'scripted') && (!personality || s.personality === personality) && (!section || s.section === section)
      && (!situation || s.situations.includes(situation)) && (!mode || s.mode === mode || s.mode === 'either') && s.roles.length <= maxRoles);
  }
  const cooling = s => last.has(s.id) && clock - last.get(s.id) < SEQ.cooldown;
  function pick(personality, situation = null, opts = {}) {
    let c = list({ personality, situation, ...opts });
    if (!c.length && situation && personality) c = list({ personality, ...opts });     // (their own, any situation)
    const fresh = c.filter(s => !cooling(s));
    const pool = fresh.length ? fresh : [];
    if (!pool.length) return null;
    return pool[Math.floor(rng() * pool.length)].id;
  }

  // ------------------------------------------------------------------ speakers
  const posOf = o => (o && Number.isFinite(o.x) ? { x: o.x, z: o.z, y: o.y } : null);
  const alive = o => !!o && !(o.down > 0) && !o.ctrl && !o.dead && o.state !== 'gone' && (!D.alive || D.alive(o));
  function hold(o, face) {
    if (!o || !face) return;
    if (D.hold) { D.hold(o, face); return; }
    if (D.peds?.talkHold?.(o, face)) { o.__seqHeld = true; return; }
    if (Number.isFinite(o.heading)) o.heading = Math.atan2(face.x - o.x, face.z - o.z);
  }
  function release(o) {
    if (!o) return;
    if (D.release) { D.release(o); return; }
    if (o.__seqHeld) { D.peds?.talkRelease?.(o); o.__seqHeld = false; }
  }
  function voiceFor(run, role, o) {
    if (run.opts.voices?.[role]) return run.opts.voices[role];
    const own = o && personalityOf(o) && D.voiceOf?.(o);
    if (own && (personalityOf(o) === run.seq.personality || run.seq.roles.length === 1)) return own;
    if (o?.voice && personalityOf(o)) return o.voice;
    return run.seq.role_voices?.[role] || (o && D.voiceOf?.(o)) || null;
  }
  function nameFor(run, role, o) {
    const n = o && D.nameOf?.(o);
    if (n) return n;
    if (role === 'Speaker' || role === 'A' || role === 'B') return data?.personalities?.[run.seq.personality]?.about?.split(',')[0] || 'Local';
    return role.replace(/ [A-C]$/, '');
  }

  // ------------------------------------------------------------------ running one
  function mapSpeakers(seq, sp) {
    const m = {};
    if (Array.isArray(sp)) {
      const list = sp.filter(Boolean);
      if (!list.length) return null;
      if (list.length === 1) { for (const r of seq.roles) m[r] = list[0]; return m; }
      // a role that is someone's job / kind goes to them (the bartender, the volunteer, a tourist); the rest in order
      const used = new Set();
      for (const r of seq.roles) {
        const want = ROLE_MATCH.find(([re]) => re.test(r));
        const o = want && list.find(x => !used.has(x) && want[1](x));
        if (o) { m[r] = o; used.add(o); }
      }
      const rest = list.filter(x => !used.has(x));
      let k = 0;
      for (const r of seq.roles) if (!m[r]) { m[r] = rest[k] || list.find(x => !Object.values(m).includes(x)) || list[k % list.length]; k++; }
    } else if (sp && typeof sp === 'object') {
      const vals = Object.values(sp).filter(Boolean);
      if (!vals.length) return null;
      seq.roles.forEach((r, i) => { m[r] = sp[r] || vals[i % vals.length]; });
    } else return null;
    return m;
  }
  function start(what, opts = {}) {
    if (!data) return null;
    let seq = null;
    if (typeof what === 'string') seq = byId.get(what) || null;
    else if (what) { const id = pick(what.personality || null, what.situation || null, { section: what.section || null, mode: opts.player ? 'player' : null }); seq = id && byId.get(id); }
    if (!seq || seq.removed) return null;                       // (removed: a personality taken out of the game, tools/build_sequences.mjs)
    const speakers = mapSpeakers(seq, opts.speakers);
    if (!speakers) return null;
    const isPlayer = !!opts.player;
    if (isPlayer && player) finish(player, 'priority', false);
    if (!isPlayer && ambient) finish(ambient, 'priority', false);
    const run = {
      id: seq.id, seq, opts, speakers, player: isPlayer, index: 0, said: 0, done: false, line: null, lineT: 0,
      wait: rr(SEQ.firstGap), step: opts.step || 'auto', idle: 0, range: opts.range || (isPlayer ? SEQ.playerRange : SEQ.ambientRange),
      at: posOf(Object.values(speakers)[0]), tail: null,
    };
    run.handle = {
      id: seq.id, get index() { return run.index; }, get done() { return run.done; }, get sequence() { return seq; },
      abort: (reason = 'aborted') => abortRun(run, reason), advance: () => advanceRun(run),
    };
    last.set(seq.id, clock); if (seq.personality) lastPers.set(seq.personality, clock);
    if (isPlayer) player = run; else ambient = run;
    for (const o of new Set(Object.values(speakers))) o.__seq = run;
    note('start', seq.id, isPlayer ? 'player' : 'ambient');
    face(run, 0);
    return run.handle;
  }
  function listenerOf(run, i) {
    const ln = run.seq.lines[i], me = run.speakers[ln?.role];
    if (run.player) return D.player;
    for (let k = i + 1; k < run.seq.lines.length; k++) { const o = run.speakers[run.seq.lines[k].role]; if (o && o !== me) return o; }
    for (let k = i - 1; k >= 0; k--) { const o = run.speakers[run.seq.lines[k].role]; if (o && o !== me) return o; }
    return Object.values(run.speakers).find(o => o !== me) || D.player;
  }
  function face(run, i) {   // everyone in it turns to whoever they're talking to / listening to
    const ln = run.seq.lines[i]; if (!ln) return;
    const me = run.speakers[ln.role], to = listenerOf(run, i);
    for (const o of new Set(Object.values(run.speakers))) hold(o, o === me ? to : (run.player ? D.player : me || to));
  }
  function sayOne(run, o, role, text, { prio, emotion, intensity, delivery = null } = {}) {
    const voice = voiceFor(run, role, o);
    const name = nameFor(run, role, o);
    const p = prio ?? (run.player ? PRIO.convo : PRIO.chatter);
    let line = null;
    if (D.link?.sayLine) {
      // the voice service takes a base emotion + the line's delivery note (the expressive word): the same pair the
      // 2026 recordings are made with (data/rerecord_2026.json play_as), so they come straight from the cache
      const word = emotion || run.seq.emotion || 'neutral';
      line = D.link.sayLine({
        name, text, follow: () => posOf(o), speaker: o.h, key: 'seq:' + (o.npcIdentity?.id ?? o.id ?? role + ':' + run.id), prio: p, shout: false,
        r: { voice_id: voice, emotion: ttsEmotionOf(word), intensity: intensity ?? run.seq.intensity ?? 0.7, delivery: delivery ?? (word === ttsEmotionOf(word) ? '' : word) },
      }) || null;
    } else if (D.subtitle) D.subtitle(`${name}: "${text}"`, estSecs(text));
    return { line, voice, name };
  }
  function playLine(run) {
    const i = run.index, ln = run.seq.lines[i];
    face(run, i);
    const who = ln.role === 'Everyone' ? [...new Set(Object.values(run.speakers))] : [run.speakers[ln.role]];
    let main = null;
    who.forEach((o, k) => {
      if (!o) return;
      // a line with its own voice direction (helper B's characters2026.js, compiled in): that, else the sequence's
      const r = sayOne(run, o, ln.role === 'Everyone' ? (Object.keys(run.speakers).find(x => run.speakers[x] === o) || 'Everyone') : ln.role, ln.text,
        ln.emotion ? { emotion: ln.emotion, delivery: ln.delivery || '', intensity: Math.max(ln.intensity ?? 0, lineIntensity(run.seq, ln.text)) }
          : { intensity: lineIntensity(run.seq, ln.text) });
      if (k === 0) main = r.line;
    });
    run.line = main; run.lineT = 0; run.lineEst = estSecs(ln.text);
    run.said++; run.index++;
    note('line', run.id, i, ln.text);
    try { run.opts.onLine?.(ln, i); } catch (err) { console.warn('sequence onLine', err); }
  }
  const lineBusy = run => {
    if (run.line && typeof run.line.live === 'function') return run.line.live() && run.lineT < SEQ.lineMax;
    return run.lineT < (run.lineEst ?? 0);           // (no handle: the line's own length, roughly; nothing said yet: free)
  };
  function advanceRun(run) {
    if (run.done) return false;
    if (run.step === 'press') { run.pressed = true; run.idle = 0; }
    if (!lineBusy(run)) run.wait = Math.min(run.wait, 0.05);
    return true;
  }
  // the conditional line on the way out: an interrupt (fight / weapon at their place) or a short exit (walked off)
  function tailFor(run, reason) {
    if (!run.player || run.said === 0) return null;
    const P = data?.personalities?.[run.seq.personality];
    if ((reason === 'fight' || reason === 'weapon') && P?.interrupt?.length) { const [emotion, intensity] = barkEmotion('interrupt'); return { lines: P.interrupt.slice(), emotion, intensity }; }
    if (reason === 'walked_off' && data?.exits?.length) {
      const t = data.exits[Math.floor(rng() * data.exits.length)], [emotion, intensity] = barkEmotion('exit', t);
      return { lines: [t], emotion, intensity };
    }
    return null;
  }
  function abortRun(run, reason = 'aborted') {
    if (run.done) return;
    const tail = tailFor(run, reason);
    const ln = run.seq.lines[Math.max(0, run.index - 1)], o = run.speakers[ln?.role] || Object.values(run.speakers)[0];
    if (run.line?.stop && reason !== 'walked_off') run.line.stop();      // (walked off: they finish the sentence, then the exit)
    if (tail && o && alive(o)) {
      const role = ln?.role || 'Speaker';
      tail.lines.forEach((t, k) => { const go = () => sayOne(run, o, role, t, { prio: PRIO.urgent, emotion: tail.emotion, intensity: tail.intensity }); if (k === 0) go(); else if (D.speech?.after) D.speech.after(k * 1.6, go); });
      note('tail', run.id, reason, tail.lines[0]);
    }
    finish(run, reason, false);
  }
  function finish(run, reason, completed) {
    if (run.done) return;
    run.done = true;
    for (const o of new Set(Object.values(run.speakers))) { if (o.__seq === run) o.__seq = null; release(o); }
    if (player === run) player = null;
    if (ambient === run) { ambient = null; ambT = rr(SEQ.ambientEvery); }
    note('end', run.id, reason, run.said);
    try { run.opts.onEnd?.({ id: run.id, completed, reason, said: run.said }); } catch (err) { console.warn('sequence onEnd', err); }
  }
  // why a running sequence must stop now (null: carry on)
  function abortWhy(run) {
    const P = D.player;
    for (const o of new Set(Object.values(run.speakers))) if (!alive(o)) return 'speaker_gone';
    if (D.fighting?.()) return 'fight';
    if (D.armed?.()) return 'weapon';
    if ((D.wanted?.() || 0) > 0) return 'wanted';
    if (P) {
      const near = Math.min(...Object.values(run.speakers).map(o => dist(o, P)));
      if (near > run.range + (run.player ? 2.5 : 5)) return run.player ? (P.driving ? 'drove_off' : 'walked_off') : 'walked_off';
      if (!run.player && (P.driving || P.riding) && near > 10) return 'drove_off';
    }
    if (!run.player) {
      if (D.priority?.()) return 'priority';
      if (D.inConversation?.()) return 'priority';
      // something more important being said: a conversation with you ends it at once; anything else above chatter (a
      // shout, a crackhead, mission speech) is waited out between lines, and ends it if it goes on and on
      let busy = false;
      for (const l of D.speech?.lines?.values?.() || []) {
        if (String(l.key).startsWith('seq:') || !l.live?.()) continue;
        if (l.prio >= PRIO.convo) return 'priority';
        if (l.prio > PRIO.chatter) busy = true;
      }
      run.busyT = busy ? (run.busyT || 0) + (run.lastDt || 0) : 0;
      if (run.busyT > SEQ.busyMax) return 'priority';
    }
    return null;
  }
  function stepRun(run, dt) {
    if (run.done) return;
    run.lastDt = dt;
    const why = abortWhy(run);
    if (why) { abortRun(run, why); return; }
    run.lineT += dt;
    if (lineBusy(run)) return;
    if (run.index >= run.seq.lines.length) { finish(run, 'done', true); return; }
    if (run.step === 'press' && run.index > 0 && !run.pressed) {
      run.idle += dt;
      if (run.idle > SEQ.pressIdle) abortRun(run, 'idle');
      return;
    }
    if (run.waitSet !== run.index) { run.waitSet = run.index; if (run.index > 0) run.wait = rr(SEQ.gap); }
    run.wait -= dt;
    if (run.wait > 0) return;
    // ambient: wait for a gap in anything more important (its own lines don't count)
    if (!run.player && D.speech?.busy) {
      for (const l of D.speech.lines?.values?.() || []) if (l.prio > PRIO.chatter && !String(l.key).startsWith('seq:')) { run.wait = 0.25; return; }
    }
    run.pressed = false;
    playLine(run);
  }

  // ------------------------------------------------------------------ ambient scheduler
  const ctx = {
    get hour() { return D.hour?.() ?? 12; }, get month() { return D.month?.() ?? (new Date().getMonth() + 1); },
    get weekday() { return D.weekday?.() ?? new Date().getDay(); }, get night() { return D.night?.() ?? 0; },
    get player() { return D.player; }, get peds() { return D.peds?.list || []; },
    spots: kind => (D.spots?.[kind] || spots[kind] || []),
    near(kind, x, z, r) { return ctx.spots(kind).some(s => Math.abs(s.x - x) < r && Math.abs(s.z - z) < r && Math.hypot(s.x - x, s.z - z) < r); },
    storm: () => D.storm?.() || null, nests: () => D.nests?.() || [], magpieSeason: () => (D.magpieSeason ? D.magpieSeason() : [8, 9, 10].includes(ctx.month)),
    personalityOf, pairs, free,
  };
  const spots = {};
  function free(o) {
    return !!o && alive(o) && !o.__seq && o.mode !== 'hold' && !o.explicit && !(o.scared > 0) && !(D.held?.(o)) && (o.h ? o.h.root?.visible !== false : true);
  }
  /** pairs (or groups) of free people close together, within the ambient range of the player */
  function pairs({ max = 3, filter = null, near = SEQ.ambientRange, minFromPlayer = 2.5 } = {}) {
    const P = D.player; if (!P) return [];
    const cands = ctx.peds.filter(o => free(o) && dist(o, P) <= near && dist(o, P) >= minFromPlayer && (!filter || filter(o)));
    const out = [];
    for (let i = 0; i < cands.length; i++) {
      const g = [cands[i]];
      for (let j = 0; j < cands.length && g.length < max; j++) if (j !== i && dist(cands[i], cands[j]) < SEQ.pairDist) g.push(cands[j]);
      if (g.length >= 2) out.push(g);
    }
    return out;
  }
  function addSituation(name, finder, { weight = 1 } = {}) {
    const i = situations.findIndex(s => s.name === name);
    if (i >= 0) situations.splice(i, 1);
    situations.push({ name, finder, weight });
  }
  /** start an ambient scene now if one fits (force: ignore the timer) -> handle | null */
  function tryAmbient(force = false) {
    if (ambient || !data || !D.player) return null;
    if (!force && (D.quiet?.() || D.player.driving || D.player.riding)) return null;
    const found = [];
    for (const s of situations) {
      let r = null;
      try { r = s.finder(ctx); } catch (err) { console.warn('sequence situation', s.name, err); }
      if (r && r.speakers?.length >= 1) found.push({ ...r, situation: r.situation || s.name, weight: r.weight ?? s.weight });
    }
    found.sort(() => rng() - 0.5);
    let tot = found.reduce((a, f) => a + f.weight, 0), x = rng() * tot;
    const order = [];
    for (const f of found) { x -= f.weight; if (x <= 0 && !order.length) order.push(f); }
    for (const f of found) if (!order.includes(f)) order.push(f);
    for (const f of order) {
      const id = f.seq && !cooling(byId.get(f.seq) || { id: '' }) ? f.seq : pick(f.personality || null, f.situation, { mode: 'npc', maxRoles: Math.max(2, f.speakers.length) });
      const seq = id && byId.get(id);
      if (!seq) continue;
      if (seq.roles.length > f.speakers.length) continue;
      const h = start(id, { speakers: f.speakers, player: false, onEnd: f.onEnd });
      if (h) { note('ambient', f.situation, id); return h; }
    }
    return null;
  }
  // the built-in situations (helper B's characters are found through their personality; the rest are anyone)
  const arch = o => o?.h?.look?.archetype || o?.look?.archetype || '';
  const isPers = id => o => personalityOf(o) === id;
  function personalityGroup(id, partnerFilter = null) {   // someone of that personality + whoever's beside them
    const P = D.player; if (!P) return null;
    const me = ctx.peds.find(o => personalityOf(o) === id && free(o) && dist(o, P) <= SEQ.ambientRange);
    if (!me) return null;
    const others = ctx.peds.filter(o => o !== me && free(o) && dist(o, me) < SEQ.pairDist + 2 && (!partnerFilter || partnerFilter(o)));
    return others.length ? [me, ...others.slice(0, 2)] : null;
  }
  function installDefaults() {
    const H = () => ctx.hour, between = (a, b) => (a <= b ? H() >= a && H() < b : H() >= a || H() < b);
    const g = (filter, near) => { const ps = pairs({ filter }); const f = near ? ps.filter(p => near(p[0])) : ps; return f.length ? f[Math.floor(rng() * f.length)] : null; };
    addSituation('kebab', () => {   // owner + worker behind the counter (helper B's characters)
      const P = D.player; const ow = ctx.peds.find(o => personalityOf(o) === 'kebab_owner_lebanese_1' && free(o) && dist(o, P) < SEQ.ambientRange);
      const wk = ow && ctx.peds.find(o => personalityOf(o) === 'kebab_worker_lebanese_2' && free(o) && dist(o, ow) < 8);
      return ow && wk ? { speakers: [wk, ow], seq: 'kebab_owner_worker_rush_01' } : null;
    }, { weight: 2 });
    addSituation('sizzle', () => { const s = personalityGroup('bunnings_volunteer_1'); return s ? { speakers: s.length >= 3 ? [s[1], s[2], s[0]] : [s[0], s[1]], seq: s.length >= 3 && rng() < 0.5 ? 'bunnings_one_thing_01' : 'bunnings_snag_01' } : null; }, { weight: 2 });
    addSituation('pub', () => { if (!between(16, 2)) return null; const s = personalityGroup('bartender_queensland_1'); return s ? { speakers: s, personality: 'bartender_queensland_1', situation: ctx.month >= 6 && ctx.month <= 7 && ctx.weekday === 3 && rng() < 0.5 ? 'origin' : 'pub' } : null; }, { weight: 2 });
    addSituation('ferry', () => { const p = g(null, o => ctx.near('ferry', o.x, o.z, 30) || o.onFerry); return p ? { speakers: orderBy(p, o => arch(o) === 'tourist' ? 1 : 0) } : null; }, { weight: 2 });
    addSituation('bus', () => { const p = g(null, o => ctx.near('busstop', o.x, o.z, 8)); return p ? { speakers: p } : null; }, { weight: 1.5 });
    addSituation('smoko', () => {
      if (!(between(9, 10.5) || between(12, 13) || between(15, 15.5))) return null;
      const p = g(o => arch(o) === 'tradie' || personalityOf(o) === 'tradie_smoko_1');
      return p ? { speakers: p, situation: ctx.storm() === 'before' && rng() < 0.6 ? 'storm' : 'smoko', personality: 'tradie_smoko_1' } : null;
    }, { weight: 1.5 });
    addSituation('office', () => { if (!between(11.75, 14) || ctx.weekday === 0 || ctx.weekday === 6) return null; const p = g(o => arch(o) === 'office'); return p ? { speakers: p } : null; }, { weight: 1.2 });
    addSituation('storm', () => { const s = ctx.storm(); if (!s) return null; const p = g(null); return p ? { speakers: p, situation: s === 'after' ? 'storm_after' : 'storm_before', personality: 'ambient_storm' } : null; }, { weight: 2 });
    addSituation('magpie', () => {
      if (!ctx.magpieSeason() || !between(6.5, 18.5)) return null;
      const nests = ctx.nests(); if (!nests.length) return null;
      const p = g(null, o => nests.some(n => Math.hypot(n.x - o.x, n.z - o.z) < 40));
      return p ? { speakers: orderBy(p, o => arch(o) === 'tourist' ? 1 : 0), seq: 'magpie_warning_01' } : null;
    }, { weight: 1.5 });
    addSituation('origin', () => {   // Origin night: a Wednesday evening in June-July, near a pub
      if (!(ctx.month >= 6 && ctx.month <= 7 && ctx.weekday === 3 && between(18, 1))) return null;
      const p = g(null, o => ctx.near('pub', o.x, o.z, 25)); return p ? { speakers: p, personality: 'ambient_origin', seq: between(22, 1) ? 'origin_after_01' : 'origin_pub_01' } : null;
    }, { weight: 3 });
    addSituation('valley', () => { if (!between(22, 3)) return null; const p = g(null, o => ctx.near('pub', o.x, o.z, 30)); return p ? { speakers: p, personality: 'ambient_valley' } : null; }, { weight: 1.5 });
    addSituation('maccas', () => { if (!between(23, 4)) return null; const p = g(null, o => ctx.near('maccas', o.x, o.z, 22)); return p ? { speakers: p, personality: 'ambient_maccas' } : null; }, { weight: 2 });
    addSituation('interstate', () => {
      if (!between(10, 20)) return null;
      const p = g(null, o => ctx.near('takeaway', o.x, o.z, 15) || ctx.near('beach', o.x, o.z, 40));
      return p && rng() < 0.5 ? { speakers: p, personality: 'ambient_interstate', seq: ctx.near('beach', p[0].x, p[0].z, 40) ? 'togs_argument_01' : 'scallop_argument_01' } : null;
    }, { weight: 0.6 });
    addSituation('tourist', () => {   // a tourist pair (B's tourists by personality, else the crowd's tourists), by day
      if (!between(8, 19)) return null;
      const P = D.player, t = ctx.peds.find(o => /^tourist_/.test(personalityOf(o) || '') && free(o) && dist(o, P) <= SEQ.ambientRange);
      const p = t ? personalityGroup(personalityOf(t)) : g(o => arch(o) === 'tourist');
      if (!p) return null;
      const pers = (t && personalityOf(t)) || 'tourist_japanese_1';   // (tourist_chinese_1: removed from the game 2026-10-07, no Chinese voice)
      return { speakers: p, personality: pers, situation: 'tourist' };
    }, { weight: 0.8 });
    addSituation('student', () => {
      const P = D.player, t = ctx.peds.find(o => /^student_/.test(personalityOf(o) || '') && free(o) && dist(o, P) <= SEQ.ambientRange);
      const p = t ? personalityGroup(personalityOf(t)) : g(o => arch(o) === 'student');
      if (!p) return null;
      const all = ['student_colombian_1', 'student_indian_1', 'student_nepali_1', 'student_brazilian_1', 'local_indian_aus_1'];   // (student_chinese_1: removed 2026-10-07)
      return { speakers: p, personality: (t && personalityOf(t)) || all[Math.floor(rng() * all.length)], situation: null };
    }, { weight: 0.8 });
  }
  const orderBy = (arr, k) => arr.slice().sort((a, b) => k(a) - k(b));

  // ------------------------------------------------------------------ events from the game
  function event(name, info = {}) {
    if (name === 'fight' || name === 'weapon' || name === 'wanted' || name === 'priority') {
      if (player) abortRun(player, name);
      if (ambient) abortRun(ambient, name);
      return true;
    }
    if (name === 'ibis_theft' || name === 'magpie_swoop') {
      const v = info.victim || info.target, P = D.player;
      if (ambient && ambient.id === 'bin_chicken_tourist_01' && Object.values(ambient.speakers).includes(v)) return true;   // ("HEY!" is in it)
      if (!v || !P || ambient || dist(v, P) > SEQ.ambientRange || D.player.driving) return false;
      const mate = ctx.peds.filter(o => o !== v && free(o) && dist(o, v) < 12).sort((a, b) => dist(a, v) - dist(b, v))[0];
      if (!mate) return false;
      const id = name === 'ibis_theft' ? 'bin_chicken_theft_01' : 'magpie_after_01';
      if (cooling(byId.get(id) || { id: '' })) return false;
      // bin chicken theft: the victim is the "Young local"; a swoop: the swooped one is the "Tourist"
      return !!start(id, { speakers: name === 'ibis_theft' ? { 'Young local': v, Friend: mate } : { Tourist: v, Local: mate }, player: false });
    }
    if (name === 'ibis_eyeing') {
      const v = info.victim, P = D.player;
      if (!v || !P || ambient || dist(v, P) > SEQ.ambientRange) return false;
      const mate = ctx.peds.filter(o => o !== v && free(o) && dist(o, v) < 10)[0];
      return !!(mate && !cooling(byId.get('bin_chicken_tourist_01') || { id: '' }) && start('bin_chicken_tourist_01', { speakers: { Tourist: v, Local: mate } }));
    }
    return false;
  }
  function talkTo(o, situation = null) {
    const pers = personalityOf(o);
    if (!pers || !data) return null;
    if (player && Object.values(player.speakers).includes(o)) { advanceRun(player); return player.handle; }
    const id = pick(pers, situation, { mode: 'player' });
    return id ? start(id, { speakers: [o], player: true, step: 'auto' }) : null;
  }
  function bark(pers, kind = 'barks') {
    const L = kind === 'exit' ? data?.exits : data?.personalities?.[pers]?.[kind];
    return L?.length ? L[Math.floor(rng() * L.length)] : null;
  }
  function say(o, pers, kind = 'barks') {
    const text = bark(pers, kind);
    if (!text || !o) return null;
    const [emotion, intensity] = barkEmotion(kind, text), P = data?.personalities?.[pers];
    const fake = { id: 'bark', seq: { personality: pers, roles: ['Speaker'], role_voices: { Speaker: P?.voices?.[0] || null }, emotion, intensity }, opts: {}, player: true };
    sayOne(fake, o, 'Speaker', text, { prio: kind === 'interrupt' ? PRIO.urgent : PRIO.chatter, emotion, intensity });
    return text;
  }

  // ------------------------------------------------------------------ the tick
  function update(dt) {
    clock += dt;
    if (player) stepRun(player, dt);
    if (ambient) stepRun(ambient, dt);
    if (!ambient && data && situations.length) {
      ambT -= dt;
      if (ambT <= 0) ambT = tryAmbient() ? 0 : SEQ.ambientRetry;
    }
  }
  function abort(reason = 'priority', which = 'all') {
    if (player && which !== 'ambient') abortRun(player, reason);
    if (ambient && which !== 'player') abortRun(ambient, reason);
  }

  return {
    setData, get data() { return data; }, list, pick, start, abort, update, event, talkTo, bark, say, addSituation, installDefaults, tryAmbient,
    advance: () => (player ? advanceRun(player) : false), personalityOf, pairs,
    holds: o => !!o?.__seq && !o.__seq.done,
    setSpots(k, list) { spots[k] = list; },
    get spots() { return spots; },
    get active() { return player ? player.handle : null; }, get ambient() { return ambient ? ambient.handle : null; },
    get clock() { return clock; }, log, deps: D, ctx,
    stats: () => ({ player: player?.id || null, ambient: ambient?.id || null, nextAmbient: +ambT.toFixed(1), situations: situations.map(s => s.name), cooling: [...last.keys()].filter(id => clock - last.get(id) < SEQ.cooldown) }),
  };
}

// ------------------------------------------------------------------ the game's one (main.js wires it)
const engine = createSequences({});
export const Sequences = {
  engine, ready: false,
  async load(url = 'data/sequences.json', shopsUrl = 'data/shops.json') {
    try {
      const [d, s] = await Promise.all([url, shopsUrl].map(u => fetch(u, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null)));
      if (d) { engine.setData(d); this.ready = true; }
      for (const [k, v] of Object.entries(shopSpots(s))) engine.setSpots(k, v);
    } catch (err) { console.warn('sequences: load failed', err); }
    return this.ready;
  },
  /** main.js: the game's pieces (see the API block at the top) */
  init(deps = {}) {
    Object.assign(engine.deps, deps);
    if (!engine.stats().situations.length && deps.defaults !== false) engine.installDefaults();
    return this;
  },
  pick: (...a) => engine.pick(...a), start: (...a) => engine.start(...a), abort: (...a) => engine.abort(...a),
  advance: () => engine.advance(), talkTo: (...a) => engine.talkTo(...a), event: (...a) => engine.event(...a),
  bark: (...a) => engine.bark(...a), say: (...a) => engine.say(...a), list: (...a) => engine.list(...a),
  update: dt => engine.update(dt), addSituation: (...a) => engine.addSituation(...a), holds: o => engine.holds(o),
  personalityOf, now: (force = true) => engine.tryAmbient(force),
  get active() { return engine.active; }, get ambient() { return engine.ambient; },
  stats: () => engine.stats(), get log() { return engine.log; },
};

/** data/shops.json pois -> the ambient spots: kebab, pub (pubs + bars), maccas, takeaway (fast food), by kind */
export function shopSpots(shops) {
  const out = { kebab: [], pub: [], maccas: [], takeaway: [], supermarket: [] };
  for (const p of shops?.pois || []) {
    if (!Number.isFinite(p.x)) continue;
    const s = { x: p.x, z: p.z, name: p.name || '' };
    if (p.kind === 'kebab') out.kebab.push(s);
    if (p.kind === 'pub' || p.kind === 'bar') out.pub.push(s);
    if (p.kind === 'fastfood') { out.takeaway.push(s); if (/mcdonald/i.test(p.brand || p.name || '')) out.maccas.push(s); }
    if (p.kind === 'supermarket') out.supermarket.push(s);
  }
  return out;
}
export { ROSTER_SITUATIONS };
