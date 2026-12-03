// T-talk with the police. src/cityai.js hands over anyone in front of you who is police: QPS officers on foot
// (src/crime.js S.officers, not the carjacked civilians in that list) and SERT operators (src/swat.js). The agent
// service has no police archetype (ai/data/archetypes.json), so they speak scripted lines, in the police voice
// (police_m / police_f: the voice library's QPS voice), in a police manner:
//   - an officer who isn't busy with you (you're not wanted, he's not down, mid-arrest or mid-chase) stops, turns to
//     you and answers: the talk box opens, what you type gets a copper's answer (real directions for a place you name:
//     src/agentlink.js directionFacts; reporting a crime; mouthing off; small talk), a few exchanges, then he's off;
//   - while you're wanted they don't chat: "Talk's cheap, mate" and the arrest goes on (he comes for you);
//   - SERT: a curt brush-off, no chat.
// No three.js here (tools/test_talk.mjs runs the pure parts in Node).
import { directionFacts } from './agentlink.js';
import { PRIO } from './speech.js';

export const COP = {
  range: 2.6,          // m: in front of you, as for anyone (src/cityai.js whoIsInFront)
  stay: 14,            // s an officer waits for your next line
  maxN: 4,             // exchanges before he has to get going
  sertCool: 3,         // s between an operator's brush-offs
};
const SURNAMES = ['Nguyen', 'Walsh', 'Kowalski', 'Papadopoulos', "O'Brien", 'Singh', 'Henderson', 'Tran', 'McKenzie', 'Russo', 'Fitzgerald', 'Ahmed', 'Kelly', 'Brennan'];
export const COP_LINES = {
  greet: ["G'day. Everything alright here, mate?", 'Yep, what can I do for you?', "Queensland Police. You right there?", 'Afternoon. Something I can help you with?', "How ya goin'? Need a hand with something?"],
  directions_none: ["Where are you trying to get to? Give me a name and I'll point you.", "Bit vague, mate. Name the place and I'll tell you which way."],
  report: ["Righto. Did you get a good look at them? Which way'd they go?", "Okay, slow down. If anyone's hurt, ring Triple Zero. Otherwise Policelink's one-three-one, four-four-four.", "Leave it with us. I'll put it over the radio."],
  help: ["If it's an emergency, ring Triple Zero. Otherwise, what's the problem?", "Alright, I'm listening. What's happened?"],
  insult: ["Watch your mouth, mate. I'd hate to have to ruin both our days.", "Keep talking like that and we'll be continuing this at the watch-house.", "Yeah, heard that one before. Move along."],
  small: ["Not bad, not bad. Quiet one so far, touch wood.", "Can't complain. Well, I can, but nobody listens.", "Long shift, mate. Coffee's the only thing keeping me upright."],
  coffee: ["Don't start with the doughnuts. It's a sausage roll from the servo, thanks very much.", "There's a decent coffee cart down the Mall. Don't tell anyone I said so."],
  scooter: ["Helmet on, keep it under twenty-five on the footpath, and stay off the road where there's a path. That's it.", "Ride it like your nan's watching, and we'll get along fine."],
  drink: ["Not in the street you're not. Licensed venues only, mate.", "Drinking in a public place? That's a fine. Don't make me write it."],
  thanks: ['No worries. Stay safe.', 'All good. Mind how you go.', 'Righto. Take care of yourself.'],
  generic: ["Can't help you with that one, mate. Try the info booth in the Mall.", "Keep it sensible out there, alright?", "Not a police matter, that one. But good luck with it.", "Right. Well, stay out of trouble."],
  leave: ["Alright, I've got to get going. Stay out of trouble.", "That's me. Got a job on. See ya.", "Gotta go, mate. Keep your nose clean."],
  wanted: ["Talk's cheap, mate. Hands behind your back.", "Oh, you want a chat? Plenty of time for that down at the watch-house.", "Nice try. You're coming with us.", "Don't you 'officer' me. On the ground, now."],
  sert: ['Move along.', 'Not now. Clear the area.', 'Back off. Now.', 'Nothing to see here. Keep walking.', 'Step away, mate.'],
  sertWanted: ['On the ground! Now!', 'Get down! Stay down!'],
};
// the 2026 lines' own delivery notes (on top of the reply's emotion): a reply that starts with one of these is asked for
// with it (its recordings, python -m ai.tools.pregen_lines --only rerecord, are made with exactly the same)
export const COP_DELIVERY = {
  "Okay, slow down. If anyone's hurt, ring Triple Zero.": 'hands up, calming a panicking person, patient but rattling it off at speed, a weary copper',
  "If it's an emergency, ring Triple Zero.": 'brisk and long-suffering, a copper who has said this a thousand times, then genuinely curious',
};
export const copDelivery = text => { const t = String(text || ''); for (const [k, d] of Object.entries(COP_DELIVERY)) if (t.startsWith(k)) return d; return ''; };
const TOPICS = [
  ['insult', /\b(pig|pigs|oink|dog|filth|f+u+c*k|bastard|wanker|dickhead|idiot|coppers? suck|acab)\b/i],
  ['thanks', /\b(thanks|thank you|cheers|ta|bye|see ya|see you|later|goodbye|catch ya)\b/i],
  ['report', /\b(stole|stolen|robbed|rob|mugged|thief|nicked|pinched|attacked|assault|bashed|hit me|punched|stabbed|crash|accident|fight)\b/i],
  ['help', /\b(help|emergency|lost my|hurt|injured|bleeding|police)\b/i],
  ['directions', /\b(where|how do i get|how to get|which way|way to|directions|find|lost|nearest|toilet|station)\b/i],
  ['coffee', /\b(coffee|donut|doughnut|krispy|lunch|food|eat)\b/i],
  ['scooter', /\b(scooter|lime|lemo|e-?bike|bike|helmet)\b/i],
  ['drink', /\b(beer|drink|drinking|grog|goon|pub|bottle-?o)\b/i],
  ['small', /\b(how are you|how's it going|hows it going|how ya going|g'?day|hello|hi|hey|busy|shift|weather)\b/i],
];
/** what you said, in a word: insult | thanks | report | help | directions | coffee | scooter | drink | small | generic */
export function copTopic(text) {
  const t = String(text || '');
  for (const [k, re] of TOPICS) if (re.test(t)) return k;
  return 'generic';
}
const pickOf = (a, rnd) => a[Math.floor(rnd() * a.length) % a.length];
/** an officer's answer: { text, emotion, leave } for what you said (text), you wanted or not, how many exchanges so
 *  far (n), the place facts for it (src/agentlink.js directionFacts) */
