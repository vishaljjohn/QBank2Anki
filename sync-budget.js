// QBank2Anki — shared budget for chrome.storage.sync writes
//
// Chrome lets the whole extension make 1,800 sync writes an hour and 120 a minute
// (MAX_WRITE_OPERATIONS_PER_HOUR / _PER_MINUTE). Once either runs out, EVERY sync
// write fails until it refills, including saving settings in the popup.
//
// Background syncing (highlights, strike-outs) asks here before each write. The
// times of recent writes are kept in chrome.storage.local, which every tab shares
// (and which has no write limits), so all tabs together stay under BUDGET_HOUR /
// BUDGET_MINUTE. That leaves plenty of room for settings you change by hand.
//
//   const wait = await QB2ASyncBudget.reserve(n);   // n = set()/remove() calls about to be made
//   wait === 0 → go ahead (already counted); otherwise try again in `wait` ms
(() => {
  if (globalThis.QB2ASyncBudget) return;   // loaded by more than one content-script entry

  const KEY = 'qb2aSyncWrites';
  const HOUR = 60 * 60 * 1000, MINUTE = 60 * 1000;
  const BUDGET_HOUR = 900;     // half of Chrome's 1,800
  const BUDGET_MINUTE = 40;    // a third of Chrome's 120

  const local = () => { try { return chrome.runtime?.id ? chrome.storage.local : null; } catch (_) { return null; } };

  async function reserveNow(n) {
    const st = local();
    if (!st) return MINUTE;
    const now = Date.now();
    const got = await st.get(KEY);
    const times = (Array.isArray(got[KEY]) ? got[KEY] : []).filter((t) => now - t < HOUR).sort((a, b) => a - b);
    const lastMin = times.filter((t) => now - t < MINUTE);
    let wait = 0;
    if (times.length + n > BUDGET_HOUR)   wait = Math.max(wait, times[times.length + n - BUDGET_HOUR - 1] + HOUR - now);
    if (lastMin.length + n > BUDGET_MINUTE) wait = Math.max(wait, lastMin[lastMin.length + n - BUDGET_MINUTE - 1] + MINUTE - now);
    if (wait > 0) return Math.max(1000, wait + 500);
    for (let i = 0; i < n; i++) times.push(now);
    await st.set({ [KEY]: times });
    return 0;
  }

  // One tab at a time (Web Locks are shared by the site's tabs), so two tabs can't
  // both take the last slot.
  function reserve(n = 1) {
    const go = () => reserveNow(n).catch(() => MINUTE);
    return navigator.locks ? navigator.locks.request('qb2a-sync-budget', go) : go();
  }

  globalThis.QB2ASyncBudget = { reserve };
})();
