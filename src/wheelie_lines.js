// What gets said about your wheelies (2026-10-23, the owner: wheelies on everything you ride with two wheels, with voice
// lines). You (in your own voice: a man's or a woman's, by the player's body) holding a long one ("Look ma, one
// wheel!"), setting a new personal best, and coming off the back when it loops out ("Me tailbone!"); the people about
// impressed, laughing at the stack, or not impressed at all when you do it on the footpath.
//
// Each line is RECORDED in its own voice with its own emotion, intensity and delivery, exactly like the bin chickens
// (src/wildlife/ibis_lines.js, data/ibis_lines_2026.json): voice + emotion + delivery + text is the speech-cache key.
// The people about are ~70% Brisbane locals (the aus_* crowd cast) and ~30% visitors and newcomers in their own accents.
// Your voice is the same as in the bin chicken lines (aus_m_young_2 / aus_f_young_3).
//
//   node tools/build_wheelie_lines.mjs          -> data/wheelie_lines_2026.json (every render)
//   python -m ai.tools.pregen_lines --only wheelie --jobs 1 --rpm 20     records them (resumable)
//   python tools/check_wheelie_voices.py        the Whisper check of the recorded takes
//
// Until recorded a line plays as its subtitle with the game's usual fallback (src/audio.js say). Recorded lines are
// fetched on demand when they are said (src/voices.js: the static voice export), never preloaded.
//
// Use (src/wheelie.js):
//   const voice = createWheelieVoice(ctx)        ctx: { subtitle, sfx }
//   voice.say(bank, { x, z | follow, female (the speaker's body; omit: anyone), key }) -> the line said, or null
//   voice.update(dt)                              the clock for the cooldowns (the game's frame clock dt)
// A shuffle-bag per bank and gender: every line once before any repeats, never the same one twice running.

// ---------------------------------------------------------------- how they sound
const YOU_M = 'aus_m_young_2', YOU_F = 'aus_f_young_3';           // (your voice: the player's body picks)
const SHOW = 'a rider holding a long wheelie on an e-bike through the Brisbane CBD, buzzing, cheeky, broad Brisbane';
const PB = 'a rider who just landed their longest wheelie ever, triumphant, cheeky, broad Brisbane';
const STACK = 'a rider who just looped a wheelie and landed on their backside on the road, winded and sheepish, broad Brisbane';
const WOW = 'a passer-by on the footpath watching someone ride past on one wheel';
const LAUGH = 'a passer-by who just watched a show-off on a bike loop a wheelie and land on their backside';
const FOOT = 'a pedestrian on the footpath as a rider wheelies past far too close, cross';

