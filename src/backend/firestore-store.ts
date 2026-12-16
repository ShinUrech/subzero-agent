/**
 * Firestore implementation of the store, through the Admin SDK (server only: the browser never talks to Firestore).
 * Collections the product writes: users/{uid} (with the reminders opt-in and its sent-markers, and the daily statement count), subs/{uid}, deletionRequests/{uid} (one per account, "Delete my data"),
 * contactMessages/{auto} (the /contact form), limits/{key}_{day} (the contact form's daily counters). Old documents from the experiment (events, meta/arms, extra user fields) are never read or written here.
 * Nothing here deletes data: deletion requests are handled by the team, by hand.
 * Security rules should deny all client access: `allow read, write: if false;`
 * Tested against the Firestore emulator (npm run test:emulator, tests/firestore-store.emulator.test.ts) and a stand-in (tests/firestore-store.test.ts); never against a real project.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { newUserDoc, type ContactMessage, type DeletionRequest, type NewUser, type Store, type SubRow, type UserDoc } from './store.js';

export class FirestoreStore implements Store {
  constructor(private db: Firestore) {}
  /** In a transaction, so two first calls at once still make one account. */
  async getOrCreateUser(i: NewUser): Promise<UserDoc> {
    const uref = this.db.collection('users').doc(i.uid);
    return this.db.runTransaction(async (t) => {
      const have = await t.get(uref);
      if (have.exists) return have.data() as UserDoc;
      const doc = newUserDoc(i);
      t.set(uref, doc);
      return doc;
    });
  }
  async getUser(uid: string) { const s = await this.db.collection('users').doc(uid).get(); return s.exists ? (s.data() as UserDoc) : null; }
  /** Changes fields of an existing account; for an unknown uid it does nothing (like MemoryStore). set(..., { merge: true }) would create a half-empty account document with no email. */
  private async patchUser(uid: string, fields: Partial<UserDoc>) {
    try { await this.db.collection('users').doc(uid).update(fields); } catch (e) { if ((e as { code?: number }).code !== 5) throw e; }   // 5 = NOT_FOUND
  }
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
}
