/**
 * Firestore implementation of the store, through the Admin SDK (server only: the browser never talks to Firestore).
 * Collections: users/{uid}, subs/{uid}, events/{auto}, meta/arms (counters for balanced assignment: one per price group, pv_review and pv_summary for the privacy screens),
 * users/{uid}.reminders (the opt-in for renewal e-mails and its sent-markers), deletionRequests/{uid} (one per account, "Delete my data"), contactMessages/{auto} (the /contact form), limits/{key}_{day} (the contact form's daily counters).
 * Nothing here deletes data: deletion requests are handled by the team, by hand.
 * Security rules should deny all client access: `allow read, write: if false;`
 * Tested against the Firestore emulator (npm run test:emulator, tests/firestore-store.emulator.test.ts) and a stand-in (tests/firestore-store.test.ts); never against a real project.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { ARMS, VARIANTS, type Arm, type Variant } from './plans.js';
import { newUserDoc, pickArm, pickVariant, USER_EVENTS_MAX, type ContactMessage, type DeletionRequest, type EventDoc, type NewUser, type Store, type StripeIds, type SubRow, type UserDoc } from './store.js';

export class FirestoreStore implements Store {
  constructor(private db: Firestore) {}
  async getOrCreateUser(i: NewUser): Promise<UserDoc> {
    const uref = this.db.collection('users').doc(i.uid), mref = this.db.collection('meta').doc('arms');
    return this.db.runTransaction(async (t) => {
      const have = await t.get(uref);
      if (have.exists) return have.data() as UserDoc;
      const m = (await t.get(mref)).data() ?? {};
      const counts = Object.fromEntries(ARMS.map((a) => [a, Number(m[a] ?? 0)])) as Record<Arm, number>;
      const arm = pickArm(counts);
      const vc = Object.fromEntries(VARIANTS.map((v) => [v, Number(m[`pv_${v}`] ?? 0)])) as Record<Variant, number>;
      const variant = pickVariant(vc, i.uid);
      const doc = newUserDoc(i, arm, variant);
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
  async setEmailVerified(uid: string, value: boolean) { await this.patchUser(uid, { emailVerified: value }); }
  /** In a transaction, so two clicks at once still make one request. The account is marked only if it exists (no half-empty account document). */
  async requestDeletion(r: DeletionRequest) {
    const ref = this.db.collection('deletionRequests').doc(r.uid), uref = this.db.collection('users').doc(r.uid);
    return this.db.runTransaction(async (t) => {
      const have = await t.get(ref), user = await t.get(uref);
      if (have.exists) return { at: Number((have.data() as DeletionRequest).at), created: false };
      t.set(ref, { uid: r.uid, email: r.email, at: r.at });
      if (user.exists) t.set(uref, { deletionRequestedAt: r.at }, { merge: true });
      return { at: r.at, created: true };
    });
  }
  async allDeletionRequests() { return (await this.db.collection('deletionRequests').get()).docs.map((d) => d.data() as DeletionRequest); }
  async bumpLimit(key: string, day: string, max: number) {
    const ref = this.db.collection('limits').doc(`${key}_${day}`);
    return this.db.runTransaction(async (t) => {
      const n = Number((await t.get(ref)).data()?.n ?? 0);
      if (n >= max) return false;
      t.set(ref, { day, n: n + 1 });
      return true;
    });
  }
  async addContactMessage(m: ContactMessage) { await this.db.collection('contactMessages').add(m); }
  async allContactMessages() { return (await this.db.collection('contactMessages').get()).docs.map((d) => d.data() as ContactMessage); }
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
  /** In a transaction, so the "already mailed" markers survive a change of the choice (and a change of the choice survives a marker written at the same time). */
  async setReminders(uid: string, p: { enabled: boolean; daysBefore: number; updatedAt: number }) {
    const ref = this.db.collection('users').doc(uid);
    await this.db.runTransaction(async (t) => {
      const s = await t.get(ref);
      if (!s.exists) return;
      t.set(ref, { reminders: { ...(s.data() as UserDoc).reminders, ...p } }, { merge: true });
    });
  }
  async markReminderSent(uid: string, key: string, renewal: string) {
    const ref = this.db.collection('users').doc(uid);
    await this.db.runTransaction(async (t) => {
      const r = ((await t.get(ref)).data() as UserDoc | undefined)?.reminders;
      if (!r) return;
      t.set(ref, { reminders: { ...r, lastSent: { ...r.lastSent, [key]: renewal } } }, { merge: true });
    });
  }
  async usersWithReminders() { return (await this.db.collection('users').where('reminders.enabled', '==', true).get()).docs.map((d) => d.data() as UserDoc); }
  async allUsers() { return (await this.db.collection('users').get()).docs.map((d) => d.data() as UserDoc); }
  async allEvents() { return (await this.db.collection('events').get()).docs.map((d) => d.data() as EventDoc); }
}
