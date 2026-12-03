// What the night layer computes from the clock and the date: pure, so every screen gets the same answer (tools/test_night.mjs).

// ------------------------------------------------------------------ tonight's colours
// Looked up, by eye, in night photos (docs/NIGHT.md lists what was seen and what is still an estimate). Brisbane City
// Council: with no booking the bridges glow blue and gold, and the Story Bridge's photos mostly do. Kurilpa: white on a plain night (the owner, 2026-11-08, and the Queensland Government; many
// photos show a colour on booked nights, the other themes). Neville
// Bonner: violet and magenta. Kangaroo Point: a blue mast. Treasury: a colour wash, violet, red, green or blue. QPAC: pink
// or cyan. GoMA: a light work that turns its bands pink, green or blue. Chosen by the date in Brisbane: the same for
// every player.
export const THEMES = [
  { name: 'blue and gold', story: 0x1f55ff, gold: 0xffb43c, kurilpa: 0xe4ecff, treasury: 0x7a3cff, casino: 0xc23cff, goma: 0xff3cb0, qpac: 0xe040c0, nbb: 0xb030ff, kpgb: 0x3a58ff },
  { name: 'purple', story: 0x7a2cff, gold: 0xd9a0ff, kurilpa: 0x8f5cff, treasury: 0xb63cff, casino: 0x8f3cff, goma: 0xc040ff, qpac: 0x9040ff, nbb: 0xa030ff, kpgb: 0x7040ff },
  { name: 'green', story: 0x19e070, gold: 0xffd24a, kurilpa: 0x4fe0a0, treasury: 0x20d060, casino: 0x20c8a0, goma: 0x30e070, qpac: 0x30c8e0, nbb: 0x20e0a0, kpgb: 0x20d060 },
  { name: 'maroon', story: 0xb01440, gold: 0xffc23c, kurilpa: 0xff6a80, treasury: 0xd01c3c, casino: 0xd02060, goma: 0xe0303c, qpac: 0xe03060, nbb: 0xd02050, kpgb: 0xb01440 },
  { name: 'pink', story: 0xff3ca0, gold: 0xffa0d0, kurilpa: 0xff78c0, treasury: 0xff40a8, casino: 0xff5cc0, goma: 0xff50c0, qpac: 0xff60c8, nbb: 0xff40b0, kpgb: 0xff50b0 },
];
export function themeFor(ms = Date.now()) {
  const day = Math.floor((ms + 10 * 3600e3) / 86400e3);     // Brisbane's date (no daylight saving)
  const v = Math.sin(day * 12.9898) * 43758.5453, r = v - Math.floor(v);
  return r < 0.62 ? THEMES[0] : THEMES[1 + Math.floor((r - 0.62) / 0.38 * (THEMES.length - 1))];
}

/** how many of the rooms and offices are on, by the hour (1 at the evening's peak) */
export function occupancy(h) {
  const k = [[5, 0.34], [7, 0.55], [17, 1.1], [19, 1.15], [21, 0.95], [23, 0.68], [24, 0.55], [26, 0.38], [29, 0.34]];
  const x = h < 5 ? h + 24 : h;
  for (let i = 1; i < k.length; i++) if (x <= k[i][0]) { const t = (x - k[i - 1][0]) / (k[i][0] - k[i - 1][0]); return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * t; }
  return 0.34;
}
/** how many shops still have their lights on, by the hour: late-night trade, then the window lights, then the few that stay on */
export function shopsOpen(h) {
  const k = [[5, 0.16], [8, 0.8], [17.5, 1], [21, 0.85], [23, 0.45], [24, 0.3], [27, 0.18], [29, 0.16]];
  const x = h < 5 ? h + 24 : h;
  for (let i = 1; i < k.length; i++) if (x <= k[i][0]) { const t = (x - k[i - 1][0]) / (k[i][0] - k[i - 1][0]); return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * t; }
  return 0.16;
}
