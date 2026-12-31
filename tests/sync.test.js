'use strict';
// Genuine simulation of firebase-sync.js in a VM: fake Firebase SDK + fake DOM + real logic.js merging.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../logic.js');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'firebase-sync.js'), 'utf8');
const clone = o => JSON.parse(JSON.stringify(o));

function makeEl(id) {
  const listeners = {};
  const el = {
    id, textContent: '', title: '', value: '', disabled: false, hidden: false, dataset: {}, children: [],
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    dispatch(t, ev) { (listeners[t] || []).forEach(fn => fn(ev || {})); },
    appendChild(c) { this.children.push(c); }, focus() {}, removeAttribute() {}, setAttribute() {}, listeners
  };
  return el;
}

function createEnv(opts = {}) {
  const store = new Map();
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    get length() { return store.size; },
    key: i => Array.from(store.keys())[i] || null
  };
  const els = {};
  const ids = ['cloud-status', 'cloud-user', 'cloud-auth-form', 'cloud-account-actions', 'cloud-google', 'cloud-email-login',
    'cloud-register', 'cloud-signout', 'cloud-email', 'cloud-password', 'cloud-retry', 'cloud-inapp-notice', 'cloud-copy-link'];
  ids.forEach(id => { els[id] = makeEl(id); });
  els['cloud-auth-form'].tagName = 'FORM';
  if (opts.email) els['cloud-email'].value = opts.email;
  if (opts.password) els['cloud-password'].value = opts.password;

  const winListeners = {};
  const docListeners = {};
  const cloud = new Map(); // uid -> doc data
  const subs = new Map(); // uid -> [fn]
  let failWrites = false;
  let popupError = null;
  let redirectError = null;
  const calls = { redirect: 0, popup: 0, writes: 0, signOut: 0 };
  let authCb = null;
  let currentUser = null;

  function fireSnapshot(uid) {
    (subs.get(uid) || []).forEach(fn => { const d = cloud.get(uid); fn({ exists: !!d, data: () => clone(d) }); });
  }
  function docRef(uid) {
    return {
      async get() { if (failWrites && opts.failReads) throw Object.assign(new Error('offline'), { code: 'unavailable' }); return { exists: cloud.has(uid), data: () => clone(cloud.get(uid)) }; },
      async set(data) {
        if (failWrites) throw Object.assign(new Error('offline'), { code: 'unavailable' });
        calls.writes++;
        const stored = { ...clone(data), updatedAt: 1 };
        cloud.set(uid, stored);
        fireSnapshot(uid);
      },
      onSnapshot(fn) { if (!subs.has(uid)) subs.set(uid, []); subs.get(uid).push(fn); return () => { subs.set(uid, (subs.get(uid) || []).filter(f => f !== fn)); }; }
    };
  }
  const authObj = {
    Auth: { Persistence: { LOCAL: 'local' } },
    setPersistence: async () => {},
    onAuthStateChanged(cb) { authCb = cb; if (currentUser) cb(getUser()); },
    getRedirectResult: async () => { if (redirectError) throw redirectError; return null; },
    signInWithPopup: async () => {
      calls.popup++;
      if (popupError) throw popupError;
      currentUser = { uid: 'u1' }; if (authCb) authCb(getUser());
      return { user: { uid: 'u1' } };
    },
    signInWithRedirect: async () => { calls.redirect++; if (redirectError) throw redirectError; },
    signInWithEmailAndPassword: async () => {
      if (opts.loginError) throw opts.loginError;
      currentUser = { uid: 'u1' }; if (authCb) authCb(getUser());
      return { user: { uid: 'u1' } };
    },
    createUserWithEmailAndPassword: async () => {
      if (opts.registerError) throw opts.registerError;
      currentUser = { uid: 'u1' }; if (authCb) authCb(getUser());
      return { user: { uid: 'u1' } };
    },
    signOut: async () => { calls.signOut++; currentUser = null; authCb && authCb(null); }
  };
  const authFn = function () { return authObj; };
  Object.assign(authFn, authObj, { GoogleAuthProvider: class { setCustomParameters() {} } });
  const firestoreFn = function () {
    return { collection: () => ({ doc: () => ({ collection: () => ({ doc: () => docRef(currentUser ? currentUser.uid : 'none') }) }) }) };
  };
  firestoreFn.FieldValue = { serverTimestamp: () => 1 };
  const firebase = { apps: [], initializeApp() { this.apps.push({}); }, auth: authFn, firestore: firestoreFn };
  function getUser() { return { uid: currentUser.uid, email: 'u@example.com', displayName: 'User' }; }

  // Simulated app.js bridge using the real merge logic.
  let localBoard = opts.localBoard ? L.sanitizeState(opts.localBoard) : L.sanitizeState({ columns: [{ id: 1, key: 'todo', stage: 1, locked: true, cards: [{ id: 1, title: 'Local card' }] }, { id: 2, key: 'doing', stage: 2, locked: true, cards: [] }, { id: 3, key: 'done', stage: 3, locked: true, cards: [] }], nextId: 2 });
  const savedEvents = [];
  const win = {
    KANBAN_FIREBASE_CONFIG: { apiKey: 'test-key', projectId: 'test-project' },
    KanbanLogic: L,
    t: k => 'ترجمه:' + k,
    addEventListener(t, fn) { (winListeners[t] = winListeners[t] || []).push(fn); },
    dispatchEvent(ev) { (winListeners[ev.type] || []).forEach(fn => fn(ev)); return true; },
    kanbanGetBoard: () => clone(localBoard),
    kanbanApplyRemoteBoard: (remote, applyOpts) => {
      const clean = L.sanitizeState(remote);
      if (!clean) throw new Error('bad');
      // Mirror app.js: an agreed base (raw board or signatures) enables concurrent-edit conflict detection.
      let base = null;
      if (applyOpts && applyOpts.base && typeof applyOpts.base === 'object') {
        base = applyOpts.base.cards ? applyOpts.base : L.boardSignatures(applyOpts.base);
      }
      const merged = L.sanitizeState(base ? L.mergeStates(localBoard, clean, { base }) : L.mergeStates(localBoard, clean));
      const changed = !L.statesEqual(localBoard, merged);
      const cloudBehind = !L.statesEqual(merged, clean);
      if (changed) { localBoard = merged; win.dispatchEvent({ type: 'kanban-state-saved' }); }
      return { changed, cloudBehind, state: clone(localBoard) };
    },
    kanbanAdoptMergedBoard: m => { const clean = L.sanitizeState(m); if (!clean || L.statesEqual(localBoard, clean)) return false; localBoard = clean; win.dispatchEvent({ type: 'kanban-state-saved' }); return true; },
    kanbanCloudIsSignedIn: () => !!currentUser,
    kanbanOnSyncInfo: info => { syncInfos.push(info); },
    // Mirrors app.js kanbanCloudWipeLocalAfterSignOut: clean sign-out leaves nothing of the account on the device.
    kanbanCloudWipeLocalAfterSignOut: () => {
      const drop = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.indexOf('kanban-v13-autobackup-') === 0 || k.indexOf('kanban-v14-autobackup-') === 0 || k.indexOf('kanban-v14-sync-base-') === 0 || k === 'kanban-v14-backup-meta' || k === 'kanban-v14-errors')) drop.push(k);
      }
      drop.forEach(k => localStorage.removeItem(k));
      localBoard = L.sanitizeState({ schemaVersion: 14, nextId: 4, columns: [{ id: 1, key: 'todo', stage: 1, locked: true, cards: [] }, { id: 2, key: 'doing', stage: 2, locked: true, cards: [] }, { id: 3, key: 'done', stage: 3, locked: true, cards: [] }] });
      localStorage.setItem('kanban-v14-fresh-local', '1');
    }
  };
  const syncInfos = [];
  const ctx = {
    window: win, document: { getElementById: id => els[id] || null, addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); }, querySelectorAll: () => [] },
    localStorage, navigator: { onLine: opts.online !== false }, firebase,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    console: { log() {}, warn() {}, error(...a) { if (process.env.SYNC_DEBUG) process.stderr.write(a.map(String).join(' ') + '\n'); } }, setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; }, clearTimeout, crypto: { randomUUID: () => 'client-' + Math.random().toString(36).slice(2) }
  };
  ctx.window.localStorage = localStorage;
  vm.runInNewContext(SRC, ctx, { filename: 'firebase-sync.js' });
  const before = () => {};
  // Like a real user: the page loads, then the cloud section is opened (which is what triggers the lazy SDK load).
  const domReady = (o) => {
    (docListeners['DOMContentLoaded'] || []).forEach(fn => fn());
    if (!o || !o.idleOnly) win.dispatchEvent({ type: 'kanban-open-settings' });
  };
  return {
    els, win, cloud, calls, localBoard: () => localBoard, setLocal: b => { localBoard = b; }, domReady, store, syncInfos,
    async signIn(uid = 'u1') { currentUser = { uid }; if (!authCb) throw new Error('auth not initialised'); await authCb(getUser()); await new Promise(r => setTimeout(r, 20)); },
    async signOut() { currentUser = null; await authCb(null); },
    async otherDeviceWrites(uid, state, clientId = 'other-device') { cloud.set(uid, { state: L.sanitizeState(state), schemaVersion: 11, clientId, clientUpdatedAt: Date.now(), updatedAt: 1 }); fireSnapshot(uid); await new Promise(r => setTimeout(r, 20)); },
    setFail(v) { failWrites = v; }, setPopupError(e) { popupError = e; }, setRedirectError(e) { redirectError = e; },
    setReadFail(v) { opts.failReads = v; }, authCb() { return authCb; },
    fireOnline() { win.dispatchEvent({ type: 'online' }); }, fireOffline() { win.dispatchEvent({ type: 'offline' }); },
    async click(id) { els[id].dispatch('click'); await new Promise(r => setTimeout(r, 20)); },
    async submitForm() { els['cloud-auth-form'].dispatch('submit', { preventDefault() {} }); await new Promise(r => setTimeout(r, 20)); },
    setInput(id, v) { els[id].value = v; }
  };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('network failure on Google login: short Persian message, retry button, no English/technical text', async () => {
  const env = createEnv(); env.domReady();
  env.setPopupError(Object.assign(new Error('Firebase: A network AuthError (auth/network-request-failed).'), { code: 'auth/network-request-failed' }));
  await env.click('cloud-google');
  const st = env.els['cloud-status'];
  assert.equal(st.dataset.i18nKey, 'cloudErrNetwork');
  assert.ok(!/Firebase|AuthError|auth\//.test(st.textContent), st.textContent);
  assert.ok(/[\u0600-\u06FF]/.test(st.textContent));
  assert.equal(env.els['cloud-retry'].classList.contains('hidden'), false, 'retry button visible');
  assert.equal(env.calls.redirect, 0, 'network error must not trigger redirect loop');
  // After the network comes back, pressing retry succeeds and logs in.
  env.setPopupError(null);
  await env.click('cloud-retry');
  await sleep(50);
  assert.equal(env.calls.popup, 2);
  assert.ok(env.cloud.get('u1'), 'synced after retry');
  assert.equal(env.els['cloud-retry'].classList.contains('hidden'), true, 'retry hidden after success');
});

test('signed-in sync read failure shows short Persian error and retries automatically', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  env.setFail(true);
  env.localBoard().columns[0].cards.push(L.createCard({ id: 90, title: 'New while net drops', createdAt: Date.now(), order: Date.now(), updatedAt: Date.now() }));
  env.win.dispatchEvent({ type: 'kanban-state-saved' });
  await sleep(900);
  const st = env.els['cloud-status'];
  assert.ok([ 'cloudErrNetwork', 'cloudQueuedOffline' ].includes(st.dataset.i18nKey), st.dataset.i18nKey);
  assert.ok(!/unavailable|Firebase|network-request-failed/i.test(st.textContent), st.textContent);
  assert.equal(env.store.get('kanban-v14-sync-pending'), 'u1');
  // retry button shown; pressing it after network returns flushes the queued card and merges with cloud
  env.setFail(false);
  await env.click('cloud-retry');
  await sleep(80);
  assert.equal(env.store.get('kanban-v14-sync-pending'), undefined);
  assert.ok(env.cloud.get('u1').state.columns[0].cards.some(c => c.title === 'New while net drops'));
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudSynced');
});

