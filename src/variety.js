// Variety for the most-repeated lines (2026-10-18: the owner, "create variety ... put some expressions, make it more
// exciting based on the situation"). The audio play log (logs/audio_plays.jsonl, docs/voice_variety_2026.md) showed a
// handful of lines said far more than their siblings: the radio host's welcome, the SERT / POLAIR radio and PA, the
// eshays' "Cops! Split!", the screams, Dazza's bucket, the stolen-car call, Jas's scooter pitch, Esteban and Paula, the
// crackheads' begging / threats / muttering, "Police! Don't move!".
// Each FAMILY here is a pool: the original line(s) stay in it (said exactly as before, from their own recordings) and
// new versions join them, each RECORDED in its voice with its own emotion / intensity / delivery (the speech-cache key:
// voice + emotion + delivery + words, as the 2026 dialogue pass). A shuffle-bag per family (and per voice for NPC
// families) plays every version once before any repeats and never the same one twice in a row; versions can be tied
// to the moment (`when`: the hour, the storm, the wanted level).
//
//   node tools/build_variety.mjs            -> data/variety_2026.json (every render) + docs/voice_variety_2026.md part (c)
//   python -m ai.tools.pregen_lines --only variety --jobs 1 --rpm 20     records them (resumable)
//
// Where it plugs in (one call each, the voice path is unchanged):
//   subtitle lines ('Who: "words"' through main.js subtitle -> sfx.say -> src/voices.js): varyText(text) picks the
//     version; its voice / emotion / delivery are registered as voice directions by its words (Voices.directions,
//     with family: the audio log's situation) - src/swat.js say, src/crime.js (the first-star call),
//     src/missions/index.js speak, main.js (the welcome)
//   NPC lines (src/agentlink.js sayLine with r.voice_id: eshays, crackheads, the 2026 characters' sequences):
//     varyNpc(text, voice) -> { text, emotion, intensity, delivery, family } when the line is in a family and the
//     version is recorded in that voice (else null: said as it came)
//   screams (src/voices.js warmReal / scream): SCREAM_VARIANTS joins the scream list
import { Voices } from './voices.js';
import { Reactions } from './reactions.js';   // (a family of a whole bank: its lines, once data/reactions.json is loaded)

// ---------------------------------------------------------------- how they sound
const RADIO = 'a police radio dispatcher, crackly two-way radio, clipped and procedural, broad Queensland';
const RADIO_URGENT = 'a police radio dispatcher over sirens, crackly radio, urgent and fast, broad Queensland';
const POLAIR = 'a police helicopter loudspeaker over rotor noise: heavily amplified, flat and commanding, broad Queensland';
const SERT = 'a tactical police officer bellowing through a balaclava, sharp and commanding, broad Queensland';
const HOST = 'a commercial radio breakfast host, big grin, broad Brisbane, punchy';
const ESH = 'nasal broad Aussie eshay';
const OCKER = 'raspy, jittery, broad ocker Aussie';
const DAZZA = 'a gravelly old Brisbane busker, broad Queensland, laconic';
const JAS = 'a bubbly young Brisbane scooter-hire guide, broad Aussie, cheeky';
const CO_M = 'a Colombian man in Brisbane, natural Colombian Spanish-accented English';
const CO_F = 'a Colombian woman in Brisbane, natural Colombian Spanish-accented English';
const CH = ['ch_au_m1', 'ch_au_m2', 'ch_au_m3'];
const ESHV = ['eshay_m', 'eshay_m_2', 'eshay_m_3'];

