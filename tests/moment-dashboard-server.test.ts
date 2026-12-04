import { describe, expect, it } from 'vitest';
import { handleResults, type Deps } from '../src/experiment/handlers.js';
import type { EventDoc, UserDoc } from '../src/experiment/store.js';
import { MemoryStore } from '../src/experiment/store.js';

// Moment "dashboard": GET /api/results returns `moments`, honest summaries of the feedback events (docs/MOMENTS.md), over a MemoryStore.
const NOW = Date.UTC(2026, 11, 10);
let seq = 0;
function setup(env: Record<string, string> = {}) {
  const store = new MemoryStore();
  const deps: Deps = { store, now: () => NOW, env: { ADMIN_CODE: 'sesame', ...env }, fetch: async () => new Response('{}', { status: 500 }), verify: async () => null };
  const user = (uid: string, arm: UserDoc['arm'] = 'p290', variant: UserDoc['variant'] = 'review') => { store.users.set(uid, { uid, email: `${uid}@secret.example`, arm, adFree: false, contactOk: true, consentAt: 1, createdAt: 1, variant }); };
  const ev = (uid: string, type: string, props: EventDoc['props'], ts = NOW - 1000 + seq++) => { store.events.push({ uid, arm: store.users.get(uid)?.arm ?? 'p290', type, ts, props }); };
  const get = async () => { const r = await handleResults(new Request('http://x/api/results', { headers: { 'x-admin-code': 'sesame' } }), deps); expect(r.status).toBe(200); const text = await r.text(); return { text, d: JSON.parse(text).moments }; };
  return { store, deps, user, ev, get };
}

