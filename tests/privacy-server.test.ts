import { describe, expect, it } from 'vitest';
import { CONTACT_MAX_CHARS, CONTACT_PER_DAY, handleContact, handleResults, handleSession, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore } from '../src/experiment/store.js';

// Accounts and privacy: the e-mail check (emailVerified from the login token), the "e-mail me later" list, "Delete my data" (a request, never a deletion)
// and the /contact form (stored, limited per IP and per account, shown to the team on /results).
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
let verified = new Set<string>();
function mk(env: Deps['env'] = { ADMIN_CODE: 'team' }) {
  const store = new MemoryStore(() => 0.5);
  let now = NOW;
  const deps: Deps = { store, now: () => now, env, fetch: async () => new Response('{}', { status: 500 }),
    verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org`, emailVerified: verified.has(t.slice(4)) } : null) };
  return { store, deps, setNow: (t: number) => { now = t; } };
}
const req = (body: unknown, token: string | null = 'tok-u1', headers: Record<string, string> = {}) => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const results = async (deps: Deps) => (await handleResults(new Request('http://x/api/results', { headers: { 'x-admin-code': 'team' } }), deps)).json() as Promise<Record<string, any>>;

describe('e-mail confirmation and the contact opt-in', () => {
  it('records emailVerified from the login token, also when it changes after sign-up, and stores when the opt-in was ticked', async () => {
    verified = new Set();
    const { deps, store } = mk();
    const a = await (await handleSession(req({ contactOk: true }), deps)).json() as Record<string, unknown>;
    expect(a).toMatchObject({ emailVerified: false, contactOk: true, deletionRequestedAt: null });
    expect(store.users.get('u1')).toMatchObject({ contactOk: true, contactAt: NOW, emailVerified: false });
    verified.add('u1');   // the link in Firebase's e-mail was clicked: the next token says so
    const b = await (await handleSession(req({}), deps)).json() as Record<string, unknown>;
    expect(b.emailVerified).toBe(true);
    expect(store.users.get('u1')!.emailVerified).toBe(true);
    await handleSession(req({ contactOk: false }, 'tok-u2'), deps);
    expect(store.users.get('u2')!.contactAt).toBeUndefined();   // no opt-in, no time
  });

  it('/results lists only opted-in, confirmed addresses without a deletion request; contactable counts the same people', async () => {
    verified = new Set(['ok1', 'ok2', 'gone', 'noopt']);
    const { deps } = mk();
    for (const [uid, contactOk] of [['ok1', true], ['ok2', true], ['unconfirmed', true], ['gone', true], ['noopt', false]] as const) await handleSession(req({ contactOk }, 'tok-' + uid), deps);
    await handleContact(req({ kind: 'deletion' }, 'tok-gone'), deps);
    const r = await results(deps);
    expect(r.contactable).toBe(2);
    expect(r.contact).toMatchObject({ optedIn: 4, unverified: 1, deletionRequested: 1 });
    expect(r.contact.list.map((x: { email: string }) => x.email).sort()).toEqual(['ok1@example.org', 'ok2@example.org']);
    expect(r.contact.list[0].at).toBe(NOW);
  });
});

describe('"Delete my data": a request to the team, never an automatic deletion', () => {
  it('needs a login, is recorded once per account, marks the account, and deletes nothing', async () => {
    verified = new Set();
    const { deps, store, setNow } = mk();
    await handleSession(req({ contactOk: true }), deps);
    await store.putSubs('u1', [{ name: 'Netflix', amount: 18.9, cycle: 'month', currency: 'CHF', lastCharge: null, manual: false, cancelled: false, sample: false, how: null, hint: null, cancelUrl: null }]);
    expect((await handleContact(req({ kind: 'deletion' }, null), deps)).status).toBe(401);
    const first = await (await handleContact(req({ kind: 'deletion' }), deps)).json() as Record<string, unknown>;
    expect(first).toEqual({ ok: true, requestedAt: NOW, already: false });
    setNow(NOW + 60_000);
    const again = await (await handleContact(req({ kind: 'deletion' }), deps)).json() as Record<string, unknown>;
    expect(again).toEqual({ ok: true, requestedAt: NOW, already: true });   // the first request stands
    expect([...store.deletions.values()]).toEqual([{ uid: 'u1', email: 'u1@example.org', at: NOW }]);
    expect(store.users.get('u1')!.deletionRequestedAt).toBe(NOW);
    expect(await store.getSubs('u1')).toHaveLength(1);                     // nothing was deleted
    const s = await (await handleSession(req({}), deps)).json() as Record<string, unknown>;
    expect(s.deletionRequestedAt).toBe(NOW);                                 // the account menu shows it
    const r = await results(deps);
    expect(r.deletionRequests).toEqual([{ uid: 'u1', email: 'u1@example.org', at: NOW }]);
  });
});

describe('POST /api/contact (the /contact form)', () => {
  it('checks the message and the optional reply address', async () => {
    const { deps, store } = mk();
    for (const body of [{ kind: 'message', message: '   ' }, { kind: 'message', message: 'x'.repeat(CONTACT_MAX_CHARS + 1) }, { kind: 'message', message: 'hi', replyTo: 'not an address' }, { kind: 'other' }, { message: 'hi' }]) {
      expect((await handleContact(req(body, null), deps)).status).toBe(400);
    }
    expect(store.messages).toHaveLength(0);
  });

  it('stores a message without a login, links it to the account when logged in, and shows the newest first on /results', async () => {
    const { deps, store, setNow } = mk();
    expect((await handleContact(req({ kind: 'message', message: ' Hello team ', replyTo: 'me@example.com' }, null, { 'x-forwarded-for': '1.2.3.4' }), deps)).status).toBe(200);
    setNow(NOW + 1000);
    expect((await handleContact(req({ kind: 'message', message: 'From my account' }, 'tok-u9', { 'x-forwarded-for': '5.6.7.8' }), deps)).status).toBe(200);
    expect(store.messages).toEqual([
      { at: NOW, uid: null, accountEmail: null, replyTo: 'me@example.com', message: 'Hello team' },
      { at: NOW + 1000, uid: 'u9', accountEmail: 'u9@example.org', replyTo: null, message: 'From my account' },
    ]);
    expect([...store.limits.keys()].join(' ')).not.toContain('1.2.3.4');   // the limit key is a one-way hash, never the IP itself
    const r = await results(deps);
    expect(r.contactMessages.map((m: { message: string }) => m.message)).toEqual(['From my account', 'Hello team']);
    expect((await handleResults(new Request('http://x/api/results', { headers: { 'x-admin-code': 'wrong' } }), deps)).status).toBe(401);
  });

  it(`allows ${CONTACT_PER_DAY} messages a day per IP and per account, and again the next day`, async () => {
    const { deps, store, setNow } = mk();
    const send = (ip: string, token: string | null = null) => handleContact(req({ kind: 'message', message: 'hi' }, token, { 'x-forwarded-for': ip }), deps);
    for (let i = 0; i < CONTACT_PER_DAY; i++) expect((await send('9.9.9.9')).status).toBe(200);
    expect((await send('9.9.9.9')).status).toBe(429);
    expect((await send('9.9.9.10')).status).toBe(200);                      // another IP
    for (let i = 0; i < CONTACT_PER_DAY; i++) expect((await send('10.0.0.' + i, 'tok-u1')).status).toBe(200);
    expect((await send('10.0.0.99', 'tok-u1')).status).toBe(429);           // the same account from yet another IP
    setNow(NOW + 86_400_000);
    expect((await send('9.9.9.9')).status).toBe(200);
    expect(store.messages).toHaveLength(CONTACT_PER_DAY * 2 + 2);
  });
});
