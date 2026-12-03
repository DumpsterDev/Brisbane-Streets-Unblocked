// F9: what the game has played the most (the audio play log, src/audiolog.js). A panel over the game, refreshed every
// second while it's open: the top 20 sounds with their counts, kind and where the audio came from, filters by kind and
// category, this session or everything this browser has heard, the live-TTS count (renders that cost credit) and a
// reset. The game keeps running underneath. The full history is in logs/ (tools/audiolog/view.html, report.mjs).
// Categories for voice lines come from docs/dialogue.json (loaded the first time the panel opens).
import { CONFIG } from './config.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const KINDS = ['all', 'voice', 'sfx', 'music', 'radio', 'ambient'];
const SRC_SHORT = { recorded: 'rec', 'live-tts': 'LIVE', 'browser-tts': 'tts', 'caption-only': 'caption', synth: 'synth', stream: 'stream' };
const KIND_CAT = { sfx: 'Sound effects', music: 'Music (buskers)', radio: 'Radio', ambient: 'Ambience', voice: '(voice: not in the catalogue)' };

/** log: the AudioLog. o: { isTyping() } -> { toggle(), open, el } */
export function createAudioLogOverlay(log, o = {}) {
  if (!CONFIG.devKeys) return null;            // public build: no F9 panel (the log itself still runs: __game.audioLog)
  let open = false, kind = 'all', scope = 'session', cat = '', timer = 0, dialogue = null, loading = false, armed = 0;
  const el = document.createElement('div');
  el.id = 'alog';
  el.style.cssText = 'position:fixed;top:64px;right:12px;z-index:60;width:min(640px,calc(100vw - 24px));max-height:calc(100vh - 90px);overflow:auto;display:none;'
    + 'background:rgba(12,16,22,.9);color:#e8ecef;border:1px solid rgba(255,255,255,.14);border-radius:10px;font:12.5px/1.35 "Segoe UI",Arial,sans-serif;'
    + 'box-shadow:0 8px 28px rgba(0,0,0,.45);padding:10px 12px;pointer-events:auto';
  const css = document.createElement('style');
  css.textContent = `#alog .row{display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin:4px 0}
#alog button,#alog select{font:inherit;color:#e8ecef;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);border-radius:5px;padding:2px 7px;cursor:pointer}
#alog button.on{background:#3d7fd9;border-color:#3d7fd9}
#alog table{width:100%;border-collapse:collapse;margin-top:6px}
#alog td,#alog th{padding:3px 5px;border-bottom:1px solid rgba(255,255,255,.08);text-align:left;vertical-align:top}
#alog th{color:#9aa4ad;font-weight:600}
#alog td.n{text-align:right;font-variant-numeric:tabular-nums;width:3.5em}
#alog td.w{overflow-wrap:anywhere}
#alog .dim{color:#9aa4ad}
#alog .live{color:#ff9a5c;font-weight:700}
#alog .bar{height:3px;background:#3d7fd9;border-radius:2px;margin-top:2px}`;
  document.head.append(css);
  document.body.append(el);
  el.addEventListener('wheel', e => e.stopPropagation());
  el.addEventListener('mousedown', e => e.stopPropagation());
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    e.stopPropagation();
    if (b.dataset.k) kind = b.dataset.k;
    if (b.dataset.s) scope = b.dataset.s;
    if (b.dataset.a === 'reset') { if (performance.now() < armed) { log.reset(); armed = 0; } else armed = performance.now() + 3000; }   // (asks twice)
    if (b.dataset.a === 'close') { toggle(false); return; }
    if (b.dataset.a === 'flush') log.flush();
    render();
  });
  el.addEventListener('change', e => { if (e.target.dataset.c != null) { cat = e.target.value; render(); } });

  async function loadDialogue() {
    if (dialogue || loading) return;
    loading = true;
    try {
      const r = await fetch('docs/dialogue.json', { cache: 'force-cache' });
      const list = r.ok ? await r.json() : [];
      dialogue = new Map();
      for (const l of list) if (l?.text) { const k = norm(l.text); if (!dialogue.has(k)) dialogue.set(k, l.category || ''); }
    } catch { dialogue = new Map(); }
    loading = false;
    if (open) render();
  }
  const catOf = e => e.cat || (e.kind === 'voice' || e.kind === 'radio' ? dialogue?.get(norm(e.text || e.key)) : '') || KIND_CAT[e.kind] || 'Other';

  function render() {
    if (!open) return;
    const S = log.stats();
    const all = log.top(100000, { scope, kind: kind === 'all' ? null : kind });
    const cats = new Map();
    for (const e of all) { const c = catOf(e); cats.set(c, (cats.get(c) || 0) + e.n); }
    if (cat && !cats.has(cat)) cat = '';
    const rows = (cat ? all.filter(e => catOf(e) === cat) : all).slice(0, 20);
    const max = rows[0]?.n || 1;
    const src = {};
    for (const e of all) for (const k in e.src) src[k] = (src[k] || 0) + e.src[k];
    const total = all.reduce((a, e) => a + e.n, 0);
    el.innerHTML = `<div class="row" style="justify-content:space-between"><b style="font-size:14px">Audio played the most</b>
      <span><button data-a="flush" title="send the log to logs/ now">Save now</button> <button data-a="close">Close (F9)</button></span></div>
      <div class="row dim">This session: ${S.events} sounds · <span class="${S.liveTTS ? 'live' : ''}">live TTS renders (credit): ${S.liveTTS}</span> · all-time in this browser: ${S.liveTTSAll}
        · ${S.pending ? `${S.pending} waiting to be saved` : S.lastSend ? 'saved to logs/' : S.lastError ? 'no recorder yet (kept in the browser)' : ''}</div>
      <div class="row">${['session', 'all'].map(s => `<button data-s="${s}" class="${scope === s ? 'on' : ''}">${s === 'session' ? 'This session' : 'All (this browser)'}</button>`).join('')}
        <span class="dim" style="margin-left:6px">kind</span>${KINDS.map(k => `<button data-k="${k}" class="${kind === k ? 'on' : ''}">${k}</button>`).join('')}</div>
      <div class="row"><span class="dim">category</span><select data-c><option value="">all (${cats.size})</option>${[...cats].sort((a, b) => b[1] - a[1]).map(([c, n]) => `<option value="${esc(c)}" ${c === cat ? 'selected' : ''}>${esc(c)} (${n})</option>`).join('')}</select>
        <span class="dim">${total} plays · ${Object.entries(src).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${SRC_SHORT[k] || k} ${v}`).join(' · ')}</span></div>
      ${rows.length ? `<table><tr><th>#</th><th>sound</th><th>kind</th><th>source</th></tr>${rows.map(e => `<tr><td class="n">${e.n}${e.fail ? `<div class="dim">+${e.fail}✗</div>` : ''}</td>
        <td class="w">${esc(e.text || e.key)}${e.who ? ` <span class="dim">— ${esc(e.who)}</span>` : ''}<div class="dim">${esc(catOf(e))}${e.voice ? ` · ${esc(e.voice)}` : ''}</div><div class="bar" style="width:${Math.max(2, e.n / max * 100)}%"></div></td>
        <td>${esc(e.kind)}</td><td>${Object.entries(e.src).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="${k === 'live-tts' ? 'live' : ''}">${SRC_SHORT[k] || k}${Object.keys(e.src).length > 1 ? ' ' + v : ''}</span>`).join('<br>')}</td></tr>`).join('')}</table>`
        : '<div class="dim" style="padding:14px 0">Nothing played yet.</div>'}
      <div class="row" style="justify-content:space-between;margin-top:8px"><span class="dim">Full history: logs/audio_plays.jsonl · tools/audiolog/view.html · node tools/audiolog/report.mjs</span>
        <button data-a="reset" title="forget the counts here (the files in logs/ keep everything)">${performance.now() < armed ? 'Sure? Click again' : 'Reset counts'}</button></div>`;
  }
  function toggle(on = !open) {
    open = on;
    el.style.display = open ? 'block' : 'none';
    clearInterval(timer); timer = 0;
    if (open) { loadDialogue(); render(); timer = setInterval(() => { if (document.activeElement?.tagName !== 'SELECT' || !el.contains(document.activeElement)) render(); }, 1000); }
  }
  addEventListener('keydown', e => {
    if (e.code !== 'F9' || e.ctrlKey || e.altKey || e.metaKey) return;
    if (o.isTyping?.()) return;
    e.preventDefault();
    if (!e.repeat) toggle();
  });
  return { toggle, get open() { return open; }, el, render };
}
