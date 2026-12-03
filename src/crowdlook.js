// Brisbane crowd looks: who is on the street, and in what. Pure data + an rng (no three.js), so the missions and
// their headless tests can use it; src/clothes.js turns a look into the body shader's colours and patterns.
// Look fields: see src/clothes.js applyLook (the old people.js fields still work: shorts, dress, hivis, jersey...).

// ------------------------------------------------------------------ small helpers (rng-driven so missions stay seeded)
import { crowdPersona, FAM } from './characters2026.js';   // (the crowd's 30%: the international personas)
const pk = (R, a) => a[Math.floor(R() * a.length) % a.length];
const pw = (R, list) => { let s = 0; for (const e of list) s += e[1]; let x = R() * s; for (const e of list) { x -= e[1]; if (x < 0) return e[0]; } return list[list.length - 1][0]; };
const rr = (R, a, b) => a + R() * (b - a);
const ch = (R, p) => R() < p;

// ------------------------------------------------------------------ team kits (colours + pattern only)
// (parody names on the prints since 2026-10-09: the colours and patterns say which team, the words never name a real
//  club - STALLIONS for the Broncos, CHOOKS for the Lions ... - the same rule as the bin-chicken crest on the key art)
// pat: shader pattern id; c: body, c2: trim / panels, c3: accent; ink/ink2: name + number fill / outline.
export const TEAMS = {
  broncos:  { name: 'Brisbane Stallions', code: 'league', word: 'STALLIONS', num: '7', pat: 10, c: 0x6a1030, c2: 0xf2b21b, c3: 0xffffff, ink: 0xf2b21b, ink2: 0xffffff, sleeves: 'short', neck: 'v', tee: 'STALLIONS' },
  maroons:  { name: 'Queensland Origin', code: 'Origin', word: 'QUEENSLANDER', num: '13', front: 'QLD', pat: 11, c: 0x781d3c, c2: 0xf4c20d, c3: 0xffffff, ink: 0xf4c20d, ink2: 0x3a0c1c, sleeves: 'short', neck: 'v', tee: 'QLD' },
  lions:    { name: 'Brisbane Bin Chooks', code: 'footy guernsey', word: 'CHOOKS', num: '9', pat: 12, c: 0x8a1045, c2: 0x0b4f9c, c3: 0xf6c04e, ink: 0xf6c04e, ink2: 0x5a0a2e, sleeves: 'none', neck: 'crew', tee: 'CHOOKS' },
  reds:     { name: 'Queensland Fire Ants', code: 'rugby', word: 'FIREANTS', num: '10', pat: 13, c: 0xc8102e, c2: 0x0d1f3c, c3: 0xffffff, ink: 0xffffff, ink2: 0x0d1f3c, sleeves: 'short', neck: 'collar', tee: 'FIREANTS' },
  roar:     { name: 'Brisbane Cyclones', code: 'soccer', word: 'CYCLONES', num: '23', pat: 14, c: 0xf26b1d, c2: 0x151515, c3: 0xffffff, ink: 0x151515, ink2: 0xffffff, sleeves: 'short', neck: 'crew', tee: 'CYCLONES' },
  heat:     { name: 'Brisbane Swelter', code: 'cricket', word: 'SWELTER', num: '18', pat: 15, c: 0x10a5b4, c2: 0x0b5963, c3: 0xf7b52c, ink: 0xffffff, ink2: 0x0b5963, sleeves: 'short', neck: 'collar', tee: 'SWELTER' },
  dolphins: { name: 'Redcliffe Pelicans', code: 'league', word: 'PELICANS', num: '1', pat: 16, c: 0xd21a2d, c2: 0xffffff, c3: 0xf0b323, ink: 0xffffff, ink2: 0x8a0f1c, sleeves: 'short', neck: 'v', tee: 'PELICANS' },
};
export const TEAM_ODDS = [['broncos', 38], ['maroons', 24], ['lions', 12], ['reds', 7], ['roar', 7], ['heat', 6], ['dolphins', 6]];
// fan tees (worn any day, not just to the game): Broncos and Lions most of all (the Lions' recent premierships)
export const TEE_ODDS = [['broncos', 30], ['lions', 28], ['maroons', 16], ['dolphins', 8], ['reds', 6], ['roar', 6], ['heat', 6]];
function teamTee(R, L, odds = TEE_ODDS) {
  L.team = pw(R, odds); L.teamTee = true; L.neck = 'crew'; L.sleeves = 'short'; L.pat = null; L.dress = false; L.skirt = false;
}

