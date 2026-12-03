// Vector icons for the missions (minimap, big map, the floating 3D marker and the mission card). Canvas 2D only.
// drawIcon(g, kind, cx, cy, r, color): a filled disc in the mission colour with a white pictogram, outlined.

function disc(g, cx, cy, r, color, ring = '#ffffff') {
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fillStyle = color; g.fill();
  g.lineWidth = Math.max(1, r * 0.14); g.strokeStyle = ring; g.stroke();
}
function ell(g, x, y, rx, ry, rot = 0) { g.beginPath(); g.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); }

const PICTO = {
  schooner(g, s) {                       // a schooner glass with froth
    g.fillStyle = '#ffd24a';
    g.beginPath(); g.moveTo(-0.42 * s, -0.45 * s); g.lineTo(0.42 * s, -0.45 * s); g.lineTo(0.3 * s, 0.55 * s); g.lineTo(-0.3 * s, 0.55 * s); g.closePath(); g.fill();
    g.fillStyle = '#ffffff';
    ell(g, -0.2 * s, -0.5 * s, 0.25 * s, 0.17 * s); g.fill(); ell(g, 0.15 * s, -0.52 * s, 0.3 * s, 0.2 * s); g.fill();
    g.strokeStyle = '#ffffff'; g.lineWidth = s * 0.08; g.beginPath(); g.moveTo(-0.42 * s, -0.45 * s); g.lineTo(-0.3 * s, 0.55 * s); g.lineTo(0.3 * s, 0.55 * s); g.lineTo(0.42 * s, -0.45 * s); g.stroke();
  },
  league(g, s) {                         // H posts + ball
    g.strokeStyle = '#ffffff'; g.lineWidth = s * 0.13; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-0.4 * s, -0.65 * s); g.lineTo(-0.4 * s, 0.6 * s); g.moveTo(0.4 * s, -0.65 * s); g.lineTo(0.4 * s, 0.6 * s); g.moveTo(-0.4 * s, 0.12 * s); g.lineTo(0.4 * s, 0.12 * s); g.stroke();
    g.fillStyle = '#ffd24a'; ell(g, 0, -0.28 * s, 0.26 * s, 0.16 * s, -0.5); g.fill();
  },
  afl(g, s) {                            // four posts + red ball
    g.strokeStyle = '#ffffff'; g.lineCap = 'round';
    g.lineWidth = s * 0.1; g.beginPath(); for (const x of [-0.25, 0.25]) { g.moveTo(x * s, -0.7 * s); g.lineTo(x * s, 0.6 * s); } g.stroke();
    g.lineWidth = s * 0.07; g.beginPath(); for (const x of [-0.6, 0.6]) { g.moveTo(x * s, -0.25 * s); g.lineTo(x * s, 0.6 * s); } g.stroke();
    g.fillStyle = '#ff4a4a'; ell(g, 0, -0.1 * s, 0.2 * s, 0.13 * s, 0.9); g.fill();
    g.strokeStyle = '#ffffff'; g.lineWidth = s * 0.04; g.beginPath(); g.moveTo(-0.08 * s, -0.18 * s); g.lineTo(0.08 * s, -0.02 * s); g.stroke();
  },
  magpie(g, s) {                         // black & white swooping bird
    g.fillStyle = '#111111';
    g.beginPath(); g.moveTo(-0.75 * s, -0.1 * s); g.quadraticCurveTo(-0.2 * s, -0.6 * s, 0.05 * s, -0.05 * s); g.quadraticCurveTo(0.3 * s, -0.6 * s, 0.75 * s, -0.15 * s); g.quadraticCurveTo(0.2 * s, 0.1 * s, 0.05 * s, 0.35 * s); g.quadraticCurveTo(-0.15 * s, 0.1 * s, -0.75 * s, -0.1 * s); g.fill();
    g.fillStyle = '#ffffff'; ell(g, 0.05 * s, 0.1 * s, 0.14 * s, 0.1 * s); g.fill();
    g.fillStyle = '#ff3030'; ell(g, 0.12 * s, 0.33 * s, 0.05 * s, 0.05 * s); g.fill();
  },
  ibis(g, s) {                           // bin chicken: white body, black neck + curved beak
    g.fillStyle = '#ffffff'; ell(g, -0.12 * s, 0.2 * s, 0.42 * s, 0.26 * s, -0.15); g.fill();
    g.fillStyle = '#111111'; ell(g, -0.5 * s, 0.25 * s, 0.14 * s, 0.1 * s); g.fill();
    g.strokeStyle = '#111111'; g.lineWidth = s * 0.12; g.lineCap = 'round';
    g.beginPath(); g.moveTo(0.18 * s, 0.05 * s); g.quadraticCurveTo(0.35 * s, -0.35 * s, 0.25 * s, -0.5 * s); g.stroke();
    g.lineWidth = s * 0.07; g.beginPath(); g.moveTo(0.28 * s, -0.5 * s); g.quadraticCurveTo(0.6 * s, -0.45 * s, 0.62 * s, -0.05 * s); g.stroke();
    g.lineWidth = s * 0.05; g.beginPath(); g.moveTo(-0.15 * s, 0.4 * s); g.lineTo(-0.2 * s, 0.7 * s); g.moveTo(0.02 * s, 0.4 * s); g.lineTo(0.05 * s, 0.7 * s); g.stroke();
  },
  pie(g, s) {                            // meat pie with steam
    g.fillStyle = '#e8a64a'; ell(g, 0, 0.2 * s, 0.6 * s, 0.28 * s); g.fill();
    g.fillStyle = '#c47a28'; g.fillRect(-0.6 * s, 0.2 * s, 1.2 * s, 0.22 * s); ell(g, 0, 0.42 * s, 0.6 * s, 0.14 * s); g.fill();
    g.fillStyle = '#f2c46e'; ell(g, 0, 0.18 * s, 0.5 * s, 0.2 * s); g.fill();
    g.strokeStyle = '#ffffff'; g.lineWidth = s * 0.07; g.lineCap = 'round';
    for (const x of [-0.25, 0, 0.25]) { g.beginPath(); g.moveTo(x * s, -0.05 * s); g.bezierCurveTo((x - 0.15) * s, -0.3 * s, (x + 0.15) * s, -0.45 * s, x * s, -0.7 * s); g.stroke(); }
  },
  firework(g, s) {
    g.strokeStyle = '#ffffff'; g.lineWidth = s * 0.08; g.lineCap = 'round';
    for (let k = 0; k < 10; k++) { const a = k / 10 * Math.PI * 2; g.beginPath(); g.moveTo(Math.cos(a) * 0.22 * s, Math.sin(a) * 0.22 * s - 0.1 * s); g.lineTo(Math.cos(a) * 0.62 * s, Math.sin(a) * 0.62 * s - 0.1 * s); g.stroke(); }
    g.fillStyle = '#ffd24a'; ell(g, 0, -0.1 * s, 0.14 * s, 0.14 * s); g.fill();
  },
  storm(g, s) {                          // cloud + bolt
    g.fillStyle = '#ffffff';
    ell(g, -0.25 * s, -0.15 * s, 0.32 * s, 0.25 * s); g.fill(); ell(g, 0.2 * s, -0.25 * s, 0.35 * s, 0.3 * s); g.fill(); ell(g, 0.05 * s, 0.02 * s, 0.55 * s, 0.2 * s); g.fill();
    g.fillStyle = '#ffd24a';
    g.beginPath(); g.moveTo(0.05 * s, 0.1 * s); g.lineTo(-0.2 * s, 0.5 * s); g.lineTo(0 * s, 0.45 * s); g.lineTo(-0.12 * s, 0.8 * s); g.lineTo(0.22 * s, 0.32 * s); g.lineTo(0.02 * s, 0.36 * s); g.lineTo(0.2 * s, 0.1 * s); g.closePath(); g.fill();
  },
  bus(g, s) {
    g.fillStyle = '#ffffff';
    g.beginPath(); g.roundRect(-0.6 * s, -0.5 * s, 1.2 * s, 0.85 * s, 0.15 * s); g.fill();
    g.fillStyle = '#1b2a3a'; g.fillRect(-0.5 * s, -0.38 * s, 1.0 * s, 0.35 * s);
    g.fillStyle = '#ffffff'; ell(g, -0.35 * s, 0.42 * s, 0.13 * s, 0.13 * s); g.fill(); ell(g, 0.35 * s, 0.42 * s, 0.13 * s, 0.13 * s); g.fill();
    g.fillStyle = '#ffd24a'; g.fillRect(-0.5 * s, 0.1 * s, 0.18 * s, 0.1 * s); g.fillRect(0.32 * s, 0.1 * s, 0.18 * s, 0.1 * s);
  },
  jacaranda(g, s) {                      // purple canopy on a trunk + camera corner marks
    g.fillStyle = '#6b4a2b'; g.fillRect(-0.07 * s, 0.05 * s, 0.14 * s, 0.6 * s);
    g.fillStyle = '#d8c4ff';
    for (const [x, y, r] of [[-0.3, -0.15, 0.3], [0.25, -0.2, 0.32], [0, -0.38, 0.3], [0, 0, 0.3]]) { ell(g, x * s, y * s, r * s, r * 0.85 * s); g.fill(); }
    g.strokeStyle = '#ffffff'; g.lineWidth = s * 0.07;
    for (const [x, y, dx, dy] of [[-0.8, -0.8, 1, 1], [0.8, -0.8, -1, 1], [-0.8, 0.8, 1, -1], [0.8, 0.8, -1, -1]]) { g.beginPath(); g.moveTo(x * s, (y + dy * 0.25) * s); g.lineTo(x * s, y * s); g.lineTo((x + dx * 0.25) * s, y * s); g.stroke(); }
  },
  busker(g, s) {                         // lagerphone: a stick covered in bottle caps, plus a note
    g.strokeStyle = '#ffffff'; g.lineWidth = s * 0.12; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-0.15 * s, 0.75 * s); g.lineTo(-0.15 * s, -0.7 * s); g.stroke();
    g.fillStyle = '#ffd24a';
    for (let k = 0; k < 6; k++) { ell(g, (-0.15 + (k % 2 ? 0.12 : -0.12)) * s, (-0.55 + k * 0.2) * s, 0.09 * s, 0.09 * s); g.fill(); }
    g.fillStyle = '#ffffff'; ell(g, 0.38 * s, 0.1 * s, 0.13 * s, 0.1 * s, -0.3); g.fill();
    g.fillRect(0.47 * s, -0.45 * s, 0.06 * s, 0.55 * s);
  },
  scooter(g, s) {                        // a kick scooter: deck, stem, bars, two wheels
    g.strokeStyle = '#ffffff'; g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = s * 0.13;
    g.beginPath(); g.moveTo(-0.5 * s, 0.38 * s); g.lineTo(0.3 * s, 0.38 * s); g.lineTo(0.42 * s, -0.55 * s); g.moveTo(0.22 * s, -0.55 * s); g.lineTo(0.6 * s, -0.55 * s); g.stroke();
    g.fillStyle = '#cefa57'; for (const x of [-0.5, 0.45]) { ell(g, x * s, 0.5 * s, 0.17 * s, 0.17 * s); g.fill(); }
  },
  ebike(g, s) {                          // an e-bike with the front up (a wheelie): two wheels, frame, bars
    g.strokeStyle = '#ffffff'; g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = s * 0.13;
    g.beginPath(); g.moveTo(-0.5 * s, 0.45 * s); g.lineTo(-0.15 * s, -0.1 * s); g.lineTo(0.45 * s, 0.05 * s); g.lineTo(0.6 * s, -0.5 * s);
    g.moveTo(-0.15 * s, -0.1 * s); g.lineTo(0.2 * s, 0.45 * s); g.lineTo(-0.5 * s, 0.45 * s); g.moveTo(0.3 * s, -0.55 * s); g.lineTo(0.72 * s, -0.42 * s); g.stroke();
    g.fillStyle = '#cefa57'; ell(g, -0.5 * s, 0.45 * s, 0.2 * s, 0.2 * s); g.fill(); ell(g, 0.6 * s, -0.5 * s, 0.2 * s, 0.2 * s); g.fill();
  },
  tree(g, s) { g.fillStyle = '#d8c4ff'; ell(g, 0, -0.1 * s, 0.6 * s, 0.45 * s); g.fill(); g.fillStyle = '#ffffff'; g.fillRect(-0.06 * s, 0.25 * s, 0.12 * s, 0.4 * s); },
  pickup(g, s) { g.fillStyle = '#ffffff'; g.beginPath(); for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k / 10 * Math.PI * 2, r = k % 2 ? 0.28 : 0.65; g.lineTo(Math.cos(a) * r * s, Math.sin(a) * r * s); } g.closePath(); g.fill(); },
  item(g, s) { g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(-0.5 * s, -0.4 * s); g.quadraticCurveTo(0, -0.1 * s, 0.5 * s, -0.45 * s); g.lineTo(0.45 * s, 0.4 * s); g.quadraticCurveTo(0, 0.2 * s, -0.5 * s, 0.45 * s); g.closePath(); g.fill(); },
  rival(g, s) { g.fillStyle = '#ffffff'; ell(g, 0, -0.35 * s, 0.25 * s, 0.25 * s); g.fill(); g.beginPath(); g.moveTo(-0.45 * s, 0.65 * s); g.quadraticCurveTo(0, -0.2 * s, 0.45 * s, 0.65 * s); g.fill(); },
};

/** Draw a mission icon: disc in `color`, pictogram `kind`. r = radius in px. */
export function drawIcon(g, kind, cx, cy, r, color = '#7a1f3d', { grey = false, ring = '#ffffff' } = {}) {
  g.save();
  disc(g, cx, cy, r, grey ? '#6b6b6b' : color, ring);
  const p = PICTO[kind];
  if (p) { g.translate(cx, cy); g.globalAlpha = grey ? 0.75 : 1; p(g, r * 0.62); }
  g.restore();
}

/** A standalone canvas with the icon (for DOM + three.js sprites). Cached per kind/colour/size. */
const cache = new Map();
export function iconCanvas(kind, color, size = 64, grey = false) {
  const key = `${kind}|${color}|${size}|${grey}`;
  let c = cache.get(key);
  if (c) return c;
  c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  g.shadowColor = 'rgba(0,0,0,0.45)'; g.shadowBlur = size * 0.06;
  drawIcon(g, kind, size / 2, size / 2, size * 0.42, color, { grey });
  cache.set(key, c);
  return c;
}
