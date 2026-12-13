/**
 * Dec 2026: the product is the study. The pilot's questions the product now asks land in the pilot's columns, and the behaviour the study needs
 * (own or sample, failed reads, the pricing funnel, what reading and cancelling cost) is recorded and copied to the sheet.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { handleAgent, handleAuditAuthed, handleEvent, handleSession, type Deps } from '../src/experiment/handlers.js';
import { mvpRow } from '../src/experiment/sheet-row.js';
import { MemoryStore, type EventDoc } from '../src/experiment/store.js';
import { MemoryAgentRuns, type AgentKit, type RunView } from '../src/hosted/agent-types.js';
import type { BrowserProvider } from '../src/hosted/browserbase.js';
import { COLUMNS } from '../src/study/fields.js';

const user = { uid: 'u', email: 'x@example.org', arm: 'p390', adFree: false, contactOk: false, consentAt: 0, createdAt: 0 } as const;
let ts = 0;
const e = (type: string, props: Record<string, unknown> = {}): EventDoc => ({ uid: 'u', arm: 'p390', type, ts: ++ts, props: props as EventDoc['props'] });

describe('product row: the pilot questions the product now asks', () => {
  it('sign-up, results, cancel, sample and privacy answers fill the pilot\'s columns', () => {
    const r = mvpRow(user, [
      e('m_signup', { occupation: 'student', unwanted_charge: 'month', comfort_pre: 2 }),
      e('m_results', { found_count: 4, right_count: 3, wrong_count: 1, price_wrong_count: 0, missed_count: 0, seq_list: 6, comfort_post: 4, statement_bank: 'ubs' }),
      e('m_cancel', { seq_cancel: 5, l_agent_trust: 4, service: 'Netflix', via: 'agent', outcome: 'cancelled' }),
      e('m_sample', { sample_reason: 'privacy' }),
      e('m_privacy', { l_priv_trust: 4, variant: 'review', anon_mode: 'clean' }),
    ]);
    expect(r).toMatchObject({ comfort_pre: 2, unwanted_charge: 'month', t2_seq: 6, comfort_post: 4, t1_bank: 'ubs', t3_seq: 5, t1_sample_reason: 'privacy', trust_device: 4, l_priv_trust: 4, t3_method: 'agent', t3_completed: true });
  });
  it('every column the row may fill is a sheet column (otherwise the sheet copy would drop it silently)', () => {
    const r = mvpRow(user, [e('statement_read', { statement: 'own', seconds: 9, cost_usd: 0.01 }), e('agent_run', { run: 'r1', status: 'finished', minutes: 3, cost_usd: 0.02 })]);
    for (const k of Object.keys(r)) expect(COLUMNS, k).toContain(k);
  });
});

describe('product row: behaviour', () => {
  it('own or sample from every read (both ways), not only the opt-in privacy screen', () => {
    expect(mvpRow(user, [e('statement_read', { statement: 'sample' })])).toMatchObject({ t1_choice: 'sample', mvp_sample_reads: 1, mvp_own_reads: 0, t1_read_ok: true });
    expect(mvpRow(user, [e('statement_read', { statement: 'sample' }), e('statement_read', { statement: 'own', anon_mode: 'raw' })])).toMatchObject({ t1_choice: 'own', mvp_own_reads: 1, mvp_reads: 2 });
    expect(mvpRow(user, [e('statement_read', {})]).t1_choice).toBe('');   // reads from before Dec 2026 do not say
  });
  it('failed reads as the pilot recorded them (attempts, read ok, last error)', () => {
    expect(mvpRow(user, [e('statement_failed', { status: 400, error: 'Could not find the date and amount columns in this file.' })]))
      .toMatchObject({ t1_attempts: 1, t1_read_ok: false, mvp_read_errors: 1, t1_error: 'Could not find the date and amount columns in this file.' });
    expect(mvpRow(user, [e('statement_failed', { status: 400, error: 'x' }), e('statement_read', { statement: 'own' })])).toMatchObject({ t1_attempts: 2, t1_read_ok: true, mvp_read_errors: 1 });
  });
  it('t1_bank is the bank of an own statement: an answer about the made-up sample statement does not count', () => {
    expect(mvpRow(user, [e('m_results', { found_count: 8, statement_bank: 'wise', sample: true })]).t1_bank).toBe('');
    expect(mvpRow(user, [e('m_results', { found_count: 3, statement_bank: 'ubs' }), e('m_results', { found_count: 8, statement_bank: 'wise', sample: true }), e('m_results', { found_count: 8, sample: true })]).t1_bank).toBe('ubs');
  });
  it('what reading costs: seconds of the last read and the model cost of all reads', () => {
    expect(mvpRow(user, [e('statement_read', { seconds: 12, cost_usd: 0.0312 }), e('statement_read', { seconds: 8, cost_usd: 0.0201 })])).toMatchObject({ mvp_read_seconds: 8, mvp_ai_cost_usd: 0.05 });
  });
  it('the pricing funnel: ads, offers seen and clicked, checkouts opened and left', () => {
    const r = mvpRow(user, [e('ad_started'), e('ad_finished'), e('ad_started'), e('offer_shown'), e('offer_shown'), e('offer_clicked'), e('checkout_started'), e('checkout_cancelled'), e('m_price', { decision: 'checkout_cancelled', paid: false })]);
    expect(r).toMatchObject({ mvp_ads_started: 2, mvp_ads_finished: 1, mvp_offers_shown: 2, mvp_offer_clicks: 1, mvp_checkouts_started: 1, mvp_checkouts_cancelled: 1, mvp_decision: 'checkout_cancelled', mvp_paid: false, mvp_price_chf: 3.9 });
  });
  it('the e-mail is in the row for accounts made with the sign-up text that says so, and for /testing (older ones were told it is not); mvp_contact_ok says whether it may be used', () => {
    expect(mvpRow({ ...user, emailInSheet: true }, [])).toMatchObject({ email: 'x@example.org', mvp_contact_ok: false });
    expect(mvpRow(user, []).email).toBe('');                              // signed up under 'without my e-mail address'
    expect(mvpRow(user, [e('visit', { ref: 'testing' })]).email).toBe('x@example.org');   // a made-up /testing account
    expect(mvpRow({ ...user, contactOk: true }, [])).toMatchObject({ mvp_contact_ok: true });
    expect(mvpRow(user, [e('m_final', { launch_ok: true })])).toMatchObject({ mvp_contact_ok: true });
  });
  it('an account of the account-less test (Dec 2026) keeps the address typed at its end in the email column', () => {
    expect(mvpRow({ ...user, email: '', contactEmail: 'typed@example.org', contactOk: true }, [])).toMatchObject({ email: 'typed@example.org', mvp_contact_ok: true });
  });
  it('where they came from and the screen (first visit), files of the last read, the holder found by the redactor itself', () => {
    const r = mvpRow(user, [e('visit', { ref: 'dp', device: 'mobile' }), e('visit', { ref: 'direct', device: 'desktop' }), e('statement_read', { files: 3 }),
      e('privacy_review', { anon_mode: 'clean', variant: 'review', rows_read: 9, rows_sent: 9, kind: 'csv', sample: false, holder_auto: true })]);
    expect(r).toMatchObject({ ref: 'dp', device: 'mobile', t1_files: 3, t1_holder_auto: true });
    expect(mvpRow(user, [])).toMatchObject({ ref: '', device: '', t1_files: '', t1_seconds: '', t2_seconds: '', t3_seconds: '', minutes_total: '' });
  });
  it('time per step from the event times: upload, marking the list, cancelling, and minutes to the final feedback', () => {
    const at = (type: string, sec: number, props: Record<string, unknown> = {}): EventDoc => ({ uid: 'u', arm: 'p390', type, ts: 1_000 * sec, props: props as EventDoc['props'] });
    const r = mvpRow({ ...user, createdAt: 0, finalAt: 1_000 * 600 }, [
      at('m_signup', 5), at('guess', 20, { skipped: true }), at('statement_read', 65), at('m_results', 155, { found_count: 2 }),
      at('cancel_confirm_opened', 200), at('cancel_confirm_opened', 230), at('m_cancel', 290, { via: 'checklist', outcome: 'cancelled' }), at('m_final', 600, { pmf: 'very' }),
    ]);
    expect(r).toMatchObject({ t1_seconds: 45, t2_seconds: 90, t3_seconds: 60, minutes_total: 10 });   // t3 from the Cancel pressed last before the answer
  });
  it('agent runs: counted once per run, how the last ended, minutes and cost', () => {
    const r = mvpRow(user, [e('agent_run', { run: 'a', status: 'finished', minutes: 4, cost_usd: 0.03 }), e('agent_run', { run: 'a', status: 'finished', minutes: 4, cost_usd: 0.03 }), e('agent_run', { run: 'b', status: 'failed', minutes: 1.5, cost_usd: 0.01 })]);
    expect(r).toMatchObject({ mvp_agent_runs: 2, mvp_agent_finished: 1, mvp_agent_last: 'failed', mvp_agent_minutes: 5.5, mvp_agent_cost_usd: 0.04 });
    expect(mvpRow(user, []).mvp_agent_runs).toBe(0);
  });
});

// ---- the server: event rules, the read, the agent
function mk(agent: AgentKit | null = null) {
  const store = new MemoryStore(() => 0.5);
  let t = Date.UTC(2026, 11, 5, 12);
  const deps: Deps = { store, now: () => (t += 1000), env: {}, fetch: async () => new Response('{}', { status: 500 }), agent,
    verify: async (tok) => (tok.startsWith('tok-') ? { uid: tok.slice(4), email: `${tok.slice(4)}@example.org` } : null) };
  return { store, deps };
}
const req = (path: string, body: unknown, headers: Record<string, string> = {}) => new Request('http://x' + path, { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer tok-u1', 'content-type': 'application/json', ...headers } });

describe('server: the new answers and what is recorded', () => {
  it('comfort_ answers only 1..5, seq_ only 1..7; m_sample is a known event', async () => {
    const { store, deps } = mk();
    await handleSession(req('/api/session', {}), deps);
    expect((await handleEvent(req('/api/event', { type: 'm_signup', props: { comfort_pre: 3 } }), deps)).status).toBe(200);
    expect((await handleEvent(req('/api/event', { type: 'm_results', props: { seq_list: 7, comfort_post: 6 } }), deps)).status).toBe(200);
    expect((await handleEvent(req('/api/event', { type: 'm_cancel', props: { seq_cancel: 8 } }), deps)).status).toBe(200);
    expect((await handleEvent(req('/api/event', { type: 'm_sample', props: { sample_reason: 'effort' } }), deps)).status).toBe(200);
    expect((await handleEvent(req('/api/event', { type: 'visit', props: { ref: 'dp', device: 'mobile' } }), deps)).status).toBe(200);
    const ev = await store.userEvents('u1');
    expect(ev.find((x) => x.type === 'm_signup')!.props).toEqual({ comfort_pre: 3 });
    expect(ev.find((x) => x.type === 'm_results')!.props).toEqual({ seq_list: 7 });   // comfort_post 6 is out of range: dropped
    expect(ev.find((x) => x.type === 'm_cancel')!.props).toEqual({});
    expect(ev.find((x) => x.type === 'm_sample')!.props).toEqual({ sample_reason: 'effort' });
  });

  it('a read records own or sample and the model cost; the cost never reaches the page', async () => {
    const { store, deps } = mk();
    await handleSession(req('/api/session', {}), deps);
    const call = async () => ({ text: '{"currency":"CHF","subscriptions":[{"name":"Netflix","amount":18.9,"cycle":"month","lastCharge":"2026-10-06"}]}', costUsd: 0.0123 });
    const statement = 'Date,Description,Amount\n2026-09-06,NETFLIX.COM,-18.90\n2026-10-06,NETFLIX.COM,-18.90';
    const res = await handleAuditAuthed(req('/api/audit', { statement }, { 'x-anon-mode': 'clean', 'x-statement': 'sample' }), deps, call);
    expect(res.status).toBe(200);
    expect([...res.headers.keys()].filter((k) => /cost/i.test(k))).toEqual([]);
    expect(JSON.stringify(await res.json())).not.toMatch(/cost/i);
    const read = (await store.userEvents('u1')).find((x) => x.type === 'statement_read')!;
    expect(read.props).toMatchObject({ anon_mode: 'clean', statement: 'sample', cost_usd: 0.0123 });
  });

  it('a failed read is recorded with the message the user saw; the "which sign?" question is not a failure', async () => {
    const { store, deps } = mk();
    await handleSession(req('/api/session', {}), deps);
    const call = async () => ({ text: '{}', costUsd: 0 });
    expect((await handleAuditAuthed(req('/api/audit', { statement: 'too short' }, { 'x-anon-mode': 'clean', 'x-statement': 'own' }), deps, call)).status).toBe(400);
    const failed = (await store.userEvents('u1')).filter((x) => x.type === 'statement_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.props).toMatchObject({ status: 400, statement: 'own', anon_mode: 'clean' });
    expect(String(failed[0]!.props.error)).toMatch(/too little text/);
  });

  it('an agent run that ends adds one agent_run event (not again when the page reads it later)', async () => {
    const page = { goto: async () => null, url: () => 'https://www.netflix.com/account' } as unknown as Page;
    const browser: BrowserProvider = { async create() { return { id: 'bb1', connectUrl: 'wss://x', liveUrl: 'https://live.example/x' }; }, async connect() { return { page, disconnect: async () => {} }; }, async release() {} };
    const kit: AgentKit = { browser, runs: new MemoryAgentRuns(), client: { messages: { create: async () => { throw new Error('no model'); } } } as unknown as AgentKit['client'], model: 'test', perDay: 3 };
    const { store, deps } = mk(kit);
    await handleSession(req('/api/session', {}), deps);
    const run = await (await handleAgent(req('/api/agent', { action: 'start', service: 'Netflix', url: 'https://www.netflix.com/account' }), deps)).json() as RunView;
    expect((await store.userEvents('u1')).filter((x) => x.type === 'agent_run')).toHaveLength(0);
    const stopped = await (await handleAgent(req('/api/agent', { action: 'stop', id: run.id }), deps)).json() as RunView;
    expect(stopped.status).toBe('stopped');
    await handleAgent(new Request('http://x/api/agent?id=' + run.id, { headers: { authorization: 'Bearer tok-u1' } }), deps);
    const runs = (await store.userEvents('u1')).filter((x) => x.type === 'agent_run');
    expect(runs).toHaveLength(1);
    expect(runs[0]!.props).toMatchObject({ run: run.id, status: 'stopped', service: 'Netflix', turns_count: 0 });
  });
});
