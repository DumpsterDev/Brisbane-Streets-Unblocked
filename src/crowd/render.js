// The GPU crowd: every mid-distance and far-off person (src/crowd/index.js decides who) in one instanced draw per LOD,
// and every person's blob shadow in one more. No skeleton, no mixer: the vertex shader poses each instance from the
// baked bone texture (tools/bake_crowd.mjs: the rig's own Walk / Run / Idle / Sit clips, bone matrices per sample),
// blending two samples of a clip and, through a clip change, two clips; the instance's look (src/clothes.js
// crowdLookParams) picks the pieces it wears (hidden ones collapse to a point) and colours each vertex by its part.
// Lit and fogged by three.js's standard material like the rigs (roughness one value; the rigs' fabric detail and photo
// skin are below a pixel at these distances).
//   const R = createCrowdRenderer({ asset })            asset: loadCrowdAsset() -> { desc, bin }
//   R.begin(); R.add(lod (0 mid, 1 far), h, look params, anim); R.blob(x, y, z); R.end()
//   R.group: the THREE.Group to add to the scene
import * as THREE from '../../vendor/three/three.module.js';
import { GROUP, GROUPS, PART, ASSET } from './format.js';

// A person's fade (src/people.js Human.setFade: the others' bodies online come and go as a dissolve, the owner 2026-11-08)
// rides in the instance's mask above its pieces' bits: how much of them is NOT drawn, in FADE_STEPS steps (0: all of them,
// as every person but a fading one). The mask is a float: 2^24 holds it exactly, so pieces + 5 bits must fit
export const FADE_SHIFT = GROUPS.length, FADE_STEPS = 31, FADE_UNIT = 2 ** FADE_SHIFT, FADE_LOD = 2;   // (FADE_LOD: added to a fading person's lod - their own draw, the only one with the discard)
if (FADE_SHIFT + 5 > 24) throw new Error('crowd: too many pieces for the fade bits');

/** fetch the bake (null when it isn't there or doesn't match the rig: the crowd is then off and everyone has a rig) */
export async function loadCrowdAsset(url = ASSET, fetchFn = globalThis.fetch) {
  try {
    const desc = await (await fetchFn(url)).json();
    const base = url.slice(0, url.lastIndexOf('/') + 1);
    const r = await fetchFn(base + desc.bin);
    if (!r.ok) return null;
    return { desc, bin: await r.arrayBuffer() };
  } catch { return null; }
}

const TYPES = { f32: Float32Array, u8: Uint8Array, u16: Uint16Array, u32: Uint32Array };
const view = (bin, a, count) => new TYPES[a.type](bin, a.offset, count);
// per instance: 24 floats (6 vec4s) - pos+heading, scale+mask, anim (frameA, frameB, wB, codes), 12 packed colours
export const STRIDE = 24;

