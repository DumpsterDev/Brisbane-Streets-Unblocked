// The materials the bake's draw-call cuts draw with (tools/bake/lib/merge.mjs):
//   V:lam  every plain-colour MeshLambertMaterial of a cell in one: the colour rides on the vertices
//   V:std  every plain MeshStandardMaterial in one: colour on the vertices, and roughness / metalness / envMapIntensity
//          per vertex too (attribute `rmi`); exactly what each material's own uniforms gave
//   S:f / S:d / S:b  the shadow-only proxies (front / double / back-sided casters): never drawn in the main pass
//          (src/stream/streamer.js shows them for the shadow pass only); three.js draws them with its depth material,
//          picked by the side, as it did for the meshes they stand for
// Also used for the instanced street furniture on phones (src/propinst.js mergeParts).
import * as THREE from '../../vendor/three/three.module.js';

export function vLambert() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.name = 'V:lam';
  return m;
}

const RMI_FRAG = THREE.ShaderChunk.envmap_common_pars_fragment.replace('uniform float envMapIntensity;', '#define envMapIntensity vRMI.z');
export function vStandard() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1 });
  m.name = 'V:std';
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 rmi;\nvarying vec3 vRMI;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvRMI = rmi;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRMI;')
      .replace('#include <envmap_common_pars_fragment>', RMI_FRAG)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vRMI.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vRMI.y;');
  };
  m.customProgramCacheKey = () => 'vstd-rmi-1';
  return m;
}

export function shadowOnly(side = 'f') {
  const m = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: side === 'd' ? THREE.DoubleSide : side === 'b' ? THREE.BackSide : THREE.FrontSide });
  m.name = 'S:' + side;
  return m;
}

/** the stream's own materials by ref (null: not one of them) - one each, shared by every cell */
export function streamMaterials() {
  const made = new Map();
  return ref => {
    if (!/^[VS]:/.test(ref)) return null;
    let m = made.get(ref);
    if (!m) {
      m = ref === 'V:lam' ? vLambert() : ref === 'V:std' ? vStandard() : ref.startsWith('S:') ? shadowOnly(ref.slice(2)) : null;
      if (!m) throw new Error(`[stream] unknown material ${ref}`);
      made.set(ref, m);
    }
    return m;
  };
}
