/**
 * FirestoreStore against the real Firestore EMULATOR (local only, never a real project).
 *   npm run test:emulator        starts the emulator, runs this file, stops the emulator
 * Without FIRESTORE_EMULATOR_HOST (a local host:port) the whole file is skipped, so a plain `npx vitest run` stays green.
 * The same behaviours as the MemoryStore (tests/experiment.test.ts) and the stand-in test (tests/firestore-store.test.ts), but with real
 * transactions, merges and queries.
 */
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirestoreStore } from '../src/experiment/firestore-store.js';
import { MemoryStore, type SubRow } from '../src/experiment/store.js';

const PROJECT = 'demo-subzero';
const host = process.env.FIRESTORE_EMULATOR_HOST ?? '';
const local = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host);
if (!local) {
  console.warn(host
    ? `[firestore-store.emulator] SKIPPED: FIRESTORE_EMULATOR_HOST="${host}" is not a local host:port. This test never talks to a real project.`
    : '[firestore-store.emulator] SKIPPED: no Firestore emulator running. Use `npm run test:emulator` (starts and stops it for you).');
}

const sub = (name: string, extra: Partial<SubRow> = {}): SubRow =>
  ({ name, amount: 9.9, cycle: 'month', currency: 'CHF', lastCharge: '2026-11-03', manual: false, cancelled: false, sample: false, how: null, hint: null, cancelUrl: null, ...extra });
const user = (n: number) => ({ uid: `u${n}`, email: `u${n}@example.org`, now: 1000 + n });

describe.skipIf(!local)('FirestoreStore against the Firestore emulator', () => {
  let app: App, db: Firestore, store: FirestoreStore;
  beforeAll(() => {
    app = initializeApp({ projectId: PROJECT }, `emu-${process.pid}-${Math.random().toString(36).slice(2)}`);   // no credentials: the emulator needs none
    db = getFirestore(app);
    store = new FirestoreStore(db);
  });
  afterAll(async () => { await deleteApp(app); });
  beforeEach(async () => {
    const r = await fetch(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
    expect(r.ok).toBe(true);
  });

  it('creates an account once with the slim fields and returns it unchanged afterwards', async () => {
    const a = await store.getOrCreateUser(user(1));
    expect(a).toEqual({ uid: 'u1', email: 'u1@example.org', emailVerified: false, consentAt: 1001, createdAt: 1001 });
    expect(await store.getOrCreateUser({ ...user(1), email: 'other@example.org', now: 5 })).toEqual(a);
    expect(await store.getUser('u1')).toEqual(a);
    expect(await store.getUser('nobody')).toBeNull();
    expect((await db.collection('meta').doc('arms').get()).exists).toBe(false);   // no price-group counters any more
  });

  it('the same account created concurrently is one account', async () => {
    const same = await Promise.all(Array.from({ length: 6 }, () => store.getOrCreateUser(user(7))));
    expect(new Set(same.map((u) => u.createdAt)).size).toBe(1);
    expect((await db.collection('users').get()).size).toBe(1);
  });

  it('setEmailVerified on an account that does not exist does nothing (no half-empty account document)', async () => {
    await store.setEmailVerified('ghost', true);
    expect(await store.getUser('ghost')).toBeNull();
  });

  it('bumpAudit counts per day, refuses at the cap, restarts on a new day, and refuses unknown accounts', async () => {
    await store.getOrCreateUser(user(1));
    expect([await store.bumpAudit('u1', '2026-12-04', 2), await store.bumpAudit('u1', '2026-12-04', 2), await store.bumpAudit('u1', '2026-12-04', 2)]).toEqual([true, true, false]);
    expect(await store.bumpAudit('u1', '2026-12-05', 2)).toBe(true);
    expect(await store.getUser('u1')).toMatchObject({ auditDay: '2026-12-05', auditCount: 1 });
    expect(await store.bumpAudit('nobody', '2026-12-04', 2)).toBe(false);
    expect(await store.getUser('nobody')).toBeNull();
  });

  it('bumpAudit never lets simultaneous requests pass the daily cap', async () => {
    await store.getOrCreateUser(user(1));
    const r = await Promise.all(Array.from({ length: 12 }, () => store.bumpAudit('u1', '2026-12-04', 3)));
    expect(r.filter(Boolean).length).toBe(3);
    expect((await store.getUser('u1'))!.auditCount).toBe(3);
  });

  it('stores and replaces an account\'s subscription rows', async () => {
    expect(await store.getSubs('u1')).toEqual([]);
    const rows = [sub('Netflix', { amount: 18.9, how: 'agent', cancelUrl: 'https://www.netflix.com/cancel' }), sub('Gym', { cycle: 'year', amount: 240, manual: true, lastCharge: null })];
    await store.putSubs('u1', rows);
    expect(await store.getSubs('u1')).toEqual(rows);
    await store.putSubs('u1', [sub('Spotify')]);
    expect(await store.getSubs('u1')).toEqual([sub('Spotify')]);   // replaced, not merged
    expect(await store.getSubs('u2')).toEqual([]);
  });

  it('behaves like the in-memory store for the same sequence of calls', async () => {
    const mem = new MemoryStore();
    for (const s of [store, mem] as const) {
      for (let n = 1; n <= 5; n++) await s.getOrCreateUser(user(n));
      await s.setEmailVerified('u2', true);
      await s.bumpAudit('u1', '2026-12-04', 1); await s.bumpAudit('u1', '2026-12-04', 1);
      await s.putSubs('u5', [sub('A')]);
    }
    const pick = async (s: typeof store | typeof mem) => ({
      users: await Promise.all([1, 2, 3, 4, 5].map(async (n) => { const u = (await s.getUser(`u${n}`))!; return { uid: u.uid, emailVerified: u.emailVerified, auditCount: u.auditCount ?? 0 }; })),
      subs: await s.getSubs('u5'),
    });
    expect(await pick(store)).toEqual(await pick(mem));
  });
});
