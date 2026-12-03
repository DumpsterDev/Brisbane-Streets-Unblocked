// The river's voiced lines (2026-10-17): ferry passengers and skippers, the Water Police (PA, radio, the officers on the
// launches) and the river life (kayakers, the rowing cox, tinny fishers, jet ski riders, people knocked into the water).
// Each line is RECORDED in its own voice with its own direction, exactly like the 2026 dialogue pass
// (data/rerecord_2026.json): voice + emotion + delivery + text is the speech-cache key, so a line plays from the cache
// (dev: the agent service's POST /tts; public build: assets/voices/cache, exported by tools/export_voices.py).
//
//   node tools/build_water_lines.mjs          -> data/water_lines_2026.json (every render) + the dialogue doc section
//   python -m ai.tools.pregen_lines --only water --jobs 1 --rpm 20     records them (resumable)
//
// Use:  waterSay(ctx, 'bank', { x, z | follow, female, range, key, secs })   (ctx: { subtitle, sfx, player })
//   the subtitle ('Who: "words"', over the bottom of the screen) + the recorded voice at that spot through
//   sfx.say -> src/voices.js Voices.speak (positional; logged to the audio log with category / situation / id), or a
//   caption only when there's no recording. -> the line said (its id, who, text...) or null (out of earshot / no line).
//   female: pick a line (and of a two-voice line, the voice) of that gender; omit for any.
//   No position: a radio / scanner line, heard wherever you are.
// The police lines are also registered as voice directions (Voices.directions, by their words), so a plain
// ctx.subtitle('Water Police (PA): "<the same words>"') plays the same recording.
import { Voices } from '../voices.js';
import { POLICE_LINES, POLICE_GROUPS } from './policelines.js';
import { fitsBody, matchVoice } from '../npc/voicematch.js';   // (the voice follows the speaker's body)

// ---------------------------------------------------------------- how they sound (the delivery notes)
const PA = 'over a police launch loudspeaker: amplified, flat and commanding over the engines, broad Queensland';
const RADIO = 'on a crackly police radio over engine noise, clipped and procedural, broad Queensland';
const DISPATCH = 'a police radio dispatcher, crackly radio, calm and procedural, broad Queensland';
const DECK = 'a police officer bellowing across the water from a launch deck, broad Queensland';
const COX = 'a rowing cox barking through a little cox-box speaker, sharp and rhythmic';
const PASS = 'a ferry passenger';