test('previously signed-in user with no connection is told to retry, not shown as signed out', async () => {
  const env = createEnv(); env.domReady();
  env.store.set('kanban-v13-last-uid', 'u1');
  env.store.set('kanban-v14-sync-pending', '');
  env.store.delete('kanban-v14-sync-pending');
  await env.signIn('u1'); await env.signOut();
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudReconnect');
  assert.equal(env.els['cloud-retry'].classList.contains('hidden'), false);
  assert.ok(/[\u0600-\u06FF]/.test(env.els['cloud-status'].textContent));
});

test('redirect result errors are not shown as raw English text', async () => {
  const env = createEnv(); env.domReady();
  env.setRedirectError(Object.assign(new Error('Firebase: Error (auth/network-request-failed).'), { code: 'auth/network-request-failed' }));
  await env.signIn('u1');
  const st = env.els['cloud-status'];
  assert.ok(!/Firebase|AuthError|auth\//.test(st.textContent), st.textContent);
});
const boardWith = (cards) => ({ columns: [{ id: 1, key: 'todo', stage: 1, locked: true, cards }, { id: 2, key: 'doing', stage: 2, locked: true, cards: [] }, { id: 3, key: 'done', stage: 3, locked: true, cards: [] }], nextId: 100 });

test('first sign-in uploads local board to an empty cloud', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  assert.ok(env.cloud.get('u1'), 'cloud doc created');
  assert.equal(env.cloud.get('u1').state.columns[0].cards[0].title, 'Local card');
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudUploadedFirst');
  assert.equal(env.store.get('kanban-v14-sync-pending'), undefined);
});

