// Who knows whom among the people of the city, and which two may strike up a conversation (src/cityai.js chatter,
// src/npc/activities.js meet goal). Two people standing near each other are strangers unless something both of them
// were part of says otherwise: a relationship is built only from shared events, which both of them possess.
//   relationship(a, b)  -> { kind: 'strangers' | 'acquaintances' | 'friends', shared: [{ id, text, t }], chats, lastChat }
//   record(a, b, event) a shared event (a chat they had, something they both saw): both know it
//   canPair(a, b, ctx)  -> { ok, reason }   both available, the same reachable area and level, they can see each other,
//                       no danger about, room to stand, activities that fit together, social cooldown over
//   selectPair(people, ctx) -> [a, b] | null   the best pair that passes
//   context(a, b, now)  the relationship packet for the agent service (relationship, shared_events, activities, topic)
// a, b: people objects (src/osm/peds.js / addLocals entries) with npcIdentity; ctx: { now, env (src/senses.js),
// peds (reachability), held(p), threatNear(x, z), explicit(p) }.
import { perceive, EYE } from '../senses.js';

export const SOCIAL = {
  npcCooldown: 60,        // s between two chats for one person
  pairCooldown: 300,      // s before the same two chat again
  maxGap: 2.4, maxGapSeated: 3.2,
  space: 1.2,             // m ring around them that must be clear to stand and talk
  level: 1.2,             // m: different heights are different levels
  acquaintedAfter: 1, friendsAfter: 3,
};
// activities that can turn into a chat, and which go together
const SOCIABLE = new Set(['walking', 'idle', 'waiting', 'waiting_for_bus', 'sitting_on_bench', 'meeting_someone']);
const AWAY = new Set(['getting_away', 'showing_the_way', 'following_someone']);

const keyOf = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const idOf = p => p?.npcIdentity?.id || null;

