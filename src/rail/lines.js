// The city trains' announcements (stage 1, 2026-10-28): what the trains and the stations say, in the wording the
// research found (TRAINS.md 4.1 / 4.2: the station name and the platform side before each stop, "stand clear of the
// doors" after the bells, "mind the gap", the guard's casual PA, the platform calls at the big stations), with the parody
// operator (Bananaland Rail) and card (the Hooroo card). Every line is a fixed sentence (no clock times, no numbers that
// change), so each can be recorded once and played for every player, exactly as src/metro/lines.js does. Stage 1 records
// nothing: every line is a caption only (ctx.subtitle). The integrator may record them later (a 'rail' source in
// ai/tools/pregen_lines.py, as its 'metro' one; one request at a time) and then pass `voiced` (a Set of the recorded ids,
// or true) so createRailLines hands those to sfx.say as well; the bells and chimes are synthesised by src/rail/audio.js
// either way.
//
//   const L = createRailLines({ subtitle, sfx, voiced, now() })   (voiced: a Set of recorded ids | true; default none)
//   L.say(id, where)          where: 'aboard' (the train's PA, everywhere in the car) | { x, z } (a platform speaker
//                             or a person: positional) -> the line said, or null (cooling down / unknown / queued)
//   L.sayNow(id, where)       a line with its moment (the owner's three: now.<station>, at.<station>, doors.stand): now,
//                             over whatever the PA was saying (the same speaker: that stops), and the queue is dropped
//   L.prepare(id)             fetch and decode a recorded line ahead of its moment, so it doesn't start late on a phone
//   L.update(dt)              runs the queue (one announcement at a time: the next waits for the last to finish)
//   L.text(id)                the words of a line (tests, the HUD)
//   ids:                      now.<station>, at.<station>, doors.stand (2026-11-06: the ones the trains say now);
//                             next.<station>.<L|R>, arrive.<station>[.<line>], doors.closing, mind.gap (their old lines for the same moments: kept and recorded, not said);
//                             stops.<destination>,
//                             welcome, beyond, terminates, card.<on|off|broke>, platform.<track>.<station>.<destination>, platform.yellow,
//                             guard.<late|held|estop>.<morning|afternoon|evening|night>, officer.<gate|check|ok|fine|paid|run|edge>
import { PATTERNS } from './timetable.js';
import { crackPool, crackStory } from './crackhead.js';

// ---------------------------------------------------------------- the voices (ai/data/voices.json)
// The real automated voice is a warm male General-Australian voice (TRAINS.md 4.1); the brief for this pass asked for a
// calm female PA voice, and the cast has one made for recorded announcements (announcer_f): PA_VOICE is the one line to
// change if the owner wants the man's voice back.
export const PA_VOICE = 'announcer_f';
export const GUARD_VOICE = 'aus_m_mid_8';                 // an everyday Brisbane bloke, on the train's PA from the rear cab
export const OFFICER_VOICE = { m: 'aus_m_mid', f: 'aus_f_mid' };
const PA_DELIVERY = 'a calm recorded train announcement on a station or carriage PA: neutral Australian woman, unhurried, clear and even';
// The owner's own words for the train's three moments (2026-11-06): a man's voice, Australian, one voice for all of them (the owner: "male not woman"). The other PA lines keep PA_VOICE until asked.
export const TRAIN_PA_VOICE = 'aus_m_mid_2';              // (en-au-podcaster-2: clear, medium pitch, a native Australian voice)
const TRAIN_PA_DELIVERY = 'a calm recorded train announcement on a carriage PA: an Australian man, unhurried, clear and even';
const GUARD_DELIVERY = 'a train guard talking on the carriage PA from the rear cab: casual, friendly, a little muffled, everyday Brisbane accent';
const OFFICER_DELIVERY = 'a rail network officer on a Brisbane platform or in a carriage: firm but friendly, broad Brisbane accent';
const SHOUT_DELIVERY = 'a rail network officer shouting after someone on a Brisbane platform: sharp, broad Brisbane accent';

export const STATION_NAMES = Object.freeze({ roma_street: 'Roma Street', central: 'Central', south_brisbane: 'South Brisbane', south_bank: 'South Bank', fortitude_valley: 'Fortitude Valley' });
// the stops of each line track as data/rail/network.json has them (tools/test_rail_ride.mjs holds the two equal):
// [station, platform, side the doors open (seen from the cab, along the travel)]
export const RAIL_STOPS = Object.freeze({
  'xr-s': [['fortitude_valley', '1', 'R'], ['central', '1', 'R'], ['roma_street', '4', 'R'], ['south_brisbane', '1', 'L'], ['south_bank', '1', 'L']],
  'xr-n': [['south_bank', '2', 'L'], ['south_brisbane', '2', 'L'], ['roma_street', '6', 'L'], ['central', '3', 'L'], ['fortitude_valley', '2', 'R']],
  'w-e': [['roma_street', '9', 'R'], ['central', '6', 'R'], ['fortitude_valley', '4', 'R']],
  'w-w': [['fortitude_valley', '3', 'R'], ['central', '5', 'R'], ['roma_street', '8', 'R']],
});
const LINE_OF = { 'xr-s': 'cross-river', 'xr-n': 'cross-river', 'w-e': 'western', 'w-w': 'western' };
/** a place name as an id piece */
export const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

// where each service really goes after the city (TRAINS.md 5.1-5.3: the through-routed lines; the short workings end
// before the line's end). terminates: the service ends there (a short working); the rest stop all stations unless said.
const AFTER = {
  'Varsity Lakes': 'all stations to Beenleigh, then express to Helensvale, then all stations to Varsity Lakes',
  'Domestic Airport': 'all stations to Eagle Junction, then the International and Domestic Airports',
};
const SHORT = new Set(['Bowen Hills', 'Cannon Hill', 'Northgate']);
/** every destination a track's trains carry (src/rail/timetable.js PATTERNS) */
export function destinationsOf(trackId) {
  const P = PATTERNS[trackId]; if (!P) return [];
  const s = new Set();
  for (const row of [P.base, ...P.periods.map(p => p.list)].flat()) s.add(row[1]);
  return [...s].sort();
}

// ---------------------------------------------------------------- the lines
const RAW = [];
const add = (id, text, o = {}) => RAW.push({ id, text, secs: o.secs || 0, voice: o.voice || PA_VOICE, emotion: o.emotion || 'neutral', delivery: o.delivery || PA_DELIVERY,
  who: o.who || 'PA', bank: o.bank || id.split('.')[0], intensity: o.intensity ?? 0.4, prio: o.prio ?? 1, situation: o.situation || '' });

