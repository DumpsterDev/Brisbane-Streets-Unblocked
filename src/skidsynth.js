// The player's tyre squeal (src/audio.js skid(level, burn, pitch)), synthesised live with Web Audio - no samples.
//   squeal  noise through four narrow, detuned band-pass resonances at ~1.2-2.9 kHz plus a faint triangle on the
//           lowest: the high, tonal whistle of rubber sliding. Two slow LFOs wobble its pitch (cents on every band) and a
//           fast one flutters its loudness (the tread chattering): both deepen with the slip.
//   scrub   for a burnout: low-passed noise (~420 Hz), a 95 Hz body and a 650 Hz grit band, chopped by a ~7-17 Hz
//           triangle (the spinning wheel's lumps) - the rough, rumbly half of a burnout.
// Pitch and brightness follow the slip / speed (pitch 0..1), the balance follows burn (0 a drift: sustained squeal;
// 1 a burnout: squeal over the spinning rumble). A slide starting gets a short attack (an overshoot and a glide up in
// pitch); letting go leaves a ~0.4 s tail that drops a little in pitch.
// The filter graph is built once, on the first skid, and reused; its sources (noise, oscillators) stop after
// SQUEAL.sleep s of silence (no audio-thread cost while you drive normally) and new ones are started into the same
// graph on the next skid. Works on any BaseAudioContext (an OfflineAudioContext renders the A/B demo: tools/test_drift).
// Call set(level, burn, pitch) every frame it is happening (the level is held SQUEAL.hold s), update() once a frame.

export const SQUEAL = Object.freeze({
  // [Hz, Q, weight]: narrow, deliberately not harmonic - real squeal is a few modes of the tread fighting each other
  bands: Object.freeze([[1180, 34, 1.0], [1565, 40, 0.8], [2140, 30, 0.62], [2890, 26, 0.42]]),
  gain: 0.5,           // the whole squeal at level 1 (the old loop peaked at 0.32 of a louder buffer)
  attack: 0.045,       // s to the start's overshoot
  overshoot: 1.3,
  release: 0.13,       // the tail's time constant (s): ~0.4 s to silence
  hold: 0.12,          // s a set() holds the level
  sleep: 1.5,          // s of silence before the sources stop
});

/** a seeded white-noise buffer (2 s, looped): one per squeal */
function noiseBuffer(C) {
  const n = Math.round(C.sampleRate * 2), b = C.createBuffer(1, n, C.sampleRate), d = b.getChannelData(0);
  let s = 0x2545f491;
  for (let i = 0; i < n; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; d[i] = ((s >>> 0) / 4294967296) * 2 - 1; }
  return b;
}

