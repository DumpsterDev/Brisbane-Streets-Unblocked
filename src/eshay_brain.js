// Eshay packs (src/eshays.js): the decisions as plain data and functions (no three.js, no DOM), so tools/test_eshays.mjs
// can run whole packs in Node. The game layer senses (line of sight, police), moves the bodies (collision, footpaths),
// voices the lines and resolves the stabs; this file decides who does what.
//   LOOK    eshayLook(): the real Western Sydney / Brisbane eshay kit (Wikipedia "Eshay", manofmany.com,
//           bosshunting.com.au): striped polo or a black / grey / navy tracksuit top (sometimes a black puffer),
//           knee-length basketball shorts or trackies with white socks pulled up over the cuffs, TN-style runners
//           (black, "sunset" orange to purple, blue to purple, all white), a cap worn high and tilted or a bucket hat, a
//           bum bag crossbody high on the chest, a gold chain, and a mullet (rat tail, shaved sides, bleached tips).
//           Older teens and young adults (17-21), never kids: the player can fight them. No brand logos, only the look.
//   PACK    3-6 lads: a leader on the footpath and followers in a loose formation, loud and chatty.
//   MODES   roam -> (they see you) taunt from ~15 m -> attack: surround you, knives out, telegraphed stabs, one or two
//           at a time -> leave (you ran, got dropped, or they've had their fun) | scatter (two of them down, or the
//           police) -> gone (the game recycles the pack somewhere out of sight).
//   RULES   one pack engaging at a time (the director), cooldowns per pack and between packs, a cap on what one pack
//           does to you, and they bolt from the police.

export const ESH = Object.freeze({
  maxPacks: 3,                 // at most, one per home zone (CBD, South Bank, the Valley edge)
  size: [3, 6],
  heights: [0.93, 0.955, 0.98, 1.0, 1.025, 1.05],   // Human scale: some short, some lanky
  age: [17, 21],
  notice: 22,                  // m: they clock you (with a line of sight)
  taunt: 15,                   // m: where the mouthing off starts
  tauntHold: 12.5,             // m: they stand off here while they taunt
  tauntT: [3.5, 5.5],          // s of taunting before the knives come out
  ring: 2.3,                   // m: the circle round you
  ringSpin: 0.22,              // rad/s: circling, sizing you up
  strikeStart: 1.75,           // m: close enough to wind up
  reach: 1.9, arc: 0.5,        // the stab lands inside this range, in front of them (cos), unless you dodge
  windup: 0.55,                // s: telegraphed (knife hand cocked back, the Windup clip)
  stabDmg: [14, 20],           // hp. A crackhead punch is 8-13, a crackhead with a bottle 14-20
  stabCd: [2.2, 3.2],          // s between one lad's stabs
  packGap: [1.2, 1.8],         // s between any two stabs from the same pack (about one every 1.5-2 s)
  maxWinding: 2,               // lads winding up at once
  rob: 0.25, robAmt: [4, 12],  // chance a stab that lands also runs your pockets, and for how much
  hp: [55, 75],
  rejoinHp: 30,                // a lad who gets back up and keeps going
  downT: [1.0, 1.5],           // s on the ground after a knockout punch, then a quick GetUp (eshays.js; a car's ragdoll
                               // decides its own). Was 6-9 s, then 2.5-4: everybody took too long to get up
  rejoin: 0.5,                 // chance a lad back on his feet keeps going (else he runs)
  scatterDown: 2,              // this many down at once and the pack scatters
  engageMax: 40,               // s: they get bored
  damageCap: 60,               // hp: they've done enough (they take your cash and go)
  lostDist: 40, lostT: 4,      // you got away
  tauntLost: 30,               // m: walked off while they were still mouthing
  leaveT: 7,                   // s walking off before they roam again
  packCd: 60,                  // s before this pack will have another go
  globalCd: 25,                // s after any engagement before another pack starts one
  heckleCd: [12, 20],          // s between shouts from a pack that isn't allowed to engage
  banter: [5, 9], banterR: 35, // s between lines while roaming; only when you're within this many metres
  tauntLine: [2.2, 3.4], attackLine: [3, 5],
  fleeT: 12, fleeGone: 60,     // s running (or m from you) before a runner is gone
  police: { unit: 45, officer: 35, sert: 60, call000: 70, wanted: 90 },   // m: how close the police are before they bolt
  speed: { walk: 1.3, catchUp: 2.2, swagger: 1.5, ring: 2.4, ringFar: 4.2, lunge: 3.4, leave: 1.5, flee: 5.2 },
});

// ------------------------------------------------------------------ Phase 3: hanging about, and the five-star chase
// HANG: a group at one of their spots (src/eshay_hangouts.js: the Mall, Maccas, the stations, KGS...) mucking about.
// Never hostile by itself: banter among themselves, an "Oi oi." if you walk right up, a mouthful if you stand in the
// middle of them; swing at one or talk your way into it (provoke) and it's the pack's usual fight.
export const HANG = Object.freeze({
  banter: [6, 11], banterR: 28,          // s between lines among themselves; only when you're within this many m
  greetR: 6, greetCd: [14, 24],          // you walk right up: one of them clocks you
  crowdR: 2.2, crowdT: 4,                // you stand in the middle of them this long: "Oi! Watch it, ya dog!" (still no fight)
});
// CHASE: you hit five stars and the eshays near you (and a pack that comes looking) are in it too. They sprint, cut the
// corner to where you're going, fan out to either side of your line, swing (a punch, a stab once the knives are out)
// when they catch you, shout the whole way, and give up when you're well clear or in a fast car. Below five stars it's
// over: they peel off (and bolt if the police are right there).
export const CHASE = Object.freeze({
  wanted: 5,                   // stars
  join: 75,                    // m: a pack this near you at five stars joins in
  maxLads: 9,                  // lads chasing at once, all packs (readable; the perf budget)
  huntAfter: [5, 9],           // s at five stars with nobody chasing before a pack comes looking for you
  hunt: [70, 115],             // m from you where it turns up (out of sight)
  sprint: 6.3,                 // m/s: you sprint at 7.4, so flat out you get away slowly; jog and they catch you
  burst: 7.4, burstT: 1.4, burstCd: [2.5, 4], burstR: 9,   // a burst of speed when they're close
  lead: 1.3,                   // s: they run at where you'll be (cutting the corner), at most this far ahead
  flank: [2.5, 5.5],           // m: the others fan out to the sides of your line, closing in as they get near
  close: 4,                    // m: inside this they ring you instead of running at you
  strike: 1.6, windup: 0.38,   // m, s: a quick, telegraphed swing when they catch you
  punchDmg: [6, 10],           // hp (a stab: ESH.stabDmg)
  swingGap: [0.9, 1.4],        // s between any two swings at you, all the packs together (two packs don't land at once)
  knivesAfter: 5,              // s up close (within knivesR m of you) before the knives come out: fists first (straight
  knivesR: 15,                 // away if one of them gets hurt)
  damageCap: 35,               // hp one pack does to you before it's had its fun (you're getting shot at as well)
  mercyHp: 20,                 // you're this low: they run your pockets and leave you to the cops
  giveUp: 90, lostT: 3,        // m away for this long: they give up (a pack sent looking for you: huntGiveUp)
  huntGiveUp: 140,
  outran: 40,                  // m: you're still running (> 4.5 m/s) and this far ahead of all of them: they give up
  puffT: 12, restT: 5, jog: 4.4, recoverT: 8,   // s flat out before a lad runs out of puff, s jogging (m/s) to get it back,
                               // s to refill it when he isn't sprinting: you CAN get away on foot
  carFast: 9, carT: 1.2,       // you in a car doing more than 9 m/s (32 km/h) for this long: they give up
  line: [1.8, 3.0],            // s between shouts while they chase
  cd: 30,                      // s before a pack that gave up (or was called off) joins in again
  // each lad his own (ladTraits, set once when his pack is (re)started: AUDIT_2026-11-02 section 6 - "they chase me like
  // one body"): his pace (x the pack's speeds), how hard he accelerates (m/s^2: no more full speed on the first step),
  // how long he takes to join a chase (s), how long his puff lasts flat out (s) and how much he starts with, how soon
  // he gives up (x lostT), his windup (x windup), his own radius up close (m), and how long he takes to peel off when
  // the stars drop (s)
  traits: { pace: [0.87, 1.13], accel: [5, 9], react: [0.15, 0.9], puffT: [9, 15], puff0: [0.7, 1.0], giveUp: [0.7, 1.4], wind: [0.75, 1.25], ringR: [1.3, 2.2], peel: [0.3, 3] },
  brake: 14,                   // m/s^2: slowing is quick (a lad stopping short of you)
  // the approach: each chaser keeps the bearing he was dealt when the chase started (degrees off your line: - = your
  // left; 0 = straight at where you'll be; 180 = the one behind, at where you are), never re-dealt by distance each step
  bearings: [0, -50, 50, -20, 20, 180, -35, 35, 70],
  flankBear: 50,               // degrees: the bearing that is flank[1] m out (flank[0] at 20 and under)
  hesitate: [0.25, 0.7], hesitateP: 0.35,   // s, chance: a lad who has just caught up to you checks his step
  sway: 0.3, swayRate: [0.5, 1.1],          // rad, rad/s: his slot in the cluster drifts a little
  hangBack: 1.0, hitHang: 1.5,              // m further out while tired or just hit; s a hit keeps him back
});
/** one lad's chase traits (CHASE.traits), dealt when his pack is (re)started - never per step */
export function ladTraits(R = Math.random) {
  const T = CHASE.traits;
  return { pace: rr(R, T.pace[0], T.pace[1]), accel: rr(R, T.accel[0], T.accel[1]), react: rr(R, T.react[0], T.react[1]), puffT: rr(R, T.puffT[0], T.puffT[1]),
    puff0: rr(R, T.puff0[0], T.puff0[1]), giveUp: rr(R, T.giveUp[0], T.giveUp[1]), wind: rr(R, T.wind[0], T.wind[1]), ringR: rr(R, T.ringR[0], T.ringR[1]),
    peel: rr(R, T.peel[0], T.peel[1]), swayRate: rr(R, CHASE.swayRate[0], CHASE.swayRate[1]), swayPhase: R() * Math.PI * 2 };
}
/** the speed a lad is at this step, ramping towards the speed he wants at his own acceleration (CHASE.traits accel;
 *  CHASE.brake when slowing): the game moves him at what this returns, never straight at full speed */