// on board, automated: approaching a station (the name and the platform side: TRAINS.md 4.1 src)
for (const k of ['roma_street', 'central', 'south_brisbane', 'south_bank']) for (const side of ['L', 'R']) {
  add(`next.${k}.${side}`, `The next station is ${STATION_NAMES[k]}. Doors will open on the ${side === 'L' ? 'left' : 'right'}-hand side.`,
    { situation: 'aboard: about 30 s before the train stops at the station (the side the platform is on)' });
}
// the owner's three (2026-11-06), said by src/rail/audio.js: coming in, stopped, doors closing. Every station a train in data/rail/network.json stops at
for (const [k, name] of Object.entries(STATION_NAMES)) {
  add(`now.${k}`, `Now arriving at ${name} station. If this is your station, prepare to disembark. Customers are reminded the exit buttons are located in the middle of the doors.`,
    { voice: TRAIN_PA_VOICE, delivery: TRAIN_PA_DELIVERY, secs: 10.2, situation: 'aboard: the train is coming in to the station, before it stops' });
  add(`at.${k}`, `${name} station, mind the gap.`, { voice: TRAIN_PA_VOICE, delivery: TRAIN_PA_DELIVERY, situation: 'aboard or on the platform beside the train: it has just stopped, after the beep' });
}
add('doors.stand', 'Doors closing, please stand clear.', { voice: TRAIN_PA_VOICE, delivery: TRAIN_PA_DELIVERY, situation: 'aboard or on the platform beside the train: after the ping, before all the doors close' });
// on board, automated: at the platform (not said since the owner's lines above, 2026-11-06: the recordings stay)
add('arrive.roma_street.cross-river', 'This is Roma Street. Change here for trains to Ipswich and Springfield.', { bank: 'arrive', situation: 'aboard: stopped at Roma Street on a cross-river train' });
add('arrive.roma_street.western', 'This is Roma Street. Change here for trains to the Gold Coast, Beenleigh and Cleveland.', { bank: 'arrive', situation: 'aboard: stopped at Roma Street on a western train' });
add('arrive.central', 'This is Central. Change here for trains to the Airport, Doomben and Sunshine Coast lines.', { situation: 'aboard: stopped at Central (underground)' });
add('arrive.south_brisbane', 'This is South Brisbane.', { situation: 'aboard: stopped at South Brisbane' });
add('arrive.south_bank', 'This is South Bank.', { situation: 'aboard: stopped at South Bank' });
// on board, automated: pulling out (the service's stopping pattern)
const dests = new Set(); for (const t of Object.keys(RAIL_STOPS)) for (const d of destinationsOf(t)) dests.add(d);
for (const d of [...dests].sort()) {
  add(`stops.${slug(d)}`, SHORT.has(d) ? `This train stops at all stations to ${d}, where this train terminates.` : `This train stops at ${AFTER[d] || 'all stations to ' + d}.`,
    { bank: 'stops', situation: `aboard: pulling out of a station on a ${d} service` });
}
add('doors.closing', 'Doors closing. Please stand clear of the doors.', { situation: 'after the door bells, aboard or on the platform beside the train (TRAINS.md 4.1 src)' });
add('mind.gap', 'Please mind the gap when stepping on or off the train.', { situation: 'aboard or on the platform as the doors open, now and then' });
add('welcome', 'Welcome aboard this Bananaland Rail service.', { situation: 'aboard: the doors have closed at the station you got on at' });
add('beyond', 'This train continues beyond the city. Customers for the city stations, please alight here.', { situation: 'aboard: the last stop before the line leaves the map' });
add('terminates', 'This train terminates here. Please take all your belongings with you.', { situation: 'aboard: the last stop of a short working' });
// the platform's automated calls (TRAINS.md 4.2): the next train on this platform, where it stops
for (const [tid, stops] of Object.entries(RAIL_STOPS)) {
  for (let i = 0; i < stops.length; i++) {
    const [k, plat] = stops[i];
    if (k === 'fortitude_valley' || k === 'central') continue;          // (the Valley is off the map; Central is underground: no platform in play)
    const rest = stops.slice(i + 1).map(s => STATION_NAMES[s[0]]);
    for (const d of destinationsOf(tid)) {
      const tail = SHORT.has(d) ? `all stations to ${d}` : AFTER[d] || `all stations to ${d}`;
      const via = rest.length ? `stopping at ${rest.length > 1 ? rest.slice(0, -1).join(', ') + ' and ' + rest[rest.length - 1] : rest[0]}, then ${tail}` : `stopping ${tail}`;
      add(`platform.${tid}.${k}.${slug(d)}`, `The next train on platform ${plat} is the ${d} service, ${via}.`,
        { bank: 'platform', situation: `on ${STATION_NAMES[k]} platform ${plat}: a ${d} train about a minute away (${LINE_OF[tid]})` });
    }
  }
}
add('platform.yellow', 'Please stand behind the yellow line.', { bank: 'platform', situation: 'on a platform as a train comes in' });
// the guard (casual, from the rear cab: TRAINS.md 4.2)
for (const [part, hi] of [['morning', 'Morning folks'], ['afternoon', 'Afternoon folks'], ['evening', 'Evening folks'], ['night', 'Evening folks']]) {
  add(`guard.late.${part}`, `${hi}, this is your guard speaking. We're running a few minutes late due to an earlier fault at Bowen Hills. Apologies for the delay.`,
    { voice: GUARD_VOICE, delivery: GUARD_DELIVERY, who: 'Guard', bank: 'guard', intensity: 0.5, prio: 2, situation: 'aboard: the train is running more than two minutes late' });
  add(`guard.held.${part}`, `${hi}, we're just being held at a red signal here. Shouldn't be too long.`,
    { voice: GUARD_VOICE, delivery: GUARD_DELIVERY, who: 'Guard', bank: 'guard', intensity: 0.5, prio: 2, situation: 'aboard: a signal holds the train between stations' });
  add(`guard.estop.${part}`, `Sorry about that, ${part === 'night' || part === 'evening' ? 'folks' : 'everyone'}. That was an emergency brake application. Someone was on the tracks. We'll be on our way shortly.`,
    { voice: GUARD_VOICE, delivery: GUARD_DELIVERY, who: 'Guard', bank: 'guard', emotion: 'concerned', intensity: 0.6, prio: 1, situation: 'aboard: the driver made an emergency stop for someone on the track' });
}
// the Hooroo card reader at the gates (a cheerful little chip voice: TRAINS.md 7's parody card)
add('card.on', "G'day!", { who: 'Hooroo card', bank: 'card', voice: 'announcer_f', delivery: 'a cheerful little electronic card-reader voice, two syllables, bright', situation: 'you tap on at the gates' });
add('card.off', 'Hooroo!', { who: 'Hooroo card', bank: 'card', voice: 'announcer_f', delivery: 'a cheerful little electronic card-reader voice, two syllables, bright', situation: 'you tap off at the gates' });
add('card.broke', 'Insufficient funds. Hooroo.', { who: 'Hooroo card', bank: 'card', voice: 'announcer_f', delivery: 'a cheerful little electronic card-reader voice, a bit sad', situation: 'you tap on with less than fifty cents' });
// the network officers (fare gates and inspections: src/rail/hazard.js)
const off = (id, text, o = {}) => add(`officer.${id}`, text, { voice: OFFICER_VOICE.m, delivery: OFFICER_DELIVERY, who: 'Network officer', bank: 'officer', intensity: 0.6, ...o });
off('gate', 'Oi! Tap on, mate.', { emotion: 'annoyed', delivery: SHOUT_DELIVERY, intensity: 0.8, situation: 'you walk onto a platform without tapping on, an officer sees it' });
off('check', 'Tickets please. Hooroo cards out, thanks folks.', { situation: 'aboard: a ticket inspection starts in your carriage' });
off('ok', 'Thanks, mate. You\'re right.', { situation: 'aboard: your card shows you tapped on' });
off('fine', 'No tap on? That\'s a hundred and fifty dollar fine, mate.', { emotion: 'stern', situation: 'aboard: you did not tap on' });
off('paid', 'Cheers. Tap on next time, yeah?', { situation: 'aboard: you paid the fine' });
off('run', 'Oi! Come back here!', { emotion: 'angry', delivery: SHOUT_DELIVERY, intensity: 0.9, situation: 'you got off without paying the fine' });
off('edge', 'Stand behind the yellow line!', { emotion: 'alarmed', delivery: SHOUT_DELIVERY, intensity: 0.8, situation: 'you stand at the platform edge as a train passes' });

