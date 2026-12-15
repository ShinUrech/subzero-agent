/**
 * Endpoint logic for the hosted experiment. Each handler takes a Web `Request` and returns a `Response`, with its dependencies
 * (store, token check, fetch, clock, env) passed in, so it runs the same on Vercel and in tests. Request bodies are never logged.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { COST_HEADER, handleAudit, type ModelCall } from '../hosted/audit-handler.js';
import finalSurveyConfig, { isFinalRequired } from './final-survey.js';
import { doneMoments, MOMENT_EVENT_TYPES } from './moments.js';
import { ARMS, PRICE_CHF, VARIANTS, type Arm } from './plans.js';
import { wilson } from './stats.js';
import { verifyStripeSignature } from './stripe.js';
import { mirrorToSheet, SHEET_EVENT_TYPES } from './sheet-row.js';
import { pickVariant, type EventProps, type Store, type SubRow, type UserDoc } from './store.js';
import type { StudyStore } from '../study/handler.js';
import { decideRun, expireIfOld, goRun, startRun, stepRun, stopRun, view, STEP_LOCK_MS } from '../hosted/agent-run.js';
import { lookupCancelPage } from '../hosted/cancel-pages.js';
import { AgentLimit, AgentLimitAll, END_STATES, type AgentKit, type AgentRun, type RunView } from '../hosted/agent-types.js';
import { BrowserBusy } from '../hosted/browserbase.js';
import { DEFAULT_LEAD, isGuest } from '../reminders.js';
import type { Mailer } from './reminders.js';

/** emailVerified: the token's `email_verified` claim (absent in tests that do not care). */
export type Verifier = (idToken: string) => Promise<{ uid: string; email: string; emailVerified?: boolean } | null>;
export interface Env { [k: string]: string | undefined }
/** sheet: the pilot's Google Sheet (SHEETS_WEBHOOK_URL + SHEETS_SECRET); each answer is also copied there, one row per account (src/experiment/sheet-row.ts). */
/** mail: sends the renewal-reminder e-mails (src/experiment/reminders.ts); absent: Resend from RESEND_API_KEY + REMINDER_FROM; null: none (tests pass a fake, so no real e-mail is ever sent). */
/** defer: keeps work going after the response is sent (Vercel's waitUntil); without it the work is awaited before answering (tests, local). */
/** agent: the hosted cancel agent (a Kernel or Browserbase browser + Anthropic, built in deps.ts); null or absent when those keys are not set. */
export interface Deps { store: Store; verify: Verifier; now: () => number; env: Env; fetch: typeof fetch; sheet?: StudyStore | null; defer?: (work: Promise<unknown>) => void; agent?: AgentKit | null; mail?: Mailer | null }
/** The copy of this account's answers in the pilot's sheet, after the response when possible (it never fails or slows the request on Vercel). */
const copyToSheet = async (d: Deps, uid: string) => { if (!d.sheet) return; const work = mirrorToSheet(d.sheet, d.store, uid, d.now); if (d.defer) d.defer(work); else await work; };

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function authenticate(request: Request, verify: Verifier) {
  const h = request.headers.get('authorization') ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token) return null;
  try { return await verify(token); } catch { return null; }
}
const readJson = async (request: Request, max = 20_000): Promise<Record<string, unknown> | null> => {
  if (Number(request.headers.get('content-length') ?? 0) > max) return null;
  try { const t = await request.text(); if (t.length > max) return null; const b = JSON.parse(t || '{}'); return b && typeof b === 'object' ? b : null; } catch { return null; }
};


/**
 * POST /api/session: the logged-in user's price group and ad-free state. The first call creates the account and assigns the group.
 * Also what the feedback moments need (docs/MOMENTS.md): `variant` (privacy screen, review|summary), `done` (moments already answered or skipped, derived
 * from this account's events so it survives devices), `finalAt` (when the final feedback was answered, or null), `finalRequired` (mandatory now) and
 * `finalForceFrom` (ms since 1970 from FINAL_SURVEY_FORCE_FROM, or null).
 * `id` (the account id, a key for notes in the browser of a guest, who has no e-mail address), `guest` (true for a /testing session without an e-mail address).
 * Account menu: `reminders` ({ enabled, daysBefore }: the renewal e-mails, off by default), `emailVerified` (from the login token, recorded on the account), `contactOk` (the sign-up opt-in), `deletionRequestedAt` (ms, or null).
 */
export async function handleSession(request: Request, d: Deps): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  const body = await readJson(request, 2000);
  const user = await d.store.getOrCreateUser({ uid: who.uid, email: who.email, contactOk: body?.contactOk === true, emailVerified: who.emailVerified === true, emailInSheet: body?.emailInSheet === true, now: d.now() });   // emailInSheet: kept only when this call creates the account
  // The verification link was clicked since the last visit (the claim changes with the next login token): kept on the account, it decides who is contactable.
  if (typeof who.emailVerified === 'boolean' && who.emailVerified !== (user.emailVerified === true)) { await d.store.setEmailVerified(who.uid, who.emailVerified); user.emailVerified = who.emailVerified; }
  const done = doneMoments(await d.store.userEvents(who.uid), user), { forceFromMs } = finalSurveyConfig(d.env);
  // Accounts from before the privacy screens were tested have no variant yet: a stable one from the account id (not stored, not counted in the balance).
  const variant = user.variant ?? pickVariant(Object.fromEntries(VARIANTS.map((v) => [v, 0])) as Record<(typeof VARIANTS)[number], number>, who.uid);
  return json({ id: who.uid, email: user.email, guest: isGuest(user.email), arm: user.arm, priceChf: PRICE_CHF[user.arm], adFree: user.adFree, variant, done, finalAt: user.finalAt ?? null, finalRequired: isFinalRequired(forceFromMs, d.now(), done.includes('final')), finalForceFrom: forceFromMs,
    emailVerified: user.emailVerified === true, contactOk: user.contactOk === true, deletionRequestedAt: user.deletionRequestedAt ?? null,
    reminders: { enabled: user.reminders?.enabled === true, daysBefore: user.reminders?.daysBefore ?? DEFAULT_LEAD } });
}

