import * as THREE from '../vendor/three/three.module.js';
import { designOf, paintSignArt, kindOfWord } from './osm/signart.js';
import { TOUCH, DETAIL as DEVICE } from './device.js';   // (DEVICE.photoTex: the photo texture size this device gets)
import { loadKTX2For, adoptCompressed } from './ktx2.js';

function mk(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}
function tex(c, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.userData.freeCanvas = true;   // (painted once, never redrawn: on an iPhone the canvas goes once it's uploaded, src/phonemem.js)
  return t;
}
function grain(ctx, w, h, amt) {
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amt;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
}
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];

// Facade tiles cover 4 bays x 4 floors = 16 m x 14.4 m.
export const TILE_W = 16, TILE_H = 14.4;

function facade(style) {
  const [c, g] = mk(512, 512);
  const [ec, eg] = mk(512, 512);   // night-time window glow
  eg.fillStyle = '#000'; eg.fillRect(0, 0, 512, 512);
  const [rc, rg] = mk(512, 512);   // G = roughness, B = metalness
  const glassy = style.startsWith('glass');
  rg.fillStyle = glassy ? 'rgb(0,120,90)' : 'rgb(0,225,0)'; rg.fillRect(0, 0, 512, 512);
  const [hc, hg] = mk(512, 512);   // height: wall high, glass recessed
  hg.fillStyle = '#fff'; hg.fillRect(0, 0, 512, 512);
  const W = (x, y, w, h) => {
    rg.fillStyle = glassy ? 'rgb(0,18,235)' : 'rgb(0,30,190)'; rg.fillRect(x, y, w, h);
    hg.fillStyle = glassy ? '#888' : '#000'; hg.fillRect(x, y, w, h);
    if (Math.random() < 0.42) { eg.fillStyle = pick(['#ffd79a', '#ffe7c0', '#fff4e0', '#cfe6ff', '#ffc878']); eg.globalAlpha = rnd(0.55, 1); eg.fillRect(x, y, w, h); eg.globalAlpha = 1; }
  };
  const out = t => ({ map: t, emi: tex(ec), rm: linTex(rc), nrm: normalFromHeight(hc, glassy ? 2 : 4) });
  const bw = 128, fh = 128;
  // Weathering on masonry/concrete: faint rain streaks running down from each sill, plus soot along the cornices.
  const streaks = (wins, alpha = 0.09) => {
    for (const [x, y, w] of wins) {
      for (let k = 0; k < 3; k++) {
        const sx = x + rnd(2, w - 2), len = rnd(14, 46);
        const gr = g.createLinearGradient(0, y, 0, y + len);
        gr.addColorStop(0, `rgba(40,36,30,${alpha * rnd(0.6, 1.3)})`); gr.addColorStop(1, 'rgba(40,36,30,0)');
        g.fillStyle = gr; g.fillRect(sx, y, rnd(1.5, 4), len);
      }
    }
  };
  const S = {
    glassBlue: { frame: '#a9b6be', glass: ['#4d7f9e', '#6c9fbf', '#3b6683'], mull: 6, spandrel: '#51708a' },
    glassGreen: { frame: '#8fa7a2', glass: ['#4d8479', '#6aa294', '#3d6c63'], mull: 6, spandrel: '#44685f' },
    glassDark: { frame: '#3a4450', glass: ['#28323d', '#394756', '#1f2831'], mull: 4, spandrel: '#232b35' },
    glassSilver: { frame: '#c9d0d6', glass: ['#8fa5b5', '#a9bccb', '#7890a3'], mull: 8, spandrel: '#9aabb9' },
  }[style];
  if (S) {
    g.fillStyle = S.frame; g.fillRect(0, 0, 512, 512);
    for (let f = 0; f < 4; f++) for (let b = 0; b < 4; b++) {
      const x = b * bw, y = f * fh;
      const gr = g.createLinearGradient(x, y, x + bw, y + fh);
      const base = pick(S.glass);
      gr.addColorStop(0, '#dff0ff'); gr.addColorStop(0.18, base); gr.addColorStop(0.7, base); gr.addColorStop(1, '#1d2a35');
      g.fillStyle = gr;
      g.fillRect(x + S.mull, y + 18, bw - S.mull * 2, fh - 22);
      W(x + S.mull, y + 18, bw - S.mull * 2, fh - 22);
      g.fillStyle = S.spandrel; g.fillRect(x, y, bw, 16);
      hg.fillStyle = '#fff'; hg.fillRect(x, y, bw, 16);
      if (Math.random() < 0.35) { g.fillStyle = 'rgba(235,235,225,0.55)'; g.fillRect(x + S.mull, y + 18, bw - S.mull * 2, rnd(10, 60)); } // blinds
      g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x + S.mull + 10, y + 18, 8, fh - 22);
    }
    grain(g, 512, 512, 10);
    return out(tex(c));
  }
  if (style === 'concrete' || style === 'podium') {
    const wall = style === 'concrete' ? '#d9d4c9' : '#cbbfa8';
    g.fillStyle = wall; g.fillRect(0, 0, 512, 512);
    for (let f = 0; f < 4; f++) {
      const y = f * fh;
      g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, y + fh - 6, 512, 6);
      for (let b = 0; b < 4; b++) {
        const x = b * bw;
        g.fillStyle = '#2a3238'; g.fillRect(x + 10, y + 34, bw - 20, fh - 62);
        g.fillStyle = pick(['#3f5461', '#4b6270', '#34444e']); g.fillRect(x + 14, y + 38, bw - 28, fh - 70);
        W(x + 14, y + 38, bw - 28, fh - 70);
        if (Math.random() < 0.4) { g.fillStyle = '#e7e2d6'; g.fillRect(x + 14, y + 38, bw - 28, rnd(8, 30)); }
        g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x + 10, y + fh - 28, bw - 20, 4);
        streaks([[x + 10, y + fh - 24, bw - 20]], 0.1);
      }
    }
    grain(g, 512, 512, 18);
    return out(tex(c));
  }
  if (style === 'sandstone') {
    // Honey-buff Brisbane sandstone (City Hall / Queen St heritage, REFERENCE.md ~#cdb592). Block joints come from the
    // photo detail map in the material (detail_stone.jpg), so only faint courses are drawn here.
    g.fillStyle = '#cfb894'; g.fillRect(0, 0, 512, 512);
    for (let y = 0; y < 512; y += 16) { g.fillStyle = 'rgba(120,90,50,0.05)'; g.fillRect(0, y, 512, 1); }
    for (let f = 0; f < 4; f++) {
      const y = f * fh;
      g.fillStyle = '#ddc9a3'; g.fillRect(0, y + fh - 14, 512, 10); // cornice
      g.fillStyle = 'rgba(60,45,30,0.10)'; g.fillRect(0, y + fh - 4, 512, 3); // soot under the cornice
      streaks([0, 1, 2, 3].map(b => [b * bw + 34, y + 106, 60]), 0.08);
      for (let b = 0; b < 4; b++) {
        const x = b * bw + 34;
        g.fillStyle = '#e9dcbc'; g.fillRect(x - 6, y + 22, 72, 88);
        g.fillStyle = '#2d3a42';
        W(x, y + 30, 60, 74);
        g.beginPath(); g.moveTo(x, y + 104); g.lineTo(x, y + 52); g.arc(x + 30, y + 52, 30, Math.PI, 0); g.lineTo(x + 60, y + 104); g.fill();
        g.strokeStyle = '#f4efe2'; g.lineWidth = 3;
        g.beginPath(); g.moveTo(x + 30, y + 24); g.lineTo(x + 30, y + 104); g.moveTo(x, y + 70); g.lineTo(x + 60, y + 70); g.stroke();
      }
    }
    grain(g, 512, 512, 22);
    return out(tex(c));
  }
  if (style === 'brick') {
    g.fillStyle = '#9b5838'; g.fillRect(0, 0, 512, 512);
    for (let y = 0; y < 512; y += 8) for (let x = (y / 8) % 2 ? 0 : 8; x < 512; x += 16) {
      g.fillStyle = `rgb(${rnd(135, 170)},${rnd(70, 95)},${rnd(45, 60)})`; g.fillRect(x, y, 15, 7);
    }
    for (let f = 0; f < 4; f++) for (let b = 0; b < 4; b++) {
      const x = b * bw + 38, y = f * fh + 26;
      g.fillStyle = '#efe6d2'; g.fillRect(x - 5, y - 5, 62, 86);
      g.fillStyle = '#283238'; g.fillRect(x, y, 52, 76); W(x, y, 52, 76);
      g.fillStyle = '#efe6d2'; g.fillRect(x + 24, y, 4, 76); g.fillRect(x, y + 36, 52, 4);
      streaks([[x - 5, y + 81, 62]], 0.07);
    }
    for (let f = 0; f < 4; f++) { g.fillStyle = 'rgba(236,226,204,0.85)'; g.fillRect(0, f * fh + fh - 10, 512, 6); } // cream render band per floor
    grain(g, 512, 512, 14);
    return out(tex(c));
  }
  if (style === 'apartment') {
    g.fillStyle = '#eceae4'; g.fillRect(0, 0, 512, 512);
    for (let f = 0; f < 4; f++) {
      const y = f * fh;
      for (let b = 0; b < 4; b++) {
        const x = b * bw;
        g.fillStyle = pick(['#56707f', '#607c8a', '#4a5f6b']); g.fillRect(x + 8, y + 10, bw - 16, fh - 40);
        W(x + 8, y + 10, bw - 16, fh - 40);
        if (Math.random() < 0.5) { g.fillStyle = 'rgba(245,240,230,0.7)'; g.fillRect(x + 8, y + 10, rnd(20, 60), fh - 40); }
      }
      g.fillStyle = '#ffffff'; g.fillRect(0, y + fh - 30, 512, 12);           // balcony slab
      g.fillStyle = 'rgba(160,200,210,0.55)'; g.fillRect(0, y + fh - 50, 512, 20); // glass balustrade
      g.fillStyle = '#d9d6cf'; g.fillRect(0, y + fh - 18, 512, 18);
      streaks([0, 1, 2, 3].map(b => [b * bw + 8, y + fh - 18, bw - 16]), 0.06);
    }
    grain(g, 512, 512, 8);
    return out(tex(c));
  }
  throw new Error('unknown facade ' + style);
}

export const FACADES = ['glassBlue', 'glassGreen', 'glassDark', 'glassSilver', 'concrete', 'podium', 'sandstone', 'brick', 'apartment'];
export function makeFacades() {
  const o = {};
  for (const s of FACADES) o[s] = facade(s);
  return o;
}

