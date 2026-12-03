// The AI characters: what the player is told, and their switch (the data audit, 2026-10-29: docs/legal/DATA_MAP.md).
//   - The talk box always says the replies are written by AI and not to type personal info; the first time it also
//     says where the words go (our server in Singapore, an AI service in the USA). noticeLine() is that text.
//   - Before the first AI request of any kind (talk, reactions, chatter, the session's Cloudflare check) the player has
//     seen the notice (the second audit, 2026-10-29: the AI session and reactions started at page load, before any
//     notice). The owner's one-time notice (2026-10-30): a small card (ask()) the FIRST time the player talks or types to
//     an AI character - not at join, not every time - "AI characters / Messages and voice you send ... See Privacy for
//     details." [Continue]. Until then the characters use the game's own lines. Kept on the device ('bs.ai.seen'; no
//     storage: once per page). The talk box keeps its AI off switch.
//   - The switch: AI characters off = no AI session (no Cloudflare check; a session already open stops refreshing), no
//     AI request of any kind (talk, reactions, chatter) and no microphone; the characters use the game's own lines and
//     nothing typed goes to the AI. (Online, the players near you still see what you say to a character, like chat.)
//     Kept in localStorage 'bs.ai.off' ('1'); the talk box has the button both ways.
//   - The microphone (hold U / the phone's Say button) uses the browser's own speech recognition, which sends the voice
//     to the browser maker (Google for Chrome, Microsoft for Edge, Apple for Safari). Before it opens the first time the
//     player is told so (micNotice), once ('bs.ai.mic').
//   - The help card: when what the player said sounds like self-harm, abuse or disordered eating (src/talksafety.js, or
//     the server's answer safety: 'help' + help_topic), an out-of-character card with the services for that topic
//     (Kids Helpline, Lifeline, 1800RESPECT, eSafety, Butterfly, findahelpline.com outside Australia). Never voiced.
// Everything here works without a DOM (tests) and without storage (a private window: AI on, notices shown each visit).
import { HELP_TEXTS, HELP_LINKS } from './talksafety.js';

export const KEY_OFF = 'bs.ai.off', KEY_SEEN = 'bs.ai.seen', KEY_MIC = 'bs.ai.mic';
// the Privacy page (privacy.html, shipped with the game): the notice card and the talk box link to it
export const PRIVACY_URL = 'privacy.html';
export const NOTICE_TITLE = 'AI characters';
export const NOTICE_FIRST = "Messages and voice you send to AI characters are processed by third-party AI services to generate their responses. See Privacy for details. Don't share sensitive personal information.";
export const NOTICE_BUTTON = 'Continue';
export const NOTICE_SHORT = 'AI replies · keep personal info to yourself';
export const NOTICE_OFF = "AI characters are off: they answer with the game's own lines, nothing you type goes to the AI and talking out loud is off. (Online, the players near you still see what you say, like chat.)";
export const TOAST_OFF = "AI characters off: the game's own lines, nothing you type goes to the AI";
export const MIC_NOTICE = "Talking out loud uses your browser's speech recognition: your voice goes to the browser's maker (Google for Chrome, Microsoft for Edge, Apple for Safari) to be turned into text, then the text goes to the AI like typed words. Hold it again to talk.";

const store = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };
const get = k => { try { return store()?.getItem(k) ?? null; } catch { return null; } };
const set = (k, v) => { try { if (v == null) store()?.removeItem?.(k); else store()?.setItem(k, v); } catch { /* private window */ } };

const listeners = new Set();
const mem = { seen: false, mic: false, helpT: -1e9, asked: false, then: null };   // (no storage: once per page)

