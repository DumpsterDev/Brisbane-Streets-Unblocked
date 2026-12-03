// Wildlife sounds, synthesised on the game's WebAudio context, placed in the world through the spatial layer
// (src/audio.js sfx.oneShot: distance, air absorption, panning, voice caps). No-ops until the game's audio has started.
// One recording: the magpie carol (assets/sounds/magpie_carol.mp3, CC0, assets/sounds/CREDITS.md). It is fetched and
// decoded in the background the first time a carol is asked for; until then (or if it fails) the synthesised carol plays.
//   const A = createWildlifeAudio(sfx); A.play('carol', x, y, z)
// carol    the magpie's warble: a phrase of the recording (rate / pitch varied each time), else the synthesised one
// warn     the magpie's sharp alarm before a swoop (and the clack of its bill)
// clack    a beak snap right by your ear
// whoosh   wings rushing past
// caw      the Torresian crow's drawn-out "aah-aah-aaaah"
// curra    the pied currawong's "curra-wong" call
// squawk   the silver gull's "kee-arr"
// honk     the ibis's call: a long, hoarse, nasal croak ("a long croak"; mostly a quiet bird)
// takeoff  an ibis taking off: deep, loud whooshing wingbeats
// wingbeat one slow deep "whump" of an ibis's downstroke in flight (each beat, ~2.6 a second)
// land     an ibis landing: a short flutter of wings as it brakes
// flap     wings clattering on take-off
// hiss     the brushtail possum: a guttural hiss and a cough-growl
// (the bin chickens after your food, 2026-10-23: src/wildlife/food.js)
// grunt    the ibis's low grunting croak as it sizes you up
// lunge    the strike: a rush of wings and a hard bill snap
// squawk_ibis  the outraged honking squawk of an ibis that missed (it flaps off complaining)
// snatch   the grab: a bill clack, a paper-bag rustle, a flurry of wings
// munch    you eating it: a few wet chomps
// shoo     your arm swishing through the air as you wave it off
import { AudioLog } from '../audiolog.js';   // the audio play log (F9): each sound played as 'wildlife: <name>'
const R = (a, b) => a + Math.random() * (b - a);
const WHERE = {        // [spatial profile, seconds, options]
  carol: ['birds', 2.4, { ref: 6, max: 140 }], warn: ['birds', 1.2, { ref: 6, max: 120 }], clack: ['sfx', 0.4, { ref: 2, max: 40 }],
  whoosh: ['sfx', 0.6, { ref: 2, max: 30 }], caw: ['birds', 2.2, { ref: 7, max: 160 }], curra: ['birds', 1.6, { ref: 6, max: 140 }],
  squawk: ['birds', 1.2, { ref: 6, max: 120 }], honk: ['birds', 1.3, { ref: 4, max: 70 }], flap: ['sfx', 0.6, { ref: 2, max: 30 }],
  takeoff: ['sfx', 1.0, { ref: 3, max: 45 }], wingbeat: ['sfx', 0.3, { ref: 2.5, max: 28 }], land: ['sfx', 0.6, { ref: 2.5, max: 35 }],
  hiss: ['sfx', 1.6, { ref: 2.5, max: 35 }],
  grunt: ['birds', 0.9, { ref: 3, max: 45 }], lunge: ['sfx', 0.6, { ref: 2, max: 30 }], squawk_ibis: ['birds', 1.4, { ref: 4, max: 70 }],
  snatch: ['sfx', 0.8, { ref: 2, max: 35 }], munch: ['sfx', 1.1, { ref: 1.5, max: 15 }], shoo: ['sfx', 0.7, { ref: 1.5, max: 20 }],
};

// the recording: two carol phrases [start s, length s] (tools: trimmed from Freesound 353060, see CREDITS)
const CAROL_URL = new URL('../../assets/sounds/magpie_carol.mp3', import.meta.url).href;
const CAROL_PHRASES = [[0, 3.9], [4.25, 6.1]];

