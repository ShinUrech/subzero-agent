import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHELL_LIMIT, stamp } from '../build/stamp.mjs';
import { vercelHeaders } from './helpers/vercel.js';

// Load time and browser cache: build/stamp.mjs (content hashes "?v=" on every reference, run by vercel.json buildCommand), the Cache-Control rules of
// vercel.json, the versioned vendor folders, the lazy reader loader and the shell of the service worker. The sources in public/ are never stamped.
const src = join(process.cwd(), 'public');
const read = (p: string) => readFileSync(join(src, p), 'utf8');
const V = /\?v=[0-9a-f]{10}/;
let tmp: string, out: string, result: ReturnType<typeof stamp>;
const files = (d: string, base = d): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name), base) : [join(d, e.name).slice(base.length)]));

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'stamp-'));
  out = join(tmp, 'public');
  cpSync(src, out, { recursive: true, filter: (s) => !s.includes('/vendor/') });   // the vendor folders are never touched or hashed
  result = stamp(out);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('build/stamp.mjs on a copy of public/', () => {
  it('the sources are not stamped (tests and npm run dev read them as they are)', () => {
    for (const f of ['index.html', 'tokens.css', 'app.js', 'lazy.js', 'manifest.webmanifest', 'sw.js']) expect(read(f), f).not.toMatch(V);
  });
  it('every reference from a page to one of our files has ?v=<10 hex> that is the hash of that file; none points to a missing file', () => {
    expect(result.missing).toEqual([]);
    for (const page of files(out).filter((f) => f.endsWith('.html'))) {
      const html = readFileSync(join(out, page), 'utf8');
      for (const [, path, v] of html.matchAll(/(?:href|src)="(\/[^"?#]+\.(?:js|css|png|svg|woff2|json))(\?v=[0-9a-f]{10})?"/g)) {
        expect(v, page + ' ' + path).toBeDefined();
        expect(v!.slice(3), page + ' ' + path).toBe(result.hashes[path!]);
      }
    }
  });
  it('a leaf file hash is the sha-256 of its bytes; a file that loads others changes with them', () => {
    expect(result.hashes['/fonts/onest-latin.woff2']).toBe(createHash('sha256').update(readFileSync(join(src, 'fonts/onest-latin.woff2'))).digest('hex').slice(0, 10));
    expect(readFileSync(join(out, 'tokens.css'), 'utf8')).toContain('url(/fonts/onest-latin.woff2?v=' + result.hashes['/fonts/onest-latin.woff2'] + ')');
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('href="/fonts/onest-latin.woff2?v=' + result.hashes['/fonts/onest-latin.woff2'] + '" as="font"');   // the preload is the same URL as the CSS one
  });
  it('the manifest icons, the pages\' icons, the lazy reader files and the JSON/CSV files app.js fetches are stamped', () => {
    const m = JSON.parse(readFileSync(join(out, 'manifest.webmanifest'), 'utf8')) as { icons: { src: string }[] };
    for (const i of m.icons) expect(i.src).toMatch(/^\/icons\/[a-z0-9-]+\.(png|svg)\?v=[0-9a-f]{10}$/);
    const lazy = readFileSync(join(out, 'lazy.js'), 'utf8');
    for (const f of ['anonymizer', 'redactor', 'statement-formats', 'redact-io', 'privacy']) expect(lazy).toContain("'/" + f + '.js?v=' + result.hashes['/' + f + '.js'] + "'");
    const app = readFileSync(join(out, 'app.js'), 'utf8');
    for (const f of ['/sample.csv', '/ads.json', '/cancel-pages.json']) expect(app).toContain(f + '?v=' + result.hashes[f]);
  });
  it('sw.js, the manifest and favicon.ico are not stamped (their URL must stay); vendor files are not touched', () => {
    expect(Object.keys(result.hashes).some((k) => k.startsWith('/vendor/') || k === '/sw.js' || k === '/manifest.webmanifest' || k === '/favicon.ico')).toBe(false);
    expect(existsSync(join(out, 'favicon.ico'))).toBe(true);
    expect(read('privacy.js')).toMatch(/\/vendor\/pdfjs-\d+\.\d+\.\d+\//);
  });
  it('the app shell in sw.js: the front page\'s stamped files, at most 1 MB, no lazy reader, no vendor, no /api, with a version made from the list', () => {
    expect(result.shellBytes).toBeLessThanOrEqual(SHELL_LIMIT);
    expect(result.shell.length).toBeGreaterThan(20);
    for (const u of result.shell) { expect(u).toMatch(/^\/[^?]+\?v=[0-9a-f]{10}$/); expect(u).not.toMatch(/\/api|\/vendor|anonymizer|redactor|redact-io|statement-formats|^\/privacy\.js|manifest/); }
    expect(result.shell).toContain('/app.js?v=' + result.hashes['/app.js']);
    expect(result.shell).toContain('/lazy.js?v=' + result.hashes['/lazy.js']);
    const sw = readFileSync(join(out, 'sw.js'), 'utf8');
    expect(sw).toContain('const SHELL = ' + JSON.stringify(result.shell) + ';');
    expect(sw).toMatch(/const VERSION = '[0-9a-f]{10}';/);
    expect(read('sw.js')).toContain('const SHELL = [];');   // the source stays empty
  });
  it('running it again changes nothing', () => {
    const before = Object.fromEntries(files(out).map((f) => [f, readFileSync(join(out, f)).toString('base64')]));
    const again = stamp(out);
    expect(again.hashes).toEqual(result.hashes);
    expect(again.rewritten).toEqual([]);
    for (const f of files(out)) expect(readFileSync(join(out, f)).toString('base64'), f).toBe(before[f]);
  });
});

describe('an updated file gets a new ?v= (cache busting)', () => {
  const make = (extra = '') => {
    const d = mkdtempSync(join(tmp, 'fx-'));
    mkdirSync(join(d, 'fonts'));
    writeFileSync(join(d, 'fonts/f.woff2'), 'FONT' + extra);
    writeFileSync(join(d, 'a.css'), '@font-face{src:url(/fonts/f.woff2)} body{}');
    writeFileSync(join(d, 'b.js'), "export const x = '/c.js';");
    writeFileSync(join(d, 'c.js'), 'export const y = 1;');
    writeFileSync(join(d, 'other.js'), 'export const z = 1;');
    writeFileSync(join(d, 'index.html'), '<link rel="stylesheet" href="/a.css"><script src="/b.js"></script><script src="/other.js"></script>');
    writeFileSync(join(d, 'offline.html'), 'offline');
    writeFileSync(join(d, 'sw.js'), "const SHELL = [];   /* stamp:shell */\nconst VERSION = 'dev';   /* stamp:version */\n");
    return d;
  };
  it('changing a font changes its URL, the CSS that loads it and the page; a file nobody depends on keeps its hash', () => {
    const a = stamp(make()), b = stamp(make('2'));
    expect(b.hashes['/fonts/f.woff2']).not.toBe(a.hashes['/fonts/f.woff2']);
    expect(b.hashes['/a.css']).not.toBe(a.hashes['/a.css']);
    expect(b.hashes['/other.js']).toBe(a.hashes['/other.js']);
    expect(b.hashes['/b.js']).toBe(a.hashes['/b.js']);
  });
  it('changing a script that another one loads changes the loader\'s URL too, and the service worker version', () => {
    const d1 = make(), d2 = make();
    writeFileSync(join(d2, 'c.js'), 'export const y = 2;');
    const a = stamp(d1), b = stamp(d2);
    expect(b.hashes['/c.js']).not.toBe(a.hashes['/c.js']);
    expect(b.hashes['/b.js']).not.toBe(a.hashes['/b.js']);
    expect(readFileSync(join(d1, 'sw.js'), 'utf8')).not.toBe(readFileSync(join(d2, 'sw.js'), 'utf8'));
    expect(readFileSync(join(d2, 'index.html'), 'utf8')).toContain('/b.js?v=' + b.hashes['/b.js']);
  });
  it('files that load each other are an error, and a missing file is reported', () => {
    const d = make();
    writeFileSync(join(d, 'c.js'), "export const y = '/b.js';");
    expect(() => stamp(d)).toThrow(/reference each other/);
    const e = make();
    writeFileSync(join(e, 'index.html'), '<script src="/nope.js"></script>');
    expect(stamp(e).missing).toEqual([{ file: '/index.html', ref: '/nope.js' }]);
  });
  it('an app shell over 1 MB stops the build', () => {
    const d = make();
    writeFileSync(join(d, 'big.js'), 'x'.repeat(SHELL_LIMIT + 1));
    writeFileSync(join(d, 'index.html'), '<script src="/big.js"></script>');
    expect(() => stamp(d)).toThrow(/app shell/);
  });
});

describe('vercel.json Cache-Control', () => {
  const cc = (u: string) => vercelHeaders(u)['Cache-Control'];
  const IMM = ['public, max-age=31536000, immutable'];
  it('immutable only for ?v=<10 hex> files and the versioned vendor folders', () => {
    expect(cc('/app.js?v=0123456789')).toEqual(IMM);
    expect(cc('/fonts/onest-latin.woff2?v=abcdef0123')).toEqual(IMM);
    expect(cc('/icons/icon-192.png?v=0123456789')).toEqual(IMM);
    expect(cc('/vendor/pdfjs-6.5.438/pdf.min.mjs')).toEqual(IMM);
    expect(cc('/vendor/tesseract-7.0.0/lang/eng.traineddata.gz')).toEqual(IMM);
    for (const u of ['/app.js', '/app.js?v=1', '/app.js?v=0123456789abc', '/app.js?v=ZZZZZZZZZZ', '/app.js?x=0123456789', '/', '/privacy', '/install', '/index.html', '/pilot', '/offline', '/vendor/pdfjs/pdf.min.mjs']) expect(cc(u) ?? [], u).not.toContain(IMM[0]!);
  });
  it('HTML pages and unstamped files are revalidated; the service worker and the manifest too', () => {
    for (const u of ['/', '/privacy', '/install', '/pilot', '/survey', '/offline', '/preview', '/results', '/app.js', '/sw.js', '/manifest.webmanifest']) expect(cc(u), u).toEqual(['no-cache']);
  });
  it('/api is never stored, not even with a ?v= that looks like a hash', () => {
    for (const u of ['/api/session', '/api/subs', '/api/config', '/api/audit', '/api/audit?v=0123456789', '/api/agent']) expect(cc(u), u).toEqual(['no-store']);
  });
  it('the security headers and the CSP are still on everything', () => {
    for (const u of ['/', '/app.js?v=0123456789', '/sw.js', '/api/config', '/vendor/pdfjs-6.5.438/pdf.min.mjs']) {
      const h = vercelHeaders(u);
      expect(h['Content-Security-Policy']?.[0], u).toContain("default-src 'self'");
      expect(h['X-Content-Type-Options'], u).toEqual(['nosniff']);
      expect(h['Referrer-Policy'], u).toEqual(['no-referrer']);
    }
    expect(vercelHeaders('/preview-agent')['X-Frame-Options']).toEqual(['SAMEORIGIN']);
    expect(vercelHeaders('/')['X-Frame-Options']).toEqual(['DENY']);
  });
  it('the build command runs the stamp, the functions still ship redactor.js', () => {
    const j = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { buildCommand: string; functions: Record<string, { includeFiles?: string }> };
    expect(j.buildCommand).toBe('node build/stamp.mjs');
    expect(j.functions['api/audit.ts']?.includeFiles).toBe('public/redactor.js');
    expect(existsSync(join(process.cwd(), 'build/stamp.mjs'))).toBe(true);
  });
});

describe('versioned vendor folders, the lazy loader and the favicon', () => {
  it('pdfjs and tesseract live in folders named after their version, and every reference uses them', () => {
    const dirs = readdirSync(join(src, 'vendor'));
    expect(dirs.sort()).toEqual(['pdfjs-6.5.438', 'tesseract-7.0.0']);
    for (const f of ['privacy.js', 'redact-io.js']) {
      const t = read(f);
      expect(t).not.toMatch(/\/vendor\/(pdfjs|tesseract)\//);
      for (const [, d] of t.matchAll(/\/vendor\/([a-z]+-[0-9.]+)\//g)) expect(dirs).toContain(d);
    }
    const pdf = JSON.parse(readFileSync(join(process.cwd(), 'node_modules/pdfjs-dist/package.json'), 'utf8')) as { version: string };
    expect(pdf.version).toBe('6.5.438');   // the folder name says which pdf.js it holds
  });
  it('the front page and /preview load the five reader files only through lazy.js', () => {
    for (const page of ['index.html', 'preview.html']) {
      const h = read(page);
      expect(h).toContain('<script src="/lazy.js"></script>');
      for (const f of ['anonymizer', 'redactor', 'statement-formats', 'redact-io', 'privacy']) expect(h, page + ' ' + f).not.toContain('src="/' + f + '.js"');
    }
    const lazy = read('lazy.js');
    for (const f of ['anonymizer', 'redactor', 'statement-formats', 'redact-io', 'privacy']) expect(lazy).toContain("'/" + f + ".js'");
    expect(statSync(join(src, 'lazy.js')).size).toBeLessThan(2500);
  });
  it('text recognition keeps no language data in the browser (cacheMethod none; the HTTP cache of the versioned folder does the job)', () => {
    expect(read('redact-io.js')).toContain("cacheMethod: 'none'");
  });
  it('/favicon.ico exists and is an icon', () => {
    const b = readFileSync(join(src, 'favicon.ico'));
    expect([b.readUInt16LE(0), b.readUInt16LE(2), b.readUInt16LE(4)]).toEqual([0, 1, 1]);
    expect(b.subarray(22, 26).toString('latin1')).toBe('\x89PNG');
  });
  it('no image or icon is over 30 KB', () => {
    for (const f of files(src).filter((x) => /\.(png|jpe?g|gif|webp|ico|svg)$/i.test(x) && !x.startsWith('/vendor/'))) expect(statSync(join(src, f)).size, f).toBeLessThan(30_000);
  });
});
