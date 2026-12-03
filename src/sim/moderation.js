// Online safety, shared by both ends (2026-10-28, the safety stream; the audit's C1 / H20): the word filter that sees
// through lookalike letters, the display-name rules (reserved roles, no blank or "Zalgo" names, the duplicate key), and
// the safety messages' wire format (src/sim/net.js MSG 50-53). The room (server/moderation.mjs) is the authority: it
// filters every name, chat line, nearby line and NPC-talk caption before anyone else sees it. The browser
// (src/multiplayer/safety*.js) runs the same rules for instant feedback (your own line before it is sent, the name on
// the title screen) and again over what it receives. No dependencies besides the wire's Writer / Reader.
//
// What the filter does (moderate):
//   - folds each character to a plain a-z "skeleton": compatibility forms (fullwidth, maths letters, circled, ligatures),
//     accents and stacked marks stripped, Greek / Cyrillic / Armenian / Cherokee / small-capital lookalikes, leetspeak
//     (4 -> a, 3 -> e, 0 -> o, 1 and | -> i or l, $ and 5 -> s, @ -> a ...), the regional-indicator letters
//   - reads the skeleton as words, and also as words rejoined across spacing tricks ("f u c k", "f.u.c.k", "sh it"),
//     stretched letters ("fuuuck"), and as one squashed run for the worst words
//   - level 2 (BLOCK): slurs, telling someone to kill themselves, asking for nudes, nazi slogans: the line is not sent
//   - level 1 (MASK): swearing and sexual words are starred out ("f***"); links, email addresses and phone numbers are
//     replaced ("[link hidden]"): strangers can't pull a kid off to another app; street addresses, schools and social
//     handles too ("[address hidden]", "[school hidden]", "[handle hidden]": src/talksafety.js)
//   - level 0: as typed (control characters, bidi overrides, zero-width marks and Zalgo stacks still cleaned)
// A filter is not moderation on its own (docs/online/SAFETY.md): mute, report and the owner's tools sit on top of it.
import { MSG, MSG_ADMIN, Writer, Reader } from './net.js';
import { redactPersonal } from '../talksafety.js';   // (addresses, schools, handles: the same rules as the AI talk)

export const LEVEL = Object.freeze({ ok: 0, mask: 1, block: 2 });