// ---------------------------------------------------------------- the train's crackhead (src/rail/crackhead.js; 2026-11-09)
// One on every train, never violent: nonsense, conspiracies, bad jokes, asking for ciggies and a dollar, cheeky names for whoever stands
// over him - nothing sexual or hateful, no slurs (the players look school-age). The street crackheads' voice (src/variety.js CH).
// (the voice, 2026-11-09 - the owner's pick by ear from every male Gemini voice, the method in docs/VOICE_PROMPTING.md: Sadachbia as a
//  "Very drunk aggressive Australian bogan" (ai/data/voices.json crackhead_bogan), the pace in the delivery, and the acting in the words:
//  short shouted bursts, the swearing in capitals, Google's own tags - <shout> <growl> <snort> <cackle> ... - where a sound happens)
export const CRACK_VOICE = 'crackhead_bogan';
const CRACK_DELIVERY = 'very drunk and slurring, speaking rapidly';
// his lines acted (docs/VOICE_PROMPTING.md): the words as written, then by the moment they're for - "Oi! Oi!" (lots, the owner),
// a sound tag at the start, a laugh or a growl before the last bit, the swearing shouted. The same every build (a hash of the id)
const _h = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 4294967296; };
const SWEARS = /\b(fuckin|fuckwit|fuck|dog cunt|shit-cunt|cunt|wanker|mongrel|tight-arse|bastard)\b/gi;
const beforeLast = (t, tag) => { const p = t.split(/(?<=[.!?])\s+/); if (p.length < 2) return t; p[p.length - 1] = tag + ' ' + p[p.length - 1]; return p.join(' '); };
export function crackAct(pool, id, text) {
  if (/^</.test(text)) return text;                                   // (written acted already)
  const r = _h(id), r2 = _h(id + '~');
  let t = text.replace(SWEARS, w => w.toUpperCase()).replace(/\b(HA){2,}H?A?!?|Hahaha!?/g, '<cackle> HAHAHA!');
  const oi = /^oi\b/i.test(t), lead = (tag, oiFirst) => { t = oi ? `${tag} ${t}` : `${tag} ${oiFirst}${t}`; };
  if (pool === 'hit') t = '<argh> ' + t;
  else if (pool === 'bump') t = '<argh> ' + t;
  else if (pool === 'esc4' || pool === 'esc5' || pool === 'swear') { lead('<shout>', 'OI! OI! '); t = beforeLast(t, '<growl>'); }
  else if (pool === 'esc2') t = '<sigh> ' + t;
  else if (pool === 'esc3' || pool === 'ignore') lead(r < 0.5 ? '<tsk>' : '<snort>', 'Oi! ');
  else if (pool === 'esc6') t = '<grunt> ' + t;
  else if (pool === 'paid') { t = '<shout> ' + t; t = beforeLast(t, '<laugh>'); }
  else if (pool === 'mutter') t = (r < 0.5 ? '<sigh> ' : '<snort> ') + t;
  else if (['ask', 'esc0', 'esc1', 'quiz', 'you', 'more', 'paxgo', 'pax'].includes(pool)) lead('<snort>', r < 0.6 ? 'Oi! Oi! ' : 'Oi! ');
  else if (pool === 'story') t = (r < 0.5 ? '<snort> ' : '') + t;
  else if (r < 0.35) lead('<snort>', 'Oi! Oi! '); else if (r < 0.55) lead('<shout>', 'OI! ');
  if (pool !== 'story' && pool !== 'paid' && !/<cackle>|<growl>/.test(t) && r2 < 0.35 && /hey[!.?]?$|[!?]$/.test(t)) t = beforeLast(t, '<cackle>');
  return t;
}
/** the words of an acted line as shown in a caption: the tags out */
export const crackWords = text => text.replace(/<[^>]+>\s*/g, '').replace(/\s{2,}/g, ' ').trim();
const ck = (pool, n, text, emotion = 'excited', o = {}) => { const id = `crack.${pool}.${n}`; add(id, crackAct(pool, id, text), { voice: CRACK_VOICE, delivery: o.delivery || CRACK_DELIVERY, who: 'Bloke on the train', bank: 'crack', emotion, intensity: o.intensity ?? 0.9, situation: o.situation || `the train crackhead: ${pool}` }); crackPool(pool, id); };
// (2026-11-09, the owner: "Heavy australian accent with slangs ... maybe queensland accent": Queensland words - hey at the end, Brissie,
//  Brisvegas, the Valley, Goldie, port, togs, bubbler, servo, bottle-o, arvo, cane toads - and the general ocker; no real brands or teams)
// walking the aisle: nonsense, conspiracies, jokes
[
  'Deadset, the bin chickens run this town, hey. Every one of em. Ever seen a baby ibis? Exactly!',
  'Fair dinkum, I used to train bin chickens. Got the sack. Too good at it, apparently.',
  'This train\'s goin\' backwards, hey. I can feel it in me flamin\' knees.',
  'Who put a tunnel under Brissie? Nobody asked me! I live here, ya galahs!',
  'Strewth. I invented the meat pie, hey. Some drongo pinched it off me in ninety-four.',
  'Rush hour me left foot. Nobody\'s rushin\'. Look at youse, sittin\' there like stunned mullets!',
  'Me cousin\'s a koala, hey. Long story. He\'s spewin\' at me, won\'t even look at me.',
  'Ha! Ha ha! Just remembered somethin\' funny. Yeah nah, it\'s gone. It\'s cooked.',
  'The moon\'s just the sun at night wearin\' a hat, hey. Think about it, champ.',
  'Been on this train since Thursdee. What day is it? Don\'t tell us. Don\'t wanna know.',
  'Knock knock. ... Who\'s there? ... Nobody, ya drongo, it\'s a train, there\'s no door! Ha!',
  'River\'s brown cos the fish are shy, hey. They\'re hidin\'. Respect the fish, mate.',
  'Reckon I could drive this train. Left, right, choo choo. Easy as, hey.',
  'Every time I blink, someone shifts Brisvegas a bit. I\'m watchin\' you, Brissie.',
  'Had a dream I was a sausage roll. Best arvo of me life, deadset.',
  'Seagulls know things, hey. Don\'t trust their little faces. Bloody oath.',
  'Me nan\'d flog every one of youse at cards. She\'s ninety. Cheats like a mongrel, but.',
  'What\'s the diff between a magpie and me? I don\'t swoop! Usually! Ha!',
  'These seats are haunted, hey. All of em. Sit down, ya sooks! Ha!',
  'I\'m not lost. I\'m explorin\'. No map. On purpose. Fair dinkum.',
  'They put somethin\' in the bubbler so we can\'t hear the trees talkin\'. Heard em once. Rude as.',
  'Woo! Train life! Brisvegas! Yeah! ... Sorry. Sorry. Got a bit excited, hey.',
  'Had a blue with a goanna once. It won. We\'re mates now.',
  'Why\'s it called a carriage? Where\'s the horse? I want the flamin\' horse!',
  'Put your ear on the window, you can hear the ocean at Goldie. Yeah nah, that\'s the aircon.',
  'I\'m a genius, me. Big ideas. Like, thongs for dogs. Little ones. Four each.',
  'Some mongrel pinched me thongs at the lagoon. Both of em! Who nicks two thongs? A professional, hey.',
  'I know the bloke who runs the trains. Trevor. Trev! Slow down, mate!',
  'Air smells like a Tuesdee. Don\'t like it, hey.',
  'Clouds look like sheep, hey. Sky sheep. Someone\'s gotta count em. Not me, I\'m flat out.',
  'I\'m on a roll today! What sorta roll? A sausage roll! Ha! Gotcha!',
  'Doctor says eat more veggies. Had a potato scallop from the servo. Counts, hey.',
  'Drop bears are real. Seen one in the Valley. Pinched me sanga.',
  'You know what this train needs? A barbie. Snags in the aisle. Everyone gets one, no wukkas.',
  'I yarn to the possums at night. Only ones who listen. Bit judgy but.',
  'Ha! You hear that? Yeah nah? Me neither. Weird, hey.',
  'One day I\'m gonna be famous. On the telly. For somethin\'. Not sure what yet.',
  'Don\'t look at me like that! I\'m havin\' a ripper day! Best day! Woo!',
  'The government\'s hidin\' a whole extra day in the week. Found it once. It was a Wednesdee.',
  'Why do me legs keep walkin\'? Didn\'t tell em to. Cooked, hey.',
  'Hot as today, hey. Hotter than a servo pie. Hotter than me nan\'s temper.',
  'Wish I brought me togs. Not for swimmin\'. Just wanna wear em.',
  'Cane toads are the real bosses of Queensland, hey. Bloody oath. Ugly, but they got heart.',
  'Off to the bottle-o after this. For a lemonade. I\'ve changed, hey.',
].forEach((t, i) => ck('rant', i, t, i % 3 === 0 ? 'happy' : i % 3 === 1 ? 'excited' : 'annoyed'));
// (2026-11-09, the owner: "make him say non sense stuff like a true crackhead in train")
[
  "Who stole me left shoe?! ... I'm wearin' it. Good. Good. Crisis over, hey.",
  "The train's breathin'! Can youse hear it? Breathin'! ... Nah, that's me.",
  "I'm the captain now! CAPTAIN! Everyone sit down! ... Youse are sittin'. Good crew.",
  "I can see sounds, ya know. That door sounds purple.",
  "Me mate Gazza reckons the moon's a big servo pie. Gazza's an idiot. It's a pasty.",
  "Toot toot! TOOT TOOT! ... Why's no one else doin' it? It's a TRAIN!",
  "If ya lick the window ya can taste Ipswich. Don't, though. I did.",
  "I been awake since Christmas. Which Christmas? ... Yes.",
  "Bin chickens are just dinosaurs that gave up, hey. Like me!",
  "Shh! Shh! Everyone listen! ... Nah, I lost it. It was a good one too.",
  "Ya know what this train needs? A spa. And a dog. A spa dog.",
  "I'm not drunk, the TRAIN's drunk! Look at it wobblin'!",
  "Mum said I'd amount to nothin'. Joke's on her, I'm on a TRAIN!",
  "Who wants to arm wrestle? ... I'll use me left. I'm left... I'm somethin'.",
  "There's a bloke in me head who sings jingles. All day. Make it stop, hey!",
].forEach((t, i) => ck('rant', 44 + i, t, i % 2 ? 'excited' : 'happy'));
// asking the carriage for things
[
  'Anyone lend us a durry? Just one. I\'ll give it back. Prob\'ly.',
  'Chuck us a gold coin for the bus? ... I\'m on a train. Don\'t worry about it, hey.',
  'Who\'s got a lighter? Not for nothin\'. Just wanna hold one.',
  'Spare a dollar? Fifty cents? A button? I\'ll take a button, no wukkas.',
  'Dart? Anyone? Yeah nah? Tough crowd, hey. Tough flamin\' crowd.',
  'Lend us two bucks, legend? I\'m good for it. Deadset. Mostly.',
  'Anyone seen me other thong? Blue one. Ish.',
  'Who wants a really good rock? It\'s just a rock. But it\'s a ripper.',
  'Got any chips? Even the broken ones at the bottom of the packet. Love them ones, hey.',
  'Havin\' a lend? Nah, I\'m collectin\' for a good cause. Me. I\'m the cause.',
  'Anyone got a spare Hooroo card? Mine\'s cooked. Like me, hey.',
  'Lend us your port, champ? Just wanna see what\'s in it. Kiddin\'! Kiddin\'.',
].forEach((t, i) => ck('ask', i, t, 'pleading', { situation: 'the train crackhead asks the carriage for a ciggie or money' }));
// the train coming in to a stop
[
  'Ooh, we\'re stoppin\'! Hang on to somethin\', youse! Not me but. I\'m right.',
  'This my stop? Is it? Yeah nah. Maybe. What\'s me stop, hey?',
  'Brakes, brakes, brakes! Woah! Easy, Trev!',
  'Here we go, here we go, new people! Fresh faces! G\'day fresh faces!',
  'Everyone act normal, hey, we\'re comin\' into a station.',
  'Slowin\' down. Hate slowin\' down. Life\'s too short, mate!',
].forEach((t, i) => ck('stop', i, t, 'excited', { situation: 'the train crackhead: the train is braking for a station' }));
// stood at a platform, doors open
[
  'Welcome aboard, legends! Mind the gap! Mind the me!',
  'G\'day new people! Don\'t sit there, that seat bites, hey!',
  'Oi, you on the platform! Yeah you! Nice hat! ... You haven\'t got a hat. Get a hat, ya galah!',
  'Doors are open! Freedom! ... Yeah nah, I\'m stayin\'. Warm in here, hey.',
  'Hurry up, hurry up, train don\'t wait! Except when it does!',
  'Come on in, heaps of room, I don\'t bite! Much!',
].forEach((t, i) => ck('doors', i, t, 'excited', { situation: 'the train crackhead shouts as the doors open at a station' }));
// after the train's announcements
[
  'Who said that? Who\'s talkin\'? Show yourself, ya flamin\' robot!',
  'Yeah yeah, mind the gap. Mind your own business, mate!',
  'That voice lives in the roof, hey! Been lookin\' for him for years!',
  'Doors closin\'! Doors closin\'! Ha! I can do it too, hey!',
  'Stand clear of the doors? Stand clear of ME! Ha!',
  'Polite bloke, that voice. Nobody\'s ever that polite to me, hey.',
].forEach((t, i) => ck('pa', i, t, 'mocking', { situation: 'the train crackhead answers the train\'s announcement' }));
// in a tunnel (the windows go dark)
[
  'Who turned the lights off? Hello? Is it night? Did I miss night, hey?',
  'Tunnel! Love a tunnel. Underground like worms now. Wriggle wriggle.',
  'Spooky! Woooo! Nobody panic. I\'m panickin\' a little bit, hey.',
  'Under Brissie. Under all the cars. Under the... more dirt. Heaps of dirt.',
  'Hold your breath, everyone! Yeah nah, you don\'t have to. But ya could.',
  'Dark in here. Good. Now nobody can see me dancin\', hey.',
].forEach((t, i) => ck('tunnel', i, t, 'scared', { situation: 'the train crackhead as the train goes into a tunnel and the windows go dark' }));
// to the other passengers
[
  'Nice shoes, mate. Comfy? Can I have a go? Yeah nah? Fair enough.',
  'You look like me cousin Daz. You Daz? You\'re not Daz. Daz has more teeth.',
  'Whatcha readin\'? Is it about me? Should be, hey.',
  'Lady, your port\'s beautiful. Hang on to it but. Not from me. From the bin chickens.',
  'Wake up, mate, you\'re missin\' the whole train! Look at it! Ripper, isn\'t it?',
  'You on the phone? Tell em I said g\'day! G\'day! ... They didn\'t say g\'day back, hey.',
].forEach((t, i) => ck('pax', i, t, 'happy', { situation: 'the train crackhead talks to another passenger' }));
// to you, standing over him (this screen's own)
[
  'G\'day champ! Lend us a durry? No? Course not. Look at ya.',
  'Oi sunshine! Ya look like ya need a hug. Not from me. I\'m sticky, hey.',
  'Oi legend! Chuck us a gold coin? I\'ll sing ya a song. A bad one.',
  'What are you lookin\' at, eyebrows? ... Yeah nah, I\'m kiddin\', they\'re lovely eyebrows.',
  'Big fella! You work out? Ya look like ya work out. I work out. In me head.',
  'Oi chief! You a cop? Ya look like a cop. Yeah nah, cops have better shoes.',
  'G\'day turbo! Where ya off to? Can I come? Got nothin\' on, hey.',
  'Oi boss! Lend us your phone? Just wanna ring me koala.',
  'You again! Followin\' me? Fair enough, I\'m very interestin\', hey.',
  'Mister fancy pants! Got a dart for your old mate? I\'m your old mate now.',
  'Oi drongo! ... Nah, it\'s a compliment where I\'m from. Deadset.',
  'Oi sport! Rock paper scissors for a dollar? I always go rock. Don\'t tell no one.',
].forEach((t, i) => ck('you', i, t, 'cheeky', { situation: 'the train crackhead talks straight to the player standing near him' }));
// you stand there saying nothing
[
  'Don\'t ignore me! I\'m standin\' right here! Easy to see, hey!',
  'Fine. Be like that. Got other mates. On the train. Somewhere.',
  'Rude! Me nan\'d clip your ear for that, ya galah.',
  'Helloooo? Anyone home? Lights are on but nobody\'s lendin\' durries.',
  'Too good for me, are ya? Too good for a free yarn? Your loss, champ.',
  'Yeah righto. I see ya. I see everythin\'. Mostly, hey.',
].forEach((t, i) => ck('ignore', i, t, 'annoyed', { situation: 'the train crackhead: the player stands near him and ignores him' }));
// hit (he flinches and complains: he never fights back)
[
  'Ow! What was that for?! I was bein\' nice, hey!',
  'Oi! That hurt! I\'m tellin\' Trev!',
  'Ow, me ribs! Ya mongrel! ... Sorry. Sorry. But ow!',
  'Settle down! I\'m a lover, not a fighter! Bad lover. Not a fighter!',
  'Help! Help! Someone! ... Nobody\'s helpin\'. Typical Brissie.',
  'What\'d I do? I only asked for a durry!',
  'Ahh! Me face! Me beautiful face! Strewth!',
  'Fine! Fine! I\'ll go sit down! ... I won\'t, but I\'ll have a think about it.',
].forEach((t, i) => ck('hit', i, t, 'hurt', { intensity: 0.95, situation: 'the train crackhead has just been punched: he flinches and complains, never fights back' }));

