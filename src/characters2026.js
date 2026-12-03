// The 2026 characters (docs/DIALOGUE_UPDATED_2026.md "Conversation sequences — 2026 expansion", the Personality roster):
// who they are, what they look like, the voice and ACCENT they speak in, when they're out and which ordered sequences
// they play. Pure data + small helpers, no three.js (tools/test_characters.mjs reads it in Node); src/characters2026_world.js
// puts them in the city.
//
// THE RULES (from the doc, and the user's "accents matter a lot"):
//   - The accent / background goes in the VOICE DIRECTION (VOICES26[*].accent -> ai/data/voices.json accent ->
//     ai/models/tts_direction.py build_style), never in the words: no cartoon phonetic spelling, no broken English.
//   - Background is not personality: the personality (expressiveness, traits) is written the same way for everyone;
//     the accent field only says how they speak English.
//   - Looks: plausible everyday clothes for the role (a kebab-shop polo and apron, a rideshare driver's casual-smart, a
//     student's backpack and lanyard, a tourist's day pack, hat and phone for photos, a tradie's hi-vis, a bartender's black
//     shirt, a sausage-sizzle volunteer's apron, office wear for a commuter). Skin / hair follow the MakeHuman skin
//     families of src/crowdlook.js (look.skinGroup -> src/assets.js pickSkin). No stereotype props, no caricature.
//
// Voices: a stock Gemini voice + the accent direction for anyone with an accent of their own; a native en-au Gemini voice
// (the Australian accent built in) for the Brisbane-born and the Aussie characters. Each voice has a default
// expressiveness (their usual manner) and every sequence line its own emotion / intensity / delivery (DIRECTIONS).

// ------------------------------------------------------------------ voices (mirrored in ai/data/voices.json: tested)
// accent: how they speak English (the TTS direction says this first); who: age and role (no accent words);
// expressiveness: their usual manner; gemini_voice: native en-au voice (accent built in) or null; gemini_fallback: the
// stock Gemini voice (gender / age / timbre picked for the persona)
export const VOICES26 = {
  v26_kebab_owner: { persona: 'kebab_owner_lebanese_1', gender: 'male', age: 55, gemini_voice: 'ar-eg-podcaster-1', gemini_fallback: 'Sadachbia',
    accent: 'First-generation Lebanese-Australian man: a strong Lebanese Arabic-influenced accent in English, natural fluent grammar, not a caricature',
    who: 'a man in his mid fifties who runs a kebab shop', expressiveness: 'warm, loud and fast-talking, teasing' },
  v26_kebab_worker: { persona: 'kebab_worker_lebanese_2', gender: 'male', age: 26, gemini_voice: 'en-au-storyteller-2', gemini_fallback: 'Zubenelgenubi',
    accent: 'Brisbane-born Lebanese-Australian: an everyday Australian accent with a light Lebanese-Australian lilt, says the odd Arabic word naturally',
    who: 'a man in his twenties working the kebab shop counter', expressiveness: 'relaxed and sarcastic' },
  v26_rideshare_in: { persona: 'rideshare_indian_1', gender: 'male', age: 38, gemini_voice: null, gemini_fallback: 'Iapetus',
    accent: 'Indian English accent, moderate: an Indian-born man who has lived in Brisbane for years; fluent natural grammar, uses Australian words like mate and no worries easily',
    who: 'a rideshare driver in his late thirties', expressiveness: 'calm, intelligent and chatty' },
  v26_rideshare_co: { persona: 'rideshare_colombian_1', gender: 'male', age: 33, gemini_voice: null, gemini_fallback: 'Puck',
    accent: 'Colombian Spanish-influenced English accent, warm and musical, fluent natural grammar',
    who: 'a rideshare driver in his early thirties', expressiveness: 'friendly and energetic' },
  v26_rideshare_ph: { persona: 'rideshare_filipino_1', gender: 'female', age: 44, gemini_voice: null, gemini_fallback: 'Sulafat',
    accent: 'Filipino English accent, fluent and natural, with everyday Australian vocabulary',
    who: 'a rideshare driver in her mid forties', expressiveness: 'friendly and observant, dry humour' },
  v26_tourist_cn_f: { persona: 'tourist_chinese_1', gender: 'female', age: 42, gemini_voice: null, gemini_fallback: 'Kore',
    accent: 'Mandarin Chinese-accented English, a visitor from mainland China: clear, careful and natural, no broken English',
    who: 'a tourist in her early forties, travelling with her husband', expressiveness: 'curious and practical' },
  v26_tourist_cn_m: { persona: 'tourist_chinese_1', gender: 'male', age: 45, gemini_voice: null, gemini_fallback: 'Rasalgethi',
    accent: 'Mandarin Chinese-accented English, a visitor from mainland China: clear, careful and natural, no broken English',
    who: 'a tourist in his mid forties, travelling with his wife', expressiveness: 'patient and good-humoured' },
  v26_tourist_jp: { persona: 'tourist_japanese_1', gender: 'female', age: 31, gemini_voice: 'ja-jp-podcaster-1', gemini_fallback: 'Achernar',
    accent: 'Japanese-accented English, a visitor from Japan: polite, careful pronunciation, natural grammar',
    who: 'a tourist in her early thirties', expressiveness: 'polite and organised, a little overwhelmed by the heat' },
  v26_tourist_kr: { persona: 'tourist_korean_1', gender: 'female', age: 24, gemini_voice: 'ko-kr-podcaster-1', gemini_fallback: 'Laomedeia',
    accent: 'Korean-accented English, a young traveller from Seoul: fluent, casual, natural grammar',
    who: 'a young backpacker in her mid twenties who travels for the food', expressiveness: 'energetic and upbeat' },
  v26_local_vn: { persona: 'local_vietnamese_aus_1', gender: 'female', age: 27, gemini_voice: 'en-au-csagent-5', gemini_fallback: 'Leda',
    accent: 'Ordinary contemporary Brisbane Australian accent: a Brisbane-born Vietnamese-Australian woman from Inala',
    who: 'a Brisbane local in her late twenties', expressiveness: 'confident and funny' },
  v26_local_cn: { persona: 'local_chinese_aus_1', gender: 'male', age: 34, gemini_voice: 'en-au-podcaster-5', gemini_fallback: 'Zubenelgenubi',
    accent: 'Ordinary contemporary Brisbane Australian accent: a Brisbane-born Chinese-Australian man',
    who: 'a Brisbane local in his mid thirties, a foodie', expressiveness: 'dry humour, a little impatient' },
  v26_local_in: { persona: 'local_indian_aus_1', gender: 'female', age: 29, gemini_voice: 'en-au-podcaster-1', gemini_fallback: 'Callirrhoe',
    accent: 'Ordinary contemporary Brisbane Australian accent: a Brisbane-raised Indian-Australian woman',
    who: 'a Brisbane local in her late twenties', expressiveness: 'quick banter' },
  v26_student_co: { persona: 'student_colombian_1', gender: 'female', age: 23, gemini_voice: null, gemini_fallback: 'Autonoe',
    accent: 'Colombian Spanish-influenced English accent, a young international student from Bogota who has picked up Australian slang; fluent and natural',
    who: 'an international student in her early twenties', expressiveness: 'social and lively, always broke' },
  v26_student_in: { persona: 'student_indian_1', gender: 'male', age: 26, gemini_voice: 'en-in-podcaster-1', gemini_fallback: 'Sadaltager',
    accent: 'Indian English accent, clear and noticeable: an Indian international student doing a master\'s in IT; fluent natural grammar, uses Australian uni words',
    who: 'a postgrad student in his mid twenties', expressiveness: 'stressed but funny' },
  v26_student_cn: { persona: 'student_chinese_1', gender: 'female', age: 21, gemini_voice: null, gemini_fallback: 'Leda',
    accent: 'Mandarin Chinese-accented English, an international student from China picking up Australian slang; soft, fluent and natural',
    who: 'an international student of twenty-one, a foodie', expressiveness: 'quiet until comfortable, then warm' },
  v26_student_np: { persona: 'student_nepali_1', gender: 'male', age: 24, gemini_voice: null, gemini_fallback: 'Schedar',
    accent: 'Nepali-accented English, an international student from Kathmandu: relaxed, fluent, natural grammar',
    who: 'an international student in his mid twenties who works night shifts', expressiveness: 'relaxed, understated humour' },
  v26_student_br: { persona: 'student_brazilian_1', gender: 'male', age: 25, gemini_voice: null, gemini_fallback: 'Fenrir',
    accent: 'Brazilian Portuguese-influenced English accent, a young student from Sao Paulo; fluent and natural',
    who: 'an international student in his mid twenties, sport and music mad', expressiveness: 'outgoing and upbeat' },
  // the newcomers (a man and a woman each; who they are in Brisbane - uni, a working holiday, a holiday, a language
  // school - is rolled per person: ROSTER backgrounds, ai/data/archetypes.json backgrounds). Google's own es-419 / ar-eg
  // / ko-kr / vi-vn voices, which speak English with the real accent (ar-eg picked by pitch: podcaster-1 ~114 Hz,
  // podcaster-2 ~200 Hz; ko-kr advisor-3 ~118 Hz, podcaster-1 ~226 Hz).
  // (A Chinese pair was tried and removed 2026-10-07: no Chinese voice in the Gemini library, the stock one didn't do it)
  v26_intl_co_m: { persona: 'intl_colombian_1', gender: 'male', age: 28, gemini_voice: 'es-419-podcaster-3', gemini_fallback: 'Fenrir',
    accent: 'First-generation Colombian man in Australia: a strong Colombian Spanish accent in English, Spanish-influenced, natural fluent grammar, not a caricature',
    who: 'a young man in his late twenties, new to Brisbane', expressiveness: 'warm, chatty and dramatic, always joking' },
  v26_intl_co_f: { persona: 'intl_colombian_1', gender: 'female', age: 26, gemini_voice: 'es-419-podcaster-1', gemini_fallback: 'Autonoe',
    accent: 'First-generation Colombian woman in Australia: a strong Colombian Spanish accent in English, Spanish-influenced, natural fluent grammar, not a caricature',
    who: 'a young woman in her mid twenties, new to Brisbane', expressiveness: 'bubbly, expressive and quick-witted' },
  v26_intl_ar_m: { persona: 'intl_arab_1', gender: 'male', age: 29, gemini_voice: 'ar-eg-podcaster-1', gemini_fallback: 'Algenib',
    accent: 'First-generation Egyptian Arab man in Australia: a strong Egyptian Arabic accent in English, Arabic-influenced, natural fluent grammar, not a caricature',
    who: 'a young man in his late twenties, new to Brisbane', expressiveness: 'easygoing and generous, big laugh, dramatic when wronged' },
  v26_intl_ar_f: { persona: 'intl_arab_1', gender: 'female', age: 26, gemini_voice: 'ar-eg-podcaster-2', gemini_fallback: 'Despina',
    accent: 'First-generation Egyptian Arab woman in Australia: a strong Egyptian Arabic accent in English, Arabic-influenced, natural fluent grammar, not a caricature',
    who: 'a young woman in her mid twenties, new to Brisbane', expressiveness: 'sharp, organised and teasing' },
  v26_intl_kr_m: { persona: 'intl_korean_1', gender: 'male', age: 27, gemini_voice: 'ko-kr-advisor-3', gemini_fallback: 'Charon',
    accent: 'First-generation Korean man in Australia: a strong Korean accent in English, Korean-influenced, natural fluent grammar, not a caricature',
    who: 'a young man in his late twenties, new to Brisbane', expressiveness: 'polite and hard-working, then suddenly very dramatic' },
  v26_intl_kr_f: { persona: 'intl_korean_1', gender: 'female', age: 25, gemini_voice: 'ko-kr-podcaster-1', gemini_fallback: 'Erinome',
    accent: 'First-generation Korean woman in Australia: a strong Korean accent in English, Korean-influenced, natural fluent grammar, not a caricature',
    who: 'a young woman in her mid twenties, new to Brisbane', expressiveness: 'upbeat and competitive, quick to tease' },
  v26_intl_vn_m: { persona: 'intl_vietnamese_1', gender: 'male', age: 28, gemini_voice: 'vi-vn-advisor-2', gemini_fallback: 'Umbriel',
    accent: 'First-generation Vietnamese man in Australia: a strong Vietnamese accent in English, Vietnamese-influenced, natural fluent grammar, not a caricature',
    who: 'a young man in his late twenties, new to Brisbane', expressiveness: 'laid-back and easily talked into things' },
  v26_intl_vn_f: { persona: 'intl_vietnamese_1', gender: 'female', age: 26, gemini_voice: 'vi-vn-advisor-1', gemini_fallback: 'Leda',
    accent: 'First-generation Vietnamese woman in Australia: a strong Vietnamese accent in English, Vietnamese-influenced, natural fluent grammar, not a caricature',
    who: 'a young woman in her mid twenties, new to Brisbane', expressiveness: 'bossy, practical and caring' },
  v26_tradie_a: { persona: 'tradie_smoko_1', gender: 'male', age: 45, gemini_voice: 'en-au-techagent-4', gemini_fallback: 'Orus',
    accent: 'Broad-leaning everyday Brisbane Australian accent, natural, not caricatured',
    who: 'a tradie in his mid forties on smoko', expressiveness: 'dry humour, permanently hungry' },
  v26_tradie_b: { persona: 'tradie_smoko_1', gender: 'male', age: 25, gemini_voice: 'en-au-training-5', gemini_fallback: 'Fenrir',
    accent: 'General Australian accent with a Brisbane drawl, natural, not caricatured',
    who: 'a young tradie in his twenties on smoko', expressiveness: 'laid-back and deadpan' },
  v26_bartender: { persona: 'bartender_queensland_1', gender: 'female', age: 31, gemini_voice: 'en-au-tutor-3', gemini_fallback: 'Callirrhoe',
    accent: 'General Australian accent with a quick Brisbane pub rhythm',
    who: 'a bartender in her early thirties', expressiveness: 'fast and sarcastic, good at reading drunk people' },
  v26_sizzle_vol: { persona: 'bunnings_volunteer_1', gender: 'male', age: 63, gemini_voice: 'en-au-tutor-5', gemini_fallback: 'Schedar',
    accent: 'Everyday Australian accent',
    who: 'a community-club volunteer in his sixties running the sausage sizzle', expressiveness: 'warm, efficient and joking' },
  v26_commuter: { persona: 'ferry_commuter_1', gender: 'female', age: 38, gemini_voice: 'en-au-tutor-1', gemini_fallback: 'Callirrhoe',
    accent: 'General Australian accent, a Brisbane local',
    who: 'a CBD office worker in her late thirties who takes the CityCat every day', expressiveness: 'matter-of-fact, dry' },
};

