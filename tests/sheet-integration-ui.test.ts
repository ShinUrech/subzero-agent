import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { preMarkPreview } from './helpers/moments.js';

/**
 * The bottom sheet (public/sheet.js, public/sheet-motion.css) as the product uses it, through /preview and WITHOUT the instant flag the other page tests get
 * (tests/setup-ui-timeouts.ts skips both sheet test files): real motion, a phone at 390x844. The sheet itself is covered by tests/sheet-ui.test.ts.
 */
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    let path = (rq.url ?? '/').split('?')[0]!;
    if (path === '/') path = '/index.html'; else if (!extname(path)) path += '.html';   // Vercel "cleanUrls"
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const W = 390, H = 844;
async function open(path: string, live: string[]): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, reducedMotion: 'no-preference' });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await preMarkPreview(p, live);
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
  await p.goto(base + path);
  return { p, errors };
}
async function login(p: Page) {
  await p.getByRole('button', { name: 'Fill it in' }).click();
  await p.getByRole('button', { name: 'Log in' }).click();
}
/** Log in, upload the fake statement and read it (the free-tier ad is skipped): ends on the dashboard, no sheet open. */
async function toDashboard(p: Page) {
  await login(p);
  await p.locator('.drop').waitFor();
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#dl-fake').click()]);
  const file = join(tmpdir(), `sheet-int-${Date.now()}.csv`);
  await dl.saveAs(file);
  await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles(file);
  await p.getByRole('button', { name: 'Read my statement' }).click();
  await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
  await p.locator('.row').first().waitFor();
}

const veil = (p: Page) => p.locator('#veil');
const modal = (p: Page) => p.locator('#modal');
/** The sheet is open and has stopped moving: its bottom edge rests on the preview bar, which is on the bottom edge of the screen. */
async function settled(p: Page) {
  await veil(p).waitFor({ state: 'visible' });
  await p.waitForFunction((h) => { const r = document.getElementById('modal')!.getBoundingClientRect(), bar = parseFloat(document.documentElement.style.getPropertyValue('--bar-h')) || 0; return Math.abs(r.bottom - (h - bar)) < 1 && getComputedStyle(document.getElementById('modal')!).opacity === '1' && !document.getAnimations().some((a) => a.playState === 'running'); }, H);
}
const box = async (p: Page) => (await modal(p).boundingBox())!;
const inertMain = (p: Page) => p.evaluate(() => (document.querySelector('main') as HTMLElement).inert);
/** A mouse drag from the sheet's handle straight down by `dy`, in steps, then let go. */
async function dragDown(p: Page, dy: number) {
  const g = (await p.locator('#modal .sz-grab').boundingBox())!, x = g.x + g.width / 2, y = g.y + g.height / 2;
  await p.mouse.move(x, y); await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(x, y + dy * i / 12);
  await p.mouse.up();
}

describe('the bottom sheet in the product, with real motion (390x844)', () => {
  it('a moment opens as a bottom sheet, locked: no handle drag, Escape is the moment\'s own skip', async () => {
    const { p, errors } = await open('/preview', ['signup']);
    await login(p);
    await modal(p).getByRole('heading', { name: 'About you' }).waitFor();
    await settled(p);
    const b = await box(p);
    expect(b.x).toBeLessThan(1); expect(b.width).toBeGreaterThan(W - 2);      // the full width, resting on the preview bar (nothing of it is hidden under the bar)
    expect(b.y).toBeGreaterThan(0); expect(b.height).toBeLessThan(H);         // not the full height
    expect(await modal(p).getAttribute('data-dismissable')).toBe('false');
    expect(await inertMain(p)).toBe(true);
    expect(await modal(p).getAttribute('role')).toBe('dialog');
    await dragDown(p, 500);                                                   // locked: the drag does nothing
    await p.waitForTimeout(400);
    expect(await veil(p).isVisible()).toBe(true);
    expect(Math.round((await box(p)).y)).toBe(Math.round(b.y));
    await p.keyboard.press('Escape');                                         // the generic form's own Escape: skip
    await veil(p).waitFor({ state: 'hidden' });
    expect(await inertMain(p)).toBe(false);
    expect(errors).toEqual([]);
    await p.context().close();
  });

  it('an unlocked dialog closes with Escape, a click outside and a drag, and focus goes back to the button that opened it', async () => {
    const { p, errors } = await open('/preview', []);
    await toDashboard(p);
    const cancel = p.locator('.row').first().getByRole('button', { name: 'Cancel' });
    const opened = async () => { await cancel.focus(); await cancel.click(); await modal(p).getByRole('heading').first().waitFor(); await settled(p); };
    const backOnCancel = () => p.evaluate(() => document.activeElement?.className === 'act' && document.activeElement.textContent === 'Cancel');

    await opened();
    expect(await modal(p).getAttribute('data-dismissable')).toBe('true');
    expect(await p.locator('#modal .sz-grab').isVisible()).toBe(true);
    expect(await p.evaluate(() => document.activeElement?.closest('#modal') !== null)).toBe(true);   // focus is in the dialog
    await p.keyboard.press('Escape');
    await veil(p).waitFor({ state: 'hidden' });
    expect(await backOnCancel()).toBe(true);
    expect(await inertMain(p)).toBe(false);

    await opened();                                                           // a click on the scrim, above the sheet
    await p.mouse.click(W / 2, 20);
    await veil(p).waitFor({ state: 'hidden' });
    expect(await backOnCancel()).toBe(true);

    await opened();                                                           // a small drag springs back, a long one dismisses
    const y0 = (await box(p)).y;
    await dragDown(p, 40);
    await settled(p);
    expect(Math.abs((await box(p)).y - y0)).toBeLessThan(1);
    expect(await veil(p).isVisible()).toBe(true);
    await dragDown(p, 400);
    await veil(p).waitFor({ state: 'hidden' });
    expect(await backOnCancel()).toBe(true);
    expect(await inertMain(p)).toBe(false);

    await opened();                                                           // its own button closes it too
    await p.getByRole('button', { name: 'No, keep it' }).click();
    await veil(p).waitFor({ state: 'hidden' });
    expect(await backOnCancel()).toBe(true);
    expect(errors).toEqual([]);
    await p.context().close();
  });

  it('the forced final screen cannot be dismissed (Escape, outside, drag), and Log out works', async () => {
    const { p, errors } = await open('/preview?final=forced', ['final']);
    await login(p);
    const gate = modal(p).getByRole('heading', { name: 'Final feedback' });
    await gate.waitFor();
    await settled(p);
    expect(await modal(p).getAttribute('data-dismissable')).toBe('false');
    const y0 = (await box(p)).y;
    await p.keyboard.press('Escape');
    await p.mouse.click(W / 2, 10);                                           // the scrim
    await dragDown(p, 600);
    await p.waitForTimeout(500);
    expect(await gate.isVisible()).toBe(true);
    expect(await veil(p).isVisible()).toBe(true);
    expect(Math.abs((await box(p)).y - y0)).toBeLessThan(1);
    expect(await p.getByRole('button', { name: 'Skip' }).count()).toBe(0);
    for (let i = 0; i < 12; i++) await p.keyboard.press('Tab');               // Tab stays in the dialog
    expect(await p.evaluate(() => document.activeElement?.closest('#modal') !== null)).toBe(true);
    await p.getByRole('button', { name: 'Log out' }).click();
    await veil(p).waitFor({ state: 'hidden' });
    await p.locator('#a-email').waitFor();
    expect(await inertMain(p)).toBe(false);
    expect(errors).toEqual([]);
    await p.context().close();
  });
});