// ------------------------------------------------------------------ Brisbane crowd
// People: skin tones, hair and eye colours by ancestry, weighted roughly like inner Brisbane (ABS 2021: about 30% of
// Brisbane residents born overseas; large English, Irish, Scottish, NZ / Māori, Chinese, Indian, Vietnamese, Korean,
// Filipino, Pacific Islander, Aboriginal and Torres Strait Islander and South Sudanese communities, and a big
// international student population in the CBD).
const GROUPS = [
  [{ skin: [0xf3d3be, 0xeec4a6, 0xe8b894, 0xe0ac86, 0xf5d5bd], hair: [[0x2a1d14, 2], [0x3b2616, 3], [0x5a3a22, 3], [0x7a5534, 2], [0xa77b4a, 2], [0xc9a468, 1.6], [0xdcc28d, 1], [0x8a3b1f, 0.7]], eyes: [0x4a6fa5, 0x5d7a4a, 0x6b4a2b, 0x3a2a1a, 0x7a8fa0] }, 47],
  [{ skin: [0xd9a57a, 0xcf9a70, 0xc68a62], hair: [[0x1d1510, 3], [0x2a1d14, 3], [0x3b2616, 2]], eyes: [0x3a2a1a, 0x4a3520, 0x5d6a3a] }, 8],
  [{ skin: [0xeac8a4, 0xe2bb94, 0xd8ad84, 0xcfa278], hair: [[0x141010, 5], [0x1d1510, 3], [0x3b2616, 0.8], [0x6b4a2b, 0.5], [0xb8906a, 0.2]], eyes: [0x2a1d14, 0x3a2a1a] }, 19],
  [{ skin: [0xb57e56, 0xa06a45, 0x8e5c3a], hair: [[0x141010, 5], [0x1d1510, 2]], eyes: [0x2a1d14] }, 9],
  [{ skin: [0x9a6440, 0x8a5634, 0x7a4a2e], hair: [[0x141010, 4], [0x2a1d14, 2]], eyes: [0x2a1d14] }, 6],
  [{ skin: [0x7a4a2e, 0x6b4128, 0x5e3a24], hair: [[0x1d1510, 3], [0x3b2616, 1], [0x6b4a2b, 0.4]], eyes: [0x2a1d14, 0x3a2a1a] }, 5],
  [{ skin: [0x4a2c1a, 0x3d2416, 0x563220], hair: [[0x100c0a, 5]], eyes: [0x1d1510] }, 4],
];
const GREYS = [0x8f8a84, 0xb3afa9, 0xd6d4d0, 0x6e6a66];
// palettes
const TEE = [0xffffff, 0x1a1a1a, 0x2b3a55, 0x8a939c, 0xc7ccd1, 0xe54b4b, 0x2fa3a3, 0xf2c14e, 0x6aaa4b, 0x9b59b6, 0xf4a6b8, 0x7fb8e0, 0xe07b39, 0x55603f, 0xefe6d2, 0x3a6ea5];
const SHIRT_M = [[0xffffff, 30], [0xdce8f5, 22], [0xb9d0ea, 12], [0xf0dde2, 5], [0xe6e6e6, 6], [0x2d3e5c, 4], [0xe9e2cf, 4], [0xd8e4d0, 3], [0x1a1a1a, 2]];
const BLOUSE = [0xffffff, 0xf2dfe4, 0xdce8f5, 0x1a1a1a, 0xe9e2cf, 0x9fc0e0, 0xc94c6b, 0x2e5e4a, 0xe0b44a, 0xb4a7d6, 0xef8a62];
const SUIT = [[0x1f2430, 25], [0x2b3445, 20], [0x3a3d42, 15], [0x1a1a1a, 12], [0xb9a585, 12], [0x7c6a55, 6], [0x5a6470, 8]];
const SKIRTC = [0x1a1a1a, 0x1f2430, 0x3a3d42, 0xb9a585, 0x7a1f3d, 0x2e5e4a, 0xe9e2cf];
const DRESS = [0xf6e7a1, 0xf4c6d0, 0xb7e0f0, 0xffffff, 0xe8a87c, 0x9cd3a0, 0xd7263d, 0x1f2430, 0x2e5e4a, 0xc94c6b, 0x4a6fa5, 0x1a1a1a];
const SHORTS = [0xb9a585, 0x8a7a5a, 0x55603f, 0x2b3445, 0x3a3a3a, 0x1a1a1a, 0x6b7a8a];
const DENIM = [0x3d5a80, 0x5b7ba6, 0x2a3b55, 0x7c93b5];
const BOARDIES = [0x1f4e79, 0x2fa3a3, 0xe07b39, 0x1a1a1a, 0x6aaa4b, 0xd64161, 0x3a6ea5, 0xf2c14e];
const PRINT2 = [0xffffff, 0xf2c14e, 0x87ceeb, 0xf4a6b8, 0x1a1a1a, 0x6aaa4b];
const THONGS = [0x1a1a1a, 0x1f4e79, 0xe63946, 0xf4a261, 0x2a9d8f, 0xffffff, 0xffd166, 0x3a86ff];
const CAPS = [0x1a1a1a, 0x1f2a44, 0xffffff, 0x7a1f3d, 0x8a939c, 0x55603f, 0xb9a585];
const BUCKETS = [0xe9e2cf, 0x1a1a1a, 0x55603f, 0x2b3445, 0xf2c14e, 0xb9a585, 0xffffff];
const SUNHATS = [0xe2d3ae, 0xd6c296, 0xcdb88a, 0x1a1a1a, 0xf4efe3];
const LANYARDS = [0x1b4f9c, 0x1a1a1a, 0x7a1f3d, 0x2e7d32, 0xd84315, 0x0097a7, 0x5e35b1];
const BAGS = [0x1a1a1a, 0x2b3445, 0x2a5caa, 0x55603f, 0x8a939c, 0xaa2a3a];
const RUNNERS = [0xf2f2f2, 0x1a1a1a, 0x8a939c, 0x3a86ff, 0xff006e, 0xfb5607, 0x2a9d8f];

