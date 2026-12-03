// Phase 6A street kit: one texture atlas, one material and a small chunked batcher for everything the shops, markets and
// empty-area fills add to the street (src/osm/shops.js, src/osm/markets.js, src/osm/fill.js).
//
// Atlas (2048 px wide, canvas y down):
//   y 0..255     swatches: 32 x 4 cells of 64 px (plain colours, umbrella / awning stripes, chalkboards, newspapers, produce,
//                ATM screens, fairy-light bulbs, bunting, hatch windows, menu boards ...): SW.<name> -> cell index
//   y 256..511   four 512 x 256 murals (the game's own: river and bridge, jacarandas, ibis, tropical leaves)
//   y 512..      name signs, 224 x 56 each, 9 per row: shop names from OpenStreetMap, each with a designed sign
//                (signart.js: a chain's colours / sign shape / lettering style from data/brands.json, an independent
//                shop a design for its kind). Never a logo: the name as text, colour bands and stripes only.
//                Signs with the same text and design share a cell (a chain's 9 shops: one cell).
// The emissive map is black except what glows at night: sign lettering / lightboxes, ATM screens, bulbs, hatches.
//
// Geometry goes to KitBatch: merged per (layer, 200 m chunk); 'kit' casts no shadow and is dropped beyond 420 m,
// 'kitS' (umbrellas, stall roofs) casts shadows and is dropped beyond 600 m. Each is a THREE.LOD like kit.js decor chunks
// (kit.js decorLods: the graphics preset scales the distances). One material, so a chunk is one or two draw calls.
import * as THREE from '../../vendor/three/three.module.js';
import { mergeGeometries } from '../../vendor/addons/utils/BufferGeometryUtils.js';
import { decorLods } from '../kit.js';
import { designOf, paintSignArt, lum } from './signart.js';

// (signs 224 x 56, 9 to a row: 576 fit a 4096 px atlas - the point shops took the count past the 448 that 256 x 64 cells held)
const W = 2048, CELL = 64, SW_COLS = 32, MURAL_Y = 256, SIGN_Y = 512, SIGN_W = 224, SIGN_H = 56, SIGN_COLS = 9;
const DOM = typeof document !== 'undefined';

// ------------------------------------------------------------------ swatches
const SWATCH_LIST = [
  'white', 'charcoal', 'steel', 'timber', 'black', 'green', 'canvas', 'red',
  'stripeRed', 'stripeGreen', 'stripeNavy', 'stripeYellow', 'stripeTeal', 'stripeOrange', 'stripeBlue', 'stripeMaroon',
  'chalkSpecials', 'chalkCoffee', 'chalkBrekkie', 'chalkHappy', 'chalkScripts', 'chalkLunch', 'chalkOpen', 'chalkGelato',
  'paper', 'mags', 'apples', 'oranges', 'bananas', 'greens', 'fruitMix', 'flowers',
  'atmScreen', 'atmFace', 'bulbs', 'bunting', 'shrub', 'menu', 'terracotta', 'galv',
  'crates', 'postcards', 'umbWhite', 'umbNavy', 'umbSage', 'umbCharcoal', 'truckCream', 'truckTeal',
  'truckOrange', 'hatch', 'stallTable', 'jars', 'breads', 'plants', 'craft', 'tshirts',
  'fanBlade', 'bike', 'water', 'sand', 'grass', 'kiosk', 'darkGlass', 'cream',
  'brass', 'navy', 'maroon', 'teal', 'mustard', 'sage', 'pink', 'lilac',
  // window decals and sign hardware (sign design pass)
  'openNeon', 'hours', 'payDecal', 'lampHead', 'vinylRed', 'vinylGreen', 'vinylNavy', 'vinylGold', 'vinylWhite', 'vinylBlack', 'vinylPink', 'vinylTeal',
];
// vinyl window bands: swatch -> its colour (shops.js picks the nearest to a sign's accent)
export const VINYL = { vinylRed: '#c8281e', vinylGreen: '#1f7a4a', vinylNavy: '#1d2a50', vinylGold: '#c8a040', vinylWhite: '#f2f0ea', vinylBlack: '#161616', vinylPink: '#d8307a', vinylTeal: '#2a8a8a' };
export const SW = Object.fromEntries(SWATCH_LIST.map((k, i) => [k, i]));
export const STRIPES = ['stripeRed', 'stripeGreen', 'stripeNavy', 'stripeYellow', 'stripeTeal', 'stripeOrange', 'stripeBlue', 'stripeMaroon'];
export const MURALS = 4;

