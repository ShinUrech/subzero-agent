import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';

// The final check on "Check what leaves your device" (public/privacy.js leakCheck / redactedPanel, public/app.js readRedacted): when the text that would be sent still
// holds an IBAN, phone number, e-mail address, card or AHV number, "Find my subscriptions" is off, the screen says which kind on which line (never the value), and
// nothing is sent. A made-up redactor miss is what trips it (the redactor itself catches these shapes). The server's 422 residual_pii gets a plain message too.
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
interface Audit { body: Record<string, unknown>; headers: Record<string, string> }
const FOUND = { currency: 'CHF', stats: { seconds: 1 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }] };
/** The app, logged in, the privacy moment done, every network call answered by us; `audit` answers POST /api/audit. */
async function openApp(audit: { status: number; body: unknown } = { status: 200, body: FOUND }) {
  const events: Ev[] = [], audits: Audit[] = [];
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const p = await ctx.newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession([]) })));
  await p.route('**/api/event', (r) => { events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.route('**/api/audit', (r) => { audits.push({ body: JSON.parse(r.request().postData() ?? '{}'), headers: r.request().headers() }); return r.fulfill(ok(audit.body, audit.status)); });
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1'));
  await p.reload();
  await p.getByRole('button', { name: 'Read my statement' }).waitFor();
  return { p, events, audits };
}
const OWN = ['Date,Description,Amount', '2026-08-14,NETFLIX.COM,-18.90', '2026-09-14,NETFLIX.COM,-18.90', '2026-10-14,NETFLIX.COM,-18.90', '2026-08-20,TWINT an Anna Keller,-20.00', '2026-09-03,COOP BERN,-37.09'].join('\n') + '\n';
/** The ticked path with an own file read to the review screen. `miss`: what a redactor that missed something would leave in the text (added after the redactor ran). */
async function review(p: Page, miss = '') {
  await p.locator('#f-anon').check();
  if (miss) await p.evaluate(async (extra) => {
    const w = window as unknown as { SZLazy: { load(): Promise<void> }; SZRedact: { redact(i: unknown): { text: string } } };
    await w.SZLazy.load();
    const real = w.SZRedact.redact;
    w.SZRedact.redact = (i) => { const r = real(i); r.text += extra; return r; };
  }, miss);
  await p.locator('#f-file').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(OWN) });
  await p.getByRole('button', { name: 'Read my statement' }).click();
  await p.locator('.pv').waitFor();
}
const passAd = async (p: Page) => { await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click(); };
const send = (p: Page) => p.getByRole('button', { name: 'Find my subscriptions' });
const blocked = (events: Ev[]) => events.filter((e) => e.type === 'redact_blocked').map((e) => e.props);

