'use strict';
// v14 — challenge round 7 (data / conflict): simultaneous edits on two devices are never lost silently,
// the user can pick a side or combine them, and deletion-vs-edit keeps the edited card alive.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../logic.js');

const CARD = 'c_000000000000000000000000000000000001';
function board(title, ts, cardExtra = {}) {
  return {
    columns: [
      { uid: 'col_00000000000000000000000000000000001', key: 'todo', locked: true, id: 1, uidForce: true, title: 'برای انجام', cards: [{ uid: CARD, id: 5, title, desc: 'توضیح', priority: 'medium', due: '', dueTime: '09:00', remind: false, labels: [], checklist: [], updatedAt: ts, rev: 1, ...cardExtra }] },
      { uid: 'col_00000000000000000000000000000000002', key: 'doing', locked: true, id: 2, title: 'در حال انجام', cards: [] },
      { uid: 'col_00000000000000000000000000000000003', key: 'done', locked: true, id: 3, title: 'انجام شد', cards: [] }
    ]
  };
}
const clean = b => L.sanitizeState(b, { prune: false });
const find = st => st.columns.flatMap(c => c.cards).find(c => c.uid === CARD);

test('simultaneous edits: newer body wins, the other version is kept as a pending conflict (not lost)', () => {
  const baseState = clean(board('متن اولیه', 100));
  const base = L.boardSignatures(baseState);
  const local = clean(board('عنوان دستگاه من', 200, { desc: 'توضیح من' }));
  const remote = clean(board('عنوان دستگاه دیگر', 300, { desc: 'توضیح دیگر' }));
  assert.equal(L.detectConflicts(base, local, remote).length, 1);

  const merged = L.mergeStates(local, remote, { base });
  const c = find(merged);
  assert.equal(c.title, 'عنوان دستگاه دیگر');
  assert.equal(c.desc, 'توضیح دیگر');
  assert.ok(c.conflict, 'conflict copy is present');
  assert.equal(c.conflict.title, 'عنوان دستگاه من');
  assert.equal(c.conflict.desc, 'توضیح من');
  assert.equal(c.conflict.rev, 1);
});

test('no conflict when only one side changed (or both made the same edit)', () => {
  const baseState = clean(board('متن اولیه', 100));
  const base = L.boardSignatures(baseState);
  const local = clean(board('فقط من', 200));
  assert.equal(L.detectConflicts(base, local, baseState).length, 0);
  const a = clean(board('یک تغییر مشترک', 200));
  const b = clean(board('یک تغییر مشترک', 300));
  assert.equal(L.detectConflicts(base, a, b).length, 0);
  const merged = L.mergeStates(a, b, { base });
  assert.equal(find(merged).conflict, undefined);
});

test('merge is deterministic with conflicts and survives sanitize (conflict is not stripped)', () => {
  const base = L.boardSignatures(clean(board('متن اولیه', 100)));
  const local = clean(board('من', 200));
  const remote = clean(board('دیگری', 300));
  const m1 = L.mergeStates(local, remote, { base });
  const m2 = L.mergeStates(remote, local, { base });
  assert.equal(L.statesEqual(m1, m2), true);
  const again = L.sanitizeState(m1, { prune: false });
  const c = find(again);
  assert.ok(c.conflict, 'conflict kept after sanitize');
  assert.equal(c.conflict.title, 'من');
});

test('resolveConflict "other" takes the other device version and clears the conflict', () => {
  const base = L.boardSignatures(clean(board('متن اولیه', 100)));
  const local = clean(board('من', 200, { desc: 'توضیح من' }));
  const remote = clean(board('دیگری', 300, { desc: 'توضیح دیگر', priority: 'high', labels: ['red'] }));
  const st = L.sanitizeState(L.mergeStates(local, remote, { base }));
  assert.equal(L.resolveConflict(st, CARD, 'other', 400), true);
  const c = find(st);
  assert.equal(c.conflict, undefined);
  assert.equal(c.title, 'من');
  assert.equal(c.desc, 'توضیح من');
  assert.equal(c.rev, 2);
  assert.equal(c.updatedAt, 400);
  assert.equal(L.resolveConflict(st, CARD, 'other', 500), false, 'nothing left to resolve');
});

test('resolveConflict "current" keeps this device body and only acknowledges the conflict', () => {
  const base = L.boardSignatures(clean(board('متن اولیه', 100)));
  const st = L.mergeStates(clean(board('من', 200)), clean(board('دیگری', 300)), { base });
  L.resolveConflict(st, CARD, 'current', 400);
  const c = find(st);
  assert.equal(c.title, 'دیگری');
  assert.equal(c.conflict, undefined);
  assert.equal(c.rev, 2);
});

test('resolveConflict "both" combines descriptions, checklist, labels and fills a missing due date', () => {
  const base = L.boardSignatures(clean(board('متن اولیه', 100)));
  const local = clean(board('من', 200, { desc: 'توضیح من', labels: ['red'], checklist: [{ text: 'الف', done: true }], due: '' }));
  const remote = clean(board('دیگری', 300, { desc: 'توضیح دیگر', labels: ['blue'], checklist: [{ text: 'الف', done: false }, { text: 'ب', done: false }], due: '2026-12-31', dueTime: '08:30' }));
  const st = L.sanitizeState(L.mergeStates(local, remote, { base }));
  assert.equal(L.resolveConflict(st, CARD, 'both', 400), true);
  const c = find(st);
  assert.equal(c.conflict, undefined);
  assert.ok(c.desc.includes('توضیح من') && c.desc.includes('توضیح دیگر'), 'both descriptions kept: ' + c.desc);
  assert.deepEqual(c.labels.slice().sort(), ['blue', 'red']);
  assert.deepEqual(c.checklist, [{ text: 'الف', done: true }, { text: 'ب', done: false }]);
  assert.equal(c.due, '2026-12-31');
  assert.equal(c.dueTime, '08:30');
});

