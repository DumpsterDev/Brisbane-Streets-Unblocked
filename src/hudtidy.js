// The HUD on a phone or tablet (html.touch, src/device.js TOUCH), tidied like a mobile action game (2026-10-08).
// Nothing in here runs on a desktop. The game's own HUD elements still get their text as before (main.js updateHUD,
// src/swat.js, src/radio.js, src/vehicle-damage.js; tests read them): style.css hides or shrinks them on a phone, and
// this module turns what they say into:
//   - one toast at a time, top centre, ~3 s each, queued: game toasts (main.js toast), POLAIR / SERT status changes
//     (the #swatChip text), the radio's now playing, the vehicle you just got into, the area you walked into
//   - the wanted stars blinking while the police have eyes on you (steady while they search)
//   - the objective: one line under the top buttons that fades after a few seconds, comes back when it changes or
//     when the top-left corner (minimap / objective) is touched
//   - the prompt line: its key hints ("E — ...", "T — ...") are the buttons now (src/touch.js lights them up); what
//     is left that isn't a key ("No parking in the Mall", "Stolen e-bike!") shows as a small chip, bottom centre
//   - the vehicle panel (#lime) as a small speedometer above the right-hand buttons (data-mode: drive / ride / ebike
//     / helm, for style.css)
import { stagePoint } from './device.js';

const TOAST_SECS = 3, GAP = 0.25, OBJ_SECS = 6;
const $ = id => document.getElementById(id);

/** ctx: { player, crime() } -> { notify(text, opts), update(dt), toasts (tests) } */
export function createHudTidy(ctx) {
  const hud = $('hud');
  if (!hud) return null;
  document.documentElement.classList.add('hudtidy');
  const box = document.createElement('div'); box.id = 'htToast'; box.setAttribute('role', 'status');
  const main = document.createElement('span'); main.className = 'm';
  const sub = document.createElement('span'); sub.className = 's';
  box.append(main, sub);
  const hint = document.createElement('div'); hint.id = 'htHint';
  hud.append(box, hint);

  // ---------------------------------------------------------------- toasts: one at a time
  const queue = [];
  let cur = null, curT = 0, gapT = 0;
  /** text: the line; opts: { secs, key (a newer one with the same key replaces it), cls, sub (a smaller second line) } */
  function notify(text, { secs = TOAST_SECS, key = text, cls = '', sub: s = '' } = {}) {
    if (!text) return;
    secs = Math.min(secs, 4);
    if (cur && cur.key === key) { Object.assign(cur, { text, cls, sub: s }); curT = Math.max(curT, Math.min(secs, 2)); show(cur); return; }
    const q = queue.find(x => x.key === key);
    if (q) { Object.assign(q, { text, secs, cls, sub: s }); return; }
    queue.push({ text, secs, key, cls, sub: s });
    // a long queue: the least useful go first (where you are, then the oldest)
    while (queue.length > 3) { const i = queue.findIndex(x => x.key === 'place'); queue.splice(i >= 0 ? i : 0, 1); }
  }
  function show(t) {
    if (main.textContent !== t.text) main.textContent = t.text;
    if (sub.textContent !== t.sub) sub.textContent = t.sub;
    box.className = 'on' + (t.cls ? ' ' + t.cls : '');
  }
  function tickToasts(dt) {
    if (cur) {
      curT -= dt;
      // (a place toast gives way at once to anything that matters more)
      if (curT <= 0 || (cur.key === 'place' && queue.length && curT < cur.secs - 1)) { cur = null; box.classList.remove('on'); gapT = GAP; }
      return;
    }
    if (gapT > 0) { gapT -= dt; return; }
    if (!queue.length) return;
    cur = queue.shift(); curT = cur.secs; show(cur);
  }

  // ---------------------------------------------------------------- what the rest of the HUD says, turned into the above
  const objective = $('objective'), objText = $('objText'), stars = $('stars'), lime = $('lime'), promptEl = $('prompt');
  const place = $('place'), clock = $('clock');
  let pollT = 0, objT = OBJ_SECS, lastObj = '', lastChipKey = '', lastRadio = '', lastBrand = '', lastPlace = '', lastHint = '';
  // the top-left corner (the minimap, the objective) touched: the objective comes back for a while
  addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse') return;
    const q = stagePoint(e.clientX, e.clientY);
    const r = $('minimap')?.getBoundingClientRect(), o = objective?.getBoundingClientRect();
    const inR = b => { if (!b || !b.width) return false; const p = stagePoint(b.left, b.top), p2 = stagePoint(b.right, b.bottom);
      return q.x >= Math.min(p.x, p2.x) - 12 && q.x <= Math.max(p.x, p2.x) + 12 && q.y >= Math.min(p.y, p2.y) - 12 && q.y <= Math.max(p.y, p2.y) + 12; };
    if (inR(r) || inR(o)) objT = OBJ_SECS;
  }, { capture: true, passive: true });

  // a prompt without its key hints: what's left that the buttons can't say
  function hintOf(text) {
    const out = [];
    for (let seg of String(text || '').split('·')) {
      seg = seg.replace(/(?:^|\s)(?:stop \+ |hold )?[A-Z0-9]{1,2} — .*$/, '').trim();
      if (!seg || /^or\b/i.test(seg) || !/[A-Za-z]{3,}/.test(seg)) continue;   // (a lone "🔋80%" goes with its key)
      out.push(seg);
    }
    return out.join(' · ');
  }

  function poll() {
    const P = ctx.player, crime = ctx.crime?.();
    // the objective: back for a few seconds whenever it changes
    const ot = objText?.textContent || '';
    if (ot !== lastObj) { lastObj = ot; objT = OBJ_SECS; }
    objective?.classList.toggle('ht-away', objT <= 0);
    // POLAIR / SERT: a toast when the state changes (not every second of the countdown); the stars blink while seen
    const chip = $('swatChip');
    const chipText = chip && chip.style.display !== 'none' ? chip.textContent : '';
    const parts = chipText.split(' · ');
    const head = parts.slice(0, 2).join(' · ');
    const chipKey = head.replace(/\d+s$/, '');
    if (chipKey !== lastChipKey) {
      lastChipKey = chipKey;
      if (chipText) notify(head.replace(/^●\s*/, ''), { key: 'swat', cls: /EYES ON/.test(chipText) ? 'alert' : 'warn', sub: parts.slice(2).filter(s => !/^lose them/.test(s)).join(' · ') });
    }
    const wanted = crime?.S?.wanted || 0;
    const seen = wanted > 0 && (/EYES ON/.test(chipText) || !!crime?.S?.seen || !!crime?.S?.visual);
    stars?.classList.toggle('seen', seen);
    stars?.classList.toggle('search', wanted > 0 && !seen);
    // the radio: what it's playing, briefly, when it changes
    const rt = $('radioToast');
    const radio = rt && rt.style.opacity !== '0' && rt.style.opacity !== '' ? rt.textContent : '';
    if (radio && radio !== lastRadio) {
      const m = /^📻\s*(.*?)(?: — (.*))?$/.exec(radio);
      notify('📻 ' + (m ? m[1] : radio), { key: 'radio', sub: m?.[2] || '', cls: 'radio' });
    }
    if (radio || (rt && rt.style.opacity === '0')) lastRadio = radio;
    // the vehicle: its name for a moment when you get in; the panel's mode for the stylesheet
    const vis = !!lime && !lime.classList.contains('hidden');
    const mode = !vis ? '' : P.driving ? 'drive' : P.riding ? (P.riding.ebike ? 'ebike' : 'ride') : P.onTrain ? 'rail' : 'helm';   // (helm: a CityCat's; rail: aboard a city train - its next stop shows)
    if (lime && lime.dataset.mode !== mode) lime.dataset.mode = mode;
    const brand = mode && lime ? lime.querySelector('.brand')?.textContent || '' : '';
    if (brand !== lastBrand) { lastBrand = brand; if (brand && mode !== 'ride') notify(brand.charAt(0).toUpperCase() + brand.slice(1), { key: 'veh', cls: 'veh', secs: 2.5 }); }
    // where you are: a quiet toast when you walk (or drive) into somewhere new
    const pl = place?.textContent || '';
    if (pl && pl !== lastPlace) { lastPlace = pl; notify(pl, { key: 'place', cls: 'place', secs: 2.6, sub: (clock?.textContent || '').replace(' AEST', '') }); }
    // the prompt, minus what the buttons say
    const h = hintOf(promptEl?.textContent);
    if (h !== lastHint) { lastHint = h; hint.textContent = h; hint.classList.toggle('on', !!h); }
  }

  function update(dt) {
    if (!(dt > 0)) dt = 0;
    objT -= dt;
    tickToasts(dt);
    pollT -= dt;
    if (pollT <= 0) { pollT = 0.15; poll(); }
  }
  return {
    notify, update, hintOf,
    /** (tests) the toast showing and the queue */
    get toasts() { return { cur: cur ? cur.text : '', queue: queue.map(q => q.text) }; },
  };
}

