// One speech scheduler for everyone who talks: NPCs through src/agentlink.js sayLine(), game and mission lines through
// main.js subtitle(). It keeps the game from talking over itself in the ways a player notices.
//   PRIORITY   an active conversation > an urgent warning nearby > mission speech > background chatter. It orders the
//              browser voice's queue, decides which subtitles stay when there are too many, and chatter waits for a
//              gap (busy()).
//   SPEAKERS   every line has a speaker key. A speaker's new line replaces their own previous one (its voice stops, its
//              subtitle goes); nobody else is cut off. begin() hands out a line; line.live() is checked again right
//              before the line is heard (valid(): still standing, still the same person, still in earshot, still the
//              current interaction), and a lower-priority line never cuts off the same speaker's more important one.
//   SUBTITLES  up to 3 at once, stacked, each with its speaker's name. NPC lines appear when their voice starts and stay
//              while it plays (agentlink.js: onStart / onEnd from src/voices.js).
//   BROWSER VOICE  speechSynthesis has one voice for the whole page and cancel() silences everyone, so it is only used
//              on the same speaker's own line: other lines queue by priority, and a line that has waited too long (or
//              stopped being live) is dropped instead of being said late.
//   GAME CLOCK after(secs, fn) / sleep(secs) run on the simulation clock (tick(dt), called from main.js every
//              simulation step), so a paused game pauses delayed reactions, chatter and the voice queue too.
export const PRIO = Object.freeze({ chatter: 0, mission: 1, urgent: 2, convo: 3 });
const TTS_WAIT = [4, 8, 6, 12];              // s a line may wait for the browser voice, by priority
const estSecs = text => 0.8 + String(text || '').length * 0.07;