// Ground-floor shopfronts: an atlas of SHOP_ROWS rows, each a 16 m x 4.5 m band of 4 shop bays (4 m each).
// buildings.js maps u along the frontage (16 m per repeat) and gives every building one row (v = row / SHOP_ROWS),
// so neighbouring buildings show different shops and the same bay never marches down a whole street.
// 8 rows (32 different shops): with 4 rows (16 shops) every frontage repeated its row every 16 m and the same few
// shops ran the length of Grey St (street check 2026-10-02)
// Phase 6A (src/osm/shops.js): 12 rows. Rows 4-11 of the wall are the original 8 (same shops, same order); rows 0-3 are
// 16 more kinds (bank, bakery, newsagent, bottle-o, grocer, souvenirs, gelato, barber, juice, kebab, pub, florist ...)
// that the real OpenStreetMap shops pick their bay from, and that a third of the other buildings use. ?shops=0: the
// 8-row atlas as it was (A/B).
export const PHASE6A = !(typeof location !== 'undefined' && /[?&]shops=0(&|$)/.test(location.search || ''));
export const SHOP_ROWS = PHASE6A ? 12 : 8;
export const SHOP_ROWS_LEGACY = 8;
// v1 (superseded by the shopfrontTex below, kept for reference): the lit interior was painted into the albedo, so the
// sun lit it like a mural and every street read as a row of bright catalogue pictures with cut-out customers.
function shopfrontTexV1() {
  // Brisbane CBD street level: aluminium-framed glazing into lit interiors (cafes, fashion, convenience, pharmacy, bars,
  // phone shops, banks, books), glass doors, dark tiled stall risers, and a dark header band above the awning line (3.9 m).
  // 1024 x 1024 canvas: rows of 256 px (4.5 m, 56.9 px/m) x bays of 256 px (4 m, 64 px/m). Deterministic (seeded).
  const W = 1024, RH = 256, BW = 256, PX = RH / 4.5;
  const [c, g] = mk(W, RH * SHOP_ROWS);
  const R = prng(0x5b0f);
  const rr = (a, b) => a + R() * (b - a), pk = a => a[Math.floor(R() * a.length)];
  // 16 bays: every kind at least once and only ONE vacant shop in the whole atlas (the old 4-bay tile put a
  // "FOR LEASE" sign every 16 m of every street).
  const kinds = ['cafe', 'fashion', 'convenience', 'pharmacy', 'food', 'bar', 'phone', 'bank', 'books', 'shoes', 'jeweller',
    'fashion', 'cafe', 'sushi', 'fashion', 'lease'];
  for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
  const GARMENT = ['#1c1c1c', '#c9b79c', '#7a2e3b', '#2d4a6e', '#e8e2d6', '#556b4f', '#b24a3a', '#d8c27a', '#4d4f59', '#f2f0ea', '#8aa3b8', '#3b3b40'];
  const person = (x, yFloor, s) => {        // a customer / staff silhouette seen through the glass (head + shoulders + body)
    const col = pk(['#2b2b2b', '#6b4a2b', '#1e3a5a', '#7a2e3b', '#d9d4c8', '#3d5a3a', '#5a5a62']);
    g.fillStyle = col; g.beginPath(); g.moveTo(x - 11 * s, yFloor); g.lineTo(x - 9 * s, yFloor - 62 * s); g.quadraticCurveTo(x, yFloor - 72 * s, x + 9 * s, yFloor - 62 * s); g.lineTo(x + 11 * s, yFloor); g.fill();
    g.fillStyle = pk(['#e0b89a', '#c68d6b', '#8d5a3c', '#f0cfb4']); g.beginPath(); g.arc(x, yFloor - 80 * s, 8 * s, 0, 7); g.fill();
    g.fillStyle = pk(['#1b1410', '#3a2a1c', '#6b4a2b', '#c9a26a', '#111']); g.beginPath(); g.arc(x, yFloor - 83 * s, 8 * s, Math.PI, 0); g.fill();
  };
  const shelves = (x0, x1, top, rows, cols) => {   // back-wall shelving with coloured stock
    for (let r = 0; r < rows; r++) {
      const y = top + r * 26;
      g.fillStyle = '#d8dcdc'; g.fillRect(x0, y + 18, x1 - x0, 3);
      for (let x = x0 + 2; x < x1 - 6; x += rr(6, 10)) { g.fillStyle = pk(cols); g.fillRect(x, y + rr(2, 6), rr(4, 7), 18 - rr(0, 5)); }
    }
  };
  function bay(x0, y0, kind) {
    const Y = m => y0 + Math.round(RH - m * PX);
    const top = Y(3.55), bot = Y(0.42), floor = bot - 6, gw = BW - 12;
    // header band above the awning: painted render / cladding, with a thin shadow line under the soffit
    g.fillStyle = pk(['#3a3d40', '#4a4540', '#2b2e33', '#56514a', '#3d4248', '#5b5f63']); g.fillRect(x0, y0, BW, Y(3.9) - y0);
    const IN = {
      cafe: ['#ecd8b4', '#8a6a4a'], food: ['#f1dcb8', '#7a5638'], sushi: ['#f4ede0', '#8c6c50'], bar: ['#5a3e2a', '#1d1510'],
      fashion: ['#f3f1ec', '#b9b3aa'], shoes: ['#f6f4ef', '#c4bdb2'], convenience: ['#eef3f2', '#9aa6a8'], pharmacy: ['#f7fafa', '#c4cccc'],
      phone: ['#fbfbfb', '#cfd3d6'], bank: ['#e6ecf2', '#8e9aa6'], books: ['#e9d9bd', '#6e5238'], jeweller: ['#e8e0d2', '#6a5e52'], lease: ['#dcdad2', '#bdb9ae'],
    }[kind];
    const gr = g.createLinearGradient(0, top, 0, bot);
    gr.addColorStop(0, IN[0]); gr.addColorStop(0.6, IN[1]); gr.addColorStop(1, '#4a4540');
    g.fillStyle = gr; g.fillRect(x0 + 6, top, gw, bot - top);
    // ceiling: downlights (warm in cafes / bars)
    g.fillStyle = kind === 'bar' || kind === 'jeweller' ? 'rgba(255,200,120,0.95)' : 'rgba(255,250,235,0.9)';
    for (let k = 0; k < 7; k++) g.fillRect(x0 + 18 + k * 33, top + 7, 12, 3);
    const lx = x0 + 10, rx = x0 + BW - 10;
    switch (kind) {
      case 'fashion': {
        shelves(lx + 4, rx - 4, top + 18, 1, GARMENT);                       // folded stacks on the back wall
        for (const [a, b] of [[lx + 8, lx + 110], [lx + 128, rx - 8]]) {     // two clothing rails of hanging garments
          const ry = top + rr(52, 62);
          g.fillStyle = '#9ea3a8'; g.fillRect(a, ry, b - a, 3);
          for (let x = a + 2; x < b - 6; x += rr(5, 8)) { g.fillStyle = pk(GARMENT); g.fillRect(x, ry + 3, rr(5, 8), rr(34, 58)); }
        }
        for (let k = 0; k < 2; k++) {                                        // slender mannequins in the window
          const mx = x0 + (k ? rr(170, 220) : rr(40, 90)), col = pk(GARMENT);
          g.fillStyle = '#e6e1d8'; g.beginPath(); g.arc(mx, floor - 118, 6, 0, 7); g.fill();
          g.fillStyle = col; g.beginPath(); g.moveTo(mx - 9, floor - 110); g.lineTo(mx + 9, floor - 110); g.lineTo(mx + 13, floor - 52); g.lineTo(mx - 13, floor - 52); g.fill();
          g.fillStyle = pk(['#1c1c1c', '#2d4a6e', '#c9b79c', '#e8e2d6']); g.fillRect(mx - 8, floor - 52, 6, 46); g.fillRect(mx + 2, floor - 52, 6, 46);
          g.fillStyle = '#6b6f73'; g.fillRect(mx - 1, floor - 6, 2, 6);
        }
        break;
      }
      case 'shoes':
        for (let r = 0; r < 5; r++) {                                        // wall of shoe shelves
          const y = top + 20 + r * 24; g.fillStyle = '#e2ded6'; g.fillRect(lx + 4, y + 14, rx - lx - 8, 2);
          for (let x = lx + 8; x < rx - 14; x += rr(14, 20)) { g.fillStyle = pk(['#1c1c1c', '#f2f0ea', '#b24a3a', '#2d4a6e', '#8a6a4a', '#d8c27a']); g.beginPath(); g.moveTo(x, y + 14); g.lineTo(x + 11, y + 14); g.lineTo(x + 11, y + 8); g.lineTo(x + 4, y + 6); g.lineTo(x, y + 9); g.fill(); }
        }
        g.fillStyle = '#d8d2c6'; g.fillRect(lx + 50, floor - 22, 140, 22);            // low display plinth
        break;
      case 'convenience': case 'pharmacy':
        shelves(lx + 2, rx - 2, top + 28, 5, ['#d23c2f', '#2f6fb3', '#f0c419', '#3aa655', '#ffffff', '#e67e22', '#8e44ad', '#16a085']);
        if (kind === 'pharmacy') {                                           // green cross decal
          g.fillStyle = '#1f9d55'; const cx = x0 + 200, cy = top + 40; g.fillRect(cx - 5, cy - 15, 10, 30); g.fillRect(cx - 15, cy - 5, 30, 10);
        }
        break;
      case 'phone': {
        for (let k = 0; k < 3; k++) {                                        // big backlit posters
          const px = lx + 10 + k * 78, gp = g.createLinearGradient(px, 0, px + 60, 0);
          const hue = rr(0, 360); gp.addColorStop(0, `hsl(${hue},55%,45%)`); gp.addColorStop(1, `hsl(${(hue + 50) % 360},65%,62%)`);
          g.fillStyle = gp; g.fillRect(px, top + 22, 60, 70);
        }
        g.fillStyle = '#c9a77c'; for (const k of [0, 1]) g.fillRect(lx + 20 + k * 120, floor - 30, 90, 8);   // light timber tables
        g.fillStyle = '#1c1c1c'; for (let k = 0; k < 8; k++) g.fillRect(lx + 26 + (k % 4) * 20 + (k >> 2) * 120, floor - 33, 8, 3);
        person(x0 + rr(70, 190), floor, 0.95);
        break;
      }
      case 'bank':
        g.fillStyle = '#1d4f9c'; g.fillRect(lx + 60, top + 26, 110, 26);   // logo panel
        g.fillStyle = '#f5f5f5'; g.fillRect(lx + 72, top + 36, 86, 6);
        g.fillStyle = '#9aa4ae'; g.fillRect(lx + 20, floor - 44, 200, 44);  // service counter
        g.fillStyle = '#c7ced4'; g.fillRect(lx + 20, floor - 48, 200, 5);
        person(x0 + rr(60, 110), floor, 1); person(x0 + rr(150, 210), floor, 0.95);
        break;
      case 'books':
        for (let r = 0; r < 5; r++) {
          const y = top + 18 + r * 26; g.fillStyle = '#5a3f2a'; g.fillRect(lx + 2, y + 20, rx - lx - 4, 4);
          for (let x = lx + 4; x < rx - 6; x += rr(3, 6)) { g.fillStyle = pk(['#7a2e3b', '#2d4a6e', '#d8c27a', '#3d5a3a', '#e8e2d6', '#b24a3a', '#1c1c1c', '#8aa3b8']); g.fillRect(x, y + rr(2, 6), rr(2, 5), 18); }
        }
        g.fillStyle = '#6e5238'; g.fillRect(lx + 60, floor - 26, 120, 26);
        break;
      case 'jeweller':
        for (let k = 0; k < 3; k++) {                                        // glowing display cases
          const px = lx + 12 + k * 78; g.fillStyle = '#fff6e0'; g.fillRect(px, floor - 64, 60, 26);
          g.fillStyle = '#d4a93a'; for (let d = 0; d < 6; d++) g.fillRect(px + 6 + d * 9, floor - 54, 4, 4);
          g.fillStyle = '#2a2622'; g.fillRect(px, floor - 38, 60, 38);
        }
        break;
      case 'bar':
        g.fillStyle = 'rgba(255,190,110,0.9)';                                // backlit bottle shelves
        for (let r = 0; r < 3; r++) g.fillRect(lx + 20, top + 30 + r * 22, 200, 2);
        for (let r = 0; r < 3; r++) for (let x = lx + 22; x < lx + 216; x += rr(5, 8)) { g.fillStyle = pk(['#8a5a2a', '#3a6a3a', '#c9a25a', '#e8d8b0', '#6a2a2a']); g.fillRect(x, top + 16 + r * 22, 3, 14); }
        g.fillStyle = '#2a1a12'; g.fillRect(lx + 10, floor - 44, 220, 44);
        g.fillStyle = '#6b4a2b'; g.fillRect(lx + 10, floor - 48, 220, 5);
        for (let k = 0; k < 3; k++) person(x0 + 50 + k * 70 + rr(-10, 10), floor, 0.9);
        break;
      case 'lease': {                                                        // papered glass, a small agent's board
        g.fillStyle = 'rgba(236,230,214,0.92)'; g.fillRect(x0 + 10, top + 16, gw - 8, bot - top - 26);
        g.fillStyle = '#1d3f6e'; g.fillRect(x0 + 84, top + 40, 88, 50);
        g.fillStyle = '#fff'; g.font = 'bold 15px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('FOR LEASE', x0 + 128, top + 56); g.font = '10px Arial'; g.fillText('07 3000 0000', x0 + 128, top + 76);
        break;
      }
      default: {                                                             // cafe / food / sushi: counter, menu boards, customers
        g.fillStyle = kind === 'sushi' ? '#c9362b' : 'rgba(40,30,22,0.85)';
        for (let k = 0; k < 4; k++) g.fillRect(lx + 20 + k * 55, top + 24, 36, 36);   // menu boards / lightbox
        if (kind !== 'cafe') { for (let k = 0; k < 8; k++) { g.fillStyle = pk(['#e0a060', '#f2d08a', '#c8583a', '#7aa04a', '#f5f0e0']); g.fillRect(lx + 24 + (k % 4) * 55 + (k >> 2) * 14, top + 30, 12, 10); } }
        else { g.fillStyle = '#f7e9c8'; for (let k = 0; k < 4; k++) for (let l = 0; l < 4; l++) g.fillRect(lx + 24 + k * 55, top + 30 + l * 7, 26 - l * 3, 2); }
        g.fillStyle = '#3b2a1e'; g.fillRect(lx + 12, floor - 58, 216, 8);            // counter
        g.fillStyle = kind === 'sushi' ? '#d9c7a8' : '#5b3f2a'; g.fillRect(lx + 12, floor - 50, 216, 50);
        g.fillStyle = '#b8bcc0'; g.fillRect(lx + 30, floor - 72, 26, 14);             // espresso machine / register
        for (let k = 0; k < 2 + Math.floor(R() * 2); k++) person(x0 + 40 + k * 65 + rr(-8, 8), floor + 2, rr(0.9, 1.05));
        // pendant lights
        g.strokeStyle = 'rgba(40,40,40,0.8)'; g.lineWidth = 1;
        for (let k = 0; k < 3; k++) { const px = x0 + 60 + k * 70; g.beginPath(); g.moveTo(px, top); g.lineTo(px, top + 20); g.stroke(); g.fillStyle = '#ffe2a8'; g.beginPath(); g.arc(px, top + 24, 5, 0, 7); g.fill(); }
      }
    }
    // glass door: slightly darker, handle bar
    const dx = x0 + (R() < 0.5 ? 24 : 168), dw = 64;
    g.fillStyle = 'rgba(30,34,38,0.35)'; g.fillRect(dx, Y(2.4), dw, bot - Y(2.4));
    g.fillStyle = '#b8bcc0'; g.fillRect(dx + dw - 12, Y(1.4), 3, 46);
    // aluminium (or black) frame: jambs, transom, mullions
    g.fillStyle = R() < 0.35 ? '#2a2c2f' : '#8f9499';
    g.fillRect(x0, top - 6, BW, 7); g.fillRect(x0, Y(2.4) - 3, BW, 5);
    g.fillRect(x0, top, 6, bot - top); g.fillRect(x0 + BW - 6, top, 6, bot - top);
    g.fillRect(dx - 4, Y(2.4), 5, bot - Y(2.4)); g.fillRect(dx + dw, Y(2.4), 5, bot - Y(2.4));
    g.fillRect(x0 + 126, top, 4, Y(2.4) - top);
    // glass reflections (sky + street), strongest high up, plus one soft diagonal sheen
    const rf = g.createLinearGradient(x0, top, x0 + BW, bot);
    rf.addColorStop(0, 'rgba(200,220,235,0.26)'); rf.addColorStop(0.45, 'rgba(200,220,235,0.05)'); rf.addColorStop(0.6, 'rgba(255,255,255,0.12)'); rf.addColorStop(1, 'rgba(120,130,140,0.05)');
    g.fillStyle = rf; g.fillRect(x0 + 6, top, gw, bot - top);
    g.fillStyle = 'rgba(255,255,255,0.07)'; g.beginPath(); const sx = x0 + rr(30, 180);
    g.moveTo(sx, top); g.lineTo(sx + 40, top); g.lineTo(sx - 20, bot); g.lineTo(sx - 60, bot); g.fill();
    // stall riser: dark granite / tiles
    g.fillStyle = pk(['#26282a', '#3a3632', '#2f3336', '#4a4744']); g.fillRect(x0, bot, BW, y0 + RH - bot);
    g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x0, bot, BW, 2);
    // opening-hours / brand decal on the door glass
    if (kind !== 'lease') { g.fillStyle = 'rgba(255,255,255,0.7)'; g.fillRect(dx + 14, Y(1.75), 36, 3); g.fillRect(dx + 20, Y(1.62), 24, 2); }
    // row seam: a dark line keeps mip levels from bleeding one row into the next
    g.fillStyle = '#26282a'; g.fillRect(x0, y0, BW, 2); g.fillRect(x0, y0 + RH - 2, BW, 2);
  }
  for (let row = 0; row < SHOP_ROWS; row++) for (let i = 0; i < 4; i++) bay(i * BW, row * RH, kinds[(row * 4 + i) % kinds.length]);
  grain(g, W, RH * SHOP_ROWS, 6);
  return tex(c);
}

