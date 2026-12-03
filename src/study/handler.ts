/**
 * /api/study: the pilot test and the questionnaire, open to anyone with the link (no account, no code).
 *  GET                                  -> { ai, sheet }  what is switched on
 *  POST { action:'save', id, record }   -> stores one participant's answers so far (upsert by id; the browser saves after every step)
 *  POST { action:'detect', id, statement } -> names the subscriptions in a statement ALREADY REDACTED on the device (public/redactor.js:
 *                                          the holder's name, address, IBAN, account/card numbers ... replaced by tags), with the AI
 *                                          model if one is set up. The server runs the same redactor over it again before it goes on.
 *  POST { action:'detect', id, csv }    -> the same for the older anonymized list (Date,Description,Amount,Currency)
 * Storage: a Google Sheet through an Apps Script web app (SHEETS_WEBHOOK_URL + SHEETS_SECRET), else a local JSONL file (development).
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseAudit, scrubDescription } from '../audit.js';
import { defaultCall, SYSTEM, type HostedEnv, type ModelCall } from '../hosted/audit-handler.js';
import { lookupCancelPage } from '../hosted/cancel-pages.js';
import { cleanRecord, COLUMN_NOTES, COLUMNS } from './fields.js';

export interface StudyStore { kind: 'sheet' | 'file'; upsert(id: string, record: Record<string, unknown>): Promise<void> }
export interface StudyDeps { store: StudyStore | null; call: ModelCall | null; now?: () => Date; limits?: { savesPerIpHour: number; detectsPerIpHour: number; detectsPerDay: number } }
export interface StudyEnv extends HostedEnv { SHEETS_WEBHOOK_URL?: string | undefined; SHEETS_SECRET?: string | undefined; STUDY_FILE?: string | undefined; STUDY_AI?: string | undefined; VERCEL?: string | undefined }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Google Sheets through an Apps Script web app (scripts/google-sheets/Code.gs). The secret keeps strangers from writing to the sheet directly. */
export function sheetStore(url: string, secret: string, doFetch: typeof fetch = fetch): StudyStore {
  return {
    kind: 'sheet',
    async upsert(id, record) {
      const r = await doFetch(url, { method: 'POST', redirect: 'follow', signal: AbortSignal.timeout(20_000), headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ secret, sheet: 'responses', columns: COLUMNS, notes: COLUMN_NOTES, id, record }) });
      const text = await r.text();
      if (!r.ok || !/"ok"\s*:\s*true/.test(text)) throw new Error('sheet ' + r.status + ' ' + text.slice(0, 120));
    },
  };
}
/** Local development: one JSON line per save; the newest line per id wins (scripts/study-report.mjs merges them). */
export function fileStore(path: string): StudyStore {
  return {
    kind: 'file',
    async upsert(id, record) { await mkdir(dirname(path), { recursive: true }); await appendFile(path, JSON.stringify({ id, ...record }) + '\n', { mode: 0o600 }); },
  };
}
export async function readFileStore(path: string): Promise<Record<string, unknown>[]> {
  const rows = new Map<string, Record<string, unknown>>();
  const text = await readFile(path, 'utf8').catch(() => '');
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { const r = JSON.parse(line) as Record<string, unknown>; rows.set(String(r.id), { ...(rows.get(String(r.id)) ?? {}), ...r }); } catch { /* skip a broken line */ } }
  return [...rows.values()];
}

export function studyDepsFromEnv(env: StudyEnv): StudyDeps {
  const store = env.SHEETS_WEBHOOK_URL && env.SHEETS_SECRET ? sheetStore(env.SHEETS_WEBHOOK_URL, env.SHEETS_SECRET)
    : !env.VERCEL ? fileStore(env.STUDY_FILE ?? 'data/study/responses.jsonl') : null;   // on Vercel without a sheet: refuse rather than lose answers
  return { store, call: env.STUDY_AI === 'off' ? null : defaultCall(env) };
}

