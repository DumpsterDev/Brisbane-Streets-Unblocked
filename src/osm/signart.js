// Shop sign DESIGN (Phase 6A): what a shop's name sign looks like, and the canvas painter for it.
//
//   designOf({ text, kind, design, seed }) -> spec { shape, bg, fg, accent: [..], font, case, lit, blade, brand }
//     design: a chain's entry from data/brands.json (tools/build_shops.py copies it onto the shop as `design`): its
//             colour scheme, sign shape and lettering style. Else an independent shop gets a design for its kind:
//             cafes chalkboards / painted panels, pubs heritage gold-on-dark lettering, bars and late-night takeaways
//             neon, grocers hand-painted, chemists and banks clean lightboxes, boutiques channel letters ...
//   paintSignArt(g, e, x, y, w, h, spec, text)
//     paints the sign into a w x h cell of canvas g; e is the emissive canvas (what glows at night) or null.
//
// Never a logo: a chain gets its colours, its band / stripe layout and a lettering style in a generic system font, with
// the name as plain text. No emblems, symbols, mascots or artwork of any brand are drawn.

const prng = seed => { let s = (seed >>> 0) || 1; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; };
const pick = (R, a) => a[Math.floor(R() * a.length)];

export const FONTS = {
  sans: s => `bold ${s}px "Segoe UI", Arial, sans-serif`,
  black: s => `900 ${s}px "Arial Black", "Segoe UI Black", Impact, sans-serif`,
  condensed: s => `bold ${s}px Bahnschrift, "Arial Narrow", Arial, sans-serif`,
  rounded: s => `bold ${s}px "Arial Rounded MT Bold", "Trebuchet MS", "Segoe UI", sans-serif`,
  serif: s => `bold ${s}px Georgia, "Times New Roman", serif`,
  didone: s => `${s}px "Bodoni MT", Didot, "Times New Roman", serif`,
  script: s => `bold ${s}px "Segoe Script", "Brush Script MT", "Lucida Handwriting", cursive`,
  hand: s => `bold ${s}px "Segoe Print", "Ink Free", "Comic Sans MS", cursive`,
  slab: s => `bold ${s}px Rockwell, "Courier New", serif`,
  italic: s => `italic 900 ${s}px "Arial Black", Arial, sans-serif`,
};

