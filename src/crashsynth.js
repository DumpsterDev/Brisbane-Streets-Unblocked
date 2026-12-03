// Vehicle impact sounds, rendered sample by sample into a Float32Array (no WebAudio nodes, so the same code runs in
// node: tools/test_crashsound.mjs renders and measures them). src/audio.js turns a few renders per intensity tier into
// AudioBuffers once (lazily, then cached) and plays a random one through ONE BufferSource per crash. A recorded sample
// in assets/sounds (src/audio.js SFX_SAMPLES) takes a tier's place when it is listed and loads; these are the fallback.
//
//   crashSamples(I, seed, sr)  a car hitting something, I = 0..1 (light knock .. a 100 km/h hit):
//     thump      the body: a 60-95 Hz sine dropping to ~30 Hz + low noise, a 2 ms attack
//     crack      the first contact: a few ms of bright noise
//     crunch     sheet metal folding: 8-30 noise grains (clustered in the first 80-330 ms) exciting a bank of
//                inharmonic plate modes (ratios of a clamped plate, jittered per seed), soft-clipped for grit
//     ring       3-5 panel partials, 0.9-3.6 kHz, ringing 0.15-0.6 s under the crunch
//     glass      I > 0.5: a shatter burst and 12-40 tinkles (2.6-8 kHz pings) falling over ~0.8 s
//     debris     the rattle tail: 6-16 small clicks of bits landing, quieter as they go
//   scrapeLoop(seed, sr)       a 2 s seamless metal-on-concrete grind (stick-slip chatter through metal modes + hiss)
//   skidLoop(seed, sr)         a 2 s seamless tyre squeal (a wandering 700-1000 Hz tone + rubber noise)
// Each render is normalised to a 0.9 peak; the caller scales by intensity and distance.

/** mulberry32: a small seeded PRNG (each crash render gets its own seed: no two sound alike) */
export function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// RBJ band-pass (constant 0 dB peak) run over `src` into `dst` (added, times gain)
function bandpassAdd(src, dst, f, q, gain, sr, from = 0, to = src.length) {
  const w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr, al = Math.sin(w) / (2 * q), cw = Math.cos(w), a0 = 1 + al;
  const b0 = al / a0, b2 = -al / a0, a1 = -2 * cw / a0, a2 = (1 - al) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = from; i < to; i++) {
    const x = src[i], y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    dst[i] += y * gain;
  }
}
// a damped sinusoid added into out[s0 ..< s0 + m]: a rotating phasor (no sin / exp per sample)
function decaySine(out, s0, m, w, ph, amp, k) {
  const c = Math.cos(w), s = Math.sin(w);
  let x = Math.cos(ph) * amp, y = Math.sin(ph) * amp;
  const e = Math.min(out.length, s0 + m);
  for (let i = s0; i < e; i++) { out[i] += y; const nx = (x * c - y * s) * k; y = (x * s + y * c) * k; x = nx; }
}
function normalise(out, peak = 0.9) {
  let m = 0;
  for (let i = 0; i < out.length; i++) { const a = Math.abs(out[i]); if (a > m) m = a; }
  if (m > 1e-6) { const k = peak / m; for (let i = 0; i < out.length; i++) out[i] *= k; }
  return out;
}
function fadeEnds(out, sr, fin = 0.002, fout = 0.03) {
  const a = Math.min(out.length, Math.round(fin * sr)), b = Math.min(out.length, Math.round(fout * sr));
  for (let i = 0; i < a; i++) out[i] *= i / a;
  for (let i = 0; i < b; i++) out[out.length - 1 - i] *= i / b;
}
// the plate modes of a clamped steel panel (relative to its fundamental)
const PLATE = [1, 1.59, 2.14, 2.30, 2.65, 2.92, 3.16, 3.50, 4.15];

