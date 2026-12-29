// ===== Kanban v9 - Main Logic =====

const {
  escapeHtml, toFaDigits, toEnDigits,
  isValidIsoDate, isoToJalaliStr, formatJalaliTyping, jalaliStrToIso, normalizeTime,
  sanitizeState, sanitizeSettings, parseBackup,
  cardDueTimestamp, evaluateReminder, reminderKey,
  LABELS, PRIORITIES, THEMES, MODES, CALENDARS, LANGS, BUILTIN_SOUNDS,
  DEFAULT_SETTINGS, MAX_CUSTOM_SOUND_BYTES, REMINDER_GRACE_MS, SAFE_ID_RE
} = window.KanbanLogic;

const STORAGE_KEY = 'kanban-parsa-v2-data'; // keep same keys so previous data is preserved
const SETTINGS_KEY = 'kanban-parsa-v2-settings';
const NOTIFIED_KEY = 'kanban-parsa-v2-notified';
const LANG_KEY = 'parsa-lang';
const SOUND_DB_NAME = 'kanban-sounds-v1';
const SOUND_STORE = 'sounds';
const APP_VERSION = '10';

function defaultSettings() {
  return { ...DEFAULT_SETTINGS, customSounds: {} };
}

let state = { columns: [], nextId: 1 };
let settings = defaultSettings();

let editingCard = null; // { columnId, cardId }
let selectedLabels = [];
let checklistItems = [];
let dragData = null;
let searchQuery = '';
let notifiedMap = {};       // reminder key -> timestamp (persisted in localStorage)
let reminderTimer = null;
let toastTimer = null;
let audioCtx = null;
let soundCache = {};        // custom sound id -> dataUrl (memory cache, backed by IndexedDB)
let soundDbAvailable = (typeof indexedDB !== 'undefined');
let lastFocusedBeforeModal = null;
let swRegistration = null;
let swHadController = false;
let updateReloading = false;

// ---------- Persistence ----------
function backupCorruptedRaw(raw) {
  try {
    localStorage.setItem(STORAGE_KEY + '-corrupt-' + Date.now(), raw);
  } catch (e) {
    console.warn('Could not back up corrupted data', e);
  }
}

function loadAll() {
  settings = defaultSettings();
  let stateLoaded = false;

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
      const clean = parsed ? sanitizeState(parsed) : null;
      if (clean) {
        state = clean;
        stateLoaded = true;
      } else {
        // Never silently discard broken data: keep a copy before restoring defaults
        backupCorruptedRaw(raw);
      }
    }
  } catch (e) {
    console.error('Failed to load board', e);
  }

  if (!stateLoaded) initDefaultBoard();

  try {
    const sRaw = localStorage.getItem(SETTINGS_KEY);
    if (sRaw) {
      let parsed = null;
      try { parsed = JSON.parse(sRaw); } catch (e) { parsed = null; }
      if (parsed) settings = sanitizeSettings(parsed, DEFAULT_SETTINGS);
    }
  } catch (e) {
    console.error('Failed to load settings', e);
  }

  // Persist repaired/normalized data (locked columns, nextId, sanitized settings)
  saveState();
  saveSettings();
  loadNotified();
}

