// QBank2Anki — background service worker
// Bridge between content scripts and AnkiConnect (localhost:8765).
// Using the background script avoids any mixed-content restrictions that
// would block a direct fetch from the HTTPS page context.
//
// Actions:
//   ankiBrowse — opens the Anki browser GUI (guiBrowse)
//   ankiCount  — returns the matching card ids (findCards)
//   ankiImages — returns the Sketchy images referenced by the matching notes'
//                fields: [{ noteId, field, file, raw }]  (findNotes + notesInfo)
//   ankiMedia  — returns one media file as a data: URL (retrieveMediaFile);
//                with `thumb: px`, a small copy no bigger than px on its long side
//   ankiPreview — the cards shown by the hover preview, grouped by note
//                (findCards, then multi[cardsInfo…]) — see fetchPreview
//   previewCached — the last ankiPreview result for a query, from session memory
//                (no Anki call): { t, data } or null
//   ankiPreviewMany — get the previews of several questions ready (saved to session
//                memory) with one collection search — see fetchPreviewMany
//   ankiSuspend — suspend (suspend: true) or unsuspend (false) card ids, from the
//                hover preview's buttons (suspend / unsuspend)
//   ankiDecks   — every deck name, sorted (deckNames), without an empty "Default" —
//                for the hover preview's deck menu
//   ankiChangeDeck — move card ids to the deck named `deck` (changeDeck; Anki makes
//                the deck if it doesn't exist)
//   ankiNoteFields — one note's full field values (notesInfo), plus the names of the
//                fields the hover preview shows as its text and its "Extra"
//   ankiUpdateField — set one field of one note (updateNoteFields), for the hover
//                preview's editor and its undo

const ANKI_CONNECT_URL     = 'http://localhost:8765';
const ANKI_CONNECT_VERSION = 6;
const FETCH_TIMEOUT_MS     = 8000;
const BROWSE_TIMEOUT_MS    = 25000; // newer AnkiConnect replies only once the Browser's editor has loaded
const MEDIA_TIMEOUT_MS     = 20000;
const MAX_NOTES            = 30;    // cap notesInfo work for very broad queries
const MAX_PREVIEW_CARDS    = 80;    // cap cardsInfo work for the hover preview
const MAX_FIELD_CHARS      = 20000; // a preview field longer than this is cut (huge tables, pasted images…)
const MAX_THUMB_PX         = 800;   // largest thumbnail anyone may ask for

const IMG_RE = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;   // \s so data-src is not mistaken for src

// AnKing's Sketchy fields are "Sketchy", "Sketchy 2", "Sketchy Extra". An image counts
// as Sketchy if it sits in one of those fields or its file name says so.
const SKETCHY_RE = /sketchy/i;

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
};

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'FETCH_IMAGE') return fetchImage(request.url, sendResponse);
  switch (request.action) {
    case 'ankiBrowse': return reply(browse(request.query), sendResponse);
    case 'ankiCount':  return reply(findIds(request.query), sendResponse);
    case 'ankiImages': return reply(fetchSketchyImages(request.query), sendResponse);
    case 'ankiMedia':  return reply(fetchMedia(request.file, request.raw, request.thumb), sendResponse);
    case 'ankiPreview': return reply(fetchPreview(request.base, request.query, request.filter).then((data) => {
                          memo.put(`p:${request.query}`, { t: Date.now(), data });
                          return data;
                        }), sendResponse);
    case 'previewCached': return reply(memo.get(`p:${request.query}`), sendResponse);
    case 'ankiPreviewMany': return reply(fetchPreviewMany(request.items, request.filter, request.maxAge), sendResponse);
    case 'ankiSuspend': return reply(setSuspended(request.cards, request.suspend), sendResponse);
    case 'ankiDecks':   return reply(deckList(), sendResponse);
    case 'ankiChangeDeck': return reply(changeDeck(request.cards, request.deck), sendResponse);
    case 'ankiNoteFields': return reply(noteFields(request.note), sendResponse);
    case 'ankiUpdateField': return reply(updateField(request.note, request.field, request.value), sendResponse);
    default:           return false;
  }
});

function reply(promise, sendResponse) {
  promise
    .then((result) => sendResponse({ success: true, result }))
    .catch((err)   => sendResponse({ error: err.message }));
  return true; // keep message channel open for async response
}

