import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { deleteAccount, formatPending, formatReport, listPending, parseArgs, type AuthLike } from '../src/experiment/delete-account.js';

/** A stand-in for the Admin SDK calls the script uses: collection().doc().get/set, collection().where('==').get(), collection().get(), recursiveDelete(ref). Also counts deletes. */
function fakeDb() {
  const data = new Map<string, Record<string, any>>();
  const deleted: string[] = [];
  const ref = (c: string, id: string) => ({ _k: `${c}/${id}`, get: async () => snap(c, id), set: async (v: any) => { data.set(`${c}/${id}`, { ...v }); } });
  const snap = (c: string, id: string) => ({ id, exists: data.has(`${c}/${id}`), data: () => data.get(`${c}/${id}`), ref: ref(c, id) });
  const all = (c: string) => [...data.keys()].filter((k) => k.startsWith(c + '/')).map((k) => snap(c, k.slice(c.length + 1)));
  const db = {
    collection: (c: string) => ({
      doc: (id: string) => ref(c, id),
      get: async () => ({ docs: all(c) }),
      where: (f: string, op: string, v: unknown) => ({ get: async () => ({ docs: all(c).filter((d) => op === '==' && d.data()?.[f] === v) }) }),
    }),
    recursiveDelete: async (ref: { _k: string }) => { deleted.push(ref._k); data.delete(ref._k); },
  };
  return { db: db as unknown as Firestore, data, deleted };
}
function fakeAuth(users: { uid: string; email: string }[]) {
  const list = [...users], removed: string[] = [];
  const auth: AuthLike = {
    getUser: async (uid) => list.find((u) => u.uid === uid) ?? null,
    getUserByEmail: async (e) => list.find((u) => u.email.toLowerCase() === e.toLowerCase()) ?? null,
    deleteUser: async (uid) => { removed.push(uid); list.splice(list.findIndex((u) => u.uid === uid), 1); },
  };
  return { auth, list, removed };
}

const NOW = Date.UTC(2026, 11, 20);
/** Two accounts with a full set of data each: a@x.ch (u1, Stripe ids) and a+1@x.ch (u2), plus a third with the same address in other case in messages. */
function seed() {
  const f = fakeDb(), a = fakeAuth([{ uid: 'u1', email: 'a@x.ch' }, { uid: 'u2', email: 'a+1@x.ch' }, { uid: 'u3', email: 'bob@x.ch' }]);
  const put = (k: string, v: Record<string, any>) => f.data.set(k, v);
  for (const [uid, email] of [['u1', 'a@x.ch'], ['u2', 'a+1@x.ch'], ['u3', 'bob@x.ch']] as const) {
    put(`users/${uid}`, { uid, email, reminders: { enabled: true, daysBefore: 3, updatedAt: 1, lastSent: { n: '2026-12-01' } }, ...(uid === 'u1' ? { stripeCustomer: 'cus_TEST1', stripeSubscription: 'sub_TEST1' } : {}) });
    put(`subs/${uid}`, { rows: [{ name: 'Netflix' }] });
    put(`events/${uid}-1`, { uid, type: 'x' }); put(`events/${uid}-2`, { uid, type: 'y' });
    put(`agentRuns/run-${uid}`, { id: `run-${uid}`, uid });
    put(`agentDays/${uid}_2026-12-01`, { uid, day: '2026-12-01', n: 1 });
    put(`limits/contact-uid-${uid}_2026-12-01`, { day: '2026-12-01', n: 1 });
  }
  put('limits/contact-ip-abc_2026-12-01', { day: '2026-12-01', n: 2 });
  put('limits/contact-uid-u10_2026-12-01', { day: '2026-12-01', n: 1 });          // a different account whose uid starts like u1
  put('agentDays/agent-all_2026-12-01', { uid: 'agent-all', day: '2026-12-01', n: 5 });
  put('meta/arms', { p390: 3 });
  put('contactMessages/m1', { uid: 'u1', accountEmail: 'a@x.ch', replyTo: null, message: 'hi' });
  put('contactMessages/m2', { uid: null, accountEmail: null, replyTo: 'A@X.CH', message: 'by reply address, other case' });
  put('contactMessages/m3', { uid: 'u2', accountEmail: 'a+1@x.ch', replyTo: 'a+1@x.ch', message: 'someone else' });
  put('contactMessages/m4', { uid: null, accountEmail: null, replyTo: 'bob@x.ch', message: 'bob' });
  put('deletionRequests/u1', { uid: 'u1', email: 'a@x.ch', at: Date.UTC(2026, 11, 10) });
  put('deletionRequests/u2', { uid: 'u2', email: 'a+1@x.ch', at: Date.UTC(2026, 11, 12) });
  return { ...f, ...a };
}
const keysOf = (data: Map<string, unknown>, id: string) => [...data.keys()].filter((k) => k.includes(id + '_') || k.endsWith('/' + id) || k.includes(`/${id}-`) || k.includes(`run-${id}`) || k.includes(`contact-uid-${id}_`));

