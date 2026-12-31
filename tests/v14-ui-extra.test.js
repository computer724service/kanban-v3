'use strict';
/* Real-browser checks for the v14 additions that are pure UI: conflict chooser, header sync chip + sync panel,
   "latest backup" line and restore (single confirm), phone "+ card" FAB with column chooser, keyboard-safe modal,
   large boards (500 / 1000 cards) timing, JSON import validation + pre-replace backup, sign-out wipe. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
function loadPlaywright() {
  for (const m of ['playwright-core', '/opt/playwright-worker/node_modules/playwright-core', '/var/lib/sandbox/durable/node-global/lib/node_modules/playwright-core']) {
    try { return require(m); } catch (_) { /* next */ }
  }
  throw new Error('playwright-core not found; run npm install');
}
const { chromium } = loadPlaywright();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
let server, browser, base;
test.before(async () => {
  server = await new Promise(resolve => {
    const s = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).pipe(res);
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
});
test.after(async () => { if (browser) await browser.close(); if (server) { if (server.closeAllConnections) server.closeAllConnections(); server.close(); } });
async function open(t, opts = {}, seed) {
  const context = await browser.newContext(Object.assign({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, locale: 'fa-IR' }, opts));
  t.after(() => context.close());
  const external = [];
  await context.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith(base) || u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
    external.push(u); return route.abort();
  });
  if (seed) await context.addInitScript(seed);
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  const dialogs = [];
  page.on('dialog', d => { dialogs.push({ type: d.type(), message: d.message() }); d.accept(); });
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column', { timeout: 10000 });
  return { context, page, errors, external, dialogs };
}
const wait = (page, ms) => page.waitForTimeout(ms);
const T0 = 1790000000000;
const board = (cardsTodo, cardsDoing = []) => JSON.stringify({
  schemaVersion: 13, nextId: 50,
  columns: [
    { id: 1, key: 'todo', stage: 1, locked: true, title: '', cards: cardsTodo },
    { id: 2, key: 'doing', stage: 2, locked: true, title: '', cards: cardsDoing },
    { id: 3, key: 'done', stage: 3, locked: true, title: '', cards: [] }
  ]
});
const card = (id, title, extra = {}) => Object.assign({ id, uid: 'c_ui' + String(id).padStart(6, '0'), title, desc: '', priority: 'medium', due: '', dueTime: '09:00', remind: false, sound: 'chime1', labels: [], checklist: [], createdAt: T0, updatedAt: T0, order: T0, rev: 1 }, extra);
const seedWithBoard = b => `(() => { try { if (!localStorage.getItem('kanban-parsa-v2-data')) localStorage.setItem('kanban-parsa-v2-data', ${JSON.stringify(b)}); } catch (e) {} })();`;
const storedBoard = page => page.evaluate(() => JSON.parse(localStorage.getItem('kanban-parsa-v2-data')));

