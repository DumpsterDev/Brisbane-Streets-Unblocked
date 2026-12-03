// In-app browsers: a link tapped inside TikTok, Instagram, Facebook, Messenger or Snapchat opens in that app's own
// web view, not Safari or Chrome. The game still runs there (nothing is blocked), but those views are worse at it:
//   - no Fullscreen API that works (iOS never has one; Android web views have it only if the app wires it up, and these
//     don't), so no landscape lock either: held upright the game turns itself (src/device.js view), as on an iPhone
//   - the apps lock themselves to portrait, so turning the phone does nothing: the self-turned stage is what you get
//   - sound needs the Play tap like Safari (unlocked there, src/audio.js unlockAudio), and the app's own audio session
//     can stay "ambient": the ring / silent switch mutes the game in some of them
//   - memory: the web view shares the app's budget on Android and is killed sooner than a Chrome tab
// So the title screen shows a small bar in those apps (never in Safari or Chrome): "For the best experience open in
// Safari / Chrome", how (iOS: ••• → Open in browser; Android: ⋮ → Open in Chrome), and a Copy link button. It can be
// closed (remembered for the session) and never blocks Play. Detected from the user agent: the apps say who they are
// there and nowhere else. ?inapp=<app> (tiktok, instagram, facebook, messenger, snapchat) forces it for testing.
import { copyText, shareUrl } from './share.js';

export const IN_APP_NAMES = { tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', messenger: 'Messenger', snapchat: 'Snapchat' };

/** ua -> { app, name, os: 'ios' | 'android' | 'other' } or null (a real browser) */
export function detectInApp(ua = (typeof navigator !== 'undefined' ? navigator.userAgent : ''), search = (typeof location !== 'undefined' ? location.search : '')) {
  const s = String(ua || '');
  const ios = /iPhone|iPad|iPod/i.test(s), android = /Android/i.test(s);
  const os = ios ? 'ios' : android ? 'android' : 'other';
  const forced = /[?&]inapp=([a-z]+)/i.exec(search || '');
  if (forced) return IN_APP_NAMES[forced[1].toLowerCase()] ? { app: forced[1].toLowerCase(), name: IN_APP_NAMES[forced[1].toLowerCase()], os } : null;
  let app = null;
  if (/musical_ly|BytedanceWebview|Bytedance|ByteLocale|\btrill_\d|TikTok/i.test(s)) app = 'tiktok';
  else if (/\bInstagram\b/i.test(s)) app = 'instagram';
  else if (/MessengerForiOS|FB_IAB\/(MESSENGER|Orca-Android)|FBAN\/Messenger|\bMessengerLite/i.test(s)) app = 'messenger';
  else if (/FBAN\/|FBAV\/|FB_IAB\/|FB4A|FBIOS|\[FB/i.test(s)) app = 'facebook';
  else if (/\bSnapchat\b/i.test(s)) app = 'snapchat';
  return app ? { app, name: IN_APP_NAMES[app], os } : null;
}

/** what to tap, per platform */
export function inAppHelp(info) {
  if (!info) return null;
  const browser = info.os === 'ios' ? 'Safari' : info.os === 'android' ? 'Chrome' : 'Safari or Chrome';
  const how = info.os === 'ios' ? 'Tap ••• then Open in browser' : info.os === 'android' ? 'Tap ⋮ then Open in Chrome' : 'Use the ••• menu: Open in browser';
  return { browser, how, title: `For the best experience open in ${browser}` };
}

const KEY = 'bs.inappBar';

/** The title-screen bar. -> the element (or null when this is a real browser / it was closed this session) */
export function mountInAppBar({ host = document.querySelector('.launch-shell'), info = detectInApp() } = {}) {
  if (!info || !host) return null;
  document.documentElement.classList.add('inapp', 'inapp-' + info.app);
  // (index.html's boot supervisor puts the bar up before any of the game has downloaded - __boot.early(), the audit of
  //  2026-11-10 - with its own Copy link and close: this adopts it, never a second bar)
  const early = document.getElementById('inapp-bar');
  if (early) { early.dataset.app = info.app; early.dataset.os = info.os; return early; }
  try { if (sessionStorage.getItem(KEY) === 'closed') return null; } catch { /* no storage: show it */ }
  const help = inAppHelp(info);
  const bar = document.createElement('div');
  bar.id = 'inapp-bar'; bar.setAttribute('role', 'note'); bar.dataset.app = info.app; bar.dataset.os = info.os;
  bar.innerHTML = `<div class="ib-txt"><b>${help.title}</b><span>You're in ${info.name}'s browser. ${help.how}.</span></div>
    <div class="ib-act"><button type="button" class="ib-copy">Copy link</button><button type="button" class="ib-x" aria-label="Close">×</button></div>
    <input class="ib-url" type="text" readonly hidden aria-label="Link to copy"><span class="ib-msg" aria-live="polite"></span>`;
  host.insertBefore(bar, host.firstChild);
  const msg = bar.querySelector('.ib-msg'), url = bar.querySelector('.ib-url');
  bar.querySelector('.ib-copy').addEventListener('click', async e => {
    e.stopPropagation();
    const link = shareUrl();
    const how = await copyText(link);
    if (how) { msg.textContent = `Link copied: paste it into ${help.browser}.`; bar.dataset.copied = how; }
    else { url.value = link; url.hidden = false; url.focus(); url.select(); msg.textContent = 'Copy the link above.'; bar.dataset.copied = 'manual'; }
  });
  bar.querySelector('.ib-x').addEventListener('click', e => {
    e.stopPropagation(); bar.remove();
    try { sessionStorage.setItem(KEY, 'closed'); } catch { /* fine */ }
  });
  return bar;
}
