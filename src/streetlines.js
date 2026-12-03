// Street lines: what people say depends on WHAT HAPPENED and WHO THEY ARE (data/street_lines.json: 24 situations x 12
// personas, ~580 lines). A tradie cleaned up by a Lime says something else than a nan knocked flat by a runner, and an
// eshay chasing you at five stars has two dozen things to yell.
//
//   PICKING   choose(situation, npc, opts): the speaker's persona (personaOf: their look / kind / voice), then
//             - lines already RECORDED in their own voice (data/street_lines_audio.json, made by
//               python -m ai.tools.pregen_lines --only street): instant, no render
//             - for an `instant` situation (the cry the moment it happens): recorded lines of the fallback personas, then
//               the legacy bank in data/reactions.json (hit_pain, near_miss, hit_witness: recorded in every crowd voice)
//             - else any line of their persona (and its fallbacks): rendered in THEIR voice the first time (one render,
//               cached for good; a delayed line is rendered ahead, so it's ready when it's due)
//             never a line this person said lately (per person, last 8) and, while there's another, not one anybody said
//             in that situation lately (last 5); a line naming another vehicle (scooter / bike / car / running) than the
//             one it was is never used.
//   SAYING    react(npc, situation, opts): the line in the person's own voice through the agent link (src/agentlink.js
//             sayLine: the speech scheduler, a caption over their head, their mouth moving), or null (nothing to say, or
//             the link isn't up: the caller does what it did before).
//   HELPERS   crash() (a whole knock-down: the victim's cry, then for one rider-less / offline case their follow-up, a
//             bystander helping them up, another ringing Triple Zero), callCops() (phone to the ear), askForHelp(),
//             helpUp(), witness(), bump(), and the hooks for what comes next: eshayChase(), eshayBanter(), kids(),
//             atKids(), busker(), lineFor() (the T-talk flow).
//
// HOW TO CALL IT (main.js sets link / voiceOf / nameOf / people / onReport / toast and loads it):
//   StreetLines.react(ped, 'hit_by_scooter', { vehicle: 'scooter', byPlayer: true })     -> text | null
//   StreetLines.crash(ped, { vehicle: 'scooter'|'bike'|'ebike'|'car'|'foot', speed: m/s, byPlayer, rider, down })
//   StreetLines.callCops(witness, { report: { kind: 'ped' } })   (report: a real Triple Zero call, crime.witnessReport)
//   StreetLines.askForHelp(victim)   StreetLines.helpUp(helper, victim)
//   StreetLines.eshayChase(lad)      (5 stars: a lad chasing you; one pack line every ~1.6 s at most)
//   StreetLines.eshayBanter(lad)     StreetLines.kids(kid)   StreetLines.atKids(adult)   StreetLines.busker(b, 'patter'|'thanks')
//   StreetLines.lineFor(npc, 'brush_off')  -> { text, voice_id, emotion, intensity } to say yourself (no speaking)
// HOOKS FOR WHAT'S QUEUED (lines written and recorded, nothing else to build here):
//   - scooter / bike / e-bike riders (AI) hitting people: peds.hit(p, { vx, vz, mass, veh, vehicle: 'bike' }) (the
//     witnesses' shout in src/ragdoll.js panic follows `vehicle`), then StreetLines.crash(p, { vehicle, speed, rider,
//     byPlayer: false }): no agent-service line is coming for an AI rider's victim, so theirs is said too
//   - kids on e-bikes / groups blocking the street: give a kid o.persona = 'kid' (or look.kid), then kids(kid) every
//     ~6-10 s per group; atKids(adult) for a passer-by telling them off. Kid lines are recorded in the young voices.
//   - buskers: busker(b, 'patter') between songs, busker(b, 'thanks') when the player drops a coin
//   - eshays chasing at five stars: eshayChase(lad) from the chase loop (it throttles the pack); eshayBanter(lad) for
//     ambient packs (src/eshays.js speak() already mixes these into its banter)
//   - the T-talk flow: lineFor(o, 'player_talks_to_them' | 'brush_off' | 'friendly_chat_close') when no AI answer comes
//     (src/cityai.js uses brush_off and friendly_chat_close already); the AI's own reply stays the main thing
//   - witnesses: react(o, 'punched_witness' | 'robbery_witness'); a victim: react(o, 'punched' | 'shoved')
// opts (all optional): persona (force one), kind ('ped'|'loc'|'ch'|'esh'|'drv'), voice, key (speaker key), name
//   (caption name), vehicle, delay (s, game clock), prio (src/speech.js PRIO), valid (() => still worth saying),
//   whileDown (they may say it lying on the ground; else a person who is down says nothing), recordedOnly (never render
//   live: ambient chatter), follow (() => {x, z}), onLine(line).
import { Reactions } from './reactions.js';
import { Speech, PRIO } from './speech.js';
import { Voices } from './voices.js';

