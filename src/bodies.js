// Bodies: people don't walk through each other - and when they touch, it looks like touching.
//
// One pass a frame after everyone has moved (main.js frame(), just before the ragdolls and the camera):
//   - you, on foot, against everyone about: the crowd, crackheads, eshays, the bench sitters and buskers, Mick, QPS
//     officers and the SERT;
//   - crackheads against each other, the crowd, eshays, the locals, Mick and the police.
// An overlap is shared by how readily each body gives way (a ped steps aside - round you, on their footway - a
// crackhead or an eshay less readily, an officer less again, a SERT operator in full kit hardly at all, someone sitting
// on a bench not at all; you shoulder through people, and someone walking into you hardly moves you). Every push is
// resolved against the walls on the spot: a body the wall stops stays put and the next relaxation pass moves the
// other one, so nobody is ever shoved into a building or off the walkable ground. A body that moved is re-placed at
// once (it shows this frame). At the end of the pass you, the crackheads and the people right round you are taken out
// of any wall something else shoved you into this frame (a SERT bump, a car nudging you off the road).
// What owns a close-quarters moment keeps it: an officer diving at you or holding you (src/crime.js), you on the
// ground being cuffed or kicked (bodies only apply while you're up), a fight's own spacing (src/combat.js keeps a
// fighter 0.72 m from his opponent, more than any two bodies here). Two people on different levels (a deck above a
// footpath) don't touch.
//
// The body (2026-10-05, "actual-looking contact"): a capsule across the shoulders, fitted to the MakeHuman meshes
// (TORSO; tools/test_contact.mjs measures the skinned chest and shoulders of every build): wide side to side, shallow
// front to back, scaled by the person's height and build (h.body.scale, h.glb.root.scale: slim / heavy / thin) and
// turned with them. The old 0.28-0.34 m circles kept torsos 18-24 cm apart head on - an invisible force field. Without
// a rigged body (the box-man fallback, you on a Lime, someone sitting) it is the old circle.
// Contact reactions (REACT), you against anyone, once per contact (a per-person cooldown, not every overlapping frame),
// by the closing speed along the contact normal before it is corrected and how square on it is:
//   shift   a slow touch: a small weight shift (their torso, a few cm)
//   brush   a glancing shoulder: both torsos turn the touched shoulder away and both take a small step aside
//   bump    walking straight into them: they lean back and give a step, you lose a bit of your pace
//   stagger jogging straight into them (or a sprinting brush): a big lean, a stumble (ctx.onContact: src/streetlife
//           crash.js nudge - the flinch, a step, a glare, a word), you lose half your pace
//   fall    sprinting straight into them: knocked down (ctx.onContact: the existing knock-down - they're up again in
//           about a second); riding into people stays main.js's rule
//   push    still leaning on them after a while: they step away and say something, once per contact
// Torso reactions are Human.bump (src/people.js: a damped spring on the spine and chest over the walk); steps go through
// the same wall / walkable / water checks as every push. A sprint at a low frame rate can't skip through anyone: your
// move since the last frame is swept (SWEEP) and stopped where the bodies first meet.
//   createBodies(ctx) -> { update(dt), stats, shapes(fn) }
//   ctx: player, col (world.col: resolve), walkable(x, z) (NPC ground), playerWalkable(x, z), playerFree() (not in a
//        Lime mount / photo mode), crackheads, getters peds, locals, eshays, crime, swat, npcAI, pHuman; and (others():
//        f0031/f0032) chars26, markets, missionNpcs, delivery, streetRiders, busPeople, ferryPeople;
//        onContact(o, kind, tier, info)? (info: { closing, rel, nx, nz, x, z, vx, vz }: main.js lines and knock-downs)