function prng(seed) { let s = (seed >>> 0) || 1; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }
export function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

function paintSwatch(g, e, name, x, y) {
  const S = CELL, R = prng(hashStr(name));
  const fill = (c, xx = x, yy = y, w = S, h = S) => { g.fillStyle = c; g.fillRect(xx, yy, w, h); };
  const stripe = (a, b) => { for (let k = 0; k < 8; k++) fill(k % 2 ? b : a, x + k * 8, y, 8, S); };
  const chalk = (txt, col = '#f4f0e6') => {
    fill('#2a2e2c'); g.strokeStyle = '#8a6a44'; g.lineWidth = 4; g.strokeRect(x + 2, y + 2, S - 4, S - 4);
    g.fillStyle = col; g.font = 'bold 11px "Comic Sans MS", "Segoe Print", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const lines = txt.split('|'); lines.forEach((l, i) => g.fillText(l, x + S / 2, y + S / 2 + (i - (lines.length - 1) / 2) * 13));
    g.fillStyle = 'rgba(240,235,220,0.35)'; for (let k = 0; k < 3; k++) g.fillRect(x + 10 + R() * 30, y + 46 + k * 4, 14 + R() * 10, 1.5);
  };
  const dots = (cols, r = 4) => { for (let k = 0; k < 70; k++) { g.fillStyle = cols[Math.floor(R() * cols.length)]; g.beginPath(); g.arc(x + 3 + R() * (S - 6), y + 3 + R() * (S - 6), r * (0.7 + R() * 0.5), 0, 7); g.fill(); } };
  switch (name) {
    case 'white': fill('#f2f1ec'); break;
    case 'charcoal': fill('#34373b'); break;
    case 'steel': fill('#9aa0a5'); break;
    case 'timber': fill('#8a5e3b'); for (let k = 0; k < 8; k++) fill('rgba(60,36,20,0.25)', x, y + k * 8 + 3, S, 1); break;
    case 'black': fill('#18191b'); break;
    case 'green': fill('#2c5a3c'); break;
    case 'canvas': fill('#e6dcc4'); break;
    case 'red': fill('#b83a30'); break;
    case 'stripeRed': stripe('#c8352c', '#f4f0e8'); break;
    case 'stripeGreen': stripe('#2f7a4a', '#f4f0e8'); break;
    case 'stripeNavy': stripe('#24365e', '#f4f0e8'); break;
    case 'stripeYellow': stripe('#e8b830', '#f4f0e8'); break;
    case 'stripeTeal': stripe('#2a8a8a', '#f4f0e8'); break;
    case 'stripeOrange': stripe('#e0782a', '#f2e6cc'); break;
    case 'stripeBlue': stripe('#3a78c0', '#f4f0e8'); break;
    case 'stripeMaroon': stripe('#7a2a34', '#e8dcc4'); break;
    case 'chalkSpecials': chalk("TODAY'S|SPECIALS"); break;
    case 'chalkCoffee': chalk('COFFEE|& CAKE'); break;
    case 'chalkBrekkie': chalk('BREKKIE|ALL DAY'); break;
    case 'chalkHappy': chalk('HAPPY|HOUR 4-6', '#f6d870'); break;
    case 'chalkScripts': chalk('SCRIPTS|FILLED'); break;
    case 'chalkLunch': chalk('LUNCH|DEALS'); break;
    case 'chalkOpen': chalk('COME IN|WE\'RE OPEN'); break;
    case 'chalkGelato': chalk('GELATO|SMOOTHIES', '#f6c0d0'); break;
    case 'paper':                                       // a city daily's front page (a made-up masthead)
      fill('#ece8de'); g.fillStyle = '#1c1c1c'; g.font = 'bold 9px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText('CITY NEWS', x + S / 2, y + 4);
      fill('#c8302a', x + 6, y + 15, S - 12, 3); g.font = 'bold 12px Arial, sans-serif'; g.fillStyle = '#111'; g.fillText('STALLIONS', x + S / 2, y + 20); g.fillText('BOUNCE', x + S / 2, y + 33);
      fill('#7a8a96', x + 8, y + 47, 22, 13); for (let k = 0; k < 3; k++) fill('#666', x + 34, y + 48 + k * 4, 22, 1.5); break;
    case 'mags': for (let k = 0; k < 4; k++) for (let j = 0; j < 2; j++) fill(['#e04a3a', '#3a7ad0', '#f2c230', '#f0f0f0', '#2aa060', '#e070a0', '#202020'][Math.floor(R() * 7)], x + k * 16 + 1, y + j * 32 + 1, 14, 30); break;
    case 'apples': fill('#5a3a20'); dots(['#c8302a', '#a82020', '#d84a3a', '#6aa040']); break;
    case 'oranges': fill('#5a3a20'); dots(['#f08a20', '#f0a030', '#e07018']); break;
    case 'bananas': fill('#5a3a20'); for (let k = 0; k < 14; k++) { g.strokeStyle = '#e8d040'; g.lineWidth = 5; g.beginPath(); g.arc(x + 8 + R() * 48, y + 4 + R() * 40, 12, 0.3, 1.6); g.stroke(); } break;
    case 'greens': fill('#3a5a28'); dots(['#5aa040', '#3a8a30', '#7ac050', '#2a6a28'], 6); break;
    case 'fruitMix': fill('#5a3a20'); dots(['#c8302a', '#f08a20', '#e8d040', '#5aa040', '#8a3060', '#f0e0b0']); break;
    case 'flowers': fill('#3a5a30'); dots(['#e04a6a', '#f2c230', '#f0f0f0', '#c060c0', '#f07a30'], 4); break;
    case 'atmScreen': fill('#1a2a3a'); fill('#4a9ad0', x + 10, y + 8, 44, 30); fill('#2a3a4a', x + 14, y + 44, 36, 14);
      e.fillStyle = '#6ab8f0'; e.fillRect(x + 10, y + 8, 44, 30); break;
    case 'atmFace': fill('#5a6066'); fill('#3a3e42', x + 6, y + 6, S - 12, S - 12); break;
    case 'bulbs': fill('#202020'); e.fillStyle = '#000'; e.fillRect(x, y, S, S);
      for (let k = 0; k < 8; k++) { const bx = x + 4 + k * 8; g.fillStyle = '#fff2c0'; g.beginPath(); g.arc(bx, y + 32, 3, 0, 7); g.fill(); e.fillStyle = '#ffe2a0'; e.beginPath(); e.arc(bx, y + 32, 3.5, 0, 7); e.fill(); }
      fill('#303030', x, y + 31, S, 1); break;
    case 'bunting': for (let k = 0; k < 4; k++) { g.fillStyle = ['#c8302a', '#f2c230', '#2a78c0', '#2aa060'][k]; g.beginPath(); g.moveTo(x + k * 16, y); g.lineTo(x + k * 16 + 16, y); g.lineTo(x + k * 16 + 8, y + S); g.fill(); } break;
    case 'shrub': fill('#3a6a2e'); dots(['#4a8a3a', '#2e5a26', '#5a9a40', '#3a7a30'], 7); break;
    case 'menu': fill('#f4ecd8'); g.fillStyle = '#3a2a1a'; for (let k = 0; k < 7; k++) g.fillRect(x + 8, y + 8 + k * 7, 30 + R() * 14, 2); e.fillStyle = '#c8b898'; e.fillRect(x, y, S, S); break;
    case 'terracotta': fill('#b4643c'); break;
    case 'galv': fill('#a8acae'); for (let k = 0; k < 8; k++) fill('rgba(255,255,255,0.12)', x + k * 8, y, 2, S); break;
    case 'crates': fill('#9a7a4a'); for (let k = 0; k < 4; k++) fill('#6a4a2a', x, y + k * 16, S, 2); for (let k = 0; k < 4; k++) fill('#6a4a2a', x + k * 16, y, 2, S); break;
    case 'postcards': for (let k = 0; k < 4; k++) for (let j = 0; j < 4; j++) fill(['#4a9ad0', '#e8c070', '#5aa040', '#e07a50', '#f0f0f0'][Math.floor(R() * 5)], x + k * 16 + 1, y + j * 16 + 1, 14, 14); break;
    case 'umbWhite': fill('#f2efe6'); break;
    case 'umbNavy': fill('#26344e'); break;
    case 'umbSage': fill('#8a9e86'); break;
    case 'umbCharcoal': fill('#3e4246'); break;
    case 'truckCream': fill('#efe6d0'); fill('#c8402e', x, y + 44, S, 8); break;
    case 'truckTeal': fill('#2a8a8a'); fill('#f2e6cc', x, y + 40, S, 6); break;
    case 'truckOrange': fill('#e0782a'); fill('#2a2a2a', x, y + 48, S, 6); break;
    case 'hatch': fill('#f4e0b0'); fill('#3a2a1a', x + 6, y + 40, S - 12, 6); e.fillStyle = '#f0d090'; e.fillRect(x, y, S, S); break;
    case 'stallTable': fill('#e8e2d4'); fill('#c8bca4', x, y + 54, S, 10); break;
    case 'jars': fill('#e8e2d4'); for (let k = 0; k < 6; k++) for (let j = 0; j < 3; j++) fill(['#e0a030', '#c84a30', '#7a3a20', '#e8d060'][Math.floor(R() * 4)], x + 3 + k * 10, y + 8 + j * 18, 8, 14); break;
    case 'breads': fill('#e8e2d4'); for (let k = 0; k < 12; k++) { g.fillStyle = ['#c98a40', '#a86a30', '#e0b070'][Math.floor(R() * 3)]; g.beginPath(); g.ellipse(x + 8 + (k % 4) * 16, y + 12 + Math.floor(k / 4) * 18, 7, 5, 0, 0, 7); g.fill(); } break;
    case 'plants': fill('#6a4a30'); dots(['#3a8a30', '#5aa040', '#2a6a28', '#7ac050'], 7); break;
    case 'craft': fill('#e8e2d4'); for (let k = 0; k < 8; k++) fill(['#c86a8a', '#4a7ab0', '#e8b030', '#5aa070', '#8a5ab0'][Math.floor(R() * 5)], x + 4 + (k % 4) * 15, y + 8 + Math.floor(k / 4) * 26, 12, 20); break;
    case 'tshirts': fill('#e8e2d4'); for (let k = 0; k < 6; k++) fill(['#f0f0f0', '#2a2a2a', '#c8302a', '#2a78c0', '#e8b030', '#5aa070'][k], x + 2 + k * 10, y + 6, 9, 30); break;
    case 'fanBlade': fill('#e8e4dc'); break;
    case 'bike': fill('#2a2a2a'); break;
    case 'water': fill('#5a8ab0'); break;
    case 'sand': fill('#e0cc9a'); break;
    case 'grass': fill('#5a8a3a'); break;
    case 'kiosk': fill('#2a5a4a'); fill('#e8dcc0', x, y + 20, S, 4); break;
    case 'darkGlass': fill('#20282e'); break;
    case 'cream': fill('#e8dcc0'); break;
    case 'brass': fill('#b08a40'); break;
    case 'navy': fill('#22304e'); break;
    case 'maroon': fill('#6a2430'); break;
    case 'teal': fill('#2a7a7a'); break;
    case 'mustard': fill('#d0a030'); break;
    case 'sage': fill('#8a9e86'); break;
    case 'pink': fill('#e07aa0'); break;
    case 'lilac': fill('#9a7ac8'); break;
    case 'openNeon': {                                  // an OPEN sign hung in the window (glows at night)
      fill('#141418'); g.strokeStyle = '#4fb8ff'; g.lineWidth = 2; g.strokeRect(x + 4, y + 14, S - 8, S - 28);
      g.fillStyle = '#ff4060'; g.font = 'bold 15px "Segoe UI", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('OPEN', x + S / 2, y + S / 2 + 1);
      e.strokeStyle = '#3a9ae0'; e.lineWidth = 2.5; e.strokeRect(x + 4, y + 14, S - 8, S - 28);
      e.fillStyle = '#ff3050'; e.font = g.font; e.textAlign = 'center'; e.textBaseline = 'middle'; e.fillText('OPEN', x + S / 2, y + S / 2 + 1); break;
    }
    case 'hours':                                       // the trading hours sticker on the door glass
      fill('#f4f2ec'); fill('#1a1a1a', x + 6, y + 6, S - 12, 9);
      for (let k = 0; k < 7; k++) { fill('#3a3a3a', x + 8, y + 20 + k * 6, 18, 2); fill('#3a3a3a', x + 34, y + 20 + k * 6, 22, 2); } break;
    case 'payDecal':                                    // card / payment stickers (plain coloured tiles: no card logos)
      fill('#e8ecef'); [['#1a3a8a', 4, 6], ['#e0402a', 34, 6], ['#2a8a5a', 4, 34], ['#f2b830', 34, 34]].forEach(([c, a, b]) => fill(c, x + a, y + b, 26, 24)); break;
    case 'lampHead': fill('#fff2d0'); e.fillStyle = '#ffe2a8'; e.fillRect(x, y, S, S); break;
    default:
      if (VINYL[name]) {                                // a frosted vinyl band across the glass: a colour stripe and a dot line
        fill(VINYL[name]); g.fillStyle = lum(VINYL[name]) > 0.5 ? 'rgba(0,0,0,0.25)' : 'rgba(255,255,255,0.4)';
        for (let k = 0; k < 8; k++) { g.beginPath(); g.arc(x + 4 + k * 8, y + S / 2, 1.6, 0, 7); g.fill(); }
        fill('rgba(255,255,255,0.18)', x, y, S, 3); break;
      }
      fill('#ff00ff');
  }
}