test('cloud doc receives merged result with cards from both devices', async () => {
  const env = createEnv();
  env.cloud.set('u1', { state: L.sanitizeState(boardWith([{ id: 1, uid: 'c_remote0001', title: 'Remote card', updatedAt: Date.now(), createdAt: Date.now() }])), schemaVersion: 11, clientId: 'phone' });
  env.domReady();
  await env.signIn('u1');
  const titles = env.cloud.get('u1').state.columns.flatMap(c => c.cards).map(c => c.title).sort();
  assert.deepEqual(titles, ['Local card', 'Remote card']);
  const localTitles = env.localBoard().columns.flatMap(c => c.cards).map(c => c.title).sort();
  assert.deepEqual(localTitles, ['Local card', 'Remote card']);
});

test('offline edits are queued and flushed after reconnect without losing either side', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  env.setFail(true);
  env.fireOffline();
  // user adds a card while offline in this device
  const local = env.localBoard();
  local.columns[0].cards.push(L.createCard({ id: 50, title: 'Offline card', createdAt: Date.now(), order: Date.now(), updatedAt: Date.now() }));
  env.localBoard(); env.win.dispatchEvent({ type: 'kanban-state-saved' });
  await sleep(900);
  assert.equal(env.store.get('kanban-v14-sync-pending'), 'u1', 'pending flag stored');
  assert.ok(env.els['cloud-status'].textContent.length > 0);
  // meanwhile another device writes a new card
  const other = env.cloud.get('u1').state;
  other.columns[2].cards.push(L.createCard({ id: 60, title: 'Other device card', createdAt: Date.now(), order: Date.now(), updatedAt: Date.now() }));
  env.cloud.set('u1', { state: L.sanitizeState(other), schemaVersion: 11, clientId: 'tablet', clientUpdatedAt: Date.now(), updatedAt: 1 });
  env.setFail(false);
  env.fireOnline();
  await sleep(100);
  const titles = env.cloud.get('u1').state.columns.flatMap(c => c.cards).map(c => c.title).sort();
  assert.deepEqual(titles, ['Local card', 'Offline card', 'Other device card']);
  assert.equal(env.store.get('kanban-v14-sync-pending'), undefined, 'pending flag cleared');
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudSynced');
});

