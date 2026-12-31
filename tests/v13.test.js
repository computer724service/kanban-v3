'use strict';
// Static, logic and security checks for Kanban v13 (rounds 1, 3, 5, 6, 7 and 10 of the challenger audit, carried over from v12).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../logic.js');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const clone = o => JSON.parse(JSON.stringify(o));
const mkBoard = (cards = [], extraCols = []) => ({
  schemaVersion: L.SYNC_SCHEMA_VERSION, nextId: 1000,
  columns: [
    { id: 1, uid: 'locked_todo', key: 'todo', stage: 1, locked: true, title: '', createdAt: 0, order: 0, updatedAt: 0, cards: clone(cards) },
    { id: 2, uid: 'locked_doing', key: 'doing', stage: 2, locked: true, title: '', createdAt: 0, order: 0, updatedAt: 0, cards: [] },
    { id: 3, uid: 'locked_done', key: 'done', stage: 3, locked: true, title: '', createdAt: 0, order: 0, updatedAt: 0, cards: [] },
    ...clone(extraCols)
  ]
});
const allCards = st => st.columns.filter(c => !c.deleted).flatMap(c => c.cards || []).filter(c => !c.deleted);

// ---------- Round 1: demanding employer – version & delivery consistency ----------
test('R1 a) version 14 is consistent in app, manifest, service worker, package and lockfile', () => {
  assert.match(read('app.js'), /const APP_VERSION = '14';/);
  assert.equal(JSON.parse(read('manifest.json')).version, '14');
  assert.match(read('sw.js'), /const CACHE_NAME = 'kanban-v14';/);
  assert.equal(JSON.parse(read('package.json')).version, '14.0.0');
  assert.equal(JSON.parse(read('package-lock.json')).version, '14.0.0');
  assert.equal(JSON.parse(read('package-lock.json')).packages[''].version, '14.0.0');
  assert.match(read('i18n.js'), /versionLabel: 'نسخه ۱۴'/);
  assert.match(read('i18n.js'), /versionLabel: 'Version 14'/);
  assert.ok(!/versionLabel: 'نسخه ۱۳'/.test(read('i18n.js')));
  assert.match(read('logic.js'), /const SYNC_SCHEMA_VERSION = 14;/);
  assert.match(read('index.html'), /<title>کانبان پارسا — نسخه ۱۴<\/title>/);
  // The document title carries the version too (i18n applyLanguage), so a stale cached copy is obvious in the tab.
  assert.match(read('i18n.js'), /document\.title = \(i18n\[lang\]\.appTitle \|\| 'Kanban Parsa'\) \+ ' — ' \+ \(i18n\[lang\]\.versionLabel \|\| ''\)/);
});

test('R1 b) the real firebase-config.js is present, valid and not a placeholder (values never printed)', () => {
  const cfg = read('firebase-config.js');
  assert.ok(!/YOUR_[A-Z_]+/.test(cfg), 'real config must not contain placeholders');
  const sandbox = { window: {} };
  vm.runInNewContext(cfg, sandbox);
  const c = sandbox.window.KANBAN_FIREBASE_CONFIG;
  assert.equal(typeof c.apiKey, 'string');
  assert.ok(c.apiKey.length > 10 && !/YOUR_/.test(c.apiKey));
  assert.ok(c.projectId && /\.firebaseapp\.com$/.test(c.authDomain));
  // The example file is only a template.
  assert.match(read('firebase-config.example.js'), /YOUR_FIREBASE_WEB_API_KEY/);
  assert.match(read('firebase-config.example.js'), /Kanban Parsa v14/);
});

test('R1 c) truthful limits are documented (no "last write wipes the board" claim left)', () => {
  const setup = read('SETUP-FIREBASE.md');
  assert.ok(!/آخرین ذخیره ممکن است تغییر قبلی را جایگزین کند/.test(setup), 'old last-write-wins text must be gone');
  assert.match(setup, /تراکنش/);
  assert.match(setup, /محدودیت صادقانه/);
  assert.match(read('README.md'), /v14/);
  assert.match(read('CHANGELOG.md'), /نسخه ۱۴/);
});

