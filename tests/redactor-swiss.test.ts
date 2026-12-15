/**
 * The redactor and the final leak check on a FAKE Swiss statement (tests/fixtures/fake-swiss-statement.csv: every name, number and address in it is invented).
 * Covers what an audit of the redactor found: grouped Swiss IBANs, phone numbers next to amounts, two-digit-year birthdays, customer, mandate and payment-reference
 * numbers, the company UID, and amounts and dates of subscription rows being swallowed in plain-text lines. Then the final check (SZRedact.leakCheck, public/redactor.js)
 * and the server's 422 when it finds something (src/hosted/redacted.ts). Names and street addresses are a separate product decision: nothing here asserts them.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { handleAudit, type ModelCall } from '../src/hosted/audit-handler.js';
import { checkRedacted, ResidualPiiError, residualBody } from '../src/hosted/redacted.js';
import { handleAuditAuthed, handleEvent, handleSession, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore } from '../src/experiment/store.js';
import { handleStudy } from '../src/study/handler.js';

interface Item { str: string; x: number; y: number; w: number; h?: number; page: number }
interface Leak { ok: boolean; kinds: string[]; hits: { kind: string; line: number }[] }
interface Redact {
  redact(i: { text: string; kind?: string; names?: string[] } | { items: Item[]; yDown?: boolean; names?: string[] }): { text: string; counts: Record<string, number>; found: { type: string; value: string }[] };
  leakCheck(text: string, o?: { values?: (string | { type?: string; value: string })[] }): Leak;
}
let R: Redact;
// @ts-expect-error plain browser script, no types: it sets globalThis.SZRedact
beforeAll(async () => { await import('../public/redactor.js'); R = (globalThis as unknown as { SZRedact: Redact }).SZRedact; });

const FIXTURE = readFileSync(new URL('./fixtures/fake-swiss-statement.csv', import.meta.url), 'utf8');
const ROWS = FIXTURE.split('\n').slice(1).filter(Boolean).map((l) => l.split(';') as [string, string, string, string]);
const NAME = 'Max Muster-Keller';

// ---- the layouts a statement reaches the redactor in ----
const comma = (csv: string) => csv.split('\n').map((l) => l.split(';').map((x) => (/[,;]/.test(x) ? '"' + x + '"' : x)).join(',')).join('\n');
const plain = (sign: boolean) => ROWS.map(([d, t, db, cr]) => d + ' ' + t + ' ' + (db || (sign ? '+' : '') + cr)).join('\n');   // PDF or OCR text: space separated, the amount ends the line
function pdfItems(): Item[] {   // as pdf.js gives them: one word run per cell, the description wide enough to touch the amount
  const items: Item[] = []; let y = 1000;
  for (const [s, x] of [['Buchungsdatum', 10], ['Text', 80], ['Belastung CHF', 500], ['Gutschrift CHF', 580]] as const) items.push({ str: s, x, y, w: 60, page: 1 });
  y -= 14;
  for (const [d, t, db, cr] of ROWS) {
    items.push({ str: d, x: 10, y, w: 50, page: 1 }, { str: t, x: 80, y, w: t.length * 4.5, page: 1 });
    if (db) items.push({ str: db, x: 500, y, w: 30, page: 1 }); if (cr) items.push({ str: cr, x: 580, y, w: 30, page: 1 });
    y -= 14;
  }
  return items;
}
const LAYOUTS: Record<string, () => string> = {
  'CSV (semicolon)': () => R.redact({ text: FIXTURE, kind: 'csv', names: [NAME] }).text,
  'CSV (comma)': () => R.redact({ text: comma(FIXTURE), kind: 'csv', names: [NAME] }).text,
  'CSV, every space tripled': () => R.redact({ text: FIXTURE.replace(/ /g, '   '), kind: 'csv', names: [NAME] }).text,
  'plain text lines, credits with "+"': () => R.redact({ text: plain(true), kind: 'text', names: [NAME] }).text,
  'plain text lines, credits without a sign': () => R.redact({ text: plain(false), kind: 'text', names: [NAME] }).text,
  'PDF items (" | " cells)': () => R.redact({ items: pdfItems(), yDown: false, names: [NAME] }).text,
};
/** Without the typed name too: the in-scope items do not depend on it. */
const LAYOUTS_AUTO: Record<string, () => string> = {
  'CSV (semicolon), no name typed': () => R.redact({ text: FIXTURE, kind: 'csv' }).text,
  'plain text lines, no name typed': () => R.redact({ text: plain(true), kind: 'text' }).text,
};