const EVENT_TYPES = new Set(['ad_started', 'ad_finished', 'offer_shown', 'offer_clicked', 'survey', 'subs_added_manual', 'cancel_confirm_opened', 'checklist_opened', 'marked_cancelled', 'unmarked_cancelled', 'still_charged', 'checkout_cancelled', 'agent_started', 'agent_confirmed', 'agent_declined', 'guess', 'guess_result', 'habits', 'privacy_review', 'logout', 'client_error', 'visit', 'reminders_on', 'reminders_off', 'ics_download', 'redact_blocked', ...MOMENT_EVENT_TYPES]);
/**
 * Rules for event properties (docs/MOMENTS.md has the same list):
 *  - at most 12 properties; keys match ^[a-z_]{1,32}$; values are string, finite number, boolean or null (nothing nested);
 *  - strings are clipped to 80 characters, except 280 for the free-text keys (comment, open_one_thing, open_worry, missed)
 *    and 200 for the keys that hold a list joined by ", " (banks, tracking, ad_format, premium_features, cancel_worry; redacted, the privacy review's
 *    counts per kind such as "name 2, iban 1", up to ten kinds);
 *  - numbers: keys ending _count only as whole numbers 0..200 (checked first, so price_wrong_count is a count), keys ending _chf or starting price_ only from 0 to 1000,
 *    keys starting l_ (agree scale) or comfort_ only as whole numbers 1..5, seq_ (Single Ease Question) only as whole numbers 1..7, nps only as a whole number
 *    0..10; anything else is dropped, not clamped.
 */
const TEXT_KEYS = new Set(['comment', 'open_one_thing', 'open_worry', 'missed']);
const LIST_KEYS = new Set(['banks', 'tracking', 'ad_format', 'premium_features', 'cancel_worry', 'redacted']);
/** Free text is stored with the account and shown on /results: anything that looks like an e-mail address, an IBAN or a long number (phone, account) is replaced. A safety net, not a guarantee. */
const scrub = (t: string) => t
  .replace(/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g, '[removed]')
  .replace(/\b[A-Za-z]{2}\d{2}(?: ?[A-Za-z0-9]{1,4}){3,8}\b/g, '[removed]')
  .replace(/\+?\d[\d .\-/]{5,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? '[removed]' : m));
const whole = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
const cleanProps = (p: unknown): EventProps | null => {
  if (p == null) return {};
  if (typeof p !== 'object' || Array.isArray(p)) return null;
  const out: EventProps = {};
  const entries = Object.entries(p as Record<string, unknown>);
  if (entries.length > 12) return null;
  for (const [k, v] of entries) {
    if (!/^[a-z_]{1,32}$/.test(k)) return null;
    if (typeof v === 'string') out[k] = (TEXT_KEYS.has(k) ? scrub(v) : v).slice(0, TEXT_KEYS.has(k) ? 280 : LIST_KEYS.has(k) ? 200 : 80);
    else if (typeof v === 'number' && Number.isFinite(v)) {   // out-of-range answers are ignored
      if (k.endsWith('_count')) { if (whole(v, 0, 200)) out[k] = v; }   // before price_: price_wrong_count is a count
      else if (k.endsWith('_chf') || k.startsWith('price_')) { if (v >= 0 && v <= 1000) out[k] = v; }
      else if (k.startsWith('l_') || k.startsWith('comfort_')) { if (whole(v, 1, 5)) out[k] = v; }   // agree and comfort scales
      else if (k.startsWith('seq_')) { if (whole(v, 1, 7)) out[k] = v; }   // Single Ease Question
      else if (k === 'nps') { if (whole(v, 0, 10)) out[k] = v; }
      else out[k] = v;
    }
    else if (typeof v === 'boolean' || v === null) out[k] = v;
    else return null;
  }
  return out;
};

/** POST /api/event: one usage event from the page. Only known event types, small flat properties. */
export async function handleEvent(request: Request, d: Deps): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  const b = await readJson(request, 4000);
  if (!b || typeof b.type !== 'string' || !EVENT_TYPES.has(b.type)) return json({ error: 'Unknown event.' }, 400);
  const props = cleanProps(b.props);
  if (!props) return json({ error: 'Bad event data.' }, 400);
  const user = await d.store.getUser(who.uid);
  if (!user) return json({ error: 'Open the site first.' }, 409);
  await d.store.addEvent({ uid: who.uid, arm: user.arm, type: b.type, ts: d.now(), props });
  // The final feedback: answering it (not skipping or closing it) marks this account, once. It is what lifts the mandatory screen.
  if (b.type === 'm_final' && props.skipped !== true && typeof user.finalAt !== 'number') await d.store.setFinal(who.uid, d.now());
  // The answer is stored; its copy in the pilot's sheet never fails the request (the next write or `npm run sheet:sync-mvp` repairs a lost one).
  if (SHEET_EVENT_TYPES.has(b.type)) await copyToSheet(d, who.uid);
  return json({ ok: true });
}

const HOW = new Set(['online', 'phone', 'in-person', 'varies']);
/** Keeps only what we agreed to store: subscription names, prices, cycle, and the tester's own "cancelled" mark (with its day, and whether a later statement still showed a charge). Everything is clipped and type-checked. */
export function cleanSubs(raw: unknown): SubRow[] | null {
  if (!Array.isArray(raw) || raw.length > 100) return null;
  const out: SubRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r.name !== 'string' || !r.name.trim()) return null;
    const amount = Number(r.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000) return null;
    const url = typeof r.cancelUrl === 'string' && /^https:\/\/\S{1,300}$/.test(r.cancelUrl) ? r.cancelUrl : null;
    // a page from before currencies were saved sends none: CHF, as it showed them; anything but a 3-letter code is a bad list
    if (r.currency != null && (typeof r.currency !== 'string' || !/^[A-Za-z]{3}$/.test(r.currency))) return null;
    out.push({
      name: r.name.trim().slice(0, 60), amount: Math.round(amount * 100) / 100, cycle: r.cycle === 'year' ? 'year' : 'month',
      currency: typeof r.currency === 'string' ? r.currency.toUpperCase() : 'CHF',
      lastCharge: typeof r.lastCharge === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.lastCharge) ? r.lastCharge : null,
      manual: r.manual === true, cancelled: r.cancelled === true, sample: r.sample === true,
      ...(r.cancelled === true ? { cancelledAt: typeof r.cancelledAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.cancelledAt) ? r.cancelledAt : null, stillCharged: r.stillCharged === true } : {}),
      how: typeof r.how === 'string' && HOW.has(r.how) ? r.how : null, hint: typeof r.hint === 'string' ? r.hint.slice(0, 200) : null, cancelUrl: url,
    });
  }
  return out;
}

/** GET /api/subs returns the saved list; PUT replaces it. */
export async function handleSubs(request: Request, d: Deps): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  if (request.method === 'GET') return json({ subs: await d.store.getSubs(who.uid) });
  if (request.method !== 'PUT') return json({ error: 'Not allowed.' }, 405);
  const b = await readJson(request, 60_000);
  const rows = b ? cleanSubs(b.subs) : null;
  if (!rows) return json({ error: 'Bad list.' }, 400);
  await d.store.putSubs(who.uid, rows);
  await copyToSheet(d, who.uid);   // the saved list is in the sheet row too (mvp_subs: later reads, the sample, rows added by hand)
  return json({ ok: true });
}

