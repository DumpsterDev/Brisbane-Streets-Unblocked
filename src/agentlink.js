// The game's link to the NPC agent service (ai/, python -m uvicorn ai.api.main:app --port 8000): requests with
// timeouts, a health check that also tells voices.js whether AI voices are on, the talk box (T), and one way for any
// NPC to say a line out loud (subtitle + voice at their position). Without the service everything still works on the
// game's own lines and the browser's voice.
import { Voices } from './voices.js';
import { Speech, PRIO } from './speech.js';
import { AudioLog } from './audiolog.js';
import { varyNpc } from './variety.js';
import { fitsBody, matchVoice } from './npc/voicematch.js';   // (the voice follows the speaker's body)   // (the most-repeated NPC lines get their recorded versions: shuffle-bags)
import { latLonToXZ } from './missions/locate.js';
import { CONFIG } from './config.js';
import { npcLineProblem } from './sim/moderation.js';   // (what an AI character may say: the legal pass, BOSE s 8A)
import { createAISession, createAIGate, turnstileSource, MAX_TALK } from './aisession.js';
import { analytics } from './analytics.js';   // (aiHeaders: the anon id, so the server adds up its AI cost per player; none when stats are off)
import { checkTalk, redactPersonal, BRUSH_OFF, BRUSH_OFF_HARMFUL, HELP_FLAGS } from './talksafety.js';   // (what the player says: checked before it leaves - the data audit 2026-10-29)
import { aiConsent, PRIVACY_URL, MIC_NOTICE as MIC_WORDS, TOAST_OFF } from './aiconsent.js';   // (the AI characters' notice, their off switch, the help card)

// where the agent service is (src/config.js aiService). Locally localStorage npcApi can point it elsewhere; online it is
// fixed (the page's CSP allows only that origin) and needs a session (src/aisession.js). agentService off: API ''.
export const API = !CONFIG.agentService ? '' : CONFIG.aiAuth ? CONFIG.aiService
  : (() => { try { return localStorage.getItem('npcApi') || CONFIG.aiService; } catch { return CONFIG.aiService; } })();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// "How do I get to South Bank?" -> the game looks it up (so nobody sends you to Northbridge): real places, real bearings
