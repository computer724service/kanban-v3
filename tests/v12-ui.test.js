'use strict';
/* Browser challenges written for v12 and kept as a regression suite for v13 (expectations follow the real UI:
   version 13 label, toast instead of alert for an empty title, delete button only on unlocked columns).
   Novice on a small Android screen, power user, accessibility, security (XSS/CSP), offline banner, account reset. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
function loadPlaywright() {
  for (const m of ['playwright-core', '/opt/playwright-worker/node_modules/playwright-core', '/var/lib/sandbox/durable/node-global/lib/node_modules/playwright-core']) {
    try { return require(m); } catch (_) {}
  }
  throw new Error('playwright-core not found; run npm install');
}
const { chromium } = loadPlaywright();
const ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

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
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
});
test.after(async () => { if (browser) await browser.close(); if (server) server.close(); });

async function open(opts = {}) {
  const context = await browser.newContext(Object.assign({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, locale: 'fa-IR' }, opts));
  await context.route('**/*', route => { const u = route.request().url(); if (u.startsWith(base)) route.continue(); else route.abort(); });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column', { timeout: 10000 });
  return { context, page, errors };
}

test('R2 novice on a 360px Android screen: no horizontal overflow, add card, empty-title error, dirty-discard warning', async () => {
  const { context, page, errors } = await open();
  const layout = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, dir: document.documentElement.dir, ver: document.querySelector('.app-version').textContent }));
  assert.ok(layout.sw <= layout.cw + 1, `horizontal overflow ${layout.sw} > ${layout.cw}`);
  assert.equal(layout.dir, 'rtl');
  assert.ok(layout.ver.includes('۱۴'), layout.ver);
  // add card with one hand
  await page.locator('.btn-add-card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  // empty title: an in-page Persian toast (no native alert), modal stays open, field is marked invalid, nothing saved
  let nativeDialogs = 0;
  const onNative = d => { nativeDialogs++; d.dismiss(); };
  page.on('dialog', onNative);
  const cardsBeforeEmpty = await page.locator('.card').count();
  await page.click('#btn-save-card');
  await page.waitForTimeout(200);
  page.off('dialog', onNative); // must not linger into the confirm dialogs tested below
  assert.equal(nativeDialogs, 0, 'empty title must not use a native alert dialog');
  assert.ok(await page.locator('#toast:not(.hidden)').isVisible(), 'toast visible');
  const toastMsg = await page.locator('#toast').innerText();
  assert.ok(/[\u0600-\u06FF]/.test(toastMsg) && toastMsg.length > 3, 'Persian error for empty title: ' + toastMsg);
  assert.equal(await page.locator('#card-title').getAttribute('aria-invalid'), 'true', 'field marked invalid for screen readers');
  assert.ok(await page.locator('#modal-overlay').isVisible(), 'modal remains open');
  assert.equal(await page.locator('.card').count(), cardsBeforeEmpty, 'nothing saved');
  await page.fill('#card-title', 'کارت آزمایشی موبایل');
  await page.click('#btn-save-card');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  assert.ok((await page.locator('.card-title').allInnerTexts()).some(t => t.includes('کارت آزمایشی موبایل')));
  // dirty close asks for confirmation; dismissing keeps the modal and the text
  await page.locator('.card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'متن نیمه‌کاره');
  let confirmSeen = false;
  page.once('dialog', d => { confirmSeen = true; d.dismiss(); });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  assert.ok(confirmSeen, 'closing a dirty card must ask for confirmation');
  assert.ok(await page.locator('#modal-overlay').isVisible(), 'dismiss keeps the editor open');
  assert.equal(await page.inputValue('#card-title'), 'متن نیمه‌کاره');
  // accepting closes without saving the draft
  page.once('dialog', d => d.accept());
  await page.keyboard.press('Escape');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  assert.ok(!(await page.locator('.card-title').allInnerTexts()).some(t => t.includes('متن نیمه‌کاره')));
  assert.deepEqual(errors, []);
  await context.close();
});

