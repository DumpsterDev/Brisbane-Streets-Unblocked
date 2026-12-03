// Talking to people (T) and how the street notices you. src/cityai.js runs the conversation itself (the agent service,
// what's still current, their brain's actions); this file is what a conversation LOOKS like and how it's paced, plus
// the small reactions to the player on foot that need no service at all.
//
// A CONVERSATION, step by step (src/cityai.js talk / update; the body work is src/osm/peds.js talkHold):
//   1 STOP      the moment you press T at someone they come to a stop in a step (their last stride eases off inside
//               TALK.stop s, the legs blend into the idle, no sliding), turn to face you at a person's pace - head first
//               (h.lookYaw), the body after - and keep facing you if you move round them. Walkers going past step round
//               them as round anyone standing. Their route and their goal are kept, not reset.
//   2 THINK     you say something: a nod (they heard you), a glance away while they think, a "Hmm..." over their head.
//               No answer by TALK.slow s (the service slow), or by TALK.offline s (no service): their own line for it
//               (src/streetlines.js player_talks_to_them), in their own voice.
//   3 ANSWER    the whole answer is said: voice and caption to the end. Nothing they do waits on a guess of how long it
//               is: the line's own life (src/speech.js line.live) says when it's over. Your next line while they're still
//               talking is sent at once, and its answer waits for this one to finish.
//   4 AFTER     their brain's action (walk off, storm off, ring the police: once they've said it; run, shove, fight: at
//               once) or else afterAnswer(): stay and wait for your next line a while (as long as their persona and the
//               talk say: a busy office worker less than a retiree or a tourist) or a goodbye (a line and a wave) and back
//               on their way, blending back into the walk from where they stand, the route they were on picked up again.
//               You walking off ends it: they watch you go, then go on themselves.
// THE STREET NOTICING YOU (createAttention, every frame from src/cityai.js): people glance at you when you walk up to
// them, stand staring at them, run at them or make a racket nearby (loud()); a runner or a rider who flashes past
// close gets a flinch and, now and then, a near-miss line (StreetLines near_miss). Contact is not handled here: a
// knock-down is main.js / src/streetlines.js crash, a shoulder in passing StreetLines.bump.
import { PRIO } from './speech.js';
import { StreetLines } from './streetlines.js';

export const TALK = {
  stop: 0.4,          // s: from walking pace to standing still (src/osm/peds.js talkHold)
  far: 7,             // m: walk further off than this and the chat is over (talking out loud: src/cityai.js MIC.keep)
  listen: 30,         // s: they wait this long for you to type something
  think: 0.55,        // s after you said it: the "thinking" beat
  slow: 8,            // s without an answer (the service slow): their own line instead
  offline: 1.1,       // s: the service is down: the thinking beat, then their own line
  answerCap: 26,      // s: an answer "still playing" after this is over, whatever the line says (a stuck stream)
  leaveBeat: 0.35,    // s between the end of what they said and turning to go
  byeCap: 2.4,        // s they stand for their own goodbye before they're on their way (the line carries on as they go)
  watch: 1.2,         // s they watch you go when you walk off mid-chat
};
// how long they're happy to wait for your next line after an answer when their brain didn't say (s), and after how
// many exchanges they start wanting to get on, by persona (src/streetlines.js personaOf)
export const STAY = {
  office: [4, 2], tradie: [6, 3], young: [8, 4], bloke: [9, 4], sheila: [9, 4], older_man: [16, 7], older_woman: [18, 7],
  tourist: [16, 7], busker: [10, 4], crackhead: [12, 6], eshay: [6, 3], kid: [5, 2],
};
const HOSTILE = new Set(['angry', 'annoyed', 'afraid', 'disgusted', 'contempt']);
const LATER = new Set(['walk_away', 'storm_off', 'call_police']);   // their brain's actions done once they've said it

/** what an action from their brain means for the answer: 'later' (said first, then done), 'now' (done as it's said:
 *  run, shove, fight), 'none' */
export function actionTiming(action) {
  if (!action || action === 'none') return 'none';
  return LATER.has(action) ? 'later' : 'now';
}

/** after an answer (no action from their brain): stay for your next line, and for how long, or say goodbye and go.
 *  persona, stay_s (their brain's interest, s), exchanges (how many lines you've said to them), busy (on their way
 *  somewhere: a route, an errand), emotion, saidBye (the answer already says goodbye) -> { stay, secs } */
