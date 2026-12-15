/**
 * POST /api/audit for the hosted site (Vercel). Same idea as the local statement reader (src/audit.ts), without Claude Code or any file:
 * strip the statement, ask a model, return the subscriptions. Cancels nothing.
 * Two kinds of body: statements as they are (`csv` / `csvs`, cut down here to the payments that repeat), or ONE statement already redacted on the
 * user's device (`statement`, public/redactor.js; the product's opt-in path), which is redacted once more here and goes to the model whole.
 * Backends (first configured wins): the Claude API (ANTHROPIC_API_KEY) or any OpenAI-compatible endpoint such as EPFL RCP AIaaS
 * (AI_BASE_URL + AI_MODEL + AI_API_KEY). The request body is never logged.
 */
import { timingSafeEqual } from 'node:crypto';
import { DirectionAmbiguousError, MAX_STATEMENTS, minimizeStatements, parseAudit, type FoundSub } from '../audit.js';
import { usageCost } from '../pricing.js';
import { lookupCancelPage } from './cancel-pages.js';
import { checkRedacted, MAX_STATEMENT, MIN_STATEMENT, residualBody, ResidualPiiError, STATEMENT_NOTE } from './redacted.js';

export interface HostedEnv {
  ANTHROPIC_API_KEY?: string | undefined; AUDIT_MODEL?: string | undefined;
  AI_BASE_URL?: string | undefined; AI_API_KEY?: string | undefined; AI_MODEL?: string | undefined;
  /** If set, every request must send it in the x-access-code header (the site is for a class, not the public). */
  ACCESS_CODE?: string | undefined;
}
export type ModelCall = (system: string, user: string) => Promise<{ text: string; costUsd: number | null }>;

const MAX_FILE = 1_000_000, MAX_TOTAL = 3_000_000, MAX_BODY = MAX_TOTAL + 200_000;   // per statement, all statements, whole request
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
/** The model's cost of a read, for the logged-in endpoint to record (src/experiment/handlers.ts handleAuditAuthed, which removes the header before answering). */
export const COST_HEADER = 'x-sz-cost-usd';
const withCost = (res: Response, costUsd: number | null) => { if (costUsd != null && Number.isFinite(costUsd)) res.headers.set(COST_HEADER, String(Math.round(costUsd * 1e6) / 1e6)); return res; };

export const SYSTEM = `You read a bank statement (CSV with a date, a description and an amount) and list the SUBSCRIPTIONS in it: the same service charged again and again, monthly or yearly, at about the same price (streaming, music, software, news, cloud storage, gyms, memberships, mobile plans).
Do NOT list shops, supermarkets, restaurants, cafes, public transport, fuel, cash withdrawals, currency exchanges, transfers or one-off purchases, even when they appear many times.
Use the well-known service name ("Netflix", not "NETFLIX.COM 800 123"). "amount" is the price of ONE charge as a positive number. "cycle" is "month" or "year". "lastCharge" is the date of the latest charge as YYYY-MM-DD, or null if unsure.
Reply with ONLY one JSON object and nothing else, in this shape:
{"currency":"CHF","subscriptions":[{"name":"Spotify","amount":12.95,"cycle":"month","lastCharge":"2026-10-09"}]}
If there are no subscriptions, return an empty list.`;

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['currency', 'subscriptions'],
  properties: { currency: { type: 'string' }, subscriptions: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['name', 'amount', 'cycle', 'lastCharge'],
    properties: { name: { type: 'string' }, amount: { type: 'number' }, cycle: { type: 'string', enum: ['month', 'year'] }, lastCharge: { type: ['string', 'null'] } },
  } } },
};

