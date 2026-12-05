import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';
import { gotoStep, lastStep } from './helpers/steps.js';

// Moment "results" (docs/MOMENTS.md): after the AI results appear, mark each found subscription, name the missed ones, l_keep_list; plus the habits card.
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
const SUBS = [
  { name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null },
  { name: 'Spotify', amount: 12.9, cycle: 'month', lastCharge: '2026-10-03', cancelUrl: 'https://www.spotify.com/account', how: 'online', hint: null },
  { name: 'iCloud', amount: 119, cycle: 'year', lastCharge: '2026-06-01', cancelUrl: 'https://www.icloud.com', how: 'online', hint: null },
];
/** The app with every network call answered by us; only the moments in `live` are asked (everything else is done). `session` is merged into the mocked session. */
async function openApp(live: string[] = ['results'], session: Record<string, unknown> = {}, viewport?: { width: number; height: number }, subs: unknown[] = SUBS): Promise<{ p: Page; events: Ev[] }> {
  const events: Ev[] = [];
  const p = await (await browser.newContext(viewport ? { viewport } : {})).newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession(live, session) })));
  await p.route('**/api/event', (r) => { events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.route('**/api/audit', (r) => r.fulfill(ok({ currency: 'CHF', stats: { seconds: 1 }, subs })));
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
  await p.getByRole('button', { name: 'Read my statement' }).waitFor();
  return { p, events };
}
/** Sample statement (sent as it is) -> the ad -> the list (the results dialog opens on top of it when live). */
async function readSample(p: Page) {
  await p.locator('#f-anon').uncheck(); await p.getByRole('link', { name: 'Use a sample statement' }).click();   // sent as it is (box unticked; ticked by default since Dec 2026): no review screen
  await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
  await p.locator('.row').first().waitFor();
}
const dlg = (p: Page) => p.locator('#modal form.rv');
const sub = (p: Page, name: string) => p.getByRole('group', { name: new RegExp('^' + name) });
const of = (events: Ev[], type: string) => events.filter((e) => e.type === type).map((e) => e.props);

describe('moment results', () => {
  it('happy path: verdicts, missed names and l_keep_list become counts and one sub_verdict each; remembered after reload', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await readSample(p);
    await dlg(p).waitFor();
    expect(await p.locator('.row').count()).toBe(3);                       // the list is behind the dialog
    await sub(p, 'Netflix').getByLabel('Right', { exact: true }).check();
    await sub(p, 'Spotify').getByLabel('Wrong', { exact: true }).check();
    await sub(p, 'iCloud').getByLabel('Wrong price').check();
    expect(await p.locator('#modal .mm-stepno').textContent()).toBe('1 of 3');   // the 3 subscriptions, then the missed names and the scale, then the pilot's questions (Dec 2026)
    await gotoStep(p, 2);
    await p.locator('#rv-missed').fill('  Disney+ , HBO Max;\n disney+ ,, ');
    await p.getByRole('radio', { name: /^4, / }).check();
    await lastStep(p);
    expect(await p.locator('[data-q="seq_list"] input').count()).toBe(7);   // the Single Ease Question, 1..7
    await p.locator('[data-q="seq_list"]').getByRole('radio', { name: /^6$/ }).check();
    await p.locator('[data-q="comfort_post"]').getByRole('radio', { name: /^5, Very comfortable/ }).check();
    expect(await p.locator('[data-q="statement_bank"]').count()).toBe(0);   // which bank: own statements only (the sample is made up)
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(events, 'm_results')).toEqual([{ found_count: 3, right_count: 1, wrong_count: 1, price_wrong_count: 1, missed_count: 2, missed: 'Disney+, HBO Max', l_keep_list: 4, seq_list: 6, comfort_post: 5, anon_mode: 'raw', sample: true }]);
    await expect.poll(() => of(events, 'sub_verdict').length).toBe(3);
    expect(of(events, 'sub_verdict')).toEqual(expect.arrayContaining([
      { service: 'Netflix', verdict: 'right', amount_chf: 18.9 }, { service: 'Spotify', verdict: 'wrong', amount_chf: 12.9 }, { service: 'iCloud', verdict: 'wrong_price', amount_chf: 119 }]));
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await p.locator('.row').count()).toBe(3);
    await p.reload();                                                      // the session answer still says "not done": the local mirror remembers
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await readSample(p);
    expect(await dlg(p).count()).toBe(0);
    expect(of(events, 'm_results').length).toBe(1);
    await p.context().close();
  });

  it('only what was answered is sent: a single likert answer still carries the counts; clicking a chosen verdict again clears it', async () => {
    const { p, events } = await openApp();
    await readSample(p); await dlg(p).waitFor();
    const r = sub(p, 'Netflix').getByLabel('Right', { exact: true });
    await r.click(); await r.click();                                      // marked, then cleared
    expect(await r.isChecked()).toBe(false);
    await gotoStep(p, 2);
    await p.getByRole('radio', { name: /^2, / }).check();
    await lastStep(p);
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(events, 'm_results')).toEqual([{ found_count: 3, right_count: 0, wrong_count: 0, price_wrong_count: 0, missed_count: 0, l_keep_list: 2, anon_mode: 'raw', sample: true }]);
    expect(of(events, 'sub_verdict')).toEqual([]);
    await p.context().close();
  });

  it('Skip, Escape and an empty Send are all skips, recorded once, and the list stays usable', async () => {
    for (const how of ['skip', 'escape', 'empty']) {
      const { p, events } = await openApp();
      await readSample(p); await dlg(p).waitFor();
      if (how === 'skip') await p.getByRole('button', { name: 'Skip' }).click();
      else if (how === 'escape') { await p.mouse.click(5, 5); expect(await dlg(p).isVisible()).toBe(true); await p.keyboard.press('Escape'); }   // a click outside does nothing
      else { await lastStep(p); await p.getByRole('button', { name: 'Send' }).click(); }
      await p.locator('#veil').waitFor({ state: 'hidden' });
      await expect.poll(() => of(events, 'm_results')).toEqual([{ skipped: true }]);
      expect(of(events, 'sub_verdict')).toEqual([]);
      await p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();   // the list works as before
      await p.locator('#modal h2', { hasText: 'Cancel Netflix?' }).waitFor();
      await p.context().close();
    }
  });

  it('a session that lists results as done never shows it', async () => {
    const { p, events } = await openApp(['habits']);
    await readSample(p);
    expect(await dlg(p).count()).toBe(0); expect(of(events, 'm_results')).toEqual([]);
    await p.context().close();
  });

  it('bad input: a long missed list is cut at whole names (280 characters, 20 names), text is never read as markup', async () => {
    const { p, events } = await openApp();
    await readSample(p); await dlg(p).waitFor(); await gotoStep(p, 2);
    const names = Array.from({ length: 60 }, (_, i) => 'Service' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26)) + ' long name x');
    await p.locator('#rv-missed').fill(names.join(', ') + ', <img src=x onerror=alert(1)>');
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(events, 'm_results').length).toBe(1);
    const props = of(events, 'm_results')[0]!, missed = props.missed as string;
    expect(missed.length).toBeLessThanOrEqual(280);
    expect(missed.split(', ').length).toBe(props.missed_count);
    expect(props.missed_count as number).toBeLessThanOrEqual(20);
    expect(missed.split(', ').every((n) => names.includes(n))).toBe(true);   // no name cut in the middle
    await p.context().close();
    const b = await openApp();
    await readSample(b.p); await dlg(b.p).waitFor(); await gotoStep(b.p, 2);
    await b.p.locator('#rv-missed').fill('<b>x</b>');
    await lastStep(b.p); await b.p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(b.events, 'm_results')[0]?.missed).toBe('<b>x</b>');   // sent as text
    expect(await b.p.locator('b', { hasText: /^x$/ }).count()).toBe(0);
    await b.p.context().close();
  });

  it('keyboard: Tab and the arrow keys choose verdicts, Space the scale, Escape skips', async () => {
    const { p, events } = await openApp();
    await readSample(p); await dlg(p).waitFor();
    await sub(p, 'Netflix').getByLabel('Right', { exact: true }).focus();
    await p.keyboard.press('Space');
    await p.keyboard.press('ArrowRight');                                  // radios of one subscription share a name
    expect(await sub(p, 'Netflix').getByLabel('Wrong', { exact: true }).isChecked()).toBe(true);
    await p.keyboard.press('Tab');                                         // out of the group: the next subscription
    expect(await sub(p, 'Spotify').getByLabel('Right', { exact: true }).evaluate((e) => e === document.activeElement || (e as HTMLInputElement).name === (document.activeElement as HTMLInputElement).name)).toBe(true);
    await gotoStep(p, 2);
    await p.locator('#rv-missed').focus(); await p.keyboard.type('Gym');
    await p.keyboard.press('Tab');                                         // into the l_keep_list scale
    await p.keyboard.press('Space');
    await p.locator('#modal .mm-stepped .btns button[type=submit]').focus(); await p.keyboard.press('Enter');   // Next: the last step (the pilot's three), by keyboard
    await p.getByRole('button', { name: 'Send' }).focus(); await p.keyboard.press('Enter');
    await expect.poll(() => of(events, 'm_results')[0]).toMatchObject({ found_count: 3, wrong_count: 1, missed: 'Gym', missed_count: 1, l_keep_list: 1 });
    await p.context().close();
  });

  it('a phone: the dialog fits 390px wide and Send is reachable by scrolling', async () => {
    const { p } = await openApp(['results'], {}, { width: 390, height: 700 });
    await readSample(p); await dlg(p).waitFor();
    const m = await p.locator('#modal').evaluate((e) => ({ over: e.scrollWidth > e.clientWidth + 1, right: e.getBoundingClientRect().right }));
    expect(m.over).toBe(false); expect(m.right).toBeLessThanOrEqual(390);
    for (const el of await sub(p, 'Netflix').locator('label').all()) { const b = (await el.boundingBox())!; expect(b.x + b.width).toBeLessThanOrEqual(390); expect(b.height).toBeGreaterThanOrEqual(44); }   // 44px choices in the compact row
    await lastStep(p);
    await p.getByRole('button', { name: 'Send' }).scrollIntoViewIfNeeded();
    expect(await p.getByRole('button', { name: 'Send' }).isVisible()).toBe(true);
    await p.context().close();
  });

  it('the habits card still works inside this moment file: shown under the list, answered once, remembered', async () => {
    const { p, events } = await openApp(['habits']);
    await readSample(p);
    await p.locator('#habits').getByRole('button', { name: 'Answer' }).click();
    await p.locator('#h-sub-0').check(); await p.getByLabel('I never had one').check();
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(events, 'habits')).toEqual([{ unused_count: 1, unused_chf: 18.9, surprise: 'never' }]);
    await p.locator('#habits').waitFor({ state: 'hidden' });
    await p.context().close();
  });

  it('the habits card: "Not now" hides it without recording, Skip records a skip once', async () => {
    const a = await openApp(['habits']);
    await readSample(a.p);
    await a.p.locator('#habits').getByRole('button', { name: 'Not now' }).click();
    await a.p.locator('#habits').waitFor({ state: 'hidden' });
    expect(of(a.events, 'habits')).toEqual([]);
    await a.p.context().close();
    const b = await openApp(['habits']);
    await readSample(b.p);
    await b.p.locator('#habits').getByRole('button', { name: 'Answer' }).click();
    await b.p.locator('#modal').getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => of(b.events, 'habits')).toEqual([{ skipped: true }]);
    await b.p.locator('#habits').waitFor({ state: 'hidden' });
    await b.p.context().close();
  });

  it('hostile or very long subscription names are shown as text and the sent name is clipped to 80 characters', async () => {
    const evil = '<img src=x onerror=window.__x=1>' + 'Z'.repeat(120);
    const { p, events } = await openApp(['results'], {}, { width: 390, height: 700 }, [{ ...SUBS[0], name: evil }, SUBS[1]]);
    await readSample(p); await dlg(p).waitFor();
    expect(await p.evaluate(() => (window as unknown as { __x?: number }).__x)).toBeUndefined();
    expect(await p.locator('#modal').evaluate((e) => e.scrollWidth > e.clientWidth + 1)).toBe(false);
    await p.locator('#modal .rv-row').first().getByLabel('Wrong', { exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(events, 'sub_verdict').length).toBe(1);
    expect((of(events, 'sub_verdict')[0]!.service as string).length).toBe(80);
    await p.context().close();
  });
});
