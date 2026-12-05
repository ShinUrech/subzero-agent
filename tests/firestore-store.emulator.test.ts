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
import { ARMS, VARIANTS } from '../src/experiment/plans.js';
import { MemoryStore, USER_EVENTS_MAX, type SubRow } from '../src/experiment/store.js';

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
const user = (n: number) => ({ uid: `u${n}`, email: `u${n}@example.org`, contactOk: n % 2 === 0, now: 1000 + n });
const ev = (uid: string, i: number) => ({ uid, arm: 'p390' as const, type: 'm_signup', ts: i, props: { n: i, ok: true, s: 'x', none: null } });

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

  it('creates an account once and returns it unchanged afterwards', async () => {
    const a = await store.getOrCreateUser(user(1));
    expect(a).toMatchObject({ uid: 'u1', email: 'u1@example.org', adFree: false, contactOk: false, consentAt: 1001, createdAt: 1001 });
    expect(ARMS).toContain(a.arm); expect(VARIANTS).toContain(a.variant);
    expect(await store.getOrCreateUser({ ...user(1), email: 'other@example.org', now: 5 })).toEqual(a);
    expect(await store.getUser('u1')).toEqual(a);
    expect(await store.getUser('nobody')).toBeNull();
  });

  it('keeps the three price groups and the two privacy screens balanced, one account after the other', async () => {
    const made = [];
    for (let n = 1; n <= 12; n++) made.push(await store.getOrCreateUser(user(n)));
    for (const a of ARMS) expect(made.filter((u) => u.arm === a).length).toBe(4);
    for (const v of VARIANTS) expect(made.filter((u) => u.variant === v).length).toBe(6);
    const meta = (await db.collection('meta').doc('arms').get()).data()!;
    expect(ARMS.map((a) => meta[a])).toEqual([4, 4, 4]);
    expect(VARIANTS.map((v) => meta[`pv_${v}`])).toEqual([6, 6]);
  });

  it('stays balanced when many accounts are created at the same moment (transactions retry, none is lost or counted twice)', async () => {
    const made = await Promise.all(Array.from({ length: 24 }, (_, i) => store.getOrCreateUser(user(i + 1))));
    expect(new Set(made.map((u) => u.uid)).size).toBe(24);
    for (const a of ARMS) expect(made.filter((u) => u.arm === a).length).toBe(8);
    for (const v of VARIANTS) expect(made.filter((u) => u.variant === v).length).toBe(12);
    const meta = (await db.collection('meta').doc('arms').get()).data()!;
    expect(ARMS.map((a) => meta[a])).toEqual([8, 8, 8]);
    expect(VARIANTS.map((v) => meta[`pv_${v}`])).toEqual([12, 12]);
    expect((await store.allUsers()).length).toBe(24);
  });

  it('the same account created concurrently is one account and is counted once', async () => {
    const same = await Promise.all(Array.from({ length: 6 }, () => store.getOrCreateUser(user(7))));
    expect(new Set(same.map((u) => `${u.arm}/${u.variant}`)).size).toBe(1);
    const meta = (await db.collection('meta').doc('arms').get()).data()!;
    expect(ARMS.reduce((n, a) => n + Number(meta[a] ?? 0), 0)).toBe(1);
    expect(VARIANTS.reduce((n, v) => n + Number(meta[`pv_${v}`] ?? 0), 0)).toBe(1);
  });

  it('setAdFree and setFinal change only their own field', async () => {
    const a = await store.getOrCreateUser(user(1));
    await store.setAdFree('u1', true); await store.setFinal('u1', 4242);
    expect(await store.getUser('u1')).toEqual({ ...a, adFree: true, finalAt: 4242 });
    await store.setAdFree('u1', false);
    expect((await store.getUser('u1'))!.adFree).toBe(false);
  });

  it('setAdFree and setFinal on an account that does not exist do nothing (no half-empty account document)', async () => {
    await store.setAdFree('ghost', true); await store.setFinal('ghost', 1);
    expect(await store.getUser('ghost')).toBeNull();
    expect(await store.allUsers()).toEqual([]);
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

  it('stores events with their properties, and userEvents returns only that account\'s', async () => {
    await store.addEvent(ev('u1', 1)); await store.addEvent(ev('u2', 2)); await store.addEvent(ev('u1', 3));
    const mine = await store.userEvents('u1');
    expect(mine.map((e) => e.ts).sort()).toEqual([1, 3]);
    expect(mine[0]!.props).toEqual({ n: mine[0]!.ts, ok: true, s: 'x', none: null });   // numbers, booleans, strings and null survive the round trip
    expect(await store.userEvents('nobody')).toEqual([]);
    expect((await store.allEvents()).length).toBe(3);
  });

  it(`userEvents stops at ${USER_EVENTS_MAX} events for one account (what /api/session reads on every call)`, async () => {
    const w = db.bulkWriter();
    for (let i = 0; i < USER_EVENTS_MAX + 25; i++) void w.create(db.collection('events').doc(), ev('u1', i));
    for (let i = 0; i < 10; i++) void w.create(db.collection('events').doc(), ev('u2', i));
    await w.close();
    expect((await store.userEvents('u1')).length).toBe(USER_EVENTS_MAX);
    expect((await store.userEvents('u2')).length).toBe(10);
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
    const mem = new MemoryStore(() => 0);
    for (const s of [store, mem] as const) {
      for (let n = 1; n <= 5; n++) await s.getOrCreateUser(user(n));
      await s.setAdFree('u2', true); await s.setFinal('u3', 77);
      await s.bumpAudit('u1', '2026-12-04', 1); await s.bumpAudit('u1', '2026-12-04', 1);
      await s.addEvent(ev('u1', 1)); await s.addEvent(ev('u4', 2));
      await s.putSubs('u5', [sub('A')]);
    }
    const pick = async (s: typeof store | typeof mem) => ({
      users: (await s.allUsers()).map((u) => ({ uid: u.uid, adFree: u.adFree, finalAt: u.finalAt ?? null, auditCount: u.auditCount ?? 0, contactOk: u.contactOk })).sort((a, b) => a.uid.localeCompare(b.uid)),
      events: (await s.allEvents()).map((e) => e.uid).sort(),
      subs: await s.getSubs('u5'),
    });
    expect(await pick(store)).toEqual(await pick(mem));
  });
});