export const AUDITS_PER_DAY = 10;
/** How the page prepared the statement: 'raw' (sent as it is, the default) or 'clean' (personal details removed on the device first, opt-in). Sent in the x-anon-mode header; anything else is not recorded. */
const anonModeOf = (request: Request) => { const v = request.headers.get('x-anon-mode'); return v === 'raw' || v === 'clean' ? v : null; };
/** Whether the page read the built-in sample statement ("Use a sample statement"): header x-sample 1 or 0. Absent (a page from before) is not recorded. */
const sampleOf = (request: Request) => { const v = request.headers.get('x-sample'); return v === '1' ? true : v === '0' ? false : null; };
/** Whose statement it is: 'own' (the user's file) or 'sample' (our made-up one). Sent in the x-statement header; anything else is not recorded. */
const sourceOf = (request: Request) => { const v = request.headers.get('x-statement'); return v === 'own' || v === 'sample' ? v : null; };
/** POST /api/audit for logged-in users: at most 10 statements a day each, then the statement reader from before. */
export async function handleAuditAuthed(request: Request, d: Deps, call?: ModelCall | null): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  if (!(await d.store.bumpAudit(who.uid, new Date(d.now()).toISOString().slice(0, 10), AUDITS_PER_DAY))) return json({ error: `Daily limit reached (${AUDITS_PER_DAY} statements). Try again tomorrow.` }, 429);
  const res = await handleAudit(request, { ...d.env, ACCESS_CODE: undefined } as never, call);
  // the model's cost of this read comes in an internal header: recorded below, never sent on to the page
  const cost = Number(res.headers.get(COST_HEADER) ?? NaN);
  res.headers.delete(COST_HEADER);
  if (res.ok) {
    try {
      const out = await res.clone().json() as { subs?: unknown[]; stats?: { seconds?: number; files?: number } };
      const user = await d.store.getUser(who.uid);
      const mode = anonModeOf(request), sample = sampleOf(request), source = sourceOf(request);
      if (user) await d.store.addEvent({ uid: who.uid, arm: user.arm, type: 'statement_read', ts: d.now(), props: { subs: out.subs?.length ?? 0, seconds: out.stats?.seconds ?? 0, files: out.stats?.files ?? 1, ...(mode ? { anon_mode: mode } : {}), ...(sample != null ? { sample } : {}), ...(source ? { statement: source } : {}), ...(Number.isFinite(cost) && cost >= 0 ? { cost_usd: cost } : {}) } });
      if (user) await copyToSheet(d, who.uid);
    } catch { /* the answer still goes back to the user */ }
  } else if (res.status !== 401 && res.status !== 429) {
    // a read that failed (the study's "can Subzero read real files?"): the error the user saw, never anything from the file. The question
    // "which sign means money going out?" (422 ambiguous-direction) is not a failure: the page asks and sends again.
    try {
      const out = await res.clone().json() as { error?: unknown; code?: unknown; kinds?: unknown; lines?: unknown };
      if (res.status === 422 && out.error === 'residual_pii') {
        // the server's final check stopped the read: counted as its own event (the kinds and how many lines, never a value), not as a failed read
        const user = await d.store.getUser(who.uid);
        const kinds = Array.isArray(out.kinds) ? out.kinds.filter((k): k is string => typeof k === 'string' && /^[a-z]{2,12}$/.test(k)).slice(0, 8) : [];
        if (user) await d.store.addEvent({ uid: who.uid, arm: user.arm, type: 'redact_blocked', ts: d.now(), props: { where: 'server', kinds: kinds.join(', '), hits_count: Array.isArray(out.lines) ? Math.min(200, out.lines.length) : 0 } });
      } else if (out.code !== 'ambiguous-direction') {
        const user = await d.store.getUser(who.uid);
        const mode = anonModeOf(request), source = sourceOf(request);
        if (user) {
          await d.store.addEvent({ uid: who.uid, arm: user.arm, type: 'statement_failed', ts: d.now(), props: { status: res.status, error: typeof out.error === 'string' ? out.error.slice(0, 80) : '', ...(mode ? { anon_mode: mode } : {}), ...(source ? { statement: source } : {}) } });
          await copyToSheet(d, who.uid);
        }
      }
    } catch { /* the answer still goes back to the user */ }
  }
  return res;
}

/** POST /api/checkout: a Stripe Checkout session for the user's price group. Refuses live keys unless explicitly allowed. */
export async function handleCheckout(request: Request, d: Deps): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  const user = await d.store.getUser(who.uid);
  if (!user) return json({ error: 'Open the site first.' }, 409);
  const key = d.env.STRIPE_SECRET_KEY, price = d.env[`STRIPE_PRICE_${user.arm.toUpperCase()}`];
  if (!key || !price) return json({ error: 'Payments are not set up yet.' }, 503);
  if (key.startsWith('sk_live') && d.env.ALLOW_LIVE_PAYMENTS !== 'yes') return json({ error: 'Live payments are switched off for this experiment.' }, 503);
  const origin = d.env.SITE_URL || new URL(request.url).origin;
  const form = new URLSearchParams({
    mode: 'subscription', 'line_items[0][price]': price, 'line_items[0][quantity]': '1', client_reference_id: who.uid, ...(user.email ? { customer_email: user.email } : {}),
    success_url: `${origin}/?checkout=success`, cancel_url: `${origin}/?checkout=cancel`, 'metadata[uid]': who.uid, 'metadata[arm]': user.arm,
    // The subscription carries the account too, so its end (customer.subscription.deleted / .updated) finds the account even if the paid checkout's webhook was lost.
    'subscription_data[metadata][uid]': who.uid, 'subscription_data[metadata][arm]': user.arm,
    // Shown on Stripe's page itself, so our offer can lead straight to checkout like the real product would.
    'custom_text[submit][message]': 'Class experiment: nothing is charged. Pay with the test card 4242 4242 4242 4242, any future date, any 3 digits.',
  });
  const r = await d.fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  if (!r.ok) return json({ error: 'Could not start the checkout.' }, 502);
  const s = await r.json() as { url?: string };
  if (!s.url) return json({ error: 'Could not start the checkout.' }, 502);
  // "Reached checkout" on /results: recorded here, when Stripe has given a checkout page, not by the page (which leaves for Stripe right after).
  await d.store.addEvent({ uid: who.uid, arm: user.arm, type: 'checkout_started', ts: d.now(), props: {} });
  return json({ url: s.url });
}

