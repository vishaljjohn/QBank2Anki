// QBank2Anki — QBankly highlight sync (through Chrome sync only)
//
// QBankly's "Quick Highlight" keeps highlights in this browser only (IndexedDB
// "qbankly-highlights", store "highlights"), so a highlight made on one computer
// is missing on the others. This script copies that store between your computers
// through chrome.storage.sync — the same way strike-outs sync. QBankly itself is
// left alone: nothing is sent to QBankly's server and none of its code is changed;
// the script only reads and writes the browser's own copy of QBankly's highlights.
//
// Runs at document_start, so highlights from your other computers are already in
// the browser database when QBankly first reads it. Highlights that arrive while a
// page is open show on questions you open afterwards (or after a refresh), because
// QBankly reads each question's highlights once per page load.
//
// Merge (three-way, per highlight): chrome.storage.local "qbhBase" remembers each
// highlight as it was when this computer last agreed with sync. Comparing the
// browser copy (L), the synced copy (R) and that base (B) tells who changed what:
//   L only, B unset        → made here: send it
//   R only, B unset        → made elsewhere: add it here
//   L = B, R differs       → changed elsewhere (colour): take R
//   R = B, L differs       → changed here: send L
//   B set, L gone          → deleted here: send a deletion
//   R is a deletion        → deleted elsewhere: delete here (unless changed here since)
// The base also remembers deletions ("-") while sync holds them, so a deletion that
// another computer's simultaneous write wiped from sync is sent again, not undone.
//
// Chrome sync is small (100 KB for everything, 8 KB per item), so each highlight is
// a short array in one of HL_BUCKETS items "qbh:<n>":
//   { o: [owner ids], r: { "<id without local->": [ownerIdx, target, color, occurrence,
//                                                   scope, text, createdAt − id time?] | deletedMinute } }
// using QBankly's own formats: target "question:<qbank>:<q>" → "q<qbank>:<q>",
// rangeString {"occurrence":n,"scope":"…"} → n, scope (occurrence -1: scope holds the
// raw rangeString). Highlights get at most HL_MAX_BYTES, and only what strike-outs and
// settings leave free; past that, the oldest stay only on the computer that made them.