// One AnkiConnect call. Resolves with `result`; rejects with a readable Error.
async function anki(action, params, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout    = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let res;
    try {
      res = await fetch(ANKI_CONNECT_URL, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ action, version: ANKI_CONNECT_VERSION, params }),
        signal:  controller.signal,
      });
    } catch (err) {
      throw new Error(
        err.name === 'AbortError'
          ? `AnkiConnect timed out after ${timeoutMs / 1000}s. Is Anki open and responsive?`
          : `Cannot reach AnkiConnect at ${ANKI_CONNECT_URL}. Is Anki open? Details: ${err.message}`
      );
    }

    if (res.status === 403) {
      throw new Error('AnkiConnect refused the request (403) — check its webCorsOriginList setting.');
    }
    const ct = res.headers.get('content-type') || '';
    if (!/json/i.test(ct)) {
      throw new Error(`Unexpected response type: ${ct} (status ${res.status})`);
    }
    const data = await res.json();
    if (data.error) throw new Error(String(data.error));
    return data.result;
  } finally {
    clearTimeout(timeout);
  }
}

// Several AnkiConnect calls in one request. Resolves with one result per call;
// rejects if any of them failed.
//   calls — [[action, params], …]
async function ankiMulti(calls) {
  const results = await anki('multi', {
    actions: calls.map(([action, params]) => ({ action, version: ANKI_CONNECT_VERSION, params })),
  });
  // With a version on each action, each item comes back as { result, error }.
  return results.map((r) => {
    if (r && typeof r === 'object' && !Array.isArray(r) && 'error' in r) {
      if (r.error) throw new Error(String(r.error));
      return r.result;
    }
    return r;
  });
}