export const aiConsent = {
  /** may the game use the AI characters at all? */
  get on() { return get(KEY_OFF) !== '1'; },
  /** has the player been shown the AI notice (the talk box's full notice, or the ask() card)? */
  get seen() { return get(KEY_SEEN) === '1' || mem.seen; },
  /** the player has been told (the card's OK): AI requests may start */
  accept() { mem.seen = true; set(KEY_SEEN, '1'); for (const f of listeners) { try { f(this.on); } catch { /* */ } } },
  /** the one-time notice card, the first time the player talks or types to an AI character -> true when shown now.
   *  Continue = told (accept), then then() - e.g. open the talk box they asked for. While it is up, a second ask with a
   *  then() only changes what Continue does next. */
  ask(then = null) {
    if (this.seen) return false;
    if (then) mem.then = then;
    if (mem.asked) return false;
    mem.asked = true;
    card(NOTICE_FIRST, PRIVACY_URL ? [['Privacy', PRIVACY_URL]] : [], 'ask', [
      [NOTICE_BUTTON, () => { const f = mem.then; mem.then = null; aiConsent.accept(); try { f?.(); } catch { /* */ } }],
    ], NOTICE_TITLE);
    return true;
  },
  set(on) { set(KEY_OFF, on ? null : '1'); for (const f of listeners) { try { f(!!on); } catch { /* */ } } },
  onChange(f) { listeners.add(f); return () => listeners.delete(f); },
  /** the talk box's line: the full notice the first time, then the short label; when off, what off means */
  noticeLine() {
    if (!this.on) return { text: NOTICE_OFF, button: 'Turn AI characters on', full: true };
    const first = get(KEY_SEEN) !== '1' && !mem.seen;
    if (first) { mem.seen = true; set(KEY_SEEN, '1'); }
    return { text: first ? NOTICE_FIRST : NOTICE_SHORT, button: 'Turn AI off', full: first };
  },
  /** first time the microphone would open: true = show the notice now (and don't open it this time) */
  micNoticeDue() {
    if (get(KEY_MIC) === '1' || mem.mic) return false;
    mem.mic = true; set(KEY_MIC, '1');
    return true;
  },
  /** the help card for a topic ('self_harm' | 'abuse' | 'eating'; at most once a minute) */
  help(now = Date.now(), topic = 'self_harm') {
    if (now - mem.helpT < 60000) return false;
    mem.helpT = now;
    const t = HELP_TEXTS[topic] ? topic : 'self_harm';
    card(HELP_TEXTS[t], HELP_LINKS[t], 'help');
    return true;
  },
  /** a notice card (the microphone's) */
  notice(text) { card(text, [], 'notice'); },
  /** (tests) forget this page's memory */
  _reset() { mem.seen = mem.mic = mem.asked = false; mem.helpT = -1e9; mem.then = null; },
};
try { if (typeof window !== 'undefined') window.__aiConsent = aiConsent; } catch { /* */ }

let cardEl = null;
function card(text, links, kind, buttons = [['OK', null]], title = '') {
  try {
    if (typeof document === 'undefined' || !document.body) return;
    if (!cardEl) {
      cardEl = document.createElement('div');
      cardEl.id = 'aicard';
      cardEl.setAttribute?.('role', 'dialog');
      document.body.appendChild(cardEl);
    }
    const c = cardEl;
    c.style.cssText = 'position:fixed;left:50%;top:14%;transform:translateX(-50%);z-index:60;max-width:min(560px,calc(100vw - 32px));'
      + 'background:rgba(12,16,24,.95);color:#fff;font:15px/1.45 system-ui;padding:14px 16px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.5);'
      + (kind === 'help' ? 'border:2px solid #7fd3ff' : 'border:1px solid rgba(255,255,255,.2)');
    c.textContent = '';
    if (title) { const h = document.createElement('div'); h.className = 'aicard-title'; h.style.cssText = 'font-weight:700;margin-bottom:4px'; h.textContent = title; c.appendChild(h); }
    const p = document.createElement('div'); p.className = 'aicard-text'; p.textContent = text; c.appendChild(p);
    const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;margin-top:10px;align-items:center';
    for (const [label, href] of links) {
      const a = document.createElement('a'); a.textContent = label; a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.style.cssText = 'color:#7fd3ff'; row.appendChild(a);
    }
    buttons.forEach(([label, fn], i) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      b.style.cssText = (i ? '' : 'margin-left:auto;') + 'padding:6px 14px;border-radius:8px;border:0;font:14px system-ui;cursor:pointer';
      b.addEventListener('click', () => { c.style.display = 'none'; try { fn?.(); } catch { /* */ } });
      row.appendChild(b);
    });
    c.appendChild(row);
    c.style.display = 'block';
    if (kind === 'notice') setTimeout(() => { c.style.display = 'none'; }, 12000);   // (the help and ask cards stay until a button)
  } catch { /* a partial DOM */ }
}
