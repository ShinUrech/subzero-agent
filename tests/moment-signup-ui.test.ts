import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';
import { gotoStep, lastStep } from './helpers/steps.js';

// Moment "signup" (public/moments/signup.js): the real file and the real question wording, everything else in the page mocked.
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
interface Opts { done?: string[]; loggedIn?: boolean; eventStatus?: number; width?: number; height?: number }
/** The app with only the signup moment live (unless done says otherwise); every network call answered by us. */
async function openApp(o: Opts = {}): Promise<{ p: Page; events: Ev[] }> {
  const events: Ev[] = [];
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1280, height: o.height ?? 800 } });
  const p = await ctx.newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession(['signup']), ...(o.done ? { done: o.done } : {}) })));
  await p.route('**/api/event', (r) => { events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true }, o.eventStatus ?? 200)); });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.goto(base);
  if (o.loggedIn) { await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload(); }
  return { p, events };
}
const signUp = async (p: Page) => {
  await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse battery'); await p.locator('#a-consent').check();
  await p.getByRole('button', { name: 'Create account' }).click();
};
const signups = (events: Ev[]) => events.filter((e) => e.type === 'm_signup').map((e) => e.props);
const opened = (p: Page) => p.locator('#modal h2', { hasText: 'About you' }).waitFor();
const closed = (p: Page) => p.locator('#veil').waitFor({ state: 'hidden' });