export function rampSpeed(m, want, dt) {
  const a = m.tr ? m.tr.accel : 7, v = m.vel || 0;
  m.vel = want > v ? Math.min(want, v + a * dt) : Math.max(want, v - CHASE.brake * dt);
  return m.vel;
}

/** No back-to-back repeats: a shuffled bag per key, never one of the key's last few lines (every pack shares one
 *  picker, so two lads don't shout the same words one after the other). next(key, lines) -> a line | null */
export function createLinePicker(R = Math.random, recentN = 4) {
  const bags = new Map(), recent = new Map();
  return function next(key, lines) {
    if (!lines || !lines.length) return null;
    const last = recent.get(key) || [], keep = Math.min(recentN, lines.length - 1), avoid = keep > 0 ? last.slice(-keep) : [];
    let bag = bags.get(key);
    if (!bag || !bag.length || bag.src !== lines) {
      bag = lines.slice(); for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
      bag.src = lines; bags.set(key, bag);
    }
    let i = bag.findIndex(t => !avoid.includes(t));
    let text;
    if (i >= 0) text = bag.splice(i, 1)[0];
    else { const alt = lines.filter(t => !avoid.includes(t)); text = alt.length ? alt[Math.floor(R() * alt.length) % alt.length] : lines[0]; }
    last.push(text); while (last.length > 8) last.shift(); recent.set(key, last);
    return text;
  };
}

// ------------------------------------------------------------------ rng helpers (the game passes Math.random)
const pk = (R, a) => a[Math.floor(R() * a.length) % a.length];
const pw = (R, list) => { let s = 0; for (const e of list) s += e[1]; let x = R() * s; for (const e of list) { x -= e[1]; if (x < 0) return e[0]; } return list[list.length - 1][0]; };
const rr = (R, a, b) => a + R() * (b - a);
const rng2 = (R, [a, b]) => rr(R, a, b);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ------------------------------------------------------------------ lines
// The pack's fixed lines, by bank; the bank's suffix is the emotion they're voiced with. Pre-rendered in every eshay
// voice (python -m ai.tools.pregen_lines --only eshay). The same banks are in ai/data/lines.json "eshay" (the agent
// service's stock lines for them too): tools/test_eshays.mjs checks the two match.
export const LINES = {
  banter_happy: ['Eshay brah!', 'Adlay!', 'Keen for a bev?', 'Yeah nah brah.', 'Mate, check me new TNs.', "C'mon lad, we're missin' the train."],
  taunt_angry: ["Oi mate! What you lookin' at?", "Oi mate, come 'ere!", 'You got a problem, mate?', "Nice TNs, mate. Hand 'em over.",
    "Oi! You deaf or somethin'?", 'Look at this cooked unit!', 'Oi lad, you right?', 'That your mate, lad?'],
  knife_angry: ['Empty ya pockets, mate!', 'Give us ya phone, mate!', "Empty 'em. Now!", "You're cooked, mate!"],
  hit_angry: ['Ahh! You mongrel!', "Oi! That's me face, mate!"],
  down_afraid: ['Leave it, mate! Leave it!', "Ahh, I'm done, I'm done!", 'Nah lad, leave it.'],
  scatter_afraid: ['Boys! Bail! Bail!', "Yeah nah, I'm out!"],
  cops_afraid: ['Cops! Split!', 'Jacks! Run, boys!'],
  lost_angry: ['Yeah, run, ya dog!', "We'll find ya, mate!"],
  won_happy: ['Eshay! Too easy!', 'Get fucked, mate!', "Yes lad! That's mint."],
  confront_angry: ['Oi! Watch it, ya dog!'],
  answer_neutral: ['Yeah nah, what, mate?'],
  greet_neutral: ['Oi oi.'],
};
// the 2026 lines' own delivery notes (the voice direction on top of the bank's emotion: big, cocky, funny; the voices'
// own nasal western-suburbs accent): src/eshays.js asks for each line with its note, and the recordings
// (data/rerecord_2026.json, python -m ai.tools.pregen_lines --only rerecord) are made with exactly these. A line without
// one is asked for as before (its recording has no note).
const LAD = 'nasal broad Aussie eshay';
export const LINE_DELIVERY = {
  'Mate, check me new TNs.': `show-off, cocky and proud, laughing, ${ESH}`,
  "C'mon lad, we're missin' the train.": `impatient, cackling, hurrying the boys, ${ESH}`,
  "Oi mate! What you lookin' at?": `aggressive and cocky, puffing his chest out, ${ESH}`,
  "Oi mate, come 'ere!": `a menacing sing-song call, ${ESH}`,
  'You got a problem, mate?': `squaring up, aggressive, ${ESH}`,
  "Nice TNs, mate. Hand 'em over.": `fake-friendly, then menacing, ${ESH}`,
  'Oi lad, you right?': `a cocky challenge, chin up, ${ESH}`,
  'That your mate, lad?': `sneering, stirring, ${ESH}`,
  'Empty ya pockets, mate!': `snarling, threatening, ${ESH}`,
  'Give us ya phone, mate!': `aggressive and impatient, ${ESH}`,
  "You're cooked, mate!": `gleeful menace, cackling, ${ESH}`,
  "Oi! That's me face, mate!": `an outraged yelp, clutching his face, ${ESH}`,
  'Leave it, mate! Leave it!': `panicked, voice cracking, begging, ${ESH}`,
  'Nah lad, leave it.': `scared, backing off, whiny, ${ESH}`,
  'Boys! Bail! Bail!': `a panicked shriek, sprinting off, ${ESH}`,
  'Jacks! Run, boys!': `a panicked yell, voice cracking, ${ESH}`,
  "We'll find ya, mate!": `furious, shouting after them, ${ESH}`,
  'Get fucked, mate!': `a triumphant jeer, cackling, ${ESH}`,
  "Yes lad! That's mint.": `a gleeful whoop, ${ESH}`,
  'Yeah nah, what, mate?': `bored and cocky, a lazy ${LAD} drawl`,
};
const EMOTIONS = new Set(['angry', 'annoyed', 'afraid', 'happy', 'neutral']);
/** the emotion a bank is voiced with (its key's suffix, as ai/tools/pregen_lines.py reads it) */
export function bankEmotion(bank) { const e = String(bank).split('_').pop(); return EMOTIONS.has(e) ? e : 'neutral'; }
/** the bank a line event uses */
export const EVENT_BANK = { banter: 'banter_happy', taunt: 'taunt_angry', heckle: 'taunt_angry', knives: 'knife_angry', attack: 'knife_angry',
  hit: 'hit_angry', down: 'down_afraid', scatter: 'scatter_afraid', cops: 'cops_afraid', lost: 'lost_angry', won: 'won_happy', rejoin: 'knife_angry',
  // hanging about (HANG), and the five-star chase (CHASE). The game says the chase shouts (and the hangout banter) from
  // the street lines (data/street_lines.json 'eshay_chase_5star' / 'eshay_ambient', the reaction helper's catalogue)
  // when it has them; these banks are what it falls back on
  greet: 'greet_neutral', confront: 'confront_angry',
  chase_start: 'lost_angry', chase: 'taunt_angry', chase_close: 'knife_angry', chase_hit: 'won_happy', chase_end: 'lost_angry' };