test('R3 power user on desktop: Ctrl+Enter saves, empty search message, Persian digits, undo delete column, import guards', async () => {
  const { context, page, errors } = await open({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
  // Ctrl+Enter saves the card
  await page.locator('.btn-add-card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'ذخیره با کیبورد');
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  assert.ok((await page.locator('.card-title').allInnerTexts()).some(t => t.includes('ذخیره با کیبورد')));
  // Persian digits in column count and stage badge
  assert.ok(/[۰-۹]/.test(await page.locator('.column-count').first().innerText()));
  assert.ok(/[۰-۹]/.test(await page.locator('.column-stage').first().innerText()));
  // search with no result shows a Persian message
  await page.click('#btn-search');
  await page.fill('#search-input', 'zzzz-nothing-zzzz');
  await page.waitForSelector('.search-empty', { timeout: 3000 });
  assert.ok((await page.locator('.search-empty').innerText()).length > 5);
  await page.fill('#search-input', '');
  await page.waitForTimeout(250);
  await page.click('#btn-close-search');
  await page.waitForSelector('#search-bar', { state: 'hidden' });
  // add a custom column, add card in it, delete it, then undo
  await page.click('#btn-add-column'); // adds a column directly, no native dialog
  await page.waitForTimeout(200);
  const cols1 = await page.locator('.column').count();
  assert.equal(cols1, 4);
  await page.locator('.btn-add-card').nth(3).click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'کارت ستون سفارشی');
  await page.click('#btn-save-card');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  // Only unlocked (custom) columns render a delete button, so there is exactly one here.
  assert.equal(await page.locator('.btn-delete-col').count(), 1, 'locked default columns have no delete button');
  page.once('dialog', d => d.accept());
  await page.locator('.btn-delete-col').first().click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.column').count(), 3);
  await page.locator('#toast button').first().click(); // undo action in toast
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.column').count(), 4, 'column restored by undo');
  assert.ok((await page.locator('.card-title').allInnerTexts()).some(t => t.includes('کارت ستون سفارشی')), 'cards restored too');
  // oversized import rejected before reading
  let alertMsg = '';
  page.once('dialog', d => { alertMsg = d.message(); d.accept(); });
  const big = Buffer.alloc(2 * 1024 * 1024 + 10, 32);
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  await page.setInputFiles('#import-file', { name: 'big.json', mimeType: 'application/json', buffer: big });
  await page.waitForTimeout(250);
  assert.ok(alertMsg && /[\u0600-\u06FF]/.test(alertMsg) && !/Error|TypeError/.test(alertMsg), 'size error in Persian: ' + alertMsg);
  // valid import asks for confirmation
  const valid = JSON.stringify({ state: { schemaVersion: 12, nextId: 10, columns: [{ id: 1, key: 'todo', title: '', cards: [{ id: 1, title: 'از فایل پشتیبان', priority: 'high' }] }] } });
  let asked = false;
  page.once('dialog', d => { if (/[\u0600-\u06FF]/.test(d.message())) asked = true; d.dismiss(); });
  await page.setInputFiles('#import-file', { name: 'ok.json', mimeType: 'application/json', buffer: Buffer.from(valid) });
  await page.waitForTimeout(250);
  assert.ok(asked, 'import must ask before replacing the board');
  assert.ok((await page.locator('.card-title').allInnerTexts()).some(t => t.includes('کارت ستون سفارشی')), 'dismissing the confirm keeps the board');
  assert.deepEqual(errors, []);
  await context.close();
});

test('R4 accessibility: 44px touch targets, reduced motion, icon labels, RTL/LTR switch and page title', async () => {
  const { context, page } = await open();
  assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true);
  const sizes = await page.evaluate(() => {
    const pick = sel => Array.from(document.querySelectorAll(sel)).filter(e => e.offsetParent !== null).slice(0, 1).map(e => { const r = e.getBoundingClientRect(); return [e.className || e.id, Math.round(r.width), Math.round(r.height)]; });
    return [].concat(pick('#btn-theme-toggle'), pick('#btn-add-column'), pick('.card-delete'), pick('.btn-add-card'));
  });
  for (const [name, w, h] of sizes) assert.ok(w >= 44 && h >= 44, `${name} touch size ${w}x${h} < 44`);
  const unlabeled = await page.evaluate(() => Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null && !b.textContent.trim() && !b.getAttribute('aria-label') && !b.getAttribute('title')).length);
  assert.equal(unlabeled, 0, 'icon-only buttons without aria-label');
  // language switch sets dir and title
  await page.click('#btn-settings');
  await page.click('.lang-btn[data-lang="en"]');
  const en = await page.evaluate(() => ({ dir: document.documentElement.dir, title: document.title, lang: document.documentElement.lang }));
  assert.equal(en.dir, 'ltr');
  assert.ok(/Kanban/.test(en.title) && /Version 14/.test(en.title), en.title);
  await context.close();
  // reduced motion context
  const rm = await open({ reducedMotion: 'reduce' });
  const dur = await rm.page.evaluate(() => getComputedStyle(document.querySelector('.card')).transitionDuration);
  assert.ok(parseFloat(dur) <= 0.01, 'reduce motion transition-duration=' + dur);
  await rm.context.close();
});