// ---------------------------------------------------------------- the banks
// bank: { cat, who, emotion, intensity, delivery, range (m), prio (1 heard often .. 2 now and then), cd (s), when, path,
//   lines: [text | [text, { voice, emotion, intensity, delivery, who }]] }
export const WHEELIE_BANKS = {
  long: { cat: 'Wheelies', who: 'You', emotion: 'excited', intensity: 0.9, range: 30, prio: 1, cd: 15, delivery: SHOW,
    when: 'You have held a wheelie (e-bike) or a manual (scooter) for a good while: still up, showing off.',
    path: 'src/wheelie.js update (upT >= voiceAt) -> voice.say("long")',
    lines: [
      ['Look ma, one wheel!', { voice: YOU_M }],
      ['Send it!', { voice: YOU_M, delivery: `${SHOW}: a short yell, pure joy` }],
      ['Yeah, boy! Still up!', { voice: YOU_M }],
      ['Who needs a front wheel anyway?', { voice: YOU_M, emotion: 'teasing' }],
      ['Keep it up, keep it up, keep it up!', { voice: YOU_M, emotion: 'stressed', delivery: `${SHOW}: under the breath, concentrating hard, rising` }],
      ['Mate, I could do this all day!', { voice: YOU_M, emotion: 'teasing' }],
      ['Wheelie king of Brisbane, right here!', { voice: YOU_M }],
      ['Is anyone filming this?!', { voice: YOU_M }],
      ['Look ma, one wheel!', { voice: YOU_F }],
      ['Send it!', { voice: YOU_F, delivery: `${SHOW}: a short yell, pure joy` }],
      ['Still up! Still up!', { voice: YOU_F }],
      ["Front wheel's optional, apparently!", { voice: YOU_F, emotion: 'teasing' }],
      ['Somebody film this, quick!', { voice: YOU_F }],
      ["Don't look down, don't look down!", { voice: YOU_F, emotion: 'stressed', delivery: `${SHOW}: under the breath, concentrating hard, rising` }],
      ['Easy. Absolutely easy.', { voice: YOU_F, emotion: 'teasing' }],
      ['Wheelie queen of Brisbane, coming through!', { voice: YOU_F }],
    ] },
  best: { cat: 'Wheelies', who: 'You', emotion: 'triumphant', intensity: 0.95, range: 30, prio: 2, cd: 30, delivery: PB,
    when: 'You landed your longest wheelie (or manual) yet: a new personal best.',
    path: 'src/wheelie.js finish (a new best) -> voice.say("best")',
    lines: [
      ['New record! Get in!', { voice: YOU_M }],
      ['Personal best, baby!', { voice: YOU_M }],
      ["That's the one! Best one yet!", { voice: YOU_M }],
      ['Put that one in the record books!', { voice: YOU_M, emotion: 'teasing' }],
      ['New record! Yes!', { voice: YOU_F }],
      ['Personal best! Get around it!', { voice: YOU_F }],
      ['Best one yet! Did ya see that?!', { voice: YOU_F }],
      ["That's a PB, ladies and gents!", { voice: YOU_F, emotion: 'teasing' }],
    ] },
  stack: { cat: 'Wheelies', who: 'You', emotion: 'shocked', intensity: 0.9, range: 30, prio: 1, cd: 6, delivery: STACK,
    when: 'You held the wheelie too long or too steep: it looped out and you came off the back onto the road.',
    path: 'src/wheelie.js update (loop) -> voice.say("stack")',
    lines: [
      ['Ohhh nah...', { voice: YOU_M, emotion: 'deadpan', delivery: `${STACK}: a long groan of regret` }],
      ['Me tailbone!', { voice: YOU_M, delivery: `${STACK}: a pained yelp` }],
      ['Yeah, nah. That was not the plan.', { voice: YOU_M, emotion: 'deadpan' }],
      ['Ow. Ow. Owww.', { voice: YOU_M, delivery: `${STACK}: winded, wincing, comedic` }],
      ['Too far! Too far!', { voice: YOU_M, emotion: 'afraid', delivery: `${STACK}: yelled on the way over` }],
      ['Ohh, me pride!', { voice: YOU_M }],
      ['Who put the ground there?', { voice: YOU_M, emotion: 'deadpan' }],
      ['I meant to do that.', { voice: YOU_M, emotion: 'deadpan', delivery: `${STACK}: flat, unconvincing, comedic` }],
      ['Ohhh nah...', { voice: YOU_F, emotion: 'deadpan', delivery: `${STACK}: a long groan of regret` }],
      ['Me tailbone!', { voice: YOU_F, delivery: `${STACK}: a pained yelp` }],
      ['Nope! Nope! Too far!', { voice: YOU_F, emotion: 'afraid', delivery: `${STACK}: yelled on the way over` }],
      ['Owww. Okay. Ow.', { voice: YOU_F, delivery: `${STACK}: winded, wincing, comedic` }],
      ['That was not the plan!', { voice: YOU_F }],
      ['Ohh, me dignity!', { voice: YOU_F }],
      ["I'm fine! I'm fine!", { voice: YOU_F, emotion: 'stressed', delivery: `${STACK}: too quickly, clearly not fine, comedic` }],
      ['I totally meant to do that.', { voice: YOU_F, emotion: 'deadpan', delivery: `${STACK}: flat, unconvincing, comedic` }],
    ] },
  wow: { cat: 'Wheelies', emotion: 'excited', intensity: 0.85, range: 35, prio: 1, cd: 14, delivery: WOW,
    when: 'A passer-by sees you go past on one wheel: impressed (or an old-timer, not).',
    path: 'src/wheelie.js update (upT >= wowAt, not on a footpath) -> voice.say("wow", { a passer-by })',
    lines: [
      ['Go on! Hold it, hold it!', { voice: 'aus_m_mid_2', delivery: `${WOW}: cheering like it's the footy, broad Brisbane` }],
      ['Ooh, look at that wheelie!', { voice: 'aus_f_mid_2', delivery: `${WOW}: delighted, pointing, broad Brisbane` }],
      ['Send it, legend!', { voice: 'aus_m_young_3', delivery: `${WOW}: a young bloke hyping it up, broad Brisbane` }],
      ["Okay, that's actually sick!", { voice: 'aus_f_young_2', delivery: `${WOW}: a teenager, grudgingly impressed` }],
      ['Back in my day we kept both wheels on the road.', { voice: 'aus_m_old_3', emotion: 'deadpan', intensity: 0.75, delivery: 'a weathered old Brisbane local, dry, unimpressed, gravelly' }],
      ["They'll do themselves an injury, that one.", { voice: 'aus_f_old_2', emotion: 'stressed', intensity: 0.75, delivery: 'a nan tutting, worried, broad Queensland' }],
      ['Hahaha, look at this show-off!', { voice: 'aus_m_mid_5', emotion: 'laughing', delivery: `${WOW}: laughing, amused, broad Brisbane` }],
      ['Yeah! Keep it up!', { voice: 'aus_f_mid_6', delivery: `${WOW}: cheering, clapping` }],
      ['Mate! How long can ya hold that?!', { voice: 'aus_m_mid_8', delivery: `${WOW}: amazed, broad Brisbane` }],
      ["Dude, that's a sick wheelie!", { voice: 'tourist_us_m', delivery: `${WOW}: an American tourist, stoked` }],
      ["Oh, that's rather impressive, actually.", { voice: 'tourist_uk_f', delivery: `${WOW}: an English backpacker, pleasantly surprised` }],
      ['Wow! Only one wheel! So cool!', { voice: 'v26_intl_kr_f', delivery: `${WOW}: a newcomer to Brisbane in her own Korean accent, amazed and giggling` }],
      ['Wow, look at that! Amazing!', { voice: 'v26_intl_co_m', delivery: `${WOW}: a newcomer to Brisbane in his own Colombian accent, delighted` }],
    ] },
  laugh: { cat: 'Wheelies', emotion: 'laughing', intensity: 1.0, range: 45, prio: 1, cd: 10, delivery: LAUGH,
    when: 'A passer-by saw your wheelie loop out and you land on your backside: they lose it (or check you are right).',
    path: 'src/wheelie.js update (loop) -> voice.say("laugh", { a passer-by })',
    lines: [
      ['HAHAHA! Straight off the back!', { voice: 'aus_m_mid_9', delivery: `${LAUGH}: wheezing with laughter, broad Brisbane` }],
      ["Ohh! That's gotta hurt! Hahaha!", { voice: 'aus_f_mid_7', delivery: `${LAUGH}: wincing and laughing at once` }],
      ['Send it, they said! Hahaha!', { voice: 'aus_m_young', delivery: `${LAUGH}: cackling, broad Brisbane` }],
      ['Oh no. Oh no, are you right, love?', { voice: 'aus_f_mid_9', emotion: 'stressed', intensity: 0.8, delivery: 'a passer-by rushing over, concerned but trying not to laugh, broad Brisbane' }],
      ['Told ya. Both wheels on the ground.', { voice: 'aus_m_old_4', emotion: 'deadpan', intensity: 0.75, delivery: 'a weary old local shaking his head, broad Queensland' }],
      ["I'm cryin'! Right on the bum!", { voice: 'aus_f_young_4', delivery: `${LAUGH}: crying with laughter` }],
      ['Ten outta ten for effort, mate!', { voice: 'aus_m_mid_3', emotion: 'teasing', delivery: `${LAUGH}: chuckling, scoring it like the Olympics` }],
      ['Oh my God! Are you okay?! Hahaha!', { voice: 'tourist_us_f', delivery: `${LAUGH}: an American tourist, shrieking, half worried` }],
      ['Ohh! Too much wheelie!', { voice: 'v26_intl_vn_m', delivery: `${LAUGH}: a newcomer to Brisbane in his own Vietnamese accent, cracking up` }],
      ['Oh dear. Gravity wins again.', { voice: 'tourist_uk_m', emotion: 'teasing', delivery: `${LAUGH}: an English backpacker, dry, amused` }],
    ] },
  footpath: { cat: 'Wheelies', emotion: 'annoyed', intensity: 0.9, range: 35, prio: 2, cd: 20, delivery: FOOT,
    when: 'You wheelie past someone on the footpath (not the road): they are not impressed.',
    path: 'src/wheelie.js update (upT >= wowAt on a footpath) -> voice.say("footpath", { a passer-by })',
    lines: [
      ['Get off the footpath, ya lunatic!', { voice: 'aus_f_old_3', emotion: 'furious', delivery: `${FOOT}: a nan shaking her handbag, broad Queensland` }],
      ["This is a footpath, not a racetrack!", { voice: 'aus_m_old_2', delivery: `${FOOT}: an old bloke, outraged, gravelly` }],
      ["Oi! There's kids here!", { voice: 'aus_f_mid_3', emotion: 'furious', delivery: `${FOOT}: a mum, sharp, broad Brisbane` }],
      ['Mate! Footpath! Use ya head!', { voice: 'aus_m_mid_4', delivery: `${FOOT}: jumping out of the way, broad Brisbane` }],
      ['Unbelievable. On the footpath!', { voice: 'aus_f_mid_10', emotion: 'deadpan', delivery: `${FOOT}: flat disbelief, broad Brisbane` }],
      ['Please! This is for walking!', { voice: 'v26_intl_ar_f', delivery: `${FOOT}: a newcomer to Brisbane in her own Egyptian accent, flustered` }],
      ['Hey! Be careful, this is the sidewalk!', { voice: 'v26_intl_co_f', delivery: `${FOOT}: a newcomer to Brisbane in her own Colombian accent, startled` }],
    ] },
};

