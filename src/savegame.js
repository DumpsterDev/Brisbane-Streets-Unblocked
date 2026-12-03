// The player's save (docs/SAVEGAME.md). PURE: no DOM, no three.js, no timers, no fetch - a storage interface and a
// clock are passed in, so tools/test_savegame.mjs runs all of it in Node. The browser wiring (title screen, pause menu,
// autosave, the writer lock) is src/saveflow.js; what the world does with a save (money, outfit, position, missions)
// is the game adapter main.js hands to it.
//
// What is saved: durable progress only - cash, outfit, unlocks, mission records, play time, a safe return position
// and (for a mission that supports it) a small checkpoint. Never the running simulation.
//
// The shape (SCHEMA_VERSION 1):
//   { schemaVersion, worldVersion, runId, revision, savedAt,
//     player:     { money, outfitId, safePosition: { x, z, heading, anchorId } | null },
//     progress:   { missions: { id: rec }, unlocks: { name: true }, earned, prefs, rewards: { id: { cash, at } }, totalPlaySeconds },
//     checkpoint: { missionId, data, savedAt } | null,
//     meta:       { createdAt, migratedAt, migratedFrom: [] } }
// Sections are registered with defineSection (defaults + validator + byte bound); a later feature (vehicles,
// inventory, achievements, settings) adds a section and registers capture / restore hooks with registerFeature. A
// change to a section's shape adds a migration step to MIGRATIONS (v -> v+1, a pure function) and bumps SCHEMA_VERSION.

export const SCHEMA_VERSION = 1;
export const WORLD_VERSION = 'brisbane-1';
/** the balance a new game (and a migrated player, who never had a saved balance) starts with: $40, as the HUD always has */
export const STARTING_CASH = 40;
export const KEYS = Object.freeze({ primary: 'brisvegas.save.v1', backup: 'brisvegas.save.v1.backup', lock: 'brisvegas.save.lock' });
/** the keys the game wrote before the unified save; read by the v0 -> v1 migration and left in place (never deleted) */
export const LEGACY_KEYS = Object.freeze({ missions: 'brisvegas.missions.v1', outfit: 'brisvegas.outfit', metro: 'brisvegas.metro.unlocked' });
/** bounds, enforced centrally (validateSave / parseImport) */
export const LIMITS = Object.freeze({ fileBytes: 256 * 1024, sectionBytes: 48 * 1024, depth: 8, keys: 512, string: 240, missions: 64, unlocks: 64, rewards: 64, checkpointBytes: 4096 });
export const EXPORT_FORMAT = 'brisbane-streets-save';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const fin = v => typeof v === 'number' && Number.isFinite(v);
const nonNeg = v => fin(v) && v >= 0;
const ID = /^[A-Za-z0-9_.:@-]{1,64}$/;
const idOk = s => typeof s === 'string' && ID.test(s);
const bytesOf = v => { try { return JSON.stringify(v).length; } catch { return Infinity; } };
export function makeRunId(rand = Math.random) { let s = ''; for (let i = 0; i < 16; i++) s += Math.floor(rand() * 16).toString(16); return s; }

// ------------------------------------------------------------------ sections
const SECTIONS = new Map();
/**
 * spec: { defaults() -> value, validate(value, ctx) -> clean value (throw Error(reason) to reject), maxBytes? }
 * ctx: { strict, known: { missionIds?, outfitIds? }, drops: [] (what a lenient validation threw away) }
 */
export function defineSection(name, spec) { SECTIONS.set(name, { maxBytes: LIMITS.sectionBytes, ...spec }); return spec; }
export const sectionNames = () => [...SECTIONS.keys()];

