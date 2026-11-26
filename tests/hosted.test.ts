import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pages from '../public/cancel-pages.json' with { type: 'json' };
import { handleAudit, SYSTEM, type ModelCall } from '../src/hosted/audit-handler.js';
import { lookupCancelPage } from '../src/hosted/cancel-pages.js';

const CSV = [
  'Booking date;Account;IBAN;Description;Balance;Amount',
  '2026-09-03;Main;CH93 0076 2011 6238 5295 7;NETFLIX.COM 800 1234567;1200.5;-18.90',
  '2026-10-03;Main;CH93 0076 2011 6238 5295 7;NETFLIX.COM 800 7654321;1190.0;-18.90',
  '2026-09-12;Main;CH93 0076 2011 6238 5295 7;EQUINOX ZURICH;1100.0;-250.00',
  '2026-10-12;Main;CH93 0076 2011 6238 5295 7;EQUINOX ZURICH;900.0;-250.00',
].join('\n');
const reply = (subs: unknown[]) => JSON.stringify({ currency: 'CHF', subscriptions: subs });
const model = (subs: unknown[], seen: string[] = []): ModelCall => async (_s, user) => { seen.push(user); return { text: reply(subs), costUsd: 0.01 }; };
const req = (body: unknown, headers: Record<string, string> = {}) => new Request('http://x/api/audit', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers });

describe('cancel-pages data', () => {
  it('is well formed: unique names, valid patterns, https pages for online services', () => {
    expect(new Set(pages.map((p) => p.name)).size).toBe(pages.length);
    for (const p of pages) {
      expect(() => new RegExp(p.match, 'i')).not.toThrow();
      const url = (p as { url?: string }).url;
      if (p.how === 'online') { if (url) expect(url).toMatch(/^https:\/\/\S+$/); } else expect(url).toBeUndefined();
    }
  });
  it('finds services from statement wording, and says nothing for unknown ones', () => {
    expect(lookupCancelPage('NETFLIX.COM')?.name).toBe('Netflix');
    expect(lookupCancelPage('Spotify AB Stockholm')?.name).toBe('Spotify');
    expect(lookupCancelPage('Disney Plus')?.name).toBe('Disney+');
    expect(lookupCancelPage('Equinox Zurich')?.how).toBe('in-person');
    expect(lookupCancelPage('SiriusXM')?.how).toBe('phone');
    expect(lookupCancelPage('Local bakery')).toBeNull();
  });
});