/** Subscription states after which the ad-free plan is over (Stripe: the subscription was cancelled, or its payment failed for good). */
export const ENDED_STATUSES = new Set(['canceled', 'unpaid', 'incomplete_expired']);
type StripeObject = { id?: string; client_reference_id?: string; payment_status?: string; customer?: unknown; subscription?: unknown; status?: string; metadata?: Record<string, unknown> };
const idOf = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/**
 * POST /api/stripe-webhook (signed by Stripe; needs the exact raw body for the signature):
 *  - checkout.session.completed, paid: ads off for that account; the Stripe customer and subscription ids are kept on the account. Event checkout_completed.
 *    A subscription already stored on the account is ignored (a redelivery, or a replay after the subscription ended), so an ended plan is never switched back on.
 *  - customer.subscription.deleted, or customer.subscription.updated to canceled / unpaid / incomplete_expired: ads on again. Event subscription_ended { status, via }.
 *    The account is found by the subscription's metadata uid (set at checkout) or else by the stored subscription id. The end of an older subscription
 *    than the one stored on the account changes nothing, and an account that already has ads is not changed or counted again.
 * Every other event is answered 200 and ignored.
 */
export async function handleWebhook(request: Request, d: Deps): Promise<Response> {
  const secret = d.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return json({ error: 'Not set up.' }, 503);
  const raw = await request.text();
  if (!verifyStripeSignature(raw, request.headers.get('stripe-signature'), secret, Math.floor(d.now() / 1000))) return json({ error: 'Bad signature.' }, 400);
  let ev: { type?: string; data?: { object?: StripeObject } };
  try { ev = JSON.parse(raw); } catch { return json({ error: 'Bad body.' }, 400); }
  const o = ev.data?.object;
  if (ev.type === 'checkout.session.completed') {
    const uid = o?.client_reference_id;
    if (uid && (o?.payment_status === 'paid' || o?.payment_status === 'no_payment_required')) {
      const user = await d.store.getUser(uid);
      const subId = idOf(o.subscription);
      // The same subscription is already on the account: a repeated delivery, or (after customer.subscription.deleted) a replayed old event, which must not give ad-free back.
      if (user && !(subId && user.stripeSubscription === subId)) {
        await d.store.setAdFree(uid, true, { customer: idOf(o.customer), subscription: subId });
        await d.store.addEvent({ uid, arm: user.arm, type: 'checkout_completed', ts: d.now(), props: {} });
        await copyToSheet(d, uid);
      }
    }
  } else if (ev.type === 'customer.subscription.deleted' || (ev.type === 'customer.subscription.updated' && ENDED_STATUSES.has(String(o?.status)))) {
    const sub = idOf(o?.id), metaUid = idOf(o?.metadata?.uid);
    const user = (metaUid ? await d.store.getUser(metaUid) : null) ?? (sub ? await d.store.findByStripeSubscription(sub) : null);
    if (user && user.adFree && (!user.stripeSubscription || user.stripeSubscription === sub)) {
      await d.store.setAdFree(user.uid, false);
      await d.store.addEvent({ uid: user.uid, arm: user.arm, type: 'subscription_ended', ts: d.now(), props: { status: String(o?.status ?? 'unknown').slice(0, 40), via: ev.type === 'customer.subscription.deleted' ? 'deleted' : 'updated' } });
    }
  }
  return json({ received: true });
}

const distinct = (evs: { uid: string; type: string }[], type: string) => new Set(evs.filter((e) => e.type === type).map((e) => e.uid));
const pct = (k: number, n: number) => ({ k, n, ...wilson(k, n) });
const prices = (evs: { props: EventProps }[], key: string) => evs.map((e) => e.props[key]).filter((v): v is number => typeof v === 'number');
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return { n: a.length, median: a.length ? (a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2) : null }; };

/** Everybody's latest non-skipped event of one type, one per person. */
const latestPerUser = (events: { uid: string; type: string; ts: number; props: EventProps }[], type: string) => {
  const last = new Map<string, { uid: string; ts: number; props: EventProps }>();
  for (const e of events) if (e.type === type && e.props.skipped !== true) { const p = last.get(e.uid); if (!p || e.ts >= p.ts) last.set(e.uid, e); }
  return last;
};
const withMean = (xs: number[]) => ({ ...median(xs), mean: xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null });
const num = (v: unknown): v is number => typeof v === 'number';

/** Guess before the results vs what Subzero found: the gap is our evidence that the app shows people something they did not know. */
function guessSummary(events: { uid: string; type: string; ts: number; props: EventProps }[]) {
  const guesses = latestPerUser(events, 'guess'), found = latestPerUser(events, 'guess_result');
  const pairs = [...guesses.values()].flatMap((g) => { const f = found.get(g.uid); return f ? [{ g: g.props, f: f.props }] : []; });
  const withCount = pairs.filter((p) => num(p.g.guess_count) && num(p.f.found_count));
  const withChf = pairs.filter((p) => num(p.g.guess_chf) && num(p.f.found_chf));
  const gapCount = withCount.map((p) => (p.f.found_count as number) - (p.g.guess_count as number));
  const gapChf = withChf.map((p) => Math.round(((p.f.found_chf as number) - (p.g.guess_chf as number)) * 100) / 100);
  return {
    guesses: guesses.size, compared: withCount.length,
    guessCount: withMean(withCount.map((p) => p.g.guess_count as number)), foundCount: withMean(withCount.map((p) => p.f.found_count as number)), gapCount: withMean(gapCount),
    foundMore: pct(gapCount.filter((x) => x > 0).length, gapCount.length),
    guessChf: withMean(withChf.map((p) => p.g.guess_chf as number)), foundChf: withMean(withChf.map((p) => p.f.found_chf as number)), gapChf: withMean(gapChf),
  };
}

/** The questions after the results (rarely used and what they cost, last surprise charge, last cancellation), over everybody. One answer per person: the latest. */
function habitsSummary(events: { uid: string; type: string; ts: number; props: EventProps }[]) {
  const ans = [...latestPerUser(events, 'habits').values()], vals = (key: string) => prices(ans, key);
  const tally = (key: string) => ans.reduce<Record<string, number>>((acc, e) => { const v = e.props[key]; if (typeof v === 'string') acc[v] = (acc[v] ?? 0) + 1; return acc; }, {});
  const unused = vals('unused_count'), surprise = ans.filter((e) => e.props.surprise !== 'never').map((e) => e.props.surprise_chf).filter(num);
  return {
    answers: ans.length, unused: { ...withMean(unused), any: unused.filter((v) => v > 0).length }, unusedChf: withMean(vals('unused_chf')),
    surpriseWhen: tally('surprise'), surpriseAmount: withMean(surprise), cancelTime: tally('cancel_time'),
  };
}

