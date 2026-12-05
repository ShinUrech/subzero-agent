import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page, type Request as PwRequest } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleAudit, type ModelCall } from '../src/hosted/audit-handler.js';
import { polyfillPdfjs, textPdf } from './helpers/anon.js';
import { camt053, ntry, sixEntries, workbook } from './helpers/statement-files.js';
import { momentsSession, preMarkPreview } from './helpers/moments.js';
import { logOutViaChip } from './helpers/account.js';

/**
 * The opt-in path of the product ("/" and the demo "/preview") with the /pilot redactor: the box "Remove my personal details on my device first" (#f-anon)
 * asks for the holder's name (#f-name, needed for an own file, not for the sample), reads the statement ON THE DEVICE, replaces the holder's details by tags,
 * shows what was removed, and sends only that redacted statement: POST /api/audit { statement } with x-anon-mode: clean. The page talks to the REAL
 * /api/audit handler (src/hosted/audit-handler.ts, with a recording model behind it), so the server's second pass is checked too.
 * The typed name must never leave the page: not in a request body, an event, a header, localStorage or sessionStorage.
 */
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv', '.wasm': 'application/wasm' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    let path = (rq.url ?? '/').split('?')[0]!;
    if (path === '/') path = '/index.html'; else if (!extname(path)) path += '.html';   // Vercel "cleanUrls": /preview -> preview.html
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const ok = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
type Ev = { type: string; props: Record<string, unknown> };
interface World { p: Page; audits: Record<string, unknown>[]; auditHeaders: Record<string, string>[]; modelSaw: string[]; statuses: number[]; events: Ev[]; requests: { url: string; headers: Record<string, string>; body: string }[]; errors: string[] }

/** The product page, logged in, every call answered here; /api/audit by the real handler. `live`: moments left unanswered. `failFirst`: the first
 * /api/audit fails, by the model (502 from the handler) or with 401 (the session ended). */
