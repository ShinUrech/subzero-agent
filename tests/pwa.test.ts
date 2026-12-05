import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { vercelHeaders } from './helpers/vercel.js';

// The installed app (PWA): manifest, icons, the <head> of every user-facing page, the service worker's choices and the vercel.json headers.
const pub = (p: string) => join(process.cwd(), 'public', p);
const read = (p: string) => readFileSync(pub(p), 'utf8');

describe('manifest.webmanifest', () => {
  const m = JSON.parse(read('manifest.webmanifest')) as Record<string, unknown> & { icons: { src: string; sizes: string; type: string; purpose: string }[] };
  it('has what Chrome needs to offer Install (https://web.dev/articles/install-criteria)', () => {
    expect(m.name).toBe('Subzero');
    expect(m.short_name).toBe('Subzero');
    expect(m.start_url).toBe('/');
    expect(m.scope).toBe('/');
    expect(m.display).toBe('standalone');
    expect(m.prefer_related_applications).toBeUndefined();
    expect(m.theme_color).toBe('#ffffff');
    expect(m.background_color).toBe('#ffffff');
    const any = m.icons.filter((i) => i.purpose === 'any').map((i) => i.sizes);
    expect(any).toContain('192x192');
    expect(any).toContain('512x512');
    expect(m.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512')).toBe(true);
  });
  it('every icon exists, and each PNG has the size the manifest says', () => {
    for (const i of m.icons) {
      expect(existsSync(pub(i.src)), i.src).toBe(true);
      if (i.type !== 'image/png') continue;
      const b = readFileSync(pub(i.src));
      expect(b.subarray(1, 4).toString()).toBe('PNG');
      expect(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`).toBe(i.sizes);
    }
    const apple = readFileSync(pub('icons/apple-touch-icon.png'));
    expect([apple.readUInt32BE(16), apple.readUInt32BE(20)]).toEqual([180, 180]);
  });
});

describe('the <head> of every user-facing page', () => {
  for (const page of ['pilot.html', 'survey.html']) {
    it(page + ' (the study) has the icons and theme colour but no manifest and no Home Screen app tags: the installed app opens "/", not the study', () => {
      const h = read(page);
      expect(h).not.toContain('rel="manifest"');
      expect(h).not.toContain('mobile-web-app-capable');
      expect(h).not.toContain('apple-mobile-web-app-status-bar-style');
      expect(h).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">');
      expect(h).toMatch(/<meta name="theme-color" content="#[0-9a-f]{6}">/);
      expect(h).toContain('viewport-fit=cover');
      expect(h).toContain('<link rel="stylesheet" href="/pwa.css">');
      for (const [, src] of h.matchAll(/(?:href|src)="(\/icons\/[^"]+)"/g)) expect(existsSync(pub(src!)), src).toBe(true);
      expect(h).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    });
  }
  for (const page of ['index.html', 'install.html']) {
    it(page + ' links the manifest, the icons and the Home Screen tags, and loads pwa.js', () => {
      const h = read(page);
      expect(h).toContain('<link rel="manifest" href="/manifest.webmanifest">');
      expect(h).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">');
      expect(h).toMatch(/<meta name="theme-color" content="#[0-9a-f]{6}">/);
      expect(h).toContain('<meta name="mobile-web-app-capable" content="yes">');
      expect(h).toContain('<meta name="apple-mobile-web-app-capable" content="yes">');
      expect(h).toContain('<meta name="apple-mobile-web-app-title" content="Subzero">');
      expect(h).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="default">');
      expect(h).toContain('viewport-fit=cover');
      expect(h).toContain('<script src="/pwa.js"></script>');
      expect(h).toContain('<link rel="stylesheet" href="/pwa.css">');
      for (const [, src] of h.matchAll(/(?:href|src)="(\/icons\/[^"]+)"/g)) expect(existsSync(pub(src!)), src).toBe(true);
      expect(h).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);   // the CSP allows no inline script
    });
  }
  it('the product page and /preview have the same footer line with the link to /install', () => {
    for (const page of ['index.html', 'preview.html']) expect(read(page)).toContain('<p class="pwa-foot" id="pwa-foot"><a href="/install">Install Subzero on your phone</a>');
  });
});

/** Runs public/sw.js in a sandbox with a fake `self`, `caches` and `fetch`, and returns its event listeners. */
function loadSw(shell: string[] = []) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const fetched: unknown[] = [];
  const added: unknown[] = [];
  const cache = { add: async (r: { url: string }) => { added.push(r.url); }, addAll: async (l: string[]) => { added.push(...l); }, match: async (u: string) => (u === '/offline' ? 'OFFLINE PAGE' : String(u).includes('?v=') ? 'CACHED ' + u : undefined) };
  const deleted: string[] = [];
  const ctx = {
    self: { location: { origin: 'https://subzero-agent.vercel.app' }, addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; }, skipWaiting: async () => undefined, clients: { claim: async () => undefined } },
    caches: { open: async () => cache, keys: async () => ['subzero-offline-v0', 'subzero-shell-dev', 'subzero-shell-old', 'other-app'], delete: async (k: string) => { deleted.push(k); return true; } },
    fetch: async (r: unknown) => { fetched.push(r); throw new TypeError('offline'); },
    Request: class { constructor(public url: string, public init: unknown) {} },
    Response: { error: () => 'ERROR' },
    URL,
  };
  runInNewContext(read('sw.js').replace('const SHELL = [];', 'const SHELL = ' + JSON.stringify(shell) + ';'), ctx);
  return { listeners, fetched, deleted, added, route: (ctx as unknown as { route: (r: unknown, o: string) => string | null }).route };
}
const O = 'https://subzero-agent.vercel.app';
const req = (url: string, over: Record<string, unknown> = {}) => ({ url, method: 'GET', mode: 'navigate', ...over });

describe('sw.js: page loads network first with the offline page as the fallback; the stamped app shell from its own versioned cache; nothing else', () => {
  const SHELL = ['/app.js?v=0123456789', '/tokens.css?v=abcdef0123'];
  const { route } = loadSw(SHELL);
  it('handles page loads of this site', () => {
    expect(route(req(O + '/'), O)).toBe('network-or-offline');
    expect(route(req(O + '/?checkout=success'), O)).toBe('network-or-offline');
    expect(route(req(O + '/install'), O)).toBe('network-or-offline');
  });
  it('leaves /api/*, POSTs, other sites and every non-page request to the browser', () => {
    expect(route(req(O + '/api/session'), O)).toBeNull();
    expect(route(req(O + '/api'), O)).toBeNull();
    expect(route(req(O + '/', { method: 'POST' }), O)).toBeNull();
    for (const u of ['https://checkout.stripe.com/c/pay/x', 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword', 'https://securetoken.googleapis.com/v1/token', 'https://www.youtube-nocookie.com/embed/x', 'https://abc.kernel.sh/live', 'https://x.onkernel.com:8443/']) expect(route(req(u), O), u).toBeNull();
    expect(route(req(O + '/app.js', { mode: 'no-cors' }), O)).toBeNull();   // no ?v=: not a shell file
    expect(route(req(O + '/app.js?v=ffffffffff', { mode: 'no-cors' }), O)).toBeNull();   // another version of it: the network decides
    expect(route(req(O + '/tokens.css', { mode: 'no-cors' }), O)).toBeNull();
    expect(route(req(O + '/vendor/tesseract-7.0.0/lang/eng.traineddata.gz', { mode: 'cors' }), O)).toBeNull();   // no persistent text-recognition cache here
    expect(route(req(O + '/api/audit?v=0123456789', { mode: 'cors' }), O)).toBeNull();
    expect(route(req('https://other.example/app.js?v=0123456789', { mode: 'no-cors' }), O)).toBeNull();
    expect(route(req(O + '/app.js?v=0123456789', { mode: 'no-cors', method: 'POST' }), O)).toBeNull();
    expect(route(req('not a url'), O)).toBeNull();
  });
  it('the fetch handler answers only those page loads: from the network, or the cached offline page when that fails', async () => {
    const { listeners, fetched } = loadSw();
    const calls: Promise<unknown>[] = [];
    const ev = (r: unknown) => ({ request: r, respondWith: (p: Promise<unknown>) => calls.push(p) });
    listeners.fetch!(ev(req(O + '/api/subs')));
    listeners.fetch!(ev(req('https://checkout.stripe.com/x')));
    listeners.fetch!(ev(req(O + '/app.js', { mode: 'no-cors' })));
    listeners.fetch!(ev(req(O + '/', { method: 'POST' })));
    expect(calls).toHaveLength(0);
    expect(fetched).toHaveLength(0);
    listeners.fetch!(ev(req(O + '/')));
    expect(calls).toHaveLength(1);
    expect(await calls[0]).toBe('OFFLINE PAGE');   // the fake network is down
    expect(fetched).toHaveLength(1);
  });
  it('a shell file (exact URL with its ?v=) is answered from the cache, the network is not asked', async () => {
    const { listeners, fetched, route: r } = loadSw(SHELL);
    expect(r(req(O + '/app.js?v=0123456789', { mode: 'no-cors' }), O)).toBe('shell');
    expect(r(req(O + '/tokens.css?v=abcdef0123', { mode: 'cors' }), O)).toBe('shell');
    const calls: Promise<unknown>[] = [];
    listeners.fetch!({ request: req(O + '/app.js?v=0123456789', { mode: 'no-cors' }), respondWith: (p: Promise<unknown>) => calls.push(p) });
    expect(await calls[0]).toBe('CACHED ' + O + '/app.js?v=0123456789');
    expect(fetched).toHaveLength(0);
  });
  it('install caches the offline page and the shell, and the shell has at most what the build allows (1 MB, checked in stamp.test.ts)', async () => {
    const { listeners, added } = loadSw(SHELL);
    let done: Promise<unknown> = Promise.resolve();
    listeners.install!({ waitUntil: (p: Promise<unknown>) => { done = p; } });
    await done;
    expect(added).toEqual(['/offline', ...SHELL]);
  });
  it('activate deletes the older Subzero caches only', async () => {
    const { listeners, deleted } = loadSw();
    let done: Promise<unknown> = Promise.resolve();
    listeners.activate!({ waitUntil: (p: Promise<unknown>) => { done = p; } });
    await done;
    expect(deleted).toEqual(['subzero-offline-v0', 'subzero-shell-old']);   // the current cache (subzero-shell-dev) and other apps' caches stay
  });
});

describe('vercel.json', () => {
  const headers = vercelHeaders;
  it('keeps the security headers on the pages, the guide, the worker and the manifest', () => {
    for (const p of ['/', '/install', '/pilot', '/survey', '/sw.js', '/manifest.webmanifest', '/offline']) {
      const h = headers(p);
      expect(h['Content-Security-Policy']?.[0], p).toContain("default-src 'self'");
      expect(h['Content-Security-Policy']?.[0], p).toContain("script-src 'self' 'wasm-unsafe-eval';");
      expect(h['Content-Security-Policy']?.[0], p).toContain("frame-ancestors 'none'");
      expect(h['X-Frame-Options'], p).toEqual(['DENY']);
      expect(h['X-Content-Type-Options'], p).toEqual(['nosniff']);
    }
  });
  it('the worker script is always revalidated and the manifest has its own type', () => {
    expect(headers('/sw.js')['Cache-Control']).toEqual(['no-cache']);
    expect(headers('/manifest.webmanifest')['Content-Type']).toEqual(['application/manifest+json']);
  });
});
