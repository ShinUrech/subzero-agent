/* Subzero service worker. It exists for two things only: browsers that want one before they offer "Install", and a small "You are offline" page
   for the installed app. It must never serve old app code while the pricing experiment runs, so:
   - page loads (navigations) always go to the network; only when the network fails is the cached offline page (/offline) shown instead;
   - everything else is not touched at all and goes to the network as without a service worker: scripts, styles, images, /api/*, every POST,
     and every request to another site (Firebase, Stripe, Kernel, YouTube).
   Nothing but /offline is ever cached. A new VERSION gives a new cache and the old ones are deleted on activate.
   Chrome's current install criteria (https://web.dev/articles/install-criteria) do not list a service worker; older Chrome versions asked for one
   with a fetch handler and other browsers may still, so this one stays minimal. */
const VERSION = 'v1';
const CACHE = 'subzero-offline-' + VERSION;
const OFFLINE_URL = '/offline';

/** 'network-or-offline' for a same-origin page load (GET navigation, not /api/*); null for every other request (left to the browser). */
function route(request, origin) {
  if (request.method !== 'GET' || request.mode !== 'navigate') return null;
  let url;
  try { url = new URL(request.url); } catch { return null; }
  if (url.origin !== origin) return null;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return null;
  return 'network-or-offline';
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.add(new Request(OFFLINE_URL, { cache: 'reload' }))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('subzero-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  if (route(event.request, self.location.origin) !== 'network-or-offline') return;   // not handled: the browser fetches it as usual
  event.respondWith(fetch(event.request).catch(() => caches.open(CACHE).then((c) => c.match(OFFLINE_URL)).then((r) => r || Response.error())));
});
