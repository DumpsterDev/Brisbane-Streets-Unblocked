// The save in the browser (docs/SAVEGAME.md): the title screen's Continue / New game / Recover, the pause menu's
// Save & return to title / Restart mission / Return to City Hall, Settings -> Saved game (export, import, new game),
// autosave, save-on-hidden, the "Saving... / Saved / Progress couldn't be saved" indicator and the one-writer-per-
// playthrough lock across tabs. The rules live in src/savegame.js (pure); what the world does with a save comes in
// through `game`, a small adapter main.js builds (see createSaveFlow's doc). No three.js here, no per-frame work
// beyond a few comparisons.
import { createSaveStore, createWriterLease, captureProgress, restoreProgress, registerFeature, validatePosition, describeSave, summarizeSave, ageText, newSave, validateSave, LIMITS, KEYS } from './savegame.js';

const AUTOSAVE_S = 25, MONEY_COALESCE_S = 3, IMPORTANT_S = 0.5, HEARTBEAT_MS = 5000;
// Online play keeps its own small record (the owner's scan, 2026-10-28: "a separate online save"): the cash you have
// online and the outfit you wear there. The story save is read for the outfit you start in and is never written while
// you're online - no online spot, cash or mission run lands in it.
// (2026-10-28, the audit's C2) ...and never again on a page where online has run: online can end mid-game (an idle kick,
// a new server version, minutes without a connection) and the game carries on with the online cash, spot and mission
// records in hand - the next autosave wrote them over the story save and its backup. Now, once online has been played on
// a page, every save from that page goes to the online record (cash, outfit, and the online mission wins and unlocks:
// their own progress) until a reload. Save & return to title reloads: the story save is there as it was.
export const ONLINE_KEY = 'brisvegas.online.v1';
const ONLINE_START_CASH = 40;
const $ = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);
const storageOf = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const tabIdOf = () => { try { let t = sessionStorage.getItem('bs.save.tab'); if (!t) { t = Math.random().toString(36).slice(2, 10); sessionStorage.setItem('bs.save.tab', t); } return t; } catch { return Math.random().toString(36).slice(2, 10); } };

/** a small question box in `host` (#title upright, or #stage so it turns with the game on a phone). -> Promise<button id> */
export function ask(host, { title, text = '', buttons, danger = '' }) {
  return new Promise(resolve => {
    const box = document.createElement('div'); box.className = 'ask'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    const card = document.createElement('div'); card.className = 'card';
    const h = document.createElement('h2'); h.textContent = title; card.append(h);
    if (text) { const p = document.createElement('p'); p.textContent = text; card.append(p); }
    const row = document.createElement('div'); row.className = 'buttons';
    const done = id => { try { box.remove(); } catch { /* gone */ } removeEventListener('keydown', onKey, true); resolve(id); };
    const onKey = e => { if (e.code === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); done('cancel'); } };
    for (const b of buttons) {
      const el = document.createElement('button'); el.type = 'button'; el.textContent = b.label; el.dataset.ask = b.id;
      if (b.primary) el.classList.add('primary'); if (b.id === danger) el.classList.add('danger');
      el.addEventListener('click', e => { e.stopPropagation(); done(b.id); });
      row.append(el);
    }
    card.append(row); box.append(card); host.append(box);
    addEventListener('keydown', onKey, true);
    (row.querySelector('.primary') || row.firstChild)?.focus?.();
  });
}

/**
 * createSaveFlow({ game, storage?, known?, now? }) -> the flow (also window.__game.save, for tests)
 * game (every call optional unless marked): {
 *   player (required)                 the live player object: money is read from it and written back on Continue
 *   isStarted(), isPaused()           play state
 *   walkingSafely()                   on foot, on the ground, not in water / a vehicle / a ferry / a deck, alive
 *   placeName(x, z)                   the world's name for a spot (the save's anchor and the Continue line)
 *   positionEnv()                     { walkable, water, blocked, anchorExists, snap, fallback } for validatePosition
 *   placePlayer({ x, z, heading })    on foot there; the world resolves the height
 *   outfitId(), setOutfit(id)         the wardrobe
 *   missions()                        the missions api (sys inside) or null
 *   wanted()                          police stars
 *   returnToCityHall(), restartMission()
 *   toast(text, secs)
 *   unpause()
 * }
 */
