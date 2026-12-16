import { describe, expect, it } from 'vitest';
import { cleanSubs, handleAgent, handleAuditAuthed, handleSession, handleSubs, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore } from '../src/experiment/store.js';

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
function mk(env: Deps['env'] = {}, fetchImpl?: typeof fetch) {
  const store = new MemoryStore();
  const deps: Deps = { store, now: () => NOW, env, fetch: fetchImpl ?? (async () => new Response('{}', { status: 500 })),
    verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
  return { store, deps };
}
const post = (body: unknown, token: string | null = 'tok-u1', method = 'POST', extra: Record<string, string> = {}) => new Request('http://x/api', { method, body: method === 'GET' ? undefined : JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra } });

describe('accounts', () => {
  it('are created once and nothing is overwritten after sign-up', async () => {
    const { store } = mk();
    const first = await store.getOrCreateUser({ uid: 'u0', email: 'u0@x.org', now: NOW });
    expect(first).toEqual({ uid: 'u0', email: 'u0@x.org', emailVerified: false, consentAt: NOW, createdAt: NOW });
    const again = await store.getOrCreateUser({ uid: 'u0', email: 'changed@x.org', now: NOW + 1 });
    expect(again.email).toBe('u0@x.org');
    expect(again.consentAt).toBe(NOW);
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
  it('needs a valid login, creates the account on the first call and returns only the slim account shape', async () => {
    const { deps, store } = mk();
    expect((await handleSession(post({}, null), deps)).status).toBe(401);
    expect((await handleSession(post({}, 'nope'), deps)).status).toBe(401);
    const a = await (await handleSession(post({ contactOk: true, emailInSheet: true }), deps)).json();
    expect(a).toEqual({ id: 'u1', email: 'u1@example.org', guest: false, emailVerified: false, deletionRequestedAt: null, reminders: { enabled: false, daysBefore: 3 } });
    // nothing from the experiment is written any more, whatever an old page sends
    expect(store.users.get('u1')).toEqual({ uid: 'u1', email: 'u1@example.org', emailVerified: false, consentAt: NOW, createdAt: NOW });
    await handleSession(post({}), deps);
    expect(store.users.get('u1')!.consentAt).toBe(NOW);   // set on the server at sign-up, not changed later
  });

  it('copes with an old account document that still has the experiment fields, and leaves them alone', async () => {
    const { deps, store } = mk();
    store.users.set('u1', { uid: 'u1', email: 'u1@example.org', consentAt: 1, createdAt: 1, arm: 'p390', adFree: true, variant: 'review', contactOk: true, contactAt: 2, finalAt: 3, stripeCustomer: 'cus_1', emailInSheet: true, reminders: { enabled: true, daysBefore: 3, updatedAt: 5 } } as never);
    const out = await (await handleSession(post({}), deps)).json() as Record<string, unknown>;
    expect(out).toEqual({ id: 'u1', email: 'u1@example.org', guest: false, emailVerified: false, deletionRequestedAt: null, reminders: { enabled: true, daysBefore: 3 } });
    expect(store.users.get('u1')).toMatchObject({ arm: 'p390', adFree: true, finalAt: 3, stripeCustomer: 'cus_1' });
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
  it('needs a login, ignores the old access code and caps at 10 a day', async () => {
    const { deps } = mk({ ACCESS_CODE: 'old-code' });
    expect((await handleAuditAuthed(post({ csv: CSV }, null), deps, model)).status).toBe(401);
    await handleSession(post({}), deps);
    for (let i = 0; i < 10; i++) expect((await handleAuditAuthed(post({ csv: CSV }), deps, model)).status).toBe(200);
    const eleventh = await handleAuditAuthed(post({ csv: CSV }), deps, model);
    expect(eleventh.status).toBe(429);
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
    expect(JSON.stringify([...store.users.values(), ...store.subs.values()])).not.toMatch(/Ada|CH93|NETFLIX\.COM Karte|Keller/);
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