describe('delete-account', () => {
  it('dry run counts and deletes nothing', async () => {
    const s = seed(), before = JSON.stringify([...s.data]);
    const r = await deleteAccount(s.db, s.auth, { kind: 'email', value: 'a@x.ch' }, false, NOW);
    expect(r.status).toBe('ok'); expect(r.deleted).toBe(false);
    expect(r.counts).toEqual({ users: 1, subs: 1, events: 2, agentRuns: 1, agentDays: 1, limits: 1, contactMessages: 2, deletionRequests: 1, auth: 1 });
    expect(JSON.stringify([...s.data])).toBe(before); expect(s.deleted).toEqual([]); expect(s.removed).toEqual([]);
    expect(formatReport(r).join('\n')).toContain('DRY RUN');
  });

  it('--yes deletes exactly the target account everywhere and leaves the others alone', async () => {
    const s = seed();
    const r = await deleteAccount(s.db, s.auth, { kind: 'email', value: 'a@x.ch' }, true, NOW);
    expect(r.deleted).toBe(true); expect(s.removed).toEqual(['u1']);
    // gone: everything of u1 (not its deletion request, which is scrubbed instead)
    expect(keysOf(s.data, 'u1').filter((k) => !k.startsWith('deletionRequests/'))).toEqual([]);
    expect(s.data.has('contactMessages/m1')).toBe(false); expect(s.data.has('contactMessages/m2')).toBe(false);   // by uid, and by reply address in another case
    // untouched: u2 (a+1@x.ch), u3, a uid that starts like u1, per-IP counts, shared counters, meta
    for (const k of [...keysOf(s.data, 'u2'), ...keysOf(s.data, 'u3')]) expect(s.data.has(k)).toBe(true);
    expect(s.data.get('users/u2')).toMatchObject({ email: 'a+1@x.ch', reminders: { enabled: true } });
    for (const k of ['limits/contact-uid-u10_2026-12-01', 'limits/contact-ip-abc_2026-12-01', 'agentDays/agent-all_2026-12-01', 'meta/arms', 'contactMessages/m3', 'contactMessages/m4', 'deletionRequests/u2']) expect(s.data.has(k)).toBe(true);
    expect(s.data.get('deletionRequests/u2')).toMatchObject({ email: 'a+1@x.ch' });
    expect(s.list.map((u) => u.uid)).toEqual(['u2', 'u3']);
  });

  it('a+1@x.ch does not touch a@x.ch, and the e-mail is matched in any case', async () => {
    const s = seed();
    await deleteAccount(s.db, s.auth, { kind: 'email', value: 'A+1@X.CH' }, true, NOW);
    expect(s.removed).toEqual(['u2']);
    expect(s.data.has('users/u2')).toBe(false); expect(s.data.has('users/u1')).toBe(true);
    expect(s.data.has('contactMessages/m3')).toBe(false); expect(s.data.has('contactMessages/m1')).toBe(true); expect(s.data.has('contactMessages/m2')).toBe(true);
    expect(s.data.has('limits/contact-uid-u1_2026-12-01')).toBe(true);
  });

  it('by uid: same result, and the uid u1 does not match limits of u10', async () => {
    const s = seed();
    await deleteAccount(s.db, s.auth, { kind: 'uid', value: 'u1' }, true, NOW);
    expect(s.data.has('limits/contact-uid-u1_2026-12-01')).toBe(false); expect(s.data.has('limits/contact-uid-u10_2026-12-01')).toBe(true);
  });

  it('is idempotent: the second run finds nothing and changes nothing', async () => {
    const s = seed();
    await deleteAccount(s.db, s.auth, { kind: 'email', value: 'a@x.ch' }, true, NOW);
    const after = JSON.stringify([...s.data]);
    for (const input of [{ kind: 'email', value: 'a@x.ch' }, { kind: 'uid', value: 'u1' }, { kind: 'request', value: 'u1' }] as const) {
      const r = await deleteAccount(s.db, s.auth, input, true, NOW + 1e9);
      expect(r.status).toBe('not_found');
    }
    expect(JSON.stringify([...s.data])).toBe(after); expect(s.removed).toEqual(['u1']);
  });

  it('refuses an input that matches more than one account and changes nothing', async () => {
    const s = seed();
    s.data.set('users/u9', { uid: 'u9', email: 'A@x.ch' });          // a second account record with the same address
    const before = JSON.stringify([...s.data]);
    const r = await deleteAccount(s.db, s.auth, { kind: 'email', value: 'a@x.ch' }, true, NOW);
    expect(r.status).toBe('ambiguous'); expect(JSON.stringify([...s.data])).toBe(before); expect(s.removed).toEqual([]);
    expect(r.message).toContain('u1'); expect(r.message).toContain('u9'); expect(r.message).not.toContain('u2');
  });

  it('not found and bad input are reported, nothing is deleted', async () => {
    const s = seed(), before = JSON.stringify([...s.data]);
    expect((await deleteAccount(s.db, s.auth, { kind: 'email', value: 'nobody@x.ch' }, true, NOW)).status).toBe('not_found');
    expect((await deleteAccount(s.db, s.auth, { kind: 'uid', value: 'zzz' }, true, NOW)).status).toBe('not_found');
    expect((await deleteAccount(s.db, s.auth, { kind: 'uid', value: 'u1/../x' }, true, NOW)).status).toBe('bad_input');
    expect((await deleteAccount(s.db, s.auth, { kind: 'email', value: 'not an email@' }, true, NOW)).status).toBe('bad_input');
    expect((await deleteAccount(s.db, s.auth, { kind: 'request', value: 'nope' }, true, NOW)).status).toBe('bad_input');
    expect(JSON.stringify([...s.data])).toBe(before);
  });

  it('keeps the deletion request but scrubs the e-mail and marks it done', async () => {
    const s = seed();
    await deleteAccount(s.db, s.auth, { kind: 'request', value: 'u1' }, true, NOW);
    expect(s.data.get('deletionRequests/u1')).toEqual({ uid: 'u1', email: '', at: Date.UTC(2026, 11, 10), status: 'done', doneAt: NOW });
    expect(s.data.has('users/u1')).toBe(false);
    expect(JSON.stringify([...s.data.entries()].filter(([k]) => k === 'deletionRequests/u1'))).not.toContain('a@x.ch');
  });

  it('the checklist says the Sheet is no longer connected and names the tab and columns, the Stripe customer id, and mail; the dry run prints it too', async () => {
    const s = seed();
    const out = formatReport(await deleteAccount(s.db, s.auth, { kind: 'email', value: 'a@x.ch' }, false, NOW)).join('\n');
    expect(out).toContain('no longer connected'); expect(out).toContain('`responses` tab'); expect(out).toMatch(/column "id" = mvp-[0-9a-f]{24}\b/); expect(out).toContain('column "email" = a@x.ch');
    expect(out).toContain('cus_TEST1'); expect(out).toContain('sub_TEST1'); expect(out).toContain('never calls Stripe');
    expect(out).toContain('threads with a@x.ch'); expect(out).toContain('answer by 2027-01-09');
    const none = formatReport(await deleteAccount(s.db, s.auth, { kind: 'uid', value: 'u3' }, false, NOW)).join('\n');
    expect(none).toContain('no Stripe customer id was stored'); expect(none).not.toContain('cus_TEST1');
  });

  it('the Stripe id is printed after a real run, though the user doc is gone', async () => {
    const s = seed();
    const out = formatReport(await deleteAccount(s.db, s.auth, { kind: 'uid', value: 'u1' }, true, NOW)).join('\n');
    expect(s.data.has('users/u1')).toBe(false); expect(out).toContain('cus_TEST1'); expect(out).toContain('DONE in Firebase');
  });

  it('prints no other account, no secrets and no message text', async () => {
    const s = seed();
    s.data.set('users/u1', { ...s.data.get('users/u1'), stripeSecret: 'sk_test_SECRET', apiKey: 'AIzaSECRET' });
    for (const yes of [false, true]) {
      const out = formatReport(await deleteAccount(s.db, s.auth, { kind: 'email', value: 'a@x.ch' }, yes, NOW)).join('\n');
      for (const bad of ['a+1@x.ch', 'bob@x.ch', 'u2', 'u3', 'SECRET', 'someone else', 'by reply address', 'Netflix']) expect(out).not.toContain(bad);
    }
  });

  it('--pending lists requests not done, oldest first, without e-mail addresses; it is read-only', async () => {
    const s = seed();
    s.data.set('deletionRequests/u3', { uid: 'u3', email: '', at: 5, status: 'done', doneAt: 6 });
    const before = JSON.stringify([...s.data]);
    const p = await listPending(s.db, NOW);
    expect(p.map((x) => x.id)).toEqual(['u1', 'u2']); expect(p[0]!.daysLeft).toBe(20);
    const text = formatPending(p).join('\n');
    expect(text).toContain('--request'); expect(text).not.toContain('@');
    expect(JSON.stringify([...s.data])).toBe(before);
    expect(formatPending([])).toEqual(['No pending deletion requests.']);
  });

  it('parses the command line', () => {
    expect(parseArgs(['a@x.ch'])).toEqual({ mode: 'delete', input: { kind: 'email', value: 'a@x.ch' }, yes: false });
    expect(parseArgs(['u1', '--yes'])).toEqual({ mode: 'delete', input: { kind: 'uid', value: 'u1' }, yes: true });
    expect(parseArgs(['--request', 'u1'])).toEqual({ mode: 'delete', input: { kind: 'request', value: 'u1' }, yes: false });
    expect(parseArgs(['--pending'])).toEqual({ mode: 'pending' });
    for (const bad of [[], ['a', 'b'], ['--request'], ['--request', 'u1', 'a@x.ch'], ['--pending', '--yes'], ['--all']]) expect(parseArgs(bad).mode).toBe('error');
  });

  it('knows every Firestore collection the product writes (or keeps it on purpose)', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    const used = new Set<string>();
    for (const f of files('src')) for (const m of readFileSync(f, 'utf8').matchAll(/collection\('([A-Za-z]+)'\)/g)) used.add(m[1]!);
    const core = readFileSync('src/experiment/delete-account.ts', 'utf8').replace(/\/\*\*[\s\S]*?\*\//, '');
    const KEPT_ON_PURPOSE = ['meta'];   // group counters, no person
    expect([...used].filter((c) => !KEPT_ON_PURPOSE.includes(c) && !core.includes(`'${c}'`))).toEqual([]);
  });
});
