import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { preMarkPreview } from './helpers/moments.js';

// The product on an iPad (Safari or the installed web app), portrait and landscape: nothing scrolls sideways, every dialog fits the window, the cancel agent's live view
// keeps the 16:10 shape of its 1280x800 browser and uses the width, the on-screen keyboard shrinks the open dialog, the chart tip works with a finger, taps are 44px.
// Playwright's iPad descriptors (touch, mobile viewport) on Chrome, like the other page tests; the /preview simulation reaches every screen without a server.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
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
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain', ...vercelHeaders(raw) }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const ipad = (name: string): BrowserContextOptions => { const { defaultBrowserType: _, ...d } = devices[name]!; return d; };
const SIZES: [string, BrowserContextOptions][] = [['iPad (gen 7) portrait 810x1080', ipad('iPad (gen 7)')], ['iPad Pro 11 landscape 1194x834', ipad('iPad Pro 11 landscape')]];

async function open(device: BrowserContextOptions, path = '/preview', init?: () => void): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext(device);
  const p = await ctx.newPage();
  if (init) await p.addInitScript(init);
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.clock.install();
  await preMarkPreview(p, []);
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
  await p.goto(base + path);
  return { p, errors };
}
async function toDashboard(p: Page) {
  await p.getByRole('button', { name: 'Fill it in' }).click();
  await p.getByRole('button', { name: 'Log in' }).click();
  await p.locator('.drop').waitFor();
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#dl-fake').click()]);
  const file = join(tmpdir(), `fake-ipad-${Date.now()}.csv`);
  await dl.saveAs(file);
  await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles(file);
  await p.getByRole('button', { name: 'Read my statement' }).click();
  await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
  await p.clock.runFor(2000);
  await p.locator('.row').first().waitFor();
  await p.clock.runFor(1000);
}
const until = async (p: Page, name: string) => { for (let i = 0; i < 40; i++) { if (await p.getByRole('button', { name }).count()) return; await p.clock.runFor(1000); } throw new Error('never saw ' + name); };

/** Nothing scrolls sideways: the page is no wider than the window. */
const noSideways = async (p: Page, where: string) => {
  const m = await p.evaluate(() => ({ sw: document.scrollingElement!.scrollWidth, iw: innerWidth }));
  expect(m.sw, where).toBeLessThanOrEqual(m.iw);
};
/** The open dialog is inside the window on every side, and whatever does not fit scrolls inside it. */
const fits = async (p: Page, where: string) => {
  await p.locator('#veil').waitFor();
  const m = await p.evaluate(() => {
    const b = document.getElementById('modal')!.getBoundingClientRect(), cs = getComputedStyle(document.getElementById('modal')!);
    return { l: b.left, t: b.top, r: b.right, btm: b.bottom, iw: innerWidth, ih: innerHeight, oy: cs.overflowY };
  });
  expect(m.l, where).toBeGreaterThanOrEqual(0); expect(m.t, where).toBeGreaterThanOrEqual(0);
  expect(m.r, where).toBeLessThanOrEqual(m.iw); expect(m.btm, where).toBeLessThanOrEqual(m.ih);
  expect(m.oy, where).toBe('auto');
  await noSideways(p, where);
};

