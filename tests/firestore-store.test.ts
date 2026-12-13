import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { FirestoreStore } from '../src/experiment/firestore-store.js';
import { USER_EVENTS_MAX } from '../src/experiment/store.js';

/** A tiny in-memory stand-in for the Admin SDK calls the store uses: collection/doc get, set (merge), add, where().limit().get(), runTransaction. */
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
  it('creates a user once with an arm and a privacy variant, and both balance counters survive each other (merge)', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    const a = await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', contactOk: false, now: 1 });
    const again = await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', contactOk: false, now: 2 });
    expect(again).toEqual(a);
    expect(['review', 'summary']).toContain(a.variant);
    const b = await s.getOrCreateUser({ uid: 'u2', email: 'b@x.org', contactOk: true, now: 3 });
    expect(b.variant).not.toBe(a.variant);                         // balanced: the smaller side first
    const meta = data.get('meta/arms')!;
    expect(meta.pv_review).toBe(1); expect(meta.pv_summary).toBe(1);
    expect(Object.entries(meta).filter(([k]) => k.startsWith('p')  && !k.startsWith('pv_')).reduce((n, [, v]) => n + Number(v), 0)).toBe(2);   // the price-group counters kept counting
  });

  it('userEvents returns only that account\'s events, at most USER_EVENTS_MAX; setFinal and setAdFree merge into the user', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', contactOk: false, now: 1 });
    await s.addEvent({ uid: 'u1', arm: 'p390', type: 'm_signup', ts: 1, props: { skipped: true } });
    await s.addEvent({ uid: 'u2', arm: 'p390', type: 'm_signup', ts: 2, props: {} });
    expect((await s.userEvents('u1')).map((e) => e.type)).toEqual(['m_signup']);
    for (let i = 0; i < USER_EVENTS_MAX + 5; i++) await s.addEvent({ uid: 'u1', arm: 'p390', type: 'x', ts: i, props: {} });
    expect((await s.userEvents('u1')).length).toBe(USER_EVENTS_MAX);
    await s.setFinal('u1', 99); await s.setAdFree('u1', true);
    expect(data.get('users/u1')).toMatchObject({ uid: 'u1', email: 'a@x.org', finalAt: 99, adFree: true });
    expect((await s.allEvents()).length).toBe(USER_EVENTS_MAX + 7);
  });

  it('privacy: the opt-in time and emailVerified at sign-up, one deletion request per account that marks it (and never a half-empty account), daily limits, contact messages', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', contactOk: true, emailVerified: false, now: 5 });
    expect(data.get('users/u1')).toMatchObject({ contactOk: true, contactAt: 5, emailVerified: false });
    await s.getOrCreateUser({ uid: 'u2', email: 'b@x.org', contactOk: false, now: 6 });
    expect('contactAt' in data.get('users/u2')!).toBe(false);   // Firestore refuses undefined values: the field is left out
    await s.setEmailVerified('u1', true);
    expect(data.get('users/u1')!.emailVerified).toBe(true);
    expect(await s.requestDeletion({ uid: 'u1', email: 'a@x.org', at: 10 })).toEqual({ at: 10, created: true });
    expect(await s.requestDeletion({ uid: 'u1', email: 'a@x.org', at: 20 })).toEqual({ at: 10, created: false });
    expect(data.get('users/u1')).toMatchObject({ email: 'a@x.org', deletionRequestedAt: 10 });
    await s.requestDeletion({ uid: 'ghost', email: 'g@x.org', at: 30 });
    expect(data.has('users/ghost')).toBe(false);
    expect((await s.allDeletionRequests()).map((r) => r.uid).sort()).toEqual(['ghost', 'u1']);
    expect(data.get('users/u1')).toBeDefined();                  // a request deletes nothing
    expect(await s.bumpLimit('k', '2026-12-05', 2)).toBe(true); expect(await s.bumpLimit('k', '2026-12-05', 2)).toBe(true);
    expect(await s.bumpLimit('k', '2026-12-05', 2)).toBe(false); expect(await s.bumpLimit('k', '2026-12-06', 2)).toBe(true);
    await s.addContactMessage({ at: 1, uid: null, accountEmail: null, replyTo: null, message: 'hi' });
    expect(await s.allContactMessages()).toEqual([{ at: 1, uid: null, accountEmail: null, replyTo: null, message: 'hi' }]);
  });

  it('setAdFree keeps the Stripe ids of a paid checkout, findByStripeSubscription finds the account, and turning ads on again keeps the ids', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', contactOk: false, now: 1 });
    await s.getOrCreateUser({ uid: 'u2', email: 'b@x.org', contactOk: false, now: 1 });
    await s.setAdFree('u1', true, { customer: 'cus_1', subscription: 'sub_1' });
    expect(data.get('users/u1')).toMatchObject({ adFree: true, stripeCustomer: 'cus_1', stripeSubscription: 'sub_1', email: 'a@x.org' });
    expect((await s.findByStripeSubscription('sub_1'))?.uid).toBe('u1');
    expect(await s.findByStripeSubscription('sub_2')).toBeNull();
    await s.setAdFree('u1', false);
    expect(data.get('users/u1')).toMatchObject({ adFree: false, stripeSubscription: 'sub_1' });
    await s.setAdFree('ghost', true, { subscription: 'sub_3' });
    expect(data.has('users/ghost')).toBe(false);                         // no half-empty account
  });

  it('renewal reminders: the choice and the sent-markers survive each other; an unknown account is not created; only accounts with it on are listed', async () => {
    const { db, data } = fakeDb(), s = new FirestoreStore(db);
    await s.getOrCreateUser({ uid: 'u1', email: 'a@x.org', contactOk: false, now: 1 });
    await s.getOrCreateUser({ uid: 'u2', email: 'b@x.org', contactOk: false, now: 1 });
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
