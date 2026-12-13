import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ARMS, PRICE_CHF } from '../src/experiment/plans.js';
import { cleanSubs, handleAgent, handleAuditAuthed, handleCheckout, handleEvent, handleResults, handleSession, handleSubs, handleWebhook, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore } from '../src/experiment/store.js';
import { wilson } from '../src/experiment/stats.js';
import { verifyStripeSignature } from '../src/experiment/stripe.js';

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
function mk(env: Deps['env'] = {}, fetchImpl?: typeof fetch) {
  const store = new MemoryStore(() => 0.5);
  const deps: Deps = { store, now: () => NOW, env, fetch: fetchImpl ?? (async () => new Response('{}', { status: 500 })),
    verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
  return { store, deps };
}
const post = (body: unknown, token: string | null = 'tok-u1', method = 'POST', extra: Record<string, string> = {}) => new Request('http://x/api', { method, body: method === 'GET' ? undefined : JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra } });

describe('price groups', () => {
  it('stay balanced: 31 accounts end up within one of each other, and an account keeps its group', async () => {
    const { store } = mk();
    for (let i = 0; i < 31; i++) await store.getOrCreateUser({ uid: `u${i}`, email: `u${i}@x.org`, contactOk: false, now: NOW });
    const counts = ARMS.map((a) => [...store.users.values()].filter((u) => u.arm === a).length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    const again = await store.getOrCreateUser({ uid: 'u0', email: 'changed@x.org', contactOk: true, now: NOW + 1 });
    expect(again.arm).toBe(store.users.get('u0')!.arm);
    expect(again.email).toBe('u0@x.org');   // nothing is overwritten after sign-up
  });
});

describe('POST /api/session: id and guest', () => {
  it('an account has an id and is no guest; a /testing session (no e-mail, or a made-up guest address) is a guest', async () => {
    const { deps } = mk();
    const acct = await (await handleSession(post({}), deps)).json() as { id: string; guest: boolean; email: string };
    expect(acct).toMatchObject({ id: 'u1', guest: false, email: 'u1@example.org' });
    const anon = mk(); anon.deps.verify = async (t) => (t === 'tok-anon' ? { uid: 'anon', email: '' } : null);
    expect(await (await handleSession(post({}, 'tok-anon'), anon.deps)).json()).toMatchObject({ id: 'anon', guest: true, email: '' });
    const made = mk(); made.deps.verify = async () => ({ uid: 'g', email: 'guest-abc234xyz@example.com' });
    expect(await (await handleSession(post({}, 'tok-g'), made.deps)).json()).toMatchObject({ guest: true });
  });
});

describe('POST /api/session', () => {
  it('needs a valid login, creates the account on the first call and shows the same price on the next', async () => {
    const { deps, store } = mk();
    expect((await handleSession(post({}, null), deps)).status).toBe(401);
    expect((await handleSession(post({}, 'nope'), deps)).status).toBe(401);
    const a = await (await handleSession(post({ contactOk: true }), deps)).json() as { arm: string; priceChf: number; adFree: boolean };
    expect(a.priceChf).toBe(PRICE_CHF[a.arm as keyof typeof PRICE_CHF]);
    expect(a.adFree).toBe(false);
    const b = await (await handleSession(post({ contactOk: false }), deps)).json() as { arm: string };
    expect(b.arm).toBe(a.arm);
    expect(store.users.get('u1')!.contactOk).toBe(true);   // the contact choice was made at sign-up and is not flipped later
    expect(store.users.get('u1')!.emailInSheet).toBeUndefined();   // not sent at sign-up: the e-mail stays out of the sheet
    await handleSession(post({ emailInSheet: true }), deps);
    expect(store.users.get('u1')!.emailInSheet).toBeUndefined();   // only the call that creates the account sets it, as the sign-up form does
    await handleSession(post({ emailInSheet: true }, 'tok-u2'), deps);
    expect(store.users.get('u2')!.emailInSheet).toBe(true);
  });
});

describe('POST /api/event', () => {
  it('stores known events with the account\'s group, and refuses anything else', async () => {
    const { deps, store } = mk();
    await handleSession(post({}), deps);
    expect((await handleEvent(post({ type: 'offer_shown', props: { where: 'ad_video' } }), deps)).status).toBe(200);
    expect(store.events[0]).toMatchObject({ uid: 'u1', type: 'offer_shown', props: { where: 'ad_video' }, ts: NOW });
    expect(store.events[0]!.arm).toBe(store.users.get('u1')!.arm);
    for (const bad of [{ type: 'delete_everything' }, { type: 'survey', props: { 'Bad Key': 1 } }, { type: 'survey', props: { a: { nested: 1 } } }, { type: 'survey', props: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${'a'.repeat(i)}`, 1])) }]) {
      expect((await handleEvent(post(bad), deps)).status).toBe(400);
    }
    expect((await handleEvent(post({ type: 'logout' }, 'tok-stranger'), deps)).status).toBe(409);   // no account yet
    expect((await handleEvent(post({ type: 'logout' }, null), deps)).status).toBe(401);
    expect(store.events).toHaveLength(1);
    // the post-payment survey: a long comment is allowed for the one free-text field, every other value is clipped
    await handleEvent(post({ type: 'survey', props: { bargain_chf: 2.5, too_expensive_chf: 99999, reason: 'x'.repeat(200), comment: 'y'.repeat(400) } }), deps);
    const s = store.events.at(-1)!.props;
    expect(String(s.reason)).toHaveLength(80); expect(String(s.comment)).toHaveLength(280); expect(s.bargain_chf).toBe(2.5); expect(s.too_expensive_chf).toBeUndefined();   // an absurd price answer is dropped
  });

  it('the guess before the results and the questions after them: counts are whole numbers up to 200, and the results compare and sum them up', async () => {
    const { deps, store } = mk({ ADMIN_CODE: 'team-code' });
    for (let i = 0; i < 4; i++) await handleSession(post({}, `tok-u${i}`), deps);
    const ev = (i: number, type: string, props: Record<string, unknown>) => handleEvent(post({ type, props }, `tok-u${i}`), deps);
    await ev(0, 'guess', { guess_count: 5.5, found_count: 999, guess_chf: 5000 });
    expect(store.events.at(-1)!.props).toEqual({});                       // a fraction, a huge count and a huge amount are all dropped
    // u0 guessed 3 and 40 CHF and Subzero found 6 and 80 CHF; u1 guessed 8 and Subzero found 6; u2 skipped the guess; u3 guessed but never got results
    await ev(0, 'guess', { guess_count: 3, guess_chf: 40 }); await ev(0, 'guess_result', { found_count: 6, found_chf: 80 });
    await ev(1, 'guess', { guess_count: 8 }); await ev(1, 'guess_result', { found_count: 6, found_chf: 50 });
    await ev(2, 'guess', { skipped: true }); await ev(2, 'guess_result', { found_count: 4, found_chf: 30 });
    await ev(3, 'guess', { guess_count: 2 });
    // after the results
    await ev(0, 'habits', { unused_count: 2, unused_chf: 30, surprise: 'month', surprise_chf: 20, cancel_time: 'lt30m' });
    await ev(1, 'habits', { unused_count: 0, unused_chf: 0, surprise: 'never', surprise_chf: 99, cancel_time: 'days' });
    await ev(2, 'habits', { skipped: true });
    type Out = { guess: { guesses: number; compared: number; guessCount: { median: number }; foundCount: { median: number }; gapCount: { n: number; median: number; mean: number }; foundMore: { k: number; n: number }; guessChf: { n: number }; gapChf: { median: number } };
      habits: { answers: number; unused: { median: number; any: number; n: number }; unusedChf: { median: number }; surpriseWhen: Record<string, number>; surpriseAmount: { n: number; median: number }; cancelTime: Record<string, number> } };
    const out = await (await handleResults(new Request('http://x/api/results', { headers: { 'x-admin-code': 'team-code' } }), deps)).json() as Out;
    expect(out.guess.guesses).toBe(3);                                      // u0, u1 and u3 gave a guess; u2 skipped
    expect(out.guess.compared).toBe(2);                                     // u3 never got results, u2 gave no guess: only u0 and u1 are compared
    expect(out.guess.gapCount).toMatchObject({ n: 2, median: 0.5, mean: 0.5 });   // (6 - 3) and (6 - 8)
    expect(out.guess.foundMore).toMatchObject({ k: 1, n: 2 });
    expect(out.guess.guessChf.n).toBe(1); expect(out.guess.gapChf.median).toBe(40);   // only u0 gave a monthly total
    expect(out.habits.answers).toBe(2);                                     // the skip is not an answer
    expect(out.habits.unused).toMatchObject({ median: 1, any: 1, n: 2 });
    expect(out.habits.unusedChf.median).toBe(15);
    expect(out.habits.surpriseWhen).toEqual({ month: 1, never: 1 });
    expect(out.habits.surpriseAmount).toMatchObject({ n: 1, median: 20 });   // "never had one" does not count an amount
    expect(out.habits.cancelTime).toEqual({ lt30m: 1, days: 1 });
  });
});

describe('/api/subs keeps names and prices only', () => {
  it('round-trips a clean list and cleans a dirty one', async () => {
    const { deps } = mk();
    await handleSession(post({}), deps);
    const rows = [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', manual: false, cancelled: false, how: 'online', hint: null, cancelUrl: 'https://www.netflix.com/cancelplan' }];
    expect((await handleSubs(post({ subs: rows }, 'tok-u1', 'PUT'), deps)).status).toBe(200);
    // a page from before currencies were saved sends none: stored as CHF (as it showed them), and not a sample row
    expect((await (await handleSubs(post(null, 'tok-u1', 'GET'), deps)).json() as { subs: unknown[] }).subs).toEqual(rows.map((r) => ({ ...r, currency: 'CHF', sample: false })));
    const dirty = cleanSubs([{ name: ' '.repeat(2) + 'X'.repeat(100), amount: '12.345', cycle: 'weird', lastCharge: 'yesterday', cancelUrl: 'javascript:alert(1)', how: 'teleport', iban: 'CH93', description: 'raw bank text' }])!;
    expect(dirty[0]).toMatchObject({ amount: 12.35, cycle: 'month', lastCharge: null, cancelUrl: null, how: null });
    expect(dirty[0]!.name).toHaveLength(60);
    expect(JSON.stringify(dirty)).not.toMatch(/CH93|raw bank text/);   // fields we did not agree to keep are dropped
    expect(cleanSubs([{ name: 'A', amount: -1 }])).toBeNull();
    // the tester's "cancelled" mark keeps its day and the "still being charged" flag; a row that is not cancelled keeps neither
    const marks = cleanSubs([
      { name: 'Netflix', amount: 18.9, cancelled: true, cancelledAt: '2026-11-02', stillCharged: true },
      { name: 'Spotify', amount: 12.9, cancelled: true, cancelledAt: 'last week' },
      { name: 'Disney+', amount: 13.9, cancelled: false, cancelledAt: '2026-11-02', stillCharged: true },
    ])!;
    expect(marks[0]).toMatchObject({ cancelled: true, cancelledAt: '2026-11-02', stillCharged: true });
    expect(marks[1]).toMatchObject({ cancelled: true, cancelledAt: null, stillCharged: false });
    expect(marks[2]).not.toHaveProperty('cancelledAt');
    expect(marks[2]).not.toHaveProperty('stillCharged');
    expect(cleanSubs(Array.from({ length: 101 }, () => ({ name: 'A', amount: 1 })))).toBeNull();
    expect((await handleSubs(post(null, null, 'GET'), deps)).status).toBe(401);
  });

  it('keeps each row\'s own currency (a 3-letter code, upper-cased) and the sample mark; anything else as a currency is a bad list', async () => {
    const { deps } = mk();
    await handleSession(post({}), deps);
    const row = { name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: null, manual: false, cancelled: false, how: null, hint: null, cancelUrl: null };
    const rows = [{ ...row, currency: 'eur', sample: true }, { ...row, name: 'Gym', currency: 'CHF', sample: 'yes' }];
    expect((await handleSubs(post({ subs: rows }, 'tok-u1', 'PUT'), deps)).status).toBe(200);
    const back = (await (await handleSubs(post(null, 'tok-u1', 'GET'), deps)).json() as { subs: { currency: string; sample: boolean }[] }).subs;
    expect(back.map((r) => [r.currency, r.sample])).toEqual([['EUR', true], ['CHF', false]]);   // only a real true marks a sample row
    for (const currency of ['EURO', 'E1', '', 12, 'Fr.']) {
      expect(cleanSubs([{ ...row, currency }])).toBeNull();
      expect((await handleSubs(post({ subs: [{ ...row, currency }] }, 'tok-u1', 'PUT'), deps)).status).toBe(400);
    }
  });
});

describe('POST /api/audit (logged in)', () => {
  const CSV = ['Date,Description,Amount', '2026-09-03,NETFLIX.COM,-18.90', '2026-10-03,NETFLIX.COM,-18.90'].join('\n');
  const model = async () => ({ text: JSON.stringify({ currency: 'CHF', subscriptions: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-03' }] }), costUsd: 0 });
  it('needs a login, ignores the old access code, caps at 10 a day and records the read', async () => {
    const { deps, store } = mk({ ACCESS_CODE: 'old-code' });
    expect((await handleAuditAuthed(post({ csv: CSV }, null), deps, model)).status).toBe(401);
    await handleSession(post({}), deps);
    for (let i = 0; i < 10; i++) expect((await handleAuditAuthed(post({ csv: CSV }), deps, model)).status).toBe(200);
    const eleventh = await handleAuditAuthed(post({ csv: CSV }), deps, model);
    expect(eleventh.status).toBe(429);
    expect(store.events.filter((e) => e.type === 'statement_read')).toHaveLength(10);
    expect(store.events[0]!.props).toMatchObject({ subs: 1 });
  });

  it('records how the statement was prepared (x-anon-mode: raw | clean) on the read; any other value is not recorded', async () => {
    const { deps, store } = mk();
    await handleSession(post({}), deps);
    for (const mode of ['raw', 'clean', 'bogus', undefined]) expect((await handleAuditAuthed(post({ csv: CSV }, 'tok-u1', 'POST', mode ? { 'x-anon-mode': mode } : {}), deps, model)).status).toBe(200);
    expect(store.events.filter((e) => e.type === 'statement_read').map((e) => e.props.anon_mode)).toEqual(['raw', 'clean', undefined, undefined]);
  });

  it('marks a read of the built-in sample statement (x-sample: 1 | 0) on the read; without the header (an older page) nothing is recorded', async () => {
    const { deps, store } = mk();
    await handleSession(post({}), deps);
    for (const v of ['1', '0', 'yes', undefined]) expect((await handleAuditAuthed(post({ csv: CSV }, 'tok-u1', 'POST', v ? { 'x-anon-mode': 'raw', 'x-sample': v } : { 'x-anon-mode': 'raw' }), deps, model)).status).toBe(200);
    expect(store.events.filter((e) => e.type === 'statement_read').map((e) => e.props.sample)).toEqual([true, false, undefined, undefined]);
  });

  it('a statement sent as it is (raw, with names, IBAN and balances) is cut down on the server before the model sees it, and is never stored', async () => {
    const { deps, store } = mk();
    await handleSession(post({}), deps);
    const raw = ['Kontoinhaber;Ada Muster', 'IBAN;CH93 0076 2011 6238 5295 7', 'Datum;Buchungstext;Betrag;Saldo', '03.09.2026;NETFLIX.COM Karte 4521;-18.90;1200.00', '03.10.2026;NETFLIX.COM Karte 4521;-18.90;1181.10', '05.10.2026;LOHN ACME AG;5400.00;6581.10', '06.10.2026;Zahlung an Beat Keller;-50.00;6531.10', ''].join('\n');
    let seen = '';
    const spy = async (_system: string, user: string) => { seen = user; return { text: JSON.stringify({ currency: 'CHF', subscriptions: [] }), costUsd: 0 }; };
    await handleAuditAuthed(post({ csvs: [raw] }, 'tok-u1', 'POST', { 'x-anon-mode': 'raw' }), deps, spy);
    expect(seen).toContain('NETFLIX.COM');
    expect(seen).not.toMatch(/Ada|Muster|CH93|Saldo|1181|LOHN|Keller|4521/);
    expect(JSON.stringify([...store.events, ...store.users.values(), ...store.subs.values()])).not.toMatch(/Ada|CH93|NETFLIX\.COM Karte|Keller/);
  });
});

describe('POST /api/checkout', () => {
  const env = { STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_PRICE_P290: 'price_a', STRIPE_PRICE_P390: 'price_b', STRIPE_PRICE_P590: 'price_c', SITE_URL: 'https://subzero.example' };
  it('asks Stripe for a subscription checkout at the account\'s own price, tagged with the account', async () => {
    let sent: { url: string; body: URLSearchParams; auth: string } | undefined;
    const f = (async (url: string, init: RequestInit) => { sent = { url, body: init.body as URLSearchParams, auth: (init.headers as Record<string, string>).authorization! }; return new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_test_1' })); }) as unknown as typeof fetch;
    const { deps, store } = mk(env, f);
    await handleSession(post({}), deps);
    const res = await handleCheckout(post({}), deps);
    expect(await res.json()).toEqual({ url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
    const arm = store.users.get('u1')!.arm;
    expect(sent!.url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(sent!.auth).toBe('Bearer sk_test_123');
    expect(sent!.body.get('line_items[0][price]')).toBe({ p290: 'price_a', p390: 'price_b', p590: 'price_c' }[arm]);
    expect(sent!.body.get('client_reference_id')).toBe('u1');
    expect(sent!.body.get('mode')).toBe('subscription');
    expect(sent!.body.get('success_url')).toBe('https://subzero.example/?checkout=success');
    expect(sent!.body.get('custom_text[submit][message]')).toContain('4242 4242 4242 4242');   // the test-card hint lives on Stripe's page
    expect(sent!.body.get('subscription_data[metadata][uid]')).toBe('u1');                    // the subscription can find the account when it ends
    expect(store.events.filter((e) => e.type === 'checkout_started')).toEqual([{ uid: 'u1', arm, type: 'checkout_started', ts: NOW, props: {} }]);   // "Reached checkout" is recorded here
  });
  it('is off without keys, refuses live keys unless allowed, and hides Stripe errors', async () => {
    let { deps } = mk({}); await handleSession(post({}), deps);
    expect((await handleCheckout(post({}), deps)).status).toBe(503);
    ({ deps } = mk({ ...env, STRIPE_SECRET_KEY: 'sk_live_999' })); await handleSession(post({}), deps);
    expect((await handleCheckout(post({}), deps)).status).toBe(503);
    ({ deps } = mk(env, (async () => new Response('{"error":{"message":"secret detail"}}', { status: 400 })) as unknown as typeof fetch)); await handleSession(post({}), deps);
    const r = await handleCheckout(post({}), deps);
    expect(r.status).toBe(502);
    expect(await r.text()).not.toContain('secret detail');
    expect(((deps.store as MemoryStore).events).some((e) => e.type === 'checkout_started')).toBe(false);   // no checkout page, no "reached checkout"
  });
});

describe('POST /api/stripe-webhook', () => {
  const secret = 'whsec_test';
  const sign = (raw: string, t: number) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
  const event = (over: object = {}) => JSON.stringify({ type: 'checkout.session.completed', data: { object: { client_reference_id: 'u1', payment_status: 'paid', ...over } } });
  const hook = (raw: string, sig: string) => new Request('http://x/api/stripe-webhook', { method: 'POST', body: raw, headers: { 'stripe-signature': sig } });

  it('a correctly signed paid checkout turns the account ad-free; anything else changes nothing', async () => {
    const { deps, store } = mk({ STRIPE_WEBHOOK_SECRET: secret });
    await handleSession(post({}), deps);
    const t = Math.floor(NOW / 1000), raw = event();
    expect((await handleWebhook(hook(raw, `t=${t},v1=${'0'.repeat(64)}`), deps)).status).toBe(400);          // wrong signature
    expect((await handleWebhook(hook(raw, sign(raw, t - 1000)), deps)).status).toBe(400);                    // too old
    expect((await handleWebhook(hook(raw, ''), deps)).status).toBe(400);
    expect(store.users.get('u1')!.adFree).toBe(false);
    const unpaid = event({ payment_status: 'unpaid' });
    expect((await handleWebhook(hook(unpaid, sign(unpaid, t)), deps)).status).toBe(200);
    expect(store.users.get('u1')!.adFree).toBe(false);
    expect((await handleWebhook(hook(raw, sign(raw, t)), deps)).status).toBe(200);
    expect(store.users.get('u1')!.adFree).toBe(true);
    expect(store.events.at(-1)).toMatchObject({ type: 'checkout_completed', uid: 'u1' });
  });
  const sub = (type: string, over: object = {}) => JSON.stringify({ type, data: { object: { id: 'sub_1', object: 'subscription', customer: 'cus_1', status: 'canceled', metadata: {}, ...over } } });
  const paidUp = async () => {
    const { deps, store } = mk({ STRIPE_WEBHOOK_SECRET: secret });
    await handleSession(post({}), deps);
    const t = Math.floor(NOW / 1000), raw = event({ customer: 'cus_1', subscription: 'sub_1' });
    expect((await handleWebhook(hook(raw, sign(raw, t)), deps)).status).toBe(200);
    const send = async (r: string) => (await handleWebhook(hook(r, sign(r, t)), deps)).status;
    return { deps, store, t, send };
  };
  it('keeps the Stripe customer and subscription of a paid checkout on the account', async () => {
    const { store } = await paidUp();
    expect(store.users.get('u1')).toMatchObject({ adFree: true, stripeCustomer: 'cus_1', stripeSubscription: 'sub_1' });
    expect(await store.findByStripeSubscription('sub_1')).toMatchObject({ uid: 'u1' });
    expect(await store.findByStripeSubscription('sub_other')).toBeNull();
  });
  it('a deleted subscription turns the ads back on, once, found by the stored subscription id', async () => {
    const { store, t, send } = await paidUp();
    const raw = sub('customer.subscription.deleted');
    expect((await handleWebhook(hook(raw, `t=${t},v1=${'0'.repeat(64)}`), (await paidUp()).deps)).status).toBe(400);   // the signature is still checked
    expect(await send(raw)).toBe(200);
    expect(store.users.get('u1')!.adFree).toBe(false);
    expect(store.events.at(-1)).toEqual({ uid: 'u1', arm: store.users.get('u1')!.arm, type: 'subscription_ended', ts: NOW, props: { status: 'canceled', via: 'deleted' } });
    expect(await send(raw)).toBe(200);                                                     // Stripe may send it again: counted once
    expect(store.events.filter((e) => e.type === 'subscription_ended')).toHaveLength(1);
  });
  it('a replayed or repeated checkout.session.completed does not switch an ended subscription back on or count twice', async () => {
    const { store, t, send } = await paidUp();
    const again = event({ customer: 'cus_1', subscription: 'sub_1' });
    expect(await send(again)).toBe(200);
    expect(store.events.filter((e) => e.type === 'checkout_completed')).toHaveLength(1);   // a redelivery while paid: counted once
    expect(await send(sub('customer.subscription.deleted'))).toBe(200);
    expect(store.users.get('u1')!.adFree).toBe(false);
    expect(await send(again)).toBe(200);                                                   // the old event comes again
    expect(store.users.get('u1')!.adFree).toBe(false);
    const fresh = event({ customer: 'cus_1', subscription: 'sub_2' });                     // a new purchase is a new subscription
    expect((await handleWebhook(hook(fresh, sign(fresh, t)), (await paidUp()).deps)).status).toBe(200);
    expect(await send(fresh)).toBe(200);
    expect(store.users.get('u1')).toMatchObject({ adFree: true, stripeSubscription: 'sub_2' });
  });
  it('an updated subscription ends the plan only when canceled, unpaid or incomplete_expired', async () => {
    for (const status of ['canceled', 'unpaid', 'incomplete_expired']) {
      const { store, send } = await paidUp();
      expect(await send(sub('customer.subscription.updated', { status }))).toBe(200);
      expect(store.users.get('u1')!.adFree).toBe(false);
      expect(store.events.at(-1)).toMatchObject({ type: 'subscription_ended', props: { status, via: 'updated' } });
    }
    for (const status of ['active', 'past_due', 'trialing', 'incomplete']) {
      const { store, send } = await paidUp();
      expect(await send(sub('customer.subscription.updated', { status, cancel_at_period_end: true }))).toBe(200);
      expect(store.users.get('u1')!.adFree).toBe(true);
      expect(store.events.some((e) => e.type === 'subscription_ended')).toBe(false);
    }
  });
  it('finds the account by the subscription metadata too, and ignores the end of an older or unknown subscription', async () => {
    let { store, send } = await paidUp();
    expect(await send(sub('customer.subscription.deleted', { id: 'sub_old', metadata: { uid: 'u1' } }))).toBe(200);   // an older subscription of the same account
    expect(await send(sub('customer.subscription.deleted', { id: 'sub_nobody' }))).toBe(200);
    expect(store.users.get('u1')!.adFree).toBe(true);
    ({ store, send } = await paidUp());
    store.users.get('u1')!.stripeSubscription = undefined;                                 // e.g. paid before the ids were kept
    expect(await send(sub('customer.subscription.deleted', { id: 'sub_9', metadata: { uid: 'u1' } }))).toBe(200);
    expect(store.users.get('u1')!.adFree).toBe(false);
  });
  it('is off without a secret, and verifies signatures exactly', async () => {
    expect((await handleWebhook(hook('{}', 'x'), mk({}).deps)).status).toBe(503);
    const raw = '{"a":1}';
    expect(verifyStripeSignature(raw, sign(raw, 1000), secret, 1000)).toBe(true);
    expect(verifyStripeSignature(raw + ' ', sign(raw, 1000), secret, 1000)).toBe(false);   // a changed body fails
    expect(verifyStripeSignature(raw, sign(raw, 1000), 'other', 1000)).toBe(false);
  });
});

describe('GET /api/results', () => {
  it('needs the team code and reports shares with honest intervals per price group', async () => {
    const { deps, store } = mk({ ADMIN_CODE: 'team-code' });
    for (let i = 0; i < 6; i++) await handleSession(post({}, `tok-u${i}`), deps);
    const armOf = (i: number) => store.users.get(`u${i}`)!.arm;
    const ev = async (i: number, type: string, props = {}) => { await handleEvent(post({ type, props }, `tok-u${i}`), deps); };
    for (let i = 0; i < 6; i++) await ev(i, 'offer_shown');
    await ev(0, 'offer_clicked'); await ev(1, 'offer_clicked'); await ev(2, 'offer_clicked');
    expect((await handleEvent(post({ type: 'checkout_started' }, 'tok-u2'), deps)).status).toBe(400);   // only /api/checkout records it: the page cannot fake "Reached checkout"
    await store.addEvent({ uid: 'u1', arm: armOf(1), type: 'checkout_started', ts: NOW, props: {} });     // what /api/checkout records
    await store.addEvent({ uid: 'u1', arm: armOf(1), type: 'checkout_completed', ts: NOW, props: {} });   // what the webhook records
    await store.addEvent({ uid: 'u1', arm: armOf(1), type: 'subscription_ended', ts: NOW + 1, props: { status: 'canceled', via: 'deleted' } });   // the plan ended later: still paid once
    await ev(1, 'm_price', { plan_choice: 'premium_290', price_bargain: 2, price_too_much: 6, decision: 'paid', paid: true });
    await ev(0, 'm_price', { price_bargain: 3, price_too_much: 5, decision: 'checkout_unavailable', paid: false });
    await ev(2, 'm_price', { skipped: true, decision: 'checkout_cancelled', paid: false });          // a skip is not an answer
    const get = (code: string | null) => new Request('http://x/api/results', { headers: code ? { 'x-admin-code': code } : {} });
    expect((await handleResults(get(null), deps)).status).toBe(401);
    expect((await handleResults(get('nope'), deps)).status).toBe(401);
    expect((await handleResults(get('team-code'), mk({}).deps)).status).toBe(503);
    const out = await (await handleResults(get('team-code'), deps)).json() as { accounts: number; balanced: boolean; arms: { arm: string; accounts: number; sawOffer: number; clickedOffer: { k: number; n: number; lo: number; hi: number }; paidTest: { k: number } }[] };
    expect(out.accounts).toBe(6);
    expect(out.balanced).toBe(true);
    expect(out.arms.reduce((s, a) => s + a.accounts, 0)).toBe(6);
    expect(out.arms.reduce((s, a) => s + a.clickedOffer.k, 0)).toBe(3);
    type Arms = { arm: string; reachedCheckout: { k: number }; paidTest: { k: number }; planEnded: number }[];
    const a1 = (out.arms as unknown as Arms).find((a) => a.arm === armOf(1))!;
    expect([a1.reachedCheckout.k, a1.paidTest.k, a1.planEnded]).toEqual([1, 1, 1]);   // counted from the events, though u1 has ads again
    expect((out.arms as unknown as Arms).reduce((s, a) => s + a.reachedCheckout.k, 0)).toBe(1);   // u2's posted checkout_started was refused
    expect(out.arms.reduce((s, a) => s + a.paidTest.k, 0)).toBe(1);
    type Sv = { arm: string; survey: { answers: number; declined: number; bargain: { n: number; median: number | null }; tooExpensive: { n: number; median: number | null }; decision: Record<string, number> } };
    const all = out.arms as unknown as Sv[], surveys = all.find((a) => a.arm === armOf(1))!.survey;
    expect(all.reduce((s, a) => s + a.survey.answers, 0)).toBe(2);                         // the m_price answers, not the skip
    expect(surveys.bargain).toEqual({ n: armOf(0) === armOf(1) ? 2 : 1, median: armOf(0) === armOf(1) ? 2.5 : 2 });
    expect(surveys.tooExpensive.n).toBe(armOf(0) === armOf(1) ? 2 : 1);
    expect(surveys.declined).toBe(armOf(0) === armOf(1) ? 1 : 0);
    expect(surveys.decision).toEqual(armOf(0) === armOf(1) ? { paid: 1, checkout_unavailable: 1 } : { paid: 1 });
    const a0 = out.arms.find((a) => a.arm === armOf(0))!;
    expect(a0.clickedOffer.n).toBe(a0.sawOffer);
    expect(a0.clickedOffer.lo).toBeLessThanOrEqual(a0.clickedOffer.k / a0.clickedOffer.n);
    expect(a0.clickedOffer.hi).toBeGreaterThanOrEqual(a0.clickedOffer.k / a0.clickedOffer.n);
  });
  it('wilson intervals behave: wide for small groups, centred for large ones', () => {
    const small = wilson(2, 20), large = wilson(200, 2000);
    expect(small.hi - small.lo).toBeGreaterThan(large.hi - large.lo);
    expect(wilson(0, 0)).toEqual({ p: 0, lo: 0, hi: 0 });
    expect(wilson(0, 40).lo).toBe(0);
    expect(wilson(40, 40).hi).toBe(1);
  });
});

describe('cancel agent endpoint', () => {
  it('needs a login, and says clearly that the agent is not connected when the site has no agent keys', async () => {
    const { deps } = mk({});
    expect((await handleAgent(new Request('http://x/api/agent', { method: 'POST' }), deps)).status).toBe(401);
    const r = await handleAgent(new Request('http://x/api/agent', { method: 'POST', headers: { authorization: 'Bearer tok-u1' } }), deps);
    expect(r.status).toBe(503);
    expect((await r.json() as { code: string }).code).toBe('agent_unavailable');
  });
});