function validateMissionRec(r) {
  if (!isObj(r)) return null;
  const out = {};
  for (const k of ['plays', 'wins', 'fails', 'best', 'bestTime', 'lastEnd', 'lastWin', 'earned']) { const v = r[k] ?? 0; if (!nonNeg(v)) return null; out[k] = v; }
  if (out.wins > out.plays || out.fails > out.plays) return null;
  return out;
}
defineSection('player', {
  defaults: () => ({ money: STARTING_CASH, outfitId: null, safePosition: null }),
  validate(p, ctx) {
    if (!isObj(p)) throw new Error('player');
    const money = p.money ?? STARTING_CASH;
    if (!fin(money) || money < 0 || money > 1e9) throw new Error('player.money');
    let outfitId = p.outfitId == null ? null : p.outfitId;
    if (outfitId !== null && !idOk(outfitId)) throw new Error('player.outfitId');
    if (outfitId && ctx.known?.outfitIds && !ctx.known.outfitIds.includes(outfitId)) { if (ctx.strict) throw new Error('unknown outfit ' + outfitId); ctx.drops.push('outfit ' + outfitId); outfitId = null; }
    let sp = p.safePosition == null ? null : p.safePosition;
    if (sp !== null) {
      if (!isObj(sp) || !fin(sp.x) || !fin(sp.z) || Math.abs(sp.x) > 1e5 || Math.abs(sp.z) > 1e5) throw new Error('player.safePosition');
      const heading = fin(sp.heading) ? sp.heading : 0;
      if (Math.abs(heading) > 100) throw new Error('player.safePosition.heading');
      const anchorId = typeof sp.anchorId === 'string' && sp.anchorId.length <= LIMITS.string ? sp.anchorId : '';
      sp = { x: +sp.x.toFixed(2), z: +sp.z.toFixed(2), heading: +heading.toFixed(3), anchorId };
    }
    return { money: Math.round(money * 100) / 100, outfitId, safePosition: sp };
  },
});
defineSection('progress', {
  defaults: () => ({ missions: {}, unlocks: {}, earned: 0, prefs: {}, rewards: {}, totalPlaySeconds: 0 }),
  validate(g, ctx) {
    if (!isObj(g)) throw new Error('progress');
    const missions = {}, unlocks = {}, prefs = {}, rewards = {};
    const src = isObj(g.missions) ? g.missions : {};
    if (Object.keys(src).length > LIMITS.missions) throw new Error('progress.missions size');
    for (const [id, r] of Object.entries(src)) {
      if (!idOk(id)) throw new Error('progress.missions id');
      if (ctx.known?.missionIds && !ctx.known.missionIds.includes(id)) { if (ctx.strict) throw new Error('unknown mission ' + id); ctx.drops.push('mission ' + id); continue; }
      const rec = validateMissionRec(r); if (!rec) throw new Error('progress.missions.' + id);
      missions[id] = rec;
    }
    const us = isObj(g.unlocks) ? g.unlocks : {};
    if (Object.keys(us).length > LIMITS.unlocks) throw new Error('progress.unlocks size');
    for (const [k, v] of Object.entries(us)) { if (!idOk(k)) throw new Error('progress.unlocks id'); if (v) unlocks[k] = true; }
    const ps = isObj(g.prefs) ? g.prefs : {};
    for (const [k, v] of Object.entries(ps)) { if (!idOk(k)) throw new Error('progress.prefs id'); if (typeof v === 'boolean' || (typeof v === 'number' && fin(v)) || (typeof v === 'string' && v.length <= LIMITS.string)) prefs[k] = v; }
    const rs = isObj(g.rewards) ? g.rewards : {};
    const ids = Object.keys(rs);
    if (ids.length > LIMITS.rewards * 2) throw new Error('progress.rewards size');
    for (const id of ids.slice(-LIMITS.rewards)) { const e = rs[id]; if (!idOk(id) || !isObj(e) || !nonNeg(e.cash ?? 0) || !nonNeg(e.at ?? 0)) throw new Error('progress.rewards.' + id); rewards[id] = { cash: e.cash ?? 0, at: e.at ?? 0 }; }
    const earned = g.earned ?? 0, totalPlaySeconds = g.totalPlaySeconds ?? 0;
    if (!nonNeg(earned) || !nonNeg(totalPlaySeconds) || totalPlaySeconds > 1e9) throw new Error('progress totals');
    return { missions, unlocks, earned: Math.round(earned), prefs, rewards, totalPlaySeconds: Math.round(totalPlaySeconds) };
  },
});
defineSection('checkpoint', {
  maxBytes: LIMITS.checkpointBytes,
  defaults: () => null,
  validate(c, ctx) {
    if (c == null) return null;
    if (!isObj(c) || !idOk(c.missionId) || !isObj(c.data) || !nonNeg(c.savedAt ?? 0)) throw new Error('checkpoint');
    if (ctx.known?.missionIds && !ctx.known.missionIds.includes(c.missionId)) { if (ctx.strict) throw new Error('unknown mission ' + c.missionId); ctx.drops.push('checkpoint ' + c.missionId); return null; }
    if (depthOf(c.data) > 3 || bytesOf(c.data) > LIMITS.checkpointBytes) throw new Error('checkpoint size');
    return { missionId: c.missionId, data: JSON.parse(JSON.stringify(c.data)), savedAt: c.savedAt ?? 0 };
  },
});
defineSection('meta', {
  defaults: () => ({ createdAt: 0, migratedAt: 0, migratedFrom: [] }),
  validate(m) {
    if (!isObj(m)) return { createdAt: 0, migratedAt: 0, migratedFrom: [] };
    const from = Array.isArray(m.migratedFrom) ? m.migratedFrom.filter(s => typeof s === 'string' && s.length <= 64).slice(0, 16) : [];
    return { createdAt: nonNeg(m.createdAt) ? m.createdAt : 0, migratedAt: nonNeg(m.migratedAt) ? m.migratedAt : 0, migratedFrom: from };
  },
});