// family: { who (what the log calls them), kind: 'sub' (a subtitle line: one voice per version) | 'npc' (said in the
//   speaker's own voice: every version recorded in each of `voices`), voices, emotion / intensity / delivery
//   (defaults), originals (the lines it replaces now and then; they stay in the pool), cooldown (s: a family that
//   fires in bursts - an eshay pack all yelling at once - says it once), path (the code), lines: [text | [text, {...}]] }
//   a version's own: voice, emotion, intensity, delivery, when ('morning' | 'day' | 'evening' | 'night' | 'storm' |
//   'calm' (wanted <= 3) | 'urgent' (wanted >= 4), several: all must hold)
export const FAMILIES = {
  // ======================================================== the radio host's welcome (every game start)
  welcome: { who: 'Radio host (welcome)', kind: 'sub', voices: ['radio_host'], emotion: 'excited', intensity: 0.95, delivery: HOST,
    originals: ["G'day mate. Welcome to Brisbane."], path: 'src/main.js (the first frame: the welcome) -> varyText -> sfx.say',
    lines: [
      ["Rise and shine, Brissie! Coffee's on, the river's sparkling. Welcome to Brisbane!", { when: 'morning', emotion: 'excited', delivery: `${HOST}, bright and bouncy, the first coffee kicking in` }],
      ["Morning, legends! Another stinker on the way. Welcome to Brissie, slip, slop, slap!", { when: 'morning', emotion: 'happy', delivery: `${HOST}, sunny and cheeky` }],
      ["G'day, G'day! Sun's out, sky's blue, and you're in Brisbane. Get amongst it!", { when: 'day', emotion: 'excited', delivery: `${HOST}, pumped, practically shouting` }],
      ["Hello Brisvegas! Middle of the day, middle of the city. Welcome aboard, mate!", { when: 'day', emotion: 'happy', delivery: `${HOST}, warm and booming` }],
      ["Arvo, Brisbane! Sun's going down over the river. Welcome to the best city in the country!", { when: 'evening', emotion: 'warm', delivery: `${HOST}, golden-hour mellow, smiling` }],
      ["Good evening, Brissie! Lights are on, the bats are out. Welcome to town, mate.", { when: 'evening', emotion: 'teasing', delivery: `${HOST}, smooth and playful` }],
      ["Night owls of Brisbane, welcome! City's all lit up and the night's still young.", { when: 'night', emotion: 'warm', delivery: `${HOST}, late-night smooth, low and wry` }],
      ["Still up? Course you are. Welcome to Brisbane after dark. Behave yourself. Or don't.", { when: 'night', emotion: 'sarcastic', intensity: 0.8, delivery: `${HOST}, dry late-night wit, a knowing chuckle` }],
      ["Welcome to Brissie, where it's raining sideways and nobody brought a brolly!", { when: 'storm', emotion: 'excited', delivery: `${HOST}, laughing at the weather` }],
      ["Welcome to Brisbane, mate! Beautiful one day. Bloody hot the next.", { emotion: 'teasing', delivery: `${HOST}, deadpan punchline, then a big laugh` }],
    ] },
  // ======================================================== SERT / POLAIR on the police radio (4-5 stars)
  radio_sert_only: { who: 'Police radio (SERT up)', kind: 'sub', voices: ['police_m'], emotion: 'protective', intensity: 0.85, delivery: RADIO_URGENT,
    originals: ['All units, SERT activated. BearCat en route to the POI.'], path: "src/swat.js radio('radio_sert_only') (4 stars) -> say -> varyText",
    lines: [
      ['All units, SERT has been activated. Armoured vehicle rolling to the POI.', { voice: 'police_f' }],
      ['Be advised, SERT is go. All units hold your perimeter.', {}],
      ['SERT callout confirmed. BearKat en route, ETA two minutes.', { voice: 'police_f' }],
      ['All units, tactical team responding. Keep clear of the offender.', {}],
      ["Comms to all units: SERT's on the way. Do not engage, I repeat, do not engage.", { emotion: 'stressed', intensity: 1.0 }],
      ['SERT activated. Get those civvies off the street, people.', { voice: 'police_f', emotion: 'stressed' }],
      ["He's not stopping. SERT is activated. All units, lock it down.", { emotion: 'furious', intensity: 1.0 }],
      ['Righto, all units, SERT has the job now. Ground units contain and hold.', { delivery: RADIO, intensity: 0.75 }],
    ] },
  radio_polair_up: { who: 'Police radio (POLAIR up)', kind: 'sub', voices: ['police_m'], emotion: 'protective', intensity: 0.9, delivery: RADIO_URGENT,
    originals: ['POLAIR 2 is overhead the city with a SERT marksman on board.'], path: "src/swat.js radio('radio_polair_up') (5 stars) -> say -> varyText",
    lines: [
      ['POLAIR 2 overhead now. Marksman on board. All units, clear the line of fire.', {}],
      ['Be advised, the chopper is up. POLAIR 2 has eyes on the city.', { voice: 'police_f' }],
      ['POLAIR 2 on station over the CBD. Sniper on board, weapons free on my call.', { emotion: 'furious', intensity: 1.0 }],
      ["Air support's up. POLAIR 2 tracking the offender from above.", { voice: 'police_f', delivery: RADIO }],
      ['POLAIR 2, wheels up and overhead. Ground units, follow our directions.', {}],
      ["Chopper's up, people. If he can see the sky, we can see him.", { voice: 'police_f', emotion: 'deadpan' }],
      ['POLAIR 2 joining the pursuit. SERT marksman in the door.', { emotion: 'stressed', intensity: 1.0 }],
      ['All units, POLAIR 2 is overhead. Nowhere left to run for this one.', { intensity: 0.8, delivery: RADIO }],
    ] },
  radio_stand_down: { who: 'Police radio (stand down)', kind: 'sub', voices: ['police_m'], emotion: 'tired', intensity: 0.6, delivery: RADIO,
    originals: ['All units, SERT stand down. POLAIR 2 returning to Archerfield.'], path: "src/swat.js radio('radio_stand_down') -> say -> varyText",
    lines: [
      ["All units, stand down. POLAIR 2 heading home. Good work, everyone.", { voice: 'police_f' }],
      ['SERT stand down. POLAIR 2 returning to base. Resume normal patrols.', {}],
      ["Stand down, stand down. Chopper's heading back to Archerfield.", { emotion: 'annoyed', intensity: 0.7 }],
      ["That's it, all units, stand down. Somebody owes POLAIR a fuel bill.", { voice: 'police_f', emotion: 'deadpan' }],
    ] },
  // ======================================================== the first-star police call (src/crime.js)
  radio_stolen: { who: 'Police radio (first star)', kind: 'sub', voices: ['police_m'], emotion: 'neutral', intensity: 0.6, delivery: RADIO,
    originals: ['All units, stolen vehicle in the CBD.', 'Units respond, offender last seen in the city.'],
    path: 'src/crime.js (first wanted star: the call) -> varyText -> subtitle + scanner',
    lines: [
      ['All units, reports of a vehicle theft in the CBD. Respond.', { voice: 'police_f' }],
      ['Units in the city, keep an eye out. Stolen vehicle, last seen heading through the CBD.', {}],
      ['Dispatch to city units: car stolen, driver making off. Respond, please.', { voice: 'police_f' }],
      ['Any unit near the CBD, we have a stolen vehicle. Approach with caution.', {}],
      ["Another one, folks. Stolen car in the city. Someone go have a look.", { voice: 'police_f', emotion: 'deadpan', intensity: 0.7 }],
      ['All units, a member of the public reports their car just got pinched in the city.', { emotion: 'annoyed', intensity: 0.6 }],
      ['City units, offender on the move in the CBD. Respond code two.', {}],
      ["Units respond. Offender's in the city and he's not being subtle about it.", { voice: 'police_f', emotion: 'sarcastic', intensity: 0.7 }],
    ] },
  // ======================================================== POLAIR's loudspeaker
  polair_car: { who: 'POLAIR (PA)', kind: 'sub', voices: ['police_m'], emotion: 'protective', intensity: 0.95, delivery: POLAIR,
    originals: ['Stop the vehicle and get out with your hands up!'], path: "src/swat.js say('polair_stop_vehicle') (you're driving) -> varyText", lines: [
      ['This is the police helicopter. Pull over NOW and step out of the vehicle!', {}],
      ['Driver! Stop the car! Hands out the window where we can see them!', { emotion: 'furious', intensity: 1.0 }],
      ['Stop the vehicle. You cannot outrun a helicopter, mate.', { emotion: 'deadpan', intensity: 0.8 }],
      ['We have you on camera. Every move. Pull over.', { emotion: 'deadpan', intensity: 0.85 }],
      ["Pull over, mate. You're on the six o'clock news already.", { emotion: 'taunt', intensity: 0.8 }],
    ] },
  polair_foot: { who: 'POLAIR (PA)', kind: 'sub', voices: ['police_m'], emotion: 'protective', intensity: 0.95, delivery: POLAIR,
    originals: ['Police helicopter. Stop where you are and get down on the ground!', 'We can see you. There is nowhere to go.'],
    path: "src/swat.js say('polair_foot' | 'polair_see_you') (you're on foot) -> varyText", lines: [
      ['Police! Get down on the ground! Arms out wide!', { emotion: 'furious', intensity: 1.0 }],
      ['Stay where you are! Do not move! Police helicopter!', {}],
      ['Stop running. Get on your knees. Hands on your head.', { intensity: 0.85 }],
      ["There's nowhere to hide. We can see you from up here.", { emotion: 'taunt', intensity: 0.8 }],
      ['Police helicopter. You are surrounded. Stop now.', {}],
      ["Look up, mate. Yeah. That's us.", { emotion: 'deadpan', intensity: 0.8, delivery: `${POLAIR}, bone-dry` }],
    ] },
  polair_gunner: { who: 'POLAIR (PA)', kind: 'sub', voices: ['police_m'], emotion: 'furious', intensity: 1.0, delivery: POLAIR,
    originals: ['Armed offender! Gunner, you are cleared to fire!'], path: "src/swat.js say('polair_gunner') -> varyText", lines: [
      ['Armed offender confirmed! Marksman, cleared to engage!', {}],
      ['Weapon sighted! Gunner, you are weapons free!', { emotion: 'stressed' }],
      ['Drop the weapon NOW or we will fire!', {}],
      ["He's armed! Take the shot, take the shot!", { emotion: 'stressed' }],
    ] },
  sert_shout: { who: 'QPS SERT', kind: 'sub', voices: ['police_m'], emotion: 'furious', intensity: 1.0, delivery: SERT,
    originals: ["Police! Don't move!"], path: "src/swat.js say('sert_dont_move') (an arrest on foot) -> varyText", lines: [
      ['Police! Freeze!', {}],
      ["Don't you move! Police!", {}],
      ['Police! Stay right there! Do not move!', { emotion: 'protective' }],
      ['On the ground! Police! Now, now, NOW!', { emotion: 'stressed' }],
      ["Police! Not one more step, mate!", {}],
    ] },
  // ======================================================== mission givers who say hello every time you walk past
  dazza_hello: { who: 'Dazza', kind: 'sub', voices: ['tradie_m'], emotion: 'grumble', intensity: 0.8, delivery: DAZZA,
    originals: ['Some mongrel nicks me bucket every Thursday. Stand guard for a set?'], path: "src/missions/index.js speak('busk_hello') -> varyText",
    lines: [
      ["Oi, you. Look like you can handle yourself. Mind me bucket while I play?", { emotion: 'curious' }],
      ["Every flamin' Thursday some grub pinches me takings. Keep an eye out for us?", { emotion: 'annoyed' }],
      ["Righto, mate. You guard the bucket, I'll play the hits. Deal?", { emotion: 'happy', intensity: 0.7 }],
      ["Me bucket's been nicked three weeks running. Three! Stand guard, will ya?", { emotion: 'annoyed', intensity: 0.9 }],
      ["G'day. Got a set to play and a bucket to protect. Reckon you're the man for it?", { emotion: 'warm' }],
      ["Thieving mongrels round here, mate. Watch me bucket and I'll shout ya a pie.", { emotion: 'grumble' }],
      ["You again! Good. Bucket's out, guitar's tuned. Keep the vultures off, yeah?", { emotion: 'happy' }],
    ] },
  jas_hello: { who: 'Jas', kind: 'sub', voices: ['aus_f_young'], emotion: 'excited', intensity: 0.9, delivery: JAS,
    originals: ["G'day! Never been on a scooter? First ride's on me. Hop on!"], path: "src/missions/index.js speak('first_hello') -> varyText",
    lines: [
      ["Hey hey! First time on a scooter? It's on the house. Jump on!", {}],
      ["G'day, newbie! First ride's free, no catch. Well, small catch. Wear a helmet.", { emotion: 'teasing' }],
      ["Oi! You look like a scooter person. First one's free, go on!", { emotion: 'teasing' }],
      ["Welcome, welcome! Grab a scooter, it's on me. Promise it's easier than it looks.", { emotion: 'happy' }],
      ["Never ridden one? Mate, you'll love it. Free ride, right here, hop on!", {}],
      ["Morning! Fancy a scoot? First ride on me, the city's waiting!", { when: 'morning', emotion: 'happy' }],
      ["Arvo! Perfect time for a scoot. First one's free, mate!", { when: 'evening', emotion: 'warm' }],
      ["Raining? Pfft. Scooters don't mind a bit of rain. First ride's free, hop on!", { when: 'storm', emotion: 'teasing' }],
    ] },
  jas_intro: { who: 'Jas', kind: 'sub', voices: ['aus_f_young'], emotion: 'excited', intensity: 0.9, delivery: JAS,
    originals: ["Welcome to Brisbane! Grab a scooter, they're right here, and scoot up Adelaide Street to Anzac Square. Go on!"],
    path: "src/missions/index.js speak('first_intro') -> varyText", lines: [
      ["Right! Grab a scooter, any one, and scoot up Adelaide Street to Anzac Square. Easy peasy!", {}],
      ["Here's the deal: scooter, Adelaide Street, Anzac Square. Follow the beam. Off ya go!", { emotion: 'teasing' }],
      ["Welcome to Brissie! Hop on a scooter and ride up Adelaide Street to Anzac Square. Go, go, go!", { intensity: 1.0 }],
      ["Scooters are right here, mate. Up Adelaide Street to Anzac Square, and mind the buses!", { emotion: 'warm' }],
      ["First stop, Anzac Square! Grab a scooter and scoot up Adelaide Street. I'll be watching!", { emotion: 'happy' }],
      ["Okay, newbie. Scooter. Adelaide Street. Anzac Square. Easiest ride of your life. Go!", { emotion: 'deadpan', delivery: `${JAS}, mock-serious, then giggling` }],
      ["Righto! Scoot up Adelaide Street to Anzac Square. Keep left, wave at the bus drivers!", { emotion: 'excited' }],
      ["Your mission, should you choose to accept it: scooter, Adelaide Street, Anzac Square. Go on!", { emotion: 'teasing', delivery: `${JAS}, a dramatic movie-trailer voice, then laughing` }],
    ] },
  // ======================================================== the eshays
  eshay_cops: { who: 'Eshay', kind: 'npc', voices: ESHV, emotion: 'afraid', intensity: 0.85, cooldown: 1.6,
    originals: ['Cops! Split!', 'Jacks! Run, boys!'], path: 'src/eshays.js speak (bank cops_afraid) -> agentlink sayLine -> varyNpc', lines: [
      ['Jacks! Jacks! Leg it!', { delivery: `a panicked shriek, already running, ${ESH}` }],
      ["Shit, it's the jacks! Scatter!", { delivery: `panicking, voice cracking, ${ESH}` }],
      ['Boys! Five-oh! Go, go, go!', { delivery: `a frantic yell, waving the boys off, ${ESH}` }],
      ["Oi, coppers! I'm gone, lad!", { delivery: `half laughing, half terrified, sprinting, ${ESH}` }],
      ['Bail! Jacks are here, bail!', { delivery: `a high-pitched screech, ${ESH}` }],
      ['Split up, boys! Different ways!', { delivery: `urgent, breathless, ${ESH}` }],
      ["Run, lad! They've seen us!", { delivery: `terrified and out of breath, ${ESH}` }],
      ["Nah, nah, not the jacks! Not today!", { emotion: 'pleading', delivery: `whining, scrambling away, comedic, ${ESH}` }],
      ['Eshay, they got the dogs! Run!', { delivery: `pure panic, cracking up into a scream, ${ESH}` }],
      ["See ya, boys! Every man for himself!", { emotion: 'excited', delivery: `cackling as he bolts, ${ESH}` }],
    ] },
  eshay_greet: { who: 'Eshay', kind: 'npc', voices: ESHV, emotion: 'neutral', intensity: 0.55, originals: ['Oi oi.'],
    path: 'src/eshays.js speak (bank greet_neutral) -> agentlink sayLine -> varyNpc', lines: [
      ['Oi oi oi.', { delivery: `a lazy sing-song, chin up, ${ESH}` }],
      ['Ayy, what\'s good, lad?', { emotion: 'happy', delivery: `cocky and friendly, ${ESH}` }],
      ['Oi. Nice kicks.', { emotion: 'teasing', delivery: `sizing them up, smirking, ${ESH}` }],
      ['Eshay, lad.', { delivery: `a slow nod, too cool, ${ESH}` }],
      ['Yeah, what?', { emotion: 'annoyed', intensity: 0.6, delivery: `bored and suspicious, ${ESH}` }],
    ] },
  // ======================================================== a passer-by who saw someone hit: "Somebody help! Quick!"
  // (data/reactions.json hit_witness, said in ~40 crowd voices: each version is recorded in three voices across the
  //  age / gender bands - 27 renders, not 40 a version - and a speaker gets one recorded in their own band)
  help_witness: { who: 'Pedestrian (saw someone hit)', kind: 'band', voices: ['aus_m_mid'], emotion: 'horror', intensity: 0.95,
    originals: ['Somebody help! Quick!'], path: "src/reactions.js say('hit_witness') -> agentlink sayLine -> varyNpc (a version in the speaker's band)", lines: [
      ["Quick, somebody help 'em!", { voices: ['aus_m_mid_3', 'aus_f_young_2', 'aus_m_old_2'], delivery: 'a passer-by screaming for help at a crash, frantic, broad Brisbane' }],
      ['Call Triple Zero! Now! Somebody!', { voices: ['aus_f_mid_6', 'aus_m_young_2', 'aus_f_old_3'], emotion: 'afraid', intensity: 1.0, delivery: 'pointing and yelling, voice cracking with panic' }],
      ['Is anyone a doctor?! Anyone?!', { voices: ['aus_f_mid_10', 'aus_m_mid_7', 'aus_f_old'], delivery: 'shouting to the crowd, desperate' }],
      ['Help! Over here! We need help!', { voices: ['aus_m_young_3', 'aus_f_mid_3', 'aus_m_old_4'], emotion: 'afraid', delivery: 'waving both arms, shouting down the street' }],
      ['Someone get an ambo, quick!', { voices: ['aus_m_mid_5', 'aus_f_young_4', 'aus_m_old_2'], intensity: 0.9, delivery: 'urgent, already on their knees beside the person, broad Aussie' }],
      ["Don't just stand there, help 'em!", { voices: ['aus_f_mid_12', 'aus_m_young_4', 'aus_f_old_2'], emotion: 'angry', intensity: 1.0, delivery: 'furious at the onlookers, shouting' }],
      ['Oh God, someone do something!', { voices: ['aus_f_young_3', 'aus_m_mid_8', 'aus_f_old_3'], emotion: 'afraid', intensity: 1.0, delivery: 'near tears, panicking' }],
      ['Get help! Somebody get help!', { voices: ['aus_m_young', 'aus_f_mid_5', 'aus_m_old_3'], delivery: 'a hoarse scream, frantic' }],
      ['First aid! Does anyone know first aid?!', { voices: ['aus_f_mid_13', 'aus_m_mid_4', 'aus_f_young_2'], emotion: 'stressed', delivery: 'calling out, scared but trying to take charge' }],
    ] },
  // ======================================================== the crackheads (every line in each of their voices)
  ch_beg: { who: 'Crackhead (begging)', kind: 'npc', voices: CH, emotion: 'pleading', intensity: 0.75,
    originals: ['*ch_beg'], path: "src/reactions.js say('ch_beg') -> agentlink sayLine -> varyNpc", lines: [
      ["Oi, champion! Spare a coin for a legend?", { delivery: `wheedling, fake-charming, ${OCKER}` }],
      ["Bro, bro, bro. Five bucks. I'll owe ya forever.", { delivery: `fast and desperate, ${OCKER}` }],
      ["Can ya help a bloke out? Just for the train, eh.", { delivery: `mumbling, eyes darting, ${OCKER}` }],
      ["I'm not even gonna lie, it's for a sausage roll.", { emotion: 'deadpan', delivery: `honest to a fault, comedic, ${OCKER}` }],
      ["You got any of them gold coins jinglin' round?", { delivery: `hopeful, twitchy, ${OCKER}` }],
      ["Mate. Mate. Mate. You got a smoke? Half a smoke?", { delivery: `relentless and twitchy, ${OCKER}` }],
      ["Me cousin's in hospital, true story. Need a few bucks.", { emotion: 'sad', delivery: `a sob story, laying it on thick, ${OCKER}` }],
      ["Spare change? Spare anything? Chips? Half a chip?", { delivery: `desperate, comedic, ${OCKER}` }],
      ["You look rich, bruz. Rich and generous, yeah?", { emotion: 'teasing', delivery: `flattering, grinning, ${OCKER}` }],
      ["Gimme two bucks and I'll tell ya a secret. Deadset.", { emotion: 'curious', delivery: `conspiratorial whisper, ${OCKER}` }],
    ] },
  ch_aggro: { who: 'Crackhead (threats)', kind: 'npc', voices: CH, emotion: 'angry', intensity: 0.95,
    originals: ['*ch_aggro'], path: "src/reactions.js say('ch_aggro') -> agentlink sayLine -> varyNpc", lines: [
      ["Oi! You think you're better than me?!", { delivery: `spitting fury, ${OCKER}` }],
      ["Come back 'ere, ya sook!", { delivery: `screaming down the street, ${OCKER}` }],
      ["I know where you live! ...Probably!", { delivery: `furious, then unsure, comedic, ${OCKER}` }],
      ["You're dead meat, bruz! Dead meat!", { delivery: `unhinged, fist shaking, ${OCKER}` }],
      ["Don't you look at me like that!", { delivery: `paranoid and livid, ${OCKER}` }],
      ["I'll flog ya! Swear on me mum!", { delivery: `ranting, jittery, ${OCKER}` }],
      ["Yeah, walk off, ya gutless wonder!", { emotion: 'taunt', delivery: `jeering, ${OCKER}` }],
      ["Oi! I'm talkin' to you! Yeah, YOU!", { delivery: `bellowing, pointing, ${OCKER}` }],
    ] },
  ch_mutter: { who: 'Crackhead (muttering)', kind: 'npc', voices: CH, emotion: 'mutter', intensity: 0.4,
    originals: ['*ch_mutter'], path: "src/reactions.js say('ch_mutter') -> agentlink sayLine -> varyNpc", lines: [
      ["Pigeons are in on it... all of 'em...", { delivery: `paranoid mumbling, ${OCKER}` }],
      ["Where'd I park me trolley...", { delivery: `confused, searching, ${OCKER}` }],
      ["Shoulda gone to Roma Street... shoulda...", { delivery: `regretful mumbling, ${OCKER}` }],
      ["Ten bucks... ten bucks and a durry... sorted...", { delivery: `counting under his breath, ${OCKER}` }],
      ["Nobody listens... nobody...", { emotion: 'sad', delivery: `glum muttering, ${OCKER}` }],
      ["Bin chickens know what's up... they know...", { delivery: `conspiratorial mutter, ${OCKER}` }],
      ["Who's got me lighter... who's got it...", { delivery: `patting his pockets, mumbling, ${OCKER}` }],
      ["Hot... too hot... bloody Brisbane...", { emotion: 'grumble', delivery: `wilting in the heat, ${OCKER}` }],
    ] },
  // ======================================================== Esteban and Paula (the 2026 characters: their own voices)
  esteban_tips: { who: 'Esteban', kind: 'npc', voices: ['v26_intl_co_m'], emotion: 'excited', intensity: 0.95, delivery: CO_M,
    originals: ['Parce, guess how much tip I got today.'], path: 'src/sequences.js (intl_colombian_tips_01) -> agentlink sayLine -> varyNpc', lines: [
      ['Parce, guess how much tips I made today. Guess!', { delivery: `${CO_M}, bursting to tell, building it up` }],
      ['Parcera, you will not believe my tips today.', { emotion: 'teasing', delivery: `${CO_M}, a dramatic hush` }],
      ['Okay, okay. Today\'s tips. Are you ready?', { delivery: `${CO_M}, drumroll energy, grinning` }],
      ['Ay, parce, my tips today. Sit down for this one.', { emotion: 'deadpan', delivery: `${CO_M}, mock-serious` }],
      ["Parce, parce. Today's tips. You ready to cry?", { emotion: 'excited', delivery: `${CO_M}, laughing already, slapping his knee` }],
    ] },
  esteban_answer: { who: 'Esteban', kind: 'npc', voices: ['v26_intl_co_m'], emotion: 'deadpan', intensity: 1.0, delivery: CO_M,
    originals: ["Two dollars and a 'cheers, mate'."], path: 'src/sequences.js (intl_colombian_tips_01) -> varyNpc', lines: [
      ["Two dollars. And a thumbs up.", { delivery: `${CO_M}, flat, a dramatic pause, comedic` }],
      ["One gold coin and a 'you're a legend'.", { delivery: `${CO_M}, deadpan, comedic` }],
      ["Two bucks. And the guy said 'cheers, mate'. Very generous.", { emotion: 'sarcastic', delivery: `${CO_M}, dripping sarcasm` }],
    ] },
  paula_zero: { who: 'Paula', kind: 'npc', voices: ['v26_intl_co_f'], emotion: 'curious', intensity: 0.9, delivery: CO_F,
    originals: ["Ay no, don't tell me. Zero?"], path: 'src/sequences.js (intl_colombian_tips_01) -> varyNpc', lines: [
      ["Ay no. Let me guess. Nothing?", { delivery: `${CO_F}, wincing, already laughing` }],
      ["No me digas. Zero again?", { emotion: 'teasing', delivery: `${CO_F}, teasing, giggling` }],
      ["Ay, parce. Don't say it. Nada?", { delivery: `${CO_F}, covering her face, laughing` }],
    ] },
  paula_rain: { who: 'Paula', kind: 'npc', voices: ['v26_intl_co_f'], emotion: 'stressed', intensity: 1.0, delivery: CO_F,
    originals: ["Ay no, it's raining again. Sideways!"], path: 'src/sequences.js (intl_colombian_rain_01) -> varyNpc', lines: [
      ["Ay, no! The rain again! It's coming sideways!", { delivery: `${CO_F}, shrieking, bag over her head` }],
      ["¡Qué es esto! Rain, sideways, in my face!", { emotion: 'annoyed', delivery: `${CO_F}, outraged, laughing` }],
      ["Ay, Dios. Brisbane rain doesn't fall. It attacks.", { emotion: 'deadpan', delivery: `${CO_F}, soaked, dry and comedic` }],
      ["Again with the rain! My hair, parce, my hair!", { delivery: `${CO_F}, wailing, comedic` }],
    ] },
};