function person(R, o = {}) {
  const g = pw(R, GROUPS);
  const female = o.female ?? ch(R, 0.5);
  const age = o.age || pw(R, [['young', 42], ['adult', 44], ['older', 14]]);
  const L = { skin: pk(R, g.skin), hair: pw(R, g.hair), iris: pk(R, g.eyes), female };
  L.skinGroup = GROUPS.findIndex(e => e[0] === g);   // (the MakeHuman people's face family, src/assets.js pickSkin)
  if (age === 'older' && ch(R, 0.75)) L.hair = pk(R, GREYS);
  L.hairStyle = female ? pw(R, [['long', 44], ['bun', 36], ['short', 20]]) : pw(R, [['short', 82], ['long', 7], ['bun', 5], ['messy', 6]]);
  if (L.hairStyle === 'messy') { L.hairStyle = 'short'; L.messy = true; }
  if (!female && ch(R, age === 'young' ? 0.2 : 0.32)) L.beard = true;
  L.height = female ? rr(R, 0.93, 1.03) : rr(R, 0.95, 1.07);
  L.build = pw(R, [['slim', 16], [null, 66], ['heavy', age === 'young' ? 10 : 20]]);
  L.age = Math.round(age === 'young' ? rr(R, 18, 30) : age === 'adult' ? rr(R, 31, 58) : rr(R, 60, 82));   // years (src/cityai.js)
  return L;
}
const sneakers = (R, L, cols = [0xf2f2f2, 0x1a1a1a, 0x8a939c, 0xefe6d2]) => { L.shoes = pk(R, cols); L.sneakers = L.shoes === 0x1a1a1a ? 0xf2f2f2 : 0xf7f7f7; };
function capOrHat(R, L, p = 0.3) {
  if (!ch(R, p)) return;
  L.hatType = pw(R, [['cap', 50], ['bucket', 25], ['wide', 25]]);
  L.hat = L.hatType === 'cap' ? pk(R, CAPS) : L.hatType === 'bucket' ? pk(R, BUCKETS) : pk(R, SUNHATS);
}

