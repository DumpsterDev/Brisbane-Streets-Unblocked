// The old online age question's answer, cleared (the owner's simpler setup, 2026-10-30: no age question, no age screen,
// voice and the AI characters open to everyone - docs/legal/SAFETY_NOTE.md). From 2026-10-29 to 2026-10-30 the title
// screen asked for a month and year of birth before the first online join and kept it on the device under bs.mp.age
// ("YYYY-MM"). Nothing reads it now; main.js calls clearOldAge() once at boot so a returning player's old answer
// (an under-13's included) is gone and can't hold them back. It never left the device.
export const OLD_AGE_KEY = 'bs.mp.age';
/** remove the old answer from this device -> true when there was one */
export function clearOldAge(ls = (() => { try { return globalThis.localStorage || null; } catch { return null; } })()) {
  try { if (ls?.getItem(OLD_AGE_KEY) == null) return false; ls.removeItem(OLD_AGE_KEY); return true; } catch { return false; }   // (private mode / storage blocked: nothing to clear)
}