// Ground-floor shopfronts, v2 (city pass). In daylight real CBD shopfronts read as DARK glass: the lit interior is a dim
// picture behind reflections (data/reference 04_adelaide_kgs_120_awning, 06_edward_st_227, 17_george_st_south_048,
// 05_albert_mall_047). So the channels are split:
//   map           dark tinted glass, black / aluminium / bronze frames, charcoal stall risers, cladding, roller shutters
//   userData.emi  the lit interior only (main.js drives M.shop.emissiveIntensity: 0.2 by day, 0.6 at night), so it shows
//                 at its own brightness whatever the sun does, like a real interior seen through glass
//   userData.rm   G = roughness, B = metalness (linear): smooth semi-metallic glass reflects the sky at grazing angles
// buildings.js swaps kit.js's Lambert M.shop for a MeshStandardMaterial using these maps. Same atlas layout as v1:
// SHOP_ROWS rows of 256 px (4.5 m, 56.9 px/m) x 4 bays of 256 px (4 m), header band above the awning line (3.9 m).
// the atlas layout once shopfrontTex has run: kinds[canvasRow * 4 + bay], light[kind] = [back wall, floor] or none
let SHOP_LAYOUT = null;
/** the shop in atlas bay `bay` (0-3) of the wall row `row` (buildings.js st.shopRow; the canvas is flipped, so the wall's
 *  row k is canvas row SHOP_ROWS - 1 - k) -> { kind, light: '#rrggbb' of its lit back wall, or null (shutter, vacant) } */
export function shopBay(row, bay) {
  if (!SHOP_LAYOUT) {                    // (no canvas - Node tests and tools: the same layout, a placeholder light)
    if (!PHASE6A) return null;
    const kind = SHOP_KINDS_ORDER[(SHOP_ROWS - 1 - row) * 4 + bay];
    return kind ? { kind, light: kind === 'shutter' || kind === 'lease' ? null : '#ffffff' } : null;
  }
  const kind = SHOP_LAYOUT.kinds[(SHOP_ROWS - 1 - row) * 4 + bay];
  const IN = SHOP_LAYOUT.light[kind];
  return { kind, light: IN ? IN[0] : null };
}
/** every atlas bay showing `kind` as [wall row, bay] (Phase 6A: a real shop's window shows its own kind of shop) */
export function baysOf(kind) {
  const out = [];
  const kinds = SHOP_LAYOUT ? SHOP_LAYOUT.kinds : SHOP_KINDS_ORDER;
  for (let i = 0; i < kinds.length && i < SHOP_ROWS * 4; i++) if (kinds[i] === kind) out.push([SHOP_ROWS - 1 - Math.floor(i / 4), i % 4]);
  return out;
}
// The atlas order without a canvas (Node tests): the same seeded shuffle shopfrontTex makes.
const SHOP_KINDS_BASE = ['cafe', 'fashion', 'convenience', 'pharmacy', 'food', 'bar', 'phone', 'shutter', 'books', 'shoes', 'jeweller',
  'fashion', 'cafe', 'sushi', 'shutter', 'lease', 'food', 'cafe', 'bar', 'fashion', 'convenience', 'sushi', 'pharmacy', 'phone',
  'jeweller', 'shoes', 'food', 'cafe', 'bar', 'convenience', 'shutter', 'lease'];
// Phase 6A's 16 extra bays (canvas rows 8-11 = wall rows 3-0), not shuffled into the original 32
const SHOP_KINDS_EXTRA = ['bank', 'bakery', 'newsagent', 'bottleo', 'grocer', 'souvenir', 'gelato', 'barber',
  'juice', 'kebab', 'pub', 'florist', 'bakery', 'bank', 'grocer', 'pub'];