// ---------------------------------------------------------------- the banks
// bank: { cat, who, voice (one, or [m, f]: rendered in both), emotion, intensity, delivery, range (m), prio (1 heard
//         often, 2 now and then, 3 rare), when (the situation), path (the code that says it), police (register the
//         words as a voice direction), lines: [text | [text, { who, voice, emotion, intensity, delivery }]] }
const POL = ['police_m', 'police_f'];
export const WATER_BANKS = {
  // ======================================================== ferry passengers
  board: { cat: 'Ferry passengers', who: 'Passenger', emotion: 'warm', intensity: 0.45, range: 22, prio: 2,
    when: 'You walk aboard a running CityCat / CityFerry that has passengers (E at the terminal): half the time one of them says something 2.5 s later.',
    path: 'src/ferry/index.js boardAt -> waterSay(ctx, "board")',
    lines: [
      ['Morning.', { voice: 'aus_f_mid_3', delivery: `${PASS}: a polite commuter nod, half asleep` }],
      ['You tapped on, love? The thing beeps.', { voice: 'aus_f_old_2', delivery: `${PASS}: a helpful nan, kindly` }],
      ['Best way to get to work, this. Every single day.', { voice: 'aus_m_mid_3', emotion: 'happy', delivery: `${PASS}: a content commuter gazing at the river` }],
      ["Grab a seat up the back, mate. The view's better.", { voice: 'aus_m_old_3', delivery: `${PASS}: a friendly old regular` }],
      ["Ooh, bit choppy today, isn't it?", { voice: 'aus_f_old', emotion: 'curious', delivery: `${PASS}: chatty, making small talk` }],
      ["Don't stand in the doorway, mate.", { voice: 'aus_m_mid_8', emotion: 'annoyed', intensity: 0.5, delivery: `${PASS}: a mildly irritated commuter` }],
      ['Is this the one that goes to the uni?', { voice: 'aus_f_young', emotion: 'curious', delivery: `${PASS}: a slightly lost student` }],
      ['Mind the gap, champ.', { voice: 'aus_m_mid_2', emotion: 'teasing', delivery: `${PASS}: a cheeky grin` }],
    ] },
  hijack_berth: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'horror', intensity: 0.95, range: 40, prio: 1,
    when: 'You take the helm while the ferry is berthed: the passengers bolt down the gangway.',
    path: 'src/ferry/index.js hijack (berthed) -> waterSay(ctx, "hijack_berth")',
    lines: [
      ["He's got the boat! RUN!", { voice: 'aus_m_young_2', delivery: `${PASS} screaming, bolting for the gangway` }],
      ['Off! Everybody off! Now!', { voice: 'aus_f_mid_2', delivery: `${PASS}: frantic, herding people off` }],
      ["Get off the boat! He's nicking the boat!", { voice: 'aus_m_mid_6', delivery: `${PASS}: panicked, shoving for the door` }],
      ['Not today! Not on my commute!', { voice: 'aus_f_mid_8', emotion: 'furious', delivery: `${PASS}: outraged, storming off, comedic` }],
    ] },
  hijack_aboard: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'horror', intensity: 1.0, range: 40, prio: 1,
    when: 'You take the helm of a ferry under way: 1.6 s later, if passengers are still aboard.',
    path: 'src/ferry/index.js hijack (under way) -> waterSay(ctx, "hijack_aboard")',
    lines: [
      ["That's not the skipper!", { voice: 'aus_f_mid_4', delivery: `${PASS}: a shocked shriek` }],
      ["He's taken the helm! He's taken the helm!", { voice: 'aus_m_mid_7', delivery: `${PASS}: pointing, yelling in disbelief` }],
      ["Who's driving?! WHO'S DRIVING?!", { voice: 'aus_f_young_3', emotion: 'afraid', delivery: `${PASS}: hysterical panic` }],
      ['He just threw the skipper overboard!', { voice: 'aus_m_young', delivery: `${PASS}: horrified, staring over the rail` }],
      ['Oh my God, oh my God, oh my God!', { voice: 'aus_f_mid_10', emotion: 'afraid', delivery: `${PASS}: hyperventilating` }],
    ] },
  hijack_react: { cat: 'Ferry passengers', who: 'Passenger', emotion: 'excited', intensity: 0.8, range: 30, prio: 1,
    when: 'A few seconds into a hijack under way, if passengers stayed aboard: one of them films it, begs, or could not care less.',
    path: 'src/ferry/index.js hijack (under way, 4.5 s) -> waterSay(ctx, "hijack_react")',
    lines: [
      ["Oh, I'm filming this. This is going straight in the group chat.", { voice: 'aus_f_young_2', delivery: `${PASS}: thrilled, phone held up, giggling` }],
      ['Mate, are you live-streaming? Get my good side.', { voice: 'aus_m_young_3', emotion: 'teasing', delivery: `${PASS}: grinning into his phone camera` }],
      ['Eh. Still quicker than the bus.', { voice: 'aus_m_old', emotion: 'deadpan', intensity: 0.9, delivery: `${PASS}: utterly unbothered, not looking up from the paper` }],
      ["As long as he stops at New Farm, I don't care who's driving.", { voice: 'aus_f_mid_6', emotion: 'deadpan', intensity: 0.9, delivery: `${PASS}: bone-dry, checking her watch` }],
      ["Please, mate, I've got kids! Just let us off!", { voice: 'aus_m_mid_5', emotion: 'pleading', intensity: 1.0, delivery: `${PASS}: begging, voice cracking` }],
      ["Please don't crash, please don't crash, please don't crash.", { voice: 'aus_f_mid_9', emotion: 'afraid', delivery: `${PASS}: a terrified whisper, clutching the rail` }],
      ["Here, take my ticket! Take my wallet! Just let me off!", { voice: 'aus_m_mid_9', emotion: 'pleading', intensity: 1.0, delivery: `${PASS}: frantic bargaining, comedic` }],
      ["Is this one of those prank shows? Where's the camera?", { voice: 'aus_f_young_4', emotion: 'curious', delivery: `${PASS}: confused, looking around for a hidden camera` }],
    ] },
  jump: { cat: 'Ferry passengers', who: 'Passenger', emotion: 'horror', intensity: 1.0, range: 40, prio: 1,
    when: 'A passenger goes over the side to swim for it when you hijack a ferry under way (the first one to jump).',
    path: 'src/ferry/index.js hijack -> overboard passenger -> waterSay(ctx, "jump", { female })',
    lines: [
      ["I'm not dying on a ferry! I'm jumping!", { voice: 'aus_m_mid_4', delivery: `${PASS} climbing the rail, panicked` }],
      ["See ya! I'll swim!", { voice: 'aus_f_young_3', emotion: 'excited', delivery: `${PASS}: a wild yell, leaping over the side` }],
      ['Bull sharks or him? ...Sharks. I choose sharks.', { voice: 'aus_m_young_4', emotion: 'deadpan', delivery: `${PASS}: weighing it up out loud, then jumping, comedic` }],
      ['Geronimooooo!', { voice: 'aus_m_mid', emotion: 'excited', delivery: `${PASS}: a long falling yell` }],
      ['Hold my bag! Actually, no, I need my bag!', { voice: 'aus_f_mid_11', emotion: 'stressed', delivery: `${PASS}: frantic, mid-leap, comedic` }],
    ] },
  aboard: { cat: 'Ferry passengers', who: 'Passenger', emotion: 'stressed', intensity: 0.85, range: 30, prio: 1,
    when: "While you're at the helm of a stolen ferry with passengers aboard, at an ordinary speed: every 11-19 s.",
    path: 'src/ferry/index.js update (helm, passengers) -> waterSay(ctx, "aboard")',
    lines: [
      ['Is this still going to my stop?', { voice: 'aus_f_old_3', emotion: 'curious', delivery: `${PASS}: a confused nan, hopeful` }],
      ['I only wanted to go to South Bank!', { voice: 'aus_f_young', emotion: 'stressed', delivery: `${PASS}: wailing, near tears, comedic` }],
      ['Somebody call Triple Zero!', { voice: 'aus_m_mid_6', emotion: 'afraid', delivery: `${PASS}: urgent, yelling down the cabin` }],
      ['This is NOT the timetabled service!', { voice: 'aus_m_old_2', emotion: 'angry', delivery: `${PASS}: an outraged pensioner, waving the timetable` }],
      ["I'm getting off at the next pontoon. Whenever that is.", { voice: 'aus_f_mid', emotion: 'deadpan', delivery: `${PASS}: weary, resigned` }],
      ['Can you at least drop me in the Valley?', { voice: 'aus_m_young_2', emotion: 'pleading', intensity: 0.6, delivery: `${PASS}: hopeful, chancing it` }],
      ["I'm going to be SO late for work.", { voice: 'aus_f_mid_12', emotion: 'stressed', delivery: `${PASS}: groaning, typing a text to her boss` }],
      ['Do you even have a boat licence?', { voice: 'aus_m_mid_2', emotion: 'annoyed', delivery: `${PASS}: suspicious and sarcastic` }],
      ['Excuse me, driver? Is there a toilet on this thing?', { voice: 'aus_m_old_4', emotion: 'polite', delivery: `${PASS}: an awkward old bloke, crossing his legs` }],
      ["I'm writing a VERY strongly worded email to the council.", { voice: 'aus_f_old_2', emotion: 'angry', delivery: `${PASS}: a furious, prim older lady` }],
    ] },
  aboard_fast: { cat: 'Ferry passengers', who: 'Passenger', emotion: 'afraid', intensity: 1.0, range: 30, prio: 1,
    when: "At the helm with passengers aboard and the ferry flat out (over ~80 km/h): every 11-19 s.",
    path: 'src/ferry/index.js update (helm, passengers, fast) -> waterSay(ctx, "aboard_fast")',
    lines: [
      ['WHY IS A FERRY GOING THIS FAST?!', { voice: 'aus_m_mid_3', delivery: `${PASS}: screaming over the roaring engines` }],
      ["We're airborne! The ferry's airborne!", { voice: 'aus_f_mid_13', emotion: 'horror', delivery: `${PASS}: shrieking, wind in her face` }],
      ["I can't feel my face!", { voice: 'aus_m_young', delivery: `${PASS}: yelling into a gale` }],
      ['This is faster than my car!', { voice: 'aus_m_mid_8', emotion: 'horror', delivery: `${PASS}: amazed and horrified at once` }],
      ['Slow down! SLOW DOWN!', { voice: 'aus_f_mid_2', delivery: `${PASS}: frantic, gripping a seat` }],
      ["My coffee! My coffee's everywhere!", { voice: 'aus_f_mid_7', emotion: 'angry', delivery: `${PASS}: outraged, soaked in coffee, comedic` }],
      ['Honestly? Best commute ever. WOOOO!', { voice: 'aus_m_young_3', emotion: 'excited', delivery: `${PASS}: a thrill-seeker whooping with joy` }],
      ['Hold onto something! Anything!', { voice: 'aus_m_old_3', delivery: `${PASS}: bellowing over the wind` }],
    ] },
  aboard_police: { cat: 'Ferry passengers', who: 'Passenger', emotion: 'afraid', intensity: 1.0, range: 30, prio: 1,
    when: 'At the helm with passengers aboard and a Water Police launch close behind: every 11-19 s.',
    path: 'src/ferry/index.js update (helm, passengers, police within 160 m) -> waterSay(ctx, "aboard_police")',
    lines: [
      ['The cops! The water cops are right behind us!', { voice: 'aus_m_young_2', delivery: `${PASS}: pressed to the back window, panicking` }],
      ['Just pull over, mate! Pull over!', { voice: 'aus_m_mid_5', emotion: 'pleading', delivery: `${PASS}: begging the driver` }],
      ["They've got guns! Get down! Everybody down!", { voice: 'aus_f_mid_5', emotion: 'horror', delivery: `${PASS}: screaming, ducking behind the seats` }],
      ["Tell them we're hostages! We're HOSTAGES!", { voice: 'aus_m_mid_7', emotion: 'stressed', delivery: `${PASS}: waving his arms at the police launch` }],
      ["Officer! I'm just a passenger! I'm a passenger!", { voice: 'aus_f_young_2', emotion: 'pleading', delivery: `${PASS}: shouting out the window, hands up` }],
      ['Oh, NOW they show up. Where were they at peak hour?', { voice: 'aus_m_old', emotion: 'deadpan', intensity: 0.9, delivery: `${PASS}: a grumpy, sarcastic old commuter` }],
    ] },
  ram: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'horror', intensity: 1.0, range: 30, prio: 1,
    when: 'Your ferry hits something hard (over 3 m/s) with passengers aboard (every 3rd bump): the bank, a pontoon, another ferry, a police launch.',
    path: 'src/ferry/index.js bump -> waterSay(ctx, "ram" | "ram_bank" | "ram_pontoon" | "ram_ferry" | "ram_police")',
    lines: [
      ['AAAAAGH!', { voice: 'aus_f_mid_14', delivery: `${PASS}: a full-throated scream as the hull slams` }],
      ['My back! My back!', { voice: 'aus_m_old_2', emotion: 'pain', delivery: `${PASS}: an old bloke groaning, comedic` }],
      ['Insurance is gonna love this.', { voice: 'aus_m_mid_4', emotion: 'deadpan', delivery: `${PASS}: dry as a bone, picking himself up` }],
      ["That'll buff out. ...That will NOT buff out.", { voice: 'aus_f_mid_3', emotion: 'deadpan', delivery: `${PASS}: dry, then horrified, comedic` }],
    ] },
  ram_bank: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'horror', intensity: 1.0, range: 30, prio: 2, when: 'Your ferry slams into the riverbank with passengers aboard.',
    path: 'src/ferry/index.js bump (bank) -> waterSay(ctx, "ram_bank")',
    lines: [
      ['We hit the bank! We hit the actual bank!', { voice: 'aus_f_young_4', delivery: `${PASS}: shrieking in disbelief` }],
      ["That's grass! We're on the GRASS!", { voice: 'aus_m_mid_9', delivery: `${PASS}: yelling, pointing out the window` }],
    ] },
  ram_pontoon: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'horror', intensity: 1.0, range: 30, prio: 2, when: 'Your ferry slams into a pontoon with passengers aboard.',
    path: 'src/ferry/index.js bump (pontoon) -> waterSay(ctx, "ram_pontoon")',
    lines: [
      ['You hit the pontoon! You hit the whole pontoon!', { voice: 'aus_m_mid_6', delivery: `${PASS}: aghast` }],
      ['There goes the terminal!', { voice: 'aus_f_mid_9', emotion: 'afraid', delivery: `${PASS}: a panicked squeal` }],
    ] },
  ram_ferry: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'horror', intensity: 1.0, range: 30, prio: 2, when: 'Your ferry rams another ferry with passengers aboard.',
    path: 'src/ferry/index.js bump (ferry) -> waterSay(ctx, "ram_ferry")',
    lines: [
      ['You hit another ferry! There are PEOPLE on that!', { voice: 'aus_f_mid_2', delivery: `${PASS}: screaming at the driver` }],
      ['Sorry! SORRY! He\'s not with us!', { voice: 'aus_m_mid_3', emotion: 'stressed', delivery: `${PASS}: apologising out the window to the other ferry, comedic` }],
    ] },
  ram_police: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'horror', intensity: 1.0, range: 30, prio: 2, when: 'Your ferry rams a Water Police launch with passengers aboard.',
    path: 'src/ferry/index.js bump (police) -> waterSay(ctx, "ram_police")',
    lines: [
      ['You rammed the POLICE?! Are you mad?!', { voice: 'aus_m_young_4', delivery: `${PASS}: completely losing it` }],
      ["We're all going to jail! ALL of us!", { voice: 'aus_f_mid_6', emotion: 'afraid', delivery: `${PASS}: wailing, comedic despair` }],
    ] },
  ram_small: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'horror', intensity: 1.0, range: 30, prio: 2,
    when: 'Your ferry runs down a kayak, a rowing eight, a tinny or a jet ski with passengers aboard.',
    path: 'src/river/index.js overboard (rammed by your ferry) -> ferries.passengersSay("ram_small")',
    lines: [
      ['You just ran over a kayak!', { voice: 'aus_f_mid_4', delivery: `${PASS}: staring back at the wake, horrified` }],
      ['There were people in that!', { voice: 'aus_m_mid_8', delivery: `${PASS}: shouting, pointing behind` }],
      ['Did we hit someone?! Did we just hit someone?!', { voice: 'aus_f_young', emotion: 'afraid', delivery: `${PASS}: panicked` }],
    ] },
  horn: { cat: 'Ferry passengers', who: 'Passenger', emotion: 'annoyed', intensity: 0.8, range: 30, prio: 2,
    when: 'You sound the horn (H) at the helm with passengers aboard (a third of the time).',
    path: 'src/ferry/index.js hornKey -> waterSay(ctx, "horn")',
    lines: [
      ['Was that really necessary?', { voice: 'aus_f_old', delivery: `${PASS}: a prim older lady, hands over her ears` }],
      ['My EARS!', { voice: 'aus_m_young_2', emotion: 'pain', delivery: `${PASS}: wincing` }],
      ["Yeah, honk at them. That'll help.", { voice: 'aus_m_mid', emotion: 'sarcastic', delivery: `${PASS}: heavy sarcasm` }],
    ] },
  stopped: { cat: 'Ferry passengers', who: 'Passenger', emotion: 'tired', intensity: 0.9, range: 30, prio: 1,
    when: 'You bring a stolen ferry to a stop after a fast run, with passengers still aboard (once per stop).',
    path: 'src/ferry/index.js update (stopped after a fast run) -> waterSay(ctx, "stopped")',
    lines: [
      ['Oh, thank God. Thank God.', { voice: 'aus_f_mid_5', delivery: `${PASS}: shaky relief, nearly crying` }],
      ['Is it over? Have we stopped?', { voice: 'aus_m_mid_7', emotion: 'afraid', intensity: 0.6, delivery: `${PASS}: peeking out from under a seat` }],
      ["I'm kissing the ground when I get off this boat.", { voice: 'aus_m_old_4', delivery: `${PASS}: exhausted, wobbly` }],
      ['Five stars. Would NOT ride again.', { voice: 'aus_f_young_3', emotion: 'deadpan', delivery: `${PASS}: dazed and dry, comedic` }],
    ] },
  stepoff: { cat: 'Ferry passengers', who: 'Passengers', emotion: 'stressed', intensity: 0.95, range: 30, prio: 2,
    when: 'You leave the helm / step off a stolen ferry that still has passengers aboard.',
    path: 'src/ferry/index.js leaveHelm / stepOffAt / stepOffLand -> waterSay(ctx, "stepoff")',
    lines: [
      ["Wait, you're getting OFF?! Who's driving the boat?!", { voice: 'aus_f_mid_10', delivery: `${PASS}: shrill disbelief` }],
      ["Don't just leave us here!", { voice: 'aus_m_mid_5', emotion: 'pleading', delivery: `${PASS}: begging` }],
      ['Righto. Anyone here know how to drive a ferry?', { voice: 'aus_m_old_3', emotion: 'deadpan', delivery: `${PASS}: rolling up his sleeves, calm` }],
      ["He's leaving! Good riddance!", { voice: 'aus_f_old_3', emotion: 'angry', delivery: `${PASS}: shaking her umbrella at him` }],
    ] },
  // ======================================================== the skipper (male or female: every line in both voices)
  skipper_hijack: { cat: 'Ferry skipper', who: 'Skipper', voice: ['aus_m_mid_4', 'aus_f_mid_5'], emotion: 'furious', intensity: 1.0, range: 40, prio: 1,
    delivery: 'a ferry skipper being shoved out of the wheelhouse, outraged, broad Brisbane',
    when: 'You take the helm of a running ferry (always): the skipper as you shove them out, then off down the gangway or over the side.',
    path: 'src/ferry/index.js hijack -> waterSay(ctx, "skipper_hijack", { female })',
    lines: ['Oi! Get out of my wheelhouse!', "You can't just take a CityCat, mate!", "I've got a timetable to keep!", "That's a forty-tonne boat, you lunatic!",
      'Hands off the throttle! HANDS OFF!', "This isn't a rental, mate!"] },
  skipper_water: { cat: 'Ferry skipper', who: 'Skipper', voice: ['aus_m_mid_4', 'aus_f_mid_5'], emotion: 'furious', intensity: 1.0, range: 60, prio: 1,
    delivery: 'a ferry skipper treading water, spluttering and furious, broad Brisbane',
    when: 'The skipper you threw overboard surfaces (you within 60 m).',
    path: 'src/ferry/index.js updatePeople (skipper hits the water) -> waterSay(ctx, "skipper_water", { female })',
    lines: ["You'll pay for this!", 'My boat! Somebody stop him!', "Twenty years on this river and THIS happens!", 'Somebody throw me a ring! ...Not at my head!'] },
  skipper_ashore: { cat: 'Ferry skipper', who: 'Skipper', voice: ['aus_m_mid_4', 'aus_f_mid_5'], emotion: 'angry', intensity: 1.0, range: 50, prio: 2,
    delivery: 'a ferry skipper on the pontoon, out of breath and livid, broad Brisbane',
    when: 'You hijack a berthed ferry: the skipper, off down the gangway, turns and yells.',
    path: 'src/ferry/index.js hijack (berthed, 2.4 s) -> waterSay(ctx, "skipper_ashore", { female })',
    lines: ["Call the Water Police! He's pinched my CityCat!", "That's council property, you grub!", 'Bring her back with a full tank!'] },
  skipper_horn: { cat: 'Ferry skipper', who: 'Skipper', voice: ['aus_m_mid_4', 'aus_f_mid_5'], emotion: 'angry', intensity: 0.95, range: 70, prio: 2,
    delivery: 'a ferry skipper yelling out the wheelhouse window, broad Brisbane',
    when: "A running ferry is held up by you (your ferry at its berth, you in the channel on a jet ski or swimming), honks, and you're within 70 m (1 honk in 4).",
    path: 'src/ferry/index.js onEvent horn -> waterSay(ctx, "skipper_horn")',
    lines: ['Get out of the channel!', 'Move it, ya muppet!', 'Shift it! Forty tonnes coming through!', 'Are you TRYING to get run over?!',
      ['Vessel ahead, clear the channel.', { who: 'Skipper (over the PA)', emotion: 'annoyed', intensity: 0.7, delivery: "a ferry skipper on the boat's loudspeaker, flat and weary" }]] },
  skipper_skip: { cat: 'Ferry skipper', who: 'Skipper (over the PA)', voice: ['aus_m_mid_4', 'aus_f_mid_5'], emotion: 'tired', intensity: 0.6, range: 200, prio: 3,
    delivery: "a ferry skipper on the cabin PA, apologetic and weary, slightly muffled",
    when: "A running ferry waited 40 s off a blocked berth and skips the stop (you within 200 m).",
    path: 'src/ferry/index.js onEvent skip -> waterSay(ctx, "skipper_skip")',
    lines: ["Sorry folks, we can't get in to this terminal. Going straight on.", "Apologies, everyone. Some genius is blocking the pontoon. We'll be skipping this stop."] },
  // ======================================================== Water Police: dispatch (the hijack call)
  radio_hijack: { cat: 'Water Police', who: 'Police radio', voice: 'police_f', emotion: 'neutral', intensity: 0.6, delivery: DISPATCH, prio: 1, police: true,
    when: '3.2 s after a ferry hijack: the dispatcher (subtitle + the car scanner).',
    path: 'src/ferry/index.js update (radioT) -> waterSay(ctx, "radio_hijack") + radio scannerEvent',
    lines: ['All units, a CityCat has been hijacked on the Brisbane River. Repeat, a CityCat.',
      'Water Police advised: one river ferry stolen, heading along the river.',
      'Dispatch to all units: someone has pinched a ferry. A FERRY. Units to the riverbank.',
      ['All units, stolen ferry on the Brisbane River with passengers aboard. Proceed with caution.', { intensity: 0.75 }]] },
  // (the Water Police chase lines: src/ferry/policelines.js POLICE_LINES, below)
  // ======================================================== river life (src/river)
  greet_paddle: { cat: 'River life', who: 'Kayaker', emotion: 'warm', intensity: 0.6, range: 22, prio: 2,
    when: 'You come within 16 m of a kayak or paddleboard (at most once in 45 s per craft), going slowly.',
    path: 'src/river/index.js onEvent greet -> waterSay(ctx, "greet_paddle")',
    lines: [["G'day!", { voice: 'aus_m_mid_6', delivery: 'a kayaker, cheery wave' }],
      ['Morning!', { voice: 'aus_f_mid_7', delivery: 'a kayaker, bright and breezy' }],
      ['Beautiful day for it, eh?', { who: 'Paddler', voice: 'aus_m_old_2', delivery: 'an older paddler, content, leaning on his paddle' }],
      ['Watch the wash, mate!', { voice: 'aus_f_young_3', emotion: 'annoyed', intensity: 0.5, delivery: 'a kayaker, a friendly warning' }],
      ['Lovely on the water today!', { who: 'Paddleboarder', voice: 'aus_f_mid_13', emotion: 'happy', delivery: 'a paddleboarder, sunny, balancing' }],
      ['How ya going?', { voice: 'aus_m_young_3', delivery: 'a kayaker, relaxed Brisbane drawl' }]] },
  greet_tinny: { cat: 'River life', who: 'Bloke in the tinny', voice: 'aus_m_old_4', emotion: 'deadpan', intensity: 0.6, range: 22, prio: 2,
    delivery: 'an old fisherman in a tinny, laconic broad Queensland drawl',
    when: 'You come within 16 m of a tinny (at most once in 45 s per boat), going slowly.',
    path: 'src/river/index.js onEvent greet (tinny) -> waterSay(ctx, "greet_tinny")',
    lines: ['Anything biting? Nah, me neither.', 'Bream are on, apparently. Apparently.', ['Keep it down, you\'ll scare the fish!', { who: 'Fisho', voice: 'aus_m_old_2', emotion: 'annoyed' }],
      ['Caught a catfish earlier. Threw it back. It looked at me funny.', { voice: 'aus_m_old_4' }],
      ["Shh! I've got a nibble!", { who: 'Fisho', voice: 'aus_m_old_2', emotion: 'excited', intensity: 0.5, delivery: 'an old fisherman, an excited whisper' }]] },
  greet_jetski: { cat: 'River life', who: 'Jet ski rider', voice: 'aus_m_young_4', emotion: 'excited', intensity: 0.9, range: 30, prio: 2,
    delivery: 'a young bloke on a jet ski yelling over the engine, stoked, broad Brisbane',
    when: 'You come within 16 m of a jet ski rider (at most once in 45 s).',
    path: 'src/river/index.js onEvent greet (jet ski) -> waterSay(ctx, "greet_jetski")',
    lines: ['Yeeew! Sick day for it!', 'Race ya to the bridge!', ['Oi! Nice wake, bro!', { voice: 'aus_m_young' }]] },
  angry_wake: { cat: 'River life', who: 'Kayaker', emotion: 'furious', intensity: 1.0, range: 30, prio: 1,
    when: "A kayaker / paddleboarder / tinny you pass close and fast (at a ferry's helm or on a jet ski, over ~15 km/h).",
    path: 'src/river/index.js onEvent greet (you fast) -> waterSay(ctx, "angry_wake")',
    lines: [['Watch the wake! WATCH THE WAKE!', { voice: 'aus_f_mid_7', delivery: 'a kayaker rocking wildly, screaming' }],
      ['Six knots, ya goose! SIX!', { voice: 'aus_m_old_2', delivery: 'an old paddler, shaking his paddle, apoplectic' }],
      ["Oi! You'll tip me in!", { voice: 'aus_m_mid_6', delivery: 'a kayaker wobbling, outraged' }],
      ["Are you blind?! It's a kayak!", { voice: 'aus_f_young_3', delivery: 'a kayaker, furious' }],
      ["You're not supposed to drive a ferry like that!", { voice: 'aus_m_young_3', emotion: 'horror', delivery: 'a kayaker, gobsmacked' }],
      ['Bloody hoon!', { who: 'Bloke in the tinny', voice: 'aus_m_old_4', delivery: 'an old fisherman, bellowing, broad Queensland' }]] },
  cox: { cat: 'River life', who: 'Cox', voice: 'aus_f_young_4', emotion: 'protective', intensity: 0.85, delivery: COX, range: 35, prio: 2,
    when: 'A rowing eight within 40 m of you: the cox calls the stroke (every 6-11 s, you within 35 m).',
    path: 'src/river/index.js onEvent cox -> waterSay(ctx, "cox")',
    lines: ['Ready... row!', 'Power ten - now!', 'Long and strong, sit up!', 'Easy all!', 'Watch the CityCat wash, hold your ratio!',
      'Bow pair, back it down!', ['Hold water! HOLD WATER!', { emotion: 'stressed', intensity: 1.0 }], 'Last ten, give me everything!', 'Eyes in the boat, seven!'] },
  wet: { cat: 'River life', who: 'From the water', emotion: 'furious', intensity: 1.0, range: 40, prio: 1,
    when: 'You ram a craft and knock its crew into the river (any craft without lines of its own).',
    path: 'src/river/index.js onEvent overboard -> waterSay(ctx, "wet_<craft>" | "wet")',
    lines: [['Oi! You maniac!', { voice: 'aus_m_mid_9', delivery: 'spluttering in the river, outraged' }],
      ['What was that for?!', { voice: 'aus_f_mid_8', delivery: 'surfacing, coughing, furious' }],
      ['My boat!', { voice: 'aus_m_mid_2', emotion: 'horror', delivery: 'treading water, watching his boat drift off' }],
      ['Are you serious?!', { voice: 'aus_f_young_2', delivery: 'soaked and livid' }]] },
  wet_paddle: { cat: 'River life', who: 'Kayaker (in the water)', emotion: 'furious', intensity: 1.0, range: 40, prio: 1,
    when: 'You knock a kayaker / paddleboarder into the river.',
    path: 'src/river/index.js onEvent overboard (paddle) -> waterSay(ctx, "wet_paddle")',
    lines: [['My kayak! My beautiful kayak!', { voice: 'aus_m_mid_6', emotion: 'horror', delivery: 'treading water, heartbroken, comedic' }],
      ["Ugh! It's in my mouth! The river's in my mouth!", { voice: 'aus_f_mid_7', emotion: 'horror', delivery: 'spitting river water, disgusted' }],
      ['My board! Come back!', { who: 'Paddleboarder (in the water)', voice: 'aus_f_mid_13', emotion: 'stressed', delivery: 'swimming after her paddleboard' }]] },
  wet_eight: { cat: 'River life', who: 'Rower (in the water)', emotion: 'furious', intensity: 1.0, range: 50, prio: 1,
    when: 'You swamp a rowing eight and the whole crew goes in.',
    path: 'src/river/index.js onEvent overboard (eight) -> waterSay(ctx, "wet_eight")',
    lines: [['Eight people in the water! EIGHT!', { who: 'Cox (in the water)', voice: 'aus_f_young_4', delivery: 'a rowing cox, soaked and shrieking with rage' }],
      ['That boat cost more than your house, you idiot!', { voice: 'aus_m_young_2', delivery: 'a rower, livid, treading water' }],
      ['Everybody okay? Count off! ...Where is seven?', { who: 'Cox (in the water)', voice: 'aus_f_young_4', emotion: 'stressed', delivery: 'a rowing cox taking charge in the water' }]] },
  wet_tinny: { cat: 'River life', who: 'Bloke in the tinny (in the water)', voice: 'aus_m_old_4', emotion: 'furious', intensity: 1.0, range: 40, prio: 1,
    delivery: 'an old fisherman knocked into the river, spluttering, broad Queensland',
    when: 'You knock a fisherman out of his tinny.',
    path: 'src/river/index.js onEvent overboard (tinny) -> waterSay(ctx, "wet_tinny")',
    lines: ["Me rods! Me rods are goin' down!", "The esky! Save the esky!", 'Forty years fishing this river and never once fell in!'] },
  wet_jetski: { cat: 'River life', who: 'Jet ski rider (in the water)', voice: 'aus_m_young_4', emotion: 'furious', intensity: 1.0, range: 40, prio: 1,
    delivery: 'a young bloke thrown off his jet ski, outraged, broad Brisbane',
    when: 'You knock a rider off an AI jet ski.',
    path: 'src/river/index.js onEvent overboard (jet ski) -> waterSay(ctx, "wet_jetski")',
    lines: ['Bro! My ski!', ['You cooked my jet ski, ya muppet!', { voice: 'aus_m_young' }], "Not the ski! It's not even paid off!"] },
  swim: { cat: 'River life', who: 'Swimmer', emotion: 'afraid', intensity: 0.9, range: 30, prio: 2,
    when: 'Someone you knocked into the river, a few seconds later while swimming for the bank (you within 30 m).',
    path: 'src/river/index.js (4 s after an overboard) -> waterSay(ctx, "swim")',
    lines: [["I'm right! I'm right! ...Is that a shark?", { voice: 'aus_m_mid_9', delivery: 'swimming, brave then suddenly terrified, comedic' }],
      ['Something touched my leg. Something touched my LEG!', { voice: 'aus_f_mid_8', emotion: 'horror', delivery: 'swimming frantically, shrieking' }],
      ['Why is it so brown?! Why is the river so BROWN?!', { voice: 'aus_f_young_2', emotion: 'horror', delivery: 'swimming, disgusted, comedic' }],
      ["Swim, swim, swim. Don't think about the bull sharks.", { voice: 'aus_m_mid_2', delivery: 'muttering to himself between strokes' }],
      ['Somebody grab my thong, it\'s floating off!', { voice: 'aus_m_young_2', emotion: 'stressed', delivery: 'swimming, reaching for his lost thong, comedic' }]] },
  jetski_land: { cat: 'River life', who: 'Jet ski rider', voice: 'aus_m_young_4', emotion: 'excited', intensity: 1.0, range: 50, prio: 3,
    delivery: 'a young bloke landing a jet ski jump, whooping, broad Brisbane',
    when: 'An AI jet ski rider lands a jump off a ferry wake near you (1 in 3, within 50 m).',
    path: 'src/river/index.js onEvent land -> waterSay(ctx, "jetski_land")',
    lines: ['Yeeeeew!', 'Send it!', ['Woo! Full send!', { voice: 'aus_m_young' }]] },
};