// his swearing (the owner, 2026-11-09: "Add a line where the crackhead swear as well like dog cunt and stuff like that like you know how
// Aussie swear just make him obnoxious"): Aussie swearing and name-calling, mixed into his rambling, his asking, at you and when he's hit.
// Still no slurs against anyone, nothing sexual (tools/test_rail_crackhead.mjs guards both)
[
  'Fuckin\' oath it\'s hot in here, hey! Who turned the sun on in the train?',
  'Bloody hell, this train\'s slower than me cousin Dazza. And Dazza\'s a fuckwit.',
  'Get fucked, ya flamin\' doors! Open! ... Oh, they\'re open. Righto.',
  'Some shit-cunt nicked me thongs at the servo. Both of em! Who nicks both?',
  'Deadset dropkick, the driver. Brakin\' like he\'s got a grudge, hey!',
  'Fuckin\' cane toads. Everywhere. In me dreams, cunt. In me dreams!',
  'You\'re dreamin\', the lot of ya! Dreamin\'! ... I\'m dreamin\' too. Fuckin\' lovely.',
  'Piss off, pigeon! ... There\'s no pigeon. Still. Piss off.',
  'What a fuckin\' galah I am, left me bag at Roma Street. Again!',
  'Strewth, me head\'s full of bees. Angry little bastard bees, hey.',
  'Bloody Goldie, bloody Brisvegas, bloody everywhere. Fuckin\' love it, hey!',
  'Shit, I forgot what I was sayin\'. Was it important? ... Nah. Fuck it.',
].forEach((t, i) => ck('swear', i, t, 'angry', { situation: 'the train crackhead swears and rambles at nobody in particular' }));
[
  'Oi, ya dog cunt! Got a durry? ... No? Typical dog cunt behaviour, hey.',
  'G\'day ya fuckin\' sook! What\'s the sad face for? Cheer up, ya muppet!',
  'Oi fuckwit! Yeah, you! Lend us two bucks, I\'m good for it. I\'m not good for it.',
  'Look at this flog! Ya got a ciggie, flog? Flog with a ciggie?',
  'You\'re dreamin\' if ya reckon I\'m movin\', ya muppet. This is me spot.',
  'Oi wanker! Nice shoes! ... Nah, they\'re shit. But nice try, hey.',
  'Deadset dropkick, you are. A lovely one. Got a lighter, dropkick?',
  'Oi shit-cunt! Ya look like a bloke who\'s got a spare durry. Ya do!',
].forEach((t, i) => ck('you', 12 + i, t, 'cheeky', { situation: 'the train crackhead swears at the player standing near him, cadging a ciggie' }));
[
  'Get fucked then, ya stuck-up flog! I didn\'t wanna talk to ya anyway!',
  'Piss off then, ya wanker! ... No, come back. Come back, hey.',
  'Fuckin\' rude, mate. Dog act. Proper dog act, ignorin\' a bloke.',
  'Oi! Earth to fuckwit! Hellooo! Nobody home? Typical.',
  'Yeah, real tough, starin\' at the floor. Ya big fuckin\' sook.',
].forEach((t, i) => ck('ignore', 6 + i, t, 'annoyed', { situation: 'the train crackhead swears at the player who ignores him' }));
[
  'Ow! Ya dog cunt! What was that for?!',
  'Fuckin\' hell, that hurt! I\'m tellin\' Trev! Trev\'ll be ropeable!',
  'Get fucked! Ow! I\'m not even fightin\' ya, ya flamin\' galah!',
  'Ahh shit, me nose! Bloody hell, mate, I only asked for a durry!',
].forEach((t, i) => ck('hit', 8 + i, t, 'hurt', { intensity: 0.95, situation: 'the train crackhead has just been punched: he swears and complains, never fights back' }));

