import { ARMS, VARIANTS, type Arm, type Variant } from './plans.js';

/**
 * contactOk / contactAt: the optional "You may e-mail me about Subzero later" box at sign-up, and when it was ticked.
 * emailVerified: the `email_verified` claim of the latest login token seen (Firebase's verification e-mail is sent at sign-up; nothing is blocked without it).
 * emailInSheet: the account was made with the sign-up text that says the study sheet's copy has the e-mail address (Dec 2026); only then is it copied there.
 * contactEmail: only on accounts of the account-less test (Dec 2026): the address typed at its end, with contactOk / contactAt from the box next to it. Nothing writes it
 *   any more; it is still read (the sheet's e-mail column, the list of people who agreed to be e-mailed) so that those answers are not lost.
 * reminders: the opt-in for renewal e-mails (src/reminders.ts): on/off, how many days before, when it was last changed, and `lastSent` (per subscription, the renewal date already mailed, so each renewal is mailed once).
 *   Only preferences and these markers; the list of subscriptions is in subs/{uid}. Absent until the account first touches the setting (off).
 * deletionRequestedAt: when the account asked the team to delete its data ("Delete my data"); the team deletes by hand, nothing is deleted automatically.
 */
export interface ReminderPrefs { enabled: boolean; daysBefore: number; updatedAt: number; lastSent?: Record<string, string> }
export interface UserDoc { reminders?: ReminderPrefs; uid: string; email: string; arm: Arm; adFree: boolean; contactOk: boolean; contactAt?: number; emailVerified?: boolean; deletionRequestedAt?: number; contactEmail?: string; emailInSheet?: boolean; consentAt: number; createdAt: number; auditDay?: string; auditCount?: number; variant?: Variant; finalAt?: number; stripeCustomer?: string; stripeSubscription?: string }
export interface StripeIds { customer?: string; subscription?: string }
/** One per account (collection deletionRequests/{uid}): the team deletes the account and its data by hand. */
export interface DeletionRequest { uid: string; email: string; at: number }
/** A message from the /contact form (collection contactMessages). uid/accountEmail only when the sender was logged in; replyTo only when typed. */
export interface ContactMessage { at: number; uid: string | null; accountEmail: string | null; replyTo: string | null; message: string }
export interface NewUser { uid: string; email: string; contactOk: boolean; emailVerified?: boolean; emailInSheet?: boolean; now: number }
/** The account fields set at sign-up (contactAt only when the box was ticked: Firestore refuses undefined values). */
export const newUserDoc = (i: NewUser, arm: Arm, variant: Variant): UserDoc => ({
  uid: i.uid, email: i.email, arm, adFree: false, contactOk: i.contactOk, ...(i.contactOk ? { contactAt: i.now } : {}), emailVerified: i.emailVerified === true, ...(i.emailInSheet ? { emailInSheet: true } : {}),
  consentAt: i.now, createdAt: i.now, variant,
});
export type EventProps = Record<string, string | number | boolean | null>;
export interface EventDoc { uid: string; arm: Arm; type: string; ts: number; props: EventProps }
/** What we keep of a user's subscriptions: names, prices, cycle. Never the bank statement. */
/** currency: the 3-letter code of the statement the row came from (rows saved before it existed have none: the page shows them as CHF). sample: found in the built-in sample statement, not the user's own (the list labels it).
 * cancelledAt / stillCharged: only on rows marked cancelled: the day of the mark, and whether a later statement showed a charge after it. */
export interface SubRow { name: string; amount: number; cycle: 'month' | 'year'; currency: string; lastCharge: string | null; manual: boolean; cancelled: boolean; cancelledAt?: string | null; stillCharged?: boolean; sample: boolean; how: string | null; hint: string | null; cancelUrl: string | null }

