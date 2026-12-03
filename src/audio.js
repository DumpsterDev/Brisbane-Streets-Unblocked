// Brisvegas Streets sound (src/audio.js). Every effect is synthesised with WebAudio (nothing downloaded, no
// copyrighted audio); the recorded character voices come from src/voices.js (ElevenLabs clips in assets/voices,
// looked up by text; lines without a clip fall back to en-AU speech synthesis).
//
// ============================================================================ SPATIAL AUDIO LAYER
// Every world sound is an EMITTER at a position (fixed, or following a moving thing), updated every frame
// without allocating:
//   sources -> input -> [DelayNode = propagation delay d/343 s; as d changes the pitch bends: real Doppler.
//                        Movers only: sirens, POLAIR, engines, buses]
//     -> lowpass  (air absorption: cutoff = 20 kHz * e^(-d/absorb), x0.3 more when a building is in the way)
//     -> gain     (edge fade to 0 at maxDistance * occlusion -6 dB * steal fade * the caller's gain)
//     -> PannerNode (distanceModel 'inverse', per-profile refDistance / rolloffFactor / maxDistance: rolloff 1 is
//                    -6 dB per doubling of distance; HRTF for the few close emitters, equalpower for pooled loops)
//     -> category bus
//     gain -> send (falls off 3-4x slower than the direct sound) -> street reverb (ConvolverNode): far = wetter
// Buses: sfx, vehicles, ambience, voice, radio -> world (muted while the game is paused, the big map is open or
//        the tab is hidden; the context is suspended after 2.5 s of that) -> limiter -> master -> speakers.
//        ui -> limiter (menu blips stay audible). Legacy code that connects to sfx.master lands on the sfx bus.
// Voice limiting: every profile has a cap (and there is a global one-shot cap); when full, a new sound steals the
//        quietest emitter if it would be louder, otherwise it is not started.
//
// LISTENER (third person). The WebAudio listener sits at the camera with the camera's orientation, so a sound
// comes from where you see it on screen. Its DISTANCE is measured from the player's head instead: each panner is
// placed on the camera->source ray at the player->source distance. With a plain camera listener everything
// beside the player would be heard from 4.6 m further back (the chase camera's trailing distance): a person
// talking to you, a car you are dodging, the crossing button you are standing at would all be too quiet and too
// dry, and the loudness would change when you swing the camera. This is the third-person "split listener"
// (position from the character, orientation from the camera), except the direction stays camera-true.
// Doppler and occlusion use the player's head too.
//
// PROFILES (refDistance m / rolloff / maxDistance m, fade to 0 from 'from' m, air-absorption scale m):
//   voice   2.5 / 1 /   34  from  22   45   talking: clear at 5-10 m, faint at 25 m, gone by 34 m
//   shout   6   / 1 /   70  from  46   90   shouting, screams: carries 60-70 m
//   chatter 2   / 1 /   22  from  12   40   passers-by small talk
//   crowd   10  / 1 /   90  from  50   70   crowd murmur (Queen St Mall, groups of people)
//   siren   15  / 1 /  560  from 380  170   QPS / SERT sirens, audible 300-500 m
//   heli    60  / 1 / 1600  from 1000 260   POLAIR 2 rotor
//   gun     12  / 1 /  380  from 280  150   gunshots (the distant ones are a low-passed crack + street echo)
//   boom    60  / 1 / 4000  from 2500 450   fireworks, thunder
//   horn    8   / 1 /  240  from 160  150   car and bus horns
//   trainhorn 25 / 1 / 480  from 300  220   a city train's horn (src/rail/audio.js)
//   engine  4   / 1 /   90  from  55   90   nearest 6 cars: engine + tyres
//   bus     7   / 1 /  170  from 110  110   nearest 3 buses / BearCats: diesel, air brakes, door chimes
//   crossing 1  / 1.5 /  6  from 3.5   25   Brisbane audio-tactile push buttons: heard within 3-5 m of the pole
//   birds   5   / 1 /   70  from  45   60   lorikeets, ibis
//   sfx     3   / 1 /   90  from  60  100   anything else in the world (props, crashes, bike bells...)
//   radio   2   / 1 /   45  from  28   50   the car radio of a car you got out of (muffled through the body)
//
// ============================================================================ PUBLIC API FOR SPEECH
// The main session routes all NPC / AI speech through these (nothing plays before the Start click):
//   sfx.ctx                        the shared AudioContext (null until sfx.start() on the Start click)
//   sfx.voiceBus (= sfx.bus.voice) the voice bus (a GainNode) if you build your own chain
//   sfx.playSpatialBuffer(audioBuffer, opts) -> handle      (src/voices.js Voices.playBuffer calls this)
//   sfx.playSpatialUrl(url, opts)            -> handle      fetch + decodeAudioData (WAV/MP3/OGG), cached per URL
//   sfx.playSpatialArrayBuffer(arrayBuffer, opts) -> handle  (the ArrayBuffer is consumed / detached)
//     opts = { x, y, z               where the mouth is (y defaults to ground + 1.6 m)
//              target                a thing in the world (a Human / ped / NPC record): its .x/.z are read every
//                                    frame and the mouth is 1.6 m above its .y (0 if it has none). No allocation.
//              follow: () => ({x, y, z})   a callback instead (called every frame; y is the mouth height)
//              category: 'voice'     'voice' (default) | 'shout' | 'chatter' | any profile name above
//              shout: true           same as category 'shout'
//              refDistance, maxDistance, rolloff   per-call overrides of the profile
//              gain = 1, rate = 1 (playbackRate), delay = 0 (s) }
//     handle = { stop(fadeSec = 0.06), ended: Promise<void>, started: Promise<boolean>, playing, gain, emitter }
//       started resolves false if it could not play (out of earshot, decode error, audio not started): fall back
//       to TTS with sfx.speakTTS(). gain = the current effective gain (distance * fade * occlusion * gain).
//   sfx.voiceGainAt(x, y, z, { shout, range })  -> 0..1  what the voice chain gives a talker there right now
//   sfx.speakTTS(text, { x, z, shout, pitch, rate, female, vol })  browser TTS at that volume (TTS can't be panned)
//   sfx.say(text, { x, z, shout, range, who, role, female, emotion, pitch, rate, vol })  hands the line to
//                                  src/voices.js Voices.speak (AI voice or recorded take, placed through
//                                  playSpatialBuffer when x/z are given); browser TTS at the distance volume only if
//                                  that plays nothing. Returns false when the speaker is out of earshot.
// Debug: __game.audioDebug() -> the active emitters with profile, distance, effective gain and filter cutoff.
import { Voices } from './voices.js';
import { Speech, PRIO } from './speech.js';
import { AudioLog } from './audiolog.js';   // the audio play log (F9): named sounds, pooled loops, browser voice / caption-only lines
import { crashSamples, scrapeLoop, skidLoop } from './crashsynth.js';   // vehicle crash / scrape / skid sounds, rendered once into buffers
import { createSqueal } from './skidsynth.js';   // the player's tyre squeal, synthesised live (?skid=old: the old loop, for A/B)
const SKID_OLD = (() => { try { return /[?&]skid=old\b/.test(location.search); } catch { return false; } })();
const SKID_SYNTH = (() => { try { return /[?&]skid=synth\b/.test(location.search); } catch { return false; } })();   // (A/B: a car's squeal synthesised, as before the recordings)

// Recorded effects that replace the synthesised ones once they are in assets/sounds (CC0 only: list each in
// assets/sounds/CREDITS.md). A tier lists file names relative to assets/sounds/; anything listed that fails to load,
// and any empty tier, falls back to src/crashsynth.js. Nothing listed: nothing is fetched (no 404s).
//   crash_light   bumps and knocks (impact < ~25 km/h)     crash_heavy  big hits (> ~60 km/h): metal + glass
//   crash_medium  everything between                         glass        layered over a heavy hit (sample tiers only)
//   scrape        a seamless loop: metal grinding along a wall  skid    a seamless loop: tyre squeal (a CAR's: a bike's
//                 squeal stays src/skidsynth.js)   skid_onset  one-shots: the bite as a slide starts   burnout  one-shot
// The car tyres (2026-10-25): Freesound 71740 / 71741 / 71737 by audible-edge, CC0, cut and looped (assets/sounds/CREDITS.md).
export const SFX_SAMPLES = { crash_light: [], crash_medium: [], crash_heavy: [], glass: [], scrape: [],
  skid: ['skid_car_loop.mp3'], skid_onset: ['skid_car_onset.mp3', 'skid_car_onset2.mp3'], burnout: ['burnout_car.mp3'] };
/** impact speed (m/s) -> crash intensity 0..1 (~7 km/h: 0.05 ... ~90 km/h and over: 1) */
export function crashIntensity(v) { return v == null || !(v >= 0) ? 0.55 : Math.max(0.05, Math.min(1, (v - 1.5) / 23)); }
const CRASH_TIER = I => (I < 0.3 ? 0 : I < 0.62 ? 1 : 2);
const CRASH_TIER_I = [0.18, 0.48, 0.85], CRASH_TIERS = ['crash_light', 'crash_medium', 'crash_heavy'], CRASH_VARIANTS = 4;

const SPEED_OF_SOUND = 343, MAX_DELAY = 2.9, TAU = 0.035;
const BUSES = ['sfx', 'vehicles', 'ambience', 'voice', 'radio', 'ui'];
const CHAT_DUCK = 0.35, CHAT_HOLD_MS = 300;   // online voice chat: the game's buses while a player talks (x0.35 ~ -9 dB), and how long one ping holds it
// ref / roll / max / from (fade start) / absorb (air) / hrtf / cap (concurrent) / wet (reverb send) / doppler / bus
const PROFILES = {
  voice:    { bus: 'voice', ref: 4, roll: 1, max: 36, from: 26, absorb: 55, hrtf: true, cap: 6, wet: 0.06 },     // (louder round you: 2026-10-02)
  shout:    { bus: 'voice', ref: 6, roll: 1, max: 70, from: 46, absorb: 90, hrtf: true, cap: 5, wet: 0.14 },
  chatter:  { bus: 'voice', ref: 3.5, roll: 1, max: 30, from: 18, absorb: 50, hrtf: true, cap: 4, wet: 0.04 },
  crowd:    { bus: 'ambience', ref: 10, roll: 1, max: 90, from: 50, absorb: 70, hrtf: false, cap: 2, wet: 0.1 },
  siren:    { bus: 'vehicles', ref: 15, roll: 1, max: 560, from: 380, absorb: 170, hrtf: true, cap: 4, wet: 0.25, doppler: true },
  heli:     { bus: 'vehicles', ref: 60, roll: 1, max: 1600, from: 1000, absorb: 260, hrtf: true, cap: 1, wet: 0.18, doppler: true },
  gun:      { bus: 'sfx', ref: 12, roll: 1, max: 380, from: 280, absorb: 150, hrtf: true, cap: 10, wet: 0.4 },
  boom:     { bus: 'sfx', ref: 60, roll: 1, max: 4000, from: 2500, absorb: 450, hrtf: false, cap: 6, wet: 0.4 },
  horn:     { bus: 'vehicles', ref: 8, roll: 1, max: 240, from: 160, absorb: 150, hrtf: true, cap: 5, wet: 0.2 },
  engine:   { bus: 'vehicles', ref: 4, roll: 1, max: 90, from: 55, absorb: 90, hrtf: false, cap: 8, wet: 0.04, doppler: true },
  bus:      { bus: 'vehicles', ref: 7, roll: 1, max: 170, from: 110, absorb: 110, hrtf: false, cap: 3, wet: 0.08, doppler: true },
  train:    { bus: 'vehicles', ref: 10, roll: 1, max: 320, from: 220, absorb: 160, hrtf: false, cap: 3, wet: 0.15, doppler: true },   // (the city trains: src/rail/audio.js, the two nearest and the one you ride)
  trainhorn: { bus: 'vehicles', ref: 25, roll: 1, max: 480, from: 300, absorb: 220, hrtf: false, cap: 2, wet: 0.3 },   // (a train's air horn: it carries; src/rail/audio.js)
  crossing: { bus: 'ambience', ref: 1, roll: 1.5, max: 6, from: 3.5, absorb: 25, hrtf: true, cap: 4, wet: 0 },
  birds:    { bus: 'ambience', ref: 5, roll: 1, max: 70, from: 45, absorb: 60, hrtf: true, cap: 3, wet: 0.08 },
  sfx:      { bus: 'sfx', ref: 3, roll: 1, max: 90, from: 60, absorb: 100, hrtf: true, cap: 16, wet: 0.1 },
  radio:    { bus: 'radio', ref: 2, roll: 1, max: 45, from: 28, absorb: 50, hrtf: true, cap: 1, wet: 0.05 },
};
for (const k in PROFILES) { const p = PROFILES[k]; p.name = k; p.n = 0; p.free = []; }
const ONE_SHOT_CAP = 36;
const UI_SOUNDS = new Set(['accept', 'pass', 'fail', 'click', 'objective', 'coin', 'pickup', 'note']);

// ---------------------------------------------------------------------------- the distance law
/** WebAudio 'inverse' distance gain (what the PannerNode applies). */
export function distanceGain(d, ref, roll) { return ref / (ref + roll * (Math.max(d, ref) - ref)); }
/** Extra fade to silence between `from` and `max` (the inverse law alone never reaches 0). */
export function edgeFade(d, from, max) {
  if (d <= from) return 1; if (d >= max) return 0;
  const t = (d - from) / (max - from); return 1 - t * t * (3 - 2 * t);
}
/** Air-absorption lowpass cutoff (Hz): highs fade faster than lows. occ 0..1 = how blocked by buildings. */
export function airCutoff(d, absorb, occ = 0) { return Math.max(260, Math.min(20000, 20000 * Math.exp(-d / absorb) * (1 - 0.7 * occ))); }
const occGain = occ => 1 - 0.5 * occ;   // -6 dB behind a building
const sendLaw = (d, ref) => ref / (ref + 0.28 * Math.max(0, d - ref));

// ---------------------------------------------------------------------------- emitter
let EID = 0;
class Emitter {
  constructor(S, prof, C = S.ctx, out = null, verb = S.verbIn) {
    this.S = S; this.p = prof; this.C = C; this.id = ++EID;
    this.input = C.createGain();
    let head = this.input;
    this.delay = null; this.maxDelay = Math.min(MAX_DELAY, prof.max / SPEED_OF_SOUND + 0.05);   // sized per profile
    if (prof.doppler) { this.delay = C.createDelay(this.maxDelay + 0.05); this.input.connect(this.delay); head = this.delay; }
    this.lpf = C.createBiquadFilter(); this.lpf.type = 'lowpass'; this.lpf.Q.value = -3; this.lpf.frequency.value = 20000;
    head.connect(this.lpf);
    this.g = C.createGain(); this.g.gain.value = 0;
    this.lpf.connect(this.g);
    const pn = this.pan = C.createPanner();
    pn.panningModel = prof.hrtf ? 'HRTF' : 'equalpower'; pn.distanceModel = 'inverse';
    pn.refDistance = prof.ref; pn.rolloffFactor = prof.roll; pn.maxDistance = prof.max;
    this.g.connect(pn);
    this.out = out || S.bus[prof.bus];
    this.send = null;
    if (prof.wet && verb) { this.send = C.createGain(); this.send.gain.value = 0; this.g.connect(this.send); this.send.connect(verb); }
    this.connected = false;
    // state
    this.x = 0; this.y = 0; this.z = 0; this.target = null; this.follow = null; this.h = 0;
    this.active = false; this.oneShot = false; this.releaseAt = 0; this.readyAt = 0; this.stealing = false;
    this.userGain = 1; this.dir = 1; this.ref = prof.ref; this.roll = prof.roll; this.max = prof.max; this.from = prof.from;
    this.d = 0; this.eff = 0; this.cut = 20000; this.occ = 0; this.occT = 0; this.occMin = 0; this.occAt = 0; this.lastG = -1; this.lastCut = -1; this.lastSend = -1;
    this.px = 1e9; this.py = 0; this.pz = 0; this.persistent = false;
    this.delayV = 0; this.jump = true; this.idleT = 0; this.src = null; this.onRelease = null; this.tag = '';
  }
  connect() { if (!this.connected) { this.pan.connect(this.out); this.connected = true; } }
  disconnect() { if (this.connected) { try { this.pan.disconnect(); } catch { /* not connected */ } this.connected = false; } }
  setRange(ref, roll, max) {
    const p = this.p;
    this.ref = ref ?? p.ref; this.roll = roll ?? p.roll; this.max = max ?? p.max;
    this.from = max != null ? Math.min(max * 0.65, p.from * max / p.max) : p.from;
    if (this.pan.refDistance !== this.ref) this.pan.refDistance = this.ref;
    if (this.pan.rolloffFactor !== this.roll) this.pan.rolloffFactor = this.roll;
    if (this.pan.maxDistance !== Math.max(this.max, this.ref + 0.01)) this.pan.maxDistance = Math.max(this.max, this.ref + 0.01);
  }
  // world position of the source this frame
  locate() {
    const t = this.target;
    if (t) { this.x = t.x; this.z = t.z; this.y = (t.y || 0) + this.h; }
    else if (this.follow) { const q = this.follow(); if (q) { this.x = q.x; this.z = q.z; this.y = q.y ?? (this.y); } }
  }
  /** Static placement straight ahead of a listener at the origin (OfflineAudioContext measurements). */
  setStatic(d, occ = 0) {
    const g = this.userGain * edgeFade(d, this.from, this.max) * occGain(occ);
    this.g.gain.value = g; this.lpf.frequency.value = airCutoff(d, this.p.absorb, occ);
    this.pan.positionX.value = 0; this.pan.positionY.value = 0; this.pan.positionZ.value = -Math.max(0.001, d);
    if (this.send) this.send.gain.value = this.p.wet * sendLaw(d, this.ref) * g;
    if (this.delay) this.delay.delayTime.value = Math.min(this.maxDelay, d / SPEED_OF_SOUND);
    this.d = d; this.eff = g * distanceGain(d, this.ref, this.roll); this.cut = this.lpf.frequency.value;
  }
}

