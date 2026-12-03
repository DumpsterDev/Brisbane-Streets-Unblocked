// One more go at a download that failed for a passing reason (the audit of 2026-11-10, 12b: "Load failed" on the
// Brisbane map was the top iPhone load error - 247 loads in a week, each a single fetch with no second try; the
// gameplay data and the knock records were the same). A dropped connection, a phone coming back from the lock screen,
// a 5xx / 429 from the host: waited out briefly and asked again. A 404, a malformed file or an abort is not retried:
// asking again cannot fix those.
//   retry(run, { tries, waits, label })      run() again while it throws a passing error -> its value, or the last error
//   fetchRetry(url, init, opts)              fetch that does the same (and treats 5xx / 429 as passing)
// No three.js, no DOM: Node tests load it (tools/test_fetchretry.mjs).

export const RETRY_WAITS = [600, 1800];   // ms before the 2nd and 3rd try

/** is this the kind of error another try can fix? (the browsers' network errors: Safari "Load failed", Chrome "Failed to
 *  fetch", Firefox "NetworkError when attempting to fetch resource"; our own "HTTP 5xx"; a timed-out or cut-off body) */
export function passing(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return false;
  if (err.passing === true) return true;
  const m = String(err.message || err);
  if (/HTTP (4\d\d)\b/.test(m) && !/HTTP (408|425|429)\b/.test(m)) return false;
  return err.name === 'TypeError' && /load failed|failed to fetch|networkerror|network error|network connection|fetch failed|terminated|cancelled|canceled/i.test(m)
    || /HTTP (5\d\d|408|425|429)\b/.test(m) || /timed out|connection (was )?lost|not whole|truncated/i.test(m);
}

const sleepMs = ms => new Promise(r => setTimeout(r, ms));

/** run() up to 1 + waits.length times; between tries the wait. onRetry(n, err) is told (a console line by default). */
export async function retry(run, { waits = RETRY_WAITS, label = '', isPassing = passing, sleep = sleepMs, onRetry = null } = {}) {
  let last = null;
  for (let n = 0; n <= waits.length; n++) {
    if (n) await sleep(waits[n - 1]);
    try { return await run(n); }
    catch (e) {
      last = e;
      if (n >= waits.length || !isPassing(e)) throw e;
      if (onRetry) onRetry(n + 1, e); else console.warn(`[retry] ${label || 'load'}: ${e?.message || e} - trying again (${n + 1}/${waits.length})`);
    }
  }
  throw last;
}

/** fetch with the retry. A 5xx / 408 / 429 answer counts as a passing failure while tries remain; the last answer is
 *  returned as it is (the caller's own r.ok check then speaks). The second and third tries skip the HTTP cache unless the
 *  caller chose a cache mode. */
export function fetchRetry(input, init = undefined, { fetchImpl = (...a) => globalThis.fetch(...a), waits = RETRY_WAITS, ...rest } = {}) {
  return retry(async n => {
    const r = await fetchImpl(input, n && !init?.cache ? { ...(init || {}), cache: 'reload' } : init);
    if (n < waits.length && (r.status >= 500 || r.status === 408 || r.status === 429)) { const e = new Error(`HTTP ${r.status}`); e.passing = true; throw e; }
    return r;
  }, { waits, label: typeof input === 'string' ? input.split('?')[0] : String(input?.href || input?.url || 'fetch').split('?')[0], ...rest });
}
