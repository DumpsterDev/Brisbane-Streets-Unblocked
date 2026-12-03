// The shared hit reaction (2026-10-24, the owner: "EVERYONE in the game can be hit by every weapon ... one shared
// hit-reaction hook that every character system plugs into, so future characters get it automatically").
//
// Who can be hit: combat.js's target registry (combat.addTargets(name, { who, each, hit, weaponOnly })). Every
// provider there is a target for the street weapons (combat.strikeAt); a provider's `who` picks the voice and style:
//   'ped' (anyone without a who: passers-by, the AI-talking crowd, mission and street-moment people, crackheads,
//   riders), 'cop', 'sert', 'eshay', 'mick'. A new character system that registers a provider is hit-able at once, and
//   reacts with the generic ped lines unless it gives itself a `who` with banks in src/weapon_lines.js.
//
// react(who, o, weapon, x, z): the victim's line (their bank for that weapon, in a voice of their sex where the bank has
// both), and now and then a passer-by's laugh or "Oi! Leave him alone!" a beat later, with a nearby person pointing or
// laughing. No allocations: one pending bystander slot, a fixed scan.
import { createWeaponVoice, WEAPON_BANKS } from './weapon_lines.js';
import { WEAPONS } from './weapons_core.js';

const BANK_WHO = { cop: 1, eshay: 1 };   // (per-weapon banks; sert / mick: one bank each; everyone else: ped_<weapon>)

/** ctx: { subtitle, sfx, peds() -> { list }, player, random } */
export function createHitReact(ctx) {
  const voice = createWeaponVoice(ctx);
  const rand = ctx.random || Math.random;
  const by = { t: -1, x: 0, z: 0, laugh: true, weapon: null };
  const stats = { reacts: 0, byWho: {}, bystanders: 0 };
  function bankFor(who, weapon) {
    // the weapon's line family (WEAPONS[id].bank, src/weapons_core.js); one without its own lines yet: the thong's
    const d = WEAPONS[weapon], w = d ? d.bank || d.id : 'thong';
    if (who === 'sert' || who === 'mick') return who;
    const pre = BANK_WHO[who] ? who : 'ped';
    return WEAPON_BANKS[`${pre}_${w}`] ? `${pre}_${w}` : `${pre}_thong`;
  }
  /** the victim o (who: its provider's kind) just copped `weapon` at (x, z) */
  function react(who, o, weapon, x, z) {
    stats.reacts++; stats.byWho[who || 'ped'] = (stats.byWho[who || 'ped'] || 0) + 1;
    const female = o?.h?.look ? !!o.h.look.female : o?.female ?? null;
    voice.say(bankFor(who, weapon), { x, z, female, key: who || 'ped' });
    // the people about: a laugh or a telling-off, a beat later (not every time)
    if (by.t < 0 && rand() < (who === 'cop' || who === 'sert' ? 0.25 : 0.4)) {
      by.t = 1.0 + rand() * 0.5; by.x = x; by.z = z; by.weapon = weapon; by.laugh = who === 'cop' || who === 'sert' || who === 'eshay' ? rand() < 0.8 : rand() < 0.6;
    }
  }
  function bystander() {
    // the nearest passer-by within 18 m of the hit (not the one hit): they turn it into a laugh or a point
    let best = null, bd = 18 * 18;
    for (const p of ctx.peds?.()?.list || []) {
      if (p.ctrl || p.down > 0 || !p.h?.root?.visible) continue;
      const dx = p.x - by.x, dz = p.z - by.z, d = dx * dx + dz * dz;
      if (d > 4 && d < bd) { bd = d; best = p; }
    }
    if (!best) return;
    const L = voice.say(by.laugh ? 'by_laugh' : 'by_oi', { x: best.x, z: best.z, female: best.h?.look ? !!best.h.look.female : null, weapon: by.weapon, key: 'by' });
    if (L) { stats.bystanders++; best.h?.gesture?.(by.laugh ? 'laugh' : 'point'); }
  }
  function update(dt) {
    voice.update(dt);
    if (by.t >= 0 && (by.t -= dt) < 0) bystander();
  }
  return { react, update, bankFor, voice, stats };
}
