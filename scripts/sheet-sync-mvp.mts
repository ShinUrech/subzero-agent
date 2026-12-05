/**
 * Rewrites the product's rows (source = mvp, one per account) in the pilot's Google Sheet from Firestore, the source of truth.
 * Use it after a sheet outage (a copy failed), after changing the row mapping (src/experiment/sheet-row.ts), or to fill the sheet
 * with accounts that answered before the copy existed. Rows are found by id, so running it twice changes nothing. Dry run by default:
 *   node --env-file=.env --import tsx scripts/sheet-sync-mvp.mts          (counts only, nothing written)
 *   node --env-file=.env --import tsx scripts/sheet-sync-mvp.mts --yes    (writes every row)
 * Needs FIREBASE_SERVICE_ACCOUNT, SHEETS_WEBHOOK_URL and SHEETS_SECRET. Prints counts only, never answers or e-mails.
 */
import { cert, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { sheetId, sheetRecord } from '../src/experiment/sheet-row.js';
import type { EventDoc, SubRow, UserDoc } from '../src/experiment/store.js';
import { sheetStore } from '../src/study/handler.js';

const { FIREBASE_SERVICE_ACCOUNT: raw, SHEETS_WEBHOOK_URL: url, SHEETS_SECRET: secret } = process.env;
if (!raw || !url || !secret) { console.error('Set FIREBASE_SERVICE_ACCOUNT, SHEETS_WEBHOOK_URL and SHEETS_SECRET.'); process.exit(1); }
const yes = process.argv.includes('--yes');
const db = getFirestore(initializeApp({ credential: cert(JSON.parse(raw)) }));
const users = (await db.collection('users').get()).docs.map((d) => d.data() as UserDoc);
const events = (await db.collection('events').get()).docs.map((d) => d.data() as EventDoc);
const subsBy = new Map((await db.collection('subs').get()).docs.map((d) => [d.id, ((d.data().rows ?? []) as SubRow[])]));   // the saved lists (mvp_subs)
const byUid = new Map<string, EventDoc[]>();
for (const e of events) (byUid.get(e.uid) ?? byUid.set(e.uid, []).get(e.uid)!).push(e);
console.log(`accounts: ${users.length}, events: ${events.length}${yes ? ' -> writing rows' : ' (dry run, nothing written; add --yes)'}`);
if (!yes) process.exit(0);
const sheet = sheetStore(url, secret);
let ok = 0, failed = 0;
for (const u of users) {
  try { await sheet.upsert(sheetId(u.uid), sheetRecord(u, byUid.get(u.uid) ?? [], new Date(), subsBy.get(u.uid) ?? [])); ok++; } catch { failed++; }
}
console.log(`rows written: ${ok}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
