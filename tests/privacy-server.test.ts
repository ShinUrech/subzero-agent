import { describe, expect, it } from 'vitest';
import { ADMIN_TRIES_PER_DAY, ipBucket, CONTACT_ALL_PER_DAY, CONTACT_MAX_CHARS, CONTACT_PER_DAY, handleContact, handleResults, handleSession, type Deps } from '../src/experiment/handlers.js';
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
/** The lists with e-mail addresses, deletion requests and messages: their own endpoint, not part of /api/results. */
const lists = async (deps: Deps) => (await handleResults(new Request('http://x/api/results?lists=1', { headers: { 'x-admin-code': 'team' } }), deps)).json() as Promise<Record<string, any>>;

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
    const r = await results(deps), l = await lists(deps);
    expect(r.contactable).toBe(2);
    expect(r.contact).toEqual({ optedIn: 4, unverified: 1, deletionRequested: 1, unconfirmed: 1 });   // numbers only
    expect(l.contact.list.map((x: { email: string }) => x.email).sort()).toEqual(['ok1@example.org', 'ok2@example.org']);
    expect(l.contact.list[0].at).toBe(NOW);
  });

  it('/results also lists the opt-ins whose address was never confirmed (older accounts never got the e-mail), without the ones who asked for deletion', async () => {
    verified = new Set(['ok1']);
    const { deps, store } = mk();
    for (const [uid, contactOk] of [['ok1', true], ['old1', true], ['old2', true], ['oldgone', true], ['noopt', false]] as const) await handleSession(req({ contactOk }, 'tok-' + uid), deps);
    delete store.users.get('old1')!.emailVerified;                           // an account from before the confirmation e-mail: the field is missing
    delete store.users.get('old2')!.contactAt; store.users.get('old2')!.consentAt = NOW - 5000;   // no contactAt: the consent time
    await handleContact(req({ kind: 'deletion' }, 'tok-oldgone'), deps);
    const r = await results(deps), l = await lists(deps);
    expect(l.contact.list).toEqual([{ email: 'ok1@example.org', at: NOW, confirmed: true }]);
    expect(l.contact.unconfirmed).toEqual([{ email: 'old1@example.org', at: NOW, confirmed: false }, { email: 'old2@example.org', at: NOW - 5000, confirmed: false }]);
    expect(r.contactable).toBe(1);
    expect(r.contact.unconfirmed).toBe(2);
  });
});

describe('the e-mail address at the end of the questions (Dec 2026: the test has no accounts)', () => {
  it('needs the session of the visitor, checks the address, keeps it on the account with the box, and the latest answer wins', async () => {
    const { deps, store, setNow } = mk();
    expect((await handleContact(req({ kind: 'email', email: 'ada@example.org', contactOk: true }, null), deps)).status).toBe(401);
    expect((await handleContact(req({ kind: 'email', email: 'ada@example.org' }), deps)).status).toBe(401);   // no session record yet
    await handleSession(req({}), deps);
    for (const email of ['', 'nope', 'a@b', 'x'.repeat(250) + '@example.org']) expect((await handleContact(req({ kind: 'email', email, contactOk: true }), deps)).status).toBe(400);
    expect(await (await handleContact(req({ kind: 'email', email: ' ada@example.org ', contactOk: false }), deps)).json()).toEqual({ ok: true });
    expect(store.users.get('u1')).toMatchObject({ contactEmail: 'ada@example.org', contactOk: false });
    expect(store.users.get('u1')!.contactAt).toBeUndefined();
    setNow(NOW + 5);
    await handleContact(req({ kind: 'email', email: 'ada@uni.example', contactOk: true }), deps);
    expect(store.users.get('u1')).toMatchObject({ contactEmail: 'ada@uni.example', contactOk: true, contactAt: NOW + 5 });
    expect(store.events.some((e) => JSON.stringify(e).includes('@'))).toBe(false);   // the address is never in the event log
  });

  it('/results lists a typed address with the box ticked as given (no confirmation link exists for it), not a typed one without the box', async () => {
    verified = new Set();
    const { deps } = mk();
    for (const uid of ['g1', 'g2']) await handleSession(req({}, 'tok-' + uid), deps);
    await handleContact(req({ kind: 'email', email: 'one@example.net', contactOk: true }, 'tok-g1'), deps);
    await handleContact(req({ kind: 'email', email: 'two@example.net', contactOk: false }, 'tok-g2'), deps);
    const l = await lists(deps);
    expect(l.contact.list.map((x: { email: string }) => x.email)).toEqual(['one@example.net']);
    expect((await results(deps)).contact).toEqual({ optedIn: 1, unverified: 0, deletionRequested: 0, unconfirmed: 0 });
  });
});