/** A crash, intensity I (0..1), as samples at rate sr. */
export function crashSamples(I = 0.6, seed = 1, sr = 44100) {
  I = Math.max(0, Math.min(1, I));
  const r = rng32(seed), R = (a, b) => a + r() * (b - a);
  const dur = 0.7 + 1.1 * I, n = Math.round(dur * sr);
  const out = new Float32Array(n);
  // --- thump (the body of the car taking the hit)
  {
    const f0 = R(85, 115) - 15 * I, f1 = R(44, 52), tau = 0.05 + 0.08 * I, amp = 0.3 + 0.2 * I;
    let ph = 0, lp = 0;
    const m = Math.min(n, Math.round((tau * 6) * sr)), kLP = 1 - Math.exp(-2 * Math.PI * 320 / sr);
    const kf = Math.exp(-1 / (0.07 * sr)), ke = Math.exp(-1 / (tau * sr)), kn = Math.exp(-1 / (0.05 * sr)), att = 0.002 * sr;
    let ef = 1, ee = 1, en = 1;
    for (let i = 0; i < m; i++) {
      ph += 2 * Math.PI * (f1 + (f0 - f1) * ef) / sr;
      lp += ((r() * 2 - 1) - lp) * kLP;                                // low noise: the bang of the panel
      out[i] += (Math.sin(ph) * 0.8 + lp * 3.2 * en) * ee * (i < att ? i / att : 1) * amp;
      ef *= kf; ee *= ke; en *= kn;
    }
  }
  // --- crack (first contact)
  {
    const m = Math.round(0.03 * sr), amp = 0.35 + 0.35 * I;
    let prev = 0;
    for (let i = 0; i < m; i++) { const w = r() * 2 - 1, hp = w - prev; prev = w; out[i] += hp * amp * Math.exp(-i / sr / (0.004 + 0.004 * I)); }
  }
  // --- crunch: grains of noise -> plate modes, then soft clip
  {
    const ex = new Float32Array(n);
    const span = 0.08 + 0.25 * I, grains = Math.round(8 + 22 * I);
    for (let g = 0; g < grains; g++) {
      const t0 = Math.min(span, -Math.log(1 - r() * 0.98) * span * 0.35), len = R(0.002, 0.012 + 0.01 * I);
      const a = R(0.35, 1) * Math.exp(-t0 / (span * 0.6)), s0 = Math.round(t0 * sr), m = Math.round(len * sr);
      for (let i = 0; i < m && s0 + i < n; i++) ex[s0 + i] += (r() * 2 - 1) * a * Math.sin(Math.PI * i / m);
    }
    // the excitation itself, a little: the tearing texture
    const crunch = new Float32Array(n), end = Math.min(n, Math.round((span + 0.04 + 0.35) * sr));   // (modes ring out well inside 0.35 s)
    bandpassAdd(ex, crunch, R(900, 1600), 0.7, 0.35, sr, 0, end);        // tearing: broad
    bandpassAdd(ex, crunch, R(2400, 3800), 1.2, 0.18, sr, 0, end);
    const f0 = R(190, 380) * (1.15 - 0.3 * I), modes = 6 + Math.round(3 * I);
    for (let k = 0; k < modes; k++) {                                   // the panels: plate modes, fairly damped
      const f = f0 * PLATE[k] * R(0.95, 1.05), q = R(4, 11);
      bandpassAdd(ex, crunch, f, q, R(0.6, 1) * (k < 3 ? 1.4 : 1) * 1.6 / Math.sqrt(1 + k * 0.3), sr, 0, end);
    }
    // normalised, then driven into a soft clip: the grit of metal folding (harder for a bigger hit)
    let pk = 0; for (let i = 0; i < end; i++) { const v = Math.abs(crunch[i]); if (v > pk) pk = v; }
    const drive = 2.2 + 2.2 * I, cm = Math.tanh(drive), g = pk > 0 ? 1 / pk : 0;
    for (let i = 0; i < end; i++) out[i] += Math.tanh(crunch[i] * g * drive) / cm * (0.75 + 0.2 * I);
  }
  // --- ring: panel partials
  {
    const parts = 3 + Math.round(2 * r());
    for (let k = 0; k < parts; k++) {
      const f = R(700, 3200), tau = R(0.05, 0.12 + 0.2 * I), amp = R(0.02, 0.05) * (0.6 + 0.6 * I), t0 = Math.round(R(0, 0.02) * sr);
      const m = Math.min(n - t0, Math.round(tau * 6 * sr)), w = 2 * Math.PI * f / sr, ph = r() * 6.28;
      decaySine(out, t0, m, w, ph, amp, Math.exp(-1 / (tau * sr)));
    }
  }
  // --- glass: a shatter, then tinkles falling
  if (I > 0.5) {
    const gk = Math.min(1, (I - 0.5) * 2.2);
    { // shatter burst: bright noise
      const m = Math.round(0.12 * sr), s0 = Math.round(R(0.005, 0.02) * sr);
      const shat = new Float32Array(m), wn = new Float32Array(m);
      for (let i = 0; i < m; i++) wn[i] = (r() * 2 - 1) * Math.exp(-i / sr / 0.035);
      bandpassAdd(wn, shat, R(4200, 6000), 0.8, 0.9, sr);
      bandpassAdd(wn, shat, R(7000, 9500), 1.2, 0.5, sr);
      for (let i = 0; i < m && s0 + i < n; i++) out[s0 + i] += shat[i] * 0.75 * gk;
    }
    const pings = Math.round(12 + 28 * gk);
    for (let k = 0; k < pings; k++) {
      const t0 = 0.03 + Math.min(0.85 * dur, -Math.log(1 - r() * 0.97) * 0.16), f = R(2600, 8000), tau = R(0.006, 0.035);
      const s0 = Math.round(t0 * sr), m = Math.min(n - s0, Math.round(tau * 7 * sr)), w = 2 * Math.PI * f / sr, w2 = w * R(1.5, 2.7);
      const amp = R(0.08, 0.32) * gk * Math.exp(-t0 / 0.5);
      const kd = Math.exp(-1 / (tau * sr));
      decaySine(out, s0, m, w, 0, amp, kd); decaySine(out, s0, m, w2, 0, amp * 0.4, kd);
    }
  }
  // --- debris rattle tail
  {
    const clicks = Math.round(6 + 10 * I), tail = 0.35 + 0.75 * I, from = Math.round(0.1 * sr);
    const ex = new Float32Array(n);
    for (let k = 0; k < clicks; k++) {
      const t0 = 0.1 + r() * tail, len = R(0.003, 0.014), s0 = Math.round(t0 * sr), m = Math.round(len * sr);
      const a = R(0.25, 0.8) * Math.exp(-(t0 - 0.1) / (tail * 0.7));
      for (let b = 0; b < (r() < 0.35 ? 2 : 1); b++) {               // (some bits bounce: a second, quieter click)
        const o = s0 + Math.round(b * R(0.03, 0.08) * sr);
        for (let i = 0; i < m && o + i < n; i++) ex[o + i] += (r() * 2 - 1) * a * (b ? 0.45 : 1) * (1 - i / m);
      }
    }
    bandpassAdd(ex, out, R(1700, 2600), 2.5, 0.75 * (0.5 + 0.5 * I), sr, from);
    bandpassAdd(ex, out, R(3200, 4800), 3, 0.4 * (0.5 + 0.5 * I), sr, from);
  }
  fadeEnds(out, sr, 0.0005, 0.04);
  return normalise(out, 0.9);
}