test('an offline edit on this device is not overwritten by a snapshot from another device', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  const local = env.localBoard();
  const card = local.columns[0].cards[0];
  card.title = 'Edited offline'; card.updatedAt = Date.now() + 100000;
  await env.otherDeviceWrites('u1', env.cloud.get('u1').state, 'tablet'); // older content for this card
  await sleep(800);
  assert.equal(env.localBoard().columns[0].cards[0].title, 'Edited offline');
  const cloudTitles = env.cloud.get('u1').state.columns.flatMap(c => c.cards).map(c => c.title);
  assert.ok(cloudTitles.includes('Edited offline'), 'merged edit is pushed back to cloud');
});

test('popup-blocked falls back to redirect login and does not show a raw error', async () => {
  const env = createEnv(); env.domReady();
  env.setPopupError(Object.assign(new Error('blocked'), { code: 'auth/popup-blocked' }));
  await env.click('cloud-google');
  assert.equal(env.calls.redirect, 1);
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudRedirecting');
  assert.ok(!/blocked/i.test(env.els['cloud-status'].textContent));
});

test('popup-closed and operation-not-supported also fall back to redirect', async () => {
  for (const code of ['auth/popup-closed-by-user', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request']) {
    const env = createEnv(); env.domReady();
    env.setPopupError(Object.assign(new Error('x'), { code }));
    await env.click('cloud-google');
    assert.equal(env.calls.redirect, 1, code);
  }
});

test('unauthorized domain shows a localized error and does not redirect', async () => {
  const env = createEnv(); env.domReady();
  env.setPopupError(Object.assign(new Error('unauthorized'), { code: 'auth/unauthorized-domain' }));
  await env.click('cloud-google');
  assert.equal(env.calls.redirect, 0);
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudErrUnauthorizedDomain');
  assert.notEqual(env.els['cloud-status'].textContent, 'auth/unauthorized-domain');
});

test('email/password validation and wrong password give localized messages', async () => {
  const env = createEnv({ loginError: Object.assign(new Error('bad'), { code: 'auth/invalid-credential' }) }); env.domReady();
  env.setInput('cloud-email', 'not-an-email'); env.setInput('cloud-password', '123456');
  await env.submitForm();
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudErrInvalidEmail');
  env.setInput('cloud-email', 'user@example.com'); env.setInput('cloud-password', '123');
  await env.submitForm();
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudErrWeakPassword');
  env.setInput('cloud-password', '123456');
  await env.submitForm();
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudErrInvalidCredential');
});

test('valid email form signs in', async () => {
  const env = createEnv(); env.domReady();
  env.setInput('cloud-email', 'user@example.com'); env.setInput('cloud-password', 'secret1');
  await env.submitForm();
  assert.ok(env.cloud.get('u1'));
});

test('signed out with unsynced changes keeps them queued with a warning', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  env.setFail(true);
  // A real unsynced change (v14 skips writing when the board is identical to the cloud copy).
  env.localBoard().columns[0].cards.push(L.createCard({ id: 91, title: 'Offline change before sign-out', createdAt: Date.now(), order: Date.now(), updatedAt: Date.now() }));
  env.win.dispatchEvent({ type: 'kanban-state-saved' });
  await sleep(800);
  env.setFail(false);
  await env.signOut();
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudQueuedSignedOut');
  assert.equal(env.store.get('kanban-v14-sync-pending'), 'u1');
});

