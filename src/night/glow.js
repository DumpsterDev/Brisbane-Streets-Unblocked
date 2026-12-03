// The city's glows after dark, for a screen with no bloom (every phone, and the Low preset everywhere): three instanced
// draws for the whole city, whatever is in them. No per-frame CPU: everything is in the vertex shader.
//   makeSprites(items)   soft dots that always face you: street lamp heads, fairy lights, aviation lights, a tower's roof
//                        lamps. A real InstancedMesh, so src/knock.js can put a knocked lamp out.
//   makeRibbons(segs)    glowing lines: the Story Bridge's chords, the Wheel's rim, a tower's crown. Colour by group, from a
//                        uniform, so a bridge's colour changes with no buffer written.
//   makeSigns(signs)     lit lettering on the towers, from one small atlas.
// Each fades into the fog (src/main.js VIEW_FAR on phones) and is never smaller than about a pixel.
import * as THREE from '../../vendor/three/three.module.js';

const FADE = /* glsl */`
uniform float uK, uTime, uFogN, uFogF, uPx;
float nightFade(float d) { return 1.0 - smoothstep(uFogN, uFogF, d); }
`;
const OUT = /* glsl */`
#include <tonemapping_fragment>
#include <colorspace_fragment>
`;
const quad = (y0 = -1, y1 = 1, x0 = -1, x1 = 1) => {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
};
const additive = (uniforms, vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({
  uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false, toneMapped: true, side: THREE.DoubleSide, ...extra,
});
const shared = () => ({ uK: { value: 0 }, uTime: { value: 0 }, uFogN: { value: 600 }, uFogF: { value: 3400 }, uPx: { value: 0.002 } });

/** items: Float32Array [x, y, z, size m, r, g, b, blink phase (0: steady)] x n */
export function makeSprites(items) {
  const n = items.length / 8, g = new THREE.PlaneGeometry(2, 2);
  const U = shared();
  const mat = additive(U, /* glsl */`${FADE}
    attribute vec4 iCol; varying vec3 vC; varying vec2 vQ;
    void main() {
      vec4 C = instanceMatrix[3];                                   // (the place in the matrix, as src/knock.js expects)
      float s0 = length(instanceMatrix[0].xyz), s = 0.0;            // (scale 0: knocked out)
      vec4 mv = modelViewMatrix * vec4(C.xyz, 1.0);
      float d = -mv.z, px = max(d, 1.0) * uPx * 1.7;
      s = max(s0, px);
      float blink = iCol.a > 0.0 ? smoothstep(0.1, 0.7, sin(uTime * 1.9 + iCol.a * 37.0)) : 1.0;
      float dim = s0 < 1e-4 ? 0.0 : mix(0.3, 1.0, clamp(s0 / px, 0.0, 1.0));
      vC = iCol.rgb * uK * nightFade(d) * blink * dim; vQ = position.xy;
      mv.xy += position.xy * s * (s0 < 1e-4 ? 0.0 : 1.0);
      gl_Position = projectionMatrix * mv;
    }`, /* glsl */`
    varying vec3 vC; varying vec2 vQ;
    void main() { float r = dot(vQ, vQ); if (r > 1.0) discard; float a = 1.0 - r; a = a * a * a * 0.55 + smoothstep(0.1, 0.0, r) * 1.2; gl_FragColor = vec4(vC * a, 1.0); ${OUT} }`);
  const im = new THREE.InstancedMesh(g, mat, Math.max(1, n));
  const cols = new Float32Array(n * 4 || 4), m = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    const o = i * 8, s = items[o + 3];
    m.makeScale(s, s, s).setPosition(items[o], items[o + 1], items[o + 2]);
    im.setMatrixAt(i, m);
    cols[i * 4] = items[o + 4]; cols[i * 4 + 1] = items[o + 5]; cols[i * 4 + 2] = items[o + 6]; cols[i * 4 + 3] = items[o + 7];
  }
  g.setAttribute('iCol', new THREE.InstancedBufferAttribute(cols, 4));
  im.count = n; im.frustumCulled = false; im.renderOrder = 3; im.visible = false; im.castShadow = im.receiveShadow = false; im.name = 'night_sprites';
  return { mesh: im, U };
}