const VERT_COMMON = /* glsl */`
uniform highp sampler2D cAnim;
attribute vec4 cSkinI;
attribute vec4 cSkinW;
attribute vec3 cPart;
attribute vec4 iPos;
attribute vec4 iScl;
attribute vec4 iAnim;
attribute vec4 iCol0;
attribute vec4 iCol1;
attribute vec4 iCol2;
varying vec3 vCrowd;
varying float vCrowdFade;
vec3 crowdLin(float f) {
  float r = floor(f / 65536.0), g = floor((f - r * 65536.0) / 256.0), b = f - r * 65536.0 - g * 256.0;
  vec3 c = vec3(r, g, b) / 255.0;
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
mat4 cBone(int row, int b) {
  int x = b * 3;
  vec4 r0 = texelFetch(cAnim, ivec2(x, row), 0), r1 = texelFetch(cAnim, ivec2(x + 1, row), 0), r2 = texelFetch(cAnim, ivec2(x + 2, row), 0);
  return mat4(r0.x, r1.x, r2.x, 0.0, r0.y, r1.y, r2.y, 0.0, r0.z, r1.z, r2.z, 0.0, r0.w, r1.w, r2.w, 1.0);
}
mat4 cRowSkin(int row) {
  mat4 m = cSkinW.x * cBone(row, int(cSkinI.x));
  if (cSkinW.y > 0.001) m += cSkinW.y * cBone(row, int(cSkinI.y));
  if (cSkinW.z > 0.001) m += cSkinW.z * cBone(row, int(cSkinI.z));
  if (cSkinW.w > 0.001) m += cSkinW.w * cBone(row, int(cSkinI.w));
  return m;
}
mat4 cPose(float frame) {
#ifdef CROWD_FAR
  return cRowSkin(int(frame + 0.5));
#else
  int r = int(floor(frame));
  float f = frame - float(r);
  mat4 a = cRowSkin(r);
  return f < 0.01 ? a : a * (1.0 - f) + cRowSkin(r + 1) * f;
#endif
}
// the look: which colour this vertex wears (src/clothes.js: a distant approximation of the cloth shader's cuts)
vec3 crowdColour(vec3 p) {
  int part = int(cPart.x + 0.5);
  int codes = int(iAnim.w + 0.5);
  int sl = codes & 7, nk = (codes >> 3) & 7, ct = (codes >> 6) & 7, fl = codes >> 9;
  vec3 skin = crowdLin(iCol0.x);
  float armW = 0.0, legW = 0.0;
  for (int k = 0; k < 4; k++) {
    float b = cSkinI[k], w = cSkinW[k];
    if (b > 4.5 && b < 10.5) armW += w;
    if (b > 10.5) legW += w;
  }
  bool arm = armW > 0.5, leg = legW > 0.5;
  float ax = abs(p.x);
  float at = dot(vec2(ax - 0.172, p.y - 1.42), vec2(0.7431, -0.6691));
  vec3 c = skin;
  if (part == 1) {
    bool bare = false;
    if (arm) bare = sl == 1 || (sl == 2 && at > 0.14) || (sl == 3 && at > 0.262);
    else if (nk == 4) bare = ax > 0.104 && p.y > 1.285 || (p.y > 1.37 && ax < 0.078);
    else if (nk == 5) bare = !(p.y > 1.232 && p.y < 1.300);
    else if (nk == 6) bare = p.y > 1.33;
    if (nk == 7 || (nk == 6 && arm) || (nk == 5 && arm)) bare = true;
    c = bare ? skin : crowdLin(iCol0.y);
    if (!bare && (fl & 1) != 0 && !arm && p.y < 1.215) c = crowdLin(iCol0.z);
  } else if (part == 2) c = crowdLin(iCol0.w);
  else if (part == 3) {
    bool bare = false;
    if (leg) bare = (ct == 2 && p.y < 0.715) || (ct == 3 && p.y < 0.625) || ((fl & 4) != 0 && p.y < ((fl & 32) != 0 ? 0.70 : 0.565));
    if (ct == 4) bare = p.y < 0.885 - max(0.0, 0.085 - ax) * 1.1;
    c = bare ? skin : ((fl & 2) != 0 && p.y > 0.915) ? crowdLin(iCol0.y) : crowdLin(iCol1.x);
  } else if (part == 4) {
    c = crowdLin(iCol1.y);
    if (ct >= 1 && (fl & 8) != 0 && p.y < 0.19) c = crowdLin(iCol1.z);
  } else if (part == 5) c = crowdLin(iCol1.z);
  else if (part == 6) c = skin * 0.8;
  else if (part == 7) c = skin * 0.3;
  else if (part == 8) c = crowdLin(iCol1.w);
  else if (part == 9) c = skin * 0.72;
  else if (part == 10) c = crowdLin(iCol2.x);
  else if (part == 11) c = crowdLin(iCol2.y);
  else if (part == 12) c = crowdLin(iCol2.z);
  return c * (0.55 + 0.45 * cPart.z);
}`;
// (beginnormal_vertex is the first chunk of the vertex main: the pose is worked out there, once, for the normal and the
// position both)
const VERT_POSE = /* glsl */`
int cGi = int(cPart.y + 0.5);
bool cShow = ((int(iScl.w + 0.5) >> cGi) & 1) == 1;
mat4 cM = cPose(iAnim.x);
if (iAnim.z > 0.001) cM = cM * (1.0 - iAnim.z) + cPose(iAnim.y) * iAnim.z;
float cSn = sin(iPos.w), cCs = cos(iPos.w);
vec3 cN = normalize(mat3(cM) * normal / iScl.xyz);
vec3 objectNormal = vec3(cN.x * cCs + cN.z * cSn, cN.y, -cN.x * cSn + cN.z * cCs);
vec3 cP = (cM * vec4(position, 1.0)).xyz * iScl.xyz;
vec3 cWorld = cShow ? vec3(cP.x * cCs + cP.z * cSn, cP.y, -cP.x * cSn + cP.z * cCs) + iPos.xyz : iPos.xyz;
vCrowd = crowdColour(position);
vCrowdFade = 1.0 - float(int(iScl.w + 0.5) >> ${FADE_SHIFT}) / ${FADE_STEPS}.0;
#ifdef USE_TANGENT
vec3 objectTangent = vec3(1.0, 0.0, 0.0);
#endif`;

