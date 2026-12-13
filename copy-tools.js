// QBank2Anki — UWorld / QBankly copy tools (merged from the "UWorld Copy Unlocker" extension)
// Copy buttons for explanations / choices / images, anti-fingerprinting and copy
// unlock. The whole feature is gated by the `copyEnabled` setting (options page),
// which can be flipped on or off live without reloading the page.
(function () {

  // Master switch. Starts true (the default) so the copy-protection wrappers below,
  // which must be installed synchronously at document_start, behave as before;
  // corrected as soon as the stored settings load.
  let enabled = true;

  // ══════════════════════════════════════════════════════════════
  // ANTI-FINGERPRINTING ENGINE
  // ══════════════════════════════════════════════════════════════

  // Steps 1-6: character-level normalisation, safe on any fragment of text
  // (used directly on table cells / text nodes, where whitespace must be kept).
  function normalizeChars(text) {
    // Step 1: NFC normalisation
    text = text.normalize('NFC');

    // Step 2: Remove invisible / zero-width characters (Unicode escapes - no literal special chars)
    text = text
      .replace(/­/g, '')   // soft hyphen
      .replace(/​/g, '')   // zero width space
      .replace(/‌/g, '')   // zero width non-joiner
      .replace(/‍/g, '')   // zero width joiner
      .replace(/‎/g, '')   // left-to-right mark
      .replace(/‏/g, '')   // right-to-left mark
      .replace(/‪/g, '')   // left-to-right embedding
      .replace(/‫/g, '')   // right-to-left embedding
      .replace(/‬/g, '')   // pop directional formatting
      .replace(/‭/g, '')   // left-to-right override
      .replace(/‮/g, '')   // right-to-left override
      .replace(/⁠/g, '')   // word joiner
      .replace(/⁡/g, '')   // function application
      .replace(/⁢/g, '')   // invisible times
      .replace(/⁣/g, '')   // invisible separator
      .replace(/⁤/g, '')   // invisible plus
      .replace(/﻿/g, '')   // byte order mark / zero width no-break space
      .replace(/᠎/g, '')   // mongolian vowel separator
      .replace(/͏/g, '')   // combining grapheme joiner
      .replace(/឴/g, '')   // khmer vowel inherent aq
      .replace(/឵/g, '')   // khmer vowel inherent aa
      .replace(/ㅤ/g, '')   // hangul filler
      .replace(/ﾠ/g, '');  // halfwidth hangul filler

    // Step 3: Normalise whitespace variants to plain space
    // (no-break, ogham, en/em quads & spaces, figure, punctuation, thin, hair,
    // narrow no-break, medium mathematical, ideographic)
    text = text.replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ');

    // Step 4: Homoglyph map (Cyrillic, Greek, Latin Extended lookalikes)
    const homoglyphs = {
      'а':'a','е':'e','о':'o','р':'p','с':'c',
      'х':'x','у':'y','і':'i',
      'А':'A','В':'B','Е':'E','К':'K','М':'M',
      'Н':'H','О':'O','Р':'P','С':'C','Т':'T',
      'У':'Y','Х':'X',
      'ο':'o','ό':'o','Ο':'O','Ό':'O','ν':'v',
      'υ':'u','ύ':'u','α':'a','ά':'a','ε':'e',
      'έ':'e','ι':'i','ί':'i','κ':'k',
      'ɑ':'a','ɡ':'g','ɪ':'i','ʜ':'h','ʟ':'l',
      'ɴ':'n','ʀ':'r','ꜱ':'s','ᴛ':'t','ᴜ':'u',
      'ᴠ':'v','ᴡ':'w','ʏ':'y','ᴢ':'z',
    };
    // Only swap a lookalike that touches a Latin letter (e.g. a Cyrillic "е" inside
    // "hеart"), so genuine Greek in medical terms — α-thalassemia, κ light chains,
    // IFN-α — is left alone. Greek must sit BETWEEN Latin letters: one Latin
    // neighbour is normal in real terms like NF-κB, Igκ and TCRαβ.
    const chars = text.split('');
    const isLatin = (c) => !!c && /[A-Za-z]/.test(c);
    const isGreek = (c) => /[\u0370-\u03FF]/.test(c);
    text = chars.map((ch, i) => {
      if (!homoglyphs[ch]) return ch;
      const before = isLatin(chars[i - 1]), after = isLatin(chars[i + 1]);
      return (isGreek(ch) ? before && after : before || after) ? homoglyphs[ch] : ch;
    }).join('');

    // Step 5: Mathematical Unicode bold/italic/script variants → plain ASCII
    text = text.replace(/[\u{1D400}-\u{1D7FF}]/gu, ch => {
      const cp = ch.codePointAt(0);
      const blocks = [
        [0x1D400,65],[0x1D41A,97],[0x1D434,65],[0x1D44E,97],
        [0x1D468,65],[0x1D482,97],[0x1D49C,65],[0x1D4B6,97],
        [0x1D4D0,65],[0x1D4EA,97],[0x1D504,65],[0x1D51E,97],
        [0x1D538,65],[0x1D552,97],[0x1D56C,65],[0x1D586,97],
        [0x1D5A0,65],[0x1D5BA,97],[0x1D5D4,65],[0x1D5EE,97],
        [0x1D608,65],[0x1D622,97],[0x1D63C,65],[0x1D656,97],
        [0x1D670,65],[0x1D68A,97],
      ];
      for (const [base, startCode] of blocks) {
        if (cp >= base && cp < base + 26) return String.fromCharCode(startCode + (cp - base));
      }
      return ch;
    });

    // Step 6: Normalise punctuation
    text = text
      .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"')
      .replace(/[–—―−]/g, '-')
      .replace(/…/g, '...')
      .replace(/[·•‣․⁃]/g, '-');

    return text;
  }

  function cleanText(text) {
    text = normalizeChars(text);

    // Step 7: Clean up whitespace
    text = text
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^[ \t]+|[ \t]+$/gm, '')   // not \s: that would also eat the blank lines between paragraphs
      .trim();

    return text;
  }

  // ══════════════════════════════════════════════════════════════
  // COPY PROTECTION BYPASS
  // ══════════════════════════════════════════════════════════════

  // Content scripts run in an isolated world: patching EventTarget.prototype here
  // would only wrap this extension's own listeners, never the page's. Instead we
  // listen on window in the capture phase (registered at document_start, ahead of
  // the page) — the earliest point any copy/selection event reaches.

  // { text, html } waiting to be written by the copy event that copyToClipboard()'s
  // execCommand fallback triggers.
  let pendingClipboard = null;

  window.addEventListener('copy', function (e) {
    if (pendingClipboard) {
      e.clipboardData.setData('text/plain', pendingClipboard.text);
      if (pendingClipboard.html) e.clipboardData.setData('text/html', pendingClipboard.html);
      pendingClipboard = null;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!enabled) return;
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;

    // Our own buttons sit inside the text; hide any in the selection so their
    // labels ("Copy", "Copy Image"…) don't end up in what you copy.
    const ours = Array.from(document.querySelectorAll('.uw-copy-btn')).filter(b => sel.containsNode(b, true));
    const prev = ours.map(b => b.style.display);
    ours.forEach(b => { b.style.display = 'none'; });
    const restore = () => ours.forEach((b, i) => { b.style.display = prev[i]; });

    if (window.__uwAntiFp === false) {
      // Let the browser copy as usual, then bring the buttons back.
      if (ours.length) setTimeout(restore, 0);
      return;
    }
    let text;
    try { text = sel.toString(); } finally { restore(); }
    // Writing the data ourselves (plus preventDefault) means a page listener that
    // later cancels the event can't block the copy.
    e.clipboardData.setData('text/plain', cleanText(text));
    e.preventDefault();
  }, true);

  // Stop the page's own selectstart blockers from ever seeing the event.
  // (Right-click is left alone: the sites use it for their own features.)
  window.addEventListener('selectstart', function (e) {
    if (enabled && window.__uwUnlock !== false) e.stopImmediatePropagation();
  }, true);

  // Writes text (and optional HTML) to the clipboard.
  async function copyToClipboard(text, html) {
    try {
      const items = { 'text/plain': new Blob([text], { type: 'text/plain' }) };
      if (html) items['text/html'] = new Blob([html], { type: 'text/html' });
      await navigator.clipboard.write([new ClipboardItem(items)]);
      return;
    } catch (_) {}
    // Clipboard API blocked — fall back to execCommand; the copy listener above
    // fills in the data from pendingClipboard.
    pendingClipboard = { text, html };
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } finally {
      ta.remove();
      pendingClipboard = null;
    }
    if (!ok) throw new Error('Clipboard unavailable');
  }

  // True while a Copy button is building its text (see withRenderedText).
  let renderedText = false;

  // Text of `el` without our own buttons' labels.
  //  - While copying: the live, rendered innerText (keeps line breaks between list
  //    items / paragraphs), with our buttons hidden for the duration of the read.
  //  - Otherwise (DOM scans, run often): a detached clone, which is cheap but has no
  //    layout, so its innerText is just textContent.
  function getCleanInnerText(el) {
    if (renderedText && el.isConnected) {
      const btns = Array.from(el.querySelectorAll('.uw-copy-btn'));
      const prev = btns.map(b => b.style.display);
      btns.forEach(b => { b.style.display = 'none'; });
      // Inline widgets (e.g. QBankly's image links) render as blocks and break a
      // sentence across lines; a line that starts lowercase just continues it.
      try { return (el.innerText || '').replace(/[ \t]*\n[ \t]*(?=[a-z])/g, ' '); }
      finally { btns.forEach((b, i) => { b.style.display = prev[i]; }); }
    }
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.uw-copy-btn').forEach(b => b.remove());
    return clone.innerText || clone.textContent || '';
  }

  function withRenderedText(fn) {
    renderedText = true;
    try { return fn(); } finally { renderedText = false; }
  }

  // Cheap length of `el`'s text minus our buttons' labels — for scans.
  function scanTextLength(el) {
    let len = (el.textContent || '').trim().length;
    for (const b of el.querySelectorAll('.uw-copy-btn')) len -= (b.textContent || '').length;
    return len;
  }

  // ══════════════════════════════════════════════════════════════
  // UI
  // ══════════════════════════════════════════════════════════════

  function injectStyles() {
    if (document.getElementById('uw-unlocker-styles')) return;
    const style = document.createElement('style');
    style.id = 'uw-unlocker-styles';
    style.textContent = [
      '.uw-copy-btn { display: inline-flex; align-items: center; gap: 5px; margin-left: 10px; padding: 3px 11px; background: #2563eb; color: #fff !important; border: none; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; vertical-align: middle; box-shadow: 0 2px 6px rgba(0,0,0,0.2); transition: background 0.15s; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }',
      '.uw-copy-btn:hover { background: #1d4ed8; }',
      '.uw-copy-btn.success { background: #16a34a; }',
      '.uw-img-btn { display: block; margin: 6px 0 2px 0; }',
      '.uw-img-btn.uw-img-btn-inline { display: inline-flex; margin: 0 0 0 6px; }',
      '.uw-table-btn { display: flex; width: fit-content; margin: 0 0 6px 0; }',
      '#uw-toast { position: fixed; bottom: 30px; right: 24px; z-index: 2147483647; background: #1e293b; color: #fff; border-radius: 8px; padding: 10px 16px; font-size: 13px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; box-shadow: 0 4px 14px rgba(0,0,0,0.3); opacity: 0; transform: translateY(6px); transition: opacity 0.2s, transform 0.2s; pointer-events: none; }',
      '#uw-toast.show { opacity: 1; transform: translateY(0); }',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  // "Unlock copy protection": make all text selectable. Our buttons stay
  // unselectable so dragging across them doesn't pick up their labels.
  function setUnlockStyles(on) {
    const existing = document.getElementById('uw-unlock-styles');
    if (!on) { if (existing) existing.remove(); return; }
    if (existing) return;
    const style = document.createElement('style');
    style.id = 'uw-unlock-styles';
    style.textContent = [
      '* { -webkit-user-select: text !important; user-select: text !important; }',
      '.uw-copy-btn, .uw-copy-btn * { -webkit-user-select: none !important; user-select: none !important; }',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  // Remove inline oncopy="return false"-style blockers. Only elements that carry
  // such an attribute are visited (this runs after every page change).
  const BLOCKER_ATTRS = ['oncopy', 'oncut', 'onselectstart', 'oncontextmenu', 'ondragstart'];
  const BLOCKER_SEL   = BLOCKER_ATTRS.map(a => `[${a}]`).join(',');
  function stripInlineHandlers() {
    for (const el of document.querySelectorAll(BLOCKER_SEL)) {
      for (const attr of BLOCKER_ATTRS) el.removeAttribute(attr);
    }
  }

  function showToast(msg) {
    let t = document.getElementById('uw-toast');
    if (!t) { t = document.createElement('div'); t.id = 'uw-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 2500);
  }

  // ══════════════════════════════════════════════════════════════
  // BUTTON LOGIC
  // ══════════════════════════════════════════════════════════════

  function makeCopyBtn(getText) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'uw-copy-btn';
    btn.textContent = 'Copy';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      let text = withRenderedText(getText);
      if (!text) { showToast('Could not extract text.'); return; }
      // Apply anti-fingerprinting clean if enabled
      if (window.__uwAntiFp !== false) text = cleanText(text);
      try {
        await copyToClipboard(text);
      } catch (err) {
        showToast('Could not copy: ' + (err && err.message ? err.message : String(err)));
        return;
      }
      btn.textContent = 'Copied!';
      btn.classList.add('success');
      showToast(window.__uwAntiFp !== false ? 'Copied & sanitised.' : 'Copied.');
      setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('success'); }, 2000);
    });
    return btn;
  }

  // Strips the "(Choice X)" / "(Choices X and Y)" prefix from copied choice text
  function stripChoiceHeading(t) {
    return t.replace(/^\(Choices?\s+[A-Z][^)]*\)\s*/i, '').trim();
  }

  // Regex that matches both "(Choice X)" and "(Choices X and Y)" headings
  const CHOICE_RE = /^\(Choices?\s+[A-Z]/i;

  // Returns true if this (Choice X) element is an inline parenthetical reference
  // inside a sentence, NOT a dedicated section heading.
  // Heuristic: if there's substantial text before it in the same parent, it's inline.
  function isInlineChoiceRef(el) {
    const parent = el.parentElement;
    if (!parent) return false;
    let textBefore = '';
    for (const node of parent.childNodes) {
      if (node === el) break;
      textBefore += (node.textContent || '');
    }
    return textBefore.trim().length > 10;
  }

  function findEduObjHeading() {
    const all = Array.from(document.querySelectorAll('*'));
    for (const el of all) {
      if (el.children.length > 6) continue;
      if (el.closest('.uw-copy-btn')) continue;
      const raw = el.textContent || '';
      if (raw.length > 60 || !/educational objective/i.test(raw)) continue; // cheap pre-filter
      const text = getCleanInnerText(el).trim();
      if (/^educational objective[:\s]*$/i.test(text)) return el;
    }
    return null;
  }

  // UWorld's "Subject / System / Topic" or QBankly's "Subject / System / Q ID" footer
  function isMetaBlock(t) {
    return /subject/i.test(t) && /system/i.test(t) && /topic|\bq\s*id\b/i.test(t) && t.length < 350;
  }

  function getTextAfterEl(headingEl) {
    let node = headingEl;
    for (let i = 0; i < 6; i++) {
      let sib = node.nextElementSibling;
      while (sib) {
        const t = getCleanInnerText(sib).trim();
        if (/^(medical library|copyright|microbiology|hematology|references|\(choices?\s+[a-z])/i.test(t)) break;
        // Break on UWorld Subject/System/Topic metadata block (appears before copyright)
        if (isMetaBlock(t)) break;
        if (t.length > 30) {
          let result = t;
          let next = sib.nextElementSibling;
          while (next) {
            const nt = getCleanInnerText(next).trim();
            if (/^(medical library|copyright|microbiology|hematology|references|educational objective|\(choices?\s+[a-z])/i.test(nt)) break;
            // Also stop at UWorld Subject/System/Topic metadata block
            if (isMetaBlock(nt)) break;
            if (nt.length > 0) result += '\n\n' + nt;
            next = next.nextElementSibling;
            if (result.length > 2000) break;
          }
          return result;
        }
        sib = sib.nextElementSibling;
      }
      if (node.parentElement) node = node.parentElement;
      else break;
    }
    return null;
  }

  function injectEduObjButton() {
    document.querySelectorAll('.uw-edu-btn').forEach(b => {
      const parent = b.parentElement;
      if (!parent || !/^educational objective[:\s]*$/i.test(getCleanInnerText(parent).trim())) b.remove();
    });
    const heading = findEduObjHeading();
    if (!heading || heading.querySelector('.uw-copy-btn')) return;
    if (!window.__uwEduBtn) return;
    const btn = makeCopyBtn(() => {
      // Primary: look for text in a sibling element after the heading
      const t = getTextAfterEl(heading);
      if (t) return t;
      // Fallback A: EO text is often inline in the same <p> as the <strong> heading
      // e.g. <p><strong>Educational objective:</strong> text here...</p>
      // Only use if parentEl is a tight wrapper (not a large section div),
      // otherwise we'd return the entire section including references etc.
      const parentEl = heading.parentElement;
      if (parentEl && parentEl.children.length <= 6) {
        const parentText = getCleanInnerText(parentEl).trim()
          .replace(/^educational objective[:\s]*/i, '').trim();
        // Must be a short-to-medium inline EO, not a full section dump
        if (parentText.length > 20 && parentText.length < 1000) return parentText;
      }
      // Fallback B: regex scan of full body text
      const full = getCleanInnerText(document.body);
      const m = full.match(/educational objective[:\s]*([\s\S]{20,800}?)(?:medical library|copyright|references|\bsubject\b[\s\S]{0,50}\bsystem\b)/i);
      return m ? m[1].trim() : null;
    });
    btn.title = 'Copy Educational Objective';
    btn.classList.add('uw-edu-btn');
    heading.appendChild(btn);
  }

  function injectChoiceButtons() {
    // Drop buttons whose element no longer is a choice heading (re-used by a re-render)
    document.querySelectorAll('.uw-choice-btn').forEach(b => {
      const parent = b.parentElement;
      if (!parent || !CHOICE_RE.test(getCleanInnerText(parent).trim())) b.remove();
    });
    if (!window.__uwChoiceBtn) return;
    const all = Array.from(document.querySelectorAll('*'));
    for (const el of all) {
      if (el.children.length > 10) continue;
      if (el.querySelector('.uw-copy-btn')) continue;
      const text = (el.textContent || '').trim();

      // Match "(Choice X)" single headings (short) OR "(Choices X and Y)" combined headings
      const isSingle   = /^\(Choice\s+[A-Z]\)/i.test(text) && text.length <= 200;
      const isCombined = /^\(Choices\s+[A-Z]/i.test(text) && text.length <= 1200;
      if (!isSingle && !isCombined) continue;
      if (isInlineChoiceRef(el)) continue; // skip inline (Choice X) mid-sentence refs
      // A short paragraph that starts with its <strong>(Choice X)</strong> matches
      // too — put the button on the innermost heading only, never on both.
      if (Array.from(el.children).some(c => CHOICE_RE.test((c.textContent || '').trim()))) continue;

      const capturedEl = el;
      const capturedText = text;
      const btn = makeCopyBtn(() => {
        // For short headings walk up to find the full explanation block
        if (capturedText.length <= 200) {
          let node = capturedEl;
          for (let i = 0; i < 5; i++) {
            // Stop once we've walked into a container spanning another choice section.
            // (Other headings carry their own button; counting "(Choice" in the text
            // would also count inline references like "…unlike (Choice B)".)
            const others = Array.from(node.querySelectorAll('.uw-choice-btn')).filter(b => b !== btn);
            if (others.length) break;
            const t = getCleanInnerText(node).trim();
            // Only return once we have meaningfully more text than the heading itself
            if (t.length > capturedText.length + 20) {
              const stripped = stripChoiceHeading(t);
              if (stripped.length > 10) return stripped;
            }
            if (node.parentElement) node = node.parentElement;
            else break;
          }
          // Walk-up found nothing useful — avoid returning the bare heading
          return null;
        }
        // Combined headings already contain the full explanation text
        const combined = stripChoiceHeading(getCleanInnerText(capturedEl).trim());
        return combined.length > 10 ? combined : null;
      });
      btn.title = 'Copy this choice explanation';
      btn.classList.add('uw-choice-btn');
      el.appendChild(btn);
    }
  }

  // ══════════════════════════════════════════════════════════════
  // TOP EXPLANATION BUTTON
  // Copies the main answer explanation above all (Choice X) sections
  // ══════════════════════════════════════════════════════════════

  // Previous siblings of `node` that hold explanation text, nearest first.
  function textSiblingsBefore(node) {
    const sibs = [];
    for (let s = node.previousElementSibling; s; s = s.previousElementSibling) {
      if (scanTextLength(s) > 30) sibs.push(s);
    }
    return sibs;
  }

  function hasTable(el) {
    return el.matches('table') || !!el.querySelector('table');
  }

  // The first (Choice X) or (Choices X and Y) section heading in DOM order, or null.
  function findFirstChoiceHeading() {
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length > 10) continue;
      if (el.closest('.uw-copy-btn')) continue;
      const t = (el.textContent || '').trim();
      if (CHOICE_RE.test(t) && t.length < 300 && !isInlineChoiceRef(el)) return el;
    }
    return null;
  }

  // The explanation text above the (Choice X) sections:
  //   { choiceNode — the first choice section, at the level where the explanation
  //                  paragraphs are its previous siblings
  //     prevSibs   — those paragraphs (and any summary tables), nearest first }
  // or null.
  function findTopExplanation() {
    const firstChoiceEl = findFirstChoiceHeading();
    if (!firstChoiceEl) return null;
    // Walk UP from the first choice element until we reach the level where the
    // explanation paragraphs sit as previous siblings of the choices.
    let choiceNode = firstChoiceEl;
    for (let depth = 0; depth < 10; depth++) {
      const prevSibs = textSiblingsBefore(choiceNode);
      if (prevSibs.length > 0) return { choiceNode, prevSibs };
      if (choiceNode.parentElement) choiceNode = choiceNode.parentElement;
      else break;
    }
    return null;
  }

  function injectTopButton() {
    const existing = document.querySelector('.uw-top-btn');
    if (!window.__uwTopBtn) return;

    const top = findTopExplanation();
    if (!top) { if (existing) existing.remove(); return; }
    const { choiceNode, prevSibs } = top;

    // Anchor on the topmost text block that isn't a table, so the button sits
    // below any summary table (which has its own Copy Table button).
    const textSibs = prevSibs.filter(s => !hasTable(s));
    const anchor = textSibs.length ? textSibs[textSibs.length - 1] : prevSibs[prevSibs.length - 1];

    // Already in the right place? (The page may re-render and reuse nodes when
    // moving between questions, leaving a stale button behind.)
    if (existing && existing._uwAnchor === anchor && existing._uwChoiceNode === choiceNode && existing.isConnected) return;
    if (existing) existing.remove();

    // Collects ALL previous siblings' text, skipping tables
    const btn = makeCopyBtn(() => {
      const parts = [];
      for (let s = choiceNode.previousElementSibling; s; s = s.previousElementSibling) {
        if (hasTable(s)) continue;
        const t = getCleanInnerText(s).trim();
        if (t.length > 20) parts.unshift(t);
      }
      return parts.join('\n\n') || null;
    });
    btn.title = 'Copy full explanation (top section)';
    btn.classList.add('uw-top-btn');
    btn._uwAnchor = anchor;
    btn._uwChoiceNode = choiceNode;

    if (anchor.tagName === 'TABLE') anchor.parentNode.insertBefore(btn, anchor);
    else anchor.insertBefore(btn, anchor.firstChild);
  }


  // ══════════════════════════════════════════════════════════════
  // IMAGE COPY BUTTONS
  // Copies diagrams / figures to the clipboard as PNG.
  // Works for large inline images AND for the Exhibit Display modal.
  // ══════════════════════════════════════════════════════════════

  // Step 1: Fetch raw image bytes via background service worker (bypasses CORS).
  // Fast-path: data: URLs are already inline — decode without a background round-trip.
  function base64ToBlob(b64, type) {
    const binary = atob(b64);
    const arr    = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
    return new Blob([arr], { type });
  }

  // Background-worker fetch (bypasses CORS via host_permissions).
  function fetchViaBackground(url) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'FETCH_IMAGE', url }, (resp) => {
        if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
        if (!resp || !resp.ok) { reject(new Error(resp ? resp.error : 'No response from background')); return; }
        try { resolve(base64ToBlob(resp.base64, resp.contentType || 'image/png')); }
        catch (e) { reject(e); }
      });
    });
  }

  // Step 1: the image's bytes as a Blob.
  async function imgToBlob(img) {
    const src = img.currentSrc || img.src;
    if (!src) throw new Error('Image has no source');
    // data: URLs are already inline
    if (src.startsWith('data:')) {
      const comma = src.indexOf(',');
      if (comma === -1) throw new Error('Malformed data URL');
      const mime = (src.slice(0, comma).match(/data:([^;,]+)/) || [])[1] || 'image/png';
      return base64ToBlob(src.slice(comma + 1), mime);
    }
    // Fetch from here first: the request looks like the page's own (origin/referrer),
    // which some image servers (QBankly's) require. Needs the server to allow CORS.
    try {
      const r = await fetch(src);
      if (r.ok) {
        const blob = await r.blob();
        if (blob.size && blob.type.startsWith('image/')) return blob;
      }
    } catch (_) { /* CORS-blocked — fall through */ }
    return fetchViaBackground(src);
  }

  // Step 2: Convert any image Blob (JPEG, WebP, etc.) → PNG Blob via canvas.
  // The Clipboard API only accepts image/png, so this conversion is always required.
  // createImageBitmap isn't subject to the page's CSP (unlike a blob: <img>), so try
  // it first; SVGs aren't supported by it, so those fall back to an <img>.
  function loadAsImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload  = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Image load failed')); };
      img.src = url;
    });
  }

  async function blobToPng(blob) {
    let source;
    try { source = await createImageBitmap(blob); }
    catch (_) { source = await loadAsImage(blob); }
    const w = source.naturalWidth || source.width;
    const h = source.naturalHeight || source.height;
    if (!w || !h) throw new Error('Image has no dimensions (SVG or corrupt?)');
    const canvas = document.createElement('canvas');
    canvas.width  = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get canvas context');
    ctx.drawImage(source, 0, 0);
    if (source.close) source.close();
    return new Promise((resolve, reject) => {
      canvas.toBlob(png => {
        if (png) resolve(png);
        else reject(new Error('canvas.toBlob returned null — image may be invalid'));
      }, 'image/png');
    });
  }

  function makeImageCopyBtn(getImg) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'uw-copy-btn uw-img-btn';
    btn.textContent = 'Copy Image';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      const img = getImg();
      if (!img) { showToast('No image found.'); return; }
      try {
        const rawBlob = await imgToBlob(img);   // fetch (any format)
        const pngBlob = await blobToPng(rawBlob); // convert to PNG for clipboard
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
        btn.textContent = 'Copied!';
        btn.classList.add('success');
        showToast('Image copied to clipboard.');
        setTimeout(() => { btn.textContent = 'Copy Image'; btn.classList.remove('success'); }, 2000);
      } catch (err) {
        showToast('Could not copy image: ' + (err && err.message ? err.message : String(err)));
      }
    });
    return btn;
  }

  // Find the explanation panel — the right-hand panel containing the answer explanation.
  // Heuristic: locate the "Explanation" tab label and walk up to its panel container.
  let panelCache;   // per injectAllButtons pass (undefined = not looked up yet)
  function getExplanationPanel() {
    if (panelCache !== undefined) return panelCache;
    return (panelCache = findExplanationPanel());
  }

  function findExplanationPanel() {
    const all = Array.from(document.querySelectorAll('*'));
    for (const el of all) {
      if (el.children.length > 4) continue;
      if ((el.textContent || '').trim() !== 'Explanation') continue;
      // Walk up to find a sizeable ancestor that wraps the whole right panel
      let node = el.parentElement;
      for (let i = 0; i < 8; i++) {
        if (!node) break;
        // Stop at a container that also holds explanation text (paragraphs / images)
        if (node.querySelectorAll('p, img').length > 4) return node;
        node = node.parentElement;
      }
    }
    return null;
  }

  // img → its Copy Image button. A WeakMap (not a data- attribute) so that a button
  // removed by a page re-render gets re-created even if the <img> node survives.
  const imgButtons = new WeakMap();

  function isBigEnough(img) {
    const w = img.naturalWidth  || img.offsetWidth;
    const h = img.naturalHeight || img.offsetHeight;
    return w >= 100 && h >= 60;
  }

  // Image may not have loaded yet — rescan once it has.
  function rescanOnLoad(img) {
    if (img.complete || img.dataset.uwImgWatch) return;
    img.dataset.uwImgWatch = '1';
    img.addEventListener('load', () => {
      delete img.dataset.uwImgWatch;  // allow re-watch if src changes later
      scheduleInject(150);
    }, { once: true });
  }

  const DIALOG_SEL = '[role="dialog"], [aria-modal="true"]';

  function largestImage(root) {
    let best = null, bestArea = 0;
    for (const img of root.querySelectorAll('img')) {
      if (img.closest('.uw-copy-btn')) continue;
      if (!isBigEnough(img)) { rescanOnLoad(img); continue; }
      const area = (img.naturalWidth || img.offsetWidth) * (img.naturalHeight || img.offsetHeight);
      if (area > bestArea) { best = img; bestArea = area; }
    }
    return best;
  }

  function injectImageButtons() {
    if (!window.__uwImageBtn) return;

    // ── A. Large images scoped to the explanation panel only ───────
    const panel = getExplanationPanel();
    if (panel) {
      for (const img of panel.querySelectorAll('img')) {
        if (img.closest('.uw-copy-btn') || img.closest(DIALOG_SEL)) continue;
        if (!isBigEnough(img)) { rescanOnLoad(img); continue; }
        const existing = imgButtons.get(img);
        if (existing && existing.isConnected) continue;

        // Images are often wrapped in a clickable "enlarge" button/link (QBankly).
        // Put ours after that wrapper — a button inside a button is invalid and
        // ends up hidden beside the image.
        const wrapper = img.parentElement && img.parentElement.closest('button, a');
        const anchor = wrapper && panel.contains(wrapper) ? wrapper : img;

        const btn = makeImageCopyBtn(() => img);
        imgButtons.set(img, btn);
        anchor.parentNode.insertBefore(btn, anchor.nextSibling);
      }
    }

    // ── B. UWorld "Exhibit Display" modal ─────────────────────────
    const all = Array.from(document.querySelectorAll('*'));
    for (const el of all) {
      if (el.children.length > 4) continue;
      const t = (el.textContent || '').trim();
      if (t !== 'Exhibit Display') continue;

      // Walk up to find the modal root (stop once we reach an element with an img inside)
      let container = el;
      for (let i = 0; i < 8; i++) {
        if (container.querySelector('img')) break;
        if (container.parentElement) container = container.parentElement;
        else break;
      }
      if (container.querySelector('.uw-img-btn')) continue; // already injected
      // The largest image is the exhibit (the first one may be a toolbar icon);
      // none big enough yet → rescanOnLoad (in largestImage) retries once it loads.
      const modalImg = largestImage(container);
      if (!modalImg) continue;

      const btn = makeImageCopyBtn(() => largestImage(container) || modalImg);
      if (modalImg.parentNode) modalImg.parentNode.insertBefore(btn, modalImg.nextSibling);
    }

    // ── C. Image viewer dialogs (QBankly's zoom viewer, etc.) ─────
    for (const dlg of document.querySelectorAll(DIALOG_SEL)) {
      if (dlg.parentElement && dlg.parentElement.closest(DIALOG_SEL)) continue; // outermost only
      if (dlg.querySelector('.uw-img-btn')) continue;
      const img = largestImage(dlg);
      if (!img) continue;

      // Re-query on click: the viewer may swap the <img> node while zooming.
      const btn = makeImageCopyBtn(() => largestImage(dlg) || img);
      const download = Array.from(dlg.querySelectorAll('button, a')).find(b =>
        !b.classList.contains('uw-copy-btn') &&
        /download/i.test(b.getAttribute('aria-label') || b.title || b.textContent || ''));
      if (download) {
        // Sit in the viewer's toolbar, next to its Download button
        btn.classList.add('uw-img-btn-inline');
        download.parentNode.insertBefore(btn, download.nextSibling);
      } else {
        img.parentNode.insertBefore(btn, img.nextSibling);
      }
    }
  }

  // ══════════════════════════════════════════════════════════════
  // TABLE COPY BUTTONS
  // Copies a table as rich HTML (keeps its grid when pasted into Anki, Docs, Word)
  // plus tab-separated plain text (pastes into a spreadsheet).
  // ══════════════════════════════════════════════════════════════

  const tableButtons = new WeakMap();

  function tableToText(table) {
    const anti = window.__uwAntiFp !== false;
    return Array.from(table.rows).map(row =>
      Array.from(row.cells).map(cell => {
        let t = getCleanInnerText(cell);
        if (anti) t = normalizeChars(t);
        // Keep each cell on one line so rows stay rows
        // (a line that starts lowercase just continues the previous one)
        return t.split(/\s*\n\s*/).filter(Boolean)
          .reduce((out, line) => !out ? line : out + (/^[a-z]/.test(line) ? ' ' : '; ') + line, '')
          .replace(/[ \t]+/g, ' ').trim();
      }).join('\t')
    ).join('\n');
  }

  const CELL_STYLE = 'border:1px solid #999;padding:4px 8px;vertical-align:top;text-align:left';

  function tableToHtml(table) {
    const clone = table.cloneNode(true);
    clone.querySelectorAll('.uw-copy-btn, script, style, img, svg, picture, video').forEach(n => n.remove());
    // Unwrap links/buttons (e.g. "show image" links) but keep their text
    clone.querySelectorAll('a, button').forEach(n => n.replaceWith(...n.childNodes));
    // Strip page classes/styles/handlers; keep only the table structure
    for (const el of [clone, ...clone.querySelectorAll('*')]) {
      for (const attr of Array.from(el.attributes)) {
        if (attr.name !== 'colspan' && attr.name !== 'rowspan') el.removeAttribute(attr.name);
      }
    }
    if (window.__uwAntiFp !== false) {
      const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) n.nodeValue = normalizeChars(n.nodeValue);
    }
    clone.setAttribute('style', 'border-collapse:collapse');
    clone.querySelectorAll('th, td').forEach(c => c.setAttribute('style', CELL_STYLE));
    return clone.outerHTML;
  }

  function makeTableCopyBtn(table) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'uw-copy-btn uw-table-btn';
    btn.textContent = 'Copy Table';
    btn.title = 'Copy this table';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      try {
        await copyToClipboard(withRenderedText(() => tableToText(table)), tableToHtml(table));
      } catch (err) {
        showToast('Could not copy table: ' + (err && err.message ? err.message : String(err)));
        return;
      }
      btn.textContent = 'Copied!';
      btn.classList.add('success');
      showToast('Table copied.');
      setTimeout(() => { btn.textContent = 'Copy Table'; btn.classList.remove('success'); }, 2000);
    });
    return btn;
  }

  // The question's answer-choice list is laid out as a table on UWorld; it is
  // not content worth copying, so it never gets a Copy Table button.
  function isAnswerChoiceTable(table) {
    if (table.querySelector('input[type="radio"], [role="radio"], mat-radio-button, .mat-radio-button, .mat-mdc-radio-button')) return true;
    // Fallback: every row starts with a lettered option ("A.", "B)", …) in sequence
    const rows = Array.from(table.rows);
    return rows.length >= 2 && rows.every((row, i) =>
      new RegExp('^\\s*' + String.fromCharCode(65 + i) + '[.)]').test(row.textContent || ''));
  }

  // UWorld's Lab Values panel: reference-range tables (header "… Reference Range",
  // panel has an "SI Reference Intervals" toggle). Not explanation content either.
  function isRefRangeTable(table) {
    const head = table.rows[0] ? table.rows[0].textContent || '' : '';
    return /reference\s+(range|interval)/i.test(head);
  }

  function findLabPanels(explanationPanel) {
    const panels = [];
    for (const el of document.querySelectorAll('label, span, div')) {
      if (el.children.length > 3 || !/^SI Reference Intervals$/i.test((el.textContent || '').trim())) continue;
      // The panel is the nearest ancestor holding a reference-range table. Requiring that
      // kind of table (not just any) stops the climb from reaching a page-wide wrapper
      // while a tab is still loading.
      let node = el.parentElement;
      for (let i = 0; node && i < 6; i++, node = node.parentElement) {
        if (explanationPanel && node.contains(explanationPanel)) break;   // climbed past the panel
        if (Array.from(node.querySelectorAll('table')).some(isRefRangeTable)) { panels.push(node); break; }
      }
    }
    return panels;
  }

  //   inExplanation — explanation tables often have a "Reference range" column, so the
  //                   header test is only used for tables found outside the explanation.
  function isLabValuesTable(table, labPanels, inExplanation) {
    if (labPanels.some(p => p.contains(table))) return true;
    return !inExplanation && isRefRangeTable(table);
  }

  // QBankly's Test History list and its reports (/history, /history/details) are
  // tables of past tests, not explanation content.
  function isTablelessPage() {
    return /(^|\.)qbankly\.(app|com)$/i.test(location.hostname) && /^\/history(\/|$)/i.test(location.pathname);
  }

  // Where the explanation begins: tables before this point (question stem, answer
  // choices) never get a button. null while still answering → no table buttons at all.
  // Once explanation sections are showing ("Explanation" heading, (Choice X),
  // Educational objective), it is whichever of these comes LAST on the page:
  //   • the "Explanation" heading (it can sit above the question, e.g. as a tab)
  //   • the last radio button / the answer-choice table (the end of the answers)
  // If none exist, the top of the explanation text above the (Choice X) sections.
  function findExplanationStart(labPanels) {
    let label = null;
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length > 4 || el.closest('.uw-copy-btn')) continue;
      if ((el.textContent || '').trim() === 'Explanation') { label = el; break; }
    }
    const top = findTopExplanation();
    if (!label && !top && !findEduObjHeading()) return null;   // still answering

    // Radios in the Lab Values panel or a popup dialog aren't answer choices
    const radios = Array.from(document.querySelectorAll('input[type="radio"], [role="radio"]'))
      .filter(r => !r.closest(DIALOG_SEL) && !labPanels.some(p => p.contains(r)));
    const answerTables = Array.from(document.querySelectorAll('table')).filter(isAnswerChoiceTable);
    const marks = [label, radios[radios.length - 1], answerTables[answerTables.length - 1]].filter(Boolean);
    if (marks.length) {
      return marks.reduce((last, m) => (last.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) ? m : last);
    }
    return top ? top.prevSibs[top.prevSibs.length - 1] : null;
  }

  // Is `table` at or after `start` in the page (and not part of it, like the answer table)?
  function isAtOrAfter(start, table) {
    if (start === table) return !isAnswerChoiceTable(table);
    return !!(start.compareDocumentPosition(table) & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY));
  }

  function injectTableButtons() {
    if (isTablelessPage()) {   // SPA navigation may have brought buttons from another page
      document.querySelectorAll('.uw-table-btn').forEach(b => b.remove());
      return;
    }
    if (!window.__uwTableBtn) return;
    const panel = getExplanationPanel();
    const labPanels = findLabPanels(panel);
    const start = findExplanationStart(labPanels);
    for (const table of document.querySelectorAll('table')) {
      if (table.parentElement && table.parentElement.closest('table')) continue; // nested
      const existing = tableButtons.get(table);
      const inExplanation = !!start && isAtOrAfter(start, table);
      if (!inExplanation || table.rows.length < 2 || scanTextLength(table) < 20 ||
          isAnswerChoiceTable(table) || isLabValuesTable(table, labPanels, panel ? panel.contains(table) : true)) {
        if (existing) { existing.remove(); tableButtons.delete(table); }
        continue;
      }
      if (existing && existing.isConnected && existing.nextElementSibling === table) continue;
      if (existing) existing.remove();
      const btn = makeTableCopyBtn(table);
      tableButtons.set(table, btn);
      table.parentNode.insertBefore(btn, table);
    }
  }

  function injectAllButtons() {
    if (!enabled) return;
    if (SETTINGS.unlock) stripInlineHandlers();
    panelCache = undefined;
    try {
      injectTopButton();
      injectEduObjButton();
      injectChoiceButtons();
      injectImageButtons();
      injectTableButtons();
    } finally {
      panelCache = undefined;
    }
  }


  // ══════════════════════════════════════════════════════════════
  // SETTINGS + INIT
  // ══════════════════════════════════════════════════════════════

  const DEFAULTS = { copyEnabled: true, eduBtn: true, choiceBtn: true, antiFp: true, unlock: true, topBtn: true, imageBtn: true, tableBtn: true };
  let SETTINGS = Object.assign({}, DEFAULTS);

  // False once the extension is reloaded/updated while this page is open.
  function alive() {
    try { return !!chrome.runtime?.id; } catch (_) { return false; }
  }

  function applySettings() {
    window.__uwAntiFp    = SETTINGS.antiFp;
    window.__uwUnlock    = SETTINGS.unlock;
    window.__uwEduBtn    = SETTINGS.eduBtn;
    window.__uwChoiceBtn = SETTINGS.choiceBtn;
    window.__uwTopBtn    = SETTINGS.topBtn;
    window.__uwImageBtn  = SETTINGS.imageBtn;
    window.__uwTableBtn  = SETTINGS.tableBtn;
    if (enabled && document.documentElement) setUnlockStyles(SETTINGS.unlock);

    document.querySelectorAll('.uw-edu-btn').forEach(b => {
      b.style.display = SETTINGS.eduBtn ? '' : 'none';
    });
    document.querySelectorAll('.uw-choice-btn').forEach(b => {
      b.style.display = SETTINGS.choiceBtn ? '' : 'none';
    });
    document.querySelectorAll('.uw-top-btn').forEach(b => {
      b.style.display = SETTINGS.topBtn ? '' : 'none';
    });
    document.querySelectorAll('.uw-img-btn').forEach(b => {
      b.style.display = SETTINGS.imageBtn ? '' : 'none';
    });
    document.querySelectorAll('.uw-table-btn').forEach(b => {
      b.style.display = SETTINGS.tableBtn ? '' : 'none';
    });
  }

  function init() {
    if (!enabled) return;
    injectStyles();
    injectAllButtons();
    applySettings();
    startObserver();
  }

  // Undo everything visible: our buttons, toast, the user-select override.
  function teardown() {
    observer.disconnect();
    clearTimeout(_injectTimer);
    _injectTimer = null;   // or scheduleInject would think one is still pending
    document.querySelectorAll('.uw-copy-btn, #uw-toast, #uw-unlocker-styles, #uw-unlock-styles').forEach(el => el.remove());
  }

  function setEnabled(on) {
    enabled = on;
    if (on) init();
    else teardown();
  }

  function whenReady(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn, { once: true });
    } else {
      fn();
    }
  }

  chrome.storage.local.get(DEFAULTS, (stored) => {   // settings live in local (background.js copies them to sync)
    SETTINGS = Object.assign({}, DEFAULTS, stored);
    enabled = SETTINGS.copyEnabled;
    applySettings();
    whenReady(init);
  });

  // Live updates from the popup / options page.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let touched = false;
    for (const key of Object.keys(DEFAULTS)) {
      if (key in changes) { SETTINGS[key] = changes[key].newValue ?? DEFAULTS[key]; touched = true; }
    }
    if (!touched) return;
    if ('copyEnabled' in changes && SETTINGS.copyEnabled !== enabled) {
      whenReady(() => setEnabled(SETTINGS.copyEnabled));
      return;
    }
    applySettings();
    if (enabled) injectAllButtons();
  });

  // Throttle injectAllButtons so rapid DOM mutations don't spam querySelectorAll('*').
  // A throttle, not a debounce: on a page that never stops changing, a debounce that
  // restarts on every mutation would keep putting the scan off and no button would appear.
  let _injectTimer = null;
  function scheduleInject(delay) {
    if (_injectTimer) return;
    _injectTimer = setTimeout(() => { _injectTimer = null; injectAllButtons(); }, delay);
  }

  const observer = new MutationObserver(() => {
    if (!enabled) return;
    if (!alive()) { observer.disconnect(); return; }
    scheduleInject(250);
  });

  function startObserver() {
    if (!enabled) return;
    if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    else setTimeout(startObserver, 100);
  }

})();