export function createSpeech({ maxSubs = 3, synth = null } = {}) {
  let clock = 0, seq = 0, version = 0, cur = null;
  const subs = [];                           // [{ id, key, name, text, prio, t0, until }] on screen, oldest first
  const lines = new Map();                   // speaker key -> their current line
  const timers = [];                         // [{ id, t, fn }] on the game clock
  const queue = [];                          // browser voice lines waiting for their turn
  const getSynth = () => synth || (typeof speechSynthesis !== 'undefined' ? speechSynthesis : null);   // eslint-disable-line no-undef

  // ---------------------------------------------------------------- subtitles
  const DEAD_SUB = Object.freeze({ id: 0, key: null, alive: false, hold() {}, end() {} });
  function subHandle(s) {
    return {
      id: s.id, key: s.key,
      get alive() { return subs.includes(s); },
      /** keep it on screen for `secs` from now (the voice turned out longer, or shorter, than the guess) */
      hold(secs) { if (subs.includes(s)) s.until = clock + Math.max(0.1, secs); },
      /** take it off (after `secs`: a moment to finish reading) */
      end(secs = 0) {
        if (!subs.includes(s)) return;
        if (secs > 0) { s.until = Math.min(s.until, clock + secs); return; }
        subs.splice(subs.indexOf(s), 1); version++;
      },
    };
  }
  /** show a subtitle: { key (speaker; their previous one goes), name, text, secs, prio, anchor } -> handle (hold, end,
   *  alive). anchor: () => {x, y, z} above the speaker's head: main.js draws the line there, over them, while they're on
   *  screen (the bottom of the screen otherwise) */
  function show({ key = 'narration', name = '', text = '', secs = 3.2, prio = PRIO.mission, anchor = null } = {}) {
    for (let i = subs.length - 1; i >= 0; i--) if (subs[i].key === key) { subs.splice(i, 1); version++; }
    if (subs.length >= maxSubs) {             // full: the least important (then the oldest) makes room, if it's not above us
      let v = 0;
      for (let i = 1; i < subs.length; i++) if (subs[i].prio < subs[v].prio || (subs[i].prio === subs[v].prio && subs[i].t0 < subs[v].t0)) v = i;
      if (subs[v].prio > prio) return DEAD_SUB;
      subs.splice(v, 1);
    }
    const s = { id: ++seq, key, name, text, prio, t0: clock, until: clock + Math.max(0.1, secs), anchor };
    subs.push(s); version++;
    return subHandle(s);
  }
  function endSub(key) { for (let i = subs.length - 1; i >= 0; i--) if (subs[i].key === key) { subs.splice(i, 1); version++; } }

  // ---------------------------------------------------------------- lines (one current line per speaker)
  /** a speaker starts a line: { key, prio, valid: () => bool, npc } -> line, or null when the same speaker is in the
   *  middle of something more important. line: live(), started, done (Promise<bool>), onStop(fn), finish(ok), stop() */
  // the quiet start (main.js at Play: quietFor(6)): one voice at a time while the game opens - the welcome line - so
  // ambient characters' chatter and barks don't pile on it; a conversation you start (PRIO.convo) is never held
  let quietTill = 0;
  function quietFor(secs) { quietTill = Math.max(quietTill, clock + Math.max(0, secs)); }
  function begin({ key, prio = PRIO.urgent, valid = null, npc = false } = {}) {
    if (npc && prio < PRIO.convo && clock < quietTill) return null;
    const old = lines.get(key);
    if (old && old.prio > prio && old.live()) return null;
    if (old) old.stop();
    let stopped = false, finished = false, doneR;
    const stops = [];
    const line = {
      id: ++seq, key, prio, npc, t0: clock, started: false, sub: null,
      done: new Promise(r => { doneR = r; }),
      get stopped() { return stopped; },
      live() { return !stopped && !finished && lines.get(key) === line && (!valid || !!valid()); },
      onStop(fn) { if (stopped) { try { fn(); } catch { /* */ } } else stops.push(fn); },
      /** it has been said (ok) or given up on: let the speaker go */
      finish(ok = true) { if (finished) return; finished = true; if (lines.get(key) === line) lines.delete(key); doneR(!!ok && !stopped); },
      /** cut it off: its voice, its place in the browser voice queue, its subtitle */
      stop() {
        if (stopped || finished) return;
        stopped = true;
        for (const fn of stops.splice(0)) { try { fn(); } catch (err) { console.warn('speech stop', err); } }
        dropTTS(key, line);
        if (line.sub) line.sub.end();
        line.finish(false);
      },
    };
    lines.set(key, line);
    return line;
  }
  const stop = key => { const l = lines.get(key); if (l) l.stop(); };
  /** stop every current line that matches (e.g. l => l.npc on a respawn) */
  function stopAll(match = null) { for (const l of [...lines.values()]) if (!match || match(l)) l.stop(); }
  /** is anyone at or above this priority talking (or about to), or on screen? (chatter waits while this is true) */
  function busy(minPrio) {
    for (const l of lines.values()) if (l.prio >= minPrio) return true;
    for (const s of subs) if (s.prio >= minPrio) return true;
    return false;
  }

  // ---------------------------------------------------------------- the browser voice (one for the whole page)
  function endItem(it, ok) { if (it.ended) return; it.ended = true; try { it.onEnd?.(ok); } catch (err) { console.warn('speech end', err); } }
  /** queue a line for speechSynthesis: { key, prio, text, make: () => SpeechSynthesisUtterance, live, onSpeak, onStart,
   *  onEnd(ok), wait } -> false if there is no browser voice. The same speaker's line is replaced; others wait. */
  function say(item) {
    const syn = getSynth();
    if (!syn) { endItem(item, false); return false; }
    if (cur && cur.key === item.key) cutCurrent(syn);
    dropTTS(item.key);
    item.prio ??= PRIO.urgent;
    item.t = clock; item.seq = ++seq;
    item.expires = clock + (item.wait ?? TTS_WAIT[item.prio] ?? 6);
    queue.push(item);
    return true;                              // (it's spoken from tick(): never while the game is paused)
  }
  function dropTTS(key, line = null) {
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].key === key && (!line || queue[i].line === line || !queue[i].line)) endItem(queue.splice(i, 1)[0], false);
    if (cur && cur.key === key && (!line || cur.line === line || !cur.line)) cutCurrent(getSynth());
  }
  function cutCurrent(syn) {
    const it = cur;
    if (!it) return;
    it.dead = true;
    if (it.started) { cur = null; try { syn?.cancel(); } catch { /* */ } endItem(it, false); }
    // not started yet: someone else's line (src/audio.js) is still speaking ahead of it; it cuts itself the moment it starts
  }
  function pump() {
    const syn = getSynth();
    if (!syn) return;
    if (cur) {
      if (clock < cur.deadline) return;
      if (!cur.started) { try { syn.cancel(); } catch { /* */ } }   // stuck behind something that never ended
      endItem(cur, false); cur = null;                               // (its end event never came: a browser quirk)
    }
    while (queue.length) {
      let b = 0;
      for (let i = 1; i < queue.length; i++) if (queue[i].prio > queue[b].prio || (queue[i].prio === queue[b].prio && queue[i].seq < queue[b].seq)) b = i;
      const it = queue.splice(b, 1)[0];
      if (clock > it.expires || (it.live && !it.live())) { endItem(it, false); continue; }
      let u = null;
      try { u = it.make(); } catch { u = null; }
      if (!u) { endItem(it, false); continue; }
      u.onstart = () => {
        if (it.dead) { try { syn.cancel(); } catch { /* */ } return; }
        it.started = true;
        try { it.onStart?.(); } catch (err) { console.warn('speech start', err); }
      };
      u.onend = u.onerror = () => { if (cur === it) cur = null; endItem(it, !it.dead); };
      it.started = false; cur = it;
      it.deadline = clock + estSecs(it.text) / Math.max(0.5, u.rate || 1) + 6;
      try { syn.speak(u); } catch { cur = null; endItem(it, false); continue; }
      try { it.onSpeak?.(); } catch { /* */ }
      break;
    }
  }

  // ---------------------------------------------------------------- the game clock
  /** run fn after `secs` of game time (not while paused) -> cancel() */
  function after(secs, fn) {
    const t = { id: ++seq, t: clock + Math.max(0, secs || 0), fn };
    timers.push(t);
    return () => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
  }
  const sleep = secs => new Promise(r => after(secs, r));
  /** advance the game clock (main.js, every simulation step): subtitles expire, timers fire, the voice queue moves */
  function tick(dt) {
    clock += dt;
    for (let i = subs.length - 1; i >= 0; i--) if (subs[i].until <= clock) { subs.splice(i, 1); version++; }
    if (timers.length) {
      const due = [];
      for (let i = timers.length - 1; i >= 0; i--) if (timers[i].t <= clock + 1e-9) due.push(timers.splice(i, 1)[0]);
      due.sort((a, b) => a.t - b.t || a.id - b.id);
      for (const t of due) { try { t.fn(); } catch (err) { console.warn('speech timer', err); } }
    }
    pump();
  }

  return {
    PRIO, show, endSub, begin, stop, stopAll, busy, say, after, sleep, tick, quietFor,
    get quiet() { return clock < quietTill; },
    get clock() { return clock; },
    /** bumps whenever the subtitle stack changes (main.js redraws it then) */
    get version() { return version; },
    /** on screen, oldest first: [{ key, name, text, prio }] */
    get subs() { return subs; },
    get lines() { return lines; },
    stats: () => ({ subs: subs.length, lines: lines.size, queued: queue.length, speaking: cur ? cur.key : null, timers: timers.length }),
  };
}

