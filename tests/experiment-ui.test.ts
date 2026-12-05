import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lastStep } from './helpers/steps.js';
import { anonCalls, polyfillPdfjs, spyAnon, textPdf } from './helpers/anon.js';
import { momentsSession } from './helpers/moments.js';
import { accountText, logOutViaChip } from './helpers/account.js';

let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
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
interface Mock { audits: { csvs?: string[]; statement?: string }[]; auditHeaders: Record<string, string>[]; auditReply?: { status: number; body: unknown }; events: { type: string; props: Record<string, unknown> }[]; puts: { subs: { name: string; cancelled: boolean }[] }[]; session: { adFree: boolean; arm: string; priceChf: number } & Record<string, unknown>; signups: Record<string, unknown>[]; sessionBodies: Record<string, unknown>[]; auditStatus: number }

/** A page with every network call answered by us: config, Firebase login, our API, YouTube. */
/** `live`: moments to leave unanswered (all the others are pre-marked as done, tests/helpers/moments.ts). `guess: true` is short for live: ['guess']. */
async function openApp(opts: { adFree?: boolean; auditStatus?: number; loggedIn?: boolean; guess?: boolean; live?: string[] } = {}): Promise<{ p: Page; m: Mock }> {
  const m: Mock = { audits: [], auditHeaders: [], events: [], puts: [], session: { adFree: !!opts.adFree, arm: 'p390', priceChf: 3.9, ...momentsSession([...(opts.live ?? []), ...(opts.guess ? ['guess'] : [])]) }, signups: [], sessionBodies: [], auditStatus: opts.auditStatus ?? 200 };
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.clock.install();
  await polyfillPdfjs(p);
  await spyAnon(p);   // which calls reach the on-device anonymizer (tests/helpers/anon.ts)
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', async (r) => { m.signups.push(JSON.parse(r.request().postData() ?? '{}')); await r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })); });
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => { m.sessionBodies.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ email: 'ada@example.org', ...m.session })); });
  await p.route('**/api/event', (r) => { m.events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs', (r) => { if (r.request().method() === 'PUT') { m.puts.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); } return r.fulfill(ok({ subs: m.puts.length ? m.puts[m.puts.length - 1]!.subs : [] })); });
  await p.route('**/api/audit', (r) => { m.audits.push(JSON.parse(r.request().postData() ?? '{}')); m.auditHeaders.push(r.request().headers()); return m.auditReply ? r.fulfill(ok(m.auditReply.body, m.auditReply.status)) : m.auditStatus !== 200
    ? r.fulfill(ok({ error: 'Please log in.' }, m.auditStatus))
    : r.fulfill(ok({ currency: 'CHF', stats: { seconds: 12 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }, { name: 'Equinox', amount: 250, cycle: 'month', lastCharge: '2026-10-12', cancelUrl: null, how: 'in-person', hint: 'Cancel in person or by certified mail.' }] })); });
  await p.route('**/api/checkout', (r) => { m.session.adFree = false; return r.fulfill(ok({ url: `${base}/?checkout=success` })); });
  await p.goto(base);
  if (opts.loggedIn) await p.evaluate(() => { localStorage.setItem('sz-rt', 'rt-1'); }), await p.reload();
  return { p, m };
}
const signUp = async (p: Page, opts: { consent?: boolean; contact?: boolean } = {}) => {
  await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse battery');
  if (opts.consent !== false) await p.locator('#a-consent').check();
  if (opts.contact) await p.locator('#a-contact').check();
  await p.getByRole('button', { name: 'Create account' }).click();
};
const types = (m: Mock) => m.events.map((e) => e.type);
/** Opt in for an own file: tick "Remove my personal details on my device first" and type the holder's name (needed for an own file, removed on the device, never sent). */
const optIn = async (p: Page, name = 'Ada Muster') => { await p.locator('#f-anon').check(); await p.locator('#f-name').fill(name); };
/** The sample statement is sent as it is (the default). With `clean` the box "Remove my personal details on my device first" is ticked: the on-device removal and its review screen come first (the sample needs no name). */
/** Cancels the first subscription with the checklist; an account with ads sees the ad before the checklist. Since Dec 2026 the price questions come after this. */
const cancelFirst = async (p: Page, adFree = false) => {
  await p.locator('.row').first().getByRole('button', { name: 'Cancel subscription' }).click();
  await p.getByRole('button', { name: 'Yes, show me how' }).click();
  if (!adFree) { await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click(); }
  await p.getByRole('button', { name: 'I cancelled it' }).click();
};
const sample = async (p: Page, clean = false) => {
  await p.locator('#f-anon').setChecked(clean);   // ticked by default since Dec 2026: unticked here for the sent-as-it-is path
  await p.getByRole('link', { name: 'Use a sample statement' }).click();
  if (!clean) return;
  await p.locator('.pv').waitFor();
  await p.getByRole('button', { name: 'Find my subscriptions' }).click();
};

