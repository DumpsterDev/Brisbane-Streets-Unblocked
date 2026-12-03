// Daytime sky from a real CC0 HDRI (Poly Haven "kloofendal_48d_partly_cloudy_puresky": deep blue, scattered cumulus,
// matches the clear-day Brisbane sky in data/REFERENCE.md). Materials owner. See the integration notes at the bottom.
//
//   assets/hdri/kloofendal_48d_partly_cloudy_puresky_1k.hdr  original Poly Haven 1K file -> PMREM environment (lighting)
//   assets/hdri/kloofendal_48d_partly_cloudy_puresky_sky.jpg 4096x2048 background made from the 4K file: sun disk painted
//        out (the game draws its own sun where the DirectionalLight is), lower half replaced by horizon haze,
//        stored as sRGB(linear / SKY.jpgMax). Crisp enough for a full-screen sky (the 2K HDR is visibly soft).
import { DETAIL } from './device.js';
import * as THREE from '../vendor/three/three.module.js';
import { HDRLoader } from '../vendor/addons/loaders/HDRLoader.js';

const HDRI_URL = new URL('../assets/hdri/', import.meta.url).href;
export const SKY = {
  name: 'kloofendal_48d_partly_cloudy_puresky',
  hdr: 'kloofendal_48d_partly_cloudy_puresky_1k.hdr',
  jpg: 'kloofendal_48d_partly_cloudy_puresky_sky.jpg',
  jpgMax: 4.111875,                    // HDR value (file units) that the jpg stores as 1.0
  sunDir: [0.5543, 0.7418, 0.3775],     // HDRI sun, unrotated, three.js equirect convention (47.9 deg elevation)
};
// Mean radiance an up-facing surface sees from the sky (sun excluded) after normalisation. The old procedural sky
// gave 0.36, so this keeps today's exposure while the light becomes directional and less blue.
export const SKY_TARGET_RADIANCE = 0.4;
// The photo sky is physically consistent with the lighting, which makes it read darker than Street View / the old
// procedural sky (REFERENCE.md clear sky ~#77acfd). The VISIBLE sky is brightened by this factor; env capture is not
// (see captureSkyEnv). 2.2 with saturation 1.25 gives the reference clear-sky blue after ACES.
export const SKY_PHOTO_BOOST = 2.2;
const GROUND_ALBEDO = [0.17, 0.16, 0.14];   // lower hemisphere of the env = sunlit grey-brown city ground
const LUM = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
// Same curve as the sky shader: full boost on the darker blue sky, none on bright sun glow / cloud tops.
const visibleBoost = c => THREE.MathUtils.lerp(SKY_PHOTO_BOOST, 1, THREE.MathUtils.smoothstep(LUM(c.r, c.g, c.b), 0.25, 1.2));

/**
 * Loads the HDRI and prepares everything for daytime lighting.
 * @returns {Promise<{
 *   envMap: THREE.Texture,        // PMREM (sun removed, ground below the horizon, normalised) -> scene.environment
 *   skyTexture: THREE.Texture,    // equirect sRGB jpg (EquirectangularReflectionMapping) -> scene.background or makeSkyMaterial
 *   skyIntensity: number,         // scene.backgroundIntensity to use with skyTexture (linear scale, keeps env and sky consistent)
 *   sunDirHint: THREE.Vector3,    // where the HDRI's sun is (unrotated). Use yawFor() to line it up with the game sun
 *   sunElevation: number,         // radians
 *   sunIntensity: number,         // DirectionalLight intensity that matches this sky's sun/sky ratio (physically ~4.2)
 *   horizonColor: THREE.Color,    // linear, visible sky at 0-4 deg elevation (with the photoBoost curve): the daytime fog colour
 *   zenithColor: THREE.Color,     // linear, visible (with the photoBoost curve)
 *   horizonColorPhysical: THREE.Color, // linear, as lit (no boost)
 *   norm: number,                 // scale applied to the HDR file values
 *   yawFor: (sunDir: THREE.Vector3) => number, // rotation about +Y that puts the HDRI sun at sunDir's azimuth
 *   dispose: () => void,
 * }>}
 */
