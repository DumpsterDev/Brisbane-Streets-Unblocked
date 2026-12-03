// Calories Guy (2026-10-28, the owner): a fitness influencer at a street table piled with parody fast food and two
// stacks of donuts, beside Kebabulous on Albert St (the walk-in kebab shop: src/kebabroom.js, src/characters2026_world.js).
// Online (2026-10-29, pt-content) he is one person for everyone in the room, on the online contract (src/sim/netkinds.js
// character:calorie_guy, prop:calorie_table, character:calorie_fans): sat at his table he is computed on every screen
// from the room's clock (D: src/sim/calorie.js yapSchedule - the same lines at the same moments, said at each screen's
// own copy of him, mouth and hands going); whoever sets him off (walks into the shop, punches him) leases him (src/sim/
// named.js: PEOPLE DETACH with his named id - the room grants the first) and that game runs him exactly as solo, relayed
// as the NPC kind 'calorie' - the others draw the relay on their own copy of him (never a second one), saying the lines
// the record's state byte names (src/sim/calorie.js leaseLine); back in his chair, RETIRE and he is everyone's again.
// His spot online is pinned (CAL_SPOT: the same on a phone's bake and a desktop's, and the room has his table's collider).
//   - sat at his table, yapping to the street and the phones filming him (data/reactions.json calorie_yap: calories as
//     donuts, "track your calories and your protein", "have a good day!"), his hands going as he talks (the gesture
//     clips over the Sit loop), his mouth moving with the voice (src/agentlink.js talking faces: h.mouthAt);
//   - a few fans stand round the table filming him upright on their phones (people.js Human.film) and turn to follow him;
//     now and then one of them pipes up (calorie_fans, their own crowd voices);
//   - you walk into the kebab shop: he jumps up (calorie_up), comes in after you and follows you about lecturing you on
//     what's in a kebab (calorie_chase), never quite on top of you; leave his zone (CAL.zone m round his table), get in
//     a car or on a scooter and he gives up (calorie_giveup) and walks back the way he came to sit down again;
//   - punch him and he shoves you once, hard - knocked metres like a car hit (ctx.knock: main.js hurtPlayer 'car') -
//     "Don't hit me bro, I just want you to get your calories right!" (calorie_hit). He never goes down.
// His body: the owner's scan (tools/make_calorie_guy.py -> assets/calorie_guy.glb, 16k triangles, one 1024 px colour
// + normal map, phone tiers .1k / .512) skinned to the game's own skeleton, so a person from the rig (Human) wears it:
// the rig's BodyMerged takes his geometry (its joints remapped to the rig's bone order by name) and his material, and
// everything else the person wears is hidden. Every clip (Sit, Walk, Run, the gestures, Shove) is the game's own.
// Memory / performance: the model loads once, when you first come within CAL.load m (one 1.1 MB file, 0.6 MB in Lite);
// its geometry and material are shared (assets.js markShared) and stay. Bodies (him + the fans: 1 + CAL.fans rigs,
// counted by the rig budget - src/population.js owner 'calorie') are made within CAL.make m and let go (Human.dispose)
// past CAL.drop m; the table is one merged mesh, one material (vertex colours + a small label canvas), hidden past
// CAL.show m. Nothing is allocated per frame. Measured (tools/perf/drawcalls.mjs --scenarios calorie, desktop high):
// in view, him 1 draw call, the table 1, the 5 fans ~19 (bodies, hair, phones) - ~21 in all; phones get 3 fans.
import * as THREE from '../vendor/three/three.module.js';
import { gltfLoader } from './gltf.js';
import { markShared } from './assets.js';
import { Reactions } from './reactions.js';
import { PRIO as SPEECH } from './speech.js';
import { standOk } from './characters2026_world.js';
import { seatPose } from './people.js';
import { crowdLook } from './crowdlook.js';
import { fingersOff } from './fingers.js';
import { CAL_SPOT, CAL_SCHED, TALK_TIME, tableRing, TABLE_COL, talkSecs as talkSecs0, TIP_SHARE as TIP_SHARE0, tipLines as tipLines0, yapAt, leaseLine, encodeCalState, decodeCalState, calHash, calRng } from './sim/calorie.js';
import { NAMED, NAMED_WHY, namedId } from './sim/named.js';
import { MSG_PEOPLE, NPC_MOVES, moveFlags } from './sim/net.js';
import { PEOPLE_OP, writePeopleParams } from './sim/peoplenet.js';
import { followRelay } from './multiplayer/namedlease.js';

export const CAL = {
  load: 220, make: 110, drop: 170, show: 170,   // m from you: the model fetched / bodies made / let go / the table drawn
  zone: 26,                // m round his table: he follows you while you're in it
  run: 4.6, jog: 2.6, keep: 1.7,   // m/s running after you / closing in; m: how close he stands to lecture you
  yapGap: [0.2, 0.45], yapR: 30,   // s from the end of one of his lines at the table to the next: he talks on, line after line, while you're within yapR m (the owner: "no awkward gaps")
  chaseEvery: [3.4, 5],            // s between his lines on your heels
  fanEvery: [18, 32], fanR: 22,    // s between a fan's line, while you're within fanR m
  fans: 5, fansLite: 3,
  punchR: 1.7, shoveR: 2.6, dmg: 14,
  name: 'Calories Guy', voice: 'calories_guy',
};
// ------------------------------------------------------------------ talking with his hands (pure: tools/test_calorieguy.mjs)
// The owner: "when the guy speaks he moves his hands ... a lot of animation of people talking ... don't make it boring".
// Each line gets a plan of gestures from its own words, in the order they come (the game's body-language clips, people.js
// GESTURES, over the upper body; '~M' = the other hand), spread over how long it takes to say; the gaps are filled so his
// hands never stop. At play each one waits for a loud syllable (the voice's loudness, the same as his mouth: Voices.mouth)
// and leans him in a touch (Human.bump). Running after you: only pointing and beckoning, the arms keep running.
const TALK = {
  ...TALK_TIME,                // s = lead + rate x characters: fitted to his 91 takes as they play (src/sim/calorie.js)
  gap: 0.62, fill: 1.2,        // s: at least this between two gestures; a gap longer than fill gets a filler
  speed: [1.15, 1.55],         // clip time scale: quick, punchy
  beat: 0.3, late: 0.4,        // loudness that counts as a stressed syllable; s a gesture may wait for one
  lean: 0.16,                  // Human.bump strength of the lean-in
};
const WORDS = [
  [/\bhave a good day\b/, ['Wave', 'ThumbsUp']],
  [/\bhope that helps\b/, ['ThumbsUp']],
  [/\bdo(ugh)?nuts?\b/, ['Point']],                                 // (at the donuts on the table: they're in front of him)
  [/\bprotein|gains|muscle|scoops?\b/, ['FistShake']],              // (a pump)
  [/^anyways?\b/, ['Dismiss']],
  [/\bmind blown|wild|identical|same thing\b/, ['HandsUp']],
  [/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|fifteen|twenty|thirty|hundred)\b/, ['Shrug', 'HandsUp']],
  [/\bcalories?|track(ing)?|log|count|numbers?|maths|app\b/, ['Point']],
  [/\bbro|legends|guys|brisbane\b/, ['Beckon']],
  [/\bha!?$|\blaugh/, ['Laugh']],
  [/\bsorry|whoa|easy\b/, ['HandsUp']],
  [/\?$/, ['Shrug']],
];
// His catchphrase round one of his tips (the owner, 2026-10-28): "Anyways, what worked for me... <tip> Hope that helps!",
// TIP_SHARE of the times he says one of the tips that have it (data/reactions.json calorie_tip; the recording is his
// own takes joined, tools/calorie_guy/tip_combos.py).
export const TIP_SHARE = TIP_SHARE0;   // (src/sim/calorie.js: the online schedule picks with the same share)
const FAN_WAIT = 2.5;   // s he waits at most for a fan who pipes up between two of his lines (the owner: half a second is fine, three is too long)
/** tip -> its catchphrase line, from the calorie_tip lines (src/sim/calorie.js) */
export const tipLines = tipLines0;
const NUMBERS = WORDS.findIndex(([rx]) => rx.source.includes('twelve'));
const FILL = ['Shrug', 'Point', 'Beckon', 'Dismiss', 'Shrug', 'Point', 'Clap', 'ThumbsUp'];
const RUNNING = new Set(['Point', 'Beckon']);
/** how long he takes to say `text` (s) (src/sim/calorie.js: the online schedule lays his lines out by it) */
export const talkSecs = talkSecs0;
/** the gestures for one line: [{ at (s into it), clip ('Point', 'Shrug~M'...) }], in order, TALK.gap apart, no gap over TALK.fill */
export function talkPlan(text, secs = talkSecs(text), rnd = Math.random) {
  const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean), n = words.length || 1;
  const out = [];
  let left = rnd() < 0.5;
  // (two too close together: the more telling one stays - WORDS is in that order - and the later one moves up to make room)
  const put = (at, clip, prio) => {
    const last = out[out.length - 1];
    if (last && at - last.at < TALK.gap) {
      if (prio >= last.prio) at = last.at + TALK.gap;
      else if (out.length < 2 || last.at - out[out.length - 2].at >= TALK.gap * 2) { out.pop(); at = Math.max(at, (out[out.length - 1]?.at ?? -9) + TALK.gap); }
      else at = last.at + TALK.gap;
    }
    if (at > secs - 0.3) return;
    left = !left;
    out.push({ at, prio, clip: clip + (left && clip !== 'Clap' && clip !== 'Laugh' ? '~M' : '') });
  };
  let nth = 0;
  for (let i = 0; i < words.length; i++) {
    const at = 0.1 + (secs - 0.4) * i / n, w = words[i], tail = words.slice(i, i + 4).join(' ');
    for (let r = 0; r < WORDS.length; r++) {
      const [rx, clips] = WORDS[r];
      if (!rx.test(rx.source.includes(' ') ? tail : w)) continue;
      if (clips.length > 1 && r === NUMBERS) put(at, clips[nth++ % clips.length], r);   // (numbers: one gesture each, in turn)
      else clips.forEach((c, k) => put(at + k * TALK.gap, c, r));
      if (rx.source.includes(' ')) i += 3;                                              // (a phrase: its words are used)
      break;
    }
  }
  // fill the gaps (and the start): his hands never stop for long
  const filled = [];
  let t = 0.1, fi = Math.floor(rnd() * FILL.length);
  for (const g of [...out, { at: secs - 0.35, end: true }]) {
    while (g.at - t > TALK.fill) { t += TALK.fill * (0.75 + rnd() * 0.25); filled.push({ at: t, clip: FILL[fi++ % FILL.length] + (rnd() < 0.5 ? '~M' : ''), filler: true }); }
    if (!g.end) { filled.push(g); t = g.at; }
  }
  if (!filled.length || filled[0].at > 0.6) filled.unshift({ at: 0.1, clip: FILL[fi % FILL.length], filler: true });
  return filled;
}
const TALK_CLIPS = { calorie_hit: 'HandsUp' };   // (the first thing his hands do on these lines, before the plan)
const angTo = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const pickIn = ([a, b]) => a + Math.random() * (b - a);

