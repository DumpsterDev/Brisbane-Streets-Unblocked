// The load crumb, per browser tab. While a tab is loading or playing it keeps "the step it reached" in localStorage, so
// if the OS kills it (a phone out of memory) the next visit can say where it stopped and go Lite (src/device.js
// LAST_LOAD_DIED). One shared key ('bs.load', before 2026-10-10) made a second open tab look like a crash, so now:
//   - each tab has an id in sessionStorage ('bs.tab'), and its crumb is one entry of a localStorage map
//     ('bs.loads': { <tab id>: { s: step, t: last written (ms), h: 1 while the tab is hidden } })
//   - a tab with a crumb refreshes its time every 5 s while it is shown
//   - at load, an entry counts as "stopped last time" only if it is this tab's own (the page in this tab never said
//     goodbye) or another tab's that went quiet while SHOWN for more than STALE_MS. A hidden tab that went quiet may
//     just be frozen in the background (phones and desktop browsers freeze them), so it never counts. Entries older
//     than a day go.
// Even then it is not proof of a crash: mobile browsers don't reliably fire pagehide (MDN), so the diagnostics call it
// "interrupted (unconfirmed)".
const KEY = 'bs.loads', LEGACY = 'bs.load', TAB_KEY = 'bs.tab', BEAT_MS = 5000;
export const STALE_MS = 45000;
const DAY = 86400000;

/** -> the crumb store for this tab; env: { local, session, now, timers } (tests pass fakes) */
export function createLoadCrumb(env = {}) {
  const local = env.local ?? (() => { try { return localStorage; } catch { return null; } })();
  const session = env.session ?? (() => { try { return sessionStorage; } catch { return null; } })();
  const now = env.now ?? (() => Date.now());
  const rid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
  let tab = '';
  try { tab = session?.getItem(TAB_KEY) || ''; if (!tab) { tab = rid(); session?.setItem(TAB_KEY, tab); } } catch { tab = rid(); }
  const readMap = () => { try { const m = JSON.parse(local?.getItem(KEY) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; } };
  const writeMap = m => { try { if (Object.keys(m).length) local?.setItem(KEY, JSON.stringify(m)); else local?.removeItem(KEY); } catch { /* full or blocked */ } };

  // ---- at load: did a page stop without saying goodbye?
  let died = '', diedTab = '';
  {
    const m = readMap(), t = now();
    let newest = -1;
    for (const [id, e] of Object.entries(m)) {
      if (!e || typeof e !== 'object' || !(t - (+e.t || 0) < DAY)) { delete m[id]; continue; }
      const mine = id === tab, quiet = t - (+e.t || 0) > STALE_MS;
      if ((mine && !e.h) || (!mine && quiet && !e.h)) {
        if ((+e.t || 0) > newest) { newest = +e.t || 0; died = String(e.s || ''); diedTab = id; }
        delete m[id];
      } else if (mine) delete m[id];          // (this tab's own hidden entry: frozen in the background, then reloaded)
    }
    try { const old = local?.getItem(LEGACY); if (old) { if (!died) { died = old; diedTab = 'legacy'; } local.removeItem(LEGACY); } } catch { /* no storage */ }
    writeMap(m);
  }

  let cur = '', hidden = false, beat = 0, cleared = false;
  function put() {
    const m = readMap();
    if (cur) m[tab] = { s: cur.slice(0, 120), t: now(), ...(hidden ? { h: 1 } : {}) }; else delete m[tab];
    writeMap(m);
  }
  const api = {
    tab,
    /** the step the last page stopped at without a clean exit ('' = none) */
    died,
    /** whose page that was (a tab id; 'legacy': the old single crumb) - src/blackbox.js reads that tab's samples */
    diedTab,
    /** the tabs with a crumb now (live or not yet judged) */
    tabs: () => Object.keys(readMap()),
    /** this tab's crumb now */
    get() { return cur; },
    set(v) {
      cur = String(v || ''); cleared = false; put();
      if (cur && !beat && env.timers !== false && typeof setInterval === 'function') { beat = setInterval(() => { if (cur && !hidden) put(); }, BEAT_MS); beat?.unref?.(); }
    },
    /** a clean exit (pagehide) or Play ready: no crumb for this tab */
    clear() { const was = cur; if (cur) cleared = true; cur = ''; put(); return was; },
    /** the tab hidden / shown (a hidden tab's crumb never counts as a crash) */
    visibility(isHidden) { hidden = !!isHidden; if (cur) put(); },
    /** back from the back/forward cache after a pagehide: the crumb it had */
    restore(v) { if (cleared && v) api.set(v); },
    /** (tests) */
    _map: readMap,
  };
  return api;
}

const browser = typeof window !== 'undefined' && typeof document !== 'undefined';
/** this page's crumb */
export const LoadCrumb = browser ? createLoadCrumb() : createLoadCrumb({ local: null, session: null, timers: false });
if (browser) try {
  let lastCleared = '';
  document.addEventListener('visibilitychange', () => LoadCrumb.visibility(document.hidden));
  LoadCrumb.visibility(document.hidden);
  addEventListener('pagehide', () => { lastCleared = LoadCrumb.get() || lastCleared; });
  addEventListener('pageshow', e => { if (e.persisted) LoadCrumb.restore(lastCleared ? lastCleared + ' (resumed)' : ''); });
} catch { /* a partial DOM (tests) */ }
