// Graphics settings (performance stage two): the quality knobs in one place, as presets, saved per browser.
//   preset      low | medium | high | ultra (high: measured as fast as ultra, the same shadow sharpness
//               near you over 160 m instead of 300, a quarter of the shadow memory - tools/perf/results/stage2-presets.md;
//               ultra = the fixed settings the game had before presets, kept to compare
//               against; 4096 shadows stay only there unless measurements justify them)
//   adaptive    let the resolution drop under load and recover (stage three; between the preset's minDpr and maxDpr)
//   targetFps   what the adaptive resolution aims for
//   gtao, bloom ambient occlusion / the night glow: null = the preset's choice, true / false = yours
//   overlay     the performance overlay (src/perf.js live numbers)
// Population budgets are selected at world creation; changing preset requires a reload for population changes.
// Antialiasing is fixed when the renderer is made (changing it means a new renderer): not a setting here.
// Development: apply(settings, tune) lays any preset field over the preset for measuring variants (never saved), e.g.
// __game.gfx.apply(s, { shadowMap: 2048, shadowWidth: 160 }) or { shadows: false } (no sun shadow at all).
export const VERSION = 2;   // (2: desktops 60 FPS - a 30 FPS cap on a monitor juddered the walk; see load)
export const STORE_KEY = 'brisvegas.graphics';

export const PRESETS = Object.freeze({
  low:    Object.freeze({ label: 'Performance',    maxDpr: 1.0,  minDpr: 0.7, shadowMap: 1024, shadowWidth: 80,  shadowEvery: 2, gtao: false, bloom: false, decor: 0.6 }),
  medium: Object.freeze({ label: 'Balanced', maxDpr: 1.25, minDpr: 0.8, shadowMap: 2048, shadowWidth: 120, shadowEvery: 2, gtao: false, bloom: true,  decor: 0.8 }),
  high:   Object.freeze({ label: 'Quality',   maxDpr: 1.5,  minDpr: 0.9, shadowMap: 2048, shadowWidth: 160, shadowEvery: 1, gtao: false, bloom: true,  decor: 1.0 }),
  ultra:  Object.freeze({ label: 'Ultra',  maxDpr: 1.5,  minDpr: 1.0, shadowMap: 4096, shadowWidth: 300, shadowEvery: 1, gtao: false, bloom: true,  decor: 1.0 }),
});
// Three public choices; legacy Ultra remains available to saved settings and developer comparisons.
export const MENU_PRESETS = Object.freeze(['low', 'medium', 'high']);
export const menuPreset = preset => preset === 'ultra' ? 'high' : preset;
// Texture size is chosen before models load. Performance/Balanced use the existing 1k assets on desktop too;
// Quality preserves full-size artwork. Phones keep their established 1k/512 tiers regardless of this choice.
export function modelTextureTier({ preset = 'low', touch = false, lite = false } = {}) {
  return lite ? '512' : touch || preset === 'low' || preset === 'medium' ? '1k' : '';
}
export const TARGET_FPS = Object.freeze([30, 60, 75, 100, 120, 144]);
export const DEFAULTS = Object.freeze({ v: VERSION, preset: 'low', adaptive: true, targetFps: 30, gtao: null, bloom: null, overlay: false });

