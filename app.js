// ===== Kanban Parsa v13 - Main Logic =====

const {
  escapeHtml, toFaDigits, toEnDigits,
  isValidIsoDate, isoToJalaliStr, formatJalaliTyping, jalaliStrToIso, normalizeTime,
  sanitizeState, sanitizeSettings, parseBackup,
  cardDueTimestamp, evaluateReminder, reminderKey,
  LABELS, PRIORITIES, THEMES, MODES, CALENDARS, LANGS, BUILTIN_SOUNDS,
  DEFAULT_SETTINGS, MAX_CUSTOM_SOUND_BYTES, REMINDER_GRACE_MS, SAFE_ID_RE,
  SYNC_SCHEMA_VERSION, TOMBSTONE_TTL_MS, makeUid, activeColumns, activeCards,
  createCard, createColumn, mergeStates, statesEqual, pruneTombstones, LIMITS
} = window.KanbanLogic;

const STORAGE_KEY = 'kanban-parsa-v2-data'; // keep same keys so previous data is preserved
const SETTINGS_KEY = 'kanban-parsa-v2-settings';
const NOTIFIED_KEY = 'kanban-parsa-v2-notified';
const LANG_KEY = 'parsa-lang';
const SOUND_DB_NAME = 'kanban-sounds-v1';
const SOUND_STORE = 'sounds';
const APP_VERSION = '13';
const AUTOBACKUP_PREFIX = 'kanban-v13-autobackup-';
const LEGACY_AUTOBACKUP_PREFIXES = ['kanban-v12-autobackup-', 'kanban-v11-autobackup-', 'kanban-v10-autobackup-'];
const AUTOBACKUP_PREFIXES = [AUTOBACKUP_PREFIX, ...LEGACY_AUTOBACKUP_PREFIXES];
const MAX_AUTOBACKUPS = 7;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_CORRUPT_BACKUP_CHARS = 200 * 1000;
const OWN_STORAGE_PREFIXES = ['kanban-v13-', 'kanban-v12-', 'kanban-v11-', 'kanban-v10-', 'kanban-parsa-v2-', 'parsa-lang'];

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
let lastTs = 0;
let searchTimer = null;
let pendingPointerDrag = null;
let toastActionHandler = null;
let modalDirty = false;
let lastDeletedColumn = null;

// ---------- Monotonic timestamps (safe even if the device clock jumps back) ----------
function nowTs() {
  const t = Math.max(Date.now(), lastTs + 1);
  lastTs = t;
  return t;
}
function touch(item) {
  if (item) item.updatedAt = nowTs();
}

// ---------- Persistence ----------
function backupCorruptedRaw(raw) {
  try {
    // Keep a single, size-capped copy of the broken data so storage is not exhausted.
    const keys = Object.keys(localStorage).filter(k => k.indexOf(STORAGE_KEY + '-corrupt-') === 0).sort();
    keys.slice(0, -1).forEach(k => { try { localStorage.removeItem(k); } catch (_) {} });
    localStorage.setItem(STORAGE_KEY + '-corrupt-latest', String(raw).slice(0, MAX_CORRUPT_BACKUP_CHARS));
  } catch (e) {
    console.warn('Could not back up corrupted data', e);
  }
}

function listAutoBackups() {
  // Newest first; previous versions' backups (v11/v10) are still listed so old work can be restored after upgrading.
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const p = AUTOBACKUP_PREFIXES.find(x => k.indexOf(x) === 0);
      if (!p) continue;
      out.push({ key: k, date: k.slice(p.length), rank: AUTOBACKUP_PREFIXES.indexOf(p) });
    }
  } catch (e) { /* ignore */ }
  out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.rank - b.rank));
  return out.map(o => o.key);
}