// (the screams' new versions: src/screams.js SCREAM_VARIANTS, played by src/voices.js scream)
export { SCREAM_VARIANTS } from './screams.js';

// ---------------------------------------------------------------- the versions, flattened
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
export const VARIANTS = {};         // id -> { id, family, text, voices, emotion, intensity, delivery, when }
const byFamily = {}, byOrig = new Map();
// a bank's lines as a family's originals ('*ch_beg': every line of data/reactions.json ch_beg, registered by
// registerOriginals once the banks are loaded - src/reactions.js load - so the words are never duplicated here)
export function registerOriginals(fam, texts) {
  const F = FAMILIES[fam]; if (!F) return;
  for (const t of texts || []) if (!byOrig.has(norm(t))) { byOrig.set(norm(t), fam); (F._orig ||= []).push(t); }
}
for (const [fam, F] of Object.entries(FAMILIES)) {
  byFamily[fam] = F.lines.map((x, i) => {
    const [text, o = {}] = Array.isArray(x) ? x : [x];
    const v = o.voices || (o.voice ? [o.voice] : F.voices);
    const V = { id: `${fam}.${i + 1}`, family: fam, text, voices: v, emotion: o.emotion || F.emotion, intensity: o.intensity ?? F.intensity ?? 0.8,
      delivery: o.delivery ?? F.delivery ?? '', when: o.when ? String(o.when).split(/[ ,]+/) : null };
    VARIANTS[V.id] = V;
    return V;
  });
  for (const t of F.originals) if (!t.startsWith('*')) registerOriginals(fam, [t]);
}
// subtitle versions are said by their words (main.js subtitle -> sfx.say -> src/voices.js): their direction by words
for (const V of Object.values(VARIANTS)) {
  if (FAMILIES[V.family].kind !== 'sub') continue;
  const k = norm(V.text);
  if (!Voices.directions.has(k)) Voices.directions.set(k, { voice: V.voices[0], emotion: V.emotion, intensity: V.intensity, delivery: V.delivery, family: V.family });
}

