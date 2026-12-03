// The phone black box. A browser tab the OS closes for memory can't report anything, so while playing on a touch
// device the game keeps a small ring of samples in localStorage, per tab ('bs.bb.<tab id>', src/loadcrumb.js), every
// 5 s: seconds into play, where you are in the game world (x / z metres, not GPS), the renderer's live object COUNTERS
// (textures / geometries / shader programs: how many, not bytes), people and cars, the JS heap in MB where the browser
// reports it (Chrome only; not the device's total memory), the RENDERED frame rate and frame-time p50 / p95 / worst in
// ms (counted by the game's own render(): window.__frameStats.mark(), src/main.js - not a separate
// requestAnimationFrame, which runs at the screen's rate whether or not the game draws), the last frame's draw calls
// and triangles, the load crumb. The ring also keeps the build id of the session that recorded it.
//
// Next visit, if that tab's page stopped without a clean exit (src/loadcrumb.js; "interrupted (unconfirmed)": mobile
// browsers don't reliably fire pagehide, so it may have been a reload or a swipe-away, not a crash), the ring becomes a
// REPORT with a random id and goes into a small pending queue ('bs.crashq', at most 3, 14 days). The queue is sent to
// the game's own AI server (POST /crashlog, ai/api/crashlog.py: numbers and short labels only) and a report leaves
// the queue only when the server answers 2xx with its id (the server ignores an id it already has). A failure
// (offline, 5xx, 429) keeps it and tries again later (30 s, 2 min, 8 min ... 6 h; at the next visits too).
// Sent only from the public build, and only while the Privacy panel's "anonymous play stats" box is on and the
// browser doesn't ask sites not to track (Do Not Track / Global Privacy Control); otherwise reports stay on the
// device, where "Report a problem" (src/diagnostics.js) can show and save them.
// Read them on the server: python -m ai.tools.show_crashlogs
import { CONFIG } from './config.js';
import { TOUCH, LITE, LAST_LOAD_DIED } from './device.js';
import { LoadCrumb } from './loadcrumb.js';
import { privacySignal } from './analytics.js';

const RING = 'bs.bb.', LEGACY_RING = 'bs.blackbox', QUEUE = 'bs.crashq', OPT_OFF = 'bs.analytics.off';
export const MAX_SAMPLES = 24, MAX_REPORTS = 3, EVERY_MS = 5000, MAX_AGE_MS = 14 * 86400000, MAX_TRIES = 12;
const BACKOFF0 = 30000, BACKOFF_MAX = 6 * 3600000;

// ------------------------------------------------------------------ rendered frames (main.js render() marks each one)
/** -> a frame counter: mark() once per rendered frame; summary(ms) over the last ms: { frames, fps, p50, p95, worst } */
/** the browser as a crash report sends it: family, major version and platform ("Safari 18 iOS"), never the full
 *  user-agent string (a fingerprint; the data audit 2026-10-29 - the server cuts it the same way: ai/api/crashlog.py coarse_ua) */
export function coarseUA(ua) {
  ua = String(ua || '').slice(0, 400);
  if (!ua) return '';
  const fams = [['Edge', /Edg(?:e|A|iOS)?\/(\d+)/], ['Samsung', /SamsungBrowser\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
    ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari/]];
  const plats = [['iOS', /iPhone|iPad|iPod/], ['Android', /Android/], ['Windows', /Windows/], ['macOS', /Macintosh|Mac OS X/], ['ChromeOS', /CrOS/], ['Linux', /Linux|X11/]];
  let fam = null;
  for (const [n, re] of fams) { const m = ua.match(re); if (m) { fam = [n, m[1]]; break; } }
  const plat = (plats.find(([, re]) => re.test(ua)) || ['other'])[0];
  if (!fam) return plat === 'other' ? 'other' : `other 0 ${plat}`;
  return `${fam[0]} ${fam[1]} ${plat}`;
}

