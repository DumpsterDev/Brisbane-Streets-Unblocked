// Car radio for Brisvegas Streets. Everything is WebAudio; no copyrighted music is bundled.
//
//   1  4DIY 88.1   Your Tunes      the player's own files in assets/radio/ (playlist.json, see tools/make_playlist.mjs)
//   2  4ROK 100.9  Bogan Rock      pub-rock "Waltzing Matilda" (public domain) + original songs, played live by a synth band
//   3  4BSH 94.3   Bush Band       Click Go the Shears / Botany Bay / The Wild Colonial Boy (traditional) + original dances
//   4  4ARV 91.7   Arvo Sunset     chilled South Bank originals
//   5  QPS Scanner                 crackly police band; game events via radio.scannerEvent(text)
//
// Optional, no code changes needed: extra original tracks per station in assets/radio/4rok|4bsh|4arv|qps/
// (listed in assets/radio/stations.json by tools/make_playlist.mjs), and spoken DJ idents / ads from
// assets/voices/<id>.mp3 (RADIO_VOICE_LINES below; skipped silently when the mp3 doesn't exist).
//
// The music is composed per play from a seed (arrangement, key, tempo, generated melodies), then scheduled a
// quarter-second ahead on the AudioContext clock from update(dt) - no timers, no audio work while switched off.
//
//   const radio = createRadio(sfx.ctx, sfx.bus.radio, { spatial: sfx });   // spatial: optional (src/audio.js Sfx)
//   radio.update(dt, player.driving?.type ?? null);   // starts OFF (the owner: "always quiet unless the player changes to
//                                                     // one of the songs"); once you switch it on it stays on for the session,
//                                                     // in every vehicle. Get out and it keeps playing from the car (muffled,
//                                                     // positional) until you walk off
//   radio.key(e.code, e.shiftKey);                    // 1-5 tune / switch on (same number again = next song), R on / next
//                                                     // station (after the last one: off), Shift+R power
//   radio.duck(3);                                    // someone is talking
//   radio.scannerEvent('All units, ...');             // police radio chatter on station 5
import { CONFIG } from './config.js';         // liveRadio: off in the public build (keys 1-5 = the game's own stations)
import { AudioLog } from './audiolog.js';   // the audio play log (F9): every song, break, DJ line, scanner call and stream
const LOOKAHEAD = 0.25, FADE = 0.5;

// dir: optional extra tracks live in assets/radio/<dir>/ (listed in assets/radio/stations.json by tools/make_playlist.mjs)
// dj:  id prefix of the spoken station idents in assets/voices/ (see RADIO_VOICE_LINES / tools/voices/lines_radio.json)
export const STATIONS = [
  { n: 1, call: '4DIY', freq: '88.1', name: 'Your Tunes', kind: 'files', dir: '', tag: 'Your Tunes — whatever you put in the glovebox' },
  { n: 2, call: '4ROK', freq: '100.9', name: 'Bogan Rock', kind: 'music', style: 'rock', dir: '4rok', dj: 'dj_4rok', tag: "4ROK 100.9 — Brisbane's home of Bogan Rock!" },
  { n: 3, call: '4BSH', freq: '94.3', name: 'Bush Band', kind: 'music', style: 'bush', dir: '4bsh', dj: 'dj_4bsh', tag: '4BSH 94.3 — bush band country, all arvo long' },
  { n: 4, call: '4ARV', freq: '91.7', name: 'Arvo Sunset', kind: 'music', style: 'chill', dir: '4arv', dj: 'dj_4arv', tag: '4ARV 91.7 — sunset sounds from South Bank' },
  { n: 5, call: 'QPS', freq: 'Scanner', name: 'Police band', kind: 'scanner', dir: 'qps', tag: 'QPS Scanner — police band' },
];
// Real Brisbane stations, streamed live (browser only). Stream URLs are looked up at start-up through the free
// Radio Browser API (radio-browser.info, no key), and `url` is the fallback if the API is down. HLS (.m3u8) is
// not supported, so only direct MP3/AAC streams are used. All of these send CORS headers, so they go through the
// same car-speaker EQ and ducking as everything else.
export const LIVE_STATIONS = [
  { n: 1, call: 'NOVA', freq: '106.9', name: 'Nova', kind: 'live', uuid: 'fea07be9-a48d-4a92-a42b-dcaf413b1c54', url: 'http://playerservices.streamtheworld.com/api/livestream-redirect/NOVA_1069.mp3', tag: 'Nova 106.9 Brisbane — LIVE' },
  { n: 2, call: 'KIIS', freq: '97.3', name: 'KIIS', kind: 'live', uuid: 'ab780309-bfd8-4280-8e49-37b4e172e73e', url: 'http://playerservices.streamtheworld.com/api/livestream-redirect/ARN_973FM.mp3', tag: 'KIIS 97.3 Brisbane — LIVE' },
  { n: 3, call: 'JJJ', freq: '107.7', name: 'triple j', kind: 'live', url: 'http://abc.streamguys1.com/live/triplejqld/icecast.audio', tag: 'triple j Queensland — LIVE' },
  { n: 4, call: '4BC', freq: '882', name: 'Talk & footy', kind: 'live', uuid: '35f863a6-4cf4-400b-8944-0f33d32ff974', url: 'http://playerservices.streamtheworld.com/api/livestream-redirect/4BC.mp3', tag: '4BC 882 Brisbane — LIVE' },
  { n: 5, call: '4ZZZ', freq: '102.1', name: 'Community', kind: 'live', uuid: 'ffa0c0ef-c45d-42a4-9c66-01cc41c4ecb8', url: 'https://iheart.4zzz.org.au/4zzz', tag: '4ZZZ 102.1 Brisbane — LIVE' },
];
const RADIO_BROWSER = ['https://de1.api.radio-browser.info', 'https://fi1.api.radio-browser.info', 'https://at1.api.radio-browser.info'];
// 'rok', '4ROK', '2', 'scanner' ... -> station index (0-based), or -1
export function stationIndex(key) {
  const k = String(key).trim().toLowerCase();
  return STATIONS.findIndex(s => k === String(s.n) || k === s.call.toLowerCase() || k === s.dir || (s.dir && k === s.dir.replace(/^4/, '')) || (s.kind === 'scanner' && (k === 'scanner' || k === 'police')));
}
export const HINT = 'Drop your own MP3s (e.g. Down Under) into assets/radio/ and run node tools/make_playlist.mjs';
const FALLBACK_NAMES = ['down_under.mp3', 'Down Under.mp3', 'down-under.mp3', 'DownUnder.mp3', 'down_under.m4a', 'down_under.ogg', 'track1.mp3', 'track2.mp3', 'track3.mp3'];
const AUDIO_RE = /\.(mp3|ogg|oga|opus|m4a|aac|wav|flac|webm)$/i;