// small reusable candidate list for "nearest N" pools (no per-frame allocation)
class Cands {
  constructor() { this.a = []; this.n = 0; }
  reset() { this.n = 0; }
  add(t, x, y, z, d2, v, a, k) {
    if (this.n >= this.a.length) this.a.push({ t: null, x: 0, y: 0, z: 0, d2: 0, v: 0, a: 0, k: 0 });
    const c = this.a[this.n++]; c.t = t; c.x = x; c.y = y; c.z = z; c.d2 = d2; c.v = v; c.a = a; c.k = k; return c;
  }
  // move the nearest K to the front (selection; K is small)
  nearest(K) {
    const a = this.a, n = this.n, m = Math.min(K, n);
    for (let i = 0; i < m; i++) { let b = i; for (let j = i + 1; j < n; j++) if (a[j].d2 < a[b].d2) b = j; if (b !== i) { const s = a[i]; a[i] = a[b]; a[b] = s; } }
    return m;
  }
  find(t, from, to) { for (let i = from; i < to; i++) if (this.a[i].t === t) return this.a[i]; return null; }
}

// ---------------------------------------------------------------------------- synth voices on pooled emitters
// state: 0 idle, 1 on, 2 fading out
// the audio play log's names for the pooled loops (a voice handed to a new siren / car / bus / pole / crowd)
const POOL_LOG = {
  siren: { kind: 'sfx', key: 'siren (police / SERT)', category: 'Vehicles' }, heli: { kind: 'sfx', key: 'POLAIR rotor', category: 'Vehicles' },
  engine: { kind: 'ambient', key: 'car engine (traffic)', category: 'Vehicles' }, bus: { kind: 'ambient', key: 'bus engine (traffic)', category: 'Vehicles' },
  crossing: { kind: 'ambient', key: 'crossing push-button ticks', category: 'Street ambience' }, crowd: { kind: 'ambient', key: 'crowd murmur (walla)', category: 'Street ambience' },
};
class PoolVoice {
  constructor(S, prof) { this.S = S; this.em = S._persistent(prof); this.target = null; this.state = 0; this.t = 0; this.amp = null; this.lx = 0; this.lz = 0; this.speed = 0; this.acc = 0; }
  assign(c, now) {
    this.target = c.t; this.state = 1; this.t = now; this.em.x = c.x; this.em.y = c.y; this.em.z = c.z; this.em.jump = true; this.lx = c.x; this.lz = c.z; this.speed = c.v; this.onAssign(c, now);
    const L = POOL_LOG[this.em.p.name];                                       // (a loop starting on someone new: once per assignment;
    if (L && (L !== POOL_LOG.crowd || this.S.babble)) AudioLog.play(L);       //  the murmur is silent until its real lines are ready)
  }
  release(now) { if (this.state === 1) { this.state = 2; this.t = now; this.onRelease(now); } }
  onAssign() {} onRelease() {}
  // speed / acceleration from the target's motion when it doesn't carry them
  track(c, dt) {
    const dx = c.x - this.lx, dz = c.z - this.lz; this.lx = c.x; this.lz = c.z;
    const v = c.v >= 0 ? c.v : (dt > 0 ? Math.min(40, Math.sqrt(dx * dx + dz * dz) / dt) : this.speed);
    const a = c.a !== undefined && c.a === c.a && c.k !== 9 ? c.a : (dt > 0 ? (v - this.speed) / dt : 0);
    this.acc += (a - this.acc) * Math.min(1, dt * 4); this.speed += (v - this.speed) * Math.min(1, dt * 8);
  }
}

class SirenVoice extends PoolVoice {
  constructor(S) {
    super(S, 'siren');
    const C = S.ctx, R = Math.random;
    this.osc = C.createOscillator(); this.osc.type = 'sawtooth'; this.osc.frequency.value = 1150;
    this.lfo = C.createOscillator(); this.lfo.type = 'triangle'; this.lfo.frequency.value = 0.21;
    this.depth = C.createGain(); this.depth.gain.value = 430;
    this.lfo.connect(this.depth); this.depth.connect(this.osc.frequency);
    const bp = C.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 0.8;
    const sh = C.createWaveShaper(); sh.curve = S._softClip; sh.oversample = 'none';
    this.amp = C.createGain(); this.amp.gain.value = 0;
    this.osc.connect(bp); bp.connect(sh); sh.connect(this.amp); this.amp.connect(this.em.input);
    this.osc.start(C.currentTime + R() * 0.2); this.lfo.start(C.currentTime + R() * 3);
    this.mode = 0; this.modeT = 0;
  }
  onAssign(c, now) { this.amp.gain.setTargetAtTime(0.32, now, 0.25); this.modeT = now + 3 + Math.random() * 5; }
  onRelease(now) { this.amp.gain.setTargetAtTime(0, now, 0.12); }
  tick(now) {
    if (now > this.modeT) {   // QPS: wail on the open road, yelp through intersections / when close
      this.mode = this.mode ? 0 : 1; this.modeT = now + (this.mode ? 2 + Math.random() * 3 : 4 + Math.random() * 6);
      this.lfo.frequency.setTargetAtTime(this.mode ? 3.3 : 0.21, now, 0.08);
      this.depth.gain.setTargetAtTime(this.mode ? 380 : 430, now, 0.08);
    }
  }
}

// cars: engine firing note + tyre roar; EVs are just tyres and a faint motor whine
const EV_MODELS = /model3|modely|atto|seal|dolphin/;
class EngineVoice extends PoolVoice {
  constructor(S) {
    super(S, 'engine');
    const C = S.ctx;
    this.osc = C.createOscillator(); this.osc.type = 'sawtooth'; this.osc.frequency.value = 28;
    this.elp = C.createBiquadFilter(); this.elp.type = 'lowpass'; this.elp.frequency.value = 300; this.elp.Q.value = 2;
    this.eng = C.createGain(); this.eng.gain.value = 0;
    this.osc.connect(this.elp); this.elp.connect(this.eng); this.eng.connect(this.em.input);
    this.noise = C.createBufferSource(); this.noise.buffer = S.white; this.noise.loop = true;
    const bp = C.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 850; bp.Q.value = 0.6;
    this.tyre = C.createGain(); this.tyre.gain.value = 0;
    this.noise.connect(bp); bp.connect(this.tyre); this.tyre.connect(this.em.input);
    this.osc.start(); this.noise.start(C.currentTime, Math.random() * 1.5);
    this.ev = false;
  }
  onAssign(c) { const m = c.t?.mesh?.userData?.model || ''; this.ev = EV_MODELS.test(m); this.speed = c.v >= 0 ? c.v : 0; this.acc = 0; }
  onRelease(now) { this.eng.gain.setTargetAtTime(0, now, 0.1); this.tyre.gain.setTargetAtTime(0, now, 0.1); }
  tick(now, dt, c) {
    this.track(c, dt);
    const v = this.speed, thr = Math.max(0, Math.min(1, this.acc / 1.4));
    const lo = v < 5 ? 0 : v < 11 ? 5 : v < 17 ? 11 : 17, hi = v < 5 ? 5 : v < 11 ? 11 : v < 17 ? 17 : 26;
    const rpm = 780 + Math.min(1, (v - lo) / (hi - lo)) * 2300 + thr * 450;
    const f = this.ev ? 180 + v * 22 : rpm / 30;               // 4-cyl 4-stroke: 2 firings per rev
    this.osc.frequency.setTargetAtTime(f, now, 0.08);
    this.elp.frequency.setTargetAtTime(this.ev ? 900 : 180 + rpm * 0.14, now, 0.1);
    this.eng.gain.setTargetAtTime(this.ev ? (v < 8 ? 0.012 : 0.004) : 0.05 + 0.1 * thr, now, 0.1);
    this.tyre.gain.setTargetAtTime(0.12 * Math.min(1.2, Math.pow(v / 14, 1.5)), now, 0.1);
  }
}

// Brisbane City Council bus (and the SERT BearCat): 6-cyl diesel, turbo, air brakes, doors
class BusVoice extends PoolVoice {
  constructor(S) {
    super(S, 'bus');
    const C = S.ctx;
    this.o1 = C.createOscillator(); this.o1.type = 'sawtooth'; this.o1.frequency.value = 33;
    this.o2 = C.createOscillator(); this.o2.type = 'square'; this.o2.frequency.value = 16.5;
    this.lp = C.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 260; this.lp.Q.value = 1.4;
    this.eng = C.createGain(); this.eng.gain.value = 0;
    this.o1.connect(this.lp); this.o2.connect(this.lp); this.lp.connect(this.eng); this.eng.connect(this.em.input);
    this.rn = C.createBufferSource(); this.rn.buffer = S.brown; this.rn.loop = true;
    const rbp = C.createBiquadFilter(); rbp.type = 'bandpass'; rbp.frequency.value = 380; rbp.Q.value = 0.9;
    this.rattle = C.createGain(); this.rattle.gain.value = 0;
    this.rn.connect(rbp); rbp.connect(this.rattle); this.rattle.connect(this.em.input);
    this.wn = C.createBufferSource(); this.wn.buffer = S.white; this.wn.loop = true;
    this.tbp = C.createBiquadFilter(); this.tbp.type = 'bandpass'; this.tbp.frequency.value = 2600; this.tbp.Q.value = 9;
    this.turbo = C.createGain(); this.turbo.gain.value = 0;
    const tyb = C.createBiquadFilter(); tyb.type = 'bandpass'; tyb.frequency.value = 650; tyb.Q.value = 0.7;
    this.tyre = C.createGain(); this.tyre.gain.value = 0;
    this.wn.connect(this.tbp); this.tbp.connect(this.turbo); this.turbo.connect(this.em.input);
    this.wn.connect(tyb); tyb.connect(this.tyre); this.tyre.connect(this.em.input);
    this.o1.start(); this.o2.start(); this.rn.start(C.currentTime, Math.random()); this.wn.start(C.currentTime, Math.random());
    this.dw = 0; this.v0 = 0; this.pull = 0; this.truck = false;
  }
  onAssign(c) { this.dw = c.t?.dwell || 0; this.speed = c.v >= 0 ? c.v : 0; this.v0 = this.speed > 2.5 ? 1 : 0; this.acc = 0; this.pull = 0; this.truck = c.k === 2; }
  onRelease(now) { for (const g of [this.eng, this.rattle, this.turbo, this.tyre]) g.gain.setTargetAtTime(0, now, 0.15); }
  tick(now, dt, c) {
    this.track(c, dt);
    const car = c.t, v = this.speed, S = this.S;
    // events: stopping at a bus stop (dwell starts), doors closing, pulling away, stopping at lights
    let dwelling = false;
    if (!this.truck && car) {
      const dw = car.dwell || 0;
      if (dw > 0 && this.dw <= 0) { S._airBrake(this.em, 1); S._later(this.em, 0.9, 'doorOpen'); }
      if (dw <= 0.9 && this.dw > 0.9) S._later(this.em, 0, 'doorClose');
      if (dw <= 0 && this.dw > 0) this.pull = 3.5;
      this.dw = dw; dwelling = dw > 0;
    }
    // came to rest at lights / in a queue: the air brakes let go ("pssht"); once per stop
    if (v > 2.5) this.v0 = 1;
    else if (v < 0.3 && this.v0) { this.v0 = 0; if (!dwelling && Math.random() < 0.7) S._airBrake(this.em, 0.55); }
    if (this.pull > 0) this.pull -= dt;
    const thr = Math.max(this.pull > 0 ? 0.9 : 0, Math.min(1, this.acc / 0.8));
    const rpm = 640 + Math.min(1, v / 14) * 1100 + thr * 500;
    const f = rpm / 20;                                        // 6-cyl 4-stroke: 3 firings per rev
    this.o1.frequency.setTargetAtTime(f, now, 0.12); this.o2.frequency.setTargetAtTime(f * 0.5, now, 0.12);
    this.lp.frequency.setTargetAtTime(200 + thr * 260 + v * 8, now, 0.15);
    this.eng.gain.setTargetAtTime(0.09 + 0.12 * thr, now, 0.15);
    this.rattle.gain.setTargetAtTime(0.05 + 0.04 * thr, now, 0.2);
    this.turbo.gain.setTargetAtTime(0.012 * thr * Math.min(1, v / 6 + 0.3), now, 0.3);
    this.tbp.frequency.setTargetAtTime(2200 + rpm * 0.6, now, 0.3);
    this.tyre.gain.setTargetAtTime(0.1 * Math.min(1.2, Math.pow(v / 13, 1.5)), now, 0.1);
  }
}

// Brisbane audio-tactile push button (Polara-style): slow "tock" locating tone while you wait, a "pew" and rapid
// ticking while the green man shows. Ticks are scheduled ~0.2 s ahead on the audio clock from persistent nodes.
class CrossingVoice extends PoolVoice {
  constructor(S) {
    super(S, 'crossing');
    const C = S.ctx;
    this.n = C.createBufferSource(); this.n.buffer = S.white; this.n.loop = true;
    this.bp = C.createBiquadFilter(); this.bp.type = 'bandpass'; this.bp.frequency.value = 1100; this.bp.Q.value = 4;
    this.env = C.createGain(); this.env.gain.value = 0;
    this.n.connect(this.bp); this.bp.connect(this.env); this.env.connect(this.em.input);
    this.body = C.createOscillator(); this.body.type = 'sine'; this.body.frequency.value = 1150;
    this.benv = C.createGain(); this.benv.gain.value = 0;
    this.body.connect(this.benv); this.benv.connect(this.em.input);
    this.n.start(C.currentTime, Math.random()); this.body.start();
    this.next = 0; this.walk = 'R'; this.pole = null;
  }
  onAssign(c, now) { this.pole = c.t; this.walk = ''; this.next = now + 0.05 + Math.random() * 0.3; }
  onRelease(now) { this.env.gain.cancelScheduledValues(now); this.env.gain.setTargetAtTime(0, now, 0.02); this.benv.gain.cancelScheduledValues(now); this.benv.gain.setTargetAtTime(0, now, 0.02); }
  tick(now, dt, c, walk) {
    if (walk !== this.walk) {
      if (walk === 'G' && this.walk) { this._pew(now + 0.02); this.next = now + 0.24; }   // green man: "pew", then rapid ticks
      else if (this.walk === 'G') this.next = now + 0.5;                                   // walk over: back to the locator
      this.walk = walk;
    }
    const until = now + 0.22;
    while (this.next < until) {
      const t = Math.max(this.next, now + 0.005);
      if (this.walk === 'G') this._tick(t, 2300, 0.9, 0.012); else this._tick(t, 950, 1, 0.03);
      this.next = t + (this.walk === 'G' ? 0.095 : 1.0);
    }
  }
  _tick(t, f, v, dec) {
    this.bp.frequency.setValueAtTime(f, t); this.body.frequency.setValueAtTime(f * 1.05, t);
    this.env.gain.setValueAtTime(0.95 * v, t); this.env.gain.setTargetAtTime(0, t + 0.002, dec * 0.35);
    this.benv.gain.setValueAtTime(0.065 * v, t); this.benv.gain.setTargetAtTime(0, t + 0.002, dec * 0.5);
  }
  _pew(t) {   // the walk "laser": a quick falling chirp
    const C = this.S.ctx, o = C.createOscillator(), g = C.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(2700, t); o.frequency.exponentialRampToValueAtTime(700, t + 0.16);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.13, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(g); g.connect(this.em.input); o.start(t); o.stop(t + 0.22);
  }
}

