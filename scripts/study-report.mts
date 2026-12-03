/**
 * Study numbers in the terminal: `npm run study:report` (local answers in data/study/responses.jsonl)
 * or `npm run study:report -- export.csv` (the "responses" tab downloaded from the Google Sheet as CSV).
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { readFileStore } from '../src/study/handler.js';

const { studyMetrics } = createRequire(import.meta.url)('./study/metrics.cjs') as { studyMetrics: (rows: Record<string, unknown>[]) => { n: number; sections: { title: string; rows: unknown[][] }[] } };
const arg = process.argv[2];
let rows: Record<string, unknown>[];
if (arg && arg.endsWith('.csv')) {
  const text = await readFile(arg, 'utf8');
  const parse = (t: string) => { const out: string[][] = []; let row: string[] = [], cell = '', q = false; for (let i = 0; i < t.length; i++) { const c = t[i]!; if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; } else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; } else cell += c; } if (cell || row.length) { row.push(cell); out.push(row); } return out; };
  const [head, ...body] = parse(text);
  rows = body.filter((r) => r.some(Boolean)).map((r) => Object.fromEntries(head!.map((h, i) => { const v = r[i] ?? ''; return [h, v === 'TRUE' ? true : v === 'FALSE' ? false : v !== '' && !Number.isNaN(Number(v)) && /^-?[\d.]+$/.test(v) ? Number(v) : v]; })));
} else rows = await readFileStore(arg ?? 'data/study/responses.jsonl');
const m = studyMetrics(rows);
console.log(`Subzero pilot study: ${m.n} participants\n`);
for (const s of m.sections) {
  console.log(`== ${s.title}`);
  for (const [a, b, c] of s.rows) console.log(`  ${String(a).padEnd(46)} ${String(b).padEnd(34)} ${c ?? ''}`);
  console.log('');
}