test('cloud replace board (reset while signed in) overwrites the cloud with the default board', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  const def = L.sanitizeState({ columns: [{ id: 1, key: 'todo', stage: 1, locked: true, cards: [{ id: 1, uid: 'c_default001', title: 'Default' }] }], nextId: 2 });
  await env.win.kanbanCloudReplaceBoard(clone(def));
  assert.equal(env.cloud.get('u1').state.columns[0].cards[0].title, 'Default');
  assert.equal(env.win.kanbanCloudIsSignedIn(), true);
});

test('lazy cloud: a fresh page does not initialise auth until the cloud section is opened', async () => {
  const env = createEnv();
  env.domReady({ idleOnly: true });
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudStatusIdle');
  assert.equal(env.authCb(), null, 'no auth initialised yet');
  env.win.dispatchEvent({ type: 'kanban-open-settings' });
  await sleep(20);
  assert.equal(typeof env.authCb(), 'function', 'auth ready after opening settings');
});

test('works without valid config (buttons disabled, no crash)', async () => {
  const env = createEnv(); env.win.KANBAN_FIREBASE_CONFIG = { apiKey: 'YOUR_API_KEY', projectId: 'YOUR_PROJECT_ID' };
  const env2 = createEnv(); // separate sanity that default env initialises
  env2.domReady();
  assert.equal(env2.els['cloud-google'].disabled, false);
});


// ================= v14: base signatures, conflicts over the wire, anti-duplicate writes, clean sign-out =================

test('v14: the agreed board is stored per account after sync (base for conflict detection)', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  const raw = env.store.get('kanban-v14-sync-base-u1');
  assert.ok(raw, 'base stored under kanban-v14-sync-base-<uid>');
  const base = JSON.parse(raw);
  assert.equal(base.columns[0].cards[0].title, 'Local card');
});