function rotateAutoBackups() {
  try {
    const keys = listAutoBackups();
    keys.slice(MAX_AUTOBACKUPS).forEach(k => localStorage.removeItem(k));
  } catch (e) { /* ignore */ }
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

function saveState(opts) {
  const options = opts || {};
  // If a write fails we show an error toast and return false each time; a later success (storage freed) recovers.
  try {
    const payload = JSON.stringify(state);
    // Keep one automatic pre-change snapshot per day (at most MAX_AUTOBACKUPS files, about 7 days).
    // A failed snapshot (quota) must never block saving the user's real data.
    if (!options.skipBackup) {
      try {
        const previous = localStorage.getItem(STORAGE_KEY);
        const dayKey = `${AUTOBACKUP_PREFIX}${new Date().toISOString().slice(0, 10)}`;
        if (previous && !localStorage.getItem(dayKey) && previous !== payload) {
          localStorage.setItem(dayKey, previous);
        }
        rotateAutoBackups(); // always enforce the cap, even when today's snapshot already exists
      } catch (backupErr) {
        console.warn('Auto backup skipped: storage is full or unavailable');
      }
    }
    // Verify the write (storage can silently fail in private mode / when full).
    try {
      localStorage.setItem(STORAGE_KEY, payload);
      if (localStorage.getItem(STORAGE_KEY) !== payload) throw new Error('storage verification failed');
    } catch (writeErr) {
      // Storage is tight (common on phones). Automatic snapshots are not the user's live board:
      // drop them to make room and try the real save once more before reporting a failure.
      try {
        listAutoBackups().forEach(k => localStorage.removeItem(k));
        localStorage.setItem(STORAGE_KEY, payload);
        if (localStorage.getItem(STORAGE_KEY) !== payload) throw writeErr;
      } catch (retryErr) { throw retryErr; }
    }
    saveState.failed = false;
    window.dispatchEvent(new CustomEvent('kanban-state-saved'));
    return true;
  } catch (e) {
    console.error('saveState failed', e);
    saveState.failed = true;
    showToast(t('toastSaveFailed'));
    return false;
  }
}
saveState.failed = false;

function saveSettings() {
  try {
    const payload = JSON.stringify(settings);
    localStorage.setItem(SETTINGS_KEY, payload);
    if (localStorage.getItem(SETTINGS_KEY) !== payload) throw new Error('storage verification failed');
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

function initDefaultBoard(skipBackup) {
  const t0 = nowTs();
  const mk = (title, extra) => createCard({ title, createdAt: t0, order: t0, updatedAt: t0, ...extra });
  state = {
    schemaVersion: SYNC_SCHEMA_VERSION,
    columns: [
      {
        id: 1, uid: 'locked_todo', key: 'todo', stage: 1, locked: true, title: '',
        createdAt: t0, order: 0, updatedAt: t0,
        cards: [
          mk('طراحی رابط کاربری', { desc: 'طراحی صفحات اصلی', priority: 'high', labels: ['blue'] }),
          mk('تنظیم پروژه', { labels: [] })
        ]
      },
      {
        id: 2, uid: 'locked_doing', key: 'doing', stage: 2, locked: true, title: '',
        createdAt: t0, order: 0, updatedAt: t0,
        cards: [
          mk('پیاده‌سازی درگ‌اند‌دراپ', { desc: 'جابجایی کارت‌ها', priority: 'high', labels: ['green'], checklist: [{ text: 'رویدادها', done: true }, { text: 'استایل', done: false }] })
        ]
      },
      {
        id: 3, uid: 'locked_done', key: 'done', stage: 3, locked: true, title: '',
        createdAt: t0, order: 0, updatedAt: t0,
        cards: [
          mk('تحقیق درباره کانبان', { priority: 'low', labels: [] })
        ]
      }
    ],
    nextId: 5
  };
  state.columns.forEach((c, ci) => {
    c.cards.forEach((card, i) => { card.id = ci === 0 ? i + 1 : (ci === 1 ? 3 : 4); card.order = t0 + i + 1; });
  });
  state.nextId = 5;
  saveState({ skipBackup: skipBackup !== false, force: true });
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

/** Counts and numbers shown to the user: Persian digits in fa, Latin digits in en. */
function fmtNum(n) {
  return settings.lang === 'en' ? String(n) : toFaDigits(String(n));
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

  const visibleCols = activeColumns(state);
  if (visibleCols.length === 0) {
    board.innerHTML = `
      <div class="empty-board">
        <h2>${escapeHtml(t('emptyBoard'))}</h2>
        <p>${escapeHtml(t('emptyBoardHint'))}</p>
      </div>`;
    return;
  }

  const q = searchQuery.trim().toLowerCase();

  visibleCols.forEach(col => {
    const colEl = document.createElement('div');
    const stage = getColumnStage(col);
    const safeKey = (typeof col.key === 'string' && /^[a-z0-9_-]{1,32}$/.test(col.key)) ? col.key : '';
    const colorClass = safeKey ? ` column-${safeKey}` : '';
    const numericColId = Number(col.id) || 0;
    colEl.className = 'column' + (col.locked ? ' column-locked' : '') + colorClass;
    colEl.dataset.columnId = numericColId;

    const cards = activeCards(col);
    const filteredCards = q
      ? cards.filter(c =>
          String(c.title || '').toLowerCase().includes(q) ||
          String(c.desc || '').toLowerCase().includes(q)
        )
      : cards;

    const title = getColumnTitle(col);
    const titleHtml = col.locked
      ? `<span class="column-title column-title-locked">${escapeHtml(title)}</span>`
      : `<input class="column-title" value="${escapeHtml(title)}" placeholder="${escapeHtml(t('columnTitlePlaceholder'))}" maxlength="${LIMITS.columnTitle}" data-column-id="${numericColId}" aria-label="${escapeHtml(t('columnTitleAria'))}" />`;
    const deleteBtn = col.locked
      ? ''
      : `<button type="button" class="btn-icon btn-delete-col" data-column-id="${numericColId}" title="${escapeHtml(t('deleteColumn'))}" aria-label="${escapeHtml(t('deleteColumn'))}">🗑️</button>`;
    // Stage number (1,2,3) for main columns + card count
    const stageBadge = stage
      ? `<span class="column-stage" title="${escapeHtml(t('stage') + ' ' + fmtNum(stage))}">${escapeHtml(fmtNum(stage))}</span>`
      : '';
    const countBadge = `<span class="column-count">${escapeHtml(fmtNum(filteredCards.length))}</span>`;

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

  if (q && board.querySelectorAll('.card').length === 0) {
    const empty = document.createElement('div');
    empty.className = 'search-empty';
    empty.setAttribute('role', 'status');
    empty.textContent = t('searchNoResults');
    board.appendChild(empty);
  }

  // Events – only editable (non-locked) titles
  board.querySelectorAll('input.column-title').forEach(input => {
    input.addEventListener('change', e => {
      const id = +e.target.dataset.columnId;
      const col = state.columns.find(c => c.id === id);
      if (col && !col.locked) {
        col.title = e.target.value.trim() || t('columnDefault');
        e.target.value = col.title;
        col.updatedAt = nowTs();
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
        // Keep an exact copy so a mistaken delete can be undone, including its cards.
        lastDeletedColumn = { uid: col.uid, col: JSON.parse(JSON.stringify(col)) };
        // Mark as deleted (tombstone) so other devices also remove it when syncing.
        col.deleted = true;
        col.updatedAt = nowTs();
        col.cards = [];
        if (saveState()) {
          render();
          showToastAction(t('toastDeleted'), t('undo'), undoDeleteColumn);
        } else {
          Object.assign(col, lastDeletedColumn.col);
          delete col.deleted;
          render();
        }
      }
    });
  });

  board.querySelectorAll('.btn-add-card').forEach(btn => {
    btn.addEventListener('click', () => openCardModal(+btn.dataset.columnId));
  });
}

function undoDeleteColumn() {
  const snap = lastDeletedColumn;
  lastDeletedColumn = null;
  if (!snap) return;
  const col = state.columns.find(c => c.uid === snap.uid);
  if (!col) return;
  Object.assign(col, snap.col);
  delete col.deleted;
  col.updatedAt = nowTs();
  if (saveState()) {
    render();
    showToast(t('toastRestored'));
  }
}

// Replacement for lines 445..594 (createCardElement body) — delegated events, zero per-card listeners.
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
    ? `<span class="checklist-progress">${escapeHtml(fmtNum(checkDone))}/${escapeHtml(fmtNum(checkTotal))}</span>`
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
  return el;
}

// ---------- Delegated card events (v13) ----------
// One set of listeners on #board instead of ~9 per card: with 200 cards this drops ~1800 listeners to a handful,
// so rebuilding the board (search, drop, remote merge) is much cheaper and long boards scroll smoothly.
let pressTimer = null;
let pressStart = null;
let pressCleanup = null;

function cardInfoFromEvent(e) {
  const target = e.target instanceof Element ? e.target : null;
  const cardEl = target && target.closest ? target.closest('#board .card') : null;
  if (!cardEl || !cardEl.dataset) return null;
  const columnId = Number(cardEl.dataset.columnId) || 0;
  const cardId = Number(cardEl.dataset.cardId) || 0;
  if (!columnId || !cardId) return null;
  return { cardEl, columnId, cardId };
}

function detachPressListeners() {
  if (pressCleanup) { pressCleanup(); pressCleanup = null; }
}

function cancelPress() {
  if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
  pressStart = null;
  detachPressListeners();
}

/** Pointer move/up/cancel listeners exist only while a finger is on a card (never idle on the board). */
function bindPressListeners() {
  const onMove = e => {
    if (!pressStart && !pendingPointerDrag) return;
    if (!pendingPointerDrag) {
      /* long-press still pending: any real movement means the user is scrolling, not dragging */
      if (Math.abs(e.clientX - pressStart.startX) > 10 || Math.abs(e.clientY - pressStart.startY) > 10) cancelPress();
      return;
    }
    const d = pendingPointerDrag;
    if (!d.active) return;
    if (Math.abs(e.clientX - d.startX) > 6 || Math.abs(e.clientY - d.startY) > 6) d.moved = true;
    try { e.preventDefault(); } catch (_) {}
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const colEl = under && under.closest ? under.closest('.column') : null;
    document.querySelectorAll('.column.drag-over').forEach(c => { if (c !== colEl) c.classList.remove('drag-over'); });
    if (colEl) colEl.classList.add('drag-over');
    if (d.lastCol !== colEl) d.lastCol = colEl;
  };
  const onEnd = e => {
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    pressStart = null;
    finishPointerDrag(e);
    detachPressListeners();
  };
  document.addEventListener('pointermove', onMove, { passive: false });
  document.addEventListener('pointerup', onEnd);
  document.addEventListener('pointercancel', onEnd);
  pressCleanup = () => {
    document.removeEventListener('pointermove', onMove, { passive: false });
    document.removeEventListener('pointerup', onEnd);
    document.removeEventListener('pointercancel', onEnd);
  };
}

function finishPointerDrag(e) {
  if (!pendingPointerDrag) return;
  const d = pendingPointerDrag;
  pendingPointerDrag = null;
  d.el.classList.remove('dragging-source');
  document.querySelectorAll('.column.drag-over').forEach(c => c.classList.remove('drag-over'));
  if (!d.active) return;
  suppressClickUntil = Date.now() + 500;
  if (e && e.type === 'pointercancel') return;
  const under = e ? document.elementFromPoint(e.clientX, e.clientY) : null;
  const colEl = (under && under.closest ? under.closest('.column') : null) || d.lastCol;
  if (colEl && colEl.dataset.columnId) {
    const toId = +colEl.dataset.columnId;
    if (toId && toId !== d.fromColumnId) {
      dragData = { cardId: d.cardId, fromColumnId: d.fromColumnId };
      handleDrop(toId);
      dragData = null;
      return;
    }
  }
  if (d.moved) showToast(t('dragCancelled'));
}

function bindBoardCardEvents() {
  const board = document.getElementById('board');
  if (!board || board.dataset.cardEventsBound) return;
  board.dataset.cardEventsBound = '1';

  board.addEventListener('click', e => {
    const info = cardInfoFromEvent(e);
    if (!info) return;
    if (suppressClickUntil && Date.now() < suppressClickUntil) return;
    openCardModal(info.columnId, info.cardId);
  });

  board.addEventListener('contextmenu', e => {
    const info = cardInfoFromEvent(e);
    if (!info) return;
    e.preventDefault();
    if (suppressClickUntil && Date.now() < suppressClickUntil) return;
    openCardModal(info.columnId, info.cardId);
  });

  board.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const info = cardInfoFromEvent(e);
    if (!info || info.cardEl !== e.target) return;
    e.preventDefault();
    openCardModal(info.columnId, info.cardId);
  });

  // Mouse drag (HTML5 DnD)
  board.addEventListener('dragstart', e => {
    const info = cardInfoFromEvent(e);
    if (!info) return;
    if (pendingPointerDrag && pendingPointerDrag.moved) { e.preventDefault(); return; }
    dragData = { cardId: info.cardId, fromColumnId: info.columnId };
    info.cardEl.classList.add('dragging');
    try {
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(info.cardId));
      }
    } catch (err) { /* ignore */ }
  });
  board.addEventListener('dragend', e => {
    const info = cardInfoFromEvent(e);
    if (info) info.cardEl.classList.remove('dragging');
    dragData = null;
  });

  // Touch / pen drag (Pointer Events): on phones HTML5 drag & drop does not fire.
  board.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse') return;
    const info = cardInfoFromEvent(e);
    if (!info) return;
    if (e.target && e.target.closest && e.target.closest('button, input, textarea, select')) return;
    cancelPress();
    pressStart = { startX: e.clientX, startY: e.clientY };
    pressTimer = setTimeout(() => {
      pressTimer = null;
      const start = pressStart;
      pressStart = null;
      if (!start) return;
      pendingPointerDrag = { cardId: info.cardId, fromColumnId: info.columnId, moved: false, el: info.cardEl, startX: start.startX, startY: start.startY, active: true };
      info.cardEl.classList.add('dragging-source');
      if (navigator.vibrate) { try { navigator.vibrate(15); } catch (_) {} }
      showToast(t('dragHint'));
    }, 350);
    bindPressListeners();
  });
}