// crowd murmur: a looped walla of 12 talkers made from real crowd lines (renderWalla; silent until it's ready)
class CrowdVoice extends PoolVoice {
  constructor(S) { super(S, 'crowd'); this.src = null; this.amp = S.ctx.createGain(); this.amp.gain.value = 0; this.amp.connect(this.em.input); this.level = 0; }
  ensure() {
    if (this.src || !this.S.babble) return;
    const C = this.S.ctx; this.src = C.createBufferSource(); this.src.buffer = this.S.babble; this.src.loop = true;
    this.src.playbackRate.value = 0.94 + Math.random() * 0.12; this.src.connect(this.amp); this.src.start(C.currentTime, Math.random() * 6);
  }
  onAssign(c, now) { this.ensure(); this.level = -1; }
  onRelease(now) { this.amp.gain.setTargetAtTime(0, now, 0.4); this.level = -1; }
  tick(now, dt, c, level) {
    if (!this.src) { this.ensure(); if (!this.src) return; }
    if (Math.abs(level - this.level) > 0.02) { this.level = level; this.amp.gain.setTargetAtTime(level, now, 0.6); }
  }
}

// POLAIR 2 (Bell 429): 395 rpm x 4 blades = 26.3 Hz blade slap, tail rotor buzz, turbine whine
const ROTOR_HZ = 395 / 60 * 4, TAIL_HZ = 160;
class RotorVoice extends PoolVoice {
  constructor(S) {
    super(S, 'heli');
    const C = S.ctx, air = this.em.input;
    const src = C.createBufferSource(); src.buffer = S.brown; src.loop = true;
    const bp = C.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 0.7;
    const vca = C.createGain(); vca.gain.value = 0.12;
    src.connect(bp); bp.connect(vca);
    const lfo = C.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = ROTOR_HZ;
    const shaper = C.createWaveShaper(), curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const x = i / 255 * 2 - 1; curve[i] = Math.pow(Math.max(0, x), 7); }
    shaper.curve = curve;
    const depth = C.createGain(); depth.gain.value = 1.6;
    lfo.connect(shaper); shaper.connect(depth); depth.connect(vca.gain);
    const thump = C.createOscillator(); thump.type = 'sine'; thump.frequency.value = ROTOR_HZ * 2;
    const tg = C.createGain(); tg.gain.value = 0.05; thump.connect(tg);
    const tail = C.createOscillator(); tail.type = 'sawtooth'; tail.frequency.value = TAIL_HZ;
    const tlp = C.createBiquadFilter(); tlp.type = 'lowpass'; tlp.frequency.value = 700;
    const tailG = C.createGain(); tailG.gain.value = 0.02; tail.connect(tlp); tlp.connect(tailG);
    const wh = C.createBufferSource(); wh.buffer = S.white; wh.loop = true;
    const wbp = C.createBiquadFilter(); wbp.type = 'bandpass'; wbp.frequency.value = 5200; wbp.Q.value = 6;
    const wg = C.createGain(); wg.gain.value = 0.012; wh.connect(wbp); wbp.connect(wg);
    this.amp = C.createGain(); this.amp.gain.value = 0;
    vca.connect(this.amp); tg.connect(this.amp); tailG.connect(this.amp); wg.connect(this.amp); this.amp.connect(air);
    this.nodes = [src, lfo, thump, tail, wh];
    for (const n of this.nodes) n.start();
    this.hx = 0; this.hz = 1;
  }
  onRelease(now) { this.amp.gain.setTargetAtTime(0, now, 0.4); }
  tick(now, dt, H, fade) {
    const sp = Math.hypot(H.vx || 0, H.vz || 0);
    if (sp > 2) { this.hx = H.vx / sp; this.hz = H.vz / sp; }
    // directivity: blade-vortex slap is loudest ahead of the aircraft
    const P = this.S.P, dx = P.x - H.x, dz = P.z - H.z, l = Math.hypot(dx, dz) || 1;
    const front = Math.max(0, (dx * this.hx + dz * this.hz) / l);
    this.amp.gain.setTargetAtTime(fade * 1.15 * (0.7 + 0.3 * front), now, 0.15);
  }
}

// ---------------------------------------------------------------------------- walla (the crowd murmur)
// "Walla", as film sound calls it: real crowd lines in the game's own Aussie voices (the agent service's voice cache),
// layered talker by talker with the gaps people leave, into a seamless loop, a little low-passed so no single word
// stands out. It replaces formant babble (a sawtooth through jumping vowel filters), which sounded like aliens talking.
async function renderWalla(sr, secs, talkers, clips, seed) {
  let s = seed >>> 0; const R = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const X = 0.6, len = Math.ceil(sr * (secs + X));
  const oc = new OfflineAudioContext(1, len, sr);
  const lp = oc.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600; lp.Q.value = 0.5;
  const hp = oc.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 160;
  lp.connect(hp); hp.connect(oc.destination);
  for (let v = 0; v < talkers; v++) {
    const g = oc.createGain(); g.gain.value = (0.35 + R() * 0.65) * 0.3; g.connect(lp);
    let t = R() * 1.5 - 0.5;
    while (t < secs + X) {
      const b = clips[Math.floor(R() * clips.length)];
      const src = oc.createBufferSource(); src.buffer = b; src.playbackRate.value = 0.97 + R() * 0.06;
      src.connect(g);
      const off = (R() < 0.5 ? R() * b.duration * 0.5 : 0) + (t < 0 ? -t : 0);
      if (off < b.duration - 0.2) src.start(Math.max(0, t), off);
      t += (b.duration - off) / src.playbackRate.value + 0.25 + R() * 1.1;
    }
  }
  const buf = await oc.startRendering();
  // loop crossfade: the tail's last X s blended into the head, then trimmed
  const d = buf.getChannelData(0), n = Math.floor(sr * secs), xf = Math.floor(sr * X);
  let peak = 1e-6;
  for (let i = 0; i < xf; i++) { const w = i / xf; d[i] = d[i] * w + d[n + i] * (1 - w); }
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(d[i]));
  const outB = new AudioBuffer({ length: n, sampleRate: sr, numberOfChannels: 1 }), od = outB.getChannelData(0);
  const k = 0.55 / peak; for (let i = 0; i < n; i++) od[i] = d[i] * k;
  return outB;
}

// street reverb: early reflections off the facades, then a diffuse tail whose highs die first
function streetIR(C) {
  const sr = C.sampleRate, len = Math.floor(sr * 1.1), b = C.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch); let lp = 0;
    for (const [ms, g] of [[11, 0.5], [23, 0.4], [37, 0.33], [52, 0.26], [71, 0.2], [96, 0.15]]) { const i = Math.floor(sr * (ms + (ch ? 3 : 0) + Math.random() * 4) / 1000); if (i < len) d[i] += g * (Math.random() < 0.5 ? -1 : 1); }
    for (let i = Math.floor(sr * 0.02); i < len; i++) {
      const t = i / sr, a = Math.exp(-t * 4.6) * 0.3, k = Math.min(0.95, 0.25 + t * 0.9);
      lp = lp * k + (Math.random() * 2 - 1) * (1 - k); d[i] += lp * a * 2.2;
    }
  }
  return b;
}

