// The city trains' sound (stage 1, solo game, 2026-11-01; README section 7 C and the research's TRAINS.md 4): synthesised
// (WebAudio through src/audio.js's emitters), plus the announcements of src/rail/lines.js, plus (the owner, 2026-11-06) five
// recorded clips cut from the recording they supplied (tools/rail/cut_train_audio.py, RAIL_CLIPS below).
//
// The owner's moments, each worked out every step from the trip and the service's clock (online the room's: every screen, the
// same moment; a screen that comes near late starts a clip part way through):
//   coming in   the horn as the cab nears the platform (hornBefore), once an arrival: as far as hornR, heard faintly inside;
//               the arriving clip, ending as it stops, from the train, within clipR (inside: muffled);
//               aboard only, "Now arriving at <name> station..." nowLead s before it stops
//   stopped     the beep, then "<name> station, mind the gap.": aboard, or on the platform beside it (doorsR, the voice voiceR)
//   doors       at DOORT.warn: "Doors closing, please stand clear.", then every open door closes by itself (doors.js)
//   leaving     the leaving clip as it pulls out, from the train, within clipR (inside: muffled)
// Under a recorded clip the synthesised whine and rolling noise drop away. A clip that hasn't loaded falls back to the synthesised
// horn, chime and bells, or to nothing: the sound is never waited for. Far away, nobody near, or a train under the ground you
// are standing on: no clip at all. The clips load (bounded queue, decoded lighter on a phone) when you come within loadR of a
// train or a station and are let go clipHold s after you've left.
//
//   const ra = createRailAudio({ sfx, net, svc, camera, lines, aboard, profile, listener })
//   ra.update(dt, events)        once per simulateStep after svc.step (the same events)
//   ra.horn(trip, dur)           the two-tone horn (src/rail/hazard.js calls it through ctx.horn)
//   ra.stats, ra.voices(), ra.clipMB(), ra.dispose()
//   ra.onSound = fn(kind, trip id, station, service clock, 'aboard' | 'outside', played)   (tests: what triggered, when)
// Per train near you (the 2 nearest drawn within 260 m, and always the one you're aboard): one long emitter of the
// `profile` ('train', added to src/audio.js by D; an unknown profile falls back to 'sfx') following the car nearest the
// camera, holding
//   - the MITRAC traction whine: a sawtooth through a band-pass rising from 0 to 60 km/h (louder pulling away, a
//     falling whine braking, fading out above 60 km/h), and the transformer hum at a stand;
//   - the rolling noise (a low-passed hiss rising with speed) and, on the Merivale Bridge's river span, the hollow
//     steel rumble;
//   - the flange squeal: a narrow band of noise near 3.8 kHz on the tight curves (radius under 250 m between 2 and
//     20 m/s: the Roma St throat and the Merivale / South Brisbane approaches - net.js measured);
// and one-shots: the air-brake hiss as it stops (a big one after an emergency stop), the compressor's thumps now and then
// at a stand, the neutral-section pop (a clunk and a dip in the hum) at the Merivale span, the rail joints' double knock, the air conditioning aboard; the doors: the release's click and
// two-tone chime, the plug doors' air, rollers and stop, the thunk home, the lock, three pips and a thump when someone holds one, a platform whistle where there's staff (src/rail/doors.js has
// the moments, the events are the room's clock's). Aboard it also says where the
// train goes as it pulls out, and the guard's PA (late, held, the emergency stop); on a platform the next train's call
// ~60 s out. Nothing is built before sfx.ctx exists (the Start click); stats.sounds counts what was wanted either way.
import { pathAt } from './net.js';
import { RAIL_LINES, partOfDay, slug } from './lines.js';
import { DOORT, doorTimes, recycling } from './doors.js';
import { STATION_MODELS } from './stationdata.js';
import { BoundedTaskQueue } from '../memory/queue.js';

