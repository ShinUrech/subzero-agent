import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';
import { gotoStep, lastStep } from './helpers/steps.js';

// Moment "price" (public/moments/price.js): plan, ads and price questions, only after the offer is decided.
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
interface Opts { arm?: string; priceChf?: number; adFree?: boolean; done?: string[]; width?: number; list?: boolean }
const PRICE = { p290: 2.9, p390: 3.9, p590: 5.9 } as Record<string, number>;
/** The app with every network call answered by us; only the price moment is live (all others are marked done). list (default): one saved subscription, to cancel. */
async function openApp(o: Opts = {}): Promise<{ p: Page; events: Ev[] }> {
  const arm = o.arm ?? 'p390', events: Ev[] = [];
  const ctx = await browser.newContext(o.width ? { viewport: { width: o.width, height: 760 } } : {});
  const p = await ctx.newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: !!o.adFree, arm, priceChf: o.priceChf ?? PRICE[arm], ...momentsSession(['price'], o.done ? { done: [...momentsSession(['price']).done, ...o.done] } : {}) })));
  await p.route('**/api/event', (r) => { events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  const saved = o.list === false ? [] : [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }];
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: saved })));
  await p.route('**/api/audit', (r) => r.fulfill(ok({ currency: 'CHF', stats: { seconds: 1 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }] })));
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1'));
  return { p, events };
}
/** Cancels the first subscription with the checklist ("I cancelled it"); an account with ads first sees the ad before the checklist. */
async function cancelOne(p: Page, adFree = false) {
  await p.locator('.row').first().getByRole('button', { name: 'Cancel subscription' }).click();
  await p.getByRole('button', { name: 'Yes, show me how' }).click();
  if (!adFree) { await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click(); }
  await p.getByRole('button', { name: 'I cancelled it' }).click();
}
/** Leaves the checkout without paying (the offer is decided), then tries a cancellation: since Dec 2026 the price moment opens after that. */
async function leaveCheckout(p: Page) {
  await p.goto(base + '/?checkout=cancel');
  await p.locator('.row').first().waitFor();
  expect(await p.locator('#veil').isHidden()).toBe(true);                // not right after the checkout any more
  await cancelOne(p);
  await p.locator('#modal h2', { hasText: 'No problem' }).waitFor();
}
const prices = (events: Ev[]) => events.filter((e) => e.type === 'm_price').map((e) => e.props);
const qOrder = (p: Page) => p.locator('#modal [data-q]').evaluateAll((els) => els.map((e) => e.getAttribute('data-q')));
const sample = async (p: Page) => { await p.locator('#f-anon').uncheck(); await p.getByRole('link', { name: 'Use a sample statement' }).click(); };   // sent as it is (box unticked; ticked by default since Dec 2026): no review screen

