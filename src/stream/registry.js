// Reference-counted shared resources for the streamed city (docs/RESEARCH_OPEN_WORLD_MOBILE.md "Reference counting is
// mandatory when resources are shared"). A cell owns its geometries outright (disposed when it unloads), but only
// REFERENCES to materials and textures: many cells draw with the same asphalt or facade material, so unloading one cell
// must not free what another is still drawing with.
//   acquire(key, factory, dispose)  -> the resource (made on first use), refs + 1
//   release(key)                    refs - 1; at 0 its dispose(resource) runs and the entry goes
// The game's own materials (src/kit.js makeMaterials M, the ground's decal materials) live for the whole visit: they
// are registered with pin() - counted like the rest (stats, leak checks) but never disposed here.
export class ResourceRegistry {
  constructor() { this.map = new Map(); this.disposed = 0; }
  acquire(key, factory, dispose = null) {
    let e = this.map.get(key);
    if (!e) { e = { res: factory(), refs: 0, dispose, pinned: false }; this.map.set(key, e); }
    e.refs++;
    return e.res;
  }
  /** a resource someone else owns for the whole visit: counted, never disposed */
  pin(key, res) {
    const e = this.map.get(key);
    if (e) { e.pinned = true; return e.res; }
    this.map.set(key, { res, refs: 0, dispose: null, pinned: true });
    return res;
  }
  get(key) { return this.map.get(key)?.res; }
  refs(key) { return this.map.get(key)?.refs || 0; }
  release(key) {
    const e = this.map.get(key);
    if (!e) return;
    if (--e.refs > 0 || e.pinned) { if (e.refs < 0) e.refs = 0; return; }
    try { e.dispose?.(e.res); } finally { this.map.delete(key); this.disposed++; }
  }
  stats() {
    let live = 0, pinned = 0, refs = 0;
    for (const e of this.map.values()) { if (e.pinned) pinned++; else live++; refs += e.refs; }
    return { live, pinned, refs, disposed: this.disposed };
  }
}

/** dispose a material and every texture on it that nobody else holds (`keep`: textures to leave alone) */
export function disposeMaterial(m, keep = null) {
  if (!m) return;
  for (const k in m) { const t = m[k]; if (t && t.isTexture && !(keep && keep.has(t))) t.dispose(); }
  m.dispose();
}