const KIND = {               // r: body radius without a rigged body (m); give: how readily it gives way (its share of an overlap; 0: never moves)
  player: { r: 0.28, give: 0.3 },  // (you shoulder people aside; somebody walking into you hardly moves you)
  crack: { r: 0.3, give: 1.2 },
  ped: { r: 0.28, give: 1.4 },
  eshay: { r: 0.3, give: 1 },
  local: { r: 0.3, give: 0 },    // sitting on a bench / busking on a pitch (one who is up and fighting counts as a ped)
  mick: { r: 0.3, give: 1 },
  officer: { r: 0.32, give: 0.6 },
  sert: { r: 0.34, give: 0.3 },
  // f0031/f0032 ("why am I still going through people"): everyone else who stands about is a body too - the 2026
  // characters (tourists, students, locals, the kebab staff, the sizzle queue: src/characters2026_world.js), the crowd
  // standing still (a talk, a sequence: peds mode 'hold'), market stallholders, mission NPCs, delivery riders and kids
  // off their bikes, bus passengers running off, CityCat passengers ashore. Planted (stand): not shoved along -
  // their torso leans and they have a word (REACT), you stop against them; never inside them
  stand: { r: 0.3, give: 0 },
  walker: { r: 0.28, give: 0.8 },   // (on foot and moving under someone else's script: a runner, a rider walking off)
};
// The torso at body scale 1 (m), two capsules across the body: the chest (W its half-width, R its half-depth, F how far
// its middle sits forward of the feet) and the shoulder bar (Ws half-width to the outside of the upper arms, Rs its
// half-depth, Fs forward). Measured on assets/human.glb (66-84 % of the standing height, Idle / Walk / Run): a man's
// chest is 0.16-0.19 deep in front and 0.06-0.12 behind out to 0.14-0.15 either side, then the shoulders and upper arms
// only 0.06-0.09 in front and 0.03-0.06 behind out to 0.23-0.25. One capsule can't be both: fitted to the front and the
// sides, its round ends stood 6 cm proud of the shoulders, so a shoulder brush stopped short. A woman's chest is
// shallower (0.13-0.17 / 0.05-0.07); a SERT operator's plate carrier 0.26-0.27 in front, 0.13-0.15 behind
export const TORSO = Object.freeze({ W: 0.18, R: 0.13, F: 0.035, Ws: 0.245, Rs: 0.065, Fs: 0.01,
  woman: Object.freeze({ W: 0.165, R: 0.115, F: 0.045 }), sert: Object.freeze({ W: 0.23, R: 0.2, F: 0.065 }) });
// contact tiers (m/s, see above): rel below shift is a slow touch; a contact less square on than glance (cos of the
// angle between the closing velocity and the normal) is a brush; straight on, closing below bump is a bump, below fall
// a stagger, then a fall. cooldown: s before the same person reacts to you again; push: s of leaning on them before
// they step away; gone: s apart that ends a contact
export const REACT = Object.freeze({ shift: 0.9, glance: 0.72, bump: 2.3, fall: 4.5, cooldown: 1.2, push: 0.8, gone: 0.25 });
// what each tier does: k = their torso bump (Human.bump), you = yours, step = m they're moved along the normal (over
// 0.3 s), slow = share of your speed into them you lose, side = m/s of sideways shove for you (a brush)
const TIER = {
  shift: { k: 0.18, you: 0.08, step: 0.04, slow: 0.15, side: 0 },
  brush: { k: 0.32, you: 0.22, step: 0.12, slow: 0.1, side: 0.55 },
  bump: { k: 0.5, you: 0.2, step: 0.14, slow: 0.35, side: 0 },
  stagger: { k: 0.85, you: 0.35, step: 0.22, slow: 0.55, side: 0 },
  fall: { k: 0.9, you: 0.45, step: 0, slow: 0.45, side: 0 },
  push: { k: 0.35, you: 0.1, step: 0.3, slow: 0, side: 0 },
};
const NEAR = 40;          // m from you: bodies further out are left alone (hidden / not in view)
const LEVEL = 1.2;        // m of height between two bodies: different levels, no contact
const PASSES = 3;         // relaxation passes (a crackhead squeezed between you and a wall settles in the frame)
const WALL_R = 0.3, PLAYER_WALL_R = 0.25, RIDE_R = 0.45;
const PACK_BACK = 0.25;    // m behind the feet a backpack's back stands (src/people.js L.backpack: z -0.18, 0.14 deep)
const ONFOOT_DELIVERY = new Set(['chase', 'reclaim', 'walkoff']);   // src/delivery.js rider states off the bike
const SWEEP = { min: 0.1, step: 0.06, max: 3 };   // m: your move swept in step m pieces when it's over min (under max: not a teleport)
const STEP_T = 0.3;       // s a reaction step takes
const SHOULDER = 0.85;     // a contact further out than this share of the chest's half-width is on the shoulder: a brush
const DRAG = 0.8;         // how much of the sliding along a contact twists the torsos (Human.bump t), as a share of the push