describe('the product on an iPad', () => {
  for (const [name, device] of SIZES) {
    it(`${name}: login, upload, list, cancel sheet, checklist, account sheet and add form fit; no page scrolls sideways`, async () => {
      const { p, errors } = await open(device);
      await p.locator('.authform').waitFor();
      await noSideways(p, 'login');
      await p.getByRole('button', { name: 'Fill it in' }).click();
      await p.getByRole('button', { name: 'Log in' }).click();
      await p.locator('.drop').waitFor();
      await noSideways(p, 'upload');
      await p.context().close();
      const o = await open(device);
      await toDashboard(o.p);
      await noSideways(o.p, 'list and insights');
      await o.p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel' }).click();
      await fits(o.p, 'cancel confirm');
      await o.p.getByRole('button', { name: "I'll do it myself" }).click();
      await fits(o.p, 'ad');
      await o.p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
      await fits(o.p, 'checklist');
      await o.p.keyboard.press('Escape'); await o.p.locator('#veil').waitFor({ state: 'hidden' });
      await o.p.locator('#acct .acct-chip').click();
      await fits(o.p, 'account');
      await o.p.keyboard.press('Escape'); await o.p.locator('#veil').waitFor({ state: 'hidden' });
      await o.p.getByRole('button', { name: '+ Add a subscription' }).click();
      await fits(o.p, 'add a subscription');
      expect(await o.p.locator('#modal input:visible').evaluateAll((els) => els.map((e) => parseFloat(getComputedStyle(e).fontSize)).filter((s) => s < 16))).toEqual([]);   // 16px: no zoom on focus
      expect([...errors, ...o.errors]).toEqual([]);
    });

    it(`${name}: the agent's live view is 16:10 like its 1280x800 browser, fills the dialog's width or height, and the dialog fits the window`, async () => {
      const { p, errors } = await open(device);
      await toDashboard(p);
      await p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel' }).click();
      await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
      await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
      await until(p, 'Start the agent');
      await fits(p, 'agent login');
      const m = await p.evaluate(() => {
        const f = document.querySelector('iframe.agent-live')!.getBoundingClientRect(), mo = document.getElementById('modal')!, b = mo.getBoundingClientRect(), cs = getComputedStyle(mo);
        return { fw: f.width, fh: f.height, fl: f.left, fr: f.right, ml: b.left + parseFloat(cs.paddingLeft), mr: b.right - parseFloat(cs.paddingRight), iw: innerWidth, ih: innerHeight, mh: b.height };
      });
      expect(Math.abs(m.fw / m.fh - 1.6)).toBeLessThan(0.02);                     // no empty bands around the picture
      expect(m.fl).toBeGreaterThanOrEqual(m.ml - 1); expect(m.fr).toBeLessThanOrEqual(m.mr + 1);
      if (m.iw < m.ih) expect(m.fw).toBeGreaterThanOrEqual(m.iw - 60);           // portrait: nearly the whole width of the iPad
      else expect(m.fh).toBeGreaterThanOrEqual(m.ih * 0.6);                      // landscape: most of the height
      await p.getByRole('button', { name: 'Start the agent' }).click();
      await until(p, 'Yes, click it');
      await fits(p, 'agent asks');
      expect(errors).toEqual([]);
    });
  }

  // A phone held sideways (touch, at least 561px wide, so it gets the tablet rules) and a short desktop window: the 16:10 frame keeps the 480x300 picture it had before
  // (the old min-height of 300px) instead of shrinking with the window's height, and the dialog scrolls.
  for (const [name, device, coarse] of [
    ['iPhone 14 sideways 844x390 (touch)', { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 }, true],
    ['iPhone SE sideways 667x375 (touch)', { viewport: { width: 667, height: 375 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, true],
    ['short desktop window 1280x480 (mouse)', { viewport: { width: 1280, height: 480 } }, false],
  ] as [string, BrowserContextOptions, boolean][]) {
    it(`${name}: the agent's live view stays at least 480x300 and the dialog scrolls`, async () => {
      const { p, errors } = await open(device);
      expect(await p.evaluate(() => matchMedia('(pointer:coarse)').matches)).toBe(coarse);
      await toDashboard(p);
      await p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel' }).click();
      await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
      await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
      await until(p, 'Start the agent');
      await fits(p, 'agent login');
      const m = await p.evaluate(() => {
        const f = document.querySelector('iframe.agent-live')!.getBoundingClientRect(), mo = document.getElementById('modal')!;
        return { fw: f.width, fh: f.height, sh: mo.scrollHeight, ch: mo.clientHeight };
      });
      expect(m.fw).toBeGreaterThanOrEqual(479); expect(m.fh).toBeGreaterThanOrEqual(299);
      expect(Math.abs(m.fw / m.fh - 1.6)).toBeLessThan(0.02);
      expect(m.sh).toBeGreaterThan(m.ch);                                           // the rest of the dialog is reached by scrolling it
      expect(errors).toEqual([]);
    });
  }

  it('the on-screen keyboard: the open dialog moves into the part of the window above it, and back when it closes; the agent\'s live view stays put', async () => {
    // A keyboard cannot be opened in a test: a stand-in window.visualViewport (installed before the page's scripts) reports what iPadOS reports while one is up.
    const { p, errors } = await open(ipad('iPad (gen 7)'), '/preview', () => {
      const t = new EventTarget() as EventTarget & { height: number; offsetTop: number; scale: number; width: number };
      Object.assign(t, { height: innerHeight, offsetTop: 0, scale: 1, width: innerWidth });
      Object.defineProperty(window, 'visualViewport', { value: t, configurable: true });
      (window as unknown as { kb: (h: number, top: number) => void }).kb = (h, top) => { t.height = h; t.offsetTop = top; t.dispatchEvent(new Event('resize')); };
    });
    await toDashboard(p);
    await p.getByRole('button', { name: '+ Add a subscription' }).click();
    await p.locator('#modal input').first().focus();
    await p.locator('#veil').waitFor();
    const box = () => p.evaluate(() => { const v = document.getElementById('veil')!.getBoundingClientRect(), m = document.getElementById('modal')!.getBoundingClientRect(); return { vt: v.top, vh: v.height, mt: m.top, mb: m.bottom }; });
    const before = await box();
    expect(before.vh).toBe(1080);
    await p.evaluate(() => (window as unknown as { kb: (h: number, top: number) => void }).kb(640, 0));   // a keyboard of 440px on a 1080px-high iPad
    const up = await box();
    expect(up.vt).toBe(0); expect(up.vh).toBe(640);
    expect(up.mt).toBeGreaterThanOrEqual(0); expect(up.mb).toBeLessThanOrEqual(640);                   // the whole dialog is above the keyboard
    await p.evaluate(() => (window as unknown as { kb: (h: number, top: number) => void }).kb(640, 120));   // Safari scrolled the visible part down
    expect((await box()).vt).toBe(120);
    await p.evaluate(() => (window as unknown as { kb: (h: number, top: number) => void }).kb(1080, 0));    // keyboard gone
    expect((await box()).vh).toBe(1080);
    // the agent's live view does not move or shrink while the tester types into the page in it
    await p.keyboard.press('Escape'); await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
    await until(p, 'Start the agent');
    const frame = () => p.locator('iframe.agent-live').evaluate((f) => { const b = f.getBoundingClientRect(); return [b.top, b.width, b.height]; });
    const still = await frame();
    await p.evaluate(() => (window as unknown as { kb: (h: number, top: number) => void }).kb(640, 0));
    expect((await box()).vh).toBe(1080);
    expect(await frame()).toEqual(still);
    expect(errors).toEqual([]);
  });

  it('the chart tip works with a finger: a tap shows the month, it stays, a second tap on the same month, a scroll or a tap outside the chart hides it', async () => {
    const { p, errors } = await open(ipad('iPad (gen 7)'));
    await toDashboard(p);
    // iPadOS Safari does not focus an SVG shape on a tap and sends pointerleave right after the finger lifts, so the tip must come from pointerdown and survive the leave.
    const touch = (n: number, type: string) => p.locator('.ins-svg rect[tabindex]').nth(n).dispatchEvent(type, { pointerType: 'touch', bubbles: true });
    const tip = p.locator('.ins-tip');
    await touch(1, 'pointerdown'); await touch(1, 'pointerup'); await touch(1, 'pointerleave');
    expect(await tip.isVisible()).toBe(true);
    const first = await tip.innerText();
    expect(first).toMatch(/CHF/);
    await touch(2, 'pointerdown'); await touch(2, 'pointerleave');
    expect(await tip.isVisible()).toBe(true);
    expect(await tip.innerText()).not.toBe(first);                                // another month
    await touch(2, 'pointerdown');
    expect(await tip.isVisible()).toBe(false);                                     // the same month again: hidden
    await p.locator('.ins-svg rect[tabindex]').nth(1).dispatchEvent('pointermove', { pointerType: 'mouse', bubbles: true });
    await p.locator('.ins-svg rect[tabindex]').nth(1).dispatchEvent('pointerleave', { pointerType: 'mouse', bubbles: true });
    expect(await tip.isVisible()).toBe(false);                                     // a mouse: shown while over the month, as before
    // a touch that becomes a scroll: the browser sends pointercancel (then pointerleave), and the tip goes
    await touch(3, 'pointerdown'); expect(await tip.isVisible()).toBe(true);
    await touch(3, 'pointercancel'); await touch(3, 'pointerleave');
    expect(await tip.isVisible()).toBe(false);
    // a tap anywhere outside the chart hides an open tip; a tap on the chart does not count as outside
    await touch(4, 'pointerdown'); await touch(4, 'pointerup'); await touch(4, 'pointerleave');
    expect(await tip.isVisible()).toBe(true);
    await p.locator('.top').dispatchEvent('pointerdown', { pointerType: 'touch', bubbles: true });
    expect(await tip.isVisible()).toBe(false);
    expect(errors).toEqual([]);
  });

  it('the chart tip after a real finger swipe that starts on the chart: the page scrolls and no tip is left open', async () => {
    const { p, errors } = await open(ipad('iPad (gen 7)'));
    await toDashboard(p);
    const svg = p.locator('.ins-svg');
    await svg.scrollIntoViewIfNeeded();
    const b = (await svg.boundingBox())!;
    const x = Math.round(b.x + b.width / 2), y0 = Math.round(b.y + b.height / 2);
    const cdp = await p.context().newCDPSession(p);
    const y = await p.evaluate(() => scrollY);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
    for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 - i * 15 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await p.evaluate(() => scrollY)).toBeGreaterThan(y);                   // it was a scroll
    expect(await p.locator('.ins-tip').isVisible()).toBe(false);
    expect(errors).toEqual([]);
  });

  it('installed web app (standalone) with a status bar over the page: the header stays under the status bar while the list scrolls, nothing sits under the clock', async () => {
    // Chrome can emulate neither display-mode nor the safe areas, so the stylesheets are served as an installed iPad app would apply them: the standalone rules on,
    // a 24px status bar at the top (env(safe-area-inset-top)) and the 20px home indicator at the bottom.
    const ctx = await browser.newContext(ipad('iPad Pro 11 landscape'));
    const p = await ctx.newPage();
    await p.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());       // nothing leaves the machine (the ad's video frame included)
    await p.route(base + '/**/*.css', async (r) => {
      const res = await r.fetch();
      const css = (await res.text()).replace(/\(display-mode:standalone\)/g, 'all').replace(/env\(safe-area-inset-top, 0px\)/g, '24px').replace(/env\(safe-area-inset-bottom, 0px\)/g, '20px');
      return r.fulfill({ response: res, body: css });
    });
    await p.clock.install();
    await preMarkPreview(p, []);
    await p.goto(base + '/preview');
    await toDashboard(p);
    await p.evaluate(() => scrollTo(0, 900));
    const m = await p.evaluate(() => ({ y: scrollY, top: document.querySelector('.top')!.getBoundingClientRect().top, strip: getComputedStyle(document.body, '::before').height, foot: getComputedStyle(document.querySelector('.foot')!).paddingBottom }));
    expect(m.y).toBeGreaterThan(0);
    expect(m.top).toBe(24);                                                     // stuck right under the status bar
    expect(m.strip).toBe('24px');                                               // the page-coloured strip behind the clock
    expect(m.foot).toBe('44px');                                                // 24px of its own + the home indicator
    await noSideways(p, 'standalone');
    await ctx.close();
  });

  it('/pilot, /survey and /results fit both iPad sizes; the questionnaire chips and its consent box are 44px targets', async () => {
    for (const [name, device] of SIZES) {
      for (const path of ['/pilot', '/survey', '/results', '/preview-results']) {
        const { p } = await open(device, path);
        await p.clock.runFor(800);
        await noSideways(p, name + ' ' + path);
        if (path === '/survey') {
          const small = await p.locator('#stage .chip:visible, #stage label.check:visible').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height).filter((h) => h < 44));
          expect(small, name).toEqual([]);
        }
        await p.context().close();
      }
    }
  });
});