function shopKindsOrder(R) {
  const kinds = SHOP_KINDS_BASE.slice();
  for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
  return SHOP_ROWS > 8 ? kinds.concat(SHOP_KINDS_EXTRA) : kinds;
}
const SHOP_KINDS_ORDER = shopKindsOrder(prng(0x5b1f));
export function shopfrontTex() {
  if (typeof location !== 'undefined' && /[?&]city=0(&|$)/.test(location.search || '')) return shopfrontTexV1();   // A/B: see osm/data.js CITY_PASS
  const W = 1024, RH = 256, BW = 256, PX = RH / 4.5, H = RH * SHOP_ROWS;
  const [c, g] = mk(W, H), [ec, e] = mk(W, H), [rc, r] = mk(W, H);
  e.fillStyle = '#000'; e.fillRect(0, 0, W, H);
  const R = prng(0x5b1f);
  const rr = (a, b) => a + R() * (b - a), pk = a => a[Math.floor(R() * a.length)];
  const RM = (x, y, w, h, rough, metal) => { r.fillStyle = `rgb(0,${Math.round(rough * 255)},${Math.round(metal * 255)})`; r.fillRect(x, y, w, h); };
  // 32 bays (SHOP_ROWS x 4): three shut behind roller shutters (Adelaide St), two papered-up vacancies, the rest trading;
  // repeated kinds still differ (their colours, stock and layout come from the seeded random stream)
  // (the same seeded shuffle as before; Phase 6A's extra rows are appended after it: see SHOP_KINDS_EXTRA)
  const kinds = shopKindsOrder(R);
  const STOCK = ['#8a3a3a', '#34506e', '#c2ad7c', '#4a6246', '#d9d1c1', '#7d6b58', '#4d4f58', '#b86e45', '#e4dfd4', '#2c2c30'];
  // interior light per kind: [back wall, floor] (emissive colours, x0.2 by day)
  const IN = {
    cafe: ['#d9ab72', '#5a3e28'], food: ['#e2b67c', '#5e4630'], sushi: ['#efe2c8', '#6a5440'], bar: ['#9a5a2c', '#20130b'],
    fashion: ['#efe9df', '#7a746a'], shoes: ['#f2ece2', '#8a8276'], convenience: ['#eef4f2', '#8e9896'], pharmacy: ['#f6fafa', '#9aa4a4'],
    phone: ['#f4f4f4', '#8a8a8a'], books: ['#dcc096', '#5e4630'], jeweller: ['#c9a878', '#2e241a'],
    // Phase 6A
    bank: ['#e8ecf0', '#6e767e'], bakery: ['#f0c98a', '#6a4a2c'], newsagent: ['#f2efe6', '#7e786c'], bottleo: ['#e6eef2', '#5a6066'],
    grocer: ['#eef0e0', '#6a6650'], souvenir: ['#f2e6cc', '#7a6a50'], gelato: ['#f6eef2', '#8a7e86'], barber: ['#ece6dc', '#3a3632'],
    juice: ['#f4f0d0', '#7a7650'], kebab: ['#f0d29a', '#5e4630'], pub: ['#b06a30', '#2a180c'], florist: ['#eef2e6', '#5e6650'],
  };
  function bay(x0, y0, kind) {
    const Y = m => y0 + Math.round(RH - m * PX);
    const top = Y(3.55), bot = Y(0.42), trans = Y(2.4), gx = x0 + 6, gw = BW - 12, gh = bot - top;
    // cladding / fascia band above the awning line, and a dark bulkhead down to the head of the glazing
    g.fillStyle = pk(['#3a3d40', '#4a4540', '#2b2e33', '#56514a', '#3d4248', '#5b5f63', '#6a655c']); g.fillRect(x0, y0, BW, Y(3.9) - y0); RM(x0, y0, BW, Y(3.9) - y0, 0.85, 0);
    g.fillStyle = '#242628'; g.fillRect(x0, Y(3.9), BW, top - Y(3.9)); RM(x0, Y(3.9), BW, top - Y(3.9), 0.8, 0);
    // ---------------- lit interior (emissive map only)
    if (IN[kind]) {
      const [wallC, floorC] = IN[kind];
      const gr = e.createLinearGradient(0, top, 0, bot);
      gr.addColorStop(0, '#2a2622'); gr.addColorStop(0.08, wallC); gr.addColorStop(0.62, wallC); gr.addColorStop(0.7, floorC); gr.addColorStop(1, floorC);
      e.fillStyle = gr; e.fillRect(gx, top, gw, gh);
      e.fillStyle = kind === 'bar' || kind === 'pub' || kind === 'jeweller' || kind === 'cafe' || kind === 'bakery' ? '#ffd9a0' : '#fffaf0';          // downlights
      for (let k = 0; k < 6; k++) e.fillRect(gx + 14 + k * 40, top + 5, 12, 3);
      for (let k = 0; k < 6; k++) {                                                                          // their pools on the back wall
        const px = gx + 20 + k * 40, rg = e.createRadialGradient(px, top + 14, 2, px, top + 30, 34);
        rg.addColorStop(0, 'rgba(255,245,225,0.35)'); rg.addColorStop(1, 'rgba(255,245,225,0)'); e.fillStyle = rg; e.fillRect(px - 36, top + 6, 72, 64);
      }
      const lx = gx + 4, rx = gx + gw - 4, fl = Y(0.55);
      switch (kind) {
        case 'fashion': case 'shoes':                   // clothing rails (or shoe walls) in muted colours, a low display table
          for (const [a, b, ry] of [[lx + 6, lx + 100, top + rr(40, 52)], [lx + 120, rx - 6, top + rr(44, 56)]]) {
            e.fillStyle = '#6b6f73'; e.fillRect(a, ry, b - a, 2);
            e.globalAlpha = 0.85;
            for (let x = a + 2; x < b - 5; x += rr(4, 7)) { e.fillStyle = pk(STOCK); e.fillRect(x, ry + 2, rr(4, 6), kind === 'shoes' ? rr(6, 9) : rr(26, 46)); }
            e.globalAlpha = 1;
          }
          e.fillStyle = '#4a4540'; e.fillRect(lx + 60, fl - 20, 120, 20);
          break;
        case 'convenience': case 'pharmacy':            // shelving with muted stock
          for (let rw = 0; rw < 5; rw++) {
            const y = top + 22 + rw * 22; e.fillStyle = '#b8c0c0'; e.fillRect(lx, y + 16, rx - lx, 2);
            e.globalAlpha = 0.75;
            for (let x = lx + 2; x < rx - 6; x += rr(5, 9)) { e.fillStyle = pk(['#b8483e', '#3f6f9e', '#d6b848', '#4f8a5a', '#e8e8e8', '#c98040']); e.fillRect(x, y + rr(3, 6), rr(3, 6), 13 - rr(0, 4)); }
            e.globalAlpha = 1;
          }
          if (kind === 'pharmacy') { e.fillStyle = '#35b86a'; const cx = gx + gw - 40, cy = top + 30; e.fillRect(cx - 4, cy - 12, 8, 24); e.fillRect(cx - 12, cy - 4, 24, 8); }
          break;
        case 'phone':                                   // backlit posters, display tables
          for (let k = 0; k < 3; k++) {
            const px = lx + 12 + k * 78, hue = rr(0, 360), gp = e.createLinearGradient(px, 0, px + 56, 0);
            gp.addColorStop(0, `hsl(${hue},45%,45%)`); gp.addColorStop(1, `hsl(${(hue + 50) % 360},55%,62%)`); e.fillStyle = gp; e.fillRect(px, top + 24, 56, 64);
          }
          e.fillStyle = '#8a7258'; e.fillRect(lx + 20, fl - 26, 90, 6); e.fillRect(lx + 130, fl - 26, 90, 6);
          break;
        case 'books':
          for (let rw = 0; rw < 5; rw++) {
            const y = top + 18 + rw * 24; e.fillStyle = '#4a3422'; e.fillRect(lx, y + 18, rx - lx, 3);
            e.globalAlpha = 0.8;
            for (let x = lx + 2; x < rx - 5; x += rr(2.5, 5)) { e.fillStyle = pk(STOCK); e.fillRect(x, y + rr(2, 5), rr(2, 4), 16); }
            e.globalAlpha = 1;
          }
          break;
        case 'jeweller':                                // glowing display cases
          for (let k = 0; k < 3; k++) { const px = lx + 14 + k * 78; e.fillStyle = '#fff2d8'; e.fillRect(px, fl - 62, 58, 24); e.fillStyle = '#2a2018'; e.fillRect(px, fl - 38, 58, 38); }
          break;
        // ---- Phase 6A kinds
        case 'bank':                                    // pale panelled wall, teller screens, a blue-grey counter, ATM lobby
          e.fillStyle = '#c9d2da'; for (let k = 0; k < 5; k++) e.fillRect(lx + 6 + k * 46, top + 18, 40, 64);
          e.fillStyle = '#3c5878'; e.fillRect(lx + 8, top + 30, rx - lx - 16, 10);
          for (let k = 0; k < 3; k++) { e.fillStyle = '#9fb8d0'; e.fillRect(lx + 30 + k * 70, fl - 74, 30, 20); }
          e.fillStyle = '#56606a'; e.fillRect(lx + 8, fl - 52, rx - lx - 16, 52);
          e.fillStyle = '#e0e6ec'; e.fillRect(lx + 8, fl - 56, rx - lx - 16, 4);
          break;
        case 'bakery': case 'gelato': {                // a long glass display case of stock, menu boards above
          const pal = kind === 'bakery' ? ['#c98a40', '#e0b070', '#a86a30', '#f0d098', '#8a5a2a'] : ['#f2a8c0', '#f6e6a0', '#a8d8a0', '#c0a0e0', '#f6f0e8', '#7a4a2a'];
          for (let k = 0; k < 3; k++) { e.fillStyle = kind === 'bakery' ? '#3a2a1c' : '#f4f0ec'; e.fillRect(lx + 14 + k * 74, top + 18, 62, 30);
            e.fillStyle = kind === 'bakery' ? 'rgba(240,220,180,0.7)' : 'rgba(80,60,70,0.55)'; for (let l = 0; l < 4; l++) e.fillRect(lx + 20 + k * 74, top + 24 + l * 6, 46 - l * 6, 2); }
          if (kind === 'bakery') for (let rw = 0; rw < 3; rw++) { e.fillStyle = '#6a4a2c'; e.fillRect(lx, top + 60 + rw * 18, rx - lx, 2);
            for (let x = lx + 4; x < rx - 8; x += rr(10, 16)) { e.fillStyle = pk(pal); e.beginPath(); e.ellipse(x + 5, top + 55 + rw * 18, rr(4, 7), 4, 0, 0, 7); e.fill(); } }
          e.fillStyle = '#fff6e8'; e.fillRect(lx + 10, fl - 58, rx - lx - 20, 28);                      // the lit case
          for (let x = lx + 14; x < rx - 14; x += 14) { e.fillStyle = pk(pal); e.fillRect(x, fl - 52, 11, 12); }
          e.fillStyle = '#4a3a2e'; e.fillRect(lx + 10, fl - 30, rx - lx - 20, 30);
          break;
        }
        case 'newsagent':                               // magazine walls in bright covers, a lotto counter
          for (let rw = 0; rw < 4; rw++) {
            const y = top + 16 + rw * 26; e.fillStyle = '#8a8a86'; e.fillRect(lx, y + 22, rx - lx, 2);
            for (let x = lx + 2; x < rx - 12; x += 13) { e.fillStyle = pk(['#e04a3a', '#3a7ad0', '#f2c230', '#f0f0f0', '#2aa060', '#e070a0', '#202020']); e.fillRect(x, y + 4, 11, 18); }
          }
          e.fillStyle = '#c8402e'; e.fillRect(rx - 76, fl - 46, 66, 46); e.fillStyle = '#f2d24a'; e.fillRect(rx - 76, fl - 50, 66, 4);
          break;
        case 'bottleo':                                 // a wall of glowing fridge doors, bottles in rows, stacked cartons
          for (let k = 0; k < 4; k++) {
            const px = lx + 6 + k * 56; e.fillStyle = '#dceef6'; e.fillRect(px, top + 14, 50, fl - top - 30);
            for (let rw = 0; rw < 5; rw++) for (let x = px + 3; x < px + 46; x += 6) { e.fillStyle = pk(['#5a3a1a', '#2a6a3a', '#c0a050', '#a03a2a', '#e8e0c0', '#304a80']); e.fillRect(x, top + 22 + rw * 22, 4, 14); }
            e.fillStyle = '#7a8288'; e.fillRect(px + 48, top + 14, 2, fl - top - 30);
          }
          e.fillStyle = '#a07a4a'; e.fillRect(lx + 20, fl - 22, 60, 22); e.fillStyle = '#c09a5a'; e.fillRect(lx + 26, fl - 40, 48, 18);
          break;
        case 'grocer':                                  // tiered produce bins in greens, reds and oranges, a price strip
          for (let rw = 0; rw < 3; rw++) {
            const y = fl - 30 - rw * 26; e.fillStyle = '#6a5038'; e.fillRect(lx, y + 14, rx - lx, 6);
            for (let x = lx + 2; x < rx - 18; x += 20) { e.fillStyle = pk(['#4a9a3a', '#c8302a', '#f08a20', '#e8d040', '#6ab040', '#8a3060', '#f0e0b0']);
              for (let b = 0; b < 6; b++) { e.beginPath(); e.arc(x + 3 + (b % 3) * 6, y + 6 + Math.floor(b / 3) * 5, 3.2, 0, 7); e.fill(); } }
          }
          e.fillStyle = '#2e6a3a'; e.fillRect(lx + 6, top + 20, rx - lx - 12, 14);
          break;
        case 'souvenir':                                // postcard spinners, hats, plush toys, tea towels
          for (let k = 0; k < 6; k++) { e.fillStyle = pk(['#c8a060', '#e8d8b0', '#8a6a40', '#d06030', '#3a7ab0', '#f0f0e8']); e.fillRect(lx + 8 + k * 38, top + 18, 30, 40); }
          for (let k = 0; k < 4; k++) { e.fillStyle = '#9a8a74'; e.beginPath(); e.ellipse(lx + 30 + k * 56, fl - 42, 14, 18, 0, 0, 7); e.fill();
            e.fillStyle = '#6a5a4a'; e.beginPath(); e.arc(lx + 22 + k * 56, fl - 60, 5, 0, 7); e.arc(lx + 38 + k * 56, fl - 60, 5, 0, 7); e.fill(); }
          e.fillStyle = '#5e4630'; e.fillRect(lx + 6, fl - 22, rx - lx - 12, 22);
          break;
        case 'barber':                                  // mirrors over a bench, barber chairs, the pole by the door
          for (let k = 0; k < 3; k++) { e.fillStyle = '#c8d0d4'; e.fillRect(lx + 16 + k * 74, top + 26, 52, 52); e.fillStyle = '#26221e'; e.fillRect(lx + 26 + k * 74, fl - 50, 32, 50); }
          e.fillStyle = '#e8e2d8'; e.fillRect(lx + 6, top + 80, rx - lx - 12, 6);
          for (let y = top + 10; y < fl - 10; y += 12) { e.fillStyle = '#c8302a'; e.fillRect(rx - 14, y, 8, 5); e.fillStyle = '#2a4aa0'; e.fillRect(rx - 14, y + 6, 8, 5); }
          break;
        case 'juice':                                   // bright menu boards, fruit in the window, a white counter
          for (let k = 0; k < 4; k++) { e.fillStyle = pk(['#f2b030', '#e05050', '#7ac040', '#f07aa0']); e.fillRect(lx + 14 + k * 54, top + 18, 44, 30); }
          for (let x = lx + 10; x < rx - 10; x += 9) { e.fillStyle = pk(['#f08a20', '#e8d040', '#5aa040', '#c8302a']); e.beginPath(); e.arc(x, fl - 58, 4, 0, 7); e.fill(); }
          e.fillStyle = '#f4f2ec'; e.fillRect(lx + 10, fl - 50, rx - lx - 20, 50);
          break;
        case 'kebab':                                   // red and yellow lightbox menus, the spit, a steel counter
          for (let k = 0; k < 4; k++) { e.fillStyle = k % 2 ? '#d83a2a' : '#f2c230'; e.fillRect(lx + 14 + k * 54, top + 18, 46, 30);
            e.fillStyle = 'rgba(40,20,10,0.5)'; for (let l = 0; l < 3; l++) e.fillRect(lx + 18 + k * 54, top + 24 + l * 7, 36 - l * 6, 2); }
          e.fillStyle = '#8a4a20'; e.fillRect(lx + 40, fl - 96, 22, 46); e.fillStyle = '#c8ccd0'; e.fillRect(lx + 10, fl - 50, rx - lx - 20, 50);
          break;
        case 'pub':                                     // a long timber bar, beer taps, a TV, warm pendants
          e.fillStyle = '#20262c'; e.fillRect(rx - 92, top + 18, 72, 42); e.fillStyle = '#3a8a4a'; e.fillRect(rx - 88, top + 22, 64, 34);
          for (let rw = 0; rw < 2; rw++) { e.fillStyle = '#ffb060'; e.fillRect(lx + 12, top + 34 + rw * 20, 120, 2);
            for (let x = lx + 14; x < lx + 128; x += 6) { e.fillStyle = pk(['#c07a3a', '#6aa06a', '#e0c070', '#f0e0c0']); e.fillRect(x, top + 22 + rw * 20, 3, 11); } }
          e.fillStyle = '#c8ccd0'; for (let k = 0; k < 5; k++) e.fillRect(lx + 40 + k * 14, fl - 70, 3, 16);
          e.fillStyle = '#3a2412'; e.fillRect(lx + 8, fl - 54, rx - lx - 16, 54); e.fillStyle = '#7a4a26'; e.fillRect(lx + 8, fl - 58, rx - lx - 16, 5);
          break;
        case 'florist':                                 // buckets of flowers on tiers, greenery hanging
          for (let rw = 0; rw < 3; rw++) for (let x = lx + 6; x < rx - 14; x += 18) {
            const y = fl - 20 - rw * 30; e.fillStyle = '#5a6a5a'; e.fillRect(x, y, 14, 16);
            for (let f = 0; f < 5; f++) { e.fillStyle = pk(['#e04a6a', '#f2c230', '#f0f0f0', '#c060c0', '#f07a30', '#4a9a3a']); e.beginPath(); e.arc(x + 2 + f * 3, y - 4 - (f % 2) * 4, 3, 0, 7); e.fill(); }
          }
          e.fillStyle = '#3a6a30'; for (let x = lx; x < rx; x += 10) e.fillRect(x, top + 6, 6, rr(10, 30));
          break;
        case 'bar':                                     // backlit bottle shelves, a dark bar counter
          for (let rw = 0; rw < 3; rw++) {
            e.fillStyle = '#ffb060'; e.fillRect(lx + 16, top + 30 + rw * 22, 196, 2);
            for (let x = lx + 18; x < lx + 210; x += rr(5, 8)) { e.fillStyle = pk(['#c07a3a', '#6aa06a', '#e0c070', '#f0e0c0', '#a04040']); e.fillRect(x, top + 16 + rw * 22, 3, 13); }
          }
          e.fillStyle = '#1a100a'; e.fillRect(lx + 8, fl - 40, 222, 40);
          break;
        default:                                        // cafe / food / sushi: menu lightboxes, counter, pendants
          for (let k = 0; k < 4; k++) {
            e.fillStyle = kind === 'sushi' ? '#e05a48' : '#f4e2bc'; e.fillRect(lx + 18 + k * 54, top + 22, 34, 26);
            e.fillStyle = 'rgba(60,40,25,0.55)'; for (let l = 0; l < 3; l++) e.fillRect(lx + 22 + k * 54, top + 28 + l * 6, 24 - l * 4, 2);
          }
          e.fillStyle = '#3a2618'; e.fillRect(lx + 10, fl - 50, 220, 50);
          e.fillStyle = '#6b4a30'; e.fillRect(lx + 10, fl - 54, 220, 5);
          e.fillStyle = '#c8ccd0'; e.fillRect(lx + 28, fl - 66, 22, 12);
          e.fillStyle = '#ffd99a'; for (let k = 0; k < 3; k++) { e.beginPath(); e.arc(x0 + 60 + k * 70, top + 26, 5, 0, 7); e.fill(); }
      }
      // people inside: soft dark shapes against the lit back wall (no cut-out heads)
      if (kind !== 'jeweller' && R() < 0.7) for (let k = 0; k < 1 + Math.floor(R() * 2); k++) {
        const px = gx + rr(30, gw - 30), s = rr(0.9, 1.05);
        e.fillStyle = 'rgba(30,26,22,0.3)'; e.beginPath(); e.ellipse(px, fl - 44 * s, 9 * s, 44 * s, 0, 0, 7); e.fill();
        e.beginPath(); e.arc(px, fl - 94 * s, 7 * s, 0, 7); e.fill();
      }
    }
    // ---------------- glazing (albedo): dark tinted glass, a little lighter up high where it catches the soffit / sky
    const gl = g.createLinearGradient(0, top, 0, bot);
    gl.addColorStop(0, '#3a444b'); gl.addColorStop(0.3, '#232a2f'); gl.addColorStop(1, '#161a1d');
    g.fillStyle = gl; g.fillRect(gx, top, gw, gh); RM(gx, top, gw, gh, 0.1, 0.35);
    g.fillStyle = 'rgba(210,225,235,0.06)'; g.beginPath(); const sx = gx + rr(20, 170);
    g.moveTo(sx, top); g.lineTo(sx + 36, top); g.lineTo(sx - 24, bot); g.lineTo(sx - 60, bot); g.fill();
    if (kind === 'shutter') {                          // roller shutter, fully down
      g.fillStyle = '#8e9194'; g.fillRect(gx, top, gw, gh);
      for (let y = top; y < bot; y += 5) { g.fillStyle = 'rgba(40,44,48,0.45)'; g.fillRect(gx, y, gw, 1); g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(gx, y + 1, gw, 1); }
      g.fillStyle = '#5e6266'; g.fillRect(gx, top, gw, 8); g.fillRect(gx, bot - 4, gw, 4);
      RM(gx, top, gw, gh, 0.55, 0.6);
    } else if (kind === 'lease') {                     // papered-up vacancy with a leasing board
      g.fillStyle = '#d6d0c2'; g.fillRect(gx + 4, top + 10, gw - 8, gh - 16);
      g.fillStyle = 'rgba(120,110,95,0.25)'; for (let k = 1; k < 4; k++) g.fillRect(gx + 4 + k * (gw - 8) / 4, top + 10, 1, gh - 16);
      g.fillStyle = '#1d3f6e'; g.fillRect(x0 + 84, top + 40, 88, 50);
      g.fillStyle = '#fff'; g.font = 'bold 15px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('FOR LEASE', x0 + 128, top + 56); g.font = '10px Arial'; g.fillText('07 3000 0000', x0 + 128, top + 76);
      RM(gx + 4, top + 10, gw - 8, gh - 16, 0.9, 0);
    }
    // ---------------- recessed entry door (darker glass), frames, stall riser
    const dx = x0 + (R() < 0.5 ? 22 : 170), dw = 64;
    if (kind !== 'shutter') { g.fillStyle = 'rgba(8,10,12,0.45)'; g.fillRect(dx, trans, dw, bot - trans); e.fillStyle = 'rgba(0,0,0,0.35)'; e.fillRect(dx, trans, dw, bot - trans); }
    const fr = pk([['#1b1c1e', 0.5, 0.25], ['#1b1c1e', 0.5, 0.25], ['#8f959a', 0.4, 0.9], ['#4a3f33', 0.45, 0.7]]);   // black x2, aluminium, bronze
    const F = (x, y, w, h) => { g.fillStyle = fr[0]; g.fillRect(x, y, w, h); e.fillStyle = '#000'; e.fillRect(x, y, w, h); RM(x, y, w, h, fr[1], fr[2]); };
    F(x0, top - 5, BW, 6); F(x0, top, 6, gh); F(x0 + BW - 6, top, 6, gh);
    if (kind !== 'shutter') { F(x0, trans - 2, BW, 4); F(dx - 4, trans, 4, bot - trans); F(dx + dw, trans, 4, bot - trans); F(x0 + 126, top, 3, trans - top); F(dx + dw - 12, Y(1.4), 3, 40); }
    g.fillStyle = pk(['#26282a', '#35322e', '#2c3033', '#44413d']); g.fillRect(x0, bot, BW, y0 + RH - bot); RM(x0, bot, BW, y0 + RH - bot, 0.35, 0);
    g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x0, bot, BW, 2);
    if (kind !== 'lease' && kind !== 'shutter') { g.fillStyle = 'rgba(235,235,230,0.55)'; g.fillRect(dx + 14, Y(1.75), 34, 3); g.fillRect(dx + 20, Y(1.62), 22, 2); }
    // row seams: a dark line keeps mip levels from bleeding one row into the next
    g.fillStyle = '#26282a'; g.fillRect(x0, y0, BW, 2); g.fillRect(x0, y0 + RH - 2, BW, 2);
    e.fillStyle = '#000'; e.fillRect(x0, y0, BW, 2); e.fillRect(x0, y0 + RH - 2, BW, 2);
  }
  for (let row = 0; row < SHOP_ROWS; row++) for (let i = 0; i < 4; i++) bay(i * BW, row * RH, kinds[row * 4 + i]);
  SHOP_LAYOUT = { kinds: kinds.slice(), light: IN };
  grain(g, W, H, 5);
  const t = tex(c);
  t.userData.emi = tex(ec);
  t.userData.rm = linTex(rc);
  return t;
}