// independent shops: candidate designs per kind (shape, [bg, fg, accent] palettes, fonts, case, lit)
const D = (shape, pals, fonts, kase = 'as', lit = 'letters', blade = 0.5) => ({ shape, pals, fonts, kase, lit, blade });
const CHALK = D('chalk', [['#2a2e2c', '#f4efe2', '#8a6a44'], ['#23302a', '#f6e8c8', '#7a5a3a'], ['#2c2a2a', '#f2e6d0', '#9a7048']], ['hand', 'script'], 'as', 'none', 0.4);
const PAINT_CAFE = D('painted', [['#f2ead8', '#3a2a1a', '#a0522d'], ['#efe4cf', '#7a3a24', '#2f5a3a'], ['#f6f1e6', '#1e3a2e', '#c8783a']], ['script', 'serif', 'hand'], 'as', 'none', 0.5);
const PANEL_CAFE = D('panel', [['#1e3a2e', '#f0e6cc', '#c8a86a'], ['#3c5a6a', '#f4efe2', '#f4efe2'], ['#2a2420', '#f2e2c0', '#c89a5a'], ['#8a9e86', '#ffffff', '#ffffff']], ['serif', 'didone', 'sans'], 'upper', 'letters', 0.5);
const HERITAGE = D('heritage', [['#15301f', '#e8c76a', '#e8c76a'], ['#3a1414', '#f0d08a', '#e0b860'], ['#1a2440', '#ecd49a', '#d8b870'], ['#1c1c1c', '#e8c76a', '#c8a050']], ['serif', 'didone'], 'upper', 'none', 0.8);
const NEON = D('neon', [['#121214', '#ff4fa3', '#4fd8ff'], ['#141018', '#ffd040', '#ff4f6a'], ['#0e1416', '#5affc8', '#ff7ad8'], ['#16110e', '#ff8a3a', '#ffe070'], ['#100e1a', '#b48aff', '#5ae0ff']], ['script', 'rounded', 'hand'], 'as', 'neon', 0.7);
const LIGHTBOX_FOOD = D('lightbox', [['#c8281e', '#ffd23f', '#ffd23f'], ['#f2c14e', '#7a1a12', '#7a1a12'], ['#1d6b44', '#ffffff', '#ffd23f'], ['#e56b1f', '#ffffff', '#ffffff'], ['#222222', '#ffd23f', '#e0402a']], ['black', 'rounded', 'italic'], 'upper', 'box', 0.7);
const BAND_FOOD = D('band', [['#f5f0e6', '#b7282e', ['#b7282e', '#2f7a4a']], ['#ffffff', '#1d2a40', '#e0782a'], ['#8c1c13', '#f4e3b2', '#f2c14e']], ['black', 'condensed', 'serif'], 'upper', 'box', 0.5);
const PANEL_FOOD = D('panel', [['#5a1420', '#f4e3b2', '#d8b870'], ['#1c2a22', '#f0e6cc', '#c8a86a'], ['#141414', '#f2f0ea', '#b08a40'], ['#f2ead8', '#5a1420', '#5a1420']], ['serif', 'didone', 'script'], 'as', 'letters', 0.4);
const SUSHI = D('band', [['#ffffff', '#b7282e', ['#1a1a1a']], ['#1a2440', '#ffffff', '#c8302a'], ['#f4efe2', '#1a1a1a', '#c8302a']], ['condensed', 'serif', 'hand'], 'upper', 'box', 0.7);
const CLEAN_HEALTH = D('lightbox', [['#ffffff', '#1f7a4a', '#1f7a4a'], ['#1f7a4a', '#ffffff', '#ffffff'], ['#ffffff', '#2a5a8a', '#2a9a5a'], ['#e8f4ee', '#0a5a3a', '#0a5a3a']], ['sans', 'rounded'], 'as', 'box', 0.8);
const CLEAN_MONEY = D('lightbox', [['#1d2a40', '#ffffff', '#c8a040'], ['#ffffff', '#1d2a40', '#1d2a40'], ['#3a4a5a', '#f4f4f4', '#f4f4f4'], ['#0a4a6a', '#ffffff', '#5ac0e0']], ['sans', 'condensed'], 'upper', 'box', 0.8);
const HANDPAINT = D('painted', [['#f6f1e2', '#c8281e', '#2f7a3a'], ['#fff8e6', '#2f6a2a', '#e08a20'], ['#2f6a3a', '#fff4d6', '#f2c230'], ['#f4ead0', '#1a4a8a', '#c8281e']], ['hand', 'script', 'slab'], 'upper', 'none', 0.6);
const CONV = D('band', [['#ffffff', '#c8281e', ['#c8281e', '#f2c230', '#1a5aa8']], ['#1a5aa8', '#ffffff', '#f2c230'], ['#c8281e', '#ffffff', '#ffffff'], ['#f2c230', '#1a1a1a', '#c8281e']], ['black', 'condensed'], 'upper', 'box', 0.8);
const NEWS = D('band', [['#f2c230', '#1a1a1a', '#c8281e'], ['#1a3a7a', '#ffffff', '#f2c230'], ['#c8281e', '#ffffff', '#1a1a1a']], ['black', 'condensed'], 'upper', 'box', 0.9);
const BOTTLE = D('band', [['#161616', '#ffffff', '#c8281e'], ['#5a1020', '#f2e4c4', '#c8a86a'], ['#1a3a2a', '#f2e4c4', '#e0b040']], ['black', 'serif', 'condensed'], 'upper', 'box', 0.8);
const PHONE = D('lightbox', [['#0a2a5a', '#ffffff', '#3ac0ff'], ['#111111', '#3ae0ff', '#3ae0ff'], ['#ffffff', '#0a2a5a', '#e0402a']], ['sans', 'condensed', 'black'], 'upper', 'box', 0.9);
const LETTERS_LUX = D('letters', [['#1a1a1a', '#f2f0ea', '#f2f0ea'], ['#ece8e0', '#1a1a1a', '#1a1a1a'], ['#2a2a2a', '#d8c08a', '#d8c08a'], ['#f4f0e8', '#5a3a1a', '#5a3a1a']], ['didone', 'sans', 'serif'], 'upper', 'letters', 0.3);
const RETAIL_PANEL = D('panel', [['#f5f0e6', '#222222', '#222222'], ['#222222', '#f5f0e6', '#f5f0e6'], ['#6d2d7a', '#ffffff', '#ffffff'], ['#0b6e99', '#ffffff', '#ffffff'], ['#e4dccb', '#4a3a2a', '#4a3a2a']], ['sans', 'serif', 'condensed'], 'upper', 'letters', 0.5);
const BARBER = D('stripes', [['#f4f2ec', '#1a1a1a', ['#c8281e', '#ffffff', '#1a3a8a']], ['#1a1a1a', '#f4f2ec', ['#c8281e', '#ffffff', '#1a3a8a']]], ['slab', 'serif', 'black'], 'upper', 'box', 0.9);
const BEAUTY = D('neon', [['#1a1418', '#ff7ac0', '#ffffff'], ['#f6e8ee', '#b0306a', '#b0306a']], ['script', 'rounded'], 'as', 'neon', 0.6);
const SWEET = D('band', [['#fbe3ea', '#c8306a', '#7ac8b0'], ['#e6f6f0', '#2a8a7a', '#f08aa0'], ['#fff2c8', '#e0602a', '#7ac0e0'], ['#f0e6fa', '#6a3aa0', '#f0a0c0']], ['rounded', 'script', 'hand'], 'as', 'box', 0.7);
const FLORA = D('painted', [['#f4f0e6', '#2f5a3a', '#e05a7a'], ['#2f5a3a', '#fbe8ee', '#f2c230']], ['script', 'serif'], 'as', 'none', 0.6);
const BOOKS = D('panel', [['#1a2a40', '#f2e6c8', '#c8a86a'], ['#5a1420', '#f2e6c8', '#c8a86a'], ['#f2ead8', '#1a2a40', '#1a2a40']], ['serif', 'didone'], 'upper', 'letters', 0.7);
const ARCADE = D('heritage', [['#1c1a16', '#d8b870', '#d8b870'], ['#efe6d2', '#5a3a1a', '#8a6a3a'], ['#22302a', '#e8d8a8', '#c8a86a']], ['serif', 'didone'], 'upper', 'letters', 0);