function saveState() {
  try {
    // Keep one automatic pre-change snapshot per day as a recovery point.
    const previous = localStorage.getItem(STORAGE_KEY);
    if (previous) {
      const dayKey = `kanban-v10-autobackup-${new Date().toISOString().slice(0, 10)}`;
      if (!localStorage.getItem(dayKey)) localStorage.setItem(dayKey, previous);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    window.dispatchEvent(new CustomEvent('kanban-state-saved'));
    return true;
  } catch (e) {
    console.error('saveState failed', e);
    showToast(t('toastSaveFailed'));
    return false;
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch (e) {
    console.error('saveSettings failed', e);
    showToast(t('toastSaveFailed'));
    return false;
  }
}

function defaultCard(overrides) {
  return {
    desc: '', priority: 'medium', due: '', dueTime: '09:00', remind: false,
    sound: 'chime1', labels: [], checklist: [], ...overrides
  };
}

function initDefaultBoard() {
  state = {
    columns: [
      {
        id: 1,
        key: 'todo',
        stage: 1,
        locked: true,
        title: '',
        cards: [
          defaultCard({ id: 1, title: 'طراحی رابط کاربری', desc: 'طراحی صفحات اصلی', priority: 'high', labels: ['blue'] }),
          defaultCard({ id: 2, title: 'تنظیم پروژه', labels: [] })
        ]
      },
      {
        id: 2,
        key: 'doing',
        stage: 2,
        locked: true,
        title: '',
        cards: [
          defaultCard({ id: 3, title: 'پیاده‌سازی درگ‌اند‌دراپ', desc: 'جابجایی کارت‌ها', priority: 'high', labels: ['green'], checklist: [{ text: 'رویدادها', done: true }, { text: 'استایل', done: false }] })
        ]
      },
      {
        id: 3,
        key: 'done',
        stage: 3,
        locked: true,
        title: '',
        cards: [
          defaultCard({ id: 4, title: 'تحقیق درباره کانبان', priority: 'low', labels: [] })
        ]
      }
    ],
    nextId: 5
  };
  saveState();
}

function getColumnTitle(col) {
  if (col.locked && col.key) {
    return t('col_' + col.key);
  }
  return col.title || t('columnDefault');
}

function getColumnStage(col) {
  if (col.locked && col.stage) return col.stage;
  if (col.key === 'todo') return 1;
  if (col.key === 'doing') return 2;
  if (col.key === 'done') return 3;
  return null;
}

// ---------- Theme & Mode ----------
function applyThemeAndMode() {
  if (settings.mode === 'system') settings.mode = 'light';
  if (!MODES.includes(settings.mode)) settings.mode = 'light';
  if (!THEMES.includes(settings.theme)) settings.theme = 'mono';

  const isDark = settings.mode === 'dark';
  document.documentElement.setAttribute('data-theme', settings.theme);
  document.documentElement.setAttribute('data-mode', isDark ? 'dark' : 'light');

  // Keep the browser UI colour in sync with the current mode
  const meta = document.getElementById('meta-theme-color');
  if (meta) meta.setAttribute('content', isDark ? '#0f172a' : '#f8fafc');

  // Header day/night icon
  const moon = document.querySelector('#btn-theme-toggle .theme-icon-moon');
  const sun = document.querySelector('#btn-theme-toggle .theme-icon-sun');
  if (moon && sun) {
    if (isDark) {
      moon.classList.add('hidden');
      sun.classList.remove('hidden');
    } else {
      sun.classList.add('hidden');
      moon.classList.remove('hidden');
    }
  }

  document.querySelectorAll('.theme-swatch').forEach(b => {
    const active = b.dataset.theme === settings.theme;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  document.querySelectorAll('.cal-btn').forEach(b => {
    const active = b.dataset.cal === settings.calendar;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function toggleDayNight() {
  settings.mode = settings.mode === 'dark' ? 'light' : 'dark';
  saveSettings();
  applyThemeAndMode();
}

// ---------- Render ----------
function render() {
  const board = document.getElementById('board');
  board.innerHTML = '';

  if (state.columns.length === 0) {
    board.innerHTML = `
      <div class="empty-board">
        <h2>${escapeHtml(t('emptyBoard'))}</h2>
        <p>${escapeHtml(t('emptyBoardHint'))}</p>
      </div>`;
    return;
  }

  const q = searchQuery.trim().toLowerCase();

  state.columns.forEach(col => {
    const colEl = document.createElement('div');
    const stage = getColumnStage(col);
    const safeKey = (typeof col.key === 'string' && /^[a-z0-9_-]{1,32}$/.test(col.key)) ? col.key : '';
    const colorClass = safeKey ? ` column-${safeKey}` : '';
    const numericColId = Number(col.id) || 0;
    colEl.className = 'column' + (col.locked ? ' column-locked' : '') + colorClass;
    colEl.dataset.columnId = numericColId;

    const cards = Array.isArray(col.cards) ? col.cards : [];
    const filteredCards = q
      ? cards.filter(c =>
          String(c.title || '').toLowerCase().includes(q) ||
          String(c.desc || '').toLowerCase().includes(q)
        )
      : cards;

    const title = getColumnTitle(col);
    const titleHtml = col.locked
      ? `<span class="column-title column-title-locked">${escapeHtml(title)}</span>`
      : `<input class="column-title" value="${escapeHtml(title)}" data-column-id="${numericColId}" aria-label="${escapeHtml(t('columnTitleAria'))}" />`;
    const deleteBtn = col.locked
      ? ''
      : `<button type="button" class="btn-icon btn-delete-col" data-column-id="${numericColId}" title="${escapeHtml(t('deleteColumn'))}" aria-label="${escapeHtml(t('deleteColumn'))}">🗑️</button>`;
    // Stage number (1,2,3) for main columns + card count
    const stageBadge = stage
      ? `<span class="column-stage" title="${escapeHtml(t('stage') + ' ' + stage)}">${stage}</span>`
      : '';
    const countBadge = `<span class="column-count">${filteredCards.length}</span>`;

    colEl.innerHTML = `
      <div class="column-header">
        ${stageBadge}
        ${titleHtml}
        ${countBadge}
        ${deleteBtn}
      </div>
      <div class="column-cards" data-column-id="${numericColId}"></div>
      <div class="column-footer">
        <button type="button" class="btn-add-card" data-column-id="${numericColId}">${escapeHtml(t('addCard'))}</button>
      </div>
    `;

    const cardsContainer = colEl.querySelector('.column-cards');
    filteredCards.forEach(card => {
      cardsContainer.appendChild(createCardElement(card, numericColId));
    });

    // Drag events on column (unchanged engine — works on the user's phone)
    cardsContainer.addEventListener('dragover', e => {
      e.preventDefault();
      cardsContainer.classList.add('drag-over');
    });
    cardsContainer.addEventListener('dragleave', () => {
      cardsContainer.classList.remove('drag-over');
    });
    cardsContainer.addEventListener('drop', e => {
      e.preventDefault();
      cardsContainer.classList.remove('drag-over');
      handleDrop(numericColId);
    });

    board.appendChild(colEl);
  });

  // Events – only editable (non-locked) titles
  board.querySelectorAll('input.column-title').forEach(input => {
    input.addEventListener('change', e => {
      const id = +e.target.dataset.columnId;
      const col = state.columns.find(c => c.id === id);
      if (col && !col.locked) {
        col.title = e.target.value.trim() || t('columnDefault');
        e.target.value = col.title;
        saveState();
      }
    });
  });

  board.querySelectorAll('.btn-delete-col').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = +btn.dataset.columnId;
      const col = state.columns.find(c => c.id === id);
      if (col && col.locked) return;
      if (confirm(t('confirmDeleteCol'))) {
        state.columns = state.columns.filter(c => c.id !== id);
        saveState();
        render();
        showToast(t('toastDeleted'));
      }
    });
  });

  board.querySelectorAll('.btn-add-card').forEach(btn => {
    btn.addEventListener('click', () => openCardModal(+btn.dataset.columnId));
  });
}

function createCardElement(card, columnId) {
  const el = document.createElement('div');
  const priority = PRIORITIES.includes(card.priority) ? card.priority : 'medium';
  el.className = `card priority-${priority}`;
  el.draggable = true;
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.setAttribute('aria-label', `${String(card.title || '')} — ${t('openCard')}`);
  el.dataset.cardId = card.id;
  el.dataset.columnId = columnId;

  const labels = Array.isArray(card.labels) ? card.labels.filter(l => LABELS.includes(l)) : [];
  const labelsHtml = labels.map(l => `<span class="label-dot ${l}"></span>`).join('');
  const checklist = Array.isArray(card.checklist) ? card.checklist : [];
  const checkDone = checklist.filter(i => i && i.done).length;
  const checkTotal = checklist.length;
  const checkHtml = checkTotal > 0
    ? `<span class="checklist-progress">${checkDone}/${checkTotal}</span>`
    : '';

  const dueValid = card.due && isValidIsoDate(card.due);
  const dueText = dueValid ? formatDate(card.due) : '';
  const timeText = dueValid ? normalizeTime(card.dueTime, '') : '';
  const remindBadge = card.remind
    ? `<span class="remind-badge" aria-hidden="true" title="${escapeHtml(t('remindOn'))}">🔔</span>`
    : '';

  el.innerHTML = `
    ${labelsHtml ? `<div class="card-labels">${labelsHtml}</div>` : ''}
    <div class="card-title">${escapeHtml(card.title)} ${remindBadge}</div>
    ${card.desc ? `<div class="card-desc">${escapeHtml(card.desc)}</div>` : ''}
    <div class="card-meta">
      ${dueText ? `<span>📅 ${escapeHtml(dueText)}${timeText ? ' ' + escapeHtml(timeText) : ''}</span>` : ''}
      ${checkHtml}
    </div>
  `;

  el.addEventListener('dragstart', e => {
    dragData = { cardId: card.id, fromColumnId: columnId };
    el.classList.add('dragging');
    try {
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(card.id));
      }
    } catch (err) { /* ignore */ }
  });
  el.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    dragData = null;
  });
  el.addEventListener('click', () => openCardModal(columnId, card.id));
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openCardModal(columnId, card.id);
    }
  });

  return el;
}

