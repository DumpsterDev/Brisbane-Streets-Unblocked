// Diagnostic mode (?diag=1, 2026-10-18): the owner plays on a phone and we read the session back from the server.
// Only with ?diag=1 in the address (staging or live). A small "DIAG <tag>" badge shows it is on; every ~5 s one compact
// 'diag' event goes out through the anonymous play stats (src/analytics.js -> POST /events, ai/api/events.py; the
// server keeps only the whitelisted fields). Read it with: python3 -m ai.tools.show_diag [--tag <tag>].
// What a sample holds - the device and game, never the player: build, device class, preset, pixel ratio and canvas
// size, frame times over the window (fps, p50 / p95 / max, frames > 100 ms), load stage timings, the JS heap where the
// browser has it (Android Chrome; never on iOS: there the renderer's geometries / textures / programs and our estimate
// of GPU bytes), streamed cells resident, walkers / rigs / cars, page errors (count + the last one's first words), the
// area name of where you are (a district name, never coordinates), the last visit's crash crumb.
// Privacy: no personal data; Do Not Track / Global Privacy Control / the stats opt-out still turn it off (the badge
// says so). The session tag is the per-tab analytics session id's last 6 characters (random, not linked to a person).
import { analytics } from './analytics.js';
import { TOUCH, LITE, LAST_LOAD_DIED } from './device.js';