const BY_KIND = {
  cafe: [CHALK, PAINT_CAFE, PANEL_CAFE, PANEL_CAFE], bakery: [PAINT_CAFE, CHALK, HANDPAINT], gelato: [SWEET], juice: [SWEET, LIGHTBOX_FOOD], bubbletea: [SWEET, NEON],
  restaurant: [PANEL_FOOD, PANEL_FOOD, BAND_FOOD, PAINT_CAFE], fastfood: [LIGHTBOX_FOOD, BAND_FOOD, NEON], sushi: [SUSHI, SUSHI, NEON], kebab: [NEON, LIGHTBOX_FOOD],
  bar: [NEON, NEON, LETTERS_LUX, HERITAGE], pub: [HERITAGE], bank: [CLEAN_MONEY], atm: [CLEAN_MONEY], post: [CLEAN_MONEY], pharmacy: [CLEAN_HEALTH], optometrist: [CLEAN_HEALTH],
  grocer: [HANDPAINT], supermarket: [HANDPAINT, CONV], convenience: [CONV, CONV, NEON], newsagent: [NEWS], bottleo: [BOTTLE], phone: [PHONE, NEON],
  fashion: [LETTERS_LUX, RETAIL_PANEL], jeweller: [LETTERS_LUX], books: [BOOKS], souvenir: [SWEET, RETAIL_PANEL], barber: [BARBER, BEAUTY, HERITAGE],
  florist: [FLORA], arcade: [ARCADE], cinema: [ARCADE, NEON], generic: [RETAIL_PANEL, CONV],
};
export const DESIGN_KINDS = BY_KIND;

