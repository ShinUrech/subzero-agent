/**
 * Statement audit = the subscription-audit skill behind an API.
 * A headless Claude (read-only: Read + Skill tools, no Bash, no browser) runs the skill's steps 1-2 on the uploaded CSV
 * and returns the recurring charges as JSON. Nothing here cancels anything.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { usageCost } from './pricing.js';
import type { Service } from './types.js';

export interface FoundSub {
  id: string; name: string; amount: number; cycle: 'month' | 'year'; lastCharge: string | null;
  cancelUrl: string | null; note: string | null;
  /** Set when Subzero has a guarded cancellation flow for this service. */
  service: Service | null;
}
export interface AuditResult { currency: string; subs: FoundSub[]; stats: { seconds: number; costUsd: number | null } }
export interface AuditConfig { bin: string; model: string; timeoutMs?: number }
/** Takes the path of the CSV, returns Claude's raw stdout (the CLI's JSON envelope). Injectable for tests. */
export type AuditRunner = (csvPath: string) => Promise<string>;

export const MAX_CSV_BYTES = 1_000_000;

const PROMPT = (csvPath: string) => `Use the subscription-audit skill, but ONLY its steps 1 and 2 (read the statement, find the recurring charges). Do not ask questions, do not build the HTML report, do not open a browser.
The bank statement is the CSV file at: ${csvPath}
For every recurring charge look up the service in the skill's references/common-services.md.
Reply with ONLY one JSON object, no other text, in this shape:
{"currency":"CHF","subscriptions":[{"name":"Spotify","amount":12.95,"cycle":"month","lastCharge":"2026-10-09","cancelUrl":"https://...or null","note":"one short sentence from the skill's guide, or null"}]}
"amount" is the price of ONE charge; "cycle" is "month" or "year".`;

export const claudeRunner = (cfg: AuditConfig): AuditRunner => (csvPath) => new Promise((resolve, reject) => {
  execFile(cfg.bin, [
    '-p', PROMPT(csvPath), '--model', cfg.model, '--tools', 'Read,Skill', '--allowedTools', 'Read', 'Skill',
    '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json',
  ], { timeout: cfg.timeoutMs ?? 180_000, maxBuffer: 8_000_000 }, (err, stdout) => (err && !stdout ? reject(err) : resolve(stdout)))
    .stdin?.end();
});

const SERVICE_NAMES: [RegExp, Service][] = [[/disney/i, 'disney'], [/spotify/i, 'spotify'], [/netflix/i, 'netflix'], [/github/i, 'github']];
const safeUrl = (u: unknown) => (typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u) ? u : null);
const text = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/** Claude's reply -> clean list. Tolerates a ```json fence; drops anything malformed rather than trusting it. */
export function parseAudit(stdout: string, seconds = 0): AuditResult {
  const env = JSON.parse(stdout) as { result?: string; is_error?: boolean; total_cost_usd?: number };
  if (env.is_error || typeof env.result !== 'string') throw new Error('The statement reader failed.');
  const m = env.result.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('The statement reader gave no list.');
  const j = JSON.parse(m[0]) as { currency?: unknown; subscriptions?: unknown };
  if (!Array.isArray(j.subscriptions)) throw new Error('The statement reader gave no list.');
  const subs: FoundSub[] = [];
  for (const raw of j.subscriptions as Record<string, unknown>[]) {
    const name = text(raw.name, 60), amount = Number(raw.amount);
    if (!name || !Number.isFinite(amount) || amount <= 0) continue;
    subs.push({
      id: `s${subs.length}`, name, amount: Math.round(amount * 100) / 100, cycle: raw.cycle === 'year' ? 'year' : 'month',
      lastCharge: text(raw.lastCharge, 10), cancelUrl: safeUrl(raw.cancelUrl), note: text(raw.note, 160),
      service: SERVICE_NAMES.find(([re]) => re.test(name))?.[1] ?? null,
    });
  }
  return { currency: text(j.currency, 3) ?? 'CHF', subs, stats: { seconds, costUsd: typeof env.total_cost_usd === 'number' ? env.total_cost_usd : null } };
}

/** Splits one CSV/TSV line, honouring "quoted, fields". */
function splitLine(line: string, sep: string): string[] {
  const out: string[] = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === sep && !q) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}