export function depthOf(v, d = 0) {
  if (!v || typeof v !== 'object') return d;
  if (d > LIMITS.depth) return d;
  let m = d + 1;
  for (const k in v) { const x = depthOf(v[k], d + 1); if (x > m) m = x; if (m > LIMITS.depth) return m; }
  return m;
}
function countKeys(v, n = { k: 0 }) {
  if (!v || typeof v !== 'object') return n.k;
  for (const k in v) { n.k++; if (n.k > LIMITS.keys) return n.k; countKeys(v[k], n); }
  return n.k;
}

// ------------------------------------------------------------------ a fresh save, validation, migration
export function newSave({ now = Date.now(), runId = makeRunId() } = {}) {
  const s = { schemaVersion: SCHEMA_VERSION, worldVersion: WORLD_VERSION, runId, revision: 0, savedAt: 0 };
  for (const [name, spec] of SECTIONS) s[name] = spec.defaults();
  s.meta.createdAt = now;
  return s;
}

/**
 * The migration chain: each step is a pure function raw -> raw, from version `from` to `from + 1`. Version 0 is the
 * pre-unified game (its separate keys, assembled by legacyCandidate). A new shape: push { from: N, up(raw) } and bump
 * SCHEMA_VERSION; tools/test_savegame.mjs runs every step on a fixture.
 */
export const MIGRATIONS = [
  { from: 0, up(raw) {   // v0: { legacy: { missions?, outfit?, metro? } } -> v1
    const L = raw.legacy || {};
    const s = newSave({ now: raw.now || 0, runId: raw.runId });
    const from = [];
    const P = isObj(L.missions) && L.missions.v === 1 ? L.missions : null;
    if (P) { s.progress.missions = isObj(P.missions) ? P.missions : {}; s.progress.unlocks = isObj(P.unlocks) ? { ...P.unlocks } : {}; s.progress.earned = P.earned || 0; s.progress.prefs = isObj(P.prefs) ? P.prefs : {}; from.push(LEGACY_KEYS.missions); }
    if (typeof L.outfit === 'string' && L.outfit) { s.player.outfitId = L.outfit; from.push(LEGACY_KEYS.outfit); }
    if (L.metro === '1' || L.metro === true) { s.progress.unlocks.metro = true; from.push(LEGACY_KEYS.metro); }
    // (historical mission earnings stay in progress.earned; the balance is the documented start, never a sum of them)
    s.player.money = STARTING_CASH;
    s.meta.migratedFrom = from; s.meta.migratedAt = raw.now || 0;
    return s;
  } },
];

