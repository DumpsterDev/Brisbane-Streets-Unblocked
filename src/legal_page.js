// The three pages that ship with the game - terms.html, privacy.html, safety.html (the legal pass, 2026-10-29) - fill in
// their facts from src/legal.js, so a number changed there is changed everywhere: the contact address (or "not set yet"),
// the days. privacy.html also shows this device's online player id (to quote in a data
// request) and can remove the online data this device keeps. A plain external module: the pages carry no inline script
// (the site's CSP: tools/release/_headers).
import { LEGAL, contactOk } from './legal.js';

const ONLINE_KEYS = /^bs\.(mp|voice)\./;   // what online play keeps on this device (main.js, src/multiplayer/*): name, code, token, mutes, voice choices
// (and an old bs.mp.age answer, if the game hasn't cleared it yet: src/multiplayer/age.js - the age question is gone)

/** the player id inside this device's last online token ('v1.<base64url JSON>.<signature>': server/session.mjs) or '' */
export function playerIdFrom(token) {
  try {
    const part = String(token || '').split('.')[1]; if (!part) return '';
    const j = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')));
    return typeof j.pid === 'string' && /^p_[0-9a-f]{20}$/.test(j.pid) ? j.pid : '';
  } catch { return ''; }
}
/** the keys online play keeps on this device */
export function onlineKeys(ls) { const out = []; try { for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (ONLINE_KEYS.test(k)) out.push(k); } } catch { /* */ } return out; }

export function fill(doc = document, ls = (() => { try { return localStorage; } catch { return null; } })()) {
  for (const el of doc.querySelectorAll('[data-legal="contact"]')) {
    el.textContent = '';
    if (contactOk()) { const a = doc.createElement('a'); a.href = 'mailto:' + LEGAL.contact; a.textContent = LEGAL.contact; el.appendChild(a); }
    else { el.textContent = '(the safety email address is not set up yet - it will be here before online play opens to everyone)'; el.classList.add('unset'); }
  }
  for (const el of doc.querySelectorAll('[data-legal-n]')) { const v = LEGAL[el.dataset.legalN]; if (v != null) el.textContent = String(v); }
  for (const el of doc.querySelectorAll('[data-legal-href]')) { const v = LEGAL[el.dataset.legalHref]; if (/^https:\/\//.test(v || '')) el.href = v; }
  const id = doc.getElementById('your-id');
  if (id) { const pid = ls ? playerIdFrom(ls.getItem('bs.mp.prev')) : ''; id.textContent = pid || 'none on this device (you have not played online here)'; }
  const btn = doc.getElementById('forget-device'), said = doc.getElementById('forget-said');
  if (btn && ls) btn.onclick = () => {
    const keys = onlineKeys(ls);
    if (!keys.length) { if (said) said.textContent = 'This device keeps no online data.'; return; }
    if (!confirm('Remove your online name, test code, sign-in, mutes and voice settings from this device? Your saved game stays.')) return;
    for (const k of keys) { try { ls.removeItem(k); } catch { /* */ } }
    if (said) said.textContent = `Done: ${keys.length} item(s) removed from this device.`;
    if (id) id.textContent = 'none on this device';
  };
  return true;
}
if (typeof document !== 'undefined') { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => fill()); else fill(); }
