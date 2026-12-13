// QBank2Anki — options page

const COPY_DEFAULTS = { copyEnabled: true, topBtn: true, eduBtn: true, choiceBtn: true, imageBtn: true, tableBtn: true, antiFp: true, unlock: true };
// Strike-out memory (qbankly-strikeouts.js). Checkboxes and selects; each element's id is its key.
const STRIKE_CHECKS  = { strikeEnabled: true, strikeRestore: true, strikeReview: true, strikeClick: true, strikeNote: true, strikeSync: true };
const STRIKE_SELECTS = { strikeStyle: 'fade', strikeKeepDays: 365 };
// Highlight sync (qbankly-highlights.js + qbankly-highlights-page.js). Checkbox id = key.
const HIGHLIGHT_CHECKS = { highlightSync: true };
// Hover preview (preview.js) — must match shared.js DEFAULTS.
const DEFAULT_FLAG_ORDER = [1, 2, 3, 4, 5, 6, 7, 0];
const PREVIEW_DEFAULTS = { hoverPreview: true, previewStatus: 'all', previewFlags: [], previewOnlyReviewing: true, previewDelay: 150,
                           previewSortByFlag: false, previewFlagOrder: DEFAULT_FLAG_ORDER };
const DEFAULTS = { step: '1', showImages: true, ...PREVIEW_DEFAULTS, ...STRIKE_CHECKS, ...STRIKE_SELECTS, ...HIGHLIGHT_CHECKS, ...COPY_DEFAULTS };
let saveTimer;

function stepLabel(s) {
  return s === '3' ? 'Step3' : s === '2' ? 'Step2' : 'Step1';
}

function updatePreview(step) {
  document.getElementById('preview').innerHTML =
    `tag:#AK_<span class="hl">${stepLabel(step)}</span>_v*::#UWorld*::{qid}`;
}

function syncSelected(step) {
  document.querySelectorAll('.opt').forEach(opt =>
    opt.classList.toggle('selected', opt.dataset.value === step)
  );
}

function save(patch) {
  chrome.storage.local.set(patch, () => {   // copied to Chrome sync later by background.js
    const err = chrome.runtime.lastError;
    if (err) { alert('Not saved: ' + err.message); return; }
    const banner = document.getElementById('savedBanner');
    banner.classList.add('show');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => banner.classList.remove('show'), 2500);
  });
}

const showImages = document.getElementById('showImages');
const copySub = document.getElementById('copySub');
function syncCopySub() {
  copySub.classList.toggle('disabled', !document.getElementById('copyEnabled').checked);
}
function syncStrikeSub() {
  document.getElementById('strikeSub').classList.toggle('disabled', !document.getElementById('strikeEnabled').checked);
}

function render(settings) {
  const { step, showImages: show } = settings;
  syncSelected(step);
  updatePreview(step);
  const radio = document.querySelector(`input[name=step][value="${step}"]`);
  if (radio) radio.checked = true;
  showImages.checked = show;
  for (const key of Object.keys(STRIKE_CHECKS))  document.getElementById(key).checked = settings[key];
  for (const key of Object.keys(STRIKE_SELECTS)) document.getElementById(key).value   = String(settings[key]);
  syncStrikeSub();
  for (const key of Object.keys(HIGHLIGHT_CHECKS)) document.getElementById(key).checked = settings[key];
  for (const key of Object.keys(COPY_DEFAULTS)) document.getElementById(key).checked = settings[key];
  syncCopySub();
  renderPreview(settings);
}

// ── Hover preview ──────────────────────────────────────────────────────────
const flagBoxes = [...document.querySelectorAll('#previewFlags input')];
const FLAG_NAMES = ['No flag', 'Red', 'Orange', 'Green', 'Blue', 'Pink', 'Turquoise', 'Purple'];

function syncPreviewSub() {
  document.getElementById('previewSub').classList.toggle('disabled', !document.getElementById('hoverPreview').checked);
}

function syncFlags() {
  const on = flagBoxes.filter(b => b.checked).map(b => Number(b.value));
  flagBoxes.forEach(b => b.closest('.flag').classList.toggle('on', b.checked));
  document.getElementById('flagSummary').textContent =
    !on.length || on.length === 8 ? 'None ticked: cards with any flag, or none, are shown'
    : on.length === 7 && !on.includes(0) ? 'Showing flagged cards only'
    : 'Showing: ' + on.map(n => FLAG_NAMES[n]).join(', ');
  return on;
}