export interface Store {
  /** Creates the account on first call and puts it in the smallest price group (random among ties). Later calls return it unchanged. */
  getOrCreateUser(init: NewUser): Promise<UserDoc>;
  getUser(uid: string): Promise<UserDoc | null>;
  /** Turns ads off (true) or on again (false). `stripe`: the Stripe customer and subscription of a paid checkout, kept on the account so the end of that subscription finds it. */
  setAdFree(uid: string, value: boolean, stripe?: StripeIds): Promise<void>;
  /** The account whose paid checkout created this Stripe subscription, or null. */
  findByStripeSubscription(subscription: string): Promise<UserDoc | null>;
  /** The login token says the e-mail address was confirmed (or no longer is). */
  setEmailVerified(uid: string, value: boolean): Promise<void>;
  /** Records the account's deletion request once (later calls return the first one, created: false) and marks the account. Never deletes anything. */
  requestDeletion(r: DeletionRequest): Promise<{ at: number; created: boolean }>;
  allDeletionRequests(): Promise<DeletionRequest[]>;
  /** Counts one use of `key` for the day; false when `max` is used up (the contact form's limit per account and per IP). */
  bumpLimit(key: string, day: string, max: number): Promise<boolean>;
  addContactMessage(m: ContactMessage): Promise<void>;
  allContactMessages(): Promise<ContactMessage[]>;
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
  /** Sets the renewal-reminder choice of an existing account; the markers of what was already mailed stay. */
  setReminders(uid: string, p: { enabled: boolean; daysBefore: number; updatedAt: number }): Promise<void>;
  /** Marks that the renewal of this subscription on this date (YYYY-MM-DD) was mailed. */
  markReminderSent(uid: string, key: string, renewal: string): Promise<void>;
  /** The accounts with renewal e-mails switched on (what the daily job goes through). */
  usersWithReminders(): Promise<UserDoc[]>;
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
  deletions = new Map<string, DeletionRequest>(); limits = new Map<string, number>(); messages: ContactMessage[] = [];
  constructor(private rand: () => number = Math.random) {}
  async getOrCreateUser(i: NewUser) {
    const have = this.users.get(i.uid);
    if (have) return have;
    const counts = Object.fromEntries(ARMS.map((a) => [a, 0])) as Record<Arm, number>;
    for (const u of this.users.values()) counts[u.arm]++;
    const vc = Object.fromEntries(VARIANTS.map((v) => [v, 0])) as Record<Variant, number>;
    for (const u of this.users.values()) if (u.variant) vc[u.variant]++;
    const u = newUserDoc(i, pickArm(counts, this.rand), pickVariant(vc, i.uid));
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
  async setEmailVerified(uid: string, v: boolean) { const u = this.users.get(uid); if (u) u.emailVerified = v; }
  async requestDeletion(r: DeletionRequest) {
    const have = this.deletions.get(r.uid);
    if (have) return { at: have.at, created: false };
    this.deletions.set(r.uid, { ...r });
    const u = this.users.get(r.uid); if (u) u.deletionRequestedAt = r.at;
    return { at: r.at, created: true };
  }
  async allDeletionRequests() { return [...this.deletions.values()]; }
  async bumpLimit(key: string, day: string, max: number) {
    const k = `${key}_${day}`, n = this.limits.get(k) ?? 0;
    if (n >= max) return false;
    this.limits.set(k, n + 1);
    return true;
  }
  async addContactMessage(m: ContactMessage) { this.messages.push({ ...m }); }
  async allContactMessages() { return [...this.messages]; }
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
  async setReminders(uid: string, p: { enabled: boolean; daysBefore: number; updatedAt: number }) { const u = this.users.get(uid); if (u) u.reminders = { ...u.reminders, ...p }; }
  async markReminderSent(uid: string, key: string, renewal: string) { const u = this.users.get(uid); if (u?.reminders) u.reminders = { ...u.reminders, lastSent: { ...u.reminders.lastSent, [key]: renewal } }; }
  async usersWithReminders() { return [...this.users.values()].filter((u) => u.reminders?.enabled === true); }
  async allEvents() { return [...this.events]; }
}