export async function loadSkyHDRI(renderer, opts = {}) {
  const [hdr, jpg] = await Promise.all([
    new HDRLoader().setDataType(THREE.FloatType).loadAsync(HDRI_URL + SKY.hdr),
    new THREE.TextureLoader().loadAsync(HDRI_URL + SKY.jpg),
  ]);
  const S = prepareSkyData(hdr.image.width, hdr.image.height, hdr.image.data, opts.skyRadiance ?? SKY_TARGET_RADIANCE);
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  hdr.needsUpdate = true;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromEquirectangular(hdr);
  pmrem.dispose();
  hdr.dispose();
  hdr.image.data = null; // 8 MB of floats no longer needed

  if (DETAIL.sky < (jpg.image?.width || 0)) {          // (phones: a 4096 x 2048 sky is 45 MB with its mips; 1024 wide on an iPhone)
    const img = jpg.image, k = DETAIL.sky / img.width, c = document.createElement('canvas');
    c.width = DETAIL.sky; c.height = Math.round(img.height * k);
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
    jpg.image = c; jpg.generateMipmaps = false; jpg.minFilter = THREE.LinearFilter;
  }
  jpg.colorSpace = THREE.SRGBColorSpace;
  jpg.mapping = THREE.EquirectangularReflectionMapping;
  jpg.anisotropy = 4;
  jpg.name = SKY.jpg;

  const sun = S.sun, hint = new THREE.Vector3(...SKY.sunDir).normalize();
  if (hint.angleTo(sun) > THREE.MathUtils.degToRad(3)) console.warn('[envmap] HDRI sun differs from SKY.sunDir', sun, hint);
  return {
    envMap: envRT.texture,
    skyTexture: jpg,
    skyIntensity: SKY.jpgMax * S.norm,
    sunDirHint: sun,
    sunElevation: S.sunElevation,
    sunIntensity: S.sunIntensity,
    horizonColor: S.horizonColor.clone().multiplyScalar(visibleBoost(S.horizonColor)),
    zenithColor: S.zenithColor.clone().multiplyScalar(visibleBoost(S.zenithColor)),
    horizonColorPhysical: S.horizonColor,
    norm: S.norm,
    yawFor: sunDir => Math.atan2(sunDir.x, sunDir.z) - Math.atan2(sun.x, sun.z),
    dispose() { envRT.dispose(); jpg.dispose(); },
  };
}

/**
 * Pure analysis of an equirect RGBA float image (row 0 = zenith, three.js convention). Finds the sun, paints it out
 * (clamped to the 6-9 deg ring median), measures sun / sky irradiance on an up-facing plane, writes a Lambertian ground
 * into the lower hemisphere and scales everything so the sky's mean up-facing radiance = target. Mutates `d`.
 * Exported so tools can check it in Node without WebGL.
 */
