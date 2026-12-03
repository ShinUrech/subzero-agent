/**
 * Endpoint logic for the hosted experiment. Each handler takes a Web `Request` and returns a `Response`, with its dependencies
 * (store, token check, fetch, clock, env) passed in, so it runs the same on Vercel and in tests. Request bodies are never logged.
 */
import { timingSafeEqual } from 'node:crypto';
import { handleAudit, type ModelCall } from '../hosted/audit-handler.js';
import { ARMS, PRICE_CHF, type Arm } from './plans.js';
import { wilson } from './stats.js';
import { verifyStripeSignature } from './stripe.js';
import type { EventProps, Store, SubRow } from './store.js';

export type Verifier = (idToken: string) => Promise<{ uid: string; email: string } | null>;
export interface Env { [k: string]: string | undefined }
export interface Deps { store: Store; verify: Verifier; now: () => number; env: Env; fetch: typeof fetch }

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

/** POST /api/session: the logged-in user's price group and ad-free state. The first call creates the account and assigns the group. */
export async function handleSession(request: Request, d: Deps): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  const body = await readJson(request, 2000);
  const user = await d.store.getOrCreateUser({ uid: who.uid, email: who.email, contactOk: body?.contactOk === true, now: d.now() });
  return json({ email: user.email, arm: user.arm, priceChf: PRICE_CHF[user.arm], adFree: user.adFree });
}

