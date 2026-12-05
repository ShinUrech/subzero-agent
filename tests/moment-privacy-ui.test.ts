import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';

// Moment "privacy": the feedback strip on the privacy review screen (public/moments/privacy.js, hook opts.feedback of SZPrivacy.redactedPanel, app.js readRedacted).
// With the box ticked the statement is read by the redactor on this device; only the redacted statement is sent (body { statement }, x-anon-mode: clean).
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
interface Audit { body: Record<string, unknown>; headers: Record<string, string> }
async function openApp(o: Opts = {}): Promise<{ p: Page; events: Ev[]; audits: Audit[] }> {
  const events: Ev[] = [], audits: Audit[] = [];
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
  await p.route('**/api/audit', (r) => { audits.push({ body: JSON.parse(r.request().postData() ?? '{}'), headers: r.request().headers() }); return r.fulfill(ok({ currency: 'CHF', stats: { seconds: 1 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }] })); });
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1'));
  await p.reload();
  await p.getByRole('button', { name: 'Read my statement' }).waitFor();
  return { p, events, audits };
}
const review = async (p: Page) => { await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click(); await p.locator('.pv').waitFor(); };
/** The holder's name, typed for the on-device removal: needed for an own file, not for the sample. */
const typeName = (p: Page, name = 'Laura Meier') => p.locator('#f-name').fill(name);
/** An own statement with the holder's name and IBAN in it. */
const OWN = ['Konto: CH93 0076 2011 6238 5295 7', 'Inhaber: Laura Meier', 'Date,Description,Amount', '2026-08-14,NETFLIX.COM,-18.90', '2026-09-14,NETFLIX.COM,-18.90', '2026-10-14,NETFLIX.COM,-18.90',
  '2026-08-20,TWINT an Laura Meier,-20.00', '2026-09-03,COOP BERN,-37.09', '2026-08-25,SPOTIFY,-12.95', '2026-09-25,SPOTIFY,-12.95', '2026-10-25,SPOTIFY,-12.95'].join('\n') + '\n';
const reviewOwn = async (p: Page) => {
  await p.locator('#f-anon').check(); await typeName(p);
  await p.locator('#f-file').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(OWN) });
  await p.getByRole('button', { name: 'Read my statement' }).click();
  await p.locator('.pv').waitFor();
};
const strip = (p: Page) => p.locator('.pv #pv-feedback');
const mp = (events: Ev[]) => events.filter((e) => e.type === 'm_privacy').map((e) => e.props);

