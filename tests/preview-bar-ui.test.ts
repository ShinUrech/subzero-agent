import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The /preview tool bar is one round, icon-only button at the right edge, collapsed at every width; /preview-checkout has the product header.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    let path = (rq.url ?? '/').split('?')[0]!;
    if (path === '/') path = '/index.html'; else if (!extname(path)) path += '.html';
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const VIEWPORTS = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1440, height: 900 }];
async function open(path: string, vp: { width: number; height: number }): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const p = await ctx.newPage();
  await p.goto(base + path);
  return p;
}

describe('preview tool bar', () => {
  for (const vp of VIEWPORTS) {
    it(`${vp.name}: a collapsed 44px round button at the right edge, the panel opens above it with every tool, Escape and an outside tap close it`, async () => {
      const p = await open('/preview', vp);
      const toggle = p.getByRole('button', { name: 'Preview tools' });
      await toggle.waitFor();
      expect(await toggle.getAttribute('aria-expanded')).toBe('false');
      expect((await toggle.innerText()).trim()).toBe('');                              // icon only
      const box = (await toggle.boundingBox())!;
      expect(Math.round(box.width)).toBe(44); expect(Math.round(box.height)).toBe(44);
      expect(box.x + box.width).toBeGreaterThan(vp.width - 20);                         // right edge
      expect(box.y + box.height).toBeGreaterThan(vp.height - 20);                       // bottom edge
      expect(await p.locator('#pv-panel').isVisible()).toBe(false);                    // nothing covered at first paint
      await toggle.click();
      expect(await toggle.getAttribute('aria-expanded')).toBe('true');
      for (const name of ['Download a fake bank statement', 'Team results page', 'Reset preview']) expect(await p.getByText(name, { exact: true }).last().isVisible()).toBe(true);
      expect(await p.locator('[aria-label="Price group"]').isVisible()).toBe(true);
      expect(await p.evaluate(() => sessionStorage.getItem('sz-preview-bar'))).toBe('1');
      await p.keyboard.press('Tab');
      await p.keyboard.press('Escape');
      expect(await toggle.getAttribute('aria-expanded')).toBe('false');
      await toggle.click();
      await p.mouse.click(40, 40);                                                      // outside the bar
      expect(await toggle.getAttribute('aria-expanded')).toBe('false');
      expect(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    });
  }

  it('the button stays below the dialog scrim', async () => {
    const p = await open('/preview', VIEWPORTS[0]!);
    const z = await p.evaluate(() => [getComputedStyle(document.getElementById('pv-bar')!).zIndex, getComputedStyle(document.getElementById('veil')!).zIndex].map(Number));
    expect(z[0]).toBeLessThan(z[1]!);
  });
});

describe('look "Day" on the preview tools and the stand-in checkout', () => {
  const lum = (c: string) => { const m = c.match(/[\d.]+/g)!.map(Number).slice(0, 3).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0]! + 0.7152 * m[1]! + 0.0722 * m[2]!; };
  const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((u, v) => v - u); return (x! + 0.05) / (y! + 0.05); };
  it('the open panel is a light hairline card, the button a square brand button, and the text on them reads at 4.5:1', async () => {
    const p = await open('/preview', VIEWPORTS[1]!);
    const toggle = p.getByRole('button', { name: 'Preview tools' });
    await toggle.waitFor();
    const st = await toggle.evaluate((e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, fg: c.color, r: parseFloat(c.borderTopLeftRadius) }; });
    expect(st.r).toBeLessThan(8); expect(ratio(st.bg, st.fg)).toBeGreaterThanOrEqual(4.5);
    await toggle.click();
    const pn = await p.locator('#pv-panel').evaluate((e) => { const c = getComputedStyle(e); const l = getComputedStyle(e.querySelector('.pv-link')!); const n = getComputedStyle(e.querySelector('.pv-note')!); return { bg: c.backgroundColor, r: parseFloat(c.borderTopLeftRadius), link: l.color, note: n.color }; });
    expect(pn.bg).toBe('rgb(255, 255, 255)'); expect(pn.r).toBeLessThan(8);
    expect(ratio(pn.bg, pn.link)).toBeGreaterThanOrEqual(4.5); expect(ratio(pn.bg, pn.note)).toBeGreaterThanOrEqual(4.5);
  });
  it('the checkout card is a sharp hairline card without a shadow', async () => {
    const p = await open('/preview-checkout', VIEWPORTS[0]!);
    const c = await p.locator('.panel.checkout').evaluate((e) => { const s = getComputedStyle(e); return { r: parseFloat(s.borderTopLeftRadius), sh: s.boxShadow, bg: s.backgroundColor }; });
    expect(c.r).toBeLessThan(8); expect(c.sh).toBe('none'); expect(c.bg).toBe('rgb(255, 255, 255)');
  });
});

describe('preview checkout page', () => {
  for (const vp of VIEWPORTS) {
    it(`${vp.name}: the product header (snowflake mark, account chip, Preview checkout pill) and a card that is not stuck to the top of an empty page`, async () => {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const p = await ctx.newPage();
      await p.addInitScript(() => localStorage.setItem('sz-preview-v2', JSON.stringify({ current: 'a@b.ch', accounts: { 'a@b.ch': { email: 'a@b.ch', arm: 'p590', adFree: false } } })));
      await p.goto(base + '/preview-checkout');
      expect(await p.locator('header.top .logo .mark svg').isVisible()).toBe(true);
      expect(await p.locator('header.top .acct .acct-chip').innerText()).toBe('A');
      const pill = p.locator('header.top .pill');
      expect(await pill.isVisible()).toBe(true);
      expect(await pill.innerText()).toMatch(/preview checkout/i);
      expect(await p.locator('header.top button, header.top a').count()).toBe(0);      // nothing in the header is a control
      expect(await p.locator('#price').innerText()).toBe('CHF 5.90 per month');
      expect(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      const card = (await p.locator('.panel.checkout').boundingBox())!;
      if (vp.width > 560) expect(card.y).toBeGreaterThan(vp.height * 0.3);              // wide: roughly centred, not a strip at the top
      await p.getByRole('button', { name: 'Pay (test)' }).waitFor();
      await ctx.close();
    });
  }
});
