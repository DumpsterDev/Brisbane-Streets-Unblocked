// The audio play log (user request 2026-10-05: "is there a way to do a log to see what audio is being played the most?").
// Every sound the game plays reports itself here with one call at its chokepoint:
//   AudioLog.play({ kind, key | text, speaker, voice_id, category, situation, source, ok, dur })
//     kind    'voice' | 'sfx' | 'music' | 'radio' | 'ambient'
//     source  'recorded'      a recorded take (assets/voices mp3) or a line already in the agent service's voice cache
//             'live-tts'      rendered by the agent service right now (costs OpenRouter credit)
//             'browser-tts'   the browser's own speech synthesis (opt-in: localStorage.browserVoice = '1')
//             'caption-only'  no voice: the subtitle carried it
//             'synth'         made up on the spot with WebAudio (effects, busker and radio music)
//             'stream'        a live internet radio stream
//   AudioLog.sfx(key, o)                   shorthand for a synthesised effect
//   AudioLog.wrap(obj, names, prefix, o)   logs each call of obj[name] (calls made inside it are not logged again)
// Cheap: one small event object per sound, counts in a Map, the last 2000 events in a ring buffer. Nothing per frame.
// Where it goes (start(), main.js): every 30 s and when the tab is hidden, the new events are POSTed to the recorder
// (POST /api/audiolog on the game's own server, else the standalone recorder on http://127.0.0.1:8791:
// tools/faults/recorder.mjs), which appends them to logs/audio_plays.jsonl and keeps logs/audio_summary.json.
// Unsent events and this browser's totals are also kept in localStorage ('audiolog.v1').
// Look at it: F9 in the game (src/audiolog_overlay.js), tools/audiolog/view.html, node tools/audiolog/report.mjs.
// Debug: __game.audioLog (.top(20), .recent(50), .stats(), .flush(), .reset()). ?audiolog=0 turns it off.
// Test-only: ?audioRecorder=<port> points the fallback at http://127.0.0.1:<port> instead of 8791.
export const KINDS = Object.freeze(['voice', 'sfx', 'music', 'radio', 'ambient']);
export const SOURCES = Object.freeze(['recorded', 'live-tts', 'browser-tts', 'caption-only', 'synth', 'stream']);
const RING = 2000, MAX_KEYS = 4000, MAX_PENDING = 4000, BATCH = 1500, FLUSH_MS = 30000, STORE = 'audiolog.v1';
const DEFAULT_PORT = 8791;
// (the public build sends nothing anywhere: src/config.js audioLogUpload = false; the log stays in the tab)
import { CONFIG } from './config.js';
const str =(v, max) => (v == null ? '' : String(v)).slice(0, max);