// Crowd and traffic budgets per preset (the release plan: walkers / seated locals / traffic cars), applied when the world
// is made (a preset change takes a reload). Low ~40/12/18, Medium ~75/25/35, High 140/60/70, Ultra the full city
// (140/120/70, as before presets). Important actors are outside these budgets and are never thinned or recycled:
// mission NPCs (src/missions), the 2026 characters (src/characters2026*), pursuing police and SERT (src/crime.js,
// src/swat.js), eshay packs and buskers; walkers in a conversation (p.talk), persistent ones, fighters and the fallen
// are skipped by the walkers' own thinning and recycling (src/osm/peds.js _thin / update).
export const POPULATION = Object.freeze({
  low: Object.freeze({ pedestrians: 40, seated: 12, vehicles: 18, buses: 2, taxis: 2, police: 1 }),
  medium: Object.freeze({ pedestrians: 75, seated: 25, vehicles: 35, buses: 4, taxis: 3, police: 1 }),
  high: Object.freeze({ pedestrians: 140, seated: 60, vehicles: 70, buses: 8, taxis: 5, police: 1 }),
  ultra: Object.freeze({ pedestrians: 140, seated: 120, vehicles: 70, buses: 8, taxis: 5, police: 1 }),
});
// Phones and tablets (src/device.js TOUCH): ~60% of the preset's crowd and traffic (CPU-side animation and physics are
// what a phone runs out of first, and every rig costs memory: iOS Safari kills a tab at ~1-1.5 GB). Low on a phone:
// 24 walkers / 7 seated, with at least the buses, taxis and police the preset has. The traffic cars: PHONE_CARS x the
// preset's (since 2026-10-08 the full count; it was the same ~60% / ~40%: 11 / 7 cars on Low).
// query: the page's location.search - ?cars=<n> sets the traffic count on any device (measuring; at least the buses,
// taxis and police).
export function populationFor(preset, touch = false, lite = false, query = '') {
  const P = POPULATION[preset] || POPULATION[DEFAULTS.preset];
  const q = /[?&]cars=(\d+)/.exec(query || '');
  if (!touch && !lite) return q ? Object.freeze({ ...P, vehicles: Math.max(+q[1], P.buses + P.taxis + P.police) }) : P;
  const s = n => Math.max(1, Math.round(n * (lite ? 0.4 : 0.6)));   // (lite: iPhones, src/device.js)
  const out = { pedestrians: s(P.pedestrians), seated: s(P.seated), buses: Math.min(P.buses, 2), taxis: Math.min(P.taxis, 2), police: P.police };
  out.vehicles = Math.max(q ? +q[1] : Math.round(P.vehicles * (lite ? PHONE_CARS.lite : PHONE_CARS.touch)), out.buses + out.taxis + out.police);
  return Object.freeze(out);
}
// Traffic cars on phones, x the preset's (traffic pass 2026-10-08, tools/perf/results/phone-traffic-2026-10-08.md): the
// full count again (Low: 18) - distant cars are one instanced draw per model and far buses 3 draws (src/farcars.js), so
// the traffic costs fewer draws than the 7 / 11 cars did before. Buses, taxis and police as before.
export const PHONE_CARS = Object.freeze({ touch: 1, lite: 1 });
// Walkers and seated locals with the three-level crowd on (src/crowd, phones): only the people within ~40 m of you are on
// rigs, everyone further off is one GPU draw, so phones get the preset's full crowd back (Low: 40 walkers / 12 seated)
// - CROWD_PEOPLE x the preset (tools/perf/results/phone-crowd-2026-10-08.md). ?peds=<n> / ?seated=<n> set them on any
// device (measuring). The traffic stays populationFor's.
export const CROWD_PEOPLE = Object.freeze({ touch: 1, lite: 1 });
export function crowdPopulationFor(preset, touch = false, lite = false, query = '') {
  const P = POPULATION[preset] || POPULATION[DEFAULTS.preset];
  const k = lite ? CROWD_PEOPLE.lite : touch ? CROWD_PEOPLE.touch : 1;
  const qp = /[?&]peds=(\d+)/.exec(query || ''), qs = /[?&]seated=(\d+)/.exec(query || '');
  return Object.freeze({ pedestrians: qp ? +qp[1] : Math.round(P.pedestrians * k), seated: qs ? +qs[1] : Math.round(P.seated * k) });
}
// Shared links start conservatively (Low); higher quality remains an explicit saved choice. A desktop draws at up to 60
// FPS though (2026-10-12): at 30 a monitor showed the walk and the camera in visible steps, where a phone's 30 at its own
// refresh looks smooth - and Low with adaptive resolution keeps a weak laptop's frame time in hand either way.
export const DESKTOP_DEFAULTS = Object.freeze({ ...DEFAULTS, targetFps: 60 });
export const desktopPixels = preset => ({ low: 1500000, medium: 2500000, high: 4000000, ultra: 5000000 }[preset] || 1500000);
/** the settings a device starts with. device: { touch, lite } (src/device.js) - a desktop is neither; without it (older
 *  callers, tests) the phones' defaults */
