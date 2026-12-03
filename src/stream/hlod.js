// The far ring (HLOD): one simplified, vertex-coloured mesh per near cell (tools/bake/bake_world.mjs: the cell's
// ground, trees as canopy blobs, the bigger street furniture; colours sampled from the game's own textures), all in ONE
// THREE.BatchedMesh: one draw call (multi-draw where the browser has it) for the whole far city, each cell's mesh shown
// or hidden on its own - hidden while the full cell is resident (src/stream/streamer.js).
// Buildings, bridges and the heritage stone are not here: they stay resident at full detail (the struct layer), so the
// skyline and its lit windows look the same at any distance.
import * as THREE from '../../vendor/three/three.module.js';
import { stableIndirect } from './gpubatch.js';
function dropArray() { this.array = null; }
// (an index: BatchedMesh reads its element size every frame - index.array.BYTES_PER_ELEMENT - so a stub stays, not the data)
export function stubIndex() { const a = this.array; if (a && a.BYTES_PER_ELEMENT) this.array = { BYTES_PER_ELEMENT: a.BYTES_PER_ELEMENT, length: a.length }; }

/** the HLOD material: matte, vertex colours, flat shaded. No polygon offset: its slope-scaled depth push put far lawns
 *  behind the river plane (1.8 m under the land) at grazing angles; the bake sinks the far ring 10 cm instead
 *  (tools/bake/lib/hlod.mjs DROP), so a near cell's border triangles still win where they overlap it */
export function hlodMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, envMapIntensity: 0.6, flatShading: true });
  m.name = 'stream-hlod';
  return m;
}

/** @param cell parseCell() of hlod.glb (each prim's extras.c = its cell index) -> { mesh, show(cell, on), bytes, dispose() } */
export function buildHlod(cell, nCells, material = null) {
  const prims = cell.prims.filter(p => Number.isInteger(p.x?.c));
  let nv = 0, ni = 0, bytes = 0;
  for (const p of prims) { nv += p.geometry.attributes.position.count; ni += p.geometry.index ? p.geometry.index.count : 0; bytes += p.bytes; }
  const mat = material || hlodMaterial();
  const B = stableIndirect(new THREE.BatchedMesh(Math.max(1, prims.length), Math.max(3, nv), Math.max(3, ni), mat));   // (its draw list re-uploaded only when it changes: src/stream/gpubatch.js)
  // (matrixAutoUpdate stays on: src/phonemem.js freeStaticGeometry leaves moving objects' arrays alone - a BatchedMesh
  //  reads its index array every frame and keeps its own data, nothing to drop)
  B.castShadow = false; B.receiveShadow = true;
  B.sortObjects = false;                                       // (opaque, one material: no need)
  // each cell: its far meshes by draw distance (cut 0 = always; 400 / 1000 = src/kit.js FAR_CULL, as the live batches)
  const byCell = Array.from({ length: nCells }, () => []);
  const far = new Uint8Array(nCells).fill(1);                  // 1 = the near cell is not drawn here: the far ring is
  for (const p of prims) {
    const gid = B.addGeometry(p.geometry);
    const id = B.addInstance(gid);
    byCell[p.x.c].push({ id, cut: +p.x.cut || 0, in: true });
    p.geometry.dispose();                                      // (copied into the batch)
  }
  // (the vertex copies go once they're on the GPU, as the struct layer's do - src/stream/streamer.js _batchStruct: ~11 MB
  //  a phone kept for nothing, 2026-10-18. The bounds first: culling reads them, cached per geometry. ?keepgeo keeps them)
  B.computeBoundingBox(); B.computeBoundingSphere();
  if (!(typeof location !== 'undefined' && /[?&]keepgeo\b/.test(location.search))) { for (const a of Object.values(B.geometry.attributes)) a.onUpload(dropArray); B.geometry.index?.onUpload(stubIndex); }   // (and the index: ~7 MB, 2026-10-19)
  const fogOut = new Uint8Array(nCells);                       // 1 = wholly inside the fog (src/stream/streamer.js fogCull)
  const refresh = ci => { for (const e of byCell[ci]) B.setVisibleAt(e.id, !!far[ci] && !fogOut[ci] && (!e.cut || e.in)); };
  return {
    mesh: B, bytes,
    show(ci, on) { far[ci] = on ? 1 : 0; refresh(ci); },
    visible(ci) { return !!far[ci]; },
    fog(ci, out) { if (!!fogOut[ci] === !!out) return; fogOut[ci] = out ? 1 : 0; refresh(ci); },
    fogged(ci) { return !!fogOut[ci]; },
    /** the cut meshes shown / hidden by the distance from (x, z) to each cell's centre (f: the graphics preset's
     *  decoration distance scale; 6% hysteresis, as the live LODs) */
    cuts(cells, x, z, f) {
      for (const c of cells) {
        const l = byCell[c.i]; if (l.length < 2 && !(l[0]?.cut)) continue;
        const d = Math.hypot(c.cx - x, c.cz - z); let changed = false;
        for (const e of l) { if (!e.cut) continue; const lim = e.cut * f, was = e.in; e.in = was ? d <= lim : d < lim * 0.94; if (e.in !== was) changed = true; }
        if (changed) refresh(c.i);
      }
    },
    dispose() { B.dispose(); if (!material) mat.dispose(); },
  };
}