/** the sign's design (see the top of the file) */
export function designOf(sign) {
  const R = prng((sign.seed >>> 0) ^ 0x51a7);
  const b = sign.design;
  if (b && b.bg && b.fg) {
    const acc = Array.isArray(b.accent) ? b.accent : [b.accent || b.fg];
    return { shape: b.shape || 'lightbox', bg: b.bg, fg: b.fg, accent: acc, font: FONTS[b.font] ? b.font : 'sans', case: b.case || 'as', lit: b.lit || 'box', blade: !!b.blade, brand: true };
  }
  const opts = BY_KIND[sign.kind] || BY_KIND.generic;
  const d = pick(R, opts), [bg, fg, ac] = pick(R, d.pals);
  return { shape: d.shape, bg, fg, accent: Array.isArray(ac) ? ac : [ac], font: pick(R, d.fonts), case: d.kase, lit: d.lit, blade: R() < d.blade, brand: false };
}

const shade = (hex, k) => {          // k < 0 darker, > 0 lighter
  const n = parseInt(hex.slice(1), 16); let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  if (k < 0) { r *= 1 + k; g *= 1 + k; b *= 1 + k; } else { r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k; }
  return `rgb(${r | 0},${g | 0},${b | 0})`;
};
export const lum = hex => { const n = parseInt(hex.slice(1), 16); return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255; };

function fitFont(g, text, font, maxW, maxH, spacing = 0) {
  let fs = Math.round(maxH);
  const set = s => { g.font = FONTS[font](s); if ('letterSpacing' in g) g.letterSpacing = spacing ? Math.round(s * spacing) + 'px' : '0px'; };
  set(fs);
  while (g.measureText(text).width > maxW && fs > 11) { fs -= 1; set(fs); }
  return fs;
}
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