async function openApp(o: { variant?: string; live?: string[]; failFirst?: 'model' | 401 } = {}): Promise<World> {
  const w: World = { p: null as unknown as Page, audits: [], auditHeaders: [], modelSaw: [], statuses: [], events: [], requests: [], errors: [] };
  const model: ModelCall = async (_s, user) => { w.modelSaw.push(user); if (o.failFirst === 'model' && w.modelSaw.length === 1) throw new Error('down'); return { text: JSON.stringify({ currency: 'CHF', subscriptions: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-03-14' }] }), costUsd: 0 }; };
  const p = w.p = await (await browser.newContext()).newPage();
  p.on('pageerror', (e) => w.errors.push(e.message));
  p.on('request', (r: PwRequest) => { w.requests.push({ url: r.url(), headers: r.headers(), body: r.postData() ?? '' }); });
  await p.clock.install();
  await polyfillPdfjs(p);
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession(o.live ?? [], { variant: o.variant ?? 'review' }) })));
  await p.route('**/api/event', (r) => { w.events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.route('**/api/audit', async (r) => {
    const q = r.request(), body = q.postData() ?? '';
    w.audits.push(JSON.parse(body)); w.auditHeaders.push(q.headers());
    if (o.failFirst === 401 && w.audits.length === 1) { w.statuses.push(401); return r.fulfill(ok({ error: 'Log in first.' }, 401)); }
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

type Upload = { name: string; mimeType: string; buffer: Buffer };
const csv = (name: string, text: string): Upload => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
const passAd = async (p: Page) => { await p.locator('.adframe').waitFor(); await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click(); };
/** Ticks the opt-in box and types the holder's name (the field only shows while the box is ticked). */
const optIn = async (p: Page, name?: string) => { await p.locator('#f-anon').check(); if (name != null) await p.locator('#f-name').fill(name); };
const choose = async (p: Page, files: Upload[]) => { await p.locator('#f-file').setInputFiles(files); await p.locator('.files li').first().waitFor(); };
const read = (p: Page) => p.getByRole('button', { name: 'Read my statement' }).click();
const findSubs = (p: Page) => p.getByRole('button', { name: 'Find my subscriptions' }).click();
const reviews = (w: World) => w.events.filter((e) => e.type === 'privacy_review').map((e) => e.props);
/** Every value the page stored, in localStorage and sessionStorage. */
const stored = (p: Page) => p.evaluate(() => [localStorage, sessionStorage].flatMap((s) => Object.keys(s).map((k) => k + '=' + s.getItem(k))).join('\n'));

const NAME = 'Ada Muster';
const IBAN = 'CH93 0076 2011 6238 5295 7';
/** An own statement: the holder and IBAN on top, a standing order to the holder's own savings that repeats (her name in a recurring description), Netflix, a salary and a payment to someone else. */
const OWN = ['Kontoinhaber;' + NAME, 'IBAN;' + IBAN, 'Datum;Buchungstext;Betrag;Saldo',
  ...['01', '02', '03'].flatMap((m) => [`05.${m}.2026;Dauerauftrag ${NAME} Sparkonto;-200.00;5000.00`, `14.${m}.2026;NETFLIX.COM;-18.90;4981.10`]),
  '20.02.2026;LOHN ACME AG;5400.00;10381.10', '21.02.2026;Zahlung an Beat Keller;-50.00;10331.10'].join('\n') + '\n';

describe('opt-in with the redactor: the name', () => {
  it('the name field shows only while the box is ticked, is labelled, and unticking empties it', async () => {
    const w = await openApp(), { p } = w;
    const field = p.locator('#f-name');
    expect(await field.isHidden()).toBe(true);                                  // default path: no name asked
    await p.locator('#f-anon').check();
    expect(await field.isVisible()).toBe(true);
    expect(await p.getByLabel('Your name, as on the account').getAttribute('id')).toBe('f-name');
    expect(await field.getAttribute('autocomplete')).toBe('name');
    expect(await field.getAttribute('maxlength')).toBe('120');
    await field.fill(NAME);
    await p.locator('#f-anon').uncheck();
    expect(await field.isHidden()).toBe(true);
    await p.locator('#f-anon').check();
    expect(await field.inputValue()).toBe('');                                  // unticking forgot the name
    await p.context().close();
  });

  it('an own file needs the name: the error is shown, the field is marked, nothing is read or sent', async () => {
    const w = await openApp(), { p } = w;
    await optIn(p);
    await choose(p, [csv('bank.csv', OWN)]);
    await read(p);
    await p.locator('.err', { hasText: 'Type your name first' }).waitFor();
    expect(await p.locator('.err').innerText()).toBe('Type your name first (it is removed on this device).');
    expect(await p.locator('#f-name').getAttribute('aria-invalid')).toBe('true');
    expect(await p.locator('.pv').count()).toBe(0);
    expect(await p.locator('.adframe').count()).toBe(0);
    expect(w.requests.filter((r) => r.url.includes('/api/audit'))).toEqual([]);
    expect(reviews(w)).toEqual([]);
    expect(await p.locator('.files li').count()).toBe(1);                      // the file is still there
    await p.locator('#f-name').fill(NAME);                                     // typing clears the mark and the message
    expect(await p.locator('#f-name').getAttribute('aria-invalid')).toBeNull();
    await read(p);
    await p.locator('.pv').waitFor();
    expect(w.audits).toEqual([]);                                              // still nothing sent while the screen is open
    await p.context().close();
  });

  it('the sample statement needs no name and is sent as one redacted statement', async () => {
    const w = await openApp(), { p } = w;
    await optIn(p);
    await p.getByRole('link', { name: 'Use a sample statement' }).click();
    await p.locator('.pv').waitFor();
    expect(await p.locator('.pv').innerText()).toContain('The sample has no personal details');
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(Object.keys(w.audits[0]!)).toEqual(['statement']);
    expect(w.audits[0]!.statement).toContain('FITNESS PARK ZURICH');
    expect(w.auditHeaders[0]!['x-anon-mode']).toBe('clean');
    expect(w.statuses).toEqual([200]);
    expect(reviews(w)[0]).toMatchObject({ anon_mode: 'clean', sample: true });
    expect(w.errors).toEqual([]);
    await p.context().close();
  });
});

describe('opt-in with the redactor: what is sent', () => {
  it('only { statement } is sent, with [NAME] and [IBAN] (also in a recurring description); the server redacts again and the model reads it whole', async () => {
    const w = await openApp(), { p } = w;
    await optIn(p, NAME);
    await choose(p, [csv('bank.csv', OWN)]);
    await read(p);
    await p.locator('.pv').waitFor();
    expect(await p.locator('#f-name').inputValue()).toBe('');                  // the name was used for this read and is already cleared, field included
    expect(await p.locator('#modal h2').first().innerText()).toBe('Check what leaves your device');
    const screen = await p.locator('.pv').innerText();
    expect(screen).toMatch(/Name \(\d+ places\)/);
    expect(screen).toContain('IBAN');
    expect(w.audits).toEqual([]);
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(w.audits).toHaveLength(1);
    expect(Object.keys(w.audits[0]!)).toEqual(['statement']);                  // no csv, csvs or spending
    const sent = w.audits[0]!.statement as string;
    expect(typeof sent).toBe('string');
    expect(sent).toContain('Kontoinhaber;[NAME]');
    expect(sent).toContain('IBAN;[IBAN]');
    expect(sent).toContain('05.02.2026;Dauerauftrag [NAME] Sparkonto;-200.00');   // the holder's name inside a payment that repeats
    expect(sent).not.toMatch(/Ada|Muster|CH93|6238/);
    expect(sent).toContain('NETFLIX.COM'); expect(sent).toContain('LOHN ACME AG'); expect(sent).toContain('Beat Keller');   // the rest stays: shops, salary, people paid
    expect(w.auditHeaders[0]!['x-anon-mode']).toBe('clean');
    expect(w.auditHeaders[0]!['content-type']).toContain('application/json');
    expect(w.auditHeaders[0]!.authorization).toMatch(/^Bearer /);
    expect(w.statuses).toEqual([200]);
    expect(w.modelSaw).toHaveLength(1);
    expect(w.modelSaw[0]).toContain('[NAME]');
    expect(w.modelSaw[0]).toContain('NETFLIX.COM');
    expect(w.modelSaw[0]).not.toMatch(/Ada|Muster|CH93/);
    expect(await p.locator('.row .name').first().innerText()).toContain('Netflix');
    await p.context().close();
  });

  it('the typed name is in no request (body, header or URL), no event and no stored value, and the field is empty after the read', async () => {
    const w = await openApp(), { p } = w;
    const name = 'Zelda Quixotefield';                                          // unique: any trace of it would be found
    const own = OWN.replaceAll(NAME, name);
    await optIn(p, name);
    await choose(p, [csv('bank.csv', own)]);
    await read(p);
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    await p.clock.runFor(1000);
    const traces = (s: string) => /Zelda|Quixotefield/i.test(s);
    expect(w.requests.length).toBeGreaterThan(3);
    for (const r of w.requests) {
      expect(traces(r.url), r.url).toBe(false);
      expect(traces(r.body), r.url).toBe(false);
      expect(traces(JSON.stringify(r.headers)), r.url).toBe(false);
    }
    expect(traces(JSON.stringify(w.events))).toBe(false);
    expect(traces(await stored(p))).toBe(false);
    expect(w.audits[0]!.statement).toContain('[NAME]');
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await p.locator('#f-anon').check();
    expect(await p.locator('#f-name').inputValue()).toBe('');                  // cleared after use
    await p.context().close();
  });

  it('privacy_review on continue carries the contract props (counts only, never a value), at most 12', async () => {
    const w = await openApp(), { p } = w;
    await optIn(p, NAME);
    await choose(p, [csv('bank.csv', OWN)]);
    await read(p);
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await expect.poll(() => reviews(w).length).toBe(1);
    const props = reviews(w)[0]!;
    expect(Object.keys(props).sort()).toEqual(['anon_mode', 'holder_auto', 'kind', 'name_in_text', 'ocr', 'opened_rows', 'redacted', 'rows_read', 'rows_sent', 'sample', 'variant'].sort());
    expect(Object.keys(props).length).toBeLessThanOrEqual(12);
    expect(props).toMatchObject({ anon_mode: 'clean', variant: 'review', kind: 'csv', sample: false, opened_rows: false, ocr: false, name_in_text: true });
    expect(props.redacted).toMatch(/^[a-z]+ \d+(, [a-z]+ \d+)*$/);            // "name 4, iban 1"
    expect(props.redacted).toMatch(/\bname \d+/); expect(props.redacted).toMatch(/\biban 1\b/);
    expect(JSON.stringify(props)).not.toMatch(/Ada|Muster|CH93/);
    expect(typeof props.rows_read).toBe('number');
    await p.context().close();
  });

  it('a joint account: "Ada and Beat Muster" removes both names', async () => {
    const w = await openApp(), { p } = w;
    const joint = 'Date,Description,Amount\n' + ['01', '02', '03'].flatMap((m) => [`2026-${m}-05,Transfer to Beat Muster,-200.00`, `2026-${m}-06,Payment from Ada Muster,150.00`, `2026-${m}-14,NETFLIX.COM,-18.90`]).join('\n') + '\n';
    await optIn(p, 'Ada and Beat Muster');
    await choose(p, [csv('joint.csv', joint)]);
    await read(p);
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = w.audits[0]!.statement as string;
    expect(sent).toContain('Transfer to [NAME]'); expect(sent).toContain('Payment from [NAME]');
    expect(sent).not.toMatch(/Ada|Beat|Muster/);
    await p.context().close();
  });

  it('several files are joined into one statement in "=== statement i of n ===" blocks; the server counts the files', async () => {
    const w = await openApp(), { p } = w;
    await optIn(p, NAME);
    const nf = (...d: string[]) => 'Date,Description,Amount\n' + d.map((x) => `${x},NETFLIX.COM,-18.90`).join('\n') + '\n';
    await choose(p, [csv('jan.csv', nf('2026-01-14', '2026-02-14')), csv('mar.csv', 'Kontoinhaber;' + NAME + '\n' + nf('2026-03-14'))]);
    await p.locator('.files li').nth(1).waitFor();
    await read(p);
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = w.audits[0]!.statement as string;
    expect(sent).toMatch(/^=== statement 1 of 2 ===\n/);
    expect(sent).toContain('\n=== statement 2 of 2 ===\n');
    expect(sent).toContain('2026-01-14'); expect(sent).toContain('2026-03-14');
    expect(sent).not.toContain('Muster');
    await p.context().close();
  });

  it('a text PDF is read on the device (pdf.js), redacted, and sent as text; no OCR engine is loaded', async () => {
    const w = await openApp(), { p } = w;
    const line = (d: string) => [[50, d], [150, 'NETFLIX.COM monthly plan'], [400, '-18.90']] as [number, string][];
    const pdf = textPdf([[[50, 'Account holder: ' + NAME]], [[50, 'IBAN ' + IBAN]], [[50, 'Date'], [150, 'Description'], [400, 'Amount']], line('14.01.2026'), line('14.02.2026'), line('14.03.2026')]);
    await optIn(p, NAME);
    await choose(p, [{ name: 'statement.pdf', mimeType: 'application/pdf', buffer: pdf }]);
    await read(p);
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = w.audits[0]!.statement as string;
    expect(sent).toContain('NETFLIX.COM');
    expect(sent).toContain('[NAME]'); expect(sent).toContain('[IBAN]');
    expect(sent).not.toMatch(/Ada|Muster|CH93/);
    expect(reviews(w)[0]).toMatchObject({ kind: 'pdf', ocr: false });
    expect(w.requests.some((r) => r.url.includes('/vendor/pdfjs-'))).toBe(true);
    expect(w.requests.some((r) => r.url.includes('/vendor/tesseract-'))).toBe(false);
    await p.context().close();
  });

  it('an Excel workbook and a camt XML file are turned into rows on the device; the camt owner is replaced wherever a row names them', async () => {
    const w = await openApp(), { p } = w;
    const xml = camt053(sixEntries + ntry({ amt: '200.00', ind: 'DBIT', date: '2026-08-30', party: 'Sparkonto', ustrd: 'Uebertrag Laura Meier' }));
    await optIn(p, NAME);
    await choose(p, [{ name: 'Umsaetze.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(workbook()) }, { name: 'camt053.xml', mimeType: 'application/xml', buffer: Buffer.from(xml) }]);
    expect(await p.locator('.err').count()).toBe(0);
    await read(p);
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = w.audits[0]!.statement as string;
    expect(sent).toContain('Buchungsdatum,Text,Belastung,Gutschrift');
    expect(sent).toContain('2026-06-05,NETFLIX.COM,15.90');
    expect(sent).toContain('Date,Description,Debit,Credit,Currency');
    expect(sent).toContain('Uebertrag [NAME]');
    expect(sent).not.toMatch(/Laura|Meier|Bahnhof|CH93/);
    expect(reviews(w)[0]).toMatchObject({ kind: 'xlsx+camt', ocr: false });
    await p.context().close();
  });

  it('a photo of a statement is read with text recognition on the device (Tesseract, loaded only now)', async () => {
    const w = await openApp(), { p } = w;
    // A clean picture of a statement, drawn in the page: large black text on white.
    const png = await p.evaluate(async () => {
      const lines = ['Account holder: Ada Muster', 'Date Description Amount', '14.01.2026 NETFLIX.COM -18.90', '14.02.2026 NETFLIX.COM -18.90', '14.03.2026 NETFLIX.COM -18.90'];
      const c = document.createElement('canvas'); c.width = 1600; c.height = 120 + lines.length * 70;
      const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000'; g.font = '40px Arial';
      lines.forEach((t, i) => g.fillText(t, 60, 90 + i * 70));
      const b = await new Promise<Blob>((r) => c.toBlob((x) => r(x!), 'image/png'));
      return Array.from(new Uint8Array(await b.arrayBuffer()));
    });
    expect(w.requests.some((r) => r.url.includes('/vendor/tesseract-'))).toBe(false);   // not loaded before a picture is read
    await optIn(p, NAME);
    await choose(p, [{ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(png) }]);
    expect(await p.locator('.err').count()).toBe(0);                           // a photo is accepted while the box is ticked
    await read(p);
    await p.locator('.pv').waitFor({ timeout: 85_000 });
    expect(await p.locator('.pv').innerText()).toContain('read with text recognition');
    expect(w.requests.some((r) => r.url.includes('/vendor/tesseract-'))).toBe(true);
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    const sent = w.audits[0]!.statement as string;
    expect(sent).toMatch(/NETFLIX/);
    expect(sent).not.toMatch(/Muster/);
    expect(reviews(w)[0]).toMatchObject({ kind: 'image', ocr: true });
    await p.context().close();
  }, 120_000);
});

describe('opt-in with the redactor: the privacy screen', () => {
  it('stop sends nothing, records only the stop, and the next read needs the name again', async () => {
    const w = await openApp(), { p } = w;
    await optIn(p, NAME);
    await choose(p, [csv('bank.csv', OWN)]);
    await read(p);
    await p.locator('.pv').waitFor();
    await p.getByRole('button', { name: 'Stop, send nothing' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await expect.poll(() => reviews(w)).toEqual([{ anon_mode: 'clean', stopped: true, sample: false, variant: 'review' }]);
    expect(w.requests.filter((r) => r.url.includes('/api/audit'))).toEqual([]);
    expect(await p.locator('.adframe').count()).toBe(0);
    expect(await p.locator('.files li').count()).toBe(1);                      // the file is still there to read again
    await read(p);                                                             // the name was used once and forgotten
    await p.locator('.err', { hasText: 'Type your name first' }).waitFor();
    expect(w.requests.filter((r) => r.url.includes('/api/audit'))).toEqual([]);
    await p.context().close();
  });

  it('both variants: the same heading and buttons, data-variant, the feedback strip; only "review" offers the exact text', async () => {
    const seen: string[] = [];
    for (const variant of ['review', 'summary'] as const) {
      const w = await openApp({ variant, live: ['privacy'] }), { p } = w;
      await optIn(p, NAME);
      await choose(p, [csv('bank.csv', OWN)]);
      await read(p);
      await p.locator('.pv').waitFor();
      expect(await p.locator('.pv').getAttribute('data-variant')).toBe(variant);
      seen.push(await p.locator('#modal h2').first().innerText());
      expect(await p.locator('#modal .pv-btns button').allInnerTexts()).toEqual(['Find my subscriptions', 'Stop, send nothing']);
      await p.locator('.pv #pv-feedback .mm-strip').waitFor();                 // the m_privacy strip, in both variants
      const exact = p.getByText('Show exactly what will be sent');
      expect(await exact.count()).toBe(variant === 'review' ? 1 : 0);
      if (variant === 'review') {
        await exact.click();
        const text = await p.locator('.pv-exact pre').innerText();
        expect(text).toContain('Dauerauftrag [NAME] Sparkonto');
        expect(text).not.toMatch(/Ada|Muster|CH93/);
      }
      await findSubs(p);
      await expect.poll(() => reviews(w)[0]?.variant).toBe(variant);
      expect(reviews(w)[0]!.opened_rows).toBe(variant === 'review');
      await p.context().close();
    }
    expect(seen).toEqual(['Check what leaves your device', 'Check what leaves your device']);
  });

  it('log out forgets a typed name', async () => {
    const w = await openApp(), { p } = w;
    await optIn(p, NAME);
    await logOutViaChip(p);
    await p.locator('#a-email').waitFor();
    expect(await stored(p)).not.toMatch(/Ada|Muster/);
    await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse battery');
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.locator('#f-anon').check();
    expect(await p.locator('#f-name').inputValue()).toBe('');
    await p.context().close();
  });

  it('a failed read keeps the files to try again (the name is still cleared and asked again); they go once a read worked', async () => {
    const w = await openApp({ failFirst: 'model' }), { p } = w;
    await optIn(p, NAME);
    await choose(p, [csv('bank.csv', OWN), csv('two.csv', OWN.replace('LOHN', 'BONUS'))]);
    await read(p);
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await passAd(p);
    await p.locator('.err', { hasText: 'Could not read the statement' }).waitFor();
    expect(w.statuses).toEqual([502]);
    expect(await p.locator('.files li .fname').allInnerTexts()).toEqual(['bank.csv', 'two.csv']);   // still there to read again
    expect(await p.locator('#f-anon').isChecked()).toBe(true);
    expect(await p.locator('#f-name').inputValue()).toBe('');                  // the name was used once and is not kept
    await read(p);
    await p.locator('.err', { hasText: 'Type your name first' }).waitFor();
    await p.locator('#f-name').fill(NAME);
    await read(p);
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(w.statuses).toEqual([502, 200]);
    expect(w.audits[1]).toEqual(w.audits[0]);                                  // the same redacted statement, read again from the same files
    await p.getByRole('button', { name: 'Upload statements' }).click();
    expect(await p.locator('.files li').count()).toBe(0);                      // the read worked: the files are gone
    await p.context().close();
  });

  it('the ticked note says only what Subzero does: "Subzero does not store it", no promise for the model', async () => {
    const w = await openApp(), { p } = w;
    await optIn(p);
    const note = await p.locator('#f-anon-note').innerText();
    expect(note).toContain('read by an AI model from Anthropic. Subzero does not store it.');
    expect(note).not.toMatch(/it is not stored/);
    await p.context().close();
  });

  it('a session that ended (401) forgets the typed name, the ticked box and the files, like log out', async () => {
    const w = await openApp({ failFirst: 401 }), { p } = w;
    await optIn(p, NAME);
    await choose(p, [csv('bank.csv', OWN)]);
    await p.getByRole('link', { name: 'Use a sample statement' }).click();     // the sample does not use the name: it is still typed in
    await p.locator('.pv').waitFor();
    await findSubs(p);
    await passAd(p);
    await p.locator('#a-email').waitFor();                                     // 401: the session ended, back to log in
    expect(w.statuses).toEqual([401]);
    expect(await stored(p)).not.toMatch(/Ada|Muster/);
    await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse battery');
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await p.locator('#f-anon').isChecked()).toBe(false);
    expect(await p.locator('.files li').count()).toBe(0);
    await p.locator('#f-anon').check();
    expect(await p.locator('#f-name').inputValue()).toBe('');
    await p.context().close();
  });

  it('the default path (box not ticked) is unchanged: the raw file as csvs, x-anon-mode raw, no name asked, no review screen', async () => {
    const w = await openApp(), { p } = w;
    await choose(p, [csv('bank.csv', OWN)]);
    await read(p);
    await passAd(p);
    await p.locator('.row').first().waitFor();
    expect(w.audits[0]).toEqual({ csvs: [OWN] });
    expect(w.auditHeaders[0]!['x-anon-mode']).toBe('raw');
    expect(await p.locator('.pv').count()).toBe(0);
    expect(reviews(w)).toEqual([]);
    expect(w.requests.some((r) => r.url.includes('/vendor/tesseract-'))).toBe(false);
    await p.context().close();
  });
});

describe('opt-in with the redactor on /preview (no backend)', () => {
  it('the ticked path works from upload to results: name typed, review screen, redacted statement read by the demo', async () => {
    const p = await (await browser.newContext()).newPage();
    const errors: string[] = [], bodies: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('request', (r) => bodies.push(r.url() + ' ' + (r.postData() ?? '') + ' ' + JSON.stringify(r.headers())));
    await p.clock.install();
    await preMarkPreview(p);
    await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
    await p.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
    await p.goto(base + '/preview');
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    const name = 'Zelda Quixotefield';
    const own = 'Kontoinhaber;' + name + '\nIBAN;' + IBAN + '\nDate,Description,Amount\n' + ['2026-01', '2026-02', '2026-03'].flatMap((m) => [`${m}-14,NETFLIX.COM,-18.90`, `${m}-20,SPOTIFY,-12.95`]).join('\n') + '\n';
    await optIn(p, name);
    await choose(p, [csv('own.csv', own)]);
    await read(p);
    await p.locator('.pv').waitFor();
    expect(await p.locator('.pv').getAttribute('data-variant')).toMatch(/^(review|summary)$/);
    await findSubs(p);
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
    await p.clock.runFor(2000);
    await p.locator('.row').first().waitFor();
    const list = await p.locator('#list').innerText();
    expect(list).toMatch(/Netflix/i); expect(list).toMatch(/Spotify/i);
    expect(bodies.join('\n')).not.toMatch(/Zelda|Quixotefield/);
    expect(await stored(p)).not.toMatch(/Zelda|Quixotefield/);
    expect(errors).toEqual([]);
    await p.context().close();
  });
});
