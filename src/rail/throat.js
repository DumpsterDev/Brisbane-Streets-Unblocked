// The portal mouths' throats (2026-11-08; the owner: "the tracks kinda go through a black box sometimes, if you remove this black box that
// would be better"). The flat black recess of every mouth is now a modelled throat (the line model, tools/stations/line.py, planned by
// tools/rail/portal_plan.mjs): the bore, its walls and roof going dark over THROAT_D m, the rails running on into it. A train going in is
// drawn on into the throat, darkening with it (src/rail/model.js), and cut off at its dark back, not at the mouth. Pure: the plan, the
// fleet and the corridor all ask this one list, so they agree.
//   modelledPortals(net) -> [{ key, st (a structure: tools/rail/build_rail.mjs plans every mouth there), look }]
//   throatDepth(p)       -> m behind the mouth plane a portal of a track (T.portals) is clipped at (0: not modelled)
export const THROAT_D = 16;            // m the throat goes in (the trains are drawn 30 m in: src/rail/net.js THROAT)
export const THROAT_DARK = 0.06;       // what's left of a train's light at the throat's back

/** the look of a mouth: the 1889 Suburban tunnels' brick-ringed arches, the 1996 Inner City tunnels' square concrete bores, a road's
 *  bridge over the line (Upper Roma St, Vulture St, Wickham Tce), a building's wall (the Convention Centre). Estimated: no public view
 *  of the tunnel faces was found (docs/stations/line/FACADES.md B3) */
export function lookOf(st) {
  if (st.kind === 'covered') return 'building';
  if (st.kind === 'under') return 'roadbridge';
  return /inner city/i.test(st.name || '') ? 'box1996' : 'arch1889';
}
export function modelledPortals(net) {
  // (every mouth is a structure since 2026-11-08: tools/rail/build_rail.mjs makes the drawn-only tracks' own and adds them to the line's)
  const out = [];
  (net.structures || []).forEach((st, i) => { if (st.kind === 'tunnel' || st.kind === 'under' || st.kind === 'covered') out.push({ key: `s${i}`, st, look: lookOf(st) }); });
  return out;
}
/** a track's portal -> how deep its throat is: its mouth's (src/rail/net.js puts it on the portal; 0: no modelled mouth) */
export function throatDepth(p) { return p.depth || 0; }
