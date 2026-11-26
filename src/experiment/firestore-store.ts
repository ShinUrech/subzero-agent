/**
 * Firestore implementation of the store, through the Admin SDK (server only: the browser never talks to Firestore).
 * Collections: users/{uid}, subs/{uid}, events/{auto}, meta/arms (counters for balanced assignment).
 * Security rules should deny all client access: `allow read, write: if false;`
 * NOT tested against a real project (no Firebase project yet): the logic it implements is covered through MemoryStore.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { ARMS, type Arm } from './plans.js';
import { pickArm, type EventDoc, type Store, type SubRow, type UserDoc } from './store.js';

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
      const doc: UserDoc = { uid: i.uid, email: i.email, arm, adFree: false, contactOk: i.contactOk, consentAt: i.now, createdAt: i.now };
      t.set(mref, { ...counts, [arm]: counts[arm] + 1 });
      t.set(uref, doc);
      return doc;
    });
  }
  async getUser(uid: string) { const s = await this.db.collection('users').doc(uid).get(); return s.exists ? (s.data() as UserDoc) : null; }
  async setAdFree(uid: string, value: boolean) { await this.db.collection('users').doc(uid).set({ adFree: value }, { merge: true }); }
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
  async getSubs(uid: string) { const s = await this.db.collection('subs').doc(uid).get(); return s.exists ? ((s.data()?.rows ?? []) as SubRow[]) : []; }
  async putSubs(uid: string, rows: SubRow[]) { await this.db.collection('subs').doc(uid).set({ rows, updatedAt: Date.now() }); }
  async allUsers() { return (await this.db.collection('users').get()).docs.map((d) => d.data() as UserDoc); }
  async allEvents() { return (await this.db.collection('events').get()).docs.map((d) => d.data() as EventDoc); }
}