export function prepareSkyData(W, H, d, target = SKY_TARGET_RADIANCE) {
  const el = new Float32Array(H), cosEl = new Float32Array(H), sinEl = new Float32Array(H);
  const cphi = new Float32Array(W), sphi = new Float32Array(W);
  for (let r = 0; r < H; r++) { el[r] = (0.5 - (r + 0.5) / H) * Math.PI; cosEl[r] = Math.cos(el[r]); sinEl[r] = Math.sin(el[r]); }
  for (let c = 0; c < W; c++) { const p = ((c + 0.5) / W - 0.5) * 2 * Math.PI; cphi[c] = Math.cos(p); sphi[c] = Math.sin(p); }
  const lumAt = i => LUM(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);

  // 1. the sun = brightest pixel
  let best = -1, bi = 0;
  for (let i = 0; i < W * H; i++) { const l = lumAt(i); if (l > best) { best = l; bi = i; } }
  const sr = Math.floor(bi / W), sc = bi % W;
  const sun = new THREE.Vector3(cosEl[sr] * cphi[sc], sinEl[sr], cosEl[sr] * sphi[sc]).normalize();
  const cosA = (r, c) => cosEl[r] * cphi[c] * sun.x + sinEl[r] * sun.y + cosEl[r] * sphi[c] * sun.z;

  // 2. paint the sun out of the env (the DirectionalLight provides it): clamp everything within 6 deg of it
  //    to the median of the 6-9 deg ring, and measure how much energy that removed.
  const c6 = Math.cos(THREE.MathUtils.degToRad(6)), c9 = Math.cos(THREE.MathUtils.degToRad(9));
  const ring = [];
  for (let r = 0; r < (H >> 1); r++) for (let c = 0; c < W; c++) { const ca = cosA(r, c); if (ca < c6 && ca > c9) ring.push(lumAt(r * W + c)); }
  ring.sort((a, b) => a - b);
  const cap = ring.length ? ring[ring.length >> 1] : 1;
  const dOmega = (2 * Math.PI / W) * (Math.PI / H);
  let eSun = 0, eSky = 0;
  for (let r = 0; r < (H >> 1); r++) {
    const w = dOmega * cosEl[r] * Math.max(0, sinEl[r]); // solid angle * cos(theta) for an up-facing plane
    for (let c = 0; c < W; c++) {
      const i = r * W + c, l = lumAt(i);
      if (l > cap && cosA(r, c) > c6) {
        const k = cap / l;
        eSun += (l - cap) * w;
        d[i * 4] *= k; d[i * 4 + 1] *= k; d[i * 4 + 2] *= k;
      }
      eSky += lumAt(i) * w;
    }
  }
  // 3. normalise so the sky gives `target` mean radiance on an up-facing surface
  const norm = (target * Math.PI) / Math.max(eSky, 1e-6);
  const sunElevation = Math.asin(THREE.MathUtils.clamp(sun.y, -1, 1));
  const sunIntensity = (eSun * norm) / Math.max(0.2, Math.sin(sunElevation));

  // 4. horizon / zenith colours (before the ground is written)
  const avgRows = (r0, r1) => {
    const s = [0, 0, 0]; let n = 0;
    for (let r = r0; r < r1; r++) for (let c = 0; c < W; c++) { const i = (r * W + c) * 4; s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; n++; }
    return new THREE.Color(s[0] / n * norm, s[1] / n * norm, s[2] / n * norm);
  };
  const rowOfEl = e => Math.round((0.5 - e / Math.PI) * H - 0.5);
  const horizonColor = avgRows(rowOfEl(THREE.MathUtils.degToRad(4)), rowOfEl(0));
  const zenithColor = avgRows(0, Math.max(1, Math.round(H / 64)));

  // 5. lower hemisphere = Lambertian ground lit by this sun + sky, blended in over 4 deg below the horizon
  const eTot = (eSun + eSky) / Math.PI;
  const gnd = GROUND_ALBEDO.map(a => a * eTot);
  const hr = rowOfEl(0.001);
  for (let r = H >> 1; r < H; r++) {
    const t = THREE.MathUtils.smoothstep(-el[r], 0, THREE.MathUtils.degToRad(4));
    for (let c = 0; c < W; c++) {
      const i = (r * W + c) * 4, h = (hr * W + c) * 4;
      for (let k = 0; k < 3; k++) d[i + k] = d[h + k] * (1 - t) + gnd[k] * t;
    }
  }
  for (let i = 0; i < W * H; i++) { d[i * 4] *= norm; d[i * 4 + 1] *= norm; d[i * 4 + 2] *= norm; }
  return { sun, norm, sunElevation, sunIntensity, horizonColor, zenithColor, eSun, eSky, cap };
}

/**
 * Drop-in replacement for main.js's procedural sky ShaderMaterial. Same uniforms (sunDir, night, dusk) and the same
 * dusk/night look; in daytime it cross-fades to the HDRI photo sky and draws the game's own sun disk on top.
 *   sky.material = makeSkyMaterial(hdriResult, sunDir)   (and the same material on the envScene sphere)
 * Extra uniforms: hdriYaw (radians, = hdriResult.yawFor(sunDir)), hdriAmount (0 = old sky), hdriSat, sunDisk,
 * photoBoost (visible-sky brightness, default SKY_PHOTO_BOOST; captureSkyEnv sets it to 1 while capturing).
 */
