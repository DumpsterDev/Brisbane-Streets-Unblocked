// Clip mode: the game with nothing on top, for recording social clips (docs/launch/CLIP_MODE.md).
//   ?clip=1        every HUD element, the touch controls, toasts, the mission HUD and subtitles hidden
//   ?clip=subs     the same, but subtitles and the speech captions over people stay
//   &cam=cine      the cinematic follow camera (lower, wider, slower: src/drivecam.js CINE_CAM); &cam=orbit adds a slow orbit
//   &cam=auto      the auto director (src/director_cam.js): cuts between angles by itself - cruising, speeding, a wheelie,
//                  a police chase, a crash, the e-bike crew - for hands-free social clips (2026-10-25)
//   &guide=1       (desktop) the 9:16 framing guide: black bars either side of a 1080x1920-shaped frame, to record a
//                  vertical clip from a PC screen recording (crop to the frame)
// Desktop keys - only on a page opened with a ?clip link (a player on the normal link can never hide the HUD by
// accident, 2026-10-13): Shift+F10 clip mode on / off (the browser's Shift+F10 context menu is swallowed then). While it's on: [ the camera (game / cinematic / cinematic + orbit),
// ] the 9:16 guide, \ subtitles, 9 the auto camera on / back to the normal one. On a phone it only hides: the touch controls are see-through but still work (the
// joystick and buttons are where they always are), so you can play while the phone's screen recorder runs.
// The first-ride welcome and the share card stay away in clip mode (src/firstminute.js).
import { TOUCH } from './device.js';
import { cineCam, CINE_CAM } from './drivecam.js';
import { createDirector } from './director_cam.js';

const BASE_FOV = 62;

/** ?clip / ?cam / ?guide -> the starting state */
export function clipFromQuery(search = (typeof location !== 'undefined' ? location.search : '')) {
  const q = new URLSearchParams(search || '');
  const c = (q.get('clip') || '').toLowerCase();
  const on = q.has('clip') && !/^(0|off|false|no)$/.test(c);
  const cam = (q.get('cam') || '').toLowerCase();
  return {
    on, subs: on && /subs|sub|captions/.test(c),
    mode: cam === 'auto' || cam === 'director' ? 3 : cam === 'orbit' ? 2 : cam === 'cine' || cam === 'cinematic' ? 1 : 0,
    guide: /^(1|on|true|916|9:16)$/i.test(q.get('guide') || ''),
  };
}

