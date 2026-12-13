// QBank2Anki — popup

const DEFAULTS = { step: '1', showImages: true, hoverPreview: true, previewStatus: 'all', strikeEnabled: true, highlightSync: true, copyEnabled: true };
let currentStep = '1';
let savedTimer;

function stepLabel(s) {
  return s === '3' ? 'Step3' : s === '2' ? 'Step2' : 'Step1';
}

function updatePreview() {
  document.getElementById('preview').innerHTML =
    `tag:#AK_<span class="hl">${stepLabel(currentStep)}</span>_v*::#UWorld*::{qid}`;
}

function setActive(value) {
  document.querySelectorAll('.pill').forEach(p =>
    p.classList.toggle('active', p.dataset.value === value)
  );
}

// Saved immediately, to this computer's storage (no write limits): the background
// worker copies settings to Chrome sync for your other computers later.
function save(patch) {
  chrome.storage.local.set(patch, () => {
    const el = document.getElementById('saved');
    const err = chrome.runtime.lastError;
    clearTimeout(savedTimer);
    if (err) { el.textContent = '⚠ Not saved: ' + err.message; return; }
    el.textContent = '✓ Saved';
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => { el.textContent = ''; }, 1800);
  });
}

document.querySelectorAll('.pill').forEach(pill => {
  pill.addEventListener('click', () => {
    currentStep = pill.dataset.value;
    setActive(currentStep);
    updatePreview();
    save({ step: currentStep });
  });
});

const showImages = document.getElementById('showImages');
showImages.addEventListener('change', () => save({ showImages: showImages.checked }));

const strikeEnabled = document.getElementById('strikeEnabled');
strikeEnabled.addEventListener('change', () => save({ strikeEnabled: strikeEnabled.checked }));

const highlightSync = document.getElementById('highlightSync');
highlightSync.addEventListener('change', () => save({ highlightSync: highlightSync.checked }));

const copyEnabled = document.getElementById('copyEnabled');
copyEnabled.addEventListener('change', () => save({ copyEnabled: copyEnabled.checked }));

const hoverPreview  = document.getElementById('hoverPreview');
const previewStatus = document.getElementById('previewStatus');
hoverPreview.addEventListener('change', () => {
  previewStatus.disabled = !hoverPreview.checked;
  save({ hoverPreview: hoverPreview.checked });
});
previewStatus.addEventListener('change', () => save({ previewStatus: previewStatus.value }));
document.getElementById('moreSettings').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

chrome.storage.local.get(DEFAULTS, ({ step, showImages: show, strikeEnabled: strike, highlightSync: hl, copyEnabled: copy, hoverPreview: hover, previewStatus: status }) => {
  hoverPreview.checked = hover;
  previewStatus.value = status;
  previewStatus.disabled = !hover;
  currentStep = step;
  showImages.checked = show;
  strikeEnabled.checked = strike;
  highlightSync.checked = hl;
  copyEnabled.checked = copy;
  setActive(currentStep);
  updatePreview();
});
