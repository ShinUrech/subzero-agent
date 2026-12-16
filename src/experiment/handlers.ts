/**
 * Endpoint logic for the hosted app. Each handler takes a Web `Request` and returns a `Response`, with its dependencies
 * (store, token check, fetch, clock, env) passed in, so it runs the same on Vercel and in tests. Request bodies are never logged.
 */
import { createHash, createHmac } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { COST_HEADER, handleAudit, type ModelCall } from '../hosted/audit-handler.js';
import type { Store, SubRow } from './store.js';
import { decideRun, expireIfOld, goRun, startRun, stepRun, stopRun, view, STEP_LOCK_MS } from '../hosted/agent-run.js';
import { lookupCancelPage } from '../hosted/cancel-pages.js';
import { AgentLimit, AgentLimitAll, type AgentKit } from '../hosted/agent-types.js';
import { BrowserBusy } from '../hosted/browserbase.js';
import { DEFAULT_LEAD, isGuest } from '../reminders.js';
import type { Mailer } from './reminders.js';

/** emailVerified: the token's `email_verified` claim (absent in tests that do not care). */
export type Verifier = (idToken: string) => Promise<{ uid: string; email: string; emailVerified?: boolean } | null>;
export interface Env { [k: string]: string | undefined }
/** mail: sends the renewal-reminder e-mails (src/experiment/reminders.ts); absent: Resend from RESEND_API_KEY + REMINDER_FROM; null: none (tests pass a fake, so no real e-mail is ever sent). */
/** defer: keeps work going after the response is sent (Vercel's waitUntil); without it the work is awaited before answering (tests, local). */
/** agent: the hosted cancel agent (a Kernel or Browserbase browser + Anthropic, built in deps.ts); null or absent when those keys are not set. */
export interface Deps { store: Store; verify: Verifier; now: () => number; env: Env; fetch: typeof fetch; defer?: (work: Promise<unknown>) => void; agent?: AgentKit | null; mail?: Mailer | null }

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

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
 * POST /api/session: the logged-in user's account. The first call creates it (consentAt, createdAt set here, on the server).
 * Returns `id` (the account id, a key for notes in the browser of a guest, who has no e-mail address), `email`, `guest` (true for an anonymous session without an e-mail address).
 * Account menu: `reminders` ({ enabled, daysBefore }: the renewal e-mails, off by default), `emailVerified` (from the login token, recorded on the account), `deletionRequestedAt` (ms, or null).
 */
export async function handleSession(request: Request, d: Deps): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  const user = await d.store.getOrCreateUser({ uid: who.uid, email: who.email, emailVerified: who.emailVerified === true, now: d.now() });
  // The verification link was clicked since the last visit (the claim changes with the next login token): kept on the account, it decides who is contactable.
  if (typeof who.emailVerified === 'boolean' && who.emailVerified !== (user.emailVerified === true)) { await d.store.setEmailVerified(who.uid, who.emailVerified); user.emailVerified = who.emailVerified; }
  return json({ id: who.uid, email: user.email, guest: isGuest(user.email), emailVerified: user.emailVerified === true, deletionRequestedAt: user.deletionRequestedAt ?? null,
    reminders: { enabled: user.reminders?.enabled === true, daysBefore: user.reminders?.daysBefore ?? DEFAULT_LEAD } });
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
  return json({ ok: true });
}

export const AUDITS_PER_DAY = 10;
/** POST /api/audit for logged-in users: at most 10 statements a day each, then the statement reader from before. */
export async function handleAuditAuthed(request: Request, d: Deps, call?: ModelCall | null): Promise<Response> {
  const who = await authenticate(request, d.verify);
  if (!who) return json({ error: 'Please log in.' }, 401);
  if (!(await d.store.bumpAudit(who.uid, new Date(d.now()).toISOString().slice(0, 10), AUDITS_PER_DAY))) return json({ error: `Daily limit reached (${AUDITS_PER_DAY} statements). Try again tomorrow.` }, 429);
  const res = await handleAudit(request, { ...d.env, ACCESS_CODE: undefined } as never, call);
  // the model's cost of this read comes in an internal header: never sent on to the page
  res.headers.delete(COST_HEADER);
  return res;
}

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
 * The key of a daily count per IP (contact form): a hash of the IP, never the address itself. With IP_KEY_SECRET set it is an HMAC with that
 * secret, so the address cannot be found again by hashing every IPv4 address; without it, a plain SHA-256 (which can be reversed that way).
 */
const ipKey = (env: Env, use: 'contact', rawIp: string) => {
  const ip = ipBucket(rawIp);
  const secret = env.IP_KEY_SECRET;
  const h = secret ? createHmac('sha256', secret).update(use + ':' + ip) : createHash('sha256').update(`subzero-${use}:` + ip);
  return `${use}-ip-` + h.digest('hex').slice(0, 32);
};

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
 * /api/agent: the hosted cancel agent (docs/HOSTED.md). Without a browser key (Kernel or Browserbase) and an Anthropic key (d.agent null) it says so.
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
  if (request.method === 'GET') { const r = await own(new URL(request.url).searchParams.get('id')); return r ? json(await expireIfOld(kit, r, now).catch(() => view(r))) : notFound(); }   // an overdue run is ended on read too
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
    if (b.action === 'go') return json(await goRun(kit, run, now));
    if (b.action === 'decision') return json(await decideRun(kit, run, b.approve as boolean, now));
    if (b.action === 'stop') return json(await stopRun(kit, run, now));
    // step: one at a time per run (the page may call again while a step is still working); re-read after the lock so the step starts from the latest state.
    if (!(await kit.runs.claim(run.id, now, STEP_LOCK_MS))) return json(view(run));
    run = (await kit.runs.get(run.id)) ?? run;
    return json(await stepRun(kit, run, now));
  } catch { return json({ error: 'The agent hit an error. Try again, or use the checklist.', code: 'agent_error' }, 502); }
}
