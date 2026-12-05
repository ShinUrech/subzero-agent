import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleContact, handleEvent, handleResults, handleSession, handleSubs, type Deps } from '../src/experiment/handlers.js';
import { PRICE_CHF } from '../src/experiment/plans.js';
import { MemoryStore } from '../src/experiment/store.js';
import { gotoStep, lastStep } from './helpers/steps.js';
import { hasFinalEntry, startTest } from './helpers/account.js';

/**
 * The merged product, end to end (docs/MOMENTS.md, docs/STUDY.md): every moment is live, the page talks to the REAL handlers of src/experiment/handlers.ts
 * (in memory, no Firebase), so what the page sends goes through cleanProps and what the next session says is derived from the stored events.
 * Only the AI statement reading, the login service and the checkout are mocked. The server clock is a variable of the test and the browser clock is the fake one.
 */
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
const SUBS = [
  { name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null },
  { name: 'Spotify', amount: 12.9, cycle: 'month', lastCharge: '2026-10-03', cancelUrl: 'https://www.spotify.com/account', how: 'online', hint: null },
  { name: 'iCloud', amount: 119, cycle: 'year', lastCharge: '2026-06-01', cancelUrl: 'https://www.icloud.com', how: 'online', hint: null },
];
const ADMIN = 'team-code';

interface Audit { body: Record<string, unknown>; headers: Record<string, string> }
interface World { p: Page; store: MemoryStore; deps: Deps; clock: { now: number }; audits: Audit[]; mine: () => { type: string; props: Record<string, unknown> }[] }
/** A fresh server (in memory) and a page whose /api/session, /api/event, /api/subs, /api/contact and /api/results are answered by the real handlers. */
async function openWorld(env: Deps['env'], startMs: number): Promise<World> {
  const store = new MemoryStore(() => 0.5), clock = { now: startMs }, audits: Audit[] = [];
  const deps: Deps = { store, now: () => clock.now, env: { ADMIN_CODE: ADMIN, ...env }, fetch: async () => new Response('{}', { status: 500 }), verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: 'ada@example.org' } : null) };
  const p = await (await browser.newContext()).newPage();
  await p.clock.install({ time: new Date(startMs) });
  const via = (handler: (r: Request, d: Deps) => Promise<Response>) => async (r: Route) => {
    const q = r.request(), body = q.method() === 'GET' || q.method() === 'HEAD' ? undefined : q.postData() ?? '';
    const res = await handler(new Request('http://x' + new URL(q.url()).pathname, { method: q.method(), headers: q.headers(), body }), deps);
    await r.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
  };
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', via(handleSession));
  await p.route('**/api/event', via(handleEvent));
  await p.route('**/api/subs', via(handleSubs));
  await p.route('**/api/contact', via(handleContact));   // the e-mail address at the end (moment contact, Dec 2026)
  await p.route('**/api/audit', (r) => { audits.push({ body: JSON.parse(r.request().postData() ?? '{}'), headers: r.request().headers() }); return r.fulfill(ok({ currency: 'CHF', stats: { seconds: 3 }, subs: SUBS })); });
  await p.route('**/api/checkout', (r) => r.fulfill(ok({ url: `${base}/?checkout=cancel` })));   // the test checkout is left without paying
  await p.goto(base);
  return { p, store, deps, clock, audits, mine: () => store.events.filter((e) => e.uid === 'u1').map((e) => ({ type: e.type, props: e.props })) };
}
/** The start screen (Dec 2026: no account): the consent box and "Test the Subzero MVP". */
const signUp = (p: Page) => startTest(p);
/** The why-the-sample question (Dec 2026): asked once, right after the guess, the first time the sample statement is picked. */
const skipSample = async (p: Page) => { await p.locator('#modal h2', { hasText: 'Before we read the sample' }).waitFor(); await p.getByRole('button', { name: 'Skip' }).click(); };
const of = (w: World, type: string) => w.mine().filter((e) => e.type === type).map((e) => e.props);
const strip = (p: Page) => p.locator('#pv-feedback');
const results = async (w: World) => (await (await handleResults(new Request('http://x/api/results', { headers: { 'x-admin-code': ADMIN } }), w.deps)).json()) as { moments: Record<string, any> };   // eslint-disable-line @typescript-eslint/no-explicit-any
/** What the page may never have sent: statement rows, descriptions, IBANs, names. */
const noStatementData = (w: World) => expect(JSON.stringify(w.mine())).not.toMatch(/FITNESS PARK|COOP BERN|RESTAURANT KRONE|DISNEY PLUS|IBAN|CH\d\d ?\d{4}|2026-08-0/i);

