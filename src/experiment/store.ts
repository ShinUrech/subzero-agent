import { ARMS, VARIANTS, type Arm, type Variant } from './plans.js';

export interface UserDoc { uid: string; email: string; arm: Arm; adFree: boolean; contactOk: boolean; consentAt: number; createdAt: number; auditDay?: string; auditCount?: number; variant?: Variant; finalAt?: number; stripeCustomer?: string; stripeSubscription?: string }
export interface StripeIds { customer?: string; subscription?: string }
export type EventProps = Record<string, string | number | boolean | null>;
export interface EventDoc { uid: string; arm: Arm; type: string; ts: number; props: EventProps }
/** What we keep of a user's subscriptions: names, prices, cycle. Never the bank statement. */
export interface SubRow { name: string; amount: number; cycle: 'month' | 'year'; lastCharge: string | null; manual: boolean; cancelled: boolean; how: string | null; hint: string | null; cancelUrl: string | null }

export interface Store {
  /** Creates the account on first call and puts it in the smallest price group (random among ties). Later calls return it unchanged. */
  getOrCreateUser(init: { uid: string; email: string; contactOk: boolean; now: number }): Promise<UserDoc>;
  getUser(uid: string): Promise<UserDoc | null>;
  /** Turns ads off (true) or on again (false). `stripe`: the Stripe customer and subscription of a paid checkout, kept on the account so the end of that subscription finds it. */
  setAdFree(uid: string, value: boolean, stripe?: StripeIds): Promise<void>;
  /** The account whose paid checkout created this Stripe subscription, or null. */
  findByStripeSubscription(subscription: string): Promise<UserDoc | null>;
  /** The final feedback was answered (at this time). */
  setFinal(uid: string, at: number): Promise<void>;
  /** Counts one statement read for the day; false when the daily cap is used up. */
  bumpAudit(uid: string, day: string, max: number): Promise<boolean>;
  addEvent(e: EventDoc): Promise<void>;
  /** One account's own events (to tell which feedback moments it has already answered or skipped). */
  /** This account's own events (at most USER_EVENTS_MAX: what /api/session reads every call, so a flood of events cannot make it cost more and more). */
  userEvents(uid: string): Promise<EventDoc[]>;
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

/** Which privacy screen a new account gets: the smaller group first; a tie is decided by the account id (no randomness needed, and independent of the price group). */
export const USER_EVENTS_MAX = 1000;
export const pickVariant = (counts: Record<Variant, number>, uid: string): Variant => {
  const min = Math.min(...VARIANTS.map((v) => counts[v]));
  const ties = VARIANTS.filter((v) => counts[v] === min);
  let x = 0; for (const c of uid) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  return ties[x % ties.length]!;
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
    const vc = Object.fromEntries(VARIANTS.map((v) => [v, 0])) as Record<Variant, number>;
    for (const u of this.users.values()) if (u.variant) vc[u.variant]++;
    const u: UserDoc = { uid: i.uid, email: i.email, arm: pickArm(counts, this.rand), adFree: false, contactOk: i.contactOk, consentAt: i.now, createdAt: i.now, variant: pickVariant(vc, i.uid) };
    this.users.set(i.uid, u);
    return u;
  }
  async getUser(uid: string) { return this.users.get(uid) ?? null; }
  async setAdFree(uid: string, v: boolean, stripe?: StripeIds) {
    const u = this.users.get(uid); if (!u) return;
    u.adFree = v;
    if (stripe?.customer) u.stripeCustomer = stripe.customer;
    if (stripe?.subscription) u.stripeSubscription = stripe.subscription;
  }
  async findByStripeSubscription(id: string) { return [...this.users.values()].find((u) => u.stripeSubscription === id) ?? null; }
  async setFinal(uid: string, at: number) { const u = this.users.get(uid); if (u) u.finalAt = at; }
  async bumpAudit(uid: string, day: string, max: number) {
    const u = this.users.get(uid); if (!u) return false;
    const n = u.auditDay === day ? (u.auditCount ?? 0) : 0;
    if (n >= max) return false;
    u.auditDay = day; u.auditCount = n + 1;
    return true;
  }
  async addEvent(e: EventDoc) { this.events.push(e); }
  async userEvents(uid: string) { return this.events.filter((e) => e.uid === uid).slice(0, USER_EVENTS_MAX); }
  async getSubs(uid: string) { return this.subs.get(uid) ?? []; }
  async putSubs(uid: string, rows: SubRow[]) { this.subs.set(uid, rows); }
  async allUsers() { return [...this.users.values()]; }
  async allEvents() { return [...this.events]; }
}
