// The room's clock (2026-10-26): one time of day for everyone, read off real time (nothing to persist, the same in every
// room and after a restart). Shared by server/room.mjs (WELCOME carries the minute) and the client
// (src/multiplayer/online.js extrapolates by the room's ticks with advance()).
// 2026-10-28, the owner: daylight only until the night lighting is fixed - 06:00 to 17:00, then 06:00 again, a game
// minute every 6 real seconds (solo's pace): 66 real minutes a day. (Before: 05:30-19:30 at that pace, the night at a
// minute a second.) Set `night` back to true to bring the night back.
// 2026-10-28 (the audit's H18): a sunset window instead of the jump - the day runs on to 17:30 (the sky goes gold; the
// night lighting is still off: src/main.js updateDayNight has night 0.13 there, no lit windows), then a dusk fade covers
// the turn back to dawn (duskFade: the screen dims over the last minutes of the day and comes up over the first of the
// next - src/multiplayer/feel.js draws it).
export const CLOCK = Object.freeze({ dayFrom: 360, dayTo: 1050, daySecPerMin: 6, nightSecPerMin: 1, night: false, fadeMin: 2 });
const DAY_MIN = CLOCK.dayTo - CLOCK.dayFrom, NIGHT_MIN = CLOCK.night ? 1440 - DAY_MIN : 0, DAY_S = DAY_MIN * CLOCK.daySecPerMin;
export const CYCLE_S = DAY_S + NIGHT_MIN * CLOCK.nightSecPerMin;   // real seconds of one game day (4140 = 69 min, no night)
const inDay = m => m >= CLOCK.dayFrom && m < CLOCK.dayTo;
/** the minute of the day at t real seconds into the cycle */
export function minuteAt(t) {
  t = ((t % CYCLE_S) + CYCLE_S) % CYCLE_S;
  return t < DAY_S ? CLOCK.dayFrom + t / CLOCK.daySecPerMin : (CLOCK.dayTo + (t - DAY_S) / CLOCK.nightSecPerMin) % 1440;
}
/** real seconds into the cycle at this minute of the day (the inverse; with no night, a night minute is the morning's start) */
export function cycleAt(minute) {
  minute = ((minute % 1440) + 1440) % 1440;
  if (inDay(minute)) return (minute - CLOCK.dayFrom) * CLOCK.daySecPerMin;
  if (!CLOCK.night) return 0;
  const n = minute >= CLOCK.dayTo ? minute - CLOCK.dayTo : minute + (1440 - CLOCK.dayTo);
  return DAY_S + n * CLOCK.nightSecPerMin;
}
/** the minute `seconds` real seconds after `minute` */
export function advance(minute, seconds) { return minuteAt(cycleAt(minute) + seconds); }
/** game minutes a real second at this minute (the sky's pace) */
export function minuteRate(minute) { minute = ((minute % 1440) + 1440) % 1440; return inDay(minute) || !CLOCK.night ? 1 / CLOCK.daySecPerMin : 1 / CLOCK.nightSecPerMin; }
/** the room's minute of the day now */
export const minuteOfDay = (nowMs = Date.now()) => minuteAt(nowMs / 1000);
/** how dark the dusk fade is at this minute (0 none .. 1 full): with no night, the last CLOCK.fadeMin game minutes of the
 *  day dim to it and the first CLOCK.fadeMin of the morning come back up (12 real seconds each way) */
export function duskFade(minute) {
  if (CLOCK.night || !(minute === minute)) return 0;
  minute = ((minute % 1440) + 1440) % 1440;
  const F = CLOCK.fadeMin, toEnd = CLOCK.dayTo - minute, fromStart = minute - CLOCK.dayFrom;
  const k = toEnd >= 0 && toEnd < F ? 1 - toEnd / F : fromStart >= 0 && fromStart < F ? 1 - fromStart / F : 0;
  return k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k);
}
