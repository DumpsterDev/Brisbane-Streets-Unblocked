// What kind of device this is, decided once at load (no user-agent sniffing): a touch-primary device (phone, tablet
// without a mouse) gets the on-screen controls (src/touch.js), the phone performance budget (src/graphics.js
// populationFor, downscaled photo textures in src/textures.js) and touch help on the title screen.
// A laptop with a touch screen has a fine primary pointer (mouse / trackpad): it stays a desktop.
// ?touch=1 / ?touch=0 forces it either way (testing on a desktop, or a tablet with a keyboard and mouse).
import { LoadCrumb } from './loadcrumb.js';
function detect(env = globalThis) {
  try {
    const q = /[?&]touch=([01])\b/.exec(env.location?.search || '');
    if (q) return q[1] === '1';
    const coarse = !!env.matchMedia?.('(pointer: coarse)').matches;
    const points = env.navigator?.maxTouchPoints || 0;
    return coarse && points > 0;
  } catch { return false; }
}
export const TOUCH = detect();
// iPhone: no Fullscreen API at all (iPad has the webkit one); Android Chrome has the standard one
export const CAN_FULLSCREEN = (() => {
  try { return !!(document.fullscreenEnabled || document.webkitFullscreenEnabled); } catch { return false; }
})();
export const SPEECH_INPUT = typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
if (TOUCH && typeof document !== 'undefined') document.documentElement.classList.add('touch');
export { detect as detectTouch };

// iPhone / iPad (every iOS browser is Safari's engine underneath): iOS closes a tab whose TOTAL memory (JS + the
// graphics memory of textures and buffers) passes a limit far below Android's - "Can't open this page" in Chrome on
// iPhone, 2026-10-07, right after loading. Detected from the user agent on purpose: it is the engine's memory policy,
// not a feature we can test for. (iPadOS reports a Mac: a Mac with a touch screen is an iPad.)
export const IOS = (() => {
  try { const n = navigator; return /iP(hone|ad|od)/.test(n.userAgent) || (n.platform === 'MacIntel' && n.maxTouchPoints > 1); }
  catch { return false; }
})();
// The load safety net: src/launch.js and main.js write the stage this tab reached (src/loadcrumb.js, per tab) and remove
// it when Play is ready / the page closes. Still there at the next visit = the last load stopped without a clean exit
// (probably closed for memory; not proven): this visit goes Lite.
export const LAST_LOAD_DIED = LoadCrumb.died;
try { if (LAST_LOAD_DIED) localStorage.setItem('bs.lite', '1'); } catch { /* no storage */ }
// An app's own browser on a phone (Instagram, Facebook, TikTok, Snapchat web views): it shares the app's memory and is
// closed sooner than a browser tab - 23.5% of Instagram visits reached Play, 2026-10-18. Lite, and Low at most
// (src/graphics.js DEVICE_MAX). src/inapp.js has the full detection and the "open in Safari" bar.
export const IN_APP_BROWSER = (() => {
  try { return TOUCH && /\bInstagram\b|FBAN\/|FBAV\/|FB_IAB\/|FBIOS|musical_ly|BytedanceWebview|\bSnapchat\b/i.test(navigator.userAgent || ''); }
  catch { return false; }
})();
// Lite: the smallest memory footprint - iOS always, an in-app browser, any phone whose last load died, or ?lite=1 (testing). Screen
// sharpness x1, 512 px photo textures, a smaller crowd (src/main.js, src/graphics.js populationFor).
export const LITE = (() => {
  try {
    const q = /[?&]lite=([01])\b/.exec(location.search || '');
    if (q) return q[1] === '1';
    return IOS || IN_APP_BROWSER || (TOUCH && localStorage.getItem('bs.lite') === '1');   // (iOS: always, touch reported or not)
  } catch { return IOS; }
})();
if (LITE && typeof document !== 'undefined') document.documentElement.classList.add('lite');

// How much of the city a device gets (measured on Safari's engine, 2026-10-07: the full city is ~3.2 GB at its peak
// and 1.9 GB in play; an iPhone tab dies at roughly 1.5 GB). Vegetation is 60% of all vertices and the photo textures
// a third of the texture memory, so those scale first. ?detail=0.35 forces the iPhone budget anywhere (testing).
//   foliage   leaf cards per crown, palm fronds, shrub detail (1 = everything)
//   photoTex  longest side of the road / wall photo textures and the model atlases (Infinity = as shipped)
//   sky       width of the sky picture (4096 as shipped)
export const DETAIL = (() => {
  const q = /[?&]detail=([0-9.]+)/.exec(typeof location !== 'undefined' ? location.search : '');
  const f = q ? Math.max(0.1, Math.min(1, +q[1])) : LITE ? 0.4 : TOUCH ? 0.7 : 1;
  return Object.freeze({ foliage: f, photoTex: f < 0.5 ? 512 : f < 1 ? 1024 : Infinity, sky: f < 0.5 ? 1024 : f < 1 ? 2048 : 4096 });
})();