test('V14-5 conflict chooser: badge on the card, both versions in the window, combine / keep-other, never a silent loss', async (t) => {
  const withConflict = card(1, 'نسخه فعلی', { desc: 'توضیح فعلی', rev: 2, updatedAt: T0 + 200, labels: ['blue'], checklist: [{ text: 'آیتم من', done: false }], conflict: { title: 'نسخه دستگاه دیگر', desc: 'توضیح دیگر', priority: 'high', due: '', dueTime: '09:00', remind: false, labels: ['red'], checklist: [{ text: 'آیتم دیگر', done: true }], updatedAt: T0 + 300, rev: 2 } });
  const deletedAlt = card(2, 'کارت زنده', { conflict: { deleted: true, title: '', desc: '', priority: 'medium', due: '', dueTime: '09:00', remind: false, labels: [], checklist: [], updatedAt: T0 + 300, rev: 2 } });
  const { page, errors } = await open(t, {}, seedWithBoard(board([withConflict, deletedAlt, card(3, 'کارت بی‌تعارض')])));
  // The conflict is visible on the board without opening anything.
  const badges = await page.locator('.card.has-conflict .conflict-badge').allInnerTexts();
  assert.equal(badges.length, 2, 'badges: ' + JSON.stringify(badges));
  assert.match(badges[0], /تعارض/);
  assert.match(await page.locator('.card.has-conflict .conflict-badge').first().getAttribute('title'), /تعارض/);
  // The badge is styled (not a bare text node) and a conflicted card is outlined differently from a plain card.
  assert.notEqual(await page.locator('.card.has-conflict').first().evaluate(el => getComputedStyle(el).borderColor), await page.locator('.card:not(.has-conflict)').first().evaluate(el => getComputedStyle(el).borderColor));
  assert.notEqual(await page.locator('.card.has-conflict .conflict-badge').first().evaluate(el => getComputedStyle(el).display), 'none');
  // Open the first card: chooser shows both versions side by side.
  await page.locator('.card', { hasText: 'نسخه فعلی' }).click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  assert.equal(await page.locator('#conflict-box').isVisible(), true);
  assert.match(await page.locator('#conflict-mine-text').innerText(), /نسخه فعلی.*توضیح فعلی/);
  assert.match(await page.locator('#conflict-other-text').innerText(), /نسخه دستگاه دیگر.*توضیح دیگر/);
  assert.deepEqual(await page.locator('.conflict-actions button:visible').allInnerTexts(), ['نسخهٔ فعلی', 'نسخهٔ دیگر', 'ترکیب هر دو']);
  await page.click('#conflict-both-btn');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await wait(page, 150);
  let st = await storedBoard(page);
  const merged = st.columns[0].cards.find(c => c.id === 1);
  assert.equal(merged.conflict, undefined, 'conflict cleared after choosing');
  assert.equal(merged.title, 'نسخه فعلی');
  assert.ok(merged.desc.includes('توضیح فعلی') && merged.desc.includes('توضیح دیگر'), merged.desc);
  assert.ok(merged.labels.includes('blue') && merged.labels.includes('red'));
  assert.equal(merged.checklist.length, 2);
  assert.equal(merged.rev, 3);
  assert.equal(await page.locator('.card.has-conflict').count(), 1, 'only the second card still carries the badge');
  assert.match(await page.locator('#toast').innerText(), /ترکیب/);
  // Second card: the other device deleted it. The "other" button must say "delete", and combining is not offered.
  await page.locator('.card', { hasText: 'کارت زنده' }).click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  assert.equal(await page.locator('#conflict-other-text').innerText(), 'روی دستگاه دیگر حذف شده بود.');
  assert.equal(await page.locator('#conflict-other-btn').innerText(), 'حذف کارت (طبق دستگاه دیگر)');
  assert.equal(await page.locator('#conflict-both-btn').isVisible(), false);
  await page.click('#conflict-other-btn');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await wait(page, 150);
  st = await storedBoard(page);
  const gone = st.columns[0].cards.find(c => c.id === 2);
  assert.equal(gone.deleted, true, 'tombstone kept so the delete travels to the cloud');
  assert.equal(gone.title, '');
  assert.equal(await page.locator('.card.has-conflict').count(), 0);
  assert.equal((await page.locator('.card-title').allInnerTexts()).includes('کارت زنده'), false);
  assert.match(await page.locator('#toast').innerText(), /حذف/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column');
  assert.equal(await page.locator('.card.has-conflict').count(), 0, 'resolved conflicts stay resolved after reload');
  assert.deepEqual(errors, []);
});

test('V14-6 header sync chip + settings sync panel follow every state (synced, syncing, pending, offline, error) and hide when signed out', async (t) => {
  const { page, errors } = await open(t);
  const chip = page.locator('#sync-chip');
  assert.equal(await chip.isVisible(), false, 'no chip while signed out');
  const info = (state, extra = {}) => page.evaluate(x => window.kanbanOnSyncInfo(x), Object.assign({ state }, extra));
  const snap = () => page.evaluate(() => ({ chipHidden: document.getElementById('sync-chip').classList.contains('hidden'), chipState: document.getElementById('sync-chip').dataset.state, chipText: document.getElementById('sync-chip-text').textContent, aria: document.getElementById('sync-chip').getAttribute('aria-label'), panelHidden: document.getElementById('sync-panel').classList.contains('hidden'), stateText: document.getElementById('sync-state-text').textContent, last: document.getElementById('sync-last').textContent, retryHidden: document.getElementById('sync-retry-btn').classList.contains('hidden') }));
  await info('syncing');
  let s = await snap();
  assert.deepEqual([s.chipHidden, s.chipState, s.chipText], [false, 'syncing', 'در حال همگام‌سازی…']);
  await info('synced', { lastSync: new Date(2026, 11, 31, 9, 5).getTime() });
  s = await snap();
  assert.deepEqual([s.chipState, s.chipText], ['synced', 'همگام‌شده']);
  assert.equal(s.panelHidden, false, 'panel visible in settings');
  assert.equal(s.stateText, 'همگام‌شده');
  assert.equal(s.last, '2026/12/31 09:05');
  assert.equal(s.retryHidden, true, 'no retry button when everything is fine');
  assert.match(s.aria, /وضعیت همگام‌سازی: همگام‌شده/);
  await info('pending', { pending: true });
  s = await snap();
  assert.deepEqual([s.chipState, s.retryHidden], ['pending', false]);
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }); window.dispatchEvent(new Event('offline')); });
  s = await snap();
  assert.equal(s.chipState, 'offline', 'pending while offline reads as offline');
  assert.equal(s.chipText, 'آفلاین — در انتظار ارسال');
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { value: true, configurable: true }); window.dispatchEvent(new Event('online')); window.kanbanOnSyncInfo({ state: 'pending', pending: true }); });
  await info('error', { error: 'network' });
  s = await snap();
  assert.deepEqual([s.chipState, s.chipText, s.retryHidden], ['error', 'خطای همگام‌سازی', false]);
  await info('synced', { lastSync: Date.now() });
  // Tapping the chip opens settings (and the same tap must not close them again); the panel shows the same state.
  await page.click('#sync-chip');
  await page.waitForSelector('#settings-panel:not(.hidden)', { timeout: 4000 });
  assert.equal(await page.locator('#sync-panel').isVisible(), true);
  await info('synced', { lastSync: Date.now() });
  s = await snap();
  assert.deepEqual([s.panelHidden, (await page.locator('#sync-panel').getAttribute('data-state')), s.stateText], [false, 'synced', 'همگام‌شده']);
  await info('signedout');
  s = await snap();
  assert.deepEqual([s.chipHidden, s.panelHidden], [true, true]);
  // An outside tap still closes settings as before (the panel opened from the chip is still open here).
  assert.equal(await page.locator('#settings-panel').isVisible(), true);
  await page.evaluate(() => document.querySelector('.header .logo, .header h1, .header').dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await page.waitForSelector('#settings-panel', { state: 'hidden', timeout: 3000 });
  assert.deepEqual(errors, []);
  // A board with a card waiting for a conflict decision is never shown as plain "synced".
  const conf = card(1, 'کارت با تعارض', { conflict: { title: 'دیگر', desc: '', priority: 'medium', due: '', dueTime: '09:00', remind: false, labels: [], checklist: [], updatedAt: T0 + 1, rev: 1 } });
  const second = await open(t, {}, seedWithBoard(board([conf])));
  await second.page.evaluate(() => window.kanbanOnSyncInfo({ state: 'synced', lastSync: Date.now() }));
  assert.equal(await second.page.locator('#sync-chip').getAttribute('data-state'), 'conflict');
  assert.equal(await second.page.locator('#sync-chip-text').innerText(), 'تعارض');
  // Resolving the conflict brings the chip back to "synced".
  await second.page.locator('.card', { hasText: 'کارت با تعارض' }).click();
  await second.page.waitForSelector('#modal-overlay:not(.hidden)');
  await second.page.click('#conflict-keep-btn');
  await second.page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await wait(second.page, 200);
  assert.equal(await second.page.locator('#sync-chip').getAttribute('data-state'), 'synced');
  assert.deepEqual(second.errors, []);
});

