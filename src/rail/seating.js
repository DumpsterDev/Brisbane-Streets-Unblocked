// Where people can sit and walk in each car of a train, from the real layout (src/rail/layout.js, generated from tools/rail/train_inside.py), in the train's own terms: u metres back
// from the car's front end (the front as the train runs), v metres to the left of its centre line. Car 4 and the rear cab are their parts turned round (car 3's toilet and car 4's meet).
// Pure: the ride, the riders and the inside's placing all read this.
import { LAYOUT } from './layout.js';

/** which inside part a car uses: 'c' cab car, 'm' a middle car with the benches and the toilet, 't' a plain middle car */
export const carPart = (k, cars) => (cars[k].cab ? 'c' : (k === 2 || k === 3) ? 'm' : 't');
/** is car k's part turned round on the train? (its +z faces the train's rear) */
export const carTurned = (k, cars) => cars[k].cab === 'rear' || k === 3;

/** the middle of the car's bogies back from its front end: in the part's frame, a plain car's front end is z = this; a turned part's front end is z = -this */
function zOfFront(car) { return (car.bogies[0] + car.bogies[1]) / 2; }
/** the seats of car k: { u, v, face (+1 faces the car's front, -1 its rear, 0 sideways), side (sideways: +1 faces v+), prio, kind 't' | 'l' } */
export function seatsOf(k, cars) {
  const car = cars[k], L = LAYOUT[carPart(k, cars)], turned = carTurned(k, cars), zf = zOfFront(car);
  return L.seats.map(s => {
    const u = turned ? s.z + zf : zf - s.z, v = turned ? -s.x : s.x;
    return { u, v, face: turned ? -s.face : s.face, side: s.side ? (turned ? -s.side : s.side) : 0, prio: !!s.prio, kind: s.kind };
  });
}
/** where you can walk in car k: [u0, u1, v0, v1] rectangles */
export function walkOf(k, cars) {
  const car = cars[k], L = LAYOUT[carPart(k, cars)], turned = carTurned(k, cars), zf = zOfFront(car);
  return L.walk.map(([z0, z1, x0, x1]) => (turned ? [z0 + zf, z1 + zf, -x1, -x0] : [zf - z1, zf - z0, x0, x1]));
}
/** where people stand in car k, by the doors: [u, v] */
export function standOf(k, cars) {
  const car = cars[k], L = LAYOUT[carPart(k, cars)], turned = carTurned(k, cars), zf = zOfFront(car);
  return L.stand.map(([x, z]) => (turned ? [z + zf, -x] : [zf - z, x]));
}
export const screensOf = (k, cars) => LAYOUT[carPart(k, cars)].screens;
export { LAYOUT };
