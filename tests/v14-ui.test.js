'use strict';
/* Real-browser checks for Kanban v14: bundled fonts (online + offline), bolder/larger buttons,
   online/offline globe (halo colours, aria-label, probe, reduced motion, dark/coloured themes, LTR),
   narrow phones with no overflow and no logo jump, and v13→v14 migration in real localStorage. */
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
  const reqs = []; page.on('request', r => reqs.push(r.url()));
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column', { timeout: 10000 });
  return { context, page, errors, external, reqs };
}
const wait = (page, ms) => page.waitForTimeout(ms);

test('V14-1 fonts: Estedad + Vazirmatn load from the project (no Google Fonts), styles match, and both work offline from the SW cache', async (t) => {
  const { context, page, errors, external, reqs } = await open(t);
  await page.evaluate(() => document.fonts.ready);
  const info = await page.evaluate(() => {
    const st = sel => { const el = document.querySelector(sel); if (!el) return null; const c = getComputedStyle(el); return { ff: c.fontFamily, fw: c.fontWeight, fs: parseFloat(c.fontSize) }; };
    const faces = [...document.fonts].map(f => ({ family: f.family.replace(/["']/g, ''), weight: f.weight, status: f.status }));
    return {
      faces,
      checkEstedad: document.fonts.check('800 16px Estedad'),
      checkVazir: document.fonts.check('700 15px Vazirmatn'),
      body: st('body'), cardTitle: st('.card-title'), cardDesc: st('.card-desc'), colTitle: st('.column-title'),
      btnPrimary: st('.btn-primary'), btnAddCard: st('.btn-add-card'), btnSettings: st('#btn-settings'), logo: st('.logo-text')
    };
  });
  assert.equal(info.checkEstedad, true, 'Estedad loaded');
  assert.equal(info.checkVazir, true, 'Vazirmatn loaded');
  assert.ok(info.faces.some(f => f.family.includes('Estedad') && f.status === 'loaded'));
  assert.ok(info.faces.some(f => f.family.includes('Vazirmatn') && f.status === 'loaded'));
  assert.ok(info.body.ff.includes('Vazirmatn'), info.body.ff);
  assert.ok(info.cardTitle.ff.includes('Vazirmatn') && info.cardTitle.fw === '700', JSON.stringify(info.cardTitle));
  assert.ok(info.cardDesc.ff.includes('Vazirmatn'), info.cardDesc.ff);
  assert.ok(info.colTitle.ff.includes('Estedad') && info.colTitle.fw === '800', JSON.stringify(info.colTitle));
  assert.ok(info.btnPrimary.ff.includes('Estedad') && info.btnPrimary.fw === '800' && info.btnPrimary.fs >= 15.9, JSON.stringify(info.btnPrimary));
  assert.ok(info.btnAddCard.ff.includes('Estedad') && info.btnAddCard.fw === '700' && info.btnAddCard.fs >= 15.9, JSON.stringify(info.btnAddCard));
  assert.ok(info.btnSettings.ff.includes('Vazirmatn'), 'icon-only buttons stay on the text font for symbol fallback');
  const addColBtn = await page.evaluate(() => { const b = document.getElementById('btn-add-column'); const c = getComputedStyle(b); return { ff: c.fontFamily, fw: c.fontWeight, fs: parseFloat(c.fontSize) }; });
  assert.ok(addColBtn.ff.includes('Estedad') && Number(addColBtn.fw) >= 700 && addColBtn.fs >= 15.9, 'header add-column button ' + JSON.stringify(addColBtn));
  assert.ok(info.logo.ff.includes('Estedad'), info.logo.ff);
  // No external font/CDN requests at all; fonts come from our own origin.
  assert.equal(external.length, 0, 'external requests: ' + external.join(','));
  assert.ok(reqs.some(u => u.includes('/fonts/estedad-variable.woff2')), 'Estedad fetched locally');
  assert.ok(reqs.some(u => u.includes('/fonts/vazirmatn-variable.woff2')), 'Vazirmatn fetched locally');
  // Service worker precaches both fonts; offline reload still has both fonts loaded.
  // (waitForFunction treats an async predicate's Promise as truthy, so poll from Node instead.)
  const deadline = Date.now() + 20000;
  let swReady = false;
  while (Date.now() < deadline) {
    swReady = await page.evaluate(async () => {
      if (!navigator.serviceWorker.controller) return false;
      if (!(await caches.keys()).includes('kanban-v15')) return false;
      const c = await caches.open('kanban-v15');
      const ks = (await c.keys()).map(r => r.url);
      return ['estedad-variable.woff2', 'vazirmatn-variable.woff2', '/styles.css', '/app.js', '/logic.js', '/i18n.js', '/index.html'].every(p => ks.some(u => u.endsWith(p)));
    }).catch(() => false);
    if (swReady) break;
    await wait(page, 150);
  }
  assert.equal(swReady, true, 'service worker precached fonts and app shell');
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column', { timeout: 10000 });
  await page.evaluate(() => document.fonts.ready);
  const off = await page.evaluate(() => ({ e: document.fonts.check('800 16px Estedad'), v: document.fonts.check('400 16px Vazirmatn'), loaded: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family), btn: getComputedStyle(document.querySelector('.btn-primary')).fontFamily }));
  assert.equal(off.e, true, 'Estedad available offline');
  assert.equal(off.v, true, 'Vazirmatn available offline');
  assert.ok(off.btn.includes('Estedad'));
  await context.setOffline(false);
  assert.deepEqual(errors, []);
});

test('V14-2 globe: green halo online, red halo offline, localized aria-label + tooltip, touch target, real-internet probe, wake-up check, language switch, reduced motion and dark mode', async (t) => {
  const { page, errors } = await open(t);
  await page.waitForFunction(() => document.getElementById('net-status').dataset.probe === 'ok', null, { timeout: 5000 });
  const snap = () => page.evaluate(() => {
    const el = document.getElementById('net-status'), on = el.querySelector('.net-halo-online'), offEl = el.querySelector('.net-halo-offline');
    const r = el.getBoundingClientRect(), hamburger = document.getElementById('btn-settings').getBoundingClientRect();
    const cs = getComputedStyle(on), cf = getComputedStyle(offEl);
    return { state: el.dataset.state, probe: el.dataset.probe, aria: el.getAttribute('aria-label'), title: el.getAttribute('title'), role: el.getAttribute('role'), live: el.getAttribute('aria-live'), tab: el.getAttribute('tabindex'),
      onOpacity: parseFloat(cs.opacity), offOpacity: parseFloat(cf.opacity), onBg: cs.backgroundImage, offBg: cf.backgroundImage, onShadow: cs.boxShadow,
      rect: [r.x, r.y, r.width, r.height], hamburger: [hamburger.x, hamburger.y, hamburger.width, hamburger.height], header: (() => { const h = document.querySelector('.header').getBoundingClientRect(); return [h.width, h.height]; })(),
      bodyOffline: document.body.classList.contains('is-offline'), bannerHidden: document.getElementById('offline-banner').classList.contains('hidden'), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  let s = await snap();
  assert.equal(s.state, 'online'); assert.equal(s.aria, 'آنلاین هستید'); assert.match(s.title, /آنلاین/); assert.equal(s.role, 'status'); assert.equal(s.live, 'polite'); assert.equal(s.tab, '0');
  assert.match(s.onBg, /34, 197, 94/); assert.match(s.offBg, /239, 68, 68/); assert.notEqual(s.onShadow, 'none');
  assert.ok(s.onOpacity > 0.9 && s.offOpacity < 0.05, `halo online ${s.onOpacity} offline ${s.offOpacity}`);
  assert.ok(s.rect[2] >= 44 && s.rect[3] >= 44, 'touch target ' + s.rect);
  assert.ok(s.rect[2] < 50 && s.rect[3] < 50, 'globe stays compact in header: ' + s.rect);
  // next to the logo, no overlap, inside the header, no horizontal overflow
  assert.ok(s.rect[0] >= s.hamburger[0] + s.hamburger[2] - 1 || s.rect[0] + s.rect[2] <= s.hamburger[0] + 1, 'no overlap with hamburger');
  assert.ok(Math.abs(s.rect[0] - (s.hamburger[0] + s.hamburger[2])) <= 14 || Math.abs((s.rect[0] + s.rect[2]) - s.hamburger[0]) <= 14, 'globe sits immediately beside the hamburger');
  assert.ok(s.rect[1] >= 0 && s.rect[1] + s.rect[3] <= s.header[1] + 1, 'inside header');
  assert.equal(s.overflow, 0); assert.equal(s.bannerHidden, true);

  // Browser offline event (Mode: real offline)
  await page.context().setOffline(true);
  await page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'offline', null, { timeout: 4000 }).catch(() => {});
  await wait(page, 700);
  s = await snap();
  assert.equal(s.state, 'offline', 'offline event flips state'); assert.equal(s.aria, 'آفلاین هستید'); assert.match(s.title, /آفلاین/);
  assert.ok(s.onOpacity < 0.05 && s.offOpacity > 0.9, `halo offline ${s.onOpacity}/${s.offOpacity}`);
  assert.equal(s.bodyOffline, true); assert.equal(s.bannerHidden, false);
  await page.context().setOffline(false);
  await page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'online' && document.getElementById('net-status').dataset.probe === 'ok', null, { timeout: 6000 });
  s = await snap(); assert.equal(s.aria, 'آنلاین هستید'); assert.equal(s.bannerHidden, true);

  // "Wi-Fi connected but no real internet": navigator.onLine stays true, the HEAD probe fails → red
  const failProbe = () => page.evaluate(() => { const orig = window.fetch; window.__origFetch = orig; window.fetch = (u, o) => String(u).includes('__netprobe') ? Promise.reject(new TypeError('Failed to fetch')) : orig(u, o); });
  await failProbe();
  await page.evaluate(() => window.kanbanCheckConnection());
  await page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'offline', null, { timeout: 4000 });
  s = await snap();
  assert.equal(s.aria, 'آفلاین هستید'); assert.equal(s.probe, 'failed'); assert.equal(await page.evaluate(() => navigator.onLine), true, 'navigator.onLine is still true — probe caught it');
  // Restore network → manual retry → green
  await page.evaluate(() => { window.fetch = window.__origFetch; });
  await page.evaluate(() => window.kanbanCheckConnection());
  await page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'online' && document.getElementById('net-status').dataset.probe === 'ok', null, { timeout: 4000 });

  // Wake-up on visibilitychange/focus (simulate being away > throttle, network now bad)
  await page.evaluate(() => {
    const orig = window.fetch; window.__origFetch2 = orig;
    window.fetch = (u, o) => String(u).includes('__netprobe') ? Promise.reject(new TypeError('Failed to fetch')) : orig(u, o);
    const realNow = Date.now; window.__realNow = realNow; Date.now = () => realNow() + 10000;
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'offline' && document.getElementById('net-status').dataset.probe === 'failed', null, { timeout: 4000 });
  await page.evaluate(() => { window.fetch = window.__origFetch2; Date.now = window.__realNow; });
  await page.evaluate(() => window.kanbanCheckConnection());
  await page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'online', null, { timeout: 4000 });

  // Language switch while offline: English aria-label/tooltip must not stay Persian
  await page.context().setOffline(true);
  await page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'offline', null, { timeout: 4000 });
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  await page.click('.lang-btn[data-lang="en"]');
  await page.click('#btn-close-settings');
  await page.waitForSelector('#settings-panel', { state: 'hidden' });
  await wait(page, 300);
  s = await snap();
  assert.equal(s.aria, 'You are offline'); assert.match(s.title, /offline/i);
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'ltr');
  assert.match(await page.title(), /Kanban Parsa — Version 15/);
  await page.context().setOffline(false);
  await page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'online', null, { timeout: 5000 });
  await wait(page, 200);
  assert.equal(await page.locator('#net-status').getAttribute('aria-label'), 'You are online');

  // Dark mode: stronger halo, still visible (the day/night switch lives inside the settings panel)
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  await page.click('#btn-theme-toggle');
  await wait(page, 300);
  await page.click('#btn-close-settings');
  await page.waitForSelector('#settings-panel', { state: 'hidden' });
  const dark = await page.evaluate(() => ({ mode: document.documentElement.dataset.mode, shadow: getComputedStyle(document.querySelector('.net-halo-online')).boxShadow, onOpacity: parseFloat(getComputedStyle(document.querySelector('.net-halo-online')).opacity) }));
  assert.equal(dark.mode, 'dark'); assert.notEqual(dark.shadow, 'none'); assert.ok(dark.onOpacity > 0.9);
  assert.deepEqual(errors, []);

  // prefers-reduced-motion: animation/transition disabled
  const rm = await open(t, { reducedMotion: 'reduce' });
  await rm.page.waitForSelector('.column');
  const motion = await rm.page.evaluate(() => { const h = getComputedStyle(document.querySelector('.net-halo')), g = getComputedStyle(document.querySelector('.net-globe')); return { anim: h.animationName, td: h.transitionDuration, gtd: g.transitionDuration }; });
  assert.equal(motion.anim, 'none'); assert.equal(motion.td, '0s'); assert.equal(motion.gtd, '0s');
  assert.deepEqual(rm.errors, []);
});

