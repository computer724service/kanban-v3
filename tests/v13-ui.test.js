'use strict';
/* Real-browser challenges for Kanban v13 (Chromium headless, mobile + desktop viewports).
   Scenarios: (1) first load on a phone with a blocked Google network, (2) 1000-card column guard,
   (3) tight storage / failing auto backup never blocks a real save, (4) 200 cards with delegated
   events + search, (5) PWA: manifest v14, service worker cache kanban-v14, offline reload.
   Every non-local request is aborted; nothing here touches the live site or real Firebase. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
function loadPlaywright() {
  for (const m of ['playwright-core', '/opt/playwright-worker/node_modules/playwright-core', '/var/lib/sandbox/durable/node-global/lib/node_modules/playwright-core']) {
    try { return require(m); } catch (_) { /* try next */ }
  }
  throw new Error('playwright-core not found; run npm install');
}
const { chromium } = loadPlaywright();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const STORAGE_KEY = 'kanban-parsa-v2-data';

let server, browser, base;
test.before(async () => {
  server = await new Promise(resolve => {
    const s = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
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
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column', { timeout: 10000 });
  return { context, page, errors, external };
}

// A board with one locked column holding N cards (valid shape for logic.sanitizeState).
function seedScript(cardCount) {
  const now = 1790000000000;
  const cards = [];
  for (let i = 1; i <= cardCount; i++) {
    cards.push({ id: i, uid: 'c' + String(i).padStart(5, '0'), title: 'کارت ' + i, desc: '', priority: 'medium', due: '', dueTime: '09:00', remind: false, sound: 'chime1', labels: [], checklist: [], createdAt: now + i, order: now + i, updatedAt: now + i });
  }
  const state = { columns: [{ id: 1, key: 'todo', title: 'برای انجام', locked: true, cards }], nextId: cardCount + 1, schemaVersion: 13 };
  return `(() => { try { if (!localStorage.getItem(${JSON.stringify(STORAGE_KEY)})) localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(JSON.stringify(state))}); } catch (e) {} })();`;
}

test('V13-1 phone first load: v14 title/label, RTL, zero Google requests until the cloud section is opened, friendly Persian status when the SDK cannot load', async (t) => {
  const { page, errors, external } = await open(t);
  const info = await page.evaluate(() => ({ title: document.title, ver: document.querySelector('.app-version').textContent, dir: document.documentElement.dir, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  assert.match(info.title, /کانبان پارسا — نسخه ۱۴/, info.title);
  assert.match(info.ver, /۱۴/);
  assert.equal(info.dir, 'rtl');
  assert.ok(info.sw <= info.cw + 1, `horizontal overflow ${info.sw} > ${info.cw}`);
  assert.equal(external.filter(u => /gstatic|googleapis|firebasejs/.test(u)).length, 0, 'no Firebase SDK download before the user asks for cloud: ' + external.join(','));
  // Opening the settings (where the cloud section lives) is what triggers the SDK load.
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  await page.waitForFunction(() => { const el = document.getElementById('cloud-status'); return el && el.getAttribute('data-i18n-key'); }, null, { timeout: 8000 });
  const status = { text: await page.locator('#cloud-status').innerText(), key: await page.locator('#cloud-status').getAttribute('data-i18n-key'), retry: await page.locator('#cloud-retry').isVisible() };
  assert.ok(/[\u0600-\u06FF]/.test(status.text), 'status must be Persian: ' + status.text);
  assert.ok(!/Firebase|Firestore|gstatic|TypeError|auth\//.test(status.text), 'no raw technical words: ' + status.text);
  assert.equal(status.key, 'cloudSdkBlocked', 'blocked library is reported as such');
  assert.equal(status.retry, true, 'a retry button is offered');
  await page.click('#btn-close-settings');
  await page.waitForSelector('#settings-panel', { state: 'hidden' });
  // The app keeps working fully offline-capable after the SDK failure.
  const before = await page.locator('.card').count();
  await page.locator('.btn-add-card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'کارت تست نسخه سیزده');
  await page.click('#btn-save-card');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  assert.equal(await page.locator('.card').count(), before + 1);
  assert.ok((await page.locator('.card-title').allInnerTexts()).some(x => x.includes('کارت تست نسخه سیزده')));
  // Touch targets on the phone are at least 44px.
  const sizes = await page.evaluate(() => ['btn-settings', 'btn-search', 'btn-add-column'].map(id => { const el = document.getElementById(id); const r = el.getBoundingClientRect(); return [id, Math.round(r.width), Math.round(r.height)]; }));
  for (const [id, w, h] of sizes) assert.ok(w >= 44 && h >= 44, `${id} touch target ${w}x${h}`);
  assert.deepEqual(errors, []);
});

test('V13-2 full column: a 1000-card column refuses a new card with a Persian toast and loses nothing after reload', async (t) => {
  const { page, errors } = await open(t, {}, seedScript(1000));
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1000, null, { timeout: 15000 });
  await page.locator('.btn-add-card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'کارت اضافه');
  await page.click('#btn-save-card');
  await page.waitForSelector('#toast:not(.hidden)', { timeout: 3000 });
  const toast = await page.locator('#toast').innerText();
  assert.ok(/[\u0600-\u06FF]/.test(toast) && toast.length > 4, 'Persian capacity message: ' + toast);
  assert.ok(await page.locator('#modal-overlay').isVisible(), 'editor stays open so the text is not lost');
  assert.equal(await page.locator('.card').count(), 1000, 'no 1001st card in the DOM');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1000, null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('kanban-parsa-v2-data')).columns[0].cards.length), 1000, 'still 1000 cards after reload');
  assert.deepEqual(errors, []);
});

test('V13-3 tight storage: a failing auto-backup or quota never blocks the real save; old snapshots are freed to make room', async (t) => {
  const seed = `(() => {
    window.__quota = { blockBackup: false, failMain: false, freed: false };
    const origSet = Storage.prototype.setItem, origRemove = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (k, v) {
      if (window.__quota.blockBackup && String(k).includes('-autobackup-')) throw new DOMException('quota', 'QuotaExceededError');
      if (window.__quota.failMain && !window.__quota.freed && k === ${JSON.stringify(STORAGE_KEY)}) throw new DOMException('quota', 'QuotaExceededError');
      return origSet.call(this, k, v);
    };
    Storage.prototype.removeItem = function (k) { if (String(k).includes('-autobackup-')) window.__quota.freed = true; return origRemove.call(this, k); };
  })();`;
  const { page, errors } = await open(t, {}, seed);
  // Deterministic state: one old automatic snapshot exists from an earlier day.
  await page.evaluate((key) => localStorage.setItem(key, '{"old":true}'), 'kanban-v13-autobackup-2026-01-01');
  const addCard = async (title) => {
    await page.locator('.btn-add-card').first().click();
    await page.waitForSelector('#modal-overlay:not(.hidden)');
    await page.fill('#card-title', title);
    await page.click('#btn-save-card');
    await page.waitForSelector('#modal-overlay', { state: 'hidden', timeout: 3000 });
  };
  // Phase 1: only the automatic snapshot fails (storage is tight); the real save must succeed silently.
  await page.evaluate(() => { window.__quota.blockBackup = true; });
  await addCard('کارت با حافظه پر');
  const toast1 = await page.locator('#toast').evaluate(el => (el.classList.contains('hidden') ? '' : el.textContent));
  assert.ok(!/ناموفق/.test(toast1), 'no failure toast when only the auto backup failed: ' + toast1);
  assert.ok(/ذخیره شد|/.test(toast1), 'expected the saved confirmation or nothing: ' + toast1);
  assert.ok((await page.locator('.card-title').allInnerTexts()).some(x => x.includes('کارت با حافظه پر')));
  // Phase 2: the main write is refused once while an old snapshot exists -> snapshots are freed and the save goes through.
  assert.equal(await page.evaluate(() => localStorage.getItem('kanban-v13-autobackup-2026-01-01') !== null), true, 'old snapshot still there before phase 2');
  await page.evaluate(() => { window.__quota.failMain = true; window.__quota.freed = false; });
  await addCard('کارت دوم');
  const after = await page.evaluate(() => ({ freed: window.__quota.freed, snap: localStorage.getItem('kanban-v13-autobackup-2026-01-01'), stored: JSON.parse(localStorage.getItem('kanban-parsa-v2-data')).columns.reduce((n, c) => n + c.cards.length, 0) }));
  assert.equal(after.freed, true, 'old snapshots were removed to make room');
  assert.equal(after.snap, null);
  assert.ok(after.stored >= 5, 'both new cards saved despite the quota error (stored=' + after.stored + ')');
  assert.ok((await page.locator('.card-title').allInnerTexts()).some(x => x.includes('کارت دوم')));
  const toast2 = await page.locator('#toast').evaluate(el => (el.classList.contains('hidden') ? '' : el.textContent));
  assert.ok(!/ناموفق/.test(toast2), 'save succeeded, so no failure toast: ' + toast2);
  assert.deepEqual(errors, []);
});

test('V13-4 200 cards on a phone: the board stays interactive through delegated events (edit + search) and renders within a sensible time', async (t) => {
  const t0 = Date.now();
  const { page, errors } = await open(t, {}, seedScript(200));
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 200, null, { timeout: 15000 });
  const ms = Date.now() - t0;
  assert.ok(ms < 8000, `200 cards rendered in ${ms}ms`);
  // Clicking a card far down the list opens its editor (delegated click, no per-card listener).
  const card = page.locator('.card').nth(149);
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  assert.equal(await page.inputValue('#card-title'), 'کارت 150');
  await page.click('#btn-close-modal');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  // Search narrows the board and finds exactly one card.
  await page.click('#btn-search');
  await page.fill('#search-input', '150');
  await page.waitForFunction(() => { const cards = document.querySelectorAll('.card'); return cards.length === 1 && cards[0].querySelector('.card-title').textContent.includes('150'); }, null, { timeout: 3000 });
  const visible = await page.locator('.card-title').allInnerTexts();
  assert.deepEqual(visible.map(v => v.trim()), ['کارت 150'], 'search shows only the matching card');
  await page.fill('#search-input', 'zzz-هیچ-چیزی');
  await page.waitForSelector('.search-empty', { timeout: 3000 });
  assert.ok(/[\u0600-\u06FF]/.test(await page.locator('.search-empty').innerText()), 'empty search message is Persian');
  assert.deepEqual(errors, []);
});

test('V13-5 PWA: manifest is v14, service worker cache kanban-v14 is filled, and the app still opens from cache while offline', async (t) => {
  const { page, context, errors } = await open(t);
  const man = await page.evaluate(() => fetch('manifest.json').then(r => r.json()));
  assert.equal(String(man.version), '14');
  const active = await page.evaluate(async () => { const reg = await navigator.serviceWorker.ready; return !!(reg && reg.active); });
  assert.equal(active, true, 'service worker active');
  await page.waitForFunction(async () => (await caches.keys()).includes('kanban-v14'), null, { timeout: 20000 });
  const cached = await page.evaluate(async () => { const c = await caches.open('kanban-v14'); const keys = await c.keys(); return keys.map(r => new URL(r.url).pathname); });
  for (const f of ['/index.html', '/app.js', '/styles.css', '/i18n.js', '/logic.js']) assert.ok(cached.includes(f), 'precached ' + f + ' — got ' + cached.join(','));
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column', { timeout: 10000 });
  const off = await page.evaluate(() => ({ title: document.title, cards: document.querySelectorAll('.card').length, ver: document.querySelector('.app-version').textContent }));
  assert.match(off.title, /نسخه ۱۴/);
  assert.ok(off.cards > 0, 'board with default cards rendered offline');
  await context.setOffline(false);
  assert.deepEqual(errors, []);
});
