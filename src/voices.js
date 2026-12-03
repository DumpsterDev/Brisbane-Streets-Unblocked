// Every spoken line in the game goes through here.
//   1. AI voice: the agent service (ai/, POST /tts) renders the line in a character voice with Gemini TTS and caches
//      it, so each line costs one render ever (python -m ai.tools.pregen_lines renders the scripted ones up front).
//   2. The pre-generated ElevenLabs take (assets/voices/*.mp3, made by tools/make_voices.mjs), when there is one.
//   3. Nothing: the caller falls back to browser speech synthesis.
// Lines are looked up by the text the game says (old or new wording); the subtitle shows the recorded wording.
// NPC reactions from the agent service arrive with their own audio_url (playUrl).
// The audio play log (src/audiolog.js, F9): every line that starts playing here is logged with what it was (opts.alog:
// { text, who, voice_id, category, situation, id, source, note }, filled in along the way) and where its audio came from:
// 'recorded' (an mp3 take or the agent service's voice cache) or 'live-tts' (the service rendering it right now: credit).
// Public build (src/config.js staticVoices, no agent service): step 1 is a static file instead. tools/export_voices.py
// exports the agent service's recorded lines to assets/voices/cache/<cache key>.mp3 + manifest.json, keyed exactly like
// the service's speech cache: voice | emotion[|delivery] | text (staticKey below = ai/agents/orchestrator.py line_audio +
// emo_key + ai/cache/speech_cache.py cache_key, before the hash). Intensity is not part of that key (as in the service).
import { AudioLog } from './audiolog.js';
import { CONFIG } from './config.js';
const withLog = (opts, a) => ({ ...opts, alog: { ...(opts.alog || {}), ...a } });
function logVoice(opts, dur, extra = null) {
  const a = opts.alog || {};
  return AudioLog.play({ kind: a.kind || 'voice', text: a.text, key: a.key, speaker: a.who ?? opts.who ?? '', voice_id: a.voice_id ?? opts.voice ?? '',
    category: a.category, situation: a.situation, id: a.id, source: a.source || 'recorded', dur, note: a.note, ...extra });
}
const norm = s => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

// who says it -> which character voice (ai/data/voices.json)
const ROLE_VOICE = { crackhead: 'crackhead_m', bloke: 'aus_m_mid', sheila: 'aus_f_mid', cop: 'police_m', radio: 'police_m', operator: 'operator_f',
  lime: 'aus_f_young', narrator: 'radio_host', mission_giver_m: 'aus_m_mid', mission_giver_f: 'aus_f_mid', kid: 'aus_m_young' };
const WHO_VOICE = { 'uncle wally': 'aus_m_old', 'pie cart pat': 'aus_m_old', dazza: 'tradie_m', gazza: 'tradie_m', 'riverfire mc': 'radio_host',
  'blues fan': 'aus_m_young', 'nan merle': 'aus_f_old', kayleigh: 'aus_f_young', kylie: 'aus_f_young', 'prof wendy': 'operator_f',
  mick: 'mick_aus_01', jaxon: 'aus_m_young_2', tyrese: 'aus_m_young_3', kayden: 'aus_m_young_4', mitchy: 'aus_m_young', 'bus driver': 'bus_driver', 'triple zero': 'operator_f', '000': 'operator_f' };
// real screams (someone hit by a car, a bus hijack) in crowd voices: the agent service renders each once, then it's
// cached. They replace formant-synth screams, which (with the synthesized crowd babble) sounded like aliens talking.
const SCREAMS = [['Aaaah!', 'aus_f_young'], ['Oh my God!', 'aus_f_mid'], ['Help! Somebody help!', 'aus_f_mid_2'], ['Aaaagh!', 'aus_m_young'],
  ['Jesus Christ!', 'aus_m_mid'], ['Oh my God, no!', 'aus_f_old'], ['Watch out!', 'aus_m_young_2'], ['Argh! No!', 'aus_m_mid_2']];
// (2026-10-18 variety pass: more of them, each in its own voice with its own direction - src/screams.js; a phone warms
//  a few of them, a desktop all; scream() deals them like cards: every one before any repeats, never twice in a row)
import { SCREAM_VARIANTS } from './screams.js';
// the voice follows the body: a speaker whose look is known never gets a voice of the other gender (src/npc/voicematch.js)
import { matchVoice, fitsBody } from './npc/voicematch.js';
// emotion for a scripted line (the manifest id says what kind of line it is)
const ID_EMOTION = [[/^ch_(aggro|hit|greedy|cops|scooter)/, 'angry'], [/^ch_down/, 'afraid'], [/^ch_paid/, 'happy'], [/^qps/, 'angry'],
  [/^lime/, 'happy'], [/^(ori|mag|rf|jac|afl|pie|busk|ibis|sch)/, 'excited']];

