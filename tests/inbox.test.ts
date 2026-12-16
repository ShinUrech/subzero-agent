import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { collectInbox, formatInbox, INBOX_USAGE, parseInboxArgs } from '../src/inbox.js';

/** In-memory stand-in: only collection().get() works; every write-ish call throws and is recorded. */
function fakeDb(seed: Record<string, Record<string, any>>) {
  const reads: string[] = [], writes: string[] = [];
  const bad = (n: string) => () => { writes.push(n); throw new Error('write attempted: ' + n); };
  const db = {
    collection: (c: string) => ({
      get: async () => { reads.push(c); return { docs: Object.entries(seed).filter(([k]) => k.startsWith(c + '/')).map(([k, v]) => ({ id: k.slice(c.length + 1), data: () => v, ref: {} })) }; },
      doc: bad('doc'), add: bad('add'), where: bad('where'),
    }),
    recursiveDelete: bad('recursiveDelete'), runTransaction: bad('runTransaction'), batch: bad('batch'),
  };
  return { db: db as unknown as Firestore, reads, writes };
}
const NOW = Date.UTC(2026, 11, 16, 12);
const seed = () => ({
  'contactMessages/old1': { at: Date.UTC(2026, 11, 10, 8, 5), uid: null, accountEmail: null, replyTo: 'anon@example.org', message: 'oldest\nsecond line' },
  'contactMessages/mid2': { at: Date.UTC(2026, 11, 14, 17, 45), uid: 'abcdefgh12345', accountEmail: 'acct@example.org', replyTo: 'reply@example.org', message: 'middle', handled: true },
  'contactMessages/new3': { at: Date.UTC(2026, 11, 16, 9, 30), uid: null, accountEmail: null, replyTo: null, message: 'newest', kind: 'bug' },
  'contactMessages/done4': { at: Date.UTC(2026, 11, 12, 1, 0), uid: 'zzzzzzzz99', accountEmail: null, replyTo: null, message: 'closed', status: 'done' },
  'deletionRequests/u1': { uid: 'u1', email: 'del1@example.org', at: Date.UTC(2026, 11, 1) },
  'deletionRequests/u2': { uid: 'u2', email: 'del2@example.org', at: Date.UTC(2026, 11, 5), status: 'done', doneAt: 1 },
});
const run = async (o: { all: boolean; emails: boolean }, s: Record<string, Record<string, any>> = seed()) => { const f = fakeDb(s); const out = formatInbox(await collectInbox(f.db, NOW), o).join('\n'); return { ...f, out }; };

describe('inbox', () => {
  it('lists unhandled messages newest first with date, kind and sender, count line says unhandled of total', async () => {
    const { out } = await run({ all: false, emails: false });
    expect(out).toContain('Contact messages: 2 unhandled of 4');
    expect(out.indexOf('newest')).toBeLessThan(out.indexOf('oldest'));
    expect(out).toContain('2026-12-16 09:30  bug  from anonymous new3');
    expect(out).toContain('2026-12-10 08:05  message  from anonymous old1');
    expect(out).toContain('oldest / second line');
    expect(out).not.toContain('middle'); expect(out).not.toContain('closed');
  });

  it('--all shows handled ones (handled === true or status done), marked, still newest first', async () => {
    const { out } = await run({ all: true, emails: false });
    expect(out).toContain('Contact messages: 4 (all)');
    expect(out).toContain('2026-12-14 17:45  message  from account abcdefgh  [handled]');
    expect(out).toContain('from account zzzzzzzz  [handled]');
    const order = ['newest', 'middle', 'closed', 'oldest'].map((s) => out.indexOf(s));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('shows no reply-to / account e-mail without --emails, and both with it', async () => {
    const off = (await run({ all: true, emails: false })).out;
    expect(off).not.toMatch(/@/);
    const on = (await run({ all: true, emails: true })).out;
    for (const e of ['anon@example.org', 'acct@example.org', 'reply@example.org']) expect(on).toContain(e);
    expect(on).not.toContain('del1@example.org'); expect(on).not.toContain('del2@example.org');   // deletion requests never show e-mails
  });

  it('lists pending deletion requests with days left and no e-mail; --all adds the done ones', async () => {
    const d = (await run({ all: false, emails: true })).out;
    expect(d).toContain('1 pending deletion request'); expect(d).toContain('u1  asked 2026-12-01  15 days left of 30');
    expect(d).not.toContain('u2  asked'); expect(d).not.toContain('del1@example.org');
    const all = (await run({ all: true, emails: true })).out;
    expect(all).toContain('Deletion requests done: 1'); expect(all).toContain('u2  asked 2026-12-05  done');
  });

  it('empty states', async () => {
    const out = (await run({ all: true, emails: false }, {})).out;
    expect(out).toContain('No contact messages.'); expect(out).toContain('No pending deletion requests.');
  });

  it('parses arguments', () => {
    expect(parseInboxArgs([])).toEqual({ mode: 'ok', all: false, emails: false });
    expect(parseInboxArgs(['--all', '--emails'])).toEqual({ mode: 'ok', all: true, emails: true });
    expect(parseInboxArgs(['--nope'])).toEqual({ mode: 'error', message: 'Unknown option --nope.' });
    expect(parseInboxArgs(['x']).mode).toBe('error');
    expect(INBOX_USAGE).toContain('npm run inbox');
  });

  it('is read-only: only get() on the two collections', async () => {
    const { reads, writes } = await run({ all: true, emails: true });
    expect(writes).toEqual([]); expect(new Set(reads)).toEqual(new Set(['contactMessages', 'deletionRequests']));
  });
});
