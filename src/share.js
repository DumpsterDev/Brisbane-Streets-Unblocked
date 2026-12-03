// Sharing the game: the link to share, copying it (Clipboard API, then the old execCommand way, then a selected text
// box to copy by hand: in-app browsers often block the first), and the share card shown after a finished mission
// (src/firstminute.js decides when; never before the player has played). The Web Share API (navigator.share: the
// phone's own share sheet) where there is one, else Copy link and a few share links. Analytics, where the analytics
// module is on the page: window.__analytics.share(method) (native, copy, copy-manual, x, facebook, whatsapp, reddit).

/** The game's public address: the canonical og:url the release build wrote (tools/build_release.mjs --site; a preview
 *  deploy or the dev server shares the real site, not itself), else this page without its query (?clip, ?touch...). */
export function shareUrl() {
  try {
    const og = document.querySelector('meta[property="og:url"]')?.content || '';
    if (/^https:\/\/[^/]+/.test(og)) return og;
    return location.origin + location.pathname;
  } catch { return ''; }
}

/** -> Promise<'clipboard' | 'exec' | false> */
export async function copyText(text) {
  try { if (navigator.clipboard?.writeText && window.isSecureContext !== false) { await navigator.clipboard.writeText(text); return 'clipboard'; } } catch { /* blocked: the old way */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand && document.execCommand('copy');
    ta.remove();
    if (ok) return 'exec';
  } catch { /* nothing left but by hand */ }
  return false;
}

// (src/analytics.js: share(method) where it has it, else the generic track; absent / opted out: nothing)
const trackShare = method => { try { const a = window.__analytics; if (a?.share) a.share(method); else a?.track?.('share', { method }); } catch { /* analytics optional */ } };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * The share card. host: where it goes (#stage on a phone held upright turns it with the game). opts.touch: a phone.
 * -> { show({ title }), hide(), get open, el }
 */
export function createShareCard({ host = document.body, touch = false, onOpen = null } = {}) {
  const el = document.createElement('div');
  el.id = 'sharecard'; el.className = 'hidden' + (touch ? ' touch' : '');
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Share Brisbane Streets');
  host.appendChild(el);
  let open = false, hideT = 0;
  const canNative = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  function hide() { open = false; el.classList.add('hidden'); clearTimeout(hideT); }
  function show({ title = '' } = {}) {
    const url = shareUrl();
    const text = title ? `Just finished "${title}" in Brisbane Streets. Ride a scooter, drive, take the bus and dodge the cops, free in your browser:` : 'Brisbane Streets: ride a scooter, drive, take the bus and dodge the cops. Free in your browser:';
    const q = encodeURIComponent;
    const links = [
      ['x', 'X', `https://twitter.com/intent/tweet?text=${q(text)}&url=${q(url)}`],
      ['facebook', 'Facebook', `https://www.facebook.com/sharer/sharer.php?u=${q(url)}`],
      ['whatsapp', 'WhatsApp', `https://wa.me/?text=${q(text + ' ' + url)}`],
      ['reddit', 'Reddit', `https://www.reddit.com/submit?url=${q(url)}&title=${q('Brisbane Streets: a free Brisbane browser game')}`],
    ];
    el.innerHTML = `<button class="x" type="button" aria-label="Close">×</button>
      <div class="hd"><b>Good onya!</b><span>Know someone who'd get a laugh out of this? Send them Brisbane.</span></div>
      <div class="row">${canNative ? '<button class="go" type="button">Share</button>' : ''}<button class="copy${canNative ? '' : ' go'}" type="button">Copy link</button></div>
      <div class="icons"${canNative ? ' hidden' : ''}>${links.map(([k, n, h]) => `<a class="ic ic-${k}" href="${esc(h)}" target="_blank" rel="noopener noreferrer" data-m="${k}">${n}</a>`).join('')}</div>
      <input class="url" type="text" readonly value="${esc(url)}" hidden aria-label="Link to copy">
      <div class="msg" aria-live="polite"></div>`;
    const msg = el.querySelector('.msg'), urlBox = el.querySelector('.url');
    el.querySelector('.x').onclick = () => hide();
    const go = el.querySelector('button.go:not(.copy)');
    if (go) go.onclick = async () => {
      try { await navigator.share({ title: 'Brisbane Streets', text, url }); trackShare('native'); msg.textContent = 'Thanks for sharing!'; setTimeout(hide, 1600); }
      catch (e) { if (e?.name !== 'AbortError') { el.querySelector('.icons').hidden = false; msg.textContent = 'Sharing is not available here: copy the link instead.'; } }
    };
    el.querySelector('.copy').onclick = async () => {
      const how = await copyText(url);
      if (how) { msg.textContent = 'Link copied. Paste it anywhere.'; trackShare('copy'); }
      else { urlBox.hidden = false; urlBox.focus(); urlBox.select(); msg.textContent = 'Copy the link above.'; trackShare('copy-manual'); }
    };
    for (const a of el.querySelectorAll('a.ic')) a.addEventListener('click', () => trackShare(a.dataset.m));
    // (a phone's touch controls and the game's pointer lock must not swallow taps / clicks on the card)
    for (const t of ['pointerdown', 'touchstart', 'mousedown']) el.addEventListener(t, e => e.stopPropagation(), { passive: true });
    el.classList.remove('hidden'); open = true;
    clearTimeout(hideT); hideT = setTimeout(hide, 30000);   // (never in the way for long: it goes by itself after 30 s)
    onOpen?.();
  }
  return { show, hide, get open() { return open; }, el };
}
