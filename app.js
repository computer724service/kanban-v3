// ===== Kanban Parsa v7 - Main Logic =====

const STORAGE_KEY = 'kanban-parsa-v2-data'; // keep same key so previous data is preserved
const SETTINGS_KEY = 'kanban-parsa-v2-settings';

let state = { columns: [], nextId: 1 };
let settings = {
  lang: 'fa',
  mode: 'light',       // light (day) | dark (night)
  theme: 'mono',       // mono | ocean | forest | sunset | lavender | slate
  calendar: 'jalali',
  customSounds: {}     // id -> { name, dataUrl }
};

let editingCard = null; // { columnId, cardId }
let selectedLabels = [];
let checklistItems = [];
let dragData = null;
let searchQuery = '';
let notifiedKeys = new Set(); // avoid repeat alerts in same session
let reminderTimer = null;

// ---------- Persistence ----------
function loadAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) state = JSON.parse(raw);
    else initDefaultBoard();

    const sRaw = localStorage.getItem(SETTINGS_KEY);
    if (sRaw) settings = { ...settings, ...JSON.parse(sRaw) };

    ensureLockedColumns();
  } catch (e) {
    console.error(e);
    initDefaultBoard();
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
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
          { id: 1, title: 'طراحی رابط کاربری', desc: 'طراحی صفحات اصلی', priority: 'high', due: '', labels: ['blue'], checklist: [] },
          { id: 2, title: 'تنظیم پروژه', desc: '', priority: 'medium', due: '', labels: [], checklist: [] }
        ]
      },
      {
        id: 2,
        key: 'doing',
        stage: 2,
        locked: true,
        title: '',
        cards: [
          { id: 3, title: 'پیاده‌سازی درگ‌اند‌دراپ', desc: 'جابجایی کارت‌ها', priority: 'high', due: '', labels: ['green'], checklist: [{ text: 'رویدادها', done: true }, { text: 'استایل', done: false }] }
        ]
      },
      {
        id: 3,
        key: 'done',
        stage: 3,
        locked: true,
        title: '',
        cards: [
          { id: 4, title: 'تحقیق درباره کانبان', desc: '', priority: 'low', due: '', labels: [], checklist: [] }
        ]
      }
    ],
    nextId: 5
  };
  saveState();
}

/** Ensure first three classic columns stay locked and in correct order */
function ensureLockedColumns() {
  const defaults = [
    { id: 1, key: 'todo', stage: 1 },
    { id: 2, key: 'doing', stage: 2 },
    { id: 3, key: 'done', stage: 3 }
  ];
  defaults.forEach(d => {
    const col = state.columns.find(c => c.id === d.id || c.key === d.key);
    if (col) {
      col.locked = true;
      col.key = d.key;
      col.stage = d.stage;
      col.id = d.id;
    }
  });
  // Sort: locked stages 1→2→3 first, then custom columns
  state.columns.sort((a, b) => {
    const sa = a.locked ? (a.stage || 99) : 100 + (a.id || 0);
    const sb = b.locked ? (b.stage || 99) : 100 + (b.id || 0);
    return sa - sb;
  });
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
  // Migrate old "system" setting to light
  if (settings.mode === 'system') settings.mode = 'light';

  document.documentElement.setAttribute('data-theme', settings.theme);
  document.documentElement.setAttribute('data-mode', settings.mode === 'dark' ? 'dark' : 'light');

  // Header day/night icon
  const moon = document.querySelector('#btn-theme-toggle .theme-icon-moon');
  const sun = document.querySelector('#btn-theme-toggle .theme-icon-sun');
  if (moon && sun) {
    if (settings.mode === 'dark') {
      moon.classList.add('hidden');
      sun.classList.remove('hidden');
    } else {
      sun.classList.add('hidden');
      moon.classList.remove('hidden');
    }
  }

  document.querySelectorAll('.theme-swatch').forEach(b => {
    b.classList.toggle('active', b.dataset.theme === settings.theme);
  });
  document.querySelectorAll('.cal-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.cal === settings.calendar);
  });
}

function toggleDayNight() {
  settings.mode = settings.mode === 'dark' ? 'light' : 'dark';
  saveSettings();
  applyThemeAndMode();
}