export function createFrameStats(clock = () => performance.now(), size = 1024) {
  const ts = new Float64Array(size);
  let k = 0, n = 0, total = 0;
  return {
    get total() { return total; },
    reset() { k = 0; n = 0; },
    mark(t = clock()) { ts[k] = t; k = (k + 1) % size; if (n < size) n++; total++; },
    summary(windowMs = 5000, now = clock()) {
      const from = now - windowMs, list = [];
      for (let i = 0; i < n; i++) { const t = ts[(k - 1 - i + size) % size]; if (t < from) break; list.push(t); }
      const frames = list.length;
      if (frames < 2) return { frames, fps: frames ? Math.round(frames * 1000 / windowMs) : 0 };
      const gaps = [];
      for (let i = 0; i < frames - 1; i++) { const g = list[i] - list[i + 1]; gaps.push(g); }   // Visibility/pause transitions reset the measurement segment.
      gaps.sort((a, b) => a - b);
      const q = p => gaps.length ? Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] * 10) / 10 : undefined;
      const span = Math.max(1, list[0] - list[frames - 1]);
      return { frames, fps: Math.round((frames - 1) * 1000 / span * 10) / 10, p50: q(0.5), p95: q(0.95), worst: gaps.length ? Math.round(gaps[gaps.length - 1]) : undefined };
    },
  };
}
export const frameStats = createFrameStats();
if (typeof window !== 'undefined') window.__frameStats = frameStats;

// ------------------------------------------------------------------ the box
const rid = () => {
  try { const a = new Uint8Array(12); crypto.getRandomValues(a); return [...a].map(b => b.toString(16).padStart(2, '0')).join(''); }
  catch { return (Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2) + '000000000000000000000000').slice(0, 24); }
};