export function afterAnswer({ persona = 'bloke', stay_s, exchanges = 1, busy = false, emotion = 'neutral', saidBye = false } = {}) {
  if (saidBye) return { stay: false, secs: 0 };
  const [base, patience] = STAY[persona] || STAY.bloke;
  let secs = Number.isFinite(stay_s) && stay_s > 0 ? stay_s : base;
  if (busy) secs *= 0.7;
  if (exchanges > patience) secs *= Math.max(0.3, 1 - (exchanges - patience) * 0.25);
  if (HOSTILE.has(emotion)) secs = Math.min(secs, 3);
  if (secs < 1.5) return { stay: false, secs: 0 };
  return { stay: true, secs };
}

// the "thinking" beat over their head while the answer comes
const HMM = {
  any: ['Hmm…', 'Um…', 'Mm…', 'Uh…', 'Hmm, let me think…'],
  bloke: ['Ahh…', 'Hmm…', 'Yeah, um…'], sheila: ['Hmm…', 'Oh, um…', 'Let me think…'], tradie: ['Ahh…', 'Yeah, nah, hang on…'],
  office: ['Mm…', 'Right…', 'Um…'], older_man: ['Well now…', 'Hmm, let me see…'], older_woman: ['Oh, let me think…', 'Well…'],
  tourist: ['Oh! Um…', 'Hmm…'], young: ['Uhh…', 'Hmm…'], crackhead: ['Uhh… bro…', 'Wait wait wait…'], eshay: ['Ehh…', 'Yeah, what…'],
  kid: ['Um…'], busker: ['Hmm…'],
};
export function thinkingText(persona, rnd = Math.random) {
  const a = HMM[persona] || HMM.any;
  return a[Math.floor(rnd() * a.length)];
}

// ------------------------------------------------------------------ the street noticing you
const NOTICE = {
  r: 5.5,           // m: someone walking up to them / staring at them
  run: 10,          // m: running (or riding) at them
  fov: 0.2,         // cos: in front of them (about 78 degrees either side)
  stare: 0.93,      // cos: you facing straight at them
  secs: [0.9, 1.6], // s of a glance
  cool: [5, 9],     // s before the same person glances at you again
  every: 0.1,       // s between looks round
};
// a runner / rider flashing past: closest within miss m (no contact: main.js handles a hit), at speed m/s or more
const PASS = { miss: 1.35, touch: 0.62, speedFoot: 4.5, speedRide: 3, gap: 4, per: 25, chance: 0.6, track: 3.5 };
const ODD_FOR_A_RUNNER = /\bthat thing\b|\bbell\b/i;    // (near_miss lines written for a bike or a scooter)

/** createAttention({ player, peds, locals, link, speech, nearby(x, z, r) -> [{o, kind, d}], talking(o) }) ->
 *  { update(dt), loud(x, z, r), stats } */