/** -> { ok: true, save, from, to } | { ok: false, reason: 'newer-version' | 'invalid' } (the candidate is not changed) */
export function migrateSave(candidate) {
  if (!isObj(candidate)) return { ok: false, reason: 'invalid' };
  // Only explicit, recognised legacy records may enter the migration chain.
  // Missing versions used to turn arbitrary JSON (even {}) into a fresh save.
  let v = candidate.schemaVersion, raw = candidate;
  if (!Number.isInteger(v) || v < 0 || (v === 0 && !isObj(candidate.legacy))) return { ok: false, reason: 'invalid', detail: 'unrecognised save format' };
  if (v === 0) {
    const l = candidate.legacy;
    if (!(l.metro === '1' || idOk(l.outfit) || (isObj(l.missions) && l.missions.v === 1 && isObj(l.missions.missions)))) {
      return { ok: false, reason: 'invalid', detail: 'unrecognised legacy save' };
    }
  }
  if (v > SCHEMA_VERSION) return { ok: false, reason: 'newer-version', version: v };
  const from = v;
  while (v < SCHEMA_VERSION) {
    const step = MIGRATIONS.find(m => m.from === v);
    if (!step) return { ok: false, reason: 'invalid', detail: 'no migration from v' + v };
    raw = step.up(raw); v++;
    raw.schemaVersion = v;
  }
  return { ok: true, save: raw, from, to: v };
}

/**
 * validateSave(candidate, { strict, known }) -> { ok: true, save (a clean copy), drops } | { ok: false, reason, detail }
 * Lenient (a load): unknown identifiers are dropped and listed in `drops`. Strict (an import): they reject it.
 */
export function validateSave(candidate, { strict = false, known = null } = {}) {
  if (!isObj(candidate)) return { ok: false, reason: 'invalid', detail: 'not an object' };
  if (candidate.schemaVersion !== SCHEMA_VERSION) return { ok: false, reason: candidate.schemaVersion > SCHEMA_VERSION ? 'newer-version' : 'invalid', detail: 'schemaVersion ' + candidate.schemaVersion };
  if (candidate.worldVersion !== WORLD_VERSION) return { ok: false, reason: 'invalid', detail: 'worldVersion ' + candidate.worldVersion };
  if (depthOf(candidate) > LIMITS.depth) return { ok: false, reason: 'invalid', detail: 'too deep' };
  if (countKeys(candidate) > LIMITS.keys) return { ok: false, reason: 'invalid', detail: 'too many keys' };
  if (!idOk(candidate.runId)) return { ok: false, reason: 'invalid', detail: 'runId' };
  if (!nonNeg(candidate.revision) || !nonNeg(candidate.savedAt)) return { ok: false, reason: 'invalid', detail: 'revision / savedAt' };
  if (!isObj(candidate.player) || !isObj(candidate.progress)) return { ok: false, reason: 'invalid', detail: 'missing player / progress' };
  const ctx = { strict, known, drops: [] };
  const save = { schemaVersion: SCHEMA_VERSION, worldVersion: WORLD_VERSION, runId: candidate.runId, revision: Math.floor(candidate.revision), savedAt: Math.floor(candidate.savedAt) };
  for (const [name, spec] of SECTIONS) {
    const raw = candidate[name];
    if (raw !== undefined && raw !== null && bytesOf(raw) > spec.maxBytes) return { ok: false, reason: 'invalid', detail: name + ' too large' };
    try { save[name] = raw === undefined ? spec.defaults() : spec.validate(raw, ctx); }
    catch (e) { return { ok: false, reason: 'invalid', detail: e.message || name }; }
  }
  return { ok: true, save, drops: ctx.drops };
}