function handleDrop(toColumnId) {
  if (!dragData) return;
  const { cardId, fromColumnId } = dragData;
  if (fromColumnId === toColumnId) return;

  const fromCol = activeColumns(state).find(c => c.id === fromColumnId);
  const toCol = activeColumns(state).find(c => c.id === toColumnId);
  if (!fromCol || !toCol) return;

  const idx = fromCol.cards.findIndex(c => c.id === cardId && !c.deleted);
  if (idx === -1) return;
  if (activeCardCount(toCol) >= LIMITS.cardsPerColumn) { showToast(t('columnFull')); return; }

  const [card] = fromCol.cards.splice(idx, 1);
  card.updatedAt = nowTs();
  card.movedAt = card.updatedAt; // recorded separately so concurrent edits are not lost during merge
  card.order = card.updatedAt;
  toCol.cards.push(card);
  saveState();
  render();
}
let suppressClickUntil = 0;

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

function populateMoveSelect(_unused, columnId, cardId) {
  const sel = document.getElementById('card-column');
  if (!sel) return;
  sel.innerHTML = '';
  activeColumns(state).forEach(col => {
    const opt = document.createElement('option');
    opt.value = col.id;
    opt.textContent = getColumnTitle(col);
    sel.appendChild(opt);
  });
  const wrap = document.getElementById('card-column-wrap');
  if (wrap) wrap.classList.toggle('hidden', !cardId);
  if (columnId) sel.value = String(columnId);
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

  populateMoveSelect(prioritySelect.dataset.moveInit ? null : null, columnId, cardId);
  if (cardId) {
    const col = activeColumns(state).find(c => c.id === columnId);
    const card = col && col.cards.find(c => c.id === cardId && !c.deleted);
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
  modalDirty = false;
  modal.classList.remove('hidden');
  titleInput.focus();
}

function closeModal(force) {
  const modal = document.getElementById('modal-overlay');
  if (!modal || modal.classList.contains('hidden')) return false;
  // Closing a card with unsaved edits (Esc, overlay click, ✕) asks first; save/delete pass force=true.
  if (!force && modalDirty && !confirm(t('confirmDiscard'))) return false;
  modal.classList.add('hidden');
  modalDirty = false;
  editingCard = null;
  if (lastFocusedBeforeModal && document.contains(lastFocusedBeforeModal) && typeof lastFocusedBeforeModal.focus === 'function') {
    try { lastFocusedBeforeModal.focus(); } catch (e) { /* ignore */ }
  }
  lastFocusedBeforeModal = null;
  return true;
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
      <input type="text" value="${escapeHtml(item.text)}" maxlength="${LIMITS.checklistItem}" data-idx="${idx}" aria-label="${escapeHtml(t('checklistItemAria'))}" />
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

  const moveSelEarly = document.getElementById('card-column');
  const wantedTargetId = moveSelEarly && moveSelEarly.value ? Number(moveSelEarly.value) : col.id;
  if (editingCard.cardId) {
    const current = col.cards.find(c => c.id === editingCard.cardId && !c.deleted);
    if (!current) return;
    if (wantedTargetId && wantedTargetId !== col.id) {
      const targetCol = activeColumns(state).find(c => c.id === wantedTargetId);
      if (targetCol && activeCardCount(targetCol) >= LIMITS.cardsPerColumn) { showToast(t('columnFull')); return; }
    }
  } else if (activeCardCount(col) >= LIMITS.cardsPerColumn) {
    // Adding beyond the cap would be cut off by sanitizeState on the next load (silent data loss).
    showToast(t('columnFull'));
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
    const card = col.cards.find(c => c.id === editingCard.cardId && !c.deleted);
    if (!card) return;
    card.title = title;
    card.desc = desc;
    card.priority = priority;
    card.due = due;
    card.dueTime = dueTime;
    card.remind = remind;
    card.sound = sound;
    card.labels = [...selectedLabels];
    card.checklist = cleanChecklist;
    touch(card);
    // Moving to another column from inside the card window (keyboard / touch friendly alternative to drag)
    const moveSel = document.getElementById('card-column');
    const targetId = moveSel && moveSel.value ? Number(moveSel.value) : col.id;
    if (targetId && targetId !== col.id) {
      const targetCol = activeColumns(state).find(c => c.id === targetId);
      if (targetCol) {
        col.cards = col.cards.filter(c => c !== card);
        card.movedAt = card.updatedAt;
        card.order = card.updatedAt;
        targetCol.cards.push(card);
      }
    }
  } else {
    const stamp = nowTs();
    const card = createCard({
      id: state.nextId++, uid: makeUid('c_'), title, desc, priority, due, dueTime, remind, sound,
      labels: [...selectedLabels], checklist: cleanChecklist, createdAt: stamp, order: stamp, updatedAt: stamp
    });
    col.cards.push(card);
  }

  const saved = saveState();
  if (!saved) return; // saveState showed the error toast; the modal stays open so the user keeps their text
  showToast(t('toastSaved'));
  closeModal(true);
  render();
  checkReminders(); // a newly saved card might already be due
}

let lastDeletedCard = null;

function deleteCard() {
  if (!editingCard || !editingCard.cardId) return;
  const col = activeColumns(state).find(c => c.id === editingCard.columnId);
  if (!col) return;
  const card = col.cards.find(c => c.id === editingCard.cardId && !c.deleted);
  if (!card) return;
  if (!confirm(t('confirmDeleteCard'))) return;
  // Tombstone: keeps the deletion so it reaches other devices, but allows "undo".
  lastDeletedCard = { columnUid: col.uid, card: JSON.parse(JSON.stringify(card)) };
  card.deleted = true;
  card.title = '';
  card.desc = '';
  card.checklist = [];
  card.labels = [];
  card.due = '';
  card.remind = false;
  touch(card);
  closeModal(true);
  if (saveState()) {
    render();
    showToastAction(t('toastDeleted'), t('undo'), undoDeleteCard);
  } else {
    // Saving failed: put the card back exactly as it was instead of leaving a half-deleted card on screen.
    Object.assign(card, lastDeletedCard.card);
    lastDeletedCard = null;
    render();
  }
}

function undoDeleteCard() {
  const snap = lastDeletedCard;
  lastDeletedCard = null;
  if (!snap) return;
  const col = activeColumns(state).find(c => c.uid === snap.columnUid);
  if (!col) return;
  const existing = col.cards.find(c => c.uid === snap.card.uid);
  const wasExisting = !!existing;
  if (existing) {
    Object.assign(existing, snap.card, { deleted: undefined, updatedAt: nowTs() });
    delete existing.deleted;
  } else {
    col.cards.push({ ...snap.card, updatedAt: nowTs(), order: nowTs() });
  }
  if (saveState()) {
    render();
    showToast(t('toastRestored'));
  } else if (wasExisting && existing) {
    existing.deleted = true; existing.title = ''; existing.desc = ''; existing.checklist = []; existing.labels = []; existing.due = ''; existing.remind = false;
    render();
  } else {
    col.cards = col.cards.filter(c => c.uid !== snap.card.uid);
    render();
  }
}

// ---------- Date display & inputs ----------
/** Deterministic, locale-independent date text: Jalali (۱۴۰۵/۱۰/۰۹) or Gregorian (09/01/1405... → DD/MM/YYYY). */
function formatDate(iso) {
  if (!iso || !isValidIsoDate(iso)) return '';
  if (settings.calendar === 'jalali') {
    const j = isoToJalaliStr(iso);
    return settings.lang === 'fa' ? j : toEnDigits(j);
  }
  const parts = iso.split('-');
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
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
  toastActionHandler = null;
  el.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
    toastTimer = null;
  }, 2400);
}