function renderPreview(settings) {
  document.getElementById('hoverPreview').checked = settings.hoverPreview;
  document.getElementById('previewStatus').value = settings.previewStatus;
  document.getElementById('previewOnlyReviewing').checked = settings.previewOnlyReviewing;
  const delay = document.getElementById('previewDelay');
  delay.value = String(settings.previewDelay);
  if (delay.selectedIndex < 0) delay.value = '150';
  const flags = new Set((Array.isArray(settings.previewFlags) ? settings.previewFlags : []).map(Number));
  flagBoxes.forEach(b => { b.checked = flags.has(Number(b.value)); });
  syncFlags();
  document.getElementById('previewSortByFlag').value = String(!!settings.previewSortByFlag);
  flagOrder = normOrder(settings.previewFlagOrder);
  renderOrder();
  syncPreviewSub();
}

// ── Flag order ─────────────────────────────────────────────────────────────
const FLAG_COLORS = [null, '#e5484d', '#f5a524', '#30a46c', '#3e8ef7', '#e879d0', '#12b5b0', '#8e6cf0'];
const orderList = document.getElementById('flagOrder');
let flagOrder = [...DEFAULT_FLAG_ORDER];
let dragFrom = null;

function normOrder(v) {
  const out = [];
  for (const f of Array.isArray(v) ? v : []) {
    const n = Number(f);
    if (Number.isInteger(n) && n >= 0 && n <= 7 && !out.includes(n)) out.push(n);
  }
  for (const n of DEFAULT_FLAG_ORDER) if (!out.includes(n)) out.push(n);
  return out;
}

function moveFlag(from, to) {
  if (from === to || to < 0 || to >= flagOrder.length) return;
  const [f] = flagOrder.splice(from, 1);
  flagOrder.splice(to, 0, f);
  renderOrder();
  save({ previewFlagOrder: [...flagOrder] });
}

function renderOrder() {
  orderList.classList.toggle('disabled', document.getElementById('previewSortByFlag').value !== 'true');
  orderList.replaceChildren(...flagOrder.map((f, i) => {
    const li = document.createElement('li');
    li.className = 'order-item';
    li.draggable = true;
    const num  = Object.assign(document.createElement('span'), { className: 'num', textContent: `${i + 1}.` });
    const grip = Object.assign(document.createElement('span'), { className: 'grip', textContent: '⋮⋮' });
    const dot  = Object.assign(document.createElement('span'), { className: 'dot' + (f ? '' : ' none') });
    if (f) dot.style.background = FLAG_COLORS[f];
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: FLAG_NAMES[f] });
    const up   = Object.assign(document.createElement('button'), { type: 'button', textContent: '↑', title: 'Move up', disabled: i === 0 });
    const down = Object.assign(document.createElement('button'), { type: 'button', textContent: '↓', title: 'Move down', disabled: i === flagOrder.length - 1 });
    up.addEventListener('click', () => moveFlag(i, i - 1));
    down.addEventListener('click', () => moveFlag(i, i + 1));
    li.addEventListener('dragstart', (e) => { dragFrom = i; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
    li.addEventListener('dragend', () => { dragFrom = null; li.classList.remove('dragging'); });
    li.addEventListener('dragover', (e) => { if (dragFrom === null) return; e.preventDefault(); li.classList.add('over'); });
    li.addEventListener('dragleave', () => li.classList.remove('over'));
    li.addEventListener('drop', (e) => { e.preventDefault(); li.classList.remove('over'); if (dragFrom !== null) moveFlag(dragFrom, i); });
    li.append(num, grip, dot, name, up, down);
    return li;
  }));
}

document.getElementById('previewSortByFlag').addEventListener('change', (e) => {
  renderOrder();
  save({ previewSortByFlag: e.target.value === 'true' });
});
document.getElementById('flagOrderReset').addEventListener('click', () => {
  flagOrder = [...DEFAULT_FLAG_ORDER];
  renderOrder();
  save({ previewFlagOrder: [...flagOrder] });
});

document.getElementById('hoverPreview').addEventListener('change', (e) => {
  syncPreviewSub();
  save({ hoverPreview: e.target.checked });
});
document.getElementById('previewOnlyReviewing').addEventListener('change', (e) => save({ previewOnlyReviewing: e.target.checked }));
document.getElementById('previewStatus').addEventListener('change', (e) => save({ previewStatus: e.target.value }));
document.getElementById('previewDelay').addEventListener('change', (e) => save({ previewDelay: Number(e.target.value) }));
flagBoxes.forEach(b => b.addEventListener('change', () => save({ previewFlags: syncFlags() })));
function setFlags(list) {
  flagBoxes.forEach(b => { b.checked = list.includes(Number(b.value)); });
  save({ previewFlags: syncFlags() });
}
document.getElementById('flagsAny').addEventListener('click', () => setFlags([]));
document.getElementById('flagsFlagged').addEventListener('click', () => setFlags([1, 2, 3, 4, 5, 6, 7]));

