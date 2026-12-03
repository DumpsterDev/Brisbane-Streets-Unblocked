// Busker music, made up on the spot (src/streetlife/buskers.js): nothing recorded, nothing copyrighted - every song is
// generated from scratch by the code here, in the game's own WebAudio (src/audio.js), through a positional emitter at
// the busker (the 'sfx' profile with its own range: clear at 5 m, faint at 35, gone by ~48; walls in between muffle it).
//   GUITAR  a plucked string (Karplus-Strong: a noise burst in a damped delay line, one short buffer per note, cached),
//           strummed (down / up across 5-6 strings, 8-15 ms apart) or fingerpicked (bass then arpeggio) through
//           chord progressions built from scale degrees in a random key and tempo, verse and chorus, 16-24 bars, through
//           a soft body resonance. Then a break for the patter, then a new song.
//   DIDGERIDOO  a drone at 62-78 Hz (two detuned sawtooths) through a lowpass and two vocal-tract formants that move
//           in rhythmic patterns (the "wah-wah" of the mouth), accents, a circular-breath snort now and then, and the odd
//           overblown "toot" a tenth up.
// API: createMusic(sfx) -> { song(kind, rng) -> a new song, play(b, dt) (call every step while near: schedules the next
// ~0.4 s on the audio clock), stop(b) }. b: { x, z, y, kind, song, em } (the emitter is kept on b).
import { AudioLog } from '../audiolog.js';   // the audio play log (F9): each song once, as 'busker: ...'
const SR = 22050;
const NOTE = m => 440 * Math.pow(2, (m - 69) / 12);

