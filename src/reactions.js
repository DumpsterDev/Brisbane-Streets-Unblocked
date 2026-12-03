// Short spoken reactions, many per situation (data/reactions.json), so one clip doesn't play over and over: a person
// hit by a car cries out in their own voice, the people who saw it shout ("Get his rego!"), someone nearly run over
// has a go at you, and a crackhead has 32 ways of coming after you in one of three native Australian voices.
//   - each crowd voice has its own handful of lines per situation (subset(): a stable pick per voice, the same one the
//     recording tool uses), so two people hit in a row don't say the same thing; crackheads have every line
//   - no repeats: a shuffled bag per voice and situation, and never one of the last few lines anyone said in it
//   - every line is pre-recorded in the voices that say it (python -m ai.tools.pregen_lines --only reactions), so it
//     plays at once from the agent service's cache; one that isn't renders on first use and is cached for next time
//   - the voice goes through the agent link (src/agentlink.js sayLine): subtitle with the speaker's name, their mouth
//     moving, heard across the street when shouted; without the agent service, the words alone as a subtitle
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const shuffle = (a, rnd) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

export const Reactions = {
  ready: false,
  banks: {},
  voices: {},
  link: null,               // src/agentlink.js (set by main.js once the AI NPCs start)
  voiceOf: null,            // (person) -> the voice they talk in (src/cityai.js voiceOf), set by main.js
  prefetcher: null,         // (text, voice, emotion, delivery) -> fetch a recording ahead (src/voices.js prefetch), set by main.js
  rnd: Math.random,
  _bags: new Map(),         // bank|voice -> lines still to come (shuffled)
  _recent: new Map(),       // bank -> the last few lines said in it, by anyone
  _subsets: new Map(),

  async load(url = 'data/reactions.json') {
    try {
      const r = await fetch(url, { cache: 'no-cache' });
      if (!r.ok) return false;
      const d = await r.json();
      this.banks = d.banks || {}; this.voices = d.voices || {};
      this.ready = Object.keys(this.banks).length > 0;
    } catch { this.ready = false; }
    return this.ready;
  },
  /** the lines this voice says in a bank: all of them, or its own per_voice of them (ai/tools/pregen_lines.py
   *  reaction_subset picks the same ones, so they're the ones recorded) */
  subset(key, voice) {
    const b = this.banks[key]; if (!b) return [];
    const k = key + '|' + voice;
    let s = this._subsets.get(k);
    if (!s) {
      const n = b.per_voice || b.lines.length;
      s = n >= b.lines.length ? b.lines.slice() : b.lines.slice().sort((p, q) => hash(voice + '|' + p) - hash(voice + '|' + q)).slice(0, n);
      this._subsets.set(k, s);
    }
    return s;
  },
  /** the next line for (bank, voice): out of its shuffled bag, skipping the bank's last few lines */
  pick(key, voice) {
    const pool = this.subset(key, voice); if (!pool.length) return null;
    const bk = key + '|' + voice, recent = this._recent.get(key) || [];
    let bag = this._bags.get(bk);
    if (!bag || !bag.length) {
      bag = shuffle(pool.slice(), this.rnd);
      if (bag.length > 1 && bag[bag.length - 1] === recent[recent.length - 1]) [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
      this._bags.set(bk, bag);
    }
    // the first line in the bag nobody has said in the last few (two bystanders shouting the same words sounds canned),
    // else another of this voice's lines nobody has, else one that isn't the very last; a line skipped now stays in
    // the bag for later
    const last4 = recent.slice(-4), last1 = recent[recent.length - 1];
    const said = t => { recent.push(t); if (recent.length > 8) recent.shift(); this._recent.set(key, recent); return t; };
    let i = -1;
    for (let k = bag.length - 1; k >= 0 && i < 0; k--) if (!last4.includes(bag[k])) i = k;
    if (i < 0) {                            // everything left in the bag was just said: another of this voice's lines
      const alt = pool.filter(t => !last4.includes(t));
      if (alt.length) return said(alt[Math.floor(this.rnd() * alt.length)]);
      for (let k = bag.length - 1; k >= 0 && i < 0; k--) if (bag[k] !== last1) i = k;
      if (i < 0) i = bag.length - 1;
    }
    return said(bag.splice(i, 1)[0]);
  },
  /** the line pick() would give next for (bank, voice), without taking it (null: not known yet) */
  peek(key, voice) {
    const bag = this._bags.get(key + '|' + voice); if (!bag?.length) return null;
    const last4 = (this._recent.get(key) || []).slice(-4);
    for (let k = bag.length - 1; k >= 0; k--) if (!last4.includes(bag[k])) return bag[k];
    return null;
  },
  /** fetch (bank, voice)'s next line ahead, and also(text) -> another line it may be said as: so it starts with no wait */
  prefetchNext(key, voice, also = null) {
    const b = this.banks[key], next = b && this.prefetcher ? this.peek(key, voice) : null; if (!next) return;
    try {
      this.prefetcher(next, voice, b.emotion, b.directions?.[next] || '');
      const alt = also?.(next); if (alt) this.prefetcher(alt, voice, b.emotion, '');
    } catch { /* (only ahead of time) */ }
  },
  /** a stable voice for someone the AI layer doesn't know (a crackhead, a person with no service): from the bank's voices */
  fallbackVoice(key, id, female) {
    const b = this.banks[key], all = (b && this.voices[b.who]) || [];
    const mine = all.filter(v => (female ? /_f(_|\d|$)/ : /_m(_|\d|$)|tradie/).test(v));
    const pool = mine.length ? mine : all;
    return pool.length ? pool[hash(String(id)) % pool.length] : null;
  },
  /** say a reaction. opts: voice | person (their voice via voiceOf) + female/id (fallback voice), where: follow () =>
   *  ({x, z}) or at {x, z}, name (subtitle speaker, default 'Pedestrian'), speaker (their Human: mouth), key, delay (s),
   *  prio, onLine(line) (the speech line once it starts: line.live() while it's still being said), swap(text) (another
   *  line said in its place this time, recorded under its own words: Calories Guy's catchphrase), share (online: the
   *  players near hear it too - TALK with its recording). -> the text (for a
   *  speech bubble) or null */
  say(key, opts = {}) {
    if (!this.ready || !this.banks[key] || !this.link?.sayLine) return null;   // (null: the caller does what it did before)
    const b = this.banks[key];
    const voice = opts.voice || (opts.person && this.voiceOf?.(opts.person)) || this.fallbackVoice(key, opts.id ?? opts.person?.x ?? 0, opts.female);
    if (!voice) return null;
    let text = this.pick(key, voice);
    if (!text) return null;
    text = opts.swap?.(text) || text;
    const go = () => {
      const line = this.link?.sayLine?.({
        name: opts.name || 'Pedestrian', text, follow: opts.follow, at: opts.at, speaker: opts.speaker, key: opts.key,
        shout: b.emotion !== 'mutter' && !b.quiet, secs: opts.secs, prio: opts.prio,     // (quiet: overheard, said not shouted)
        share: !!opts.share,                                                              // (online: to the players near, with its recording - src/agentlink.js onShare)
        // (directions: a line's own delivery note, when it was recorded with one: data/reactions.json bank.directions)
        r: { voice_id: voice, emotion: b.emotion, intensity: b.intensity ?? 0.8, delivery: b.directions?.[text] || '' },
      });
      opts.onLine?.(line || null);                   // (the line itself: line.live() while it's being said, src/speech.js)
      return line;
    };
    if (opts.delay > 0) setTimeout(go, opts.delay * 1000); else go();
    return text;
  },
};
