import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
interface Mock { audits: { csvs?: string[] }[]; auditReply?: { status: number; body: unknown }; events: { type: string; props: Record<string, unknown> }[]; puts: { subs: { name: string; cancelled: boolean }[] }[]; session: { adFree: boolean; arm: string; priceChf: number }; signups: Record<string, unknown>[]; sessionBodies: Record<string, unknown>[]; auditStatus: number }

/** A page with every network call answered by us: config, Firebase login, our API, YouTube. */
async function openApp(opts: { adFree?: boolean; auditStatus?: number; loggedIn?: boolean; guess?: boolean } = {}): Promise<{ p: Page; m: Mock }> {
  const m: Mock = { audits: [], events: [], puts: [], session: { adFree: !!opts.adFree, arm: 'p390', priceChf: 3.9 }, signups: [], sessionBodies: [], auditStatus: opts.auditStatus ?? 200 };
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', async (r) => { m.signups.push(JSON.parse(r.request().postData() ?? '{}')); await r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })); });
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => { m.sessionBodies.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ email: 'ada@example.org', ...m.session })); });
  await p.route('**/api/event', (r) => { m.events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs', (r) => { if (r.request().method() === 'PUT') { m.puts.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); } return r.fulfill(ok({ subs: [] })); });
  await p.route('**/api/audit', (r) => { m.audits.push(JSON.parse(r.request().postData() ?? '{}')); return m.auditReply ? r.fulfill(ok(m.auditReply.body, m.auditReply.status)) : m.auditStatus !== 200
    ? r.fulfill(ok({ error: 'Please log in.' }, m.auditStatus))
    : r.fulfill(ok({ currency: 'CHF', stats: { seconds: 12 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }, { name: 'Equinox', amount: 250, cycle: 'month', lastCharge: '2026-10-12', cancelUrl: null, how: 'in-person', hint: 'Cancel in person or by certified mail.' }] })); });
  await p.route('**/api/checkout', (r) => { m.session.adFree = false; return r.fulfill(ok({ url: `${base}/?checkout=success` })); });
  await p.goto(base);
  if (opts.loggedIn) await p.evaluate((guessed) => { localStorage.setItem('sz-rt', 'rt-1'); if (guessed) localStorage.setItem('sz-guess-ada@example.org', '1'); }, opts.guess !== true), await p.reload();
  return { p, m };
}
const signUp = async (p: Page, opts: { consent?: boolean; contact?: boolean } = {}) => {
  await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse battery');
  if (opts.consent !== false) await p.locator('#a-consent').check();
  if (opts.contact) await p.locator('#a-contact').check();
  await p.getByRole('button', { name: 'Create account' }).click();
};
const types = (m: Mock) => m.events.map((e) => e.type);
/** The sample statement goes through the on-device privacy review, like a real one. */
const sample = async (p: Page) => {
  await p.getByRole('link', { name: 'Use a sample statement' }).click();
  await p.locator('.pv').waitFor();
  await p.getByRole('button', { name: 'Find my subscriptions' }).click();
};