// ---------------------------------------------------------------- landscape on a phone held upright
// iPhone has no Fullscreen API and no screen.orientation.lock(): held upright, its viewport stays portrait. So the game
// turns itself. Everything in play sits in #stage (index.html; what play adds at runtime - the touch controls, the
// missions' UI, effects - goes in through stageEl()). In portrait the stage is innerHeight wide and innerWidth tall and
// turned a quarter turn clockwise (style.css html.rotated), so the game's left edge lies along the physical top: the
// notch on the game's left, as iOS's landscapeLeft - the way a phone is turned for a game. The renderer, the camera
// and the HUD's screen-space sums use the game's own size (view.w x view.h); touches arrive in physical coordinates
// and go through stagePoint(). The title screen stays outside the stage, upright, and so does the talk box
// (src/agentlink.js): upright over the turned game, so the keyboard works as normal. In landscape, or after a
// successful orientation lock (Android: requestLandscape), there is no transform at all - the layout as before.
const changes = [];
export const view = {
  rotated: false,
  w: globalThis.innerWidth || 1280, h: globalThis.innerHeight || 720,   // the game's size in CSS px
  size() { return [this.w, this.h]; },
  /** read the viewport: the stage's size and turn, the game's size; the listeners told when any of it changed */
  update() {
    const iw = globalThis.innerWidth || 0, ih = globalThis.innerHeight || 0;
    if (!iw || !ih) return false;
    const rot = TOUCH && ih > iw, w = rot ? ih : iw, h = rot ? iw : ih;
    const changed = rot !== this.rotated || w !== this.w || h !== this.h;
    this.rotated = rot; this.w = w; this.h = h;
    const d = globalThis.document, st = d?.getElementById?.('stage');
    d?.documentElement?.classList.toggle('rotated', rot);
    if (st && TOUCH) {                       // (exact pixels: 100dvh and innerHeight can differ on iOS)
      st.style.width = w + 'px'; st.style.height = h + 'px';
      st.style.setProperty('--gw', w + 'px'); st.style.setProperty('--gh', h + 'px');
      st.style.setProperty('--k', h <= 340 ? '.86' : h >= 560 && w >= 900 ? '1.2' : '1');   // (the controls' scale: short phones, tablets)
    }
    if (changed) for (const f of changes) { try { f(this); } catch (err) { console.warn('view', err); } }
    return changed;
  },
  onChange(fn) { changes.push(fn); return () => { const i = changes.indexOf(fn); if (i >= 0) changes.splice(i, 1); }; },
};
/** a pointer's client position -> the game's own coordinates (the stage's frame; the same point when not turned) */
export function stagePoint(clientX, clientY, out = { x: 0, y: 0 }) {
  if (view.rotated) { out.x = clientY; out.y = view.h - clientX; } else { out.x = clientX; out.y = clientY; }
  return out;
}
/** where in-game UI made at runtime goes: #stage (it turns with the game), else the body */
export function stageEl() {
  const d = globalThis.document;
  return (d?.getElementById?.('stage')) || d?.body || null;
}
/** the Play tap (inside the gesture: the only time a page may ask): full screen where there is one (Android), then a
 *  landscape lock -> locked? Both failures are swallowed (an iPhone has neither: the stage turns instead). */
export function requestLandscape() {
  if (!TOUCH || typeof document === 'undefined') return Promise.resolve(false);
  let p = Promise.resolve();
  try {
    const d = document, el = d.documentElement, req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (req && !(d.fullscreenElement || d.webkitFullscreenElement)) p = Promise.resolve(req.call(el, { navigationUI: 'hide' })).catch(() => {});
  } catch { /* no full screen here */ }
  return p.then(() => { const o = globalThis.screen?.orientation; if (!o || typeof o.lock !== 'function') throw new Error('no lock'); return o.lock('landscape'); })
    .then(() => true, () => false);
}
if (typeof window !== 'undefined' && typeof document !== 'undefined' && typeof addEventListener === 'function') {
  const bump = () => view.update();
  addEventListener('resize', bump);
  // (iOS reports the old size for a moment after a turn: look again shortly)
  addEventListener('orientationchange', () => { bump(); setTimeout(bump, 150); setTimeout(bump, 500); });
  window.visualViewport?.addEventListener('resize', bump);
  try { matchMedia('(orientation: portrait)').addEventListener('change', () => { bump(); setTimeout(bump, 150); }); } catch { /* old browser */ }
  bump();
}