test('R1 d) every UI translation key referenced by the HTML/JS exists in both languages', () => {
  const i18nSrc = read('i18n.js');
  const ctx = { window: {}, localStorage: { getItem: () => null, setItem() {} }, document: { documentElement: {}, querySelectorAll: () => [], getElementById: () => null, querySelector: () => null }, console };
  vm.runInNewContext(i18nSrc + '\nwindow.__dict = i18n;', ctx);
  const dict = ctx.window.__dict;
  const faKeys = Object.keys(dict.fa).sort();
  const enKeys = Object.keys(dict.en).sort();
  assert.deepEqual(faKeys, enKeys, 'fa/en key sets must match');
  const html = read('index.html');
  const htmlKeys = new Set();
  for (const m of html.matchAll(/data-i18n(?:-placeholder|-aria-label|-title)?="([^"]+)"/g)) htmlKeys.add(m[1]);
  for (const f of ['app.js', 'firebase-sync.js']) {
    const src = read(f);
    for (const m of src.matchAll(/\bt\('([A-Za-z0-9_]+)'\)/g)) htmlKeys.add(m[1]);
    for (const m of src.matchAll(/status\('([A-Za-z0-9_]+)'/g)) htmlKeys.add(m[1]);
  }
  const missing = [...htmlKeys].filter(k => !(k in dict.fa));
  assert.deepEqual(missing, [], 'missing translation keys: ' + missing.join(','));
});

test('R1 e) no user-facing Persian string leaks raw English technical words', () => {
  const ctx = { window: {}, localStorage: { getItem: () => null, setItem() {} }, document: { documentElement: {}, querySelectorAll: () => [], getElementById: () => null, querySelector: () => null }, console };
  vm.runInNewContext(read('i18n.js') + '\nwindow.__dict = i18n;', ctx);
  const bad = [];
  for (const [k, v] of Object.entries(ctx.window.__dict.fa)) {
    if (/Firebase|AuthError|auth\/|firestore|apiKey/i.test(v)) bad.push(k);
  }
  assert.deepEqual(bad, []);
});

// ---------- Round 3: power user – deterministic helpers ----------
test('R3 a) Jalali typing helper, ISO conversion and limits behave deterministically', () => {
  assert.equal(L.isoToJalaliStr('2026-12-30'), '۱۴۰۵/۱۰/۰۹');
  assert.equal(L.toEnDigits(L.isoToJalaliStr('2026-12-30')), '1405/10/09');
  assert.equal(L.toEnDigits(L.formatJalaliTyping('14050713')), '1405/07/13');
  assert.equal(L.toEnDigits(L.formatJalaliTyping('۱۴۰۵/۷/۳')), '1405/07/03');
  assert.equal(L.toFaDigits('123'), '۱۲۳');
  assert.equal(L.toEnDigits('۱۲۳'), '123');
  assert.equal(L.SYNC_SCHEMA_VERSION, 14);
  // formatDate in app.js is locale-independent and uses Persian digits in fa
  const app = read('app.js');
  assert.ok(!/toLocaleDateString/.test(app), 'date display must not depend on browser locale');
  assert.match(app, /function fmtNum\(n\)/);
  assert.match(app, /function undoDeleteColumn\(\)/);
});

// ---------- Round 5: security ----------
test('R5 a) hostile card input is sanitized: truncated lengths, label whitelist, safe uid, no prototype pollution', () => {
  const hostile = JSON.parse(JSON.stringify({
    id: 5, uid: '../../etc/passwd', title: 'x'.repeat(500), desc: '<img src=x onerror=alert(1)>'.repeat(600),
    labels: ['blue', 'blue', 'green', 'pink', '"><script>', 'red'],
    priority: 'DROP TABLE', checklist: Array.from({ length: 350 }, (_, i) => ({ text: String(i).repeat(20), done: false })),
    due: 'not-a-date', updatedAt: 'NaN', __proto__: { polluted: 'yes' }
  }));
  const card = L.sanitizeCard(hostile, 1, 0);
  assert.equal(card.title.length, L.LIMITS.title);
  assert.equal(card.desc.length, L.LIMITS.desc);
  assert.equal(card.checklist.length, L.LIMITS.checklistItems);
  assert.ok(card.checklist.every(i => i.text.length <= L.LIMITS.checklistItem));
  assert.deepEqual(card.labels, ['blue', 'green', 'red']);
  assert.equal(card.priority, 'medium');
  assert.match(card.uid, L.SAFE_UID_RE);
  assert.equal(card.updatedAt, 0);
  assert.notEqual({}.polluted, 'yes');
});

test('R5 b) escapeHtml neutralises script payloads', () => {
  const s = L.escapeHtml('<script>alert("x")</script> & \'q\'');
  assert.ok(!/<script>/.test(s));
  assert.ok(s.includes('&lt;script&gt;'));
  assert.ok(s.includes('&amp;'));
});

test('R5 c) sanitizeState enforces caps, fixes ids and never trusts raw structure', () => {
  const cols = Array.from({ length: 140 }, (_, i) => ({ id: i + 1, uid: 'col_ok' + i, title: 'c' + i, cards: Array.from({ length: 1100 }, (_, j) => ({ id: j + 1, title: 't' })) }));
  const st = L.sanitizeState({ columns: cols, nextId: 'NaN' });
  assert.ok(st.columns.length <= L.LIMITS.columns + 3);
  for (const c of st.columns) assert.ok(c.cards.length <= L.LIMITS.cardsPerColumn);
  assert.ok(Number.isInteger(st.nextId) && st.nextId > 0);
  const broken = L.sanitizeState('not an object');
  assert.equal(broken, null);
  const card = L.sanitizeState(mkBoard([{ id: 1, uid: 'c_dup00001', title: 'old', updatedAt: 5 }, { id: 2, uid: 'c_dup00001', title: 'newer', updatedAt: 9 }, { id: 3, uid: 'c_other001', title: 'ok', updatedAt: 1 }]));
  assert.equal(allCards(card).filter(c => c.uid === 'c_dup00001').length, 1, 'duplicate uids collapsed');
  assert.equal(allCards(card).find(c => c.uid === 'c_dup00001').title, 'newer', 'newer duplicate wins');
});

test('R5 d) Firestore rules are owner-only and CSP blocks inline/eval scripts; HTML has no inline handlers', () => {
  const rules = read('firestore.rules');
  // v14: the owner check lives in helper functions; the condition itself must still be uid == path userId.
  assert.match(rules, /request\.auth != null/);
  assert.match(rules, /request\.auth\.uid == userId/);
  assert.match(rules, /function isOwner\(userId\)\s*\{\s*return signedIn\(\) && request\.auth\.uid == userId;\s*\}/);
  for (const op of ['get', 'create', 'update']) {
    assert.match(rules, new RegExp('allow ' + op + ': if isOwner\\(userId\\)'), 'board ' + op + ' must require the owner');
  }
  assert.match(rules, /allow delete: if false/);
  assert.match(rules, /allow list: if false/);
  assert.match(rules, /keys\(\)\.hasOnly\(\['state', 'schemaVersion', 'clientId', 'clientUpdatedAt', 'updatedAt'\]\)/);
  assert.ok(!/allow\s+read,\s*write\s*:\s*if\s+true/.test(rules));
  assert.ok(!/\{\s*document\s*=\s*\*\*\s*\}/.test(rules), 'no catch-all rule');
  const html = read('index.html');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.ok(csp, 'CSP meta required');
  assert.match(csp[1], /script-src 'self'/);
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp[1]));
  assert.ok(!/script-src[^;]*unsafe-eval/.test(csp[1]));
  assert.match(csp[1], /object-src 'none'/);
  assert.ok(!/\sonclick="/i.test(html) && !/\sonerror="/i.test(html), 'no inline event handlers in HTML');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S/.test(html.replace(/<script type="application\/json"[\s\S]*?<\/script>/g, '')), 'no inline script code');
});

