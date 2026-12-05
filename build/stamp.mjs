#!/usr/bin/env node
/* Content-hash stamping of the static files, run by vercel.json "buildCommand" on the build machine (no bundler, no dependencies).
 *
 *   node build/stamp.mjs [dir]          dir defaults to public/
 *
 * Every reference to one of our own static files ("/app.js", "/fonts/x.woff2", url(/fonts/x.woff2), "/icons/icon-192.png" in the manifest ...) in an HTML, CSS,
 * JS or manifest file gets "?v=<first 10 hex digits of the sha-256 of that file>". vercel.json then sends those URLs with
 * "Cache-Control: public, max-age=31536000, immutable": a browser asks for such a file once, and a changed file has a new URL.
 * The files are not renamed, so the sources in public/ stay what the tests and `npm run dev` read; only the build copy is changed.
 *
 * - A text file's hash is taken AFTER its own references were stamped, so a change to a font changes tokens.css's URL too, and lazy.js's when one of
 *   its files changes (dependencies first; a cycle between files is an error).
 * - Not stamped (their URL must stay): *.html (cleanUrls), sw.js and manifest.webmanifest (always revalidated), favicon.ico, and everything under
 *   vendor/ (those folders carry their version in the name, e.g. vendor/pdfjs-6.5.438/, and are immutable as they are).
 * - public/sw.js gets the app shell to precache (the stamped URLs index.html loads, <= SHELL_LIMIT bytes) and a version made from that list.
 * - Running it again on a stamped folder gives the same result (an old ?v= is replaced).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SHELL_LIMIT = 1024 * 1024;
const STAMPED_EXT = ['js', 'mjs', 'css', 'png', 'svg', 'woff2', 'woff', 'json', 'csv', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'txt'];
const SCANNED_EXT = ['html', 'css', 'js', 'mjs', 'webmanifest'];   // files whose references are rewritten
const NEVER = new Set(['/sw.js', '/manifest.webmanifest', '/favicon.ico']);
const HASH_LEN = 10;
// a quote, "(" or "=" before the path; a quote, ")" or white space or ">" after it (optionally an earlier ?v=)
const REF = new RegExp('(["\'`(=])(/[A-Za-z0-9_.\\-/]+\\.(?:' + STAMPED_EXT.join('|') + '))(?:\\?v=[0-9a-f]{' + HASH_LEN + '})?(?=["\'`)\\s>])', 'g');
const ext = (p) => p.slice(p.lastIndexOf('.') + 1).toLowerCase();

function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, base, out); else out.push('/' + relative(base, p).split(sep).join('/'));
  }
  return out;
}

/** Stamps `dir` in place. Returns { hashes: { '/app.js': 'abc...' }, shell: [stamped urls], shellBytes, missing: [{ file, ref }] }. */
export function stamp(dir) {
  const files = walk(dir);
  const stampable = new Set(files.filter((f) => !f.startsWith('/vendor/') && !NEVER.has(f) && STAMPED_EXT.includes(ext(f))));
  const hashes = new Map();
  const texts = new Map();   // rewritten text of the scanned files
  const missing = [];
  const visiting = [];

  function hashOf(file) {
    if (hashes.has(file)) return hashes.get(file);
    if (visiting.includes(file)) throw new Error('stamp: files reference each other: ' + [...visiting, file].join(' -> '));
    visiting.push(file);
    const buf = readFileSync(join(dir, file));
    let h;
    if (SCANNED_EXT.includes(ext(file))) {
      const text = rewrite(file, buf.toString('utf8'));
      texts.set(file, text);
      h = createHash('sha256').update(text).digest('hex').slice(0, HASH_LEN);
    } else h = createHash('sha256').update(buf).digest('hex').slice(0, HASH_LEN);
    visiting.pop();
    hashes.set(file, h);
    return h;
  }
  function rewrite(file, text) {
    return text.replace(REF, (all, pre, path) => {
      if (!stampable.has(path)) { if (!path.startsWith('/vendor/') && !NEVER.has(path) && !files.includes(path)) missing.push({ file, ref: path }); return all.replace(/\?v=[0-9a-f]{10}$/, ''); }
      return pre + path + '?v=' + hashOf(path);
    });
  }

  // 1. hash everything that can be referenced; 2. rewrite every scanned file (html, manifest too: they are not hashed by anyone)
  for (const f of stampable) hashOf(f);
  const written = new Set();
  for (const f of files.filter((x) => SCANNED_EXT.includes(ext(x)) && !x.startsWith('/vendor/') && x !== '/sw.js')) {
    const text = texts.get(f) ?? rewrite(f, readFileSync(join(dir, f), 'utf8'));
    texts.set(f, text);
    if (text !== readFileSync(join(dir, f), 'utf8')) { writeFileSync(join(dir, f), text); written.add(f); }
  }

  // 3. the service worker: the app shell = every stamped file index.html loads (not the manifest), plus the offline page
  let shell = [], shellBytes = 0;
  if (files.includes('/index.html') && files.includes('/sw.js')) {
    const seen = new Set();
    for (const m of texts.get('/index.html').matchAll(/(?:href|src)="(\/[^"?]+)\?v=[0-9a-f]{10}"/g)) seen.add(m[1]);
    for (const p of seen) { shell.push(p + '?v=' + hashes.get(p)); shellBytes += statSync(join(dir, p)).size; }
    if (shellBytes > SHELL_LIMIT) throw new Error('stamp: the app shell is ' + shellBytes + ' bytes, more than the ' + SHELL_LIMIT + ' limit');
    const version = createHash('sha256').update(JSON.stringify(shell)).digest('hex').slice(0, HASH_LEN);
    const sw = readFileSync(join(dir, 'sw.js'), 'utf8')
      .replace(/^const SHELL = .*; *\/\* stamp:shell \*\/$/m, () => 'const SHELL = ' + JSON.stringify(shell) + ';   /* stamp:shell */')
      .replace(/^const VERSION = .*; *\/\* stamp:version \*\/$/m, () => "const VERSION = '" + version + "';   /* stamp:version */");
    writeFileSync(join(dir, 'sw.js'), sw);
  }
  return { hashes: Object.fromEntries(hashes), shell, shellBytes, missing, rewritten: [...written] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
  const r = stamp(dir);
  for (const m of r.missing) console.warn('stamp: ' + m.file + ' refers to ' + m.ref + ', which does not exist');
  console.log('stamp: ' + Object.keys(r.hashes).length + ' files hashed, ' + r.rewritten.length + ' rewritten, app shell ' + r.shell.length + ' files / ' + r.shellBytes + ' bytes (' + dir + ')');
}