// ============================================================================ Sfx
export class Sfx {
  constructor() {
    this.ctx = null;
    this.voice = null;
    this.speaking = 0;
    this.listener = null;      // the player (legacy readers: busjack, knock, ragdoll use .x/.z)
    this.game = null;          // window.__game (camera, crime, swat, traffic, peds, RN, world, time ...)
    this.bus = {};
    this.P = { x: 0, y: 1.6, z: 0 };              // distance reference: the player's head
    this.Lc = { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: -1, ux: 0, uy: 1, uz: 0 };   // camera (listener) frame
    this.active = []; this.oneShots = 0; this.all = 0;
    this.lastVehicle = null;
    this.stats = { created: 0, stolen: 0, rejected: 0, sourcesStarted: 0, sourcesEnded: 0, nodesMade: 0, frames: 0, updateMs: 0, maxUpdateMs: 0 };
    this._lastUpd = 0; this._frozen = false; this._suspended = false;
  }
  get ready() { return !!this.ctx; }
  get vehicle() { return this.game?.player?.driving || null; }
  start() {
    if (this.ctx) return;
    const C = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    this._instrument(C);
    // output: buses -> world (pause mute) -> limiter -> master -> speakers
    this.out = C.createGain(); this.out.gain.value = 1.0; this.out.connect(C.destination);   // (was 0.85; the limiter guards the top)
    const L = this.limiter = C.createDynamicsCompressor();
    // A safety limiter, not a compressor: at -9 dB it took ~6 dB off every spoken word (measured 30 Sep 2026: a T reply
    // at 1.6 m peaked at -9.5 dBFS with 6 dB of gain reduction, speech sitting at -24..-30 dBFS). It now only catches
    // real overs.
    L.threshold.value = -3; L.knee.value = 2; L.ratio.value = 20; L.attack.value = 0.002; L.release.value = 0.15;
    // The compressor's 2 ms attack lets the front of a very loud bang through: a rocket measured 1.08-1.25 after it, and past 1.0 the speakers square it off (tools/perf/rpg_first.mjs).
    // So a last catch: exactly unity to 0.8 (-2 dB), everything normal untouched, then a soft shoulder to 0.98. It takes up to 1.5 in (the gain below: a shaper's curve only spans -1..1); no oversampling, so no delay.
    if (C.createWaveShaper) {
      const pre = C.createGain(), catchIt = C.createWaveShaper(), TOP = 1.5, N = 4097, curve = new Float32Array(N);
      for (let i = 0; i < N; i++) { const a = (i / (N - 1) * 2 - 1) * TOP, m = Math.abs(a); curve[i] = Math.sign(a) * (m < 0.8 ? m : 0.8 + 0.18 * Math.tanh((m - 0.8) / 0.18)); }
      pre.gain.value = 1 / TOP; catchIt.curve = curve; catchIt.oversample = 'none';
      L.connect(pre); pre.connect(catchIt); catchIt.connect(this.out);
    } else L.connect(this.out);
    this.world = C.createGain(); this.world.connect(L);
    this.analyser = C.createAnalyser(); this.analyser.fftSize = 2048; L.connect(this.analyser);
    this._abuf = new Float32Array(2048);
    // voices +9 dB over the world (the HRTF panner costs ~4 dB face to face, measured): people talking around you are the
    // one thing you must hear, and they duck the rest (update). (+6 dB was too quiet in play: 2026-10-02)
    const lvl = this.lvl = { sfx: 1, vehicles: 1, ambience: 1, voice: 2.8, radio: 1, ui: 1 };
    this.duck = 1;                                // dialogue ducking of the world buses (update)
    this.chatK = 1; this.chatAt = -1e9;           // online voice chat ducking (chatHeard): another player talking comes first
    for (const b of BUSES) { const g = C.createGain(); g.gain.value = lvl[b]; g.connect(b === 'ui' ? L : this.world); this.bus[b] = g; }
    this.master = this.bus.sfx;      // legacy: modules that connect to sfx.master are world sfx
    // street reverb
    this.verbIn = C.createGain();
    const conv = C.createConvolver(); conv.buffer = streetIR(C);
    const vr = C.createGain(); vr.gain.value = 0.55;
    this.verbIn.connect(conv); conv.connect(vr); vr.connect(this.world);
    // noise buffers (swat_fx.js / knock.js reuse these)
    const len = C.sampleRate * 2, buf = C.createBuffer(1, len, C.sampleRate), d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    this.brown = buf;
    const wb = C.createBuffer(1, len, C.sampleRate), wd = wb.getChannelData(0);
    for (let i = 0; i < len; i++) wd[i] = Math.random() * 2 - 1;
    this.white = wb;
    const sc = new Float32Array(257); for (let i = 0; i < 257; i++) { const x = i / 128 - 1; sc[i] = Math.tanh(x * 2.2) / Math.tanh(2.2); }
    this._softClip = sc;
    // distant city: a low rumble bed (non-positional: it comes from everywhere)
    const amb = C.createBufferSource(); amb.buffer = buf; amb.loop = true;
    const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420;
    this.ambGain = C.createGain(); this.ambGain.gain.value = 0.16;
    amb.connect(lp).connect(this.ambGain).connect(this.bus.ambience); amb.start();
    // the player's own scooter / car: motor + road noise, close and non-positional
    this.motor = C.createOscillator(); this.motor.type = 'sawtooth'; this.motor.frequency.value = 120;
    const mf = C.createBiquadFilter(); mf.type = 'bandpass'; mf.frequency.value = 900; mf.Q.value = 2;
    this.motorGain = C.createGain(); this.motorGain.gain.value = 0;
    this.motor.connect(mf).connect(this.motorGain).connect(this.bus.vehicles); this.motor.start();
    this.motor2 = C.createOscillator(); this.motor2.type = 'sine'; this.motor2.frequency.value = 240;
    this.motor2.connect(this.motorGain); this.motor2.start();
    const rn = C.createBufferSource(); rn.buffer = wb; rn.loop = true;
    const rf = C.createBiquadFilter(); rf.type = 'bandpass'; rf.frequency.value = 1500; rf.Q.value = 0.7;
    this.roadGain = C.createGain(); this.roadGain.gain.value = 0;
    rn.connect(rf).connect(this.roadGain).connect(this.bus.vehicles); rn.start();
    // pools
    this.sirens = [0, 1, 2, 3].map(() => new SirenVoice(this));
    this.engines = Array.from({ length: 6 }, () => new EngineVoice(this));
    this.buses = [0, 1, 2].map(() => new BusVoice(this));
    this.crossings = [0, 1, 2, 3].map(() => new CrossingVoice(this));
    this.crowds = [0, 1].map(() => new CrowdVoice(this));
    this.rotor = null;
    this._pools = [...this.sirens, ...this.engines, ...this.buses, ...this.crossings, ...this.crowds];
    this._sweepAt = 0;
    this.cSiren = new Cands(); this.cEng = new Cands(); this.cBus = new Cands(); this.cX = new Cands(); this.cCrowd = new Cands();
    // the crowd murmur: real crowd lines layered (setWalla, once the agent service is up: src/voices.js warmReal); until
    // then, none. (It was synthesized formant babble, and passers-by "chatted" in it: the user heard aliens talking.)
    this.babble = null;
    this.nextBird = 2; this._occI = 0; this._fakeCop = null; this._urlCache = new Map();
    this.game = window.__game || null;
    const pl = this.game?.player; if (pl) { this.P.x = pl.x; this.P.z = pl.z; this.P.y = (pl.y || 0) + 1.5; }
    // pause / big map / hidden tab: the game stops calling update() -> mute the world, later suspend the context
    this._lastUpd = performance.now();
    this._watch = setInterval(() => this._watchdog(), 100);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this._freeze(true); });
    if (!Voices.sfx) Voices.sfx = this;      // src/voices.js plays positioned lines through playSpatialBuffer()
    if (!Voices.ready && !Voices._loading) { Voices._loading = true; Voices.load().catch(() => {}); }
    // crash sounds: one render per tier now (a few ms each), recorded samples if any are listed (SFX_SAMPLES)
    this._loadSamples();
    setTimeout(() => { for (let k = 0; k < 3; k++) if (!this._crashPool?.[k]?.length) this._renderCrash(k); }, 400);
    this.pickVoice();
    if (speechSynthesis.onvoiceschanged !== undefined) speechSynthesis.onvoiceschanged = () => this.pickVoice();
  }
  /** the voice bus (GainNode) for code that builds its own speech chain; null before the Start click */
  get voiceBus() { return this.bus.voice || null; }
  pickVoice() {
    const vs = speechSynthesis.getVoices();
    const au = vs.filter(v => /en[-_]AU/i.test(v.lang) || /Australia|Natasha|William|James|Catherine|Karen|\bLee\b/i.test(v.name));
    this.aussie = au.length > 0;
    this.male = au.filter(v => /William|James|Lee|Male/i.test(v.name));
    this.female = au.filter(v => /Natasha|Catherine|Karen|Female/i.test(v.name));
    // no Australian voice installed: fall back to UK/NZ, then US, and lean on the Strine spelling
    this.voices = au.length ? au : vs.filter(v => /en-(NZ|GB)/i.test(v.lang));
    if (!this.voices.length) this.voices = vs.filter(v => /en-/i.test(v.lang));
    this.fallbackMale = this.voices.filter(v => /David|Mark|George|Guy|Male|Daniel|Ryan/i.test(v.name));
  }
  get t() { return this.ctx ? this.ctx.currentTime : 0; }   // (0 before sfx.start(): the sound calls then do nothing)

  // ---------------------------------------------------------------- bookkeeping
  _instrument(C) {   // count sources started / ended (leak check in audioDebug)
    const st = this.stats;
    for (const m of ['createOscillator', 'createBufferSource', 'createConstantSource']) {
      const f = C[m]; if (!f) continue;
      C[m] = function () { const n = f.apply(this, arguments); st.nodesMade++; st.sourcesStarted++; n.addEventListener('ended', () => { st.sourcesEnded++; }); return n; };
    }
    for (const m of ['createGain', 'createBiquadFilter', 'createPanner', 'createDelay', 'createWaveShaper', 'createStereoPanner', 'createConvolver', 'createDynamicsCompressor', 'createMediaElementSource']) {
      const f = C[m]; if (!f) continue;
      C[m] = function () { st.nodesMade++; return f.apply(this, arguments); };
    }
  }
  _persistent(name) {
    const p = PROFILES[name], em = new Emitter(this, p);
    em.persistent = true; em.h = 0;
    this.stats.created++;
    return em;
  }
  _gy(x, z) { const W = this.game?.W; return W?.groundY ? W.groundY(x, z) : 0; }
  /** the audio play log for a recorded clip played by its own chain (src/rail/audio.js) */
  logClip(key, dur) { AudioLog.play({ kind: 'sfx', key, category: 'Trains', source: 'recorded', dur }); }
  /** a recorded line about to be said, fetched and decoded ahead (public build only: src/voices.js prefetch) */
  prefetchVoice(text, voice, emotion, delivery) { Voices.prefetch(text, voice, emotion, delivery); }
  /** A one-shot emitter at (x, y, z) for `dur` seconds, or null (out of range / not loud enough to win a slot).
   *  o: { gain, target, follow, ref, max, roll, h (height above target), tag, occ (0..1: muffled at least this much - a
   *  voice inside a vehicle: the occlusion lowpass and gain, whatever the buildings) } */
  oneShot(name, x, y, z, dur = 2, o = null) {
    if (!this.ctx) return null;
    const p = PROFILES[name] || PROFILES.sfx, P = this.P;
    const max = o?.max ?? p.max, ref = o?.ref ?? p.ref, roll = o?.roll ?? p.roll;
    const dx = x - P.x, dy = y - P.y, dz = z - P.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d >= max) { this.stats.rejected++; return null; }
    const est = (o?.gain ?? 1) * distanceGain(d, ref, roll) * edgeFade(d, o?.max != null ? Math.min(max * 0.65, p.from * max / p.max) : p.from, max);
    if (est < 0.0005) { this.stats.rejected++; return null; }
    // voice limiting: profile cap, then the global one-shot cap -> steal the quietest if we are louder
    if (p.n >= p.cap && !this._steal(p, est)) { this.stats.rejected++; return null; }
    if (this.oneShots >= ONE_SHOT_CAP && !this._steal(null, est)) { this.stats.rejected++; return null; }
    const now = this.ctx.currentTime;
    let em = null;
    for (let i = p.free.length - 1; i >= 0; i--) if (p.free[i].readyAt <= now) { em = p.free[i]; p.free[i] = p.free[p.free.length - 1]; p.free.pop(); break; }
    if (!em) { em = new Emitter(this, p); this.stats.created++; }
    em.setRange(o?.ref, o?.roll, o?.max);
    em.x = x; em.y = y; em.z = z; em.target = o?.target || null; em.follow = o?.follow || null; em.h = o?.h ?? 0;
    em.userGain = o?.gain ?? 1; em.dir = 1; em.oneShot = true; em.stealing = false; em.src = null; em.onRelease = null; em.talking = false;
    em.releaseAt = now + dur + (p.doppler ? Math.min(MAX_DELAY, d / SPEED_OF_SOUND) : 0);   // + time of flight through the delay line
    em.occMin = Math.max(0, Math.min(1, o?.occ || 0));
    em.occ = em.occMin; em.occT = em.occMin; em.occAt = 0; em.lastG = -1; em.lastCut = -1; em.lastSend = -1; em.jump = true; em.tag = o?.tag || '';
    em.g.gain.cancelScheduledValues(now); em.g.gain.setValueAtTime(0, now);
    em.connect();
    em.active = true; p.n++; this.oneShots++;
    this.active.push(em);
    this._place(em, now, 0, true);
    return em;
  }
  /** Legacy helper: an emitter input node at (x, z) for code that builds its own nodes (null when out of range). */
  at(x, z, name = 'sfx', dur = 2, y = null) {
    const em = this.oneShot(name, x, y ?? this._gy(x, z) + (name === 'voice' || name === 'shout' ? 1.6 : 0.8), z, dur);
    return em ? em.input : null;
  }
  /** Let go of an emitter from oneShot() early (e.g. a long-lived one): fades out, back to the pool. */
  releaseEmitter(em, fade = 0.08) { if (!em || !em.active || !this.ctx) return; em.releaseAt = Math.min(em.releaseAt, this.ctx.currentTime); this._release(em, fade); }
  _steal(p, est) {
    let w = null;
    for (const em of this.active) if (em.oneShot && !em.stealing && (!p || em.p === p) && (!w || em.eff < w.eff)) w = em;
    if (!w || w.eff >= est) return false;
    this._release(w, 0.04); this.stats.stolen++;
    return true;
  }
  _release(em, fade = 0.05) {
    if (!em.active) return;
    const now = this.ctx.currentTime;
    em.active = false; em.stealing = true;
    em.g.gain.cancelScheduledValues(now); em.g.gain.setTargetAtTime(0, now, fade / 3);
    if (em.src) { try { em.src.stop(now + fade + 0.02); } catch { /* ended */ } em.src = null; }
    em.p.n--; if (em.oneShot) this.oneShots--;
    // it goes back to the free list once whatever was connected to it has certainly ended
    em.readyAt = Math.max(em.releaseAt, now + fade) + 0.35;
    em.p.free.push(em);
    const cb = em.onRelease; em.onRelease = null; if (cb) cb();
  }

  // ---------------------------------------------------------------- per frame
  // world position -> panner position (camera-true direction, player-true distance), gains, filter, Doppler delay
  _place(em, now, dt, first = false) {
    const P = this.P, L = this.Lc;
    // (never a non-finite AudioParam: a source with no height yet (a follow() giving x / z only) sits at the listener's;
    //  one with no position at all, or a bad listener / camera (a teleport and a photo camera in the same frame), waits)
    if (!Number.isFinite(em.y)) em.y = Number.isFinite(P.y) ? P.y : 0;
    if (!Number.isFinite(em.x) || !Number.isFinite(em.z) || !Number.isFinite(P.x) || !Number.isFinite(P.z) || !Number.isFinite(L.x) || !Number.isFinite(L.y) || !Number.isFinite(L.z)) return;
    const dx = em.x - P.x, dy = em.y - P.y, dz = em.z - P.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    let cx = em.x - L.x, cy = em.y - L.y, cz = em.z - L.z;
    const cl = Math.sqrt(cx * cx + cy * cy + cz * cz);
    if (cl > 1e-3) { cx /= cl; cy /= cl; cz /= cl; } else { cx = L.fx; cy = L.fy; cz = L.fz; }
    const pn = em.pan, px = L.x + cx * d, py = L.y + cy * d, pz = L.z + cz * d;
    if (!Number.isFinite(px + py + pz + d)) return;
    if (first || Math.abs(px - em.px) + Math.abs(py - em.py) + Math.abs(pz - em.pz) > 0.004) {
      pn.positionX.value = px; pn.positionY.value = py; pn.positionZ.value = pz; em.px = px; em.py = py; em.pz = pz;
    }
    em.d = d;
    // occlusion (a building between the player and the source), smoothed
    em.occ += (em.occT - em.occ) * (first ? 1 : Math.min(1, dt * 4));
    const fade = edgeFade(d, em.from, em.max), og = occGain(em.occ);
    const g = em.userGain * em.dir * fade * og;
    em.eff = g * distanceGain(d, em.ref, em.roll);
    if (first) { em.g.gain.setValueAtTime(g, now); em.lastG = g; }
    else if (Math.abs(g - em.lastG) > 0.004 || (g === 0) !== (em.lastG === 0)) { em.g.gain.setTargetAtTime(g, now, TAU); em.lastG = g; }
    const cut = airCutoff(d, em.p.absorb, em.occ);
    if (first) { em.lpf.frequency.cancelScheduledValues(now); em.lpf.frequency.setValueAtTime(cut, now); em.lastCut = cut; }
    else if (Math.abs(cut - em.lastCut) > em.lastCut * 0.03) { em.lpf.frequency.setTargetAtTime(cut, now, 0.05); em.lastCut = cut; }
    em.cut = cut;
    if (em.send) { const s = em.p.wet * sendLaw(d, em.ref) * em.userGain * em.dir * fade * (0.6 + 0.4 * og); if (Math.abs(s - em.lastSend) > 0.003) { em.send.gain.setTargetAtTime(s, now, TAU); em.lastSend = s; } }
    if (em.delay) {
      const tgt = Math.min(em.maxDelay, d / SPEED_OF_SOUND);
      if (em.jump || Math.abs(tgt - em.delayV) > 0.25) { em.delay.delayTime.cancelScheduledValues(now); em.delay.delayTime.setValueAtTime(tgt, now); em.jump = false; }
      else em.delay.delayTime.setTargetAtTime(tgt, now, 0.06);
      em.delayV = tgt;
    }
  }
  /** online voice chat: a player is being heard right now (src/multiplayer/voice.js, 10 times a second while one talks) */
  chatHeard() { this.chatAt = performance.now(); }
  update(dt, st) {
    if (!this.ctx) return;
    const t0 = performance.now();
    this.listener = st.listener;
    if (!this.game) this.game = window.__game || null;
    this._lastUpd = t0;
    if (this._frozen) this._thaw();
    const C = this.ctx, now = C.currentTime, G = this.game, pl = st.listener || G?.player;
    // --- the player's own scooter / car (non-positional)
    const r = st.riding ? 1 : 0, wh = st.wheelie || 0;      // (wh 0..1: the front up on a wheelie - the motor whines up with it, src/wheelie.js)
    this.motor.frequency.setTargetAtTime((90 + st.speed * 55) * (1 + 0.45 * wh), now, 0.1);
    this.motor2.frequency.setTargetAtTime((180 + st.speed * 110) * (1 + 0.6 * wh), now, 0.1);
    this.motorGain.gain.setTargetAtTime(r * (0.015 + st.throttle * 0.03 + 0.035 * wh), now, 0.1);
    this.roadGain.gain.setTargetAtTime(r * Math.min(0.05, st.speed * 0.008), now, 0.1);
    if (pl?.driving) this.lastVehicle = pl.driving;
    // --- dialogue ducking: someone speaking within ~9 m pulls traffic, ambience and effects down ~6 dB
    let talk = false;
    for (let i = 0; i < this.active.length; i++) { const em = this.active[i]; if (em.active && em.p.bus === 'voice' && (em.src || em.talking) && em.d < 9) { talk = true; break; } }
    const duck = talk ? 0.5 : 1;
    // --- online: a player talking (voice chat, src/multiplayer/voice.js chatHeard) ducks the game's own voices, the radio
    //     and the world ~9 dB, so a mate is heard over the NPCs and the police (2026-11-02, the owner)
    const chat = performance.now() - this.chatAt < CHAT_HOLD_MS ? CHAT_DUCK : 1;
    if (duck !== this.duck || chat !== this.chatK) {
      const fast = talk && duck < this.duck || chat < this.chatK;   // (down quickly, back up gently)
      this.duck = duck; this.chatK = chat;
      for (const b of ['sfx', 'vehicles', 'ambience']) this.bus[b]?.gain.setTargetAtTime(this.lvl[b] * duck * chat, now, fast ? 0.08 : 0.6);
      for (const b of ['voice', 'radio']) this.bus[b]?.gain.setTargetAtTime(this.lvl[b] * chat, now, fast ? 0.08 : 0.6);
    }
    // --- listener: camera position + orientation; distances from the player's head
    const cam = st.camera || G?.camera;
    const P = this.P, Lc = this.Lc;
    if (pl) { P.x = pl.x; P.z = pl.z; P.y = (pl.y || 0) + (pl.driving ? 1.3 : 1.5); }
    if (cam) {
      cam.updateMatrixWorld();
      const e = cam.matrixWorld.elements;
      Lc.x = e[12]; Lc.y = e[13]; Lc.z = e[14]; Lc.fx = -e[8]; Lc.fy = -e[9]; Lc.fz = -e[10]; Lc.ux = e[4]; Lc.uy = e[5]; Lc.uz = e[6];
    } else { Lc.x = P.x; Lc.y = P.y; Lc.z = P.z; }
    const Ls = C.listener, lk = Lc.x + Lc.y * 3.1 + Lc.z * 7.3 + Lc.fx * 11 + Lc.fy * 13 + Lc.fz * 17 + Lc.uy * 19;
    if (lk === this._lk) { /* camera didn't move */ }
    else if (Ls.positionX) {
      this._lk = lk;
      Ls.positionX.value = Lc.x; Ls.positionY.value = Lc.y; Ls.positionZ.value = Lc.z;
      Ls.forwardX.value = Lc.fx; Ls.forwardY.value = Lc.fy; Ls.forwardZ.value = Lc.fz; Ls.upX.value = Lc.ux; Ls.upY.value = Lc.uy; Ls.upZ.value = Lc.uz;
    } else { Ls.setPosition(Lc.x, Lc.y, Lc.z); Ls.setOrientation(Lc.fx, Lc.fy, Lc.fz, Lc.ux, Lc.uy, Lc.uz); }
    // --- world sources
    if (G) {
      this._sirens(now, dt, G);
      this._traffic(now, dt, G);
      this._crossings(now, dt, G);
      this._people(now, dt, G);
    }
    // birds in the trees: positional lorikeet chatter somewhere around you
    this.nextBird -= dt;
    if (this.nextBird < 0) { this.nextBird = 4 + Math.random() * 10; if (st.nearTrees) this.lorikeets(); }
    // --- every active emitter: follow its target, occlusion (3 checks a frame), place
    const A = this.active, RN = G?.RN;
    let occBudget = 3;
    for (let i = A.length - 1; i >= 0; i--) {
      const em = A[i];
      if (!em.active) { A[i] = A[A.length - 1]; A.pop(); continue; }
      if (em.oneShot && now >= em.releaseAt) { this._release(em, 0.05); A[i] = A[A.length - 1]; A.pop(); continue; }
      em.locate();
      if (RN?.occluded && occBudget > 0 && now >= em.occAt) {
        occBudget--; em.occAt = now + 0.2 + Math.random() * 0.1;
        em.occT = em.d > 4 && em.d < 450 && em.y < 25 && RN.occluded(P.x, P.z, em.x, em.z) ? 1 : em.occMin || 0;
      }
      this._place(em, now, dt);
    }
    // pooled emitters that went quiet stop being processed (disconnected), and come back when assigned
    const pools = this._pools;
    for (let i = 0; i < pools.length; i++) this._poolIdle(pools[i], dt);
    if (this.rotor) this._poolIdle(this.rotor, dt);
    // released one-shot emitters wait in their profile's free list, disconnected once their sound has ended
    if (now >= this._sweepAt) {
      this._sweepAt = now + 1;
      for (const k in PROFILES) for (const em of PROFILES[k].free) if (em.connected && em.readyAt <= now) em.disconnect();
    }
    this._loops(now);                                   // the player's car: scrape / skid loops (scrape(), skid())
    this._squeal?.update(now);                          // (the tyre squeal: src/skidsynth.js)
    const ms = performance.now() - t0;
    this.stats.frames++; this.stats.updateMs += ms; if (ms > this.stats.maxUpdateMs) this.stats.maxUpdateMs = ms;
  }
  _poolIdle(v, dt) {   // (pool emitters don't count against the profile's one-shot cap)
    const em = v.em;
    if (v.state === 1) { if (!em.active) { em.active = true; em.connect(); this.active.push(em); em.jump = true; } em.idleT = 0; return; }
    if (v.state === 2) { em.idleT += dt; if (em.idleT > 0.6 + em.delayV) { v.state = 0; v.target = null; em.active = false; em.disconnect(); } }
  }
  // generic pool assignment: the nearest K candidates get a voice. A voice keeps a target that slips to K+1..K+2
  // (no flapping at the edge) unless a top-K candidate has none: then the farthest holdover fades out and hands over.
  _assign(pool, cands, K, now) {
    const m = cands.nearest(K + 2), k = Math.min(K, m), a = cands.a;
    for (const v of pool) if (v.state === 1 && !cands.find(v.target, 0, m)) v.release(now);
    let need = 0, free = 0;
    for (const v of pool) if (v.state === 0) free++;
    for (let i = 0; i < k; i++) { let has = false; for (const v of pool) if (v.state === 1 && v.target === a[i].t) { has = true; break; } if (!has) need++; }
    for (let i = m - 1; i >= k && need > free; i--) for (const v of pool) if (v.state === 1 && v.target === a[i].t) { v.release(now); need--; break; }
    for (let i = 0; i < k; i++) {
      const c = a[i];
      let has = false; for (const v of pool) if ((v.state === 1) && v.target === c.t) { has = true; break; }
      if (has) continue;
      for (const v of pool) if (v.state === 0) { v.assign(c, now); break; }
    }
  }
  _sirens(now, dt, G) {
    const P = this.P, cs = this.cSiren, R2 = 570 * 570; cs.reset();
    // your own stolen QPS car with its siren on (src/crime.js toggleSiren: Y / the SIREN button): nearest of all, so it
    // always has a voice; the voice lets go (0.12 s fade) once car.sirenOn goes off or you are out of the car
    const me = G.player?.driving;
    if (me && me.sirenOn) cs.add(me, me.x, (Number.isFinite(me.y) ? me.y : G.player.y || 0) + 1.6, me.z, 0, -1, 0, 5);
    const units = G.crime?.S?.units;
    if (units) for (const u of units) { if (u.leaving) continue; const dx = u.x - P.x, dz = u.z - P.z, d2 = dx * dx + dz * dz; if (d2 < R2) cs.add(u, u.x, (u.y || 0) + 1.6, u.z, d2, -1, 0, 1); }
    const trucks = G.swat?.trucks;
    if (trucks) for (const T of trucks) { if (T.state !== 'drive') continue; const dx = T.x - P.x, dz = T.z - P.z, d2 = dx * dx + dz * dz; if (d2 < R2) cs.add(T, T.x, (T.y || 0) + 2.4, T.z, d2, -1, 0, 2); }
    const tp = G.traffic?.police;
    if (tp && tp.siren) { const dx = tp.x - P.x, dz = tp.z - P.z, d2 = dx * dx + dz * dz; if (d2 < R2) cs.add(tp, tp.x, (tp.y || 0) + 1.6, tp.z, d2, -1, 0, 3); }
    // Triple Zero response (main.js): heard coming up the nearest road for the last 7 s, then at the kerb for 3 s
    const pol = G.police;
    if (pol) {
      let f = this._fakeCop;
      if (!pol.arrived && pol.t < 7) {
        if (!f || f.pol !== pol) {
          const W = G.W, road = W?.nearestRoad?.(P.x, P.z, 50) || W?.nearestRoad?.(P.x, P.z, 150);   // once per call-out (50 m ~0.5 ms, 150 m ~8 ms)
          const dirx = road ? road.dirx : 1, dirz = road ? road.dirz : 0, bx = road ? road.x : P.x, bz = road ? road.z : P.z, s = Math.random() < 0.5 ? 1 : -1;
          f = this._fakeCop = { pol, x: bx + dirx * s * 230, z: bz + dirz * s * 230, y: 1.6, bx, bz, dx: dirx * s, dz: dirz * s };
        }
        const k = Math.max(0, pol.t) / 7, D = 8 + 222 * k;
        f.x = f.bx + f.dx * D; f.z = f.bz + f.dz * D;
        const dx = f.x - P.x, dz = f.z - P.z; cs.add(f, f.x, 1.6, f.z, dx * dx + dz * dz, -1, 0, 4);
      } else if (pol.arrived && pol.t > 19 && pol.mesh) {
        const m = pol.mesh.position, dx = m.x - P.x, dz = m.z - P.z; cs.add(pol.mesh.position, m.x, m.y + 1.6, m.z, dx * dx + dz * dz, -1, 0, 4);
      }
    }
    G.online?.active && G.online.feedSirens?.(cs, P);   // (online: the other players' police and their QPS cars on the siren - src/multiplayer/feel.js)
    this._assign(this.sirens, cs, 4, now);
    for (const v of this.sirens) if (v.state === 1) { const c = cs.find(v.target, 0, cs.n); if (c) { v.em.x = c.x; v.em.y = c.y; v.em.z = c.z; } v.tick(now); }
  }
  _traffic(now, dt, G) {
    const P = this.P, ce = this.cEng, cb = this.cBus; ce.reset(); cb.reset();
    const me = G.player?.driving || null, meMesh = me?.mesh;
    const cars = G.traffic?.cars;
    if (cars) for (const c of cars) {
      if (c.e < 0 || c === me || c.mesh === meMesh || (c.mesh && !c.mesh.visible)) continue;
      const dx = c.x - P.x, dz = c.z - P.z, d2 = dx * dx + dz * dz;
      if (c.bus) { if (d2 < 170 * 170) cb.add(c, c.x, (c.y || 0) + 1.1, c.z, d2, c.v, c.acc ?? 0, 1); }
      else if (d2 < 92 * 92) ce.add(c, c.x, (c.y || 0) + 0.6, c.z, d2, c.v, c.acc ?? 0, 1);
    }
    const units = G.crime?.S?.units;
    if (units) for (const u of units) { if (u === me) continue; const dx = u.x - P.x, dz = u.z - P.z, d2 = dx * dx + dz * dz; if (d2 < 92 * 92) ce.add(u, u.x, (u.y || 0) + 0.6, u.z, d2, Math.abs(u.v || 0), NaN, 9); }
    const flows = G.traffic?.flows;
    if (flows) for (const f of flows) { const m = f.mesh; if (!m || !m.visible) continue; const p = m.position, dx = p.x - P.x, dz = p.z - P.z, d2 = dx * dx + dz * dz + 400; if (d2 < 92 * 92) ce.add(p, p.x, p.y + 0.6, p.z, d2, f.v || 14, 0, 9); }
    const trucks = G.swat?.trucks;
    if (trucks) for (const T of trucks) { if (T === me) continue; const dx = T.x - P.x, dz = T.z - P.z, d2 = dx * dx + dz * dz; if (d2 < 170 * 170) cb.add(T, T.x, (T.y || 0) + 1.2, T.z, d2, -1, NaN, 2); }
    G.online?.active && G.online.feedTraffic?.(ce, cb, P);   // (online: the room's traffic, buses and the other players' cars - src/multiplayer/feel.js; this screen's own traffic is hidden then)
    this._assign(this.engines, ce, 6, now);
    this._assign(this.buses, cb, 3, now);
    for (const v of this.engines) if (v.state === 1) { const c = ce.find(v.target, 0, ce.n); if (c) { v.em.x = c.x; v.em.y = c.y; v.em.z = c.z; v.tick(now, dt, c); } }
    for (const v of this.buses) if (v.state === 1) { const c = cb.find(v.target, 0, cb.n); if (c) { v.em.x = c.x; v.em.y = c.y; v.em.z = c.z; v.tick(now, dt, c); } }
    // the distant-city bed swells with the traffic around you
    const busy = Math.min(1, (ce.n + cb.n * 2) / 14), amb = 0.1 + 0.08 * busy;
    if (Math.abs(amb - (this._amb || 0)) > 0.004) { this._amb = amb; this.ambGain.gain.setTargetAtTime(amb, now, 1.5); }
  }
  // push-button poles: the signal poles decor.js placed (world.propStreams / world.lensSets), phase from RN.walkState
  _poles(G) {
    if (this._poleGrid !== undefined) return this._poleGrid;
    const world = G.world, RN = G.RN;
    if (!world || !RN) return null;
    const list = [];
    const streams = world.propStreams || [], lens = world.lensSets || [];
    for (const S of streams) {
      if (S.name !== 'signal_pole' && S.name !== 'mast_arm_pole') continue;
      const L = lens.find(l => l.prop === S.name && l.metas?.length === S.n);
      if (!L) continue;
      for (let i = 0; i < S.n; i++) { const m = L.metas[i]; if (m && m.junction !== undefined && m.off === undefined) list.push({ x: S.xs[i], z: S.zs[i], y: S.full[i * 16 + 13] + 1.1, j: m.junction, g: m.walk ?? m.group ?? 0 }); }
    }
    if (!list.length && RN.signalHeads) for (const h of RN.signalHeads) list.push({ x: h.x, z: h.z, y: (G.W?.groundY?.(h.x, h.z) || 0) + 1.1, j: h.junction, g: h.walk ?? h.group ?? 0 });
    if (!list.length) return (this._poleGrid = null);
    const grid = new Map(), CELL = 16;
    for (const p of list) { const k = Math.floor(p.x / CELL) * 65536 + Math.floor(p.z / CELL); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(p); }
    this._poleGrid = { grid, CELL, n: list.length };
    return this._poleGrid;
  }
  _crossings(now, dt, G) {
    const PG = this._poles(G), RN = G.RN;
    if (!PG || !RN?.walkState) return;
    const P = this.P, cx = this.cX, R = 9, time = G.sigTime ?? G.time;   // (the lights' clock: the room's online - main.js sigTime)
    cx.reset();
    const x0 = Math.floor((P.x - R) / PG.CELL), x1 = Math.floor((P.x + R) / PG.CELL), z0 = Math.floor((P.z - R) / PG.CELL), z1 = Math.floor((P.z + R) / PG.CELL);
    for (let a = x0; a <= x1; a++) for (let b = z0; b <= z1; b++) {
      const cell = PG.grid.get(a * 65536 + b); if (!cell) continue;
      for (const p of cell) { const dx = p.x - P.x, dz = p.z - P.z, d2 = dx * dx + dz * dz; if (d2 < R * R) cx.add(p, p.x, p.y, p.z, d2, 0, 0, 0); }
    }
    this._assign(this.crossings, cx, 4, now);
    for (const v of this.crossings) if (v.state === 1) { const p = v.pole; v.em.x = p.x; v.em.y = p.y; v.em.z = p.z; v.tick(now, dt, null, RN.walkState(p.j, p.g, time)); }
  }
  // people: crowd murmur where people gather (and all along the Queen St Mall), passers-by chatting
  _people(now, dt, G) {
    const P = this.P, cc = this.cCrowd; cc.reset();
    const W = G.W, peds = G.peds?.list;
    this._crowdT = (this._crowdT || 0) - dt;
    if (this._crowdT <= 0) {
      this._crowdT = 0.5;
      // the Mall: nearest point on its centreline
      const ml = W?.mallLines;
      let best = null, bd = 95 * 95;
      if (ml) for (const line of ml) for (let i = 0; i + 1 < line.length; i++) {
        const a = line[i], b = line[i + 1], ex = b[0] - a[0], ez = b[1] - a[1], l2 = ex * ex + ez * ez || 1;
        const t = Math.max(0, Math.min(1, ((P.x - a[0]) * ex + (P.z - a[1]) * ez) / l2)), x = a[0] + ex * t, z = a[1] + ez * t, d2 = (x - P.x) ** 2 + (z - P.z) ** 2;
        if (d2 < bd) { bd = d2; best = best || (this._mallPt ||= { x: 0, y: 1.6, z: 0 }); best.x = x; best.z = z; }
      }
      // groups: densest 14 m cell of people within 70 m
      let gx = 0, gz = 0, gn = 0;
      if (peds) {
        const cells = this._cells || (this._cells = new Map()); cells.clear();
        for (const p of peds) {
          if (p.down > 0 || !p.h?.root?.visible) continue;
          const dx = p.x - P.x, dz = p.z - P.z; if (dx * dx + dz * dz > 70 * 70) continue;
          const k = Math.floor(p.x / 14) * 65536 + Math.floor(p.z / 14); cells.set(k, (cells.get(k) || 0) + 1);
        }
        let bk = 0, bn = 0; for (const [k, n] of cells) if (n > bn) { bn = n; bk = k; }
        if (bn >= 4) { for (const p of peds) { if (p.down > 0) continue; if (Math.floor(p.x / 14) * 65536 + Math.floor(p.z / 14) === bk) { gx += p.x; gz += p.z; gn++; } } }
      }
      const grp = this._grp || (this._grp = { x: 0, y: 1.6, z: 0, n: 0 });
      if (gn) { grp.x = gx / gn; grp.z = gz / gn; grp.n = gn; } else grp.n = 0;
      this._mall = best; this._mallD2 = bd;
    }
    if (this._mall) cc.add(this._mall, this._mall.x, 1.6, this._mall.z, this._mallD2, 0, 0, 1);
    const grp = this._grp;
    const rc = this.railCrowd?.();   // (the people at a station or on a train: src/rail/peoplesound.js)
    if (rc) { const r = this._rcPt || (this._rcPt = { x: 0, y: 1.6, z: 0 }); r.x = rc.x; r.z = rc.z; const dx = r.x - P.x, dz = r.z - P.z, d2 = dx * dx + dz * dz; r.n = rc.n; if (d2 < 60 * 60) cc.add(r, r.x, 1.6, r.z, d2, 0, 0, 3); }
    if (grp && grp.n >= 4) { const dx = grp.x - P.x, dz = grp.z - P.z, d2 = dx * dx + dz * dz; if (!this._mall || (grp.x - this._mall.x) ** 2 + (grp.z - this._mall.z) ** 2 > 30 * 30) cc.add(grp, grp.x, 1.6, grp.z, d2, 0, 0, 2); }
    this._assign(this.crowds, cc, 2, now);
    for (const v of this.crowds) if (v.state === 1) {
      const c = cc.find(v.target, 0, cc.n); if (!c) continue;
      const e = v.em; e.x += (c.x - e.x) * Math.min(1, dt * 1.5); e.z += (c.z - e.z) * Math.min(1, dt * 1.5); e.y = 1.6;
      v.tick(now, dt, c, c.k === 1 ? 0.3 : Math.min(0.3, 0.1 * Math.sqrt((c.k === 3 ? this._rcPt.n : grp.n) / 4)));
    }
    // (passers-by no longer "chat" in synthesized babble near you: people who talk do it for real, src/cityai.js chatter)
  }
  /** the crowd murmur from real lines: decoded crowd clips (src/voices.js warmReal, from the agent service's cache) */
  setWalla(clips) {
    if (!this.ctx || !clips?.length) return;
    renderWalla(this.ctx.sampleRate, 9, 12, clips, 20260930).then(b => { this.babble = b; }).catch(e => console.warn('[aud] walla', e));
  }
  /** POLAIR 2's rotor (swat.js calls this every frame with the helicopter, or (null) when it is gone). */
  heliRotor(H, fade = 1) {
    if (!this.ctx) return null;
    const now = this.ctx.currentTime;
    if (!H) { if (this.rotor) this.rotor.release(now); return null; }
    if (!this.rotor) this.rotor = new RotorVoice(this);
    const v = this.rotor;
    if (v.state !== 1) v.assign(this._heliC || (this._heliC = { t: null, x: 0, y: 0, z: 0, v: 0 }), now);
    v.target = H; v.em.x = H.x; v.em.y = H.y; v.em.z = H.z;
    v.tick(now, 0, H, Math.max(0, Math.min(1, fade)));
    return v.em;
  }

  // ---------------------------------------------------------------- pause / hidden tab
  _watchdog() {
    if (!this.ctx) return;
    const idle = performance.now() - this._lastUpd;
    if (idle > 250 && !this._frozen) this._freeze(false);
    if (idle > 2500 && this._frozen && !this._suspended && this.ctx.state === 'running') { this._suspended = true; this.ctx.suspend().catch(() => {}); try { speechSynthesis.cancel(); } catch { /* none */ } }
  }
  _freeze(hidden) {
    if (!this.ctx) return;
    this._frozen = true;
    const now = this.ctx.currentTime;
    this.world.gain.cancelScheduledValues(now); this.world.gain.setTargetAtTime(0, now, 0.04);
    if (hidden && this.ctx.state === 'running') { this._suspended = true; this.ctx.suspend().catch(() => {}); }
  }
  _thaw() {
    this._frozen = false;
    if (this._suspended || this.ctx.state === 'suspended') { this._suspended = false; this.ctx.resume().catch(() => {}); }
    const now = this.ctx.currentTime;
    this.world.gain.cancelScheduledValues(now); this.world.gain.setTargetAtTime(1, now, 0.05);
  }

  // ---------------------------------------------------------------- building blocks
  _env(node, t0, a, peak, dec) {
    node.gain.setValueAtTime(0.0001, t0);
    node.gain.exponentialRampToValueAtTime(peak, t0 + a);
    node.gain.exponentialRampToValueAtTime(0.0001, t0 + a + dec);
  }
  _vol(dist) { return Math.max(0, 1 - dist / 60) ** 1.5; }   // legacy linear falloff (callers not yet positional)
  tone(freq, type, dur, vol, t0 = this.t, slideTo, dest) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    this._env(g, t0, 0.005, vol, dur);
    o.connect(g).connect(dest || this.bus.sfx); o.start(t0); o.stop(t0 + dur + 0.05);
  }
  noise(dur, vol, freq = 1000, type = 'bandpass', t0 = this.t, q = 1, dest) {
    if (!this.ctx) return;
    const s = this.ctx.createBufferSource(); s.buffer = this.white;
    const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = this.ctx.createGain(); this._env(g, t0, 0.004, vol, dur);
    s.connect(f).connect(g).connect(dest || this.bus.sfx); s.start(t0, Math.random()); s.stop(t0 + dur + 0.05);
  }
  _later(em, dt, what) {   // bus event sounds, scheduled on the audio clock into the bus's own emitter
    const t = this.ctx.currentTime + dt, dest = em.input;
    AudioLog.sfx(what === 'doorOpen' ? 'bus doors open (ding-dong)' : 'bus doors close (beeps)', { category: 'Buses' });
    if (what === 'doorOpen') {         // pneumatic door + "ding-dong"
      this.noise(0.7, 0.12, 4200, 'highpass', t, 0.7, dest);
      this.tone(988, 'sine', 0.55, 0.16, t + 0.25, 0, dest); this.tone(784, 'sine', 0.8, 0.16, t + 0.62, 0, dest);
    } else if (what === 'doorClose') { // warning beeps, then the doors hiss shut
      for (let k = 0; k < 3; k++) this.tone(1320, 'square', 0.11, 0.05, t + k * 0.28, 0, dest);
      this.noise(0.6, 0.1, 4000, 'highpass', t + 0.9, 0.7, dest);
    }
  }
  _airBrake(em, big) {   // "pssht": air brakes / door valve
    const t = this.ctx.currentTime, dest = em.input;
    AudioLog.sfx('bus air brakes (pssht)', { category: 'Buses' });
    this.noise(0.5 + big * 0.5, 0.18 * big + 0.05, 3000, 'highpass', t, 0.7, dest);
    this.noise(0.7 + big * 0.5, 0.06 * big, 5600, 'bandpass', t + 0.05, 0.5, dest);
  }
  // one-shot at a spot: build(dest, t) makes the nodes; returns false when out of range
  _at(name, x, y, z, dur, build, o = null) {
    const em = this.oneShot(name, x, y, z, dur, o); if (!em) return false;
    build(em.input, this.ctx.currentTime); return true;
  }

  // ---------------------------------------------------------------- game sounds
  // the player's own (close, non-positional): punches, footsteps, the scooter bell, UI blips
  punch() { this.noise(0.12, 0.6, 700, 'lowpass'); this.tone(90, 'sine', 0.15, 0.7, this.t, 50); }
  whoosh() { this.noise(0.18, 0.15, 2500, 'bandpass', this.t, 0.8); }
  hurt() { this.noise(0.2, 0.5, 400, 'lowpass'); this.tone(140, 'square', 0.12, 0.08, this.t, 70); }
  // ---- street fighting (src/combat.js). With (x, z): a positional one-shot there (someone else's fight / blows the
  // player takes from them); without: the player's own, close and non-positional like punch().
  _fightAt(x, z, dur, make) {
    if (!this.ctx) return;
    if (x != null && Number.isFinite(x)) this._at('sfx', x, this._gy(x, z) + 1.3, z, dur, make, { ref: 4, max: 70 });
    else make(this.bus.sfx, this.t);
  }
  /** a fist / foot cutting the air: w = weight 0 (jab) .. 1 (haymaker, kick) */
  swing(w = 0.5, x, z) {
    this._fightAt(x, z, 0.4, (d, t) => {
      this.noise(0.12 + 0.12 * w, 0.08 + 0.1 * w, 1900 - 700 * w, 'bandpass', t, 0.9, d);
      this.noise(0.08 + 0.08 * w, 0.05 + 0.05 * w, 3200 - 900 * w, 'bandpass', t + 0.02, 1.4, d);
    });
  }
  /** a blow landing: kind 'head' | 'body' | 'shove' | 'stab', w = weight 0..1 */
  impact(kind = 'head', w = 0.5, x, z) {
    this._fightAt(x, z, 0.6, (d, t) => {
      if (kind === 'shove') { this.noise(0.1, 0.25 + 0.2 * w, 800, 'lowpass', t, 1, d); this.noise(0.05, 0.1, 2300, 'bandpass', t, 1.2, d); return; }
      if (kind === 'stab') { this.noise(0.06, 0.3, 2600, 'bandpass', t, 2, d); this.tone(110, 'sine', 0.12, 0.35, t, 60, d); return; }
      const head = kind === 'head';
      this.tone((head ? 130 : 90) + 40 * (1 - w), 'sine', 0.1 + 0.1 * w, 0.45 + 0.4 * w, t, 40, d);          // the thump
      this.noise(0.06 + 0.06 * w, 0.35 + 0.35 * w, head ? 1500 : 750, 'lowpass', t, 1, d);                    // the slap
      this.noise(0.025, 0.14 + 0.22 * w, head ? 3800 : 2200, 'bandpass', t, 1.6, d);                          // the crack
    });
  }
  // ---- street weapons (src/weapons.js): synthesised, comic, no samples
  /** a rubber thong slapping someone: a bright flat smack */
  slap(x, z) {
    this._fightAt(x, z, 0.4, (d, t) => { this.noise(0.05, 0.55, 2600, 'bandpass', t, 0.7, d); this.noise(0.09, 0.25, 900, 'lowpass', t, 1, d); this.tone(320, 'triangle', 0.05, 0.12, t, 180, d); });
  }
  /** willow on a person: the bat's crack (a sharp wooden snap over a hollow thwack) */
  thwack(x, z) {
    this._fightAt(x, z, 0.6, (d, t) => { this.noise(0.015, 0.6, 3800, 'bandpass', t, 1.2, d); this.tone(420, 'triangle', 0.09, 0.5, t, 260, d); this.tone(180, 'sine', 0.14, 0.45, t, 90, d); this.noise(0.04, 0.4, 2000, 'bandpass', t, 1.4, d); });
  }
  /** a shoe on someone: a dull rubbery thud */
  thud(x, z) {
    this._fightAt(x, z, 0.5, (d, t) => { this.tone(95, 'sine', 0.14, 0.6, t, 55, d); this.noise(0.08, 0.35, 500, 'lowpass', t, 1, d); this.noise(0.02, 0.08, 1600, 'bandpass', t, 1.5, d); });
  }
  /** a boomerang on someone: a hollow wooden thunk */
  thunk(x, z) {
    this._fightAt(x, z, 0.5, (d, t) => { this.tone(240, 'triangle', 0.1, 0.45, t, 150, d); this.tone(480, 'sine', 0.05, 0.15, t, 300, d); this.noise(0.03, 0.25, 1100, 'bandpass', t, 2, d); });
  }
  /** a boomerang going round: a short rising-falling whirr */
  whirr(x, z) {
    this._fightAt(x, z, 0.5, (d, t) => { this.noise(0.3, 0.12, 1200, 'bandpass', t, 4, d); this.tone(520, 'sine', 0.25, 0.05, t, 700, d); });
  }
  /** a light tock: a thrown thing landing / caught */
  tock(x, z) {
    this._fightAt(x, z, 0.3, (d, t) => { this.tone(700, 'sine', 0.05, 0.18, t, 500, d); this.noise(0.03, 0.12, 1800, 'bandpass', t, 2, d); });
  }
  /** a blow taken on the forearms */
  block(x, z) {
    this._fightAt(x, z, 0.4, (d, t) => { this.tone(170, 'sine', 0.08, 0.35, t, 90, d); this.noise(0.05, 0.25, 1100, 'lowpass', t, 1, d); this.noise(0.02, 0.1, 3000, 'bandpass', t, 2, d); });
  }
  /** a body hitting the footpath */
  bodyFall(x, z) {
    this._fightAt(x, z, 0.8, (d, t) => { this.tone(65, 'sine', 0.25, 0.7, t, 35, d); this.noise(0.22, 0.45, 500, 'lowpass', t, 1, d); this.noise(0.12, 0.15, 1800, 'bandpass', t + 0.06, 1, d); });
  }
  /**
   * crash([x, z], [v]): a vehicle hitting something. At the player (no x / z, or within 4 m of you: close and
   * non-positional), else positional somewhere in the world. v = the impact speed (m/s; or { v } / { I } for an
   * intensity 0..1): a light knock is a dull thump and a crunch, a big hit adds glass and a long debris rattle and is
   * louder. Each plays one of up to 4 renders per tier (src/crashsynth.js, varied per seed; or a recorded sample:
   * SFX_SAMPLES) at a slightly random rate.
   */
  crash(x, z, v) {
    if (!this.ctx) return;
    const I = v != null && typeof v === 'object' ? (v.I ?? crashIntensity(v.v)) : crashIntensity(v);
    const now = this.ctx.currentTime;
    // the same crash reported twice in a frame (both cars, a substep): the louder one only
    if (now - (this._crashT || 0) < 0.08 && I <= (this._crashI || 0) + 0.05) return;
    this._crashT = now; this._crashI = I;
    const buf = this._crashBuffer(I);
    if (!buf) return;
    const P = this.P, near = x == null || !Number.isFinite(x) || Math.abs(x - P.x) + Math.abs(z - P.z) < 4;
    const rate = 0.92 + Math.random() * 0.16, gain = 0.3 + 0.75 * I;
    const play = (dest, t) => {
      const C = this.ctx, s = C.createBufferSource(), g = C.createGain();
      s.buffer = buf; s.playbackRate.value = rate; g.gain.value = gain;
      s.connect(g); g.connect(dest); s.start(t);
      if (I > 0.62 && this._samples?.glass?.length) {                // a recorded tier: its glass on top of a big hit
        const gs = C.createBufferSource(), gg = C.createGain(); gs.buffer = this._samples.glass[Math.random() * this._samples.glass.length | 0];
        gg.gain.value = 0.5 * I; gs.connect(gg); gg.connect(dest); gs.start(t + 0.01);
      }
    };
    this.lastCrash = { I, t: now, near, tier: CRASH_TIER(I), dur: buf.duration / rate };
    if (!near) { this._at('sfx', x, this._gy(x, z) + 0.7, z, buf.duration / rate + 0.1, play, { ref: 5 + 4 * I, max: 120 + 100 * I }); return; }
    play(this.bus.sfx, now);
  }
  /** a crash buffer for intensity I: a recorded sample of its tier, else a cached render (rendering another
   *  variant soon after, off this call, until the tier has CRASH_VARIANTS) */
  _crashBuffer(I) {
    const tier = CRASH_TIER(I), S = this._samples?.[CRASH_TIERS[tier]];
    if (S && S.length) return S[Math.random() * S.length | 0];
    const pool = (this._crashPool ||= [[], [], []])[tier];
    if (pool.length < CRASH_VARIANTS && !this._crashGen) {
      if (!pool.length) this._renderCrash(tier);                     // (the first of a tier: now)
      else { this._crashGen = true; setTimeout(() => { this._crashGen = false; this._renderCrash(tier); }, 60); }
    }
    if (!pool.length) return null;
    let k = Math.random() * pool.length | 0;
    if (pool.length > 1 && k === this._crashLast) k = (k + 1) % pool.length;   // never the same one twice running
    this._crashLast = k;
    return pool[k];
  }
  _renderCrash(tier) {
    if (!this.ctx) return;
    const pool = (this._crashPool ||= [[], [], []])[tier];
    if (pool.length >= CRASH_VARIANTS) return;
    const sr = this.ctx.sampleRate, I = Math.min(1, CRASH_TIER_I[tier] + (Math.random() - 0.5) * 0.12);
    const d = crashSamples(I, (Math.random() * 2 ** 31) | 0, sr), b = this.ctx.createBuffer(1, d.length, sr);
    b.copyToChannel ? b.copyToChannel(d, 0) : b.getChannelData(0).set(d);
    pool.push(b);
  }
  /** load the listed recorded effects (SFX_SAMPLES), once, after start() */
  _loadSamples() {
    this._samples = {};
    for (const k in SFX_SAMPLES) {
      const list = SFX_SAMPLES[k]; if (!list || !list.length) continue;
      for (const name of list) {
        fetch('assets/sounds/' + name).then(r => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
          .then(ab => this.ctx.decodeAudioData(ab))
          .then(b => { (this._samples[k] ||= []).push(b); if (k === 'scrape' || k === 'skid') this._loopSample(k, b); })
          .catch(e => console.warn('sfx sample', name, 'missing - synthesised instead', e));
      }
    }
  }
  // ---- the player's car: a metal scrape (sliding along a wall / a car) and a tyre squeal (handbrake, a slide), two
  // looping sources made on first use. Call scrape(level) / skid(level) (0..1) every frame it is happening: the level
  // is held for ~0.12 s, then fades (update -> _loops).
  _loop(kind) {
    const L = (this._loopV ||= {});
    if (L[kind]) return L[kind];
    const C = this.ctx, sr = C.sampleRate;
    const smp = this._samples?.[kind]?.[0];
    let buf = smp;
    if (!buf) { const d = kind === 'scrape' ? scrapeLoop(11, sr) : skidLoop(5, sr); buf = C.createBuffer(1, d.length, sr); buf.getChannelData(0).set(d); }
    const s = C.createBufferSource(); s.buffer = buf; s.loop = true;
    const f = C.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 9000;
    const g = C.createGain(); g.gain.value = 0;
    s.connect(f); f.connect(g); g.connect(this.bus.sfx); s.start(C.currentTime, Math.random() * buf.duration);
    return (L[kind] = { s, f, g, level: 0, want: 0, until: 0, shown: 0, kind });
  }
  _loopSample(kind, b) {   // a recorded loop arrived after the synthesised one started: swap the buffer in
    const L = this._loopV?.[kind]; if (!L) return;
    try { L.s.stop(); } catch { /* */ }
    const s = this.ctx.createBufferSource(); s.buffer = b; s.loop = true; s.connect(L.f); s.start(); L.s = s;
  }
  scrape(level = 0.5) { this._loopSet('scrape', level); }
  // (burn 0..1: a burnout's share - the rough spinning scrub under the squeal; pitch 0..1: slip / wheel speed. The
  //  squeal is src/skidsynth.js on the sfx bus, built on the first skid; ?skid=old plays the old loop instead)
  //  car: the player's car (src/crime.js): the RECORDED tyres when they loaded (SFX_SAMPLES skid: the loop, pitched
  //  with the slip; skid_onset: the bite as a slide starts; burnout: under a burnout / launch), else the synth)
  skid(level = 0.5, burn = 0, pitch = 0.5, car = false) {
    if (SKID_OLD) { this._loopSet('skid', level); return; }
    if (!this.ctx || !(level > 0.01)) return;
    if (car && !SKID_SYNTH && this._samples?.skid?.length) { this._loopSet('skid', level, pitch); this._skidShots(level, burn); return; }
    (this._squeal ||= createSqueal(this.ctx, this.bus.sfx)).set(level, burn, pitch, this.ctx.currentTime);
  }
  _skidShots(level, burn) {
    const now = this.ctx.currentTime, L = this._loopV?.skid; if (!L) return;
    const fresh = !(L.lastT > now - 0.5);                     // (a new slide, not the one still going)
    L.lastT = now;
    if (fresh && level > 0.25 && now - (L.onsetT || -9) > 1.2) { L.onsetT = now; this._playSample('skid_onset', 0.3 + 0.4 * level, 0.95 + Math.random() * 0.1); }
    if (burn > 0.5 && now - (L.burnT || -9) > 3.4) { L.burnT = now; this._playSample('burnout', 0.45); }
  }
  /** one of the recorded one-shots (SFX_SAMPLES k) on the sfx bus, or null when none loaded */
  _playSample(k, gain = 0.5, rate = 1) {
    const list = this._samples?.[k]; if (!list || !list.length) return null;
    const C = this.ctx, s = C.createBufferSource(); s.buffer = list[(Math.random() * list.length) | 0]; s.playbackRate.value = rate;
    const g = C.createGain(); g.gain.value = gain; s.connect(g); g.connect(this.bus.sfx); s.start();
    s.onended = () => { try { s.disconnect(); g.disconnect(); } catch { /* */ } };
    return s;
  }
  _loopSet(kind, level, pitch) {
    if (!this.ctx || !(level > 0.01)) return;
    const L = this._loop(kind), now = this.ctx.currentTime;
    L.want = Math.max(now < L.until ? L.want : 0, Math.min(1, level)); L.until = now + 0.12;
    if (pitch !== undefined) L.pitch = pitch;
  }
  _loops(now) {
    const LS = this._loopV; if (!LS) return;
    for (const k in LS) {
      const L = LS[k], w = now < L.until ? L.want : 0;
      if (Math.abs(w - L.shown) < 0.01 && w === 0 && L.shown === 0) continue;
      const scrape = k === 'scrape';
      // louder and brighter with the level; a grind speeds up a little with it
      L.g.gain.setTargetAtTime(w * (scrape ? 0.55 : 0.32), now, w > L.shown ? 0.03 : 0.09);
      L.f.frequency.setTargetAtTime(2500 + 9000 * w, now, 0.05);
      L.s.playbackRate.setTargetAtTime(scrape ? 0.8 + 0.45 * w : L.pitch !== undefined ? 0.88 + 0.16 * L.pitch + 0.06 * w : 0.94 + 0.12 * w, now, 0.08);
      L.shown = w;
    }
  }
  step(run) { this.noise(0.04, run ? 0.07 : 0.035, 1800, 'bandpass', this.t, 1.5); }
  bell() { const t = this.t; for (const dt of [0, 0.18]) { this.tone(1870, 'sine', 0.5, 0.25, t + dt); this.tone(2980, 'sine', 0.3, 0.08, t + dt); } }
  // wheelies (src/wheelie.js), the player's own: a tyre chirp as the front lifts (k 0..1: a Lime's manual is softer), a
  // clack and thud as it lands (k: how hard it came down), a scrape and tumble when it loops out (the crash itself:
  // dismount -> crash())
  wheelieChirp(k = 1) {
    if (!this.ctx) return; const t = this.t;
    this.noise(0.09, 0.16 * k, 2300, 'bandpass', t, 7); this.tone(1900, 'sine', 0.08, 0.035 * k, t, 2600);
  }
  wheelieLand(k = 1) {
    if (!this.ctx) return; const t = this.t;
    this.tone(85, 'sine', 0.16, 0.25 + 0.4 * k, t, 48); this.noise(0.1, 0.18 + 0.3 * k, 380, 'lowpass', t, 0.8);
    this.noise(0.035, 0.08 + 0.12 * k, 3200, 'bandpass', t + 0.012, 4);      // the fork's clack
  }
  wheelieScrape() {
    if (!this.ctx) return; const t = this.t;
    this.noise(0.55, 0.22, 1400, 'bandpass', t, 1.6); this.noise(0.35, 0.12, 5200, 'highpass', t + 0.05, 0.7);
    this.tone(70, 'sine', 0.22, 0.45, t + 0.08, 40);
  }
  /** a bicycle / e-bike bell somewhere in the world (delivery riders) */
  bikeBell(x, z) { if (!this.ctx) return; this._at('sfx', x, this._gy(x, z) + 1.1, z, 0.9, (d, t) => { for (const dt of [0, 0.16]) { this.tone(1870, 'sine', 0.45, 0.22, t + dt, 0, d); this.tone(2980, 'sine', 0.25, 0.07, t + dt, 0, d); } }, { max: 60 }); }
  coin() { if (!this.ctx) return; const t = this.t, u = this.bus.ui; this.tone(1320, 'square', 0.08, 0.05, t, 0, u); this.tone(1760, 'square', 0.15, 0.05, t + 0.07, 0, u); }
  limeUnlock() { if (!this.ctx) return; const t = this.t, u = this.bus.ui; this.tone(660, 'sine', 0.15, 0.2, t, 0, u); this.tone(990, 'sine', 0.15, 0.2, t + 0.12, 0, u); this.tone(1320, 'sine', 0.25, 0.2, t + 0.24, 0, u); }
  limeDenied() { if (!this.ctx) return; const t = this.t, u = this.bus.ui; this.tone(440, 'square', 0.15, 0.08, t, 0, u); this.tone(330, 'square', 0.25, 0.08, t + 0.15, 0, u); }
  objective() { if (!this.ctx) return; const t = this.t, u = this.bus.ui; [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 'triangle', 0.25, 0.15, t + i * 0.09, 0, u)); }
  /** car / bus horn at (x, z): AI traffic honking at you, or your own car (then it is right on top of you) */
  horn(x, z, bus) {
    if (!this.ctx) return;
    const dur = 0.35 + Math.random() * 0.3;
    this._at('horn', x, this._gy(x, z) + 1.0, z, dur + 0.3, (dest, t) => {
      const C = this.ctx;
      for (const f of bus ? [220, 277] : [415, 523]) {
        const o = C.createOscillator(), g = C.createGain(), fl = C.createBiquadFilter();
        o.type = 'square'; o.frequency.value = f; fl.type = 'lowpass'; fl.frequency.value = 2000;
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.14, t + 0.02); g.gain.setValueAtTime(0.14, t + dur); g.gain.linearRampToValueAtTime(0, t + dur + 0.05);
        o.connect(fl).connect(g).connect(dest); o.start(t); o.stop(t + dur + 0.1);
      }
    });
  }
  /** a gunshot at the muzzle (x, y, z): loud up close; far away a low-passed crack and the street's echo */
  gunshot(x, y, z) {
    if (!this.ctx) return 0;
    const P = this.P, d = Math.hypot(x - P.x, y - P.y, z - P.z);
    const em = this.oneShot('gun', x, y, z, 0.6 + Math.min(1.2, d / SPEED_OF_SOUND));
    if (!em) return 0;
    const C = this.ctx, dest = em.input, t = C.currentTime + Math.min(1.1, d / SPEED_OF_SOUND) + (Math.abs(C.currentTime - (this._lastShot || 0)) < 0.004 ? 0.004 : 0);
    this._lastShot = t;
    const s = C.createBufferSource(); s.buffer = this.white;
    const f = C.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 3800; f.Q.value = 0.5;
    const g = C.createGain(); this._env(g, t, 0.001, 0.9, 0.07);
    s.connect(f); f.connect(g); g.connect(dest); s.start(t, Math.random() * 0.5); s.stop(t + 0.12);
    const b = C.createBufferSource(); b.buffer = this.brown;
    const bf = C.createBiquadFilter(); bf.type = 'lowpass'; bf.frequency.value = 520; bf.Q.value = 0.7;
    const bg = C.createGain(); this._env(bg, t, 0.002, 1.0, 0.22);
    b.connect(bf); bf.connect(bg); bg.connect(dest); b.start(t, Math.random() * 0.5); b.stop(t + 0.3);
    this.tone(95, 'sine', 0.14, 0.7, t, 42, dest);
    return em.eff;
  }
  ibis() { // bin chicken honk (the bird you just flushed, right by you)
    const t = this.t;
    for (let k = 0; k < 3; k++) { this.noise(0.12, 0.12, 600 + Math.random() * 200, 'bandpass', t + k * 0.16, 6); this.tone(320, 'sawtooth', 0.1, 0.03, t + k * 0.16, 250); }
  }
  lorikeets(x, z) { // rainbow lorikeet screech chatter up in a tree somewhere near you
    if (!this.ctx) return;
    const P = this.P, a = Math.random() * Math.PI * 2, r = 10 + Math.random() * 25;
    x ??= P.x + Math.cos(a) * r; z ??= P.z + Math.sin(a) * r;
    const n = 4 + Math.floor(Math.random() * 6);
    this._at('birds', x, this._gy(x, z) + 7 + Math.random() * 4, z, 1.4, (dest, t) => {
      for (let k = 0; k < n; k++) this.tone(2800 + Math.random() * 1600, 'sawtooth', 0.05 + Math.random() * 0.05, 0.03, t + k * 0.09 + Math.random() * 0.05, 2200 + Math.random() * 1500, dest);
    });
  }
  // Legacy per-junction beeper (main.js crossingSound): superseded by the positional push buttons (_crossings)
  // once the pole data is found; kept as a fallback for worlds without signal poles.
  crossing(dist, state, since) {
    if (!this.ctx || dist > 26 || this._poleGrid) return;
    if (this._poleGrid === undefined && this.game) { this._poles(this.game); if (this._poleGrid) return; }
    const v = Math.max(0, 1 - dist / 26) * 0.12;
    this._crossT = (this._crossT ?? 0);
    const now = this.t;
    if (state === 'G' && since < 0.15 && this._pewDone !== Math.floor(now)) { this._pewDone = Math.floor(now); this.tone(2200, 'sine', 0.18, v * 1.2, now, 700, this.bus.ambience); }
    const period = state === 'G' ? 0.075 : 1.25;
    if (now - this._crossT > period) { this._crossT = now; this.noise(0.02, v, state === 'G' ? 2400 : 1100, 'bandpass', now, 5, this.bus.ambience); }
  }

  // ---------------------------------------------------------------- speech
  _voiceProfile(o) {
    const cat = o?.category;
    if (o?.shout || cat === 'shout') return PROFILES.shout;
    return (cat && PROFILES[cat]) || PROFILES.voice;
  }
  /** 0..1: the gain the voice chain gives a talker at (x, y, z) right now (use it as the TTS volume). */
  voiceGainAt(x, y, z, o = {}) {
    const p = this._voiceProfile(o), P = this.P;
    y ??= this._gy(x, z) + 1.6;
    const d = Math.hypot(x - P.x, y - P.y, z - P.z);
    const max = o.maxDistance ?? (o.range && o.range < p.max ? o.range : p.max), ref = o.refDistance ?? p.ref, roll = o.rolloff ?? p.roll;
    const from = max === p.max ? p.from : Math.min(max * 0.65, p.from * max / p.max);
    return distanceGain(d, ref, roll) * edgeFade(d, from, max);
  }
  _handle() {
    let endR, startR;
    const h = { em: null, src: null, done: false, cancelled: false, startedOk: false,
      ended: new Promise(r => { endR = r; }), started: new Promise(r => { startR = r; }),
      get playing() { return !!this.src && !this.done; }, get gain() { return this.em && !this.done ? this.em.eff : 0; }, get emitter() { return this.em; },
      stop: (fade = 0.06) => { h.cancelled = true; if (h.em && h.em.active) this._release(h.em, fade); else if (h.src) { try { h.src.stop(); } catch { /* ended */ } } h._end(); } };
    h._end = () => { startR(h.startedOk); if (!h.done) { h.done = true; endR(); } };   // started: false unless it began
    h._start = () => { h.startedOk = true; startR(true); };
    return h;
  }
  /** Play a decoded AudioBuffer from a spot in the world (see the API notes at the top of this file). */
  playSpatialBuffer(buffer, o = {}, h = this._handle()) {
    if (!this.ctx || !buffer || h.cancelled) { h._end(); return h; }
    const p = this._voiceProfile(o), C = this.ctx, rate = o.rate || 1;
    let x, y, z;
    if (o.target) { x = o.target.x; z = o.target.z; y = (o.target.y || 0) + 1.6; }                 // a Human-like thing: feet y
    else if (o.follow) { const q = o.follow() || o; x = q.x ?? this.P.x; z = q.z ?? this.P.z; y = q.y ?? this._gy(x, z) + 1.6; }
    else { x = o.x ?? this.P.x; z = o.z ?? this.P.z; y = o.y ?? this._gy(x, z) + 1.6; }
    const em = this.oneShot(p.name, x, y, z, buffer.duration / rate + (o.delay || 0) + 0.3,
      { gain: o.gain ?? 1, target: o.target || null, follow: o.target ? null : o.follow || null, h: o.target ? 1.6 : 0, ref: o.refDistance, max: o.maxDistance, roll: o.rolloff, tag: o.tag || 'speech', occ: o.occ || 0 });
    if (!em) { h._end(); return h; }
    const s = C.createBufferSource(); s.buffer = buffer; s.playbackRate.value = rate;
    s.connect(em.input); s.start(C.currentTime + (o.delay || 0));
    em.src = s; h.em = em; h.src = s;
    em.onRelease = () => { h._end(); };
    s.addEventListener('ended', () => { if (em.src === s) { em.src = null; this._release(em, 0.02); } h._end(); });
    h._start();
    return h;
  }
  /** A voice whose audio arrives in pieces (streamed TTS). Same options as playSpatialBuffer. Returns
   *  { handle, push(AudioBuffer), end(), stop() } or null (out of earshot / no slot): each pushed chunk is scheduled
   *  right after the previous one, `lead` seconds ahead of now after a gap (a small jitter buffer); end() lets the
   *  emitter go once the last chunk has played. */
  playSpatialStream(o = {}) {
    const h = this._handle();
    if (!this.ctx) { h._end(); return null; }
    const p = this._voiceProfile(o), C = this.ctx, lead = o.lead ?? 0.12;
    let x, y, z;
    if (o.target) { x = o.target.x; z = o.target.z; y = (o.target.y || 0) + 1.6; }
    else if (o.follow) { const q = o.follow() || o; x = q.x ?? this.P.x; z = q.z ?? this.P.z; y = q.y ?? this._gy(x, z) + 1.6; }
    else { x = o.x ?? this.P.x; z = o.z ?? this.P.z; y = o.y ?? this._gy(x, z) + 1.6; }
    const em = this.oneShot(p.name, x, y, z, o.maxSeconds ?? 30,
      { gain: o.gain ?? 1, target: o.target || null, follow: o.target ? null : o.follow || null, h: o.target ? 1.6 : 0, ref: o.refDistance, max: o.maxDistance, roll: o.rolloff, tag: o.tag || 'speech', occ: o.occ || 0 });
    if (!em) { h._end(); return null; }
    h.em = em;
    em.onRelease = () => { h._end(); };
    let t = 0, pending = 0, ended = false;
    const finish = () => { if (em.active) this.releaseEmitter(em, 0.05); h._end(); };
    return {
      handle: h,
      push: buf => {
        if (h.cancelled || h.done || !buf) return;
        const now = C.currentTime;
        if (t < now + 0.02) t = now + lead;                // first chunk, or it ran dry: restart a little ahead
        const s = C.createBufferSource(); s.buffer = buf; s.playbackRate.value = o.rate || 1;
        s.connect(em.input); s.start(t);
        em.talking = true;                                 // (dialogue ducking: a streamed voice has no single em.src)
        t += buf.duration / (o.rate || 1); pending++;
        s.addEventListener('ended', () => { pending--; if (ended && pending === 0) finish(); });
        if (!h.startedOk) h._start();
      },
      end: () => { ended = true; if (pending === 0) finish(); },
      stop: () => h.stop(),
    };
  }
  playSpatialArrayBuffer(ab, o = {}) {
    const h = this._handle();
    if (!this.ctx || !ab) { h._end(); return h; }
    this.ctx.decodeAudioData(ab).then(b => this.playSpatialBuffer(b, o, h), () => h._end());
    return h;
  }
  playSpatialUrl(url, o = {}) {
    const h = this._handle();
    if (!this.ctx || !url) { h._end(); return h; }
    const cache = this._urlCache;
    let pr = cache.get(url);
    if (!pr) {
      pr = fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(a => this.ctx.decodeAudioData(a));
      cache.set(url, pr); pr.catch(() => cache.delete(url));
      if (cache.size > 48) cache.delete(cache.keys().next().value);
    }
    pr.then(b => this.playSpatialBuffer(b, o, h), () => h._end());
    return h;
  }
  /** Browser TTS (not spatialisable) at the volume the voice chain would give a talker at (x, z). */
  speakTTS(text, o = {}) {
    if (o.x != null && this.ctx) { const g = this.voiceGainAt(o.x, o.y, o.z, o); if (g <= 0.003) return false; o = { ...o, vol: (o.vol ?? 1) * Math.min(1, g) }; }
    this._tts(text, o); return true;
  }
  // Speak a line: the recorded ElevenLabs take when there is one, from the speaker's spot when opts.x/z are given
  // (Voices.play ducks the car radio through Voices.onPlay), otherwise browser speech synthesis at the distance
  // volume. opts.range: the line's audible range (m); opts.shout: carries 60-70 m. Returns true when a recording
  // was found, false when there was none or the speaker is out of earshot.
  say(text, opts = {}) {
    const pos = opts.x != null && this.ctx;
    const shout = !!opts.shout || (opts.range ?? 0) > 40;
    let ttsOpts = opts;
    if (pos) {
      const g = this.voiceGainAt(opts.x, opts.y, opts.z, { shout, range: opts.range });
      if (g <= 0.003) return false;
      ttsOpts = { ...opts, vol: (opts.vol ?? 1) * Math.min(1, g) };
    }
    const tok = this._sayTok = (this._sayTok || 0) + 1;
    // src/voices.js (main session): the AI character voice, else the recorded take; it places the voice itself
    // through playSpatialBuffer() when x/z are given. Only when it plays nothing do we use speech synthesis.
    if (this.ctx && typeof Voices.speak === 'function') {
      const vo = { ...opts };
      if (vo.volume == null) vo.volume = Math.min(1.5, (opts.vol ?? 1) * 1.15);
      if (pos && vo.range == null) vo.range = shout ? 70 : 34;
      const fb = () => { if (tok === this._sayTok) this._tts(text, ttsOpts); };
      Voices.speak(this.ctx, this.voiceBus, text, vo).then(ok => { if (!ok) fb(); }, fb);
      return true;
    }
    if (this.ctx && Voices.find(text)) {
      let em = null;
      if (pos) {
        const p = shout ? PROFILES.shout : PROFILES.voice, y = opts.y ?? this._gy(opts.x, opts.z) + 1.6;
        const max = opts.range && opts.range < p.max ? opts.range : undefined;
        em = this.oneShot(p.name, opts.x, y, opts.z, 12, { max, tag: 'say' });
        if (!em) return false;
      }
      Voices.play(this.ctx, em ? em.input : this.bus.voice, text, { volume: Math.min(1.5, (opts.vol ?? 1) * 1.15) })
        .then(ok => {
          if (!ok) { if (em) this._release(em, 0.02); if (tok === this._sayTok) this._tts(text, ttsOpts); return; }
          const s = Voices.current;
          if (em && s) {
            em.releaseAt = this.ctx.currentTime + (s.buffer ? s.buffer.duration : 6) + 0.3;
            s.addEventListener('ended', () => { if (em.active && em.src === s) this._release(em, 0.02); });
            em.src = s;
          }
        });
      return true;
    }
    this._tts(text, ttsOpts);
    return false;
  }
  // A game / mission line with no recorded or AI voice: the subtitle carries it. The browser's own voice (pitched down
  // for a "broad Aussie" delivery) sounded robotic, like aliens speaking, so it's off unless a player opts in with
  // localStorage.browserVoice = '1'. Queued in the speech scheduler (src/speech.js) by priority when it is used.
  _tts(text, { pitch = 1, rate = 1.1, vol = 1, female = false, key = null, who = null, prio = null } = {}) {
    let optIn = false; try { optIn = localStorage.getItem('browserVoice') === '1'; } catch { /* no storage */ }
    const usable = optIn && 'speechSynthesis' in window;
    AudioLog.play({ kind: 'voice', text, speaker: who || '', source: usable ? 'browser-tts' : 'caption-only' });   // (no recorded or AI voice for it)
    if (!usable) return;
    Voices.onPlay?.(Math.min(6, 0.8 + text.length * 0.065));
    const pool = female ? (this.female?.length ? this.female : this.voices) : (this.male?.length ? this.male : this.fallbackMale?.length ? this.fallbackMale : this.voices);
    const make = () => {
      const u = new SpeechSynthesisUtterance(strine(text));
      if (pool?.length) u.voice = pool[Math.floor(Math.random() * pool.length)];
      // broad Aussie delivery: lower, flatter, a touch of drawl
      u.lang = 'en-AU'; u.pitch = pitch * (this.aussie ? 1 : 0.85); u.rate = rate * 0.93; u.volume = Math.max(0, Math.min(1, vol));
      return u;
    };
    Speech.say({ key: key ?? (who ? 'who:' + String(who).toLowerCase() : 'game'), prio: prio ?? PRIO.mission, text, make });
  }

  // ---------------------------------------------------------------- debug / verification
  /** __game.audioDebug(): state, the active emitters (profile, distance, effective gain, filter cutoff), counts. */
  debug(opts = {}) {
    if (!this.ctx) return { started: false, ctx: null };
    const P = this.P, rows = [];
    for (const em of this.active) {
      if (!em.active) continue;
      rows.push({ id: em.id, profile: em.p.name, bus: em.p.bus, tag: em.tag || (em.persistent ? 'pool' : ''), x: +em.x.toFixed(1), z: +em.z.toFixed(1), dist: +em.d.toFixed(1),
        gain: +em.eff.toFixed(4), dB: em.eff > 0 ? +(20 * Math.log10(em.eff)).toFixed(1) : -Infinity, cutoff: Math.round(em.cut), occluded: +em.occ.toFixed(2),
        delay: em.delay ? +em.delayV.toFixed(3) : 0, model: em.pan.panningModel });
    }
    rows.sort((a, b) => a.dist - b.dist);
    const st = this.stats;
    let n = 0; for (const k in PROFILES) n += PROFILES[k].free.length;
    const out = {
      started: true, state: this.ctx.state, time: +this.ctx.currentTime.toFixed(2), frozen: this._frozen, suspended: this._suspended,
      listener: { cam: [this.Lc.x, this.Lc.y, this.Lc.z].map(v => +v.toFixed(1)), ref: [P.x, P.y, P.z].map(v => +v.toFixed(1)) },
      active: rows.length, oneShots: this.oneShots, pooledFree: n, emittersCreated: st.created, stolen: st.stolen, rejected: st.rejected,
      liveSources: st.sourcesStarted - st.sourcesEnded, sourcesStarted: st.sourcesStarted, nodesMade: st.nodesMade,
      updateMsAvg: st.frames ? +(st.updateMs / st.frames).toFixed(3) : 0, updateMsMax: +st.maxUpdateMs.toFixed(2),
      rmsDb: this.rmsDb(), baseLatency: this.ctx.baseLatency, heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
      emitters: opts.all === false ? undefined : rows,
    };
    return out;
  }
  /** RMS of the final mix right now (dBFS), from an AnalyserNode after the limiter. */
  rmsDb() { if (!this.analyser) return null; const a = this._abuf; this.analyser.getFloatTimeDomainData(a); let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; const r = Math.sqrt(s / a.length); return r > 0 ? +(20 * Math.log10(r)).toFixed(1) : -Infinity; }
  /** Model table: effective gain / cutoff of a profile at distances (what update() computes). */
  table(name, dists = [2, 5, 10, 20, 25, 30, 40, 80, 150, 300, 500]) {
    const p = PROFILES[name]; if (!p) return null;
    return dists.map(d => { const g = distanceGain(d, p.ref, p.roll) * edgeFade(d, p.from, p.max); return { d, gain: +g.toFixed(4), dB: g > 0 ? +(20 * Math.log10(g)).toFixed(1) : -Infinity, cutoff: Math.round(airCutoff(d, p.absorb)) }; });
  }
  /** Measure what WebAudio actually does: render a test signal through a real Emitter chain at each distance
   *  (OfflineAudioContext, listener at the origin, source straight ahead) and return RMS dB re the first one. */
  async measure(name, dists = [2, 5, 20, 80, 300], signal = 'noise') {
    const p = PROFILES[name]; if (!p) return null;
    const sr = 48000, len = sr, out = [];
    for (const d of dists) {
      const oc = new OfflineAudioContext(2, len, sr);
      const fake = { ctx: oc, bus: {}, verbIn: null };
      const em = new Emitter(fake, p, oc, oc.destination, null);
      em.connect(); em.setRange(); em.userGain = 1; em.setStatic(d);
      if (em.delay) em.delay.delayTime.value = 0;
      let src;
      if (signal === 'noise') { const b = oc.createBuffer(1, len, sr), dd = b.getChannelData(0); let l = 0; for (let i = 0; i < len; i++) { l = 0.98 * l + 0.02 * (Math.random() * 2 - 1); dd[i] = (Math.random() * 2 - 1) * 0.5 + l * 3; } src = oc.createBufferSource(); src.buffer = b; }
      else { src = oc.createOscillator(); src.type = 'sawtooth'; src.frequency.value = signal === 'siren' ? 1100 : 900; }
      src.connect(em.input); src.start(0);
      const buf = await oc.startRendering();
      let s = 0, hi = 0; const L = buf.getChannelData(0), R = buf.getChannelData(1), from = Math.floor(sr * 0.1);
      for (let i = from; i < len; i++) { s += L[i] * L[i] + R[i] * R[i]; }
      // high band (> 4 kHz) energy via a one-pole difference: shows the air absorption
      let prev = 0; for (let i = from; i < len; i++) { const x = L[i] - prev; prev = L[i]; hi += x * x; }
      out.push({ d, rms: Math.sqrt(s / (2 * (len - from))), hf: Math.sqrt(hi / (len - from)), model: em.eff, cutoff: Math.round(em.cut) });
    }
    const r0 = out[0].rms || 1e-9, h0 = out[0].hf || 1e-9;
    return out.map(o => ({ d: o.d, modelDb: o.model > 0 ? +(20 * Math.log10(o.model)).toFixed(1) : -Infinity, measuredDbRe: o.rms > 0 ? +(20 * Math.log10(o.rms / r0) + (out[0].model > 0 ? 20 * Math.log10(out[0].model) : 0)).toFixed(1) : -Infinity, hfDbRe: o.hf > 0 ? +(20 * Math.log10(o.hf / h0)).toFixed(1) : -Infinity, cutoff: o.cutoff }));
  }
  /** Test hook: put a looping test sound of a profile at distance d straight ahead of the camera (x/z given = there). */
  debugPlace(name, d, o = {}) {
    if (!this.ctx) return null;
    const L = this.Lc, P = this.P, fl = Math.hypot(L.fx, L.fz) || 1;
    const x = o.x ?? P.x + L.fx / fl * d, z = o.z ?? P.z + L.fz / fl * d, y = o.y ?? P.y;
    const em = this.oneShot(name, x, y, z, o.dur ?? 3, { gain: 1, tag: 'test' });
    if (!em) return { d, placed: false };
    const C = this.ctx, t = C.currentTime, dur = o.dur ?? 3;
    if (name === 'crossing') { for (let k = 0; k < dur / 0.095; k++) this.noise(0.012, 0.16, 2300, 'bandpass', t + k * 0.095, 4, em.input); }
    else { const s = C.createOscillator(); s.type = 'sawtooth'; s.frequency.value = name === 'siren' ? 1100 : 200; const g = C.createGain(); g.gain.value = 0.3; s.connect(g); g.connect(em.input); s.start(t); s.stop(t + dur); }
    return { d: +em.d.toFixed(1), placed: true, id: em.id, gain: em.eff, cutoff: Math.round(em.cut) };
  }
}