export function createAudioLog(opts = {}) {
  const now = opts.now || (() => Date.now());
  const ring = new Array(opts.ring || RING);
  let ri = 0, rn = 0, depth = 0, seq = 0, timer = 0, sending = false, base = null, fallback = opts.fallback || `http://127.0.0.1:${DEFAULT_PORT}`;
  const session = new Map(), total = new Map();          // `${kind}|${key}` -> entry (this page / this browser)
  let pending = [];
  // (opts.collect: keep events to send without start(): tests)
  const S = { on: true, started: !!opts.collect, sessionId: rid(), t0: now(), events: 0, liveTTS: 0, liveTTSAll: 0, sent: 0, sendFails: 0, lastSend: 0, lastError: '', ms: 0 };

  function rid() { return 's' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
  function bump(map, id, ev) {
    let e = map.get(id);
    if (!e) {
      if (map.size >= MAX_KEYS) evict(map);
      e = { kind: ev.kind, key: ev.key, text: ev.text || '', n: 0, fail: 0, first: ev.at, last: 0, src: {}, who: '', voice: '', cat: '', dur: 0 };
      map.set(id, e);
    }
    if (ev.ok === false) e.fail++; else e.n++;
    e.last = ev.at;
    e.src[ev.source] = (e.src[ev.source] || 0) + 1;
    if (ev.speaker) e.who = ev.speaker;
    if (ev.voice_id) e.voice = ev.voice_id;
    if (ev.category) e.cat = ev.category;
    if (ev.dur > 0) e.dur = ev.dur;
    return e;
  }
  function evict(map) {                                   // full: the least played (then the oldest) quarter goes
    const arr = [...map.entries()].sort((a, b) => a[1].n - b[1].n || a[1].last - b[1].last);
    for (let i = 0; i < arr.length / 4; i++) map.delete(arr[i][0]);
  }

  /** one sound played (or failed to). -> the event, or null when the log is off */
  function play(o) {
    if (!S.on || !o) return null;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const kind = KINDS.includes(o.kind) ? o.kind : 'sfx';
    const text = o.text ? str(o.text, 400).trim() : '';
    const key = str(o.key || text || 'unknown', 200);
    const ev = {
      at: now(), kind, key, source: SOURCES.includes(o.source) ? o.source : kind === 'voice' ? 'recorded' : 'synth',
      ok: o.ok !== false, session: S.sessionId, sq: ++seq,   // (session + sq: the recorder drops a batch it already has)
    };
    if (text && text !== key) ev.text = text;
    if (o.speaker) ev.speaker = str(o.speaker, 80);
    if (o.voice_id) ev.voice_id = str(o.voice_id, 60);
    if (o.category) ev.category = str(o.category, 80);
    if (o.situation) ev.situation = str(o.situation, 160);
    if (o.id) ev.line_id = str(o.id, 100);
    if (o.dur > 0) ev.dur = Math.round(o.dur * 100) / 100;
    if (o.note) ev.note = str(o.note, 120);
    try { const p = api.where?.(); if (p) ev.place = str(p, 80); } catch { /* */ }
    try { const m = api.clock?.(); if (m >= 0) { const h = Math.floor(m / 60) % 24, mm = Math.floor(m % 60); ev.game_time = (h < 10 ? '0' : '') + h + ':' + (mm < 10 ? '0' : '') + mm; } } catch { /* */ }
    if (ev.source === 'live-tts') { S.liveTTS++; S.liveTTSAll++; }
    S.events++;
    const id = kind + '|' + key;
    bump(session, id, ev); bump(total, id, ev);
    ring[ri] = ev; ri = (ri + 1) % ring.length; if (rn < ring.length) rn++;
    if (S.started) { pending.push(ev); if (pending.length > MAX_PENDING) pending.splice(0, pending.length - MAX_PENDING); }
    if (t0) S.ms += performance.now() - t0;
    return ev;
  }
  const sfx = (key, o) => (depth ? null : play({ kind: 'sfx', source: 'synth', ...o, key }));
  /** log every call of obj[name] for these names (prefix + name); a logged call's own inner calls aren't logged again.
   *  o.kind, o.when(this) -> false: don't log this call (e.g. the audio isn't started) */
  function wrap(obj, names, prefix = '', o = {}) {
    for (const name of names) {
      const f = obj[name];
      if (typeof f !== 'function' || f.__alog) continue;
      const w = function (...a) {
        if (depth || !S.on || (o.when && !o.when(this))) return f.apply(this, a);
        play({ kind: o.kind || 'sfx', source: o.source || 'synth', key: prefix + name, category: o.category, situation: o.situation });
        depth++;
        try { return f.apply(this, a); } finally { depth--; }
      };
      w.__alog = true;
      obj[name] = w;
    }
    return obj;
  }
  /** run fn without logging what it plays (the caller has logged it already) */
  function quiet(fn) { depth++; try { return fn(); } finally { depth--; } }

  // ---------------------------------------------------------------- reading it
  const scopeMap = scope => (scope === 'session' ? session : total);
  /** the most played: [{ kind, key, text, n, fail, src, who, voice, cat, first, last }] */
  function top(n = 20, { scope = 'all', kind = null, category = null, source = null } = {}) {
    const out = [];
    for (const e of scopeMap(scope).values()) {
      if (kind && e.kind !== kind) continue;
      if (category && (e.cat || '(none)') !== category) continue;
      if (source && !e.src[source]) continue;
      out.push(e);
    }
    out.sort((a, b) => b.n - a.n || b.last - a.last);
    return out.slice(0, n);
  }
  function counts(scope = 'all') {
    const by = { kind: {}, source: {}, category: {}, speaker: {} };
    for (const e of scopeMap(scope).values()) {
      const n = e.n + e.fail;
      by.kind[e.kind] = (by.kind[e.kind] || 0) + n;
      for (const s in e.src) by.source[s] = (by.source[s] || 0) + e.src[s];
      const c = e.cat || '(none)'; by.category[c] = (by.category[c] || 0) + n;
      if (e.who) by.speaker[e.who] = (by.speaker[e.who] || 0) + n;
    }
    return by;
  }
  /** the last n events, newest first */
  function recent(n = 50) {
    const out = [];
    for (let k = 1; k <= Math.min(n, rn); k++) out.push(ring[(ri - k + ring.length) % ring.length]);
    return out;
  }
  function stats() {
    return { on: S.on, session: S.sessionId, events: S.events, keys: { session: session.size, all: total.size }, ring: rn, pending: pending.length,
      liveTTS: S.liveTTS, liveTTSAll: S.liveTTSAll, sent: S.sent, sendFails: S.sendFails, lastSend: S.lastSend, lastError: S.lastError,
      recorder: base == null ? null : base || '(same origin)', ms: Math.round(S.ms * 100) / 100, msPerEvent: S.events ? Math.round(S.ms / S.events * 1e4) / 1e4 : 0 };
  }
  /** forget the counts (this page and this browser's totals; the recorder's files keep everything) */
  function reset() { session.clear(); total.clear(); S.liveTTS = 0; S.liveTTSAll = 0; ri = 0; rn = 0; S.events = 0; S.ms = 0; save(); }

  // ---------------------------------------------------------------- browser storage + the recorder
  const ls = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };
  function save() {
    const L = ls(); if (!L) return;
    try {
      const keep = [...total.values()].sort((a, b) => b.n - a.n).slice(0, 1500);
      L.setItem(STORE, JSON.stringify({ v: 1, liveTTS: S.liveTTSAll, total: keep, pending: pending.slice(-2000) }));
    } catch { /* storage full or off: the recorder has it */ }
  }
  function load() {
    const L = ls(); if (!L) return;
    try {
      const j = JSON.parse(L.getItem(STORE) || 'null');
      if (!j || j.v !== 1) return;
      for (const e of j.total || []) if (e && e.kind && e.key != null) total.set(e.kind + '|' + e.key, { ...e, src: e.src || {} });
      S.liveTTSAll = +j.liveTTS || 0;
      if (Array.isArray(j.pending)) pending = j.pending.filter(e => e && e.kind && e.key).slice(-MAX_PENDING);   // last time's unsent ones
    } catch { /* a bad copy: start again */ }
  }
  async function post(url, body, keepalive) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive, cache: 'no-store' });
    return r;
  }
  /** send the unsent events to the recorder. -> true when they arrived (or there was nothing to send) */
  async function flush(leaving = false) {
    if (!(opts.upload ?? CONFIG.audioLogUpload)) { pending.length = 0; if (leaving) save(); return true; }   // public build: nowhere to send it (kept in the tab)
    if (!pending.length) { if (leaving) save(); return true; }
    if (sending && !leaving) return false;            // (leaving: send anyway; the recorder drops what it already has)
    sending = true;
    const batch = pending.slice(0, leaving ? 400 : BATCH);   // (keepalive bodies are limited to 64 KB)
    const body = JSON.stringify({ session: S.sessionId, events: batch });
    const tries = base == null ? ['', fallback] : base === '' ? ['', fallback] : [base, ''];
    try {
      for (const b of tries) {
        let r;
        try { r = await post(b + '/api/audiolog', body, leaving); } catch (err) { S.lastError = String(err?.message || err); continue; }
        if (r.status === 404 || r.status === 405) { S.lastError = `${b || 'same origin'}: ${r.status}`; continue; }   // (an old server with no route)
        if (!r.ok) { S.lastError = `${b || 'same origin'}: ${r.status}`; S.sendFails++; return false; }
        base = b;
        const i = pending.indexOf(batch[batch.length - 1]);
        pending.splice(0, i >= 0 ? i + 1 : batch.length);
        S.sent += batch.length; S.lastSend = now(); S.lastError = '';
        return true;
      }
      S.sendFails++;
      return false;
    } finally { sending = false; save(); }
  }
  /** start keeping the log (main.js, once): load this browser's totals, flush every 30 s and when the tab is hidden */
  function start() {
    if (S.started || typeof window === 'undefined') return api;
    try {
      const q = new URLSearchParams(location.search);
      if (q.get('audiolog') === '0') { S.on = false; return api; }
      const p = q.get('audioRecorder');
      if (/^\d{4,5}$/.test(p || '') && +p > 1023 && +p < 65536) fallback = `http://127.0.0.1:${+p}`;
    } catch { /* */ }
    load();
    S.started = true;
    timer = setInterval(() => { flush(); }, FLUSH_MS);
    const away = () => { flush(true); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') away(); });
    addEventListener('pagehide', away);
    if (pending.length) setTimeout(() => flush(), 5000);   // last session's leftovers
    return api;
  }
  function stop() { clearInterval(timer); timer = 0; S.started = false; }

  const api = {
    play, sfx, wrap, quiet, top, counts, recent, stats, reset, flush, start, stop, save,
    where: null, clock: null,                              // main.js: () => the place name, () => game minutes
    get on() { return S.on; }, set on(v) { S.on = !!v; },
    get liveTTS() { return S.liveTTS; },
    get pending() { return pending.length; },
    get depth() { return depth; },
    _maps: { session, total },
  };
  return api;
}

/** the game's log (every module imports this one) */
export const AudioLog = createAudioLog();
