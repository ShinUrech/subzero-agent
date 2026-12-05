import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleAudit, type ModelCall } from '../src/hosted/audit-handler.js';
import { anonCalls, polyfillPdfjs, spyAnon, textPdf } from './helpers/anon.js';
import { camt053, sixEntries, workbook } from './helpers/statement-files.js';
import { momentsSession } from './helpers/moments.js';

/**
 * "Which sign means money going out?": a file that does not say is never guessed (default path only: the opt-in path sends the redacted statement whole). The page talks to the REAL /api/audit handler (a recording model behind it),
 * so what the dialog resends is checked against what the server then lets through. Also: the amount's column in a raw PDF, the review heading, and error
 * messages without file names.
 */
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv', '.wasm': 'application/wasm' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!, path = raw === '/' ? '/index.html' : raw;
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const ok = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
interface World { p: Page; audits: { csvs: string[]; spending?: string }[]; modelSaw: string[]; statuses: number[] }
async function openApp(variant = 'review'): Promise<World> {
  const w: World = { p: null as unknown as Page, audits: [], modelSaw: [], statuses: [] };
  const model: ModelCall = async (_s, user) => { w.modelSaw.push(user); return { text: JSON.stringify({ currency: 'CHF', subscriptions: [{ name: 'Netflix', amount: 15.9, cycle: 'month', lastCharge: '2026-11-05' }] }), costUsd: 0 }; };
  const p = w.p = await (await browser.newContext()).newPage();
  await p.clock.install();
  await polyfillPdfjs(p);
  await spyAnon(p);
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession([], { variant }) })));
  await p.route('**/api/event', (r) => r.fulfill(ok({ ok: true })));
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.route('**/api/audit', async (r) => {
    const q = r.request(), body = q.postData() ?? '';
    w.audits.push(JSON.parse(body));
    const res = await handleAudit(new Request('http://x/api/audit', { method: 'POST', headers: q.headers(), body }), {}, model);
    w.statuses.push(res.status);
    await r.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
  });
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1'));
  await p.reload();
  await p.getByRole('button', { name: 'Read my statement' }).waitFor();
  return w;
}

const months = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
/** Three clients pay every month, Netflix is charged every month: a quarter of the rows are negative and nothing else says which sign is money out. */
const AMBIGUOUS = ['Date,Description,Amount', ...months.flatMap((m) => [`${m}-01,Honorar Kunde Anna Weber,1200.00`, `${m}-02,Miete Eingang Fakemieter,1500.00`, `${m}-03,Auftrag Rolf Meier,800.00`, `${m}-05,NETFLIX.COM,-15.90`])].join('\n');
const CLEAR = ['Date,Description,Amount', ...months.map((m) => `${m}-05,NETFLIX.COM,-15.90`), ...months.map((m) => `${m}-09,SPOTIFY,-12.95`)].join('\n');
type Upload = { name: string; mimeType: string; buffer: Buffer };
const csv = (name: string, text: string): Upload => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
const pdf = (name: string, lines: [number, string][][]): Upload => ({ name, mimeType: 'application/pdf', buffer: textPdf(lines) });
const passAd = async (p: Page) => { await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click(); };
const choose = async (p: Page, files: Upload[], raw = true) => { if (raw) await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles(files); await p.locator('.files li').first().waitFor(); await p.getByRole('button', { name: 'Read my statement' }).click(); };   // raw: untick the box (ticked by default since Dec 2026)
const question = (p: Page) => p.locator('#modal', { has: p.getByRole('heading', { name: 'Which sign means money going out?' }) });
const MINUS = 'Payments out are shown as minus (-)', PLUS = 'Payments out are shown as plus (+)';