export function deviceDefaults(env, device = null) {
  if (device && !device.touch && !device.lite) return { ...DESKTOP_DEFAULTS };
  return { ...DEFAULTS }; // Phones and tablets start light; valid saved player choices take priority.
}

/** any stored value -> a valid settings object (unknown or broken fields fall back to the defaults, one by one) */
export function validate(raw, defaults = DEFAULTS) {
  const s = { ...defaults };
  if (!raw || typeof raw !== 'object') return s;
  if (typeof raw.preset === 'string' && PRESETS[raw.preset]) s.preset = raw.preset;
  if (typeof raw.adaptive === 'boolean') s.adaptive = raw.adaptive;
  if (Number.isFinite(raw.targetFps)) s.targetFps = TARGET_FPS.reduce((a, b) => (Math.abs(b - raw.targetFps) < Math.abs(a - raw.targetFps) ? b : a));
  for (const k of ['gtao', 'bloom']) if (raw[k] === null || typeof raw[k] === 'boolean') s[k] = raw[k];
  if (typeof raw.overlay === 'boolean') s.overlay = raw.overlay;
  return s;                                      // (a newer or older version keeps whatever fields still make sense)
}
// Phones and presets (2026-10-18). Every preset stays selectable (newer iPhones run Ultra fine); what protects older
// phones: the first-visit default is Low (DEFAULTS), High and Ultra carry a warning on phones (RISKY: the menus say
// "may crash on older iPhones"), a visit after a crash starts one preset lighter (load: device.died, repeated crashes
// step on down to Low), and in-app browsers (Instagram, TikTok, Facebook... web views: less memory) run Low at most.
// Measured in Safari's engine on the iPhone path (tools/perf, the 2026-10-18 report): High / Ultra peaked ~170-190 MB
// over Low before the loading fixes.
export const PRESET_ORDER = Object.freeze(['low', 'medium', 'high', 'ultra']);
export const DEVICE_MAX = Object.freeze({ inApp: 'low' });
/** presets that may crash an older phone (the menus warn) */
export const RISKY = Object.freeze(['high', 'ultra']);
/** the heaviest preset this device may run (null: no limit). device: { touch, lite, inApp } */
export function maxPresetFor(device) { return device?.inApp ? DEVICE_MAX.inApp : null; }
/** preset -> the same or the device's maximum, whichever is lighter */
export function clampPreset(preset, device) {
  const max = maxPresetFor(device), i = PRESET_ORDER.indexOf(preset);
  return max && i > PRESET_ORDER.indexOf(max) ? max : preset;
}
/** one preset lighter (low stays low) */
export const lighter = preset => PRESET_ORDER[Math.max(0, PRESET_ORDER.indexOf(preset) - 1)] || 'low';
export function load(storage, env = globalThis, device = null) {
  const defaults = deviceDefaults(env, device);
  try {
    // Access storage inside the guard: some browsers block even the property getter.
    const store = storage === undefined ? env.localStorage : storage;
    const raw = JSON.parse(store?.getItem(STORE_KEY) || 'null');
    const s = validate(raw, defaults);
    // (settings saved before VERSION 2 on a desktop carry the old 30 FPS default, saved with whatever else was changed
    //  - picking High saved it too: it moves up to the desktop's 60 once. A 30 chosen since stays 30)
    if (raw && typeof raw === 'object' && !(raw.v >= 2) && defaults.targetFps === 60 && s.targetFps === 30) s.targetFps = 60;
    // (a phone whose last visit died - src/device.js LAST_LOAD_DIED, device.died: one preset lighter from now on, saved,
    //  and said once on the title screen: s.lowered = the preset it was. Then the device's ceiling, whatever was saved)
    if (device?.died && s.preset !== 'low') {
      const was = s.preset; s.preset = lighter(clampPreset(s.preset, device)); s.lowered = was;
      try { store?.setItem(STORE_KEY, JSON.stringify({ ...validate(s), v: VERSION })); } catch { /* not saved: lowered again next time it dies */ }
    }
    const c = clampPreset(s.preset, device);
    if (c !== s.preset) { s.chosen = s.preset; s.preset = c; }   // (s.chosen: what was saved; the menus say why it isn't used)
    return s;
  } catch { return defaults; }
}
export function save(s, storage = globalThis.localStorage) {
  try { storage?.setItem(STORE_KEY, JSON.stringify({ ...validate(s), v: VERSION })); return true; } catch { return false; }
}