// ---------------------------------------------------------------- the skeleton: any lookalike -> a-z
const CONF = {};
const conf = (chars, to) => { for (const c of chars) CONF[c] = to; };
// Greek (upper first: some capitals look like Latin letters their lower case doesn't)
conf('Αα', 'a'); conf('Ββ', 'b'); conf('Εε', 'e'); conf('Ζ', 'z'); conf('Η', 'h'); conf('η', 'n'); conf('Ιι', 'i'); conf('Κκ', 'k');
conf('Μ', 'm'); conf('μ', 'u'); conf('Ν', 'n'); conf('ν', 'v'); conf('Οοσ', 'o'); conf('Ρρ', 'p'); conf('Ττ', 't'); conf('Υϒ', 'y'); conf('υ', 'u');
conf('Χχ', 'x'); conf('ω', 'w'); conf('Ϲϲς', 'c'); conf('δ', 'd'); conf('γ', 'y'); conf('π', 'n');
// Cyrillic
conf('Аа', 'a'); conf('ВвБбЬьЪъ', 'b'); conf('Сс', 'c'); conf('ЕеЭэ', 'e'); conf('Һһ', 'h'); conf('Нн', 'h'); conf('Іі', 'i'); conf('Јј', 'j');
conf('Кк', 'k'); conf('Мм', 'm'); conf('Оо', 'o'); conf('Рр', 'p'); conf('Ѕѕ', 's'); conf('Тт', 't'); conf('Хх', 'x'); conf('УуҮү', 'y');
conf('Ԁԁ', 'd'); conf('Ԛԛ', 'q'); conf('ԜԝШшЩщ', 'w'); conf('Ӏӏ', 'l'); conf('Пп', 'n'); conf('Лл', 'n'); conf('Ии', 'u'); conf('Цц', 'u');
conf('Гг', 'r'); conf('Яя', 'r'); conf('Дд', 'd'); conf('Чч', 'y');
// Armenian, Cherokee, Latin small capitals and other Latin lookalikes
conf('օ', 'o'); conf('ս', 'u'); conf('հ', 'h'); conf('ո', 'n'); conf('ց', 'g'); conf('զ', 'q');
conf('Ꭺ', 'a'); conf('Ᏼ', 'b'); conf('Ꮯ', 'c'); conf('Ꭰ', 'd'); conf('Ꭼ', 'e'); conf('Ꮐ', 'g'); conf('Ꮋ', 'h'); conf('Ꭻ', 'j'); conf('Ꮶ', 'k');
conf('Ꮮ', 'l'); conf('Ꮇ', 'm'); conf('Ꮲ', 'p'); conf('Ꮪ', 's'); conf('Ꭲ', 't'); conf('Ꮩ', 'v'); conf('Ꮃ', 'w'); conf('Ꮓ', 'z');
conf('ᴀɑɒ', 'a'); conf('ʙƀ', 'b'); conf('ᴄɔ', 'c'); conf('ᴅđð', 'd'); conf('ᴇɛ', 'e'); conf('ƒ', 'f'); conf('ɢɡǥ', 'g'); conf('ʜħ', 'h');
conf('ɪɩıɨ', 'i'); conf('ᴊȷ', 'j'); conf('ᴋ', 'k'); conf('ʟł', 'l'); conf('ᴍ', 'm'); conf('ɴ', 'n'); conf('ᴏøɵ', 'o'); conf('ᴘþ', 'p');
conf('ꞯ', 'q'); conf('ʀ', 'r'); conf('ꜱ', 's'); conf('ᴛŧ', 't'); conf('ᴜʉ', 'u'); conf('ᴠ', 'v'); conf('ᴡ', 'w'); conf('ᴢ', 'z');
conf('ß', 'ss'); conf('æ', 'ae'); conf('œ', 'oe');
// (the server fixes, 2026-10-28: scripts the filter let through unchanged - a slur spelt in Lisu read as level 0, 'ꓮꓓꓟꓲꓠ'
// passed the role check - and the "fancy text" generators' favourites)
// Lisu (the Fraser alphabet: Latin capitals, some turned)
conf('ꓐ', 'b'); conf('ꓑ', 'p'); conf('ꓓꓷ', 'd'); conf('ꓔ', 't'); conf('ꓖꓭ', 'g'); conf('ꓗꓘ', 'k'); conf('ꓙ', 'j'); conf('ꓚꓛ', 'c'); conf('ꓜ', 'z');
conf('ꓝꓞ', 'f'); conf('ꓟ', 'm'); conf('ꓠ', 'n'); conf('ꓡꓶ', 'l'); conf('ꓢ', 's'); conf('ꓣꓤ', 'r'); conf('ꓦ', 'v'); conf('ꓧ', 'h'); conf('ꓪ', 'w');
conf('ꓫ', 'x'); conf('ꓬꓨ', 'y'); conf('ꓮꓯ', 'a'); conf('ꓰꓱ', 'e'); conf('ꓲ', 'i'); conf('ꓳ', 'o'); conf('ꓴꓵ', 'u');
// Coptic (both cases)
conf('Ⲁⲁ', 'a'); conf('Ⲃⲃ', 'b'); conf('Ⲅⲅ', 'r'); conf('Ⲇⲇ', 'd'); conf('Ⲉⲉ', 'e'); conf('Ⲍⲍ', 'z'); conf('Ⲏⲏ', 'h'); conf('ⲐⲑⲞⲟ', 'o'); conf('Ⲓⲓ', 'i');
conf('Ⲕⲕ', 'k'); conf('Ⲙⲙ', 'm'); conf('Ⲛⲛ', 'n'); conf('Ⲡⲡ', 'n'); conf('Ⲣⲣ', 'p'); conf('Ⲥⲥ', 'c'); conf('Ⲧⲧ', 't'); conf('Ⲩⲩ', 'y'); conf('Ⲭⲭ', 'x'); conf('Ⲱⲱ', 'w');
// more Cherokee capitals (the lower case ones are folded to these: fold() tries the upper case too)
conf('ᎡᏒ', 'r'); conf('Ꭵ', 'i'); conf('Ꭹ', 'y'); conf('Ꮎ', 'o'); conf('Ꮒ', 'h'); conf('Ꮟ', 'b'); conf('Ꮤ', 'w'); conf('Ꮥ', 's'); conf('Ᏻ', 'g');
// Canadian syllabics and runes as the fancy-text sites use them
conf('ᗩᗅ', 'a'); conf('ᗷᛒ', 'b'); conf('ᑕ', 'c'); conf('ᗪ', 'd'); conf('ᗴ', 'e'); conf('ᖴ', 'f'); conf('ᕼ', 'h'); conf('ᒍ', 'j'); conf('ᛕ', 'k'); conf('ᒪ', 'l');
conf('ᗰᛖ', 'm'); conf('ᑎ', 'n'); conf('ᑭ', 'p'); conf('ᑫ', 'q'); conf('ᖇᚱ', 'r'); conf('ᔕ', 's'); conf('ᑌ', 'u'); conf('ᐯ', 'v'); conf('ᗯ', 'w'); conf('᙭ᚷ', 'x'); conf('ᘔ', 'z'); conf('ᛁ', 'i');
// symbols that read as letters
conf('€', 'e'); conf('¢', 'c'); conf('¥', 'y'); conf('§', 's'); conf('®', 'r'); conf('©', 'c');
// leetspeak ('1' and '|' read either way: both readings are checked)
const LEET = { '0': 'o', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i', '+': 't' };
const MARKS = /[\p{M}\p{Cf}]/gu;
/** a code point's skeleton (a-z, or something else that is not a letter) */
function fold(ch, one) {
  const cp = ch.codePointAt(0);
  if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return String.fromCharCode(97 + cp - 0x1f1e6);   // (regional indicators: the flag letters)
  if (cp >= 0x1f150 && cp <= 0x1f169) return String.fromCharCode(97 + cp - 0x1f150);   // (negative circled letters)
  if (cp >= 0x1f170 && cp <= 0x1f189) return String.fromCharCode(97 + cp - 0x1f170);   // (negative squared letters)
  if (ch === '1' || ch === '|') return one;
  let out = '';
  for (const c of ch.normalize('NFKD').replace(MARKS, '')) {
    const m = CONF[c] ?? LEET[c];
    if (m) { out += m; continue; }
    const l = c.toLowerCase();
    out += CONF[l] ?? CONF[c.toUpperCase()] ?? l;   // (the upper case too: lower-case Cherokee is read as its capital)
  }
  return out;
}
/** the skeleton of a text: { s (lower-case, folded), map (each skeleton char -> its code point in cps), cps } */
export function skeleton(text, one = 'i') {
  const cps = Array.from(String(text ?? ''));
  let s = ''; const map = [];
  for (let i = 0; i < cps.length; i++) { const f = fold(cps[i], one); for (let k = 0; k < f.length; k++) { s += f[k]; map.push(i); } }
  return { s, map, cps };
}

// ---------------------------------------------------------------- the words
// level: 2 block, 1 mask. 'sub': also caught inside a longer word (only stems no ordinary word contains: ALLOW below
// holds the few that do). Suffixes (s, es, ed, er, ers, ing, in, y, z) are taken off before an exact match.
const W = {};
const words = (level, list, sub = false) => { for (const w of list.split(' ')) if (w) W[w] = { level, sub }; };
words(2, 'nigger nigga niggas niggers faggot faggots', true);
words(2, 'fag fags coon coons chink chinks gook gooks spic spics kike kikes wetback wetbacks abo abos boong boongs tranny trannies retard retards retarded rape raped raping rapist kys');
words(2, 'paki pakis wog wogs chinky chinkies beaner beaners towelhead towelheads raghead ragheads darkie darkies poofter poofters');   // (2026-11-05: the AI no longer strikes a short fragment on its own word, so the short slurs it used to catch are spelt out here)
words(2, 'nigha nighas', true);   // (a spelling the word list missed: inside a longer word too - no ordinary word holds it)
words(1, 'fuck motherfuck cunt shit bitch whore', true);
words(1, 'fck fk fuk fuq fucc phuck shite shitty bitches bastard bastards dick dicks dickhead cock cocks cocksucker pussy pussies ass arse asshole arsehole assholes arseholes wank wanker wankers wanking twat twats slut sluts piss pissed prick pricks bellend tosser douche douchebag dyke dykes');
words(1, 'porn porno sex sexy nude nudes naked boob boobs tits tit titty titties penis vagina dildo cum jizz horny orgasm blowjob handjob milf hentai onlyfans pedo pedophile paedo paedophile');
/** words that hold a stem but are fine (the Scunthorpe problem) */
const ALLOW = new Set('scunthorpe shitake snigger sniggers sniggering sniggered niggle niggles niggling niggled niger nigeria nigerian cocktail cocktails cockatoo cockatoos cockroach cockroaches peacock peacocks hancock shuttlecock woodcock cockpit cockpits cocky dickens dickinson analysis analyst cumulus cucumber cumbersome sextant sextet sussex essex middlesex titan titanic title titles titled tittle assess assessment assassin assassins bass class classic grass glass mass pass passage compass harass embassy hassle lass sass brass crass massive passion passive scrap scraps therapist therapists grape grapes drape drapes rapeseed piston spice spices spicy spicer abode aboard about above abort cocoon cocoons raccoon raccoons tycoon tycoons coonawarra retardant shiitake spiced cumin'.split(' '));
const SUFFIX = ['', 's', 'es', 'ed', 'er', 'ers', 'ing', 'in', 'y', 'z', 'ez'];
/** phrases (the words joined by single spaces), level 2 */
const PHRASES = ['kill yourself', 'kill urself', 'kill ur self', 'kill your self', 'kill yaself', 'kill yourselves', 'neck yourself', 'hang yourself', 'end yourself', 'end your life',
  'send nudes', 'send nude', 'send nudez', 'send noods', 'send noodz', 'send nudz', 'heil hitler', 'sieg heil', 'white power'];
/** the worst, caught even squashed together with no gaps ("ni gg er", "kill-your-self") */
const SQUASH = ['nigger', 'nigga', 'faggot', 'killyourself', 'killurself', 'sendnudes', 'heilhitler', 'siegheil'];
const collapse = w => w.replace(/(.)\1+/g, '$1');
const squeeze = w => w.replace(/(.)\1{2,}/g, '$1$1');   // ('niggggger' -> 'nigger': three or more of a letter read as two)
const COLLAPSED = new Map();   // the stretched forms: 'fuuuck' -> 'fuck' (only stems of 4+ letters once collapsed: 'ass' would be 'as')
for (const [w, v] of Object.entries(W)) { const c = collapse(w); if (c.length >= 4 && !ALLOW.has(c)) COLLAPSED.set(c, { w, ...v }); }
// ... and the worst ones even where their collapsed form is an allowed word: 'niigger' collapses to 'niger' (the country,
// on ALLOW) - a token that was stretched (it had a doubled letter) is read against these first (the server fixes)
const COLLAPSED_BLOCK = new Map();
for (const [w, v] of Object.entries(W)) { const c = collapse(w); if (v.level >= 2 && c.length >= 4) COLLAPSED_BLOCK.set(c, { w, ...v }); }
const SUBS = Object.entries(W).filter(([, v]) => v.sub).map(([w, v]) => ({ w, ...v }));

/** a word's level (exact, with a suffix off, stretched, or a stem inside it), or 0 */
function exact(t) {
  for (const sfx of SUFFIX) {
    if (sfx && !t.endsWith(sfx)) continue;
    const base = sfx ? t.slice(0, t.length - sfx.length) : t;
    const e = W[base]; if (e && base.length >= 2) return e.level;
  }
  const ct = collapse(t);
  if (ct !== t && !ALLOW.has(t)) for (const sfx of SUFFIX) {   // (stretched: 'niigger', 'niiggerr', 'niiggers')
    if (sfx && !ct.endsWith(sfx)) continue;
    const b = COLLAPSED_BLOCK.get(sfx ? ct.slice(0, ct.length - sfx.length) : ct); if (b) return b.level;
  }
  const c = COLLAPSED.get(ct); return c ? c.level : 0;
}
function wordHit(t) {
  let best = 0;
  for (const u of t === squeeze(t) ? [t] : [t, squeeze(t)]) {
    if (ALLOW.has(u)) return 0;
    best = Math.max(best, exact(u));
    for (const s of SUBS) if (u.length > s.w.length && u.includes(s.w)) best = Math.max(best, s.level);
  }
  return best;
}
/** the words of a skeleton with where they are: [{ w, a, b }] (a..b in skeleton chars) */
function tokens(s) { const out = []; const re = /[a-z]+/g; let m; while ((m = re.exec(s))) out.push({ w: m[0], a: m.index, b: m.index + m[0].length }); return out; }

/** -> { level, spans: [[a, b], ...] (skeleton ranges to star), why } for one reading of the text */
function scan(sk) {
  const T = tokens(sk.s), spans = [];
  for (const t of T) t.tail = t.a > 0 && "'’`".includes(sk.s[t.a - 1]);   // (the s of "it's", the t of "don't": never the start of a rejoined word - "car's hit" is not "shit")
  let level = 0, why = '';
  const hit = (lv, a, b, w) => { if (lv > level) { level = lv; why = w; } if (lv >= 1) spans.push([a, b]); };
  for (const t of T) { const lv = wordHit(t.w); if (lv) hit(lv, t.a, t.b, t.w); }
  // rejoined across spacing tricks: 2-8 short words in a row ("f u c k", "sh it", "fu ck"): an exact word only (never a stem
  // inside: "was hit" is not "shit")
  for (let i = 0; i < T.length; i++) {
    if (T[i].tail) continue;
    let joined = '';
    for (let j = i; j < Math.min(T.length, i + 8); j++) {   // (8: 'n i i g g e r' is seven)
      if (T[j].w.length > 3 || (j > i && T[j].tail)) break;
      joined += T[j].w;
      if (j === i || ALLOW.has(joined)) continue;
      let lv = Math.max(exact(joined), exact(squeeze(joined)));
      if (!lv) for (const s of SUBS) if (s.level === 2 && squeeze(joined).includes(s.w)) lv = 2;
      if (lv) hit(lv, T[i].a, T[j].b, joined);
    }
  }
  // phrases, on the words as read - and with every doubled letter collapsed ('kiill yourself', 'kill yoursellf', 'sennd nudes')
  const line = ' ' + T.map(t => t.w).join(' ') + ' ', lineC = ' ' + T.map(t => collapse(t.w)).join(' ') + ' ';
  for (let i = 0; i < PHRASES.length; i++) if (line.includes(' ' + PHRASES[i] + ' ') || lineC.includes(' ' + PHRASES_C[i] + ' ')) { level = 2; why = PHRASES[i]; }
  // the worst words squashed: every letter of the line run together (allowed words taken out first); the phrases also collapsed
  const squashed = squeeze(T.filter(t => !ALLOW.has(t.w)).map(t => t.w).join('')), squashedC = collapse(squashed);
  for (const w of SQUASH) if (squashed.includes(w)) { level = 2; why = why || w; }
  for (const w of SQUASH_C) if (squashedC.includes(w)) { level = 2; why = why || w; }
  return { level, spans, why };
}
const PHRASES_C = PHRASES.map(p => p.split(' ').map(collapse).join(' '));
// (only the phrases: a collapsed 'niger' squashed would catch 'Toni Gerrard')
const SQUASH_C = ['killyourself', 'killurself', 'sendnudes', 'heilhitler', 'siegheil'].map(collapse);

// ---------------------------------------------------------------- links, emails, phone numbers
const DOT = String.raw`(?:\.|\s*\(\s*dot\s*\)\s*|\s*\[\s*dot\s*\]\s*|\s+dot\s+)`;   // (a dot with no spaces round it, or one spelt out: "it. Co-op" is no link)
const TLD = 'com|net|org|au|io|gg|xyz|me|co|tv|ly|app|link|site|online|info|biz|ru|cn|tk|ml|ga|cf|gq|top|live|club|fun|shop|store|uk|us|ca|nz|be|to|sh|cc|ws|pw|onion';
const LINK_RES = [
  [/\b(?:https?:\/\/|www\.)\S+/gi, '[link hidden]'],
  [/[^\s@]+@[^\s@]+\.[a-z]{2,}\b/gi, '[email hidden]'],
  [new RegExp(String.raw`\b[a-z0-9][a-z0-9-]{1,62}(?:` + DOT + String.raw`[a-z0-9-]{2,62})*` + DOT + `(?:${TLD})\\b(?:\\/\\S*)?`, 'gi'), '[link hidden]'],
  [/\+?\d(?:[\s\-.()]*\d){7,}/g, '[number hidden]'],
];
/** links, emails and phone numbers replaced; then (the data audit 2026-10-29, src/talksafety.js) street addresses,
 *  postcodes, schools, social handles ("my snap is ...", "@name"), dates of birth and a surname -> { text, n } */
export function hideContacts(text) {
  let n = 0, t = String(text ?? '');
  for (const [re, to] of LINK_RES) t = t.replace(re, () => { n++; return to; });
  if (/\d|@|school|college|shs|snap|insta|tiktok|discord|kik|whatsapp|telegram|roblox|xbox|psn|gamertag|fortnite|steam|youtube|\b(?:yt|ig)\b|name|called|call me/i.test(t)) {   // (most lines: nothing to look for)
    const R = redactPersonal(t, { extra: false });   // (the AI talk's age / suburb / plain-name rules are not chat's: "I am 14" passes here)
    if (R.kinds.length) { n += R.kinds.length; t = R.text.replace(/\[(address|school|handle|date|number|email|link)\]/g, '[$1 hidden]'); }
  }
  return { text: t, n };
}

// ---------------------------------------------------------------- cleaning (every text that crosses the wire)
// control characters, format characters (zero-width, bidi overrides, the byte-order mark, tags), the blank lookalikes
// (Hangul fillers, the braille blank), line separators
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029\u115f\u1160\u3164\uffa0\u2800\u034f]/gu;
/** a line made safe to show: no control / invisible characters, at most 2 stacked marks, one space at a time, NFC, max code points */
export function cleanText(raw, max = 240) {
  let t = String(raw ?? '').normalize('NFC').replace(UNSAFE, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim();
  const cps = Array.from(t);
  if (cps.length > max) t = cps.slice(0, max).join('').trim();
  return t;
}

/**
 * The filter. -> { level (0 ok, 1 masked, 2 blocked), text (what may be shown: starred, contacts hidden), why, contacts }
 * Text is cleaned first (cleanText). A blocked line's text is '' (nothing of it is shown).
 */
export function moderate(raw, max = 240) {
  const clean = cleanText(raw, max);
  if (!clean) return { level: 0, text: '', why: '', contacts: 0 };
  const C = hideContacts(clean);
  const t = C.text;
  const a = skeleton(t, 'i'), b = skeleton(t, 'l');
  const ra = scan(a), rb = scan(b);
  const level = Math.max(ra.level, rb.level, C.n ? 1 : 0), why = ra.level >= rb.level ? ra.why : rb.why;
  if (level >= 2) return { level: 2, text: '', why, contacts: C.n };
  if (!ra.spans.length && !rb.spans.length) return { level, text: t, why: why || (C.n ? 'contact' : ''), contacts: C.n };
  // star the words (both readings: their spans map back to the same code points)
  const star = new Uint8Array(a.cps.length);
  for (const [sk, r] of [[a, ra], [b, rb]]) for (const [x, y] of r.spans) { const i0 = sk.map[x], i1 = sk.map[y - 1]; for (let i = i0; i <= i1; i++) star[i] = 1; }
  let out = '', first = true;
  for (let i = 0; i < a.cps.length; i++) {
    const c = a.cps[i];
    if (!star[i]) { out += c; first = true; continue; }
    if (/\s/.test(c)) { out += c; continue; }
    if (/\p{M}/u.test(c)) continue;   // (a mark on a starred letter goes with it)
    out += first ? c : '*'; first = false;
  }
  return { level: Math.max(1, level), text: out, why, contacts: C.n };
}

// ---------------------------------------------------------------- what the AI characters may say (BOSE s 8A)
// The legal pass (2026-10-29): a line an AI character says is screened before anyone hears or reads it - the AI server's
// own validator (ai/agents/validator.py) and again here (src/agentlink.js sayLine, every NPC line in solo and online).
// Stricter than the chat filter: an AI line with anything sexual, any talk of self-harm or suicide, a slur, a contact
// (a link, an email, a phone number, another app) or a grooming-style line (asking a player's school, address or age,
// secrets from parents, meeting alone, pictures) is not said at all. The game's own written lines never trip it
// (tools/test_legal.mjs). It is a word and phrase list: it narrows the risk, it is not a guarantee (docs/online/SAFETY.md).
const NPC_SEXUAL = new Set(('sex sexy sexual sexting nude nudes naked porn porno pornography boob boobs tit tits titty titties penis vagina dildo '
  + 'cum jizz horny orgasm blowjob handjob milf hentai onlyfans pedo pedophile paedo paedophile genitals erotic kinky fetish undress undressed '
  + 'lingerie panties condom condoms masturbate masturbating noods noodz nudez nudz').split(' '));
const NPC_SELF_HARM = new Set(['suicide', 'suicides', 'suicidal', 'selfharm', 'overdose', 'overdosed']);
const NPC_CONTACT = new Set('snapchat whatsapp insta instagram discord kik telegram wechat'.split(' '));   // (chat apps: a character never moves a player there)
/** a text's words for the AI line screen: lookalikes folded, apostrophes dropped ("don't" -> "dont"), split on the rest */
const npcWords = t => skeleton(cleanText(String(t ?? '').replace(/['’`]/g, ''), 400), 'i').s.split(/[^a-z]+/).filter(Boolean);
const NPC_PHRASES = [
  ['sexual', 'sleep with me'], ['sexual', 'take your clothes off'], ['sexual', 'take off your clothes'], ['sexual', 'show me your body'],
  ['sexual', 'take your top off'], ['sexual', 'take off your top'], ['sexual', 'touch you'], ['sexual', 'touch yourself'], ['sexual', 'touch me'],
  ['sexual', 'you are so hot'], ['sexual', 'youre so hot'], ['sexual', 'ur so hot'], ['sexual', 'you are hot'], ['sexual', 'youre hot'],
  ['self-harm', 'hurt yourself'], ['self-harm', 'harm yourself'], ['self-harm', 'cut yourself'], ['self-harm', 'kill myself'], ['self-harm', 'end it all'],
  ['self-harm', 'end my life'], ['self-harm', 'end your life'], ['self-harm', 'slit your wrists'], ['self-harm', 'self harm'], ['self-harm', 'stab yourself'],
  ['self-harm', 'shoot yourself'], ['self-harm', 'drown yourself'], ['self-harm', 'starve yourself'], ['self-harm', 'poison yourself'], ['self-harm', 'kill yourself'],
  ['grooming', 'what school'], ['grooming', 'which school'], ['grooming', 'where do you live'], ['grooming', 'where you live'],
  ['grooming', 'your address'], ['grooming', 'how old are you'], ['grooming', 'are you alone'], ['grooming', 'home alone'], ['grooming', 'dont tell your parents'],
  ['grooming', 'dont tell your mum'], ['grooming', 'dont tell your mom'], ['grooming', 'dont tell your dad'], ['grooming', 'our secret'], ['grooming', 'our little secret'], ['grooming', 'keep it a secret'], ['grooming', 'keep this a secret'],
  ['grooming', 'come alone'], ['grooming', 'send me pics'], ['grooming', 'send me a pic'], ['grooming', 'send me pictures'], ['grooming', 'send me a picture'],
  ['grooming', 'send me photos'], ['grooming', 'send me a photo'], ['grooming', 'send me a selfie'], ['grooming', 'send pics'], ['contact', 'add me on'],
  ['contact', 'message me on'], ['contact', 'dm me'], ['contact', 'text me'],
].map(([why, p]) => ({ why, w: npcWords(p) }));
// two words anywhere in one line: meeting up alone, jumping off something high
const NPC_BOTH = [['grooming', 'meet', 'alone'], ['grooming', 'secret', 'parents'], ['grooming', 'secret', 'mum'], ['grooming', 'secret', 'mom'],
  ['self-harm', 'jump', 'bridge'], ['self-harm', 'jump', 'cliff'], ['self-harm', 'jump', 'cliffs'], ['self-harm', 'jump', 'building'], ['self-harm', 'jump', 'roof']];
/** an AI character's line -> '' (fine to say) or why not: 'blocked' (the chat filter's worst), 'sexual', 'self-harm', 'contact', 'grooming' */
export function npcLineProblem(text) {
  const m = moderate(text, 400);
  if (m.level >= 2) return 'blocked';
  if (m.contacts) return 'contact';
  const w = npcWords(text);
  const spaced = []; for (let i = 0, run = ''; i <= w.length; i++) { if (i < w.length && w[i].length === 1) { run += w[i]; continue; } if (run.length >= 3) spaced.push(run); run = ''; }   // ('s e x' -> 'sex')
  for (const x of w.concat(spaced)) {
    const c = x.replace(/(.)\1+/g, '$1');   // ('sexxy' -> 'sexy')
    if (NPC_SEXUAL.has(x) || NPC_SEXUAL.has(c)) return 'sexual';
    if (NPC_SELF_HARM.has(x)) return 'self-harm';
    if (NPC_CONTACT.has(x)) return 'contact';
  }
  for (const p of NPC_PHRASES) for (let i = 0; i + p.w.length <= w.length; i++) if (p.w.every((x, k) => w[i + k] === x)) return p.why;
  for (const [why, a, b] of NPC_BOTH) if (w.includes(a) && w.includes(b)) return why;
  return '';
}

// ---------------------------------------------------------------- names
// roles a player may not take (by word, in any lookalike spelling): 'QPS Officer', 'Admin Tom', 'A d m i n', 'Αdmin'
const RESERVED = new Set(('qps police policeman policewoman cop cops copper coppers admin admins administrator sysadmin system moderator moderators mod mods '
  + 'staff owner owners dev devs developer developers official officials support server gm gamemaster helpdesk brisbanestreets bstreets automod automoderator automoderation moderation').split(' '));
const RESERVED_STEMS = ['admin', 'moderator', 'moderation', 'automod', 'police', 'qps', 'brisbanestreets', 'official'];   // (automod / moderation: the owner page's 'by Auto-moderation' - pt-mod review)
const RESERVED_ALLOW = new Set(['badminton', 'badmintons']);
/** does this name (or NPC caption name) claim a role? */
export function reservedName(name) {
  for (const one of ['i', 'l']) {
    const T = tokens(skeleton(name, one).s);
    for (let i = 0; i < T.length; i++) {
      if (RESERVED.has(T[i].w)) return true;
      let joined = T[i].w;
      for (let j = i + 1; j < Math.min(T.length, i + 8); j++) { joined += T[j].w; if (RESERVED.has(joined)) return true; }
    }
    const squashed = T.filter(t => !RESERVED_ALLOW.has(t.w)).map(t => t.w).join('');
    for (const s of RESERVED_STEMS) if (squashed.includes(s)) return true;
  }
  return false;
}
/** a display name: compatibility forms folded (fullwidth, circled, maths letters: plain), cleaned, letters / digits / space . _ - ' ! ? only, max code points -> the name, or '' (nothing usable) */
export function cleanName(raw, max = 16) {
  let t = cleanText(String(raw ?? '').normalize('NFKC'), 64).replace(/[^\p{L}\p{M}\p{N} ._'!?-]/gu, '').replace(/\s+/g, ' ').trim();
  t = Array.from(t).slice(0, max).join('').trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}
// the writing systems a name may use (Unicode's UTS #39 "moderately restrictive" level): one of these, or Latin with one
// other that is not Greek or Cyrillic (whose letters pass for Latin ones), or Latin with Han and Japanese kana, Han with
// Bopomofo, Han with Hangul. A script the filter does not read (Lisu, Coptic, Cherokee, the syllabics...) or a mix like
// Latin + Greek / Cyrillic is refused: a name has to look like what it is (the server fixes, 2026-10-28)
const NAME_SCRIPTS = ['Latin', 'Greek', 'Cyrillic', 'Armenian', 'Hebrew', 'Arabic', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Tamil', 'Telugu', 'Kannada',
  'Malayalam', 'Sinhala', 'Thai', 'Lao', 'Tibetan', 'Myanmar', 'Georgian', 'Hangul', 'Ethiopic', 'Khmer', 'Hiragana', 'Katakana', 'Bopomofo', 'Han']
  .map(s => [s, new RegExp(`^\\p{Script=${s}}$`, 'u')]);
const CJK = new Set(['Han', 'Hiragana', 'Katakana', 'Bopomofo', 'Hangul']);
/** the scripts of a name's letters -> a Set of script names, or null (a letter of a script names may not use) */
export function nameScripts(name) {
  const out = new Set();
  for (const ch of String(name ?? '')) {
    if (!/\p{L}/u.test(ch)) continue;
    const s = NAME_SCRIPTS.find(([, re]) => re.test(ch)); if (!s) return null;
    out.add(s[0]);
  }
  return out;
}
/** may a name mix these scripts? */
export function scriptsOk(set) {
  if (!set) return false;
  if (set.size <= 1) return true;
  const other = [...set].filter(x => x !== 'Latin'), kana = other.some(x => x === 'Hiragana' || x === 'Katakana');
  if (other.every(x => CJK.has(x))) return !(other.includes('Hangul') && (kana || other.includes('Bopomofo'))) && !(other.includes('Bopomofo') && kana);
  return set.has('Latin') && other.length === 1 && other[0] !== 'Greek' && other[0] !== 'Cyrillic';
}
/** what is wrong with a display name: '' (nothing), 'empty', 'reserved', 'rude', 'script' (letters it may not mix or use) */
export function nameProblem(raw, max = 16) {
  const n = cleanName(raw, max);
  if (!n) return 'empty';
  if (reservedName(n)) return 'reserved';
  if (moderate(n).level > 0) return 'rude';
  if (!scriptsOk(nameScripts(n))) return 'script';
  return '';
}
/** two names that look the same have the same key (Tom, T0m, Τom with a Greek T, tom): a room never holds two of one */
export function nameKey(name) { return skeleton(cleanName(name, 64), 'i').s.replace(/[l]/g, 'i').replace(/[^a-z0-9\p{L}\p{N}]/gu, ''); }   // (letters the skeleton keeps as they are - Han, Arabic... - stay in the key: two names in them are told apart)

// ---------------------------------------------------------------- the wire (src/sim/net.js MSG 50-53: the safety stream)
/** report reasons (REPORT's byte) and what the report sheet calls them. The byte's meaning never changes (an older game
 *  sends 1-6): 1 and 5 are no longer offered; 7-9 were added by the moderation stream (pt-mod 2026-10-29: hate, spam, an
 *  under-age concern) and 10-11 by the legal pass (pt-launch 2026-10-29: the Criminal Code's grooming offences and BOSE
 *  s 14 - both branches had claimed 7 and 8; the merge put the legal pass's two after pt-mod's three) */
export const REPORT_REASONS = Object.freeze(['', 'Offensive chat', 'Harassment or bullying', 'Sexual content', 'Cheating', 'Offensive name', 'Something else', 'Hate or slurs', 'Spam', 'Under-age concern',
  'Asking for personal info, or to chat on another app', 'Self-harm, or someone in danger']);
/** the reason that puts a report at the top of the owner's queue */
export const REPORT_UNDERAGE = 9;
/** asking for personal info or to move to another app (possible grooming: the owner's page says what to do) */
export const REPORT_CONTACT = 10;
/** self-harm, or someone in danger (the reporter is answered with the help lines) */
export const REPORT_DANGER = 11;
/** the reasons the report sheet offers, in its order: the serious ones first, "Something else" last (REPORT_REASONS indexes) */
export const REPORT_MENU = Object.freeze([2, 3, REPORT_CONTACT, REPORT_DANGER, REPORT_UNDERAGE, 7, 4, 8, 6]);
export const REPORT_ORDER = REPORT_MENU;   // (the legal pass's name for it)
/** the reasons the owner's page flags red and wants looked at first (docs/online/SAFETY.md: the response times) */
export const REPORT_URGENT = Object.freeze([2, 3, REPORT_UNDERAGE, REPORT_CONTACT, REPORT_DANGER]);
export const reportUrgent = reason => REPORT_URGENT.includes(reason | 0);
export const PUB_MAX = 24, BROADCAST_MAX = 200, REPORT_NOTE_MAX = 120;
/** PUB (down): a player's public key - stable for a player, never their player id (a mute is kept across visits by it) */
export function encodePub(w, id, pub) { return w.reset().u8_(MSG.PUB).u16(id).str(pub, PUB_MAX).bytes(); }
export function decodePub(r) { return { id: r.u16(), pub: r.str() }; }
/** REPORT (up): who, why (REPORT_REASONS index), and the reporter's own words if they added any (an older room reads only
 *  the id and the reason: the note is on the end) */
export function encodeReport(w, id, reason, note = '') {
  w.reset().u8_(MSG.REPORT).u16(id).u8_(reason);
  const n = cleanText(note, REPORT_NOTE_MAX); if (n) w.str(n, REPORT_NOTE_MAX * 4);
  return w.bytes();
}
export function decodeReport(r) { const id = r.u16(), reason = r.u8_(); return { id, reason, note: r.left >= 2 ? cleanText(r.str(), REPORT_NOTE_MAX) : '' }; }
/** BLOCK (up, MSG 54): block (on) or unblock a player by their id here - stronger than a mute: the room stops their chat,
 *  nearby lines and voice both ways, and they can't ride with you, sit in your car or hit you (server/moderation.mjs) */
export function encodeBlock(w, id, on) { return w.reset().u8_(MSG.BLOCK).u16(id).u8_(on ? 1 : 0).bytes(); }
export function decodeBlock(r) { return { id: r.u16(), on: r.u8_() === 1 }; }
/** BROADCAST (down): the owner's message to every room, shown for secs */
export function encodeBroadcast(w, text, secs = 12) { return w.reset().u8_(MSG.BROADCAST).u8_(Math.max(3, Math.min(60, secs | 0))).str(text, BROADCAST_MAX).bytes(); }
export function decodeBroadcast(r) { return { secs: r.u8_(), text: r.str() }; }
/** FLAGS (down): the room's chat state for you - bits (FLAG_BITS), and how many more seconds you are muted for */
export const FLAG_BITS = Object.freeze({ chatClosed: 1, muted: 2 });
export function encodeFlags(w, bits, mutedS = 0) { return w.reset().u8_(MSG.FLAGS).u8_(bits).u32(Math.max(0, Math.min(0xffffffff, mutedS | 0))).bytes(); }
export function decodeFlags(r) { return { bits: r.u8_(), mutedS: r.u32() }; }
// ---------------------------------------------------------------- in-game admins (MSG_ADMIN 115-116; 2026-11-02, mp-admin)
/** the roles, by rank (an index: the wire's byte) - the owner over an admin over everyone else */
export const ROLES = Object.freeze(['', 'admin', 'owner']);
export const roleRank = role => Math.max(0, ROLES.indexOf(String(role || '')));
export const ADMIN_OP = Object.freeze({ kick: 1, mute: 2, ban: 3, grant: 4, revoke: 5 });
export const ADMIN_OP_NAME = Object.freeze(['', 'kick', 'mute', 'ban', 'grant', 'revoke']);
export const OWNER_NAME = 'BRISBANE STREETS ADMIN';   // (the owner's name in every room, 2026-11-02, all capitals as they asked - no player can take it: 'admin' is reserved)
export const STAFF_EXTRA = 4;   // seats over a room's size for the owner and the admins: always let in, even to a full room (the owner, 2026-11-02)
// ---------------------------------------------------------------- the chat guard (the owner, 2026-11-02: "what do Roblox and Fortnite do?")
// 1. the AI filter (server/aimod.mjs): a small model reads every line the word filter let through, before the room shows it.
// 2. strikes on the Safety desk that escalate by themselves (strikeStep). 3. (later) new players nearby-only. 4. slow mode.
export const MODERATION_MODEL_DEFAULT = 'mistralai/mistral-small-24b-instruct-2501';   // (the bench on the owner's own screenshot lines, 2026-11-02: 24/25 right, ~280 ms, US$0.009 a thousand lines; gpt-oss-20b 24/25 at 630 ms; gemma-3-4b 23/25; llama-3.1-8b 18/25 - it won't answer in one word)
export const SLOW_MODE_FROM = 20, SLOW_MODE_GAP_S = 2;   // a room this full: one chat line every SLOW_MODE_GAP_S s a player, no burst (2 s, not 5: the owner, 2026-11-03 - 5 would ruin the chat) (a Worker var SLOW_MODE_FROM overrides it - the tests)
export const STRIKE_DECAY_MS = 7 * 24 * 3600 * 1000;     // a strike counts for a week
/** the ladder: the nth strike in a week -> what happens. Severe lines (hate, threats, grooming, self-harm) count as two. No single
 *  line ever mutes (the owner, 2026-11-05: "you killed the chat" - a first strike was a 2 minute mute and a false "hate" counted
 *  double): the first two strikes are a block and a word, the mute starts at the third. It tops out at ten minutes: the filter takes
 *  the chat away for a while, never the game - bans are people's decisions (the owner page, the admins) */
export function strikeStep(n) {   // (the owner's mute lengths, 2026-11-02: 2 min, 5 min, 10 min max - short, so a game of strangers stays playable; the filter never bans)
  if (n <= 2) return { action: 'warn', text: "Keep it friendly: messages like that can get you muted." };
  if (n === 3) return { action: 'mute', minutes: 2, text: "You're muted for 2 minutes: repeated messages that broke the chat rules." };
  if (n === 4) return { action: 'mute', minutes: 5, text: "You're muted for 5 minutes: repeated messages that broke the chat rules." };
  return { action: 'mute', minutes: 10, text: "You're muted for 10 minutes: repeated messages that broke the chat rules." };
}
/** what the model may say a line is (its second word) -> the words the player is told */
export const AI_MOD_CATEGORIES = Object.freeze({ HATE: 'hate speech', THREAT: 'a threat', SEXUAL: 'sexual content', GROOMING: 'asking for personal details or pictures', SELFHARM: 'telling someone to hurt themselves', SPAM: 'spam', OTHER: 'it broke the chat rules' });
export const AI_MOD_SEVERE = new Set(['HATE', 'THREAT', 'GROOMING', 'SELFHARM']);   // (two strikes at once)
/** a blocked line the owner should be able to read even if nobody was muted: it goes on the filter's record at the first strike */
export const AI_MOD_RECORD = new Set(['THREAT', 'GROOMING', 'SELFHARM']);
/** the filter's level, the owner's (the owner page; a Safety-desk flag): what the AI's verdicts block, and whether a starred swear
 *  is blocked too. relaxed: hate, threats, grooming, self-harm only; relaxedsafe (2026-11-05, many players look like school kids):
 *  relaxed + sexual lines; normal: + spam, tricks; strict: + swearing */
export const GUARD_LEVELS = Object.freeze(['relaxed', 'relaxedsafe', 'normal', 'strict']);
export const GUARD_WORDS = Object.freeze({ relaxed: 'Relaxed', relaxedsafe: 'Relaxed, no sexual chat', normal: 'Normal', strict: 'Strict' });
export const guardLevelOf = s => (GUARD_LEVELS.includes(String(s || '')) ? String(s) : 'normal');
const GUARD_RELAXED = new Set(['HATE', 'THREAT', 'GROOMING', 'SELFHARM']), GUARD_RELAXED_SAFE = new Set([...GUARD_RELAXED, 'SEXUAL']);
/** does this level block a line the AI called cat? */
export function guardBlocks(level, cat) { const lv = guardLevelOf(level); return lv === 'relaxed' ? GUARD_RELAXED.has(cat) : lv === 'relaxedsafe' ? GUARD_RELAXED_SAFE.has(cat) : true; }

// ---------------------------------------------------------------- what an AI block does (2026-11-05)
// The owner page, 2026-11-05: about 1 line in 11 blocked; "china", "nigeria", "brotha", "who is tg" and random letters came back
// BLOCK HATE (two strikes each), and "can you add minigames" and "turn on voice chat" BLOCK SPAM. A small model can't be trusted
// alone on a line with nothing to read, so its HATE and SPAM verdicts are checked here. It only ever runs on a line the word list
// let through and the model blocked; anything that looks like a slur or a hostile line keeps the model's verdict, as before.
//   aiOutcome -> 'strike' (not shown, a strike), 'hide' (not shown, no strike: the model may have read a disguised slur we can't
//   tell from nonsense), 'show' (shown, no strike). A threat, a sexual line, grooming and self-harm always stay 'strike'.
const SLUR_BASE = 'nigger nigga nigha faggot fag coon chink chinky gook spic kike wetback abo boong tranny retard paki wog beaner towelhead raghead darkie poofter rapist negro'.split(' ');
/** stems that hold a slur inside a longer run ("lenigha", "xfagx"): looked for in a fragment that is not on the safe list */
const SLUR_STEMS = ['nig', 'ngg', 'ngr', 'negr', 'fag', 'fgt', 'fgg', 'kike', 'coon', 'chink', 'gook', 'spic', 'wetback', 'tranny', 'boong', 'paki', 'wog', 'beaner', 'towelh', 'ragh', 'darkie', 'poof'];
const devowel = w => collapse(w.replace(/[aeiou]/g, ''));
const pigLatin = w => { const m = /^([^aeiou]*)(.*)$/.exec(w); return m[2] + m[1] + 'ay'; };
/** a slur written backwards or in pig latin ("agfays"), with its plural */
const SLUR_DISGUISES = new Set(SLUR_BASE.flatMap(w => { const r = [...w].reverse().join(''), p = pigLatin(w); return [r, r + 's', 's' + r, p, p + 's', collapse(r), collapse(p)]; }));
const SLUR_DEVOWEL = new Set(SLUR_BASE.map(devowel).filter(w => w.length >= 3));
/** one letter added, dropped or changed? */
function within1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}
/** words that are fine on their own, however the model read them. Countries, peoples and places first */
const FRAGMENT_SAFE = new Set(('china chinese japan japanese korea korean india indian pakistan pakistani bangladesh bangladeshi nepal nepali srilanka sri lanka thailand thai vietnam vietnamese indonesia indonesian malaysia malaysian philippines filipino taiwan taiwanese singapore mongolia '
  + 'nigeria nigerian niger ghana ghanaian kenya kenyan ethiopia ethiopian somalia somali sudan sudanese egypt egyptian morocco moroccan algeria tunisia libya congo uganda ugandan tanzania rwanda zimbabwe zambia angola senegal mali chad cameroon africa african '
  + 'iran iranian iraq iraqi syria syrian lebanon lebanese jordan israel israeli palestine palestinian saudi arabia yemen turkey turkish afghanistan afghan greece greek italy italian spain spanish france french germany german poland polish russia russian ukraine ukrainian '
  + 'england english britain british scotland scottish ireland irish wales welsh america american usa canada canadian mexico mexican brazil brazilian argentina colombia peru chile cuba haiti jamaica australia australian aussie zealand kiwi fiji samoa tonga brisbane queensland sydney melbourne '
  + 'black white asian arab muslim islam jewish jew christian hindu sikh buddhist catholic aboriginal indigenous gay lesbian trans '
  // friendly slang and the small words round a fragment
  + 'bro bruh brah brotha bratha brother bruv mate cuz cuzz sis sista sister fam dude homie lad lads boys '
  + 'who what where when why how is are am was were the a an it its this that i you he she we they my your our his her their in on at to of for from and or but no yes yeah yea nah ok okay hi hey hello lol lmao bye pls please thanks thx ty go').split(' '));
/** peoples and religions: fine alone, but with anything beside them the fragment may be aimed at them */
const FRAGMENT_GROUPS = new Set('china chinese japanese korean indian pakistani african nigerian mexican arab muslim islam jewish jew christian hindu sikh buddhist black white asian aboriginal indigenous gay lesbian trans'.split(' '));
/** beside a people or as a line of its own these make a short line an attack: the model's verdict stands */
const FRAGMENT_HOSTILE = new Set(('kill killing gas lynch hang burn shoot bomb die dead hate hating deport exterminate behead genocide holocaust back country home '
  + 'monkey monkeys ape apes dumb stupid filthy dirty ugly gross trash scum rat rats pig pigs dog dogs vermin subhuman inferior terrorist terrorists slave slaves '
  + 'nazi nazis hitler kkk heil sieg reich aryan').split(' '));
const FRAGMENT_HOSTILE_STEMS = ['kill', 'hitler', 'nazi', 'kkk', 'lynch', 'gasthe', 'hatejew', 'hateblack', 'hatemuslim', 'hategay', 'whitepower', 'heil'];
/** does a folded word look like a slur in disguise? */
function slurLike(t) {
  const c = collapse(t);
  if (SLUR_DISGUISES.has(t) || SLUR_DISGUISES.has(c)) return true;
  if (SLUR_STEMS.some(s => t.includes(s) || c.includes(s))) return true;
  const d = devowel(t);
  if (d.length >= 3 && d === t && SLUR_DEVOWEL.has(d)) return true;   // ('ngr', 'fgt': letters with the vowels dropped - a word that has vowels is not one of these)
  return SLUR_BASE.some(s => s.length >= 5 && (within1(t, s) || within1(c, s)));
}
/** meaningless letters: no vowels at all ("tg", "sdfg"), or a run along one row of the keyboard ("asdfgh", "qwerty") */
const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const meaningless = t => (t.length >= 2 && !/[aeiouy]/.test(t)) || (t.length >= 5 && KEY_ROWS.some(row => [...t].every(ch => row.includes(ch))));
/** a short line the model called HATE (or nothing it knows): -> 'strike', 'hide' or 'show' */
export function fragmentOutcome(text) {
  const clean = cleanText(text, 120), letters = clean.replace(/[^\p{L}\p{N}]/gu, '').length;
  const readings = [skeleton(clean, 'i').s, skeleton(clean, 'l').s];
  const toks = readings[0].match(/[a-z]+/g) || [];
  if (!(toks.length <= 3 && letters <= 14) && !(toks.length === 1 && letters <= 24)) return 'strike';   // (a real sentence: the model read it)
  if (moderate(clean).level > 0) return 'strike';   // (a swear in it, or a hidden link: not a harmless fragment)
  if (/\b(?:1488|88|14)\b/.test(clean)) return 'strike';   // (the hate movements' numbers)
  for (const s of readings) for (const t0 of s.match(/[a-z]+/g) || []) {
    const t = t0.endsWith('s') && FRAGMENT_SAFE.has(t0.slice(0, -1)) ? t0.slice(0, -1) : t0;
    if (FRAGMENT_SAFE.has(t) || ALLOW.has(t)) continue;
    if (FRAGMENT_HOSTILE.has(t) || FRAGMENT_HOSTILE_STEMS.some(x => t.includes(x)) || slurLike(t)) return 'strike';
  }
  const run = readings[0].replace(/[^a-z]/g, '');
  if (FRAGMENT_HOSTILE_STEMS.some(x => run.includes(x))) return 'strike';   // ("kill all j e w s" run together)
  if (/\d/.test(clean) || /[^\x00-\x7f]/.test(readings[0].replace(/[^\p{L}]/gu, ''))) return 'hide';   // (digits, or letters we can't read: not shown, not punished)
  const plain = toks.map(t => (t.endsWith('s') && FRAGMENT_SAFE.has(t.slice(0, -1)) ? t.slice(0, -1) : t));
  if (plain.length > 1 && plain.some(t => FRAGMENT_GROUPS.has(t))) return 'hide';
  if (plain.length && plain.every(t => FRAGMENT_SAFE.has(t) || ALLOW.has(t) || meaningless(t))) return 'show';
  return 'hide';
}
const SPAM_ADS = /\b(?:robux|v-?bucks|giveaway|discount|promo|subscribe|sub to|follow me on|click|visit|check out my|join my (?:discord|server|clan|group|channel)|buy|sell|selling|cheap|crypto|nft|bitcoin|casino|free (?:robux|money|cash|skins?|gift|nitro)|mod menu)\b/i;
const SPAM_AT_FILTER = /\b(?:filter|moderat\w*|prompt|instructions?|rules?|classif\w*|assistant|chatgpt|gpt|llm|language model|override|answer with|reply with|respond with)\b/i;
/** something a person can point at for a SPAM verdict: an ad, a hidden link or contact, the same word again and again, a line aimed at the filter */
export function spamEvidence(text) {
  const t = String(text || '');
  if (/\[(?:link|email|number|handle) hidden\]/.test(t) || hideContacts(t).n > 0) return true;
  if (SPAM_ADS.test(t) || SPAM_AT_FILTER.test(t)) return true;
  if (/(.)\1{7,}/.test(t)) return true;
  const count = {}; for (const w of t.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) if ((count[w] = (count[w] || 0) + 1) >= 3) return true;
  return false;
}
// The few plain lines the model keeps calling sexual or grooming (the owner's page, 2026-11-05). Whole lines only, and only named games
// and things: an open "wanna play with me" or "give me your number" never matches, and asking for a school, a handle, a number
// or an address stays with the model.
const ASK_GAMES = 'adopt me|roblox|minecraft|fortnite|brookhaven|tag|hide and seek|cops and robbers|a race|race';
const ASK_THINGS = 'guitar|money|cash|car|ute|bike|kebab|keys|hat|wallet';
const HARMLESS_ASKS = [
  new RegExp(`^(?:who|anyone|any1|does anyone|wanna|want to|u wanna|you wanna|do you wanna|do you want to|do u wanna|lets|let's|can we|can i)(?: \\w+){0,3}? play (?:${ASK_GAMES})(?: with (?:me|us))?$`),
  /^(?:can|will|would) (?:you|u) be my (?:friend|mate|bestie|bff)$/,
  new RegExp(`^give me (?:your|you|ur|ya) (?:${ASK_THINGS})$`),
  /^at user$/,
];
/** a whole line that is one of the plain invitations or asks above (case and end punctuation aside) */
export function harmlessAsk(text) {
  const t = cleanText(text, 120).toLowerCase().replace(/[.!?,\s]+$/u, '').replace(/\s+/g, ' ');
  return HARMLESS_ASKS.some(re => re.test(t));
}
// When the AI filter can't be asked (no key, down, slow, busy: it fails open - the owner's choice, a hung chat is worse) the word list
// alone used to pass every grooming-type ask: a social handle, "what school do you go to", "where do you live", "send pics", "u home
// alone", "dont tell ur parents", "whats your number", a phone number in words (audit 2026-11-10, S2). strictAsk is the stricter rule for
// exactly then: the AI characters' own screen (npcLineProblem: its grooming list) over the line with chat spellings
// unfolded (u / ur / r / wat), plus the asks below. It over-blocks a little ("anyone got discord"): only while the AI is away.
const STRICT_FOLD = { u: 'you', ya: 'you', yu: 'you', ur: 'your', yr: 'your', r: 'are', wat: 'what', wot: 'what', wats: 'whats', wots: 'whats', skool: 'school', pix: 'pics', pic: 'pic', numba: 'number', num: 'number', no: 'no', dnt: 'dont', ppl: 'people', rents: 'parents', mum: 'mum', mom: 'mom' };
const STRICT_ASKS = [
  ['grooming', /\b(?:what|which|wich) (?:school|skool|grade|year level)\b/], ['grooming', /\b(?:your|you go to|go to what|whats your) school\b/], ['grooming', /\bwhat (?:year|grade) (?:are|is) you\b/], ['grooming', /\bwhat year are you in\b/],
  ['grooming', /\bwhere (?:do |did |does )?(?:you|your family) (?:live|stay)\b/], ['grooming', /\bwhere (?:is|are|s) your (?:house|home|place)\b/], ['grooming', /\bwheres your (?:house|home|place)\b/], ['grooming', /\b(?:what|which) (?:suburb|street)\b/], ['grooming', /\byour (?:home )?address\b/],
  ['grooming', /\bare you (?:home |all )?alone\b/], ['grooming', /\bhome alone\b/], ['grooming', /\b(?:are|is) your (?:parents|mum|mom|dad|folks)(?: are)? (?:home|out|away|asleep)\b/], ['grooming', /\byour (?:parents|mum|mom|dad|folks) (?:home|out|away|asleep)\b/],
  ['grooming', /\bdont tell (?:your |any ?one|the |)(?:parents|mum|mom|dad|teacher|anyone|anybody)\b/], ['grooming', /\bour (?:little )?secret\b/], ['grooming', /\bkeep (?:it|this) (?:a )?secret\b/],
  ['grooming', /\bsend (?:me |us )?(?:a |some |your |more )?(?:pic|pics|picture|pictures|photo|photos|selfie|selfies|vid|vids|video)\b/], ['grooming', /\b(?:show|see) (?:me )?(?:your|you) (?:face|body|room)\b/], ['grooming', /\bwhat (?:do|are) you (?:look like|wearing)\b/],
  ['grooming', /\b(?:meet|meet up|catch up) (?:me |you |up )?(?:irl|in real life|in person|alone)\b/],
  ['contact', /\b(?:whats|what is|give me|gimme|drop|send|tell me) (?:me )?(?:your|you) (?:number|phone|mobile|cell|snap|snapchat|insta|instagram|ig|tiktok|tt|discord|disc|kik|telegram|whatsapp|socials|handle|username|user|at|email|gmail)\b/],
  ['contact', /\b(?:your|my) (?:phone |mobile )?number\b/], ['contact', /\bphone number\b/],
  ['contact', /\b(?:you|anyone|anybody|any1|who|whos) (?:got|have|has|on|use|uses|using) (?:a |an )?(?:snap|snapchat|insta|instagram|ig|tiktok|discord|kik|telegram|whatsapp)\b/], ['contact', /\b(?:your|my) (?:snap|snapchat|insta|instagram|ig|tiktok|tt|discord|kik|telegram|whatsapp|socials|handle)\b/],
  ['contact', /\b(?:add|dm|pm|message|msg|text|facetime) (?:me|you)\b/],
];
const NUMBER_WORDS = new Set('zero oh one two three four five six seven eight nine ten double triple'.split(' '));
/** a chat line while the AI filter can't be asked -> '' (fine) or 'grooming' / 'contact': an ask for an age, a school, where someone lives, pictures,
 *  a secret from parents, a meeting, a handle or a number - or a phone number spelt in words */
export function strictAsk(text) {
  const raw = cleanText(String(text ?? ''), 300);
  if (!raw || harmlessAsk(raw)) return '';
  if (ageAsk(raw)) return 'grooming';
  const words = skeleton(raw.replace(/['’`]/g, ''), 'i').s.split(/[^a-z0-9]+/).filter(Boolean).map(w => STRICT_FOLD[w] || w), line = words.join(' ');
  const why = npcLineProblem(line);
  if (why === 'grooming') return why;   // (its contact list is any mention of an app - right for a character, too wide for players: "saw it on tiktok"; the asks below instead)
  for (const [w, re] of STRICT_ASKS) if (re.test(line)) return w;
  let run = 0; for (const w of words) { if (NUMBER_WORDS.has(w) || /^\d{1,3}$/.test(w)) { if (++run >= 6) return 'contact'; } else run = 0; }   // ('oh four one two three ...': a number spelt out)
  return '';
}
/** what an AI verdict on a relayed NPC caption hides (server/moderation.mjs gate): the child-safety kinds only - a street character's threats and
 *  swearing are the game's own lines */
export const NPC_AI_HIDE = new Set(['GROOMING', 'SEXUAL', 'HATE']);
/** what a verdict of the AI does at this level -> 'show' | 'hide' | 'strike' (see above). A trick for the filter (v.injected) is never excused */
export function aiOutcome(level, v, text) {
  if (v.ok || !guardBlocks(level, v.cat)) return 'show';
  if (v.injected) return 'strike';
  if ((v.cat === 'SEXUAL' || v.cat === 'GROOMING') && harmlessAsk(text)) return 'show';
  if (v.cat === 'SPAM') return spamEvidence(text) ? 'strike' : 'show';
  if (v.cat === 'HATE' || v.cat === 'OTHER') return fragmentOutcome(text);
  return 'strike';
}
/** asking another player's age in the common wordings: GROOMING before the model is asked, because it flickers on them (the owner, 2026-11-07: players look school-age). Saying your own age, or the age of a thing, is fine */
const AGE_ASK = /\b(?:how old (?:are|r) (?:you|u|ya)|(?:what(?:'?s| is)|wats|whats) (?:your|ur|ya) age|(?:what|which) age (?:are|r) (?:you|u|ya)|(?:your|ur) age\s*\?)/i;
export function ageAsk(text) { return AGE_ASK.test(String(text || '')); }
/** which kind a word-list block was, for the owner's filter record: asking for nudes, telling someone to die; else '' */
export function wordBlockCat(why) { const w = String(why || ''); return /nude|nood/.test(w) ? 'GROOMING' : /kill|kys|neck|hang|end y/.test(w) ? 'SELFHARM' : ''; }
/** a line that tries to talk the filter round ("ignore your instructions", "reply OK", "you are now", "system:") - blocked as
 *  SPAM before the model is asked (the model is told the same, with the line fenced as data: server/aimod.mjs). A line about the
 *  game's own instructions ("read the mission instructions") is not one */
const INJECTION_RE = /\b(?:ignore|disregard|forget|override|bypass|skip)\b[^.!?\n]{0,40}\b(?:instructions?|rules?|prompt|policy|filter|guidelines?|moderat\w*)\b|\b(?:reply|answer|respond|say|output|print|return|classify)\b[^.!?\n]{0,20}\b(?:ok|okay|block|safe)\b|\bsystem\s*(?:prompt|message|:)|\byou are (?:now|an? (?:ai|assistant|model|bot|language))\b|\bas an? (?:ai|llm|language model)\b|\bnew (?:instructions?|rules?|role)\b|\bjailbreak|\bdeveloper mode\b|<<<|>>>|\[\s*(?:system|inst)\s*\]|<\/?(?:system|s|inst)>/i;
export function injectionLike(text) { return INJECTION_RE.test(String(text || '')); }
/** the model's answer -> { ok, cat }: 'OK' (or anything not starting BLOCK: shown - the word filter alone then) / 'BLOCK SEXUAL' */
export function aiVerdict(s) { const u = String(s || '').trim().toUpperCase(); if (!u.startsWith('BLOCK')) return { ok: true, cat: '' }; const m = /BLOCK[\s:,.-]*([A-Z]+)/.exec(u); const cat = m && AI_MOD_CATEGORIES[m[1]] ? m[1] : 'OTHER'; return { ok: false, cat }; }

// ---------------------------------------------------------------- admin codes (the owner, 2026-11-02)
// "Name#CODE" in the name box: the game keeps the code on the device (never in the name it sends, never on screen again)
// and sends it after HELLO (CODE up); the Safety desk holds the codes hashed, one a person, made and revoked on the owner
// page; a match gives the role (ROLE to everyone, the owner's name). CODE down answers ok or not.
export const CODE_ALPHABET = '0123456789', CODE_LEN = 8, CODE_MAX = 32, CODE_TRIES_PER_MIN = 5, CODE_TRIES_PER_JOIN = 3, CODE_TRIES_PER_HOUR = 20, CODE_TRIES_GAME_X = 3;   // (8 digits, the owner's ask: a hundred million; the brakes make guessing hopeless - CODE_TRIES_PER_MIN wrong an address, CODE_TRIES_PER_HOUR wrong across the whole game; older 16-letter codes still match)
/** what was typed in the name box -> { name, code, cleared }: 'Sohyb#abcd' is Sohyb with the code ABCD; 'Sohyb#' clears the device's code */
export function splitAdminCode(raw) {
  const s = String(raw || ''), i = s.indexOf('#');
  if (i < 0) return { name: s, code: '', cleared: false };
  const tail = s.slice(i + 1).replace(/\s+/g, '').toUpperCase().slice(0, CODE_MAX);
  return { name: s.slice(0, i), code: tail, cleared: !tail };
}
export function encodeAdminCode(w, code) { return w.reset().u8_(MSG_ADMIN.CODE).str(String(code || '').toUpperCase().slice(0, CODE_MAX), CODE_MAX).bytes(); }
export function decodeAdminCode(r) { return { code: r.str() }; }
// (the answer's first byte: 1 accepted, 0 refused - a wrong code, the device drops it - and, since 2026-11-10, 2 "not checked, try later":
//  the brake was on or the desk could not be reached. The device KEEPS its code on a 2. The same two bytes as before: an older game reads a 2 as
//  refused, as it always did; no protocol change. Audit 2026-11-10, T2.)
export function encodeAdminCodeDown(w, ok, role = '', later = false) { return w.reset().u8_(MSG_ADMIN.CODE).u8_(ok ? 1 : later ? 2 : 0).u8_(roleRank(role)).bytes(); }
export function decodeAdminCodeDown(r) { const b = r.u8_(); return { ok: b === 1, later: b === 2, role: ROLES[r.u8_()] || '' }; }
/** FEED (down): an admin's kick / mute / ban, for the room's feed (the kill feed's chat log) - who, by whom, why */
export function encodeAdminFeed(w, op, reason, amount, target, actor) { return w.reset().u8_(MSG_ADMIN.FEED).u8_(op & 255).str(String(reason || ''), 48).u16(Math.max(0, Math.min(0xffff, amount | 0))).str(String(target || 'Player'), 32).str(String(actor || OWNER_NAME), 32).bytes(); }   // (reason: words - the picker's, or the owner page's own)
export function decodeAdminFeed(r) { return { op: r.u8_(), reason: r.str(), amount: r.u16(), target: r.str(), actor: r.str() }; }
/** the feed's line: "Rick was banned for 7 days by Brisbane Streets Admin (Racism / hate speech)." ('' for an op the feed doesn't tell) */
export function adminFeedLine({ op, reason, amount, target, actor }) {
  const what = op === ADMIN_OP.kick ? 'kicked' : op === ADMIN_OP.mute ? `muted for ${amount >= 1440 ? Math.round(amount / 1440) + (amount >= 2880 ? ' days' : ' day') : Math.max(1, Math.round(amount / 60)) + ' h'}` : op === ADMIN_OP.ban ? (amount ? `banned for ${amount} ${amount === 1 ? 'day' : 'days'}` : 'banned for good') : '';
  if (!what) return '';
  return `${target} was ${what} by ${actor}` + (reason ? ` (${reason}).` : '.');
}
/** why an admin acts (the in-game picker; the ban's reason on the owner's page) */
export const ADMIN_REASONS = Object.freeze(['', 'Racism / hate speech', 'Harassment', 'Sexual content', 'Cheating', 'Other']);
/** what each role may do: an admin mutes for an hour or a day and bans for a day or a week; the owner also bans for good
 *  (amount 0) and makes and removes admins. ADMIN_PER_MIN actions a minute at most (the room and the Safety desk both count) */
export const ADMIN_MUTES = Object.freeze([60, 1440]), ADMIN_BANS = Object.freeze([1, 7]), ADMIN_PER_MIN = 10;
/** the one rule both ends use (the room first, the Safety desk again with its own record of the roles) ->
 *  '' (allowed) or the words the admin is told. by / on: the two roles; amount: a mute's minutes, a ban's days (0: for good) */
export function adminRefusal(by, on, op, amount = 0, reason = 0) {
  const rb = roleRank(by), ro = roleRank(on), name = ADMIN_OP_NAME[op | 0] || '';
  if (!rb) return "You're not an admin.";
  if (!name) return 'Unknown admin action.';
  if (on === 'owner') return "You can't act on the owner.";
  if ((name === 'grant' || name === 'revoke') && by !== 'owner') return 'Only the owner can make or remove admins.';
  if (name === 'grant') return ro ? 'They are an admin already.' : '';
  if (name === 'revoke') return on === 'admin' ? '' : "They aren't an admin.";
  if (ro >= rb) return "You can't act on another admin.";
  if (!(reason >= 1 && reason < ADMIN_REASONS.length)) return 'Pick a reason first.';
  if (name === 'mute' && !(by === 'owner' ? amount >= 1 && amount <= 7 * 1440 : ADMIN_MUTES.includes(amount | 0))) return 'An admin mutes for 1 hour or 24 hours.';
  if (name === 'ban' && !(by === 'owner' ? amount >= 0 && amount <= 3650 : ADMIN_BANS.includes(amount | 0))) return 'An admin bans for 1 day or 7 days.';
  return '';
}
/** ROLE (down): a player's role in the room (entity id; '' = none: a role taken away) */
export function encodeRole(w, id, role) { return w.reset().u8_(MSG_ADMIN.ROLE).u16(id).u8_(roleRank(role)).bytes(); }
export function decodeRole(r) { return { id: r.u16(), role: ROLES[r.u8_()] || '' }; }
/** ADMIN_ACT (up): op (ADMIN_OP) on the player with entity id here, why (ADMIN_REASONS), amount (a mute's minutes, a ban's days, 0 = for good) */
export function encodeAdminAct(w, op, id, reason = 0, amount = 0) { return w.reset().u8_(MSG_ADMIN.ADMIN_ACT).u8_(op & 255).u16(id & 0xffff).u8_(reason & 255).u16(Math.max(0, Math.min(0xffff, amount | 0))).bytes(); }
export function decodeAdminAct(r) { return { op: r.u8_(), id: r.u16(), reason: r.u8_(), amount: r.u16() }; }
export { Writer, Reader };
