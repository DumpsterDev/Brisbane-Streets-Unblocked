// The online AI service's session and manners (public build only; docs/AI_ONLINE_PLAN.md 5.7). Used by src/agentlink.js.
//   createAISession  Cloudflare Turnstile (invisible) -> POST {aiService}/session {turnstile_token, previous_token} ->
//                    {token, player_id, expires_in, voice_pools, tts_mode} (the contract: ai/api/online.py). The bearer
//                    token is used from memory and refreshed before it expires; the last one is also kept in
//                    localStorage (brisvegasAiPrev) only to be sent as previous_token, so the same player_id (NPC
//                    memories, daily quotas) comes back next visit. A 401 gets one new session and one retry. No token (Turnstile blocked, the service down): requests
//                    are not made and the game uses its stock lines.
//   createAIGate     what the service said back: 429 slow_down (a toast, the talk box shut for retry_after), daily_limit
//                    (one toast, stock lines), 503 ai_resting (stock lines, silently, for a while; 503 ai_unavailable is
//                    one failed call); plus the client-side comfort: the
//                    cooldown between messages and the 200-character cap. The server enforces all of it anyway.
// Plain functions with fetch / clock / timers passed in, so tools/test_aisession.mjs runs them in Node with a mock fetch.

export const TURNSTILE_JS = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
export const MAX_TALK = 200;                                   // characters per message (talk box maxlength, mic transcript)
export const SLOW_TOAST = 'Give them a sec...';
export const DAILY_TOAST = "You've chatted heaps today — the locals are tired. Back tomorrow!";

/** a function that gets a fresh Turnstile token: loads api.js once, renders one invisible widget (reset for the next) */
export function turnstileSource(siteKey, { doc = globalThis.document, win = globalThis.window, timeoutMs = 30000, now = () => Date.now() } = {}) {
  let loading = null, widget = null, pending = null, el = null, late = null;   // late: a token that came after its wait timed out
  const load = () => {
    if (win?.turnstile) return Promise.resolve(win.turnstile);
    return (loading ||= new Promise((ok, no) => {
      const s = doc.createElement('script');
      s.src = TURNSTILE_JS; s.async = true; s.defer = true;
      s.onload = () => { if (win.turnstile) ok(win.turnstile); else { loading = null; no(new Error('turnstile: no api')); } };   // (loading cleared: try again later)
      s.onerror = () => { loading = null; no(new Error('turnstile: script did not load')); };
      doc.head.appendChild(s);
    }));
  };
  const gotToken = tok => { if (pending) pending.done(null, tok); else late = { tok, at: now() }; };   // (after a timeout: kept for next time)
  return async function getToken() {
    if (late && now() - late.at < 280000) { const tok = late.tok; late = null; return tok; }   // (Turnstile tokens live 300 s)
    late = null;
    const ts = await load();
    return new Promise((ok, no) => {
      const t = setTimeout(() => { if (el) el.style.display = 'none'; done(new Error('turnstile: timed out')); }, timeoutMs);   // (a stuck challenge: out of sight)
      const me = pending = { ok, no };
      function done(err, tok) { clearTimeout(t); if (pending === me) pending = null; if (err) no(err); else ok(tok); }
      me.done = done;
      try {
        if (widget == null) {
          el = doc.createElement('div');
          el.id = 'cf-turnstile';
          el.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:60';   // (invisible; a challenge would show here)
          doc.body.appendChild(el);
          widget = ts.render(el, {
            sitekey: siteKey, action: 'session', appearance: 'interaction-only', retry: 'never', 'refresh-expired': 'never',
            callback: gotToken,
            'error-callback': code => { pending?.done(new Error('turnstile: error ' + code)); return true; },   // (true: handled, no console error)
            'timeout-callback': () => pending?.done(new Error('turnstile: challenge timed out')),
          });
        } else { if (el) el.style.display = ''; ts.reset(widget); }
      } catch (err) { done(err); }
    });
  };
}