// ------------------------------------------------------------------ skin families (src/crowdlook.js GROUPS index)
// 0 European, 1 Mediterranean / Middle Eastern / Latin American, 2 East and South-East Asian (the MakeHuman asian
// skins), 3 South Asian / mixed, 4 darker South Asian. Tones are the GROUPS palettes' own.
export const FAM = {
  levant: { skinGroup: 1, skin: [0xd9a57a, 0xcf9a70, 0xe0b088], hair: [0x1d1510, 0x2a1d14, 0x3b2616], iris: [0x3a2a1a, 0x4a3520, 0x5d6a3a] },
  latam: { skinGroup: 1, skin: [0xd9a57a, 0xcf9a70, 0xc68a62], hair: [0x1d1510, 0x2a1d14, 0x3b2616], iris: [0x3a2a1a, 0x4a3520] },
  eastAsian: { skinGroup: 2, skin: [0xeac8a4, 0xe2bb94, 0xd8ad84], hair: [0x141010, 0x1d1510], iris: [0x2a1d14, 0x3a2a1a] },
  seAsian: { skinGroup: 2, skin: [0xd8ad84, 0xcfa278, 0xc89a6e], hair: [0x141010, 0x1d1510], iris: [0x2a1d14] },
  southAsian: { skinGroup: 3, skin: [0xb57e56, 0xa06a45, 0x9a6440], hair: [0x141010, 0x1d1510], iris: [0x2a1d14] },
  himalayan: { skinGroup: 3, skin: [0xc08a60, 0xb57e56, 0xcf9a70], hair: [0x141010, 0x1d1510], iris: [0x2a1d14] },
  brazil: { skinGroup: 3, skin: [0xb57e56, 0xc68a62, 0xa06a45], hair: [0x1d1510, 0x2a1d14], iris: [0x3a2a1a, 0x4a3520] },
  egypt: { skinGroup: 1, skin: [0xcf9a70, 0xc68a62, 0xd9a57a], hair: [0x141010, 0x1d1510, 0x2a1d14], iris: [0x2a1d14, 0x3a2a1a, 0x4a3520] },
  any: null,                                         // the crowd's own mix (src/crowdlook.js person())
};

// ------------------------------------------------------------------ the roster
// role: what they are in the scene (the sequence role names in the doc); place: where src/characters2026_world.js puts
// them; hours: [from, to) game hours (to may pass 24: open till 2 am = 26); days: weekdays (0 = Sunday) or null = every
// day; seq: their player-facing sequences by situation; amb: NPC-to-NPC sequences they take part in; companion: who's
// with them (another voice, or a crowd friend); outfit: src/characters2026.js lookFor
export const ROSTER = {
  kebab_owner_lebanese_1: {
    label: 'Kebab shop owner', role: 'Owner', gender: 'male', age: [50, 60], fam: 'levant', voice: 'v26_kebab_owner', outfit: 'kebabOwner',
    names: ['Charbel', 'Elias', 'Georges', 'Bassam', 'Michel', 'Nabil'], place: 'kebab_counter', hours: [10, 26], days: null,
    traits: ['warm', 'chatty', 'cheeky', 'protective'], blurb: 'owner of a kebab shop in the city for twenty years, proud of his shop and his garlic sauce, knows his regulars by their order',
    seq: { order: ['kebab_order_01', 'kebab_order_02', 'kebab_extra_chilli'], regular: ['kebab_regular_01'], late: ['kebab_post_valley_01'], payment: ['kebab_payment_01'] },
    amb: ['kebab_owner_worker_rush_01'], interrupt: 'kebab_owner_interrupt' },
  kebab_worker_lebanese_2: {
    label: 'Kebab shop worker', role: 'Worker', gender: 'male', age: [22, 30], fam: 'levant', voice: 'v26_kebab_worker', outfit: 'kebabWorker',
    names: ['Jad', 'Rami', 'Karim', 'Danny', 'Ziad', 'Fadi'], place: 'kebab_counter', hours: [11, 25], days: null,
    traits: ['sarcastic', 'deadpan', 'cheeky', 'placid'], blurb: 'Brisbane-born son of the kebab shop owner, works the counter and the late shifts, unbothered by anything',
    seq: { order: ['kebab_worker_order_01'] }, amb: ['kebab_owner_worker_rush_01'] },
  rideshare_indian_1: {
    label: 'Rideshare driver', role: 'Driver', gender: 'male', age: [32, 44], fam: 'southAsian', voice: 'v26_rideshare_in', outfit: 'driver',
    names: ['Rajesh', 'Harpreet', 'Vikram', 'Sandeep', 'Arjun'], place: 'rideshare', hours: [7, 27], days: null,
    traits: ['polite', 'chatty', 'dry_humour', 'placid'], blurb: 'rideshare driver waiting at the kerb for his next job, calm and clever, chatty once a passenger engages',
    seq: { pickup: ['rideshare_pickup_indian_01'], chat: ['rideshare_smalltalk_indian_01', 'rideshare_storm_indian_01'] }, arrival: true },
  rideshare_colombian_1: {
    label: 'Rideshare driver', role: 'Driver', gender: 'male', age: [28, 38], fam: 'latam', voice: 'v26_rideshare_co', outfit: 'driver',
    names: ['Andres', 'Camilo', 'Santiago', 'Felipe', 'Mateo'], place: 'rideshare', hours: [9, 26], days: null,
    traits: ['cheerful', 'chatty', 'show_off'], blurb: 'rideshare driver waiting at the kerb for his next job, football and music obsessed, friendly and full of energy',
    seq: { pickup: ['rideshare_pickup_colombian_01'], chat: ['rideshare_coffee_colombian_01', 'rideshare_valley_colombian_01'] } },
  rideshare_filipino_1: {
    label: 'Rideshare driver', role: 'Driver', gender: 'female', age: [38, 50], fam: 'seAsian', voice: 'v26_rideshare_ph', outfit: 'driver',
    names: ['Maricel', 'Rowena', 'Joy', 'Liza', 'Grace'], place: 'rideshare', hours: [6, 22], days: null,
    traits: ['cheerful', 'dry_humour', 'nosy', 'polite'], blurb: 'rideshare driver waiting at the kerb for her next job, observant and dry, always talking about her family',
    seq: { pickup: ['rideshare_pickup_filipino_01'], chat: ['rideshare_fuel_filipino_01'] }, arrival: true },
  tourist_chinese_1: {
    label: 'Tourist', role: 'Tourist', gender: 'female', age: [38, 48], fam: 'eastAsian', voice: 'v26_tourist_cn_f', outfit: 'tourist',
    names: ['Li Na', 'Chen Jing', 'Liu Yan', 'Wang Fang'], place: 'tourist', spots: ['wheel', 'riverside'], hours: [8.5, 18.5], days: null,
    companion: { voice: 'v26_tourist_cn_m', gender: 'male', names: ['Zhang Wei', 'Wang Lei', 'Liu Qiang'], role: 'Partner' },
    traits: ['curious', 'polite', 'nosy'], blurb: 'tourist on a family holiday in Brisbane, practical, always taking photos',
    seq: { ferry: ['tourist_chinese_citycat_01'], view: ['tourist_chinese_storybridge_01'] } },
  tourist_japanese_1: {
    label: 'Tourist', role: 'Tourist', gender: 'female', age: [26, 36], fam: 'eastAsian', voice: 'v26_tourist_jp', outfit: 'tourist',
    names: ['Yuki', 'Aiko', 'Haruka', 'Mei'], place: 'tourist', spots: ['streetsbeach', 'southbankferry', 'wheel'], hours: [8, 18], days: null,
    traits: ['polite', 'anxious', 'curious'], blurb: 'tourist on a well-planned holiday, polite and organised, finding Brisbane hotter than expected',
    seq: { ibis: ['tourist_japanese_ibis_01'], heat: ['tourist_japanese_heat_01'] }, backgrounds: ['tourist', 'language_school', 'whv'] },
  tourist_korean_1: {
    label: 'Tourist', role: 'Tourist', gender: 'female', age: [21, 28], fam: 'eastAsian', voice: 'v26_tourist_kr', outfit: 'backpacker',
    names: ['Ji-woo', 'Seo-yeon', 'Min-ji', 'Ha-eun'], place: 'tourist', spots: ['mall', 'kgs'], hours: [10, 23], days: null,
    traits: ['cheerful', 'chatty', 'show_off'], blurb: 'young backpacker travelling for the food, energetic, planning every meal',
    seq: { food: ['tourist_korean_food_01'] } },
  local_vietnamese_aus_1: {
    label: 'Local', role: 'Local', gender: 'female', age: [24, 32], fam: 'seAsian', voice: 'v26_local_vn', outfit: 'local',
    names: ['Linh', 'Vy', 'Trang', 'Kim', 'Tina'], place: 'local', spots: ['mall'], hours: [9, 22], days: null,
    traits: ['cheeky', 'direct', 'cheerful'], blurb: 'Brisbane local from Inala, confident and funny, strong opinions about where to eat',
    seq: { food: ['local_vietnamese_food_01'] } },
  local_chinese_aus_1: {
    label: 'Local', role: 'Local', gender: 'male', age: [28, 40], fam: 'eastAsian', voice: 'v26_local_cn', outfit: 'local',
    names: ['Kevin', 'Jason', 'Michael', 'Ben', 'Andy'], place: 'local', spots: ['kgs'], hours: [8, 21], days: null,
    traits: ['dry_humour', 'deadpan', 'direct'], blurb: 'Brisbane-born local, dry, a foodie, impatient with people asking where he is really from',
    seq: { food: ['local_chinese_sunnybank_01'] } },
  local_indian_aus_1: {
    label: 'Local', role: 'Local', gender: 'female', age: [24, 34], fam: 'southAsian', voice: 'v26_local_in', outfit: 'local',
    names: ['Priya', 'Anjali', 'Nisha', 'Simran', 'Maya'], place: 'local', spots: ['southbank', 'mall'], hours: [10, 22], days: null,
    companion: { crowd: true, role: 'Friend' }, crowdVoices: { Friend: 'aus_f_young' },
    traits: ['cheeky', 'chatty', 'sarcastic'], blurb: 'Brisbane-raised local out with a friend, quick banter, can never avoid the Valley',
    seq: { weekend: ['local_indian_weekend_01'] } },
  student_colombian_1: {
    label: 'International student', role: 'Student', gender: 'female', age: [20, 26], fam: 'latam', voice: 'v26_student_co', outfit: 'student',
    names: ['Valentina', 'Daniela', 'Camila', 'Laura'], place: 'student', spots: ['culturalcentre'], hours: [12, 26], days: null,
    companion: { crowd: true, role: 'Friend' }, crowdVoices: { Friend: 'aus_f_young' },
    traits: ['chatty', 'cheerful', 'cheeky'], blurb: 'international student who loves Brisbane nightlife, always broke, always keen',
    seq: { night: ['student_colombian_valley_01'] } },
  student_indian_1: {
    label: 'International student', role: 'Student', gender: 'male', age: [23, 29], fam: 'southAsian', voice: 'v26_student_in', outfit: 'student',
    names: ['Aditya', 'Rohan', 'Karthik', 'Siddharth'], place: 'student', spots: ['qut'], hours: [8, 23], days: null,
    companion: { crowd: true, role: 'Friend' }, crowdVoices: { Friend: 'aus_f_young' },
    traits: ['anxious', 'dry_humour', 'chatty'], blurb: 'postgrad IT student at QUT, stressed about deadlines but funny about it',
    seq: { uni: ['student_indian_deadline_01'] }, backgrounds: ['uni_student', 'uni_rider', 'whv_rider', 'language_school'] },
  student_chinese_1: {
    label: 'International student', role: 'Student', gender: 'female', age: [19, 24], fam: 'eastAsian', voice: 'v26_student_cn', outfit: 'student',
    names: ['Xinyi', 'Yutong', 'Jiayi', 'Wenwen'], place: 'student', spots: ['statelibrary'], hours: [9, 21], days: null,
    companion: { crowd: true, role: 'Friend' }, crowdVoices: { Friend: 'aus_f_young_2' },
    traits: ['shy', 'cheerful', 'chatty'], blurb: 'international student, quiet until she is comfortable, a serious foodie',
    seq: { food: ['student_chinese_dinner_01'] } },
  student_nepali_1: {
    label: 'International student', role: 'Student', gender: 'male', age: [21, 27], fam: 'himalayan', voice: 'v26_student_np', outfit: 'student',
    names: ['Bishal', 'Sujan', 'Prabin', 'Aayush'], place: 'student', spots: ['busstop'], hours: [11, 25], days: null,
    traits: ['placid', 'dry_humour', 'polite'], blurb: 'international student balancing uni, night shifts and his mates, relaxed and understated',
    seq: { shift: ['student_nepali_shift_01'] } },
  student_brazilian_1: {
    label: 'International student', role: 'Student', gender: 'male', age: [21, 27], fam: 'brazil', voice: 'v26_student_br', outfit: 'student',
    names: ['Lucas', 'Gabriel', 'Thiago', 'Rafael'], place: 'student', spots: ['qutgardens', 'southbank'], hours: [8, 20], days: null,
    companion: { crowd: true, role: 'Friend' }, crowdVoices: { Friend: 'aus_m_young_3' },
    traits: ['cheerful', 'show_off', 'chatty'], blurb: 'international student, outgoing, mad about football and music, always planning a weekend trip',
    seq: { weekend: ['student_brazilian_weekend_01'] } },
  // ---- the newcomers: a man and a woman (the pair on foot; one of them alone on an Uber Eats / DiDi e-bike, src/delivery.js
  // riderOf). backgrounds: who each one is in Brisbane, rolled per person (backgroundFor; the agent service's
  // ai/data/archetypes.json backgrounds say it in full); the riders get a working one
  intl_colombian_1: {
    label: 'Newcomer from Colombia', role: 'Man', gender: 'male', age: [22, 33], fam: 'latam', voice: 'v26_intl_co_m', outfit: 'intl',
    names: ['Juan Pablo', 'Sebastian', 'Alejandro', 'Esteban', 'Julian'], place: 'student', spots: ['kgs', 'culturalcentre', 'southbankferry'], hours: [9, 24], days: null,
    companion: { voice: 'v26_intl_co_f', gender: 'female', names: ['Manuela', 'Isabella', 'Mariana', 'Paula', 'Catalina'], role: 'Woman', age: [21, 31] },
    traits: ['cheerful', 'chatty', 'show_off'], blurb: 'paisa from Medellin, new to Brisbane, warm, dramatic and always joking',
    backgrounds: ['whv_rider', 'uni_rider', 'tourist', 'language_school', 'uni_student'],
    seq: { chat: ['intl_colombian_tips_01', 'intl_colombian_rain_01'] } },
  intl_arab_1: {
    label: 'Newcomer from Egypt', role: 'Man', gender: 'male', age: [22, 34], fam: 'egypt', voice: 'v26_intl_ar_m', outfit: 'intl',
    names: ['Omar', 'Karim', 'Youssef', 'Mostafa', 'Tarek'], place: 'student', spots: ['statelibrary', 'qutgardens', 'mall'], hours: [9, 24], days: null,
    companion: { voice: 'v26_intl_ar_f', gender: 'female', names: ['Nour', 'Salma', 'Yasmin', 'Mariam', 'Habiba'], role: 'Woman', age: [20, 31] },
    traits: ['warm', 'cheeky', 'chatty'], blurb: 'Egyptian from Cairo, new to Brisbane, easygoing, generous and quick with a joke',
    backgrounds: ['uni_rider', 'whv_rider', 'tourist', 'language_school', 'uni_student'],
    seq: { chat: ['intl_arab_heat_01', 'intl_arab_bus_01'] } },
  intl_korean_1: {
    label: 'Newcomer from Korea', role: 'Man', gender: 'male', age: [21, 32], fam: 'eastAsian', voice: 'v26_intl_kr_m', outfit: 'intl',
    names: ['Min-jun', 'Ji-hoon', 'Hyun-woo', 'Dong-hyun', 'Seo-jun'], place: 'student', spots: ['mall', 'southbank', 'riverside'], hours: [9, 24], days: null,
    companion: { voice: 'v26_intl_kr_f', gender: 'female', names: ['Su-bin', 'Ye-jin', 'Da-eun', 'Hye-jin', 'Yu-na'], role: 'Woman', age: [20, 30] },
    traits: ['polite', 'busy', 'cheeky'], blurb: 'from Busan in South Korea, new to Brisbane, hard-working, polite and secretly dramatic',
    backgrounds: ['whv_rider', 'uni_rider', 'tourist', 'language_school', 'uni_student'],
    seq: { chat: ['intl_korean_shift_01', 'intl_korean_ibis_01'] } },
  intl_vietnamese_1: {
    label: 'Newcomer from Vietnam', role: 'Man', gender: 'male', age: [21, 33], fam: 'seAsian', voice: 'v26_intl_vn_m', outfit: 'intl',
    names: ['Minh', 'Huy', 'Tuan', 'Khoa', 'Duc'], place: 'student', spots: ['busstop', 'riverside', 'kgs'], hours: [9, 24], days: null,
    companion: { voice: 'v26_intl_vn_f', gender: 'female', names: ['Lan', 'Thao', 'Ngoc', 'Huong', 'Mai'], role: 'Woman', age: [20, 31] },
    traits: ['placid', 'warm', 'dry_humour'], blurb: 'from Ho Chi Minh City in Vietnam, new to Brisbane, laid-back, practical and always hungry for real pho',
    backgrounds: ['uni_rider', 'whv_rider', 'tourist', 'language_school', 'uni_student'],
    seq: { chat: ['intl_vietnamese_pho_01', 'intl_vietnamese_rain_01'] } },
  tradie_smoko_1: {
    label: 'Tradie', role: 'Tradie A', gender: 'male', age: [38, 52], fam: 'any', voice: 'v26_tradie_a', outfit: 'tradie',
    names: ['Brett', 'Kane', 'Corey', 'Darren', 'Luke'], place: 'smoko', hours: [6.5, 15.5], days: [1, 2, 3, 4, 5],
    companion: { voice: 'v26_tradie_b', gender: 'male', names: ['Jayden', 'Tyler', 'Riley', 'Brodie'], role: 'Tradie B', age: [19, 28] },
    traits: ['dry_humour', 'grumpy', 'direct'], blurb: 'Brisbane tradie on smoko by the ute, dry, permanently hungry',
    seq: { smoko: ['tradie_smoko_01', 'tradie_storm_01'] }, amb: ['tradie_smoko_01', 'tradie_storm_01'] },
  bartender_queensland_1: {
    label: 'Bartender', role: 'Bartender', gender: 'female', age: [26, 36], fam: 'any', voice: 'v26_bartender', outfit: 'bartender',
    names: ['Jess', 'Steph', 'Brooke', 'Tahnee'], place: 'pub', hours: [16, 26], days: null,
    companion: { crowd: true, role: 'Customer', two: true }, crowdVoices: { Customer: 'aus_m_mid_2', Friend: 'aus_m_young_3' },
    traits: ['sarcastic', 'direct', 'deadpan'], blurb: 'bartender at a city pub, fast and sarcastic, can read a drunk from across the room',
    seq: { pub: ['bartender_round_01', 'bartender_water_01', 'bartender_last_drink_01', 'bartender_origin_01'] } },
  bunnings_volunteer_1: {
    label: 'Sausage sizzle volunteer', role: 'Volunteer', gender: 'male', age: [58, 70], fam: 'any', voice: 'v26_sizzle_vol', outfit: 'volunteer',
    names: ['Graham', 'Kev', 'Noel', 'Ray', 'Col'], place: 'sizzle', hours: [8, 14], days: [0, 6],
    companion: { crowd: true, role: 'Customer', queue: 3 }, crowdVoices: { Customer: 'aus_f_mid', 'Customer A': 'aus_m_mid', 'Customer B': 'aus_f_mid_2' },
    traits: ['cheerful', 'chatty', 'dry_humour'], blurb: 'community-club volunteer running the weekend sausage sizzle fundraiser, warm, efficient, always joking',
    seq: { sizzle: ['bunnings_snag_01', 'bunnings_one_thing_01'] }, amb: ['bunnings_snag_01'] },
  ferry_commuter_1: {
    label: 'CityCat commuter', role: 'Commuter', gender: 'female', age: [32, 46], fam: 'any', voice: 'v26_commuter', outfit: 'commuter',
    names: ['Kate', 'Rebecca', 'Nicole', 'Sam'], place: 'ferry', spots: ['North Quay', 'QUT Gardens Point', 'Riverside', 'South Bank'], hours: [6.5, 19.5], days: [1, 2, 3, 4, 5],
    companion: { crowd: true, role: 'Tourist', arch: 'tourist' }, crowdVoices: { Tourist: 'tourist_uk_m' },
    traits: ['deadpan', 'direct', 'busy'], blurb: 'CBD office worker who treats the CityCat like a bus, knows every stop',
    seq: { ferry: ['citycat_commute_01', 'citycat_wrong_stop_01'] }, amb: ['citycat_commute_01', 'citycat_wrong_stop_01'] },
};
// Removed from the game 2026-10-07 (no Chinese voice in the Gemini library; the stock voice + accent wasn't convincing):
// never placed, never in the sequence picks (data/sequences.json marks them removed). Their entries, sequences and
// recordings stay where they are, unused. (local_chinese_aus_1 stays: Brisbane-born, he speaks Australian English.)
export const REMOVED = { tourist_chinese_1: 'no Chinese voice', student_chinese_1: 'no Chinese voice' };
export const PERSONAS = Object.keys(ROSTER).filter(p => !REMOVED[p]);   // the ones in the game