test('R5 e) imported backup text is size-limited and invalid backups are rejected without touching data', () => {
  const app = read('app.js');
  assert.match(app, /MAX_IMPORT_BYTES = 2 \* 1024 \* 1024/);
  assert.match(app, /file\.size > MAX_IMPORT_BYTES/);
  assert.match(app, /importTooLarge/);
  assert.match(app, /confirmImport/);
  assert.equal(L.parseBackup('{broken', L.DEFAULT_SETTINGS).ok, false);
  assert.equal(L.parseBackup('null', L.DEFAULT_SETTINGS).ok, false);
  const good = L.parseBackup(JSON.stringify({ state: mkBoard([{ id: 1, title: 'a' }]), settings: { lang: 'en' } }), L.DEFAULT_SETTINGS);
  assert.equal(good.ok, true);
  assert.equal(good.settings.lang, 'en');
});

// ---------- Round 6: backend / sync – concurrency & conflict logic ----------
test('R6 a) edit on one device + card moved on the other: new column AND new text both survive', () => {
  const uid = 'c_move0001';
  // Device A moves the card to "doing" at t=200 (no other change).
  const a = mkBoard([]);
  a.columns[1].cards.push({ id: 1, uid, title: 'old', updatedAt: 200, createdAt: 100, order: 200, movedAt: 200 });
  // Device B edited the title later at t=300 but still has it in "todo".
  const b = mkBoard([{ id: 1, uid, title: 'edited on B', updatedAt: 300, createdAt: 100, order: 100 }]);
  for (const [x, y] of [[a, b], [b, a]]) {
    const m = L.mergeStates(x, y);
    assert.equal(m.columns[1].cards.length, 1, 'card must stay in the moved column');
    assert.equal(m.columns[1].cards[0].title, 'edited on B', 'newer edit must win for content');
    assert.equal(m.columns[0].cards.length, 0, 'old column must not get a stale copy back');
    assert.equal(m.columns[1].cards[0].movedAt, 200, 'move timestamp is carried forward');
    // a later round-trip merge of the merged state with either side stays stable
    assert.ok(L.statesEqual(L.mergeStates(m, b), m));
  }
});