import { LITE, TOUCH } from './device.js';
// decoded voice takes kept for replay: desktop plenty, a phone a few (its tab has ~1.5 GB for everything)
const BUFFER_CAP = LITE ? 24 : TOUCH ? 60 : 160, AI_BUFFER_CAP = LITE ? 20 : 80;
// A recorded line is 24 kHz mono (tools/export_voices.py). decodeAudioData makes a buffer at the CONTEXT's rate - 48 kHz
// on an iPhone: twice the samples for the same sound, about 0.5 MB more a line, in a cache of twenty (the audit of
// 2026-11-10, F12). On a phone a clip from the recorded cache is decoded at its own rate instead (a buffer of another
// rate plays in any context, as the trains' clips do: src/rail/audio.js). Only those: other audio may be recorded higher.
export const VOICE_CLIP_RATE = 24000;
const RECORDED_CLIP = /(?:^|\/)assets\/voices\/cache\/[^/?#]+\.mp3(?:[?#]|$)/;
export async function decodeVoice(ctx, data, url = '', { small = LITE || TOUCH, Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext } = {}) {
  if (small && Offline && RECORDED_CLIP.test(url) && ctx.sampleRate > VOICE_CLIP_RATE) {
    try { return await new Offline(1, 1, VOICE_CLIP_RATE).decodeAudioData(data.slice(0)); } catch { /* this browser won't: at the context's own rate */ }
  }
  return ctx.decodeAudioData(data);
}
export const Voices = {
  ready: false,
  byText: new Map(),
  buffers: new Map(),
  current: null,
  credit: '',
  onPlay: null,          // (seconds) => void, called when a line starts (recorded or speech synthesis)
  // set by the game: the agent service link (src/agentlink.js keeps it fresh), the sfx module (AudioContext, master
  // bus and, when it has one, a positional player), and where the listener is (for distance fades without it)
  ai: { api: '', online: false, tts: 'browser' },
  sfx: null,
  listener: null,
  aiBuffers: new Map(),  // audio url -> AudioBuffer (small LRU)
  playing: new Set(),
  // speaker -> their line playing now: a new line with `interrupt` stops only that speaker's previous one, never
  // anybody else's (key: opts.key, else their Human (opts.speaker), else the subtitle name (opts.who), else 'game')
  bySpeaker: new Map(),
  // who is talking right now: speaker (a Human) -> [{ t: AudioContext time of frame 0, env: Float32Array }] loudness at
  // 25 frames a second, so the game can move their mouth and head with the voice (src/agentlink.js animateTalkers)
  talkers: new Map(),
  _env(ch, rate) {
    const step = Math.max(1, Math.round(rate / 25)), n = Math.ceil(ch.length / step), env = new Float32Array(n);
    for (let f = 0; f < n; f++) {
      let s = 0; const a = f * step, b = Math.min(ch.length, a + step);
      for (let i = a; i < b; i += 2) s += ch[i] * ch[i];
      env[f] = Math.min(1, Math.sqrt(s / Math.max(1, (b - a) / 2)) * 4.5);
    }
    return env;
  },
  _talk(speaker, t, buf) {
    if (!speaker || !buf) return;
    const segs = this.talkers.get(speaker) || [];
    segs.push({ t, env: this._env(buf.getChannelData(0), buf.sampleRate), rate: buf.playbackRate || 1 });
    this.talkers.set(speaker, segs);
  },
  /** 0..1: how open this speaker's mouth should be right now (their voice's loudness); 0 when they're quiet */
  mouth(speaker) {
    const segs = this.talkers.get(speaker), ctx = this.sfx?.ctx;
    if (!segs || !ctx) return 0;
    const now = ctx.currentTime;
    while (segs.length && now > segs[0].t + segs[0].env.length / 25 + 0.2) segs.shift();
    if (!segs.length) { this.talkers.delete(speaker); return 0; }
    for (const s of segs) {
      const f = Math.floor((now - s.t) * 25);
      if (f >= 0 && f < s.env.length) return s.env[f];
    }
    return 0;
  },
  // a line's own voice direction (data/voice_directions.json: { emotion, intensity, delivery } by its words): the lines
  // the game speaks from a subtitle (police, drivers, passers-by, the 000 operator...) are asked for with these, and their
  // recordings (python -m ai.tools.pregen_lines --only rerecord) are made with exactly the same
  directions: new Map(),
  dirFor(text) { return this.directions.get(norm(text || '')) || null; },
  // the recorded lines as static files (public build): key (staticKey) -> file id
  stat: { ready: false, lines: new Map(), voices: new Set(), base: 'assets/voices/cache/' },
  /** the speech-cache key the agent service would use for this request (without its provider namespace and hash) */
  staticKey(text, voice_id, emotion = 'neutral', delivery = '') {
    const v = this.stat.voices.size && !this.stat.voices.has(voice_id) ? 'aus_m_mid' : voice_id;
    const e = /^[a-z][a-z -]{1,19}$/.test(String(emotion || '')) ? emotion : 'neutral';
    const ws = s => String(s || '').split(/\s+/).filter(Boolean).join(' ');
    const d = ws(ws(delivery).slice(0, 160).toLowerCase()).slice(0, 160);
    return `${v}|${d ? `${e}|${d}` : e}|${String(text || '').slice(0, 300).trim().toLowerCase()}`;
  },
  async loadStatic() {
    try {
      const m = await fetch(this.stat.base + 'manifest.json').then(r => (r.ok ? r.json() : null));
      if (!m?.lines) return false;
      for (const [k, id] of Object.entries(m.lines)) this.stat.lines.set(k, id);
      for (const v of m.voices || []) this.stat.voices.add(v);
      this.stat.walla = m.walla || [];
      this.stat.ready = this.stat.lines.size > 0;
    } catch { this.stat.ready = false; }
    return this.stat.ready;
  },
  async load() {
    const st = CONFIG.staticVoices ? this.loadStatic() : null;
    try {
      const d = await fetch('data/voice_directions.json', { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
      for (const [t, v] of Object.entries(d?.lines || {})) this.directions.set(norm(t), v);
    } catch { /* no directions: the old emotion-from-the-words */ }
    await st;
    try {
      const r = await fetch('assets/voices/manifest.json', { cache: 'no-cache' });
      if (!r.ok) return false;
      const m = await r.json();
      for (const [id, e] of Object.entries(m.lines || {})) {
        const entry = { id, ...e };
        this.byText.set(norm(e.text), entry);
        if (e.orig) this.byText.set(norm(e.orig), entry);
      }
      this.credit = m.credit || '';
      this.ready = this.byText.size > 0;
    } catch { this.ready = false; }
    return this.ready;
  },
  // entry for a line (old or new wording) or null
  find(text) { return this.ready ? this.byText.get(norm(text)) || null : null; },
  // the wording to show in subtitles for a line
  textFor(text) { const e = this.find(text); return e ? e.text : text; },
  get aiVoice() { return (this.ai.online && this.ai.tts && this.ai.tts !== 'browser') || (CONFIG.staticVoices && this.stat.ready); },

  /** character voice for a line: {who: subtitle speaker, role: manifest/mission role, female, entry} -> voice id */
  voiceFor(o = {}) {
    const v = this._voiceFor(o);
    return typeof o.female === 'boolean' ? matchVoice(v, o.female, undefined, `${o.who || o.role || ''}|${o.text || ''}`) : v;   // (the stand-in by the line: the same voice every time, so it can be recorded - data/voice_match_2026.json)
  },
  /** the speaker's body for a subtitle line 'Who: "..."': opts.female, else the person the line comes from (from: a
   *  person with h.look / look, or { female }), else the old guess (Triple Zero's operator; a "Pedestrian" either way)
   *  -> { female: true | false | undefined, age } */
  speakerBody(who = '', from = null, opts = null) {
    const look = opts?.speaker?.look || from?.h?.look || from?.look || null;
    let female = opts?.female ?? from?.female ?? look?.female;
    const w = String(who).toLowerCase();
    if (typeof female !== 'boolean') female = w.includes('zero') ? true : w.includes('pedestrian') ? Math.random() < 0.5 : undefined;
    return { female, age: opts?.age ?? look?.age };
  },
  _voiceFor({ who = '', role = '', female, entry, text = '' } = {}) {
    // (speakers renamed to the parody brands, data/parody_brands.json: the same voice as under the old name, so their
    //  recorded lines keep their keys; the scooters were Lime, then Lyme, then Lemo, now just "scooter" - all the 'lime' app voice)
    const w = who.toLowerCase().trim().replace(/\b(?:lyme|lemo|scooter app)\b/g, 'lime').replace(/\bbearkat\b/g, 'bearcat');
    if (WHO_VOICE[w]) return WHO_VOICE[w];
    role = role || entry?.role || '';
    const g = female ?? (entry?.gender === 'female' ? true : entry?.gender === 'male' ? false : undefined);
    if (role === 'crackhead' || w.includes('crackhead')) return g ? 'crackhead_f' : 'crackhead_m';
    if (w.includes('qps') || w.includes('police') || w.includes('sert') || w.includes('polair') || w.includes('officer')) return g ? 'police_f' : 'police_m';
    if (w.includes('zero') || w.includes('operator')) return 'operator_f';
    if (w.includes('bus')) return 'bus_driver';
    if (w.includes('radio') || w.includes('dispatch')) return 'police_m';
    if (w.includes('screams')) return 'aus_f_young';
    if (ROLE_VOICE[role]) return ROLE_VOICE[role];
    // passers-by, pedestrians, drivers, mission givers: a stable pick per line so a line always sounds the same
    const fem = g ?? (/sheila|woman|lady|girl|mum/.test(w) || (/pedestrian|passer/.test(w) && hash(text) % 2 === 0));
    const band = hash(text + w) % 3;
    return fem ? ['aus_f_mid', 'aus_f_young', 'aus_f_old'][band === 2 && !/nan|aunty/.test(w) ? 0 : band] : ['aus_m_mid', 'aus_m_young', 'tradie_m'][band];
  },
  emotionFor(entry, text = '') {
    if (entry) for (const [re, em] of ID_EMOTION) if (re.test(entry.id)) return em;
    const bangs = (text.match(/!/g) || []).length;
    return bangs >= 2 || /[A-Z]{4,}/.test(text) ? 'angry' : 'neutral';
  },

  /** the agent service renders (or finds) this line in a character voice -> audio URL, or null */
  async aiTTS(text, voice_id, emotion = 'neutral', wait_ms = 2500, intensity = null, delivery = '') {
    if (!this.aiVoice) return null;
    if (CONFIG.staticVoices) {               // public build: the recording, if the line has one (no live rendering: the
                                             //  online service has no /tts)
      const id = this.stat.lines.get(this.staticKey(text, voice_id, emotion, delivery));
      return id ? { audio_url: this.stat.base + id + '.mp3', stream_url: null } : null;
    }
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), wait_ms + 1500);
    try {
      const r = await fetch(this.ai.api + '/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal,
        body: JSON.stringify({ text, voice_id, emotion, intensity: intensity ?? (emotion === 'angry' ? 0.8 : 0.5), wait_ms, ...(delivery ? { delivery } : {}) }) });   // (delivery: the line's own direction on top of the voice's accent: ai/models/tts_direction.py)
      if (!r.ok) return null;
      const j = await r.json();
      const abs = u => (u ? this.ai.api + u : null);
      return j.audio_url || j.stream_url ? { audio_url: abs(j.audio_url), stream_url: abs(j.stream_url) } : null;
    } catch { return null; } finally { clearTimeout(t); }
  },
  /** let a stream run to the end without playing it, so the line lands in the server's cache (next time: instant) */
  warm(url, alog = null) {
    if (alog) AudioLog.play({ kind: 'voice', ...alog, source: 'live-tts', ok: false, note: 'rendered for next time (not heard now)' });
    fetch(url).then(r => r.arrayBuffer()).catch(() => {});
  },
  /** Play a line as its voice renders: raw PCM16 chunks (audio/L16) from the agent service's /say stream, pushed into a
   *  positional stream at the speaker (first sound ~1 s after asking). A cached line comes back as a whole file.
   *  opts: follow () => ({x, z}) | x/z, range, volume, rate, key/speaker, alive() (checked before each piece is played:
   *  false = stop, e.g. superseded by the speaker's newer line), onHandle(h) (h.stop()), onStart(seconds | undefined)
   *  when the first audio is scheduled, onEnd() when it has played out (only after onStart) */
  async playStream(url, opts = {}) {
    const sfx = this.sfx, ctx = sfx?.ctx, dest = sfx?.voiceBus || sfx?.master || ctx?.destination;
    if (!ctx || !url) return false;
    const alive = () => !opts.alive || !!opts.alive();
    let res;
    try { res = await fetch(url.startsWith('http') ? url : this.ai.api + url); } catch { logVoice(opts, 0, { source: 'live-tts', ok: false, note: 'stream failed' }); return false; }
    if (!res.ok || !alive()) { if (!res.ok) logVoice(opts, 0, { source: 'live-tts', ok: false, note: 'stream ' + res.status }); return false; }
    const type = res.headers.get('content-type') || '';
    if (!/l16|pcm/i.test(type)) {                              // it was cached after all: one file
      try { const buf = await ctx.decodeAudioData(await res.arrayBuffer()); return !!this.playBuffer(ctx, dest, buf, withLog({ interrupt: false, ...opts }, { source: 'recorded', note: 'voice cache' })); }
      catch { return false; }
    }
    const rate = +(/rate=(\d+)/i.exec(type)?.[1] || 24000);
    const where = opts.follow || (opts.x !== undefined ? () => ({ x: opts.x, z: opts.z }) : null);
    const st = where && sfx.playSpatialStream
      ? sfx.playSpatialStream({ follow: () => { const q = where(); return { x: q.x, z: q.z }; }, category: 'voice', maxDistance: opts.range, gain: opts.volume ?? 1, rate: opts.rate })
      : null;
    if (st) opts.onHandle?.(st);
    const silent = !!(where && sfx.playSpatialStream && !st);   // out of earshot: let it finish (it caches) but don't play
    let cut = false;                                           // no longer wanted: the rest still downloads (and caches)
    const toBuffer = bytes => {
      const n = bytes.length >> 1, b = ctx.createBuffer(1, Math.max(1, n), rate), ch = b.getChannelData(0);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
      for (let i = 0; i < n; i++) ch[i] = dv.getInt16(i * 2, true) / 32768;
      return b;
    };
    const MIN = Math.round(rate * 2 * 0.1);                   // hand the player ~0.1 s pieces
    const parts = [], whole = [];
    let len = 0, total = 0, started = false;
    const take = () => {                                       // everything buffered, cut to whole 16-bit samples
      const all = new Uint8Array(len); let o = 0;
      for (const p of parts) { all.set(p, o); o += p.length; }
      parts.length = 0;
      const even = len - (len & 1);
      if (len & 1) parts.push(all.slice(even));
      len = len & 1;
      return all.subarray(0, even);
    };
    let nextT = 0;
    const out = bytes => {
      if (!bytes.length || silent || cut) return;
      if (!alive()) { cut = true; st?.stop(); return; }
      if (st) {
        const b = toBuffer(bytes), now = ctx.currentTime;
        if (nextT < now + 0.02) nextT = now + 0.12;
        this._talk(opts.speaker, nextT, b);
        nextT += b.duration / (opts.rate || 1);
        st.push(b);
        if (!started) { started = true; logVoice(opts, 0, { source: 'live-tts' }); opts.onStart?.(); this.onPlay?.(opts.duck || 3); }
      } else whole.push(bytes);
    };
    const reader = res.body.getReader();
    for (;;) {
      let r;
      try { r = await reader.read(); } catch { break; }
      if (r.done) break;
      parts.push(r.value); len += r.value.length; total += r.value.length;
      if (len >= MIN) out(take());
    }
    if (len) out(take());
    if ((silent || cut) && !started && total) logVoice(opts, 0, { source: 'live-tts', ok: false, note: silent ? 'rendered out of earshot (not heard)' : 'rendered, cut off before it played' });
    if (silent || cut) return false;
    if (st) {
      st.end();
      if (started) st.handle?.ended?.then(() => opts.onEnd?.());
      return started;
    }
    if (!total) return false;
    const all = new Uint8Array(whole.reduce((a, b) => a + b.length, 0)); let o = 0;   // no positional stream: one piece
    for (const b of whole) { all.set(b, o); o += b.length; }
    return !!this.playBuffer(ctx, dest, toBuffer(all), withLog({ interrupt: false, ...opts }, { source: 'live-tts' }));
  },
  async fetchBuffer(ctx, url) {
    let buf = this.aiBuffers.get(url);
    if (buf) { this.aiBuffers.delete(url); this.aiBuffers.set(url, buf); return buf; }
    try {
      const data = await fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); });
      buf = await decodeVoice(ctx, data, url);
    } catch { return null; }
    this.aiBuffers.set(url, buf);
    while (this.aiBuffers.size > AI_BUFFER_CAP) this.aiBuffers.delete(this.aiBuffers.keys().next().value);
    return buf;
  },
  /** a line about to be said, fetched and decoded ahead into aiBuffers (the public build's static recordings only: never
   *  a live render), so it starts the moment it's asked for (Calories Guy's next line while he says this one) */
  prefetch(text, voice_id, emotion = 'neutral', delivery = '') {
    const ctx = this.sfx?.ctx; if (!ctx || !CONFIG.staticVoices || !this.stat.ready || !text) return;
    const id = this.stat.lines.get(this.staticKey(text, voice_id, emotion, delivery));
    if (id) this.fetchBuffer(ctx, this.stat.base + id + '.mp3');
  },
  /** play a decoded line. opts: volume, interrupt (stop this speaker's previous line; see bySpeaker), key/speaker/who,
   *  for a speaker in the world x/z (or follow: () => ({x, z})) + range, alive() (checked right before it starts: false =
   *  don't play), onHandle(h) (h.stop()), onStart(seconds) as it starts, onEnd() when it has finished or was stopped.
   *  -> the playing source, or null when it wasn't played */
  playBuffer(ctx, dest, buf, opts = {}) {
    const { volume = 1, interrupt = true, x, z, follow, range = 30 } = opts;
    if (opts.alive && !opts.alive()) return null;
    const key = opts.key ?? opts.speaker ?? opts.who ?? 'game';
    if (interrupt) { const prev = this.bySpeaker.get(key); if (prev) { try { prev.stop(); } catch { /* already ended */ } } }
    const where = follow || (x !== undefined && z !== undefined ? () => ({ x, z }) : null);
    const sp = this.sfx?.playSpatialBuffer;
    let src = null, over = false;
    const done = () => {     // it ended (or was stopped): once
      if (over) return;
      over = true; this.playing.delete(src);
      if (this.current === src) this.current = null;
      if (this.bySpeaker.get(key) === src) this.bySpeaker.delete(key);
      opts.onEnd?.();
    };
    if (where && sp) {       // the sfx module's positional player (distance fade, panning, air absorption)
      const p = where();
      const h = this.sfx.playSpatialBuffer(buf, { x: p.x, y: p.y ?? 1.6, z: p.z, follow: follow ? () => { const q = follow(); return { x: q.x, y: q.y ?? 1.6, z: q.z }; } : undefined,   // (y: a speaker who says where his mouth is - on a train over a viaduct or down a tunnel)
        category: 'voice', refDistance: opts.refDistance || 4, maxDistance: range, gain: volume, occ: opts.muffle || 0 });   // (muffle: a voice inside a vehicle; refDistance: a loud one - the train's crackhead - full out to there)
      src = h ? { stop: () => h.stop?.(), onended: null } : null;
      if (h?.ended) h.ended.then(done);
    }
    if (!src) {              // plain: a gain that follows the distance to the listener
      const s = ctx.createBufferSource(), g = ctx.createGain();
      const gainAt = () => {
        if (!where || !this.listener) return volume;
        const p = where(), l = this.listener();
        const d = Math.hypot(p.x - l.x, p.z - l.z);
        return d > range ? 0 : volume * clamp(1 - (d - 3) / (range - 3), 0.08, 1);
      };
      s.buffer = buf; g.gain.value = gainAt();
      s.connect(g).connect(dest);
      s.start();
      const tick = where ? setInterval(() => { try { g.gain.setTargetAtTime(gainAt(), ctx.currentTime, 0.08); } catch { /* */ } }, 120) : 0;
      s.onended = () => { clearInterval(tick); done(); };
      src = s;
    }
    this.current = src; this.playing.add(src); this.bySpeaker.set(key, src);
    logVoice(opts, buf.duration / (opts.rate || 1));
    this._talk(opts.speaker, ctx.currentTime, buf);
    const p = where?.(), l = this.listener?.();
    if (!p || !l || Math.hypot(p.x - l.x, p.z - l.z) < 15) this.onPlay?.(buf.duration);   // duck the car radio for nearby talk only
    opts.onHandle?.(src);
    opts.onStart?.(buf.duration / (opts.rate || 1));
    return src;
  },
  async play(ctx, dest, text, opts = {}) {
    const e = this.find(text);
    if (!e || !ctx) return false;
    opts = withLog(opts, { text: e.text, id: e.id });
    if (this.aiVoice) {      // the character voice replaces the old take once it's rendered (cached after the first time)
      const dir = this.dirFor(e.text);
      let voice_id = dir?.voice || this.voiceFor({ ...opts, entry: e, text: e.text });
      if (typeof opts.female === 'boolean' && !fitsBody(voice_id, opts.female)) voice_id = matchVoice(voice_id, opts.female, undefined, `${opts.who || ''}|${e.text}`);
      const r = await this.aiTTS(e.text, voice_id, dir?.emotion || this.emotionFor(e, e.text), 1200, dir?.intensity ?? null, dir?.delivery || '');
      const buf = r?.audio_url && await this.fetchBuffer(ctx, r.audio_url);
      if (buf) return !!this.playBuffer(ctx, dest, buf, withLog(opts, { voice_id, source: 'recorded', note: 'voice cache' }));
      if (r?.stream_url) this.warm(r.stream_url, { text: e.text, id: e.id, voice_id, speaker: opts.alog.who ?? opts.who ?? '' });   // not rendered yet: the take plays now, the AI voice next time
    }
    // (an old take in the other gender's voice than the speaker's body: not that - the caller's fallback instead)
    if (typeof opts.female === 'boolean' && !fitsBody(e.gender === 'female' ? 'x_f' : e.gender === 'male' ? 'x_m' : this._voiceFor({ entry: e, text: e.text }), opts.female)) return false;
    // extra takes (<id>_t2.mp3 ...) so a repeated line doesn't sound identical every time
    const takes = [e.file, ...(e.alts || [])];
    const file = takes[Math.floor(Math.random() * takes.length)];
    let buf = this.buffers.get(file);
    if (buf) { this.buffers.delete(file); this.buffers.set(file, buf); }   // (LRU: a replayed take moves to the back)
    if (!buf) {
      try {
        const data = await fetch('assets/voices/' + file).then(r => r.arrayBuffer());
        buf = await ctx.decodeAudioData(data);
        this.buffers.set(file, buf);
        // (decoded PCM is ~0.3-1 MB a take: a long walk heard hundreds of lines and kept every one; a phone keeps few)
        while (this.buffers.size > BUFFER_CAP) this.buffers.delete(this.buffers.keys().next().value);
      } catch { logVoice(opts, 0, { ok: false, note: 'mp3 take failed: ' + file }); return false; }
    }
    return !!this.playBuffer(ctx, dest, buf, withLog(opts, { source: 'recorded', note: 'mp3 take' }));
  },
  /** any line: the AI voice, else a recording, else false (the caller uses speech synthesis).
   *  opts: who (subtitle speaker), role, female, emotion, volume, interrupt, x/z or follow, range, and the line
   *  callbacks of playBuffer / playStream (key, alive, onHandle, onStart, onEnd) */
  async speak(ctx, dest, text, opts = {}) {
    if (!ctx || !text) return false;
    // a line in a voice asked for by name (a person's own voice: src/reactions.js, src/cityai.js) is theirs, even when an
    // old recorded take has the same words ("Argh!", "Oi!"), which would come back in the crackhead's old voice
    const e = opts.voice ? null : this.find(text);
    if (e) return this.play(ctx, dest, text, opts);
    if (!this.aiVoice) return false;
    const dir = opts.voice ? null : this.dirFor(text);        // (a voice asked for by name comes with its own direction)
    let voice_id = opts.voice || dir?.voice || this.voiceFor({ ...opts, text });
    if (typeof opts.female === 'boolean' && !fitsBody(voice_id, opts.female)) voice_id = matchVoice(voice_id, opts.female, undefined, `${opts.who || ''}|${text}`);   // (a recorded line in the wrong gender's voice: the right one - data/voice_match_2026.json)
    opts = withLog(opts, { text, voice_id, ...(dir?.family && !opts.alog?.situation ? { situation: 'variety:' + dir.family } : {}) });   // (a version of a repeated line: src/variety.js)
    const r = await this.aiTTS(text, voice_id, dir?.emotion || opts.emotion || this.emotionFor(null, text), 3000, dir?.intensity ?? opts.intensity, dir ? dir.delivery || '' : opts.delivery || '');
    if (opts.alive && !opts.alive()) return false;
    if (r?.audio_url) {
      const buf = await this.fetchBuffer(ctx, r.audio_url);
      if (buf) return !!this.playBuffer(ctx, dest, buf, withLog(opts, { source: 'recorded', note: 'voice cache' }));
    }
    if (r?.stream_url) return this.playStream(r.stream_url, { ...opts, follow: opts.follow || (opts.x !== undefined ? () => ({ x: opts.x, z: opts.z }) : undefined) });
    return false;
  },
  /** an NPC reaction's rendered line (audio_url from the agent service) */
  async playUrl(url, opts = {}) {
    const ctx = this.sfx?.ctx, dest = this.sfx?.voiceBus || this.sfx?.master || ctx?.destination;
    if (!ctx || !url) return false;
    const buf = await this.fetchBuffer(ctx, url.startsWith('http') ? url : this.ai.api + url);
    if (!buf || (opts.alive && !opts.alive())) return false;
    return !!this.playBuffer(ctx, dest, buf, withLog({ interrupt: false, ...opts }, { source: opts.alog?.source || 'recorded', note: opts.alog?.note || 'voice cache' }));
  },

  /** the recording a line has in the static voice library, as a clip another player's game may play (online: their
   *  view of your conversation, src/multiplayer/online.js talk): 'c:<id>' (the exported cache, assets/voices/cache) or
   *  't:<file>' (an assets/voices take), or '' - only looked up, never rendered. r: the line's voice ({ voice_id, emotion,
   *  delivery, audio_url }) as src/agentlink.js sayLine has it; none: a scripted line found by its words. */
  clipFor(text, r = null, opts = null) {
    const m = r?.audio_url && /assets\/voices\/cache\/([A-Za-z0-9_-]{1,64})\.mp3$/.exec(r.audio_url);
    if (m) return 'c:' + m[1];
    const okId = id => !!id && /^[A-Za-z0-9_-]{1,64}$/.test(id);
    if (r?.voice_id) { const id = this.stat.ready ? this.stat.lines.get(this.staticKey(text, r.voice_id, r.emotion || this.emotionFor(null, text), r.delivery || '')) : null; return okId(id) ? 'c:' + id : ''; }
    const e = this.find(text);
    if (this.stat.ready) {               // (a scripted line in the public build: the voice speak() would ask the library for)
      const t = e ? e.text : text, dir = this.dirFor(t);
      let voice = dir?.voice || this.voiceFor({ ...(opts || {}), entry: e || undefined, text: t });
      if (typeof opts?.female === 'boolean' && !fitsBody(voice, opts.female)) voice = matchVoice(voice, opts.female, undefined, `${opts.who || ''}|${t}`);
      const id = this.stat.lines.get(this.staticKey(t, voice, dir?.emotion || opts?.emotion || this.emotionFor(e, t), dir?.delivery || ''));
      if (okId(id)) return 'c:' + id;
    }
    return e?.file && /^[A-Za-z0-9_-]{1,64}\.mp3$/.test(e.file) ? 't:' + e.file : '';
  },
  /** play another player's conversation line from the voice library (clipFor's clip): a static file at the speaker
   *  (opts.follow), within range; nothing is ever rendered for it. -> true when it played */
  async playClip(clip, opts = {}) {
    const m = /^(c|t):([A-Za-z0-9_-]{1,64}(?:\.mp3)?)$/.exec(clip || '');
    const ctx = this.sfx?.ctx, dest = this.sfx?.voiceBus || this.sfx?.master || ctx?.destination;
    if (!m || !ctx || (m[1] === 't') !== m[2].endsWith('.mp3')) return false;
    const url = new URL(m[1] === 'c' ? this.stat.base + m[2] + '.mp3' : 'assets/voices/' + m[2], location.href).href;
    const buf = await this.fetchBuffer(ctx, url);
    if (!buf || (opts.alive && !opts.alive())) return false;
    return !!this.playBuffer(ctx, dest, buf, withLog({ interrupt: true, range: 30, ...opts }, { text: opts.text, who: opts.who, source: 'recorded', note: "voice library: another player's conversation" }));
  },

  // ---- real voices where there used to be synthesized ones (the user heard "aliens speaking")
  screamBufs: [],
  /** once the agent service is up (src/agentlink.js health): the crowd murmur built from ~16 real crowd lines in its
   *  voice cache (src/audio.js setWalla), and the screams (rendered the first time, cached after). Once a session. */
  async warmReal() {
    const ctx = this.sfx?.ctx;
    if (this._realWarm || !this.aiVoice || !ctx) return;
    this._realWarm = true;
    try {
      const bufs = [];
      if (CONFIG.staticVoices) {            // public build: 16 of the exported crowd lines (like the service's /walla pick)
        const pool = [...(this.stat.walla || [])];
        for (let i = 0; i < 16 && pool.length; i++) {
          const id = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
          const b = await this.fetchBuffer(ctx, this.stat.base + id + '.mp3'); if (b) bufs.push(b);
        }
      } else {
        const j = await fetch(this.ai.api + '/walla?n=16').then(r => (r.ok ? r.json() : null));
        for (const u of j?.clips || []) { const b = await this.fetchBuffer(ctx, this.ai.api + u); if (b) bufs.push(b); }
      }
      if (bufs.length >= 4) this.sfx.setWalla?.(bufs);
    } catch { /* no murmur is better than an alien one */ }
    const more = SCREAM_VARIANTS.slice(0, LITE ? 4 : TOUCH ? 8 : SCREAM_VARIANTS.length);
    for (const [text, voice, emotion = 'afraid', delivery = ''] of [...SCREAMS, ...more]) {   // one at a time: each is one render, ever
      const buf = await this._realLine(ctx, text, voice, emotion, delivery, delivery ? 1 : null);
      if (buf) this.screamBufs.push({ buf, female: /_f(_|$)/.test(voice), text, voice });
    }
  },
  /** a line in a voice as an AudioBuffer: the cached file, or (first time) the whole render stream, which caches it */
  async _realLine(ctx, text, voice, emotion, delivery = '', intensity = null) {
    const r = await this.aiTTS(text, voice, emotion, 6000, intensity, delivery);
    if (r?.audio_url) return this.fetchBuffer(ctx, r.audio_url);
    if (!r?.stream_url) return null;
    AudioLog.play({ kind: 'voice', text, voice_id: voice, source: 'live-tts', ok: false, category: 'Screams', note: 'rendered once for later (not heard now)' });
    try {
      const res = await fetch(r.stream_url), type = res.headers.get('content-type') || '', data = await res.arrayBuffer();
      if (!/l16|pcm/i.test(type)) return await ctx.decodeAudioData(data);
      const rate = +(/rate=(\d+)/i.exec(type)?.[1] || 24000), n = data.byteLength >> 1, v = new DataView(data);
      if (n < 2400) return null;
      const b = ctx.createBuffer(1, n, rate), ch = b.getChannelData(0);
      for (let i = 0; i < n; i++) ch[i] = v.getInt16(i * 2, true) / 32768;
      return b;
    } catch { return null; }
  },
  /** a real scream at (x, z) (someone hit by a car, a bus hijack): false when none is ready yet (then: silence) */
  scream(x, z, female) {
    const ctx = this.sfx?.ctx; if (!ctx || !this.screamBufs.length) return false;
    const mine = this.screamBufs.filter(s => female == null || s.female === !!female), pool = mine.length ? mine : this.screamBufs;
    // a shuffle-bag (each scream once before any repeats, never the same twice in a row): unplayed ones first
    const bag = this._screamBag ||= new Set();
    let fresh = pool.filter(q => !bag.has(q) && q !== this._lastScream);
    if (!fresh.length) { for (const q of pool) bag.delete(q); fresh = pool.filter(q => q !== this._lastScream); if (!fresh.length) fresh = pool; }
    const s = fresh[Math.floor(Math.random() * fresh.length)];
    bag.add(s); this._lastScream = s;
    return !!this.playBuffer(ctx, this.sfx.voiceBus || this.sfx.master, s.buf, { x, z, range: 45, volume: 0.9, interrupt: false, key: `scream_${Math.random()}`,
      alog: { text: s.text, voice_id: s.voice, who: 'a passer-by (scream)', category: 'Screams', situation: 'variety:screams', note: 'voice cache' } });
  },
};