/** parse text from storage or a file: size, JSON, migration, validation. -> validateSave's result (+ migrated: from) */
export function parseSave(text, { strict = false, known = null, maxBytes = LIMITS.fileBytes } = {}) {
  if (typeof text !== 'string' || !text) return { ok: false, reason: 'missing' };
  if (text.length > maxBytes) return { ok: false, reason: 'too-large', detail: text.length + ' bytes' };
  let raw;
  try { raw = JSON.parse(text); } catch { return { ok: false, reason: 'corrupt', detail: 'not JSON' }; }
  if (!isObj(raw)) return { ok: false, reason: 'corrupt', detail: 'not an object' };
  if (raw.format === EXPORT_FORMAT && isObj(raw.save)) raw = raw.save;   // (an export wrapper: the same schema inside)
  const m = migrateSave(raw);
  if (!m.ok) return m.reason === 'newer-version' ? { ok: false, reason: 'newer-version', version: m.version, raw } : { ok: false, reason: 'corrupt', detail: m.detail };
  const v = validateSave(m.save, { strict, known });
  if (!v.ok) return { ok: false, reason: v.reason === 'newer-version' ? 'newer-version' : 'corrupt', detail: v.detail };
  return { ...v, migratedFrom: m.from };
}

/** the pre-unified game's keys, read independently and assembled as a v0 candidate (each one validated by the migration) */
export function legacyCandidate(storage, now = Date.now()) {
  const get = k => { try { return storage?.getItem(k) ?? null; } catch { return null; } };
  const legacy = {}; let any = false;
  const mRaw = get(LEGACY_KEYS.missions);
  if (mRaw) { try { const d = JSON.parse(mRaw); if (isObj(d) && d.v === 1 && isObj(d.missions)) { legacy.missions = d; any = true; } } catch { /* corrupt legacy: ignored, kept */ } }
  const o = get(LEGACY_KEYS.outfit); if (o && idOk(o)) { legacy.outfit = o; any = true; }
  const mt = get(LEGACY_KEYS.metro); if (mt === '1') { legacy.metro = '1'; any = true; }
  return any ? { schemaVersion: 0, legacy, now } : null;
}

// ------------------------------------------------------------------ features: capture / restore / rewards
const FEATURES = new Map();
/**
 * registerFeature({ id, capture(save, game), restore(save, game), rewards: { kind: (save, ev, game) => void } })
 *   capture: write this feature's durable state into the save (plain data only) - called by captureProgress
 *   restore: put it back - called by restoreProgress, in registration order
 *   rewards: handlers for applyRewardEvent, by ev.kind (idempotent by ev.id: the event is recorded once)
 */
export function registerFeature(f) { if (!f || !idOk(f.id)) throw new Error('registerFeature: id'); FEATURES.set(f.id, f); return () => FEATURES.delete(f.id); }
export const featureIds = () => [...FEATURES.keys()];
export function captureProgress(save, game) {
  for (const f of FEATURES.values()) if (f.capture) f.capture(save, game);
  return save;
}
export function restoreProgress(save, game) {
  const notes = [];
  for (const f of FEATURES.values()) if (f.restore) { const n = f.restore(save, game); if (n) notes.push(n); }
  return notes;
}
/**
 * A durable reward (a mission's pay, an unlock) with a stable id: applied once, however many times the event arrives
 * (a replayed import, a double 'end'). ev: { id, kind?, cash?, unlock?, at? } -> true if applied now, false if seen.
 */