/** the game's scheduler (main.js ticks it) */
export const Speech = createSpeech();

/**
 * One speaker's own routine lines, one at a time (main.js: a crackhead begging, muttering, taunting): a line of theirs
 * still being said is never cut off by their next one. While it lasts (and a beat after it) the next waits - the
 * latest held back is handed out by tick() once they're free; the caller says it then, if it still fits.
 *   const gate = createLineGate();  gate.free() ? (say it, gate.said(line | null, secs)) : gate.hold(item)
 *   every frame: const item = gate.tick(dt); if (item) say it
 * said(line): the line from link.sayLine (line.live() while it's being said); said(null, secs): a line with no handle
 * (no agent service: a subtitle and speech synthesis) that lasts about secs.
 */
export function createLineGate({ beat = 0.6 } = {}) {
  let line = null, quiet = 0, queued = null;
  return {
    said(l, secs = 0) { line = l || null; quiet = l ? beat : Math.max(0, secs) + beat; },
    free() { return !(line && line.live?.()) && !(quiet > 0); },
    hold(item) { queued = item; },
    clear() { queued = null; },
    tick(dt) {
      if (line && line.live?.()) quiet = beat; else { line = null; quiet -= dt; }
      if (queued && this.free()) { const q = queued; queued = null; return q; }
      return null;
    },
    get queued() { return queued; },
  };
}