// ------------------------------------------------------------------ where (pure: tools/test_calorieguy.mjs)
/** the shop front's frame (the walk-in shop's wall: { x, z, nx, nz } with n out to the street): a along the front, b out */
export function frontPt(wall, a, b) { return { x: wall.x + wall.nz * a + wall.nx * b, z: wall.z - wall.nx * a + wall.nz * b }; }
export function frontLocal(wall, x, z) { const dx = x - wall.x, dz = z - wall.z; return { a: dx * wall.nz - dz * wall.nx, b: dx * wall.nx + dz * wall.nz }; }
/** is (x, z) inside the walk-in shop (room: { wall, w, d })? */
export function inShop(room, x, z) {
  if (!room?.wall) return false;
  const { a, b } = frontLocal(room.wall, x, z);
  return b < -0.3 && b > -room.d && Math.abs(a) < room.w / 2;
}
/** his chair, his table and the fans' spots on the footpath beside the shop's door: the first side and distance along
 *  the front where the chair, the table and at least 3 fans fit (env: { W, col, decor } as standOk takes it) ->
 *  { chair: { x, z }, table: { x, z }, heading (he faces the street), fans: [{ x, z, heading }], stand: { x, z },
 *  door: {in, out} } | null */
export function planTable(env, room, { fans = CAL.fans, ok = standOk } = {}) {
  if (!room?.wall) return null;
  const W = room.wall, heading = Math.atan2(W.nx, W.nz);
  for (const off of [0.9, 1.4, 2.0, 2.7, 3.5]) {
    for (const side of [1, -1]) {
      const a = side * (room.w / 2 + off + 0.65);
      const chair = frontPt(W, a, 0.62), table = frontPt(W, a, 1.24);
      const ends = [frontPt(W, a - 0.5, 1.24), frontPt(W, a + 0.5, 1.24)];
      if (!ok(env, chair.x, chair.z, 0.3) || !ok(env, table.x, table.z, 0.42) || !ends.every(e => ok(env, e.x, e.z, 0.28))) continue;
      const spots = [];
      for (const deg of [0, -38, 38, -72, 72, -100, 100]) {
        if (spots.length >= fans) break;
        const t = heading + deg * Math.PI / 180, r = Math.abs(deg) > 80 ? 1.5 : 1.75;
        const x = table.x + Math.sin(t) * r, z = table.z + Math.cos(t) * r;
        if (frontLocal(W, x, z).b < 0.35 || !ok(env, x, z, 0.32)) continue;
        if (spots.some(s => Math.hypot(s.x - x, s.z - z) < 0.75)) continue;
        spots.push({ x, z, heading: Math.atan2(chair.x - x, chair.z - z) });
      }
      if (spots.length < Math.min(3, fans)) continue;
      // stand: where he steps to out of his chair, past the table's end on the door's side
      return { chair, table, heading, a, fans: spots, stand: frontPt(W, a - side * 0.85, 0.55), door: { out: frontPt(W, 0, 1.0), in: frontPt(W, 0, -0.7) } };
    }
  }
  return null;
}

// ------------------------------------------------------------------ the table (one mesh: vertex colours + a label canvas)
const LABEL = { w: 512, h: 256, cells: { donut: [0, 0, 256, 96], chicken: [256, 0, 256, 96], fries: [0, 96, 256, 96], fizz: [256, 96, 256, 96] }, white: [0.5, 0.12] };
function labelCanvas() {
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = LABEL.w; cv.height = LABEL.h;
  const g = cv.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, LABEL.w, LABEL.h);
  const cell = (k, bg, fg, text, sub, font = 'bold 46px Arial Black, Impact, sans-serif') => {
    const [x, y, w, h] = LABEL.cells[k];
    g.fillStyle = bg; g.fillRect(x, y, w, h);
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = font;
    g.fillText(text, x + w / 2, y + h * (sub ? 0.4 : 0.5), w - 16);
    if (sub) { g.font = 'bold 20px Arial, sans-serif'; g.fillText(sub, x + w / 2, y + h * 0.8, w - 16); }
  };
  // parody brands only (CLAUDE.md: no real names or logos; tools/test_brands.mjs)
  cell('donut', '#f6a9c8', '#6b3416', 'GLAZE DAZE', 'DONUTS · EST. 1999');
  cell('chicken', '#c8202a', '#ffffff', "CLUCKIN' GOOD", 'FRIED CHICKEN', 'bold 38px Arial Black, Impact, sans-serif');
  cell('fries', '#c8202a', '#ffd23f', 'FRY HARD', 'HOT CHIPS');
  cell('fizz', '#ffffff', '#1f4fa8', 'FIZZLE', 'COLA · LARGE');
  return cv;
}
/** the table, his chair and the food as one BufferGeometry (position, normal, color, uv), table-local metres: origin
 *  at the table top's centre on the ground, +z towards the street (away from him), his chair at z = -0.62 */