describe('moments summaries on /api/results', () => {
  it('is empty-safe: no accounts, no events', async () => {
    const { get } = setup();
    const { d } = await get();
    expect(d.signup.answered).toBe(0);
    expect(d.privacy.byVariant.review.understand.n).toBe(0);
    expect(d.results.precision).toMatchObject({ n: 0 });
    expect(d.results.small).toBe(true);
    expect(d.final.nps.score).toBeNull();
    expect(d.price.byArm.map((a: { arm: string }) => a.arm)).toEqual(['p290', 'p390', 'p590']);
  });

  it('still needs the admin code', async () => {
    const { deps } = setup();
    expect((await handleResults(new Request('http://x/api/results', { headers: { 'x-admin-code': 'nope' } }), deps)).status).toBe(401);
  });

  it('counts about-you segments, lists per option, skips apart, latest answer per account', async () => {
    const { user, ev, get } = setup();
    for (const u of ['a', 'b', 'c', 'd']) user(u);
    ev('a', 'm_signup', { occupation: 'student', age: '18_24', country: 'ch', banks: 'ubs, wise', tracking: 'none' });
    ev('b', 'm_signup', { occupation: 'phd', banks: 'ubs' });
    ev('c', 'm_signup', { skipped: true });
    ev('a', 'm_signup', { occupation: 'employed_ft', age: '25_34', country: 'ch', banks: 'ubs' });   // a answers again: the latest counts
    const { d } = await get();
    expect(d.signup).toMatchObject({ answered: 2, skipped: 1 });
    expect(d.signup.occupation).toEqual({ n: 2, counts: { employed_ft: 1, phd: 1 } });
    expect(d.signup.banks).toEqual({ n: 2, counts: { ubs: 2 } });
    expect(d.signup.country).toEqual({ n: 1, counts: { ch: 1 } });
  });

  it('privacy: means by variant with n, using the variant of the answer', async () => {
    const { user, ev, get } = setup();
    user('a', 'p290', 'review'); user('b', 'p390', 'review'); user('c', 'p590', 'summary'); user('d', 'p290', 'summary'); user('e', 'p290', 'summary');
    ev('a', 'm_privacy', { l_priv_understand: 4, l_priv_trust: 2, l_priv_see: 5, variant: 'review' });
    ev('b', 'm_privacy', { l_priv_understand: 2, variant: 'review' });
    ev('c', 'm_privacy', { l_priv_understand: 5, l_priv_trust: 5, variant: 'summary' });
    ev('d', 'm_privacy', { skipped: true, variant: 'summary' });
    ev('e', 'm_privacy', { l_priv_understand: 1, variant: 'review' });   // the answer says what screen they saw, whatever the account says
    const { d } = await get();
    expect(d.privacy.answered).toBe(4);
    expect(d.privacy.byVariant.review).toMatchObject({ answered: 3, skipped: 0 });
    expect(d.privacy.byVariant.review.understand).toMatchObject({ n: 3, mean: 7 / 3, median: 2 });
    expect(d.privacy.byVariant.review.trust).toMatchObject({ n: 1, mean: 2 });
    expect(d.privacy.byVariant.summary).toMatchObject({ answered: 1, skipped: 1 });
    expect(d.privacy.byVariant.summary.see.n).toBe(0);
  });

  it('anon_mode: who opted in to the on-device removal, from the statements read; reads without the prop are old clean reads', async () => {
    const { user, ev, get } = setup();
    for (const u of ['a', 'b', 'c', 'd']) user(u);
    ev('a', 'statement_read', { subs: 2, anon_mode: 'raw' });
    ev('a', 'statement_read', { subs: 2, anon_mode: 'raw' });
    ev('b', 'statement_read', { subs: 1, anon_mode: 'clean' });
    ev('c', 'statement_read', { subs: 1, anon_mode: 'raw' });
    ev('c', 'statement_read', { subs: 1, anon_mode: 'clean' });   // c used both ways
    ev('d', 'statement_read', { subs: 1 });                          // from before the choice existed
    const { d } = await get();
    expect(d.privacy.anon).toMatchObject({ readers: 4, raw: { reads: 3, people: 2 }, clean: { reads: 3, people: 3 }, optIn: { k: 3, n: 4 } });
    const empty = (await setup().get()).d;
    expect(empty.privacy.anon).toMatchObject({ readers: 0, raw: { reads: 0, people: 0 }, clean: { reads: 0, people: 0 } });
  });

  it('anon_mode: precision and recall of the AI results split by how the statement was prepared', async () => {
    const { user, ev, get } = setup();
    user('a'); user('b'); user('c');
    ev('a', 'm_results', { found_count: 5, right_count: 3, wrong_count: 1, price_wrong_count: 0, missed_count: 1, anon_mode: 'raw' });
    ev('b', 'm_results', { found_count: 4, right_count: 4, wrong_count: 0, price_wrong_count: 0, missed_count: 0, anon_mode: 'clean' });
    ev('c', 'm_results', { found_count: 2, right_count: 1, wrong_count: 1, price_wrong_count: 0, missed_count: 0 });   // old: counts as clean
    const { d } = await get();
    expect(d.results.byMode.raw).toMatchObject({ answered: 1, marked: 4, precision: { k: 3, n: 4 }, recall: { k: 3, n: 4 } });
    expect(d.results.byMode.clean).toMatchObject({ answered: 2, marked: 6, precision: { k: 5, n: 6 } });
    expect(d.results.precision).toMatchObject({ k: 8, n: 10 });   // the overall numbers are unchanged
  });

  it('results: precision and recall from the marks, with n and a small-sample flag', async () => {
    const { user, ev, get } = setup();
    user('a'); user('b'); user('c');
    ev('a', 'm_results', { found_count: 5, right_count: 3, wrong_count: 1, price_wrong_count: 1, missed_count: 1, missed: 'Gym', l_keep_list: 4 });
    ev('b', 'm_results', { found_count: 4, right_count: 4, wrong_count: 0, price_wrong_count: 0, missed_count: 0 });
    ev('c', 'm_results', { skipped: true });
    ev('a', 'sub_verdict', { service: 'Netflix', verdict: 'wrong_price', amount_chf: 18.9 });
    ev('a', 'sub_verdict', { service: 'Uber', verdict: 'wrong' });
    ev('b', 'sub_verdict', { service: 'Uber', verdict: 'wrong' });
    ev('b', 'sub_verdict', { service: 'Spotify', verdict: 'right' });
    const { d } = await get();
    const r = d.results;
    expect(r).toMatchObject({ answered: 2, skipped: 1, found: 9, marked: 9, right: 7, wrong: 1, priceWrong: 1, missed: 1, small: true });
    expect(r.precision).toMatchObject({ k: 7, n: 9 });
    expect(r.namePrecision).toMatchObject({ k: 8, n: 9 });
    expect(r.recall).toMatchObject({ k: 8, n: 9 });
    expect(r.precision.lo).toBeLessThan(r.precision.p);
    expect(r.keepList).toMatchObject({ n: 1, mean: 4 });
    expect(r.missedNames).toEqual(['Gym']);
    expect(r.problems[0]).toEqual({ service: 'Uber', right: 0, wrong: 2, wrong_price: 0 });
    expect(r.problems.map((p: { service: string }) => p.service)).toEqual(['Uber', 'Netflix']);
  });

  it('results: not small with enough people and marks', async () => {
    const { user, ev, get } = setup();
    for (let i = 0; i < 12; i++) { user('u' + i); ev('u' + i, 'm_results', { found_count: 4, right_count: 3, wrong_count: 1, price_wrong_count: 0, missed_count: 0 }); }
    expect((await get()).d.results.small).toBe(false);
  });

  it('cancel: preference counts, worries per option, trust mean', async () => {
    const { user, ev, get } = setup();
    user('a'); user('b'); user('c');
    ev('a', 'm_cancel', { l_cancel_important: 5, l_agent_trust: 4, cancel_pref: 'confirm', cancel_worry: 'wrong, stuck', service: 'Netflix', via: 'agent', outcome: 'cancelled' });
    ev('b', 'm_cancel', { l_agent_trust: 2, cancel_pref: 'confirm', cancel_worry: 'stuck', service: 'Spotify', via: 'checklist', outcome: 'not_cancelled' });
    ev('c', 'm_cancel', { skipped: true, service: 'X', via: 'agent', outcome: 'cancelled' });
    const { d } = await get();
    expect(d.cancel).toMatchObject({ answered: 2, skipped: 1 });
    expect(d.cancel.pref).toEqual({ n: 2, counts: { confirm: 2 } });
    expect(d.cancel.worry).toEqual({ n: 2, counts: { stuck: 2, wrong: 1 } });
    expect(d.cancel.trust).toMatchObject({ n: 2, mean: 3, median: 3 });
    expect(d.cancel.important).toMatchObject({ n: 1, mean: 5 });
  });

  it('price: plan choice and medians by price group', async () => {
    const { user, ev, get } = setup();
    user('a', 'p290'); user('b', 'p290'); user('c', 'p390'); user('d', 'p590');
    ev('a', 'm_price', { plan_choice: 'premium_290', ads_ok: '1', ad_format: 'video, banner', premium_features: 'agent, no_ads', price_bargain: 2, price_too_much: 5, decision: 'paid', paid: true });
    ev('b', 'm_price', { plan_choice: 'free_ads', price_bargain: 4, price_too_much: 7, decision: 'ad_continue', paid: false });
    ev('c', 'm_price', { plan_choice: 'none', price_bargain: 1, decision: 'checkout_cancelled', paid: false });
    ev('d', 'm_price', { skipped: true, decision: 'ad_continue', paid: false });
    const { d } = await get(), p = d.price;
    expect(p).toMatchObject({ answered: 3, skipped: 1 });
    expect(p.planChoice.counts).toEqual({ premium_290: 1, free_ads: 1, none: 1 });
    expect(p.bargain).toMatchObject({ n: 3, median: 2 });
    expect(p.tooMuch).toMatchObject({ n: 2, median: 6 });
    expect(p.adFormat).toEqual({ n: 1, counts: { video: 1, banner: 1 } });
    const a290 = p.byArm.find((a: { arm: string }) => a.arm === 'p290'), a590 = p.byArm.find((a: { arm: string }) => a.arm === 'p590');
    expect(a290).toMatchObject({ answered: 2, bargain: { n: 2, median: 3 }, tooMuch: { n: 2, median: 6 }, planChoice: { n: 2, counts: { premium_290: 1, free_ads: 1 } } });
    expect(a590.answered).toBe(0);
    expect(p.decision.counts).toEqual({ ad_continue: 1, paid: 1, checkout_cancelled: 1 });
  });

  it('final: NPS, PMF, means, and early vs forced (by the flag, else by the force date)', async () => {
    const forceFrom = Date.UTC(2026, 11, 8);
    const { user, ev, get } = setup({ FINAL_SURVEY_FORCE_FROM: '2026-12-08T00:00:00Z' });
    for (const u of ['a', 'b', 'c', 'd', 'e']) user(u);
    ev('a', 'm_final', { nps: 10, pmf: 'very', l_easy: 5, l_again: 4, data_pref: 'statement', followup_ok: true, launch_ok: true, open_one_thing: 'Cancel for me', forced: false }, forceFrom + 10);   // flag wins over the date
    ev('b', 'm_final', { nps: 8, pmf: 'somewhat', l_easy: 3 }, forceFrom - 10);
    ev('c', 'm_final', { nps: 3, pmf: 'not', forced: true }, forceFrom + 20);
    ev('d', 'm_final', { nps: 9, open_worry: 'Privacy' }, forceFrom + 5);                     // no flag, after the date: forced
    ev('e', 'm_final', { skipped: true });
    const { d } = await get(), f = d.final;
    expect(f).toMatchObject({ answered: 4, early: 2, forced: 2, followUp: 1, launch: 1 });
    expect(f.nps).toMatchObject({ n: 4, promoters: 2, passives: 1, detractors: 1, score: 25 });
    expect(f.pmf.counts).toEqual({ very: 1, somewhat: 1, not: 1 });
    expect(f.pmf.veryDisappointed).toMatchObject({ k: 1, n: 3 });
    expect(f.easy).toMatchObject({ n: 2, mean: 4 });
    expect(f.dataPref.counts).toEqual({ statement: 1 });
    expect(f.oneThing).toEqual(['Cancel for me']);
    expect(f.worry).toEqual(['Privacy']);
  });

  it('without a force date nothing counts as forced unless the answer says so', async () => {
    const { user, ev, get } = setup();
    user('a'); user('b');
    ev('a', 'm_final', { nps: 7 }); ev('b', 'm_final', { nps: 7, forced: true });
    expect((await get()).d.final).toMatchObject({ answered: 2, early: 1, forced: 1 });
  });

  it('bad input: odd answers are plain keys, nothing crashes, no email or uid leaves the server', async () => {
    const { user, ev, get } = setup();
    user('uid-secret-1');
    ev('uid-secret-1', 'm_signup', { occupation: 'constructor', age: '__proto__', country: 5 as unknown as string, banks: ', ,,ubs' });
    ev('uid-secret-1', 'm_price', { plan_choice: 'toString', price_bargain: 'abc' as unknown as number });
    ev('uid-secret-1', 'm_results', { right_count: 'x' as unknown as number });
    const { d, text } = await get();
    expect(d.signup.occupation.counts).toEqual({ constructor: 1 });
    expect(d.signup.age.counts).toEqual({ ['__proto__']: 1 });
    expect(d.signup.country.n).toBe(0);
    expect(d.signup.banks).toEqual({ n: 1, counts: { ubs: 1 } });
    expect(d.price.planChoice.counts).toEqual({ toString: 1 });
    expect(d.price.bargain.n).toBe(0);
    expect(d.results.precision.n).toBe(0);
    expect(text).not.toContain('secret');
  });
});
