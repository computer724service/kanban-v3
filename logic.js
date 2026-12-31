/* ===== Kanban Parsa v14 - Pure logic (shared by app.js, cloud sync and Node tests) ===== */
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
  const SAFE_UID_RE = /^[A-Za-z0-9_-]{4,90}$/;
  const SYNC_SCHEMA_VERSION = 14;
  const TOMBSTONE_TTL_MS = 60 * 24 * 60 * 60 * 1000;
  // Hard limits so a hostile/corrupt cloud doc, import file or paste cannot freeze the board or blow storage.
  const LIMITS = {
    columnTitle: 200,
    title: 300,
    desc: 10000,
    checklistItem: 500,
    checklistItems: 200,
    cardsPerColumn: 1000,
    columns: 100,
    labels: 5
  };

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

  // ---------- Identity & timestamps ----------
  function makeUid(prefix) {
    let rnd = '';
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        rnd = crypto.randomUUID().replace(/-/g, '');
      }
    } catch (e) { rnd = ''; }
    if (!rnd) {
      rnd = Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
    return (prefix || '') + rnd.slice(0, 40);
  }

  function isSafeUid(v) {
    return typeof v === 'string' && SAFE_UID_RE.test(v);
  }

  function toNonNegInt(v, fallback) {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  }

  /** Deterministic JSON (sorted object keys) used for equality checks and tie-breaks. */
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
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
      const cleaned = s.replace(/[^\d\/\-.\s]/g, '').replace(/[\-.\s]+/g, '/').replace(/\/+/g, '/').replace(/^\/+/, '');
      const parts = cleaned.split('/').slice(0, 3);
      // A complete 4-digit year followed by a slash is either auto-inserted (typing digit by digit)
      // or a full date pasted/typed: regroup all digits so the 7th and 8th digits keep landing in the day part.
      // (Without this, typing 14050713 left the value at 1405/07 and swallowed the last two digits.)
      if (parts[0].length === 4 && parts.slice(1).some(p => p.length > 0)) {
        if (parts.length >= 3 && parts[1].length <= 1) {
          // "1405/7/3" style input: pad month/day to two digits
          return toFaDigits([parts[0], parts[1].padStart(2, '0'), parts[2].slice(0, 2).padStart(2, '0')].join('/'));
        }
        return formatJalaliTyping(parts.join(''));
      }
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

  function legacyCardUid(id) { return 'legacy_c_' + id; }
  function legacyColUid(id) { return 'legacy_col_' + id; }
  function lockedColUid(key) { return 'locked_' + key; }

  function sanitizeTimestamp(v) {
    return toNonNegInt(v, 0);
  }

  function sanitizeCard(raw, fallbackId) {
    const rawCard = isPlainObject(raw) ? raw : {};
    const checklist = Array.isArray(rawCard.checklist)
      ? rawCard.checklist.filter(isPlainObject).slice(0, LIMITS.checklistItems).map(i => ({
          text: (typeof i.text === 'string' ? i.text : String(i.text == null ? '' : i.text)).slice(0, LIMITS.checklistItem),
          done: !!i.done
        }))
      : [];
    const labels = Array.isArray(rawCard.labels)
      ? Array.from(new Set(rawCard.labels.filter(l => LABELS.includes(l))))
      : [];
    const id = toPosInt(rawCard.id, fallbackId);
    const uid = isSafeUid(rawCard.uid) ? rawCard.uid : legacyCardUid(id);
    const updatedAt = sanitizeTimestamp(rawCard.updatedAt);
    const createdAt = toNonNegInt(rawCard.createdAt, updatedAt || id);
    const card = {
      id,
      uid,
      rev: toPosInt(rawCard.rev, 1),
      title: (typeof rawCard.title === 'string' ? rawCard.title : String(rawCard.title == null ? '' : rawCard.title)).slice(0, LIMITS.title),
      desc: (typeof rawCard.desc === 'string' ? rawCard.desc : String(rawCard.desc == null ? '' : rawCard.desc)).slice(0, LIMITS.desc),
      priority: PRIORITIES.includes(rawCard.priority) ? rawCard.priority : 'medium',
      due: isValidIsoDate(rawCard.due) ? rawCard.due : '',
      dueTime: normalizeTime(rawCard.dueTime, '09:00'),
      remind: !!rawCard.remind,
      sound: (typeof rawCard.sound === 'string' && SAFE_ID_RE.test(rawCard.sound)) ? rawCard.sound : 'chime1',
      labels,
      checklist,
      createdAt,
      order: toNonNegInt(rawCard.order, createdAt),
      updatedAt
    };
    // Time of the last move between columns (kept separately so a concurrent edit and move merge cleanly).
    const movedAt = toNonNegInt(rawCard.movedAt, 0);
    if (movedAt > 0) card.movedAt = movedAt;
    if (rawCard.deleted === true) {
      card.deleted = true;
      // A deleted card never carries content (keeps tombstones tiny and private).
      card.title = '';
      card.desc = '';
      card.checklist = [];
      card.labels = [];
      card.due = '';
      card.remind = false;
    } else if (rawCard.conflict) {
      // The other device's version of a concurrent edit, kept until the user picks one (or combines them).
      const alt = sanitizeConflict(rawCard.conflict);
      if (alt) card.conflict = alt;
    }
    return card;
  }

  /**
   * The editable content of a card (everything a user changes in the card window).
   * Timestamps and ids are metadata and are left out, so two copies can be compared by content alone.
   */
  function cardContent(card) {
    const c = isPlainObject(card) ? card : {};
    return {
      title: typeof c.title === 'string' ? c.title : '',
      desc: typeof c.desc === 'string' ? c.desc : '',
      priority: PRIORITIES.includes(c.priority) ? c.priority : 'medium',
      due: typeof c.due === 'string' ? c.due : '',
      dueTime: typeof c.dueTime === 'string' ? c.dueTime : '09:00',
      remind: !!c.remind,
      labels: Array.isArray(c.labels) ? c.labels.filter(l => LABELS.includes(l)) : [],
      checklist: Array.isArray(c.checklist) ? c.checklist.map(i => ({ text: String(i && i.text != null ? i.text : ''), done: !!(i && i.done) })) : []
    };
  }

  function contentSig(card) {
    return stableStringify(cardContent(card));
  }

  /** Signature of a card as it travels in the cloud: content, or 'x' for a deletion tombstone. */
  function cardStateSig(card) {
    return (card && card.deleted === true) ? 'x' : 'c' + contentSig(card);
  }

  function sanitizeChecklistItems(list) {
    return Array.isArray(list)
      ? list.filter(isPlainObject).slice(0, LIMITS.checklistItems).map(i => ({
          text: (typeof i.text === 'string' ? i.text : String(i.text == null ? '' : i.text)).slice(0, LIMITS.checklistItem),
          done: !!i.done
        }))
      : [];
  }

  /** Sanitize the "other device's version" stored on a card when two devices edited it at the same time. */
  function sanitizeConflict(raw) {
    if (!isPlainObject(raw)) return null;
    const str = (v, max) => (typeof v === 'string' ? v : String(v == null ? '' : v)).slice(0, max);
    const conflict = {
      title: str(raw.title, LIMITS.title),
      desc: str(raw.desc, LIMITS.desc),
      priority: PRIORITIES.includes(raw.priority) ? raw.priority : 'medium',
      due: isValidIsoDate(raw.due) ? raw.due : '',
      dueTime: normalizeTime(raw.dueTime, '09:00'),
      remind: !!raw.remind,
      labels: Array.isArray(raw.labels) ? Array.from(new Set(raw.labels.filter(l => LABELS.includes(l)))) : [],
      checklist: sanitizeChecklistItems(raw.checklist),
      updatedAt: sanitizeTimestamp(raw.updatedAt),
      rev: toPosInt(raw.rev, 1)
    };
    if (raw.deleted === true) {
      // The alternative is "this card was deleted on the other device".
      conflict.deleted = true;
      conflict.title = '';
      conflict.desc = '';
      conflict.due = '';
      conflict.remind = false;
      conflict.labels = [];
      conflict.checklist = [];
    }
    return conflict;
  }

  function conflictFromCard(card) {
    const c = card || {};
    const content = cardContent(c);
    const conflict = { ...content, updatedAt: sanitizeTimestamp(c.updatedAt), rev: toPosInt(c.rev, 1) };
    if (c.deleted === true) {
      conflict.deleted = true;
      conflict.title = '';
      conflict.desc = '';
      conflict.due = '';
      conflict.remind = false;
      conflict.labels = [];
      conflict.checklist = [];
    }
    return sanitizeConflict(conflict);
  }

  /**
   * Compact signature map of a board: what every card/column looked like the last time this device and the
   * cloud agreed. Stored per account (not synced) and compared with the next remote copy to spot the case
   * "both devices changed the same card since the last sync".
   */
  function boardSignatures(state) {
    const out = { cards: {}, cols: {} };
    if (!state || !Array.isArray(state.columns)) return out;
    state.columns.forEach(col => {
      if (!col || !col.uid) return;
      out.cols[col.uid] = (col.deleted === true) ? 'x' : 't' + stableStringify(col.title || '');
      (col.cards || []).forEach(card => {
        if (!card || !card.uid) return;
        out.cards[card.uid] = { s: cardStateSig(card), c: col.uid };
      });
    });
    return out;
  }

  /**
   * Find cards edited differently on both sides since the last agreed state.
   * A card is a conflict when: it existed in the base snapshot, both local and remote copies still exist,
   * both changed relative to the base, and their changes are not the same.
   */
  function detectConflicts(base, localState, remoteState) {
    const out = [];
    if (!isPlainObject(base) || !isPlainObject(base.cards)) return out;
    const index = st => {
      const m = new Map();
      if (!st || !Array.isArray(st.columns)) return m;
      st.columns.forEach(col => (col.cards || []).forEach(card => { if (card && card.uid) m.set(card.uid, { card, colUid: col.uid }); }));
      return m;
    };
    const L = index(localState), R = index(remoteState);
    Object.keys(base.cards).forEach(uid => {
      const b = base.cards[uid];
      const l = L.get(uid), r = R.get(uid);
      if (!b || !l || !r) return;
      const ls = cardStateSig(l.card), rs = cardStateSig(r.card);
      if (ls === rs || ls === b.s || rs === b.s) return;
      out.push({ uid, local: l.card, remote: r.card, localCol: l.colUid, remoteCol: r.colUid });
    });
    return out;
  }

  /**
   * Apply the user's choice to a conflicted card:
   *   'current' → keep this device's version;  'other' → take the other device's version;
   *   'both'    → combine them (this title, both descriptions, merged checklist and labels).
   * When the other version was a deletion, 'other' deletes the card and 'current' keeps it.
   */
  function resolveConflict(state, uid, choice, now) {
    if (!state || !Array.isArray(state.columns)) return false;
    const ts = typeof now === 'number' ? now : Date.now();
    for (const col of state.columns) {
      const card = (col.cards || []).find(c => c && c.uid === uid);
      if (!card) continue;
      const alt = card.conflict;
      if (!alt) return false;
      if (alt.deleted === true) {
        if (choice === 'other' || choice === 'delete') {
          card.deleted = true;
          card.title = '';
          card.desc = '';
          card.checklist = [];
          card.labels = [];
          card.due = '';
          card.remind = false;
          delete card.conflict;
        } else {
          delete card.conflict;
        }
        card.updatedAt = ts;
        card.rev = (card.rev || 1) + 1;
        return true;
      }
      if (choice === 'other') {
        const c = cardContent(alt);
        card.title = c.title;
        card.desc = c.desc;
        card.priority = c.priority;
        card.due = c.due;
        card.dueTime = c.dueTime;
        card.remind = c.remind;
        card.labels = c.labels.slice();
        card.checklist = c.checklist.map(i => ({ text: i.text, done: i.done }));
      } else if (choice === 'both') {
        const aDesc = String(card.desc || '').trim();
        const bDesc = String(alt.desc || '').trim();
        if (bDesc && bDesc !== aDesc) card.desc = (aDesc ? aDesc + '\n\n— — —\n\n' + bDesc : bDesc).slice(0, LIMITS.desc);
        const merged = [];
        [...(card.checklist || []), ...(alt.checklist || [])].forEach(i => {
          const text = String(i && i.text || '').slice(0, LIMITS.checklistItem);
          if (!text) return;
          const ex = merged.find(x => x.text === text);
          if (ex) { if (i.done) ex.done = true; return; }
          merged.push({ text, done: !!i.done });
        });
        card.checklist = merged.slice(0, LIMITS.checklistItems);
        card.labels = Array.from(new Set([...(card.labels || []), ...(alt.labels || [])])).slice(0, LIMITS.labels);
        if (!card.due && alt.due) { card.due = alt.due; card.dueTime = alt.dueTime; card.remind = card.remind || alt.remind; }
      }
      // 'current' keeps this device's fields as they are; any choice clears the pending conflict.
      delete card.conflict;
      card.updatedAt = ts;
      card.rev = (card.rev || 1) + 1;
      return true;
    }
    return false;
  }

  function sanitizeColumnTitle(v) {
    return (typeof v === 'string' ? v : String(v == null ? '' : v)).slice(0, LIMITS.columnTitle);
  }

  function sanitizeColumn(rawCol, ctx) {
    const rawKey = typeof rawCol.key === 'string' && /^[a-z0-9_-]{1,32}$/.test(rawCol.key) ? rawCol.key : '';
    const isLockedDef = LOCKED_COLUMNS.some(d => d.key === rawKey) || (!!rawCol.locked && [1, 2, 3].includes(toPosInt(rawCol.id, null)));
    const rawId = toPosInt(rawCol.id, null);
    let uid;
    if (rawKey) uid = lockedColUid(rawKey);
    else if (isSafeUid(rawCol.uid)) uid = rawCol.uid;
    else uid = legacyColUid(rawId == null ? 0 : rawId);
    if (rawKey) {
      // keyed columns always use their canonical locked uid
      uid = lockedColUid(rawKey);
    }
    const updatedAt = sanitizeTimestamp(rawCol.updatedAt);
    const createdAt = toNonNegInt(rawCol.createdAt, rawId || updatedAt || 0);
    const rawCards = Array.isArray(rawCol.cards) ? rawCol.cards.filter(isPlainObject).slice(0, LIMITS.cardsPerColumn) : [];
    const col = {
      id: rawId == null ? null : rawId,
      uid,
      key: rawKey,
      stage: toPosInt(rawCol.stage, null),
      locked: !!rawCol.locked || !!rawKey && LOCKED_COLUMNS.some(d => d.key === rawKey),
      title: sanitizeColumnTitle(rawCol.title),
      createdAt,
      order: toNonNegInt(rawCol.order, createdAt),
      updatedAt,
      rev: toPosInt(rawCol.rev, 1),
      cards: rawCards.map(c => sanitizeCard(c, null))
    };
    if (rawCol.deleted === true) {
      col.deleted = true;
      col.cards = [];
      col.title = '';
    }
    return col;
  }

  /**
   * Validate + repair persisted/imported/cloud board state.
   * Keeps sync metadata (uid, updatedAt, deletion tombstones) so devices can merge later.
   * Returns a clean state object or null if the structure is unusable.
   */
  function sanitizeState(raw, options) {
    if (!isPlainObject(raw) || !Array.isArray(raw.columns)) return null;
    const opts = isPlainObject(options) ? options : {};
    const now = typeof opts.now === 'number' ? opts.now : Date.now();
    const rawCols = raw.columns.filter(isPlainObject).slice(0, LIMITS.columns);
    if (rawCols.length === 0) return null;

    const usedColIds = new Set();
    const usedColUids = new Set();
    const columns = [];

    for (const rawCol of rawCols) {
      let col = sanitizeColumn(rawCol);
      if (usedColUids.has(col.uid)) {
        // Duplicate column uid (corrupt data): keep the second one under a fresh uid.
        col.uid = makeUid('col_');
      }
      usedColUids.add(col.uid);

      columns.push(col);
    }

    // Cards must be unique across the whole board, matched by uid only (no column scoping).
    // When the same uid appears twice, the copy with the newer updatedAt wins; equal timestamps keep the first
    // occurrence (global first occurrence, deterministic for corrupt input).
    const bestCard = new Map();
    columns.forEach(col => col.cards.forEach(c => {
      if (!bestCard.has(c.uid)) { bestCard.set(c.uid, c); return; }
      const prev = bestCard.get(c.uid);
      if ((c.updatedAt || 0) > (prev.updatedAt || 0)) bestCard.set(c.uid, c);
    }));
    columns.forEach(col => { col.cards = col.cards.filter(c => bestCard.get(c.uid) === c); });

    const state = { columns, nextId: 1, schemaVersion: SYNC_SCHEMA_VERSION };
    ensureLockedColumns(state);

    // Drop expired tombstones (keeps the board and the cloud document small).
    // Skipped while merging so a recently deleted item can never be "resurrected" by an older copy.
    if (opts.prune !== false) {
      const cutoff = now - TOMBSTONE_TTL_MS;
      state.columns.forEach(col => {
        if (col.deleted) return;
        col.cards = col.cards.filter(c => !(c.deleted && c.updatedAt && c.updatedAt < cutoff));
      });
      state.columns = state.columns.filter(col => !(col.deleted && col.updatedAt && col.updatedAt < cutoff));
    }

    assignIds(state);
    return state;
  }

  /** Assign stable numeric ids (kept when free, newly allocated on collision) and nextId. */
  function assignIds(state) {
    const usedColIds = new Set();
    const usedCardIds = new Set();
    state.columns.forEach(col => {
      if (col.locked && col.key) {
        const def = LOCKED_COLUMNS.find(d => d.key === col.key);
        if (def) col.id = def.id;
      }
      if (col.id == null || usedColIds.has(col.id)) col.id = nextFreeId(usedColIds, 1);
      usedColIds.add(col.id);
    });
    state.columns.forEach(col => {
      col.cards.forEach(card => {
        if (card.id == null || usedCardIds.has(card.id)) card.id = nextFreeId(usedCardIds, 1);
        usedCardIds.add(card.id);
      });
    });
    state.nextId = computeNextId(state);
    return state;
  }

  /** First three classic columns stay locked, ordered 1->2->3, and are created if missing. */
  function ensureLockedColumns(state) {
    if (!state || !Array.isArray(state.columns)) return;
    const matched = new Map();

    // 1) Match classic columns by key, then by legacy locked id, then by uid
    LOCKED_COLUMNS.forEach(def => {
      if (matched.has(def.key)) return;
      const col = state.columns.find(c => c && c.key === def.key && !matched.has(c.key));
      if (col) matched.set(def.key, col);
    });
    LOCKED_COLUMNS.forEach(def => {
      if (matched.has(def.key)) return;
      const taken = new Set(matched.values());
      const col = state.columns.find(c => c && !taken.has(c) && c.uid === lockedColUid(def.key) && !c.deleted);
      if (col) matched.set(def.key, col);
    });
    LOCKED_COLUMNS.forEach(def => {
      if (matched.has(def.key)) return;
      const taken = new Set(matched.values());
      const col = state.columns.find(c => c && !taken.has(c) && c.locked && c.id === def.id && !c.key);
      if (col) matched.set(def.key, col);
    });

    // 2) Locked columns that were deleted on another device stay deleted only if a tombstone exists;
    //    otherwise they are recreated so the board is always usable.
    LOCKED_COLUMNS.forEach(def => {
      let col = matched.get(def.key);
      if (!col) {
        col = {
          id: def.id, uid: lockedColUid(def.key), key: def.key, stage: def.stage, locked: true, title: '',
          createdAt: 0, order: 0, updatedAt: 0, cards: []
        };
        state.columns.push(col);
        matched.set(def.key, col);
      }
      delete col.deleted;
      col.id = def.id;
      col.uid = lockedColUid(def.key);
      col.key = def.key;
      col.stage = def.stage;
      col.locked = true;
      if (!Array.isArray(col.cards)) col.cards = [];
    });

    // 3) Stable deterministic ordering inside every column (order, then uid)
    state.columns.forEach(col => {
      if (!Array.isArray(col.cards)) col.cards = [];
      col.cards.sort((a, b) => (a.order - b.order) || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
    });

    // 4) Stable sort: locked stages first, then custom columns by (order, uid)
    state.columns.sort((a, b) => {
      const sa = a.locked ? (a.stage || 99) : 1e15 + (a.order || 0);
      const sb = b.locked ? (b.stage || 99) : 1e15 + (b.order || 0);
      if (sa !== sb) return sa - sb;
      return a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0;
    });

    // 5) Custom columns keep their uid; locked columns use the canonical uid (already set)
    state.columns.forEach(col => {
      if (!col.locked && !isSafeUid(col.uid)) col.uid = makeUid('col_');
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

  // ---------- Board helpers (UI-facing) ----------
  function activeColumns(state) {
    return (state && Array.isArray(state.columns) ? state.columns : []).filter(c => c && !c.deleted);
  }
  function activeCards(col) {
    return (col && Array.isArray(col.cards) ? col.cards : []).filter(c => c && !c.deleted);
  }
  function findCard(state, cardId) {
    for (const col of (state && state.columns) || []) {
      if (!col || col.deleted) continue;
      const card = (col.cards || []).find(c => c && !c.deleted && c.id === cardId);
      if (card) return { column: col, card };
    }
    return null;
  }

  // ---------- Cloud merge (per card / per column, last-writer-wins with tombstones) ----------
  function normalizeForMerge(raw) {
    return sanitizeState(raw, { prune: false });
  }

  function newerVersion(localItem, remoteItem) {
    const lt = localItem.updatedAt || 0;
    const rt = remoteItem.updatedAt || 0;
    if (lt !== rt) return lt > rt ? localItem : remoteItem;
    // Same timestamp: deterministic tie-break so both devices converge to the same result.
    return stableStringify(localItem) >= stableStringify(remoteItem) ? localItem : remoteItem;
  }

  /**
   * Merge two board states (this device + cloud/other device) without losing unrelated work.
   * - Cards and columns are matched by uid; the newer updatedAt wins.
   * - Deletions travel as tombstones (deleted: true) so a delete on one device is not undone by the other.
   * - Result is deterministic: merging A+B or B+A gives the same board.
   */
  function mergeStates(localRaw, remoteRaw, opts) {
    const local = normalizeForMerge(localRaw);
    const remote = normalizeForMerge(remoteRaw);
    if (!local) return remote;
    if (!remote) return local;
    // Concurrent edits of the same card (both sides changed it since the last agreed snapshot):
    // the newer copy stays on the card and the other one travels beside it as `card.conflict` until the
    // user chooses or combines them. Nothing is discarded silently.
    const conflictMap = new Map();
    if (opts && isPlainObject(opts.base)) {
      const before = detectConflicts(opts.base, local, remote);
      const lIdx = new Map(), rIdx = new Map();
      local.columns.forEach(c => (c.cards || []).forEach(card => lIdx.set(card.uid, { card, colUid: c.uid })));
      remote.columns.forEach(c => (c.cards || []).forEach(card => rIdx.set(card.uid, { card, colUid: c.uid })));
      before.forEach(c => {
        const l = lIdx.get(c.uid), r = rIdx.get(c.uid);
        if (l && r) conflictMap.set(c.uid, { lc: l.card, lCol: l.colUid, rc: r.card, rCol: r.colUid });
      });
    }

    // Columns: merge headers by uid (newer updatedAt wins, deterministic tie-break).
    const cols = new Map();
    const addColumns = st => st.columns.forEach(c => {
      const cur = cols.get(c.uid);
      if (!cur) { cols.set(c.uid, { ...c, cards: [] }); return; }
      const winner = newerVersion(cur, c);
      cols.set(c.uid, { ...winner, cards: [] });
    });
    addColumns(local);
    addColumns(remote);

    // Cards: merged globally by uid, NOT per column. A card that moved columns on one device exists in
    // two different columns with different timestamps; per-column merging would let the stale copy
    // resurrect in the old column. Instead we pick:
    //   content = the copy with the newer updatedAt (deterministic tie-break),
    //   location = the copy whose move is newest (movedAt, falling back to updatedAt); ties by uid order.
    const occurrences = new Map(); // card uid -> { card, colUid, moved, moveTs, upd, alt, altTs }
    // An unresolved conflict alternative (`card.conflict`) must survive every later merge round until the user
    // resolves it. A resolution bumps updatedAt + rev and clears `conflict`, so an old alternative only sticks
    // while its owner is at least as new as the winning copy (equal timestamps included: the plain copy that
    // lost the tie-break must not silently drop the alternative the other copy carried).
    const consider = (state) => {
      state.columns.forEach(col => {
        col.cards.forEach(card => {
          const hasMove = (card.movedAt || 0) > 0;
          const moveTs = hasMove ? card.movedAt : 0;
          const upd = card.updatedAt || 0;
          const cur = occurrences.get(card.uid);
          if (!cur) {
            occurrences.set(card.uid, { card, colUid: col.uid, moved: hasMove, moveTs, upd, alt: card.conflict || null, altTs: card.conflict ? upd : -1 });
            return;
          }
          // Keep the newest conflict alternative seen on either copy (deterministic on ties).
          if (card.conflict && (upd > cur.altTs || (upd === cur.altTs && stableStringify(card.conflict) > stableStringify(cur.alt || null)))) {
            cur.alt = card.conflict; cur.altTs = upd;
          }
          const cardWinner = newerVersion(cur.card, card);
          let locCol = cur.colUid;
          let moved = cur.moved;
          let bestMove = cur.moveTs;
          if (hasMove) {
            // A real move always beats a copy that was only edited elsewhere (even if the edit is newer).
            if (!cur.moved || moveTs > cur.moveTs || (moveTs === cur.moveTs && col.uid > cur.colUid)) locCol = col.uid;
            moved = true;
            bestMove = Math.max(cur.moveTs, moveTs);
          } else if (!cur.moved) {
            // Legacy / never-moved copies: the newer copy decides where the card lives.
            if (upd > cur.upd || (upd === cur.upd && col.uid > cur.colUid)) locCol = col.uid;
          }
          occurrences.set(card.uid, { card: cardWinner, colUid: locCol, moved, moveTs: bestMove, upd: Math.max(cur.upd, upd), alt: cur.alt, altTs: cur.altTs });
        });
      });
    };
    consider(local);
    consider(remote);

    const byUid = new Map(Array.from(cols.values()).map(c => [c.uid, c]));
    occurrences.forEach(o => {
      const col = byUid.get(o.colUid);
      if (!col || col.deleted) return;
      // Keep the move timestamp on the merged card so the known location travels to every device.
      if (o.moved) o.card.movedAt = Math.max(o.moveTs, o.card.movedAt || 0);
      // Carry the unresolved alternative forward unless the winning copy is strictly newer (a real resolution).
      if (!o.card.conflict && !o.card.deleted && o.alt && (o.card.updatedAt || 0) <= o.altTs) {
        const alt = sanitizeConflict(o.alt);
        if (alt) o.card.conflict = alt;
      }
      col.cards.push(o.card);
    });
    // Rescue live cards whose winning location was a deleted column (e.g. delete column on one device, move/edit on other).
    occurrences.forEach(o => {
      const col = byUid.get(o.colUid);
      if (col && !col.deleted) return;
      if (o.card.deleted) return;
      const firstLive = Array.from(cols.values()).find(c => !c.deleted);
      if (firstLive) firstLive.cards.push(o.card);
    });

    const columns = Array.from(cols.values()).map(c => {
      if (c.deleted) return { ...c, cards: [] };
      return c;
    });

    const merged = { columns, nextId: 1, schemaVersion: SYNC_SCHEMA_VERSION };
    ensureLockedColumns(merged);
    assignIds(merged);

    if (conflictMap.size > 0) {
      const cardIndex = new Map();
      merged.columns.forEach(col => (col.cards || []).forEach(card => cardIndex.set(card.uid, { card, col })));
      conflictMap.forEach((pair, uid) => {
        const lc = pair.lc, rc = pair.rc;
        const hit = cardIndex.get(uid);
        if (!lc || !rc || !hit) return;
        const target = hit.card;
        // Newer version wins the card body; a deletion never silently beats an edited copy.
        let main = newerVersion(lc, rc), alt = main === lc ? rc : lc;
        let swapped = false;
        if (main.deleted && !alt.deleted) { const t = main; main = alt; alt = t; swapped = true; }
        if (swapped) {
          // The surviving edited copy decides where the card lives.
          const wantCol = (main === lc) ? pair.lCol : pair.rCol;
          const dest = merged.columns.find(c => c && c.uid === wantCol && !c.deleted);
          if (dest && dest !== hit.col && !dest.cards.includes(target)) {
            hit.col.cards = hit.col.cards.filter(c => c !== target);
            dest.cards.push(target);
          }
        }
        // Snapshot the other version BEFORE touching target: in the delete-vs-edit swap the other copy is target itself.
        const other = conflictFromCard(alt);
        const content = cardContent(main);
        target.title = content.title;
        target.desc = content.desc;
        target.priority = content.priority;
        target.due = content.due;
        target.dueTime = content.dueTime;
        target.remind = content.remind;
        target.labels = content.labels.slice();
        target.checklist = content.checklist.map(i => ({ text: i.text, done: i.done }));
        if (typeof main.sound === 'string') target.sound = main.sound;
        target.updatedAt = main.updatedAt || target.updatedAt;
        target.rev = main.rev || 1;
        if (target.deleted) delete target.deleted;
        if (other) target.conflict = other;
      });
    }
    return merged;
  }

  /** True when two states describe exactly the same board (used to skip redundant renders/writes). */
  function statesEqual(a, b) {
    if (!a || !b) return false;
    try { return stableStringify(normalizeForMerge(a)) === stableStringify(normalizeForMerge(b)); }
    catch (e) { return false; }
  }

  /** Strip tombstones that are no longer needed (older than TTL). */
  function pruneTombstones(state, now) {
    const t = typeof now === 'number' ? now : Date.now();
    const cutoff = t - TOMBSTONE_TTL_MS;
    if (!state || !Array.isArray(state.columns)) return state;
    state.columns.forEach(col => {
      if (!Array.isArray(col.cards)) return;
      col.cards = col.cards.filter(c => !(c.deleted && c.updatedAt && c.updatedAt < cutoff));
    });
    state.columns = state.columns.filter(col => !(col.deleted && col.updatedAt && col.updatedAt < cutoff));
    return state;
  }

  function createCard(overrides) {
    const t = typeof overrides === 'object' && overrides && typeof overrides.now === 'number' ? overrides.now : Date.now();
    const base = {
      id: 0, uid: makeUid('c_'), title: '', desc: '', priority: 'medium', due: '', dueTime: '09:00',
      remind: false, sound: 'chime1', labels: [], checklist: [], createdAt: t, order: t, updatedAt: t
    };
    if (isPlainObject(overrides)) {
      const o = { ...overrides };
      delete o.now;
      return { ...base, ...o };
    }
    return base;
  }

  function createColumn(overrides) {
    const t = typeof overrides === 'object' && overrides && typeof overrides.now === 'number' ? overrides.now : Date.now();
    const base = { id: 0, uid: makeUid('col_'), key: '', stage: null, locked: false, title: '', createdAt: t, order: t, updatedAt: t, rev: 1, cards: [] };
    if (isPlainObject(overrides)) {
      const o = { ...overrides };
      delete o.now;
      return { ...base, ...o };
    }
    return base;
  }

  function sortKeyNewest(items) {
    return items.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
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
  // v14: restoring an automatic backup must never silently drop newer work. The backup is merged with the
  // current board as "older base + newer current": cards added or edited after the backup stay, while items
  // the backup has and the current board doesn't (deleted by mistake, etc.) come back from the backup.
  function restoreBoardFromBackup(backupRaw, currentRaw) {
    const backup = sanitizeState(backupRaw);
    if (!backup) return null;
    const current = sanitizeState(currentRaw);
    if (!current) return backup;
    return sanitizeState(mergeStates(backup, current)) || backup;
  }

  // How many cards/columns on the current board are newer than (or missing from) the given backup.
  // Shown to the user before restoring so "nothing newer is lost" is a visible promise, not a guess.
  function countNewerSinceBackup(backupRaw, currentRaw) {
    const backup = sanitizeState(backupRaw);
    const current = sanitizeState(currentRaw);
    if (!backup || !current) return 0;
    const b = boardSignatures(backup);
    const c = boardSignatures(current);
    let n = 0;
    Object.keys(c.cards).forEach(uid => {
      const bs = b.cards[uid];
      if (!bs || bs.s !== c.cards[uid].s || bs.c !== c.cards[uid].c) n++;
    });
    Object.keys(c.cols).forEach(uid => { if (b.cols[uid] !== c.cols[uid]) n++; });
    return n;
  }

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

    // A file saved by a newer app version may contain fields this version would cut off: refuse it clearly
    // instead of silently importing a lossy board. Older versions (v10–v13 files) are accepted and upgraded.
    const declared = Number(data.schemaVersion != null ? data.schemaVersion : stateCandidate.schemaVersion);
    if (Number.isFinite(declared) && declared > SYNC_SCHEMA_VERSION) return { ok: false, error: 'newerVersion' };
    // Refuse a file that is larger than this app can keep (instead of silently cutting cards/columns off).
    if (Array.isArray(stateCandidate.columns)) {
      if (stateCandidate.columns.length > LIMITS.columns) return { ok: false, error: 'tooManyColumns' };
      for (const col of stateCandidate.columns) {
        if (col && Array.isArray(col.cards) && col.cards.length > LIMITS.cardsPerColumn) return { ok: false, error: 'tooManyCards' };
      }
    }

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
    // v14: keyed by the stable card uid (numeric ids can be re-numbered after merging two devices), so the
    // same reminder is never fired twice and an unrelated card with a recycled id never inherits its 'seen' mark.
    return `${card.uid || ('id_' + card.id)}|${card.due}|${normalizeTime(card.dueTime, '09:00')}`;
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
    LOCKED_COLUMNS, DEFAULT_SETTINGS, MAX_CUSTOM_SOUND_BYTES, REMINDER_GRACE_MS, LIMITS,
    SAFE_ID_RE, SAFE_UID_RE, SYNC_SCHEMA_VERSION, TOMBSTONE_TTL_MS,
    makeUid, isSafeUid, toNonNegInt, stableStringify,
    isPlainObject, escapeHtml,
    toFaDigits, toEnDigits,
    toJalali, toGregorian, isJalaliLeapYear, jalaliMonthLength,
    isValidJalaliDate, isValidIsoDate, jalaliToIso, isoToJalali, isoToJalaliStr,
    formatJalaliTyping, jalaliStrToIso, normalizeTime,
    sanitizeCard, sanitizeColumn, sanitizeState, ensureLockedColumns, computeNextId, assignIds,
    activeColumns, activeCards, findCard, mergeStates, statesEqual, pruneTombstones,
    createCard, createColumn, legacyCardUid, legacyColUid, lockedColUid,
    cardContent, contentSig, cardStateSig, sanitizeConflict, conflictFromCard,
    boardSignatures, detectConflicts, resolveConflict,
    restoreBoardFromBackup, countNewerSinceBackup,
    sanitizeCustomSounds, sanitizeSettings, parseBackup,
    cardDueTimestamp, reminderKey, evaluateReminder
  };
});