export function copReply({ text = '', wanted = false, sert = false, n = 0, facts = null, rnd = Math.random } = {}) {
  if (sert) return { text: pickOf(wanted ? COP_LINES.sertWanted : COP_LINES.sert, rnd), emotion: 'angry', leave: true };
  if (wanted) return { text: pickOf(COP_LINES.wanted, rnd), emotion: 'angry', leave: true };
  if (!String(text).trim()) return { text: pickOf(COP_LINES.greet, rnd), emotion: 'neutral', leave: false };
  const topic = copTopic(text);
  if (facts && Object.keys(facts).length) {       // a place they named: where it is from here, in a copper's words
    const [name, f] = Object.entries(facts)[0];
    return { text: `${name[0].toUpperCase()}${name.slice(1)}? That's ${f}. Can't miss it.`, emotion: 'neutral', leave: n + 1 >= COP.maxN, topic: 'directions' };
  }
  const key = topic === 'directions' ? 'directions_none' : topic;
  const leave = topic === 'thanks' || n + 1 >= COP.maxN;
  const body = pickOf(COP_LINES[key] || COP_LINES.generic, rnd);
  return { text: leave && topic !== 'thanks' && topic !== 'insult' ? `${body} ${pickOf(COP_LINES.leave, rnd)}` : body,
           emotion: topic === 'insult' ? 'annoyed' : 'neutral', leave, topic };
}

/**
 * createCopTalk({ player, link, W, crime: () => crime, swat: () => swat, rnd }) ->
 *   { candidates(x, z, r) -> [{o, kind: 'cop'|'sert', d}], talk(c, {text, voice}) -> bool, update(dt), chatting(o),
 *     nameOf(o), stats }
 */
