import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_MOMENTS, momentsSession } from './helpers/moments.js';
import { hasFinalEntry, openFinalEntry } from './helpers/account.js';

// The moments kit (public/moments.js) and its hooks in the app, with test moments registered from the test (the stubs in public/moments/ are empty).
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
/** The experiment page with every network call answered by us. All moments start live (nothing done); session = fields merged into the mocked /api/session answer (done: [...] to pre-mark). */
async function openApp(session: Record<string, unknown> = {}, loggedIn = true): Promise<{ p: Page; events: Ev[] }> {
  const events: Ev[] = [];
  const p = await (await browser.newContext()).newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession(ALL_MOMENTS, session) })));
  await p.route('**/api/event', (r) => { events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.route('**/api/audit', (r) => r.fulfill(ok({ currency: 'CHF', stats: { seconds: 1 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }] })));
  await p.goto(base);
  if (loggedIn) { await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload(); }
  return { p, events };
}
/** Registers a moment from the test, before the account opens. */
const register = (p: Page, id: string, def: Record<string, unknown>) => p.evaluate(([i, d]) => (window as never as { SZMoments: { register(i: string, d: unknown): void } }).SZMoments.register(i as string, d), [id, def] as const);
const run = (p: Page, id: string, ctx: Record<string, unknown> = {}) => p.evaluate(([i, c]) => (window as never as { SZMoments: { run(i: string, c: unknown): Promise<{ status: string }> } }).SZMoments.run(i as string, c), [id, ctx] as const);
/** The start screen (Dec 2026: no account): the consent box and "Test the Subzero MVP". */
const signUp = async (p: Page) => {
  await p.locator('#a-consent').check();
  await p.getByRole('button', { name: 'Test the Subzero MVP' }).click();
};
/** Every moment except the given ones counts as done (the real moments in public/moments/ would otherwise open their own dialogs). */
const REST = (...live: string[]) => ALL_MOMENTS.filter((i) => !live.includes(i));
const SIGNUP = { event: 'm_signup', title: 'About you', intro: 'So we can see who Subzero works for.', questions: ['occupation', 'age', 'banks'] };

