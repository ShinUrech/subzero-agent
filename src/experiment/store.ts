/**
 * emailVerified: the `email_verified` claim of the latest login token seen (Firebase's verification e-mail is sent at sign-up; nothing is blocked without it).
 * reminders: the opt-in for renewal e-mails (src/reminders.ts): on/off, how many days before, when it was last changed, and `lastSent` (per subscription, the renewal date already mailed, so each renewal is mailed once).
 *   Only preferences and these markers; the list of subscriptions is in subs/{uid}. Absent until the account first touches the setting (off).
 * deletionRequestedAt: when the account asked the team to delete its data ("Delete my data"); the team deletes by hand, nothing is deleted automatically.
 * Old account documents (from the experiment) may carry more fields (arm, adFree, variant, contactOk, finalAt, Stripe ids ...). Nothing reads or writes them any more and they are left as they are.
 */
export interface ReminderPrefs { enabled: boolean; daysBefore: number; updatedAt: number; lastSent?: Record<string, string> }
export interface UserDoc { reminders?: ReminderPrefs; uid: string; email: string; emailVerified?: boolean; deletionRequestedAt?: number; consentAt: number; createdAt: number; auditDay?: string; auditCount?: number }
/** One per account (collection deletionRequests/{uid}): the team deletes the account and its data by hand. */
export interface DeletionRequest { uid: string; email: string; at: number }
/** A message from the /contact form (collection contactMessages). uid/accountEmail only when the sender was logged in; replyTo only when typed. */
export interface ContactMessage { at: number; uid: string | null; accountEmail: string | null; replyTo: string | null; message: string }
export interface NewUser { uid: string; email: string; emailVerified?: boolean; now: number }
/** The account fields set at sign-up. */
export const newUserDoc = (i: NewUser): UserDoc => ({ uid: i.uid, email: i.email, emailVerified: i.emailVerified === true, consentAt: i.now, createdAt: i.now });
/** What we keep of a user's subscriptions: names, prices, cycle. Never the bank statement. */
/** currency: the 3-letter code of the statement the row came from (rows saved before it existed have none: the page shows them as CHF). sample: found in the built-in sample statement, not the user's own (the list labels it).
 * cancelledAt / stillCharged: only on rows marked cancelled: the day of the mark, and whether a later statement showed a charge after it. */
export interface SubRow { name: string; amount: number; cycle: 'month' | 'year'; currency: string; lastCharge: string | null; manual: boolean; cancelled: boolean; cancelledAt?: string | null; stillCharged?: boolean; sample: boolean; how: string | null; hint: string | null; cancelUrl: string | null }

export interface Store {
  /** Creates the account on first call (consentAt and createdAt set now); later calls return it unchanged. */
  getOrCreateUser(init: NewUser): Promise<UserDoc>;
  getUser(uid: string): Promise<UserDoc | null>;
  /** The login token says the e-mail address was confirmed (or no longer is). */
  setEmailVerified(uid: string, value: boolean): Promise<void>;
  /** Records the account's deletion request once (later calls return the first one, created: false) and marks the account. Never deletes anything. */
  requestDeletion(r: DeletionRequest): Promise<{ at: number; created: boolean }>;
  /** Counts one use of `key` for the day; false when `max` is used up (the contact form's limit per account and per IP). */
  bumpLimit(key: string, day: string, max: number): Promise<boolean>;
  addContactMessage(m: ContactMessage): Promise<void>;
  /** Counts one statement read for the day; false when the daily cap is used up. */
  bumpAudit(uid: string, day: string, max: number): Promise<boolean>;
  getSubs(uid: string): Promise<SubRow[]>;
  putSubs(uid: string, rows: SubRow[]): Promise<void>;
  /** Sets the renewal-reminder choice of an existing account; the markers of what was already mailed stay. */
  setReminders(uid: string, p: { enabled: boolean; daysBefore: number; updatedAt: number }): Promise<void>;
  /** Marks that the renewal of this subscription on this date (YYYY-MM-DD) was mailed. */
  markReminderSent(uid: string, key: string, renewal: string): Promise<void>;
  /** The accounts with renewal e-mails switched on (what the daily job goes through). */
  usersWithReminders(): Promise<UserDoc[]>;
}

/** In-memory store: used by the tests, and handy for running the site locally without Firebase. */
export class MemoryStore implements Store {
  users = new Map<string, UserDoc>(); subs = new Map<string, SubRow[]>();
  deletions = new Map<string, DeletionRequest>(); limits = new Map<string, number>(); messages: ContactMessage[] = [];
  async getOrCreateUser(i: NewUser) {
    const have = this.users.get(i.uid);
    if (have) return have;
    const u = newUserDoc(i);
    this.users.set(i.uid, u);
    return u;
  }
  async getUser(uid: string) { return this.users.get(uid) ?? null; }
  async setEmailVerified(uid: string, v: boolean) { const u = this.users.get(uid); if (u) u.emailVerified = v; }
  async requestDeletion(r: DeletionRequest) {
    const have = this.deletions.get(r.uid);
    if (have) return { at: have.at, created: false };
    this.deletions.set(r.uid, { ...r });
    const u = this.users.get(r.uid); if (u) u.deletionRequestedAt = r.at;
    return { at: r.at, created: true };
  }
  async bumpLimit(key: string, day: string, max: number) {
    const k = `${key}_${day}`, n = this.limits.get(k) ?? 0;
    if (n >= max) return false;
    this.limits.set(k, n + 1);
    return true;
  }
  async addContactMessage(m: ContactMessage) { this.messages.push({ ...m }); }
  async bumpAudit(uid: string, day: string, max: number) {
    const u = this.users.get(uid); if (!u) return false;
    const n = u.auditDay === day ? (u.auditCount ?? 0) : 0;
    if (n >= max) return false;
    u.auditDay = day; u.auditCount = n + 1;
    return true;
  }
  async getSubs(uid: string) { return this.subs.get(uid) ?? []; }
  async putSubs(uid: string, rows: SubRow[]) { this.subs.set(uid, rows); }
  async setReminders(uid: string, p: { enabled: boolean; daysBefore: number; updatedAt: number }) { const u = this.users.get(uid); if (u) u.reminders = { ...u.reminders, ...p }; }
  async markReminderSent(uid: string, key: string, renewal: string) { const u = this.users.get(uid); if (u?.reminders) u.reminders = { ...u.reminders, lastSent: { ...u.reminders.lastSent, [key]: renewal } }; }
  async usersWithReminders() { return [...this.users.values()].filter((u) => u.reminders?.enabled === true); }
}