export function createCopTalk(ctx) {
  const { player } = ctx;
  const rnd = ctx.rnd || Math.random;
  const stats = { talks: 0, answers: 0, arrests: 0, brushOffs: 0 };
  let clock = 0, boxFor = null;       // (boxFor: the officer the talk box is open for)
  const chats = new Map();            // officer -> { until, n, line }
  const crime = () => (typeof ctx.crime === 'function' ? ctx.crime() : ctx.crime);
  const swat = () => (typeof ctx.swat === 'function' ? ctx.swat() : ctx.swat);
  const wanted = () => (crime()?.S?.wanted || 0) > 0 || !!crime()?.S?.busted;
  /** busy with you or with the job: down, getting up, mid-arrest (grabbing / cuffing / tackling) or mid-chase */
  function busy(o, kind) {
    if (!o || o.down > 0 || o.getupT > 0 || o.h?.rag || o.leavingCar) return true;
    if (kind === 'sert') return o.state === 'exit' || (o.stagger || 0) > 0;
    const S = crime()?.S;
    return S?.grabber === o || (o.cuffT || 0) > 0 || (o.tackleT || 0) > 0 || (o.grabT || 0) > 0;
  }
  function candidates(x, z, r) {
    const out = [];
    const add = (list, kind) => {
      for (const o of list || []) {
        if (kind === 'cop' && (o.civilian || !o.officer)) continue;
        if (busy(o, kind)) continue;
        const dx = o.x - x, dz = o.z - z;
        if (dx > r || dx < -r || dz > r || dz < -r) continue;
        const d = Math.hypot(dx, dz);
        if (d <= r) out.push({ o, kind, idx: -1, d });
      }
    };
    add(crime()?.S?.officers, 'cop');
    add(swat()?.officers, 'sert');
    return out;
  }
  const nameOf = o => o.copName || (o.copName = `${rnd() < 0.35 ? 'Senior Constable' : 'Constable'} ${SURNAMES[Math.floor(rnd() * SURNAMES.length)]}`);
  const voiceOf = o => (o.h?.look?.female ? 'police_f' : 'police_m');
  function say(o, reply, kind) {
    const name = kind === 'sert' ? 'SERT' : nameOf(o);
    const line = ctx.link?.sayLine?.({ name, text: reply.text, follow: () => ({ x: o.x, z: o.z }), speaker: o.h, key: 'cop:' + name,
      prio: PRIO.convo, shout: reply.emotion === 'angry', r: { voice_id: voiceOf(o), emotion: reply.emotion, intensity: reply.emotion === 'angry' ? 0.8 : 0.45, delivery: copDelivery(reply.text) } }) || null;
    if (!line && ctx.subtitle) ctx.subtitle(`${name}: "${reply.text}"`, Math.min(6, 1.6 + reply.text.length * 0.055), false, o, { speaker: o.h, prio: PRIO.convo });
    return line;
  }
  function face(o) { o.chatFace = { x: player.x, z: player.z }; }
  /** T (or said out loud) at officer c: what they say back. text: what you said (out loud: answered at once) */
  function talk(c, opts = {}) {
    if (!c?.o) return false;
    const o = c.o;
    stats.talks++;
    if (c.kind === 'sert') {
      if (clock < (o.brushT || 0)) return true;
      o.brushT = clock + COP.sertCool;
      say(o, copReply({ sert: true, wanted: wanted(), rnd }), 'sert'); stats.brushOffs++;
      return true;
    }
    if (wanted()) {                                  // they don't chat, they arrest
      say(o, copReply({ wanted: true, rnd }), 'cop'); stats.arrests++;
      o.aware = true; o.sees = true; o.tx = player.x; o.tz = player.z;
      ctx.onArrest?.(o);
      return true;
    }
    let ch = chats.get(o);
    if (!ch) { ch = { until: 0, n: 0, line: null }; chats.set(o, ch); }
    ch.until = clock + COP.stay; o.chat = ch.until - clock; face(o);
    if (opts.text != null) { answer(o, ch, opts.text); return true; }
    if (!ch.n && !ch.greeted) { ch.greeted = true; ch.line = say(o, copReply({ rnd }), 'cop'); }
    if (ctx.link?.openTalk && !ctx.link.typing && ctx.link.openTalk(nameOf(o), t => { if (boxFor === o) boxFor = null; answer(o, ch, t); }, opts)) boxFor = o;
    return true;
  }
  function answer(o, ch, text) {
    if (chats.get(o) !== ch) return;
    if (wanted()) { say(o, copReply({ wanted: true, rnd }), 'cop'); end(o); return; }
    const facts = directionFacts(ctx.W, text, o.x, o.z);
    const r = copReply({ text, n: ch.n, facts, rnd });
    ch.n++; stats.answers++;
    ch.line?.stop?.();                               // (his own greeting, if he's still on it: you've asked him something)
    ch.line = say(o, r, 'cop');
    ch.until = clock + (r.leave ? 4 : COP.stay); ch.leave = r.leave;
  }
  function end(o) { chats.delete(o); o.chat = 0; o.chatFace = null; }
  function update(dt) {
    clock += dt;
    for (const [o, ch] of chats) {
      const d = Math.hypot(o.x - player.x, o.z - player.z), gone = !crime()?.S?.officers?.includes(o);
      if (!gone && wanted()) {                       // you did something mid-chat: that's the end of the chat
        if (d < 12) say(o, copReply({ wanted: true, rnd }), 'cop');
        closeBox(o); end(o); continue;
      }
      const typing = ctx.link?.typing && boxFor === o && d <= 9;
      if (typing) ch.until = Math.max(ch.until, clock + 1.5);
      if (gone || busy(o, 'cop') || d > 9 || clock > ch.until) { closeBox(o); end(o); continue; }
      o.chat = Math.max(0.5, ch.until - clock); face(o);
    }
  }
  function closeBox(o) { if (boxFor === o) { boxFor = null; if (ctx.link?.typing) ctx.link.closeTalk?.(); } }
  return { candidates, talk, update, stats, nameOf, chatting: o => chats.has(o), get chats() { return chats; } };
}
