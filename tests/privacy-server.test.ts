import { describe, expect, it } from 'vitest';
import { ipBucket, CONTACT_ALL_PER_DAY, CONTACT_MAX_CHARS, CONTACT_PER_DAY, handleContact, handleSession, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore } from '../src/experiment/store.js';

// Accounts and privacy: the e-mail check (emailVerified from the login token), "Delete my data" (a request, never a deletion)
// and the /contact form (stored, limited per IP and per account; the team reads it with npm run inbox).
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
let verified = new Set<string>();
function mk(env: Deps['env'] = {}) {
  const store = new MemoryStore();
  let now = NOW;
  const deps: Deps = { store, now: () => now, env, fetch: async () => new Response('{}', { status: 500 }),
    verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org`, emailVerified: verified.has(t.slice(4)) } : null) };
  return { store, deps, setNow: (t: number) => { now = t; } };
}
const req = (body: unknown, token: string | null = 'tok-u1', headers: Record<string, string> = {}) => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
describe('e-mail confirmation', () => {
  it('records emailVerified from the login token, also when it changes after sign-up', async () => {
    verified = new Set();
    const { deps, store } = mk();
    const a = await (await handleSession(req({}), deps)).json() as Record<string, unknown>;
    expect(a).toMatchObject({ emailVerified: false, deletionRequestedAt: null });
    expect(store.users.get('u1')).toMatchObject({ emailVerified: false, consentAt: NOW, createdAt: NOW });
    verified.add('u1');   // the link in Firebase's e-mail was clicked: the next token says so
    const b = await (await handleSession(req({}), deps)).json() as Record<string, unknown>;
    expect(b.emailVerified).toBe(true);
    expect(store.users.get('u1')!.emailVerified).toBe(true);
  });
});

describe('"Delete my data": a request to the team, never an automatic deletion', () => {
  it('needs a login, is recorded once per account, marks the account, and deletes nothing', async () => {
    verified = new Set();
    const { deps, store, setNow } = mk();
    await handleSession(req({}), deps);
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

  it('stores a message without a login and links it to the account when logged in', async () => {
    const { deps, store, setNow } = mk();
    expect((await handleContact(req({ kind: 'message', message: ' Hello team ', replyTo: 'me@example.com' }, null, { 'x-forwarded-for': '1.2.3.4' }), deps)).status).toBe(200);
    setNow(NOW + 1000);
    expect((await handleContact(req({ kind: 'message', message: 'From my account' }, 'tok-u9', { 'x-forwarded-for': '5.6.7.8' }), deps)).status).toBe(200);
    expect(store.messages).toEqual([
      { at: NOW, uid: null, accountEmail: null, replyTo: 'me@example.com', message: 'Hello team' },
      { at: NOW + 1000, uid: 'u9', accountEmail: 'u9@example.org', replyTo: null, message: 'From my account' },
    ]);
    expect([...store.limits.keys()].join(' ')).not.toContain('1.2.3.4');   // the limit key is a hash, never the IP itself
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

  it(`senders without a login share ${CONTACT_ALL_PER_DAY} a day; using it up does not block logged-in senders, and nothing is cut`, async () => {
    const { deps, store } = mk();
    const send = (ip: string, token: string | null = null) => handleContact(req({ kind: 'message', message: 'm ' + ip }, token, { 'x-forwarded-for': ip }), deps);
    for (let i = 0; i < CONTACT_ALL_PER_DAY; i++) expect((await send(`10.1.${Math.floor(i / CONTACT_PER_DAY)}.${i % CONTACT_PER_DAY}`)).status).toBe(200);
    expect((await send('10.2.0.1')).status).toBe(429);                      // a fresh IP without a login: the shared pool is used up
    expect((await send('10.2.0.2', 'tok-u5')).status).toBe(200);            // logged in: its own limits only
    expect(store.limits.has('contact-all_2026-12-05')).toBe(false);
    expect(store.messages).toHaveLength(CONTACT_ALL_PER_DAY + 1);           // nothing cut
    expect(store.messages.filter((m) => m.uid === 'u5')).toHaveLength(1);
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
    const a = mk();
    await handleContact(req({ kind: 'message', message: 'hi' }, null, { 'x-forwarded-for': '1.2.3.4' }), a.deps);
    expect(a.store.limits.has(plain + '_2026-12-05')).toBe(true);           // without the secret: the plain hash
    const b = mk({ IP_KEY_SECRET: 's3cret' });
    await handleContact(req({ kind: 'message', message: 'hi' }, null, { 'x-forwarded-for': '1.2.3.4' }), b.deps);
    const keys = [...b.store.limits.keys()];
    expect(keys).not.toContain(plain + '_2026-12-05');
    expect(keys).toContain('contact-ip-' + createHmac('sha256', 's3cret').update('contact:1.2.3.4').digest('hex').slice(0, 32) + '_2026-12-05');
  });
});
