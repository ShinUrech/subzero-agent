/* Subzero service worker: the app shell and an offline page, nothing else.
   - Page loads (navigations) are network first; only when the network fails is the cached offline page (/offline) shown instead. HTML is never served from
     the cache while the network works, so a new deploy is seen at once, and the pricing experiment never runs on old pages.
   - The app shell is the set of hash-stamped files the front page loads (SHELL below: scripts, styles, font, icons; <= 1 MB; the build, build/stamp.mjs, writes
     the list). They are kept in the cache `subzero-shell-<VERSION>` and answered from it, because a URL "?v=<hash>" names exactly one file content: an old
     file can never be served for a new page. A new deploy with a changed file has a new VERSION: the new cache is filled on install, the old one deleted on activate.
   - Everything else is not touched and goes to the network as without a service worker: /api/*, every POST, every request to another site (Firebase, Stripe,
     Kernel, YouTube), the text-recognition and pdf.js files under /vendor (the browser's own HTTP cache keeps those, they are immutable), and any file not in SHELL.
   In the source (and so in tests and `npm run dev`) SHELL is empty and VERSION is 'dev'. Chrome's install criteria do not list a service worker any more
   (https://web.dev/articles/install-criteria); older Chrome versions asked for one with a fetch handler, so this one has it. */
const SHELL = [];   /* stamp:shell */
const VERSION = 'dev';   /* stamp:version */
const CACHE = 'subzero-shell-' + VERSION;
const OFFLINE_URL = '/offline';

/** 'network-or-offline' for a same-origin page load (GET navigation, not /api/*); 'shell' for a same-origin GET of one of the SHELL files (exact URL, with
    its ?v=); null for every other request (left to the browser). */
function route(request, origin) {
  if (request.method !== 'GET') return null;
  let url;
  try { url = new URL(request.url); } catch { return null; }
  if (url.origin !== origin) return null;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return null;
  if (request.mode === 'navigate') return 'network-or-offline';
  return SHELL.includes(url.pathname + url.search) ? 'shell' : null;
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((c) => Promise.all([c.add(new Request(OFFLINE_URL, { cache: 'reload' })), c.addAll(SHELL)]))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('subzero-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const kind = route(event.request, self.location.origin);
  if (!kind) return;   // not handled: the browser fetches it as usual
  if (kind === 'shell') {
    event.respondWith(caches.open(CACHE).then((c) => c.match(event.request.url)).then((r) => r || fetch(event.request)));
    return;
  }
  event.respondWith(fetch(event.request).catch(() => caches.open(CACHE).then((c) => c.match(OFFLINE_URL)).then((r) => r || Response.error())));
});