export function tableGeometry() {
  const parts = [];
  const add = (g, hex, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1, label = null, shade = null } = {}) => {
    g = g.index ? g.toNonIndexed() : g;
    if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
    if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    const n = g.attributes.position.count, col = new Float32Array(n * 3), c = new THREE.Color(hex), t = new THREE.Color();
    const P = g.attributes.position.array;
    for (let i = 0; i < n; i++) {
      t.copy(c); if (shade) shade(t, P[i * 3] - x, P[i * 3 + 1] - y, P[i * 3 + 2] - z, i);
      col[i * 3] = t.r; col[i * 3 + 1] = t.g; col[i * 3 + 2] = t.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const uv = g.attributes.uv || new THREE.BufferAttribute(new Float32Array(n * 2), 2), U = uv.array;
    if (label) {
      const [cx, cy, cw, ch] = LABEL.cells[label], u0 = cx / LABEL.w, u1 = (cx + cw) / LABEL.w, v0 = 1 - (cy + ch) / LABEL.h, v1 = 1 - cy / LABEL.h;
      for (let i = 0; i < n; i++) { U[i * 2] = u0 + U[i * 2] * (u1 - u0); U[i * 2 + 1] = v0 + U[i * 2 + 1] * (v1 - v0); }
    } else for (let i = 0; i < n; i++) { U[i * 2] = LABEL.white[0]; U[i * 2 + 1] = LABEL.white[1]; }
    g.setAttribute('uv', uv);
    parts.push(g);
  };
  const TOP = 0.755;
  // the table: a white plastic trestle top on grey legs; his chair: a white plastic outdoor chair (people.js SEATS.chair)
  add(new THREE.BoxGeometry(1.25, 0.035, 0.72), 0xefefea, { y: 0.74 });
  for (const sx of [-0.56, 0.56]) for (const sz of [-0.3, 0.3]) add(new THREE.CylinderGeometry(0.018, 0.018, 0.72, 6), 0x8d9196, { x: sx, y: 0.36, z: sz });
  const CZ = -0.62;
  add(new THREE.BoxGeometry(0.46, 0.035, 0.44), 0xf4f4f2, { y: 0.45, z: CZ });
  add(new THREE.BoxGeometry(0.46, 0.36, 0.03), 0xf4f4f2, { y: 0.68, z: CZ - 0.21, rx: -0.12 });
  for (const sx of [-0.2, 0.2]) for (const sz of [-0.19, 0.19]) add(new THREE.CylinderGeometry(0.016, 0.014, 0.45, 6), 0xe6e6e2, { x: sx, y: 0.225, z: CZ + sz });
  // two stacks of ten glazed ring donuts (the photos: dough underneath, the glaze shiny on top; a pink one to finish)
  const donut = new THREE.TorusGeometry(0.052, 0.024, 6, 12).rotateX(Math.PI / 2);
  for (const [sx, sz, n] of [[-0.42, 0.04, 10], [0.43, 0.02, 10]]) {
    for (let k = 0; k < n; k++) {
      const top = k === n - 1 && sx < 0, wob = (k * 37 % 7) / 7 - 0.5;
      add(donut.clone(), top ? 0xf28fb7 : 0xd9984f, { x: sx + wob * 0.012, y: TOP + 0.03 + 0.024 + k * 0.047, z: sz + ((k * 53) % 5 - 2) * 0.004, ry: k * 0.7,
        shade: (c, px, py) => { if (py < -0.004) c.setHex(0xb8702f); else if (!top) c.offsetHSL(0, 0, 0.06 * Math.sin(k * 2.1)); } });
    }
  }
  add(new THREE.BoxGeometry(0.3, 0.03, 0.3), 0xf6a9c8, { x: -0.42, y: TOP + 0.015, z: 0.04 });          // the box under one stack
  add(new THREE.PlaneGeometry(0.28, 0.03), 0xffffff, { x: -0.42, y: TOP + 0.015, z: 0.191, label: 'donut' });
  // burgers on their paper: bun, lettuce, cheese, patty, bun
  for (const [bx, bz, r] of [[-0.14, -0.13, 0.3], [0.13, -0.1, -0.5]]) {
    add(new THREE.PlaneGeometry(0.2, 0.2).rotateX(-Math.PI / 2), 0xece2c8, { x: bx, y: TOP + 0.002, z: bz, ry: r });
    let y = TOP + 0.004;
    const layer = (g, hex, h) => { add(g, hex, { x: bx, y: y + h / 2, z: bz, ry: r }); y += h; };
    layer(new THREE.CylinderGeometry(0.058, 0.054, 0.022, 14), 0xc98a3e, 0.022);
    layer(new THREE.CylinderGeometry(0.063, 0.062, 0.02, 14), 0x4e2a14, 0.02);
    layer(new THREE.BoxGeometry(0.112, 0.004, 0.112).rotateY(Math.PI / 4), 0xf2b630, 0.004);
    layer(new THREE.CylinderGeometry(0.067, 0.067, 0.006, 14), 0x5aa03a, 0.006);
    add(new THREE.SphereGeometry(0.059, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2), 0xd0913f, { x: bx, y, z: bz, sy: 0.62, ry: r });
  }
  // a red carton of hot chips
  add(new THREE.CylinderGeometry(0.062, 0.045, 0.1, 4, 1).rotateY(Math.PI / 4), 0xc8202a, { x: -0.06, y: TOP + 0.05, z: 0.19, sz: 0.55 });
  add(new THREE.PlaneGeometry(0.088, 0.05), 0xffffff, { x: -0.06, y: TOP + 0.055, z: 0.19 + 0.031, label: 'fries' });
  for (let k = 0; k < 16; k++) {
    const fx = ((k * 29) % 9 - 4) * 0.009, fz = ((k * 17) % 5 - 2) * 0.008, tilt = ((k * 13) % 7 - 3) * 0.06;
    add(new THREE.BoxGeometry(0.009, 0.1, 0.009), 0xf3c445, { x: -0.06 + fx, y: TOP + 0.1 + (k % 3) * 0.01, z: 0.19 + fz, rx: tilt, rz: -tilt * 0.7 });
  }
  // a striped bucket of fried chicken, drumsticks on top
  const bucket = new THREE.CylinderGeometry(0.095, 0.074, 0.17, 20, 1);
  add(bucket, 0xffffff, { x: 0.2, y: TOP + 0.085, z: 0.18,
    shade: (c, px, py, pz) => { if (py > 0.084) c.setHex(0xffffff); else if (Math.floor((Math.atan2(pz, px) + Math.PI) / (Math.PI * 2) * 20) % 2) c.setHex(0xc8202a); } });
  add(new THREE.CylinderGeometry(0.0968, 0.0905, 0.055, 16, 1, true, -Math.PI * 0.35, Math.PI * 0.7), 0xffffff, { x: 0.2, y: TOP + 0.11, z: 0.18, label: 'chicken' });
  for (let k = 0; k < 5; k++) {
    const t = k * 1.3, dx = Math.cos(t) * 0.035, dz = Math.sin(t) * 0.035;
    add(new THREE.SphereGeometry(0.03, 8, 6), 0xb5651d, { x: 0.2 + dx, y: TOP + 0.185 + (k % 2) * 0.015, z: 0.18 + dz, sy: 1.5, rx: 0.5 * Math.sin(t), rz: 0.5 * Math.cos(t) });
  }
  // a large cup of cola: lid, straw
  add(new THREE.CylinderGeometry(0.046, 0.036, 0.18, 16), 0xf7f7f7, { x: -0.25, y: TOP + 0.09, z: 0.22 });
  add(new THREE.CylinderGeometry(0.0435, 0.0385, 0.07, 16, 1, true, -Math.PI * 0.4, Math.PI * 0.8), 0xffffff, { x: -0.25, y: TOP + 0.1, z: 0.22, label: 'fizz' });
  add(new THREE.CylinderGeometry(0.048, 0.048, 0.012, 16), 0xe8e8e4, { x: -0.25, y: TOP + 0.186, z: 0.22 });
  add(new THREE.CylinderGeometry(0.004, 0.004, 0.13, 6), 0xd8262e, { x: -0.24, y: TOP + 0.24, z: 0.215, rz: -0.18 });
  // (merge)
  let n = 0; for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); col.set(g.attributes.color.array, o * 3); uv.set(g.attributes.uv.array, o * 2);
    o += g.attributes.position.count; g.dispose();
  }
  donut.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3)); out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingBox(); out.computeBoundingSphere();
  return out;
}

// ------------------------------------------------------------------ his body (the scan on the game's rig)
const MODEL = { url: 'assets/calorie_guy.glb', geo: null, mat: null, mouth: null, byBones: new Map(), loading: null, failed: false };
function loadModel() {
  if (MODEL.loading || MODEL.failed) return MODEL.loading;
  MODEL.loading = new Promise(res => {
    gltfLoader().load(MODEL.url, gltf => {
      let sm = null; gltf.scene.traverse(o => { if (o.isSkinnedMesh && !sm) sm = o; });
      if (!sm) { MODEL.failed = true; console.warn('[calorie] no skinned mesh in', MODEL.url); return res(false); }
      MODEL.geo = sm.geometry; MODEL.joints = sm.skeleton.bones.map(b => b.name);
      // (each joint's ancestors, nearest first: a person's skeleton may lack some - the finger bones are folded into
      //  the hands, src/assets.js foldFingers - and a joint missing there goes to the nearest one it has; his fingers
      //  carry no weight anyway)
      MODEL.up = sm.skeleton.bones.map(b => { const a = []; for (let p = b.parent; p?.isBone; p = p.parent) a.push(p.name); return a; });
      MODEL.mat = sm.material; MODEL.mat.name = 'calories-guy';
      const m = sm.userData?.mouth || sm.parent?.userData?.mouth;
      MODEL.mouth = Array.isArray(m) ? new THREE.Vector3().fromArray(m) : null;
      markShared(MODEL.geo, MODEL.mat); for (const k of ['map', 'normalMap']) if (MODEL.mat[k]) markShared(MODEL.mat[k]);
      res(true);
    }, undefined, err => { MODEL.failed = true; console.warn('[calorie] model failed to load', err); res(false); });
  });
  return MODEL.loading;
}
/** his geometry with its joints in the order of `bones` (a person's skeleton: every clone of the rig has the same order,
 *  so one copy serves them all; position / normal / uv / weights are shared with the loaded one) */
function geoFor(bones) {
  const key = bones.map(b => b.name).join(',');
  let g = MODEL.byBones.get(key);
  if (g) return g;
  const at = new Map(bones.map((b, i) => [b.name, i]));
  const map = MODEL.joints.map((n, j) => at.get(n) ?? at.get(MODEL.up[j].find(p => at.has(p))) ?? -1);
  if (map.some(i => i < 0)) { console.warn('[calorie] his joints and the rig differ:', MODEL.joints.filter((n, j) => map[j] < 0)); return null; }
  const src = MODEL.geo, si = src.attributes.skinIndex, idx = new Uint16Array(si.count * 4);
  for (let i = 0; i < si.count; i++) for (let k = 0; k < 4; k++) idx[i * 4 + k] = map[si.getComponent(i, k)];
  g = new THREE.BufferGeometry();
  for (const k in src.attributes) if (k !== 'skinIndex') g.setAttribute(k, src.attributes[k]);
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  if (src.index) g.setIndex(src.index);
  g.boundingBox = src.boundingBox; g.boundingSphere = src.boundingSphere;
  MODEL.byBones.set(key, markShared(g));
  return g;
}
/** a person (Human) wearing him: the rig's body takes his mesh, the rest of what they wear is hidden -> true */
function wearGuy(h) {
  const G = h.glb, body = G?.root.getObjectByName('BodyMerged');
  if (!body?.skeleton || !MODEL.geo) return false;
  const g = geoFor(body.skeleton.bones); if (!g) return false;
  G.root.traverse(o => { if (o.isMesh && o !== body) o.visible = false; });
  // (no near-rig fingers for him: src/fingers.js would swap his body onto a finger skeleton and a twin geometry he
  //  doesn't have - close to the camera his feet came up to his chest)
  h.noFingers = true; if (h._fgs?.slot) fingersOff(h);
  body.geometry = g; body.material = MODEL.mat; body.visible = true; body.castShadow = false;
  // the talking mouth (src/agentlink.js mouthFor): his lips, from the rest pose into the head bone's frame
  const hi = body.skeleton.bones.findIndex(b => b.name === 'head');
  if (MODEL.mouth && hi >= 0) {
    h.mouthAt = MODEL.mouth.clone().applyMatrix4(body.bindMatrix).applyMatrix4(body.skeleton.boneInverses[hi]);
    h.mouthAt.z += 0.004; h.mouthW = 0.046;   // (just proud of his lips; his mouth is wide)
  }
  return true;
}