describe('the final check on the review screen', () => {
  it('a clean statement: Find my subscriptions works, no warning, no redact_blocked event', async () => {
    const { p, events, audits } = await openApp();
    await review(p);
    expect(await p.locator('.pv-leak').count()).toBe(0);
    expect(await send(p).isDisabled()).toBe(false);
    await send(p).click(); await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(audits).toHaveLength(1);
    expect(blocked(events)).toEqual([]);
  });

  it('an IBAN and a phone number still in the text: Send is off, the screen names the kind and the line, never the value, and nothing is sent', async () => {
    const { p, events, audits } = await openApp();
    await review(p, '\n2026-10-20,Twint an +41 79 555 01 23 CH93 0076 2011 6238 5295 7,-5.00');
    const text = await p.locator('.pv-text').innerText();
    const line = text.split('\n').findIndex((l) => /CH93/.test(l)) + 1;   // where the shown text has it
    expect(line).toBeGreaterThan(1);
    expect(await send(p).isDisabled()).toBe(true);
    expect(await send(p).getAttribute('aria-disabled')).toBe('true');
    const alert = p.locator('.pv-leak');
    expect(await alert.getAttribute('role')).toBe('alert');
    const msg = await alert.innerText();
    expect(msg).toContain('Line ' + line + ': an IBAN'); expect(msg).toContain('Line ' + line + ': a phone number');
    expect(msg).toMatch(/cannot continue|cannot spot a name or an address/);
    expect(msg).not.toMatch(/CH93|0076|555|\+41/);
    expect(await p.locator('.pv-exact').getAttribute('open')).not.toBeNull();   // the exact text is open, the offending line marked and numbered
    expect(await p.locator('.pv-ln.bad').count()).toBe(1);
    expect(await p.locator('.pv-ln.bad').innerText()).toContain('CH93');
    await send(p).click({ force: true }).catch(() => {});
    await p.waitForTimeout(100);
    expect(audits).toEqual([]);                                   // nothing was sent
    expect(await p.locator('.pv').count()).toBe(1);                // still on the screen
    expect(blocked(events)).toEqual([{ where: 'device', kinds: 'iban, phone', hits_count: 2, sample: false }]);
    expect(JSON.stringify(blocked(events))).not.toMatch(/CH93|555|0076/);
    expect(events.filter((e) => e.type === 'privacy_review')).toEqual([]);   // it was not "reviewed and continued"
  });

  it('every kind blocks: e-mail, card, AHV number', async () => {
    for (const [extra, kind] of [['\n2026-10-20,Zahlung max.muster@example.ch,-5.00', 'an e-mail address'], ['\n2026-10-20,Karte 5500000000000004 Shop,-5.00', 'a card number'], ['\n2026-10-20,AHV 756.1234.5678.97,-5.00', 'an AHV/AVS number']]) {
      const { p, audits } = await openApp();
      await review(p, extra!);
      expect(await send(p).isDisabled(), kind).toBe(true);
      expect(await p.locator('.pv-leak').innerText(), kind).toContain(kind);
      expect(audits).toEqual([]);
      await p.context().close();
    }
  });

  it('"Stop, send nothing" still works, and the screen can be read again afterwards', async () => {
    const { p, events, audits } = await openApp();
    await review(p, '\n2026-10-20,Twint an +41 79 555 01 23,-5.00');
    await p.getByRole('button', { name: 'Stop, send nothing' }).click();
    await p.locator('.pv').waitFor({ state: 'hidden' });
    expect(audits).toEqual([]);
    expect(events.filter((e) => e.type === 'privacy_review').map((e) => e.props.stopped)).toEqual([true]);
  });

  it('the summary screen (the other group) is stopped the same way: the exact text opens, Send is off', async () => {
    const { p } = await openApp();
    await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession([], { variant: 'summary' }) })));
    await p.reload(); await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await review(p, '\n2026-10-20,Twint an +41 79 555 01 23,-5.00');
    expect(await p.locator('.pv').getAttribute('data-variant')).toBe('summary');
    expect(await send(p).isDisabled()).toBe(true);
    expect(await p.locator('.pv-ln.bad').count()).toBe(1);
  });

  it('the sentence under the box says what the check is, and that it cannot see names or addresses', async () => {
    const { p } = await openApp();
    const note = await p.locator('#f-anon-note').innerText();
    expect(note).toContain('pattern check'); expect(note).toMatch(/IBAN, phone number, e-mail address, card or AHV number/); expect(note).toContain('cannot spot a name or an address');
    await p.locator('#f-anon').uncheck();
    expect(await p.locator('#f-anon-note').innerText()).not.toContain('pattern check');   // the unticked way is as it was
  });
});

describe('the server stops it (422 residual_pii)', () => {
  it('says which kind and line in plain words, never a value, and the person is back on the upload screen', async () => {
    const { p, audits, events } = await openApp({ status: 422, body: { error: 'residual_pii', kinds: ['iban', 'phone'], lines: [3, 9] } });
    await review(p);
    await send(p).click(); await passAd(p);
    const err = p.locator('.err').filter({ hasText: 'last check' }).first();
    await err.waitFor();
    const msg = await err.innerText();
    expect(msg).toContain('an IBAN, a phone number'); expect(msg).toContain('lines 3, 9'); expect(msg).toContain('Remove that line from your file');
    expect(msg).not.toContain('residual_pii');
    expect(audits).toHaveLength(1);
    expect(blocked(events)).toEqual([]);   // the server counts its own blocks (redact_blocked, where: server)
    expect(await p.getByRole('button', { name: 'Read my statement' }).count()).toBe(1);
  });
});