test('delete on one device vs edit on the other: the edited card stays alive with a "deleted" alternative', () => {
  const base = L.boardSignatures(clean(board('متن اولیه', 100)));
  const local = clean(board('ویرایش من', 200));
  const remote = clean(board('', 300, { deleted: true }));
  for (const merged of [L.mergeStates(local, remote, { base }), L.mergeStates(remote, local, { base })]) {
    const c = find(merged);
    assert.ok(c, 'card is still present');
    assert.notEqual(c.deleted, true);
    assert.equal(c.title, 'ویرایش من');
    assert.equal(c.conflict.deleted, true);
    const st = L.sanitizeState(merged);
    L.resolveConflict(st, CARD, 'other', 400);
    const gone = find(st);
    assert.equal(gone.deleted, true);
    assert.equal(gone.conflict, undefined);
  }
  const keep = L.sanitizeState(L.mergeStates(local, remote, { base }));
  L.resolveConflict(keep, CARD, 'current', 400);
  assert.notEqual(find(keep).deleted, true);
  assert.equal(find(keep).title, 'ویرایش من');
});

test('conflict logic is inert without a base snapshot (older callers keep last-write-wins)', () => {
  const m = L.mergeStates(clean(board('من', 200)), clean(board('دیگری', 300)));
  assert.equal(find(m).conflict, undefined);
  assert.equal(find(m).title, 'دیگری');
});

test('a conflict travelling alone (other copy unchanged) is preserved through merge and sanitize', () => {
  const base = L.boardSignatures(clean(board('متن اولیه', 100)));
  const withConflict = L.mergeStates(clean(board('من', 200)), clean(board('دیگری', 300)), { base });
  const untouched = L.sanitizeState(withConflict);
  const mergedAgain = L.mergeStates(untouched, clean(board('متن اولیه', 100)), { base });
  const c = find(mergedAgain);
  assert.equal(c.title, 'دیگری');
  assert.ok(c.conflict && c.conflict.title === 'من', 'conflict survives a later sync');
});

test('parseBackup refuses files from a newer schema and accepts v13 files', () => {
  assert.equal(L.parseBackup(JSON.stringify({ schemaVersion: 15, state: board('x', 100) })).error, 'newerVersion');
  const ok = L.parseBackup(JSON.stringify({ app: 'کانبان پارسا', version: '13.0.0', schemaVersion: 13, state: clean(board('کارت قدیمی', 100)) }));
  assert.equal(ok.ok, true);
  assert.equal(ok.state.schemaVersion, 14);
});

test('round 2 merge (writing back to the cloud) keeps the conflict instead of dropping it', () => {
  const baseState = clean(board('متن اولیه', 100));
  const base = L.boardSignatures(baseState);
  const local = clean(board('ویرایش من', 200));
  const remote = clean(board('ویرایش دستگاه دیگر', 300));
  // Round 1: the tablet's snapshot arrives, this device merges and gets "newer body + conflict copy".
  const first = L.sanitizeState(L.mergeStates(local, remote, { base }), { prune: false });
  assert.ok(find(first).conflict, 'conflict after round 1');
  // Round 2: the merged board is written to the cloud and merged again (same base, plain cloud copy).
  for (const mergedAgain of [
    L.sanitizeState(L.mergeStates(first, remote, { base }), { prune: false }),
    L.sanitizeState(L.mergeStates(remote, first, { base }), { prune: false }),
    L.sanitizeState(L.mergeStates(first, remote), { prune: false }),
    L.sanitizeState(L.mergeStates(first, first), { prune: false })
  ]) {
    const c = find(mergedAgain);
    assert.equal(c.title, 'ویرایش دستگاه دیگر');
    assert.ok(c.conflict && c.conflict.title === 'ویرایش من', 'conflict survived round 2');
    assert.equal(L.statesEqual(mergedAgain, first), true, 'merge is idempotent (no echo loop)');
  }
});

test('a real resolution is not undone by an older copy that still carries the conflict', () => {
  const base = L.boardSignatures(clean(board('متن اولیه', 100)));
  const first = L.sanitizeState(L.mergeStates(clean(board('من', 200)), clean(board('دیگری', 300)), { base }), { prune: false });
  const staleCopy = L.sanitizeState(first, { prune: false }); // still has the conflict attached
  // The user resolves on this device (updatedAt 400) — newer than the stale copy's conflict owner (300).
  assert.equal(L.resolveConflict(first, CARD, 'current', 400), true);
  assert.equal(find(first).conflict, undefined);
  const merged = L.sanitizeState(L.mergeStates(first, staleCopy, { base }), { prune: false });
  assert.equal(find(merged).conflict, undefined, 'resolved conflict stays resolved');
  assert.equal(find(merged).rev, 2);
  // And a resolution that changes the body ("other"/"both") also wins over the stale copy.
  const second = L.sanitizeState(L.mergeStates(clean(board('من', 200)), clean(board('دیگری', 300)), { base }), { prune: false });
  const stale2 = L.sanitizeState(second, { prune: false });
  L.resolveConflict(second, CARD, 'both', 500);
  const merged2 = L.sanitizeState(L.mergeStates(second, stale2, { base }), { prune: false });
  assert.equal(find(merged2).conflict, undefined);
  assert.equal(find(merged2).rev, 2, 'the resolved copy is kept');
  assert.equal(find(merged2).updatedAt, 500);
});
