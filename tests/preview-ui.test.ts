import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The preview pages (public/preview*.html) must work with NO server behind them: only static files, as on a Vercel deployment without any keys.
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

async function open(path = '/preview'): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
  await p.goto(base + path);
  return { p, errors };
}
const TEST = { email: 'test@subzero.demo', pw: 'Subzero-test1' };
/** Log in with the test account, download the fake bank statement, upload it and read it. Ends on the dashboard. */
async function toDashboard(p: Page): Promise<void> {
  await p.getByRole('button', { name: 'Fill it in' }).click();
  await p.getByRole('button', { name: 'Log in' }).click();
  await p.locator('.drop').waitFor();
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#dl-fake').click()]);
  const file = join(tmpdir(), `fake-${Date.now()}.csv`);
  await dl.saveAs(file);
  await p.locator('#f-file').setInputFiles(file);
  await p.getByRole('button', { name: 'Read my statement' }).click();
  await p.locator('.pv').waitFor();                            // the on-device privacy review comes first
  await p.getByRole('button', { name: 'Find my subscriptions' }).click();
  await p.locator('#g-count').fill('4'); await p.locator('#g-total').fill('60');   // the guess before the results
  await p.getByRole('button', { name: 'Show my results' }).click();
  await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
  await p.clock.runFor(2000);
  await p.locator('.row').first().waitFor();
  await p.clock.runFor(1000);                                   // the list is saved half a second after a change
}