// Awning soffit (city pass): white / light-grey sheet panels with recessed downlights, one 2.4 m x 2.4 m repeat
// (05_albert_mall_047). userData.emi is the light the soffit gets (bounce off the sunlit footpath by day, the downlights
// at night) so it no longer renders as a dark band over every shopfront; buildings.js wires both into M.awning.
export function soffitTex() {
  const N = 256, px = N / 2.4;
  const [c, g] = mk(N, N), [ec, e] = mk(N, N);
  g.fillStyle = '#e9e7e1'; g.fillRect(0, 0, N, N);
  e.fillStyle = '#b8b5ae'; e.fillRect(0, 0, N, N);
  for (let k = 0; k < 4; k++) {                          // panel joints every 0.6 m
    const p = Math.round(k * 0.6 * px);
    g.fillStyle = '#c9c6bf'; g.fillRect(p, 0, 2, N); g.fillRect(0, p, N, 2);
    e.fillStyle = '#8e8b85'; e.fillRect(p, 0, 2, N); e.fillRect(0, p, N, 2);
  }
  for (const [a, b] of [[0.6, 0.6], [1.8, 0.6], [0.6, 1.8], [1.8, 1.8]]) {   // downlights at 1.2 m centres
    const x = a * px, y = b * px;
    g.fillStyle = '#8f8d88'; g.beginPath(); g.arc(x, y, 0.08 * px, 0, 7); g.fill();
    g.fillStyle = '#fffdf6'; g.beginPath(); g.arc(x, y, 0.055 * px, 0, 7); g.fill();
    const rg = e.createRadialGradient(x, y, 0, x, y, 0.3 * px);
    rg.addColorStop(0, '#ffffff'); rg.addColorStop(0.2, '#fff8ea'); rg.addColorStop(1, 'rgba(255,248,234,0)');
    e.fillStyle = rg; e.fillRect(x - 0.3 * px, y - 0.3 * px, 0.6 * px, 0.6 * px);
  }
  const t = tex(c);
  t.userData.emi = tex(ec);
  return t;
}