// his go at you (the owner, 2026-11-09: "ask me for a ciggy or ... money ... and then when I reject he escalate slowly with the words
// ... a nice sequence"): src/rail/crackhead.js CRACK_ESC, run by src/rail/index.js crackStep. The friendly 'you' lines are asks too,
// the 'ignore' ones annoyed, the swearing ones the top of it
const CK_ESC = {
  esc0: ['pleading', [
    'G\'day mate! Sorry to bother ya. Ya wouldn\'t have a spare ciggie, would ya? Just the one, hey.',
    'Scuse me, legend. Lend us a gold coin? For the bus. The bus home. True story.',
    'Oi, how ya goin\'? Good? Good. Got a few bucks for a bloke? I\'ll pay ya back Thursday.',
    'Howdy partner! ... That\'s American. Sorry. Got a durry, cobber?',
    'Mate, mate, mate. Quick one. Two dollars. For the bus. I\'m not lyin\', I\'m short, hey.',
    'G\'day, g\'day! Ya look generous. Ya got the generous face. Spare a smoke?',
  ]],
  esc1: ['pleading', [
    'Aw c\'mon, just one durry. One! I\'ll owe ya. I\'ll owe ya big, hey.',
    'Go on, a gold coin, that\'s all. Ya won\'t even miss it. I\'d miss it. But you won\'t.',
    'Pleeease? Pretty please? With a servo pie on top?',
    'Just a couple bucks, champ. For the bus. It\'s a long way to Ipswich, hey.',
    'Ya sure? Check ya pockets. Go on. Check \'em. ... Check the other one.',
  ]],
  esc2: ['sad', [
    'Me nan\'s crook, hey. Real crook. And I need the bus to see her. ... True story. Mostly.',
    'I been on this train since Tuesday. Tuesday! Haven\'t had a durry since Tuesday.',
    'Me dog left me. Took the ute an\' all. Just a gold coin, mate. For me heart.',
    'I\'m not like the others, hey. I got a job interview. At the bottle-o. Need the bus.',
    'Ya know what it\'s like bein\' me? Neither do I, half the time. Two bucks\'d help.',
  ]],
  esc3: ['annoyed', [
    'Oi, I\'m talkin\' to ya. Ya gone deaf or what?',
    'Right. Right. Too good for a fella, are ya? Typical.',
    'Bloody hell, mate. It\'s two dollars. Not a kidney.',
    'Ya got money for a phone but not for a ciggie? Righto.',
    'Unbelievable. Un-be-flamin\'-lievable.',
  ]],
  esc4: ['angry', [
    'Ya tight-arse! Tighter than a fish\'s bum, you are!',
    'Stingy mongrel. Look at ya. Stingy as.',
    'Who d\'ya think ya are, the Premier? Ya stuck-up galah!',
    'Ya mean little drongo. I hope ya bus is late. Every day.',
    'Tight as a drum, this one. Bloody scab!',
  ]],
  esc5: ['furious', [
    'Ya dog cunt! Ya fuckin\' dog cunt! One durry! ONE!',
    'Get fucked, ya stingy fuckwit! Shove ya gold coin!',
    'Fuckin\' oath you\'re a wanker, mate. Deadset fuckin\' wanker.',
    'Ya shit-cunt flog! I hope ya thongs break! Both of \'em!',
    'Piss off then, ya fuckin\' muppet! Dog act! Total dog act!',
  ]],
  esc6: ['annoyed', [
    'Fine. Fine! I\'m goin\'. Don\'t need ya. Got me own durries. Somewhere. ... Dog.',
    'Bloody hell. Some people. Some fuckin\' people, hey. Unbelievable.',
    'I\'m walkin\' away. Look at me walkin\'. Don\'t follow me. ... Ya not followin\'? Rude.',
    'Righto, I\'m off. Off down the train. Where the nice people are. If there are any.',
  ]],
  paid: ['ecstatic', [
    'Oh ya beauty! Ya bloody beauty! I love ya! Like a brother, hey! A brother!',
    'Two bucks! TWO BUCKS! I\'m rich! I\'m gonna buy... nothin\'. I\'m gonna look at it.',
    'You legend! You absolute deadset legend! I\'m namin\' me next dog after ya!',
    'Thank you, thank you, God bless ya, and ya mum, and ya mum\'s ute!',
    'Mate! Mate! I\'m gonna frame this coin. Then spend it. But frame it first!',
  ]],
  more: ['cheeky', [
    'Oi! It\'s you! Me best mate! Ya got another gold coin? For the bus back, hey?',
    'Me favourite person! Listen... ya know that two bucks? It\'s gone. Got another?',
    'The legend\'s back! Hey, the bus put the price up. Two more\'d do it, deadset.',
    'Look who it is! The generous one! Ya wouldn\'t have a durry to go with it, would ya?',
  ]],
};
for (const [pool, [emotion, texts]] of Object.entries(CK_ESC)) texts.forEach((t, i) => ck(pool, i, t, emotion, { intensity: pool === 'esc5' ? 1 : 0.85, situation: `the train crackhead's go at the player: ${{ esc0: 'a polite ask for a ciggie or a gold coin', esc1: 'asks again, wheedling', esc2: 'a sob story', esc3: 'annoyed at being knocked back', esc4: 'getting rude', esc5: 'full obnoxious Aussie swearing', esc6: 'storms off down the carriage, muttering', paid: 'the player gave him two dollars: over the moon, thanks them in a weird way', more: 'back for more from the player who gave him money' }[pool]}` }));
for (let i = 0; i < 12; i++) crackPool('esc0', `crack.you.${i}`);
for (let i = 12; i < 20; i++) crackPool('esc5', `crack.you.${i}`);
for (let i = 0; i < 6; i++) crackPool('esc3', `crack.ignore.${i}`);
for (let i = 6; i < 11; i++) crackPool('esc5', `crack.ignore.${i}`);