// ---------------------------------------------------------------- the moment
// set by main.js: () => ({ hour (0-24), storm (bool), wanted (stars) })
export const Variety = { context: null, clock: () => (typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000), stats: { picks: 0, varied: 0, kept: 0, cooled: 0 } };
function fits(V, c) {
  if (!V.when) return true;
  const h = c?.hour ?? 12;
  for (const w of V.when) {
    if (w === 'morning' && !(h >= 5 && h < 11)) return false;
    if (w === 'day' && !(h >= 11 && h < 17)) return false;
    if (w === 'evening' && !(h >= 17 && h < 21)) return false;
    if (w === 'night' && !(h >= 21 || h < 5)) return false;
    if (w === 'storm' && !c?.storm) return false;
    if (w === 'calm' && (c?.wanted ?? 0) > 3) return false;
    if (w === 'urgent' && (c?.wanted ?? 0) < 4) return false;
  }
  return true;
}

// ---------------------------------------------------------------- the shuffle-bags
// A bag holds every choice once (the versions this voice has, plus ORIGINAL once per original line: "say it as it
// came"); a draw takes the first that fits the moment and isn't the last one said, so every choice comes round before
// any repeats and nothing is said twice in a row. One bag per family (and voice, for NPC families).
const ORIGINAL = '__original__';
const bags = new Map();
export function makeBag(items, rng = Math.random) {
  const B = { items: items.slice(), left: [], last: null, rng };
  B.draw = (ok = () => true) => {
    for (let pass = 0; pass < 2; pass++) {
      if (!B.left.length) {
        B.left = B.items.slice();
        for (let i = B.left.length - 1; i > 0; i--) { const j = Math.floor(B.rng() * (i + 1)); [B.left[i], B.left[j]] = [B.left[j], B.left[i]]; }
      }
      let i = B.left.findIndex(x => x !== B.last && ok(x));
      if (i < 0 && B.left.some(x => ok(x)) && B.items.filter(x => ok(x)).length === 1) i = B.left.findIndex(x => ok(x));   // (only one fits: it can repeat)
      if (i >= 0) { const x = B.left.splice(i, 1)[0]; B.last = x; return x; }
      if (pass === 0 && B.left.length < B.items.length) { B.left = []; continue; }        // (what's left doesn't fit now: a fresh round)
    }
    return null;
  };
  return B;
}
// a crowd voice's age / gender band ('m_young' ... 'f_old'; tradies are men in the middle band; '' for anyone else)
export const bandOf = v => (/^tradie_m/.test(v || '') ? 'm_mid' : (/^aus_([mf])_(young|mid|old)/.exec(v || '') || []).slice(1).join('_'));
// (a 'band' family: each version is recorded in a few voices across the bands, not in every crowd voice; a speaker
//  gets a version recorded in their own band - sel 'band:<band>')
const hasVoice = (V, sel) => (!sel ? true : sel.startsWith('band:') ? V.voices.some(v => bandOf(v) === sel.slice(5)) : V.voices.includes(sel));
function bagFor(fam, voice) {
  const key = fam + '|' + (voice || '');
  let B = bags.get(key);
  if (!B) {
    const F = FAMILIES[fam];
    const mine = byFamily[fam].filter(V => hasVoice(V, voice)).map(V => V.id);
    const n = Math.max(1, Math.min(mine.length, (F._orig || F.originals).length));
    B = makeBag([...mine, ...Array.from({ length: n }, () => ORIGINAL)]);
    // (ORIGINAL entries are the same string: "not the last one" applies to them as one choice)
    bags.set(key, B);
  }
  return B;
}
const lastSaid = new Map(), cool = new Map();
/** the version to say instead of `text` (a family's original line), in `voice` (NPC families: only versions recorded
 *  in it) -> null (not a family line: say it as it came), { keep: true, family } (the original this time),
 *  { drop: true, family } (a family on cooldown), or the version { text, emotion, intensity, delivery, family, id } */