test('R6 b) two devices moving the same card to different columns: the latest move wins on both', () => {
  const uid = 'c_move0002';
  const a = mkBoard([]); a.columns[1].cards.push({ id: 1, uid, title: 'x', updatedAt: 100, movedAt: 500, order: 500 });
  const b = mkBoard([]); b.columns[2].cards.push({ id: 1, uid, title: 'x', updatedAt: 100, movedAt: 400, order: 400 });
  const m1 = L.mergeStates(a, b), m2 = L.mergeStates(b, a);
  assert.ok(L.statesEqual(m1, m2), 'merge must be commutative');
  assert.equal(m1.columns[1].cards.length, 1);
  assert.equal(m1.columns[2].cards.length, 0);
});

test('R6 c) simultaneous deletes and creates on two devices both survive', () => {
  const gone = { id: 1, uid: 'c_gone0001', title: 'old', updatedAt: 1000, deleted: true };
  const a = mkBoard([gone]); a.columns[0].cards.push({ id: 2, uid: 'c_new00001', title: 'from A', updatedAt: 1100 });
  const b = mkBoard([{ id: 1, uid: 'c_gone0001', title: 'old', updatedAt: 100, deleted: true }]);
  b.columns[0].cards.push({ id: 3, uid: 'c_new00002', title: 'from B', updatedAt: 1200 });
  const m = L.mergeStates(a, b);
  const titles = allCards(m).map(c => c.title).sort();
  assert.deepEqual(titles, ['from A', 'from B']);
  assert.ok(!allCards(m).some(c => c.uid === 'c_gone0001'), 'delete tombstone wins over stale live copy');
});

test('R6 d) deleted column: cards in it stay deleted; a card edited on another device is rescued to a live column', () => {
  const colUid = 'col_custom001';
  const colA = { id: 7, uid: colUid, key: '', stage: null, locked: false, title: 'Ideas', createdAt: 10, order: 10, updatedAt: 500, deleted: true, cards: [] };
  const a = mkBoard([], [colA]);
  const colB = { id: 7, uid: colUid, key: '', stage: null, locked: false, title: 'Ideas', createdAt: 10, order: 10, updatedAt: 100, deleted: false, cards: [{ id: 20, uid: 'c_rescue001', title: 'keep me', createdAt: 10, updatedAt: 600, order: 600 }] };
  const b = mkBoard([], [colB]);
  const m = L.mergeStates(a, b);
  const c = m.columns.find(x => x.uid === colUid);
  assert.ok(c.deleted, 'column delete (newer) wins');
  const rescued = allCards(m).find(x => x.uid === 'c_rescue001');
  assert.ok(rescued, 'live card edited after column delete must not vanish silently');
});

