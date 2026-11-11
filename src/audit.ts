/**
 * Statement audit = the just-fucking-cancel skill behind an API.
 * A headless Claude (read-only: Read + Skill tools, no Bash, no browser) runs the skill's steps 1-2 on the uploaded CSV
 * and returns the recurring charges as JSON. Nothing here cancels anything.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const PROMPT = (csvPath: string) => `Use the just-fucking-cancel skill, but ONLY its steps 1 and 2 (read the statement, find the recurring charges). Do not ask questions, do not build the HTML report, do not open a browser.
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

export async function auditStatement(csv: string, run: AuditRunner): Promise<AuditResult> {
  if (Buffer.byteLength(csv) > MAX_CSV_BYTES) throw new Error('That file is too large (1 MB max).');
  if (csv.trim().split('\n').length < 2) throw new Error('That does not look like a bank statement.');
  const dir = await mkdtemp(join(tmpdir(), 'subzero-audit-'));
  try {
    const path = join(dir, 'statement.csv');
    await writeFile(path, csv, { mode: 0o600 });
    const t0 = Date.now();
    const out = await run(path);
    return parseAudit(out, Math.round((Date.now() - t0) / 1000));
  } finally {
    await rm(dir, { recursive: true, force: true });   // the statement never stays on disk
  }
}