/** the street-lines situation (data/street_lines.json) a line event is said from first, or null: only its bank */
export const EVENT_SITUATION = { chase_start: 'eshay_chase_5star', chase: 'eshay_chase_5star', banter: 'eshay_ambient' };

// ------------------------------------------------------------------ voices (ai/data/voices.json, archetypes.json "eshay")
export const VOICES = ['eshay_m', 'eshay_m_2', 'eshay_m_3'];
// src/cityai.js names crowd agents `${kind}_${index}_${hash4(look)}` and picks a voice from the service's pool with
// hashN(id): the same hashes here, so the lad's scripted lines and anything the AI has him say share one voice.
export const hashN = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
export const hash4 = s => hashN(s).toString(36).slice(-4);
export function cityId(look, idx) {
  return `esh_${idx}_${hash4(JSON.stringify([look.skin, look.hair, look.shirt, look.pants, look.female, look.hivis, look.dress, look.archetype]))}`;
}
/** a lad's voice from his identity id (src/npc/identity.js): the same pick src/cityai.js guessVoice makes from the
 *  service's 'eshay.m' pool, so his scripted lines and his AI lines sound like one person */
export function voiceFor(id, pool = VOICES) { const p = pool && pool.length ? pool : VOICES; return p[hashN(String(id)) % p.length]; }
export function voiceOf(look, idx, pool = VOICES) { const p = pool && pool.length ? pool : VOICES; return p[hashN(cityId(look, idx)) % p.length]; }

// ------------------------------------------------------------------ the look
const SKIN = [[0xf3d3be, 3], [0xeec4a6, 4], [0xe8b894, 4], [0xe0ac86, 4], [0xd9a57a, 2], [0xc68a62, 2], [0xb57e56, 2], [0x9a6440, 1.5], [0x7a4a2e, 1], [0x5e3a24, 0.6]];
const HAIR = [[0x1d1510, 4], [0x2a1d14, 4], [0x3b2616, 3], [0x5a3a22, 2], [0x7a5534, 1.2], [0xa77b4a, 0.8]];
const EYES = [0x3a2a1a, 0x4a3520, 0x4a6fa5, 0x5d7a4a, 0x2a1d14];
// striped polos (Polo / Nautica style): body + stripe colour
const POLO = [[0x1b2a4a, 0xffffff], [0xb3172b, 0xffffff], [0x1f6b3a, 0xffffff], [0x7fb3e0, 0xffffff], [0x151515, 0xffffff], [0x1b2a4a, 0xf2c14e],
  [0xffffff, 0x1b2a4a], [0xf2c14e, 0x1b2a4a], [0xff7a1a, 0x1b2a4a]];
const TRACK = [0x151515, 0x1a1a1a, 0x3a3d42, 0x6e7278, 0x1c2a4a];
// chest-band polos: body, band, thin stripe
const BAND_POLO = [[0x1c2a4a, 0xb3172b, 0xffffff], [0x151515, 0xb3172b, 0xffffff], [0x151515, 0xf2f2f2, 0xb3172b], [0x1c2a4a, 0xf2f2f2, 0x7fb3e0],
  [0xf2f2f2, 0x1c2a4a, 0xb3172b], [0x3a3d42, 0xf2c14e, 0x151515]];
const SHORTS = [0x151515, 0x1c2a4a, 0x3a3d42, 0xf2f2f2, 0xb3172b, 0x6e7278];
// TN-style runners: [upper at the toe / sole line, upper at the top, sole, the side "fingers"]
export const TNS = {
  black: [0x121212, 0x2a2a2a, 0x151515, 0x050505],
  sunset: [0xffb000, 0x5a1f8c, 0xf4f4f4, 0x111111],
  hyperblue: [0x2f6bff, 0x6a2aa0, 0xf4f4f4, 0x111111],
  white: [0xf4f4f4, 0xe6e6e6, 0xf4f4f4, 0xb9bec4],
  red: [0xd41a2a, 0x1a1a1a, 0x151515, 0x0a0a0a],
};
const TN_ODDS = [['black', 40], ['sunset', 20], ['hyperblue', 18], ['white', 14], ['red', 8]];
const CAPS = [0x141414, 0xf2f2f2, 0x1c2a4a, 0xb01c2a, 0x8a8f96];
const BUCKETS = [0x141414, 0xf2f2f2, 0xe9e2cf, 0x3a3d42];
const BAGS = [0x141414, 0x141414, 0x2b2d30, 0x1c2a4a, 0x8a6a4a, 0xe9e9e9];