// ---------------------------------------------------------------- the lines, flattened (id: '<bank>.<n>')
const isF = v => /_f(_|\d|$)/.test(v);
const label = v => (/^aus_m_old|^aus_f_old/.test(v) ? (isF(v) ? 'Old lady' : 'Old bloke') : isF(v) ? 'Woman' : 'Bloke');
export const WHEELIE_LINES = {};
const BYBANK = {};
for (const [bank, B] of Object.entries(WHEELIE_BANKS)) {
  BYBANK[bank] = B.lines.map((x, i) => {
    const [text, o = {}] = Array.isArray(x) ? x : [x];
    const v = o.voice || B.voice || 'aus_m_mid';
    const L = { id: `${bank}.${i + 1}`, bank, text, who: o.who || B.who || label(v), voices: [v], emotion: o.emotion || B.emotion || 'neutral',
      intensity: o.intensity ?? B.intensity ?? 0.8, delivery: o.delivery ?? B.delivery, range: o.range ?? B.range ?? 30, cat: B.cat,
      situation: B.when, path: B.path, prio: B.prio || 2, cd: B.cd, you: B.who === 'You' };
    WHEELIE_LINES[L.id] = L;
    return L;
  });
}
export const WHEELIE_YOU = { male: YOU_M, female: YOU_F };
export const WHEELIE_GAP = 1.6;            // s between any two of these lines (the stack cuts in after 0.3)
export const isFemaleVoice = isF;

