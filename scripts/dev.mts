/**
 * Local copy of the hosted site for testing: `npm run dev` -> http://localhost:8790
 * Serves public/ the way Vercel does (clean URLs, the same security headers from vercel.json) and the study API.
 * Answers go to data/study/responses.jsonl unless SHEETS_WEBHOOK_URL and SHEETS_SECRET are set (then to the Google Sheet).
 * Pages: /pilot (the test), /survey (questions only), /preview (the app, all in the browser), /study-results (local summary).
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { handleStudy, readFileStore, studyDepsFromEnv } from '../src/study/handler.js';

const ROOT = join(process.cwd(), 'public');
const PORT = Number(process.env.PORT ?? 8790);
const FILE = process.env.STUDY_FILE ?? 'data/study/responses.jsonl';
const vercel = JSON.parse(await readFile('vercel.json', 'utf8')) as { headers?: { headers: { key: string; value: string }[] }[] };
// The security headers only: vercel.json also sets Content-Type and Cache-Control for single paths (the manifest, sw.js, stamped files), which this server
// sets per file itself; copied onto every file they would clash (a page sent as text/html plus application/manifest+json is not rendered).
const HEADERS = Object.fromEntries((vercel.headers ?? []).flatMap((x) => x.headers).filter((x) => !/^(content-type|cache-control)$/i.test(x.key)).map((x) => [x.key, x.value]));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.pfb': 'application/x-font-type1', '.gz': 'application/gzip', '.pdf': 'application/pdf' };
const deps = studyDepsFromEnv(process.env);
const metricsMod = await import(new URL('./study/metrics.cjs', import.meta.url).href) as { studyMetrics?: (rows: Record<string, unknown>[]) => unknown; default?: { studyMetrics: (rows: Record<string, unknown>[]) => unknown } };
const studyMetrics = metricsMod.studyMetrics ?? metricsMod.default!.studyMetrics;

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
    if (url.pathname === '/api/study') {
      const body = req.method === 'POST' ? await new Promise<Buffer>((ok) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); }) : undefined;
      const r = await handleStudy(new Request(url, { method: req.method, headers: req.headers as Record<string, string>, ...(body ? { body } : {}) }), deps);
      res.writeHead(r.status, { 'content-type': 'application/json', ...HEADERS }); res.end(await r.text()); return;
    }
    if (url.pathname === '/api/study-summary') {   // local only: the same numbers the Google Sheet's Summary tab shows
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(studyMetrics(await readFileStore(FILE)), null, 2)); return;
    }
    if (url.pathname === '/api/config') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ firebaseApiKey: null })); return; }
    let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (path.includes('..')) { res.writeHead(400); res.end(); return; }
    if (!path) path = 'index.html';
    // Local only: /samples/demo-statement-ubs.csv etc., synthetic statements to try the anonymizer with.
    let file = /^samples[/\\][\w.-]+\.(csv|pdf|png|jpe?g)$/.test(path) ? join(process.cwd(), path) : join(ROOT, path);
    if (!extname(file) && !(await stat(file).catch(() => null))?.isFile()) file += '.html';
    const data = await readFile(file).catch(() => null);
    if (!data) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store', ...HEADERS });
    res.end(data);
  } catch (e) { res.writeHead(500); res.end(String(e)); }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Subzero local site: http://localhost:${PORT}`);
  console.log(`  /pilot   the 10-minute test      /survey   questions only      /preview   the app      /study-results   local summary`);
  console.log(`  answers -> ${deps.store?.kind === 'sheet' ? 'Google Sheet' : FILE}; AI naming ${deps.call ? 'ON' : 'off (rules in the browser)'}`);
});