/** One lad's look (clothes.js look fields + the eshay kit for src/eshay_kit.js). R: () => [0, 1). */
export function eshayLook(R = Math.random, o = {}) {
  const L = { female: false, archetype: 'eshay', kind: 'eshay', skin: pw(R, SKIN), hair: pw(R, HAIR), iris: pk(R, EYES), hairStyle: 'short' };
  L.skinGroup = [0xc68a62, 0xb57e56].includes(L.skin) ? 3 : L.skin === 0x9a6440 ? 4 : [0x7a4a2e, 0x5e3a24].includes(L.skin) ? 6 : 0;   // (face family: src/assets.js pickSkin)
  L.age = Math.round(rr(R, ESH.age[0], ESH.age[1] + 0.49));
  L.height = o.height ?? pk(R, ESH.heights);
  L.build = pw(R, [['slim', 45], [null, 47], ['heavy', 8]]);
  L.beard = R() < 0.08;                                        // bum fluff at most
  // top: striped polo (collar + placket), a tracksuit top, or a black puffer (quilted: close-toned bands)
  const top = pw(R, [['polo', 46], ['track', 38], ['puffer', 16]]);
  L.top = top;
  if (top === 'polo' && R() < 0.4) {                           // the chest-band polo: a block of colour + a thin stripe across chest and sleeves
    const c = pk(R, BAND_POLO); Object.assign(L, { shirt: c[0], shirt2: c[1], shirt3: c[2], pat: 'band', neck: 'collar', placket: true, sleeves: 'short' });
  } else if (top === 'polo') { const c = pk(R, POLO); Object.assign(L, { shirt: c[0], shirt2: c[1], pat: 'stripes', neck: 'collar', placket: true, sleeves: 'short' }); }
  else if (top === 'track') {
    L.shirt = pk(R, TRACK); L.neck = 'collar'; L.sleeves = 'long';
    if (R() < 0.35) { L.pat = 'raglan'; L.shirt2 = L.shirt === 0x151515 || L.shirt === 0x1a1a1a ? 0x3a3d42 : 0x151515; }
    else { L.trackTop = true; L.shirt2 = R() < 0.8 ? 0xf2f2f2 : 0xc9a227; }     // the striped trackie top: white (or gold) stripes, zip, piping
  } else Object.assign(L, { shirt: 0x161616, shirt2: 0x0c0c0c, pat: 'stripes', neck: 'collar', sleeves: 'long' });
  // bottoms: knee-length basketball shorts with long white socks, or trackies with the socks pulled up over the cuffs
  const trackies = R() < (top === 'polo' ? 0.35 : 0.6);
  L.bottom = trackies ? 'trackies' : 'shorts';
  if (trackies) { L.pants = pk(R, TRACK); L.cut = 'long'; L.trackStripes = R() < 0.8; L.stripe = !L.trackStripes && R() < 0.6; L.pants2 = 0xf2f2f2; }
  else {
    L.pants = pk(R, SHORTS); L.cut = pw(R, [['mid', 60], ['short', 20], ['knee', 20]]);   // short shorts, mostly above the knee
    const p = R();
    if (p < 0.22) { L.lpat = 'split'; L.pants = pk(R, [0x1c2a4a, 0x151515]); L.pants2 = pk(R, [0xb3172b, 0xf2f2f2, 0x7fb3e0]); }   // one leg each colour
    else if (p < 0.5) { L.lpat = 'panel'; L.pants2 = L.pants === 0xf2f2f2 ? 0x151515 : 0xf2f2f2; }
    else if (p < 0.75) { L.stripe = true; L.pants2 = 0xf2f2f2; }
  }
  L.sockH = R() < 0.65 ? rr(R, 0.15, 0.21) : rr(R, 0.25, 0.31);   // m above the sole: crew socks mostly, some pulled right up
  L.sockCol = pw(R, [[0xf6f6f6, 70], [0x151515, 20], [0x8a8f96, 6], [0x2f6b4a, 4]]);
  L.socks = L.sockCol;                                         // (the body's own sock paint too, under the kit's socks)
  // TN-style runners
  L.tnName = pw(R, TN_ODDS); const tn = TNS[L.tnName];
  L.shoes = tn[0]; L.tn = tn; L.sneakers = tn[2];
  // head: a cap worn high and tilted, a bucket hat, or nothing (the mullet out)
  const head = pw(R, [['cap', 52], ['bucket', 14], ['none', 34]]);
  L.headwear = head;
  if (head === 'cap') { L.capCol = pk(R, CAPS); L.capTilt = rr(R, 0.02, 0.12); L.capYaw = rr(R, -0.08, 0.08); L.capHigh = R() < 0.2; }   // worn on the head, brim forward
  if (head === 'bucket') L.bucketCol = pk(R, BUCKETS);
  L.mullet = R() < 0.85; L.ratTail = L.mullet && R() < 0.4; L.bleach = R() < 0.25;
  L.bumbag = R() < 0.72 ? pk(R, BAGS) : null;
  L.chain = R() < 0.62;
  L.sunnies = R() < 0.45 ? pk(R, [0x0d0f12, 0x0d0f12, 0x1a2633, 0x2a1a33]) : false;   // wraparound shields, often white frames
  L.sunWrap = !!L.sunnies && R() < 0.8; L.sunFrame = L.sunWrap && R() < 0.5 ? 'white' : 'black';
  L.mo = R() < 0.3;                                            // the thin mo
  L.hat = null; L.hood = null; L.backpack = null; L.lanyard = false; L.hivis = false; L.dress = false; L.skirt = false;
  return L;
}

// ------------------------------------------------------------------ formation and the ring
// Followers' slots behind the leader: side (+ = the leader's left, m), back (m). A loose wedge, two or three abreast.
export const FORMATION = [[0, 0], [-0.9, 0.55], [0.9, 0.55], [-0.5, 1.7], [0.55, 1.75], [0, 2.8]];
/** where follower k stands for a leader at (x, z) walking along heading h (0 = +z); shrink (0..1) pulls the wedge in */
export function formationPoint(x, z, h, k, jitter = 0, shrink = 1) {
  const f = FORMATION[k] || [0, k];
  const side = f[0] * shrink, back = f[1] + jitter;
  const fx = Math.sin(h), fz = Math.cos(h), lx = Math.cos(h), lz = -Math.sin(h);   // forward, and the leader's left (+x at h = 0)
  return { x: x + lx * side - fx * back, z: z + lz * side - fz * back };
}
/** a point on the ring of radius r round (px, pz) at angle a (0 = +z) */
export const ringPoint = (px, pz, a, r = ESH.ring) => ({ x: px + Math.sin(a) * r, z: pz + Math.cos(a) * r });
const wrap = a => { a %= Math.PI * 2; return a < 0 ? a + Math.PI * 2 : a; };
/** spread these lads evenly round (px, pz), keeping their order round the circle (nobody cuts across); a0 turns it.
 *  -> Map lad -> angle */
export function ringAngles(lads, px, pz, a0 = 0) {
  const out = new Map();
  if (!lads.length) return out;
  const cur = lads.map(m => ({ m, a: wrap(Math.atan2(m.x - px, m.z - pz)) })).sort((p, q) => p.a - q.a);
  const n = cur.length, step = Math.PI * 2 / n;
  // the rotation of the evenly spaced set that moves them least
  let best = 0, bestCost = Infinity;
  for (let s = 0; s < n; s++) {
    let sum = 0;
    for (let i = 0; i < n; i++) { let d = cur[i].a - (a0 + step * ((i + s) % n)); d = Math.atan2(Math.sin(d), Math.cos(d)); sum += d * d; }
    if (sum < bestCost) { bestCost = sum; best = s; }
  }
  for (let i = 0; i < n; i++) out.set(cur[i].m, a0 + step * ((i + best) % n));
  return out;
}

// ------------------------------------------------------------------ the police
/** the nearest police they'd bolt from, or null. c = { x, z, wanted, units: [{x,z}], officers: [{x,z,civilian,down}],
 *  sert: [{x,z}], call000: {x,z} | null } (what the game has) */
export function policeThreat(x, z, c) {
  if (!c) return null;
  const P = ESH.police, wanted = (c.wanted || 0) >= 1;
  let best = null, bd = Infinity;
  const test = (o, r) => { if (!o) return; const d = Math.hypot(o.x - x, o.z - z); if (d < (wanted ? Math.max(r, P.wanted) : r) && d < bd) { bd = d; best = { x: o.x, z: o.z, d }; } };
  for (const u of c.units || []) test(u, P.unit);
  for (const o of c.officers || []) if (!o.civilian && !(o.down > 0)) test(o, P.officer);
  for (const o of c.sert || []) test(o, P.sert);
  if (c.call000) test(c.call000, P.call000);
  return best;
}

// ------------------------------------------------------------------ packs
export function createDirector() { return { engaged: null, cdT: 0, clock: 0, events: 0, swingT: 0 }; }   // (swingT: the five-star chase's gap between any two swings, every pack)

/** a lad: position / heading are the game's; the rest is decided here */
export function newLad(i) {
  return { i, x: 0, z: 0, heading: 0, state: 'gone', hp: 60, hpMax: 60, windup: 0, strikeCd: 0, recoverT: 0, staggerT: 0,
    downT: 0, fleeT: 0, knife: false, lunge: false, goal: { x: 0, z: 0, speed: 0, face: null }, d: 99, down: 1, scared: 1,
    // the chase (CHASE.traits): his own traits, the speed he is at (rampSpeed), his bearing, his delay before joining,
    // his own lost clock, his peel-off clock (< 0: not peeling), the moment he was last hit, his hesitation, his slot
    tr: null, vel: 0, bear: 0, reactT: 0, lostT: 0, peelT: -1, hitT: 0, hesT: 0, ringR: 1.8, ringA: 0, lookBack: 0 };
}
export function newPack(id, zone = null) {
  return { id, zone, mode: 'gone', modeT: 0, lads: [], size: 0, engageT: 0, dealt: 0, cdT: 0, gapT: 0, lostT: 0, lineT: 0, banterT: 4,
    heckleT: 0, tauntT: 0, ringA: 0, ringDir: 1, threat: null, robbed: false, respawnT: 0, strikes: 0,
    ambient: false,             // a hangout group (src/eshay_hangouts.js): settles back to 'hang' instead of roaming
    chaseT: 0, chaseCd: 0, carT: 0, knives: false, hurt: false, hunting: false, crowdT: 0 };
}
/** (re)start a pack of `size` lads (the game has placed them); lads beyond size stay gone. mode: 'roam' (walking the
 *  footpaths) | 'hang' (a hangout group, settled where the game put them) */
