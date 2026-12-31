'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../logic.js');

const v10Board = () => ({
  columns: [
    { id: 1, key: 'todo', title: '', stage: 1, locked: true, cards: [
      { id: 1, title: 'A', priority: 'high', labels: ['blue'], checklist: [{ text: 'x', done: true }] },
      { id: 2, title: 'B', priority: 'medium', labels: [] }
    ] },
    { id: 2, key: 'doing', title: '', stage: 2, locked: true, cards: [{ id: 3, title: 'C', priority: 'low', labels: [] }] },
    { id: 3, key: 'done', title: '', stage: 3, locked: true, cards: [] }
  ],
  nextId: 4
});

test('v10 board is upgraded with stable uids and timestamps', () => {
  const s = L.sanitizeState(v10Board());
  assert.equal(s.columns.length, 3);
  assert.equal(s.columns[0].uid, 'locked_todo');
  const a = s.columns[0].cards[0];
  assert.equal(a.uid, 'legacy_c_1');
  assert.equal(a.updatedAt, 0);
  assert.equal(a.title, 'A');
  assert.equal(a.checklist[0].done, true);
  assert.deepEqual(s.columns[0].cards.map(c => c.id), [1, 2]);
  assert.equal(s.nextId, 4);
});

test('sanitizeState rejects garbage without throwing', () => {
  assert.equal(L.sanitizeState(null), null);
  assert.equal(L.sanitizeState({ columns: 'x' }), null);
  assert.equal(L.sanitizeState({ columns: [] }), null);
  const s = L.sanitizeState({ columns: [{ id: 'bad', cards: [null, 5, { id: 'x', title: 3, priority: 'nope', labels: ['zzz', 'blue'], due: '2026-13-40', checklist: 'no' }] }] });
  assert.ok(s && s.columns.length >= 3);
  const allCards = s.columns.flatMap(c => c.cards);
  assert.equal(allCards.length, 1);
  assert.equal(allCards[0].title, '3');
  assert.equal(allCards[0].priority, 'medium');
  assert.deepEqual(allCards[0].labels, ['blue']);
  assert.equal(allCards[0].due, '');
});

test('missing classic columns are recreated and stay ordered todo, doing, done', () => {
  const s = L.sanitizeState({ columns: [{ id: 9, uid: 'col_x', title: 'بک‌لاگ', cards: [] }] });
  assert.deepEqual(s.columns.map(c => c.key || 'custom'), ['todo', 'doing', 'done', 'custom']);
  assert.equal(s.columns[3].title, 'بک‌لاگ');
  assert.equal(s.columns[3].uid, 'col_x');
});

test('legacy new-card created offline on v10 survives a newer cloud edit to another card', () => {
  const T0 = Date.now();
  const local = L.sanitizeState(v10Board(), { now: T0 });
  // device edits card 1 -> gets timestamp
  local.columns[0].cards[0].title = 'A (offline edit)';
  local.columns[0].cards[0].updatedAt = T0 - 5000;
  local.columns[0].cards.push(L.createCard({ id: local.nextId++, title: 'Offline new', createdAt: T0 - 4900, order: T0 - 4900, updatedAt: T0 - 4900 }));

  const remote = L.sanitizeState(v10Board(), { now: T0 });
  remote.columns[0].cards[1].title = 'B (cloud edit)';
  remote.columns[0].cards[1].updatedAt = T0 - 6000;
  remote.columns[1].cards[0].deleted = true;
  remote.columns[1].cards[0].updatedAt = T0 - 5500;

  const m = L.sanitizeState(L.mergeStates(local, remote));
  const byUid = Object.fromEntries(m.columns.flatMap(c => c.cards).map(c => [c.uid, c]));
  assert.equal(byUid['legacy_c_1'].title, 'A (offline edit)');
  assert.equal(byUid['legacy_c_2'].title, 'B (cloud edit)');
  assert.equal(byUid['legacy_c_3'].deleted, true);
  assert.ok(Object.values(byUid).some(c => c.title === 'Offline new' && !c.deleted));
  // legacy cards that never changed stay at updatedAt 0
  assert.equal(byUid['legacy_c_1'].updatedAt, T0 - 5000);
});