// ---- the feedback moments (docs/MOMENTS.md): honest summaries, n everywhere, never an email or a uid ----
type Ev = { uid: string; arm: Arm; type: string; ts: number; props: EventProps };
type Tally = Record<string, number>;
/** Counts per answer, most frequent first, at most 20 distinct answers (a Map, so odd keys such as "constructor" are plain answers). */
const countBy = (xs: string[]): Tally => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, 20)); };
const strs = (evs: { props: EventProps }[], key: string) => evs.map((e) => e.props[key]).filter((v): v is string => typeof v === 'string' && v !== '');
/** A list answer ("ubs, wise") counted per option; `n` is the number of people who answered the question at all. */
const listOf = (evs: { props: EventProps }[], key: string) => { const lists = strs(evs, key).map((v) => v.split(',').map((x) => x.trim()).filter(Boolean)); return { n: lists.length, counts: countBy(lists.flat()) }; };
const oneOf = (evs: { props: EventProps }[], key: string) => { const v = strs(evs, key); return { n: v.length, counts: countBy(v) }; };
const avg = (evs: { props: EventProps }[], key: string) => withMean(prices(evs, key));
/** People who answered a moment (latest answer each) and people who only skipped it. */
function answers(events: Ev[], type: string) {
  const last = latestPerUser(events, type), skipped = new Set(events.filter((e) => e.type === type && e.props.skipped === true).map((e) => e.uid));
  for (const uid of last.keys()) skipped.delete(uid);
  return { ans: [...last.values()] as Ev[], skipped: skipped.size };
}

function signupSummary(events: Ev[]) {
  const { ans, skipped } = answers(events, 'm_signup');
  return { answered: ans.length, skipped, occupation: oneOf(ans, 'occupation'), age: oneOf(ans, 'age'), country: oneOf(ans, 'country'), banks: listOf(ans, 'banks'), tracking: listOf(ans, 'tracking') };
}

/** Which way statements were prepared. A read without `anon_mode` is from before the choice existed, when every statement went through the on-device removal: it counts as 'clean'. */
const modeOf = (e: { props: EventProps }): 'raw' | 'clean' => (e.props.anon_mode === 'raw' ? 'raw' : 'clean');
/**
 * Share of people who ticked "remove my personal details on my device first", from the statements read (event statement_read): reads and people per way,
 * and `optIn` = people who read at least one statement that way / everybody who read one. Someone who used both counts in both, so the two people counts can add up to more than `readers`.
 * The privacy questions (m_privacy) only exist for the 'clean' way: the screen is only shown there.
 */
function anonSummary(events: Ev[]) {
  const reads = events.filter((e) => e.type === 'statement_read'), by = (m: 'raw' | 'clean') => reads.filter((e) => modeOf(e) === m);
  const people = (xs: Ev[]) => new Set(xs.map((e) => e.uid)).size, readers = people(reads);
  return { readers, raw: { reads: by('raw').length, people: people(by('raw')) }, clean: { reads: by('clean').length, people: people(by('clean')) }, optIn: pct(people(by('clean')), readers) };
}

/** The privacy screens side by side: the screen an account saw is the `variant` of its answer, else the variant on the account. */
function privacySummary(users: readonly UserDoc[], events: Ev[]) {
  const { ans, skipped } = answers(events, 'm_privacy'), variantOf = new Map(users.map((u) => [u.uid, u.variant]));
  const seen = (e: Ev) => (VARIANTS as readonly string[]).includes(String(e.props.variant)) ? String(e.props.variant) : variantOf.get(e.uid);
  const skippedBy = events.filter((e) => e.type === 'm_privacy' && e.props.skipped === true && !ans.some((a) => a.uid === e.uid));
  const skippedUids = new Map(skippedBy.map((e) => [e.uid, seen(e)]));
  return {
    answered: ans.length, skipped,
    anon: anonSummary(events),
    byVariant: Object.fromEntries(VARIANTS.map((v) => {
      const mine = ans.filter((e) => seen(e) === v);
      return [v, { answered: mine.length, skipped: [...skippedUids.values()].filter((x) => x === v).length, understand: avg(mine, 'l_priv_understand'), trust: avg(mine, 'l_priv_trust'), see: avg(mine, 'l_priv_see') }];
    })),
  };
}

/**
 * What people marked after the AI results. Precision = right / (everything they marked); name precision also counts "right name, wrong price";
 * recall = (right + wrong price) / (those + the ones they say were missed). Only marked subscriptions count, so an unmarked one is in neither.
 */
function resultsSummary(events: Ev[]) {
  const { ans, skipped } = answers(events, 'm_results'), sum = (k: string) => prices(ans, k).reduce((s, v) => s + v, 0);
  const right = sum('right_count'), wrong = sum('wrong_count'), priceWrong = sum('price_wrong_count'), missed = sum('missed_count'), marked = right + wrong + priceWrong;
  const lastVerdict = new Map<string, Ev>();
  for (const e of events) if (e.type === 'sub_verdict' && typeof e.props.service === 'string') { const key = `${e.uid}\n${e.props.service}`, p = lastVerdict.get(key); if (!p || e.ts >= p.ts) lastVerdict.set(key, e); }
  const byService = new Map<string, { right: number; wrong: number; wrong_price: number }>();
  for (const e of lastVerdict.values()) {
    const name = String(e.props.service), v = e.props.verdict;
    if (v !== 'right' && v !== 'wrong' && v !== 'wrong_price') continue;
    const t = byService.get(name) ?? { right: 0, wrong: 0, wrong_price: 0 }; t[v]++; byService.set(name, t);
  }
  const problems = [...byService].filter(([, t]) => t.wrong + t.wrong_price > 0).sort((a, b) => b[1].wrong + b[1].wrong_price - (a[1].wrong + a[1].wrong_price) || a[0].localeCompare(b[0])).slice(0, 8).map(([service, t]) => ({ service, ...t }));
  return {
    answered: ans.length, skipped, found: sum('found_count'), marked, right, wrong, priceWrong, missed,
    precision: pct(right, marked), namePrecision: pct(right + priceWrong, marked), recall: pct(right + priceWrong, right + priceWrong + missed),
    keepList: avg(ans, 'l_keep_list'), missedNames: strs(ans, 'missed').slice(0, 20), problems,
    small: ans.length < 10 || marked < 30,   // too few people or marks to trust the percentages: the page says so
    byMode: Object.fromEntries((['raw', 'clean'] as const).map((m) => [m, resultsByMode(ans.filter((e) => modeOf(e) === m))])),
  };
}
/** Precision and recall of the AI results for one way of preparing the statement ('raw' or 'clean'): the question is whether the on-device removal changes what is found. */
function resultsByMode(ans: Ev[]) {
  const sum = (k: string) => prices(ans, k).reduce((s, v) => s + v, 0);
  const right = sum('right_count'), wrong = sum('wrong_count'), priceWrong = sum('price_wrong_count'), missed = sum('missed_count'), marked = right + wrong + priceWrong;
  return { answered: ans.length, marked, precision: pct(right, marked), recall: pct(right + priceWrong, right + priceWrong + missed) };
}