export function startPack(P, size, R = Math.random, mode = 'roam') {
  P.size = size; P.mode = mode; P.modeT = 0; P.engageT = 0; P.dealt = 0; P.cdT = rr(R, 5, 15); P.gapT = 0; P.lostT = 0;
  P.chaseT = 0; P.chaseCd = 0; P.carT = 0; P.knives = false; P.hurt = false; P.hunting = false; P.crowdT = 0;
  P.lineT = 0; P.banterT = rr(R, 2, 5); P.heckleT = 0; P.threat = null; P.robbed = false; P.strikes = 0; P.ringDir = R() < 0.5 ? -1 : 1;
  P.lads.forEach((m, i) => {
    Object.assign(m, { state: i < size ? 'ok' : 'gone', windup: 0, strikeCd: rr(R, 0.3, 1.2), recoverT: 0, staggerT: 0, downT: 0, fleeT: 0, knife: false, lunge: false, vel: 0, peelT: -1, hitT: 0, lookBack: 0 });
    m.tr = ladTraits(R);                                          // (his own pace, acceleration, reaction, puff, give-up: once)
    m.hpMax = m.hp = Math.round(rr(R, ESH.hp[0], ESH.hp[1]) * (0.9 + 0.2 * clamp(((m.height ?? 1) - 0.93) / 0.12, 0, 1)));
    m.down = avail(P, m);
  });
}
export const standing = P => P.lads.filter(m => m.state === 'ok');
// src/cityai.js reads lad.down (> 0: not a witness, not someone to talk to) and lad.scared (> 0: left out of the AI
// small talk between strangers; the pack has its own banter). A lad is only "available" strolling along with his mates
// or hanging about at their spot (talk your way into it from there).
const avail = (P, m) => (m.state === 'ok' && (P.mode === 'roam' || P.mode === 'hang') ? 0 : 1);
/** the animation byte the relay sends the others for lad m (src/main.js registerOnlineNpcs, src/multiplayer/npcs.js ANIM):
 *  4 = the Down pose only when he is really knocked down (state 'down') or a car's ragdoll has him - never from lad.down,
 *  which is the city AI's "busy" flag above (1 for every lad in a taunt, an attack or the chase): the others drew a chasing
 *  pack flat on the ground, sliding at them with its legs still (AUDIT_2026-11-02 section 1) */
export const netAnim = m => (m.h?.rag || m.state === 'down' ? 4 : 0);
export const downCount = P => P.lads.reduce((n, m) => n + (m.state === 'down' ? 1 : 0), 0);
export const hostile = P => P.mode === 'taunt' || P.mode === 'attack' || P.mode === 'chase';
const winding = P => P.lads.reduce((n, m) => n + (m.state === 'ok' && m.windup > 0 ? 1 : 0), 0);

function release(D, P) { if (D.engaged === P) { D.engaged = null; D.cdT = ESH.globalCd; } }
function setMode(D, P, mode) {
  if (P.mode === mode) return;
  if ((P.mode === 'taunt' || P.mode === 'attack') && mode !== 'taunt' && mode !== 'attack') release(D, P);
  P.mode = mode; P.modeT = 0;
  if (mode === 'leave' || mode === 'scatter' || mode === 'roam' || mode === 'hang') for (const m of P.lads) { m.windup = 0; m.lunge = false; if (m.state === 'ok') m.knife = false; }
}
/** someone in pack P was pushed too far (you talked to him and his AI brain decided to have a go, src/cityai.js): the
 *  taunting is over, knives out as soon as the pack steps (only if no other pack is at you; not while they scatter) */
export function provoke(D, P) {
  if (P.mode === 'chase') return true;                          // (five stars: they're already after you)
  if (P.mode === 'attack' || P.mode === 'scatter' || P.mode === 'gone' || (D.engaged && D.engaged !== P)) return P.mode === 'attack';
  setMode(D, P, 'taunt'); D.engaged = P; P.tauntT = 0; P.lineT = 0.4; P.lostT = 0;
  return true;
}
/** the director's clock and its safety net (an engaged pack that stopped engaging lets go) */
export function stepDirector(D, dt) {
  D.clock += dt; D.cdT = Math.max(0, D.cdT - dt); D.swingT = Math.max(0, (D.swingT || 0) - dt);
  if (D.engaged && !hostile(D.engaged)) D.engaged = null;
}
function say(ev, type, m) { ev.push({ type: 'line', bank: EVENT_BANK[type], why: type, m }); }
const speaker = (P, R, pref = null) => { const s = standing(P); return pref && pref.state === 'ok' ? pref : s.length ? pk(R, s) : null; };

/**
 * One step of a pack's decisions. s = what the game sensed this step:
 *   player { x, z, vx, vz (m/s: where you're heading, for the chase), driving, riding, hp, down (knocked flat: nobody
 *   winds up) }, seen (a lad has eyes on you), threat (police they'd bolt from: {x, z} | null), wanted (stars: at five
 *   a chasing pack ignores the police; below five the chase is over)
 *   dt, R (rng)
 * The lads' positions (x, z) and headings are the game's. Fills each lad's goal { x, z, speed, face } (face: {x, z} to
 * look at, or null = walk facing where they go; roam leaves the goals to the game's footpath walker, hang to the
 * game's hangout layout).
 * -> events: { type: 'line', bank, why, m } | { type: 'knives' } | { type: 'windup', m, blow? } | { type: 'strike', m,
 *            blow? ('punch' | 'stab': the chase; none: the knife fight's stab) } | { type: 'rob' } |
 *            { type: 'gesture', m } | { type: 'mode', from, to }
 */