describe('the question "which sign means money going out?"', () => {
  it('raw path: asks before anything reaches the model, resends the same file with the answer (no second ad), and remembers nothing', async () => {
    const w = await openApp(), { p } = w;
    await choose(p, [csv('bank.csv', AMBIGUOUS)]);
    await passAd(p);                                              // the ad plays while the first read runs
    await question(p).waitFor();
    expect(w.statuses).toEqual([422]);
    expect(w.modelSaw).toEqual([]);                               // nothing was sent to the model before the answer
    const text = await question(p).innerText();
    expect(text).toContain('this file');                          // one file: no name needed
    expect(text).toContain('2026-06-01 · Honorar Kunde Anna Weber · 1200.00');   // this file is exactly date, description, amount: its first row may be the example
    expect(text).not.toMatch(/Meier|Fakemieter/);                 // and only that one row
    expect(await question(p).getByRole('button').allInnerTexts()).toEqual([MINUS, PLUS, 'Cancel']);
    await question(p).getByRole('button', { name: MINUS }).click();
    await p.locator('.row').first().waitFor();                    // no second ad: the list is there
    expect(w.audits).toHaveLength(2);
    expect(w.audits[1]).toEqual({ csvs: w.audits[0]!.csvs, spending: 'negative' });   // the same files, plus the answer
    expect(w.audits[0]).not.toHaveProperty('spending');
    expect(w.modelSaw).toHaveLength(1);
    expect(w.modelSaw[0]).toMatch(/NETFLIX/);
    expect(w.modelSaw[0]).not.toMatch(/Weber|Meier|Fakemieter/);
    expect(await anonCalls(p)).toEqual([]);                       // the raw path never touched the anonymizer
    // Nothing is remembered: the next ambiguous file is asked about again.
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await choose(p, [csv('bank2.csv', AMBIGUOUS)]);
    await passAd(p);
    await question(p).waitFor();
    expect(w.audits).toHaveLength(3);
    expect(w.audits[2]).not.toHaveProperty('spending');
    await p.context().close();
  });

  it('a file with more columns than date, description and amount gets no example row', async () => {
    const w = await openApp(), { p } = w;
    const german = ['Datum;Buchungstext;Betrag;Saldo;IBAN', ...months.flatMap((m) => [`01.${m.slice(5)}.2026;Honorar Kunde Anna Weber;1200,00;5000,00;CH93 0076 2011 6238 5295 7`, `02.${m.slice(5)}.2026;Auftrag Rolf Meier;800,00;5800,00;CH93 0076 2011 6238 5295 7`, `05.${m.slice(5)}.2026;NETFLIX.COM;-15,90;5784,10;CH93 0076 2011 6238 5295 7`, `06.${m.slice(5)}.2026;Miete Eingang Fakemieter;1500,00;7284,10;CH93 0076 2011 6238 5295 7`])].join('\n');
    await choose(p, [csv('konto.csv', german)]);
    await passAd(p);
    await question(p).waitFor();
    const text = await question(p).innerText();
    expect(text).not.toMatch(/A row of the file|Weber|Meier|Fakemieter|CH93|5000/);
    await question(p).getByRole('button', { name: 'Cancel' }).click();
    await p.context().close();
  });

  it('a file that says it is clear is never asked about', async () => {
    const w = await openApp(), { p } = w;
    await choose(p, [csv('clear.csv', CLEAR)]);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(w.statuses).toEqual([200]);
    expect(await question(p).count()).toBe(0);
    await p.context().close();
  });

  it('Cancel and Escape send nothing more and leave the files in place', async () => {
    const w = await openApp(), { p } = w;
    await choose(p, [csv('bank.csv', AMBIGUOUS)]);
    await passAd(p);
    await question(p).waitFor();
    await question(p).getByRole('button', { name: 'Cancel' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await p.locator('.files li').count()).toBe(1);
    expect(await p.locator('.err').count()).toBe(0);
    expect(w.audits).toHaveLength(1);
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.adframe').waitFor();                        // a new read starts again from the top
    await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
    await question(p).waitFor();
    await p.keyboard.press('Escape');
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await p.getByRole('button', { name: 'Read my statement' }).isEnabled()).toBe(true);   // back on the upload screen, not stuck on "reading"
    expect(w.modelSaw).toEqual([]);
    await p.context().close();
  });

  it('with several files, the question names the one in doubt', async () => {
    const w = await openApp(), { p } = w;
    await choose(p, [csv('clear.csv', CLEAR), csv('odd-one.csv', AMBIGUOUS)]);
    await passAd(p);
    await question(p).waitFor();
    expect(await question(p).innerText()).toContain('odd-one.csv');
    expect(await question(p).innerText()).not.toContain('clear.csv');
    await question(p).getByRole('button', { name: MINUS }).click();
    await p.locator('.row').first().waitFor();
    expect(w.audits[1]!.csvs).toHaveLength(2);
    await p.context().close();
  });

  it('a PDF with only unsigned amounts asks, and shows one row (date, short description, amount) as the example', async () => {
    const w = await openApp(), { p } = w;
    const line = (d: string, text: string, a: string): [number, string][] => [[50, d], [150, text], [400, a]];
    const rows = months.flatMap((m) => [line(`01.${m.slice(5)}.2026`, 'Honorar Kunde Anna Weber Fakeprojekt Nummer 1234567890', '1200.00'), line(`02.${m.slice(5)}.2026`, 'Miete Eingang Fakemieter', '1500.00'), line(`03.${m.slice(5)}.2026`, 'Auftrag Rolf Meier', '800.00'), line(`05.${m.slice(5)}.2026`, 'NETFLIX.COM', '15.90')]);
    await choose(p, [pdf('statement.pdf', [[[50, 'Date'], [150, 'Description'], [400, 'Amount']], ...rows])]);
    await passAd(p);
    await question(p).waitFor();
    const text = await question(p).innerText();
    expect(text).toMatch(/01\.06\.2026 · Honorar Kunde Anna Weber Fakep · 1200\.00/);   // description shortened to 30 characters
    expect(text).not.toMatch(/Fakemieter|Meier|1234567890/);
    expect(w.modelSaw).toEqual([]);
    await question(p).getByRole('button', { name: PLUS }).click();
    await p.locator('.row').first().waitFor();
    expect(w.audits[1]!.spending).toBe('positive');
    await p.context().close();
  });

  it('opt-in path: the redacted statement goes to the model whole, so the question is never asked', async () => {
    const w = await openApp(), { p } = w;
    await p.locator('#f-anon').check(); await p.locator('#f-name').fill('Ada Muster');
    await choose(p, [csv('bank.csv', 'Kontoinhaber;Ada Muster\n' + AMBIGUOUS)], false);
    await p.locator('.pv').waitFor();                             // the review screen, no question before it
    expect(await question(p).count()).toBe(0);
    expect(w.audits).toEqual([]);
    await p.getByRole('button', { name: 'Find my subscriptions' }).click();
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(await question(p).count()).toBe(0);
    expect(w.statuses).toEqual([200]);
    expect(w.audits).toHaveLength(1);
    expect(Object.keys(w.audits[0]!)).toEqual(['statement']);     // no spending, no csvs
    expect(w.modelSaw[0]).toContain('[NAME]');
    expect(w.modelSaw[0]).toMatch(/Honorar Kunde Anna Weber/);    // people who paid the holder stay in: only the holder's details are removed
    expect(w.modelSaw[0]).not.toMatch(/Ada|Muster/);
    await p.context().close();
  });
});

