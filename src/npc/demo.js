// Reproducible in-game demonstrations of everyday NPC life (browser console, while playing):
//   __game.npc.demo.status()          what the people within 40 m of you are doing
//   __game.npc.demo.escort('Anzac Square')   the nearest person shows you the way there (follow them; they wait for you)
//   __game.npc.demo.sit()             the nearest person walks to the nearest free seat and sits down a while
//   __game.npc.demo.scare()           danger where you stand: people near you get up and get away to somewhere safe
//   __game.npc.demo.save() / load()   the people who matter, saved to and restored from this browser
// Talking (T) to someone and asking the way ("How do I get to the Mall?") is the same escort, offered by the person
// themself through the agent service (or its offline rules when no model is running).
export function createNpcDemo({ life, dest, peds, player, save, load }) {
  const nearest = (filter = () => true) => peds.list.filter(p => !(p.down > 0) && !p.ctrl && filter(p))
    .sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z))[0] || null;
  const who = p => ({ id: p.npcIdentity?.id, doing: p.activity || p.mode, action: life.current(p)?.request.type || null,
    target: life.current(p)?.request.targetId || null, d: +Math.hypot(p.x - player.x, p.z - player.z).toFixed(1) });
  return {
    status() {
      return peds.list.filter(p => Math.hypot(p.x - player.x, p.z - player.z) < 40).map(who).sort((a, b) => a.d - b.d);
    },
    escort(name = 'Anzac Square') {
      const key = String(name).toLowerCase();
      const d = [...dest.all.values()].filter(x => (x.name || '').toLowerCase().includes(key))
        .sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z))[0];
      if (!d) return `no destination called ${name}`;
      const p = nearest(q => q.mode === 'roam' || q.mode === 'hold');
      if (!p) return 'nobody near';
      const r = life.command(p, { type: 'lead_to', targetId: d.id });
      if (r.accepted) life.promote(p);
      return { ...r, who: who(p), to: d.name, metres: Math.round(Math.hypot(d.x - p.x, d.z - p.z)) };
    },
    sit() {
      const p = nearest(q => q.mode === 'roam');
      if (!p) return 'nobody near';
      const s = dest.freeSeatNear(p, p.x, p.z, 80, p.npcIdentity?.id, life.clock);
      if (!s) return 'no free seat near them';
      return { ...life.command(p, { type: 'visit_bench', targetId: s.id, duration_s: 40 }, { explicit: false }), who: who(p) };
    },
    scare(r = 20) { life.threat(player.x, player.z, r, 15, 'demo'); return `danger at your feet for 15 s (r ${r} m)`; },
    save: () => save?.(), load: () => load?.(),
  };
}
