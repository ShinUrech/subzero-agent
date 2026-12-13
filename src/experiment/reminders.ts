/**
 * The routes of the renewal reminders. They share the function of api/subs.ts (the Hobby plan allows 12 functions; vercel.json rewrites the pretty paths):
 *   GET  /api/reminders/cron          -> /api/subs?reminders=cron   the daily Vercel cron (Authorization: Bearer CRON_SECRET), mails who is due
 *   GET|POST /api/reminders/unsubscribe?t=<token> -> ?reminders=unsub   the link in every e-mail: turns the account's reminders off, no login
 *   PUT  /api/subs?reminders=prefs    { enabled?, daysBefore? }      the account menu's toggle (logged in)
 * Sending goes through a `Mailer` (Deps.mail; in production Resend over plain fetch). Without RESEND_API_KEY, REMINDER_FROM, CRON_SECRET and SITE_URL
 * nothing is sent and the page says so (GET /api/config: emailReminders). Nothing here deletes anything.
 */
import { createHash } from 'node:crypto';
import { authenticate, json, type Deps } from './handlers.js';
import { cronAuthorized, dueReminders, isGuest, LEADS, remindersOn, reminderEmail, siteOrigin, unsubscribeUrl, verifyUnsubscribeToken, zurichDay, type Env, type Mail } from '../reminders.js';

/** Sends one e-mail; true when the provider took it. */
export type Mailer = (mail: Mail) => Promise<boolean>;

/** Resend (https://resend.com/docs/api-reference/emails/send-email) over plain fetch; null when RESEND_API_KEY or REMINDER_FROM is not set. The Idempotency-Key makes a retry of the same mail a no-op. */
export function resendMailer(env: Env, doFetch: typeof fetch): Mailer | null {
  const key = env.RESEND_API_KEY, from = env.REMINDER_FROM;
  if (!key || !from) return null;
  return async (m) => {
    try {
      const r = await doFetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'idempotency-key': createHash('sha256').update(m.to + '\n' + m.subject + '\n' + m.text).digest('hex').slice(0, 64) },
        body: JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.text, html: m.html, headers: { 'List-Unsubscribe': `<${m.unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }),
      });
      return r.ok;
    } catch { return false; }
  };
}

/** Logged in: turns the account's renewal e-mails on or off and sets how many days ahead. Turning on needs a confirmed e-mail address and a configured sender; turning off always works. */
export async function handleReminderPrefs(request: Request, d: Deps): Promise<Response> {
  if (request.method !== 'PUT') return json({ error: 'Not allowed.' }, 405);
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  let b: { enabled?: unknown; daysBefore?: unknown } = {};
  try { const t = await request.text(); if (t.length > 500) return json({ error: 'Bad request.' }, 400); b = JSON.parse(t || '{}') ?? {}; } catch { return json({ error: 'Bad request.' }, 400); }
  if (b.enabled !== undefined && typeof b.enabled !== 'boolean') return json({ error: 'Bad request.' }, 400);
  if (b.daysBefore !== undefined && !(LEADS as readonly unknown[]).includes(b.daysBefore)) return json({ error: 'Choose 1, 3 or 7 days.' }, 400);
  const user = await d.store.getUser(who.uid);
  if (!user) return json({ error: 'Open the site first.' }, 409);
  if (isGuest(user.email)) return json({ error: 'E-mail reminders need an account with an e-mail address.', code: 'guest' }, 403);
  const now = user.reminders ?? { enabled: false, daysBefore: 3 };
  const enabled = b.enabled ?? now.enabled, daysBefore = (b.daysBefore as number | undefined) ?? now.daysBefore;
  if (enabled && !now.enabled) {
    if (!remindersOn(d.env)) return json({ error: 'E-mail reminders are not switched on yet.', code: 'off' }, 503);
    if ((who.emailVerified ?? user.emailVerified) !== true) return json({ error: 'Confirm your e-mail address first.', code: 'unverified' }, 403);
  }
  await d.store.setReminders(who.uid, { enabled, daysBefore, updatedAt: d.now() });
  return json({ reminders: { enabled, daysBefore } });
}

const page = (title: string, body: string, status = 200) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>`
  + `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#071a33;line-height:1.5"><h1 style="font-weight:500">${title}</h1><p>${body}</p></body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

/** The link in every e-mail (and the mail client's one-click button, a POST): turns the account's reminders off. Safe to repeat; a bad or unsigned link changes nothing. */
export async function handleUnsubscribe(request: Request, d: Deps): Promise<Response> {
  const t = new URL(request.url).searchParams.get('t') ?? '';
  const uid = verifyUnsubscribeToken(d.env, t);
  const post = request.method === 'POST';
  if (!uid) return post ? json({ error: 'Invalid link.' }, 400) : page('This link does not work', 'It is incomplete or has been changed. You can turn renewal reminders off in your Subzero account menu.', 400);
  const user = await d.store.getUser(uid);
  if (user?.reminders?.enabled) await d.store.setReminders(uid, { enabled: false, daysBefore: user.reminders.daysBefore, updatedAt: d.now() });
  return post ? json({ ok: true }) : page('Renewal reminders are off', 'Subzero will not e-mail you before renewals any more. You can turn them on again in your account menu.');
}

/** The daily job. Only Vercel Cron (the bearer secret) may call it. Mails each account with something due once per renewal; a failed send is tried again tomorrow. */
export async function handleCron(request: Request, d: Deps): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Not allowed.' }, 405);
  if (!cronAuthorized(request.headers.get('authorization'), d.env.CRON_SECRET)) return json({ error: 'Not allowed.' }, 401);
  const mail = d.mail !== undefined ? d.mail : resendMailer(d.env, d.fetch);
  const origin = siteOrigin(d.env);
  if (!mail || !origin || !remindersOn(d.env)) return json({ ok: true, sent: 0, skipped: 'E-mail reminders are not switched on.' });
  const today = zurichDay(d.now());
  let sent = 0, failed = 0;
  for (const user of await d.store.usersWithReminders()) {
    try {
      const due = dueReminders(user, await d.store.getSubs(user.uid), today);
      if (!due.length) continue;
      const link = unsubscribeUrl(d.env, origin, user.uid);
      if (!link) continue;
      if (!(await mail(reminderEmail(user.email, due, origin, link)))) { failed++; continue; }
      sent++;
      for (const x of due) await d.store.markReminderSent(user.uid, x.key, x.date);
    } catch { failed++; }
  }
  return json({ ok: true, sent, failed });
}

/** api/subs.ts: the reminder routes, or null when the request is for the list of subscriptions. */
export async function reminderRoute(request: Request, d: Deps): Promise<Response | null> {
  // by the query (?reminders=cron, what the rewrite adds) or by the path the visitor used (/api/reminders/cron): Vercel may show a function either one
  const u = new URL(request.url), tail = /^\/api\/reminders\/(cron|unsubscribe)$/.exec(u.pathname)?.[1];
  const r = u.searchParams.get('reminders') ?? (tail === 'unsubscribe' ? 'unsub' : tail ?? null);
  if (r === 'cron') return handleCron(request, d);
  if (r === 'unsub') return request.method === 'GET' || request.method === 'POST' ? handleUnsubscribe(request, d) : json({ error: 'Not allowed.' }, 405);
  if (r === 'prefs') return handleReminderPrefs(request, d);
  return null;
}