// ------------------------------------------------------------------ the sequences these characters play
// Each line: [role, text, emotion, intensity, delivery]. The words are the doc's, unchanged (tested against
// docs/DIALOGUE_UPDATED_2026.md); emotion / intensity / delivery are the voice direction for that line (the accent is the
// voice's own). src/sequences.js (helper A) plays them when it has them; these are also the fallback when it doesn't.
const L = (role, text, emotion = 'neutral', intensity = 0.5, delivery = '') => ({ role, text, emotion, intensity, delivery });
export const SEQUENCES26 = {
  // ---- kebab shop: the owner
  kebab_order_01: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "How ya goin', boss? Chicken, lamb or mixed?", "warm", 0.9, "booming big welcome over the sizzling grill, beaming, rapid-fire"),
    L("Owner", "Garlic, chilli, barbecue? The lot?", "excited", 0.9, "machine-gun fast, rattling the sauces off like an auctioneer, grinning"),
    L("Owner", "You want cheese on that?", "teasing", 0.85, "leaning in, eyebrows wiggling, like cheese is a big secret"),
    L("Owner", "Beautiful. Two minutes, mate.", "happy", 0.95, "bursting with pride, a big hearty laugh, spinning back to the grill"),
    L("Owner", "Careful, she's hot. Have a good one.", "warm", 0.9, "theatrical warning then a huge booming laugh")] },
  kebab_order_02: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "What can I get you, brother?", "warm", 0.95, "huge booming welcome, arms wide, like greeting a long-lost cousin"),
    L("Owner", "Kebab or HSP?", "excited", 0.85, "quick-fire, drumming the counter, impatient and cheerful"),
    L("Owner", "Mixed meat? Good choice.", "happy", 0.95, "thrilled, slapping the counter, like they just won the lottery"),
    L("Owner", "Garlic sauce?", "teasing", 0.85, "eyebrow raised, daring them to say no, playful"),
    L("Owner", "Yalla, give me two minutes.", "excited", 0.95, "shouting with gusto, clapping his hands, charging at the grill"),
    L("Owner", "There you go, mate. Enjoy.", "warm", 0.9, "proud and theatrical, presenting it like a masterpiece, chuckling")] },
  kebab_regular_01: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Ah, boss. Same thing again?", "happy", 1, "ecstatic, a joyful roar, like seeing a favourite nephew"),
    L("Owner", "Extra garlic, no tomato. I remember.", "teasing", 0.9, "smug and proud, tapping his temple, chuckling at his own genius"),
    L("Owner", "See? Better service than your family.", "teasing", 1, "cackling, wheezing with laughter at his own joke"),
    L("Owner", "Go on, sit down. I'll bring it over.", "warm", 0.9, "big generous wave, booming and fatherly, laughing")] },
  kebab_extra_chilli: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Extra chilli?", "curious", 0.9, "eyebrows shooting up, a scandalised gasp, half laughing"),
    L("Owner", "You sure?", "teasing", 0.9, "squinting with deep suspicion, drawn-out and doubtful"),
    L("Owner", "Mate, look me in the eye. You sure?", "teasing", 1, "mock-serious, slow and dramatic, a hushed ominous whisper, comedic"),
    L("Owner", "All right, boss. Don't blame me tomorrow.", "teasing", 0.95, "shaking his head and cackling, washing his hands of it")] },
  kebab_post_valley_01: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Mate, you all right?", "warm", 0.85, "alarmed then amused, stifling a laugh at a wobbly drunk"),
    L("Owner", "How many drinks?", "sarcastic", 0.95, "knowing, slow and theatrical, trying not to laugh"),
    L("Owner", "Yeah nah, sit down first.", "protective", 0.95, "firm fatherly bark, pointing at the chair, no arguments"),
    L("Owner", "Water, then kebab. I'm not scraping you off the floor.", "protective", 0.95, "exasperated dad lecture, half shouting, half laughing"),
    L("Owner", "Good. Now: chicken or mixed?", "warm", 0.95, "instantly cheerful again, clapping his hands, booming, all business")] },
  kebab_payment_01: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Boss, payment didn't go through.", "annoyed", 0.85, "squinting at the card machine, deeply suspicious, slow"),
    L("Owner", "Try it again.", "annoyed", 0.85, "impatient, jabbing a finger at the machine"),
    L("Owner", "Still nothing.", "annoyed", 0.95, "flat and withering, a long drawn-out sigh, utterly unimpressed"),
    L("Owner", "Yeah nah, don't walk away. You haven't paid.", "angry", 1, "furious shout booming across the shop, pointing, outraged")] },
  kebab_owner_interrupt: { personality: 'kebab_owner_lebanese_1', interrupt: true, lines: [
    L("Owner", "Oi! Not in my shop!", "protective", 1, "roaring, slamming the counter, furious and protective of his shop"),
    L("Owner", "Take it outside!", "angry", 1, "bellowing at full volume, pointing at the door, outraged"),
    L("Owner", "Mate, I'm serious. OUT.", "angry", 1, "dead serious, then exploding on OUT, a furious booming roar")] },
  // ---- the walk-in kebab shop's order (src/kebabmenu.js, 2026-10-26): greet, call your order back, carve, wrap, hand it over
  kebab_room_greet_1: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Ahlan, ahlan! Welcome, habibi!", "warm", 1, "a huge booming welcome, arms wide, with a warm Lebanese Arabic accent"),
    L("Owner", "Come, come. What can I get you?", "warm", 0.9, "beckoning, beaming, rapid-fire, with a warm Lebanese Arabic accent")] },
  kebab_room_greet_2: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Marhaba, my friend! Hungry, eh?", "excited", 0.95, "grinning, slapping the counter, with a warm Lebanese Arabic accent"),
    L("Owner", "Have a look at the menu, take your time, yalla.", "warm", 0.85, "relaxed and generous, waving at the board, with a warm Lebanese Arabic accent")] },
  kebab_room_greet_3: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Ah, habibi, you came back!", "happy", 1, "delighted, like a favourite nephew walked in, with a warm Lebanese Arabic accent"),
    L("Owner", "Everything fresh today, wallah.", "teasing", 0.9, "hand on heart, swearing it, chuckling, with a warm Lebanese Arabic accent")] },
  kebab_room_conf_chicken: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Chicken kebab! Beautiful choice, habibi.", "happy", 0.95, "proud, nodding hard, already reaching for the knife, with a warm Lebanese Arabic accent")] },
  kebab_room_conf_lamb: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Lamb, the classic. Yalla, I carve it fresh for you.", "excited", 0.95, "theatrical, spinning to the spit, with a warm Lebanese Arabic accent")] },
  kebab_room_conf_mix: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Mixed! You can't decide. I understand. Best of both, wallah.", "teasing", 0.95, "laughing, wagging a finger, with a warm Lebanese Arabic accent")] },
  kebab_room_conf_falafel: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Falafel! My mother's recipe. I swear on her life.", "warm", 1, "hand on heart, dead proud, then a big laugh, with a warm Lebanese Arabic accent")] },
  kebab_room_conf_pack: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Snack pack! Chips, meat, sauce. Inshallah you finish it.", "teasing", 1, "cackling, eyebrows up, doubting them, with a warm Lebanese Arabic accent")] },
  kebab_room_conf_chips: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Just chips? Okay, okay. Extra chicken salt, on the house.", "warm", 0.9, "shrugging, generous, chuckling, with a warm Lebanese Arabic accent")] },
  kebab_room_hot: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Hot chilli? You're brave, habibi.", "teasing", 0.95, "a scandalised gasp, half laughing, with a warm Lebanese Arabic accent"),
    L("Owner", "Wallah, don't blame me tomorrow.", "teasing", 1, "shaking his head, cackling, with a warm Lebanese Arabic accent")] },
  kebab_room_prep_1: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Watch this, habibi. Like an artist.", "happy", 0.95, "showing off, carving with a flourish, with a warm Lebanese Arabic accent")] },
  kebab_room_prep_2: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Jad! Bread, yalla, yalla!", "excited", 1, "shouting to his son over his shoulder, clapping, with a warm Lebanese Arabic accent")] },
  kebab_room_prep_3: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Nice and thin, the way it should be. Bismillah.", "warm", 0.9, "focused and proud, muttering as he carves, with a warm Lebanese Arabic accent")] },
  kebab_room_wrap: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Now the sauce, now the wrap. Tight, tight.", "happy", 0.9, "humming, rolling it up like a pro, with a warm Lebanese Arabic accent")] },
  kebab_room_hand_1: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Here you go, habibi. Sahtein!", "warm", 1, "presenting it with both hands, beaming, with a warm Lebanese Arabic accent")] },
  kebab_room_hand_2: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Careful, she's hot. Yalla, enjoy!", "happy", 0.95, "a theatrical warning then a big booming laugh, with a warm Lebanese Arabic accent")] },
  kebab_room_hand_3: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Sahtein, my friend. Come back tomorrow, inshallah!", "warm", 1, "fatherly, waving them off, with a warm Lebanese Arabic accent")] },
  kebab_room_cancel: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "No worries, habibi. Next time, inshallah.", "warm", 0.85, "easy-going shrug, a friendly wave, with a warm Lebanese Arabic accent")] },
  // ---- someone steals from the walk-in shop (2026-10-26): he roars, vaults the counter and chases them; his son begs him to let it go
  kebab_room_thief: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Oi! Thief! Come back here!", "angry", 1, "an outraged roar, vaulting the counter, with a warm Lebanese Arabic accent"),
    L("Owner", "Yalla, stop him! Stop that one!", "angry", 1, "bellowing to the street, already running, with a warm Lebanese Arabic accent")] },
  kebab_room_chase_1: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Wallah, I know your face!", "angry", 1, "puffing, shouting while running, shaking a fist, with a warm Lebanese Arabic accent")] },
  kebab_room_chase_2: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "You think you're fast, habibi? I'm faster!", "angry", 1, "panting, furious and a little proud, running flat out, with a warm Lebanese Arabic accent")] },
  kebab_room_chase_3: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Pay for my kebab, you donkey!", "angry", 1, "red-faced, yelling between breaths, running, with a warm Lebanese Arabic accent")] },
  kebab_room_giveup: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Yalla, go! Next time I tell your mother!", "angry", 0.95, "bent over, hands on knees, out of breath, shouting after them, with a warm Lebanese Arabic accent"),
    L("Owner", "Haram. Stealing from a working man.", "sad", 0.85, "shaking his head, muttering, walking back, with a warm Lebanese Arabic accent")] },
  kebab_room_caught: { personality: 'kebab_owner_lebanese_1', lines: [
    L("Owner", "Got you! Give me that!", "angry", 1, "grabbing it back, triumphant and furious, with a warm Lebanese Arabic accent"),
    L("Owner", "Next time you pay, habibi. Like everybody.", "angry", 0.9, "wagging a finger in their face, breathing hard, with a warm Lebanese Arabic accent")] },
  kebab_room_letgo: { personality: 'kebab_worker_lebanese_2', lines: [
    L("Worker", "Dad! Dad, let it go! It's one kebab!", "stressed", 0.95, "calling after his father from the doorway, embarrassed, a Brisbane-born Lebanese drawl")] },
  // ---- kebab shop: the worker, and the two of them
  kebab_worker_order_01: { personality: 'kebab_worker_lebanese_2', lines: [
    L("Worker", "Hey mate, what're we doing?", "deadpan", 0.85, "ultra laid-back drawl, bored but friendly, half yawning"),
    L("Worker", "Kebab or HSP?", "deadpan", 0.85, "flat monotone, already knows the answer"),
    L("Worker", "Mixed with extra garlic? Yeah, that's the move.", "happy", 0.9, "suddenly impressed, genuine respect, chuckling"),
    L("Worker", "Chilli too? Brave.", "sarcastic", 1, "bone-dry and slow, slightly horrified, stifling a laugh"),
    L("Worker", "Give us a sec, chips are coming up.", "neutral", 0.85, "shouting over his shoulder over the fryer, casual"),
    L("Worker", "Cheers, habib. Have a good one.", "warm", 0.9, "chill and friendly, a lazy grin, easy laugh")] },
  kebab_owner_worker_rush_01: { personality: 'kebab_worker_lebanese_2', npc: true, lines: [
    L("Worker", "Oi Dad, we're out of chicken!", "stressed", 1, "panicked yell from the back, voice cracking, total crisis"),
    L("Owner", "No we're not. Check the back fridge.", "annoyed", 0.9, "dismissive, not even looking up from the grill, bored and certain"),
    L("Worker", "I checked it.", "annoyed", 0.9, "flat and exasperated, slumped, deadpan"),
    L("Owner", "Check it properly.", "annoyed", 0.95, "stern dad voice, firm and slow"),
    L("Worker", "Wallah, there's none.", "stressed", 1, "desperate and whiny, swearing on his life"),
    L("Owner", "...Right. Put more lamb on. Don't tell anyone.", "deadpan", 0.95, "sudden hushed whisper, shifty and conspiratorial, comedic")] },
  // ---- rideshare
  rideshare_pickup_indian_01: { personality: 'rideshare_indian_1', lines: [
    L("Driver", "Hey mate, you Daniel?", "polite", 0.85, "leaning across the seat, cheerful and loud through the open window"),
    L("Driver", "Yep? Perfect. Jump in.", "happy", 0.95, "delighted, slapping the steering wheel, enthusiastic"),
    L("Driver", "Air-con all right back there?", "polite", 0.85, "warm and attentive, glancing in the mirror"),
    L("Driver", "Where are we heading, the Valley?", "curious", 0.9, "a knowing grin, a little teasing laugh"),
    L("Driver", "No worries.", "warm", 0.9, "breezy and cheerful, totally unbothered")] },
  rideshare_smalltalk_indian_01: { personality: 'rideshare_indian_1', lines: [
    L("Driver", "Busy night tonight.", "excited", 0.85, "chatty and animated, drumming the steering wheel"),
    L("Driver", "Everyone's going into the Valley.", "sarcastic", 0.85, "rolling his eyes, amused"),
    L("Driver", "Getting them there is easy.", "teasing", 0.9, "knowing, slowing down for effect, smug"),
    L("Driver", "Getting them home at two in the morning? Different story.", "sarcastic", 1, "bursting into laughter, dramatic and weary, comedic")] },
  rideshare_storm_indian_01: { personality: 'rideshare_indian_1', lines: [
    L("Driver", "You see that sky?", "afraid", 0.9, "gasping, pointing up through the windscreen, wide-eyed"),
    L("Driver", "Reckon the storm hits before we get there.", "stressed", 0.85, "nervous, speeding up his words"),
    L("Driver", "Brisbane does this. Blue sky, then apocalypse.", "sarcastic", 1, "deadpan doom, theatrical, then laughing, comedic"),
    L("Driver", "No worries, windows are already up.", "warm", 0.9, "proud and reassuring, a big satisfied chuckle")] },
  rideshare_pickup_colombian_01: { personality: 'rideshare_colombian_1', lines: [
    L("Driver", "Hey! How are you?", "excited", 1, "huge joyful greeting, like old friends, laughing"),
    L("Driver", "South Bank, yeah?", "curious", 0.9, "bright and sing-song, upbeat"),
    L("Driver", "Perfect. Let's go.", "excited", 0.95, "pumped, slapping the dash, let's-go energy"),
    L("Driver", "You picked a good night. Weather's actually behaving.", "happy", 0.95, "gushing, amazed, laughing")] },
  rideshare_coffee_colombian_01: { personality: 'rideshare_colombian_1', lines: [
    L("Driver", "Australian coffee is good, I admit it.", "sarcastic", 0.9, "a reluctant, painful confession, groaning"),
    L("Driver", "Do not tell my family I said that.", "teasing", 0.95, "hushed panicked whisper, mock-terrified"),
    L("Driver", "Colombian coffee is still better. Obviously.", "excited", 1, "fiercely proud and passionate, almost shouting"),
    L("Driver", "Mate, I need to be allowed back home.", "teasing", 1, "cracking up laughing, pleading, comedic")] },
  rideshare_valley_colombian_01: { personality: 'rideshare_colombian_1', lines: [
    L("Driver", "The Valley on Saturday?", "curious", 0.95, "a scandalised gasp, then laughing"),
    L("Driver", "You are brave.", "teasing", 0.9, "slow and impressed, teasing"),
    L("Driver", "One drink becomes four somehow.", "sarcastic", 0.95, "knowing, mock-wise, chuckling"),
    L("Driver", "Message your mates before your phone dies. Trust me.", "warm", 0.9, "earnest big-brother advice, then a laugh")] },
  rideshare_pickup_filipino_01: { personality: 'rideshare_filipino_1', lines: [
    L("Driver", "Evening, mate. You're my pickup?", "polite", 0.85, "bright and brisk, peering out the window"),
    L("Driver", "Seatbelt on? Beautiful.", "warm", 0.9, "sweet and motherly, approving"),
    L("Driver", "City or South Bank?", "neutral", 0.85, "efficient and quick, all business"),
    L("Driver", "No worries, we'll get you there.", "warm", 0.9, "breezy and confident, cheerful")] },
  rideshare_fuel_filipino_01: { personality: 'rideshare_filipino_1', lines: [
    L("Driver", "Everyone wants the air-con on full.", "sarcastic", 0.95, "a long-suffering sigh, dry, an eye-roll in her voice"),
    L("Driver", "Then I look at the fuel bill.", "deadpan", 0.95, "flat and grim, a pained pause"),
    L("Driver", "Mate, the car is colder than my house.", "teasing", 1, "bursting into laughter, scandalised"),
    L("Driver", "Still too warm back there?", "polite", 0.9, "sweetly sarcastic, checking the mirror")] },
  // ---- tourists
  tourist_chinese_citycat_01: { personality: 'tourist_chinese_1', lines: [
    L("Tourist", "Excuse me, is this the way to South Bank?", "polite", 0.85, "careful and polite, a little lost, hopeful"),
    L("Tourist", "Can we take the ferry from here?", "curious", 0.9, "eager, leaning in"),
    L("Tourist", "Fifty cents? Really?", "excited", 1, "an astonished shriek of delight, can't believe it"),
    L("Tourist", "Wait, wait, photo first.", "excited", 1, "frantic, flapping, scrambling for the phone"),
    L("Tourist", "Okay. Now we find the CityCat.", "happy", 0.9, "triumphant and determined, marching off")] },
  tourist_chinese_storybridge_01: { personality: 'tourist_chinese_1', lines: [
    L("Tourist", "Is that the Story Bridge?", "excited", 1, "thrilled gasp, pointing, bouncing"),
    L("Tourist", "No, stand there. I need the whole bridge behind you.", "annoyed", 0.95, "bossy photo director, commanding, waving him over"),
    L("Tourist", "Move left. Other left.", "annoyed", 1, "patience snapping, exasperated, raising her voice"),
    L("Tourist", "Perfect. One more.", "happy", 0.95, "satisfied, then sneaky and greedy for one more"),
    L("Partner", "I said one more five photos ago.", "deadpan", 1, "long-suffering husband, flat and weary, a comedic sigh")] },
  tourist_japanese_ibis_01: { personality: 'tourist_japanese_1', lines: [
    L("Tourist", "Oh! Look at the ibis.", "excited", 1, "squealing with delight, enchanted"),
    L("Tourist", "Why does everyone call it a bin chicken?", "curious", 0.9, "genuinely puzzled, tilting her head"),
    L("Tourist", "It is eating from the bin.", "neutral", 0.9, "slow horrified realisation, trailing off"),
    L("Tourist", "...Okay. I understand now.", "deadpan", 1, "flat, quietly disillusioned, comedic")] },
  tourist_japanese_heat_01: { personality: 'tourist_japanese_1', lines: [
    L("Tourist", "It's much hotter than I expected.", "tired", 1, "wilting, gasping, fanning herself, melting"),
    L("Tourist", "Is it always like this?", "curious", 0.9, "polite but desperate, a little whiny"),
    L("Tourist", "Maybe CityCat first. Walking later.", "stressed", 0.9, "flustered, re-planning in a hurry"),
    L("Tourist", "Yes. Air-conditioning is the plan.", "happy", 1, "relieved and triumphant, decided")] },
  tourist_korean_food_01: { personality: 'tourist_korean_1', lines: [
    L("Tourist", "Mate, where's the good food around here?", "excited", 1, "eager and bouncy, starving, big smile"),
    L("Tourist", "Sunnybank? How far is that?", "curious", 0.95, "excited, already googling it"),
    L("Tourist", "Okay, save it.", "excited", 0.9, "typing fast, muttering happily"),
    L("Tourist", "Valley tonight, Sunnybank tomorrow.", "excited", 1, "giddy, planning out loud, squealing"),
    L("Tourist", "Wait, I need a photo first.", "excited", 1, "frantic, holding everything up for a photo, laughing")] },
  // ---- locals
  local_vietnamese_food_01: { personality: 'local_vietnamese_aus_1', lines: [
    L("Local", "Mate, if you want proper Vietnamese food, go out Inala way.", "sarcastic", 0.9, "confident and bossy, big know-it-all local energy"),
    L("Local", "Nah, not that place.", "annoyed", 1, "horrified, absolutely not, scrunching her face"),
    L("Local", "Trust me.", "warm", 0.9, "smug total certainty, a cheeky grin"),
    L("Local", "Grab us a bánh mì while you're there.", "teasing", 0.95, "cheeky and sly, sneaking in a request"),
    L("Local", "And don't touch my iced coffee.", "teasing", 1, "a mock threat, dead serious then laughing, comedic")] },
  local_chinese_sunnybank_01: { personality: 'local_chinese_aus_1', lines: [
    L("Local", "You want good food? Sunnybank.", "deadpan", 0.9, "dry, one-word-answer energy, smug"),
    L("Local", "No, I'm not giving you my exact spot.", "deadpan", 1, "bone-dry flat refusal, guarding a secret"),
    L("Local", "Last time I did, there was a line out the door.", "annoyed", 0.95, "a bitter grumble, still salty about it"),
    L("Local", "Fine. I'll text it to you.", "deadpan", 0.95, "a big defeated sigh, grudging, comedic")] },
  local_indian_weekend_01: { personality: 'local_indian_aus_1', lines: [
    L("Local", "What're we doing this arvo?", "curious", 0.85, "breezy and lazy, stretching"),
    L("Friend", "Anything except the Valley.", "annoyed", 0.95, "firm and emphatic, a dramatic vow"),
    L("Local", "You said that last weekend.", "teasing", 1, "calling her out, cackling"),
    L("Friend", "Yeah, and where did we end up?", "sarcastic", 0.95, "dry and pointed, eyebrow raised"),
    L("Local", "...The Valley.", "deadpan", 1, "a defeated whisper, resigned, comedic")] },
  // ---- international students
  student_colombian_valley_01: { personality: 'student_colombian_1', lines: [
    L("Student", "Mate, I have class in eight hours.", "stressed", 0.85, "mock-serious, pretending to be responsible"),
    L("Student", "So obviously we're going to the Valley.", "excited", 1, "bursting with glee, totally irresponsible, laughing"),
    L("Student", "I said one drink.", "teasing", 0.95, "innocent, a guilty giggle"),
    L("Friend", "That was four drinks ago.", "deadpan", 1, "flat, unimpressed, bone-dry"),
    L("Student", "Fifty-cent bus home. Australia, I love you.", "excited", 1, "joyful, singing it out, arms in the air")] },
  student_indian_deadline_01: { personality: 'student_indian_1', lines: [
    L("Student", "I've got an assignment due at midnight.", "stressed", 1, "panicking, voice climbing, frantic"),
    L("Friend", "Mate, don't remind me.", "annoyed", 0.95, "groaning, covering his ears, dramatic"),
    L("Student", "Coffee first.", "protective", 0.9, "suddenly decisive, heroic and firm"),
    L("Friend", "Then we pretend we're productive.", "sarcastic", 0.95, "dry and bitter, comedic"),
    L("Student", "I came here for a master's degree, not sleep.", "stressed", 1, "exasperated and frantic, near hysterical, comedic")] },
  student_chinese_dinner_01: { personality: 'student_chinese_1', lines: [
    L("Student", "Have you eaten yet?", "warm", 0.9, "caring and sweet, motherly"),
    L("Student", "Let's go Sunnybank.", "excited", 0.95, "lighting up, eager"),
    L("Student", "No, not the food court. I know somewhere better.", "protective", 0.95, "insistent, scandalised, firm"),
    L("Student", "Mate, trust me.", "warm", 0.9, "confident, a secretive smile"),
    L("Student", "We can study after dinner.", "teasing", 0.9, "unconvincing, far too innocent"),
    L("Friend", "Okay. We are definitely not studying after dinner.", "deadpan", 1, "flat and certain, bone-dry, comedic")] },
  student_nepali_shift_01: { personality: 'student_nepali_1', lines: [
    L("Student", "I finished my shift at eleven.", "tired", 0.9, "relaxed, yawning, sleepy"),
    L("Student", "Class is at eight.", "deadpan", 0.95, "flat and matter-of-fact, unbothered"),
    L("Student", "So naturally we're getting food now.", "happy", 0.9, "dry delight, an understated chuckle"),
    L("Student", "Mate, sleep is tomorrow's problem.", "deadpan", 1, "philosophical, bone-dry, slow")] },
  student_brazilian_weekend_01: { personality: 'student_brazilian_1', lines: [
    L("Student", "Goldie this weekend?", "excited", 1, "pumped, almost shouting, beaming"),
    L("Friend", "If someone else drives, I'm keen.", "neutral", 0.85, "lazy, half-interested"),
    L("Friend", "Last time you said 'quick trip' and we got home at midnight.", "sarcastic", 1, "accusing and dry, comedic"),
    L("Student", "Yeah. Good trip though.", "happy", 1, "unrepentant, laughing, totally proud")] },
  // ---- the newcomers (a man and a woman; the accent is the voice's own)
  intl_colombian_tips_01: { personality: 'intl_colombian_1', lines: [
    L("Man", "Parce, guess how much tip I got today.", "excited", 0.95, "bursting with drama, building it up"),
    L("Woman", "Ay no, don't tell me. Zero?", "curious", 0.9, "wincing, already laughing"),
    L("Man", "Two dollars and a 'cheers, mate'.", "deadpan", 1, "flat, a dramatic pause, comedic"),
    L("Woman", "Qué chimba, you're rich, hermano!", "teasing", 1, "cackling, slapping his arm"),
    L("Man", "I'm sending it to my mamá. She'll be so proud.", "happy", 1, "mock-proud, hand on heart, laughing")] },
  intl_colombian_rain_01: { personality: 'intl_colombian_1', lines: [
    L("Woman", "Ay no, it's raining again. Sideways!", "stressed", 1, "shrieking, holding her bag over her head"),
    L("Man", "In Medellín it's spring all year, parcera.", "teasing", 0.9, "dreamy and smug, rubbing it in"),
    L("Woman", "Then why are we here?", "annoyed", 0.95, "outraged, laughing"),
    L("Man", "Fifty-cent ferry, hermana. And the beaches.", "warm", 0.9, "grinning, totally sold on Brisbane")] },
  intl_arab_heat_01: { personality: 'intl_arab_1', lines: [
    L("Man", "Wallah, it's hotter here than Cairo.", "stressed", 0.95, "fanning himself, outraged at the weather"),
    L("Woman", "Habibi, Cairo is hotter. You just forgot.", "teasing", 0.95, "smug, rolling her eyes"),
    L("Man", "Then why is my shirt wet?", "annoyed", 1, "indignant, holding his shirt out, comedic"),
    L("Woman", "Because you ride with a hot pizza on your back.", "deadpan", 1, "bone-dry, unimpressed"),
    L("Man", "Khalas. Next shift I'm taking the ice-cream orders.", "happy", 0.95, "triumphant, a big laugh")] },
  intl_arab_bus_01: { personality: 'intl_arab_1', lines: [
    L("Woman", "Yalla, we're late for the bus.", "stressed", 0.95, "brisk, tugging his sleeve"),
    L("Man", "It's fifty cents. We'll catch the next one.", "warm", 0.85, "relaxed, unbothered, smiling"),
    L("Woman", "You said that about the last one.", "sarcastic", 1, "dry, pointed, eyebrow up"),
    L("Man", "Inshallah, this one waits for us.", "teasing", 0.95, "cheeky, hands up, laughing")] },
  intl_korean_shift_01: { personality: 'intl_korean_1', lines: [
    L("Man", "Aigoo, eleven deliveries and my legs are finished.", "tired", 0.95, "groaning, rubbing his legs, dramatic"),
    L("Woman", "Only eleven? I did fifteen. Hwaiting!", "teasing", 1, "smug, a fist pump, cackling"),
    L("Man", "You have a battery. I have my legs.", "annoyed", 0.95, "indignant, pointing at her e-bike"),
    L("Woman", "Then Korean barbecue tonight. Protein for the legs.", "warm", 0.9, "decisive, cheering him up"),
    L("Man", "Daebak. You are a genius.", "excited", 1, "instantly revived, delighted")] },
  intl_korean_ibis_01: { personality: 'intl_korean_1', lines: [
    L("Woman", "Omo, that bird just stole his chips.", "excited", 1, "a shocked gasp, then laughing"),
    L("Man", "In Busan the seagulls do this too.", "deadpan", 0.9, "flat, unimpressed, a local expert"),
    L("Woman", "Jinjja? I thought Busan seagulls had manners.", "teasing", 0.95, "mock-surprised, teasing"),
    L("Man", "No bird has manners. Only grandmothers.", "deadpan", 1, "bone-dry wisdom, comedic")] },
  intl_vietnamese_pho_01: { personality: 'intl_vietnamese_1', lines: [
    L("Woman", "Anh, have you eaten yet?", "warm", 0.9, "caring, already suspicious"),
    L("Man", "Only a sausage roll from the servo.", "deadpan", 0.9, "sheepish, flat"),
    L("Woman", "Troi oi. That's not food. We go to Inala, real pho.", "annoyed", 1, "scandalised, bossy, comedic"),
    L("Man", "Inala is forty minutes on the bus.", "tired", 0.9, "a weak protest, sighing"),
    L("Woman", "Fifty cents and real pho. Worth it.", "teasing", 0.95, "triumphant, unbeatable logic"),
    L("Man", "Duoc roi, duoc roi. You win.", "happy", 0.9, "giving in, laughing")] },
  intl_vietnamese_rain_01: { personality: 'intl_vietnamese_1', lines: [
    L("Man", "Oi troi, look at that sky.", "afraid", 0.9, "wide-eyed, pointing up"),
    L("Woman", "Saigon storms are worse. Don't be dramatic.", "deadpan", 0.95, "flat, unimpressed"),
    L("Man", "In Saigon I had a raincoat. Here I have a pizza.", "stressed", 1, "despairing, holding up the bag, comedic"),
    L("Woman", "Then ride faster. The pizza won't wait.", "teasing", 0.95, "bossy, shooing him off, laughing")] },
  // ---- tradies (NPC to NPC)
  tradie_smoko_01: { personality: 'tradie_smoko_1', npc: true, lines: [
    L("Tradie A", "You get the pies?", "curious", 0.9, "hopeful, practically drooling, eager"),
    L("Tradie B", "Servo was cleaned out.", "deadpan", 0.95, "flat, delivering tragic news"),
    L("Tradie A", "You're joking.", "annoyed", 1, "devastated outrage, voice cracking"),
    L("Tradie B", "Got sausage rolls.", "neutral", 0.9, "a weak consolation, sheepish"),
    L("Tradie A", "Yeah nah. Smoko's ruined.", "sad", 1, "mock-tragic despair, heartbroken, comedic")] },
  tradie_storm_01: { personality: 'tradie_smoko_1', npc: true, lines: [
    L("Tradie A", "Reckon that storm's coming this way?", "curious", 0.9, "squinting at the sky, wary"),
    L("Tradie B", "Look at the sky, mate. What d'you reckon?", "sarcastic", 1, "dripping sarcasm, pointing up"),
    L("Tradie A", "Pack the tools?", "stressed", 0.85, "half-hearted, hoping not"),
    L("Tradie B", "Five more minutes.", "tired", 0.95, "lazy, not moving an inch"),
    L("Tradie A", "That's what you said five minutes ago.", "annoyed", 1, "exasperated and dry, comedic")] },
  // ---- the sausage sizzle (NPC to NPC; the player can start it)
  bunnings_snag_01: { personality: 'bunnings_volunteer_1', npc: true, lines: [
    L("Volunteer", "Snag with onion?", "warm", 1, "jolly and booming over the sizzling barbecue"),
    L("Customer", "Yeah, cheers.", "happy", 0.85, "keen and cheerful"),
    L("Volunteer", "Sauce?", "curious", 0.9, "tongs poised, cheerful"),
    L("Customer", "Barbecue.", "neutral", 0.9, "firm and certain"),
    L("Volunteer", "Bold choice. Here ya go.", "teasing", 1, "mock-shocked, then laughing, jolly")] },
  bunnings_one_thing_01: { personality: 'bunnings_volunteer_1', npc: true, lines: [
    L("Customer A", "I came in for one screw.", "sad", 0.9, "a sheepish, guilty mumble"),
    L("Customer B", "What's in the trolley then?", "sarcastic", 1, "accusing, pointed and dry"),
    L("Customer A", "Don't worry about it.", "annoyed", 0.95, "defensive, flustered, guilty"),
    L("Volunteer", "Snag?", "warm", 1, "a jolly rescue, cheerful offer"),
    L("Customer A", "...Yeah, go on.", "happy", 0.95, "caving instantly, guilty delight")] },
  // ---- the CityCat (NPC to NPC)
  citycat_commute_01: { personality: 'ferry_commuter_1', npc: true, lines: [
    L("Commuter", "Fifty cents for this view. Can't complain.", "happy", 0.9, "smug contentment, stretching out"),
    L("Tourist", "This is public transport?", "excited", 1, "astonished, almost shouting"),
    L("Commuter", "Yeah. Best bus in Brisbane just happens to float.", "deadpan", 1, "bone-dry and smug, comedic"),
    L("Tourist", "I think we picked the right city.", "happy", 1, "gleeful, chuffed to bits")] },
  citycat_wrong_stop_01: { personality: 'ferry_commuter_1', npc: true, lines: [
    L("Tourist", "Is this South Bank?", "stressed", 0.9, "anxious, fretting, clutching a map"),
    L("Commuter", "Nah, next one.", "deadpan", 0.9, "flat, not even looking up"),
    L("Tourist", "Are you sure?", "stressed", 0.95, "panicky doubt"),
    L("Commuter", "Mate, I do this every day.", "deadpan", 1, "withering and weary, deadpan"),
    L("Tourist", "Okay. I trust you.", "polite", 0.9, "meek and sheepish")] },
  // ---- the pub
  bartender_round_01: { personality: 'bartender_queensland_1', lines: [
    L("Bartender", "What're we drinking?", "neutral", 0.9, "rapid-fire and brisk, slapping the bar"),
    L("Customer", "Two schooners.", "happy", 0.85, "keen and thirsty"),
    L("Bartender", "Same beer?", "neutral", 0.85, "quick, already pouring"),
    L("Customer", "Yep.", "happy", 0.85, "eager"),
    L("Bartender", "Whose shout?", "teasing", 1, "sly, stirring the pot, grinning"),
    L("Friend", "His. Definitely his.", "teasing", 1, "betrayal, cackling, pointing")] },
  bartender_water_01: { personality: 'bartender_queensland_1', lines: [
    L("Bartender", "Mate, water first.", "protective", 0.95, "firm and no-nonsense, sliding a glass over"),
    L("Customer", "I'm fine.", "annoyed", 0.9, "slurring, indignant, swaying"),
    L("Bartender", "Beautiful. Then you'll have no problem drinking this.", "sarcastic", 1, "sickly sweet, dripping sarcasm"),
    L("Customer", "...Fair.", "deadpan", 0.85, "a defeated mumble"),
    L("Bartender", "Good man. Sit down for five.", "warm", 0.9, "brisk approval, warm")] },
  bartender_last_drink_01: { personality: 'bartender_queensland_1', lines: [
    L("Customer", "One more?", "pleading", 1, "puppy-dog begging, whiny"),
    L("Bartender", "Yeah nah.", "deadpan", 1, "an instant flat refusal, bored"),
    L("Customer", "Just one.", "pleading", 1, "desperate and wheedling, dragging it out"),
    L("Bartender", "You said that three drinks ago.", "sarcastic", 1, "dry, unimpressed, an eye-roll"),
    L("Customer", "You remember me?", "happy", 1, "drunkenly touched, flattered, gushing"),
    L("Bartender", "Mate, everyone remembers you.", "deadpan", 1, "bone-dry, comedic")] },
  bartender_origin_01: { personality: 'bartender_queensland_1', lines: [
    L("Bartender", "You watching Origin or just yelling at the screen?", "teasing", 0.95, "smirking, teasing"),
    L("Customer", "Both.", "excited", 1, "hyped, shouting, a fist pump"),
    L("Bartender", "Good. Just don't throw anything.", "protective", 0.95, "a stern warning, finger up"),
    L("Customer", "No promises.", "teasing", 1, "a cheeky grin, mischievous"),
    L("Bartender", "Then your next one's in plastic.", "deadpan", 1, "a flat threat, bone-dry")] },
};