test('merge is commutative and deterministic', () => {
  const a = L.sanitizeState(v10Board());
  a.columns[0].cards[0].title = 'X'; a.columns[0].cards[0].updatedAt = 100;
  const b = L.sanitizeState(v10Board());
  b.columns[0].cards[0].title = 'Y'; b.columns[0].cards[0].updatedAt = 100;
  const ab = L.mergeStates(a, b), ba = L.mergeStates(b, a);
  assert.ok(L.statesEqual(ab, ba));
  assert.equal(L.mergeStates(ab, a).columns[0].cards[0].title, ab.columns[0].cards[0].title);
});

test('a delete tombstone is not undone by an older copy of the card', () => {
  const local = L.sanitizeState(v10Board());
  const remote = L.sanitizeState(v10Board());
  const c = local.columns[0].cards[0];
  c.deleted = true; c.title = ''; c.updatedAt = 2000;
  const m = L.mergeStates(local, remote);
  const card = m.columns.flatMap(c => c.cards).find(x => x.uid === 'legacy_c_1');
  assert.equal(card.deleted, true);
  assert.equal(card.title, '');
});

test('re-adding an edited card after delete wins when its timestamp is newer (undo)', () => {
  const local = L.sanitizeState(v10Board());
  const remote = L.sanitizeState(v10Board());
  remote.columns[0].cards[0].deleted = true; remote.columns[0].cards[0].updatedAt = 2000;
  local.columns[0].cards[0].title = 'restored'; local.columns[0].cards[0].updatedAt = 3000;
  const m = L.mergeStates(local, remote);
  const card = m.columns.flatMap(c => c.cards).find(x => x.uid === 'legacy_c_1');
  assert.equal(card.deleted, undefined);
  assert.equal(card.title, 'restored');
});

test('old tombstones are pruned after TTL', () => {
  const s = L.sanitizeState(v10Board(), { now: 1000 });
  s.columns[0].cards[0].deleted = true; s.columns[0].cards[0].updatedAt = 1000;
  const future = 1000 + L.TOMBSTONE_TTL_MS + 1;
  const pruned = L.sanitizeState(s, { now: future });
  assert.equal(pruned.columns.flatMap(c => c.cards).some(c => c.uid === 'legacy_c_1'), false);
  assert.ok(L.pruneTombstones(s, future));
});

test('two cards with the same uid are deduplicated', () => {
  const s = L.sanitizeState({ columns: [{ id: 1, key: 'todo', cards: [
    { id: 1, uid: 'dup_uid_1', title: 'first' }, { id: 2, uid: 'dup_uid_1', title: 'second' }] }] });
  const cards = s.columns[0].cards;
  assert.equal(cards.length, 1);
  assert.equal(cards[0].title, 'first');
});

test('helper queries ignore deleted columns and cards', () => {
  const s = L.sanitizeState(v10Board());
  s.columns[0].cards[0].deleted = true;
  assert.equal(L.activeCards(s.columns[0]).length, 1);
  assert.equal(L.findCard(s, 1), null);
  assert.ok(L.findCard(s, 2));
  s.columns[1].deleted = true;
  assert.equal(L.activeColumns(s).length, 2);
});

test('progress / dashboard / date logic still behaves as in v10', () => {
  assert.equal(L.toJalali(2026, 12, 30).jy, 1405);
  assert.equal(L.toJalali(2026, 12, 30).jm, 10);
  assert.equal(L.toJalali(2026, 12, 30).jd, 9);
  assert.equal(L.formatJalaliTyping('14050713'), '۱۴۰۵/۰۷/۱۳');
  assert.equal(L.jalaliStrToIso('1405/07/13'), '2026-10-05');
  assert.equal(L.parseBackup(JSON.stringify(v10Board()), {}).ok, true);
  assert.equal(L.parseBackup('{"columns":"nope"}', {}).ok, false);
  assert.equal(L.parseBackup('not json', {}).ok, false);
  assert.equal(L.jalaliStrToIso('1405/13/40') || '', '');
});