describe('POST /api/audit (hosted)', () => {
  it('strips the statement before the model sees it, and takes links from our data, not the model', async () => {
    const seen: string[] = [];
    const res = await handleAudit(req({ csv: CSV }), {}, model([
      { name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-03', cancelUrl: 'https://evil.example/phish' },
      { name: 'Equinox', amount: 250, cycle: 'month', lastCharge: '2026-10-12' },
      { name: 'Unknown Gym', amount: 30, cycle: 'month', lastCharge: null },
    ], seen));
    expect(res.status).toBe(200);
    expect(seen[0]).not.toMatch(/CH93|Main|1200|1190|800 1234567/);   // account data and references never leave
    expect(seen[0]).toContain('NETFLIX.COM');
    const body = await res.json() as { subs: { name: string; cancelUrl: string | null; how: string | null; hint: string | null }[] };
    expect(body.subs[0]).toMatchObject({ name: 'Netflix', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online' });
    expect(JSON.stringify(body)).not.toContain('evil.example');
    expect(body.subs[1]).toMatchObject({ name: 'Equinox', cancelUrl: null, how: 'in-person' });
    expect(body.subs[1]!.hint).toMatch(/certified mail/);
    expect(body.subs[2]).toMatchObject({ name: 'Unknown Gym', cancelUrl: null, how: null });
  });

  it('asks the model for subscriptions only, not shops or transport', () => {
    expect(SYSTEM).toMatch(/supermarkets/);
    expect(SYSTEM).toMatch(/ONLY one JSON object/);
  });

  it('needs the access code when one is set, and not otherwise', async () => {
    const env = { ACCESS_CODE: 'class-code-1' };
    expect((await handleAudit(req({ csv: CSV }), env, model([]))).status).toBe(401);
    expect((await handleAudit(req({ csv: CSV }, { 'x-access-code': 'nope' }), env, model([]))).status).toBe(401);
    expect((await handleAudit(req({ csv: CSV }, { 'x-access-code': 'class-code-1' }), env, model([{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: null }]))).status).toBe(200);
  });

  it('answers clearly to bad input, without calling the model', async () => {
    let called = 0;
    const spy: ModelCall = async () => { called++; return { text: reply([]), costUsd: 0 }; };
    expect((await handleAudit(req('not json'), {}, spy)).status).toBe(400);
    expect((await handleAudit(req({}), {}, spy)).status).toBe(400);
    expect((await handleAudit(req({ csv: 'a,b,c\n1,2,3\n' }), {}, spy)).status).toBe(400);              // unknown columns: nothing is sent
    expect((await handleAudit(req({ csv: 'x'.repeat(1_000_001) }), {}, spy)).status).toBe(413);
    expect((await handleAudit(req({ csv: 'Date,Description,Amount\n2026-10-03,One-off shop,-9.90\n' }), {}, spy)).status).toBe(422);   // nothing repeats
    expect(called).toBe(0);
  });

  it('says so when no model is configured, and hides model errors', async () => {
    expect((await handleAudit(req({ csv: CSV }), {}, null)).status).toBe(503);
    const boom: ModelCall = async () => { throw new Error('secret upstream detail'); };
    const res = await handleAudit(req({ csv: CSV }), {}, boom);
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain('secret upstream detail');
  });
});

describe('hosted page (real browser, mocked statement reader)', () => {
  let server: Server, base: string, browser: Browser;
  const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
  beforeAll(async () => {
    server = createServer((rq, rs) => {
      const path = rq.url === '/' ? '/index.html' : (rq.url ?? '/').split('?')[0]!;
      const file = join(process.cwd(), 'public', path);
      if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  });
  afterAll(async () => { await browser.close(); server.close(); });

  it('manual entry -> Cancel -> confirmation -> checklist with the real cancel page -> marked done', async () => {
    const p = await browser.newPage(); const errs: string[] = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.route('**/api/audit', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ needsCode: false }) }));
    await p.goto(base);
    await p.getByRole('button', { name: 'Enter manually' }).click();
    await p.locator('#m-name').fill('Netflix'); await p.locator('#m-amount').fill('18,90');
    await p.getByRole('button', { name: 'Add', exact: true }).click();
    await p.getByRole('button', { name: 'Cancel' }).first().click();
    expect(await p.locator('#modal h2').innerText()).toBe('Cancel Netflix?');
    expect(await p.locator('#modal').innerText()).toContain('Do you really want to cancel your Netflix subscription (CHF 18.90 per month)?');
    await p.getByRole('button', { name: 'No, keep it' }).click();
    expect(await p.locator('.row').first().innerText()).not.toContain('Cancelled');   // "No" changes nothing
    await p.getByRole('button', { name: 'Cancel' }).first().click();
    await p.getByRole('button', { name: 'Yes, show me how' }).click();
    expect(await p.getByRole('link', { name: 'Open the account page' }).getAttribute('href')).toBe('https://www.netflix.com/cancelplan');
    expect(await p.locator('#modal').innerText()).not.toMatch(/\bfalse\b/);
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    expect(await p.locator('.row').first().innerText()).toContain('Done');
    expect(errs).toEqual([]);
    await p.close();
  });

  it('a statement result with a service that cannot be cancelled online shows the right advice, no cancel link', async () => {
    const p = await browser.newPage();
    await p.route('**/api/audit', (r) => r.request().method() === 'GET'
      ? r.fulfill({ contentType: 'application/json', body: JSON.stringify({ needsCode: false }) })
      : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ currency: 'CHF', stats: { seconds: 12 }, subs: [{ id: 's0', name: 'Equinox', amount: 250, cycle: 'month', lastCharge: '2026-10-12', cancelUrl: null, how: 'in-person', hint: 'Cancel in person or by certified mail, and check the notice period in your contract.' }] }) }));
    await p.goto(base);
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('.row').first().waitFor();
    expect(await p.locator('#foot').innerText()).toContain('Read in 12 s');
    await p.getByRole('button', { name: 'Cancel' }).first().click();
    await p.getByRole('button', { name: 'Yes, show me how' }).click();
    const txt = await p.locator('#modal').innerText();
    expect(txt).toContain('certified mail');
    expect(txt).toContain('contract');
    expect(await p.getByRole('link', { name: 'Open the account page' }).count()).toBe(0);
    expect(await p.getByRole('link', { name: 'Search how to cancel' }).count()).toBe(1);
    await p.close();
  });

  it('asks for the access code when the site needs one, and says when it is wrong', async () => {
    const p = await browser.newPage();
    await p.route('**/api/audit', (r) => r.request().method() === 'GET'
      ? r.fulfill({ contentType: 'application/json', body: JSON.stringify({ needsCode: true }) })
      : r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Wrong or missing access code.' }) }));
    await p.goto(base);
    await p.locator('#f-code').waitFor();
    await p.locator('#f-code').fill('wrong');
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('.err').waitFor();
    expect(await p.locator('.err').innerText()).toContain('Wrong or missing access code');
    await p.close();
  });
});
