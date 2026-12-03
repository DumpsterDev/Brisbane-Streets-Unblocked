// What the people on the trains and at the stations wear: a wardrobe of everyday Brisbane looks (src/crowdlook.js) for the time of day, the same on every screen: the same person (src/rail/passengers.js) is dressed the same on the platform and in the seat.
import { crowdLook } from '../crowdlook.js';
import { hash3 } from './passengers.js';

const N = 64;
const sets = new Map();
const mix = n => { n = Math.imul(n ^ (n >>> 16), 0x85ebca6b); n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35); return (n ^ (n >>> 16)) >>> 0; };
function setFor(hour) {
  const key = hour < 9.5 ? 0 : hour < 15 ? 1 : hour < 19 ? 2 : 3;
  let L = sets.get(key);
  if (L) return L;
  L = [];
  const h = [8, 12.5, 17, 21][key];
  for (let i = 0; i < N; i++) {
    let s = mix(i * 2654435761 + key * 40503 + 17);
    const R = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const look = crowdLook({ hour: h, mix: true }, R);
    if (look.sunnies && R() < 0.8) look.sunnies = false;   // (indoors, on a train: most have them off)
    L.push(look);
  }
  sets.set(key, L);
  return L;
}
/** the look of person id on this trip */
export function lookOfPerson(tr, id) {
  const hi = Math.floor(id / 65536), lo = id % 65536;
  return setFor(tr.hour ?? 12)[Math.floor(hash3(hi, lo, 19) * N) % N];
}