describe('GET /api/results: the admin code', () => {
  const get = (deps: Deps, code: string, ip = '7.7.7.7') => handleResults(new Request('http://x/api/results', { headers: { 'x-admin-code': code, 'x-forwarded-for': ip } }), deps);
  it(`gives one IP ${ADMIN_TRIES_PER_DAY} tries a day (right or wrong), then 429 even for the right code; other IPs and the next day are not affected`, async () => {
    const { deps, store, setNow } = mk();
    for (let i = 0; i < ADMIN_TRIES_PER_DAY - 1; i++) expect((await get(deps, 'guess' + i)).status).toBe(401);
    expect((await get(deps, 'team')).status).toBe(200);
    expect((await get(deps, 'team')).status).toBe(429);                     // the right code no longer helps from this IP today
    expect((await get(deps, 'guess')).status).toBe(429);
    expect((await get(deps, 'team', '8.8.8.8')).status).toBe(200);
    expect([...store.limits.keys()].join(' ')).not.toContain('7.7.7.7');
    setNow(NOW + 86_400_000);
    expect((await get(deps, 'team')).status).toBe(200);
  });
  it('tries made at the same time cannot get past the limit (counted before the code is compared)', async () => {
    const { deps } = mk();
    const all = await Promise.all(Array.from({ length: ADMIN_TRIES_PER_DAY + 20 }, (_, i) => get(deps, i === ADMIN_TRIES_PER_DAY + 10 ? 'team' : 'guess' + i)));
    expect(all.filter((r) => r.status === 429)).toHaveLength(20);
    expect(all[ADMIN_TRIES_PER_DAY + 10]!.status).toBe(429);
  });
});