function handleDrop(toColumnId) {
  if (!dragData) return;
  const { cardId, fromColumnId } = dragData;
  if (fromColumnId === toColumnId) return;

  const fromCol = state.columns.find(c => c.id === fromColumnId);
  const toCol = state.columns.find(c => c.id === toColumnId);
  if (!fromCol || !toCol) return;

  const idx = fromCol.cards.findIndex(c => c.id === cardId);
  if (idx === -1) return;

  const [card] = fromCol.cards.splice(idx, 1);
  toCol.cards.push(card);
  saveState();
  render();
}

// ---------- Card Modal ----------
function getFocusable(container) {
  return Array.from(container.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )).filter(el => el.offsetParent !== null || el === document.activeElement);
}

/** Keep Tab focus inside an open dialog */
function trapFocus(e, container) {
  if (e.key !== 'Tab') return;
  const items = getFocusable(container);
  if (items.length === 0) {
    e.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey) {
    if (active === first || !container.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (active === last || !container.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}

function openCardModal(columnId, cardId = null) {
  editingCard = cardId ? { columnId, cardId } : { columnId, cardId: null };
  selectedLabels = [];
  checklistItems = [];

  const modal = document.getElementById('modal-overlay');
  const titleEl = document.getElementById('modal-title');
  const titleInput = document.getElementById('card-title');
  const descInput = document.getElementById('card-desc');
  const prioritySelect = document.getElementById('card-priority');
  const deleteBtn = document.getElementById('btn-delete-card');
  const soundSel = document.getElementById('card-sound');

  let dueIso = '';

  if (cardId) {
    const col = state.columns.find(c => c.id === columnId);
    const card = col && col.cards.find(c => c.id === cardId);
    if (!card) return;

    titleEl.textContent = t('editCard');
    titleInput.value = card.title || '';
    descInput.value = card.desc || '';
    prioritySelect.value = PRIORITIES.includes(card.priority) ? card.priority : 'medium';
    dueIso = card.due || '';
    document.getElementById('card-due-time').value = normalizeTime(card.dueTime, '09:00');
    document.getElementById('card-remind').checked = !!card.remind;
    selectedLabels = Array.isArray(card.labels) ? card.labels.filter(l => LABELS.includes(l)) : [];
    checklistItems = Array.isArray(card.checklist) ? card.checklist.map(i => ({ text: i.text || '', done: !!i.done })) : [];
    deleteBtn.classList.remove('hidden');
    refreshSoundSelect(soundSel);
    setSelectValue(soundSel, card.sound, 'chime1');
  } else {
    titleEl.textContent = t('newCard');
    titleInput.value = '';
    descInput.value = '';
    prioritySelect.value = 'medium';
    dueIso = '';
    document.getElementById('card-due-time').value = '09:00';
    document.getElementById('card-remind').checked = false;
    selectedLabels = [];
    checklistItems = [];
    deleteBtn.classList.add('hidden');
    refreshSoundSelect(soundSel);
    setSelectValue(soundSel, settings.notifSound, 'chime1');
  }

  titleInput.removeAttribute('aria-invalid');
  if (document.activeElement && typeof document.activeElement.focus === 'function') {
    lastFocusedBeforeModal = document.activeElement;
  }
  setupDueInputs(dueIso);
  updateLabelChips();
  renderChecklist();
  modal.classList.remove('hidden');
  titleInput.focus();
}

function closeModal() {
  const modal = document.getElementById('modal-overlay');
  if (modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  editingCard = null;
  if (lastFocusedBeforeModal && document.contains(lastFocusedBeforeModal) && typeof lastFocusedBeforeModal.focus === 'function') {
    try { lastFocusedBeforeModal.focus(); } catch (e) { /* ignore */ }
  }
  lastFocusedBeforeModal = null;
}

function updateLabelChips() {
  document.querySelectorAll('.label-chip').forEach(chip => {
    const on = selectedLabels.includes(chip.dataset.label);
    chip.classList.toggle('selected', on);
    chip.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function renderChecklist() {
  const container = document.getElementById('checklist-container');
  container.innerHTML = '';
  checklistItems.forEach((item, idx) => {
    const div = document.createElement('div');
    div.className = 'check-item';
    div.innerHTML = `
      <input type="checkbox" ${item.done ? 'checked' : ''} data-idx="${idx}" aria-label="${escapeHtml(t('checklistDoneAria'))}" />
      <input type="text" value="${escapeHtml(item.text)}" data-idx="${idx}" aria-label="${escapeHtml(t('checklistItemAria'))}" />
      <button type="button" class="btn-icon" data-remove="${idx}" aria-label="${escapeHtml(t('deleteChecklistItem'))}" title="${escapeHtml(t('deleteChecklistItem'))}">✕</button>
    `;
    container.appendChild(div);
  });

  container.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.addEventListener('change', e => {
      checklistItems[+e.target.dataset.idx].done = e.target.checked;
    });
  });
  container.querySelectorAll('input[type="text"]').forEach(inp => {
    inp.addEventListener('change', e => {
      checklistItems[+e.target.dataset.idx].text = e.target.value;
    });
  });
  container.querySelectorAll('[data-remove]').forEach(btn => {
    btn.addEventListener('click', () => {
      checklistItems.splice(+btn.dataset.remove, 1);
      renderChecklist();
    });
  });
}

function saveCard() {
  // Sync checklist texts before validating/saving
  document.querySelectorAll('#checklist-container input[type="text"]').forEach(inp => {
    const idx = +inp.dataset.idx;
    if (checklistItems[idx]) checklistItems[idx].text = inp.value;
  });

  const titleInput = document.getElementById('card-title');
  const title = titleInput.value.trim();
  if (!title) {
    showToast(t('toastTitleRequired'));
    titleInput.setAttribute('aria-invalid', 'true');
    titleInput.focus();
    return;
  }
  titleInput.removeAttribute('aria-invalid');

  if (!editingCard) return;
  const col = state.columns.find(c => c.id === editingCard.columnId);
  if (!col) return;

  // Validate due date (never silently drop/roll over an invalid date)
  const due = getDueValueFromInputs();
  const dueRaw = getDueRawInput();
  if (dueRaw) {
    if (!due) {
      showToast(t('toastDueInvalid'));
      focusDueInput();
      return;
    }
  }
  const dueTime = normalizeTime(document.getElementById('card-due-time').value, '09:00');
  const remind = document.getElementById('card-remind').checked;
  if (remind && !due) {
    showToast(t('toastDueRequired'));
    focusDueInput();
    return;
  }

  const desc = document.getElementById('card-desc').value.trim();
  const priority = PRIORITIES.includes(document.getElementById('card-priority').value)
    ? document.getElementById('card-priority').value : 'medium';
  const soundSel = document.getElementById('card-sound');
  const sound = soundSel && SAFE_ID_RE.test(soundSel.value) ? soundSel.value : 'chime1';
  const cleanChecklist = checklistItems
    .map(i => ({ text: String(i.text || '').trim(), done: !!i.done }))
    .filter(i => i.text);

  if (editingCard.cardId) {
    const card = col.cards.find(c => c.id === editingCard.cardId);
    if (card) {
      card.title = title;
      card.desc = desc;
      card.priority = priority;
      card.due = due;
      card.dueTime = dueTime;
      card.remind = remind;
      card.sound = sound;
      card.labels = [...selectedLabels];
      card.checklist = cleanChecklist;
    }
  } else {
    col.cards.push({
      id: state.nextId++,
      title,
      desc,
      priority,
      due,
      dueTime,
      remind,
      sound,
      labels: [...selectedLabels],
      checklist: cleanChecklist
    });
  }

  saveState();
  closeModal();
  render();
  showToast(t('toastSaved'));
  checkReminders(); // a newly saved card might already be due
}

function deleteCard() {
  if (!editingCard || !editingCard.cardId) return;
  if (!confirm(t('confirmDeleteCard'))) return;
  const col = state.columns.find(c => c.id === editingCard.columnId);
  if (!col) return;
  col.cards = col.cards.filter(c => c.id !== editingCard.cardId);
  saveState();
  closeModal();
  render();
  showToast(t('toastDeleted'));
}

// ---------- Date display & inputs ----------
function formatDate(iso) {
  if (!iso || !isValidIsoDate(iso)) return '';
  try {
    const d = new Date(iso + 'T00:00:00');
    if (isNaN(d.getTime())) return iso;
    if (settings.calendar === 'jalali') {
      return d.toLocaleDateString('fa-IR');
    }
    return d.toLocaleDateString('en-GB');
  } catch (e) {
    return iso;
  }
}

function setupDueInputs(isoValue) {
  const dueGreg = document.getElementById('card-due');
  const dueJalali = document.getElementById('card-due-jalali');
  const dueHint = document.getElementById('due-hint');
  const isJalali = settings.calendar === 'jalali';

  if (isJalali) {
    dueGreg.classList.add('hidden');
    dueJalali.classList.remove('hidden');
    dueHint.classList.remove('hidden');
    dueJalali.value = isoValue ? isoToJalaliStr(isoValue) : '';
    dueHint.textContent = t('dueHint');
  } else {
    dueGreg.classList.remove('hidden');
    dueJalali.classList.add('hidden');
    dueHint.classList.add('hidden');
    dueGreg.value = isoValue || '';
  }
}

function getDueRawInput() {
  if (settings.calendar === 'jalali') {
    return document.getElementById('card-due-jalali').value.trim();
  }
  return document.getElementById('card-due').value.trim();
}

function getDueValueFromInputs() {
  if (settings.calendar === 'jalali') {
    const raw = document.getElementById('card-due-jalali').value.trim();
    return raw ? jalaliStrToIso(raw) : '';
  }
  const raw = document.getElementById('card-due').value.trim();
  return raw && isValidIsoDate(raw) ? raw : '';
}

function focusDueInput() {
  const el = settings.calendar === 'jalali'
    ? document.getElementById('card-due-jalali')
    : document.getElementById('card-due');
  if (el && typeof el.focus === 'function') el.focus();
}

function bindJalaliDateInput() {
  const dueJalali = document.getElementById('card-due-jalali');
  if (!dueJalali || dueJalali.dataset.bound) return;
  dueJalali.dataset.bound = '1';
  dueJalali.addEventListener('input', e => {
    const formatted = formatJalaliTyping(e.target.value);
    if (e.target.value !== formatted) e.target.value = formatted;
  });
  // Allow paste of continuous digits or grouped dates (1405/7/3 stays 1405/7/3)
  dueJalali.addEventListener('paste', e => {
    e.preventDefault();
    const clip = (e.clipboardData || window.clipboardData);
    const text = clip ? clip.getData('text') : '';
    e.target.value = formatJalaliTyping(text);
  });
}

// ---------- Toast ----------
function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
    toastTimer = null;
  }, 2400);
}

// ---------- Columns ----------
function addColumn() {
  state.columns.push({
    id: state.nextId++,
    title: t('columnDefault'),
    cards: []
  });
  saveState();
  render();
}

// ---------- Export / Import / Reset ----------
function buildSettingsForExport() {
  const custom = {};
  Object.entries(settings.customSounds || {}).forEach(([id, info]) => {
    const entry = { name: (info && info.name) || id };
    const dataUrl = soundCache[id] || (info && info.dataUrl);
    if (dataUrl) entry.dataUrl = dataUrl;
    custom[id] = entry;
  });
  return { ...settings, customSounds: custom };
}

function exportData() {
  try {
    const payload = { app: 'kanban', version: APP_VERSION, state, settings: buildSettingsForExport() };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kanban-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoke later so slow mobile browsers can finish the download
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast(t('toastExported'));
  } catch (e) {
    console.error('Export failed', e);
    showToast(t('toastExportFailed'));
  }
}

function importData(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async e => {
    const text = typeof e.target.result === 'string' ? e.target.result : '';
    const result = parseBackup(text, settings);
    if (!result.ok) {
      // Invalid file: leave the current board/settings completely untouched
      alert(t('importInvalid'));
      return;
    }
    state = result.state;
    settings = result.settings;
    saveState();
    saveSettings();
    applyThemeAndMode();
    applyLanguage(settings.lang);
    try { await syncSoundsAfterImport(); } catch (err) { console.warn('Sound import failed', err); }
    updateNotifStatusUI();
    refreshSoundSelects();
    render();
    showToast(t('toastImported'));
  };
  reader.onerror = () => alert(t('importInvalid'));
  reader.readAsText(file);
}

function resetData() {
  if (!confirm(t('confirmReset'))) return;
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(SETTINGS_KEY);
    localStorage.removeItem(NOTIFIED_KEY);
    localStorage.removeItem(LANG_KEY);
  } catch (e) { console.warn(e); }
  notifiedMap = {};
  settings = defaultSettings();
  soundCache = {};
  if (soundDbAvailable) {
    idbClearSounds().catch(e => console.warn('Could not clear sound DB', e));
  }
  initDefaultBoard();
  saveSettings();
  applyLanguage(settings.lang);
  applyThemeAndMode();
  refreshSoundSelects();
  updateNotifStatusUI();
  render();
  showToast(t('toastReset'));
}

// ---------- Sounds (Web Audio – 5 built-in chimes + custom files) ----------
function getAudioContext() {
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  } catch (e) {
    console.warn('AudioContext unavailable', e);
    return null;
  }
}

