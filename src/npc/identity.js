// Who a person in the city is, independent of what they look like and where they sit in a list.
//   ensureIdentity(person)   a background crowd identity (not persistent) the first time it is asked for
//   promoteIdentity(person)  they matter now (the player talked to them, they helped or were wronged): the same id is
//                            kept from here on, through a change of clothes, and they are saved with the world
//   recycleIdentity(person)  a background person was moved out of sight and re-dressed: someone new (a new id), so
//                            anything still on its way for the old one (a model reply, a memory) never reaches them.
//                            A persistent person is never recycled (returns false).
//   knownIdentity(person, key)  a hand-written character (Mick): their id is fixed, so their memories in the agent
//                            service (ai/, keyed by npc_id) stay theirs. Old crowd ids (ped_3_ab12...) are not migrated.
// Ids carry the kind as a prefix (ped_…, loc_…): the agent service makes a crowd person only for ids of that shape
// (ai/agents/identity.py CROWD_ID); nothing else parses them.

/** fixed ids of hand-written characters (their records in the agent service are keyed by these) */
export const KNOWN = Object.freeze({ mick: 'npc_mick_001' });

let fallbackN = 0;
/** a random v4-style id (crypto.randomUUID where there is one: browsers on localhost, Node 19+) */
export function newId(prefix = '') {
  const c = globalThis.crypto;
  let u;
  if (c && typeof c.randomUUID === 'function') u = c.randomUUID();
  else {
    const r = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
    u = `${r()}${r()}-${r()}-4${r().slice(1)}-${r()}-${r()}${r()}${(++fallbackN).toString(16).padStart(4, '0')}`;
  }
  return prefix ? `${prefix}_${u}` : u;           // ped_<uuid>: the agent service's crowd id pattern (ai/agents/identity.py CROWD_ID)
}

export function ensureIdentity(person, prefix = '') {
  if (!person.npcIdentity) person.npcIdentity = { id: newId(prefix), persistent: false, revision: 0, prefix };
  return person.npcIdentity;
}

export function promoteIdentity(person, prefix = '') {
  const identity = ensureIdentity(person, prefix);
  identity.persistent = true;
  return identity;
}

export function recycleIdentity(person) {
  const previous = ensureIdentity(person);
  if (previous.persistent) return false;
  person.npcIdentity = { id: newId(previous.prefix || ''), persistent: false, revision: previous.revision + 1, prefix: previous.prefix || '' };
  return true;
}

/** a hand-written character: their fixed id, persistent */
export function knownIdentity(person, key) {
  const id = KNOWN[key];
  if (!id) throw new Error(`unknown character ${key}`);
  person.npcIdentity = { id, persistent: true, revision: 0, prefix: '', known: key };
  return person.npcIdentity;
}

/** restore a saved identity onto a person (save/load): before any conversation or request is made for them */
export function restoreIdentity(person, saved) {
  if (!saved || typeof saved.id !== 'string' || !saved.id) throw new Error('restoreIdentity: no id');
  person.npcIdentity = { id: saved.id, persistent: true, revision: saved.revision | 0, prefix: saved.prefix || '', ...(saved.known ? { known: saved.known } : {}) };
  return person.npcIdentity;
}

export const idOfPerson = person => person?.npcIdentity?.id || null;