/** The in-scope items of the answer key, each as something that must not be left in the text (spaces in the number may be anything). */
const GONE: [string, RegExp][] = [
  ['phone +41 79 555 01 23', /\+41\s*79|555[\s.]*01[\s.]*23/], ['phone 079 555 01 23', /079[\s.]*555/], ['phone 044 555 01 23', /044[\s.]*555/],
  ['IBAN CH93 (grouped 4-4-4-4-4-1)', /CH93|0076[\s.]*2011|6238[\s.]*5295/], ['IBAN DE89', /DE89|3704[\s.]*0044|0532[\s.]*0130/], ['IBAN CH56 (grouped 4-4-4-4-4-1)', /CH56|0483[\s.]*5012|3456[\s.]*7800/],
  ['card 4111 1111 1111 1111', /4111[\s.]*1111/], ['AHV 756.1234.5678.97', /756[.\s]*1234|5678[.\s]*97/], ['e-mail', /max\.muster|example\.ch/],
  ['date of birth 14.03.1991', /14\.03\.1991/], ['Kundennummer 99887766', /99887766/], ['Kunde 1234567', /\b1234567\b/], ['Mandat 0012345', /0012345/],
  ['QR reference 21 00000 00003 ...', /13947|14300|09017|00000[\s.]*00003/],
];
/** The six subscriptions, with the date and the amount of their row: they must come out exactly as they went in. */
const SUBS: [string, string, string][] = [['NETFLIX.COM', '03.11.2026', '18.90'], ['SPOTIFY AB STOCKHOLM', '04.11.2026', '12.95'], ['ADOBE *CREATIVE CLOUD', '12.11.2026', '21.90'],
  ['NZZ DIGITAL', '15.11.2026', '29.00'], ['DISNEY PLUS', '17.11.2026', '13.90'], ['ICLOUD.COM/BILL', '18.11.2026', '3.00']];
const squash = (s: string) => s.replace(/\s+/g, ' ');

describe.each([...Object.entries(LAYOUTS), ...Object.entries(LAYOUTS_AUTO)])('the fake Swiss statement as %s', (_layout, run) => {
  it.each(GONE)('removes %s', (_what, re) => { expect(run()).not.toMatch(re); });

  it('keeps every subscription row with its exact date, name and amount', () => {
    const lines = run().split('\n').map(squash);
    for (const [name, date, amount] of SUBS) {
      const row = lines.find((l) => l.includes(name.replace(/\s+/g, ' ')));
      expect(row, name).toBeDefined();
      expect(row!, name).toContain(date);
      expect(row!, name).toContain(amount);
    }
  });

  it('keeps the other amounts and dates: the credit of 6240.55, the rent, the groceries, and all 18 booking dates', () => {
    const out = squash(run());
    for (const a of ['45.00', '1850.00', '6240.55', '37.09', '120.00', '25.00', '310.00', '41.23', '300.00', '49.00', '640.00']) expect(out, a).toContain(a);
    for (const [d] of ROWS) expect(out, d).toContain(d);
  });

  it('passes its own final check', () => {
    expect(R.leakCheck(run(), { values: _layout.includes('no name') ? [] : [NAME] }).hits).toEqual([]);
  });
});

