// TETHER service worker: makes the game installable and playable offline.
// Template: vite.config.ts (pwa plugin) writes it to dist/sw.js with the release version and the list of
// built files. Not used by the dev server.
//
// One cache per release. Every push to main bumps the version (npm test enforces it), so files never change
// within a release: everything but pages is served cache-first. Pages are network-first, so a new release
// shows up on the next load (and the browser sees the new sw.js); offline they come from the cache.
const VERSION = '__VERSION__';
const CACHE = `tether-${VERSION}`;
/** Every built file, relative to this worker (index.html, chunks, GLBs, textures, icons). */
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // One by one, so a single failed file doesn't throw the whole cache away.
      // Hashed bundle files (assets/*-hash.*) reuse HTTP cache instead of double-downloading on first visit.
      .then((cache) =>
        Promise.all(
          PRECACHE.map((url) =>
            cache
              .add(new Request(url, /^assets\/.*-[A-Za-z0-9_-]{8}\.(js|css)$/.test(url) ? undefined : { cache: 'reload' }))
              .catch(() => {}),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('tether-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req));
    return;
  }
  event.respondWith(cacheFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(stripSearch(req.url), res.clone());
    return res;
  } catch (err) {
    // Offline: the page without its query (?map=, ?watch ...), or the game's front page.
    const hit = (await cache.match(stripSearch(req.url), { ignoreVary: true })) ??
      (await cache.match(new URL('./', self.registration.scope).href, { ignoreVary: true }));
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  // ?v= on GLB URLs is the release version: the cache is per release already, so match without it.
  // ignoreVary: servers send Vary: Origin, and module scripts carry an Origin header the precache requests
  // didn't, so without it every script misses the cache offline.
  const hit = await cache.match(req, { ignoreSearch: true, ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') cache.put(req, res.clone());
  return res;
}

/** Pages are cached without their query, so any ?map= / ?watch link works offline. "x/" and "x/index.html" are the same page. */
function stripSearch(href) {
  const u = new URL(href);
  u.search = '';
  u.hash = '';
  if (u.pathname.endsWith('/index.html')) u.pathname = u.pathname.slice(0, -'index.html'.length);
  return u.href;
}
