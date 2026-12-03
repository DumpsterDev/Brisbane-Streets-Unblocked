// The effect lights: the POLAIR searchlight and the SERT muzzle flash (src/swat.js), the fireworks flash
// (src/missions/fx.js) and the crash / fire flash (src/vehicle-damage.js). Dark (intensity 0) nearly all the time.
//
// three.js builds every lit shader for the number of lights in the scene, so a light that appears or disappears
// mid-game used to rebuild every lit material in view - the multi-second "E-key freeze". The fix then was to keep these
// lights in the scene for good, but four lights that are almost always off still cost every frame: each lit pixel runs
// them (~0.6 ms of GPU) and each of the ~300 material changes a frame re-sends their uniforms (~0.4-0.5 ms of CPU).
//
// Now they are counted only while one of them is lit (and for FXL.hold s after, so a burst of shots or a fireworks show
// is one stretch), all of them together: just two lighting set-ups, both compiled behind the start screen (main.js
// warmShaders: everything with the lights shown, then hidden). Switching between the two re-selects shaders that are
// already built (~5 ms, one frame). A shader first built in play (a material changed or added after the warm-up: the
// bus saloon lights, the start's single-pass glass) is built for the other set-up too, straight away (prime). Nothing
// compiles at the switch. Anything that changes these lights' visibility itself would make a third set-up: src/knock.js
// leaves them alone (userData.fxLight).
const LIGHTS = new Set();
// hold: s a lit effect light keeps the set shown after it goes dark; always: counted all the time (as in 83fae73: no
// switches at all, at the per-frame cost above)
export const FXL = { hold: 4, always: false };
let shown = true, holdT = 0;               // (shown until main.js has compiled both set-ups: Node tests see them in the scene)
let R = null, S = null, C = null, target = () => null, seen = -1, primeT = 0;
export const fxLightStats = { switches: 0, primes: 0, primeMs: 0, shownS: 0, hiddenS: 0 };

/** an effect light (in the scene from the start, at intensity 0 while unused): counted only while the set is shown */
export function fxLight(light) {
  if (!light) return light;
  LIGHTS.add(light);
  light.userData.fxLight = true;
  light.visible = shown;
  return light;
}
/** show (true) or hide (false) the whole set -> true if that changed it */
export function fxLightsShow(on) {
  on = !!on;
  if (on === shown) return false;
  shown = on; fxLightStats.switches++;
  for (const l of LIGHTS) l.visible = on;
  return true;
}
/** main.js, after the warm-up: the renderer, scene and camera, and the render target the scene is drawn to now (the
 *  post-processing target while bloom / ambient occlusion is on, else null) */