// --- archetypes
function office(R, L, day) {
  if (!L.female || ch(R, 0.2)) {
    L.shirt = pw(R, SHIRT_M); L.neck = 'collar'; L.placket = true;
    L.sleeves = pw(R, [['rolled', 50], ['short', 28], ['long', 22]]);
    const p = pw(R, [[null, 62], ['pinstripe', 18], ['gingham', 12], ['stripes', 8]]);
    if (p) { L.pat = p; L.shirt2 = pk(R, [0x3a6ea5, 0x7fa3cc, 0x9aa7b4, 0xc9707d, 0x5d7a4a]); if (p === 'stripes') L.pat = 'pinstripe'; }
    L.pants = pw(R, SUIT); L.shoes = pw(R, [[0x151515, 50], [0x3b2616, 35], [0x6b4a2b, 15]]);
    if (ch(R, 0.05) || (!day && ch(R, 0.05))) { L.jacket = pk(R, [0x1f2430, 0x2b2f36, 0x3a3d42]); L.pants = L.jacket; L.tie = pk(R, [0x7a1f3d, 0x1b4f9c, 0x1a1a1a, 0x2e5e4a]); L.sleeves = 'long'; }
  } else {
    const kind = pw(R, [['skirt', 36], ['trousers', 30], ['dress', 34]]);
    L.shirt = pk(R, BLOUSE); L.neck = pw(R, [['crew', 40], ['v', 30], ['collar', 30]]); if (L.neck === 'collar') L.placket = ch(R, 0.6);
    L.sleeves = pw(R, [['short', 45], ['none', 20], ['rolled', 20], ['long', 15]]);
    if (ch(R, 0.18)) { L.pat = pk(R, ['floral', 'pinstripe', 'stripes']); L.shirt2 = pk(R, [0x1a1a1a, 0xffffff, 0xc94c6b, 0x2e5e4a, 0x3a6ea5]); L.shirt3 = pk(R, [0x2e5e4a, 0xe0b44a]); }
    if (kind === 'skirt') { L.skirt = true; L.pants = pk(R, SKIRTC); L.skirtLen = ch(R, 0.15) ? 'mini' : 'knee'; }
    else if (kind === 'dress') { L.dress = true; L.shirt = pk(R, DRESS); L.neck = pw(R, [['crew', 50], ['v', 50]]); L.sleeves = pw(R, [['short', 45], ['none', 55]]); if (ch(R, 0.3)) { L.pat = 'floral'; L.shirt2 = pk(R, PRINT2); L.shirt3 = pk(R, [0x2e5e4a, 0x6aaa4b]); } }
    else L.pants = pk(R, [0x1a1a1a, 0x1f2430, 0xe9e2cf, 0x3a3d42, 0xb9a585, 0x7a1f3d]);
    L.shoes = pk(R, [0x1a1a1a, 0xc9a07a, 0x6b4a2b, 0x1a1a1a, 0x7a1f3d]);
    if (ch(R, 0.15)) sneakers(R, L, [0xf2f2f2]);               // commuting in white sneakers
  }
  if (ch(R, 0.55)) L.lanyard = pk(R, LANYARDS);
  if (day && ch(R, 0.2)) L.sunnies = true;
  if (ch(R, 0.14)) L.backpack = pk(R, [0x1a1a1a, 0x2b3445, 0x3a3d42]);
}
function casual(R, L, day, tourist = false) {
  if (L.female && ch(R, 0.28)) {                                       // sundress
    L.dress = true; L.shirt = pk(R, DRESS); L.neck = pw(R, [['singlet', 60], ['v', 25], ['crew', 15]]); L.sleeves = L.neck === 'singlet' ? 'none' : pw(R, [['none', 50], ['short', 50]]);
    if (ch(R, 0.45)) { L.pat = pk(R, ['floral', 'floral', 'stripes', 'gingham']); L.shirt2 = pk(R, PRINT2); L.shirt3 = pk(R, [0x2e5e4a, 0x6aaa4b, 0xe0b44a]); }
    L.skirtLen = ch(R, 0.4) ? 'mini' : 'knee';
  } else {
    const top = L.female ? pw(R, [['tee', 45], ['singlet', 30], ['blouse', 15], ['polo', 10]]) : pw(R, [['tee', 50], ['singlet', 14], ['polo', 16], ['shirt', 20]]);
    L.shirt = pk(R, TEE);
    if (top === 'tee') { L.neck = 'crew'; L.sleeves = 'short'; const p = pw(R, [[null, 60], ['stripes', 14], ['print', 16], ['raglan', 10]]); if (p) { L.pat = p; L.shirt2 = pk(R, TEE); L.shirt3 = pk(R, [0xe07b39, 0xf2c14e, 0xd64161]); } }
    if (top === 'tee' && ch(R, 0.2)) teamTee(R, L);                     // a team tee (Broncos, Lions, Maroons...)
    else if (top === 'singlet') { L.neck = 'singlet'; L.sleeves = 'none'; }
    else if (top === 'polo') { L.neck = 'collar'; L.sleeves = 'short'; L.placket = false; }
    else if (top === 'blouse') { L.shirt = pk(R, BLOUSE); L.neck = 'v'; L.sleeves = 'short'; }
    else { L.neck = 'collar'; L.placket = true; L.sleeves = pw(R, [['short', 70], ['rolled', 30]]); const p = pw(R, [['hawaiian', 30], ['plaid', 20], ['gingham', 15], [null, 35]]); if (p) { L.pat = p; L.shirt2 = pk(R, PRINT2); L.shirt3 = pk(R, [0x2e5e4a, 0x1a1a1a, 0xe0b44a]); } }
    const bot = L.female ? pw(R, [['denim', 34], ['shorts', 20], ['jeans', 22], ['skirt', 14], ['leggings', 10]]) : pw(R, [['shorts', 52], ['boardies', 12], ['jeans', 26], ['chinos', 10]]);
    if (bot === 'denim') { L.pants = pk(R, DENIM); L.cut = 'short'; L.lpat = 'denim'; }
    else if (bot === 'shorts') { L.pants = pk(R, SHORTS); L.cut = L.female ? 'mid' : 'knee'; }
    else if (bot === 'boardies') { L.pants = pk(R, BOARDIES); L.cut = 'knee'; L.lpat = pk(R, ['boardies', 'panel']); L.pants2 = pk(R, PRINT2); }
    else if (bot === 'jeans') { L.pants = pk(R, DENIM); L.lpat = 'denim'; }
    else if (bot === 'skirt') { L.skirt = true; L.pants = pk(R, [...SKIRTC, 0x3d5a80]); L.skirtLen = ch(R, 0.5) ? 'mini' : 'knee'; }
    else if (bot === 'leggings') { L.pants = pk(R, [0x1a1a1a, 0x2b2f36, 0x3b4a6b]); }
    else L.pants = pk(R, [0xb9a585, 0x2b3445, 0x55603f]);
  }
  if (ch(R, 0.3) && L.cut !== undefined && L.cut !== 'long') { L.thongs = true; L.thongCol = pk(R, THONGS); }
  else sneakers(R, L);
  if (day) { capOrHat(R, L, tourist ? 0.6 : 0.28); if (ch(R, tourist ? 0.6 : 0.35)) L.sunnies = true; }
  if (ch(R, tourist ? 0.45 : 0.15)) L.backpack = pk(R, BAGS);
}
function tradie(R, L, day) {
  L.hivis = true; L.shirt = ch(R, 0.55) ? 0xff6a13 : 0xdcef2a;
  if (ch(R, 0.55)) L.twoTone = 0x1f2a44;
  L.tape = ch(R, 0.6);
  L.neck = 'collar'; L.placket = ch(R, 0.5); L.sleeves = ch(R, 0.55) ? 'long' : 'short';
  L.pants = pk(R, [0x1f2a44, 0x1f2a44, 0x2b2b2b, 0x8a7a5a]);
  if (ch(R, 0.68)) { L.cut = 'knee'; L.socks = pk(R, [0x3a3a3a, 0x1a1a1a, 0xd8d8d8]); L.sockH = 0.25; }
  L.boots = true; L.shoes = pk(R, [0x8b5a2b, 0x5a3a22, 0x1a1a1a]);
  if (day) { if (ch(R, 0.3)) { L.hatType = 'wide'; L.hat = pk(R, [0x1f2a44, 0xe2d3ae]); } else if (ch(R, 0.35)) { L.hatType = 'cap'; L.hat = pk(R, CAPS); } if (ch(R, 0.45)) L.sunnies = true; }
  if (!L.female && ch(R, 0.25)) L.beard = true;
}
function student(R, L, day) {
  casual(R, L, day);
  if (ch(R, 0.75)) L.backpack = pk(R, BAGS);
}
function schoolKid(R, L) {
  L.height = rr(R, 0.84, 0.96); L.build = 'slim'; L.beard = false; L.age = Math.round(rr(R, 12, 17));
  if (L.hair && GREYS.includes(L.hair)) L.hair = 0x3b2616;
  const col = pk(R, [0x2f5fa5, 0x2e7d32, 0x8b1e3f, 0xc62828, 0x00897b, 0x283593]);
  if (L.female && ch(R, 0.8)) {
    L.dress = true; L.shirt = 0xffffff; L.pat = 'gingham'; L.shirt2 = col; L.neck = 'collar'; L.sleeves = 'short';
  } else {
    L.shirt = ch(R, 0.6) ? 0xffffff : pk(R, [0xcfe0f2, col]); L.neck = 'collar'; L.placket = L.shirt !== col; L.sleeves = 'short';
    L.pants = ch(R, 0.7) ? 0x6b6f75 : 0x1f2a44; L.cut = 'knee';
  }
  L.socks = pk(R, [0xffffff, 0xffffff, 0x6b6f75]); L.sockH = 0.24; L.shoes = 0x151515;
  if (ch(R, 0.7)) { L.hatType = ch(R, 0.75) ? 'broad' : 'bucket'; L.hat = col; }
  L.backpack = ch(R, 0.9) ? pk(R, [col, 0x1a1a1a, 0x1f2a44]) : null;
  if (L.hairStyle === 'bun' && ch(R, 0.5)) L.hairStyle = 'long';
}
function beach(R, L) {
  if (L.female) {
    const k = pw(R, [['bikini', 32], ['swimsuit', 22], ['sundress', 20], ['singlet', 26]]);
    if (k === 'bikini' || k === 'swimsuit') {
      L.shirt = pk(R, [0x1a1a1a, 0xe63946, 0x2a9d8f, 0xf4a6b8, 0x3a86ff, 0xffd166, 0xffffff, 0x6a4c93]);
      L.neck = k; L.sleeves = 'none'; L.pants = L.shirt; L.cut = 'briefs';
      if (ch(R, 0.3)) { L.pat = 'floral'; L.shirt2 = pk(R, PRINT2); L.shirt3 = 0x2e5e4a; }
    } else if (k === 'sundress') { casual(R, L, true, true); L.dress = true; L.neck = 'singlet'; L.sleeves = 'none'; L.shirt = pk(R, DRESS); }
    else { L.shirt = pk(R, TEE); L.neck = 'singlet'; L.sleeves = 'none'; L.pants = pk(R, DENIM); L.cut = 'short'; L.lpat = 'denim'; }
    if (ch(R, 0.45)) { L.hatType = 'wide'; L.hat = pk(R, SUNHATS); }
  } else {
    const k = pw(R, [['bare', 36], ['singlet', 24], ['tee', 24], ['rashie', 16]]);
    L.shirt = k === 'bare' ? L.skin : pk(R, TEE);
    if (k === 'bare') { L.sleeves = 'none'; L.neck = null; }
    else if (k === 'singlet') { L.neck = 'singlet'; L.sleeves = 'none'; }
    else if (k === 'tee') { L.neck = 'crew'; L.sleeves = 'short'; }
    else { L.neck = 'crew'; L.sleeves = 'long'; L.pat = 'raglan'; L.shirt2 = pk(R, [0x1a1a1a, 0x1f4e79, 0x2a9d8f]); L.sleeve = L.shirt2; }
    L.pants = pk(R, BOARDIES); L.cut = 'knee'; L.lpat = pk(R, ['boardies', 'panel', null]); L.pants2 = pk(R, PRINT2);
    capOrHat(R, L, 0.45);
  }
  L.thongs = ch(R, 0.75); if (L.thongs) L.thongCol = pk(R, THONGS); else sneakers(R, L);
  if (ch(R, 0.65)) L.sunnies = pk(R, [0x0d0f12, 0x0d0f12, 0x2a1a10, 0x10263a]);
  L.backpack = null;
}
function active(R, L, day) {
  L.shirt = pk(R, [0xf4a6b8, 0x7fdbd0, 0xffffff, 0x1a1a1a, 0xc3e87a, 0xa78bfa, 0xff6b6b, 0x3a86ff, 0xfb5607]);
  L.neck = L.female ? pw(R, [['singlet', 60], ['crew', 40]]) : pw(R, [['singlet', 45], ['crew', 55]]);
  L.sleeves = L.neck === 'singlet' ? 'none' : 'short';
  if (L.female && ch(R, 0.6)) { L.pants = pk(R, [0x1a1a1a, 0x2b2f36, 0x3b4a6b, 0x6b4a5a]); if (ch(R, 0.4)) { L.stripe = true; L.pants2 = L.shirt; } }
  else { L.pants = pk(R, [0x1a1a1a, 0x2b3445, 0x3a3a3a, 0x3b4a6b]); L.cut = 'short'; if (ch(R, 0.4)) { L.stripe = true; L.pants2 = 0xffffff; } }
  L.shoes = pk(R, RUNNERS); L.sneakers = 0xf7f7f7; L.socks = 0xffffff; L.sockH = 0.14;
  if (day && ch(R, 0.4)) { L.hatType = 'cap'; L.hat = pk(R, CAPS); }
  if (day && ch(R, 0.5)) L.sunnies = pk(R, [0x0d0f12, 0x10263a, 0x3a1030]);
  if (L.hairStyle === 'long') L.hairStyle = 'bun';
}
function fan(R, L, day) {
  casual(R, L, day);
  L.dress = false; L.skirt = false; L.pat = null; L.team = pw(R, TEAM_ODDS); L.neck = null; L.sleeves = null;
  if (ch(R, 0.45)) teamTee(R, L, TEAM_ODDS);                           // half the fans in the tee, not the jersey
  if (L.cut === undefined || L.cut === 'long') { L.pants = pk(R, [...SHORTS, ...DENIM]); L.cut = 'knee'; }
  if (day && ch(R, 0.3)) { L.hatType = 'cap'; L.hat = TEAMS[L.team].c; }
}
// delivery rider between orders: dark tee or polo, shorts or trackies, runners, a cap, the insulated bag on the back
// (src/clothes.js draws look.deliveryBag) and often the bike helmet in hand... on the head here (no prop for it)
const BAG_COLS = [0x151515, 0x151515, 0x1a1a1a, 0x151515, 0xb82626, 0xe5741d, 0x1f4a37];   // (mostly plain black, as in Brisbane: f0023)
function delivery(R, L, day) {
  L.shirt = pk(R, [0x1a1a1a, 0x1a1a1a, 0x2b3445, 0x3a3d42, 0x55603f]);
  L.neck = pw(R, [['crew', 60], ['collar', 40]]); L.sleeves = pw(R, [['short', 75], ['long', 25]]); L.placket = false;
  if (ch(R, 0.55)) { L.pants = pk(R, [0x1a1a1a, 0x2b3445, 0x3a3a3a]); L.cut = 'knee'; } else { L.pants = pk(R, [0x1a1a1a, 0x2b2f36]); L.stripe = ch(R, 0.4); L.pants2 = 0xffffff; }
  L.shoes = pk(R, RUNNERS); L.sneakers = 0xf7f7f7;
  L.deliveryBag = pk(R, BAG_COLS);
  if (ch(R, 0.45)) { L.hatType = 'cap'; L.hat = ch(R, 0.5) ? L.deliveryBag : pk(R, CAPS); }
  if (day && ch(R, 0.3)) L.sunnies = true;
}
// backpacker: young, thongs or runners, singlet or tee, a big pack, sunburnt by day two
function backpacker(R, L, day) {
  casual(R, L, day, true);
  L.dress = false; L.skirt = false;
  L.backpack = pk(R, [0x2a5caa, 0x3a6ea5, 0x55603f, 0xe07b39, 0xaa2a3a, 0x1f4e79, 0x2fa3a3]);
  if (day && ch(R, 0.5)) { L.hatType = pk(R, ['bucket', 'cap', 'cap']); L.hat = L.hatType === 'cap' ? pk(R, CAPS) : pk(R, BUCKETS); }
  if (day && ch(R, 0.55)) L.sunnies = true;
}
// gym junkie: activewear and the shaker bottle in hand (the rig's Bottle)
function gym(R, L, day) {
  active(R, L, day);
  L.bottle = true;
  if (!L.female) L.neck = pw(R, [['singlet', 70], ['crew', 30]]), L.sleeves = L.neck === 'singlet' ? 'none' : 'short';
  if (ch(R, 0.3)) L.backpack = pk(R, [0x1a1a1a, 0x2b3445]);
}
// council worker: the orange hi-vis with navy, long pants, boots and a wide brim (not a tradie's shorts and cap)
function council(R, L, day) {
  L.hivis = true; L.shirt = 0xff6a13; L.twoTone = 0x1f2a44; L.tape = true;
  L.neck = 'collar'; L.placket = true; L.sleeves = 'long';
  L.pants = 0x1f2a44; L.boots = true; L.shoes = pk(R, [0x1a1a1a, 0x5a3a22]);
  if (day) { L.hatType = 'wide'; L.hat = pk(R, [0x1f2a44, 0xe2d3ae]); if (ch(R, 0.5)) L.sunnies = true; }
  if (!L.female && ch(R, 0.3)) L.beard = true;
}
function older(R, L, day) {
  if (L.female) { office(R, L, day); L.lanyard = null; if (day && ch(R, 0.45)) { L.hatType = 'wide'; L.hat = pk(R, SUNHATS); } }
  else {
    L.shirt = pk(R, [0xffffff, 0xdce8f5, 0xe9e2cf, 0x9fc0e0, 0xd8e4d0, 0xf2dfe4]); L.neck = 'collar'; L.placket = true; L.sleeves = 'short';
    if (ch(R, 0.3)) { L.pat = pk(R, ['pinstripe', 'gingham', 'plaid']); L.shirt2 = pk(R, [0x3a6ea5, 0x9aa7b4, 0x5d7a4a]); L.shirt3 = 0xffffff; }
    L.pants = pk(R, [0xb9a585, 0x8a7a5a, 0x2b3445, 0x6b7a8a]);
    if (ch(R, 0.45)) { L.cut = 'knee'; if (ch(R, 0.4)) { L.socks = 0xffffff; L.sockH = 0.38; } }
    L.shoes = pk(R, [0x3b2616, 0x6b4a2b, 0x1a1a1a]);
    if (day && ch(R, 0.5)) { L.hatType = pk(R, ['wide', 'wide', 'cap']); L.hat = L.hatType === 'cap' ? pk(R, CAPS) : pk(R, SUNHATS); }
  }
  if (day && ch(R, 0.4)) L.sunnies = true;
}

