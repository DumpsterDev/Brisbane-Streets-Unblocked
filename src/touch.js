// On-screen controls for phones and tablets (only made when src/device.js says the device is touch-primary).
// Every control works by sending the game the same keyboard events a keyboard would (KeyboardEvent on window, with the
// same `code`): src/main.js, the missions (src/missions/index.js, capture listeners), the e-bikes (src/delivery.js) and
// everything else that reads keys or the shared `keys` table works unchanged. The look area turns the camera the way
// the mouse does (cam.yaw / cam.pitch); the joystick also hands an analog direction to main.js for walking (axis).
//
//   left half      floating joystick: W A S D (and Shift = sprint when pushed to the rim)
//   right half     drag: look; two fingers: camera distance
//   right buttons  contextual: on foot / driving / riding (see BUTTONS)
//   top left       Map (M), Missions (J), first-person view (`), More (the rest), Pause (Esc), next to the minimap
//
// A phone held upright: the game turns itself (src/device.js view: #stage a quarter turn clockwise), the controls
// turn with it, and every touch comes through stagePoint() into the game's own frame.
import { SPEECH_INPUT, CAN_FULLSCREEN, stagePoint, stageEl, view } from './device.js';

const KEYNAME = { Space: ' ', Escape: 'Escape', ShiftLeft: 'Shift', ControlLeft: 'Control', Enter: 'Enter' };
const keyOf = code => KEYNAME[code] || (code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : code);
/** the game's own keyboard path: keydown / keyup on window, as a keyboard sends them */
export function sendKey(code, down) {
  dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: keyOf(code), bubbles: true, cancelable: true }));
}
const tapKey = code => { sendKey(code, true); sendKey(code, false); };