(function () {
  'use strict';
  if (window.top !== window) return;

  const LOG        = (...a) => console.log('[QB2A-highlights]', ...a);
  const DB_NAME    = 'qbankly-highlights';
  const STORE      = 'highlights';
  const PREFIX     = 'qbh:';
  const BASE_KEY   = 'qbhBase';
  const HL_BUCKETS = 12;                    // + strike-outs' 450 items + settings stays under Chrome's 512 items
  const HL_MAX_BYTES   = 50 * 1024;         // strike-outs keep ~40 KB (4,000 questions), settings the rest
  const ITEM_MAX       = 8192 - 64;         // Chrome's per-item limit, with a margin
  const SYNC_TOTAL     = 102400;            // chrome.storage.sync QUOTA_BYTES
  const TOMB_KEEP_MIN  = 365 * 24 * 60;     // deletions are remembered for a year (a few bytes each)
  const FAIL_WAIT_MS   = 60 * 1000;         // a failed write (Chrome's write limits, offline): wait before retrying
  const HOUR_WAIT_MS   = 15 * 60 * 1000;    // ...longer when it's Chrome's hourly write quota (1,800/hour, shared by the whole extension)
  const MIN_WRITE_GAP_MS = 30 * 1000;       // at most one sync write burst per 30 s across all tabs (keeps well under that quota)
  const LAST_WRITE_KEY = 'qbhLastWrite';
  const POLL_MS        = 4000;              // look for highlights made / changed here
  const WRITE_DELAY_MS = 1500;
  const EPOCH  = Date.UTC(2024, 0, 1);
  const COLORS = ['YELLOW', 'PINK', 'GREEN', 'BLUE', 'PURPLE'];
  const SCOPES = ['QUESTION', 'EXPLANATION'];
  const DEFAULTS = { highlightSync: true };

  const alive = () => { try { return !!chrome.runtime?.id; } catch (_) { return false; } };
  let on = false;               // until the setting has loaded
  let timer = null;
  let pollTimer = null;
  let lastLocalSig = null;      // the browser copy as of the last pass / look
  let fullNoted = false;
  let failedUntil = 0;          // no new passes before this after a failure
  let deferUntil = 0;           // a write is waiting for its turn: no pass before this
  const DELETED = '-';          // in the base: this computer knows the highlight is deleted

  // ── Encoding ──────────────────────────────────────────────────────────────
  const keyOf  = (id) => String(id).replace(/^local-/, '');
  const idOf   = (key) => 'local-' + key;
  const idTime = (key) => { const n = parseInt(key, 10); return Number.isFinite(n) && n > 1e12 ? n : null; };
  const nowMin = () => Math.floor((Date.now() - EPOCH) / 60000);

  function packTarget(t) {
    const m = /^(question|doc):(\d+):(\d+)$/.exec(String(t));
    return m ? (m[1] === 'question' ? 'q' : 'd') + m[2] + ':' + m[3] : '!' + t;
  }
  function unpackTarget(t) {
    if (t[0] === '!') return t.slice(1);
    const m = /^([qd])(\d+):(\d+)$/.exec(t);
    return m ? (m[1] === 'q' ? 'question:' : 'doc:') + m[2] + ':' + m[3] : t;
  }

  // A browser record → [owner, target, color, occurrence, scope, text, created?]
  // (owner as the id itself here; buckets swap it for an index into their owner list)
  function pack(rec) {
    const key = keyOf(rec.id);
    let occ = -1, scope = String(rec.rangeString ?? '');
    try {
      const r = JSON.parse(rec.rangeString || 'null');
      const ks = r && typeof r === 'object' ? Object.keys(r) : [];
      if (ks.length === 2 && ks[0] === 'occurrence' && ks[1] === 'scope' &&
          Number.isInteger(r.occurrence) && r.occurrence >= 0 && typeof r.scope === 'string') {
        occ = r.occurrence;
        scope = SCOPES.includes(r.scope) ? SCOPES.indexOf(r.scope) : r.scope;
      }
    } catch (_) { /* not JSON: kept as is */ }
    const color = COLORS.includes(rec.color) ? COLORS.indexOf(rec.color) : String(rec.color ?? '');
    const arr = [String(rec.owner), packTarget(rec.target), color, occ, scope, String(rec.highlightedText ?? '')];
    const t0 = idTime(key);
    if (t0 == null) arr.push(['t', Number(rec.createdAt) || 0]);
    else if (Number.isFinite(rec.createdAt) && rec.createdAt !== t0) arr.push(rec.createdAt - t0);
    return arr;
  }
  function unpack(key, arr) {
    const [owner, target, color, occ, scope, text, extra] = arr;
    const t0 = idTime(key);
    let createdAt = t0 ?? 0;
    if (Array.isArray(extra)) createdAt = extra[1];
    else if (typeof extra === 'number') createdAt = (t0 ?? 0) + extra;
    const rangeString = occ === -1 ? String(scope)
      : JSON.stringify({ occurrence: occ, scope: typeof scope === 'number' ? SCOPES[scope] : scope });
    return {
      id: idOf(key), owner, target: unpackTarget(String(target)),
      highlightedText: text, color: typeof color === 'number' ? COLORS[color] : color,
      rangeString, createdAt,
    };
  }
  const sigOf = (arr) => JSON.stringify(arr);
  const createdOf = (key, arr) => { const x = arr[6]; return Array.isArray(x) ? x[1] : (idTime(key) ?? 0) + (typeof x === 'number' ? x : 0); };

  // ── The browser database (QBankly's own schema) ───────────────────────────
  function openDb(create) {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        if (!create) { r.transaction.abort(); return; }
        // The same store and index QBankly makes, so QBankly opens it as its own
        r.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('byTarget', ['owner', 'target']);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function dbExists() {
    try { return (await indexedDB.databases()).some((d) => d.name === DB_NAME); }
    catch (_) { return true; }   // can't tell: openDb(false) won't create it anyway
  }
  function readAll(db) {
    return new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains(STORE)) { resolve([]); return; }
      const q = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      q.onsuccess = () => resolve(q.result || []);
      q.onerror = () => reject(q.error);
    });
  }
  function writeAll(db, puts, dels) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      const s = t.objectStore(STORE);
      puts.forEach((r) => s.put(r));
      dels.forEach((id) => s.delete(id));
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  async function localRecords() {
    if (!(await dbExists())) return { db: null, recs: [] };
    let db;
    try { db = await openDb(false); } catch (_) { return { db: null, recs: [] }; }
    try { return { db, recs: (await readAll(db)).filter((r) => r && r.id != null) }; }
    catch (e) { db.close(); throw e; }
  }

  // ── Chrome sync ───────────────────────────────────────────────────────────
  const syncArea  = () => { try { return alive() ? chrome.storage.sync : null; } catch (_) { return null; } };
  const localArea = () => { try { return alive() ? chrome.storage.local : null; } catch (_) { return null; } };

  // Every synced highlight: key → { arr } (owner as the id) | { dead: minute }
  function readRemote(all) {
    const out = new Map();
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith(PREFIX) || !v || typeof v !== 'object') continue;
      const owners = Array.isArray(v.o) ? v.o : [];
      for (const [key, e] of Object.entries(v.r || {})) {
        if (typeof e === 'number') out.set(key, { dead: e });
        else if (Array.isArray(e)) out.set(key, { arr: [String(owners[e[0]] ?? ''), ...e.slice(1)] });
      }
    }
    return out;
  }

  const enc = new TextEncoder();
  const bytes = (str) => enc.encode(str).length;
  // FNV-1a plus a final mix (MurmurHash3's fmix32), so similar ids — same timestamp
  // prefix, same ending — spread evenly over the items
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    return h >>> 0;
  }
  const bucketOf = (key) => PREFIX + (hash(key) % HL_BUCKETS);

  // The synced set → bucket items within the byte budget: deletions first (a few
  // bytes each), then the newest highlights. `left` counts those that didn't fit.
  function buildBuckets(remote, budget) {
    const live = [], dead = [];
    for (const [key, e] of remote) (e.dead != null ? dead : live).push([key, e]);
    live.sort((a, b) => createdOf(b[0], b[1].arr) - createdOf(a[0], a[1].arr));
    const buckets = new Map();
    const size = (b) => bytes(b.key) + bytes(JSON.stringify({ o: b.o, r: b.r }));   // Chrome counts UTF-8 bytes
    const bucket = (key) => {
      const k = bucketOf(key);
      if (!buckets.has(k)) buckets.set(k, { key: k, o: [], r: {} });
      return buckets.get(k);
    };
    for (const [key, e] of dead) bucket(key).r[key] = e.dead;
    let total = 0, left = 0;
    for (const b of buckets.values()) total += size(b);
    for (const [key, e] of live) {
      const fresh = !buckets.has(bucketOf(key));
      const b = bucket(key);
      const before = fresh ? 0 : size(b);   // a new item's own wrapper counts too
      let oi = b.o.indexOf(e.arr[0]);
      const newOwner = oi < 0;
      if (newOwner) { b.o.push(e.arr[0]); oi = b.o.length - 1; }
      b.r[key] = [oi, ...e.arr.slice(1)];
      const after = size(b);
      if (after > ITEM_MAX || total + after - before > budget) {
        delete b.r[key];
        if (newOwner) b.o.pop();
        if (fresh) buckets.delete(b.key);
        left++;
        continue;
      }
      total += after - before;
    }
    const items = {};
    for (const b of buckets.values()) if (Object.keys(b.r).length) items[b.key] = { o: b.o, r: b.r };
    return { items, left };
  }

  // ── One sync pass ─────────────────────────────────────────────────────────
  async function syncNow() {
    const sync = syncArea(), local = localArea();
    if (!on || !sync || !local) return;
    const [allSync, baseObj] = await Promise.all([sync.get(null), local.get([BASE_KEY, LAST_WRITE_KEY])]);
    const base = baseObj[BASE_KEY] || {};
    const lastWrite = Number(baseObj[LAST_WRITE_KEY]) || 0;
    const remote = readRemote(allSync);

    let { db, recs } = await localRecords();
    try {
      const L = new Map(recs.map((r) => [keyOf(r.id), { rec: r, arr: pack(r) }]));
      const keys = new Set([...L.keys(), ...remote.keys(), ...Object.keys(base)]);
      const puts = [], dels = [];
      const next = new Map(remote);       // what sync should hold
      const agreed = {};                  // the new base
      const minute = nowMin();

      for (const key of keys) {
        const l = L.get(key), r = remote.get(key), b = base[key];
        const ls = l && sigOf(l.arr);
        const rs = r && r.arr && sigOf(r.arr);
        if (l && !r) {                                          // made here (or sync lost it): send
          next.set(key, { arr: l.arr }); agreed[key] = ls;
        } else if (l && r.dead != null) {
          if (b && b !== DELETED && ls !== b) { next.set(key, { arr: l.arr }); agreed[key] = ls; }  // changed here since: keep
          else { dels.push(l.rec.id); agreed[key] = DELETED; }                                     // deleted elsewhere
        } else if (l && rs) {
          if (ls === rs)     agreed[key] = ls;
          else if (ls === b) { puts.push(unpack(key, r.arr)); agreed[key] = rs; } // changed elsewhere
          else               { next.set(key, { arr: l.arr }); agreed[key] = ls; } // changed here (wins a tie)
        } else if (!l && rs) {
          // deleted here — or deleted here earlier and another computer's write lost that
          if (b) { next.set(key, { dead: minute }); agreed[key] = DELETED; }
          else   { puts.push(unpack(key, r.arr)); agreed[key] = rs; }             // made elsewhere
        } else if (!l && r && r.dead != null) {
          agreed[key] = DELETED;                                                  // remember until sync forgets it
        }
        // gone here and nowhere in sync: nothing to remember
      }
      for (const [key, e] of next) if (e.dead != null && minute - e.dead > TOMB_KEEP_MIN) next.delete(key);

      // Browser database
      if (puts.length || dels.length) {
        if (!db && puts.length) db = await openDb(true);
        if (db) await writeAll(db, puts, dels);
        LOG(`from your other computers: ${puts.length} added/changed, ${dels.length} deleted`);
      }

      // Chrome sync: only the items that changed
      const others = Object.keys(allSync).filter((k) => !k.startsWith(PREFIX));
      let otherBytes = 0;
      try { otherBytes = others.length ? await sync.getBytesInUse(others) : 0; } catch (_) { /* assume none */ }
      const budget = Math.max(0, Math.min(HL_MAX_BYTES, SYNC_TOTAL - otherBytes - 2048));
      const { items, left } = buildBuckets(next, budget);
      const set = {}, remove = [];
      for (const [k, v] of Object.entries(items)) if (JSON.stringify(allSync[k]) !== JSON.stringify(v)) set[k] = v;
      for (const k of Object.keys(allSync)) if (k.startsWith(PREFIX) && !(k in items)) remove.push(k);
      // A highlight that didn't fit isn't agreed, so it's never taken for a deletion later
      for (const key of Object.keys(agreed)) {
        const e = items[bucketOf(key)]?.r[key];
        if (agreed[key] === DELETED ? e === undefined : !Array.isArray(e)) delete agreed[key];
      }
      if (Object.keys(set).length || remove.length) {
        // Rate limit: too soon after the last write (from any tab) → send it later.
        // Incoming changes are already in the browser database; the base isn't
        // updated, so the next pass still sees these as unsent.
        let wait = lastWrite + MIN_WRITE_GAP_MS - Date.now();
        if (wait <= 0 && globalThis.QB2ASyncBudget) {
          wait = await QB2ASyncBudget.reserve((Object.keys(set).length ? 1 : 0) + (remove.length ? 1 : 0));
        }
        if (wait > 0) { deferUntil = Date.now() + wait; schedule(wait); return; }
        await local.set({ [LAST_WRITE_KEY]: Date.now() });
      }
      if (Object.keys(set).length) await sync.set(set);
      if (remove.length) await sync.remove(remove);
      // Another computer may have written the same item at the same moment, and the
      // later write wins the whole item. Read back what was written: for highlights in
      // an item that isn't ours any more, keep the old base, so the next pass sees our
      // change as still unsent (instead of taking the other copy for a newer one).
      const wrote = Object.keys(set);
      if (wrote.length) {
        const back = await sync.get(wrote);
        const lost = wrote.filter((k) => JSON.stringify(back[k]) !== JSON.stringify(set[k]));
        if (lost.length) {
          for (const key of Object.keys(agreed)) if (lost.includes(bucketOf(key))) {
            if (key in base) agreed[key] = base[key]; else delete agreed[key];
          }
          schedule();
        }
      }
      await local.set({ [BASE_KEY]: agreed });
      if (left && !fullNoted) {
        fullNoted = true;
        LOG(`Chrome sync is full: the ${left} oldest highlight(s) stay only on the computer that made them`);
      }
      lastLocalSig = signature(recs, puts, dels);
    } finally {
      db?.close();
    }
  }

  // The browser copy as a string, to notice changes made here cheaply
  function signature(recs, puts = [], dels = []) {
    const m = new Map(recs.map((r) => [String(r.id), sigOf(pack(r))]));
    dels.forEach((id) => m.delete(String(id)));
    puts.forEach((r) => m.set(String(r.id), sigOf(pack(r))));
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((e) => e.join('=')).join('|');
  }

  // One pass at a time across every QBankly tab (Web Locks are shared by the site's tabs)
  let running = null;
  function sync() {
    if (running) { schedule(); return running; }   // something may have changed mid-pass: look again after
    if (Date.now() < failedUntil) { schedule(failedUntil - Date.now()); return Promise.resolve(); }
    const go = () => syncNow().then(() => { failedUntil = 0; }, (e) => {
      const msg = String(e?.message || e);
      const wait = /PER_HOUR/.test(msg) ? HOUR_WAIT_MS : FAIL_WAIT_MS;
      LOG(`sync failed, trying again in ${Math.round(wait / 60000)} min:`, msg);
      failedUntil = Date.now() + wait;
      schedule(wait);
    });
    running = Promise.resolve(navigator.locks ? navigator.locks.request('qb2a-highlight-sync', go) : go())
      .finally(() => { running = null; });
    return running;
  }
  function schedule(ms = WRITE_DELAY_MS) {
    // Polling and other tabs' changes mustn't cut a rate-limit wait short
    ms = Math.max(ms, deferUntil - Date.now());
    clearTimeout(timer);
    timer = setTimeout(sync, ms);
  }

  // QBankly writes highlights made / recoloured / deleted here straight to the
  // browser database, so look every few seconds while the page is in front.
  async function poll() {
    if (!on || !alive() || running || Date.now() < failedUntil) return;
    try {
      const { db, recs } = await localRecords();
      db?.close();
      const sig = signature(recs);
      if (lastLocalSig !== null && sig !== lastLocalSig) schedule();
    } catch (_) { /* next time */ }
  }

  function onVisibility() { document.visibilityState === 'visible' ? sync() : poll(); }
  function tick() { if (document.visibilityState === 'visible') poll(); }
  function start() {
    if (pollTimer) return;
    sync();
    pollTimer = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', poll);
  }
  function stop() {
    clearInterval(pollTimer); pollTimer = null;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', poll);
  }

  // ── Settings, and changes from your other computers ───────────────────────
  try {
    chrome.storage.local.get(DEFAULTS, (s) => {   // settings live in local (background.js copies them to sync)
      if (!alive() || !s) return;
      on = !!s.highlightSync;
      if (on) start();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (!alive()) { stop(); return; }
      if (area === 'local' && 'highlightSync' in changes) {
        on = changes.highlightSync.newValue ?? DEFAULTS.highlightSync;
        on ? start() : stop();
      }
      if (area !== 'sync') return;
      if (on && Object.keys(changes).some((k) => k.startsWith(PREFIX))) schedule(300);
    });
  } catch (e) { LOG('storage unavailable:', e.message); }
})();