function showToastAction(msg, actionLabel, handler) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = '';
  const span = document.createElement('span');
  span.textContent = msg + ' ';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-action';
  btn.textContent = actionLabel;
  btn.addEventListener('click', () => {
    el.classList.add('hidden');
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    toastActionHandler = null;
    try { handler(); } catch (e) { console.warn(e); }
  });
  el.appendChild(span);
  el.appendChild(btn);
  toastActionHandler = handler;
  el.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.add('hidden'); toastTimer = null; toastActionHandler = null; }, 7000);
}

// ---------- Columns ----------
function addColumn() {
  // Capacity guard: sanitizeState keeps at most LIMITS.columns columns. Without this check the 101st column
  // would look saved and then silently disappear on the next reload.
  if (activeColumns(state).length >= LIMITS.columns) { showToast(t('columnsFull')); return; }
  const col = createColumn({ title: t('columnDefault'), id: state.nextId++, order: nowTs(), updatedAt: nowTs() });
  state.columns.push(col);
  if (saveState()) { render(); } else { state.columns = state.columns.filter(c => c !== col); state.nextId--; }
}

// Active (not deleted) cards in a column; used to enforce the per-column cap BEFORE data is written.
function activeCardCount(col) {
  if (!col || !Array.isArray(col.cards)) return 0;
  return col.cards.filter(c => c && !c.deleted).length;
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
    const payload = { app: 'kanban', version: APP_VERSION, schemaVersion: SYNC_SCHEMA_VERSION, state, settings: buildSettingsForExport() };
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
  if (file.size > MAX_IMPORT_BYTES) {
    alert(t('importTooLarge'));
    return;
  }
  const reader = new FileReader();
  reader.onload = async e => {
    const text = typeof e.target.result === 'string' ? e.target.result : '';
    if (text.length > MAX_IMPORT_BYTES) { alert(t('importTooLarge')); return; }
    const result = parseBackup(text, settings);
    if (!result.ok) {
      // Invalid file: leave the current board/settings completely untouched
      alert(t('importInvalid'));
      return;
    }
    if (!confirm(t('confirmImport'))) return;
    state = result.state;
    settings = result.settings;
    const boardSaved = saveState();
    saveSettings();
    applyThemeAndMode();
    applyLanguage(settings.lang);
    try { await syncSoundsAfterImport(); } catch (err) { console.warn('Sound import failed', err); }
    updateNotifStatusUI();
    refreshSoundSelects();
    render();
    if (boardSaved) showToast(t('toastImported'));
  };
  reader.onerror = () => alert(t('importInvalid'));
  reader.readAsText(file);
}