function crowdMaterial(animTex, far, fade = false) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0 });
  m.name = (far ? 'crowd-far' : 'crowd-mid') + (fade ? '-fade' : '');
  m.defines = { ...(far ? { CROWD_FAR: '' } : {}), ...(fade ? { CROWD_FADE: '' } : {}) };
  m.onBeforeCompile = sh => {
    sh.uniforms.cAnim = { value: animTex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_COMMON)
      .replace('#include <beginnormal_vertex>', VERT_POSE)
      .replace('#include <begin_vertex>', 'vec3 transformed = cWorld;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCrowd;\nvarying float vCrowdFade;')
      // (a fading person: a share of their pixels left out by a screen-space noise - interleaved gradient noise, steady
      //  frame to frame, so the body dissolves rather than sparkles)
      //  (only in the fading people's own draw, CROWD_FADE: a discard in every crowd pixel would cost the phones' GPUs
      //  their hidden-surface removal for everyone - the audit, 2026-11-08)
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n#ifdef CROWD_FADE\nif (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= vCrowdFade) discard;\n#endif')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vCrowd;');
  };
  m.customProgramCacheKey = () => 'crowd-gpu-v3' + (far ? '-far' : '') + (fade ? '-fade' : '');
  return m;
}

/**
 * The crowd's meshes from the bake. cap: the most instances per LOD (it grows when needed).
 */
