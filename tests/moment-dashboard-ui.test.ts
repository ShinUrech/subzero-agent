import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryStore, type UserDoc } from '../src/experiment/store.js';
import { handleResults, type Deps } from '../src/experiment/handlers.js';

// Moment "dashboard": the team page /results shows the feedback summaries (docs/MOMENTS.md). Static files from public/, /api/results from a real handler over a MemoryStore.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const NOW = Date.UTC(2026, 11, 10);
const store = new MemoryStore();
const deps: Deps = { store, now: () => NOW, env: { ADMIN_CODE: 'sesame' }, fetch: async () => new Response('{}', { status: 500 }), verify: async () => null };
const addUser = (uid: string, arm: UserDoc['arm'], variant: UserDoc['variant']) => store.users.set(uid, { uid, email: `${uid}@secret.example`, arm, adFree: false, contactOk: true, consentAt: 1, createdAt: 1, variant });
let n = 0;
const ev = (uid: string, type: string, props: Record<string, string | number | boolean | null>) => store.events.push({ uid, arm: store.users.get(uid)!.arm, type, ts: NOW - 5000 + n++, props });

beforeAll(async () => {
  addUser('u1', 'p290', 'review'); addUser('u2', 'p390', 'summary'); addUser('u3', 'p590', 'review');
  ev('u1', 'm_signup', { occupation: 'student', age: '18_24', country: 'ch', banks: 'ubs, wise', tracking: 'none' });
  ev('u2', 'm_signup', { skipped: true });
  ev('u1', 'statement_read', { subs: 4, anon_mode: 'clean' }); ev('u2', 'statement_read', { subs: 3, anon_mode: 'raw' }); ev('u3', 'statement_read', { subs: 3, anon_mode: 'raw' });
  ev('u1', 'm_privacy', { l_priv_understand: 5, l_priv_trust: 4, l_priv_see: 5, variant: 'review', anon_mode: 'clean' });
  ev('u2', 'm_privacy', { l_priv_understand: 3, l_priv_trust: 3, l_priv_see: 2, variant: 'summary', anon_mode: 'clean' });
  ev('u1', 'm_results', { found_count: 4, right_count: 3, wrong_count: 1, price_wrong_count: 0, missed_count: 1, missed: 'Gym membership', l_keep_list: 4, anon_mode: 'clean' });
  ev('u1', 'sub_verdict', { service: 'Uber One', verdict: 'wrong' });
  ev('u1', 'm_cancel', { cancel_pref: 'confirm', l_agent_trust: 3, service: 'Netflix', via: 'agent', outcome: 'cancelled' });
  ev('u1', 'm_price', { plan_choice: 'premium_290', price_bargain: 2, price_too_much: 6, decision: 'paid', paid: true });
  ev('u3', 'm_price', { plan_choice: 'free_ads', price_bargain: 1, price_too_much: 4, decision: 'ad_continue', paid: false });
  ev('u1', 'offer_shown', {}); ev('u1', 'offer_clicked', { where: 'ad_video' }); ev('u1', 'checkout_started', {}); ev('u1', 'checkout_completed', {});
  ev('u1', 'm_final', { nps: 9, pmf: 'very', l_easy: 5, open_one_thing: 'Cancel for me.', forced: false });
  ev('u3', 'm_final', { nps: 4, pmf: 'not', l_easy: 3, forced: true });
  server = createServer(async (rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!, query = (rq.url ?? '').includes('?') ? '?' + (rq.url ?? '').split('?')[1] : '';
    if (raw === '/api/results') { const r = await handleResults(new Request('http://x/api/results' + query, { headers: { 'x-admin-code': String(rq.headers['x-admin-code'] ?? '') } }), deps); rs.writeHead(r.status, { 'content-type': 'application/json' }); rs.end(await r.text()); return; }
    const path = raw === '/results' ? '/results.html' : raw === '/preview-results' ? '/preview-results.html' : raw;
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

async function open(path: string, viewport?: { width: number; height: number }): Promise<{ p: Page; errors: string[] }> {
  const errors: string[] = [];
  const p = await (await browser.newContext(viewport ? { viewport } : {})).newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/404|401/.test(m.text())) errors.push(m.text()); });
  await p.goto(base + path);
  return { p, errors };
}

describe('team page: feedback summaries', () => {
  it('shows every summary with n after the code is typed and Enter is pressed; no email', async () => {
    const { p, errors } = await open('/results');
    await p.locator('#code').fill('sesame');
    await p.locator('#code').press('Enter');
    await p.getByText('Feedback from the test users').waitFor();
    const t = await p.locator('#moments').innerText();
    expect(t).toContain('About you');
    expect(t).toContain('1 answered, 1 skipped');
    expect(t).toContain('Review screen');
    expect(t).toContain('Summary only');
    expect(t).toContain('(n 1)');
    expect(t).toContain('Precision');
    expect(t).toContain('Few answers so far');   // 1 person, 4 marks
    expect(t).toContain('Remove my personal details on my device first');   // who opted in: 1 of 3 people who read a statement
    expect(t).toMatch(/Sent as it is \(the default\)\s+2\s+2/);
    expect(t).toMatch(/Personal details removed on the device first \(opt-in\)\s+1\s+1/);
    expect(t).toContain('Opted in: 33%');
    expect(t).toContain('By how the statement was prepared');
    expect(t).toContain('Privacy screens (only people who opted in see them)');
    expect(t).toContain('Uber One');
    expect(t).toContain('Gym membership');
    expect(t).toContain('Cancelling');
    expect(t).toContain('Final feedback: 2 answered (1 early, 1 when it became mandatory)');
    expect(t).toContain('Cancel for me.');
    expect(await p.locator('body').innerText()).not.toContain('secret.example');
    expect(errors).toEqual([]);
  });

  it('the e-mail addresses come only when "Show contact list" is pressed, from their own request, and are shown as plain text', async () => {
    const { p, errors } = await open('/results');
    const asked: string[] = [];
    p.on('request', (r) => { if (r.url().includes('/api/')) asked.push(new URL(r.url()).pathname + new URL(r.url()).search); });
    await p.locator('#code').fill('sesame'); await p.locator('#code').press('Enter');
    await p.getByText('Feedback from the test users').waitFor();
    expect(asked).toEqual(['/api/results']);                                        // the page load asked for the summaries only
    expect(await p.locator('body').innerText()).not.toContain('secret.example');
    await p.getByRole('button', { name: 'Show contact list' }).click();
    await p.locator('#team-lists-body table').first().waitFor();
    expect(asked).toEqual(['/api/results', '/api/results?lists=1']);
    expect(await p.locator('#team-lists-body').innerText()).toContain('u1@secret.example');   // opted in, address not confirmed
    expect(await p.getByRole('button', { name: 'Show contact list' }).count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('a wrong code shows a message and no summaries', async () => {
    const { p } = await open('/results');
    await p.locator('#code').fill('nope');
    await p.getByRole('button', { name: 'Show' }).click();
    await p.getByText('Wrong code.').waitFor();
    expect(await p.locator('#moments').count()).toBe(0);
  });

  it('the price-test tables count checkouts and payments from the events and read the price answers (m_price) per group', async () => {
    const { p, errors } = await open('/results');
    await p.locator('#code').fill('sesame'); await p.getByRole('button', { name: 'Show' }).click();
    await p.getByText('Feedback from the test users').waitFor();
    const rows = (h: string) => p.locator('h3', { hasText: h }).locator('xpath=following-sibling::div[1]//tbody/tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => (td as HTMLElement).innerText)));
    const offer = await rows('Who clicked "Remove ads"');
    expect(offer[0]!.slice(0, 2)).toEqual(['2.90', '1']);
    expect(offer[0]![4]).toContain('(1/1');                                // reached checkout
    expect(offer[0]![5]).toContain('(1/1');                                // paid (test), from checkout_completed
    const say = await rows('What people say the price should be');
    expect(say.map((r) => r[0])).toEqual(['2.90', '3.90', '5.90']);
    expect(say[0]!.slice(1)).toEqual(['1 (0)', '2.00 (1)', '6.00 (1)', 'paid (test) 1']);
    expect(say[1]!.slice(1)).toEqual(['0 (0)', '–', '–', '–']);
    expect(say[2]!.slice(1)).toEqual(['1 (1)', '1.00 (1)', '4.00 (1)', 'kept the ads 1']);
    expect(errors).toEqual([]);
  });

  it('an old server answer without moments does not break the page', async () => {
    const { p, errors } = await open('/results');
    await p.route('**/api/results', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ accounts: 0, contactable: 0, balanced: true, arms: [], guess: null, habits: null }) }));
    await p.locator('#code').fill('x'); await p.getByRole('button', { name: 'Show' }).click();
    await p.getByText('0 accounts').waitFor();
    expect(await p.locator('#moments').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('fits a 390px phone: the page itself does not scroll sideways', async () => {
    const { p } = await open('/results', { width: 390, height: 800 });
    await p.locator('#code').fill('sesame'); await p.getByRole('button', { name: 'Show' }).click();
    await p.getByText('Feedback from the test users').waitFor();
    const w = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    expect(w.doc).toBeLessThanOrEqual(w.win);
  });

  it('odd typed answers stay plain words and a long unbroken answer does not widen the page', async () => {
    const { p, errors } = await open('/results', { width: 390, height: 800 });
    await p.route('**/api/results', async (r) => {
      const d = await (await r.fetch()).json();
      d.moments.signup.banks = { n: 2, counts: { constructor: 1, __proto__: 1 } };
      d.moments.final.oneThing = ['<b>x</b>' + 'x'.repeat(280)];
      await r.fulfill({ contentType: 'application/json', body: JSON.stringify(d) });
    });
    await p.locator('#code').fill('sesame'); await p.getByRole('button', { name: 'Show' }).click();
    await p.getByText('Feedback from the test users').waitFor();
    const t = await p.locator('#moments').innerText();
    expect(t).toContain('constructor 1');
    expect(t).not.toContain('native code');
    expect(await p.locator('#moments b').count()).toBe(0);
    const w = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    expect(w.doc).toBeLessThanOrEqual(w.win);
    expect(errors).toEqual([]);
  });

  it('the preview page shows made-up feedback summaries', async () => {
    const { p, errors } = await open('/preview-results');   // shows the numbers at once, no code
    await p.getByText('Feedback from the test users').waitFor();
    const t = await p.locator('#moments').innerText();
    expect(t).toContain('Precision');
    expect(t).toContain('Final feedback: 47 answered (29 early, 18 when it became mandatory)');
    expect(t).toContain('Opted in: 34%');                               // made-up split by how the statement was prepared
    expect(t).toContain('By how the statement was prepared');
    expect(errors).toEqual([]);
  });
});