describe('experiment page: account, ads, offer, cancel', () => {
  it('needs an account first: consent is required, contact is optional and passed on', async () => {
    const { p, m } = await openApp();
    await p.locator('#a-email').waitFor();
    expect(await p.locator('h2').first().innerText()).toBe('Create your account');
    await signUp(p, { consent: false });
    expect(await p.locator('#e-consent').innerText()).toContain('tick the box');   // under its field, which is marked invalid (no colour needed)
    expect(await p.locator('#a-consent').getAttribute('aria-invalid')).toBe('true');
    expect(m.signups).toHaveLength(0);                       // nothing is sent before consent
    await p.locator('#a-pw').fill('short'); await p.getByRole('button', { name: 'Create account' }).click();
    expect(await p.locator('#e-pw').innerText()).toContain('8 characters');
    expect(await p.locator('#a-pw').getAttribute('aria-invalid')).toBe('true');
    await p.locator('#a-pw').fill('longer than eight');
    expect(await p.locator('#a-pw').getAttribute('aria-invalid')).toBeNull();   // typing clears the mark
    await p.locator('#a-pw').fill('correct horse battery'); await p.locator('#a-consent').check(); await p.locator('#a-contact').check();
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(m.signups[0]).toMatchObject({ email: 'ada@example.org', returnSecureToken: true });
    expect(m.sessionBodies[0]).toEqual({ contactOk: true, emailInSheet: true });   // the sign-up text says the sheet copy has the e-mail address
    const acc = await accountText(p);
    expect(acc).toContain('ada@example.org');
    expect(acc).not.toMatch(/ad-free|false/i);   // no badge, and no stray text
    await p.context().close();
  });

  it('a statement is read behind an ad that carries the offer, and the ad cannot be closed early', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await sample(p);
    await p.locator('.adframe').waitFor();
    expect(await p.locator('a.offer').innerText()).toBe('Remove ads for CHF 3.90 a month');
    await p.keyboard.press('Escape'); await p.mouse.click(5, 5);
    expect(await p.locator('.adframe').count()).toBe(1);   // locked while the ad plays
    expect(await p.getByRole('button', { name: 'Continue' }).isHidden()).toBe(true);
    await p.clock.runFor(16_000);
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    expect(await p.locator('#total').innerText()).toContain('2 subscriptions found');
    expect(types(m)).toEqual(expect.arrayContaining(['ad_started', 'offer_shown', 'ad_finished']));
    expect(m.events.find((e) => e.type === 'ad_started')!.props).toMatchObject({ reason: 'statement' });
    await p.clock.runFor(1000);
    await expect.poll(() => m.puts.at(-1)?.subs.map((s) => s.name)).toEqual(['Netflix', 'Equinox']);   // names and prices are saved
    await p.context().close();
  });

  it('the offer goes straight to checkout; the questions come after the payment, then no more ads', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['price'] });
    await sample(p);
    await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', ...m.session, adFree: true })));   // "after paying" (Stripe is mocked)
    await p.locator('a.offer').click();
    await p.waitForURL(/checkout=success/);                      // no questionnaire in between: straight to checkout
    expect(types(m)).toContain('offer_clicked');
    expect(types(m)).not.toContain('checkout_started');            // recorded by /api/checkout on the server, not sent twice by the page
    expect(types(m)).not.toContain('m_price');
    expect(m.events.find((e) => e.type === 'offer_clicked')!.props).toEqual({ where: 'ad_video' });
    await p.locator('#modal h2', { hasText: 'Thank you, ads are off' }).waitFor({ timeout: 15_000 });
    expect(await p.locator('#modal [data-q]').count()).toBe(0);           // only the thanks now: the questions come after the cancellation (Dec 2026)
    await p.getByRole('button', { name: 'Continue' }).click(); await p.locator('#veil').waitFor({ state: 'hidden' });
    if (!(await p.locator('.row').count())) { await sample(p); await p.locator('.row').first().waitFor(); }   // the offer was taken while the sample was still being read
    await cancelFirst(p, true);
    await p.locator('#modal h2', { hasText: 'Thank you, ads are off' }).waitFor();
    expect(await p.locator('input[name=too_expensive]').count()).toBe(0);   // the old pre-payment questions are gone
    expect(await p.locator('#modal [data-q]').evaluateAll((els) => els.map((e) => e.getAttribute('data-q')))).toEqual(['plan_choice', 'ads_ok', 'ad_format', 'premium_features', 'price_bargain', 'price_too_much']);   // the price questions come last
    await p.locator('[data-q=ads_ok]').getByLabel('1', { exact: true }).check();
    await lastStep(p);                                           // the price questions are on the last step
    await p.locator('#mm-n-price_bargain').fill('2,5'); await p.locator('#mm-n-price_too_much').fill('5.50');   // a comma works too
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'm_price')?.props).toEqual({ ads_ok: '1', price_bargain: 2.5, price_too_much: 5.5, decision: 'paid', paid: true });
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await accountText(p)).toMatch(/ad-free/i);            // the badge is in the account sheet (the dialog was in the way before)
    await p.context().close();
  });

  it('someone who leaves the checkout without paying gets the price questions too', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['price'] });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();   // let the first load finish logging in
    await sample(p);                                                     // a list to cancel from
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    await p.clock.runFor(1000); await expect.poll(() => m.puts.length).toBeGreaterThan(0);   // the list is saved (on a short timer) before the page is left
    await p.goto(base + '/?checkout=cancel');
    await p.locator('.row').first().waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);              // not right after the checkout any more (Dec 2026)
    await cancelFirst(p);
    await p.locator('#modal h2', { hasText: 'No problem' }).waitFor({ timeout: 15_000 });
    await lastStep(p);
    await p.locator('#mm-n-price_bargain').fill('2'); await p.locator('#mm-n-price_too_much').fill('4');
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'm_price')?.props).toEqual({ price_bargain: 2, price_too_much: 4, decision: 'checkout_cancelled', paid: false });
    expect(types(m)).toContain('checkout_cancelled');
    await p.context().close();
  });

  it('back from Stripe without its links (browser Back that reloads, or the tab closed and opened later): checkout_cancelled once, kept through a reload for the price questions after the cancellation', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['price'] });
    await p.route('**/api/checkout', (r) => r.fulfill(ok({ url: `${base}/fake-stripe` })));
    await p.route('**/fake-stripe', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>Stripe Checkout (fake)</h1>' }));
    await sample(p);
    await p.locator('a.offer').click();
    await p.waitForURL(/fake-stripe/);
    await p.goto(base + '/');                                             // no ?checkout=: neither Stripe's back link nor its success page
    await expect.poll(() => m.events.find((e) => e.type === 'checkout_cancelled')?.props).toEqual({ via: 'back' });
    expect(await p.locator('#modal h2', { hasText: 'No problem' }).count()).toBe(0);   // not right after the checkout any more (Dec 2026)
    expect(await p.evaluate(() => localStorage.getItem('sz-offer-pending'))).toBeNull();
    await p.reload();                                                     // the mark is gone: a later visit does not count another cancel
    await p.getByRole('link', { name: 'Use a sample statement' }).waitFor();
    await p.clock.runFor(1000);
    expect(m.events.filter((e) => e.type === 'checkout_cancelled')).toHaveLength(1);
    await sample(p);                                                      // the decision stays with the tab (sessionStorage)
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    await cancelFirst(p);                                                 // the price questions: after the cancellation (Dec 2026), with the kept decision
    await p.locator('#modal h2', { hasText: 'No problem' }).waitFor({ timeout: 15_000 });
    await p.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'm_price')?.props).toEqual({ skipped: true, decision: 'checkout_cancelled', paid: false });
    await p.context().close();
  });

  it('back from Stripe into the back/forward cache: the stale "Opening checkout…" makes way for the ad again; the price questions come after the cancellation', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['price'] });
    await p.route('**/api/checkout', (r) => r.fulfill(ok({ url: '#fake-stripe' })));   // a jump within the page: the document stays as it was, like one restored from the cache
    await sample(p);
    await p.locator('a.offer').click();
    await p.locator('#modal h2', { hasText: 'Opening checkout' }).waitFor();
    await expect.poll(() => p.evaluate(() => localStorage.getItem('sz-offer-pending'))).not.toBeNull();
    await p.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await p.locator('.adframe').waitFor();                                // back to the ad, as after a checkout that could not open
    expect(await p.locator('#modal h2', { hasText: 'Opening checkout' }).count()).toBe(0);
    expect(m.events.find((e) => e.type === 'checkout_cancelled')!.props).toEqual({ via: 'back' });
    expect(await p.locator('#modal h2', { hasText: 'No problem' }).count()).toBe(0);
    await p.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));   // no mark left: nothing more
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    expect(m.events.filter((e) => e.type === 'checkout_cancelled')).toHaveLength(1);
    await p.locator('.row').first().waitFor();
    await cancelFirst(p);                                                 // the price questions: after the cancellation (Dec 2026), with the kept decision
    await p.locator('#modal h2', { hasText: 'No problem' }).waitFor({ timeout: 15_000 });
    await p.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'm_price')?.props).toEqual({ skipped: true, decision: 'checkout_cancelled', paid: false });
    await p.context().close();
  });

  it('back without Stripe\'s links when the account is already ad-free: only the mark is cleared, no checkout_cancelled and no price questions', async () => {
    const { p, m } = await openApp({ adFree: true, live: ['price'] });
    await p.evaluate(() => { localStorage.setItem('sz-rt', 'rt-1'); localStorage.setItem('sz-offer-pending', JSON.stringify({ at: Date.now(), email: 'ada@example.org' })); });
    await p.reload();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.clock.runFor(1000);
    expect(await p.evaluate(() => localStorage.getItem('sz-offer-pending'))).toBeNull();
    expect(m.events.filter((e) => e.type === 'checkout_cancelled' || e.type === 'm_price')).toHaveLength(0);
    expect(await p.locator('#modal h2', { hasText: 'No problem' }).count()).toBe(0);
    await p.context().close();
  });

  it('logging out removes the notes that hold the e-mail address (offer mark, moment mirrors, visit mark) from this browser, and nothing else of the site', async () => {
    const { p } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.evaluate(() => { localStorage.setItem('sz-offer-pending', '{"at":1,"email":"ada@example.org"}'); localStorage.setItem('sz-results-ada@example.org', '1'); localStorage.setItem('sz-results-bob@example.org', '1'); localStorage.setItem('sz-install-hidden', '1'); });
    expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('ada@example.org')).length)).toBeGreaterThan(0);
    await logOutViaChip(p);
    const left = await p.evaluate(() => Object.keys(localStorage));
    expect(left.filter((k) => k.includes('ada@example.org') || k === 'sz-offer-pending' || k === 'sz-rt')).toEqual([]);
    expect(left).toEqual(expect.arrayContaining(['sz-results-bob@example.org', 'sz-install-hidden']));   // another account's note and a setting without an e-mail address stay
    await p.context().close();
  });

  it('example-statement rows are not added to the totals or the charts once the user has rows of their own', async () => {
    const { p } = await openApp({});
    await p.route('**/api/subs', (r) => (r.request().method() === 'PUT' ? r.fulfill(ok({ ok: true })) : r.fulfill(ok({ subs: [
      { name: 'Netflix', amount: 18.9, cycle: 'month', currency: 'CHF', lastCharge: '2026-10-14', sample: false },
      { name: 'Spotify', amount: 12.95, cycle: 'month', currency: 'CHF', lastCharge: '2026-10-09', sample: true }] }))));
    await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
    await p.locator('#total').waitFor();
    const total = await p.locator('#total').innerText();
    expect(total).toContain('18.90'); expect(total).not.toContain('31.85'); expect(total).toContain('1 subscription');
    expect(await p.locator('.sample-note').innerText()).toContain('not counted in the total');
    expect(await p.locator('#insights').innerText()).not.toContain('Spotify');
    await p.context().close();
  });

  it('when the checkout cannot open, OK goes back to the ad; the offer-clicker gets the price questions after the cancellation, once', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['price'] });
    await p.route('**/api/checkout', (r) => r.fulfill(ok({ error: 'Payments are not set up yet.' }, 503)));
    await sample(p);
    await p.locator('a.offer').click();
    await p.locator('#modal h2', { hasText: 'Checkout is not available' }).waitFor();
    await p.getByRole('button', { name: 'OK' }).click();
    await p.locator('.adframe').waitFor();                                // back to the ad, which plays again
    expect(types(m)).not.toContain('m_price');                           // nothing is asked yet (Dec 2026)
    await p.clock.runFor(16_000);
    await p.getByRole('button', { name: 'Continue' }).click();           // then carries on without the offer: the decision stays checkout_unavailable
    await p.locator('.row').first().waitFor();
    await cancelFirst(p);                                                 // the price questions: after the cancellation (Dec 2026), with the kept decision
    await p.locator('#modal h2', { hasText: 'About the ad-free plan' }).waitFor({ timeout: 15_000 });
    expect(await p.locator('#modal .mm-intro').innerText()).toContain('nothing was charged');
    await lastStep(p);
    await p.locator('#mm-n-price_bargain').fill('3'); await p.locator('#mm-n-price_too_much').fill('8');
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'm_price')?.props).toEqual({ price_bargain: 3, price_too_much: 8, decision: 'checkout_unavailable', paid: false });
    await p.clock.runFor(2000);
    expect(m.events.filter((e) => e.type === 'm_price')).toHaveLength(1);
    await p.context().close();
  });

  it('closing "Checkout is not available" after the ad (Escape) lets the statement go on; the price questions come after the cancellation', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['price'] });
    await p.route('**/api/checkout', (r) => r.fulfill(ok({ error: 'Payments are not set up yet.' }, 503)));
    await sample(p);
    await p.locator('.adframe').waitFor();
    await p.clock.runFor(16_000);
    await p.getByRole('button', { name: /^Remove ads, CHF 3\.90/ }).click();
    await p.locator('#modal h2', { hasText: 'Checkout is not available' }).waitFor();
    await p.keyboard.press('Escape');
    await p.locator('.row').first().waitFor();
    expect(await p.locator('#total').innerText()).toContain('2 subscriptions found');
    expect(m.events.find((e) => e.type === 'offer_clicked')!.props).toEqual({ where: 'ad_end' });
    expect(types(m)).not.toContain('m_price');
    await p.locator('.row').first().waitFor();
    await cancelFirst(p);                                                 // the price questions: after the cancellation (Dec 2026), with the kept decision
    await p.locator('#modal h2', { hasText: 'About the ad-free plan' }).waitFor({ timeout: 15_000 });
    await p.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'm_price')?.props).toEqual({ skipped: true, decision: 'checkout_unavailable', paid: false });
    expect(m.events.filter((e) => e.type === 'm_price')).toHaveLength(1);
    await p.context().close();
  });

  it('back from a completed checkout that Stripe has not confirmed yet: a note says so; the price questions after the cancellation say so too and record paid_pending', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['price'] });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.goto(base + '/?checkout=success');                            // the session keeps saying adFree: false
    await p.locator('#modal h2', { hasText: 'Thank you' }).waitFor();
    await p.clock.runFor(13_000);                                         // 8 checks, 1.5 s apart
    await p.locator('#modal h2', { hasText: 'Almost there' }).waitFor();  // not "ads are off": they are not yet
    expect(await p.locator('#modal').innerText()).toContain('still being confirmed');
    await p.getByRole('button', { name: 'Continue' }).click();
    expect(types(m)).not.toContain('m_price');
    await sample(p);
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    await cancelFirst(p);                                                 // the price questions: after the cancellation (Dec 2026), with the kept decision
    await p.locator('#modal h2', { hasText: 'Thank you' }).waitFor({ timeout: 15_000 });
    expect(await p.locator('#modal .mm-intro').innerText()).toContain('still being confirmed');
    await p.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'm_price')?.props).toEqual({ skipped: true, decision: 'paid_pending', paid: false });
    await p.context().close();
  });

  it('a guess is asked before the statement is chosen, sent, compared with what is found, and not asked again', async () => {
    const { p, m } = await openApp({ loggedIn: true, guess: true });
    await p.locator('#f-anon').check();                                    // opt in: this test also follows the review screen
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#modal h2', { hasText: 'One guess before your results' }).waitFor();
    expect(await p.locator('.pv').count()).toBe(0);                        // asked before the statement is read, not after the privacy review
    expect(m.audits).toHaveLength(0);                                      // nothing is read before the guess is answered or skipped
    await p.locator('#g-count').fill('3.5'); await p.getByRole('button', { name: 'Continue' }).click();
    expect(await p.locator('.err').innerText()).toContain('whole number');
    await p.locator('#g-count').fill('3'); await p.locator('#g-total').fill('40,5');
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.pv').waitFor();                                      // then the statement is read on the device and reviewed
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    await expect.poll(() => m.events.find((e) => e.type === 'guess')?.props).toEqual({ guess_count: 3, guess_chf: 40.5 });
    await expect.poll(() => m.events.find((e) => e.type === 'guess_result')?.props).toEqual({ found_count: 2, found_chf: 268.9, sample: true });   // Netflix 18.90 and Equinox 250 from the mocked reply; compared with the sample statement, so marked
    expect(types(m).indexOf('guess')).toBeLessThan(types(m).indexOf('guess_result'));
    expect(await p.evaluate(() => localStorage.getItem('sz-guess-ada@example.org'))).toBe('1');
    await p.context().close();
  });

  it('the guess can be skipped: the skip is recorded and no comparison is sent', async () => {
    const { p, m } = await openApp({ loggedIn: true, guess: true });
    await p.locator('#f-anon').check();
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    await expect.poll(() => m.events.find((e) => e.type === 'guess')?.props).toEqual({ skipped: true });
    expect(types(m)).not.toContain('guess_result');
    await p.context().close();
  });

  it('a guess asked before is not asked again (the session says so), and Escape on the guess is a skip, never a hang', async () => {
    const done = await openApp({ loggedIn: true });                        // the guess is pre-marked as done
    await done.p.locator('#f-anon').check();
    await done.p.getByRole('link', { name: 'Use a sample statement' }).click();
    await done.p.locator('.pv').waitFor();
    expect(types(done.m)).not.toContain('guess');
    await done.p.context().close();
    const { p, m } = await openApp({ loggedIn: true, guess: true });
    await p.locator('#f-anon').check();
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#g-count').waitFor();
    await p.keyboard.press('Escape'); await p.mouse.click(5, 5);
    await p.locator('.pv').waitFor();                                      // the flow went on
    await expect.poll(() => m.events.find((e) => e.type === 'guess')?.props).toEqual({ skipped: true });
    await p.context().close();
  });

  it('after the results: which subscriptions are rarely used (with their cost), validated, sent once, and then not offered again', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['habits'] });
    await sample(p);
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByText('3 quick questions about your subscriptions').waitFor();
    await p.getByRole('button', { name: 'Answer' }).click();
    expect(await p.locator('#modal').innerText()).toContain('Which of these do you rarely use, or are unsure you still need?');
    await p.locator('#h-sub-1').check();                                   // Equinox, CHF 250.00
    expect(await p.locator('#h-sum').innerText()).toBe('1 ticked, CHF 250.00 per month.');
    await p.locator('#h-sub-0').check();                                   // Netflix, CHF 18.90
    expect(await p.locator('#h-sum').innerText()).toBe('2 ticked, CHF 268.90 per month.');
    await p.locator('#h-amount').fill('abc'); await p.getByRole('button', { name: 'Send' }).click();
    expect(await p.locator('.err').innerText()).toContain('amount in CHF');
    await p.locator('#h-amount').fill('19.90'); await p.getByLabel('In the last month').check(); await p.getByLabel('5 to 30 minutes').check();
    const radios = await p.locator('#modal .radio').all(), box = (await p.locator('#modal').boundingBox())!;
    for (const r of radios) { const b = (await r.boundingBox())!; expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width); }   // every option sits inside the white window
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'habits')?.props).toEqual({ unused_count: 2, unused_chf: 268.9, surprise: 'month', surprise_chf: 19.9, cancel_time: 'lt30m' });
    expect(await p.locator('#habits').isHidden()).toBe(true);
    expect(await p.evaluate(() => localStorage.getItem('sz-habits-ada@example.org'))).toBe('1');   // answered once on this device: not asked again
    await p.context().close();
  });

  it('the questions after the results can be skipped, or postponed with "Not now"', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['habits'] });
    await sample(p);
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByRole('button', { name: 'Not now' }).click();
    expect(await p.locator('#habits').isHidden()).toBe(true);
    expect(types(m)).not.toContain('habits');                              // nothing is sent for "not now"
    await p.context().close();
  });

  it('the questions after payment can be skipped, and the skip is recorded', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['price'] });
    await sample(p);
    await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', ...m.session, adFree: true })));
    await p.locator('a.offer').click();
    await p.waitForURL(/checkout=success/);
    await p.locator('#modal h2', { hasText: 'Thank you, ads are off' }).waitFor({ timeout: 15_000 });
    await p.getByRole('button', { name: 'Continue' }).click(); await p.locator('#veil').waitFor({ state: 'hidden' });
    if (!(await p.locator('.row').count())) { await sample(p); await p.locator('.row').first().waitFor(); }   // the offer was taken while the sample was still being read
    await cancelFirst(p, true);
    await p.getByRole('button', { name: 'Skip' }).click({ timeout: 15_000 });
    await expect.poll(() => m.events.find((e) => e.type === 'm_price')?.props).toEqual({ skipped: true, decision: 'paid', paid: true });
    await p.context().close();
  });

  it('cancel: the question first, then an ad, then the checklist; "I cancelled it" is saved; ad-free accounts skip the ad', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await sample(p);
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByRole('button', { name: 'Cancel' }).first().click();
    expect(await p.locator('#modal').innerText()).toContain('Do you really want to cancel your Netflix subscription (CHF 18.90 per month)?');
    await p.getByRole('button', { name: 'Yes, show me how' }).click();
    await p.locator('.adframe').waitFor();                       // an ad stands between the question and the checklist
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    expect(await p.getByRole('link', { name: 'Open the account page' }).getAttribute('href')).toBe('https://www.netflix.com/cancelplan');
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    await p.clock.runFor(1000);
    await expect.poll(() => m.puts.at(-1)?.subs.find((s) => s.name === 'Netflix')?.cancelled).toBe(true);
    expect(types(m)).toEqual(expect.arrayContaining(['cancel_confirm_opened', 'checklist_opened', 'marked_cancelled']));
    await p.context().close();

    const free = await openApp({ loggedIn: true, adFree: true });
    await sample(free.p);
    await free.p.locator('.row').first().waitFor();              // no ad at all
    expect(await free.p.locator('.adframe').count()).toBe(0);
    expect(await accountText(free.p)).toMatch(/ad-free/i);
    await free.p.getByRole('button', { name: 'Cancel' }).first().click();
    await free.p.getByRole('button', { name: 'Yes, show me how' }).click();
    await free.p.getByRole('button', { name: 'I cancelled it' }).waitFor();
    expect(await free.p.locator('.adframe').count()).toBe(0);
    await free.p.context().close();
  });

  it('an expired login sends the user back to log in; log out clears the saved login', async () => {
    const { p } = await openApp({ loggedIn: true, auditStatus: 401 });
    await sample(p);
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('#a-email').waitFor();
    expect(await p.locator('.err').innerText()).toContain('session ended');
    await p.context().close();

    const b = await openApp({ loggedIn: true });
    await b.p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await logOutViaChip(b.p);
    await b.p.locator('#a-email').waitFor();
    expect(await b.p.evaluate(() => localStorage.getItem('sz-rt'))).toBeNull();
    await b.p.context().close();
  });

  it('manual entry still works and is saved', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Enter manually' }).click();
    await p.locator('#m-name').fill('Spotify'); await p.locator('#m-amount').fill('12,95');
    await p.getByRole('button', { name: 'Add', exact: true }).click();
    expect(await p.locator('.row').first().innerText()).toContain('Spotify');
    await p.clock.runFor(1000);
    await expect.poll(() => m.puts.at(-1)?.subs[0]?.name).toBe('Spotify');
    expect(types(m)).toContain('subs_added_manual');
    await p.context().close();
  });

  const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  const passAd = async (p: Page) => { await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click(); };
  /** Netflix on the given days. */
  const nf = (...dates: string[]) => 'Date,Description,Amount\n' + dates.map((d) => d + ',NETFLIX.COM,-18.90').join('\n') + '\n';
  const read = async (p: Page) => { await optIn(p); await p.getByRole('button', { name: 'Read my statement' }).click(); await p.locator('.pv').waitFor(); await p.getByRole('button', { name: 'Find my subscriptions' }).click(); };

  it('opt-in: several statements: add, remove, refuse a non-statement and a duplicate; read on the device, only the redacted statement is sent', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await optIn(p);
    await p.locator('#f-file').setInputFiles([csv('january.csv', nf('2025-12-14', '2026-01-14')), csv('february.csv', nf('2026-02-14')), { name: 'notes.docx', mimeType: 'application/msword', buffer: Buffer.from('doc') }]);
    await p.locator('.files li').nth(1).waitFor();
    expect(await p.locator('.files .fname').allInnerTexts()).toEqual(['january.csv', 'february.csv']);
    expect(await p.locator('.err').innerText()).toContain('notes.docx is not a statement file (CSV, Excel, camt XML, PDF or a photo)');   // a photo, an Excel or a camt XML file would be accepted
    expect(await p.locator('.drop b').innerText()).toBe('2 statements added');
    const march = 'Datum;Buchungstext;Betrag;Saldo\n14.02.2026;NETFLIX.COM Karte 4521 XXXX XXXX 1234;-18.90;1200.00\n14.03.2026;NETFLIX.COM Karte 4521 XXXX XXXX 1234;-18.90;1181.10\n20.03.2026;LOHN ACME AG;5400.00;6581.10\n';
    await p.locator('#f-file').setInputFiles([csv('january.csv', nf('2025-12-14', '2026-01-14')), csv('march.csv', march)]);
    await p.locator('.files li').nth(2).waitFor();
    expect(await p.locator('.files .fname').allInnerTexts()).toEqual(['january.csv', 'february.csv', 'march.csv']);   // the duplicate was not added twice
    await p.getByRole('link', { name: 'Remove february.csv' }).click();
    expect(await p.locator('.files .fname').allInnerTexts()).toEqual(['january.csv', 'march.csv']);
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.pv').waitFor();
    expect(m.audits).toHaveLength(0);                                    // nothing is sent while the review is open
    expect(await p.locator('.pv').innerText()).toContain('Card number');  // what was removed is listed
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(Object.keys(m.audits[0]!)).toEqual(['statement']);           // both files, joined into one redacted statement
    const sent = m.audits[0]!.statement!;
    expect(sent).toMatch(/^=== statement 1 of 2 ===\n/); expect(sent).toContain('=== statement 2 of 2 ===');
    expect(sent).toContain('2026-01-14'); expect(sent).toContain('14.03.2026');
    expect(sent).toContain('NETFLIX.COM Karte [CARD NO]');
    expect(sent).not.toMatch(/4521|XXXX 1234/);
    expect(sent).toContain('LOHN ACME AG');                              // only the holder's details are removed: the rest of the statement stays
    expect(m.auditHeaders[0]!['x-anon-mode']).toBe('clean');
    expect(types(m)).toContain('privacy_review');
    await p.context().close();
  });

  it('opt-in: the user can stop (nothing is sent); a read without the name, where the holder is not found by itself, warns before anything is sent', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await optIn(p);
    await p.locator('#f-file').setInputFiles([csv('a.csv', 'Kontoinhaber;Ada Muster\nDate,Description,Amount\n' + ['06', '07', '08'].map((x) => `2026-${x}-06,NETFLIX.COM,-18.90\n2026-${x}-09,SPOTIFY,-12.95`).join('\n'))]);
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Stop, send nothing' }).click();
    expect(m.audits).toHaveLength(0);
    await p.getByRole('button', { name: 'Read my statement' }).click();   // the name was used once and forgotten: read without it (optional since Dec 2026)
    await p.locator('#modal .hintbox', { hasText: 'could not find your name' }).waitFor();   // not found by itself in this file: it may still be in the text
    expect(m.audits).toHaveLength(0);                                      // nothing sent while the review screen is open
    await p.getByRole('button', { name: 'Stop, send nothing' }).click();
    await p.locator('#f-name').fill('Ada Muster');
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = m.audits[0]!.statement!;
    expect(sent).toContain('NETFLIX'); expect(sent).toContain('SPOTIFY'); expect(sent).toContain('Kontoinhaber;[NAME]');
    expect(m.events.filter((e) => e.type === 'privacy_review').map((e) => e.props.stopped ?? false)).toEqual([true, true, false]);
    await p.context().close();
  });

  it('opt-in: at most 5 files, and an unreadable file is named by its file name before anything is sent', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await optIn(p);
    await p.locator('#f-file').setInputFiles(Array.from({ length: 6 }, (_, i) => csv(`m${i + 1}.csv`, i === 1 ? ' \n-\n' : nf(`2026-0${i + 1}-14`))));
    await p.locator('.files li').nth(4).waitFor();
    expect(await p.locator('.files li').count()).toBe(5);
    expect(await p.locator('.err').innerText()).toContain('up to 5 files');
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.err', { hasText: 'm2.csv' }).waitFor();   // the earlier "up to 5 files" message is replaced
    expect(await p.locator('.err').innerText()).toMatch(/^m2\.csv: no text could be read/);
    expect(m.audits).toHaveLength(0);
    expect(await p.locator('.files li').count()).toBe(5);   // the files are still there to fix and retry
    await p.context().close();
  });

  it('a statement added later is merged: hand-typed rows and "cancelled" marks survive', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Enter manually' }).click();
    await p.locator('#m-name').fill('Gym Lausanne'); await p.locator('#m-amount').fill('59');
    await p.getByRole('button', { name: 'Add', exact: true }).click();
    await p.getByRole('button', { name: 'Upload statements' }).click();
    expect(await p.getByRole('link', { name: 'Back to my list' }).count()).toBe(1);
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([csv('a.csv', nf('2025-12-14', '2026-01-14'))]);
    await p.locator('.files li').first().waitFor();
    await read(p);
    await passAd(p);
    await p.locator('.row').nth(2).waitFor();
    expect((await p.locator('.row .name').allInnerTexts()).map((t) => t.split('\n')[0])).toEqual(['Netflix', 'Equinox', 'Gym Lausanne']);
    // mark Netflix cancelled, then read another statement that contains Netflix again
    await p.getByRole('button', { name: 'Cancel' }).first().click();
    await p.getByRole('button', { name: 'Yes, show me how' }).click();
    await passAd(p);
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([csv('b.csv', nf('2026-02-14', '2026-03-14'))]);
    await p.locator('.files li').first().waitFor();
    await read(p);
    await passAd(p);
    await p.locator('.row').nth(2).waitFor();
    expect(await p.locator('.row').first().innerText()).toContain('Cancelled');
    expect(await p.locator('.row').count()).toBe(3);
    await p.clock.runFor(1000);
    await expect.poll(() => m.puts.at(-1)?.subs.map((s) => s.name)).toEqual(['Netflix', 'Equinox', 'Gym Lausanne']);
    await p.context().close();
  });
});