export function stepPack(D, P, s) {
  const ev = [], dt = s.dt, R = s.R || Math.random, pl = s.player;
  if (P.mode === 'gone') return ev;
  const from = P.mode, settle = P.ambient ? 'hang' : 'roam';   // (where a fight or a chase ends up: back to their spot / the footpaths)
  P.modeT += dt; P.cdT = Math.max(0, P.cdT - dt); P.gapT -= dt; P.lineT -= dt; P.banterT -= dt; P.heckleT -= dt;
  P.chaseCd = Math.max(0, (P.chaseCd || 0) - dt);
  let dMin = Infinity;
  for (const m of P.lads) {
    m.d = Math.hypot(m.x - pl.x, m.z - pl.z);
    if (m.state === 'ok') { dMin = Math.min(dMin, m.d); m.strikeCd -= dt; m.recoverT -= dt; m.staggerT -= dt; }
    if (m.state === 'down') { m.downT -= dt; if (m.downT <= 0) getUp(D, P, m, R, ev); }
  }
  // ---- the police: everyone bolts (whatever they were doing) - except a pack chasing you at five stars: they're in it
  // with the coppers
  if (s.threat && P.mode !== 'scatter' && !(P.mode === 'chase' && (s.wanted ?? 0) >= CHASE.wanted)) {
    setMode(D, P, 'scatter'); P.threat = { x: s.threat.x, z: s.threat.z };
    const m = speaker(P, R); if (m) say(ev, 'cops', m);
    for (const l of P.lads) if (l.state === 'ok') { l.state = 'flee'; l.fleeT = 0; }
  }
  const up = standing(P);
  switch (P.mode) {
    case 'roam': {
      if (P.banterT <= 0) { P.banterT = rng2(R, ESH.banter); if (dMin < ESH.banterR && up.length) say(ev, 'banter', pk(R, up)); }
      if (s.seen && dMin < ESH.notice && !pl.driving && pl.hp > 0 && up.length) {
        if (!D.engaged && D.cdT <= 0 && P.cdT <= 0) {
          setMode(D, P, 'taunt'); D.engaged = P; P.tauntT = rng2(R, ESH.tauntT); P.lineT = rng2(R, ESH.tauntLine);
          say(ev, 'taunt', up[0]);
        } else if (P.heckleT <= 0) { P.heckleT = rng2(R, ESH.heckleCd); say(ev, 'heckle', pk(R, up)); }
      }
      break;
    }
    case 'hang': {                                            // at their spot (the game holds the bodies there)
      if (P.banterT <= 0) { P.banterT = rng2(R, HANG.banter); if (dMin < HANG.banterR && up.length) say(ev, 'banter', pk(R, up)); }
      if (!up.length || pl.driving || pl.hp <= 0) { P.crowdT = 0; break; }
      const near = up.reduce((a, m) => (!a || m.d < a.d ? m : a), null);
      if (s.seen && dMin < HANG.greetR && P.heckleT <= 0) { P.heckleT = rng2(R, HANG.greetCd); say(ev, 'greet', near); }
      // standing in the middle of them: one of them has a word (a gesture, a mouthful) - never more than that
      if (dMin < HANG.crowdR) { P.crowdT += dt; if (P.crowdT > HANG.crowdT) { P.crowdT = -8; say(ev, 'confront', near); ev.push({ type: 'gesture', m: near }); } }
      else if (P.crowdT > 0) P.crowdT = 0;
      break;
    }
    case 'taunt': {
      if (pl.driving || pl.hp <= 0 || !up.length) { setMode(D, P, settle); P.cdT = 20; break; }
      if (dMin > ESH.tauntLost) { P.lostT += dt; if (P.lostT > 3) { say(ev, 'lost', speaker(P, R)); setMode(D, P, settle); P.cdT = 20; P.lostT = 0; } break; }
      P.lostT = 0;
      for (const m of up) {                                   // stand off at ~12.5 m, facing you, and mouth off
        const k = m.d > ESH.taunt - 2 ? ESH.tauntHold / m.d : 1;
        m.goal.x = pl.x + (m.x - pl.x) * k; m.goal.z = pl.z + (m.z - pl.z) * k; m.goal.speed = ESH.speed.swagger; m.goal.face = pl;
        if (R() < dt * 0.4) ev.push({ type: 'gesture', m });
      }
      if (P.lineT <= 0) { P.lineT = rng2(R, ESH.tauntLine); say(ev, 'taunt', speaker(P, R)); }
      if (P.modeT > P.tauntT && dMin < ESH.taunt + 1) {
        setMode(D, P, 'attack'); P.engageT = 0; P.lineT = 1.2; P.ringA = Math.atan2(up[0].x - pl.x, up[0].z - pl.z);
        for (const m of up) m.knife = true;
        ev.push({ type: 'knives' }); say(ev, 'knives', up[0]);
      }
      break;
    }
    case 'attack': {
      P.engageT += dt;
      const down = downCount(P);
      if (down >= ESH.scatterDown || !up.length) {
        setMode(D, P, 'scatter'); P.threat = { x: pl.x, z: pl.z };
        const m = speaker(P, R); if (m) say(ev, 'scatter', m);
        for (const l of P.lads) if (l.state === 'ok') { l.state = 'flee'; l.fleeT = 0; }
        break;
      }
      if (pl.driving) { say(ev, 'lost', speaker(P, R)); setMode(D, P, 'leave'); break; }
      if (pl.hp <= 0 || P.dealt >= ESH.damageCap || P.engageT > ESH.engageMax) {
        say(ev, 'won', speaker(P, R));
        if (!P.robbed && pl.hp > 0) { P.robbed = true; ev.push({ type: 'rob' }); }
        setMode(D, P, 'leave'); break;
      }
      if (dMin > ESH.lostDist) { P.lostT += dt; if (P.lostT > ESH.lostT) { say(ev, 'lost', speaker(P, R)); setMode(D, P, 'leave'); P.lostT = 0; break; } }
      else P.lostT = 0;
      if (P.lineT <= 0) { P.lineT = rng2(R, ESH.attackLine); say(ev, 'attack', speaker(P, R)); }
      // the one who goes in: ready, nearest; the rest hold the ring
      let lunger = up.find(m => m.windup > 0 || m.recoverT > 0 || m.lunge) || null;
      if (!lunger && P.gapT <= 0 && winding(P) < ESH.maxWinding) {
        for (const m of up) if (m.strikeCd <= 0 && m.staggerT <= 0 && (!lunger || m.d < lunger.d)) lunger = m;
        if (lunger) lunger.lunge = true;
      }
      P.ringA += ESH.ringSpin * P.ringDir * dt;
      const ring = up.filter(m => m !== lunger), ang = ringAngles(ring, pl.x, pl.z, P.ringA);
      ring.forEach((m, k) => {
        const p = ringPoint(pl.x, pl.z, ang.get(m), ESH.ring + (k % 2) * 0.35);
        m.goal.x = p.x; m.goal.z = p.z; m.goal.face = pl;
        m.goal.speed = Math.hypot(p.x - m.x, p.z - m.z) > 4 ? ESH.speed.ringFar : ESH.speed.ring;
      });
      if (lunger) {
        const m = lunger;
        const k = m.d > 1.25 ? 1.25 / m.d : 1;
        m.goal.x = pl.x + (m.x - pl.x) * k; m.goal.z = pl.z + (m.z - pl.z) * k; m.goal.speed = ESH.speed.lunge; m.goal.face = pl;
        if (m.staggerT > 0) { m.windup = 0; m.lunge = false; m.strikeCd = Math.max(m.strikeCd, 0.8); }
        else if (m.windup > 0) {
          m.windup -= dt;
          if (m.windup <= 0) { m.windup = 0; m.lunge = false; m.recoverT = 0.35; m.strikeCd = rng2(R, ESH.stabCd); P.strikes++; ev.push({ type: 'strike', m }); }
        } else if (m.recoverT <= 0 && m.lunge && m.d < ESH.strikeStart && pl.hp > 0 && !pl.down) {
          m.windup = ESH.windup; P.gapT = rng2(R, ESH.packGap); ev.push({ type: 'windup', m });
        } else if (m.lunge && m.d > 8) { m.lunge = false; }        // got away from him: back to the ring
      }
      break;
    }
    case 'chase': {                                           // five stars: after you with the coppers (CHASE)
      P.chaseT += dt;
      if (dMin < CHASE.knivesR) P.closeT = (P.closeT || 0) + dt;
      if (downCount(P) >= ESH.scatterDown || !up.length) {   // two of them dropped: they bail, chase or no chase
        setMode(D, P, 'scatter'); P.threat = { x: pl.x, z: pl.z }; P.chaseCd = CHASE.cd;
        const m = speaker(P, R); if (m) say(ev, 'scatter', m);
        for (const l of P.lads) if (l.state === 'ok') { l.state = 'flee'; l.fleeT = 0; }
        break;
      }
      const carV = pl.driving ? Math.abs(pl.driving.v || 0) : 0;
      P.carT = carV > CHASE.carFast ? P.carT + dt : 0;
      // the heat's off: so are they - one by one, each after his own moment (CHASE.traits peel): slowing, a look back,
      // walking away; the pack is off the chase once the last of them has turned (AUDIT_2026-11-02 section 6.5)
      if ((s.wanted ?? CHASE.wanted) < CHASE.wanted) {
        if (!P.peeling) { P.peeling = true; const m = speaker(P, R); if (m) say(ev, 'chase_end', m); }
        let left = 0;
        for (const m of up) {
          if (m.peelAt === undefined) m.peelAt = P.chaseT + (m.tr ? m.tr.peel : 1);
          if (peeled(m) || m.peelAt <= P.chaseT) peelOff(m, R, dt); else left++;
        }
        if (!left) { endChase(D, P, R, ev, 'end', true); break; }
      } else if (P.peeling) { P.peeling = false; for (const m of up) { m.peelAt = undefined; m.peelT = -1; m.lookBack = 0; } }   // (five stars again before the last had turned: back into it)
      if (P.carT > CHASE.carT) { endChase(D, P, R, ev, 'lost'); break; }                         // you're in a car and gone
      const plV = Math.hypot(pl.vx || 0, pl.vz || 0), comingFar = P.hunting && !(P.closeT > 0);   // (a pack still on its way: further)
      // you got away: each lad gives up in his own time (CHASE.lostT x his give-up trait) and peels off; the pack has
      // lost you once the last of them has (P.lostT: the pack's clock, for the record)
      if (!P.peeling && (dMin > (comingFar ? CHASE.huntGiveUp : CHASE.giveUp) || (!comingFar && dMin > CHASE.outran && plV > 4.5))) {
        P.lostT += dt;
        let left = 0;
        for (const m of up) { m.lostT += dt; if (m.lostT > CHASE.lostT * (m.tr ? m.tr.giveUp : 1)) peelOff(m, R, dt); else if (!peeled(m)) left++; }
        if (!left) { endChase(D, P, R, ev, 'lost'); break; }
      } else if (!P.peeling) { P.lostT = 0; for (const m of up) { m.lostT = 0; if (peeled(m)) { m.peelT = -1; m.lookBack = 0; } } }
      if (pl.hp <= 0 || P.dealt >= CHASE.damageCap || (pl.hp <= CHASE.mercyHp && dMin < 3)) {   // had their fun / you're on your last legs
        if (!P.robbed && pl.hp > 0 && dMin < 4) { P.robbed = true; ev.push({ type: 'rob' }); }
        endChase(D, P, R, ev, 'won'); break;
      }
      // the knives: a while into it, or as soon as one of them gets hurt
      // (fists first: the first blow is a punch however long the running took - with each lad on his own pace and
      //  reaction a pack can be 5 s within 15 m before anyone lands one)
      if (!P.knives && ((P.closeT > CHASE.knivesAfter && P.strikes > 0) || P.hurt)) { P.knives = true; for (const m of up) m.knife = true; ev.push({ type: 'knives' }); }
      // the shouts, from one near enough to hear: the first ("Why you runnin' from the coppers, ya dog?!"), then every
      // couple of seconds; in your face it's the knife lines
      if (P.lineT <= 0) {
        P.lineT = rng2(R, CHASE.line);
        const near = up.filter(m => m.d < 45);
        if (near.length) { say(ev, !P.chaseLines ? 'chase_start' : dMin < CHASE.close ? 'chase_close' : 'chase', pk(R, near)); P.chaseLines = (P.chaseLines || 0) + 1; }
      }
      // the swing: whoever has caught you, one or two at a time, telegraphed
      for (const m of up) {
        if (m.staggerT > 0) { m.windup = 0; continue; }
        if (m.windup > 0) {
          m.windup -= dt;
          if (m.windup <= 0) { m.windup = 0; m.recoverT = 0.4; m.strikeCd = rng2(R, ESH.stabCd) * 0.75; P.strikes++; ev.push({ type: 'strike', m, blow: m.knife ? 'stab' : 'punch' }); }
        } else if (m.recoverT <= 0 && m.strikeCd <= 0 && m.d < CHASE.strike && P.gapT <= 0 && !(D.swingT > 0) && winding(P) < ESH.maxWinding && pl.hp > 0 && !pl.down && !pl.driving && !peeled(m) && !(m.reactT > 0)) {
          m.windup = CHASE.windup * (m.tr ? m.tr.wind : 1); P.gapT = rng2(R, ESH.packGap); D.swingT = rng2(R, CHASE.swingGap); ev.push({ type: 'windup', m, blow: m.knife ? 'stab' : 'punch' });   // (his own windup: +-25 %)
        }
      }
      chaseGoals(P, up, pl, R, dt);
      break;
    }
    case 'leave': {
      for (const m of up) {                                   // walk off, pleased with themselves
        const ax = m.x - pl.x, az = m.z - pl.z, l = Math.hypot(ax, az) || 1;
        m.goal.x = m.x + ax / l * 6; m.goal.z = m.z + az / l * 6; m.goal.speed = ESH.speed.leave; m.goal.face = null;
      }
      if (P.modeT > ESH.leaveT) { setMode(D, P, settle); P.cdT = ESH.packCd; }
      break;
    }
    case 'scatter': break;
  }
  // runners (a scattered pack, or a lad who got up and bolted): away from the police / you, fanned out
  let live = 0;
  for (const m of P.lads) {
    if (m.state === 'flee') {
      m.fleeT += dt;
      const t = P.threat || pl, ax = m.x - t.x, az = m.z - t.z, a = Math.atan2(ax, az) + ((m.i % 3) - 1) * 0.45;
      m.goal.x = m.x + Math.sin(a) * 8; m.goal.z = m.z + Math.cos(a) * 8; m.goal.speed = ESH.speed.flee; m.goal.face = null;
      // (gone only out of sight: s.unseen(m), the game's view test - a runner you can still see runs on)
      if ((m.fleeT > ESH.fleeT || m.d > ESH.fleeGone) && (!s.unseen || s.unseen(m))) { m.state = 'gone'; m.knife = false; }
    }
    if (m.state !== 'gone') live++;
    m.down = avail(P, m);
  }
  if (!live && P.mode !== 'gone') { setMode(D, P, 'gone'); P.respawnT = rr(R, 30, 60); }
  if (P.mode !== from) ev.push({ type: 'mode', from, to: P.mode });
  return ev;
}

