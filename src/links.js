// The game's community links (docs/PLAYER_ESSENTIALS_BRIEF.md section 11). Only real owner-provided URLs; an unset ('') link is hidden.
export const COMMUNITY_LINKS = { discord: 'https://discord.gg/8jf27k9SKq', creator: 'https://x.com/SohybQS', support: 'https://ko-fi.com/brisbanestreets/donate', feedback: '' };

/**
 * Every element marked data-community="<name>" gets that link's href and is shown; an unset link stays hidden.
 * Plain anchors opening in a new tab (target="_blank" rel="noopener", set in index.html): the game keeps loading /
 * running behind. No widget, no third-party script. Safe to call more than once.
 */
export function mountCommunityLinks(doc = globalThis.document, links = COMMUNITY_LINKS) {
  if (!doc) return 0;
  let shown = 0;
  for (const el of doc.querySelectorAll('[data-community]')) {
    const url = links[el.dataset.community] || '';
    const ok = /^https:\/\/[^\s"'<>]+$/.test(url);
    if (ok) { el.href = url; el.hidden = false; shown++; } else { el.removeAttribute('href'); el.hidden = true; }
  }
  return shown;
}