describe('raw PDF: the amount keeps its direction', () => {
  const L = (d: string, text: string, ...cells: [number, string][]): [number, string][] => [[40, d], [110, text], ...cells];
  it('separate Debit and Credit columns (and a balance): money out gets "-", money in "+", the balance is dropped, and the server needs no question', async () => {
    const w = await openApp(), { p } = w;
    const head: [number, string][] = [[40, 'Date'], [110, 'Description'], [330, 'Debit'], [410, 'Credit'], [490, 'Balance']];
    const rows = months.flatMap((m) => [
      L(`01.${m.slice(5)}.2026`, 'LOHN ACME AG', [410, '5400.00'], [490, '7800.00']),
      L(`05.${m.slice(5)}.2026`, 'NETFLIX.COM', [330, '15.90'], [490, '7784.10']),
      L(`09.${m.slice(5)}.2026`, 'SPOTIFY', [330, '12.95'], [490, '7771.15'])]);
    await choose(p, [pdf('statement.pdf', [head, ...rows])]);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(w.statuses).toEqual([200]);                           // not ambiguous: the direction came from the columns
    const sent = w.audits[0]!.csvs[0]!;
    expect(sent).toContain('05.06.2026,NETFLIX.COM,-15.90');
    expect(sent).toContain('01.06.2026,LOHN ACME AG,+5400.00');
    expect(sent).not.toMatch(/7800|7784|7771/);                  // no balance
    expect(w.modelSaw[0]).toMatch(/NETFLIX/);
    expect(w.modelSaw[0]).not.toMatch(/LOHN|5400/);              // the salary is incoming: the server drops it
    await p.context().close();
  });

  it('signs printed in the PDF ("+" and "-") are kept as they are, so no question is needed', async () => {
    const w = await openApp(), { p } = w;
    const rows = months.flatMap((m) => [L(`01.${m.slice(5)}.2026`, 'LOHN ACME AG', [400, '+5400.00']), L(`02.${m.slice(5)}.2026`, 'Miete Eingang Fakemieter', [400, '+1500.00']), L(`05.${m.slice(5)}.2026`, 'NETFLIX.COM', [400, '-15.90'])]);
    await choose(p, [pdf('statement.pdf', [[[40, 'Date'], [110, 'Description'], [400, 'Amount']], ...rows])]);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(w.audits[0]!.csvs[0]).toContain('05.06.2026,NETFLIX.COM,-15.90');
    expect(w.audits[0]!.csvs[0]).toContain('01.06.2026,LOHN ACME AG,+5400.00');
    expect(w.statuses).toEqual([200]);
    expect(w.modelSaw[0]).not.toMatch(/LOHN|Fakemieter/);
    await p.context().close();
  });
});

