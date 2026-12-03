// What people say when they cop one of your street weapons (src/weapons.js): a thong, a shoe, the cricket bat, the
// boomerang (2026-10-24, the owner: "each weapon its own voice lines ... funny, over-the-top Aussie reactions"; then
// police, SERT, eshays and Mick in their own voices). And the people about: a laugh, or "Oi! Leave him alone!".
//
// Each line is RECORDED in its own voice with its own emotion and delivery, exactly like the bin chicken lines
// (src/wildlife/ibis_lines.js, data/ibis_lines_2026.json): voice + emotion + delivery + text is the speech-cache key.
//
//   node tools/build_weapon_lines.mjs          -> data/weapon_lines_2026.json (every render)
//   python -m ai.tools.pregen_lines --only weapons --jobs 1 --rpm 20     records them (resumable, one at a time)
//   python tools/check_weapon_voices.py        the Whisper check
//
// Until recorded a line plays as its subtitle with the game's usual fallback. Recorded lines are fetched on demand.
//
// Use (src/hit_react.js, the shared hit-reaction hook):
//   const voice = createWeaponVoice(ctx)          ctx: { subtitle, sfx }
//   voice.say(bank, { x, z, female, weapon (lines about one weapon only for it), key }) -> the line said, or null (cooling down)
//   bank: `${who}_${weapon}` (who: ped cop eshay; weapon: thong shoe bat boomerang), 'sert', 'mick', 'by_laugh', 'by_oi'
//   voice.update(dt)

// ---------------------------------------------------------------- how they sound
const M = ['aus_m_mid_2', 'aus_m_young_3', 'aus_m_old_2', 'tradie_m', 'aus_m_mid_6', 'aus_m_young_4', 'aus_m_mid_8', 'aus_m_old_3'];
const F = ['aus_f_mid_3', 'aus_f_young_2', 'aus_f_old', 'aus_f_mid_7', 'aus_f_young_4', 'aus_f_mid_11', 'aus_f_old_3', 'aus_f_mid_5'];
const COP = ['police_m', 'police_f'];
const ESH = ['eshay_m', 'eshay_m_2', 'eshay_m_3'];
const HIT = 'just got hit by something the player threw or swung, over-the-top comic outrage and pain, broad Brisbane';
const COPD = 'a Queensland police officer who just got hit by the player, outraged, then all business, broad Brisbane';
const ESHD = 'a Brisbane eshay who just copped one from the player, outraged and mouthy, nasal, fast';
const BYL = 'a passer-by who just watched someone get hit by a flying thong or a cricket bat, can\'t stop laughing';
const BYO = 'a passer-by who just watched someone get hit, stepping in, protective and outraged, broad Brisbane';
// alternate voices down the list: a man's, a woman's (every bank has both)
const mf = (lines, emo) => lines.map((t, i) => [t, { voice: i % 2 ? F[(i >> 1) % F.length] : M[(i >> 1) % M.length], ...(emo ? { emotion: emo[i % emo.length] } : {}) }]);
const cops = lines => lines.map((t, i) => [t, { voice: COP[i % 2] }]);
const esh = lines => lines.map((t, i) => [t, { voice: ESH[i % 3] }]);
const PAIN = ['pain', 'furious', 'shocked'];

