/**
 * Team inbox, READ-ONLY: contact messages (newest first) and pending "Delete my data" requests. Nothing is written or deleted.
 *   FIREBASE_SERVICE_ACCOUNT='{...}' npm run inbox [-- --all] [-- --emails]
 * --all also shows handled messages and finished deletion requests; --emails shows reply-to / account e-mail addresses (hidden by default).
 * Exit 0 ok, 1 error. The work is in src/inbox.ts (tested with stand-ins).
 */
import { cert, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collectInbox, formatInbox, INBOX_USAGE, parseInboxArgs } from '../src/inbox.js';

const args = parseInboxArgs(process.argv.slice(2));
if (args.mode === 'error') { console.error(args.message + '\n' + INBOX_USAGE); process.exit(1); }
const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw) { console.error('Set FIREBASE_SERVICE_ACCOUNT.'); process.exit(1); }
try {
  const cred = JSON.parse(raw);
  const app = initializeApp({ credential: cert(cred) });
  console.log(`Firebase project: ${cred.project_id ?? '(unknown)'}`);
  console.log(formatInbox(await collectInbox(getFirestore(app)), args).join('\n'));
  process.exit(0);
} catch (e) {
  console.error('Failed: ' + (e instanceof Error ? e.message : String(e)));
  process.exit(1);
}