describe('moment privacy: the strip on the review screen', () => {
  it('both screens carry the strip, it is part of the screen (not a step), and an answer is sent with the account\'s screen', async () => {
    for (const variant of ['review', 'summary'] as const) {
      const { p, events } = await openApp({ session: { variant } });
      await review(p);
      await strip(p).locator('.mm-strip').waitFor();
      expect(await p.locator('.pv').getAttribute('data-variant')).toBe(variant);                  // the screen shown is the account's screen
      expect(await p.locator('.pv-exact').count()).toBe(variant === 'review' ? 1 : 0);
      expect(await p.locator('#modal .pv + .btns, #modal .btns').last().getByRole('button', { name: 'Find my subscriptions' }).isEnabled()).toBe(true);   // not blocked
      expect(await strip(p).getByRole('radio').count()).toBe(15);                                // three questions of five
      expect(await strip(p).locator('fieldset').evaluateAll((f) => f.map((x) => x.getAttribute('data-q')))).toEqual(['l_priv_understand', 'l_priv_trust', 'l_priv_see']);
      expect(await p.locator('#modal h2').first().textContent()).toBe('Check what leaves your device');   // still the same screen: no extra step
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

    const other = await openApp({ session: { done: ['signup', 'guess', 'sample', 'privacy'] } });   // sample: the why-the-sample question (Dec 2026) is answered too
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

describe('the redacted review screen (opt-in): same in both variants apart from the exact text, and what is recorded and sent', () => {
  /** The screen as markup, without the one designed difference ("Show exactly what will be sent") and the variant name itself. */
  const chrome = (p: Page) => p.evaluate(() => {
    const m = document.getElementById('modal')!.cloneNode(true) as HTMLElement;
    m.querySelectorAll('.pv-exact').forEach((e) => e.remove());
    m.querySelector('.pv')!.removeAttribute('data-variant');
    return m.innerHTML;
  });
  const pr = (events: Ev[]) => events.filter((e) => e.type === 'privacy_review').map((e) => e.props);

  it('review and summary show the same heading, summary, strip and buttons; only review has "Show exactly what will be sent"', async () => {
    for (const own of [false, true]) {
      const seen: Record<string, string> = {};
      for (const variant of ['review', 'summary'] as const) {
        const { p } = await openApp({ session: { variant } });
        await (own ? reviewOwn(p) : review(p));
        await strip(p).locator('.mm-strip').waitFor();
        expect(await p.locator('.pv').getAttribute('data-variant')).toBe(variant);
        expect(await p.locator('#modal h2').first().textContent()).toBe('Check what leaves your device');
        expect(await p.getByText('Show exactly what will be sent').count()).toBe(variant === 'review' ? 1 : 0);
        expect(await p.locator('.pv .pv-gone').innerText()).toMatch(own ? /Name \(2 places\)[\s\S]*Account number/ : /no personal details/);
        expect(await p.locator('#modal button').evaluateAll((b) => b.map((x) => x.textContent))).toEqual(expect.arrayContaining(['Find my subscriptions', 'Stop, send nothing']));
        seen[variant] = await chrome(p);
        await p.context().close();
      }
      expect(seen.summary, own ? 'own file' : 'sample').toBe(seen.review);
    }
  });

  it('the review variant shows the redacted text with tags on request; the typed name is never shown in it', async () => {
    const { p } = await openApp({ session: { variant: 'review' } });
    await reviewOwn(p);
    await p.getByText('Show exactly what will be sent').click();
    const text = await p.locator('.pv-exact pre').innerText();
    expect(text).toContain('NETFLIX.COM');
    expect(text).toContain('[NAME]'); expect(text).toContain('[ACCOUNT NO]');
    expect(text).not.toMatch(/Laura|Meier|6238/);
    await p.context().close();
  });

  it('continue: privacy_review carries the contract props (counts only), the strip answer is sent, and only the redacted statement leaves the page', async () => {
    for (const variant of ['review', 'summary'] as const) {
      const { p, events, audits } = await openApp({ session: { variant } });
      await reviewOwn(p);
      expect(await p.locator('#f-name').inputValue()).toBe('');                                  // the name was used and is gone, even from the field
      if (variant === 'review') await p.getByText('Show exactly what will be sent').click();
      await strip(p).locator('[data-q=l_priv_trust]').getByRole('radio', { name: /^4, / }).check();
      await strip(p).getByRole('button', { name: 'Send feedback' }).click();
      await expect.poll(() => mp(events)).toEqual([{ l_priv_trust: 4, variant, anon_mode: 'clean' }]);
      await p.getByRole('button', { name: 'Find my subscriptions' }).click();
      await p.locator('.adframe').waitFor();
      const props = pr(events);
      expect(props).toEqual([{ anon_mode: 'clean', variant, rows_read: 8, rows_sent: 8, kind: 'csv', sample: false, opened_rows: variant === 'review', redacted: 'account 1, name 2', ocr: false, name_in_text: true, holder_auto: expect.any(Boolean) }]);
      expect(Object.keys(props[0]!).length).toBeLessThanOrEqual(12);
      expect(audits).toHaveLength(1);
      const a = audits[0]!;
      expect(Object.keys(a.body)).toEqual(['statement']);                                          // contract 1: one string, no csv/csvs/spending
      expect(a.headers['x-anon-mode']).toBe('clean');
      expect(a.headers['content-type']).toContain('application/json');
      expect(a.headers.authorization).toBe('Bearer tok-u1');
      const statement = a.body.statement as string;
      expect(statement).toContain('NETFLIX.COM'); expect(statement).toContain('TWINT an [NAME]'); expect(statement).toContain('[ACCOUNT NO]');
      const leaks = /Laura|Meier|6238/;
      expect(statement).not.toMatch(leaks);
      expect(JSON.stringify(events)).not.toMatch(leaks);
      expect(JSON.stringify(a.headers)).not.toMatch(leaks);
      expect(await p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toMatch(leaks);
      await p.context().close();
    }
  });

  it('the sample needs no name: continue records sample true; stop records only { anon_mode, stopped, sample, variant } and sends nothing', async () => {
    for (const variant of ['review', 'summary'] as const) {
      const { p, events, audits } = await openApp({ session: { variant } });
      await review(p);
      await p.getByRole('button', { name: 'Stop, send nothing' }).click();
      await p.locator('#veil').waitFor({ state: 'hidden' });
      expect(pr(events)).toEqual([{ anon_mode: 'clean', stopped: true, sample: true, variant }]);
      expect(audits).toHaveLength(0);
      await review(p);
      await p.getByRole('button', { name: 'Find my subscriptions' }).click();
      await p.locator('.adframe').waitFor();
      expect(pr(events)[1]).toEqual({ anon_mode: 'clean', variant, rows_read: 57, rows_sent: 57, kind: 'csv', sample: true, opened_rows: false, redacted: '', ocr: false, name_in_text: false, holder_auto: false });
      expect(Object.keys(audits[0]!.body)).toEqual(['statement']);
      expect(audits[0]!.headers['x-anon-mode']).toBe('clean');
      await p.context().close();
    }
  });

  it('an own file without a name is not read or sent; the name field shows only while the box is ticked', async () => {
    const { p, events, audits } = await openApp();
    expect(await p.locator('#f-name').isVisible()).toBe(false);
    await p.locator('#f-anon').check();
    expect(await p.locator('#f-name').isVisible()).toBe(true);
    expect(await p.locator('label[for=f-name]').count()).toBe(1);
    await p.locator('#f-file').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(OWN) });
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.getByText('Type your name first (it is removed on this device).').waitFor();
    expect(await p.locator('.pv').count()).toBe(0);
    expect(audits).toHaveLength(0);
    expect(pr(events)).toEqual([]);
    await p.locator('#f-anon').uncheck();
    expect(await p.locator('#f-name').isVisible()).toBe(false);
    await p.context().close();
  });
});
