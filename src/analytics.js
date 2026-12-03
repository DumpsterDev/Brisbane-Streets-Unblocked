// Anonymous play stats: the launch funnel measured by ourselves (Cloudflare Web Analytics has no UTM or custom events;
// docs/DISTRIBUTION_RESEARCH_2026-10-09.txt section 8). The events go to our own AI server (POST {aiService}/events,
// ai/api/events.py), batched, by navigator.sendBeacon (text/plain: no CORS preflight) or fetch keepalive.
//   On:  the public build only (CONFIG.public), or ?analytics=1 on the dev server (?analytics=0: off anywhere).
//   Off: Do Not Track or Global Privacy Control set, or the player's opt-out (optOut(true): the Privacy panel's
//        "Help improve the game: anonymous play stats" box) - then nothing is sent and no id is kept.
// What is sent: a random anonymous id (localStorage bs.anon, no name, no account), a per-tab session id, ms since the
// page loaded, the device class (lite / touch / desktop), the viewport size, the build id (<meta name="build">), where
// the visit came from (utm_source / utm_medium / utm_campaign and the referring site's host name only, captured on
// landing and kept for the tab's session), whether it is TikTok's / Instagram's / Facebook's in-app browser (the label
// only, never the user agent), and these events:
//   visit · load_error (stage, short error label) · game_ready (load seconds) · play · first_input · active_1m ·
//   active_5m (ACTIVE play: a second counts while the tab is visible and there was input in the last 20 s) ·
//   mission_done (id) · share (method) · return_day (a visit on a later calendar day, days since the first) ·
//   menu_link (link name and title / pause placement only; not a payment confirmation) · session_end (active seconds; on pagehide / the tab hidden)
//   and, from the online mode (src/multiplayer/ops.js): mp_join · mp_leave (why) · mp_kick (the server's reason) · mp_reconnect
//   (why, gap) · mp_check_fail (the human check failing: the browser family, never the user agent)
// Nothing the player types or says, no position, no IP (the server keeps none). AI requests carry the anon id
// (aiHeaders(): X-Anon-Id) so the server can add up its own AI + voice bills per player.
//   import { analytics } from './analytics.js';   analytics.optOut(true|false), analytics.optedOut(), analytics.share('copy')
import { CONFIG } from './config.js';
import * as DEVICE from './device.js';   // (TOUCH, LITE, LAST_LOAD_DIED)

const ACTIVE_WINDOW = 20000, TICK = 1000, FLUSH_MS = 15000, MAX_QUEUE = 40;
const K_ANON = 'bs.anon', K_OFF = 'bs.analytics.off', K_SESS = 'bs.anon.session';

