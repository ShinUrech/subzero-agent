import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';

// Moment "privacy": the feedback strip on the privacy review screen (public/moments/privacy.js, hook in public/privacy.js and app.js reviewPrivacy).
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
interface Opts { session?: Record<string, unknown>; eventStatus?: number; width?: number; storage?: string }
/** The app, logged in, with only the privacy moment live (everything else is done) and every network call answered by us. */
async function openApp(o: Opts = {}): Promise<{ p: Page; events: Ev[] }> {
  const events: Ev[] = [];
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1100, height: 800 } });
  const p = await ctx.newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession(['privacy'], o.session ?? {}) })));
  await p.route('**/api/event', (r) => { events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true }, o.eventStatus ?? 200)); });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.route('**/api/audit', (r) => r.fulfill(ok({ currency: 'CHF', stats: { seconds: 1 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }] })));
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1'));
  await p.reload();
  await p.getByRole('button', { name: 'Read my statement' }).waitFor();
  return { p, events };
}
const review = async (p: Page) => { await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click(); await p.locator('.pv').waitFor(); };
const strip = (p: Page) => p.locator('.pv #pv-feedback');
const mp = (events: Ev[]) => events.filter((e) => e.type === 'm_privacy').map((e) => e.props);

describe('moment privacy: the strip on the review screen', () => {
  it('both screens carry the strip, it is part of the screen (not a step), and an answer is sent with the account\'s screen', async () => {
    for (const variant of ['review', 'summary'] as const) {
      const { p, events } = await openApp({ session: { variant } });
      await review(p);
      await strip(p).locator('.mm-strip').waitFor();
      expect(await p.locator('.pv').getAttribute('data-variant')).toBe(variant);                  // the screen shown is the account's screen
      expect(await p.locator('.pv-list').count()).toBe(variant === 'review' ? 1 : 0);
      expect(await p.locator('.pv-exact').count()).toBe(variant === 'review' ? 1 : 0);
      expect(await p.locator('#modal .pv + .btns, #modal .btns').last().getByRole('button', { name: 'Find my subscriptions' }).isEnabled()).toBe(true);   // not blocked
      expect(await strip(p).getByRole('radio').count()).toBe(15);                                // three questions of five
      expect(await strip(p).locator('fieldset').evaluateAll((f) => f.map((x) => x.getAttribute('data-q')))).toEqual(['l_priv_understand', 'l_priv_trust', 'l_priv_see']);
      expect(await p.locator('#modal h2').first().textContent()).toBe('Only the cleaned list of recurring payments shown or summarised here is sent');   // still the same screen: no extra step
      await strip(p).locator('[data-q=l_priv_understand]').getByRole('radio', { name: /^5, / }).check();
      await strip(p).locator('[data-q=l_priv_trust]').getByRole('radio', { name: /^2, / }).check();
      await strip(p).getByRole('button', { name: 'Send feedback' }).click();
      await expect.poll(() => mp(events)).toEqual([{ l_priv_understand: 5, l_priv_trust: 2, variant, anon_mode: 'clean' }]);   // l_priv_see left out: unanswered
      await strip(p).locator('.mm-thanks').waitFor();
      await p.getByRole('button', { name: 'Find my subscriptions' }).click();                    // the screen works as before
      await p.locator('.adframe').waitFor();
      expect(events.filter((e) => e.type === 'privacy_review').map((e) => e.props.sample)).toEqual([true]);
      await p.context().close();
    }
  });

  it('Skip and an empty Send are skips with the screen, recorded once and remembered; answering twice is impossible', async () => {
    for (const how of ['skip', 'empty']) {
      const { p, events } = await openApp({ session: { variant: 'summary' } });
      await review(p);
      await strip(p).locator('.mm-strip').waitFor();
      await strip(p).getByRole('button', { name: how === 'skip' ? 'Skip' : 'Send feedback' }).click();
      await strip(p).locator('.mm-thanks').waitFor();
      expect(mp(events)).toEqual([{ skipped: true, variant: 'summary', anon_mode: 'clean' }]);
      expect(await strip(p).getByRole('button').count()).toBe(0);                                // the strip is gone: no second answer
      await p.context().close();
    }
  });

  it('is remembered: not shown again after a reload (the mirror), nor when the session lists it as done (other device)', async () => {
    const { p, events } = await openApp();
    await review(p);
    await strip(p).getByRole('radio', { name: /^4, / }).first().check();
    await strip(p).getByRole('button', { name: 'Send feedback' }).click();
    await strip(p).locator('.mm-thanks').waitFor();
    await p.reload();                                                                           // the mocked session still says not done: the local mirror remembers
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await review(p);
    await p.getByRole('button', { name: 'Find my subscriptions' }).waitFor();
    expect(await p.locator('#pv-feedback .mm-strip').count()).toBe(0);
    expect(await p.locator('#pv-feedback').isVisible()).toBe(false);                             // an empty host takes no room
    expect(mp(events).length).toBe(1);
    await p.context().close();

    const other = await openApp({ session: { done: ['signup', 'guess', 'privacy'] } });
    await review(other.p);
    await other.p.getByRole('button', { name: 'Find my subscriptions' }).waitFor();
    expect(await other.p.locator('#pv-feedback .mm-strip').count()).toBe(0);
    expect(mp(other.events)).toEqual([]);
    await other.p.context().close();
  });

  it('ignoring it (continue, or stop) records nothing and it comes back on the next review', async () => {
    const { p, events } = await openApp();
    await review(p);
    await strip(p).locator('.mm-strip').waitFor();
    await p.getByRole('radio', { name: /^3, / }).first().check();                               // a half-filled strip that is never sent is not an answer
    await p.getByRole('button', { name: 'Stop, send nothing' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.reload();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await review(p);
    await strip(p).locator('.mm-strip').waitFor();                                               // back
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await p.locator('.adframe').waitFor();
    expect(mp(events)).toEqual([]);
    await p.reload();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await review(p);
    await strip(p).locator('.mm-strip').waitFor();                                               // still back after continuing without an answer
    await p.context().close();
  });

  it('bad input: an unknown screen counts as review, a chosen point can be cleared, a failing server still lets the user go on and is not asked again', async () => {
    const { p, events } = await openApp({ session: { variant: 'bogus' }, eventStatus: 500 });
    await review(p);
    await strip(p).locator('.mm-strip').waitFor();
    expect(await p.locator('.pv').getAttribute('data-variant')).toBe('review');
    const five = strip(p).locator('[data-q=l_priv_see]').getByRole('radio', { name: /^5, / });
    await five.check(); await five.click();                                                      // a second click on the chosen point clears it
    expect(await five.isChecked()).toBe(false);
    await strip(p).locator('[data-q=l_priv_trust]').getByRole('radio', { name: /^1, / }).check();
    await strip(p).getByRole('button', { name: 'Send feedback' }).click();
    await strip(p).locator('.mm-thanks').waitFor();
    expect(mp(events)).toEqual([{ l_priv_trust: 1, variant: 'review', anon_mode: 'clean' }]);                        // never the made-up screen name
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await p.locator('.adframe').waitFor();
    await p.reload();                                                                           // the send failed (500) but the mirror remembers
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await review(p);
    await p.getByRole('button', { name: 'Find my subscriptions' }).waitFor();
    expect(await p.locator('#pv-feedback .mm-strip').count()).toBe(0);
    await p.context().close();
  });

  it('works from the keyboard and does not take the focus away from the screen', async () => {
    const { p, events } = await openApp({ session: { variant: 'summary' } });
    await review(p);
    await strip(p).locator('.mm-strip').waitFor();
    expect(await p.evaluate(() => !!document.activeElement && !!document.activeElement.closest('#pv-feedback'))).toBe(false);
    const first = strip(p).locator('[data-q=l_priv_understand]').getByRole('radio').first();
    await first.focus();
    await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight');                 // 1 -> 3 inside the group
    await p.keyboard.press('Tab');                                                              // the next question's group
    await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight');   // 1 -> 5
    await p.keyboard.press('Enter');                                                            // implicit submit of the strip
    await expect.poll(() => mp(events)).toEqual([{ l_priv_understand: 3, l_priv_trust: 5, variant: 'summary', anon_mode: 'clean' }]);
    await p.context().close();
    const b = await openApp();
    await review(b.p);
    await strip(b.p).locator('.mm-strip').waitFor();
    await strip(b.p).getByRole('button', { name: 'Skip' }).focus();
    await b.p.keyboard.press('Enter');
    await expect.poll(() => mp(b.events)).toEqual([{ skipped: true, variant: 'review', anon_mode: 'clean' }]);
    await b.p.context().close();
  });

  it('fits a 390px phone: no sideways scroll, the main button stays reachable, controls are touch-sized', async () => {
    for (const variant of ['review', 'summary']) {
      const { p } = await openApp({ width: 390, session: { variant } });
      await review(p);
      await strip(p).locator('.mm-strip').waitFor();
      const m = await p.evaluate(() => {
        const modal = document.getElementById('modal')!, r = document.querySelector('#pv-feedback')!.getBoundingClientRect();
        const pts = [...document.querySelectorAll('#pv-feedback .mm-pt')].map((e) => e.getBoundingClientRect());
        return { over: modal.scrollWidth - modal.clientWidth, left: r.left, right: r.right, vw: innerWidth, minH: Math.min(...pts.map((x) => x.height)), minW: Math.min(...pts.map((x) => x.width)) };
      });
      expect(m.over).toBeLessThanOrEqual(0); expect(m.left).toBeGreaterThanOrEqual(0); expect(m.right).toBeLessThanOrEqual(m.vw);
      expect(m.minH).toBeGreaterThanOrEqual(36); expect(m.minW).toBeGreaterThanOrEqual(36);
      const find = p.getByRole('button', { name: 'Find my subscriptions' });
      await find.scrollIntoViewIfNeeded();
      expect(await find.isVisible()).toBe(true);
      await find.click();
      await p.locator('.adframe').waitFor();
      await p.context().close();
    }
  });
});

describe('moment privacy: only on the opt-in path', () => {
  it('by default the statement is sent as it is: no review screen, no strip, nothing asked or recorded; the moment stays open for an opt-in later', async () => {
    const { p, events } = await openApp();
    await p.getByRole('link', { name: 'Use a sample statement' }).click();      // the box is not ticked
    await p.locator('.adframe').waitFor();
    expect(await p.locator('.pv').count()).toBe(0);
    expect(await p.locator('#pv-feedback').count()).toBe(0);
    expect(events.filter((e) => e.type === 'm_privacy' || e.type === 'privacy_review')).toEqual([]);
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await review(p);                                                            // now with the box ticked: the strip is there
    await strip(p).locator('.mm-strip').waitFor();
    await p.context().close();
  });
});
