// The fade records of meshes mid-dissolve (src/people.js setFade): which material a mesh had, its fade copy, its shadow. Here, with
// nothing heavy, so src/multiplayer/perf.js (and the Node tests that load src/multiplayer/online.js) never pull in three.js through
// src/people.js (2026-11-10: test_mp_reconnect / bodies / ride / parity could not start).
export const FADES = new WeakMap();
/** a mesh's fade record (empty if it has none) */
export const fadeRec = o => FADES.get(o) || {};