describe('grouped and spaced IBANs (the Swiss 4-4-4-4-4-1 layout leaked before)', () => {
  const one = (text: string, kind = 'csv') => R.redact({ text: 'Datum;Text;Betrag\n03.11.2026;' + text + ';18.90\n', kind }).text.split('\n')[1]!;
  it.each([
    ['CH93 0076 2011 6238 5295 7'], ['CH56 0483 5012 3456 7800 9'], ['ch93 0076 2011 6238 5295 7'], ['ch9300762011623852957'], ['CH9300762011623852957'],
    ['CH93   0076   2011   6238   5295   7'], ['DE89 3704 0044 0532 0130 00'], ['DE89370400440532013000'], ['CH93-0076-2011-6238-5295-7'],
  ])('%s is tagged', (iban) => {
    const row = one('Dauerauftrag ' + iban + ' Miete');
    expect(row).toBe('03.11.2026;Dauerauftrag [IBAN] Miete;18.90');
  });
  it('two numbers side by side are both found, and a word before the number does not hide it', () => {
    expect(one('CH93 0076 2011 6238 5295 7 CH56 0483 5012 3456 7800 9')).toBe('03.11.2026;[IBAN] [IBAN];18.90');
    expect(one('AB12 3 CH93 0076 2011 6238 5295 7 x')).toBe('03.11.2026;AB12 3 [IBAN] x;18.90');
  });
  it('an IBAN-shaped number from CH, LI, DE, FR, IT or AT is removed even when its check digits are wrong (over-redaction is fine for IDs)', () => {
    expect(one('Konto CH00 0076 2011 6238 5295 7 x')).toBe('03.11.2026;Konto [IBAN] x;18.90');
    expect(one('Konto DE00 3704 0044 0532 0130 00 x')).toBe('03.11.2026;Konto [IBAN] x;18.90');
  });
});

describe('phone numbers next to amounts and dates', () => {
  const row = (text: string, kind = 'csv') => R.redact({ text: kind === 'csv' ? 'Datum;Text;Betrag\n03.11.2026;' + text + ';18.90\n' : text, kind }).text.split('\n')[kind === 'csv' ? 1 : 0]!;
  it('a comma-separated amount after the number stays: "Tel +41 79 555 01 23,45.00" and "079 555 01 23,25.00"', () => {
    expect(row('Tel +41 79 555 01 23,45.00')).toBe('03.11.2026;Tel [PHONE],45.00;18.90');
    expect(row('079 555 01 23,25.00')).toBe('03.11.2026;[PHONE],25.00;18.90');
  });
  it('wide spacing, the (0) form, 0041 and the compact +41 form are all masked', () => {
    for (const p of ['+41   79   555   01   23', '+41 (0)79 555 01 23', '+41 (0) 79 555 01 23', '0041 79 555 01 23', '0041795550123', '+4179 555 01 23', '079   555   01   23', '079.555.01.23', '+41.79.555.01.23']) {
      expect(row('Tel ' + p + ' Rechnung'), p).toBe('03.11.2026;Tel [PHONE] Rechnung;18.90');
    }
  });
  it('a date is never a phone number, and neither is an amount', () => {
    const text = '03.11.2026 Rechnung vom 14.03.2026 und 2026-11-03 über 1\'234.50 CHF, 18.90, +6240.55, 01.11.2026 12.95';
    expect(row(text, 'text')).toBe(text);
  });
  it('in a line of text the amount and the next date after a number stay', () => {
    expect(row('03.11.2026 Tel +41 79 555 01 23 04.11.2026 NETFLIX 18.90', 'text')).toBe('03.11.2026 Tel [PHONE] 04.11.2026 NETFLIX 18.90');
    expect(row('03.11.2026 Tel 079 555 01 23 04.11.2026 NETFLIX 18.90', 'text')).toBe('03.11.2026 Tel [PHONE] 04.11.2026 NETFLIX 18.90');
    expect(row('05.11.2026 Lohn +6240.55 06.11.2026 Einkauf COOP 37.09', 'text')).toBe('05.11.2026 Lohn +6240.55 06.11.2026 Einkauf COOP 37.09');
  });
});

