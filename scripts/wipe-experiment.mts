/**
 * The manual BULK wipe. The name is historical: it deletes the data of the experiment phase and everything stored since.
 * Deletes everything the site stored: all Firebase accounts, and every Firestore collection the product writes: users, subs, events, meta,
 * deletionRequests, contactMessages, limits (the daily counts per IP and account), agentRuns and agentDays (the cancel agent's runs and counts).
 * NOT run automatically and never by a job: nothing in Subzero is deleted on a timer. Run it by hand, only when the owner has decided to wipe
 * (the team asks the owner again first). Dry run by default:
 *   FIREBASE_SERVICE_ACCOUNT='{...}' node --import tsx scripts/wipe-experiment.mts          (counts only)
 *   FIREBASE_SERVICE_ACCOUNT='{...}' node --import tsx scripts/wipe-experiment.mts --yes    (deletes)
 */
import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw) { console.error('Set FIREBASE_SERVICE_ACCOUNT.'); process.exit(1); }
const app = initializeApp({ credential: cert(JSON.parse(raw)) });
const yes = process.argv.includes('--yes');
const db = getFirestore(app);
const COLLECTIONS = ['users', 'subs', 'events', 'meta', 'deletionRequests', 'contactMessages', 'limits', 'agentRuns', 'agentDays'];
for (const name of COLLECTIONS) {
  const n = (await db.collection(name).count().get()).data().count;
  console.log(`${name}: ${n} documents${yes ? ' -> deleting' : ''}`);
  if (yes) await db.recursiveDelete(db.collection(name));
}
let total = 0, token: string | undefined;
do {
  const page = await getAuth(app).listUsers(1000, token);
  total += page.users.length;
  if (yes && page.users.length) await getAuth(app).deleteUsers(page.users.map((u) => u.uid));
  token = page.pageToken;
} while (token);
console.log(`accounts: ${total}${yes ? ' deleted' : ' (dry run, nothing deleted; add --yes)'}`);
