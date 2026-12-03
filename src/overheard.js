// Overheard: walk past someone and now and then you catch a bit of their phone call (the phone goes up to their ear)
// or hear them grumbling to themselves about their kind of day. The lines are data/reactions.json heard_* banks:
//   - phone calls by gender and age (heard_phone_m_young ... heard_phone_f_old), one side of a Brisbane phone call
//   - muttering by who they are (heard_office, heard_tradie, heard_delivery, heard_footy_fan ...)
// Every line is pre-recorded in the voices that say it (python -m ai.tools.pregen_lines --only reactions), so it plays at
// once; someone whose voice has no recording for a bank says nothing from it (small talk never renders a voice live).
// They go through src/reactions.js (sayLine: their own voice, their mouth, a subtitle) at chatter priority, quietly.
import { PRIO } from './speech.js';

export const PHONE_BANKS = ['heard_phone_m_young', 'heard_phone_m_mid', 'heard_phone_m_old', 'heard_phone_f_young', 'heard_phone_f_mid', 'heard_phone_f_old'];
export const OVERHEARD = {
  near: 6.5, minNear: 1.6,        // how close they are when you catch it (m)
  gap: [22, 45], first: [8, 16],  // seconds between two overheard lines, and before the first
  again: 300,                     // the same person doesn't go again for this long (s)
  phoneShare: 0.55,               // a phone call rather than muttering, when both are possible
};

