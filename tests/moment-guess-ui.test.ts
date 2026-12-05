import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';

// Moment "guess" (public/moments/guess.js): asked BEFORE the statement is chosen. Only this moment is live; all others are pre-marked as done.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!, path = raw === '/' ? '/index.html' : raw;
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const ok = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
interface Ev { type: string; props: Record<string, unknown> }
const SAMPLE = readFileSync(join(process.cwd(), 'public', 'sample.csv'));
const AUDIT = { currency: 'CHF', stats: { seconds: 1 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: null, how: 'online', hint: null }, { name: 'Equinox', amount: 250, cycle: 'month', lastCharge: '2026-10-12', cancelUrl: null, how: 'in-person', hint: null }] };

interface Opts { live?: boolean; width?: number; eventStatus?: number; eventHangs?: boolean; done?: boolean }
async function openApp(o: Opts = {}): Promise<{ p: Page; events: Ev[]; audits: number[] }> {
  const events: Ev[] = [], audits: number[] = [];
  const ctx = await browser.newContext(o.width ? { viewport: { width: o.width, height: 760 } } : {});
  const p = await ctx.newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession(o.done ? [] : ['guess']) })));
  await p.route('**/api/event', (r) => {
    const ev = JSON.parse(r.request().postData() ?? '{}') as Ev; events.push(ev);
    if (o.eventHangs && ev.type === 'guess') return;                       // never answered
    return r.fulfill(ok(o.eventStatus && ev.type === 'guess' ? { error: 'down' } : { ok: true }, o.eventStatus && ev.type === 'guess' ? o.eventStatus : 200));
  });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.route('**/api/audit', (r) => { audits.push(1); return r.fulfill(ok(AUDIT)); });
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
  await p.locator('.drop').waitFor();
  return { p, events, audits };
}
const types = (events: Ev[]) => events.map((e) => e.type);
const guessEvents = (events: Ev[]) => events.filter((e) => e.type === 'guess');
const dialog = (p: Page) => p.locator('#modal h2', { hasText: 'One guess before your results' });
const finish = async (p: Page) => {                                        // review -> find -> ad -> results
  await p.locator('.pv').waitFor();
  await p.getByRole('button', { name: 'Find my subscriptions' }).click();
  await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
  await p.locator('.row').first().waitFor();
};
const fileOf = (name = 'statement.csv') => ({ name, mimeType: 'text/csv', buffer: SAMPLE });
/** The holder's name, typed for the on-device removal: needed before an own file is read with the box ticked (not for the sample). */
const typeName = (p: Page, name = 'Laura Meier') => p.locator('#f-name').fill(name);