// ------------------------------------------------------------------ helpers
export function rng32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const ri = (r, a, b) => a + Math.floor(r() * (b - a + 1));
const rp = (r, a) => a[Math.floor(r() * a.length)];
const shuffle = (r, a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mod12 = n => ((n % 12) + 12) % 12;
export const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
const normText = s => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
export function prettyName(file) {
  const base = String(file).split('/').pop().replace(AUDIO_RE, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base.replace(/\b[a-z]/g, c => c.toUpperCase());
}

// ------------------------------------------------------------------ theory
const ROMAN = { I: 0, II: 2, III: 4, IV: 5, V: 7, VI: 9, VII: 11 };
const chordCache = new Map();
// Roman numeral chord relative to the key: 'I', 'vi', 'bVII', 'V7', 'ii9', 'Imaj7', 'Vsus4', ...
export function parseChord(sym) {
  let c = chordCache.get(sym); if (c) return c;
  const m = /^(b|#)?(VII|VI|V|IV|III|II|I|vii|vi|v|iv|iii|ii|i)(.*)$/.exec(sym);
  if (!m) throw new Error('bad chord ' + sym);
  const minor = m[2] === m[2].toLowerCase();
  const root = mod12(ROMAN[m[2].toUpperCase()] + (m[1] === 'b' ? -1 : m[1] === '#' ? 1 : 0));
  const T = minor ? { '': [0, 3, 7], 7: [0, 3, 7, 10], 9: [0, 3, 7, 10, 14], 6: [0, 3, 7, 9], add9: [0, 3, 7, 14] }
    : { '': [0, 4, 7], 7: [0, 4, 7, 10], 9: [0, 4, 7, 10, 14], 6: [0, 4, 7, 9], add9: [0, 4, 7, 14], maj7: [0, 4, 7, 11], maj9: [0, 4, 7, 11, 14], sus4: [0, 5, 7], sus2: [0, 2, 7] };
  const iv = T[m[3]]; if (!iv) throw new Error('bad chord suffix ' + sym);
  c = { sym, root, minor, iv };
  chordCache.set(sym, c);
  return c;
}
// Guitar-ish open voicing of a chord in [lo, hi] (MIDI), key offset tr.
export function voicing(c, tr, lo = 50, hi = 74, n = 5) {
  const base = lo + mod12(tr + c.root - lo), iv = c.iv, out = [base];
  const stack = [iv[2] ?? 7, 12, 12 + iv[1]];
  if (iv[3] !== undefined) stack.push(iv[3] < 12 ? 12 + iv[3] : iv[3]);
  if (iv[4] !== undefined) stack.push(iv[4]);
  stack.push(19, 24, 12 + 12 + iv[1]);
  for (const s of stack) { const m = base + s; if (m <= hi && out.length < n && !out.includes(m)) out.push(m); }
  return out.sort((a, b) => a - b);
}

// ------------------------------------------------------------------ public-domain tunes
// Melodies: "semitones-from-tonic:duration-in-grid-steps", 'r' = rest, '~' = tie into the next note, '|' = bar.
// Chords: one roman numeral per beat, '.' = same as before.
export const TUNES = {
  matilda: {
    title: 'Waltzing Matilda', credit: 'music Christina Macpherson (1895), arr. Marie Cowan (1903) — public domain',
    beats: 4, sub: 4, native: 5,
    mel: `4:3 4:1 4:2 4:2 2:4 2:4 | 0:4 4:2 0:2 -3:2 -1:2 0:4 | -5:4 0:3 4:1 7:4 7:2 7:2 | 7:2 7:2 7:4 7:2 r:2 0:2 2:2 |
          4:4 4:2 4:2 2:4 2:4 | 0:2 2:2 4:2 0:2 -3:2 -1:2 0:4 | -5:4 0:3 4:1 7:4 5:2 4:2 | 2:4 2:2 2:2 0:4 r:4 |
          7:4 7:3 7:1 7:4 4:4 | 12:4 12:3 11:1 9:4 7:4 | 7:4 7:3 7:1 9:4 7:3 7:1 | 7:4 5:2 4:2 2:2 r:2 0:2 2:2 |
          4:4 4:2 4:2 2:4 2:4 | 0:2 2:2 4:2 0:2 -3:2 -1:2 0:4 | -5:4 0:3 4:1 7:4 5:2 4:2 | 2:4 2:2 2:2 0:4 r:4 |`,
    chords: `I . V . | I . IV I | I . . . | V . . . | I . V . | I . IV I | I . . IV | V . I . |
             I . . . | IV . . I | I . vi . | V7 . . . | I . V . | I . IV I | I . . IV | V . I . |`,
  },
  shears: {
    title: 'Click Go the Shears', credit: 'traditional Australian (air: "Strike the Bell", after H. C. Work, 1865) — public domain',
    beats: 2, sub: 3, native: 0,
    mel: `4:3 4:2 2:1 | 0:3 7:3 | 12:3 12:2 11:1 | 9:6 | 7:3 7:2 9:1 | 7:3 5:2 4:1 | 4:3 2:2 4:1 | 2:6 |
          4:2 5:1 4:2 2:1 | 0:3 4:2 7:1 | 12:3 12:2 11:1 | 9:5 12:1 | 14:2 12:1 11:2 9:1 | 7:2 5:1 4:2 2:1 | 0:2 12:1 12:2 12:1 | 12:6 |
          14:3 14:2 12:1 | 11:3 7:3 | 12:3 16:3 | 12:6 | 9:3 9:2 11:1 | 12:3 11:2 9:1 | 7:3 12:2 4:1 | 2:5 2:1 |
          4:2 5:1 4:2 2:1 | 0:3 4:2 7:1 | 12:2 12:1 12:2 11:1 | 9:5 12:1 | 14:2 12:1 11:2 9:1 | 7:2 5:1 4:2 2:1 | 0:3 12:2 12:1 | 12:6 |`,
    chords: `I . | I . | I . | IV . | I . | V7 . | I V | V . | I . | I . | I . | IV . | V7 . | V7 . | I . | I . |
             V . | V . | I . | I . | IV . | IV . | I . | V . | I . | I . | I . | IV . | V7 . | V7 . | I . | I . |`,
  },
  botany: {
    title: 'Botany Bay', credit: 'traditional (1880s music-hall song) — public domain',
    beats: 3, sub: 4, native: 2, pickup: '0:2 2:2',
    mel: `4:4 7:4 7:4 | 2:4 5:4 5:4 | 5:2 2:2 0:8~ | 0:4 r:4 7:2 7:2 | 4:4 7:4 12:4 | 5:4 9:4 12:4 | 7:12~ | 7:4 r:4 7:2 7:2 |
          12:4 11:4 12:4 | 14:4 12:4 9:4 | 7:2 5:2 0:8~ | 0:4 0:4 2:4 | 4:4 7:4 7:4 | 2:4 5:4 4:4 | 0:12~ | 0:4 r:4 0:2 2:2 |
          4:4 7:4 7:4 | 2:4 5:4 5:4 | 4:2 2:2 0:8~ | 0:4 r:4 7:2 7:2 | 4:4 7:4 12:4 | 5:4 9:4 12:4 | 7:12~ | 7:4 r:4 7:2 7:2 |
          12:4 11:4 12:4 | 14:4 12:4 9:4 | 7:2 4:2 0:8~ | 0:4 r:4 0:2 2:2 | 4:4 7:4 7:4 | 2:4 5:4 4:4 | 0:12~ | 0:4 r:4 0:2 2:2 |`,
    chords: `I . . | V7 . . | V7 I . | I . . | I . . | IV . . | V . . | V7 . . | I . . | IV . . | V7 I . | I . . | I . . | V7 . . | I . . | I . . |
             I . . | V7 . . | V7 I . | I . . | I . . | IV . . | V . . | V7 . . | I . . | IV . . | V7 I . | I . . | I . . | V7 . . | I . . | I . . |`,
  },
  colonial: {
    title: 'The Wild Colonial Boy', credit: 'traditional Irish-Australian ballad — public domain',
    beats: 3, sub: 4, native: 2, pickup: '7:4',
    mel: `0:8 4:4 | 7:8 7:4 | 9:8 5:4 | 2:8 0:4 | -1:4 -5:8 | 4:8 2:4 | 0:12~ | 0:8 7:4 |
          7:8 12:4 | 12:8 7:4 | 11:8 9:4 | 2:8 2:2 4:2 | 5:8 7:4 | 11:8 9:4 | 7:12~ | 7:8 7:4 |
          7:8 12:4 | 12:8 7:4 | 11:8 9:4 | 2:8 4:4 | 5:8 7:4 | 11:8 9:4 | 7:12~ | 7:8 7:4 |
          0:8 4:4 | 7:8 7:4 | 9:8 5:4 | 2:8 0:4 | -1:4 -5:8 | 4:8 2:4 | 0:12~ | 0:8 7:4 |`,
    chords: `I . . | I . . | IV . . | ii . . | V7 . . | V7 . . | I . . | I . . | I . . | I . . | ii . . | ii . . | V7 . . | V7 . . | I . . | V7 . . |
             I . . | I . . | ii . . | ii . . | V7 . . | V7 . . | I . . | V7 . . | I . . | I . . | IV . . | ii . . | V7 . . | V7 . . | I . . | I . . |`,
  },
};

// Parse a melody string into bars of {s, n, d}; ties are merged into the note that starts them.
export function parseBars(str, spb, name = '') {
  const bars = []; let cur = [], pos = 0, tie = null;
  for (const tok of str.split(/\s+/)) {
    if (!tok) continue;
    if (tok === '|') {
      if (pos !== spb) throw new Error(`${name} bar ${bars.length + 1}: ${pos} steps, expected ${spb}`);
      bars.push(cur); cur = []; pos = 0; continue;
    }
    const m = /^(r|-?\d+):(\d+)(~?)$/.exec(tok);
    if (!m) throw new Error(`${name}: bad token ${tok}`);
    const n = m[1] === 'r' ? null : +m[1], d = +m[2];
    let ev;
    if (tie && tie.n === n) { tie.d += d; ev = tie; } else { ev = { s: pos, n, d }; if (n !== null) cur.push(ev); }
    tie = m[3] ? ev : null;
    pos += d;
  }
  if (pos) { if (pos !== spb) throw new Error(`${name} last bar: ${pos} steps`); bars.push(cur); }
  return bars;
}
function parsePartial(str) { const ev = []; let pos = 0; for (const tok of str.split(/\s+/)) { if (!tok) continue; const [a, b] = tok.split(':'); if (a !== 'r') ev.push({ s: pos, n: +a, d: +b }); pos += +b; } return { ev, len: pos }; }
export function parseChordBars(str, beats, name = '') {
  const bars = []; let prev = null;
  for (const seg of str.split('|')) {
    const toks = seg.trim().split(/\s+/).filter(Boolean); if (!toks.length) continue;
    if (toks.length !== beats) throw new Error(`${name} chord bar ${bars.length + 1}: ${toks.length} beats, expected ${beats}`);
    bars.push(toks.map(t => (prev = t === '.' ? prev : parseChord(t))));
  }
  return bars;
}
const tuneCache = new Map();
export function tuneData(id) {
  let T = tuneCache.get(id); if (T) return T;
  const src = TUNES[id], spb = src.beats * src.sub;
  const mel = parseBars(src.mel, spb, id), ch = parseChordBars(src.chords, src.beats, id);
  if (mel.length !== ch.length) throw new Error(`${id}: ${mel.length} melody bars vs ${ch.length} chord bars`);
  T = { ...src, id, spb, bars: mel.map((m, i) => ({ mel: m, ch: ch[i] })), pickup: src.pickup ? parsePartial(src.pickup) : null };
  tuneCache.set(id, T);
  return T;
}

// ------------------------------------------------------------------ melody generator (original tunes)
const SCALE = [0, 2, 4, 5, 7, 9, 11], PENTA = [0, 2, 4, 7, 9];
const RHYTHMS = {
  rock: [[4, 4, 4, 4], [2, 2, 4, 4, 4], [4, 2, 2, 4, 4], [6, 2, 4, 4], [4, 4, 8], [2, 2, 2, 2, 4, 4], [3, 1, 4, 4, 4], [-4, 4, 4, 4], [4, 4, 2, 2, 4]],
  rockCad: [[4, 4, 8], [8, 8], [4, 12], [2, 2, 4, 8], [-4, 4, 8]],
  solo: [[2, 2, 2, 2, 2, 2, 4], [1, 1, 1, 1, 2, 2, 4, 4], [4, 2, 2, 4, 4], [3, 3, 2, 2, 2, 4], [2, 2, 4, 2, 2, 4], [1, 1, 2, 1, 1, 2, 4, 4]],
  chill: [[8, 8], [12, 4], [4, 8, 4], [-4, 4, 8], [6, 6, 4], [4, 4, 8], [-8, 8], [-2, 2, 4, 8]],
  chillCad: [[16], [8, 8], [-4, 12]],
  b44: [[2, 2, 2, 2, 2, 2, 2, 2], [4, 2, 2, 4, 4], [2, 2, 4, 2, 2, 4], [4, 4, 4, 4], [3, 1, 2, 2, 4, 4]],
  b44Cad: [[4, 4, 8], [2, 2, 4, 8], [8, 8]],
  b34: [[4, 4, 4], [8, 4], [4, 2, 2, 4], [2, 2, 2, 2, 4], [6, 2, 4]],
  b34Cad: [[12], [8, 4], [4, 8]],
  b68: [[3, 3], [2, 1, 2, 1], [3, 2, 1], [1, 1, 1, 3], [2, 1, 3]],
  b68Cad: [[6], [3, 3], [2, 1, 3]],
};
function chordAt(bar, s, sub) { return bar[Math.min(bar.length - 1, Math.floor(s / sub))]; }
// 8-bar periods: bar 0 motif, bar 1 = sequence of bar 0 on the new chord, bar 2 contrast, bar 3 half cadence,
// bars 4-6 repeat 0-2, bar 7 full cadence on the tonic. Solos: fresh pentatonic lick every bar.
export function genMelody(r, chordBars, meter, o) {
  const { sub, spb } = meter, lo = o.lo, hi = o.hi;
  const pool = o.solo ? PENTA : SCALE;
  const tones = []; for (let n = lo; n <= hi; n++) if (pool.includes(mod12(n))) tones.push(n);
  const nearestPc = (target, pcs) => { let best = null, bd = 99; for (const n of tones) if (pcs.includes(mod12(n))) { const d = Math.abs(n - target) + r() * 0.8; if (d < bd) { bd = d; best = n; } } return best ?? clamp(target, lo, hi); };
  const stepFrom = (n, k) => { let i = tones.indexOf(n); if (i < 0) i = tones.findIndex(t => t >= n); if (i < 0) i = tones.length - 1; return tones[clamp(i + k, 0, tones.length - 1)]; };
  const motifs = [rp(r, o.rhythms), rp(r, o.rhythms)];
  let prev = nearestPc((lo + hi) / 2, [0, 4, 7]), dir = r() < 0.5 ? 1 : -1;
  const out = [];
  for (let b = 0; b < chordBars.length; b++) {
    const pos = b % 8, bar = chordBars[b];
    if (!o.solo && pos >= 4 && pos <= 6 && out[b - 4]) { out.push(out[b - 4].map(e => ({ ...e }))); prev = out[b].at(-1)?.n ?? prev; continue; }
    const cad = !o.solo && (pos === 3 || pos === 7);
    const rhythm = o.solo ? rp(r, o.rhythms) : cad ? rp(r, o.cadence) : pos === 2 ? motifs[1] : motifs[0];
    const ev = []; let s = 0;
    const seqOf = !o.solo && pos === 1 ? out[b - 1] : null;
    let shift = 0;
    if (seqOf?.length) { const first = seqOf[0].n; const tgt = nearestPc(first + 2 * dir, chordAt(bar, 0, sub).iv.map(i => mod12(chordAt(bar, 0, sub).root + i))); shift = tgt - first; }
    for (let k = 0; k < rhythm.length; k++) {
      const d = rhythm[k];
      if (d < 0) { s += -d; continue; }
      const c = chordAt(bar, s, sub), pcs = c.iv.map(i => mod12(c.root + i));
      const strong = s % (meter.beats === 2 ? sub : sub * 2) === 0;
      const last = k === rhythm.length - 1;
      let n;
      if (seqOf && seqOf[ev.length]) n = stepFrom(clamp(seqOf[ev.length].n + shift, lo, hi), 0);
      else if (cad && last) n = nearestPc(prev, pos === 7 ? [0] : [2, 7, 11]);
      else if (strong) n = nearestPc(prev + dir * (o.solo ? 3 : 2), pcs);
      else { if (r() < 0.3) dir = -dir; n = stepFrom(prev, dir * (r() < (o.solo ? 0.5 : 0.75) ? 1 : 2)); }
      if (n >= hi - 1) dir = -1; else if (n <= lo + 1) dir = 1;
      const e = { s, n, d };
      if (o.solo && d >= 4 && r() < 0.35) e.bend = true;
      ev.push(e); prev = n; s += d;
    }
    out.push(ev);
  }
  return out;
}

// ------------------------------------------------------------------ songs
const NAMES = {
  rock: {
    a: ['The Esky', 'The Stubby', 'The Servo', 'The Galah', 'The Thong', 'The Cane Toad', 'The Two-Up', 'The Brekkie', 'Big Kev &', 'Shazza &'],
    b: ['Kings', 'Bandits', 'Rattlers', 'Larrikins', 'Drongos', 'Hoons', 'Dingoes', 'Crows', 'the Utes', 'the Stubbies'],
    t1: ['Sunburnt', 'Southside', 'Six-Pack', 'Flat Tyre', 'Blue Heeler', 'Bruce Hwy', 'Midnight Pie', 'Wet Season', 'Ute Tray', 'Humidity'],
    t2: ['Boogie', 'Blues', 'Highway', 'Heartbreak', 'Stomp', 'Anthem', 'Shuffle', 'Rumble', 'Romance', 'Ride'],
  },
  bush: {
    a: ['The Lagerphone', 'Billabong', 'The Tea-Chest', 'Wattle & Gum', 'The Shearers\'', 'Swagman\'s', 'The Woolshed', 'Dusty Track'],
    b: ['Bush Band', 'Larrikins', 'String Band', 'Rousabouts', 'Dance Band', 'Ramblers'],
    t1: ['Cooee', 'Stringybark', 'Boundary Rider\'s', 'Woolshed', 'Billy Tea', 'Dry Creek', 'Drover\'s', 'Kurrajong'],
    t2: ['Polka', 'Reel', 'Waltz', 'Jig', 'Two-Step', 'Schottische', 'Hop'],
  },
  chill: {
    a: ['Lorikeet', 'Jacaranda', 'Riverwalk', 'Streets Beach', 'Kangaroo Point', 'Mangrove', 'Ferry Terminal', 'Frangipani'],
    b: ['Drift', 'Hours', 'Sessions', 'Glow', 'Collective', 'Tide', 'Haze'],
    t1: ['Humid', 'Golden', 'Slow', 'Late', 'Lazy', 'Violet', 'Warm'],
    t2: ['Arvo', 'Dusk', 'Hour', 'Crossing', 'Afterglow', 'Evening', 'Current'],
  },
};
const TUNE_BANDS = { rock: ['The Swagman Rockers', 'The Billabong Bogans', 'Coolibah Tree', 'The Jumbucks'], bush: ['The Lagerphone Larrikins', 'Billabong Bush Band', 'The Tea-Chest Rousabouts', 'The Woolshed Ramblers'] };
function bandName(r, style) { const N = NAMES[style]; return `${rp(r, N.a)} ${rp(r, N.b)}`; }
function songTitle(r, style) { const N = NAMES[style]; return `${rp(r, N.t1)} ${rp(r, N.t2)}`; }
const PROGS = {
  rock: {
    verse: [['I', 'I', 'IV', 'I'], ['I', 'bVII', 'IV', 'I'], ['I', 'V', 'vi', 'IV'], ['vi', 'IV', 'I', 'V'], ['I', 'IV', 'I', 'V'], ['I', 'I', 'bVII', 'IV']],
    chorus: [['IV', 'I', 'V', 'vi'], ['I', 'IV', 'V', 'IV'], ['IV', 'V', 'I', 'I'], ['I', 'V', 'IV', 'IV'], ['vi', 'IV', 'I', 'V'], ['IV', 'IV', 'I', 'V']],
    bridge: [['vi', 'IV', 'vi', 'V'], ['ii', 'V', 'IV', 'V'], ['IV', 'V', 'vi', 'V']],
  },
  bush: { a: [['I', 'IV', 'I', 'V'], ['I', 'I', 'V', 'I'], ['I', 'IV', 'V', 'I'], ['I', 'V', 'I', 'V7']], b: [['IV', 'I', 'V7', 'I'], ['V', 'I', 'IV', 'V7'], ['IV', 'IV', 'I', 'V7'], ['ii', 'V7', 'I', 'I']] },
  chill: { a: [['Imaj9', 'vi9', 'ii9', 'Vsus4'], ['IVmaj7', 'iii7', 'ii7', 'Imaj7'], ['Imaj7', 'IVmaj7', 'Imaj7', 'IVmaj7'], ['ii9', 'V9', 'Imaj9', 'vi9']], b: [['vi9', 'IVmaj7', 'Imaj9', 'Vsus4'], ['IVmaj9', 'Imaj7', 'IVmaj9', 'V6'], ['iii7', 'vi9', 'ii9', 'V9']] },
};
const barOf = (sym, beats) => { const c = parseChord(sym); return Array(beats).fill(c); };
const melBaseFor = pc => 67 + mod12(pc - 7);   // tonic of the lead line: G4..F#5

function finishSong(S) {
  S.spb = S.beats * S.sub;
  S.stepDur = 60 / S.bpm / S.sub;
  S.barDur = S.stepDur * S.spb;
  S.melBase = melBaseFor(S.key);
  for (let i = 0; i < S.bars.length; i++) S.bars[i].next = S.bars[i + 1]?.ch || null;
  S.seconds = S.bars.length * S.barDur;
  return S;
}
function bar(ch, mel, o = {}) { return { ch, mel: mel || [], lead: o.lead ?? null, sec: o.sec || 'verse', tr: o.tr || 0, crash: !!o.crash, fill: !!o.fill, end: o.end || 0 }; }
// Final bar of a song: drop a trailing pickup (notes in the second half running up to the barline).
export function lastBarTrim(mel, spb) {
  const k = mel.map(e => ({ ...e }));
  let end = spb;
  while (k.length) { const l = k.at(-1); if (l.s < spb / 2 || l.s + l.d !== end) break; end = l.s; k.pop(); }
  return k;
}

function arrangeRockTune(r, id) {
  const T = tuneData(id), key = rp(r, [2, 4, 7, 9]);
  const S = { style: 'rock', title: T.title + ' (trad.)', artist: rp(r, TUNE_BANDS.rock), credit: T.credit, bpm: ri(r, 128, 138), beats: 4, sub: 4, key, swing: 0, bars: [] };
  const B = S.bars, n = T.bars.length;
  for (let i = 0; i < 4; i++) B.push(bar(T.bars[n - 4 + i].ch, null, { sec: 'intro', crash: i === 0, fill: i === 3 }));
  const pass = (lv, lc, tr = 0, from = 0) => { for (let i = from; i < n; i++) B.push(bar(T.bars[i].ch, T.bars[i].mel, { sec: i < n / 2 ? 'verse' : 'chorus', lead: i < n / 2 ? lv : lc, tr, crash: i === from || i === n / 2, fill: i === n / 2 - 1 || i === n - 1 })); };
  pass('whistle', 'whistle');
  pass('gtr', 'both');
  const solo = genMelody(r, T.bars.slice(0, 8).map(b => b.ch), S, { lo: -5, hi: 17, rhythms: RHYTHMS.solo, solo: true });
  for (let i = 0; i < 8; i++) B.push(bar(T.bars[i].ch, solo[i], { sec: 'solo', lead: 'gtr', crash: i === 0, fill: i === 7 }));
  for (let i = 0; i < 4; i++) B.push(bar(T.bars[n / 2 + i].ch, null, { sec: 'break', fill: i === 3 }));
  pass('whistle', 'both', 2);        // truck-driver key change, up a whole step
  pass(null, 'both', 2, n / 2);       // and one more chorus
  B.at(-1).mel = lastBarTrim(B.at(-1).mel, 16); B.at(-1).fill = false;
  B.push(bar(barOf('I', 4), null, { sec: 'outro', tr: 2, end: 1 }), bar(barOf('I', 4), null, { sec: 'outro', tr: 2, end: 2 }));
  return finishSong(S);
}
function arrangeBushTune(r, id) {
  const T = tuneData(id);
  const bpm = id === 'shears' ? ri(r, 100, 112) : id === 'botany' ? ri(r, 150, 166) : ri(r, 138, 154);
  const S = { style: 'bush', title: T.title + ' (trad.)', artist: rp(r, TUNE_BANDS.bush), credit: T.credit, bpm, beats: T.beats, sub: T.sub, key: rp(r, [2, 7, 9]), swing: 0, bars: [], roll: ri(r, 0, 3) };
  const B = S.bars, n = T.bars.length, spb = T.spb;
  const passDur = n * spb * 60 / bpm / T.sub, passes = clamp(Math.ceil(130 / passDur), 3, 4);
  // intro: the banjo plays the last line; the tune's final bar already carries the pickup into bar 1
  for (let i = 0; i < 4; i++) B.push(bar(T.bars[n - 4 + i].ch, T.bars[n - 4 + i].mel, { sec: 'intro', lead: 'banjo' }));
  const leads = [...shuffle(r, ['fiddle', 'whistle', 'banjo']).slice(0, passes - 1), 'both'];
  for (let p = 0; p < passes; p++) for (let i = 0; i < n; i++) {
    const last = p === passes - 1 && i === n - 1;
    B.push(bar(T.bars[i].ch, last ? lastBarTrim(T.bars[i].mel, spb) : T.bars[i].mel, { sec: i < n / 2 ? 'a' : 'b', lead: leads[p], crash: i === 0 }));
  }
  B.push(bar(barOf('I', T.beats), null, { sec: 'outro', end: 2 }));
  return finishSong(S);
}
function composeOriginal(r, style) {
  const P = PROGS[style];
  let S;
  if (style === 'rock') {
    S = { style, bpm: ri(r, 126, 142), beats: 4, sub: 4, key: rp(r, [4, 9, 2, 7, 0]), swing: 0, bars: [] };
    const V = rp(r, P.verse), Cc = rp(r, P.chorus), Br = rp(r, P.bridge);
    const x2 = p => [...p, ...p].map(s => barOf(s, 4));
    const vb = x2(V), cb = x2(Cc);
    const meter = { sub: 4, spb: 16, beats: 4 };
    const mv = genMelody(r, vb, meter, { lo: -3, hi: 12, rhythms: RHYTHMS.rock, cadence: RHYTHMS.rockCad });
    const mc = genMelody(r, cb, meter, { lo: 0, hi: 14, rhythms: RHYTHMS.rock, cadence: RHYTHMS.rockCad });
    const B = S.bars;
    const sec = (chs, mel, name, lead, tr = 0) => chs.forEach((c, i) => B.push(bar(c, mel?.[i], { sec: name, lead, tr, crash: i === 0, fill: i === chs.length - 1 })));
    sec(vb.slice(0, 4), null, 'intro', null);
    sec(vb, mv, 'verse', 'gtr'); sec(cb, mc, 'chorus', 'whistle');
    sec(vb, mv, 'verse', 'gtr'); sec(cb, mc, 'chorus', 'whistle');
    sec(vb, genMelody(r, vb, meter, { lo: -3, hi: 17, rhythms: RHYTHMS.solo, solo: true }), 'solo', 'gtr');
    if (r() < 0.6) sec(Br.map(s => barOf(s, 4)), null, 'break', null);
    sec(cb, mc, 'chorus', 'both'); sec(cb, mc, 'chorus', 'both');
    while (B.length * 16 * 60 / S.bpm / 4 < 122) sec(cb, mc, 'chorus', 'both');
    B.at(-1).fill = false;
    B.push(bar(barOf('I', 4), null, { sec: 'outro', end: 1 }), bar(barOf('I', 4), null, { sec: 'outro', end: 2 }));
    S.title = songTitle(r, style); S.artist = bandName(r, style); S.credit = 'original — composed live by the 4ROK synth band';
  } else if (style === 'bush') {
    const [beats, sub] = rp(r, [[4, 4], [3, 4], [2, 3]]);
    const bpm = beats === 4 ? ri(r, 112, 126) : beats === 3 ? ri(r, 148, 168) : ri(r, 100, 114);
    S = { style, bpm, beats, sub, key: rp(r, [2, 7, 9]), swing: 0, bars: [], roll: ri(r, 0, 3) };
    const meter = { sub, spb: beats * sub, beats };
    const A = [...rp(r, P.a), ...rp(r, P.a)].map(s => barOf(s, beats)), Bb = [...rp(r, P.b), ...rp(r, P.a)].map(s => barOf(s, beats));
    const rh = beats === 4 ? [RHYTHMS.b44, RHYTHMS.b44Cad] : beats === 3 ? [RHYTHMS.b34, RHYTHMS.b34Cad] : [RHYTHMS.b68, RHYTHMS.b68Cad];
    const ma = genMelody(r, A, meter, { lo: -3, hi: 12, rhythms: rh[0], cadence: rh[1] });
    const mb = genMelody(r, Bb, meter, { lo: 0, hi: 14, rhythms: rh[0], cadence: rh[1] });
    const B = S.bars;
    A.slice(4).forEach((c, i) => B.push(bar(c, ma[4 + i], { sec: 'intro', lead: 'banjo' })));
    const roundDur = 32 * beats * 60 / bpm, rounds = clamp(Math.round(140 / roundDur), 2, 5);
    const leads = shuffle(r, ['fiddle', 'whistle', 'banjo', 'fiddle']);
    for (let k = 0; k < rounds; k++) {
      const lead = k === rounds - 1 ? 'both' : leads[k % leads.length];
      for (const [chs, mel, name] of [[A, ma, 'a'], [A, ma, 'a'], [Bb, mb, 'b'], [Bb, mb, 'b']]) chs.forEach((c, i) => B.push(bar(c, mel[i], { sec: name, lead, crash: i === 0 })));
    }
    B.push(bar(barOf('I', beats), null, { sec: 'outro', end: 2 }));
    S.title = songTitle(r, style); S.artist = bandName(r, style); S.credit = 'original — 4BSH house band';
  } else {
    S = { style: 'chill', bpm: ri(r, 78, 90), beats: 4, sub: 4, key: rp(r, [5, 3, 10, 1, 8]), swing: 0.12, bars: [] };
    const meter = { sub: 4, spb: 16, beats: 4 };
    const A = [...rp(r, P.a), ...rp(r, P.a)].map(s => barOf(s, 4)), Bc = [...rp(r, P.b), ...rp(r, P.b)].map(s => barOf(s, 4));
    const mb = genMelody(r, Bc, meter, { lo: -5, hi: 9, rhythms: RHYTHMS.chill, cadence: RHYTHMS.chillCad });
    const B = S.bars;
    const sec = (chs, mel, name, lead, n = chs.length) => { for (let i = 0; i < n; i++) B.push(bar(chs[i % chs.length], mel?.[i % chs.length], { sec: name, lead })); };
    sec(A, null, 'intro', null, 4); sec(A, null, 'A', null); sec(Bc, mb, 'B', 'flute'); sec(A, null, 'A', null);
    sec(Bc, null, 'break', null, 4); sec(Bc, mb, 'B', 'flute'); sec(A, null, 'A', null); sec(A, null, 'outro', null, 3);
    B.push(bar(barOf('Imaj9', 4), null, { sec: 'outro', end: 2 }));
    S.title = songTitle(r, 'chill'); S.artist = bandName(r, 'chill'); S.credit = 'original — 4ARV sunset session';
  }
  return finishSong(S);
}
// style: 'rock' | 'bush' | 'chill'; tune: a TUNES id (rock: 'matilda'; bush: 'shears' | 'botany' | 'colonial') or null for an original.
export function makeSong(style, seed, tune = null) {
  const r = rng32(seed);
  const S = tune ? (style === 'rock' ? arrangeRockTune(r, tune) : arrangeBushTune(r, tune)) : composeOriginal(r, style);
  S.seed = seed >>> 0; S.tune = tune;
  return S;
}

// ------------------------------------------------------------------ per-bar band parts
const STRUMS = {
  intro: [[0, 'd', 1, 8], [8, 'd', 1, 6], [14, 'u', 0.7, 2]],
  verse: [[0, 'd', 1, 3], [3, 'u', 0.55, 1], [6, 'd', 0.8, 2], [8, 'd', 1, 3], [11, 'u', 0.55, 1], [12, 'd', 0.8, 2], [14, 'u', 0.65, 2]],
  chorus: [[0, 'd', 1, 2], [2, 'd', 0.7, 2], [4, 'd', 0.9, 2], [6, 'u', 0.7, 2], [8, 'd', 1, 2], [10, 'd', 0.7, 2], [12, 'd', 0.9, 2], [14, 'u', 0.7, 2]],
  break: [[0, 'd', 0.6, 16]],
};
STRUMS.solo = STRUMS.chorus;
const ROLLS = [[0, 2, 1, 3, 0, 2, 1, 3], [0, 1, 2, 3, 2, 1], [3, 2, 1, 0, 1, 2], [0, 3, 1, 3, 2, 3]];
const ARPS = [[0, 1, 2, 3, 4, 3, 2, 1], [0, 2, 4, 2, 1, 3, 4, 3], [4, 3, 2, 1, 0, 1, 2, 3]];
const bassFor = (tr, c) => 40 + mod12(tr + c.root - 4);          // E2..D#3: audible on car speakers

function leadEvents(ev, S, B) {
  if (!B.lead || !B.mel?.length) return;
  const base = S.melBase + (B.tr || 0), L = B.lead;
  for (const n of B.mel) {
    const m = base + n.n;
    if (L === 'both') {
      ev.push({ s: n.s, k: S.style === 'bush' ? 'fiddle' : 'gtr', m: m - 12, d: n.d, v: 0.7 });
      ev.push({ s: n.s, k: 'whistle', m, d: n.d, v: 0.7 });
    } else if (L === 'gtr') ev.push({ s: n.s, k: 'gtr', m: m - 12, d: n.d, v: 0.85, x: n.bend ? 'bend' : '' });
    else if (L === 'fiddle') ev.push({ s: n.s, k: 'fiddle', m: m - 12, d: n.d, v: 0.85 });
    else if (L === 'banjo') ev.push({ s: n.s, k: 'banjo', m: m - 12, d: n.d, v: 1 });
    else if (L === 'flute') ev.push({ s: n.s, k: 'whistle', m, d: n.d, v: 0.6, x: 'soft' });
    else ev.push({ s: n.s, k: 'whistle', m, d: n.d, v: 0.85 });
  }
}
function rockBar(S, B, r) {
  const ev = [], add = (s, k, o) => ev.push({ s, k, ...o }), tr = S.key + (B.tr || 0);
  const ch = s => chordAt(B.ch, s, 4), bassM = c => bassFor(tr, c), vo = c => voicing(c, tr, 50, 74, 5);
  if (B.end === 2) { const c = ch(0); add(0, 'kick', { v: 1 }); add(0, 'crash', { v: 1 }); add(0, 'strum', { ms: vo(c), d: 16, v: 1, x: 'ring' }); add(0, 'bass', { m: bassM(c), d: 14, v: 1 }); return ev; }
  if (B.end === 1) {
    for (const s of [0, 6, 12]) { const c = ch(s); add(s, 'kick', { v: 1 }); add(s, 'crash', { v: 0.8 }); add(s, 'strum', { ms: vo(c), d: 3, v: 1, x: 'd' }); add(s, 'bass', { m: bassM(c), d: 3, v: 1 }); }
    add(14, 'snare', { v: 0.85 }); add(15, 'snare', { v: 1 });
    return ev;
  }
  const hard = B.sec === 'chorus' || B.sec === 'solo', brk = B.sec === 'break';
  if (B.crash) add(0, 'crash', { v: 0.85 });
  const fillFrom = B.fill ? (r() < 0.5 ? 12 : 8) : 99;
  for (let s = 0; s < 16; s += brk ? 4 : 2) if (s < fillFrom) add(s, 'hat', { v: (s % 4 === 0 ? 0.75 : 0.5) * (hard ? 1 : 0.85), x: hard && s === 14 && r() < 0.35 ? 'open' : '' });
  for (const s of brk ? [0, 8] : hard ? [0, 6, 8, 10] : r() < 0.5 ? [0, 8, 10] : [0, 8]) if (s < fillFrom) add(s, 'kick', { v: s % 8 === 0 ? 1 : 0.75 });
  if (!brk) for (const s of [4, 12]) if (s < fillFrom) add(s, 'snare', { v: 0.95 });
  if (fillFrom === 12) [57, 53, 48, 45].forEach((m, i) => add(12 + i, 'tom', { m, v: 0.8 + i * 0.05 }));
  else if (fillFrom === 8) for (let s = 8; s < 16; s++) add(s, 'snare', { v: 0.4 + (s - 8) * 0.08 });
  for (let s = 0; s < 16; s += 2) {
    if (brk && s % 4) continue;
    const c = ch(s); let m = bassM(c);
    const nc = B.next?.[0];
    if (s === 14 && nc && nc.root !== c.root && r() < 0.6) m = bassM(nc) - 1;      // chromatic walk-in
    else if (s === 6 && r() < 0.25) m += 12;
    add(s, 'bass', { m, d: hard ? 1.7 : 1.5, v: s % 4 === 0 ? 0.95 : 0.78 });
  }
  for (const [s, dir, v, d] of STRUMS[B.sec] || STRUMS.verse) add(s, 'strum', { ms: vo(ch(s)), d, v: v * (brk ? 0.6 : 1), x: dir });
  leadEvents(ev, S, B);
  return ev;
}
function bushBar(S, B, r) {
  const ev = [], add = (s, k, o) => ev.push({ s, k, ...o }), tr = S.key + (B.tr || 0);
  const { sub, beats, spb } = S, ch = s => chordAt(B.ch, s, sub);
  const bassM = c => bassFor(tr, c), fifth = c => bassM(c) + (bassM(c) + 7 > 52 ? -5 : 7);
  const sq = c => voicing(c, tr, 55, 72, 3);
  if (B.end === 2) {
    const c = ch(0);
    add(0, 'bass', { m: bassM(c), d: spb * 0.8, v: 1 }); add(0, 'kick', { v: 0.7 }); add(0, 'lager', { v: 1, x: 'thump' });
    add(0, 'squeeze', { ms: voicing(c, tr, 55, 72, 4), d: spb * 0.9, v: 0.9 });
    voicing(c, tr, 60, 81, 4).forEach((m, i) => add(i * 0.25, 'banjo', { m, d: spb, v: 0.7 }));
    return ev;
  }
  for (let b = 0; b < beats; b++) {
    const s = b * sub, c = ch(s);
    if (beats === 3) {
      if (b === 0) { add(s, 'bass', { m: bassM(c), d: sub * 1.6, v: 0.9 }); add(s, 'kick', { v: 0.55 }); add(s, 'lager', { v: 0.9, x: 'thump' }); }
      else { add(s, 'squeeze', { ms: sq(c), d: 2.4, v: 0.7 }); add(s, 'lager', { v: 0.55 }); }
    } else if (beats === 2) {
      add(s, 'bass', { m: b ? fifth(c) : bassM(c), d: 2, v: 0.9 }); add(s, 'kick', { v: b ? 0.4 : 0.55 }); add(s, 'lager', { v: 0.85, x: 'thump' });
      add(s + 2, 'squeeze', { ms: sq(c), d: 1, v: 0.6 }); add(s + 2, 'lager', { v: 0.45 });
    } else {
      if (b % 2 === 0) { add(s, 'bass', { m: b ? fifth(c) : bassM(c), d: sub * 0.9, v: 0.9 }); add(s, 'kick', { v: 0.5 }); }
      else { add(s, 'squeeze', { ms: sq(c), d: 2, v: 0.65 }); add(s, 'lager', { v: 0.8 }); }
      add(s + 2, 'lager', { v: 0.3 });
    }
  }
  const nc = B.next?.[0], lc = ch(spb - 1);                       // walk up into a chord change
  if (beats !== 2 && nc && nc.root !== lc.root && r() < 0.7) add(spb - sub, 'bass', { m: bassM(nc) + (r() < 0.5 ? -1 : 2), d: sub * 0.8, v: 0.6 });
  if (B.lead !== 'banjo') {
    const unit = sub === 3 ? 1 : 2, roll = ROLLS[S.roll || 0];
    for (let s = 0, k = 0; s < spb; s += unit, k++) { const t = voicing(ch(s), tr, 60, 81, 4); add(s, 'banjo', { m: t[roll[k % roll.length] % t.length], d: unit * 1.5, v: s % sub === 0 ? 0.5 : 0.36 }); }
  }
  leadEvents(ev, S, B);
  return ev;
}
function chillBar(S, B, r) {
  const ev = [], add = (s, k, o) => ev.push({ s, k, ...o }), tr = S.key + (B.tr || 0);
  const ch = s => chordAt(B.ch, s, 4);
  const amb = B.sec === 'intro' || B.sec === 'break' || B.sec === 'outro';
  const segs = ch(0) === ch(8) ? [[0, 16]] : [[0, 8], [8, 8]];
  for (const [s, d] of segs) add(s, 'pad', { ms: voicing(ch(s), tr, 53, 72, 4), d: B.end ? 24 : d, v: amb ? 0.9 : 0.7 });
  if (B.end === 2) { voicing(ch(0), tr, 62, 84, 5).forEach((m, i) => add(i, 'keys', { m, d: 16, v: 0.5 })); return ev; }
  if (B.sec !== 'intro') {
    add(0, 'sub', { m: bassFor(tr, ch(0)), d: 6, v: 0.9 }); add(10, 'sub', { m: bassFor(tr, ch(10)), d: 5, v: 0.7 });
    if (r() < 0.3) add(7, 'sub', { m: bassFor(tr, ch(7)) + 7, d: 2, v: 0.5 });
  }
  if (!amb) {
    add(0, 'kick', { v: 0.65 }); add(r() < 0.5 ? 10 : 11, 'kick', { v: 0.45 }); add(8, 'rim', { v: 0.55 });
    if (r() < 0.3) add(8, 'clap', { v: 0.35 });
    if (r() < 0.25) add(14, 'rim', { v: 0.3 });
    for (let s = 0; s < 16; s += 2) add(s, 'shaker', { v: s % 4 ? 0.35 : 0.5 });
    const order = rp(r, ARPS);
    for (let s = 0, k = 0; s < 16; s += 2, k++) { if (r() < 0.3) continue; const t = voicing(ch(s), tr, 62, 84, 5); add(s, 'keys', { m: t[order[k % order.length] % t.length], d: 3, v: 0.45 + r() * 0.15 }); }
  }
  leadEvents(ev, S, B);
  return ev;
}
export const BAR_FN = { rock: rockBar, bush: bushBar, chill: chillBar };
export function barEvents(S, i) { return BAR_FN[S.style](S, S.bars[i], rng32((S.seed + i * 7919) >>> 0)); }

// ------------------------------------------------------------------ instruments
function makeNoise(C) { const n = C.sampleRate, b = C.createBuffer(1, n, C.sampleRate), d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1; return b; }
function makeCurve(k) { const n = 1024, c = new Float32Array(n), t = Math.tanh(k); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(k * x) / t; } return c; }
export const INSTRUMENTS = ['kick', 'snare', 'hat', 'crash', 'tom', 'lager', 'shaker', 'rim', 'clap', 'bass', 'sub', 'strum', 'squeeze', 'banjo', 'pad', 'keys', 'whistle', 'fiddle', 'gtr'];
export function makeKit(C, out, res) {
  const E = 0.0005;
  const env = (t, a, peak, dec) => { const g = C.createGain(), p = g.gain; p.setValueAtTime(0, t); p.linearRampToValueAtTime(peak, t + a); p.exponentialRampToValueAtTime(E, t + a + dec); return g; };
  const hold = (t, a, peak, len, rel) => { const g = C.createGain(), p = g.gain, h = t + Math.max(a, len); p.setValueAtTime(0, t); p.linearRampToValueAtTime(peak, t + a); p.setValueAtTime(peak, h); p.exponentialRampToValueAtTime(E, h + rel); return g; };
  const osc = (type, f, t, end) => { const o = C.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); o.start(t); o.stop(end); return o; };
  const filt = (type, f, q = 0.7) => { const b = C.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
  const noise = (t, dur) => { const s = C.createBufferSource(); s.buffer = res.noise; s.loop = true; s.start(t, Math.random() * 0.5); s.stop(t + dur); return s; };
  const chain = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };
  const vib = (o, t, rate, depth, delay) => { const l = C.createOscillator(), g = C.createGain(); l.frequency.value = rate; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(depth, t + delay); chain(l, g, o.frequency); l.start(t); return l; };
  const K = {
    kick(t, e) { const o = osc('sine', 150, t, t + 0.42); o.frequency.exponentialRampToValueAtTime(48, t + 0.13); chain(o, env(t, 0.004, 0.9 * e.v, 0.36), out); },
    snare(t, e) { chain(noise(t, 0.22), filt('bandpass', 1900, 0.7), env(t, 0.003, 0.42 * e.v, 0.17), out); chain(osc('triangle', 185, t, t + 0.14), env(t, 0.003, 0.25 * e.v, 0.1), out); },
    hat(t, e) { const open = e.x === 'open'; chain(noise(t, open ? 0.35 : 0.06), filt('highpass', 7500), env(t, 0.002, 0.16 * e.v, open ? 0.28 : 0.035), out); },
    crash(t, e) { chain(noise(t, 1.7), filt('highpass', 4500), env(t, 0.004, 0.2 * e.v, 1.6), out); },
    tom(t, e) { const f = mtof(e.m), o = osc('sine', f, t, t + 0.34); o.frequency.exponentialRampToValueAtTime(f * 0.78, t + 0.22); chain(o, env(t, 0.004, 0.6 * e.v, 0.3), out); },
    lager(t, e) { // lagerphone: bottle-cap jingles on a stick, thumped on the floor
      const g = C.createGain(), p = g.gain; p.setValueAtTime(0, t);
      for (let k = 0; k < 4; k++) { const tk = t + k * 0.018; p.linearRampToValueAtTime((0.3 - k * 0.06) * e.v, tk + 0.002); p.exponentialRampToValueAtTime(0.004, tk + 0.016); }
      p.exponentialRampToValueAtTime(E, t + 0.13);
      chain(noise(t, 0.14), filt('bandpass', 6500, 2.5), g, out);
      if (e.x === 'thump') chain(osc('sine', 95, t, t + 0.08), env(t, 0.003, 0.35 * e.v, 0.06), out);
    },
    shaker(t, e) { chain(noise(t, 0.09), filt('bandpass', 5200, 1.2), env(t, 0.012, 0.07 * e.v, 0.07), out); },
    rim(t, e) { chain(osc('triangle', 1750, t, t + 0.05), env(t, 0.001, 0.2 * e.v, 0.03), out); chain(noise(t, 0.03), filt('highpass', 3000), env(t, 0.001, 0.1 * e.v, 0.015), out); },
    clap(t, e) {
      const g = C.createGain(), p = g.gain; p.setValueAtTime(0, t);
      for (let k = 0; k < 3; k++) { const tk = t + k * 0.011; p.linearRampToValueAtTime(0.28 * e.v, tk + 0.002); p.exponentialRampToValueAtTime(0.01, tk + 0.01); }
      p.linearRampToValueAtTime(0.2 * e.v, t + 0.036); p.exponentialRampToValueAtTime(E, t + 0.22);
      chain(noise(t, 0.24), filt('bandpass', 1300, 1), g, out);
    },
    bass(t, e, dur) { // palm-muted pick bass
      const f = mtof(e.m), o = osc('sawtooth', f, t, t + dur + 0.1), lp = filt('lowpass', 400 + 700 * e.v, 3);
      lp.frequency.setValueAtTime(400 + 700 * e.v, t); lp.frequency.exponentialRampToValueAtTime(220, t + 0.12);
      chain(o, lp, hold(t, 0.005, 0.3 * e.v, dur * 0.85, 0.06), out);
    },
    sub(t, e, dur) { chain(osc('sine', mtof(e.m), t, t + dur + 0.3), hold(t, 0.03, 0.34 * e.v, dur, 0.2), out); chain(osc('triangle', mtof(e.m) * 2, t, t + dur + 0.3), hold(t, 0.03, 0.05 * e.v, dur, 0.2), out); },
    strum(t, e, dur) { // jangly 12-string-ish guitar: one filter per strum, strings spread 12 ms
      const ms = e.x === 'u' ? [...e.ms].reverse() : e.ms, ring = e.x === 'ring' ? 2.2 : Math.max(0.12, dur * 1.05);
      const lp = filt('lowpass', 5200, 0.8); lp.frequency.setValueAtTime(5200, t); lp.frequency.exponentialRampToValueAtTime(1500, t + 0.3);
      const bus = C.createGain(); bus.gain.value = 0.075 * e.v; chain(lp, filt('highpass', 180), bus, out);
      ms.forEach((m, i) => {
        const ti = t + i * 0.012, f = mtof(m);
        chain(osc('sawtooth', f, ti, ti + ring + 0.1), env(ti, 0.003, 1, ring), lp);
        if (i >= ms.length - 2) chain(osc('triangle', f * 2.004, ti, ti + ring * 0.6), env(ti, 0.003, 0.4, ring * 0.5), lp);
      });
    },
    squeeze(t, e, dur) { // accordion chop
      const bp = filt('bandpass', 1400, 0.7), g = hold(t, 0.015, 0.05 * e.v, dur, 0.05); chain(bp, g, out);
      for (const m of e.ms) for (const det of [-7, 7]) { const o = osc('sawtooth', mtof(m), t, t + dur + 0.1); o.detune.value = det; o.connect(bp); }
    },
    banjo(t, e, dur) {
      const f = mtof(e.m), o = osc('square', f * 1.012, t, t + 0.4); o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
      const lp = filt('lowpass', 3800); chain(o, lp, env(t, 0.002, 0.075 * e.v, 0.2 + Math.min(0.2, dur * 0.2)), out);
      chain(osc('triangle', f * 2, t, t + 0.25), env(t, 0.002, 0.03 * e.v, 0.12), out);
    },
    pad(t, e, dur) {
      const lp = filt('lowpass', 700, 0.6); lp.frequency.setValueAtTime(650, t); lp.frequency.linearRampToValueAtTime(1350, t + dur / 2); lp.frequency.linearRampToValueAtTime(800, t + dur);
      const g = hold(t, Math.min(1.2, dur * 0.4), 0.03 * e.v, dur, 1.4); chain(lp, g, out);
      for (const m of e.ms) for (const det of [-8, 8]) { const o = osc('sawtooth', mtof(m), t, t + dur + 1.5); o.detune.value = det; o.connect(lp); }
    },
    keys(t, e, dur) { // soft electric piano: sine + fading bell partial
      const f = mtof(e.m);
      chain(osc('sine', f, t, t + 1.6), env(t, 0.004, 0.11 * e.v, 1.4), out);
      chain(osc('sine', f * 4.01, t, t + 0.3), env(t, 0.002, 0.025 * e.v, 0.15), out);
    },
    whistle(t, e, dur) { // tin whistle / flute: sine + a little triangle, delayed vibrato, breathy attack
      const f = mtof(e.m), soft = e.x === 'soft', len = Math.max(0.08, dur * 0.92);
      const g = hold(t, soft ? 0.06 : 0.025, (soft ? 0.09 : 0.12) * e.v, len, 0.08); chain(g, out);
      const a = osc('sine', f, t, t + len + 0.2), b = osc('triangle', f, t, t + len + 0.2), bg = C.createGain(); bg.gain.value = 0.25;
      a.connect(g); chain(b, bg, g);
      if (len > 0.25) { vib(a, t, 5.2, f * 0.006, 0.2).stop(t + len + 0.2); vib(b, t, 5.2, f * 0.006, 0.2).stop(t + len + 0.2); }
      chain(noise(t, 0.1), filt('bandpass', f * 2, 2), env(t, 0.005, 0.02 * e.v, 0.06), out);
    },
    fiddle(t, e, dur) {
      const f = mtof(e.m), len = Math.max(0.08, dur * 0.95), o = osc('sawtooth', f, t, t + len + 0.2);
      if (len > 0.3) vib(o, t, 5.8, f * 0.008, 0.18).stop(t + len + 0.2);
      chain(o, filt('bandpass', 1400, 0.9), filt('lowpass', 4200), hold(t, 0.05, 0.11 * e.v, len, 0.07), out);
    },
    gtr(t, e, dur) { // overdriven lead guitar with the odd bend
      const f = mtof(e.m), len = Math.max(0.08, dur * 0.95);
      const a = osc('sawtooth', e.x === 'bend' ? f * 0.944 : f, t, t + len + 0.2), b = osc('square', f * 1.003, t, t + len + 0.2);
      if (e.x === 'bend') a.frequency.exponentialRampToValueAtTime(f, t + 0.07);
      const sh = C.createWaveShaper(); sh.curve = res.shape;
      const pre = C.createGain(); pre.gain.value = 0.5;
      a.connect(pre); b.connect(pre);
      if (len > 0.3) vib(a, t, 5.5, f * 0.007, 0.25).stop(t + len + 0.2);
      chain(pre, sh, filt('lowpass', 2800), hold(t, 0.005, 0.07 * e.v, len, 0.1), out);
    },
  };
  K.play =(e, t, dur) => { const f = K[e.k]; if (f) f(t, e, dur); };
  // station ID jingles; return their length in seconds
  K.ident = (t, style) => {
    if (style === 'rock') { [0, 4, 7, 12].forEach((n, i) => K.whistle(t + i * 0.14, { m: 76 + n, v: 0.8 }, 0.13)); K.kick(t + 0.56, { v: 1 }); K.crash(t + 0.56, { v: 0.9 }); K.strum(t + 0.56, { ms: [52, 59, 64, 68, 71], v: 1, x: 'ring' }, 1); return 1.8; }
    if (style === 'bush') { K.fiddle(t, { m: 69, v: 0.8 }, 0.5); K.fiddle(t + 0.45, { m: 74, v: 0.8 }, 0.7); [62, 66, 69, 74].forEach((m, i) => K.banjo(t + 0.45 + i * 0.09, { m, v: 0.9 }, 0.3)); K.lager(t + 0.45, { v: 1, x: 'thump' }); return 1.6; }
    [65, 69, 72, 76, 79].forEach((m, i) => K.keys(t + i * 0.16, { m, v: 0.7 }, 1)); return 2.2;
  };
  return K;
}

// ------------------------------------------------------------------ voices: DJ idents, ads, scanner lines
// Generated offline with ElevenLabs from tools/voices/lines_radio.json into assets/voices/<id>.mp3
// (tools/voices/build_manifest.mjs lists them in manifest.json). A line plays when its mp3 exists and is
// silently skipped when it doesn't. Keep ids/texts in sync with lines_radio.json (the tests check).
export const RADIO_VOICE_LINES = [
  { id: 'dj_4rok_1', role: 'radio_dj', text: 'Four-R-O-K, one hundred point nine! Bogan Rock, all arvo, ya legends!' },
  { id: 'dj_4rok_2', role: 'radio_dj', text: "Crank it up and wind the windows down! Whatever you're drivin'... hope it's yours, mate!" },
  { id: 'dj_4bsh_1', role: 'radio_dj', text: "You're on Four-B-S-H, ninety-four point three. Bush band country. Grab a cuppa!" },
  { id: 'dj_4arv_1', role: 'radio_dj', text: 'Four-A-R-V, ninety-one point seven. Sunset sounds from South Bank. Easy does it.' },
  { id: 'ad_tyres_1', role: 'radio_dj', text: "Kev's Discount Tyres, Woolloongabba! Flat tyre? Hot car? No questions asked!" },
  { id: 'ad_servo_1', role: 'radio_dj', text: "Pies! Pies! Pies! Bazza's Servo, open all night, and the pies are still warm... ish!" },
];
function makeVoiceBank(R) {
  const dir = R.opts.manifest.replace(/[^/]*$/, ''), lines = new Map();
  for (const l of RADIO_VOICE_LINES) lines.set(l.id, { ...l, files: [l.id + '.mp3'], state: 'new' });
  const fetchLine = l => {
    if (l.state !== 'new' || !R.opts.fetch) return;
    l.state = 'loading';
    R.opts.fetch(dir + rp(Math.random, l.files)).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(a => R.ctx.decodeAudioData(a)).then(b => { l.buf = b; l.state = 'ready'; }, () => { l.state = 'missing'; });
  };
  const V = { lines, fetchLine };
  V.load = () => (V.p ||= (async () => {
    if (!R.opts.fetch) return;
    try {
      const r = await R.opts.fetch(R.opts.manifest, { cache: 'no-cache' }); if (!r.ok) return;
      const m = await r.json();
      for (const [id, e] of Object.entries(m?.lines || {})) {
        if (!e?.file || !(e.role === 'radio' || e.role === 'radio_dj' || /^(dj_|ad_)/.test(id))) continue;
        const l = lines.get(id) || { id, state: 'new' };
        Object.assign(l, { role: e.role || l.role, text: e.text || l.text || '', orig: e.orig || '', files: [e.file, ...(e.alts || [])] });
        lines.set(id, l); fetchLine(l);                       // listed in the manifest -> the file exists: preload
      }
    } catch { /* no manifest: lines are tried one by one when first wanted */ }
  })());
  // a ready line whose id starts with prefix; unknown ones are fetched for next time (one try each)
  V.pick = prefix => {
    const ready = [];
    for (const l of lines.values()) if (l.id.startsWith(prefix)) { if (l.state === 'ready') ready.push(l); else if (l.state === 'new') V.load().then(() => fetchLine(l)); }
    return ready.length ? rp(Math.random, ready) : null;
  };
  V.byRole = role => [...lines.values()].filter(l => l.role === role && l.state === 'ready');
  V.find = text => { const k = normText(text); for (const l of lines.values()) if (normText(l.text || '') === k || (l.orig && normText(l.orig) === k)) return l; return null; };
  V.play = (l, out, t, gain = 1) => {
    if (!l?.buf || !out) return null;
    AudioLog.play({ kind: 'radio', text: l.text || l.id, speaker: 'radio DJ', source: 'recorded', category: 'Radio', id: l.id, dur: l.buf.duration });
    const C = R.ctx, s = C.createBufferSource(), g = C.createGain(); g.gain.value = gain;
    s.buffer = l.buf; s.connect(g); g.connect(out); s.start(t);
    return t + l.buf.duration;
  };
  return V;
}

// ------------------------------------------------------------------ file playback (your tunes + extra station tracks)
// Streams through an <audio> element (MediaElementSource); falls back to fetch + decodeAudioData, which works
// whatever MIME type the server sends.
class TrackPlayer {
  constructor(R) { this.R = R; this.el = null; this.node = null; this.src = null; this.cur = null; this.track = null; this.out = null; this.onEnded = null; this.onError = null; }
  url(t) { return this.R.opts.base + t.file.split('/').map(encodeURIComponent).join('/'); }
  ensureEl() {
    if (this.el) return true;
    if (!this.R.opts.createAudio || !this.R.ctx.createMediaElementSource) return false;
    try { this.el = this.R.opts.createAudio(); this.el.preload = 'auto'; this.node = this.R.ctx.createMediaElementSource(this.el); }
    catch { this.el = null; this.node = null; return false; }
    this.el.addEventListener?.('ended', () => { if (this.out) this.onEnded?.(); });
    this.el.addEventListener?.('error', () => { const t = this.track; if (t && this.out) { t.decode = true; this.cur = null; this.decodePlay(t); } });
    return true;
  }
  play(t, out, onEnded, restart = false) {
    this.stopSrc(); this.track = t; this.out = out; if (onEnded) this.onEnded = onEnded;
    if (!t.decode && this.ensureEl()) {
      try { this.node.disconnect(); } catch { /* not connected */ }
      this.node.connect(out);
      if (this.cur !== t.file) { this.cur = t.file; this.el.src = this.url(t); } else if (restart) this.el.currentTime = 0;
      const p = this.el.play(); p?.catch?.(() => {});
      return;
    }
    this.decodePlay(t);
  }
  resume(out) { if (!this.track) return false; this.play(this.track, out, null, false); return true; }
  pause() { this.out = null; try { this.el?.pause(); } catch { /* ignore */ } try { this.node?.disconnect(); } catch { /* ignore */ } this.stopSrc(); }
  stop() { this.pause(); this.cur = null; this.track = null; }
  stopSrc() { const s = this.src; this.src = null; if (s) try { s.stop(); } catch { /* ended */ } }
  async decodePlay(t) {
    const f = this.R.opts.fetch, C = this.R.ctx; if (!f) return;
    try {
      const buf = t.buffer || (t.buffer = await f(this.url(t)).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(a => C.decodeAudioData(a)));
      if (!this.out || this.track !== t) return;
      const s = C.createBufferSource(); s.buffer = buf; s.connect(this.out); s.start();
      s.onended = () => { if (this.src === s && this.out) { this.src = null; this.onEnded?.(); } };
      this.src = s;
    } catch { t.bad = true; if (this.out && this.track === t) this.onError?.(t); }
  }
}
const toTracks = list => (Array.isArray(list) ? list : []).map(e => (typeof e === 'string' ? { file: e } : e))
  .filter(t => t && typeof t.file === 'string' && AUDIO_RE.test(t.file)).map(t => ({ file: t.file, title: t.title || prettyName(t.file), artist: t.artist || '' }));

// ------------------------------------------------------------------ stations
class MusicStation {
  constructor(R, def, seed) {
    this.R = R; this.def = def; this.r = rng32(seed); this.song = null; this.queue = []; this.first = true; this.kit = null; this.out = null;
    this.buckets = []; this.label = def.tag; this.mode = 'idle'; this.extras = []; this.breaks = 0; this.file = null; this.fileAt = 0; this.gapEnd = 0;
    this.player = new TrackPlayer(R);
    this.player.onError = () => { if (this.mode === 'file' && this.kit) this.gap(this.R.ctx.currentTime); };
  }
  // optional extra (original) tracks from assets/radio/<dir>/ via stations.json, mixed into the rotation
  addExtras(list) { for (const x of list) { this.extras.push(x); this.queue.splice(Math.floor(this.r() * (this.queue.length + 1)), 0, x); } }
  nextItem() {
    const st = this.def.style;
    if (!this.queue.length) {
      const base = st === 'rock' ? ['matilda', null, null] : st === 'bush' ? ['shears', 'botany', 'colonial', null] : [null, null];
      this.queue = shuffle(this.r, [...base, ...this.extras.filter(x => !x.bad)]);
    }
    if (this.first) { this.first = false; if (st === 'rock') { this.queue = this.queue.filter(x => x !== 'matilda'); return 'matilda'; } }
    return this.queue.shift();
  }
  startItem(t) {
    const item = this.nextItem();
    this.bar = 0; this.step = 0; this.buckets = [];
    if (item && typeof item === 'object') {
      this.mode = 'file'; this.song = null; this.file = item; this.fileAt = t;
      this.label = item.artist ? `${item.artist} — ${item.title}` : item.title;
    } else {
      this.mode = 'song'; this.file = null; this.nextT = t;
      this.song = makeSong(this.def.style, (this.r() * 4294967296) >>> 0, item);
      this.label = `${this.song.artist} — ${this.song.title}`;
    }
    AudioLog.play({ kind: 'radio', key: `${this.def.call}: ${this.label}`, source: this.mode === 'file' ? 'recorded' : 'synth', category: 'Radio',
      note: this.mode === 'file' ? 'track file' : item ? 'traditional tune' : 'composed song' });   // (the audio play log, F9)
    this.R.announce(this);
  }
  // station break: every third one an ad, then the jingle with the DJ talking over it
  gap(t) {
    this.mode = 'gap'; this.song = null;
    AudioLog.play({ kind: 'radio', key: `${this.def.call}: station break (jingle)`, source: 'synth', category: 'Radio' });
    const V = this.R.voices; let at = t + 0.25;
    if (++this.breaks % 3 === 0) { const ad = V?.pick('ad_'), end = ad && V.play(ad, this.out, at, 1.1); if (end) at = end + 0.4; }
    let end = at + this.kit.ident(at, this.def.style);
    const dj = this.def.dj && V?.pick(this.def.dj), e2 = dj && V.play(dj, this.out, at + 0.5, 1.1);
    if (e2) end = Math.max(end, e2 + 0.2);
    this.gapEnd = end + 0.35;
    this.label = this.def.tag; this.R.announce(this, true);
  }
  activate(out, now) {
    this.out = out; this.kit = makeKit(this.R.ctx, out, this.R.res);
    const away = this.pausedAt != null;
    if (away && this.mode === 'file') { if (this.fileAt) this.fileAt = now + 0.3; else this.player.resume(out); this.R.announce(this); }
    else if (away && this.mode === 'song' && this.song) { // the station kept broadcasting while you listened to something else
      this.bar += Math.floor((now - this.pausedAt) / this.song.barDur) + 1; this.step = 0; this.nextT = now + 0.3;
      if (this.bar >= this.song.bars.length) this.startItem(now + 0.3); else this.R.announce(this);
    } else this.startItem(now + 0.3);
    this.pausedAt = null;
  }
  deactivate(now) { this.kit = null; this.out = null; this.pausedAt = now; this.player.pause(); }
  skip(now) { if (!this.kit) return; this.player.stop(); this.startItem(now + 0.3); }
  tick(now) {
    if (!this.kit) return;
    if (this.mode === 'gap') { if (now < this.gapEnd - LOOKAHEAD) return; this.startItem(Math.max(now + 0.02, this.gapEnd)); }
    if (this.mode === 'file') {
      if (this.fileAt && now >= this.fileAt - 0.03) {
        this.fileAt = 0;
        this.player.play(this.file, this.out, () => { if (this.kit && this.mode === 'file') this.gap(this.R.ctx.currentTime); }, true);
      }
      return;
    }
    if (!this.song) return;
    if (this.nextT < now - 0.2) this.nextT = now + 0.05;      // audio stalled (game paused / tab hidden): pick up from here
    while (this.nextT < now + LOOKAHEAD) {
      const S = this.song;
      if (this.bar >= S.bars.length) { this.gap(this.nextT); return; }
      if (this.step === 0) { this.buckets = []; for (const e of barEvents(S, this.bar)) (this.buckets[Math.floor(e.s)] ||= []).push(e); }
      const dt = S.stepDur;
      for (const e of this.buckets[this.step] || []) {
        let t = this.nextT + (e.s - this.step) * dt;
        if (S.swing && Math.floor(e.s) % 2 === 1) t += S.swing * dt;
        this.kit.play(e, t, e.d * dt);
      }
      this.nextT += dt;
      if (++this.step >= S.spb) { this.step = 0; this.bar++; }
    }
  }
}

class FileStation {
  constructor(R) {
    this.R = R; this.def = STATIONS[0]; this.tracks = []; this.i = 0; this.ready = null; this.out = null; this.hiss = null; this.label = 'no tracks yet';
    this.player = new TrackPlayer(R);
    this.player.onEnded = () => this.skip();
    this.player.onError = () => {
      if (this.tracks.every(x => x.bad)) { this.R.hint(`Couldn't play the files in assets/radio/. ${HINT}`); this.label = 'unplayable files'; this.R.announce(this); }
      else this.skip();
    };
  }
  load() {
    return (this.ready ||= (async () => {
      const f = this.R.opts.fetch, base = this.R.opts.base; if (!f) return;
      let list = null;
      try { const res = await f(base + 'playlist.json', { cache: 'no-cache' }); if (res.ok) { const j = await res.json(); list = Array.isArray(j) ? j : j.tracks; } } catch { /* no playlist */ }
      if (!list) { // no playlist.json yet: look for a few conventional names
        const found = await Promise.all(FALLBACK_NAMES.map(n => f(base + encodeURIComponent(n), { method: 'HEAD', cache: 'no-cache' }).then(r => (r.ok ? n : null), () => null)));
        list = found.filter(Boolean);
      }
      this.tracks = toTracks(list);
      if (this.tracks.length) this.label = this.trackLabel();
    })());
  }
  trackLabel() { const t = this.tracks[this.i]; return t ? (t.artist ? `${t.artist} — ${t.title}` : t.title) : 'no tracks yet'; }
  async activate(out) {
    this.out = out;
    await this.load();
    if (this.out !== out) return;
    if (!this.tracks.length) { this.deadAir(out); this.label = 'no tracks yet'; this.R.announce(this); this.R.hint(HINT); return; }
    this.play(false);
  }
  deactivate() { this.out = null; this.player.pause(); if (this.hiss) { try { this.hiss.stop(); } catch { /* ignore */ } this.hiss = null; } }
  skip() {
    if (!this.out) return;
    if (!this.tracks.length) { this.R.hint(HINT); return; }
    for (let k = 0; k < this.tracks.length; k++) { this.i = (this.i + 1) % this.tracks.length; if (!this.tracks[this.i].bad) break; }
    this.play(true);
  }
  play(restart) {
    const t = this.tracks[this.i]; if (!t || !this.out) return;
    this.label = this.trackLabel(); this.R.announce(this);
    AudioLog.play({ kind: 'radio', key: `${this.def.call}: ${this.label}`, source: 'recorded', category: 'Radio', note: 'your tunes' });
    this.player.play(t, this.out, null, restart);
  }
  deadAir(out) { // a dead frequency: faint hiss
    const C = this.R.ctx, s = C.createBufferSource(); s.buffer = this.R.res.noise; s.loop = true;
    const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400; const g = C.createGain(); g.gain.value = 0.05;
    s.connect(lp); lp.connect(g); g.connect(out); s.start(); this.hiss = s;
  }
}

// A real station streamed from the internet. Live radio can't be skipped; a dead stream gives a faint hiss and a hint.
class LiveStation {
  constructor(R, def) { this.R = R; this.def = def; this.el = null; this.node = null; this.out = null; this.url = null; this.hiss = null; this.label = def.tag; this.stallT = 0; }
  async resolve() {
    if (this.url) return this.url;
    const f = this.R.opts.fetch;
    if (f && this.def.uuid) {
      for (const host of RADIO_BROWSER) {
        try {
          const ac = typeof AbortController === 'function' ? new AbortController() : null;
          const timer = ac && setTimeout(() => ac.abort(), 3000);
          const r = await f(`${host}/json/stations/byuuid/${this.def.uuid}`, ac ? { signal: ac.signal } : undefined);
          clearTimeout(timer);
          const s = r.ok ? (await r.json())[0] : null;
          const u = s?.url_resolved || s?.url;
          if (u && !/\.m3u8?(\?|$)/i.test(u)) { this.url = u; return u; }
          break;
        } catch { /* try the next mirror */ }
      }
    }
    return (this.url = this.def.url);
  }
  ensureEl() {
    if (this.el) return true;
    if (!this.R.opts.createAudio || !this.R.ctx.createMediaElementSource) return false;
    try { this.el = this.R.opts.createAudio(); this.el.crossOrigin = 'anonymous'; this.el.preload = 'none'; this.node = this.R.ctx.createMediaElementSource(this.el); }
    catch { this.el = null; this.node = null; return false; }
    this.el.addEventListener('playing', () => { this.stallT = 0; this.stopHiss(); if (this.out) { this.label = this.def.tag; this.R.announce(this, true); } });
    this.el.addEventListener('error', () => this.noSignal());
    return true;
  }
  async activate(out) {
    this.out = out;
    if (!this.ensureEl()) { this.noSignal(); return; }
    this.label = `${this.def.tag.replace(' — LIVE', '')} — tuning in…`; this.R.announce(this, true);
    const url = await this.resolve();
    if (this.out !== out) return;
    try { this.node.disconnect(); } catch { /* not connected */ }
    this.node.connect(out);
    this.stallT = 0.001;
    AudioLog.play({ kind: 'radio', key: `${this.def.call} ${this.def.freq} (live stream)`, source: 'stream', category: 'Radio' });
    this.el.src = url;
    this.el.play()?.catch?.(() => this.noSignal());
  }
  deactivate() {
    this.out = null; this.stallT = 0; this.stopHiss();
    if (this.el) { try { this.el.pause(); this.el.removeAttribute('src'); this.el.load(); } catch { /* ignore */ } }   // stop downloading the stream
    try { this.node?.disconnect(); } catch { /* ignore */ }
  }
  skip() { if (this.out) this.R.hint(`${this.def.call} is live radio — press R or 1-5 for another station`); }
  tick(now, dt = 0.016) { if (this.stallT && this.el?.paused !== false) { this.stallT += dt; if (this.stallT > 10) this.noSignal(); } }
  noSignal() {
    if (!this.out) return;
    this.stallT = 0; this.label = 'no signal (offline?)'; this.R.announce(this, true);
    this.R.hint(`No signal from ${this.def.call} ${this.def.freq}. Keys 6-0 play the game's own stations offline.`);
    if (this.hiss) return;
    const C = this.R.ctx, s = C.createBufferSource(); s.buffer = this.R.res.noise; s.loop = true;
    const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400; const g = C.createGain(); g.gain.value = 0.05;
    s.connect(lp); lp.connect(g); g.connect(this.out); s.start(); this.hiss = s;
  }
  stopHiss() { if (this.hiss) { try { this.hiss.stop(); } catch { /* ignore */ } this.hiss = null; } }
}

const CHATTER = [
  'Unit 4-Alpha, disturbance in the Queen Street Mall, over.',
  'Car 12, noise complaint, Fortitude Valley. Over.',
  'All units, traffic hazard on the Story Bridge, northbound lane.',
  'Any unit, an ibis has made off with a sausage sanga, King George Square. Low priority.',
  'Unit 7, welfare check, South Bank Parklands.',
  'Copy that, dispatch. En route.',
  'Dispatch, 4-Bravo, show us clear and available.',
  'Car 9, reports of a bloke riding a scooter through the Mall. Again.',
  'Units be advised, heavy traffic on Adelaide Street.',
  'Received. Heading to Roma Street now.',
  'Dispatch, can someone grab us a pie on the way back?',
];
class ScannerStation {
  constructor(R) { this.R = R; this.def = STATIONS[4]; this.out = null; this.pending = []; this.extras = []; this.busy = 0; this.nextTx = 0; this.nextVoice = 0; this.label = 'monitoring…'; }
  // optional extra recordings (assets/radio/qps/) are played as transmissions through the radio filter
  addExtras(list) {
    for (const x of list) {
      x.text = x.title; this.extras.push(x);
      this.R.opts.fetch?.(this.R.opts.base + x.file.split('/').map(encodeURIComponent).join('/'))
        .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(a => this.R.ctx.decodeAudioData(a)).then(b => { x.buf = b; }, () => { x.bad = true; });
    }
  }
  activate(out, now) {
    const C = this.R.ctx; this.out = out;
    // voice chain: tinny, band-limited, clipped
    const hp = C.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 500;
    const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
    const sh = C.createWaveShaper(); sh.curve = this.R.res.crush;
    const vg = C.createGain(); vg.gain.value = 0.55;
    hp.connect(lp); lp.connect(sh); sh.connect(vg); vg.connect(out); this.vin = hp;
    // hiss bed
    const n = C.createBufferSource(); n.buffer = this.R.res.noise; n.loop = true;
    const bp = C.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 0.6;
    this.bedGain = C.createGain(); this.bedGain.gain.value = 0.03;
    n.connect(bp); bp.connect(this.bedGain); this.bedGain.connect(out); n.start(now); this.bed = n;
    this.busy = now; this.nextTx = now + 1.2 + Math.random() * 2; this.nextVoice = now + 15 + Math.random() * 25;
    const p = this.pending; this.pending = [];
    for (const e of p) if (now - e.t < 45) this.tx(e.text, now);
  }
  deactivate(now) { try { this.bed?.stop(now + 0.05); } catch { /* ignore */ } this.bed = null; this.out = null; }
  skip(now) { if (this.out) { this.nextTx = now; this.nextVoice = Math.min(this.nextVoice, now); } }
  event(text, now) {
    const m = /"([^"]+)"/.exec(text); if (m) text = m[1];
    if (!this.out) { this.pending.push({ text, t: now }); if (this.pending.length > 3) this.pending.shift(); return; }
    this.tx(text, now);
  }
  tick(now) {
    if (!this.out) return;
    if (Math.random() < 0.12) this.bedGain.gain.setValueAtTime(0.02 + Math.random() * 0.05, now + 0.02); // crackle
    if (now >= this.nextTx && now >= this.busy) {
      const pool = [...(this.R.voices?.byRole('radio') || []), ...this.extras.filter(x => x.buf)];
      if (pool.length && now >= this.nextVoice) { this.nextVoice = now + 35 + Math.random() * 40; const l = rp(Math.random, pool); this.tx(l.text, now, false, l); }
      else this.tx(rp(Math.random, CHATTER), now, true);
    }
  }
  // one transmission: key-up click, squelch, the recorded voice, roger beep, tail (nothing without a real voice)
  tx(text, now, chatter = false, line = null) {
    const C = this.R.ctx, out = this.out, t = Math.max(now + 0.1, this.busy + 0.4);
    line ||= this.R.voices?.find(text);
    if (line && line.state === 'new') this.R.voices.fetchLine(line);   // not loaded yet: quiet now, the real voice next time
    // no real voice for it (yet): the band stays quiet. (It used to fill in with synthesized formant babble, which
    // sounded like aliens talking on the police scanner.)
    if (!line?.buf) {                                             // (a real call still shows on the display)
      this.nextTx = Math.max(this.nextTx, now + 4 + Math.random() * 6);
      if (!chatter) { this.label = `"${text}"`; this.R.announce(this); }
      return;
    }
    const dur = line?.buf ? line.buf.duration : clamp(text.length * 0.055, 1.1, 4.5);
    AudioLog.play({ kind: 'radio', text: line.text || text, speaker: 'police scanner', source: 'recorded', category: 'Radio', id: line.id, dur });
    const burst = (t0, len, vol, f) => { const s = C.createBufferSource(); s.buffer = this.R.res.noise; s.loop = true; const b = C.createBiquadFilter(); b.type = 'bandpass'; b.frequency.value = f; const g = C.createGain(); g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0005, t0 + len); s.connect(b); b.connect(g); g.connect(out); s.start(t0, Math.random() * 0.5); s.stop(t0 + len + 0.02); };
    burst(t, 0.03, 0.35, 2500);                                    // key-up click
    this.bedGain.gain.setValueAtTime(0.07, t + 0.02); this.bedGain.gain.setValueAtTime(0.03, t + dur + 0.3);
    const s = C.createBufferSource(); s.buffer = line.buf; s.connect(this.vin); s.start(t + 0.12);
    const b = C.createOscillator(); b.type = 'sine'; b.frequency.value = 1150; const bg = C.createGain();
    bg.gain.setValueAtTime(0, t + dur + 0.17); bg.gain.linearRampToValueAtTime(0.06, t + dur + 0.18); bg.gain.setValueAtTime(0.06, t + dur + 0.24); bg.gain.linearRampToValueAtTime(0, t + dur + 0.25);
    b.connect(bg); bg.connect(out); b.start(t + dur + 0.16); b.stop(t + dur + 0.3);   // roger beep
    burst(t + dur + 0.3, 0.2, 0.18, 1800);                          // squelch tail
    this.busy = t + dur + 0.6;
    this.nextTx = Math.max(this.nextTx, this.busy + 3 + Math.random() * 8);   // leave some air after every call
    this.label = `"${text}"`; this.R.announce(this);
  }
}

