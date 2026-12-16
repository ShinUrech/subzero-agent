/**
 * The team inbox, read-only: contact messages and "Delete my data" requests in one view (scripts/inbox.mts, `npm run inbox`).
 * Only `.get()` is called, nothing is ever written or deleted. E-mail addresses are shown only with --emails, and only for contact messages.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { formatPending, listPending, type Pending } from './experiment/delete-account.js';

export type Db = Pick<Firestore, 'collection'>;
export const INBOX_USAGE = 'Usage: npm run inbox [-- --all] [-- --emails]\n  --all     also show handled contact messages and finished deletion requests\n  --emails  show reply-to and account e-mail addresses of contact messages (default: hidden)';

export type InboxArgs = { mode: 'ok'; all: boolean; emails: boolean } | { mode: 'error'; message: string };
export function parseInboxArgs(argv: string[]): InboxArgs {
  let all = false, emails = false;
  for (const a of argv) {
    if (a === '--all') all = true;
    else if (a === '--emails') emails = true;
    else return { mode: 'error', message: a.startsWith('--') ? `Unknown option ${a}.` : `Unexpected argument ${a}.` };
  }
  return { mode: 'ok', all, emails };
}

export interface InboxMessage { id: string; at: number; kind: string; message: string; uid: string | null; accountEmail: string | null; replyTo: string | null; handled: boolean }
export interface InboxData { messages: InboxMessage[]; pending: Pending[]; done: { id: string; at: number }[] }

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const rows = async (db: Db, c: string) => (await (db.collection(c) as any).get()).docs as { id: string; data(): Record<string, any> | undefined }[];

/** Reads everything (all messages, newest first; open and finished requests). Filtering for display is formatInbox's job. */
export async function collectInbox(db: Db, now = Date.now()): Promise<InboxData> {
  const messages = (await rows(db, 'contactMessages')).map((d): InboxMessage => {
    const m = d.data() ?? {};
    return { id: d.id, at: Number(m.at) || 0, kind: str(m.kind) ?? 'message', message: String(m.message ?? ''), uid: str(m.uid), accountEmail: str(m.accountEmail), replyTo: str(m.replyTo),
      handled: m.handled === true || m.status === 'done' };
  }).sort((a, b) => b.at - a.at);
  const pending = await listPending(db as any, now);
  const done = (await rows(db, 'deletionRequests')).filter((d) => d.data()?.status === 'done').map((d) => ({ id: d.id, at: Number(d.data()?.at) || 0 })).sort((a, b) => b.at - a.at);
  return { messages, pending, done };
}

const when = (at: number) => (at > 0 ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') : '(no date)');
const oneLine = (s: string) => s.trim().replace(/\s*\r?\n\s*/g, ' / ');

export function formatInbox(data: InboxData, o: { all: boolean; emails: boolean }): string[] {
  const out: string[] = [];
  const shown = o.all ? data.messages : data.messages.filter((m) => !m.handled);
  if (!data.messages.length) out.push('No contact messages.');
  else {
    out.push(o.all ? `Contact messages: ${shown.length} (all)` : `Contact messages: ${shown.length} unhandled of ${data.messages.length}`);
    for (const m of shown) {
      const from = m.uid ? `account ${m.uid.slice(0, 8)}` : `anonymous ${m.id.slice(0, 8)}`;
      out.push('', `${when(m.at)}  ${m.kind}  from ${from}${m.handled ? '  [handled]' : ''}  (id ${m.id})`);
      if (o.emails) {
        out.push(`  reply-to: ${m.replyTo ?? '(none)'}`);
        if (m.accountEmail) out.push(`  account e-mail: ${m.accountEmail}`);
      }
      out.push(`  ${oneLine(m.message)}`);
    }
  }
  out.push('', ...formatPending(data.pending));
  if (o.all && data.done.length) out.push(`Deletion requests done: ${data.done.length}`, ...data.done.map((d) => `  ${d.id}  asked ${when(d.at).slice(0, 10)}  done`));
  return out;
}
