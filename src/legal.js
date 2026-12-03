// The game's legal and safety facts in one place (the legal pass, 2026-10-29; simplified by the owner 2026-10-30:
// docs/legal/SAFETY_NOTE.md - no age question, voice and the AI characters open to everyone). Read by the three pages
// that ship with the game (terms.html, privacy.html, safety.html, through src/legal_page.js) and the online server
// (server/safety.mjs: the ban message, the reports' due times, the retention sweep). Change a number here and the pages
// say the new one.
//
// `contact` is the safety email, read every day (set by the owner, 2026-10-30). The pages show it; without a usable one
// they say "not set yet" and tools/deploy/deploy_mp.mjs refuses to deploy the production online server
// (tools/test_legal.mjs). That is the only code gate left (docs/legal/SAFETY_NOTE.md "Owner to do").
export const LEGAL = Object.freeze({
  contact: 'brisbanestreets2@gmail.com',   // the safety email (the owner, 2026-10-30) - read every day
  updated: '30 October 2026',          // the pages' "last updated" date
  draft: false,                        // no DRAFT banners (the owner, 2026-10-30)
  urgentHours: 24,                     // reports of threats, sexual messages, grooming or self-harm: we aim to look within this (the owner page's due time)
  normalHours: 48,                     // every other report or complaint (the owner page's due time; the pages promise no number)
  reportsDays: 90,                     // a report's chat lines and names are deleted after this (unless kept for the police)
  recordYears: 5,                      // the slim record of each report and complaint (date, reason, action: no chat, no names)
  aiDays: 30,                          // what is said to the AI characters, on the AI server
  statsDays: 180, crashDays: 30,       // play stats, crash reports (the AI server)
  addressDays: 7,                      // a scrambled address code kept with a ban; the AI server's web logs
  esafety: 'https://www.esafety.gov.au/report',
  oaic: 'https://www.oaic.gov.au/privacy/privacy-complaints',
});
/** a usable contact address (the owner's, once set) */
export const contactOk = (s = LEGAL.contact) => /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[a-z]{2,}$/i.test(String(s || ''));
/** the line the online server adds to a ban: where to appeal (kept short: the join refusal's close reason is cut at 100 characters - server/worker.mjs refuse) */
export function appealText(code) {
  const c = String(code || '').replace(/[^0-9A-F]/gi, '').slice(0, 8).toUpperCase();
  return c ? `Ban code ${c} (appeal: see Safety).` : '(Appeal: see Safety.)';
}
