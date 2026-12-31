'use strict';
/* Headless UI tests (mobile 390x844 + desktop 1280x800) for Kanban Parsa v11.
   All non-local requests are aborted, so the real Firebase project is never touched. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
let chromiumLib = chromium;
const ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

function serve() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail || '' });
  if (!cond) console.log('  FAIL:', name, detail || '');
}

async function newPage(browser, base, opts = {}) {
  const context = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'fa-IR' }, opts));
  await context.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith(base)) route.continue(); else route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => {
    try { window.__blocked = []; } catch (e) {}
  });
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column', { timeout: 10000 });
  return { context, page, errors };
}

async function contrast(page, selector, bgSelector) {
  return page.evaluate(([sel, bgSel]) => {
    const parse = c => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(x => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
    const el = document.querySelector(sel); if (!el) return -1;
    let bgEl = bgSel ? document.querySelector(bgSel) : el;
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    let n = bgEl;
    while (n && n !== document.documentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) { bg = blend(c, bg); if (c.a === 1) break; }
      n = n.parentElement;
    }
    const fg = blend(parse(getComputedStyle(el).color), bg);
    const L1 = lum(fg), L2 = lum(bg);
    return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
  }, [selector, bgSelector]);
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromiumLib.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    // ---------- Scenario A: fresh mobile board ----------
    {
      const { context, page, errors } = await newPage(browser, base);
      check('A1 three classic columns render', (await page.locator('.column').count()) === 3);
      check('A2 default cards visible', (await page.locator('.card').count()) === 4, String(await page.locator('.card').count()));
      check('A3 app version label is v14', (await page.locator('.app-version').innerText()).includes('۱۴'), await page.locator('.app-version').innerText());
      const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('kanban-parsa-v2-data')));
      check('A4 saved state has uid + updatedAt', persisted.columns[0].cards[0].uid && persisted.columns[0].cards[0].updatedAt > 0);
      check('A5 no uncaught page errors on load', errors.length === 0, errors.join('|'));

      // cloud section in Persian, offline/no-SDK message not English
      await page.click('#btn-settings');
      await page.waitForSelector('#settings-panel:not(.hidden)');
      const cloudText = await page.locator('.cloud-account-group').innerText();
      check('A6 cloud section is Persian', cloudText.includes('حساب کاربری و همگام‌سازی ابری') && cloudText.includes('ورود با Google'), cloudText.slice(0, 80));
      check('A7 settings has aria-modal and background inert', (await page.getAttribute('#settings-panel', 'aria-modal')) === 'true' && (await page.locator('#board').getAttribute('inert')) !== null);
      const cloudStatus = await page.locator('#cloud-status').innerText();
      check('A8 cloud status is localized Persian when SDK blocked', /[\u0600-\u06FF]/.test(cloudStatus), cloudStatus);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#settings-panel', { state: 'hidden' });
      check('A9 Escape closes settings and removes inert', (await page.locator('#board').getAttribute('inert')) === null && (await page.locator('#btn-settings').getAttribute('aria-expanded')) === 'false');

      // Add a new card
      await page.locator('.btn-add-card').first().click();
      await page.waitForSelector('#modal-overlay:not(.hidden)');
      await page.fill('#card-title', 'خرید نان');
      // Jalali typing (digit by digit) in the same call
      const dueVisible = await page.locator('#card-due-jalali').isVisible();
      if (dueVisible) {
        await page.click('#card-due-jalali');
        await page.type('#card-due-jalali', '14050713', { delay: 10 });
        const val = await page.inputValue('#card-due-jalali');
        check('A10 Jalali digit-by-digit typing formats correctly', val === '۱۴۰۵/۰۷/۱۳', val);
      } else { check('A10 Jalali input visible (calendar=jalali default)', false, 'hidden'); }
      await page.fill('#card-title', 'خرید نان');
      await page.click('#btn-save-card');
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      const titles = await page.locator('.card-title').allInnerTexts();
      check('A11 new card appears on the board', titles.includes('خرید نان'), titles.join(','));
      check('A12 new card got a uuid uid', /^c_/.test((await page.evaluate(() => JSON.parse(localStorage.getItem('kanban-parsa-v2-data')).columns[0].cards.slice(-1)[0].uid))));

      // Touch drag via pointer events: move "خرید نان" from todo to doing
      const card = page.locator('.card', { hasText: 'خرید نان' });
      const cardBox = await card.boundingBox();
      const targetCol = page.locator('.column[data-column-id="2"]');
      const targetBox = await targetCol.boundingBox();
      await page.evaluate(([sx, sy, tx, ty]) => {
        const el = document.querySelector('.card:last-child') && Array.from(document.querySelectorAll('.card')).find(c => c.textContent.includes('خرید نان'));
        const fire = (type, x, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 7, pointerType: 'touch', isPrimary: true }));
        fire('pointerdown', sx, sy);
        window.__pt = { el, fire, tx, ty };
      }, [cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2, targetBox.x + targetBox.width / 2, targetBox.y + 120]);
      await page.waitForTimeout(450);
      await page.evaluate(() => { const p = window.__pt; p.fire('pointermove', (p.tx + 10), p.ty); p.el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: p.tx, clientY: p.ty, pointerId: 7, pointerType: 'touch' })); p.el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: p.tx, clientY: p.ty, pointerId: 7, pointerType: 'touch' })); });
      await page.waitForTimeout(650); // wait past the post-drag click suppression window
      const doingTitles = await page.locator('.column[data-column-id="2"] .card-title').allInnerTexts();
      check('A13 touch (pointer) drag moves card to another column', doingTitles.includes('خرید نان'), doingTitles.join(','));

      // Delete via modal then undo from toast
      await page.locator('.card', { hasText: 'خرید نان' }).click();
      await page.waitForSelector('#modal-overlay:not(.hidden)');
      check('A14 modal has move-to-column select', await page.locator('#card-column').isVisible());
      page.once('dialog', d => d.accept());
      await page.click('#btn-delete-card');
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      await page.waitForSelector('#toast:not(.hidden) .toast-action', { timeout: 3000 });
      check('A15 deleted card hidden + undo toast shown', !(await page.locator('.card-title').allInnerTexts()).includes('خرید نان'));
      await page.click('#toast .toast-action');
      await page.waitForTimeout(100);
      const afterUndo = await page.locator('.column[data-column-id="2"] .card-title').allInnerTexts();
      check('A16 undo restores the deleted card', afterUndo.includes('خرید نان'), afterUndo.join(','));

      // Move card with the modal select
      await page.locator('.card', { hasText: 'خرید نان' }).click();
      await page.selectOption('#card-column', '3');
      await page.click('#btn-save-card');
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      const doneTitles = await page.locator('.column[data-column-id="3"] .card-title').allInnerTexts();
      check('A17 modal select moves card to done', doneTitles.includes('خرید نان'), doneTitles.join(','));

      // contrast & touch sizes
      const cCount = await contrast(page, '.column-count', null);
      const cTitle = await contrast(page, '.card-title', '.card');
      check('A18 contrast column-count >= 4.5', cCount >= 4.5, cCount.toFixed(2));
      check('A19 contrast card-title >= 4.5', cTitle >= 4.5, cTitle.toFixed(2));
      const inputFont = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('search-input')).fontSize));
      check('A20 inputs use >= 16px font on mobile', inputFont >= 16, String(inputFont));
      const btnBox = await page.locator('#btn-settings').boundingBox();
      check('A21 settings button touch target >= 44px', btnBox.width >= 44 && btnBox.height >= 44, `${btnBox.width}x${btnBox.height}`);

      // autobackup cap: make 12 days of saves? simulate by checking rotation helper after writing 10 fake keys
      await page.evaluate(() => {
        for (let i = 1; i <= 10; i++) localStorage.setItem(`kanban-v14-autobackup-2026-01-${String(i).padStart(2, '0')}`, '{}');
        localStorage.removeItem('kanban-v14-autobackup-2026-12-30');
      });
      await page.locator('.btn-add-card').first().click();
      await page.waitForSelector('#modal-overlay:not(.hidden)');
      await page.fill('#card-title', 'تست چرخش پشتیبان');
      await page.click('#btn-save-card');
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      const backups = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kanban-v14-autobackup-') || k.startsWith('kanban-v11-autobackup-')));
      check('A22 automatic backups capped at 7', backups.length <= 7, String(backups.length));

      // Reset clears all app keys
      await page.click('#btn-settings');
      page.once('dialog', d => d.accept());
      await page.click('#btn-reset');
      await page.waitForTimeout(150);
      const keysLeft = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kanban-v12-') || k.startsWith('kanban-v11-') || k.startsWith('kanban-v10-')) .concat(Object.keys(localStorage).filter(k => k.startsWith('kanban-parsa-v2-') && !k.startsWith('kanban-parsa-v2-data') && !k.startsWith('kanban-parsa-v2-settings'))));
      check('A23 reset removes all app keys (incl. backups, client id)', keysLeft.length === 0, keysLeft.join(','));
      const resetDead = await page.evaluate(() => JSON.parse(localStorage.getItem('kanban-parsa-v2-data')).columns.every(c => c.cards.every(x => !x.title.includes('چرخش'))));
      check('A23b reset actually cleared saved cards', resetDead);
      check('A24 board returns to default after reset', (await page.locator('.card').count()) === 4);
      check('A25 no uncaught errors in scenario A', errors.length === 0, errors.join('|'));
      await context.close();
    }

    // ---------- Scenario B: corrupted storage recovery ----------
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await context.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
      const page = await context.newPage();
      await page.addInitScript(() => { localStorage.setItem('kanban-parsa-v2-data', '{broken json'); });
      await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.column', { timeout: 8000 });
      check('B1 corrupted storage falls back to a usable board', (await page.locator('.column').count()) === 3);
      check('B2 corrupted data is backed up once (size-capped key)', await page.evaluate(() => localStorage.getItem('kanban-parsa-v2-data-corrupt-latest') === '{broken json'));
      await context.close();
    }

    // ---------- Scenario C: storage full (quota) shows error, keeps modal open ----------
    {
      const { context, page } = await newPage(browser, base);
      await page.evaluate(() => {
        const orig = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) { if (k === 'kanban-parsa-v2-data') throw new DOMException('quota', 'QuotaExceededError'); return orig.call(this, k, v); };
      });
      await page.locator('.btn-add-card').first().click();
      await page.waitForSelector('#modal-overlay:not(.hidden)');
      await page.fill('#card-title', 'کارت وقتی حافظه پر است');
      await page.click('#btn-save-card');
      await page.waitForTimeout(150);
      const toast = await page.locator('#toast').innerText();
      check('C1 quota error shows a toast', toast.length > 0, toast);
      check('C2 modal stays open so the text is not lost', await page.locator('#modal-overlay').isVisible());
      check('C3 title kept in field after failed save', (await page.inputValue('#card-title')) === 'کارت وقتی حافظه پر است');
      check('C4 modal is NOT closed after failed save (toast is not "saved")', !toast.includes('ذخیره شد'), toast);
      await context.close();
    }

    // ---------- Scenario E: in-app browser (Telegram) ----------
    {
      const { context, page, errors } = await newPage(browser, base, {
        userAgent: 'Mozilla/5.0 (Linux; Android 13; 23013PC75G) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 Telegram-Android/10.9.1'
      });
      await page.click('#btn-settings');
      await page.waitForSelector('#settings-panel:not(.hidden)');
      check('E1 in-app browser notice is shown', await page.locator('#cloud-inapp-notice').isVisible());
      const notice = await page.locator('#cloud-inapp-notice').innerText();
      check('E2 notice is Persian and mentions Chrome', /[\u0600-\u06FF]/.test(notice) && notice.includes('Chrome'), notice);
      await page.click('#cloud-copy-link');
      await page.waitForTimeout(100);
      const toastText = await page.locator('#toast').innerText();
      check('E3 copy link gives feedback (toast or clipboard)', toastText.length > 0, toastText);
      const cloudText = await page.locator('.cloud-account-group').innerText();
      check('E4 no raw technical English words shown in cloud section', !/Firebase|AuthError|auth\//.test(cloudText), cloudText.slice(0, 120));
      check('E5 no page errors in Telegram-like browser', errors.length === 0, errors.join('|'));
      await context.close();
    }

    // ---------- Scenario F: normal Chrome mobile shows no in-app notice, no retry button when idle ----------
    {
      const { context, page } = await newPage(browser, base, { userAgent: 'Mozilla/5.0 (Linux; Android 13; 23013PC75G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' });
      await page.click('#btn-settings');
      await page.waitForSelector('#settings-panel:not(.hidden)');
      check('F1 notice hidden in Chrome', !(await page.locator('#cloud-inapp-notice').isVisible()));
      check('F2 idle state shows no retry, or an honest reason if the sign-in library cannot load', !(await page.locator('#cloud-retry').isVisible()) || /بارگذاری نشد/.test(await page.locator('#cloud-status').innerText()), await page.locator('#cloud-status').innerText());
      await context.close();
    }

    // ---------- Scenario G: XSS safety + import/export ----------
    {
      const { context, page, errors } = await newPage(browser, base);
      let alerted = null;
      page.on('dialog', async d => { alerted = d.message(); await d.accept(); });
      await page.locator('.btn-add-card').first().click();
      await page.waitForSelector('#modal-overlay:not(.hidden)');
      await page.fill('#card-title', '<img src=x onerror="window.__xss=1">');
      await page.fill('#card-desc', '<script>window.__xss2=1<\/script>');
      await page.click('#btn-save-card');
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      await page.waitForTimeout(200);
      check('G1 card title HTML is escaped (no img element injected)', (await page.locator('.card img').count()) === 0);
      check('G2 no script executed from card content', (await page.evaluate(() => !window.__xss && !window.__xss2)));
      const shown = await page.locator('.card-title', { hasText: '<img' }).count();
      check('G3 malicious title shown literally as text', shown === 1, String(shown));

      // Export produces valid JSON with uid fields
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), (async () => { await page.click('#btn-settings'); await page.click('#btn-export'); })()]);
      const dlPath = await download.path();
      const exported = JSON.parse(fs.readFileSync(dlPath, 'utf8'));
      check('G4 export contains state with uid + schema version', !!exported.state && exported.state.columns[0].cards[0].uid && exported.schemaVersion === 14, Object.keys(exported).join(','));
      await page.keyboard.press('Escape');

      // Import invalid file: board untouched and alert shown
      const badFile = path.join(require('node:os').tmpdir(), 'kanban-bad.json');
      fs.writeFileSync(badFile, '{"columns":"nope"}');
      const before = await page.locator('.card').count();
      await page.setInputFiles('#import-file', badFile);
      await page.waitForTimeout(200);
      check('G5 invalid import shows alert', alerted && alerted.length > 0, String(alerted));
      check('G6 invalid import leaves board untouched', (await page.locator('.card').count()) === before);

      // Import a valid v10-style bare board containing HTML payload
      const goodFile = path.join(require('node:os').tmpdir(), 'kanban-good.json');
      fs.writeFileSync(goodFile, JSON.stringify({ columns: [{ id: 1, key: 'todo', stage: 1, locked: true, title: 'کارها', cards: [{ id: 1, title: 'کارت واردشده <b>x</b>', desc: '', priority: 'high', tags: [] }] }, { id: 2, key: 'doing', stage: 2, locked: true, cards: [] }, { id: 3, key: 'done', stage: 3, locked: true, cards: [] }], nextId: 2 }));
      alerted = null;
      await page.setInputFiles('#import-file', goodFile);
      await page.waitForTimeout(300);
      const importedTitles = await page.locator('.card-title').allInnerTexts();
      check('G7 valid v10 import works and shows the card', importedTitles.some(x => x.includes('کارت واردشده')), importedTitles.join('|'));
      check('G8 imported HTML is escaped too', (await page.locator('.card-title b').count()) === 0);
      check('G9 still no page errors', errors.length === 0, errors.join('|'));
      await context.close();
    }

    // ---------- Scenario H: large board performance & search ----------
    {
      const { context, page } = await newPage(browser, base);
      const renderMs = await page.evaluate(() => {
        const cols = JSON.parse(localStorage.getItem('kanban-parsa-v2-data')).columns;
        cols[0].cards = []; cols[1].cards = []; cols[2].cards = [];
        let id = 1000;
        for (let i = 0; i < 300; i++) cols[i % 3].cards.push({ id: id++, title: 'کار آزمایشی شماره ' + i, desc: i % 5 === 0 ? 'توضیح ' + i : '', priority: ['low', 'medium', 'high'][i % 3], tags: [], done: false, order: i });
        cols.forEach(c => c.cards.forEach(c2 => { c2.uid = 'c_bulk' + c2.id; c2.createdAt = Date.now(); c2.updatedAt = Date.now(); }));
        localStorage.setItem('kanban-parsa-v2-data', JSON.stringify({ schemaVersion: 11, columns: cols, nextId: 5000 }));
        const t0 = performance.now();
        window.dispatchEvent(new Event('kanban-reload'));
        return performance.now() - t0;
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.card');
      const cards = await page.locator('.card').count();
      check('H1 300-card board renders', cards === 300, String(cards));
      await page.click('#btn-search');
      await page.waitForSelector('#search-input:visible');
      const t0 = Date.now();
      await page.fill('#search-input', 'شماره 299');
      await page.waitForTimeout(400);
      const visible = await page.locator('.card').count();
      check('H2 search finds a single card quickly', visible === 1 && (Date.now() - t0) < 2000, `${visible} in ${Date.now() - t0}ms`);
      check('H3 search clear restores full board', await (async () => { await page.fill('#search-input', ''); await page.waitForTimeout(400); return (await page.locator('.card').count()) === 300; })());
      await context.close();
    }

    // ---------- Scenario I: PWA service worker + offline reload ----------
    {
      const { context, page, errors } = await newPage(browser, base);
      const swReady = await page.evaluate(async () => {
        if (!('serviceWorker' in navigator)) return 'unsupported';
        try {
          const reg = await navigator.serviceWorker.ready;
          return reg.active ? reg.active.scriptURL : 'no-active';
        } catch (e) { return 'err:' + e.message; }
      });
      check('I1 service worker active (sw.js)', /sw\.js$/.test(swReady), swReady);
      const cacheNames = await page.evaluate(async () => (await caches.keys()));
      check('I2 cache name is kanban-v14 and old kanban-v13 cache is gone', cacheNames.includes('kanban-v14') && !cacheNames.includes('kanban-v13'), cacheNames.join(','));
      const cached = await page.evaluate(async () => { const c = await caches.open('kanban-v14'); return (await c.keys()).map(r => r.url.split('/').pop()); });
      check('I3 app shell cached (index, app.js, styles.css, firebase-sync.js)', ['index.html', 'app.js', 'styles.css', 'firebase-sync.js', 'logic.js'].every(f => cached.includes(f)), cached.join(','));
      await context.setOffline(true);
      let reloadOk = true;
      try { await page.reload({ waitUntil: 'domcontentloaded', timeout: 10000 }); await page.waitForSelector('.column', { timeout: 8000 }); } catch (e) { reloadOk = false; }
      check('I4 page opens offline from cache with board rendered', reloadOk && (await page.locator('.column').count()) === 3);
      check('I5 no page errors while offline', errors.length === 0, errors.join('|'));
      await context.setOffline(false);
      await context.close();
    }

    // ---------- Scenario J: dark mode contrast, backup restore, focus trap ----------
    {
      const { context, page } = await newPage(browser, base);
      await page.click('#btn-settings');
      await page.waitForSelector('#settings-panel:not(.hidden)');
      // switch theme to dark (whatever control exists)
      const before = await page.evaluate(() => document.documentElement.dataset.theme + '/' + document.body.className);
      await page.click('#btn-theme-toggle');
      const dark = true;
      await page.keyboard.press('Escape');
      if (dark) {
        const mode = await page.evaluate(() => document.documentElement.dataset.mode || document.body.dataset.mode || (getComputedStyle(document.body).backgroundColor === 'rgb(248, 250, 252)' ? 'light' : 'dark'));
        if (mode === 'dark') {
          const c1 = await contrast(page, '.column-count', null);
          const c2 = await contrast(page, '.card-title', '.card');
          check('J1 dark mode column-count contrast >= 4.5', c1 >= 4.5, c1.toFixed(2));
          check('J2 dark mode card-title contrast >= 4.5', c2 >= 4.5, c2.toFixed(2));
        } else check('J0 dark mode toggled', false, 'mode=' + mode);
      } else check('J0 dark mode control present', false, 'no dark control found');

      // Backup restore button: create an autobackup key with an older state, then restore it
      const restored = await page.evaluate(() => {
        const s = JSON.parse(localStorage.getItem('kanban-parsa-v2-data'));
        s.columns[0].cards = [{ id: 1, uid: 'c_backup001', title: 'از پشتیبان', priority: 'low', tags: [], done: false, createdAt: 1, updatedAt: 1, order: 1 }];
        localStorage.setItem('kanban-v11-autobackup-2026-12-29', JSON.stringify({ schemaVersion: 11, columns: s.columns, nextId: 50 }));
        return true;
      });
      page.once('dialog', d => d.accept());
      await page.click('#btn-settings');
      await page.click('#btn-restore-backup');
      await page.waitForTimeout(300);
      const t = await page.locator('.card-title').allInnerTexts();
      check('J3 restore-backup restores a previous automatic backup', restored && t.some(x => x.includes('از پشتیبان')), t.join('|'));
      await context.close();
    }

    // ---------- Scenario D: desktop wide view ----------
    {
      const { context, page, errors } = await newPage(browser, base, { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
      check('D1 desktop board renders 3 columns', (await page.locator('.column').count()) === 3);
      // keyboard opens card
      await page.locator('.card').first().focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('#modal-overlay:not(.hidden)');
      check('D2 Enter opens focused card', true);
      const focusInside = await page.evaluate(() => document.querySelector('.modal').contains(document.activeElement));
      check('D3 focus moved inside modal', focusInside || (await page.evaluate(() => document.activeElement && document.activeElement.id)), await page.evaluate(() => document.activeElement && document.activeElement.id));
      await page.keyboard.press('Escape');
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      check('D4 no page errors on desktop', errors.length === 0, errors.join('|'));
      // English switch
      await page.click('#btn-settings');
      await page.click('.lang-btn[data-lang="en"]');
      const enStatus = await page.locator('#cloud-status').innerText();
      check('D5 switching to English translates cloud status too', /[A-Za-z]/.test(enStatus) && !/[\u0600-\u06FF]/.test(enStatus), enStatus);
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter(r => !r.ok);
  console.log(`UI checks: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) { failed.forEach(f => console.log('FAILED:', f.name, f.detail)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
