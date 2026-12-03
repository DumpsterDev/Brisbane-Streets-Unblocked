// Saving the people who matter (persistent identities: talked to, helped, wronged, and the hand-written characters)
// as plain data, never Three.js objects, and putting them back on a reload.
//   snapshot({ peds, activities, social, nameOf, worldId, gameMinutes, extra }) -> save object (version 1)
//   restore(save, { peds, activities, social, destinations, worldId }) -> { restored: [p], skipped: [{ npcId, why }] }
//     identities are restored first, before any conversation or request is made for them; an activity is restarted
//     only when its destination still exists and can be reached, otherwise it is dropped (never a dangling action)
//   saveToStorage(save) / loadFromStorage()   localStorage (per browser; a failure just means nothing is saved)
// One entry: { npcId, revision, prefix, known?, name, appearance (the look), homeDestinationId, activity: { type,
//   destinationId } | null, relationships: [{ a, b, kind, shared, chats }], position: { x, y, z } }
import { restoreIdentity } from './identity.js';

export const SAVE_VERSION = 1;
export const SAVE_KEY = 'brisvegas.npcs.v1';
const PLAIN = v => v === null || ['number', 'string', 'boolean'].includes(typeof v);

/** a copy of a look with only plain values (clothes colours, flags, numbers) */
export function plainLook(look) {
  const out = {};
  if (!look || typeof look !== 'object') return out;
  for (const [k, v] of Object.entries(look)) {
    if (PLAIN(v)) out[k] = v;
    else if (Array.isArray(v) && v.every(PLAIN)) out[k] = v.slice();
  }
  return out;
}

export function snapshot({ peds, activities = null, social = null, nameOf = () => '', worldId = 'brisbane', gameMinutes = 0, extra = [] } = {}) {
  const npcs = [], ids = new Set();
  const entry = (p, kind = 'ped') => {
    const id = p.npcIdentity;
    if (!id?.persistent) return;
    const cur = activities?.current(p)?.request || null;
    const act = cur && (cur.type === 'go_to' || cur.type === 'visit_bench' || cur.type === 'wait')
      ? { type: cur.type, destinationId: cur.targetId ?? null, ...(cur.duration_s != null ? { duration_s: cur.duration_s } : {}) } : null;
    npcs.push({ npcId: id.id, revision: id.revision | 0, prefix: id.prefix || '', ...(id.known ? { known: id.known } : {}), kind,
      name: nameOf(p) || '', appearance: id.known ? {} : plainLook(p.h?.look || p.look), homeDestinationId: p.homeDestinationId || null, activity: act,
      position: { x: +p.x.toFixed(2), y: +(p.h?.root?.position?.y ?? 0).toFixed(2), z: +p.z.toFixed(2) } });
    ids.add(id.id);
  };
  for (const p of peds?.list || []) entry(p, 'ped');
  for (const [p, kind] of extra) entry(p, kind);
  const rels = social ? social.toJSON(ids) : [];
  for (const n of npcs) n.relationships = rels.filter(r => r.a === n.npcId || r.b === n.npcId);
  return { version: SAVE_VERSION, worldId, savedAt: Date.now(), gameMinutes, npcs, relationships: rels };
}

export function restore(save, { peds, activities = null, social = null, destinations = null, worldId = 'brisbane', known = {} } = {}) {
  const out = { restored: [], skipped: [] };
  if (!save || save.version !== SAVE_VERSION) { out.skipped.push({ npcId: null, why: 'version' }); return out; }
  if (save.worldId !== worldId) { out.skipped.push({ npcId: null, why: 'world' }); return out; }
  const have = new Set((peds?.list || []).map(p => p.npcIdentity?.id));
  for (const n of save.npcs || []) {
    if (!n || typeof n.npcId !== 'string' || !n.position || !Number.isFinite(n.position.x) || !Number.isFinite(n.position.z)) {
      out.skipped.push({ npcId: n?.npcId ?? null, why: 'malformed' }); continue;
    }
    if (have.has(n.npcId)) { out.skipped.push({ npcId: n.npcId, why: 'duplicate' }); continue; }
    let p = null;
    if (n.known && known[n.known]) {                      // a hand-written character: their own body, put back in place
      p = known[n.known];
      restoreIdentity(p, { id: n.npcId, revision: n.revision, prefix: n.prefix, known: n.known });
      p.x = n.position.x; p.z = n.position.z;
    } else {
      const k = peds._nearestNode(n.position.x, n.position.z, 3);
      if (k < 0) { out.skipped.push({ npcId: n.npcId, why: 'off_the_map' }); continue; }
      p = peds.spawn(k, { look: Object.keys(n.appearance || {}).length ? { ...n.appearance } : undefined });
      restoreIdentity(p, { id: n.npcId, revision: n.revision, prefix: n.prefix });   // before anything else sees them
      peds._snapToGraph(p);
    }
    if (n.name) p.savedName = n.name;
    p.homeDestinationId = n.homeDestinationId || null;
    activities?.promote?.(p);
    have.add(n.npcId);
    // the activity they were in, if it still makes sense here and now
    const a = n.activity;
    if (a && activities && destinations && p.npcIdentity && !n.known) {
      const ok = a.type === 'visit_bench' ? destinations.seats.has(a.destinationId) && !destinations.ownerOf(a.destinationId)
        : a.type === 'go_to' ? !!destinations.get(a.destinationId) : a.type === 'wait';
      const req = a.type === 'wait' ? { type: 'wait', duration_s: Math.min(60, a.duration_s ?? 10) } : { type: a.type, targetId: a.destinationId, ...(a.duration_s != null ? { duration_s: a.duration_s } : {}) };
      const res = ok ? activities.command(p, req, { explicit: false, origin: 'restore' }) : { accepted: false, reason: 'invalid_activity' };
      if (!res.accepted) p.restoreNote = res.reason;
    }
    out.restored.push(p);
  }
  if (social && Array.isArray(save.relationships)) social.fromJSON(save.relationships);
  return out;
}

export function saveToStorage(save, storage = globalThis.localStorage) {
  try { storage?.setItem(SAVE_KEY, JSON.stringify(save)); return true; } catch { return false; }
}
export function loadFromStorage(storage = globalThis.localStorage) {
  try { const s = storage?.getItem(SAVE_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
}