/** ctx: { camera, isTyping(), signals() (the auto director's view of the game: src/director_cam.js) } -> the clip mode (window.__game.clip) */
export function createClipMode({ camera = null, isTyping = () => false, signals = null } = {}) {
  const S = clipFromQuery();
  const linked = new URLSearchParams(typeof location !== 'undefined' ? location.search : '').has('clip');   // (a ?clip link: the keys work)
  const root = document.documentElement;
  const cam = { mode: S.mode, yawOff: 0 };
  const director = signals ? createDirector(signals) : null;
  if (!director && cam.mode === 3) cam.mode = 1;
  let guideEl = null, noteEl = null, noteT = 0, ctxMenuUntil = 0;

  function note(text) {                                 // a moment's word when a key changes something (outside the HUD)
    if (!noteEl) { noteEl = document.createElement('div'); noteEl.id = 'clipNote'; document.body.appendChild(noteEl); }
    noteEl.textContent = text; noteEl.classList.add('on');
    clearTimeout(noteT); noteT = setTimeout(() => noteEl.classList.remove('on'), 1600);
  }
  function guide(on) {
    if (on && !guideEl) {
      guideEl = document.createElement('div'); guideEl.id = 'clipGuide'; guideEl.setAttribute('aria-hidden', 'true');
      guideEl.innerHTML = '<i class="l"><span>9:16 · record this window, crop to the frame</span></i><div class="fr"></div><i class="r"><span>1080 × 1920</span></i>';
      document.body.appendChild(guideEl);
    }
    if (guideEl) guideEl.hidden = !on;
  }
  function apply() {
    root.classList.toggle('clip', S.on);
    root.classList.toggle('clip-subs', S.on && S.subs);
    root.classList.toggle('clip-guide', S.on && S.guide && !TOUCH);
    guide(S.on && S.guide && !TOUCH);
    if (camera) {                                       // wider in the cinematic camera, the game's own otherwise
      const want = S.on && cam.mode === 3 ? camera.fov : S.on && cam.mode ? CINE_CAM.fov : BASE_FOV;   // (the director sets its own each shot)
      if (camera.fov !== want && (cam.mode !== 3 || !S.on)) { camera.fov = want; camera.updateProjectionMatrix(); }
    }
  }
  const api = {
    get on() { return S.on; }, get subs() { return S.subs; }, get guide() { return S.guide; }, get camMode() { return cam.mode; },
    set(on) { S.on = !!on; apply(); return S.on; },
    toggle() { return api.set(!S.on); },
    setSubs(v) { S.subs = !!v; apply(); return S.subs; },
    setGuide(v) { S.guide = !!v; apply(); return S.guide; },
    setCam(m) { const n = director ? 4 : 3; cam.mode = ((m | 0) % n + n) % n; if (cam.mode === 3) director.reset(); apply(); return cam.mode; },
    /** per frame from main.js updateCamera: the cinematic adjustments (src/drivecam.js cineCam) or null. Clip mode off:
     *  the game camera (an orbit still in progress unwinds back behind the player first) */
    camera(dt) {
      if (S.on && cam.mode === 3 && director) { const d = director.step(dt); cam.yawOff = d.yawOff; return d; }
      if (S.on) return cineCam(cam, dt);
      const m = cam.mode; cam.mode = 0; const r = cineCam(cam, dt); cam.mode = m; return r;
    },
    get director() { return director; },
    /** the state for tests */
    state: () => ({ on: S.on, subs: S.subs, guide: S.guide, cam: cam.mode }),
  };

  addEventListener('keydown', e => {
    if (linked && e.code === 'F10' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault(); e.stopImmediatePropagation(); ctxMenuUntil = performance.now() + 800;
      if (e.repeat) return;
      api.toggle();
      note(S.on ? 'Clip mode on · Shift+F10 off · [ camera · ] 9:16 guide · \\ subtitles' : 'Clip mode off');
      return;
    }
    // 9 (a ?clip link only; 1 and 2 are the weapon keys): the auto director on - clip mode too if it was off - and 9
    // again back to the normal game camera (the owner, 2026-10-25: "a number to activate it, again for normal view")
    if (linked && e.code === 'Digit9' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && !isTyping() && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) {
      if (S.on && cam.mode === 3) { api.setCam(0); note('Normal camera · 9 for the auto camera'); }
      else { if (!S.on) api.set(true); api.setCam(director ? 3 : 1); note(director ? 'Auto camera on · 9 for the normal camera' : 'Cinematic camera'); }
      e.preventDefault(); e.stopImmediatePropagation(); return;
    }
    if (!S.on || e.repeat || e.ctrlKey || e.altKey || e.metaKey || isTyping() || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
    if (e.code === 'BracketLeft') { api.setCam(cam.mode + 1); note(['Game camera', 'Cinematic camera', 'Cinematic camera + slow orbit', 'Auto director: cuts on its own'][cam.mode]); }
    else if (e.code === 'BracketRight' && !TOUCH) { api.setGuide(!S.guide); note(S.guide ? '9:16 guide on' : '9:16 guide off'); }
    else if (e.code === 'Backslash') { api.setSubs(!S.subs); note(S.subs ? 'Subtitles on' : 'Subtitles off'); }
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
  // (Windows: Shift+F10 is also the keyboard's context-menu key - not over the game we're recording)
  addEventListener('contextmenu', e => { if (performance.now() < ctxMenuUntil) e.preventDefault(); }, true);
  apply();
  return api;
}
