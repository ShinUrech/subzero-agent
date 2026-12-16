/**
 * Deletes ONE person's data by hand ("Delete my data" requests, or a mail to the team). Manual only: nothing in Subzero deletes anything on a timer.
 * Needs FIREBASE_SERVICE_ACCOUNT (the same as scripts/wipe-experiment.mts). Dry run by default, --yes deletes:
 *   FIREBASE_SERVICE_ACCOUNT='{...}' npm run delete:account -- --pending                    (read-only list of requests not done yet)
 *   FIREBASE_SERVICE_ACCOUNT='{...}' npm run delete:account -- <e-mail or uid>              (counts only)
 *   FIREBASE_SERVICE_ACCOUNT='{...}' npm run delete:account -- <e-mail or uid> --yes        (deletes)
 *   FIREBASE_SERVICE_ACCOUNT='{...}' npm run delete:account -- --request <deletionRequestId> [--yes]
 * Exit 0 ok, 1 not found / ambiguous / error. The work is in src/experiment/delete-account.ts (tested with stand-ins). Prints a by-hand checklist (old Google Sheet leftovers, Stripe test customer, mail).
 */
import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { deleteAccount, formatPending, formatReport, listPending, parseArgs, USAGE, type AuthLike } from '../src/experiment/delete-account.js';

const args = parseArgs(process.argv.slice(2));
if (args.mode === 'error') { console.error(args.message + '\n' + USAGE); process.exit(1); }
const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw) { console.error('Set FIREBASE_SERVICE_ACCOUNT.'); process.exit(1); }
try {
  const cred = JSON.parse(raw);
  const app = initializeApp({ credential: cert(cred) });
  console.log(`Firebase project: ${cred.project_id ?? '(unknown)'}`);
  const db = getFirestore(app), a = getAuth(app);
  const missing = (e: unknown) => (e as { code?: string }).code === 'auth/user-not-found';
  const auth: AuthLike = {
    getUser: (uid) => a.getUser(uid).then((u) => ({ uid: u.uid, email: u.email }), (e) => { if (missing(e)) return null; throw e; }),
    getUserByEmail: (email) => a.getUserByEmail(email).then((u) => ({ uid: u.uid, email: u.email }), (e) => { if (missing(e)) return null; throw e; }),
    deleteUser: (uid) => a.deleteUser(uid),
  };
  if (args.mode === 'pending') { console.log(formatPending(await listPending(db)).join('\n')); process.exit(0); }
  const report = await deleteAccount(db, auth, args.input, args.yes);
  console.log(formatReport(report).join('\n'));
  process.exit(report.status === 'ok' ? 0 : 1);
} catch (e) {
  console.error('Failed: ' + (e instanceof Error ? e.message : String(e)));
  process.exit(1);
}
