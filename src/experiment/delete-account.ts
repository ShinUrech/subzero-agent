/**
 * Deletes ONE person's data on request ("Delete my data", or a mail to the team). Manual only, by the owner, through scripts/delete-account.mts: nothing in Subzero deletes
 * anything on a timer or by itself. The script's whole job is in this file so tests can run it against stand-ins (tests/delete-account.test.ts); it never runs in the app.
 *
 * What is tied to one account in Firestore (src/experiment/firestore-store.ts, src/hosted/agent-runs-firestore.ts, handleContact) and is deleted here:
 *   users/{uid} (the account record, with reminders prefs and the Stripe ids), subs/{uid}, events where uid, agentRuns where uid, agentDays where uid (and so {uid}_{day}),
 *   limits/contact-uid-{uid}_{day} (the contact form's daily count for the account), contactMessages with that uid or that e-mail (as account address or reply address),
 *   and the Firebase Authentication user.
 * Deliberately kept: limits per IP (a hash of the network, not the account), meta/arms (group counters, no person), agentDays agent-all (the shared counter),
 *   and deletionRequests/{uid}, which is scrubbed (e-mail emptied, status done, doneAt) and not deleted: it proves the request was handled within 30 days.
 * Not Firestore, so only listed for the owner to do by hand: leftover rows in the old Google Sheet (no longer connected), the Stripe test customer, mail threads.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';

/** The id the old Google Sheet used for this account (its `id` column, `mvp-<hash>`): a one-way code of the uid, kept only for the by-hand checklist below. */
const sheetId = (uid: string) => 'mvp-' + createHash('sha256').update('subzero-mvp:' + uid).digest('hex').slice(0, 24);

export interface AuthUser { uid: string; email?: string | null }
/** The three Firebase Auth calls used (the script wraps firebase-admin; tests pass a fake). get* answer null for an unknown user. */
export interface AuthLike { getUser(uid: string): Promise<AuthUser | null>; getUserByEmail(email: string): Promise<AuthUser | null>; deleteUser(uid: string): Promise<void> }
export type Db = Pick<Firestore, 'collection' | 'recursiveDelete'>;

export const REQUEST_DAYS = 30;
const DAY = 864e5;
const UID = /^[A-Za-z0-9:_-]{1,128}$/;
const lc = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

export type Input = { kind: 'email' | 'uid' | 'request'; value: string };
export type Args = { mode: 'pending' } | { mode: 'delete'; input: Input; yes: boolean } | { mode: 'error'; message: string };
export const USAGE = 'Usage: npm run delete:account -- <e-mail or uid> [--yes]\n       npm run delete:account -- --request <deletionRequestId> [--yes]\n       npm run delete:account -- --pending';

export function parseArgs(argv: string[]): Args {
  let yes = false, pending = false, request: string | undefined;
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--yes') yes = true;
    else if (a === '--pending') pending = true;
    else if (a === '--request') { request = argv[++i]; if (!request || request.startsWith('--')) return { mode: 'error', message: '--request needs a deletion request id.' }; }
    else if (a.startsWith('--')) return { mode: 'error', message: `Unknown option ${a}.` };
    else pos.push(a);
  }
  if (pending) return pos.length || request || yes ? { mode: 'error', message: '--pending is read-only and takes nothing else.' } : { mode: 'pending' };
  if (request !== undefined && pos.length) return { mode: 'error', message: 'Give either an e-mail or uid, or --request, not both.' };
  if (request !== undefined) return { mode: 'delete', input: { kind: 'request', value: request }, yes };
  if (pos.length !== 1) return { mode: 'error', message: pos.length ? 'Give exactly one e-mail or uid.' : 'Give an e-mail or uid, --request <id> or --pending.' };
  return { mode: 'delete', input: { kind: pos[0]!.includes('@') ? 'email' : 'uid', value: pos[0]!.trim() }, yes };
}

interface Snap { id: string; exists?: boolean; data(): Record<string, any> | undefined; ref: any }
const docs = async (q: { get(): Promise<{ docs: Snap[] }> }) => (await q.get()).docs;

export interface Counts { users: number; subs: number; events: number; agentRuns: number; agentDays: number; limits: number; contactMessages: number; deletionRequests: number; auth: number }
export interface Report {
  status: 'ok' | 'not_found' | 'ambiguous' | 'bad_input';
  message?: string;
  yes: boolean;
  uid?: string;
  email?: string;
  counts?: Counts;
  stripeCustomer?: string; stripeSubscription?: string;
  requestAt?: number; requestStatus?: string;
  deleted?: boolean;
  checklist?: string[];
}