export function applyRewardEvent(save, ev, game = null) {
  if (!ev || !idOk(ev.id)) throw new Error('reward id');
  const R = save.progress.rewards;
  if (R[ev.id]) return false;
  const ids = Object.keys(R);
  if (ids.length >= LIMITS.rewards) for (const k of ids.slice(0, ids.length - LIMITS.rewards + 1)) delete R[k];   // (the oldest go; the bound holds)
  R[ev.id] = { cash: nonNeg(ev.cash) ? ev.cash : 0, at: nonNeg(ev.at) ? ev.at : 0 };
  if (nonNeg(ev.cash) && ev.cash > 0) save.player.money = Math.round((save.player.money + ev.cash) * 100) / 100;
  if (ev.unlock && idOk(ev.unlock)) save.progress.unlocks[ev.unlock] = true;
  const h = ev.kind && [...FEATURES.values()].find(f => f.rewards?.[ev.kind]);
  if (h) h.rewards[ev.kind](save, ev, game);
  return true;
}

// ------------------------------------------------------------------ the store: one validated record with a backup
/**
 * createSaveStore({ storage, now, known }) - storage: localStorage-like (getItem / setItem / removeItem) or null.
 * A later backend (IndexedDB, an account) implements the same three calls; nothing above this changes.
 *   available()               the storage works (a probe write)
 *   load()                    -> { ok: true, save, source: 'primary' | 'backup' | 'legacy' | 'new', drops }
 *                              | { ok: false, reason: 'missing' | 'corrupt' | 'newer-version' | 'storage-unavailable', recovery?: save, raw? }
 *   write(save, { force })    -> { ok: true, bytes } | { ok: false, reason: 'storage-unavailable' | 'stale' | 'other-run' | 'invalid' }
 *                              the previous valid primary becomes the backup first; a newer revision or another playthrough
 *                              already in storage is never overwritten unless forced (the title screen asks)
 *   peek()                    the stored primary's { runId, revision, savedAt } without validating the rest (cheap)
 *   recover()                 backup -> primary (the title screen's "Recover" when the primary is corrupt)
 *   exportText(save)          the JSON a player downloads (the same schema, wrapped with its format name)
 *   parseImport(text)         strict parse of a file -> parseSave's result + summary
 *   startNewGame({ now })     a fresh save written as the primary (the old one is the backup); returns it
 */