// what he does in the car (the owner, 2026-11-09: "he should walk around come to me harass me ask me questions and then go sit down.
// Talk to someone else harass them ... different movement in the car"): src/rail/crackhead.js crackPlan. Questions as he comes up to
// you; at a passenger; to himself, sat down; his moods - and what the passenger says back (two everyday Brisbane voices)
const CK_DO = {
  quiz: ['curious', 'the train crackhead walks up to the player and asks them a random question', [
    'Where you headin\', champ? Somewhere good? Take me with ya.',
    'You got a lighter? Not a smoke, just a lighter. I got a smoke. Somewhere.',
    'Oi, what\'s the time? ... Nah, what\'s the real time, hey?',
    'You from round here? You look like you\'re from Logan. Nah, Ipswich. I can tell.',
    'You wanna know a secret? ... Neither do I. Hahaha!',
    'What are ya listenin\' to? Is it about me? It\'s about me, innit.',
    'Do I know you? I know you. Didn\'t you owe me twenty bucks?',
    'Is this the train to the Goldie? No? Bugger. Where\'s it goin\' then?',
    'You ever seen a possum fight a cat? I have. Possum won. Every time, hey.',
    'Oi. Oi. You. Yeah, you. ... I forgot what I was gonna say. Don\'t go anywhere.',
    'What\'s your name, mate? ... Nah, I\'ll just call ya Kevin.',
    'You reckon the driver\'s real? I reckon it\'s a robot, hey. Deadset.',
  ]],
  paxgo: ['cheeky', 'the train crackhead stands over a seated passenger and harasses them', [
    'Oi, love! Nice bag! What\'s in it? Got a durry in there?',
    'Oi mate, that seat\'s taken. By me. In me heart. Shove over.',
    'Whatcha readin\'? Is it about me? Gimme a look!',
    'Oi, put the phone down, I\'m talkin\'! Rude cunt.',
    'You look like me cousin Dazza. Dazza owes me money. Do you owe me money?',
    'Spare a gold coin, darl? For the bus? I\'m on a train, I know. Still.',
    'Oi, nice shoes, mate. Swap ya? Mine are... well, I got one.',
    'Don\'t look at me like that! I\'ve had a shower! ... This year.',
    'What, ya too good to talk to me? Ya stuck-up flog!',
    'Oi, ya got any snacks? Chips? A mint? A sultana? Anythin\'?',
    'Move ya bag, ya selfish prick! I wanna sit there! ... Nah, I\'ll stand.',
    'Here, smell this. ... Nah, don\'t, actually. Fuckin\' hell.',
  ]],
  mutter: ['rambling', 'the train crackhead sits in a seat, fidgeting and talking to himself', [
    'Sit down, he says. I\'m sittin\'. Look at me sittin\'. Happy now?',
    'Me knee\'s doin\' the thing again. Bloody knee.',
    'Shh. Shh. I\'m thinkin\'. ... Nope. Gone.',
    'Comfy seat, this. Better than me couch. I don\'t have a couch.',
    'Talkin\' to meself again. Best conversations I have, hey.',
    'Who put a train here? Good idea. Whoever it was. Legend.',
    'Gonna have a little rest. Just a little one. ... Nah, too excitin\'.',
    'Bloody seat\'s warm. Who\'s been sittin\' here? Was it you? Ya dirty bugger!',
  ]],
  mood: ['excited', 'the train crackhead has a sudden mood swing: laughing, shouting, hanging off a pole', [
    'HAHAHAHA! ... Sorry. Thought of somethin\'.',
    'WOOOO! Brisvegas, baby! Yeah!',
    'Everybody shut up! ... Nobody was talkin\'. Righto. As ya were.',
    'I LOVE THIS TRAIN! I hate it. I love it!',
    'Hold on! Hold on to somethin\'! ... Nah, we\'re right. Hahaha!',
    'Who farted? Fess up! ... It was me. Hahaha!',
    'Ahhh, me head\'s spinnin\'. Pole\'s me best mate now. Love ya, pole.',
    'Somebody sing! Anyone? ... Fine, I\'ll do it. LAAA! ... That\'s the song.',
  ]],
};
for (const [pool, [emotion, situation, texts]] of Object.entries(CK_DO)) texts.forEach((t, i) => ck(pool, i, t, emotion, { situation }));
// (you walked into him - the owner, 2026-11-09: "maybe i should shoulder check him and he will come after me and say something")
[
  "OI! Watch where ya goin', ya DOG CUNT!",
  "Oi oi oi! Ya just shouldered me! Ya want a go, do ya?! ... Nah, I don't either. But OI!",
  "Whoa! WHOA! Who taught you to walk, a bin chicken?!",
  "Ya bumped me, ya fuckin' MONGREL! Me beer nearly went!",
  "Oi! That's assault, that is! ... Gimme a durry and we'll call it square.",
  "Excuse YOU! Ya rude CUNT! Get back here!",
  "Ow! Me shoulder! Me GOOD shoulder! Oi, come back here!",
  "Ya think ya can just walk through me?! I'm a PERSON! Mostly!",
].forEach((t, i) => ck('bump', i, t, 'angry', { intensity: 0.95, situation: 'the player has just shouldered the train crackhead walking past: he stumbles and has a go at them' }));
// the passenger he picks on says something back (a woman / a man: the passenger's look - src/rail/index.js crackPlace)
export const PAX_BACK_VOICE = Object.freeze({ f: 'aus_f_mid_5', m: 'aus_m_young_3' });
const PAX_DELIVERY = 'a tired everyday Brisbane commuter, flat Queensland accent, fed up and wary, short and quiet';
const backLine = (sex, n, text) => { const id = `crack.back${sex}.${n}`; add(id, text, { voice: PAX_BACK_VOICE[sex], delivery: PAX_DELIVERY, who: 'Passenger on the train', bank: 'crack', emotion: 'annoyed', intensity: 0.6, situation: 'a passenger on a Brisbane train tells the crackhead harassing them to leave them alone' }); crackPool('back' + sex, id); };
['Please leave me alone.', 'Mate, I don\'t have anything. Go away.', 'Can you not? Seriously.', 'I\'ll get the guard if you don\'t move on.', 'Nope. Not today.', 'Ugh. Every single time.'].forEach((t, i) => backLine('f', i, t));
['Rack off, mate.', 'Leave it, champ. Go sit down.', 'I\'ve got nothin\' for ya. Move on.', 'Mate. Seriously. Not interested.', 'Yeah nah. Keep walkin\'.', 'Don\'t touch me bag, alright?'].forEach((t, i) => backLine('m', i, t));