function playDataUrl(dataUrl) {
  try {
    const audio = new Audio(dataUrl);
    audio.volume = 0.7;
    const p = audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) {
    console.warn('Custom sound playback failed', e);
  }
}

function playBuiltinChime(id) {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const tones = {
      chime1: [{ f: 523.25, d: 0.15 }, { f: 659.25, d: 0.15 }, { f: 783.99, d: 0.35 }],
      chime2: [{ f: 392.00, d: 0.12 }, { f: 523.25, d: 0.12 }, { f: 659.25, d: 0.30 }],
      chime3: [{ f: 880.00, d: 0.08 }, { f: 1046.5, d: 0.20 }],
      chime4: [{ f: 349.23, d: 0.20 }, { f: 440.00, d: 0.20 }, { f: 523.25, d: 0.40 }],
      chime5: [{ f: 587.33, d: 0.10 }, { f: 740.00, d: 0.10 }, { f: 880.00, d: 0.25 }]
    };

    const seq = tones[id] || tones.chime1;
    let start = ctx.currentTime + 0.01;
    seq.forEach(note => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = note.f;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + note.d);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + note.d + 0.05);
      start += note.d * 0.85;
    });
  } catch (e) {
    console.warn('Sound play failed', e);
  }
}

function playChime(id) {
  const custom = (settings.customSounds || {})[id];
  const looksCustom = custom || (typeof id === 'string' && id.indexOf('custom_') === 0);
  if (looksCustom) {
    const cached = soundCache[id] || (custom && custom.dataUrl);
    if (cached) {
      playDataUrl(cached);
      return;
    }
    if (soundDbAvailable) {
      idbGetSound(id).then(rec => {
        if (rec && typeof rec.dataUrl === 'string') {
          soundCache[id] = rec.dataUrl;
          playDataUrl(rec.dataUrl);
        } else {
          playBuiltinChime('chime1');
        }
      }).catch(() => playBuiltinChime('chime1'));
      return;
    }
    playBuiltinChime('chime1');
    return;
  }
  playBuiltinChime(id);
}