export function makeSkyMaterial(sky, sunDir, opts = {}) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      sunDir: { value: sunDir }, night: { value: 0 }, dusk: { value: 0 },
      hdri: { value: sky.skyTexture }, hdriIntensity: { value: sky.skyIntensity },
      hdriYaw: { value: 0 }, hdriAmount: { value: 1 }, hdriSat: { value: opts.saturation ?? 1.25 }, sunDisk: { value: 1 },
      photoBoost: { value: opts.photoBoost ?? SKY_PHOTO_BOOST },
    },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.); gl_Position = p.xyww; }',
    fragmentShader: /* glsl */`
      uniform vec3 sunDir; uniform float night; uniform float dusk;
      uniform sampler2D hdri; uniform float hdriIntensity; uniform float hdriYaw; uniform float hdriAmount; uniform float hdriSat; uniform float sunDisk; uniform float photoBoost;
      varying vec3 vDir;
      vec3 photoSky(vec3 d) {
        float c = cos(hdriYaw), s = sin(hdriYaw);
        vec3 r = vec3(c * d.x - s * d.z, d.y, s * d.x + c * d.z);      // rotate the lookup by -yaw => sky turns by +yaw
        float u = atan(r.z, r.x) * 0.15915494 + 0.5;
        float v = asin(clamp(r.y, -1.0, 1.0)) * 0.31830989 + 0.5;
        // seam-safe mip selection: u wraps 1 -> 0 at atan's branch cut
        float u2 = fract(u + 0.5);
        vec2 gx = vec2(dFdx(u), dFdx(v)), gy = vec2(dFdy(u), dFdy(v));
        float ux2 = dFdx(u2), uy2 = dFdy(u2);
        if (abs(ux2) < abs(gx.x)) gx.x = ux2;
        if (abs(uy2) < abs(gy.x)) gy.x = uy2;
        vec3 col = textureGrad(hdri, vec2(u, v), gx, gy).rgb * hdriIntensity;
        float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        // lift the blue sky, not the already-bright sun glow / lit cloud tops (those would clip to white)
        col *= mix(photoBoost, 1.0, smoothstep(0.25, 1.2, l));
        l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        return max(mix(vec3(l), col, hdriSat), 0.0);
      }
      void main() {
        vec3 d = normalize(vDir); float h = max(d.y, 0.0);
        // --- procedural sky (unchanged from main.js; used at dusk / night and while the HDRI fades) ---
        vec3 zen = vec3(0.19,0.47,0.86), hor = vec3(0.80,0.88,0.94);
        vec3 col = mix(hor, zen, pow(h, 0.5));
        // (a city's night sky: not black - a warm brown glow off the streets low down, deep navy overhead, and a moon: as main.js's)
        vec3 ncol = mix(vec3(0.21,0.17,0.19), mix(vec3(0.105,0.125,0.235), vec3(0.04,0.065,0.15), smoothstep(0.08, 0.55, h)), smoothstep(0.0, 0.14, h));   // (a deep navy over a warm line of city glow: Brisbane's night photos, the owner 2026-11-07)
        float md = dot(d, normalize(vec3(-0.3, 0.7, 0.4))); ncol += vec3(0.9, 0.92, 0.85) * smoothstep(0.99975, 0.9999, md) + vec3(0.1, 0.11, 0.12) * pow(max(md, 0.0), 180.0);
        col = mix(col, ncol, night);
        float toward = max(0.0, dot(normalize(d.xz + 1e-4), normalize(sunDir.xz + 1e-4)));
        col = mix(col, vec3(1.0,0.52,0.28), dusk * pow(1.0 - h, 5.0) * (0.35 + 0.65 * toward));
        float s = max(dot(d, sunDir), 0.0);
        if (sunDir.y > -0.05) col += (vec3(1.0,0.9,0.7) * pow(s, 700.0) * 2.5 + vec3(1.0,0.8,0.6) * pow(s, 10.0) * 0.22) * (1.0 - night) * sunDisk;
        if (d.y < 0.0) col = mix(hor * 0.93, vec3(0.21,0.17,0.19), night);
        vec3 lin = pow(col, vec3(2.2)) * 1.15;
        // --- photo sky by day ---
        float nd = 1.0 - night;
        float day = hdriAmount * nd * nd * nd * (1.0 - dusk);    // gone by the time the sun is ~1 deg up (dusk = 1); and a daylight photo sky never lingers after sunset, over a lit city (2026-11-05)
        if (day > 0.001) {
          vec3 ph = photoSky(d);
          if (sunDir.y > -0.05) ph += (vec3(1.0,0.96,0.88) * pow(s, 1500.0) * 60.0 + vec3(1.0,0.88,0.7) * pow(s, 24.0) * 0.6) * sunDisk;
          lin = mix(lin, ph, day);
        }
        gl_FragColor = vec4(lin, 1.0);
        // no-ops inside the EffectComposer / PMREM render targets (three only tone-maps the final screen output);
        // they make the sky correct if it is ever rendered straight to the canvas.
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * pmrem.fromScene() for an env scene that contains the makeSkyMaterial() sky: captures the photo sky WITHOUT the
 * visible-sky photoBoost, so image-based lighting stays at SKY_TARGET_RADIANCE. Returns the WebGLRenderTarget.
 */
export function captureSkyEnv(pmrem, envScene, skyMaterial, sigma = 0.015, near = 0.1, far = 500) {
  const u = skyMaterial.uniforms && skyMaterial.uniforms.photoBoost;
  const keep = u ? u.value : 1;
  if (u) u.value = 1;
  const rt = pmrem.fromScene(envScene, sigma, near, far);
  if (u) u.value = keep;
  return rt;
}

/* ------------------------------------------------------------------------------------------------------------------
INTEGRATION (main.js, integrator owns it). Recommended path, keeps the existing day/night code working:

  import { loadSkyHDRI, makeSkyMaterial, captureSkyEnv } from './envmap.js';
  import { materialsReady } from './kit.js';
  const hdri = await loadSkyHDRI(renderer);                   // 0.3-1 s (1.8 MB fetch, 4K jpg decode, 60 ms analysis, PMREM):
                                                              // start it in parallel with loadAssets(), await both
  sky.material = makeSkyMaterial(hdri, sunDir);               // same uniforms as before: sunDir / night / dusk
  envScene.children[0].material = sky.material;               // the env sphere must use the new material too
  for (const c of clouds) c.visible = false;                  // the HDRI has real cumulus; sprite clouds only at dusk/night if wanted
  DAY.fog.copy(hdri.horizonColor);                            // fog = HDRI horizon, so far buildings melt into the sky
  await materialsReady();                                     // photo textures (15 MB) finish streaming; avoids pop-in

  // every frame (or in updateDayNight): turn the photo sky so its sun glow sits on the game sun's azimuth.
  // The game clock runs 10 min/min, so this is ~2.5 deg of slow cloud drift per real minute.
  sky.material.uniforms.hdriYaw.value = hdri.yawFor(sunDir);
  // updateEnv(): replace  pmrem.fromScene(envScene, 0.015, 0.1, 500)  with  captureSkyEnv(pmrem, envScene, sky.material)
  // (same thing, minus the visible-sky brightness boost). It captures the photo sky by day and blends to the
  // procedural dusk / night sky automatically. Add Math.round(yaw * 8) to its cache key so it refreshes as the sky turns.

  Lighting balance by day with the photo env (Lambert AND Standard materials in r186 both take IBL from scene.environment):
    hemi.intensity  ~0.3 (was 1.25; the env now carries the sky light, hemi would double it)
    sun.intensity   ~3.2 (hdri.sunIntensity is ~4.2 = the physical sun/sky ratio of this photo; 3-3.5 keeps shadows readable)
    exposure        0.85 as now; tune after a side-by-side with data/reference/*.jpg
  Keep hemi at its current values for dusk / night.

Alternative (static daytime env, crisper IBL than fromScene): scene.environment = hdri.envMap;
  scene.environmentRotation.y = hdri.yawFor(sunDir); switch back to the procedural fromScene env when night/dusk > ~0.3.
Alternative (no custom shader): scene.background = hdri.skyTexture; scene.backgroundIntensity = hdri.skyIntensity * 1.7;
  scene.backgroundRotation.y = hdri.yawFor(sunDir); hide the sky sphere by day. (No game sun disk, no dusk blend,
  and a flat 1.7 instead of the shader's boost curve.)

Checked in headless Chrome (r186, ANGLE D3D11): no shader errors, 41/41 textures load, the old grid game still boots.
Re-run the file/HDRI checks with:  node assets/textures/verify.mjs
------------------------------------------------------------------------------------------------------------------ */