const quote = (v: string) => (/[",;\t\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

const DATE_RE = /date|datum|data\b|fecha|buchung|booking|valuta/i;
const TEXT_RE = /desc|text|texte|merchant|payee|beschreib|d[ée]tails?|libell|empf|verwendung|causale|motivo|concepto/i;
const DEBIT_RE = /debit|soll|belastung|d[ée]bit|addebit|ausgang/i;
const CREDIT_RE = /credit|haben|gutschrift|cr[ée]dit|accredit|eingang/i;
/** "Argent entrant/sortant" (Revolut FR), "Betrag", "Importo", "Montant", "Amount", "Valeur"... never balances (Solde, Saldo, Balance). */
const AMOUNT_RE = /amount|betrag|montant|importo|importe|valeur|value|summe|argent|entrant|sortant/i;
const BALANCE_RE = /solde|saldo|balance|kontostand/i;
/** Bank-side wording of transfers, standing orders and incoming money: people's names live here, subscriptions do not. */
const NOT_A_SUBSCRIPTION = /dauerauftrag|standing order|ordre permanent|virement|[uü]berweisung|bank transfer|payment to|zahlung an|gutschrift|salary|lohn\b|salaire|gehalt|e-?banking|twint (an|von|to|from)|paiement envoy|change en|retrait d.esp|bargeldbezug|geldautomat|cash withdrawal|atm withdrawal|recharge|vers le compte|top.?up/i;

/** "1'234.50", "1.234,50", "CHF -18.90", "(18.90)", "18.90-" -> number (NaN when it is not one). */
export function parseAmount(raw: string): number {
  let t = raw.trim().replace(/[−–]/g, '-');
  const neg = /^\(.*\)$/.test(t) || t.includes('-');
  t = t.replace(/[^0-9.,]/g, '');
  const lastDot = t.lastIndexOf('.'), lastCom = t.lastIndexOf(',');
  t = lastCom > lastDot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  const n = Number(t);
  return Number.isFinite(n) && t !== '' ? (neg ? -n : n) : NaN;
}

/** Removes IBANs, card digits, e-mail addresses, phone and reference numbers from a description. */
export function scrubDescription(d: string): string {
  return d
    .replace(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{1,4}){3,}\b/g, ' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' ')
    .replace(/[x*•]{2,}\s?\d{2,4}/gi, ' ')
    .replace(/\+?\d[\d ()/.-]{6,}\d/g, ' ')
    .replace(/\d{5,}/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
const merchantKey = (d: string) => d.toLowerCase().replace(/[0-9]+/g, ' ').replace(/[^\p{L}+ ]/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Data minimisation. Only three things leave this server: the date, a scrubbed description and the amount.
 *  1. columns: everything but date, description and amount is dropped (account numbers, balances, names, references);
 *  2. rows: only spending that repeats (same merchant at least twice) is kept; one-off payments, transfers, standing orders and
 *     incoming money (salary, refunds from people) are dropped, which also removes most personal names;
 *  3. text: IBANs, card digits, e-mails, phone and reference numbers are cut out of the descriptions that remain.
 * The header row is searched for in the whole file (banks put account summaries first and one table per currency); the first table
 * with transactions is used. Fails closed: if no such table is found, nothing is sent. Heuristic, not a guarantee: a monthly
 * payment to a named person (rent) would still leave in its description.
 */
/** One statement reduced to its spending rows: [date, scrubbed description, amount as written], plus how the file names and separates them. */
interface Spending { sep: string; header: [string, string, string]; rows: [string, string, string][] }

function spendingRows(csv: string): Spending {
  const lines = csv.replace(/\r/g, '').split('\n');
  const sepOf = (l: string) => [';', '\t', ','].map((c) => [c, l.split(c).length] as const).sort((x, y) => y[1] - x[1])[0]![0];
  const blank = (f: string[]) => f.every((c) => !c.trim());

  /** Where do the columns sit in this line, if it is a header row? */
  const headerAt = (l: string) => {
    const sep = sepOf(l), names = splitLine(l, sep);
    const iDate = names.findIndex((n) => DATE_RE.test(n));
    const iText = names.findIndex((n, i) => i !== iDate && TEXT_RE.test(n));
    const iDebit = names.findIndex((n, i) => i !== iDate && i !== iText && DEBIT_RE.test(n));
    const iCredit = names.findIndex((n, i) => i !== iDate && i !== iText && CREDIT_RE.test(n));
    const iAmount = names.findIndex((n, i) => i !== iDate && i !== iText && AMOUNT_RE.test(n) && !BALANCE_RE.test(n));
    const amountCols = iAmount >= 0 ? [iAmount] : [iDebit, iCredit].filter((i) => i >= 0);
    return iDate >= 0 && iText >= 0 && amountCols.length ? { sep, names, iDate, iText, iAmount, iDebit, amountCols } : null;
  };

  // Banks put summaries, account details and one table per currency in one file: use the first table that has transactions.
  let table: ReturnType<typeof headerAt> = null, rows: string[][] = [];
  for (let n = 0; n < lines.length && !rows.length; n++) {
    const h = lines[n]?.trim() ? headerAt(lines[n]!) : null;
    if (!h) continue;
    const body: string[][] = [];
    for (let m = n + 1; m < lines.length; m++) {
      const l = lines[m]!;
      const f = splitLine(l, h.sep);
      if (!l.trim() || blank(f) || /^-{3,}/.test(l.trim()) || /^total\b/i.test((f[0] ?? '').trim())) break;   // end of this table
      body.push(f);
    }
    if (body.length) { table = h; rows = body; }
  }
  if (!table) {
    throw new Error('Could not find a table with date, description and amount columns. Rename those headers (or delete the other columns) and try again. Nothing was sent.');
  }
  const { names, iDate, iText, iAmount, iDebit, amountCols } = table;

  // Which sign is spending? The more common one (purchases are the bulk of any statement; Apple Card shows them as positive).
  const signs = rows.map((f) => parseAmount(f[amountCols[0]!] ?? '')).filter((n) => Number.isFinite(n) && n !== 0);
  const spendingSign = signs.filter((n) => n < 0).length >= signs.length / 2 ? -1 : 1;
  const spending = rows.filter((f) => {
    if (!f[iText] || NOT_A_SUBSCRIPTION.test(f[iText]!)) return false;
    if (iAmount >= 0) { const n = parseAmount(f[iAmount] ?? ''); return Number.isFinite(n) && n !== 0 && Math.sign(n) === spendingSign; }
    const d = iDebit >= 0 ? parseAmount(f[iDebit] ?? '') : NaN;   // separate debit/credit columns: spending = a debit entry
    return Number.isFinite(d) && d !== 0;
  });
  const outAmount = amountCols[0]!;
  return {
    sep: table.sep, header: [names[iDate] ?? 'Date', names[iText] ?? 'Description', names[outAmount] ?? 'Amount'],
    rows: spending.map((f) => [f[iDate] ?? '', scrubDescription(f[iText]!), f[outAmount] ?? '']),
  };
}

/** Keeps only merchants that appear at least twice (a subscription repeats; a one-off payment does not). */
function recurring(rows: [string, string, string][]): [string, string, string][] {
  const seen = new Map<string, number>();
  for (const r of rows) { const k = merchantKey(r[1]); seen.set(k, (seen.get(k) ?? 0) + 1); }
  return rows.filter((r) => { const k = merchantKey(r[1]); return k !== '' && (seen.get(k) ?? 0) >= 2; });
}

export function minimizeCsv(csv: string): string {
  const s = spendingRows(csv);
  return [s.header.map(quote).join(s.sep), ...recurring(s.rows).map((r) => r.map(quote).join(s.sep))].join('\n');
}

export const MAX_STATEMENTS = 5;
/**
 * Several statements at once (other months, other accounts, other banks). Each file is stripped on its own, then the rows are merged
 * BEFORE the "repeats at least twice" test, so a charge that appears once in each of two files still counts as recurring.
 * A transaction present in two overlapping exports is counted once: per identical row we keep the largest count seen in any one file.
 * An unreadable file fails the whole request with its position ("File 2: ..."), so nothing is silently skipped.
 */
export function minimizeStatements(csvs: string[]): string {
  if (csvs.length === 1) return minimizeCsv(csvs[0]!);
  const merged = new Map<string, { row: [string, string, string]; n: number }>();
  csvs.forEach((csv, i) => {
    let s: Spending;
    try { s = spendingRows(csv); } catch (e) { throw new Error(`File ${i + 1}: ${e instanceof Error ? e.message : 'could not be read.'}`); }
    const inFile = new Map<string, { row: [string, string, string]; n: number }>();
    for (const r of s.rows) {
      const amount = parseAmount(r[2]);
      const key = `${r[0].trim()}|${r[1]}|${Number.isFinite(amount) ? amount : r[2].trim()}`;
      const have = inFile.get(key);
      if (have) have.n++; else inFile.set(key, { row: r, n: 1 });
    }
    for (const [key, v] of inFile) { const have = merged.get(key); if (!have || v.n > have.n) merged.set(key, v); }
  });
  const all: [string, string, string][] = [];
  for (const { row, n } of merged.values()) for (let k = 0; k < n; k++) all.push(row);
  return ['Date,Description,Amount', ...recurring(all).map((r) => r.map(quote).join(','))].join('\n');
}

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['currency', 'subscriptions'],
  properties: {
    currency: { type: 'string' },
    subscriptions: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['name', 'amount', 'cycle', 'lastCharge', 'cancelUrl', 'note'],
      properties: {
        name: { type: 'string' }, amount: { type: 'number' }, cycle: { type: 'string', enum: ['month', 'year'] },
        lastCharge: { type: ['string', 'null'] }, cancelUrl: { type: ['string', 'null'] }, note: { type: ['string', 'null'] },
      },
    } },
  },
} as const;

export interface ApiAuditConfig { model?: string; skillDir?: string; maxTokens?: number }

/** The skill's own files stay the source of truth: SKILL.md (steps) + references/common-services.md (cancel pages, warnings). */
export async function loadSkill(dir = process.env.SKILL_DIR ?? join(homedir(), '.claude', 'skills', 'subscription-audit')) {
  const [steps, services] = await Promise.all([readFile(join(dir, 'SKILL.md'), 'utf8'), readFile(join(dir, 'references', 'common-services.md'), 'utf8')]);
  return `You are the analysis engine of a subscription audit. Follow the skill below, but ONLY its steps 1 and 2: read the statement and find the recurring charges. Do not ask questions, do not build a report, do not cancel anything. Use the cancel-pages guide for each service's cancelUrl and note (null when the guide has no entry). "amount" is the price of ONE charge, "cycle" is month or year, "lastCharge" is an ISO date.\n\n<skill>\n${steps}\n</skill>\n\n<common-services>\n${services}\n</common-services>`;
}

/**
 * Hosted backend: the same job through the Messages API with an API key (no Claude Code needed). The skill text goes in a cached
 * system prompt and the reply is schema-constrained JSON. Returns the same envelope shape parseAudit already understands.
 */
export const apiRunner = (cfg: ApiAuditConfig = {}, client?: Pick<Anthropic, 'messages'>): AuditRunner => {
  const model = cfg.model ?? 'claude-sonnet-5-5';
  let system: Promise<string> | undefined;
  return async (csvPath) => {
    const sdk = client ?? new (await import('@anthropic-ai/sdk')).default();
    system ??= loadSkill(cfg.skillDir);
    const csv = minimizeCsv(await readFile(csvPath, 'utf8'));
    const res = await sdk.messages.create({
      model, max_tokens: cfg.maxTokens ?? 16000, thinking: { type: 'adaptive' },
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA as unknown as Record<string, unknown> } },
      system: [{ type: 'text', text: await system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: `Here is the bank statement (CSV):\n\n${csv}` }],
    });
    if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') return JSON.stringify({ is_error: true, result: res.stop_reason });
    const cost = usageCost(model, res.usage);
    const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    return JSON.stringify({ result: text, total_cost_usd: cost });
  };
};

export async function auditStatement(csv: string, run: AuditRunner): Promise<AuditResult> {
  if (Buffer.byteLength(csv) > MAX_CSV_BYTES) throw new Error('That file is too large (1 MB max).');
  if (csv.trim().split('\n').length < 2) throw new Error('That does not look like a bank statement.');
  const dir = await mkdtemp(join(tmpdir(), 'subzero-audit-'));
  try {
    const path = join(dir, 'statement.csv');
    const minimal = minimizeCsv(csv);   // only date, description, amount leave this server
    if (minimal.split('\n').length < 2) throw new Error('No recurring charges found in that file.');
    await writeFile(path, minimal, { mode: 0o600 });
    const t0 = Date.now();
    const out = await run(path);
    return parseAudit(out, Math.round((Date.now() - t0) / 1000));
  } finally {
    await rm(dir, { recursive: true, force: true });   // the statement never stays on disk
  }
}