chrome.storage.local.get(DEFAULTS, render);

// Keep this page in step with changes made from the popup while it is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !Object.keys(changes).some(k => k in DEFAULTS)) return;
  chrome.storage.local.get(DEFAULTS, render);
});

// Copy tools: each checkbox's id is its storage key.
for (const key of Object.keys(COPY_DEFAULTS)) {
  const el = document.getElementById(key);
  el.addEventListener('change', () => {
    if (key === 'copyEnabled') syncCopySub();
    save({ [key]: el.checked });
  });
}

showImages.addEventListener('change', () => save({ showImages: showImages.checked }));
for (const key of Object.keys(STRIKE_CHECKS)) {
  const el = document.getElementById(key);
  el.addEventListener('change', () => {
    if (key === 'strikeEnabled') syncStrikeSub();
    save({ [key]: el.checked });
  });
}
for (const key of Object.keys(HIGHLIGHT_CHECKS)) {
  const el = document.getElementById(key);
  el.addEventListener('change', () => save({ [key]: el.checked }));
}
for (const key of Object.keys(STRIKE_SELECTS)) {
  const el = document.getElementById(key);
  el.addEventListener('change', () => save({ [key]: typeof STRIKE_SELECTS[key] === 'number' ? Number(el.value) : el.value }));
}

// ── Saved strike-outs: count + clear ───────────────────────────────────────
// Kept per question in chrome.storage.local (qb2aStrike:<qid>), with a compact copy
// in chrome.storage.sync (qbs:<n>) for your other computers. Clearing removes both
// and records the time in sync, so your other computers drop their copies too.
const STRIKE_KEY = 'qb2aStrike:';
const SYNC_PREFIX = 'qbs:';

function showStrikeCount() {
  chrome.storage.local.get(null, (all) => {
    const n = Object.keys(all).filter(k => k.startsWith(STRIKE_KEY) && all[k]?.choices?.length).length;
    document.getElementById('strikeCount').textContent =
      n ? `${n} question${n === 1 ? '' : 's'} with saved strike-outs` : 'Nothing saved yet';
    document.getElementById('strikeClear').disabled = !n;
  });
}

document.getElementById('strikeClear').addEventListener('click', () => {
  if (!confirm('Delete all saved strike-outs? Their strike-outs will no longer show when you review those tests.')) return;
  chrome.storage.local.get(null, (all) => {
    chrome.storage.local.remove(Object.keys(all).filter(k => k.startsWith(STRIKE_KEY)), () => {
      showStrikeCount();
      // Your other computers' copy: one write (Chrome limits sync writes, not items)
      chrome.storage.sync.get(null, (sync) => {
        const wipe = { qbsCleared: Date.now() };
        for (const k of Object.keys(sync || {})) if (k.startsWith(SYNC_PREFIX)) wipe[k] = '';
        chrome.storage.sync.set(wipe, () => {
          if (chrome.runtime.lastError) alert('Cleared on this computer. Chrome sync is busy, so your other computers keep theirs for now: clear again later.');
        });
      });
    });
  });
});


// ── Synced highlights: count ───────────────────────────────────────────────
// qbankly-highlights.js keeps them in chrome.storage.sync items qbh:<n> as
// { o: [...], r: { id: [..] (a highlight) | number (a deletion) } }.
function showHighlightCount() {
  chrome.storage.sync.get(null, (all) => {
    let n = 0, bytes = 0;
    for (const [k, v] of Object.entries(all || {})) {
      if (!k.startsWith('qbh:') || !v?.r) continue;
      n += Object.values(v.r).filter(Array.isArray).length;
      bytes += new TextEncoder().encode(k + JSON.stringify(v)).length;
    }
    document.getElementById('highlightCount').textContent = n
      ? `${n} highlight${n === 1 ? '' : 's'} in Chrome sync (${Math.round(bytes / 1024)} KB of 50 KB)`
      : 'No highlights in Chrome sync yet';
  });
}
showHighlightCount();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && Object.keys(changes).some(k => k.startsWith('qbh:'))) showHighlightCount();
});

showStrikeCount();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some(k => k.startsWith(STRIKE_KEY))) showStrikeCount();
});

// Each .opt is a <label> wrapping its radio, so listen for the radio's change —
// a click handler on the label would fire twice per click (label + forwarded radio click).
document.querySelectorAll('.opt input[name=step]').forEach(radio => {
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    const step = radio.value;
    syncSelected(step);
    updatePreview(step);
    save({ step });
  });
});
