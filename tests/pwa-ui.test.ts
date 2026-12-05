import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { preMarkPreview } from './helpers/moments.js';
import { openAccount } from './helpers/account.js';

// The installed app (PWA) in a real Chrome: install criteria, the service worker and its offline page, the guide /install, the "Install Subzero"
// button, the checkout from inside the installed app, and the layout at iPad sizes. Static files only, with the headers of vercel.json, as on Vercel.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const RULES = (JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { headers: { source: string; headers: { key: string; value: string }[] }[] }).headers;
const vercelHeaders = (path: string) => {
  const out: Record<string, string[]> = {};
  for (const r of RULES) if (new RegExp('^' + r.source + '$').test(path)) for (const x of r.headers) (out[x.key] ??= []).push(x.value);
  return out;
};
beforeAll(async () => {
  server = createServer((rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!;
    let path = raw;
    if (path === '/') path = '/index.html'; else if (!extname(path)) path += '.html';   // Vercel "cleanUrls"
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { ...vercelHeaders(raw), 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

/** A page with its errors (uncaught errors and console errors, which include CSP violations). `standalone`: as inside the installed app on iPhone. */
async function open(path: string, o: { ctx?: BrowserContextOptions; sw?: boolean; standalone?: boolean; live?: string[] } = {}): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext(o.ctx);
  if (o.sw) await ctx.addInitScript('window.__SZ_SW = true');
  if (o.standalone) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true }));
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/404 \(Not Found\)/.test(m.text())) errors.push(m.text()); });
  await preMarkPreview(p, o.live);
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
  await p.goto(base + path);
  return { p, errors };
}
/** Dispatches a stand-in for Chrome's beforeinstallprompt; window.__prompted counts prompt() calls. Returns whether the page called preventDefault(). */
const fakeInstallPrompt = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __prompted: number };
  w.__prompted = 0;
  const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: () => { w.__prompted++; return Promise.resolve(); }, userChoice: Promise.resolve({ outcome: 'accepted' }) });
  dispatchEvent(e);
  return e.defaultPrevented;
});
const login = async (p: Page) => { await p.getByRole('button', { name: 'Fill it in' }).click(); await p.getByRole('button', { name: 'Log in' }).click(); await p.locator('.drop').waitFor(); };

describe('installable: Chrome finds the manifest and has nothing against installing', () => {
  it('the manifest parses without errors and Chrome reports no installability error', async () => {
    // A normal profile: Playwright's usual contexts count as incognito, where Chrome never installs.
    const ctx = await chromium.launchPersistentContext(join(tmpdir(), `sz-pwa-profile-${Date.now()}`), { channel: 'chrome', headless: true });
    const p = ctx.pages()[0] ?? await ctx.newPage();
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(base + '/install');
    const cdp = await ctx.newCDPSession(p);
    const m = await cdp.send('Page.getAppManifest') as { url: string; errors: { message: string }[]; data: string };
    expect(m.url).toBe(base + '/manifest.webmanifest');
    expect(m.errors).toEqual([]);
    expect(JSON.parse(m.data).name).toBe('Subzero');
    const inst = await cdp.send('Page.getInstallabilityErrors') as { installabilityErrors: { errorId: string }[] };
    expect(inst.installabilityErrors.map((e) => e.errorId)).toEqual([]);
    expect(errors).toEqual([]);
    await ctx.close();
  });
});

describe('service worker', () => {
  it('is not registered on localhost (tests, npm run dev) unless asked', async () => {
    const { p } = await open('/install');
    await p.waitForLoadState('load');
    expect(await p.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length))).toBe(0);
  });

  it('registers under the strict CSP; offline, a page load shows the offline page; back online, the real page again (never a cached copy)', async () => {
    const { p, errors } = await open('/install', { sw: true });
    expect(await p.evaluate(() => navigator.serviceWorker.ready.then((r) => r.scope))).toBe(base + '/');
    await p.waitForFunction(() => !!navigator.serviceWorker.controller);   // clients.claim()
    await p.context().setOffline(true);
    await p.goto(base + '/?checkout=success').catch(() => undefined);
    await expect.poll(() => p.locator('h1').innerText()).toBe('You are offline');
    expect(await p.getByRole('link', { name: 'Try again' }).getAttribute('href')).toBe('');   // reloads the same address, ?checkout=... included
    await p.context().setOffline(false);
    await p.goto(base + '/install');
    expect(await p.locator('h1').innerText()).toBe('Install Subzero');
    expect(await p.evaluate(() => caches.keys())).toEqual(['subzero-offline-v1']);
    expect(await p.evaluate(() => caches.open('subzero-offline-v1').then((c) => c.keys()).then((k) => k.map((r) => new URL(r.url).pathname)))).toEqual(['/offline']);
    expect(errors).toEqual([]);
  });
});

