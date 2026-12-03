// Moving road obstacles keep one record per actor instead of allocating one every simulation step.
// Weak ownership: leaving the crowd must not keep an actor alive through this cache.
export function createRoadObstacles() {
  const walkers = new WeakMap(), roamers = new WeakMap();
  return {
    pedestrian(p) {
      let ob = walkers.get(p);
      if (!ob) { ob = { x: p.x, z: p.z, r: 0.35, kind: 'ped' }; walkers.set(p, ob); }
      ob.x = p.x; ob.z = p.z;
      return ob;
    },
    roamer(c) {
      let ob = roamers.get(c);
      if (!ob) {
        ob = { x: c.x, z: c.z, r: 0.35, kind: 'crackhead', c,
          push: (dx, dz) => { c.x += dx; c.z += dz; } };
        roamers.set(c, ob);
      }
      ob.x = c.x; ob.z = c.z;
      return ob;
    },
  };
}
