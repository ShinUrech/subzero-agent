/**
 * Renewal reminders: the parts that need no store and no network (so they are easy to test). The routes are in src/experiment/reminders.ts.
 *  - which subscriptions are due for an e-mail today (the date rule is public/renewals.js, the same one the page uses),
 *  - the e-mail itself (plain text and minimal HTML),
 *  - the signed link that turns reminders off without a login,
 *  - whether sending is switched on at all (all four variables set).
 * Nothing here stores or deletes anything.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { SubRow, UserDoc } from './experiment/store.js';

// A plain browser script without types: it sets globalThis.SZRenewals (the one date rule for the page and the server). A side-effect import, so Vercel includes the file.
import '../public/renewals.js';
export interface Due { sub: SubRow; key: string; date: string; days: number }
const R = (globalThis as unknown as { SZRenewals: { next(s: SubRow, today: string): { date: string; days: number } | null; keyOf(s: SubRow): string } }).SZRenewals;

export const LEADS = [1, 3, 7] as const;
export const DEFAULT_LEAD = 3;
export interface Env { [k: string]: string | undefined }

/** A guest (/testing: an anonymous Firebase session) has no e-mail address; where anonymous sign-in is off, a made-up guest-<random>@example.com stands in (public/auth.js). */
export const isGuest = (email: string) => !email || /^guest-[a-z0-9]+@example\.com$/.test(email);

/** The calendar day in Zurich (YYYY-MM-DD): "today" for the reminders, whatever the server's own time zone is. */
export const zurichDay = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

/** The site's own address for links in e-mails: SITE_URL (the same variable the checkout uses), as an origin; null when unset or not a plain http(s) address. */
export const siteOrigin = (env: Env): string | null => {
  const u = (env.SITE_URL ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^/\s]+$/.test(u) ? u : null;
};
/** E-mail reminders work only with all of these set; otherwise the page says so and sending does nothing. Never reads or returns a value. */
export const remindersOn = (env: Env): boolean => !!(env.RESEND_API_KEY && env.REMINDER_FROM && env.CRON_SECRET && siteOrigin(env));

/** Constant-time check of the cron's `Authorization: Bearer <CRON_SECRET>` header (the way Vercel Cron calls). Fails closed when the secret is not set. */
export function cronAuthorized(authorization: string | null, secret: string | undefined): boolean {
  if (!secret || !authorization) return false;
  const want = createHash('sha256').update('Bearer ' + secret).digest(), got = createHash('sha256').update(authorization).digest();
  return timingSafeEqual(want, got);
}

// ---- the link that turns reminders off ----
const signingKey = (env: Env) => env.REMINDER_SIGNING_SECRET || env.CRON_SECRET || '';
const mac = (env: Env, uid: string) => createHmac('sha256', signingKey(env)).update('reminders-unsubscribe:' + uid).digest();
/** A token for one account: the account id and a signature (HMAC-SHA256 with REMINDER_SIGNING_SECRET, else CRON_SECRET). It never expires (the link in an old e-mail must keep working) and can do one thing only. Null without a secret. */
export function unsubscribeToken(env: Env, uid: string): string | null {
  if (!signingKey(env) || !uid) return null;
  return Buffer.from(uid).toString('base64url') + '.' + mac(env, uid).toString('base64url');
}
/** The account id inside a valid token, else null (tampered, malformed, or no secret set). */
export function verifyUnsubscribeToken(env: Env, token: string): string | null {
  if (!signingKey(env)) return null;
  const [a, b, ...rest] = token.split('.');
  if (!a || !b || rest.length || token.length > 400) return null;
  const uid = Buffer.from(a, 'base64url').toString();
  if (!uid || Buffer.from(uid).toString('base64url') !== a) return null;
  const got = Buffer.from(b, 'base64url'), want = mac(env, uid);
  return got.length === want.length && timingSafeEqual(got, want) ? uid : null;
}
export const unsubscribeUrl = (env: Env, origin: string, uid: string): string | null => {
  const t = unsubscribeToken(env, uid);
  return t ? `${origin}/api/reminders/unsubscribe?t=${encodeURIComponent(t)}` : null;
};

// ---- who is due today ----
/** Only an account with a confirmed e-mail address; never a guest, and never one that asked for deletion. */
export const mailable = (u: UserDoc) => u.emailVerified === true && !isGuest(u.email) && typeof u.deletionRequestedAt !== 'number';

/**
 * The subscriptions of one account to mail about on `today` (Zurich day): reminders on, the e-mail confirmed, a renewal date that can be worked out from the
 * stored last charge, not cancelled, not from the example statement, renewing within `daysBefore` days (today included), and not yet mailed for that renewal date.
 */
export function dueReminders(user: UserDoc, subs: SubRow[], today: string): Due[] {
  const r = user.reminders;
  if (!r?.enabled || !mailable(user)) return [];
  const out: Due[] = [];
  const seen = new Set<string>();
  for (const sub of subs) {
    if (sub.sample) continue;
    const n = R.next(sub, today);
    if (!n || n.days > r.daysBefore) continue;
    const key = R.keyOf(sub);
    if (r.lastSent?.[key] === n.date || seen.has(key)) continue;
    seen.add(key);
    out.push({ sub, key, date: n.date, days: n.days });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.sub.name.localeCompare(b.sub.name)));
}

// ---- the e-mail ----
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (s: SubRow) => `${s.currency || 'CHF'} ${s.amount.toFixed(2)}`;
const niceDate = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const inDays = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

export interface Mail { to: string; subject: string; text: string; html: string; unsubscribe: string }
export function reminderEmail(to: string, due: Due[], origin: string, unsubscribe: string): Mail {
  const one = due.length === 1 ? due[0]! : null;
  const subject = one ? `${one.sub.name} renews ${inDays(one.days)}` : `${due.length} subscriptions renew soon`;
  const lines = due.map((d) => `${d.sub.name}: ${money(d.sub)} on ${niceDate(d.date)} (${inDays(d.days)}; last charge ${d.sub.lastCharge})`);
  const why = 'These dates are worked out from the last charge Subzero saved for each subscription, so check them against your bank statement.';
  const how = `Want out? Subzero's step-by-step cancel guides are here: ${origin}/`;
  const off = 'You get this because you turned on renewal reminders in your Subzero account. Turn them off at any time with one click:';
  const text = [`${one ? 'A subscription renews soon' : 'Subscriptions renew soon'}:`, '', ...lines.map((l) => '- ' + l), '', why, '', how, '', off, unsubscribe, ''].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#071a33;line-height:1.5"><p><b>${one ? 'A subscription renews soon' : 'Subscriptions renew soon'}</b></p><ul>`
    + due.map((d) => `<li><b>${esc(d.sub.name)}</b>: ${esc(money(d.sub))} on ${esc(niceDate(d.date))} (${inDays(d.days)}; last charge ${esc(d.sub.lastCharge ?? '')})</li>`).join('')
    + `</ul><p>${esc(why)}</p><p>Want out? <a href="${esc(origin)}/">Open Subzero for the cancel guides</a>.</p>`
    + `<p style="color:#5d6f86;font-size:13px">${esc(off)} <a href="${esc(unsubscribe)}">Turn off renewal reminders</a></p></body></html>`;
  return { to, subject, text, html, unsubscribe };
}