export function createSqueal(C, dest) {
  const B = SQUEAL.bands, f0 = B[0][0];
  const nbuf = noiseBuffer(C);
  const bq = (type, f, q) => { const x = C.createBiquadFilter(); x.type = type; x.frequency.value = f; x.Q.value = q; return x; };
  const gn = v => { const g = C.createGain(); g.gain.value = v; return g; };
  // ---- the graph (permanent)
  const out = gn(0); out.connect(dest);
  const tone = bq('lowpass', 6000, 0.5); tone.connect(out);         // brightness
  const flut = gn(1); flut.connect(tone);                              // loudness flutter (an LFO adds to its gain)
  const sq = gn(1); sq.connect(flut);                                  // the squeal's share
  const noiseIn = gn(1);                                               // every noise path starts here
  const bands = B.map(([f, q, w]) => {
    const bp = bq('bandpass', f, q), g = gn(w * Math.sqrt(q) * 0.55);  // (a narrow band of noise is quiet: sqrt(Q) evens it)
    noiseIn.connect(bp); bp.connect(g); g.connect(sq);
    return bp;
  });
  const oscG = gn(0.045); oscG.connect(sq);                            // a faint pure tone under the lowest mode
  const wob = gn(18); const wobSlow = gn(30);                          // pitch wobble depth (cents)
  for (const bp of bands) { wob.connect(bp.detune); wobSlow.connect(bp.detune); }
  const flutD = gn(0.15); flutD.connect(flut.gain);                    // flutter depth
  // the burnout's scrub
  const rum = gn(0), chop = gn(1); rum.connect(chop); chop.connect(out);
  const rlp = bq('lowpass', 420, 0.9), rbody = bq('bandpass', 95, 1.2), grit = bq('bandpass', 650, 3);
  const rlpG = gn(0.9), rbodyG = gn(1.6), gritG = gn(0.7);
  noiseIn.connect(rlp); rlp.connect(rlpG); rlpG.connect(rum);
  noiseIn.connect(rbody); rbody.connect(rbodyG); rbodyG.connect(rum);
  noiseIn.connect(grit); grit.connect(gritG); gritG.connect(rum);
  const spinD = gn(0.55); spinD.connect(chop.gain);                    // the wheel's lumps
  // ---- the sources (stopped while silent, new ones started into the graph)
  let src = null;
  const osc = (type, f, to) => { const o = C.createOscillator(); o.type = type; o.frequency.value = f; for (const t of to) o.connect(t); return o; };
  function wake(t) {
    if (src) return;
    const noise = C.createBufferSource(); noise.buffer = nbuf; noise.loop = true; noise.connect(noiseIn);
    src = {
      noise,
      tone: osc('triangle', f0, [oscG]),
      lfoA: osc('sine', 5.6, [wob]),          // vibrato-ish wobble
      lfoB: osc('sine', 1.35, [wobSlow]),     // slow drift
      lfoF: osc('sine', 17, [flutD]),         // tread flutter
      lfoS: osc('triangle', 11, [spinD]),     // wheel spin lumps
    };
    const off = Math.random() * 1.9;
    for (const k in src) k === 'noise' ? src[k].start(t, off) : src[k].start(t);
    stats.wakes++;
  }
  function sleep(t) {
    if (!src) return;
    for (const k in src) { try { src[k].stop(t); } catch { /* */ } src[k].disconnect(); }
    src = null; stats.sleeps++;
  }
  const st = { want: 0, burn: 0, pitch: 0.5, until: 0, shown: 0, quietT: 0, atkUntil: 0, lastNow: 0, aBurn: -1, aPitch: -1 };
  const stats = { wakes: 0, sleeps: 0, starts: 0 };
  const P = (p, v, t, tc) => p.setTargetAtTime(v, t, tc);
  /** the slide this frame: level 0..1, burn 0..1 (a burnout's share), pitch 0..1 (slip / wheel speed) */
  function set(level, burn = 0, pitch = 0.5, now = C.currentTime) {
    if (!(level > 0.01)) return;
    level = Math.min(1, level);
    st.want = Math.max(now < st.until ? st.want : 0, level);
    st.burn = Math.min(1, Math.max(0, burn)); st.pitch = Math.min(1.6, Math.max(0, pitch));   // (over 1: a bike's lighter tyre, src/drift.js BIKE_DRIFT)
    st.until = now + SQUEAL.hold;
  }
  /** once a frame: the levels go to the graph (eased; nothing scheduled when nothing changed) */
  function update(now = C.currentTime) {
    const dt = Math.max(0, Math.min(0.25, now - st.lastNow)); st.lastNow = now;
    const w = now < st.until ? st.want : 0;
    if (w === 0) {
      if (st.shown > 0) {                                              // let go: the tail, dropping a little in pitch
        out.gain.cancelScheduledValues(now); P(out.gain, 0, now, SQUEAL.release);
        for (let i = 0; i < bands.length; i++) P(bands[i].frequency, B[i][0] * (0.8 + 0.34 * st.pitch), now, 0.25);
        st.shown = 0; st.quietT = 0; st.aBurn = st.aPitch = -1;
      } else if (src && (st.quietT += dt) > SQUEAL.sleep) sleep(now);
      return;
    }
    const starting = st.shown === 0;
    if (starting) wake(now);
    const pf = 0.84 + 0.36 * st.pitch + 0.1 * w, burn = st.burn;
    const g = w * SQUEAL.gain;
    if (starting) {
      // the bite: a quick overshoot, a glide up into pitch
      stats.starts++;
      out.gain.cancelScheduledValues(now); out.gain.setValueAtTime(out.gain.value, now);
      out.gain.linearRampToValueAtTime(g * SQUEAL.overshoot, now + SQUEAL.attack);
      P(out.gain, g, now + SQUEAL.attack, 0.08);
      st.atkUntil = now + SQUEAL.attack + 0.05;
      for (let i = 0; i < bands.length; i++) { bands[i].frequency.cancelScheduledValues(now); bands[i].frequency.setValueAtTime(B[i][0] * pf * 0.9, now); }
    } else {
      // (nothing scheduled while the slide holds steady: a frame's change under 1% leaves the params alone)
      if (Math.abs(w - st.shown) < 0.01 && Math.abs(st.burn - st.aBurn) < 0.01 && Math.abs(st.pitch - st.aPitch) < 0.01) return;
      if (now > st.atkUntil) P(out.gain, g, now, w > st.shown ? 0.03 : 0.08);
    }
    st.aBurn = st.burn; st.aPitch = st.pitch;
    // drift: all squeal; burnout: the squeal a little lower and thinner over the scrub
    P(sq.gain, 1 - 0.45 * burn, now, 0.06);
    P(rum.gain, 0.06 * w + 0.95 * burn, now, 0.06);
    for (let i = 0; i < bands.length; i++) P(bands[i].frequency, B[i][0] * pf * (1 - 0.06 * burn), now, starting ? 0.05 : 0.08);
    if (src) { P(src.tone.frequency, f0 * pf, now, 0.08); P(src.lfoF.frequency, 11 + 14 * w, now, 0.1); P(src.lfoS.frequency, 6 + 11 * st.pitch, now, 0.1); }
    P(tone.frequency, 2600 + 8500 * Math.min(1, 0.25 + 0.75 * w) * (0.7 + 0.3 * st.pitch), now, 0.05);
    P(flutD.gain, 0.1 + 0.42 * w, now, 0.08);
    P(wob.gain, 10 + 30 * w, now, 0.1); P(wobSlow.gain, 20 + 35 * w, now, 0.1);
    st.shown = w; st.quietT = 0;
  }
  function dispose() { sleep(C.currentTime); out.disconnect(); }
  return { set, update, dispose, stats, get awake() { return !!src; }, get level() { return st.shown; }, out, nodes: { sq, rum, tone } };
}
