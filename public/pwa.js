/* The installed app (PWA), on every user-facing page (index, pilot, survey, install, preview). Loaded before app.js.
   - Registers the service worker /sw.js (see that file: it never caches app code). Not on localhost / 127.0.0.1, where the tests and `npm run dev`
     run, unless a test sets window.__SZ_SW = true before the page loads.
   - "Install Subzero" for Android and other Chromium browsers: keeps the browser's beforeinstallprompt event and shows every [data-pwa-install]
     element while the browser offers an install. preventDefault() keeps Chrome's own install mini-infobar away: no popup, only our button in the
     footer, the account sheet and /install, the same for every price group. Nothing is shown inside the installed app or where the browser
     never fires the event (Safari, Firefox): /install has the steps for those.
     https://developer.chrome.com/blog/a2hs-updates , https://web.dev/articles/customize-install
   - Marks <html> with .pwa-standalone inside the installed app (pwa.css hides the install links there).
   window.SZPwa: standalone(), canInstall(), install(), acctItems() (the line for the account sheet, or null inside the installed app). */
(() => {
  const DEV = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  if ('serviceWorker' in navigator && (!DEV || window.__SZ_SW === true)) {
    const reg = () => navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => { /* no offline page; the site works the same */ });
    if (document.readyState === 'complete') reg(); else addEventListener('load', reg, { once: true });
  }

  const mq = (q) => typeof matchMedia === 'function' && matchMedia(q).matches;
  /** True inside the installed app (Android, desktop) or a Home Screen web app (iPhone, iPad: navigator.standalone). */
  const standalone = () => mq('(display-mode: standalone)') || mq('(display-mode: fullscreen)') || mq('(display-mode: minimal-ui)') || navigator.standalone === true;
  const HIDE_KEY = 'sz-install-hidden';   // the footer offer was closed with its "x" (the account sheet and /install still offer it)
  const footHidden = () => { try { return localStorage.getItem(HIDE_KEY) === '1'; } catch { return false; } };
  let deferred = null;   // the beforeinstallprompt event, usable once

  function paint() {
    const sa = standalone();
    document.documentElement.classList.toggle('pwa-standalone', sa);
    for (const el of document.querySelectorAll('[data-pwa-install]')) el.hidden = !deferred || sa || (el.hasAttribute('data-pwa-foot') && footHidden());
  }
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; paint(); });
  addEventListener('appinstalled', () => { deferred = null; paint(); });
  if (typeof matchMedia === 'function') { const m = matchMedia('(display-mode: standalone)'); if (m.addEventListener) m.addEventListener('change', paint); }

  /** Shows the browser's own install dialog. Resolves 'accepted' | 'dismissed' | 'unavailable'. */
  async function install() {
    const e = deferred;
    if (!e) return 'unavailable';
    deferred = null; paint();
    try { await e.prompt(); const c = await e.userChoice; return (c && c.outcome) || 'dismissed'; } catch { return 'unavailable'; }
  }
  document.addEventListener('click', (ev) => {
    const t = ev.target instanceof Element ? ev.target : null;
    if (!t) return;
    if (t.closest('.pwa-go')) { ev.preventDefault(); install(); }
    else if (t.closest('.pwa-x')) { ev.preventDefault(); try { localStorage.setItem(HIDE_KEY, '1'); } catch { /* hidden for this page only */ } paint(); }
  });

  /** The account sheet line: "Install Subzero" (only while the browser offers it) and the link to the guide. Null inside the installed app. */
  function acctItems() {
    if (standalone()) return null;
    const p = document.createElement('p');
    p.className = 'acct-app';
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ghost pwa-go'; b.textContent = 'Install Subzero'; b.setAttribute('data-pwa-install', ''); b.hidden = !deferred;
    const a = document.createElement('a');
    a.href = '/install'; a.textContent = 'How to install the app on your phone';
    p.append(b, a);
    return p;
  }

  window.SZPwa = { standalone, canInstall: () => !!deferred && !standalone(), install, acctItems };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paint, { once: true }); else paint();
})();