function resetData() {
  const signedIn = typeof window.kanbanCloudIsSignedIn === 'function' && window.kanbanCloudIsSignedIn();
  if (signedIn) {
    if (!confirm(t('confirmResetCloud'))) return;
  } else if (!confirm(t('confirmReset'))) return;
  try {
    // Remove every key that belongs to this app (board, settings, backups, drafts, caches of old versions).
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (OWN_STORAGE_PREFIXES.some(p => k.indexOf(p) === 0) || k === STORAGE_KEY || k === SETTINGS_KEY || k === NOTIFIED_KEY) keys.push(k);
    }
    keys.forEach(k => localStorage.removeItem(k));
  } catch (e) { console.warn(e); }
  notifiedMap = {};
  settings = defaultSettings();
  soundCache = {};
  saveState.failed = false;
  if (soundDbAvailable) {
    idbClearSounds().catch(e => console.warn('Could not clear sound DB', e));
  }
  initDefaultBoard(true);
  saveSettings();
  applyLanguage(settings.lang);
  applyThemeAndMode();
  refreshSoundSelects();
  updateNotifStatusUI();
  render();
  if (signedIn && typeof window.kanbanCloudReplaceBoard === 'function') {
    window.kanbanCloudReplaceBoard(JSON.parse(JSON.stringify(state)));
  }
  showToast(t('toastReset'));
}