export function createSocial({ W } = {}) {
  const rels = new Map();
  const last = new Map();                  // npcId -> when they last chatted
  function relationship(a, b) {
    const ia = typeof a === 'string' ? a : idOf(a), ib = typeof b === 'string' ? b : idOf(b);
    return rels.get(keyOf(ia, ib)) || { kind: 'strangers', shared: [], chats: 0, lastChat: -Infinity };
  }
  function ensure(ia, ib) {
    const k = keyOf(ia, ib);
    let r = rels.get(k);
    if (!r) rels.set(k, r = { kind: 'strangers', shared: [], chats: 0, lastChat: -Infinity });
    return r;
  }
  /** a shared event both possess (id unique); a chat counts towards knowing each other */
  function record(a, b, event, now = 0) {
    const ia = typeof a === 'string' ? a : idOf(a), ib = typeof b === 'string' ? b : idOf(b);
    if (!ia || !ib || ia === ib) return null;
    const r = ensure(ia, ib);
    if (event?.text && !r.shared.some(e => e.id === event.id)) r.shared.push({ id: event.id || `ev${r.shared.length + 1}`, text: String(event.text).slice(0, 120), t: now });
    if (r.shared.length > 6) r.shared.shift();
    if (event?.chat) { r.chats++; r.lastChat = now; last.set(ia, now); last.set(ib, now); }
    r.kind = r.chats >= SOCIAL.friendsAfter ? 'friends' : r.chats >= SOCIAL.acquaintedAfter ? 'acquaintances' : 'strangers';
    return r;
  }
  const activityOf = p => p.activity || (p.mode === 'sit' ? 'sitting_on_bench' : p.mode === 'hold' ? 'idle' : p.pose === 'sit' ? 'sitting_on_bench' : 'walking');
  function compatible(a, b) {
    const x = activityOf(a), y = activityOf(b);
    if (AWAY.has(x) || AWAY.has(y)) return false;
    if (!SOCIABLE.has(x) || !SOCIABLE.has(y)) return false;
    if ((x === 'sitting_on_bench') !== (y === 'sitting_on_bench')) {          // a sitter only with someone at their seat
      return Math.hypot(a.x - b.x, a.z - b.z) < 2;
    }
    return true;
  }
  const groundY = (x, z) => (W?.groundY ? W.groundY(x, z) : 0);
  const eye = p => ({ x: p.x, z: p.z, y: (p.h?.root?.position?.y ?? groundY(p.x, p.z)) + (p.mode === 'sit' || p.pose === 'sit' ? EYE - 0.45 : EYE), heading: p.heading ?? p.h?.root?.rotation?.y ?? 0 });
  function roomToTalk(a, b) {
    if (!W?.walkable) return true;
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
    let ok = 0;
    for (let i = 0; i < 8; i++) {
      const t = i / 8 * Math.PI * 2, x = mx + Math.cos(t) * SOCIAL.space, z = mz + Math.sin(t) * SOCIAL.space;
      if (W.walkable(x, z) && !(W.isRoad && W.isRoad(x, z))) ok++;
    }
    return ok >= 6;
  }
  function canPair(a, b, ctx = {}) {
    const now = ctx.now ?? 0;
    if (!a || !b || a === b) return { ok: false, reason: 'same_person' };
    for (const p of [a, b]) {
      if (p.down > 0 || p.ctrl || (p.state && p.state !== 'ok' && p.state !== 'idle')) return { ok: false, reason: 'unavailable' };
      if (ctx.held?.(p) || ctx.explicit?.(p) || p.scared > 0) return { ok: false, reason: 'unavailable' };
    }
    const ia = idOf(a), ib = idOf(b);
    if (!ia || !ib) return { ok: false, reason: 'no_identity' };
    if (now - (last.get(ia) ?? -Infinity) < SOCIAL.npcCooldown || now - (last.get(ib) ?? -Infinity) < SOCIAL.npcCooldown) return { ok: false, reason: 'cooldown' };
    if (now - relationship(ia, ib).lastChat < SOCIAL.pairCooldown) return { ok: false, reason: 'cooldown' };
    const d = Math.hypot(a.x - b.x, a.z - b.z), seated = activityOf(a) === 'sitting_on_bench' && activityOf(b) === 'sitting_on_bench';
    if (d < 0.6 || d > (seated ? SOCIAL.maxGapSeated : SOCIAL.maxGap)) return { ok: false, reason: 'distance' };
    // the same level and reachable area: a deck over a footpath, the far side of a fence or a wall is not "here"
    const ya = groundY(a.x, a.z), yb = groundY(b.x, b.z);
    if (Math.abs(ya - yb) > SOCIAL.level) return { ok: false, reason: 'level' };
    if (ctx.peds?._legClear && !seated && !ctx.peds._legClear(a.x, a.z, b.x, b.z)) return { ok: false, reason: 'not_reachable' };
    // they see each other (src/senses.js: an open line, in their field of view or right beside them)
    if (ctx.env) {
      const ea = eye(a), eb = eye(b);
      if (!perceive(ctx.env, ea, { x: b.x, z: b.z, y: eb.y }).saw || !perceive(ctx.env, eb, { x: a.x, z: a.z, y: ea.y }).saw) return { ok: false, reason: 'not_visible' };
    }
    if (ctx.threatNear?.((a.x + b.x) / 2, (a.z + b.z) / 2)) return { ok: false, reason: 'danger' };
    if (!seated && !roomToTalk(a, b)) return { ok: false, reason: 'no_space' };
    if (!compatible(a, b)) return { ok: false, reason: 'activities' };
    return { ok: true };
  }
  /** the best pair among people [{ o } | person] that passes canPair (acquaintances first, then the closest) */
  function selectPair(people, ctx = {}) {
    const P = people.map(c => c.o || c);
    let best = null, bs = -Infinity;
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const a = P[i], b = P[j];
      if (Math.abs(a.x - b.x) > SOCIAL.maxGapSeated || Math.abs(a.z - b.z) > SOCIAL.maxGapSeated) continue;
      if (!canPair(a, b, ctx).ok) continue;
      const r = relationship(a, b), s = (r.kind === 'friends' ? 2 : r.kind === 'acquaintances' ? 1 : 0) - Math.hypot(a.x - b.x, a.z - b.z) * 0.1;
      if (s > bs) { bs = s; best = [i, j]; }
    }
    return best ? [people[best[0]], people[best[1]]] : null;
  }
  /** what the agent service is told about the two of them: never a familiarity they don't have */
  function context(a, b) {
    const r = relationship(a, b), x = activityOf(a), y = activityOf(b);
    const topic = x === 'waiting_for_bus' && y === 'waiting_for_bus' ? 'bus_delay' : x === 'sitting_on_bench' && y === 'sitting_on_bench' ? 'the_view' : null;
    return { relationship: r.kind, shared_events: r.kind === 'strangers' ? [] : r.shared.map(e => e.text), activity_a: x, activity_b: y, topic };
  }
  /** someone a person might go and meet: an acquaintance or friend within r, reachable (activities.js meet goal) */
  function meetCandidate(p, people, ctx = {}, r = 30) {
    const ip = idOf(p);
    if (!ip) return null;
    for (const q of people) {
      if (q === p || !idOf(q) || Math.abs(q.x - p.x) > r || Math.abs(q.z - p.z) > r) continue;
      const rel = relationship(ip, idOf(q));
      if (rel.kind === 'strangers') continue;
      if ((ctx.now ?? 0) - rel.lastChat < SOCIAL.pairCooldown) continue;
      if (q.down > 0 || q.ctrl || q.mode === 'sit' || q.shared || ctx.explicit?.(q) || ctx.held?.(q)) continue;   // (q.shared: a walker of the shared world online - src/osm/peds.js)
      return q;
    }
    return null;
  }
  return {
    relationship, record, canPair, selectPair, context, meetCandidate, activityOf,
    /** plain data for a save: the pairs where one of `ids` is involved */
    toJSON(ids = null) {
      const out = [];
      for (const [k, r] of rels) { const [a, b] = k.split('|'); if (!ids || ids.has(a) || ids.has(b)) out.push({ a, b, kind: r.kind, shared: r.shared, chats: r.chats }); }
      return out;
    },
    fromJSON(list = []) {
      for (const e of list) {
        if (!e || typeof e.a !== 'string' || typeof e.b !== 'string') continue;
        rels.set(keyOf(e.a, e.b), { kind: ['strangers', 'acquaintances', 'friends'].includes(e.kind) ? e.kind : 'strangers',
          shared: Array.isArray(e.shared) ? e.shared.slice(-6) : [], chats: e.chats | 0, lastChat: -Infinity });
      }
    },
    get size() { return rels.size; },
  };
}
