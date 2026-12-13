// QBank2Anki — QBankly strike-out memory
// QBankly forgets which answer choices you struck out while taking a test, so they
// are gone when you review it. This script remembers them:
//   • answering — whenever the struck-out choices of the current question change,
//                 they are saved (chrome.storage.local, one key per Question Id)
//   • reviewing — saved strike-outs are drawn back onto the choices, both on the
//                 question page ("Review in test mode") and on the Examination
//                 Report's expanded Question Review cards. Clicking a choice there
//                 strikes it out / restores it (and saves that).
// QBankly's own strike state is never changed: in review we only add our own
// attributes (and CSS keyed on them).
//
// QBankly's markup isn't documented, so choices and strikes are found by shape:
//   choices — a group of radio inputs (the classic table layout), or else a run of
//             "A." / "B." / "C." labels (the card layouts and the report)
//   struck  — line-through text, an <s>/<del>/<strike>, or a strike/cross/eliminate class

(function () {
  'use strict';

  const LOG         = (...a) => console.log('[QB2A-strike]', ...a);
  const KEY         = (qid) => 'qb2aStrike:' + qid;
  // Attributes, not classes: QBankly's re-renders reset className
  const STRUCK_ATTR   = 'data-qb2a-struck';     // we draw this choice struck out
  const UNSTRUCK_ATTR = 'data-qb2a-unstruck';   // QBankly shows it struck, but you restored it
  const CHOICE_ATTR   = 'data-qb2a-choice';     // a choice that can be clicked in review
  const STRUCK_SEL    = '[' + STRUCK_ATTR + ']';
  const UNSTRUCK_SEL  = '[' + UNSTRUCK_ATTR + ']';
  const CHOICE_SEL    = '[' + CHOICE_ATTR + ']';
  const MARKS_SEL     = [STRUCK_SEL, UNSTRUCK_SEL, CHOICE_SEL].join(', ');
  const STYLE_ID    = 'qb2a-strike-style';
  const BADGE_ID    = 'qb2a-strike-badge';
  const BADGE_MS    = 4000;                 // how long the status note stays up after it changes
  const QID_RE      = /(?:QId|Question[\s ]+Id(?:entifier)?)[\s ]*:?[\s ]*(\d+)/i;
  const LETTER_RE   = /^\(?([A-J])[.)](?:\s|$)/;
  const STRIKE_CLS_RE  = /strike|struck|cross|eliminat|line-?through/i;
  const DAY_MS         = 24 * 60 * 60 * 1000;
  const NEW_ATTEMPT_MS = DAY_MS / 2;     // entries saved without a test id: older = earlier attempt
  const PRUNED_KEY     = 'qb2aStrikePruned';
  const TIP = 'Click to strike out / restore this choice';
  const DIALOG_SEL = '[role="dialog"], [aria-modal="true"]';
  // Things inside a choice that do their own thing when clicked
  const ACTIVE_SEL = 'a[href], button:not(:disabled), input:not(:disabled), select, textarea, ' +
                     '[role=button]:not([aria-disabled="true"]), img, video, audio';

  // Settings (options page; the popup has the on/off switch). Applied live.
  //   strikeEnabled  — the whole feature
  //   strikeRestore  — put strikes back when you return to a question mid-test
  //   strikeReview   — draw saved strikes when reviewing
  //   strikeClick    — click a choice in review to strike / restore it
  //   strikeNote     — the status note in the corner
  //   strikeStyle    — how we draw a strike: 'fade' | 'line' | 'red'
  //   strikeKeepDays — delete strike-outs untouched this long (0 = keep forever)
  //   strikeSync     — share them with your other computers through Chrome sync
  const OPT_DEFAULTS = {
    strikeEnabled: true, strikeRestore: true, strikeReview: true, strikeClick: true,
    strikeNote: true, strikeStyle: 'fade', strikeKeepDays: 365, strikeSync: true,
  };
  let opts = null;   // null until the stored settings have loaded: do nothing before that

  LOG('Loaded —', location.href);

  const alive = Q2A.alive;
  const norm  = (s) => (s || '').replace(/\s+/g, ' ').trim();

  // ── State ─────────────────────────────────────────────────────────────────
  const saved    = new Map();   // qid → { choices: [{ letter }], t, test } | null (none saved)
  const loading  = new Set();   // qids being read from storage
  const lastSite = new Map();   // 'qid|mode' → 'A,C' — QBankly's own strikes last seen while on
                                // screen; answering and review apart, so switching counts as a first look
  const fresh    = new Set();   // qids already checked for an earlier attempt this page load
  let pending    = null;        // scheduled update()
  let badgeTimer = null;
  let press      = null;        // { row, x, y, t } — pointer pressed on a choice in review

  // The test being taken / reviewed: /test?id=… (resume and "Review in test mode"
  // links use the same id). Null elsewhere, e.g. on the report.
  const testId = () => (location.pathname === '/test' && new URLSearchParams(location.search).get('id')) || null;

  // ── Storage ───────────────────────────────────────────────────────────────
  // Each question's strike-outs live in chrome.storage.local (qb2aStrike:<qid>) as
  //   { choices: [{ letter }], t, test }      t: when last changed (ms)
  // An entry with no choices is kept too (a "tombstone"): it records WHEN you
  // restored the last one, so an older copy from your other computer can't bring it back.
  //
  // With strikeSync on, a compact copy goes to chrome.storage.sync for your other
  // computers, holding up to SYNC_CAP questions. Chrome sync is small (100 KB in
  // all, 512 items, ~120 writes a minute), so each question is a fixed 9-character
  // record in one of 450 items "qbs:<qid mod 450>":
  //   qid ÷ 450 (3 chars) · struck letters as bits (2) · minutes since 2024 (4)
  // in a URL-safe base-64 alphabet — 4,000 questions ≈ 40 KB (with the 450 keys), leaving room for highlight sync. All waiting changes
  // go out in one write. Past the cap (or Chrome's quota), the questions changed
  // longest ago leave sync; they stay on the computer that saved them.
  // When both copies differ, the newer wins (to the minute; a tie keeps this computer's).
  // "Clear saved strike-outs" (options page) records its time as qbsCleared in sync:
  // anything older is ignored everywhere.
  const SYNC_PREFIX   = 'qbs:';
  const SYNC_BUCKETS  = 450;
  const SYNC_CAP      = 4000;    // ~40 KB with the items' keys: highlight sync (qbankly-highlights.js) uses up to 50 KB of Chrome's 100 KB
  const SYNC_CAP_BYTES = SYNC_CAP * 9;   // past this many bytes in use there may be more than SYNC_CAP: count exactly
  const CLEARED_KEY   = 'qbsCleared';
  const SYNC_FLUSH_MS = 15000;   // batch strikes: Chrome allows the extension only 1,800 sync writes an hour
  const SYNC_EPOCH    = Date.UTC(2024, 0, 1);
  const SYNC_RETRY_MS = 60000;                 // a failed write (e.g. over Chrome's write rate) is tried again
  const SYNC_HOUR_RETRY_MS = 15 * 60000;       // ...later when it's the hourly quota
  const SYNC_MAX_QID  = 64 ** 3 * SYNC_BUCKETS;  // qid ÷ 450 must fit 3 characters; past that, this computer only
  const UPLOADED_KEY  = 'qbsUploaded';           // this computer's saved strike-outs have all been sent to sync
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let clearedAt = 0;
  const syncDirty = new Set();   // qids waiting to be written to sync
  let syncTimer = null;

  // chrome.storage.local, or null once the extension has been reloaded / updated
  // while this page is open (its chrome.storage is then gone, and every call throws).
  function store() {
    try { return alive() ? chrome.storage.local : null; } catch (_) { return null; }
  }
  // chrome.storage.sync, or null when syncing is off (or the extension was reloaded)
  function syncStore() {
    try { return alive() && opts?.strikeSync ? chrome.storage.sync : null; } catch (_) { return null; }
  }

  const bucketOf = (qid) => SYNC_PREFIX + ((parseInt(qid, 10) || 0) % SYNC_BUCKETS);
  const syncable = (qid) => { const n = parseInt(qid, 10); return n >= 0 && n < SYNC_MAX_QID; };
  const minuteOf = (t) => Math.floor((t - SYNC_EPOCH) / 60000);

  function b64(n, width) {
    let out = '';
    for (let i = 0; i < width; i++) { out = B64[n % 64] + out; n = Math.floor(n / 64); }
    return out;
  }
  function unb64(str) {
    let n = 0;
    for (const ch of str) { const v = B64.indexOf(ch); if (v < 0) return NaN; n = n * 64 + v; }
    return n;
  }

  // One sync item's string ⇄ Map(qid → entry)
  function parseBucket(key, str) {
    const out = new Map();
    const idx = parseInt(key.slice(SYNC_PREFIX.length), 10);
    if (typeof str !== 'string' || isNaN(idx)) return out;
    for (let i = 0; i + 9 <= str.length; i += 9) {
      const q = unb64(str.slice(i, i + 3)), mask = unb64(str.slice(i + 3, i + 5)), min = unb64(str.slice(i + 5, i + 9));
      if ([q, mask, min].some(isNaN)) continue;
      const letters = [];
      for (let b = 0; b < 10; b++) if (mask & (1 << b)) letters.push(String.fromCharCode(65 + b));
      out.set(String(q * SYNC_BUCKETS + idx), { choices: letters.map((letter) => ({ letter })), t: SYNC_EPOCH + min * 60000 + 59999, test: null });   // end of that minute: a strike made just after a "Clear" isn't mistaken for one from before it
    }
    return out;
  }
  function packBucket(map) {
    let str = '';
    for (const [qid, e] of map) {
      if (!syncable(qid)) continue;
      const mask = lettersOf(e).reduce((m, l) => m | (1 << (l.charCodeAt(0) - 65)), 0);
      str += b64(Math.floor(parseInt(qid, 10) / SYNC_BUCKETS), 3) + b64(mask, 2) + b64(Math.max(0, minuteOf(e.t)), 4);
    }
    return str;
  }

  const current = (e) => (e && e.t > clearedAt ? e : null);         // not wiped by "Clear"
  const newer   = (a, b) => (!a ? b : !b ? a : minuteOf(b.t) > minuteOf(a.t) ? b : a);  // ties: the first (local)

  function load(qid) {
    const st = store();
    if (!st || saved.has(qid) || loading.has(qid)) return;
    loading.add(qid);
    st.get(KEY(qid), (r) => {
      const local = current(r?.[KEY(qid)]);
      const done = (remote) => {
        loading.delete(qid);
        if (!alive()) return;
        const best = newer(local, current(remote));
        saved.set(qid, best);
        if (best && best !== local) store()?.set({ [KEY(qid)]: best });   // from your other computer
        else if (best && (!remote || minuteOf(remote.t) < minuteOf(best.t))) queueSync(qid);  // not synced yet
        schedule();
      };
      const ss = syncStore();
      if (!ss) return done(null);
      const key = bucketOf(qid);
      ss.get(key, (b) => done(parseBucket(key, b?.[key]).get(qid) || null));
    });
  }

  // letters: ['A', 'C']
  function save(qid, letters) {
    const entry = {
      choices: [...letters].sort().map((letter) => ({ letter })),
      t:       Date.now(),
      test:    testId() || saved.get(qid)?.test || null,
    };
    saved.set(qid, entry);
    const st = store();
    if (!st) return;
    st.set({ [KEY(qid)]: entry });
    queueSync(qid);
    LOG('Saved', qid, entry.choices.map((c) => c.letter).join(',') || '(none)');
  }

  function queueSync(qid) {
    if (!syncStore() || !syncable(qid)) return;
    syncDirty.add(qid);
    if (!syncTimer) syncTimer = setTimeout(flushSync, SYNC_FLUSH_MS);
  }

  // Write the waiting entries in one go, keeping any newer entry another computer
  // wrote meanwhile.
  function flushSync() {
    syncTimer = null;
    const ss = syncStore();
    const qids = [...syncDirty];
    syncDirty.clear();
    if (!ss || !qids.length) return;
    const keys = [...new Set(qids.map(bucketOf))];
    ss.get(keys, (r) => {
      const out = {};
      for (const key of keys) {
        const map = parseBucket(key, r?.[key]);
        let changed = false;
        for (const qid of qids) {
          if (bucketOf(qid) !== key) continue;
          const e = saved.get(qid), remote = map.get(qid);
          if (!e || (remote && minuteOf(remote.t) >= minuteOf(e.t) &&
              lettersOf(remote).join() === lettersOf(e).join())) continue;   // already there
          if (remote && minuteOf(remote.t) > minuteOf(e.t)) continue;           // other computer's is newer
          map.set(qid, e);
          changed = true;
        }
        if (changed) out[key] = packBucket(map);
      }
      // Past the cap → trim now, not just at the daily cleanup (bytes in use is a cheap check)
      writeSync(out, true, (ok) => {
        if (ok) syncStore()?.getBytesInUse(null, (b) => { if (b > SYNC_CAP_BYTES) trimSync(SYNC_CAP); });
      }, qids);
    });
  }

  // One set() call (Chrome counts calls, not items, against its write limits).
  // Over quota → trim to the cap and try once more; still failing (e.g. too many
  // writes this minute) → the questions in it are queued again in a minute.
  //   done(ok) — called once the write has gone through (or finally failed)
  //   qids — the questions in it, for that retry
  function writeSync(items, retry, done, qids = []) {
    const ss = syncStore();
    if (!ss || !Object.keys(items).length) { done?.(!!ss); return; }
    // Shared budget across tabs (sync-budget.js): over it → the same write, later
    const budget = globalThis.QB2ASyncBudget ? QB2ASyncBudget.reserve(1) : Promise.resolve(0);
    budget.then((wait) => {
      if (wait > 0) {
        LOG('Sync: write budget used up, waiting', Math.round(wait / 1000), 's');
        if (qids.length) setTimeout(() => qids.forEach(queueSync), wait);
        else setTimeout(() => writeSync(items, retry, done, qids), wait);
        return;
      }
      setNow();
    });
    const setNow = () => syncStore()?.set(items, () => {
      let err = null;
      try { err = chrome.runtime.lastError; } catch (_) { return; }
      if (!err) { done?.(true); return; }
      LOG('Sync write failed:', err.message);
      const rate = /MAX_WRITE_OPERATIONS/.test(err.message || '');
      if (retry && !rate) { trimSync(SYNC_CAP - 250, () => writeSync(items, false, done, qids)); return; }   // trimming only helps with size, not write limits
      if (qids.length) setTimeout(() => qids.forEach(queueSync), /PER_HOUR/.test(err.message || '') ? SYNC_HOUR_RETRY_MS : SYNC_RETRY_MS);
      done?.(false);
    });
  }

  // Keep at most `limit` questions in sync: the ones changed longest ago go.
  // The items losing entries are read again right before writing, and only those
  // entries are taken out, so a strike synced meanwhile isn't overwritten.
  function trimSync(limit, done) {
    const ss = syncStore();
    if (!ss) { done?.(false); return; }
    ss.get(null, (all) => {
      const every = [];
      for (const [k, v] of Object.entries(all || {})) {
        if (k.startsWith(SYNC_PREFIX)) for (const [qid, e] of parseBucket(k, v)) every.push({ k, qid, t: e.t });
      }
      if (every.length <= limit) { done?.(true); return; }
      every.sort((a, b) => a.t - b.t);
      const drop = new Map();   // item → Map(qid → t)
      for (const x of every.slice(0, every.length - limit)) {
        if (!drop.has(x.k)) drop.set(x.k, new Map());
        drop.get(x.k).set(x.qid, x.t);
      }
      syncStore()?.get([...drop.keys()], (fresh) => {
        const out = {};
        for (const [k, gone] of drop) {
          const map = parseBucket(k, fresh?.[k]);
          for (const [qid, t] of gone) if (map.get(qid)?.t === t) map.delete(qid);   // unchanged since
          out[k] = packBucket(map);
        }
        LOG('Sync: dropping', every.length - limit, 'oldest question(s) to stay under', limit);
        writeSync(out, false, done);
      });
    });
  }

  // Send everything this computer has saved to sync, merged with what's there
  // (newer wins), in one write. Once per computer, and again whenever sync is
  // switched back on — so questions you haven't opened since still reach your
  // other computers.
  function uploadAll(force = false) {
    const st = store();
    if (!st || !syncStore()) return;
    st.get(null, (local) => {
      if (!local || (!force && local[UPLOADED_KEY])) return;
      syncStore()?.get(null, (sync) => {
        if (!sync) return;
        const maps = new Map();
        const mapFor = (k) => { if (!maps.has(k)) maps.set(k, parseBucket(k, sync[k])); return maps.get(k); };
        const changed = new Set();
        for (const [key, e] of Object.entries(local)) {
          if (!key.startsWith(KEY(''))) continue;
          const qid = key.slice(KEY('').length);
          if (!syncable(qid) || !current(e)) continue;
          const k = bucketOf(qid), map = mapFor(k), remote = map.get(qid);
          if (remote && minuteOf(remote.t) >= minuteOf(e.t)) continue;
          map.set(qid, e);
          changed.add(k);
        }
        // Over the cap all together: the ones changed longest ago stay out of sync
        for (const k of Object.keys(sync)) if (k.startsWith(SYNC_PREFIX)) mapFor(k);
        const every = [];
        for (const [k, map] of maps) for (const [qid, e] of map) every.push({ k, qid, t: e.t });
        if (every.length > SYNC_CAP) {
          every.sort((a, b) => a.t - b.t);
          for (const x of every.slice(0, every.length - SYNC_CAP)) { maps.get(x.k).delete(x.qid); changed.add(x.k); }
        }
        const out = {};
        for (const k of changed) out[k] = packBucket(maps.get(k));
        LOG('Sync: uploading', changed.size, 'item(s) of saved strike-outs');
        writeSync(out, true, (ok) => { if (ok) store()?.set({ [UPLOADED_KEY]: Date.now() }); });
      });
    });
  }

  // A change from your other computer (or a "Clear" there)
  function onSyncChanged(changes) {
    let touched = false;
    if (CLEARED_KEY in changes) {
      clearedAt = changes[CLEARED_KEY].newValue || 0;
      for (const [qid, e] of saved) if (e && !current(e)) { saved.set(qid, null); touched = true; }
    }
    if (opts?.strikeSync) {
      for (const [k, ch] of Object.entries(changes)) {
        if (!k.startsWith(SYNC_PREFIX)) continue;
        const map = parseBucket(k, ch.newValue);
        for (const [qid, e] of saved) {
          if (bucketOf(qid) !== k) continue;
          const remote = current(map.get(qid));
          if (remote && (!e || minuteOf(remote.t) > minuteOf(e.t))) {
            saved.set(qid, remote);
            store()?.set({ [KEY(qid)]: remote });
            touched = true;
          }
        }
      }
    }
    if (touched) { lastSite.clear(); schedule(); }
  }

  const lettersOf = (entry) => (entry?.choices || []).map((c) => c.letter);

  // Strike-outs not touched for strikeKeepDays are dropped, so storage can't grow
  // forever (and entries older than a "Clear"). Runs at most once a day (the time of
  // the last run is kept in storage too), or straight away when the setting changes.
  function prune(force = false) {
    const days = Number(opts?.strikeKeepDays) || 0;
    store()?.get(PRUNED_KEY, (r) => {
      if (!force && Date.now() - (r?.[PRUNED_KEY] || 0) < DAY_MS) return;
      const now = Date.now();
      const tooOld = (t) => !t || t <= clearedAt || (days && now - t >= days * DAY_MS);
      const st = store();
      st?.get(null, (all) => {
        if (!all || !store()) return;
        const old = Object.keys(all).filter((k) => k.startsWith(KEY('')) && tooOld(all[k]?.t));
        if (old.length) st.remove(old);
        st.set({ [PRUNED_KEY]: now });
        LOG('Pruned', old.length, 'old strike-out entries');
      });
      syncStore()?.get(null, (all) => {
        const out = {};
        for (const k of Object.keys(all || {})) {
          if (!k.startsWith(SYNC_PREFIX)) continue;
          const map = parseBucket(k, all[k]);
          let changed = false;
          for (const [qid, e] of map) if (tooOld(e.t)) { map.delete(qid); changed = true; }
          if (changed) out[k] = packBucket(map);
        }
        writeSync(out, false, () => trimSync(SYNC_CAP));   // one after the other: the cap reads what this wrote
      });
    });
  }

  // Is this saved entry from an earlier attempt than the test being taken now?
  function fromEarlierAttempt(entry) {
    if (!lettersOf(entry).length) return false;
    const now = testId();
    if (entry.test && now) return entry.test !== now;
    return Date.now() - entry.t > NEW_ATTEMPT_MS;
  }

  // ── Finding the question(s) on the page ──────────────────────────────────
  // Returns [{ root, qid, review }]. On the report, each expanded card with a
  // "Q ID" row is its own question; elsewhere it's the one question on the page.
  function scopes() {
    const cards = [];
    for (const card of document.querySelectorAll('div.card')) {
      const qid = readCardQid(card);
      if (qid) cards.push({ root: card, qid, review: true });
    }
    if (cards.length) return cards;

    // The test page is the only other place with answer choices (My Notes and the
    // like can show a "Question Id" too, with nothing to strike out).
    // "Review in test mode" opens /test?id=…&mode=…; a test being taken has no mode.
    // Tutor mode shows the explanation right after you submit, which isReviewing() catches.
    if (location.pathname !== '/test') return [];
    const m = (document.body?.textContent || '').match(QID_RE);
    if (!m) return [];
    const reviewLink = new URLSearchParams(location.search).has('mode');
    return [{ root: document.body, qid: m[1], review: reviewLink || Q2A.isReviewing() }];
  }

  // Same "Q ID  4136" row qbankly-report.js reads
  function readCardQid(card) {
    const label = [...card.querySelectorAll('span')].find(
      (s) => s.children.length === 0 && /^Q\s*ID$/i.test(s.textContent.trim())
    );
    if (!label) return null;
    const m = label.parentElement.textContent.replace(label.textContent, '').trim().match(/^\d+$/);
    return m ? m[0] : null;
  }

  // ── Finding the answer choices ────────────────────────────────────────────
  // Returns [{ row, letter }] in A, B, C… order, or [].
  // QBankly keeps the same choice order for a question within a test, so the
  // letter is what identifies a choice between answering and reviewing.
  function findChoices(root) {
    return choicesFromRadios(root) || choicesFromLetters(root) || [];
  }

  // The biggest ancestor of `el` (inside root) that holds no other choice
  function rowOf(el, others, root) {
    let row = el;
    while (row.parentElement && row.parentElement !== root &&
           !others.some((o) => o !== el && row.parentElement.contains(o))) {
      row = row.parentElement;
    }
    return row;
  }

  // Radios are grouped by their name, or else by the radiogroup / table / list they
  // sit in, so other radios on the page don't get mixed in with the answers. Radios
  // in a dialog (settings, lab values…) are never answer choices.
  function choicesFromRadios(root) {
    const groups = new Map();
    for (const r of root.querySelectorAll('input[type=radio], [role=radio]')) {
      if (r.closest(DIALOG_SEL)) continue;
      const name = r.getAttribute('name') || r.closest('[role=radiogroup], table, ul, ol') || 'default';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(r);
    }
    const best = [...groups.values()].filter((g) => g.length >= 2 && g.length <= 10)
                                     .sort((a, b) => b.length - a.length)[0];
    if (!best) return null;
    return best.map((m, i) => {
      const row = rowOf(m, best, root);
      const lm  = norm(row.textContent).match(LETTER_RE);
      return { row, letter: lm ? lm[1] : String.fromCharCode(65 + i) };
    });
  }

  function choicesFromLetters(root) {
    const markers = [];
    for (const el of root.querySelectorAll('*')) {
      if (el.children.length || el.closest('#qb2a-open-anki, #qb2a-report-buttons')) continue;
      const t = norm(el.textContent);
      if (t.length > 600) continue;
      const m = t.match(LETTER_RE);
      if (m) markers.push({ el, letter: m[1] });
    }
    // The first run A, B, C… in page order (at least 2 long) is the choice list
    for (let i = 0; i < markers.length; i++) {
      if (markers[i].letter !== 'A') continue;
      const run = [markers[i]];
      for (let j = i + 1; j < markers.length && markers[j].letter === String.fromCharCode(65 + run.length); j++) {
        run.push(markers[j]);
      }
      if (run.length >= 2) {
        const els = run.map((r) => r.el);
        return run.map((r) => ({ row: rowOf(r.el, els, root), letter: r.letter }));
      }
    }
    return null;
  }

  // ── Is a choice struck out (by QBankly, not by us)? ──────────────────────
  // QBankly's table layout puts a little "ab" strike-out toggle in every row, itself
  // drawn with line-through — so only line-through on the choice's letter ("A.")
  // or on real text (more than a few characters) counts.
  // Class and tag are checked before the computed style, so a strike we've hidden
  // with UNSTRUCK_ATTR's CSS (which only targets those) is still seen.
  function isStruck(row) {
    for (const el of [row, ...row.querySelectorAll('*')]) {
      if (el.closest(STRUCK_SEL)) continue;   // our own line-through, not QBankly's
      const t = norm(el.textContent);
      if (!LETTER_RE.test(t) && t.length <= 3) continue;
      if (/^(S|DEL|STRIKE)$/.test(el.tagName)) return true;
      if (typeof el.className === 'string' && STRIKE_CLS_RE.test(el.className)) return true;
      if (getComputedStyle(el).textDecorationLine.includes('line-through')) return true;
    }
    return false;
  }

  // ── Following QBankly's own strikes ───────────────────────────────────────
  // Only CHANGES you make while a question is on screen are saved: a strike that
  // appears is added, one that disappears is removed. The first look at a question
  // (each time it comes on screen) changes nothing — QBankly forgets its strikes
  // when you leave a question, and a question coming back blank must not wipe what
  // was saved for it.
  // Exception: nothing saved yet but QBankly shows strikes (the extension was
  // reloaded after you struck them) — take QBankly's word for it.
  // Returns true when this counts as a first look (the question is freshly drawn).
  const siteKey = (s) => s.qid + '|' + (s.review ? 'review' : 'answering');

  function syncSite(s, site) {
    const qid    = s.qid;
    const key    = siteKey(s);
    const sig    = site.join(',');
    const before = lastSite.has(key) ? lastSite.get(key).split(',').filter(Boolean) : null;
    lastSite.set(key, sig);
    // Every strike gone at once is QBankly redrawing the question (you left it and
    // came straight back between two of our looks), not you restoring them one by one
    const redrawn = before && before.length >= 2 && !site.length;
    if (!before || redrawn) {
      if (!saved.get(qid) && site.length) save(qid, site);
      return true;
    }
    if (before.join(',') !== sig) {
      const letters = new Set(lettersOf(saved.get(qid)));
      site.filter((l) => !before.includes(l)).forEach((l) => letters.add(l));
      before.filter((l) => !site.includes(l)).forEach((l) => letters.delete(l));
      save(qid, [...letters]);
    }
    return false;
  }

  // QBankly's own strike-out control for a choice: the "ab" toggle of the table
  // layout, or the "Click to eliminate" letter of the card layouts. Null if there's
  // none, or it's disabled.
  function findToggle(row) {
    for (const el of row.querySelectorAll('*')) {
      if (el.disabled || el.closest(':disabled')) continue;
      if (/eliminat|strike|cross/i.test(el.title || '') ||
          (el.children.length === 0 && norm(el.textContent) === 'ab')) return el;
    }
    return null;
  }

  // Is this choice the selected answer? (QBankly's radios carry aria-checked)
  function isSelected(row) {
    return !!row.querySelector('input:checked, [aria-checked="true"], [aria-selected="true"], [aria-pressed="true"]');
  }

  // ── Answering: save changes, and put strikes back on a question you return to ──
  // Returns the saved letters, or null if no choices were found.
  function track(s) {
    const { root, qid } = s;
    const choices = findChoices(root);
    if (!choices.length) { lastSite.delete(siteKey(s)); return null; }

    // First time we see this question while answering: strikes saved during an
    // earlier attempt at it don't belong to this one, so start clean.
    if (!fresh.has(qid)) {
      fresh.add(qid);
      if (fromEarlierAttempt(saved.get(qid))) save(qid, []);
    }

    const site = choices.filter((c) => isStruck(c.row)).map((c) => c.letter);
    const firstLook = syncSite(s, site);

    // Back on a question QBankly has forgotten the strikes of: strike them again
    // with QBankly's own control, so they look and work exactly as before (the
    // change shows up on the next update and is simply added to what's saved).
    // Never the answer you've selected: striking it could deselect it.
    if (firstLook && opts.strikeRestore) {
      const want = lettersOf(saved.get(qid));
      for (const c of choices) {
        if (!want.includes(c.letter) || site.includes(c.letter) || isSelected(c.row)) continue;
        const toggle = findToggle(c.row);
        if (toggle) toggle.click();
        else LOG('No strike-out control found for', qid, c.letter);
      }
    }

    // The selected answer wasn't re-struck (above), so draw its saved strike
    // ourselves; and drop any review marks left from before.
    const want = lettersOf(saved.get(qid));
    for (const c of choices) {
      const mine = opts.strikeRestore && want.includes(c.letter) && !site.includes(c.letter) && isSelected(c.row);
      if (mine) ensureStyle();
      setAttr(c.row, STRUCK_ATTR, mine);
      setAttr(c.row, UNSTRUCK_ATTR, false);
      setAttr(c.row, CHOICE_ATTR, false);
      if (c.row.title === TIP) c.row.removeAttribute('title');
    }
    return want;
  }

  // ── Reviewing: draw saved strikes ─────────────────────────────────────────
  // Saved strikes are what's shown. QBankly's own strikes can be on screen too:
  //   • tutor mode, right after submitting — they agree with what was saved
  //   • the report's cards, whose "Click to eliminate" letters still work while the
  //     answer is hidden — a change you make there is saved like any other
  // One you've restored with a click while QBankly still shows it is hidden with
  // UNSTRUCK_ATTR.
  // Returns the saved letters, or null if no choices were found.
  function show(s) {
    const { root, qid } = s;
    const choices = findChoices(root);
    if (!choices.length) { lastSite.delete(siteKey(s)); return null; }
    const site = choices.filter((c) => isStruck(c.row)).map((c) => c.letter);
    syncSite(s, site);

    const want = new Set(lettersOf(saved.get(qid)));
    for (const c of choices) {
      const siteStruck = site.includes(c.letter);
      setAttr(c.row, STRUCK_ATTR,   want.has(c.letter) && !siteStruck);
      setAttr(c.row, UNSTRUCK_ATTR, !want.has(c.letter) && siteStruck);
      setAttr(c.row, CHOICE_ATTR,   opts.strikeClick);
      if (opts.strikeClick && c.row.title !== TIP) c.row.title = TIP;
      else if (!opts.strikeClick && c.row.title === TIP) c.row.removeAttribute('title');
    }
    return [...want];
  }

  function setAttr(el, name, on) {
    if (on !== el.hasAttribute(name)) el.toggleAttribute(name, on);
  }

  // Click a choice in review → strike it out / restore it.
  // Pointer events, not 'click': in QBankly's card layouts the choices are
  // <button>s, disabled in review, and Chrome sends no click for a disabled button.
  function onPointerDown(e) {
    press = null;
    if (!alive() || e.button !== 0 || !opts?.strikeEnabled || !opts.strikeReview || !opts.strikeClick) return;
    const row = e.target.closest?.(CHOICE_SEL);
    if (!row || e.target.closest(ACTIVE_SEL)) return;
    press = { row, x: e.clientX, y: e.clientY, t: Date.now() };
  }

  function onPointerUp(e) {
    const p = press;
    press = null;
    if (!p || !alive() || e.button !== 0) return;
    // Same choice, barely moved, not a long press, and no text selected
    // (dragging to select text is how QBankly's highlighter works)
    if (e.target.closest?.(CHOICE_SEL) !== p.row) return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6 || Date.now() - p.t > 800) return;
    if (String(window.getSelection?.() || '').trim()) return;

    // (CHOICE_ATTR is only on choices update() handled as a review — which includes a
    // question with no strike-out control of QBankly's, so don't re-check sc.review)
    const s = scopes().find((sc) => sc.root.contains(p.row) && saved.has(sc.qid));
    const c = s && findChoices(s.root).find((ch) => ch.row === p.row);
    if (!c) return;

    const letters = new Set(lettersOf(saved.get(s.qid)));
    if (letters.has(c.letter)) letters.delete(c.letter);
    else                       letters.add(c.letter);
    save(s.qid, [...letters]);
    update();
  }

  // ── Status note ───────────────────────────────────────────────────────────
  // A small note in the corner, shown for a few seconds when something was saved
  // or restored (QBankly hides console output, so this is how you can tell it
  // worked). It sits outside <body> so QBankly's re-renders can't remove it.
  function badge(text) {
    let b = document.getElementById(BADGE_ID);
    if (!opts?.strikeNote) text = null;
    if (!text) { clearTimeout(badgeTimer); b?.remove(); return; }
    if (!b) {
      b = document.createElement('div');
      b.id = BADGE_ID;
      Object.assign(b.style, {
        position: 'fixed', right: '12px', bottom: '64px', zIndex: '2147483646',
        background: 'rgba(32,33,36,.85)', color: '#fff', padding: '4px 10px', borderRadius: '6px',
        font: '12px/1.4 system-ui, sans-serif', pointerEvents: 'none', transition: 'opacity .4s',
      });
      document.documentElement.appendChild(b);
    }
    if (b.textContent === text) return;
    b.textContent = text;
    b.style.opacity = '1';
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => { b.style.opacity = '0'; }, BADGE_MS);
  }

  const STRUCK_CSS = {
    fade: 'text-decoration: line-through !important; text-decoration-thickness: 2px !important; opacity: .55;',
    line: 'text-decoration: line-through !important; text-decoration-thickness: 2px !important;',
    red:  'text-decoration: line-through #d93025 !important; text-decoration-thickness: 2px !important; opacity: .7;',
  };

  // Our stylesheet; rewritten when the strike style setting changes.
  function ensureStyle() {
    const css = `
      ${STRUCK_SEL} { ${STRUCK_CSS[opts?.strikeStyle] || STRUCK_CSS.fade} }
      ${UNSTRUCK_SEL} .line-through, ${UNSTRUCK_SEL}.line-through,
      ${UNSTRUCK_SEL} s, ${UNSTRUCK_SEL} del, ${UNSTRUCK_SEL} strike {
        text-decoration-line: none !important; opacity: 1 !important; color: inherit !important;
      }
      ${CHOICE_SEL}, ${CHOICE_SEL} * { cursor: pointer !important; }
    `;
    let st = document.getElementById(STYLE_ID);
    if (!st) {
      st = document.createElement('style');
      st.id = STYLE_ID;
      document.head.appendChild(st);
    }
    if (st.textContent !== css) st.textContent = css;
  }

  // ── Main update ───────────────────────────────────────────────────────────
  function update() {
    if (!alive()) { shutdown(); return; }
    if (!opts) return;   // settings not loaded yet
    const found = opts.strikeEnabled ? scopes() : [];
    const live  = new Set();
    let status  = null;
    for (const s of found) {
      if (!saved.has(s.qid)) { load(s.qid); continue; }   // update() runs again once loaded
      // No usable strike-out control of QBankly's (e.g. tutor mode after you submit:
      // its "ab" toggles are gone) — nothing to put strikes back with, and nothing
      // for you to change them with: handle it like a review.
      if (!s.review) {
        const ch = findChoices(s.root);
        if (ch.length && !ch.some((c) => findToggle(c.row))) s.review = true;
      }
      const q = `(Q ${s.qid})`;
      if (s.review && !opts.strikeReview) continue;   // not drawing in review: marks are cleared below
      if (s.review) {
        ensureStyle();
        const got = show(s);
        live.add(s.root);
        status = got?.length ? `Strike-outs restored ${q}: ${got.join(', ')} · click a choice to change` : null;
      } else {
        const got = track(s);
        live.add(s.root);
        status = got?.length ? `Strike-outs saved ${q}: ${got.join(', ')}` : null;
      }
    }
    // One question on screen → say what happened to it (the report's list of cards gets no note)
    badge(found.length === 1 ? status : null);
    // A question that left the screen comes back freshly rendered, possibly without
    // QBankly's own strikes — that must not read as you restoring them
    for (const key of lastSite.keys()) {
      if (!found.some((s) => siteKey(s) === key)) lastSite.delete(key);
    }
    // Marks we left on a question that's no longer on the page (or no longer in review)
    for (const el of document.querySelectorAll(MARKS_SEL)) {
      if (![...live].some((r) => r.contains(el))) clearMarks(el);
    }
  }

  function clearMarks(el) {
    el.removeAttribute(STRUCK_ATTR);
    el.removeAttribute(UNSTRUCK_ATTR);
    el.removeAttribute(CHOICE_ATTR);
    if (el.title === TIP) el.removeAttribute('title');
  }

  // Throttled rather than debounced: QBankly re-renders constantly (its block
  // timer), and a debounce that restarts on every change could keep putting this off.
  function schedule() {
    if (pending) return;
    pending = setTimeout(() => { pending = null; update(); }, 150);
  }

  function shutdown() {
    mo.disconnect();
    clearTimeout(pending);
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    try { chrome.storage.onChanged.removeListener(onStorageChanged); } catch (_) { /* context gone */ }
    badge(null);
    document.querySelectorAll(MARKS_SEL).forEach(clearMarks);
    LOG('Shutdown');
  }

  // ── Boot ──────────────────────────────────────────────────────────────────
  // class/style attribute changes are how a strike-out usually shows up
  const mo = new MutationObserver(() => {
    if (!alive()) { shutdown(); return; }
    schedule();
  });
  mo.observe(document.body, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['class', 'style'],
  });
  // Strikes saved in another tab (e.g. the test in one, its report in another)
  try { chrome.storage.onChanged.addListener(onStorageChanged); } catch (_) { /* context gone */ }
  function onStorageChanged(changes, area) {
    if (!alive()) return;
    if (area === 'sync') { onSyncChanged(changes); return; }
    if (area !== 'local') return;
    onSettingsChanged(changes);   // settings live in local (background.js copies them to sync)
    let touched = false;
    for (const [k, ch] of Object.entries(changes)) {
      if (!k.startsWith(KEY('')) || !saved.has(k.slice(KEY('').length))) continue;
      saved.set(k.slice(KEY('').length), current(ch.newValue) || null);
      touched = true;
    }
    if (touched) schedule();
  }

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  function onSettingsChanged(changes) {
    if (!opts) return;   // the initial load below brings them all
    const keys = Object.keys(changes).filter((k) => k in OPT_DEFAULTS);
    if (!keys.length) return;
    for (const k of keys) opts[k] = changes[k].newValue ?? OPT_DEFAULTS[k];
    // Start over: drop our marks and note, and take a fresh first look at the question
    badge(null);
    document.querySelectorAll(MARKS_SEL).forEach(clearMarks);
    lastSite.clear();
    if (document.getElementById(STYLE_ID)) ensureStyle();
    if (keys.includes('strikeKeepDays')) prune(true);
    if (keys.includes('strikeSync')) {
      saved.clear();                         // reload each question, merging with sync
      if (opts.strikeSync) uploadAll(true);  // and send what this computer has
    }
    schedule();
  }

  try {
    chrome.storage.local.get(OPT_DEFAULTS, (s) => {
      if (!alive()) return;
      const o = {};
      for (const k of Object.keys(OPT_DEFAULTS)) o[k] = s[k];
      chrome.storage.sync.get({ [CLEARED_KEY]: 0 }, (c) => {   // a "Clear" made on any computer
        if (!alive()) return;
        clearedAt = c?.[CLEARED_KEY] || 0;
        opts = o;
        schedule();
        setTimeout(prune, 5000);       // off the page-load path
        setTimeout(uploadAll, 7000);   // once per computer
      });
    });
  } catch (_) { /* context gone */ }
})();
