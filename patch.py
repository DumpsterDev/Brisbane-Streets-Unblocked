import pathlib
import sys

SITE = pathlib.Path("site")

# Defaults used until you move a slider (your choice is then saved in the browser).
DEFAULT_VIEW_FAR = 1400       # metres of render distance; None = the game's own desktop distance
DEFAULT_RENDER_SCALE = 0.75   # 1.0 = the resolution the game would pick by itself

VIEW_FAR_JS = "null" if DEFAULT_VIEW_FAR is None else str(int(DEFAULT_VIEW_FAR))
SCALE_JS = repr(float(DEFAULT_RENDER_SCALE))

PANEL_JS = r'''// Performance panel (added by patch.py): render scale and render distance, saved in this browser.
const DISTANCES = [500, 800, 1100, 1400, 2000, 2800, 0];   // 0 = the game's own distance (fog out to 3.4 km)
const DEFAULT_SCALE = __DEFAULT_SCALE__;
const DEFAULT_DISTANCE = __DEFAULT_DISTANCE__;
const distLabel = m => (m ? m + ' m' : 'Max');
function nearest(m) {
  const t = m || 0;
  let best = 0, bd = Infinity;
  DISTANCES.forEach((d, i) => {
    const diff = d === 0 ? (t === 0 ? 0 : Infinity) : Math.abs(d - t);
    if (diff < bd) { bd = diff; best = i; }
  });
  return best;
}
function whenReady(fn, tries = 600) {
  const g = window.__game;
  if (g && g.gfx && g.setViewFar && g.gfx.setRenderScale) return fn(g);
  if (tries > 0) setTimeout(() => whenReady(fn, tries - 1), 500);
}
whenReady(g => {
  const style = document.createElement('style');
  style.textContent = `
    #perfpanel { position: fixed; left: 8px; bottom: 8px; z-index: 2147483000; font: 12px/1.3 system-ui, sans-serif; color: #fff; }
    #perfpanel button { font: inherit; color: #fff; background: rgba(20,20,28,.85); border: 1px solid rgba(255,255,255,.35); border-radius: 6px; padding: 4px 8px; cursor: pointer; }
    #pp-body { margin-top: 6px; width: 230px; padding: 8px; background: rgba(20,20,28,.9); border: 1px solid rgba(255,255,255,.25); border-radius: 8px; display: flex; flex-direction: column; gap: 8px; }
    #pp-body[hidden] { display: none; }
    #pp-body label { display: flex; flex-direction: column; gap: 3px; }
    #pp-body b { font-weight: 600; float: right; }
    #pp-body input { width: 100%; }
  `;
  document.head.appendChild(style);
  const box = document.createElement('div');
  box.id = 'perfpanel';
  box.innerHTML = `
    <button type="button" id="pp-toggle" title="Performance settings">Perf</button>
    <div id="pp-body" hidden>
      <label><span>Render scale <b id="pp-scale-v"></b></span><input id="pp-scale" type="range" min="50" max="100" step="5"></label>
      <label><span>Render distance <b id="pp-dist-v"></b></span><input id="pp-dist" type="range" min="0" max="6" step="1"></label>
      <button type="button" id="pp-reset">Defaults</button>
    </div>`;
  document.body.appendChild(box);
  const $ = id => box.querySelector('#' + id);
  const scaleEl = $('pp-scale'), distEl = $('pp-dist');
  const refresh = () => {
    scaleEl.value = Math.round(g.gfx.renderScale * 100);
    $('pp-scale-v').textContent = scaleEl.value + '% (x' + g.gfx.dpr.toFixed(2) + ')';
    distEl.value = nearest(g.getViewFar());
    $('pp-dist-v').textContent = distLabel(DISTANCES[distEl.value]);
  };
  scaleEl.addEventListener('input', () => { g.gfx.setRenderScale(scaleEl.value / 100); refresh(); });
  distEl.addEventListener('input', () => { g.setViewFar(DISTANCES[distEl.value] || null); refresh(); });
  $('pp-reset').addEventListener('click', () => { g.gfx.setRenderScale(DEFAULT_SCALE); g.setViewFar(DEFAULT_DISTANCE); refresh(); });
  $('pp-toggle').addEventListener('click', () => { const b = $('pp-body'); b.hidden = !b.hidden; if (!b.hidden) refresh(); });
  // typing in the panel (arrow keys on a slider) must not also move the player
  for (const t of ['keydown', 'keyup', 'keypress']) box.addEventListener(t, e => e.stopPropagation());
});
'''.replace("__DEFAULT_SCALE__", SCALE_JS).replace("__DEFAULT_DISTANCE__", VIEW_FAR_JS)