/** the voices of the wheelies: see the header */
export function createWheelieVoice(ctx) {
  let clock = 0, last = -1e9;
  const next = {};                         // bank -> clock when it may speak again
  const bags = {};                         // bank|gender -> ids left in this round
  const lastId = {};
  const stats = { said: 0, voiced: 0, cooled: 0, byBank: {} };
  function pick(bank, female) {
    const pool = BYBANK[bank]; if (!pool) return null;
    const key = bank + '|' + (female == null ? 'a' : female ? 'f' : 'm');
    let bag = bags[key];
    if (!bag || !bag.length) {             // a new round, shuffled; not the one just said first
      let cand = pool;
      if (female != null) { const g = cand.filter(L => isF(L.voices[0]) === !!female); if (g.length) cand = g; }
      bag = bags[key] = cand.map(L => L.id);
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = bag[i]; bag[i] = bag[j]; bag[j] = t; }
      if (bag.length > 1 && bag[bag.length - 1] === lastId[bank]) { const t = bag[0]; bag[0] = bag[bag.length - 1]; bag[bag.length - 1] = t; }
    }
    const id = bag.pop();
    lastId[bank] = id;
    return WHEELIE_LINES[id];
  }
  function can(bank) { return !!WHEELIE_BANKS[bank] && clock >= (next[bank] ?? -1e9) && clock - last >= (bank === 'stack' || bank === 'laugh' ? 0.3 : WHEELIE_GAP); }
  function say(bank, o = {}) {
    const B = WHEELIE_BANKS[bank]; if (!B) return null;
    if (!can(bank)) { stats.cooled++; return null; }
    const L = pick(bank, o.female);
    if (!L) return null;
    next[bank] = clock + (B.cd || 6); last = clock;
    stats.said++; stats.byBank[bank] = (stats.byBank[bank] || 0) + 1;
    const p = o.follow ? o.follow() : o.x != null ? { x: o.x, z: o.z } : null;
    const secs = Math.min(4.2, Math.max(1.6, 1.0 + L.text.length * 0.055));
    ctx.subtitle?.(L.you ? `"${L.text}"` : `${L.who}: "${L.text}"`, secs, false, null, { key: 'wheelie:' + (o.key || bank) });
    const sfx = ctx.sfx;
    if (sfx?.say) {
      stats.voiced++;
      const voice = L.voices[0];
      sfx.say(L.text, { voice, emotion: L.emotion, intensity: L.intensity, delivery: L.delivery, who: L.who, range: L.range, shout: L.range > 30,
        key: 'wheelie:' + (o.key || L.who.toLowerCase()), ...(p ? { x: p.x, z: p.z, ...(Number.isFinite(p.y) ? { y: p.y } : {}) } : {}), ...(o.follow ? { follow: o.follow } : {}),
        alog: { who: L.who, voice_id: voice, category: L.cat, situation: L.bank, id: 'wheelie:' + L.id } });
    }
    return L;
  }
  return {
    say, can, stats,
    update(dt) { clock += dt; },
    reset() { for (const k in next) delete next[k]; last = -1e9; },
    get clock() { return clock; },
  };
}