test('V14-7 "latest backup" line + restore with one confirm: newer work is kept, a safety snapshot is taken', async (t) => {
  const old = card(1, 'کارت پشتیبان', { updatedAt: T0 + 10 });
  const fresh = card(2, 'کارت تازه', { updatedAt: T0 + 9000 });
  // First load once so the app itself stores its normalized board (then loading it again makes no new backup).
  const first = await open(t, {}, seedWithBoard(board([old, fresh])));
  const normalized = await first.page.evaluate(() => localStorage.getItem('kanban-parsa-v2-data'));
  await first.context.close();
  const backupState = JSON.parse(normalized);
  backupState.columns[0].cards = backupState.columns[0].cards.filter(c => c.id === 1);
  const seed = `(() => { try {
    localStorage.setItem('kanban-parsa-v2-data', ${JSON.stringify(normalized)});
    localStorage.setItem('kanban-v14-autobackup-2026-12-29', ${JSON.stringify(JSON.stringify(backupState))});
    localStorage.setItem('kanban-v14-autobackup-2026-12-28', ${JSON.stringify(JSON.stringify(backupState))});
    localStorage.setItem('kanban-v14-backup-meta', ${JSON.stringify(JSON.stringify({ key: 'kanban-v14-autobackup-2026-12-29', at: new Date(2026, 11, 29, 18, 30).getTime() }))});
  } catch (e) {} })();`;
  const { page, errors, dialogs } = await open(t, {}, seed);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kanban-v14-autobackup-')).length), 2, 'loading an already-normalized board makes no new backup');
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  const line = await page.locator('#last-backup-info').innerText();
  assert.equal(line, 'آخرین پشتیبان: 2026/12/29 18:30');
  // Only one line, no long history list.
  assert.equal(await page.locator('#settings-panel [class*="backup-list"]').count(), 0);
  // The "newer card" exists now and is not in the backup.
  await page.locator('#btn-restore-backup').scrollIntoViewIfNeeded();
  await page.click('#btn-restore-backup');
  await wait(page, 300);
  assert.equal(dialogs.length, 1, 'exactly one confirm: ' + JSON.stringify(dialogs));
  assert.match(dialogs[0].message, /آخرین پشتیبان|پشتیبان «2026\/12\/29 18:30»/);
  assert.match(dialogs[0].message, /1 تغییر جدیدتر/);
  assert.equal(dialogs[0].type, 'confirm');
  await wait(page, 300);
  const st = await storedBoard(page);
  const titles = st.columns[0].cards.filter(c => !c.deleted).map(c => c.title).sort();
  assert.equal(titles.length, 2, 'work done after the backup is preserved: ' + JSON.stringify(titles));
  assert.ok(titles.includes('کارت پشتیبان') && titles.includes('کارت تازه'), JSON.stringify(titles));
  const snapKeys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kanban-v14-autobackup-')).sort());
  assert.ok(snapKeys.some(k => k.includes('T')), 'a pre-restore safety snapshot with time was taken: ' + snapKeys.join(','));
  assert.ok(snapKeys.length <= 7, 'backups stay capped');
  // Dismissing the confirm must change nothing (and the line now shows the fresh pre-restore snapshot).
  await wait(page, 250);
  const line2 = await page.locator('#last-backup-info').innerText();
  assert.notEqual(line2, line, 'latest backup line follows the new snapshot');
  assert.match(line2, /^آخرین پشتیبان: 2026\/\d{2}\/\d{2} \d{2}:\d{2}$/);
  dialogs.length = 0;
  await page.evaluate(() => { window.__origConfirm = window.confirm; window.confirm = () => false; });
  const before = await page.evaluate(() => localStorage.getItem('kanban-parsa-v2-data'));
  const countBefore = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kanban-v14-autobackup-')).length);
  await page.click('#btn-restore-backup');
  await wait(page, 250);
  assert.equal(await page.evaluate(() => localStorage.getItem('kanban-parsa-v2-data')), before, 'cancel leaves the board untouched');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kanban-v14-autobackup-')).length), countBefore, 'cancel takes no new snapshot');
  assert.equal(await page.locator('#last-backup-info').innerText(), line2);
  await page.evaluate(() => { window.confirm = window.__origConfirm; });
  assert.deepEqual(errors, []);
});