// the audio play log: each named sound once per call (what it plays inside isn't counted again); nothing before Start
AudioLog.wrap(Sfx.prototype, ['punch', 'whoosh', 'hurt', 'swing', 'impact', 'block', 'bodyFall', 'crash', 'step', 'bell', 'bikeBell', 'coin', 'limeUnlock',
  'limeDenied', 'objective', 'horn', 'gunshot', 'ibis', 'lorikeets'], '', { when: s => !!s.ctx });

// Broad Australian ("Strine") respelling so any TTS voice leans Ocker.
const STRINE = [
  [/\bg'day\b/gi, "g'dyee"], [/\bmate\b/gi, 'mite'], [/\bmates\b/gi, 'mites'], [/\bday\b/gi, 'dyee'], [/\btoday\b/gi, 'todyee'],
  [/\bno\b/gi, 'noh-ow'], [/\bnah\b/gi, 'naaah'], [/\byeah\b/gi, 'yeah-ah'], [/\bokay\b/gi, 'oh-kye'], [/\bI'm\b/g, "Oym"], [/\bI\b/g, 'Oy'],
  [/\bmy\b/gi, 'me'], [/\byou\b/gi, 'ya'], [/\byour\b/gi, 'ya'], [/\bdollar\b/gi, 'dollah'], [/\bdollars\b/gi, 'dollahs'],
  [/\bbrother\b/gi, 'bruthah'], [/\bbro\b/gi, 'brah'], [/\bbus\b/gi, 'bahs'], [/\bmum\b/gi, 'mahm'], [/\bright\b/gi, 'roight'],
  [/\bnight\b/gi, 'noight'], [/\blike\b/gi, 'loike'], [/\btime\b/gi, 'toime'], [/\bfine\b/gi, 'foine'], [/\bride\b/gi, 'roide'],
  [/\bsafely\b/gi, 'syefly'], [/\bplease\b/gi, 'pleeyuhs'], [/\bthe\b/g, 'thuh'], [/\bwhat\b/gi, 'wot'], [/\bthat\b/gi, 'thet'],
  [/\bhere\b/gi, 'heeyah'], [/\bthere\b/gi, 'theyah'], [/\bwater\b/gi, 'wawtah'], [/\bBrisbane\b/g, 'Brizbn'], [/\bAustralia\b/g, 'Straya'],
  [/ing\b/g, "in'"], [/er\b/g, 'ah'], [/ers\b/g, 'ahs'], [/or\b/g, 'aw'], [/ar\b/g, 'ah'], [/ow\b/g, 'aow'],
];
export function strine(t) { for (const [a, b] of STRINE) t = t.replace(a, b); return t; }