test('V14-3 narrow phones, LTR English and all coloured themes: no overflow, logo not crowded, fonts and globe stay consistent', async (t) => {
  const { page, errors } = await open(t);
  for (const w of [320, 360, 375, 412, 768]) {
    await page.setViewportSize({ width: w, height: 740 });
    await wait(page, 120);
    const m = await page.evaluate(() => {
      const r = id => { const b = document.getElementById(id).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right }; };
      const lt = document.querySelector('.logo-text'), lcs = getComputedStyle(lt);
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, net: r('net-status'), settings: r('btn-settings'), addCol: r('btn-add-column'), logo: document.querySelector('.logo').getBoundingClientRect().toJSON(), logoTextHidden: lcs.position === 'absolute' && parseFloat(lcs.width) <= 2, hdr: document.querySelector('.header').getBoundingClientRect().toJSON() };
    });
    assert.ok(m.sw <= m.cw + 1, `width ${w}: horizontal overflow ${m.sw} > ${m.cw}`);
    assert.ok(m.net.w >= 44 && m.net.h >= 44, `width ${w}: globe target ${m.net.w}x${m.net.h}`);
    assert.ok(Math.abs(m.net.x - m.settings.r) <= 14 || Math.abs(m.net.r - m.settings.x) <= 14, `width ${w}: globe must sit beside hamburger`);
    assert.ok(m.net.x >= 0 && m.net.r <= w, `width ${w}: globe off-screen`);
    assert.ok(m.settings.x >= m.net.r + 4 || m.addCol.x >= m.net.r + 4 || m.net.x >= m.settings.r + 4 || m.net.x >= m.addCol.r + 4, `width ${w}: globe crowds the header buttons`);
    assert.ok(m.logo.x >= 0 && m.logo.right <= w, `width ${w}: logo off-screen`);
    if (w <= 345) assert.equal(m.logoTextHidden, true, 'at 320px the logo word is visually hidden');

    // Theme rotation at each width
  }
  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-panel:not(.hidden)');
  for (const theme of ['mono', 'ocean', 'forest', 'sunset', 'lavender', 'slate']) {
    await page.click(`.theme-swatch[data-theme="${theme}"]`);
    await wait(page, 60);
    const th = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, shadow: getComputedStyle(document.querySelector('.net-halo-online')).boxShadow, ff: getComputedStyle(document.querySelector('#btn-add-column')).fontFamily, fs: parseFloat(getComputedStyle(document.querySelector('#btn-add-column')).fontSize) }));
    assert.equal(th.theme, theme); assert.ok(th.sw <= th.cw + 1, theme + ' overflow'); assert.notEqual(th.shadow, 'none'); assert.ok(th.ff.includes('Estedad')); assert.ok(th.fs >= 15.9, theme + ' button size ' + th.fs);
  }
  await page.click('#btn-close-settings');
  await page.waitForSelector('#settings-panel', { state: 'hidden' });

  // LTR English on a 360px phone
  const seed = `(() => { try { localStorage.setItem('kanban-parsa-v2-settings', JSON.stringify({ lang: 'en', mode: 'light', theme: 'ocean', calendar: 'gregorian', customSounds: {}, notifSound: 'chime1' })); } catch (e) {} })();`;
  const en = await open(t, {}, seed);
  await en.page.waitForFunction(() => document.getElementById('net-status').dataset.probe === 'ok', null, { timeout: 5000 });
  const m = await en.page.evaluate(() => {
    const net = document.getElementById('net-status').getBoundingClientRect(), hamburger = document.getElementById('btn-settings').getBoundingClientRect(), hdr = document.querySelector('.header').getBoundingClientRect();
    const b = getComputedStyle(document.querySelector('.btn-primary'));
    return { dir: document.documentElement.dir, title: document.title, ver: document.querySelector('.app-version').textContent, netAria: document.getElementById('net-status').getAttribute('aria-label'), sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      net: [net.x, net.width], hamburger: [hamburger.x, hamburger.width], hdr: [hdr.width, hdr.height], netY: net.y, netH: net.height, ff: b.fontFamily, fw: b.fontWeight, fs: parseFloat(b.fontSize), cardT: getComputedStyle(document.querySelector('.card-title')).fontFamily };
  });
  assert.equal(m.dir, 'ltr'); assert.equal(m.title, 'Kanban Parsa — Version 15'); assert.equal(m.ver, 'Version 15'); assert.equal(m.netAria, 'You are online');
  assert.ok(m.sw <= m.cw + 1, 'LTR overflow');
  const gapLtr = m.net[0] - (m.hamburger[0] + m.hamburger[1]);
  const gapRtl = m.hamburger[0] - (m.net[0] + m.net[1]);
  assert.ok(Math.abs(gapLtr) <= 14 || Math.abs(gapRtl) <= 14, 'globe must sit immediately beside hamburger in both directions');
  assert.ok(m.netY >= 0 && m.netY + m.netH <= m.hdr[1] + 1, 'LTR globe inside header');
  assert.ok(m.ff.includes('Estedad') && m.fw === '800' && m.fs >= 15.9, 'English button typography ' + JSON.stringify(m));
  assert.ok(m.cardT.includes('Vazirmatn'));
  await en.context.setOffline(true);
  await en.page.waitForFunction(() => document.getElementById('net-status').dataset.state === 'offline', null, { timeout: 4000 });
  assert.equal(await en.page.locator('#net-status').getAttribute('aria-label'), 'You are offline');
  await en.context.setOffline(false);
  assert.deepEqual(en.errors, []);
  assert.deepEqual(errors, []);
});