// ------------------------------------------------------------------ murals (the game's own artwork, 512 x 256)
function paintMural(g, i, x, y) {
  const R = prng(0x6a11 + i * 977), w = 512, h = 256;
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  if (i === 0) {                                       // river at dusk under a steel truss bridge
    const sk = g.createLinearGradient(0, y, 0, y + h); sk.addColorStop(0, '#f2a65a'); sk.addColorStop(0.55, '#e0607a'); sk.addColorStop(1, '#3a3a7a');
    g.fillStyle = sk; g.fillRect(x, y, w, h);
    g.fillStyle = '#f8d870'; g.beginPath(); g.arc(x + 360, y + 120, 34, 0, 7); g.fill();
    g.fillStyle = '#2a2a4a'; g.fillRect(x, y + 170, w, 86);
    g.strokeStyle = '#1a1a2e'; g.lineWidth = 6; g.beginPath(); g.moveTo(x + 40, y + 170); g.quadraticCurveTo(x + 256, y + 40, x + 472, y + 170); g.stroke();
    g.lineWidth = 3; for (let k = 0; k <= 16; k++) { const px = x + 40 + k * 27; const py = y + 170 - Math.sin(k / 16 * Math.PI) * 92; g.beginPath(); g.moveTo(px, y + 170); g.lineTo(px, py); g.stroke(); }
    g.fillStyle = 'rgba(255,220,160,0.5)'; for (let k = 0; k < 30; k++) g.fillRect(x + R() * w, y + 180 + R() * 70, 20 + R() * 30, 2);
  } else if (i === 1) {                                // jacaranda blossom
    g.fillStyle = '#f4efe2'; g.fillRect(x, y, w, h);
    g.strokeStyle = '#4a3a30'; g.lineWidth = 10; g.beginPath(); g.moveTo(x + 250, y + h); g.quadraticCurveTo(x + 230, y + 150, x + 140, y + 80); g.moveTo(x + 245, y + 170); g.quadraticCurveTo(x + 300, y + 110, x + 400, y + 70); g.stroke();
    for (let k = 0; k < 900; k++) { g.fillStyle = ['#8e72cf', '#a68ae0', '#6a52b0', '#c2aef0'][Math.floor(R() * 4)]; g.beginPath(); g.arc(x + 40 + R() * 440, y + 10 + R() * 150 * (0.6 + R() * 0.6), 3 + R() * 5, 0, 7); g.fill(); }
  } else if (i === 2) {                                // an ibis on a bold sunburst
    g.fillStyle = '#2a8a8a'; g.fillRect(x, y, w, h);
    for (let k = 0; k < 18; k++) { g.fillStyle = k % 2 ? '#f2c230' : '#e0782a'; g.beginPath(); g.moveTo(x + 256, y + 128); const a = k / 18 * Math.PI * 2; g.arc(x + 256, y + 128, 400, a, a + Math.PI / 18); g.fill(); }
    g.fillStyle = '#f4f2ec'; g.beginPath(); g.ellipse(x + 256, y + 140, 90, 52, -0.1, 0, 7); g.fill();
    g.fillStyle = '#1a1a1a'; g.beginPath(); g.ellipse(x + 172, y + 150, 30, 20, 0.3, 0, 7); g.fill();
    g.strokeStyle = '#1a1a1a'; g.lineWidth = 12; g.beginPath(); g.moveTo(x + 320, y + 112); g.quadraticCurveTo(x + 350, y + 60, x + 380, y + 64); g.stroke();
    g.lineWidth = 6; g.beginPath(); g.moveTo(x + 384, y + 64); g.quadraticCurveTo(x + 430, y + 90, x + 440, y + 130); g.stroke();
    g.lineWidth = 5; g.beginPath(); g.moveTo(x + 240, y + 188); g.lineTo(x + 236, y + 250); g.moveTo(x + 270, y + 188); g.lineTo(x + 276, y + 250); g.stroke();
  } else {                                             // big tropical leaves
    g.fillStyle = '#e8d8a8'; g.fillRect(x, y, w, h);
    for (let k = 0; k < 16; k++) {
      const cx = x + R() * w, cy = y + R() * h, s = 40 + R() * 70, a = R() * 6.28;
      g.save(); g.translate(cx, cy); g.rotate(a);
      g.fillStyle = ['#2e6a3a', '#3a8a48', '#1e5a30', '#5aa050'][Math.floor(R() * 4)];
      g.beginPath(); g.ellipse(0, 0, s, s * 0.38, 0, 0, 7); g.fill();
      g.strokeStyle = 'rgba(240,240,200,0.5)'; g.lineWidth = 2; g.beginPath(); g.moveTo(-s, 0); g.lineTo(s, 0); g.stroke();
      g.restore();
    }
    g.fillStyle = '#e0607a'; for (let k = 0; k < 6; k++) { g.beginPath(); g.arc(x + R() * w, y + R() * h, 10 + R() * 8, 0, 7); g.fill(); }
  }
  g.restore();
}

