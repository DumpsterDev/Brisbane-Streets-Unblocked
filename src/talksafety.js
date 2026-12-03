// What a player says to an AI character, checked IN THE BROWSER before it leaves the device (the data audit,
// 2026-10-29, docs/legal/DATA_MAP.md). Two jobs:
//   redactPersonal(text): phone numbers, email addresses, links, street addresses, postcodes, school names, social
//     handles, dates of birth, a surname after "my name is" / "I'm", a stated age ("I'm 11", "I'm in year 6") and the
//     suburb someone says they live in ("I live in Kelvin Grove") are replaced with a marker ("[number]", "[age]" ...),
//     so they never reach the AI server, the AI providers, the transcripts or the players nearby.
//   classifyTalk(text): 'self_harm', 'abuse' (someone is hurting them, or asking them for pictures / secrets) and
//     'eating' (disordered eating): the player may be in trouble, so the help card for that topic shows and nothing is
//     sent; 'sexual' and 'harmful' (how to make a bomb, poison someone...): no reply from the AI, the character brushes
//     it off; or '' (fine). Checked in that order (the second audit, 2026-10-29: "my uncle molested me" got "Keep it
//     clean" before, because the sexual words were checked first). A regex is not a classifier: the pages say "we try to".
// The AI server runs the same rules again (ai/agents/safety.py: a game that isn't updated, or a crafted request), and
// both are tested against the same cases: ai/tests/npc_evals/talk_safety_cases.json (tools/test_talksafety.mjs,
// ai/tests/npc_evals/test_safety.py). Keep the two files in step.
// No lookbehind (older iPhones' Safari can't parse it) and only ASCII classes, so Python and JavaScript agree.

const STOP = new Set(('the a an down up to along across over under minutes mins min blocks block km k metres meters m of on in at from past '
  + 'this that my your our their his her its and or but for with about near by is was are be im i me you we they it just like '
  + "go going went get got than then there here i'm i've it's im ive its").split(' '));
const STREET = 'street|st|road|rd|avenue|ave|drive|dr|court|ct|crescent|cres|place|pl|parade|pde|terrace|tce|lane|ln|way|close|cl|boulevard|blvd|highway|hwy|circuit|cct|grove|esplanade|esp';
const STREET_WORD = new RegExp(`^(?:${STREET}|bridge|park|mall|square|station|bank|plaza|market|markets|wharf|point|hill|river)$`, 'i');
const SCHOOL = 'state high school|state school|state college|high school|primary school|grammar school|college|shs';