/** paint a sign: canvas g (colour), e (emissive, or null), cell (x, y, w, h), spec from designOf, text */
export function paintSignArt(g, e, x, y, w, h, spec, text) {
  const { shape, bg, fg, accent, font } = spec;
  const R = prng(text.length * 7919 + w);
  const t = spec.case === 'upper' ? text.toUpperCase() : spec.case === 'lower' ? text.toLowerCase() : text;
  const a0 = accent[0] || fg;
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  if (e) { e.save(); e.beginPath(); e.rect(x, y, w, h); e.clip(); }
  g.textAlign = 'center'; g.textBaseline = 'middle';
  if (e) { e.textAlign = 'center'; e.textBaseline = 'middle'; }
  let tx = x + w / 2, ty = y + h / 2 + 1, tw = w - 22, th = h * 0.56, spacing = 0;
  const glowText = (col, blur, ctx = g) => { ctx.shadowColor = col; ctx.shadowBlur = blur; ctx.fillStyle = col; ctx.fillText(t, tx, ty); ctx.shadowBlur = 0; };
  let lettersLit = spec.lit !== 'none';

  switch (shape) {
    case 'lightbox': {                                   // a backlit box: gradient face, a rim, bold lettering
      const gr = g.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, shade(bg, 0.12)); gr.addColorStop(1, shade(bg, -0.1));
      g.fillStyle = gr; g.fillRect(x, y, w, h);
      g.strokeStyle = lum(bg) > 0.6 ? shade(bg, -0.25) : shade(bg, 0.3); g.lineWidth = 3; g.strokeRect(x + 2.5, y + 2.5, w - 5, h - 5);
      if (a0 !== fg && a0 !== bg) { g.fillStyle = a0; g.fillRect(x + 6, y + h - 10, w - 12, 3); ty -= 2; }
      if (e && spec.lit === 'box') { e.fillStyle = bg; e.globalAlpha = 0.6; e.fillRect(x, y, w, h); e.globalAlpha = 1; }
      break;
    }
    case 'band': {                                       // the face, a colour band (or bands) under the name
      g.fillStyle = bg; g.fillRect(x, y, w, h);
      const n = accent.length, bh = n > 1 ? 5 : 9;
      accent.forEach((c, i) => { g.fillStyle = c; g.fillRect(x, y + h - (n - i) * bh - 1, w, bh); });
      g.fillStyle = accent[0]; g.fillRect(x, y, w, 3);
      th = h * 0.5; ty = y + (h - n * bh) / 2 + 2;
      if (e && spec.lit === 'box') { e.fillStyle = bg; e.globalAlpha = 0.45; e.fillRect(x, y, w, h); e.globalAlpha = 1; }
      break;
    }
    case 'stripes': {
      g.fillStyle = bg; g.fillRect(x, y, w, h);
      if (accent.length >= 3) {                          // stacked colour stripes along the bottom
        accent.forEach((c, i) => { g.fillStyle = c; g.fillRect(x, y + h - 18 + i * 6, w, 6); });
        th = h * 0.5; ty = y + (h - 18) / 2 + 2;
      } else {                                           // vertical candy stripes at both ends
        const sw = 7, n = 5;
        for (const side of [0, 1]) for (let k = 0; k < n; k++) { g.fillStyle = accent[k % accent.length]; g.fillRect(side ? x + w - (k + 1) * sw : x + k * sw, y, sw, h); }
        tw = w - 2 * n * sw - 10;
      }
      if (e && spec.lit === 'box') { e.fillStyle = bg; e.globalAlpha = 0.5; e.fillRect(x, y, w, h); e.globalAlpha = 1; }
      break;
    }
    case 'split': {                                      // two colour fields with a slanted join; the name on the main one
      g.fillStyle = bg; g.fillRect(x, y, w, h);
      g.fillStyle = a0; g.beginPath(); g.moveTo(x, y); g.lineTo(x + w * 0.2, y); g.lineTo(x + w * 0.14, y + h); g.lineTo(x, y + h); g.fill();
      tx = x + w * 0.58; tw = w * 0.74;
      if (e && spec.lit === 'box') { e.fillStyle = bg; e.globalAlpha = 0.55; e.fillRect(x, y, w, h); e.fillStyle = a0; e.fillRect(x, y, w * 0.18, h); e.globalAlpha = 1; }
      break;
    }
    case 'letters': {                                    // channel letters on the facade (depth: a darker return)
      g.fillStyle = bg; g.fillRect(x, y, w, h);
      g.fillStyle = 'rgba(255,255,255,0.05)'; for (let k = 0; k < 4; k++) g.fillRect(x, y + k * 16, w, 1);
      spacing = font === 'didone' || font === 'sans' ? 0.18 : 0.06; th = h * 0.5;
      break;
    }
    case 'panel': {                                      // a painted panel: double keyline, small diamonds at the ends
      g.fillStyle = bg; g.fillRect(x, y, w, h);
      g.strokeStyle = a0; g.lineWidth = 2; g.strokeRect(x + 4, y + 4, w - 8, h - 8); g.lineWidth = 1; g.strokeRect(x + 8, y + 8, w - 16, h - 16);
      g.fillStyle = a0; for (const px of [x + 16, x + w - 16]) { g.beginPath(); g.moveTo(px, y + h / 2 - 5); g.lineTo(px + 5, y + h / 2); g.lineTo(px, y + h / 2 + 5); g.lineTo(px - 5, y + h / 2); g.fill(); }
      tw = w - 48; th = h * 0.48; spacing = font === 'didone' ? 0.12 : 0.04;
      break;
    }
    case 'heritage': {                                   // pub / arcade: gold leaf on dark, shadowed, ornamented
      g.fillStyle = bg; g.fillRect(x, y, w, h);
      g.strokeStyle = a0; g.lineWidth = 2.5; g.strokeRect(x + 3, y + 3, w - 6, h - 6); g.lineWidth = 1; g.strokeRect(x + 7.5, y + 7.5, w - 15, h - 15);
      g.fillStyle = a0; for (const [px, py] of [[x + 7, y + 7], [x + w - 7, y + 7], [x + 7, y + h - 7], [x + w - 7, y + h - 7]]) { g.beginPath(); g.arc(px, py, 3.2, 0, 7); g.fill(); }
      tw = w - 30; th = h * 0.5; spacing = 0.08;
      lettersLit = false;
      if (e) { const rg = e.createRadialGradient(x + w / 2, y - 10, 10, x + w / 2, y + h / 2, w * 0.6); rg.addColorStop(0, 'rgba(120,95,60,0.55)'); rg.addColorStop(1, 'rgba(0,0,0,0)'); e.fillStyle = rg; e.fillRect(x, y, w, h); }
      break;
    }
    case 'neon': {                                       // neon tubes on a dark backer: a border tube, glowing lettering
      g.fillStyle = bg; g.fillRect(x, y, w, h);
      g.fillStyle = 'rgba(255,255,255,0.03)'; for (let k = 0; k < 6; k++) g.fillRect(x, y + k * 11, w, 5);
      g.strokeStyle = a0; g.lineWidth = 2; g.shadowColor = a0; g.shadowBlur = 8; roundRect(g, x + 6, y + 6, w - 12, h - 12, 9); g.stroke(); g.shadowBlur = 0;
      if (e) { e.strokeStyle = a0; e.lineWidth = 3; e.shadowColor = a0; e.shadowBlur = 10; roundRect(e, x + 6, y + 6, w - 12, h - 12, 9); e.stroke(); e.shadowBlur = 0; }
      tw = w - 34; th = h * 0.5;
      break;
    }
    case 'chalk': {                                      // a café chalkboard: timber frame, chalk lettering, smudges
      g.fillStyle = accent[0] || '#8a6a44'; g.fillRect(x, y, w, h);
      g.fillStyle = bg; g.fillRect(x + 5, y + 5, w - 10, h - 10);
      for (let k = 0; k < 16; k++) { g.fillStyle = `rgba(240,235,220,${0.03 + R() * 0.05})`; g.beginPath(); g.ellipse(x + 10 + R() * (w - 20), y + 10 + R() * (h - 20), 6 + R() * 18, 2 + R() * 5, R() * 3, 0, 7); g.fill(); }
      g.strokeStyle = 'rgba(244,239,226,0.55)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x + w * 0.3, y + h - 12); g.quadraticCurveTo(x + w / 2, y + h - 7, x + w * 0.7, y + h - 12); g.stroke();
      tw = w - 30; th = h * 0.52; ty -= 3;
      break;
    }
    case 'painted': {                                    // hand-painted signwriting: a brushed ground, outlined letters
      g.fillStyle = bg; g.fillRect(x, y, w, h);
      for (let k = 0; k < 40; k++) { g.fillStyle = `rgba(${lum(bg) > 0.5 ? '90,70,40' : '255,250,230'},${0.025 + R() * 0.03})`; g.fillRect(x + R() * w, y + R() * h, 20 + R() * 50, 1.5); }
      g.fillStyle = a0; g.fillRect(x, y, w, 4); g.fillRect(x, y + h - 4, w, 4);
      g.strokeStyle = a0; g.lineWidth = 2; g.beginPath(); g.moveTo(x + w * 0.22, y + h - 11); g.quadraticCurveTo(x + w / 2, y + h - 5, x + w * 0.78, y + h - 11); g.stroke();
      tw = w - 26; th = h * 0.52; ty -= 3;
      break;
    }
    default: g.fillStyle = bg; g.fillRect(x, y, w, h);
  }

  // the lettering
  fitFont(g, t, font, tw, th, spacing);
  if (e) { e.font = g.font; if ('letterSpacing' in e) e.letterSpacing = g.letterSpacing; }
  if (shape === 'neon') {
    glowText(fg, 10); g.fillStyle = shade(fg, 0.6); g.fillText(t, tx, ty);
    if (e) { glowText(fg, 12, e); e.fillStyle = shade(fg, 0.7); e.fillText(t, tx, ty); }
  } else if (shape === 'heritage') {
    g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillText(t, tx + 1.5, ty + 2);
    const gg = g.createLinearGradient(0, ty - th / 2, 0, ty + th / 2); gg.addColorStop(0, shade(fg, 0.45)); gg.addColorStop(0.5, fg); gg.addColorStop(1, shade(fg, -0.35));
    g.fillStyle = gg; g.fillText(t, tx, ty);
    if (e) { e.fillStyle = 'rgba(235,190,100,0.95)'; e.fillText(t, tx, ty); }      // (the lamps light the gold leaf at night)
  } else if (shape === 'letters') {
    g.fillStyle = lum(fg) > 0.5 ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.25)'; g.fillText(t, tx + 1.5, ty + 1.5);
    g.fillStyle = fg; g.fillText(t, tx, ty);
    if (e && lettersLit) { e.fillStyle = fg; e.fillText(t, tx, ty); }
  } else if (shape === 'painted' || shape === 'chalk') {
    if (shape === 'painted') { g.lineWidth = 3; g.strokeStyle = lum(fg) > 0.5 ? shade(fg, -0.7) : shade(bg, -0.25); g.lineJoin = 'round'; g.strokeText(t, tx, ty); }
    g.fillStyle = fg; g.fillText(t, tx, ty);
    if (shape === 'chalk') { g.globalCompositeOperation = 'destination-out'; for (let k = 0; k < 90; k++) g.fillRect(x + R() * w, y + R() * h, 1, 1); g.globalCompositeOperation = 'source-over'; }
    if (e && spec.lit !== 'none') { e.fillStyle = fg; e.globalAlpha = 0.7; e.fillText(t, tx, ty); e.globalAlpha = 1; }
  } else {
    if (shape === 'lightbox' || shape === 'split' || shape === 'stripes' || shape === 'band') { g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillText(t, tx + 1, ty + 1.5); }
    g.fillStyle = fg; g.fillText(t, tx, ty);
    if (e && lettersLit) { e.fillStyle = fg; e.fillText(t, tx, ty); }
  }
  g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x, y, w, 2);
  g.restore(); if (e) e.restore();
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  if (e && 'letterSpacing' in e) e.letterSpacing = '0px';
}