// his stories (the owner: "random crackhead stories ... in a strong Queensland accent and slangs with a lot of expressions"): told to
// whoever's near, a line after another, wandering off topic - every screen hears the same story at the same time (src/rail/crackhead.js)
[
  ['True story, hey. I fought a cassowary at the Goldie once. Big bastard. Blue head.',
    'It kicked me in the chest, I kicked it back, we both went to the hospital.',
    'Mine was the cassowary\'s hospital. Long story. They were very nice, hey.'],
  ['I used to be a jockey, ya know. Deadset. Won the... the Gympie Cup. Nearly.',
    'Horse was called Durry. Fastest horse in Queensland. Ate me hat.',
    'Then they found out I wasn\'t a jockey. I was just ridin\' a horse. Different thing, apparently.'],
  ['Ya know who runs this country? Bin chickens. Ibis. I seen \'em, hey.',
    'They have meetin\'s. Behind the servo at two in the mornin\'. Little briefcases.',
    'One winked at me. Deadset. I\'m on a list now.'],
  ['I ate a whole servo pie in one go once. One bite. Whole thing. Sauce an\' all.',
    'Burnt me mouth so bad I couldn\'t talk for a week. Best week of me mum\'s life.'],
  ['Got kicked out the Valley once. The whole Valley. They had a vote, hey.',
    'Unanimous. Even the pigeons voted. ... I still go. I wear a hat.'],
  ['Me cousin\'s mate knows a bloke who knows a bloke who\'s got a crocodile in his bathtub.',
    'Out Logan way. Calls it Kevin. Kevin\'s got a better life than me, hey.',
    'Kevin\'s got a pool. Well, Kevin IS the pool. ... Where was I?'],
  ['Seen a shark at the Goldie once, swimmin\' between the flags. Between the flags! Cheeky bugger.',
    'Lifesaver blew the whistle at it. Shark got out. Respected the flags, hey. More than me.'],
  ['I climbed the Story Bridge once. Not the tour. Just climbed it. Middle of the night.',
    'Got to the top, seen the whole of Brissie, all the lights. Beautiful, hey.',
    'Then I remembered I don\'t like heights. Took the coppers four hours. Nice blokes. Brought me a pie.'],
  ['A possum lives in me roof, hey. Name\'s Barry. Barry pays no rent.',
    'Barry has parties. Loud ones. Possums from all over Brissie.',
    'Last week Barry brought a girlfriend home. Barry\'s doin\' better than me, hey!'],
  ['Magpie swooped me every day for six years. Same magpie. Same tree.',
    'One day it just stopped. I was devastated, hey. Thought we had somethin\'.',
    'Found out it moved to Redcliffe. Didn\'t even say goodbye. Typical.'],
  ['I nearly won the lotto once. Had five numbers. Five! Outta six!',
    'Well. I had five numbers on the ticket. None of \'em came up. But I HAD five, hey.'],
  ['Ya ever eat a mango in the shower? Best thing in the world, hey. Deadset.',
    'Did it at me sister\'s place. She come home. Wasn\'t my sister\'s place, turns out.',
    'Wasn\'t me sister either. Lovely lady. Rang the coppers though.'],
  ['Pelican nicked me chips at Redcliffe. Whole bucket. Looked me right in the eye.',
    'So I nicked one of his fish. He was fumin\', hey. We\'re square now. Mostly.'],
  ['The government put chips in the bubblers, hey. That\'s why the water tastes like that.',
    'I don\'t drink from bubblers no more. I drink from the river. ... Yeah, it tastes worse, hey.'],
  ['Had a ute once. Beautiful ute. Mag wheels, bull bar, the lot.',
    'Parked it at the Ekka for one day. One day! Came back, it was a ride.',
    'Kids goin\' round and round on it. I charged \'em two bucks. Best business I ever had.'],
  ['Walked from Brissie to the Goldie once. In thongs. Took three days, hey.',
    'Got there, realised I left me wallet at home. Walked back. Different thongs.',
    'Not my thongs. Found \'em. Size fourteen. Still got the blisters, hey.'],
  ['Got hit by lightnin\' twice, ya know. Same spot. Same footpath in the Gabba.',
    'Now I can tell when a storm\'s comin\'. Me teeth tingle. ... Me teeth are tinglin\' now, hey.'],
  ['I was nearly famous, hey. Karaoke champion of the Caboolture bowls club, ninety-seven.',
    'Sang the same song eleven times. They gave me the trophy so I\'d stop.',
    'Then they took it back. ... I still sing it. Wanna hear it? ... Nah? Fair enough.'],
  ['Kangaroo boxed me up at Mount Coot-tha once. Proper boxin\', hey.',
    'He had gloves on. Where\'d a roo get gloves? ... Still thinkin\' about it. Every night.'],
].forEach((S, s) => {
  const ids = S.map((t, i) => { const id = `crack.story.${s}.${i}`; add(id, i === S.length - 1 ? beforeLast(crackAct('story', id, t), '<cackle>') : crackAct('story', id, t), { voice: CRACK_VOICE, delivery: CRACK_DELIVERY, who: 'Bloke on the train', bank: 'crack', emotion: i === 0 ? 'excited' : 'rambling', intensity: 0.85, situation: 'the train crackhead tells a rambling made-up story to whoever is near, wandering off topic' }); return id; });
  crackStory(ids);
});