/** segs: Float32Array [ax, ay, az, width m, bx, by, bz, group] x n; groups: a THREE.Color for each */
export function makeRibbons(segs, groups) {
  const n = segs.length / 8, g = quad(-1, 1, 0, 1);
  g.instanceCount = n;
  const ib = new THREE.InstancedInterleavedBuffer(segs, 8, 1);
  g.setAttribute('iA', new THREE.InterleavedBufferAttribute(ib, 4, 0));
  g.setAttribute('iB', new THREE.InterleavedBufferAttribute(ib, 4, 4));
  const U = { ...shared(), uGroups: { value: groups } };
  const mat = additive(U, /* glsl */`${FADE}
    attribute vec4 iA, iB; uniform vec3 uGroups[${groups.length}]; varying vec3 vC; varying float vV; varying float vS; varying float vT;
    void main() {
      vec4 a = modelViewMatrix * vec4(iA.xyz, 1.0), b = modelViewMatrix * vec4(iB.xyz, 1.0);
      vec3 dir = normalize(b.xyz - a.xyz + vec3(1e-4));
      vec3 p = mix(a.xyz, b.xyz, position.x);
      vec3 side = normalize(cross(dir, p + vec3(0.0, 0.0, 1e-3)));
      float d = max(-p.z, 0.5), px = d * uPx * 1.6, w = max(iA.w, px);
      p += side * position.y * w;
      p += normalize(-p) * 1.1;                                     // (towards you: a ribbon runs along a beam, not inside it)
      vV = position.y;
      vC = uGroups[int(mod(iB.w, 64.0) + 0.5)] * uK * nightFade(d) * clamp(iA.w / px + 0.45, 0.0, 1.0);
      vS = 0.0; vT = 0.0;
      if (iB.w >= 64.0) { vT = 1.0;                                          // the far traffic: the streaks you see on the motorways at night
        vec3 wd = normalize(iB.xyz - iA.xyz + vec3(1e-4));          // the way it runs (the traffic's way); towards you: head lamps; away: tail lamps
        vC = (dot(dir, -normalize(p)) > 0.0 ? vec3(1.5, 1.3, 1.0) : vec3(1.6, 0.12, 0.08)) * uK * nightFade(d) * smoothstep(90.0, 240.0, d);
        vS = dot(mix(iA.xyz, iB.xyz, position.x).xz, wd.xz) / 34.0 - uTime * 0.62 + iB.w * 0.37;
      }
      gl_Position = projectionMatrix * vec4(p, 1.0);
    }`, /* glsl */`
    varying vec3 vC; varying float vV; varying float vS; varying float vT;
    void main() { float a = 1.0 - abs(vV); a = a * a * 0.5 + smoothstep(0.45, 0.85, a) * 1.1;
      if (vT > 0.5) { float q = fract(vS); a *= smoothstep(0.0, 0.08, q) * (1.0 - smoothstep(0.34, 0.5, q)); }
      gl_FragColor = vec4(vC * a, 1.0); ${OUT} }`);
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.visible = false; mesh.castShadow = mesh.receiveShadow = false; mesh.name = 'night_ribbons';
  return { mesh, U };
}

/** signs: [{ x, y, z, hw, hh, ux, uz, row, color: [r, g, b] }]; atlas: canvas of `rows` lines, white on black */
export function makeSigns(signs, atlas, rows) {
  const n = signs.length, g = quad();
  g.instanceCount = n;
  const A = new Float32Array(n * 4), B = new Float32Array(n * 4), C = new Float32Array(n * 3);
  signs.forEach((s, i) => { A.set([s.x, s.y, s.z, s.hw], i * 4); B.set([s.ux, s.uz, s.hh, s.row], i * 4); C.set(s.color, i * 3); });
  g.setAttribute('iC', new THREE.InstancedBufferAttribute(A, 4));
  g.setAttribute('iU', new THREE.InstancedBufferAttribute(B, 4));
  g.setAttribute('iT', new THREE.InstancedBufferAttribute(C, 3));
  const tex = new THREE.CanvasTexture(atlas);
  tex.colorSpace = THREE.NoColorSpace; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.anisotropy = 4;
  const U = { ...shared(), uAtlas: { value: tex }, uRows: { value: rows } };
  const mat = additive(U, /* glsl */`${FADE}
    attribute vec4 iC, iU; attribute vec3 iT; varying vec3 vC; varying vec2 vUv2; uniform float uRows;
    void main() {
      vec3 w = iC.xyz + vec3(iU.x, 0.0, iU.y) * position.x * iC.w + vec3(0.0, 1.0, 0.0) * position.y * iU.z;
      vec4 mv = modelViewMatrix * vec4(w, 1.0);
      vC = iT * uK * nightFade(-mv.z);
      vUv2 = vec2(position.x * 0.5 + 0.5, (position.y * 0.5 + 0.5 + iU.w) / uRows);
      gl_Position = projectionMatrix * mv;
    }`, /* glsl */`
    uniform sampler2D uAtlas; varying vec3 vC; varying vec2 vUv2;
    void main() { float a = texture2D(uAtlas, vUv2).r; if (a < 0.02) discard; gl_FragColor = vec4(vC * a, 1.0); ${OUT} }`);
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.visible = false; mesh.castShadow = mesh.receiveShadow = false; mesh.name = 'night_signs';
  return { mesh, U, tex };
}