describe('moment price: questions after the offer', () => {
  it('opens after the checkout is left, asks the price questions LAST, sends one m_price event and is remembered after a reload', async () => {
    const { p, events } = await openApp();
    await leaveCheckout(p);
    expect(await qOrder(p)).toEqual(['plan_choice', 'ads_ok', 'ad_format', 'premium_features', 'price_bargain', 'price_too_much']);
    // nothing about price before the plan question: the intro and the first group name no amount
    const head = await p.locator('#modal .mm-intro').innerText();
    expect(head).not.toMatch(/CHF|\d/);
    await p.getByLabel(/^Premium, CHF 3\.90 a month/).check();
    await p.locator('[data-q=ads_ok]').getByLabel('2', { exact: true }).check();
    const pick = (q: string, l: string | RegExp) => p.locator(`[data-q=${q}]`).getByLabel(l, { exact: typeof l === 'string' }).check();
    await pick('ad_format', 'A short video before results'); await pick('ad_format', 'A banner on the page');
    expect(await p.locator('#modal .mm-stepno').textContent()).toBe('1 of 2');        // two steps: plan, ads, ad format | premium features, then the price
    await gotoStep(p, 2);
    for (const l of ['Subzero cancels for me (same for every plan)', 'No ads', 'Reminders before renewals and trial ends (does not exist yet)', 'Alerts when a price goes up (does not exist yet)']) await pick('premium_features', l);   // max 3: the first is dropped
    await p.locator('#mm-n-price_bargain').fill('2,5'); await p.locator('#mm-n-price_too_much').fill('5.50');
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => prices(events)).toEqual([{ plan_choice: 'premium_290', ads_ok: '2', ad_format: 'video, banner', premium_features: 'no_ads, reminders, price_alerts', price_bargain: 2.5, price_too_much: 5.5, decision: 'checkout_cancelled', paid: false }]);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.goto(base + '/?checkout=cancel');                              // the same account never sees it again (here: the local mirror, the session still says "not done")
    await p.locator('.row').first().waitFor();
    await cancelOne(p);
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(prices(events)).toHaveLength(1);
    await p.context().close();
  });

  it('the premium option shows the account\'s own price in every group; the wording is otherwise identical and the option id stays premium_290', async () => {
    const texts: Record<string, string> = {};
    for (const arm of ['p290', 'p390', 'p590']) {
      const { p, events } = await openApp({ arm });
      await leaveCheckout(p);
      const label = p.getByLabel(new RegExp(`^Premium, CHF ${PRICE[arm]!.toFixed(2)} a month`));
      expect(await label.count()).toBe(1);
      expect(await label.getAttribute('value')).toBe('premium_290');
      for (const other of Object.values(PRICE).filter((v) => v !== PRICE[arm])) expect(await p.locator('#modal').innerText()).not.toContain(`CHF ${other.toFixed(2)}`);
      texts[arm] = (await p.locator('#modal').innerText()).replace(PRICE[arm]!.toFixed(2), 'X');
      await label.check(); await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
      await expect.poll(() => prices(events)).toEqual([{ plan_choice: 'premium_290', decision: 'checkout_cancelled', paid: false }]);
      await p.context().close();
    }
    expect(texts.p290).toBe(texts.p390); expect(texts.p390).toBe(texts.p590);
  });

  it('after a paid test checkout it thanks and records decision paid; ad_continue after the ad offer is passed by (both asked after a cancellation)', async () => {
    const paid = await openApp({ adFree: true });
    await paid.p.goto(base + '/?checkout=success');
    await paid.p.locator('#modal h2', { hasText: 'Thank you, ads are off' }).waitFor();
    expect(await paid.p.locator('#modal [data-q]').count()).toBe(0);      // only the thanks: the questions come after the cancellation
    await paid.p.getByRole('button', { name: 'Continue' }).click(); await paid.p.locator('#veil').waitFor({ state: 'hidden' });
    await cancelOne(paid.p, true);
    await paid.p.locator('#modal h2', { hasText: 'Thank you, ads are off' }).waitFor();
    await paid.p.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => prices(paid.events)).toEqual([{ skipped: true, decision: 'paid', paid: true }]);
    await paid.p.context().close();

    const { p, events } = await openApp({ done: ['results'], list: false });
    await p.reload(); await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await sample(p);
    await p.locator('.adframe').waitFor();
    expect(await p.locator('#modal [data-q]').count()).toBe(0);            // the offer is still open: no price question yet
    expect(prices(events)).toEqual([]);
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    expect(prices(events)).toEqual([]);                                    // not right after the results any more (Dec 2026)
    await cancelOne(p);
    await p.locator('#modal h2', { hasText: 'About the free version' }).waitFor();
    await p.locator('[data-q=ads_ok]').getByLabel('None, I\'d rather pay').check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => prices(events)).toEqual([{ ads_ok: '0', decision: 'ad_continue', paid: false }]);
    await p.context().close();
  });

  it('Skip, Escape and an empty Send are skips, recorded once; a click outside does nothing; done on the server means never asked', async () => {
    for (const how of ['skip', 'escape', 'empty']) {
      const { p, events } = await openApp();
      await leaveCheckout(p);
      if (how === 'skip') await p.getByRole('button', { name: 'Skip' }).click();
      else if (how === 'escape') { await p.mouse.click(5, 5); expect(await p.locator('#modal h2').isVisible()).toBe(true); await p.keyboard.press('Escape'); }
      else { await lastStep(p); await p.getByRole('button', { name: 'Send' }).click(); }
      await p.locator('#veil').waitFor({ state: 'hidden' });
      expect(prices(events)).toEqual([{ skipped: true, decision: 'checkout_cancelled', paid: false }]);
      await p.context().close();
    }
    const { p, events } = await openApp({ done: ['price'] });
    await p.goto(base + '/?checkout=cancel');
    await p.locator('.row').first().waitFor();
    await cancelOne(p);
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(prices(events)).toEqual([]);
    await p.context().close();
  });

  it('bad input is refused and nothing is sent: text, above 100, negative, and a bargain price above the too-expensive price', async () => {
    const { p, events } = await openApp();
    await leaveCheckout(p); await gotoStep(p, 2);
    const box = p.locator('#mm-n-price_bargain'), dear = p.locator('#mm-n-price_too_much'), send = p.getByRole('button', { name: 'Send' });
    for (const bad of ['abc', '101', '-1', '1e3']) {
      await box.fill(bad);
      expect(await p.locator('[data-q=price_bargain] .mm-qerr').innerText()).toContain('Enter a number from 0 to 100');
      await send.click();
      expect(await p.locator('#modal .mm-err').innerText()).toContain('Fix the answer');
      expect(await box.getAttribute('aria-invalid')).toBe('true');                  // the field itself says it is wrong, not only a colour
      expect(await box.getAttribute('aria-describedby')).toBe('mm-e-price_bargain');
      expect(await p.locator('#mm-e-price_bargain').innerText()).toContain('Enter a number');
      expect(await p.evaluate(() => document.activeElement?.id)).toBe('mm-n-price_bargain');   // focus moves to the field to fix
    }
    await box.fill('5'); expect(await box.getAttribute('aria-invalid')).toBe(null);
    await box.fill('6'); await dear.fill('4'); await send.click();
    expect(await p.locator('#modal .mm-err').innerText()).toContain('should not be higher');
    expect(prices(events)).toEqual([]);
    await dear.fill('6'); await send.click();                              // equal is fine
    await expect.poll(() => prices(events)).toEqual([{ price_bargain: 6, price_too_much: 6, decision: 'checkout_cancelled', paid: false }]);
    await p.context().close();
  });

  it('works from the keyboard: Tab to the options, Space to choose, Enter in a price box sends', async () => {
    const { p, events } = await openApp();
    await leaveCheckout(p);
    expect(await p.evaluate(() => document.activeElement?.tagName)).toBe('INPUT');   // the first option has the focus
    await p.keyboard.press('Space');
    await lastStep(p);
    await p.locator('#mm-n-price_too_much').focus();
    await p.keyboard.type('4');
    await p.keyboard.press('Enter');
    await expect.poll(() => prices(events)).toEqual([{ plan_choice: 'free_ads', price_too_much: 4, decision: 'checkout_cancelled', paid: false }]);
    await p.context().close();
  });

  it('fits a 390px screen: nothing sticks out sideways and Send and Skip can be reached by scrolling', async () => {
    const { p } = await openApp({ width: 390 });
    await leaveCheckout(p);
    const m = (await p.locator('.modal').boundingBox())!;
    expect(m.x).toBeGreaterThanOrEqual(0); expect(m.x + m.width).toBeLessThanOrEqual(390);
    const wide = await p.locator('#modal .mm-opt, #modal .mm-num, #modal button').evaluateAll((els, right) => els.filter((e) => e.getBoundingClientRect().right > (right as number) + 0.5).length, m.x + m.width);
    expect(wide).toBe(0);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await lastStep(p);
    await p.getByRole('button', { name: 'Send' }).scrollIntoViewIfNeeded();
    expect(await p.getByRole('button', { name: 'Skip' }).isVisible()).toBe(true);
    await p.context().close();
  });
});