/** a lad is back on his feet (his down time ran out, or the car ragdoll let go): keep going, or leg it */
export function getUp(D, P, m, R = Math.random, ev = null) {
  if (m.state !== 'down') return;
  m.downT = 0;
  const others = P.lads.filter(l => l !== m && l.state === 'down').length;
  if ((P.mode === 'attack' || P.mode === 'chase') && others < ESH.scatterDown - 1 && R() < ESH.rejoin) {
    m.state = 'ok'; m.hp = ESH.rejoinHp; m.knife = true; m.strikeCd = 1.5; m.staggerT = 0; m.windup = 0; m.lunge = false;
    if (ev) say(ev, 'rejoin', m);
  } else { m.state = 'flee'; m.fleeT = 0; m.knife = false; if (ev && R() < 0.5) say(ev, 'scatter', m); }
  m.down = avail(P, m);
}

/** the player's punch (or a Lime) lands on lad m: dmg hp. -> 'ko' | 'hit' | null. A pack you swing at goes for you
 *  (unless it's leaving or running). */
export function hitLad(D, P, m, dmg, R = Math.random) {
  if (m.state !== 'ok') return null;
  m.hp -= dmg; m.windup = 0; m.lunge = false; m.recoverT = 0;
  const ev = [];
  if (m.hp <= 0) { m.state = 'down'; m.downT = rng2(R, ESH.downT); m.down = 1; say(ev, 'down', m); }
  else {
    m.staggerT = 0.4; m.strikeCd = Math.max(m.strikeCd, 0.6); m.hitT = CHASE.hitHang;   // (hitT: he hangs back a moment in the chase's cluster)
    if (R() < 0.45) say(ev, 'hit', m);
    if (P.mode === 'chase') P.hurt = true;                      // (five stars: the knives come out now)
    if (P.mode === 'roam' || P.mode === 'taunt' || P.mode === 'hang') {   // you started it: straight to the knives if they may
      if (!D.engaged || D.engaged === P) {
        setMode(D, P, 'attack'); D.engaged = P; P.engageT = 0; P.lineT = 1.5;
        for (const l of standing(P)) l.knife = true;
        ev.push({ type: 'knives' });
      }
    }
  }
  return { kind: m.state === 'down' ? 'ko' : 'hit', events: ev };
}
/** a car took lad m out (the game ragdolls him; he gets up through getUp) */
export function carHitLad(D, P, m) {
  if (m.state !== 'ok' && m.state !== 'flee') return false;
  m.state = 'down'; m.hp = 0; m.windup = 0; m.lunge = false; m.downT = ESH.downT[1]; m.down = 1;
  return true;
}
/** a stab that lands: how much it hurts */
export const stabDamage = (R = Math.random) => Math.round(rng2(R, ESH.stabDmg));
/** the player respawned / was arrested: nobody's still at it */
export function calmAll(D, packs) {
  for (const P of packs) if (hostile(P)) { if (P.mode === 'chase') P.chaseCd = CHASE.cd; setMode(D, P, 'leave'); P.modeT = ESH.leaveT; }
  D.engaged = null; D.cdT = ESH.globalCd;
}

// ------------------------------------------------------------------ the five-star chase (CHASE)
/** five stars: pack P is after you too, from wherever it is (roaming, at its spot, mid-fight, walking off). hunting: a
 *  pack the game sent looking for you. -> true if it's on (not while it runs from the police, is gone, or gave up on
 *  you in the last CHASE.cd s) */
