// ===== Kanban Parsa v3 - Main Logic =====

const STORAGE_KEY = 'kanban-parsa-v2-data'; // keep same key so previous data is preserved
const SETTINGS_KEY = 'kanban-parsa-v2-settings';

let state = { columns: [], nextId: 1 };
let settings = {
  lang: 'fa',
  mode: 'system',      // light | dark | system
  theme: 'mono',       // mono | ocean | forest | sunset | lavender | slate
  calendar: 'jalali'
};

let editingCard = null; // { columnId, cardId }
let selectedLabels = [];
let checklistItems = [];
let dragData = null;
let searchQuery = '';

// ---------- Persistence ----------
function loadAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) state = JSON.parse(raw);
    else initDefaultBoard();

    const sRaw = localStorage.getItem(SETTINGS_KEY);
    if (sRaw) settings = { ...settings, ...JSON.parse(sRaw) };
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
        title: 'برای انجام / To Do',
        cards: [
          { id: 1, title: 'طراحی رابط کاربری', desc: 'طراحی صفحات اصلی', priority: 'high', due: '', labels: ['blue'], checklist: [] },
          { id: 2, title: 'تنظیم پروژه', desc: '', priority: 'medium', due: '', labels: [], checklist: [] }
        ]
      },
      {
        id: 2,
        title: 'در حال انجام / Doing',
        cards: [
          { id: 3, title: 'پیاده‌سازی درگ‌اند‌دراپ', desc: 'جابجایی کارت‌ها', priority: 'high', due: '', labels: ['green'], checklist: [{ text: 'رویدادها', done: true }, { text: 'استایل', done: false }] }
        ]
      },
      {
        id: 3,
        title: 'انجام شده / Done',
        cards: [
          { id: 4, title: 'تحقیق درباره کانبان', desc: '', priority: 'low', due: '', labels: [], checklist: [] }
        ]
      }
    ],
    nextId: 5
  };
  saveState();
}

// ---------- Theme & Mode ----------
function applyThemeAndMode() {
  document.documentElement.setAttribute('data-theme', settings.theme);

  let mode = settings.mode;
  if (mode === 'system') {
    mode = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-mode', mode);

  // Update UI buttons
  document.querySelectorAll('.mode-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === settings.mode);
  });
  document.querySelectorAll('.theme-swatch').forEach(b => {
    b.classList.toggle('active', b.dataset.theme === settings.theme);
  });
  document.querySelectorAll('.cal-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.cal === settings.calendar);
  });
}

function watchSystemTheme() {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (settings.mode === 'system') applyThemeAndMode();
  });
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
    colEl.className = 'column';
    colEl.dataset.columnId = col.id;

    const filteredCards = q
      ? col.cards.filter(c =>
          c.title.toLowerCase().includes(q) ||
          (c.desc || '').toLowerCase().includes(q)
        )
      : col.cards;

    colEl.innerHTML = `
      <div class="column-header">
        <input class="column-title" value="${escapeHtml(col.title)}" data-column-id="${col.id}" />
        <span class="column-count">${filteredCards.length}</span>
        <button class="btn-icon btn-delete-col" data-column-id="${col.id}" title="Delete">🗑️</button>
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

  // Events
  board.querySelectorAll('.column-title').forEach(input => {
    input.addEventListener('change', e => {
      const id = +e.target.dataset.columnId;
      const col = state.columns.find(c => c.id === id);
      if (col) {
        col.title = e.target.value.trim() || t('columnDefault');
        saveState();
      }
    });
  });

  board.querySelectorAll('.btn-delete-col').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = +btn.dataset.columnId;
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

  el.innerHTML = `
    ${labelsHtml ? `<div class="card-labels">${labelsHtml}</div>` : ''}
    <div class="card-title">${escapeHtml(card.title)}</div>
    ${card.desc ? `<div class="card-desc">${escapeHtml(card.desc)}</div>` : ''}
    <div class="card-meta">
      ${dueText ? `<span>📅 ${dueText}</span>` : ''}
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
  const dueInput = document.getElementById('card-due');
  const deleteBtn = document.getElementById('btn-delete-card');

  if (cardId) {
    const col = state.columns.find(c => c.id === columnId);
    const card = col?.cards.find(c => c.id === cardId);
    if (!card) return;

    titleEl.textContent = t('editCard');
    titleInput.value = card.title;
    descInput.value = card.desc || '';
    prioritySelect.value = card.priority || 'medium';
    dueInput.value = card.due || '';
    selectedLabels = [...(card.labels || [])];
    checklistItems = (card.checklist || []).map(i => ({ ...i }));
    deleteBtn.classList.remove('hidden');
  } else {
    titleEl.textContent = t('newCard');
    titleInput.value = '';
    descInput.value = '';
    prioritySelect.value = 'medium';
    dueInput.value = '';
    selectedLabels = [];
    checklistItems = [];
    deleteBtn.classList.add('hidden');
  }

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
  const due = document.getElementById('card-due').value;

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

// ---------- Events ----------
function bindEvents() {
  document.getElementById('btn-add-column').addEventListener('click', addColumn);
  document.getElementById('btn-settings').addEventListener('click', () => {
    const panel = document.getElementById('settings-panel');
    const btn = document.getElementById('btn-settings');
    panel.classList.remove('hidden');
    btn.classList.add('active');
  });
  document.getElementById('btn-close-settings').addEventListener('click', () => {
    document.getElementById('settings-panel').classList.add('hidden');
    document.getElementById('btn-settings').classList.remove('active');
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

  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      settings.mode = btn.dataset.mode;
      saveSettings();
      applyThemeAndMode();
    });
  });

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
}

// ---------- Init ----------
function init() {
  loadAll();
  applyLanguage(settings.lang || 'fa');
  applyThemeAndMode();
  watchSystemTheme();
  bindEvents();
  render();

  // Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', init);