function restoreLatestBackup() {
  const keys = listAutoBackups();
  if (keys.length === 0) { showToast(t('noBackupFound')); return; }
  if (!confirm(t('confirmRestoreBackup'))) return;
  let restored = false;
  for (const k of keys) {
    try {
      const parsed = JSON.parse(localStorage.getItem(k) || 'null');
      const clean = parsed ? sanitizeState(parsed) : null;
      if (clean) { state = clean; restored = true; break; }
    } catch (e) { /* try older backup */ }
  }
  if (!restored) { showToast(t('noBackupFound')); return; }
  if (saveState()) {
    render();
    checkReminders();
    showToast(t('toastRestored'));
  }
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

  activeColumns(state).forEach(col => {
    activeCards(col).forEach(card => {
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
function setBackgroundInert(on) {
  ['board', 'btn-add-column', 'btn-search'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert');
    if (on) el.setAttribute('aria-hidden', 'true'); else el.removeAttribute('aria-hidden');
  });
}

function openSettings() {
  const panel = document.getElementById('settings-panel');
  const btn = document.getElementById('btn-settings');
  lastFocusedBeforeSettings = document.activeElement;
  panel.classList.remove('hidden');
  // The cloud SDK is loaded lazily; opening settings is the natural moment to prepare the sign-in section.
  try { window.dispatchEvent(new Event('kanban-open-settings')); } catch (e) { /* ignore */ }
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('role', 'dialog');
  btn.classList.add('active');
  btn.setAttribute('aria-expanded', 'true');
  document.getElementById('app').classList.add('panel-open');
  setBackgroundInert(true);
  panel.focus();
}

function closeSettings() {
  const panel = document.getElementById('settings-panel');
  const btn = document.getElementById('btn-settings');
  if (!panel || panel.classList.contains('hidden')) return;
  panel.classList.add('hidden');
  panel.removeAttribute('aria-modal');
  btn.classList.remove('active');
  btn.setAttribute('aria-expanded', 'false');
  document.getElementById('app').classList.remove('panel-open');
  setBackgroundInert(false);
  const back = lastFocusedBeforeSettings;
  lastFocusedBeforeSettings = null;
  if (back && document.contains(back) && typeof back.focus === 'function') {
    try { back.focus(); } catch (e) { /* ignore */ }
  }
}
let lastFocusedBeforeSettings = null;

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
      showToast(t('updateReadyModal'));
      return;
    }
    updateReloading = true;
    showToast(t('updateReady'));
    setTimeout(() => window.location.reload(), 1200);
  });

  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    swRegistration = reg;
    // Check for a newer service worker when the app comes back online or to the foreground.
    const check = () => { if (!document.hidden && reg && typeof reg.update === 'function') reg.update().catch(() => {}); };
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
  }).catch(e => console.warn('Service worker registration failed', e));
}