// bank: { cat, who, emotion, intensity, delivery, range (m), prio, cd (s), when, path, lines: [text | [text, { voice, emotion }]] }
export const WEAPON_BANKS = {
  ped_thong: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 30, prio: 1, cd: 1.5, delivery: `${HIT}: a rubber thong just slapped them`,
    when: 'A passer-by just got slapped by a thong you threw.', path: 'src/hit_react.js react(ped, thong)',
    lines: mf(['Did you just THONG me?!', 'Ow! Did someone just throw a thong at me?!', "Argh! Right in the face! With a THONG!", "Are you serious?! I've been thonged!",
      "Ow! That's somebody's footwear!", 'Who throws a thong?! Who DOES that?!', "Oi! That's assault with a deadly flip-flop!", "Ow! It's still warm! Ew! It's still WARM!",
      'You just thonged me in broad daylight!', "Argh! That's the most Brisbane thing that's ever happened to me!", "Ow! Go put your shoe back on, ya feral!", 'A THONG?! I got hit by a THONG?!',
      "Ow! There's a footprint on my face now!", "Oi! Keep your thongs on your feet, ya grub!", "Argh! It's got sand in it!", "Ow! Mate! That's not what thongs are for!"], PAIN) },
  ped_shoe: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 30, prio: 1, cd: 1.5, delivery: `${HIT}: a sneaker just hit them`,
    when: 'A passer-by just got hit by a shoe you threw.', path: 'src/hit_react.js react(ped, shoe)',
    lines: mf(['Ow! Did you just throw a SHOE at me?!', 'Argh! A runner! Right in the head!', "Ow! What is this, a press conference?!", "Oi! That shoe stinks! It STINKS!",
      'Who throws a shoe?! Honestly!', "Ow! There's a sock still in it!", "Argh! Size ten, right in the noggin!", 'You just shoed me! Is that even a word?!',
      "Ow! Mate, you're walkin' round with one shoe now!", "Oi! I'm not a lost and found!", 'Argh! That had laces! The laces got me!', "Ow! What did I ever do to you?!",
      'Are you kidding?! A whole shoe?!', "Ow! It's still got gum on the bottom!", 'Oi! Put your shoe back on, ya weirdo!', "Argh! I've been hit by a sneaker!"], PAIN) },
  ped_bat: { cat: 'Weapons', emotion: 'pain', intensity: 1.0, range: 35, prio: 1, cd: 1.5, delivery: `${HIT}: a cricket bat just whacked them, a big yelp`,
    when: 'A passer-by just got whacked with your cricket bat.', path: 'src/hit_react.js react(ped, bat)',
    lines: mf(['Howzat?! OW!', "OW! That's a cricket bat! That's a CRICKET BAT!", "Argh! I'm not the ball, ya muppet!", 'Ow! Out! I am OUT!',
      "OWW! Who brings a cricket bat to the city?!", "Argh! That's a six! Right outta the park!", "Ow! Me ribs! Not the ribs!", "Oi! This isn't the Gabba, mate!",
      'OW! Clean bowled! Clean bowled me!', "Argh! That's gonna leave a willow-shaped bruise!", 'Ow! Leg before wicket, ya mongrel!', "OWW! You've hit me for four!",
      "Argh! I didn't even pad up!", 'Ow! Not out! I am NOT out!', "Oi! Save it for the backyard Test!", 'OW! That one had some follow-through!'], PAIN) },
  ped_boomerang: { cat: 'Weapons', emotion: 'shocked', intensity: 1.0, range: 30, prio: 1, cd: 1.5, delivery: `${HIT}: a boomerang came out of nowhere and clipped them`,
    when: 'A passer-by just got clipped by your boomerang, on its way out or on its way back.', path: 'src/hit_react.js react(ped, boomerang)',
    lines: mf(["Ow! Where'd that come from?!", 'Argh! A boomerang?! In the CBD?!', "Ow! It came BACK! Why did it come back?!", 'What the?! That thing turned around!',
      "Argh! I just got hit by a boomerang!", "Ow! It's coming round again! Duck!", "Oi! Who's throwing boomerangs?!", "Ow! It hit me on the way back! Twice!",
      "Argh! That's a weapon, that is!", "Ow! I didn't even see it coming!", 'What was that?! A bird?! A plane?! OW!', "Ow! You're supposed to catch it, ya galah!",
      "Argh! Right in the back of the head!", "Oi! Throw it at a tree, not me!", 'Ow! Did a boomerang just hit me?!', "Argh! It's the world's worst return!"], ['shocked', 'pain', 'furious']) },
  // ------------------------------------------------ the police: outrage, then all business (they come at you)
  cop_thong: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 40, prio: 1, cd: 2, delivery: `${COPD}: hit by a thong`,
    when: 'A police officer just got slapped by a thong you threw.', path: 'src/hit_react.js react(cop, thong)',
    lines: cops(['Assaulting an officer with a THONG?!', "Did you just thong a police officer?!", "Right! That's assault police, footwear and all!", 'A thong! To a copper! You are nicked!',
      "Oi! That's a uniform you just thonged!", "Put the other one down! Down, now!", "Unbelievable! You're under arrest, Cinderella!", "That's evidence now, that thong!",
      "Hands where I can see 'em! And your feet!", 'Thonging the police! In my own city!']) },
  cop_shoe: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 40, prio: 1, cd: 2, delivery: `${COPD}: hit by a shoe`,
    when: 'A police officer just got hit by a shoe you threw.', path: 'src/hit_react.js react(cop, shoe)',
    lines: cops(['A shoe?! You threw a shoe at the police?!', "That's assault police! With a runner!", "Right, you've lost a shoe and your freedom!", 'Get on the ground! One shoe and all!',
      "You're nicked, mate! Shoe's in evidence!", "Did you just shoe a copper?!", 'Oi! Hands up! Both of them, and the shoe!', "That's it! You're coming with me!",
      'Assault police with a sneaker! Unreal!', "You're hopping to the watch house, mate!"]) },
  cop_bat: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 45, prio: 1, cd: 2, delivery: `${COPD}: whacked with a cricket bat, pain then fury`,
    when: 'A police officer just got whacked with your cricket bat.', path: 'src/hit_react.js react(cop, bat)',
    lines: cops(["That's a cricket bat to a copper, mate, you're nicked!", 'ARGH! Drop the bat! Drop it NOW!', 'Ow! Assault police with a weapon! All units!', "You're out, mate! Out and under arrest!",
      "Howzat?! That's ten years, that is!", 'Drop the willow! On the ground!', "Argh! Officer down! Hit with a cricket bat!", "That's assault police! Put the bat down!",
      "Ow! You've just bowled yourself into the watch house!", 'Back up! I need back up! He has a cricket bat!']) },
  cop_boomerang: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 40, prio: 1, cd: 2, delivery: `${COPD}: clipped by a boomerang`,
    when: 'A police officer just got clipped by your boomerang.', path: 'src/hit_react.js react(cop, boomerang)',
    lines: cops(['Ow! A boomerang?! At the police?!', "That's assault police! And it came back for seconds!", "Right! You're nicked, boomerang and all!", 'Drop the boomerang! Drop it!',
      "Who throws a boomerang at a copper?!", 'Ow! It got me on the way back! Unbelievable!', "That's a weapon! You're under arrest!", 'On the ground! And keep that thing still!',
      "Oi! That's assault police, mate!", 'Ow! Everything in this city wants to hurt me!']) },
  // ------------------------------------------------ the eshays: mouthy, 'lad', 'brah', 'ya dog'
  eshay_thong: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 35, prio: 1, cd: 2, delivery: `${ESHD}: hit by a thong`,
    when: 'An eshay just got slapped by a thong you threw.', path: 'src/hit_react.js react(eshay, thong)',
    lines: esh(['Ay! You thonged me, eshay!', "Oi! Did you just thong me, ya dog?!", 'Ay brah! Not the face! Not the TNs!', "You're cooked, lad! Proper cooked!",
      "Eshay! He thonged me, boys! Get him!", "Ay, I'm gonna wear that thong, ya dog!"]) },
  eshay_shoe: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 35, prio: 1, cd: 2, delivery: `${ESHD}: hit by a shoe`,
    when: 'An eshay just got hit by a shoe you threw.', path: 'src/hit_react.js react(eshay, shoe)',
    lines: esh(["Ay! Who's throwin' shoes, ya dog?!", 'Oi brah! That shoe was fake! Fake!', "Eshay! I'm keepin' the shoe, lad!", "You're cooked, ya dog! Square up!",
      'Ay! Them shoes are bottom shelf, brah!', 'Oi! Get him, boys! He shoed me!']) },
  eshay_bat: { cat: 'Weapons', emotion: 'pain', intensity: 1.0, range: 40, prio: 1, cd: 2, delivery: `${ESHD}: whacked with a cricket bat`,
    when: 'An eshay just got whacked with your cricket bat.', path: 'src/hit_react.js react(eshay, bat)',
    lines: esh(['ARGH! Ay! A cricket bat, ya dog?!', "Oi! That's not fair, brah! That's a bat!", 'Ow! Me bum bag! Ya hit me bum bag!', "Eshay! He's got a bat, boys! Run!",
      "Ay, you're dead, lad! Dead!", 'Argh! Howzat me arse, ya dog!']) },
  eshay_boomerang: { cat: 'Weapons', emotion: 'shocked', intensity: 1.0, range: 35, prio: 1, cd: 2, delivery: `${ESHD}: clipped by a boomerang`,
    when: 'An eshay just got clipped by your boomerang.', path: 'src/hit_react.js react(eshay, boomerang)',
    lines: esh(["Ay! What was that, brah?!", 'Oi! A boomerang, ya dog?! Who does that?!', "Eshay! It came back! It came BACK!", "Ay! That's cooked, that is! Proper cooked!",
      "Oi! Where'd that come from, lad?!", 'Ay boys! Duck! It turns around!']) },
  // ------------------------------------------------ SERT: clipped, then the training kicks in
  sert: { cat: 'Weapons', emotion: 'angry', intensity: 0.95, range: 45, prio: 1, cd: 3, delivery: 'a Queensland police SERT operator hit by a thrown or swung object, clipped and furious, tactical, radio-calm then shouting',
    when: 'A SERT operator just got hit by one of your weapons.', path: 'src/hit_react.js react(sert, any)',
    lines: cops(["Contact! I've been hit! Suspect is armed with a thong!", 'Hit! Hit! Suspect has a cricket bat!', "Taking projectiles! It's a boomerang!", 'Drop it! Drop it now or we will fire!',
      'Suspect is throwing footwear! Engage!', "That's it! Stop resisting! On the ground!", "I'm hit! Shoe to the visor!", 'Armed offender! Weapon is a cricket bat! Move in!']) },
  // ------------------------------------------------ Mick: a grumpy 52-year-old tradie (src/npcai.js)
  mick: { cat: 'Weapons', emotion: 'furious', intensity: 1.0, range: 35, prio: 1, cd: 3, delivery: 'Mick, a grumpy 52-year-old Brisbane tradie in hi-vis, just hit by something the player threw or swung, gravelly outrage',
    when: 'Mick just got hit by one of your weapons.', path: 'src/hit_react.js react(mick, any)',
    lines: [['Oi! Thirty years on the tools and THIS is how I go?!', { voice: 'mick_aus_01' }], ["Ow! Me back! I've only just got me back right!", { voice: 'mick_aus_01' }],
      ['Are you serious?! I was on smoko!', { voice: 'mick_aus_01' }], ["You do that again and you'll be wearin' it, ya galah!", { voice: 'mick_aus_01' }],
      ["Argh! I'm puttin' in a WorkCover claim! Against YOU!", { voice: 'mick_aus_01' }], ['Oi! Kids these days! No respect!', { voice: 'mick_aus_01' }],
      ["Right. Right! That's it. Come here!", { voice: 'mick_aus_01' }], ["Ow! I'm wearin' hi-vis! You can't miss me and you STILL hit me!", { voice: 'mick_aus_01' }]] },
  // ------------------------------------------------ the people about
  by_laugh: { cat: 'Weapons', emotion: 'laughing', intensity: 1.0, range: 40, prio: 2, cd: 10, delivery: BYL,
    when: 'A passer-by watched someone get hit by one of your weapons: they lose it.', path: 'src/hit_react.js react -> by_laugh',
    lines: [['Ha! He got thonged! Right in the face!', { voice: 'aus_m_young_2', only: 'thong' }], ['Hahaha! Did you see that?! Classic!', { voice: 'aus_f_young_3' }],
      ["Oh, that's going on the group chat!", { voice: 'aus_f_mid_9' }], ['Ha! Howzat!', { voice: 'aus_m_mid_5', only: 'bat' }],
      ["Hahaha! Oh, I can't breathe!", { voice: 'aus_f_mid_2' }], ['Ha! Only in Brisbane!', { voice: 'aus_m_old_4', delivery: `${BYL}: a short laugh, then each word clear: only in Brisbane` }],
      ['Hahaha! It came back and got him again!', { voice: 'aus_m_young', only: 'boomerang' }], ['Oh my God! Did that really just happen?!', { voice: 'v26_intl_co_f' }],
      ['Ha! Bro, that was so funny!', { voice: 'v26_intl_kr_m' }], ['Hahaha! Right in the head!', { voice: 'v26_tourist_jp', delivery: `${BYL}: a giggle, then the words clearly: right in the head` }],
      ["Ha! Someone get that on video!", { voice: 'v26_student_in' }], ["Oh, that's gold! Pure gold!", { voice: 'aus_f_old_2' }]] },
  by_oi: { cat: 'Weapons', emotion: 'angry', intensity: 0.95, range: 40, prio: 2, cd: 14, delivery: BYO,
    when: 'A passer-by watched you hit someone: they step in and tell you off.', path: 'src/hit_react.js react -> by_oi',
    lines: [['Oi! Leave him alone!', { voice: 'aus_f_mid_4' }], ['Oi! Pick on someone your own size!', { voice: 'aus_m_mid_3' }],
      ["Hey! What's wrong with you?!", { voice: 'aus_f_young' }], ["Oi! I'm calling the cops!", { voice: 'aus_m_old' }],
      ['Leave them alone, ya bully!', { voice: 'aus_f_old' }], ["Oi! Knock it off, mate!", { voice: 'tradie_m_2' }],
      ['Hey! Stop that! Somebody stop him!', { voice: 'v26_intl_co_m' }], ["What are you doing?! That's not okay!", { voice: 'v26_intl_kr_f' }],
      ['Oi! Put it down, ya grub!', { voice: 'aus_m_young_4' }], ['Hey! Are you alright, love?', { voice: 'aus_f_mid_13' }]] },
};
export const WEAPON_KINDS = ['thong', 'shoe', 'bat', 'boomerang'];

