// Mission sound effects, synthesised on the game's WebAudio context (ctx.sfx.ctx / ctx.sfx.master) like audio.js:
// no downloads. Every call is a no-op until the game's audio has started (the Start button).
//   const A = createMissionAudio(sfx, () => player);  A.play('gulp', {x, z}); A.loop('rain', 0.6);
// With {x, z} a sound plays from that spot through the spatial layer (src/audio.js sfx.oneShot: distance law,
// air absorption, panning); fireworks also arrive late by their distance / 343 m/s. Without a position it is the
// player's own (sfx bus) or a UI blip (ui bus). Rain / wind beds go to the ambience bus.
// The audio play log (src/audiolog.js, F9): each sound played is logged as 'mission: <name>'.
import { AudioLog } from '../audiolog.js';

// positioned sounds: [spatial profile, seconds it lasts, height above ground (m), light-then-sound delay?, range overrides]
const WHERE = {
  boom: ['boom', 2.2, 140, true], boom_big: ['boom', 3, 170, true], crackle: ['boom', 1.4, 150, true],
  launch: ['sfx', 1.3, 5, true, { ref: 12, max: 1200 }], thunder: ['boom', 4, 400], thunder_close: ['boom', 4.2, 200],
  ibis: ['birds', 0.9, 1], magpie: ['birds', 1.2, 3], lager_hit: ['sfx', 0.4, 1], washboard: ['sfx', 0.4, 1], note: ['sfx', 0.6, 1], coin: ['sfx', 0.4, 1],
};
const WHERE_DEFAULT = ['sfx', 1.5, 1];
const AMBIENT = new Set(['thunder', 'thunder_close', 'hail', 'crackle', 'boom', 'boom_big', 'launch', 'cheer', 'ooh']);
const UI = new Set(['accept', 'pass', 'fail', 'click', 'objective', 'pickup']);