// ---------- Events ----------
function bindEvents() {
  bindBoardCardEvents();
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
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { render(); const inp = document.getElementById('search-input'); if (inp && !document.getElementById('search-bar').classList.contains('hidden')) inp.focus(); }, 120);
  });

  document.getElementById('btn-close-modal').addEventListener('click', () => closeModal());
  document.getElementById('btn-save-card').addEventListener('click', saveCard);
  document.getElementById('btn-delete-card').addEventListener('click', deleteCard);
  document.getElementById('modal-overlay').addEventListener('click', e => {
    if (e.target.id === 'modal-overlay') closeModal();
  });
  // Track edits inside the card dialog so accidental closing asks before discarding.
  const modalOverlay = document.getElementById('modal-overlay');
  ['input', 'change'].forEach(evt => modalOverlay.addEventListener(evt, () => {
    if (!modalOverlay.classList.contains('hidden')) modalDirty = true;
  }));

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
    if (modalOpen && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      saveCard();
      return;
    }
    if (e.key === 'Tab' && modalOpen) {
      const dialog = overlay.querySelector('.modal');
      if (dialog) trapFocus(e, dialog);
      return;
    }
    const settingsPanel = document.getElementById('settings-panel');
    if (e.key === 'Tab' && settingsPanel && !settingsPanel.classList.contains('hidden')) {
      trapFocus(e, settingsPanel);
    }
  });

  document.getElementById('btn-add-checkitem').addEventListener('click', () => {
    if (checklistItems.length >= LIMITS.checklistItems) return; // hard cap keeps boards small and fast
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
  document.getElementById('btn-restore-backup')?.addEventListener('click', restoreLatestBackup);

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

  // Offline indicator: honest, visible state when the device has no connection
  const syncOfflineUI = () => {
    const offline = navigator.onLine === false;
    document.body.classList.toggle('is-offline', offline);
    const banner = document.getElementById('offline-banner');
    if (banner) banner.classList.toggle('hidden', !offline);
  };
  window.addEventListener('online', syncOfflineUI);
  window.addEventListener('offline', syncOfflineUI);
  syncOfflineUI();

  // Catch up on reminders when returning to the app (mobile browsers pause timers in background)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkReminders();
  });
}