// barks / arrival lines (the doc's BARKS lists), said now and then while the player is near, or as a one-liner after a
// sequence when a second T isn't a conversation yet. [text, emotion, intensity, delivery]
export const BARKS26 = {
  kebab_owner_lebanese_1: [
    ["Who's next?", "excited", 0.95, "a booming call over the grill, like an auctioneer"],
    ["Chicken or mixed, boss?", "warm", 0.9, "rapid-fire, beaming"],
    ["Garlic sauce?", "teasing", 0.85, "eyebrow up, tempting"],
    ["Fresh chips coming!", "excited", 1, "a triumphant roar, like announcing a prize"],
    ["Yalla, let's go!", "excited", 1, "clapping, rallying, booming"],
    ["Mate, you haven't paid!", "angry", 1, "an outraged bellow, chasing after them"],
    ["Oi! Put that back!", "angry", 1, "a furious bark, pointing"],
    ["Brother, the counter isn't a chair.", "teasing", 0.95, "an exasperated laugh, shooing them off"],
    ["HSP for table three!", "excited", 0.95, "bellowing across the shop"],
    ["Extra chicken salt? Easy.", "warm", 0.9, "generous, chuckling"],
    ["Yalla, yalla, who's hungry?", "excited", 0.95, "booming over the grill, with a warm Lebanese Arabic accent"],
    ["Habibi, come in, come in!", "warm", 0.95, "waving them in from the door, with a warm Lebanese Arabic accent"],
    ["Wallah, the lamb today, beautiful.", "happy", 0.9, "kissing his fingers, with a warm Lebanese Arabic accent"],
    ["Jad! More garlic sauce, yalla!", "excited", 1, "yelling to his son, with a warm Lebanese Arabic accent"],
    ["Mashallah, look at this meat.", "happy", 0.9, "admiring the spit like a work of art, with a warm Lebanese Arabic accent"],
    ["Ahlan! Kebab, my friend?", "warm", 0.95, "a big friendly call, with a warm Lebanese Arabic accent"]
  ],
  kebab_worker_lebanese_2: [
    ["Mate, that's way too much chilli.", "sarcastic", 0.95, "horrified, deadpan"],
    ["Yalla Baba, I'm on it.", "deadpan", 0.85, "bored, already moving, a Brisbane-born Lebanese drawl"],
    ["Wallah, I'm on my break in five.", "sarcastic", 0.9, "deadpan, checking the clock, a Brisbane-born Lebanese drawl"],
    ["Wallah, you're gonna regret that.", "teasing", 1, "ominous, then cracking up"],
    ["Yeah nah, garlic sauce fixes everything.", "deadpan", 0.9, "wise, a lazy drawl"],
    ["One sec, boss.", "tired", 0.85, "lazy, over his shoulder"],
    ["Who's got the Uber Eats order?", "stressed", 0.9, "yelling over the fryer, impatient"]
  ],
  rideshare_indian_1: [
    ["Here we are, mate.", "warm", 0.9, "a proud, cheerful announcement"],
    ["Have a good night.", "warm", 0.9, "breezy and kind"],
    ["Check the seat. Phone, wallet, keys.", "protective", 0.9, "a brisk checklist, counting on his fingers"],
    ["Don't leave your phone. You'd be amazed.", "sarcastic", 0.95, "weary and haunted, laughing"]
  ],
  rideshare_filipino_1: [
    ["All right, mate. This is you.", "warm", 0.9, "brisk and bright"],
    ["Have a good one.", "warm", 0.9, "sweet, motherly"],
    ["Take care crossing here, people drive like maniacs.", "protective", 1, "a fierce motherly warning, outraged at the drivers"]
  ],
  local_vietnamese_aus_1: [
    ["Yeah nah, the Valley's cooked tonight.", "deadpan", 0.95, "dry and certain"],
    ["Fifty-cent fare, mate. I'm taking the bus.", "happy", 0.9, "a smug thrifty grin"],
    ["I'm not driving into the city at this hour.", "annoyed", 0.95, "outraged at the very idea"]
  ],
  local_chinese_aus_1: [
    ["Mate, I grew up here. Stop asking where I'm 'really' from.", "annoyed", 1, "exasperated, dry, tired of it"],
    ["Yeah nah, we're taking the bus. Parking's cooked.", "deadpan", 0.9, "flat and matter-of-fact"],
    ["Woolies first, then dinner.", "neutral", 0.85, "brisk and decisive"]
  ],
  intl_colombian_1: [
    ["Qué pena, I'm all sweaty from the hills.", "happy", 0.9, "embarrassed laugh, fanning himself"],
    ["Parce, these hills are going to kill me.", "stressed", 1, "dramatic, gasping, laughing"],
    ["Brisbane coffee is okay. Okay. Not more.", "teasing", 0.95, "a grudging, comic verdict"]
  ],
  intl_arab_1: [
    ["Yalla, yalla, the food's getting cold!", "excited", 0.95, "hurrying, clapping"],
    ["Wallah, these hills are not normal.", "annoyed", 0.95, "outraged, out of breath, comedic"],
    ["Khalas, last order, then koshari.", "happy", 0.9, "relieved, dreaming of dinner"]
  ],
  intl_korean_1: [
    ["Aigoo, my back. Three hills in one order.", "tired", 0.95, "groaning, stretching"],
    ["Daebak, a five dollar tip!", "excited", 1, "thrilled, showing the phone"],
    ["Jinjja? Another hill?", "annoyed", 0.95, "disbelieving, exasperated"]
  ],
  intl_vietnamese_1: [
    ["Troi oi, this order is so heavy.", "annoyed", 0.9, "puffing, comedic"],
    ["Duoc roi, last one, then pho.", "happy", 0.9, "relieved, dreaming of dinner"],
    ["Oi troi, who orders soup on a bike?", "deadpan", 0.95, "baffled, bone-dry"]
  ],
  student_colombian_1: [
    ["I can't afford rent but apparently I can afford another beer.", "teasing", 1, "laughing at herself, guilty glee"],
    ["Tomorrow-me is going to hate this.", "happy", 1, "giddy and reckless, giggling"],
    ["Parce, the Valley tonight? Obviously yes.", "excited", 0.9, "grinning, already planning it"]
  ],
  student_indian_1: [
    ["Bus is fifty cents and I'm still somehow late.", "stressed", 1, "frantic, running, exasperated"],
    ["Yeah nah, library. No distractions.", "protective", 0.9, "heroically determined"],
    ["Why are you laughing? I'm serious this time.", "annoyed", 0.95, "indignant, comedic"]
  ],
  tradie_smoko_1: [
    ["I'm on smoko, mate.", "deadpan", 0.95, "flat, not moving, a sacred tone"],
    ["Chuck it in the ute.", "neutral", 0.85, "a lazy shout"],
    ["Sparky's late again.", "annoyed", 0.95, "grumbling, disgusted"],
    ["Who's nicked my sunnies?", "angry", 0.95, "an outraged bellow"],
    ["Knock off at three if the boss disappears.", "teasing", 0.95, "lowering his voice, a sly whisper"]
  ],
  bartender_queensland_1: [
    ["Who's next?", "excited", 0.9, "fast, loud over the music"],
    ["Your shout, mate.", "teasing", 0.9, "sly"],
    ["Schooner or pint?", "neutral", 0.85, "quick"],
    ["Water's free. Pride's expensive.", "deadpan", 1, "bone-dry"],
    ["Yeah nah, not serving you another one.", "protective", 1, "firm and final"],
    ["Mate, take it outside.", "angry", 0.95, "a sharp bark"],
    ["Last drinks!", "excited", 1, "calling out over the bar, bellowing"]
  ],
  // (2026-10-18: everyone at a fixed spot has a few, for when you walk or ride past - src/characters2026_world.js passR)
  rideshare_colombian_1: [
    ["Need a ride, parce? Hop in, the aircon works!", "excited", 0.85, "leaning out the window, grinning"],
    ["Ay, this traffic. Every day the same, hermano.", "annoyed", 0.7, "drumming the steering wheel, laughing it off"],
    ["Going to the Valley later? I know all the shortcuts.", "teasing", 0.8, "a cheeky wink"]
  ],
  tourist_japanese_1: [
    ["Excuse me, is this the way to the ferry? Ah, sorry, sorry!", "polite", 0.8, "flustered, a little bow"],
    ["So hot today. I need ice cream. Now.", "tired", 0.75, "fanning herself, laughing"],
    ["The river is so beautiful. Just one more photo!", "excited", 0.85, "phone up, delighted"]
  ],
  tourist_korean_1: [
    ["Have you tried the dumplings around here? So good!", "excited", 0.9, "bubbly, practically bouncing"],
    ["Wait, where's the best fried chicken in Brisbane? Tell me!", "curious", 0.85, "eager, phone out for notes"],
    ["Daebak, this city is so chill.", "happy", 0.8, "relaxed and impressed"]
  ],
  local_indian_aus_1: [
    ["Nice day for it, hey?", "warm", 0.7, "a friendly nod"],
    ["Don't even ask me about the Valley last night.", "teasing", 0.85, "laughing, hand up"],
    ["After a feed? South Bank's got you, trust me.", "warm", 0.8, "pointing helpfully"]
  ],
  student_nepali_1: [
    ["Bus is late again, no? Classic.", "deadpan", 0.7, "relaxed, a small smile"],
    ["Night shift tonight. Sleep is for weekends.", "tired", 0.7, "yawning"],
    ["Hey, you know which bus goes to Toowong?", "curious", 0.7, "checking his phone"]
  ],
  student_brazilian_1: [
    ["Good day for football, yeah?", "excited", 0.9, "bouncing a ball on his foot, grinning"],
    ["Beach this weekend, bro? Gold Coast, let's go!", "excited", 0.9, "pumped"],
    ["Brisbane is great, but where is the samba?", "teasing", 0.8, "laughing"]
  ],
  bunnings_volunteer_1: [
    ["Snags are on, mate! Two bucks, onion on top.", "happy", 0.85, "calling out over the barbie"],
    ["Fundraiser for the footy club! Grab a sausage!", "excited", 0.85, "waving the tongs"],
    ["Don't forget your bread, love. Sauce is free.", "warm", 0.7, "chuckling"]
  ],
  ferry_commuter_1: [
    ["Ugh. The CityCat's running late again.", "annoyed", 0.7, "checking her watch"],
    ["Best commute in the world, honestly. Don't tell anyone.", "warm", 0.75, "smiling at the river"],
    ["Mind the gap, or the deckhand will yell at you.", "deadpan", 0.75, "dry"]
  ],
};

