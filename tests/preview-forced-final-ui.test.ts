import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gotoStep, lastStep } from './helpers/steps.js';
import { preMarkPreview } from './helpers/moments.js';

// /preview?final=forced makes the final feedback mandatory. The fake checkout leaves /preview and comes back to /preview?checkout=success
// WITHOUT that flag: the forced state must survive the round trip (kept for the tab in sessionStorage), until it is answered.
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

async function open(path: string): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.clock.install();
  await preMarkPreview(p, ['final']);                       // every moment done except the final feedback
  await p.goto(base + path);
  return { p, errors };
}
const gate = (p: Page) => p.locator('#modal h2', { hasText: 'Final feedback' });
async function login(p: Page) {
  await p.getByRole('button', { name: 'Fill it in' }).click();
  await p.getByRole('button', { name: 'Log in' }).click();
}
/** The checkout page, paid, and back at /preview?checkout=success (what the offer does in the preview, minus the offer). */
async function throughCheckout(p: Page) {
  await p.goto(base + '/preview-checkout');
  await p.getByRole('button', { name: 'Pay (test)' }).click();
  await p.waitForURL(/\/preview\?checkout=success/);
}

describe('preview: the forced final feedback survives the fake checkout', () => {
  it('stays mandatory after the checkout redirect, no Skip, and answering it ends it for good', async () => {
    const { p, errors } = await open('/preview?final=forced');
    await login(p);
    await gate(p).waitFor();
    await throughCheckout(p);
    expect(new URL(p.url()).searchParams.get('final')).toBeNull();   // the address no longer says forced
    await gate(p).waitFor();                                         // but the screen is still there
    expect(await p.getByRole('button', { name: 'Skip' }).count()).toBe(0);
    await p.keyboard.press('Escape');
    expect(await gate(p).isVisible()).toBe(true);
    await gotoStep(p, 2);
    await p.locator('#modal [data-q=nps]').getByRole('radio', { name: '9', exact: true }).check();
    await lastStep(p);
    await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#modal h2', { hasText: 'About this test' }).waitFor();   // the debrief, in the same dialog
    await p.locator('#modal').getByRole('button', { name: 'Close' }).click();
    await p.locator('#modal h2', { hasText: 'Thank you, ads are off' }).waitFor();   // then the checkout's thanks (the price questions come after a cancellation, Dec 2026)
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.reload();                                                // answered: not forced again, even though the tab remembers the flag
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(errors).toEqual([]);
    await p.context().close();
  });

  it('Log out still works on the forced screen after the redirect, and the next login is blocked again', async () => {
    const { p } = await open('/preview?final=forced');
    await login(p);
    await gate(p).waitFor();
    await throughCheckout(p);
    await gate(p).waitFor();
    await p.getByRole('button', { name: 'Log out' }).click();
    await p.locator('#a-email').waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    await login(p);
    await gate(p).waitFor();
    await p.context().close();
  });

  it('without ?final=forced the checkout round trip never forces anything; ?final=off turns a remembered flag off', async () => {
    const { p } = await open('/preview');
    await login(p);
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await throughCheckout(p);
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await gate(p).count()).toBe(0);

    await p.goto(base + '/preview?final=forced');
    await gate(p).waitFor();
    await p.goto(base + '/preview?final=off');
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await gate(p).count()).toBe(0);
    await p.context().close();
  });
});