/**
 * A Brisbane weekday crowd member. ctx = { hour (0-24 game time), southBank, beach (near Streets Beach), mall, arch? }.
 * Tags for src/cityai.js: look.archetype ('office' | 'tradie' | 'student' | 'tourist' | 'retiree' | 'local' | 'footy_fan' |
 * 'delivery' | 'backpacker' | 'gym' | 'council'), look.team (a footy fan's jersey), look.age
 * (years), look.female; look.kind is the finer archetype used here (casual, beach, school, active, fan...).
 * rng: () => [0, 1) (missions pass their seeded rng).
 */
export function crowdLook(ctx = {}, R = Math.random) {
  const hour = ctx.hour ?? 12.5;
  const day = hour > 6.5 && hour < 18.3;
  const work = hour > 7 && hour < 18.5;
  const school = hour > 14.9 && hour < 17.2;
  let arch = ctx.arch;                                         // (forced archetype: buskers, tests)
  if (arch) arch = String(arch);
  else if (ctx.beach && day) arch = pw(R, [['beach', 55], ['casual', 16], ['tourist', 14], ['active', 5], ['fan', 3], ['backpacker', 6], ['school', school ? 7 : 0]]);
  else if (ctx.southBank) arch = pw(R, [['office', work ? 12 : 3], ['casual', 26], ['tourist', 18], ['student', 9], ['active', 6], ['gym', 3], ['older', 7], ['tradie', 3], ['fan', 4], ['backpacker', 5], ['delivery', 1.5], ['council', work ? 1.5 : 0], ['beach', day ? 6 : 0], ['school', school ? 11 : 0]]);
  else {
    const meals = (hour > 11 && hour < 14) || (hour > 17.5 && hour < 21);
    arch = pw(R, [['office', work ? 40 : 12], ['casual', work ? 17 : 38], ['student', 10], ['tradie', work ? 8 : 1], ['tourist', ctx.mall ? 8 : 5], ['active', hour < 9 || hour > 17 ? 5 : 2], ['gym', hour < 9 || hour > 17 ? 3 : 1.2], ['older', 6], ['fan', 3.5], ['backpacker', 2], ['delivery', meals ? 3.5 : 1.5], ['council', work ? 2 : 0], ['school', school ? 13 : 0]]);
  }
  const young = arch === 'school' || arch === 'student' || arch === 'backpacker' || (arch === 'delivery' && ch(R, 0.65)) || (arch === 'gym' && ch(R, 0.6));
  const L = person(R, young ? { age: 'young' } : arch === 'older' ? { age: 'older' } : {});
  if (arch === 'backpacker' && L.age > 31) L.age = Math.round(rr(R, 19, 31));
  if ((arch === 'delivery' || arch === 'gym') && L.age > 50) L.age = Math.round(rr(R, 22, 45));
  if ((arch === 'office' || arch === 'tradie' || arch === 'council') && L.age > 64) L.age = Math.round(rr(R, 45, 64));
  if (arch === 'tradie' && ch(R, 0.88)) { L.female = false; L.hairStyle = pw(R, [['short', 85], ['messy', 15]]); if (L.hairStyle === 'messy') { L.hairStyle = 'short'; L.messy = true; } }
  if (arch === 'office') office(R, L, day);
  else if (arch === 'casual') casual(R, L, day);
  else if (arch === 'tourist') casual(R, L, day, true);
  else if (arch === 'student') student(R, L, day);
  else if (arch === 'tradie') tradie(R, L, day);
  else if (arch === 'school') schoolKid(R, L);
  else if (arch === 'beach') beach(R, L);
  else if (arch === 'active') active(R, L, day);
  else if (arch === 'fan') fan(R, L, day);
  else if (arch === 'delivery') delivery(R, L, day);
  else if (arch === 'backpacker') backpacker(R, L, day);
  else if (arch === 'gym') gym(R, L, day);
  else if (arch === 'council') council(R, L, day);
  else older(R, L, day);
  if (L.female) L.beard = false;
  if (!L.female && (L.dress || L.skirt)) { L.dress = false; L.skirt = false; L.pants = pk(R, SHORTS); L.cut = 'knee'; }
  if (!day) { L.sunnies = false; if (L.hatType && L.hatType !== 'cap') L.hat = null; }
  L.kind = arch;
  // identity tags for src/cityai.js (name / voice / personality follow the clothes)
  L.archetype = ARCHETYPE[arch] || (arch === 'beach' ? (ch(R, 0.45) ? 'tourist' : 'local') : 'local');
  if (ctx.mix) intl(L, arch, ctx, R);
  return L;
}
// The crowd's 30% (2026-10-18, src/characters2026.js crowdPersona): with ctx.mix (src/people.js crowdCtx: the street
// crowd), now and then this person is one of the international personas - their age band and skin family, their own
// accented voice (look.voiceId), name, background, and the persona as their identity (look.archetype -> the agent
// service's persona: T talks to them). The clothes stay the crowd generator's. look.intl marks them, look.crowdArch keeps
// what they'd otherwise be (an office worker, a student...).
function intl(L, arch, ctx, R) {
  const P = crowdPersona(arch, !!L.female, ctx, R);
  if (!P) return;
  const F = FAM[P.fam];
  L.age = Math.round(rr(R, P.age[0], P.age[1]));
  if (F) { L.skinGroup = F.skinGroup; L.skin = pk(R, F.skin); L.hair = pk(R, F.hair); L.iris = pk(R, F.iris); }
  L.crowdArch = L.archetype;
  L.archetype = P.persona; L.persona = P.persona; L.voiceId = P.voice; L.intl = true;
  L.name = pk(R, P.names);
  if (P.background) L.background = P.background;
}
const ARCHETYPE = { office: 'office', tradie: 'tradie', student: 'student', school: 'student', tourist: 'tourist', older: 'retiree', casual: 'local',
  active: 'local', fan: 'footy_fan', delivery: 'delivery', backpacker: 'backpacker', gym: 'gym', council: 'council' };

