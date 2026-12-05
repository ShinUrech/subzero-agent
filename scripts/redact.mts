/**
 * Redact a bank statement on this computer, the same way the browser does (public/redactor.js):
 *   npm run redact -- statement.csv            CSV or TXT: printed as it is, with the personal values replaced
 *   npm run redact -- statement.pdf            PDF with text: the text, line by line, then redacted
 *   npm run redact -- scan.pdf --ocr           force OCR (for scans; also used automatically when a PDF has no text)
 *   npm run redact -- photo.png                images are always read with OCR
 *   add --name "Laura Meier" (the holder, when the export does not print it), --out file.txt to write the result, --quiet for the summary only.
 * Nothing is sent anywhere: OCR runs locally with the language files in public/vendor/tesseract-7.0.0/lang.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';

await import(new URL('../public/redactor.js', import.meta.url).href);
const R = (globalThis as unknown as { SZRedact: { decode(b: Uint8Array): string; redact(i: unknown): { text: string; counts: Record<string, number>; found: { type: string; value: string }[]; holderFound: boolean } } }).SZRedact;

const args = process.argv.slice(2);
const file = args.find((a, i) => !a.startsWith('--') && !['--out', '--name'].includes(args[i - 1] ?? ''));
if (!file) { console.error('Usage: npm run redact -- <statement.csv|.txt|.pdf|.png|.jpg> [--ocr] [--out redacted.txt] [--quiet]'); process.exit(1); }
const outFile = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
const names = args.flatMap((a, i) => (a === '--name' && args[i + 1] ? [args[i + 1]!] : []));
const ext = extname(file).toLowerCase();
type Item = { str: string; x: number; y: number; w: number; h?: number; page: number };

async function ocr(images: { data: Buffer | Uint8Array; page: number }[]): Promise<Item[]> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(['eng', 'deu', 'fra', 'ita'], 1, { langPath: resolve('public/vendor/tesseract-7.0.0/lang'), gzip: true, cacheMethod: 'none' });
  const items: Item[] = [];
  for (const img of images) {
    const { data } = await worker.recognize(img.data as Buffer, {}, { blocks: true });
    for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) for (const w of l.words) items.push({ str: w.text, x: w.bbox.x0, y: w.bbox.y0, w: w.bbox.x1 - w.bbox.x0, h: w.bbox.y1 - w.bbox.y0, page: img.page });
  }
  await worker.terminate();
  return items;
}

let result;
const t0 = Date.now();
if (ext === '.pdf') {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  const items: Item[] = [];
  for (let p = 1; p <= Math.min(doc.numPages, 40); p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    for (const it of tc.items as { str: string; transform: number[]; width: number; height: number }[]) if (it.str) items.push({ str: it.str, x: it.transform[4]!, y: it.transform[5]!, w: it.width, h: it.height, page: p });
  }
  await task.destroy();
  if (args.includes('--ocr') || items.length < 20) {
    console.error('This PDF has (almost) no text, or --ocr was given: OCR in Node needs page images. Convert the pages to PNG and pass those, or use the browser test page (it renders pages itself).');
    process.exit(2);
  }
  result = R.redact({ items, names });
} else if (['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'].includes(ext)) {
  result = R.redact({ items: await ocr([{ data: readFileSync(file), page: 1 }]), yDown: true, names });
} else {
  result = R.redact({ text: R.decode(new Uint8Array(readFileSync(file))), kind: ext === '.csv' || ext === '.tsv' ? 'csv' : undefined, names });
}

if (outFile) writeFileSync(outFile, result.text);
if (!args.includes('--quiet') && !outFile) console.log(result.text);
console.error(`\n--- ${file}: ${Date.now() - t0} ms`);
console.error('Redacted:', Object.entries(result.counts).map(([k, n]) => `${k} ${n}`).join(', ') || 'nothing');
console.error('Found by label or address block:', result.found.map((f) => `${f.type}="${f.value}"`).join('; ') || 'nothing');
if (!result.holderFound) console.error('Note: no account holder name was found. Check the output for the name before sending it anywhere.');