let banksIn = false;
function ensureBanks() {
  if (banksIn || !Reactions.ready) return;
  banksIn = true;
  for (const [fam, F] of Object.entries(FAMILIES)) for (const o of F.originals) if (o.startsWith('*')) registerOriginals(fam, Reactions.banks?.[o.slice(1)]?.lines);
}
export function pickVariant(text, voice = '') {
  ensureBanks();
  const fam = byOrig.get(norm(text));
  if (!fam) return null;
  const F = FAMILIES[fam];
  Variety.stats.picks++;
  const now = Variety.clock();
  if (F.cooldown) { if (now < (cool.get(fam) || 0)) { Variety.stats.cooled++; return { drop: true, family: fam }; } cool.set(fam, now + F.cooldown); }
  const sel = F.kind === 'npc' ? voice : F.kind === 'band' ? 'band:' + bandOf(voice) : '';
  const c = Variety.context?.() || null, key = fam + '|' + sel;
  const B = bagFor(fam, sel);
  const prev = lastSaid.get(key);
  const id = B.draw(x => (x === ORIGINAL ? norm(text) !== prev : fits(VARIANTS[x], c) && norm(VARIANTS[x].text) !== prev));
  if (!id || id === ORIGINAL) { Variety.stats.kept++; lastSaid.set(key, norm(text)); return { keep: true, family: fam }; }
  const V = VARIANTS[id];
  Variety.stats.varied++; lastSaid.set(key, norm(V.text));
  let out = F.kind === 'npc' ? voice : V.voices[0];
  if (F.kind === 'band') {                    // (a voice of the speaker's band it was recorded in: the same one for the same speaker)
    const vs = V.voices.filter(v => bandOf(v) === bandOf(voice));
    out = vs.includes(voice) ? voice : vs[[...String(voice)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % vs.length];
  }
  return { id, text: V.text, voice: out, emotion: V.emotion, intensity: V.intensity, delivery: V.delivery, family: fam };
}
/** a subtitle line ('Who: "words"' or just the words): the same with this time's words (unchanged when not a family
 *  line or the original's turn) */
export function varyText(line) {
  const m = /^([^:"]+):\s*"([^"]+)"(.*)$/s.exec(line || '');
  const words = m ? m[2] : line;
  const p = pickVariant(words);
  if (!p || p.keep || p.drop) return line;
  return m ? `${m[1]}: "${p.text}"${m[3]}` : p.text;
}
/** an NPC line said in `voice` (src/agentlink.js sayLine) -> null (as it came) | { drop } | { text, emotion, ... } */
export function varyNpc(text, voice) {
  if (!voice) return null;
  ensureBanks();
  const fam = byOrig.get(norm(text));
  const kind = FAMILIES[fam]?.kind;
  if (!fam || (kind !== 'npc' && kind !== 'band')) return null;
  if (!byFamily[fam].some(V => hasVoice(V, kind === 'band' ? 'band:' + bandOf(voice) : voice)) || (kind === 'band' && !bandOf(voice))) return null;   // (no version in this voice / band)
  const p = pickVariant(text, voice);
  return p && !p.keep ? p : p?.keep ? { keep: true, family: p.family } : null;
}
/** the family a line belongs to (an original or a version), for the audio log */
export function familyOf(text) {
  const k = norm(text);
  return byOrig.get(k) || Object.values(VARIANTS).find(V => norm(V.text) === k)?.family || null;
}
export function resetVariety() { bags.clear(); lastSaid.clear(); cool.clear(); }
