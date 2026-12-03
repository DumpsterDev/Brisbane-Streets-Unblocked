// What people say about you swimming with the bull sharks (2026-10-18, the owner: "make some audio about this, like
// 'a bull shark's attacking him' or 'why you swim in the Brisbane River you dickhead', really Aussie comments when the
// situation happens ... all with expressions"). The onlookers on the riverwalk, the banks and the pontoons, and the
// ferry passengers going by, react to what the shark and you are doing: the mocking when you swim in the river, the
// warning when the fins first show round you, the fin spotted, the charge, the bite, punching it off, it giving up as
// you swim out of its territory, you climbing out bleeding, and the aftermath.
//
// Each line is RECORDED in its own voice (the Australian crowd cast, ai/data/voices.json aus_*: ages and genders spread
// across the lines) with its own emotion, intensity and delivery, exactly like the river pass (src/ferry/water_lines.js,
// data/water_lines_2026.json): voice + emotion + delivery + text is the speech-cache key.
//
//   node tools/build_shark_lines.mjs          -> data/shark_lines_2026.json (every render)
//   python -m ai.tools.pregen_lines --only sharks --jobs 1 --rpm 20     records them (resumable)
//
// Until recorded a line plays as its subtitle with the game's usual fallback (src/audio.js say: speech synthesis).
//
// Use (src/water/index.js):
//   const voice = createSharkVoice(ctx)          ctx: { subtitle, sfx, player }
//   voice.say(bank, { x, z | follow, female (the speaker's body; omit: anyone), ferry (a passenger aboard) }, pf)
//     pf: the swimmer is a woman (lines about "him" / "her" pick the right one) -> the line said, or null (on cooldown,
//     the bank's or the gap between any two of these lines)
//   voice.update(dt)                             the clock for the cooldowns (the game's frame clock dt)
//   voice.can(bank)                              would it speak now (no cooldown in the way)
// A shuffle-bag per bank and speaker gender: every line once before any repeats, never the same one twice running.

// ---------------------------------------------------------------- how they sound
const BANKSIDE = 'shouting across the water from the riverwalk, broad Brisbane';
const FERRY = 'a ferry passenger at the rail, shouting over the engines';
const OLD = 'a weathered old Brisbane local';