/** the guards whose PA takes there are (assets/sounds/rail_guard/guard_<name>_<L|R>.mp3): a trip has one of them */
export const GUARD_PA = Object.freeze(['sadachbia', 'algenib', 'orus', 'fenrir', 'charon', 'au-concierge-7', 'au-podcaster-5']);
export const RAIL_AUDIO = Object.freeze({
  voices: 2, range: 260, platformR: 120, doorsR: 70, squealR: 250, squealV: [2, 20], whineTop: 60 / 3.6,
  platformCall: 60,
  yellow: [6, 16], yellowR: 70,   // s before a train arrives at the platform beside you: "Please stand behind the yellow line" (m)
  nowLead: 13,          // s before it stops: "Now arriving at ..." (the longest take is 10.2 s: done before the stop and the beep)
  guardLead: 29,        // s before it stops: the guard on a loud cheap PA, "Doors will open on the LEFT-HAND SIDE!" (the takes are 7.3-11.4 s: done before "Now arriving")
  hornBefore: 25,       // m before the platform's first end the cab is when the horn sounds (ESTIMATED: QR's rules have it for people near the line, not at every platform; the owner asked for it on approach)
  hornR: 450, clipR: 200, loadR: 260, clipHold: 60,   // m the horn carries, m the arriving and leaving clips are played within, m from a train or a station the clips load, s they stay after
  phoneRate: 22050,     // Hz a phone decodes the clips to (mono: 3.6 MB for all five, about half of what the context's rate holds)
  synthUnderClip: 0.15, // what is left of the whine and the rolling noise under a clip
  insideCut: 700, insideGain: 0.6, insideHorn: 0.35,   // aboard, the clips through the car's body (Hz, gain); the horn on the roof
  voiceR: 50,           // m on the platform the train's outside speakers carry "mind the gap" and "doors closing"
});
// the recorded clips (tools/rail/cut_train_audio.py). gain: ESTIMATED, by measured level against the synthesised sounds; nobody has listened yet. Change it here, never in the files
export const RAIL_CLIPS = Object.freeze({
  arriving: Object.freeze({ url: 'assets/sounds/train_arriving.mp3', dur: 18, gain: 2.2 }),
  horn: Object.freeze({ url: 'assets/sounds/train_horn.mp3', dur: 4, gain: 0.8 }),
  beep: Object.freeze({ url: 'assets/sounds/train_stop_beep.mp3', dur: 2, gain: 1.5 }),
  leaving: Object.freeze({ url: 'assets/sounds/train_leaving.mp3', dur: 16, gain: 2.2 }),
});
const CL = RAIL_CLIPS, CLIP_NAMES = Object.keys(RAIL_CLIPS);
const PITS = Object.values(STATION_MODELS).filter(M => M.pit).map(M => ({ A: M.frame.A, U: M.frame.U, N: M.frame.N, ...M.pit }));
const inPit = (P, x, z, m) => { const dx = x - P.A[0], dz = z - P.A[1], s = dx * P.U[0] + dz * P.U[1], q = dx * P.N[0] + dz * P.N[1]; return s >= P.s0 - m && s <= P.s1 + m && q >= P.t0 - m && q <= P.t1 + m; };
const CLIP_SECS = CLIP_NAMES.reduce((a, k) => a + CL[k].dur + 0.1, 0);
const hyp = Math.hypot;
const SOUNDS = ['whine', 'hum', 'roll', 'squeal', 'rumble', 'compressor', 'hiss', 'horn', 'bells', 'doors', 'pop', 'release', 'lock', 'stopped', 'whistle', 'joints', 'fans', 'press', 'arriving', 'beep', 'leaving'];
const STAFFED = new Set(['roma_street', 'central']);   // (platform staff with whistles: TRAINS.md 4.1)

