// Where the jet skis moor (one by each CityCat terminal in play): pure, no three.js, so the online room (server/ferries.mjs)
// finds the very same moorings as every screen - the CityCat berths are placed clear of them (src/ferry/route.js avoid),
// and a berth the room put elsewhere would have its ferries lying off the pontoons the screens draw.
/** one mooring per terminal: the river cell nearest the terminal with a bank to climb up within 2.2 m, pushed 1.8 m out */
export function jetskiSpots(W, Q, terminals, playable = W.playable) { const it = jetskiSpotsSteps(W, Q, terminals, playable); for (;;) { const r = it.next(); if (r.done) return r.value; } }
/** the same, a slice at a time (a yield every 8 banks tried - each a climb-out search): the online room runs it over its
 *  ticks (server/ferries.mjs) - in one go it is seconds of work, and a room's tick must stay a few ms */
export function* jetskiSpotsSteps(W, Q, terminals, playable = W.playable) {
  const out = [];
  let tried = 0;
  for (const t of terminals) {
    const [tx, tz] = W.latLonToXZ(t.lat, t.lon);
    let best = null;
    // nearest first: square rings out from the terminal (the first good cell wins)
    for (let r = 0; r <= 95 && !best; r++) for (let dz = -r; dz <= r && !best; dz++) {
      const step = dz === -r || dz === r ? 1 : 2 * r || 1;
      for (let dx = -r; dx <= r; dx += step) {
        const x = tx + dx + 0.5, z = tz + dz + 0.5;
        if (Q.kindAt(x, z) !== 'river' || (Q.underDeck && Q.underDeck(x, z))) continue;
        if ((++tried & 7) === 0) yield;
        const c = Q.climbOut(x, z, 2.2); if (!c || !playable(c.x, c.z)) continue;
        // the boat goes out from the bank: open water 1.8 and 6 m further out
        const ux = (x - c.x) / (c.d || 1), uz = (z - c.z) / (c.d || 1);
        if (Q.kindAt(x + ux * 1.8, z + uz * 1.8) !== 'river' || Q.kindAt(x + ux * 6, z + uz * 6) !== 'river' || Q.underDeck?.(x + ux * 1.8, z + uz * 1.8)) continue;
        best = { x: x + ux * 1.8, z: z + uz * 1.8, bx: c.x, bz: c.z, ux, uz };
        break;
      }
    }
    if (!best) continue;
    // along the bank, bow upstream-ish (whichever way is open water for longer)
    const ax = -best.uz, az = best.ux;
    let fwd = 0, back = 0;
    for (let s = 2; s <= 20; s += 2) { if (Q.kindAt(best.x + ax * s, best.z + az * s) === 'river') fwd++; if (Q.kindAt(best.x - ax * s, best.z - az * s) === 'river') back++; }
    const sg = fwd >= back ? 1 : -1;
    out.push({ name: t.name, x: best.x, z: best.z, bx: best.bx, bz: best.bz, ox: best.ux, oz: best.uz, heading: Math.atan2(ax * sg, az * sg) });
  }
  return out;
}
