/**
 * Firestore implementation of the store, through the Admin SDK (server only: the browser never talks to Firestore).
 * Collections: users/{uid}, subs/{uid}, events/{auto}, meta/arms (counters for balanced assignment: one per price group, pv_review and pv_summary for the privacy screens).
 * Security rules should deny all client access: `allow read, write: if false;`
 * Tested against the Firestore emulator (npm run test:emulator, tests/firestore-store.emulator.test.ts) and a stand-in (tests/firestore-store.test.ts); never against a real project.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { ARMS, VARIANTS, type Arm, type Variant } from './plans.js';
import { pickArm, pickVariant, USER_EVENTS_MAX, type EventDoc, type Store, type StripeIds, type SubRow, type UserDoc } from './store.js';

export class FirestoreStore implements Store {
  constructor(private db: Firestore) {}
  async getOrCreateUser(i: { uid: string; email: string; contactOk: boolean; now: number }): Promise<UserDoc> {
    const uref = this.db.collection('users').doc(i.uid), mref = this.db.collection('meta').doc('arms');
    return this.db.runTransaction(async (t) => {
      const have = await t.get(uref);
      if (have.exists) return have.data() as UserDoc;
      const m = (await t.get(mref)).data() ?? {};
      const counts = Object.fromEntries(ARMS.map((a) => [a, Number(m[a] ?? 0)])) as Record<Arm, number>;
      const arm = pickArm(counts);
      const vc = Object.fromEntries(VARIANTS.map((v) => [v, Number(m[`pv_${v}`] ?? 0)])) as Record<Variant, number>;
      const variant = pickVariant(vc, i.uid);
      const doc: UserDoc = { uid: i.uid, email: i.email, arm, adFree: false, contactOk: i.contactOk, consentAt: i.now, createdAt: i.now, variant };
      t.set(mref, { ...counts, [arm]: counts[arm] + 1, [`pv_${variant}`]: vc[variant] + 1 }, { merge: true });   // merge: the other privacy-screen counter must survive
      t.set(uref, doc);
      return doc;
    });
  }
  async getUser(uid: string) { const s = await this.db.collection('users').doc(uid).get(); return s.exists ? (s.data() as UserDoc) : null; }
  /** Changes fields of an existing account; for an unknown uid it does nothing (like MemoryStore). set(..., { merge: true }) would create a half-empty account document with no email or price group. */
  private async patchUser(uid: string, fields: Partial<UserDoc>) {
    try { await this.db.collection('users').doc(uid).update(fields); } catch (e) { if ((e as { code?: number }).code !== 5) throw e; }   // 5 = NOT_FOUND
  }
  async setAdFree(uid: string, value: boolean, stripe?: StripeIds) {
    await this.patchUser(uid, { adFree: value, ...(stripe?.customer ? { stripeCustomer: stripe.customer } : {}), ...(stripe?.subscription ? { stripeSubscription: stripe.subscription } : {}) });
  }
  async findByStripeSubscription(id: string) {
    const s = await this.db.collection('users').where('stripeSubscription', '==', id).limit(1).get();
    return s.docs.length ? (s.docs[0]!.data() as UserDoc) : null;
  }
  async setFinal(uid: string, at: number) { await this.patchUser(uid, { finalAt: at }); }
  async bumpAudit(uid: string, day: string, max: number) {
    const ref = this.db.collection('users').doc(uid);
    return this.db.runTransaction(async (t) => {
      const u = (await t.get(ref)).data() as UserDoc | undefined;
      if (!u) return false;
      const n = u.auditDay === day ? (u.auditCount ?? 0) : 0;
      if (n >= max) return false;
      t.set(ref, { auditDay: day, auditCount: n + 1 }, { merge: true });
      return true;
    });
  }
  async addEvent(e: EventDoc) { await this.db.collection('events').add(e); }
  async userEvents(uid: string) { return (await this.db.collection('events').where('uid', '==', uid).limit(USER_EVENTS_MAX).get()).docs.map((d) => d.data() as EventDoc); }
  async getSubs(uid: string) { const s = await this.db.collection('subs').doc(uid).get(); return s.exists ? ((s.data()?.rows ?? []) as SubRow[]) : []; }
  async putSubs(uid: string, rows: SubRow[]) { await this.db.collection('subs').doc(uid).set({ rows, updatedAt: Date.now() }); }
  async allUsers() { return (await this.db.collection('users').get()).docs.map((d) => d.data() as UserDoc); }
  async allEvents() { return (await this.db.collection('events').get()).docs.map((d) => d.data() as EventDoc); }
}