// Best-effort limits per server instance (Vercel may run several; the model key should also have a spend cap).
const hits = new Map<string, number[]>();
function allow(key: string, max: number, windowMs: number, now: number) {
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) { hits.set(key, list); return false; }
  list.push(now); hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < 86_400_000)) hits.delete(k);
  return true;
}
const ipOf = (r: Request) => (r.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || r.headers.get('x-real-ip') || 'local';

/** Only the anonymizer's own format is accepted: 4 columns, a header we know, few rows. A raw statement is refused, never sent on. */
export function checkAnonymized(csv: unknown): string | null {
  if (typeof csv !== 'string' || csv.length > 60_000) return null;
  const lines = csv.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (lines[0] !== 'Date,Description,Amount,Currency' || lines.length < 2 || lines.length > 600) return null;
  const out = [lines[0]];
  for (const l of lines.slice(1)) {
    const m = /^(\d{4}-\d{2}-\d{2}),("(?:[^"]|"")*"|[^,]*),(-?\d+\.\d{2}),([A-Z]{0,3})$/.exec(l);
    if (!m) return null;
    const desc = m[2]!.replace(/^"|"$/g, '').replace(/""/g, '"');
    const clean = scrubDescription(desc).slice(0, 60).replace(/[",]/g, ' ');   // a second pass on the server, in case
    out.push([m[1], clean, m[3], m[4]].join(','));
  }
  return out.join('\n');
}

type Redactor = { redact(i: { text: string }): { text: string } };
let redactor: Redactor | null = null;
/**
 * A statement redacted on the device: the redactor runs over it once more here (patterns with check digits, labels, the address
 * block), in case the browser missed something or was bypassed. Too short, too long or not text: refused.
 */
export async function checkRedacted(statement: unknown): Promise<string | null> {
  if (typeof statement !== 'string' || statement.trim().length < 20 || statement.length > 150_000) return null;
  if (!redactor) {
    // @ts-expect-error plain browser script without types: it sets globalThis.SZRedact
    await import('../../public/redactor.js');
    redactor = (globalThis as unknown as { SZRedact: Redactor }).SZRedact;
  }
  return redactor.redact({ text: statement.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ') }).text;
}
const STATEMENT_NOTE = 'Here is the bank statement. On the user\'s device the account holder\'s personal data was replaced by tags such as [NAME], [ADDRESS], [IBAN], [ACCOUNT NO], [CARD NO]; ignore the tags. Rows and columns are otherwise as the bank wrote them (PDF pages as lines, cells separated by " | ").';

export async function handleStudy(request: Request, deps: StudyDeps): Promise<Response> {
  const now = (deps.now ?? (() => new Date()))();
  const lim = deps.limits ?? { savesPerIpHour: 400, detectsPerIpHour: 8, detectsPerDay: 400 };
  if (request.method === 'GET') return json({ ai: !!deps.call, sheet: deps.store?.kind === 'sheet', store: !!deps.store });
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (Number(request.headers.get('content-length') ?? 0) > 80_000) return json({ error: 'Too large.' }, 413);
  let body: { action?: unknown; id?: unknown; record?: unknown; csv?: unknown; statement?: unknown };
  try { body = await request.json() as typeof body; } catch { return json({ error: 'Bad request.' }, 400); }
  const id = typeof body.id === 'string' && /^[a-z0-9-]{8,40}$/.test(body.id) ? body.id : null;
  if (!id) return json({ error: 'Bad request.' }, 400);
  const ip = ipOf(request);

  if (body.action === 'save') {
    if (!deps.store) return json({ error: 'Answers cannot be saved yet: the study sheet is not set up.' }, 503);
    if (!allow('s:' + ip, lim.savesPerIpHour, 3_600_000, now.getTime())) return json({ error: 'Too many saves, slow down.' }, 429);
    const record = cleanRecord(body.record);
    try { await deps.store.upsert(id, { ...record, updated_at: now.toISOString() }); }
    catch (e) { console.error('study save failed', e instanceof Error ? e.message : e); return json({ error: 'Could not save. Your answers stay in this browser; we will try again.' }, 502); }
    return json({ ok: true });
  }

  if (body.action === 'detect') {
    if (!deps.call) return json({ error: 'AI naming is not set up.' }, 503);
    const statement = body.statement != null ? await checkRedacted(body.statement) : null;
    const csv = statement == null ? checkAnonymized(body.csv) : null;
    if (!statement && !csv) return json({ error: body.statement != null ? 'The statement is empty or too long.' : 'Only the anonymized list is accepted.' }, 400);
    if (!allow('d:' + ip, lim.detectsPerIpHour, 3_600_000, now.getTime()) || !allow('d:all:' + now.toISOString().slice(0, 10), lim.detectsPerDay, 86_400_000, now.getTime())) return json({ error: 'Too many requests.' }, 429);
    const t0 = Date.now();
    try {
      const { text, costUsd } = await deps.call(SYSTEM, statement ? `${STATEMENT_NOTE}\n\n${statement}` : `Here is the bank statement (CSV, already reduced to payments that repeat):\n\n${csv}`);
      const parsed = parseAudit(JSON.stringify({ result: text, total_cost_usd: costUsd }), Math.round((Date.now() - t0) / 1000));
      const subs = parsed.subs.map((s) => { const p = lookupCancelPage(s.name); return { name: s.name, amount: s.amount, cycle: s.cycle, lastCharge: s.lastCharge, known: !!p, cancelUrl: p?.url ?? null, how: p?.how ?? null, hint: p?.hint ?? null }; });
      return json({ engine: 'ai', currency: parsed.currency, subs, seconds: parsed.stats.seconds });
    } catch { return json({ error: 'The AI could not name the subscriptions.' }, 502); }
  }
  return json({ error: 'Bad request.' }, 400);
}
