// ===== Kanban Parsa Service Worker (v14) =====
// The CACHE_NAME is part of the release number on purpose: bumping it makes the browser install a brand-new
// SW with a fresh precache (cache:'reload') and delete the old cache, which is the update path for every asset.
const CACHE_NAME = 'kanban-v14';
const APP_SHELL = './index.html';
const ASSETS = [
  './index.html',
  './styles.css',
  './fonts/vazirmatn-variable.woff2',
  './fonts/estedad-variable.woff2',
  './logic.js',
  './i18n.js',
  './app.js',
  './firebase-sync.js',
  './firebase-config.js',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-192-maskable.png',
  './icon-512-maskable.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.allSettled(ASSETS.map(a => cache.add(new Request(a, { cache: 'reload' })))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME && k.indexOf('kanban-') === 0).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

/** HTML stays network-first: the freshest app shell is always attempted; the cache is the offline fallback. */
async function networkFirst(request, cacheKey) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetch(request);
    if (res && res.ok && res.type === 'basic') {
      cache.put(cacheKey || request, res.clone()).catch(() => {});
      return res;
    }
    // Server/proxy answered with an error (common with filtered or captive networks): use the cached copy if any.
    const fallback = await cache.match(cacheKey || request, { ignoreSearch: true });
    if (fallback) return fallback;
    if (request.mode === 'navigate') {
      const shell = await cache.match(APP_SHELL);
      if (shell) return shell;
    }
    return res;
  } catch (err) {
    const cached = await cache.match(cacheKey || request, { ignoreSearch: true });
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await cache.match(APP_SHELL);
      if (shell) return shell;
    }
    return new Response('Offline', { status: 503, statusText: 'Offline', headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}

/** Stale-while-revalidate for icons and other static files. */
async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  const network = fetch(request).then(res => {
    if (res && res.ok && res.type === 'basic') {
      cache.put(request, res.clone()).catch(() => {});
    }
    return res;
  }).catch(() => null);
  if (cached) return cached;
  const fresh = await network;
  return fresh || new Response('Offline', { status: 503, statusText: 'Offline' });
}

self.addEventListener('fetch', e => {
  const request = e.request;
  if (request.method !== 'GET') return;

  let url;
  try { url = new URL(request.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return; // leave cross-origin requests alone

  const path = url.pathname;

  if (request.mode === 'navigate' || path.endsWith('/') || path.endsWith('/index.html')) {
    // Always load the app shell from the network when online, so updates show up
    e.respondWith(networkFirst(request, APP_SHELL));
    return;
  }

  if (path.endsWith('.js') || path.endsWith('.css') || path.endsWith('.json')) {
    // Static code/styles: serve the cached copy instantly (repeat visits are no longer slow on mobile data) and
    // refresh it in the background. A new release bumps CACHE_NAME, so the new SW precaches fresh copies and the
    // page reloads once via controllerchange; that is how updates reach the user.
    e.respondWith(staleWhileRevalidate(request));
    return;
  }

  e.respondWith(staleWhileRevalidate(request));
});

// Focus an open app window (or open a new one) when a reminder notification is tapped
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const scope = self.registration.scope;
  const targetUrl = new URL(APP_SHELL, scope).href;
  e.waitUntil((async () => {
    try {
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        if (client.url && client.url.indexOf(scope) === 0) {
          if (typeof client.focus === 'function') await client.focus();
          try { client.postMessage({ type: 'kanban-notification-click' }); } catch (err) { /* ignore */ }
          return;
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(targetUrl);
    } catch (err) {
      if (self.clients.openWindow) {
        try { await self.clients.openWindow(targetUrl); } catch (err2) { /* ignore */ }
      }
    }
  })());
});