function cancelSummary(events: Ev[]) {
  const { ans, skipped } = answers(events, 'm_cancel');
  return {
    answered: ans.length, skipped, pref: oneOf(ans, 'cancel_pref'), worry: listOf(ans, 'cancel_worry'), important: avg(ans, 'l_cancel_important'), trust: avg(ans, 'l_agent_trust'),
    via: oneOf(ans, 'via'), outcome: oneOf(ans, 'outcome'),
  };
}

/** The price questions, by price group (the group is on the account). Bargain and too-expensive are medians: the answer is a range, not a number. */
function priceSummary(users: readonly UserDoc[], events: Ev[]) {
  const { ans, skipped } = answers(events, 'm_price'), armOf = new Map(users.map((u) => [u.uid, u.arm]));
  const block = (xs: Ev[]) => ({ answered: xs.length, planChoice: oneOf(xs, 'plan_choice'), bargain: avg(xs, 'price_bargain'), tooMuch: avg(xs, 'price_too_much') });
  return {
    skipped, ...block(ans), adsOk: oneOf(ans, 'ads_ok'), adFormat: listOf(ans, 'ad_format'), features: listOf(ans, 'premium_features'), decision: oneOf(ans, 'decision'),
    byArm: ARMS.map((arm: Arm) => ({ arm, priceChf: PRICE_CHF[arm], ...block(ans.filter((e) => (armOf.get(e.uid) ?? e.arm) === arm)) })),
  };
}

/** The final feedback. "Forced" = the answer says so (`forced: true`), else it came after FINAL_SURVEY_FORCE_FROM; everything else was filled in early. */
function finalSummary(events: Ev[], forceFromMs: number | null) {
  const { ans } = answers(events, 'm_final'), nps = prices(ans, 'nps');
  const forced = ans.filter((e) => typeof e.props.forced === 'boolean' ? e.props.forced : forceFromMs != null && e.ts >= forceFromMs).length;
  const prom = nps.filter((v) => v >= 9).length, det = nps.filter((v) => v <= 6).length;
  return {
    answered: ans.length, early: ans.length - forced, forced,
    nps: { promoters: prom, passives: nps.length - prom - det, detractors: det, score: nps.length ? Math.round(((prom - det) / nps.length) * 100) : null, ...withMean(nps) },
    pmf: { ...oneOf(ans, 'pmf'), veryDisappointed: pct(ans.filter((e) => e.props.pmf === 'very').length, strs(ans, 'pmf').length) },
    easy: avg(ans, 'l_easy'), understand: avg(ans, 'l_understand'), needs: avg(ans, 'l_needs'), again: avg(ans, 'l_again'),
    dataPref: oneOf(ans, 'data_pref'), followUp: ans.filter((e) => e.props.followup_ok === true).length, launch: ans.filter((e) => e.props.launch_ok === true).length,
    oneThing: strs(ans, 'open_one_thing').slice(0, 20), worry: strs(ans, 'open_worry').slice(0, 20),
  };
}

/** Everything the moments collected, as `moments` in GET /api/results. */
export function momentsSummary(users: readonly UserDoc[], events: Ev[], forceFromMs: number | null) {
  return { signup: signupSummary(events), privacy: privacySummary(users, events), results: resultsSummary(events), cancel: cancelSummary(events), price: priceSummary(users, events), final: finalSummary(events, forceFromMs) };
}

/**
 * Who may be e-mailed about Subzero: ticked "You may e-mail me about Subzero later" at sign-up, confirmed the address (Firebase's verification link),
 * and has not asked for deletion. Newest first. Accounts of the account-less test (Dec 2026) gave an address at the end of the questions (contactEmail):
 * listed as given, with the confirmed ones.
 */
const contactRows = (users: readonly UserDoc[], confirmed: boolean) => users.filter((u) => u.contactOk && (!!u.contactEmail || u.emailVerified === true) === confirmed && u.deletionRequestedAt == null)
  .map((u) => ({ email: u.contactEmail || u.email, at: u.contactAt ?? u.consentAt, confirmed })).sort((a, b) => b.at - a.at);
