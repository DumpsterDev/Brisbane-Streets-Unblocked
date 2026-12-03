// Spare rigs for the crowd (src/people.js Human.toCrowd / fromCrowd): a person going into the GPU crowd leaves their rig
// here, and the next one coming near takes it, re-dressed (src/clothes.js dressPerson re-dresses a rig in place, so this
// costs a fraction of a millisecond where building one - makePerson: a scene-graph clone, a mixer, a material - costs
// several). Rigs are kept by their shadow setting (a walker's rig has no shadow casting; a rig with shadows would be
// another set of draws). trim(keep) lets the oldest go (people.js freeRig) beyond `keep`: the pool never grows past what
// the crowd's traffic in and out of the near ring needs.
export function createRigPool({ free }) {
  const list = [];
  const stats = { put: 0, taken: 0, freed: 0 };
  return {
    stats,
    get size() { return list.length; },
    put(G) { list.push(G); stats.put++; },
    /** is there a spare rig with this shadow setting */
    has(shadows = true) { for (let i = 0; i < list.length; i++) if ((list[i]._shadows ?? true) === !!shadows) return true; return false; },
    /** a spare rig made with the same shadow setting (null: none) */
    take(shadows = true) {
      for (let i = list.length - 1; i >= 0; i--) if ((list[i]._shadows ?? true) === !!shadows) { stats.taken++; return list.splice(i, 1)[0]; }
      return null;
    },
    /** let the oldest spare go when there are more than keep -> how many went (at most one a call: spread over frames) */
    trim(keep) { if (list.length > keep) { free(list.shift()); stats.freed++; return 1; } return 0; },
    /** every spare rig's entry for the rig budget (src/population.js): they can always go */
    entries(prio) { return list.map(G => ({ d: 1e6, prio, release: () => { const i = list.indexOf(G); if (i < 0) return false; list.splice(i, 1); free(G); stats.freed++; return true; } })); },
    clear() { while (list.length) { free(list.pop()); stats.freed++; } },
  };
}
