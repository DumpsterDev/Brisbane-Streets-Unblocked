// The sound of the people at the stations and on the trains (2026-11-07): reuses what the game has. Footsteps of whoever's walking near you (synthesised, as your own), the crowd's murmur where a lot of them are (the game's walla, src/audio.js
// crowd emitter), now and then a phone's two notes from someone looking at theirs, and now and then a bit of someone's phone call (the recorded heard_phone_* lines of src/overheard.js, the same voices, through src/reactions.js). No new recordings, no
// downloads. Nothing here sends anything: it hears what src/rail/peopledraw.js has drawn near you; when is a function of the service's clock, so two players standing together hear the same call from the same person's mouth at the same moment.
//   const S = createPeopleSound({ sfx, D, svc, Reactions, chatter, quiet })
//   S.update(dt, cam)    once a step
//   S.spot               where the murmur should be (src/audio.js reads it: x, z, n), or null
//   S.stats, S.dispose()
import { hash3 } from './passengers.js';

export const PEOPLE_SOUND = Object.freeze({
  stepR: 9,        // m footsteps are heard
  stepsPerS: 7,    // the most a second
  stepVol: 0.05,
  murmurR: 18, murmurN: 4,   // m; how many people make a murmur
  phoneEvery: 34, phoneR: 11, phoneVol: 0.05,     // s between two phone notes (a slot of the clock); m
  callEvery: 41, callR: 7,                        // s between two overheard calls; m
});
const PHONE_BANK = look => `heard_phone_${look?.female ? 'f' : 'm'}_${(look?.age ?? 35) < 30 ? 'young' : (look?.age ?? 35) < 55 ? 'mid' : 'old'}`;
export function createPeopleSound({ sfx, D, svc, Reactions = null, prio = 0, quiet = () => false }) {
  const stats = { steps: 0, phones: 0, calls: 0 };
  let stepT = 0, phoneSlot = -1, callSlot = -1, active = null, disposed = false;
  const spot = { x: 0, z: 0, n: 0 };
  const api = {
    stats,
    get spot() { return spot.n >= PEOPLE_SOUND.murmurN ? spot : null; },
    update(dt, cam) {
      if (disposed || !D) return;
      const now = svc.now;
      // who's about (what was drawn last frame, nearest first)
      let sx = 0, sz = 0, sn = 0, nearest = -1;
      D.eachNear(PEOPLE_SOUND.murmurR, (i, d, x, z) => { sx += x; sz += z; sn++; if (nearest < 0) nearest = d; });
      if (sn) { spot.x = sx / sn; spot.z = sz / sn; } spot.n = sn;
      if (!sfx?.ctx || !sn) return;
      // footsteps: from those walking near you, thinned
      stepT -= dt;
      if (stepT <= 0) {
        stepT = 1 / PEOPLE_SOUND.stepsPerS;
        let best = -1, bd = 0, pick = Math.floor(now * PEOPLE_SOUND.stepsPerS) * 7, k = 0;
        D.eachNear(PEOPLE_SOUND.stepR, (i, d, x, z, sp) => { if (sp > 0.3) { k++; if ((pick + k) % 3 === 0 || best < 0) { best = i; bd = d; } } });
        if (best >= 0 && k && (k >= 3 || Math.floor(now * 3) % 3 === 0)) {
          const v = PEOPLE_SOUND.stepVol * Math.max(0.1, 1 - bd / PEOPLE_SOUND.stepR);
          try { sfx.noise?.(0.035, v, 1300 + (Math.floor(now * 40) % 5) * 180, 'bandpass', sfx.t, 1.4, sfx.bus?.ambience); } catch { /* */ }
          stats.steps++;
        }
      }
      // a phone: two notes, from someone in reach, when the clock says
      const pSlot = Math.floor(now / PEOPLE_SOUND.phoneEvery);
      if (pSlot !== phoneSlot) {
        phoneSlot = pSlot;
        let d0 = -1;
        D.eachNear(PEOPLE_SOUND.phoneR, (i, d) => { if (d0 < 0) d0 = d; });
        if (d0 >= 0 && hash3(pSlot, 11, 3) < 0.7) {
          const v = PEOPLE_SOUND.phoneVol * Math.max(0.15, 1 - d0 / PEOPLE_SOUND.phoneR), t = sfx.t, f = 1500 + hash3(pSlot, 12, 3) * 800;
          try { sfx.tone?.(f, 'sine', 0.09, v, t, undefined, sfx.bus?.ambience); sfx.tone?.(f * 1.33, 'sine', 0.12, v, t + 0.11, undefined, sfx.bus?.ambience); } catch { /* */ }
          stats.phones++;
        }
      }
      // a bit of someone's call: a rig near you, their voice's recorded line, their phone at their ear for it
      if (active) { active.t -= dt; if (active.t <= 0 || active.h.disposed) { try { if (!active.h.disposed) active.h.phone?.(false); } catch { /* */ } active.h.heldPhone = false; active = null; } }
      const cSlot = Math.floor(now / PEOPLE_SOUND.callEvery);
      if (cSlot !== callSlot && !active && Reactions?.ready && !quiet()) {
        callSlot = cSlot;
        let who = null, whoD = 0;
        D.eachRig(PEOPLE_SOUND.callR, (h, d, x, z) => { if (!who && h._pose !== 'walk') { who = { h, x, z }; whoD = d; } else if (!who) { who = { h, x, z }; whoD = d; } });
        if (who) {
          const look = who.h.look, key = PHONE_BANK(look), bank = Reactions.banks?.[key], voices = bank ? Reactions.voices?.[bank.who] || [] : [];
          if (voices.length) {
            const voice = voices[Math.floor(hash3(cSlot, 13, 7) * voices.length) % voices.length], lines = Reactions.subset?.(key, voice), fixed = lines?.length ? lines[Math.floor(hash3(cSlot, 14, 7) * lines.length) % lines.length] : null;
            const text = fixed ? Reactions.say(key, { swap: () => fixed, voice, follow: () => ({ x: who.h.root?.position.x ?? who.x, z: who.h.root?.position.z ?? who.z }), speaker: who.h, key: 'heard:rail', prio, name: 'On the phone' }) : null;
            if (text) { who.h.heldPhone = true; who.h.phone?.(true); active = { h: who.h, t: 1.2 + text.length / 13 }; stats.calls++; void whoD; }
          }
        }
      }
    },
    dispose() { disposed = true; active = null; },
  };
  return api;
}