export function fxLightsSetup(o) {
  R = o.renderer; S = o.scene; C = o.camera; target = o.target || (() => null);
  seen = R.info.programs.length; known = new Set(R.info.programs);
}
// shaders built in play since the last look: the materials that use them (a scene walk, ~2 ms) are compiled for the
// other set-up as well - renderer.compile only starts those compiles, the GPU process finishes them in the background -
// and the next frame re-selects the current set-up's shaders
let known = new Set();
const _list = [], _batch = { traverse(f) { for (let i = 0; i < _list.length; i++) f(_list[i]); }, traverseVisible() {} };
function prime() {
  const t0 = performance.now(), fresh = new Set();
  for (const p of R.info.programs) if (!known.has(p)) fresh.add(p);
  known = new Set(R.info.programs); seen = R.info.programs.length;
  if (!fresh.size) return;
  _list.length = 0;
  S.traverse(o => {
    const m = o.material;
    if (!m || !(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
    for (const x of Array.isArray(m) ? m : [m]) if (fresh.has(R.properties.get(x).currentProgram)) { _list.push(o); return; }
  });
  if (_list.length) {
    const was = shown, tgt = target(), prev = R.getRenderTarget();
    fxLightsShow(!was);
    if (tgt) R.setRenderTarget(tgt);
    try { R.compile(_batch, C, S); } finally { if (tgt) R.setRenderTarget(prev); fxLightsShow(was); fxLightStats.switches -= 2; }
    _list.length = 0;
  }
  fxLightStats.primes++; fxLightStats.primeMs += performance.now() - t0;
}
// (allowed = false: the set stays hidden however lit a light is - the iPhone, which never builds the lit set-up's
//  shaders (main.js: no effect-light warm-up there, for its memory). Shown without them, every lit material in view
//  built a new program on that one frame - an 11.7 s freeze on a phone-emulated page when a crash flash went off,
//  tools/perf/results/phone-baseline-2026-10-08.md. The effects' own sprites and glow still show; they just don't
//  light the street.)
let allowed = true;
export function fxLightsAllow(on) { allowed = !!on; }
export const fxLightsAllowed = () => allowed;   // (src/swat.js: its shader warm-up builds the lit set-up's programs too where it can be shown)
/** these objects' programs as the scene is drawn now - into the post-processing target while bloom / ambient occlusion
 *  is on (its programs differ from the screen's: output colour space, tone mapping) - with the effect lights as they are.
 *  null without a target (renderer.compileAsync on the screen covers that) or before main.js hands the renderer over.
 *  (src/multiplayer/perf.js: the others' fade programs - built for the screen only, the night's bloom built them again
 *  on the first respawn seen, 2026-11-08) -> its promise */
export function fxCompileOnTarget(holder) {
  if (!R) return null;
  const tgt = target(); if (!tgt) return null;
  const prev = R.getRenderTarget(); R.setRenderTarget(tgt);
  try { return R.compileAsync(holder, C, S); } finally { R.setRenderTarget(prev); }
}
/** these objects' programs for the set-up with the lights shown, off the main thread where the driver can (compileAsync), against the target the scene is
 *  really drawn to: what's built after the start-up warm-up (a streamed block, a room model, online's own materials) had none, and its first draw with an
 *  effect light lit built it there and then - 3-10 s on one frame on the first burning car (tools/perf/rpg_frames.mjs). -> its promise, once they are built and (draw) have drawn once */
export async function fxLightsCompileLit(holder, draw = true) {
  if (!R) return null;
  const list = []; holder.traverse(o => list.push(o));
  const was = fxLightsShow(true), tgt = target(), prev = R.getRenderTarget();
  if (tgt) R.setRenderTarget(tgt);
  let p;
  try { p = R.compileAsync(holder, C, S); }
  finally { if (tgt) R.setRenderTarget(prev); if (was) { fxLightsShow(false); fxLightStats.switches -= 2; } }
  await p;
  return draw ? fxLightsDrawNext(list) : 0;
}
/** fxLightsDrawLit in the next animation frame: outside one, a draw to the screen would present a frame with only that pixel. A hidden page has none: not drawn (-> 0) */
export function fxLightsDrawNext(list) {
  return new Promise(res => {
    const t = setTimeout(() => res(0), 500);
    requestAnimationFrame(() => { clearTimeout(t); try { res(fxLightsDrawLit(list)); } catch (err) { console.warn('fxlights draw', err); res(0); } });
  });
}
/** the objects in `list` really drawn once with the set shown, through one pixel of the target the scene is drawn to: compiling a program is not all of it - on Windows the driver layer (ANGLE on Direct3D 11) builds the executable for a program's actual vertex layout and target at its first draw, and all of a lit set-up's first draws falling on one frame was the freeze on the first burning car (a 16 s getProgramInfoLog wait with no new program: tools/perf/rpg_frames.mjs). Only what's in the list and the lights are on the layer the camera is put on. -> ms of the main thread */
const DRAW_LAYER = 30;
export function fxLightsDrawLit(list) {
  if (!R) return 0;
  const t0 = performance.now(), was = fxLightsShow(true), tgt = target(), prev = R.getRenderTarget(), mask = C.layers.mask, auto = R.shadowMap.autoUpdate, sc = R.getScissorTest(), culled = [];
  const tsc = tgt && tgt.scissorTest, tbox = tgt && tgt.scissor.clone();
  S.traverse(o => { if (o.isLight) o.layers.enable(DRAW_LAYER); });
  for (const o of list) { o.layers.enable(DRAW_LAYER); if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; } }
  try {
    R.shadowMap.autoUpdate = false; C.layers.set(DRAW_LAYER);
    if (tgt) { tgt.scissor.set(0, 0, 1, 1); tgt.scissorTest = true; R.setRenderTarget(tgt); } else { R.setScissorTest(true); R.setScissor(0, 0, 1, 1); }
    R.render(S, C);
  } finally {
    C.layers.mask = mask; R.shadowMap.autoUpdate = auto;
    if (tgt) { tgt.scissor.copy(tbox); tgt.scissorTest = tsc; R.setRenderTarget(prev); } else R.setScissorTest(sc);
    for (const o of list) o.layers.disable(DRAW_LAYER);
    for (const o of culled) o.frustumCulled = true;
    if (was) { fxLightsShow(false); fxLightStats.switches -= 2; }
  }
  return performance.now() - t0;
}
/** once a frame before the render: the set is shown while any of them is lit, and FXL.hold s after */
export function fxLightsUpdate(dt) {
  let lit = false;
  if (allowed) for (const l of LIGHTS) if (l.intensity > 0 && l.parent) { lit = true; break; }
  holdT = lit ? FXL.hold : Math.max(0, holdT - dt);
  if (shown) fxLightStats.shownS += dt; else fxLightStats.hiddenS += dt;
  const changed = fxLightsShow(lit || holdT > 0 || FXL.always);
  primeT -= dt;
  if (R && R.info.programs.length !== seen && primeT <= 0) { primeT = 1; try { prime(); } catch (err) { console.warn('fxlights prime', err); } }
  return changed;
}
export const fxLightsShown = () => shown;
export const fxLights = () => LIGHTS;