/** The model backends, by plain fetch (no SDK: smaller function, same on any host). */
export function defaultCall(env: HostedEnv): ModelCall | null {
  if (env.ANTHROPIC_API_KEY) {
    const model = env.AUDIT_MODEL || 'claude-sonnet-5-5';
    return async (system, user) => {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: AbortSignal.timeout(55_000),
        headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model, max_tokens: 4000, system, messages: [{ role: 'user', content: user }], output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } } }),
      });
      if (!r.ok) throw new Error(`model ${r.status}`);
      const j = await r.json() as { content?: { type: string; text?: string }[]; usage?: { input_tokens: number; output_tokens: number }; stop_reason?: string };
      if (j.stop_reason === 'refusal' || j.stop_reason === 'max_tokens') throw new Error(j.stop_reason);
      return { text: (j.content ?? []).flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])).join(''), costUsd: j.usage ? usageCost(model, j.usage) : null };
    };
  }
  if (env.AI_BASE_URL && env.AI_MODEL) {
    return async (system, user) => {
      const r = await fetch(`${env.AI_BASE_URL!.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(55_000),
        headers: { 'content-type': 'application/json', ...(env.AI_API_KEY ? { authorization: `Bearer ${env.AI_API_KEY}` } : {}) },
        body: JSON.stringify({ model: env.AI_MODEL, temperature: 0, max_tokens: 3000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
      });
      if (!r.ok) throw new Error(`model ${r.status}`);
      const j = await r.json() as { choices?: { message?: { content?: string } }[] };
      return { text: j.choices?.[0]?.message?.content ?? '', costUsd: null };
    };
  }
  return null;
}

/** Links come from our own data, never from the model. */
const withLinks = (subs: FoundSub[]) => subs.map((s) => { const page = lookupCancelPage(s.name); return { ...s, cancelUrl: page?.url ?? null, how: page?.how ?? null, hint: page?.hint ?? null, service: null }; });

const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function handleAudit(request: Request, env: HostedEnv, call: ModelCall | null = defaultCall(env)): Promise<Response> {
  if (env.ACCESS_CODE && !same(request.headers.get('x-access-code') ?? '', env.ACCESS_CODE)) return json({ error: 'Wrong or missing access code.' }, 401);
  if (!call) return json({ error: 'Statement reading is not set up on this site.' }, 503);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return json({ error: 'Those files are too large (3 MB in total at most).' }, 413);
  // One statement as `csv`, or several as `csvs` (other months, accounts or banks).
  // Optional `spending` ('negative' | 'positive'): the user's answer when a file did not say which sign is money out.
  let csvs: string[] = [], spending: 'negative' | 'positive' | undefined;
  try {
    const b = await request.json() as { csv?: unknown; csvs?: unknown; spending?: unknown; statement?: unknown };
    if (b.statement !== undefined) return b.csv !== undefined || b.csvs !== undefined || b.spending !== undefined ? json({ error: 'Bad request.' }, 400) : readRedacted(b.statement, call);
    if (b.spending != null) { if (b.spending !== 'negative' && b.spending !== 'positive') return json({ error: 'Bad request.' }, 400); spending = b.spending; }
    if (Array.isArray(b.csvs)) { if (!b.csvs.every((c) => typeof c === 'string' && c.trim())) return json({ error: 'Bad request.' }, 400); csvs = b.csvs as string[]; }
    else if (typeof b.csv === 'string' && b.csv) csvs = [b.csv];
  } catch { return json({ error: 'Bad request.' }, 400); }
  if (!csvs.length) return json({ error: 'No file received.' }, 400);
  if (csvs.length > MAX_STATEMENTS) return json({ error: `Too many files (${MAX_STATEMENTS} at most).` }, 413);
  const sizes = csvs.map((c) => Buffer.byteLength(c));
  const big = sizes.findIndex((n) => n > MAX_FILE);
  if (big >= 0) return json({ error: csvs.length > 1 ? `File ${big + 1} is too large (1 MB max).` : 'That file is too large (1 MB max).', file: big + 1 }, 413);
  if (sizes.reduce((a, n) => a + n, 0) > MAX_TOTAL) return json({ error: 'Those files are too large (3 MB in total at most).' }, 413);

  let minimal: string;
  try { minimal = minimizeStatements(csvs, spending ? { spending } : {}); } catch (e) {
    if (e instanceof DirectionAmbiguousError) return json({ error: e.message, code: e.code, ...(e.file !== undefined ? { file: e.file } : {}) }, 422);
    const msg = e instanceof Error ? e.message : 'Could not read that file.';
    const m = /^File (\d+): /.exec(msg);
    return json({ error: msg, ...(m ? { file: Number(m[1]) } : {}) }, 400);
  }
  if (minimal.split('\n').length < 2) return json({ error: 'No recurring charges found in that file.' }, 422);

  const t0 = Date.now();
  try {
    const { text, costUsd } = await call(SYSTEM, csvs.length > 1
      ? `Here are ${csvs.length} bank statements of the same person, merged into one CSV (they can be other months, accounts or banks, so date and amount formats may differ between rows). List each subscription once.\n\n${minimal}`
      : `Here is the bank statement (CSV):\n\n${minimal}`);
    const parsed = parseAudit(JSON.stringify({ result: text, total_cost_usd: costUsd }), Math.round((Date.now() - t0) / 1000));
    return withCost(json({ currency: parsed.currency, subs: withLinks(parsed.subs), stats: { seconds: parsed.stats.seconds, files: csvs.length } }), costUsd);
  } catch {
    return json({ error: 'Could not read the statement. Try again in a moment.' }, 502);
  }
}

/** Statements of several files joined on the device are marked "=== statement 1 of 3 ===" (public/privacy.js readStatements). */
const filesIn = (text: string) => Math.min(MAX_STATEMENTS, Math.max(1, Number(/^=== statement \d+ of (\d+) ===$/m.exec(text)?.[1] ?? 1)));

/** The opt-in path: one statement redacted on the device. Redacted again here (without the typed name, which never leaves the device), then sent whole to the model, like the pilot's detect. */
async function readRedacted(statement: unknown, call: ModelCall): Promise<Response> {
  if (typeof statement !== 'string') return json({ error: 'Bad request.' }, 400);
  if (statement.length > MAX_STATEMENT) return json({ error: 'That statement is too long (150,000 characters at most). Use a shorter period or fewer files.' }, 413);
  if (statement.trim().length < MIN_STATEMENT) return json({ error: 'There is too little text in that statement to read.' }, 400);
  let text: string | null;
  try { text = await checkRedacted(statement); }
  catch (e) { if (e instanceof ResidualPiiError) return json(residualBody(e), 422); throw e; }   // the final check: something personal is still in it; kinds and lines only, nothing is logged
  if (text == null) return json({ error: 'Bad request.' }, 400);
  const files = filesIn(text), t0 = Date.now();
  try {
    const { text: reply, costUsd } = await call(SYSTEM, `${STATEMENT_NOTE}\n\n${text}`);
    const parsed = parseAudit(JSON.stringify({ result: reply, total_cost_usd: costUsd }), Math.round((Date.now() - t0) / 1000));
    return withCost(json({ currency: parsed.currency, subs: withLinks(parsed.subs), stats: { seconds: parsed.stats.seconds, files } }), costUsd);
  } catch {
    return json({ error: 'Could not read the statement. Try again in a moment.' }, 502);
  }
}