const EVENT_TYPES = new Set(['ad_started', 'ad_finished', 'offer_shown', 'offer_clicked', 'survey', 'checkout_started', 'subs_added_manual', 'cancel_confirm_opened', 'checklist_opened', 'marked_cancelled', 'checkout_cancelled', 'agent_started', 'agent_confirmed', 'agent_declined', 'guess', 'guess_result', 'habits', 'logout', 'client_error']);
const cleanProps = (p: unknown): EventProps | null => {
  if (p == null) return {};
  if (typeof p !== 'object' || Array.isArray(p)) return null;
  const out: EventProps = {};
  const entries = Object.entries(p as Record<string, unknown>);
  if (entries.length > 12) return null;
  for (const [k, v] of entries) {
    if (!/^[a-z_]{1,32}$/.test(k)) return null;
    if (typeof v === 'string') out[k] = v.slice(0, k === 'comment' ? 280 : 80);   // one free-text answer is allowed to be longer
    else if (typeof v === 'number' && Number.isFinite(v)) {   // price answers: 0 to 1000 CHF, counts: whole numbers 0 to 200, otherwise ignored
      if (k.endsWith('_chf')) { if (v >= 0 && v <= 1000) out[k] = v; } else if (k.endsWith('_count')) { if (Number.isInteger(v) && v >= 0 && v <= 200) out[k] = v; } else out[k] = v;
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
  return json({ ok: true });
}

const HOW = new Set(['online', 'phone', 'in-person', 'varies']);
/** Keeps only what we agreed to store: subscription names, prices, cycle. Everything is clipped and type-checked. */
export function cleanSubs(raw: unknown): SubRow[] | null {
  if (!Array.isArray(raw) || raw.length > 100) return null;
  const out: SubRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r.name !== 'string' || !r.name.trim()) return null;
    const amount = Number(r.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000) return null;
    const url = typeof r.cancelUrl === 'string' && /^https:\/\/\S{1,300}$/.test(r.cancelUrl) ? r.cancelUrl : null;
    out.push({
      name: r.name.trim().slice(0, 60), amount: Math.round(amount * 100) / 100, cycle: r.cycle === 'year' ? 'year' : 'month',
      lastCharge: typeof r.lastCharge === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.lastCharge) ? r.lastCharge : null,
      manual: r.manual === true, cancelled: r.cancelled === true,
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
  return json({ ok: true });
}

export const AUDITS_PER_DAY = 10;
/** POST /api/audit for logged-in users: at most 10 statements a day each, then the statement reader from before. */
export async function handleAuditAuthed(request: Request, d: Deps, call?: ModelCall | null): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  if (!(await d.store.bumpAudit(who.uid, new Date(d.now()).toISOString().slice(0, 10), AUDITS_PER_DAY))) return json({ error: `Daily limit reached (${AUDITS_PER_DAY} statements). Try again tomorrow.` }, 429);
  const res = await handleAudit(request, { ...d.env, ACCESS_CODE: undefined } as never, call);
  if (res.ok) {
    try {
      const out = await res.clone().json() as { subs?: unknown[]; stats?: { seconds?: number; files?: number } };
      const user = await d.store.getUser(who.uid);
      if (user) await d.store.addEvent({ uid: who.uid, arm: user.arm, type: 'statement_read', ts: d.now(), props: { subs: out.subs?.length ?? 0, seconds: out.stats?.seconds ?? 0, files: out.stats?.files ?? 1 } });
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
    mode: 'subscription', 'line_items[0][price]': price, 'line_items[0][quantity]': '1', client_reference_id: who.uid, customer_email: user.email,
    success_url: `${origin}/?checkout=success`, cancel_url: `${origin}/?checkout=cancel`, 'metadata[uid]': who.uid, 'metadata[arm]': user.arm,
    // Shown on Stripe's page itself, so our offer can lead straight to checkout like the real product would.
    'custom_text[submit][message]': 'Class experiment: nothing is charged. Pay with the test card 4242 4242 4242 4242, any future date, any 3 digits.',
  });
  const r = await d.fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  if (!r.ok) return json({ error: 'Could not start the checkout.' }, 502);
  const s = await r.json() as { url?: string };
  return s.url ? json({ url: s.url }) : json({ error: 'Could not start the checkout.' }, 502);
}

/** POST /api/stripe-webhook: a paid checkout turns ads off for that account. Needs the exact raw body for the signature. */
export async function handleWebhook(request: Request, d: Deps): Promise<Response> {
  const secret = d.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return json({ error: 'Not set up.' }, 503);
  const raw = await request.text();
  if (!verifyStripeSignature(raw, request.headers.get('stripe-signature'), secret, Math.floor(d.now() / 1000))) return json({ error: 'Bad signature.' }, 400);
  let ev: { type?: string; data?: { object?: { client_reference_id?: string; payment_status?: string } } };
  try { ev = JSON.parse(raw); } catch { return json({ error: 'Bad body.' }, 400); }
  if (ev.type === 'checkout.session.completed') {
    const s = ev.data?.object, uid = s?.client_reference_id;
    if (uid && (s?.payment_status === 'paid' || s?.payment_status === 'no_payment_required')) {
      const user = await d.store.getUser(uid);
      if (user) { await d.store.setAdFree(uid, true); await d.store.addEvent({ uid, arm: user.arm, type: 'checkout_completed', ts: d.now(), props: {} }); }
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

/** GET /api/results (team only, `x-admin-code`): the numbers the experiment is about, per price group. */
export async function handleResults(request: Request, d: Deps): Promise<Response> {
  const code = d.env.ADMIN_CODE;
  if (!code) return json({ error: 'Not set up.' }, 503);
  if (!same(request.headers.get('x-admin-code') ?? '', code)) return json({ error: 'Wrong code.' }, 401);
  const [users, events] = await Promise.all([d.store.allUsers(), d.store.allEvents()]);
  const arms = ARMS.map((arm: Arm) => {
    const us = users.filter((u) => u.arm === arm), ids = new Set(us.map((u) => u.uid));
    const ev = events.filter((e) => ids.has(e.uid));
    const saw = distinct(ev, 'offer_shown'), clicked = distinct(ev, 'offer_clicked'), checkout = distinct(ev, 'checkout_started');
    const paid = us.filter((u) => u.adFree).length;
    const reads = ev.filter((e) => e.type === 'statement_read');
    const survey = ev.filter((e) => e.type === 'survey');
    const tally = (key: string) => survey.reduce<Record<string, number>>((acc, e) => { const v = String(e.props[key] ?? 'skipped'); acc[v] = (acc[v] ?? 0) + 1; return acc; }, {});
    return {
      arm, priceChf: PRICE_CHF[arm], accounts: us.length, sawOffer: saw.size,
      clickedOffer: pct(clicked.size, saw.size), reachedCheckout: pct(checkout.size, saw.size), paidTest: pct(paid, saw.size),
      usage: {
        readStatement: distinct(ev, 'statement_read').size, avgSubsFound: reads.length ? reads.reduce((s, e) => s + Number(e.props.subs ?? 0), 0) / reads.length : 0,
        addedManually: distinct(ev, 'subs_added_manual').size, agentStarted: distinct(ev, 'agent_started').size, agentConfirmed: distinct(ev, 'agent_confirmed').size, openedChecklist: distinct(ev, 'checklist_opened').size, markedCancelled: distinct(ev, 'marked_cancelled').size,
        adsStarted: ev.filter((e) => e.type === 'ad_started').length, adsFinished: ev.filter((e) => e.type === 'ad_finished').length,
      },
      survey: { answers: survey.filter((e) => e.props.skipped !== true).length, declined: survey.filter((e) => e.props.paid === false && e.props.skipped !== true).length, bargain: median(prices(survey, 'bargain_chf')), tooExpensive: median(prices(survey, 'too_expensive_chf')), reason: tally('reason'), comments: survey.map((e) => e.props.comment).filter((c): c is string => typeof c === 'string' && c.trim() !== '') },
    };
  });
  const sizes = arms.map((a) => a.accounts);
  return json({ accounts: users.length, contactable: users.filter((u) => u.contactOk).length, balanced: Math.max(...sizes) - Math.min(...sizes) <= 1, arms, guess: guessSummary(events), habits: habitsSummary(events) });
}

/** /api/agent: the cancel agent (same for free and ad-free accounts). A browser agent needs a worker with Chrome; none is connected to the hosted site yet, so say so. */
export async function handleAgent(request: Request, d: Deps): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  return json({ error: 'The cancel agent is not connected to this site yet. Use the checklist instead.', code: 'agent_unavailable' }, 503);
}