const LANDMARKS = [
  { re: /south ?bank|streets beach|the beach|lagoon/i, name: 'South Bank Parklands', ll: [-27.4783, 153.0232], south: true },
  { re: /queen st(reet)? mall|the mall\b/i, name: 'the Queen Street Mall', ll: [-27.4698, 153.0251] },
  { re: /city hall|king george sq/i, name: 'King George Square and City Hall', ll: [-27.4687, 153.0235] },
  { re: /roma st/i, name: 'Roma Street station', ll: [-27.4657, 153.0190] },
  { re: /central( station)?\b|train station|railway station/i, name: 'Central station', ll: [-27.4661, 153.0260] },
  { re: /botanic|the gardens/i, name: 'the City Botanic Gardens', ll: [-27.4750, 153.0300] },
  { re: /eagle st|riverside|eagle street pier/i, name: 'Eagle Street and the Riverside', ll: [-27.4680, 153.0317] },
  { re: /story bridge/i, name: 'the Story Bridge', ll: [-27.4636, 153.0356] },
  { re: /the valley|fortitude valley|chinatown|brunswick st/i, name: 'Fortitude Valley', ll: [-27.4570, 153.0343] },
  { re: /west end|boundary st/i, name: 'West End', ll: [-27.4800, 153.0100], south: true },
  { re: /museum|art gallery|goma|\bqag\b|cultural cent/i, name: 'the Cultural Centre (museum and galleries)', ll: [-27.4730, 153.0180], south: true },
  { re: /\bwheel\b/i, name: 'the Wheel of Brisbane', ll: [-27.4750, 153.0210], south: true },
  { re: /qpac|performing arts/i, name: 'QPAC', ll: [-27.4745, 153.0196], south: true },
  { re: /anzac sq/i, name: 'Anzac Square', ll: [-27.4668, 153.0268] },
  { re: /parliament/i, name: 'Parliament House', ll: [-27.4752, 153.0275] },
  { re: /queen'?s wharf|casino|treasury/i, name: "Queen's Wharf", ll: [-27.4715, 153.0236] },
  { re: /kangaroo point|the cliffs/i, name: 'the Kangaroo Point Cliffs', ll: [-27.4790, 153.0340], south: true },
  { re: /suncorp|lang park/i, name: 'Suncorp Stadium', ll: [-27.4648, 153.0095] },
  { re: /\bgabba\b/i, name: 'the Gabba', ll: [-27.4858, 153.0381], south: true },
  { re: /victoria bridge/i, name: 'Victoria Bridge', ll: [-27.4727, 153.0201] },
  { re: /post office sq/i, name: 'Post Office Square', ll: [-27.4677, 153.0277] },
];
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
/** facts for a question that names a Brisbane place, as seen from (x, z): { 'South Bank Parklands': 'about 900 m south-west, ...' } */
export function directionFacts(W, text, x, z) {
  if (!W?.meta || !text) return null;
  const facts = {};
  const here = W.placeName?.(x, z) || '';
  const southSide = /South Bank|South Brisbane|West End|Kangaroo Point|Woolloongabba/i.test(here);
  for (const L of LANDMARKS) {
    if (!L.re.test(text)) continue;
    const [lx, lz] = latLonToXZ(W, L.ll[0], L.ll[1]);
    const dx = lx - x, dz = lz - z, d = Math.hypot(dx, dz);
    const dir = COMPASS[Math.round(((Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360) / 45) % 8];
    let f = d < 150 ? 'right here, a minute away' : d < 1000 ? `about ${Math.round(d / 50) * 50} m ${dir}` : `about ${(d / 1000).toFixed(1)} km ${dir}`;
    if (!!L.south !== southSide && d > 250) f += ', across the river over Victoria Bridge';
    if (d >= 150) f += `, about ${Math.max(2, Math.round(d / 80))} minutes' walk`;
    facts[L.name] = f;
    if (Object.keys(facts).length >= 2) break;
  }
  return Object.keys(facts).length ? facts : null;
}

/** gap in metres between a car's body (its length x width box) and a person at (x, z); 0 = touching */
export function carGap(car, x, z) {
  const u = car.mesh?.userData || {};
  const cx = car.x ?? car.mesh.position.x, cz = car.z ?? car.mesh.position.z, h = car.heading ?? car.mesh.rotation.y;
  const fx = Math.sin(h), fz = Math.cos(h), dx = x - cx, dz = z - cz;
  const along = Math.abs(dx * fx + dz * fz) - (car.len || u.len || 4.5) / 2;
  const side = Math.abs(dx * fz - dz * fx) - (car.wid || u.wid || 1.8) / 2;
  return Math.hypot(Math.max(0, along), Math.max(0, side));
}

export function createAgentLink({ player, subtitle, sfx, toast, speech = Speech, playthroughId = () => '' }) {
  let seq = 0, lastHealth = -99, clock = 0, lastAi = null;   // lastAi: the last AI-written line heard ('Report last AI line')
  const heard = [];                      // the last lines NPCs began saying: { key (speaker id), name, text, t } (recentLines)
  const S = { online: false, info: null };
  Voices.ai.api = API;
  if (sfx) Voices.sfx = sfx;
  Voices.listener = () => player;
  const rid = p => `${p}_${Date.now().toString(36)}_${++seq}`;
  // online (CONFIG.aiAuth): Turnstile -> a session -> a bearer token on every request; no session = offline (stock lines).
  // The gate: the service's 429 / daily_limit / 503 answers, the talk cooldown and the 200-character cap (src/aisession.js).
  const gate = createAIGate({ toast, cooldown: CONFIG.talkCooldown || 0 });
  const session = CONFIG.aiAuth && API ? createAISession({ api: API, getTurnstileToken: turnstileSource(CONFIG.turnstileSiteKey), log: m => console.info(m),
    store: { get: () => localStorage.getItem('brisvegasAiPrev'), set: t => localStorage.setItem('brisvegasAiPrev', t) } }) : null;
  const aiFetch = (url, init) => (session ? session.request(url, init) : fetch(url, init));
  const offline = () => { S.online = Voices.ai.online = false; return null; };
  const localId = (() => {                  // this browser's player: NPC memories and relationships are per player (online: the server's player_id)
    const make = () => 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    try { let id = localStorage.getItem('brisvegasPlayer'); if (!id) { id = make(); localStorage.setItem('brisvegasPlayer', id); } return id; }
    catch { return make(); }
  })();

  // online: the server lets each player have one AI request in flight, so the background ones (world events, NPC
  // chatter, action results) go one at a time and never while you're waiting for an answer; your talk goes first.
  // Chatter that can't go at once is skipped; an event waits up to 3 s (then its stock line). Locally: no queue.
  const BG_WAIT = { '/event': 3000, '/chatter': 0, '/action_result': 8000 };
  const flight = { bg: 0, conv: 0, waiters: [] };
  const bgFree = () => flight.bg === 0 && flight.conv === 0;
  const pump = () => {
    while (bgFree() && flight.waiters.length) { const w = flight.waiters.shift(); if (w.done) continue; w.done = true; clearTimeout(w.t); flight.bg++; w.ok(true); }
  };
  const takeBg = path => {
    if (bgFree() && !flight.waiters.length) { flight.bg++; return Promise.resolve(true); }
    const wait = BG_WAIT[path] ?? 3000;
    if (!wait) return Promise.resolve(false);
    return new Promise(ok => { const w = { ok, done: false }; w.t = setTimeout(() => { if (!w.done) { w.done = true; ok(false); } }, wait); flight.waiters.push(w); });
  };
  const events = [];                         // the /event requests: { t (speech clock), settled: Promise<bool> } (eventSince)
  async function post(path, body, ms = 9000) {
    if (!CONFIG.agentService) return null;   // (no service: the callers' stock lines)
    if (path === '/event') {
      let done; const ev = { t: speech.clock ?? clock, settled: new Promise(r => { done = r; }) };
      events.push(ev); if (events.length > 16) events.shift();
      const r = await post1(path, body, ms); done(!!r); return r;
    }
    return post1(path, body, ms);
  }
  async function post1(path, body, ms) {
    if (!aiConsent.on) return offline();     // (AI characters off: nothing goes to the AI service, stock lines)
    // (the public build: nothing goes to the AI service before the player has seen the AI notice - the one-time card the
    //  first time they talk or type to a character (openTalk / mic below; the owner, 2026-10-30), never at join; until
    //  then the game's own lines. The second audit, 2026-10-29)
    if (session && !aiConsent.seen) return offline();
    const why = gate.skip(path);             // (told to wait, out of chats for today, or resting: stock lines)
    if (why) return why === 'ai_resting' ? offline() : null;
    const queued = !!session && path in BG_WAIT, conv = !!session && path === '/conversation';
    if (path === '/conversation') { gate.noteTalk(); if (typeof body?.text === 'string') body = { ...body, text: redactPersonal(gate.trim(body.text)).text }; }   // (redacted again: any caller)
    if (queued && !(await takeBg(path))) return null;   // (busy: this one's stock line)
    if (conv) flight.conv++;
    try {
      if (session && !(await session.token())) return offline();   // (no session: Turnstile blocked, the service down)
      for (let attempt = 0; ; attempt++) {
        const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
        try {
          const run = playthroughId();
          const res = await aiFetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...analytics.aiHeaders(), ...(run ? { 'X-Playthrough-Id': run } : {}) }, body: JSON.stringify(body), signal: ac.signal });
          if (!res) return offline();
          S.online = Voices.ai.online = res.status < 500;   // a 4xx (e.g. a cancelled request) is the service answering
          if (res.ok) {
            const j = await res.json();
            // the server stopped the line (src/talksafety.js missed it): self-harm -> the help card, and a kind word instead of the help text
            if (path === '/conversation' && j?.safety === 'help') { aiConsent.help(Date.now(), j.help_topic || 'self_harm'); return { ...j, speech: "Hey. That sounds rough. Look after yourself, yeah?" }; }
            return j;
          }
          if (res.status !== 429 && res.status !== 503) return null;
          const j = await res.json().catch(() => null);
          const ra = +j?.retry_after || +res.headers?.get?.('Retry-After') || 0;
          if (path === '/conversation' && res.status === 429 && j?.error === 'slow_down' && ra <= 1 && !attempt) {   // (a moment's wait: once more,
            clearTimeout(t); await new Promise(r => setTimeout(r, Math.max(250, ra * 1000))); continue;            //  quietly, still inside TALK.slow)
          }
          gate.seen(path, res.status, j, res.headers);
          return null;
        } catch { return offline(); } finally { clearTimeout(t); }
      }
    } finally {
      if (queued) flight.bg--;
      if (conv) flight.conv--;
      if (queued || conv) pump();
    }
  }
  async function health() {
    lastHealth = clock;
    if (!CONFIG.agentService) {               // no service; the recorded lines still play (src/voices.js static)
      S.online = Voices.ai.online = false;
      Voices.warmReal?.();
      return;
    }
    try {
      if (!aiConsent.on || (session && !aiConsent.seen) || gate.skip('/health') === 'ai_resting' || (session && !(await session.token()))) S.online = false;   // (AI off / not told yet / resting / no session)
      else {
        const r = await aiFetch(API + '/health', { signal: AbortSignal.timeout(4000) });   // (1.5 s was too tight: a slow check = "offline")
        S.online = !!r?.ok;
        if (r?.ok) { S.info = { ...(session?.info || {}), ...await r.json() }; Voices.ai.tts = S.info.tts_mode || 'browser'; }   // (online: voice_pools, tts_mode come with the session)
        else if (r?.status === 503) gate.seen('/health', r.status, await r.json().catch(() => null), r.headers);
      }
    } catch { S.online = false; }
    Voices.ai.online = S.online;
    if (S.online || CONFIG.staticVoices) Voices.warmReal?.();   // real screams and a real-voice crowd murmur (once a session, src/voices.js)
  }

  // ------------------------------------------------------------------ browser voice (no service / no AI voice)
  let voices = null;
  const voiceList = () => (voices && voices.length ? voices : (voices = 'speechSynthesis' in window ? speechSynthesis.getVoices() : []));
  function browserVoice(hint = {}) {
    const vs = voiceList(), lang = hint.lang || 'en-AU';
    const same = vs.filter(v => v.lang?.replace('_', '-').toLowerCase() === lang.toLowerCase());
    const pool = same.length ? same : vs.filter(v => /^en/i.test(v.lang));
    const fem = /catherine|natasha|karen|female|zira|hazel|susan|libby|sonia|aria|jenny/i;
    return (hint.female ? pool.find(v => fem.test(v.name)) : pool.find(v => !fem.test(v.name))) || pool[0] || null;
  }
  /** the browser's voice for a line: queued in the speech scheduler (src/speech.js) by priority. It never cancels
   *  anyone else's line (speechSynthesis has one voice for the whole page); only the same speaker's own line is cut.
   *  vol: 0..1 or () => 0..1 (worked out when it's actually said). o: { key, prio, line, live, onSpeak, onStart, onEnd(ok) } */
  function browserSay(text, hint = {}, vol = 1, emotion = 'neutral', o = {}) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) { o.onEnd?.(false); return false; }
    return speech.say({
      key: o.key ?? 'npc', prio: o.prio ?? PRIO.urgent, text, line: o.line || null, live: o.live || null,
      make: () => {
        const v0 = typeof vol === 'function' ? vol() : vol;
        if (!(v0 > 0)) return null;
        const u = new SpeechSynthesisUtterance(text.replace(/\bmate\b/gi, 'mayt'));
        const v = browserVoice(hint); if (v) u.voice = v;
        u.lang = hint.lang || 'en-AU';
        const p = hint.pitch ?? (hint.female ? 1.1 : 0.85);
        u.pitch = clamp(p * (emotion === 'angry' ? 0.92 : 1), 0.1, 2); u.rate = clamp((hint.rate ?? 1.03) * (emotion === 'angry' ? 1.08 : 1), 0.5, 2);
        u.volume = clamp(v0, 0, 1);
        return u;
      },
      onSpeak: o.onSpeak,
      onStart: () => { AudioLog.play({ kind: 'voice', text, speaker: o.who || '', source: 'browser-tts' }); Voices.onPlay?.(Math.min(6, 0.8 + text.length * 0.065)); o.onStart?.(); },
      onEnd: ok => o.onEnd?.(ok),
    });
  }

  /** an NPC says a line: their voice at their position, and a subtitle with their name (if the player is in earshot)
   *  from the moment the voice starts for as long as it plays.
   *  {name, text, at: {x, z} | follow: () => ({x, z}), r: npc_reaction (audio_url, stream_url, voice_id, voice, emotion,
   *   intensity, delivery: the line's own voice direction - ai/models/tts_direction.py), shout, secs, speaker (their Human: the mouth moves), key (who: their new line replaces their own
   *   previous one, nobody else's), prio (src/speech.js PRIO), valid (() => still worth saying: rechecked right before
   *   it's heard)}
   *  -> false (nothing to say, out of earshot, not valid, or they're busy with something more important) or the line
   *     (src/speech.js: live(), done: Promise that settles when it has been said or dropped, stop()) */
  function sayLine({ name, text, at, follow, r = null, shout, secs, speaker, key, prio = PRIO.urgent, valid = null, share = false }) {
    if (!text) return false;
    { const no = npcLineProblem(text); if (no) { S.screened = (S.screened || 0) + 1; console.info(`[npc] a line was not said (${no})`); return false; } }   // (sexual, self-harm, a slur or a contact: never said, in solo or online - src/sim/moderation.js; the AI server's validator refuses these first)
    // a line said too often (src/variety.js: eshay alarms, crackheads, Esteban and Paula...): this time's version, in
    // the speaker's voice, with its own direction (recorded); a family on cooldown says nothing this time
    let family = '';
    if (r?.voice_id && !r.audio_url && !r.stream_url) {
      const v = varyNpc(text, r.voice_id);
      if (v?.drop) return false;
      if (v) { family = v.family; if (!v.keep) { text = v.text; r = { ...r, voice_id: v.voice || r.voice_id, emotion: v.emotion, intensity: v.intensity, delivery: v.delivery }; } }   // (voice: a band family's version is recorded in a voice of the speaker's band)
    }
    // the speaker's body decides the voice's gender: a voice of the other gender (a service pick, a stock line's take)
    // is swapped for one of theirs, and its rendered audio (the wrong voice) is not used
    const body = speaker?.look;
    if (r?.voice_id && typeof body?.female === 'boolean' && !fitsBody(r.voice_id, body.female)) {
      const { audio_url, stream_url, ...rest } = r; void audio_url; void stream_url;
      r = { ...rest, voice_id: matchVoice(r.voice_id, body.female, body.age, typeof key === 'string' ? key : name) };
    }
    const where = follow || (() => at);
    if (!where()) return false;
    const loud = shout ?? (r && ['angry', 'afraid'].includes(r.emotion) && (r.intensity ?? 0.8) > 0.55);
    const range = loud ? 70 : 30;
    const dist = () => { const p = where(); return p ? Math.hypot(p.x - player.x, p.z - player.z) : Infinity; };
    if (dist() > range || (valid && !valid())) return false;
    const line = speech.begin({ key: key ?? speaker ?? name, prio, npc: true, valid: () => (!valid || !!valid()) && dist() <= range + 6 });
    if (!line) return false;
    if (typeof key === 'string') { heard.push({ key, name, text, t: clock }); if (heard.length > 32) heard.shift(); }   // (recentLines)
    const est = secs ?? clamp(1.4 + text.length * 0.06, 2, 6.5);
    // written by AI: a reply the server's model wrote (source 'llm'), or a caller's AI line (r.ai: NPC-to-NPC chatter from
    // /chatter, the brain's fight barks) -> "(AI)" after the name, and 'Report last AI line' can report it
    const aiWritten = r?.source === 'llm' || r?.ai === true;
    if (aiWritten) lastAi = { key: typeof key === 'string' ? key : '', name, text };
    let voiced = false;
    const showSub = dur => {             // the subtitle, or keep it up for dur more
      if (line.sub?.alive) { line.sub.hold(dur + 0.6); return; }
      const p = where() || player;
      line.sub = subtitle(`${aiWritten ? name + ' (AI)' : name}: "${text}"`, dur + 0.6, false, loud ? null : { x: p.x, z: p.z }, { key: line.key, prio, speaker,
        anchor: speaker ? null : () => { const q = where(); return q ? { x: q.x, y: (q.y ?? player.y ?? 0) + 2.1, z: q.z } : null; } }) || null;
    };
    // online: a conversation's line (prio convo, or share) goes to the players near you as it starts (src/multiplayer/online.js
    // talk) - its words, where the speaker is, and its recording in the voice library if it has one (never rendered for them)
    let shared = false;
    const shareIt = () => {
      if (shared || !link.onShare || !(prio >= PRIO.convo || share)) return;
      shared = true; const p = where();
      try { link.onShare({ name, text, x: p ? p.x : player.x, z: p ? p.z : player.z, speaker, clip: Voices.clipFor ? Voices.clipFor(text, r) : '' }); } catch { /* the online mode's own trouble */ }
    };
    const onStart = secs => {            // their voice has started (secs: how long it is, when that's known)
      if (!line.live()) { line.stop(); return; }
      shareIt();
      voiced = line.started = true;
      showSub(secs > 0 ? secs : est + 4);                // (a stream's length isn't known yet: onEnd trims it)
    };
    const onEnd = () => { line.sub?.end(0.6); line.finish(true); };
    const vol = () => clamp(1 - (dist() - 4) / (range - 4), 0.12, 1);
    // no AI voice for it: the words alone, as a subtitle. (The browser's own voice, pitched for the character, sounded
    // robotic, "like aliens speaking", which is worse than silence. browserSay stays for an explicit opt-in.)
    const alog = { text, who: name, voice_id: r?.voice_id || '', ...(r?.source === 'llm' ? { note: 'AI-written line' } : {}), ...(family ? { situation: 'variety:' + family } : {}) };   // (the audio play log, F9)
    const fallback = () => {
      if (!line.live()) { line.finish(false); return; }
      AudioLog.play({ kind: 'voice', text, speaker: name, voice_id: alog.voice_id, source: 'caption-only', note: alog.note, situation: alog.situation });
      onStart(est); speech.after(est, onEnd);
    };
    const settle = ok => { if (ok) return; if (!voiced) fallback(); else { line.sub?.end(0.6); line.finish(false); } };
    const opts = { follow: where, range, volume: 1, speaker, key: line.key, alive: () => line.live(),
                   onHandle: h => line.onStop(() => h.stop?.()), onStart, onEnd, alog };
    if (r?.stream_url) {                 // streamed voice: the words appear when the voice starts (or after 1.2 s at most)
      speech.after(1.2, () => { if (line.live() && !voiced) showSub(est + 1.5); });
      Voices.playStream(r.stream_url, { ...opts, duck: est }).then(settle, () => settle(false));
    } else if (r?.audio_url) Voices.playUrl(r.audio_url, opts).then(settle, () => settle(false));
    else if (r?.voice_id && Voices.aiVoice && Voices.sfx?.ctx) {     // no rendered line yet: ask for it in their voice (cached after once)
      Voices.speak(Voices.sfx.ctx, Voices.sfx.voiceBus || Voices.sfx.master, text, { voice: r.voice_id, emotion: r.emotion, intensity: r.intensity, delivery: r.delivery || '', interrupt: false, ...opts })
        .then(settle, () => settle(false));
    } else fallback();
    speech.after(est + 15, () => { if (!line.stopped) { line.sub?.end(0.6); line.finish(false); } });   // whatever happens, let the speaker go
    return line;
  }

  // ------------------------------------------------------------------ talking faces
  // No face rig here: a small dark mouth on the head bone opens with the voice's loudness (Voices.mouth), and the head
  // nods and tilts a little on the louder syllables. Runs after every animation mixer this frame (npcai.js update).
  const MOUTH_GEO = { g: null };
  const MOUTH_MAT = { m: null };
  const talkers = new Set();
  let clk = 0;
  function mouthFor(h) {
    if (h.__mouth !== undefined) return h.__mouth;
    const head = h.glb?.root.getObjectByName('head');
    if (!head) return (h.__mouth = null);
    if (!MOUTH_GEO.g) {
      const T = window.__THREE;
      if (!T) return null;
      MOUTH_GEO.g = new T.CircleGeometry(0.5, 14);
      MOUTH_MAT.m = new T.MeshBasicMaterial({ color: 0x2a1210 });
    }
    const T = window.__THREE, mouth = new T.Mesh(MOUTH_GEO.g, MOUTH_MAT.m);
    mouth.position.set(0, h.look?.female ? 0.0115 : 0.0085, h.look?.female ? 0.092 : 0.095);   // on the lip line (checked in close-ups)
    if (h.mouthAt) mouth.position.copy(h.mouthAt);   // (a body of their own - src/calorieguy.js: its lips on the head bone)
    mouth.scale.set(h.mouthW || (h.look?.female ? 0.028 : 0.031), 0.001, 1); mouth.visible = false; mouth.renderOrder = 2;
    head.add(mouth);
    h.__head = head; h.__neck = h.glb.root.getObjectByName('neck');
    return (h.__mouth = mouth);
  }
  function animateTalkers(dt) {
    clk += dt;
    for (const h of Voices.talkers.keys()) talkers.add(h);
    for (const h of talkers) {
      const a = Voices.mouth(h);
      const m = mouthFor(h);
      if (!m) { talkers.delete(h); continue; }
      const open = (m.__o ?? 0) + (a - (m.__o ?? 0)) * Math.min(1, dt * 18);   // a little smoothing
      m.__o = open;
      m.visible = open > 0.04 && h.root.visible;
      m.scale.y = 0.001 + (h.mouthOpen ? Math.sqrt(open) : open) * 0.02 * (h.mouthOpen || 1);   // (a big talker - mouthOpen: the crackheads - opens wide on ordinary words too: the root of the loudness)   // (mouthOpen: a body that talks bigger - the train's crackhead, src/rail/peopledraw.js)
      const head = h.__head, q = head.quaternion;
      // undo last frame's nod if the mixer didn't rewrite the head this frame, then add this frame's
      if (h.__tq && q.equals(h.__tq)) q.copy(h.__tb); else if (h.__tb) h.__tb.copy(q); else h.__tb = q.clone();
      const nod = open * 0.09 + Math.sin(clk * 7.3 + (h.__ph ??= Math.random() * 6)) * open * 0.03;
      const tilt = Math.sin(clk * 3.1 + h.__ph) * open * 0.05;
      if (open > 0.01) { head.rotateX(nod); head.rotateZ(tilt); }
      (h.__tq ??= q.clone()).copy(q);
      if (!Voices.talkers.has(h) && open < 0.01) { m.visible = false; talkers.delete(h); h.__tq = null; }
    }
  }

  // ------------------------------------------------------------------ the talk box (T)
  // a phone / tablet (html.touch: index.html and src/device.js set it before this runs)
  const TOUCH = (() => { try { return !!document.documentElement?.classList?.contains('touch'); } catch { return false; } })();
  const box = document.createElement('div');
  box.id = 'talkbox';
  box.style.cssText = 'position:fixed;left:50%;bottom:18%;transform:translateX(-50%);display:none;z-index:40;background:rgba(10,14,20,.82);'
    + 'padding:10px 12px;border-radius:10px;font:15px system-ui;color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.4)';
  box.innerHTML = '<div id="talkwho" style="opacity:.7;font-size:12px;margin-bottom:6px"></div>'
    // the AI notice and the switch (src/aiconsent.js): always there - the full words the first time, then a short label
    + '<div id="talkai" style="font-size:12px;line-height:1.35;margin:0 0 6px;max-width:min(560px,74vw);opacity:.85"><span class="talkai-text"></span> '
    + '<button type="button" class="talkai-btn" style="font:12px system-ui;padding:1px 8px;border-radius:5px;border:0;cursor:pointer"></button>'
    + ' <button type="button" class="talkai-report" style="display:none;font:12px system-ui;padding:1px 8px;border-radius:5px;border:0;cursor:pointer">Report last AI line</button>'
    + (PRIVACY_URL ? ` <a href="${PRIVACY_URL}" target="_blank" rel="noopener" style="color:#9cd">Privacy</a>` : '') + '</div>'
    + `<form id="talkform" style="display:flex;gap:6px;align-items:center;margin:0"><input id="talkinput" maxlength="${MAX_TALK}" autocomplete="off" enterkeyhint="send" style="width:min(520px,70vw);padding:8px 10px;border-radius:6px;border:0;font:15px system-ui">`
    // (phones and tablets: a Send button and a close button; no Enter / Esc keys on an on-screen keyboard to count on)
    + (TOUCH ? '<button type="submit" class="talk-send">Send</button><button type="button" class="talk-close" aria-label="Close">✕</button>' : '') + '</form>';
  document.body.appendChild(box);
  const input = box.querySelector('input'), whoEl = box.querySelector('#talkwho');
  const aiEl = box.querySelector('.talkai-text'), aiBtn = box.querySelector('.talkai-btn'), repBtn = box.querySelector('.talkai-report');
  const showAiLine = () => {
    try {
      const was = aiConsent.seen;
      const n = aiConsent.noticeLine();
      if (aiEl) aiEl.textContent = n.text;
      if (aiBtn) aiBtn.textContent = n.button;
      if (repBtn) repBtn.style.display = lastAi && session ? '' : 'none';
      if (!was && aiConsent.seen && aiConsent.on) health();   // (told just now: the session can start while they type)
    } catch { /* a partial DOM */ }
  };
  aiBtn?.addEventListener?.('click', e => {
    e?.preventDefault?.();
    aiConsent.set(!aiConsent.on);
    toast?.(aiConsent.on ? 'AI characters on' : TOAST_OFF, 3);
    showAiLine();
    if (link.typing) setTimeout(() => input.focus?.(), 0);
  });
  // 'Report last AI line': the last line an AI wrote for a character goes to the owner (POST /report_line: the
  // character's id, name and words and a reason - never the player's words or id; ai/api/linereports.py, kept 90 days)
  repBtn?.addEventListener?.('click', e => {
    e?.preventDefault?.();
    link.reportLine();
    if (link.typing) setTimeout(() => input.focus?.(), 0);
  });
  // the switch, from anywhere (the talk box, the notice card): off = the session stops (no more Cloudflare checks or
  // refreshes, nothing sent); on / told = the session may start (the second audit: the refresh timer kept running)
  aiConsent.onChange(on => {
    if (!on) { try { session?.stop(); } catch { /* */ } S.online = Voices.ai.online = false; }
    else health();
  });
  /** what the player said, checked before it goes anywhere (src/talksafety.js): -> the text to use, or '' (stopped) */
  const guardTalk = raw => {
    const c = checkTalk(raw);
    if (HELP_FLAGS.has(c.flag)) { aiConsent.help(Date.now(), c.flag); return ''; }   // (the help card; nothing sent, nothing shown to others)
    if (c.flag === 'sexual') { toast?.(BRUSH_OFF, 3); return ''; }
    if (c.flag === 'harmful') { toast?.(BRUSH_OFF_HARMFUL, 3); return ''; }
    if (c.kinds.length) toast?.('Personal info taken out (' + c.kinds.join(', ') + '): keep it to yourself', 3);
    return c.text;
  };
  if (TOUCH) input.style.fontSize = '16px';   // (iOS Safari zooms the page into any input under 16 px)
  let onSay = null;
  const link = {
    /** 'Report last AI line' (the talk box button): -> true when the report went out */
    async reportLine(reason = 'harmful') {
      const l = lastAi;
      if (!l || !session || !API) { toast?.('No AI line to report yet', 2.5); return false; }
      lastAi = null;
      try {
        const res = await fetch(API + '/report_line', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ npc_id: l.key, name: l.name, line: l.text, reason }) });
        toast?.(res?.ok ? "Thanks: that line was reported to the game's owner" : 'Could not send the report: try again later', 3);
        return !!res?.ok;
      } catch { toast?.('Could not send the report: try again later', 3); return false; }
      finally { if (repBtn) repBtn.style.display = 'none'; }
    },
    API, rid, post, health, sayLine, browserSay, animateTalkers, speech,
    ai: { gate, session, flight },           // (online: the session and the service's limits, for the console / tests)
    /** did the service answer an /event sent since t (speech clock)? -> Promise: true (it did: its lines are coming), false
     *  (they all failed or were skipped: say the stock line), null (none was sent). Waits for ones still on their way. */
    async eventSince(t) {
      const mine = events.filter(e => e.t >= t);
      if (!mine.length) return null;
      return (await Promise.all(mine.map(e => e.settled))).some(Boolean);
    },
    typing: false,
    get playerId() { return session?.playerId || localId; },
    get online() { return S.online; },
    get info() { return S.info; },
    update(dt) { clock += dt; if (clock - lastHealth > 20) health(); },
    /** what these speakers (npc ids) said in the last secs, oldest first, as "Name: text" (a 2026 character's scene just
     *  before you talk to them: src/cityai.js sends it so the AI reply follows on from it) */
    recentLines(keys, secs = 90, max = 6) {
      const ks = new Set(keys || []);
      return heard.filter(h => ks.has(h.key) && clock - h.t <= secs).slice(-max).map(h => `${h.name}: ${h.text}`);
    },
    /** the player respawned: whatever the NPCs were saying (or about to) belongs to the scene they left */
    onRespawn() { speech.stopAll(l => l.npc); },
    /** open the box: "Say something to <name>"; submit(text) gets what the player typed (or said: o.voice) */
    openTalk(name, submit, o = {}) {
      if (link.typing) return false;
      if (session && aiConsent.on && !aiConsent.seen) { aiConsent.ask(o.voice ? null : () => link.openTalk(name, submit, o)); return false; }   // (the first time: the one-time AI notice, then Continue opens the box)
      if (!o.voice && !gate.canTalk()) return false;   // (just said something, or told to wait: "Give them a sec...")
      onSay = submit;
      showAiLine();
      whoEl.textContent = o.voice ? `Talking to ${name} — keep holding ${TOUCH ? 'the mic' : 'U'}, let go to say it`
        : TOUCH ? `Say something to ${name}` : `Say something to ${name} — Enter to say it, Esc to cancel`;
      link.typing = true; box.style.display = 'block';
      // (voice: no focus, or the V key-up would never reach the game; a phone: src/touch.js focuses it inside the tap,
      //  which is the only way iOS opens the keyboard)
      if (!o.voice) setTimeout(() => input.focus(), 0);
      return true;
    },
    closeTalk() { box.style.display = 'none'; box.style.top = ''; box.style.bottom = '18%'; link.typing = false; input.blur(); },
    /** the microphone: the browser's speech recognition (Chrome / Edge; the audio goes to the browser's speech
     *  service). mode 'ptt' (hold U): what you say is sent when you let go; 'open' (L): each sentence is sent as you
     *  finish it, until you turn it off. onText(text) gets each one; onHeard(text) the words so far, as you speak. */
    mic: {
      get mode() { return mic.mode; },
      get supported() { return !!SR; },
      start(mode, { onText, onHeard } = {}) {
        if (mode === 'open' && !CONFIG.openMic) return false;    // (online: no open mic; hold U instead)
        if (!SR) { toast?.('Talking out loud needs Chrome or Edge (press T to type instead)', 3.5); return false; }
        if (!gate.canTalk()) return false;
        if (!aiConsent.on) { toast?.('Talking out loud is off while AI characters are off (press T to type)', 3); return false; }   // (no voice to the browser maker)
        if (session && !aiConsent.seen) { aiConsent.ask(); return false; }   // (the first time: the one-time AI notice, then hold again)
        if (aiConsent.micNoticeDue()) { aiConsent.notice(MIC_WORDS); return false; }   // (first time: where the voice goes, then hold again)
        if (mic.mode) mic.stopNow();
        const send = onText && (t => { t = guardTalk(gate.trim(t)); if (t && gate.canTalk()) onText(t); });   // (200 characters at most; checked: src/talksafety.js)
        Object.assign(mic, { mode, onText: send, onHeard, said: '', live: '', want: true });
        mic.begin();
        if (!warned) { warned = true; toast?.(mode === 'open' ? 'Open mic: just talk to whoever is in front of you' : 'Listening… let go of V to say it', 2.5); }
        return true;
      },
      stop() {                                               // (push-to-talk let go: what was heard goes out once it's in)
        if (!mic.mode) return false;
        mic.want = false;
        const rec = mic.rec;
        try { rec?.stop(); } catch { /* not running */ }
        if (mic.mode === 'ptt') setTimeout(() => { if (mic.rec === rec) mic.flush(); }, 1500);   // (if it never says it ended)
        else mic.stopNow();
        return true;
      },
    },
  };
  // the recogniser (one at a time; Chrome stops a continuous one after a pause or a minute: the open mic starts it again)
  const mic = {
    mode: null, rec: null, want: false, said: '', live: '', onText: null, onHeard: null,
    begin() {
      const rec = mic.rec = new SR();
      rec.lang = 'en-AU'; rec.interimResults = true; rec.continuous = true;
      rec.onresult = ev => {
        let live = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i], t = r[0].transcript.trim();
          if (!t) continue;
          if (!r.isFinal) { live += (live ? ' ' : '') + t; continue; }
          if (mic.mode === 'open') { mic.onHeard?.(''); mic.onText?.(t); }         // a sentence: to whoever you're facing, now
          else mic.said += (mic.said ? ' ' : '') + t;
        }
        mic.live = live;
        mic.onHeard?.([mic.mode === 'ptt' ? mic.said : '', live].filter(Boolean).join(' '));
      };
      rec.onerror = e => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { toast?.('The microphone is blocked: allow it for this page (the icon in the address bar)', 4.5); mic.want = false; }
        else if (e.error === 'network') toast?.('Speech recognition needs an internet connection', 3.5);
        else if (e.error === 'audio-capture') { toast?.('No microphone found', 3.5); mic.want = false; }
      };
      rec.onend = () => {
        if (mic.rec !== rec) return;
        if (mic.mode === 'open' && mic.want) { setTimeout(() => { if (mic.rec === rec && mic.want) mic.begin(); }, 250); return; }
        mic.flush();
      };
      try { rec.start(); } catch { /* already started */ }
    },
    flush() {                                                // push-to-talk over: send what was said
      const text = [mic.said, mic.mode === 'ptt' ? mic.live : ''].filter(Boolean).join(' ').trim();
      const send = mic.onText, ptt = mic.mode === 'ptt';
      mic.onHeard?.('');
      mic.stopNow();
      if (ptt && text) send?.(text);
    },
    stopNow() {
      const rec = mic.rec;
      Object.assign(mic, { mode: null, rec: null, want: false, said: '', live: '' });
      if (rec) { rec.onend = rec.onresult = rec.onerror = null; try { rec.abort(); } catch { /* done */ } }
    },
  };
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { link.closeTalk(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault?.();                                  // (the form's own submit is for Send / a phone keyboard's Go)
    say();
  });
  box.querySelector('form')?.addEventListener?.('submit', e => { e.preventDefault(); say(); });
  box.querySelector('.talk-close')?.addEventListener?.('click', () => { input.value = ''; link.closeTalk(); });
  function say() {
    const typed = gate.trim(input.value);
    if (typed && onSay && !gate.canTalk()) return;         // (too soon: the box and your words stay, try again in a sec)
    input.value = ''; link.closeTalk();
    if (!typed || !onSay) return;
    const text = guardTalk(typed);                         // (personal info out; self-harm / sexual: stopped here)
    if (!text) return;
    subtitle(`You: "${text}"`, 2.2, false, null, { key: 'player', prio: PRIO.convo });
    try { link.onPlayerSaid?.(text); } catch { /* the online mode's own trouble */ }   // (online: the players near you see what you said to them)
    onSay(text);
  }
  input.addEventListener('keyup', e => e.stopPropagation());
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let warned = false;
  health().then(() => { if (!S.online) setTimeout(health, 4000); });   // the first check can time out while the city builds
  return link;
}