// ---------------------------------------------------------------- the lines, flattened (id: '<bank>.<n>')
const isF = v => /_f(_|\d|$)/.test(v) || /_(jp|f)$/.test(v);
const label = v => (/^police/.test(v) ? 'Officer' : /^eshay/.test(v) ? 'Eshay' : v === 'mick_aus_01' ? 'Mick' : /^aus_m_old|^aus_f_old/.test(v) ? (isF(v) ? 'Old lady' : 'Old bloke') : isF(v) ? 'Woman' : 'Bloke');
export const WEAPON_LINES = {};
const BYBANK = {};
for (const [bank, B] of Object.entries(WEAPON_BANKS)) {
  BYBANK[bank] = B.lines.map((x, i) => {
    const [text, o = {}] = Array.isArray(x) ? x : [x];
    const v = o.voice || 'aus_m_mid';
    const L = { id: `${bank}.${i + 1}`, bank, text, who: o.who || label(v), voices: [v], emotion: o.emotion || B.emotion || 'angry',
      intensity: o.intensity ?? B.intensity ?? 0.9, delivery: o.delivery ?? B.delivery ?? HIT, range: o.range ?? B.range ?? 30,
      cat: B.cat, situation: B.when, path: B.path, prio: B.prio || 2, only: o.only || null };   // (only: said about that weapon alone)
    WEAPON_LINES[L.id] = L;
    return L;
  });
}
export { isF as isFemaleVoice };

