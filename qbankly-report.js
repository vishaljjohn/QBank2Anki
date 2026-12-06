// QBank2Anki — QBankly "Examination Report" page
// Adds two buttons next to "Copy IDs" on /history/details:
//   Find incorrect questions — opens the questions you got wrong in the Anki browser
//   All questions            — opens every question from the test in the Anki browser
//
// QBankly only shows a question's id (the "Q ID" row) while its card is expanded in
// the Question Review section, so the first click reads the ids by opening each card
// in turn, then puts the page back exactly as it was (section, filter, scroll, cards).
// The ids are cached for the report, so the second button is instant.

(function () {
  'use strict';

  const LOG         = (...a) => console.log('[QB2A-report]', ...a);
  const WRAP_ID     = 'qb2a-report-buttons';
  const REPORT_PATH = /^\/history\/details/;
  const FLASH_MS    = 3500;

  LOG('Loaded —', location.href);

  const alive = Q2A.alive;

  // ── Small helpers ─────────────────────────────────────────────────────────
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Poll until fn() returns something truthy (or the timeout passes → null).
  async function waitFor(fn, timeout = 3000, step = 40) {
    const t0 = Date.now();
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() - t0 > timeout) return null;
      await sleep(step);
    }
  }

  const norm   = (e) => e.textContent.trim().replace(/\s+/g, ' ');
  const byText = (sel, re, visibleOnly = false) =>
    [...document.querySelectorAll(sel)].find((e) => re.test(norm(e)) && (!visibleOnly || e.getClientRects().length));

  // ── Reading the page ──────────────────────────────────────────────────────
  const SECTION_RE = /^(Report Overview|Question Review|Subject Analysis)$/;
  const FILTER_RE  = /^(All|Incorrect|Correct|Marked)\s*\d*$/;

  const sectionButtons = () => [...document.querySelectorAll('button')].filter((b) => SECTION_RE.test(norm(b)));
  const filterButtons  = () => [...document.querySelectorAll('button')].filter((b) => FILTER_RE.test(norm(b)));

  // The section button with a filled background is the active one.
  const activeSection = () =>
    sectionButtons().find((b) => getComputedStyle(b).backgroundColor !== 'rgba(0, 0, 0, 0)') || null;
  const activeFilter = () => filterButtons().find((b) => b.getAttribute('aria-pressed') === 'true') || null;

  // One header per question: <div class="card"><div class="card-header" role="button">…
  const headers = () => [...document.querySelectorAll('div.card > [role="button"]')]
    .filter((h) => /^(incorrect|correct|omitted|unanswered)$/i.test(badgeText(h.parentElement) || ''));

  // Header badge: "Incorrect" / "Correct" (the page shows it upper-cased with CSS).
  function badgeText(card) {
    const b = [...card.querySelectorAll('*')].find(
      (e) => e.children.length === 0 && /^(incorrect|correct|omitted|unanswered)$/i.test(e.textContent.trim())
    );
    return b ? b.textContent.trim().toLowerCase() : null;
  }

  // The id row only exists while the card is expanded:  Q ID  4136
  function readQid(card) {
    const label = [...card.querySelectorAll('span')].find(
      (s) => s.children.length === 0 && /^Q\s*ID$/i.test(s.textContent.trim())
    );
    if (!label) return null;
    const m = label.parentElement.textContent.replace(label.textContent, '').trim().match(/^\d+$/);
    return m ? m[0] : null;
  }

  const scroller = () => document.scrollingElement || document.documentElement;

  // ── Collecting the ids ────────────────────────────────────────────────────
  // Returns { items: [{ qid, status }], total } or throws with a readable message.
  async function collect(progress) {
    // Remember where the user was by NAME (not element), so it survives re-renders
    const labelOf     = (b) => norm(b).replace(/\d+$/, '').trim();          // "Incorrect 4" → "Incorrect"
    const prevSection = activeSection() ? norm(activeSection()) : null;
    const prevFilter  = activeFilter()  ? labelOf(activeFilter()) : null;
    const prevScroll  = scroller().scrollTop;
    const findSection = (label) => sectionButtons().find((b) => norm(b) === label);
    const findFilter  = (label) => filterButtons().find((b) => labelOf(b) === label);

    try {
      // 1. Question Review must be showing (its filter tabs only exist in that section)
      if (!filterButtons().length) {
        const nav = findSection('Question Review');
        if (!nav) throw new Error('Could not find the "Question Review" section on this page.');
        nav.click();
        if (!(await waitFor(() => filterButtons().length, 6000))) throw new Error('Could not open the Question Review section.');
      }

      // 2. …and it must be listing ALL questions, not just the Incorrect/Correct filter
      //    (checked before waiting for cards: a filter with no matches shows none at all)
      let allBtn = findFilter('All');
      if (allBtn && allBtn.getAttribute('aria-pressed') !== 'true') { allBtn.click(); await sleep(200); }
      if (!(await waitFor(() => headers().length, 6000))) throw new Error('No questions found in Question Review.');
      allBtn = findFilter('All');
      const total = parseInt((allBtn ? norm(allBtn) : '').replace(/\D/g, ''), 10) || headers().length;

      // 3. Read each id (expand → read → collapse), one card at a time.
      //    Cards are looked up by position each time rather than held on to, so this
      //    still works if the page re-renders the list when a card is toggled.
      const items = [];
      const count = headers().length;
      const cardAt  = (i) => headers()[i]?.parentElement || null;
      const isOpen  = (card) => !!card && (card.children.length > 1 || !!readQid(card));

      for (let i = 0; i < count; i++) {
        progress(`Reading ${i + 1}/${count}…`);
        let card = cardAt(i);
        if (!card) { LOG('Card', i + 1, 'disappeared'); continue; }

        const status = badgeText(card);
        let qid = readQid(card);
        if (!qid) {                                   // collapsed → open it, read, close it again
          headers()[i]?.click();
          qid = await waitFor(() => { const c = cardAt(i); return c && readQid(c); }, 3000);
          card = cardAt(i);
          if (isOpen(card)) headers()[i]?.click();    // only close what we opened
          await waitFor(() => !isOpen(cardAt(i)), 1500);
        }
        if (qid) items.push({ qid, status });
        else     LOG('No Q ID found for card', i + 1);
      }
      return { items, total };
    } finally {
      // 4. Put the page back the way it was (filter first: it disappears with the section)
      const nowFilter = activeFilter();
      if (prevFilter && (!nowFilter || labelOf(nowFilter) !== prevFilter)) { findFilter(prevFilter)?.click(); await sleep(150); }
      const nowSection = activeSection();
      if (prevSection && (!nowSection || norm(nowSection) !== prevSection)) { findSection(prevSection)?.click(); await sleep(150); }
      scroller().scrollTop = prevScroll;
    }
  }

  // ids are cached per report so the second button doesn't re-read every card
  let cache = null;   // { key, items }
  const reportKey = () => location.pathname + location.search;

  // ── Buttons ───────────────────────────────────────────────────────────────
  let busy = false;

  // Any new text cancels a pending "flash" reset, so messages can't cut each other short
  const setText = (btn, text) => { clearTimeout(btn._flashTimer); btn._text.textContent = text; };
  const getText = (btn) => btn._text.textContent;

  function flash(btn, text) {
    setText(btn, text);
    btn._flashTimer = setTimeout(() => { if (btn.isConnected) setText(btn, btn._label); }, FLASH_MS);
  }

  async function run(kind, btn) {
    if (busy || !alive()) return;
    busy = true;
    const label = btn._label;
    // Set once sendMessage has registered its callback without throwing — from that point
    // on, busy is cleared by the callback (see below) rather than by the outer finally, so a
    // fast double-click while the button still says "Opening…" can't fire guiBrowse twice.
    let asyncStarted = false;
    try {
      let items;
      if (cache && cache.key === reportKey()) {
        items = cache.items;
      } else {
        setText(btn, 'Reading…');
        const res = await collect((t) => setText(btn, t));
        items = res.items;
        if (!items.length) { flash(btn, 'No question IDs found'); return; }
        if (items.length === res.total) cache = { key: reportKey(), items };
        else LOG(`Read ${items.length} of ${res.total} questions — not caching`);
      }

      const chosen = kind === 'missed' ? items.filter((i) => i.status === 'incorrect') : items;
      // Get every question's hover preview ready (preview.js) — the ones just chosen first —
      // so reviewing them afterwards is instant.
      Q2A.prefetchPreviews?.([...chosen, ...items].map((i) => i.qid));
      if (!chosen.length) { flash(btn, kind === 'missed' ? 'No incorrect questions' : 'No questions'); return; }

      const query = Q2A.buildQueryAny(chosen.map((i) => i.qid));
      LOG(`${kind}: ${chosen.length} question(s) →`, query);
      setText(btn, 'Opening…');

      chrome.runtime.sendMessage({ action: 'ankiBrowse', query }, (res) => {
        try {
          const err = chrome.runtime.lastError?.message || res?.error;
          if (err) {
            setText(btn, label);
            alert(Q2A.ankiErrorMessage('QBank2Anki', 'https://qbankly.app', err));
            return;
          }
          // The Step is shown because searching the wrong one is the usual reason for "0 cards"
          const step  = Q2A.getStep();
          const cards = Array.isArray(res?.result) ? res.result.length : null;
          flash(btn, cards === null ? `Opened in Anki · Step ${step}`
                   : cards === 0    ? `No cards found · Step ${step}`
                   :                  `Opened ${cards} card${cards === 1 ? '' : 's'} · Step ${step}`);
        } catch (_) { /* context invalidated */ }
        finally { busy = false; }
      });
      asyncStarted = true;   // callback above now owns clearing busy
    } catch (e) {
      LOG('failed:', e.message);
      setText(btn, label);
      alert('QBank2Anki — ' + e.message);
    } finally {
      if (!asyncStarted) {
        busy = false;
        // "Opening…" only appears once asyncStarted is true, so this only ever
        // resets a leftover "Reading…" — the early-return paths already set their
        // own message via flash(), which this leaves alone.
        if (btn.isConnected && (getText(btn) === 'Reading…' || /^Reading \d/.test(getText(btn)))) setText(btn, label);
      }
    }
  }

  function makeButton(kind, label, title) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn._label = label;

    // Anki logo, so these read as Anki actions next to QBankly's own buttons
    const text = document.createElement('span');
    text.textContent = label;
    btn._text = text;
    try {
      const logo = document.createElement('img');
      logo.src = chrome.runtime.getURL('icons/anki.png');
      logo.alt = '';
      Object.assign(logo.style, { width: '18px', height: '18px', marginRight: '8px', flex: '0 0 auto' });
      btn.append(logo, text);
    } catch (_) {
      btn.append(text);   // extension context gone — the label alone still works
    }
    btn.title = title;
    const base = { background: 'transparent', color: '#2c3e50' };
    Object.assign(btn.style, {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      border: '2px solid #2c3e50', padding: '8px 16px', cursor: 'pointer',
      font: 'inherit', fontSize: '12px', fontWeight: '600', letterSpacing: '0.05em',
      textTransform: 'uppercase', whiteSpace: 'nowrap', transition: 'background .12s, color .12s', ...base,
    });
    btn.addEventListener('mouseenter', () => { btn.style.background = '#2c3e50'; btn.style.color = '#fff'; });
    btn.addEventListener('mouseleave', () => { btn.style.background = base.background; btn.style.color = base.color; });
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); run(kind, btn); });
    return btn;
  }

  // ── Injection ─────────────────────────────────────────────────────────────
  function removeButtons() { document.getElementById(WRAP_ID)?.remove(); }

  function ensureButtons() {
    if (!alive()) { shutdown(); return; }
    if (!REPORT_PATH.test(location.pathname)) { removeButtons(); return; }
    if (document.getElementById(WRAP_ID)?.isConnected) return;

    // The row holding "Copy IDs" and "Review in test mode" / "Resume test". The page
    // has a second, hidden "Copy IDs" for small screens, so only the visible one counts.
    const anchor = byText('button', /^Copy IDs$/i, true) || byText('a, button', /^(Review in test mode|Resume test)$/i, true);
    const row = anchor?.closest('div.flex');   // nearest ancestor that is a flex row
    if (!row) return;

    const wrap = document.createElement('div');
    wrap.id = WRAP_ID;
    Object.assign(wrap.style, { display: 'flex', gap: '8px', alignItems: 'stretch' });
    wrap.append(
      makeButton('missed', 'Find incorrect questions', 'Open the questions you got wrong in the Anki browser'),
      makeButton('all',    'All questions',         'Open every question from this test in the Anki browser'),
    );
    row.insertBefore(wrap, row.firstChild);
    LOG('Buttons injected');
  }

  function shutdown() {
    mo.disconnect();
    clearTimeout(timer);
    removeButtons();
    LOG('Shutdown');
  }

  // ── Boot ──────────────────────────────────────────────────────────────────
  // QBankly is a single-page app: the report renders after we load and can be
  // re-rendered later, so keep the buttons in place with a light observer.
  let timer = null;
  const mo = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(ensureButtons, 200);
  });
  mo.observe(document.body, { childList: true, subtree: true });
  setTimeout(ensureButtons, 300);
})();