export function createBodies(ctx) {
  const player = ctx.player;
  const pool = [];          // entries, reused frame to frame (no allocation in the loop)
  let n = 0, nAct = 0;
  const act = [];           // the entries that push others: you and the crackheads
  const tmp = { x: 0, z: 0 };
  // walled: held by a wall mid-push; unwalled: taken out of a wall something else shoved them into (lastUnwalled: who)
  const stats = { bodies: 0, pushes: 0, sidesteps: 0, walled: 0, unwalled: 0, lastUnwalled: '', frames: 0, swept: 0,
    react: { shift: 0, brush: 0, bump: 0, stagger: 0, fall: 0, push: 0 }, last: null };
  const PREV = new WeakMap();    // body -> { x, z, f }: where it was at the end of the last pass (its own speed)
  const TOUCH = new Map();       // body -> { seen, start, react, push, pushed }: contacts with you
  const steps = [];              // reaction steps under way: { o, kind, vx, vz, t, y }
  const SW = { x: 0, z: 0, f: -9 };
  let clock = 0, dtNow = 1 / 60;

  function add(kind, o, h, fixed = false) {
    if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.z)) return null;
    if (h && (h.rag || (h.root && !h.root.visible))) return null;
    const dx = o.x - player.x, dz = o.z - player.z;
    if (dx > NEAR || dx < -NEAR || dz > NEAR || dz < -NEAR) return null;
    const e = pool[n] || (pool[n] = { kind: '', K: null, o: null, h: null, x0: 0, z0: 0, y: 0, r: 0, L: 0, f: 0, hd: 0, give: 0, moved: false, ai: -1, vx: 0, vz: 0 });
    e.kind = kind; e.K = KIND[kind]; e.o = o; e.h = h || null; e.x0 = o.x; e.z0 = o.z; e.lat0 = o.latE; e.moved = false;
    e.give = fixed ? 0 : e.K.give;
    e.y = kind === 'player' ? (player.y || 0) : h && h.root ? h.root.position.y : 0;
    shape(e);
    // its own speed this frame: yours as you're steering; anyone else's from where the last pass left them
    if (kind === 'player') { e.vx = (player.vx || 0) + (player.kx || 0); e.vz = (player.vz || 0) + (player.kz || 0); }
    else { const p = PREV.get(o); if (p && p.f === stats.frames - 1 && dtNow > 0) { e.vx = (o.x - p.x) / dtNow; e.vz = (o.z - p.z) / dtNow; } else { e.vx = 0; e.vz = 0; } }
    n++;
    e.ai = -1;
    if (kind === 'player' || kind === 'crack') { e.ai = nAct; act[nAct++] = e; }
    return e;
  }
  // the torso of entry e (TORSO), turned with them (hd: the way they face, as drawn): part 0 the chest capsule, part 1
  // the shoulder bar (np: how many parts; one round body without a rigged one). Each: L half its spine across the body,
  // r its radius, f its forward offset. ext: the furthest it reaches from their feet (the broad phase)
  function shape(e) {
    // (h.rigged / h._rs: a rigged person's build without reaching for the rig itself - someone drawn by the GPU crowd,
    //  src/crowd, has none, and h.glb would build them one)
    const h = e.h, rigged = !!h && (h.rigged ?? !!h.glb);
    e.hd = h?.root?.rotation ? h.root.rotation.y : Number.isFinite(e.o.heading) ? e.o.heading : 0;
    if (!rigged || !h.body || e.kind === 'local') { circle(e, e.K.r); return; }
    const rs = h._rs || [h.glb?.root?.scale?.x || 1, 1, h.glb?.root?.scale?.z || 1];
    const s = h.body.scale.y || 1, sx = (rs[0] || 1) * s, sz = (rs[2] || 1) * s;
    const C0 = h.look?.sert ? TORSO.sert : h.look?.female ? TORSO.woman : TORSO;
    e.r0 = C0.R * sz; e.L0 = Math.max(0, C0.W * sx - e.r0); e.f0 = C0.F * sz;
    // a day pack on their back (src/people.js: 0.14 deep, its back 0.25 behind the spine) - f0032: you stood in a
    // tourist's backpack. The chest capsule reaches back over it (front unchanged, about as wide)
    if (h.look?.backpack && !h.look?.sert) {
      const front = (C0.F + C0.R) * sz, back = PACK_BACK * sz;
      e.r0 = (front + back) / 2; e.f0 = (front - back) / 2; e.L0 = Math.max(0, C0.W * sx - e.r0);
    }
    e.r1 = TORSO.Rs * sz; e.L1 = Math.max(0, TORSO.Ws * sx - e.r1); e.f1 = TORSO.Fs * sz; e.np = 2;
    e.ext = Math.max(e.L0 + e.r0 + Math.abs(e.f0), e.L1 + e.r1 + Math.abs(e.f1));
  }
  function circle(e, r) { e.r0 = r; e.L0 = 0; e.f0 = 0; e.np = 1; e.ext = r; }
  function gather() {
    n = 0; nAct = 0;
    const free = !player.driving && !player.onTrain && !(player.down > 0) && player.hp > 0 && (!ctx.playerFree || ctx.playerFree());   // (on a train the ride has you: pushed out of a wall beside the track, the ride took it for a teleport and dropped you off mid-trip, 2026-11-05)
    if (free && !player.riding) add('player', player, ctx.pHuman);
    else if (free) {                   // on a Lime / e-bike, slower than a knock-down (main.js): people step out of the way
      const e = add('player', player, null, true);
      if (e) circle(e, RIDE_R);
    }
    for (const c of ctx.crackheads || []) if (c.state !== 'gone' && c.state !== 'down') add('crack', c, c.h);
    const peds = ctx.peds?.list;
    if (peds) for (const p of peds) if (!(p.down > 0)) add(p.mode === 'sit' ? 'local' : p.mode === 'hold' && !p.ctrl ? 'stand' : 'ped', p, p.h, p.mode === 'sit');   // (sitting on a seat: not pushed off it; stopped to talk: planted)
    const loc = ctx.locals?.list;
    if (loc) for (const o of loc) if (!(o.down > 0)) add(o.ctrl ? 'ped' : 'local', o, o.h, !o.ctrl);
    const esh = ctx.eshays?.list;
    if (esh) for (const m of esh) if (m.state === 'ok' || m.state === 'flee') add('eshay', m, m.h);
    const ai = ctx.npcAI, mick = ai?.mick, mh = ai?.human;   // (src/npcai.js: Mick and his Human)
    if (mick && mick.state !== 'down') add('mick', mick, mh);
    const off = ctx.crime?.S?.officers;
    if (off) for (const o of off) if (!(o.down > 0)) add('officer', o, o.h);
    const sert = ctx.swat?.officers;
    if (sert) for (const s of sert) if (!(s.down > 0)) add('sert', s, s.h);
    others();
  }
  // everyone else on foot (KIND.stand / walker). Their owners place them from o.x / o.z every frame (or keep them where
  // they were put): a push moves them and the end of the pass re-places the body
  function others() {
    const c26 = ctx.chars26?.list;                     // standing (not at the wheel of a parked car: in its collider)
    if (c26) for (const c of c26) if (c.h && c.pose === 'stand' && !(c.down > 0)) add('stand', c, c.h);
    const mk = ctx.markets?.list;                      // a stallholder behind the stall (the stall's own collider in front)
    if (mk) for (const m of mk) if (m.humans?.length) for (const p of m.humans) if (p.h?.root?.visible) add('stand', p, p.h);
    const mn = ctx.missionNpcs;                        // mission NPCs (src/missions/index.js): standing, walking, fleeing
    if (mn) for (const o of mn) if (o.h && !o.dead && !(o.down > 0) && o.visible !== false && o.pose !== 'sit') add(o.speed > 0.3 ? 'walker' : 'stand', o, o.h);
    const dl = ctx.delivery?.riders;                   // delivery riders off the bike (chasing you, walking off)
    if (dl) for (const r of dl) if (r.h && !r.gone && ONFOOT_DELIVERY.has(r.state)) add('walker', r, r.h);
    const ag = ctx.streetRiders?.agents;               // Lime riders / kids walking off without their bikes (src/streetlife/riders.js;
    if (ag) for (const a of ag) if (a.h && !a.gone && !(a.down > 0) && a.state === 'walkoff') add('walker', a, a.h);   // astride one: its own 0.55 m)
    const bj = ctx.busPeople;                          // bus passengers piling out (src/busjack.js)
    if (bj) for (const p of bj) if (p.h && !(p.delay > 0)) add('walker', p, p.h);
    const fp = ctx.ferryPeople;                        // CityCat passengers ashore (src/ferry/index.js: running off)
    if (fp) for (const p of fp) if (p.h && !(p.delay > 0) && p.mode === 'run') add('walker', p, p.h);
  }
  // hands-on police own the gap to you: the dive (tackle) has to reach you, the grip holds you at arm's length
  function policeOwns(e) {
    if (e.kind !== 'officer') return false;
    const o = e.o;
    return o.tackleT > 0 || o.mode === 'grab' || o.mode === 'cuff' || ctx.crime?.S?.grabber === o;
  }
  // the clear distance between two bodies standing at (ax0, az0) and (bx0, bz0) (- when they overlap): the closest pair of
  // their parts. C: the closest points of that pair's spines (C.ax, az on a; C.bx, bz on b), C.d their distance
  const C = { ax: 0, az: 0, bx: 0, bz: 0, d: 0 };
  const C2 = { ax: 0, az: 0, bx: 0, bz: 0 };
  function gap(a, b, ax0, az0, bx0, bz0) {
    let best = Infinity;
    for (let i = 0; i < a.np; i++) for (let j = 0; j < b.np; j++) {
      const La = i ? a.L1 : a.L0, ra = i ? a.r1 : a.r0, fa = i ? a.f1 : a.f0, Lb = j ? b.L1 : b.L0, rb = j ? b.r1 : b.r0, fb = j ? b.f1 : b.f0;
      const d = closest(a.hd, fa, La, ax0, az0, b.hd, fb, Lb, bx0, bz0), g = d - ra - rb;
      if (g < best) { best = g; C.ax = C2.ax; C.az = C2.az; C.bx = C2.bx; C.bz = C2.bz; C.d = d; }
    }
    return best;
  }
  // the closest points of two capsule spines (segments across the body, t in [-L, L], f forward of the feet): C2; their distance
  function closest(ha, fa, La, ax0, az0, hb, fb, Lb, bx0, bz0) {
    const sa = Math.sin(ha), ca = Math.cos(ha), sb = Math.sin(hb), cb = Math.cos(hb);
    const pax = ax0 + sa * fa, paz = az0 + ca * fa, ux = ca, uz = -sa;    // (u: the body's left)
    const pbx = bx0 + sb * fb, pbz = bz0 + cb * fb, vx = cb, vz = -sb;
    const rx = pax - pbx, rz = paz - pbz;
    let s = 0, t = 0;
    if (La <= 0 && Lb <= 0) { s = 0; t = 0; }
    else if (La <= 0) t = clampL(-(rx * vx + rz * vz), Lb);
    else if (Lb <= 0) s = clampL(-(rx * ux + rz * uz), La);
    else {
      const bdot = ux * vx + uz * vz, c1 = rx * ux + rz * uz, f1 = rx * vx + rz * vz, den = 1 - bdot * bdot;
      s = den > 1e-6 ? clampL((bdot * f1 - c1) / den, La) : 0;
      t = clampL(bdot * s + f1, Lb);
      s = clampL(bdot * t - c1, La);
    }
    C2.ax = pax + ux * s; C2.az = paz + uz * s; C2.bx = pbx + vx * t; C2.bz = pbz + vz * t;
    return Math.hypot(C2.bx - C2.ax, C2.bz - C2.az);
  }
  const clampL = (v, L) => (v < -L ? -L : v > L ? L : v);
  function pair(a, b, first) {
    if (a.give + b.give <= 0) return;
    const reach = a.ext + b.ext;
    let dx = b.o.x - a.o.x, dz = b.o.z - a.o.z;
    if (dx > reach || dx < -reach || dz > reach || dz < -reach) return;
    const g0 = gap(a, b, a.o.x, a.o.z, b.o.x, b.o.z);
    if (g0 >= 0) return;
    if (Math.abs(a.y - b.y) > LEVEL) return;
    if ((a.kind === 'player' && policeOwns(b)) || (b.kind === 'player' && policeOwns(a))) return;
    let nx, nz;
    const d = C.d;
    if (d > 1e-4) { nx = (C.bx - C.ax) / d; nz = (C.bz - C.az) / d; }
    else {                                                   // spines crossing: apart along the line between them
      let l = Math.hypot(dx, dz);
      if (l < 1e-4) { dx = Math.sin(a.hd) || 1; dz = Math.cos(a.hd); l = Math.hypot(dx, dz); }   // dead centre
      nx = dx / l; nz = dz / l;
    }
    const over = -g0, g = a.give + b.give;
    if (first && a.kind === 'player' && a.h) touch(a, b, nx, nz);
    if (a.give > 0) shove(a, -nx, -nz, over * a.give / g);
    if (b.give > 0) shove(b, nx, nz, over * b.give / g);
    stats.pushes++;
  }
  // move body e by k along (ux, uz) (away from the other one). A pedestrian on their footway who walked into someone
  // steps round them instead: the push goes sideways, into their lateral place on the path (src/osm/peds.js p.latE,
  // which eases back to their usual line), since their path would just walk them straight back in
  function shove(e, ux, uz, k) {
    const o = e.o;
    if (e.kind === 'ped' && o.edge !== undefined && !o.ctrl && !o.waiting && !o.rejoin && Number.isFinite(o.latE)) {
      const hx = Math.sin(o.heading), hz = Math.cos(o.heading);
      if (ux * hx + uz * hz < -0.3) {                  // pushed back against the way they walk: the other body is ahead
        const lx = hz, lz = -hx;                       // their lateral axis (+ = p.latE)
        const side = ux * lx + uz * lz >= 0 ? 1 : -1;  // round the side they're already pushed to
        const m = k * 1.3;
        o.x += lx * side * m; o.z += lz * side * m; o.latE += side * m;
        e.moved = true; stats.sidesteps++;
        return;
      }
    }
    o.x += ux * k; o.z += uz * k; e.moved = true;
  }

  // ---- contact with you: one reaction per contact (REACT, TIER)
  function touch(a, b, nx, nz) {
    const o = b.o;
    let T = TOUCH.get(o);
    if (!T) { T = { seen: -9, start: 0, react: -9, push: 0, pushed: false }; TOUCH.set(o, T); }
    const fresh = clock - T.seen > REACT.gone;
    T.seen = clock;
    const rvx = a.vx - b.vx, rvz = a.vz - b.vz, closing = rvx * nx + rvz * nz, rel = Math.hypot(rvx, rvz);
    if (fresh) {
      T.start = clock; T.push = 0;
      if (clock - T.react < REACT.cooldown) return;          // (back in straight away: the same contact, as far as they care)
      T.pushed = false;
      const direct = rel > 0.05 ? closing / rel : 1;
      let tier;
      if (rel < REACT.shift || closing <= 0) tier = 'shift';
      else if (direct < REACT.glance || shoulder(a) || shoulder(b)) tier = rel >= REACT.fall ? 'stagger' : 'brush';
      else tier = closing < REACT.bump ? 'bump' : closing < REACT.fall ? 'stagger' : 'fall';
      T.react = clock;
      react(a, b, tier, nx, nz, Math.max(0, closing), rel);
      return;
    }
    // still touching: leaning on them (your own speed into them)
    const into = a.vx * nx + a.vz * nz;
    if (into > 0.4) T.push += dtNow; else T.push = Math.max(0, T.push - dtNow);
    if (T.push > REACT.push && !T.pushed) { T.pushed = true; T.react = clock; react(a, b, 'push', nx, nz, into, rel); }
  }
  // did the contact (the middle of C) land on e's shoulder - out past its chest - rather than square on its chest?
  function shoulder(e) {
    if (e.np < 2) return false;
    const cx = (C.ax + C.bx) / 2 - e.o.x, cz = (C.az + C.bz) / 2 - e.o.z;
    return Math.abs(cx * Math.cos(e.hd) - cz * Math.sin(e.hd)) > (e.L0 + e.r0) * SHOULDER;
  }
  function react(a, b, tier, nx, nz, closing, rel) {
    const R = TIER[tier], o = b.o, h = b.h;
    const cx = (C.ax + C.bx) / 2, cz = (C.az + C.bz) / 2;
    stats.react[tier]++;
    stats.last = { tier, kind: b.kind, closing: +closing.toFixed(2), rel: +rel.toFixed(2), t: +clock.toFixed(2) };
    // their torso, yours: leaning along the normal, twisted by the push and by the drag along it (passing someone, your
    // shoulder takes theirs with it the way you are going)
    const rvx = a.vx - b.vx, rvz = a.vz - b.vz, cl = rvx * nx + rvz * nz, sc = rel > 0.05 ? DRAG / rel : 0;
    const tx = (rvx - cl * nx) * sc, tz = (rvz - cl * nz) * sc;
    h?.bump?.(nx, nz, R.k, cx, cz, tx, tz);
    a.h?.bump?.(-nx, -nz, R.you, cx, cz, -tx, -tz);
    // you: some of your speed into them goes; a brush shoves you a little aside
    const pushed = !ctx.playerPushed || ctx.playerPushed();   // (online: the room's body is not shoved by a local crowd)
    if (pushed && R.slow > 0 && closing > 0) { player.vx -= nx * closing * R.slow; player.vz -= nz * closing * R.slow; }
    if (pushed && R.side > 0) { player.kx = (player.kx || 0) - nx * R.side; player.kz = (player.kz || 0) - nz * R.side; }
    // them: a step along the push (not someone sitting, a SERT operator hardly)
    const step = b.give > 0 ? R.step * Math.min(1, b.give / 1.2) : 0;
    if (step > 0) addStep(o, b.kind, nx * step / STEP_T, nz * step / STEP_T, b.y);
    try { ctx.onContact?.(o, b.kind, tier, { closing, rel, nx, nz, x: cx, z: cz, vx: player.vx, vz: player.vz }); } catch (err) { console.warn('bodies onContact', err); }
  }
  function addStep(o, kind, vx, vz, y) {
    for (const s of steps) if (s.o === o) { s.vx = vx; s.vz = vz; s.t = STEP_T; return; }
    if (steps.length < 16) steps.push({ o, kind, vx, vz, t: STEP_T, y });
  }
  // a reaction step this frame: out of no wall, onto no ground they can't stand on, into no water; a ped on their
  // footway takes it sideways into their place on the path (p.latE eases back to their line), the rest of it along
  function runSteps(dt) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i], o = s.o, k = Math.min(dt, s.t);
      s.t -= dt;
      const gone = !Number.isFinite(o.x) || o.down > 0 || !!o.h?.rag;
      if (s.t <= 0 || gone) steps.splice(i, 1);                // (its last piece still moves them, below)
      if (!(k > 0) || gone) continue;
      let dx = s.vx * k, dz = s.vz * k;
      const onPath = s.kind === 'ped' && o.edge !== undefined && !o.ctrl && Number.isFinite(o.latE);
      let dl = 0;
      if (onPath) { const hx = Math.sin(o.heading), hz = Math.cos(o.heading); dl = dx * hz - dz * hx; dx = hz * dl; dz = -hx * dl; }
      tmp.x = o.x + dx; tmp.z = o.z + dz;
      ctx.col?.resolve?.(tmp, WALL_R, s.y);
      const W = ctx.peds?.W;
      if ((ctx.walkable && !ctx.walkable(tmp.x, tmp.z)) || (W?.isWater && W.isWater(tmp.x, tmp.z))) { if (s.t > 0) steps.splice(i, 1); continue; }   // (not if it went above)
      o.x = tmp.x; o.z = tmp.z;
      if (onPath) o.latE += dl;
      if (o.h?.root && !o.h.rag) { o.h.root.position.x = o.x; o.h.root.position.z = o.z; }
    }
  }
  // your move since the last pass, swept: stopped at the first body it meets (a sprint at 20 fps is 0.37 m a frame,
  // more than a torso is deep: it went straight through)
  function sweepPlayer() {
    const pe = nAct && act[0].kind === 'player' ? act[0] : null;
    if (!pe || SW.f !== stats.frames - 1 || !pe.h) return;
    const mx = player.x - SW.x, mz = player.z - SW.z, travel = Math.hypot(mx, mz);
    if (travel < SWEEP.min || travel > SWEEP.max) return;
    const N = Math.ceil(travel / SWEEP.step);
    let hitK = N;
    for (let j = 0; j < n; j++) {
      const b = pool[j];
      if (b === pe || b.give + pe.give <= 0 || Math.abs(pe.y - b.y) > LEVEL || policeOwns(b)) continue;
      const reach = pe.ext + b.ext + 0.1 + travel;
      if (Math.abs(b.o.x - player.x) > reach || Math.abs(b.o.z - player.z) > reach) continue;
      for (let k = 1; k < hitK; k++) {
        const t = k / N;
        if (gap(pe, b, SW.x + mx * t, SW.z + mz * t, b.o.x, b.o.z) < 0) { hitK = k; break; }
      }
    }
    if (hitK < N) { const t = hitK / N; player.x = pe.x0 = SW.x + mx * t; player.z = pe.z0 = SW.z + mz * t; stats.swept++; }
  }
  // a body this pass moved: out of the walls now, and never off the ground it may stand on (then it stays where it
  // was). Held by a wall (or the edge of the walkable ground), it gives no more this frame: the other body takes the
  // rest of the overlap in the next pass
  function settle(e) {
    const o = e.o, me = e.kind === 'player';
    tmp.x = o.x; tmp.z = o.z;
    let held = false;
    if (ctx.col?.resolve?.(tmp, me ? PLAYER_WALL_R : WALL_R, e.y)) { stats.walled++; held = true; }
    const ok = me ? ctx.playerWalkable || ctx.walkable : ctx.walkable;
    if (ok && !ok(tmp.x, tmp.z) && ok(e.x0, e.z0)) { tmp.x = e.x0; tmp.z = e.z0; held = true; }
    // nobody else is shoved into the water (a pond, the Streets Beach lagoon, the fountain: src/osm/data.js isWater);
    // you can wade in yourself
    const W = me ? null : ctx.peds?.W;
    if (W?.isWater && W.isWater(tmp.x, tmp.z) && !W.isWater(e.x0, e.z0)) { tmp.x = e.x0; tmp.z = e.z0; held = true; }
    o.x = tmp.x; o.z = tmp.z;
    if (held) { e.give = 0; if (e.lat0 !== undefined) o.latE = e.lat0; }   // (a ped's sidestep into a wall: not onto that line either)
  }

  function update(dt) {
    stats.frames++;
    dtNow = dt > 0 ? dt : dtNow; clock += dt > 0 ? dt : 0;
    if (steps.length) runSteps(dt);
    gather();
    stats.bodies = n;
    sweepPlayer();
    let any = false;
    for (let pass = 0; pass < PASSES && nAct; pass++) {
      let hit = false;
      for (let i = 0; i < nAct; i++) {
        const a = act[i];
        for (let j = 0; j < n; j++) {
          const b = pool[j];
          if (b === a) continue;
          if (b.ai >= 0 && b.ai < i) continue;   // (each pair of pushers once)
          const before = stats.pushes;
          pair(a, b, pass === 0);
          if (stats.pushes !== before) hit = true;
        }
      }
      if (!hit) break;
      any = true;
      for (let j = 0; j < n; j++) if (pool[j].moved) settle(pool[j]);
    }
    // the end of the frame: you (on foot), the crackheads and the people right round you are out of every wall,
    // whoever shoved you (a SERT operator's bump, a car easing you off the road, a ped side-stepping you: not every
    // module resolves its shoves)
    for (let j = 0; j < n; j++) {
      const e = pool[j];
      if (e.moved) continue;                              // (settled above)
      const net = e.kind === 'player' ? !player.riding : e.kind === 'crack'
        || (e.kind === 'ped' && Math.abs(e.o.x - player.x) < 1.4 && Math.abs(e.o.z - player.z) < 1.4);
      if (!net) continue;
      tmp.x = e.o.x; tmp.z = e.o.z;
      if (ctx.col?.resolve?.(tmp, e.kind === 'player' ? PLAYER_WALL_R : WALL_R, e.y)) {
        const m = Math.abs(tmp.x - e.o.x) + Math.abs(tmp.z - e.o.z);
        e.o.x = tmp.x; e.o.z = tmp.z; e.moved = any = true;
        if (m > 0.002) { stats.unwalled++; stats.lastUnwalled = e.kind; }   // (not just resting against a wall)
      }
    }
    // where everyone ended up (their speed next frame), and where you did (the sweep)
    for (let j = 0; j < n; j++) {
      const o = pool[j].o;
      let p = PREV.get(o);
      if (!p) { p = { x: 0, z: 0, f: 0 }; PREV.set(o, p); }
      p.x = o.x; p.z = o.z; p.f = stats.frames;
    }
    if (nAct && act[0].kind === 'player') { SW.x = player.x; SW.z = player.z; SW.f = stats.frames; }
    if (TOUCH.size > 64) for (const [o, T] of TOUCH) if (clock - T.seen > 5 && clock - T.react > 5) TOUCH.delete(o);
    if (!any) return;
    // re-place what moved so it shows this frame (their owners placed them before this pass)
    for (let j = 0; j < n; j++) {
      const e = pool[j];
      if (!e.moved || !e.h || e.h.rag || !e.h.root) continue;
      e.h.root.position.x = e.o.x; e.h.root.position.z = e.o.z;
    }
  }
  /** every body's collider this frame (src/colview.js, tools/test_contact.mjs): fn(kind, x, z, heading, parts, o) with
   *  parts = [L, r, f] per capsule (2 for a rigged body: chest, shoulders; 1 round one otherwise) */
  const PARTS = [[0, 0, 0], [0, 0, 0]], PART1 = [PARTS[0]], PART2 = PARTS;
  function shapes(fn) {
    for (let j = 0; j < n; j++) {
      const e = pool[j];
      PARTS[0][0] = e.L0; PARTS[0][1] = e.r0; PARTS[0][2] = e.f0; PARTS[1][0] = e.L1; PARTS[1][1] = e.r1; PARTS[1][2] = e.f1;
      fn(e.kind, e.o.x, e.o.z, e.hd, e.np === 2 ? PART2 : PART1, e.o);
    }
  }
  return { update, stats, shapes };
}