test('R6 e) identical timestamps converge deterministically regardless of merge order', () => {
  const mk = (title, order) => mkBoard([{ id: 1, uid: 'c_tie00001', title, updatedAt: 777, createdAt: 5, order }]);
  const a = mk('alpha', 1), b = mk('beta', 2);
  const ab = L.mergeStates(a, b), ba = L.mergeStates(b, a);
  assert.ok(L.statesEqual(ab, ba));
  assert.ok(allCards(ab).length === 1);
  assert.equal(allCards(ab)[0].uid, 'c_tie00001');
});

test('R6 f) pending queue and last-uid keys are scoped per version and per account owner', () => {
  const src = read('firebase-sync.js');
  assert.match(src, /'kanban-v14-sync-pending'/);
  assert.match(src, /'kanban-v14-last-uid'/);
  assert.match(src, /'kanban-v14-client-id'/);
  assert.match(src, /'kanban-v14-pre-cloud-backup-'/);
  // v13..v10 keys are read-only legacy (queue + remembered account survive the upgrade), never written.
  for (const old of ['v13', 'v12', 'v11', 'v10']) assert.match(src, new RegExp(`'kanban-${old}-sync-pending'`));
  assert.ok(!/writeKey\('kanban-v1[0-3]-/.test(src), 'old keys are read-only legacy, never written');
  assert.match(src, /LEGACY_KEYS/);
  assert.match(src, /accountSwitching/);
  assert.match(src, /runTransaction/);
  assert.match(src, /kanbanCloudResetLocalForNewAccount/);
});

// ---------- Round 7: QA – garbage input, boundaries, error handling ----------
test('R7 a) mergeStates never throws on garbage input and returns a valid board', () => {
  for (const garbage of [null, undefined, 0, '', 'x', [], {}, { columns: 'nope' }, { columns: [null, 5, { cards: null }] }]) {
    const out = L.mergeStates(garbage, mkBoard());
    assert.ok(out && Array.isArray(out.columns));
    assert.equal(out.columns.filter(c => c.locked).length, 3);
    const out2 = L.mergeStates(mkBoard(), garbage);
    assert.ok(out2 && out2.columns.filter(c => c.locked).length === 3);
  }
});

test('R7 b) reminder boundary rules: early, in grace, past grace, already notified, invalid date', () => {
  const now = 1_800_000_000_000;
  const dueIso = L.isoToJalali ? null : null;
  // build a due timestamp via cardDueTimestamp using a real future date
  const dt = new Date(now + 60_000);
  const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  const card = { id: 1, uid: 'c_rem00001', due: iso, dueTime: '23:59', remind: true };
  const ts = L.cardDueTimestamp(card);
  if (ts != null) {
    assert.equal(L.evaluateReminder(card, ts - 1, {}, 86400000), null, 'not yet due');
    assert.equal(L.evaluateReminder({ ...card, due: 'bad' }, now, {}, 86400000), null);
  }
  const c2 = { ...card, due: iso, dueTime: '00:00' };
  const ts2 = L.cardDueTimestamp(c2);
  if (ts2 != null) {
    const fired = L.evaluateReminder(c2, ts2 + 1000, {}, 24 * 3600 * 1000);
    assert.ok(fired && fired.fire === true);
    const key = fired.key;
    assert.equal(L.evaluateReminder(c2, ts2 + 1000, { [key]: 1 }, 24 * 3600 * 1000), null, 'already notified');
    const late = L.evaluateReminder(c2, ts2 + 25 * 3600 * 1000, {}, 24 * 3600 * 1000);
    assert.ok(late && late.fire === false && late.markSeen === true, 'too late: marked seen, no spam');
  }
});

test('R7 c) storage write failure is surfaced and recoverable (no sticky failure flag)', () => {
  const app = read('app.js');
  assert.ok(!/saveState\.failed\) return false/.test(app), 'a temporary quota error must not block saving forever');
  assert.match(app, /showToast\(t\('toastSaveFailed'\)\)/);
  assert.match(app, /rotateAutoBackups\(\); \/\/ always enforce the cap/);
  assert.match(app, /force: true/);
});

test('R7 d) computeNextId and id assignment survive huge / negative / NaN ids', () => {
  const st = mkBoard([{ id: -5, title: 'neg' }, { id: '999999999999999999999', title: 'big' }]);
  const n = L.computeNextId(st);
  assert.ok(Number.isFinite(n) && n > 0);
  const clean = L.sanitizeState(st);
  assert.ok(clean.columns.flatMap(c => c.cards).every(c => Number.isInteger(c.id) && c.id > 0));
});

// ---------- Round 10: delivery – migration & docs ----------
test('R10 a) v11 data keys are kept and previous backups can still be listed/restored', () => {
  const app = read('app.js');
  assert.match(app, /STORAGE_KEY = 'kanban-parsa-v2-data'/);
  assert.match(app, /AUTOBACKUP_PREFIX = 'kanban-v14-autobackup-'/);
  assert.match(app, /LEGACY_AUTOBACKUP_PREFIXES = \['kanban-v13-autobackup-', 'kanban-v12-autobackup-', 'kanban-v11-autobackup-', 'kanban-v10-autobackup-'\]/);
  assert.match(app, /OWN_STORAGE_PREFIXES = \['kanban-v14-', 'kanban-v13-', 'kanban-v12-', 'kanban-v11-', 'kanban-v10-', 'kanban-parsa-v2-', 'parsa-lang'\]/);
  // Settings and data stay under the same long-lived keys, so v13/v12/v11/v10 users keep their board after upgrading.
  assert.ok(!/STORAGE_KEY = 'kanban-v14/.test(app));
});

test('R10 b) required documentation files exist and agree on version 14', () => {
  for (const f of ['README.md', 'SETUP-FIREBASE.md', 'CHANGELOG.md', 'firestore.rules', 'firebase-config.example.js', 'docs/v11-test-log.md', 'docs/v12-test-log.md', 'docs/v13-test-log.md', 'docs/v14-test-log.md']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), f + ' missing');
  }
  assert.match(read('CHANGELOG.md'), /^# تغییرات نسخه ۱۴/);
  assert.ok(read('SETUP-FIREBASE.md').includes('نسخه ۱۴'));
  assert.match(read('README.md'), /docs\/v14-test-log\.md/);
});

// ---------- v13 additions: stricter checks found during the v13 audit ----------
test('V13 a) capacity guards exist so a card/column can never be silently dropped by sanitizeState', () => {
  const app = read('app.js');
  assert.match(app, /function activeCardCount\(col\)/);
  assert.match(app, /if \(activeCardCount\(col\) >= LIMITS\.cardsPerColumn\)/);
  assert.match(app, /if \(activeColumns\(state\)\.length >= LIMITS\.columns\)/);
  assert.match(app, /showToast\(t\('columnFull'\)\)/);
  assert.match(app, /showToast\(t\('columnsFull'\)\)/);
  // The cap error is also reported when a drag lands on a full column.
  const dropSrc = app.slice(app.indexOf('function handleDrop'), app.indexOf('function handleDrop') + 1800);
  assert.ok(/cardsPerColumn/.test(dropSrc));
});

test('V13 b) Firestore rules allow only the owner\'s single board document', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /match \/users\/\{userId\}\/kanban\/board/);
  assert.ok(!/document=\{\*\*\}/.test(rules), 'no wildcard document match');
  assert.match(rules, /allow delete: if false;/);
});

test('V13 c) cloud SDK is loaded lazily: idle start does not initCloud; settings/online/remembered do', () => {
  const src = read('firebase-sync.js');
  const dom = src.slice(src.indexOf("document.addEventListener('DOMContentLoaded'"), src.indexOf("document.addEventListener('DOMContentLoaded'") + 800);
  assert.ok(/if \(remembered\(\)\) \{[\s\S]*scheduleIdle\(initCloud\)[\s\S]*status\('cloudStatusIdle', 'muted'\)/.test(dom), 'idle path for fresh visitors');
  assert.match(src, /window\.addEventListener\('kanban-open-settings'/);
  assert.match(src, /pendingIntent/);
});

test('V13 d) service worker: HTML network-first, JS/CSS/JSON stale-while-revalidate, fresh install', () => {
  const sw = read('sw.js');
  assert.match(sw, /e\.respondWith\(staleWhileRevalidate\(request\)\)/);
  assert.match(sw, /e\.respondWith\(networkFirst\(request, APP_SHELL\)\)/);
  assert.ok(!/const ASSETS = \[\s*'\.\/',/.test(sw), 'duplicate ./ precache entry removed');
  assert.match(sw, /cache: 'reload'/);
});