describe('moment guess (before the upload)', () => {
  it('opens before the file chooser, sends the guess, then lets the chooser open; the pairing result follows the read; never asked again', async () => {
    const { p, events, audits } = await openApp();
    let chooser = 0; p.on('filechooser', () => { chooser++; });
    await p.locator('.drop').click();
    await dialog(p).waitFor();
    await p.clock.runFor(500);
    expect(chooser).toBe(0);                                               // the file chooser waits for the guess
    await p.locator('#g-count').fill('3'); await p.locator('#g-total').fill('40,5');
    await p.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => chooser).toBe(1);
    expect(await dialog(p).isVisible()).toBe(false);
    expect(guessEvents(events).map((e) => e.props)).toEqual([{ guess_count: 3, guess_chf: 40.5 }]);
    expect(audits).toHaveLength(0);
    // an own file, read through the on-device review (opt-in)
    await p.locator('#f-anon').check(); await typeName(p);
    await p.locator('#f-file').setInputFiles(fileOf());
    await p.getByText('1 statement added').waitFor();
    await p.getByRole('button', { name: 'Read my statement' }).click();
    expect(await dialog(p).isVisible()).toBe(false);                               // asked once only
    await finish(p);
    await expect.poll(() => events.find((e) => e.type === 'guess_result')?.props).toEqual({ found_count: 2, found_chf: 268.9 });
    expect(types(events).indexOf('guess')).toBeLessThan(types(events).indexOf('guess_result'));
    expect(await p.evaluate(() => localStorage.getItem('sz-guess-ada@example.org'))).toBe('1');
    // a second statement: no new guess and no second comparison
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    expect(await dialog(p).isVisible()).toBe(false);
    await finish(p);
    expect(guessEvents(events)).toHaveLength(1);
    expect(events.filter((e) => e.type === 'guess_result')).toHaveLength(1);
    await p.context().close();
  });

  it('the sample statement is asked first too, and Skip records a skip and sends no comparison', async () => {
    const { p, events, audits } = await openApp();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await dialog(p).waitFor();
    expect(await p.locator('.pv').count()).toBe(0);
    await p.getByRole('button', { name: 'Skip' }).click();
    await finish(p);
    expect(audits).toHaveLength(1);
    expect(guessEvents(events).map((e) => e.props)).toEqual([{ skipped: true }]);
    expect(types(events)).not.toContain('guess_result');
    await p.context().close();
  });

  it('a dropped file and "Read my statement" are held back until the guess is answered', async () => {
    const { p, events } = await openApp();
    await p.evaluate(() => {
      const dt = new DataTransfer(); dt.items.add(new File(['Date,Description,Amount\n'], 'dropped.csv', { type: 'text/csv' }));
      document.querySelector('.drop')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await dialog(p).waitFor();
    expect(await p.getByText('1 statement added').count()).toBe(0);        // not taken yet
    await p.locator('#g-count').fill('0');                                 // zero is a real answer
    await p.keyboard.press('Enter');
    await p.getByText('1 statement added').waitFor();
    expect(guessEvents(events).map((e) => e.props)).toEqual([{ guess_count: 0 }]);
    await p.context().close();
  });

  it('"Read my statement" asks the guess when it was not asked yet (a file added earlier)', async () => {
    const o = await openApp();
    // add a file straight into the input (no click on the drop zone), then press Read
    await o.p.locator('#f-anon').check(); await typeName(o.p);
    await o.p.locator('#f-file').setInputFiles(fileOf());
    await o.p.getByText('1 statement added').waitFor();
    await o.p.getByRole('button', { name: 'Read my statement' }).click();
    await dialog(o.p).waitFor();
    await o.p.locator('#g-total').fill('60'); await o.p.getByRole('button', { name: 'Continue' }).click();
    await o.p.locator('.pv').waitFor();
    expect(guessEvents(o.events).map((e) => e.props)).toEqual([{ guess_chf: 60 }]);
    await o.p.context().close();
  });

  it('is remembered: not asked after a reload, and not for an account whose session says it is done', async () => {
    const { p, events } = await openApp();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#g-count').fill('4'); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.pv').waitFor();
    await p.reload(); await p.locator('.drop').waitFor();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('.pv').waitFor();
    expect(await dialog(p).isVisible()).toBe(false);
    expect(guessEvents(events)).toHaveLength(1);
    await p.context().close();
    const d = await openApp({ done: true });
    await d.p.locator('#f-anon').check(); await d.p.getByRole('link', { name: 'Use a sample statement' }).click();
    await d.p.locator('.pv').waitFor();
    expect(guessEvents(d.events)).toHaveLength(0);
    await d.p.context().close();
  });

  it('closing the upload after a guess keeps the pairing: the next statement that is read is compared once', async () => {
    const { p, events } = await openApp();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#g-count').fill('5'); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Stop, send nothing' }).click();   // the user backs out of the upload
    expect(types(events)).not.toContain('guess_result');
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    expect(await dialog(p).isVisible()).toBe(false);
    await finish(p);
    await expect.poll(() => events.filter((e) => e.type === 'guess_result').map((e) => e.props)).toEqual([{ found_count: 2, found_chf: 268.9, sample: true }]);
    await p.context().close();
  });

  it('rejects bad input with a message, keeps the dialog open and sends nothing; the message clears when the field is edited', async () => {
    const { p, events } = await openApp();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await dialog(p).waitFor();
    const next = p.getByRole('button', { name: 'Continue' });
    for (const [field, value, msg] of [['#g-count', '3.5', 'whole number'], ['#g-count', '-1', 'whole number'], ['#g-count', '1e1', 'whole number'], ['#g-count', 'abc', 'whole number'], ['#g-count', '201', 'between 0 and 200'],
      ['#g-total', '-5', 'amount in CHF'], ['#g-total', '1e2', 'amount in CHF'], ['#g-total', '12.345', 'amount in CHF'], ['#g-total', 'lots', 'amount in CHF'], ['#g-total', '1001', 'between 0 and 1000']] as const) {
      await p.locator('#g-count').fill(field === '#g-total' ? '2' : ''); await p.locator('#g-total').fill('');
      await p.locator(field).fill(value); await next.click();
      expect(await p.locator('#g-err').innerText(), `${field} ${value}`).toContain(msg);
      expect(await p.locator(field).getAttribute('aria-invalid')).toBe('true');
      expect(await dialog(p).isVisible()).toBe(true);
    }
    await p.locator('#g-total').fill('5'); expect(await p.locator('#g-err').innerText()).toBe('');
    expect(guessEvents(events)).toHaveLength(0);
    await p.context().close();
  });

  it('accepts the edges and common spellings: 200 and 1000, "1\'000.50" style separators, a comma, only one of the two fields', async () => {
    const { p, events } = await openApp();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#g-count').fill(' 200 '); await p.locator('#g-total').fill("1'000");
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.pv').waitFor();
    expect(guessEvents(events).map((e) => e.props)).toEqual([{ guess_count: 200, guess_chf: 1000 }]);
    await p.context().close();
    const q = await openApp();
    await q.p.locator('#f-anon').check(); await q.p.getByRole('link', { name: 'Use a sample statement' }).click();
    await q.p.locator('#g-total').fill('59,90'); await q.p.getByRole('button', { name: 'Continue' }).click();
    await q.p.locator('.pv').waitFor();
    expect(guessEvents(q.events).map((e) => e.props)).toEqual([{ guess_chf: 59.9 }]);
    await q.p.context().close();
  });

  it('Continue with both fields empty is a skip', async () => {
    const { p, events } = await openApp();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.pv').waitFor();
    expect(guessEvents(events).map((e) => e.props)).toEqual([{ skipped: true }]);
    await p.context().close();
  });

  it('works from the keyboard: Enter on the drop zone, focus in the first field, Enter sends, Escape skips, nothing hangs', async () => {
    const { p, events } = await openApp();
    await p.locator('.drop').focus(); await p.keyboard.press('Enter');
    await dialog(p).waitFor();
    expect(await p.evaluate(() => document.activeElement && document.activeElement.id)).toBe('g-count');
    await p.keyboard.type('7'); await p.keyboard.press('Tab'); await p.keyboard.type('80'); await p.keyboard.press('Enter');
    await expect.poll(() => guessEvents(events).map((e) => e.props)).toEqual([{ guess_count: 7, guess_chf: 80 }]);
    await expect.poll(() => dialog(p).isVisible()).toBe(false);
    await p.context().close();
    const e2 = await openApp();
    await e2.p.locator('#f-anon').check(); await e2.p.getByRole('link', { name: 'Use a sample statement' }).click();
    await e2.p.locator('#g-count').waitFor();
    await e2.p.mouse.click(5, 5);                                          // a click outside does nothing
    expect(await dialog(e2.p).isVisible()).toBe(true);
    await e2.p.keyboard.press('Escape');
    await e2.p.locator('.pv').waitFor();
    expect(guessEvents(e2.events).map((e) => e.props)).toEqual([{ skipped: true }]);
    await e2.p.context().close();
  });

  it('a double click on Continue sends one guess', async () => {
    const { p, events } = await openApp();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#g-count').fill('3');
    await p.getByRole('button', { name: 'Continue' }).dblclick();
    await p.locator('.pv').waitFor();
    expect(guessEvents(events)).toHaveLength(1);
    await p.context().close();
  });

  it('a failing or hanging network never blocks the upload; the answer is still remembered on this device', async () => {
    const f = await openApp({ eventStatus: 500 });
    await f.p.locator('#f-anon').check(); await f.p.getByRole('link', { name: 'Use a sample statement' }).click();
    await f.p.locator('#g-count').fill('3'); await f.p.getByRole('button', { name: 'Continue' }).click();
    await f.p.locator('.pv').waitFor();
    expect(await f.p.evaluate(() => localStorage.getItem('sz-guess-ada@example.org'))).toBe('1');
    await f.p.context().close();
    const hg = await openApp({ eventHangs: true });
    await hg.p.locator('#f-anon').check(); await hg.p.getByRole('link', { name: 'Use a sample statement' }).click();
    await hg.p.locator('#g-count').fill('3'); await hg.p.getByRole('button', { name: 'Continue' }).click();
    await hg.p.clock.runFor(3500);                                         // the wait for the server is bounded
    await hg.p.locator('.pv').waitFor();
    await hg.p.context().close();
  });

  it('fits a 390px phone: no horizontal scroll, both buttons and fields reachable and tappable', async () => {
    const { p } = await openApp({ width: 390 });
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await dialog(p).waitFor();
    const box = await p.locator('#modal').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const sel of ['#g-count', '#g-total']) { const b = (await p.locator(sel).boundingBox())!; expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(390); expect(b.height).toBeGreaterThanOrEqual(38); }
    for (const name of ['Continue', 'Skip']) { const b = (await p.getByRole('button', { name }).boundingBox())!; expect(b.x + b.width).toBeLessThanOrEqual(390); expect(b.height).toBeGreaterThanOrEqual(40); }
    await p.locator('#g-count').fill('3'); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.pv').waitFor();
    await p.context().close();
  });
});