// white line icons (24 px box), drawn with currentColor
const I = {
  punch: '<path d="M7 11V7.5a1.5 1.5 0 0 1 3 0V11m0-4a1.5 1.5 0 0 1 3 0v4m0-3a1.5 1.5 0 0 1 3 0v3m0-1.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-1a6 6 0 0 1-5.6-3.9L5 13.5a1.6 1.6 0 0 1 2.8-1.4L9 14"/>',
  jump: '<path d="M12 20V5m-6 6 6-6 6 6"/>',
  sprint: '<path d="M5 6l6 6-6 6M13 6l6 6-6 6"/>',
  use: '<path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11m0-3.5a1.5 1.5 0 0 1 3 0V11m0-2a1.5 1.5 0 0 1 3 0v5a7 7 0 0 1-7 7h-.5a6 6 0 0 1-5-2.7L3.6 14a1.5 1.5 0 0 1 2.4-1.8L9 15"/>',
  talk: '<path d="M4 5h16v11H9l-5 4z"/>',
  mic: '<path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4"/>',
  kick: '<path d="M9 3v9l-4 5h8l3-3h4v-3l-6-1V3z"/>',
  block: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/>',
  dodge: '<path d="M4 16c4-8 10-10 16-8m0 0-4-3m4 3-3 4"/>',
  brake: '<circle cx="12" cy="12" r="8"/><path d="M10 8v8m0-8h3a2.5 2.5 0 0 1 0 5h-3"/>',
  horn: '<path d="M4 10v4h4l6 4V6l-6 4zM17 9a4 4 0 0 1 0 6"/>',
  radio: '<path d="M5 9h14v10H5zM8 9l9-4M9 14h.01M15 12v4"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0"/>',
  give: '<path d="M12 3v18M16 7H10a2.5 2.5 0 0 0 0 5h4a2.5 2.5 0 0 1 0 5H8"/>',
  call: '<path d="M5 4h4l2 5-3 2a11 11 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14"/>',
  jobs: '<path d="M12 3l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.3 6.8 19.1l1-5.8-4.3-4.1 5.9-.8z"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>',
  hover: '<path d="M4 9h16M7 9V6h10v3M7 12l-1 8M12 12v8M17 12l1 8"/>',
  taxi: '<path d="M4 16v-4l2-4h12l2 4v4zM9 8V5h6v3M4 16v2h3v-2M17 16v2h3v-2"/><circle cx="8" cy="13" r="1"/><circle cx="16" cy="13" r="1"/>',
  siren: '<path d="M7 18v-6a5 5 0 0 1 10 0v6M5 18h14v2H5zM12 3v2M4.5 6l1.4 1.4M19.5 6l-1.4 1.4"/>',
  wheelie: '<circle cx="6" cy="17" r="3.5"/><circle cx="17" cy="9" r="3.5"/><path d="M6 17l5-3 6-5M11 14l-2-6h3"/>',
  weapon: '<path d="M5 19l9-9m0 0 3-6 3 3-6 3M8 13l3 3"/>',
  wdrop: '<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>',
  guard: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/><path d="M8.5 12.5c1.2-1.4 5.8-1.4 7 0M9.5 15c.8.8 4.2.8 5 0"/>',
};
const svg = k => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${I[k]}</svg>`;
// [id, label, key code, hold?, contexts, size class, icon]
// hold: keydown on touch, keyup on release (punch wind-up, guard, jump / handbrake, horn, sprint, push-to-talk);
// otherwise a tap. "when" ones (E, Talk, Give, 000) only show while the game offers them (its prompt: "E — steal this
// car", "T — talk to Shazza", "G — give him $2", "P — call Triple Zero"), and E always in a car or on a ride.
// Laid out in two arcs round the right thumb (style.css, 2026-10-08): attack / brake / bell 79 px in the corner, the
// everyday moves 58 px on the inner arc, the occasional and the offered ones ("when") 50 px on the outer arc.
const BUTTONS = [
  ['punch', 'Punch', 'KeyF', true, 'foot', 'xl', 'punch'],
  ['jump', 'Jump', 'Space', true, 'foot', 'l', 'jump'],
  ['sprint', 'Sprint', 'ShiftLeft', true, 'ride', 'l', 'sprint'],   // (on foot the joystick pushed to the rim sprints - the owner, 2026-10-28: the weapon wheel in its place)
  ['weapons', 'Weapons', '', false, 'foot', 'l', 'weapon'],
  ['use', 'Use', 'KeyE', false, 'foot drive ride seat rail', 'm', 'use'],
  ['talk', 'Talk', 'KeyT', false, 'foot', 'm', 'talk'],
  ['mic', 'Say', 'KeyU', true, 'foot', 'm', 'mic'],
  ['kick', 'Kick', 'KeyZ', false, 'foot', 'l', 'kick'],
  ['block', 'Block', 'KeyQ', true, 'foot', 'l', 'block'],
  ['dodge', 'Dodge', 'ControlLeft', false, 'foot', 'm', 'dodge'],
  ['give', '$2', 'KeyG', false, 'foot', 'm', 'give'],
  ['call', '000', 'KeyP', false, 'foot', 'm', 'call'],
  ['taxi', 'Taxi', 'KeyJ', false, 'foot', 'l', 'taxi'],            // (online, a vacant cab of the room's coming your way: hail it - src/taxis.js playerHail; only then)
  ['brake', 'Brake', 'Space', true, 'drive', 'xl', 'brake'],
  ['horn', 'Horn', 'KeyH', true, 'drive', 'l', 'horn'],
  ['radio', 'Radio', 'KeyR', false, 'drive seat', 'l', 'radio'],
  ['hover', 'Hover', 'KeyF', false, 'drive', 'xl', 'hover'],        // (the Metro: up / down - only in the Metro: busjack.js HOVER_KEY)
  ['siren', 'Siren', 'KeyY', false, 'drive', 'l', 'siren'],          // (a stolen QPS car only: lights and siren on / off, crime.js toggleSiren)
  ['guard', 'Shoo', 'KeyI', true, 'foot', 'xl', 'guard'],            // (SHOO, held: food in your hand / the pie thief about - wave the bin chickens off, standing still, src/wildlife/food.js; lit as one lunges)
  ['weapon', 'Throw', 'Digit1', true, 'foot', 'l', 'weapon'],      // (only while you hold a weapon, HELD: winds it up, let go throws / swings, src/weapons.js)
  ['wdrop', 'Drop', 'Digit2', false, 'foot', 'm', 'wdrop'],          // (and put it down)
  ['bell', 'Bell', 'KeyQ', false, 'ride', 'xl', 'bell'],
  ['wheelie', 'Wheelie', 'Space', true, 'ride', 'l', 'wheelie'],   // (held: the front up - a wheelie on an e-bike, a manual on a Lime, src/wheelie.js)
];
const WHEN = { use: /(^|\s)E —/, talk: /(^|\s)T —/, mic: /(^|\s)T —/, give: /(^|\s)G —/, call: /(^|\s)P —/ };
// the More menu: [label, code, contexts]
const MORE = [
  ['Call 000', 'KeyP'], ['Give $2', 'KeyG'], ['Outfit', 'KeyC'], ['Shove', 'KeyR', 'foot'], ['Helmet', 'KeyH', 'foot ride'], ['Bus doors', 'KeyB'],
  ['Indicate ◀', 'KeyZ', 'drive'], ['Indicate ▶', 'KeyX', 'drive'], ['Skip to night', 'KeyN'], ['Abandon (×2)', 'KeyX', 'foot ride'],
];

/**
 * ctx: { cam, player, isStarted(), isPaused(), setPaused(on), typing(), bigMapOpen(), dead(), sfx }
 * -> { axis: { active, x, y, mag } (x right, y forward, -1..1), releaseAll(), el }
 */
export function createTouchControls(ctx) {
  const root = document.createElement('div');
  root.id = 'touchui';
  root.className = 'off';
  root.innerHTML = `
    <div class="tz tz-move"></div><div class="tz tz-look"></div>
    <div class="joy rest"><div class="joy-knob"></div></div>
    <div class="tb-top">
      <button type="button" class="tb t" data-key="KeyM" aria-label="Map">${svg('map')}</button>
      <button type="button" class="tb t" data-key="KeyJ" aria-label="Missions">${svg('jobs')}</button>
      <button type="button" class="tb t b-pov" data-key="Backquote" aria-label="First-person view" aria-pressed="false">${svg('eye')}</button>
      <button type="button" class="tb t b-wheel" data-wheel aria-label="Weapons">${svg('weapon')}</button>
      <button type="button" class="tb t" data-more aria-label="More actions">${svg('more')}</button>
      <button type="button" class="tb t" data-key="Escape" aria-label="Pause">${svg('pause')}</button>
    </div>
    <div class="tb-act">${BUTTONS.filter(b => b[0] !== 'mic' || SPEECH_INPUT).map(([id, label, code, hold, cx, size, icon]) =>
      `<button type="button" class="tb ${size} b-${id}" data-key="${code}"${hold ? ' data-hold' : ''}${id === 'weapons' ? ' data-wheel' : ''}${WHEN[id] ? ' data-when' : ''} data-show="${cx}" aria-label="${label}">${svg(icon)}<span class="lb">${label}</span></button>`).join('')}</div>
    <div class="tb-more hidden" role="menu">${MORE.map(([label, code, cx]) => `<button type="button" class="tb s" data-key="${code}" data-show="${cx || 'foot drive ride'}">${label}</button>`).join('')}
      <button type="button" class="tb s" data-zoom="-1">Camera closer</button><button type="button" class="tb s" data-zoom="1">Camera further</button>
      ${CAN_FULLSCREEN ? '<button type="button" class="tb s" data-fs>Full screen</button>' : ''}
    </div>`;
  stageEl().appendChild(root);                 // (in #stage: it turns with the game on a phone held upright)

  const $ = s => root.querySelector(s);
  const joy = $('.joy'), knob = $('.joy-knob'), more = $('.tb-more');
  const axis = { active: false, x: 0, y: 0, mag: 0 };
  const held = new Map();           // code -> count of things holding it down (joystick, buttons)
  const press = code => { const n = held.get(code) || 0; held.set(code, n + 1); if (!n) sendKey(code, true); };
  const lift = code => { const n = held.get(code) || 0; if (!n) return; if (n === 1) { held.delete(code); sendKey(code, false); } else held.set(code, n - 1); };
  const active = new Map();         // pointerId -> { kind: 'joy' | 'look' | 'btn', ... }

  // ---------------------------------------------------------------- joystick (left half)
  const R = 50;                     // px the knob travels from the centre (the base is 122 px, the knob 54)
  // at rest it waits bottom left (dimmed); a touch anywhere in the left half brings it under the thumb
  const restAt = () => {
    const cs = getComputedStyle(joy);
    joy.style.left = ''; joy.style.top = '';
    return cs;
  };
  const joyKeys = new Set();
  function setJoyKeys(want) {
    for (const k of joyKeys) if (!want.has(k)) { joyKeys.delete(k); lift(k); }
    for (const k of want) if (!joyKeys.has(k)) { joyKeys.add(k); press(k); }
  }
  function joyUpdate(p) {
    let dx = p.x - p.ox, dy = p.y - p.oy;
    const d = Math.hypot(dx, dy);
    if (d > R) { dx *= R / d; dy *= R / d; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    axis.x = dx / R; axis.y = -dy / R; axis.mag = Math.min(1, d / R); axis.active = true;
    const want = new Set(), t = 0.33;
    if (axis.y > t) want.add('KeyW'); else if (axis.y < -t) want.add('KeyS');
    if (axis.x > t) want.add('KeyD'); else if (axis.x < -t) want.add('KeyA');
    if (axis.mag > 0.86 && !ctx.player.driving) want.add('ShiftLeft');    // pushed to the rim: sprint (or boost)
    setJoyKeys(want);
  }
  function joyEnd() {
    axis.active = false; axis.x = axis.y = axis.mag = 0;
    joy.classList.add('rest'); restAt(); knob.style.transform = '';
    setJoyKeys(new Set());
  }

  // ---------------------------------------------------------------- look (right half)
  const LOOK_X = 0.0062, LOOK_Y = 0.0048;    // radians per CSS pixel (the mouse: 0.0026 / 0.0022 per device pixel)
  function lookMove(p, q) {
    const looks = [...active.values()].filter(a => a.kind === 'look');
    if (looks.length >= 2) {              // two fingers: pinch the camera in / out
      const [a, b] = looks, d = Math.hypot(a.x - b.x, a.y - b.y);
      if (p.pinch && !ctx.povActive?.()) ctx.cam.dist = Math.max(2.5, Math.min(12, ctx.cam.dist - (d - p.pinch) * 0.02));   // (first person, main.js POV: no follow camera to pull in - it would come back at a distance you never saw set)
      for (const l of looks) l.pinch = d;
      return;
    }
    p.pinch = 0;
    const dx = q.x - p.x, dy = q.y - p.y;
    ctx.cam.yaw -= dx * LOOK_X; ctx.cam.lookIdle = 0;   // (driving / riding: the camera holds where you look - src/drivecam.js)
    ctx.cam.pitch = Math.max(ctx.cam.pitchMin ?? -0.35, Math.min(1.2, ctx.cam.pitch + dy * LOOK_Y));   // (pitchMin: further up in first person, main.js POV)
    if (dx || dy) ctx.cam.lookIdle = 0;   // (driving: the camera holds where you look - src/drivecam.js)
  }

  // ---------------------------------------------------------------- pointers
  const zoneMove = $('.tz-move'), zoneLook = $('.tz-look');
  const TAP_MS = 350, TAP_PX = 12;   // (a tap, not a drag: passed on to a name tag under the zone - tapThrough)
  function down(e) {
    if (e.pointerType === 'mouse' && !ctx.allowMouse) return;
    const t = e.target.closest('.tz, .tb');
    if (!t) return;
    e.preventDefault();                 // (no compatibility mouse events: no pointer lock, no LMB punch from main.js)
    try { t.setPointerCapture(e.pointerId); } catch { /* gone */ }
    const q = stagePoint(e.clientX, e.clientY);   // (the game's frame: turned on a phone held upright, src/device.js)
    if (t === zoneMove && root.dataset.ctx !== 'seat') {   // (a passenger online: nothing to walk - the left thumb looks round, as the right)
      if ([...active.values()].some(a => a.kind === 'joy')) { active.set(e.pointerId, { kind: 'tap', cx: e.clientX, cy: e.clientY, t0: performance.now() }); return; }   // (a second thumb on the move side: no second stick - but a tap there can still be for a name tag: tapThrough)
      // the stick appears under your thumb (kept clear of the screen's edges)
      const ox = Math.max(64, Math.min(view.w * 0.45 - 40, q.x)), oy = Math.max(70, Math.min(view.h - 64, q.y));
      const p = { kind: 'joy', ox, oy, x: q.x, y: q.y, cx: e.clientX, cy: e.clientY, t0: performance.now() };
      active.set(e.pointerId, p);
      joy.style.left = ox + 'px'; joy.style.top = oy + 'px'; joy.classList.remove('rest');
      joyUpdate(p);
    } else if (t === zoneLook || t === zoneMove) {
      active.set(e.pointerId, { kind: 'look', x: q.x, y: q.y, pinch: 0, cx: e.clientX, cy: e.clientY, t0: performance.now() });
    } else {
      t.classList.add('on');
      const code = t.dataset.key;
      active.set(e.pointerId, { kind: 'btn', el: t, code, hold: t.hasAttribute('data-hold') });
      if (code && t.hasAttribute('data-hold')) press(code);
    }
  }
  function move(e) {
    const p = active.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    const q = stagePoint(e.clientX, e.clientY);
    if (p.kind === 'joy') { p.x = q.x; p.y = q.y; joyUpdate(p); }
    else if (p.kind === 'look') { lookMove(p, q); p.x = q.x; p.y = q.y; }
    // (SHOO is held only while the thumb stays on it: sliding off lets go, as a pointerleave would - the button holds the capture)
    else if (p.kind === 'btn' && p.hold && p.el === guardBtn) { const r = p.el.getBoundingClientRect(); if (e.clientX < r.left - 10 || e.clientX > r.right + 10 || e.clientY < r.top - 10 || e.clientY > r.bottom + 10) up(e, true); }
  }
  function up(e, cancelled = false) {
    const p = active.get(e.pointerId);
    if (!p) return;
    active.delete(e.pointerId);
    if (!cancelled && (p.kind === 'joy' || p.kind === 'look' || p.kind === 'tap') && performance.now() - p.t0 < TAP_MS && Math.hypot(e.clientX - p.cx, e.clientY - p.cy) < TAP_PX) tapThrough(e.clientX, e.clientY);
    if (p.kind === 'joy') joyEnd();
    else if (p.kind === 'btn') {
      p.el.classList.remove('on');
      if (p.hold) { if (p.code) lift(p.code); }
      // a tap acts on release (pointerup is a user gesture on iOS: the talk box's keyboard, the radio, full screen)
      else if (!cancelled) tap(p.el);
    }
  }
  /** a tap (no drag) on a look / move zone: passed on to what lies under the zone there, when that asks for it
   *  ([data-tapthrough]: an online player's name tag and the speaker icon over their head - src/multiplayer/online.js,
   *  voice.js; the zones cover the whole screen, so those were dead on a phone: pt-mod 2026-10-29) */
  function tapThrough(x, y) {
    let els; try { els = document.elementsFromPoint(x, y); } catch { return; }
    for (const el of els) {
      if (el.closest?.('#touchui')) continue;
      if (el.closest?.('[data-tapthrough]')) { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })); return; }   // (the innermost: the speaker icon in a tag before the tag)
    }
  }
  function tap(el) {
    if (el.hasAttribute('data-more')) { more.classList.toggle('hidden'); return; }
    if (el.hasAttribute('data-wheel')) { ctx.weaponWheel?.(); return; }   // (the weapon wheel: tap a slot, src/weapons.js)
    if (el.dataset.zoom) { if (!ctx.povActive?.()) ctx.cam.dist = Math.max(2.5, Math.min(12, ctx.cam.dist + 1.5 * el.dataset.zoom)); return; }   // (first person: nothing to zoom - the buttons are hidden then too, sync)
    if (el.hasAttribute('data-fs')) { toggleFullscreen(); return; }
    if (el.closest('.tb-more')) more.classList.add('hidden');
    const code = el.dataset.key;
    if (!code) return;
    if (code === 'Escape' && ctx.isPaused()) { ctx.setPaused(false); return; }   // (the Esc menu has its own Resume too)
    tapKey(code);
    if (code === 'KeyT') focusTalk();   // the T key opened the talk box: focus it now, inside this tap, so iOS shows the keyboard
  }
  root.addEventListener('pointerdown', down, { passive: false });
  root.addEventListener('pointermove', move, { passive: false });
  root.addEventListener('pointerup', e => up(e), { passive: false });
  root.addEventListener('pointercancel', e => up(e, true));
  root.addEventListener('lostpointercapture', e => up(e, true));
  // no long-press menu, text selection or iOS magnifier on the controls; no pinch-zoom of the page anywhere in play
  root.addEventListener('contextmenu', e => e.preventDefault());
  root.addEventListener('touchstart', e => { if (e.target.closest('.tz, .tb')) e.preventDefault(); }, { passive: false });
  for (const g of ['gesturestart', 'gesturechange']) document.addEventListener(g, e => { if (ctx.isStarted()) e.preventDefault(); }, { passive: false });
  // the big map closes with a tap (it's M on a keyboard)
  document.getElementById('bigmap')?.addEventListener('click', () => { if (ctx.bigMapOpen()) tapKey('KeyM'); });

  function releaseAll() {
    for (const [, p] of active) if (p.kind === 'btn') p.el.classList.remove('on');
    active.clear();
    joyEnd();
    for (const code of [...held.keys()]) { held.set(code, 1); lift(code); }
    more.classList.add('hidden');
  }

  // ---------------------------------------------------------------- the talk box on a phone
  function talkBox() { return document.getElementById('talkbox'); }
  function focusTalk() {
    const box = talkBox(), input = box?.querySelector('input');
    if (input && box.style.display !== 'none') { input.focus(); placeTalk(); }
  }
  // iOS keeps the layout viewport when the keyboard opens (a fixed box at bottom:18% ends up under it): sit the box
  // just above the keyboard, in the visual viewport
  function placeTalk() {
    const box = talkBox();
    if (!box || box.style.display === 'none') return;
    const vv = window.visualViewport;
    const h = vv ? vv.height : innerHeight, top = vv ? vv.offsetTop : 0;
    const bh = box.offsetHeight || 80;
    box.style.bottom = 'auto';
    box.style.top = Math.max(top + 6, top + h - bh - 10) + 'px';
  }
  window.visualViewport?.addEventListener('resize', placeTalk);
  window.visualViewport?.addEventListener('scroll', placeTalk);
  // (iOS scrolls the page up to the focused input; put it back once the keyboard goes)
  document.addEventListener('focusout', e => { if (e.target?.id === 'talkinput') setTimeout(() => { if (document.activeElement?.tagName !== 'INPUT') scrollTo(0, 0); }, 60); });

  // ---------------------------------------------------------------- full screen (Android; never on iPhone)
  async function toggleFullscreen() {
    const d = document, el = d.documentElement;
    try {
      if (d.fullscreenElement || d.webkitFullscreenElement) await (d.exitFullscreen || d.webkitExitFullscreen).call(d);
      else { await (el.requestFullscreen || el.webkitRequestFullscreen).call(el, { navigationUI: 'hide' }); await screen.orientation?.lock?.('landscape').catch(() => {}); }
    } catch { /* not allowed here */ }
  }

  // ---------------------------------------------------------------- audio: iOS needs the context resumed in a gesture
  // (a phone call, Siri, or the tab coming back leaves it 'interrupted' / 'suspended': the next tap brings it back)
  const wake = () => { const c = ctx.sfx?.ctx; if (c && c.state !== 'running' && !document.hidden && ctx.isStarted() && !ctx.isPaused()) c.resume().catch(() => {}); };
  document.addEventListener('touchend', wake, { capture: true, passive: true });
  document.addEventListener('pointerup', wake, { capture: true, passive: true });

  // ---------------------------------------------------------------- state: context, typing, paused
  let lastCtx = '';
  function sync() {
    const started = ctx.isStarted();
    const typing = !!ctx.typing();
    const off = !started || typing || ctx.dead();
    if (root.classList.contains('off') !== off) { root.classList.toggle('off', off); if (off) releaseAll(); }
    root.classList.toggle('paused', !!ctx.isPaused());
    root.classList.toggle('map', !!ctx.bigMapOpen());
    const cx = ctx.player.driving ? 'drive' : ctx.player.seated ? 'seat' : ctx.player.riding ? 'ride' : ctx.player.onTrain ? 'rail' : 'foot';   // (seat: a passenger online - out, the radio; rail: aboard a city train - Use (step off, sit, skip), the stick walks the aisle)
    if (cx !== lastCtx) { lastCtx = cx; root.dataset.ctx = cx; releaseAll(); }
    const metro = ctx.player.driving?.type === 'metro';                 // (the Metro: its HOVER button)
    if (metro !== (root.dataset.metro === '1')) { if (metro) root.dataset.metro = '1'; else delete root.dataset.metro; }
    const cab = cx === 'foot' && !!ctx.cab?.();                        // (online: a cab coming your way - its TAXI button)
    if (cab !== (root.dataset.cab === '1')) { if (cab) root.dataset.cab = '1'; else delete root.dataset.cab; }
    const cop = !!ctx.player.driving?.police, wail = cop && !!ctx.player.driving.sirenOn;   // (a QPS car: its SIREN button, lit while on)
    if (cop !== (root.dataset.police === '1')) { if (cop) root.dataset.police = '1'; else delete root.dataset.police; }
    if (sirenBtn && sirenBtn.classList.contains('lit') !== wail) sirenBtn.classList.toggle('lit', wail);
    const pv = !!ctx.pov?.();                                          // (the eye button: lit while first person is chosen)
    if (povBtn && povBtn.classList.contains('lit') !== pv) { povBtn.classList.toggle('lit', pv); povBtn.setAttribute('aria-pressed', pv ? 'true' : 'false'); }   // (a toggle: said so to a screen reader too)
    const pa = !!ctx.povActive?.();                                    // (first person applied: no Camera closer / further - style.css)
    if (pa !== (root.dataset.pov === '1')) { if (pa) root.dataset.pov = '1'; else delete root.dataset.pov; }
    const F = ctx.food?.(), food = !!F?.offered && cx === 'foot', alert = food && !!F.alert;   // (the SHOO button: food in hand, lit as a bin chicken lunges)
    if (food !== (root.dataset.food === '1')) { if (food) { root.dataset.food = '1'; guardBtn?.classList.add('fresh'); clearTimeout(guardBtn?.__fresh); if (guardBtn) guardBtn.__fresh = setTimeout(() => guardBtn.classList.remove('fresh'), 1500); } else delete root.dataset.food; }
    if (guardBtn && guardBtn.classList.contains('lit') !== alert) guardBtn.classList.toggle('lit', alert);
    const wv = cx === 'foot' ? (ctx.weapon?.() || '') : '';           // (a weapon in hand: its Throw / Swing and Drop buttons)
    if ((root.dataset.weapon || '') !== wv) { if (wv) root.dataset.weapon = wv; else delete root.dataset.weapon; if (weaponLb && wv) weaponLb.textContent = wv; }
    const wd = cx === 'foot' && !!ctx.weaponDrop?.();                    // (Drop: a bat / boomerang equipped)
    if (wd !== (root.dataset.wdrop === '1')) { if (wd) root.dataset.wdrop = '1'; else delete root.dataset.wdrop; }
    if (!off) offers(cx);
    if (typing) placeTalk();
  }
  // what the game offers right now (its prompt line and the missions' one): which "when" buttons show, and E's label
  const promptEl = document.getElementById('prompt');
  const shown = id => root.querySelector('.b-' + id);
  const useLabel = shown('use')?.querySelector('.lb');
  const povBtn = root.querySelector('.b-pov');
  const sirenBtn = shown('siren'), guardBtn = shown('guard'), weaponLb = shown('weapon')?.querySelector('.lb');
  function offers(cx) {
    const msn = document.getElementById('msn-prompt'), card = document.getElementById('msn-card');
    const msnText = msn && !msn.classList.contains('msn-hidden') ? msn.textContent : '';
    const cardOpen = !!card && !card.classList.contains('msn-hidden');
    const text = (promptEl?.textContent || '') + ' ' + msnText.replace(/^\s*E\b/, 'E —');
    for (const [id, re] of Object.entries(WHEN)) {
      const b = shown(id); if (!b) continue;
      let on = re.test(text);
      if (id === 'use') on = on || cx !== 'foot' || cardOpen || /\bE\b/.test(msnText) || !!ctx.inWater?.();
      if (b.classList.contains('avail') !== on) {
        b.classList.toggle('avail', on);
        // newly offered: a short pulse, so the eye finds it (the prompt line's key hints don't show on a phone)
        if (on) { b.classList.add('fresh'); clearTimeout(b.__fresh); b.__fresh = setTimeout(() => b.classList.remove('fresh'), 1500); }
      }
    }
    if (useLabel) {
      const m = /(?:^|\s)E — (\S+)/.exec(text);
      const w = cx === 'drive' ? 'Get out' : cardOpen ? 'Accept' : /(?:^|\s)E — pick up\b/.test(text) ? 'Pick up' : /(?:^|\s)E — put \w+ back on\b/.test(text) ? 'Put on' : m ? m[1].replace(/[^\w'-]/g, '') : 'Use';
      const label = (w.charAt(0).toUpperCase() + w.slice(1)).slice(0, 9);
      if (useLabel.textContent !== label) useLabel.textContent = label;
    }
  }
  const timer = setInterval(sync, 120);
  // a turn of the phone (src/device.js view: the stage turned or not): whatever was held is let go - the thumbs' points
  // mean something else now (main.js resizes the renderer on the same change)
  view.onChange(() => { releaseAll(); sync(); });
  // backgrounded (home button, another app, a call): pause, and let go of everything held
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    releaseAll();
    if (ctx.isStarted() && !ctx.isPaused()) ctx.setPaused(true);
  });
  addEventListener('blur', releaseAll);
  sync();

  return {
    axis, el: root, releaseAll, sync, placeTalk,
    /** (tests) the held key codes */
    get held() { return [...held.keys()]; },
    destroy() { clearInterval(timer); releaseAll(); root.remove(); },
  };
}

/** iOS Safari / Android Chrome: called inside the Play tap. The AudioContext made in the tap is resumed and a silent
 *  buffer played on it (older iOS starts a context only that way); iOS 17+: the 'playback' audio session, so the game
 *  is heard with the ring / silent switch on silent (WebAudio is 'ambient' by default there and muted by it).
 *  (speechSynthesis needs no unlock of its own: main.js speaks its welcome line inside the same tap.) */
export function unlockAudio(sfx) {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older Safari */ }
  const c = sfx?.ctx;
  if (!c) return;
  try {
    if (c.state !== 'running') c.resume().catch(() => {});
    const src = c.createBufferSource();
    src.buffer = c.createBuffer(1, 1, c.sampleRate || 44100);
    src.connect(c.destination); src.start(0);
  } catch { /* nothing to unlock */ }
}