test('R5 security in the real page: XSS payloads stay text, CSP blocks inline scripts', async () => {
  const { context, page, errors } = await open();
  const payload = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
  await page.locator('.btn-add-card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', payload);
  await page.fill('#card-desc', payload + ' توضیح');
  await page.click('#btn-save-card');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  const r = await page.evaluate(() => ({
    xss: window.__xss, injectedImg: document.querySelectorAll('.card img, .card script, .card-title img').length,
    text: Array.from(document.querySelectorAll('.card-title')).map(e => e.textContent).join('|')
  }));
  assert.equal(r.xss, undefined, 'no script executed');
  assert.equal(r.injectedImg, 0, 'no injected elements');
  assert.ok(r.text.includes('<img src=x'), 'payload displayed as plain text');
  // CSP blocks an inline script injected at runtime
  await page.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.__csp=1'; document.body.appendChild(s); });
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.__csp), undefined, 'CSP must block inline script');
  // search payload does not execute either
  await page.click('#btn-search');
  await page.fill('#search-input', payload);
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.deepEqual(errors, []);
  await context.close();
});

test('R8 offline real: offline banner shows and is readable; R6 account reset hook empties the board for a new account', async () => {
  const { context, page } = await open();
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.waitForSelector('#offline-banner:not(.hidden)', { timeout: 3000 });
  const b = await page.evaluate(() => {
    const el = document.getElementById('offline-banner');
    const cs = getComputedStyle(el);
    return { text: el.textContent, color: cs.color, bg: cs.backgroundColor, vis: el.offsetHeight > 0 };
  });
  assert.ok(b.vis && /[\u0600-\u06FF]/.test(b.text), 'offline banner text: ' + b.text);
  const lum = c => { const m = c.match(/\d+/g).map(Number); const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
  const L1 = lum(b.color), L2 = lum(b.bg); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
  assert.ok(ratio >= 4.5, 'offline banner contrast ' + ratio.toFixed(2));
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector('#offline-banner', { state: 'hidden', timeout: 3000 });
  // account reset hook
  await page.locator('.btn-add-card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'کارت حساب قبلی');
  await page.click('#btn-save-card');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  const has = await page.evaluate(() => typeof window.kanbanCloudResetLocalForNewAccount);
  assert.equal(has, 'function');
  await page.evaluate(() => window.kanbanCloudResetLocalForNewAccount());
  await page.waitForTimeout(150);
  assert.equal((await page.locator('.card').count()), 0, 'previous account board cleared');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('kanban-parsa-v2-data')));
  assert.ok(!JSON.stringify(stored).includes('کارت حساب قبلی') && stored.columns.filter(c => c.locked).length === 3, 'reset board persisted');
  await context.close();
});
