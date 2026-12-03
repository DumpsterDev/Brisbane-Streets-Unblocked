// New-player protection (2026-10-10 audit: an idle newcomer was rolled by City Hall - $40 down to $1 and the death
// screen - before the First Ride welcome had finished). For a grace period nobody STARTS on the player:
//   - while the First Ride mission runs (src/missions/m_first.js, a replay too)
//   - the first GRACE_S (3 minutes) of unpaused, visible play in a player's first session (a reload in the same tab
//     carries on the count), unless another mission is running (a player who took a job is past the tutorial)
//   - while the share card / an intro overlay is up (src/firstminute.js)
// What it gates (one-line guards: globalThis.__newPlayer?.shielded?.()): a crackhead walking up to beg / have a go
// (main.js Crackhead loiter) and robbing in a fight (main.js strike, combat.js), an eshay pack starting to taunt
// (src/eshays.js holds the director's cooldown), an AI brain's scuffle (src/cityai.js). Ambient life carries on: begging
// lines, heckles, banter, crowds, traffic. It never holds back the POLICE: your own offences get stars and your Triple
// Zero call gets a car from the first second (2026-10-10: the grace used to swallow every crime for 3 minutes, and a
// player testing straight away saw no police at all - src/crime.js crime(), tools/perf/police_probe.mjs).
//   start({ missionId(), overlayOpen(), isPaused(), veteran() })   Play pressed (main.js)
//   shielded() -> bool    why() -> '' | 'first-ride' | 'first-minutes' | 'overlay' | a guard's reason    tick(dt) (tests; a 1 s timer in the page)
//   addGuard(fn) -> remove()   another reason nobody starts on the player: fn() -> '' or a reason (online, 2026-10-28:
//                              src/multiplayer/fights.js - a passenger, just spawned, King George Square, typing, a menu open)
//   held() -> bool             a guard holds: the NPCs already at you hold off too (no blow lands: main.js Crackhead,
//                              src/eshays.js strike, src/combat.js an NPC's blow)
const FIRST = 'bs.np.first', TAB = 'bs.np.tab';
export const GRACE_S = 180;

/** env: { local, session, timers, hidden() } (tests pass fakes) */
export function createNewPlayer(env = {}) {
  const local = env.local, session = env.session;
  const get = (s, k) => { try { return s?.getItem(k) ?? null; } catch { return null; } };
  const set = (s, k, v) => { try { s?.setItem(k, v); } catch { /* no storage */ } };
  const S = { started: false, first: false, playS: 0, ctx: {}, timer: 0 };
  const guards = [];
  const guardWhy = () => { for (let i = 0; i < guards.length; i++) { let r = ''; try { r = guards[i]() || ''; } catch { r = ''; } if (r) return r; } return ''; };
  const call = (f, d) => { try { return f ? f() : d; } catch { return d; } };
  function save() { if (S.first) set(session, TAB, String(Math.round(S.playS))); }
  const api = {
    GRACE_S,
    get state() { return { started: S.started, first: S.first, playS: Math.round(S.playS), why: api.why() }; },
    start(ctx = {}) {
      S.ctx = ctx; S.started = true;
      const tabS = get(session, TAB);
      if (tabS != null) { S.first = true; S.playS = +tabS || 0; }          // (a reload in the first session's tab)
      else if (!get(local, FIRST) && !call(ctx.veteran, false)) { S.first = true; S.playS = 0; set(local, FIRST, String(Date.now())); save(); }
      else { S.first = false; if (!get(local, FIRST)) set(local, FIRST, String(Date.now())); }
      if (env.timers !== false && typeof setInterval === 'function' && !S.timer) { S.timer = setInterval(() => api.tick(1), 1000); S.timer?.unref?.(); }
      return S.first;
    },
    /** dt seconds of wall time: counted when visible and not paused */
    tick(dt) {
      if (!S.started || !S.first || S.playS >= GRACE_S) return;
      if (call(env.hidden, false) || call(S.ctx.isPaused, false)) return;
      S.playS = Math.min(GRACE_S, S.playS + dt); save();
    },
    why() {
      if (!S.started) return '';
      const id = call(S.ctx.missionId, '') || '';
      if (id === 'first') return 'first-ride';
      if (call(S.ctx.overlayOpen, false)) return 'overlay';
      if (S.first && S.playS < GRACE_S && !id) return 'first-minutes';
      return guardWhy();
    },
    addGuard(fn) { if (typeof fn !== 'function') return () => {}; guards.push(fn); return () => { const i = guards.indexOf(fn); if (i >= 0) guards.splice(i, 1); }; },
    held() { return guards.length > 0 && !!guardWhy(); },
    shielded() { return !!api.why(); },
    /** (tests / debugging) end the first-minutes grace now */
    end() { S.playS = GRACE_S; save(); },
  };
  return api;
}

const browser = typeof window !== 'undefined' && typeof document !== 'undefined';
export const NewPlayer = createNewPlayer(browser ? {
  local: (() => { try { return localStorage; } catch { return null; } })(),
  session: (() => { try { return sessionStorage; } catch { return null; } })(),
  hidden: () => document.hidden,
} : { timers: false });
if (browser) window.__newPlayer = NewPlayer;
