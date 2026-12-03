// The first minute, and the share card after it (docs/DISTRIBUTION_RESEARCH_2026-10-09.txt section 5: start players
// near an immediately interesting mission; a share button after a completed mission, never a prompt before they've
// played).
//   - First Play of a player who has never finished it: the First Ride welcome (src/missions/m_first.js) starts by
//     itself ~3 s in: grab a scooter by City Hall, ride up Adelaide St to Anzac Square, fireworks. It steps aside for any
//     other job (core.js stepAside) and is replayable from Jas. ?intro=0 never starts it; ?intro=1 starts it again
//     for a player who has done it.
//   - The share card (src/share.js): after a mission is PASSED (the first win this session, any mission), once its
//     result screen has gone. Once per session (sessionStorage), dismissible, gone by itself after 30 s. Never in clip
//     mode, never before a pass.
//   - Analytics: mission_done is src/analytics.js's own (watchMissions, main.js); the card reports its 'share' events.
import { createShareCard } from './share.js';

const SHOWN = 'bs.shareShown';
const ss = { get: k => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* no storage */ } } };

/** ctx: { missions, clip (src/clipmode.js), touch, host, isPaused(), exitPointer() } */
export function createFirstMinute({ missions, clip = null, touch = false, host = document.body, exitPointer = null } = {}) {
  if (!missions?.sys) return null;
  const q = typeof location !== 'undefined' ? location.search : '';
  const introQ = /[?&]intro=([01])\b/.exec(q);
  const card = createShareCard({ host, touch, onOpen: () => { if (!touch) exitPointer?.(); } });
  const state = { introStarted: false, shareShown: ss.get(SHOWN) === '1', pending: null, passes: 0 };
  let waitT = 0;

  missions.sys.on((ev, res) => {
    if (ev !== 'end' || !res?.ok) return;
    state.passes++;
    maybeShare(res);
  });

  function maybeShare(res) {
    if (state.shareShown || clip?.on) return;
    state.shareShown = true; ss.set(SHOWN, '1');
    state.pending = res;
    // after the result screen (MISSION PASSED, ~11 s or E / Enter) has gone - never on top of it
    clearInterval(waitT);
    let tries = 0;
    waitT = setInterval(() => {
      tries++;
      if (missions.ui?.resultOpen && tries < 60) return;
      clearInterval(waitT);
      if (clip?.on) return;
      card.show({ title: res.title });
      state.pending = null;
    }, 250);
  }

  return {
    /** Play pressed (main.js): the welcome ride for a newcomer */
    onPlay() {
      // (off since 2026-10-10: the user didn't want a mission at the start - it piled voices on the welcome. ?intro=1
      //  still runs it, for testing; Jas and the ride stay available in the missions)
      if (introQ?.[1] !== '1' || clip?.on) return false;
      setTimeout(() => {
        if (missions.active || clip?.on) return;
        state.introStarted = !!missions.start('first');
      }, 3000);
      return true;
    },
    card, state,
    /** (tests) */
    get shareOpen() { return card.open; },
  };
}