// ---------- Init ----------
async function init() {
  loadAll();
  const verEl = document.querySelector('.app-version');
  if (verEl) verEl.textContent = t('versionLabel');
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
  const clean = sanitizeState(remoteState);
  if (!clean) throw new Error(t('cloudInvalidData'));
  // Merge instead of overwrite: offline/unsent work on this device is never thrown away.
  const merged = sanitizeState(mergeStates(state, clean));
  const changed = !statesEqual(state, merged);
  const cloudBehind = !statesEqual(merged, clean);
  if (changed) {
    state = merged;
    saveState({ skipBackup: true });
    render();
    checkReminders();
  }
  return { changed, cloudBehind, state: JSON.parse(JSON.stringify(state)) };
};
// Used by the cloud layer after a successful merge to adopt the canonical remote state without re-merging.
window.kanbanAdoptMergedBoard = mergedState => {
  const clean = sanitizeState(mergedState);
  if (!clean) return false;
  if (statesEqual(state, clean)) return false;
  state = clean;
  saveState({ skipBackup: true });
  render();
  return true;
};

// Cloud layer hook: when a DIFFERENT account signs in on this device, start from an empty board
// (never send the previous account's local board or queued edits into the new account).
window.kanbanCloudResetLocalForNewAccount = () => {
  const t0 = nowTs();
  const mkCol = (id, key, stage) => ({
    id, uid: 'locked_' + key, key, stage, locked: true, title: '', createdAt: t0, order: 0, updatedAt: t0, cards: []
  });
  state = { schemaVersion: SYNC_SCHEMA_VERSION, nextId: 4, columns: [mkCol(1, 'todo', 1), mkCol(2, 'doing', 2), mkCol(3, 'done', 3)] };
  notifiedMap = {};
  saveState({ skipBackup: true });
  render();
};

document.addEventListener('DOMContentLoaded', init);