describe('moments kit', () => {
  it('a moment opens right after sign-up, builds its props from the answers, and is remembered', async () => {
    const { p, events } = await openApp({}, false);
    await register(p, 'signup', { ...SIGNUP, questions: ['occupation', 'banks', 'l_easy', 'nps', 'price_bargain', 'open_one_thing', 'launch_ok', 'cancel_worry'] });
    await signUp(p);
    await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
    expect(await p.locator('.row').count() + await p.locator('.drop').count()).toBe(1);   // the app is behind the dialog
    await p.getByLabel('Student (Bachelor or Master)').check();
    await p.getByLabel('UBS', { exact: true }).check(); await p.getByLabel('Wise').check();
    await p.getByRole('radio', { name: /^4, Agree$/ }).check(); await p.getByRole('radio', { name: '9', exact: true }).check();
    await p.locator('#mm-n-price_bargain').fill('2,5');
    await p.locator('#mm-t-open_one_thing').fill('  reminders  '); await p.getByLabel('Tell me when Subzero launches.').check();
    await p.getByLabel('It cancels the wrong thing').check(); await p.getByLabel('It gets stuck halfway').check(); await p.getByLabel('It needs my password for that service').check();   // at most 2: the first is dropped
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => events.find((e) => e.type === 'm_signup')?.props).toEqual({ occupation: 'student', banks: 'ubs, wise', l_easy: 4, nps: 9, price_bargain: 2.5, open_one_thing: 'reminders', launch_ok: true, cancel_worry: 'stuck, password' });
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.reload();                                                      // the session still says "not done": the local mirror remembers
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    await p.context().close();
  });

  it('Skip, Escape and an empty Send are all skips, recorded once; a moment the session lists as done never reappears', async () => {
    for (const how of ['skip', 'escape', 'empty']) {
      const { p, events } = await openApp({}, false);
      await register(p, 'signup', SIGNUP);
      await signUp(p);
      await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
      if (how === 'skip') await p.getByRole('button', { name: 'Skip' }).click();
      else if (how === 'escape') { await p.mouse.click(5, 5); await p.keyboard.press('Escape'); }   // a click outside does nothing
      else await p.getByRole('button', { name: 'Send' }).click();
      await p.locator('#veil').waitFor({ state: 'hidden' });
      expect(events.filter((e) => e.type === 'm_signup').map((e) => e.props)).toEqual([{ skipped: true }]);
      await p.context().close();
    }
    const { p, events } = await openApp({ done: ['signup'] }, false);
    await register(p, 'signup', SIGNUP);
    await signUp(p);
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true); expect(events.filter((e) => e.type !== 'visit')).toEqual([]);   // done on the server (another device): never asked again (visit: where they came from, Dec 2026)
    await p.context().close();
  });

  it('run() and mount() always settle: nothing registered, no questions, questions that cannot load, a moment that throws, a host that goes away', async () => {
    const { p } = await openApp({ done: REST('price', 'cancel', 'results', 'privacy') });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.route('**/study-questions.json', (r) => r.abort());            // the questions cannot be loaded (yet)
    await register(p, 'price', { event: 'm_price', questions: ['nps'] });
    expect(await run(p, 'price')).toEqual({ status: 'unavailable' });
    await p.unroute('**/study-questions.json');
    await register(p, 'signup', { questions: [] });                        // the empty stubs of the repo
    await register(p, 'cancel', { event: 'm_cancel', questions: ['no_such_question'] });
    await p.evaluate(() => (window as never as { SZMoments: { register(i: string, d: unknown): void } }).SZMoments.register('results', { run: () => { throw new Error('boom'); } }));
    expect(await run(p, 'nothing_here')).toEqual({ status: 'unavailable' });
    expect(await run(p, 'signup')).toEqual({ status: 'unavailable' });
    expect(await run(p, 'cancel')).toEqual({ status: 'unavailable' });
    expect(await run(p, 'results')).toMatchObject({ status: 'unavailable' });
    expect(await p.locator('#veil').isHidden()).toBe(true);
    await register(p, 'privacy', { event: 'm_privacy', questions: ['l_priv_trust'] });
    await p.evaluate(() => {
      const w = window as never as { SZMoments: { mount(i: string, h: Element): Promise<{ status: string }> }; __pending: Promise<{ status: string }> };
      const host = document.createElement('div'); host.id = 'tmp-host'; document.body.append(host);
      w.__pending = w.SZMoments.mount('privacy', host);
    });
    await p.locator('#tmp-host .mm-strip').waitFor();
    const dismissed = await p.evaluate(() => { document.getElementById('tmp-host')!.remove(); return (window as never as { __pending: Promise<{ status: string }> }).__pending; });
    expect(dismissed.status).toBe('dismissed');
    await p.context().close();
  });

  it('the privacy strip is part of the review screen, follows the account\'s screen (review or summary) and can be answered or ignored', async () => {
    for (const variant of ['review', 'summary']) {
      const { p, events } = await openApp({ variant, done: REST('privacy') });
      await p.evaluate(() => (window as never as { SZMoments: { register(i: string, d: unknown): void } }).SZMoments.register('privacy', { event: 'm_privacy', title: 'Right now', questions: ['l_priv_understand', 'l_priv_trust', 'l_priv_see'], extra: (c: { variant: string }) => ({ variant: c.variant }) }));
      await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
      await p.locator('.pv #pv-feedback .mm-strip').waitFor();
      expect(await p.locator('.pv-exact').count()).toBe(variant === 'review' ? 1 : 0);   // "Show exactly what will be sent": the review screen only
      await p.locator('#pv-feedback').getByRole('radio', { name: /^5, / }).first().check();
      await p.locator('#pv-feedback').getByRole('button', { name: 'Send' }).click();
      await expect.poll(() => events.find((e) => e.type === 'm_privacy')?.props).toEqual({ l_priv_understand: 5, variant });
      await p.locator('#pv-feedback .mm-thanks').waitFor();
      await p.getByRole('button', { name: 'Find my subscriptions' }).click();   // the screen works as before
      await p.locator('.adframe').waitFor();
      await p.context().close();
    }
    const { p, events } = await openApp({ done: REST('privacy') });              // ignoring the strip: nothing recorded, still asked next time
    await p.evaluate((d) => { (window as never as { SZMoments: { register(i: string, d: unknown): void } }).SZMoments.register('privacy', d); }, { event: 'm_privacy', questions: ['l_priv_trust'] });
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#pv-feedback .mm-strip').waitFor();
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await p.locator('.adframe').waitFor();
    expect(events.filter((e) => e.type === 'm_privacy')).toEqual([]);
    await p.context().close();
  });

  it('the hooks: signup first, results after the list, price after an ad was continued, cancel after the checklist', async () => {
    const { p } = await openApp({ done: REST() });
    await p.addInitScript(() => {          // log every run() the app makes, from the first one
      let k: { run: (i: string, c?: { decision?: string; outcome?: string }) => Promise<unknown> };
      const w = window as never as { __runs: string[]; SZMoments: typeof k };
      w.__runs = [];
      Object.defineProperty(window, 'SZMoments', { configurable: true, get: () => k, set: (v: typeof k) => { k = v; const o = v.run; v.run = (i: string, c?: { decision?: string; outcome?: string }) => { w.__runs.push(i + (c && (c.decision || c.outcome) ? ':' + (c.decision || c.outcome) : '')); return o(i, c); }; } });
    });
    await p.reload(); await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    await p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: 'Yes, show me how' }).click();
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    await expect.poll(() => p.evaluate(() => (window as never as { __runs: string[] }).__runs)).toEqual(['signup', 'guess', 'sample', 'results', 'cancel:cancelled', 'habits', 'price:ad_continue', 'final', 'contact']);   // Dec 2026: sample; after the cancellation habits, price (the offer's decision kept), the final feedback offered once
    await p.context().close();
  });

  it('the final feedback: a dashboard card for early answers (closing it is not an answer), and a blocking screen when mandatory, where Leave always works', async () => {
    const FINAL = { event: 'm_final', title: 'Final feedback', questions: ['l_easy', 'nps'], recordSkip: false };
    const { p, events } = await openApp({ done: REST('final') }, false);
    await register(p, 'final', FINAL);
    await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', currency: 'CHF', lastCharge: '2026-10-14', sample: false }] })));   // the card is on the dashboard
    await signUp(p);
    await p.locator('.row').first().waitFor();
    await openFinalEntry(p);
    await p.locator('#modal h2', { hasText: 'Final feedback' }).waitFor();
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(events.filter((e) => e.type === 'm_final')).toEqual([]);        // closed, not answered
    await openFinalEntry(p);
    await p.getByRole('radio', { name: '8', exact: true }).check(); await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => events.find((e) => e.type === 'm_final')?.props).toEqual({ nps: 8 });
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await hasFinalEntry(p)).toBe(false);   // answered: the entry is gone
    await p.context().close();

    const gate = await openApp({ finalRequired: true, done: REST('final') }, false);
    await register(gate.p, 'final', FINAL);
    await signUp(gate.p);
    await gate.p.locator('#modal h2', { hasText: 'Final feedback' }).waitFor();
    expect(await gate.p.getByRole('button', { name: 'Skip' }).count()).toBe(0);   // mandatory: no skip
    await gate.p.keyboard.press('Escape'); await gate.p.mouse.click(5, 5);
    expect(await gate.p.locator('#modal h2', { hasText: 'Final feedback' }).isVisible()).toBe(true);
    await gate.p.getByRole('button', { name: 'Leave' }).click();           // leaving is always possible: back to the start screen
    await gate.p.locator('#a-consent').waitFor();
    expect(await gate.p.locator('#veil').isHidden()).toBe(true);
    await gate.p.context().close();
  });
});