// Online (the shared world, src/multiplayer/walkers.js): a shared walker is on the phone when the room's schedule says so
// (p.phoneOn, the same on every screen: the phone at the ear for everyone) and only then; what you catch of the call is
// pickOf(p) - a hash of (seed, walker, window) - into their voice's lines, so two players beside them hear the same words.
// Online (sync-world, 2026-10-30): WHEN they say it is the room's too - callOf(p) (src/multiplayer/walkers.js phoneLine): one
// line a phone window, at a tick hashed from the room's seed - and every screen whose player is within earshot (CALL_EAR m)
// says it then, from the same mouth. It was this screen's own cooldown and its own player's few metres: the player beside
// you heard a line you didn't, from a phone that stayed silent on your screen.
export const CALL_EAR = 14;   // m: within this of a shared walker on the phone you hear the call's line when it is due
export function createOverheard({ peds, player, Reactions, nameOf = () => '', archOf = p => p.h?.look?.archetype || '',
  voiceOf = p => Reactions?.voiceOf?.(p) || null, quiet = () => false, held = () => false, rng = Math.random, pickOf = null, callOf = null } = {}) {
  const rr = ([a, b]) => a + rng() * (b - a);
  let t = 0, cool = rr(OVERHEARD.first), active = null;
  const said = new Map(), log = [];
  const idOf = p => p.npcIdentity?.id ?? p;

  /** the bank this person can say something from, in their voice: a phone call by their voice's age band, or their own
   *  kind's muttering (null: no recording of either in this voice) */
  function bankFor(p, voice, wantPhone = true) {
    const has = k => { const b = Reactions?.banks?.[k]; return b && (Reactions.voices?.[b.who] || []).includes(voice) ? k : null; };
    const phone = PHONE_BANKS.map(has).find(Boolean) || null;
    const mutter = has('heard_' + archOf(p));
    if (phone && (wantPhone || !mutter)) return { key: phone, phone: true };
    if (mutter) return { key: mutter, phone: false };
    return null;
  }
  function eligible(p) {
    if (p?.shared && (callOf || !(p.phoneOn && pickOf))) return false;   // (a shared walker: only on the phone the schedule gives them - and with callOf, only when the room's schedule says: sharedCalls)
    if (!p?.h || p.down > 0 || p.ctrl || p.mode === 'sit' || p.mode === 'hold' || p.explicit || held(p)) return false;
    const last = said.get(idOf(p));
    if (last !== undefined && t - last < OVERHEARD.again) return false;
    const d = Math.hypot(p.x - player.x, p.z - player.z);
    return d >= OVERHEARD.minNear && d <= OVERHEARD.near;
  }
  function end() {
    if (active?.phone && !active.p.shared) active.p.h?.phone?.(false);
    active = null;
  }
  function tryOne(force = false) {
    if (!Reactions?.ready) return false;
    const cands = peds.list.filter(eligible).sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z));
    for (const p of cands) {
      const voice = voiceOf(p);
      if (!voice) continue;
      const pick = p.shared ? pickOf(p) : null;
      const b = bankFor(p, voice, p.shared ? true : rng() < OVERHEARD.phoneShare);
      if (!b || (p.shared && !b.phone)) continue;
      const lines = pick != null ? Reactions.subset?.(b.key, voice) : null, fixed = lines && lines.length ? lines[pick % lines.length] : null;
      const nm = nameOf(p);
      const text = Reactions.say(b.key, { swap: fixed ? () => fixed : undefined,
        voice, follow: () => ({ x: p.x, z: p.z }), speaker: p.h, key: 'heard:' + idOf(p), prio: PRIO.chatter,
        name: b.phone ? (nm ? `${nm} (on the phone)` : 'On the phone') : (nm || 'Passer-by'),
      });
      if (!text) continue;
      said.set(idOf(p), t);
      if (b.phone && !p.shared) p.h.phone?.(true);   // (a shared walker's phone is the schedule's: already at the ear)
      active = { p, phone: b.phone, left: 1.2 + text.length / 13, text, bank: b.key, voice };
      log.push([+t.toFixed(1), b.key, voice, text]);
      if (log.length > 40) log.shift();
      cool = rr(OVERHEARD.gap);
      return true;
    }
    if (force) cool = 0;
    return false;
  }
  /** online: the shared walkers' calls due now within earshot - said here as on every other screen near them */
  function sharedCalls() {
    for (const p of peds.list) {
      if (!p.shared || !p.phoneOn || !p.h || p.down > 0 || p.ctrl) continue;
      const dx = p.x - player.x, dz = p.z - player.z; if (dx * dx + dz * dz > CALL_EAR * CALL_EAR) continue;
      const c = callOf(p); if (!c || !c.due || p.callWin === c.win) continue;
      p.callWin = c.win;
      const voice = voiceOf(p), b = voice ? bankFor(p, voice, true) : null;
      if (!b || !b.phone) continue;
      const lines = Reactions.subset?.(b.key, voice), fixed = lines && lines.length ? lines[c.pick % lines.length] : null;
      if (!fixed) continue;
      const nm = nameOf(p);
      const text = Reactions.say(b.key, { swap: () => fixed, voice, follow: () => ({ x: p.x, z: p.z }), speaker: p.h, key: 'heard:' + idOf(p), prio: PRIO.chatter, name: nm ? `${nm} (on the phone)` : 'On the phone' });
      if (!text) continue;
      p.callText = text; p.callAt = t;
      if (active) end();
      active = { p, phone: true, left: 1.2 + text.length / 13, text, bank: b.key, voice, shared: true };
      log.push([+t.toFixed(1), b.key, voice, text]); if (log.length > 40) log.shift();
    }
  }
  function update(dt) {
    t += dt;
    if (callOf && peds.sharedOn && Reactions?.ready && !quiet()) sharedCalls();   // (solo: no shared walkers - nothing looked at)
    if (active) {
      active.left -= dt;
      const p = active.p;
      if (active.left <= 0 || p.down > 0 || p.ctrl || !peds.list.includes(p)) end();   // (recycled, knocked down, taken over)
    }
    cool -= dt;
    if (cool > 0 || active) return;
    if (quiet()) { cool = 3; return; }
    if (!tryOne()) cool = 2;                              // nobody close enough with something to say: look again soon
  }
  return {
    update, end, bankFor,
    clock: () => t,   // (its own seconds: when a line was said - p.callAt)
    /** say one now if anyone is close enough (debug / demo) -> true if someone did */
    now: () => { if (active) end(); return tryOne(true); },
    get active() { return active; }, log,
  };
}