export function createAttention(ctx) {
  const { player } = ctx;
  const rnd = ctx.rnd || Math.random;
  const SP = () => ctx.speech || ctx.link?.speech;
  let t = 0, scanT = 0, lastLine = -99;
  const stats = { glances: 0, flinches: 0, lines: 0 };
  const passes = new Map();                 // ped -> { minD, v, x, z }
  const looking = new Map();                // a local (bench / busker) -> until (their head has no glance of its own)
  const lastLineBy = new WeakMap();
  const range = (a, k = 1) => a[0] + rnd() * (a[1] - a[0]) * k;
  const onFoot = () => !player.driving && !(player.down > 0) && !(player.hp <= 0);

  function glance(o, kind, at, secs) {
    if ((kind !== 'ped' && kind !== 'loc') || o.talk || o.down > 0 || (o.noticeCd || 0) > t) return false;
    if (kind === 'ped' && o.mode !== 'sit') {   // (src/osm/peds.js _glance turns their head while it lasts)
      o.noticeT = secs; o.noticeAt = at; o.noticeCd = t + secs + range(NOTICE.cool);
    } else {                                    // sitting, busking: their head, from here
      if (!o.h || looking.has(o)) return false;
      looking.set(o, { until: t + secs, at }); o.noticeCd = t + secs + range(NOTICE.cool);
    }
    stats.glances++;
    return true;
  }
  /** something loud at (x, z): everyone on their feet within r who's facing roughly that way looks over */
  function loud(x, z, r = 14) {
    for (const c of ctx.nearby?.(x, z, r) || []) {
      if (c.kind !== 'ped' && c.kind !== 'loc') continue;
      glance(c.o, c.kind, { x, z }, range(NOTICE.secs, 1) + 0.4);
    }
  }
  function inFront(o, x, z, d) {
    const h = o.heading ?? o.h?.root?.rotation?.y ?? 0;
    return ((x - o.x) * Math.sin(h) + (z - o.z) * Math.cos(h)) / Math.max(0.01, d) > NOTICE.fov;
  }
  function scan() {
    if (!onFoot()) return;
    const v = player.speed || 0, fx = Math.sin(player.heading || 0), fz = Math.cos(player.heading || 0);
    const fast = player.riding ? v > PASS.speedRide : v > PASS.speedFoot;
    for (const c of ctx.nearby?.(player.x, player.z, fast ? NOTICE.run : NOTICE.r) || []) {
      if ((c.kind !== 'ped' && c.kind !== 'loc') || ctx.talking?.(c.o)) continue;
      const o = c.o, d = Math.max(0.01, c.d);
      if (!inFront(o, player.x, player.z, d)) continue;
      const tx = (o.x - player.x) / d, tz = (o.z - player.z) / d;
      const closing = (player.vx || 0) * tx + (player.vz || 0) * tz;          // m/s toward them
      const staring = fx * tx + fz * tz > NOTICE.stare && v < 0.6 && d < NOTICE.r;
      if (fast && closing > 2) glance(o, c.kind, player, range(NOTICE.secs) + 0.3);
      else if (d < NOTICE.r && (staring || closing > 0.8)) glance(o, c.kind, player, range(NOTICE.secs));
    }
  }
  // a runner or a rider going past close: the flinch, and now and then a line
  function passBy() {
    const v = player.speed || 0, rider = !!player.riding;
    const fast = onFoot() && (rider ? v > PASS.speedRide : v > PASS.speedFoot);
    const list = ctx.peds?.list || [];
    if (fast) {
      for (const p of list) {
        const dx = p.x - player.x, dz = p.z - player.z;
        if (dx > PASS.track || dx < -PASS.track || dz > PASS.track || dz < -PASS.track) continue;
        if (p.down > 0 || p.ctrl || p.upT > 0 || p.mode === 'sit' || ctx.talking?.(p)) continue;
        const d = Math.hypot(dx, dz);
        let s = passes.get(p);
        if (!s) { if (d > PASS.track) continue; s = { minD: d, v, rider }; passes.set(p, s); }
        if (d < s.minD) s.minD = d;
        s.v = Math.max(s.v, v);
      }
    }
    for (const [p, s] of passes) {
      const d = Math.hypot(p.x - player.x, p.z - player.z);
      if (fast && d <= s.minD + 0.4 && d < PASS.track) continue;           // still coming / going past
      passes.delete(p);
      if (p.down > 0 || s.minD > PASS.miss || s.minD < PASS.touch) continue;   // (touched: the knock-down / bump code has it)
      flinch(p, s);
    }
  }
  function flinch(p, s) {
    stats.flinches++;
    p.noticeT = 1.4; p.noticeAt = { x: player.x, z: player.z }; p.noticeCd = t + 4;
    const h = p.h;
    if (h?.gesture) h.gesture((p.v || 0) > 0.3 ? 'hands_up' : 'step_back');
    p.yieldT = Math.max(p.yieldT || 0, 0.7);                                // (startled: a moment's hesitation in their step)
    const sp = SP();
    if (!sp || t - lastLine < PASS.gap || t - (lastLineBy.get(p) ?? -99) < PASS.per || rnd() > PASS.chance) return;
    const vehicle = s.rider ? (player.riding?.ebike ? 'ebike' : 'scooter') : 'foot';
    let c = StreetLines.lineFor?.(p, 'near_miss', { kind: 'ped', vehicle });
    if (c && vehicle === 'foot' && ODD_FOR_A_RUNNER.test(c.text)) c = StreetLines.lineFor?.(p, 'bumped_on_footpath', { kind: 'ped' });
    if (!c?.text || !ctx.link?.sayLine) return;
    const name = ctx.nameOf?.(p) || 'Pedestrian';
    const line = ctx.link.sayLine({ name, text: c.text, follow: () => ({ x: p.x, z: p.z }), speaker: p.h, key: p.npcIdentity?.id ?? c.key,
      prio: PRIO.chatter, shout: true, r: { voice_id: c.voice_id, emotion: c.emotion || 'angry', intensity: c.intensity ?? 0.7 },
      valid: () => !(p.down > 0) });
    if (line) { lastLine = t; lastLineBy.set(p, t); stats.lines++; }
  }
  function update(dt) {
    t += dt;
    for (const [o, L] of looking) {         // locals: their head turned to it, then back
      if (t > L.until || !o.h) { if (o.h) o.h.lookYaw = 0; looking.delete(o); continue; }
      const y = Math.atan2(L.at.x - o.x, L.at.z - o.z) - (o.h.root?.rotation?.y ?? 0);
      o.h.lookYaw = Math.max(-1.1, Math.min(1.1, Math.atan2(Math.sin(y), Math.cos(y))));
    }
    passBy();
    if ((scanT -= dt) > 0) return;
    scanT = NOTICE.every;
    scan();
  }
  return { update, loud, stats, get passes() { return passes; } };
}
