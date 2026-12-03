// Rest-pose detail shared by every civilian. No maps, extra meshes or per-frame JS.
// Broad folds remain readable on a low-resolution screen; fine creases fade out.
export const CHARACTER_SURFACE_GLSL = `
float csBell(float x, float centre, float width) {
  float t = clamp(1.0 - abs(x - centre) / width, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
vec3 csFabric(vec3 color, vec3 p, float arm, float alongArm, float detail, bool trousers) {
  float ax = abs(p.x);
  float folds;
  if (trousers) {
    float knee = csBell(p.y, 0.51, 0.12);
    float hip = csBell(p.y, 0.89, 0.12);
    folds = sin(p.y * 96.0 + ax * 24.0) * (0.065 * knee + 0.045 * hip);
    // A broad, restrained pressed crease on the front of each leg.
    float crease = csBell(abs(ax - 0.1), 0.0, 0.017) * smoothstep(0.02, 0.07, p.z);
    color *= 1.0 + 0.055 * crease;
  } else {
    float hem = csBell(p.y, 1.075, 0.105);
    float elbow = csBell(alongArm, 0.29, 0.09) * arm;
    float side = smoothstep(0.045, 0.14, ax) * (1.0 - arm);
    folds = sin(p.y * 84.0 + ax * 19.0) * (0.065 * hem + 0.028 * side);
    folds += sin(alongArm * 110.0) * 0.06 * elbow;
    color *= 1.0 - 0.045 * side;
  }
  return color * (1.0 + folds * detail);
}
vec3 csSkin(vec3 color, vec3 p) {
  // Subtle skin colour variation, not painted directional lighting.
  float front = smoothstep(0.025, 0.065, p.z);
  float cheek = csBell(abs(p.x), 0.043, 0.026) * csBell(p.y, 1.602, 0.032) * front;
  color *= vec3(1.0, 1.0 - 0.045 * cheek, 1.0 - 0.065 * cheek);
  float socket = csBell(abs(p.x), 0.031, 0.025) * csBell(p.y, 1.642, 0.016) * front;
  float chin = csBell(p.x, 0.0, 0.042) * csBell(p.y, 1.561, 0.012) * front;
  color *= 1.0 - 0.12 * socket - 0.055 * chin;
  return color;
}
`;