// Shop sign atlas (awning fascias). 8 x 8 signs of 256 x 64.
export const SHOP_NAMES = [
  'NEWSAGENT', 'PHARMACY', 'SUSHI', 'BUBBLE TEA', 'KEBABS', 'BAKERY', 'COFFEE', 'BOTTLE-O',
  'MONEY EXCHANGE', 'PHONE REPAIRS', 'DUMPLINGS', 'THAI', 'PHO', 'NOODLE BAR', 'GELATO', 'SURF SHOP',
  'OPALS', 'SOUVENIRS', 'CAFÉ', 'BARBER', 'NAILS', 'BOOKS', 'SHOES', 'JEWELLER',
  'HOTEL', 'CONVENIENCE', 'PIZZA', 'BURGERS', 'RAMEN', 'CHICKEN SHOP', 'FROZEN YOGHURT', 'OPTOMETRIST',
  'POST SHOP', 'DEPARTMENT STORE', 'KEY CUTTING', 'FISH & CHIPS', 'PIE SHOP', 'TOBACCONIST', 'DISCOUNT CHEMIST', 'KOREAN BBQ',
  'JUICE BAR', 'TATTOO', 'GYM', 'VAPE SHOP', 'BANK', 'CLOTHING', 'SPORTS', 'ELECTRONICS',
  'LAUNDROMAT', 'DENTIST', 'BAR', 'BREKKIE', 'DONUTS', 'TAPAS', 'LAKSA', 'SMOKO',
  'ESPRESSO', 'GYOZA', 'GAMES', 'MUSIC', 'TOYS', 'FLORIST', 'PAWN', '7 DAYS',
];
export function signAtlas() {
  const [c, g] = mk(2048, 512);
  // each generic word gets a sign designed for its kind of shop (src/osm/signart.js: chalkboards, neon, lightboxes ...)
  SHOP_NAMES.forEach((name, i) => {
    const x = (i % 8) * 256, y = Math.floor(i / 8) * 64;
    paintSignArt(g, null, x, y, 256, 64, designOf({ text: name, kind: kindOfWord(name), seed: 0x9e37 + i * 2654435761 }), name);
  });
  const t = tex(c, false);
  return t;
}
export function signUV(i) {
  i = ((i % 64) + 64) % 64;
  const u0 = (i % 8) / 8, v1 = 1 - Math.floor(i / 8) / 8;
  return [u0, v1 - 1 / 8, u0 + 1 / 8, v1];
}

// Street-name blades: white on BCC blue, 256 x 48 each, 16 rows.
export function streetSignAtlas(names) {
  const [c, g] = mk(256, 48 * 16);
  names.forEach((n, i) => {
    const y = i * 48;
    g.fillStyle = '#12398a'; g.fillRect(0, y, 256, 48);
    g.strokeStyle = '#fff'; g.lineWidth = 3; g.strokeRect(4, y + 4, 248, 40);
    g.fillStyle = '#fff'; g.font = 'bold 28px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(n.toUpperCase(), 128, y + 25);
  });
  return tex(c, false);
}

export function asphaltTex() {
  const [c, g] = mk(256, 256);
  g.fillStyle = '#44474b'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3000; i++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? '255,255,255' : '0,0,0'},${rnd(0.03, 0.1)})`; g.fillRect(rnd(0, 256), rnd(0, 256), 2, 2); }
  for (let i = 0; i < 6; i++) { g.fillStyle = 'rgba(20,20,20,0.12)'; g.beginPath(); g.ellipse(rnd(0, 256), rnd(0, 256), rnd(10, 40), rnd(5, 20), rnd(0, 3), 0, 7); g.fill(); }
  grain(g, 256, 256, 14);
  return tex(c);
}
export function paverTex() { // CBD footpath: charcoal & grey granite pavers
  const [c, g] = mk(256, 256);
  for (let y = 0; y < 256; y += 32) for (let x = 0; x < 256; x += 64) {
    const off = (y / 32) % 2 ? 32 : 0;
    const v = rnd(118, 150);
    g.fillStyle = `rgb(${v},${v},${v + 4})`; g.fillRect((x + off) % 256, y, 63, 31);
    if (x + off + 64 > 256) g.fillRect(0, y, (x + off + 63) % 256, 31);
  }
  g.fillStyle = 'rgba(40,40,40,0.5)';
  for (let y = 0; y < 256; y += 32) g.fillRect(0, y + 31, 256, 1);
  grain(g, 256, 256, 18);
  return tex(c);
}
export function mallTex() { // Queen St Mall granite pattern
  const [c, g] = mk(256, 256);
  g.fillStyle = '#a7a39b'; g.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 32) for (let x = 0; x < 256; x += 32) {
    const band = (Math.floor(x / 32) % 4 === 0);
    const v = band ? rnd(80, 95) : rnd(165, 190);
    g.fillStyle = band ? `rgb(${v},${v - 4},${v - 8})` : `rgb(${v},${v - 3},${v - 10})`;
    g.fillRect(x + 1, y + 1, 30, 30);
  }
  grain(g, 256, 256, 16);
  return tex(c);
}
export function grassTex() {
  const [c, g] = mk(256, 256);
  g.fillStyle = '#5f8c3a'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6000; i++) { g.fillStyle = `hsl(${rnd(75, 105)},${rnd(35, 55)}%,${rnd(25, 45)}%)`; g.fillRect(rnd(0, 256), rnd(0, 256), 1.5, rnd(2, 5)); }
  return tex(c);
}
export function sandTex() {
  const [c, g] = mk(128, 128);
  g.fillStyle = '#e7d3a2'; g.fillRect(0, 0, 128, 128);
  grain(g, 128, 128, 30);
  return tex(c);
}
export function rockTex() { // Kangaroo Point cliffs: banded ochre rhyolite
  const [c, g] = mk(256, 256);
  for (let y = 0; y < 256; y++) {
    const v = 120 + Math.sin(y * 0.15) * 12 + rnd(-10, 10);
    g.fillStyle = `rgb(${v + 40},${v + 12},${v - 20})`; g.fillRect(0, y, 256, 1);
  }
  for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(60,40,30,${rnd(0.1, 0.35)})`; g.fillRect(rnd(0, 256), rnd(0, 256), rnd(1, 3), rnd(6, 30)); }
  grain(g, 256, 256, 26);
  return tex(c);
}
export function waterNormalTex() {
  const [c, g] = mk(256, 256);
  const img = g.createImageData(256, 256);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const a = Math.sin(x * 0.098) * 0.5 + Math.sin((x + y) * 0.061) * 0.3 + Math.sin(y * 0.147 + x * 0.02) * 0.4;
    const b = Math.cos(y * 0.098) * 0.5 + Math.cos((x - y) * 0.073) * 0.3;
    const i = (y * 256 + x) * 4;
    img.data[i] = 128 + a * 40; img.data[i + 1] = 128 + b * 40; img.data[i + 2] = 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}

export function frondTex() { // palm frond with alpha
  const [c, g] = mk(128, 256);
  g.strokeStyle = '#5a7a2a'; g.lineWidth = 4; g.beginPath(); g.moveTo(64, 0); g.lineTo(64, 256); g.stroke();
  for (let y = 8; y < 250; y += 6) {
    const len = 60 * Math.sin((y / 256) * Math.PI) + 6;
    g.strokeStyle = `hsl(${rnd(80, 100)},45%,${rnd(28, 40)}%)`; g.lineWidth = 3;
    g.beginPath(); g.moveTo(64, y); g.lineTo(64 - len, y + 14); g.moveTo(64, y); g.lineTo(64 + len, y + 14); g.stroke();
  }
  const t = tex(c, false); return t;
}

export function textTex(text, { w = 512, h = 128, bg = '#fff', fg = '#000', font = 'bold 72px Arial', border = null } = {}) {
  const [c, g] = mk(w, h);
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  if (border) { g.strokeStyle = border; g.lineWidth = 8; g.strokeRect(6, 6, w - 12, h - 12); }
  g.fillStyle = fg; g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, w / 2, h / 2 + 4);
  return tex(c, false);
}