const stepDur = S => (S.kind === 'didge' ? 60 / S.bpm / 4 : 60 / S.bpm / 2);
// (a song's own deterministic draws, from its bar and step: S.det(bar, step, k) -> [0, 1); one stream per step)
function detOf(S) { let k = 0; const b = S.bar, st = S.step; return () => S.det(b, st, k++); }
export function createMusic(sfx) {
  const cache = new Map();
  function pluck(C, midi) {
    const k = midi | 0;
    if (cache.has(k)) return cache.get(k);
    const f = NOTE(k), dur = k < 48 ? 2.2 : 1.6, n = Math.floor(SR * dur), buf = C.createBuffer(1, n, SR), d = buf.getChannelData(0);
    const N = Math.max(2, Math.round(SR / f)), ring = new Float32Array(N);
    let prev = 0;
    for (let i = 0; i < N; i++) { const w = Math.random() * 2 - 1; prev = prev * 0.45 + w * 0.55; ring[i] = prev; }   // a soft pick
    const damp = k < 50 ? 0.9975 : k < 60 ? 0.9962 : 0.994;
    let idx = 0;
    for (let i = 0; i < n; i++) {
      const a = ring[idx], b = ring[(idx + 1) % N];
      ring[idx] = (a + b) * 0.5 * damp;
      d[i] = a;
      idx = (idx + 1) % N;
    }
    for (let i = 0; i < 256 && i < n; i++) d[n - 1 - i] *= i / 256;
    cache.set(k, buf);
    return buf;
  }
  // ---------------------------------------------------------------- songs
  const KEYS = [40, 43, 45, 47, 38];                          // E, G, A, B, D (guitar-friendly) as the low root
  const PROGS = [
    [[0, 'M'], [7, 'M'], [9, 'm'], [5, 'M']], [[0, 'M'], [5, 'M'], [7, 'M'], [5, 'M']], [[9, 'm'], [5, 'M'], [0, 'M'], [7, 'M']],
    [[0, 'M'], [9, 'm'], [5, 'M'], [7, 'M']], [[0, 'M'], [4, 'm'], [5, 'M'], [7, 'M']], [[2, 'm'], [7, 'M'], [0, 'M'], [0, 'M']],
    [[0, 'M'], [0, 'M'], [5, 'M'], [7, 'M']], [[5, 'M'], [7, 'M'], [9, 'm'], [9, 'm']], [[0, 'M'], [10, 'M'], [5, 'M'], [0, 'M']],
  ];
  const STRUMS = ['D.DU.UDU', 'D.D.DUDU', 'D..UDUDU', 'D.DUD.DU', 'DUDUDUDU'];
  /** chord notes (MIDI), guitar-like: the root low, then chord tones stacked up to ~E4/G4 */
  function voicing(key, deg, q) {
    let root = key + deg; while (root > 52) root -= 12; while (root < 40) root += 12;
    const tones = q === 'm' ? [0, 3, 7] : [0, 4, 7], out = [root];
    let m = root;
    while (out.length < 6) {
      let next = null;
      for (let s = m + 3; s <= m + 8; s++) if (tones.includes(((s - root) % 12 + 12) % 12)) { next = s; break; }
      if (next === null || next > 67) break;
      out.push(next); m = next;
    }
    return out;
  }
  function song(kind, rng = Math.random) {
    const pick = a => a[Math.floor(rng() * a.length) % a.length];
    if (kind === 'didge') {
      return { kind, f0: 62 + rng() * 16, bpm: 96 + Math.floor(rng() * 36), bars: 16 + Math.floor(rng() * 10), bar: 0, step: 0, next: 0,
        pat: Array.from({ length: 16 }, () => (rng() < 0.45 ? 1 : 0)), toot: 0.06 + rng() * 0.08 };
    }
    const key = pick(KEYS), verse = pick(PROGS), chorus = rng() < 0.7 ? pick(PROGS) : verse;
    const parts = [];
    for (const p of [verse, verse, chorus, verse, chorus, chorus]) for (const c of p) parts.push(c);
    const bars = Math.min(parts.length, 16 + Math.floor(rng() * 9));
    return { kind, key, parts: parts.slice(0, bars), bars, bpm: 82 + Math.floor(rng() * 36), style: rng() < 0.65 ? 'strum' : 'pick',
      strum: pick(STRUMS), bar: 0, step: 0, next: 0, swing: rng() < 0.3 ? 0.12 : 0 };
  }
  // ---------------------------------------------------------------- the emitter at the busker
  function emitter(b) {
    if (b.em && b.em.active) return b.em;
    if (b.drone) { try { for (const o of b.drone.osc) o.stop(); } catch { /* ended */ } b.drone = null; }   // (the old emitter was taken: start clean)
    const y = (b.y ?? 0) + (b.kind === 'didge' ? 0.7 : 1.1);
    b.em = sfx.oneShot ? sfx.oneShot('sfx', b.x, y, b.z, 3600, { ref: 3.5, max: 48, gain: b.kind === 'didge' ? 0.62 : 0.5, tag: 'busker' }) : null;
    if (!b.em) return null;
    const C = sfx.ctx;
    // the guitar's body: a warm resonance; the didge: straight in
    if (b.kind === 'guitar') {
      const body = C.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = 180; body.Q.value = 1.1; body.gain.value = 5;
      const top = C.createBiquadFilter(); top.type = 'lowpass'; top.frequency.value = 4200;
      body.connect(top).connect(b.em.input);
      b.dest = body;
    } else b.dest = b.em.input;
    return b.em;
  }
  function stop(b) {
    if (b.drone) { try { for (const o of b.drone.osc) o.stop(); } catch { /* ended */ } b.drone = null; }
    if (b.em) { sfx.releaseEmitter?.(b.em, 0.4); b.em = null; }
    b.dest = null;
  }
  // ---------------------------------------------------------------- guitar
  function strumAt(C, dest, notes, t, dir, vel, rnd = Math.random) {
    const order = dir === 'U' ? notes.slice(1).reverse().slice(0, 4) : notes;   // up-strums: the top strings only
    const gap = 0.008 + rnd() * 0.007;
    order.forEach((m, i) => {
      const s = C.createBufferSource(); s.buffer = pluck(C, m);
      const g = C.createGain(), at = t + i * gap, v = vel * (dir === 'U' ? 0.6 : 1) * (0.85 + rnd() * 0.3) * (m < 48 ? 1.1 : 0.85);
      g.gain.setValueAtTime(v * 0.17, at); g.gain.setTargetAtTime(0, at + 0.55 + rnd() * 0.2, 0.18);
      s.connect(g).connect(dest); s.start(at); s.stop(at + 1.4);
    });
  }
  function noteAt(C, dest, m, t, vel, ring = 0.9) {
    const s = C.createBufferSource(); s.buffer = pluck(C, m);
    const g = C.createGain(); g.gain.setValueAtTime(vel * 0.2, t); g.gain.setTargetAtTime(0, t + ring, 0.2);
    s.connect(g).connect(dest); s.start(t); s.stop(t + ring + 0.9);
  }
  function guitarStep(C, b, S, t) {
    const eighth = 60 / S.bpm / 2, c = S.parts[S.bar % S.parts.length], notes = voicing(S.key, c[0], c[1]);
    const i = S.step;
    if (S.style === 'strum') {
      const ch = S.strum[i];
      if (ch === 'D' || ch === 'U') strumAt(C, b.dest, notes, t + (i % 2 ? S.swing * eighth : 0), ch, i === 0 ? 1.15 : i % 2 ? 0.8 : 1, S.det ? detOf(S) : Math.random);
    } else {
      // fingerpicking: the bass on 1 and 5 (alternating), chord tones climbing and falling over the bar
      const up = notes.slice(2), seq = [0, up[0], up[1], up[2] ?? up[1], 1, up[2] ?? up[0], up[1], up[0]];
      const m = seq[i] === 0 ? notes[0] : seq[i] === 1 ? notes[1] : seq[i];
      if (m !== undefined) noteAt(C, b.dest, m, t + (i % 2 ? S.swing * eighth : 0), i === 0 ? 1.2 : 0.85, i % 4 === 0 ? 1.4 : 0.8);
    }
    S.step = (S.step + 1) % 8;
    if (S.step === 0) S.bar++;
    return eighth;
  }
  // ---------------------------------------------------------------- didgeridoo
  function droneStart(C, b, S) {
    const t = C.currentTime;
    const o1 = C.createOscillator(), o2 = C.createOscillator(), o3 = C.createOscillator();
    o1.type = 'sawtooth'; o2.type = 'sawtooth'; o3.type = 'sine';
    o1.frequency.value = S.f0; o2.frequency.value = S.f0 * 1.004; o3.frequency.value = S.f0 * 2.55;
    const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 2;
    const f1 = C.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 450; f1.Q.value = 6;
    const f2 = C.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 1300; f2.Q.value = 8;
    const g1 = C.createGain(), g2 = C.createGain(), dry = C.createGain(), amp = C.createGain(), toot = C.createGain();
    g1.gain.value = 0.9; g2.gain.value = 0.5; dry.gain.value = 0.45; amp.gain.setValueAtTime(0, t); amp.gain.linearRampToValueAtTime(0.3, t + 0.6); toot.gain.value = 0;
    o1.connect(lp); o2.connect(lp); lp.connect(dry); lp.connect(f1); lp.connect(f2);
    f1.connect(g1); f2.connect(g2); dry.connect(amp); g1.connect(amp); g2.connect(amp); amp.connect(b.dest);
    o3.connect(toot).connect(amp);
    o1.start(t); o2.start(t); o3.start(t);
    b.drone = { osc: [o1, o2, o3], f1, f2, amp, toot, lp };
  }
  function didgeStep(C, b, S, t) {
    if (!b.drone) droneStart(C, b, S);
    const D = b.drone, six = 60 / S.bpm / 4, i = S.step, hit = S.pat[i], rnd = S.det ? detOf(S) : Math.random;
    // the mouth: formants up on the accents ("wah"), down between ("ooh")
    D.f1.frequency.setTargetAtTime(hit ? 640 + rnd() * 120 : 330 + rnd() * 60, t, 0.025);
    D.f2.frequency.setTargetAtTime(hit ? 1650 + rnd() * 200 : 950 + rnd() * 100, t, 0.03);
    D.amp.gain.setTargetAtTime(hit ? 0.36 : 0.26, t, 0.02);
    // a snort of circular breath at the end of every second bar
    if (i === 15 && S.bar % 2 === 1) {
      D.amp.gain.setTargetAtTime(0.08, t, 0.02); D.amp.gain.setTargetAtTime(0.3, t + six * 0.8, 0.04);
      if (sfx.noise) sfx.noise(0.12, 0.05, 900, 'bandpass', t, 1.4, b.dest);
    }
    // the odd overblown toot
    if (i % 4 === 0 && rnd() < S.toot) { D.toot.gain.setTargetAtTime(0.22, t, 0.02); D.toot.gain.setTargetAtTime(0, t + six * 2.5, 0.06); }
    S.step = (S.step + 1) % 16;
    if (S.step === 0) S.bar++;
    return six;
  }
  /** keep busker b's song going (call every step while the player is in earshot); false when the song has ended */
  function play(b) {
    const C = sfx.ctx;
    if (!C || !b.song) return true;
    if (!emitter(b)) return true;
    const S = b.song;
    if (!S.logged) {                                     // the audio play log (F9): each song once, when you first hear it
      S.logged = true;
      AudioLog.play({ kind: 'music', key: S.kind === 'didge' ? 'busker: didgeridoo' : `busker: guitar (${S.style})`, source: 'synth', category: 'Buskers',
        note: S.kind === 'didge' ? `${S.bpm} bpm` : `${S.bpm} bpm, ${S.bars} bars` });
    }
    if (S.bar >= S.bars) { stop(b); return false; }
    if (S.next < C.currentTime) S.next = C.currentTime + 0.05;              // (a gap: the tab was away, or we just started)
    let n = 0;
    while (S.next < C.currentTime + 0.4 && S.bar < S.bars && n++ < 32) S.next += (S.kind === 'didge' ? didgeStep : guitarStep)(C, b, S, S.next);
    return true;
  }
  /** online (src/streetlife/buskers.js, SHARED_WORLD 4.3): put song S at e seconds in - the next step to play and when,
   *  on the audio clock - so every screen near a busker is on the same bar of the same song (the room's start tick) */
  function seek(S, e) {
    const C = sfx.ctx; if (!C) return;
    const sd = stepDur(S), spb = S.kind === 'didge' ? 16 : 8, idx = Math.max(0, Math.ceil(e / sd - 1e-9));
    S.bar = Math.floor(idx / spb); S.step = idx % spb; S.next = C.currentTime + (idx * sd - e);
  }
  /** how far (s) the song's scheduler is ahead of where e says it should be (+ late, - early) */
  function drift(S, e) {
    const C = sfx.ctx; if (!C || !S.next) return 0;
    const spb = S.kind === 'didge' ? 16 : 8, idx = S.bar * spb + S.step;
    return (S.next - C.currentTime) - (idx * stepDur(S) - e);
  }
  return { song, play, stop, voicing, pluck, seek, drift, stepDur };
}