// ------------------------------------------------------------------ backgrounds (who they are in Brisbane)
// Rolled per person (backgroundFor: stable for their key), sent to the agent service as hints.background, which says it
// in full (ai/data/archetypes.json <persona>.backgrounds: the blurb + background the live AI plays). The first of each
// persona's list is its default (the service's, when the game sends none).
//   uni_rider       an international student at QUT / UQ / Griffith, doing Uber Eats / DiDi deliveries on the side
//   whv_rider       on a working holiday visa, riding Uber Eats / DiDi deliveries
//   tourist         on holiday
//   language_school learning English at a language school in the city
//   uni_student     a uni student (no job)
//   whv             on a working holiday, a cafe job
export const BACKGROUNDS = ['uni_rider', 'whv_rider', 'tourist', 'language_school', 'uni_student', 'whv'];
export const WORKING = ['uni_rider', 'whv_rider'];          // the ones who ride for Uber Eats / DiDi
/** the background of instance `key` of persona p (working: only the delivery-rider ones) -> id | null */
export function backgroundFor(persona, key, working = false) {
  const all = ROSTER[persona]?.backgrounds;
  if (!all?.length) return null;
  const pool = working ? all.filter(b => WORKING.includes(b)) : all;
  return pool.length ? pool[(hashStr(String(key)) >>> 3) % pool.length] : null;
}