// a seamless loop: render len + xf seconds with `fill`, then crossfade the extra tail into the head
function seamless(len, xf, sr, fill) {
  const n = Math.round(len * sr), x = Math.round(xf * sr), tmp = new Float32Array(n + x);
  fill(tmp);
  const out = tmp.slice(0, n);
  for (let i = 0; i < x; i++) { const w = i / x; out[i] = out[i] * w + tmp[n + i] * (1 - w); }
  return normalise(out, 0.8);
}

/** A 2 s seamless metal scrape / grind loop. */
export function scrapeLoop(seed = 7, sr = 44100) {
  const r = rng32(seed), R = (a, b) => a + r() * (b - a);
  return seamless(2, 0.25, sr, buf => {
    const n = buf.length, ex = new Float32Array(n);
    // stick-slip: pulses at a jittering 35-80 Hz, each a short noise burst of random strength
    let t = 0;
    while (t < n) {
      const per = sr / R(35, 80), m = Math.round(per * R(0.25, 0.6)), a = R(0.2, 1) * (r() < 0.1 ? 1.8 : 1);
      for (let i = 0; i < m && t + i < n; i++) ex[t + i] += (r() * 2 - 1) * a * (1 - i / m);
      t += Math.round(per);
    }
    for (let i = 0; i < n; i++) ex[i] += (r() * 2 - 1) * 0.18;     // the continuous rasp under it
    const f0 = R(620, 980);
    for (let k = 0; k < 6; k++) bandpassAdd(ex, buf, f0 * PLATE[k + 1] * R(0.97, 1.03), R(10, 28), 1.2 / (1 + k * 0.3), sr);
    bandpassAdd(ex, buf, R(3500, 5200), 1.1, 0.5, sr);              // hiss
    bandpassAdd(ex, buf, R(180, 260), 1.5, 0.35, sr);               // the panel droning
  });
}

