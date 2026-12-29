/* Kanban v10: Firebase Authentication + per-user Firestore sync (compat SDK). */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const statusEl = () => $('cloud-status');
  const config = window.KANBAN_FIREBASE_CONFIG;
  const validConfig = config && config.apiKey && !String(config.apiKey).startsWith('YOUR_') && config.projectId && !String(config.projectId).startsWith('YOUR_');
  let auth = null, db = null, unsubscribe = null, user = null;
  let writeTimer = null, applyingRemote = false, clientId = '';
  try { clientId = localStorage.getItem('kanban-v10-client-id') || (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`); localStorage.setItem('kanban-v10-client-id', clientId); } catch (_) { clientId = `${Date.now()}`; }

  function status(message, kind = 'muted') {
    const el = statusEl(); if (!el) return;
    el.textContent = message; el.dataset.state = kind;
  }
  function setAuthUI() {
    const signed = !!user;
    $('cloud-user').textContent = signed ? (user.displayName || user.email || '') : 'وارد نشده‌اید';
    $('cloud-auth-form').classList.toggle('hidden', signed);
    $('cloud-account-actions').classList.toggle('hidden', !signed);
    $('cloud-google').disabled = !validConfig;
    $('cloud-email-login').disabled = !validConfig;
    $('cloud-register').disabled = !validConfig;
    if (!validConfig) status('برای فعال‌سازی ورود و همگام‌سازی، ابتدا Firebase را طبق راهنمای SETUP-FIREBASE.md تنظیم کنید.', 'warning');
  }
  function reportError(error) {
    console.error('Kanban Cloud:', error);
    const code = error && error.code;
    const messages = {
      'auth/invalid-email': 'آدرس ایمیل معتبر نیست.', 'auth/user-not-found': 'این حساب پیدا نشد.',
      'auth/wrong-password': 'رمز عبور اشتباه است.', 'auth/invalid-credential': 'ایمیل یا رمز عبور اشتباه است.',
      'auth/email-already-in-use': 'این ایمیل قبلاً ثبت‌نام کرده است.', 'auth/weak-password': 'رمز عبور باید حداقل ۶ کاراکتر باشد.',
      'auth/popup-closed-by-user': 'پنجره ورود بسته شد.', 'auth/unauthorized-domain': 'دامنه سایت در Firebase مجاز نشده است.',
      'permission-denied': 'دسترسی ابری رد شد؛ قوانین Firestore را بررسی کنید.'
    };
    status(messages[code] || `خطا در اتصال: ${error.message || 'خطای نامشخص'}`, 'error');
  }
  function getBoard() {
    if (typeof window.kanbanGetBoard === 'function') return window.kanbanGetBoard();
    return null;
  }
  function applyBoard(data) {
    if (!data || !data.state || typeof window.kanbanApplyRemoteBoard !== 'function') return;
    applyingRemote = true;
    try { window.kanbanApplyRemoteBoard(data.state); }
    finally { setTimeout(() => { applyingRemote = false; }, 0); }
  }
  async function syncFirstLoad(currentUser) {
    const ref = db.collection('users').doc(currentUser.uid).collection('kanban').doc('board');
    const snap = await ref.get();
    if (snap.exists) {
      try { localStorage.setItem(`kanban-v10-pre-cloud-backup-${Date.now()}`, JSON.stringify(getBoard())); } catch (_) {}
      applyBoard(snap.data());
      status('متصل و همگام‌سازی فعال است؛ اطلاعات ابری بارگذاری شد.', 'success');
    } else {
      const state = getBoard();
      if (state) await ref.set({ state, schemaVersion: 10, clientId, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
      status('حساب متصل شد؛ اطلاعات فعلی این دستگاه در فضای ابری ذخیره شد.', 'success');
    }
    if (unsubscribe) unsubscribe();
    unsubscribe = ref.onSnapshot(snapshot => {
      if (!snapshot.exists) return;
      const data = snapshot.data();
      if (data.clientId !== clientId && data.state) {
        applyBoard(data);
        status('تغییرات دستگاه دیگر دریافت و همگام شد.', 'success');
      }
    }, reportError);
    window.dispatchEvent(new CustomEvent('kanban-cloud-ready', { detail: { uid: currentUser.uid } }));
  }
  async function flushWrite() {
    if (!user || !db || applyingRemote) return;
    const state = getBoard(); if (!state) return;
    try {
      await db.collection('users').doc(user.uid).collection('kanban').doc('board').set({
        state, schemaVersion: 10, clientId,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      status('همه تغییرات ذخیره و همگام شد.', 'success');
    } catch (e) { reportError(e); }
  }
  function queueWrite() {
    if (!user || applyingRemote) return;
    status('در حال همگام‌سازی…', 'muted');
    clearTimeout(writeTimer); writeTimer = setTimeout(flushWrite, 700);
  }
  async function signOut() {
    if (unsubscribe) unsubscribe(); unsubscribe = null;
    await auth.signOut();
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!validConfig) { setAuthUI(); return; }
    try {
      if (!firebase.apps.length) firebase.initializeApp(config);
      auth = firebase.auth(); db = firebase.firestore();
      auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(reportError);
      $('cloud-google').addEventListener('click', async () => {
        try { const provider = new firebase.auth.GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' }); await auth.signInWithPopup(provider); }
        catch (e) { if (e.code === 'auth/popup-blocked') { try { await auth.signInWithRedirect(new firebase.auth.GoogleAuthProvider()); } catch (x) { reportError(x); } } else reportError(e); }
      });
      $('cloud-email-login').addEventListener('click', async () => {
        try { await auth.signInWithEmailAndPassword($('cloud-email').value.trim(), $('cloud-password').value); }
        catch (e) { reportError(e); }
      });
      $('cloud-register').addEventListener('click', async () => {
        try { await auth.createUserWithEmailAndPassword($('cloud-email').value.trim(), $('cloud-password').value); status('حساب ساخته شد و در حال اتصال است…', 'success'); }
        catch (e) { reportError(e); }
      });
      $('cloud-signout').addEventListener('click', () => signOut().catch(reportError));
      auth.getRedirectResult().catch(reportError);
      auth.onAuthStateChanged(async current => {
        user = current; setAuthUI();
        if (!current) { if (unsubscribe) unsubscribe(); unsubscribe = null; status('برای همگام‌سازی، وارد حساب خود شوید.', 'muted'); return; }
        status('در حال دریافت اطلاعات حساب…', 'muted');
        try { await syncFirstLoad(current); } catch (e) { reportError(e); }
      });
      window.addEventListener('kanban-state-saved', queueWrite);
      window.addEventListener('online', () => { if (user) syncFirstLoad(user).catch(() => flushWrite()); });
    } catch (e) { reportError(e); }
  });
})();
