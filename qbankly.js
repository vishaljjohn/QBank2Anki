// QBank2Anki — QBankly content script
// Shared logic (settings, query, button click, card count, prefetch) is in shared.js.
// Finds "Question Id: XXXX" on QBankly and replaces it with a clickable
// "Open in Anki: XXXX" button that also shows the matching card count.
// The original element is hidden (not removed) and restored on cleanup.

(function () {
  'use strict';

  const BTN_ID  = 'qb2a-open-anki';
  const LOG     = (...a) => console.log('[QB2A]', ...a);
  const SKIP    = new Set(['SCRIPT','STYLE','NOSCRIPT','IFRAME','SVG','svg','HEAD','META','LINK']);   // SVG tags are lower-case in HTML pages
  const QID_RE  = /(?:QId|Question[\s ]+Id(?:entifier)?)[\s ]*:?[\s ]*(\d+)/i;
  const ITEM_RE = /(?:Item|Question)\s*:?\s*(\d+)\s+of\s+\d+/i;
  const MAX_QID_TEXT = 120;   // the real element is just "Question Id: 12345"

  LOG('Loaded —', location.href);

  const alive = Q2A.alive;

  // ── State ─────────────────────────────────────────────────────────────────
  let lastQid       = null;
  let lastItemNum   = null;
  let tries         = 0;
  let hiddenElement = null;
  let debounce      = null;

  // Card count / retry / prefetch live in shared.js.
  // qidCache maps itemNum → qid so neighbouring items can be prefetched
  // (needs an "Item: X of N" / "Question X of N" counter on the page).
  const counter = Q2A.createCounter({
    btnId:       BTN_ID,
    getLastQid:  () => lastQid,
    getLastItem: () => lastItemNum,
    log:         LOG,
  });

  const images = Q2A.createImagePanel({ log: LOG });

  Q2A.onStepChange(() => {
    lastQid = null; lastItemNum = null;
    tries = 0;
    counter.clear();   // stale counts from old step are invalid
    images.clear();
    removeBtn();
    update();
  });

  function getCurrentItemNum() {
    const m = document.body.textContent.match(ITEM_RE);
    return m ? m[1] : null;
  }

  // ── Button ────────────────────────────────────────────────────────────────
  function createBtn(qid) {
    return Q2A.createBtn({
      id:     BTN_ID,
      qid,
      site:   'QBank2Anki',
      origin: 'https://qbankly.app',
      log:    LOG,
      hoverBg: '#e8f0fe',
      style: {
        display:        'inline-block',
        padding:        '1px 6px',
        background:     '#ffffff',
        color:          '#1558d6',
        border:         '1px solid #a8c4f0',
        borderRadius:   '3px',
        fontSize:       '11px',
        fontFamily:     'inherit',
        fontWeight:     '500',
        textDecoration: 'underline',
        lineHeight:     '1.6',
        boxShadow:      '0 1px 2px rgba(0,0,0,0.15)',
      },
    });
  }

  function removeBtn() {
    counter.cancelRetry();
    document.getElementById(BTN_ID)?.remove();
    if (hiddenElement) {
      if (hiddenElement.isConnected) hiddenElement.style.display = '';
      hiddenElement = null;
    }
  }

  // ── Find "Question Id: X" ─────────────────────────────────────────────────
  // Returns { element, qid } — the smallest element whose textContent matches.
  //
  // Two guards stop this from ever picking a big container (and then hiding it):
  //   • elements that contain our own button are skipped — those are ancestors of
  //     the element we already replaced, which QBankly re-renders in place
  //   • matches longer than MAX_QID_TEXT are ignored — the real element is just
  //     "Question Id: 12345"
  function findQidElement() {
    // Cheap early-out for pages with no question id (history, reports, dashboard…):
    // one regex over the page text instead of walking every element.
    if (!QID_RE.test(document.body?.textContent || '')) return null;

    const btn = document.getElementById(BTN_ID);
    let best = null, bestLen = Infinity;

    for (const el of document.querySelectorAll('*')) {
      if (el === btn) continue;
      if (SKIP.has(el.tagName)) continue;
      if (btn && el.contains(btn)) continue;
      if (hiddenElement && hiddenElement.contains(el)) continue;
      const text = el.textContent;
      if (!text || text.length >= bestLen || text.length > MAX_QID_TEXT) continue;
      const m = text.match(QID_RE);
      if (m) { bestLen = text.length; best = { element: el, qid: m[1] }; }
    }

    if (best) LOG('Found qid:', best.qid);
    else      LOG('Not found. Snippet:', document.body?.textContent?.slice(0, 200));
    return best;
  }

  function injectBtn(element, qid) {
    removeBtn();
    const btn = createBtn(qid);

    // Replace the "Question Id: X" element with our button
    if (element.parentElement) {
      hiddenElement         = element;
      element.style.display = 'none';
      element.insertAdjacentElement('beforebegin', btn);
      LOG('Injected — qid:', qid, '| query:', Q2A.buildQuery(qid));
    } else {
      // Fallback: fixed overlay
      const rect = element.getBoundingClientRect();
      Object.assign(btn.style, { position: 'fixed', top: rect.top + 'px', left: rect.left + 'px', zIndex: '2147483647' });
      document.body.appendChild(btn);
    }

    counter.fetch(qid);
    images.load(qid);
  }

  // ── Main update ───────────────────────────────────────────────────────────
  function update() {
    if (!alive()) { shutdown(); return; }

    const btnInDom = !!document.getElementById(BTN_ID);

    // QBankly re-renders the element we replaced IN PLACE when you go to the next
    // question, so if it is still on the page and still shows a question id, that
    // element is the one to use — no document scan, and never a different element.
    let r = null;
    if (hiddenElement?.isConnected) {
      const m = hiddenElement.textContent.match(QID_RE);
      if (m) {
        // React may reset inline styles; make sure the original stays hidden.
        if (hiddenElement.style.display !== 'none') hiddenElement.style.display = 'none';
        r = { element: hiddenElement, qid: m[1] };
      }
    }
    if (!r) r = findQidElement();
    if (!r) { removeBtn(); images.clear(); lastQid = null; lastItemNum = null; return; }

    const curItem = getCurrentItemNum();
    if (r.qid === lastQid && btnInDom) return;   // nothing changed for this question

    // Record item→qid only when both changed together; if one of them lags behind
    // the other during React's render we would otherwise cache a wrong pair.
    const bothChanged = curItem !== null && curItem !== lastItemNum;
    lastQid     = r.qid;
    lastItemNum = curItem;
    tries       = 0;
    if (bothChanged) counter.qidCache.set(curItem, lastQid);
    injectBtn(r.element, r.qid);
  }

  // ── Retry loop ────────────────────────────────────────────────────────────
  function tryInit() {
    if (!alive()) { shutdown(); return; }
    update();
    if (!document.getElementById(BTN_ID) && tries++ < 30) setTimeout(tryInit, 300);
  }

  function shutdown() {
    mo.disconnect();
    clearInterval(urlTimer);
    clearTimeout(debounce);
    removeBtn();
    images.clear();
    LOG('Shutdown');
  }

  // ── Boot ──────────────────────────────────────────────────────────────────
  setTimeout(tryInit, 100);

  // childList for element changes, characterData for text-node mutations
  // (in case QBankly updates the QID text in place without replacing the node).
  const mo = new MutationObserver(() => {
    if (!alive()) { shutdown(); return; }
    clearTimeout(debounce);
    debounce = setTimeout(update, 100);
  });
  mo.observe(document.body, {
    childList:            true,
    subtree:              true,
    characterData:        true,
    characterDataSubtree: true,
  });

  // URL fallback for any navigation that changes the URL
  let lastUrl = location.href;
  const urlTimer = setInterval(() => {
    if (!alive()) { shutdown(); return; }
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      lastQid = null; lastItemNum = null; tries = 0;
      removeBtn();
      images.clear();
      setTimeout(tryInit, 200);
    }
  }, 500);

})();
