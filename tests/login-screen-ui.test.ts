import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { preMarkPreview } from './helpers/moments.js';

// The login / sign-up screen (design "Day", public/auth.css), run on /preview: only static files, no backend.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    let path = (rq.url ?? '/').split('?')[0]!;
    if (path === '/') path = '/index.html'; else if (!extname(path)) path += '.html';
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

async function open(width = 1280): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await preMarkPreview(p);
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
  await p.goto(base + '/preview');
  await p.locator('#a-consent').waitFor();
  return { p, errors };
}
const bg = (p: Page, sel: string) => p.evaluate((s) => getComputedStyle(document.querySelector(s)!).backgroundColor, sel);
const lum = (rgb: string) => { const c = (rgb.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!; };
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };

describe('start screen: design "Day" (Dec 2026: no account, the consent box and "Test the Subzero MVP")', () => {
  it('white ground, labelled example without amounts, copy that only says what the product does', async () => {
    const { p, errors } = await open();
    expect(await p.evaluate(() => document.documentElement.classList.contains('is-auth'))).toBe(true);
    expect(await bg(p, 'body')).toBe('rgb(255, 255, 255)');
    expect(await p.locator('h1').count()).toBe(2);                              // the dashboard's own h1 stays in the DOM, hidden on this screen
    expect(await p.locator('main > h1').isVisible()).toBe(false);
    expect(await p.locator('.auth h1').innerText()).toMatch(/subscriptions/i);
    const ex = p.locator('.auth-ex');
    expect(await ex.locator('figcaption').innerText()).toMatch(/^Example/);
    expect(await ex.innerText()).not.toMatch(/\d/);                              // no amounts, no dates: nothing in the example is stated as a fact
    const copy = await p.locator('.auth-copy').innerText();
    expect(copy).not.toMatch(/we cancel|cancels (them|every)|automatic/i);
    expect(await p.locator('.foot').innerText()).toContain('test mode');
    expect(await p.locator('.pill').first().isVisible()).toBe(false);            // no "Preview/Prototype" pill on white
    expect(errors).toEqual([]);
  });

  it('keeps the ids, the exact consent wording and 44px targets; no e-mail, password or login switch', async () => {
    const { p } = await open();
    expect(await p.locator('#a-consent').count()).toBe(1);
    for (const id of ['a-email', 'a-pw', 'a-contact']) expect(await p.locator('#' + id).count()).toBe(0);
    expect(await p.locator('h2').first().innerText()).toBe('Test Subzero');
    // /preview only simulates: its consent must not say that anything is sent anywhere (the real consent is checked in tests/privacy-pages-ui.test.ts)
    expect(await p.locator('label[for=a-consent]').innerText()).toBe("I understand this is a preview of a student experiment: ads are simulated and no real payment is taken. Nothing I enter here is sent anywhere; it all stays in this browser. I can clear this site's data in the browser to remove it.");
    expect(await p.locator('.auth-btn').innerText()).toBe('Test the Subzero MVP');
    for (const sel of ['.auth-btn', 'label[for=a-consent]']) expect((await p.locator(sel).first().boundingBox())!.height).toBeGreaterThanOrEqual(44 - 0.5);
    expect(await p.getByRole('link', { name: 'Privacy: what is stored and where it goes' }).count()).toBe(1);
    expect(await p.getByRole('link', { name: 'Log in' }).count()).toBe(0);
  });


  it('the consent error the "Day" way: "!" badge, words, focus on the box, no red, 4.5:1; ticking clears it', async () => {
    const { p } = await open();
    await p.getByRole('button', { name: 'Test the Subzero MVP' }).click();
    expect(await p.locator('#a-consent').getAttribute('aria-invalid')).toBe('true');
    expect(await p.evaluate(() => document.activeElement?.id)).toBe('a-consent');
    expect(await p.locator('#e-consent').innerText()).toBe('Please tick the box to continue.');
    expect(await p.locator('#a-consent').getAttribute('aria-describedby')).toBe('e-consent');
    expect(await p.locator('#a-err').getAttribute('role')).toBe('alert');
    const badge = await p.locator('#e-consent').evaluate((e) => { const b = getComputedStyle(e, '::before'); return { content: b.content, bg: b.backgroundColor, fg: b.color }; });
    expect(badge.content).toBe('"!"');
    const text = await p.locator('#e-consent').evaluate((e) => getComputedStyle(e).color);
    expect(contrast(text, 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(badge.fg, badge.bg)).toBeGreaterThanOrEqual(4.5);
    const [r, g, b] = (text.match(/d+/g) ?? []).map(Number);
    expect(r! > g! + 60 && r! > b! + 60).toBe(false);                            // not a red
    await p.locator('#a-consent').check();
    expect(await p.locator('#a-consent').getAttribute('aria-invalid')).toBeNull();
    expect(await p.locator('#e-consent').isVisible()).toBe(false);
  });


  it('after the start the whole product stays on the same white ground (no dark page), and the start-only class goes away', async () => {
    const { p, errors } = await open();
    await p.locator('#a-consent').check(); await p.getByRole('button', { name: 'Test the Subzero MVP' }).click();
    await p.locator('.drop').waitFor();
    expect(await p.evaluate(() => document.documentElement.classList.contains('is-auth'))).toBe(false);
    expect(await bg(p, 'html')).toBe('rgb(255, 255, 255)');
    expect(await bg(p, 'body')).toBe('rgb(255, 255, 255)');
    expect(await p.evaluate(() => getComputedStyle(document.body).backgroundImage)).toBe('none');
    expect(await p.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^Onest/);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await p.locator('.top .pill').isVisible()).toBe(true);
    expect(contrast(await p.locator('main > h1').evaluate((e) => getComputedStyle(e).color), 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(4.5);
    expect(await p.locator('.top').evaluate((e) => getComputedStyle(e).color)).toBe('rgb(7, 26, 51)');
    expect(errors).toEqual([]);
  });

  it('phone width: one column, form reachable before the example, nothing sideways', async () => {
    const { p } = await open(390);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const f = (await p.locator('.authform').boundingBox())!, e = (await p.locator('.auth-ex').boundingBox())!;
    expect(f.y).toBeLessThan(e.y);
    expect(f.width).toBeGreaterThan(300);
    await p.locator('.auth-btn').scrollIntoViewIfNeeded();
    expect(await p.locator('.auth-btn').isVisible()).toBe(true);
  });
});
