// QBank2Anki — shared content-script helpers (loaded before uworld.js, qbankly.js and qbankly-report.js)
// Everything that is the same on every question bank lives here:
//   • the Step setting and the Anki search query
//   • the "Open in Anki" button (click → guiBrowse, error alert)
//   • card count, 30 s retry when Anki is offline, adjacent-item prefetch
//   • the Sketchy images panel (press S while reviewing)
// The per-site scripts only know how to FIND the question id and WHERE to put the button.

(function () {
  'use strict';
  if (globalThis.Q2A) return;

  const COUNT_RETRY_MS = 30_000; // retry interval when Anki unreachable
  const MAX_COUNT_CACHE = 500;   // cap on countCache — without it a long study session leaks memory

  // ── Context guard ─────────────────────────────────────────────────────────
  // When the extension is reloaded/updated, the content script's chrome APIs
  // become invalid. Sites use this to tear down their listeners gracefully.
  function alive() {
    try { return !!chrome.runtime?.id; } catch { return false; }
  }

  // ── Settings ──────────────────────────────────────────────────────────────
  // step       — '1' | '2' | '3'
  // showImages — enable the Sketchy images panel (press S while reviewing)
  // hoverPreview…  — the card preview shown when hovering "Open in Anki" (preview.js):
  //   hoverPreview         — on / off
  //   previewStatus        — 'all' | 'unsuspended' | 'suspended'
  //   previewFlags         — flag numbers to show (0 = no flag, 1–7 = Red…Purple); [] = any
  //   previewOnlyReviewing — only after the question has been answered (no spoilers)
  //   previewDelay         — ms of hovering before it opens
  //   previewSortByFlag    — order notes by flag (previewFlagOrder) within the
  //                          unsuspended and suspended sections, instead of Anki's order
  //   previewFlagOrder     — flag numbers, first = shown first (0 = no flag)
  const DEFAULTS = {
    step: '1', showImages: true,
    hoverPreview: true, previewStatus: 'all', previewFlags: [], previewOnlyReviewing: true, previewDelay: 150,
    previewSortByFlag: false, previewFlagOrder: [1, 2, 3, 4, 5, 6, 7, 0],
  };
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);   // previewFlags is an array
  let settings = { ...DEFAULTS };
  const stepListeners     = [];
  const settingsListeners = [];
  try {
    // The saved settings arrive asynchronously, possibly after a site script has
    // already looked something up with the defaults — notify listeners if they differ.
    chrome.storage.local.get(DEFAULTS, (s) => {   // settings live in local (background.js copies them to sync)
      if (!alive() || !s) return;
      const keys = Object.keys(DEFAULTS).filter((k) => k in s && !same(s[k], settings[k]));
      settings = { ...settings, ...s };
      if (!keys.length) return;
      if (keys.includes('step')) stepListeners.forEach((fn) => fn());
      settingsListeners.forEach((fn) => fn(keys));
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (!alive() || area !== 'local') return;
      const keys = Object.keys(changes).filter((k) => k in DEFAULTS);
      if (!keys.length) return;
      for (const k of keys) settings[k] = changes[k].newValue ?? DEFAULTS[k];
      // Step listeners run first so sites reset before the image panel reloads.
      if (keys.includes('step')) stepListeners.forEach((fn) => fn());
      settingsListeners.forEach((fn) => fn(keys));
    });
  } catch (e) { console.log('[Q2A] storage unavailable:', e.message); }

  // Sites register a callback to reset their own state when the Step changes.
  function onStepChange(fn) { stepListeners.push(fn); }
  // Called with the list of changed keys whenever any setting changes.
  function onSettingsChange(fn) { settingsListeners.push(fn); }

  // The button's tooltip. While the hover preview is showing, the native tooltip
  // would cover it, so preview.js sets btn._noTip and the text is only remembered.
  function setTip(btn, text) {
    btn._tip = text;
    if (!btn._noTip) btn.title = text;
  }

  function buildQuery(qid) {
    const s = settings.step === '3' ? 'Step3' : settings.step === '2' ? 'Step2' : 'Step1';
    return `tag:#AK_${s}_v*::#UWorld*::${qid}`;
  }

  // One Anki search that matches any of several questions:
  //   (tag:…::4136 or tag:…::4137 or …)
  function buildQueryAny(qids) {
    return qids.length === 1 ? buildQuery(qids[0]) : '(' + qids.map(buildQuery).join(' or ') + ')';
  }

  // The "could not reach Anki" wording, in one place — the per-site "Open in Anki"
  // button (createBtn, below) and the QBankly report buttons both use this, so the
  // message only needs updating here.
  //   site   — name shown in the alert ("QBank2Anki")
  //   origin — origin to suggest for AnkiConnect's webCorsOriginList
  //   err    — the error message from the failed request
  function ankiErrorMessage(site, origin, err) {
    return (
      `${site} — could not reach Anki.\n\n` +
      'Make sure:\n' +
      '  1. Anki is open\n' +
      '  2. AnkiConnect add-on (2055492159) is installed\n' +
      `  3. AnkiConnect webCorsOriginList includes "${origin}"\n\n` +
      err
    );
  }

  // ── Button factory ────────────────────────────────────────────────────────
  // Hovering the button shows a preview of its cards (preview.js, Q2A.attachPreview).
  // opts: { id, qid, site, origin, log, style, hoverBg }
  //   site   — name shown in the error alert ("QBank2Anki")
  //   origin — origin to suggest for AnkiConnect's webCorsOriginList
  //   style  — site-specific inline styles (colors, font, display…)
  function createBtn({ id, qid, site, origin, log = () => {}, style, hoverBg }) {
    const btn = document.createElement('div');
    btn.id          = id;
    btn._label      = `Open in Anki: ${qid}`;   // what it says when not busy (the count is added later)
    btn.textContent = btn._label;
    setTip(btn, buildQuery(qid));

    Object.assign(btn.style, {
      cursor:     'pointer',
      userSelect: 'none',
      whiteSpace: 'nowrap',
    }, style);

    btn._baseBg    = style.background;
    btn._baseColor = style.color;

    btn.addEventListener('mouseenter', () => { btn.style.background = hoverBg; });
    btn.addEventListener('mouseleave', () => { btn.style.background = btn._baseBg; });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.textContent === 'Opening…') return;   // already opening
      btn.textContent = 'Opening…';
      btn.style.color = '#999';
      // The card count may arrive while this says "Opening…" — show that, not the old label.
      const restore = () => {
        btn.textContent = btn._label;
        btn.style.color = btn._baseColor;
      };
      try {
        chrome.runtime.sendMessage({ action: 'ankiBrowse', query: buildQuery(qid) }, (res) => {
          try {
            restore();
            const err = chrome.runtime.lastError?.message || res?.error;
            if (err) alert(ankiErrorMessage(site, origin, err));
          } catch (_) { /* context invalidated */ }
        });
      } catch (err) {
        restore();
        log('sendMessage failed:', err.message);
      }
    });

    globalThis.Q2A?.attachPreview?.(btn, qid);   // hover preview (preview.js), if loaded

    return btn;
  }

  // ── Card count ────────────────────────────────────────────────────────────
  // opts: { btnId, getLastQid, getLastItem, log }
  //   getLastQid / getLastItem let the counter ignore replies for a question the
  //   user has already navigated away from.
  //
  // qidCache:   itemNum (string) → qid (string)  — filled by the site script as
  //             the user navigates, so neighbours can be prefetched
  // countCache: qid (string) → count (number)    — 0 means "no matching cards"
  function createCounter({ btnId, getLastQid, getLastItem, log = () => {} }) {
    const qidCache   = new Map();
    const countCache = new Map();
    let retryTimer   = null;

    // Store a count, evicting the oldest entry once the cache is full.
    function cacheCount(qid, count) {
      countCache.set(qid, count);
      if (countCache.size > MAX_COUNT_CACHE) countCache.delete(countCache.keys().next().value);
    }

    // Apply a resolved count (number) to the visible button. While it says
    // "Opening…" only the label is updated; the click handler shows it when done.
    function applyCount(btn, qid, count) {
      const busy = btn.textContent === 'Opening…';
      if (count === 0) {
        btn._label       = `Open in Anki: ${qid} ✗`;
        btn._baseColor   = '#aaa';
        if (!busy) btn.style.color = '#aaa';
        btn.style.border = '1px solid #ddd';
        setTip(btn, buildQuery(qid) + ' — no cards found');
      } else {
        btn._label      = `Open in Anki: ${qid} (${count})`;
        setTip(btn, buildQuery(qid) + ` — ${count} card${count === 1 ? '' : 's'}`);
      }
      if (!busy) btn.textContent = btn._label;
    }

    // Schedule a re-check in COUNT_RETRY_MS.
    // Only fires if the button still has no count (no "(N)" or "✗" suffix).
    function scheduleRetry(qid) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!alive() || getLastQid() !== qid) return;
        const btn = document.getElementById(btnId);
        if (!btn) return;
        if (btn._label === `Open in Anki: ${qid}`) {
          log('Retrying card count for', qid);
          fetchCount(qid);
        }
      }, COUNT_RETRY_MS);
    }

    // Silently pre-fetch the count for an adjacent qid (no UI update).
    function prefetchOne(qid) {
      if (!qid || countCache.has(qid) || !alive()) return;
      const query = buildQuery(qid);
      try {
        chrome.runtime.sendMessage(
          { action: 'ankiCount', query },
          (res) => {
            if (!alive() || chrome.runtime.lastError || res?.error) return;
            if (query !== buildQuery(qid)) return;      // Step changed meanwhile — count is for the old Step
            const count = Array.isArray(res?.result) ? res.result.length : null;
            if (count !== null) {
              cacheCount(qid, count);
              log('Prefetched count for', qid, '→', count);
            }
          }
        );
      } catch (_) {}
    }

    // After the current item's count arrives, prefetch the items immediately
    // before and after in navigation order.
    function prefetchAdjacent(itemNum) {
      if (!itemNum) return;
      const n = parseInt(itemNum, 10);
      if (isNaN(n)) return;
      // Small delay so the current message channel closes first
      setTimeout(() => {
        const prev = qidCache.get(String(n - 1)), next = qidCache.get(String(n + 1));
        prefetchOne(prev);
        prefetchOne(next);
        // and their hover previews (preview.js), so going back and forth is instant
        globalThis.Q2A?.prefetchPreviews?.([next, prev].filter(Boolean));
      }, 150);
    }

    // Fetch (or serve from cache) the card count for qid.
    // On success: stores in countCache, updates button, prefetches neighbours.
    // On failure: schedules a retry in COUNT_RETRY_MS.
    function fetchCount(qid) {
      if (!alive()) return;

      if (countCache.has(qid)) {
        if (getLastQid() !== qid) return;
        const btn = document.getElementById(btnId);
        if (btn) applyCount(btn, qid, countCache.get(qid));
        prefetchAdjacent(getLastItem());
        return;
      }

      const query = buildQuery(qid);
      try {
        chrome.runtime.sendMessage(
          { action: 'ankiCount', query },
          (res) => {
            if (!alive()) return;
            const lastError = chrome.runtime.lastError;   // read it even when ignoring the reply, or Chrome logs it as unchecked
            if (getLastQid() !== qid) return;          // navigated away
            if (query !== buildQuery(qid)) return;     // Step changed meanwhile — a fresh request is already on its way
            const btn = document.getElementById(btnId);
            if (!btn) return;

            if (lastError || res?.error) {
              // Anki unreachable — retry so the count fills in once Anki opens
              scheduleRetry(qid);
              return;
            }

            const count = Array.isArray(res?.result) ? res.result.length : null;
            if (count === null) return;

            cacheCount(qid, count);
            applyCount(btn, qid, count);
            prefetchAdjacent(getLastItem());
          }
        );
      } catch (e) { log('fetchCount:', e.message); }
    }

    function cancelRetry() { clearTimeout(retryTimer); retryTimer = null; }

    // Stale counts (e.g. from a different Step) are invalid.
    function clear() { countCache.clear(); qidCache.clear(); cancelRetry(); }

    return { qidCache, fetch: fetchCount, cancelRetry, clear };
  }

  // ── Sketchy images ────────────────────────────────────────────────────────
  // Press S while REVIEWING a question (after you have answered it) and a sheet with
  // all of that question's Sketchy images appears along the bottom of the page, in a
  // row you scroll sideways (←/→ also scroll it). Click an image to enlarge it; while
  // enlarged, the ‹ › arrows or ←/→ step through the images. S again, Esc or × closes
  // it. It never appears by itself and S does nothing while you are still
  // answering, so nothing can be spoiled.
  //
  // Site scripts call:
  //   panel.load(qid) — after they have found the question id (idempotent). Fetches
  //                     the image list in the background so S is instant.
  //   panel.clear()   — when the question goes away / navigation / shutdown
  //
  // Everything is drawn inside a shadow root so the page's CSS can't touch it.
  // Images arrive as data: URLs from the background script; if a site's CSP blocks
  // them the tile says so instead of showing a broken image.
  const IMAGE_RETRY_MS  = 30_000;
  const MAX_MEDIA_CACHE = 40;
  const MEDIA_CONCURRENCY = 2;   // media requests sent to Anki at once
  const MEDIA_RETRIES     = 2;   // extra tries before a tile says it could not load
  const MAX_REF_CACHE   = 200;
  const TOAST_MS        = 2200;

  const PANEL_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
    [hidden] { display: none !important; }
    .sheet { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483646; max-height: 55vh;
             display: flex; flex-direction: column; background: #fff; color: #202124;
             border-top: 3px solid #1558d6; box-shadow: 0 -6px 24px rgba(0,0,0,.28); }
    .head { display: flex; align-items: center; justify-content: space-between; padding: 6px 12px;
            background: #1558d6; color: #fff; font-size: 12px; font-weight: 600; }
    .head .hint { font-weight: 400; opacity: .8; margin-left: 10px; }
    .head button { background: transparent; border: 0; color: #fff; font-size: 20px; line-height: 1; cursor: pointer; }
    .strip { display: flex; align-items: flex-start; gap: 12px; padding: 10px 12px 12px; min-height: 0;
             overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; }
    figure { flex: 0 0 auto; margin: 0; border: 1px solid #e8eaed; border-radius: 8px; overflow: hidden; background: #fafafa;
             cursor: zoom-in; transition: border-color .15s, box-shadow .15s; }
    figure:hover { border-color: #a8c4f0; }
    figure.active { border-color: #1558d6; box-shadow: 0 0 0 2px #1558d6; }
    figure img { display: block; width: auto; height: auto; max-height: min(38vh, 420px); max-width: 80vw; }
    figcaption { padding: 3px 8px; font-size: 11px; color: #5f6368; border-top: 1px solid #e8eaed; }
    .msg { width: 220px; padding: 40px 8px; text-align: center; font-size: 12px; color: #80868b; }
    .nav { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 50%; border: 1px solid #dadce0; background: #fff;
           color: #1558d6; font-size: 26px; line-height: 1; cursor: pointer; box-shadow: 0 1px 3px rgba(0,0,0,.15); }
    .nav:hover:not(:disabled) { background: #e8f0fe; }
    .nav:disabled { opacity: .3; cursor: default; }
    .lightbox .nav { position: absolute; top: 50%; transform: translateY(-50%); width: 84px; height: 84px; font-size: 64px;
                     padding: 0 0 8px; display: flex; align-items: center; justify-content: center;
                     background: rgba(255,255,255,.22); border: 2px solid rgba(255,255,255,.6); color: #fff;
                     box-shadow: 0 2px 12px rgba(0,0,0,.4); }
    .lightbox .nav:hover:not(:disabled) { background: rgba(255,255,255,.4); }
    .lightbox .nav:disabled { opacity: .2; }
    .lightbox .nav.prev { left: 24px; }
    .lightbox .nav.next { right: 24px; }
    .lightbox .count { position: absolute; top: 16px; left: 50%; transform: translateX(-50%); color: #fff; font-size: 15px; font-weight: 600; opacity: .9; }
    .toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 2147483646;
             background: rgba(32,33,36,.92); color: #fff; padding: 8px 14px; border-radius: 8px; font-size: 13px; }
    .lightbox { position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,.85);
                display: flex; align-items: center; justify-content: center; cursor: zoom-out; }
    .lightbox img { max-width: 95vw; max-height: 95vh; object-fit: contain; }
  `;

  // Are we looking at an answered question, as opposed to answering one?
  //   • answering — a usable "Submit" / "Submit Answer" button is still on the page
  //   • reviewing — no usable Submit button, and an "Explanation" / "Educational
  //                 objective" heading is present
  // A disabled Submit doesn't count: QBankly keeps one, greyed out with "(Sent)",
  // after you submit in tutor mode, with the explanation showing below.
  // (Exam-style blocks that show no explanations until the end never count.)
  function isReviewing(log = () => {}) {
    let submitVisible = false, explanation = false;
    for (const e of document.querySelectorAll('button, [role=button], input[type=submit], input[type=button], a, div, span, b, strong, h1, h2, h3, h4, h5, h6')) {
      const t = (e.value || (e.children.length === 0 ? e.textContent : '') || '').trim();
      if (!t || t.length > 40) continue;
      if (!submitVisible && /^submit( answer)?$/i.test(t) && e.getClientRects().length &&
          !e.closest(':disabled, [aria-disabled="true"]')) submitVisible = true;
      if (!explanation && /^(explanation|educational objective)\s*:?$/i.test(t) && e.getClientRects().length) explanation = true;
      if (submitVisible) break;
    }
    log('isReviewing →', !submitVisible && explanation, { submitVisible, explanation });
    return !submitVisible && explanation;
  }

  function createImagePanel({ log = () => {} } = {}) {
    const HOST_ID    = 'q2a-images';
    const refCache   = new Map();   // query → [{ noteId, field, file, raw }]
    const mediaCache = new Map();   // filename → data: URL
    const mediaPending = new Map(); // filename → in-flight Promise, so a tile, the lightbox
                                    // and neighbour warm-up don't each ask Anki for it
    const mediaQueue   = [];        // media requests waiting for a free slot (see loadMedia)
    let   mediaActive  = 0;         // media requests currently with Anki

    let wantedQid     = null;   // qid the site asked for (kept while the setting is off)
    let loadedQid     = null;   // qid whose refs are currently in `refs`
    let loadFailed    = false;  // last image-list request failed (Anki unreachable)
    let pendingQuery  = null;   // image-list request in flight, so repeated load()s don't resend it
    let refs          = [];
    let open          = false;
    let host          = null;
    let retryTimer    = null;
    let toastTimer    = null;
    let closeLightbox = null;
    let index          = 0;      // which image is selected / enlarged
    let updateSheet    = null;   // re-mark the selected tile in the open sheet
    let updateLightbox = null;   // redraw the enlarged image, if enlarged
    let scrollStrip    = null;   // scroll the sheet's row of images by one screen (±1)
    let tileObserver   = null;   // lazy-loads the sheet's tiles

    function removeHost() {
      if (closeLightbox) closeLightbox();
      cancelQueuedMedia();   // nothing left to show them in; don't make the next question wait behind them
      tileObserver?.disconnect();
      tileObserver = null;
      host?.remove();
      host = null;
    }

    function el(tag, className, text) {
      const e = document.createElement(tag);
      if (className) e.className = className;
      if (text !== undefined) e.textContent = text;
      return e;
    }

    // One shadow-root host for everything we draw (sheet, toast, lightbox).
    function ensureHost() {
      if (host?.isConnected) return host.shadowRoot;
      host = document.createElement('div');
      host.id = HOST_ID;
      const root = host.attachShadow({ mode: 'open' });
      root.appendChild(el('style', null, PANEL_CSS));
      document.documentElement.appendChild(host);   // outside <body>, so app re-renders can't remove it
      return root;
    }

    // AnkiConnect answers one request at a time and Sketchy images are big, so asking
    // for a whole row at once made the later ones time out. Requests wait in a queue,
    // a few go out at once, a failed one is tried again, and `urgent` (the enlarged
    // image) jumps the queue.
    function loadMedia(ref, urgent = false) {
      if (mediaCache.has(ref.file)) return Promise.resolve(mediaCache.get(ref.file));
      if (mediaPending.has(ref.file)) {
        if (urgent) bumpMedia(ref.file);
        return mediaPending.get(ref.file);
      }
      const p = new Promise((resolve, reject) => {
        const job = { file: ref.file, raw: ref.raw, tries: 0, resolve, reject };
        urgent ? mediaQueue.unshift(job) : mediaQueue.push(job);
      });
      mediaPending.set(ref.file, p);
      const done = () => mediaPending.delete(ref.file);
      p.then(done, done);
      pumpMedia();
      return p;
    }

    // Drop requests not yet sent to Anki (the ones already with Anki finish and are cached).
    function cancelQueuedMedia() {
      for (const job of mediaQueue.splice(0)) job.reject(new Error('Cancelled'));
    }

    function bumpMedia(file) {
      const i = mediaQueue.findIndex((j) => j.file === file);
      if (i > 0) mediaQueue.unshift(...mediaQueue.splice(i, 1));
    }

    function pumpMedia() {
      while (mediaActive < MEDIA_CONCURRENCY && mediaQueue.length) runMedia(mediaQueue.shift());
    }

    function runMedia(job) {
      mediaActive++;
      const finish = (err, url) => {
        mediaActive--;
        if (!err) {
          mediaCache.set(job.file, url);
          if (mediaCache.size > MAX_MEDIA_CACHE) mediaCache.delete(mediaCache.keys().next().value);
          job.resolve(url);
        } else if (++job.tries <= MEDIA_RETRIES && alive()) {
          log(`loadMedia retry ${job.tries} (${job.file}):`, err.message);
          mediaQueue.push(job);
        } else {
          job.reject(err);
        }
        pumpMedia();
      };
      try {
        chrome.runtime.sendMessage({ action: 'ankiMedia', file: job.file, raw: job.raw }, (res) => {
          const err = chrome.runtime.lastError?.message || res?.error;
          if (err)                             return finish(new Error(err));
          if (typeof res?.result !== 'string') return finish(new Error('Empty response'));
          finish(null, res.result);
        });
      } catch (e) { finish(e); }
    }

    // Step to the previous (-1) / next (+1) image; stops at either end.
    function go(delta) {
      const i = Math.min(refs.length - 1, Math.max(0, index + delta));
      if (i === index) return;
      index = i;
      updateSheet?.();
      updateLightbox?.();
    }

    // An <img> plus a message line that shows loading / errors in its place.
    function imageView() {
      const msg = el('div', 'msg', 'Loading…');
      const img = el('img');
      img.hidden = true;
      img.addEventListener('load',  () => { msg.hidden = true; img.hidden = false; });
      img.addEventListener('error', () => { img.hidden = true; msg.hidden = false; msg.textContent = 'Image blocked by the page or invalid.'; });
      return { msg, img };
    }

    // Load `ref` into an imageView.
    function loadInto(view, ref, urgent = false) {
      view.ref = ref;
      view.failed = false;
      view.img.hidden = true;
      view.img.alt    = ref.file;
      view.msg.hidden = false;
      view.msg.textContent = 'Loading…';
      loadMedia(ref, urgent)
        .then((url) => { if (view.ref === ref) view.img.src = url; })   // ignore if the view moved on
        .catch((e)  => {
          if (e.message === 'Cancelled') return;
          if (view.ref === ref) { view.failed = true; view.msg.textContent = 'Could not load image — click to retry.'; }
          log('loadMedia:', e.message);
        });
    }

    // Put refs[index] into an imageView and warm up its neighbours so stepping is instant.
    function showRef(view) {
      loadInto(view, refs[index], true);
      for (const n of [refs[index - 1], refs[index + 1]]) if (n) loadMedia(n).catch(() => {});
    }

    function navButton(dir) {
      const b = el('button', `nav ${dir < 0 ? 'prev' : 'next'}`, dir < 0 ? '‹' : '›');
      b.title = dir < 0 ? 'Previous (←)' : 'Next (→)';
      b.addEventListener('click', (e) => { e.stopPropagation(); go(dir); });
      return b;
    }

    function syncNav(prev, next) {
      prev.disabled = index === 0;
      next.disabled = index === refs.length - 1;
    }

    function openLightbox(root, i) {
      if (closeLightbox) closeLightbox();
      index = i;
      const box   = el('div', 'lightbox');
      const view  = imageView();
      const count = el('div', 'count');
      const prev  = navButton(-1);
      const next  = navButton(+1);
      box.append(view.msg, view.img);
      if (refs.length > 1) box.append(count, prev, next);

      updateLightbox = () => {
        showRef(view);
        count.textContent = `${index + 1} / ${refs.length}`;
        syncNav(prev, next);
      };
      updateLightbox();

      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeLightbox(); } };
      closeLightbox = () => {
        box.remove();
        document.removeEventListener('keydown', onKey, true);
        closeLightbox = updateLightbox = null;
        updateSheet?.();
      };
      view.msg.addEventListener('click', (e) => {
        if (!view.failed) return;
        e.stopPropagation();   // retry, don't close
        loadInto(view, refs[index], true);
      });
      box.addEventListener('click', () => closeLightbox());
      document.addEventListener('keydown', onKey, true);
      root.appendChild(box);
      updateSheet?.();   // mark the enlarged image's tile
    }

    // The bottom sheet, or nothing when closed: every image in one sideways-scrolling
    // row. Tiles load as they scroll into view, so a long list doesn't hit Anki at once.
    function render() {
      removeHost();
      updateSheet = scrollStrip = null;
      if (!open) return;

      const many = refs.length > 1;
      const root = ensureHost();
      const sheet = el('div', 'sheet');

      const head  = el('div', 'head');
      const title = el('span', null, `Sketchy · ${loadedQid}`);
      title.append(
        el('span', 'hint', many ? `${refs.length} images` : '1 image'),
        el('span', 'hint', many ? 'Scroll or ← → for more · click to enlarge · S or Esc to close'
                                : 'Click to enlarge · S or Esc to close'));
      const close = el('button', null, '×');
      close.title = 'Close';
      close.addEventListener('click', () => { open = false; render(); });
      head.append(title, close);
      sheet.appendChild(head);

      const strip = el('div', 'strip');
      // A vertical wheel scrolls the row sideways (horizontal trackpad swipes work as-is).
      strip.addEventListener('wheel', (e) => {
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
        e.preventDefault();
        strip.scrollLeft += e.deltaY;
      }, { passive: false });

      const tiles = refs.map((ref, i) => {
        const fig  = el('figure');
        const view = imageView();
        fig.append(view.msg, view.img, el('figcaption', null, ref.field));
        fig.addEventListener('click', () => {
          if (view.failed) loadInto(view, ref);   // try again (after the enlarged one, which goes first)
          openLightbox(root, i);
        });
        fig._load = () => { if (!view.ref) loadInto(view, ref); };
        strip.appendChild(fig);
        return fig;
      });
      sheet.appendChild(strip);
      root.appendChild(sheet);

      const io = tileObserver = new IntersectionObserver((entries) => {
        for (const en of entries) if (en.isIntersecting) { en.target._load(); io.unobserve(en.target); }
      }, { root: strip, rootMargin: '0px 600px' });
      tiles.forEach((t) => io.observe(t));

      scrollStrip = (dir) => strip.scrollBy({ left: dir * strip.clientWidth * 0.8, behavior: 'smooth' });
      updateSheet = () => {
        tiles.forEach((t, i) => t.classList.toggle('active', !!closeLightbox && i === index));
        if (closeLightbox) tiles[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      };
    }

    // Short message at the bottom of the page (only shown in response to S).
    function toast(text) {
      if (open) return;
      const root = ensureHost();
      root.querySelector('.toast')?.remove();
      root.appendChild(el('div', 'toast', text));
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { if (!open) removeHost(); }, TOAST_MS);
    }

    function fetchRefs(qid) {
      clearTimeout(retryTimer);
      retryTimer = null;

      const query = buildQuery(qid);
      if (refCache.has(query)) {
        refs = refCache.get(query);
        loadedQid = qid;
        return;
      }

      loadedQid  = null;
      if (pendingQuery === query) return;   // already asked — the reply will fill it in
      loadFailed   = false;
      pendingQuery = query;
      try {
        chrome.runtime.sendMessage({ action: 'ankiImages', query }, (res) => {
          if (pendingQuery === query) pendingQuery = null;
          if (!alive()) return;
          const lastError = chrome.runtime.lastError;   // read it even for stale replies, or Chrome logs it as unchecked
          if (wantedQid !== qid || query !== buildQuery(qid)) return;   // stale reply

          if (lastError || res?.error) {
            // Anki unreachable — try again later so S works once Anki opens
            loadFailed = true;
            retryTimer = setTimeout(() => {
              retryTimer = null;
              if (alive() && wantedQid === qid && settings.showImages) fetchRefs(qid);
            }, IMAGE_RETRY_MS);
            return;
          }

          refs = Array.isArray(res?.result) ? res.result : [];
          refCache.set(query, refs);
          if (refCache.size > MAX_REF_CACHE) refCache.delete(refCache.keys().next().value);
          loadedQid = qid;
          log(`${refs.length} Sketchy image(s) for ${qid}`);
        });
      } catch (e) { pendingQuery = null; log('fetchRefs:', e.message); }
    }

    function load(qid) {
      if (qid !== wantedQid) { open = false; index = 0; removeHost(); }   // new question → closed, back to the first image
      wantedQid = qid;
      if (!settings.showImages) return;
      if (loadedQid === qid) return;   // already have the list
      fetchRefs(qid);
    }

    function clear() {
      clearTimeout(retryTimer);
      clearTimeout(toastTimer);
      retryTimer = null;
      wantedQid = loadedQid = pendingQuery = null;
      loadFailed = false;
      refs = [];
      index = 0;
      open = false;
      removeHost();
    }

    // ── The S key ───────────────────────────────────────────────────────────
    function isTyping(t) {
      return t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    }

    // On window (capture), the very first listener a key reaches, so a site handler
    // registered on window can't act on S / ← → before we stop it.
    window.addEventListener('keydown', (e) => {
      if (!alive() || !settings.showImages || wantedQid === null) return;
      // composedPath()[0]: a key typed in a box inside a shadow root (the hover preview's
      // deck search) has the shadow host as e.target here.
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.composedPath?.()[0] || e.target)) return;

      if (open && e.key === 'Escape') {
        if (!closeLightbox) { e.stopPropagation(); open = false; render(); }   // an enlarged image closes first
        return;
      }
      if (open && refs.length > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        e.stopPropagation();   // don't also move the site to another question
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        if (closeLightbox) go(dir);          // enlarged: previous / next image
        else scrollStrip?.(dir);             // sheet: scroll the row
        return;
      }
      if (e.key !== 's' && e.key !== 'S') return;
      if (e.repeat) return;

      if (open) { e.stopPropagation(); open = false; render(); return; }   // S closes it again
      if (!isReviewing(log)) return;                                       // still answering: leave S to the site

      e.stopPropagation();   // we're using this S — don't also trigger a site shortcut
      if (loadedQid !== wantedQid) { toast(loadFailed ? 'Could not reach Anki — is it open?' : 'Sketchy images are still loading…'); return; }
      if (!refs.length)            { toast('No Sketchy images for this question'); return; }
      index = Math.min(index, refs.length - 1);
      open = true;
      render();
    }, true);

    settingsListeners.push((keys) => {
      if (!keys.includes('showImages')) return;
      if (!settings.showImages) { open = false; removeHost(); return; }
      if (wantedQid !== null) { const q = wantedQid; loadedQid = null; load(q); }
    });

    return { load, clear };
  }

  globalThis.Q2A = {
    alive, onStepChange, onSettingsChange, getStep: () => settings.step, getSettings: () => settings, isReviewing,
    buildQuery, buildQueryAny, ankiErrorMessage, createBtn, createCounter, createImagePanel,
  };
})();
