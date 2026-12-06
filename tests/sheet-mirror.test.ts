import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleEvent, handleSession, handleSubs, type Deps } from '../src/experiment/handlers.js';
import { mirrorToSheet, mvpRow, resetSheetCopy, sheetId } from '../src/experiment/sheet-row.js';
import { MemoryStore } from '../src/experiment/store.js';
import { COLUMNS } from '../src/study/fields.js';
import type { StudyStore } from '../src/study/handler.js';

const { studyMetrics } = createRequire(import.meta.url)('../scripts/study/metrics.cjs') as { studyMetrics: (rows: Record<string, unknown>[]) => { n: number; sections: unknown[] } };

// The product's answers copied into the pilot's Google Sheet: one row per account in the responses tab, source = mvp.
function mk(sheet: StudyStore | null) {
  const store = new MemoryStore(() => 0.5);
  let t = Date.UTC(2026, 11, 10);
  const deps: Deps = { store, now: () => (t += 1000), env: {}, fetch: async () => new Response('{}', { status: 500 }), sheet,
    verify: async (tok) => (tok.startsWith('tok-') ? { uid: tok.slice(4), email: `${tok.slice(4)}@example.org` } : null) };
  return { store, deps };
}
function fakeSheet() {
  const rows = new Map<string, Record<string, unknown>>(), calls: string[] = [];
  // like the Apps Script: one row per id, keys not sent keep their cell
  const sheet: StudyStore = { kind: 'sheet', async upsert(id, record) { calls.push(id); rows.set(id, { ...(rows.get(id) ?? {}), ...record, id }); } };
  return { sheet, rows, calls };
}
const post = (body: unknown, uid = 'u1') => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer tok-' + uid } });
const send = (deps: Deps, type: string, props: unknown, uid = 'u1') => handleEvent(post({ type, props }, uid), deps);

