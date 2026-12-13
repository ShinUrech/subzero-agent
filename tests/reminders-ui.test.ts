import { readFileSync } from 'node:fs';
import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';
import { openAccount } from './helpers/account.js';

// The Renewals list on the subscription list, the calendar file, and the e-mail toggle in the account sheet (public/reminders.js). Static files from public/; the API is answered by the test.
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
const pad = (n: number) => String(n).padStart(2, '0');
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** A monthly subscription that renews `inDays` days from now (a little later when the day would be past the 28th, where a month before it is not the same day): its last charge, and the days it really is. */
function monthly(name: string, inDays: number, amount = 10) {
  for (let n = inDays; ; n++) {
    const r = new Date(); r.setHours(12, 0, 0, 0); r.setDate(r.getDate() + n);
    if (r.getDate() > 28) continue;
    const last = new Date(r.getFullYear(), r.getMonth() - 1, r.getDate());
    return { row: { name, amount, cycle: 'month', currency: 'CHF', lastCharge: local(last), manual: false, cancelled: false, sample: false, how: null, hint: null, cancelUrl: null }, days: n };
  }
}
interface Mock { events: { type: string; props: Record<string, unknown> }[]; prefs: Record<string, unknown>[]; session: Record<string, unknown>; prefsReply?: { status: number; body: unknown } }

async function openApp(opts: { config?: Record<string, unknown>; session?: Record<string, unknown>; subs?: unknown[] } = {}): Promise<{ p: Page; m: Mock }> {
  const m: Mock = { events: [], prefs: [], session: { email: 'ada@example.org', arm: 'p390', priceChf: 3.9, adFree: false, emailVerified: true, reminders: { enabled: false, daysBefore: 3 }, ...momentsSession(), ...opts.session } };
  const p = await (await browser.newContext({ acceptDownloads: true })).newPage();
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key', ...opts.config })));
  await p.route('**/api/session', (r) => r.fulfill(ok(m.session)));
  await p.route('**/api/event', (r) => { m.events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs?reminders=prefs', (r) => {
    const b = JSON.parse(r.request().postData() ?? '{}'); m.prefs.push(b);
    if (m.prefsReply) return r.fulfill(ok(m.prefsReply.body, m.prefsReply.status));
    const cur = m.session.reminders as { enabled: boolean; daysBefore: number };
    return r.fulfill(ok({ reminders: { enabled: b.enabled ?? cur.enabled, daysBefore: b.daysBefore ?? cur.daysBefore } }));
  });
  await p.route('**/api/subs', (r) => r.fulfill(ok({ subs: opts.subs ?? [] })));
  await p.goto(base);
  await p.evaluate(() => { localStorage.setItem('sz-rt', 'rt-1'); });
  await p.reload();
  await p.locator('.row').first().waitFor();
  return { p, m };
}
const sheet = (p: Page) => p.locator('#modal');
const names = (p: Page) => p.locator('.remind-list .remind-name').allInnerTexts();

describe('Renewals list and calendar file (every user, e-mail or not)', () => {
  const a = monthly('Gym', 20, 49), b = monthly('Netflix', 2, 18.9), c = monthly('Spotify', 5, 12.95);
  const subs = [a.row, b.row, c.row, { ...monthly('Dated never', 3).row, lastCharge: null }, { ...monthly('Gone', 1).row, cancelled: true }];

  it('lists renewals soonest first with "Renews in N days", marks the ones inside the lead time, and a changed lead time marks more', async () => {
    const { p } = await openApp({ subs });
    await p.locator('.remind').waitFor();
    expect((await names(p)).map((t) => t.replace(/\s*soon$/i, ''))).toEqual(['Netflix', 'Spotify', 'Gym']);
    const text = await p.locator('.remind-list').innerText();
    expect(text).toContain(b.days === 1 ? 'Renews tomorrow' : 'Renews in ' + b.days + ' days');
    expect(text).toContain('CHF 18.90');
    expect(await p.locator('.remind-list li.soon').count()).toBe(b.days <= 3 ? 1 : 0);   // default: 3 days ahead
    expect(await p.locator('.remind-list li.soon .remind-tag').allInnerTexts()).toEqual(b.days <= 3 ? ['SOON'] : []);
    await p.locator('#remind-lead').selectOption('7');
    expect(await p.locator('.remind-list li.soon').count()).toBe([b, c, a].filter((x) => x.days <= 7).length);
    await p.locator('#remind-lead').selectOption('1');
    expect(await p.locator('.remind-list li.soon').count()).toBe([b, c, a].filter((x) => x.days <= 1).length);
    expect(await p.locator('.remind').innerText()).toContain('1 subscription has no usable charge date');   // the cancelled one is not mentioned, the undated one is
    expect(await p.locator('.remind').innerText()).not.toContain('Gone');
    await p.context().close();
  });

  it('the calendar file is made on the device (no request), has the events and the alarm, and logs a lightweight event', async () => {
    const { p, m } = await openApp({ subs });
    const requests: string[] = []; p.on('request', (r) => requests.push(r.url()));
    const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Download calendar file (.ics)' }).click()]);
    expect(dl.suggestedFilename()).toBe('subzero-renewals.ics');
    const text = readFileSync(await dl.path()!, 'utf8');
    expect(text).toContain('BEGIN:VCALENDAR'); expect(text).toContain('SUMMARY:Netflix renews (CHF 18.90)'); expect(text).toContain('SUMMARY:Gym renews (CHF 49.00)');
    expect(text).not.toContain('Dated never'); expect(text).not.toContain('Gone');
    expect(text).toContain('TRIGGER:-P2DT15H');
    await p.waitForTimeout(150);
    expect(requests.filter((u) => !u.includes('/api/event'))).toEqual([]);   // nothing else leaves the device
    expect(m.events.filter((e) => e.type === 'ics_download')).toEqual([{ type: 'ics_download', props: { subs: 3 } }]);
    await p.context().close();
  });

  it('no panel without a subscription that is still active; the list rows are unchanged', async () => {
    const { p } = await openApp({ subs: [{ ...monthly('Gone', 1).row, cancelled: true }] });
    expect(await p.locator('.remind').count()).toBe(0);
    expect(await p.locator('.row').count()).toBe(1);
    await p.context().close();
  });
});

