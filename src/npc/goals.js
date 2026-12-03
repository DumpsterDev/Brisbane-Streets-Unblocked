// What someone wants to do next (src/npc/activities.js runs this about once a second per person, staggered; a new
// threat makes everyone near it think at once). Each goal says when it's available, how much it's worth now and the
// action it turns into; the context (built by activities.js) only offers real, reachable destinations, so a goal with
// nowhere to go is simply not available (no escape action with no safe place to escape to).
//   chooseGoal(npc, context, goals) -> goal | null    the best available goal off cooldown; the current one gets a
//                                                       small commitment bonus so nobody keeps changing their mind

export function chooseGoal(npc, context, goals) {
  let best = null;
  let bestScore = -Infinity;
  for (const goal of goals) {
    if (!goal.available(npc, context)) continue;
    const cooldownUntil = npc.goalCooldowns?.[goal.id] ?? -Infinity;
    if (context.now < cooldownUntil) continue;
    // Small commitment bonus prevents constant goal switching.
    const commitment = npc.currentGoalId === goal.id ? 0.15 : 0;
    const score = goal.score(npc, context) + commitment;
    if (score > bestScore) { best = goal; bestScore = score; }
  }
  return best;
}

/** activity words for dialogue and NPC pairing (what they're up to, in a word or two) */
export const ACTIVITY = {
  escape: 'getting_away', rest: 'sitting_on_bench', visit: 'walking', wait_bus: 'waiting_for_bus', meet: 'meeting_someone',
  resume: 'walking', lead_to: 'showing_the_way', follow_player: 'following_someone', wait: 'waiting', browse: 'window_shopping',
};

export const GOALS = [
  {
    id: 'escape', urgent: true, cooldown: 0,
    available: (_, ctx) => Boolean(ctx.threat) && Boolean(ctx.safeDestinationId),
    score: () => 100,
    makeAction: (_, ctx) => ({ type: 'go_to', targetId: ctx.safeDestinationId, reason: 'escape' }),
  },
  {
    // back to what they were doing before something interrupted them (a threat, a chat)
    id: 'resume', cooldown: 5,
    available: (npc, ctx) => !ctx.threat && Boolean(ctx.resume),
    score: () => 0.6,
    makeAction: (_, ctx) => ({ ...ctx.resume }),
  },
  {
    id: 'rest', cooldown: 90,
    available: (npc, ctx) => (npc.needs?.energy ?? 1) < 0.35 && Boolean(ctx.availableBenchId),
    score: npc => 1 - (npc.needs?.energy ?? 1),
    makeAction: (npc, ctx) => ({ type: 'visit_bench', targetId: ctx.availableBenchId, duration_s: ctx.restFor ?? 30 }),
  },
  {
    id: 'meet', cooldown: 150,
    available: (_, ctx) => Boolean(ctx.meet),
    score: () => 0.45,
    makeAction: (_, ctx) => ctx.meet.request,
  },
  {
    id: 'wait_bus', cooldown: 120,
    available: (_, ctx) => Boolean(ctx.busStopHere),
    score: () => 0.3,
    makeAction: (_, ctx) => ({ type: 'wait', duration_s: ctx.waitFor ?? 25, face: ctx.busStopHere.face || null }),
  },
  {
    // passing a lit shop window with nobody at it: stop and look in for a bit (stage 9 street life)
    id: 'browse', cooldown: 75,
    available: (_, ctx) => Boolean(ctx.windowHere),
    score: () => 0.35,
    makeAction: (_, ctx) => ({ type: 'browse', targetId: ctx.windowHere, duration_s: ctx.browseFor ?? 10 }),
  },
  {
    id: 'visit', cooldown: 25,
    available: (_, ctx) => Boolean(ctx.nextDestinationId),
    score: () => 0.25,
    makeAction: (_, ctx) => ({ type: 'go_to', targetId: ctx.nextDestinationId }),
  },
];
