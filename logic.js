/* ===== Kanban v9 - Pure logic (shared by app.js and Node tests) ===== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.KanbanLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const LABELS = ['blue', 'green', 'orange', 'red', 'purple'];
  const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
  const THEMES = ['mono', 'ocean', 'forest', 'sunset', 'lavender', 'slate'];
  const MODES = ['light', 'dark'];
  const CALENDARS = ['jalali', 'gregorian'];
  const LANGS = ['fa', 'en'];
  const BUILTIN_SOUNDS = ['chime1', 'chime2', 'chime3', 'chime4', 'chime5'];
  const LOCKED_COLUMNS = [
    { id: 1, key: 'todo', stage: 1 },
    { id: 2, key: 'doing', stage: 2 },
    { id: 3, key: 'done', stage: 3 }
  ];
  const DEFAULT_SETTINGS = {
    lang: 'fa',
    mode: 'light',
    theme: 'mono',
    calendar: 'jalali',
    customSounds: {},
    notifSound: 'chime1'
  };
  const MAX_CUSTOM_SOUND_BYTES = 400 * 1024;
  const REMINDER_GRACE_MS = 24 * 60 * 60 * 1000;
  const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function toPosInt(v, fallback) {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return Number.isInteger(n) && n > 0 ? n : fallback;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ---------- Digits ----------
  function toFaDigits(s) {
    return String(s == null ? '' : s).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
  }
  function toEnDigits(s) {
    return String(s == null ? '' : s)
      .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  }

  // ---------- Jalali / Gregorian conversion (same 33-year cycle as v8) ----------
  function toJalali(gy, gm, gd) {
    const g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    const gy2 = (gm > 2) ? (gy + 1) : gy;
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

  function isJalaliLeapYear(jy) {
    if (!Number.isInteger(jy) || jy < 1) return false;
    // Leap when the year after it starts 366 days later in the same calendar algorithm
    const g1 = toGregorian(jy, 1, 1);
    const g2 = toGregorian(jy + 1, 1, 1);
    const t1 = Date.UTC(g1.gy, g1.gm - 1, g1.gd);
    const t2 = Date.UTC(g2.gy, g2.gm - 1, g2.gd);
    return Math.round((t2 - t1) / 86400000) === 366;
  }

  function jalaliMonthLength(jy, jm) {
    if (jm >= 1 && jm <= 6) return 31;
    if (jm >= 7 && jm <= 11) return 30;
    if (jm === 12) return isJalaliLeapYear(jy) ? 30 : 29;
    return 0;
  }

  function isValidJalaliDate(jy, jm, jd) {
    if (!Number.isInteger(jy) || !Number.isInteger(jm) || !Number.isInteger(jd)) return false;
    if (jy < 1000 || jy > 9999) return false;
    if (jm < 1 || jm > 12 || jd < 1) return false;
    if (jd > jalaliMonthLength(jy, jm)) return false;
    // Final guard: the calendar algorithm itself must round-trip exactly
    const g = toGregorian(jy, jm, jd);
    const back = toJalali(g.gy, g.gm, g.gd);
    return back.jy === jy && back.jm === jm && back.jd === jd;
  }

  function isValidIsoDate(iso) {
    if (typeof iso !== 'string') return false;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) return false;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (y < 1000 || mo < 1 || mo > 12 || d < 1) return false;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  }

  function jalaliToIso(jy, jm, jd) {
    if (!isValidJalaliDate(jy, jm, jd)) return '';
    const g = toGregorian(jy, jm, jd);
    const pad = n => String(n).padStart(2, '0');
    return `${g.gy}-${pad(g.gm)}-${pad(g.gd)}`;
  }

  function isoToJalali(iso) {
    if (!isValidIsoDate(iso)) return null;
    const [y, m, d] = iso.split('-').map(Number);
    return toJalali(y, m, d);
  }

  function isoToJalaliStr(iso) {
    const j = isoToJalali(iso);
    if (!j) return '';
    const pad = n => String(n).padStart(2, '0');
    return toFaDigits(`${j.jy}/${pad(j.jm)}/${pad(j.jd)}`);
  }

  /** Auto-format raw digits to YYYY/MM/DD (Jalali). Keeps slashes the user typed/pasted. */
  function formatJalaliTyping(raw) {
    let s = toEnDigits(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/[\/\-.\s]/.test(s)) {
      // Preserve groups such as 1405/7/3 instead of flattening them into 140573
      const cleaned = s.replace(/[^\d\/\-.\s]/g, '').replace(/[\-.\s]+/g, '/').replace(/\/+/g, '/').replace(/^\/+/, '');
      const parts = cleaned.split('/').slice(0, 3);
      const out = parts.map((p, i) => p.slice(0, i === 0 ? 4 : 2));
      return toFaDigits(out.join('/'));
    }
    const digits = s.replace(/\D/g, '').slice(0, 8);
    let out = digits;
    if (digits.length > 6) out = digits.slice(0, 4) + '/' + digits.slice(4, 6) + '/' + digits.slice(6);
    else if (digits.length > 4) out = digits.slice(0, 4) + '/' + digits.slice(4);
    return toFaDigits(out);
  }

  /** Convert a Jalali string (1405/7/13, 14050713, Persian digits...) to ISO; '' if invalid. */
  function jalaliStrToIso(str) {
    if (typeof str !== 'string') return '';
    let en = toEnDigits(str).trim().replace(/[-.\s]/g, '/');
    if (!en) return '';
    if (/^\d{8}$/.test(en)) en = en.slice(0, 4) + '/' + en.slice(4, 6) + '/' + en.slice(6);
    const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(en);
    if (!m) return '';
    return jalaliToIso(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  function normalizeTime(str, fallback) {
    const fb = fallback === undefined ? '09:00' : fallback;
    if (typeof str === 'string') {
      const m = /^(\d{1,2}):(\d{1,2})$/.exec(str.trim());
      if (m) {
        const h = Number(m[1]), mi = Number(m[2]);
        if (h >= 0 && h < 24 && mi >= 0 && mi < 60) {
          return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
        }
      }
    }
    return fb;
  }

  // ---------- State sanitizing ----------
  function nextFreeId(used, start) {
    let n = start || 1;
    while (used.has(n)) n++;
    return n;
  }

  function sanitizeCard(raw, fallbackId) {
    const rawCard = isPlainObject(raw) ? raw : {};
    const checklist = Array.isArray(rawCard.checklist)
      ? rawCard.checklist.filter(isPlainObject).map(i => ({
          text: typeof i.text === 'string' ? i.text : String(i.text == null ? '' : i.text),
          done: !!i.done
        }))
      : [];
    const labels = Array.isArray(rawCard.labels)
      ? Array.from(new Set(rawCard.labels.filter(l => LABELS.includes(l))))
      : [];
    return {
      id: toPosInt(rawCard.id, fallbackId),
      title: typeof rawCard.title === 'string' ? rawCard.title : String(rawCard.title == null ? '' : rawCard.title),
      desc: typeof rawCard.desc === 'string' ? rawCard.desc : String(rawCard.desc == null ? '' : rawCard.desc),
      priority: PRIORITIES.includes(rawCard.priority) ? rawCard.priority : 'medium',
      due: isValidIsoDate(rawCard.due) ? rawCard.due : '',
      dueTime: normalizeTime(rawCard.dueTime, '09:00'),
      remind: !!rawCard.remind,
      sound: (typeof rawCard.sound === 'string' && SAFE_ID_RE.test(rawCard.sound)) ? rawCard.sound : 'chime1',
      labels,
      checklist
    };
  }

  function sanitizeColumnTitle(v) {
    return typeof v === 'string' ? v : String(v == null ? '' : v);
  }

  /**
   * Validate + repair persisted/imported board state.
   * Returns a clean state object or null if the structure is unusable.
   */
  function sanitizeState(raw) {
    if (!isPlainObject(raw) || !Array.isArray(raw.columns)) return null;
    const rawCols = raw.columns.filter(isPlainObject);
    if (rawCols.length === 0) return null;

    const usedColIds = new Set();
    const usedCardIds = new Set();
    const columns = [];

    for (const rawCol of rawCols) {
      let colId = toPosInt(rawCol.id, null);
      if (colId == null || usedColIds.has(colId)) colId = nextFreeId(usedColIds, 1);
      usedColIds.add(colId);

      const rawKey = typeof rawCol.key === 'string' && /^[a-z0-9_-]{1,32}$/.test(rawCol.key) ? rawCol.key : '';
      const rawCards = Array.isArray(rawCol.cards) ? rawCol.cards.filter(isPlainObject) : [];
      const cards = [];
      for (const rawCard of rawCards) {
        let cardId = toPosInt(rawCard.id, null);
        if (cardId == null || usedCardIds.has(cardId)) cardId = nextFreeId(usedCardIds, 1);
        usedCardIds.add(cardId);
        const cleanCard = sanitizeCard(rawCard, cardId);
        cleanCard.id = cardId; // enforce the de-duplicated id (sanitizeCard would re-read a duplicate raw id)
        cards.push(cleanCard);
      }

      columns.push({
        id: colId,
        key: rawKey,
        stage: toPosInt(rawCol.stage, null),
        locked: !!rawCol.locked,
        title: sanitizeColumnTitle(rawCol.title),
        cards
      });
    }

    const state = { columns, nextId: 1 };
    ensureLockedColumns(state);
    state.nextId = computeNextId(state);
    return state;
  }

  /** First three classic columns stay locked, ordered 1->2->3, and are created if missing. */
  function ensureLockedColumns(state) {
    if (!state || !Array.isArray(state.columns)) return;
    const matched = new Map();

    // 1) Match classic columns by key, then by legacy locked id
    LOCKED_COLUMNS.forEach(def => {
      const col = state.columns.find(c => c && c.key === def.key);
      if (col) matched.set(def.key, col);
    });
    LOCKED_COLUMNS.forEach(def => {
      if (matched.has(def.key)) return;
      const taken = new Set(matched.values());
      const col = state.columns.find(c => c && !taken.has(c) && c.locked && c.id === def.id);
      if (col) matched.set(def.key, col);
    });

    // 2) Move non-locked columns away from reserved ids 1..3
    const reserved = new Set(LOCKED_COLUMNS.map(d => d.id));
    const lockedSet = new Set(matched.values());
    state.columns.forEach(col => {
      if (!col || lockedSet.has(col)) return;
      if (reserved.has(col.id)) {
        const used = new Set(state.columns.map(c => c && c.id));
        col.id = nextFreeId(used, 4);
      }
    });

    // 3) Fix or create locked columns
    LOCKED_COLUMNS.forEach(def => {
      let col = matched.get(def.key);
      if (!col) {
        col = { id: def.id, key: def.key, stage: def.stage, locked: true, title: '', cards: [] };
        state.columns.push(col);
        matched.set(def.key, col);
      }
      col.id = def.id;
      col.key = def.key;
      col.stage = def.stage;
      col.locked = true;
      if (!Array.isArray(col.cards)) col.cards = [];
    });

    // 4) Make remaining ids unique (locked columns are handled first)
    const ordered = LOCKED_COLUMNS.map(d => matched.get(d.key))
      .concat(state.columns.filter(c => !matched.size || ![...matched.values()].includes(c)));
    const seen = new Set();
    ordered.forEach(col => {
      if (!col) return;
      if (!Number.isInteger(col.id) || col.id < 1 || seen.has(col.id)) {
        col.id = nextFreeId(seen, 1);
      }
      seen.add(col.id);
    });

    // 5) Stable sort: locked stages first, then custom columns by id
    state.columns.sort((a, b) => {
      const sa = a.locked ? (a.stage || 99) : 1000 + (a.id || 0);
      const sb = b.locked ? (b.stage || 99) : 1000 + (b.id || 0);
      return sa - sb;
    });
  }

  function computeNextId(state) {
    let max = 0;
    if (state && Array.isArray(state.columns)) {
      state.columns.forEach(col => {
        const cid = toPosInt(col && col.id, 0);
        if (cid > max) max = cid;
        if (col && Array.isArray(col.cards)) {
          col.cards.forEach(card => {
            const kid = toPosInt(card && card.id, 0);
            if (kid > max) max = kid;
          });
        }
      });
    }
    return max + 1;
  }

  // ---------- Settings sanitizing ----------
  function sanitizeCustomSounds(obj) {
    const out = {};
    if (!isPlainObject(obj)) return out;
    Object.keys(obj).forEach(id => {
      const info = obj[id];
      if (!/^custom_[a-zA-Z0-9_-]{1,48}$/.test(id) || !isPlainObject(info)) return;
      const entry = {
        name: (typeof info.name === 'string' && info.name.trim() ? info.name.trim() : id).slice(0, 80)
      };
      if (typeof info.dataUrl === 'string' && info.dataUrl.indexOf('data:audio/') === 0) {
        entry.dataUrl = info.dataUrl;
      }
      out[id] = entry;
    });
    return out;
  }

  /**
   * Merge raw settings over base settings, dropping invalid values.
   * Invalid lang (never a valid language code) falls back to the default 'fa'.
   */
  function sanitizeSettings(raw, base) {
    const baseObj = isPlainObject(base) ? base : DEFAULT_SETTINGS;
    const out = {
      lang: LANGS.includes(baseObj.lang) ? baseObj.lang : DEFAULT_SETTINGS.lang,
      mode: MODES.includes(baseObj.mode) ? baseObj.mode : DEFAULT_SETTINGS.mode,
      theme: THEMES.includes(baseObj.theme) ? baseObj.theme : DEFAULT_SETTINGS.theme,
      calendar: CALENDARS.includes(baseObj.calendar) ? baseObj.calendar : DEFAULT_SETTINGS.calendar,
      customSounds: sanitizeCustomSounds(baseObj.customSounds),
      notifSound: (typeof baseObj.notifSound === 'string' && SAFE_ID_RE.test(baseObj.notifSound)) ? baseObj.notifSound : DEFAULT_SETTINGS.notifSound
    };
    if (!isPlainObject(raw)) return out;

    if (raw.lang !== undefined) {
      out.lang = LANGS.includes(raw.lang) ? raw.lang : DEFAULT_SETTINGS.lang;
    }
    if (raw.mode !== undefined) {
      if (raw.mode === 'system') out.mode = 'light';
      else if (MODES.includes(raw.mode)) out.mode = raw.mode;
    }
    if (THEMES.includes(raw.theme)) out.theme = raw.theme;
    if (CALENDARS.includes(raw.calendar)) out.calendar = raw.calendar;
    if (typeof raw.notifSound === 'string' && SAFE_ID_RE.test(raw.notifSound)) out.notifSound = raw.notifSound;
    if (isPlainObject(raw.customSounds)) out.customSounds = sanitizeCustomSounds(raw.customSounds);
    return out;
  }

  /**
   * Parse an exported backup file. Never throws; returns { ok, state, settings } or { ok:false, error }.
   */
  function parseBackup(text, baseSettings) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'invalidJson' };
    }
    if (!isPlainObject(data)) return { ok: false, error: 'invalidFormat' };

    let stateCandidate = null;
    if (data.state !== undefined) {
      stateCandidate = isPlainObject(data.state) ? data.state : null;
    } else if (Array.isArray(data.columns)) {
      stateCandidate = data; // tolerate a bare saved board object
    }
    if (!stateCandidate) return { ok: false, error: 'invalidState' };

    const state = sanitizeState(stateCandidate);
    if (!state) return { ok: false, error: 'invalidState' };

    const settings = sanitizeSettings(data.settings, baseSettings || DEFAULT_SETTINGS);
    return { ok: true, state, settings };
  }

  // ---------- Reminders ----------
  function cardDueTimestamp(card) {
    if (!card || typeof card.due !== 'string' || !isValidIsoDate(card.due)) return null;
    const [y, m, d] = card.due.split('-').map(Number);
    const time = normalizeTime(card.dueTime, '09:00');
    const [hh, mm] = time.split(':').map(Number);
    return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
  }

  function reminderKey(card) {
    return `${card.id}|${card.due}|${normalizeTime(card.dueTime, '09:00')}`;
  }

  /**
   * Decide whether a card reminder should fire now.
   * - Fires any time after the due time as long as the app is open.
   * - If the app was closed, still catches up up to 24h late; older ones are marked seen (no spam).
   * Returns null (nothing to do) or { key, fire, markSeen }.
   */
  function evaluateReminder(card, now, notified, graceMs) {
    if (!card || !card.remind || !card.due) return null;
    const ts = cardDueTimestamp(card);
    if (ts == null) return null;
    const key = reminderKey(card);
    if (notified && Object.prototype.hasOwnProperty.call(notified, key)) return null;
    if (now < ts) return null;
    const grace = typeof graceMs === 'number' ? graceMs : REMINDER_GRACE_MS;
    if (now - ts <= grace) return { key, fire: true, markSeen: false };
    return { key, fire: false, markSeen: true };
  }

  return {
    LABELS, PRIORITIES, THEMES, MODES, CALENDARS, LANGS, BUILTIN_SOUNDS,
    LOCKED_COLUMNS, DEFAULT_SETTINGS, MAX_CUSTOM_SOUND_BYTES, REMINDER_GRACE_MS,
    SAFE_ID_RE,
    isPlainObject, escapeHtml,
    toFaDigits, toEnDigits,
    toJalali, toGregorian, isJalaliLeapYear, jalaliMonthLength,
    isValidJalaliDate, isValidIsoDate, jalaliToIso, isoToJalali, isoToJalaliStr,
    formatJalaliTyping, jalaliStrToIso, normalizeTime,
    sanitizeCard, sanitizeState, ensureLockedColumns, computeNextId,
    sanitizeCustomSounds, sanitizeSettings, parseBackup,
    cardDueTimestamp, reminderKey, evaluateReminder
  };
});