describe('upload paths: sent as it is (default) or personal details removed on the device first (opt-in)', () => {
  const file = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  const passAd = async (p: Page) => { await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click(); };
  /** A statement with personal details on top, a balance column, a salary and a transfer. */
  const PERSONAL = 'Kontoinhaber;Ada Muster\nIBAN;CH93 0076 2011 6238 5295 7\nDatum;Buchungstext;Betrag;Saldo\n14.01.2026;NETFLIX.COM;-18.90;1200.00\n14.02.2026;NETFLIX.COM;-18.90;1181.10\n20.02.2026;LOHN ACME AG;5400.00;6581.10\n21.02.2026;Zahlung an Beat Keller;-50.00;6531.10\n';
  const chooseAndRead = async (p: Page, files: ReturnType<typeof file>[]) => {
    await p.locator('#f-file').setInputFiles(files);
    await p.locator('.files li').first().waitFor();
    await p.getByRole('button', { name: 'Read my statement' }).click();
  };

  it('the choice is on the upload screen, in plain words, and ON by default (Dec 2026: so everyone sees the privacy screen of their group)', async () => {
    const { p } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    const box = p.getByLabel('Remove my personal details on my device first');
    expect(await box.isChecked()).toBe(true);
    expect(await p.locator('.anon-choice').innerText()).toContain('(beta, may miss some)');
    expect(await p.locator('#f-anon-note').innerText()).toMatch(/read in your browser.*replaced by tags.*stop before anything is sent/s);
    expect(await p.locator('#f-name').isVisible()).toBe(true);
    expect(await p.locator('label[for=f-name]').innerText()).toBe('Your name, as on the account (optional)');
    await box.uncheck();
    expect(await p.locator('#f-anon-note').innerText()).toMatch(/sent to our server over HTTPS: a CSV as it is; a PDF, an Excel or camt XML file, a scan or a photo as rows of text read in your browser first.*does not store it/s);
    expect(await p.locator('#f-name').isHidden()).toBe(true);           // the name is asked only on the remove-first path
    expect(await p.locator('#list').innerText()).not.toMatch(/not uploaded|never leaves|stays on your device/i);
    await p.context().close();
  });

  it('default: the file is sent as it is, there is no review screen, and the anonymizer is never called', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.locator('#f-anon').uncheck();                                   // the box is ticked by default since Dec 2026
    await chooseAndRead(p, [file('bank.csv', PERSONAL)]);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(await p.locator('.pv').count()).toBe(0);
    expect(m.audits).toHaveLength(1);
    expect(m.audits[0]!.csvs).toEqual([PERSONAL]);                       // byte for byte what the user chose: nothing removed on the device
    expect(m.auditHeaders[0]!['x-anon-mode']).toBe('raw');
    expect(await anonCalls(p)).toEqual([]);                              // SZAnon was not called, not even to read the file
    expect(types(m)).not.toContain('privacy_review');
    expect(types(m)).not.toContain('m_privacy');
    await p.context().close();
  });

  it('default: several files are all sent as they are, in order; a failed read names the file and keeps the files', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    const other = 'Date,Description,Amount\n2026-03-14,NETFLIX.COM,-18.90\n';
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([file('a.csv', PERSONAL), file('b.csv', other)]);
    await p.locator('.files li').nth(1).waitFor();
    m.auditReply = { status: 400, body: { error: 'File 2: Could not find a table.', file: 2 } };
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await passAd(p);
    await p.locator('.err').waitFor();
    expect(m.audits[0]!.csvs).toEqual([PERSONAL, other]);
    expect(await p.locator('.err').innerText()).toBe('b.csv: Could not find a table.');
    expect(await p.locator('.files li').count()).toBe(2);
    await p.context().close();
  });

  it('default: a statement larger than 64 KB is sent whole (a keepalive request would be refused), and one over 1 MB is refused before sending', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    const rows = Array.from({ length: 2500 }, (_, i) => `${String(1 + (i % 28)).padStart(2, '0')}.01.2026;SHOP NUMBER ${i} ZURICH;-${(i % 90) + 1}.50;1000.00`).join('\n');
    const big = 'Datum;Buchungstext;Betrag;Saldo\n' + rows + '\n';
    expect(big.length).toBeGreaterThan(100_000);
    await p.locator('#f-anon').uncheck();                                   // the box is ticked by default since Dec 2026
    await chooseAndRead(p, [file('big.csv', big)]);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(m.audits[0]!.csvs![0]).toBe(big);
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([file('huge.csv', 'Datum;Buchungstext;Betrag\n' + 'x'.repeat(1_100_000))]);
    await p.locator('.files li').first().waitFor();
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.err').waitFor();
    expect(await p.locator('.err').innerText()).toContain('huge.csv is too large to send as it is (1 MB at most)');
    expect(m.audits).toHaveLength(1);
    await p.context().close();
  });

  it('default: a PDF becomes plain rows (date, text, first amount), nothing is cleaned or dropped, and the anonymizer is not called', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    const pdf = textPdf([[[50, 'Ada Muster']], [[50, 'IBAN CH93 0076 2011 6238 5295 7']], [[50, 'Date'], [150, 'Description'], [400, 'Amount']],
      [[50, '14.01.2026'], [150, 'NETFLIX.COM'], [400, '-18.90']], [[50, '14.02.2026'], [150, 'Zahlung an Beat Keller'], [400, '-50.00'], [480, '1181.10']], [[50, 'Total'], [400, '-68.90']]]);
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([{ name: 'statement.pdf', mimeType: 'application/pdf', buffer: pdf }]);
    await p.locator('.files li').first().waitFor();
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(m.audits[0]!.csvs).toEqual(['Date,Description,Amount\n14.01.2026,NETFLIX.COM,-18.90\n14.02.2026,Zahlung an Beat Keller,-50.00']);   // the person in the description is not removed here: the server does the cutting
    expect(await p.locator('.pv').count()).toBe(0);
    expect(await anonCalls(p)).toEqual([]);
    await p.context().close();
  });

  it('default: the sample statement is sent as it is too', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await sample(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(m.audits[0]!.csvs![0]).toContain('FITNESS PARK ZURICH');
    expect(m.auditHeaders[0]!['x-anon-mode']).toBe('raw');
    expect(await anonCalls(p)).toEqual([]);
    await p.context().close();
  });

  it('opt-in: a PDF is read on the device too (review first), and nothing is sent before "Find my subscriptions"', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    const line = (d: string) => [[50, d], [150, 'NETFLIX.COM'], [400, '-18.90']] as [number, string][];
    const pdf = textPdf([[[50, 'Account holder: Ada Muster']], [[50, 'Date'], [150, 'Description'], [400, 'Amount']], line('14.01.2026'), line('14.02.2026'), line('14.03.2026')]);
    await optIn(p);
    await p.locator('#f-file').setInputFiles([{ name: 'statement.pdf', mimeType: 'application/pdf', buffer: pdf }]);
    await p.locator('.files li').first().waitFor();
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.pv').waitFor();
    expect(m.audits).toHaveLength(0);
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = m.audits[0]!.statement!;
    expect(sent).toContain('NETFLIX.COM'); expect(sent).toContain('[NAME]'); expect(sent).not.toMatch(/Ada|Muster/);
    expect(m.auditHeaders[0]!['x-anon-mode']).toBe('clean');
    await p.context().close();
  });

  it('opt-in: the redactor runs on the device, the review screen comes first, and only the redacted statement is sent', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await optIn(p);
    await chooseAndRead(p, [file('bank.csv', PERSONAL)]);
    await p.locator('.pv').waitFor();
    expect(m.audits).toHaveLength(0);                                    // nothing is sent while the review is open
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(Object.keys(m.audits[0]!)).toEqual(['statement']);
    const sent = m.audits[0]!.statement!;
    expect(sent).toContain('Kontoinhaber;[NAME]'); expect(sent).toContain('IBAN;[IBAN]');
    expect(sent).not.toMatch(/Ada|Muster|CH93/);
    expect(sent).toContain('14.02.2026;NETFLIX.COM;-18.90;1181.10');    // the rest stays as the bank wrote it
    expect(m.auditHeaders[0]!['x-anon-mode']).toBe('clean');
    await expect.poll(() => m.events.find((e) => e.type === 'privacy_review')?.props).toMatchObject({ anon_mode: 'clean', sample: false, redacted: expect.stringMatching(/name \d+/), name_in_text: true, ocr: false });
    await p.context().close();
  });
});