const contactList = (users: readonly UserDoc[]) => contactRows(users, true);
/** `unconfirmed`: opted in but never confirmed the address (all accounts from before the confirmation e-mail existed), without a deletion request; the team decides. */
const contactCounts = (users: readonly UserDoc[]) => {
  const optedIn = users.filter((u) => u.contactOk);
  return { optedIn: optedIn.length, unverified: optedIn.filter((u) => !u.contactEmail && u.emailVerified !== true).length, deletionRequested: optedIn.filter((u) => u.deletionRequestedAt != null).length, unconfirmed: contactRows(users, false).length };
};
/** How many tries (right or wrong code) one IP gets at GET /api/results per UTC day. Counted before the code is compared, so parallel tries cannot get past it. */
export const ADMIN_TRIES_PER_DAY = 50;
const ipOf = (r: Request) => (r.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || r.headers.get('x-real-ip') || 'local';
/**
 * What an IP is counted as: an IPv4 address as it is, an IPv6 address by its /64 prefix (one network gets a whole /64, so changing the last 64 bits
 * must not give a new daily count). An IPv4-mapped address (::ffff:a.b.c.d) counts as that IPv4 address.
 */
export function ipBucket(ip: string): string {
  const a = ip.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const mapped = /^(?:0{0,4}:){2,5}ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) return mapped[1]!;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (hex) { const hi = parseInt(hex[1]!, 16), lo = parseInt(hex[2]!, 16); return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`; }
  if (!a.includes(':') || !isIPv6(a)) return a;
  let groups: string[];
  if (a.includes('::')) {
    const [h, t] = a.split('::') as [string, string];
    const head = h ? h.split(':') : [], tail = t ? t.split(':') : [];
    groups = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  } else groups = a.split(':');
  return groups.slice(0, 4).map((g) => parseInt(g || '0', 16).toString(16)).join(':') + '::/64';
}
/**
 * The key of a daily count per IP (contact form, admin code): a hash of the IP, never the address itself. With IP_KEY_SECRET set it is an HMAC with that
 * secret, so the address cannot be found again by hashing every IPv4 address; without it, a plain SHA-256 (which can be reversed that way).
 */
const ipKey = (env: Env, use: 'contact' | 'admin', rawIp: string) => {
  const ip = ipBucket(rawIp);
  const secret = env.IP_KEY_SECRET;
  const h = secret ? createHmac('sha256', secret).update(use + ':' + ip) : createHash('sha256').update(`subzero-${use}:` + ip);
  return `${use}-ip-` + h.digest('hex').slice(0, 32);
};

/** The team's admin code: null when it is right, else the answer to send. Every try (right or wrong, with or without ?lists=1) counts against the same daily limit per IP. */
async function adminGate(request: Request, d: Deps): Promise<Response | null> {
  const code = d.env.ADMIN_CODE;
  if (!code) return json({ error: 'Not set up.' }, 503);
  if (!(await d.store.bumpLimit(ipKey(d.env, 'admin', ipOf(request)), new Date(d.now()).toISOString().slice(0, 10), ADMIN_TRIES_PER_DAY))) return json({ error: 'Too many tries from this network today. Try again tomorrow.' }, 429);
  if (!same(request.headers.get('x-admin-code') ?? '', code)) return json({ error: 'Wrong code.' }, 401);
  return null;
}

/**
 * GET /api/results (team only, `x-admin-code`): the numbers the experiment is about, per price group. Only numbers and summaries: no e-mail address, uid or free text
 * of a contact message (the contact counts are plain numbers). The lists with addresses are GET /api/results?lists=1 (handleResultsLists), which the page loads only when
 * the team asks for them. Same function file on purpose: the Vercel Hobby plan allows 12 functions and api/ is full (tests/api-functions.test.ts). Each IP gets ADMIN_TRIES_PER_DAY tries a day.
 */
export async function handleResults(request: Request, d: Deps): Promise<Response> {
  if (new URL(request.url).searchParams.get('lists') === '1') return handleResultsLists(request, d);
  const denied = await adminGate(request, d);
  if (denied) return denied;
  const [users, events] = await Promise.all([d.store.allUsers(), d.store.allEvents()]);
  const arms = ARMS.map((arm: Arm) => {
    const us = users.filter((u) => u.arm === arm), ids = new Set(us.map((u) => u.uid));
    const ev = events.filter((e) => ids.has(e.uid));
    // Reached checkout: Stripe gave a checkout page (recorded by /api/checkout). Paid (test): the webhook saw a paid checkout (checkout_completed);
    // it stays counted when the plan ends later (subscription_ended), which is counted on its own.
    const saw = distinct(ev, 'offer_shown'), clicked = distinct(ev, 'offer_clicked'), checkout = distinct(ev, 'checkout_started');
    const paid = distinct(ev, 'checkout_completed').size, ended = distinct(ev, 'subscription_ended').size;
    const reads = ev.filter((e) => e.type === 'statement_read');
    // The price questions (moment "price", event m_price): each account's latest answer, not the skips.
    const price = [...latestPerUser(ev, 'm_price').values()];
    return {
      arm, priceChf: PRICE_CHF[arm], accounts: us.length, sawOffer: saw.size,
      clickedOffer: pct(clicked.size, saw.size), reachedCheckout: pct(checkout.size, saw.size), paidTest: pct(paid, saw.size), planEnded: ended,
      usage: {
        readStatement: distinct(ev, 'statement_read').size, avgSubsFound: reads.length ? reads.reduce((s, e) => s + Number(e.props.subs ?? 0), 0) / reads.length : 0,
        addedManually: distinct(ev, 'subs_added_manual').size, agentStarted: distinct(ev, 'agent_started').size, agentConfirmed: distinct(ev, 'agent_confirmed').size, openedChecklist: distinct(ev, 'checklist_opened').size, markedCancelled: distinct(ev, 'marked_cancelled').size,
        adsStarted: ev.filter((e) => e.type === 'ad_started').length, adsFinished: ev.filter((e) => e.type === 'ad_finished').length,
      },
      survey: { answers: price.length, declined: price.filter((e) => e.props.decision !== 'paid' && e.props.decision !== 'paid_pending').length, bargain: median(prices(price, 'price_bargain')), tooExpensive: median(prices(price, 'price_too_much')), decision: oneOf(price, 'decision').counts },
    };
  });
  const sizes = arms.map((a) => a.accounts);
  return json({ accounts: users.length, contactable: contactList(users).length, contact: contactCounts(users), balanced: Math.max(...sizes) - Math.min(...sizes) <= 1, arms, guess: guessSummary(events), habits: habitsSummary(events), moments: momentsSummary(users, events, finalSurveyConfig(d.env).forceFromMs) });
}

/**
 * GET /api/results?lists=1 (team only, same `x-admin-code` and the same tries limit as the summaries, never cached): the lists that hold personal data. Who may be e-mailed
 * (opted in, address confirmed, no deletion request), the opted-in addresses not yet confirmed, deletion requests and every /contact message. The /results page asks for
 * it only when the team presses "Show contact list". ADMIN_CODE must be a long random secret (docs/HOSTED.md).
 */
export async function handleResultsLists(request: Request, d: Deps): Promise<Response> {
  const denied = await adminGate(request, d);
  if (denied) return denied;
  const [users, deletions, messages] = await Promise.all([d.store.allUsers(), d.store.allDeletionRequests(), d.store.allContactMessages()]);
  return json({ contact: { list: contactList(users), unconfirmed: contactRows(users, false) }, deletionRequests: [...deletions].sort((a, b) => b.at - a.at), contactMessages: [...messages].sort((a, b) => b.at - a.at) });
}

export const CONTACT_PER_DAY = 5, CONTACT_ALL_PER_DAY = 200, CONTACT_MAX_CHARS = 2000;
const EMAIL = /^[^\s@<>()]{1,64}@[^\s@<>()]{1,180}\.[^\s@<>()]{2,}$/;

/**
 * POST /api/contact: writing to the team. Nothing here deletes anything.
 *  - { kind: 'deletion' } (logged in): "Delete my data" records one request per account (deletionRequests/{uid}); the team deletes the account and its data by hand.
 *    A second call answers with the first request (`already: true`).
 *  - { kind: 'message', message, replyTo? } (login optional): a message from /contact (contactMessages). At most CONTACT_PER_DAY a day per IP, and per account when
 *    logged in, and CONTACT_ALL_PER_DAY a day for all senders without a login together. The message is linked to the account when the sender is logged in.
 */
export async function handleContact(request: Request, d: Deps): Promise<Response> {
  const b = await readJson(request, 8000);
  if (!b) return json({ error: 'Bad request.' }, 400);
  const who = request.headers.get('authorization') ? await authenticate(request, d.verify) : null;
  const now = d.now(), day = new Date(now).toISOString().slice(0, 10);
  if (b.kind === 'deletion') {
    if (!who) return json({ error: 'Please log in.' }, 401);
    const user = await d.store.getUser(who.uid);
    const r = await d.store.requestDeletion({ uid: who.uid, email: user?.email || who.email, at: now });
    return json({ ok: true, requestedAt: r.at, already: !r.created });
  }
  if (b.kind !== 'message') return json({ error: 'Bad request.' }, 400);
  const message = typeof b.message === 'string' ? b.message.trim() : '';
  if (!message) return json({ error: 'Write a message first.' }, 400);
  if (message.length > CONTACT_MAX_CHARS) return json({ error: `That message is too long (${CONTACT_MAX_CHARS} characters at most).` }, 400);
  const replyTo = typeof b.replyTo === 'string' ? b.replyTo.trim() : '';
  if (replyTo && (replyTo.length > 254 || !EMAIL.test(replyTo))) return json({ error: 'Enter a valid e-mail address, or leave it empty.' }, 400);
  const tooMany = () => json({ error: 'Too many messages today. Try again tomorrow.' }, 429);
  if (!(await d.store.bumpLimit(ipKey(d.env, 'contact', ipOf(request)), day, CONTACT_PER_DAY))) return tooMany();
  // Logged in: limited per account (and per IP). The shared daily pool is only for senders without a login, so they cannot use it up for account holders.
  if (who && !(await d.store.bumpLimit('contact-uid-' + who.uid, day, CONTACT_PER_DAY))) return tooMany();
  if (!who && !(await d.store.bumpLimit('contact-anon', day, CONTACT_ALL_PER_DAY))) return tooMany();
  await d.store.addContactMessage({ at: now, uid: who?.uid ?? null, accountEmail: who?.email || null, replyTo: replyTo || null, message });
  return json({ ok: true });
}

/**
 * /api/agent: the hosted cancel agent (same for free and ad-free accounts; docs/HOSTED.md). Without a browser key (Kernel or Browserbase) and an Anthropic key (d.agent null) it says so.
 * POST {action:'start', service, url} opens a cloud browser for the tester to log in; 'go' | 'step' | 'decision' (approve) | 'stop' with the run's id; GET ?id= reads it.
 * Every answer is the run's view (src/hosted/agent-run.ts). A run is only visible to the account that started it.
 */
export async function handleAgent(request: Request, d: Deps): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  const kit = d.agent;
  if (!kit) return json({ error: 'The cancel agent is not connected to this site yet. Use the checklist instead.', code: 'agent_unavailable' }, 503);
  const now = d.now();
  const own = async (id: unknown) => { const r = typeof id === 'string' && id ? await kit.runs.get(id) : null; return r && r.uid === who.uid ? r : null; };
  const notFound = () => json({ error: 'Not found.' }, 404);
  // When this request ended the run (finished, declined, stopped or failed), one agent_run event for the study: outcome, turns, minutes, model cost.
  // Keyed by the run's random id, so a rare double record (two requests ending it at once) still counts once in the sheet. Never fails the answer.
  const settle = async (before: AgentRun, out: RunView): Promise<Response> => {
    if (!END_STATES.has(before.status) && END_STATES.has(out.status)) {
      try {
        const [r, user] = await Promise.all([kit.runs.get(before.id), d.store.getUser(who.uid)]);
        const cost = r?.costUsd;
        if (user) {
          await d.store.addEvent({ uid: who.uid, arm: user.arm, type: 'agent_run', ts: d.now(), props: { run: before.id.slice(0, 40), status: out.status, service: before.service.slice(0, 80), turns_count: Math.min(200, Math.max(0, Math.round(r?.turns ?? before.turns ?? 0))), minutes: Math.round((d.now() - before.createdAt) / 6000) / 10, ...(typeof cost === 'number' && Number.isFinite(cost) ? { cost_usd: Math.round(cost * 1e4) / 1e4 } : {}) } });
          await copyToSheet(d, who.uid);
        }
      } catch { /* the run's answer still goes back */ }
    }
    return json(out);
  };
  if (request.method === 'GET') { const r = await own(new URL(request.url).searchParams.get('id')); return r ? settle(r, await expireIfOld(kit, r, now).catch(() => view(r))) : notFound(); }   // an overdue run is ended on read too
  const b = await readJson(request, 2000);
  if (!b) return json({ error: 'Bad request.' }, 400);
  if (b.action === 'start') {
    if (typeof b.service !== 'string' || (b.url != null && typeof b.url !== 'string')) return json({ error: 'Bad request.' }, 400);
    // A service cancelled by phone or in person has no cancel page on the web: the page does not offer the agent for it, and a run would only end on a web search.
    const how = lookupCancelPage(b.service)?.how;
    if (how === 'phone' || how === 'in-person') return json({ error: `${b.service.trim().slice(0, 60)} is cancelled ${how === 'phone' ? 'by phone' : 'in person'}, so the agent cannot do it. Use the checklist.`, code: 'agent_offline' }, 422);
    try { return json(await startRun(kit, who.uid, { service: b.service, url: typeof b.url === 'string' ? b.url : null }, now)); } catch (e) {
      if (e instanceof AgentLimitAll) return json({ error: 'The agent is at its daily limit for everyone today. Use the checklist, or try again tomorrow.', code: 'agent_limit_all' }, 429);
      if (e instanceof AgentLimit) return json({ error: `You have used the agent ${kit.perDay} times today. Use the checklist, or try again tomorrow.`, code: 'agent_limit' }, 429);
      if (e instanceof BrowserBusy) return json({ error: 'The agent browser is busy right now. Try again in a minute, or use the checklist.', code: 'agent_busy' }, 503);
      if (e instanceof Error && e.message === 'service') return json({ error: 'Bad request.' }, 400);
      return json({ error: 'The agent could not open a browser.', code: 'agent_error' }, 502);
    }
  }
  if (!['go', 'step', 'decision', 'stop'].includes(b.action as string)) return json({ error: 'Unknown action.' }, 400);
  if (b.action === 'decision' && typeof b.approve !== 'boolean') return json({ error: 'Bad request.' }, 400);
  let run = await own(b.id);
  if (!run) return notFound();
  try {
    if (b.action === 'go') return settle(run, await goRun(kit, run, now));
    if (b.action === 'decision') return settle(run, await decideRun(kit, run, b.approve as boolean, now));
    if (b.action === 'stop') return settle(run, await stopRun(kit, run, now));
    // step: one at a time per run (the page may call again while a step is still working); re-read after the lock so the step starts from the latest state.
    if (!(await kit.runs.claim(run.id, now, STEP_LOCK_MS))) return json(view(run));
    run = (await kit.runs.get(run.id)) ?? run;
    return settle(run, await stepRun(kit, run, now));
  } catch { return json({ error: 'The agent hit an error. Try again, or use the checklist.', code: 'agent_error' }, 502); }
}