// ---------------------------------------------------------------- the Water Police: src/ferry/policelines.js
// Their words, ids and groups live in POLICE_LINES / POLICE_GROUPS (the police code says them with policeSay, which
// calls ctx.voice(id, line): src/ferry/index.js hooks that to policeVoice below). Here: how each group sounds. Each
// PA / officer line is recorded in a man's and a woman's voice (police_m / police_f: a launch keeps one); the radio
// in the voice of whoever is on it ('Police radio' the dispatcher, 'Water Police One / Two / Three (radio)' the launches).
const POLICE_DIR = {
  pa_ferry: { emotion: 'protective', intensity: 0.95, delivery: PA, prio: 1, when: 'A Water Police launch chasing your stolen ferry within ~120 m: its loudspeaker (one now, then every 9-15 s).' },
  pa_jetski: { emotion: 'protective', intensity: 0.95, delivery: PA, prio: 1, when: 'A Water Police launch chasing you on a jet ski: its loudspeaker.' },
  pa_swim: { emotion: 'protective', intensity: 0.85, delivery: PA, prio: 1, when: "A Water Police launch coming for you while you're swimming: its loudspeaker." },
  pa_stopped: { emotion: 'protective', intensity: 0.8, delivery: PA, prio: 1, when: "You've stopped (or given up) with a launch alongside: the PA before they board." },
  pa_warning: { emotion: 'furious', intensity: 1.0, delivery: PA, prio: 1, when: 'The last warning on the PA before the officers open fire.' },
  rammed_by_you: { emotion: 'furious', intensity: 1.0, delivery: PA, prio: 1, when: 'You ram a Water Police launch: its PA / the officer at the wheel.' },
  radio_first: { emotion: 'neutral', intensity: 0.6, delivery: RADIO, prio: 1, when: 'The first Water Police launch sets out after you (subtitle + the car scanner).' },
  radio_join: { emotion: 'protective', intensity: 0.75, delivery: RADIO, prio: 1, when: 'Another Water Police launch joins the chase as the wanted level rises (subtitle + scanner).' },
  radio_chase: { emotion: 'stressed', intensity: 0.85, delivery: RADIO, prio: 1, when: 'Two or more launches chasing you: radio chatter between them (subtitle + scanner).' },
  radio_rammed: { emotion: 'horror', intensity: 1.0, delivery: RADIO, prio: 2, when: 'You ram a launch hard: its crew on the radio.' },
  radio_custody: { emotion: 'neutral', intensity: 0.55, delivery: RADIO, prio: 2, when: "You're busted on the river: the radio." },
  radio_lost: { emotion: 'tired', intensity: 0.6, delivery: RADIO, prio: 2, when: 'You shake off the Water Police: the radio.' },
  officer_warn: { emotion: 'protective', intensity: 1.0, delivery: DECK, prio: 1, when: 'The officers on a launch deck with guns up, warning you before they fire (every ~3 s).' },
  officer_fire: { emotion: 'furious', intensity: 1.0, delivery: DECK, prio: 1, when: 'An officer opens fire from the launch.' },
  officer_reload: { emotion: 'stressed', intensity: 0.95, delivery: DECK, prio: 1, when: 'An officer out of rounds, reloading on the deck (you within 60 m).' },
  officer_hold: { emotion: 'protective', intensity: 0.9, delivery: DECK, prio: 1, when: "You've stopped with officers covering you: they hold fire (every ~6 s)." },
  officer_rammed: { emotion: 'horror', intensity: 1.0, delivery: DECK, prio: 1, when: 'You ram a launch: the officers aboard, thrown about.' },
  officer_overboard: { emotion: 'stressed', intensity: 1.0, delivery: DECK, prio: 1, when: 'An officer knocked over the side: the crew, and the officer in the water.' },
  officer_board: { emotion: 'protective', intensity: 1.0, delivery: DECK, prio: 1, when: 'Officers boarding your vessel.' },
  radio_skis: { emotion: 'protective', intensity: 0.8, delivery: RADIO, prio: 1, when: 'A Water Police jet ski joins the chase (subtitle + scanner).' },
  officer_ski: { emotion: 'furious', intensity: 1.0, delivery: 'a police officer on a jet ski shouting across the water over a screaming engine, broad Queensland', prio: 1,
    when: 'A police jet ski rider alongside you, shouting across.' },
  officer_ski_off: { emotion: 'angry', intensity: 1.0, delivery: 'a police jet ski rider just thrown into the river, spluttering and furious, broad Queensland', prio: 1,
    when: 'A police jet ski rider knocked off into the river.' },
  officer_arrest: { emotion: 'protective', intensity: 0.9, delivery: 'a police officer making an arrest on a boat deck, out of breath, firm, broad Queensland', prio: 1, when: 'An officer cuffs you on the water.' },
};
const POLICE_ONE = {      // a line's own direction where it differs from its group's
  radio_fifty_knots: { emotion: 'deadpan' }, radio_turning: { intensity: 1.0 }, radio_pontoon: { intensity: 1.0 },
  radio_no_ramming: { emotion: 'protective', delivery: DISPATCH },
  officer_im_right: { emotion: 'angry', delivery: 'a police officer spluttering in the river, furious and determined, broad Queensland' },
  arrest_its_a_ferry: { emotion: 'deadpan', intensity: 0.9 },
  officer_ram_warn: { delivery: DECK },
  // (its first take came out mumbled - Whisper heard "Go on Randy's Bell!" - so it's asked for clearly enunciated)
  ski_going_round: { delivery: 'a police officer on a jet ski shouting across the water over the engine, each word clear and punchy, broad Queensland' },
};
const radioVoices = who => /^Police radio/.test(who) ? ['police_f'] : /\b(One|Three)\b/.test(who) ? ['police_m'] : /\bTwo\b/.test(who) ? ['police_f'] : POL;
const policeGroupOf = {};
for (const [g, ids] of Object.entries(POLICE_GROUPS)) for (const id of ids) policeGroupOf[id] ||= g;
for (const [id, P] of Object.entries(POLICE_LINES)) {
  if (P.who !== 'pa' && P.who !== 'radio' && P.who !== 'officer') continue;          // (narration and the bust screen: captions)
  const m = /^([^:"]+):\s*"(.+)"$/.exec(P.text);
  if (!m) continue;
  const g = policeGroupOf[id] || (P.who === 'pa' ? 'pa_ferry' : P.who === 'radio' ? 'radio_join' : 'officer_warn');
  const D = POLICE_DIR[g] || POLICE_DIR.officer_warn, bank = 'police_' + g;
  const B = WATER_BANKS[bank] ||= { cat: 'Water Police', who: m[1], voice: POL, emotion: D.emotion, intensity: D.intensity, delivery: D.delivery,
    range: P.who === 'pa' ? 140 : P.who === 'officer' ? 70 : 0, prio: D.prio, police: true, when: D.when,
    path: `src/ferry/police.js / policecrew.js policeSay(ctx, '${g}' | id) -> ctx.voice -> src/ferry/water_lines.js policeVoice`, lines: [] };
  B.lines.push([m[2], { id: 'police.' + id, who: m[1], voice: P.who === 'radio' ? radioVoices(m[1]) : POL, ...(POLICE_ONE[id] || {}),
    range: P.who === 'pa' ? 140 : P.who === 'officer' ? 70 : 0 }]);
}

// ---------------------------------------------------------------- the lines, flattened (id: '<bank>.<n>', or the police id)
const isF = v => /_f(_|$)/.test(v);
export const WATER_LINES = {};
const BYBANK = {};
for (const [bank, B] of Object.entries(WATER_BANKS)) {
  BYBANK[bank] = B.lines.map((x, i) => {
    const [text, o = {}] = Array.isArray(x) ? x : [x];
    const v = o.voice || B.voice || 'aus_m_mid';
    const L = { id: o.id || `${bank}.${i + 1}`, bank, text, who: o.who || B.who, voices: Array.isArray(v) ? v : [v], emotion: o.emotion || B.emotion || 'neutral',
      intensity: o.intensity ?? B.intensity ?? 0.8, delivery: o.delivery ?? B.delivery ?? '', range: o.range ?? B.range ?? 0, cat: B.cat, situation: B.when, path: B.path,
      prio: B.prio || 2, police: !!B.police };
    WATER_LINES[L.id] = L;
    return L;
  });
}
const norm = s => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
// the police lines' words -> their direction, so ctx.subtitle('Water Police (PA): "..."') plays the recording too
// (never over a direction the game already has for those words)
for (const L of Object.values(WATER_LINES)) {
  if (!L.police || !Voices?.directions) continue;
  const k = norm(L.text);
  if (!Voices.directions.has(k)) Voices.directions.set(k, { voice: L.voices[0], emotion: L.emotion, intensity: L.intensity, delivery: L.delivery });
}

// ---------------------------------------------------------------- picking and saying
const recent = {};
/** a line of a bank (not one of its last few; female: of that gender, when the bank has one) -> line or null */
export function pickWaterLine(bank, female) {
  let pool = BYBANK[bank];
  if (!pool?.length) return null;
  if (female != null) { const g = pool.filter(L => L.voices.some(v => isF(v) === !!female)); if (g.length) pool = g; }
  const last = recent[bank] || (recent[bank] = []);
  const fresh = pool.filter(L => !last.includes(L.id));
  const L = (fresh.length ? fresh : pool)[Math.floor(Math.random() * (fresh.length || pool.length))];
  last.push(L.id); if (last.length > Math.min(3, pool.length - 1)) last.shift();
  return L;
}
/** the voice a line is said in (a two-voice line: the one of that gender) */
export function waterVoice(L, female) {
  if (female != null) { const v = L.voices.find(x => isF(x) === !!female); if (v) return v; }
  return L.voices[0];
}
export const waterStats = { said: 0, voiced: 0, far: 0 };
/** say a line of a bank (or one line by id) at a spot -> the line, or null. See the header. */
export function waterSay(ctx, bankOrId, o = {}) {
  const L = WATER_LINES[bankOrId] || pickWaterLine(bankOrId, o.female);
  if (!L || !ctx) return null;
  const p = o.follow ? o.follow() : o.x != null ? { x: o.x, z: o.z } : null;
  const range = o.range ?? (L.range || 34), pl = ctx.player;
  if (p && pl && Math.hypot(p.x - pl.x, p.z - pl.z) > range) { waterStats.far++; return null; }
  waterStats.said++;
  const secs = o.secs ?? Math.min(4.8, Math.max(1.8, 1.1 + L.text.length * 0.055));
  ctx.subtitle?.(`${L.who}: "${L.text}"`, secs, false, null, o.sub || null);
  voiceLine(ctx, L, p, range, o);
  return L;
}
// the recorded voice of a line (no subtitle): at p (positional, following o.follow) or, with no p, wherever you are
function voiceLine(ctx, L, p, range, o = {}) {
  const sfx = ctx.sfx;
  if (!sfx?.say) return false;
  waterStats.voiced++;
  let voice = waterVoice(L, o.female);
  if (typeof o.female === 'boolean' && !fitsBody(voice, o.female)) voice = matchVoice(voice, o.female, o.age, L.id);   // (no take of theirs in this gender: theirs, live)
  sfx.say(L.text, { voice, emotion: L.emotion, intensity: L.intensity, delivery: L.delivery, who: L.who, range, shout: range > 40,
    key: o.key || `water:${L.who.toLowerCase()}`, ...(p ? { x: p.x, z: p.z } : {}), ...(o.follow ? { follow: o.follow } : {}), ...(o.volume ? { vol: o.volume } : {}),
    alog: { who: L.who, voice_id: voice, category: L.cat, situation: L.bank, id: 'water:' + L.id } });
  return true;
}
/** ctx.voice for src/ferry/policelines.js policeSay(ctx, id): the recorded line (policeSay shows the subtitle). A PA /
 *  officer line comes from the launch where(id) gives ({ follow, female, key } of the nearest launch on the river, or
 *  null: then from nowhere in particular); a radio line plays wherever you are. -> true when it was handed to the voice */
export function policeVoice(ctx, id, where) {
  const L = WATER_LINES['police.' + id];
  if (!L || !ctx) return false;
  if (!L.range) return voiceLine(ctx, L, null, 34, { key: 'water:police radio', volume: 0.85 });
  const at = where?.(L) || null, p = at?.follow ? at.follow() : null, pl = ctx.player;
  if (p && pl && Math.hypot(p.x - pl.x, p.z - pl.z) > L.range) { waterStats.far++; return false; }
  return voiceLine(ctx, L, p, L.range, { follow: at?.follow, female: at?.female, key: at?.key });
}