describe('moment signup', () => {
  it('opens right after the account exists, with the seven questions; answers become the m_signup props; remembered after a reload', async () => {
    const { p, events } = await openApp();
    await signUp(p);
    await opened(p);
    expect(await p.locator('#modal .mm [data-q]').evaluateAll((l) => l.map((e) => e.getAttribute('data-q')))).toEqual(['occupation', 'age', 'country', 'banks', 'tracking', 'unwanted_charge', 'comfort_pre']);
    expect(await p.getByText('Every question is optional.').count()).toBe(1);
    expect(await p.locator('#modal .mm-stepno').textContent()).toBe('1 of 3');           // three steps: occupation, age, country | banks, tracking | unwanted_charge, comfort_pre
    await p.getByLabel('PhD or researcher').check(); await p.getByLabel('25 to 34').check(); await p.getByLabel('Switzerland', { exact: true }).check();
    await p.getByRole('button', { name: 'Next' }).click();
    expect(await p.locator('#modal .mm-stepno').textContent()).toBe('2 of 3');
    await p.getByRole('button', { name: 'Back' }).click(); expect(await p.getByLabel('25 to 34').isChecked()).toBe(true);   // answers are kept going back
    await p.getByRole('button', { name: 'Next' }).click();
    await p.getByLabel('UBS', { exact: true }).check(); await p.getByLabel('Wise').check();
    await p.getByLabel('Spreadsheet or notes').check(); await p.getByLabel('Calendar reminders').check();
    await p.getByRole('button', { name: 'Next' }).click();
    expect(await p.locator('#modal .mm-stepno').textContent()).toBe('3 of 3');
    // the pilot's warm-up question (Dec 2026): a 1..5 comfort scale with words, before anything of Subzero is seen
    await p.locator('[data-q="comfort_pre"]').getByRole('radio', { name: /^2, Uncomfortable/ }).check();
    await p.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => signups(events)).toEqual([{ occupation: 'phd', age: '25_34', country: 'ch', banks: 'ubs, wise', tracking: 'sheet, calendar', comfort_pre: 2 }]);
    await closed(p);
    await p.reload();                                                    // the session mock still says "not done": the local mirror remembers
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(signups(events)).toHaveLength(1);
    await p.context().close();
  });

  it('a partial answer sends only what was answered; clicking a chosen option again clears it', async () => {
    const { p, events } = await openApp();
    await signUp(p); await opened(p);
    await p.getByLabel('Student (Bachelor or Master)').check();
    await p.getByLabel('Under 18').check(); await p.getByLabel('Under 18').click();   // chosen, then cleared
    await lastStep(p); await p.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => signups(events)).toEqual([{ occupation: 'student' }]);
    await p.context().close();
  });

  it('the option ids and the lists stay inside what the server keeps (<=200 chars), "I don\'t" is exclusive', async () => {
    const { p, events } = await openApp();
    await signUp(p); await opened(p); await gotoStep(p, 2);
    for (const b of ['UBS', 'PostFinance', 'Raiffeisen', 'ZKB or another cantonal bank', 'Revolut', 'Neon, Yuh, Zak or another Swiss app bank', 'Wise', 'A bank outside Switzerland', 'Other']) await p.locator('[data-q=banks]').getByLabel(b, { exact: true }).check();
    await p.getByLabel('Spreadsheet or notes').check(); await p.getByLabel('A budgeting or subscription app').check();
    await p.getByLabel("I don't", { exact: true }).check();                // exclusive: the other two are dropped
    expect(await p.locator('[data-q=tracking] input:checked').count()).toBe(1);
    await lastStep(p); await p.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => signups(events).length).toBe(1);
    const props = signups(events)[0]!;
    expect(props.banks).toBe('ubs, postfinance, raiffeisen, cantonal, revolut, neobank_ch, wise, foreign, other');
    expect((props.banks as string).length).toBeLessThanOrEqual(200);
    expect(props.tracking).toBe('none');
    expect(Object.keys(props).length).toBeLessThanOrEqual(12);
    await p.context().close();
  });

  it('Skip, Escape and an empty Continue are all one recorded skip; a click outside does nothing', async () => {
    for (const how of ['skip', 'escape', 'empty']) {
      const { p, events } = await openApp();
      await signUp(p); await opened(p);
      if (how === 'skip') await p.getByRole('button', { name: 'Skip' }).click();
      else if (how === 'escape') { await p.mouse.click(5, 5); expect(await p.locator('#modal h2', { hasText: 'About you' }).isVisible()).toBe(true); await p.keyboard.press('Escape'); }
      else { await lastStep(p); await p.getByRole('button', { name: 'Continue' }).click(); }
      await closed(p);
      expect(signups(events)).toEqual([{ skipped: true }]);
      await p.reload();
      await p.getByRole('button', { name: 'Read my statement' }).waitFor();
      expect(await p.locator('#veil').isHidden()).toBe(true);
      expect(signups(events)).toHaveLength(1);
      await p.context().close();
    }
  });

  it('appears at the next login for an account that never answered, and never for one that did (server says done)', async () => {
    const a = await openApp({ loggedIn: true });                        // an old account: logged in, not done
    await opened(a.p);
    await a.p.getByRole('button', { name: 'Skip' }).click(); await closed(a.p);
    await a.p.context().close();
    const b = await openApp({ loggedIn: true, done: ['signup'] });      // answered on another device
    await b.p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await b.p.locator('#veil').isHidden()).toBe(true);
    expect(b.events.filter((e) => e.type === 'm_signup')).toEqual([]);
    await b.p.context().close();
  });

  it('a failed send does not trap the user: the screen closes and is not asked again on this device', async () => {
    const { p, events } = await openApp({ eventStatus: 500 });
    await signUp(p); await opened(p);
    await p.getByLabel('Switzerland', { exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Continue' }).click();
    await closed(p);
    expect(signups(events)).toEqual([{ country: 'ch' }]);
    await p.reload();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    await p.context().close();
  });

  it('works with the keyboard alone: focus starts inside, arrows choose, Space ticks, Enter sends', async () => {
    const { p, events } = await openApp();
    await signUp(p); await opened(p);
    expect(await p.evaluate(() => !!document.activeElement?.closest('#modal'))).toBe(true);
    await p.locator('[data-q=occupation] input').first().focus();
    await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown');   // student -> phd -> employed_ft
    await p.getByRole('button', { name: 'Next' }).focus(); await p.keyboard.press('Enter');   // Enter on Next: step 2, focus lands on the step
    expect(await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Step 2 of 3');
    await p.locator('[data-q=banks] input').first().focus();
    await p.keyboard.press('Space');                                            // ubs
    await p.keyboard.press('Tab'); await p.keyboard.press('Space');             // postfinance
    await p.keyboard.press('Enter');                                            // Next: step 3 (last unwanted charge, comfort before)
    expect(await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Step 3 of 3');
    await p.getByRole('button', { name: 'Continue' }).focus(); await p.keyboard.press('Enter');
    await expect.poll(() => signups(events)).toEqual([{ occupation: 'employed_ft', banks: 'ubs, postfinance' }]);
    await p.context().close();
  });

  it('fits a 390px phone: no sideways scrolling, and Next and Skip stay reachable', async () => {
    const { p, events } = await openApp({ width: 390, height: 700 });
    await signUp(p); await opened(p);
    const m = await p.evaluate(() => {
      const modal = document.querySelector('#modal .modal') as HTMLElement | null || document.querySelector('#modal') as HTMLElement;
      const r = modal.getBoundingClientRect();
      return { docOver: document.documentElement.scrollWidth - innerWidth, modalOver: modal.scrollWidth - modal.clientWidth, left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
    });
    expect(m.docOver).toBeLessThanOrEqual(0); expect(m.modalOver).toBeLessThanOrEqual(0);
    expect(m.left).toBeGreaterThanOrEqual(0); expect(m.right).toBeLessThanOrEqual(m.vw); expect(m.bottom).toBeLessThanOrEqual(m.vh);
    // the buttons are on screen without scrolling the dialog, and every option stays inside the dialog width
    for (const name of ['Next', 'Skip']) {
      const b = await p.getByRole('button', { name }).boundingBox();
      expect(b && b.y >= 0 && b.y + b.height <= 700 && b.x >= 0 && b.x + b.width <= 390).toBe(true);
      expect(b!.height).toBeGreaterThanOrEqual(40);                             // a thumb-sized target
    }
    const wide = await p.locator('#modal .mm-opt span').evaluateAll((l) => l.filter((e) => e.getBoundingClientRect().right > innerWidth).length);
    expect(wide).toBe(0);
    await gotoStep(p, 2);
    await p.getByLabel('Revolut').scrollIntoViewIfNeeded(); await p.getByLabel('Revolut').check();
    await lastStep(p);
    await p.getByRole('button', { name: 'Continue' }).click();                      // still clickable after scrolling inside the dialog
    await expect.poll(() => signups(events)).toEqual([{ banks: 'revolut' }]);
    await p.context().close();
  });
});
