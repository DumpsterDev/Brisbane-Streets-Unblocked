// Explicit diagnostic controls. Ordinary visits never create these controls.
// A pause still renders; these modes let the memory benchmark separate simulation from drawing.
export function createMemoryLab(search = '') {
  if (new URLSearchParams(search).get('memlab') !== '1') return null;
  const modes = new Set(['normal', 'idle', 'render', 'simulation', 'present']);
  let mode = 'normal', advances = 0, steps = 0, renders = 0;
  return {
    get mode() { return mode; },
    setMode(next) {
      if (!modes.has(next)) throw new Error('Unknown memory-lab mode: ' + next);
      mode = next; advances = steps = renders = 0;
      return mode;
    },
    advance() { advances++; }, step() { steps++; }, render() { renders++; },
    stats() { return { mode, advances, steps, renders }; },
  };
}