describe('review heading and error messages', () => {
  it('the heading is the same, and true, in both variants', async () => {
    const texts: string[] = [];
    for (const variant of ['review', 'summary']) {
      const w = await openApp(variant), { p } = w;
      await p.locator('#f-anon').check();
      await p.getByRole('link', { name: 'Use a sample statement' }).click();
      await p.locator('.pv').waitFor();
      expect(await p.locator('.pv').getAttribute('data-variant')).toBe(variant);
      texts.push(await p.locator('#modal h2').first().innerText());
      await p.context().close();
    }
    expect(texts[0]).toBe(texts[1]);
    expect(texts[0]).toBe('Check what leaves your device');
    expect(texts[0]).not.toMatch(/all that leaves|only the cleaned list/i);
  });

  it('read errors carry no file name (the pilot stores them); the index says which file, and the page adds the name on its own screen', async () => {
    const w = await openApp(), { p } = w;
    const blank = textPdf([]);
    const errs = await p.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      await (window as unknown as { SZLazy: { load(): Promise<void> } }).SZLazy.load();   // the readers load on first use (public/lazy.js)
      const w = window as unknown as { SZPrivacy: { readRaw(f: File[]): Promise<string[]>; read(f: File[]): Promise<unknown>; check(f: File): string | null } };
      const grab = async (fn: () => Promise<unknown>) => { try { await fn(); return null; } catch (e) { return { message: (e as Error).message, file: (e as { file?: number }).file }; } };
      const good = new File(['Date,Description,Amount\n2026-01-01,X,-1.00\n'], 'good-one.csv', { type: 'text/csv' });
      const bad = new File([bytes], 'secret-holder-name.pdf', { type: 'application/pdf' });
      const junk = new File(['nothing here\nat all\n'], 'secret-junk-file.csv', { type: 'text/csv' });
      return { raw: await grab(() => w.SZPrivacy.readRaw([good, bad])), clean: await grab(() => w.SZPrivacy.read([good, bad])), junk: await grab(() => w.SZPrivacy.read([good, junk])), check: w.SZPrivacy.check(new File(['x'], 'secret-notes.docx', { type: 'application/msword' })) };
    }, blank.toString('base64'));
    for (const e of [errs.raw, errs.clean, errs.junk]) {
      expect(e).not.toBeNull();
      expect(e!.message).not.toMatch(/secret|\.pdf|\.csv/i);
      expect(e!.file).toBe(1);
    }
    expect(errs.check).toMatch(/not a statement file/);
    expect(errs.check).not.toMatch(/secret|\.docx/i);
    // On screen with several files the name is added (it never leaves the page).
    await choose(p, [csv('good-one.csv', CLEAR), pdf('scan.pdf', [])]);
    await p.locator('.err').waitFor();
    await p.locator('.err').waitFor({ timeout: 85_000 });   // a PDF without text is read with text recognition first; a blank page gives none
    expect(await p.locator('.err').innerText()).toMatch(/^scan\.pdf: No text could be read from that PDF, even with text recognition/);
    expect(w.audits).toEqual([]);
    await p.context().close();
  }, 120_000);
});

