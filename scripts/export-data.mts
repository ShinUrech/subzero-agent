/**
 * Local export of all Firestore data, READ-ONLY (nothing is written to or deleted from Firestore).
 *   FIREBASE_SERVICE_ACCOUNT='{...}' npm run export:data -- <outdir>
 * <outdir> must be outside the repository, and missing or empty. Writes <collection>.jsonl files and README.txt (private: dir 0700, files 0600).
 * The export contains PERSONAL DATA: keep it secure. Prints only the project id, the directory and counts. The work is in src/export-data.ts.
 */
import { cert, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPORT_USAGE, exportData, formatExport, parseExportArgs } from '../src/export-data.js';

const args = parseExportArgs(process.argv.slice(2));
if (args.mode === 'error') { console.error(args.message + '\n' + EXPORT_USAGE); process.exit(1); }
const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw) { console.error('Set FIREBASE_SERVICE_ACCOUNT.'); process.exit(1); }
try {
  const cred = JSON.parse(raw);
  const app = initializeApp({ credential: cert(cred) });
  const projectId = String(cred.project_id ?? '(unknown)');
  console.log(`Firebase project: ${projectId}`);
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = resolve(args.dir);
  const counts = await exportData(getFirestore(app), { outDir, repoRoot, projectId });
  console.log(formatExport(outDir, counts).join('\n'));
  process.exit(0);
} catch (e) {
  console.error('Failed: ' + (e instanceof Error ? e.message : String(e)) + '\n(If files were already written, the output directory is incomplete: remove it by hand and run again.)');
  process.exit(1);
}