// ---------- Custom sounds storage (IndexedDB, with localStorage migration/fallback) ----------
function openSoundDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    let req;
    try { req = indexedDB.open(SOUND_DB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SOUND_STORE)) {
        db.createObjectStore(SOUND_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

function idbGetAllSounds() {
  return openSoundDB().then(db => new Promise((resolve, reject) => {
    let tx, req;
    try {
      tx = db.transaction(SOUND_STORE, 'readonly');
      req = tx.objectStore(SOUND_STORE).getAll();
    } catch (e) { db.close(); reject(e); return; }
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  }));
}

function idbGetSound(id) {
  return openSoundDB().then(db => new Promise((resolve, reject) => {
    let tx, req;
    try {
      tx = db.transaction(SOUND_STORE, 'readonly');
      req = tx.objectStore(SOUND_STORE).get(id);
    } catch (e) { db.close(); reject(e); return; }
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  }));
}

function idbPutSound(record) {
  return openSoundDB().then(db => new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(SOUND_STORE, 'readwrite');
      tx.objectStore(SOUND_STORE).put(record);
    } catch (e) { db.close(); reject(e); return; }
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('IndexedDB write failed')); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB write aborted')); };
  }));
}

function idbClearSounds() {
  return openSoundDB().then(db => new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(SOUND_STORE, 'readwrite');
      tx.objectStore(SOUND_STORE).clear();
    } catch (e) { db.close(); reject(e); return; }
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  }));
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('File read failed'));
    reader.readAsDataURL(file);
  });
}