// ---------------------------------------------------------------- the bottom lanes (every device, 2026-10-10)
// The game's subtitles (#subtitle) and the missions' own line (#msn-sub, src/missions/ui.js) were drawn in the same
// place, and on a narrow window the place name / clock sat where a three-speaker subtitle stack grows to. Their heights
// (layout px, untransformed: the stage may be turned on a phone held upright) go into CSS variables on <html>, and
// style.css stacks them: the mission line above the subtitles, the place name and clock above both.
//   --subh: #subtitle's height   --msnh: #msn-sub's height (0 when empty)   --prh: #prompt's (the prompt and a long PA line never on top of each other, 2026-11-06)
export function installLanes(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof ResizeObserver === 'undefined') return null;
  const root = doc.documentElement, seen = new Set();
  const setVar = (name, el) => { const h = el && el.textContent.trim() ? Math.ceil(el.offsetHeight) : 0; const v = h + 'px'; if (root.style.getPropertyValue(name) !== v) root.style.setProperty(name, v); };
  const VARS = { subtitle: '--subh', 'msn-sub': '--msnh', prompt: '--prh' };
  const ro = new ResizeObserver(entries => { for (const e of entries) setVar(VARS[e.target.id], e.target); });
  const watch = () => {
    for (const id of Object.keys(VARS)) {
      const el = doc.getElementById(id);
      if (el && !seen.has(el)) { seen.add(el); ro.observe(el); setVar(VARS[id], el); }
    }
    return seen.size >= 3;
  };
  if (!watch()) { const t = setInterval(() => { try { if (watch()) clearInterval(t); } catch { clearInterval(t); } }, 1000); t?.unref?.(); }
  return ro;
}
if (typeof document !== 'undefined') try {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => installLanes());
  else installLanes();
} catch { /* a partial DOM (tests) */ }