// ------------------------------------------------------------------ on an Uber Eats / DiDi e-bike (src/delivery.js)
// A share of the food-delivery riders are these characters, with a working background: their own accented voice, a
// name, the look of their family under the livery, and their own lines for what happens to a rider (kind: steal, chase,
// yank, reclaim, giveup, knocked, bell; [text, emotion, intensity, delivery]). They also say the riders' everyday lines
// (src/delivery.js L_STEAL ...) in their voice, with RIDER_GENERIC_DIRECTION. All of these are pre-recorded in each
// rider voice (python -m ai.tools.record_riders: new clips in the speech cache, keyed exactly as the game asks).
// (about half the riders; one more accent slots in as one more entry here + its RIDER26 lines + a record_riders run)
export const RIDER_SHARE = { intl_colombian_1: 0.1, intl_arab_1: 0.1, intl_korean_1: 0.1, intl_vietnamese_1: 0.1, student_indian_1: 0.1 };
export const RIDER_OWN = 0.65;                                   // how often a line is their own (else an everyday one)
export const RIDER_GENERIC_DIRECTION = {
  steal: ['angry', 1, ''], chase: ['angry', 1, ''], yank: ['angry', 1, ''], reclaim: ['happy', 0.9, ''],
  giveup: ['sad', 0.95, ''], knocked: ['angry', 1, ''], bell: ['annoyed', 0.85, ''],
};
export const RIDER26 = {
  intl_colombian_1: {
    steal: [["Ay no! Parce, that's my bike! The burrito is in there!", "angry", 1, "shrieking, outraged, dramatic"],
      ["Hermano, are you serious? Give it back!", "angry", 1, "furious, disbelieving"],
      ["Qué pena, but that is MY bike!", "angry", 1, "polite for one second, then shouting"]],
    chase: [["Parce, come back! The customer is waiting!", "angry", 1, "running, panting, desperate"],
      ["Hermano, I send that money to my mamá!", "stressed", 1, "running, dramatic, half laughing"],
      ["Ay no, ay no, my rating!", "stressed", 1, "panicking, running"]],
    yank: [["Give it, parce! Off!", "angry", 1, "a furious yank"], ["No señor. Mine.", "angry", 0.95, "firm, pulling them off"]],
    reclaim: [["Ay, gracias a Dios. My baby.", "happy", 0.95, "hugging the bike, dramatic relief"], ["Qué chimba, she still works!", "excited", 0.95, "a delighted laugh"]],
    giveup: [["Ay no... I'm telling my mamá about you.", "sad", 1, "heartbroken, dramatic, out of breath"],
      ["Enjoy the burrito, hermano. I hope it's cold.", "sarcastic", 1, "bitter, dramatic"]],
    knocked: [["Hermano! Bike lane! Bike lane!", "angry", 1, "outraged, getting up"], ["Ay no, parce, you almost killed me!", "afraid", 1, "shaken, then furious"]],
    bell: [["Permiso, permiso! Coming through!", "excited", 0.85, "sing-song, ringing the bell"], ["Cuidado, parce!", "stressed", 0.9, "an urgent shout"],
      ["Ay, move please, hermano!", "annoyed", 0.85, "impatient but friendly"]],
  },
  intl_arab_1: {
    steal: [["Ya habibi! That's my bike! The customer's shawarma is in there!", "angry", 1, "an outraged shout, chasing"],
      ["Wallah, are you serious? Give it back!", "angry", 1, "furious, disbelieving"]],
    chase: [["Stop! The order is already late!", "angry", 1, "panting, running"], ["Yalla, come back with my bike!", "angry", 1, "furious, running"],
      ["My rating! Wallah, my rating!", "stressed", 1, "desperate, running"]],
    yank: [["Give it! Khalas, off!", "angry", 1, "a furious yank"]],
    reclaim: [["Alhamdulillah. My bike.", "happy", 0.9, "relieved, breathing out"], ["Khalas, back to work.", "deadpan", 0.9, "flat, dusting off"]],
    giveup: [["Khalas. I'm reporting you to the app.", "sad", 0.95, "defeated, out of breath"],
      ["Enjoy the shawarma. I hope it has no garlic.", "sarcastic", 1, "bitter, dramatic"]],
    knocked: [["Habibi! Bike lane! Are you blind?", "angry", 1, "outraged, getting up"], ["Wallah, you drive like a taxi in Cairo!", "angry", 0.95, "furious, brushing off"]],
    bell: [["Yalla, yalla, coming through!", "excited", 0.85, "hurried, ringing the bell"], ["Excuse me, habibi, move please!", "annoyed", 0.85, "impatient but friendly"]],
  },
  intl_korean_1: {
    steal: [["Ya! That's my bike! The customer's chicken is in there!", "angry", 1, "a furious shout, running"],
      ["Jinjja? You're stealing my bike? Now?", "angry", 1, "disbelieving, outraged"]],
    chase: [["Come back! My rating is perfect!", "angry", 1, "desperate, running"], ["Aigoo, stop! Please!", "stressed", 1, "panting, frantic"],
      ["The chicken is getting cold!", "stressed", 1, "running, desperate"]],
    yank: [["Ya, off my bike!", "angry", 1, "a furious yank"]],
    reclaim: [["Daebak, my bike is back.", "happy", 0.9, "a relieved little laugh"], ["Aigoo. Okay. Back to work.", "deadpan", 0.9, "tired, dusting off"]],
    giveup: [["Aigoo... I'm reporting you to the app.", "sad", 0.95, "defeated, out of breath"], ["Enjoy the fried chicken. I hope it's soggy.", "sarcastic", 1, "bitter, dramatic"]],
    knocked: [["Omo! Bike lane! Are you blind?", "angry", 1, "shocked, then furious"], ["Ya! You drive like a crazy taxi!", "angry", 0.95, "outraged, brushing off"]],
    bell: [["Excuse me! Coming through!", "stressed", 0.85, "hurried, ringing the bell"], ["Omo, sorry, sorry! Order is late!", "stressed", 0.9, "rushed, apologetic"],
      ["Ya, move please!", "annoyed", 0.85, "impatient"]],
  },
  intl_vietnamese_1: {
    steal: [["Troi oi! My bike! The customer's pho is in there!", "angry", 1, "shrieking, outraged"],
      ["Hey! Give it back! That's my whole shift!", "angry", 1, "furious, running"]],
    chase: [["Stop! The soup is spilling!", "stressed", 1, "panting, frantic"], ["Come back! My rating!", "angry", 1, "desperate, running"],
      ["Oi troi, stop, stop!", "angry", 0.95, "exasperated, puffing"]],
    yank: [["Give it! Get off!", "angry", 1, "a furious yank"]],
    reclaim: [["Duoc roi. My bike. Thank you.", "deadpan", 0.9, "flat, relieved"], ["Still has battery. Lucky.", "happy", 0.9, "a relieved little laugh"]],
    giveup: [["Troi oi. I'm reporting you to the app.", "sad", 0.95, "defeated, out of breath"], ["Enjoy the pho. I hope you spill it.", "sarcastic", 1, "bitter, dramatic"]],
    knocked: [["Oi troi! Bike lane! Are you blind?", "angry", 1, "furious, getting up"], ["You drive like my uncle on his scooter!", "angry", 0.95, "outraged, brushing off"]],
    bell: [["Excuse me! Coming through!", "stressed", 0.85, "hurried, ringing the bell"], ["Sorry, sorry, the soup is hot!", "stressed", 0.9, "rushed, apologetic"],
      ["Move please, anh!", "annoyed", 0.85, "impatient but polite"]],
  },
  student_indian_1: {
    steal: [["Arey! That's my bike! I have three orders on it!", "angry", 1, "an outraged shout"],
      ["Bro, seriously? I have an assignment due tonight!", "stressed", 1, "frantic, outraged"]],
    chase: [["Stop! My rent is in that bag!", "stressed", 1, "running, desperate"], ["Yaar, come back! The order is already late!", "angry", 1, "panting, furious"]],
    yank: [["Give it! Off, off!", "angry", 1, "a furious yank"]],
    reclaim: [["Okay. Bike is back. Tension is over.", "deadpan", 0.9, "relieved, dry"]],
    giveup: [["What to do. Reporting to support.", "sad", 0.95, "a defeated sigh"], ["Shift is gone. Assignment also gone.", "deadpan", 1, "bone-dry, defeated"]],
    knocked: [["Bro! Bike lane! Are you mad?", "angry", 1, "outraged, getting up"]],
    bell: [["Excuse me, excuse me! Coming through!", "stressed", 0.9, "hurried"], ["Sorry, bro, order is late!", "stressed", 0.85, "rushed"]],
  },
};
/** the person on a delivery e-bike when it's one of ours (else null); R: the rng (Math.random in the game)
 *  -> { persona, background, female, voice, name, age, skinGroup, skin, hair, iris } */