describe('other statement files on the default path: turned into rows on the device, then sent', () => {
  it('an Excel workbook: its first worksheet as CSV; the server reads the debit column', async () => {
    const w = await openApp(), { p } = w;
    await choose(p, [{ name: 'Umsaetze.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(workbook()) }]);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = w.audits[0]!.csvs[0]!;
    expect(sent.split('\n')[2]).toBe('Buchungsdatum,Text,Belastung,Gutschrift');
    expect(sent).toContain('2026-06-05,NETFLIX.COM,15.90');
    expect(w.statuses).toEqual([200]);
    expect(w.modelSaw[0]).toMatch(/NETFLIX/);
    expect(w.modelSaw[0]).not.toMatch(/LOHN|5400/);
    expect(await anonCalls(p)).toEqual([]);
    await p.context().close();
  });

  it('a camt.053 XML statement: one row per booking with Debit and Credit, no owner, no question about the sign', async () => {
    const w = await openApp(), { p } = w;
    await choose(p, [{ name: 'camt053.xml', mimeType: 'application/xml', buffer: Buffer.from(camt053(sixEntries)) }]);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = w.audits[0]!.csvs[0]!;
    expect(sent.split('\n')[0]).toBe('Date,Description,Debit,Credit,Currency');
    expect(sent).not.toMatch(/Laura|Meier|Bahnhof|CH93|9876/);
    expect(w.statuses).toEqual([200]);
    expect(w.modelSaw[0]).toMatch(/Netflix/);
    await p.context().close();
  });

  it('a photo is read with text recognition on the device (no longer refused), then sent as rows', async () => {
    const w = await openApp(), { p } = w;
    const png = await p.evaluate(async () => {
      const lines = ['Date Description Amount', '14.01.2026 NETFLIX.COM -18.90', '14.02.2026 NETFLIX.COM -18.90', '14.03.2026 NETFLIX.COM -18.90'];
      const c = document.createElement('canvas'); c.width = 1600; c.height = 120 + lines.length * 70;
      const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000'; g.font = '40px Arial';
      lines.forEach((t, i) => g.fillText(t, 60, 90 + i * 70));
      const b = await new Promise<Blob>((r) => c.toBlob((x) => r(x!), 'image/png'));
      return Array.from(new Uint8Array(await b.arrayBuffer()));
    });
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles([{ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(png) }]);
    await p.locator('.files li').first().waitFor();
    expect(await p.locator('.err').count()).toBe(0);
    expect(await p.locator('#f-drop').getAttribute('aria-label')).toBe('Choose one or more bank statements: CSV, Excel, camt XML, PDF or a photo');
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.adframe').waitFor({ timeout: 85_000 });   // text recognition first, then the read starts
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(w.audits[0]!.csvs[0]).toMatch(/^Date,Description,Amount\n14\.01\.2026,NETFLIX\.COM,-18\.90/);
    expect(await anonCalls(p)).toEqual([]);
    await p.context().close();
  }, 120_000);
});