describe('GET /api/results never carries the personal lists; GET /api/results?lists=1 does, behind the same code and limit', () => {
  const ask = (deps: Deps, path: 'results' | 'results-lists', code: string, ip = '7.7.7.7') => handleResults(new Request('http://x/api/results' + (path === 'results' ? '' : '?lists=1'), { headers: { 'x-admin-code': code, 'x-forwarded-for': ip } }), deps);
  async function seeded() {
    verified = new Set(['ok1']);
    const m = mk();
    for (const [uid, contactOk] of [['ok1', true], ['old1', true]] as const) await handleSession(req({ contactOk }, 'tok-' + uid), m.deps);
    await handleContact(req({ kind: 'deletion' }, 'tok-ok1'), m.deps);
    await handleContact(req({ kind: 'message', message: 'Please call me about the offer', replyTo: 'reply@elsewhere.example' }, 'tok-old1'), m.deps);
    return m;
  }
  it('the summary payload has no e-mail address, uid or message text, in any field', async () => {
    const { deps } = await seeded();
    const text = await (await ask(deps, 'results', 'team')).text();
    for (const secret of ['@', 'example.org', 'elsewhere', 'Please call me', 'ok1', 'old1']) expect(text).not.toContain(secret);
  });
  it('the lists are team only, with the same wrong-code answer, not cached, and 503 when no code is set up', async () => {
    const { deps } = await seeded();
    const no = await ask(deps, 'results-lists', 'wrong');
    expect(no.status).toBe(401);
    expect(await no.json()).toEqual({ error: 'Wrong code.' });
    expect((await handleResults(new Request('http://x/api/results?lists=1'), deps)).status).toBe(401);
    const yes = await ask(deps, 'results-lists', 'team');
    expect(yes.status).toBe(200);
    expect(yes.headers.get('cache-control')).toBe('no-store');
    const l = await yes.json() as Record<string, any>;
    expect(l.deletionRequests.map((x: { email: string }) => x.email)).toEqual(['ok1@example.org']);
    expect(l.contactMessages.map((x: { message: string }) => x.message)).toEqual(['Please call me about the offer']);
    expect(l.contact.unconfirmed.map((x: { email: string }) => x.email)).toEqual(['old1@example.org']);
    expect((await handleResults(new Request('http://x/api/results?lists=1', { headers: { 'x-admin-code': 'x' } }), mk({}).deps)).status).toBe(503);
  });
  it('both endpoints draw on one daily limit per IP, and the lists are refused once it is used up', async () => {
    const { deps } = await seeded();
    for (let i = 0; i < ADMIN_TRIES_PER_DAY - 1; i++) expect((await ask(deps, i % 2 ? 'results' : 'results-lists', 'guess' + i)).status).toBe(401);
    expect((await ask(deps, 'results-lists', 'team')).status).toBe(200);
    expect((await ask(deps, 'results-lists', 'team')).status).toBe(429);
    expect((await ask(deps, 'results', 'team')).status).toBe(429);
    expect((await ask(deps, 'results-lists', 'team', '8.8.8.8')).status).toBe(200);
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
    expect((await lists(deps)).deletionRequests).toEqual([{ uid: 'u1', email: 'u1@example.org', at: NOW }]);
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

  it('stores a message without a login, links it to the account when logged in, and shows the newest first on /results (in the lists)', async () => {
    const { deps, store, setNow } = mk();
    expect((await handleContact(req({ kind: 'message', message: ' Hello team ', replyTo: 'me@example.com' }, null, { 'x-forwarded-for': '1.2.3.4' }), deps)).status).toBe(200);
    setNow(NOW + 1000);
    expect((await handleContact(req({ kind: 'message', message: 'From my account' }, 'tok-u9', { 'x-forwarded-for': '5.6.7.8' }), deps)).status).toBe(200);
    expect(store.messages).toEqual([
      { at: NOW, uid: null, accountEmail: null, replyTo: 'me@example.com', message: 'Hello team' },
      { at: NOW + 1000, uid: 'u9', accountEmail: 'u9@example.org', replyTo: null, message: 'From my account' },
    ]);
    expect([...store.limits.keys()].join(' ')).not.toContain('1.2.3.4');   // the limit key is a hash, never the IP itself
    const r = await lists(deps);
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

  it(`senders without a login share ${CONTACT_ALL_PER_DAY} a day; using it up does not block logged-in senders, and /results lists every message`, async () => {
    const { deps, store } = mk();
    const send = (ip: string, token: string | null = null) => handleContact(req({ kind: 'message', message: 'm ' + ip }, token, { 'x-forwarded-for': ip }), deps);
    for (let i = 0; i < CONTACT_ALL_PER_DAY; i++) expect((await send(`10.1.${Math.floor(i / CONTACT_PER_DAY)}.${i % CONTACT_PER_DAY}`)).status).toBe(200);
    expect((await send('10.2.0.1')).status).toBe(429);                      // a fresh IP without a login: the shared pool is used up
    expect((await send('10.2.0.2', 'tok-u5')).status).toBe(200);            // logged in: its own limits only
    expect(store.limits.has('contact-all_2026-12-05')).toBe(false);
    const r = await lists(deps);
    expect(r.contactMessages).toHaveLength(CONTACT_ALL_PER_DAY + 1);        // nothing cut: the oldest message is still shown
    expect(r.contactMessages.filter((m: { uid: string | null }) => m.uid === 'u5')).toHaveLength(1);
  });

  it('counts an IPv6 address by its /64 network and an IPv4-mapped one as that IPv4 address', async () => {
    expect(ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(ipBucket('2001:0db8:0001:0002::1'));
    expect(ipBucket('2001:db8:1:2::1')).not.toBe(ipBucket('2001:db8:1:3::1'));
    expect(ipBucket('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(ipBucket('::ffff:102:304')).toBe('1.2.3.4');
    expect(ipBucket('1.2.3.4')).toBe('1.2.3.4');
    expect(ipBucket('local')).toBe('local');
    const { deps } = mk();
    const send = (ip: string) => handleContact(req({ kind: 'message', message: 'hi' }, null, { 'x-forwarded-for': ip }), deps);
    for (let i = 0; i < CONTACT_PER_DAY; i++) expect((await send(`2001:db8:5:6:${i + 1}::${i + 7}`)).status).toBe(200);   // a new address in the same /64 each time
    expect((await send('2001:db8:5:6:ffff::1')).status).toBe(429);
    expect((await send('2001:db8:5:7::1')).status).toBe(200);               // another /64
  });

  it('with IP_KEY_SECRET the IP key is an HMAC with that secret, not a hash anyone can recompute', async () => {
    const { createHash, createHmac } = await import('node:crypto');
    const plain = 'contact-ip-' + createHash('sha256').update('subzero-contact:1.2.3.4').digest('hex').slice(0, 32);
    const a = mk({ ADMIN_CODE: 'team' });
    await handleContact(req({ kind: 'message', message: 'hi' }, null, { 'x-forwarded-for': '1.2.3.4' }), a.deps);
    expect(a.store.limits.has(plain + '_2026-12-05')).toBe(true);           // without the secret: the plain hash
    const b = mk({ ADMIN_CODE: 'team', IP_KEY_SECRET: 's3cret' });
    await handleContact(req({ kind: 'message', message: 'hi' }, null, { 'x-forwarded-for': '1.2.3.4' }), b.deps);
    const keys = [...b.store.limits.keys()];
    expect(keys).not.toContain(plain + '_2026-12-05');
    expect(keys).toContain('contact-ip-' + createHmac('sha256', 's3cret').update('contact:1.2.3.4').digest('hex').slice(0, 32) + '_2026-12-05');
  });
});