describe('dates of birth', () => {
  const row = (text: string) => R.redact({ text: 'Datum;Text;Betrag\n03.11.2026;' + text + ';18.90\n', kind: 'csv' }).text.split('\n')[1]!;
  it.each([['geb. 14.03.91', 'geb. [DATE OF BIRTH]'], ['geb. 14.3.91 Geschenk', 'geb. [DATE OF BIRTH] Geschenk'], ['Geburtstag 14.3.91 Geschenk', 'Geburtstag [DATE OF BIRTH] Geschenk'],
    ['geboren am 14.03.1991', 'geboren am [DATE OF BIRTH]'], ['date of birth 14/03/1991', 'date of birth [DATE OF BIRTH]']])('%s', (text, want) => {
    expect(row(text)).toBe('03.11.2026;' + want + ';18.90');
  });
  it('an amount glued to the date in the PDF-items path stays: "geb. 14.03.1991180.00"', () => {
    expect(row('geb. 14.03.1991180.00')).toBe('03.11.2026;geb. [DATE OF BIRTH]180.00;18.90');
    const items: Item[] = [{ str: 'Datum', x: 10, y: 1000, w: 30, page: 1 }, { str: 'Text', x: 80, y: 1000, w: 30, page: 1 }, { str: 'Betrag', x: 400, y: 1000, w: 30, page: 1 },
      { str: '11.11.2026', x: 10, y: 986, w: 50, page: 1 }, { str: 'Patient X geb. 14.03.1991', x: 80, y: 986, w: 100, page: 1 }, { str: '180.00', x: 180, y: 986, w: 30, page: 1 }];
    const out = R.redact({ items, yDown: false }).text;
    expect(out).not.toContain('14.03.1991'); expect(out).toContain('180.00'); expect(out).toContain('11.11.2026');
  });
  it('the booking dates of the statement are not birthdays, in four-digit or two-digit years', () => {
    const t = R.redact({ text: 'Datum;Text;Betrag\n03.11.26;NETFLIX;18.90\n04.11.26;SPOTIFY;12.95\n', kind: 'csv' }).text;
    expect(t).toBe('Datum;Text;Betrag\n03.11.26;NETFLIX;18.90\n04.11.26;SPOTIFY;12.95\n');
  });
});

describe('customer, mandate, reference and company numbers', () => {
  const row = (text: string, kind = 'csv') => R.redact({ text: kind === 'csv' ? 'Datum;Text;Betrag\n03.11.2026;' + text + ';18.90\n' : text, kind }).text.split('\n')[kind === 'csv' ? 1 : 0]!;
  it('Kunde, Mandat and Kundennummer, also in a line of text where the amount follows', () => {
    expect(row('Swisscom Kunde 1234567')).toBe('03.11.2026;Swisscom Kunde [CUSTOMER NO];18.90');
    expect(row('Lastschrift SPOTIFY Mandat 0012345')).toBe('03.11.2026;Lastschrift SPOTIFY Mandat [CUSTOMER NO];18.90');
    expect(row('NZZ DIGITAL Abo Kundennummer 99887766')).toBe('03.11.2026;NZZ DIGITAL Abo Kundennummer [CUSTOMER NO];18.90');
    expect(row('04.11.2026 SPOTIFY AB Mandat 0012345 12.95', 'text')).toBe('04.11.2026 SPOTIFY AB Mandat [CUSTOMER NO] 12.95');
    expect(row('15.11.2026 NZZ DIGITAL Abo Kundennummer 99887766 29.00', 'text')).toBe('15.11.2026 NZZ DIGITAL Abo Kundennummer [CUSTOMER NO] 29.00');
    expect(row('Kunde 1234567 04.11.2026 NETFLIX 18.90', 'text')).toBe('Kunde [CUSTOMER NO] 04.11.2026 NETFLIX 18.90');
    expect(row('03.11.2026 NETFLIX.COM Karte Nr. 4111 1111 1111 1111 18.90 04.11.2026 SPOTIFY 12.95', 'text')).toBe('03.11.2026 NETFLIX.COM Karte Nr. [CARD NO] 18.90 04.11.2026 SPOTIFY 12.95');
  });
  it('a number of fewer than five digits after "Kunde" is not an identifier, and a year is never replaced', () => {
    expect(row('Kunde 2026 Abo')).toBe('03.11.2026;Kunde 2026 Abo;18.90');
  });
  it('Swiss QR references (grouped, compact) and ISO creditor references (RF)', () => {
    expect(row('Referenz 21 00000 00003 13947 14300 09017')).toBe('03.11.2026;Referenz [REFERENCE NO];18.90');
    expect(row('Referenz 210000000003139471430009017')).toBe('03.11.2026;Referenz [REFERENCE NO];18.90');
    expect(row('Ref RF18 5390 0754 7034 x')).toBe('03.11.2026;Ref [REFERENCE NO] x;18.90');
    expect(row('03.11.2026 Rechnung Referenz 21 00000 00003 13947 14300 09017 640.00', 'text')).toBe('03.11.2026 Rechnung Referenz [REFERENCE NO] 640.00');
  });
  it('the AHV number by its shape (also with a wrong check digit) and the company UID', () => {
    expect(row('AHV 756.1234.5678.97')).toBe('03.11.2026;AHV [TAX ID];18.90');
    expect(row('AHV 756.1234.5678.90')).toBe('03.11.2026;AHV [TAX ID];18.90');
    expect(row('Firma CHE-123.456.789 MWST')).toBe('03.11.2026;Firma [TAX ID];18.90');
    expect(row('Firma CHE-123.456.789')).toBe('03.11.2026;Firma [TAX ID];18.90');
  });
});