export function createSaveFlow({ game, storage = storageOf(), known = null, now = () => Date.now(), locks = (typeof navigator !== 'undefined' ? navigator.locks : null), reload = () => location.reload() } = {}) {
  const store = createSaveStore({ storage, now, known });
  const lease = createWriterLease({ storage, tabId: tabIdOf(), now });
  const S = {
    mode: 'new',            // 'new' | 'continue' | 'recover' | 'newer' | 'unavailable'
    current: null,          // the working save (plain data, mutated in place by the shims and capture)
    loadResult: null,
    writer: false,          // enabled only after ownership is acquired
    base: null,             // persisted version from which this page's world was built
    otherTab: false,        // another tab holds the lease and we did not take it
    dirty: 0, dueIn: Infinity, lastMoney: NaN, lastWrite: 0, lastResult: null, failures: 0,
    restored: null,         // what Continue did (tests)
    sinceCapture: 0,
    onlinePage: false,      // online has been played on this page: the story save is never written again here (C2)
    online: null,           // the online record in memory ({ v, money, outfitId, progress })
  };
  const el = { state: $('savestate'), start: $('startBtn'), summary: $('launch-save'), newGame: $('newGameBtn'), info: $('save-info'), device: $('launch-device'),
    exportB: $('save-export'), importB: $('save-import'), file: $('save-file'), newB: $('save-new'), pauseStatus: document.querySelector('[data-save-status]'),
    pauseTitle: document.querySelector('[data-pause="title"]'), pauseRestart: document.querySelector('[data-pause="restart"]'), pauseHall: document.querySelector('[data-pause="cityhall"]') };
  const title = () => $('title'), stage = () => $('stage') || document.body;
  const toast = (t, s) => game.toast?.(t, s);

  // ---------------------------------------------------------------- the indicator
  let stateT = 0;
  function showState(kind, text) {
    const e = el.state; if (!e) return;
    e.textContent = text; e.dataset.kind = kind; e.classList.remove('hidden');
    stateT = kind === 'saving' ? Infinity : kind === 'saved' ? 2.5 : 6;
  }
  function pauseStatusText() {
    if (game.isOnline?.()) return 'Online: your cash, outfit and online jobs are saved on their own. Your story save is left as it was.';
    if (S.onlinePage) return 'You played online in this tab, so your story save is left as it was. Save & return to title to carry on your story.';
    if (S.mode === 'unavailable') return 'Saving is unavailable in this browser (site storage is blocked).';
    if (S.mode === 'newer') return 'Not saving: your saved game is from a newer version of the game.';
    if (S.otherTab) return 'Not saving here: this game is open in another tab.';
    if (!S.writer) return 'Saving paused: this game continued in another tab.';
    const r = S.lastResult;
    if (r && !r.ok) return "Progress couldn't be saved" + (r.reason === 'storage-unavailable' ? ' (site storage is full or blocked).' : '.');
    return S.current?.savedAt ? `Saved in this browser · ${ageText(S.current.savedAt, now()).replace(/^Saved /, '')}` : 'Not saved yet.';
  }

  // ---------------------------------------------------------------- the missions and the Metro keep their own code: a storage shim each
  // (one source of truth: the save's progress section. The legacy keys stay as they were, never written again.)
  const missionStorage = {
    getItem() { const P = S.onlinePage ? onlineProgress() : S.current.progress; return JSON.stringify({ v: 1, missions: P.missions, unlocks: P.unlocks, earned: P.earned, prefs: P.prefs }); },   // (online: the online record's own wins and unlocks)
    setItem(k, v) {
      try { const d = JSON.parse(v); const P = S.onlinePage ? onlineProgress() : S.current.progress; P.missions = d.missions || {}; P.unlocks = d.unlocks || {}; P.earned = d.earned || 0; P.prefs = d.prefs || {}; } catch { return; }
      markDirty('missions');
    },
    removeItem() { /* never: the save owns it */ },
  };
  const metroStorage = {
    getItem(k) { return k === 'brisvegas.metro.unlocked' ? (progressHere().unlocks.metro ? '1' : null) : storageOf()?.getItem(k) ?? null; },
    setItem(k, v) { if (k === 'brisvegas.metro.unlocked') { const P = progressHere(); if (v === '1' && !P.unlocks.metro) { P.unlocks.metro = true; markDirty('unlock'); } } else { try { storageOf()?.setItem(k, v); } catch { /* */ } } },
    removeItem(k) { if (k === 'brisvegas.metro.unlocked') { delete progressHere().unlocks.metro; markDirty('unlock'); } else { try { storageOf()?.removeItem(k); } catch { /* */ } } },
  };

  // ---------------------------------------------------------------- the features: what goes in and comes back
  registerFeature({ id: 'player', capture(save, g) { save.player.money = Math.round((g.player.money || 0) * 100) / 100; save.player.outfitId = g.outfitId?.() || save.player.outfitId; },
    restore(save, g) { g.player.money = save.player.money; if (save.player.outfitId && g.setOutfit) g.setOutfit(save.player.outfitId); return null; } });
  registerFeature({ id: 'position', capture(save, g) {
    if (g.walkingSafely?.() && g.player.hp > 0) { const p = g.player; save.player.safePosition = { x: +p.x.toFixed(2), z: +p.z.toFixed(2), heading: +(p.heading || 0).toFixed(3), anchorId: g.placeName?.(p.x, p.z) || '' }; }
  }, restore(save, g) {
    const env = g.positionEnv?.(); if (!env || !g.placePlayer) return null;
    const pos = validatePosition(save.player.safePosition, env);
    g.placePlayer(pos);
    S.restored = { ...(S.restored || {}), position: pos };
    return pos.how === 'fallback' ? 'back at City Hall' : null;
  } });
  registerFeature({ id: 'checkpoint', capture(save, g) {
    const sys = g.missions?.()?.sys, run = sys?.run;
    if (!run || run.state !== 'running') { save.checkpoint = null; return; }
    const d = run.def;
    if (d.serializeCheckpoint) { try { const data = d.serializeCheckpoint(run); save.checkpoint = d.validateCheckpoint?.(data) !== false ? { missionId: d.id, data, savedAt: now() } : null; } catch { save.checkpoint = null; } }
    else save.checkpoint = { missionId: d.id, data: { unsupported: true }, savedAt: now() };   // (so Continue can say the job restarts)
  }, restore(save, g) {
    const c = save.checkpoint; if (!c) return null;
    save.checkpoint = null;
    const M = g.missions?.(), sys = M?.sys, def = sys?.byId?.get(c.missionId);
    if (!def) return null;
    if (!c.data.unsupported && def.restoreCheckpoint && def.validateCheckpoint?.(c.data) && sys.status(c.missionId).state === 'ready' && M.start(c.missionId) && sys.run?.def === def) {
      try { def.restoreCheckpoint(c.data, sys.run); S.restored = { ...(S.restored || {}), checkpoint: c.missionId }; return `${def.title} picks up where you left it`; }
      catch { sys.stepAside(); }
    }
    return `${def.title} has to start again`;
  } });

  // ---------------------------------------------------------------- dirt and writes: one pending save, the newest wins
  function markDirty(kind) {
    S.dirty++;
    const due = kind === 'money' ? MONEY_COALESCE_S : IMPORTANT_S;
    if (due < S.dueIn) S.dueIn = due;
  }
  function canWrite() {
    // Background timers can be suspended longer than the lease TTL. An untouched
    // lease belonging to this tab can be renewed; a different holder cannot.
    if (S.writer && lease.state() === 'free' && lease.holder()?.tab === lease.tabId) lease.acquire();
    if (S.writer && lease.state() !== 'mine') lostWriter('lease expired or taken');
    return S.writer && !S.resetting && !S.otherTab && S.mode !== 'newer' && S.mode !== 'unavailable' && !!S.current;
  }
  /** capture + write now. -> the store's result ({ ok } or { ok: false, reason }) */
  /** the online record, checked as the story save is (its size, its numbers, known missions only): null if missing or bad */
  function onlineRead() {
    try {
      const raw = storageOf()?.getItem(ONLINE_KEY) || 'null'; if (raw.length > LIMITS.sectionBytes) return null;
      const o = JSON.parse(raw); if (!o || typeof o !== 'object' || o.v !== 1) return null;
      const rec = { v: 1, money: Number.isFinite(o.money) ? Math.max(0, Math.min(1e7, o.money)) : ONLINE_START_CASH, outfitId: typeof o.outfitId === 'string' && o.outfitId.length <= 64 ? o.outfitId : null, progress: null };
      if (o.progress && typeof o.progress === 'object') { const c = newSave({ now: now() }); c.progress = o.progress; const v = validateSave(c, { known }); if (v.ok) { const P = v.save.progress; rec.progress = { missions: P.missions, unlocks: P.unlocks, earned: P.earned, prefs: P.prefs }; } }
      return rec;
    } catch { return null; }
  }
  /** the online mission records (wins, best times, unlocks): their own, started fresh (the story's preferences carried over) */
  function onlineProgress() {
    if (!S.online) S.online = onlineRead() || { v: 1, money: ONLINE_START_CASH, outfitId: null, progress: null };
    if (!S.online.progress) S.online.progress = { missions: {}, unlocks: {}, earned: 0, prefs: { ...(S.current?.progress?.prefs || {}) } };
    return S.online.progress;
  }
  const progressHere = () => (S.onlinePage ? onlineProgress() : S.current.progress);
  /** online starts being played on this page (onPlay online, or the first tick that finds it on): the online cash, outfit
   *  and mission records in hand; from here every save goes to the online record (C2) */
  function beginOnline() {
    if (S.onlinePage) return;
    S.onlinePage = true; S.online = onlineRead();
    const o = S.online, outfit = o?.outfitId || S.current?.player?.outfitId;
    if (outfit && game.setOutfit) { try { game.setOutfit(outfit); } catch { /* an outfit since removed: the default */ } }
    game.player.money = o && Number.isFinite(o.money) ? o.money : ONLINE_START_CASH;
    onlineProgress();
    try { game.missions?.()?.sys?.progress?.load?.(); } catch { /* */ }   // (the missions' records: the online ones from here - src/missions/core.js Progress reads missionStorage)
    S.lastMoney = game.player.money; S.sinceCapture = 0; S.dirty = 0; S.dueIn = Infinity;
  }
  function onlineFlush() {
    const m = game.player.money, rec = { v: 1, money: Number.isFinite(m) ? Math.max(0, Math.min(1e7, Math.round(m * 100) / 100)) : ONLINE_START_CASH, outfitId: game.outfitId?.() || null, savedAt: now(), progress: S.online?.progress || null };
    let ok = false; try { const st = storageOf(); if (st) { st.setItem(ONLINE_KEY, JSON.stringify(rec)); ok = true; } } catch { /* */ }
    const r = ok ? { ok: true, online: true } : { ok: false, reason: 'storage-unavailable', online: true };
    S.lastResult = r; S.dirty = 0; S.dueIn = Infinity; S.lastMoney = m; if (ok) S.lastWrite = now();
    return r;
  }
  function flush(why = 'auto') {
    if (game.isOnline?.() && game.isStarted?.()) beginOnline();
    if (S.onlinePage || game.isOnline?.()) return onlineFlush();   // (online, or online played on this page: its own record; the story save stays as it was - C2)
    if (!S.current) return { ok: false, reason: 'missing' };
    if (!canWrite()) { const r = { ok: false, reason: S.mode === 'unavailable' ? 'storage-unavailable' : !S.writer || S.otherTab ? 'other-tab' : 'newer-version' }; S.lastResult = r; if (why !== 'auto' && why !== 'hidden') showState('failed', "Progress couldn't be saved"); return r; }
    captureProgress(S.current, game);
    S.current.revision++; S.current.savedAt = now();
    showState('saving', 'Saving…');
    const r = store.write(S.current, { expected: S.base });
    if (!r.ok && (r.reason === 'stale' || r.reason === 'other-run')) {
      S.writer = false; S.lastResult = r; S.current.revision--; showState('failed', 'Saving paused: this game continued in another tab'); return r;
    }
    S.lastResult = r; S.dirty = 0; S.dueIn = Infinity;
    if (r.ok) { S.base = store.peek(); S.failures = 0; S.lastWrite = now(); showState('saved', 'Saved'); S.lastMoney = game.player.money; }
    else { S.failures++; S.current.revision--; showState('failed', "Progress couldn't be saved"); }
    if (el.pauseStatus) el.pauseStatus.textContent = pauseStatusText();
    return r;
  }
  /** per frame (dt seconds): play time, the money watch, the safe position, the autosave clock. No allocations. */
  function tick(dt) {
    if (stateT !== Infinity && stateT > 0) { stateT -= dt; if (stateT <= 0 && el.state) el.state.classList.add('hidden'); }
    if (!S.current || !game.isStarted?.()) return;
    if (!S.onlinePage && game.isOnline?.()) beginOnline();
    if (!game.isPaused?.() && !S.onlinePage) S.current.progress.totalPlaySeconds += dt;
    const m = game.player.money;
    if (m !== S.lastMoney) { if (S.lastMoney === S.lastMoney) markDirty('money'); S.lastMoney = m; }
    S.sinceCapture += dt;
    if (S.onlinePage) {   // (online, or online played on this page: the cash, outfit and online jobs to its own record; no lease needed, the story save never written - C2)
      if (S.sinceCapture >= AUTOSAVE_S) { S.sinceCapture = 0; onlineFlush(); } else if (S.dirty && (S.dueIn -= dt) <= 0) onlineFlush();
      return;
    }
    if (S.sinceCapture >= AUTOSAVE_S) { S.sinceCapture = 0; if (canWrite()) flush('auto'); return; }
    if (S.dirty && (S.dueIn -= dt) <= 0) { if (canWrite()) flush('change'); else { S.dirty = 0; S.dueIn = Infinity; } }
  }

  // ---------------------------------------------------------------- the lock: one writer per playthrough
  let heart = 0, webLockHeld = false, releaseWebLock = null;
  function startHeartbeat() { if (!heart && typeof setInterval === 'function') { heart = setInterval(() => { if (S.writer) lease.heartbeat(); }, HEARTBEAT_MS); } }
  async function takeWebLock(steal) {
    if (!locks?.request) return true;
    if (webLockHeld) return true;
    return new Promise(resolve => {
      try {
        locks.request('brisvegas.save', steal ? { steal: true } : { ifAvailable: true }, lock => {
          webLockHeld = !!lock; resolve(!!lock);
          return lock ? new Promise(release => { releaseWebLock = release; }) : null;
        }).catch(() => { resolve(false); if (S.writer) lostWriter('another tab took over'); });
      } catch { resolve(false); }
    });
  }
  function lostWriter(why) { S.writer = false; webLockHeld = false; showState('failed', 'Saving paused: this game continued in another tab'); if (el.pauseStatus) el.pauseStatus.textContent = pauseStatusText(); console.info('[save] writer lost: ' + why); }
  async function acquireWriter({ steal = false } = {}) {
    const st = lease.state();
    if (st === 'other' && !steal) { S.writer = false; S.otherTab = true; return false; }
    const web = await takeWebLock(steal);
    if (!web || !lease.acquire({ steal })) { S.writer = false; S.otherTab = true; return false; }
    S.writer = true; S.otherTab = false; startHeartbeat();
    const latest = store.peek();
    if (steal || JSON.stringify(latest) !== JSON.stringify(S.base)) {
      // Mission/Metro owners cache progress during world construction. Rebuild all
      // owners from the latest persisted save, rather than patching only the balance.
      S.resetting = true; S.dirty = 0; reload();
    } else if (S.loadResult?.source === 'legacy' && !S.base) {
      S.current.savedAt = now(); S.current.revision = 1;
      const r = store.write(S.current, { expected: null });
      if (r.ok) S.base = store.peek();
    }
    return true;
  }
  if (typeof addEventListener === 'function') {
    addEventListener('storage', e => {
      if (e.key !== KEYS.lock || !S.writer) return;
      const h = lease.holder(); if (h && h.tab !== lease.tabId) lostWriter('lease taken');
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden && game.isStarted?.() && (S.onlinePage || game.isOnline?.() || canWrite())) flush('hidden'); });
    addEventListener('pagehide', () => {
      if (game.isStarted?.() && (S.onlinePage || game.isOnline?.() || canWrite())) flush('hidden');
      if (S.writer) lease.release();
      S.writer = false; webLockHeld = false; releaseWebLock?.(); releaseWebLock = null;
      if (heart) { clearInterval(heart); heart = 0; }
    });
    addEventListener('pageshow', e => { if (e.persisted) acquireWriter().then(() => { if (S.otherTab) askOtherTab(); }); });
  }

  // ---------------------------------------------------------------- boot: what the title screen offers
  function boot() {
    const r = store.load(); S.loadResult = r;
    S.base = store.peek();
    if (r.ok) {
      S.current = r.save; S.mode = 'continue';
      // Legacy data is persisted by the first normal save, after acquiring ownership.
      if (r.drops?.length) console.warn('[save] dropped on load: ' + r.drops.join(', '));
    } else if (r.reason === 'missing') { S.current = newSave({ now: now() }); S.mode = 'new'; }
    else if (r.reason === 'storage-unavailable') { S.current = newSave({ now: now() }); S.mode = 'unavailable'; }
    else if (r.reason === 'newer-version') { S.current = null; S.mode = 'newer'; }
    else if (r.reason === 'corrupt') { S.current = r.recovery || null; S.mode = r.recovery ? 'recover' : 'new'; if (!r.recovery) S.current = newSave({ now: now() }); }
    acquireWriter().then(() => { if (S.otherTab) askOtherTab(); });
    S.lastMoney = NaN;
    renderTitle();
  }
  async function askOtherTab() {
    if (!title()) return;
    const a = await ask(title(), { title: 'This game is open in another tab.', text: 'Continue here? Saving in the other tab stops; this one carries on from the last save.', buttons: [{ id: 'here', label: 'Continue here', primary: true }, { id: 'cancel', label: 'Leave it there' }] });
    if (a === 'here') { await acquireWriter({ steal: true }); renderTitle(); }
    else { S.otherTab = true; renderTitle(); }
  }
  /** a save with something in it (a new game's first record is not: the title still says Play) */
  const progressed = s => !!s && s.savedAt > 0 && (Object.keys(s.progress.missions).length > 0 || Object.keys(s.progress.unlocks).length > 0 || s.player.money !== 40 || !!s.player.safePosition || s.progress.totalPlaySeconds > 30 || !!s.player.outfitId);
  function renderTitle() {
    const b = el.start; if (!b) return;
    const ready = !b.disabled && !/could not load/i.test(b.textContent || '');
    const hasProgress = S.mode === 'recover' || (S.mode === 'continue' && progressed(S.current));
    if (ready) { const label = S.mode === 'recover' ? 'Recover saved game' : hasProgress ? 'Continue' : 'Play'; if (b.textContent !== label) b.textContent = label; }   // (only on a change: the observer below watches this button)
    if (el.summary) {
      let t = '';
      if (S.mode === 'continue' && hasProgress) t = describeSave(S.current, now());
      else if (S.mode === 'recover') t = `Your last save was damaged. A backup from ${ageText(S.current.savedAt, now()).replace(/^Saved /, '').toLowerCase()} can be restored.`;
      else if (S.mode === 'newer') t = 'Your saved game is from a newer version of Brisbane Streets. Reload to update; it has not been changed.';
      else if (S.mode === 'unavailable') t = 'Saving is unavailable: this browser blocks site storage. You can play, but progress will not be kept.';
      if (S.otherTab && S.mode !== 'unavailable') t += (t ? ' · ' : '') + 'Open in another tab: not saving here.';
      el.summary.textContent = t; el.summary.classList.toggle('hidden', !t || !ready);   // (nothing under the bar while the city loads)
    }
    if (el.newGame) el.newGame.classList.toggle('hidden', !(ready && hasProgress && S.mode !== 'newer'));
    if (el.info) el.info.textContent = S.mode === 'unavailable' ? 'Saving is unavailable in this browser.' : S.mode === 'newer' ? 'A save from a newer version is kept, untouched.' : hasProgress ? `${describeSave(S.current, now())} · ${summarizeSave(S.current)}` : 'No saved game yet. Progress saves itself every half minute while you play, and when you leave.';
    if (el.exportB) el.exportB.disabled = !hasProgress;
  }
  if (el.start && typeof MutationObserver !== 'undefined') new MutationObserver(() => { if (!el.start.disabled && /^play$/i.test(el.start.textContent || '')) renderTitle(); }).observe(el.start, { childList: true, attributes: true, attributeFilter: ['disabled'] });

  // ---------------------------------------------------------------- Play / Continue / Recover
  /** called by main.js as play starts (after the world is ready and the player stands at the spawn). -> notes shown */
  function onPlay() {
    if (S.resetting) return [];
    S.restored = null;
    if (game.isOnline?.() || S.onlinePage) {   // online: your own outfit, the online cash (a first visit starts with the usual $40), the online jobs; nothing of the story restored
      beginOnline();
      S.lastMoney = game.player.money; S.sinceCapture = 0; S.restored = { online: true };
      return [];
    }
    if (S.mode === 'recover' && canWrite()) { const r = store.recover(); if (r.ok) { S.current = r.save; S.base = store.peek(); S.mode = 'continue'; } else { S.mode = 'new'; S.current = newSave({ now: now() }); } }
    if (S.mode === 'newer' || !S.current) { S.current = newSave({ now: now() }); S.restored = { fresh: true }; game.toast?.('Not saving: your saved game is from a newer version.', 5); return []; }
    let notes = [];
    if (S.mode === 'continue') {
      notes = restoreProgress(S.current, game);
      const pos = S.restored?.position;
      const line = pos && pos.how !== 'saved' ? (pos.how === 'nearby' ? "Progress saved. You're back nearby, on foot." : "Progress saved. You're back at City Hall.") : 'Progress restored.';
      game.toast?.([line, ...notes].join(' · '), 4);
    }
    S.lastMoney = game.player.money; S.sinceCapture = 0;
    if (S.mode === 'unavailable') showState('failed', 'Saving unavailable in this browser');
    return notes;
  }

  // ---------------------------------------------------------------- Settings -> Saved game
  function exportSave() {
    if (!S.current) return false;
    if (game.isStarted?.() && !S.onlinePage) captureProgress(S.current, game);   // (online played here: the story save as it is - never the online cash or spot)
    const text = store.exportText(S.current);
    try {
      const blob = new Blob([text], { type: 'application/json' }), url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `brisbane-streets-save-${new Date(now()).toISOString().slice(0, 10)}.json`;
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
      return true;
    } catch { return false; }
  }
  async function importSaveText(text, host = title() || stage()) {
    const r = store.parseImport(text);
    if (!r.ok) {
      const why = r.reason === 'too-large' ? 'The file is too large to be a save.' : r.reason === 'newer-version' ? 'That save is from a newer version of the game.' : 'That file is not a valid Brisbane Streets save' + (r.detail ? ` (${r.detail}).` : '.');
      await ask(host, { title: "Couldn't import that save", text: why, buttons: [{ id: 'ok', label: 'OK', primary: true }] });
      return r;
    }
    const a = await ask(host, { title: 'Replace your saved game with this file?', text: `${r.summary} · ${summarizeSave(r.save)}. Your current save is kept as the backup.`, buttons: [{ id: 'replace', label: 'Replace', primary: true }, { id: 'cancel', label: 'Cancel' }], danger: 'replace' });
    if (a !== 'replace') return { ok: false, reason: 'cancelled' };
    if (!canWrite()) { toast('Continue in this tab before replacing your saved game.', 4); return { ok: false, reason: 'other-tab' }; }
    const w = store.write(r.save, { force: true, expected: S.base });
    if (!w.ok) { await ask(host, { title: "Couldn't import", text: 'The save could not be written: ' + w.reason, buttons: [{ id: 'ok', label: 'OK', primary: true }] }); return w; }
    S.resetting = true; S.current = r.save; S.mode = 'continue'; S.dirty = 0;
    try { storage?.removeItem('brisvegas.npcs.v1'); } catch { /* optional local memories */ }
    reload();
    return { ok: true };
  }
  async function newGame(host = title() || stage()) {
    if (progressed(S.current)) {
      const a = await ask(host, { title: 'Start a new game?', text: 'This replaces your saved progress: cash, missions and unlocks. Graphics, privacy and control settings stay. You can export the current save first.', buttons: [{ id: 'export', label: 'Export save first' }, { id: 'new', label: 'Start new game', primary: true }, { id: 'cancel', label: 'Cancel' }], danger: 'new' });
      if (a === 'export') { exportSave(); return newGame(host); }
      if (a !== 'new') return false;
    }
    if (S.mode !== 'unavailable' && !canWrite()) { toast('Continue in this tab before starting a new game.', 4); return false; }
    const r = store.startNewGame({ now: now(), expected: S.base });
    if (!r.ok && S.mode !== 'unavailable') { await ask(host, { title: "Couldn't start a new game", text: 'The save could not be written: ' + r.reason, buttons: [{ id: 'ok', label: 'OK', primary: true }] }); return false; }
    // a new playthrough does not inherit the people's memories of the old one; the AI service's quota identity stays
    S.resetting = true;   // (main.js: the NPC save on pagehide stays away)
    try { storage?.removeItem('brisvegas.npcs.v1'); } catch { /* */ }
    S.current = r.ok ? r.save : newSave({ now: now() }); S.mode = 'new'; S.dirty = 0;
    reload();
    return true;
  }
  if (el.newGame) el.newGame.addEventListener('click', () => newGame());
  if (el.newB) el.newB.addEventListener('click', () => newGame());
  if (el.exportB) el.exportB.addEventListener('click', () => { if (!exportSave()) toast?.("Couldn't export the save", 3); });
  if (el.importB && el.file) {
    el.importB.addEventListener('click', () => el.file.click());
    el.file.addEventListener('change', async () => {
      const f = el.file.files?.[0]; el.file.value = '';
      if (!f) return;
      if (f.size > LIMITS.fileBytes) { await ask(title() || stage(), { title: "Couldn't import that save", text: 'The file is too large to be a save.', buttons: [{ id: 'ok', label: 'OK', primary: true }] }); return; }
      let text = ''; try { text = await f.text(); } catch { return; }
      importSaveText(text);
    });
  }

  // ---------------------------------------------------------------- the pause menu
  async function saveAndReturnToTitle() {
    for (;;) {
      const r = S.onlinePage || canWrite() ? flush('title') : { ok: false, reason: S.mode === 'unavailable' ? 'storage-unavailable' : 'other-tab' };
      if (r.ok) { S.resetting = true; reload(); return true; }
      const why = r.reason === 'storage-unavailable' ? 'This browser is not letting the game save (site storage is blocked or full).' : r.reason === 'other-tab' ? 'This game continued in another tab, so this tab is not saving.' : 'The save could not be written.';
      const a = await ask(stage(), { title: "Progress couldn't be saved", text: why + ' Leave anyway and lose what changed since the last save?', buttons: [{ id: 'retry', label: 'Try again', primary: true }, { id: 'leave', label: 'Leave without saving' }, { id: 'cancel', label: 'Stay' }], danger: 'leave' });
      if (a === 'leave') { S.resetting = true; S.dirty = 0; reload(); return false; }
      if (a !== 'retry') return false;
    }
  }
  async function returnToCityHall() {
    if ((game.wanted?.() || 0) > 0) { toast('The police are still after you. Lose them first: no shortcuts.', 3.5); return false; }
    const M = game.missions?.(), running = M?.sys?.run?.def;
    const a = await ask(stage(), { title: 'Return to City Hall?', text: "You'll walk out the front doors in King George Square, on foot. Your cash and progress stay." + (running ? ` Your current job (${running.title}) is abandoned.` : ''), buttons: [{ id: 'go', label: 'Return to City Hall', primary: true }, { id: 'cancel', label: 'Cancel' }] });
    if (a !== 'go') return false;
    game.returnToCityHall?.(); game.unpause?.(); markDirty('position');
    return true;
  }
  async function restartMission() {
    const M = game.missions?.(), run = M?.sys?.run; if (!run) return false;
    const a = await ask(stage(), { title: `Restart ${run.def.title}?`, text: 'The job starts again from the beginning. Anything it set up is cleared first.', buttons: [{ id: 'go', label: 'Restart mission', primary: true }, { id: 'cancel', label: 'Cancel' }] });
    if (a !== 'go') return false;
    const ok = game.restartMission ? game.restartMission() : M.sys.restart?.();
    game.unpause?.();
    return !!ok;
  }
  if (el.pauseTitle) el.pauseTitle.addEventListener('click', () => saveAndReturnToTitle());
  if (el.pauseHall) el.pauseHall.addEventListener('click', () => returnToCityHall());
  if (el.pauseRestart) el.pauseRestart.addEventListener('click', () => restartMission());
  /** the pause menu opened: which actions apply, and the status line */
  function onPause() {
    const M = game.missions?.();
    if (el.pauseRestart) el.pauseRestart.hidden = !M?.sys?.run;
    if (el.pauseStatus) el.pauseStatus.textContent = pauseStatusText();
  }

  boot();
  return {
    store, lease, missionStorage, metroStorage,
    onPlay, onPause, tick, flush, markDirty, exportSave, importSaveText, newGame, saveAndReturnToTitle, returnToCityHall, restartMission, renderTitle,
    get mode() { return S.mode; }, get current() { return S.current; }, get writer() { return S.writer; }, get otherTab() { return S.otherTab; },
    get restored() { return S.restored; }, get resetting() { return !!S.resetting; }, get lastResult() { return S.lastResult; }, get loadResult() { return S.loadResult; },
    /** online has been played on this page: saves go to the online record only (C2); (tests) the online record in memory */
    get onlinePage() { return S.onlinePage; }, onlineRecord: () => (S.online ? JSON.parse(JSON.stringify(S.online)) : null),
    state: () => ({ mode: S.mode, writer: S.writer, otherTab: S.otherTab, dirty: S.dirty, revision: S.current?.revision ?? -1, savedAt: S.current?.savedAt ?? 0, lastResult: S.lastResult, restored: S.restored, onlinePage: S.onlinePage }),
    /** (tests) take the writer role in this tab */
    takeOver: () => acquireWriter({ steal: true }),
  };
}