export function createWildlifeAudio(sfx) {
  let white = null, cur = null;
  const C = () => sfx?.ctx || null;
  // the carol recording: { state: 'idle' | 'loading' | 'ready' | 'failed', buf, plays, synth }
  const rec = { state: 'idle', buf: null, plays: 0, synth: 0, last: -1 };
  function loadCarol() {
    const c = C(); if (!c || rec.state !== 'idle' || typeof fetch !== 'function') return;
    rec.state = 'loading';
    fetch(CAROL_URL).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
      .then(a => c.decodeAudioData(a))
      .then(b => { rec.buf = b; rec.state = 'ready'; })
      .catch(() => { rec.state = 'failed'; });
  }
  /** a piece of a recorded phrase: rate (pitch + speed) and the stretch of it vary, so no two carols are the same */
  function carolSample(t, v) {
    const c = C(), b = rec.buf;
    let k = Math.floor(Math.random() * CAROL_PHRASES.length);
    if (k === rec.last && Math.random() < 0.7) k = (k + 1) % CAROL_PHRASES.length;
    rec.last = k;
    const [p0, pl] = CAROL_PHRASES[k];
    const rate = R(0.88, 1.12), len = Math.min(pl, R(2.2, pl)), off = p0 + Math.random() * (pl - len);
    const s = c.createBufferSource(); s.buffer = b; s.playbackRate.value = rate; s.detune.value = R(-60, 60);
    const g = c.createGain(), out = len / rate;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3 * v, t + 0.04);
    g.gain.setValueAtTime(0.3 * v, t + Math.max(0.05, out - 0.3)); g.gain.exponentialRampToValueAtTime(0.0001, t + out);
    s.connect(g).connect(cur); s.start(t, off, len); s.stop(t + out + 0.05);
    rec.plays++;
    return out;
  }
  function noiseBuf() {
    const c = C(); if (!c || white) return;
    white = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = white.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  function env(g, t0, a, peak, dec) {
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + a + dec);
  }
  /** a tone: f -> f2 over dur, with vibrato (vr Hz, vd fraction) */
  function tone(f, f2, dur, vol, t0, type = 'sine', vr = 0, vd = 0, attack = 0.01) {
    const c = C(); const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t0); if (f2 && f2 !== f) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    if (vr) { const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = vr; lg.gain.value = f * vd; l.connect(lg).connect(o.frequency); l.start(t0); l.stop(t0 + dur + 0.05); }
    env(g, t0, attack, vol, dur); o.connect(g).connect(cur); o.start(t0); o.stop(t0 + dur + attack + 0.05);
  }
  function noise(dur, vol, freq, t0, q = 1, type = 'bandpass', f2 = 0, attack = 0.005) {
    const c = C(); noiseBuf();
    const s = c.createBufferSource(); s.buffer = white;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t0); f.Q.value = q;
    if (f2) f.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    const g = c.createGain(); env(g, t0, attack, vol, dur);
    s.connect(f).connect(g).connect(cur); s.start(t0, Math.random() * 0.5); s.stop(t0 + dur + attack + 0.05);
  }
  /** a voiced call: a sawtooth through two formant filters (crow / gull / ibis throats) */
  function voiced(f, f2, dur, vol, t0, formants, vr = 0, vd = 0) {
    const c = C(); const o = c.createOscillator(), g = c.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t0); o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    if (vr) { const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = vr; lg.gain.value = f * vd; l.connect(lg).connect(o.frequency); l.start(t0); l.stop(t0 + dur + 0.05); }
    env(g, t0, 0.02, vol, dur);
    o.connect(g);
    for (const [ff, q, k] of formants) { const b = c.createBiquadFilter(); b.type = 'bandpass'; b.frequency.value = ff; b.Q.value = q; const kg = c.createGain(); kg.gain.value = k; g.connect(b).connect(kg).connect(cur); }
    o.start(t0); o.stop(t0 + dur + 0.08);
  }
  const S = {
    carol(t, v) {                     // a run of fluty notes that glide and gargle, two voices overlapping a little
      const base = R(700, 900);
      const n = 7 + Math.floor(Math.random() * 6);
      let at = t;
      for (let i = 0; i < n; i++) {
        const f = base * [1, 1.5, 1.25, 2, 1.68, 1.33, 2.25, 1.12][Math.floor(Math.random() * 8)], d = R(0.07, 0.2);
        tone(f, f * R(0.75, 1.35), d, 0.07 * v, at, 'sine', R(18, 32), R(0.02, 0.06), 0.015);
        if (Math.random() < 0.3) tone(f * 2.01, f * 1.6, d * 0.7, 0.02 * v, at, 'triangle');
        at += d * R(0.65, 1.05);
      }
    },
    warn(t, v) { for (let k = 0; k < 3; k++) tone(R(1500, 1800), R(1100, 1300), 0.09, 0.08 * v, t + k * 0.13, 'triangle', 40, 0.04); },
    clack(t, v) { noise(0.018, 0.55 * v, 3600, t, 6); noise(0.02, 0.5 * v, 2900, t + 0.075, 6); tone(1800, 900, 0.03, 0.06 * v, t, 'square'); },
    whoosh(t, v) { noise(0.42, 0.35 * v, 600, t, 0.7, 'bandpass', 2400, 0.12); },
    caw(t, v) {                       // aah - aah - aaaaah, falling
      const k = 2 + Math.floor(Math.random() * 2);
      for (let i = 0; i <= k; i++) { const d = i === k ? 0.62 : 0.3; voiced(R(380, 430), R(260, 300), d, 0.16 * v, t + i * 0.42, [[1150, 4, 1], [2400, 5, 0.5]], 9, 0.02); }
    },
    curra(t, v) { tone(R(620, 700), R(900, 1000), 0.22, 0.08 * v, t, 'sine', 12, 0.03); tone(R(500, 560), R(420, 470), 0.38, 0.08 * v, t + 0.3, 'sine', 8, 0.03); voiced(260, 220, 0.25, 0.05 * v, t + 0.32, [[900, 4, 1]]); },
    squawk(t, v) { const k = 1 + Math.floor(Math.random() * 3); for (let i = 0; i < k; i++) voiced(R(1100, 1300), R(650, 800), 0.26, 0.12 * v, t + i * 0.3, [[1900, 5, 1], [3200, 6, 0.6]], 25, 0.03); },
    honk(t, v) {                       // (a croak: a rough, low buzz falling away - fast jitter on the pitch - under hoarse breath)
      const d = R(0.55, 0.95), f = R(150, 185);
      voiced(f, f * 0.72, d, 0.11 * v, t, [[520, 2.5, 1], [1150, 4, 0.55]], R(28, 38), 0.16);
      noise(d, 0.07 * v, R(700, 950), t, 2.5, 'bandpass', 520);
      if (Math.random() < 0.3) { const t2 = t + d + 0.12; voiced(f * 1.1, f * 0.85, 0.16, 0.08 * v, t2, [[560, 3, 1]], 30, 0.14); }
    },
    wingbeat(t, v) { noise(0.16, R(0.22, 0.28) * v, R(170, 240), t, 0.7, 'lowpass', 0, 0.035); },   // (one noise burst: 3 nodes a beat)
    land(t, v) { for (let k = 0; k < 4; k++) noise(0.06, R(0.12, 0.2) * v * (1 - k * 0.15), R(350, 650), t + k * 0.075, 1, 'lowpass', 0, 0.01); noise(0.12, 0.05 * v, 2600, t + 0.28, 1.5); },
    takeoff(t, v) { for (let k = 0; k < 5; k++) { const at = t + k * R(0.15, 0.19); noise(0.12, R(0.22, 0.32) * v, R(280, 420), at, 0.8, 'lowpass', 0, 0.02); noise(0.1, 0.09 * v, R(900, 1300), at + 0.01, 1.2); } },
    flap(t, v) { for (let k = 0; k < 4; k++) noise(0.05, R(0.15, 0.25) * v, R(500, 900), t + k * 0.075, 1.2, 'lowpass'); },
    // (the ibis's voice is a hoarse, nasal honk-grunt: noise through a resonant band plus a low reedy buzz)
    grunt(t, v) { const k = 2 + Math.floor(Math.random() * 2); for (let i = 0; i < k; i++) { const at = t + i * R(0.16, 0.22); noise(0.09, 0.1 * v, R(420, 560), at, 5); voiced(R(150, 180), R(110, 130), 0.1, 0.07 * v, at, [[520, 3, 1], [1300, 4, 0.4]], 18, 0.08); } },
    lunge(t, v) { noise(0.22, 0.32 * v, 700, t, 0.8, 'bandpass', 2600, 0.02); for (let k = 0; k < 3; k++) noise(0.04, 0.18 * v, R(600, 900), t + k * 0.05, 1.3, 'lowpass'); noise(0.02, 0.6 * v, 3400, t + 0.2, 7); tone(1900, 900, 0.03, 0.06 * v, t + 0.2, 'square'); },
    squawk_ibis(t, v) { for (let k = 0; k < 3; k++) { const at = t + k * R(0.2, 0.28); noise(0.16, 0.14 * v, R(600, 850), at, 4); voiced(R(330, 380), R(230, 260), 0.17, 0.08 * v, at, [[760, 3, 1], [1700, 5, 0.45]], 26, 0.06); } for (let k = 0; k < 4; k++) noise(0.05, R(0.12, 0.2) * v, R(500, 900), t + 0.1 + k * 0.08, 1.2, 'lowpass'); },
    snatch(t, v) { noise(0.02, 0.55 * v, 3200, t, 7); noise(0.18, 0.12 * v, 4500, t + 0.03, 2, 'highpass'); for (let k = 0; k < 5; k++) noise(0.05, R(0.15, 0.24) * v, R(500, 900), t + 0.08 + k * 0.07, 1.2, 'lowpass'); },
    shoo(t, v) { for (let k = 0; k < 3; k++) noise(0.12, 0.16 * v, R(900, 1300), t + k * 0.19, 1.1, 'bandpass', R(2200, 2800), 0.03); },
    munch(t, v) { for (let k = 0; k < 4; k++) { const at = t + k * R(0.2, 0.26); noise(0.07, 0.12 * v, R(900, 1500), at, 1.5); noise(0.05, 0.08 * v, R(250, 400), at + 0.02, 2, 'lowpass'); } },
    hiss(t, v) { noise(0.7, 0.35 * v, 3200, t, 0.9, 'highpass', 0, 0.05); voiced(110, 85, 0.35, 0.08 * v, t + 0.55, [[500, 2, 1]], 30, 0.15); noise(0.25, 0.25 * v, 700, t + 0.55, 1.5); },
  };
  return {
    names: Object.keys(S),
    /** the carol recording's state (tests / debugging) */
    carol: rec,
    /** a sound at (x, y, z) in the world (y: its height) */
    play(name, x, y, z, gain = 1) {
      const c = C(); if (!c || !S[name] || !sfx.oneShot) return false;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(gain)) return false;   // (never a non-finite AudioParam)
      if (name === 'carol' && rec.state === 'idle') loadCarol();
      const sample = name === 'carol' && rec.state === 'ready';
      const [prof, dur, o] = WHERE[name];
      const em = sfx.oneShot(prof, x, y, z, sample ? 7.2 : dur, { ...o, gain });
      if (!em) return false;
      AudioLog.sfx('wildlife: ' + name, { source: sample ? 'recorded' : 'synth', category: 'Wildlife' });
      cur = em.input;
      try {
        if (sample) carolSample(c.currentTime + 0.01, 1);
        else { S[name](c.currentTime + 0.01, 1); if (name === 'carol') rec.synth++; }
      } catch { /* never let a sound break the game */ } finally { cur = null; }
      return true;
    },
  };
}
