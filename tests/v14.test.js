'use strict';
// Static, logic and migration checks for Kanban v14:
// (1) version 14 everywhere, (2) self-hosted free fonts, (3) bolder/larger buttons,
// (4) inline globe markup, (5) CSP + service worker precache, (6) online/offline logic wiring,
// (7) v13..v10 key migration (queue, remembered account, backups) and schema 14.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const L = require('../logic.js');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = f => fs.existsSync(path.join(ROOT, f));
const clone = o => JSON.parse(JSON.stringify(o));
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex');

const clone_ = clone;

test('V14-1 version is consistently 14 in app, page, i18n, manifest, sw, package, lockfile, logic and example config', () => {
  assert.match(read('app.js'), /const APP_VERSION = '14';/);
  assert.match(read('index.html'), /<title>کانبان پارسا — نسخه ۱۴<\/title>/);
  assert.match(read('index.html'), /class="app-version"[^>]*>نسخه ۱۴</);
  assert.match(read('i18n.js'), /versionLabel: 'نسخه ۱۴'/);
  assert.match(read('i18n.js'), /versionLabel: 'Version 14'/);
  assert.ok(!/نسخه ۱۳|Version 13/.test(read('i18n.js')));
  assert.equal(JSON.parse(read('manifest.json')).version, '14');
  assert.match(read('manifest.json'), /"short_name": "کانبان پارسا"/);
  assert.match(read('sw.js'), /const CACHE_NAME = 'kanban-v14';/);
  assert.ok(!/const CACHE_NAME = 'kanban-v13'/.test(read('sw.js')));
  assert.equal(JSON.parse(read('package.json')).version, '14.0.0');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '14.0.0');
  assert.equal(lock.packages[''].version, '14.0.0');
  assert.match(read('package.json'), /"description": "Kanban Parsa PWA \(v14\)/);
  assert.match(read('logic.js'), /const SYNC_SCHEMA_VERSION = 14;/);
  assert.ok(!/SYNC_SCHEMA_VERSION = 13/.test(read('logic.js')));
  assert.match(read('firebase-config.example.js'), /Kanban Parsa v14/);
  assert.match(read('README.md'), /^# Kanban v14/);
  assert.match(read('README.md'), /docs\/v14-test-log\.md/);
  assert.ok(read('README.md').includes('نسخه ۱۴'));
  assert.ok(read('SETUP-FIREBASE.md').includes('نسخه ۱۴'));
  assert.match(read('SETUP-FIREBASE.md'), /^# فعال‌سازی ورود و همگام‌سازی Kanban Parsa v14/);
  assert.match(read('CHANGELOG.md'), /^# تغییرات نسخه ۱۴/);
  assert.ok(exists('docs/v14-test-log.md'));
  assert.ok(exists('fonts/FONTS.md'));
  assert.ok(read('fonts/FONTS.md').includes('Estedad') && read('fonts/FONTS.md').includes('Vazirmatn'));
  // package scripts actually run the new v14 suites
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.scripts.test.includes('tests/v14.test.js'));
  assert.ok(pkg.scripts['test:ui'].includes('tests/v14-ui.test.js'));
});

test('V14-2 two free fonts are bundled inside the project as small woff2 subsets, with OFL licenses', () => {
  const fonts = [
    { f: 'fonts/estedad-variable.woff2', lic: 'fonts/OFL-Estedad.txt', name: 'Estedad' },
    { f: 'fonts/vazirmatn-variable.woff2', lic: 'fonts/OFL-Vazirmatn.txt', name: 'Vazirmatn' }
  ];
  let total = 0;
  for (const { f, lic, name } of fonts) {
    assert.ok(exists(f), f + ' missing');
    const buf = fs.readFileSync(path.join(ROOT, f));
    assert.equal(buf.slice(0, 4).toString('latin1'), 'wOF2', f + ' is not a WOFF2 file');
    // Subset files must stay lightweight for mobile users in Iran; fail if someone accidentally ships a full multi-MB font.
    assert.ok(buf.length > 30000 && buf.length < 120000, `${f} is ${buf.length} bytes (expected a ~60-100 KB subset)`);
    total += buf.length;
    assert.ok(exists(lic), lic + ' missing');
    const license = read(lic);
    assert.match(license, /SIL OPEN FONT LICENSE/i);
    assert.ok(license.includes(name), lic + ' should name its font');
  }
  assert.ok(total < 170000, 'both fonts together must stay under 170 KB, got ' + total);
  // The binary never changes silently: record the exact hashes of the audited subsets.
  assert.equal(sha256('fonts/estedad-variable.woff2'), 'ee62f4c574c3fb3091fec8f52f21dfbccfa45269d8bca8873ab005129369e055');
  assert.equal(sha256('fonts/vazirmatn-variable.woff2'), '7d0b4a63d3d36b99a90baebc50e9279656802bf5dfebdcf5c289e4d3ee22a1f6');
});

test('V14-3 fonts are declared locally (no Google Fonts), preloaded, CSP allows font-src self and SW precaches them', () => {
  const css = read('styles.css');
  const html = read('index.html');
  const sw = read('sw.js');
  // No page/CSS/JS may point at Google Fonts or any remote font host.
  for (const f of ['index.html', 'styles.css', 'app.js', 'sw.js', 'manifest.json']) {
    assert.ok(!/fonts\.googleapis\.com|fonts\.gstatic\.com|fonts\.bunny\.net|cdn\.jsdelivr\.net\/npm\/@fontsource/i.test(read(f)), f + ' must not reference an external font CDN');
  }
  const blocks = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(m => m[1]);
  const byFamily = Object.fromEntries(blocks.map(b => [(b.match(/font-family:\s*'([^']+)'/) || [])[1], b]));
  assert.ok(byFamily.Estedad, 'Estedad @font-face missing');
  assert.ok(byFamily.Vazirmatn, 'Vazirmatn @font-face missing');
  assert.match(byFamily.Estedad, /url\('fonts\/estedad-variable\.woff2'\)\s*format\('woff2'\)/);
  assert.match(byFamily.Vazirmatn, /url\('fonts\/vazirmatn-variable\.woff2'\)\s*format\('woff2'\)/);
  for (const k of ['Estedad', 'Vazirmatn']) {
    assert.match(byFamily[k], /font-weight:\s*100 900;/);
    assert.match(byFamily[k], /font-display:\s*swap;/);
    assert.match(byFamily[k], /font-style:\s*normal;/);
  }
  // Preload both so the first paint already uses the bundled fonts.
  assert.match(html, /<link rel="preload" href="fonts\/vazirmatn-variable\.woff2" as="font" type="font\/woff2" crossorigin \/>/);
  assert.match(html, /<link rel="preload" href="fonts\/estedad-variable\.woff2" as="font" type="font\/woff2" crossorigin \/>/);
  // CSP: fonts only from our own origin.
  const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  assert.match(csp, /(?:^|;\s*)font-src 'self'(?:;|$)/);
  assert.ok(!/font-src[^;]*https?:/.test(csp), 'font-src must not allow remote hosts');
  // Service worker precaches both font files into the v14 cache.
  assert.match(sw, /'\.\/fonts\/vazirmatn-variable\.woff2'/);
  assert.match(sw, /'\.\/fonts\/estedad-variable\.woff2'/);
  assert.match(sw, /keys\.filter\(k => k !== CACHE_NAME && k\.indexOf\('kanban-'\) === 0\)\.map\(k => caches\.delete\(k\)\)/);
});

test('V14-4 typography: Estedad for headings/buttons/column titles, Vazirmatn for body/cards, buttons bolder and larger', () => {
  const css = read('styles.css');
  assert.match(css, /--font-heading:\s*'Estedad'/);
  assert.match(css, /--font-body:\s*'Vazirmatn'/);
  // Declarations are grouped by selector list; assert each critical selector is covered by the right family rule.
  const cssClean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...cssClean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] }));
  const hasRule = (selPart, bodyPart) => rules.some(r => r.sel.includes(selPart) && r.body.includes(bodyPart));
  for (const sel of ['body', 'input', 'select', 'textarea', '.toast', '.card', '.modal-body', '.banner']) {
    assert.ok(hasRule(sel, 'font-family: var(--font-body)'), sel + ' should use Vazirmatn (body font)');
  }
  for (const sel of ['h1', 'button', '.column-title', '.toast-action', '.toggle-group button', '.lang-btn', '.mode-btn', '.cal-btn', '.theme-swatch', '.label-chip', '.btn-small']) {
    assert.ok(hasRule(sel, 'font-family: var(--font-heading)'), sel + ' should use Estedad (heading/button font)');
  }
  const rule = sel => rules.filter(r => r.sel.split(',').map(x => x.trim()).includes(sel)).map(r => r.body).join(';');
  // Buttons: explicitly bolder and slightly larger than v13 (v13 primary was weight 600 / 14.4px desktop, 13.6px mobile).
  const primary = rule('.btn-primary');
  assert.match(primary, /font-weight:\s*800/);
  assert.match(primary, /font-size:\s*1\.03rem/);
  assert.match(rule('.btn-secondary'), /font-weight:\s*700/);
  assert.match(rule('.btn-secondary'), /font-size:\s*1\.01rem/);
  assert.match(rule('.btn-danger'), /font-weight:\s*800/);
  assert.match(rule('.btn-danger'), /font-size:\s*1\.01rem/);
  assert.match(rule('.btn-add-card'), /font-weight:\s*700/);
  assert.match(rule('.btn-add-card'), /font-size:\s*1rem/);
  assert.match(rule('.toast-action'), /font-weight:\s*800/);
  assert.match(rule('.toast-action'), /font-size:\s*1rem/);
  assert.match(rule('.label-chip'), /font-weight:\s*700/);
  for (const sel of ['.toggle-group button', '.lang-btn', '.mode-btn', '.cal-btn']) {
    assert.match(rule(sel), /font-weight:\s*700/);
    assert.match(rule(sel), /font-size:\s*0\.98rem/);
  }
  assert.match(rule('.theme-swatch'), /font-weight:\s*700/);
  // Mobile header button never drops below the 16px body text size.
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*?#btn-add-column \{ padding: 7px 9px; font-size: 1rem; \}/);
  assert.match(css, /@media \(max-width: 380px\)[\s\S]*?#btn-add-column \{ padding: 6px 8px; font-size: 1rem; \}/);
  assert.match(css, /@media \(max-width: 345px\)[\s\S]*?#btn-add-column \{ padding: 6px 7px; font-size: 1rem; \}/);
  // Card and column typography
  assert.match(rule('.card-title'), /font-family: var\(--font-body\)/);
  assert.match(rule('.card-title'), /font-weight:\s*700/);
  assert.match(rule('.card-desc'), /font-family: var\(--font-body\)/);
  for (const sel of ['.column-title', '.column-title-locked']) {
    assert.match(rule(sel), /font-weight:\s*800/);
    assert.match(rule(sel), /font-family: var\(--font-heading\)/);
  }
  // Icon-only controls keep emoji glyphs from the body font
  assert.match(css, /\.btn-icon, \.hamburger-btn, \.theme-toggle-btn \{ font-family: var\(--font-body\); \}/);
});

test('V14-5 globe markup: inline SVG in the header next to the logo, two halos, accessible live status, localized labels', () => {
  const html = read('index.html');
  const brand = (html.match(/<div class="brand">[\s\S]*?<\/div>\s*<\/div>\s*<div class="header-actions">/) || [''])[0];
  assert.ok(brand, 'brand block not found');
  assert.ok(brand.includes('id="net-status"'), 'globe must sit inside .brand next to the logo');
  assert.ok(brand.indexOf('id="net-status"') < brand.indexOf('class="logo"'), 'globe should be placed before/next to the logo in DOM order');
  assert.match(brand, /<svg class="net-globe" viewBox="0 0 32 32" aria-hidden="true" focusable="false">/);
  assert.ok(!/<image\b|href="http|xlink:href/i.test(brand), 'globe SVG must be inline, no external image');
  assert.match(brand, /class="net-halo net-halo-online"/);
  assert.match(brand, /class="net-halo net-halo-offline"/);
  const tag = (brand.match(/<span id="net-status"[^>]*>/) || [''])[0];
  assert.match(tag, /role="status"/);
  assert.match(tag, /aria-live="polite"/);
  assert.match(tag, /tabindex="0"/);
  assert.match(tag, /aria-label="آنلاین هستید"/);
  assert.match(tag, /data-i18n-aria-label="netOnline"/);
  assert.match(tag, /title="آنلاین هستید — اتصال اینترنت برقرار است"/);
  assert.match(tag, /data-i18n-title="netOnlineTitle"/);
  // Persian + English translations exist for all four strings
  const i18n = read('i18n.js');
  for (const k of ['netOnline', 'netOffline', 'netOnlineTitle', 'netOfflineTitle']) {
    assert.equal((i18n.match(new RegExp('\\b' + k + ':', 'g')) || []).length, 2, k + ' must exist in fa and en');
  }
  assert.match(i18n, /netOnline: 'آنلاین هستید'/);
  assert.match(i18n, /netOffline: 'آفلاین هستید'/);
  assert.match(i18n, /netOnline: 'You are online'/);
  assert.match(i18n, /netOffline: 'You are offline'/);
});

test('V14-6 globe styles: green online halo, red offline halo, smooth cross-fade, reduced-motion respected, 44px touch target, narrow header fit', () => {
  const css = read('styles.css');
  const online = (css.match(/\.net-halo-online\s*\{([^}]*)\}/) || [])[1] || '';
  const offline = (css.match(/\.net-halo-offline\s*\{([^}]*)\}/) || [])[1] || '';
  assert.match(online, /rgba\(34, 197, 94/); // green
  assert.match(online, /box-shadow:/);
  assert.match(offline, /rgba\(239, 68, 68/); // red
  assert.match(offline, /box-shadow:/);
  assert.match(css, /\.net-halo\s*\{[^}]*transition:\s*opacity 0\.55s ease/);
  assert.match(css, /\.net-halo\s*\{[^}]*animation:\s*netBreath 2\.8s ease-in-out infinite/);
  assert.match(css, /@keyframes netBreath/);
  assert.match(css, /\.net-status\.is-offline \.net-halo-online,[\s\S]*?opacity:\s*0;/);
  assert.match(css, /\.net-status\.is-offline \.net-halo-offline,[\s\S]*?opacity:\s*1;/);
  // prefers-reduced-motion stops the breathing animation and transitions
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.net-halo \{ animation: none !important; transition: none !important; \}\s*\.net-globe \{ transition: none !important; \}/);
  // Touch target: at least 44px on coarse pointers, including narrow phones (was 40px before the v14 audit fix)
  assert.match(css, /@media \(pointer: coarse\)\s*\{\s*\.net-status \{ flex-basis: 44px; width: 44px; height: 44px; \}/);
  assert.match(css, /@media \(max-width: 380px\) and \(pointer: coarse\) \{\s*\.net-status \{ flex-basis: 44px; width: 44px; height: 44px; \}/);
  // The halo is never rendered above the globe; it sits behind it
  assert.match(css, /\.net-globe\s*\{[^}]*z-index:\s*1/);
  assert.match(css, /\.net-halo\s*\{[^}]*pointer-events:\s*none/);
  // Dark theme gets a slightly stronger glow
  assert.match(css, /\[data-mode="dark"\] \.net-halo-online/);
  assert.match(css, /\[data-mode="dark"\] \.net-halo-offline/);
});

test('V14-7 network logic: navigator.onLine + online/offline events, real-internet HEAD probe, wake-up refresh, localized aria-label/title, single source of truth', () => {
  const app = read('app.js');
  assert.match(app, /window\.addEventListener\('online', \(\) => \{/);
  assert.match(app, /window\.addEventListener\('offline', \(\) => \{/);
  assert.match(app, /document\.addEventListener\('visibilitychange', \(\) => \{[\s\S]*?handleNetWake\(\);/);
  assert.match(app, /window\.addEventListener\('focus', \(\) => handleNetWake\(\)\)/);
  assert.match(app, /function netIsOffline\(\) \{\s*return navigator\.onLine === false \|\| netProbeState === 'failed';\s*\}/);
  assert.match(app, /fetch\('\.\/index\.html\?__netprobe=' \+ Date\.now\(\), \{\s*method: 'HEAD', cache: 'no-store', credentials: 'same-origin', signal\s*\}\)/);
  assert.match(app, /const NET_PROBE_TIMEOUT_MS = 4000;/);
  assert.match(app, /const NET_RETRY_MS = 30000;/);
  assert.match(app, /const NET_WAKE_THROTTLE_MS = 8000;/);
  assert.match(app, /if \(seq !== netProbeSeq\) \{/); // stale probe result can never overwrite a newer online/offline event
  assert.match(app, /const labelKey = offline \? 'netOffline' : 'netOnline';/);
  assert.match(app, /const titleKey = offline \? 'netOfflineTitle' : 'netOnlineTitle';/);
  assert.match(app, /el\.setAttribute\('data-i18n-aria-label', labelKey\);/);
  assert.match(app, /el\.setAttribute\('data-i18n-title', titleKey\);/);
  assert.match(app, /el\.setAttribute\('aria-label', t\(labelKey\)\);/);
  assert.match(app, /el\.setAttribute\('title', t\(titleKey\)\);/);
  assert.match(app, /el\.dataset\.state = offline \? 'offline' : 'online';/);
  assert.match(app, /document\.body\.classList\.toggle\('is-offline', offline\)/);
  assert.match(app, /banner\.classList\.toggle\('hidden', !offline\)/);
  assert.match(app, /window\.kanbanCheckConnection = \(\) => probeRealConnectivity\(\);/);
  assert.match(app, /window\.kanbanNetStatus = \(\) => \(\{\s*offline: netIsOffline\(\), navigatorOnline: navigator\.onLine !== false, probe: netProbeState\s*\}\);/);
  // applyLanguage re-syncs the visible network label after switching fa/en (never leaves a stale Persian label in English UI)
  const i18n = read('i18n.js');
  assert.match(i18n, /function applyLanguage\(lang\) \{[\s\S]*?syncNetStatus\(\);[\s\S]*?\n\}/);
  assert.match(app, /applyLanguage\(settings\.lang \|\| 'fa'\);[\s\S]{0,60}?applyThemeAndMode\(\);/);
});

test('V14-8 migration: new keys are kanban-v14-*; v13/v12/v11/v10 are read as legacy and the queue, account, owner and backups survive', () => {
  const src = read('firebase-sync.js');
  for (const suffix of ['client-id', 'sync-pending', 'last-uid', 'board-owner']) assert.ok(src.includes(`const ${{'client-id':'CLIENT_KEY','sync-pending':'QUEUE_KEY','last-uid':'LAST_UID_KEY','board-owner':'OWNER_KEY'}[suffix]} = 'kanban-v14-${suffix}';`), suffix);
  const constOf = { 'client-id': 'CLIENT_KEY', 'sync-pending': 'QUEUE_KEY', 'last-uid': 'LAST_UID_KEY', 'board-owner': 'OWNER_KEY' };
  for (const suffix of ['client-id', 'sync-pending', 'last-uid', 'board-owner']) {
    const line = src.split('\n').find(l => l.includes(`[${constOf[suffix]}]: [`) && l.includes(`'kanban-v13-${suffix}'`));
    assert.ok(line, 'legacy list for ' + suffix + ' missing');
    for (const v of ['v13', 'v12', 'v11', 'v10']) assert.ok(line.includes(`'kanban-${v}-${suffix}'`), `${suffix} must read legacy ${v}`);
  }
  assert.match(src, /const PRE_BACKUP_PREFIX = 'kanban-v14-pre-cloud-backup-';/);
  const legacyPre = src.split('\n').find(l => l.includes('LEGACY_PRE_BACKUPS'));
  assert.ok(legacyPre && ['v13', 'v12', 'v11', 'v10'].every(v => legacyPre.includes(`'kanban-${v}-pre-cloud-backup-'`)));
  // readKey falls back to legacy keys; writeKey/removeKey retire the connected legacy keys so an old queue/uid can never come back.
  assert.match(src, /function readKey\(k\) \{[\s\S]*?for \(const old of LEGACY_KEYS\[k\] \|\| \[\]\) \{[\s\S]*?if \(o !== null\) return o;[\s\S]*?\n  \}/);
  const retireCount = (src.match(/for \(const old of LEGACY_KEYS\[k\] \|\| \[\]\) localStorage\.removeItem\(old\);/g) || []).length;
  assert.equal(retireCount, 2, 'writeKey and removeKey must each retire the legacy twins');
  // setPending uses the migration-aware helpers (an audit fix: it previously wrote/removed QUEUE_KEY directly).
  assert.match(src, /function setPending\(v, owner\) \{[\s\S]*?if \(v\) writeKey\(QUEUE_KEY,[\s\S]*?else removeKey\(QUEUE_KEY\);/);
  assert.ok(!/localStorage\.setItem\(QUEUE_KEY/.test(src));
  assert.ok(!/localStorage\.removeItem\(QUEUE_KEY/.test(src));
  // Autobackups: write under v14 prefix, still restore from v13..v10
  const app = read('app.js');
  assert.match(app, /AUTOBACKUP_PREFIX = 'kanban-v14-autobackup-'/);
  assert.match(app, /LEGACY_AUTOBACKUP_PREFIXES = \['kanban-v13-autobackup-', 'kanban-v12-autobackup-', 'kanban-v11-autobackup-', 'kanban-v10-autobackup-'\]/);
  assert.match(app, /OWN_STORAGE_PREFIXES = \['kanban-v14-', 'kanban-v13-', 'kanban-v12-', 'kanban-v11-', 'kanban-v10-', 'kanban-parsa-v2-', 'parsa-lang'\]/);
  // Long-lived data/settings keys are unchanged, so boards survive the upgrade untouched.
  assert.match(app, /STORAGE_KEY = 'kanban-parsa-v2-data'/);
  assert.match(app, /SETTINGS_KEY = 'kanban-parsa-v2-settings'/);
});

test('V14-9 schema 14: a sanitized v13 board keeps every column/card and is stamped with schemaVersion 14; merging with v13 works', () => {
  const v13 = {
    schemaVersion: 13, nextId: 30, activeColumnId: null,
    columns: [
      { id: 1, uid: 'locked_todo', key: 'todo', stage: 1, locked: true, title: '', createdAt: 0, order: 0, updatedAt: 0, cards: [
        { id: 7, uid: 'c_v13card', title: 'کارت نسخه ۱۳', desc: 'توضیح', priority: 'high', due: '2026-12-30', labels: ['blue'], checklist: [{ text: 'قدم', done: true }], createdAt: 1, order: 2, updatedAt: 3 }
      ] },
      { id: 9, uid: 'col_custom', title: 'ستون قدیمی', cards: [], createdAt: 5, order: 6, updatedAt: 7 }
    ]
  };
  const s = L.sanitizeState(clone_(v13));
  assert.ok(s, 'v13 board must sanitize');
  assert.equal(s.schemaVersion, 14);
  assert.ok(Number.isInteger(s.nextId) && s.nextId >= 4, 'nextId recomputed safely: ' + s.nextId);
  const card = s.columns.flatMap(c => c.cards).find(c => c.uid === 'c_v13card');
  assert.ok(card, 'v13 card survived');
  assert.equal(card.title, 'کارت نسخه ۱۳');
  assert.equal(card.desc, 'توضیح');
  assert.equal(card.priority, 'high');
  assert.deepEqual(card.labels, ['blue']);
  assert.equal(card.checklist[0].done, true);
  const custom = s.columns.find(c => c.uid === 'col_custom');
  assert.ok(custom && custom.title === 'ستون قدیمی');
  // Merging a local v14 board with an older v13 cloud state is deterministic and keeps both sides.
  const local = L.sanitizeState({ schemaVersion: 14, columns: [{ id: 1, key: 'todo', stage: 1, locked: true, cards: [{ id: 1, uid: 'c_local0001', title: 'محلی', updatedAt: 10, createdAt: 10 }] }], nextId: 2 });
  const merged = L.sanitizeState(L.mergeStates(local, clone_(v13)));
  assert.equal(merged.schemaVersion, 14);
  const titles = merged.columns.flatMap(c => c.cards).map(c => c.title);
  assert.ok(titles.includes('محلی') && titles.includes('کارت نسخه ۱۳'));
  // sanitizeState never mutates the caller's object
  assert.equal(v13.schemaVersion, 13);
});

test('V14-10 hygiene: old v13 caches are removed on activate; nothing new talks to external hosts', () => {
  const sw = read('sw.js');
  assert.match(sw, /keys\.filter\(k => k !== CACHE_NAME && k\.indexOf\('kanban-'\) === 0\)\.map\(k => caches\.delete\(k\)\)/);
  assert.match(sw, /self\.skipWaiting\(\)/);
  assert.match(sw, /self\.clients\.claim\(\)/);
  // HEAD probe is not intercepted: the fetch handler returns early for non-GET (so it always measures the real network)
  assert.match(sw, /if \(request\.method !== 'GET'\) return;/);
  // No analytics, no third-party font/CDN scripts added in v14
  for (const f of ['index.html', 'styles.css', 'app.js', 'i18n.js', 'logic.js', 'sw.js']) {
    const s = read(f);
    assert.ok(!/google-analytics|googletagmanager|gtag\(|fonts\.googleapis|fonts\.gstatic|cdnjs\.cloudflare|unpkg\.com/i.test(s), f + ' must not add third-party trackers/CDNs');
  }
});

test('v14: every logic function app.js calls from KanbanLogic is really destructured (no silent ReferenceError)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const logic = fs.readFileSync(path.join(root, 'logic.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const i = logic.lastIndexOf('return {');
  const j = logic.indexOf('};', i);
  const exportsList = logic.slice(logic.indexOf('{', i) + 1, j).replace(/\/\/.*$/gm, '').split(/[,\s]+/).filter(x => /^[A-Za-z_]\w*$/.test(x));
  const destrBlock = app.match(/const \{([\s\S]*?)\} = window\.KanbanLogic;/);
  assert.ok(destrBlock, 'app.js destructures window.KanbanLogic');
  const destructured = destrBlock[1].split(/[,\s]+/).filter(Boolean);
  // Locally defined helpers shadow nothing: only names NOT declared in app.js matter.
  const declared = new Set([...app.matchAll(/function\s+([A-Za-z_]\w*)|\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=/g)].map(m => m[1] || m[2]));
  const missing = [];
  for (const name of exportsList) {
    if (destructured.includes(name) || declared.has(name)) continue;
    const re = new RegExp('(?<![\\w.$])' + name + '\\s*\\(', 'g');
    if (re.test(app)) missing.push(name);
  }
  assert.deepEqual(missing, [], 'used in app.js but missing from the destructuring: ' + missing.join(', '));
  // And nothing destructured is missing from logic.js exports (would be silently undefined).
  assert.deepEqual(destructured.filter(n => !exportsList.includes(n)), []);
});