/** Every account (uid) that the input can mean. More than one means: refuse. */
async function candidates(db: Db, auth: AuthLike, input: Input): Promise<{ uids: Set<string>; error?: string }> {
  const uids = new Set<string>();
  if (input.kind === 'uid') {
    if (!UID.test(input.value)) return { uids, error: 'That is not a valid account id.' };
    uids.add(input.value);
  } else if (input.kind === 'request') {
    if (!UID.test(input.value)) return { uids, error: 'That is not a valid deletion request id.' };
    const s = await db.collection('deletionRequests').doc(input.value).get();
    if (!s.exists) return { uids, error: `No deletion request ${input.value}.` };
    uids.add(String(s.data()?.uid ?? input.value));
  } else {
    const email = lc(input.value);
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return { uids, error: 'That is not a valid e-mail address.' };
    const a = await auth.getUserByEmail(email);
    if (a) uids.add(a.uid);
    // account record (e-mail as stored, any case), the address typed at the end of the account-less test, and a request that still names it
    for (const d of await docs(db.collection('users') as any)) { const u = d.data() ?? {}; if (lc(u.email) === email || lc(u.contactEmail) === email) uids.add(String(u.uid ?? d.id)); }
    for (const d of await docs(db.collection('deletionRequests') as any)) { const r = d.data() ?? {}; if (lc(r.email) === email) uids.add(String(r.uid ?? d.id)); }
  }
  return { uids };
}

/**
 * Finds the account, counts what is tied to it and, with yes, deletes exactly that. Without yes nothing is written.
 * Order with yes: the Auth user, then Firestore data, then the deletion request is scrubbed (last, so a failure leaves the request open).
 * Running it again finds nothing and changes nothing.
 */
export async function deleteAccount(db: Db, auth: AuthLike, input: Input, yes: boolean, now = Date.now()): Promise<Report> {
  const base = { yes };
  const c = await candidates(db, auth, input);
  if (c.error) return { ...base, status: 'bad_input', message: c.error };
  if (c.uids.size > 1) return { ...base, status: 'ambiguous', message: `That matches ${c.uids.size} accounts (${[...c.uids].join(', ')}). Nothing was changed. Run it again with the uid of the one to delete.` };
  const uid = [...c.uids][0];
  if (!uid) return { ...base, status: 'not_found', message: 'Nothing found for that input (no account, no data). Already deleted?' };

  // 1. Capture what the checklist needs BEFORE anything is deleted.
  const col = (n: string) => db.collection(n) as any;
  const [userSnap, reqSnap] = await Promise.all([col('users').doc(uid).get(), col('deletionRequests').doc(uid).get()]);
  const authUser = await auth.getUser(uid);
  const user = userSnap.exists ? (userSnap.data() as Record<string, any>) : null;
  const req = reqSnap.exists ? (reqSnap.data() as Record<string, any>) : null;
  const emails = new Set([...(input.kind === 'email' ? [lc(input.value)] : []), lc(authUser?.email), lc(user?.email), lc(user?.contactEmail), lc(req?.email)].filter(Boolean));
  const email = (input.kind === 'email' ? input.value.trim() : '') || authUser?.email || user?.email || user?.contactEmail || req?.email || '';

  // 2. Everything tied to the account, found by uid or by exact (case-insensitive) e-mail. Never a prefix, never a substring.
  const limitRe = new RegExp(`^contact-uid-${uid.replace(/[^A-Za-z0-9_-]/g, '\\$&')}_\\d{4}-\\d{2}-\\d{2}$`);
  const [subs, events, runs, agentDays, limitsAll, msgsAll] = await Promise.all([
    col('subs').doc(uid).get(),
    docs(col('events').where('uid', '==', uid)), docs(col('agentRuns').where('uid', '==', uid)), docs(col('agentDays').where('uid', '==', uid)),
    docs(col('limits')), docs(col('contactMessages')),
  ]);
  const limits = limitsAll.filter((d) => limitRe.test(d.id));
  const msgs = msgsAll.filter((d) => { const m = d.data() ?? {}; return m.uid === uid || emails.has(lc(m.accountEmail)) || emails.has(lc(m.replyTo)); });
  const refs: Record<string, any[]> = {
    users: userSnap.exists ? [userSnap.ref] : [], subs: subs.exists ? [subs.ref] : [], events: events.map((d) => d.ref), agentRuns: runs.map((d) => d.ref),
    agentDays: agentDays.map((d) => d.ref), limits: limits.map((d) => d.ref), contactMessages: msgs.map((d) => d.ref),
  };
  const open = req !== null && (req.status !== 'done' || lc(req.email) !== '');
  const counts: Counts = { users: refs.users!.length, subs: refs.subs!.length, events: refs.events!.length, agentRuns: refs.agentRuns!.length, agentDays: refs.agentDays!.length,
    limits: refs.limits!.length, contactMessages: refs.contactMessages!.length, deletionRequests: open ? 1 : 0, auth: authUser ? 1 : 0 };
  const stripeCustomer = typeof user?.stripeCustomer === 'string' ? user.stripeCustomer : undefined;
  const stripeSubscription = typeof user?.stripeSubscription === 'string' ? user.stripeSubscription : undefined;
  const requestAt = req && Number.isFinite(Number(req.at)) ? Number(req.at) : undefined;
  const r: Report = { ...base, status: 'ok', uid, email, counts, stripeCustomer, stripeSubscription, requestAt, requestStatus: req ? String(req.status ?? 'pending') : undefined, deleted: false };
  if (Object.values(counts).every((n) => n === 0)) {
    return { ...r, status: 'not_found', message: `Nothing found for that input (no account, no data).${req?.status === 'done' ? ' Its deletion request is already marked done.' : ''} Already deleted?` };
  }
  r.checklist = checklist(r, emails, !!req);

  // 3. Delete (only with yes).
  if (yes) {
    if (authUser) await auth.deleteUser(uid);
    for (const list of Object.values(refs)) {
      for (let i = 0; i < list.length; i += 20) await Promise.all(list.slice(i, i + 20).map((ref) => db.recursiveDelete(ref)));
    }
    if (open) await reqSnap.ref.set({ uid, email: '', at: req!.at, status: 'done', doneAt: now });
    r.deleted = true;
  }
  return r;
}