describe('experiment page: account, ads, offer, cancel', () => {
  it('needs an account first: consent is required, contact is optional and passed on', async () => {
    const { p, m } = await openApp();
    await p.locator('#a-email').waitFor();
    expect(await p.locator('h2').first().innerText()).toBe('Create your account');
    await signUp(p, { consent: false });
    expect(await p.locator('.err').innerText()).toContain('tick the box');
    expect(m.signups).toHaveLength(0);                       // nothing is sent before consent
    await p.locator('#a-pw').fill('short'); await p.getByRole('button', { name: 'Create account' }).click();
    expect(await p.locator('.err').innerText()).toContain('8 characters');
    await p.locator('#a-pw').fill('correct horse battery'); await p.locator('#a-consent').check(); await p.locator('#a-contact').check();
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(m.signups[0]).toMatchObject({ email: 'ada@example.org', returnSecureToken: true });
    expect(m.sessionBodies[0]).toEqual({ contactOk: true });
    expect(await p.locator('#acct').innerText()).toContain('ada@example.org');
    expect(await p.locator('#acct').innerText()).not.toMatch(/ad-free|false/i);   // no badge, and no stray text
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
    const { p, m } = await openApp({ loggedIn: true });
    await sample(p);
    await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: true, arm: 'p390', priceChf: 3.9 })));   // "after paying" (Stripe is mocked)
    await p.locator('a.offer').click();
    await p.waitForURL(/checkout=success/);                      // no questionnaire in between: straight to checkout
    expect(types(m)).toEqual(expect.arrayContaining(['offer_clicked', 'checkout_started']));
    expect(types(m)).not.toContain('survey');
    expect(m.events.find((e) => e.type === 'offer_clicked')!.props).toEqual({ where: 'ad_video' });
    await p.locator('#modal h2', { hasText: 'Thank you, ads are off' }).waitFor({ timeout: 15_000 });
    expect(await p.locator('#acct').innerText()).toMatch(/ad-free/i);
    expect(await p.locator('input[name=too_expensive]').count()).toBe(0);   // the old pre-payment questions are gone
    expect(await p.locator('input[name=price_feel]').count()).toBe(0);      // replaced by the two price questions
    await p.locator('#s-bargain').fill('2,5'); await p.locator('#s-dear').fill('5.50');   // a comma works too
    await p.locator('input[name=reason][value=ads]').check();
    await p.locator('#s-comment').fill('Add PDF upload');
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'survey')?.props).toEqual({ paid: true, bargain_chf: 2.5, too_expensive_chf: 5.5, reason: 'ads', comment: 'Add PDF upload' });
    await p.context().close();
  });

  it('the price questions check their input; the options fit inside the white window', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await sample(p);
    await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: true, arm: 'p390', priceChf: 3.9 })));
    await p.locator('a.offer').click();
    await p.waitForURL(/checkout=success/);
    await p.locator('#s-bargain').waitFor({ timeout: 15_000 });
    await p.locator('#s-bargain').fill('abc'); await p.getByRole('button', { name: 'Send' }).click();
    expect(await p.locator('.modal .err').innerText()).toContain('Enter a price in CHF');
    await p.locator('#s-bargain').fill('6'); await p.locator('#s-dear').fill('4'); await p.getByRole('button', { name: 'Send' }).click();
    expect(await p.locator('.modal .err').innerText()).toContain('should be lower');
    expect(types(m)).not.toContain('survey');
    // every option sits inside the window (the screenshot bug: the last option stuck out on the right)
    const box = await p.locator('.modal').boundingBox(); const radios = await p.locator('.radio').all();
    expect(radios.length).toBe(4);
    for (const r of radios) { const b = (await r.boundingBox())!; expect(b.x + b.width).toBeLessThanOrEqual(box!.x + box!.width); expect(b.x).toBeGreaterThanOrEqual(box!.x); }
    await p.context().close();
  });

  it('someone who leaves the checkout without paying gets the two price questions too', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();   // let the first load finish logging in before leaving the page
    await p.goto(base + '/?checkout=cancel');
    await p.locator('#modal h2', { hasText: 'No problem' }).waitFor({ timeout: 15_000 });
    expect(await p.locator('.radio').count()).toBe(0);            // no "what made you pay": they did not pay
    await p.locator('#s-bargain').fill('2'); await p.locator('#s-dear').fill('4');
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => m.events.find((e) => e.type === 'survey')?.props).toEqual({ paid: false, comment: '', bargain_chf: 2, too_expensive_chf: 4 });
    expect(types(m)).toContain('checkout_cancelled');
    await p.context().close();
  });

  it('a guess is asked before the results, sent, compared with what is found, and not asked again', async () => {
    const { p, m } = await openApp({ loggedIn: true, guess: true });
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await p.locator('#modal h2', { hasText: 'One guess before your results' }).waitFor();
    expect(m.audits).toHaveLength(0);                                      // nothing is read before the guess is answered or skipped
    await p.locator('#g-count').fill('3.5'); await p.getByRole('button', { name: 'Show my results' }).click();
    expect(await p.locator('.err').innerText()).toContain('whole number');
    await p.locator('#g-count').fill('3'); await p.locator('#g-total').fill('40,5');
    await p.getByRole('button', { name: 'Show my results' }).click();
    await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    await expect.poll(() => m.events.find((e) => e.type === 'guess')?.props).toEqual({ guess_count: 3, guess_chf: 40.5 });
    await expect.poll(() => m.events.find((e) => e.type === 'guess_result')?.props).toEqual({ found_count: 2, found_chf: 268.9 });   // Netflix 18.90 and Equinox 250 from the mocked reply
    expect(types(m).indexOf('guess')).toBeLessThan(types(m).indexOf('guess_result'));
    expect(await p.evaluate(() => localStorage.getItem('sz-guess-ada@example.org'))).toBe('1');
    await p.context().close();
  });

  it('the guess can be skipped: the skip is recorded and no comparison is sent', async () => {
    const { p, m } = await openApp({ loggedIn: true, guess: true });
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('.row').first().waitFor();
    await expect.poll(() => m.events.find((e) => e.type === 'guess')?.props).toEqual({ skipped: true });
    expect(types(m)).not.toContain('guess_result');
    await p.context().close();
  });

  it('after the results: which subscriptions are rarely used (with their cost), validated, sent once, and then not offered again', async () => {
    const { p, m } = await openApp({ loggedIn: true });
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
    const { p, m } = await openApp({ loggedIn: true });
    await sample(p);
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByRole('button', { name: 'Not now' }).click();
    expect(await p.locator('#habits').isHidden()).toBe(true);
    expect(types(m)).not.toContain('habits');                              // nothing is sent for "not now"
    await p.context().close();
  });

  it('the questions after payment can be skipped, and the skip is recorded', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await sample(p);
    await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: true, arm: 'p390', priceChf: 3.9 })));
    await p.locator('a.offer').click();
    await p.waitForURL(/checkout=success/);
    await p.getByRole('button', { name: 'Skip' }).click({ timeout: 15_000 });
    await expect.poll(() => m.events.find((e) => e.type === 'survey')?.props).toEqual({ skipped: true, paid: true });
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
    expect(await free.p.locator('#acct').innerText()).toMatch(/ad-free/i);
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
    await b.p.getByRole('link', { name: 'Log out' }).click();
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
  /** Netflix on the given days: the on-device anonymizer needs a payment that repeats to keep anything. */
  const nf = (...dates: string[]) => 'Date,Description,Amount\n' + dates.map((d) => d + ',NETFLIX.COM,-18.90').join('\n') + '\n';
  const read = async (p: Page) => { await p.getByRole('button', { name: 'Read my statement' }).click(); await p.locator('.pv').waitFor(); await p.getByRole('button', { name: 'Find my subscriptions' }).click(); };

  it('several statements: add, remove, refuse a non-statement and a duplicate; read on the device, only the anonymized list is sent', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.locator('#f-file').setInputFiles([csv('january.csv', nf('2025-12-14', '2026-01-14')), csv('february.csv', nf('2026-02-14')), { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('png') }]);
    await p.locator('.files li').nth(1).waitFor();
    expect(await p.locator('.files .fname').allInnerTexts()).toEqual(['january.csv', 'february.csv']);
    expect(await p.locator('.err').innerText()).toContain('photo.png is not a CSV or PDF file');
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
    expect(await p.locator('.pv').innerText()).toContain('NETFLIX.COM');
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(m.audits[0]!.csvs).toHaveLength(1);                           // both files, merged into one anonymized list
    const sent = m.audits[0]!.csvs![0]!;
    expect(sent.split('\n')[0]).toBe('Date,Description,Amount,Currency');
    expect(sent).toContain('2026-01-14'); expect(sent).toContain('2026-03-14');
    expect(sent).not.toMatch(/4521|1234|LOHN|ACME|1181|Saldo/);
    expect(types(m)).toContain('privacy_review');
    await p.context().close();
  });

  it('the user can stop (nothing is sent) or untick a payment (it is not sent)', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.locator('#f-file').setInputFiles([csv('a.csv', 'Date,Description,Amount\n' + ['06', '07', '08'].map((x) => `2026-${x}-06,NETFLIX.COM,-18.90\n2026-${x}-09,SPOTIFY,-12.95`).join('\n'))]);
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Stop, send nothing' }).click();
    expect(m.audits).toHaveLength(0);
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.pv-list label', { hasText: 'SPOTIFY' }).locator('input').uncheck();
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(m.audits[0]!.csvs![0]).toContain('NETFLIX'); expect(m.audits[0]!.csvs![0]).not.toContain('SPOTIFY');
    await p.context().close();
  });

  it('at most 5 files, and an unreadable file is named by its file name before anything is sent', async () => {
    const { p, m } = await openApp({ loggedIn: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.locator('#f-file').setInputFiles(Array.from({ length: 6 }, (_, i) => csv(`m${i + 1}.csv`, i === 1 ? 'just some text\nnothing to read here\n' : nf(`2026-0${i + 1}-14`))));
    await p.locator('.files li').nth(4).waitFor();
    expect(await p.locator('.files li').count()).toBe(5);
    expect(await p.locator('.err').innerText()).toContain('up to 5 files');
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.err').waitFor();
    expect(await p.locator('.err').innerText()).toMatch(/^m2\.csv: Could not find/);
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
    await p.locator('#f-file').setInputFiles([csv('a.csv', nf('2025-12-14', '2026-01-14'))]);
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
    await p.locator('#f-file').setInputFiles([csv('b.csv', nf('2026-02-14', '2026-03-14'))]);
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
