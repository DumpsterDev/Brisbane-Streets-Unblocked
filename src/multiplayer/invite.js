// Playing online with your mates (2026-10-28, the feel stream): an "Invite a mate" link from the pause menu. Small and
// loaded with the page (the title needs it before src/multiplayer/online.js loads). One room for everyone since 2026-10-30
// (the owner: MAX_ROOMS 1, no room choice on the title), so an invite just brings your mate online with you.
//   ?join=Brisbane%2001   an invite: the title says your mate is online and Play online asks the lobby for that room (it
//                         says yes when the room has a seat and is within the room limit - server/lobby.mjs pick; else
//                         the usual placing, which is that same one room)
// Never anything secret in a link: no test code, no name, no session token - only a room's public name, checked
// against the lobby's pattern ("Brisbane 01" ...) before it is shown or sent anywhere.
export const ROOM_RE = /^Brisbane \d{2}$/;

/** the room an invite link names, or '' */
export function inviteRoom(search = (typeof location !== 'undefined' ? location.search : '')) {
  let q; try { q = new URLSearchParams(search || ''); } catch { return ''; }
  const r = (q.get('join') || '').replace(/\s+/g, ' ').trim();
  return ROOM_RE.test(r) ? r : '';
}
/** the link that invites a mate to a room: this page, with nothing but ?join= (never ?code=, ?name=, ?mp=) */
export function inviteUrl(room, loc = (typeof location !== 'undefined' ? location : null)) {
  if (!ROOM_RE.test(room || '') || !loc) return '';
  return `${loc.origin}${loc.pathname}?join=${encodeURIComponent(room)}`;
}

/** share the invite: the phone's share sheet, else the clipboard, else the link shown to copy. -> how it went */
export async function shareInvite(room, toast = () => {}) {
  const url = inviteUrl(room); if (!url) { toast('No room to invite to yet.', 3); return 'none'; }
  const text = `Come play Brisbane Streets online with me - I'm in ${room}.`;
  try { if (navigator.share) { await navigator.share({ title: 'Brisbane Streets', text, url }); return 'shared'; } } catch (err) { if (err && err.name === 'AbortError') return 'cancelled'; }
  try { await navigator.clipboard.writeText(url); toast(`Invite link copied: send it to your mate (${room}).`, 4); return 'copied'; } catch { /* no clipboard here */ }
  toast(`Your mate can join you: ${url}`, 8); return 'shown';
}

/** the pause menu's "Invite a mate" line while online. o: { card (the pause menu's card), room () -> the room's name, toast } -> { update(), remove() } */
export function mountInvite({ card, room, toast } = {}) {
  if (typeof document === 'undefined' || !card) return null;
  const p = document.createElement('p'); p.className = 'mp-invite'; p.id = 'mp-invite';
  const b = document.createElement('button'); b.type = 'button'; b.id = 'mp-invite-btn';
  const small = document.createElement('span'); small.className = 'dim'; small.textContent = ' A link to your room (no code or name in it).';
  // what happened, in the card itself (the game's toast is hidden while the pause menu is open: the review, 2026-10-28),
  // and the link to copy by hand where neither sharing nor the clipboard works (http, a refused permission, an app's browser)
  const said = document.createElement('span'); said.className = 'mp-invite-said'; said.setAttribute('role', 'status'); said.setAttribute('aria-live', 'polite'); said.style.cssText = 'display:block;margin-top:6px';
  const field = document.createElement('input'); field.type = 'text'; field.readOnly = true; field.className = 'mp-invite-link'; field.setAttribute('aria-label', 'Invite link'); field.hidden = true;
  field.style.cssText = 'display:block;width:100%;box-sizing:border-box;margin-top:6px;font:500 14px/1.3 system-ui,Arial,sans-serif;padding:8px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.08);color:#fff';
  field.addEventListener('focus', () => { try { field.select(); } catch { /* */ } });
  p.append(b, small, said, field);
  const actions = card.querySelector('.pause-actions');
  if (actions && actions.nextSibling) card.insertBefore(p, actions.nextSibling); else card.appendChild(p);
  b.addEventListener('click', async () => {
    const how = await shareInvite(room(), (t, s) => { said.textContent = t; try { toast?.(t, s); } catch { /* */ } });
    if (how === 'shown') { said.textContent = 'Copy this link and send it to your mate:'; field.value = inviteUrl(room()); field.hidden = false; try { field.focus(); field.select(); } catch { /* */ } }
    else if (how === 'shared') said.textContent = 'Invite sent.';
  });
  const update = () => { const r = room(); p.hidden = !ROOM_RE.test(r || ''); b.textContent = `Invite a mate to ${r || 'your room'}`; said.textContent = ''; field.hidden = true; field.value = ''; };
  update();
  let mo = null; try { if (typeof MutationObserver !== 'undefined' && card.parentElement) { mo = new MutationObserver(update); mo.observe(card.parentElement, { attributes: true, attributeFilter: ['class'] }); } } catch { mo = null; }   // (the menu opening: the room's name as it is now - a reconnect can land in another)
  return { update, remove() { try { mo?.disconnect(); p.remove(); } catch { /* */ } } };
}
/** why joining failed, in words (the connecting screen: main.js gateOnline) - never the raw browser error ("[Failed to fetch]") */
export function joinWhy(why) {
  const w = String(why || '');
  if (!w) return '';
  if (/failed to fetch|load failed|networkerror|network error|err_internet|offline/i.test(w)) return ' (no connection to the online service)';
  if (/session 5\d\d|sessions_unavailable|unavailable/i.test(w)) return ' (the online service is down for a moment)';
  if (/session 429/.test(w)) return ' (too many tries: wait a minute)';
  if (/turnstile/i.test(w)) return ' (the security check did not finish)';
  if (/abort|timeout|timed out/i.test(w)) return ' (it took too long)';
  if (/HTTP 404|HTTP 5\d\d|collision/i.test(w)) return " (the room's streets did not load)";
  return '';
}