describe('E-mail reminders in the account sheet', () => {
  const subs = [monthly('Netflix', 2).row];
  it('not switched on: says so plainly, no toggle, and the list and calendar still work', async () => {
    const { p } = await openApp({ subs });   // /api/config has no emailReminders
    await openAccount(p);
    expect(await sheet(p).locator('#remind-off').innerText()).toBe('E-mail reminders are not switched on yet; the in-app list and calendar file still work.');
    expect(await sheet(p).locator('#remind-on').count()).toBe(0);
    await p.keyboard.press('Escape');
    expect(await p.locator('.remind-list li').count()).toBe(1);
    await p.context().close();
  });

  it('a guest: honest about having no e-mail address, no toggle', async () => {
    const { p } = await openApp({ subs, config: { emailReminders: true }, session: { guest: true, email: '' } });
    await openAccount(p);
    expect(await sheet(p).locator('#remind-guest').innerText()).toContain('no e-mail address to send reminders to');
    expect(await sheet(p).locator('#remind-on').count()).toBe(0);
    await p.keyboard.press('Escape');
    expect(await p.locator('.remind-list li').count()).toBe(1);   // the in-app list still works for a guest
    await p.context().close();
  });

  it('configured and confirmed: off by default; the toggle and the lead time are saved on the account and logged without personal data', async () => {
    const { p, m } = await openApp({ subs, config: { emailReminders: true } });
    await openAccount(p);
    const box = sheet(p).getByLabel('E-mail me before a subscription renews');
    expect(await box.isChecked()).toBe(false);
    expect(await sheet(p).locator('#remind-days').inputValue()).toBe('3');
    await box.check();
    await sheet(p).locator('#remind-status').filter({ hasText: 'On.' }).waitFor();
    expect(m.prefs).toEqual([{ enabled: true, daysBefore: 3 }]);
    await sheet(p).locator('#remind-days').selectOption('7');
    await sheet(p).locator('#remind-status').filter({ hasText: 'Saved' }).waitFor();
    expect(m.prefs[1]).toEqual({ daysBefore: 7 });
    await box.uncheck();
    await sheet(p).locator('#remind-status').filter({ hasText: 'Off.' }).waitFor();
    expect(m.prefs[2]).toEqual({ enabled: false, daysBefore: 7 });
    expect(m.events.filter((e) => e.type.startsWith('reminders_'))).toEqual([{ type: 'reminders_on', props: { days_before: 3 } }, { type: 'reminders_off', props: { days_before: 7 } }]);
    expect(JSON.stringify(m.events)).not.toContain('ada@example.org');
    await p.context().close();
  });

  it('shows what the account already has (on, 7 days) and takes the lead time for the Renewals list from it', async () => {
    const { p } = await openApp({ subs: [monthly('Netflix', 6).row], config: { emailReminders: true }, session: { reminders: { enabled: true, daysBefore: 7 } } });
    await openAccount(p);
    expect(await sheet(p).getByLabel('E-mail me before a subscription renews').isChecked()).toBe(true);
    expect(await sheet(p).locator('#remind-days').inputValue()).toBe('7');
    await p.keyboard.press('Escape');
    expect(await p.locator('#remind-lead').inputValue()).toBe('7');
    expect(await p.locator('.remind-list li.soon').count()).toBe(1);
    await p.context().close();
  });

  it('an unconfirmed address: the toggle is disabled with the reason; a refused save puts it back and says why', async () => {
    const un = await openApp({ subs, config: { emailReminders: true }, session: { emailVerified: false } });
    await openAccount(un.p);
    expect(await un.p.locator('#modal #remind-on').isDisabled()).toBe(true);
    expect(await un.p.locator('#modal #remind-unverified').innerText()).toContain('Confirm your e-mail address first');
    await un.p.context().close();

    const { p, m } = await openApp({ subs, config: { emailReminders: true } });
    m.prefsReply = { status: 503, body: { error: 'E-mail reminders are not switched on yet.', code: 'off' } };
    await openAccount(p);
    await sheet(p).getByLabel('E-mail me before a subscription renews').check();
    await sheet(p).locator('#remind-status').filter({ hasText: 'not switched on yet' }).waitFor();
    expect(await sheet(p).locator('#remind-on').isChecked()).toBe(false);
    expect(m.events.filter((e) => e.type === 'reminders_on')).toEqual([]);   // nothing happened, nothing logged
    await p.context().close();
  });

  it('looks the same for every price group and plan', async () => {
    const seen: string[] = [];
    for (const session of [{ arm: 'p290', priceChf: 2.9 }, { arm: 'p590', priceChf: 5.9, adFree: true }]) {
      const { p } = await openApp({ subs, config: { emailReminders: true }, session });
      const panel = (await p.locator('.remind').innerText()).replace(/\s+/g, ' ');
      await openAccount(p);
      seen.push(panel + ' | ' + (await sheet(p).locator('#remind-acct').innerText()).replace(/\s+/g, ' '));
      await p.context().close();
    }
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]).not.toMatch(/CHF (2\.90|5\.90|3\.90)|ad-free|premium/i);
  });
});