export function startChase(D, P, R = Math.random, hunting = false) {
  if (P.mode === 'chase') return true;
  if (P.mode === 'scatter' || P.mode === 'gone' || P.chaseCd > 0 || !standing(P).length) return false;
  const knives = standing(P).some(m => m.knife);               // (already out in a knife fight: they stay out)
  setMode(D, P, 'chase');                                       // (a chase isn't the one-pack knife fight: it lets that go)
  Object.assign(P, { chaseT: 0, closeT: 0, lostT: 0, carT: 0, dealt: 0, robbed: false, knives, hurt: false, hunting, lineT: 0, gapT: 0, chaseLines: 0, ringDir: R() < 0.5 ? -1 : 1, peeling: false });
  // each lad dealt his bearing (CHASE.bearings, shuffled: no two the same while there are enough), his delay before he
  // joins in, his puff, his own radius and slot up close
  const bears = CHASE.bearings.slice(); for (let i = bears.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [bears[i], bears[j]] = [bears[j], bears[i]]; }
  standing(P).forEach((m, k) => {
    const tr = m.tr || (m.tr = ladTraits(R));
    m.windup = 0; m.lunge = false; m.recoverT = 0; m.burstT = 0; m.burstCd = rr(R, 0, 1.5); m.strikeCd = rr(R, 0.2, 0.8); m.down = 1; m.tired = 0;
    m.puff = tr.puff0; m.reactT = tr.react; m.lostT = 0; m.peelT = -1; m.peelAt = undefined; m.hitT = 0; m.hesT = 0; m.lookBack = 0;
    m.bear = bears[k % bears.length]; m.ringR = tr.ringR; m.ringA = (m.bear === 180 ? Math.PI : m.bear * Math.PI / 180) + rr(R, -0.35, 0.35);
  });
  return true;
}
/** a chasing lad peels off: slowing, a look back over his shoulder, then walking away (the pack walks the footpaths
 *  once the last of them has) */
function peelOff(m, R, dt) {
  if (m.peelT < 0) m.peelT = 0; else m.peelT += dt;
  if (m.lookBack === 0) m.lookBack = rr(R, 0.8, 1.6);
  m.windup = 0; m.lunge = false;
}
export const peeled = m => m.peelT >= 0;
/** the chase is over for pack P. why: 'end' (below five stars), 'lost' (you got away, or drove off), 'won' (they've
 *  had their fun, or you're on your last legs). They walk off (then settle back down); ev gets the parting shout */
export function endChase(D, P, R = Math.random, ev = null, why = 'end', quiet = false) {
  if (P.mode !== 'chase') return false;
  if (ev && !quiet) { const m = speaker(P, R); if (m) say(ev, why === 'won' ? 'won' : why === 'end' ? 'chase_end' : 'lost', m); }
  setMode(D, P, 'leave'); P.chaseCd = CHASE.cd; P.lostT = 0; P.carT = 0; P.hunting = false; P.peeling = false; P.leaveFoot = true;   // (leaveFoot: the game walks them off along the footpaths)
  for (const m of P.lads) { m.peelT = -1; m.peelAt = undefined; m.lostT = 0; m.reactT = 0; }
  return true;
}
/**
 * Where each chasing lad runs this step (fills m.goal). Each lad keeps the bearing he was dealt when the chase started
 * (CHASE.bearings: 0 straight at where you'll be in a moment - he cuts the corner; +-20..50 degrees off your line, out
 * to one side, closing in as he gets near; 180 the one behind, at where you are), never re-dealt by distance each step,
 * so the pack comes at you from several sides and nobody jumps between slots. He joins after his own reaction
 * (CHASE.traits react), runs at his own pace (pace x sprint / burst / jog), and tires on his own puff. Inside
 * CHASE.close the pack is a loose cluster, not a ring: each lad his own radius (ringR) and slot angle with a little
 * sway, a check in his step as he arrives (hesitate), hanging back while tired or just hit; whoever is swinging steps
 * right in. A lad peeling off (peeled) slows, looks back and walks away. pl { x, z, vx, vz }. (The game steers round
 * buildings on the way: src/eshays.js steer.)
 */
export function chaseGoals(P, up, pl, R = Math.random, dt = 0) {
  const vx = pl.vx || 0, vz = pl.vz || 0, sp = Math.hypot(vx, vz);
  P.ringA += ESH.ringSpin * P.ringDir * dt;
  P.swayT = (P.swayT || 0) + dt;
  for (let k = 0; k < up.length; k++) {
    const m = up[k], tr = m.tr, pace = tr ? tr.pace : 1, g = m.goal;
    m.burstCd = (m.burstCd ?? 0) - dt; m.burstT = (m.burstT ?? 0) - dt; m.hitT = Math.max(0, (m.hitT || 0) - dt); m.hesT = (m.hesT || 0) - dt;
    if (m.lookBack > 0) m.lookBack -= dt;
    // peeling off: slowing to a walk, away from you (the game walks the pack off along the footpaths once the last has)
    if (peeled(m)) {
      const ax = m.x - pl.x, az = m.z - pl.z, l = Math.hypot(ax, az) || 1;
      g.x = m.x + ax / l * 6; g.z = m.z + az / l * 6; g.speed = ESH.speed.leave; g.face = m.lookBack > 0 ? pl : null;
      continue;
    }
    // not in it yet: he's clocked you, turning to face you (his reaction time)
    if (m.reactT > 0) { m.reactT -= dt; g.x = m.x; g.z = m.z; g.speed = 0; g.face = pl; continue; }
    if (m.burstT <= 0 && m.burstCd <= 0 && !(m.tired > 0) && m.d < CHASE.burstR && m.d > CHASE.strike) { m.burstT = CHASE.burstT; m.burstCd = CHASE.burstT + rng2(R, CHASE.burstCd); }
    // puff: a lad flat out runs out of it after his own puffT s and jogs a few seconds to get it back
    if (m.puff === undefined) m.puff = 1;
    if (m.tired > 0) { m.tired -= dt; if (m.tired <= 0) m.puff = 0.6; }
    else if (m.d > CHASE.close) { m.puff -= dt / (tr ? tr.puffT : CHASE.puffT); if (m.puff <= 0) { m.tired = CHASE.restT; m.burstT = 0; } }
    else m.puff = Math.min(1, m.puff + dt / CHASE.recoverT);
    const speed = (m.tired > 0 ? CHASE.jog : m.burstT > 0 ? CHASE.burst : CHASE.sprint) * pace;
    if (m.windup > 0 || m.recoverT > 0) {                       // swinging: right in your face
      const kk = m.d > 1.1 ? 1.1 / m.d : 1;
      g.x = pl.x + (m.x - pl.x) * kk; g.z = pl.z + (m.z - pl.z) * kk; g.speed = CHASE.burst; g.face = pl; continue;
    }
    if (m.d < CHASE.close) {                                    // caught up: the loose cluster round you
      if (!(m.wasClose > 0)) { if (R() < CHASE.hesitateP) m.hesT = rng2(R, CHASE.hesitate); }   // (arriving: a check in his step)
      m.wasClose = 1;
      const back = (m.tired > 0 || m.hitT > 0 ? CHASE.hangBack : 0);
      const a = m.ringA + P.ringA + (tr ? Math.sin(P.swayT * tr.swayRate + tr.swayPhase) : 0) * CHASE.sway, r = m.ringR + back;
      const p = ringPoint(pl.x + vx * 0.25, pl.z + vz * 0.25, a, r);
      g.x = p.x; g.z = p.z; g.speed = m.hesT > 0 ? 0 : speed; g.face = pl; continue;
    }
    m.wasClose = 0;
    const t = Math.min(CHASE.lead, m.d / speed), b = m.bear;
    let tx, tz;
    if (b === 180) { tx = pl.x + vx * t * 0.25; tz = pl.z + vz * t * 0.25; }   // the one behind: at where you are
    else {
      tx = pl.x + vx * t; tz = pl.z + vz * t;
      if (b) {
        // your line: the way you're going (or his to you when you stand still); perp = its left
        const ux = sp > 0.8 ? vx / sp : (pl.x - m.x) / (m.d || 1), uz = sp > 0.8 ? vz / sp : (pl.z - m.z) / (m.d || 1);
        const ab = Math.abs(b), off = (CHASE.flank[0] + (CHASE.flank[1] - CHASE.flank[0]) * clamp((ab - 20) / (CHASE.flankBear - 20), 0, 1)) * clamp((m.d - CHASE.close) / 14, 0, 1);
        const side = b < 0 ? 1 : -1;                            // (- = your left)
        tx += -uz * side * off; tz += ux * side * off;
      }
    }
    g.x = tx; g.z = tz; g.speed = speed; g.face = null;
  }
}
/** how many of these packs' lads are chasing you right now */
export const chasing = packs => packs.reduce((n, P) => n + (P.mode === 'chase' ? standing(P).length : 0), 0);
