// Ask for the game's context only. A separate capability probe can consume a
// scarce context slot even after loseContext(), while the driver tears it down.
//
// A context that is dead on arrival (the audit of 2026-11-10, 12c: 108 phone loads a week ended at "null is not an
// object (evaluating context.getContextAttributes...)" or "WebGL 2 context unavailable", and 57% of the players who met
// it never got in). On iOS that is usually the graphics process still coming back after the last page was closed for
// memory: the browser hands over a context that is already lost, or none. A lost context stays lost on its canvas, so:
//   1. once, at once: a fresh copy of the canvas in its place and the context asked for again;
//   2. on a phone, if that fails too: one automatic reload after a short wait (the boot supervisor's retryOnce, index.html:
//      once per tab in ten minutes, so never a loop), with "Trying again" on the screen meanwhile;
//   3. otherwise the failure as before - on a computer the message says to turn on hardware acceleration.
// The renderer's canvas is renderer.domElement: the caller must use that, not the element it passed in.

function contextOf(canvas, powerPreference) {
  const options = { alpha: false, depth: true, stencil: false, antialias: true,
    premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference };
  let context = canvas.getContext('webgl2', options);
  // Some drivers reject multisampling/high-performance selection but can
  // still run the same game with a cheaper default context. Retry only null
  // creation, never a successfully allocated/lost context or renderer error.
  if (!context) context = canvas.getContext('webgl2', { ...options, antialias: false, powerPreference: 'default' });
  return context;
}
/** a context the browser handed over already lost (three.js would throw on its null attributes) */
export const deadOnArrival = context => !!context && ((typeof context.isContextLost === 'function' && context.isContextLost()) || (typeof context.getContextAttributes === 'function' && context.getContextAttributes() === null));

/** a fresh copy of the canvas in the page, in the old one's place (same id, classes and size) */
function freshCanvas(canvas) {
  if (typeof canvas.cloneNode !== 'function') return canvas;     // (not a page's element: nothing to swap)
  const next = canvas.cloneNode(false);
  if (canvas.parentNode) canvas.parentNode.replaceChild(next, canvas);
  return next;
}

export function startRenderer(THREE, canvas, powerPreference, boot, { phone = false } = {}) {
  let context, retried = false;
  try {
    context = contextOf(canvas, powerPreference);
    if (!context || deadOnArrival(context)) {
      retried = true;
      try { console.warn(`[renderer] the graphics context was ${context ? 'lost on arrival' : 'refused'}: asking again on a fresh canvas`); } catch { /* */ }
      canvas = freshCanvas(canvas);
      context = contextOf(canvas, powerPreference);
    }
    if (!context || deadOnArrival(context)) {
      const error = new Error(context ? 'WebGL 2 context lost on arrival' : 'WebGL 2 context unavailable');
      // a phone: one reload after a short wait before giving up (the load stops here either way)
      if (phone && boot?.retryOnce?.('graphics', 1500)) { error.retrying = true; throw error; }
      boot?.fail('starting the graphics', error, { kind: context ? 'renderer' : 'webgl' });
      throw error;
    }
    const renderer = new THREE.WebGLRenderer({ canvas, context });
    if (retried && boot) boot.graphicsRetried = true;
    return renderer;
  } catch (error) {
    if (!error.retrying) boot?.fail('starting the graphics', error, { kind: 'renderer' });
    throw error;
  }
}