export const DIAG = typeof location !== 'undefined' && /[?&]diag=1\b/.test(location.search || '');
const T0 = typeof performance !== 'undefined' ? performance.now() : 0;
const stages = [];                 // [label, ms since the page started]
let errors = 0, lastErr = '';
if (DIAG && typeof document !== 'undefined') {
  const watch = () => {
    const b = document.getElementById('startBtn');
    if (!b) return;
    let last = '';
    const look = () => { const t = (b.textContent || '').trim(); if (t && t !== last) { last = t; if (stages.length < 30) stages.push([t.replace(/…$/, '').slice(0, 40), Math.round(performance.now() - T0)]); } };
    look(); new MutationObserver(look).observe(b, { childList: true, subtree: true, characterData: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
  addEventListener('error', e => { errors++; lastErr = String(e?.message || 'error').slice(0, 60); });
  addEventListener('unhandledrejection', e => { errors++; lastErr = String(e?.reason?.message || e?.reason || 'rejection').slice(0, 60); });
  const ce = console.error;
  console.error = function (...a) { errors++; try { lastErr = String(a[0]?.message || a[0] || '').slice(0, 60); } catch { /* */ } return ce.apply(this, a); };
}

/** GPU bytes we put there, estimated from the scene (geometry attribute sizes + texture sizes): iOS has no other number */
function gpuEstimate(G) {
  const geos = new Set(), texs = new Set(); let gb = 0, tb = 0;
  G.scene.traverse(o => {
    const g = o.geometry;
    if (g && !geos.has(g)) { geos.add(g); for (const a of Object.values(g.attributes || {})) gb += (a.count || 0) * (a.itemSize || 0) * (a.array?.BYTES_PER_ELEMENT || 4); if (g.index) gb += g.index.count * (g.index.array?.BYTES_PER_ELEMENT || 4); }
    for (const m of [].concat(o.material || [])) for (const k in m) {
      const t = m[k]; if (!t || !t.isTexture || texs.has(t.source || t)) continue;
      texs.add(t.source || t);
      const im = t.image || {}, w = im.width || 0, h = im.height || 0;
      tb += t.isCompressedTexture ? w * h * 1.33 : w * h * 4 * 1.33;
    }
  });
  return Math.round((gb + tb) / 1048576);
}

/** start sending (main.js, after window.__game exists). -> the badge element, or null when diag is off */
export function startDiag(G) {
  if (!DIAG || typeof document === 'undefined') return null;
  const sid = analytics.state?.sid || '';
  const tag = sid ? sid.slice(-6) : 'off';
  const badge = document.createElement('div');
  badge.id = 'diag-badge';
  badge.textContent = analytics.enabled ? `DIAG ${tag}` : 'DIAG off (privacy setting)';
  badge.style.cssText = 'position:fixed;right:max(6px,env(safe-area-inset-right));bottom:max(6px,env(safe-area-inset-bottom));z-index:10000;'
    + 'font:600 10px/1.2 system-ui,sans-serif;color:#cefa57;background:#000a;padding:3px 6px;border-radius:4px;pointer-events:none;letter-spacing:.04em';
  document.body.appendChild(badge);
  if (!analytics.enabled) return badge;
  // frame times: our own rAF clock (independent of the game's pacing), per window
  let frames = [], last = 0;
  const raf = t => { if (last) frames.push(t - last); last = t; if (frames.length > 2000) frames.shift(); requestAnimationFrame(raf); };
  requestAnimationFrame(raf);
  let sentStages = 0, n = 0;
  const sample = () => {
    const f = frames; frames = []; last = 0;
    const s = [...f].sort((a, b) => a - b), q = p => (s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]) : 0);
    const sum = f.reduce((a, b) => a + b, 0);
    const R = G.renderer, info = R?.info, mem = performance.memory;
    let cells = null; try { cells = window.__stream?.info?.().live ?? null; } catch { /* */ }
    let area = ''; try { area = G.W?.placeName?.(G.player.x, G.player.z) || ''; } catch { /* */ }
    let rigs = null; try { rigs = G.population?.stats?.().resident ?? null; } catch { /* */ }
    let gpu = null; try { if (n % 3 === 0) gpu = gpuEstimate(G); } catch { /* */ }   // (every 15 s: it walks the scene)
    const cv = R?.domElement;
    const ev = {
      tag, preset: G.gfx?.settings?.preset || '', dpr: +(G.gfx?.dpr || 0).toFixed(2), cw: cv?.width || 0, ch: cv?.height || 0,
      fps: sum ? Math.round(f.length * 1000 / sum) : 0, p50: q(0.5), p95: q(0.95), max: q(1), n100: f.filter(x => x > 100).length,
      heap: mem ? Math.round(mem.usedJSHeapSize / 1048576) : undefined, geos: info?.memory?.geometries, texs: info?.memory?.textures, progs: info?.programs?.length,
      gpu_mb: gpu ?? undefined, cells: cells ?? undefined, peds: G.peds?.list?.length, rigs: rigs ?? undefined, cars: G.traffic?.cars?.length,
      errs: errors, err: lastErr || undefined, area: String(area).slice(0, 40) || undefined, playing: !!(G.paused === false && document.getElementById('title')?.classList.contains('hidden')),
      dev: LITE ? 'lite' : TOUCH ? 'touch' : 'desktop',
    };
    try { if (n % 3 === 0 && G.budget) { const B = G.budget.report(); ev.bud = B.totalMB; if (B.over.length) ev.bud_over = B.over.join(','); } } catch { /* (src/budget.js) */ }
    if (n === 0) ev.died = LAST_LOAD_DIED ? String(LAST_LOAD_DIED).slice(0, 60) : undefined;
    // the load stages not sent yet ("stage:ms" joined): once each
    if (stages.length > sentStages) { ev.stages = stages.slice(sentStages).map(([l, ms]) => `${l}:${ms}`).join(',').slice(0, 240); sentStages = stages.length; }
    for (const k of Object.keys(ev)) if (ev[k] === undefined) delete ev[k];
    analytics.track('diag', ev);
    if (++n % 2 === 0) analytics.flush();                  // (every ~10 s)
    badge.textContent = `DIAG ${tag} · ${ev.fps} fps${ev.heap ? ` · ${ev.heap} MB` : ''}`;
  };
  setInterval(() => { if (!document.hidden) sample(); }, 5000);
  setTimeout(sample, 1000);
  addEventListener('pagehide', () => { try { sample(); analytics.flush(); } catch { /* */ } });
  return badge;
}