export function riderOf(R = Math.random) {
  let r = R();
  for (const [p, w] of Object.entries(RIDER_SHARE)) if ((r -= w) < 0) return riderFor(p, R);
  return null;
}
export function riderFor(persona, R = Math.random, female = null) {
  const P = ROSTER[persona];
  if (!P || !RIDER26[persona]) return null;
  const C = P.companion && !P.companion.crowd && P.companion.gender !== P.gender ? P.companion : null;
  const fem = female ?? (C ? R() < 0.5 : P.gender === 'female');
  const who = C && fem !== (P.gender === 'female') ? C : P;
  const key = `rider:${persona}:${Math.floor(R() * 1e9)}`;
  const F = FAM[P.fam] || null;
  return { persona, background: backgroundFor(persona, key, true), female: fem, voice: who.voice || P.voice, name: pk(R, who.names),
    age: Math.round(rr(R, ...(who.age || P.age))), ...(F ? { skinGroup: F.skinGroup, skin: pk(R, F.skin), hair: pk(R, F.hair), iris: pk(R, F.iris) } : {}) };
}
/** a rider's line for what just happened (kind): their own now and then, else an everyday one (generic: that kind's
 *  lines in src/delivery.js) in their voice -> [text, emotion, intensity, delivery] */
export function riderLine(persona, kind, generic, R = Math.random) {
  const own = RIDER26[persona]?.[kind];
  if (own?.length && (!generic?.length || R() < RIDER_OWN)) return own[Math.floor(R() * own.length) % own.length];
  const d = RIDER_GENERIC_DIRECTION[kind] || ['neutral', 0.7, ''];
  return [generic[Math.floor(R() * generic.length) % generic.length], ...d];
}
// not in data/rerecord_2026.json yet: these personas' sequences and barks are voiced live (recording pending); their
// rider lines are recorded (RIDER26 above)
export const LIVE_ONLY = ['intl_colombian_1', 'intl_arab_1', 'intl_korean_1', 'intl_vietnamese_1'];