/** Load custom sounds from IndexedDB and migrate any legacy dataUrl kept in localStorage settings. */
async function initSounds() {
  let stored = [];
  if (soundDbAvailable) {
    try {
      stored = await idbGetAllSounds();
    } catch (e) {
      console.warn('IndexedDB unavailable, keeping custom sounds in localStorage', e);
      soundDbAvailable = false;
    }
  }

  const custom = settings.customSounds || {};
  let changed = false;

  // Restore from IndexedDB (source of truth for audio data)
  stored.forEach(rec => {
    if (rec && typeof rec.id === 'string' && typeof rec.dataUrl === 'string') {
      soundCache[rec.id] = rec.dataUrl;
    }
  });

  // Migrate legacy entries { name, dataUrl } out of localStorage
  for (const [id, info] of Object.entries(custom)) {
    if (!info) { delete custom[id]; changed = true; continue; }
    if (typeof info.dataUrl === 'string') {
      const dataUrl = info.dataUrl;
      if (soundDbAvailable) {
        try {
          await idbPutSound({ id, name: info.name || id, dataUrl });
          soundCache[id] = dataUrl;
          delete info.dataUrl;
          changed = true;
        } catch (e) {
          // Keep the dataUrl fallback so the sound is not lost
          console.warn('Sound migration failed', e);
          soundCache[id] = dataUrl;
        }
      } else {
        soundCache[id] = dataUrl;
      }
    } else if (!soundCache[id]) {
      // Metadata without audio anywhere → drop it
      delete custom[id];
      changed = true;
    }
  }

  // Ensure every stored sound has metadata (e.g. if settings were lost but IDB kept the audio)
  stored.forEach(rec => {
    if (rec && typeof rec.id === 'string' && soundCache[rec.id] && !custom[rec.id]) {
      custom[rec.id] = { name: rec.name || rec.id };
      changed = true;
    }
  });

  settings.customSounds = custom;
  if (changed) saveSettings();
  refreshSoundSelects();
}

/** After importing a backup: move embedded audio dataUrls into IndexedDB and drop missing ones. */
async function syncSoundsAfterImport() {
  const custom = settings.customSounds || {};
  let changed = false;

  for (const [id, info] of Object.entries(custom)) {
    if (!info) { delete custom[id]; changed = true; continue; }
    if (typeof info.dataUrl === 'string') {
      const dataUrl = info.dataUrl;
      if (soundDbAvailable) {
        try {
          await idbPutSound({ id, name: info.name || id, dataUrl });
          soundCache[id] = dataUrl;
          delete info.dataUrl;
          changed = true;
        } catch (e) {
          console.warn('Could not store imported sound', e);
          soundCache[id] = dataUrl;
        }
      } else {
        soundCache[id] = dataUrl;
      }
    } else if (!soundCache[id] && soundDbAvailable) {
      try {
        const rec = await idbGetSound(id);
        if (rec && typeof rec.dataUrl === 'string') soundCache[id] = rec.dataUrl;
        else { delete custom[id]; changed = true; }
      } catch (e) {
        delete custom[id];
        changed = true;
      }
    } else if (!soundCache[id]) {
      delete custom[id];
      changed = true;
    }
  }

  settings.customSounds = custom;
  if (changed) saveSettings();
}

async function handleCustomSoundUpload(file) {
  if (!file) return;
  if (!file.type || !file.type.startsWith('audio/')) {
    alert(t('customSoundInvalid'));
    return;
  }
  if (file.size > MAX_CUSTOM_SOUND_BYTES) {
    alert(t('customSoundTooLarge'));
    return;
  }

  let dataUrl = '';
  try { dataUrl = await readFileAsDataURL(file); } catch (e) { dataUrl = ''; }
  if (!dataUrl || dataUrl.indexOf('data:audio/') !== 0) {
    alert(t('customSoundInvalid'));
    return;
  }

  const id = 'custom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const name = (file.name || 'sound').replace(/\.[^.]+$/, '').slice(0, 80) || id;

  let storedInDb = false;
  if (soundDbAvailable) {
    try {
      await idbPutSound({ id, name, dataUrl });
      storedInDb = true;
    } catch (e) {
      console.warn('IndexedDB sound save failed, using localStorage fallback', e);
    }
  }

  settings.customSounds = settings.customSounds || {};
  settings.customSounds[id] = storedInDb ? { name } : { name, dataUrl };
  const saved = saveSettings();
  if (!saved && !storedInDb) {
    delete settings.customSounds[id];
    alert(t('customSoundSaveFailed'));
    return;
  }

  soundCache[id] = dataUrl;
  refreshSoundSelects();
  const cardSel = document.getElementById('card-sound');
  if (cardSel) cardSel.value = id;
  const setSel = document.getElementById('settings-sound');
  if (setSel) setSel.value = id;
  showToast(t('toastSoundAdded'));
  playChime(id);
}

function refreshSoundSelect(sel) {
  if (!sel) return;
  const prev = sel.value;
  [...sel.options].forEach(opt => {
    if (!BUILTIN_SOUNDS.includes(opt.value)) opt.remove();
  });
  Object.entries(settings.customSounds || {}).forEach(([id, info]) => {
    if (!info) return;
    if (!soundCache[id] && !info.dataUrl) return;
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = info.name || id;
    sel.appendChild(opt);
  });
  if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
}

function setSelectValue(sel, value, fallback) {
  if (!sel) return;
  if (value && [...sel.options].some(o => o.value === value)) sel.value = value;
  else if (fallback && [...sel.options].some(o => o.value === fallback)) sel.value = fallback;
  else if (sel.options.length) sel.selectedIndex = 0;
}

function refreshSoundSelects() {
  const cardSel = document.getElementById('card-sound');
  if (cardSel) {
    refreshSoundSelect(cardSel);
    setSelectValue(cardSel, cardSel.value, 'chime1');
  }
  const setSel = document.getElementById('settings-sound');
  if (setSel) {
    refreshSoundSelect(setSel);
    setSelectValue(setSel, settings.notifSound, 'chime1');
  }
}

// ---------- Notifications ----------
function updateNotifStatusUI() {
  const el = document.getElementById('notif-status');
  if (!el) return;
  if (typeof Notification === 'undefined') {
    el.textContent = t('notifNotSupported');
    return;
  }
  let p = 'default';
  try { p = Notification.permission; } catch (e) { p = 'default'; }
  if (p === 'granted') el.textContent = t('notifGranted');
  else if (p === 'denied') el.textContent = t('notifDenied');
  else el.textContent = t('notifDefault');
}

async function requestNotificationPermission() {
  if (typeof Notification === 'undefined' || typeof Notification.requestPermission !== 'function') {
    alert(t('notifNotSupported'));
    return;
  }
  try {
    const result = await Notification.requestPermission();
    updateNotifStatusUI();
    if (result === 'granted') {
      showToast(t('notifGranted'));
      await showSystemNotification(t('appName'), t('testNotifBody'), null, { tag: 'kanban-permission-test' });
    } else if (result === 'denied') {
      showToast(t('notifDenied'));
    }
  } catch (e) {
    console.warn('Notification permission request failed', e);
    alert(t('notifNotSupported'));
  }
}

