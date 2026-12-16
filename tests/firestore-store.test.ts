import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { FirestoreStore } from '../src/experiment/firestore-store.js';

/** A tiny in-memory stand-in for the Admin SDK calls the store uses: collection/doc get, set (merge), update, add, where().get(), runTransaction. */
function fakeDb() {
  const data = new Map<string, Record<string, any>>();   // 'users/u1' -> doc
  let auto = 0;
  const key = (c: string, id: string) => `${c}/${id}`;
  const field = (v: Record<string, any>, f: string) => f.split('.').reduce((x: any, k) => x?.[k], v);   // 'reminders.enabled'
  const snap = (k: string) => ({ exists: data.has(k), data: () => data.get(k) });
  const write = (k: string, v: Record<string, any>, o?: { merge?: boolean }) => data.set(k, o?.merge ? { ...(data.get(k) ?? {}), ...v } : { ...v });
  const doc = (c: string, id: string) => ({ _k: key(c, id), get: async () => snap(key(c, id)), set: async (v: any, o?: any) => write(key(c, id), v, o),
    update: async (v: any) => { if (!data.has(key(c, id))) throw Object.assign(new Error('NOT_FOUND'), { code: 5 }); write(key(c, id), v, { merge: true }); } });
  const db = {
    collection: (c: string) => ({
      doc: (id: string) => doc(c, id),
      add: async (v: any) => { write(key(c, 'auto' + ++auto), v); },
      get: async () => ({ docs: [...data].filter(([k]) => k.startsWith(c + '/')).map(([, v]) => ({ data: () => v })) }),
      where: (f: string, op: string, val: unknown) => ({
        limit: (n: number) => ({ get: async () => ({ docs: [...data].filter(([k, v]) => k.startsWith(c + '/') && op === '==' && field(v, f) === val).slice(0, n).map(([, v]) => ({ data: () => v })) }) }),
        get: async () => ({ docs: [...data].filter(([k, v]) => k.startsWith(c + '/') && op === '==' && field(v, f) === val).map(([, v]) => ({ data: () => v })) }),
      }),
    }),
    runTransaction: async (fn: (t: any) => Promise<any>) => fn({ get: async (r: any) => snap(r._k), set: (r: any, v: any, o?: any) => write(r._k, v, o) }),
  };
  return { db: db as unknown as Firestore, data };
}

describe('FirestoreStore (against a stand-in for Firestore)', () => {
  it('creates a user once with only the slim fields: no price group, no privacy screen, no counters', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    const a = await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', now: 1 });
    const again = await s.getOrCreateUser({ uid: 'u1', email: 'changed@x.org', now: 2 });
    expect(again).toEqual(a);
    expect(data.get('users/u1')).toEqual({ uid: 'u1', email: 'a@x.org', emailVerified: false, consentAt: 1, createdAt: 1 });
    expect(data.has('meta/arms')).toBe(false);
  });

  it('an old account document with experiment fields is read as it is and keeps them when the account changes', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    data.set('users/old', { uid: 'old', email: 'o@x.org', arm: 'p290', adFree: true, variant: 'summary', contactOk: true, finalAt: 5, stripeCustomer: 'cus_1', consentAt: 1, createdAt: 1 });
    expect(await s.getOrCreateUser({ uid: 'old', email: 'o@x.org', now: 9 })).toMatchObject({ arm: 'p290', adFree: true, stripeCustomer: 'cus_1' });
    await s.setEmailVerified('old', true);
    expect(data.get('users/old')).toMatchObject({ arm: 'p290', adFree: true, finalAt: 5, emailVerified: true });
  });

  it('privacy: emailVerified at sign-up, one deletion request per account that marks it (and never a half-empty account), daily limits, contact messages', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', emailVerified: false, now: 5 });
    expect(data.get('users/u1')).toMatchObject({ emailVerified: false, consentAt: 5 });
    await s.setEmailVerified('u1', true);
    expect(data.get('users/u1')!.emailVerified).toBe(true);
    expect(await s.requestDeletion({ uid: 'u1', email: 'a@x.org', at: 10 })).toEqual({ at: 10, created: true });
    expect(await s.requestDeletion({ uid: 'u1', email: 'a@x.org', at: 20 })).toEqual({ at: 10, created: false });
    expect(data.get('users/u1')).toMatchObject({ email: 'a@x.org', deletionRequestedAt: 10 });
    await s.requestDeletion({ uid: 'ghost', email: 'g@x.org', at: 30 });
    expect(data.has('users/ghost')).toBe(false);
    expect([...data.keys()].filter((k) => k.startsWith('deletionRequests/')).sort()).toEqual(['deletionRequests/ghost', 'deletionRequests/u1']);
    expect(data.get('users/u1')).toBeDefined();                  // a request deletes nothing
    expect(await s.bumpLimit('k', '2026-12-05', 2)).toBe(true); expect(await s.bumpLimit('k', '2026-12-05', 2)).toBe(true);
    expect(await s.bumpLimit('k', '2026-12-05', 2)).toBe(false); expect(await s.bumpLimit('k', '2026-12-06', 2)).toBe(true);
    await s.addContactMessage({ at: 1, uid: null, accountEmail: null, replyTo: null, message: 'hi' });
    expect([...data].filter(([k]) => k.startsWith('contactMessages/')).map(([, v]) => v)).toEqual([{ at: 1, uid: null, accountEmail: null, replyTo: null, message: 'hi' }]);
  });

  it('renewal reminders: the choice and the sent-markers survive each other; an unknown account is not created; only accounts with it on are listed', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', now: 1 });
    await s.getOrCreateUser({ uid: 'u2', email: 'b@x.org', now: 1 });
    await s.setReminders('ghost', { enabled: true, daysBefore: 3, updatedAt: 5 });
    expect(data.has('users/ghost')).toBe(false);
    await s.markReminderSent('u1', 'netflix-m-chf', '2026-12-18');           // nothing to mark before it was ever turned on
    expect(data.get('users/u1')!.reminders).toBeUndefined();
    await s.setReminders('u1', { enabled: true, daysBefore: 7, updatedAt: 5 });
    await s.markReminderSent('u1', 'netflix-m-chf', '2026-12-18');
    await s.markReminderSent('u1', 'spotify-m-chf', '2026-12-20');
    await s.setReminders('u1', { enabled: true, daysBefore: 1, updatedAt: 6 });
    expect(data.get('users/u1')!.reminders).toEqual({ enabled: true, daysBefore: 1, updatedAt: 6, lastSent: { 'netflix-m-chf': '2026-12-18', 'spotify-m-chf': '2026-12-20' } });
    await s.setReminders('u2', { enabled: false, daysBefore: 3, updatedAt: 6 });
    expect((await s.usersWithReminders()).map((u) => u.uid)).toEqual(['u1']);
    expect(data.get('users/u1')).toMatchObject({ uid: 'u1', email: 'a@x.org' });   // the account itself is untouched
  });
});