describe('statement data: the sample statement is marked, every row keeps its currency', () => {
  const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  const passAd = async (p: Page) => { await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click(); };
  const nf = 'Date,Description,Amount\n2026-09-14,NETFLIX.COM,-18.90\n2026-10-14,NETFLIX.COM,-18.90\n';
  type Saved = { name: string; currency: string; sample: boolean; cancelled: boolean };
  const saved = (m: Mock) => (m.puts.at(-1)?.subs ?? []) as unknown as Saved[];

  it('a read of the sample is sent as x-sample 1, its rows say "Example statement" and are saved marked; reading an own statement drops them', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await sample(p);
    await passAd(p);
    await p.locator('.row').nth(1).waitFor();
    expect(m.auditHeaders[0]!['x-sample']).toBe('1');
    expect(await p.locator('.row .name small').allInnerTexts()).toEqual(['Example statement · Remove', 'Example statement · Remove']);
    expect(await p.locator('.sample-note').innerText()).toBe('Rows marked "Example statement" come from the sample statement, not from your bank. They are removed when you read your own statement.');
    await p.clock.runFor(1000);
    await expect.poll(() => saved(m).map((s) => [s.name, s.sample, s.currency])).toEqual([['Netflix', true, 'CHF'], ['Equinox', true, 'CHF']]);

    await p.getByRole('button', { name: 'Upload statements' }).click();
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([csv('mine.csv', nf)]);
    await p.locator('.files li').first().waitFor();
    await p.getByRole('button', { name: 'Read my statement' }).click();   // sent as it is (the default)
    await passAd(p);
    await p.locator('.sample-note').waitFor({ state: 'detached' });
    expect(m.auditHeaders[1]!['x-sample']).toBe('0');
    expect(await p.locator('.row').count()).toBe(2);   // the sample's rows are gone, replaced by what the own statement shows
    expect((await p.locator('.row .name small').allInnerTexts()).join(' ')).not.toContain('Example');
    await p.clock.runFor(1000);
    await expect.poll(() => saved(m).map((s) => [s.name, s.sample])).toEqual([['Netflix', false], ['Equinox', false]]);
    await p.context().close();
  });

  it('a statement in another currency adds its rows in that currency and does not relabel the others; after a reload each row keeps its own', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Enter manually' }).click();
    expect(await p.locator('label[for=m-amount]').innerText()).toBe('Price (CHF)');
    await p.locator('#m-name').fill('Gym Lausanne'); await p.locator('#m-amount').fill('59');
    await p.getByRole('button', { name: 'Add', exact: true }).click();
    m.auditReply = { status: 200, body: { currency: 'eur', stats: { seconds: 1 }, subs: [{ name: 'Deezer', amount: 11.99, cycle: 'month', lastCharge: '2026-10-02', cancelUrl: null, how: 'online', hint: null }] } };
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([csv('berlin.csv', nf)]);
    await p.locator('.files li').first().waitFor();
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await passAd(p);
    await p.locator('.row').nth(1).waitFor();
    const prices = async () => (await p.locator('.row .price').allInnerTexts()).map((t) => t.split('\n')[0]);
    expect(await prices()).toEqual(['EUR 11.99', 'CHF 59.00']);
    expect(await p.locator('#total b').innerText()).toBe('EUR 11.99 + CHF 59.00');   // never added together
    expect(await p.locator('#insights .ins-cur').innerText()).toBe('Only EUR subscriptions are counted here: 1 subscription in another currency is not.');
    expect(await p.locator('#insights .ins-tile b').first().innerText()).toBe('EUR 11.99');
    await p.clock.runFor(1000);
    await expect.poll(() => saved(m).map((s) => [s.name, s.currency])).toEqual([['Deezer', 'EUR'], ['Gym Lausanne', 'CHF']]);

    const rows = saved(m);
    await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: rows })));
    await p.reload();
    await p.locator('.row').nth(1).waitFor();
    expect(await prices()).toEqual(['EUR 11.99', 'CHF 59.00']);
    expect(await p.locator('#total b').innerText()).toBe('EUR 11.99 + CHF 59.00');
    await p.getByRole('button', { name: 'Cancel' }).nth(1).click();
    expect(await p.locator('#modal').innerText()).toContain('Do you really want to cancel your Gym Lausanne subscription (CHF 59.00 per month)?');
    await p.context().close();
  });

  it('the habits card shows each row in its own currency, sums per currency, and sends unused_chf only when every ticked row is in CHF', async () => {
    const { p, m } = await openApp({ loggedIn: true, live: ['habits'] });
    await p.getByRole('button', { name: 'Enter manually' }).click();
    await p.locator('#m-name').fill('Gym Lausanne'); await p.locator('#m-amount').fill('59');
    await p.getByRole('button', { name: 'Add', exact: true }).click();
    m.auditReply = { status: 200, body: { currency: 'EUR', stats: { seconds: 1 }, subs: [{ name: 'Deezer', amount: 11.99, cycle: 'month', lastCharge: '2026-10-02', cancelUrl: null, how: 'online', hint: null }] } };
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([csv('berlin.csv', nf)]);
    await p.locator('.files li').first().waitFor();
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await passAd(p);
    await p.getByText('3 quick questions about your subscriptions').waitFor();
    await p.getByRole('button', { name: 'Answer' }).click();
    expect(await p.locator('#modal .chk small').allInnerTexts()).toEqual(['EUR 11.99 / month', 'CHF 59.00 / month']);
    await p.locator('#h-sub-0').check(); await p.locator('#h-sub-1').check();
    expect(await p.locator('#h-sum').innerText()).toBe('2 ticked, EUR 11.99 + CHF 59.00 per month.');
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'habits')?.props).toEqual({ unused_count: 2 });   // no CHF total can be given
    await p.context().close();
  });
});