/** a generic sign word ('PHARMACY', 'KEBABS' ...: textures.js fascia atlas) -> the shop kind whose designs it gets */
export function kindOfWord(word) {
  const w = word.toUpperCase();
  const M = [[/PHARM|CHEMIST|OPTOM|DENTIST/, 'pharmacy'], [/BANK|MONEY|PAWN/, 'bank'], [/POST/, 'post'], [/KEBAB|CHICKEN|PIZZA|BURGER|FISH|PIE|SMOKO/, 'kebab'],
    [/SUSHI|RAMEN|GYOZA|DUMPLING|NOODLE|PHO|THAI|LAKSA|KOREAN/, 'sushi'], [/COFFEE|CAF|ESPRESSO|BREKKIE|BAKERY|DONUT/, 'cafe'], [/GELATO|YOGHURT|BUBBLE|JUICE/, 'gelato'],
    [/HOTEL/, 'pub'], [/BAR|TAPAS/, 'bar'], [/BOTTLE/, 'bottleo'], [/NEWS/, 'newsagent'], [/CONVENIENCE|7 DAYS|TOBACCO|VAPE/, 'convenience'],
    [/PHONE|ELECTRONIC|GAMES/, 'phone'], [/BARBER|NAILS|TATTOO/, 'barber'], [/JEWELLER|OPALS/, 'jeweller'], [/BOOK|MUSIC/, 'books'], [/FLORIST/, 'florist'],
    [/SOUVENIR|TOYS/, 'souvenir'], [/CLOTH|SHOES|SURF|SPORTS|DEPARTMENT/, 'fashion']];
  for (const [rx, k] of M) if (rx.test(w)) return k;
  return 'generic';
}