/** A 2 s seamless tyre squeal loop. */
export function skidLoop(seed = 3, sr = 44100) {
  const r = rng32(seed), R = (a, b) => a + r() * (b - a);
  return seamless(2, 0.25, sr, buf => {
    const n = buf.length, f0 = R(720, 980), wn = new Float32Array(n);
    let ph = 0, ph2 = 0, drift = 0, am = 1;
    for (let i = 0; i < n; i++) {
      drift += (r() * 2 - 1) * 0.004 - drift * 0.0004;               // a slow random walk in pitch
      am += ((0.75 + r() * 0.5) - am) * 0.002;                         // and loudness: the rubber chattering
      const f = f0 * (1 + Math.max(-0.08, Math.min(0.08, drift)) + 0.012 * Math.sin(i / sr * 2 * Math.PI * 7.3));
      ph += 2 * Math.PI * f / sr; ph2 += 2 * Math.PI * f * 2.01 / sr;
      buf[i] = (Math.sin(ph) * 0.55 + Math.sin(ph2) * 0.18) * am;
      wn[i] = r() * 2 - 1;
    }
    bandpassAdd(wn, buf, f0 * 1.6, 1.4, 0.35, sr);                    // the rubber on the road
    bandpassAdd(wn, buf, 2600, 1, 0.12, sr);
  });
}

/** loudness / spectrum measures for the test harness: rms dBFS, peak, and the energy share above / below a split */
export function measure(s, sr = 44100) {
  let e = 0, p = 0;
  for (let i = 0; i < s.length; i++) { e += s[i] * s[i]; p = Math.max(p, Math.abs(s[i])); }
  // crude band split: a one-pole lowpass at 300 Hz and a highpass at 3 kHz
  let lo = 0, hi = 0, l = 0, h = 0, prev = 0;
  const kl = 1 - Math.exp(-2 * Math.PI * 300 / sr), kh = Math.exp(-2 * Math.PI * 3000 / sr);
  for (let i = 0; i < s.length; i++) { l += (s[i] - l) * kl; lo += l * l; h = kh * (h + s[i] - prev); prev = s[i]; hi += h * h; }
  return { rms: 10 * Math.log10(e / s.length + 1e-12), peak: p, low: lo / (e || 1), high: hi / (e || 1), dur: s.length / sr };
}
