/**
 * Firestore implementation of the agent run store (agent-types.ts), through the Admin SDK (server only). Collection: agentRuns/{id}.
 * The daily limit is a counter per account and UTC day (agentDays/{uid}_{day}), taken in a transaction before a browser is opened.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { END_STATES, type AgentRun, type AgentRunStore } from './agent-types.js';

export class FirestoreAgentRuns implements AgentRunStore {
  constructor(private db: Firestore) {}
  private ref(id: string) { return this.db.collection('agentRuns').doc(id); }
  async create(r: AgentRun) { await this.ref(r.id).set(r); }
  async get(id: string) { const s = await this.ref(id).get(); return s.exists ? (s.data() as AgentRun) : null; }
  /** For an unknown id it does nothing (like MemoryAgentRuns); set(..., { merge: true }) would create a half-empty run. */
  async update(id: string, patch: Partial<AgentRun>) {
    try { await this.ref(id).update(patch); } catch (e) { if ((e as { code?: number }).code !== 5) throw e; }   // 5 = NOT_FOUND
  }
  /** In a transaction, so a Stop that lands during a step is not overwritten by the step's save. */
  async updateLive(id: string, patch: Partial<AgentRun>) {
    const ref = this.ref(id);
    return this.db.runTransaction(async (t) => {
      const s = await t.get(ref);
      if (!s.exists || END_STATES.has(s.data()?.status)) return false;
      t.update(ref, patch);
      return true;
    });
  }
  /** In a transaction, so two step calls at the same moment cannot both get the lock. */
  async claim(id: string, now: number, ms: number) {
    const ref = this.ref(id);
    return this.db.runTransaction(async (t) => {
      const s = await t.get(ref);
      if (!s.exists || Number(s.data()?.lockUntil ?? 0) > now) return false;
      t.update(ref, { lockUntil: now + ms });
      return true;
    });
  }
  private day(uid: string, day: string) { return this.db.collection('agentDays').doc(`${uid}_${day}`); }
  async takeDay(uid: string, day: string, max: number) {
    const ref = this.day(uid, day);
    return this.db.runTransaction(async (t) => {
      const n = Number((await t.get(ref)).data()?.n ?? 0);
      if (n >= max) return false;
      t.set(ref, { uid, day, n: n + 1 });
      return true;
    });
  }
  async giveDay(uid: string, day: string) {
    const ref = this.day(uid, day);
    await this.db.runTransaction(async (t) => { const n = Number((await t.get(ref)).data()?.n ?? 0); if (n > 0) t.set(ref, { uid, day, n: n - 1 }); });
  }
  /** Filters on status only (a single-field index, no composite index needed); the age is checked here. Few runs are ever live at once. */
  async listLiveOlderThan(before: number) {
    const q = await this.db.collection('agentRuns').where('status', 'in', ['login', 'running', 'awaiting_approval']).limit(200).get();
    return q.docs.map((d) => d.data() as AgentRun).filter((r) => Number(r.createdAt) < before);
  }
}