// Suspend or unsuspend cards. Only plain card ids are passed on to Anki.
async function setSuspended(cards, suspend) {
  const ids = [...new Set((Array.isArray(cards) ? cards : []).filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) throw new Error('No cards to change');
  await anki(suspend ? 'suspend' : 'unsuspend', { cards: ids });
  return { cards: ids, suspended: !!suspend };
}

// Every deck name, sorted. Like Anki's own deck list, the built-in "Default" deck is
// left out while it has no cards and no subdecks.
async function deckList() {
  const [names, inDefault] = await ankiMulti([['deckNames', {}], ['findCards', { query: 'deck:Default' }]]);
  const decks = Array.isArray(names) ? names : [];
  const hideDefault = !(Array.isArray(inDefault) && inDefault.length) && !decks.some((d) => d.startsWith('Default::'));
  return decks.filter((d) => !(hideDefault && d === 'Default')).sort((a, b) => a.localeCompare(b));
}

// Move cards to another deck. Only plain card ids and a non-empty deck name go to Anki.
async function changeDeck(cards, deck) {
  const ids  = [...new Set((Array.isArray(cards) ? cards : []).filter((id) => Number.isSafeInteger(id) && id > 0))];
  const name = typeof deck === 'string' ? deck.trim() : '';
  if (!ids.length) throw new Error('No cards to move');
  if (!name) throw new Error('No deck given');
  await anki('changeDeck', { cards: ids, deck: name });
  return { cards: ids, deck: name };
}

// One note's fields, uncut: { fields: { name: html }, textField, extraField }.
//   textField / extraField — the fields the preview shows as the note's text and as its
//   "Extra" ('' when it has none of its own).
async function noteFields(noteId) {
  if (!Number.isSafeInteger(noteId) || noteId <= 0) throw new Error('No note given');
  const [info] = await anki('notesInfo', { notes: [noteId] });
  if (!info || !info.fields) throw new Error('Note not found — was it deleted?');
  const fields = {};
  for (const [name, f] of Object.entries(info.fields)) fields[name] = f?.value ?? '';
  const { textField, extraField } = pickFields(info.fields);
  return { fields, textField, extraField };
}

// Set one field of one note. Only a real note id, an existing field name and text go to Anki.
async function updateField(noteId, field, value) {
  if (!Number.isSafeInteger(noteId) || noteId <= 0) throw new Error('No note given');
  if (typeof field !== 'string' || !field) throw new Error('No field given');
  if (typeof value !== 'string') throw new Error('No text given');
  const [info] = await anki('notesInfo', { notes: [noteId] });
  if (!info || !info.fields) throw new Error('Note not found — was it deleted?');
  if (!Object.prototype.hasOwnProperty.call(info.fields, field)) throw new Error(`The note has no "${field}" field`);
  await anki('updateNoteFields', { note: { id: noteId, fields: { [field]: value } } });
  return { note: noteId, field };
}

// ── Hover preview ───────────────────────────────────────────────────────────
// base   — the question's query (every card for it)
// query  — base narrowed by the preview filter (only used when there are too many cards)
// filter — { status: 'all' | 'unsuspended' | 'suspended', flags: [0–7…] ([] = any) }
// Returns:
//   { total, matched, shown, notes: [{ noteId, model, deck, text, extra, extraLabel,
//       cards: [{ cardId, ord, flag, queue, type, interval, due, deck }] }] }
//   a note's deck is its first card's; each card carries its own (they can differ)
//   text / extra are the raw field HTML; the content script makes it safe to show.
//
// Speed matters here (it runs while you hover), and AnkiConnect answers one request
// at a time, so this makes two: the (shared, fast) question search, then a single batch
// with the card details (and, on AnkiConnect versions whose cardsInfo has no flag, the
// flags — looked up by card id, which is instant). The filter is applied here rather
// than with more collection-wide searches.
let cardsInfoHasFlags = null;   // learned from the first cardsInfo reply

async function fetchPreview(base, query, filter = {}) {
  const all = await findIds(base);
  if (!all.length) return { total: 0, matched: 0, shown: 0, notes: [] };

  // Very many cards: let Anki filter, unsuspended first, then cap.
  let ids = all, matched = null;
  if (all.length > MAX_PREVIEW_CARDS) {
    const [m, active] = await withFallback(query, (q) => ankiMulti([
      ['findCards', { query: q }],
      ['findCards', { query: `(${q}) -is:suspended` }],
    ]));
    const activeSet = new Set(active);
    ids = [...active, ...m.filter((id) => !activeSet.has(id))].slice(0, MAX_PREVIEW_CARDS);
    matched = m.length;
  }
  const info = await cardDetails(ids);
  return buildPreview(ids, info, filter, all.length, matched);
}

// cardsInfo for ids, plus their flags when this AnkiConnect's cardsInfo has none.
// Returns Map cardId → card (with .flag set).
async function cardDetails(ids) {
  const askFlags = cardsInfoHasFlags !== true;
  const cid = `cid:${ids.join(',')}`;
  const [cards, ...byFlag] = await ankiMulti([
    ['cardsInfo', { cards: ids }],
    ...(askFlags ? [1, 2, 3, 4, 5, 6, 7].map((f) => ['findCards', { query: `${cid} flag:${f}` }]) : []),
  ]);
  const valid = cards.filter((c) => c && c.cardId);   // a card deleted in the meantime comes back as {}
  if (valid.length) cardsInfoHasFlags = valid.every((c) => typeof c.flags === 'number');
  const flagOf = new Map();
  byFlag.forEach((list, i) => { for (const id of list || []) flagOf.set(id, i + 1); });
  const out = new Map();
  for (const c of valid) out.set(c.cardId, { ...c, flag: typeof c.flags === 'number' ? c.flags : flagOf.get(c.cardId) || 0 });
  return out;
}

// The preview for one question from its card ids and their details.
//   total   — all of the question's cards; matched — set when Anki did the filtering
function buildPreview(ids, info, filter = {}, total = ids.length, matched = null) {
  const flags = Array.isArray(filter.flags) && filter.flags.length && filter.flags.length < 8 ? new Set(filter.flags) : null;
  const keep  = (c) => {
    if (filter.status === 'unsuspended' && c.queue === -1) return false;
    if (filter.status === 'suspended'   && c.queue !== -1) return false;
    return !flags || flags.has(c.flag);
  };
  const notes = new Map();
  let kept = 0;
  for (const id of ids) {
    const c = info.get(id);
    if (!c || !keep(c)) continue;
    kept++;
    let note = notes.get(c.note);
    if (!note) {
      const { text, extra, extraLabel } = pickFields(c.fields || {});
      note = { noteId: c.note, model: c.modelName, deck: c.deckName, text, extra, extraLabel, cards: [] };
      notes.set(c.note, note);
    }
    note.cards.push({ cardId: c.cardId, ord: c.ord, flag: c.flag, queue: c.queue, type: c.type, interval: c.interval, due: c.due, deck: c.deckName });
  }
  return {
    total,
    matched: matched ?? kept,
    shown:   kept,
    notes:   [...notes.values()]
      .sort((a, b) => a.noteId - b.noteId)
      .map((n) => ({ ...n, cards: n.cards.sort((a, b) => a.ord - b.ord) })),
  };
}

// Get several questions' previews ready at once, for pre-loading (the questions
// around the current one, every question on a QBankly report…):
//   1. one regex search finds every card of every question (~as fast as one question)
//   2. per-question searches limited to those cards split them up (instant)
//   3. one cardsInfo for all of them
// Each result is saved to session memory, so hovering those questions later is instant.
//   items  — [{ base, query }]  (the same base / query the single preview uses)
//   maxAge — skip questions whose saved preview is younger than this (ms)
// Returns how many questions it prepared.
const MAX_BATCH_CARDS = 120;   // cardsInfo is ~20 ms a card; keep each batch short so a hover isn't stuck behind it
async function fetchPreviewMany(items, filter = {}, maxAge = 0) {
  if (!Array.isArray(items) || !items.length) return 0;
  const todo = [];
  for (const it of items.slice(0, 40)) {
    if (!it || typeof it.base !== 'string' || typeof it.query !== 'string') continue;
    const saved = maxAge ? await memo.get(`p:${it.query}`) : null;
    if (saved && Date.now() - saved.t < maxAge) continue;
    todo.push(it);
  }
  if (!todo.length) return 0;

  const bases = [...new Set(todo.map((it) => it.base))];
  const any   = fastQuery(bases.length === 1 ? bases[0] : '(' + bases.join(' or ') + ')');
  if (!any.startsWith('"tag:re:')) {   // not the usual question query — do them one by one
    for (const it of todo) memo.put(`p:${it.query}`, { t: Date.now(), data: await fetchPreview(it.base, it.query, filter) });
    return todo.length;
  }
  const all = await anki('findCards', { query: any });
  const cid = `cid:${all.join(',')}`;
  const per = all.length
    ? await ankiMulti(bases.map((b) => ['findCards', { query: `${cid} ${fastQuery(b)}` }]))
    : bases.map(() => []);
  const idsOf = new Map(bases.map((b, i) => [b, per[i] || []]));
  for (const [b, ids] of idsOf) seedIds(b, ids);   // the card count for these questions is now instant too

  // Card details in batches, skipping questions with too many cards (the single path handles those).
  const wanted = todo.filter((it) => idsOf.get(it.base).length <= MAX_PREVIEW_CARDS);
  let done = 0;
  for (let i = 0; i < wanted.length;) {
    const group = [];
    let n = 0;
    while (i < wanted.length && (group.length === 0 || n + idsOf.get(wanted[i].base).length <= MAX_BATCH_CARDS)) {
      n += idsOf.get(wanted[i].base).length;
      group.push(wanted[i++]);
    }
    const ids  = [...new Set(group.flatMap((it) => idsOf.get(it.base)))];
    const info = ids.length ? await cardDetails(ids) : new Map();
    for (const it of group) {
      const qids = idsOf.get(it.base);
      memo.put(`p:${it.query}`, { t: Date.now(), data: buildPreview(qids, info, filter, qids.length) });
      done++;
    }
  }
  return done;
}

// The note's main text — the first field with a cloze (AnKing's "Text"), else the
// first non-empty field — and what goes under the expandable section below it:
//   • its "Extra" / "Back Extra" field, or for a basic note its "Back" field
//   • plus any "Image(s)" field, so its pictures show up too
function pickFields(fields) {
  const list  = Object.entries(fields).map(([name, f]) => ({ key: name, name: name.trim(), value: f?.value || '', order: f?.order ?? 0 }))
                      .sort((a, b) => a.order - b.order);
  const has   = (f) => f.value.replace(/<br\s*\/?>|&nbsp;|\s/gi, '') !== '';
  const cloze = list.find((f) => /\{\{c\d+::/.test(f.value));
  const main  = cloze || list.find(has) || list[0];
  let extra   = list.find((f) => f !== main && /^(extra|back extra)$/i.test(f.name) && has(f));
  if (!extra && !cloze) extra = list.find((f) => f !== main && /^back$/i.test(f.name) && has(f));
  const imgs  = list.filter((f) => f !== main && f !== extra && /^(image|images|picture|pictures)$/i.test(f.name) && /<img\b/i.test(f.value));
  const extraHtml = [extra?.value, ...imgs.map((f) => f.value)].filter(Boolean).join('<br>');
  return {
    text:       cut(main?.value || ''),
    extra:      cut(extraHtml),
    extraLabel: extra ? extra.name : imgs.length ? imgs[0].name : '',
    textField:  main?.key || '',
    extraField: extra?.key || '',
  };
}

// Cut a very long field, never in the middle of a tag.
function cut(v) {
  if (v.length <= MAX_FIELD_CHARS) return v;
  let t = v.slice(0, MAX_FIELD_CHARS);
  if (t.lastIndexOf('<') > t.lastIndexOf('>')) t = t.slice(0, t.lastIndexOf('<'));
  return t + '…';
}

// ── Opening the Anki Browser ────────────────────────────────────────────────
// One guiBrowse at a time: if more clicks come in while one is with Anki (the button,
// a preview note, the report buttons…), only the newest waits, then goes.
// Newer AnkiConnect versions answer guiBrowse only once the Browser's note editor has
// loaded, and report an error when that wait fails ("Editor closed", "Editor did not
// respond", "Editor session changed") — even though the Browser did open with the
// cards. Those are not treated as failures: tried once more (in case the Browser was
// closing just then), then reported as opened. Resolves with the card ids when Anki
// sends them, else null.
const EDITOR_WAIT_RE = /editor (closed|did not respond|session changed)|stalesession/i;
let browseBusy = null;      // Promise of the guiBrowse with Anki
let browseNext = null;      // { query, waiters: [{ resolve, reject }] } — newest waiting request

function browse(query) {
  return new Promise((resolve, reject) => {
    if (!browseBusy) { browseBusy = runBrowse(query).then(resolve, reject).finally(nextBrowse); return; }
    if (browseNext) browseNext.query = query;   // a newer click replaces the waiting one
    else browseNext = { query, waiters: [] };
    browseNext.waiters.push({ resolve, reject });
  });
}

function nextBrowse() {
  browseBusy = null;
  if (!browseNext) return;
  const { query, waiters } = browseNext;
  browseNext = null;
  browseBusy = runBrowse(query).then(
    (v) => waiters.forEach((w) => w.resolve(v)),
    (e) => waiters.forEach((w) => w.reject(e)),
  ).finally(nextBrowse);
}

async function runBrowse(query, retried = false) {
  try {
    const r = await withFallback(query, (q) => anki('guiBrowse', { query: q }, BROWSE_TIMEOUT_MS));
    return Array.isArray(r) ? r : null;
  } catch (e) {
    if (!EDITOR_WAIT_RE.test(e.message)) throw e;
    if (!retried) {
      await new Promise((r) => setTimeout(r, 400));
      return runBrowse(query, true);
    }
    console.log('[Q2A] guiBrowse: Browser opened, but AnkiConnect reported:', e.message);
    return null;
  }
}

// ── Fast searches ───────────────────────────────────────────────────────────
// Every Anki tag search reads every note in the collection. Measured on an AnKing
// collection (~9,000 UWorld-tagged notes per Step):
//   tag:#AK_Step2_v*::#UWorld*::2229                    ~1.6 s
//   "tag:re:^#AK_Step2_v\S*::#UWorld\S*::(2229)(::\S*)?$" ~0.6 s  — same cards
//   20 wildcard tags OR-ed together                      ~20 s
//   one regex with 60 ids as an alternation              ~0.7 s
// So the question queries shared.js builds (one id, or several OR-ed by
// buildQueryAny) are rewritten into a single regex tag search before going to Anki.
// The wildcard form stays what the extension shows (tooltip, settings page); it
// matches exactly the same tags: Anki turns a tag's * into \S* and also matches the
// tag's children (::…).
const UW_TERM = 'tag:#AK_(Step[123])_v\\*::#UWorld\\*::(\\d+)';
const UW_LEAD = new RegExp(`^(\\()?(${UW_TERM}(?: or ${UW_TERM})*)(\\))?(.*)$`, 's');
let fastOk = true;   // false once Anki has rejected the regex form (an old Anki) — then searches go as written
function fastQuery(query) {
  if (typeof query !== 'string' || !fastOk) return query;
  const m = UW_LEAD.exec(query);
  if (!m || !!m[1] !== !!m[m.length - 2]) return query;   // "(" without ")" — leave it alone
  const terms = [...m[2].matchAll(new RegExp(UW_TERM, 'g'))];
  const steps = new Set(terms.map((t) => t[1]));
  if (steps.size !== 1) return query;
  const ids = [...new Set(terms.map((t) => t[2]))].join('|');
  return `"tag:re:^#AK_${[...steps][0]}_v\\S*::#UWorld\\S*::(${ids})(::\\S*)?$"` + m[m.length - 1];
}

// Run fn(fastQuery(query)); if Anki rejects the regex form as an invalid search, stop
// using it and run fn(query) as written. Any other error is passed on.
async function withFallback(query, fn) {
  const fast = fastQuery(query);
  if (fast === query) return fn(query);
  try { return await fn(fast); }
  catch (e) {
    if (!/search|regex|invalid|parse/i.test(e.message)) throw e;
    console.log('[Q2A] regex tag search not accepted — using the plain search from now on:', e.message);
    fastOk = false;
    return fn(query);
  }
}

// The card ids for a query, shared: the card count, the Sketchy images and the hover
// preview all ask about the same question when it opens — one search answers all three.
// Kept for SEARCH_TTL_MS (in this worker's memory) so a hover refresh doesn't search again.
const SEARCH_TTL_MS = 2 * 60_000;
const searches = new Map();   // query → { t, p }
function findIds(query) {
  const hit = searches.get(query);
  if (hit && Date.now() - hit.t < SEARCH_TTL_MS) return hit.p;
  const entry = { t: Date.now(), p: withFallback(query, (q) => anki('findCards', { query: q })) };
  searches.delete(query);
  searches.set(query, entry);
  if (searches.size > 300) searches.delete(searches.keys().next().value);
  entry.p.catch(() => { if (searches.get(query) === entry) searches.delete(query); });   // don't keep failures
  return entry.p;
}
function seedIds(query, ids) {
  searches.set(query, { t: Date.now(), p: Promise.resolve(ids) });
  if (searches.size > 300) searches.delete(searches.keys().next().value);
}

// ── Sketchy images ──────────────────────────────────────────────────────────
function decodeEntities(s) {
  // &amp; last, so "&amp;lt;" becomes "&lt;" and not "<"
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
          .replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
}

function safeDecodeURI(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

// Every local Sketchy image referenced by the matching notes, one entry per file.
//   field — the note field it appears in
//   file  — media filename, URL-decoded
//   raw   — filename exactly as written in the field (fallback for lookup)
async function fetchSketchyImages(query) {
  const cards = await findIds(query);
  if (!cards.length) return [];
  const ids = [...new Set(await anki('cardsToNotes', { cards }))].sort((a, b) => a - b);
  if (!ids.length) return [];

  const notes = await anki('notesInfo', { notes: ids.slice(0, MAX_NOTES) });
  const refs  = [];
  const seen  = new Set();

  for (const note of notes) {
    for (const [field, data] of Object.entries(note.fields || {})) {
      const html = data?.value || '';
      for (const m of html.matchAll(IMG_RE)) {
        const raw = decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim();
        if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue; // remote / data: URLs
        const file = safeDecodeURI(raw);
        if (!SKETCHY_RE.test(field) && !SKETCHY_RE.test(file)) continue;
        if (seen.has(file)) continue;
        seen.add(file);
        refs.push({ noteId: note.noteId, field, file, raw });
      }
    }
  }
  return refs;
}

// One media file as a data: URL, or an Error if Anki doesn't have it.
//   thumb — if set, return a copy scaled down to at most this many px on its long side
async function fetchMedia(file, raw, thumb) {
  const px = thumb ? Math.min(Number(thumb) || 0, MAX_THUMB_PX) : 0;
  if (px) {
    const saved = await memo.get(`m:${px}|${file}`);
    if (saved) return saved;
    const url = await fetchMediaFile(file, raw, px);
    if (url.length < 400_000) memo.put(`m:${px}|${file}`, url);   // don't keep big SVGs etc.
    return url;
  }
  return fetchMediaFile(file, raw, 0);
}

async function fetchMediaFile(file, raw, thumb) {
  const names = raw && raw !== file ? [file, raw] : [file];
  for (const filename of names) {
    const b64 = await anki('retrieveMediaFile', { filename }, MEDIA_TIMEOUT_MS);
    if (b64) {
      const ext  = filename.split('.').pop().toLowerCase();
      const type = MIME[ext] || 'image/png';
      if (thumb) {
        const small = await shrink(b64, type, thumb).catch(() => null);
        if (small) return small;
      }
      return `data:${type};base64,${b64}`;
    }
  }
  throw new Error(`Media file not found in Anki: ${file}`);
}

// Previews and thumbnails already made, kept in chrome.storage.session: memory only
// (never written to disk, cleared when Chrome closes), but shared by every tab and
// kept across page reloads and service-worker restarts — so a question you've seen
// before, or one the QBankly report page pre-loaded, previews instantly.
//   "p:<query>"     → { t, data }  a hover-preview result
//   "m:<px>|<file>" → data: URL    a thumbnail
// Oldest entries go first once SESSION_MAX_BYTES is reached (Chrome allows 10 MB).
const SESSION_MAX_BYTES = 8 * 1024 * 1024;
const SESSION_MAX_ITEM  = 1024 * 1024;
const memo = (() => {
  const area = chrome.storage?.session;
  const fallback = new Map();   // Chrome without storage.session: this worker's memory only
  let index = null;             // key → { t, size }
  let indexP = null;
  function load() {
    if (index) return Promise.resolve(index);
    if (!indexP) {
      indexP = area.get('q2a:idx')
        .then((r) => (index = r['q2a:idx'] || {}))
        .catch(() => (index = {}));
    }
    return indexP;
  }
  async function get(key) {
    if (!area) return fallback.get(key) ?? null;
    try {
      await load();
      if (!index[key]) return null;
      const r = await area.get(key);
      return r[key] ?? null;
    } catch { return null; }
  }
  async function put(key, value) {
    if (!area) {
      fallback.set(key, value);
      if (fallback.size > 200) fallback.delete(fallback.keys().next().value);
      return;
    }
    try {
      const size = key.length + JSON.stringify(value).length;
      if (size > SESSION_MAX_ITEM) return;
      await load();
      index[key] = { t: Date.now(), size };
      let total = Object.values(index).reduce((a, e) => a + e.size, 0);
      const drop = [];
      for (const [k, e] of Object.entries(index).sort((a, b) => a[1].t - b[1].t)) {
        if (total <= SESSION_MAX_BYTES) break;
        if (k === key) continue;
        total -= e.size;
        drop.push(k);
        delete index[k];
      }
      if (drop.length) await area.remove(drop);
      await area.set({ [key]: value, 'q2a:idx': index });
    } catch (e) { console.log('[Q2A] session cache:', e?.message); }
  }
  return { get, put };
})();

// An earlier version saved thumbnails to disk (IndexedDB "q2a-thumbs") — remove them.
try { indexedDB.deleteDatabase('q2a-thumbs'); } catch (_) {}

// Scale a base64 image down so its long side is at most `max` px (never up).
// Returns a data: URL, or null when it's already small enough / can't be decoded
// here (SVG — the caller then uses the original).
async function shrink(b64, type, max) {
  if (!max || type === 'image/svg+xml' || typeof OffscreenCanvas === 'undefined') return null;
  const bin   = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const bmp   = await createImageBitmap(new Blob([bytes], { type }));
  try {
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1 && b64.length < 200_000) return null;   // small already
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';            // transparent PNGs look right on the light popup
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return `data:image/jpeg;base64,${toBase64(new Uint8Array(await blob.arrayBuffer()))}`;
  } finally { bmp.close(); }
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

// ── UWorld / QBankly copy tools ───────────────────────────────────────────────────────
// Fetches an image cross-origin for copy-tools.js's "Copy Image" button.
// Content scripts can't bypass CORS; the service worker can (via host_permissions).
function fetchImage(url, sendResponse) {
  // Only allow http(s) to prevent misuse and avoid data:/blob: failures
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    sendResponse({ ok: false, error: 'Invalid or non-HTTP URL' });
    return false;
  }
  const controller = new AbortController();
  const timeout    = setTimeout(() => controller.abort(), MEDIA_TIMEOUT_MS);
  fetch(url, { signal: controller.signal })
    .then(r => {
      if (!r.ok) throw new Error(`Image server returned ${r.status}`);
      const contentType = r.headers.get('content-type') || 'image/png';
      // Some image hosts (e.g. S3) serve images as octet-stream; the canvas decode catches non-images
      if (!/^(image\/|(application|binary)\/octet-stream)/i.test(contentType)) throw new Error(`Not an image (${contentType.split(';')[0]})`);
      return r.arrayBuffer().then(buf => ({ buf, contentType }));
    })
    .then(({ buf, contentType }) => {
      // Convert ArrayBuffer → base64 in safe chunks to avoid stack overflow
      const bytes = new Uint8Array(buf);
      let binary = '';
      const CHUNK = 8192;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
      }
      sendResponse({ ok: true, base64: btoa(binary), contentType });
    })
    .catch(err => sendResponse({
      ok: false,
      error: err.name === 'AbortError' ? `Image server timed out after ${MEDIA_TIMEOUT_MS / 1000}s` : err.message,
    }))
    .finally(() => clearTimeout(timeout));
  return true; // keep message channel open for async response
}


// ── Settings: saved on this computer, copied to Chrome sync in the background ──
// Every setting is read from and saved to chrome.storage.local, which has no
// write limits, so saving a setting can never fail. This worker copies changes to
// chrome.storage.sync (for your other computers) at most once every 30 s, inside
// the shared write budget (sync-budget.js), and brings in settings changed on your
// other computers. If Chrome's sync write limit is ever reached, the copy simply
// waits and tries again: nothing you see depends on it.
importScripts('sync-budget.js');

const SETTING_DEFAULTS = {
  step: '1', showImages: true,
  hoverPreview: true, previewStatus: 'all', previewFlags: [], previewOnlyReviewing: true, previewDelay: 150,
  previewSortByFlag: false, previewFlagOrder: [1, 2, 3, 4, 5, 6, 7, 0],
  strikeEnabled: true, strikeRestore: true, strikeReview: true, strikeClick: true, strikeNote: true, strikeSync: true,
  strikeStyle: 'fade', strikeKeepDays: 365,
  highlightSync: true,
  copyEnabled: true, topBtn: true, eduBtn: true, choiceBtn: true, imageBtn: true, tableBtn: true, antiFp: true, unlock: true,
};
const SETTING_KEYS = Object.keys(SETTING_DEFAULTS);
const SETTINGS_MOVED_KEY = 'qb2aSettingsLocal';   // settings have been copied from sync to local once
const SETTINGS_ALARM = 'qb2a-settings-to-sync';
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Once per computer: settings saved before this version lived only in sync.
async function moveSettingsToLocal() {
  const done = await chrome.storage.local.get(SETTINGS_MOVED_KEY);
  if (done[SETTINGS_MOVED_KEY]) return;
  let fromSync = {};
  try { fromSync = await chrome.storage.sync.get(SETTING_KEYS); } catch (_) { /* nothing to bring */ }
  const here = await chrome.storage.local.get(SETTING_KEYS);
  const add = {};
  for (const k of SETTING_KEYS) if (k in fromSync && !(k in here)) add[k] = fromSync[k];
  await chrome.storage.local.set({ ...add, [SETTINGS_MOVED_KEY]: Date.now() });
}

function queueSettingsToSync(delayMs = 30000) {
  chrome.alarms.create(SETTINGS_ALARM, { when: Date.now() + Math.max(30000, delayMs) });
}

// Send the settings that differ from sync's copy, in one write.
async function settingsToSync() {
  const [here, there] = await Promise.all([chrome.storage.local.get(SETTING_KEYS), chrome.storage.sync.get(SETTING_KEYS)]);
  const diff = {};
  for (const k of SETTING_KEYS) if (k in here && !sameValue(here[k], there[k])) diff[k] = here[k];
  if (!Object.keys(diff).length) return;
  const wait = await QB2ASyncBudget.reserve(1);
  if (wait > 0) { queueSettingsToSync(wait); return; }
  try {
    await chrome.storage.sync.set(diff);
  } catch (e) {
    console.log('[QB2A] settings not copied to sync yet:', e?.message || e);
    queueSettingsToSync(/PER_HOUR/.test(String(e?.message)) ? 15 * 60000 : 60000);
  }
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === SETTINGS_ALARM) settingsToSync().catch(() => queueSettingsToSync(60000));
});

chrome.storage.onChanged.addListener((changes, area) => {
  const keys = Object.keys(changes).filter((k) => k in SETTING_DEFAULTS);
  if (!keys.length) return;
  if (area === 'local') { queueSettingsToSync(); return; }   // changed here: copy out later (rapid changes go together)
  if (area === 'sync') {                                     // changed on another computer: use it here
    chrome.storage.local.get(keys).then((here) => {
      const take = {};
      for (const k of keys) {
        const v = changes[k].newValue;
        if (v !== undefined && !sameValue(v, here[k])) take[k] = v;
      }
      if (Object.keys(take).length) chrome.storage.local.set(take);
    });
  }
});

chrome.runtime.onInstalled.addListener(() => { moveSettingsToLocal().then(() => queueSettingsToSync()); });
chrome.runtime.onStartup.addListener(() => { moveSettingsToLocal().then(() => queueSettingsToSync()); });
