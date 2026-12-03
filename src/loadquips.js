// The lines on the title screen while Brisbane loads (src/launch.js): fun, local, rotating every couple of seconds,
// instead of the technical stage names ("Warming up the shaders…"), which still drive the loading bar underneath.
// No real brands or team names (the game's parody rule: data/parody_brands.json).
export const QUIPS = [
  'Shooing bin chickens off the bitumen…',
  'Topping up the e-scooters…',
  'Teaching the magpies to swoop…',
  'Cranking the humidity to 98%…',
  'Parking the CityCats…',
  'Switching on the Story Bridge lights…',
  'Telling the tradies it’s smoko…',
  'Hiding the speed cameras…',
  'Rounding up the eshays in the Valley…',
  'Watering the jacarandas…',
  'Booking the 4 pm afternoon storm…',
  'Sweeping jacaranda petals off Queen Street…',
  'Spinning the Wheel of Brisbane…',
  'Winding the City Hall clock…',
  'Jamming up the Riverside Expressway…',
  'Hiding the cane toads…',
  'Counting the cranes on the skyline…',
  'Loading the local gossip…',
  'Stirring the kebab shop’s garlic sauce…',
  'Waking up the bus drivers…',
  'Polishing the thongs…',
  'Arguing about the best pie in town…',
  'Untangling the one-way streets…',
  'Putting the “hey” on the end of sentences…',
  'Convincing the ibis to wear a jersey…',
  'Rehearsing “yeah nah” with the locals…',
  'Turning the sun up to “too hot”…',
  'Taking the long way around the Botanic Gardens…',
];

/** a shuffled endless sequence (no line twice in a row; every line before any repeats) */
export function quipCycle(rand = Math.random) {
  let bag = [], last = '';
  return () => {
    if (!bag.length) {
      bag = QUIPS.slice();
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
      if (bag[bag.length - 1] === last) bag.unshift(bag.pop());
    }
    return (last = bag.pop());
  };
}