export function clockTex() {
  const [c, g] = mk(256, 256);
  g.fillStyle = '#f5f1e4'; g.beginPath(); g.arc(128, 128, 124, 0, 7); g.fill();
  g.strokeStyle = '#2b2b2b'; g.lineWidth = 6; g.stroke();
  g.fillStyle = '#222'; g.font = 'bold 26px Times New Roman'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const R = ['XII', 'I', 'II', 'III', 'IIII', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
  R.forEach((r, i) => { const a = i / 12 * Math.PI * 2 - Math.PI / 2; g.fillText(r, 128 + Math.cos(a) * 96, 128 + Math.sin(a) * 96); });
  return tex(c, false);
}

export function brisbaneLetterTex(ch, hue) {
  const [c, g] = mk(256, 320);
  g.clearRect(0, 0, 256, 320);
  g.font = 'bold 300px Arial Black, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const gr = g.createLinearGradient(0, 0, 256, 320);
  gr.addColorStop(0, `hsl(${hue},85%,60%)`); gr.addColorStop(1, `hsl(${(hue + 60) % 360},85%,50%)`);
  g.fillStyle = gr; g.fillText(ch, 128, 170);
  // painted pattern overlay, clipped to the letter
  g.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 40; i++) { g.fillStyle = `hsla(${rnd(0, 360)},80%,60%,0.5)`; g.beginPath(); g.arc(rnd(0, 256), rnd(0, 320), rnd(8, 30), 0, 7); g.fill(); }
  return tex(c, false);
}

export function limeDeckTex() {
  const [c, g] = mk(128, 32);
  g.fillStyle = '#1c1c1c'; g.fillRect(0, 0, 128, 32);
  g.fillStyle = '#34d52f'; g.font = 'bold 22px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('lyme', 64, 17);
  return tex(c, false);
}

function linTex(c) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.userData.freeCanvas = true;   // (as tex above)
  return t;
}
// Sobel a height canvas into a tangent-space normal map.
export function normalFromHeight(c, strength = 3) {
  const w = c.width, h = c.height;
  const src = c.getContext('2d').getImageData(0, 0, w, h).data;
  const [oc, og] = mk(w, h);
  const img = og.createImageData(w, h), d = img.data;
  const H = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * strength, dy = (H(x, y + 1) - H(x, y - 1)) * strength;
    let nx = -dx, ny = dy, nz = 1; const l = Math.hypot(nx, ny, nz);
    const i = (y * w + x) * 4;
    d[i] = (nx / l * 0.5 + 0.5) * 255; d[i + 1] = (ny / l * 0.5 + 0.5) * 255; d[i + 2] = (nz / l * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  og.putImageData(img, 0, 0);
  return linTex(oc);
}
// bump for pavers/asphalt: derive a normal map from the albedo's luminance
export function normalFromTexture(t, strength = 2) { return normalFromHeight(t.image, strength); }

// Leaf-cluster cards for tree canopies (alpha-tested).
export function leafTex(kind) {
  const [c, g] = mk(256, 256);
  const P = {
    tree: [[88, 60], [55, 30, 42]], tree2: [[100, 50], [48, 34, 36]], fig: [[105, 45], [40, 26, 30]],
    jacaranda: [[265, 55], [62, 55, 70]], bougain: [[325, 75], [55, 45, 60]], bottle: [[92, 45], [45, 30, 40]],
  }[kind];
  const [[hue, sat], [l0, l1, l2]] = P;
  for (let k = 0; k < 170; k++) {
    const a = rnd(0, 6.283), r = Math.sqrt(Math.random()) * 105;
    const x = 128 + Math.cos(a) * r, y = 128 + Math.sin(a) * r;
    const flower = kind === 'jacaranda' || kind === 'bougain';
    const green = flower && Math.random() < 0.18;
    g.fillStyle = green ? `hsl(95,40%,${rnd(28, 38)}%)` : `hsl(${hue + rnd(-10, 10)},${sat + rnd(-10, 10)}%,${rnd(l0, flower ? l2 + 10 : l1)}%)`;
    g.save(); g.translate(x, y); g.rotate(rnd(0, 6.283));
    g.beginPath();
    if (flower) { g.arc(0, 0, rnd(5, 9), 0, 6.283); }
    else { const L = kind === 'fig' ? rnd(12, 18) : rnd(9, 15); g.ellipse(0, 0, L, L * 0.42, 0, 0, 6.283); }
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.12)'; g.beginPath(); g.ellipse(-2, -2, 4, 2, 0, 0, 6.283); g.fill();
    g.restore();
  }
  const t = tex(c, false);
  return t;
}

// =====================================================================================================
// CC0 photo PBR sets (assets/textures/<key>_{color,normal,rough}.jpg, sources in assets/textures/CREDITS.md)
// Albedos were recoloured offline to the Brisbane look bible in data/REFERENCE.md (mean colour = `mean`),
// low-frequency blotches were flattened out so the repeat is not visible; the material shader adds
// world-space macro variation instead (surfaceDetail below).
// tileM = real metres covered by ONE texture repeat. Builders: worldUV(g, M[key].userData.tileM).
// =====================================================================================================
export const TEX_URL = new URL('../assets/textures/', import.meta.url).href;
export const PHOTO = {
  asphalt:   { tileM: 2.0,  mean: '#646260', rough: 0.86, res: 2048, src: 'Poly Haven asphalt_pit_lane' },
  paver:     { tileM: 1.83, mean: '#c4c0b6', rough: 0.72, res: 2048, src: 'Poly Haven concrete_tiles_02 (+ gravel_embedded_concrete speckle)' },
  mall:      { tileM: 1.8,  mean: '#8a8e96', rough: 0.60, res: 1024, src: 'Poly Haven granite_tile_03' },
  concrete:  { tileM: 3.0,  mean: '#c9c5bc', rough: 0.85, res: 1024, src: 'Poly Haven concrete_floor_worn_001' },
  aggregate: { tileM: 2.0,  mean: '#b0aa9c', rough: 0.85, res: 1024, src: 'Poly Haven gravel_embedded_concrete' },
  claypaver: { tileM: 1.8,  mean: '#94725f', rough: 0.80, res: 1024, src: 'Poly Haven herringbone_brick' },
  grass:     { tileM: 1.6,  mean: '#5b8038', rough: 0.93, res: 1024, src: 'ambientCG Grass004' },
  sand:      { tileM: 1.8,  mean: '#dccaa0', rough: 0.93, res: 1024, src: 'Poly Haven dense_sand' },
  mulch:     { tileM: 1.8,  mean: '#5e4232', rough: 0.92, res: 1024, src: 'ambientCG WoodChips002' },
  sandstone: { tileM: 3.0,  mean: '#cdb592', rough: 0.88, res: 1024, src: 'Poly Haven sandstone_blocks_08' },
  brick:     { tileM: 2.0,  mean: '#9c5840', rough: 0.85, res: 1024, src: 'Poly Haven brick_wall_09' },
  gravel:    { tileM: 2.0,  mean: '#8f8e8a', rough: 0.92, res: 1024, src: 'Poly Haven gravel_floor_02' },
  rock:      { tileM: 3.0,  mean: '#8f8170', rough: 0.85, res: 1024, src: 'Poly Haven worn_rock_natural_01' },
};
// Greyscale high-pass detail (mean 0.5) that the facade shader multiplies onto wall pixels.
export const DETAIL = { stone: 'detail_stone.jpg', grain: 'detail_grain.jpg' };
// Every file the photo materials request (used by tools/QA to verify the assets exist).
export function photoFiles() {
  const f = [];
  for (const k in PHOTO) f.push(`${k}_color.jpg`, `${k}_normal.jpg`, `${k}_rough.jpg`);
  for (const k in DETAIL) f.push(DETAIL[k]);
  return f;
}

const _pending = [];
const _sets = {};
const _detail = {};
function solidCanvas(css, n = 4) { const [c, g] = mk(n, n); g.fillStyle = css; g.fillRect(0, 0, n, n); return c; }
const PROC_FALLBACK = { asphalt: asphaltTex, paver: paverTex, mall: mallTex, grass: grassTex, sand: sandTex, rock: rockTex };
// A texture that shows `placeholder` until the photo has loaded and decoded, then swaps it in.
// If the file is missing, it falls back to `fallback()` (procedural canvas) or keeps the placeholder.
function photoTex(file, { srgb = true, placeholder, fallback = null, aniso = 8 }) {
  const t = new THREE.Texture(placeholder);
  t.name = file;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  // The GPU copy may already exist at placeholder size; three keeps the old storage unless the texture is disposed.
  const swap = img => { t.image = PHONE_TEX < Infinity ? phoneSize(img) : img; t.dispose(); t.needsUpdate = true; };
  // KTX2 first (assets/textures/ktx2/, tools/compress_textures.mjs: already at this device's size, stays compressed on
  // the GPU - a 1024 colour map is 0.7-1.4 MB there instead of 5.6), else the JPEG as before (src/ktx2.js says when)
  _pending.push(new Promise(res => {
    if (typeof Image === 'undefined') { res(false); return; }
    loadKTX2For(TEX_URL, file).then(ct => { if (ct) { adoptCompressed(t, ct); res(true); } else image(); }, image);
    function image() {
      const img = new Image();
      img.onload = () => (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => { swap(img); res(true); });
      img.onerror = () => {
        console.warn('[textures] missing ' + TEX_URL + file + (fallback ? ' - using procedural fallback' : ''));
        if (fallback) { const f = fallback(); swap(f.image || f); }
        res(false);
      };
      img.src = TEX_URL + file;
    }
  }));
  return t;
}
// Phones and tablets: the 2048 px photo sets (asphalt, pavers) at 1024 px. A 2048 texture with its mips is ~22 MB of
// GPU memory, a 1024 one ~5.6 MB; at phone resolutions the difference doesn't show, and iOS Safari counts every byte.
const PHONE_TEX = DEVICE.photoTex;      // (1024 on a phone, 512 on an iPhone, as shipped on a desktop: src/device.js)
function phoneSize(img) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  if (!(w > PHONE_TEX || h > PHONE_TEX) || typeof document === 'undefined') return img;
  const k = PHONE_TEX / Math.max(w, h), c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  try { const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height); return c; } catch { return img; }
}
const grey = v => { const c = Math.round(v * 255); return `rgb(${c},${c},${c})`; };
// {map, normalMap, roughnessMap, tileM} for a PHOTO key. Cached: materials that share a set share the GPU textures.
export function photoSet(key, aniso = 8) {
  if (_sets[key]) return _sets[key];
  const P = PHOTO[key];
  if (!P) throw new Error('unknown photo set ' + key);
  return (_sets[key] = {
    tileM: P.tileM,
    map: photoTex(`${key}_color.jpg`, { placeholder: solidCanvas(P.mean), fallback: PROC_FALLBACK[key], aniso }),
    normalMap: photoTex(`${key}_normal.jpg`, { srgb: false, placeholder: solidCanvas('rgb(128,128,255)'), aniso }),
    roughnessMap: photoTex(`${key}_rough.jpg`, { srgb: false, placeholder: solidCanvas(grey(P.rough)), aniso }),
  });
}
export function detailTex(name, aniso = 4) {
  return _detail[name] ??= photoTex(DETAIL[name], { srgb: false, placeholder: solidCanvas('rgb(128,128,128)'), aniso });
}
// Resolves once every photo texture requested so far has loaded (or failed and fallen back). Never rejects.
export function texturesReady() { return Promise.all(_pending.slice()).then(r => ({ loaded: r.filter(Boolean).length, total: r.length })); }