export function checklist(r: Report, emails: Set<string>, hadRequest: boolean): string[] {
  const out: string[] = [];
  const mail = r.email || [...emails][0] || '(the e-mail the person wrote from)';
  out.push(`[ ] Old Google Sheet: the sheet is no longer connected to Subzero and nothing is copied there any more. If it still exists, delete this person's leftover row(s) by hand: in the \`responses\` tab press Ctrl+F and find (a) column "id" = ${sheetId(r.uid!)} (the old product row; the id is a one-way code of the account id), and (b) column "email" = ${mail}. Delete every matching row.`);
  out.push(r.stripeCustomer || r.stripeSubscription
    ? `[ ] Stripe TEST dashboard (this script never calls Stripe): delete the customer ${r.stripeCustomer ?? '(none stored)'}${r.stripeSubscription ? ` (subscription ${r.stripeSubscription}, it goes with the customer)` : ''}.`
    : '[ ] Stripe: no Stripe customer id was stored on this account, nothing to delete there (check the dashboard only if the person says they paid).');
  out.push(`[ ] Mail: if the person has e-mailed the team, delete the threads with ${mail} in the team mailbox (the script cannot see them).${hadRequest ? '' : ' There is no "Delete my data" request on file, so keep a note of the date you handled this one.'}`);
  const due = r.requestAt ? ` Their request is from ${new Date(r.requestAt).toISOString().slice(0, 10)}; answer by ${new Date(r.requestAt + REQUEST_DAYS * DAY).toISOString().slice(0, 10)}.` : '';
  out.push(`[ ] Tell the person it is done.${due}`);
  out.push(`[ ] Run this command again with the same input: it must say "Nothing found".`);
  return out;
}

export function formatReport(r: Report): string[] {
  const out: string[] = [];
  if (r.status !== 'ok') return [r.message ?? r.status];
  const c = r.counts!, verb = r.deleted ? 'deleted' : 'would delete';
  out.push(r.yes ? 'DELETING' : 'DRY RUN (nothing is deleted; add --yes to delete)');
  out.push(`account id: ${r.uid}${r.email ? `  e-mail: ${r.email}` : ''}`);
  const line = (k: string, n: number, what: string) => out.push(`  ${k}: ${n} ${n === 1 && k !== 'events' ? 'document' : 'documents'} ${verb}${what ? ` (${what})` : ''}`);
  line('users', c.users, 'the account record incl. reminders and Stripe ids'); line('subs', c.subs, ''); line('events', c.events, ''); line('agentRuns', c.agentRuns, '');
  line('agentDays', c.agentDays, ''); line('limits', c.limits, 'this account\'s contact-form counts only'); line('contactMessages', c.contactMessages, 'sent by this uid or from this e-mail');
  out.push(`  Firebase Auth user: ${c.auth} ${r.deleted ? 'deleted' : 'would delete'}`);
  out.push(`  deletionRequests: kept as the record that it was handled; ${c.deletionRequests ? `${r.deleted ? 'e-mail removed' : 'would remove the e-mail'}, status done, doneAt set` : 'nothing to scrub'}`);
  out.push('', r.deleted ? 'DONE in Firebase. STILL TO DO BY HAND (the script cannot do these):' : 'BY HAND, after the real run (the script cannot do these):', ...r.checklist!.map((l) => '  ' + l));
  return out;
}

export interface Pending { id: string; at: number; daysLeft: number }
/** Read-only: the "Delete my data" requests not yet marked done, oldest first, with the days left of the 30. No e-mail addresses. */
export async function listPending(db: Db, now = Date.now()): Promise<Pending[]> {
  const out: Pending[] = [];
  for (const d of await docs(db.collection('deletionRequests') as any)) {
    const r = d.data() ?? {};
    if (r.status === 'done') continue;
    const at = Number(r.at);
    out.push({ id: d.id, at, daysLeft: Math.ceil((at + REQUEST_DAYS * DAY - now) / DAY) });
  }
  return out.sort((a, b) => a.at - b.at);
}
export const formatPending = (p: Pending[]): string[] => p.length
  ? [`${p.length} pending deletion request${p.length === 1 ? '' : 's'} (oldest first). Process one with: npm run delete:account -- --request <id>`, ...p.map((x) => `  ${x.id}  asked ${new Date(x.at).toISOString().slice(0, 10)}  ${x.daysLeft >= 0 ? `${x.daysLeft} days left of ${REQUEST_DAYS}` : `OVERDUE by ${-x.daysLeft} days`}`)]
  : ['No pending deletion requests.'];