test('V14-4 migration: a v13 board, v13 offline queue/account/owner keys and v13 auto-backup survive the upgrade; writes move to v14 keys', async (t) => {
  const now = 1790000000000;
  const board = { schemaVersion: 13, nextId: 9, columns: [
    { id: 1, key: 'todo', stage: 1, locked: true, title: '', createdAt: 1, order: 1, updatedAt: 1, cards: [{ id: 3, uid: 'c_v13card1', title: 'کارت نسخه سیزده', desc: 'متن', priority: 'high', due: '', dueTime: '09:00', remind: false, sound: 'chime1', labels: ['blue'], checklist: [], createdAt: 2, updatedAt: 2, order: 2 }] },
    { id: 2, key: 'doing', stage: 2, locked: true, title: '', createdAt: 1, order: 2, updatedAt: 1, cards: [] },
    { id: 3, key: 'done', stage: 3, locked: true, title: '', createdAt: 1, order: 3, updatedAt: 1, cards: [] }
  ] };
  const settings = { lang: 'fa', mode: 'light', theme: 'forest', calendar: 'jalali', customSounds: {}, notifSound: 'chime1' };
  const seed = `(() => { try { if (localStorage.getItem('__v14_seeded')) return; localStorage.setItem('__v14_seeded', '1');
    localStorage.setItem('kanban-parsa-v2-data', ${JSON.stringify(JSON.stringify(board))});
    localStorage.setItem('kanban-parsa-v2-settings', ${JSON.stringify(JSON.stringify(settings))});
    localStorage.setItem('kanban-v13-client-id', 'client-from-v13');
    localStorage.setItem('kanban-v13-sync-pending', 'uid-v13');
    localStorage.setItem('kanban-v13-last-uid', 'uid-v13');
    localStorage.setItem('kanban-v13-board-owner', 'uid-v13');
    localStorage.setItem('kanban-v13-autobackup-2026-12-29', ${JSON.stringify(JSON.stringify(board))});
    localStorage.setItem('kanban-v13-pre-cloud-backup-uid-v13', '{"old":1}');
    localStorage.setItem('kanban-v12-sync-pending', 'uid-older');
  } catch (e) {} })();`;
  const { page, errors, external } = await open(t, {}, seed);
  const first = await page.evaluate(() => {
    const keys = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); keys[k] = localStorage.getItem(k); }
    return { keys, cards: [...document.querySelectorAll('.card-title')].map(e => e.textContent), theme: document.documentElement.dataset.theme, schema: JSON.parse(localStorage.getItem('kanban-parsa-v2-data')).schemaVersion, title: document.title };
  });
  assert.ok(first.cards.some(x => x.includes('کارت نسخه سیزده')), 'v13 board card visible');
  assert.equal(first.theme, 'forest', 'settings kept');
  assert.equal(first.schema, 14, 'stored board normalized to schema 14');
  assert.equal(first.title, 'کانبان پارسا — نسخه ۱۵');
  // client-id migrated to v14 and legacy removed
  assert.equal(first.keys['kanban-v14-client-id'], 'client-from-v13');
  assert.equal(first.keys['kanban-v13-client-id'], undefined);
  // queue + remembered account + owner are preserved (still readable as v13 legacy; not dropped at startup)
  assert.equal(first.keys['kanban-v13-sync-pending'], 'uid-v13', 'v13 pending queue kept until next write/flush');
  assert.equal(first.keys['kanban-v13-last-uid'], 'uid-v13', 'remembered account kept');
  assert.equal(first.keys['kanban-v13-board-owner'], 'uid-v13', 'owner kept');
  assert.ok(first.keys['kanban-v13-autobackup-2026-12-29'], 'v13 auto backup still available for restore');
  // Old app must not have wiped these; no external network was needed for migration
  assert.ok(external.every(u => /^https:\/\/www\.gstatic\.com\/firebasejs\//.test(u)), 'only the known lazy Firebase SDK may be requested: ' + external.join(','));
  // Add a card: new auto-backup snapshots must use the v14 prefix, board stays under the long-lived key
  await page.locator('.btn-add-card').first().click();
  await page.waitForSelector('#modal-overlay:not(.hidden)');
  await page.fill('#card-title', 'کارت نسخه چهارده');
  await page.click('#btn-save-card');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  const after = await page.evaluate(() => {
    const keys = Object.keys(localStorage);
    return { autobackupV14: keys.some(k => k.startsWith('kanban-v14-autobackup-')), autobackupV13: keys.some(k => k.startsWith('kanban-v13-autobackup-')), storedCards: JSON.parse(localStorage.getItem('kanban-parsa-v2-data')).columns.flatMap(c => c.cards).map(c => c.title) };
  });
  assert.equal(after.autobackupV14, true, 'new snapshot written under kanban-v14-autobackup-');
  assert.equal(after.autobackupV13, true, 'old snapshot left untouched');
  assert.ok(after.storedCards.includes('کارت نسخه چهارده'));
  // Reload: everything still there (and old v13 keys still usable)
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.column');
  assert.ok((await page.locator('.card-title').allInnerTexts()).some(x => x.includes('کارت نسخه چهارده')));
  assert.deepEqual(errors, []);
});