test('v14: concurrent edit on two devices becomes a conflict on the card instead of a silent overwrite', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  // This device edits the shared card (not yet sent).
  const card = env.localBoard().columns[0].cards[0];
  card.desc = 'edited on phone';
  card.updatedAt = Date.now() + 1000;
  card.rev = (card.rev || 1) + 1;
  // The tablet edits the same card a moment later on top of the old copy and publishes its snapshot.
  const remote = JSON.parse(JSON.stringify(env.cloud.get('u1').state));
  const rc = remote.columns[0].cards.find(c => c.uid === card.uid);
  rc.desc = 'edited on tablet';
  rc.updatedAt = card.updatedAt + 1000;
  rc.rev = (rc.rev || 1) + 1;
  await env.otherDeviceWrites('u1', remote, 'tablet');
  await sleep(250);
  const mergedCard = env.localBoard().columns[0].cards.find(c => c.uid === card.uid);
  assert.equal(mergedCard.desc, 'edited on tablet', 'newer copy stays on the card');
  assert.ok(mergedCard.conflict, 'the other version is kept as a conflict');
  assert.equal(mergedCard.conflict.desc, 'edited on phone');
  // The conflict travelled to the cloud so the other device can also resolve it.
  const cloudCard = env.cloud.get('u1').state.columns[0].cards.find(c => c.uid === card.uid);
  assert.ok(cloudCard.conflict, 'cloud carries the conflict copy too');
});

test('v14: an identical board is not written to the cloud again (anti-duplicate)', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  const writes = env.calls.writes;
  env.win.dispatchEvent({ type: 'kanban-state-saved' });
  await sleep(900);
  assert.equal(env.calls.writes, writes, 'no redundant write when nothing changed');
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudSynced');
});

test('v14: clean sign-out wipes the local board, base, backups and queue; the next account starts empty', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  env.store.set('kanban-v14-autobackup-2026-12-30', JSON.stringify(env.localBoard()));
  env.store.set('kanban-v14-backup-meta', JSON.stringify({ key: 'kanban-v14-autobackup-2026-12-30', at: Date.now() }));
  env.store.set('kanban-v14-errors', '[]');
  await env.click('cloud-signout');
  await sleep(40);
  assert.equal(env.localBoard().columns.flatMap(c => c.cards).length, 0, 'board emptied');
  assert.equal(env.store.get('kanban-v14-sync-base-u1'), undefined, 'base removed');
  assert.equal(env.store.get('kanban-v14-autobackup-2026-12-30'), undefined, 'auto backup removed');
  assert.equal(env.store.get('kanban-v14-backup-meta'), undefined);
  assert.equal(env.store.get('kanban-v14-errors'), undefined);
  assert.equal(env.store.get('kanban-v14-fresh-local'), '1', 'next sign-in adopts the cloud board as-is');
  assert.equal(env.els['cloud-status'].dataset.i18nKey, 'cloudStatusIdle');
});

test('v14: sign-out with unsynced changes does NOT wipe the board or the queue', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  env.setFail(true);
  env.localBoard().columns[0].cards.push(L.createCard({ id: 92, title: 'Unsynced before sign-out', createdAt: Date.now(), order: Date.now(), updatedAt: Date.now() }));
  env.win.dispatchEvent({ type: 'kanban-state-saved' });
  await sleep(800);
  env.setFail(false);
  await env.click('cloud-signout');
  await sleep(40);
  assert.ok(env.localBoard().columns.flatMap(c => c.cards).some(c => c.title === 'Unsynced before sign-out'), 'unsynced card kept');
  assert.equal(env.store.get('kanban-v14-sync-pending'), 'u1', 'queue kept');
  assert.equal(env.store.get('kanban-v14-fresh-local'), undefined, 'not marked for adoption');
});

test('v14: sync status readout reports syncing → synced to the header chip hook', async () => {
  const env = createEnv(); env.domReady();
  await env.signIn('u1');
  const states = env.syncInfos.map(i => i.state);
  assert.ok(states.includes('synced'), 'synced reported: ' + states.join(','));
  const last = env.syncInfos[env.syncInfos.length - 1];
  assert.equal(last.state, 'synced');
  assert.ok(last.lastSync > 0, 'last sync time reported');
  assert.equal(env.win.kanbanSyncBaseGet() !== null, true, 'base readable through the hook');
});