/** the session: token() -> the bearer token or null; request(url, init) -> Response | null (null: no session) */
export function createAISession({ api, getTurnstileToken, fetchFn = (...a) => fetch(...a), now = () => Date.now(),
                                  setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id), log = null,
                                  store = null } = {}) {   // store: { get(), set(token) } for previous_token (localStorage)
  const stored = () => { try { return store?.get() || null; } catch { return null; } };
  const S = { refused: 0, token: null, last: stored(), playerId: null, info: null, expiresAt: 0, pending: null, failUntil: 0, fails: 0, timer: null, sessions: 0, lastError: '' };
  const valid = () => !!S.token && now() < S.expiresAt - 5000;
  async function open() {
    const ts = await getTurnstileToken();
    if (!ts) throw new Error('turnstile: no token');
    const res = await fetchFn(api + '/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turnstile_token: ts, ...(S.last ? { previous_token: S.last } : {}) }), ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(10000) } : {}) });
    if (!res.ok) {
      const e = await res.json().catch(() => null), ra = +e?.retry_after || +res.headers?.get?.('Retry-After') || 0;
      const err = new Error(`session: HTTP ${res.status}${e?.error ? ' ' + e.error : ''}`); err.retryAfter = ra; throw err;
    }
    const j = await res.json();
    if (!j?.token) throw new Error('session: no token');
    const life = Math.max(30, +j.expires_in || 600) * 1000;
    const { token: _t, player_id: _p, expires_in: _e, ...info } = j;   // (voice_pools, tts_mode: what /health used to say)
    Object.assign(S, { token: j.token, last: j.token, playerId: j.player_id || S.playerId, info, expiresAt: now() + life, fails: 0, failUntil: 0, lastError: '' });
    S.sessions++;
    try { store?.set(j.token); } catch { /* storage blocked: memory only */ }
    if (S.timer != null) clearTimer(S.timer);       // a quiet refresh before it runs out (20% early, at most 2 min)
    S.timer = setTimer(() => { S.timer = null; token({ fresh: true }); }, Math.max(5000, life - Math.min(120000, life * 0.2)));
    S.timer?.unref?.();
  }
  function fail(err) {
    S.fails++;
    S.failUntil = now() + Math.max((+err?.retryAfter || 0) * 1000, Math.min(300000, 15000 * 2 ** (S.fails - 1)));   // 15 s, 30 s ... 5 min (or retry_after)
    S.lastError = String(err?.message || err);
    log?.(`AI session: ${S.lastError} (offline: stock lines)`);
  }
  /** the bearer token (a new session if there's none or it's about to expire); null: none to be had right now */
  function token({ fresh = false } = {}) {
    if (!fresh && valid()) return Promise.resolve(S.token);
    if (S.pending) return S.pending;
    if (now() < S.failUntil) return Promise.resolve(valid() ? S.token : null);
    S.pending = open().then(() => S.token, err => {
      fail(err);
      if (!valid()) S.token = null;                  // (a failed early refresh keeps the token it still has)
      return valid() ? S.token : null;
    }).finally(() => { S.pending = null; });
    return S.pending;
  }
  /** fetch with Authorization: Bearer; a 401 = the token is no good: one new session, one retry. A brand-new token
   *  refused as well: the session fails (the usual back-off), not a Turnstile solve per request. */
  async function request(url, init = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tok = await token();
      if (!tok) return null;
      const res = await fetchFn(url, { ...init, headers: { ...(init.headers || {}), Authorization: 'Bearer ' + tok } });
      if (res.status !== 401) { if (attempt) S.refused = 0; return res; }
      if (S.token === tok) { S.token = null; S.expiresAt = 0; }
      if (attempt || S.refused) {                    // (the fresh one refused too)
        S.refused = 0;
        if (S.timer != null) { clearTimer(S.timer); S.timer = null; }
        fail(new Error('session: a new token was refused (401)'));
        return res;
      }
      S.refused = 1;
      S.failUntil = 0;
    }
    return null;
  }
  return {
    token, request,
    get playerId() { return S.playerId; },
    /** the rest of the session answer (voice_pools, tts_mode) */
    get info() { return S.info; },
    get state() { return { ...S, last: undefined, pending: !!S.pending, timer: S.timer != null, valid: valid() }; },
    stop() { if (S.timer != null) clearTimer(S.timer); S.timer = null; },
  };
}