async function getSwRegistration() {
  if (swRegistration) return swRegistration;
  if (!('serviceWorker' in navigator)) return null;
  try {
    const timeout = new Promise(resolve => setTimeout(() => resolve(null), 2500));
    const reg = await Promise.race([navigator.serviceWorker.ready, timeout]);
    if (reg) swRegistration = reg;
    return reg || null;
  } catch (e) {
    return null;
  }
}

/**
 * Show a system notification.
 * Prefers ServiceWorkerRegistration.showNotification (works on Android Chrome + installed iOS PWA),
 * falls back to the Notification constructor where a service worker is not available.
 */
async function showSystemNotification(title, body, soundId, opts = {}) {
  let shown = false;
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const tag = opts.tag || ('kanban-test-' + Date.now());
    const notifOptions = {
      body: body || '',
      icon: './icon-192.png',
      badge: './icon-192.png',
      tag,
      renotify: true,
      requireInteraction: !!opts.requireInteraction,
      data: { url: './' }
    };
    const reg = await getSwRegistration();
    if (reg && typeof reg.showNotification === 'function') {
      try {
        await reg.showNotification(title, notifOptions);
        shown = true;
      } catch (e) {
        console.warn('Service worker notification failed', e);
      }
    }
    if (!shown) {
      try {
        const n = new Notification(title, notifOptions);
        n.onclick = () => {
          try { window.focus(); n.close(); } catch (e) { /* ignore */ }
        };
        shown = true;
      } catch (e) {
        console.warn('Notification fallback failed', e);
      }
    }
  }
  if (soundId) playChime(soundId);
  showToast(title);
  return shown;
}

function testNotification() {
  const soundId = (settings.notifSound && SAFE_ID_RE.test(settings.notifSound)) ? settings.notifSound : 'chime1';
  if (typeof Notification === 'undefined') {
    playChime(soundId);
    showToast(t('notifNotSupported'));
    return;
  }
  if (Notification.permission !== 'granted') {
    // Still play the chosen sound so the user can test it; system notification needs permission
    playChime(soundId);
    showToast(t('notifDefault'));
    return;
  }
  return showSystemNotification(t('appName'), t('testNotifBody'), soundId, { tag: 'kanban-test-' + Date.now() });
}

// ---------- Reminder engine ----------
function loadNotified() {
  notifiedMap = {};
  try {
    const raw = localStorage.getItem(NOTIFIED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        notifiedMap = parsed;
      }
    }
  } catch (e) {
    notifiedMap = {};
  }
  pruneNotified();
}

function pruneNotified() {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  Object.keys(notifiedMap).forEach(k => {
    if (typeof notifiedMap[k] !== 'number' || notifiedMap[k] < cutoff) delete notifiedMap[k];
  });
}

function saveNotified() {
  try {
    pruneNotified();
    localStorage.setItem(NOTIFIED_KEY, JSON.stringify(notifiedMap));
  } catch (e) {
    console.warn('Could not persist reminder state', e);
  }
}

function checkReminders() {
  const now = Date.now();
  let changed = false;

  state.columns.forEach(col => {
    (col.cards || []).forEach(card => {
      const res = evaluateReminder(card, now, notifiedMap, REMINDER_GRACE_MS);
      if (!res) return;
      if (res.markSeen) {
        // Too old to alert (more than 24h overdue) — remember so it is not re-checked forever
        notifiedMap[res.key] = now;
        changed = true;
        return;
      }
      if (res.fire) {
        notifiedMap[res.key] = now;
        changed = true;
        showSystemNotification(
          card.title || t('appName'),
          t('toastRemind'),
          card.sound || 'chime1',
          { tag: 'kanban-remind-' + card.id, requireInteraction: true }
        );
      }
    });
  });

  if (changed) saveNotified();
}

function startReminderLoop() {
  if (reminderTimer) clearInterval(reminderTimer);
  checkReminders();
  reminderTimer = setInterval(checkReminders, 30000); // every 30s
}

// ---------- Settings panel / search helpers ----------
function openSettings() {
  const panel = document.getElementById('settings-panel');
  const btn = document.getElementById('btn-settings');
  panel.classList.remove('hidden');
  btn.classList.add('active');
  btn.setAttribute('aria-expanded', 'true');
  document.getElementById('app').classList.add('panel-open');
}

function closeSettings() {
  const panel = document.getElementById('settings-panel');
  const btn = document.getElementById('btn-settings');
  if (!panel || panel.classList.contains('hidden')) return;
  panel.classList.add('hidden');
  btn.classList.remove('active');
  btn.setAttribute('aria-expanded', 'false');
  document.getElementById('app').classList.remove('panel-open');
}

function toggleSettings() {
  const panel = document.getElementById('settings-panel');
  if (panel.classList.contains('hidden')) openSettings();
  else closeSettings();
}

function closeSearch() {
  const bar = document.getElementById('search-bar');
  bar.classList.add('hidden');
  searchQuery = '';
  const input = document.getElementById('search-input');
  if (input) input.value = '';
  render();
}

// ---------- Service Worker ----------
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  swHadController = !!navigator.serviceWorker.controller;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // First install also fires controllerchange (clients.claim) — only reload when replacing an older SW
    if (!swHadController || updateReloading) return;
    const modal = document.getElementById('modal-overlay');
    if (modal && !modal.classList.contains('hidden')) {
      showToast('نسخه جدید آماده است؛ پس از بستن پنجره و ذخیره کارت، صفحه را تازه‌سازی کنید.');
      return;
    }
    updateReloading = true;
    showToast(t('updateReady'));
    setTimeout(() => window.location.reload(), 1200);
  });

  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    swRegistration = reg;
  }).catch(e => console.warn('Service worker registration failed', e));
}