// ------------------------------------------------------------------ name signs
// The design (signart.js designOf): a chain - data/brands.json via tools/build_shops.py - wears its colour scheme, sign
// shape and lettering style; an independent shop a design for its kind. No logo is ever drawn.
/** a sign's design { shape, bg, fg, accent, font, case, lit, blade, brand } */
export function signStyle(sign) { return sign._spec || (sign._spec = designOf(sign)); }
function paintSign(g, e, x, y, sign) { paintSignArt(g, e, x, y, SIGN_W, SIGN_H, signStyle(sign), sign.text); }

// ------------------------------------------------------------------ the atlas + material
// Signs are reserved first (kitReserve: shops, markets), then the layout is fixed by the first uv request (the atlas
// height follows the number of signs), then kitMaterial() paints it.
let SIGNS = [], H_FIX = 0, CAP = 0, MAT = null;
let SIGN_KEYS = new Map();
/** reserve a name sign { text, kind, design?, seed } -> its index (or -1 once the atlas is full / laid out). A chain's
 *  signs with the same text share one cell (a sign with `key` shares with others of the same key). */
export function kitReserve(sign) {
  const key = sign.key || (sign.design ? 'b|' + sign.text + '|' + JSON.stringify(sign.design) : null);
  if (key && SIGN_KEYS.has(key)) return SIGN_KEYS.get(key);
  if (H_FIX && SIGNS.length >= CAP) return -1;
  SIGNS.push(sign);
  if (key) SIGN_KEYS.set(key, SIGNS.length - 1);
  return SIGNS.length - 1;
}
/** the design of reserved sign i (shops.js shapes the sign's hardware from it) */
export function kitSignSpec(i) { return SIGNS[i] ? signStyle(SIGNS[i]) : null; }
function layoutH() {
  if (H_FIX) return H_FIX;
  const rows = Math.ceil(SIGNS.length / SIGN_COLS);
  let H = 512; while (H < SIGN_Y + rows * SIGN_H && H < 4096) H *= 2;
  H_FIX = H; CAP = Math.floor((H - SIGN_Y) / SIGN_H) * SIGN_COLS;
  return H;
}
/** the one material (paints the atlas the first time) */
export function kitMaterial() {
  if (MAT) return MAT;
  const H = layoutH(), n = Math.min(SIGNS.length, CAP);
  const mat = MAT = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.0 });
  mat.name = 'shopkit';
  mat.userData.atlas = { w: W, h: H, signs: n };
  if (DOM) {
    const c = document.createElement('canvas'), ec = document.createElement('canvas');
    c.width = ec.width = W; c.height = ec.height = H;
    const g = c.getContext('2d'), e = ec.getContext('2d');
    e.fillStyle = '#000'; e.fillRect(0, 0, W, H);
    SWATCH_LIST.forEach((k, i) => paintSwatch(g, e, k, (i % SW_COLS) * CELL, Math.floor(i / SW_COLS) * CELL));
    for (let i = 0; i < MURALS; i++) paintMural(g, i, i * 512, MURAL_Y);
    for (let i = 0; i < n; i++) paintSign(g, e, (i % SIGN_COLS) * SIGN_W, SIGN_Y + Math.floor(i / SIGN_COLS) * SIGN_H, SIGNS[i]);
    const tex = cc => { const t = new THREE.CanvasTexture(cc); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
    mat.map = tex(c); mat.emissiveMap = tex(ec);
    mat.needsUpdate = true;
  }
  return mat;
}
export function kitReset() { SIGNS = []; SIGN_KEYS = new Map(); H_FIX = 0; CAP = 0; MAT = null; }
/** the atlas's state (the bake: src/stream/gamedata.js) and back (the phone, before kitMaterial paints it) */
export function kitState() { return { signs: SIGNS, keys: [...SIGN_KEYS], h: H_FIX, cap: CAP }; }
export function kitRestore(st) { SIGNS = st.signs; SIGN_KEYS = new Map(st.keys); H_FIX = st.h; CAP = st.cap; MAT = null; }
export function kitSigns() { return SIGNS.length; }
/** uv rect [u0, v0, u1, v1] of swatch cell i (inset so mips don't bleed) */
export function swUV(i) {
  const H = layoutH(), x = (i % SW_COLS) * CELL, y = Math.floor(i / SW_COLS) * CELL, k = 6;
  return [(x + k) / W, 1 - (y + CELL - k) / H, (x + CELL - k) / W, 1 - (y + k) / H];
}
export function muralUV(i) { const H = layoutH(), x = (i % MURALS) * 512, y = MURAL_Y; return [(x + 3) / W, 1 - (y + 253) / H, (x + 509) / W, 1 - (y + 3) / H]; }
/** uv rect of name sign i, or null past what the atlas holds */
export function signUV(i) {
  const H = layoutH();
  if (!(i >= 0) || i >= CAP) return null;
  const x = (i % SIGN_COLS) * SIGN_W, y = SIGN_Y + Math.floor(i / SIGN_COLS) * SIGN_H;
  return [(x + 1) / W, 1 - (y + SIGN_H - 1) / H, (x + SIGN_W - 1) / W, 1 - (y + 1) / H];
}