export function createSaveStore({ storage = null, now = () => Date.now(), known = null } = {}) {
  const get = k => { try { return storage ? storage.getItem(k) : null; } catch { return null; } };
  const set = (k, v) => { try { if (!storage) return false; storage.setItem(k, v); return true; } catch { return false; } };
  const available = () => { try { if (!storage) return false; const k = KEYS.primary + '.probe'; storage.setItem(k, '1'); storage.removeItem(k); return true; } catch { return false; } };
  const read = key => { const t = get(key); return t ? parseSave(t, { known }) : { ok: false, reason: 'missing' }; };
  function load() {
    if (!available()) return { ok: false, reason: 'storage-unavailable' };
    const p = read(KEYS.primary);
    if (p.ok) return { ok: true, save: p.save, source: 'primary', drops: p.drops, migratedFrom: p.migratedFrom };
    if (p.reason === 'newer-version') return { ok: false, reason: 'newer-version', version: p.version, raw: p.raw };
    const b = read(KEYS.backup);
    if (p.reason !== 'missing') return { ok: false, reason: 'corrupt', detail: p.detail, recovery: b.ok ? b.save : null };
    if (b.ok) return { ok: false, reason: 'corrupt', detail: 'primary missing, backup present', recovery: b.save };
    const legacy = legacyCandidate(storage, now());
    if (legacy) {
      const m = migrateSave(legacy);
      if (m.ok) { const v = validateSave(m.save, { known }); if (v.ok) return { ok: true, save: v.save, source: 'legacy', drops: v.drops, migratedFrom: 0 }; }
    }
    return { ok: false, reason: 'missing' };
  }
  function peek() {
    const t = get(KEYS.primary); if (!t) return null;
    try { const r = JSON.parse(t); return isObj(r) ? { runId: r.runId, revision: r.revision, savedAt: r.savedAt, schemaVersion: r.schemaVersion } : null; } catch { return null; }
  }
  function write(save, { force = false, expected = undefined } = {}) {
    const v = validateSave(save, { known });
    if (!v.ok) return { ok: false, reason: 'invalid', detail: v.detail };
    if (!available()) return { ok: false, reason: 'storage-unavailable' };
    const cur = peek();
    // Compare the version that was read, before the caller increments its working
    // revision. This also protects confirmed replacements from a concurrent tab.
    if (expected !== undefined && (expected === null ? cur !== null : !cur || cur.runId !== expected.runId || cur.revision !== expected.revision || cur.schemaVersion !== expected.schemaVersion)) {
      return { ok: false, reason: 'stale', detail: 'stored save changed since it was loaded' };
    }
    if (cur && !force) {
      if (cur.schemaVersion > SCHEMA_VERSION) return { ok: false, reason: 'stale', detail: 'newer version in storage' };
      if (cur.runId === save.runId && fin(cur.revision) && cur.revision >= save.revision) return { ok: false, reason: 'stale', detail: `stored revision ${cur.revision} >= ${save.revision}` };
      if (cur.runId && cur.runId !== save.runId) return { ok: false, reason: 'other-run' };
    }
    const text = JSON.stringify(v.save);
    if (text.length > LIMITS.fileBytes) return { ok: false, reason: 'invalid', detail: 'too large' };
    const old = get(KEYS.primary);
    if (old && old !== text && parseSave(old, { known }).ok) { if (!set(KEYS.backup, old)) return { ok: false, reason: 'storage-unavailable' }; }   // (the last good one is kept until the new one is in)
    if (!set(KEYS.primary, text)) return { ok: false, reason: 'storage-unavailable' };
    return { ok: true, bytes: text.length };
  }
  function recover() {
    const b = read(KEYS.backup);
    if (!b.ok) return { ok: false, reason: b.reason === 'missing' ? 'missing' : 'corrupt' };
    const text = JSON.stringify(b.save);
    const bad = get(KEYS.primary);
    if (bad) set(KEYS.primary + '.damaged', bad.slice(0, LIMITS.fileBytes));   // (kept for a look, never read back)
    if (!set(KEYS.primary, text)) return { ok: false, reason: 'storage-unavailable' };
    return { ok: true, save: b.save };
  }
  function exportText(save) { return JSON.stringify({ format: EXPORT_FORMAT, exportedAt: now(), save }, null, 1); }
  function parseImport(text) {
    const r = parseSave(text, { strict: true, known });
    if (!r.ok) return r;
    return { ...r, summary: describeSave(r.save, now()) };
  }
  function startNewGame({ now: t = now(), expected = undefined } = {}) {
    const s = newSave({ now: t });
    s.savedAt = t; s.revision = 1;
    const w = write(s, { force: true, expected });
    return w.ok ? { ok: true, save: s } : w;
  }
  return { available, load, peek, write, recover, exportText, parseImport, startNewGame, get storage() { return storage; } };
}

// ------------------------------------------------------------------ the writer lock (one tab writes a playthrough)
/**
 * createWriterLease({ storage, tabId, now, ttlMs }) - a lease in storage: { tab, at }. Web Locks, where the browser
 * has them, sit on top in src/saveflow.js; this one works everywhere and is what the other tab sees.
 *   state() -> 'free' | 'mine' | 'other'    acquire({ steal }) -> true if held    heartbeat()    release()
 */
