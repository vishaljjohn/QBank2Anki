// QBank2Anki — hover preview of a question's Anki cards (loaded right after shared.js)
//
// Hover the "Open in Anki" button and, after a short delay, a popup lists the
// question's cards, grouped by note: the note's text with the card's cloze
// highlighted, its Extra field (click to expand, with small thumbnails of its
// images — click one to enlarge it), and a badge per card with its cloze number,
// flag and state (new / learning / review / suspended / buried). Notes with an
// unsuspended card come first; notes whose cards are all suspended follow under a
// "Suspended" divider.
//
// Settings (shared.js DEFAULTS): hoverPreview (on/off), previewStatus (all /
// unsuspended / suspended), previewFlags (which flags; [] = any), previewOnlyReviewing
// (hold it back until the question is answered), previewDelay (ms).
//
// The popup stays open while the mouse is over the button or the popup itself, so it
// can be scrolled; click a note to open just that note in Anki, or the footer button
// to open every card shown. Esc, moving away, or clicking the button closes it.
//
// Suspending: the header has "Suspend all" / "Unsuspend all" (for every card shown),
// and each card badge has its own Suspend / Unsuspend button. The change is shown
// at once and then re-checked with Anki. With previewSortByFlag on, notes are ordered
// by previewFlagOrder within the unsuspended and the suspended sections.
//
// Speed: previews are kept by the background script in chrome.storage.session — memory
// only, never written to disk, cleared when Chrome closes — so a question seen earlier
// (even before a page reload, or in another tab) shows instantly. The previous / next
// questions you've visited are loaded too, and the QBankly report page pre-loads every
// question of the test once it has read their ids (Q2A.prefetchPreviews).
// The cards are fetched as soon as the button appears (nothing is shown until
// you hover, so this can't spoil anything), and then the note images are fetched one
// at a time in the background — so the popup is usually instant. A result is shown
// straight from the cache, and re-checked with Anki in the background if it is more
// than a few seconds old, so suspending or flagging a card in Anki shows up the next
// time you hover. Everything is kept in memory only — nothing is saved to disk.
//
// Card text comes from Anki as HTML. It is parsed in an inert document and rebuilt
// from a short list of harmless tags (no attributes, no scripts), inside a shadow
// root so the page's CSS can't reach it. Images are never loaded from the page:
// the background script fetches them from Anki's media folder, shrinks them, and
// hands back a data: URL.
//
// shared.js's createBtn calls Q2A.attachPreview(btn, qid) for every button it makes.