describe('the final check (SZRedact.leakCheck)', () => {
  const kinds = (t: string, values?: string[]) => R.leakCheck(t, { values }).kinds;
  it('lets a redacted statement through, with its tags, amounts and dates', () => {
    for (const layout of Object.values(LAYOUTS)) expect(R.leakCheck(layout(), { values: [NAME] })).toEqual({ ok: true, kinds: [], hits: [] });
    for (const layout of Object.values(LAYOUTS_AUTO)) expect(R.leakCheck(layout())).toEqual({ ok: true, kinds: [], hits: [] });
    expect(R.leakCheck('')).toEqual({ ok: true, kinds: [], hits: [] });
  });
  it('placeholders, amounts and dates never trigger it', () => {
    const t = ['[IBAN] [PHONE] [EMAIL] [CARD NO] [TAX ID] [ACCOUNT NO] [CUSTOMER NO] [NAME] [ADDRESS] [DATE OF BIRTH] [REFERENCE NO]',
      '03.11.2026;NETFLIX.COM;18.90;', '2026-11-03 +6240.55 -15.90 1\'234.50 CHF 1 603,10 DKK (12.00)', '03.11.26 03/11/2026 3 Nov 2026', 'Rechnung Nr. 4471 vom 03.11.2026', '=== statement 1 of 2 ===', '--- page 1 ---'].join('\n');
    expect(R.leakCheck(t, { values: ['[NAME]', 'ab'] }).hits).toEqual([]);
  });
  it.each([
    ['iban', 'Dauerauftrag CH93 0076 2011 6238 5295 7 Miete'], ['iban', 'CH56 0483 5012 3456 7800 9'], ['iban', 'ch9300762011623852957'], ['iban', 'DE89370400440532013000'], ['iban', 'DE00 3704 0044 0532 0130 00'],
    ['phone', 'Tel +41 79 555 01 23'], ['phone', 'Tel +41 (0)79 555 01 23'], ['phone', '079 555 01 23,25.00'], ['phone', 'Tel 044 555 01 23'], ['phone', 'Anruf 0041795550123'], ['phone', '(415) 555-0132'],
    ['email', 'Zahlung max.muster@example.ch'], ['card', 'Karte 4111 1111 1111 1111 18.90'], ['card', '5500000000000004'], ['card', 'Karte 4111-1111-1111-1111'],
    ['ahv', 'AHV 756.1234.5678.97'], ['ahv', '7561234567897'], ['ahv', '756 1234 5678 90'], ['uid', 'CHE-123.456.789'], ['uid', 'CHE-123.456.789 MWST'],
    ['reference', 'Referenz 21 00000 00003 13947 14300 09017'], ['reference', 'RF18 5390 0754 7034'],
  ])('finds %s in "%s"', (kind, text) => { expect(kinds('Datum;Text\n03.11.2026;' + text + ';18.90')).toContain(kind); });
  it('reports the line, never the value', () => {
    const r = R.leakCheck('a;b\n03.11.2026;ok;18.90\n04.11.2026;Tel +41 79 555 01 23;5.00\n05.11.2026;CH93 0076 2011 6238 5295 7 und max@example.ch;5.00');
    expect(r.ok).toBe(false);
    expect(r.hits).toEqual([{ kind: 'iban', line: 4 }, { kind: 'phone', line: 3 }, { kind: 'email', line: 4 }].sort((a, b) => a.line - b.line || ['iban', 'phone', 'email'].indexOf(a.kind) - ['iban', 'phone', 'email'].indexOf(b.kind)));
    expect(r.kinds).toEqual(['iban', 'phone', 'email']);
    expect(JSON.stringify(r)).not.toMatch(/CH93|555|max@/);
  });
  it('finds the values typed or found, exactly (any case), and nothing inside a longer word', () => {
    expect(kinds('Zahlung an MAX MUSTER-KELLER\nx', [NAME])).toEqual(['holder']);
    expect(R.leakCheck('x\nZahlung an max  muster-keller', { values: [NAME] }).hits).toEqual([{ kind: 'holder', line: 2 }]);
    expect(kinds('Zahlung an Max Muster-Kellerhof', [NAME])).toEqual([]);
    expect(kinds('Zahlung an [NAME]', [NAME, { type: 'name', value: 'Max Muster' } as never])).toEqual([]);
    expect(kinds('Zahlung', ['', 'ab', '123'])).toEqual([]);   // too short to be a value
  });
  it('a run of digits that is not a card (an amount, a long reference, a date) is not one', () => {
    for (const t of ['Ref 12345678901234567', 'Betrag 4111111111111111.90', 'Total 1234567890123 CHF', '03.11.2026 2026 1103 1234']) expect(kinds(t), t).toEqual([]);
  });
});