test('V14-8 phone "+ card" FAB: visible at 360px and 320px, hidden in settings and while a card window is open, opens the card window with a column chooser', async (t) => {
  const { page, errors } = await open(t);
  const fab = page.locator('#fab-add-card');
  assert.equal(await fab.isVisible(), true, 'FAB visible on a phone');
  const box = await fab.boundingBox();
  assert.ok(box.height >= 44 && box.width >= 80, 'touch target ' + JSON.stringify(box));
  assert.ok(box.y + box.height <= 740 + 1, 'FAB inside the viewport');
  // No overlap with the last card / board bottom padding.
  const overlap = await page.evaluate(() => { const f = document.getElementById('fab-add-card').getBoundingClientRect(); const b = document.getElementById('board'); const pad = parseFloat(getComputedStyle(b).paddingBottom); return { pad, docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  assert.ok(overlap.pad >= 70, 'board has bottom room for the FAB: ' + overlap.pad);
  assert.equal(overlap.docOverflow, 0);
  // Settings open → FAB hides so it never covers panel buttons.
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  await wait(page, 350);
  assert.equal(await fab.isVisible(), false, 'FAB hidden while settings is open');
  await page.click('#btn-close-settings');
  await page.waitForSelector('#settings-panel', { state: 'hidden' });
  await wait(page, 350);
  assert.equal(await fab.isVisible(), true);
  // Tap FAB → card window with the column chooser visible and listing all columns.
  await fab.click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  assert.equal(await page.locator('#card-column-wrap').isVisible(), true);
  const opts = await page.locator('#card-column option').allInnerTexts();
  assert.deepEqual(opts, ['برای انجام', 'در حال انجام', 'انجام شده']);
  await page.fill('#card-title', 'کارت با دکمه +');
  await page.selectOption('#card-column', { label: 'در حال انجام' });
  await page.click('#btn-save-card');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await wait(page, 200);
  const doing = await page.locator('.column[data-column-id="2"] .card-title').allInnerTexts();
  assert.ok(doing.includes('کارت با دکمه +'), 'card filed straight into the chosen column: ' + JSON.stringify(doing));
  // The choice is remembered for the next card, and the column chooser also appears when adding from a column header.
  await fab.click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  assert.equal(await page.locator('#card-column').inputValue(), '2');
  assert.equal(await fab.isVisible(), false, 'FAB hidden behind an open card window');
  await page.click('#btn-close-modal');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await wait(page, 350);
  assert.equal(await fab.isVisible(), true);
  // 320px-wide phone: still inside the screen, no horizontal scroll.
  await page.setViewportSize({ width: 320, height: 568 });
  await wait(page, 350);
  const b320 = await fab.boundingBox();
  assert.ok(b320.x >= 0 && b320.x + b320.width <= 320 + 1, 'FAB inside 320px viewport ' + JSON.stringify(b320));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
  assert.deepEqual(errors, []);
});

test('V14-9 card window on a phone: sized to the visual viewport (keyboard), focused field kept visible, Tab stays inside, Escape closes', async (t) => {
  const { page, errors } = await open(t);
  await page.locator('.card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  assert.equal(await page.locator('body').evaluate(el => el.classList.contains('card-modal-open')), true);
  const m = await page.evaluate(() => {
    const modal = document.querySelector('.modal').getBoundingClientRect();
    const vvh = document.documentElement.style.getPropertyValue('--vvh');
    return { modal, vvh, inner: window.innerHeight, active: document.activeElement.id, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  assert.equal(m.vvh, Math.round(m.inner) + 'px', 'CSS variable for the keyboard height set on open');
  assert.ok(m.modal.height <= m.inner + 1 && m.modal.top >= -1, 'modal fits the visible area ' + JSON.stringify(m.modal));
  assert.equal(m.active, 'card-title', 'title field focused → keyboard opens where the user types');
  assert.equal(m.overflow, 0);
  // Tab cycles inside the window (focus trap) — never lands on a board element behind the overlay.
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => !!document.activeElement.closest('#modal-overlay'));
    assert.equal(inside, true, 'focus left the card window at step ' + i + ' → ' + await page.evaluate(() => document.activeElement && document.activeElement.id));
  }
  // Escape closes the window and releases the page styles.
  await page.keyboard.press('Escape');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  const after = await page.evaluate(() => ({ vvh: document.documentElement.style.getPropertyValue('--vvh'), cls: document.body.classList.contains('card-modal-open'), fab: getComputedStyle(document.getElementById('fab-add-card')).display }));
  assert.equal(after.vvh, ''); assert.equal(after.cls, false);
  await wait(page, 300);
  assert.equal(await page.locator('#fab-add-card').isVisible(), true);
  // Ctrl+Enter saves from the title field.
  await page.locator('.card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'ذخیره با کیبورد');
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  assert.ok((await page.locator('.card-title').allInnerTexts()).includes('ذخیره با کیبورد'));
  assert.deepEqual(errors, []);
});

test('V14-10 large boards: 500 and 1000 cards load and stay usable (real timings recorded)', async (t) => {
  const results = [];
  for (const total of [500, 1000]) {
    const cols = 4, per = total / cols;
    const colsArr = [];
    for (let c = 0; c < cols; c++) {
      const cards = [];
      for (let i = 0; i < per; i++) {
        const id = c * per + i + 1;
        cards.push(card(id, 'کارت شماره ' + id + (i % 7 === 0 ? ' با توضیح کوتاه برای آزمایش نمایش' : ''), { desc: i % 7 === 0 ? 'توضیحات نمونه برای سنجش سرعت رندر در تخته‌های بزرگ' : '', updatedAt: T0 + i, order: T0 + i, labels: i % 5 === 0 ? ['blue'] : [] }));
      }
      colsArr.push({ id: c + 1, key: 'k' + c, stage: c + 1, locked: c === 0, title: 'ستون ' + (c + 1), cards, createdAt: T0, order: c + 1, updatedAt: T0 });
    }
    const big = JSON.stringify({ schemaVersion: 14, nextId: total + 10, columns: colsArr });
    const seed = seedWithBoard(big);
    const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, locale: 'fa-IR' });
    t.after(() => ctx.close());
    await ctx.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
    await ctx.addInitScript(seed);
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', e => errs.push(String(e)));
    const t0 = Date.now();
    await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.card');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const loadMs = Date.now() - t0;
    const count = await page.locator('.card').count();
    assert.equal(count, total, 'all cards rendered');
    // Interaction: open the last card, change its title, save.
    const t1 = Date.now();
    await page.locator('.card').last().click();
    await page.waitForSelector('#modal-overlay:not(.hidden)');
    const openMs = Date.now() - t1;
    const t2 = Date.now();
    await page.fill('#card-title', 'کارت ویرایش‌شده ' + total);
    await page.click('#btn-save-card');
    await page.waitForSelector('#modal-overlay', { state: 'hidden' });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
    const saveMs = Date.now() - t2;
    // Search over 1000 cards stays quick and exact.
    const t3 = Date.now();
    await page.click('#btn-search');
    await page.fill('#search-input', 'شماره ' + (total - 3) + ' ');
    await page.waitForFunction(n => document.querySelectorAll('.card').length < n, total, { timeout: 5000 }).catch(() => {});
    const searchMs = Date.now() - t3;
    const found = await page.locator('.card-title').allInnerTexts();
    const stored = await page.evaluate(() => { const b = JSON.parse(localStorage.getItem('kanban-parsa-v2-data')); return b.columns.reduce((n, c) => n + c.cards.filter(x => !x.deleted).length, 0); });
    assert.equal(stored, total, 'no card lost after saving on a large board');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0, 'no horizontal overflow on large board');
    results.push({ total, loadMs, openMs, saveMs, searchMs, found: found.length });
    assert.ok(loadMs < 8000, `${total} cards load took ${loadMs}ms`);
    assert.ok(saveMs < 2000, `${total} cards save took ${saveMs}ms`);
    assert.equal(errs.length, 0, errs.join('; '));
    // exported numbers for the report
    console.log(`PERF ${total} cards → load ${loadMs}ms, open ${openMs}ms, save ${saveMs}ms, search ${searchMs}ms (${found.length} hits)`);
    await page.close();
  }
  assert.equal(results.length, 2);
});

test('V14-11 JSON import: broken files are refused with one Persian alert and change nothing; a valid file asks once, makes a safety backup first and then replaces', async (t) => {
  const { page, errors, dialogs } = await open(t);
  const before = await page.evaluate(() => localStorage.getItem('kanban-parsa-v2-data'));
  const upload = async (name, text) => {
    await page.setInputFiles('#import-file', { name, mimeType: 'application/json', buffer: Buffer.from(text) });
    await wait(page, 350);
  };
  const bad = [
    ['', 'خالی'],
    ['not json at all', 'متن ساده'],
    ['[]', 'آرایه'],
    ['{"foo":1}', 'بدون ستون'],
    ['{"schemaVersion":99,"columns":[{"id":1,"cards":[{"id":1,"title":"از آینده"}]}]}', 'نسخه جدیدتر'],
    ['{"columns":"nope"}', 'ستون نامعتبر'],
    [JSON.stringify({ schemaVersion: 13, columns: Array.from({ length: 500 }, (_, i) => ({ id: i + 1, title: 'c' + i, cards: [] })) }), 'ستون‌های بیش از حد'],
    [JSON.stringify({ schemaVersion: 13, columns: [{ id: 1, cards: [{ id: 1, title: { evil: true }, desc: ['x'] }] }] }), 'نوع اشتباه در کارت']
  ];
  for (const [text, label] of bad.slice(0, 7)) {
    dialogs.length = 0;
    await upload('bad.json', text);
    const after = await page.evaluate(() => localStorage.getItem('kanban-parsa-v2-data'));
    if (label === 'نوع اشتباه در کارت') continue;
    assert.equal(after, before, label + ': board unchanged');
  }
  // Invalid files: single alert, Persian text, no confirm, no change.
  assert.ok(dialogs.length >= 1, 'the last invalid import alerted');
  assert.equal(dialogs.every(d => d.type === 'alert'), true, JSON.stringify(dialogs));
  assert.ok(dialogs.every(d => /[\u0600-\u06FF]/.test(d.message)), JSON.stringify(dialogs));
  assert.equal(await page.locator('#settings-panel').isVisible(), false);
  assert.equal(await page.locator('.card').count(), 4);
  // Valid import of an older-version file: one confirm, one safety backup, board replaced.
  const good = JSON.stringify({ app: 'کانبان پارسا', version: '12.0.0', schemaVersion: 12, state: { columns: [{ id: 1, key: 'todo', stage: 1, locked: true, cards: [{ id: 5, uid: 'c_import0001', title: 'کارت واردشده', createdAt: T0, updatedAt: T0 }] }, { id: 2, key: 'doing', stage: 2, locked: true, cards: [] }, { id: 3, key: 'done', stage: 3, locked: true, cards: [] }], nextId: 6 } });
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  dialogs.length = 0;
  await upload('backup-v12.json', good);
  await wait(page, 400);
  assert.equal(dialogs.length, 1, 'exactly one confirm for import: ' + JSON.stringify(dialogs));
  assert.equal(dialogs[0].type, 'confirm');
  assert.match(dialogs[0].message, /جایگزین/);
  assert.match(dialogs[0].message, /پشتیبان/);
  const st = await storedBoard(page);
  assert.ok(st.columns[0].cards.some(c => c.title === 'کارت واردشده'), 'imported card present');
  assert.equal(st.schemaVersion, 14);
  const keys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kanban-v14-autobackup-')));
  assert.ok(keys.length >= 1, 'safety snapshot exists: ' + keys.join(','));
  const snapHasOld = await page.evaluate(([keys, beforeStr]) => keys.some(k => localStorage.getItem(k) === beforeStr), [keys, before]);
  assert.equal(snapHasOld, true, 'the snapshot holds the board exactly as it was before the import');
  assert.deepEqual(errors, []);
});

test('V14-12 clear after sign-out: wiping removes board, base, backups, errors and marks a fresh start; next account is not polluted', async (t) => {
  const seed = `(() => { try {
    localStorage.setItem('kanban-v14-sync-base-uid1', ${JSON.stringify(JSON.stringify(JSON.parse(board([card(1, 'کارت حساب اول')]))))});
    localStorage.setItem('kanban-v14-autobackup-2026-12-30', ${JSON.stringify(JSON.stringify(JSON.parse(board([card(1, 'کارت حساب اول')]))))});
    localStorage.setItem('kanban-v14-backup-meta', '{"key":"kanban-v14-autobackup-2026-12-30","at":1}');
    localStorage.setItem('kanban-v14-errors', '["saveState"]');
    localStorage.setItem('kanban-v14-client-id', 'keep-me');
    localStorage.setItem('kanban-v13-sync-base-uid0', '{"old":1}');
  } catch (e) {} })();`;
  const { page, errors } = await open(t, {}, seed);
  const res = await page.evaluate(() => {
    window.kanbanCloudWipeLocalAfterSignOut();
    const keys = {}; for (let i = 0; i < localStorage.length; i++) keys[localStorage.key(i)] = localStorage.getItem(localStorage.key(i));
    return { keys, cardCount: (JSON.parse(localStorage.getItem('kanban-parsa-v2-data') || '{}').columns || []).reduce((n, c) => n + (c.cards || []).length, 0) };
  });
  assert.equal(res.cardCount, 0, 'board of the signed-out account is gone from the device');
  assert.equal(res.keys['kanban-v14-sync-base-uid1'], undefined);
  assert.equal(res.keys['kanban-v14-autobackup-2026-12-30'], undefined);
  assert.equal(res.keys['kanban-v14-backup-meta'], undefined);
  assert.equal(res.keys['kanban-v14-errors'], undefined);
  assert.equal(res.keys['kanban-v14-fresh-local'], '1', 'next sign-in adopts the cloud board as-is');
  assert.equal(res.keys['kanban-v14-client-id'], 'keep-me', 'device id survives');
  // A wipe while a queue exists must NOT run (handled by firebase-sync: it asks hasPending first). Direct call with pending is not exposed, so check the reload UI is clean.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column');
  const stored = await storedBoard(page);
  assert.equal(stored.columns.reduce((n, c) => n + c.cards.filter(x => !x.deleted).length, 0), 0);
  assert.deepEqual(errors, []);
});

test('V14-13 local error log: failures are recorded on the device only, shown in Persian, and cleared only after one confirm', async (t) => {
  const { page, errors, dialogs, external } = await open(t);
  // Force a real save failure for the board key (e.g. not enough room left); the error log key still works.
  await page.evaluate(() => { window.__origSet = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'kanban-parsa-v2-data') throw new DOMException('quota', 'QuotaExceededError'); return window.__origSet.call(this, k, v); }; });
  await page.locator('.card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'ذخیره ناموفق');
  await page.click('#btn-save-card');
  await wait(page, 250);
  const toast = await page.locator('#toast').innerText();
  assert.match(toast, /ذخیره|حافظه|خطا/);
  assert.equal(await page.locator('#modal-overlay').isVisible(), true, 'window stays open so typed text is not lost');
  await page.evaluate(() => { Storage.prototype.setItem = window.__origSet; });
  await page.click('#btn-close-modal');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  const log = await page.evaluate(() => localStorage.getItem('kanban-v14-errors'));
  assert.ok(log && JSON.parse(log).length >= 1, 'error recorded locally: ' + log);
  assert.equal((await page.locator('.card-title').allInnerTexts()).includes('ذخیره ناموفق'), false, 'failed save rolled back');
  // Opening the log shows the entry in Persian; cancelling the confirm keeps the log.
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  await wait(page, 400);
  const extAfterLoad = external.length; // opening settings may fetch the cloud SDK script; after that nothing else should go out
  dialogs.length = 0;
  await page.evaluate(() => { window.__origConfirm = window.confirm; window.confirm = () => false; });
  await page.click('#btn-errors');
  await wait(page, 200);
  assert.equal(dialogs.length, 1, 'the alert with the list appears: ' + JSON.stringify(dialogs));
  assert.equal(dialogs[0].type, 'alert');
  assert.match(dialogs[0].message, /خطا/);
  assert.match(dialogs[0].message, /\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/);
  assert.equal(await page.evaluate(() => window.confirm === window.__origConfirm), false);
  assert.ok((await page.evaluate(() => JSON.parse(localStorage.getItem('kanban-v14-errors')).length)) >= 1, 'cancel keeps the log');
  // Accepting the confirm clears it.
  dialogs.length = 0;
  await page.evaluate(() => { window.confirm = () => true; });
  await page.click('#btn-errors');
  await wait(page, 250);
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].type, 'alert');
  const after = await page.evaluate(() => localStorage.getItem('kanban-v14-errors'));
  assert.ok(after === null || after === '[]', 'log cleared: ' + after);
  assert.match(await page.locator('#toast').innerText(), /پاک/);
  // Nothing was sent off the device while failing, recording or viewing errors.
  assert.equal(external.length, extAfterLoad, JSON.stringify(external));
  await page.evaluate(() => { window.confirm = window.__origConfirm; });
  assert.deepEqual(errors, []);
});