// ---------- world-space macro variation (breaks up tiling over big road / footpath / lawn areas) ----------
// Deterministic PRNG so the look is identical every visit.
function prng(seed) { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }
function tileNoise(rand, sizes) { // tileable value-noise fbm; sizes = lattice cells per octave
  const oct = sizes.map(n => { const g = new Float32Array(n * n); for (let i = 0; i < g.length; i++) g[i] = rand(); return [n, g]; });
  return (u, v) => {
    let sum = 0, amp = 1, tot = 0;
    for (const [n, g] of oct) {
      const x = u * n, y = v * n, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const x0 = ((xi % n) + n) % n, x1 = (x0 + 1) % n, y0 = ((yi % n) + n) % n, y1 = (y0 + 1) % n;
      const a = g[y0 * n + x0], b = g[y0 * n + x1], c = g[y1 * n + x0], d = g[y1 * n + x1];
      sum += (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy) * amp; tot += amp; amp *= 0.55;
    }
    return sum / tot;
  };
}
let _macro = null, _wear = null;
// 256^2 RGB: R = large soft blotches, G = medium blotches, B = independent large blotches (tint patches).
export function macroTex() {
  if (_macro) return _macro;
  const S = 256, [c, g] = mk(S, S), img = g.createImageData(S, S), d = img.data, rand = prng(8808);
  const nR = tileNoise(rand, [3, 6, 12, 24]), nG = tileNoise(rand, [8, 16, 32, 64]), nB = tileNoise(rand, [4, 8, 16]);
  const st = v => Math.max(0, Math.min(255, 128 + (v - 0.5) * 2.6 * 255));
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, i = (y * S + x) * 4;
    d[i] = st(nR(u, v)); d[i + 1] = st(nG(u, v)); d[i + 2] = st(nB(u, v)); d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  _macro = linTex(c); _macro.anisotropy = 4; _macro.name = 'macro';
  return _macro;
}
// 1024^2 asphalt wear mask (0.5 = no change): black crack-seal squiggles, darker utility-trench patches,
// oil drips, lighter chip-seal scuffs. Meant to be sampled at ~40 m per repeat (4 cm per texel).
export function wearTex() {
  if (_wear) return _wear;
  const N = 1024, [c, g] = mk(N, N), rand = prng(4000), R = (a, b) => a + rand() * (b - a);
  g.fillStyle = 'rgb(128,128,128)'; g.fillRect(0, 0, N, N);
  const wrap = draw => { for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) { g.save(); g.translate(ox, oy); draw(); g.restore(); } };
  for (let k = 0; k < 16; k++) { // patch repairs (trenches, pothole fills): slightly darker, crisp edges
    const x = R(0, N), y = R(0, N), w = R(20, 140), h = R(14, 60), a = R(0, Math.PI), v = Math.round(R(92, 112));
    wrap(() => { g.translate(x, y); g.rotate(a); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(-w / 2, -h / 2, w, h);
      g.strokeStyle = 'rgba(55,55,55,0.7)'; g.lineWidth = 1.2; g.strokeRect(-w / 2, -h / 2, w, h); });
  }
  for (let k = 0; k < 10; k++) { // scuffed lighter areas (worn surface, exposed aggregate)
    const x = R(0, N), y = R(0, N), r = R(30, 90), v = Math.round(R(140, 150));
    wrap(() => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(${v},${v},${v},0.8)`); gr.addColorStop(1, 'rgba(128,128,128,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r); });
  }
  for (let k = 0; k < 34; k++) { // bitumen crack seal: thin jagged dark lines, 1-4 m long
    const pts = [[R(0, N), R(0, N)]]; let a = R(0, Math.PI * 2); const n = Math.round(R(5, 16));
    for (let i = 0; i < n; i++) { a += R(-0.9, 0.9); const [px, py] = pts[pts.length - 1]; const L = R(3, 9); pts.push([px + Math.cos(a) * L, py + Math.sin(a) * L]); }
    const w = R(0.6, 1.4), v = Math.round(R(55, 80));
    wrap(() => { g.strokeStyle = `rgba(${v},${v},${v},0.7)`; g.lineWidth = w; g.lineJoin = g.lineCap = 'round'; g.beginPath(); g.moveTo(...pts[0]); for (const p of pts) g.lineTo(...p); g.stroke(); });
  }
  for (let k = 0; k < 60; k++) { // oil drips
    const x = R(0, N), y = R(0, N), r = R(3, 12);
    wrap(() => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, 'rgba(60,60,60,0.45)'); gr.addColorStop(1, 'rgba(60,60,60,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r); });
  }
  _wear = linTex(c); _wear.anisotropy = 8; _wear.name = 'wear';
  return _wear;
}

// Adds to a MeshStandardMaterial (same onBeforeCompile for all, so programs are shared per define set):
//  - world-space macro brightness / tint / roughness variation (period in metres),
//  - optional asphalt wear mask (crack seal, patches, oil),
//  - optional facade detail (photo high-pass on wall pixels, found via the roughness map) and street-level grime.
// Uniforms live in mat.userData.surface so QA can tweak them live (e.g. M.asphalt.userData.surface.uMacroP.value.y = 0.2).
export function surfaceDetail(mat, o = {}) {
  const tint = o.tint || [1, 1, 1];
  mat.userData.surface = {
    uMacroTex: { value: macroTex() },
    uMacroP: { value: new THREE.Vector4(1 / (o.period ?? 55), o.amt ?? 0.14, o.amt2 ?? 0.07, o.tintAmt ?? 0) },
    uMacroTint: { value: new THREE.Vector3(...tint) },
    uMacroR: { value: o.roughVar ?? 0.2 },
    uWearTex: { value: o.wear ? wearTex() : null },
    uWearP: { value: new THREE.Vector2(1 / (o.wearPeriod ?? 40), o.wear ?? 0) },
    uDetailTex: { value: o.detail || null },
    uDetailP: { value: new THREE.Vector4(o.detailRep?.[0] ?? 1, o.detailRep?.[1] ?? 1, o.detailAmt ?? 0, o.grime ?? 0) },
  };
  mat.defines = { ...(mat.defines || {}), SURF_MACRO: '' };
  if (o.wear) mat.defines.SURF_WEAR = '';
  if (o.detail) mat.defines.SURF_DETAIL = '';
  if (o.grime) mat.defines.SURF_GRIME = '';
  mat.onBeforeCompile = surfacePatch;
  mat.customProgramCacheKey = surfaceKey;
  return mat;
}
function surfaceKey() { return 'surf1'; }
function surfacePatch(shader) {
  Object.assign(shader.uniforms, this.userData.surface);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
    .replace('#include <project_vertex>', `#include <project_vertex>
      vec4 sWp = vec4( transformed, 1.0 );
      #ifdef USE_INSTANCING
        sWp = instanceMatrix * sWp;
      #endif
      vWPos = ( modelMatrix * sWp ).xyz;`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec3 vWPos;
      uniform sampler2D uMacroTex; uniform vec4 uMacroP; uniform vec3 uMacroTint; uniform float uMacroR;
      uniform vec4 uDetailP;
      #ifdef SURF_WEAR
        uniform sampler2D uWearTex; uniform vec2 uWearP;
      #endif
      #ifdef SURF_DETAIL
        uniform sampler2D uDetailTex;
      #endif`)
    .replace('#include <map_fragment>', `#include <map_fragment>
      vec2 sMw = vec2( 0.8 * vWPos.x - 0.6 * vWPos.z, 0.6 * vWPos.x + 0.8 * vWPos.z );
      vec3 sMa = texture2D( uMacroTex, sMw * uMacroP.x ).rgb;
      float sMb = texture2D( uMacroTex, sMw * ( uMacroP.x * 4.7 ) + vec2( 0.31, 0.67 ) ).g;
      diffuseColor.rgb *= 1.0 + ( sMa.r - 0.5 ) * uMacroP.y + ( sMb - 0.5 ) * uMacroP.z;
      diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * uMacroTint, smoothstep( 0.5, 0.8, sMa.b ) * uMacroP.w );
      #ifdef SURF_WEAR
        float sWear = texture2D( uWearTex, sMw * uWearP.x ).r;
        diffuseColor.rgb *= mix( 1.0, sWear * 2.0, uWearP.y );
      #endif
      #ifdef SURF_DETAIL
        #ifdef USE_ROUGHNESSMAP
          float sWall = smoothstep( 0.35, 0.7, texture2D( roughnessMap, vRoughnessMapUv ).g );
        #else
          float sWall = 1.0;
        #endif
        #ifdef USE_MAP
          diffuseColor.rgb *= mix( 1.0, texture2D( uDetailTex, vMapUv * uDetailP.xy ).r * 2.0, sWall * uDetailP.z );
        #endif
      #endif
      #ifdef SURF_GRIME
        diffuseColor.rgb *= 1.0 - uDetailP.w * ( 1.0 - smoothstep( 0.3, 6.0, vWPos.y ) );
      #endif`)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      roughnessFactor = clamp( roughnessFactor * ( 1.0 + ( sMa.r - 0.5 ) * uMacroR ), 0.04, 1.0 );
      #ifdef SURF_WEAR
        roughnessFactor *= mix( 1.0, 0.8, clamp( ( 0.5 - sWear ) * 4.0, 0.0, 1.0 ) );
      #endif`);
}

// ------------------------------------------------------------------ people: jersey prints (src/clothes.js)
// One small atlas shared by every jersey in the game: a back cell per team (team word over a big number) and front
// cells (e.g. "QLD"). A data texture, not a picture: R = fill coverage, G = outline coverage, black elsewhere; the body
// shader inks them in each kit's colours. Words and numbers only: no crests, logos or sponsor marks.
// cells: [{ key, w, h, name?, num?, text? }] packed left to right in rows. Returns { tex, rect: { key: [u0, v0, du, dv] } }
// (v measured from the bottom: CanvasTexture flips Y).
export function jerseyPrintAtlas(cells, W = 1024, H = 512) {
  const [c, g] = mk(W, H);
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.lineJoin = 'round';
  const NAME = ['900', '"Arial Black", "Segoe UI Black", Arial, sans-serif'], NUM = ['400', 'Impact, Haettenschweiler, "Arial Black", sans-serif'];
  const ink = (t, cx, by, px, maxW, [wt, fam], line) => {
    let fs = px; g.font = `${wt} ${fs}px ${fam}`;
    while (g.measureText(t).width > maxW && fs > 8) { fs -= 2; g.font = `${wt} ${fs}px ${fam}`; }
    g.lineWidth = line * fs / px;
    g.strokeStyle = '#00ff00'; g.strokeText(t, cx, by);
    g.fillStyle = '#ff0000'; g.fillText(t, cx, by);
  };
  const rect = {};
  let x = 0, y = 0, rowH = 0;
  for (const cl of cells) {
    if (x + cl.w > W) { x = 0; y += rowH; rowH = 0; }
    const pad = 8;
    if (cl.text) ink(cl.text, x + cl.w / 2, y + cl.h * 0.84, cl.h * 0.8, cl.w - 2 * pad, NAME, 9);
    else {
      if (cl.name) ink(cl.name, x + cl.w / 2, y + cl.h * 0.2, cl.h * 0.15, cl.w - 2 * pad, NAME, 6);
      if (cl.num) ink(cl.num, x + cl.w / 2, y + cl.h * 0.94, cl.h * 0.68, cl.w - 2 * pad, NUM, 12);
    }
    rect[cl.key] = [x / W, 1 - (y + cl.h) / H, cl.w / W, cl.h / H];
    x += cl.w; rowH = Math.max(rowH, cl.h);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  return { tex: t, rect };
}