export function createRailAudio(ctx) {
  const { net, svc } = ctx;
  if (!net || !svc) throw new Error('rail audio: net and svc are needed');
  const sfx = ctx.sfx || null, lines = ctx.lines || null, profile = ctx.profile || 'train';
  const cars = net.ngr.cars, LT = cars.reduce((a, c) => a + c.len, 0);
  const stats = { sounds: Object.fromEntries(SOUNDS.map(k => [k, 0])), said: 0, built: 0, released: 0, live: 0, clips: 0, clipsPlayed: 0 };
  // where the bridge rumbles and the phase break pops, per track (its constraints)
  const span = new Map();
  for (const T of net.routes) {
    const c = (T.constraints || []).find(q => /Merivale Bridge/.test(q.why || q.name || ''));
    if (c) span.set(T.id, { s0: c.s0, s1: c.s1, pop: c.s0 + 12 });
  }
  const _p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  const _q = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  const voices = [];               // { trip, id, em, n (nodes), squeal, rumble, compT, x, y, z, lastS }
  const pick = [];                 // (reused) trips by distance
  const said = new Map();          // trip id -> { next: stop k announced, stops: bool, late: bool }
  const platformSaid = new Map();  // `${trip id}:${k}` -> true (the platform call made)
  const yellowSaid = new Map();    // trip id * 16 + k -> t (the yellow-line call for that arrival made)
  let disposed = false, t = 0;
  const L = () => { const c = ctx.listener?.() || ctx.camera?.position; return c || { x: 0, y: 0, z: 0 }; };
  // the guard's PA (assets/sounds/rail_guard: Gemini takes put through a loud cheap-mic effect - build/rail/guard_pa2.py)
  const _pa = { x: 0, y: 0, z: 0 };
  function guardPA(tr, st) {
    const side = st.side === 'R' ? 'R' : 'L', g = GUARD_PA[((tr.id | 0) % GUARD_PA.length + GUARD_PA.length) % GUARD_PA.length];
    ctx.sfx?.playSpatialUrl?.(`assets/sounds/rail_guard/guard_${g}_${side}.mp3`, { follow: () => { const c = L(); _pa.x = c.x; _pa.y = c.y; _pa.z = c.z; return _pa; }, category: 'voice', gain: 1 });
    ctx.subtitle?.(`Guard: "Doors will open on the ${side === 'R' ? 'RIGHT' : 'LEFT'}-HAND SIDE! ${side === 'R' ? 'RIGHT' : 'LEFT'}-HAND SIDE! In the direction of travel!"`, 6, false, null, { key: 'rail:guard' });
  }
  const want = k => { stats.sounds[k]++; };
  const A = () => (sfx && sfx.ctx ? sfx.ctx : null);
  const say = (id, where) => { if (!lines || !RAIL_LINES[id]) return null; const r = lines.say(id, where); if (r) stats.said++; return r; };
  const sayNow = (id, where) => { if (!lines || !RAIL_LINES[id]) return null; const r = lines.sayNow(id, where); if (r) stats.said++; return r; };

  // ---- the recorded clips: fetched and decoded one at a time when you come near, let go when you've left
  const clip = { buf: Object.create(null), state: 'idle', wantAt: -1e9, retryAt: 0, ac: null, bytes: 0 };
  let queue = null;
  const clipRate = C => (ctx.phone ? RAIL_AUDIO.phoneRate : C.sampleRate);
  async function decodeClip(ab, C) {
    const rate = clipRate(C);
    if (rate !== C.sampleRate && typeof OfflineAudioContext !== 'undefined') {           // (an AudioBuffer of its own rate plays in any context)
      try { return await new OfflineAudioContext(1, 1, rate).decodeAudioData(ab.slice(0)); } catch { /* this browser won't: at the context's own rate */ }
    }
    return C.decodeAudioData(ab);
  }
  async function loadClips() {
    const C = A(); if (!C || clip.state !== 'idle' || t < clip.retryAt) return;
    clip.state = 'loading'; stats.clips = 0;
    const ac = clip.ac = new AbortController();
    queue ||= new BoundedTaskQueue({ concurrency: 1, maxQueued: CLIP_NAMES.length, limitBytes: Math.ceil(CLIP_SECS * 48000 * 4 * 1.5) });
    const rate = clipRate(C);
    let bad = 0;
    for (const name of CLIP_NAMES) {
      if (ac.signal.aborted) return;
      try {
        const b = await queue.run(async signal => {
          if (ctx.loadClip) return ctx.loadClip(name);
          const r = await fetch(CL[name].url, { signal });
          if (!r.ok) throw new Error(`rail audio: ${r.status} for ${name}`);
          return decodeClip(await r.arrayBuffer(), C);
        }, { bytes: Math.ceil((CL[name].dur + 0.1) * rate * 4 * 1.5), signal: ac.signal });
        if (ac.signal.aborted || disposed) return;
        clip.buf[name] = b; clip.bytes += (b.length || 0) * 4; stats.clips++;
      } catch (err) {
        if (ac.signal.aborted || err?.name === 'AbortError') return;
        if (!bad++) console.warn('[rail] a recorded clip did not load (the synthesised sound or nothing instead):', name, err);
      }
    }
    if (ac.signal.aborted) return;
    clip.state = 'ready';
    if (bad) clip.retryAt = t + 60;                                                       // (a let-go and a new load tries the missing ones again)
  }
  function letClipsGo() {
    clip.ac?.abort(); clip.ac = null;
    clip.buf = Object.create(null); clip.bytes = 0; clip.state = 'idle'; stats.clips = 0;  // (one still playing holds its own buffer till it ends)
  }
  const clipHere = name => !!clip.buf[name];
  /** start a clip into dest, offset s into it, a short fade in if it starts part way -> a handle, or null (no sound yet, not loaded) */
  function clipStart(name, dest, offset = 0, gain = 1) {
    const C = A(), b = clip.buf[name]; if (!C || !b || !dest) return null;
    const s = C.createBufferSource(), g = C.createGain(), now = C.currentTime, peak = CL[name].gain * gain;
    s.buffer = b;
    if (offset > 0.05) { g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(peak, now + 0.25); } else g.gain.setValueAtTime(peak, now);
    s.connect(g).connect(dest);
    s.start(now, offset);
    const h = { s, g, done: false };
    s.onended = () => { h.done = true; try { s.disconnect(); g.disconnect(); } catch { /* gone */ } };
    stats.clipsPlayed++;
    sfx?.logClip?.('train: ' + name, b.duration - offset);
    return h;
  }
  function clipEnd(h, fade = 0.3) {
    if (!h || h.done) return; h.done = true;
    const C = A(); if (!C) return;
    const now = C.currentTime;
    try { h.g.gain.cancelScheduledValues(now); h.g.gain.setTargetAtTime(0, now, fade / 3); h.s.stop(now + fade + 0.05); } catch { /* ended */ }
  }
  const tell = (kind, tr, st, onIt, played) => { if (api.onSound) api.onSound(kind, tr.id, st ? st.station : '', svc.now, onIt ? 'aboard' : 'outside', played); };
  // where the horn sounds, per stop: so many seconds before it stops, from the track's speed profile (the same on every screen)
  const hornLeads = new Map();
  function hornLead(tr, st) {
    let v = hornLeads.get(st);
    if (v === undefined) {
      const P = tr.P, at = Math.min(st.sA ?? st.s, st.sB ?? st.s) - RAIL_AUDIO.hornBefore;
      // (the profile's grid is only its corners: the time at `at`, from the corner before it)
      let j = P.n - 1; while (j > 0 && P.g[j] > at) j--;
      const u0 = P.v[j], ac = P.a[j], ds = Math.max(0, at - P.g[j]), dt = Math.abs(ac) > 1e-6 ? (Math.sqrt(Math.max(0, u0 * u0 + 2 * ac * ds)) - u0) / ac : u0 > 0 ? ds / u0 : 0;
      v = Math.max(6, st.tRun - P.t[j] - dt);
      hornLeads.set(st, v);
    }
    return v;
  }

  // ---- one train's voice (its emitter and continuous nodes)
  function build(V) {
    const C = A(); if (!C || V.em) return;
    const em = sfx.oneShot(profile, V.x, V.y, V.z, 3600, { gain: 1 });
    if (!em) return;
    const dest = em.input, now = C.currentTime;
    const osc = (type, f) => { const o = C.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, now); return o; };
    const gain = v => { const g = C.createGain(); g.gain.setValueAtTime(v, now); return g; };
    const filt = (type, f, q) => { const b = C.createBiquadFilter(); b.type = type; b.frequency.setValueAtTime(f, now); b.Q.setValueAtTime(q, now); return b; };
    const noise = () => { const s = C.createBufferSource(); s.buffer = sfx.white; s.loop = true; return s; };
    const n = {
      whO: osc('sawtooth', 120), whF: filt('bandpass', 600, 5), whG: gain(0),
      huO: osc('sine', 100), huG: gain(0.035),
      faS: noise(), faF: filt('bandpass', 420, 0.6), faG: gain(0),
      roS: noise(), roF: filt('lowpass', 220, 0.7), roG: gain(0),
      ruF: filt('lowpass', 95, 1.2), ruG: gain(0),
      sqS: noise(), sqF: filt('bandpass', 3800, 22), sqG: gain(0),
    };
    n.whO.connect(n.whF).connect(n.whG).connect(dest);
    n.huO.connect(n.huG).connect(dest);
    n.roS.connect(n.roF).connect(n.roG).connect(dest);
    n.roS.connect(n.ruF).connect(n.ruG).connect(dest);
    n.faS.connect(n.faF).connect(n.faG).connect(dest);
    n.sqS.connect(n.sqF).connect(n.sqG).connect(dest);
    n.clF = filt('lowpass', 20000, 0.5); n.clG = gain(1);      // (the clips: straight out, or through the car's body if you're in it)
    n.clF.connect(n.clG).connect(dest);
    n.srcs = [n.whO, n.huO, n.roS, n.sqS, n.faS];
    for (const s of n.srcs) s.start(now);
    em.onRelease = () => { stopClips(V); stop(n); if (V.em === em) { V.em = null; V.n = null; } };
    V.em = em; V.n = n; stats.built++;
  }
  function stopClips(V) { clipEnd(V.arriving, 0.15); clipEnd(V.leaving, 0.15); V.arriving = V.leaving = null; }
  function stop(n) { if (!n || n.stopped) return; n.stopped = true; const C = A(); const at = C ? C.currentTime + 0.15 : 0; for (const s of n.srcs) { try { s.stop(at); } catch { /* ended */ } } stats.released++; }
  function drop(i) {
    const V = voices[i];
    stopClips(V);
    if (V.em) { const em = V.em; V.em = null; em.onRelease = null; stop(V.n); sfx?.releaseEmitter?.(em, 0.3); }
    voices.splice(i, 1);
  }
  const set = (param, v, tc = 0.12) => { const C = A(); if (C) param.setTargetAtTime(v, C.currentTime, tc); };
  // the car point nearest the listener (seven samples along the train)
  function placeVoice(V, lx, lz) {
    const T = V.trip.T; let bd = Infinity;
    for (let j = 0; j <= 6; j++) { pathAt(T, V.trip.s - (LT * j) / 6, _p); const d = hyp(_p.x - lx, _p.z - lz); if (d < bd) { bd = d; V.x = _p.x; V.y = _p.y + 1.6; V.z = _p.z; } }
    return bd;
  }
  function curveR(T, s) {
    const y1 = pathAt(T, s, _p).yaw, y0 = pathAt(T, s - 20, _q).yaw;
    let d = y1 - y0; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    return 20 / Math.max(1e-6, Math.abs(d));
  }
  function tickVoice(V, dt) {
    const tr = V.trip, v = tr.v, acc = (v - V.lastV) / Math.max(1e-3, dt); V.lastV = v;
    // the curve under the leading bogies, the bridge under any part of it
    const R = curveR(tr.T, tr.s - 4), sq = R < RAIL_AUDIO.squealR * (V.squeal ? 1.25 : 1) && v > RAIL_AUDIO.squealV[0] && v < RAIL_AUDIO.squealV[1];   // (a little hysteresis)
    const B = span.get(tr.T.id), ru = !!B && tr.s > B.s0 && tr.s - LT < B.s1 && v > 1;
    if (sq && !V.squeal) want('squeal'); V.squeal = sq;
    if (ru && !V.rumble) want('rumble'); V.rumble = ru;
    if (v > 0.5 && !V.moving) want('whine'); V.moving = v > 0.5;
    if (v <= 0.5 && !V.standing) want('hum'); V.standing = v <= 0.5;
    if (v > 3 && !V.rolling) want('roll'); V.rolling = v > 3;
    // the phase break: a pop and the hum dips
    if (B && V.lastS < B.pop && tr.s >= B.pop) { want('pop'); oneShot('pop', V); }
    V.lastS = tr.s;
    // the compressor now and then at a stand
    V.compT -= dt;
    if (v < 0.1 && V.compT <= 0) { V.compT = 25 + ((tr.id * 7) % 15); want('compressor'); oneShot('compressor', V); }
    // the rail's joints under the bogies: a double knock each stretch, quicker with speed
    if (v > 3) { V.joint = (V.joint || 0) + v * dt; if (V.joint > 26) { V.joint = 0; want('joints'); oneShot('joint', V); } }
    const n = V.n; if (!n) return;
    const mineNow = tr === ctx.aboard?.();
    if (mineNow && !V.fans) { V.fans = true; want('fans'); }
    set(n.faG.gain, mineNow ? 0.035 : 0.006, 0.5);               // (the air conditioning, inside)
    set(n.clF.frequency, mineNow ? RAIL_AUDIO.insideCut : 20000, 0.2); set(n.clG.gain, mineNow ? RAIL_AUDIO.insideGain : 1, 0.2);
    const duck = (V.arriving && !V.arriving.done) || (V.leaving && !V.leaving.done) ? RAIL_AUDIO.synthUnderClip : 1;
    const u = Math.min(1, v / RAIL_AUDIO.whineTop), pull = acc > 0.15 ? 1 : acc < -0.15 ? 0.7 : 0.35;
    set(n.whO.frequency, 90 + u * 1350); set(n.whF.frequency, 300 + u * 2400);
    set(n.whG.gain, v > 0.3 ? duck * 0.11 * pull * (u < 1 ? 1 : Math.max(0.15, 1 - (v - RAIL_AUDIO.whineTop) / 6)) : 0);
    set(n.huG.gain, V.dip > 0 ? 0.004 : 0.035 + (v < 0.5 ? 0.02 : 0)); V.dip -= dt;
    set(n.roF.frequency, 160 + v * 28); set(n.roG.gain, duck * Math.min(0.22, v * 0.011));
    set(n.ruG.gain, ru ? Math.min(0.5, 0.08 + v * 0.025) : 0, 0.3);
    set(n.sqG.gain, sq ? 0.06 + 0.05 * Math.sin(t * 7.3 + tr.id) ** 2 : 0, 0.2);
    set(n.sqF.frequency, 3600 + 500 * Math.sin(t * 1.7 + tr.id));
  }
  // ---- one-shots into a train's emitter (or a short one of their own)
  function oneShot(kind, V, x, z, delay = 0) {
    const C = A(); if (!C) return false;
    let dest = V?.em?.input || null;
    if (!dest) { const em = sfx.oneShot(kind === 'horn' ? 'horn' : profile, x ?? V.x, (V?.y ?? 1.6), z ?? V.z, kind === 'horn' ? 3 : 4); if (!em) return false; dest = em.input; }
    const t0 = C.currentTime;
    if (kind === 'hiss' || kind === 'bighiss') { const big = kind === 'bighiss' ? 1 : 0; sfx.noise(0.9 + big, 0.16 + big * 0.1, 3200, 'highpass', t0, 0.7, dest); sfx.noise(1.2 + big, 0.05 + big * 0.05, 5600, 'bandpass', t0 + 0.08, 0.5, dest); }
    else if (kind === 'compressor') { for (let k = 0; k < 18; k++) sfx.tone(46, 'triangle', 0.09, 0.12, t0 + k * 0.17, 38, dest); }
    else if (kind === 'pop') { sfx.noise(0.08, 0.35, 900, 'lowpass', t0, 1, dest); sfx.tone(70, 'square', 0.12, 0.12, t0, 40, dest); if (V) V.dip = 0.8; }
    else if (kind === 'doors' || kind === 'doorsShut') {
      // a plug door: the air, the rollers along the track for the whole of its travel, then the stop (opening) or the thunk home (closing)
      const m = DOORT.move, shut = kind === 'doorsShut';
      sfx.noise(0.35, 0.09, 3600, 'highpass', t0, 0.5, dest);
      sfx.noise(m, 0.075, 1500, 'bandpass', t0 + 0.08, 1.4, dest);
      sfx.tone(110, 'sawtooth', m * 0.9, 0.02, t0 + 0.1, shut ? 70 : 150, dest);
      sfx.tone(shut ? 70 : 92, 'sine', 0.2, shut ? 0.42 : 0.18, t0 + m, 45, dest);
      if (shut) sfx.noise(0.08, 0.2, 700, 'lowpass', t0 + m, 1, dest);
    }
    else if (kind === 'press') { sfx.tone(1040, 'square', 0.05, 0.03, t0, 0, dest); sfx.tone(780, 'square', 0.09, 0.03, t0 + 0.07, 0, dest); sfx.noise(0.03, 0.05, 2600, 'bandpass', t0, 1, dest); }
    else if (kind === 'bells') { for (let k = 0; k < 3; k++) { sfx.tone(1175, 'sine', 0.55, 0.1, t0 + delay + k * 0.42, 0, dest); sfx.tone(2350, 'sine', 0.35, 0.025, t0 + delay + k * 0.42, 0, dest); } }
    else if (kind === 'release') { sfx.noise(0.05, 0.25, 1800, 'bandpass', t0, 1, dest); if (!clipHere('beep')) { sfx.tone(880, 'sine', 0.32, 0.06, t0 + 0.08, 0, dest); sfx.tone(660, 'sine', 0.42, 0.06, t0 + 0.4, 0, dest); } }   // (the click; once it has loaded the beep has the chime's place)
    else if (kind === 'lock') { sfx.tone(62, 'sine', 0.14, 0.3, t0, 44, dest); sfx.noise(0.3, 0.05, 4200, 'highpass', t0 + 0.06, 0.5, dest); sfx.tone(1320, 'sine', 0.12, 0.022, t0 + 0.25, 0, dest); }
    else if (kind === 'stopped') { for (let k = 0; k < 3; k++) sfx.tone(1560, 'square', 0.09, 0.05, t0 + delay + k * 0.17, 0, dest); sfx.tone(84, 'sine', 0.16, 0.24, t0 + delay, 50, dest); }
    else if (kind === 'whistle') { sfx.tone(2750, 'sine', 0.55, 0.05, t0, 2850, dest); sfx.tone(2950, 'triangle', 0.55, 0.018, t0, 3050, dest); }
    else if (kind === 'joint') { for (const q of [0, 0.11]) { sfx.tone(70, 'sine', 0.06, 0.1, t0 + q, 44, dest); sfx.noise(0.03, 0.03, 1400, 'bandpass', t0 + q, 0.9, dest); } }
    return true;
  }
  // ---- the horn (the owner's recording; else the two-tone air horn of TRAINS.md 4.3): on the roof at the cab, followed; inside the train you hear it through the body
  const _h = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  function hornClip(tr, offset = 0) {
    const C = A(); if (!C || !clipHere('horn') || !tr) return false;
    if (tr === ctx.aboard?.()) {
      let V = null; for (const v of voices) if (v.trip === tr) { V = v; break; }
      return !!(V?.n && clipStart('horn', V.n.clF, offset, RAIL_AUDIO.insideHorn / RAIL_AUDIO.insideGain));
    }
    pathAt(tr.T, tr.s, _h);
    const em = sfx.oneShot('trainhorn', _h.x, _h.y + 4, _h.z, CL.horn.dur + 0.3, { follow: () => { pathAt(tr.T, tr.s, _h); _h.y += 4; return _h; } });
    return !!(em && clipStart('horn', em.input, offset));
  }
  function horn(tr, dur = 1.2) {
    want('horn');
    const C = A(); if (!C || !tr) return false;
    if (hornClip(tr)) return true;
    const T = tr.T; pathAt(T, tr.s, _p);
    const em = sfx.oneShot('horn', _p.x, _p.y + 4, _p.z, dur + 1.2, { gain: 1.4 }); if (!em) return false;
    const t0 = C.currentTime;
    [[370, 0, dur * 0.45], [311, dur * 0.45, dur]].forEach(([f, a, b]) => {
      for (const m of [1, 2.02]) {
        const o = C.createOscillator(), g = C.createGain(), fl = C.createBiquadFilter();
        o.type = 'sawtooth'; o.frequency.setValueAtTime(f * m, t0); fl.type = 'lowpass'; fl.frequency.setValueAtTime(1800, t0);
        const pk = m === 1 ? 0.16 : 0.05;
        g.gain.setValueAtTime(0, t0 + a); g.gain.linearRampToValueAtTime(pk, t0 + a + 0.04); g.gain.setValueAtTime(pk, t0 + b - 0.05); g.gain.linearRampToValueAtTime(0, t0 + b);
        o.connect(fl).connect(g).connect(em.input); o.start(t0 + a); o.stop(t0 + b + 0.05);
      }
    });
    return true;
  }

  // ---- the owner's moments: each a pure function of the trip and the clock (see the top of this file)
  /** a train you can't hear from where you are: in a tunnel, or down in a modelled station's pit with you outside it (Central's platforms, in reality under Ann St) */
  function belowYou(V, lx, lz) {
    if (V.trip.hidden) return true;
    for (const P of PITS) if (inPit(P, V.x, V.z, 0) && !inPit(P, lx, lz, 2)) return true;
    return false;
  }
  function moments(V, mine, lx, lz) {
    const tr = V.trip, onIt = tr === mine, now = svc.now, d = hyp(V.x - lx, V.z - lz), run = tr.state === 'run';
    const under = !onIt && belowYou(V, lx, lz), hear = onIt || (d < RAIL_AUDIO.clipR && !under);
    const near = onIt || (!mine && d < RAIL_AUDIO.doorsR && !under);
    const dest = V.n ? V.n.clF : null;
    if (tr.atStop < 0) {
      if (!run) { clipEnd(V.arriving); clipEnd(V.leaving); V.arriving = V.leaving = null; V.arrK = V.leaveK = -1; return; }   // (an emergency stop, a signal: the recording isn't this any more; the synthesised sound carries it till it runs again)
      const k = tr.k;
      if (k > 0) {
        const since = now - (tr.dep[k - 1] + tr.D);
        if (since >= 0 && since < CL.leaving.dur - 1 && V.leaveK !== k) {
          if (V.leaveW !== k) { V.leaveW = k; want('leaving'); tell('leaving', tr, tr.P.stops[k - 1], onIt, false); }
          if (hear) { const h = clipStart('leaving', dest, since); if (h) { V.leaving = h; V.leaveK = k; tell('leaving', tr, tr.P.stops[k - 1], onIt, true); } }
        }
      }
      if (k < tr.nStops) {
        const st = tr.P.stops[k], inS = tr.arr[k] + tr.D - now;
        if (inS > 1 && inS <= CL.arriving.dur && V.arrK !== k) {
          if (V.arrW !== k) { V.arrW = k; want('arriving'); tell('arriving', tr, st, onIt, false); }
          if (hear) { const h = clipStart('arriving', dest, CL.arriving.dur - inS); if (h) { clipEnd(V.leaving, 1.2); V.leaving = null; V.arriving = h; V.arrK = k; tell('arriving', tr, st, onIt, true); } }
        }
        if (onIt && V.prepK !== k && inS < RAIL_AUDIO.nowLead + 25) { V.prepK = k; lines?.prepare?.(`now.${st.station}`); lines?.prepare?.(`at.${st.station}`); lines?.prepare?.('doors.stand'); }
        else if (!onIt && near && V.prepK !== k && inS < 25) { V.prepK = k; lines?.prepare?.(`at.${st.station}`); lines?.prepare?.('doors.stand'); }
        // (the guard, aboard only, shortly before the stop - the owner, 2026-11-09: a real Brisbane guard projecting into a cheap mic turned
        //  up too loud, the side the doors will really open on - the stop's, as the carriage screens say it. One of seven guards, the trip's)
        if (onIt && V.guardK !== k && inS <= RAIL_AUDIO.guardLead && inS > RAIL_AUDIO.nowLead + 4) { V.guardK = k; guardPA(tr, st); }
        if (onIt && V.nowK !== k && inS <= RAIL_AUDIO.nowLead && inS > 4) { V.nowK = k; sayNow(`now.${st.station}`); tell('now', tr, st, true, true); }
      }
      return;
    }
    // at a stop
    const k = tr.atStop, st = tr.P.stops[k], dT = tr.dwellT, T = doorTimes(tr.dwell[k]);
    if (V.arriving && dT > 0.3) { clipEnd(V.arriving); V.arriving = null; }       // (the skip: it came in early. Otherwise it has just ended)
    if (V.leaving) { clipEnd(V.leaving); V.leaving = null; }
    if (near && V.beepK !== k && dT < 0.6) {
      V.beepK = k; want('beep');
      const em = !onIt && clipHere('beep') ? sfx.oneShot('sfx', V.x, V.y, V.z, CL.beep.dur + 0.3, { ref: 6, max: RAIL_AUDIO.doorsR }) : null;
      tell('beep', tr, st, onIt, !!clipStart('beep', onIt ? V.em?.input : em?.input));
    }
    if (near && V.atK !== k && dT >= CL.beep.dur && dT < CL.beep.dur + 1.5) { V.atK = k; sayNow(`at.${st.station}`, onIt ? 'aboard' : { x: V.x, z: V.z, range: RAIL_AUDIO.voiceR }); tell('at', tr, st, onIt, true); }
    if (near && V.closeK !== k && dT >= T.warn && dT < T.warn + 1) { V.closeK = k; sayNow('doors.stand', onIt ? 'aboard' : { x: V.x, z: V.z, range: RAIL_AUDIO.voiceR }); tell('doors', tr, st, onIt, true); }
  }

  // ---- per step
  function update(dt, events) {
    if (disposed) return;
    t += dt;
    const lp = L(), lx = lp.x, lz = lp.z, mine = ctx.aboard?.() || null;
    let wantClips = !!mine;
    // which trains have a voice: the one you're on, then the nearest drawn
    pick.length = 0;
    for (const tr of svc.trips) {
      if (!tr.started || (!tr.drawn && tr !== mine)) continue;
      pathAt(tr.T, tr.s - LT / 2, _p);
      const d = hyp(_p.x - lx, _p.z - lz);
      if (tr === mine || d < RAIL_AUDIO.range + LT / 2) { tr._audioD = tr === mine ? -1 : d; pick.push(tr); }
      if (d < RAIL_AUDIO.loadR) wantClips = true;
      // the horn: once an arrival, as the cab nears the platform, as far as it carries (in the open: a tunnel keeps it)
      if (tr.atStop < 0 && tr.state === 'run' && tr.k < tr.nStops && (tr === mine || (d < RAIL_AUDIO.hornR && !tr.hidden))) {
        const st = tr.P.stops[tr.k], inS = tr.arr[tr.k] + tr.D - svc.now, lead = hornLead(tr, st), key = tr.id * 16 + tr.k;
        if (inS <= lead && inS > lead - 3 && tr._hornKey !== key) {               // (a page that stalled past its moment joins it from the clock, like the other clips)
          tr._hornKey = key;
          const pl = hornClip(tr, lead - inS);
          if (pl || d >= 240 || !A()) want('horn'); else horn(tr);                // (not loaded and near: the synthesised horn, which counts itself)
          tell('horn', tr, st, tr === mine, pl);
        }
      }
    }
    if (!wantClips) for (const st of net.stations) if (st.kind !== 'offworld' && hyp(st.x - lx, st.z - lz) < RAIL_AUDIO.loadR) { wantClips = true; break; }
    if (wantClips) { clip.wantAt = t; if (clip.state === 'idle') loadClips(); }
    else if (clip.state !== 'idle' && t - clip.wantAt > RAIL_AUDIO.clipHold) letClipsGo();
    pick.sort((a, b) => a._audioD - b._audioD);
    if (pick.length > RAIL_AUDIO.voices) pick.length = RAIL_AUDIO.voices;
    for (let i = voices.length - 1; i >= 0; i--) { const V = voices[i]; if (!V.trip.live || V.trip.id !== V.id || !pick.includes(V.trip)) drop(i); }
    for (const tr of pick) {
      let V = null; for (const v of voices) if (v.trip === tr) { V = v; break; }
      if (!V) { V = { trip: tr, id: tr.id, em: null, n: null, squeal: false, rumble: false, moving: false, standing: false, rolling: false, compT: 8 + (tr.id % 10), x: 0, y: 0, z: 0, lastS: tr.s, lastV: tr.v, dip: 0,
        arriving: null, leaving: null, arrK: -1, arrW: -1, leaveK: -1, leaveW: -1, nowK: -1, prepK: -1, beepK: -1, atK: -1, closeK: -1 }; voices.push(V); }
      placeVoice(V, lx, lz);
      if (!V.em) build(V);
      if (V.em) { V.em.x = V.x; V.em.y = V.y; V.em.z = V.z; }
      tickVoice(V, dt);
      moments(V, mine, lx, lz);
    }
    stats.live = voices.length;
    // the events
    if (events) for (let i = 0; i < events.length; i++) {
      const e = events[i], tr = e.trip; if (!tr) continue;
      if (e.kind === 'retire') { said.delete(tr.id); continue; }
      const onIt = tr === mine;
      let V = null; for (const v of voices) if (v.trip === tr) { V = v; break; }
      // (aboard, only your own train's doors and bells: another train's "Doors closing" across the platform read as yours)
      const st = e.stop, near = onIt || (!mine && V && hyp(V.x - lx, V.z - lz) < RAIL_AUDIO.doorsR);
      if (e.kind === 'arrive' && V) { want('hiss'); oneShot('hiss', V); }
      if (e.kind === 'stopped' && V) { want('hiss'); oneShot('bighiss', V); }
      if (e.kind === 'doors-release' && near) { want('release'); oneShot('release', V, lx, lz); }
      if (e.kind === 'doors-open' && near) { want('doors'); oneShot('doors', V, lx, lz); }
      if (e.kind === 'doors-close' && near) {
        want('doors'); oneShot('doorsShut', V, lx, lz);
        // somebody holds a door at this stop (the same one on every screen): it stops with a thump and three pips, the voice again
        if (tr.atStop >= 0 && recycling(tr, tr.atStop)) { want('stopped'); oneShot('stopped', V, lx, lz, DOORT.move * DOORT.recycleAt); }
      }
      if (e.kind === 'doors-locked' && near) { want('lock'); oneShot('lock', V, lx, lz); }
      if (e.kind === 'doors-warn' && near && st && STAFFED.has(st.station) && !onIt) { want('whistle'); oneShot('whistle', V, lx, lz); }   // (the words: moments above)
      if (!onIt) continue;
      let S = said.get(tr.id); if (!S) { S = { next: -1, stops: false, late: false }; said.set(tr.id, S); }
      if (e.kind === 'doors-close' && !S.welcome) { S.welcome = true; say('welcome'); }
      if (e.kind === 'depart') {
        if (!S.stops) { S.stops = true; say('stops.' + slug(tr.to)); }
        if (tr.D > 120 && !S.late) { S.late = true; say('guard.late.' + partOfDay(svc.hourAt ? svc.hourAt(svc.now) : 12)); }
      }
      if (e.kind === 'held' && tr.state === 'follow') say('guard.held.' + partOfDay(svc.hourAt ? svc.hourAt(svc.now) : 12));
      if (e.kind === 'resume') say('guard.estop.' + partOfDay(svc.hourAt ? svc.hourAt(svc.now) : 12));
    }
    // on a platform: the next train's call ~60 s before it is due
    if (!mine) for (const st of net.stations) {
      if (st.kind === 'offworld' || st.kind === 'underground' || hyp(st.x - lx, st.z - lz) > RAIL_AUDIO.platformR) continue;
      for (const tr of svc.trips) {
        for (let k = 0; k < tr.nStops; k++) {
          const s = tr.P.stops[k]; if (s.station !== st.key) continue;
          const inS = tr.arr[k] + tr.D - svc.now, key = tr.id * 16 + k;
          if (inS < RAIL_AUDIO.platformCall && inS > 20 && !platformSaid.has(key)) { platformSaid.set(key, t); say(`platform.${tr.T.family}.${st.key}.${slug(tr.to)}`, { x: lx, z: lz, range: 60 }); }
          // as it comes in (not once it has stopped): "Please stand behind the yellow line", on the platform it comes to
          if (inS > RAIL_AUDIO.yellow[0] && inS < RAIL_AUDIO.yellow[1] && !s.hidden && !yellowSaid.has(key)) {
            pathAt(tr.T, s.s - LT / 2, _q);
            if (hyp(_q.x - lx, _q.z - lz) < RAIL_AUDIO.yellowR) { yellowSaid.set(key, t); say('platform.yellow', { x: lx, z: lz, range: 40 }); }
          }
        }
      }
    }
    if (platformSaid.size > 64) for (const [k, at] of platformSaid) if (t - at > 300) platformSaid.delete(k);
    if (yellowSaid.size > 64) for (const [k, at] of yellowSaid) if (t - at > 300) yellowSaid.delete(k);
    lines?.update?.(dt);
  }
  function dispose() {
    if (disposed) return; disposed = true;
    for (let i = voices.length - 1; i >= 0; i--) drop(i);
    letClipsGo(); queue?.close(); queue = null;
    said.clear(); platformSaid.clear(); yellowSaid.clear(); pick.length = 0;
  }
  ctx.scope?.defer?.(dispose);
  /** a person stopped a door at x, z: on every screen that sees them */
  function doorBlocked(tr, x, z) { want('stopped'); const lp2 = L(); if (hyp(x - lp2.x, z - lp2.z) > RAIL_AUDIO.doorsR) return; let V = null; for (const v of voices) if (v.trip === tr) { V = v; break; } oneShot('stopped', V, x, z); sayNow('doors.stand', { x, z, range: 40 }); }
  /** a door's button pressed at this place: the beep, and that door's air and rollers */
  function doorPressed(x, z) { const lp = L(); if (hyp(x - lp.x, z - lp.z) > RAIL_AUDIO.doorsR) return; want('press'); want('doors'); oneShot('press', null, x, z); oneShot('doors', null, x, z, 0); }
  const api = { update, horn, doorBlocked, doorPressed, stats, voices: () => voices, dispose, onSound: null, clipMB: () => clip.bytes / 1048576, clipsReady: () => clip.state === 'ready' };
  return api;
}