/** -> 'tiktok' | 'instagram' | 'facebook' | '' from a user agent */
export function inAppBrowser(ua = '') {
  if (/TikTok|musical_ly|Bytedance|trill_/i.test(ua)) return 'tiktok';
  if (/Instagram/i.test(ua)) return 'instagram';
  if (/FBAN|FBAV|FB_IAB|FBIOS|FB4A|\[FB/i.test(ua)) return 'facebook';
  return '';
}
/** Do Not Track / Global Privacy Control */
export function privacySignal(nav = {}, win = {}) {
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1' || nav.doNotTrack === 'yes' || win.doNotTrack === '1' || nav.msDoNotTrack === '1';
}
const tok = (v, n = 40) => String(v || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, n).toLowerCase();
const label = (v, n = 60) => String(v || '').replace(/https?:\/\/\S+/g, '').replace(/[^A-Za-z0-9 :()._,/-]/g, '').trim().slice(0, n);
/** where this landing came from: utm_* from the URL, the referrer's host when it is another site */
export function sourceOf(search = '', referrer = '', host = '') {
  const q = new URLSearchParams(search), src = {};
  const s = tok(q.get('utm_source')), m = tok(q.get('utm_medium')), c = tok(q.get('utm_campaign'));
  if (s) src.s = s; if (m) src.m = m; if (c) src.c = c;
  try { const h = referrer ? new URL(referrer).hostname.toLowerCase() : ''; if (h && h !== String(host).toLowerCase()) src.r = h.slice(0, 80); } catch { /* not a URL */ }
  return src;
}
// Keep the actual boot exception instead of the generic text painted on Play.
// Replaying state also catches a failure before this module finished loading.
export function watchBootFailures(boot, target, report) {
  let last = '';
  const capture = failure => {
    if (!failure) return;
    const stage = label(failure.stage), error = label(failure.error || failure.kind || 'boot failed');
    const key = stage + '\n' + error;
    if (key === last) return;
    last = key; report(stage, error);
  };
  target.addEventListener('bs:boot-failed', e => capture(e.detail));
  capture(boot?.failed);
}
export function scriptErrorStage(filename, line, origin, fallback = 'loading') {
  try {
    const url = new URL(filename, origin);
    // Only our code paths; never extension URLs, queries, fragments or user input.
    if (url.origin === origin && /^\/(src|vendor)\/[A-Za-z0-9_./-]+\.js$/.test(url.pathname))
      return label(url.pathname + ':' + (Number.isSafeInteger(line) && line > 0 ? line : 0));
  } catch { /* unknown source */ }
  return fallback;
}
const localDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayGap = (a, b) => Math.round((Date.parse(b + 'T12:00:00') - Date.parse(a + 'T12:00:00')) / 86400000);

/**
 * The analytics engine, with everything it touches passed in (src/analytics.js's own instance below; tools/test_analytics.mjs).
 * env: { enabled, endpoint, storage, session (sessionStorage-like), nav, win, doc, now() (ms, wall clock), perf() (ms
 *        since load), random(bytes) -> Uint8Array, send(url, body) -> bool, device, viewport() -> [w, h], build,
 *        search, referrer, host, setInterval, clearInterval }
 */
export function createAnalytics(env) {
  const E = env, S = { on: false, queue: [], aid: '', sid: '', src: {}, isNew: false, played: false, playAt: 0, lastInput: -1e9,
    activeMs: 0, sent1: false, sent5: false, firstInput: false, ready: false, timer: 0, flushAt: 0, errors: 0, missions: 0, linkClicks: 0, lastLink: -Infinity, ended: false, refusals: 0, refusedSys: new Set() };
  const get = (st, k) => { try { return st?.getItem(k) ?? null; } catch { return null; } };
  const set = (st, k, v) => { try { if (v == null) st?.removeItem(k); else st?.setItem(k, v); } catch { /* blocked */ } };
  const hex = n => Array.from(E.random(n), b => b.toString(16).padStart(2, '0')).join('');
  const blocked = () => !E.enabled || !E.endpoint || privacySignal(E.nav, E.win) || get(E.storage, K_OFF) === '1';

  function track(n, props = {}) {
    if (!S.on) return;
    S.queue.push({ n, t: Math.round(E.perf()), ...props });
    if (S.queue.length > MAX_QUEUE * 3) S.queue.splice(0, S.queue.length - MAX_QUEUE * 3);
    if (S.queue.length >= MAX_QUEUE) flush();
  }
  function flush() {
    if (!S.on || !S.queue.length) return false;
    let ok = true;
    while (S.queue.length) {
      const ev = S.queue.splice(0, MAX_QUEUE);
      const [vw, vh] = E.viewport();
      const body = JSON.stringify({ v: 1, aid: S.aid, sid: S.sid, dev: E.device, vw: Math.round(vw), vh: Math.round(vh), build: E.build || '',
        src: S.src, ...(E.iab ? { iab: E.iab } : {}), ev });
      ok = E.send(E.endpoint, body) && ok;
    }
    return ok;
  }
  function start() {
    if (S.on || blocked()) return false;
    const now = E.now(), today = localDay(now);
    let rec = null; try { rec = JSON.parse(get(E.storage, K_ANON) || 'null'); } catch { rec = null; }
    if (!rec || !/^a[0-9a-f]{16}$/.test(rec.id || '')) { rec = { id: 'a' + hex(8), first: today, last: today }; S.isNew = true; }
    S.aid = rec.id;
    let ses = null; try { ses = JSON.parse(get(E.session, K_SESS) || 'null'); } catch { ses = null; }
    const landing = sourceOf(E.search, E.referrer, E.host);
    if (!ses || !/^s[0-9a-f]{12}$/.test(ses.sid || '')) ses = { sid: 's' + hex(6), src: landing };
    else if (Object.keys(landing).some(k => k !== 'r')) ses.src = landing;          // (a new campaign link in the same tab)
    S.sid = ses.sid; S.src = ses.src || {};
    set(E.session, K_SESS, JSON.stringify(ses));
    S.on = true;
    track('visit', { new: S.isNew });
    if (!S.isNew && rec.first && rec.first !== today && rec.last !== today) track('return_day', { gap: dayGap(rec.first, today), since_last: dayGap(rec.last, today) });
    if (E.diedLastTime) track('load_error', { stage: label(E.diedLastTime), err: 'tab died last visit' });
    rec.last = today;
    set(E.storage, K_ANON, JSON.stringify(rec));
    lastTick = E.perf();
    S.timer = E.setInterval(tick, TICK);
    S.flushAt = E.perf() + 4000;                     // (the visit goes out soon: a bounce during loading still counts)
    return true;
  }
  function stop() {
    if (S.timer) E.clearInterval(S.timer);
    S.timer = 0; S.on = false; S.queue.length = 0;
  }
  let lastTick = 0;
  function tick() {
    const t = E.perf(), dt = Math.min(1500, Math.max(0, t - lastTick));   // (a throttled background timer: never a jump)
    lastTick = t;
    if (S.played && !E.doc.hidden && t - S.lastInput <= ACTIVE_WINDOW) {
      S.activeMs += dt;
      if (!S.sent1 && S.activeMs >= 60000) { S.sent1 = true; track('active_1m'); }
      if (!S.sent5 && S.activeMs >= 300000) { S.sent5 = true; track('active_5m'); flush(); }
    }
    if (t >= S.flushAt) { S.flushAt = t + FLUSH_MS; flush(); }
  }
  const api = {
    get enabled() { return S.on; },
    get state() { return { on: S.on, aid: S.aid, sid: S.sid, src: { ...S.src }, activeS: Math.round(S.activeMs / 1000), queued: S.queue.length, played: S.played }; },
    start, track, flush, tick,
    /** any player input (keys, pointer, touch, wheel): keeps the active clock running; the first after Play is first_input */
    input() {
      const t = E.perf(); S.lastInput = t;
      if (S.played && !S.firstInput) { S.firstInput = true; track('first_input', { after_s: Math.round((t - S.playAt) / 100) / 10 }); }
    },
    ready(loadS) { if (S.ready) return; S.ready = true; S.readyAt = E.perf(); track('game_ready', { load_s: Math.round(loadS * 10) / 10 }); flush(); },
    loadError(stage, err) { if (S.ready || S.errors >= 3) return; S.errors++; track('load_error', { stage: label(stage), err: label(err) }); flush(); },
    play() {
      if (S.played) return; S.played = true; S.playAt = E.perf(); S.lastInput = S.playAt;
      track('play', { wait_s: S.ready ? Math.round((S.playAt - S.readyAt) / 1000) : 0 });
      flush();   // (at once, not on the next 15 s tick: an iPhone whose tab died within seconds of Play was never counted as having played - the audit of 2026-11-10, 12f)
    },
    /** the memory budget turned something away (src/budget.js reserve -> null): which system, why, and the numbers. Once
     *  per system a session and eight in all - a refused area asks again every half second, and the first refusal is the
     *  news. (Until 2026-11-10 a refusal was silent: stations, interiors and the train's body just never appeared.) */
    budgetRefused(r) {
      if (!S.on || !r || S.refusals >= 8) return;
      const sys = tok(r.sys, 40); if (!sys || S.refusedSys.has(sys)) return;
      S.refusedSys.add(sys); S.refusals++;
      const n = v => (Number.isFinite(v) ? Math.round(v) : 0);
      track('budget_refused', { sys, kind: tok(r.kind, 12), add: n(r.addMB), sys_mb: n(r.sysMB), allow: n(r.allowMB), total: n(r.totalMB), held: n(r.reservedMB), limit: n(r.limitMB),
        over: label(r.over || ''), after_s: S.played ? Math.round((E.perf() - S.playAt) / 1000) : -1 });
    },
    missionDone(id, first) { if (S.missions >= 20) return; S.missions++; track('mission_done', { mission: tok(id), first: !!first }); },
    share(method) { track('share', { method: tok(method, 20) || 'other' }); flush(); },
    menuLink(link, placement) {
      if (!S.on || !['title', 'pause'].includes(placement) || !['support','creator','discord','feedback','credits','whatsnew'].includes(link) || S.linkClicks >= 40 || E.perf() - S.lastLink < 1000) return;
      S.lastLink = E.perf(); S.linkClicks++;
      track('menu_link', { link, placement }); flush();
    },
    /** the tab hidden or the page going away: what is queued + the active seconds so far, by beacon */
    end(final) {
      if (!S.on) return;
      track('session_end', { active_s: Math.round(S.activeMs / 1000), final: !!final });
      flush();
    },
    /** the Privacy panel's box: true = stop now, forget the id and the queue; false = start again (a new id) */
    optOut(off) {
      if (off) { set(E.storage, K_OFF, '1'); stop(); set(E.storage, K_ANON, null); set(E.session, K_SESS, null); S.aid = S.sid = ''; }
      else { set(E.storage, K_OFF, null); start(); }
      return !!off;
    },
    optedOut: () => get(E.storage, K_OFF) === '1',
    /** the browser's Do Not Track / Global Privacy Control is on: nothing is ever sent, whatever the box says */
    signalOff: () => !!E.nav && privacySignal(E.nav, E.win),
    /** headers for an AI request: the anon id, so the server can add up its AI cost per player (none when off) */
    aiHeaders: () => (S.on && S.aid ? { 'X-Anon-Id': S.aid } : {}),
  };
  return api;
}

// ---------------------------------------------------------------- this page's instance
const browser = typeof window !== 'undefined' && typeof document !== 'undefined';
const wantOn = () => {
  const q = /[?&]analytics=([01])\b/.exec(location.search || '');
  if (/[?&]diag=1\b/.test(location.search || '')) return true;   // (diagnostic mode, src/diag.js: on wherever it's asked for)
  // (staging and per-deploy preview addresses - <anything>.brisbane-streets.pages.dev - don't count as players: only the
  //  live site's sessions go into the funnel; ?analytics=1 still turns it on anywhere for a test)
  const preview = /\.brisbane-streets\.pages\.dev$/i.test(location.hostname || '');
  return q ? q[1] === '1' : !!CONFIG.public && !preview;
};
const endpoint = () => {
  if (!CONFIG.aiService) return '';
  let base = CONFIG.aiService;                        // (dev: localStorage npcApi points it elsewhere, as src/agentlink.js does)
  if (!CONFIG.public) { try { base = localStorage.getItem('npcApi') || base; } catch { /* no storage */ } }
  return base.replace(/\/$/, '') + '/events';
};
function send(url, body) {
  try { if (navigator.sendBeacon && navigator.sendBeacon(url, body)) return true; } catch { /* fall through */ }
  try {
    fetch(url, { method: 'POST', body, keepalive: body.length < 60000, mode: 'no-cors', credentials: 'omit', headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
    return true;
  } catch { return false; }
}

export function watchMenuLinks(doc, report) {
  const capture = e => {
    if (e.type === 'auxclick' ? e.button !== 1 : e.button !== 0) return;
    const anchor = e.target?.closest?.('a');
    if (!anchor || anchor.hidden || !anchor.getAttribute('href')) return;
    const placement = anchor.closest('#title') ? 'title' : anchor.closest('#gfx') ? 'pause' : '';
    const link = anchor.dataset.community || (anchor.id === 'launch-whatsnew' ? 'whatsnew' : anchor.getAttribute('href') === 'credits.html' ? 'credits' : '');
    if (placement && ['support','creator','discord','feedback','credits','whatsnew'].includes(link)) report(link, placement);
  };
  doc.addEventListener('click', capture, { capture: true, passive: true });
  doc.addEventListener('auxclick', capture, { capture: true, passive: true });
}

function pageInstance() {
  if (!browser) return createAnalytics({ enabled: false });
  try {
    return createAnalytics({
      enabled: wantOn(), endpoint: endpoint(), storage: (() => { try { return localStorage; } catch { return null; } })(),
      session: (() => { try { return sessionStorage; } catch { return null; } })(),
      nav: navigator, win: window, doc: document, now: () => Date.now(), perf: () => performance.now(),
      random: n => crypto.getRandomValues(new Uint8Array(n)), send,
      device: DEVICE.LITE ? 'lite' : DEVICE.TOUCH ? 'touch' : 'desktop', viewport: () => [innerWidth, innerHeight],
      build: document.querySelector('meta[name="build"]')?.content || '', iab: inAppBrowser(navigator.userAgent),
      search: location.search, referrer: document.referrer, host: location.hostname, diedLastTime: DEVICE.LAST_LOAD_DIED || '',
      setInterval: (f, ms) => setInterval(f, ms), clearInterval: id => clearInterval(id),
    });
  } catch { return createAnalytics({ enabled: false }); }   // (a page without the usual globals: no stats)
}
export const analytics = pageInstance();

function listen() {
  watchMenuLinks(document, (link, placement) => analytics.menuLink(link, placement));
  watchBootFailures(window.__boot, window, (stage, error) => analytics.loadError(stage, error));
  // (always, cheap: while stats are off nothing is queued or sent, and opting back in mid-visit just works)
  // input keeps the active-play clock going (capture: the game's own handlers may stop propagation)
  const onInput = () => analytics.input();
  for (const t of ['keydown', 'pointerdown', 'touchstart', 'wheel']) addEventListener(t, onInput, { capture: true, passive: true });
  let lastMove = 0;
  const onMove = () => { const t = performance.now(); if (t - lastMove > 1000) { lastMove = t; analytics.input(); } };
  addEventListener('pointermove', onMove, { capture: true, passive: true });
  addEventListener('mousemove', onMove, { capture: true, passive: true });
  // the Play button: main.js writes the loading stages on it, "Play" when ready, "Could not load ..." on failure
  const btn = document.getElementById('startBtn');
  if (btn) {
    let stage = '';
    const look = () => {
      const t = (btn.textContent || '').trim();
      if (/could not load/i.test(t) && !window.__boot?.failed) analytics.loadError(stage || 'loading', t);
      else if (/^play/i.test(t) && !btn.disabled) analytics.ready(performance.now() / 1000);
      else if (t) stage = t;
    };
    new MutationObserver(look).observe(btn, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
    look();
    btn.addEventListener('click', () => { if (!btn.disabled) analytics.play(); });
  }
  // a script error before the game is ready = a load error (the error's type and first words, no URLs)
  addEventListener('error', e => { if (e?.message) analytics.loadError(scriptErrorStage(e.filename, e.lineno, location.origin, btn?.textContent?.trim() || 'loading'), e.message); });
  // (not unhandled promise rejections: the game has harmless ones while loading - an offline AI session, a blocked sound)
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') analytics.end(false); });
  addEventListener('pagehide', () => analytics.end(true));
}
if (browser) {
  try { analytics.start(); listen(); } catch { /* no stats */ }
}
if (browser) window.__analytics = analytics;      // (the Privacy panel and the tests: __analytics.optOut(true))

/** missions (src/main.js): a passed mission -> mission_done */
export function watchMissions(missions) {
  missions?.sys?.on?.((ev, r) => { if (ev === 'end' && r?.ok) analytics.missionDone(r.id, r.first); });
}