// ------------------------------------------------------------------ geometry helpers (uv rect r = [u0, v0, u1, v1])
function setUV(g, r) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, r[0] + uv.getX(i) * (r[2] - r[0]), r[1] + uv.getY(i) * (r[3] - r[1]));
  return g;
}
const tr = (g, x, y, z, ry = 0) => { if (ry) g.rotateY(ry); g.translate(x, y, z); return g; };
/** box w (local x) x h x d (local z), base at y, centred (x, z), turned ry, every face showing uv rect r */
export const kbox = (r, w, h, d, x, y, z, ry = 0) => tr(setUV(new THREE.BoxGeometry(w, h, d), r), x, y + h / 2, z, ry);
export const kcyl = (r, rt, rb, h, x, y, z, seg = 8, open = false) => tr(setUV(new THREE.CylinderGeometry(rt, rb, h, seg, 1, open), r), x, y + h / 2, z);
/** cone canopy (umbrella / parasol): radius rad, height h above y (the rim), the uv rect wraps round it */
export const kcone = (r, rad, h, x, y, z, seg = 8) => tr(setUV(new THREE.ConeGeometry(rad, h, seg, 1, true), r), x, y + h / 2, z);
/** a vertical quad facing (nx, nz): centre (x, y, z), width w along (-nz, nx), height h; two-sided adds the back face */
export function kquad(r, w, h, x, y, z, nx, nz, twoSided = false) {
  const g = new THREE.PlaneGeometry(w, h);
  setUV(g, r);
  g.rotateY(Math.atan2(nx, nz));
  g.translate(x, y, z);
  if (!twoSided) return g;
  const b = new THREE.PlaneGeometry(w, h); setUV(b, r); b.rotateY(Math.atan2(-nx, -nz)); b.translate(x - nx * 0.004, y, z - nz * 0.004);
  return mergeGeometries([g, b]);
}
/** a horizontal quad (top up) w x d centred at (x, y, z), turned ry */
export function kflat(r, w, d, x, y, z, ry = 0) { const g = new THREE.PlaneGeometry(w, d); setUV(g, r); g.rotateX(-Math.PI / 2); return tr(g, x, y, z, ry); }
/** a tilted quad from bottom edge (a, b) at height ya to the top edge offset by (tx, ty, tz) (A-frame faces, roofs) */
export function kslope(r, ax, ay, az, bx, bz, tx, ty, tz) {
  const g = new THREE.BufferGeometry();
  const P = [ax, ay, az, bx, ay, bz, bx + tx, ay + ty, bz + tz, ax + tx, ay + ty, az + tz];
  const idx = [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2];
  const pos = [], uv = [], U = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
  for (const i of idx) { pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); uv.push(U[i][0], U[i][1]); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------ batcher
// (300 m chunks, and the street dressing casts no sun shadow: measured at the Mall, Phase 6A's meshes cost ~12 draws and
//  0.4 ms of render CPU with 200 m chunks and a shadow-casting layer; markets keep their canopies' shadows)
const CHUNK = 300;
const CUT = { kit: 480, kitS: 600 };
export class KitBatch {
  constructor({ shadows = true } = {}) { this.map = new Map(); this.tris = 0; this.items = 0; this.shadows = shadows; }
  /** layer 'kit' (no shadow, near) or 'kitS' (casts shadows; a batch made with { shadows: false } folds it into 'kit') */
  add(g, layer = 'kit', cx = null, cz = null) {
    if (layer === 'kitS' && !this.shadows) layer = 'kit';
    if (!g) return;
    const ng = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(ng.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') ng.deleteAttribute(k);
    if (!ng.attributes.normal) ng.computeVertexNormals();
    if (cx === null) { ng.computeBoundingSphere(); cx = ng.boundingSphere.center.x; cz = ng.boundingSphere.center.z; }
    const key = layer + '|' + Math.floor(cx / CHUNK) + ',' + Math.floor(cz / CHUNK);
    let a = this.map.get(key); if (!a) this.map.set(key, a = []);
    a.push(ng);
    this.tris += ng.attributes.position.count / 3;
  }
  /** merge into meshes under `parent` (a Group); returns the meshes. lod=false: plain meshes (markets toggle a group) */
  flush(parent, mat, opts = {}) {
    const out = [];
    for (const [key, list] of this.map) {
      const geo = mergeGeometries(list, false);
      if (!geo) continue;
      // (the bake keeps each merged piece: KitBatch.capture, src/stream/gamedata.js - the phone makes the same meshes)
      if (KitBatch.capture) (this.dumped ||= []).push({ key, pos: geo.attributes.position.array, nor: geo.attributes.normal.array, uv: geo.attributes.uv.array });
      out.push(kitMesh(key, geo, parent, mat, opts));
    }
    this.map.clear();
    return out;
  }
  /** the meshes again from the bake's pieces (flush's dumped list) */
  static fromDump(dumped, parent, mat, opts = {}) {
    return (dumped || []).map(d => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(d.pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(d.nor, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2));
      return kitMesh(d.key, geo, parent, mat, opts);
    });
  }
}
KitBatch.capture = false;
function kitMesh(key, geo, parent, mat, { lod = true, name = 'shopkit' } = {}) {
  const [layer, ck] = key.split('|');
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name + '-' + layer + '-' + ck;
  mesh.castShadow = layer === 'kitS'; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  geo.computeBoundingSphere();
  if (lod) {
    const [i, j] = ck.split(',').map(Number), x = (i + 0.5) * CHUNK, z = (j + 0.5) * CHUNK, cut = CUT[layer] || 420;
    const L = new THREE.LOD(); L.position.set(x, 0, z); L.updateMatrix(); L.matrixAutoUpdate = false;
    const none = new THREE.Object3D(); none.matrixAutoUpdate = false;
    mesh.position.set(-x, 0, -z); mesh.updateMatrix();
    L.addLevel(mesh, 0); L.addLevel(none, cut, 0.06); L.userData.cut = cut; decorLods.push(L);
    parent.add(L); L.updateMatrixWorld(true);
  } else parent.add(mesh);
  return mesh;
}