// the street crackheads' look (src/main.js Crackhead) - and the train's (src/rail/crackhead.js): shirtless, filthy and wired, every one of them (map fault f0022)
export function crackheadLook(R = Math.random) {
  const pk = a => a[Math.floor(R() * a.length)], rr = (a, b) => a + R() * (b - a);
  const skin = pk([0xe8b894, 0xd7a07a, 0xb07a55, 0x8a5a3b, 0xf0caa8]), trackies = R() < 0.55;
  return {
    skin, hair: pk([0x2a1d14, 0x5a4030, 0x8a6a40, 0x4a4a48]), thin: true, messy: true, beard: R() < 0.7,
    shirt: skin, neck: 'bare', sleeves: 'none', archetype: 'crackhead',
    grime: rr(0.75, 1), sores: rr(0.5, 1), tattoo: R() < 0.75 ? rr(0.6, 1) : 0, ribs: 1,
    eyeWhite: pk([0xd8b49c, 0xdcc0a4, 0xcfa48e]), iris: pk([0x24170e, 0x34342a]),
    pants: pk([0x3a3a3a, 0x1c2e5c, 0x55585c, 0x2b2f2a, 0x4a3b2a]), cut: trackies ? 'long' : 'knee', trackStripes: trackies && R() < 0.6, pants2: 0xcfcfcf,
    thongs: R() < 0.5, shoes: pk([0x2a2a2a, 0x4a4036]),
  };
}