// ---- the server ----
const STATEMENT = ['Kontoinhaber;[NAME]', 'Datum;Text;Belastung', '06.09.2026;NETFLIX.COM;18.90', '06.10.2026;NETFLIX.COM;18.90', '06.11.2026;NETFLIX.COM;18.90'].join('\n');
const REPLY = JSON.stringify({ currency: 'CHF', subscriptions: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-11-06' }] });
const call = (seen: string[] = []): ModelCall => async (_s, user) => { seen.push(user); return { text: REPLY, costUsd: 0 }; };
const req = (body: unknown, headers: Record<string, string> = {}) => new Request('http://x/api/audit', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
/** A redactor that misses everything (the browser was bypassed and the server pass failed): the final check is what is left. */
async function withBlindRedactor<T>(f: () => Promise<T>): Promise<T> {
  await checkRedacted(STATEMENT);   // loads redactor.js
  const g = globalThis as unknown as { SZRedact: { redact: (i: { text: string }) => unknown } };
  const orig = g.SZRedact.redact;
  g.SZRedact.redact = (i) => ({ text: i.text, counts: {}, found: [], holderFound: false });
  try { return await f(); } finally { g.SZRedact.redact = orig; }
}
const LEAKY = STATEMENT + '\n07.11.2026;Twint +41 79 555 01 23 CH93 0076 2011 6238 5295 7;5.00';

describe('the server runs the same final check', () => {
  it('a statement that is clean after the server pass goes on to the model, as before', async () => {
    const seen: string[] = [];
    const leaked = STATEMENT + '\n07.11.2026;Twint +41 79 555 01 23 CH93 0076 2011 6238 5295 7 max@example.ch;5.00\n08.11.2026;NETFLIX Karte 4111 1111 1111 1111 Kunde 1234567;18.90';
    expect((await handleAudit(req({ statement: leaked }), {}, call(seen))).status).toBe(200);
    expect(seen[0]).not.toMatch(/555|CH93|4111|max@|1234567/);
  });
  it('POST /api/audit: 422 { error: "residual_pii", kinds, lines } and nothing reaches the model; no value in the answer, and nothing logged', async () => {
    const seen: string[] = [];
    const log = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info')];
    try {
      const res = await withBlindRedactor(() => handleAudit(req({ statement: LEAKY }), {}, call(seen)));
      expect(res.status).toBe(422);
      const raw = await res.text();
      expect(JSON.parse(raw)).toEqual({ error: 'residual_pii', kinds: ['iban', 'phone'], lines: [6] });
      expect(raw).not.toMatch(/CH93|555|0076|\+41/);
      expect(seen).toEqual([]);
      for (const l of log) expect(l).not.toHaveBeenCalled();
    } finally { for (const l of log) l.mockRestore(); }
  });
  it('checkRedacted throws ResidualPiiError (kinds and lines only); a clean statement is returned as before', async () => {
    expect(await checkRedacted(STATEMENT)).toBe(STATEMENT);
    const e = await withBlindRedactor(() => checkRedacted(LEAKY).then(() => null, (x) => x as unknown));
    expect(e).toBeInstanceOf(ResidualPiiError);
    expect(residualBody(e as ResidualPiiError)).toEqual({ error: 'residual_pii', kinds: ['iban', 'phone'], lines: [6] });
    expect(JSON.stringify(e)).not.toMatch(/CH93|555/);
  });
  it('the pilot\'s /api/study detect answers the same 422', async () => {
    const study = { call: call(), store: null, now: () => new Date(Date.UTC(2026, 11, 4, 12)) } as never;
    const res = await withBlindRedactor(() => handleStudy(new Request('http://x/api/study', { method: 'POST', body: JSON.stringify({ action: 'detect', id: 'abcdefghij', statement: LEAKY }), headers: { 'content-type': 'application/json' } }), study));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'residual_pii', kinds: ['iban', 'phone'], lines: [6] });
  });
  it('a logged-in read stopped by it is counted as redact_blocked (where, kinds, how many lines), not as a failed read, and no value is stored', async () => {
    const store = new MemoryStore(() => 0.5);
    const deps: Deps = { store, now: () => Date.UTC(2026, 11, 4, 12), env: {}, fetch: async () => new Response('{}', { status: 500 }), verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
    const auth = { 'x-anon-mode': 'clean', authorization: 'Bearer tok-u1' };
    await handleSession(req({}, auth), deps);
    const res = await withBlindRedactor(() => handleAuditAuthed(req({ statement: LEAKY }, auth), deps, call()));
    expect(res.status).toBe(422);
    expect(store.events.filter((e) => e.type === 'statement_failed')).toEqual([]);
    const blocked = store.events.filter((e) => e.type === 'redact_blocked');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.props).toEqual({ where: 'server', kinds: 'iban, phone', hits_count: 1 });
    expect(JSON.stringify([...store.events, ...store.users.values()])).not.toMatch(/CH93|555|0076/);
  });
  it('the page can post redact_blocked itself (kinds only), and the event takes no other shape', async () => {
    const store = new MemoryStore(() => 0.5);
    const deps: Deps = { store, now: () => Date.UTC(2026, 11, 4, 12), env: {}, fetch: async () => new Response('{}', { status: 500 }), verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
    const post = (body: unknown) => new Request('http://x/api/event', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer tok-u1' } });
    await handleSession(post({}), deps);
    expect((await handleEvent(post({ type: 'redact_blocked', props: { where: 'device', kinds: 'iban, phone', hits_count: 2, sample: false } }), deps)).status).toBe(200);
    expect(store.events.find((e) => e.type === 'redact_blocked')!.props).toEqual({ where: 'device', kinds: 'iban, phone', hits_count: 2, sample: false });
  });
});