describe('product answers in the pilot sheet', () => {
  beforeEach(() => resetSheetCopy());
  it('saving the list rewrites the row with the whole list: a later read, the sample and rows added by hand, not only the first read', async () => {
    const { sheet, rows } = fakeSheet(), { deps } = mk(sheet);
    await handleSession(post({}), deps);
    const put = (subs: unknown[]) => handleSubs(new Request('http://x/api/subs', { method: 'PUT', body: JSON.stringify({ subs }), headers: { authorization: 'Bearer tok-u1' } }), deps);
    const row = (name: string, amount: number, extra: Record<string, unknown> = {}) => ({ name, amount, cycle: 'month', currency: 'CHF', lastCharge: '2026-10-14', manual: false, cancelled: false, sample: false, ...extra });
    expect((await put([row('Netflix', 18.9)])).status).toBe(200);
    expect(rows.get(sheetId('u1'))).toMatchObject({ mvp_subs: 'Netflix 18.90 CHF/month (statement)', mvp_subs_count: 1, mvp_subs_manual: 0 });
    await put([row('Netflix', 18.9, { cancelled: true, cancelledAt: '2026-11-01', stillCharged: true }), row('Spotify', 12.95, { sample: true }), row('Gym', 59, { manual: true })]);
    expect(rows.get(sheetId('u1'))).toMatchObject({
      mvp_subs: 'Netflix 18.90 CHF/month (statement, cancelled, still charged); Spotify 12.95 CHF/month (sample); Gym 59.00 CHF/month (added by hand)', mvp_subs_count: 3, mvp_subs_manual: 1 });
    await put([]);
    expect(rows.get(sheetId('u1'))).toMatchObject({ mvp_subs: '', mvp_subs_count: 0, mvp_subs_manual: 0 });   // an emptied list empties the cells
  });

  it('every answer rewrites one row per account, in the pilot\'s own columns wherever the question is the same', async () => {
    const { sheet, rows, calls } = fakeSheet(), { deps } = mk(sheet);
    await handleSession(post({ emailInSheet: true }), deps);   // signed up with the text that says the sheet has the e-mail
    await send(deps, 'm_signup', { occupation: 'student', age: '18_24', country: 'ch', banks: 'ubs, revolut', tracking: 'bank_app' });
    await send(deps, 'guess', { guess_count: 4, guess_chf: 55 });
    await send(deps, 'guess_result', { found_count: 6, found_chf: 81.5 });
    await send(deps, 'privacy_review', { anon_mode: 'clean', variant: 'review', rows_read: 120, rows_sent: 30, series: 7, unticked: 1, opened_rows: true, kind: 'csv', sample: false });
    await send(deps, 'm_privacy', { l_priv_understand: 4, l_priv_trust: 3, l_priv_see: 5, variant: 'review', anon_mode: 'clean' });
    await send(deps, 'sub_verdict', { service: 'Netflix', verdict: 'right', amount_chf: 15.9 });
    await send(deps, 'sub_verdict', { service: 'Coop', verdict: 'wrong', amount_chf: 42 });
    await send(deps, 'm_results', { found_count: 2, right_count: 1, wrong_count: 1, price_wrong_count: 0, missed_count: 1, missed: 'Spotify', l_keep_list: 4, anon_mode: 'clean' });
    await send(deps, 'habits', { unused_count: 1, unused_chf: 15.9, surprise: 'quarter', surprise_chf: 12, cancel_time: 'lt30m' });
    await send(deps, 'm_cancel', { l_cancel_important: 5, l_agent_trust: 4, cancel_pref: 'confirm', cancel_worry: 'wrong, stuck', service: 'Netflix', via: 'agent', outcome: 'cancelled' });
    await send(deps, 'm_price', { plan_choice: 'premium_290', ads_ok: '1', ad_format: 'banner', premium_features: 'agent, no_ads', price_bargain: 2, price_too_much: 6, decision: 'ad_continue', paid: false });
    await send(deps, 'm_final', { l_easy: 5, l_understand: 4, l_needs: 4, l_again: 5, pmf: 'very', nps: 9, data_pref: 'statement', open_one_thing: 'reminders', followup_ok: true, launch_ok: true, forced: false });

    const id = sheetId('u1');
    expect(id).toMatch(/^mvp-[0-9a-f]{24}$/);
    expect(id).toMatch(/^[a-z0-9-]{8,40}$/);   // what the sheet script accepts
    expect(new Set(calls)).toEqual(new Set([id]));
    expect(rows.size).toBe(1);
    const r = rows.get(id)!;
    expect(r).toMatchObject({
      source: 'mvp', variant: expect.stringMatching(/^(review|summary)$/), mvp_price_chf: expect.any(Number), mvp_paid: false, mvp_decision: 'ad_continue',
      occupation: 'student', age: '18_24', country: 'ch', banks: 'ubs, revolut', tracking: 'bank_app',
      subs_count: '3_5', subs_spend: '50_100', mvp_guess_count: 4, mvp_guess_chf: 55, mvp_found_count: 6, mvp_found_chf: 81.5,
      t1_privacy: 'continued', t1_choice: 'own', t1_rows_read: 120, t1_rows_sent: 30, t1_series: 7, t1_unticked: 1, t1_opened_rows: true, t1_kind: 'csv',
      l_priv_understand: 4, l_priv_trust: 3, l_priv_see: 5,
      t2_found: 2, t2_correct: 1, t2_not_sub: 1, t2_wrong_price: 0, t2_missed: 1, t2_missed_names: 'Spotify', l_keep_list: 4,
      subs_found: 'Netflix 15.90 ✓; Coop 42.00 ✗ not a subscription', updated_at: expect.stringMatching(/^2026-12-10T/),
      mvp_unused_count: 1, mvp_unused_chf: 15.9, mvp_surprise: 'quarter', mvp_surprise_chf: 12, cancel_time: 'lt30m',
      l_cancel_important: 5, l_agent_trust: 4, cancel_pref: 'confirm', cancel_worry: 'wrong, stuck', t3_service: 'Netflix', t3_method: 'agent', t3_completed: true, mvp_cancel_outcome: 'cancelled',
      plan_choice: 'premium_290', ads_ok: '1', ad_format: 'banner', premium_features: 'agent, no_ads', price_bargain: 2, price_too_much: 6,
      l_easy: 5, l_understand: 4, l_needs: 4, l_again: 5, pmf: 'very', nps: 9, data_pref: 'statement', open_one_thing: 'reminders', followup_ok: true, launch_ok: true,
      finished: true, mvp_final_forced: false, mvp_skipped: '',
    });
    // only the sheet's own columns, and never the account id. Since Dec 2026 the e-mail is in the row (the team's decision), with mvp_contact_ok saying
    // whether the person agreed to be contacted (here: follow-up and launch news in the final feedback)
    for (const k of Object.keys(r)) expect(COLUMNS).toContain(k);
    expect(JSON.stringify(r)).not.toMatch(/u1"/);
    expect(r).toMatchObject({ email: 'u1@example.org', mvp_contact_ok: true });
    // the habits card's surprise charge is the pilot's unwanted_charge (same options; the sign-up no longer asks it, Dec 2026)
    expect(r.unwanted_charge).toBe('quarter');
  });

  it('the privacy review of the redactor way: what was removed (counts only), text recognition and whether the typed name was in the text', async () => {
    const { sheet, rows } = fakeSheet(), { deps } = mk(sheet);
    await handleSession(post({}), deps);
    await send(deps, 'privacy_review', { anon_mode: 'clean', variant: 'review', rows_read: 84, rows_sent: 84, kind: 'scan', sample: false, opened_rows: true, redacted: 'name 2, iban 1', ocr: true, name_in_text: true });
    const r = rows.get(sheetId('u1'))!;
    expect(r).toMatchObject({ t1_privacy: 'continued', t1_choice: 'own', t1_rows_read: 84, t1_rows_sent: 84, t1_kind: 'scan', t1_opened_rows: true, t1_redacted: 'name 2, iban 1', t1_ocr: true, t1_name_in_text: true, t1_series: '', t1_unticked: '' });
    for (const k of Object.keys(r)) expect(COLUMNS).toContain(k);
    // Dec 2026: the t1_ cells describe the screen the privacy questions were answered on; without answers, the first own screen. A later sample
    // screen and a stopped one do not replace it; mvp_reviews lists every screen in order.
    await send(deps, 'privacy_review', { anon_mode: 'clean', variant: 'review', rows_read: 60, rows_sent: 60, kind: 'csv', sample: true, opened_rows: false, redacted: '', ocr: false, name_in_text: false });
    await send(deps, 'privacy_review', { anon_mode: 'clean', stopped: true, sample: false, variant: 'review' });
    expect(rows.get(sheetId('u1'))).toMatchObject({ t1_privacy: 'continued', t1_choice: 'own', t1_rows_read: 84, t1_redacted: 'name 2, iban 1', t1_ocr: true, t1_name_in_text: true,
      mvp_reviews: 'own scan 84 rows: name 2, iban 1 (continued); sample csv 60 rows: nothing removed (continued); own (stopped)', mvp_reviews_own: 2 });
  });

  it('the t1_ cells follow the screen the privacy questions were answered on, not the first or the last one', async () => {
    const { sheet, rows } = fakeSheet(), { deps } = mk(sheet);
    await handleSession(post({}), deps);
    await send(deps, 'privacy_review', { anon_mode: 'clean', stopped: true, sample: false, variant: 'summary', asked: true });   // an own statement, stopped: the questions were shown, not answered
    await send(deps, 'm_privacy', { l_priv_trust: 2, variant: 'summary', anon_mode: 'clean' });                    // answered on the next screen (sent just before its privacy_review)
    await send(deps, 'privacy_review', { anon_mode: 'clean', variant: 'summary', rows_read: 300, rows_sent: 300, kind: 'pdf', sample: false, opened_rows: false, redacted: 'name 5', ocr: false, name_in_text: false, holder_auto: true, asked: true });
    await send(deps, 'privacy_review', { anon_mode: 'clean', variant: 'summary', rows_read: 60, rows_sent: 60, kind: 'csv', sample: true, opened_rows: false, redacted: '', ocr: false, name_in_text: false });
    expect(rows.get(sheetId('u1'))).toMatchObject({ t1_privacy: 'continued', t1_rows_read: 300, t1_kind: 'pdf', t1_redacted: 'name 5', t1_holder_auto: true, trust_device: 2, mvp_reviews_own: 2 });
  });

  it('reads of the sample statement are counted, and one own read makes t1_choice own (even if a sample was read after)', () => {
    const user = { uid: 'u', email: 'u@example.org', arm: 'p390' as const, adFree: false, contactOk: false, consentAt: 0, createdAt: 0 };
    const read = (ts: number, props: Record<string, unknown>) => ({ uid: 'u', arm: 'p390' as const, type: 'statement_read', ts, props: { subs: 3, seconds: 2, files: 1, anon_mode: 'raw', ...props } });
    const old = mvpRow(user, [read(1, {})]);   // a read from before the mark: counted as a read, neither own nor sample
    expect(old).toMatchObject({ mvp_reads: 1, mvp_sample_reads: 0, t1_choice: '' });
    expect(mvpRow(user, [read(1, { sample: true }), read(2, { sample: true }), read(3, { sample: false })])).toMatchObject({ mvp_reads: 3, mvp_sample_reads: 2, t1_choice: 'own' });
    expect(mvpRow(user, [read(1, { sample: false }), read(2, { sample: true })])).toMatchObject({ mvp_reads: 2, mvp_sample_reads: 1, t1_choice: 'own' });   // own stays own: the study's main measure is whether they trusted Subzero with their real statement
    expect(mvpRow(user, [read(1, { sample: true }), read(2, { sample: true })])).toMatchObject({ mvp_reads: 2, mvp_sample_reads: 2, t1_choice: 'sample' });
    expect(COLUMNS).toContain('mvp_sample_reads');
  });

  it('a cell is emptied when the account no longer has that answer (every product column is sent on every write)', async () => {
    const { sheet, rows } = fakeSheet(), { deps } = mk(sheet);
    await handleSession(post({}), deps);
    await send(deps, 'm_signup', { occupation: 'student', age: '18_24' });
    await send(deps, 'm_signup', { age: '25_34' });
    expect(rows.get(sheetId('u1'))).toMatchObject({ occupation: '', age: '25_34' });
  });

  it('on Vercel the copy runs after the response (defer), and still lands', async () => {
    const { sheet, rows } = fakeSheet(), { deps } = mk(sheet), later: Promise<unknown>[] = [];
    deps.defer = (w) => { later.push(w); };
    await handleSession(post({}), deps);
    expect((await send(deps, 'm_signup', { occupation: 'student' })).status).toBe(200);
    expect(later).toHaveLength(1);
    await Promise.all(later);
    expect(rows.get(sheetId('u1'))).toMatchObject({ occupation: 'student' });
  });

  it('answers that arrive while a write is running become one more write with all of them, never overlapping writes', async () => {
    const { store, deps } = mk(null);
    await handleSession(post({}), deps);
    let running = 0, max = 0, writes = 0; const seen: Record<string, unknown>[] = [];
    const slow: StudyStore = { kind: 'sheet', async upsert(_id, r) { running++; max = Math.max(max, running); writes++; await new Promise((ok) => setTimeout(ok, 20)); seen.push(r); running--; } };
    await store.addEvent({ uid: 'u1', arm: 'p390', type: 'm_signup', ts: 1, props: { occupation: 'student' } });
    const a = mirrorToSheet(slow, store, 'u1');
    await store.addEvent({ uid: 'u1', arm: 'p390', type: 'm_final', ts: 2, props: { nps: 7 } });
    const b = mirrorToSheet(slow, store, 'u1'), c = mirrorToSheet(slow, store, 'u1');
    await Promise.all([a, b, c]);
    expect(max).toBe(1);
    expect(writes).toBe(2);
    expect(seen.at(-1)).toMatchObject({ occupation: 'student', nps: 7 });
  });

  it('at most 20 writes per account a minute; the rest is left to the next write or the sync script', async () => {
    const { store, deps } = mk(null);
    await handleSession(post({}), deps);
    let writes = 0; const sheet: StudyStore = { kind: 'sheet', async upsert() { writes++; } };
    const logs: string[] = [];
    for (let i = 0; i < 25; i++) await mirrorToSheet(sheet, store, 'u1', () => 1_000_000 + i, (m) => logs.push(m));
    expect(writes).toBe(20);
    expect(logs.join()).toMatch(/too many writes/);
    expect(await mirrorToSheet(sheet, store, 'u1', () => 1_000_000 + 61_000)).toBe(true);
  });

  it('accounts from before the merge: the older price survey fills the same two price columns, and a missing variant is the one the session shows', () => {
    const user = { uid: 'old', email: 'x@example.org', arm: 'p590', adFree: true, contactOk: false, consentAt: 0, createdAt: 0 } as const;
    const r = mvpRow(user, [{ uid: 'old', arm: 'p590', type: 'survey', ts: 1, props: { bargain_chf: 2.5, too_expensive_chf: 6, paid: true } }]);
    expect(r).toMatchObject({ price_bargain: 2.5, price_too_much: 6, mvp_paid: true, mvp_price_chf: 5.9, variant: expect.stringMatching(/^(review|summary)$/) });
  });

  it('one subscription verdict at a time does not write; the results answer writes them all', async () => {
    const { sheet, calls } = fakeSheet(), { deps } = mk(sheet);
    await handleSession(post({}), deps);
    await send(deps, 'sub_verdict', { service: 'Netflix', verdict: 'right' });
    await send(deps, 'ad_started', {});
    expect(calls).toEqual([]);
  });

  it('the latest answer wins, a later skip does not erase it, and moments only skipped are listed', async () => {
    const { sheet, rows } = fakeSheet(), { deps } = mk(sheet);
    await handleSession(post({}), deps);
    await send(deps, 'm_signup', { occupation: 'student' });
    await send(deps, 'm_signup', { occupation: 'employed' });
    await send(deps, 'm_signup', { skipped: true });
    await send(deps, 'm_cancel', { skipped: true, service: 'Spotify', via: 'checklist', outcome: 'not_cancelled' });
    await send(deps, 'm_price', { skipped: true, decision: 'paid', paid: true });
    const r = rows.get(sheetId('u1'))!;
    expect(r).toMatchObject({ occupation: 'employed', mvp_skipped: 'cancel, price', t3_service: 'Spotify', t3_method: 'checklist', t3_completed: false, mvp_decision: 'paid', mvp_paid: true, finished: false });
  });

  it('a sheet that fails never fails the answer (it is in Firestore; the next write repairs the row)', async () => {
    const { deps, store } = mk({ kind: 'sheet', async upsert() { throw new Error('sheet 500'); } });
    await handleSession(post({}), deps);
    const errors: unknown[] = [], orig = console.error; console.error = (...a: unknown[]) => { errors.push(a); };
    try { expect((await send(deps, 'm_signup', { occupation: 'student' })).status).toBe(200); } finally { console.error = orig; }
    expect((await store.userEvents('u1')).some((e) => e.type === 'm_signup')).toBe(true);
    expect(JSON.stringify(errors)).not.toMatch(/student|u1/);   // the log names the failure, not the answer or the account
  });

  it('without a sheet nothing changes', async () => {
    const { deps } = mk(null);
    await handleSession(post({}), deps);
    expect((await send(deps, 'm_signup', { occupation: 'student' })).status).toBe(200);
  });

  it('two accounts, two rows; the id does not reveal the account', async () => {
    const { sheet, rows } = fakeSheet(), { deps } = mk(sheet);
    for (const uid of ['u1', 'u2']) { await handleSession(post({}, uid), deps); await send(deps, 'm_signup', { age: '25_34' }, uid); }
    expect(rows.size).toBe(2);
    expect(sheetId('u1')).not.toContain('u1');
    expect(sheetId('u1')).toBe(sheetId('u1'));
  });

  it('the guess goes into the pilot\'s subs_count / subs_spend option ids', () => {
    const user = { uid: 'u', email: 'x@example.org', arm: 'p390', adFree: false, contactOk: false, consentAt: 0, createdAt: 0 } as const;
    const at = (guess_count: number, guess_chf: number) => mvpRow(user, [{ uid: 'u', arm: 'p390', type: 'guess', ts: 1, props: { guess_count, guess_chf } }]);
    expect([0, 1, 2, 3, 5, 6, 10, 11].map((n) => at(n, 0).subs_count)).toEqual(['0', '1_2', '1_2', '3_5', '3_5', '6_10', '6_10', '11p']);
    expect([0, 19.9, 20, 49.9, 50, 99, 100, 200, 201].map((n) => at(0, n).subs_spend)).toEqual(['lt20', 'lt20', '20_50', '20_50', '50_100', '50_100', '100_200', '100_200', 'gt200']);
  });

  it('the Summary counts the product rows too (since Dec 2026 the product is the study)', () => {
    const pilot = { id: 'p1', source: 'pilot', last_step: 't1', pmf: 'very', nps: 10 };
    const user = { uid: 'u', email: 'x@example.org', arm: 'p290', adFree: false, contactOk: false, consentAt: 0, createdAt: 0 } as const;
    const mvp = { id: sheetId('u'), ...mvpRow(user, [{ uid: 'u', arm: 'p290', type: 'm_final', ts: 1, props: { pmf: 'not', nps: 0 } }]) };
    expect(studyMetrics([pilot, mvp]).n).toBe(studyMetrics([pilot]).n + 1);
    expect(JSON.stringify(studyMetrics([pilot, mvp]).sections)).toContain('"Net Promoter Score","0"');   // (one 10, one 0) -> 0
  });
});