// ------------------------------------------------------------------ helpers
const pk = (R, a) => a[Math.floor(R() * a.length) % a.length];
const rr = (R, a, b) => a + R() * (b - a);
/** a small seeded rng (mulberry32), so a placed character looks the same every visit */
export function rngOf(seed) { let s = (typeof seed === 'string' ? hashStr(seed) : seed) >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

/** is persona p out at game hour h (0-24) on weekday dow (0 = Sunday)? A shift past midnight counts for the night after. */
export function onShift(p, h, dow = 3) {
  const P = ROSTER[p]; if (!P) return false;
  const [a, b] = P.hours;
  const inHours = (h >= a && h < b) || (b > 24 && h + 24 < b);
  if (!inHours) return false;
  if (!P.days) return true;
  const d = h < a && b > 24 ? (dow + 6) % 7 : dow;              // (1 am on Saturday is Friday night's shift)
  return P.days.includes(d);
}

/**
 * The look of one of them (src/clothes.js fields; src/people.js Human(look)).
 * base: (ctx, R) => a crowd look (src/crowdlook.js crowdLook) for the 'any' family and the companions; R: rng
 * opts: { hour, companion: the companion's entry (another gender / age / voice) }
 */
export function lookFor(persona, R, base, opts = {}) {
  const P = ROSTER[persona];
  const C = opts.companion || null;
  const female = (C ? C.gender : P.gender) === 'female';
  const ageR = C?.age || P.age;
  const hour = opts.hour ?? 12.5, day = hour > 6.5 && hour < 18.3;
  const arch = { tradie: 'tradie', commuter: 'office', bartender: 'casual', volunteer: 'older', student: 'student', tourist: 'tourist', backpacker: 'backpacker',
    local: 'casual', driver: 'casual', kebabOwner: 'casual', kebabWorker: 'casual', intl: 'casual' }[P.outfit] || 'casual';
  const L = base({ hour, arch }, R);
  L.female = female;
  if (female) L.beard = false;
  L.age = Math.round(rr(R, ageR[0], ageR[1]));
  // skin family (the MakeHuman photo skin + tint: src/assets.js pickSkin)
  const F = FAM[P.fam];
  if (F) {
    L.skinGroup = F.skinGroup; L.skin = pk(R, F.skin); L.hair = pk(R, F.hair); L.iris = pk(R, F.iris);
    if (L.age >= 52 && R() < 0.6) L.hair = pk(R, [0x4a4440, 0x6e6a66, 0x8f8a84]);   // greying
  }
  L.hairStyle = female ? pk(R, ['long', 'bun', 'long', 'short']) : pk(R, ['short', 'short', 'short', 'messy']);
  if (L.hairStyle === 'messy') { L.hairStyle = 'short'; L.messy = true; }
  L.height = female ? rr(R, 0.94, 1.02) : rr(R, 0.96, 1.06);
  if (!female) L.beard = R() < (P.outfit === 'kebabOwner' ? 0.55 : 0.25);
  // clear what the crowd base may have put on that doesn't belong to the role
  const reset = () => { L.sunnies = false; L.dress = false; L.skirt = false; L.pat = null; L.team = undefined; L.teamTee = false; L.hivis = false; L.jacket = null; L.tie = null; L.lanyard = null; L.thongs = false; L.backpack = null; L.guitar = false; L.bottle = false; L.deliveryBag = null; L.cut = undefined; L.socks = undefined; L.hat = null; L.hatType = null; };
  const shoes = cols => { L.shoes = pk(R, cols); L.sneakers = L.shoes === 0x1a1a1a ? 0xf2f2f2 : 0xf7f7f7; };
  switch (P.outfit) {
    case 'kebabOwner':                                           // a dark polo, a white bib apron, dark trousers
      reset(); L.shirt = pk(R, [0x1a1a1a, 0x22252b, 0x2b3445]); L.neck = 'collar'; L.placket = false; L.sleeves = 'short';
      L.pat = 'apron'; L.shirt2 = 0xeeeeea; L.pants = pk(R, [0x1a1a1a, 0x2b2f36]); L.shoes = 0x151515; L.build = R() < 0.5 ? 'heavy' : null;
      L.hatType = 'cap'; L.hat = 0x1a1a1a; L.gloves = true; break;   // (a black cap and gloves at the spit: an Aussie kebab shop, 2026-10-26)
    case 'kebabWorker':                                          // a black tee or polo, a dark apron, a cap
      reset(); L.shirt = pk(R, [0x1a1a1a, 0xffffff]); L.neck = R() < 0.5 ? 'collar' : 'crew'; L.placket = false; L.sleeves = 'short';
      L.pat = 'apron'; L.shirt2 = L.shirt === 0xffffff ? 0x2b2b2b : 0x7a1f1f; L.pants = 0x1a1a1a; shoes([0x1a1a1a, 0xf2f2f2]);
      L.hatType = 'cap'; L.hat = pk(R, [0x1a1a1a, 0x7a1f1f]); L.gloves = true; break;
    case 'driver':                                               // casual-smart: a collared shirt or polo, chinos
      reset(); L.shirt = pk(R, [0xffffff, 0xdce8f5, 0x2b3445, 0x1a1a1a, 0xe6e6e6]); L.neck = 'collar'; L.placket = R() < 0.6; L.sleeves = pk(R, ['short', 'rolled']);
      L.pants = pk(R, [0xb9a585, 0x2b3445, 0x3a3d42]); L.shoes = pk(R, [0x151515, 0x3b2616]); break;
    case 'tourist': case 'backpacker':                           // a day pack, a hat by day, sunnies, a phone for the photos
      L.dress = false; L.skirt = false; L.team = undefined; L.teamTee = false; L.guitar = false; L.bottle = false; L.deliveryBag = null;
      L.backpack = pk(R, [0x2a5caa, 0x55603f, 0x1a1a1a, 0xe07b39, 0x3a6ea5, 0x8a939c]);
      if (day) { L.hatType = P.outfit === 'backpacker' ? pk(R, ['cap', 'bucket']) : pk(R, ['wide', 'cap', 'bucket']); L.hat = L.hatType === 'wide' ? pk(R, [0xe2d3ae, 0xf4efe3, 0xd6c296]) : pk(R, [0x1a1a1a, 0xffffff, 0xe9e2cf, 0x55603f]); L.sunnies = R() < 0.6; }
      if (L.thongs && R() < 0.6) { L.thongs = false; shoes([0xf2f2f2, 0x1a1a1a, 0x8a939c]); }
      if (L.neck === 'singlet' || L.neck === 'swimsuit' || L.neck === 'bikini') { L.neck = 'crew'; L.sleeves = 'short'; if (L.cut === 'briefs') L.cut = 'short'; }   // (sightseeing: a tee)
      L.camera = true; break;                                    // (src/characters2026_world.js: the phone up for photos)
    case 'local':
      L.dress = L.dress && female; L.team = R() < 0.15 ? L.team : undefined; if (!L.team) L.teamTee = false; L.guitar = false; L.deliveryBag = null; break;
    case 'student':                                              // a backpack, a uni lanyard, a long-sleeve top or a tee
      L.dress = false; L.skirt = false; L.guitar = false; L.deliveryBag = null; L.team = undefined; L.teamTee = false; L.pat = R() < 0.2 ? 'raglan' : null; L.shirt2 = 0xffffff;
      L.backpack = pk(R, [0x1a1a1a, 0x2b3445, 0x55603f, 0x8a939c, 0xaa2a3a]); L.lanyard = 0x1b4f9c; L.neck = 'crew'; L.sleeves = R() < 0.45 ? 'long' : 'short';
      if (L.cut === 'briefs') L.cut = 'short'; break;
    case 'tradie':
      L.female = false; L.hivis = true; L.lanyard = null; L.backpack = null; break;
    case 'bartender':                                            // a black shirt, sleeves rolled, black jeans
      reset(); L.shirt = 0x161616; L.neck = 'collar'; L.placket = true; L.sleeves = 'rolled'; L.pants = pk(R, [0x1a1a1a, 0x22252b]); shoes([0x1a1a1a]); break;
    case 'volunteer':                                            // a polo, a green apron, a cap, shorts
      reset(); L.shirt = pk(R, [0xffffff, 0x2b3445, 0x1f4e79]); L.neck = 'collar'; L.placket = false; L.sleeves = 'short';
      L.pat = 'apron'; L.shirt2 = pk(R, [0x2e6b3a, 0x1f5c3a]); L.pants = pk(R, [0xb9a585, 0x2b3445, 0x55603f]); L.cut = 'knee'; shoes([0xf2f2f2, 0x3b2616]);
      if (day) { L.hatType = R() < 0.6 ? 'cap' : 'wide'; L.hat = pk(R, [0x2e6b3a, 0x1f2a44, 0xe2d3ae]); } break;
    case 'intl':                                                 // everyday casual and a backpack (uni, a hostel, a day out)
      L.dress = L.dress && female; L.skirt = L.skirt && female; L.guitar = false; L.bottle = false; L.deliveryBag = null; L.team = undefined; L.teamTee = false;
      L.lanyard = null; L.backpack = pk(R, [0x1a1a1a, 0x2b3445, 0x55603f, 0x8a939c, 0x3a6ea5]);
      if (L.cut === 'briefs') L.cut = 'short';
      if (L.neck === 'singlet' || L.neck === 'swimsuit' || L.neck === 'bikini') { L.neck = 'crew'; L.sleeves = 'short'; } break;
    case 'commuter':
      L.lanyard = pk(R, [0x1b4f9c, 0x1a1a1a, 0x7a1f3d]); L.backpack = R() < 0.3 ? 0x1a1a1a : null; L.guitar = false; break;
  }
  if (!day) { L.sunnies = false; if (L.hatType && L.hatType !== 'cap') { L.hat = null; L.hatType = null; } }
  if (!female && (L.dress || L.skirt)) { L.dress = false; L.skirt = false; L.pants = 0x2b3445; L.cut = 'knee'; }
  L.archetype = persona;                                         // (the agent service's archetype: ai/data/archetypes.json)
  L.persona = persona;
  L.voiceId = C ? (C.voice || null) : P.voice;                   // (a crowd friend: null -> their crowd voice)
  L.kind = 'c26';
  return L;
}

/** the name for instance `key` of persona p (a stable pick) */
export function nameFor(persona, key, companion = null) {
  const pool = companion?.names || ROSTER[persona].names;
  return pool[hashStr(String(key)) % pool.length];
}

/**
 * Which sequence persona p plays now, when the player walks up and presses T / E.
 *   ctx: { hour, visits (times the player has been served by this character), played (Set of ids played already),
 *          spot (the place tag: 'wheel', 'riverside'...), R }
 * -> sequence id (one of ROSTER[p].seq's, never shuffled inside)
 */
export function chooseSequence(persona, ctx = {}) {
  const P = ROSTER[persona]; if (!P) return null;
  const R = ctx.R || Math.random, h = ctx.hour ?? 12.5, played = ctx.played || new Set(), S = P.seq;
  const fresh = list => { const f = (list || []).filter(id => !played.has(id)); return f.length ? f : list || []; };
  const one = list => { const l = fresh(list); return l.length ? l[Math.floor(R() * l.length) % l.length] : null; };
  switch (persona) {
    case 'kebab_owner_lebanese_1': {
      if ((h >= 22 || h < 4) && R() < 0.6) return 'kebab_post_valley_01';
      if ((ctx.visits || 0) >= 1 && R() < 0.65) return 'kebab_regular_01';
      if (R() < 0.08) return 'kebab_payment_01';
      return one(S.order);
    }
    case 'rideshare_indian_1': case 'rideshare_colombian_1': case 'rideshare_filipino_1':
      return played.size === 0 ? S.pickup[0] : one(S.chat) || S.pickup[0];
    case 'tourist_chinese_1':
      return ctx.spot === 'riverside' ? S.view[0] : S.ferry[0];
    case 'tourist_japanese_1':
      return (h >= 11 && h < 16 && R() < 0.5) || played.has('tourist_japanese_ibis_01') ? 'tourist_japanese_heat_01' : 'tourist_japanese_ibis_01';
    default: {
      const all = Object.values(S).flat();
      return one(all);
    }
  }
}
/** every sequence id a persona can play (player-facing + ambient) */
export function sequencesOf(persona) {
  const P = ROSTER[persona];
  return [...new Set([...Object.values(P.seq).flat(), ...(P.amb || []), ...(P.interrupt ? [P.interrupt] : [])])];
}
/** the voice direction of line i of sequence id: { emotion, intensity, delivery } (null: not one of ours) */
export function directionFor(id, i) {
  const ln = SEQUENCES26[id]?.lines?.[i];
  return ln ? { emotion: ln.emotion, intensity: ln.intensity, delivery: ln.delivery } : null;
}
/** the voice id that says role `role` of sequence `id` when spoken by persona instance P (companions / crowd: null) */
export function voiceForRole(persona, role) {
  const P = ROSTER[persona];
  if (!P) return null;
  if (role === P.role) return P.voice;
  // a crowd friend / customer / tourist with them: the one fixed voice that role is recorded in (data/sequences.json
  // role_voices; src/characters2026_world.js makes that companion look the part: their gender and age band)
  if (P.crowdVoices?.[role]) return P.crowdVoices[role];
  if (P.companion && role === P.companion.role) return P.companion.voice || null;
  for (const [, R] of Object.entries(ROSTER)) if (R.role === role && R !== P && R.amb?.some(a => P.amb?.includes(a))) return R.voice;   // (the owner in the worker's scene)
  return null;
}

// ------------------------------------------------------------------ the crowd's 30% (2026-10-18)
// The owner: "70% Aussies and then 30% of these people". An ordinary pedestrian (src/crowdlook.js crowdLook with
// ctx.mix) is, now and then, one of the international personas: a look of their age band and gender from the crowd's
// own clothes generator (their skin family's tones, nothing else: no props, no caricature), their own accented voice
// (VOICES26), their name, who they are in Brisbane (a background), and the persona as their identity (look.archetype:
// the agent service's ai/data/archetypes.json entry - its prompt, traits and background - so T talks to THAT person).
// Only personas with a recorded voice of the body's gender are used (a rideshare driver, a kebab-shop owner, a
// bartender... stay at their posts: src/characters2026_world.js).
//   CROWD_SHARE[arch]   how likely a crowd member of that kind is one of them (by place: student / tourist more on
//                       South Bank, the Mall; delivery riders mostly)
//   CROWD_PICK[arch]    which personas, how often
//   crowdPersona(arch, female, ctx, R) -> { persona, voice, age: [lo, hi], names, background } | null
export const CROWD_SHARE = { student: 0.55, tourist: 0.55, delivery: 0.65, casual: 0.33, office: 0.32, active: 0.25, gym: 0.25, beach: 0.18, fan: 0.08,
  older: 0.04, tradie: 0.05, council: 0.06, backpacker: 0, school: 0 };
const INTL = ['intl_colombian_1', 'intl_arab_1', 'intl_korean_1', 'intl_vietnamese_1'];
const W = (list, w) => Object.fromEntries(list.map(p => [p, w]));
export const CROWD_PICK = {
  student: { student_indian_1: 3, student_colombian_1: 3, student_nepali_1: 2, student_brazilian_1: 2, ...W(INTL, 2), local_indian_aus_1: 1, local_vietnamese_aus_1: 1 },
  tourist: { tourist_japanese_1: 3, tourist_korean_1: 3, intl_korean_1: 2, intl_colombian_1: 1, intl_arab_1: 1, intl_vietnamese_1: 1 },
  delivery: { ...W(INTL, 3), student_indian_1: 2, student_nepali_1: 2 },
  office: { local_vietnamese_aus_1: 3, local_indian_aus_1: 3, local_chinese_aus_1: 3, ...W(INTL, 1) },
  casual: { ...W(INTL, 2), student_indian_1: 1, student_colombian_1: 1, student_nepali_1: 1, student_brazilian_1: 1, local_vietnamese_aus_1: 2, local_indian_aus_1: 2,
    local_chinese_aus_1: 2, tourist_japanese_1: 0.5, tourist_korean_1: 0.5 },
  older: { local_chinese_aus_1: 1 }, tradie: { ...W(INTL, 1) }, council: { local_chinese_aus_1: 1, local_indian_aus_1: 1 },
};
for (const a of ['active', 'gym', 'beach', 'fan']) CROWD_PICK[a] = CROWD_PICK.casual;
// who they are in Brisbane, by what they're doing (the first of these the persona has)
const BG_BY_ARCH = { student: ['uni_student', 'language_school'], tourist: ['tourist', 'whv'], delivery: ['uni_rider', 'whv_rider'], office: ['whv', 'uni_student'] };
/** the persona's voices, ages and names by gender: { female: {voice, age, names} | null, male: ... } */
export function personaGenders(persona) {
  const P = ROSTER[persona]; if (!P) return { female: null, male: null };
  const out = { female: null, male: null };
  out[P.gender] = { voice: P.voice, age: P.age, names: P.names };
  const C = P.companion;
  if (C?.voice && C.gender && !out[C.gender]) out[C.gender] = { voice: C.voice, age: C.age || P.age, names: C.names || P.names };
  return out;
}
export function crowdPersona(arch, female, ctx = {}, R = Math.random) {
  let share = CROWD_SHARE[arch] ?? 0.2;
  if ((arch === 'student' || arch === 'tourist' || arch === 'casual') && (ctx.southBank || ctx.mall)) share = Math.min(0.75, share * 1.25);   // (QUT / the State Library / the Wheel / the Mall)
  if (!(R() < share)) return null;
  const pickW = CROWD_PICK[arch] || CROWD_PICK.casual, g = female ? 'female' : 'male';
  const cands = Object.entries(pickW).filter(([p]) => !REMOVED[p] && personaGenders(p)[g]);
  const tot = cands.reduce((a, [, w]) => a + w, 0);
  if (!tot) return null;
  let k = R() * tot, persona = cands[cands.length - 1][0];
  for (const [p, w] of cands) { k -= w; if (k < 0) { persona = p; break; } }
  const G = personaGenders(persona)[g], bgs = ROSTER[persona].backgrounds || [];
  const background = (BG_BY_ARCH[arch] || []).find(b => bgs.includes(b)) || null;
  return { persona, voice: G.voice, age: G.age, names: G.names, background, fam: ROSTER[persona].fam };
}