(function () {
  'use strict';
  const Q2A = globalThis.Q2A;
  if (!Q2A || Q2A.attachPreview) return;
  const { alive, buildQuery, isReviewing, getSettings, onSettingsChange } = Q2A;

  const HOST_ID        = 'q2a-preview';
  const FRESH_MS       = 4_000;     // a result younger than this isn't re-checked with Anki
  const STALE_MS       = 6 * 3600_000; // older than this, it isn't even shown while re-checking
  const MAX_CACHE      = 40;
  const CLOSE_GRACE_MS = 250;       // time to move the mouse from the button into the popup
  const GAP            = 6;         // px between button and popup
  const MARGIN         = 8;         // px kept clear of the window edge
  const THUMB_PX       = 640;       // thumbnail size asked of the background (≈2× its shown size)
  const MAX_THUMBS     = 80;        // thumbnails kept in memory
  const THUMB_CONCURRENCY = 2;      // AnkiConnect answers one request at a time; don't flood it
  const PREFETCH_DELAY_MS = 250;    // after the button appears (lets its card count go first)
  const MAX_PREFETCH_IMGS = 16;     // images fetched ahead per question
  const LIST_FRESH_MS     = 10 * 60_000;  // other questions: a saved preview younger than this isn't re-fetched
  const MAX_LIST          = 200;    // questions waiting to be pre-loaded

  // Anki's flag numbers and colours.
  const FLAGS = {
    1: { name: 'Red',       color: '#e5484d' },
    2: { name: 'Orange',    color: '#f5a524' },
    3: { name: 'Green',     color: '#30a46c' },
    4: { name: 'Blue',      color: '#3e8ef7' },
    5: { name: 'Pink',      color: '#e879d0' },
    6: { name: 'Turquoise', color: '#12b5b0' },
    7: { name: 'Purple',    color: '#8e6cf0' },
  };

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif; }
    [hidden] { display: none !important; }

    .pop { position: fixed; z-index: 2147483647; width: min(calc(480px * var(--z, 1)), calc(100vw - 16px)); display: flex; flex-direction: column;
           background: #f5f7fb; color: #1f2937; border: 1px solid rgba(15,23,42,.10); border-radius: 14px; overflow: hidden;
           box-shadow: 0 1px 2px rgba(15,23,42,.06), 0 12px 28px -6px rgba(15,23,42,.20), 0 28px 60px -16px rgba(15,23,42,.28);
           font-size: 13px; line-height: 1.5; -webkit-font-smoothing: antialiased; animation: q2a-in .14s cubic-bezier(.2,.8,.3,1); }
    .pop > * { zoom: var(--z, 1); }   /* the zoom buttons scale the contents; the frame stays in page pixels */
    .pop.above { animation-name: q2a-in-up; }
    @keyframes q2a-in    { from { opacity: 0; transform: translateY(-4px) scale(.99); } }
    @keyframes q2a-in-up { from { opacity: 0; transform: translateY(4px)  scale(.99); } }

    /* Header */
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 14px; flex: 0 0 auto;
            background: linear-gradient(135deg, #1558d6 0%, #2b6ff0 100%); color: #fff; }
    .head .title { font-size: 13px; font-weight: 650; letter-spacing: .1px; }
    .head .qid { font: 600 11px/1.6 ui-monospace, 'SF Mono', Menlo, monospace; padding: 0 7px; border-radius: 6px;
                 background: rgba(255,255,255,.18); }
    .head { flex-wrap: wrap; row-gap: 6px; }
    .head .title, .head .qid { white-space: nowrap; }
    .head .zoom { display: inline-flex; align-items: center; border-radius: 7px; border: 1px solid rgba(255,255,255,.38); overflow: hidden; }
    .head .zoom button { font: inherit; font-size: 11px; font-weight: 650; line-height: 1; height: 20px; min-width: 22px; padding: 0 5px; cursor: pointer; color: #fff;
                         background: rgba(255,255,255,.12); border: 0; transition: background .12s; }
    .head .zoom button:hover:not(:disabled) { background: rgba(255,255,255,.3); }
    .head .zoom button:disabled { opacity: .45; cursor: default; }
    .head .zoom .zpct { min-width: 38px; font-size: 10.5px; font-weight: 600; border-left: 1px solid rgba(255,255,255,.25);
                        border-right: 1px solid rgba(255,255,255,.25); }
    .head .right { margin-left: auto; flex: 1 1 auto; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px 8px; }
    .head .sum { font-size: 11.5px; font-weight: 500; opacity: .92; white-space: nowrap; }
    .head .acts { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; }
    .head .acts button { font: inherit; font-size: 11px; font-weight: 650; padding: 2px 9px; border-radius: 7px; cursor: pointer;
                         white-space: nowrap; color: #fff; background: rgba(255,255,255,.16); border: 1px solid rgba(255,255,255,.38);
                         transition: background .12s; }
    .head .acts button:hover:not(:disabled) { background: rgba(255,255,255,.3); }
    .head .acts button:disabled { opacity: .55; cursor: default; }
    .head .undo { font: inherit; font-size: 11px; font-weight: 650; padding: 2px 9px; border-radius: 7px; cursor: pointer;
                  white-space: nowrap; color: #1558d6; background: #fff; border: 1px solid #fff; transition: filter .12s; }
    .head .undo:hover:not(:disabled) { filter: brightness(.95); }
    .head .undo:disabled { opacity: .55; cursor: default; }

    /* Stats + filter bar */
    .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 7px 14px; flex: 0 0 auto;
           background: #fff; border-bottom: 1px solid #e8ecf2; font-size: 11.5px; color: #5b6576; }
    .stat { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
    .stat b { color: #1f2937; font-weight: 650; }
    .chips { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-left: auto; }
    .chip { display: inline-flex; align-items: center; gap: 4px; padding: 0 7px; line-height: 18px; border-radius: 999px;
            background: #eef3fd; color: #2a4f9e; font-size: 10.5px; font-weight: 550; white-space: nowrap; }
    .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; }
    .dot.none { background: transparent; box-shadow: inset 0 0 0 1.5px #9aa3b2; }
    .dot.active { background: #3b82f6; }
    .dot.susp   { background: #f0b429; }

    /* List */
    .body { overflow-y: auto; overscroll-behavior: contain; min-height: 0; flex: 1 1 auto; padding: 8px;
            display: flex; flex-direction: column; gap: 6px; scrollbar-width: thin; scrollbar-color: #c9d1de transparent; }
    .body::-webkit-scrollbar { width: 10px; }
    .body::-webkit-scrollbar-thumb { background: #c9d1de; border-radius: 10px; border: 3px solid transparent; background-clip: padding-box; }
    .body::-webkit-scrollbar-thumb:hover { background-color: #aab4c4; }
    .divider { display: flex; align-items: center; gap: 8px; margin: 4px 4px 0; font-size: 10.5px; font-weight: 650;
               text-transform: uppercase; letter-spacing: .6px; color: #8a6d1c; }
    .divider::after { content: ''; flex: 1; height: 1px; background: #eadfbe; }

    .note { position: relative; flex: 0 0 auto; padding: 10px 12px 9px 15px; border-radius: 10px; cursor: pointer;
            background: #fff; border: 1px solid #e4e9f1; transition: border-color .12s, box-shadow .12s; }
    .note::before { content: ''; position: absolute; left: 0; top: 9px; bottom: 9px; width: 3px; border-radius: 0 3px 3px 0; background: #3b82f6; }
    .note:hover { border-color: #bcd0f3; box-shadow: 0 3px 10px -2px rgba(21,88,214,.16); }
    .note.susp { background: #fdfdfb; }
    .note.susp::before { background: #f0b429; }
    .note.susp .text { color: #5b6576; }
    .note.susp .cz.on { background: #f6efd9; color: #6d560f; }

    .text { color: #1f2937; overflow-wrap: anywhere; }
    .text ul, .text ol, .extra-body ul, .extra-body ol { margin: 3px 0; padding-left: 20px; }
    .text table, .extra-body table { border-collapse: collapse; margin: 4px 0; font-size: 12px; }
    .text td, .text th, .extra-body td, .extra-body th { border: 1px solid #e1e6ee; padding: 2px 6px; vertical-align: top; }
    .text hr, .extra-body hr { border: 0; border-top: 1px solid #e8ecf2; margin: 6px 0; }
    .cz { background: #f1f3f6; border-radius: 4px; padding: 0 2px; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
    .cz.on { background: #e3ecfd; color: #1748a8; font-weight: 650; padding: 0 3px; }

    .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-top: 8px; }
    .badge { display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 8px; border-radius: 999px;
             font-size: 11px; font-weight: 550; white-space: nowrap; background: #eef1f5; color: #3c4a60; }
    .badge .c { font: 700 10.5px ui-monospace, 'SF Mono', Menlo, monospace; opacity: .85; }
    .badge.new  { background: #e7effd; color: #1d4fb8; }
    .badge.lrn  { background: #fdf0e2; color: #9a520c; }
    .badge.rev  { background: #e3f5ea; color: #19703f; }
    .badge.susp { background: #fbf1cf; color: #775a00; }
    .badge.bur  { background: #ececef; color: #5f6368; }
    .cardctl { display: inline-flex; align-items: center; gap: 3px; }
    .sbtn { font: inherit; font-size: 10.5px; font-weight: 600; height: 20px; padding: 0 7px; border-radius: 999px; cursor: pointer;
            white-space: nowrap; background: #fff; color: #5b6576; border: 1px solid #d9dfe8; transition: background .12s, color .12s, border-color .12s; }
    .sbtn:hover:not(:disabled) { background: #fbf1cf; color: #775a00; border-color: #ecd68f; }
    .sbtn.un:hover:not(:disabled) { background: #e7effd; color: #1d4fb8; border-color: #bcd0f3; }
    .sbtn:disabled { opacity: .5; cursor: default; }
    .deck { margin-left: auto; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
            font: inherit; font-size: 10.5px; color: #98a1b0; background: none; border: 1px solid transparent;
            border-radius: 6px; padding: 1px 6px; cursor: pointer; transition: background .12s, color .12s, border-color .12s; }
    .deck::after { content: ' \\25BE'; opacity: .7; }
    .deck:hover:not(:disabled), .deck.open { background: #eef3fd; color: #1558d6; border-color: #bcd0f3; }
    .deck:disabled { opacity: .5; cursor: default; }

    /* Deck menu */
    .dmenu { margin-top: 7px; border: 1px solid #d7e1f2; border-radius: 8px; background: #fff; cursor: default;
             box-shadow: 0 4px 14px -4px rgba(21,88,214,.18); overflow: hidden; }
    .dmenu input { display: block; width: 100%; box-sizing: border-box; font: inherit; font-size: 12px; padding: 6px 9px;
                   border: 0; border-bottom: 1px solid #e8ecf2; outline: none; color: #1f2937; background: #f8fafc; }
    .dmenu ul { list-style: none; margin: 0; padding: 3px; max-height: 190px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
    .dmenu li { padding: 4px 8px; border-radius: 6px; font-size: 11.5px; color: #5b6576; cursor: pointer;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dmenu li b { color: #1f2937; font-weight: 600; }
    .dmenu li.cur { color: #1558d6; }
    .dmenu li.cur b { color: #1558d6; }
    .dmenu li.cur::before { content: '\\2713  '; }
    .dmenu li.sel { background: #e7effd; }
    .dmenu li.new b { color: #1558d6; }
    .dmenu .dhead { padding: 5px 8px 2px; font-size: 9.5px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase;
                    color: #98a1b0; cursor: default; }
    .dmenu .dhead:hover { background: none; }
    .dmenu .dmsg { padding: 8px 10px; font-size: 11.5px; color: #8a94a6; }
    .dmenu .dmsg.ferr { color: #b3261e; }

    /* Editor (⌘/Ctrl-click the text or the Extra) */
    .edit { margin: 2px 0 0; cursor: default; }
    .edit .elabel { font-size: 10.5px; font-weight: 650; letter-spacing: .4px; text-transform: uppercase; color: #8a94a6; margin-bottom: 4px; }
    .edit textarea { display: block; width: 100%; min-height: 64px; max-height: 260px; resize: vertical; box-sizing: border-box;
                     font: 12.5px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1f2937;
                     padding: 7px 9px; border: 1px solid #bcd0f3; border-radius: 8px; background: #fbfcfe; outline: none;
                     box-shadow: 0 0 0 3px rgba(21,88,214,.10); }
    .edit textarea:disabled { opacity: .6; }
    .edit .ebar { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
    .edit .ehint { font-size: 10.5px; color: #98a1b0; margin-right: auto; }
    .edit .ehint.ferr { color: #b3261e; }
    .edit button { font: inherit; font-size: 11px; font-weight: 650; padding: 3px 10px; border-radius: 7px; cursor: pointer; white-space: nowrap; }
    .edit .ecancel { color: #5b6576; background: #fff; border: 1px solid #d9dfe8; }
    .edit .ecancel:hover:not(:disabled) { background: #f3f5f9; }
    .edit .esave { color: #fff; background: linear-gradient(135deg, #1558d6, #2b6ff0); border: 0; box-shadow: 0 1px 2px rgba(21,88,214,.35); }
    .edit .esave:hover:not(:disabled) { filter: brightness(1.07); }
    .edit button:disabled { opacity: .5; cursor: default; }

    /* Extra */
    details.extra { margin-top: 6px; font-size: 12.5px; color: #374151; }
    details.extra summary { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; list-style: none; user-select: none;
                            font-size: 11.5px; font-weight: 650; color: #1558d6; padding: 1px 7px 1px 4px; margin-left: -4px; border-radius: 6px; }
    details.extra summary::-webkit-details-marker { display: none; }
    details.extra summary:hover { background: #eef3fd; }
    details.extra summary::before { content: ''; width: 0; height: 0; border-left: 5px solid currentColor;
                                    border-top: 4px solid transparent; border-bottom: 4px solid transparent; transition: transform .12s; }
    details.extra[open] summary::before { transform: rotate(90deg); }
    details.extra summary .n { font-weight: 500; color: #8a94a6; }
    .extra-body { margin-top: 5px; padding: 7px 10px; background: #f8fafc; border: 1px solid #edf0f5; border-radius: 8px; overflow-wrap: anywhere; }

    /* Images */
    .thumb { display: inline-block; vertical-align: middle; max-width: 100%; max-height: 150px; margin: 3px 2px;
             border-radius: 6px; border: 1px solid #e1e6ee; background: #fff; cursor: zoom-in;
             transition: transform .12s, box-shadow .12s; }
    .thumb:hover { transform: scale(1.02); box-shadow: 0 4px 14px rgba(15,23,42,.18); }
    .text .thumb { max-height: 90px; }
    .text .ph { width: 90px; height: 60px; }
    .ph { display: inline-block; vertical-align: middle; width: 120px; height: 80px; margin: 3px 2px; border-radius: 6px;
          background: linear-gradient(90deg, #eef1f5 25%, #f7f9fb 50%, #eef1f5 75%); background-size: 200% 100%;
          animation: shimmer 1.1s linear infinite; }
    @keyframes shimmer { to { background-position: -200% 0; } }
    .img { display: inline-flex; align-items: center; gap: 4px; vertical-align: middle; font-size: 10.5px; color: #8a94a6;
           border: 1px dashed #cfd5df; border-radius: 5px; padding: 0 6px; margin: 0 1px; line-height: 18px; }

    /* Empty / loading / error states */
    .msg { padding: 22px 18px; text-align: center; color: #5b6576; font-size: 12.5px; line-height: 1.55; }
    .msg b { display: block; color: #1f2937; font-size: 13px; margin-bottom: 2px; }
    .msg small { display: block; margin-top: 6px; color: #98a1b0; font-size: 11px; }
    .msg.err b { color: #b3261e; }
    .spin { display: inline-block; width: 13px; height: 13px; margin-right: 8px; vertical-align: -2px; border-radius: 50%;
            border: 2px solid #d5def0; border-top-color: #1558d6; animation: spin .7s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }

    /* Footer */
    .foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px 8px 14px; flex: 0 0 auto;
            background: #fff; border-top: 1px solid #e8ecf2; font-size: 11px; color: #8a94a6; }
    .foot button { font: inherit; font-size: 12px; font-weight: 650; padding: 5px 12px; border-radius: 8px; cursor: pointer; white-space: nowrap;
                   border: 0; color: #fff; background: linear-gradient(135deg, #1558d6, #2b6ff0);
                   box-shadow: 0 1px 2px rgba(21,88,214,.35); transition: filter .12s, box-shadow .12s; }
    .foot button:hover { filter: brightness(1.07); box-shadow: 0 3px 10px rgba(21,88,214,.35); }
    .foot .ferr { color: #b3261e; }

    /* Enlarged image */
    .lb { position: fixed; inset: 0; z-index: 2147483647; display: flex; flex-direction: column; align-items: center; justify-content: center;
          gap: 10px; background: rgba(15,23,42,.82); cursor: zoom-out; }
    .lb img { max-width: 94vw; max-height: 88vh; object-fit: contain; border-radius: 8px; background: #fff;
              box-shadow: 0 20px 60px rgba(0,0,0,.45); }
    .lb .cap { color: rgba(255,255,255,.8); font-size: 12px; max-width: 90vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  `;

  // ── State ─────────────────────────────────────────────────────────────────
  const cache    = new Map();   // query → { t, data }
  const inflight = new Map();   // query → Promise
  let host = null, pop = null, lightbox = null;
  let curBtn = null;
  let lastPt = null;            // where the mouse was last seen over the enlarged image
  let lastAttached = null;      // { btn, qid } — the newest button, to prefetch again after a settings change
  let openTimer = null, closeTimer = null, watchTimer = null;
  let token = 0;                // bumps on every show/hide so stale replies are ignored
  let curParts = null;          // the open popup's parts
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const MOD = IS_MAC ? '\u2318' : 'Ctrl+';

  // Undo: the edits and deck moves made from the popup on this page, newest last.
  //   { kind: 'edit', noteId, field, which, before, after, label }
  //   { kind: 'deck', moves: [{ cardId, deck }]  (where each card was), noteId, label }
  const undoStack = [];
  const MAX_UNDO  = 50;

  // ── Helpers ───────────────────────────────────────────────────────────────
  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function flagDot(n) {
    const d = el('span', 'dot' + (n ? '' : ' none'));
    if (n && FLAGS[n]) d.style.background = FLAGS[n].color;
    return d;
  }

  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // The question's query narrowed by the preview settings.
  function filterQuery(base, s) {
    const parts = [base];
    if (s.previewStatus === 'unsuspended') parts.push('-is:suspended');
    if (s.previewStatus === 'suspended')   parts.push('is:suspended');
    const flags = normFlags(s.previewFlags);
    if (flags.length && flags.length < 8) {
      parts.push(flags.length === 1 ? `flag:${flags[0]}` : '(' + flags.map((f) => `flag:${f}`).join(' or ') + ')');
    }
    return parts.join(' ');
  }

  function normFlags(v) {
    return [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 7))]
      .sort((a, b) => a - b);
  }

  function filtered(s) {
    const f = normFlags(s.previewFlags);
    return s.previewStatus === 'unsuspended' || s.previewStatus === 'suspended' || (f.length > 0 && f.length < 8);
  }

  function send(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          const err = chrome.runtime.lastError?.message || res?.error;
          if (err) reject(new Error(err)); else resolve(res?.result);
        });
      } catch (e) { reject(e); }
    });
  }

  // ── Card data ─────────────────────────────────────────────────────────────
  // Ask Anki (repeated hovers share one request) and cache the answer.
  function fetchCards(base, query) {
    if (inflight.has(query)) return inflight.get(query);
    const s = getSettings();
    const filter = { status: s.previewStatus, flags: normFlags(s.previewFlags) };
    const p = send({ action: 'ankiPreview', base, query, filter }).then((data) => {
      if (!data || !Array.isArray(data.notes)) throw new Error('Unexpected reply from the extension');
      remember(query, Date.now(), data);
      return data;
    });
    inflight.set(query, p);
    const done = () => inflight.delete(query);
    p.then(done, done);
    return p;
  }

  function remember(query, t, data) {
    const old = cache.get(query);
    if (old && old.t > t) return;
    cache.delete(query);   // re-insert so it counts as the newest
    cache.set(query, { t, data });
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  }

  function cached(query, maxAge) {
    const hit = cache.get(query);
    return hit && Date.now() - hit.t < maxAge ? hit : null;
  }

  // This page's copy, else the one the background keeps in session memory (no Anki call).
  function peek(query) {
    const hit = cached(query, STALE_MS);
    if (hit) return Promise.resolve(hit);
    return send({ action: 'previewCached', query }).then((r) => {
      if (!r || typeof r.t !== 'number' || !Array.isArray(r.data?.notes) || Date.now() - r.t >= STALE_MS) return null;
      remember(query, r.t, r.data);
      return cache.get(query);
    }, () => null);
  }

  // Get qid's preview ready: from memory if it's there, from Anki if it's missing or
  // older than maxAge. Resolves with the data (or null), never rejects.
  function ready(qid, maxAge, withThumbs) {
    if (!alive() || !getSettings().hoverPreview) return Promise.resolve(null);
    const base  = buildQuery(qid);
    const query = filterQuery(base, getSettings());
    return peek(query).then((hit) => {
      if (hit && Date.now() - hit.t < maxAge) return hit.data;
      return fetchCards(base, query).catch(() => hit?.data ?? null);
    }).then((data) => { if (data && withThumbs) prefetchThumbs(data, qid); return data; });
  }

  // ── Pre-loading other questions ───────────────────────────────────────────
  // One at a time, so the question you're on is never stuck behind a crowd of them.
  const listQueue = [];
  let   listBusy  = false;
  function prefetchPreviews(qids) {
    for (const q of qids || []) {
      const qid = String(q ?? '').trim();
      if (!/^\d+$/.test(qid) || listQueue.includes(qid)) continue;
      listQueue.push(qid);
    }
    listQueue.splice(0, Math.max(0, listQueue.length - MAX_LIST));
    pumpList();
  }
  // Ten at a time: the background finds all of them with one collection search
  // (about as fast as one question) and saves each preview to session memory.
  const LIST_BATCH = 10;
  function pumpList() {
    if (listBusy || !listQueue.length || !alive()) return;
    const s = getSettings();
    if (!s.hoverPreview) { listQueue.length = 0; return; }
    listBusy = true;
    const items = listQueue.splice(0, LIST_BATCH).map((qid) => {
      const base = buildQuery(qid);
      return { base, query: filterQuery(base, s) };
    });
    const filter = { status: s.previewStatus, flags: normFlags(s.previewFlags) };
    send({ action: 'ankiPreviewMany', items, filter, maxAge: LIST_FRESH_MS })
      .catch(() => {})
      .finally(() => { listBusy = false; pumpList(); });
  }

  // ── Thumbnails ────────────────────────────────────────────────────────────
  // Fetched through the background script (it shrinks them), a couple at a time,
  // cached by file name. ref = { file, raw }
  const thumbs       = new Map();   // file → data: URL
  const thumbPending = new Map();   // file → Promise
  const thumbMissing = new Map();   // file → Error: Anki doesn't have it — don't ask again on this page
  const thumbQueue   = [];
  let   thumbActive  = 0;

  // urgent — it's on screen now: goes ahead of prefetches. Prefetches only use one
  // of the slots, so an on-screen image never waits behind two of them.
  function loadThumb(ref, urgent = true, qid = null) {
    if (thumbs.has(ref.file)) return Promise.resolve(thumbs.get(ref.file));
    if (thumbMissing.has(ref.file)) return Promise.reject(thumbMissing.get(ref.file));
    if (thumbPending.has(ref.file)) {
      if (urgent) {
        const i = thumbQueue.findIndex((j) => j.ref.file === ref.file);
        if (i >= 0 && !thumbQueue[i].urgent) thumbQueue[i].urgent = true;
        pumpThumbs();
      }
      return thumbPending.get(ref.file);
    }
    const p = new Promise((resolve, reject) => { thumbQueue.push({ ref, urgent, qid, tries: 0, resolve, reject }); });
    thumbPending.set(ref.file, p);
    const done = () => { if (thumbPending.get(ref.file) === p) thumbPending.delete(ref.file); };
    p.then(done, done);
    pumpThumbs();
    return p;
  }

  function nextThumbJob() {
    const u = thumbQueue.findIndex((j) => j.urgent);
    if (u >= 0) return thumbQueue.splice(u, 1)[0];
    if (thumbActive === 0 && thumbQueue.length) return thumbQueue.shift();   // prefetch: one at a time
    return null;
  }

  function pumpThumbs() {
    while (thumbActive < THUMB_CONCURRENCY) {
      const job = nextThumbJob();
      if (!job) return;
      thumbActive++;
      send({ action: 'ankiMedia', file: job.ref.file, raw: job.ref.raw, thumb: THUMB_PX }).then(
        (url) => {
          thumbActive--;
          if (typeof url !== 'string') { job.reject(new Error('Empty response')); }
          else {
            thumbs.set(job.ref.file, url);
            if (thumbs.size > MAX_THUMBS) thumbs.delete(thumbs.keys().next().value);
            job.resolve(url);
          }
          pumpThumbs();
        },
        (e) => {
          thumbActive--;
          // "not found" won't change on a retry; a timeout might
          const missing = /not found/i.test(e.message);
          if (missing && thumbMissing.size < 500) thumbMissing.set(job.ref.file, e);
          if (++job.tries <= 1 && alive() && !missing) thumbQueue.push(job);
          else job.reject(e);
          pumpThumbs();
        });
    }
  }

  // Closing the popup: images still waiting go back to being prefetches.
  function demoteThumbs() {
    for (const job of thumbQueue) job.urgent = false;
  }

  // A new question: drop prefetches for other questions that haven't started.
  function dropThumbsExcept(qid) {
    for (let i = thumbQueue.length - 1; i >= 0; i--) {
      const j = thumbQueue[i];
      if (!j.urgent && j.qid !== qid) {
        thumbQueue.splice(i, 1);
        thumbPending.delete(j.ref.file);   // now, not when the rejection settles — it may be asked for again right away
        j.reject(new Error('Cancelled'));
      }
    }
  }

  // Fetch the images of the notes ahead of time — text first, then Extra.
  function prefetchThumbs(data, qid) {
    if (!data?.notes?.length) return;
    dropThumbsExcept(qid);
    const refs = [];
    for (const n of data.notes) for (const html of [n.text, n.extra]) refs.push(...imageRefs(html));
    for (const ref of refs.slice(0, MAX_PREFETCH_IMGS)) loadThumb(ref, false, qid).catch(() => {});
  }

  // The local images an HTML field refers to (same rule as imagePlaceholder).
  function imageRefs(html) {
    const out = [];
    if (!html || !/<img\b/i.test(html)) return out;
    for (const img of parse(html).querySelectorAll('img')) {
      const raw = (img.getAttribute('src') || '').trim();
      if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue;
      out.push({ file: safeDecodeURI(raw), raw });
    }
    return out;
  }

  function safeDecodeURI(s) { try { return decodeURIComponent(s); } catch { return s; } }

  // Fill a placeholder with the image, once its turn comes.
  function fillThumb(ph, ref) {
    if (ph._started) return;
    ph._started = true;
    const my = token;
    loadThumb(ref).then(
      (url) => {
        if (my !== token || !ph.isConnected) return;
        const img = el('img', 'thumb');
        img.alt = ref.file;
        img.title = `${ref.file} — click to enlarge`;
        img.addEventListener('error', () => img.replaceWith(imgMarker('image blocked by page', ref.file)));
        img.addEventListener('click', (e) => { e.stopPropagation(); lastPt = [e.clientX, e.clientY]; openLightbox(ref, url); });
        img.src = url;
        ph.replaceWith(img);
      },
      (e) => {
        if (e.message === 'Cancelled') { ph._started = false; return; }
        if (my === token && ph.isConnected) ph.replaceWith(imgMarker('image not available', `${ref.file}\n${e.message}`));
      });
  }

  function imgMarker(text, title) {
    const m = el('span', 'img', text);
    if (title) m.title = title;
    return m;
  }

  // Click a thumbnail: show it big right away, then swap in the full-size file.
  function openLightbox(ref, thumbUrl) {
    closeLightbox();
    const root = ensureHost();
    lightbox = el('div', 'lb');
    const img = el('img');
    img.src = thumbUrl;
    img.alt = ref.file;
    lightbox.append(img, el('div', 'cap', ref.file));
    lightbox.addEventListener('click', (e) => { e.stopPropagation(); closeLightbox(); });
    lightbox.addEventListener('mouseenter', cancelClose);
    lightbox.addEventListener('mousemove', (e) => { lastPt = [e.clientX, e.clientY]; });
    root.appendChild(lightbox);
    const box = lightbox;
    send({ action: 'ankiMedia', file: ref.file, raw: ref.raw })
      .then((url) => { if (lightbox === box && typeof url === 'string') img.src = url; })
      .catch(() => {});   // keep showing the thumbnail
  }

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.remove();
    lightbox = null;
    // The mouse may have moved anywhere while the image was enlarged — close unless
    // it's over the popup or the button. (:hover isn't updated until the mouse moves,
    // so go by where it was last seen.)
    if (!pop) return;
    const inside = (r) => lastPt && lastPt[0] >= r.left && lastPt[0] <= r.right && lastPt[1] >= r.top && lastPt[1] <= r.bottom;
    if (!inside(pop.getBoundingClientRect()) && !(curBtn && inside(curBtn.getBoundingClientRect()))) scheduleClose();
  }

  // ── Safe rendering of card HTML ───────────────────────────────────────────
  // Clozes become <q2a-c data-n="N">…</q2a-c> first (innermost first, so nested
  // clozes work), then the HTML is rebuilt from KEEP tags only.
  const CLOZE_RE = /\{\{c(\d+)::((?:(?!\{\{c\d+::)[\s\S])*?)(?:::((?:(?!\{\{c\d+::)[\s\S])*?))?\}\}/g;
  const KEEP = {
    B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', S: 's', STRIKE: 's', DEL: 's', SUB: 'sub', SUP: 'sup', SMALL: 'small',
    BR: 'br', HR: 'hr', DIV: 'div', P: 'div', UL: 'ul', OL: 'ol', LI: 'li', BLOCKQUOTE: 'div',
    H1: 'b', H2: 'b', H3: 'b', H4: 'b', H5: 'b', H6: 'b',
    TABLE: 'table', THEAD: 'thead', TBODY: 'tbody', TFOOT: 'tbody', TR: 'tr', TD: 'td', TH: 'th',
  };
  const DROP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'svg', 'MATH', 'math',
                        'AUDIO', 'VIDEO', 'SOURCE', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'HEAD', 'TITLE', 'META', 'LINK']);
  // Table structure outside a table would be dropped by the browser — unwrap it instead.
  const TABLE_PARTS = new Set(['THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH']);

  function markClozes(html) {
    let prev, guard = 0;
    do { prev = html; html = html.replace(CLOZE_RE, (m, n, content) => `<q2a-c data-n="${n}">${content}</q2a-c>`); }
    while (html !== prev && ++guard < 20);
    return html;
  }

  function parse(html) {
    try { return new DOMParser().parseFromString(html, 'text/html').body; }
    catch {   // e.g. a Trusted Types policy — fall back to plain text
      const d = document.implementation.createHTMLDocument('');
      d.body.textContent = html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ')
                              .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      return d.body;
    }
  }

  // Copy `src`'s children into `out`, keeping only safe structure.
  //   ctx.onOrds — cloze numbers (1-based) to highlight
  //   ctx.imgs   — collects [placeholder, ref] for every local image
  function rebuild(src, out, ctx, depth = 0, inTable = false) {
    if (depth > 40) return;
    for (const ch of src.childNodes) {
      if (ch.nodeType === Node.TEXT_NODE) { out.append(ch.data); continue; }
      if (ch.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = ch.tagName;
      if (tag === 'Q2A-C') {
        const n = Number(ch.getAttribute('data-n'));
        const span = el('span', 'cz' + (ctx.onOrds.has(n) ? ' on' : ''));
        span.title = `c${n}`;
        rebuild(ch, span, ctx, depth + 1, inTable);
        out.append(span);
      } else if (tag === 'IMG') {
        out.append(imagePlaceholder(ch, ctx));
      } else if (DROP.has(tag)) {
        continue;
      } else if (KEEP[tag] && (!TABLE_PARTS.has(tag) || inTable)) {
        const e = document.createElement(KEEP[tag]);
        if (tag === 'TD' || tag === 'TH') {
          for (const a of ['colspan', 'rowspan']) {
            const v = parseInt(ch.getAttribute(a), 10);
            if (v > 1 && v < 50) e.setAttribute(a, String(v));
          }
        }
        rebuild(ch, e, ctx, depth + 1, inTable || tag === 'TABLE');
        out.append(e);
      } else {
        rebuild(ch, out, ctx, depth + 1, inTable);   // unknown tag (span, font, a…): keep its contents only
      }
    }
  }

  // Local media files get a placeholder that becomes a thumbnail; anything else
  // (web links, data: URLs, broken tags) stays a small marker — never loaded.
  function imagePlaceholder(img, ctx) {
    const raw = (img.getAttribute('src') || '').trim();
    if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) return imgMarker('image', raw ? 'Web image — not loaded' : '');
    const ref = { file: safeDecodeURI(raw), raw };
    const ph = el('span', 'ph');
    ph.title = ref.file;
    ctx.imgs.push([ph, ref]);
    return ph;
  }

  function richText(className, html, onOrds) {
    const box = el('div', className);
    const ctx = { onOrds, imgs: [] };
    rebuild(parse(markClozes(html)), box, ctx);
    // Trim the line breaks Anki fields often start / end with
    while (box.firstChild?.nodeName === 'BR' || (box.firstChild?.nodeType === Node.TEXT_NODE && !box.firstChild.data.trim())) box.firstChild.remove();
    while (box.lastChild?.nodeName === 'BR'  || (box.lastChild?.nodeType === Node.TEXT_NODE && !box.lastChild.data.trim()))  box.lastChild.remove();
    box._imgs = ctx.imgs;
    return box;
  }

  function loadImages(box) {
    for (const [ph, ref] of box._imgs || []) fillThumb(ph, ref);
  }

  function cardState(c) {
    if (c.queue === -1)                   return { cls: 'susp', text: 'Suspended' };
    if (c.queue === -2 || c.queue === -3) return { cls: 'bur',  text: 'Buried' };
    if (c.type === 0)                     return { cls: 'new',  text: 'New' };
    if (c.type === 1 || c.type === 3)     return { cls: 'lrn',  text: c.type === 3 ? 'Relearning' : 'Learning' };
    const ivl = c.interval > 0 ? ` · ${fmtIvl(c.interval)}` : '';
    return { cls: 'rev', text: 'Review' + ivl };
  }

  function fmtIvl(days) {
    if (days < 31)  return `${days}d`;
    if (days < 365) return `${Math.round(days / 30)}mo`;
    return `${(days / 365).toFixed(days < 3650 ? 1 : 0)}y`;
  }

  // ── Popup ─────────────────────────────────────────────────────────────────
  function ensureHost() {
    if (host?.isConnected) return host.shadowRoot;
    host?.remove();
    host = document.createElement('div');
    host.id = HOST_ID;
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', null, CSS));
    document.documentElement.appendChild(host);   // outside <body>, so app re-renders can't remove it
    return root;
  }

  // Build an empty popup frame for qid; returns its parts.
  function frame(qid) {
    pop?.remove();
    const root = ensureHost();
    pop = el('div', 'pop');
    const head = el('div', 'head');
    const sum  = el('span', 'sum');
    const acts = el('span', 'acts');
    acts.hidden = true;
    const undo = el('button', 'undo', '\u21B6 Undo');
    undo.hidden = true;
    undo.addEventListener('click', (e) => { e.stopPropagation(); undoLast(); });
    const right = el('span', 'right');
    right.append(sum, acts, undo);
    head.append(el('span', 'title', 'Anki cards'), el('span', 'qid', qid), zoomControl(), right);
    const bar = el('div', 'bar');
    bar.hidden = true;
    const body = el('div', 'body');
    const foot = el('div', 'foot');
    foot.hidden = true;
    pop.append(head, bar, body, foot);
    applyZoom();   // after the header is in the popup, so the % label and buttons update too
    pop.addEventListener('mouseenter', cancelClose);
    pop.addEventListener('mouseleave', scheduleClose);
    root.appendChild(pop);
    curParts = { qid, head, sum, acts, undo, bar, body, foot, busy: false };
    refreshUndo();
    return curParts;
  }

  function showMsg(parts, nodes, cls = '') {
    parts.body.replaceChildren();
    parts.foot.hidden = true;
    parts.acts.hidden = true;
    const m = el('div', 'msg' + (cls ? ' ' + cls : ''));
    m.append(...(Array.isArray(nodes) ? nodes : [nodes]));
    parts.body.append(m);
  }

  // Stats on the left, the active filter on the right.
  function renderBar(parts, s, stats) {
    parts.bar.replaceChildren();
    if (stats) {
      for (const [n, label, cls] of [[stats.active, 'unsuspended', 'active'], [stats.susp, 'suspended', 'susp']]) {
        if (!n) continue;
        const st = el('span', 'stat');
        const b  = el('b', null, String(n));
        st.append(el('span', 'dot ' + cls), b, ` ${label}`);
        parts.bar.append(st);
      }
    }
    const chips = el('span', 'chips');
    if (s.previewStatus === 'unsuspended') chips.append(el('span', 'chip', 'Unsuspended only'));
    if (s.previewStatus === 'suspended')   chips.append(el('span', 'chip', 'Suspended only'));
    const flags = normFlags(s.previewFlags);
    if (flags.length && flags.length < 8) {
      for (const f of flags) {
        const c = el('span', 'chip');
        c.append(flagDot(f), f === 0 ? 'No flag' : FLAGS[f].name);
        chips.append(c);
      }
    }
    if (chips.childNodes.length) parts.bar.append(chips);
    parts.bar.hidden = !parts.bar.childNodes.length;
  }

  // Rendering keeps what you had open / scrolled when the cards are refreshed.
  function renderCards(parts, data, s, query) {
    parts.data = data;
    parts.query = query;
    if (parts.editing && !data.notes?.some((n) => n.noteId === parts.editing.noteId)) parts.editing = null;
    const isFiltered = filtered(s);
    parts.sum.textContent = isFiltered ? `${data.matched} of ${plural(data.total, 'card')}` : plural(data.total, 'card');

    if (!data.total) {
      renderBar(parts, s, null);
      showMsg(parts, [el('b', null, 'No cards for this question'), 'No Anki cards are tagged with this question id.']);
      return;
    }
    if (!data.matched) {
      renderBar(parts, s, null);
      showMsg(parts, [el('b', null, 'Nothing matches your filter'),
                      `None of this question’s ${plural(data.total, 'card')} match your preview filter.`,
                      el('small', null, 'Change it under QBank2Anki settings → Hover preview.')]);
      return;
    }

    const openNotes = new Set([...parts.body.querySelectorAll('details[open]')].map((d) => d._noteId));
    const scroll    = parts.body.scrollTop;

    // Unsuspended first: notes with at least one unsuspended card, then the rest.
    const isActive = (n) => n.cards.some((c) => c.queue !== -1);
    const active   = sortByFlag(data.notes.filter(isActive), s, (n) => n.cards.filter((c) => c.queue !== -1));
    const susp     = sortByFlag(data.notes.filter((n) => !isActive(n)), s, (n) => n.cards);
    const cards    = data.notes.flatMap((n) => n.cards);
    const nSusp    = cards.filter((c) => c.queue === -1).length;
    renderBar(parts, s, { active: cards.length - nSusp, susp: nSusp });
    renderActs(parts, cards);
    refreshUndo();

    parts.body.replaceChildren();
    const textBoxes = [];
    for (const note of active) parts.body.append(noteRow(parts, note, false, openNotes, textBoxes));
    if (susp.length) {
      if (active.length) parts.body.append(el('div', 'divider', `Suspended · ${susp.length}`));
      for (const note of susp) parts.body.append(noteRow(parts, note, true, openNotes, textBoxes));
    }
    parts.body.scrollTop = scroll;
    textBoxes.forEach(loadImages);
    if (parts.editing && !parts.body.querySelector('.edit')) { parts.editing = null; refreshUndo(); }   // the note is gone

    // Footer
    parts.foot.replaceChildren();
    const more = data.matched > data.shown ? ` · first ${data.shown} shown` : '';
    const info = el('span', null, `Click a note to open it in Anki · ${MOD}click to edit${more}`);
    const open = el('button', null, isFiltered ? `Open ${data.matched} in Anki` : 'Open all in Anki');
    open.addEventListener('click', (e) => { e.stopPropagation(); browse(parts, query); });
    parts.foot.append(info, open);
    parts.foot.hidden = false;
  }

  // Flag order: a full list of 0–7, the saved order first.
  function flagOrder(s) {
    const out = [];
    for (const f of Array.isArray(s.previewFlagOrder) ? s.previewFlagOrder : []) {
      const n = Number(f);
      if (Number.isInteger(n) && n >= 0 && n <= 7 && !out.includes(n)) out.push(n);
    }
    for (const n of [1, 2, 3, 4, 5, 6, 7, 0]) if (!out.includes(n)) out.push(n);
    return out;
  }

  // Notes ordered by their best-placed card's flag (ties keep Anki's order).
  //   pick(note) — the cards that count for this section
  function sortByFlag(notes, s, pick) {
    if (!s.previewSortByFlag) return notes;
    const order = flagOrder(s);
    const rank  = (c) => order.indexOf(c.flag || 0);
    return notes
      .map((n, i) => ({ n, i, r: Math.min(...pick(n).map(rank), 99) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.n);
  }

  // "Suspend all" / "Unsuspend all" in the header, for every card shown.
  function renderActs(parts, cards) {
    parts.acts.replaceChildren();
    const toSuspend   = cards.filter((c) => c.queue !== -1).map((c) => c.cardId);
    const toUnsuspend = cards.filter((c) => c.queue === -1).map((c) => c.cardId);
    for (const [ids, suspend, label] of [[toSuspend, true, 'Suspend all'], [toUnsuspend, false, 'Unsuspend all']]) {
      if (!ids.length) continue;
      const b = el('button', null, label);
      b.title = `${suspend ? 'Suspend' : 'Unsuspend'} ${plural(ids.length, 'card')} shown here`;
      b.disabled = parts.busy;
      b.addEventListener('click', (e) => { e.stopPropagation(); setSuspended(parts, ids, suspend); });
      parts.acts.append(b);
    }
    parts.acts.hidden = !parts.acts.childNodes.length;
  }

  // Suspend / unsuspend cards: show it at once, then re-check with Anki.
  function setSuspended(parts, ids, suspend) {
    if (!ids.length) return;
    const set = new Set(ids);
    applyChange(parts, { action: 'ankiSuspend', cards: ids, suspend }, (data) => {
      // Anki puts an unsuspended card back in the queue matching its type.
      for (const n of data.notes) for (const c of n.cards) if (set.has(c.cardId)) c.queue = suspend ? -1 : (c.type ?? 0);
    }, `Could not ${suspend ? 'suspend' : 'unsuspend'} — is Anki open?`);
  }

  // Move a note's cards to another deck: show it at once, then re-check with Anki.
  //   Only the cards not already in that deck are sent.
  function moveToDeck(parts, note, deck) {
    const moving = note.cards.filter((c) => (c.deck || note.deck) !== deck);
    const ids = moving.map((c) => c.cardId);
    if (!ids.length || !deck) return;
    const moves = moving.map((c) => ({ cardId: c.cardId, deck: c.deck || note.deck }));
    const run = () => send({ action: 'ankiChangeDeck', cards: ids, deck }).then((r) => {
      pushUndo({ kind: 'deck', noteId: note.noteId, moves,
                 label: `move of ${plural(ids.length, 'card')} to ${deck.split('::').pop()}` });
      return r;
    });
    applyChange(parts, run, (data) => {
      rememberDeck(deck);
      for (const n of data.notes) {
        if (n.noteId !== note.noteId) continue;
        n.deck = deck;
        for (const c of n.cards) c.deck = deck;
      }
    }, 'Could not move the cards — is Anki open?');
    decksAt = 0;   // a typed-in deck may be new
  }

  // Send a change to Anki; on success apply it to a copy of the shown data with
  // mutate(data), show that, and re-check with Anki.
  //   msg — a message for the background script, or a function that does the change
  function applyChange(parts, msg, mutate, failText) {
    if (parts.busy || !parts.data) return;
    const my = token;
    const live = () => my === token && pop;
    const s = getSettings();
    parts.busy = true;
    parts.deckMenu = null;
    for (const b of pop?.querySelectorAll('.acts button, .sbtn, .deck, .undo, .edit button, .edit textarea') || []) b.disabled = true;
    pop?.querySelectorAll('.dmenu').forEach((m) => m.remove());
    if (pop && !pop.matches(':hover')) scheduleClose();   // the mouse left while the deck search had focus
    (typeof msg === 'function' ? msg() : send(msg)).then(() => {
      const data = structuredClone(parts.data);
      mutate(data);
      parts.busy = false;
      remember(parts.query, Date.now(), data);   // reopening right away must not show the old state
      if (live()) {
        renderCards(parts, data, s, parts.query); position();
        if (!pop.matches(':hover')) scheduleClose();   // e.g. saved with ⌘Enter, the mouse elsewhere
      }
      // A fetch started before the change could answer with the old state — wait it out.
      const query = parts.query;
      (inflight.get(query) || Promise.resolve()).catch(() => {})
        .then(() => fetchCards(buildQuery(parts.qid), query))
        .then((fresh) => { if (live() && fresh) { renderCards(parts, fresh, s, query); position(); } })
        .catch(() => {});   // the change went through; keep showing it
    }, (e) => {
      parts.busy = false;
      if (!live()) return;
      if (parts.data) renderCards(parts, parts.data, s, parts.query);
      const info = parts.foot.querySelector('span');
      if (info) { info.textContent = failText; info.className = 'ferr'; info.title = e.message; }
    });
  }

  // Popup zoom: the − / % / + buttons in the header. Kept in chrome.storage.local so it
  // stays the same on every question and page (and follows changes made in another tab).
  const ZOOM_KEY = 'q2aPreviewZoom';
  const ZOOM_MIN = 0.7, ZOOM_MAX = 1.8, ZOOM_STEP = 0.1;
  let zoom = 1;
  const clampZoom = (z) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(z) || 1)) * 10) / 10;
  try {
    chrome.storage?.local?.get(ZOOM_KEY, (r) => { if (r?.[ZOOM_KEY] != null) { zoom = clampZoom(r[ZOOM_KEY]); applyZoom(); } });
    chrome.storage?.onChanged?.addListener((changes, area) => {
      if (area === 'local' && changes[ZOOM_KEY]) { zoom = clampZoom(changes[ZOOM_KEY].newValue); applyZoom(); }
    });
  } catch { /* extension reloaded */ }
  function setZoom(z) {
    zoom = clampZoom(z);
    applyZoom();
    try { chrome.storage?.local?.set({ [ZOOM_KEY]: zoom }); } catch { /* extension reloaded */ }
  }
  function applyZoom() {
    if (!pop) return;
    pop.style.setProperty('--z', String(zoom));
    const pct = pop.querySelector('.zpct');
    if (pct) pct.textContent = Math.round(zoom * 100) + '%';
    const [out, , inn] = pop.querySelectorAll('.zoom button');
    if (out) out.disabled = zoom <= ZOOM_MIN;
    if (inn) inn.disabled = zoom >= ZOOM_MAX;
    requestAnimationFrame(position);
  }
  function zoomControl() {
    const wrap = el('span', 'zoom');
    const mk = (text, title, fn, cls = '') => {
      const b = el('button', cls, text);
      b.title = title;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      return b;
    };
    wrap.append(mk('\u2212', 'Smaller', () => setZoom(zoom - ZOOM_STEP)),
                mk('100%', 'Reset size', () => setZoom(1), 'zpct'),
                mk('+', 'Bigger', () => setZoom(zoom + ZOOM_STEP)));
    return wrap;
  }

  // The decks you moved cards to last, newest first — shown at the top of the deck menu.
  // Kept in chrome.storage.local (deck names belong to this computer's collection).
  const RECENT_KEY = 'q2aRecentDecks';
  const MAX_RECENT = 5;
  let recentDecks = [];
  try {
    chrome.storage?.local?.get(RECENT_KEY, (r) => {
      if (Array.isArray(r?.[RECENT_KEY])) recentDecks = r[RECENT_KEY].filter((d) => typeof d === 'string').slice(0, MAX_RECENT);
    });
    chrome.storage?.onChanged?.addListener((changes, area) => {   // moves made in another tab
      if (area === 'local' && Array.isArray(changes[RECENT_KEY]?.newValue)) recentDecks = changes[RECENT_KEY].newValue.slice(0, MAX_RECENT);
    });
  } catch { /* extension reloaded */ }
  function rememberDeck(deck) {
    recentDecks = [deck, ...recentDecks.filter((d) => d !== deck)].slice(0, MAX_RECENT);
    try { chrome.storage?.local?.set({ [RECENT_KEY]: recentDecks }); } catch { /* extension reloaded */ }
  }

  // Every deck name, from Anki at most once a minute.
  let decksP = null, decksAt = 0;
  function getDecks() {
    if (!decksP || Date.now() - decksAt > 60000) {
      decksAt = Date.now();
      decksP = send({ action: 'ankiDecks' }).then((d) => (Array.isArray(d) ? d : []));
      decksP.catch(() => { decksP = null; });
    }
    return decksP;
  }

  // The deck menu under a note: a filter box and the matching decks. Typing a name
  // no deck has offers to make it. Enter picks the highlighted one, Escape closes.
  function deckMenu(parts, note, btn, filterText = '') {
    const menu  = el('div', 'dmenu');
    const input = el('input');
    input.placeholder = 'Move to deck…';
    input.spellcheck = false;
    input.value = filterText;
    const list = el('ul');
    menu.append(input, list);
    menu.title = '';   // not the note's "Open this note in Anki" tooltip
    for (const t of ['click', 'mousedown', 'dblclick']) menu.addEventListener(t, (e) => e.stopPropagation());
    const here = new Set(note.cards.map((c) => c.deck || note.deck));   // the decks this note's cards are in

    let decks = null, items = [], sel = 0;
    const close = () => {
      parts.deckMenu = null; btn.classList.remove('open'); menu.remove(); requestAnimationFrame(position);
      if (pop && !pop.matches(':hover')) scheduleClose();   // closed from the keyboard with the mouse elsewhere
    };
    const pick  = (deck) => { close(); moveToDeck(parts, note, deck); };
    const mark  = () => items.forEach((li, i) => li.classList.toggle('sel', i === sel));
    const draw  = () => {
      if (!decks) return;
      parts.deckMenu = { noteId: note.noteId, filter: input.value };
      const q = input.value.trim().toLowerCase();
      const words = q.split(/\s+/).filter(Boolean);
      const hits = decks.filter((d) => { const l = d.toLowerCase(); return words.every((w) => l.includes(w)); });
      list.replaceChildren();
      items = [];
      const add = (deck, cls, label) => {
        const li = el('li', cls || null);
        const cut = deck.lastIndexOf('::');
        if (label) li.append(label);
        if (cut >= 0) li.append(deck.slice(0, cut + 2));
        li.append(el('b', null, cut >= 0 ? deck.slice(cut + 2) : deck));
        li.title = deck;
        li.addEventListener('click', () => pick(deck));
        li.addEventListener('mousemove', () => { sel = items.indexOf(li); mark(); });
        list.append(li);
        items.push(li);
      };
      // Recent decks first (those that still exist and match), then the rest A–Z.
      // Every card already there: nothing to do. In some of the decks only: still a move.
      const hitSet = new Set(hits);
      const recent = recentDecks.filter((d) => hitSet.has(d));
      const head   = (t) => list.append(el('li', 'dmsg dhead', t));
      const cls    = (d) => (here.size === 1 && here.has(d) ? 'cur' : '');
      if (recent.length) {
        head('Recent');
        for (const d of recent) add(d, cls(d));
        head('All decks');
      }
      const rest = hits.filter((d) => !recent.includes(d));
      for (const d of rest.slice(0, 200)) add(d, cls(d));
      const typed = input.value.split('::').map((p) => p.trim()).filter(Boolean).join('::');
      if (typed && !decks.some((d) => d.toLowerCase() === typed.toLowerCase())) add(typed, 'new', 'New deck: ');
      if (!items.length) list.replaceChildren(el('li', 'dmsg', 'No decks'));
      // Highlight the first deck that would be a move (with no search and no recent
      // decks, the current one, so the list opens where you are).
      sel = Math.max(0, items.findIndex((li) => !li.classList.contains('cur')));
      if (!q && !recent.length) sel = Math.max(0, items.findIndex((li) => li.classList.contains('cur')));
      mark();
      items[sel]?.scrollIntoView({ block: 'nearest' });
    };

    input.addEventListener('input', draw);
    // Lost focus with the mouse off the popup: close it, as leaving it would have.
    // (Not when a refresh replaced this menu — the new one takes the focus.)
    input.addEventListener('blur', () => setTimeout(() => { if (menu.isConnected && pop && !pop.matches(':hover')) scheduleClose(); }, 0));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!items.length) return;
        sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        mark();
        items[sel].scrollIntoView({ block: 'nearest' });
      }
      if (e.key === 'Enter') { e.preventDefault(); const li = items[sel]; if (li) li.click(); }
    });
    for (const t of ['keyup', 'keypress']) input.addEventListener(t, (e) => e.stopPropagation());   // keep the qbank's shortcuts out

    list.append(el('li', 'dmsg', 'Loading decks…'));
    getDecks().then((d) => { decks = d; if (menu.isConnected) { draw(); requestAnimationFrame(position); } },
      (e) => { list.replaceChildren(el('li', 'dmsg ferr', 'Could not load decks — is Anki open?')); list.firstChild.title = e.message; });
    menu._focus = () => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); };
    menu._close = close;
    btn.classList.add('open');
    parts.deckMenu = { noteId: note.noteId, filter: filterText };
    return menu;
  }

  function noteRow(parts, note, suspended, openNotes, textBoxes) {
    const row = el('div', 'note' + (suspended ? ' susp' : ''));
    row.title = `Open this note in Anki\n${MOD}click the text or the Extra to edit it`;
    const onOrds = new Set(note.cards.map((c) => c.ord + 1));
    const text = richText('text', note.text || '(empty)', onOrds);
    textBoxes.push(text);
    const editing = parts.editing?.noteId === note.noteId ? parts.editing : null;
    row.append(editing?.which === 'text' ? editorEl(parts, editing) : text);
    editHooks(parts, note, text, 'text');

    if (editing?.which === 'extra') {
      row.append(editorEl(parts, editing));
    } else if (note.extra) {
      const det = el('details', 'extra');
      det._noteId = note.noteId;
      const body = richText('extra-body', note.extra, new Set());
      const sum  = el('summary', null, note.extraLabel || 'Extra');
      if (body._imgs.length) sum.append(el('span', 'n', `· ${plural(body._imgs.length, 'image')}`));
      det.append(sum, body);
      det.addEventListener('click', (e) => e.stopPropagation());   // expanding isn't "open in Anki"
      editHooks(parts, note, det, 'extra');
      det.addEventListener('toggle', () => { if (det.open) { loadImages(body); requestAnimationFrame(position); } });
      if (openNotes.has(note.noteId)) det.open = true;
      row.append(det);
    }

    const meta = el('div', 'meta');
    for (const c of note.cards) {
      const st = cardState(c);
      const b  = el('span', 'badge ' + st.cls);
      b.append(el('span', 'c', `c${c.ord + 1}`));
      if (c.flag && FLAGS[c.flag]) { b.append(flagDot(c.flag)); b.title = `${FLAGS[c.flag].name} flag`; }
      b.append(st.text);
      const isSusp = c.queue === -1;
      const sb = el('button', 'sbtn' + (isSusp ? ' un' : ''), isSusp ? 'Unsuspend' : 'Suspend');
      sb.title = `${isSusp ? 'Unsuspend' : 'Suspend'} card c${c.ord + 1}`;
      sb.disabled = parts.busy;
      sb.addEventListener('click', (e) => { e.stopPropagation(); setSuspended(parts, [c.cardId], !isSusp); });
      const ctl = el('span', 'cardctl');
      ctl.append(b, sb);
      meta.append(ctl);
    }
    if (note.deck) {
      const decks = [...new Set(note.cards.map((c) => c.deck || note.deck))];
      const d = el('button', 'deck', decks.length === 1 ? decks[0].split('::').pop() : `${decks.length} decks`);
      d.title = `${decks.join('\n')}\nClick to move ${note.cards.length === 1 ? 'this card' : 'these cards'} to another deck`;
      d.disabled = parts.busy;
      d.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = row.querySelector('.dmenu');
        if (open) { open._close(); return; }
        for (const m of parts.body.querySelectorAll('.dmenu')) m._close();   // one menu at a time
        const m = deckMenu(parts, note, d);
        row.append(m);
        m._focus();
        requestAnimationFrame(() => { m.scrollIntoView({ block: 'nearest' }); position(); });
      });
      meta.append(d);
    }
    row.append(meta);
    // A refresh re-renders the list: keep the deck menu open if it was.
    if (note.deck && !parts.busy && parts.deckMenu?.noteId === note.noteId) {
      const d = meta.querySelector('.deck');
      const m = deckMenu(parts, note, d, parts.deckMenu.filter);
      row.append(m);
      requestAnimationFrame(() => { if (m.isConnected) m._focus(); });
    }

    row.addEventListener('click', () => {
      // Selecting text to copy isn't a click
      const sel = host?.shadowRoot?.getSelection?.() || getSelection();
      if (sel && !sel.isCollapsed && String(sel).trim()) return;
      browse(parts, `nid:${note.noteId}`);
    });
    return row;
  }

  // ── Editing a note ────────────────────────────────────────────────────────
  // ⌘-click (Mac) / Ctrl-click the note's text or its Extra: a text box with the
  // field's HTML ({{c1::…}} clozes and all; line breaks shown as new lines), and a
  // Save button under it. ⌘/Ctrl+Enter saves, Escape cancels. The full field is read
  // from Anki first, so nothing cut from the preview is lost.
  //   parts.editing = { noteId, which: 'text' | 'extra', field, before, value, nl, error }
  function editHooks(parts, note, target, which) {
    const go = (e) => { e.preventDefault(); e.stopPropagation(); startEdit(parts, note, which); };
    target.addEventListener('click', (e) => { if (IS_MAC ? e.metaKey : e.ctrlKey) go(e); }, true);
    // On a Mac, Ctrl-click is a right-click: take that too.
    target.addEventListener('contextmenu', (e) => { if (IS_MAC && e.ctrlKey) go(e); });
  }

  function startEdit(parts, note, which) {
    if (parts.busy || !parts.data) return;
    const cur = parts.editing;
    if (cur) {
      if (cur.noteId === note.noteId && cur.which === which) { focusEditor(); return; }
      if (cur.value !== null && cur.value !== cur.shown) { focusEditor(); return; }   // unsaved changes elsewhere
    }
    for (const m of parts.body.querySelectorAll('.dmenu')) m._close();
    cancelClose();
    const ed = { noteId: note.noteId, which, field: null, before: null, value: null, shown: null, nl: false, error: null };
    parts.editing = ed;
    redraw(parts);
    send({ action: 'ankiNoteFields', note: note.noteId }).then((r) => {
      if (parts.editing !== ed) return;
      const field = which === 'text' ? r?.textField : r?.extraField;
      if (!field || typeof r.fields?.[field] !== 'string') {
        ed.error = which === 'extra' ? 'This note has no Extra field of its own to edit.' : 'Could not find this note’s text field.';
      } else {
        ed.field  = field;
        ed.before = r.fields[field];
        ed.nl     = !ed.before.includes('\n');   // show <br> as new lines only when that comes back unchanged
        ed.value  = ed.shown = ed.nl ? ed.before.replace(/<br\s*\/?>/gi, '\n') : ed.before;
      }
      redrawEditor(parts);
      focusEditor(true);
    }, (e) => {
      if (parts.editing !== ed) return;
      ed.error = 'Could not load the note — is Anki open?';
      ed.errTitle = e.message;
      redrawEditor(parts);
    });
  }

  function editorEl(parts, ed) {
    const box = el('div', 'edit');
    for (const t of ['click', 'mousedown', 'dblclick', 'contextmenu']) box.addEventListener(t, (e) => e.stopPropagation());
    box.append(el('div', 'elabel', ed.field ? `Editing ${ed.field.trim()}` : 'Editing'));
    const ta = el('textarea');
    ta.spellcheck = true;
    const loading = ed.value === null;
    ta.value = loading ? (ed.error ? '' : 'Loading\u2026') : ed.value;
    ta.disabled = loading || parts.busy;
    ta.addEventListener('input', () => { ed.value = ta.value; fit(ta); });
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();   // keep the qbank's shortcuts out
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveEdit(parts); }
    });
    for (const t of ['keyup', 'keypress']) ta.addEventListener(t, (e) => e.stopPropagation());
    const bar = el('div', 'ebar');
    const hint = el('span', 'ehint' + (ed.error ? ' ferr' : ''), ed.error || `${MOD}Enter to save \u00B7 Esc to cancel`);
    if (ed.errTitle) hint.title = ed.errTitle;
    const cancel = el('button', 'ecancel', 'Cancel');
    cancel.disabled = parts.busy;
    cancel.addEventListener('click', () => cancelEdit(parts));
    const save = el('button', 'esave', 'Save');
    save.disabled = loading || parts.busy;
    save.addEventListener('click', () => saveEdit(parts));
    bar.append(hint, cancel, save);
    box.append(ta, bar);
    box._ta = ta;
    requestAnimationFrame(() => fit(ta));
    return box;
  }

  function fit(ta) {
    if (!ta.isConnected) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(260, ta.scrollHeight + 2) + 'px';
    position();
  }

  function redraw(parts) {
    if (parts.data && pop) { renderCards(parts, parts.data, getSettings(), parts.query); position(); }
  }
  function redrawEditor(parts) {
    const old = parts.body.querySelector('.edit');
    if (old && parts.editing) old.replaceWith(editorEl(parts, parts.editing));
    else redraw(parts);
  }
  function focusEditor(toEnd) {
    const ta = pop?.querySelector('.edit textarea');
    if (!ta || ta.disabled) return;
    ta.focus();
    if (toEnd) ta.setSelectionRange(ta.value.length, ta.value.length);
    requestAnimationFrame(() => ta.closest('.edit')?.scrollIntoView({ block: 'nearest' }));
  }

  function cancelEdit(parts) {
    if (!parts.editing || parts.busy) return;
    parts.editing = null;
    redraw(parts);
    if (pop && !pop.matches(':hover')) scheduleClose();
  }

  function saveEdit(parts) {
    const ed = parts.editing;
    if (!ed || ed.field === null || ed.value === null || parts.busy) return;
    const after = ed.nl ? ed.value.replace(/\r?\n/g, '<br>') : ed.value;
    if (after === ed.before) { cancelEdit(parts); return; }
    const run = () => send({ action: 'ankiUpdateField', note: ed.noteId, field: ed.field, value: after }).then((r) => {
      pushUndo({ kind: 'edit', noteId: ed.noteId, field: ed.field, which: ed.which, before: ed.before, after,
                 label: `edit of ${ed.field.trim()}` });
      if (parts.editing === ed) parts.editing = null;
      return r;
    });
    applyChange(parts, run, (data) => {
      if (ed.which !== 'text') return;   // the Extra shown may join several fields: the re-check brings it
      for (const n of data.notes) if (n.noteId === ed.noteId) n.text = after;
    }, 'Could not save — is Anki open? (Close the note in Anki’s Browser if it’s open there.)');
  }

  // ── Undo ──────────────────────────────────────────────────────────────────
  function pushUndo(op) {
    undoStack.push(op);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    refreshUndo();
  }

  function refreshUndo() {
    const b = curParts?.undo;
    if (!b) return;
    const op = undoStack[undoStack.length - 1];
    b.hidden = !op;
    b.disabled = !!curParts.busy || !!curParts.editing;
    b.title = op ? `Undo the ${op.label} (${MOD}Z)` : '';
  }

  // Put back what the newest edit or deck move changed.
  function undoLast() {
    const parts = curParts;
    const op = undoStack[undoStack.length - 1];
    if (!op || !parts || !pop || parts.busy || parts.editing) return;
    const run = () => undoOp(op).then(() => {
      const i = undoStack.lastIndexOf(op);
      if (i >= 0) undoStack.splice(i, 1);
      cache.clear();   // other questions' saved previews may show the note too
      refreshUndo();
    });
    const mutate = (data) => {
      for (const n of data.notes) {
        if (op.kind === 'edit' && n.noteId === op.noteId && op.which === 'text') n.text = op.before;
        if (op.kind === 'deck') {
          const was = new Map(op.moves.map((m) => [m.cardId, m.deck]));
          for (const c of n.cards) if (was.has(c.cardId)) c.deck = was.get(c.cardId);
          if (n.cards.some((c) => was.has(c.cardId))) n.deck = n.cards[0].deck;
        }
      }
    };
    const fail = 'Could not undo — is Anki open?';
    if (parts.data) { applyChange(parts, run, mutate, fail); return; }
    // Nothing listed here (a message is showing): just do it.
    parts.busy = true; refreshUndo();
    run().catch((e) => { parts.undo.title = `${fail}\n${e.message}`; })
      .finally(() => { parts.busy = false; refreshUndo(); });
  }

  function undoOp(op) {
    if (op.kind === 'edit') return send({ action: 'ankiUpdateField', note: op.noteId, field: op.field, value: op.before });
    // Deck move: each card back to the deck it came from, one call per deck.
    const byDeck = new Map();
    for (const m of op.moves) byDeck.set(m.deck, [...(byDeck.get(m.deck) || []), m.cardId]);
    decksAt = 0;
    return [...byDeck].reduce((p, [deck, cards]) => p.then(() => send({ action: 'ankiChangeDeck', cards, deck })), Promise.resolve());
  }

  function browse(parts, query) {
    send({ action: 'ankiBrowse', query })
      .then(() => hide())
      .catch((e) => {
        const info = parts.foot.querySelector('span');
        if (info) { info.textContent = 'Could not reach Anki — is it open?'; info.className = 'ferr'; info.title = e.message; }
      });
  }

  // Place the popup under the button (above it if there's more room there).
  function position() {
    if (!pop || !curBtn) return;
    if (!curBtn.isConnected) { hide(); return; }
    const r = curBtn.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) { hide(); return; }
    const vw = document.documentElement.clientWidth || innerWidth;
    const vh = document.documentElement.clientHeight || innerHeight;
    const below = vh - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    const up    = below < 300 && above > below;
    const room  = Math.max(140, Math.min(up ? above : below, Math.round(vh * 0.75), 620));
    pop.style.maxHeight = room + 'px';
    const w    = pop.offsetWidth;
    const left = Math.max(MARGIN, Math.min(r.left, vw - w - MARGIN));
    pop.style.left = Math.round(left) + 'px';
    pop.classList.toggle('above', up);
    if (up) { pop.style.top = ''; pop.style.bottom = Math.round(vh - r.top + GAP) + 'px'; }
    else    { pop.style.bottom = ''; pop.style.top = Math.round(r.bottom + GAP) + 'px'; }
  }

  function show(btn, qid) {
    if (!alive()) return;
    const s = getSettings();
    if (!s.hoverPreview || !btn.isConnected) return;
    if (btn.textContent === 'Opening…') return;
    if (curBtn && curBtn !== btn) restoreTip(curBtn);
    lightbox?.remove();   // not closeLightbox(): that may schedule closing the popup we're about to open
    lightbox = null;
    clearTimeout(closeTimer); closeTimer = null;
    demoteThumbs();
    const my = ++token;
    curBtn = btn;
    const parts = frame(qid);

    if (s.previewOnlyReviewing && !isReviewing()) {
      showMsg(parts, [el('b', null, 'Hidden until you answer'),
                      'The preview appears once you’ve answered this question, so it can’t give the answer away.',
                      el('small', null, 'Turn this off under QBank2Anki settings → Hover preview.')]);
    } else {
      const base  = buildQuery(qid);
      const query = filterQuery(base, s);
      // Show what we have at once; re-check with Anki if it's more than a few seconds old.
      const start = (hit) => {
        if (my !== token || !pop) return;
        if (hit) renderCards(parts, hit.data, s, query);
        if (hit && Date.now() - hit.t < FRESH_MS) { position(); return; }
        if (!hit) {
          renderBar(parts, s, null);
          showMsg(parts, [el('span', 'spin'), 'Loading cards from Anki\u2026']);
        }
        fetchCards(base, query).then((data) => {
          prefetchThumbs(data, qid);
          if (my !== token || !pop) return;
          if (hit && JSON.stringify(hit.data) === JSON.stringify(data)) return;   // nothing changed
          renderCards(parts, data, s, query);
          position();
        }, (e) => {
          if (my !== token || !pop || hit) return;   // keep showing what we had
          renderBar(parts, s, null);
          showMsg(parts, [el('b', null, 'Could not reach Anki'), 'Make sure Anki is open and AnkiConnect is installed.'], 'err');
          parts.body.firstChild.title = e.message;
          position();
        });
        position();
      };
      const local = cached(query, STALE_MS);
      if (local) start(local);
      else peek(query).then(start);
    }

    hideTip(btn);
    position();
    startWatch();
  }

  function hide() {
    token++;
    clearTimeout(openTimer); clearTimeout(closeTimer);
    openTimer = closeTimer = null;
    stopWatch();
    demoteThumbs();
    lightbox?.remove();
    lightbox = null;
    if (curBtn) restoreTip(curBtn);
    curBtn = null;
    curParts = null;
    pop?.remove();
    pop = null;
  }

  // The native tooltip would sit on top of the popup.
  function hideTip(btn) {
    btn._noTip = true;
    if (btn._tip === undefined) btn._tip = btn.title;
    btn.removeAttribute('title');
  }
  function restoreTip(btn) {
    btn._noTip = false;
    if (btn._tip !== undefined) btn.title = btn._tip;
  }

  function scheduleClose() {
    clearTimeout(openTimer); openTimer = null;
    if (lightbox) return;   // an enlarged image covers everything; it closes first
    if (host?.shadowRoot?.activeElement?.closest?.('.dmenu')) return;   // typing a deck name; closes when it loses focus
    if (curParts?.editing) return;   // editing a note: stays until it's saved or cancelled
    clearTimeout(closeTimer);
    closeTimer = setTimeout(hide, CLOSE_GRACE_MS);
  }
  function cancelClose() { clearTimeout(closeTimer); closeTimer = null; }

  // While open: follow the button (UWorld moves it on scroll) and close if it went away.
  function startWatch() {
    stopWatch();
    window.addEventListener('scroll', position, { passive: true, capture: true });
    window.addEventListener('resize', position, { passive: true });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    watchTimer = setInterval(() => { if (!alive() || !curBtn?.isConnected) hide(); }, 400);
  }
  function stopWatch() {
    window.removeEventListener('scroll', position, { capture: true });
    window.removeEventListener('resize', position);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onBlur);
    clearInterval(watchTimer); watchTimer = null;
  }
  function onBlur() { if (!curParts?.editing) hide(); }   // switching apps mid-edit keeps the edit

  function onKey(e) {
    if (!pop) return;
    // ⌘Z / Ctrl+Z: undo the last edit or deck move — unless you're typing somewhere,
    // where it undoes your typing as usual.
    if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      const t = e.composedPath?.()[0] || e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
      if (!undoStack.length || !curParts || curParts.editing) return;
      e.preventDefault();
      e.stopPropagation();
      undoLast();
      return;
    }
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    const menu = pop.querySelector('.dmenu');
    if (lightbox) closeLightbox();
    else if (menu) menu._close();
    else if (curParts?.editing) { e.preventDefault(); cancelEdit(curParts); }
    else hide();
  }

  // ── Hooking up a button ───────────────────────────────────────────────────
  // Get the cards (and then their images) before anyone hovers. Nothing is shown,
  // so this happens even with "only after I've answered" on.
  function prefetch(btn, qid) {
    if (!btn.isConnected) return;
    ready(qid, FRESH_MS, true);
  }

  function attachPreview(btn, qid) {
    lastAttached = { btn, qid };
    setTimeout(() => prefetch(btn, qid), PREFETCH_DELAY_MS);
    btn.addEventListener('mouseenter', () => {
      if (!alive()) return;
      const s = getSettings();
      if (!s.hoverPreview) return;
      cancelClose();
      if (curBtn === btn && pop) return;   // back from the popup onto the button
      if (pop && curParts?.editing) return;   // don't drop a note being edited for another question's popup
      clearTimeout(openTimer);
      // Start fetching now so the cards are usually there by the time the popup opens.
      if (!s.previewOnlyReviewing || isReviewing()) {
        ready(qid, FRESH_MS, true);
      }
      const delay = Math.max(0, Math.min(2000, Number(s.previewDelay) || 0));
      openTimer = setTimeout(() => { openTimer = null; show(btn, qid); }, delay);
    });
    btn.addEventListener('mouseleave', () => {
      if (pop && curBtn === btn) scheduleClose();
      else { clearTimeout(openTimer); openTimer = null; }
    });
    // Clicking opens Anki — get out of the way.
    btn.addEventListener('mousedown', () => { if (curBtn === btn || openTimer) hide(); });
  }

  onSettingsChange((keys) => {
    if (keys.some((k) => k === 'step' || k === 'hoverPreview' || k.startsWith('preview'))) {
      cache.clear();
      if (pop) hide();
      // The filter / Step changed: get the new cards ready for the current button.
      if (lastAttached) { const { btn, qid } = lastAttached; setTimeout(() => prefetch(btn, qid), PREFETCH_DELAY_MS); }
    }
  });

  Q2A.attachPreview    = attachPreview;
  Q2A.prefetchPreviews = prefetchPreviews;               // [qid…] — e.g. every question of a test
  Q2A.prefetchPreview  = (qid) => prefetchPreviews([qid]);
})();