// ------------------------------------------------------------------ the radio
// The radio's level into the radio bus (src/audio.js): 0.64, twice the old 0.32 (+6 dB; the user: "radio volume up").
// Measured in a car on 4ROK (2026-10-03): the radio's own peaks ~-2 dBFS, RMS ~-18 (was ~-8 / -23); the final mix
// peaks ~-1 dBFS and the master limiter (-3 dB) takes at most ~2 dB off the loudest beats: no clipping.
export const RADIO_VOLUME = 0.64;
export function createRadio(ctx, destination, opts = {}) {
  const o = {
    volume: RADIO_VOLUME, base: 'assets/radio/', manifest: 'assets/voices/manifest.json', seed: (Date.now() ^ (Math.random() * 1e9)) >>> 0,
    fetch: typeof fetch === 'function' ? (...a) => fetch(...a) : null,
    createAudio: typeof Audio === 'function' ? () => new Audio() : null,
    ui: typeof document !== 'undefined', live: typeof window !== 'undefined' && CONFIG.liveRadio,   // (public build: no third-party streams)
    startOn: false,                       // the radio is silent until the player switches it on (then remembered for the session)
    ...opts,
  };
  const C = ctx, R = { ctx: C, opts: o, res: { noise: makeNoise(C), shape: makeCurve(6), crush: makeCurve(14) } };
  const bq = (type, f, q) => { const b = C.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
  // stations -> mix -> car-speaker EQ (inside-the-cabin lowpass) -> compressor -> duck -> master (fade/power) -> out
  const mix = C.createGain(), hp = bq('highpass', 70, 0.7), cabin = bq('lowpass', 3400, 0.5);
  const comp = C.createDynamicsCompressor ? C.createDynamicsCompressor() : C.createGain();
  if (comp.threshold) { comp.threshold.value = -16; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.25; }
  const duckG = C.createGain(), master = C.createGain(); master.gain.value = 0;
  mix.connect(hp); hp.connect(cabin); cabin.connect(comp); comp.connect(duckG); duckG.connect(master); master.connect(destination);

  R.voices = makeVoiceBank(R); R.voices.load();
  // live Brisbane stations first (keys 1-5), then the game's own (keys 6-0; keys 1-5 when live radio is off)
  const LIVE = o.live ? LIVE_STATIONS : [], L = LIVE.length, DEFS = [...LIVE, ...STATIONS];
  const stations = [...LIVE.map(d => new LiveStation(R, d)), new FileStation(R), new MusicStation(R, STATIONS[1], o.seed + 1), new MusicStation(R, STATIONS[2], o.seed + 2), new MusicStation(R, STATIONS[3], o.seed + 3), new ScannerStation(R)];
  stations[L].load();
  // optional extra tracks per station: assets/radio/stations.json = { "4rok": ["4rok/a.mp3", {file, title, artist}], "qps": [...] }
  R.extrasReady = o.fetch ? o.fetch(o.base + 'stations.json', { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).then(j => {
    if (!j || typeof j !== 'object') return;
    for (const [k, list] of Object.entries(j)) { const i = stationIndex(k); if (i >= 1) stations[L + i].addExtras(toTracks(list)); }
  }).catch(() => {}) : Promise.resolve();
  let cur = -1, chosen = -1, on = !!o.startOn, active = false, vehicle = null, session = null, offAt = 0, duckUntil = 0;
  const graveyard = [];
  let ui = null, toastT = 0, lastLine = '';

  const ramp = (p, v, T) => { const t = C.currentTime; p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); p.linearRampToValueAtTime(v, t + T); };

  // ---- a car you get out of keeps its radio on, heard from the car (muffled through the body), like GTA.
  // o.spatial = the game's Sfx (src/audio.js): .lastVehicle (the car you were in last frame), .vehicle (the one you
  // are in now), .oneShot('radio', ...) a positional emitter following the car, .releaseEmitter(). Without it the
  // radio simply stops when you get out, as before.
  const spatial = o.spatial || null;
  let parked = null;   // { car, mesh, em, lp, g, t, farT, stopAt }
  function park(car) {
    if (!spatial?.oneShot || !car || !car.mesh?.parent || !session) return false;
    const em = spatial.oneShot('radio', car.x, (car.y || 0) + 1.0, car.z, 3600, { target: car, h: 1.0, tag: 'radio' });
    if (!em) return false;
    const lp = bq('lowpass', 900, -2), g = C.createGain(); g.gain.value = 0.75;   // doors shut: just the thump and the vocals
    try { master.disconnect(); } catch { /* not connected */ }
    master.connect(lp); lp.connect(g); g.connect(em.input);
    parked = { car, mesh: car.mesh, em, lp, g, t: 0, farT: 0, stopAt: 0 };
    active = false; vehicle = null; renderUI();
    return true;
  }
  function unpark() {
    if (!parked) return;
    const p = parked; parked = null;
    try { master.disconnect(); } catch { /* not connected */ }
    master.connect(destination);
    try { p.g.disconnect(); } catch { /* not connected */ }
    spatial?.releaseEmitter?.(p.em, 0.05);
  }
  function parkedTick(dt, vehicleType) {
    const p = parked, now = C.currentTime;
    if (p.stopAt) { if (now >= p.stopAt) { unpark(); closeSession(); } return; }
    if (vehicleType) {                                       // got into a vehicle: this one again, or another
      const same = spatial?.vehicle?.mesh && spatial.vehicle.mesh === p.mesh;
      unpark();
      if (same) { active = true; vehicle = vehicleType; cabin.frequency.setTargetAtTime(cabinFor(vehicleType), now, 0.1); renderUI(); }
      else radio.start(vehicleType);
      return;
    }
    p.t += dt;
    p.farT = p.em.d > 55 ? p.farT + dt : 0;
    if (!p.em.active || !p.mesh.parent || p.farT > 2 || p.t > 300 || !on) { ramp(master.gain, 0, FADE); p.stopAt = now + FADE + 0.1; }
  }
  function openSession(delay) { const g = C.createGain(), t = C.currentTime; g.gain.setValueAtTime(0, t); g.gain.setValueAtTime(0, t + delay); g.gain.linearRampToValueAtTime(1, t + delay + 0.15); g.connect(mix); return g; }
  function closeSession() {
    if (!session) return;
    const now = C.currentTime;
    stations[cur]?.deactivate(now);
    ramp(session.gain, 0, 0.12); graveyard.push({ g: session, at: now + 0.35 }); session = null;
  }
  function staticSweep(t, dur = 0.45) {
    const n = C.createBufferSource(); n.buffer = R.res.noise; n.loop = true;
    const b = bq('bandpass', 400, 1.2); b.frequency.setValueAtTime(400, t); b.frequency.exponentialRampToValueAtTime(3200, t + dur * 0.45); b.frequency.exponentialRampToValueAtTime(700, t + dur);
    const g = C.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.22, t + 0.04); g.gain.setValueAtTime(0.22, t + dur - 0.1); g.gain.linearRampToValueAtTime(0, t + dur);
    n.connect(b); b.connect(g); g.connect(mix); n.start(t, Math.random() * 0.5); n.stop(t + dur + 0.05);
    const w = C.createOscillator(); w.type = 'sine'; w.frequency.setValueAtTime(2600, t); w.frequency.exponentialRampToValueAtTime(600, t + dur);
    const wg = C.createGain(); wg.gain.setValueAtTime(0, t); wg.gain.linearRampToValueAtTime(0.025, t + 0.05); wg.gain.linearRampToValueAtTime(0, t + dur);
    w.connect(wg); wg.connect(mix); w.start(t); w.stop(t + dur + 0.05);
  }
  function click() { const t = C.currentTime, s = C.createBufferSource(); s.buffer = R.res.noise; const g = C.createGain(); g.gain.setValueAtTime(0.12 * o.volume, t); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.02); s.connect(g); g.connect(destination); s.start(t, Math.random() * 0.5); s.stop(t + 0.03); }
  function tuneTo(i, sweep) {
    closeSession();
    cur = i;
    if (!active || !on) return;
    const now = C.currentTime;
    if (sweep) staticSweep(now);
    session = openSession(sweep ? 0.3 : 0.05);
    stations[i].activate(session, now);
    R.announce(stations[i], true);
  }
  const stationLabel = i => { const d = DEFS[i]; return d.kind === 'scanner' || d.kind === 'live' ? `${d.call} ${d.freq}` : `${d.call} ${d.freq} · ${d.name}`; };
  // key/number -> station index. Live on: 1-5 live, 6 your tunes, 7 rock, 8 bush, 9 arvo, 0 scanner.
  const idxFor = n => { n = Math.round(n); if (!L) return clamp(n - 1, 0, STATIONS.length - 1); if (n === 0 || n === 10) return L + 4; return clamp(n <= 5 ? n - 1 : L + (n - 6), 0, DEFS.length - 1); };
  R.announce = (st, force) => {
    if (stations[cur] !== st || !active || !on) return;
    const line = `📻 ${stationLabel(cur)} — ${st.label}`;
    if (line !== lastLine || force) { lastLine = line; if (st.def?.kind !== 'scanner' || force) showToast(line, 3); }
    renderUI();
  };
  R.hint = text => { if (active && on) showToast('📻 ' + text, 7); };

  // ---- HUD (own DOM; nothing in index.html/style.css needs to change)
  function ensureUI() {
    if (ui || !o.ui || typeof document === 'undefined') return ui;
    const css = document.createElement('style');
    css.textContent = '#radioHud{position:absolute;right:18px;bottom:244px;max-width:360px;padding:5px 10px;background:rgba(0,0,0,.55);border-radius:8px;font:600 12px/1.35 system-ui,sans-serif;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;display:none}'
      + '#radioHud .k{opacity:.6;font-weight:500;margin-left:8px}'
      + '#radioToast{position:absolute;right:18px;bottom:276px;max-width:400px;padding:7px 12px;background:rgba(10,14,24,.85);border:1px solid rgba(242,196,24,.7);border-radius:10px;font:700 14px/1.3 system-ui,sans-serif;color:#f2c418;text-align:right;transition:opacity .4s;opacity:0;pointer-events:none}';
    document.head.appendChild(css);
    const parent = document.getElementById('hud') || document.body;
    const line = document.createElement('div'); line.id = 'radioHud';
    const toast = document.createElement('div'); toast.id = 'radioToast';
    parent.append(line, toast);
    ui = { line, toast };
    return ui;
  }
  function showToast(text, secs) { const u = ensureUI(); toastT = secs; if (u) { u.toast.textContent = text; u.toast.style.opacity = 1; } }
  function renderUI() {
    const u = ensureUI(); if (!u) return;
    u.line.style.display = active ? 'block' : 'none';
    if (!active) { u.toast.style.opacity = 0; return; }
    const txt = on && cur >= 0 ? lastLine || `📻 ${stationLabel(cur)}` : '📻 radio off';
    u.line.innerHTML = '';
    u.line.append(txt);
    const k = document.createElement('span'); k.className = 'k'; k.textContent = on ? (L ? '1-5 live · 6-0 · R next · ⇧R off' : '1-5 · R next · ⇧R off') : (L ? 'R or 1-0 on' : 'R or 1-5 on'); u.line.append(k);
  }

  function defaultStation(type) {
    if (/police/.test(type || '')) return L + 4;
    if (chosen >= 0) return chosen;
    if (L) return 0;
    return stations[0].tracks.length ? 0 : 1;
  }
  function powerUp() {
    offAt = 0;
    if (!session) tuneTo(cur < 0 ? defaultStation(vehicle) : cur, false);
    ramp(master.gain, o.volume, FADE);
  }
  function powerDown() { ramp(master.gain, 0, FADE); offAt = C.currentTime + FADE + 0.05; }
  // the one-off call path (radio off, police vehicle): a scanner chain of its own straight to the output, opened only
  // while a recorded call plays (no recording loaded yet: quiet; the subtitle still shows it)
  let dispatch = null;
  function dispatchCall(text) {
    const m = /"([^"]+)"/.exec(text), line = R.voices?.find(m ? m[1] : text);
    if (line && line.state === 'new') R.voices.fetchLine(line);
    if (!line?.buf) return;
    const now = C.currentTime;
    if (!dispatch) { const g = C.createGain(); g.gain.value = o.volume; g.connect(destination); const st = new ScannerStation(R); st.activate(g, now); dispatch = { st, g, until: 0 }; }
    dispatch.st.tx(line.text || text, now, false, line);
    dispatch.until = Math.max(dispatch.until, dispatch.st.busy + 0.3);
  }
  function dispatchTick(now) {
    if (!dispatch || now < dispatch.until) return;
    dispatch.st.deactivate(now); const g = dispatch.g; dispatch = null;
    graveyard.push({ g, at: now + 0.2 });
  }
  const cabinFor = type => (type === 'bus' || type === 'glider' ? 2600 : /police/.test(type || '') ? 3000 : 3400);

  const radio = {
    stations: DEFS,
    get on() { return on; }, get active() { return active; }, get station() { return cur + 1; },
    get nowPlaying() { return active && on && cur >= 0 ? `${stationLabel(cur)} — ${stations[cur].label}` : ''; },
    get song() { return stations[cur]?.song || null; },
    start(vehicleType = 'car') {
      const wasActive = active; active = true; vehicle = vehicleType;
      cabin.frequency.setTargetAtTime(cabinFor(vehicleType), C.currentTime, 0.1);
      if (!wasActive || cur < 0 || !session) { const d = defaultStation(vehicleType); if (d !== cur) { closeSession(); cur = d; } }
      if (on) powerUp(); else renderUI();
      renderUI();
    },
    stop() { if (!active) return; active = false; vehicle = null; powerDown(); renderUI(); },
    toggle() {
      on = !on; click();
      if (active) { if (on) { powerUp(); } else { powerDown(); showToast('📻 radio off', 1.5); } }
      renderUI();
      return on;
    },
    next() {
      if (!on) {                                             // off: R switches it on, on this vehicle's station (or your last pick)
        on = true; click();
        if (cur < 0) cur = defaultStation(vehicle);
        if (active) { offAt = 0; if (!session) tuneTo(cur, true); ramp(master.gain, o.volume, FADE); }
        renderUI(); return;
      }
      if (cur === DEFS.length - 1) { radio.toggle(); return; }   // past the last station: off (the phone's one Radio button cycles to silence)
      chosen = (Math.max(cur, 0) + 1) % DEFS.length; if (active) { tuneTo(chosen, true); ramp(master.gain, o.volume, FADE); offAt = 0; } else cur = chosen; renderUI();
    },
    tune(n) {
      const i = idxFor(n);
      if (!on) on = true;
      chosen = i;
      if (!active) { cur = i; return; }
      offAt = 0; ramp(master.gain, o.volume, FADE);
      if (i === cur && session) { stations[i].skip(C.currentTime); if (stations[i].def?.kind !== 'music') R.announce(stations[i], true); }
      else tuneTo(i, true);
      renderUI();
    },
    skip() { if (session) stations[cur].skip(C.currentTime); },
    duck(sec = 2) {
      const t = C.currentTime, p = duckG.gain;
      duckUntil = Math.max(duckUntil, t + sec);
      p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); p.linearRampToValueAtTime(0.28, t + 0.15);
      p.setValueAtTime(0.28, Math.max(t + 0.15, duckUntil)); p.linearRampToValueAtTime(1, Math.max(t + 0.15, duckUntil) + 0.6);
    },
    // a gameplay call (wanted level, SERT, the bus hijack...). Radio on: queued for / played on the scanner as always.
    // Radio off in a police vehicle (whose radio is the scanner): just that call is heard, no chatter or music.
    scannerEvent(text) {
      if (active && !on && /police/.test(vehicle || '')) dispatchCall(text);
      else stations[L + 4].event(text, C.currentTime);
    },
    key(code, shift) {
      if (!active) return false;
      if (code === 'KeyR') { if (shift) radio.toggle(); else radio.next(); return true; }
      const m = (L ? /^(?:Digit|Numpad)([0-9])$/ : /^(?:Digit|Numpad)([1-5])$/).exec(code);
      if (m) { radio.tune(+m[1]); return true; }
      return false;
    },
    update(dt, vehicleType) {
      if (vehicleType !== undefined) {
        if (parked) parkedTick(dt, vehicleType);
        else if (vehicleType && !active) radio.start(vehicleType);
        else if (!vehicleType && active) { if (!on || !park(spatial?.lastVehicle)) radio.stop(); }
        else if (vehicleType && vehicleType !== vehicle) { vehicle = vehicleType; cabin.frequency.setTargetAtTime(cabinFor(vehicleType), C.currentTime, 0.1); }
      }
      const now = C.currentTime;
      if (offAt && now >= offAt) { offAt = 0; closeSession(); }
      if (dispatch) dispatchTick(now);
      for (let i = graveyard.length - 1; i >= 0; i--) if (now >= graveyard[i].at) { try { graveyard[i].g.disconnect(); } catch { /* ignore */ } graveyard.splice(i, 1); }
      if (session) stations[cur].tick?.(now, dt);
      if (toastT > 0) { toastT -= dt; if (toastT <= 0 && ui) ui.toast.style.opacity = 0; }
    },
    dispose() { unpark(); closeSession(); if (dispatch) { dispatch.st.deactivate(C.currentTime); try { dispatch.g.disconnect(); } catch { /* ignore */ } dispatch = null; } try { master.disconnect(); } catch { /* ignore */ } ui?.line.remove(); ui?.toast.remove(); },
    get parked() { return parked ? { x: parked.car.x, z: parked.car.z, t: parked.t, dist: parked.em.d, gain: parked.em.eff } : null; },
    _debug: { stations, get session() { return session; }, get dispatch() { return dispatch; }, master, duck: duckG, cabin, mix, voices: R.voices, extrasReady: R.extrasReady },
  };
  return radio;
}
