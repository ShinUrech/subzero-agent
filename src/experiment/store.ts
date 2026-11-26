import { ARMS, type Arm } from './plans.js';

export interface UserDoc { uid: string; email: string; arm: Arm; adFree: boolean; contactOk: boolean; consentAt: number; createdAt: number; auditDay?: string; auditCount?: number }
export type EventProps = Record<string, string | number | boolean | null>;
export interface EventDoc { uid: string; arm: Arm; type: string; ts: number; props: EventProps }
/** What we keep of a user's subscriptions: names, prices, cycle. Never the bank statement. */
export interface SubRow { name: string; amount: number; cycle: 'month' | 'year'; lastCharge: string | null; manual: boolean; cancelled: boolean; how: string | null; hint: string | null; cancelUrl: string | null }

export interface Store {
  /** Creates the account on first call and puts it in the smallest price group (random among ties). Later calls return it unchanged. */
  getOrCreateUser(init: { uid: string; email: string; contactOk: boolean; now: number }): Promise<UserDoc>;
  getUser(uid: string): Promise<UserDoc | null>;
  setAdFree(uid: string, value: boolean): Promise<void>;
  /** Counts one statement read for the day; false when the daily cap is used up. */
  bumpAudit(uid: string, day: string, max: number): Promise<boolean>;
  addEvent(e: EventDoc): Promise<void>;
  getSubs(uid: string): Promise<SubRow[]>;
  putSubs(uid: string, rows: SubRow[]): Promise<void>;
  allUsers(): Promise<UserDoc[]>;
  allEvents(): Promise<EventDoc[]>;
}

export const pickArm = (counts: Record<Arm, number>, rand: () => number = Math.random): Arm => {
  const min = Math.min(...ARMS.map((a) => counts[a]));
  const ties = ARMS.filter((a) => counts[a] === min);
  return ties[Math.floor(rand() * ties.length)]!;
};

/** In-memory store: used by the tests, and handy for running the site locally without Firebase. */
export class MemoryStore implements Store {
  users = new Map<string, UserDoc>(); events: EventDoc[] = []; subs = new Map<string, SubRow[]>();
  constructor(private rand: () => number = Math.random) {}
  async getOrCreateUser(i: { uid: string; email: string; contactOk: boolean; now: number }) {
    const have = this.users.get(i.uid);
    if (have) return have;
    const counts = Object.fromEntries(ARMS.map((a) => [a, 0])) as Record<Arm, number>;
    for (const u of this.users.values()) counts[u.arm]++;
    const u: UserDoc = { uid: i.uid, email: i.email, arm: pickArm(counts, this.rand), adFree: false, contactOk: i.contactOk, consentAt: i.now, createdAt: i.now };
    this.users.set(i.uid, u);
    return u;
  }
  async getUser(uid: string) { return this.users.get(uid) ?? null; }
  async setAdFree(uid: string, v: boolean) { const u = this.users.get(uid); if (u) u.adFree = v; }
  async bumpAudit(uid: string, day: string, max: number) {
    const u = this.users.get(uid); if (!u) return false;
    const n = u.auditDay === day ? (u.auditCount ?? 0) : 0;
    if (n >= max) return false;
    u.auditDay = day; u.auditCount = n + 1;
    return true;
  }
  async addEvent(e: EventDoc) { this.events.push(e); }
  async getSubs(uid: string) { return this.subs.get(uid) ?? []; }
  async putSubs(uid: string, rows: SubRow[]) { this.subs.set(uid, rows); }
  async allUsers() { return [...this.users.values()]; }
  async allEvents() { return [...this.events]; }
}