function watchSystemTheme() {
  // no-op: day/night is manual only now
}

// ---------- Render ----------
function render() {
  const board = document.getElementById('board');
  board.innerHTML = '';

  if (state.columns.length === 0) {
    board.innerHTML = `
      <div class="empty-board">
        <h2>${t('emptyBoard')}</h2>
        <p>${t('emptyBoardHint')}</p>
      </div>`;
    return;
  }

  const q = searchQuery.trim().toLowerCase();

  state.columns.forEach(col => {
    const colEl = document.createElement('div');
    const stage = getColumnStage(col);
    const colorClass = col.key ? ` column-${col.key}` : '';
    colEl.className = 'column' + (col.locked ? ' column-locked' : '') + colorClass;
    colEl.dataset.columnId = col.id;

    const filteredCards = q
      ? col.cards.filter(c =>
          c.title.toLowerCase().includes(q) ||
          (c.desc || '').toLowerCase().includes(q)
        )
      : col.cards;

    const title = getColumnTitle(col);
    const titleHtml = col.locked
      ? `<span class="column-title column-title-locked">${escapeHtml(title)}</span>`
      : `<input class="column-title" value="${escapeHtml(title)}" data-column-id="${col.id}" />`;
    const deleteBtn = col.locked
      ? ''
      : `<button class="btn-icon btn-delete-col" data-column-id="${col.id}" title="Delete">🗑️</button>`;
    // Stage number (1,2,3) for main columns + card count
    const stageBadge = stage
      ? `<span class="column-stage" title="مرحله ${stage}">${stage}</span>`
      : '';
    const countBadge = `<span class="column-count">${filteredCards.length}</span>`;

    colEl.innerHTML = `
      <div class="column-header">
        ${stageBadge}
        ${titleHtml}
        ${countBadge}
        ${deleteBtn}
      </div>
      <div class="column-cards" data-column-id="${col.id}"></div>
      <div class="column-footer">
        <button class="btn-add-card" data-column-id="${col.id}">${t('addCard')}</button>
      </div>
    `;

    const cardsContainer = colEl.querySelector('.column-cards');
    filteredCards.forEach(card => {
      cardsContainer.appendChild(createCardElement(card, col.id));
    });

    // Drag events on column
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
      handleDrop(col.id);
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
  el.className = `card priority-${card.priority || 'medium'}`;
  el.draggable = true;
  el.dataset.cardId = card.id;
  el.dataset.columnId = columnId;

  const labelsHtml = (card.labels || []).map(l => `<span class="label-dot ${l}"></span>`).join('');
  const checkDone = (card.checklist || []).filter(i => i.done).length;
  const checkTotal = (card.checklist || []).length;
  const checkHtml = checkTotal > 0
    ? `<span class="checklist-progress">${checkDone}/${checkTotal}</span>`
    : '';

  const dueText = card.due ? formatDate(card.due) : '';
  const timeText = card.due && card.dueTime ? card.dueTime : '';
  const remindBadge = card.remind ? '<span class="remind-badge" title="Reminder">🔔</span>' : '';

  el.innerHTML = `
    ${labelsHtml ? `<div class="card-labels">${labelsHtml}</div>` : ''}
    <div class="card-title">${escapeHtml(card.title)} ${remindBadge}</div>
    ${card.desc ? `<div class="card-desc">${escapeHtml(card.desc)}</div>` : ''}
    <div class="card-meta">
      ${dueText ? `<span>📅 ${dueText}${timeText ? ' ' + timeText : ''}</span>` : ''}
      ${checkHtml}
    </div>
  `;

  el.addEventListener('dragstart', e => {
    dragData = { cardId: card.id, fromColumnId: columnId };
    el.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  el.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    dragData = null;
  });
  el.addEventListener('click', () => openCardModal(columnId, card.id));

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

  let dueIso = '';

  if (cardId) {
    const col = state.columns.find(c => c.id === columnId);
    const card = col?.cards.find(c => c.id === cardId);
    if (!card) return;

    titleEl.textContent = t('editCard');
    titleInput.value = card.title;
    descInput.value = card.desc || '';
    prioritySelect.value = card.priority || 'medium';
    dueIso = card.due || '';
    document.getElementById('card-due-time').value = card.dueTime || '09:00';
    document.getElementById('card-remind').checked = !!card.remind;
    selectedLabels = [...(card.labels || [])];
    checklistItems = (card.checklist || []).map(i => ({ ...i }));
    deleteBtn.classList.remove('hidden');
    refreshSoundSelect();
    document.getElementById('card-sound').value = card.sound || 'chime1';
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
    refreshSoundSelect();
    document.getElementById('card-sound').value = 'chime1';
  }

  setupDueInputs(dueIso);
  updateLabelChips();
  renderChecklist();
  modal.classList.remove('hidden');
  titleInput.focus();
}

function closeModal() {
  document.getElementById('modal-overlay').classList.add('hidden');
  editingCard = null;
}

function updateLabelChips() {
  document.querySelectorAll('.label-chip').forEach(chip => {
    chip.classList.toggle('selected', selectedLabels.includes(chip.dataset.label));
  });
}

function renderChecklist() {
  const container = document.getElementById('checklist-container');
  container.innerHTML = '';
  checklistItems.forEach((item, idx) => {
    const div = document.createElement('div');
    div.className = 'check-item';
    div.innerHTML = `
      <input type="checkbox" ${item.done ? 'checked' : ''} data-idx="${idx}" />
      <input type="text" value="${escapeHtml(item.text)}" data-idx="${idx}" />
      <button class="btn-icon" data-remove="${idx}">✕</button>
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
  const title = document.getElementById('card-title').value.trim();
  if (!title) return;

  const desc = document.getElementById('card-desc').value.trim();
  const priority = document.getElementById('card-priority').value;
  const due = getDueValueFromInputs();
  const dueTime = document.getElementById('card-due-time').value || '09:00';
  const remind = document.getElementById('card-remind').checked;
  const sound = document.getElementById('card-sound').value || 'chime1';

  // Sync checklist texts
  document.querySelectorAll('#checklist-container input[type="text"]').forEach(inp => {
    const idx = +inp.dataset.idx;
    if (checklistItems[idx]) checklistItems[idx].text = inp.value;
  });

  const col = state.columns.find(c => c.id === editingCard.columnId);
  if (!col) return;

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
      card.checklist = checklistItems.filter(i => i.text.trim());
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
      checklist: checklistItems.filter(i => i.text.trim())
    });
  }

  saveState();
  closeModal();
  render();
  showToast(t('toastSaved'));
}

function deleteCard() {
  if (!editingCard?.cardId) return;
  const col = state.columns.find(c => c.id === editingCard.columnId);
  if (!col) return;
  col.cards = col.cards.filter(c => c.id !== editingCard.cardId);
  saveState();
  closeModal();
  render();
  showToast(t('toastDeleted'));
}

// ---------- Helpers ----------
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- Jalali helpers (lightweight) ----------
function toJalali(gy, gm, gd) {
  const g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  let gy2 = (gm > 2) ? (gy + 1) : gy;
  let days = 355666 + (365 * gy) + Math.floor((gy2 + 3) / 4) - Math.floor((gy2 + 99) / 100) + Math.floor((gy2 + 399) / 400) + gd + g_d_m[gm - 1];
  let jy = -1595 + (33 * Math.floor(days / 12053));
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  const jm = (days < 186) ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
  const jd = 1 + ((days < 186) ? (days % 31) : ((days - 186) % 30));
  return { jy, jm, jd };
}

function toGregorian(jy, jm, jd) {
  jy += 1595;
  let days = -355668 + (365 * jy) + Math.floor(jy / 33) * 8 + Math.floor(((jy % 33) + 3) / 4) + jd + ((jm < 7) ? (jm - 1) * 31 : ((jm - 7) * 30 + 186));
  let gy = 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    gy += 100 * Math.floor(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const sal_a = [0, 31, ((gy % 4 === 0 && gy % 100 !== 0) || (gy % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 0;
  while (gm < 13 && gd > sal_a[gm]) {
    gd -= sal_a[gm];
    gm++;
  }
  return { gy, gm, gd };
}

function toFaDigits(s) {
  return String(s).replace(/\d/g, dig => '۰۱۲۳۴۵۶۷۸۹'[dig]);
}
function toEnDigits(s) {
  return String(s)
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function isoToJalaliStr(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  if (!y) return '';
  const { jy, jm, jd } = toJalali(y, m, d);
  const pad = n => String(n).padStart(2, '0');
  return toFaDigits(`${jy}/${pad(jm)}/${pad(jd)}`);
}

/** Auto-format raw digits to YYYY/MM/DD (Jalali). Accepts 14050713 → ۱۴۰۵/۰۷/۱۳ */
function formatJalaliTyping(raw) {
  let digits = toEnDigits(raw).replace(/\D/g, '').slice(0, 8);
  let out = '';
  if (digits.length <= 4) {
    out = digits;
  } else if (digits.length <= 6) {
    out = digits.slice(0, 4) + '/' + digits.slice(4);
  } else {
    out = digits.slice(0, 4) + '/' + digits.slice(4, 6) + '/' + digits.slice(6);
  }
  return toFaDigits(out);
}

function jalaliStrToIso(str) {
  if (!str || !str.trim()) return '';
  let en = toEnDigits(str.trim()).replace(/[-.]/g, '/');
  // Support continuous digits: 14050713
  if (!en.includes('/') && /^\d{8}$/.test(en)) {
    en = en.slice(0, 4) + '/' + en.slice(4, 6) + '/' + en.slice(6);
  }
  const parts = en.split('/').map(p => parseInt(p, 10));
  if (parts.length < 3 || parts.some(isNaN)) return '';
  let [jy, jm, jd] = parts;
  if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return '';
  const { gy, gm, gd } = toGregorian(jy, jm, jd);
  const pad = n => String(n).padStart(2, '0');
  return `${gy}-${pad(gm)}-${pad(gd)}`;
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso + 'T00:00:00');
    if (settings.calendar === 'jalali') {
      return d.toLocaleDateString('fa-IR');
    }
    return d.toLocaleDateString('en-GB');
  } catch {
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
    dueJalali.value = isoToJalaliStr(isoValue || '');
    dueHint.textContent = settings.lang === 'fa'
      ? 'فقط عدد بنویسید — اسلش خودکار می‌آید (مثال: ۱۴۰۵۰۷۱۳)'
      : 'Type digits only — slashes appear automatically (e.g. 14050713)';
  } else {
    dueGreg.classList.remove('hidden');
    dueJalali.classList.add('hidden');
    dueHint.classList.add('hidden');
    dueGreg.value = isoValue || '';
  }
}

function getDueValueFromInputs() {
  if (settings.calendar === 'jalali') {
    return jalaliStrToIso(document.getElementById('card-due-jalali').value);
  }
  return document.getElementById('card-due').value;
}

function bindJalaliDateInput() {
  const dueJalali = document.getElementById('card-due-jalali');
  if (!dueJalali || dueJalali.dataset.bound) return;
  dueJalali.dataset.bound = '1';
  dueJalali.addEventListener('input', e => {
    const formatted = formatJalaliTyping(e.target.value);
    e.target.value = formatted;
  });
  // Allow paste of continuous digits
  dueJalali.addEventListener('paste', e => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text');
    e.target.value = formatJalaliTyping(text);
  });
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2200);
}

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
function exportData() {
  const blob = new Blob([JSON.stringify({ state, settings }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kanban-parsa-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast(t('toastExported'));
}

function importData(file) {
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const data = JSON.parse(e.target.result);
      if (data.state) state = data.state;
      if (data.settings) settings = { ...settings, ...data.settings };
      saveState();
      saveSettings();
      applyThemeAndMode();
      applyLanguage(settings.lang);
      render();
      showToast(t('toastImported'));
    } catch {
      alert('Invalid file');
    }
  };
  reader.readAsText(file);
}

function resetData() {
  if (!confirm(t('confirmReset'))) return;
  localStorage.removeItem(STORAGE_KEY);
  initDefaultBoard();
  render();
  showToast(t('toastReset'));
}

// ---------- Sounds (Web Audio – 5 pleasant built-in chimes) ----------
function playChime(id) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const now = ctx.currentTime;

    const tones = {
      chime1: [{ f: 523.25, d: 0.15 }, { f: 659.25, d: 0.15 }, { f: 783.99, d: 0.35 }],
      chime2: [{ f: 392.00, d: 0.12 }, { f: 523.25, d: 0.12 }, { f: 659.25, d: 0.30 }],
      chime3: [{ f: 880.00, d: 0.08 }, { f: 1046.5, d: 0.20 }],
      chime4: [{ f: 349.23, d: 0.20 }, { f: 440.00, d: 0.20 }, { f: 523.25, d: 0.40 }],
      chime5: [{ f: 587.33, d: 0.10 }, { f: 740.00, d: 0.10 }, { f: 880.00, d: 0.25 }]
    };

    // Custom sound from settings
    if (settings.customSounds && settings.customSounds[id]) {
      const audio = new Audio(settings.customSounds[id].dataUrl);
      audio.volume = 0.7;
      audio.play().catch(() => {});
      return;
    }

    const seq = tones[id] || tones.chime1;
    let t = now;
    seq.forEach(note => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = note.f;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + note.d);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + note.d + 0.05);
      t += note.d * 0.85;
    });
  } catch (e) {
    console.warn('Sound play failed', e);
  }
}

// ---------- Notifications ----------
function updateNotifStatusUI() {
  const el = document.getElementById('notif-status');
  if (!el || !('Notification' in window)) {
    if (el) el.textContent = 'Notifications not supported';
    return;
  }
  const p = Notification.permission;
  if (p === 'granted') el.textContent = t('notifGranted');
  else if (p === 'denied') el.textContent = t('notifDenied');
  else el.textContent = t('notifDefault');
}

async function requestNotificationPermission() {
  if (!('Notification' in window)) {
    alert('مرورگر شما از اعلان پشتیبانی نمی‌کند');
    return;
  }
  const result = await Notification.requestPermission();
  updateNotifStatusUI();
  if (result === 'granted') {
    showToast(t('notifGranted'));
  }
}

function showSystemNotification(title, body, soundId) {
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, {
        body: body || '',
        icon: './icon-192.png',
        badge: './icon-192.png',
        tag: 'kanban-parsa-remind',
        requireInteraction: true
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch (e) {
      console.warn(e);
    }
  }
  if (soundId) playChime(soundId);
  showToast(title);
}

function testNotification() {
  showSystemNotification(
    t('appName'),
    t('toastRemind') || 'Test reminder',
    document.getElementById('card-sound')?.value || 'chime1'
  );
}

// ---------- Reminder engine ----------
function cardDueTimestamp(card) {
  if (!card.due) return null;
  const time = card.dueTime || '09:00';
  const [hh, mm] = time.split(':').map(Number);
  const d = new Date(card.due + 'T00:00:00');
  d.setHours(hh || 0, mm || 0, 0, 0);
  return d.getTime();
}

function checkReminders() {
  const now = Date.now();
  state.columns.forEach(col => {
    col.cards.forEach(card => {
      if (!card.remind || !card.due) return;
      const ts = cardDueTimestamp(card);
      if (!ts) return;
      // Fire if due time has passed but not more than 2 hours ago (avoid old spam)
      if (now >= ts && now - ts < 2 * 60 * 60 * 1000) {
        const key = `${card.id}-${card.due}-${card.dueTime || '09:00'}`;
        if (notifiedKeys.has(key)) return;
        notifiedKeys.add(key);
        showSystemNotification(
          card.title,
          t('toastRemind'),
          card.sound || 'chime1'
        );
      }
    });
  });
}

function startReminderLoop() {
  if (reminderTimer) clearInterval(reminderTimer);
  checkReminders();
  reminderTimer = setInterval(checkReminders, 30000); // every 30s
}

function refreshSoundSelect() {
  const sel = document.getElementById('card-sound');
  if (!sel) return;
  // Keep built-in options, append custom
  const builtins = ['chime1', 'chime2', 'chime3', 'chime4', 'chime5'];
  // Remove previous custom options
  [...sel.options].forEach(opt => {
    if (!builtins.includes(opt.value)) opt.remove();
  });
  Object.entries(settings.customSounds || {}).forEach(([id, info]) => {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = info.name || id;
    sel.appendChild(opt);
  });
}

function handleCustomSoundUpload(file) {
  if (!file || !file.type.startsWith('audio/')) {
    alert('لطفاً یک فایل صوتی انتخاب کنید');
    return;
  }
  if (file.size > 400 * 1024) {
    alert('حجم فایل باید کمتر از ۴۰۰ کیلوبایت باشد');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const id = 'custom_' + Date.now();
    settings.customSounds = settings.customSounds || {};
    settings.customSounds[id] = { name: file.name.replace(/\.[^.]+$/, ''), dataUrl: reader.result };
    saveSettings();
    refreshSoundSelect();
    document.getElementById('card-sound').value = id;
    showToast('صدای سفارشی اضافه شد');
    playChime(id);
  };
  reader.readAsDataURL(file);
}

// ---------- Events ----------
function bindEvents() {
  document.getElementById('btn-add-column').addEventListener('click', addColumn);
  document.getElementById('btn-settings').addEventListener('click', () => {
    const panel = document.getElementById('settings-panel');
    const btn = document.getElementById('btn-settings');
    panel.classList.remove('hidden');
    btn.classList.add('active');
    document.getElementById('app').classList.add('panel-open');
  });
  document.getElementById('btn-close-settings').addEventListener('click', () => {
    document.getElementById('settings-panel').classList.add('hidden');
    document.getElementById('btn-settings').classList.remove('active');
    document.getElementById('app').classList.remove('panel-open');
  });

  document.getElementById('btn-search').addEventListener('click', () => {
    const bar = document.getElementById('search-bar');
    bar.classList.toggle('hidden');
    if (!bar.classList.contains('hidden')) {
      document.getElementById('search-input').focus();
    } else {
      searchQuery = '';
      document.getElementById('search-input').value = '';
      render();
    }
  });
  document.getElementById('btn-close-search').addEventListener('click', () => {
    document.getElementById('search-bar').classList.add('hidden');
    searchQuery = '';
    document.getElementById('search-input').value = '';
    render();
  });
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

  document.getElementById('btn-add-checkitem').addEventListener('click', () => {
    checklistItems.push({ text: '', done: false });
    renderChecklist();
  });

  document.querySelectorAll('.label-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const label = chip.dataset.label;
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
      settings.lang = btn.dataset.lang;
      saveSettings();
      applyLanguage(settings.lang);
      render();
    });
  });

  document.getElementById('btn-theme-toggle')?.addEventListener('click', toggleDayNight);

  document.querySelectorAll('.theme-swatch').forEach(btn => {
    btn.addEventListener('click', () => {
      settings.theme = btn.dataset.theme;
      saveSettings();
      applyThemeAndMode();
    });
  });

  document.querySelectorAll('.cal-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      settings.calendar = btn.dataset.cal;
      saveSettings();
      render();
    });
  });

  document.getElementById('btn-export').addEventListener('click', exportData);
  document.getElementById('btn-import').addEventListener('click', () => {
    document.getElementById('import-file').click();
  });
  document.getElementById('import-file').addEventListener('change', e => {
    if (e.target.files[0]) importData(e.target.files[0]);
  });
  document.getElementById('btn-reset').addEventListener('click', resetData);

  // Notifications
  document.getElementById('btn-request-notif')?.addEventListener('click', requestNotificationPermission);
  document.getElementById('btn-test-notif')?.addEventListener('click', testNotification);
  document.getElementById('btn-preview-sound')?.addEventListener('click', () => {
    playChime(document.getElementById('card-sound').value || 'chime1');
  });
  document.getElementById('btn-add-custom-sound')?.addEventListener('click', () => {
    document.getElementById('custom-sound-file').click();
  });
  document.getElementById('custom-sound-file')?.addEventListener('change', e => {
    if (e.target.files[0]) handleCustomSoundUpload(e.target.files[0]);
    e.target.value = '';
  });
}

// ---------- Init ----------
function init() {
  loadAll();
  applyLanguage(settings.lang || 'fa');
  applyThemeAndMode();
  watchSystemTheme();
  bindEvents();
  bindJalaliDateInput();
  render();
  updateNotifStatusUI();
  refreshSoundSelect();
  startReminderLoop();

  // Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', init);