export function createMissionAudio(sfx, getListener) {
  const C = () => (sfx && sfx.ctx) || null;
  let cur = null;   // while a sound is being built: the destination (a spatial emitter's input, or the ui bus)
  const out = () => cur || (sfx && (sfx.bus?.sfx || sfx.master)) || (C() && C().destination);
  let white = null, brown = null;
  function buffers() {
    const c = C();
    if (!c || white) return;
    const len = c.sampleRate * 2;
    white = c.createBuffer(1, len, c.sampleRate); const w = white.getChannelData(0);
    for (let i = 0; i < len; i++) w[i] = Math.random() * 2 - 1;
    brown = c.createBuffer(1, len, c.sampleRate); const b = brown.getChannelData(0);
    let last = 0; for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; b[i] = last * 3.5; }
  }
  function env(g, t0, a, peak, dec) {
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + a + dec);
  }
  function tone(f, type, dur, vol, t0, slide, dest) {
    const c = C(); if (!c) return;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t0 + dur);
    env(g, t0, 0.006, vol, dur);
    o.connect(g).connect(dest || out()); o.start(t0); o.stop(t0 + dur + 0.05);
  }
  function noise(dur, vol, freq, type, t0, q = 1, dest, buf) {
    const c = C(); if (!c) return;
    buffers();
    const s = c.createBufferSource(); s.buffer = buf || white;
    const f = c.createBiquadFilter(); f.type = type || 'bandpass'; f.frequency.value = freq || 1000; f.Q.value = q;
    const g = c.createGain(); env(g, t0, 0.005, vol, dur);
    s.connect(f).connect(g).connect(dest || out()); s.start(t0, Math.random()); s.stop(t0 + dur + 0.05);
  }
  function sweep(dur, vol, f0, f1, t0, q = 3, attack = 0.1) {
    const c = C(); if (!c) return;
    buffers();
    const s = c.createBufferSource(); s.buffer = white;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = q; f.frequency.setValueAtTime(f0, t0); f.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    const g = c.createGain(); env(g, t0, attack, vol, dur);
    s.connect(f).connect(g).connect(out()); s.start(t0, Math.random()); s.stop(t0 + dur + attack + 0.05);
  }
  function vol(o) {
    if (!o || o.x === undefined) return 1;
    const L = getListener(); if (!L) return 1;
    const d = Math.hypot(o.x - L.x, o.z - L.z);
    return Math.max(0.06, Math.pow(Math.max(0, 1 - d / (o.range || 260)), 1.3));
  }
  const R = (a, b) => a + Math.random() * (b - a);

  const S = {
    gulp(t, v, o) { tone(o.big ? 150 : 190, 'sine', 0.13, 0.35 * v, t, 80); noise(0.1, 0.12 * v, 500, 'lowpass', t); if (o.big) { tone(170, 'sine', 0.12, 0.3 * v, t + 0.16, 85); } },
    splutter(t, v) { for (let k = 0; k < 6; k++) noise(0.06, 0.28 * v, R(900, 1600), 'bandpass', t + k * 0.05, 2); tone(220, 'sawtooth', 0.25, 0.05 * v, t, 120); },
    cheer(t, v) {
      sweep(1.4, 0.22 * v, 700, 1200, t, 0.6, 0.15);
      for (let k = 0; k < 5; k++) tone(R(380, 520), 'sawtooth', 0.45, 0.02 * v, t + R(0, 0.4), R(620, 820));
    },
    groan(t, v) { tone(170, 'sawtooth', 0.7, 0.05 * v, t, 105); sweep(0.8, 0.1 * v, 600, 300, t, 1, 0.1); },
    burp(t, v) { tone(95, 'sawtooth', 0.5, 0.14 * v, t, 70); tone(100, 'square', 0.45, 0.04 * v, t + 0.03, 65); noise(0.4, 0.1 * v, 300, 'lowpass', t); },
    bell(t, v) { for (let k = 0; k < 3; k++) { tone(1240, 'sine', 0.9, 0.16 * v, t + k * 0.28); tone(2480, 'sine', 0.5, 0.05 * v, t + k * 0.28); tone(3300, 'sine', 0.25, 0.03 * v, t + k * 0.28); } },
    hic(t, v) { tone(620, 'sine', 0.07, 0.12 * v, t, 1100); },
    kick(t, v) { tone(130, 'sine', 0.14, 0.5 * v, t, 50); noise(0.05, 0.3 * v, 1800, 'bandpass', t, 1.5); },
    post(t, v) { for (const f of [520, 1170, 1780, 2600]) tone(f, 'sine', 0.8, 0.08 * v, t); noise(0.05, 0.2 * v, 3000, 'bandpass', t, 2); },
    thud(t, v) { tone(95, 'sine', 0.12, 0.4 * v, t, 55); noise(0.06, 0.15 * v, 400, 'lowpass', t); },
    magpie(t, v) {                      // the magpie's warble: fluty glides up and down
      const notes = [880, 1320, 990, 1480, 1175, 1760, 1320, 990];
      notes.forEach((f, i) => tone(f, 'sine', 0.12, 0.09 * v, t + i * 0.085, f * R(0.8, 1.25)));
    },
    clack(t, v) { noise(0.02, 0.5 * v, 3400, 'bandpass', t, 5); noise(0.02, 0.45 * v, 3000, 'bandpass', t + 0.08, 5); },
    peck(t, v) { noise(0.05, 0.4 * v, 2500, 'bandpass', t, 3); tone(900, 'square', 0.05, 0.08 * v, t, 500); },
    clonk(t, v) { tone(420, 'square', 0.09, 0.12 * v, t, 300); noise(0.08, 0.3 * v, 1100, 'bandpass', t, 2); },
    cage(t, v) { noise(0.12, 0.3 * v, 800, 'bandpass', t, 2); tone(310, 'triangle', 0.3, 0.1 * v, t, 260); noise(0.08, 0.25 * v, 1400, 'bandpass', t + 0.15, 3); },
    splat(t, v) { noise(0.28, 0.4 * v, 450, 'lowpass', t, 1); tone(180, 'sine', 0.15, 0.15 * v, t, 60); },
    pickup(t, v) { tone(880, 'triangle', 0.12, 0.13 * v, t); tone(1320, 'triangle', 0.2, 0.13 * v, t + 0.09); },
    launch(t, v) { sweep(0.9, 0.05 * v, 900, 3200, t, 6, 0.05); tone(1400, 'sine', 0.8, 0.012 * v, t, 2800); },
    boom(t, v) { noise(1.0, 0.45 * v, 260, 'lowpass', t, 0.8, null, brown); tone(58, 'sine', 0.6, 0.3 * v, t, 38); noise(0.08, 0.2 * v, 2500, 'bandpass', t, 1); },
    boom_big(t, v) { noise(1.7, 0.7 * v, 220, 'lowpass', t, 0.8, null, brown); tone(46, 'sine', 1.1, 0.45 * v, t, 30); noise(0.12, 0.3 * v, 2000, 'bandpass', t, 1); },
    crackle(t, v) { for (let k = 0; k < 16; k++) noise(0.02, R(0.08, 0.2) * v, R(2500, 6000), 'bandpass', t + R(0, 0.9), 4); },
    ooh(t, v, o) {                      // crowd "OOOOH": a swell of low vowels
      const s = o.small ? 0.35 : 1;
      for (let k = 0; k < 6; k++) tone(R(170, 260), 'sawtooth', 1.1, 0.018 * v * s, t + R(0, 0.12), R(150, 230));
      sweep(1.2, 0.08 * v * s, 450, 380, t, 3, 0.25);
    },
    thunder(t, v) { noise(3.2, 0.55 * v, 180, 'lowpass', t + 0.05, 0.7, null, brown); noise(2.2, 0.35 * v, 90, 'lowpass', t + 0.6, 0.7, null, brown); },
    thunder_close(t, v) { noise(0.18, 0.7 * v, 3500, 'highpass', t, 0.5); noise(0.4, 0.6 * v, 900, 'lowpass', t, 0.8); noise(3.5, 0.8 * v, 150, 'lowpass', t + 0.1, 0.7, null, brown); },
    hail(t, v) { for (let k = 0; k < 7; k++) noise(0.015, R(0.1, 0.25) * v, R(3000, 7000), 'bandpass', t + R(0, 0.25), 6); },
    doors(t, v) { noise(0.7, 0.18 * v, 4200, 'highpass', t, 0.7); tone(1200, 'sine', 0.2, 0.05 * v, t + 0.05); },
    ding(t, v) { tone(1560, 'sine', 0.45, 0.14 * v, t); tone(1960, 'sine', 0.35, 0.08 * v, t + 0.02); },
    click(t, v) { noise(0.012, 0.25 * v, 4000, 'bandpass', t, 4); },
    shutter(t, v) { noise(0.02, 0.4 * v, 3000, 'bandpass', t, 3); noise(0.03, 0.35 * v, 2200, 'bandpass', t + 0.07, 3); },
    coin(t, v) { tone(1320, 'square', 0.08, 0.04 * v, t); tone(1760, 'square', 0.15, 0.04 * v, t + 0.07); },
    note(t, v) { noise(0.15, 0.1 * v, 2500, 'bandpass', t, 1); tone(1320, 'square', 0.08, 0.05 * v, t + 0.1); tone(1760, 'square', 0.2, 0.05 * v, t + 0.17); },
    lager_hit(t, v) {                   // stick on the pavement + a shiver of bottle caps
      tone(110, 'sine', 0.1, 0.22 * v, t, 60);
      for (let k = 0; k < 8; k++) tone(R(3000, 6500), 'triangle', 0.05, 0.02 * v, t + R(0, 0.09));
      noise(0.14, 0.12 * v, 5200, 'bandpass', t, 3);
    },
    washboard(t, v) { for (let k = 0; k < 3; k++) noise(0.05, 0.1 * v, 2600, 'bandpass', t + k * 0.06, 4); },
    lagerphone_start(t, v) { for (let k = 0; k < 4; k++) noise(0.02, 0.35 * v, 2800, 'bandpass', t + k * 0.58, 4); },
    clap(t, v, o) { noise(0.06, (o.off ? 0.12 : 0.3) * v, o.off ? 900 : 1600, 'bandpass', t, 1); },
    whoosh(t, v) { noise(0.2, 0.18 * v, 2500, 'bandpass', t, 0.8); },
    punch(t, v) { noise(0.12, 0.5 * v, 700, 'lowpass', t); tone(90, 'sine', 0.15, 0.5 * v, t, 50); },
    hurt(t, v) { noise(0.2, 0.4 * v, 400, 'lowpass', t); tone(140, 'square', 0.12, 0.06 * v, t, 70); },
    objective(t, v) { [523, 659, 784, 1047].forEach((f, i) => tone(f, 'triangle', 0.25, 0.12 * v, t + i * 0.09)); },
    ibis(t, v, o) { const q = o.quiet ? 0.4 : 1; for (let k = 0; k < 3; k++) { noise(0.12, 0.12 * v * q, R(550, 800), 'bandpass', t + k * 0.16, 6); tone(320, 'sawtooth', 0.1, 0.03 * v * q, t + k * 0.16, 250); } },
    accept(t, v) { tone(660, 'triangle', 0.12, 0.12 * v, t); tone(990, 'triangle', 0.18, 0.12 * v, t + 0.1); },
    pass(t, v) { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 'square', i === 4 ? 0.5 : 0.14, 0.05 * v, t + i * 0.1)); [262, 392].forEach(f => tone(f, 'triangle', 0.8, 0.07 * v, t + 0.4)); },
    fail(t, v) { [392, 370, 349, 262].forEach((f, i) => tone(f, 'sawtooth', i === 3 ? 0.8 : 0.28, 0.05 * v, t + i * 0.3, i === 3 ? 180 : undefined)); },
  };

  // looping beds (rain, wind): created on demand, gain follows loop(name, level)
  const loops = new Map();
  function loop(name, level) {
    const c = C(); if (!c) return;
    buffers();
    let L = loops.get(name);
    if (!L) {
      if (level <= 0) return;
      const s = c.createBufferSource(); s.buffer = name === 'wind' ? brown : white; s.loop = true;
      const f = c.createBiquadFilter();
      if (name === 'rain') { f.type = 'highpass'; f.frequency.value = 1400; } else { f.type = 'lowpass'; f.frequency.value = 500; }
      const g = c.createGain(); g.gain.value = 0;
      s.connect(f).connect(g).connect((sfx && sfx.bus?.ambience) || out()); s.start();
      L = { s, g, f }; loops.set(name, L);
      AudioLog.play({ kind: 'ambient', key: 'mission: ' + name + ' (loop)', source: 'synth', category: 'Missions' });
    }
    L.g.gain.setTargetAtTime(Math.max(0, level) * (name === 'rain' ? 0.16 : 0.35), c.currentTime, 0.4);
    if (name === 'wind') L.f.frequency.setTargetAtTime(300 + level * 500, c.currentTime, 0.5);
  }
  function stopLoops() {
    const c = C();
    for (const [k, L] of loops) { try { L.g.gain.setTargetAtTime(0, c.currentTime, 0.3); L.s.stop(c.currentTime + 1.5); } catch { /* already stopped */ } loops.delete(k); }
  }

  return {
    play(name, o = {}) {
      const c = C(); if (!c) return;
      buffers();
      const f = S[name];
      if (!f) { if (sfx && typeof sfx[name] === 'function') sfx[name](); return; }
      let t = c.currentTime + (o.delay || 0);
      if (o.x !== undefined && sfx && sfx.oneShot) {            // from that spot in the world
        const w = WHERE[name] || WHERE_DEFAULT, L = getListener();
        const y = o.y ?? ((sfx._gy ? sfx._gy(o.x, o.z) : 0) + w[2]);
        const prop = w[3] && L ? Math.min(2.5, Math.hypot(o.x - L.x, y - (L.y || 0), o.z - L.z) / 343) : 0;
        const em = sfx.oneShot(w[0], o.x, y, o.z, (o.delay || 0) + prop + w[1], w[4] || null);
        if (!em) return;                                          // out of earshot
        AudioLog.sfx('mission: ' + name, { kind: AMBIENT.has(name) ? 'ambient' : 'sfx', category: 'Missions' });
        t += prop;
        cur = em.input;
        try { f(t, 1, o); } catch (e) { /* never let a sound break the game */ } finally { cur = null; }
        return;
      }
      cur = UI.has(name) && sfx && sfx.bus?.ui ? sfx.bus.ui : null;
      AudioLog.sfx('mission: ' + name, { kind: AMBIENT.has(name) ? 'ambient' : 'sfx', category: 'Missions' });
      try { f(t, vol(o), o); } catch (e) { /* never let a sound break the game */ } finally { cur = null; }
    },
    loop, stopLoops,
    names: Object.keys(S),
  };
}