export function createCrowdRenderer({ asset, cap = 128, blobCap = 192 }) {
  const { desc, bin } = asset;
  const A = desc.anim;
  const animTex = new THREE.DataTexture(new Float32Array(bin, A.offset, A.width * A.height * 4), A.width, A.height, THREE.RGBAFormat, THREE.FloatType);
  animTex.minFilter = animTex.magFilter = THREE.NearestFilter; animTex.generateMipmaps = false; animTex.needsUpdate = true;
  animTex.name = 'crowd-anim';
  const group = new THREE.Group(); group.name = 'crowd';
  group.matrixAutoUpdate = false;
  // the body's vertex attributes and index: fresh views of the bake's bytes each time (cheap - no copy), so a grown crowd
  // gets a whole new geometry whatever happened to the old one's arrays
  function baseGeometry(L) {
    const g = new THREE.InstancedBufferGeometry();
    for (const [name, a] of Object.entries(L.attrs)) g.setAttribute(name, new THREE.BufferAttribute(view(bin, a, L.verts * a.size), a.size));
    g.setIndex(new THREE.BufferAttribute(view(bin, L.index, L.index.count), 1));
    return g;
  }
  // 0 mid, 1 far, and their fading people's own draws (2, 3: lod + FADE_LOD) - empty and not drawn but for a moment
  // round a respawn, an arrival or a leaver (src/people.js setFade); their programs built with the others' at load (warm)
  const lods = ['mid', 'far', 'mid', 'far'].map((k, li) => {
    const L = desc.lods[k], g = baseGeometry(L);
    const mesh = new THREE.Mesh(g, crowdMaterial(animTex, k === 'far', li >= 2));
    mesh.name = 'crowd-' + k + (li >= 2 ? '-fade' : ''); mesh.frustumCulled = false; mesh.matrixAutoUpdate = false;
    mesh.castShadow = false; mesh.receiveShadow = false;
    const o = { mesh, geo: g, L, cap: 0, data: null, buf: null, n: 0 };
    grow(o, li >= 2 ? 8 : cap);
    group.add(mesh);
    return o;
  });
  function grow(o, n) {
    o.cap = n;
    const data = new Float32Array(n * STRIDE);
    if (o.data) data.set(o.data.subarray(0, Math.min(o.data.length, data.length)));
    o.data = data;
    const buf = new THREE.InstancedInterleavedBuffer(data, STRIDE, 1);
    buf.setUsage(THREE.DynamicDrawUsage);
    // Growing: a new geometry (the old one disposed - its instance buffer's GPU copy with it). It used to dispose the old
    // geometry and keep using it, which needs its CPU arrays to upload again: once src/phonemem.js had dropped them after
    // the first upload (freeStaticGeometry: the crowd's meshes don't move), every render after a grow threw - the
    // screen froze in a long session (2026-10-17). tools/test_crowd.mjs grows it after an upload.
    if (o.buf) { const old = o.geo; o.geo = baseGeometry(o.L); o.mesh.geometry = o.geo; old.dispose(); }
    o.buf = buf;
    ['iPos', 'iScl', 'iAnim', 'iCol0', 'iCol1', 'iCol2'].forEach((name, i) => o.geo.setAttribute(name, new THREE.InterleavedBufferAttribute(buf, 4, i * 4)));
    o.geo.instanceCount = 0;
  }
  // blob shadows: one instanced draw for everyone who has one (src/people.js BLOB_*)
  const BLOB_GEO = new THREE.CircleGeometry(0.42, 14).rotateX(-Math.PI / 2);
  const BLOB_MAT = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false });
  let blobs = null, blobCapNow = 0, nb = 0;
  function blobMesh(n) {
    if (blobs) { group.remove(blobs); blobs.dispose(); }
    blobs = new THREE.InstancedMesh(BLOB_GEO, BLOB_MAT, n);
    blobs.name = 'crowd-blobs'; blobs.frustumCulled = false; blobs.renderOrder = 1; blobs.matrixAutoUpdate = false;
    blobs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    blobs.count = 0; blobCapNow = n;
    group.add(blobs);
  }
  blobMesh(blobCap);
  const R = {
    group, lods, animTex, desc,
    stats: { mid: 0, far: 0, blobs: 0 },
    begin() { for (const o of lods) o.n = 0; nb = 0; },
    /** one person: lod 0 mid / 1 far; x y z heading; sx sy sz (body x build scale); mask (pieces); frameA / frameB rows
     *  (fraction = between samples), wB (frameB's share), codes; c: 12 packed sRGB colours */
    add(lod, x, y, z, heading, sx, sy, sz, mask, fA, fB, wB, codes, c) {
      const o = lods[lod];
      if (o.n >= o.cap) grow(o, Math.ceil(o.cap * 1.5));
      const d = o.data, i = o.n++ * STRIDE;
      d[i] = x; d[i + 1] = y; d[i + 2] = z; d[i + 3] = heading;
      d[i + 4] = sx; d[i + 5] = sy; d[i + 6] = sz; d[i + 7] = mask;
      d[i + 8] = fA; d[i + 9] = fB; d[i + 10] = wB; d[i + 11] = codes;
      for (let k = 0; k < 12; k++) d[i + 12 + k] = c[k];
    },
    blob(x, y, z) {
      if (nb >= blobCapNow) { const old = blobs; blobMesh(Math.ceil(blobCapNow * 1.5)); old.dispose?.(); }
      const e = blobs.instanceMatrix.array, i = nb++ * 16;
      e[i] = 1; e[i + 1] = 0; e[i + 2] = 0; e[i + 3] = 0; e[i + 4] = 0; e[i + 5] = 1; e[i + 6] = 0; e[i + 7] = 0;
      e[i + 8] = 0; e[i + 9] = 0; e[i + 10] = 1; e[i + 11] = 0; e[i + 12] = x; e[i + 13] = y; e[i + 14] = z; e[i + 15] = 1;
    },
    end() {
      for (const o of lods) {
        o.geo.instanceCount = o.n;
        o.mesh.visible = o.n > 0;
        if (o.n) { o.buf.clearUpdateRanges(); o.buf.addUpdateRange(0, o.n * STRIDE); o.buf.needsUpdate = true; }
      }
      blobs.count = nb; blobs.visible = nb > 0;
      if (nb) { blobs.instanceMatrix.clearUpdateRanges(); blobs.instanceMatrix.addUpdateRange(0, nb * 16); blobs.instanceMatrix.needsUpdate = true; }
      R.stats.mid = lods[0].n + lods[2].n; R.stats.far = lods[1].n + lods[3].n; R.stats.fading = lods[2].n + lods[3].n; R.stats.blobs = nb;
    },
    /** shown for the loading screen's shader compile (main.js warmShaders), or back to what they draw */
    warm(v) { for (const o of lods) o.mesh.visible = !!v || o.n > 0; blobs.visible = !!v || nb > 0; },
    /** a clip's frame row for phase (0..1) */
    frame(clip, phase) { const c = A.clips[clip] || A.clips.Idle; return c.row + Math.min(0.9999, Math.max(0, phase)) * c.n; },
    clipDur(clip) { return (A.clips[clip] || A.clips.Idle).dur; },
    dispose() {
      for (const o of lods) { o.geo.dispose(); o.mesh.material.dispose(); }
      blobs?.dispose(); BLOB_GEO.dispose(); BLOB_MAT.dispose(); animTex.dispose();
      group.parent?.remove(group);
    },
  };
  return R;
}
export { GROUP, PART };