// (the owner, 2026-11-06: "I don't wanna hear both. Remove it. Remove the women": nothing in the woman's voice is said, shown or shipped: the platform calls, the stop lists, the welcome, the yellow line and the card reader's voice go with her. The list above stays as the record of what was there; the recordings are in git history)
export const RAIL_LINES = Object.freeze(Object.fromEntries(RAW.filter(L => L.voice !== PA_VOICE).map(L => [L.id, Object.freeze(L)])));

/** the part of the day a guard greets (game hour) */
export const partOfDay = h => (h >= 4 && h < 12 ? 'morning' : h >= 12 && h < 17 ? 'afternoon' : h >= 17 && h < 21 ? 'evening' : 'night');
/** the id of the "at the platform" line for a station on a line */
export const arriveId = (station, line) => (RAIL_LINES[`arrive.${station}.${line}`] ? `arrive.${station}.${line}` : `arrive.${station}`);

// ---------------------------------------------------------------- saying them
const QN = 6;
export function createRailLines(ctx = {}) {
  const clock = () => (ctx.now ? ctx.now() : t);
  let t = 0, busyUntil = 0;
  const next = new Map();                                    // id -> when it may be said again
  const queue = [];                                          // [{ id, where }] waiting for the PA (fixed small size)
  const stats = { said: 0, voiced: 0, queued: 0, dropped: 0, byBank: {}, last: null };
  const secsOf = L => L.secs || Math.min(9, Math.max(1.8, 1.0 + crackWords(L.text).length * 0.062));
  const cool = L => (L.bank === 'card' ? 0.5 : L.bank === 'officer' ? 4 : L.bank === 'guard' ? 90 : L.bank === 'platform' ? 40 : L.id === 'mind.gap' ? 120 : 2);
  function play(L, where) {
    const now = clock();
    next.set(L.id, now + cool(L));
    const secs = secsOf(L);
    if (L.who === 'PA' || L.who === 'Guard') busyUntil = now + secs + 0.6;
    stats.said++; stats.byBank[L.bank] = (stats.byBank[L.bank] || 0) + 1; stats.last = L.id;
    const pos = where && where !== 'aboard' && Number.isFinite(where.x) ? where : null;
    ctx.subtitle?.(`${L.who}: "${crackWords(L.text)}"`, secs, false, null, { key: 'rail:' + L.bank });   // (an acted line's tags are for the voice, not the caption: docs/VOICE_PROMPTING.md)
    const sfx = ctx.sfx, voiced = ctx.voiced === true || (ctx.voiced instanceof Set && ctx.voiced.has(L.id));
    if (voiced && sfx?.say) {
      stats.voiced++;
      sfx.say(L.text, { voice: L.voice, emotion: L.emotion, intensity: L.intensity, delivery: L.delivery, who: L.who, key: L.who === 'Guard' ? 'rail:pa' : 'rail:' + L.who.toLowerCase(),
        ...(pos ? { x: pos.x, z: pos.z, range: pos.range || 60, shout: (pos.range || 60) > 40 } : {}),
        ...(pos && pos.follow ? { follow: pos.follow } : {}),
        ...(pos && pos.ref ? { refDistance: pos.ref } : {}),   // (a speaker who moves - the train's crackhead, on a moving train: the voice goes with him, not left on the track where the line began - 2026-11-09)
        ...(L.who === 'Guard' ? { muffle: 0.35 } : {}),
        ...(pos && pos.speaker ? { speaker: pos.speaker } : {}),   // (a body to speak through: its mouth moves with the voice - src/agentlink.js animateTalkers; the train's crackhead, src/rail/index.js)
        alog: { who: L.who, voice_id: L.voice, category: 'Trains', situation: L.bank, id: 'rail:' + L.id } });
    }
    return L;
  }
  /** say line `id` (where: 'aboard' | { x, z, range }); PA lines wait their turn behind the one playing */
  function say(id, where = 'aboard') {
    const L = RAIL_LINES[id]; if (!L) return null;
    const now = clock();
    if (now < (next.get(id) ?? -1e9)) return null;
    const pa = L.who === 'PA' || L.who === 'Guard';
    if (pa && now < busyUntil) {                            // the PA is talking: wait in the queue (a full queue drops the oldest)
      for (const q of queue) if (q.id === id) return null;
      if (queue.length >= QN) { queue.shift(); stats.dropped++; }
      queue.push({ id, where }); stats.queued++;
      return null;
    }
    return play(L, where);
  }
  /** a line with its moment: now, over the PA's last line and whatever waited for it */
  function sayNow(id, where = 'aboard') {
    const L = RAIL_LINES[id]; if (!L) return null;
    if (clock() < (next.get(id) ?? -1e9)) return null;
    queue.length = 0;
    return play(L, where);
  }
  function prepare(id) {
    const L = RAIL_LINES[id]; if (!L || !(ctx.voiced === true || (ctx.voiced instanceof Set && ctx.voiced.has(L.id)))) return;
    ctx.sfx?.prefetchVoice?.(L.text, L.voice, L.emotion, L.delivery);
  }
  function update(dt) {
    t += dt;
    if (queue.length && clock() >= busyUntil) { const q = queue.shift(); const L = RAIL_LINES[q.id]; if (L) play(L, q.where); }
  }
  /** the platform's call for the next train (src/rail/audio.js). The recorded line says the platform of the track it was written for, and the real trains on that family don't all use it (docs/stations/PLATFORMS.md):
   *  where the recording doesn't say what's true, or there is none, the right words go up as text with no voice. Nothing is re-recorded: the owner is supplying the audio */
  function sayPlatform(family, station, to, platform, where) {
    const id = `platform.${family}.${station}.${slug(to)}`, L = RAIL_LINES[id];
    if (L && L.text.startsWith(`The next train on platform ${platform} `)) return say(id, where);
    const now = clock(), k = `${id}/${platform}`;
    if (now < (next.get(k) ?? -1e9) || now < busyUntil) return null;
    next.set(k, now + 40);
    const text = L ? L.text.replace(/^The next train on platform \S+ /, `The next train on platform ${platform} `) : `The next train on platform ${platform} is the ${to} service.`, secs = Math.min(9, Math.max(1.8, 1.0 + text.length * 0.062));
    busyUntil = now + secs + 0.6; stats.said++; stats.textOnly = (stats.textOnly || 0) + 1; stats.last = id;
    ctx.subtitle?.(`PA: "${text}"`, secs, false, null, { key: 'rail:platform' });
    return { id, text };
  }
  return {
    say, sayNow, prepare, update, stats, sayPlatform,
    text: id => RAIL_LINES[id]?.text ?? null,
    get busy() { return clock() < busyUntil; },
    /** forget what is queued (you got off: the train's PA stays with the train) */
    clear() { queue.length = 0; busyUntil = 0; },
    reset() { queue.length = 0; next.clear(); busyUntil = 0; },
  };
}
