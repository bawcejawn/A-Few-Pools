// A Few Pools app helper. Makes the site installable and lets the app open with no signal.
// Safety rules:
//  - Network first, always: when online you get the newest code (so a security fix reaches every phone at once).
//    The saved copy is only used when the network fails.
//  - Only this site's own files are saved. Blockchain, price and wallet traffic (other hosts) is never touched.
//  - Nothing is saved from a failed or redirected response, and nothing but GET requests.
//  - Offline, the exact file asked for comes first, then the NEWEST saved copy of that path (AB-027: never an
//    older version of a file, which would undo a security fix). The cache name changes on security releases.
const CACHE = 'afp-v7';
// the address of a file without its ?v= stamp: one entry per path, always the latest one saved
const latestKey = u => { const x = new URL(u); x.search = ''; x.hash = ''; return x.href; };
const SHELL = ['./', 'rebalance.html', 'js/to-rebalance.js', 'baskets.html', 'js/to-baskets.js', 'roadmap.html', 'js/to-roadmap.js', 'dust.html', 'js/to-dust.js', 'owner.html', 'js/to-owner.js', 'koincity.html', 'js/to-koincity.js', 'launch.html', 'js/to-launch.js', 'route.html', 'css/base.css', 'css/theme.css', 'css/app.css', 'css/views.css', 'js/site-nav.js', 'js/app.js', 'js/i18n.js', 'js/i18n-es.js', 'img/icon-192.png', 'img/logo-mark.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never handle chain, price or wallet requests
  e.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok && res.type === 'basic' && !res.redirected) {
        const copy = res.clone();
        const copy2 = res.clone();
        caches.open(CACHE).then(async c => {
          await Promise.all([c.put(req, copy), c.put(latestKey(req.url), copy2)]);
          // drop older stamped copies of the same file (keeps the cache small; they are never served)
          if (c.keys) for (const k of await c.keys()) if (k.url !== req.url && k.url !== latestKey(req.url) && latestKey(k.url) === latestKey(req.url)) await c.delete(k);
        }).catch(() => {});
      }
      return res;
    } catch (err) {
      const hit = (await caches.match(req)) || (await caches.match(latestKey(req.url)));
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const home = await caches.match('./');
        if (home) return home;
      }
      throw err;
    }
  })());
});