/** env (tests pass fakes): { storage, fetch, now, config, tab, died, diedTab, consent(), build(), device(), timers } */
const UPLOAD_TIMEOUT_MS = 30000;   // a crash upload's longest wait (then a failed try, backed off)
export function createBlackBox(env = {}) {
  const S = env.storage;
  const now = env.now || (() => Date.now());
  const get = k => { try { return S?.getItem(k) ?? null; } catch { return null; } };
  const set = (k, v) => { try { if (v == null) S?.removeItem(k); else S?.setItem(k, v); return true; } catch { return false; } };
  const json = (k, d) => { try { const v = JSON.parse(get(k) || 'null'); return v ?? d; } catch { return d; } };
  const cfg = () => env.config || {};
  const consent = () => { try { return env.consent ? !!env.consent() : get(OPT_OFF) !== '1'; } catch { return false; } };
  const canSend = () => !!(cfg().public && cfg().aiService) && consent();
  const retained = new Set();
  let busy = false, timer = 0, last = { at: 0, result: '' };

  // ---- the ring (this tab's recording)
  const ringKey = tab => RING + tab;
  const readRing = tab => {
    const r = json(ringKey(tab), null);
    return r && Array.isArray(r.samples) ? r : null;
  };
  const writeRing = (tab, r) => { r.samples = r.samples.slice(-MAX_SAMPLES); set(ringKey(tab), JSON.stringify(r)); };

  // ---- the pending queue
  const readQ = () => { const q = json(QUEUE, []); return Array.isArray(q) ? q.filter(r => r && r.id && r.body && now() - (r.made || 0) < MAX_AGE_MS && (r.tries || 0) < MAX_TRIES) : []; };
  const writeQ = q => set(QUEUE, q.length ? JSON.stringify(q.slice(-MAX_REPORTS)) : null);
  function enqueue(body, source) {
    const q = readQ();
    if (q.some(r => r.id === body.id)) return false;
    q.push({ id: body.id, made: now(), tries: 0, next: 0, body, source });
    writeQ(q);                        // (more than MAX_REPORTS: the oldest goes)
    return readQ().some(r => r.id === body.id);
  }
  const update = (id, fn) => { const q = readQ(); const i = q.findIndex(r => r.id === id); if (i < 0) return; const r = fn(q[i]); if (r) q[i] = r; else q.splice(i, 1); writeQ(q); };

  /** at page load: a page that stopped without a clean exit -> its ring becomes a pending report; then try the queue */
  function takeCrashed() {
    const from = env.diedTab || '';
    const live = new Set([...(env.liveTabs?.() || []), env.tab]);
    const keys = new Set();
    if (env.died) keys.add(from && from !== 'legacy' ? ringKey(from) : LEGACY_RING);
    // An untransferred ring survives quota failures and can be recovered next visit.
    try { for (let i = 0; i < (S?.length || 0); i++) {
      const k = S.key(i);
      if (k?.startsWith(RING) && !live.has(k.slice(RING.length))) keys.add(k);
    } } catch { /* storage unavailable */ }
    let result = null;
    for (const key of keys) {
      let ring = json(key, null);
      if (Array.isArray(ring)) ring = { build: '', samples: ring };
      if (!ring?.samples?.length) continue;
      const explicitlyDied = !!env.died && key === (from && from !== 'legacy' ? ringKey(from) : LEGACY_RING);
      if (!explicitlyDied && ring.started && now() - ring.started * 1000 > MAX_AGE_MS) { set(key, null); continue; }
      const source = JSON.stringify([key, ring.build, ring.started, ring.samples]);
      const existing = readQ().find(r => r.source === source);
      const body = existing?.body || {
        id: rid(), kind: 'interrupted', crumb: String(env.died || 'interrupted (unconfirmed)').slice(0, 80),
        build: ring.build || '', started: ring.started || 0,
        device: { ...(env.device?.() || {}) }, samples: ring.samples.slice(-MAX_SAMPLES),
      };
      if (existing || enqueue(body, source)) { retained.delete(key); set(key, null); result = body; }
      else retained.add(key);
    }
    return result;
  }

  function backoff(tries) { return Math.min(BACKOFF_MAX, BACKOFF0 * Math.pow(4, Math.max(0, tries - 1))); }

  /** send what is due; -> how many the server took */
  async function flush() {
    if (busy || !canSend()) return 0;
    busy = true; let sent = 0;
    try {
      for (const r of readQ()) {
        if (!canSend()) break;
        if ((r.next || 0) > now()) continue;
        let ok = false, retryS = 0, drop = false;
        try {
          // (a hanging upload must not keep the queue busy for good: aborted after UPLOAD_TIMEOUT_MS, counted as a failed try)
          const ac = typeof AbortController === 'function' ? new AbortController() : null;
          const tm = ac && typeof setTimeout === 'function' ? setTimeout(() => ac.abort(), env.uploadTimeoutMs ?? UPLOAD_TIMEOUT_MS) : 0;
          let res;
          try { res = await env.fetch(cfg().aiService + '/crashlog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r.body), keepalive: true, signal: ac?.signal }); }
          finally { if (tm) clearTimeout(tm); }
          if (res && res.ok) { let j = null; try { j = await res.json(); } catch { /* not JSON */ } ok = !!j && j.id === r.id; }
          else if (res && res.status === 429) retryS = +(res.headers?.get?.('Retry-After') || 0) || 0;
          else if (res && (res.status === 413 || res.status === 422)) drop = true;   // (the server will never take this one)
          last = { at: now(), result: ok ? 'sent' : res ? 'http ' + res.status : 'no answer' };
        } catch (err) { last = { at: now(), result: 'network error' }; }
        if (ok || drop) { update(r.id, () => null); if (ok) sent++; continue; }
        update(r.id, x => { const tries = (x.tries || 0) + 1; return { ...x, tries, next: now() + Math.max(backoff(tries), retryS * 1000) }; });
      }
    } finally { busy = false; schedule(); }
    return sent;
  }
  /** a timer for the next one due (while this page is open; otherwise the next visit) */
  function schedule() {
    if (env.timers === false || typeof setTimeout !== 'function') return;
    clearTimeout(timer); timer = 0;
    if (!canSend()) return;
    const q = readQ(); if (!q.length) return;
    const wait = Math.max(1000, Math.min(...q.map(r => (r.next || 0) - now())));
    // (a bounded wake-up: backoffs grow past 20 minutes, so the timer wakes at most 20 minutes on and flush() re-checks
    //  what is due - a long-open tab keeps retrying without waiting for a visibility / online event)
    timer = setTimeout(() => { flush(); }, Math.min(wait, 20 * 60000)); timer?.unref?.();
  }

  /** at page load: take a crashed session's ring into the queue, then send what is due (public build, with consent) */
  function sendIfCrashed() { takeCrashed(); return flush().then(n => n > 0).catch(() => false); }

  /** from the moment Play is pressed: a sample every 5 s into this tab's ring */
  function startRecording(probe) {
    const tab = env.tab;
    if (retained.has(ringKey(tab))) return () => null; // Preserve evidence rather than overwrite it.
    writeRing(tab, { build: env.build?.() || '', started: Math.round(now() / 1000), samples: [] });
    const t0 = now();
    const take = () => {
      const s = probe?.(); if (!s) return null;
      const r = readRing(tab) || { build: env.build?.() || '', started: Math.round(t0 / 1000), samples: [] };
      r.samples.push({ t: Math.round(now() / 1000), play: Math.round((now() - t0) / 1000), ...s });
      writeRing(tab, r);
      return s;
    };
    if (env.timers === false || typeof setInterval !== 'function') return take;
    setInterval(take, EVERY_MS)?.unref?.();
    return take;
  }

  return {
    sendIfCrashed, flush, startRecording, takeCrashed, schedule, canSend, consent,
    pending: readQ, ring: () => readRing(env.tab),
    cleanExit() { if (!retained.has(ringKey(env.tab))) set(ringKey(env.tab), null); },
    /** the Privacy box turned off: nothing is sent (reports stay here); on: send what is due */
    consentChanged() { clearTimeout(timer); timer = 0; if (canSend()) flush(); },
    get last() { return last; },
    /** for "Report a problem" (src/diagnostics.js): what this device holds, nothing sent */
    exportable() {
      return { note: 'Crash reports: what this device has recorded. A report means the game stopped without a clean exit (interrupted, unconfirmed) - not proof of an out-of-memory crash. tex / geo / prog are counts of live renderer objects, heap is the JS heap in MB (Chrome only), not total device memory; fps / p50 / p95 / worst are rendered frames and frame times in ms.',
        sending: canSend() ? 'on' : !(cfg().public && cfg().aiService) ? 'off (not the public build)' : 'off (play stats are off or the browser asks sites not to track)',
        lastTry: last, pending: readQ().map(r => ({ id: r.id, made: new Date(r.made).toISOString(), tries: r.tries || 0, report: r.body })), recording: readRing(env.tab) };
    },
  };
}

// ------------------------------------------------------------------ this page's box
const browser = typeof window !== 'undefined' && typeof document !== 'undefined';
const optedOut = () => { try { return window.__analytics?.optedOut ? window.__analytics.optedOut() : localStorage.getItem(OPT_OFF) === '1'; } catch { return true; } };
const box = createBlackBox({
  storage: browser ? (() => { try { return localStorage; } catch { return null; } })() : null,
  fetch: (...a) => fetch(...a), config: CONFIG, tab: LoadCrumb.tab, died: LAST_LOAD_DIED, diedTab: LoadCrumb.diedTab,
  liveTabs: () => LoadCrumb.tabs(), timers: browser,
  consent: () => browser && !optedOut() && !privacySignal(navigator, window),
  build: () => (browser && document.querySelector('meta[name="build"]')?.content) || 'dev',
  device: () => ({ ua: coarseUA(navigator.userAgent), lite: LITE, touch: TOUCH, mem: navigator.deviceMemory, cores: navigator.hardwareConcurrency, w: screen.width, h: screen.height }),
});
if (browser) {
  window.__blackbox = box;
  try {
    addEventListener('online', () => box.flush());
    addEventListener('pagehide', () => box.cleanExit());
    document.addEventListener('visibilitychange', () => { frameStats.reset(); if (!document.hidden) box.flush(); });
  } catch { /* a partial DOM (tests) */ }
}

/** at page load: a crash last time -> queue its report, then send what is due (public build, with consent) */
export function sendIfCrashed() { return box.sendIfCrashed(); }

/** from the moment Play is pressed (touch devices): a sample every 5 s */
export function startRecording() {
  if (!TOUCH) return null;
  return box.startRecording(() => {
    const g = window.__game; if (!g || document.hidden) return null;
    const info = g.renderer?.info, f = frameStats.summary(EVERY_MS);
    return { x: Math.round(g.player?.x || 0), z: Math.round(g.player?.z || 0),
      tex: info?.memory?.textures, geo: info?.memory?.geometries, prog: info?.programs?.length,
      rigs: g.population?.stats?.().resident, peds: g.peds?.list?.length, cars: g.traffic?.cars?.length,
      heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : undefined,
      frames: f.frames, fps: f.fps, p50: f.p50, p95: f.p95, worst: f.worst, calls: info?.render?.calls, tris: info?.render?.triangles,
      dpr: g.gfx?.dpr, w: innerWidth, h: innerHeight, mode: g.player?.driving ? 'driving' : 'on foot', crumb: LoadCrumb.get(),
      mp: g.online?.active ? (() => { try { const s = g.online.stats(); return { rtt: s.rttMs, delay: s.delayMs, corr: s.corrections, carCorr: s.carCorrections, err: Math.round((s.maxErr || 0) * 1000), carErr: Math.round((s.carMaxErr || 0) * 1000), cars: s.cars, players: s.players, v: Math.round(Math.abs(g.player?.driving?.v || 0) * 3.6) }; } catch { return null; } })() : undefined };   // (online: the link and the prediction's corrections next to the frame times - what a laggy drive is made of)
  });
}
export { box as blackBox };