describe('merged flow: the whole product with every question at its moment', () => {
  it('default upload (sent as it is): no review screen and no privacy question; the results answer says it was raw and the dashboard splits it', async () => {
    const w = await openWorld({}, Date.UTC(2026, 11, 2, 9, 0, 0)), { p } = w;
    await signUp(p);
    await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await p.locator('#f-anon').isChecked()).toBe(true);           // ticked by default since Dec 2026
    await p.locator('#f-anon').uncheck();                                   // this test follows the sent-as-it-is path
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#g-count').fill('3'); await p.locator('#g-total').fill('40');
    await p.getByRole('button', { name: 'Continue' }).click();
    await skipSample(p);
    await p.locator('.adframe').waitFor();                                     // straight to the ad: no review screen in between
    expect(await p.locator('.pv').count()).toBe(0);
    expect(Object.keys(w.audits[0]!.body)).toEqual(['csvs']);                  // the file as it is, marked raw
    expect(w.audits[0]!.headers['x-anon-mode']).toBe('raw');
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('#modal form.rv').waitFor();
    await p.getByRole('group', { name: /^Netflix/ }).getByLabel('Right', { exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(w, 'm_results')).toEqual([{ found_count: 3, right_count: 1, wrong_count: 0, price_wrong_count: 0, missed_count: 0, anon_mode: 'raw', sample: true }]);
    expect(w.mine().map((e) => e.type)).not.toContain('m_privacy');
    expect(w.mine().map((e) => e.type)).not.toContain('privacy_review');
    const { moments } = await results(w);
    expect(moments.results.byMode).toMatchObject({ raw: { answered: 1, marked: 1 }, clean: { answered: 0, marked: 0 } });
    expect(moments.privacy).toMatchObject({ answered: 0 });
    await p.context().close();
  });

  it('sign-up, about you, guess, upload, privacy strip, results, habits, cancel, offer, price, final feedback: each asked once, in order, stored through the real handlers', async () => {
    const w = await openWorld({}, Date.UTC(2026, 11, 2, 9, 0, 0)), { p } = w;
    await signUp(p);

    // (1) signup ("About you"): first thing after the test starts, before anything else
    await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
    expect(await p.locator('#acct').innerHTML()).toBe('');            // no account area (Dec 2026)
    await p.getByLabel('Student (Bachelor or Master)').check(); await p.getByLabel('25 to 34').check(); await p.getByLabel('Switzerland', { exact: true }).check();
    await p.getByRole('button', { name: 'Next' }).click();                     // step 2 of 2: banks, tracking, comfort before seeing Subzero
    await p.getByLabel('UBS', { exact: true }).check(); await p.getByLabel('Wise').check(); await p.getByLabel('Spreadsheet or notes').check();
    await p.locator('[data-q=comfort_pre]').getByRole('radio', { name: /^3, / }).check();
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(of(w, 'm_signup')).toEqual([{ occupation: 'student', age: '25_34', country: 'ch', banks: 'ubs, wise', tracking: 'sheet', comfort_pre: 3 }]);
    expect(of(w, 'visit')).toEqual([{ ref: 'direct', device: 'desktop' }]);   // where they came from (no ?ref= in this link) and the screen, once (Dec 2026)

    // (2) guess: before the statement is chosen
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('#g-count').fill('3'); await p.locator('#g-total').fill('40');
    expect(await p.locator('.pv').count()).toBe(0);                          // nothing was read yet
    await p.getByRole('button', { name: 'Continue' }).click();

    // (2b) why the sample: asked once, right after the guess
    await p.locator('#modal h2', { hasText: 'Before we read the sample' }).waitFor();
    await p.getByLabel("I don't have one at hand").check();
    await p.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => of(w, 'm_sample')).toEqual([{ sample_reason: 'no_file' }]);

    // (3) privacy: the feedback strip is part of the review screen; the screen is the account's variant
    await p.locator('.pv').waitFor();
    const variant = w.store.users.get('u1')!.variant;
    expect(['review', 'summary']).toContain(variant);
    expect(await p.locator('.pv').getAttribute('data-variant')).toBe(variant);
    expect(await p.getByText('Show exactly what will be sent').count()).toBe(variant === 'review' ? 1 : 0);   // the one difference between the two screens
    expect(await p.locator('#modal h2').first().textContent()).toBe('Check what leaves your device');
    await strip(p).locator('[data-q=l_priv_understand]').getByRole('radio', { name: /^5, / }).check();
    await strip(p).locator('[data-q=l_priv_trust]').getByRole('radio', { name: /^4, / }).check();
    await strip(p).locator('[data-q=l_priv_see]').getByRole('radio', { name: /^3, / }).check();
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();       // sends the strip's answers too (it has no button of its own, Dec 2026)
    await expect.poll(() => of(w, 'm_privacy')).toEqual([{ l_priv_understand: 5, l_priv_trust: 4, l_priv_see: 3, variant, anon_mode: 'clean' }]);
    await expect.poll(() => of(w, 'privacy_review')).toEqual([{ anon_mode: 'clean', variant, rows_read: 57, rows_sent: 57, kind: 'csv', sample: true, opened_rows: false, redacted: '', ocr: false, name_in_text: false, holder_auto: false }]);   // through the real cleanProps
    await p.locator('.adframe').waitFor();
    expect(w.audits).toHaveLength(1);                                          // the redacted statement, as one string, marked clean
    expect(Object.keys(w.audits[0]!.body)).toEqual(['statement']);
    expect(w.audits[0]!.body.statement).toContain('NETFLIX');
    expect(w.audits[0]!.headers['x-anon-mode']).toBe('clean');
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();   // the offer in the ad is passed by

    // (4) results: right after the AI results appear
    const rv = p.locator('#modal form.rv');
    await rv.waitFor();
    expect(await p.locator('.row').count()).toBe(3);
    await expect.poll(() => of(w, 'guess_result')).toEqual([{ found_count: 3, found_chf: 41.72, sample: true }]);   // 18.90 + 12.90 + 119 / 12
    const sub = (name: string) => p.getByRole('group', { name: new RegExp('^' + name) });
    await sub('Netflix').getByLabel('Right', { exact: true }).check(); await sub('Spotify').getByLabel('Wrong', { exact: true }).check(); await sub('iCloud').getByLabel('Wrong price').check();
    await gotoStep(p, 2);
    await p.locator('#rv-missed').fill('Disney+');
    await p.getByRole('radio', { name: /^4, / }).check();
    await lastStep(p);                                                         // the pilot's three (Dec 2026): ease, comfort after, which bank
    await p.locator('[data-q="seq_list"]').getByRole('radio', { name: /^5$/ }).check();
    await p.locator('[data-q="comfort_post"]').getByRole('radio', { name: /^4, / }).check();
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(w, 'm_results').length).toBe(1);   // sent after the three sub_verdict events
    expect(of(w, 'sub_verdict').length).toBe(3);
    expect(of(w, 'm_results')).toEqual([{ found_count: 3, right_count: 1, wrong_count: 1, price_wrong_count: 1, missed_count: 1, missed: 'Disney+', l_keep_list: 4, seq_list: 5, comfort_post: 4, anon_mode: 'clean', sample: true }]);

    // nothing about price right after the results any more (Dec 2026): it comes after the cancellation
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(of(w, 'm_price')).toEqual([]);

    // (5) cancel: after the cancel step
    await p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel subscription' }).click();
    await p.getByRole('button', { name: 'Yes, show me how' }).click();
    await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    await p.locator('#modal h2', { hasText: 'About cancelling' }).waitFor();
    await p.locator('[data-q=l_cancel_important]').getByRole('radio', { name: /^5, / }).check();
    await p.locator('[data-q=l_agent_trust]').getByRole('radio', { name: /^3, / }).check();
    await p.getByLabel('Do the steps, ask me before the final click').check();
    await p.getByLabel('It cancels the wrong thing').check();
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(w, 'm_cancel')).toEqual([{ l_cancel_important: 5, l_agent_trust: 3, cancel_pref: 'confirm', cancel_worry: 'wrong', service: 'Netflix', via: 'checklist', outcome: 'cancelled' }]);

    // (5b) then "About your subscriptions" by itself (the habits card's questions, so they are not missed under the list)
    await p.locator('#modal h2', { hasText: 'About your subscriptions' }).waitFor();
    await p.locator('#h-sub-0').check(); await p.getByLabel('I never had one').check();   // the first active one: Spotify (Netflix is cancelled)
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(w, 'habits')).toEqual([{ unused_count: 1, unused_chf: 12.9, surprise: 'never' }]);

    // (6) then the price questions, with the decision at the offer (passed by in the ad): price questions last, the account's own price in the label
    const own = PRICE_CHF[w.store.users.get('u1')!.arm].toFixed(2);
    await p.locator('#modal h2', { hasText: 'About the free version' }).waitFor();
    expect(await p.locator('#modal [data-q]').evaluateAll((els) => els.map((e) => e.getAttribute('data-q')))).toEqual(['plan_choice', 'ads_ok', 'ad_format', 'premium_features', 'price_bargain', 'price_too_much']);
    await p.getByLabel(new RegExp('^Premium, CHF ' + own.replace('.', '\\.') + ' a month')).check();
    await lastStep(p);
    await p.locator('#mm-n-price_bargain').fill('2'); await p.locator('#mm-n-price_too_much').fill('4.5');
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => of(w, 'm_price')).toEqual([{ plan_choice: 'premium_290', price_bargain: 2, price_too_much: 4.5, decision: 'ad_continue', paid: false }]);

    // (7) then the final feedback, offered once by itself (early: closable, not the blocking screen)
    await p.locator('#modal h2', { hasText: 'Final feedback' }).waitFor();
    expect(await p.getByRole('button', { name: 'Leave', exact: true }).count()).toBe(0);   // early: not the blocking screen
    const m = p.locator('#modal');
    await m.locator('[data-q=l_easy]').getByRole('radio', { name: /^5, / }).check();
    await gotoStep(p, 2);
    await m.locator('[data-q=pmf]').getByLabel('Very disappointed').check();
    await m.locator('[data-q=nps]').getByRole('radio', { name: '9', exact: true }).check();
    await gotoStep(p, 3);
    await m.locator('[data-q=open_one_thing]').locator('textarea').fill('Cancel it for me');
    await m.locator('[data-q=followup_ok]').getByRole('checkbox').check();
    await m.getByRole('button', { name: 'Send' }).click();
    await p.locator('#modal h2', { hasText: 'About this test' }).waitFor(); await p.locator('#modal').getByRole('button', { name: 'Close' }).click();   // the debrief, in the same dialog

    // (8) last, the e-mail address (Dec 2026: no accounts): kept on the account with the box, never in the event log
    await p.locator('#modal h2', { hasText: 'Stay in touch' }).waitFor();
    await p.getByRole('button', { name: 'Send' }).click();
    expect(await p.locator('#mc-err').innerText()).toContain('Type your e-mail address');
    await p.locator('#mc-email').fill('ada@example.org'); await p.locator('#mc-ok').check();
    await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(of(w, 'm_contact')).toEqual([{ given: true, contact_ok: true }]);
    expect(w.store.users.get('u1')).toMatchObject({ contactEmail: 'ada@example.org', contactOk: true });
    expect(await p.locator('#contact-card').isHidden()).toBe(true);           // the dashboard card for it is gone too
    expect(of(w, 'm_final')).toEqual([{ l_easy: 5, pmf: 'very', nps: 9, open_one_thing: 'Cancel it for me', followup_ok: true, forced: false }]);
    expect(await hasFinalEntry(p)).toBe(false);
    expect(typeof w.store.users.get('u1')!.finalAt).toBe('number');
    expect(await p.locator('#final-card').isHidden()).toBe(true);              // the dashboard card is gone once it is answered

    // the offer once more, left without paying, and another cancellation: everything was asked already, so nothing comes again
    await p.locator('.row', { hasText: 'Spotify' }).getByRole('button', { name: 'Cancel subscription' }).click();
    await p.getByRole('button', { name: 'Yes, show me how' }).click();
    await p.locator('a.offer').click();
    await expect.poll(() => of(w, 'checkout_cancelled').length).toBe(1);       // back from the checkout (the page was reloaded)
    await p.locator('.row').first().waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(of(w, 'm_price')).toHaveLength(1);

    // order and once-only: every moment event exactly once, in the order of the product
    const flow = w.mine().map((e) => e.type).filter((t) => /^(m_|guess|habits|sub_verdict)/.test(t));
    expect(flow).toEqual(['m_signup', 'guess', 'm_sample', 'm_privacy', 'guess_result', 'sub_verdict', 'sub_verdict', 'sub_verdict', 'm_results', 'm_cancel', 'habits', 'm_price', 'm_final', 'm_contact']);
    expect(of(w, 'guess')).toEqual([{ guess_count: 3, guess_chf: 40 }]);
    noStatementData(w);

    // the server remembers all of it: a reload (another device would do the same) shows no dialog at all
    await p.reload();
    await p.locator('.row').first().waitFor();
    await p.clock.runFor(1000);
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(await hasFinalEntry(p)).toBe(false);
    const s = await (await handleSession(new Request('http://x/api/session', { method: 'POST', headers: { authorization: 'Bearer tok-u1' }, body: '{}' }), w.deps)).json() as { done: string[] };
    expect(s.done.sort()).toEqual(['cancel', 'contact', 'final', 'guess', 'habits', 'price', 'privacy', 'results', 'sample', 'signup']);

    // (9) dashboard: the team page summaries are built from those events
    const { moments } = await results(w);
    expect(moments.signup).toMatchObject({ answered: 1, occupation: { counts: { student: 1 } }, banks: { n: 1, counts: { ubs: 1, wise: 1 } } });
    expect(moments.privacy.byVariant[variant!]).toMatchObject({ answered: 1, understand: { mean: 5 }, trust: { mean: 4 }, see: { mean: 3 } });
    expect(moments.results).toMatchObject({ answered: 1, right: 1, wrong: 1, priceWrong: 1, missed: 1 });
    expect(moments.cancel).toMatchObject({ answered: 1, pref: { counts: { confirm: 1 } } });
    expect(moments.price).toMatchObject({ answered: 1, decision: { counts: { ad_continue: 1 } } });
    expect(moments.final).toMatchObject({ answered: 1, early: 1, forced: 0 });
    await p.context().close();
  });

  it('after FINAL_SURVEY_FORCE_FROM the final feedback is a blocking screen when the test opens; Leave always works; answering frees the session for good', async () => {
    // 15 December 2026 starts at 14 December 23:00 UTC in Zurich (winter time)
    const FROM = Date.UTC(2026, 11, 14, 23, 0, 0);
    const w = await openWorld({ FINAL_SURVEY_FORCE_FROM: '2026-12-15' }, FROM - 60_000), { p } = w;
    await signUp(p);
    await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });                     // one minute before the date: no gate
    expect(await p.locator('#modal h2', { hasText: 'Final feedback' }).count()).toBe(0);
    expect(of(w, 'm_signup')).toEqual([{ skipped: true }]);

    w.clock.now = FROM;                                                        // the date has come; the next visit says so
    await p.reload();
    await p.locator('#modal h2', { hasText: 'Final feedback' }).waitFor();
    expect(await p.getByRole('button', { name: 'Skip' }).count()).toBe(0);
    await p.keyboard.press('Escape'); await p.mouse.click(5, 5);
    expect(await p.locator('#modal h2', { hasText: 'Final feedback' }).isVisible()).toBe(true);
    expect(await p.locator('.row, .drop').first().evaluate((e) => !!e.closest('main')!.inert)).toBe(true);   // nothing behind the screen can be reached
    expect(of(w, 'm_final')).toEqual([]);                                      // nothing is recorded by closing attempts

    await p.getByRole('button', { name: 'Leave' }).click();                    // leaving is always possible: back to the start screen
    await p.locator('#a-consent').waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);

    await signUp(p);                                                           // start again (the test's Firebase answers with the same session): the gate returns
    await p.locator('#modal h2', { hasText: 'Final feedback' }).waitFor();
    await gotoStep(p, 2); await p.locator('#modal [data-q=nps]').getByRole('radio', { name: '10', exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#modal h2', { hasText: 'About this test' }).waitFor(); await p.locator('#modal').getByRole('button', { name: 'Close' }).click();   // the debrief, in the same dialog
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(of(w, 'm_final')).toEqual([{ nps: 10, forced: true }]);
    expect(await hasFinalEntry(p)).toBe(false);

    await p.reload();                                                          // answered: never forced again
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect((await results(w)).moments.final).toMatchObject({ answered: 1, forced: 1, early: 0 });
    await p.context().close();
  });

  it('privacy strip: answers ticked but not sent with its own button are sent when the user clicks "Find my subscriptions"; nothing ticked records nothing', async () => {
    for (const ticked of [true, false]) {
      const w = await openWorld({}, Date.UTC(2026, 11, 2, 9, 0, 0)), { p } = w;
      await signUp(p);
      await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
      await p.getByRole('button', { name: 'Skip' }).click();
      await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
      await p.getByRole('button', { name: 'Skip' }).click();
      await skipSample(p);
      await p.locator('.pv').waitFor();
      const variant = w.store.users.get('u1')!.variant;
      if (ticked) {
        await strip(p).locator('[data-q=l_priv_understand]').getByRole('radio', { name: /^5, / }).check();
        await strip(p).locator('[data-q=l_priv_trust]').getByRole('radio', { name: /^2, / }).check();
      }
      await p.getByRole('button', { name: 'Find my subscriptions' }).click();
      await p.locator('.adframe').waitFor();
      if (ticked) await expect.poll(() => of(w, 'm_privacy')).toEqual([{ l_priv_understand: 5, l_priv_trust: 2, variant, anon_mode: 'clean' }]);
      else { await p.clock.runFor(1000); expect(of(w, 'm_privacy')).toEqual([]); }
      await p.context().close();
    }
  });

  it('the mandatory final feedback is not replaced by the checkout-return dialogs: it stays until answered, then the payment check follows', async () => {
    const FROM = Date.UTC(2026, 11, 14, 23, 0, 0);
    const w = await openWorld({ FINAL_SURVEY_FORCE_FROM: '2026-12-15' }, FROM - 60_000), { p } = w;
    await signUp(p);
    await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    w.clock.now = FROM;
    await p.goto(base + '/?checkout=success');                                  // the account is not ad-free: the payment check would poll for about 12 s
    await p.locator('#modal h2', { hasText: 'Final feedback' }).waitFor();
    await p.clock.runFor(20_000);
    expect(await p.locator('#modal h2').first().textContent()).toBe('Final feedback');
    expect(await p.getByRole('button', { name: 'Continue' }).count()).toBe(0);
    expect(await p.locator('.row, .drop').first().evaluate((e) => !!e.closest('main')!.inert)).toBe(true);
    expect(await p.locator('#modal').getAttribute('aria-labelledby')).toBe(await p.locator('#modal h2').first().getAttribute('id'));   // a dialog with a name
    await gotoStep(p, 2); await p.locator('#modal [data-q=nps]').getByRole('radio', { name: '9', exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#modal h2', { hasText: 'About this test' }).waitFor(); await p.locator('#modal').getByRole('button', { name: 'Close' }).click();   // the debrief, in the same dialog
    await p.locator('#modal h2', { hasText: 'Thank you' }).waitFor();         // only now the checkout return runs
    expect(of(w, 'm_final')).toEqual([{ nps: 9, forced: true }]);
    await p.context().close();
  });

  it('dialogs: the final feedback card is a button (price questions first when not asked yet), Escape returns focus to it, and the strip is sent with the screen', async () => {
    const w = await openWorld({}, Date.UTC(2026, 11, 2, 9, 0, 0)), { p } = w;
    await signUp(p);
    await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
    expect(await p.locator('#modal').getAttribute('role')).toBe('dialog');
    expect(await p.locator('#modal').getAttribute('aria-modal')).toBe('true');
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.getByRole('button', { name: 'Skip' }).click();
    await skipSample(p);
    await p.locator('.pv').waitFor();
    expect(await strip(p).getByRole('button').count()).toBe(0);                // no Send or Skip of its own (Dec 2026)
    await strip(p).locator('[data-q=l_priv_see] input').first().focus(); await p.keyboard.press('Space');
    await p.getByRole('button', { name: 'Find my subscriptions' }).focus(); await p.keyboard.press('Enter');
    await expect.poll(() => of(w, 'm_privacy')).toEqual([{ l_priv_see: 1, variant: w.store.users.get('u1')!.variant, anon_mode: 'clean' }]);
    await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('#modal h2', { hasText: 'Did we get your list right?' }).waitFor(); await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    const give = p.locator('#final-card').getByRole('button', { name: 'Give feedback' });
    await give.focus(); await p.keyboard.press('Enter');
    await p.locator('#modal h2', { hasText: 'About the free version' }).waitFor();   // never cancelled: the price questions come first (Dec 2026)
    await p.keyboard.press('Escape');
    await p.locator('#modal h2', { hasText: 'Final feedback' }).waitFor();
    await p.keyboard.press('Escape');                                            // early: a skip that is not remembered, and no e-mail question after it
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await p.evaluate(() => document.activeElement?.textContent)).toBe('Give feedback');   // the focus goes back to the card's button
    expect(of(w, 'm_contact')).toEqual([]);
    await p.context().close();
  });

  it('at 390px the header holds no account controls (Dec 2026), the page does not scroll sideways, and the privacy buttons are on screen without scrolling', async () => {
    const w = await openWorld({}, Date.UTC(2026, 11, 2, 9, 0, 0)), { p } = w;
    await p.setViewportSize({ width: 390, height: 800 });
    await signUp(p);
    await p.locator('#modal h2', { hasText: 'About you' }).waitFor();
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await p.locator('#acct').getByRole('link').count() + await p.locator('#acct').getByRole('button').count()).toBe(0);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await p.locator('#f-anon').check(); await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.getByRole('button', { name: 'Skip' }).click();
    await skipSample(p);
    await p.locator('.pv').waitFor();
    const find = (await p.getByRole('button', { name: 'Find my subscriptions' }).boundingBox())!;
    expect(find.y + find.height).toBeLessThanOrEqual(800);                      // sticky: reachable above the long strip
    await p.context().close();
  });
});