/** the voices of the weapon hits: see the header */
export function createWeaponVoice(ctx) {
  let clock = 0, last = -1e9;
  const next = {}, bags = {}, lastId = {};
  const stats = { said: 0, voiced: 0, cooled: 0, byBank: {} };
  const GAP = 0.9;
  function pick(bank, female, weapon) {
    const pool = BYBANK[bank]; if (!pool) return null;
    const key = bank + '|' + (female == null ? 'a' : female ? 'f' : 'm') + '|' + (weapon || '-');
    let cand = pool.filter(L => !L.only || L.only === weapon);
    if (female != null) { const g = cand.filter(L => isF(L.voices[0]) === !!female); if (g.length) cand = g; }
    let bag = bags[key];
    if (!bag || !bag.length) {
      bag = bags[key] = cand.map(L => L.id);
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = bag[i]; bag[i] = bag[j]; bag[j] = t; }
      if (bag.length > 1 && bag[bag.length - 1] === lastId[bank]) { const t = bag[0]; bag[0] = bag[bag.length - 1]; bag[bag.length - 1] = t; }
    }
    const id = bag.pop();
    lastId[bank] = id;
    return WEAPON_LINES[id];
  }
  function can(bank) { return !!WEAPON_BANKS[bank] && clock >= (next[bank] ?? -1e9) && clock - last >= GAP; }
  function say(bank, o = {}) {
    const B = WEAPON_BANKS[bank]; if (!B) return null;
    if (!can(bank)) { stats.cooled++; return null; }
    const L = pick(bank, o.female, o.weapon);
    if (!L) return null;
    next[bank] = clock + (B.cd || 2); last = clock;
    stats.said++; stats.byBank[bank] = (stats.byBank[bank] || 0) + 1;
    const secs = Math.min(4.2, Math.max(1.6, 1.0 + L.text.length * 0.055));
    ctx.subtitle?.(`${L.who}: "${L.text}"`, secs, false, null, { key: 'weapon:' + (o.key || bank) });
    const sfx = ctx.sfx;
    if (sfx?.say) {
      stats.voiced++;
      const voice = L.voices[0];
      sfx.say(L.text, { voice, emotion: L.emotion, intensity: L.intensity, delivery: L.delivery, who: L.who, range: L.range, shout: true,
        key: 'weapon:' + (o.key || L.who.toLowerCase()), ...(o.x != null ? { x: o.x, z: o.z } : {}),
        alog: { who: L.who, voice_id: voice, category: L.cat, situation: L.bank, id: 'weapon:' + L.id } });
    }
    return L;
  }
  return { say, can, stats, update(dt) { clock += dt; }, get clock() { return clock; } };
}