// ---------------------------------------------------------------- the banks
// bank: { cat, who (a default label; else by the voice: 'Bloke / Woman / Old bloke / Old lady on the bank'), emotion,
//   intensity, delivery, range (m: how far they can be heard - they shout), prio (1 heard often .. 3 rare),
//   cd (s before this bank can be said again), when (the situation), path (the code that says it),
//   lines: [text | [text, { voice, emotion, intensity, delivery, who, tgt: 'm' | 'f' (about a man / a woman in the water) }]] }
export const SHARK_BANKS = {
  mock: { cat: 'Bull sharks', emotion: 'teasing', intensity: 0.9, range: 90, prio: 1, cd: 24,
    when: 'You are swimming in the Brisbane River (anywhere in it), now and then: the people on the bank give you a serve.',
    path: 'src/water/index.js updateSharks (swimming in the river) -> sharkVoice.say("mock")',
    lines: [
      ["Who swims in the Brisbane River, ya flamin' galah?!", { voice: 'aus_m_mid_2', delivery: `${BANKSIDE}: laughing in total disbelief` }],
      ["Why are ya swimmin' in the Brissie River, ya dickhead?!", { voice: 'aus_m_young_3', intensity: 1.0, delivery: `cupping his hands and bellowing across the water, incredulous, broad Brisbane` }],
      ["Mate! That's not a beach! That's the Brisbane River!", { voice: 'aus_f_mid_6', delivery: `${BANKSIDE}: half laughing, half horrified` }],
      ["You're swimmin' in bull shark soup, ya drongo!", { voice: 'aus_m_old_3', delivery: `${OLD} heckling from a bench, gravelly, enjoying himself` }],
      ["There's a reason nobody swims in there, champ!", { voice: 'aus_f_young_2', delivery: `${BANKSIDE}: cheeky, sing-song` }],
      ['Get out of the water, ya bloody idiot!', { voice: 'aus_f_mid_9', emotion: 'furious', intensity: 0.95, delivery: 'a mum on the riverwalk scolding at full volume, broad Brisbane' }],
      ["Oh, he's gone in. He's actually gone in.", { voice: 'aus_f_old_2', emotion: 'deadpan', intensity: 0.8, tgt: 'm', delivery: 'a nan on the riverwalk to her friend, bone-dry, not even surprised' }],
      ["Oh, she's gone in. She's actually gone in.", { voice: 'aus_m_old', emotion: 'deadpan', intensity: 0.8, tgt: 'f', delivery: `${OLD} to his mate, bone-dry, not even surprised` }],
      ['Every year. Every single year, some drongo jumps in.', { voice: 'aus_m_old_4', emotion: 'deadpan', intensity: 0.85, delivery: 'a weary old fisho on the pontoon, shaking his head, broad Queensland' }],
      ['Brown water, bull sharks... and this genius.', { voice: 'aus_f_mid_11', emotion: 'deadpan', intensity: 0.85, delivery: 'muttering loudly to the people around her, sarcastic, comedic' }],
      ["Mate, the bull sharks are gonna think it's Christmas!", { voice: 'aus_m_mid_5', delivery: `${BANKSIDE}: cackling` }],
      ["Is he doin' laps? In the Brisbane River?", { voice: 'aus_f_young_4', emotion: 'curious', intensity: 0.8, tgt: 'm', delivery: 'squinting at the water, baffled, comedic, broad Brisbane' }],
      ["Is she doin' laps? In the Brisbane River?", { voice: 'aus_m_young', emotion: 'curious', intensity: 0.8, tgt: 'f', delivery: 'squinting at the water, baffled, comedic, broad Brisbane' }],
    ] },
  zone: { cat: 'Bull sharks', emotion: 'stressed', intensity: 0.95, range: 90, prio: 1, cd: 35,
    when: 'The bull sharks\' fins first show round you (you have been swimming in the river a while): someone who knows the river warns you.',
    path: 'src/water/index.js updateSharks (the first fin of a territory) -> sharkVoice.say("zone")',
    lines: [
      ["Not there, mate! That's where the bull sharks hang out!", { voice: 'aus_m_mid_3', delivery: `${BANKSIDE}: alarmed, waving both arms` }],
      ["Oi! Can't ya read the sign?! BULL SHARKS!", { voice: 'aus_m_mid_8', emotion: 'annoyed', intensity: 1.0, delivery: 'pointing at the warning sign, exasperated, broad Brisbane' }],
      ['Oh no. Not that bit. Anywhere but that bit.', { voice: 'aus_f_mid_2', emotion: 'afraid', intensity: 0.75, delivery: 'quietly dreading it, hand over her mouth' }],
      ["Me cousin lost a thong right there. And half his foot.", { voice: 'aus_m_old_2', emotion: 'deadpan', intensity: 0.8, delivery: `${OLD}, matter-of-fact, comedic` }],
      ['Fishos pull bull sharks outta there every week, mate!', { voice: 'aus_m_mid_7', delivery: `${BANKSIDE}: urgent, genuinely worried` }],
      ["Get away from there, love! That's shark water!", { voice: 'aus_f_old_3', emotion: 'afraid', intensity: 0.9, tgt: 'f', delivery: 'an old lady at the railing, panicky and motherly' }],
      ["Get away from there, mate! That's shark water!", { voice: 'aus_f_mid_14', emotion: 'afraid', intensity: 0.9, tgt: 'm', delivery: `${BANKSIDE}: panicky` }],
    ] },
  spot: { cat: 'Bull sharks', emotion: 'horror', intensity: 1.0, range: 100, prio: 1, cd: 14,
    when: 'A bull shark\'s fin surfaces near you while you swim in shark water: an onlooker spots it.',
    path: 'src/water/index.js updateSharks (a hunter surfaced) -> sharkVoice.say("spot")',
    lines: [
      ["SHAAARK! Get out of the water!", { voice: 'aus_f_young_3', delivery: 'screaming at the top of her lungs, pointing at a fin' }],
      ["Is that a fin? That's a fin! THAT'S A FIN!", { voice: 'aus_m_young_2', delivery: 'realisation building into full panic, voice rising' }],
      ['Bull shark! Bull shark in the river!', { voice: 'aus_m_mid_6', emotion: 'afraid', delivery: 'bellowing a warning across the water, broad Queensland' }],
      ["Mate! Behind ya! No - in front of ya! SHARK!", { voice: 'aus_m_mid_9', emotion: 'afraid', delivery: 'frantic, pointing everywhere at once, comedic' }],
      ["Oh my God, there's something in the water with him!", { voice: 'aus_f_mid_4', tgt: 'm', delivery: 'a horrified shriek, gripping the railing' }],
      ["Oh my God, there's something in the water with her!", { voice: 'aus_m_mid_4', tgt: 'f', delivery: 'a horrified yell, gripping the railing' }],
      ["Fin! Fin! Twelve o'clock, mate!", { voice: 'aus_m_old_3', emotion: 'stressed', delivery: 'an old navy bloke barking directions, clipped and urgent' }],
      ["Everyone look! There's a shark! There's a SHARK!", { voice: 'aus_f_mid_10', delivery: 'screaming to the whole riverwalk, hysterical' }],
    ] },
  charge: { cat: 'Bull sharks', emotion: 'afraid', intensity: 1.0, range: 100, prio: 1, cd: 7,
    when: 'The bull shark turns and charges at you: the onlookers scream advice.',
    path: 'src/water/index.js updateSharks (charge) -> sharkVoice.say("charge")',
    lines: [
      ['Swim, mate! SWIM!', { voice: 'aus_m_mid_2', delivery: 'roaring encouragement, desperate, broad Brisbane' }],
      ["It's comin' straight at ya!", { voice: 'aus_f_mid_8', emotion: 'horror', delivery: 'a shrill scream of warning' }],
      ['Punch it on the nose! On the NOSE!', { voice: 'aus_m_old_4', emotion: 'stressed', delivery: 'an old fisho bellowing advice, urgent, broad Queensland' }],
      ['Go, go, go, go, GO!', { voice: 'aus_f_young', delivery: 'screaming, jumping up and down' }],
      ['Get out of the water, ya bloody idiot! NOW!', { voice: 'aus_m_mid_8', emotion: 'furious', delivery: 'furious and terrified at once, roaring' }],
      ['Duck under it! Dive, mate, DIVE!', { voice: 'aus_f_mid_7', emotion: 'stressed', delivery: 'urgent, shouting instructions' }],
      ["Oh no, oh no, it's goin' for him!", { voice: 'aus_f_old_3', emotion: 'horror', tgt: 'm', delivery: 'an old lady, breathless with fright' }],
      ["Oh no, oh no, it's goin' for her!", { voice: 'aus_m_old', emotion: 'horror', tgt: 'f', delivery: 'an old bloke, breathless with fright' }],
    ] },
  bite: { cat: 'Bull sharks', emotion: 'horror', intensity: 1.0, range: 110, prio: 1, cd: 5,
    when: 'The bull shark bites you and drags you about.',
    path: 'src/water/index.js updateSharks (bite) -> sharkVoice.say("bite")',
    lines: [
      ["It's got 'im! Bull shark's got 'im!", { voice: 'aus_m_mid_6', tgt: 'm', delivery: 'a raw scream of horror, broad Queensland' }],
      ["It's got 'er! Bull shark's got 'er!", { voice: 'aus_f_mid_3', tgt: 'f', delivery: 'a raw scream of horror, broad Queensland' }],
      ["Oh my God! It's draggin' him under!", { voice: 'aus_f_mid_2', tgt: 'm', delivery: 'shrieking, hands on her head' }],
      ["Oh my God! It's draggin' her under!", { voice: 'aus_m_young_4', tgt: 'f', delivery: 'yelling in horror, hands on his head' }],
      ['Someone call triple zero! Call triple zero!', { voice: 'aus_f_mid_12', delivery: 'screaming at the people around her, frantic' }],
      ['Belt it, mate! Belt it in the face!', { voice: 'aus_m_young_3', emotion: 'furious', delivery: 'screaming advice, fists clenched, broad Brisbane' }],
      ['Ohhh, no! No, no, no, no, NO!', { voice: 'aus_f_young_4', delivery: 'a rising wail, can\'t look, can\'t look away' }],
      ["Strewth! It's got him by the leg!", { voice: 'aus_m_old_2', tgt: 'm', delivery: `${OLD}, aghast` }],
      ["Strewth! It's got her by the leg!", { voice: 'aus_f_old', tgt: 'f', delivery: 'a weathered old Brisbane local, aghast' }],
    ] },
  freed: { cat: 'Bull sharks', emotion: 'excited', intensity: 1.0, range: 100, prio: 1, cd: 8,
    when: 'You punch the bull shark off you (or on the nose as it charges) and it turns tail.',
    path: 'src/water/index.js updateSharks / punch (freed, or a charge punched away) -> sharkVoice.say("freed")',
    lines: [
      ['He punched it! He actually punched a bull shark!', { voice: 'aus_m_young', tgt: 'm', delivery: 'screaming with disbelief and delight' }],
      ['She punched it! She actually punched a bull shark!', { voice: 'aus_f_young_2', tgt: 'f', delivery: 'screaming with disbelief and delight' }],
      ['Good on ya, mate! Now get OUT!', { voice: 'aus_m_mid_3', delivery: 'cheering, then dead serious' }],
      ['What a legend! Now get out of the bloody water!', { voice: 'aus_f_mid_6', delivery: 'cheering, laughing with relief' }],
      ['Fair dinkum, he decked a shark!', { voice: 'aus_m_old_3', tgt: 'm', delivery: `${OLD}, delighted, slapping his knee` }],
      ['Fair dinkum, she decked a shark!', { voice: 'aus_f_old_2', tgt: 'f', delivery: 'a nan on the riverwalk, delighted, clapping' }],
    ] },
  urge: { cat: 'Bull sharks', emotion: 'stressed', intensity: 1.0, range: 100, prio: 1, cd: 8,
    when: 'The bull shark lets go of you (for now) and you are still in the water.',
    path: 'src/water/index.js updateSharks (release) -> sharkVoice.say("urge")',
    lines: [
      ["It's let go! Swim for the bank!", { voice: 'aus_f_mid_5', delivery: 'urgent, leaning over the railing' }],
      ['To the pontoon, mate! The pontoon!', { voice: 'aus_m_mid_4', delivery: 'pointing, bellowing directions' }],
      ['Get out, get out, GET OUT!', { voice: 'aus_f_young_3', emotion: 'afraid', delivery: 'a rising scream' }],
      ["It's comin' round again, ya galah! MOVE!", { voice: 'aus_m_mid_9', emotion: 'furious', delivery: 'roaring, beside himself' }],
    ] },
  peel: { cat: 'Bull sharks', emotion: 'stressed', intensity: 0.85, range: 100, prio: 2, cd: 12,
    when: 'You swim out of the shark water and the bull shark gives up and sinks away.',
    path: 'src/water/index.js updateSharks (peel) -> sharkVoice.say("peel")',
    lines: [
      ["It's turnin' back! Keep swimmin'!", { voice: 'aus_m_mid_5', emotion: 'excited', delivery: 'urgent hope, cheering you on' }],
      ["It's gone... I think it's gone.", { voice: 'aus_f_mid_13', emotion: 'afraid', intensity: 0.6, delivery: 'breathless, shaky relief' }],
      ["Phew. It's lost interest. Lucky bugger.", { voice: 'aus_m_old_4', emotion: 'tired', intensity: 0.7, delivery: 'a weary old fisho, exhaling, broad Queensland' }],
      ["It's sunk back down! Don't stop, mate!", { voice: 'aus_f_mid_14', delivery: 'urgent, still pointing at the water' }],
    ] },
  escape: { cat: 'Bull sharks', emotion: 'deadpan', intensity: 0.85, range: 60, prio: 1, cd: 30,
    when: 'You climb out of the river after a bull shark went for you.',
    path: 'src/water/index.js startClimb (after an attack) -> sharkVoice.say("escape")',
    lines: [
      ['Told ya, mate. Bull sharks. Every time.', { voice: 'aus_m_old_4', delivery: 'a weathered old fisho, utterly unimpressed, broad Queensland' }],
      ["You're bleedin' on the footpath, ya galah.", { voice: 'aus_f_mid_11', delivery: 'dry as a bone, stepping round you' }],
      ["Mate, you're lucky you've still got legs.", { voice: 'aus_m_mid_2', emotion: 'teasing', delivery: 'grinning, shaking his head' }],
      ["That's the Brisbane River for ya. Welcome to Brissie.", { voice: 'aus_f_old_3', delivery: 'a nan, wry, not a bit surprised' }],
      ["Right. Who's ringin' the ambos? ...Not it.", { voice: 'aus_m_young_2', emotion: 'teasing', delivery: 'comedic, backing away' }],
      ["Ya right, mate? Ya don't look right.", { voice: 'aus_f_mid_9', emotion: 'stressed', intensity: 0.75, delivery: 'concerned and a bit queasy' }],
    ] },
  dead: { cat: 'Bull sharks', emotion: 'deadpan', intensity: 0.8, range: 80, prio: 2, cd: 30,
    when: 'A bull shark got you: you die in the river.',
    path: 'src/water/index.js updateSharks (died with a shark on you) -> sharkVoice.say("dead")',
    lines: [
      ['Told ya. Bull sharks. Every time.', { voice: 'aus_m_old_3', delivery: `${OLD}, sombre, shaking his head` }],
      ["Oh, that's not good. Someone ring his mum.", { voice: 'aus_f_mid_10', emotion: 'horror', intensity: 0.7, tgt: 'm', delivery: 'quiet and shocked' }],
      ["Oh, that's not good. Someone ring her mum.", { voice: 'aus_m_mid_6', emotion: 'horror', intensity: 0.7, tgt: 'f', delivery: 'quiet and shocked' }],
      ['Every year. Every bloody year.', { voice: 'aus_m_old_2', emotion: 'tired', delivery: `${OLD}, weary, sighing` }],
      // (a woman on the bank about a woman in the water: so a woman onlooker never gets a man's voice - src/npc/voicematch.js)
      ['Oh no. Oh, no, no. Someone call her family.', { voice: 'aus_f_old_2', emotion: 'horror', intensity: 0.75, tgt: 'f', delivery: 'quiet and shocked, a hand over her mouth' }],
    ] },
  ambient: { cat: 'Bull sharks', emotion: 'curious', intensity: 0.8, range: 60, prio: 2, cd: 45,
    when: 'You got out of the water (the bank, a jet ski, a ferry) while the bull sharks were circling you: someone points at the fins.',
    path: 'src/water/index.js updateSharks (out of the water before they had a go) -> sharkVoice.say("ambient")',
    lines: [
      ['Look! Out there! Is that a bull shark?', { voice: 'aus_f_young', emotion: 'excited', delivery: 'pointing, thrilled and a bit scared' }],
      ["There's one. Told ya they're in here, Kev.", { voice: 'aus_f_old', emotion: 'deadpan', delivery: 'a nan, smug, nudging her husband' }],
      ['And people still swim in this. Unbelievable.', { voice: 'aus_m_mid_8', emotion: 'deadpan', delivery: 'muttering, arms folded' }],
      ['Bull shark, mate. They come right up the river.', { voice: 'aus_m_old', delivery: `${OLD} explaining to a tourist, casual` }],
    ] },
  ferry: { cat: 'Bull sharks', who: 'Ferry passenger', emotion: 'horror', intensity: 1.0, range: 90, prio: 2, cd: 20,
    when: 'A ferry goes past while a bull shark is after you: a passenger at the rail sees it.',
    path: 'src/water/index.js updateSharks (spot / bite, a ferry nearer than anyone on the bank) -> sharkVoice.say("spot" | "bite", { ferry })',
    lines: [
      ["Skipper! There's a bloke in the water with a shark!", { voice: 'aus_f_mid_3', tgt: 'm', delivery: `${FERRY}: panicked` }],
      ["Skipper! There's a girl in the water with a shark!", { voice: 'aus_m_mid_7', tgt: 'f', delivery: `${FERRY}: panicked` }],
      ['Everyone look! Off the side! A shark!', { voice: 'aus_m_mid_4', emotion: 'excited', delivery: `${FERRY}: thrilled and horrified` }],
      ["I'm filming this. Oh my God, I'm filming this.", { voice: 'aus_f_young_2', emotion: 'excited', delivery: 'a ferry passenger, phone up, breathless and giddy' }],
      ['Why is there a man swimmin\' next to the ferry?!', { voice: 'aus_f_old_2', tgt: 'm', delivery: `${FERRY}: an outraged nan` }],
    ] },
};