// ---------- Events ----------
function bindEvents() {
  document.getElementById('btn-add-column').addEventListener('click', addColumn);
  document.getElementById('btn-settings').addEventListener('click', toggleSettings);
  document.getElementById('btn-close-settings').addEventListener('click', closeSettings);

  // Close settings when clicking outside it
  document.addEventListener('click', e => {
    const panel = document.getElementById('settings-panel');
    if (!panel || panel.classList.contains('hidden')) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (panel.contains(target)) return;
    if (target.closest('#btn-settings')) return;
    closeSettings();
  });

  document.getElementById('btn-search').addEventListener('click', () => {
    const bar = document.getElementById('search-bar');
    bar.classList.toggle('hidden');
    if (!bar.classList.contains('hidden')) {
      document.getElementById('search-input').focus();
    } else {
      closeSearch();
    }
  });
  document.getElementById('btn-close-search').addEventListener('click', closeSearch);
  document.getElementById('search-input').addEventListener('input', e => {
    searchQuery = e.target.value;
    render();
  });

  document.getElementById('btn-close-modal').addEventListener('click', closeModal);
  document.getElementById('btn-save-card').addEventListener('click', saveCard);
  document.getElementById('btn-delete-card').addEventListener('click', deleteCard);
  document.getElementById('modal-overlay').addEventListener('click', e => {
    if (e.target.id === 'modal-overlay') closeModal();
  });

  // Escape closes dialogs; Tab stays inside the open modal
  document.addEventListener('keydown', e => {
    const overlay = document.getElementById('modal-overlay');
    const modalOpen = overlay && !overlay.classList.contains('hidden');
    if (e.key === 'Escape') {
      if (modalOpen) { e.preventDefault(); closeModal(); return; }
      const panel = document.getElementById('settings-panel');
      if (panel && !panel.classList.contains('hidden')) { e.preventDefault(); closeSettings(); return; }
      const bar = document.getElementById('search-bar');
      if (bar && !bar.classList.contains('hidden')) { e.preventDefault(); closeSearch(); return; }
    }
    if (e.key === 'Tab' && modalOpen) {
      const dialog = overlay.querySelector('.modal');
      if (dialog) trapFocus(e, dialog);
    }
  });

  document.getElementById('btn-add-checkitem').addEventListener('click', () => {
    checklistItems.push({ text: '', done: false });
    renderChecklist();
  });

  document.querySelectorAll('.label-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const label = chip.dataset.label;
      if (!LABELS.includes(label)) return;
      if (selectedLabels.includes(label)) {
        selectedLabels = selectedLabels.filter(l => l !== label);
      } else {
        selectedLabels.push(label);
      }
      updateLabelChips();
    });
  });

  // Settings
  document.querySelectorAll('.lang-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!LANGS.includes(btn.dataset.lang)) return;
      settings.lang = btn.dataset.lang;
      saveSettings();
      applyLanguage(settings.lang);
      updateNotifStatusUI();
      render();
    });
  });

  document.getElementById('btn-theme-toggle')?.addEventListener('click', toggleDayNight);

  document.querySelectorAll('.theme-swatch').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!THEMES.includes(btn.dataset.theme)) return;
      settings.theme = btn.dataset.theme;
      saveSettings();
      applyThemeAndMode();
    });
  });

  document.querySelectorAll('.cal-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!CALENDARS.includes(btn.dataset.cal)) return;
      settings.calendar = btn.dataset.cal;
      saveSettings();
      // If the modal is open, switch the visible date input accordingly
      const overlay = document.getElementById('modal-overlay');
      if (overlay && !overlay.classList.contains('hidden')) {
        setupDueInputs(getDueValueFromInputs() || '');
      }
      render();
    });
  });

  document.getElementById('btn-export').addEventListener('click', exportData);
  document.getElementById('btn-import').addEventListener('click', () => {
    document.getElementById('import-file').click();
  });
  document.getElementById('import-file').addEventListener('change', e => {
    const input = e.target;
    const file = input.files && input.files[0];
    if (file) {
      importData(file);
      // Reset so choosing the same file again fires "change"
      input.value = '';
    }
  });
  document.getElementById('btn-reset').addEventListener('click', resetData);

  // Notifications & sounds
  document.getElementById('btn-request-notif')?.addEventListener('click', requestNotificationPermission);
  document.getElementById('btn-test-notif')?.addEventListener('click', testNotification);
  document.getElementById('settings-sound')?.addEventListener('change', e => {
    const val = e.target.value;
    if (SAFE_ID_RE.test(val) && (BUILTIN_SOUNDS.includes(val) || settings.customSounds[val] || val.indexOf('custom_') === 0)) {
      settings.notifSound = val;
      saveSettings();
    }
  });
  document.getElementById('btn-preview-sound')?.addEventListener('click', () => {
    playChime(document.getElementById('card-sound').value || 'chime1');
  });
  document.getElementById('btn-preview-settings-sound')?.addEventListener('click', () => {
    playChime(document.getElementById('settings-sound')?.value || settings.notifSound || 'chime1');
  });
  document.getElementById('btn-add-custom-sound')?.addEventListener('click', () => {
    document.getElementById('custom-sound-file').click();
  });
  document.getElementById('custom-sound-file')?.addEventListener('change', e => {
    const input = e.target;
    const file = input.files && input.files[0];
    if (file) handleCustomSoundUpload(file);
    input.value = '';
  });

  // Catch up on reminders when returning to the app (mobile browsers pause timers in background)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkReminders();
  });
}

// ---------- Init ----------
async function init() {
  loadAll();
  applyLanguage(settings.lang || 'fa');
  applyThemeAndMode();
  bindEvents();
  bindJalaliDateInput();
  render();
  updateNotifStatusUI();
  refreshSoundSelects();
  startReminderLoop();
  registerServiceWorker();
  try {
    await initSounds();
  } catch (e) {
    console.warn('Sound initialization failed', e);
  }
  refreshSoundSelects();
}

// Narrow bridge used by the cloud-sync layer; all remote data is sanitized before use.
window.kanbanGetBoard = () => JSON.parse(JSON.stringify(state));
window.kanbanApplyRemoteBoard = remoteState => {
  const clean = window.KanbanLogic.sanitizeState(remoteState);
  if (!clean) throw new Error('اطلاعات دریافتی از فضای ابری معتبر نیست.');
  state = clean;
  saveState();
  render();
};

document.addEventListener('DOMContentLoaded', init);