/** (the clip review bench, ?body=calorie) dress person h as him -> true once he's on */
export async function wearCalorieGuy(h) { await loadModel(); return !!MODEL.geo && wearGuy(h); }

// ------------------------------------------------------------------ the character
/** ctx: { scene, W, world, player, Human, hour(), chars26: () => the 2026 characters (the walk-in shop), knock(x, z, dmg)
 *  (main.js: the player shoved like a car hit), quiet() (someone's talking to you: hold his lines), population, lite;
 *  testBodies: (tools/test_calorieguy.mjs) make the bodies from ctx.Human without his model;
 *  online: shared() -> online.shared when the room's world is ready (else null: the solo game, untouched), online() ->
 *  the online instance (npcSource, npcKind, hitNpc) } */
export function createCalorieGuy(ctx) {
  const { scene, W, world, player, Human } = ctx;
  const stats = { placed: false, made: 0, released: 0, lines: {}, chases: 0, giveups: 0, shoves: 0, why: '' };
  let plan = null, room = null, tableMesh = null, labelTex = null, tableMat = null, colPoly = null;
  const guy = { x: 0, z: 0, heading: 0, h: null, state: 'sit', speed: 0, talk: null, yapT: 4, line: null };
  const fans = [];
  let chase = null, smack = null, back = null, fanT = 12, clock = 0;
  const nFans = ctx.lite ? CAL.fansLite : CAL.fans;
  const pop = ctx.population, testBodies = !!ctx.testBodies;
  pop?.register?.('calorie', {
    count: () => (guy.h ? 1 : 0) + fans.reduce((n, f) => n + (f.h ? 1 : 0), 0),
    entries: () => {
      const out = [];
      for (const f of fans) if (f.h) out.push({ d: Math.hypot(f.x - player.x, f.z - player.z), prio: pop.PRIO.ambient, release: () => dropFan(f) });
      if (guy.h) out.push({ d: Math.hypot(guy.x - player.x, guy.z - player.z), prio: pop.PRIO.near, release: () => ((guy.state === 'sit' && !lineLive() && (!net || net.mode === 'idle')) || net?.mode === 'theirs' ? (dropGuy(), true) : null) });
      return out;
    },
  });

  function place() {
    if (plan || stats.why === 'no room' || stats.why === 'no spot') return !!plan;
    const c26 = ctx.chars26?.(); if (!c26?.all) return false;
    const m = c26.all.find(c => c.plan?.room); if (!m) { stats.why = 'no room'; return false; }
    room = m.plan.room;
    const env = { W, col: world.col, decor: world.decor?.api || null };
    plan = planTable(env, room, { fans: nFans });
    if (!plan) { stats.why = 'no spot'; console.warn('[calorie] no room for his table by', room.name); return false; }
    return build();
  }
  /** online: his pinned spot (src/sim/calorie.js CAL_SPOT - the room has his table's collider there too) */
  function placePinned() {
    const S = CAL_SPOT, n = Math.min(nFans, S.fans.length);
    room = { name: S.shop, wall: S.wall, w: S.w, d: S.d };
    plan = { chair: { ...S.chair }, table: { ...S.table }, heading: S.heading, a: S.a, fans: S.fans.slice(0, n).map(f => ({ ...f })), stand: { ...S.stand }, door: { out: { ...S.door.out }, in: { ...S.door.in } }, pinned: true };
    return build();
  }
  /** the table, the collider, his seat and the fans' places for `plan` */
  function build() {
    // the table, his chair and the food: one mesh, one material
    labelTex = (() => { const cv = labelCanvas(); if (!cv) return null; const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; })();
    tableMat = new THREE.MeshLambertMaterial({ vertexColors: true, map: labelTex });
    tableMesh = new THREE.Mesh(tableGeometry(), tableMat);
    tableMesh.name = 'calorie-table';
    tableMesh.position.set(plan.table.x, W.groundY(plan.table.x, plan.table.z), plan.table.z);
    tableMesh.rotation.y = plan.heading;
    tableMesh.castShadow = true; tableMesh.receiveShadow = true; tableMesh.visible = false;
    tableMesh.matrixAutoUpdate = false; tableMesh.updateMatrix();
    scene.add(tableMesh);
    // (you walk round the table, not through it: a box on the world's collision)
    try {
      const ux = Math.cos(plan.heading), uz = -Math.sin(plan.heading), fx = Math.sin(plan.heading), fz = Math.cos(plan.heading), gy = tableMesh.position.y;
      const ring = plan.pinned ? tableRing(plan) : [[-0.63, -0.37], [0.63, -0.37], [0.63, 0.37], [-0.63, 0.37]].map(([a, b]) => [plan.table.x + ux * a + fx * b, plan.table.z + uz * a + fz * b]);
      colPoly = world.col?.addPoly?.(ring, gy + TABLE_COL.top, gy - TABLE_COL.under) || null;
    } catch (err) { console.warn('[calorie] table collider', err); }
    const sp = seatPose({ kind: 'chair', x: plan.chair.x, z: plan.chair.z, ry: plan.heading, h: 0.465 }, 0, false, { female: false }, 1, true);
    plan.seat = sp;
    guy.x = sp.x; guy.z = sp.z; guy.heading = sp.heading;
    for (const s of plan.fans) fans.push({ x: s.x, z: s.z, heading: s.heading, base: s.heading, h: null, look: null, id: fans.length, lineT: 0 });
    stats.placed = true;
    return true;
  }
  /** off his spot: bodies, the table and its collider gone (the solo spot left for the pinned one, and dispose) */
  function unplace() {
    dropGuy(); for (const f of fans) dropFan(f);
    fans.length = 0;
    if (tableMesh) { scene.remove(tableMesh); tableMesh.geometry.dispose(); tableMat?.dispose(); labelTex?.dispose(); tableMesh = null; tableMat = null; labelTex = null; }
    if (colPoly) { try { world.col?.remove?.(colPoly); } catch { /* */ } colPoly = null; }   // (the collider goes with the table: a body never bumps a table that isn't there)
    plan = null; chase = null; smack = null; back = null; guy.state = 'sit'; guy.talk = null; guy.speed = 0;
    stats.placed = false;
  }

  // ---- bodies
  function guyLook() {
    return { female: false, age: 31, height: 1, skin: 0xc68a62, shirt: 0x111111, pants: 0x111111, shoes: 0x111111, hair: 0x222222,
      hairStyle: 'short', kind: 'influencer', archetype: 'local', voiceId: CAL.voice };
  }
  function makeGuy() {
    if (guy.h || (!MODEL.geo && !testBodies) || (pop && !pop.allow('calorie', pop.PRIO.near))) return;
    const h = new Human(guyLook(), 1, false);
    if (!testBodies && (!h.glb || !wearGuy(h))) { h.dispose(); stats.why = 'no rig'; return; }
    h.calorie = true;
    guy.h = h; scene.add(h.root); stats.made++;
    setGuy();
  }
  function dropGuy() {
    const h = guy.h; if (!h) return;
    guy.h = null; guy.line?.stop?.(); guy.line = null; h.dispose(); stats.released++;
  }
  function makeFan(f) {
    if (f.h || (pop && !pop.allow('calorie', pop.PRIO.ambient))) return;
    f.look ||= net ? fanLookOnline(f) : (() => { const L = crowdLook({ hour: ctx.hour?.() ?? 12.5, arch: 'casual' }); L.guitar = false; L.bottle = false; L.deliveryBag = null; L.backpack = L.backpack && Math.random() < 0.5 ? L.backpack : null; return L; })();
    const h = new Human(f.look, undefined, false);
    f.h = h; f.heading = f.base;
    h.setPos(f.x, W.groundY(f.x, f.z), f.z, f.heading);
    scene.add(h.root);
    h.film?.(true);
    stats.made++;
  }
  function dropFan(f) {
    const h = f.h; if (!h) return false;
    f.h = null; h.dispose(); stats.released++;
    return true;
  }

  // ---- speech
  const lineLive = () => !!guy.line && (typeof guy.line.live !== 'function' || guy.line.live());
  let fanLine = null, fanAt = -1e9;   // (a fan's line: he waits for it to end - FAN_WAIT s at most, so a line with no voice never leaves him silent)
  const fanLive = () => !!fanLine && clock - fanAt < FAN_WAIT && (typeof fanLine.live !== 'function' || fanLine.live());
  let tips = null, tipBank = '';   // (tip -> its catchphrase line: TIP_SHARE; tipBank: a clip asking for one of this bank's now)
  const tipSwap = t => {
    if (!tips && Reactions.ready) tips = tipLines(Reactions.banks.calorie_tip?.lines);
    let l = tips?.get(t) && Math.random() < TIP_SHARE ? tips.get(t) : null;
    if (!l && tipBank && tips) { const mine = [...tips].filter(([k]) => Reactions.banks[tipBank]?.lines.includes(k)); l = mine.length ? mine[Math.floor(Math.random() * mine.length)][1] : null; }
    if (l) stats.tips = (stats.tips || 0) + 1;
    return l;
  };
  function say(bank, prio = SPEECH.chatter) {
    if (net && net.mode === 'mine') return netSay(bank, prio);   // (online, leased here: the lease's line for this say number - the others say it too)
    const h = guy.h; if (!h) return null;
    const text = Reactions.say(bank, { voice: CAL.voice, follow: () => ({ x: guy.x, z: guy.z }), speaker: h, key: h, name: CAL.name, prio,
      swap: tipSwap, onLine: l => { guy.line = l; } });
    if (text) {
      stats.lines[bank] = (stats.lines[bank] || 0) + 1;
      guy.gap = pickIn(CAL.yapGap);   // (the beat before the next one, once this one ends)
      Reactions.prefetchNext(bank, CAL.voice, t => tips?.get(t));   // (his next line on its way while he says this one)
      guy.talk = { plan: talkPlan(text), i: 0, t: 0, started: false, wait: 0 };   // (his hands for this line: TALK)
      const g = TALK_CLIPS[bank]; if (g) h.move(g, { mask: 'upper', speed: 1.3, fin: 0.08, fout: 0.25 });
      if (bank === 'calorie_yap' || bank === 'calorie_up') for (const f of fans) if (f.h && Math.random() < 0.3) f.h.gesture(Math.random() < 0.6 ? 'laugh' : 'nod');
    }
    return text;
  }
  function fanSay() {
    const near = fans.filter(f => f.h); if (!near.length) return;
    const f = near[Math.floor(Math.random() * near.length)];
    const text = Reactions.say('calorie_fans', { id: `calfan${f.id}`, female: !!f.look?.female, follow: () => ({ x: f.x, z: f.z }), speaker: f.h, key: f.h,
      name: 'Fan', prio: SPEECH.chatter, onLine: l => { fanLine = l; fanAt = clock; } });
    if (text) { stats.lines.calorie_fans = (stats.lines.calorie_fans || 0) + 1; f.h.gesture?.('laugh'); }
  }

  // his hands while he talks (TALK): the line's plan, each gesture on a loud syllable once his voice has started
  function talkStep(h, dt) {
    const T = guy.talk; if (!T) return;
    if (!lineLive()) { guy.talk = null; return; }
    const loud = ctx.mouth?.(h) || 0;
    if (!T.started) { T.wait += dt; if (loud > 0.05 || T.wait > 1.2) T.started = true; return; }   // (no voice: the caption alone, after 1.2 s)
    T.t += dt;
    const g = T.plan[T.i];
    if (!g || T.t < g.at || !(loud > TALK.beat || T.t >= g.at + TALK.late || !ctx.mouth)) return;
    T.i++;
    const running = guy.speed > 3;
    if (running && !RUNNING.has(g.clip.replace('~M', ''))) return;
    h.move(g.clip, { mask: 'upper', speed: pickIn(TALK.speed), fin: 0.12, fout: 0.25, xf: 0.16 });
    if (!running) h.bump?.(Math.sin(guy.heading), Math.cos(guy.heading), TALK.lean);   // (leaning into it)
    stats.gestures = (stats.gestures || 0) + 1;
  }

  // ---- where he is, what he does
  function setGuy() {
    const h = guy.h; if (!h) return;
    if (guy.state === 'sit') { h.legFix = plan.seat.legFix; h.setPos(plan.seat.x, plan.seat.y, plan.seat.z, plan.seat.heading); }
    else { h.legFix = 0; h.setPos(guy.x, W.groundY(guy.x, guy.z), guy.z, guy.heading); }
  }
  function moveTo(x, z, sp, dt) {
    const dx = x - guy.x, dz = z - guy.z, d = Math.hypot(dx, dz);
    if (d < 0.08) { guy.speed = 0; return true; }
    const st = Math.min(d, sp * dt); guy.x += dx / d * st; guy.z += dz / d * st;
    guy.heading = Math.atan2(dx, dz); guy.speed = sp;
    return false;
  }
  function stand() {
    if (guy.state !== 'sit') return;
    guy.x = plan.seat.x; guy.z = plan.seat.z; guy.heading = plan.heading; guy.state = 'up'; guy.upT = 0;   // (up where he sat, then out past the table)
  }
  function startChase() {
    stand();
    chase = { t: 0, sayT: 1.8, path: [plan.stand, plan.door.out, plan.door.in], i: 0, trail: [{ x: player.x, z: player.z }], ti: 0, trailT: 0, went: [], wentT: 0 };
    back = null; guy.state = 'chase'; stats.chases++;
    if (guy.h) { guy.line?.stop?.(); say('calorie_up', SPEECH.urgent); }
  }
  function giveUp(why) {
    if (!chase) return;
    const went = chase.went.slice().reverse();
    chase = null; guy.state = 'back'; stats.giveups++; stats.lastGiveUp = why;
    back = [...went, plan.stand, { x: plan.seat.x, z: plan.seat.z }];
    say('calorie_giveup', SPEECH.urgent);
  }
  function stepChase(dt) {
    const C = chase; C.t += dt;
    if ((C.trailT -= dt) <= 0) {
      C.trailT = 0.25; const l = C.trail[C.trail.length - 1];
      if (Math.hypot(player.x - l.x, player.z - l.z) > 0.6) { C.trail.push({ x: player.x, z: player.z }); if (C.trail.length > 400) { C.trail.shift(); C.ti = Math.max(0, C.ti - 1); } }
    }
    if ((C.wentT -= dt) <= 0) { C.wentT = 0.4; C.went.push({ x: guy.x, z: guy.z }); if (C.went.length > 300) C.went.shift(); }
    const fromTable = Math.hypot(player.x - plan.table.x, player.z - plan.table.z);
    if (fromTable > CAL.zone || player.driving || player.riding) { giveUp(fromTable > CAL.zone ? 'zone' : 'vehicle'); return; }
    const d = Math.hypot(player.x - guy.x, player.z - guy.z);
    if (C.i < C.path.length) {                                       // up, round the table, to the door, in
      if (moveTo(C.path[C.i].x, C.path[C.i].z, CAL.run, dt)) C.i++;
      if (d < CAL.keep + 0.6) C.i = C.path.length;
    } else {
      // after you along the way you went (your trail: never through a wall), straight at you once he's caught up
      while (C.ti < C.trail.length - 1 && Math.hypot(C.trail[C.ti].x - guy.x, C.trail[C.ti].z - guy.z) < 0.9) C.ti++;
      const direct = C.ti >= C.trail.length - 1 || d < 3.2;
      const tgt = direct ? player : C.trail[C.ti];
      if (direct && d < CAL.keep) { guy.speed = 0; guy.heading = Math.atan2(player.x - guy.x, player.z - guy.z); }
      else moveTo(tgt.x, tgt.z, d > 5 ? CAL.run : CAL.jog, dt);
    }
    if ((C.sayT -= dt) <= 0) {   // (still saying the last one: the next as soon as it's done)
      if (d < 16 && !lineLive() && !ctx.quiet?.()) { say('calorie_chase', SPEECH.urgent); C.sayT = pickIn(CAL.chaseEvery); } else C.sayT = 0.4;
    }
  }
  function stepBack(dt) {
    if (!back?.length) { guy.state = 'sit'; guy.speed = 0; back = null; guy.yapT = 3; return; }
    if (moveTo(back[0].x, back[0].z, 1.55, dt)) back.shift();
  }
  // punched: he turns, shoves you hard, says his piece, and carries on with what he was doing
  function stepSmack(dt) {
    const S = smack; S.t += dt;
    const h = guy.h;
    const tx = S.remote ? S.tx : player.x, tz = S.remote ? S.tz : player.z;   // (online: punched by another player - he turns on them; their own game takes the shove)
    guy.speed = 0; guy.heading = Math.atan2(tx - guy.x, tz - guy.z);
    if (!S.swung && S.t >= 0.28) { S.swung = true; const m = h?.move?.('Shove', { speed: 1.25, mask: 'full' }); S.hitAt = S.t + (m?.impact ?? 0.2); }
    if (S.swung && !S.landed && S.t >= S.hitAt) {
      S.landed = true;
      if (!S.remote && Math.hypot(player.x - guy.x, player.z - guy.z) < CAL.shoveR && player.down <= 0 && !player.driving) { ctx.knock?.(guy.x, guy.z, CAL.dmg); stats.shoves++; }
    }
    if (S.t > 1.5) {
      smack = null;
      if (S.was === 'chase' && chase) guy.state = 'chase';
      else { guy.state = 'back'; if (S.was !== 'back' || !back?.length) back = [plan.stand, { x: plan.seat.x, z: plan.seat.z }]; chase = null; }
    }
  }

  // ---- online (2026-10-29, pt-content): his table talk on the room's clock; the lease when someone sets him off
  // (docs: the header; src/sim/calorie.js, src/sim/named.js). mode: 'idle' (computed here, as on every screen), 'mine'
  // (leased to this game: the solo state machine runs and is relayed), 'theirs' (another player's lease: this screen's
  // copy of him is moved by their relay and says the lines it names).
  const NET_ID = namedId(NAMED.calorie);
  const NET_EVERY = 0.8;   // s: at most one new lease line, one new clip, from another player's relay in this time
  const NET_MAXV = 9;      // m/s: the fastest a relay record of him may move from the last (he runs at CAL.run 4.6)
  const NET_STALE = 20;    // s with no record from his holder (near his spot) before this screen lets their lease go
  let net = null;
  const netLines = [], ME = [guy], NONE = [];
  const sources = new WeakSet();   // (the online instances this module's relay source and presenter are registered with)
  const wallMs = () => (typeof performance !== 'undefined' ? performance.timeOrigin + performance.now() : Date.now());
  const logLine = (text, bank, who, spoke) => { netLines.push({ t: wallMs(), text, bank, who, spoke: !!spoke }); if (netLines.length > 24) netLines.shift(); };
  let bankLines = null, netTips = null;
  /** his banks' lines as the pure schedule takes them (null until data/reactions.json is in) */
  function banks() {
    if (bankLines || !Reactions.ready) return bankLines;
    bankLines = {};
    for (const k of ['calorie_yap', 'calorie_tip', 'calorie_up', 'calorie_chase', 'calorie_hit', 'calorie_giveup']) bankLines[k] = Reactions.banks[k]?.lines || [];
    netTips = tipLines(bankLines.calorie_tip);
    return bankLines;
  }
  function netSync() {
    const sh = ctx.shared?.() || null;
    if (net && sh !== net.sh) netLeave();
    if (sh && !net) netEnter(sh);
    return net;
  }
  function netEnter(sh) {
    unplace();
    net = { sh, mode: 'idle', holder: 0, nonce: 0, seq: 0, bank: 'calorie_up', acked: false, takenAt: -9, remote: null, remoteT: -9, lineKey: -1, moveC: null,
      yapKey: -1, sx: NaN, sz: NaN, vx: 0, vz: 0, offs: [], leaseAt: -9, knockT: -1, retryAt: -9, gone: false };
    net.offs.push(sh.on(MSG_PEOPLE.PEOPLE, onPeople));
    const on = ctx.online?.();
    if (on && !sources.has(on)) {
      sources.add(on);
      // the others' relay of him is drawn here on this screen's own copy of him (never a second body): the presenter
      // reads the relayed record each frame and draws nothing of its own (src/multiplayer/npcs.js kind plug-in)
      on.npcKind?.('calorie', { hide: e => { if (net && net.mode === 'theirs' && e.owner === net.holder && relayOk(e)) { net.remote = e; net.remoteT = clock; presentPose(e); } else if (net) stats.relayRefused = (stats.relayRefused || 0) + 1; return true; } });   // (only the holder's record moves him - anyone else's is hidden and dropped: the review of 2026-10-29)
      on.npcSource?.({ kind: 'calorie', prio: 2, list: () => (net && net.mode === 'mine' ? ME : NONE), active: () => true,
        pose: (o, out) => {
          out.x = guy.x; out.z = guy.z; out.y = guy.state === 'sit' && plan?.seat ? plan.seat.y : W.groundY(guy.x, guy.z); out.heading = guy.heading;
          out.speed = guy.speed; out.flags = moveFlags(guy.h);
          try { out.state = encodeCalState(guy.state, net.bank, net.seq); } catch (err) { if (!stats.badState) console.error(err); stats.badState = (stats.badState || 0) + 1; }   // (a state with no code: loud, never sent as 'sit')
        },
        hit: (o, from) => hitBy(from) });
    }
    placePinned();
    stats.online = (stats.online || 0) + 1;
  }
  function netLeave() {
    for (const f of net.offs) { try { f(); } catch { /* */ } }
    net = null;
    unplace();                     // (back in solo: his own spot again on the next frame)
  }
  /** this game leases him (src/sim/named.js): DETACH to the room, and he is ours at once (refused: given back) */
  function lease(why) {
    if (!net || net.mode !== 'idle' || !plan || clock < net.retryAt) return false;   // (refused a moment ago: not every frame - the room counts a flood)
    const ev = { op: PEOPLE_OP.detach, id: NET_ID, x: guy.x, z: guy.z, arg: why };
    net.sh.send(MSG_PEOPLE.PEOPLE, ev, w => writePeopleParams(w, ev));
    net.mode = 'mine'; net.holder = net.sh.myId; net.nonce = ev.tick >>> 0; net.seq = 0; net.acked = false; net.leaseAt = clock;
    stats.leases = (stats.leases || 0) + 1;
    return true;
  }
  /** back in his chair: RETIRE - everyone computes him again */
  function retire() {
    if (!net || net.mode !== 'mine') return;
    // (said at his chair: the room takes a named RETIRE from its holder wherever they are - 500 m off in a car by the time
    //  he sits down - and tells everyone round his spot, server/people.mjs; it used to be said within 28 m of the holder
    //  and told round there, so the players at his table never heard it)
    const ev = { op: PEOPLE_OP.retire, id: NET_ID, x: guy.x, z: guy.z, arg: 0 };
    net.sh.send(MSG_PEOPLE.PEOPLE, ev, w => writePeopleParams(w, ev));
    toIdle();
  }
  function toIdle() {
    net.mode = 'idle'; net.holder = 0; net.remote = null; net.lineKey = -1; net.moveC = null; net.sx = NaN;
    chase = null; smack = null; back = null; guy.state = 'sit'; guy.speed = 0; guy.talk = null;
    if (plan?.seat) { guy.x = plan.seat.x; guy.z = plan.seat.z; guy.heading = plan.seat.heading; }
  }
  /** another player has him (their DETACH, or its replay when this screen joined) */
  function takeTheirs(holder, tick) {
    if (net.mode === 'mine') { guy.line?.stop?.(); guy.line = null; }
    toIdle();
    net.mode = 'theirs'; net.holder = holder; net.nonce = tick >>> 0; net.takenAt = clock; net.remoteT = clock;   // (no record yet: he stays where he is until one comes)
    guy.state = 'chase';
    stats.theirs = (stats.theirs || 0) + 1;
  }
  function onPeople(ev, r) {
    if ((ev.id >>> 0) !== NET_ID || !net) return;
    if (ev.refused) {                                          // (my DETACH lost: someone else has him, or the room said no)
      stats.refusedWhy = ev.why; if (ev.origOp === PEOPLE_OP.detach && net.mode === 'mine' && !net.acked) { stats.refused = (stats.refused || 0) + 1; guy.line?.stop?.(); guy.line = null; toIdle(); net.retryAt = clock + 3; }
      return;
    }
    const mine = ev.from === net.sh.myId;
    if (ev.op === PEOPLE_OP.detach) {
      if (!mine) takeTheirs(ev.from, ev.tick);
      else if (net.mode === 'mine') net.acked = true;
      else {   // (a lease under my id this page never took: the page before it, under the same id - a second tab, a phone tab
        //  reopened within the reconnect grace. Nobody runs him: give him back now, or he is "someone else's" for 30 min)
        const back = { op: PEOPLE_OP.retire, id: NET_ID, x: plan?.seat?.x ?? guy.x, z: plan?.seat?.z ?? guy.z, arg: 0 };
        net.sh.send(MSG_PEOPLE.PEOPLE, back, w => writePeopleParams(w, back));
        stats.orphanGiven = (stats.orphanGiven || 0) + 1;
      }
    }
    else if (ev.op === PEOPLE_OP.retire) { if (net.mode === 'theirs' && (ev.from === net.holder || ev.from === 0)) toIdle(); else if (net.mode === 'mine' && ev.from === 0) toIdle(); }
  }

  /** say `text` of `bank` at his body here (online: the line is the schedule's or the lease's, so every screen says the
   *  same words) -> the text, or null; rnd: the stream his hands' plan is drawn from (the same on every screen) */
  function sayText(bank, text, prio, rnd) {
    const h = guy.h;
    if (!text) return null;
    if (!h) { logLine(text, bank, -1, false); return null; }
    const said = Reactions.say(bank, { voice: CAL.voice, follow: () => ({ x: guy.x, z: guy.z }), speaker: h, key: h, name: CAL.name, prio,
      swap: () => text, onLine: l => { guy.line = l; } });
    logLine(text, bank, -1, !!said);
    if (!said) return null;
    stats.lines[bank] = (stats.lines[bank] || 0) + 1;
    guy.gap = CAL_SCHED.gap[0];
    guy.talk = { plan: talkPlan(text, undefined, rnd), i: 0, t: 0, started: false, wait: 0 };
    const g = TALK_CLIPS[bank]; if (g) h.move(g, { mask: 'upper', speed: 1.3, fin: 0.08, fout: 0.25 });
    return text;
  }
  /** the leaseholder's next line of bank: its say number goes on the relay record, the others say the same words */
  function netSay(bank, prio) {
    const B = banks(); if (!B) return null;
    net.seq = (net.seq + 1) & 15; net.bank = bank;
    return sayLease(bank, net.seq, prio);
  }
  function sayLease(bank, seq, prio = SPEECH.urgent) {
    const B = banks(); if (!B) return null;
    const pick = leaseLine(net.sh.seed, net.nonce, bank, seq, B); if (!pick) return null;
    const line = B[bank][pick.i], text = pick.tip && netTips?.get(line) ? netTips.get(line) : line;
    guy.line?.stop?.();
    return sayText(bank, text, prio, calRng(net.sh.seed, net.nonce, 1000 + seq));
  }
  /** sat at his table: the room's schedule (src/sim/calorie.js yapSchedule) - each line said here when it starts, if you
   *  are near enough to hear it; a fan's line at that fan */
  function yapOnline(pd) {
    const B = banks(); if (!B) return;
    const t = net.sh.time(), e = yapAt(net.sh.seed, t, B);
    if (!e) return;
    const key = e.w * 256 + e.k;
    if (key === net.yapKey) return;
    const skip = why => { const S = stats.yapSkip ||= {}; S[why] = (S[why] || 0) + 1; };
    if (t - e.start > CAL_SCHED.late) { net.yapKey = key; skip('late'); return; }   // (too far into it: the next one)
    if (pd > CAL.yapR) return;                                                     // (not near enough to hear: it may still start within `late`)
    if (ctx.quiet?.()) { skip('quiet'); return; }
    if (lineLive() || fanLive()) { guy.line?.stop?.(); guy.line = null; fanLine?.stop?.(); fanLine = null; skip('cut'); }   // (the last one runs past its time on this screen: it gives way - the schedule is everyone's, the screens stay together)
    net.yapKey = key;
    if (e.who < 0) {
      const line = B.calorie_yap[e.i], text = e.tip && netTips?.get(line) ? netTips.get(line) : line;
      if (sayText('calorie_yap', text, SPEECH.chatter, calRng(net.sh.seed, e.w, e.k))) {
        for (const f of fans) if (f.h && (e.react >> f.id) & 0x101) f.h.gesture(((e.react >> f.id) & 1) ? 'laugh' : 'nod');
      }
    } else {
      const f = fans[e.who];
      if (!f?.h) { logLine('', 'calorie_fans', e.who, false); return; }        // (a phone draws 3 of the 5: that fan isn't here)
      const voice = Reactions.fallbackVoice('calorie_fans', `calfan${f.id}`, !!f.look?.female), mine = voice ? Reactions.subset('calorie_fans', voice) : [];
      const text = mine.length ? mine[e.i % mine.length] : null; if (!text) return;
      const said = Reactions.say('calorie_fans', { id: `calfan${f.id}`, female: !!f.look?.female, follow: () => ({ x: f.x, z: f.z }), speaker: f.h, key: f.h,
        name: 'Fan', prio: SPEECH.chatter, swap: () => text, onLine: l => { fanLine = l; fanAt = clock; } });
      logLine(text, 'calorie_fans', e.who, !!said);
      if (said) { stats.lines.calorie_fans = (stats.lines.calorie_fans || 0) + 1; f.h.gesture?.('laugh'); }
    }
  }
  /** a fan's look online: crowdLook from the room's seed (the same five people on every screen) */
  function fanLookOnline(f) {
    const R = calRng(net.sh.seed, 0x46414e, f.id);
    const L = crowdLook({ hour: 12.5, arch: 'casual' }, R);
    L.guitar = false; L.bottle = false; L.deliveryBag = null; L.backpack = L.backpack && R() < 0.5 ? L.backpack : null;
    return L;
  }
  /** another player's lease: this screen's copy of him follows their relay (eased as src/multiplayer/npcs.js eases its
   *  people), plays what it shows (stood up, the shove) and says the lines its state byte names */
  function present(dt) {
    const e = net.remote, h = guy.h;
    if (e && clock - net.remoteT < 0.6) {
      net.gone = false;
      const st = decodeCalState(e.state);
      if (!(net.sx === net.sx)) presentPose(e);   // (where: every display frame, presentPose - this is the 30 Hz step)
      guy.speed = st.state === 'sit' || st.state === 'smack' ? 0 : e.ps;
      if (st.state === 'smack' && guy.state !== 'smack') h?.move?.('HitBody', { mask: 'upper', speed: 1.4 });
      guy.state = st.state;
      const lk = (LEASE_BANK_I(st.bank) << 4) | st.seq;
      // (a new line, a new clip: at most one every NET_EVERY s - his holder's game says a line every 3.4-5 s and shoves once
      //  in 1.5 s; a record that changes them faster is not his game's: the review of 2026-10-29 had 64 lines in 3 s)
      if (lk !== net.lineKey) { const first = net.lineKey < 0; net.lineKey = lk; if ((!first || clock - net.takenAt < 2.5) && clock - (net.lineAt ?? -9) >= NET_EVERY) { net.lineAt = clock; sayLease(st.bank, st.seq); } else if (!first) stats.lineDropped = (stats.lineDropped || 0) + 1; }
      const mv = e.flags >> 4, mc = e.flags & 15;   // (a clip his holder's screen just played: the shove - not one from before this screen saw him)
      if (net.moveC == null) net.moveC = mv ? mc : -1;
      else if (mv && mc !== net.moveC) { net.moveC = mc; if (NPC_MOVES[mv] && clock - (net.moveAt ?? -9) >= NET_EVERY) { net.moveAt = clock; try { h?.move(NPC_MOVES[mv], { speed: 1.25, mask: 'full' }); } catch { /* */ } } }
    } else if (clock - net.remoteT > 2 && plan?.seat) {
      // (no word from the holder - they went out of the relay's range: he walks back to his chair as he would there)
      net.sx = NaN; guy.state = 'back';
      if (moveTo(plan.seat.x, plan.seat.z, 1.55, dt)) { guy.state = 'sit'; guy.speed = 0; guy.heading = plan.seat.heading; }
      net.gone = guy.state === 'sit';   // (sat again: his table talk runs here meanwhile - the lease is still the holder's until the room says)
      // (and when the room never says - its RETIRE missed this screen - near his spot with no record of him for
      //  NET_STALE s, he is nobody's here: this screen computes him again and may lease him; the room refuses that while
      //  the holder really still has him, and this screen waits LEASE_RETRY)
      if (net.gone && clock - net.remoteT > NET_STALE && Math.hypot(player.x - plan.seat.x, player.z - plan.seat.z) < CAL.make) { toIdle(); stats.staleDropped = (stats.staleDropped || 0) + 1; }
    }
    if (net.knockT >= 0 && (net.knockT -= dt) < 0) {   // (I punched him while he's another player's: my own game takes his shove)
      if (Math.hypot(player.x - guy.x, player.z - guy.z) < CAL.shoveR && player.down <= 0 && !player.driving) { ctx.knock?.(guy.x, guy.z, CAL.dmg); stats.shoves++; }
    }
  }
  /** where his copy here is drawn: each display frame (the relay's presenter calls the plug-in every frame, the record
   *  sampled at the room's render time), carried on by its velocity and eased onto it as src/multiplayer/npcs.js eases
   *  its people - in the 30 Hz step it would stand still on the frames between two steps */
  function presentPose(e) {
    const t = ctx.now ? ctx.now() : performance.now() / 1000, dt = Math.max(0, Math.min(0.1, t - (net.poseT || t)));
    net.poseT = t;
    followRelay(net, e, dt);   // (src/multiplayer/namedlease.js: the kebab shop's man is drawn the same way)
    guy.x = net.sx; guy.z = net.sz; guy.heading = e.ph;
    if (guy.h && guy.state !== 'sit') guy.h.setPos(guy.x, W.groundY(guy.x, guy.z), guy.z, guy.heading);
  }
  const LEASE_BANK_I = b => Math.max(0, ['calorie_up', 'calorie_chase', 'calorie_hit', 'calorie_giveup'].indexOf(b));
  /** a relay record his holder's game could have sent: not further from the last one than he can run in the time between
   *  (a jump of 60 m between records is not him - drawn, it was a teleport) */
  function relayOk(e) {
    const first = !net.remote || clock - net.remoteT > NET_STALE;   // (the first, or after a long gap: anywhere)
    if (!first) { const d = Math.hypot(e.px - net.rx, e.pz - net.rz), t = Math.max(clock - net.remoteT, 1 / 30); if (d > NET_MAXV * t + 1.5) return false; }
    net.rx = e.px; net.rz = e.pz;   // (the entry is the same object frame to frame: its last accepted place kept apart)
    return true;
  }
  /** I punched him while another player has him: the blow to their game (it turns him on me and shoves), the shove here */
  function punchTheirs() {
    const on = ctx.online?.(), e = net.remote;
    if (!on || !e) return false;
    on.hitNpc?.(e.owner, e.key, 1, 20);
    guy.h?.move?.('HitBody', { mask: 'upper', speed: 1.4 });
    if (net.knockT < 0) net.knockT = 0.28 + 0.21;   // (his Shove lands about here: stepSmack's swing + the clip's impact)
    stats.punchedTheirs = (stats.punchedTheirs || 0) + 1;
    return true;
  }
  /** leased here, another player punched him (HIT through the room): he turns on them and shoves - their game takes it */
  function hitBy(from) {
    if (!net || net.mode !== 'mine' || !plan || guy.state === 'smack' || !from) return;
    const was = guy.state;
    if (was === 'sit') stand();
    smack = { t: 0, was: was === 'up' ? 'chase' : was, swung: false, landed: false, hitAt: 9, remote: true, tx: from.x, tz: from.z };
    guy.state = 'smack';
    guy.line?.stop?.();
    guy.h?.move?.('HitBody', { mask: 'upper', speed: 1.4 });
    say('calorie_hit', SPEECH.urgent);
  }
  function updateOnline(dt) {
    clock += dt;
    if (!plan) return;
    const d = Math.hypot(player.x - plan.table.x, player.z - plan.table.z);
    if (d < CAL.load && !testBodies) loadModel();
    if (tableMesh) tableMesh.visible = d < CAL.show;
    if (d < CAL.make && (MODEL.geo || testBodies)) { if (!guy.h) makeGuy(); for (const f of fans) if (!f.h) makeFan(f); }
    else if (d > CAL.drop) { if ((guy.state === 'sit' && net.mode === 'idle') || net.mode === 'theirs') dropGuy(); for (const f of fans) dropFan(f); }   // (another player's: his copy here is drawn from their relay - nothing to keep far off)
    const mode = net.mode;
    if (mode === 'idle') {
      guy.state = 'sit';
      if (inShop(room, player.x, player.z) && !player.driving && !player.riding && lease(NAMED_WHY.follow)) startChase();
    } else if (mode === 'mine') {
      if (guy.state === 'back' && inShop(room, player.x, player.z)) startChase();
      if (guy.state === 'up') { guy.upT += dt; guy.speed = 0; if (guy.upT > 0.45) guy.state = 'chase'; }
      else if (guy.state === 'chase' && chase) stepChase(dt);
      else if (guy.state === 'back') stepBack(dt);
      else if (guy.state === 'smack' && smack) stepSmack(dt);
      if (guy.state === 'sit' && !lineLive()) retire();   // (back in his chair, his last word said: everyone's again)
    } else present(dt);
    const h = guy.h;
    if (h) {
      setGuy();
      if (guy.state === 'sit') {
        h.update(dt, 0, 'sit');
        const pd = Math.hypot(player.x - guy.x, player.z - guy.z);
        h.lookYaw = pd < 9 ? Math.max(-1, Math.min(1, angTo(guy.heading, Math.atan2(player.x - guy.x, player.z - guy.z)))) : Math.sin(clock * 0.4) * 0.35;
        if (net.mode === 'idle' || net.gone) yapOnline(pd);
      } else {
        h.lookYaw = 0;
        h.update(dt, guy.speed, 'walk');
      }
      talkStep(h, dt);
    }
    for (const f of fans) {
      if (!f.h) continue;
      const want = Math.atan2(guy.x - f.x, guy.z - f.z);
      f.heading += angTo(f.heading, want) * Math.min(1, dt * 2.5);
      f.h.setPos(f.x, W.groundY(f.x, f.z), f.z, f.heading);
      f.h.update(dt, 0, 'walk');
    }
  }

  // ---- the frame
  function update(dt) {
    if (netSync()) { updateOnline(dt); return; }   // (online: src/sim/calorie.js + the lease; the solo game below is untouched)
    clock += dt;
    if (!plan) { if (!place()) return; }
    const d = Math.hypot(player.x - plan.table.x, player.z - plan.table.z);
    if (d < CAL.load && !testBodies) loadModel();
    if (tableMesh) tableMesh.visible = d < CAL.show;
    // bodies in / out
    if (d < CAL.make && (MODEL.geo || testBodies)) { if (!guy.h) makeGuy(); for (const f of fans) if (!f.h) makeFan(f); }
    else if (d > CAL.drop) { if (guy.state === 'sit') dropGuy(); for (const f of fans) dropFan(f); }
    // what he's doing (runs with or without his body, so a chase never stalls on the rig budget)
    if (guy.state === 'sit' && inShop(room, player.x, player.z) && !player.driving) startChase();
    else if (guy.state === 'back' && inShop(room, player.x, player.z)) startChase();
    if (guy.state === 'up') { guy.upT += dt; guy.speed = 0; if (guy.upT > 0.45) guy.state = 'chase'; }
    else if (guy.state === 'chase' && chase) stepChase(dt);
    else if (guy.state === 'back') stepBack(dt);
    else if (guy.state === 'smack' && smack) stepSmack(dt);
    const h = guy.h;
    if (h) {
      setGuy();
      if (guy.state === 'sit') {
        h.update(dt, 0, 'sit');
        // he talks to the phones and the street; his head turns to you when you're close by
        const pd = Math.hypot(player.x - guy.x, player.z - guy.z);
        h.lookYaw = pd < 9 ? Math.max(-1, Math.min(1, angTo(guy.heading, Math.atan2(player.x - guy.x, player.z - guy.z)))) : Math.sin(clock * 0.4) * 0.35;
        if (lineLive() || fanLive()) guy.yapT = Math.max(guy.yapT, guy.gap || 0.3);   // (talking, or a fan is: his next line a beat after that ends)
        else if ((guy.yapT -= dt) <= 0) {
          if (pd < CAL.yapR && !ctx.quiet?.() && say('calorie_yap')) guy.yapT = guy.gap; else guy.yapT = 1.5;
        }
      } else {
        h.lookYaw = 0;
        h.update(dt, guy.speed, 'walk');
      }
      talkStep(h, dt);
    }
    // the fans: phones up, turned to wherever he is
    for (const f of fans) {
      if (!f.h) continue;
      const want = Math.atan2(guy.x - f.x, guy.z - f.z);
      f.heading += angTo(f.heading, want) * Math.min(1, dt * 2.5);
      f.h.setPos(f.x, W.groundY(f.x, f.z), f.z, f.heading);
      f.h.update(dt, 0, 'walk');
    }
    if (d < CAL.fanR && (fanT -= dt) <= 0) {   // (a fan pipes up between two of his lines; he waits for them)
      if (lineLive()) fanT = 0.2; else { fanT = pickIn(CAL.fanEvery); if (!ctx.quiet?.()) fanSay(); }
    }
  }

  /** main.js punchOthers: your punch at (x, z) facing (fx, fz) -> true when it landed on him */
  function punch(x, z, fx, fz) {
    if (!plan || !guy.h || guy.state === 'smack') return false;
    const dx = guy.x - x, dz = guy.z - z, d = Math.hypot(dx, dz);
    if (d > CAL.punchR || (dx * fx + dz * fz) / (d || 1) < 0.3) return false;
    if (net) {
      if (net.mode === 'theirs') return punchTheirs();                        // (leased by another player: their game runs him)
      if (net.mode === 'idle' && !lease(NAMED_WHY.hit)) return false;       // (at his table: he's yours now)
    }
    const was = guy.state;
    if (was === 'sit') stand();
    smack = { t: 0, was: was === 'up' ? 'chase' : was, swung: false, landed: false, hitAt: 9 };
    guy.state = 'smack';
    guy.line?.stop?.();
    guy.h.move?.('HitBody', { mask: 'upper', speed: 1.4 });
    say('calorie_hit', SPEECH.urgent);
    return true;
  }

  return {
    update, punch, stats,
    get plan() { return plan; }, get guy() { return guy; }, get fans() { return fans; }, get chase() { return chase; },
    get state() { return guy.state; }, get table() { return tableMesh; },
    /** (tests / ?try=calorie) where to stand to meet him: on the footpath in front of his table -> { x, z, heading } | null */
    meetAt() {
      if (!plan && !netSync() && !place()) return null;   // (online: his pinned spot)
      if (!plan) return null;
      const t = plan.table, out = frontPt(room.wall, frontLocal(room.wall, t.x, t.z).a, frontLocal(room.wall, t.x, t.z).b + 2.6);
      return { x: out.x, z: out.z, heading: Math.atan2(t.x - out.x, t.z - out.z) };
    },
    /** (tests / clips) have him say a line of a bank now (default: a yap at his table; tip: one of its tips with his catchphrase) -> the text, or null */
    say: (bank = 'calorie_yap', tip = false) => { tipBank = tip ? bank : ''; try { return say(bank, SPEECH.urgent); } finally { tipBank = ''; } },   // (tip: his catchphrase round one of the bank's tips, this time)
    /** (clips) how open his mouth is now, 0..1 (his voice's loudness), and whether he's mid-line */
    mouthNow: () => (guy.h ? ctx.mouth?.(guy.h) || 0 : 0), get talking() { return lineLive(); },
    /** (tests) the shop's door, outside and in */
    get door() { return plan?.door || null; },
    dispose() {
      if (net) netLeave();
      unplace();
      pop?.unregister?.('calorie');
    },
    /** online: how this screen has him - { mode: 'solo' | 'idle' (computed) | 'mine' (leased here) | 'theirs' (drawn from
     *  the leaseholder's relay), holder, x, z, state, shown, model } (the two-client check: src/dev/netdump.js) */
    view() {
      const h = guy.h;
      return { mode: net ? net.mode : 'solo', holder: net ? net.holder : 0, x: guy.x, z: guy.z, heading: guy.heading, state: guy.state, shown: !!h && h.root?.visible !== false,
        model: h ? (h.calorie ? 'calorie_guy' : 'human') : '', move: h?.moveName || '', pinned: !!plan?.pinned };
    },
    /** (tests) the lines said here lately: [{ t (ms, performance.timeOrigin + now), text, bank, who (-1 him, else a fan),
     *  spoke (said at a body here: its mouth moves) }] */
    get netLines() { return netLines; },
  };
}