def edit(rel, old, new):
    path = SITE / rel
    if not path.exists():
        print(f"PATCH FAILED: {rel} is missing")
        sys.exit(1)
    with open(path, "r", encoding="utf-8", newline="") as fh:
        text = fh.read()
    n = text.count(old)
    if n != 1:
        print(f"PATCH FAILED: {rel}: expected exactly 1 match, found {n}, for: {old[:80]!r}")
        sys.exit(1)
    with open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write(text.replace(old, new))
    print("patched", rel)


# ---- render distance: src/main.js (VIEW_FAR is the fog distance; the static city past it is not drawn)
edit(
    "src/main.js",
    "const VIEW_FAR = (() => { const q = /[?&]viewfar=(\\d+)/.exec(location.search); return q ? +q[1] || null : (TOUCH || LITE) ? 1400 : null; })();",
    "let VIEW_FAR = (() => { const q = /[?&]viewfar=(\\d+)/.exec(location.search); if (q) return +q[1] || null;"
    " try { const s = localStorage.getItem('bs.viewFar'); if (s !== null && /^\\d+$/.test(s)) return +s || null; } catch { /* no storage */ }"
    " return (TOUCH || LITE) ? 1400 : " + VIEW_FAR_JS + "; })();",
)
edit(
    "src/main.js",
    "function cullPeople() {",
    """// (patch.py) render distance, changed live: the fog and the far-cull follow it; 0 / null = the desktop's own 3.4 km
function setViewFar(m) {
  m = m > 0 ? Math.round(m) : null;
  VIEW_FAR = m;
  scene.fog.near = m ? Math.round(m * 0.31) : 600;
  scene.fog.far = m || 3400;
  if (!m) {
    for (const o of farCulled.list) { const b = _fcBounds.get(o); if (b && b.cut) { b.cut = false; o.layers.mask = b.mask || 1; } }
    farCulled.hidden = 0;
  }
  farCulled.t = 0;
  try { localStorage.setItem('bs.viewFar', String(m || 0)); } catch { /* no storage */ }
  return m;
}
function cullPeople() {""",
)
edit(
    "src/main.js",
    "farCulled, VIEW_FAR,",
    "farCulled, VIEW_FAR, setViewFar, getViewFar: () => VIEW_FAR,",
)

# ---- render scale: src/graphics.js (a multiplier on the pixel ratio the game would have used)
edit(
    "src/graphics.js",
    "export function createGraphics(ctx) {",
    """function savedRenderScale() {
  try { const s = parseFloat(globalThis.localStorage?.getItem('bs.renderScale')); if (s >= 0.35 && s <= 1) return s; } catch { /* no storage */ }
  return """ + SCALE_JS + """;
}
export function createGraphics(ctx) {""",
)
edit(
    "src/graphics.js",
    "let cur = null, dpr = 1, w = 0, h = 0;",
    "let cur = null, dpr = 1, w = 0, h = 0, renderScale = savedRenderScale();",
)
edit(
    "src/graphics.js",
    "return Math.min(ctx.devicePixelRatio(), top, ctx.dprCap ?? Infinity, pixels);",
    "return Math.min(ctx.devicePixelRatio(), top, ctx.dprCap ?? Infinity, pixels) * renderScale;",
)
edit(
    "src/graphics.js",
    "get dpr() { return dpr; },",
    """get dpr() { return dpr; },
    get renderScale() { return renderScale; },
    /** (patch.py) 0.35 - 1: how much of the resolution the game would have used; saved in this browser */
    setRenderScale(s) {
      renderScale = Math.min(1, Math.max(0.35, Math.round(s * 100) / 100));
      try { globalThis.localStorage?.setItem('bs.renderScale', String(renderScale)); } catch { /* no storage */ }
      return cur ? G.setDpr(G.maxDpr()) : dpr;
    },""",
)

# ---- the panel: a new module, loaded after the game
(SITE / "src" / "perfpanel.js").write_text(PANEL_JS, encoding="utf-8")
print("wrote src/perfpanel.js")
edit(
    "index.html",
    '<script type="module" src="src/main.js"></script>',
    '<script type="module" src="src/main.js"></script>\n<script type="module" src="src/perfpanel.js"></script>',
)
print("all patches applied")