export function createWriterLease({ storage = null, tabId = 'tab', now = () => Date.now(), ttlMs = 15000 } = {}) {
  const get = () => { try { const t = storage?.getItem(KEYS.lock); if (!t) return null; const o = JSON.parse(t); return isObj(o) && typeof o.tab === 'string' && fin(o.at) ? o : null; } catch { return null; } };
  const put = o => { try { if (!storage) return false; if (o) storage.setItem(KEYS.lock, JSON.stringify(o)); else storage.removeItem(KEYS.lock); return true; } catch { return false; } };
  const state = () => { const o = get(); if (!o || now() - o.at > ttlMs) return 'free'; return o.tab === tabId ? 'mine' : 'other'; };
  return {
    tabId, state,
    acquire({ steal = false } = {}) { const s = state(); if (s === 'other' && !steal) return false; return put({ tab: tabId, at: now() }); },
    heartbeat() { if (state() === 'mine') put({ tab: tabId, at: now() }); },
    release() { if (state() === 'mine') put(null); },
    holder() { return get(); },
  };
}

// ------------------------------------------------------------------ Continue: where the player comes back
/**
 * validatePosition(saved, env) -> { x, z, heading, how: 'saved' | 'nearby' | 'fallback' }
 * env: { walkable(x, z), water(x, z), blocked(x, z) (collision at standing height), anchorExists(id, x, z), snap(x, z) -> { x, z } | null,
 *        fallback: { x, z, heading } }. Never a height: the world resolves ground / deck after it exists.
 */
export function validatePosition(saved, env) {
  const fb = { x: env.fallback.x, z: env.fallback.z, heading: env.fallback.heading ?? 0, how: 'fallback' };
  if (!saved || !fin(saved.x) || !fin(saved.z)) return fb;
  const heading = fin(saved.heading) ? saved.heading : fb.heading;
  const good = (x, z) => { try { return env.walkable(x, z) && !env.water(x, z) && !env.blocked(x, z); } catch { return false; } };
  const anchorOk = !saved.anchorId || !env.anchorExists || env.anchorExists(saved.anchorId, saved.x, saved.z);
  if (anchorOk && good(saved.x, saved.z)) return { x: saved.x, z: saved.z, heading, how: 'saved' };
  let near = null;
  try { near = env.snap ? env.snap(saved.x, saved.z) : null; } catch { near = null; }
  if (near && fin(near.x) && fin(near.z) && good(near.x, near.z) && Math.hypot(near.x - saved.x, near.z - saved.z) <= (env.maxNearby ?? 40)) return { x: near.x, z: near.z, heading, how: 'nearby' };
  return fb;
}

// ------------------------------------------------------------------ words
export function ageText(savedAt, now = Date.now()) {
  if (!savedAt) return 'never saved';
  const s = Math.max(0, (now - savedAt) / 1000);
  if (s < 90) return 'Saved just now';
  if (s < 3600) return `Saved ${Math.round(s / 60)} min ago`;
  const d0 = new Date(now), d1 = new Date(savedAt);
  const sameDay = d0.getFullYear() === d1.getFullYear() && d0.getMonth() === d1.getMonth() && d0.getDate() === d1.getDate();
  if (sameDay) return 'Saved today';
  const days = Math.round((Date.UTC(d0.getFullYear(), d0.getMonth(), d0.getDate()) - Date.UTC(d1.getFullYear(), d1.getMonth(), d1.getDate())) / 864e5);
  if (days === 1) return 'Saved yesterday';
  if (days < 14) return `Saved ${days} days ago`;
  return 'Saved ' + d1.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d0.getFullYear() === d1.getFullYear() ? undefined : 'numeric' });
}
/** "King George Square · Saved today" (the title screen's line under Continue) */
export function describeSave(save, now = Date.now()) {
  const where = save?.player?.safePosition?.anchorId || 'King George Square';
  return `${where} · ${ageText(save?.savedAt, now)}`;
}
/** what an import holds, for the "replace your save?" question */
export function summarizeSave(save) {
  const wins = Object.values(save.progress.missions).reduce((a, r) => a + (r.wins || 0), 0);
  const unlocks = Object.keys(save.progress.unlocks).length;
  return `$${save.player.money.toFixed(2)} · ${wins} mission${wins === 1 ? '' : 's'} passed · ${unlocks} unlock${unlocks === 1 ? '' : 's'} · ${Math.round(save.progress.totalPlaySeconds / 60)} min played`;
}
