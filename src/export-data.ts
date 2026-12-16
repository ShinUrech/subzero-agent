/**
 * Local export of everything Subzero stored in Firestore, READ-ONLY (scripts/export-data.mts, `npm run export:data -- <outdir>`).
 * Only `.get()` is called on Firestore. One JSONL file per collection ({"id","data"} per line) plus README.txt, written to a private
 * directory OUTSIDE the repository. All checks on the directory run before Firestore is touched.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { chmod, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

export type Db = Pick<Firestore, 'collection'>;
export const EXPORT_USAGE = 'Usage: npm run export:data -- <outdir>\n  <outdir> must be outside the repository and not exist yet, or be empty. It is created private (0700, files 0600).';
export const COLLECTIONS = ['users', 'subs', 'events', 'meta', 'deletionRequests', 'contactMessages', 'limits', 'agentRuns', 'agentDays'] as const;

export type ExportArgs = { mode: 'ok'; dir: string } | { mode: 'error'; message: string };
export function parseExportArgs(argv: string[]): ExportArgs {
  const opt = argv.find((a) => a.startsWith('--'));
  if (opt) return { mode: 'error', message: `Unknown option ${opt}.` };
  if (argv.length !== 1) return { mode: 'error', message: argv.length ? 'Give exactly one output directory.' : 'Give an output directory.' };
  return { mode: 'ok', dir: argv[0]! };
}

/** realpath of the deepest existing ancestor + the rest, so symlinks cannot hide a path inside the repo. */
async function realResolve(p: string): Promise<string> {
  const abs = resolve(p);
  try { return await realpath(abs); } catch { const parent = dirname(abs); return parent === abs ? abs : join(await realResolve(parent), basename(abs)); }
}
const inside = (root: string, p: string) => { const r = relative(root, p); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

/** Throws when outDir is, is inside, or contains the repo root. Returns the absolute directory. */
export async function checkOutsideRepo(outDir: string, repoRoot: string): Promise<string> {
  const out = await realResolve(outDir), root = await realResolve(repoRoot);
  if (inside(root, out)) throw new Error(`Refusing: ${out} is inside the repository (${root}). Export to a directory outside it.`);
  if (inside(out, root)) throw new Error(`Refusing: ${out} contains the repository (${root}). Export to a directory outside it.`);
  return out;
}

/** Throws when the directory exists and is not an empty directory. A missing directory is fine. */
export async function checkEmptyOrMissing(dir: string): Promise<void> {
  let st;
  try { st = await stat(dir); } catch (e) { if ((e as { code?: string }).code === 'ENOENT') return; throw e; }
  if (!st.isDirectory()) throw new Error(`Refusing: ${dir} exists and is not a directory.`);
  if ((await readdir(dir)).length) throw new Error(`Refusing: ${dir} is not empty. Use a new or empty directory.`);
}

export interface ExportCount { collection: string; file: string; count: number }
export interface ExportOptions { outDir: string; repoRoot: string; projectId: string; now?: number }

export async function exportData(db: Db, o: ExportOptions): Promise<ExportCount[]> {
  const dir = await checkOutsideRepo(o.outDir, o.repoRoot);
  await checkEmptyOrMissing(dir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const put = async (name: string, text: string) => { const f = join(dir, name); await writeFile(f, text, { mode: 0o600 }); await chmod(f, 0o600); };
  const counts: ExportCount[] = [];
  for (const c of COLLECTIONS) {
    const docs = (await (db.collection(c) as any).get()).docs as { id: string; data(): unknown }[];
    await put(`${c}.jsonl`, docs.map((d) => JSON.stringify({ id: d.id, data: d.data() }) + '\n').join(''));
    counts.push({ collection: c, file: `${c}.jsonl`, count: docs.length });
  }
  await put('README.txt', readme(o.projectId, o.now ?? Date.now(), counts));
  return counts;
}

/** The console report: counts only, never any document content. */
export function formatExport(outDir: string, counts: ExportCount[]): string[] {
  return [`Output: ${outDir}`, ...counts.map((c) => `${c.collection}: ${c.count} ${c.count === 1 ? 'document' : 'documents'} -> ${c.file}`),
    `Total: ${counts.reduce((n, c) => n + c.count, 0)} documents in ${counts.length} files (+ README.txt)`];
}

export function readme(projectId: string, now: number, counts: ExportCount[]): string {
  const n = (c: string) => counts.find((x) => x.collection === c)?.count ?? 0;
  const what: Record<string, string> = {
    users: 'accounts. uid, email, emailVerified, createdAt, consentAt, reminders{enabled, daysBefore, updatedAt, lastSent}, auditDay/auditCount, deletionRequestedAt; OLD experiment fields kept in existing docs: arm, adFree, variant, finalAt, contactOk, contactAt, contactEmail, emailInSheet, stripeCustomer, stripeSubscription.',
    subs: 'one doc per account (id = uid): rows[] {name, amount, cycle, currency, lastCharge, manual, cancelled, cancelledAt, stillCharged, sample, how, hint, cancelUrl}, updatedAt.',
    events: 'usage events: uid, arm, type, ts, props{...}.',
    meta: 'group counters, no person: arms (p290, p390, p590, pv_review, pv_summary).',
    deletionRequests: '"Delete my data" requests: uid, email, at, status, doneAt.',
    contactMessages: 'contact form messages: at, uid, accountEmail, replyTo, message.',
    limits: 'daily rate-limit counters: day, n (doc ids are hashes of IPs or account ids).',
    agentRuns: 'the cancel agent\'s runs: uid, service, status, turns, costUsd, ...',
    agentDays: 'the cancel agent\'s daily counters: uid, day, n.',
  };
  return [
    'SUBZERO DATA EXPORT',
    `Date: ${new Date(now).toISOString().slice(0, 10)}`,
    `Firebase project: ${projectId}`,
    '',
    '*** WARNING: THIS EXPORT CONTAINS PERSONAL DATA ***',
    'It includes e-mail addresses, contact messages and subscription lists of real people.',
    '- Store it securely: encrypted disk, access limited to the team.',
    '- Do NOT copy it to shared drives or chats.',
    '- Delete it on request ("Delete my data"): a deleted account must also be removed from this export and from any backup of it.',
    '',
    'Format: one JSONL file per Firestore collection, one JSON object per line: {"id": <doc id>, "data": {...}}. Timestamps appear as the SDK serializes them.',
    '',
    ...COLLECTIONS.map((c) => `${c}.jsonl (${n(c)} documents)\n  ${what[c]}`),
    '',
  ].join('\n');
}