describe('/install: the visitor sees their own steps first', () => {
  const UA = {
    iphone: devices['iPhone 13']!.userAgent,
    ipad: devices['iPad Pro 11']!.userAgent,
    iosChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
    android: devices['Pixel 7']!.userAgent,
    samsung: 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
    firefox: 'Mozilla/5.0 (Android 14; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0',
    edge: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 EdgA/126.0.0.0',
    opera: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 OPR/83.0.0.0',
    xiaomi: 'Mozilla/5.0 (Linux; U; Android 12; en-us; 22101316G Build/SP1A.210812.016) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/112.0.5615.136 Mobile Safari/537.36 XiaoMi/MiuiBrowser/14.4.0-g',
    // Android tablets in desktop mode (https://developer.chrome.com/blog/desktop-mode ; https://developer.samsung.com/internet/user-agent-string-format.html)
    tabChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36',
    tabSamsung: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/30.0 Chrome/143.0.0.0 Safari/537.36',
    // in-app browsers: an Android WebView ("; wv)") with the app's own token
    instagram: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A.240305.019; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/122.0.6261.105 Mobile Safari/537.36 Instagram 321.0.0.39.106 Android (34/14; 420dpi; 1080x2400; Google; Pixel 8; shiba; shiba; en_US; 573230181)',
    facebook: 'Mozilla/5.0 (Linux; Android 13; SM-S911B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/121.0.6167.178 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/450.0.0.43.109;]',
    webview: 'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
  };
  const cases: [string, string, string[]][] = [
    ['iPhone Safari', UA.iphone, ['iphone-safari']],
    ['iPad Safari', UA.ipad, ['ipad-safari']],
    ['Chrome on iPhone', UA.iosChrome, ['ios-other', 'iphone-safari']],
    ['Android Chrome', UA.android, ['android-chrome']],
    ['Samsung Internet', UA.samsung, ['samsung']],
    ['Firefox for Android', UA.firefox, ['android-firefox']],
    ['Edge for Android', UA.edge, ['android-edge']],
    ['Opera for Android', UA.opera, ['android-opera']],
    ['Xiaomi browser', UA.xiaomi, ['xiaomi']],
    ['Chrome on an Android tablet in desktop mode', UA.tabChrome, ['android-chrome']],
    ['Samsung Internet on a Galaxy Tab in desktop mode', UA.tabSamsung, ['samsung']],
    ['Instagram\'s in-app browser', UA.instagram, ['android-inapp', 'android-chrome']],
    ['Facebook\'s in-app browser', UA.facebook, ['android-inapp', 'android-chrome']],
    ['an app\'s WebView', UA.webview, ['android-inapp', 'android-chrome']],
  ];
  for (const [name, ua, keys] of cases) {
    it(name + ': ' + keys.join(' + ') + ' shown first, the first one open', async () => {
      const { p, errors } = await open('/install', { ctx: { userAgent: ua, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } });
      await p.locator('#in-mine').waitFor();
      expect(await p.locator('#in-mine details').evaluateAll((d) => d.map((x) => x.getAttribute('data-guide')))).toEqual(keys);
      expect(await p.locator('#in-mine details').first().evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);
      expect(await p.locator('.in-all details').count()).toBe(12 - keys.length);   // the others stay below, folded
      expect(await p.locator('.in-all details[open]').count()).toBe(0);
      expect(errors).toEqual([]);
    });
  }
  it('iPadOS Safari calls itself "Macintosh": a touch screen tells it apart; a computer gets the computer section', async () => {
    const { p } = await open('/install');
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
    expect(await p.evaluate((ua) => (window as unknown as { SZInstall: { detect: (u: string, t: number) => string[] } }).SZInstall.detect(ua, 5), mac)).toEqual(['ipad-safari']);
    expect(await p.evaluate((ua) => (window as unknown as { SZInstall: { detect: (u: string, t: number) => string[] } }).SZInstall.detect(ua, 0), mac)).toEqual(['desktop']);
    expect(await p.locator('#in-mine details').first().getAttribute('data-guide')).toBe('desktop');
  });
  it('a Linux computer without a touch screen stays a computer; userAgentData platform "Android" counts as Android', async () => {
    const { p } = await open('/install');
    const det = (ua: string, t: number, pf?: string) => p.evaluate(([u, n, f]) => (window as unknown as { SZInstall: { detect: (u: string, t: number, f?: string) => string[] } }).SZInstall.detect(u as string, n as number, f as string | undefined), [ua, t, pf] as const);
    const linux = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    expect(await det(linux, 0)).toEqual(['desktop']);
    expect(await det(linux, 0, 'Linux')).toEqual(['desktop']);
    expect(await det(linux, 10)).toEqual(['android-chrome']);
    expect(await det(linux, 0, 'Android')).toEqual(['android-chrome']);
    const t = (await p.locator('details[data-guide="android-chrome"]').textContent())!.replace(/\s+/g, ' ');
    expect(t).toContain('Open in Chrome');   // Custom Tabs (Gmail and others) look like Chrome: the Chrome guide says to open it in Chrome first
  });
  it('has the menu names, removal, same account, and a way back; inside the installed app it says so', async () => {
    const { p } = await open('/install');
    const t = (await p.locator('main').textContent())!.replace(/\s+/g, ' ');   // folded guides included
    for (const s of ['Add to Home Screen', 'Open as Web App', 'Edit Actions', 'Install and create shortcut', 'Add page to', 'Home screen shortcuts', 'Remove the app', 'Uninstall', 'Same account as the website', 'separate from Safari']) expect(t).toContain(s);
    expect(await p.getByRole('link', { name: 'Back to Subzero' }).first().getAttribute('href')).toBe('/');
    const inApp = await open('/install', { standalone: true });
    expect(await inApp.p.locator('#in-installed').isVisible()).toBe(true);
    expect(await inApp.p.locator('#in-mine').isVisible()).toBe(false);
  });
  it('shows "Install Subzero" when the browser offers it, and it opens the browser\'s own dialog', async () => {
    const { p } = await open('/install');
    expect(await p.locator('.in-offer').isVisible()).toBe(false);
    expect(await fakeInstallPrompt(p)).toBe(true);   // preventDefault: no mini-infobar of Chrome's own
    await p.getByRole('button', { name: 'Install Subzero' }).click();
    expect(await p.evaluate(() => (window as unknown as { __prompted: number }).__prompted)).toBe(1);
    await expect.poll(() => p.locator('.in-offer').isVisible()).toBe(false);   // the event can be used once
  });
});

