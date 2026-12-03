// The screams' new versions (2026-10-18 variety pass, src/variety.js): real screams in the crowd's native en-au voices,
// played by src/voices.js scream() (a crash, a bus hijack, a ferry) alongside its original eight. No imports: src/voices.js
// and tools/build_variety.mjs both read it. Each recorded with its emotion and delivery (data/variety_2026.json).
// [text, voice, emotion, delivery]
export const SCREAM_VARIANTS = [
  ['Oh my God! Oh my God!', 'aus_f_mid_7', 'horror', 'a woman screaming in shock, hands over her mouth'],
  ['Somebody call an ambulance!', 'aus_m_mid_6', 'horror', 'a man yelling for help, frantic'],
  ['No, no, no, no!', 'aus_f_young_3', 'afraid', 'a young woman screaming, panicking'],
  ['Holy shit!', 'aus_m_young_3', 'horror', 'a young bloke shouting in disbelief'],
  ['Get back! Get back!', 'aus_m_mid_8', 'afraid', 'a man shouting a warning, terrified'],
  ['Aaaaah! Help!', 'aus_f_mid_9', 'afraid', 'a woman shrieking'],
  ['What the hell?!', 'aus_m_old_3', 'horror', 'an older man, shocked and outraged'],
  ['Oh Jesus, is he okay?!', 'aus_f_old_2', 'horror', 'an older woman, horrified and worried'],
  ['Woah woah woah!', 'aus_m_young_4', 'afraid', 'a young man yelling, jumping back'],
  ['Call Triple Zero!', 'aus_f_mid_5', 'horror', 'a woman yelling urgently'],
  ['Move! Move!', 'aus_m_mid_4', 'afraid', 'a man screaming at people to get clear'],
  ['Oh my God, the poor thing!', 'aus_f_mid_12', 'horror', 'a woman gasping, horrified'],
  ['Aargh!', 'aus_m_mid_9', 'afraid', 'a man screaming, short and sharp'],
  ['Eeeek!', 'aus_f_young_2', 'afraid', 'a young woman squealing in fright'],
  ['Crikey!', 'aus_m_old_4', 'horror', 'an old Queenslander, shocked'],
  ['Mum! Mum!', 'aus_f_young_4', 'afraid', 'a young woman crying out, frightened'],
];