/** the service's answers and the talk cooldown. toast(text, secs) shows the in-game toast. */
export function createAIGate({ now = () => Date.now(), toast = null, cooldown = 0 } = {}) {
  const G = { slow: new Map(), daily: new Map(), restUntil: 0, lastTalk: -Infinity, toldDaily: false, counts: {} };
  const ms = s => Math.max(0, +s || 0) * 1000;
  const retryAfter = (body, headers) => {
    const h = headers?.get?.('Retry-After');
    return +body?.retry_after > 0 ? +body.retry_after : +h > 0 ? +h : 0;
  };
  const gate = {
    /** a reason not to send this request now ('' = send it). Callers then use their stock lines. */
    skip(path) {
      const t = now();
      if (t < G.restUntil) return 'ai_resting';
      if (t < (G.daily.get(path) || 0)) return 'daily_limit';
      if (t < (G.slow.get(path) || 0)) return 'slow_down';
      return '';
    },
    /** what the service answered (status, its JSON body or null, the response headers) -> the error kind or '' */
    seen(path, status, body = null, headers = null) {
      const err = body && typeof body === 'object' ? body.error : null, t = now();
      let kind = '';
      if (status === 429 && err === 'daily_limit') {
        kind = 'daily_limit';
        G.daily.set(path, t + (ms(retryAfter(body, headers)) || 6 * 3600 * 1000));
        if (!G.toldDaily && path === '/conversation') { G.toldDaily = true; toast?.(DAILY_TOAST, 5); }   // (others: silently)
      } else if (status === 429 || err === 'slow_down') {
        kind = 'slow_down';
        G.slow.set(path, t + (ms(retryAfter(body, headers)) || 4000));
        if (path === '/conversation') toast?.(SLOW_TOAST, 2.2);
      } else if (err === 'daily_limit') {
        kind = 'daily_limit';
        G.daily.set(path, t + (ms(retryAfter(body, headers)) || 6 * 3600 * 1000));
        if (!G.toldDaily && path === '/conversation') { G.toldDaily = true; toast?.(DAILY_TOAST, 5); }
      } else if (err === 'ai_resting' || err === 'ai_off') {
        kind = 'ai_resting';                         // the server's spend breaker: silently stock lines for a while
        G.restUntil = t + (ms(retryAfter(body, headers)) || 5 * 60000);
      } else if (status === 503) kind = 'ai_unavailable';   // (this one call failed: its stock line, nothing else)
      if (kind) G.counts[kind] = (G.counts[kind] || 0) + 1;
      return kind;
    },
    /** seconds before the player may say something again (the server's slow_down, the client's cooldown) */
    talkWait() {
      const t = now(), until = Math.max(G.slow.get('/conversation') || 0, G.lastTalk + cooldown * 1000);
      return Math.max(0, (until - t) / 1000);
    },
    /** may the player talk now? If not: the "give them a sec" toast */
    canTalk({ quiet = false } = {}) {
      if (gate.talkWait() <= 0) return true;
      if (!quiet) toast?.(SLOW_TOAST, 1.8);
      return false;
    },
    noteTalk() { G.lastTalk = now(); },
    trim: text => String(text ?? '').trim().slice(0, MAX_TALK),
    get state() { return { ...G, slow: Object.fromEntries(G.slow), daily: Object.fromEntries(G.daily) }; },
  };
  return gate;
}