describe('preview mode: the whole site, with a test account and a fake bank statement, no backend', () => {
  it('starts at the login screen and shows the test account; sign-up works and refuses a taken email', async () => {
    const { p, errors } = await open();
    await p.locator('#a-email').waitFor();
    expect(await p.locator('#test-acct').innerText()).toContain(TEST.email);
    await p.locator('#a-email').fill(TEST.email); await p.locator('#a-pw').fill('another password'); await p.locator('#a-consent').check();
    await p.getByRole('button', { name: 'Create account' }).click();
    expect(await p.locator('.err').innerText()).toContain('already exists');
    await p.locator('#a-email').fill('ada@example.org');
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.locator('.drop').waitFor();                         // new account lands on the upload screen
    expect(await p.locator('#acct').innerText()).toContain('ada@example.org');
    expect(errors).toEqual([]);
  });

  it('login checks the password; log out returns to the login screen', async () => {
    const { p } = await open();
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.locator('#a-pw').fill('wrong password');
    await p.getByRole('button', { name: 'Log in' }).click();
    expect(await p.locator('.err').innerText()).toContain('Wrong email or password');
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    await p.getByRole('link', { name: 'Log out' }).click();
    await p.locator('#a-email').waitFor();
  });

  it('the fake statement is really read: 8 subscriptions found, rent, insurance, salary and shopping left out', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    expect(await p.locator('.row').count()).toBe(8);
    const list = await p.locator('#list').innerText();
    for (const n of ['Netflix', 'Spotify', 'Disney+', 'Adobe', 'Apple subscriptions', 'Fitness Park', 'Nzz', 'Amazon Prime']) expect(list).toContain(n);
    for (const n of ['RENT', 'Rent', 'Helsana', 'SALARY', 'Coop', 'Migros']) expect(list).not.toContain(n);
    expect(list).not.toContain('false');
    expect(await p.locator('#total').innerText()).toContain('8 subscriptions');
    expect(errors).toEqual([]);
  });

  it('a file that is not a statement shows an error and a bad upload does not crash', async () => {
    const { p } = await open();
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    await p.locator('#f-file').setInputFiles({ name: 'notes.csv', mimeType: 'text/csv', buffer: Buffer.from('hello,world\n1,2\n') });
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.err').waitFor();                           // refused on the device, before the privacy review and before any ad
    expect(await p.locator('.err').innerText()).toContain('Could not find the date');
    expect(await p.locator('.pv').count()).toBe(0);
  });

  it('insights: totals, a chart that follows the range, a tooltip, a table view and what is due soon', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.locator('.ins-svg').waitFor();
    const tiles = await p.locator('.ins-tiles').innerText();
    expect(tiles).toContain('CHF 212.49');                     // per month, same as the header
    expect(tiles).toContain('CHF 2549.88');                    // per year
    expect(await p.locator('.ins-col').count()).toBe(6);
    await p.getByRole('button', { name: '12 months' }).click();
    expect(await p.locator('.ins-col').count()).toBe(12);
    await p.getByRole('button', { name: '3 months' }).click();
    expect(await p.locator('.ins-col').count()).toBe(3);
    await p.locator('.ins-col rect').nth(1).hover();
    expect(await p.locator('.ins-tip').innerText()).toContain('Adobe');
    await p.locator('.ins-table summary').click();
    expect(await p.locator('.ins-table table').innerText()).toContain('Total');
    expect(await p.locator('.ins-up li').count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it('cancel flow and insights: question, ad, checklist, "I cancelled it" lowers the totals and shows the saving', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel' }).click();
    expect(await p.locator('.modal').innerText()).toContain('Do you really want to cancel');
    await p.getByRole('button', { name: "I'll do it myself" }).click();
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
    expect(await p.locator('.modal').innerText()).toContain('Netflix');
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    const tiles = await p.locator('.ins-tiles').innerText();
    expect(tiles).toContain('CHF 196.59');                     // 212.49 - 15.90
    expect(tiles).toContain('Saved by cancelling');
    expect(tiles).toContain('CHF 190.80');                     // 15.90 x 12
    expect(errors).toEqual([]);
  });

  it('adding a subscription by hand works and survives a reload (stored per account)', async () => {
    const { p } = await open();
    await toDashboard(p);
    await p.getByRole('button', { name: '+ Add a subscription' }).click();
    expect(await p.locator('.modal').count()).toBeGreaterThan(0);
    await p.keyboard.press('Escape');
    await p.clock.runFor(1000);                                // the list is saved half a second after a change
    await p.reload();
    await p.locator('.row').first().waitFor();                 // still logged in, list restored
    expect(await p.locator('.row').count()).toBe(8);
  });

  it('the offer inside an ad leads to the fake checkout and back, ad-free, with the questions', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: "I'll do it myself" }).click();
    await p.locator('a.offer').click();
    await p.waitForURL(/\/preview-checkout/);
    expect(await p.locator('#price').innerText()).toMatch(/CHF [2-5]\.[0-9]{2} per month/);
    await p.getByRole('button', { name: 'Pay (test)' }).click();
    await p.waitForURL(/\/preview/);
    await p.clock.runFor(2000);
    await p.getByText('Thank you, ads are off').waitFor();
    await p.locator('#s-bargain').fill('2.5'); await p.locator('#s-dear').fill('6');
    await p.getByRole('button', { name: 'Send' }).click();
    expect(await p.locator('.badge').innerText()).toMatch(/ad-free/i);
    expect(errors).toEqual([]);
  });

  it('leaving the checkout without paying shows the price questions, and nothing stays locked', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: "I'll do it myself" }).click();
    await p.locator('a.offer').click();
    await p.waitForURL(/\/preview-checkout/);
    await p.getByRole('button', { name: 'Back' }).click();
    await p.getByText('No problem').waitFor();
    await p.locator('#s-bargain').fill('2'); await p.locator('#s-dear').fill('4.5');
    await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('.row').first().waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(await p.locator('.badge').count()).toBe(0);         // still on the free tier
    expect(errors).toEqual([]);
  });

  /** Advance the fake clock until a button shows up (the agent works in steps, one second each). */
  const until = async (p: Page, name: string | RegExp) => { for (let i = 0; i < 40; i++) { if (await p.getByRole('button', { name }).count()) return; await p.clock.runFor(1000); } throw new Error('never saw ' + String(name)); };

  it('the agent, free tier: asks first, works, stops before the last click, and cancels only after "Yes"', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();       // the free tier sees an ad while the agent starts
    await until(p, 'Yes, cancel it');
    expect(await p.locator('.modal').innerText()).toContain('stopped on the last page');
    expect(await p.locator('.row', { hasText: 'Netflix' }).innerText()).not.toContain('Cancelled');   // nothing cancelled yet
    await p.getByRole('button', { name: 'Yes, cancel it' }).click();
    await until(p, 'Done');
    expect(await p.locator('.modal').innerText()).toContain('Netflix is cancelled');
    await p.getByRole('button', { name: 'Done' }).click();
    expect(await p.locator('.row', { hasText: 'Netflix' }).innerText()).toContain('Cancelled');
    expect(await p.locator('.ins-tiles').innerText()).toContain('Saved by cancelling');
    expect(errors).toEqual([]);
  });

  it('the agent, any tier: "No, stop" cancels nothing; an ad-free account sees no ad', async () => {
    const { p } = await open();
    await toDashboard(p);
    await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2')!); d.accounts[d.current].adFree = true; localStorage.setItem('sz-preview-v2', JSON.stringify(d)); });
    await p.reload(); await p.locator('.row').first().waitFor();
    await p.locator('.row', { hasText: 'Spotify' }).getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
    expect(await p.locator('#skip-ad').count()).toBe(0);                            // ad-free: no ad
    await until(p, 'No, stop');
    await p.getByRole('button', { name: 'No, stop' }).click();
    expect(await p.locator('.modal').innerText()).toContain('Nothing was cancelled');
    await p.getByRole('button', { name: 'OK' }).click();
    expect(await p.locator('.row', { hasText: 'Spotify' }).innerText()).not.toContain('Cancelled');
  });

  it('the agent: a service that cannot be cancelled online hands over to the human checklist', async () => {
    const { p } = await open();
    await toDashboard(p);
    await p.locator('.row', { hasText: 'Fitness Park' }).getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
    await until(p, 'Show me how');
    expect(await p.locator('.modal').innerText()).toContain('needs a step from you');
    await p.getByRole('button', { name: 'Show me how' }).click();
    expect(await p.locator('.modal').innerText()).toContain('How to cancel');
  });

  it('shows the dummy team results without a server or a code', async () => {
    const { p, errors } = await open('/preview-results');
    await p.getByText('Who clicked "Remove ads", by price').waitFor();
    expect(await p.locator('table').first().innerText()).toContain('2.90');
    await p.getByText('What people guessed before the results').waitFor();
    expect(await p.locator('table').nth(-2).innerText()).toContain('Subzero found');
    await p.getByText('After the results: rarely used').waitFor();
    expect(await p.locator('table').last().innerText()).toContain('Last cancellation took');
    expect(errors).toEqual([]);
  });

  it('asks a guess before the results and three questions after them, once', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    const events = () => p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2')!); return d.accounts[d.current].events as { type: string; props: Record<string, unknown> }[]; });
    await p.getByText('3 quick questions about your subscriptions').waitFor();
    await p.getByRole('button', { name: 'Answer' }).click();
    await p.locator('#h-sub-0').check();                                  // the most expensive one, Adobe, CHF 69.99
    expect(await p.locator('#h-sum').innerText()).toBe('1 ticked, CHF 69.99 per month.');
    await p.getByLabel('1 to 3 months ago').check(); await p.locator('#h-amount').fill('12');
    await p.getByLabel('Under 5 minutes').check();
    await p.getByRole('button', { name: 'Send' }).click();
    expect(await p.locator('#habits').isHidden()).toBe(true);
    const ev = await events();
    expect(ev.find((e) => e.type === 'guess')!.props).toEqual({ guess_count: 4, guess_chf: 60 });
    expect(ev.find((e) => e.type === 'guess_result')!.props).toEqual({ found_count: 8, found_chf: 212.49 });   // people guess 4, the fake statement has 8
    expect(ev.find((e) => e.type === 'habits')!.props).toEqual({ unused_count: 1, unused_chf: 69.99, surprise: 'quarter', surprise_chf: 12, cancel_time: 'lt5m' });
    expect(errors).toEqual([]);
  });

  it('lets the visitor pick the price group once logged in, and reset', async () => {
    const { p } = await open();
    expect(await p.locator('[aria-label="Price group"]').isDisabled()).toBe(true);   // nobody logged in yet
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    await p.locator('[aria-label="Price group"]').selectOption('p590');
    await p.locator('.drop').waitFor();
    expect(await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2')!); return d.accounts[d.current].arm; })).toBe('p590');
    await p.getByRole('button', { name: 'Reset preview' }).click();
    await p.locator('#a-email').waitFor();
  });
});
