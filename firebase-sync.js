/* Kanban Parsa v14: Firebase Authentication + per-user Firestore sync with merge + offline queue (compat SDK).
   - The Firebase SDK is loaded on demand (only when the config is valid and the device is online), so a blocked or
     slow Google CDN never stops the offline board.
   - Every user-facing message is a short localized sentence; technical details go to the console only.
   - Writes use a Firestore transaction (when available) so two devices editing at the same moment merge instead of
     overwriting each other. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const statusEl = () => $('cloud-status');
  const config = window.KANBAN_FIREBASE_CONFIG;
  const validConfig = !!(config && config.apiKey && !String(config.apiKey).startsWith('YOUR_') && config.projectId && !String(config.projectId).startsWith('YOUR_'));
  const CLIENT_KEY = 'kanban-v14-client-id';
  const QUEUE_KEY = 'kanban-v14-sync-pending';
  const LAST_UID_KEY = 'kanban-v14-last-uid';
  const OWNER_KEY = 'kanban-v14-board-owner';
  const PRE_BACKUP_PREFIX = 'kanban-v14-pre-cloud-backup-';
  const BASE_KEY_PREFIX = 'kanban-v14-sync-base-'; // last board both sides agreed on, per account (conflict detection)
  // Keys written by v13/v12/v11/v10 are still read (an upgrade keeps the pending offline queue and the remembered account).
  const LEGACY_KEYS = {
    [CLIENT_KEY]: ['kanban-v13-client-id', 'kanban-v12-client-id', 'kanban-v11-client-id', 'kanban-v10-client-id'],
    [QUEUE_KEY]: ['kanban-v13-sync-pending', 'kanban-v12-sync-pending', 'kanban-v11-sync-pending', 'kanban-v10-sync-pending'],
    [LAST_UID_KEY]: ['kanban-v13-last-uid', 'kanban-v12-last-uid', 'kanban-v11-last-uid', 'kanban-v10-last-uid'],
    [OWNER_KEY]: ['kanban-v13-board-owner', 'kanban-v12-board-owner', 'kanban-v11-board-owner', 'kanban-v10-board-owner']
  };
  const LEGACY_PRE_BACKUPS = ['kanban-v13-pre-cloud-backup-', 'kanban-v12-pre-cloud-backup-', 'kanban-v11-pre-cloud-backup-', 'kanban-v10-pre-cloud-backup-'];
  const LOG_PREFIX = 'Kanban Cloud:';
  const SDK_BASE = 'https://www.gstatic.com/firebasejs/10.12.2/';
  const SDK_FILES = ['firebase-app-compat.js', 'firebase-auth-compat.js', 'firebase-firestore-compat.js'];
  // Timeouts (overridable only by tests): a hanging network request must never freeze the UI forever.
  const TIMEOUTS = Object.assign({ sdk: 12000, call: 15000, auth: 20000 }, (window.KANBAN_SYNC_TIMEOUTS || {}));

  let auth = null, db = null, unsubscribe = null, user = null;
  let writeTimer = null, retryTimer = null, retryDelay = 5000, applyingRemote = false, clientId = '';
  let pendingWrite = false;
  let flushing = false;
  let ready = false;
  let busy = false;
  let lastAction = null;      // what to retry after a connection failure ('google', email login, ...)
  let explicitRetry = null;   // what the retry button should run
  let authResolved = false;
  let sdkPromise = null;
  let sdkBound = false;
  let authControlsBound = false;
  let accountSwitching = false;
  let lastOwnerUid = '';
  let settingsOpened = false;
  let pendingIntent = null;   // sign-in buttons clicked before the SDK finished loading: run right after it is ready
  let lastSyncAt = 0;
  let lastErrorKey = '';

  function readKey(k) {
    try {
      const v = localStorage.getItem(k);
      if (v !== null) return v;
      for (const old of LEGACY_KEYS[k] || []) {
        const o = localStorage.getItem(old);
        if (o !== null) return o;
      }
      return null;
    } catch (_) { return null; }
  }
  // Writing/removing a v14 key also retires its v13..v10 twins, so an old queue/account value can never
  // "come back" from a legacy key after the new key is cleared (migration is one-way).
  function writeKey(k, v) {
    try {
      localStorage.setItem(k, v);
      for (const old of LEGACY_KEYS[k] || []) localStorage.removeItem(old);
    } catch (_) {}
  }
  function removeKey(k) {
    try {
      localStorage.removeItem(k);
      for (const old of LEGACY_KEYS[k] || []) localStorage.removeItem(old);
    } catch (_) {}
  }

  try {
    clientId = readKey(CLIENT_KEY) ||
      (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
    writeKey(CLIENT_KEY, clientId);
  } catch (_) { clientId = `${Date.now()}`; }
  lastOwnerUid = readKey(OWNER_KEY) || '';

  const T = key => (typeof window.t === 'function' ? window.t(key) : key);

  function withTimeout(promise, ms, code) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const err = new Error('timeout');
        err.code = code || 'deadline-exceeded';
        reject(err);
      }, ms);
      Promise.resolve(promise).then(
        v => { if (done) return; done = true; clearTimeout(timer); resolve(v); },
        e => { if (done) return; done = true; clearTimeout(timer); reject(e); }
      );
    });
  }

  function codeOf(error) { return (error && (error.code || error.name)) || ''; }

  // ---------- Lazy loading of the Firebase SDK ----------
  function loadScript(src, ms) {
    return new Promise((resolve, reject) => {
      let s;
      try { s = document.createElement('script'); } catch (e) { reject(Object.assign(new Error('no dom'), { code: 'sdk/load-failed' })); return; }
      let done = false;
      const timer = setTimeout(() => {
        if (done) return; done = true;
        try { s.parentNode && s.parentNode.removeChild(s); } catch (_) {}
        reject(Object.assign(new Error('sdk timeout'), { code: 'sdk/timeout' }));
      }, ms);
      s.src = src; s.async = true;
      s.onload = () => { if (done) return; done = true; clearTimeout(timer); resolve(); };
      s.onerror = () => {
        if (done) return; done = true; clearTimeout(timer);
        try { s.parentNode && s.parentNode.removeChild(s); } catch (_) {}
        reject(Object.assign(new Error('sdk load failed'), { code: 'sdk/load-failed' }));
      };
      (document.head || document.documentElement).appendChild(s);
    });
  }

  function ensureSdk() {
    if (typeof firebase !== 'undefined' && firebase.initializeApp) return Promise.resolve(true);
    if (sdkPromise) return sdkPromise;
    sdkPromise = (async () => {
      for (const f of SDK_FILES) await loadScript(SDK_BASE + f, TIMEOUTS.sdk);
      if (typeof firebase === 'undefined' || !firebase.initializeApp) {
        throw Object.assign(new Error('sdk missing'), { code: 'sdk/load-failed' });
      }
      return true;
    })();
    sdkPromise.catch(() => { sdkPromise = null; });
    return sdkPromise;
  }

  function initCloud() {
    if (!validConfig) { setAuthUI(); return; }
    if (typeof firebase !== 'undefined' && firebase.initializeApp) { initFirebase(); return; }
    loadSdkThenInit();
  }

  /** Run after the board is on screen: the cloud SDK must never compete with the first paint. */
  function scheduleIdle(fn) {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => fn(), { timeout: 1800 });
    } else {
      setTimeout(fn, 700);
    }
  }

  async function loadSdkThenInit() {
    if (navigator.onLine === false) {
      status('cloudOfflineLib', 'warning');
      setRetry(initCloud);
      setBusy(false);
      return;
    }
    status('cloudLoadingSdk', 'muted');
    setRetry(null);
    try {
      await ensureSdk();
    } catch (e) {
      console.error(LOG_PREFIX, 'sdk', codeOf(e));
      sdkPromise = null;
      status('cloudSdkBlocked', 'warning');
      setRetry(initCloud);
      setBusy(false);
      return;
    }
    initFirebase();
  }

  // ---------- In-app browser (Telegram, Instagram, ...) notice ----------
  function inAppBrowser() {
    const ua = (navigator.userAgent || '');
    if (/Telegram|Instagram|FBAN|FBAV|FB_IAB|Line\/|MicroMessenger|Twitter|Snapchat|WhatsApp/i.test(ua)) return true;
    // Telegram Android sometimes hides its name; the webview proxy object gives it away.
    return typeof window.TelegramWebviewProxy !== 'undefined' || typeof window.TelegramWebview !== 'undefined';
  }
  function bindCopyButtons() {
    ['cloud-copy-link', 'inapp-copy-link'].forEach(id => {
      const btn = $(id);
      if (!btn || btn.dataset.bound) return;
      btn.dataset.bound = '1';
      btn.addEventListener('click', async () => {
        const url = location.href.split('#')[0];
        let ok = false;
        try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(url); ok = true; } } catch (_) {}
        if (!ok) {
          try {
            const ta = document.createElement('textarea');
            ta.value = url; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); document.body.removeChild(ta);
          } catch (_) {}
        }
        if (typeof window.showToast === 'function') window.showToast(T(ok ? 'cloudLinkCopied' : 'cloudCopyFailed'));
      });
    });
    const dismiss = $('inapp-dismiss');
    if (dismiss && !dismiss.dataset.bound) {
      dismiss.dataset.bound = '1';
      dismiss.addEventListener('click', () => {
        const b = $('inapp-banner');
        if (b) { b.dataset.dismissed = '1'; b.classList.add('hidden'); }
      });
    }
  }
  function showInAppNotice() {
    const inApp = inAppBrowser();
    const box = $('cloud-inapp-notice');
    if (box) box.classList.toggle('hidden', !inApp);
    const banner = $('inapp-banner');
    if (banner) banner.classList.toggle('hidden', !inApp || banner.dataset.dismissed === '1');
    bindCopyButtons();
  }

  // ---------- v14: base signature (what both sides last agreed on) + sync status readout for the header chip ----------
  function baseKey() { return user ? BASE_KEY_PREFIX + user.uid : ''; }
  function readBase() {
    try {
      if (!user) return null;
      const raw = localStorage.getItem(baseKey());
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function writeBase(state) {
    try {
      if (!user || !state) return;
      localStorage.setItem(baseKey(), JSON.stringify(state));
    } catch (_) { /* storage full: conflict detection falls back to plain newer-wins merge */ }
  }
  function clearBase() { try { if (user) localStorage.removeItem(baseKey()); } catch (_) {} }

  function infoStateForStatusKey(key) {
    if (/^cloud(Synced|UploadedFirst|Received|Merged|AccountCreated)$/.test(key)) return 'synced';
    if (/^cloud(Syncing|Connecting|CheckingAccount|LoadingSdk|Redirecting)$/.test(key)) return 'syncing';
    if (/^cloud(Queued|SignedInOffline|ReconnectOffline|OfflineLib|SdkBlocked|Reconnect)/.test(key)) {
      return (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'offline' : 'pending';
    }
    if (/^cloudErr|^cloudNotConfigured|^cloudInvalid/.test(key)) return 'error';
    if (/^cloud(SignedOut|StatusIdle|SignedOutClean)/.test(key)) return 'signedout';
    return 'signedout';
  }
  function emitSyncInfo(stateName) {
    if (typeof window.kanbanOnSyncInfo !== 'function') return;
    try {
      window.kanbanOnSyncInfo({ state: stateName, pending: hasPending(), error: lastErrorKey, lastSync: lastSyncAt });
    } catch (_) { /* UI readout must never break syncing */ }
  }
  window.kanbanSyncBaseGet = () => readBase();

  function status(key, kind = 'muted') {
    const el = statusEl(); if (!el) return;
    el.textContent = T(key);
    el.dataset.i18nKey = key;
    el.dataset.state = kind;
    el.removeAttribute('title');
    const infoState = infoStateForStatusKey(key);
    if (infoState === 'synced') { lastSyncAt = Date.now(); lastErrorKey = ''; }
    else if (infoState === 'error') lastErrorKey = key;
    emitSyncInfo(infoState);
  }
  function setRetry(fn) {
    explicitRetry = fn || null;
    if (fn && fn !== retryLast && fn !== initCloud) lastAction = fn;
    const btn = $('cloud-retry');
    if (btn) btn.classList.toggle('hidden', !fn);
  }
  function setBusy(v) {
    busy = !!v;
    ['cloud-google', 'cloud-email-login', 'cloud-register'].forEach(id => {
      const b = $(id); if (b) b.disabled = busy || !validConfig || !auth;
    });
    const retry = $('cloud-retry'); if (retry) retry.disabled = busy;
    const form = $('cloud-auth-form'); if (form) form.classList.toggle('is-busy', busy);
  }
  function setPending(v, owner) {
    pendingWrite = !!v;
    try {
      if (v) writeKey(QUEUE_KEY, owner || (user && user.uid) || 'local');
      else removeKey(QUEUE_KEY);
    } catch (_) {}
  }
  function pendingOwner() {
    if (pendingWrite) return readKey(QUEUE_KEY) || 'local';
    return readKey(QUEUE_KEY) || '';
  }
  /** True when unsaved changes are waiting for this user's cloud document (never another user's). */
  function hasPending() {
    const owner = pendingOwner();
    if (pendingWrite) return true;
    if (!owner) return false;
    if (owner === 'local') return true;
    if (!user) return true; // signed out: kept for the last user until it is sent or dropped on account switch
    return owner === user.uid;
  }
  function remembered() {
    try { return !!readKey(LAST_UID_KEY); } catch (_) { return false; }
  }
  function clearPreCloudBackups() {
    try {
      const kill = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k.indexOf(PRE_BACKUP_PREFIX) === 0 || LEGACY_PRE_BACKUPS.some(p => k.indexOf(p) === 0)) kill.push(k);
      }
      kill.forEach(k => localStorage.removeItem(k));
    } catch (_) {}
  }

  function setAuthUI() {
    const signed = !!user;
    const userEl = $('cloud-user');
    if (userEl) userEl.textContent = signed ? (user.displayName || user.email || '') : '';
    const form = $('cloud-auth-form');
    if (form) form.classList.toggle('hidden', signed);
    const actions = $('cloud-account-actions');
    if (actions) actions.classList.toggle('hidden', !signed);
    setBusy(busy);
    if (!validConfig) status('cloudNotConfigured', 'warning');
  }

  const ERROR_MAP = {
    'auth/invalid-email': 'cloudErrInvalidEmail',
    'auth/missing-email': 'cloudErrInvalidEmail',
    'auth/user-not-found': 'cloudErrUserNotFound',
    'auth/wrong-password': 'cloudErrWrongPassword',
    'auth/invalid-credential': 'cloudErrInvalidCredential',
    'auth/email-already-in-use': 'cloudErrEmailInUse',
    'auth/weak-password': 'cloudErrWeakPassword',
    'auth/popup-closed-by-user': 'cloudErrPopupClosed',
    'auth/cancelled-popup-request': 'cloudErrPopupClosed',
    'auth/popup-blocked': 'cloudErrPopupBlocked',
    'auth/unauthorized-domain': 'cloudErrUnauthorizedDomain',
    'auth/network-request-failed': 'cloudErrNetwork',
    'auth/timeout': 'cloudErrNetwork',
    'auth/too-many-requests': 'cloudErrTooManyRequests',
    'auth/operation-not-allowed': 'cloudErrOperationNotAllowed',
    'auth/account-exists-with-different-credential': 'cloudErrDifferentCredential',
    'auth/user-disabled': 'cloudErrUserDisabled',
    'auth/web-storage-unsupported': 'cloudErrWebStorage',
    'permission-denied': 'cloudErrPermissionDenied',
    'unavailable': 'cloudErrNetwork',
    'deadline-exceeded': 'cloudErrNetwork',
    'aborted': 'cloudErrNetwork',
    'unauthenticated': 'cloudErrUnauthenticated',
    'auth/internal-error': 'cloudErrGeneric'
  };
  const RETRYABLE = ['auth/network-request-failed', 'auth/timeout', 'unavailable', 'deadline-exceeded', 'aborted', 'auth/internal-error'];

  /** Show a short localized message; technical details never reach the UI. */
  function reportError(error, opts) {
    const o = opts || {};
    const code = codeOf(error);
    const key = ERROR_MAP[code] || 'cloudErrGeneric';
    console.error(LOG_PREFIX, code || '', error && error.message ? error.message : error);
    status(key, 'error');
    if (o.retry) setRetry(o.retry);
    else if (RETRYABLE.includes(code)) setRetry(retryLast);
    return key;
  }

  function getBoard() {
    if (typeof window.kanbanGetBoard === 'function') return window.kanbanGetBoard();
    return null;
  }
  function boardRef() {
    return db.collection('users').doc(user.uid).collection('kanban').doc('board');
  }
  function docPayload(state) {
    return {
      state,
      schemaVersion: (window.KanbanLogic && window.KanbanLogic.SYNC_SCHEMA_VERSION) || 14,
      clientId,
      clientUpdatedAt: Date.now(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
  }

  /** Merge remote data into the local board. Returns { changed, cloudBehind, state }. */
  function applyBoard(data) {
    if (!data || !data.state || typeof window.kanbanApplyRemoteBoard !== 'function') {
      return { changed: false, cloudBehind: false, state: getBoard() };
    }
    applyingRemote = true;
    try {
      const base = readBase();
      return base ? window.kanbanApplyRemoteBoard(data.state, { base }) : window.kanbanApplyRemoteBoard(data.state);
    } finally {
      applyingRemote = false;
    }
  }
  function adoptBoard(state) {
    if (!state || typeof window.kanbanAdoptMergedBoard !== 'function') return;
    applyingRemote = true;
    try { window.kanbanAdoptMergedBoard(JSON.parse(JSON.stringify(state))); }
    finally { applyingRemote = false; }
  }

  // ---------- Automatic retry with backoff ----------
  function scheduleRetry(fn) {
    if (retryTimer) return;
    const delay = retryDelay;
    retryDelay = Math.min(retryDelay * 2, 60000);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (navigator.onLine === false) { status('cloudQueuedOffline', 'warning'); setRetry(fn); return; }
      fn();
    }, delay);
  }
  function cancelRetry() { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } retryDelay = 5000; }

  /**
   * Atomically merge the local board with the latest cloud doc and write it back.
   * Uses a Firestore transaction when available (retries automatically on conflict), else read-merge-write.
   */
  async function writeMerged(ref, localState) {
    const Logic = window.KanbanLogic || {};
    const same = (a, b) => {
      if (typeof Logic.statesEqual === 'function') { try { return Logic.statesEqual(a, b); } catch (_) { /* fall through */ } }
      try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; }
    };
    const merge = remote => {
      const remoteState = remote && remote.state ? remote.state : null;
      if (remoteState && Logic && typeof Logic.mergeStates === 'function') {
        // mergeStates expects per-card signatures ({cards, cols}); compute them from the stored agreed board.
        let base = null;
        const rawBase = readBase();
        if (rawBase && typeof Logic.boardSignatures === 'function') {
          try { base = rawBase.cards ? rawBase : Logic.boardSignatures(rawBase); } catch (_) { base = null; }
        }
        try { return base ? Logic.mergeStates(remoteState, localState, { base }) : Logic.mergeStates(remoteState, localState); } catch (_) { return localState; }
      }
      return localState;
    };
    if (db && typeof db.runTransaction === 'function') {
      let mergedOut = null;
      await withTimeout(db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const remote = snap && snap.exists && snap.data() ? snap.data() : null;
        const merged = remote && remote.state ? merge(remote) : localState;
        mergedOut = merged;
        // Anti-duplicate: if the cloud already holds exactly this board, do not write again (saves quota and
        // prevents an endless echo between two devices that just agreed on the same state).
        if (remote && remote.state && same(remote.state, merged)) return merged;
        tx.set(ref, docPayload(merged));
        return merged;
      }), TIMEOUTS.call);
      return mergedOut || localState;
    }
    const snap = await withTimeout(ref.get(), TIMEOUTS.call);
    const remote = snap && snap.exists && snap.data() ? snap.data() : null;
    const merged = remote && remote.state ? merge(remote) : localState;
    if (!(remote && remote.state && same(remote.state, merged))) {
      await withTimeout(ref.set(docPayload(merged)), TIMEOUTS.call);
    }
    return merged;
  }

  /** Read the cloud document, merge with local, write back if the cloud is missing local changes. */
  async function syncOnce(initial) {
    if (!user || !db) return false;
    if (flushing) return false;
    flushing = true;
    try {
      const ref = boardRef();
      let snap;
      try {
        snap = await withTimeout(ref.get(), TIMEOUTS.call);
      } catch (e) {
        reportError(e);
        const st = statusEl();
        if (st && st.dataset.state === 'error') st.textContent = T('cloudErrNetwork') + ' ' + T('cloudWillRetry');
        scheduleRetry(() => { if (user) syncOnce(false); });
        return false;
      }
      if (snap && snap.exists) {
        const data = snap.data() || {};
        if (initial) {
          // Safety copy of this device's board BEFORE the first merge changes it (kept per account, cleared on sign-out).
          try {
            const key = PRE_BACKUP_PREFIX + user.uid;
            if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(getBoard()));
          } catch (_) {}
        }
        const result = applyBoard(data);
        let finalState = result.state;
        if (result.cloudBehind || result.changed) {
          finalState = await writeMerged(ref, result.state);
          adoptBoard(finalState);
        }
        // The merged result is now the board both sides agree on: remember it as the base for conflict detection.
        writeBase(finalState || getBoard());
        if (typeof window.kanbanClearFreshLocal === 'function') window.kanbanClearFreshLocal();
        setPending(false);
        status('cloudSynced', 'success');
      } else {
        const state = getBoard();
        if (state) await withTimeout(ref.set(docPayload(state)), TIMEOUTS.call);
        if (state) writeBase(state);
        if (typeof window.kanbanClearFreshLocal === 'function') window.kanbanClearFreshLocal();
        setPending(false);
        status('cloudUploadedFirst', 'success');
      }
      cancelRetry();
      setRetry(null);
      subscribe();
      window.dispatchEvent(new CustomEvent('kanban-cloud-ready', { detail: { uid: user.uid } }));
      return true;
    } catch (e) {
      reportError(e);
      scheduleRetry(() => { if (user) syncOnce(false); });
      return false;
    } finally {
      flushing = false;
    }
  }

  function subscribe() {
    if (unsubscribe || !user) return;
    const ref = boardRef();
    unsubscribe = ref.onSnapshot(snapshot => {
      if (!snapshot.exists || !user) return;
      const data = snapshot.data() || {};
      if (data.clientId === clientId && !hasPending()) return; // our own echo
      if (applyingRemote) return;
      try {
        const result = applyBoard(data);
        if (result.cloudBehind) {
          // Send the merged result back so the other device receives it too.
          queueWrite(50);
          status('cloudMerged', 'success');
        } else if (result.changed) {
          status('cloudReceived', 'success');
        }
      } catch (e) {
        reportError(e);
      }
    }, error => {
      // Listener errors (e.g. lost network): show one short message; the next online event or retry resubscribes.
      const code = codeOf(error);
      if (RETRYABLE.includes(code)) {
        console.error(LOG_PREFIX, code);
        if (user) { status('cloudQueuedOffline', 'warning'); scheduleRetry(() => { if (user) syncOnce(false); }); }
      } else reportError(error);
    });
  }

  async function flushWrite() {
    if (!user || !db) return;
    if (applyingRemote) return;
    const state = getBoard(); if (!state) return;
    if (flushing) { queueWrite(400); return; }
    flushing = true;
    try {
      // Transactional read-merge-write: never overwrite another device's newer cards with a stale whole board.
      const ref = boardRef();
      const merged = await writeMerged(ref, state);
      setPending(false);
      status('cloudSynced', 'success');
      cancelRetry(); setRetry(null);
      const clean = window.KanbanLogic && window.KanbanLogic.sanitizeState ? window.KanbanLogic.sanitizeState(merged) : merged;
      if (clean) adoptBoard(clean);
      writeBase(clean || merged);
    } catch (e) {
      setPending(true);
      const code = codeOf(e);
      console.error(LOG_PREFIX, code, e && e.message);
      if (RETRYABLE.includes(code) || !ERROR_MAP[code]) {
        status('cloudQueuedOffline', 'warning');
        setRetry(() => { if (user) flushWrite(); });
        scheduleRetry(() => { if (user) flushWrite(); });
      } else {
        reportError(e);
      }
    } finally {
      flushing = false;
    }
  }

  function queueWrite(delay) {
    if (!user || applyingRemote || accountSwitching) return;
    setPending(true);
    status(navigator.onLine === false ? 'cloudQueuedOffline' : 'cloudSyncing', navigator.onLine === false ? 'warning' : 'muted');
    clearTimeout(writeTimer);
    writeTimer = setTimeout(flushWrite, typeof delay === 'number' ? delay : 700);
  }

  async function googleLogin() {
    if (busy) return;
    if (!auth) { pendingIntent = googleLogin; lastAction = googleLogin; initCloud(); return; }
    const provider = () => {
      const p = new firebase.auth.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      return p;
    };
    lastAction = googleLogin;
    setBusy(true); setRetry(null);
    status('cloudConnecting', 'muted');
    try {
      await withTimeout(auth.signInWithPopup(provider()), TIMEOUTS.auth, 'auth/timeout');
      setBusy(false);
      return;
    } catch (e) {
      const code = codeOf(e);
      if (code === 'auth/network-request-failed' || code === 'auth/timeout') {
        setBusy(false);
        reportError(e);
        const st = statusEl();
        if (st) st.textContent = T('cloudErrNetwork') + ' ' + T(inAppBrowser() ? 'cloudInAppRetryHint' : 'cloudWillRetry');
        setRetry(googleLogin);
        scheduleRetry(() => { if (!user) googleLogin(); });
        return;
      }
      const msg = (e && e.message) || '';
      const popupProblem = [
        'auth/popup-blocked', 'auth/popup-closed-by-user', 'auth/cancelled-popup-request',
        'auth/operation-not-supported-in-this-environment', 'auth/operation-not-supported',
        'auth/web-storage-unsupported', 'auth/internal-error'
      ].includes(code) || /popup|redirect|disallowed-useragent|operation-not-supported/i.test(code + ' ' + msg) && code !== 'auth/unauthorized-domain';
      if (!popupProblem) { setBusy(false); reportError(e, { retry: googleLogin }); return; }
      // Popups are often blocked in mobile browsers / installed PWAs / in-app browsers: switch to full-page redirect.
      try {
        await withTimeout(auth.signInWithRedirect(provider()), TIMEOUTS.auth, 'auth/timeout');
        // Page navigates away; if it comes back without a user the status below becomes idle again.
        status('cloudRedirecting', 'muted');
      } catch (x) {
        setBusy(false);
        reportError(x, { retry: googleLogin });
      }
    }
  }

  function validateEmailPass() {
    const email = ($('cloud-email').value || '').trim();
    const pass = $('cloud-password').value || '';
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status('cloudErrInvalidEmail', 'error'); $('cloud-email').focus(); return null; }
    if (!pass || pass.length < 6 || pass.length > 128) { status('cloudErrWeakPassword', 'error'); $('cloud-password').focus(); return null; }
    return { email, pass };
  }
  async function emailLogin() {
    if (busy) return;
    if (!auth) { pendingIntent = emailLogin; lastAction = emailLogin; initCloud(); return; }
    const v = validateEmailPass(); if (!v) return;
    lastAction = emailLogin;
    setBusy(true); setRetry(null); status('cloudConnecting', 'muted');
    try { await withTimeout(auth.signInWithEmailAndPassword(v.email, v.pass), TIMEOUTS.auth, 'auth/timeout'); setBusy(false); }
    catch (e) { setBusy(false); reportError(e, { retry: emailLogin }); }
  }
  async function emailRegister() {
    if (busy) return;
    if (!auth) { pendingIntent = emailRegister; lastAction = emailRegister; initCloud(); return; }
    const v = validateEmailPass(); if (!v) return;
    lastAction = emailRegister;
    setBusy(true); setRetry(null); status('cloudConnecting', 'muted');
    try {
      await withTimeout(auth.createUserWithEmailAndPassword(v.email, v.pass), TIMEOUTS.auth, 'auth/timeout');
      setBusy(false);
      status('cloudAccountCreated', 'success');
    } catch (e) { setBusy(false); reportError(e, { retry: emailRegister }); }
  }

  async function signOut() {
    // Read the queue BEFORE anything is cleared: unsynced local work must survive a sign-out.
    const queued = hasPending();
    const uid = user && user.uid;
    if (unsubscribe) { try { unsubscribe(); } catch (_) {} unsubscribe = null; }
    ready = false;
    lastAction = null;
    removeKey(LAST_UID_KEY);
    clearPreCloudBackups();
    cancelRetry(); setRetry(null);
    try { await withTimeout(auth.signOut(), TIMEOUTS.auth, 'auth/timeout'); } catch (e) { reportError(e); }
    // Clean sign-out (nothing waiting to be sent): remove this account's board, backups and base from the device so
    // the next person using it cannot read it. With unsynced changes the board and queue are kept and the user is told.
    if (!queued) {
      try { if (uid) localStorage.removeItem(BASE_KEY_PREFIX + uid); } catch (_) {}
      try { removeKey(QUEUE_KEY); removeKey(OWNER_KEY); } catch (_) {}
      lastOwnerUid = '';
      if (typeof window.kanbanCloudWipeLocalAfterSignOut === 'function') {
        try { window.kanbanCloudWipeLocalAfterSignOut(); } catch (e) { console.warn(LOG_PREFIX, e); }
      }
      lastSyncAt = 0; lastErrorKey = '';
      status('cloudStatusIdle', 'muted');
    }
  }

  function retryLast() {
    if (busy) return;
    if (!auth) {
      if (navigator.onLine === false) { status('cloudOfflineLib', 'warning'); setRetry(initCloud); return; }
      initCloud();
      return;
    }
    if (navigator.onLine === false) {
      status('cloudQueuedOffline', 'warning');
      setRetry(retryLast);
      return;
    }
    if (user) { cancelRetry(); syncOnce(!ready).then(ok => { if (ok) ready = true; }); return; }
    if (typeof lastAction === 'function' && lastAction !== retryLast) { const fn = lastAction; cancelRetry(); fn(); return; }
    const u = auth.currentUser;
    if (u) { user = u; setAuthUI(); syncOnce(true).then(ok => { if (ok) ready = true; }); return; }
    status(remembered() ? 'cloudReconnect' : 'cloudStatusIdle', remembered() ? 'warning' : 'muted');
  }

  async function handleAuth(userObj, restored) {
    authResolved = true;
    setBusy(false);
    if (!userObj) {
      if (hasPending()) status('cloudQueuedSignedOut', 'warning');
      else if (remembered() && navigator.onLine === false) status('cloudReconnectOffline', 'warning');
      else if (remembered()) status('cloudReconnect', 'warning');
      else status('cloudStatusIdle', 'muted');
      if (remembered() || hasPending() || lastAction) setRetry(retryLast); else setRetry(null);
      // The user pressed a sign-in button while the SDK was still loading: continue that action now.
      if (pendingIntent && navigator.onLine !== false) {
        const fn = pendingIntent; pendingIntent = null;
        fn();
      }
      return;
    }
    // New account on this device: never merge/send the previous account's local board or queued changes.
    const storedOwner = readKey(OWNER_KEY);
    const switched = (storedOwner && storedOwner !== userObj.uid) || (lastOwnerUid && lastOwnerUid !== userObj.uid);
    if (switched) {
      setPending(false);
      accountSwitching = true;
      try { if (typeof window.kanbanCloudResetLocalForNewAccount === 'function') window.kanbanCloudResetLocalForNewAccount(); }
      catch (e) { console.warn(LOG_PREFIX, e); }
      accountSwitching = false;
    } else {
      const owner = pendingOwner();
      if (owner && owner !== 'local' && owner !== userObj.uid) setPending(false);
    }
    lastOwnerUid = userObj.uid;
    writeKey(OWNER_KEY, userObj.uid);
    writeKey(LAST_UID_KEY, userObj.uid);
    (LEGACY_KEYS[OWNER_KEY] || []).forEach(removeKey);
    (LEGACY_KEYS[LAST_UID_KEY] || []).forEach(removeKey);
    LEGACY_PRE_BACKUPS.forEach(removeKey);
    if (navigator.onLine === false) {
      if (restored) status('cloudSignedInOffline', 'warning');
      else status('cloudQueuedOffline', 'warning');
      setRetry(retryLast);
      return;
    }
    status('cloudConnecting', 'muted');
    const ok = await syncOnce(true);
    if (ok) ready = true;
  }

  function bindAuthControls() {
    if (authControlsBound) return;
    authControlsBound = true;
    const google = $('cloud-google'); if (google) google.addEventListener('click', googleLogin);
    const form = $('cloud-auth-form');
    const submitBtn = $('cloud-email-login');
    if (form && form.tagName === 'FORM') form.addEventListener('submit', e => { e.preventDefault(); emailLogin(); });
    else if (submitBtn) submitBtn.addEventListener('click', emailLogin);
    const reg = $('cloud-register'); if (reg) reg.addEventListener('click', emailRegister);
    const out = $('cloud-signout'); if (out) out.addEventListener('click', () => signOut().catch(reportError));
    const retryBtn = $('cloud-retry'); if (retryBtn) retryBtn.addEventListener('click', retryLast);
  }

  function bindGlobalEvents() {
    window.addEventListener('kanban-state-saved', () => { if (!accountSwitching) queueWrite(); });
    window.addEventListener('online', () => {
      cancelRetry();
      setRetry(null);
      // Never pull the ~400 KB Firebase SDK just because the network flickered: only when a cloud session is wanted.
      if (!auth) { if (validConfig && (remembered() || hasPending() || settingsOpened)) initCloud(); return; }
      if (!user) {
        if (remembered()) {
          status('cloudCheckingAccount', 'muted');
          const u = auth.currentUser;
          if (u) { user = u; setAuthUI(); }
          retryLast();
        }
        return;
      }
      if (ready) flushWrite(); else syncOnce(true).then(ok => { if (ok) ready = true; });
    });
    window.addEventListener('offline', () => {
      if (user) { status('cloudSignedInOffline', 'warning'); setRetry(retryLast); }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (user && ready && navigator.onLine !== false && hasPending()) flushWrite();
    });
  }

  function initFirebase() {
    if (sdkBound) return;
    if (typeof firebase === 'undefined' || !firebase.initializeApp) {
      status('cloudSdkBlocked', 'warning');
      setRetry(initCloud);
      setBusy(false);
      return;
    }
    try {
      if (!firebase.apps.length) firebase.initializeApp(config);
      auth = firebase.auth(); db = firebase.firestore();
      sdkBound = true;
      auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});
      setBusy(false);
      if (!auth.currentUser) status('cloudCheckingAccount', 'muted');
      const redirectP = typeof auth.getRedirectResult === 'function' ? auth.getRedirectResult() : Promise.resolve(null);
      withTimeout(redirectP, TIMEOUTS.auth, 'auth/timeout').then(res => {
        if (res && res.user) status('cloudConnecting', 'muted');
      }).catch(e => {
        const code = codeOf(e);
        if (retryableCode(code)) { console.error(LOG_PREFIX, 'getRedirectResult', code); }
        else reportError(e);
      });
      auth.onAuthStateChanged(current => {
        const wasSignedIn = !!user;
        user = current; setAuthUI();
        if (!current) {
          if (unsubscribe) { try { unsubscribe(); } catch (_) {} unsubscribe = null; }
          ready = false;
          handleAuth(null, wasSignedIn);
          return;
        }
        handleAuth(current, wasSignedIn);
      });
      // A sign-in button pressed before the SDK finished loading: carry on with that login as soon as auth is ready.
      if (pendingIntent && !auth.currentUser && navigator.onLine !== false) {
        const intent = pendingIntent; pendingIntent = null;
        intent();
      }
    } catch (e) { reportError(e); setRetry(initCloud); }
  }

  /** Force the cloud document to exactly this board (used after "Reset all data" while signed in). */
  window.kanbanCloudReplaceBoard = async state => {
    if (!user || !db || !state) return false;
    try {
      if (unsubscribe) { try { unsubscribe(); } catch (_) {} unsubscribe = null; }
      await withTimeout(boardRef().set(docPayload(state)), TIMEOUTS.call);
      setPending(false);
      subscribe();
      return true;
    } catch (e) { reportError(e, { retry: retryLast }); return false; }
  };
  window.kanbanCloudIsSignedIn = () => !!user;
  window.kanbanCloudSyncNow = () => { if (user) flushWrite(); else retryLast(); };
  window.kanbanCloudRetry = retryLast;

  window.addEventListener('kanban-language-changed', () => {
    const el = statusEl();
    if (el && el.dataset.i18nKey) status(el.dataset.i18nKey, el.dataset.state || 'muted');
    showInAppNotice();
  });

  // Opening the settings panel (where the cloud account section lives) prepares the sign-in library on demand.
  window.addEventListener('kanban-open-settings', () => {
    settingsOpened = true;
    if (!validConfig || sdkBound || sdkPromise) return;
    if (navigator.onLine === false) { status('cloudOfflineLib', 'warning'); setRetry(initCloud); return; }
    initCloud();
  });

  document.addEventListener('DOMContentLoaded', () => {
    showInAppNotice();
    bindAuthControls();
    bindGlobalEvents();
    setAuthUI();
    if (!validConfig) return;
    if (remembered()) {
      // A returning user: reconnect quietly after the board is usable.
      status('cloudLoadingSdk', 'muted');
      scheduleIdle(initCloud);
    } else {
      // A visitor who never signed in: no SDK download at all until they open the cloud section.
      status('cloudStatusIdle', 'muted');
    }
  });

  function retryableCode(code) { return RETRYABLE.includes(code); }
})();