const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// a line that names a vehicle is only for that vehicle ('ebike' is a bike, a bus or a truck a car)
export const VEHICLE_WORDS = {
  scooter: /\b(scooters?|lime|lyme|lemos?)\b/i,
  bike: /\b(bikes?|bikeway|cyclists?|lycra|tour de france)\b/i,
  car: /\b(cars?|drive|drove|driving|driver|rego|licence|number plate|crossing|green man)\b/i,
  foot: /\b(runnin'|running|runner)\b/i,
};
const VEHICLE_KIND = { scooter: 'scooter', lime: 'scooter', bike: 'bike', ebike: 'bike', bicycle: 'bike', car: 'car', bus: 'car', truck: 'car', ute: 'car', foot: 'foot', run: 'foot' };
export const vehicleKind = v => (v ? VEHICLE_KIND[String(v).toLowerCase()] || null : null);
export function vehicleOK(text, vehicle) {
  const k = vehicleKind(vehicle);
  if (!k) return true;
  for (const [w, re] of Object.entries(VEHICLE_WORDS)) if (w !== k && re.test(text)) return false;
  return true;
}
// how it's said out loud: shouted (heard across the street) or said
const SHOUTED = new Set(['angry', 'afraid', 'horror', 'pain', 'taunt', 'excited']);
const NAMES = { eshay: 'Eshay', crackhead: 'Crackhead', busker: 'Busker', kid: 'Kid', tourist: 'Tourist', tradie: 'Tradie' };
const PER_NPC = 8, PER_SITUATION = 5;

export const StreetLines = {
  ready: false,
  data: null,
  // set by main.js: the agent link (sayLine), who talks in which voice / is called what (src/cityai.js), the people
  // about (for crash witnesses: [{o, kind}]), a Triple Zero report (crime.witnessReport), a toast
  link: null, voiceOf: null, nameOf: null, people: null, onReport: null, toast: null, player: null,
  rnd: Math.random,
  rec: new Map(),            // `${situation}|${persona}|${voice}` -> [{t, e}] recorded in that voice
  recCount: 0,
  _npc: new Map(),           // speaker key -> the last lines they said
  _recent: new Map(),        // situation -> the last lines anybody said in it
  _pre: new Map(),           // voice|emotion|text -> Promise (a render started ahead of a delayed line)
  _t: new Map(),             // throttles: name -> game time
  log: [],
  stats: { said: 0, recorded: 0, legacy: 0, live: 0, none: 0 },

  async load(url = 'data/street_lines.json', audioUrl = 'data/street_lines_audio.json') {
    try {
      const [d, a] = await Promise.all([url, audioUrl].map(u => fetch(u, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null)));
      if (d) this.init(d, a);
    } catch { this.ready = false; }
    return this.ready;
  },
  /** the catalogue (and what's recorded) straight in: tools/test_streetlines.mjs, or after load() */
  init(data, audio = null) {
    this.data = data;
    this.rec.clear(); this.recCount = 0;
    for (const l of audio?.lines || []) {
      // (a take whose words are no longer in the catalogue is stale: the line was rewritten, so it isn't said)
      if (data?.situations && !(data.situations[l.s]?.lines?.[l.p] || []).includes(l.t)) continue;
      const k = `${l.s}|${l.p}|${l.v}`;
      if (!this.rec.has(k)) this.rec.set(k, []);
      // (d / i: the take's own delivery note and intensity, when it was recorded with one: asked for exactly so)
      this.rec.get(k).push({ t: l.t, e: l.e, ...(l.d ? { d: l.d } : {}), ...(l.i != null ? { i: l.i } : {}) });
      this.recCount++;
    }
    this.ready = !!data?.situations;
    return this;
  },
  get SP() { return this.link?.speech || Speech; },
  now() { return this.SP.clock ?? 0; },

  // ---------------------------------------------------------------- who they are, how they sound
  /** persona from what they look like / what they are: bloke, sheila, older_man, older_woman, young, tradie, office,
   *  tourist, eshay, crackhead, kid, busker. o.persona (set by a feature: a kid on an e-bike) wins. */
  personaOf(o, kind = null) {
    if (!o) return 'bloke';
    if (o.persona && this.data?.personas?.[o.persona]) return o.persona;
    const L = o.h?.look || o.look || {}, a = L.archetype, v = String(o.voice || '');
    // the 2026 roster (src/characters2026.js): a tourist's words are a tourist's; someone who isn't an Australian-English
    // speaker (ai/data/archetypes.json foreign) only says the plain lines, in their own accented voice. Brisbane-born
    // locals, tradies and the like fall through to their looks: they ARE Aussie.
    if ((L.kind === 'c26' || L.intl) && L.persona && this.data?.personas) {     // (L.intl: one of the crowd's international personas)
      if (/^tourist_/.test(L.persona)) return 'tourist';
      if (/^(kebab_owner|rideshare_|student_|intl_)/.test(L.persona) && this.data.personas.newcomer) return 'newcomer';
    }
    if (kind === 'esh' || a === 'eshay' || L.kind === 'eshay' || v.startsWith('eshay')) return 'eshay';
    if (kind === 'ch' || a === 'crackhead' || v.startsWith('ch_au') || v.startsWith('crackhead')) return 'crackhead';
    if (L.guitar || a === 'busker' || o.pose === 'busk') return 'busker';
    const age = L.age;
    if (L.kid || a === 'kid' || (age && age < 16)) return 'kid';
    if (a === 'tourist' || a === 'backpacker' || v.startsWith('tourist')) return 'tourist';
    if (a === 'tradie' || a === 'council' || L.hivis || v.startsWith('tradie')) return 'tradie';
    if (a === 'office' || L.lanyard) return 'office';
    if (age >= 58 || a === 'retiree') return L.female ? 'older_woman' : 'older_man';
    if ((age && age < 30) || a === 'student' || a === 'gym') return 'young';
    return L.female ? 'sheila' : 'bloke';
  },
  femaleOf(o) { const L = o?.h?.look || o?.look || {}; return !!L.female; },
  /** the voice they talk in: theirs (the AI layer's, the eshay's own), else a stable one of their persona's */
  voiceFor(o, persona, opts = {}) {
    if (opts.voice) return opts.voice;
    if (o && typeof o.voice === 'string' && o.voice) return o.voice;
    try { const v = typeof o?.voiceId === 'function' ? o.voiceId() : null; if (v) return v; } catch { /* */ }
    const mine = o ? this.voiceOf?.(o) : null;
    if (mine) return mine;
    const pool = this.voicePool(persona, this.femaleOf(o));
    return pool.length ? pool[hash(String(o?.npcIdentity?.id ?? o?.key ?? Math.round((o?.x || 0) * 10) + ',' + Math.round((o?.z || 0) * 10))) % pool.length] : null;
  },
  voicePool(persona, female = false) {
    const P = this.data?.personas?.[persona], V = this.data?.voices || {};
    if (!P) return [];
    const g = female ? (P.f || P.m) : (P.m || P.f);
    return V[g] || [];
  },
  keyOf(o, persona, opts = {}) {
    return opts.key ?? (persona === 'eshay' ? o?.key : null) ?? o?.npcIdentity?.id ?? o?.key ?? o?.h ?? o;
  },
  /** the personas whose lines this persona may use in a situation, own first ([] = they never say it) */
  chain(situation, persona, female = false) {
    const S = this.data?.situations?.[situation], P = this.data?.personas?.[persona];
    if (!S || !P) return [];
    if (S.only && !S.only.includes(persona)) return [];
    const out = [];
    for (const p of [persona, ...(P.fallback || [])]) {
      const q = p === '$gender' ? (female ? 'sheila' : 'bloke') : p;
      if (!out.includes(q) && S.lines?.[q]?.length) out.push(q);
    }
    return out;
  },

  // ---------------------------------------------------------------- choosing a line (no speaking)
  /** -> { situation, persona, text, voice_id, emotion, intensity, recorded, legacy, key } or null */
  choose(situation, o, opts = {}) {
    if (!this.ready) return null;
    const S = this.data.situations[situation];
    if (!S) return null;
    const persona = opts.persona || this.personaOf(o, opts.kind);
    const female = opts.female ?? this.femaleOf(o);
    const voice = this.voiceFor(o, persona, opts);
    const chain = this.chain(situation, persona, female);
    const key = this.keyOf(o, persona, opts);
    if (!chain.length && !S.legacy) { this.stats.none++; return null; }
    const emo = p => (S.persona_emotion || {})[p] ?? S.emotion;
    const mine = this._npc.get(key) || [], recent = this._recent.get(situation) || [];
    const fitsVehicle = t => vehicleOK(t, opts.vehicle);
    const recorded = p => (this.rec.get(`${situation}|${p}|${voice}`) || []).filter(r => fitsVehicle(r.t))
      .map(r => ({ text: r.t, emotion: r.e, p, recorded: true, ...(r.d ? { delivery: r.d } : {}), ...(r.i != null ? { intensity: r.i } : {}) }));
    const live = p => (S.lines[p] || []).filter(fitsVehicle).map(t => ({ text: t, emotion: emo(p), p, recorded: false }));
    const legacy = () => {
      const b = S.legacy && Reactions.ready ? Reactions.banks?.[S.legacy] : null;
      if (!b || !voice || !Reactions.subset(S.legacy, voice).length || !((Reactions.voices?.[b.who] || []).includes(voice) || (b.who === 'crowd' && (Reactions.voices?.intl || []).includes(voice)))) return [];   // (intl: the international personas' voices, recorded for the crowd banks too)
      return [{ legacy: S.legacy, emotion: b.emotion, intensity: b.intensity, p: persona, recorded: true }];
    };
    const own = chain[0] === persona ? [persona] : [], rest = chain.filter(p => p !== persona);
    const tiers = S.instant
      ? [() => own.flatMap(recorded), () => rest.flatMap(recorded), legacy, () => own.flatMap(live), () => rest.flatMap(live)]
      : [() => own.flatMap(recorded), () => own.flatMap(live), () => rest.flatMap(recorded), () => rest.flatMap(live), legacy];
    const allowLive = !opts.recordedOnly;
    // fresh: not said by them lately, nor by anybody in this situation lately; then only not by them; then not their last
    const rules = [t => !mine.includes(t) && !recent.includes(t), t => !mine.includes(t), t => t !== mine[mine.length - 1]];
    let got = null;
    for (const ok of rules) {
      for (const tier of tiers) {
        const cands = tier().filter(c => (c.recorded || allowLive) && (c.legacy || ok(c.text)));
        if (!cands.length) continue;
        const c = cands[Math.floor(this.rnd() * cands.length)];
        if (c.legacy) {
          const text = Reactions.pick(c.legacy, voice);
          if (!text) continue;
          got = { ...c, text };
        } else got = c;
        break;
      }
      if (got) break;
    }
    if (!got) { this.stats.none++; return null; }
    mine.push(got.text); if (mine.length > PER_NPC) mine.shift();
    this._npc.set(key, mine);
    if (this._npc.size > 400) this._npc.delete(this._npc.keys().next().value);
    recent.push(got.text); if (recent.length > PER_SITUATION) recent.shift();
    this._recent.set(situation, recent);
    this.stats[got.legacy ? 'legacy' : got.recorded ? 'recorded' : 'live']++;
    return { situation, persona, from: got.p, text: got.text, voice_id: voice, emotion: got.emotion, intensity: got.intensity ?? S.intensity ?? 0.8,
             delivery: got.delivery || '', recorded: !!got.recorded, legacy: got.legacy || null, key };
  },
  /** a line for the caller to say itself (the T-talk flow: src/cityai.js act) -> { text, voice_id, emotion, intensity } */
  lineFor(o, situation, opts = {}) { return this.choose(situation, o, opts); },

  // ---------------------------------------------------------------- saying it
  /** render a line ahead (a delayed line not yet recorded): the stream is drained so the service caches it; when the
   *  line is due it plays from the cache. -> Promise<bool> (null: no AI voice) */
  prefetch(voice, emotion, text, intensity = 0.8) {
    if (!Voices.aiVoice || !voice || !text) return null;
    const k = `${voice}|${emotion}|${text}`;
    if (this._pre.has(k)) return this._pre.get(k);
    const p = Voices.aiTTS(text, voice, emotion, 6000, intensity)
      .then(r => (r?.stream_url ? fetch(r.stream_url).then(x => x.arrayBuffer()).then(b => b.byteLength > 0) : !!r?.audio_url))
      .catch(() => false);
    this._pre.set(k, p);
    if (this._pre.size > 60) this._pre.delete(this._pre.keys().next().value);
    return p;
  },
  /** someone says a line for what just happened -> the text (null: nothing said; the caller falls back) */
  react(o, situation, opts = {}) {
    if (!this.ready || !o || !this.link?.sayLine) return null;
    if (o.down > 0 && !opts.whileDown && !this._victimSituation(situation)) return null;
    const c = this.choose(situation, o, opts);
    if (!c) return null;
    const SP = this.SP, link = this.link;
    const follow = opts.follow || (() => ({ x: o.x, z: o.z }));
    const name = opts.name || this.nameOf?.(o) || NAMES[c.persona] || 'Pedestrian';
    const shout = opts.shout ?? (SHOUTED.has(c.emotion) && c.intensity > 0.55);
    const valid = () => (!opts.valid || !!opts.valid()) && o.state !== 'gone' && (!(o.down > 0) || opts.whileDown || this._victimSituation(situation));
    const say = () => {
      if (!valid()) return;
      const line = link.sayLine({ name, text: c.text, follow, speaker: o.h, key: c.key, prio: opts.prio ?? PRIO.urgent, shout, secs: opts.secs, valid,
                                  r: { voice_id: c.voice_id, emotion: c.emotion, intensity: c.intensity, delivery: c.delivery || '' } });
      this.stats.said += line ? 1 : 0;
      try { opts.onLine?.(line || null); } catch (err) { console.warn('streetlines onLine', err); }
    };
    const delay = opts.delay || 0;
    const ahead = delay > 0 && !c.recorded ? this.prefetch(c.voice_id, c.emotion, c.text, c.intensity) : null;
    if (delay > 0) {
      SP.after(delay, () => {
        if (!ahead) { say(); return; }
        let done = false;                                  // still rendering: wait for it (up to 6 s more), then say it
        ahead.then(() => { if (!done) { done = true; say(); } });
        SP.after(6, () => { if (!done) { done = true; say(); } });
      });
    } else say();
    this.log.push([+this.now().toFixed(1), situation, c.persona, c.voice_id, c.legacy ? 'legacy' : c.recorded ? 'rec' : 'live', c.text]);
    if (this.log.length > 40) this.log.shift();
    return c.text;
  },
  _victimSituation: s => /^(hit_by_|knocked_over|fell_hurt|asks_for_help|punched$|shoved$)/.test(s),

  /** on the phone to Triple Zero: phone to the ear, the call, phone away. report: { kind, x, z, t } (or true) makes it a
   *  real call (crime.witnessReport via onReport; an eshay never rings it in) */
  callCops(o, opts = {}) {
    if (!this.ready || !o) return null;
    const S = this.data.situations.calls_cops, persona = opts.persona || this.personaOf(o, opts.kind);
    const phone = !(S.no_phone || []).includes(persona) && typeof o.h?.phone === 'function';
    const delay = opts.delay ?? 1.2;                       // (dialling)
    const SP = this.SP;
    const down = () => { if (phone) try { o.h.phone(false); } catch { /* */ } };
    const text = this.react(o, 'calls_cops', { prio: PRIO.urgent, ...opts, persona, delay,
      onLine: line => { if (line?.done) line.done.then(() => SP.after(1.2, down)); else down(); opts.onLine?.(line); } });
    if (!text) return null;
    if (phone) { try { o.h.phone(true); } catch { /* */ } SP.after(delay + 16, down); }
    const name = opts.name || this.nameOf?.(o) || 'Someone';
    if (this.toast && this.player && Math.hypot(o.x - this.player.x, o.z - this.player.z) < 35) SP.after(delay, () => this.toast(`${name} is calling Triple Zero`, 2.5));
    if (opts.report && this.onReport && !(S.no_report || []).includes(persona)) {
      const r = opts.report === true ? {} : opts.report;
      const t0 = Number.isFinite(r.t) ? r.t : undefined, rx = r.x ?? o.x, rz = r.z ?? o.z;
      SP.after(delay + 1.8, () => {
        if (o.down > 0) return;
        try { this.onReport({ x: rx, z: rz, kind: r.kind || 'disturbance', by: o.npcIdentity?.id ?? null, ...(t0 !== undefined ? { t: t0 } : {}) }); }
        catch (err) { console.warn('streetlines report', err); }
      });
    }
    return text;
  },
  /** someone on the ground asks for help */
  askForHelp(o, opts = {}) { return this.react(o, 'asks_for_help', { whileDown: true, ...opts }); },
  /** a bystander going to the one who fell */
  helpUp(helper, victim, opts = {}) { void victim; return this.react(helper, 'helping_someone_up', opts); },
  /** a bystander who saw a person bowled over (src/ragdoll.js panic): a scooter, a bike or a runner; a car hit stays with
   *  the legacy hit_witness bank (null: the caller says that) */
  witness(p, opts = {}) {
    const k = vehicleKind(opts.vehicle);
    if (!k || k === 'car') return null;
    return this.react(p, 'crash_witness', { ...opts, vehicle: k });
  },
  /** shouldered on the footpath while you walk (main.js): not every time, and not by the same person again for a while */
  bump(p, opts = {}) {
    if (!p) return null;
    const now = this.now(), id = p.npcIdentity?.id ?? p.h ?? p;
    const touch = this._touch || (this._touch = new Map());   // one go per contact (the overlap lasts a few frames)
    const t0 = touch.get(id);
    touch.set(id, now);
    if (touch.size > 300) touch.delete(touch.keys().next().value);
    if (t0 !== undefined && now - t0 < 2) return null;
    const k = 'bump:' + (p.npcIdentity?.id ?? '');
    if (now - (this._t.get('bump') ?? -99) < (opts.gap ?? 3.5) || now - (this._t.get(k) ?? -99) < 25 || this.rnd() > (opts.chance ?? 0.6)) return null;
    const text = this.react(p, 'bumped_on_footpath', { prio: PRIO.chatter, ...opts });
    if (text) {
      this._t.set('bump', now); this._t.set(k, now);
      if (this._t.size > 300) for (const key of [...this._t.keys()].filter(x => x.startsWith('bump:')).slice(0, 100)) this._t.delete(key);
    }
    return text;
  },

  /** a whole knock-down: the victim's cry at once; if nobody else will speak for them (no agent service, or not the
   *  player's doing) their follow-up a beat later (hurt / asking for help / yelling after the rider); a bystander going
   *  to help; another ringing Triple Zero. opts: vehicle, speed (m/s), byPlayer, rider (not a witness), down (they went
   *  over), severity 0..1 (else from the speed), aiHandled (the agent service will give the victim a line: default
   *  byPlayer while it's online), report (false: the call isn't a real report), witnesses ([{o, kind}] else people()).
   *  -> { impact, followUp, helper, caller } (texts or null) */
  crash(victim, opts = {}) {
    if (!this.ready || !victim) return { impact: null };
    const veh = vehicleKind(opts.vehicle) || 'foot', v = Math.abs(opts.speed || 0);
    const severity = opts.severity ?? clamp(veh === 'car' ? v / 12 : veh === 'foot' ? v / 9 : v / 7, 0, 1);
    const down = opts.down ?? severity > 0.3;
    const out = { impact: null, followUp: null, helper: null, caller: null };
    // the cry
    if (veh === 'car' && v >= 8) {                          // a real hit: a cry of pain, nothing to say yet
      out.impact = Reactions.say?.('hit_pain', { person: victim, voice: this.voiceFor(victim, this.personaOf(victim, opts.kind)), follow: () => ({ x: victim.x, z: victim.z }),
        speaker: victim.h, key: this.keyOf(victim, this.personaOf(victim, opts.kind)), female: this.femaleOf(victim) }) || null;
    } else {
      const sit = veh === 'scooter' ? 'hit_by_scooter' : veh === 'bike' ? 'hit_by_bike' : veh === 'car' ? 'hit_by_car_minor' : down ? 'knocked_over' : 'bumped_on_footpath';
      out.impact = this.react(victim, sit, { kind: opts.kind, vehicle: veh, whileDown: true });
    }
    const aiHandled = opts.aiHandled ?? (!!opts.byPlayer && !!this.link?.online);
    // the victim's follow-up (the agent service writes theirs when it's the player's doing)
    const followSit = () => (severity >= 0.75 ? (this.rnd() < 0.6 ? 'asks_for_help' : 'fell_hurt') : severity >= 0.4 ? (this.rnd() < 0.5 ? 'fell_hurt' : 'angry_at_rider') : 'angry_at_rider');
    if (!aiHandled) {
      out.followUp = this.react(victim, followSit(), { kind: opts.kind, vehicle: veh, whileDown: true, delay: 2.4 + this.rnd() * 0.8 });
    } else if (opts.aiHandled === undefined && this.link?.eventSince) {
      // left to the service: but if its /event comes back empty (failed, refused, busy), the stock follow-up after all
      const t0 = this.now() - 0.5, sit = followSit(), SP = this.SP;
      SP.after(2.4 + this.rnd() * 0.8, () => this.link.eventSince(t0).then(ok => {
        if (ok !== true) SP.after(0, () => this.react(victim, sit, { kind: opts.kind, vehicle: veh, whileDown: true }));
      }, () => {}));
    }
    // the bystanders: one goes to help, another rings it in
    const near = (opts.witnesses || this.people?.(victim) || [])          // (main.js: who saw it, round the victim)
      .map(w => (w.o ? w : { o: w, kind: w.kind }))
      .filter(w => w.o && w.o !== victim && w.o !== opts.rider && !(w.o.down > 0) && w.o.state !== 'gone' && Number.isFinite(w.o.x))
      .map(w => ({ ...w, d: Math.hypot(w.o.x - victim.x, w.o.z - victim.z) }))
      .filter(w => w.d < 22)
      .sort((a, b) => a.d - b.d);
    let helper = null;
    if (down && severity >= 0.35 && near.length && near[0].d < 12 && this.rnd() < 0.7) {
      helper = near[0];
      out.helper = this.helpUp(helper.o, victim, { kind: helper.kind, delay: 2.6 + this.rnd() * 0.8, vehicle: veh });
    }
    const callP = (veh === 'car' ? 0.55 : !opts.byPlayer ? 0.2 : veh === 'foot' ? 0.15 : 0.35) * (0.5 + severity);
    const caller = near.find(w => w !== helper && w.kind !== 'esh');
    if (caller && down && this.rnd() < callP) {
      out.caller = this.callCops(caller.o, { kind: caller.kind, delay: 4.2 + this.rnd(), vehicle: veh,
        report: opts.report === false || !opts.byPlayer ? null : { kind: 'ped', x: victim.x, z: victim.z } });
    }
    return out;
  },

  // ---------------------------------------------------------------- hooks for what's coming (documented in the header)
  /** five stars: a lad chasing you yells something (one pack line every ~1.6 s at most; force: say it anyway) */
  eshayChase(lad, opts = {}) {
    const now = this.now();
    if (!opts.force && now - (this._t.get('eshayChase') ?? -99) < (opts.gap ?? 1.6)) return null;
    const text = this.react(lad, 'eshay_chase_5star', { persona: 'eshay', name: 'Eshay', key: lad?.key, voice: lad?.voice,
      valid: () => lad.state !== 'gone' && lad.state !== 'down', ...opts });
    if (text) this._t.set('eshayChase', now);
    return text;
  },
  /** a pack mucking about among themselves (recorded in all three voices) */
  eshayBanter(lad, opts = {}) {
    return this.react(lad, 'eshay_ambient', { persona: 'eshay', name: 'Eshay', key: lad?.key, voice: lad?.voice, prio: PRIO.chatter, shout: false, recordedOnly: true, ...opts });
  },
  /** a kid in a group mucking about on their bikes (persona 'kid': give kids o.persona = 'kid' or look.kid) */
  kids(kid, opts = {}) { return this.react(kid, 'kids_mucking_around', { persona: 'kid', prio: PRIO.chatter, ...opts }); },
  /** a grown-up telling a group of kids off (their own persona) */
  atKids(adult, opts = {}) { return this.react(adult, 'kids_mucking_around', { prio: PRIO.chatter, ...opts }); },
  /** a busker between songs ('patter') or thanking you for a coin ('thanks') */
  busker(b, what = 'patter', opts = {}) {
    return this.react(b, what === 'thanks' ? 'thanks_for_coin' : 'busker_patter', { persona: 'busker', name: 'Busker', prio: what === 'thanks' ? PRIO.urgent : PRIO.chatter, ...opts });
  },

  // ---------------------------------------------------------------- checks (tools/test_streetlines.mjs)
  /** situation x persona -> how many lines they can say (own + fallbacks), 0 = silence by design (only) */
  coverage() {
    const out = {};
    for (const [s, S] of Object.entries(this.data?.situations || {})) {
      out[s] = {};
      for (const p of Object.keys(this.data.personas)) {
        const ch = this.chain(s, p, p === 'sheila' || p === 'older_woman');
        out[s][p] = { own: (S.lines[p] || []).length, total: ch.reduce((n, q) => n + S.lines[q].length, 0), only: !!(S.only && !S.only.includes(p)) };
      }
    }
    return out;
  },
};
