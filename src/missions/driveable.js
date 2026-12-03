// A mission vehicle when the game does not pass ctx.spawnDriveable (Route 199's bus): the game's vehicle mesh,
// parked where the mission asks and handed to crime.js as an abandoned car, so E gets in and the tow truck clears it
// later. It stands on its real footprint (vehicle-contact.js addVehicleCollider), like every other car at rest. It
// used to get an axis-aligned box 10 % smaller than the model, with length and width swapped past
// |sin(heading)| > 0.7: at a diagonal heading people and cars went into the body, and were stopped on empty road
// beside it.
//   ctx: { scene, crime (crime.S.abandoned), makeVehicleMesh(type, colour), world: { col } }
import { addVehicleCollider } from '../vehicle-contact.js';

export function spawnMissionVehicle(ctx, type, x, z, heading) {
  const crime = ctx.crime, mk = ctx.makeVehicleMesh, col = ctx.world && ctx.world.col;
  if (!crime || !crime.S || !crime.S.abandoned || !mk) return null;
  const mesh = mk(type, type === 'bus' ? 0xf4f4f4 : 0xdddddd);
  const len = (mesh.userData && mesh.userData.len) || (type === 'bus' ? 12 : 4.6), wid = (mesh.userData && mesh.userData.wid) || (type === 'bus' ? 2.5 : 1.8);
  mesh.position.set(x, 0, z); mesh.rotation.y = heading; ctx.scene.add(mesh);
  const car = { mesh, len, wid, type, x, z, heading, v: 0, steer: 0, police: /police/.test(type), box: null, t: 0, maxV: type === 'bus' ? 17 : undefined };
  car.box = addVehicleCollider(col, car);
  crime.S.abandoned.push(car);
  return car;
}
