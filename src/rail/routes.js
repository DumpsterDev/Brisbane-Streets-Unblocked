// Where each train really goes, for the platform screens' stop lists and the honest word at the map's edge. Baked from the
// same snapshot as the times (src/rail/realtable.js). Place names are real; the operator stays parody.
import { STOPS } from './realtable.js';

const NAME = { fortitude_valley: 'Fortitude Valley', central: 'Central', roma_street: 'Roma Street', south_brisbane: 'South Brisbane', south_bank: 'South Bank' };
/** the stations a train on route T calls at after the one named, in order: its stops in the city, then STOPS beyond them */
export function stopsAfter(T, to, station) {
  const c = (T?.stops || []).map(s => NAME[s.station]), i = c.indexOf(station), tail = STOPS[T?.family]?.[to] || [];
  return i < 0 ? tail : [...c.slice(i + 1), ...tail];
}
// what a train's own signs read, where it isn't the last stop's name: seen on real fronts, 2026-11-06 (the same in tools/rail/train_shape.py LED_SHOW)
const SHOW = { 'Domestic Airport': 'Brisbane Airport', 'Kippa-Ring': 'Redcliffe', 'Springfield Central': 'Springfield' };
export const signName = to => SHOW[to] || to;
/** the first real station past the city on this train -> name | null (it ends in the city) */
export const firstBeyond = (family, to) => STOPS[family]?.[to]?.[0] ?? null;