// ---------------------------------------------------------------- the lines, flattened (id: '<bank>.<n>')
const isF = v => /_f(_|$)/.test(v);
const label = v => (/_old/.test(v) ? (isF(v) ? 'Old lady on the bank' : 'Old bloke on the bank') : isF(v) ? 'Woman on the bank' : 'Bloke on the bank');
export const SHARK_LINES = {};
const BYBANK = {};
for (const [bank, B] of Object.entries(SHARK_BANKS)) {
  BYBANK[bank] = B.lines.map((x, i) => {
    const [text, o = {}] = Array.isArray(x) ? x : [x];
    const v = o.voice || B.voice || 'aus_m_mid';
    const L = { id: `${bank}.${i + 1}`, bank, text, who: o.who || B.who || label(v), voices: [v], emotion: o.emotion || B.emotion || 'neutral',
      intensity: o.intensity ?? B.intensity ?? 0.8, delivery: o.delivery ?? B.delivery ?? '', range: o.range ?? B.range ?? 60, cat: B.cat,
      situation: B.when, path: B.path, prio: B.prio || 2, tgt: o.tgt || null };
    SHARK_LINES[L.id] = L;
    return L;
  });
}

/** the onlookers' voice for the bull sharks: see the header */
export function createSharkVoice(ctx) {
  let clock = 0, last = -1e9;
  const next = {};                         // bank -> clock when it may speak again
  const bags = {};                         // bank|gender|target -> ids left in this round
  const lastId = {};
  const stats = { said: 0, voiced: 0, cooled: 0, byBank: {} };
  const GAP = 3.2;                         // s between any two of these lines (the bite cuts in sooner)
  function pick(bank, female, pf) {
    const pool = BYBANK[bank]; if (!pool) return null;
    const key = bank + '|' + (female == null ? 'a' : female ? 'f' : 'm') + '|' + (pf ? 'f' : 'm');
    const ok = L => (!L.tgt || L.tgt === (pf ? 'f' : 'm'));
    let cand = pool.filter(ok);
    if (female != null) { const g = cand.filter(L => isF(L.voices[0]) === !!female); if (g.length) cand = g; }
    if (!cand.length) return null;
    let bag = bags[key];
    if (!bag || !bag.length) {             // a new round, shuffled; not the one just said first
      bag = bags[key] = cand.map(L => L.id);
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = bag[i]; bag[i] = bag[j]; bag[j] = t; }
      if (bag.length > 1 && bag[bag.length - 1] === lastId[bank]) { const t = bag[0]; bag[0] = bag[bag.length - 1]; bag[bag.length - 1] = t; }
    }
    const id = bag.pop();
    lastId[bank] = id;
    return SHARK_LINES[id];
  }
  /** may this bank speak now (its cooldown, the gap since the last line)? */
  function can(bank) {
    const gap = bank === 'bite' ? 0.6 : bank === 'freed' ? 1.2 : GAP;   // (the bite cuts in: it's the moment)
    return !!SHARK_BANKS[bank] && clock >= (next[bank] ?? -1e9) && clock - last >= gap;
  }
  /** say a line of a bank at a spot; -> the line or null (cooling down) */
  function say(bank, o = {}, pf = false) {
    const B = SHARK_BANKS[bank]; if (!B) return null;
    if (!can(bank)) { stats.cooled++; return null; }
    const useBank = o.ferry && (bank === 'spot' || bank === 'bite' || bank === 'mock') ? 'ferry' : bank;
    if (useBank === 'ferry' && clock < (next.ferry ?? -1e9)) { stats.cooled++; return null; }
    const L = pick(useBank, o.female, pf);
    if (!L) return null;
    next[bank] = clock + (B.cd || 10); if (useBank !== bank) next.ferry = clock + (SHARK_BANKS.ferry.cd || 20);
    last = clock;
    stats.said++; stats.byBank[bank] = (stats.byBank[bank] || 0) + 1;
    const p = o.follow ? o.follow() : o.x != null ? { x: o.x, z: o.z } : null;
    const secs = Math.min(4.8, Math.max(1.8, 1.1 + L.text.length * 0.055));
    ctx.subtitle?.(`${L.who}: "${L.text}"`, secs, false, null, { key: 'water:shark:' + (o.key || L.who) });
    const sfx = ctx.sfx;
    if (sfx?.say) {
      stats.voiced++;
      const voice = L.voices[0];
      sfx.say(L.text, { voice, emotion: L.emotion, intensity: L.intensity, delivery: L.delivery, who: L.who, range: L.range, shout: L.range > 40,
        key: 'water:shark:' + (o.key || L.who.toLowerCase()), ...(p ? { x: p.x, z: p.z } : {}), ...(o.follow ? { follow: o.follow } : {}),
        alog: { who: L.who, voice_id: voice, category: L.cat, situation: L.bank, id: 'sharks:' + L.id } });
    }
    return L;
  }
  return {
    say, can, stats,
    update(dt) { clock += dt; },
    /** (tests) every cooldown off */
    reset() { for (const k in next) delete next[k]; last = -1e9; },
    get clock() { return clock; },
  };
}