describe('the product: install entry points, and the checkout from inside the installed app', () => {
  it('footer and account sheet link the guide; "Install Subzero" shows only while the browser offers it; the footer one can be hidden', async () => {
    const { p, errors } = await open('/preview');
    await login(p);
    expect(await p.locator('#pwa-foot a').getAttribute('href')).toBe('/install');
    expect(await p.locator('#pwa-foot .pwa-offer').isVisible()).toBe(false);
    await openAccount(p);
    expect(await p.locator('#modal').getByRole('link', { name: 'How to install the app on your phone' }).getAttribute('href')).toBe('/install');
    expect(await p.locator('#modal').getByRole('button', { name: 'Install Subzero' }).isVisible()).toBe(false);
    await p.keyboard.press('Escape');
    await fakeInstallPrompt(p);
    expect(await p.locator('#pwa-foot .pwa-offer').isVisible()).toBe(true);
    await openAccount(p);
    await p.locator('#modal').getByRole('button', { name: 'Install Subzero' }).click();
    expect(await p.evaluate(() => (window as unknown as { __prompted: number }).__prompted)).toBe(1);
    await p.keyboard.press('Escape');
    await fakeInstallPrompt(p);
    await p.getByRole('button', { name: 'Hide the install button' }).click();
    expect(await p.locator('#pwa-foot .pwa-offer').isVisible()).toBe(false);
    await p.reload(); await p.locator('.drop').waitFor(); await fakeInstallPrompt(p);   // /preview keeps the login
    expect(await p.locator('#pwa-foot .pwa-offer').isVisible()).toBe(false);   // stays hidden
    expect(await p.locator('#pwa-foot a').isVisible()).toBe(true);           // the guide link stays
    expect(errors).toEqual([]);
  });

  /** /preview inside the installed app, logged in, a fake statement read: the ad's offer link is on screen. `left` counts loads of the fake Stripe page. */
  async function inAppOffer(live: string[] = []) {
    const { p, errors } = await open('/preview', { standalone: true, live });
    const seen = { left: 0 };
    await p.route('**/preview-checkout', (r) => { seen.left++; return r.abort('aborted'); });   // the fake Stripe page: an aborted load keeps this page, as the window on top of the app does
    await login(p);
    expect(await p.locator('#pwa-foot').isVisible()).toBe(false);   // no install links inside the installed app
    await openAccount(p);
    expect(await p.locator('#modal .acct-app').count()).toBe(0);
    await p.keyboard.press('Escape');
    const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#dl-fake').click()]);
    const file = join(tmpdir(), `fake-pwa-${Date.now()}-${Math.random()}.csv`);
    await dl.saveAs(file);
    await p.locator('#f-file').setInputFiles(file);
    await p.getByRole('button', { name: 'Read my statement' }).click();
    return { p, errors, seen };
  }
  /** The event types /preview recorded for the logged-in account (its stand-in for /api/event). */
  const events = (p: Page) => p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2') || '{}'); return ((d.accounts?.[d.current]?.events ?? []) as { type: string; props: Record<string, unknown> }[]); });
  const types = async (p: Page) => (await events(p)).map((e) => e.type);

  it('inside the installed app: no install links; the offer explains the payment window; Close (the window closed with Done) counts as a cancelled checkout and asks the price questions', async () => {
    const { p, errors, seen } = await inAppOffer(['price']);
    await p.getByRole('link', { name: /^Remove ads for CHF/ }).click();
    await p.getByRole('heading', { name: 'Finish in the payment window' }).waitFor();
    await expect.poll(() => seen.left).toBe(1);
    const sheet = await p.locator('#modal').innerText();
    expect(sheet).toContain('should bring you back here');
    expect(sheet).not.toMatch(/CHF|\d\.\d\d/);   // the same words for every price group
    await p.getByRole('button', { name: 'Check my payment' }).click();
    await p.getByText('No payment has arrived yet.').waitFor();
    expect(await types(p)).not.toContain('checkout_cancelled');   // the payment may still be on its way: nothing counted yet
    await p.getByRole('button', { name: 'Close' }).click();
    await p.getByRole('heading', { name: 'No problem' }).waitFor();   // the price moment, decision checkout_cancelled, as on /?checkout=cancel
    expect(await p.locator('#modal').innerText()).toContain('Nothing was charged.');
    expect((await types(p)).filter((t) => t === 'checkout_cancelled')).toHaveLength(1);
    await p.keyboard.press('Escape');   // skip the questions
    await expect.poll(async () => (await events(p)).filter((e) => e.type === 'm_price').map((e) => e.props)).toEqual([{ skipped: true, decision: 'checkout_cancelled', paid: false }]);
    expect((await types(p)).filter((t) => t === 'checkout_cancelled')).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('inside the installed app: price questions answered before, Close counts the cancelled checkout and goes back to the ad', async () => {
    const { p, errors } = await inAppOffer();
    await p.getByRole('link', { name: /^Remove ads for CHF/ }).click();
    await p.getByRole('heading', { name: 'Finish in the payment window' }).waitFor();
    await p.getByRole('button', { name: 'Close' }).click();
    await p.getByRole('link', { name: /^Remove ads for CHF/ }).waitFor();   // back to the ad that offered it
    await expect.poll(async () => (await types(p)).filter((t) => t === 'checkout_cancelled').length).toBe(1);
    expect(errors).toEqual([]);
  });

  it('inside the installed app: when Stripe\'s own return already ran (/?checkout=... cleared the mark), Close only goes back and counts nothing', async () => {
    const { p, errors } = await inAppOffer(['price']);
    await p.getByRole('link', { name: /^Remove ads for CHF/ }).click();
    await p.getByRole('heading', { name: 'Finish in the payment window' }).waitFor();
    expect(await p.evaluate(() => (window as unknown as { SZPwa: { checkoutOpen: () => boolean } }).SZPwa.checkoutOpen())).toBe(true);
    await p.evaluate(() => localStorage.removeItem('sz-checkout-open'));   // what pwa.js does on /?checkout=cancel in the payment window
    await p.getByRole('button', { name: 'Close' }).click();
    await p.getByRole('link', { name: /^Remove ads for CHF/ }).waitFor();
    expect(await types(p)).not.toContain('checkout_cancelled');
    expect(await p.getByRole('heading', { name: 'No problem' }).count()).toBe(0);
    const back = await open('/preview?checkout=cancel', { standalone: true });
    await back.p.evaluate(() => localStorage.setItem('sz-checkout-open', '1'));
    await back.p.reload();
    expect(await back.p.evaluate(() => localStorage.getItem('sz-checkout-open'))).toBeNull();
    expect(errors).toEqual([]);
  });
});

describe('iPad and split-screen sizes: nothing runs off the side', () => {
  const sizes: [string, number, number][] = [['iPad mini portrait', 744, 1133], ['iPad Air landscape', 1180, 820], ['iPad Pro 13 portrait', 1032, 1376], ['iPad Pro 13 landscape', 1376, 1032], ['Split View half', 507, 1024], ['Slide Over', 320, 1024]];
  for (const [name, width, height] of sizes) {
    it(`${name} (${width}x${height}): login, list screen, account sheet and /install fit the width`, async () => {
      const ctx = { viewport: { width, height }, isMobile: false, hasTouch: true };
      const fits = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      const { p, errors } = await open('/preview', { ctx });
      expect(await fits(p)).toBe(true);
      await login(p);
      expect(await fits(p)).toBe(true);
      await openAccount(p);
      const box = await p.locator('#modal').boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      const g = await open('/install', { ctx });
      expect(await fits(g.p)).toBe(true);
      expect(errors).toEqual([]);
    });
  }
});