/** what a settings object means right now: the preset, with your effect choices on top */
export function resolve(s) {
  const P = PRESETS[s.preset] || PRESETS[DEFAULTS.preset];
  return { ...P, name: s.preset, gtao: s.gtao ?? P.gtao, bloom: s.bloom ?? P.bloom, adaptive: !!s.adaptive, targetFps: s.targetFps, overlay: !!s.overlay };
}

/**
 * The one owner of the render size and the quality knobs. ctx: { renderer, composer, camera, sun, gtao, bloom, decor?
 * (the batched decoration LODs: kit.js decorLods), size: () => [cssWidth, cssHeight], devicePixelRatio: () => number }.
 * apply(settings) puts everything in place; resize() after the window changes; setDpr(x) is the adaptive resolution's
 * one entry (clamped to the preset's range).
 */
// (a Vector2 stand-in, no three.js here: three's getDrawingBufferSize does target.set(...).floor())
const _buf = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; return this; }, floor() { this.x = Math.floor(this.x); this.y = Math.floor(this.y); return this; } };
export function createGraphics(ctx) {
  let cur = null, dpr = 1, w = 0, h = 0;
  const G = {
    get settings() { return cur && { ...cur.s }; },
    get resolved() { return cur && { ...cur.r }; },
    /** one resolved value, without a copy (read every frame: the adaptive resolution, the overlay) */
    value: k => cur?.r[k],
    get dpr() { return dpr; },
    /** the largest pixel ratio this preset allows on this screen */
    // (ctx.dprCap: phones and tablets use their own top, x1.5 on every preset: a DPR 3 screen at x1.0 looks soft at arm's
    //  length; the adaptive resolution still steps down from there under load)
    maxDpr() {
      const [w, h] = ctx.size();
      const budget = typeof ctx.maxPixels === 'function' ? ctx.maxPixels(cur.r.name) : ctx.maxPixels;
      const pixels = budget && w > 0 && h > 0 ? Math.sqrt(budget / (w * h)) : Infinity;
      // (ctx.phoneDpr: phones render at least this sharp on any preset - x1.5 since 2026-10-08, when x1.0 on a DPR 3
      //  screen looked too soft - still under dprCap, the pixel budget and the screen's own ratio)
      const top = ctx.phoneDpr ? Math.max(cur.r.maxDpr, ctx.phoneDpr) : cur.r.maxDpr;
      return Math.min(ctx.devicePixelRatio(), top, ctx.dprCap ?? Infinity, pixels);
    },
    /** the adaptive resolution's floor (ctx.phoneMinDpr: phones never drop below it - x0.7 on a phone is a blur) */
    minDpr() { return Math.min(G.maxDpr(), ctx.phoneMinDpr ? Math.max(cur.r.minDpr, ctx.phoneMinDpr) : cur.r.minDpr); },
    get tune() { return cur?.tune ? { ...cur.tune } : null; },
    apply(settings, tune = cur?.tune) {
      const s = validate(settings), r = { ...resolve(s), ...(tune || {}) }, prev = cur?.r;
      if (ctx.memorySafe) {
        r.gtao = false; r.bloom = false;
        r.shadowMap = Math.min(r.shadowMap, 512); r.shadowWidth = Math.min(r.shadowWidth, 65);
      }
      cur = { s, r, tune: tune || null };
      // the sun's shadow: map size (the old map is disposed so the new size takes) and the area it covers round you
      const sun = ctx.sun;
      sun.castShadow = r.shadows !== false;
      if (sun.shadow.mapSize.x !== r.shadowMap) {
        sun.shadow.mapSize.set(r.shadowMap, r.shadowMap);
        if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
      }
      const half = r.shadowWidth / 2, sc = sun.shadow.camera;
      if (sc.right !== half) { Object.assign(sc, { left: -half, right: half, top: half, bottom: -half }); sc.updateProjectionMatrix(); }
      sun.shadow.needsUpdate = true;
      ctx.shadowEvery?.(r.shadowEvery ?? 1);       // (re-render the map every Nth frame: src/shadows.js; 1 = every frame.
                                                   //  Low / Medium: every 2nd, measured +4 fps on foot - stage4-shadows.md)
      // effects (bloom is only ever on at night: main.js updateDayNight asks bloomAllowed())
      ctx.gtao.enabled = r.gtao;
      if (!r.bloom) ctx.bloom.enabled = false;
      ctx.decor?.(r.decor);
      // resolution: the preset's top, or the adaptive resolution's current value kept inside the new range
      const want = prev && r.adaptive ? Math.min(G.maxDpr(), Math.max(G.minDpr(), dpr)) : G.maxDpr();
      G.size(want, true);
      return r;
    },
    /** the window changed size: same pixel ratio, new size */
    resize() { G.size(dpr, true); },
    /** the adaptive resolution's knob: -> the pixel ratio now in use */
    setDpr(x) { return G.size(Math.min(G.maxDpr(), Math.max(G.minDpr(), Math.round(x * 100) / 100)), false); },
    size(x, force) {
      const [nw, nh] = ctx.size();
      if (!(nw > 0 && nh > 0)) return dpr;
      const budget = typeof ctx.maxPixels === 'function' ? ctx.maxPixels(cur.r.name) : ctx.maxPixels;
      if (budget) x = Math.min(x, Math.sqrt(budget / (nw * nh)));
      if (!force && x === dpr && nw === w && nh === h) return dpr;
      dpr = x; w = nw; h = nh;
      const { renderer, composer, camera } = ctx;
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);             // (CSS sizes the canvas: #c is 100vw x 100vh; the HUD stays sharp)
      // the composer gets the canvas's own whole-pixel size at ratio 1: the renderer rounds the drawing buffer down
      // (0.9 x 1904 = 1713) while EffectComposer doesn't (1713.6), which left its targets and passes a fraction off
      // the direct render. GTAO and bloom halve what they get themselves: not again here.
      const [bw, bh] = renderer.getDrawingBufferSize ? (({ x, y }) => [x, y])(renderer.getDrawingBufferSize(_buf)) : [Math.floor(w * dpr), Math.floor(h * dpr)];
      composer.setPixelRatio(1);
      // Disabled post effects should not retain full-screen HDR/depth targets.
      const post = cur.r.gtao || cur.r.bloom;
      composer.setSize(post ? bw : 1, post ? bh : 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      return dpr;
    },
    bloomAllowed: () => !!cur?.r.bloom,
    /** a toggle from the keyboard (K: ambient occlusion) or the menu: saved as your choice over the preset's */
    set(key, value) { const s = { ...cur.s, [key]: value }; G.apply(s); save(s); return G.resolved; },
  };
  return G;
}
