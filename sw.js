// A Few Pools app helper. Makes the site installable and lets the app open with no signal.
// Safety rules:
//  - Network first, always: when online you get the newest code (so a security fix reaches every phone at once).
//    The saved copy is only used when the network fails.
//  - Only this site's own files are saved. Blockchain, price and wallet traffic (other hosts) is never touched.
//  - Nothing is saved from a failed or redirected response, and nothing but GET requests.
const CACHE = 'afp-v3';
const SHELL = ['./', 'route.html', 'css/base.css', 'css/theme.css', 'css/app.css', 'js/site-nav.js', 'js/app.js', 'img/icon-192.png', 'img/logo-mark.svg'];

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
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const home = await caches.match('./');
        if (home) return home;
      }
      throw err;
    }
  })());
});