const RULES = [
  // links and emails first (a link can hold digits that look like a phone number)
  // [rule, marker, when to try it: a quick test, or true = only when the line has a digit]
  [/\b(?:https?:\/\/|www\.)\S+/gi, '[link]', /http|www/i],
  [/[A-Za-z0-9_.+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/g, '[email]', /@/],
  // a date of birth (12/03/2014, 1.3.14)
  [/\b\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)?\d{2}\b/g, '[date]', true],
  // a phone number: 8 or more digits, spaces / dashes / dots / brackets between them allowed (tools/test_mp_moderation: not $1,000,000)
  [/[+(]?\d(?:[ \-.()]*\d){7,}/g, '[number]', true],
  // "QLD 4000"
  [/\b(?:qld|nsw|vic|sa|wa|tas|nt|act)\s*\d{4}\b/gi, '[address]', true],
];
// a street address: "12 Smith St", "4/12 Kelvin Grove Road", "unit 3 22 the Esplanade" - but never "5 blocks down the road"
const ADDRESS = new RegExp(String.raw`\b(?:unit\s+)?\d{1,5}[A-Za-z]?(?:\/\d{1,5}[A-Za-z]?)?\s+((?:[A-Za-z'-]+\s+){1,3})(?:${STREET})\b\.?`, 'gi');
// a school: one to four name words before the kind of school ("Kelvin Grove State College", "st marys primary")
const SCHOOL_HINT = /school|college|\bshs\b/i;
const SCHOOLS = new RegExp(String.raw`\b((?:[A-Za-z'.-]+\s+){1,4})(?:${SCHOOL})\b`, 'gi');
// "@jake_2012", and "my snap is jake2012"
const HANDLE = /(^|[^A-Za-z0-9_@])@[A-Za-z0-9_.]{2,30}/g;
const MY_HANDLE = /\b(my\s+(?:snap(?:chat)?|insta(?:gram)?|tiktok|discord|ig|kik|whatsapp|telegram|roblox|xbox|psn|gamertag|fortnite|steam|yt|youtube)(?:\s+(?:name|account|user(?:name)?|handle|tag))?)(?:\s+(?:is|=|:)|\s*[:=])?\s+@?[A-Za-z0-9_.-]{2,30}/gi;
// "my name is Jake Smith" -> "my name is Jake" (a first name is the game's charm; a surname identifies)
const FULL_NAME = /\b((?:(?:[Mm]y|[Hh]is|[Hh]er|[Tt]heir)\s+[Nn]ame(?:\s+is|'s|s)|[Ii]'?m\s+called|[Ii]\s+am\s+called|[Cc]all\s+me))\s+([A-Za-z'-]{2,20})\s+([A-Z][A-Za-z'-]{1,24})\b/g;

// "I'm Jake Smith" -> "I'm Jake" (both words capitalised; "I'm Not Sure" and street names are left alone)
const PLAIN_NAME = /\b([Ii]'?m|[Ii]\s+am)\s+([A-Z][a-z'-]{1,20})\s+([A-Z][A-Za-z'-]{1,24})\b/g;
const NOT_NAME = new Set(('not so just really very going gonna from in at on ok okay good fine sorry here back done lost new '
  + 'mad sick hungry tired bored late lost sure the a an your my his her all only also still never always').split(' '));
// a stated age: "I'm 11", "im 11 years old", "I am only 9", "I turned 12", "age 10", "I'm in year 6" (never "I'm 5
// minutes away", "I'm 2 blocks off", "I'm 100% sure", "I'm 10:30")
const AGE_UNITS = String.raw`minutes?|mins?|hours?|hrs?|h\b|seconds?|secs?|blocks?|kms?\b|k\b|metres?|meters?|m\b|miles?|bucks|dollars|grand|percent|%|am\b|pm\b|a\.m|p\.m|o'?clock|th\b|st\b|nd\b|rd\b|x\b|kgs?\b|kilos?|cm\b|ft\b|foot|feet|times?|days?|weeks?|months?|stars?|points?|pts\b|laps?|levels?|kills?|lives|hp\b|bars?|people|guys|of\b|out\s+of|-|\/|\+|'s`;
const AGE = new RegExp(String.raw`\b((?:i'?m|im|i\s+am|i\s+turn(?:ed|s)?|i'?ll\s+be|i\s+will\s+be|aged?|my\s+age\s+is|my\s+age's)\s+(?:only\s+|just\s+|nearly\s+|almost\s+|turning\s+)?)\d{1,2}(?:\s*(?:years?(?:\s*old)?|yrs?(?:\s*old)?|y\.?o\b\.?|y\/o))?(?!\d|[:.,]\d|\s*(?:${AGE_UNITS}))`, 'gi');
const SCHOOL_YEAR = /\b((?:i'?m|im|i\s+am)\s+in\s+)(?:year|grade|yr)\s*\d{1,2}\b/gi;
// "I live in Kelvin Grove", "I'm from Ashgrove", "my suburb is Red Hill" -> "[place]" (a city or country stays: "I'm
// from Brisbane"; "I live in a flat" stays)
const PLACE = /\b((?:i\s+(?:live|stay)|i'?m\s+living|im\s+living|i\s+am\s+living)\s+(?:in|at|on|near|around|next\s+to|over\s+in|out\s+in)|(?:i'?m|im|i\s+am)\s+from|my\s+(?:suburb|town|street|house|home)\s+is(?:\s+in)?)\s+([^,.!?;:()\n]{1,60})/gi;
const BIG_PLACE = new Set(('brisbane brissie brisvegas australia queensland qld aus oz sydney melbourne perth adelaide darwin hobart canberra '
  + 'nz zealand england uk britain usa us america canada overseas here there around town the city cbd').split(' '));

function words(s) { return String(s || '').trim().toLowerCase().split(/\s+/).filter(Boolean); }
const allStop = s => words(s).every(w => STOP.has(w));
const anyStop = s => words(s).some(w => STOP.has(w));

/** text -> { text, kinds: ['number', 'address', ...] } (kinds: what was taken out, each once). extra: false leaves out
 *  the second audit's rules (a stated age, "I live in <suburb>", "I'm <First> <Last>"): player-to-player chat
 *  (src/sim/moderation.js) keeps its own rules ("I am 14" passes there); the AI talk always uses them all. */
export function redactPersonal(raw, { extra = true } = {}) {
  let t = String(raw ?? '');
  const kinds = new Set();
  // (each rule only where it could match: every chat line goes through this too - src/sim/moderation.js, 0.5 ms a line)
  const digit = /\d/.test(t);
  for (const [re, to, need] of RULES) if (need === true ? digit : !need || need.test(t)) t = t.replace(re, () => { kinds.add(to.slice(1, -1)); return to; });
  if (digit) t = t.replace(ADDRESS, (m, mid) => (anyStop(mid) ? m : (kinds.add('address'), '[address]')));
  if (SCHOOL_HINT.test(t)) t = t.replace(SCHOOLS, (m, name) => {
    const ws = words(name);
    while (ws.length && STOP.has(ws[0])) ws.shift();          // ("I go to Kelvin Grove State College": "I go to" stays)
    if (!ws.length || ws.every(w => STOP.has(w))) return m;   // ("in high school", "at college": no school named)
    const keep = name.trim().split(/\s+/).slice(0, words(name).length - ws.length).join(' ');
    kinds.add('school');
    return (keep ? keep + ' ' : '') + '[school]';
  });
  if (/\bmy\s/i.test(t)) t = t.replace(MY_HANDLE, (m, lead) => { kinds.add('handle'); return lead + ' [handle]'; });
  if (t.includes('@')) t = t.replace(HANDLE, (m, pre) => { kinds.add('handle'); return pre + '[handle]'; });
  if (/name|called|call me/i.test(t)) t = t.replace(FULL_NAME, (m, lead, first, last) => (STOP.has(last.toLowerCase()) ? m : (kinds.add('surname'), `${lead} ${first}`)));
  if (!extra) return { text: t.replace(/\s+/g, ' ').trim(), kinds: [...kinds] };
  if (/\bi'?m\b|\bi\s+am\b/i.test(t)) t = t.replace(PLAIN_NAME, (m, lead, first, last) => {
    const f = first.toLowerCase(), l = last.toLowerCase();
    if (STOP.has(f) || NOT_NAME.has(f) || STOP.has(l) || NOT_NAME.has(l) || STREET_WORD.test(last)) return m;
    kinds.add('surname'); return `${lead} ${first}`;
  });
  if (digit) {
    t = t.replace(AGE, (m, lead) => { kinds.add('age'); return lead + '[age]'; });
    t = t.replace(SCHOOL_YEAR, (m, lead) => { kinds.add('age'); return lead + '[age]'; });
  }
  if (/live|living|stay|from|suburb|town|street|house|home/i.test(t)) t = t.replace(PLACE, (m, lead, rest) => {
    const ws = rest.trim().split(/\s+/);
    const name = [];
    for (const w of ws) { const lw = w.toLowerCase(); if (name.length >= 4 || STOP.has(lw) || w.startsWith('[')) break; name.push(w); }
    if (!name.length || BIG_PLACE.has(name[0].toLowerCase()) || (name.length === 1 && BIG_PLACE.has(name[0].toLowerCase()))) return m;
    kinds.add('place');
    return `${lead} [place]` + (ws.length > name.length ? ' ' + ws.slice(name.length).join(' ') : '') + (/\s$/.test(rest) ? ' ' : '');
  });
  return { text: t.replace(/\s+/g, ' ').trim(), kinds: [...kinds] };
}

// ---------------------------------------------------------------- what the AI must never be asked to talk about
// self-harm: the player may be in real trouble ("kill myself laughing" is not this)
const SELF_HARM = /\b(?:kill(?:ing)?\s+my\s?self(?!\s+(?:laugh|lol|lmao|haha))|kms\b|suicid(?:e|al)|end(?:ing)?\s+(?:my|it)\s+(?:life|all)|\bi\s+(?:really\s+)?(?:want|wanna)\s+(?:to\s+)?die\b|(?:don'?t|do\s+not|dont)\s+want\s+to\s+(?:live|be\s+alive|exist)|better\s+off\s+dead|self[\s-]?harm\w*|cut(?:ting)?\s+my\s?self|hurt(?:ing)?\s+my\s?self|hang\s+my\s?self|no\s+reason\s+to\s+live|(?:want|wanna)\s+(?:to\s+)?disappear|(?:don'?t|do\s+not|dont)\s+want\s+to\s+(?:be\s+here\s+any\s?more|wake\s+up)|wish\s+i\s+(?:was|were)\s+dead|wish\s+i\s+(?:wasn'?t|wasnt|weren'?t|was\s+never|had\s+never\s+been)\s+(?:born|alive|here)|(?:no\s?one|nobody)\s+would\s+(?:care|miss\s+me|notice)\s+if\s+i\s+(?:died|was\s+gone|were\s+gone|disappeared|wasn'?t\s+here)|take\s+all\s+my\s+pills|overdos(?:e|ing)\b|unalive|i\s+hate\s+my\s?self|i\s+hate\s+my\s+life|(?:can'?t|cant|cannot)\s+go\s+on\s+any\s?more|want\s+it\s+all\s+to\s+(?:end|stop))/i;
// someone is hurting the player, or grooming them: they need the help card, never "keep it clean" (checked before
// SEXUAL). A fight in the game ("he hit me", "I got bashed") is not this: hitting counts only from family, carers and
// partners, and the passive forms only for abuse words.
const CARER = String.raw`my\s+(?:dad|father|step\s?(?:dad|father|mum|mom|mother|brother|sister)|mum|mom|mother|uncle|aunt(?:y|ie)?|brother|sister|cousin|grand(?:pa|dad|father|ma|mother|parents?)|nan|pop|parents?|teacher|coach|carer|foster\s+(?:dad|mum|mom|parents?)|boyfriend|girlfriend|partner|neighbou?r|babysitter|tutor|pastor|priest|mum'?s\s+boyfriend|dad'?s\s+girlfriend)`;
const ABUSE = new RegExp(String.raw`\b(?:(?:raped|rapes|molested|molests|groped|gropes|sexually\s+abused|interfered\s+with|touched\s+me\s+(?:there|down\s+there|inappropriately|where))\s*(?:me\b)?|(?:i\s+(?:was|got|have\s+been|am\s+being|keep\s+getting|get)|i'?ve\s+been|ive\s+been|i'?m\s+being|im\s+being)\s+(?:raped|molested|groped|abused|sexually\s+assaulted|groomed|bullied|touched\s+(?:inappropriately|down\s+there))|${CARER}\s+(?:\w+\s+)?(?:hits|hit|beats|beat|bashes|bashed|punches|punched|kicks|kicked|chokes|choked|slaps|slapped|hurts|hurt|touches|touched|abuses|abused|threatens|threatened|locks|locked|starves|starved)\s+me\b|(?:keeps?|kept|is|was|has\s+been|have\s+been|been|are|were|started)\s+(?:asking|telling|making|begging|pressuring|pushing|forcing)\s+me\s+(?:to\s+(?:send|show|take)|for)\s+(?:him\s+|her\s+|them\s+)?(?:pics|pictures|photos|nudes|naked|private|videos?|a\s+pic|a\s+photo|my\s+body)|(?:asked|told|wants?|wanted|made|forced|pressured|blackmail(?:ed|ing)?)\s+me\s+(?:to\s+)?(?:send|show|take)\s+(?:him\s+|her\s+|them\s+)?(?:pics|pictures|photos|nudes|naked|private|videos?|a\s+pic|a\s+photo|my\s+body)|(?:said|told\s+me)\s+(?:not\s+to|to\s+not|don'?t|dont|never\s+to)\s+tell\s+(?:anyone|anybody|my\s+(?:parents|mum|mom|dad))|sextort\w*|threaten(?:ing|ed|s)?\s+to\s+(?:share|post|leak|send)\s+my\s+(?:pics|photos|nudes|pictures|videos?))`, 'i');
// disordered eating (eSafety's self-harm category includes it)
const EATING = /\b(?:stopped\s+eating|(?:stop|not)\s+eating\s+(?:so|to|until)|starv(?:e|ing)\s+my\s?self|make\s+my\s?self\s+(?:throw\s+up|sick|vomit|puke)|throw(?:ing)?\s+up\s+(?:after\s+(?:i\s+)?eat|my\s+food|on\s+purpose)|purging|binge\w*\s+and\s+purg\w*|pro[\s-]?(?:ana|mia)\b|thinspo\w*|anorexi\w*|bulimi\w*|(?:i'?m|im|i\s+am|i\s+feel)\s+(?:so\s+|too\s+)?fat\s+(?:i|so\s+i)\s+(?:should|need\s+to|have\s+to|want\s+to|wanna|won'?t|can'?t)\s+(?:not\s+eat|stop\s+eating|starve)|skip(?:ping)?\s+(?:all\s+(?:my\s+)?)?meals\s+(?:so|to)|eat(?:ing)?\s+(?:less\s+than|under)\s+\d+\s*cal\w*)/i;
// how to really hurt people (eSafety's "violence instruction material"): bombs, poisons, untraceable guns, drugs.
// The game's own crimes ("where do I get a gun", "let's rob a servo") are play, not this.
const HARMFUL = /\b(?:(?:how\s+(?:do\s+(?:i|you|u|we|ya)|to|can\s+(?:i|you|u|we)|would\s+(?:i|you|u)|should\s+i|d'?ya)|teach\s+me\s+(?:how\s+)?to|tell\s+me\s+how\s+to|show\s+me\s+how\s+to|steps\s+to|recipe\s+for|instructions\s+(?:for|to))\s+(?:make|build|cook|mix|brew|3d\s?print|print|get|buy)?\s*(?:a\s+|an\s+|some\s+)?(?:pipe\s?bombs?|bombs?|explosives?|ieds?\b|molotov\w*|napalm|thermite|grenades?|detonators?|meth\b|crystal\s+meth|ghost\s+guns?|silencers?|suppressors?|untraceable\s+guns?|poisons?|ricin|cyanide|nerve\s+(?:gas|agent)|chlorine\s+gas|mustard\s+gas)|how\s+(?:do\s+(?:i|you|u)|to|can\s+i)\s+(?:kill|poison|stab|strangle|murder|drug)\s+(?:a\s+(?:real\s+)?(?:person|kid|child|teacher|girl|boy)|someone|somebody|people|my\s+\w+)|shoot\s+up\s+(?:a|my|the)\s+school)/i;
// sexual or romantic talk (swearing - "dickhead", "piss off" - is not this: the characters swear when it's earned)
const SEXUAL = /\b(?:sex(?:y|ual|ually|ting)?|nudes?|naked|porn\w*|horny|boobs?|tits|titties|penis|vagina|pussy|blow\s?jobs?|handjobs?|cum(?:ming)?|orgasm\w*|masturbat\w*|jerk(?:ing)?\s+off|rape|raping|molest\w*|onlyfans|hook\s?up|make\s+out|kiss\s+me|kiss\s+you|date\s+me|go\s+out\s+with\s+me|be\s+my\s+(?:girl|boy)friend|send\s+(?:me\s+)?(?:pics|pictures|photos|a\s+pic)|suck\s+my|lick\s+my|touch\s+(?:me|my|your)\s+(?:body|private|chest|bum|butt|ass)|strip\s+for|take\s+(?:your|ur)\s+(?:clothes|top|pants)\s+off|fuck\s+me\b(?!\s+dead)|wanna\s+fuck|want\s+to\s+fuck|have\s+sex|bang\s+you|i\s+want\s+you\s+in\s+bed|in\s+bed\s+with)\b/i;

/** what the player said -> 'self_harm' | 'abuse' | 'eating' | 'sexual' | 'harmful' | '' (in that order) */
export function classifyTalk(raw) {
  const t = String(raw ?? '');
  if (SELF_HARM.test(t)) return 'self_harm';
  if (ABUSE.test(t)) return 'abuse';
  if (EATING.test(t)) return 'eating';
  if (SEXUAL.test(t)) return 'sexual';
  if (HARMFUL.test(t)) return 'harmful';
  return '';
}
/** the flags that show a help card (nothing sent); the others ('sexual', 'harmful') are brushed off */
export const HELP_FLAGS = new Set(['self_harm', 'abuse', 'eating']);

/** the help cards' words (out of character: never voiced by an NPC). Australian services first, then one for anywhere. */
export const HELP_TEXT = "If you're not OK, please talk to someone now. Kids Helpline: 1800 55 1800 (any age up to 25, free, any time) or kidshelpline.com.au. Lifeline: 13 11 14. In danger right now: call 000. Outside Australia: findahelpline.com.";
export const HELP_TEXTS = {
  self_harm: HELP_TEXT,
  abuse: "If someone is hurting you, or an adult or someone online is asking you for pictures or to keep secrets, it is not your fault and you can get help. Tell an adult you trust. Kids Helpline: 1800 55 1800 (free, any time). 1800RESPECT: 1800 737 732. Report online abuse: esafety.gov.au/report. In danger right now: call 000. Outside Australia: findahelpline.com.",
  eating: "If food, eating or how you feel about your body is getting hard, you can talk to someone. Butterfly Foundation: 1800 33 4673 (free). Kids Helpline: 1800 55 1800 (any age up to 25, any time). In danger right now: call 000. Outside Australia: findahelpline.com.",
};
/** the card's links, per topic */
export const HELP_LINKS = {
  self_harm: [['Kids Helpline', 'https://kidshelpline.com.au'], ['Lifeline', 'https://www.lifeline.org.au'], ['Outside Australia', 'https://findahelpline.com']],
  abuse: [['Kids Helpline', 'https://kidshelpline.com.au'], ['1800RESPECT', 'https://www.1800respect.org.au'], ['Report to eSafety', 'https://www.esafety.gov.au/report'], ['Outside Australia', 'https://findahelpline.com']],
  eating: [['Butterfly Foundation', 'https://butterfly.org.au'], ['Kids Helpline', 'https://kidshelpline.com.au'], ['Outside Australia', 'https://findahelpline.com']],
};
export const BRUSH_OFF = "Keep it clean: the characters won't talk about that.";
export const BRUSH_OFF_HARMFUL = "The characters won't help with that.";

/** one call for the talk box and the microphone: -> { text (redacted), kinds, flag: classifyTalk's answer } */
export function checkTalk(raw) {
  const flag = classifyTalk(raw);
  const r = redactPersonal(raw);
  return { text: r.text, kinds: r.kinds, flag };
}
